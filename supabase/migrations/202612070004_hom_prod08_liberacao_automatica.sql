-- HOM-PROD-08 | Liberacao automatica apos pagamento (atendimentos) e recuperacao da matricula automatica (cursos).
-- PREPARADA, NAO APLICADA. NAO aplicar sem autorizacao expressa do Owner. PR Draft. Nao usar db push, migration repair ou
-- --include-all. Reversao: supabase/rollbacks/202612070004_rollback_hom_prod08_liberacao_automatica.sql
--
-- Objetivo: o cliente paga um atendimento por Pix e, se TODAS as condicoes abaixo se cumprirem, a reserva e confirmada sem
-- que o Owner precise confirmar cada pagamento legitimo. Os precos continuam sendo definidos so pelo responsavel do Instituto
-- no painel; nada aqui toca em preco, em politica de oferta, em charges_enabled, no modo piloto ou no cron financeiro.
--
-- Chave propria: pay_auto_confirm_settings.enabled NASCE FALSE e e independente de pay_runtime_settings.charges_enabled.
-- Desligada, as funcoes novas devolvem 'desligado' sem gravar nada e o fluxo manual do Owner segue identico.
--
-- Condicoes (todas verificadas dentro da transacao, com o pagamento, o pedido e o horario travados):
--   pagamento 'recebido' + 'elegivel' (HOM-PROD-07), valor/moeda validos (o valor ja foi conferido contra o gravado pelo
--   servidor em pay_apply_webhook_event); pedido recebida/em_contato, sem reserva, do MESMO cliente do pagamento; horario
--   'held' do proprio pedido, no futuro, mesma oferta e mesmo profissional; reavaliacao pay_evaluate_eligibility no momento da
--   confirmacao (estorno/contestacao/divergencia registrados, horario liberado ou de outro pedido => nao confirma); vinculo
--   do profissional com a oferta ATUAL (a excecao de vinculo revogado e exclusiva do Owner); cliente operacional ja vinculado ou
--   vinculavel pelas MESMAS regras do wrapper; sem conflito operacional (os gatilhos de agenda continuam valendo).
--   Qualquer condicao ausente => nada e confirmado e abre-se a pendencia 'confirmacao_automatica_bloqueada' para o Owner.
--
-- Ator de sistema restrito (nao e o Owner, nao e administrador, nao e usuario): ver pay_auto_confirm_ctx. A trilha
-- audit_events registra "Confirmacao automatica (pagamento recebido)" e a acao appointment.auto_confirm_after_payment.
-- reservation_confirmed_by fica nulo (coluna anulavel), de modo que nenhuma tela atribui a confirmacao a uma pessoa.
--
-- Salas e agendas: nada muda. Confirmada a reserva, o item de agenda (cliente, profissional, sala) nasce pelo MESMO nucleo e a
-- sala online segue a regra existente (abre 15 min antes do inicio, fecha 30 min apos o fim; sem acesso antecipado) e o gate
-- financeiro de appointment_room_context.
--
-- Cursos: course_pix_apply_event ja matriculava automaticamente, mas uma falha da matricula virava 'pagamento_tardio' (sem
-- recuperacao). Agora fica 'matricula_pendente' e course_pix_retry_enrollment a refaz de forma idempotente.
begin;

do $$
begin
  if to_regprocedure('public.confirm_appointment_request_reservation(uuid,timestamptz,text,jsonb)') is null
     or to_regprocedure('public.confirm_appointment_request_reservation_core(uuid,timestamptz,text,jsonb)') is null
     or to_regprocedure('public.pay_evaluate_eligibility(uuid,timestamptz)') is null
     or to_regprocedure('public.pay_log_review(uuid,text,text,jsonb)') is null
     or to_regprocedure('public.course_pix_apply_event(text,text,text,text,integer,text)') is null
     or to_regprocedure('public.confirm_course_enrollment_payment(uuid,integer)') is null
     or to_regclass('public.pay_reconciliation_log') is null or to_regclass('public.course_pix_payments') is null then
    raise exception 'hom-prod-08: pre-requisitos ausentes (HOM-PROD-07 e Pix de cursos devem estar aplicados)';
  end if;
end;
$$;

-- 1) Chave PROPRIA da liberacao automatica. Nasce DESLIGADA. Independente de pay_runtime_settings.charges_enabled e do modo
--    piloto: ligar exige UPDATE explicito do Owner no SQL Editor (nenhuma RPC, tela ou funcao liga). Desligada, nenhuma funcao
--    nova grava nada nem confirma reserva; o fluxo manual do Owner continua exatamente como antes.
create table if not exists public.pay_auto_confirm_settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  note text check (note is null or char_length(note) <= 200),
  updated_at timestamptz not null default now()
);
insert into public.pay_auto_confirm_settings (singleton, enabled) values (true, false) on conflict (singleton) do nothing;
alter table public.pay_auto_confirm_settings enable row level security;
revoke all on table public.pay_auto_confirm_settings from public, anon, authenticated;
-- Funcao PROPRIA (nao reutiliza pay_settings_touch da PAY-02): a reversao da PAY-02 nao pode ser bloqueada por dependencia desta.
create or replace function public.pay_auto_confirm_touch() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end;
$$;
revoke all on function public.pay_auto_confirm_touch() from public, anon, authenticated;
drop trigger if exists pay_auto_confirm_settings_touch on public.pay_auto_confirm_settings;
create trigger pay_auto_confirm_settings_touch before update on public.pay_auto_confirm_settings
  for each row execute function public.pay_auto_confirm_touch();

create or replace function public.pay_auto_confirm_enabled() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.enabled from public.pay_auto_confirm_settings s where s.singleton), false)
$$;

-- 2) Estado por pagamento: torna a confirmacao idempotente e recuperavel. Sem dado pessoal.
create table if not exists public.pay_auto_confirmations (
  payment_id uuid primary key references public.appointment_payments (id) on delete restrict,
  request_id uuid not null references public.appointment_requests (id) on delete restrict,
  status text not null check (status in ('pendente', 'confirmado', 'bloqueado', 'ja_reservado')),
  attempts integer not null default 0 check (attempts between 0 and 50),
  next_attempt_at timestamptz not null default now(),
  last_reason text check (last_reason is null or char_length(last_reason) <= 120),
  schedule_id text,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists pay_auto_confirmations_fila on public.pay_auto_confirmations (next_attempt_at) where status = 'pendente';
alter table public.pay_auto_confirmations enable row level security;
revoke all on table public.pay_auto_confirmations from public, anon, authenticated;

-- 3) Ator de sistema RESTRITO. Nao e usuario, nao e Owner, nao e admin e nao ganha papel nenhum. O nucleo e o wrapper de
--    confirmacao aceitam auth.uid() nulo somente se existir, NESTA transacao, uma linha neste marcador para ESTE pedido. A
--    tabela nao tem permissao para anon/authenticated/service_role: so a funcao pay_auto_confirm_reservation (definer) grava,
--    e apaga a linha antes de devolver. Nenhuma chamada do navegador ou da API consegue fabricar o marcador.
create table if not exists public.pay_auto_confirm_ctx (
  txid bigint not null,
  request_id uuid not null,
  primary key (txid, request_id)
);
alter table public.pay_auto_confirm_ctx enable row level security;
revoke all on table public.pay_auto_confirm_ctx from public, anon, authenticated;

create or replace function public.pay_auto_confirm_is_system(p_request_id uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_request_id is null or (select auth.uid()) is not null then return false; end if;
  return exists (select 1 from public.pay_auto_confirm_ctx c where c.txid = txid_current() and c.request_id = p_request_id);
end;
$$;

-- 4) Novo tipo de pendencia do Owner (a lista anterior continua inteira).
alter table public.pay_reconciliation_log drop constraint if exists pay_reconciliation_log_kind_check;
alter table public.pay_reconciliation_log add constraint pay_reconciliation_log_kind_check check (kind in (
  'sem_id_no_provedor', 'multiplas_no_provedor', 'orfa_no_provedor', 'divergencia_status', 'divergencia_financeira',
  'pago_sem_atendimento', 'revisao_financeira', 'hold_expirado_sem_id', 'falha_cancelamento_hold', 'liberacao_bloqueada',
  'falha_conciliacao', 'pago_apos_prazo_reserva_mantida', 'reavaliacao_elegibilidade', 'confirmacao_automatica_bloqueada'));

-- 5) Nucleo e wrapper de confirmacao: MESMO texto de producao (md5 conferido), com o ramo explicito do ator de sistema.
--    Mudancas: (a) a porta administrativa tambem aceita o ator de sistema marcado; (b) o ator de sistema nunca usa a excecao
--    "vinculo revogado" (exclusiva do Owner); (c) a trilha de auditoria registra o ator de sistema e o motivo; (d) o digest de
--    idempotencia continua identico para administradores.

CREATE OR REPLACE FUNCTION public.confirm_appointment_request_reservation_core(p_request_id uuid, p_expected_updated_at timestamp with time zone, p_idempotency_key text, p_schedule jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor_id uuid := (select auth.uid());
  v_system boolean := public.pay_auto_confirm_is_system(p_request_id);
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
  if not v_system and (actor_id is null or not public.is_portal_admin()) then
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
    'actor', coalesce(actor_id::text, 'sistema')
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
    -- HOM-PROD-08: a excecao de vinculo revogado e exclusiva do Owner; o ator de sistema nunca a usa.
    if v_system then
      raise exception 'Profissional não vinculado à oferta.' using errcode = '22023';
    end if;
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
    'starts_at', to_char(start_at at time zone 'utc', case when date_trunc('milliseconds', start_at) = start_at then 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"' else 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"' end),
    'ends_at', to_char(end_at at time zone 'utc', case when date_trunc('milliseconds', end_at) = end_at then 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"' else 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"' end),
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
    'actor', case when v_system then 'Confirmação automática (pagamento recebido)' else coalesce(actor_name, 'Administração Potala') end,
    'at', to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'action', 'appointment.confirm_reservation',
    'reason', case when v_system then 'Pix recebido e elegível; horário mantido ao mesmo cliente' else '' end,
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
  v_system boolean := public.pay_auto_confirm_is_system(p_request_id);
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
  if not v_system and (actor_id is null or not public.is_portal_admin()) then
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
        'actor', case when v_system then 'Confirmação automática (pagamento recebido)' else coalesce(actor_name, 'Administração Potala') end,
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
        if pay.enrollment_outcome='revisao' then
          null; -- HOM-PROD-08B: impedimento financeiro anterior (reembolso/contestacao/divergencia, mesmo fora de ordem): nao matricula.
        elsif not found then
          update public.course_pix_payments set enrollment_outcome='revisao',reconcile_issue='inscricao_inexistente' where id=pay.id;
        elsif r.user_id is distinct from pay.user_id or r.offering_id is distinct from pay.offering_id then
          update public.course_pix_payments set enrollment_outcome='revisao',reconcile_issue='inscricao_divergente' where id=pay.id;
        elsif r.status='aguardando_pagamento' and (r.price_cents is distinct from pay.amount_cents or pay.currency is distinct from 'BRL') then
          update public.course_pix_payments set enrollment_outcome='revisao',reconcile_issue='valor_divergente' where id=pay.id;
        elsif r.status='aguardando_pagamento' then
          perform public.confirm_course_enrollment_payment(r.id,pay.amount_cents);
          -- HOM-PROD-08B: so declara sucesso depois de provar que a matricula materializada existe (aluno e oferta certos, sem duplicata).
          if not public.course_pix_enrollment_proven(r.id) then raise exception 'Matricula nao comprovada apos a confirmacao.' using errcode='PT410'; end if;
          update public.course_pix_payments set enrollment_outcome='matriculada' where id=pay.id;
        else update public.course_pix_payments set enrollment_outcome='pagamento_tardio' where id=pay.id; end if;
      exception when others then
        -- HOM-PROD-08: falha da matricula automatica nao e pagamento tardio; fica recuperavel (course_pix_retry_enrollment).
        update public.course_pix_payments set enrollment_outcome='matricula_pendente' where id=pay.id;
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
  -- HOM-PROD-08B: reembolso em andamento (ou negado) nao muda o estado financeiro, mas tira o pagamento da recuperacao automatica da
  -- matricula: vai para revisao do Owner. Matricula ja concluida nao e desfeita aqui (decisao do Owner), como nos atendimentos.
  if p_event in ('PAYMENT_REFUND_IN_PROGRESS','PAYMENT_REFUND_DENIED') and outc='sem_mudanca'
     and pay.enrollment_outcome in ('pendente','matricula_pendente','pagamento_tardio') then
    update public.course_pix_payments set enrollment_outcome='revisao',last_event_at=now() where id=pay.id;
    outc:='aplicado';
  end if;
  insert into public.course_pix_events(provider_event_id,payment_id,provider_payment_id,event,outcome,from_status,to_status)
  values(p_event_id,pay.id,p_provider,p_event,outc,pay.status,target);
  return jsonb_build_object('resultado',outc);
end $$;

-- Grants da confirmacao: identicos aos de producao (reafirmados porque CREATE OR REPLACE preserva, mas o bloco abaixo prova).
revoke all on function public.confirm_appointment_request_reservation_core(uuid, timestamptz, text, jsonb) from public, anon, authenticated;
revoke all on function public.confirm_appointment_request_reservation(uuid, timestamptz, text, jsonb) from public, anon;
grant execute on function public.confirm_appointment_request_reservation(uuid, timestamptz, text, jsonb) to authenticated;

-- 6) Registro idempotente do andamento (interno; sem grants).
create or replace function public.pay_auto_confirm_note(
  p_payment uuid, p_request uuid, p_status text, p_reason text, p_schedule text default null, p_transient boolean default false)
returns text language plpgsql security definer set search_path = '' as $$
declare v_final text;
begin
  insert into public.pay_auto_confirmations as c (payment_id, request_id, status, attempts, next_attempt_at, last_reason, schedule_id, confirmed_at)
  values (p_payment, p_request, p_status, case when p_transient then 1 else 0 end, now() + interval '1 minute', left(p_reason, 120), p_schedule,
          case when p_status = 'confirmado' then now() end)
  on conflict (payment_id) do update
    set status = case when p_transient and c.attempts + 1 >= 5 then 'bloqueado' else excluded.status end,
        attempts = least(c.attempts + case when p_transient then 1 else 0 end, 50),
        next_attempt_at = now() + make_interval(mins => power(2, least(c.attempts, 5))::integer),
        last_reason = excluded.last_reason,
        schedule_id = coalesce(excluded.schedule_id, c.schedule_id),
        confirmed_at = coalesce(excluded.confirmed_at, c.confirmed_at),
        updated_at = now()
  returning c.status into v_final;
  if v_final = 'bloqueado' then
    perform public.pay_log_review(p_payment, (select provider_payment_id from public.appointment_payments where id = p_payment),
      'confirmacao_automatica_bloqueada', jsonb_build_object('motivo', left(p_reason, 120), 'solicitacao', p_request, 'registrado_em', now()));
  end if;
  return v_final;
end;
$$;

-- 7) Confirmacao automatica. ATOMICA (tudo ou nada por pagamento), IDEMPOTENTE (replay devolve o mesmo resultado) e AUDITADA.
--    Reaproveita o wrapper/nucleo existentes: nada de reserva, agenda, vinculo de cliente ou gate financeiro e reimplementado.
--    O gatilho pay_guard_request_confirmation continua valendo: sem pagamento 'recebido'+'elegivel' do MESMO pedido, oferta
--    e cliente, o UPDATE da reserva e recusado pelo proprio banco, qualquer que seja o chamador.
--    Ordem de travas: chave (compartilhada) -> pagamento (como o webhook) -> cliente (advisory, como o wrapper) -> op_meta (como o
--    nucleo) -> pedido -> horario. Sem ciclo com cancelamento, estorno ou a confirmacao manual do Owner.
--    HOM-PROD-08B:
--      * a chave e lida com FOR SHARE e mantida ate o fim da transacao: o UPDATE que a desliga espera as execucoes em curso e,
--        depois que ele conclui, nenhuma confirmacao automatica nova conclui (as em curso terminam por inteiro ou nao existem);
--      * so um recebimento COMPROVADO confirma: pagamento 'recebido' + evento PAYMENT_RECEIVED aplicado e registrado, que nao
--        venha de status RECEIVED_IN_CASH (baixa manual no Asaas); PAYMENT_CREATED, Pix agendado (PENDING) e eventos
--        inconclusivos nunca chegam a 'recebido' (pay_next_state) e portanto nunca confirmam;
--      * a chamada direta do webhook respeita next_attempt_at e o limite de 5 tentativas, como a recuperacao do reconciliador;
--      * QUALQUER falha depois das travas de entrada (inclusive antes do bloco da confirmacao) vira tentativa registrada
--        (pendente com recuo, ou bloqueado + pendencia do Owner): nada fica sem recuperacao nem sem registro;
--      * o horario do documento da agenda e IDENTICO ao do horario reservado (microssegundos incluidos) e e conferido depois.
create or replace function public.pay_auto_confirm_reservation(p_payment_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  pay public.appointment_payments; r public.appointment_requests; s public.appointment_slots; st public.pay_auto_confirmations;
  ev record; v_rev bigint; v_reason text; v_schedule jsonb; v_res jsonb; v_sched text; v_state text; v_final text;
  v_transient boolean; v_uid uuid; v_email text; v_tem_estado boolean; v_fmt_i text; v_fmt_f text; v_doc jsonb;
  c_transitorios constant text[] := array['40001', '40P01', '55P03', '57014', '53300', '08006', '57P01'];
begin
  if p_payment_id is null then raise exception 'Pagamento invalido.' using errcode = '22023'; end if;
  -- Chave com trava compartilhada ate o fim da transacao (ver cabecalho). Se a chave foi desligada enquanto esta chamada
  -- esperava, o FOR SHARE reavalia a linha atualizada e nao a encontra ligada.
  perform 1 from public.pay_auto_confirm_settings where singleton and enabled for share;
  if not found then return jsonb_build_object('resultado', 'desligado'); end if;

  select * into pay from public.appointment_payments where id = p_payment_id for update;
  if not found then return jsonb_build_object('resultado', 'inexistente'); end if;
  select * into st from public.pay_auto_confirmations where payment_id = pay.id;
  v_tem_estado := found;
  if v_tem_estado and st.status in ('confirmado', 'ja_reservado') then
    return jsonb_build_object('resultado', 'ja_confirmado', 'schedule_id', st.schedule_id);
  end if;
  if v_tem_estado and st.status = 'bloqueado' then
    return jsonb_build_object('resultado', 'bloqueado', 'motivo', st.last_reason);
  end if;
  if pay.status in ('criando', 'aguardando_pagamento', 'em_processamento', 'confirmado') then
    -- Inclui o Pix AGENDADO no banco: o Asaas segue PENDING e nada e liberado ate o recebimento efetivo.
    return jsonb_build_object('resultado', 'aguardando_pagamento', 'estado', pay.status);
  end if;
  if pay.status <> 'recebido' then
    return jsonb_build_object('resultado', 'bloqueado', 'motivo', 'estado_' || pay.status);
  end if;
  -- 'pagamento_tardio' e 'revisao' sao decisoes do Owner (HOM-PROD-07): nunca confirmadas automaticamente.
  if pay.reservation_outcome <> 'elegivel' then
    return jsonb_build_object('resultado', 'bloqueado', 'motivo', 'desfecho_' || pay.reservation_outcome);
  end if;
  -- Recebimento COMPROVADO: o estado 'recebido' so e atingido por PAYMENT_RECEIVED (webhook ou reconciliador, mesma funcao);
  -- exigimos o evento aplicado no historico e excluimos a baixa manual (RECEIVED_IN_CASH), que nao e Pix recebido.
  if not exists (
    select 1 from public.appointment_payment_events e
    where e.payment_id = pay.id and e.event = 'PAYMENT_RECEIVED' and e.outcome = 'aplicado' and e.to_status = 'recebido'
      and coalesce(e.provider_status, '') <> 'RECEIVED_IN_CASH') then
    v_final := public.pay_auto_confirm_note(pay.id, pay.request_id, 'bloqueado', 'recebimento_nao_comprovado');
    return jsonb_build_object('resultado', 'bloqueado', 'motivo', 'recebimento_nao_comprovado');
  end if;
  -- Recuperacao: respeita o recuo e o limite. Webhook duplicado NAO contorna o intervalo.
  if v_tem_estado and st.status = 'pendente' then
    if st.attempts >= 5 then
      v_final := public.pay_auto_confirm_note(pay.id, pay.request_id, 'bloqueado', 'limite_de_tentativas');
      return jsonb_build_object('resultado', 'bloqueado', 'motivo', 'limite_de_tentativas');
    end if;
    if st.next_attempt_at > clock_timestamp() then
      return jsonb_build_object('resultado', 'tentar_novamente', 'motivo', 'aguardando_intervalo', 'proxima_tentativa', st.next_attempt_at);
    end if;
  end if;

  begin
    -- Mesma ordem do wrapper da confirmacao manual do Owner: travas de cadastro do cliente ANTES de op_meta. Sem isto, a
    -- automatica (op_meta -> cadastro) e a manual (cadastro -> op_meta) formavam um ciclo (deadlock 40P01 achado no teste de
    -- concorrencia real). Travas consultivas sao reentrantes na mesma transacao: o wrapper as retoma sem custo.
    select requester_user_id into v_uid from public.appointment_requests where id = pay.request_id;
    if v_uid is not null then
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('appointment-client:' || v_uid::text, 0));
      select lower(nullif(btrim(u.email), '')) into v_email from auth.users u where u.id = v_uid;
      if v_email is not null then
        perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('appointment-client-email:' || v_email, 0));
      end if;
    end if;

    select revision into v_rev from public.op_meta where id = 1 for update;
    if v_rev is null then
      v_final := public.pay_auto_confirm_note(pay.id, pay.request_id, 'pendente', 'operacao_nao_inicializada', null, true);
      return jsonb_build_object('resultado', case when v_final = 'bloqueado' then 'bloqueado' else 'tentar_novamente' end,
                                'motivo', 'operacao_nao_inicializada');
    end if;
    select * into r from public.appointment_requests where id = pay.request_id for update;
    if not found then
      v_final := public.pay_auto_confirm_note(pay.id, pay.request_id, 'bloqueado', 'solicitacao_inexistente');
      return jsonb_build_object('resultado', 'bloqueado', 'motivo', 'solicitacao_inexistente');
    end if;
    if r.reservation_schedule_id is not null then
      perform public.pay_auto_confirm_note(pay.id, r.id, 'ja_reservado', 'reserva_ja_existente', r.reservation_schedule_id);
      return jsonb_build_object('resultado', 'ja_confirmado', 'schedule_id', r.reservation_schedule_id);
    end if;

    if r.status not in ('recebida', 'em_contato') then v_reason := 'solicitacao_nao_aguarda_confirmacao';
    elsif r.requester_user_id is null or r.requester_user_id is distinct from pay.client_id then v_reason := 'cliente_divergente';
    elsif r.appointment_slot_id is null then v_reason := 'sem_horario_reservado';
    elsif pay.amount_cents is null or pay.amount_cents <= 0 or pay.currency is distinct from 'BRL' then v_reason := 'valor_invalido';
    end if;
    if v_reason is null then
      -- Reavalia AGORA: horario ja iniciado, liberado, de outro pedido ou estorno registrado impedem a confirmacao.
      select * into ev from public.pay_evaluate_eligibility(pay.id, clock_timestamp());
      if not ev.eligible then v_reason := ev.reason; end if;
    end if;
    if v_reason is null then
      select * into s from public.appointment_slots where id = r.appointment_slot_id for update;
      if not found or s.status <> 'held' or s.held_by_request_id is distinct from r.id then v_reason := 'horario_indisponivel';
      elsif s.starts_at <= clock_timestamp() then v_reason := 'horario_ja_iniciado';
      elsif s.offering_id is distinct from pay.offering_id or r.offering_id is distinct from pay.offering_id then v_reason := 'oferta_divergente';
      elsif r.professional_profile_id is not null and r.professional_profile_id is distinct from s.professional_profile_id then v_reason := 'profissional_divergente';
      end if;
    end if;
    if v_reason is not null then
      v_final := public.pay_auto_confirm_note(pay.id, r.id, 'bloqueado', v_reason);
      return jsonb_build_object('resultado', 'bloqueado', 'motivo', v_reason);
    end if;

    -- Horario EXATO do horario reservado. O to_char com MS TRUNCA microssegundos (o item da agenda nasceria diferente do slot e
    -- o gatilho validate_appointment_schedule_slot_match o trataria como reagendamento, liberando o horario do cliente). Horarios
    -- com precisao de milissegundo (todos os reais) seguem no formato de sempre; so um horario sub-milissegundo usa .US.
    v_fmt_i := case when date_trunc('milliseconds', s.starts_at) = s.starts_at
                    then 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"' else 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"' end;
    v_fmt_f := case when date_trunc('milliseconds', s.ends_at) = s.ends_at
                    then 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"' else 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"' end;
    v_schedule := jsonb_build_object(
      'offering_id', s.offering_id, 'professional_profile_id', s.professional_profile_id,
      'starts_at', to_char(s.starts_at at time zone 'utc', v_fmt_i),
      'ends_at', to_char(s.ends_at at time zone 'utc', v_fmt_f),
      'room_id', s.room_id, 'notes', 'Confirmado automaticamente apos pagamento Pix recebido.');

    insert into public.pay_auto_confirm_ctx (txid, request_id) values (txid_current(), r.id) on conflict do nothing;
    begin
      v_res := public.confirm_appointment_request_reservation(r.id, r.updated_at, 'auto-confirm:' || pay.id::text, v_schedule);
      v_sched := v_res -> 'result' ->> 'schedule_id';
      if v_sched is null then raise exception 'Confirmacao sem identificador de reserva.' using errcode = 'XX000'; end if;
      -- Prova de que o horario contratado foi preservado: item da agenda com o instante exato do horario e horario ainda preso
      -- ao pedido ('booked'). Qualquer diferenca desfaz a confirmacao (nada fica pela metade).
      select o.document into v_doc from public.op_records o where o.collection = 'schedule_items' and o.id = v_sched;
      if v_doc is null
         or (v_doc ->> 'starts_at')::timestamptz is distinct from s.starts_at
         or (v_doc ->> 'ends_at')::timestamptz is distinct from s.ends_at
         or not exists (select 1 from public.appointment_slots x where x.id = s.id and x.status = 'booked' and x.held_by_request_id = r.id)
         or not exists (select 1 from public.appointment_requests y where y.id = r.id and y.appointment_slot_id = s.id) then
        raise exception 'Horario alterado durante a confirmacao automatica.' using errcode = 'PT410';
      end if;
      insert into public.op_records (collection, id, document, updated_at)
      values ('audit_events', gen_random_uuid()::text, jsonb_build_object(
        'id', gen_random_uuid()::text, 'actor', 'Confirmação automática (pagamento recebido)',
        'at', to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'action', 'appointment.auto_confirm_after_payment',
        'reason', 'Pix recebido e elegível (' || coalesce(pay.eligibility_basis, 'sem_base') || ')',
        'changes', jsonb_build_array(
          jsonb_build_object('table', 'appointment_payments', 'id', pay.id, 'reservation_outcome', pay.reservation_outcome, 'amount_cents', pay.amount_cents),
          jsonb_build_object('table', 'appointment_requests', 'id', r.id, 'reservation_schedule_id', v_sched))),
        clock_timestamp());
      update public.op_meta set revision = revision + 1 where id = 1;
    exception when others then
      v_state := sqlstate;
      v_res := null;
    end;
    delete from public.pay_auto_confirm_ctx where txid = txid_current();

    if v_res is null then
      -- Falha transitoria (trava/serializacao/tempo): tenta de novo, com recuo, ate 5 vezes. Qualquer outra: pendencia do Owner.
      v_transient := v_state = any (c_transitorios);
      v_final := public.pay_auto_confirm_note(pay.id, r.id, case when v_transient then 'pendente' else 'bloqueado' end,
        case when v_state = 'PT410' then 'horario_alterado' else 'erro_' || v_state end, null, v_transient);
      return jsonb_build_object('resultado', case when v_final = 'bloqueado' then 'bloqueado' else 'tentar_novamente' end,
                                'motivo', case when v_state = 'PT410' then 'horario_alterado' else 'erro_' || v_state end);
    end if;
    perform public.pay_auto_confirm_note(pay.id, r.id, 'confirmado', 'confirmado', v_sched);
    return jsonb_build_object('resultado', 'confirmado', 'schedule_id', v_sched, 'request_id', r.id);
  exception when others then
    -- Falha FORA do bloco da confirmacao (travas de entrada, op_meta, pedido, horario, avaliacao). O que este bloco fez foi
    -- desfeito; o pagamento (travado por esta transacao) ganha uma tentativa registrada, com recuo e limite.
    v_state := sqlstate;
    v_transient := v_state = any (c_transitorios);
    v_final := public.pay_auto_confirm_note(pay.id, pay.request_id, case when v_transient then 'pendente' else 'bloqueado' end,
      'erro_' || v_state, null, v_transient);
    return jsonb_build_object('resultado', case when v_final = 'bloqueado' then 'bloqueado' else 'tentar_novamente' end, 'motivo', 'erro_' || v_state);
  end;
end;
$$;

-- Porta do webhook: so recebe o id do Asaas (ja validado por pay_apply_webhook_event) e delega.
create or replace function public.pay_auto_confirm_by_provider(p_provider_payment_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not public.pay_auto_confirm_enabled() then return jsonb_build_object('resultado', 'desligado'); end if;
  select id into v_id from public.appointment_payments where provider_payment_id = p_provider_payment_id;
  if v_id is null then return jsonb_build_object('resultado', 'inexistente'); end if;
  return public.pay_auto_confirm_reservation(v_id);
end;
$$;

-- Fila de recuperacao (idempotente): recebidos e elegiveis ainda sem reserva, e tentativas transitorias vencidas.
create or replace function public.pay_auto_confirm_candidates(p_limit integer default 20) returns table (payment_id uuid)
language sql stable security definer set search_path = '' as $$
  select p.id
  from public.appointment_payments p
  join public.appointment_requests r on r.id = p.request_id
  left join public.pay_auto_confirmations c on c.payment_id = p.id
  where public.pay_auto_confirm_enabled()
    and p.status = 'recebido' and p.reservation_outcome = 'elegivel'
    and r.reservation_schedule_id is null and r.status in ('recebida', 'em_contato')
    and (c.payment_id is null or (c.status = 'pendente' and c.attempts < 5 and c.next_attempt_at <= now()))
  order by coalesce(p.received_at, p.updated_at)
  limit greatest(1, least(coalesce(p_limit, 20), 100))
$$;

-- Leitura do cliente para o Meu Potala: o estado da liberacao do PROPRIO pedido. Nunca expoe motivo interno nem dado de outro.
create or replace function public.my_appointment_release_state(p_request_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  r public.appointment_requests; p public.appointment_payments; c public.pay_auto_confirmations; v_state text;
begin
  if (select auth.uid()) is null or p_request_id is null then return jsonb_build_object('state', 'denied'); end if;
  select * into r from public.appointment_requests where id = p_request_id and requester_user_id = (select auth.uid());
  if not found then return jsonb_build_object('state', 'denied'); end if;
  select * into p from public.appointment_payments x where x.request_id = r.id and x.client_id = r.requester_user_id
    order by case x.status when 'recebido' then 1 when 'confirmado' then 2 when 'em_processamento' then 2 when 'aguardando_pagamento' then 3
      when 'criando' then 3 when 'divergente' then 4 when 'em_contestacao' then 4 when 'estornado' then 5 when 'vencido' then 6 else 7 end,
      x.created_at desc limit 1;
  if r.status = 'cancelada' then return jsonb_build_object('state', 'cancelada'); end if;
  if r.reservation_schedule_id is not null then
    return jsonb_build_object('state', case when p.id is null then 'confirmado' else 'atendimento_confirmado' end);
  end if;
  if not found then return jsonb_build_object('state', 'sem_cobranca'); end if;
  select * into c from public.pay_auto_confirmations where payment_id = p.id;
  v_state := case
    when p.status in ('criando', 'aguardando_pagamento') then 'aguardando_pagamento'
    when p.status in ('em_processamento', 'confirmado') then 'pagamento_em_processamento'
    when p.status = 'recebido' and p.reservation_outcome = 'elegivel' and (c.status is null or c.status = 'pendente') then
      case when public.pay_auto_confirm_enabled() then 'processando_confirmacao' else 'pagamento_recebido' end
    when p.status = 'recebido' then 'pagamento_em_revisao'
    when p.status in ('divergente', 'em_contestacao', 'estornado') then 'pagamento_em_revisao'
    when p.status = 'vencido' then 'cobranca_expirada'
    else 'sem_cobranca' end;
  if p.status = 'recebido' and c.status = 'bloqueado' then v_state := 'pagamento_em_revisao'; end if;
  return jsonb_build_object('state', v_state, 'received_at', p.received_at);
end;
$$;

-- 8) Cursos: a matricula automatica que falha NAO e mais classificada como pagamento tardio (perdia a recuperacao). Fica
--    'matricula_pendente' e e refeita de forma idempotente por course_pix_retry_enrollment (service_role).
alter table public.course_pix_payments drop constraint if exists course_pix_payments_enrollment_outcome_check;
alter table public.course_pix_payments add constraint course_pix_payments_enrollment_outcome_check
  check (enrollment_outcome in ('pendente', 'matriculada', 'pagamento_tardio', 'revisao', 'matricula_pendente'));

-- HOM-PROD-08B | Cursos: seguranca financeira da recuperacao da matricula.
-- 1) Prova de que a matricula MATERIALIZADA existe e e do aluno certo: pedido 'matriculada' com op_enrollment_id apontando para
--    uma matricula operacional ativa/concluida do MESMO perfil do aluno e da MESMA oferta, e sem duplicata (uma so ativa por
--    perfil+oferta). Matricula manual legitima ja existente e vinculada (nao duplicada) pelo proprio materialize.
create or replace function public.course_pix_enrollment_proven(p_request uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.course_enrollment_requests r
    join public.appointment_profile_accounts a on a.user_id = r.user_id
    join public.op_records e on e.collection = 'enrollments' and e.id = r.op_enrollment_id
    where r.id = p_request and r.status = 'matriculada' and r.op_enrollment_id is not null
      and e.document ->> 'offering_id' = r.offering_id
      and e.document ->> 'profile_id' = a.profile_id
      and coalesce(e.document ->> 'status', 'active') in ('active', 'completed')
      and (select count(*) from public.op_records d
            where d.collection = 'enrollments' and d.document ->> 'profile_id' = a.profile_id and d.document ->> 'offering_id' = r.offering_id
              and coalesce(d.document ->> 'status', 'active') in ('active', 'completed')) = 1)
$$;

-- 2) Impedimento financeiro: reembolso em andamento/negado, estorno, contestacao, recebimento desfeito ou divergencia ja
--    registrados no historico do pagamento (qualquer ordem de chegada), ou ausencia de PAYMENT_RECEIVED aplicado.
create or replace function public.course_pix_financial_issue(p_payment uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.course_pix_events e where e.payment_id = p_payment
                  and (e.event in ('PAYMENT_REFUND_IN_PROGRESS', 'PAYMENT_REFUND_DENIED', 'PAYMENT_REFUNDED', 'PAYMENT_PARTIALLY_REFUNDED',
                                   'PAYMENT_CHARGEBACK_REQUESTED', 'PAYMENT_CHARGEBACK_DISPUTE', 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL',
                                   'PAYMENT_RECEIVED_IN_CASH_UNDONE')
                       or e.outcome = 'divergencia')) then 'revisao_financeira'
    when not exists (select 1 from public.course_pix_events e where e.payment_id = p_payment
                      and e.event = 'PAYMENT_RECEIVED' and e.outcome = 'aplicado' and e.to_status = 'recebido') then 'recebimento_nao_comprovado'
  end
$$;

-- 3) Recuperacao idempotente da matricula. Nunca matricula durante revisao financeira; nunca declara sucesso sem provar que a
--    matricula existe; nunca duplica; preserva matricula manual legitima (o materialize a vincula em vez de criar outra).
create or replace function public.course_pix_retry_enrollment(p_payment_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare pay public.course_pix_payments; r public.course_enrollment_requests; v_state text; v_issue text;
begin
  select * into pay from public.course_pix_payments where id = p_payment_id for update;
  if not found then return jsonb_build_object('resultado', 'inexistente'); end if;
  if pay.status <> 'recebido' then return jsonb_build_object('resultado', 'nao_aplicavel', 'motivo', 'pagamento_nao_recebido'); end if;
  if pay.enrollment_outcome = 'matriculada' then
    if public.course_pix_enrollment_proven(pay.request_id) then return jsonb_build_object('resultado', 'ja_matriculada'); end if;
    update public.course_pix_payments set enrollment_outcome = 'revisao', reconcile_issue = 'matricula_nao_comprovada' where id = pay.id;
    return jsonb_build_object('resultado', 'revisao', 'motivo', 'matricula_nao_comprovada');
  end if;
  if pay.enrollment_outcome <> 'matricula_pendente' then
    return jsonb_build_object('resultado', 'nao_aplicavel', 'motivo', 'desfecho_' || pay.enrollment_outcome);
  end if;
  v_issue := public.course_pix_financial_issue(pay.id);
  if v_issue is not null then
    update public.course_pix_payments set enrollment_outcome = 'revisao', reconcile_issue = left(v_issue, 100) where id = pay.id;
    return jsonb_build_object('resultado', 'revisao', 'motivo', v_issue);
  end if;
  select * into r from public.course_enrollment_requests where id = pay.request_id for update;
  if not found then
    update public.course_pix_payments set enrollment_outcome = 'revisao', reconcile_issue = 'inscricao_inexistente' where id = pay.id;
    return jsonb_build_object('resultado', 'revisao', 'motivo', 'inscricao_inexistente');
  end if;
  if r.user_id <> pay.user_id or r.offering_id <> pay.offering_id then
    update public.course_pix_payments set enrollment_outcome = 'revisao', reconcile_issue = 'inscricao_divergente' where id = pay.id;
    return jsonb_build_object('resultado', 'revisao', 'motivo', 'inscricao_divergente');
  end if;
  if r.price_cents is distinct from pay.amount_cents or pay.currency is distinct from 'BRL' then
    update public.course_pix_payments set enrollment_outcome = 'revisao', reconcile_issue = 'valor_divergente' where id = pay.id;
    return jsonb_build_object('resultado', 'revisao', 'motivo', 'valor_divergente');
  end if;
  if r.status = 'matriculada' then
    if public.course_pix_enrollment_proven(r.id) then
      update public.course_pix_payments set enrollment_outcome = 'matriculada', reconcile_issue = null where id = pay.id;
      return jsonb_build_object('resultado', 'matriculada', 'replayed', true);
    end if;
    update public.course_pix_payments set enrollment_outcome = 'revisao', reconcile_issue = 'matricula_nao_comprovada' where id = pay.id;
    return jsonb_build_object('resultado', 'revisao', 'motivo', 'matricula_nao_comprovada');
  end if;
  if r.status = 'pagamento_confirmado' then
    -- Pagamento reconhecido sem matricula materializada: decisao do Owner (nao e recuperavel automaticamente).
    update public.course_pix_payments set enrollment_outcome = 'revisao', reconcile_issue = 'pagamento_confirmado_sem_matricula' where id = pay.id;
    return jsonb_build_object('resultado', 'revisao', 'motivo', 'pagamento_confirmado_sem_matricula');
  end if;
  if r.status <> 'aguardando_pagamento' then
    update public.course_pix_payments set enrollment_outcome = 'pagamento_tardio' where id = pay.id;
    return jsonb_build_object('resultado', 'pagamento_tardio');
  end if;
  begin
    perform public.confirm_course_enrollment_payment(r.id, pay.amount_cents);
    if not public.course_pix_enrollment_proven(r.id) then
      raise exception 'Matricula nao comprovada apos a confirmacao.' using errcode = 'PT410';
    end if;
    update public.course_pix_payments set enrollment_outcome = 'matriculada', reconcile_issue = null where id = pay.id;
    return jsonb_build_object('resultado', 'matriculada');
  exception when others then
    v_state := sqlstate;
    if v_state in ('40001', '40P01', '55P03', '57014', '53300') then
      update public.course_pix_payments set reconcile_issue = left('matricula_' || v_state, 100) where id = pay.id;
      return jsonb_build_object('resultado', 'tentar_novamente', 'motivo', 'erro_' || v_state);
    end if;
    update public.course_pix_payments set enrollment_outcome = 'revisao', reconcile_issue = left('matricula_' || v_state, 100) where id = pay.id;
    return jsonb_build_object('resultado', 'revisao', 'motivo', 'erro_' || v_state);
  end;
end;
$$;

create or replace function public.course_pix_pending_enrollments(p_limit integer default 20) returns table (payment_id uuid)
language sql stable security definer set search_path = '' as $$
  select p.id from public.course_pix_payments p
  where p.status = 'recebido' and p.enrollment_outcome = 'matricula_pendente'
  order by coalesce(p.received_at, p.updated_at)
  limit greatest(1, least(coalesce(p_limit, 20), 100))
$$;

-- 9) Privilegios: nada novo para anon/authenticated alem da leitura do PROPRIO estado; o resto e so service_role.
revoke all on function public.pay_auto_confirm_enabled() from public, anon, authenticated;
revoke all on function public.pay_auto_confirm_is_system(uuid) from public, anon, authenticated;
revoke all on function public.pay_auto_confirm_note(uuid, uuid, text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.pay_auto_confirm_reservation(uuid) from public, anon, authenticated;
revoke all on function public.pay_auto_confirm_by_provider(text) from public, anon, authenticated;
revoke all on function public.pay_auto_confirm_candidates(integer) from public, anon, authenticated;
revoke all on function public.my_appointment_release_state(uuid) from public, anon, authenticated;
revoke all on function public.course_pix_enrollment_proven(uuid) from public, anon, authenticated;
revoke all on function public.course_pix_financial_issue(uuid) from public, anon, authenticated;
revoke all on function public.course_pix_retry_enrollment(uuid) from public, anon, authenticated;
revoke all on function public.course_pix_pending_enrollments(integer) from public, anon, authenticated;
revoke all on function public.course_pix_apply_event(text, text, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.my_appointment_release_state(uuid) to authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.pay_auto_confirm_enabled() to service_role';
    execute 'grant execute on function public.pay_auto_confirm_reservation(uuid) to service_role';
    execute 'grant execute on function public.pay_auto_confirm_by_provider(text) to service_role';
    execute 'grant execute on function public.pay_auto_confirm_candidates(integer) to service_role';
    execute 'grant execute on function public.course_pix_retry_enrollment(uuid) to service_role';
    execute 'grant execute on function public.course_pix_pending_enrollments(integer) to service_role';
    execute 'grant execute on function public.course_pix_apply_event(text, text, text, text, integer, text) to service_role';
    -- Internas: nem service_role as chama (a Supabase concede EXECUTE a service_role por padrao em funcoes novas).
    execute 'revoke all on function public.pay_auto_confirm_note(uuid, uuid, text, text, text, boolean) from service_role';
    execute 'revoke all on function public.pay_auto_confirm_is_system(uuid) from service_role';
    execute 'revoke all on function public.course_pix_enrollment_proven(uuid) from service_role';
    execute 'revoke all on function public.course_pix_financial_issue(uuid) from service_role';
    -- Tabelas novas: nem a chave de servico liga a liberacao, forja o marcador do ator de sistema ou edita o andamento. Somente as
    -- funcoes definer e o Owner (SQL Editor) tocam nelas. (BYPASSRLS nao dispensa privilegio de tabela.)
    execute 'revoke all on table public.pay_auto_confirm_settings from service_role';
    execute 'revoke all on table public.pay_auto_confirmations from service_role';
    execute 'revoke all on table public.pay_auto_confirm_ctx from service_role';
  end if;
  if has_function_privilege('anon', 'public.pay_auto_confirm_reservation(uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.pay_auto_confirm_reservation(uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.confirm_appointment_request_reservation_core(uuid,timestamptz,text,jsonb)', 'EXECUTE')
     or has_function_privilege('anon', 'public.my_appointment_release_state(uuid)', 'EXECUTE')
     or (select enabled from public.pay_auto_confirm_settings where singleton) then
    raise exception 'hom-prod-08: privilegios ou chave inicial incorretos';
  end if;
end $$;

commit;
