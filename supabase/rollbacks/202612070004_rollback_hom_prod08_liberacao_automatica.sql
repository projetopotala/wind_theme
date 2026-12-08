-- HOM-PROD-08: reversao da migration 202612070004. NAO APLICADA.
-- Devolve o nucleo, o wrapper e course_pix_apply_event ao texto de producao e remove os objetos novos.
-- RECUSA se houver QUALQUER item da fila de confirmacao automatica (pendente, com ou sem tentativa; confirmado; bloqueado),
-- trilha de tentativas, pendencia do Owner do tipo novo ou matricula pendente: tratar antes, para nao perder auditoria,
-- trilha de tentativas nem deixar pagamento sem desfecho. Reservas ja confirmadas permanecem (sao dados do Instituto).
-- A linha 202612070004 do historico so sai com migration repair (autorizacao propria).
begin;

do $$
begin
  if exists (select 1 from public.pay_auto_confirmations where status in ('confirmado', 'ja_reservado', 'bloqueado', 'pendente') or attempts > 0)
     or exists (select 1 from public.pay_reconciliation_log where kind = 'confirmacao_automatica_bloqueada')
     or exists (select 1 from public.course_pix_payments where enrollment_outcome = 'matricula_pendente') then
    raise exception 'Ha registros da HOM-PROD-08; trate-os antes de reverter.' using errcode = '55000';
  end if;
end $$;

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

create or replace function public.confirm_appointment_request_reservation(
  p_request_id uuid,
  p_expected_updated_at timestamptz,
  p_idempotency_key text,
  p_schedule jsonb
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  request public.appointment_requests%rowtype;
  account public.appointment_profile_accounts%rowtype;
  auth_email text;
  auth_email_confirmed_at timestamptz;
  profile_id text;
  profile_matches integer := 0;
  profile_document jsonb;
  profile_created boolean := false;
  role_added boolean := false;
  profile_before jsonb;
  actor_name text;
  audit_id text;
  now_utc text;
begin
  if actor_id is null or not public.is_portal_admin() then
    raise exception 'Seu acesso não permite confirmar reservas.' using errcode = '42501';
  end if;
  if p_request_id is null or p_schedule is null
    or jsonb_typeof(p_schedule) is distinct from 'object' then
    raise exception 'Dados da confirmação inválidos.' using errcode = '22023';
  end if;

  select * into request
  from public.appointment_requests
  where id = p_request_id;
  if not found then
    raise exception 'Solicitação inexistente ou inacessível.' using errcode = 'P0002';
  end if;

  -- Solicitações públicas anteriores continuam exigindo a seleção operacional
  -- explícita já validada pela função original.
  if request.requester_user_id is null then
    return public.confirm_appointment_request_reservation_core(
      p_request_id, p_expected_updated_at, p_idempotency_key, p_schedule
    );
  end if;

  -- Serializa duas confirmações que tentem criar/vincular o mesmo cadastro.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'appointment-client:' || request.requester_user_id::text,
      0
    )
  );

  select lower(nullif(btrim(usuario.email), '')), usuario.email_confirmed_at
    into auth_email, auth_email_confirmed_at
  from auth.users as usuario
  where usuario.id = request.requester_user_id;

  if auth_email is null or auth_email_confirmed_at is null then
    raise exception 'A conta do solicitante precisa ter e-mail confirmado para ser vinculada.'
      using errcode = 'PT422';
  end if;
  if request.contact_type is distinct from 'email'
    or lower(nullif(btrim(request.contact), '')) is distinct from auth_email then
    raise exception 'O contato da solicitação não corresponde à conta autenticada.'
      using errcode = 'PT422';
  end if;

  -- Também serializa identidades distintas que, por inconsistência externa,
  -- apresentem o mesmo e-mail confirmado.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('appointment-client-email:' || auth_email, 0)
  );

  select * into account
  from public.appointment_profile_accounts
  where user_id = request.requester_user_id;

  if found then
    if account.active is not true then
      raise exception 'O vínculo operacional do solicitante está inativo.' using errcode = 'PT422';
    end if;
    select id, document into profile_id, profile_document
    from public.op_records
    where collection = 'profiles' and id = account.profile_id;
    if profile_id is null
      or coalesce((profile_document ->> 'active')::boolean, true) is not true
      or lower(nullif(btrim(profile_document ->> 'email'), '')) is distinct from auth_email then
      raise exception 'O vínculo operacional do solicitante precisa ser revisado.'
        using errcode = 'PT422';
    end if;
    -- Conta JÁ vinculada (appointment_profile_accounts), cadastro ativo e com o MESMO e-mail confirmado da conta, mas sem o
    -- papel 'client' (ex.: aluno criado pelo fluxo de Cursos, ou profissional que também pede atendimento): acrescenta
    -- 'client' aos papéis existentes. Nada é criado nem vinculado; nenhum papel é removido; fica auditado.
    if not (case when jsonb_typeof(profile_document -> 'roles') = 'array' then profile_document -> 'roles' else '[]'::jsonb end) ? 'client' then
      profile_before := profile_document;
      profile_document := jsonb_set(
        jsonb_set(
          profile_document, '{roles}',
          (case when jsonb_typeof(profile_document -> 'roles') = 'array' then profile_document -> 'roles' else '[]'::jsonb end)
            || jsonb_build_array('client'), true),
        '{updated_at}',
        to_jsonb(to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')), true);
      update public.op_records
        set document = profile_document, updated_at = clock_timestamp()
        where collection = 'profiles' and id = profile_id;
      role_added := true;
    end if;
  else
    select min(id), count(*)::integer
      into profile_id, profile_matches
    from public.op_records
    where collection = 'profiles'
      and lower(nullif(btrim(document ->> 'email'), '')) = auth_email;

    if profile_matches > 1 then
      raise exception 'Existem cadastros operacionais duplicados para o solicitante.'
        using errcode = 'PT422';
    end if;

    if profile_matches = 1 then
      select document into profile_document
      from public.op_records
      where collection = 'profiles' and id = profile_id;
      if not coalesce(profile_document -> 'roles', '[]'::jsonb) ? 'client'
        or coalesce((profile_document ->> 'active')::boolean, true) is not true then
        raise exception 'O cadastro operacional encontrado não está habilitado como cliente.'
          using errcode = 'PT422';
      end if;
    else
      profile_id := request.requester_user_id::text;
      if exists (
        select 1 from public.op_records
        where collection = 'profiles' and id = profile_id
      ) then
        raise exception 'A identidade do solicitante conflita com outro cadastro operacional.'
          using errcode = 'PT422';
      end if;
      now_utc := to_char(
        clock_timestamp() at time zone 'utc',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
      );
      profile_document := jsonb_build_object(
        'id', profile_id,
        'display_name', left(coalesce(nullif(btrim(request.requester_name), ''), split_part(auth_email, '@', 1)), 100),
        'email', auth_email,
        'roles', jsonb_build_array('client'),
        'active', true,
        'published', false,
        'created_at', now_utc,
        'updated_at', now_utc
      );
      insert into public.op_records (collection, id, document, updated_at)
      values ('profiles', profile_id, profile_document, clock_timestamp());
      profile_created := true;
    end if;

    begin
      insert into public.appointment_profile_accounts (user_id, profile_id, active)
      values (request.requester_user_id, profile_id, true);
    exception when unique_violation then
      raise exception 'O cadastro operacional já está vinculado a outra conta.'
        using errcode = 'PT422';
    end;
  end if;

  if nullif(btrim(p_schedule ->> 'client_profile_id'), '') is not null
    and nullif(btrim(p_schedule ->> 'client_profile_id'), '') is distinct from profile_id then
    raise exception 'O cliente selecionado diverge da identidade da solicitação.'
      using errcode = 'PT422';
  end if;

  if profile_created or role_added then
    select coalesce(nullif(btrim(usuario.name), ''), usuario.email)
      into actor_name
    from public.users as usuario
    where usuario.id = actor_id;
    audit_id := gen_random_uuid()::text;
    insert into public.op_records (collection, id, document, updated_at)
    values (
      'audit_events',
      audit_id,
      jsonb_build_object(
        'id', audit_id,
        'actor', coalesce(actor_name, 'Administração Potala'),
        'at', to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'action', case when role_added then 'appointment.add_client_role' else 'appointment.link_client_profile' end,
        'reason', case when role_added then 'Papel client acrescentado ao cadastro já vinculado da conta autenticada (e-mail confirmado)'
                       else 'Vínculo de conta autenticada com e-mail confirmado' end,
        'changes', jsonb_build_array(jsonb_build_object(
          'table', 'profiles', 'id', profile_id, 'before', profile_before, 'after', profile_document
        ))
      ),
      clock_timestamp()
    );
  end if;

  return public.confirm_appointment_request_reservation_core(
    p_request_id,
    p_expected_updated_at,
    p_idempotency_key,
    jsonb_set(p_schedule, '{client_profile_id}', to_jsonb(profile_id), true)
  );
end;
$$;

create or replace function public.course_pix_apply_event(p_event_id text,p_event text,p_provider text,p_external text,p_value integer,p_billing text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare pay public.course_pix_payments; r public.course_enrollment_requests; nxt record; outc text; target text;
begin
  if nullif(btrim(p_event_id),'') is null or length(p_event_id)>160
    or nullif(btrim(p_event),'') is null or length(p_event)>80
    or nullif(btrim(p_provider),'') is null or length(p_provider)>160 then
    raise exception 'evento financeiro invalido' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('course-pix-event:'||p_event_id,0));
  if exists(select 1 from public.course_pix_events where provider_event_id=p_event_id) then return jsonb_build_object('resultado','duplicado'); end if;
  select * into pay from public.course_pix_payments where provider_payment_id=p_provider for update;
  if not found and p_external is not null then select * into pay from public.course_pix_payments where external_reference=p_external for update; end if;
  if not found then
    insert into public.course_pix_events(provider_event_id,provider_payment_id,event,outcome) values(p_event_id,p_provider,p_event,'sem_correspondencia');
    return jsonb_build_object('resultado','sem_correspondencia');
  end if;
  if pay.provider_payment_id is not null and pay.provider_payment_id <> p_provider then
    insert into public.course_pix_events(provider_event_id,payment_id,provider_payment_id,event,outcome,from_status,to_status)
    values(p_event_id,pay.id,p_provider,p_event,'divergencia',pay.status,pay.status);
    update public.course_pix_payments set enrollment_outcome='revisao' where id=pay.id;
    return jsonb_build_object('resultado','divergencia');
  end if;
  select * into nxt from public.pay_next_state(pay.status,p_event); outc:=nxt.outcome; target:=nxt.next_state;
  if (p_value is distinct from pay.amount_cents or coalesce(p_billing,'PIX')<>'PIX' or (p_external is not null and p_external<>pay.external_reference)) then
    outc:='divergencia'; target:='divergente';
  end if;
  if outc in ('aplicado','divergencia') then
    update public.course_pix_payments set status=target,provider_payment_id=coalesce(provider_payment_id,p_provider),
      received_at=case when target='recebido' then coalesce(received_at,now()) else received_at end,
      refunded_at=case when target='estornado' then coalesce(refunded_at,now()) else refunded_at end,last_event_at=now() where id=pay.id;
    if target='recebido' then
      select * into r from public.course_enrollment_requests where id=pay.request_id for update;
      begin
        if r.status='aguardando_pagamento' then
          perform public.confirm_course_enrollment_payment(r.id,pay.amount_cents);
          update public.course_pix_payments set enrollment_outcome='matriculada' where id=pay.id;
        else update public.course_pix_payments set enrollment_outcome='pagamento_tardio' where id=pay.id; end if;
      exception when others then
        update public.course_pix_payments set enrollment_outcome='pagamento_tardio' where id=pay.id;
      end;
    elsif target in ('estornado','em_contestacao','divergente') then
      update public.course_pix_payments set enrollment_outcome='revisao' where id=pay.id;
      select * into r from public.course_enrollment_requests where id=pay.request_id for update;
      if pay.enrollment_outcome='matriculada' and r.status='matriculada' and r.op_enrollment_id is not null
         and exists(select 1 from public.op_records e where e.collection='enrollments' and e.id=r.op_enrollment_id
           and e.document->>'origin'='course_enrollment_request' and e.document->>'request_id'=pay.request_id::text)
         and not exists(select 1 from public.course_enrollment_payments m where m.request_id=r.id and m.status='registrado') then
        perform public.course_enrollment_dematerialize(r.op_enrollment_id);
        update public.course_enrollment_requests set status='aguardando_pagamento',updated_at=clock_timestamp() where id=r.id;
        insert into public.course_enrollment_request_events(request_id,actor_id,actor_kind,from_status,to_status)
        values(r.id,null,'servidor','matriculada','aguardando_pagamento');
      end if;
    end if;
  end if;
  insert into public.course_pix_events(provider_event_id,payment_id,provider_payment_id,event,outcome,from_status,to_status)
  values(p_event_id,pay.id,p_provider,p_event,outc,pay.status,target);
  return jsonb_build_object('resultado',outc);
end $$;

alter table public.course_pix_payments drop constraint if exists course_pix_payments_enrollment_outcome_check;
alter table public.course_pix_payments add constraint course_pix_payments_enrollment_outcome_check
  check (enrollment_outcome in ('pendente', 'matriculada', 'pagamento_tardio', 'revisao'));
alter table public.pay_reconciliation_log drop constraint if exists pay_reconciliation_log_kind_check;
alter table public.pay_reconciliation_log add constraint pay_reconciliation_log_kind_check check (kind in (
  'sem_id_no_provedor', 'multiplas_no_provedor', 'orfa_no_provedor', 'divergencia_status', 'divergencia_financeira',
  'pago_sem_atendimento', 'revisao_financeira', 'hold_expirado_sem_id', 'falha_cancelamento_hold', 'liberacao_bloqueada',
  'falha_conciliacao', 'pago_apos_prazo_reserva_mantida', 'reavaliacao_elegibilidade'));

drop function if exists public.my_appointment_release_state(uuid);
drop function if exists public.course_pix_pending_enrollments(integer);
drop function if exists public.course_pix_retry_enrollment(uuid);
drop function if exists public.course_pix_financial_issue(uuid);
drop function if exists public.course_pix_enrollment_proven(uuid);
drop function if exists public.pay_auto_confirm_candidates(integer);
drop function if exists public.pay_auto_confirm_by_provider(text);
drop function if exists public.pay_auto_confirm_reservation(uuid);
drop function if exists public.pay_auto_confirm_note(uuid, uuid, text, text, text, boolean);
drop function if exists public.pay_auto_confirm_is_system(uuid);
drop function if exists public.pay_auto_confirm_enabled();
drop table if exists public.pay_auto_confirm_ctx;
drop table if exists public.pay_auto_confirmations;
drop table if exists public.pay_auto_confirm_settings;

commit;
