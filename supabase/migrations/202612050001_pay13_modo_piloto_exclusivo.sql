-- PAY-13: modo piloto exclusivo. NAO APLICADA.
--
-- Problema: com a politica de pre-pagamento LIGADA numa oferta que tem preco ativo, pay_normal_offering_authorized
-- libera cobranca para QUALQUER cliente dessa oferta com horario futuro reservado. Ligar charges_enabled para um
-- piloto abriria essa porta para todos. Desligar a politica fecharia a porta, mas tambem faria pay_prepayment_gate
-- devolver 'not_required': confirmacao e sala deixariam de exigir pagamento, que e exatamente o que o piloto
-- precisa homologar. As duas saidas eram ruins.
--
-- Solucao: separar "exigir pre-pagamento" de "quem pode criar cobranca". A politica da oferta continua ligada
-- e intacta; quem decide se o caminho normal por oferta pode criar cobranca passa a ser uma chave do Owner:
--   1) pay_pilot_only(): chave explicita do Owner, que vale pela janela inteira do piloto. Nasce FALSE, entao
--      aplicar a migration NAO muda em nada o comportamento de hoje; o roteiro liga esta chave ANTES de ligar
--      charges_enabled. Enquanto ela estiver ligada, o caminho normal por oferta nao cria cobranca para ninguem.
--      Ela nao cai sozinha: nem o vencimento, nem a revogacao da autorizacao a desligam, so o Owner.
--   2) pay_pilot_charge_available(): no modo exclusivo a autorizacao vale por UMA cobranca. Depois que existe
--      cobranca criada a partir dela, nem cancelamento, nem vencimento, nem estorno abrem a segunda; nem uma atualizacao administrativa reabre o direito. Fora do modo exclusivo a
--      autorizacao segue valendo como na PAY-08, sem esse teto.
--   3) pay_charge_allowed passa a consultar as duas. Mesma assinatura, mesmos privilegios.
--   3b) pay_pilot_one_active(): no modo exclusivo, no maximo uma autorizacao vigente no banco inteiro.
--   3c) admin_pay_set_pilot_only recusa sair do modo com as cobrancas ligadas: a ordem de desligamento e imposta
--       pelo servidor, e nao confiada ao roteiro.
--   4) pay_pilot_running() existe apenas como LEITURA para o painel do Owner, para que ele veja se ha piloto
--      vigente. Ela nao entra na decisao de cobranca: fechar o caminho normal so porque existe uma autorizacao
--      mudaria, por efeito colateral, o comportamento atual de ofertas com politica ligada. A autoridade e a
--      chave do Owner, deliberada, e nao um efeito implicito.
--
-- O que NAO muda: a politica da oferta continua intacta, entao o gate segue exigindo pagamento para confirmar e
-- para abrir a sala. A recuperacao idempotente em pay_prepare_appointment_payment acontece ANTES desta checagem,
-- entao reenvio com a mesma chave, ou com outra havendo cobranca aberta, continua devolvendo a MESMA cobranca.
-- pay_insert_guard e BEFORE INSERT: webhook, reconciliacao, estorno e liberacao de reserva sao UPDATE e seguem
-- funcionando depois que o piloto encerra.
--
-- Nao faz: nao cria cobranca, nao altera preco, politica, estado financeiro, cadastro profissional, IA ou LiveKit.
-- Aplicar somente com autorizacao expressa do Owner, em uma transacao (nao usar db push nem migration repair).
-- Reversao: supabase/rollbacks/202612050001_rollback_pay13_modo_piloto_exclusivo.sql

begin;

do $$
begin
  if to_regclass('public.pay_pilot_authorizations') is null
     or to_regprocedure('public.pay_pilot_authorized(uuid,uuid)') is null
     or to_regprocedure('public.pay_normal_offering_authorized(uuid,uuid)') is null
     or to_regprocedure('public.pay_request_binding(uuid)') is null
     or to_regprocedure('public.admin_pay_overview()') is null then
    raise exception 'pay-13: pre-requisitos ausentes (PAY-06, PAY-08, PAY-11 e PAG-UX-04)';
  end if;
end;
$$;

-- 1a) Chave explicita do Owner. Nasce FALSE: aplicar a migration nao muda nada; o roteiro do piloto liga antes
--     de ligar as cobrancas e so desliga depois de encerrar tudo.
alter table public.pay_runtime_settings add column if not exists pilot_only boolean not null default false;

create function public.pay_pilot_only() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.pilot_only from public.pay_runtime_settings s where s.singleton), false)
$$;

create function public.admin_pay_set_pilot_only(p_pilot_only boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_charges boolean; v_previous boolean; v_active integer;
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner altera o modo piloto.' using errcode = '42501';
  end if;
  if p_pilot_only is null then
    raise exception 'Valor invalido.' using errcode = '22023';
  end if;
  -- Serializa a troca de modo com as escritas das autorizacoes. O lock da linha de settings tambem
  -- serializa a leitura de charges_enabled com uma mudanca concorrente da trava global.
  perform pg_catalog.pg_advisory_xact_lock(8713001);
  select pilot_only, charges_enabled into v_previous, v_charges
    from public.pay_runtime_settings where singleton for update;
  if not found then raise exception 'Configuracao financeira ausente.' using errcode = 'PT409'; end if;
  if not p_pilot_only and v_charges then
    raise exception 'Desligue as cobrancas antes de sair do modo piloto exclusivo.' using errcode = 'PT409';
  end if;
  if p_pilot_only and not v_previous then
    select count(*) into v_active from public.pay_pilot_authorizations
      where enabled and expires_at > now();
    if v_active > 1 then
      raise exception 'Revogue autorizacoes excedentes antes de ativar o modo piloto exclusivo.' using errcode = 'PT409';
    end if;
  end if;
  update public.pay_runtime_settings set pilot_only = p_pilot_only, updated_at = now() where singleton;
  return jsonb_build_object('pilot_only', public.pay_pilot_only());
end;
$$;

-- 1b) Ha piloto vigente? SOMENTE LEITURA, para o painel do Owner. Nao participa de pay_charge_allowed.
create function public.pay_pilot_running() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.pay_pilot_authorizations a
                  where a.enabled and a.expires_at > now())
$$;

-- 1c) NO MODO EXCLUSIVO, no maximo UMA autorizacao vigente no banco inteiro. A PAY-08 tem request_id como chave
--     primaria, logo garante uma autorizacao por solicitacao, mas nada impedia autorizar duas solicitacoes ao
--     mesmo tempo. O gatilho vale para qualquer caminho de escrita, inclusive DML direto do service_role.
--     O lock consultivo serializa as escritas: sem ele, duas autorizacoes concorrentes nao veem uma a outra.
create function public.pay_pilot_one_active() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_pilot_only boolean;
begin
  perform pg_catalog.pg_advisory_xact_lock(8713001);
  select pilot_only into v_pilot_only from public.pay_runtime_settings where singleton for share;
  if new.enabled and new.expires_at > now() and v_pilot_only then
    if exists (select 1 from public.pay_pilot_authorizations a
                where a.request_id <> new.request_id and a.enabled and a.expires_at > now()) then
      raise exception 'No modo piloto exclusivo so pode haver uma autorizacao vigente.' using errcode = 'PT409';
    end if;
  end if;
  return new;
end;
$$;
create trigger pay_pilot_one_active before insert or update on public.pay_pilot_authorizations
  for each row execute function public.pay_pilot_one_active();

-- 2) NO MODO EXCLUSIVO, a autorizacao do piloto vale por UMA cobranca: qualquer cobranca criada para o pedido consome o direito, e nem cancelamento, nem vencimento,
--    nem estorno abrem a segunda — uma atualizacao de validade ou reenvio nao reabre o direito.
--    Fora do modo exclusivo a autorizacao do piloto continua valendo como na PAY-08, sem esse teto.
create function public.pay_pilot_charge_available(p_user_id uuid, p_request_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.pay_pilot_authorized(p_user_id, p_request_id)
     and (not public.pay_pilot_only()
          or not exists (
            select 1
              from public.pay_pilot_authorizations a
              join public.appointment_payments p
                on p.request_id = a.request_id and p.client_id = a.user_id
             where a.request_id = p_request_id and a.user_id = p_user_id
               -- failure_reason e escrito SOMENTE por pay_fail_creation, que a Edge Function so chama com PROVA de
               -- que nenhuma cobranca foi criada no Asaas (falha antes do POST, cliente ambiguo, pagador sem
               -- documento, ou 4xx conclusivo do proprio POST) e que exige provider_payment_id nulo. Esses casos
               -- NAO consomem a autorizacao: sem isso, um cliente sem CPF cadastrado queimaria a autorizacao do
               -- Owner sem nunca ter gerado um Pix. Tentativa INCONCLUSIVA e o oposto: fica 'criando' com
               -- failure_reason nulo, consome a autorizacao e continua bloqueada pelo indice de cobranca aberta.
               and (p.failure_reason is null or p.provider_payment_id is not null)
          ))
$$;

-- 3) Mesma assinatura e mesmos privilegios; muda so quem pode criar.
create or replace function public.pay_charge_allowed(p_user_id uuid, p_request_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.pay_charges_enabled()
     and public.pay_request_binding(p_request_id) in ('ok', 'sem_preco', 'oferta_inativa')
     and (public.pay_pilot_charge_available(p_user_id, p_request_id)
          or (not public.pay_pilot_only()
              and public.pay_normal_offering_authorized(p_user_id, p_request_id)))
$$;

-- 4) O Owner precisa enxergar o estado do piloto no painel antes de ligar qualquer coisa. Mesmo texto da PAY-06,
--    acrescido de 'piloto_vigente' e 'piloto_autorizacoes'.
create or replace function public.admin_pay_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner acompanha os pagamentos.' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'charges_enabled', public.pay_charges_enabled(),
    'modo_piloto', public.pay_pilot_only(),
    'piloto_vigente', public.pay_pilot_running(),
    'piloto_autorizacoes', (select count(*) from public.pay_pilot_authorizations a where a.enabled and a.expires_at > now()),
    'total', (select count(*) from public.appointment_payments),
    'por_situacao', coalesce((select jsonb_object_agg(s.status, s.n) from (
        select status, count(*) as n from public.appointment_payments group by status) s), '{}'::jsonb),
    'revisoes_abertas', (select count(*) from public.pay_reconciliation_log where resolved_at is null),
    'ultimo_evento_em', (select max(received_at) from public.appointment_payment_events)
  ) into r;
  return r;
end;
$$;

revoke all on function public.pay_pilot_only() from public, anon, authenticated;
revoke all on function public.pay_pilot_running() from public, anon, authenticated;
revoke all on function public.admin_pay_set_pilot_only(boolean) from public, anon;
grant execute on function public.admin_pay_set_pilot_only(boolean) to authenticated;
revoke all on function public.pay_pilot_charge_available(uuid, uuid) from public, anon, authenticated;
revoke all on function public.pay_pilot_one_active() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.pay_pilot_only() to service_role';
    execute 'grant execute on function public.pay_pilot_running() to service_role';
    execute 'grant execute on function public.admin_pay_set_pilot_only(boolean) to service_role';
    execute 'grant execute on function public.pay_pilot_charge_available(uuid, uuid) to service_role';
  end if;
end $$;

commit;

