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
  if actor is null or not public.is_portal_admin() then raise exception 'Acesso administrativo necess├írio.' using errcode='42501'; end if;
  if jsonb_typeof(p_details) is distinct from 'object' then raise exception 'Dados do hor├írio inv├ílidos.' using errcode='22023'; end if;
  begin start_at := (p_details ->> 'starts_at')::timestamptz; end_at := (p_details ->> 'ends_at')::timestamptz;
  exception when others then raise exception 'Datas do hor├írio inv├ílidas.' using errcode='22023'; end;
  if start_at <= now() or end_at <= start_at or end_at-start_at > interval '12 hours' then
    raise exception 'Per├¡odo do hor├írio inv├ílido.' using errcode='22023';
  end if;
  select * into offering from public.op_records where collection='activity_offerings'
    and id=nullif(btrim(p_details ->> 'offering_id'),'') and coalesce((document->>'active')::boolean,true);
  if not found or professional_id is null or coalesce(offering.document->>'professional_id',professional_id) is distinct from professional_id then
    raise exception 'Oferta e profissional incompat├¡veis.' using errcode='22023';
  end if;
  if coalesce(offering.document->>'mode','presencial') = 'online' and selected_room_id is not null then
    raise exception 'Atendimento online n├úo aceita sala f├¡sica.' using errcode='22023';
  end if;
  if coalesce(offering.document->>'mode','presencial') = 'presencial' then
    if selected_room_id is null then
      raise exception 'Selecione uma sala para o atendimento presencial.' using errcode='22023';
    end if;
    select document into room from public.op_records where collection='rooms' and id=selected_room_id;
    if room is null or room->>'status' <> 'available' or coalesce((room->>'capacity')::integer,0) < 1 then
      raise exception 'Sala indispon├¡vel.' using errcode='23514';
    end if;
    if coalesce(room->>'opens_at','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      or coalesce(room->>'closes_at','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      raise exception 'Hor├írio de funcionamento da sala inv├ílido.' using errcode='22023';
    end if;
    if (start_at at time zone 'America/Sao_Paulo')::date <> (end_at at time zone 'America/Sao_Paulo')::date
      or (start_at at time zone 'America/Sao_Paulo')::time < (room->>'opens_at')::time
      or (end_at at time zone 'America/Sao_Paulo')::time > (room->>'closes_at')::time then
      raise exception 'Hor├írio fora do funcionamento da sala.' using errcode='22023';
    end if;
  end if;
  if not exists(select 1 from public.op_records p where p.collection='profiles' and p.id=professional_id
    and coalesce((p.document->>'active')::boolean,true) and coalesce((p.document->>'published')::boolean,false)
    and coalesce(p.document->'roles','[]'::jsonb) ? 'professional') then
    raise exception 'Profissional indispon├¡vel.' using errcode='22023';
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
    raise exception 'O profissional j├í possui hor├írio sobreposto.' using errcode='PT409';
  end if;
  if selected_room_id is not null and exists(select 1 from public.appointment_slots s
    where s.room_id=selected_room_id and s.status <> 'cancelled'
      and s.starts_at < end_at and start_at < s.ends_at) then
    raise exception 'A sala j├í possui hor├írio sobreposto.' using errcode='PT409';
  end if;
  if exists(select 1 from public.op_records schedule where schedule.collection='schedule_items'
    and coalesce(schedule.document->>'status','booked') = 'booked'
    and (schedule.document->>'starts_at')::timestamptz < end_at
    and start_at < (schedule.document->>'ends_at')::timestamptz
    and (schedule.document->>'professional_id'=professional_id
      or (selected_room_id is not null and schedule.document->>'room_id'=selected_room_id))) then
    raise exception 'O hor├írio conflita com a agenda operacional.' using errcode='PT409';
  end if;
  insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,room_id,created_by)
    values(offering.id,professional_id,start_at,end_at,selected_room_id,actor)
    returning * into slot;
  return jsonb_build_object('id',slot.id,'status',slot.status,'starts_at',slot.starts_at,'ends_at',slot.ends_at);
exception when unique_violation then raise exception 'J├í existe hor├írio para o profissional neste per├¡odo.' using errcode='PT409';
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
  if p_idempotency_key is null or p_slot_id is null then raise exception 'Escolha um hor├írio v├ílido.' using errcode = '22023'; end if;

  select * into prior from public.appointment_requests where idempotency_key = p_idempotency_key;
  if found then
    if prior.requester_user_id is distinct from actor or prior.appointment_slot_id is distinct from p_slot_id then
      raise exception 'Chave reutilizada com outro hor├írio.' using errcode = 'PT409';
    end if;
    return jsonb_build_object('id', prior.id, 'status', prior.status, 'replayed', true);
  end if;

  select * into slot from public.appointment_slots where id = p_slot_id for update;
  if not found or slot.status <> 'available' or slot.starts_at <= now() then
    raise exception 'Hor├írio n├úo est├í mais dispon├¡vel.' using errcode = 'PT409';
  end if;
  if exists (select 1 from public.appointment_profile_accounts a
      where a.user_id = actor and a.active and a.profile_id = slot.professional_profile_id) then
    raise exception 'Este hor├írio ├® seu como profissional; ele fica dispon├¡vel para os clientes.' using errcode = '42501';
  end if;
  select * into offering from public.op_records
    where collection = 'activity_offerings' and id = slot.offering_id
      and coalesce((document ->> 'active')::boolean, true);
  if not found or coalesce(offering.document ->> 'professional_id', slot.professional_profile_id)
      is distinct from slot.professional_profile_id then
    raise exception 'Servi├ºo indispon├¡vel para este profissional.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.op_records p where p.collection = 'profiles'
      and p.id = slot.professional_profile_id
      and coalesce((p.document ->> 'active')::boolean, true)
      and coalesce((p.document ->> 'published')::boolean, false)
      and coalesce(p.document -> 'roles', '[]'::jsonb) ? 'professional') then
    raise exception 'Profissional indispon├¡vel.' using errcode = '22023';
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
  raise exception 'Hor├írio n├úo est├í mais dispon├¡vel.' using errcode = 'PT409';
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

-- A regra so pode ser removida depois que nenhuma funcao a referencia (as funcoes acima ja foram restauradas).
drop function if exists public.appointment_professional_authorized(text, text, boolean);
