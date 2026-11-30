-- MP-02: associacao multiprofissional segura (aditiva e reversivel; nenhum dado e alterado ou convertido).
--
-- Modelo: uma oferta de atendimento pode ser exercida por varios profissionais. A autorizacao institucional e
-- `offering_professionals` (oferta + profissional + active). Regra unica `appointment_professional_authorized`:
--   * oferta existente, ativa, de atividade do tipo "appointment";
--   * profissional com perfil ativo e papel "professional" (e publicado, quando o caminho exige);
--   * PRECEDENCIA: oferta LEGADA (document.professional_id preenchido) autoriza SOMENTE esse profissional; vinculos
--     adicionais NAO ampliam a oferta legada. Oferta SEM professional_id (multiprofissional) autoriza somente quem tem
--     vinculo explicito e ativo. Nao ha uniao permissiva e nenhuma oferta e convertida automaticamente.
-- Migrar uma oferta legada para multiprofissional e ato explicito do Owner, em uma unica operacao auditada: habilitar
-- os profissionais (inclusive o original) e so entao esvaziar professional_id; sem ao menos um vinculo ativo e valido
-- ao final da transacao a operacao e recusada.
--
-- Nao altera precos, politicas, PAY-01..PAY-11, charges_enabled, cron nem segredos.

create function public.appointment_professional_authorized(
  p_offering_id text, p_professional_id text, p_require_published boolean default true
) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from public.op_records o
      join public.op_records d on d.collection = 'activity_definitions' and d.id = o.document ->> 'definition_id'
      join public.op_records p on p.collection = 'profiles' and p.id = p_professional_id
     where o.collection = 'activity_offerings' and o.id = p_offering_id
       and d.document ->> 'kind' = 'appointment'
       and coalesce((o.document ->> 'active')::boolean, true)
       and coalesce((p.document ->> 'active')::boolean, true)
       and (not p_require_published or coalesce((p.document ->> 'published')::boolean, false))
       and coalesce(p.document -> 'roles', '[]'::jsonb) ? 'professional'
       and case
             when o.document ->> 'professional_id' is not null then o.document ->> 'professional_id' = p_professional_id
             else exists (
               select 1 from public.op_records l
                where l.collection = 'offering_professionals'
                  and l.document ->> 'offering_id' = o.id
                  and l.document ->> 'professional_id' = p_professional_id
                  and coalesce((l.document ->> 'active')::boolean, true))
           end
  )
$$;
revoke all on function public.appointment_professional_authorized(text, text, boolean) from public, anon, authenticated;

-- Um mesmo profissional nao pode ter dois vinculos equivalentes com a mesma oferta (desativar e reativar o mesmo registro).
-- Producao tem 1 vinculo, sem duplicidade (conferido antes desta migration).
create unique index offering_professionals_par_uidx on public.op_records
  ((document ->> 'offering_id'), (document ->> 'professional_id'))
  where collection = 'offering_professionals';

-- Vinculo de oferta de ATENDIMENTO: so o Owner cria ou altera; referencias validas; identidade do par imutavel
-- (para trocar o profissional, cria-se outro vinculo); nada e apagado (retirar = active=false, historico preservado).
-- Vinculos de ofertas que nao sao de atendimento (cursos) continuam como antes.
create function public.appointment_offering_professional_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_off text; v_kind text;
begin
  v_off := coalesce(case when tg_op = 'DELETE' then old.document ->> 'offering_id' else new.document ->> 'offering_id' end, '');
  select public.appointment_offering_kind(o.document ->> 'definition_id') into v_kind
    from public.op_records o where o.collection = 'activity_offerings' and o.id = v_off;
  if v_kind is distinct from 'appointment' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    perform public.appointment_require_owner();
    raise exception 'Vinculos de atendimento nao sao apagados: desative o vinculo para preservar o historico.' using errcode = '23503';
  end if;
  if tg_op = 'UPDATE' then
    if (old.document ->> 'offering_id') is distinct from (new.document ->> 'offering_id')
       or (old.document ->> 'professional_id') is distinct from (new.document ->> 'professional_id') then
      perform public.appointment_require_owner();
      raise exception 'O par oferta/profissional de um vinculo nao muda: crie outro vinculo.' using errcode = '23514';
    end if;
    if coalesce((old.document ->> 'active')::boolean, true) is not distinct from coalesce((new.document ->> 'active')::boolean, true) then
      return new;
    end if;
  end if;
  perform public.appointment_require_owner();
  if nullif(btrim(new.document ->> 'professional_id'), '') is null
     or not exists (select 1 from public.op_records p where p.collection = 'profiles' and p.id = new.document ->> 'professional_id'
                      and coalesce(p.document -> 'roles', '[]'::jsonb) ? 'professional') then
    raise exception 'O vinculo exige um profissional cadastrado com papel de profissional.' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.appointment_offering_professional_guard() from public, anon, authenticated;

create trigger appointment_offering_professional_guard before insert or update on public.op_records
for each row when (new.collection = 'offering_professionals')
execute function public.appointment_offering_professional_guard();
create trigger appointment_offering_professional_guard_delete before delete on public.op_records
for each row when (old.collection = 'offering_professionals')
execute function public.appointment_offering_professional_guard();

-- Oferta de atendimento: alem de active/atividade/apagar (ATEND-01), trocar o profissional fixo tambem exige o Owner;
-- sem isso um admin sem o papel de Owner reatribuiria a oferta legada a outro profissional.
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
     and (old.document ->> 'professional_id') is not distinct from (new.document ->> 'professional_id')
     and new.collection = old.collection then
    return new;
  end if;
  if v_old = 'appointment' or v_new = 'appointment' then perform public.appointment_require_owner(); end if;
  return new;
end;
$$;

-- Passagem legado -> multiprofissional (professional_id vira nulo): ao final da transacao precisa existir ao menos um
-- vinculo ativo com profissional valido, ou a oferta ficaria sem ninguem autorizado.
create function public.appointment_offering_open_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.appointment_offering_kind(new.document ->> 'definition_id') = 'appointment'
     and exists (select 1 from public.op_records o where o.collection = 'activity_offerings' and o.id = new.id
                   and o.document ->> 'professional_id' is null and coalesce((o.document ->> 'active')::boolean, true))
     and not exists (
       select 1 from public.op_records l join public.op_records p on p.collection = 'profiles' and p.id = l.document ->> 'professional_id'
        where l.collection = 'offering_professionals' and l.document ->> 'offering_id' = new.id
          and coalesce((l.document ->> 'active')::boolean, true)
          and coalesce((p.document ->> 'active')::boolean, true)
          and coalesce(p.document -> 'roles', '[]'::jsonb) ? 'professional') then
    raise exception 'Habilite ao menos um profissional antes de abrir a oferta a varios profissionais.' using errcode = 'PT422';
  end if;
  return null;
end;
$$;
revoke all on function public.appointment_offering_open_check() from public, anon, authenticated;

create constraint trigger appointment_offering_open_check after update on public.op_records
deferrable initially deferred
for each row when (old.collection = 'activity_offerings'
                   and old.document ->> 'professional_id' is not null and new.document ->> 'professional_id' is null)
execute function public.appointment_offering_open_check();

-- create_appointment_slot: oferta e profissional passam pela regra unica (antes: qualquer profissional em oferta sem profissional fixo).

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
  if not found or professional_id is null or not public.appointment_professional_authorized(offering.id, professional_id, true) then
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

-- submit_appointment_slot_request: idem; o slot nao basta, o vinculo precisa estar vigente.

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
  if not found or not public.appointment_professional_authorized(slot.offering_id, slot.professional_profile_id, true) then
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

-- list_available_appointment_slots: nao oferece horario de profissional sem autorizacao vigente.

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
    and public.appointment_professional_authorized(s.offering_id, s.professional_profile_id, true)
    and not exists (
      select 1 from public.appointment_profile_accounts a
      where a.user_id = (select auth.uid()) and a.active and a.profile_id = s.professional_profile_id
    );
$function$;

-- Somente usuario autenticado que seja o Owner ATIVO (nao aceita manutencao privilegiada sem usuario).
create function public.appointment_require_active_owner() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or not public.course_payment_is_owner() then
    raise exception 'Somente o Owner ativo pode concluir esta operacao.' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.appointment_require_active_owner() from public, anon, authenticated;

-- Excecao de VINCULO para pedido anterior a revogacao. Separa quatro coisas, todas exigidas:
--   1. autorizacao historica: o profissional e o do horario que este pedido segura (nao se troca o profissional);
--   2. reserva/disponibilidade: o horario ainda e deste pedido (held/booked) e ainda nao comecou;
--   3. situacao financeira: nenhuma cobranca em aberto/pendente; se existir cobranca, so passa quando o pagamento ja
--      libera a confirmacao (pay_payment_allows_confirmation: recebido/confirmado e elegivel). Pendente, tardio, em revisao,
--      estornado ou divergente NAO passam;
--   4. permissao: quem usa a excecao e verificado fora daqui (Owner ativo).
-- Nao cria cobranca, nao muda estado de pagamento e nao autoriza novo pedido, horario ou cobranca.
create function public.appointment_request_professional_retained(p_request_id uuid, p_offering_id text, p_professional_id text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.appointment_requests r
      join public.appointment_slots s on s.id = r.appointment_slot_id
     where r.id = p_request_id and r.offering_id = p_offering_id and s.offering_id = p_offering_id
       and s.professional_profile_id = p_professional_id
       and (r.professional_profile_id is null or r.professional_profile_id = p_professional_id)
       and s.held_by_request_id = r.id and s.status in ('held', 'booked') and s.starts_at > now()
       and (not exists (select 1 from public.appointment_payments pay where pay.request_id = r.id
                          and pay.status in ('criando', 'aguardando_pagamento', 'em_processamento', 'confirmado', 'recebido',
                                             'vencido', 'em_contestacao', 'divergente'))
            or public.pay_payment_allows_confirmation(r.id))
  )
$$;
revoke all on function public.appointment_request_professional_retained(uuid, text, text) from public, anon, authenticated;

-- confirm_appointment_request_reservation_core: mesma regra de vinculo, com a excecao acima (somente Owner).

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
  v_unlinked boolean;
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
  -- MP-02: a regra de vinculo vale para toda confirmacao nova. EXCECAO unica e auditavel: pedido que ja segura o horario do
  -- profissional (ou ja tem cobranca registrada) pode ser confirmado pelo Owner mesmo depois de o vinculo ser revogado; a
  -- revogacao impede novos pedidos e cobrancas, mas nao apaga nem torna irrecuperavel uma obrigacao anterior.
  v_unlinked := (offering ->> 'professional_id' is not null
      and offering ->> 'professional_id' is distinct from selected_professional_id)
    or (offering ->> 'professional_id' is null and not exists (
      select 1 from public.op_records as link
      where link.collection = 'offering_professionals'
        and link.document ->> 'offering_id' = selected_offering_id
        and link.document ->> 'professional_id' = selected_professional_id
        and coalesce((link.document ->> 'active')::boolean, true)
    ));
  if v_unlinked then
    if not public.appointment_request_professional_retained(request.id, selected_offering_id, selected_professional_id) then
      if offering ->> 'professional_id' is not null then
        raise exception 'Profissional incompatível com a oferta.' using errcode = '22023';
      end if;
      raise exception 'Profissional não vinculado à oferta.' using errcode = '22023';
    end if;
    perform public.appointment_require_active_owner();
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

-- Conversao legado -> multiprofissional em UMA transacao (uma chamada de RPC). Somente o Owner ativo.
-- Contrato: convert_appointment_offering_to_multi(p_offering_id text, p_professionals text[]) returns jsonb
--   * lista obrigatoria, sem vazio/duplicado/branco, todos com perfil ativo e papel "professional";
--   * oferta legada: a lista PRECISA incluir o profissional fixo atual (preservado no conjunto autorizado); os vinculos ativos
--     fora da lista (inertes enquanto a oferta era legada) sao DESATIVADOS para que o conjunto final seja exatamente a lista;
--   * oferta ja multiprofissional: mesma lista (qualquer ordem) -> replayed=true sem gravar; lista diferente -> PT409
--     (a manutencao de vinculos existente continua sendo o caminho para alterar o conjunto);
--   * serializa por oferta (lock advisory) e pelo mesmo contador de revisao do op_apply; grava auditoria; nao toca em
--     horarios, pedidos, consultas, precos nem pagamentos.
create function public.convert_appointment_offering_to_multi(p_offering_id text, p_professionals text[])
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  actor_name text;
  v_rev bigint;
  off public.op_records%rowtype;
  v_legacy text;
  v_n integer;
  v_sorted text[];
  v_active text[];
  pid text;
  lnk public.op_records%rowtype;
  v_created text[] := '{}';
  v_reactivated text[] := '{}';
  v_deactivated text[] := '{}';
  v_changes jsonb := '[]'::jsonb;
  v_doc jsonb;
  v_id text;
  v_event jsonb;
  v_now text := to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  if actor is null or not public.course_payment_is_owner() then
    raise exception 'Somente o Owner converte ofertas de atendimento.' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_offering_id, '')), '') is null or p_professionals is null then
    raise exception 'Dados da conversao invalidos.' using errcode = '22023';
  end if;
  v_n := coalesce(array_length(p_professionals, 1), 0);
  if v_n = 0 then raise exception 'Informe ao menos um profissional.' using errcode = '22023'; end if;
  if v_n > 50 then raise exception 'Lista de profissionais grande demais.' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_professionals) as x where x is null or btrim(x) = '' or x <> btrim(x)) then
    raise exception 'A lista tem profissional vazio ou invalido.' using errcode = '22023';
  end if;
  if (select count(distinct x) from unnest(p_professionals) as x) <> v_n then
    raise exception 'A lista tem profissional repetido.' using errcode = '22023';
  end if;
  select array_agg(x order by x) into v_sorted from unnest(p_professionals) as x;

  -- Serializa conversoes da mesma oferta e usa a mesma trava de revisao do op_apply.
  perform pg_advisory_xact_lock(hashtextextended('appointment-offering-convert:' || p_offering_id, 0));
  select revision into v_rev from public.op_meta where id = 1 for update;
  if v_rev is null then raise exception 'Operacao do Instituto nao inicializada.' using errcode = '55000'; end if;

  select * into off from public.op_records where collection = 'activity_offerings' and id = p_offering_id for update;
  if not found or public.appointment_offering_kind(off.document ->> 'definition_id') is distinct from 'appointment' then
    raise exception 'Oferta de atendimento inexistente.' using errcode = '22023';
  end if;
  v_legacy := off.document ->> 'professional_id';

  foreach pid in array v_sorted loop
    if not exists (select 1 from public.op_records p where p.collection = 'profiles' and p.id = pid
                     and coalesce((p.document ->> 'active')::boolean, true)
                     and coalesce(p.document -> 'roles', '[]'::jsonb) ? 'professional') then
      raise exception 'Profissional invalido ou inativo na lista.' using errcode = '22023';
    end if;
  end loop;

  select coalesce(array_agg(l.document ->> 'professional_id' order by l.document ->> 'professional_id'), '{}') into v_active
    from public.op_records l
   where l.collection = 'offering_professionals' and l.document ->> 'offering_id' = p_offering_id
     and coalesce((l.document ->> 'active')::boolean, true);

  if v_legacy is null then
    if v_active = v_sorted then
      return jsonb_build_object('offering_id', p_offering_id, 'replayed', true, 'professionals', to_jsonb(v_sorted), 'revision', v_rev);
    end if;
    raise exception 'A oferta ja e multiprofissional com outro conjunto de profissionais; use a manutencao de vinculos.' using errcode = 'PT409';
  end if;
  if not (v_legacy = any (v_sorted)) then
    raise exception 'A lista precisa incluir o profissional atual da oferta.' using errcode = '22023';
  end if;

  foreach pid in array v_sorted loop
    select * into lnk from public.op_records l
     where l.collection = 'offering_professionals' and l.document ->> 'offering_id' = p_offering_id and l.document ->> 'professional_id' = pid
     for update;
    if not found then
      v_id := gen_random_uuid()::text;
      v_doc := jsonb_build_object('id', v_id, 'offering_id', p_offering_id, 'professional_id', pid, 'active', true);
      insert into public.op_records (collection, id, document, updated_at) values ('offering_professionals', v_id, v_doc, clock_timestamp());
      v_created := v_created || pid;
      v_changes := v_changes || jsonb_build_object('collection', 'offering_professionals', 'id', v_id, 'before', null, 'after', v_doc);
    elsif not coalesce((lnk.document ->> 'active')::boolean, true) then
      v_doc := lnk.document || jsonb_build_object('active', true);
      update public.op_records set document = v_doc, updated_at = clock_timestamp() where collection = 'offering_professionals' and id = lnk.id;
      v_reactivated := v_reactivated || pid;
      v_changes := v_changes || jsonb_build_object('collection', 'offering_professionals', 'id', lnk.id, 'before', lnk.document, 'after', v_doc);
    end if;
  end loop;
  for lnk in select * from public.op_records l
              where l.collection = 'offering_professionals' and l.document ->> 'offering_id' = p_offering_id
                and coalesce((l.document ->> 'active')::boolean, true) and not (l.document ->> 'professional_id' = any (v_sorted)) loop
    v_doc := lnk.document || jsonb_build_object('active', false);
    update public.op_records set document = v_doc, updated_at = clock_timestamp() where collection = 'offering_professionals' and id = lnk.id;
    v_deactivated := v_deactivated || (lnk.document ->> 'professional_id');
    v_changes := v_changes || jsonb_build_object('collection', 'offering_professionals', 'id', lnk.id, 'before', lnk.document, 'after', v_doc);
  end loop;

  v_doc := off.document - 'professional_id';
  update public.op_records set document = v_doc, updated_at = clock_timestamp() where collection = 'activity_offerings' and id = p_offering_id;
  v_changes := v_changes || jsonb_build_object('collection', 'activity_offerings', 'id', p_offering_id, 'before', off.document, 'after', v_doc);

  select coalesce(nullif(btrim(u.name), ''), u.email) into actor_name from public.users u where u.id = actor;
  v_event := jsonb_build_object('id', gen_random_uuid()::text, 'actor', coalesce(actor_name, 'Owner'), 'at', v_now,
    'action', 'appointment.convert_offering_to_multi', 'reason', '', 'changes', v_changes);
  insert into public.op_records (collection, id, document, updated_at) values ('audit_events', v_event ->> 'id', v_event, clock_timestamp());
  update public.op_meta set revision = v_rev + 1 where id = 1;

  return jsonb_build_object('offering_id', p_offering_id, 'replayed', false, 'previous_professional_id', v_legacy,
    'professionals', to_jsonb(v_sorted), 'links_created', to_jsonb(v_created), 'links_reactivated', to_jsonb(v_reactivated),
    'links_deactivated', to_jsonb(v_deactivated), 'revision', v_rev + 1);
end;
$$;
revoke all on function public.convert_appointment_offering_to_multi(text, text[]) from public, anon, authenticated;
grant execute on function public.convert_appointment_offering_to_multi(text, text[]) to authenticated;

-- Reserva confirmada a partir de pedido: criar ou trocar oferta/profissional exige autorizacao vigente (a confirmacao ja
-- validava; isto fecha tambem a edicao posterior da consulta pela agenda). Nao se aplica a itens de outra origem.
create function public.appointment_schedule_professional_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE'
     and (old.document ->> 'offering_id') is not distinct from (new.document ->> 'offering_id')
     and (old.document ->> 'professional_id') is not distinct from (new.document ->> 'professional_id') then
    return new;
  end if;
  if new.document ->> 'offering_id' is not null and new.document ->> 'professional_id' is not null
     and not public.appointment_professional_authorized(new.document ->> 'offering_id', new.document ->> 'professional_id', false) then
    -- Reserva criada pela confirmacao de pedido que ja retem este profissional (ver appointment_request_professional_retained).
    if new.document ->> 'appointment_request_id' ~ '^[0-9a-fA-F-]{36}$'
       and public.appointment_request_professional_retained((new.document ->> 'appointment_request_id')::uuid,
             new.document ->> 'offering_id', new.document ->> 'professional_id') then
      perform public.appointment_require_active_owner();
      return new;
    end if;
    raise exception 'Profissional nao autorizado para a oferta desta consulta.' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.appointment_schedule_professional_guard() from public, anon, authenticated;

create trigger appointment_schedule_professional_guard before insert or update on public.op_records
for each row when (new.collection = 'schedule_items' and new.document ->> 'origin' = 'appointment_request')
execute function public.appointment_schedule_professional_guard();

-- NOVA cobranca so nasce com profissional autorizado (o do pedido, ou o do horario reservado). Cobranca ja criada nao e
-- reavaliada: o insert so ocorre quando nao ha cobranca aberta (PAY-01 devolve a existente antes), logo reconciliacao
-- e webhook de pagamentos existentes nao dependem desta guarda. Nao altera nenhuma funcao PAY.
create function public.appointment_payment_professional_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_prof text;
begin
  select coalesce(r.professional_profile_id, s.professional_profile_id) into v_prof
    from public.appointment_requests r
    left join public.appointment_slots s on s.id = r.appointment_slot_id
   where r.id = new.request_id;
  if v_prof is not null and not public.appointment_professional_authorized(new.offering_id, v_prof, false) then
    raise exception 'Profissional sem autorizacao vigente: novas cobrancas estao bloqueadas.' using errcode = 'PT503';
  end if;
  return new;
end;
$$;
revoke all on function public.appointment_payment_professional_guard() from public, anon, authenticated;

create trigger appointment_payment_professional_guard before insert on public.appointment_payments
for each row execute function public.appointment_payment_professional_guard();
