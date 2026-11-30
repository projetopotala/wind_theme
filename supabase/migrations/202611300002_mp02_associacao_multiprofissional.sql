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
  if actor is null or not public.is_portal_admin() then raise exception 'Acesso administrativo necess├írio.' using errcode='42501'; end if;
  if jsonb_typeof(p_details) is distinct from 'object' then raise exception 'Dados do hor├írio inv├ílidos.' using errcode='22023'; end if;
  begin start_at := (p_details ->> 'starts_at')::timestamptz; end_at := (p_details ->> 'ends_at')::timestamptz;
  exception when others then raise exception 'Datas do hor├írio inv├ílidas.' using errcode='22023'; end;
  if start_at <= now() or end_at <= start_at or end_at-start_at > interval '12 hours' then
    raise exception 'Per├¡odo do hor├írio inv├ílido.' using errcode='22023';
  end if;
  select * into offering from public.op_records where collection='activity_offerings'
    and id=nullif(btrim(p_details ->> 'offering_id'),'') and coalesce((document->>'active')::boolean,true);
  if not found or professional_id is null or not public.appointment_professional_authorized(offering.id, professional_id, true) then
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
  if not found or not public.appointment_professional_authorized(slot.offering_id, slot.professional_profile_id, true) then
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
