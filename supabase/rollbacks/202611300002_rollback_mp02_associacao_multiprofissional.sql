-- Reverte a MP-02. Nao apaga nem altera dados (vinculos, ofertas, horarios, pedidos, pagamentos permanecem).
-- Remove guardas, indice e a regra; restaura corpos anteriores das funcoes. A linha de historico da migration so se
-- remove por `migration repair`, que exige autorizacao especifica.
drop trigger if exists appointment_payment_professional_guard on public.appointment_payments;
drop function if exists public.appointment_payment_professional_guard();
drop trigger if exists appointment_schedule_professional_guard on public.op_records;
drop function if exists public.appointment_schedule_professional_guard();
drop trigger if exists appointment_offering_open_check on public.op_records;
drop function if exists public.appointment_offering_open_check();
drop trigger if exists appointment_offering_professional_guard_delete on public.op_records;
drop trigger if exists appointment_offering_professional_guard on public.op_records;
drop function if exists public.appointment_offering_professional_guard();
drop index if exists public.offering_professionals_par_uidx;

-- Restaura as funcoes de agenda para o corpo de producao anterior a MP-02.

CREATE OR REPLACE FUNCTION public.create_appointment_slot(p_details jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := (select auth.uid());
  offering public.op_records%rowtype;
  room jsonb;
  professional_id text := nullif(btrim(p_details ->> 'professional_profile_id'), '');
  selected_room_id text := nullif(btrim(p_details ->> 'room_id'), '');
  lock_key text;
  start_at timestamptz;
  end_at timestamptz;
  slot public.appointment_slots%rowtype;
begin
  if actor is null or not public.is_portal_admin() then raise exception 'Acesso administrativo necessário.' using errcode='42501'; end if;
  if jsonb_typeof(p_details) is distinct from 'object' then raise exception 'Dados do horário inválidos.' using errcode='22023'; end if;
  begin start_at := (p_details ->> 'starts_at')::timestamptz; end_at := (p_details ->> 'ends_at')::timestamptz;
  exception when others then raise exception 'Datas do horário inválidas.' using errcode='22023'; end;
  if start_at <= now() or end_at <= start_at or end_at-start_at > interval '12 hours' then
    raise exception 'Período do horário inválido.' using errcode='22023';
  end if;
  select * into offering from public.op_records where collection='activity_offerings'
    and id=nullif(btrim(p_details ->> 'offering_id'),'') and coalesce((document->>'active')::boolean,true);
  if not found or professional_id is null or coalesce(offering.document->>'professional_id',professional_id) is distinct from professional_id then
    raise exception 'Oferta e profissional incompatíveis.' using errcode='22023';
  end if;
  if coalesce(offering.document->>'mode','presencial') = 'online' and selected_room_id is not null then
    raise exception 'Atendimento online não aceita sala física.' using errcode='22023';
  end if;
  if coalesce(offering.document->>'mode','presencial') = 'presencial' then
    if selected_room_id is null then
      raise exception 'Selecione uma sala para o atendimento presencial.' using errcode='22023';
    end if;
    select document into room from public.op_records where collection='rooms' and id=selected_room_id;
    if room is null or room->>'status' <> 'available' or coalesce((room->>'capacity')::integer,0) < 1 then
      raise exception 'Sala indisponível.' using errcode='23514';
    end if;
    if coalesce(room->>'opens_at','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      or coalesce(room->>'closes_at','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      raise exception 'Horário de funcionamento da sala inválido.' using errcode='22023';
    end if;
    if (start_at at time zone 'America/Sao_Paulo')::date <> (end_at at time zone 'America/Sao_Paulo')::date
      or (start_at at time zone 'America/Sao_Paulo')::time < (room->>'opens_at')::time
      or (end_at at time zone 'America/Sao_Paulo')::time > (room->>'closes_at')::time then
      raise exception 'Horário fora do funcionamento da sala.' using errcode='22023';
    end if;
  end if;
  if not exists(select 1 from public.op_records p where p.collection='profiles' and p.id=professional_id
    and coalesce((p.document->>'active')::boolean,true) and coalesce((p.document->>'published')::boolean,false)
    and coalesce(p.document->'roles','[]'::jsonb) ? 'professional') then
    raise exception 'Profissional indisponível.' using errcode='22023';
  end if;
  -- Toda criacao usa a mesma ordem lexical de locks. Assim, horarios do mesmo
  -- profissional e horarios presenciais da mesma sala sao serializados sem
  -- introduzir uma ordem circular entre transacoes concorrentes.
  for lock_key in
    select candidate
    from unnest(array[
      'appointment-professional:' || professional_id,
      case when selected_room_id is not null then 'appointment-room:' || selected_room_id end
    ]) as locks(candidate)
    where candidate is not null
    order by candidate
  loop
    perform pg_advisory_xact_lock(hashtextextended(lock_key, 0));
  end loop;
  if exists(select 1 from public.appointment_slots s where s.professional_profile_id=professional_id
    and s.status <> 'cancelled' and s.starts_at < end_at and start_at < s.ends_at) then
    raise exception 'O profissional já possui horário sobreposto.' using errcode='PT409';
  end if;
  if selected_room_id is not null and exists(select 1 from public.appointment_slots s
    where s.room_id=selected_room_id and s.status <> 'cancelled'
      and s.starts_at < end_at and start_at < s.ends_at) then
    raise exception 'A sala já possui horário sobreposto.' using errcode='PT409';
  end if;
  if exists(select 1 from public.op_records schedule where schedule.collection='schedule_items'
    and coalesce(schedule.document->>'status','booked') = 'booked'
    and (schedule.document->>'starts_at')::timestamptz < end_at
    and start_at < (schedule.document->>'ends_at')::timestamptz
    and (schedule.document->>'professional_id'=professional_id
      or (selected_room_id is not null and schedule.document->>'room_id'=selected_room_id))) then
    raise exception 'O horário conflita com a agenda operacional.' using errcode='PT409';
  end if;
  insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,room_id,created_by)
    values(offering.id,professional_id,start_at,end_at,selected_room_id,actor)
    returning * into slot;
  return jsonb_build_object('id',slot.id,'status',slot.status,'starts_at',slot.starts_at,'ends_at',slot.ends_at);
exception when unique_violation then raise exception 'Já existe horário para o profissional neste período.' using errcode='PT409';
end;
$function$;

CREATE OR REPLACE FUNCTION public.submit_appointment_slot_request(p_idempotency_key uuid, p_slot_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := (select auth.uid());
  slot public.appointment_slots%rowtype;
  prior public.appointment_requests%rowtype;
  offering public.op_records%rowtype;
  receipt jsonb;
  request_id uuid;
  period text;
begin
  if actor is null then raise exception 'Entre no Meu Potala para solicitar atendimento.' using errcode = '42501'; end if;
  if p_idempotency_key is null or p_slot_id is null then raise exception 'Escolha um horário válido.' using errcode = '22023'; end if;

  select * into prior from public.appointment_requests where idempotency_key = p_idempotency_key;
  if found then
    if prior.requester_user_id is distinct from actor or prior.appointment_slot_id is distinct from p_slot_id then
      raise exception 'Chave reutilizada com outro horário.' using errcode = 'PT409';
    end if;
    return jsonb_build_object('id', prior.id, 'status', prior.status, 'replayed', true);
  end if;

  select * into slot from public.appointment_slots where id = p_slot_id for update;
  if not found or slot.status <> 'available' or slot.starts_at <= now() then
    raise exception 'Horário não está mais disponível.' using errcode = 'PT409';
  end if;
  if exists (select 1 from public.appointment_profile_accounts a
      where a.user_id = actor and a.active and a.profile_id = slot.professional_profile_id) then
    raise exception 'Este horário é seu como profissional; ele fica disponível para os clientes.' using errcode = '42501';
  end if;
  select * into offering from public.op_records
    where collection = 'activity_offerings' and id = slot.offering_id
      and coalesce((document ->> 'active')::boolean, true);
  if not found or coalesce(offering.document ->> 'professional_id', slot.professional_profile_id)
      is distinct from slot.professional_profile_id then
    raise exception 'Serviço indisponível para este profissional.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.op_records p where p.collection = 'profiles'
      and p.id = slot.professional_profile_id
      and coalesce((p.document ->> 'active')::boolean, true)
      and coalesce((p.document ->> 'published')::boolean, false)
      and coalesce(p.document -> 'roles', '[]'::jsonb) ? 'professional') then
    raise exception 'Profissional indisponível.' using errcode = '22023';
  end if;

  period := case when extract(hour from slot.starts_at at time zone 'America/Sao_Paulo') < 12 then 'manha'
                 when extract(hour from slot.starts_at at time zone 'America/Sao_Paulo') < 18 then 'tarde' else 'noite' end;
  receipt := public.submit_authenticated_appointment_request(p_idempotency_key, slot.offering_id,
    coalesce(offering.document ->> 'mode', 'presencial'),
    (slot.starts_at at time zone 'America/Sao_Paulo')::date, period);
  request_id := (receipt ->> 'id')::uuid;
  update public.appointment_requests set appointment_slot_id = slot.id where id = request_id;
  update public.appointment_slots set status = 'held', held_by_request_id = request_id, updated_at = now() where id = slot.id;
  insert into public.appointment_request_events(request_id, actor_id, event_type, to_status)
    values(request_id, actor, 'requested', 'recebida');
  return jsonb_build_object('id', request_id, 'status', 'recebida', 'replayed', false);
exception when unique_violation then
  raise exception 'Horário não está mais disponível.' using errcode = 'PT409';
end;
$function$;

CREATE OR REPLACE FUNCTION public.list_available_appointment_slots(p_offering_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case when (select auth.uid()) is null then '[]'::jsonb else coalesce(jsonb_agg(
    jsonb_build_object('id', s.id, 'offering_id', s.offering_id,
      'professional_profile_id', s.professional_profile_id,
      'starts_at', s.starts_at, 'ends_at', s.ends_at)
    order by s.starts_at
  ), '[]'::jsonb) end
  from public.appointment_slots s
  join public.op_records o on o.collection = 'activity_offerings' and o.id = s.offering_id
  join public.op_records p on p.collection = 'profiles' and p.id = s.professional_profile_id
  where s.status = 'available' and s.starts_at > now()
    and (p_offering_id is null or s.offering_id = p_offering_id)
    and coalesce((o.document ->> 'active')::boolean, true)
    and coalesce((p.document ->> 'active')::boolean, true)
    and coalesce((p.document ->> 'published')::boolean, false)
    and coalesce(p.document -> 'roles', '[]'::jsonb) ? 'professional'
    and not exists (
      select 1 from public.appointment_profile_accounts a
      where a.user_id = (select auth.uid()) and a.active and a.profile_id = s.professional_profile_id
    );
$function$;

-- Guarda de ativacao (ATEND-01) volta ao corpo anterior (sem a checagem de professional_id).
create or replace function public.appointment_offering_active_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_old text; v_new text;
begin
  v_old := public.appointment_offering_kind(old.document ->> 'definition_id');
  if tg_op = 'DELETE' then
    if v_old = 'appointment' then perform public.appointment_require_owner(); end if;
    return old;
  end if;
  v_new := public.appointment_offering_kind(new.document ->> 'definition_id');
  if coalesce((old.document ->> 'active')::boolean, true) is not distinct from coalesce((new.document ->> 'active')::boolean, true)
     and (old.document ->> 'definition_id') is not distinct from (new.document ->> 'definition_id')
     and new.collection = old.collection then
    return new;
  end if;
  if v_old = 'appointment' or v_new = 'appointment' then perform public.appointment_require_owner(); end if;
  return new;
end;
$$;

-- Confirmacao de reserva volta ao corpo de producao anterior a MP-02.
CREATE OR REPLACE FUNCTION public.confirm_appointment_request_reservation_core(p_request_id uuid, p_expected_updated_at timestamp with time zone, p_idempotency_key text, p_schedule jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor_id uuid := (select auth.uid());
  actor_name text;
  request public.appointment_requests%rowtype;
  previous public.op_requests%rowtype;
  current_revision bigint;
  digest text;
  schedule_id text;
  start_at timestamptz;
  end_at timestamptz;
  room_id text;
  client_id text;
  selected_offering_id text;
  selected_professional_id text;
  selected_client_id text;
  client_matches integer := 0;
  offering jsonb;
  professional jsonb;
  room jsonb;
  schedule_document jsonb;
  event jsonb;
  response jsonb;
begin
  if actor_id is null or not public.is_portal_admin() then
    raise exception 'Seu acesso não permite confirmar reservas.' using errcode = '42501';
  end if;
  if p_request_id is null or p_expected_updated_at is null
    or p_idempotency_key is null or char_length(p_idempotency_key) not between 3 and 160
    or jsonb_typeof(p_schedule) is distinct from 'object' then
    raise exception 'Dados da confirmação inválidos.' using errcode = '22023';
  end if;

  select coalesce(nullif(btrim(usuario.name), ''), usuario.email)
    into actor_name from public.users as usuario where usuario.id = actor_id;
  digest := md5(jsonb_build_object(
    'type', 'appointment.confirm_reservation',
    'request_id', p_request_id,
    'expected_updated_at', p_expected_updated_at,
    'schedule', p_schedule,
    'actor', actor_id
  )::text);

  -- A mesma trava usada por op_apply serializa reservas e torna a verificação
  -- de conflitos do trigger segura também entre sessões simultâneas.
  select revision into current_revision
    from public.op_meta where id = 1 for update;
  if current_revision is null then
    raise exception 'Operação do Instituto não inicializada.' using errcode = '55000';
  end if;

  select * into previous from public.op_requests where id = p_idempotency_key;
  if found then
    if previous.digest <> digest then
      raise exception 'Identificador reutilizado para outra operação.' using errcode = '22023';
    end if;
    return previous.result;
  end if;

  select * into request from public.appointment_requests
    where id = p_request_id for update;
  if not found then
    raise exception 'Solicitação inexistente ou inacessível.' using errcode = 'P0002';
  end if;
  if request.updated_at is distinct from p_expected_updated_at then
    raise exception 'A solicitação mudou. Recarregue antes de confirmar.' using errcode = 'PT409';
  end if;
  if request.reservation_schedule_id is not null then
    raise exception 'Esta solicitação já possui reserva.' using errcode = 'PT409';
  end if;
  if request.status not in ('recebida', 'em_contato') then
    raise exception 'O estado da solicitação não permite reserva.' using errcode = '22023';
  end if;
  selected_offering_id := nullif(btrim(p_schedule ->> 'offering_id'), '');
  selected_professional_id := nullif(btrim(p_schedule ->> 'professional_profile_id'), '');
  selected_client_id := nullif(btrim(p_schedule ->> 'client_profile_id'), '');
  if request.offering_id is not null then
    if selected_offering_id is not null and selected_offering_id is distinct from request.offering_id then
      raise exception 'A oferta selecionada diverge da solicitação autenticada.' using errcode = '22023';
    end if;
    selected_offering_id := request.offering_id;
  end if;
  if request.professional_profile_id is not null then
    if selected_professional_id is not null and selected_professional_id is distinct from request.professional_profile_id then
      raise exception 'O profissional selecionado diverge da solicitação autenticada.' using errcode = '22023';
    end if;
    selected_professional_id := request.professional_profile_id;
  end if;
  if selected_offering_id is null or selected_professional_id is null then
    raise exception 'Selecione oferta e profissional operacionais.' using errcode = '22023';
  end if;

  select document into offering from public.op_records
    where collection = 'activity_offerings' and id = selected_offering_id;
  select document into professional from public.op_records
    where collection = 'profiles' and id = selected_professional_id;
  if offering is null or coalesce((offering ->> 'active')::boolean, true) is not true
    or professional is null
    or coalesce((professional ->> 'active')::boolean, true) is not true
    or not coalesce(professional -> 'roles', '[]'::jsonb) ? 'professional' then
    raise exception 'Oferta ou profissional indisponível.' using errcode = '22023';
  end if;
  if coalesce(offering ->> 'mode', 'presencial') is distinct from request.modality then
    raise exception 'Modalidade incompatível com a oferta.' using errcode = '22023';
  end if;
  if offering ->> 'professional_id' is not null
    and offering ->> 'professional_id' is distinct from selected_professional_id then
    raise exception 'Profissional incompatível com a oferta.' using errcode = '22023';
  end if;
  if offering ->> 'professional_id' is null and not exists (
    select 1 from public.op_records as link
    where link.collection = 'offering_professionals'
      and link.document ->> 'offering_id' = selected_offering_id
      and link.document ->> 'professional_id' = selected_professional_id
      and coalesce((link.document ->> 'active')::boolean, true)
  ) then
    raise exception 'Profissional não vinculado à oferta.' using errcode = '22023';
  end if;

  begin
    start_at := (p_schedule ->> 'starts_at')::timestamptz;
    end_at := (p_schedule ->> 'ends_at')::timestamptz;
  exception when invalid_text_representation or datetime_field_overflow then
    raise exception 'Horário da reserva inválido.' using errcode = '22023';
  end;
  if start_at is null or end_at is null or start_at <= clock_timestamp()
    or end_at <= start_at or end_at - start_at > interval '24 hours' then
    raise exception 'Horário da reserva inválido.' using errcode = '22023';
  end if;
  room_id := nullif(btrim(p_schedule ->> 'room_id'), '');
  if request.modality = 'online' and room_id is not null then
    raise exception 'Atendimento online não pode ter sala física.' using errcode = '22023';
  end if;
  if request.modality = 'presencial' and room_id is null then
    raise exception 'Escolha uma sala para o atendimento presencial.' using errcode = '22023';
  end if;
  if room_id is not null then
    select document into room from public.op_records
      where collection = 'rooms' and id = room_id;
    if room is null or room ->> 'status' <> 'available'
      or coalesce((room ->> 'capacity')::integer, 0) < 1 then
      raise exception 'Sala indisponível.' using errcode = '23514';
    end if;
    if coalesce(room ->> 'opens_at', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      or coalesce(room ->> 'closes_at', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      raise exception 'Horário de funcionamento da sala inválido.' using errcode = '22023';
    end if;
    if (start_at at time zone 'America/Sao_Paulo')::date
        <> (end_at at time zone 'America/Sao_Paulo')::date
      or (start_at at time zone 'America/Sao_Paulo')::time < (room ->> 'opens_at')::time
      or (end_at at time zone 'America/Sao_Paulo')::time > (room ->> 'closes_at')::time then
      raise exception 'Reserva fora do horário de funcionamento da sala.' using errcode = '22023';
    end if;
    if exists (
      select 1 from public.op_records as maintenance
      where maintenance.collection = 'maintenance_orders'
        and maintenance.document ->> 'room_id' = room_id
        and maintenance.document ->> 'status' = 'open'
    ) then
      raise exception 'Sala em manutenção.' using errcode = '23514';
    end if;
  end if;

  if request.requester_user_id is not null then
    select id into client_id from public.op_records
      where collection = 'profiles' and id = request.requester_user_id::text
        and coalesce(document -> 'roles', '[]'::jsonb) ? 'client';
  end if;
  if client_id is null and request.contact_type = 'email' then
    select min(id), count(*)::integer into client_id, client_matches
    from public.op_records
    where collection = 'profiles'
      and lower(document ->> 'email') = lower(request.contact)
      and coalesce(document -> 'roles', '[]'::jsonb) ? 'client';
    if client_matches > 1 or (request.requester_user_id is not null and client_matches <> 1) then
      raise exception 'Solicitante sem cadastro operacional inequívoco.' using errcode = '22023';
    end if;
    if client_matches = 0 then client_id := null; end if;
  end if;
  if client_id is not null and selected_client_id is not null and selected_client_id is distinct from client_id then
    raise exception 'O cliente selecionado diverge da identidade da solicitação.' using errcode = '22023';
  end if;
  if client_id is null then
    if selected_client_id is null then
      raise exception 'Selecione o cliente operacional da solicitação pública.' using errcode = '22023';
    end if;
    select id into client_id from public.op_records
      where collection = 'profiles' and id = selected_client_id
        and coalesce(document -> 'roles', '[]'::jsonb) ? 'client'
        and coalesce((document ->> 'active')::boolean, true);
    if client_id is null then
      raise exception 'Cliente operacional inválido.' using errcode = '22023';
    end if;
  end if;
  schedule_id := gen_random_uuid()::text;
  schedule_document := jsonb_strip_nulls(jsonb_build_object(
    'id', schedule_id,
    'title', request.service,
    'kind', 'appointment',
    'origin', 'appointment_request',
    'appointment_request_id', request.id,
    'offering_id', selected_offering_id,
    'professional_id', selected_professional_id,
    'client_id', client_id,
    'mode', request.modality,
    'room_id', room_id,
    'starts_at', to_char(start_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'ends_at', to_char(end_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'participants', 1,
    'setup_minutes', 0,
    'teardown_minutes', 0,
    'status', 'booked',
    'notes', nullif(left(btrim(p_schedule ->> 'notes'), 1000), ''),
    'created_at', to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updated_at', to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  ));

  update public.appointment_requests
    set offering_id = selected_offering_id,
        professional_profile_id = selected_professional_id,
        reservation_schedule_id = schedule_id,
        reservation_confirmed_at = clock_timestamp(),
        reservation_confirmed_by = actor_id,
        status = 'encerrada'
    where id = request.id and reservation_schedule_id is null;
  if not found then
    raise exception 'Esta solicitação já possui reserva.' using errcode = 'PT409';
  end if;

  insert into public.op_records (collection, id, document, updated_at)
    values ('schedule_items', schedule_id, schedule_document, clock_timestamp());

  event := jsonb_build_object(
    'id', gen_random_uuid()::text,
    'actor', coalesce(actor_name, 'Administração Potala'),
    'at', to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'action', 'appointment.confirm_reservation',
    'reason', '',
    'changes', jsonb_build_array(
      jsonb_build_object('table', 'schedule_items', 'id', schedule_id, 'before', null, 'after', schedule_document),
      jsonb_build_object('table', 'appointment_requests', 'id', request.id, 'reservation_schedule_id', schedule_id)
    )
  );
  insert into public.op_records (collection, id, document, updated_at)
    values ('audit_events', event ->> 'id', event, clock_timestamp());
  update public.op_meta set revision = current_revision + 1 where id = 1;

  response := jsonb_build_object(
    'result', jsonb_build_object('request_id', request.id, 'schedule_id', schedule_id, 'status', 'encerrada'),
    'revision', current_revision + 1
  );
  insert into public.op_requests (id, digest, result)
    values (p_idempotency_key, digest, response);
  return response;
end;
$function$;
drop function if exists public.convert_appointment_offering_to_multi(text, text[]);
drop function if exists public.appointment_request_professional_retained(uuid, text, text);
drop function if exists public.appointment_require_active_owner();

-- A regra so pode ser removida depois que nenhuma funcao a referencia (as funcoes acima ja foram restauradas).
drop function if exists public.appointment_professional_authorized(text, text, boolean);
