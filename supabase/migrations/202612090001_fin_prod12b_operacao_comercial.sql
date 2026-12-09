-- ============================================================================
-- FIN-PROD-12B | Operacao comercial autonoma do Instituto. NAO APLICADA.
--
-- Objetivo: o Owner habilita o Pix nos servicos e publica horarios; dai em diante o cliente pede, o Pix aparece, o
-- Asaas confirma e a sala abre. Nenhuma autorizacao individual do Owner no fluxo comercial.
--
-- O que ja existia e e REUTILIZADO sem mudanca: admin_set_pay_offering_policy (servico com Pix), admin_pay_set_pilot_only,
-- admin_pay_overview, admin_pay_quarantine_*, admin_pay_reconcile_dry_run, pay_reconcile_health, pay_charge_allowed,
-- pay_insert_guard e a confirmacao automatica pay_auto_confirm_by_provider.
--
-- O que FALTAVA (so isto e criado aqui):
--   1) charges_enabled e pay_auto_confirm_settings.enabled so mudavam por SQL manual, sem trilha;
--   2) nao havia verificacao de requisitos no servidor antes de abrir cobrancas comerciais;
--   3) o cron financeiro so podia ser ligado por script de operacao, sem historico;
--   4) nao havia leitura unica do estado comercial (chaves + dependencias + historico).
--
-- Entregas:
--   * pay_config_history: trilha append-only de TODA mudanca de chave (RPC ou SQL direto, via gatilho);
--   * pay_commercial_preflight(): requisitos verificados no servidor (itens bloqueantes e avisos);
--   * admin_pay_commercial_status(): estado, chaves, dependencias, candidatos do reconciliador e historico;
--   * admin_pay_commercial_enable(reason): configuracao integrada, na ordem segura, so se o preflight passar;
--   * admin_pay_commercial_pause(reason): bloqueio de emergencia de NOVAS cobrancas (nao cancela nada);
--   * controles avancados: admin_pay_set_charges_enabled, admin_pay_set_auto_confirm, admin_pay_set_reconcile_cron;
--   * admin_pay_config_history(limit).
--
-- Garantias: somente o Owner (course_payment_is_owner) executa as RPCs; nada exposto a anon; nenhuma escrita direta pelo
-- navegador; lock consultivo 8713001 (o mesmo do modo piloto) serializa as trocas; cada RPC devolve o estado RELIDO.
-- O bloqueio de emergencia fecha apenas charges_enabled: webhook, recebimento, confirmacao automatica, reconciliacao,
-- cobranca ja existente e auditoria continuam. Nada e cancelado ou liberado por ele.
-- O cron manipulado e SOMENTE 'potala-pay-reconcile-v1'; o job do varredor de salas nunca e tocado.
--
-- Nao faz: nao cria cobranca, nao altera preco/politica/estado financeiro, nao toca cadastro profissional, IA ou LiveKit,
-- nao liga nada ao ser aplicada (todas as chaves permanecem como estao).
-- Aplicar somente com autorizacao expressa do Owner, em uma transacao (nao usar db push nem migration repair).
-- Reversao: supabase/rollbacks/202612090001_rollback_fin_prod12b_operacao_comercial.sql
-- ============================================================================
begin;

do $$
begin
  if to_regclass('public.pay_runtime_settings') is null
     or to_regclass('public.pay_auto_confirm_settings') is null
     or to_regclass('public.pay_offering_policies') is null
     or to_regclass('public.appointment_payment_quarantines') is null
     or to_regclass('public.pay_reconciliation_log') is null
     or to_regprocedure('public.course_payment_is_owner()') is null
     or to_regprocedure('public.pay_reconcile_health(timestamptz)') is null
     or to_regprocedure('public.pay_list_expired_unpaid(timestamptz)') is null
     or to_regprocedure('public.admin_pay_set_pilot_only(boolean)') is null
     or to_regprocedure('public.pay_pilot_running()') is null then
    raise exception 'fin-prod-12b: pre-requisitos ausentes (PAY-02, PAY-12, PAY-13, HOM-PROD-08 e FIN-PROD-10B)';
  end if;
end;
$$;

-- 1) Trilha append-only de mudancas de chave. Sem dado pessoal; o autor e o id do usuario (null = SQL direto).
create table public.pay_config_history (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  setting text not null check (setting in ('charges_enabled', 'pilot_only', 'auto_confirm', 'reconcile_cron', 'provider_api', 'webhook_delivery', 'reconciler_execution')),
  old_value boolean,
  new_value boolean,
  source text not null check (source in ('owner_rpc', 'sql')),
  action text check (action is null or action in ('ativar_comercial', 'bloqueio_emergencia', 'chave_avancada', 'homologacao')),
  reason text check (reason is null or char_length(reason) <= 300),
  actor uuid,
  detail jsonb,
  created_at timestamptz not null default now()
);
create index pay_config_history_seq on public.pay_config_history (seq desc);
alter table public.pay_config_history enable row level security;
revoke all on table public.pay_config_history from public, anon, authenticated;

create function public.pay_config_history_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'O historico de configuracao financeira e somente de acrescimo.' using errcode = '42501';
end;
$$;
create trigger pay_config_history_no_change before update or delete on public.pay_config_history
  for each row execute function public.pay_config_history_immutable();
create trigger pay_config_history_no_truncate before truncate on public.pay_config_history
  for each statement execute function public.pay_config_history_immutable();

-- 2) Gatilho de auditoria: registra a mudanca por qualquer caminho (RPC do Owner, SQL Editor, service_role).
--    As RPCs deste arquivo informam origem, acao e motivo por set_config local; sem isso a origem e 'sql'.
create function public.pay_config_audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_source text := case when nullif(pg_catalog.current_setting('potala.pay_cfg_source', true), '') = 'owner_rpc' then 'owner_rpc' else 'sql' end;
  v_action text := nullif(pg_catalog.current_setting('potala.pay_cfg_action', true), '');
  v_reason text := left(nullif(pg_catalog.current_setting('potala.pay_cfg_reason', true), ''), 300);
  v_actor uuid := (select auth.uid());
begin
  if tg_table_name = 'pay_runtime_settings' then
    if new.charges_enabled is distinct from old.charges_enabled then
      insert into public.pay_config_history(setting, old_value, new_value, source, action, reason, actor)
      values ('charges_enabled', old.charges_enabled, new.charges_enabled, v_source, v_action, v_reason, v_actor);
    end if;
    -- via jsonb: a coluna pilot_only some se a PAY-13 for revertida; o gatilho nao pode quebrar a atualizacao de settings.
    if (pg_catalog.to_jsonb(new) ->> 'pilot_only') is distinct from (pg_catalog.to_jsonb(old) ->> 'pilot_only') then
      insert into public.pay_config_history(setting, old_value, new_value, source, action, reason, actor)
      values ('pilot_only', (pg_catalog.to_jsonb(old) ->> 'pilot_only')::boolean, (pg_catalog.to_jsonb(new) ->> 'pilot_only')::boolean, v_source, v_action, v_reason, v_actor);
    end if;
  else
    if new.enabled is distinct from old.enabled then
      insert into public.pay_config_history(setting, old_value, new_value, source, action, reason, actor)
      values ('auto_confirm', old.enabled, new.enabled, v_source, v_action, v_reason, v_actor);
    end if;
  end if;
  return null;
end;
$$;
create trigger pay_config_audit_runtime after update on public.pay_runtime_settings
  for each row execute function public.pay_config_audit();
create trigger pay_config_audit_auto_confirm after update on public.pay_auto_confirm_settings
  for each row execute function public.pay_config_audit();

-- 3) Dependencias lidas do banco. Dinamico: nao quebra onde pg_cron/Vault nao existem.
create function public.pay_reconcile_cron_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  if to_regclass('cron.job') is null then
    return jsonb_build_object('disponivel', false, 'existe', false, 'ativo', false);
  end if;
  execute $q$
    select coalesce(
      (select jsonb_build_object('disponivel', true, 'existe', true, 'ativo', j.active, 'agenda', j.schedule)
         from cron.job j where j.jobname = 'potala-pay-reconcile-v1' limit 1),
      jsonb_build_object('disponivel', true, 'existe', false, 'ativo', false))
  $q$ into r;
  return r;
end;
$$;

-- true / false = segredo presente ou nao; null = Vault indisponivel (nao verificavel aqui).
create function public.pay_reconcile_secret_present() returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare r boolean;
begin
  if to_regclass('vault.secrets') is null then return null; end if;
  execute $q$ select exists (select 1 from vault.secrets where name = 'potala_pay_reconcile_token') $q$ into r;
  return r;
end;
$$;

-- Identidade dos candidatos, nao apenas contagem. Somente a RPC Owner divulga esta revisao.
create function public.pay_reconcile_candidates_snapshot() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('total', jsonb_array_length(x.items), 'revisao', md5(x.items::text), 'itens', x.items)
  from (select coalesce(jsonb_agg(jsonb_build_object('payment_id', p.payment_id, 'request_id', p.request_id,
       'status', p.status, 'amount_cents', p.amount_cents) order by p.payment_id), '[]'::jsonb) items
       from public.pay_list_expired_unpaid(now()) p) x
$$;

-- Liga/desliga SOMENTE o job do reconciliador de pagamentos. Interna.
create function public.pay_reconcile_cron_set(p_active boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_job bigint;
begin
  if to_regclass('cron.job') is null then
    raise exception 'pg_cron indisponivel.' using errcode = 'P0002';
  end if;
  execute $q$ select j.jobid from cron.job j where j.jobname = 'potala-pay-reconcile-v1' limit 1 $q$ into v_job;
  if v_job is null then
    raise exception 'Job do reconciliador financeiro nao esta agendado.' using errcode = 'P0002';
  end if;
  execute 'select cron.alter_job($1, active := $2)' using v_job, p_active;
end;
$$;

-- 4) Preflight no servidor. Itens bloqueantes impedem a abertura comercial; avisos so informam.
create function public.pay_pf_item(p_key text, p_ok boolean, p_blocking boolean, p_detail text) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('chave', p_key, 'ok', coalesce(p_ok, false), 'bloqueante', p_blocking, 'detalhe', p_detail)
$$;

create function public.pay_commercial_preflight() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_ofertas integer; v_incoerentes integer; v_criticas integer; v_quarentenas integer; v_desistidas integer;
  v_cron jsonb := public.pay_reconcile_cron_state(); v_secret boolean := public.pay_reconcile_secret_present();
  v_itens jsonb; v_bloqueios jsonb;
begin
  select count(*) into v_ofertas
    from public.pay_offering_policies po
    join public.op_records o on o.collection = 'activity_offerings' and o.id = po.offering_id
         and coalesce((o.document ->> 'active')::boolean, true)
   where po.enabled and po.require_prepayment
     and exists (select 1 from public.appointment_service_prices sp where sp.offering_id = po.offering_id and sp.active);
  select count(*) into v_incoerentes
    from public.pay_offering_policies po
   where po.enabled and po.require_prepayment
     and not (exists (select 1 from public.op_records o where o.collection = 'activity_offerings' and o.id = po.offering_id
                        and coalesce((o.document ->> 'active')::boolean, true))
              and exists (select 1 from public.appointment_service_prices sp where sp.offering_id = po.offering_id and sp.active));
  select count(*) into v_criticas from public.pay_reconciliation_log r
   where r.resolved_at is null
     and r.kind in ('divergencia_financeira', 'divergencia_status', 'pago_sem_atendimento', 'liberacao_bloqueada');
  select count(*) into v_quarentenas from public.appointment_payment_quarantines q where q.status = 'ativa';
  select count(*) into v_desistidas from public.pay_reconcile_attempts t where t.gave_up_at is not null;

  v_itens := jsonb_build_array(
    public.pay_pf_item('ofertas_com_pix', v_ofertas >= 1, true,
      case when v_ofertas >= 1 then v_ofertas || ' servico(s) com Pix ativo, preco ativo e pre-pagamento exigido'
           else 'Nenhum servico ativo com Pix, preco ativo e pre-pagamento exigido' end),
    public.pay_pf_item('politicas_coerentes', v_incoerentes = 0, true,
      case when v_incoerentes = 0 then 'Todas as politicas ligadas tem servico ativo e preco ativo'
           else v_incoerentes || ' politica(s) ligada(s) sem servico ativo ou sem preco ativo' end),
    public.pay_pf_item('reconciliador_agendado', coalesce((v_cron ->> 'existe')::boolean, false), true,
      case when coalesce((v_cron ->> 'existe')::boolean, false) then 'Job do reconciliador agendado'
           else 'Job do reconciliador nao esta agendado (pg_cron)' end),
    public.pay_pf_item('reconciliador_ativo', coalesce((v_cron ->> 'ativo')::boolean, false), true,
      case when coalesce((v_cron ->> 'ativo')::boolean, false) then 'Reconciliador ativo'
           else 'Reconciliador pausado: ative-o nos controles avancados depois da chamada manual autenticada' end),
    public.pay_pf_item('segredo_reconciliador', coalesce(v_secret, false), true,
      case when v_secret is null then 'Cofre indisponivel para conferencia aqui'
           when v_secret then 'Segredo do reconciliador cadastrado; funcionamento requer homologacao supervisionada'
           else 'Segredo do reconciliador ausente no cofre' end),
    public.pay_pf_item('asaas_homologado', exists (select 1 from public.pay_config_history h
      where h.setting = 'provider_api' and h.action = 'homologacao' and h.created_at > now() - interval '30 days'), true,
      'Autenticacao real com o provedor deve ter evidencia registrada pelo Owner'),
    public.pay_pf_item('webhook_homologado', exists (select 1 from public.pay_config_history h
      where h.setting = 'webhook_delivery' and h.action = 'homologacao' and h.created_at > now() - interval '30 days'), true,
      'Entrega real de evento do webhook deve ter evidencia registrada pelo Owner'),
    public.pay_pf_item('reconciliador_homologado', exists (select 1 from public.pay_config_history h
      where h.setting = 'reconciler_execution' and h.action = 'homologacao' and h.created_at > now() - interval '30 days'), true,
      'Execucao supervisionada do reconciliador deve ter evidencia registrada pelo Owner'),
    public.pay_pf_item('sem_revisao_critica_aberta', v_criticas = 0, true,
      case when v_criticas = 0 then 'Nenhuma revisao financeira critica aberta'
           else v_criticas || ' revisao(oes) financeira(s) critica(s) aberta(s)' end),
    public.pay_pf_item('reconciliacao_sem_desistencia', v_desistidas = 0, false,
      case when v_desistidas = 0 then 'Nenhuma cobranca com conferencia desistida'
           else v_desistidas || ' cobranca(s) com conferencia desistida' end),
    public.pay_pf_item('sem_piloto_vigente', not public.pay_pilot_running(), false,
      case when public.pay_pilot_running() then 'Ha autorizacao de piloto vigente' else 'Sem autorizacao de piloto vigente' end),
    public.pay_pf_item('quarentenas_ativas', v_quarentenas = 0, false,
      case when v_quarentenas = 0 then 'Nenhuma quarentena ativa'
           else v_quarentenas || ' pagamento(s) em quarentena: continuam protegidos de cancelamento automatico' end));

  select coalesce(jsonb_agg(i ->> 'chave'), '[]'::jsonb) into v_bloqueios
    from jsonb_array_elements(v_itens) i where (i ->> 'bloqueante')::boolean and not (i ->> 'ok')::boolean;
  return jsonb_build_object('ready', jsonb_array_length(v_bloqueios) = 0, 'bloqueios', v_bloqueios, 'itens', v_itens);
end;
$$;

-- 5) Estado comercial integrado (somente leitura, somente Owner).
create function public.admin_pay_commercial_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_charges boolean := public.pay_charges_enabled(); v_pilot boolean := public.pay_pilot_only();
  v_auto boolean := public.pay_auto_confirm_enabled(); v_cron jsonb := public.pay_reconcile_cron_state();
  v_estado text;
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner acompanha a operacao comercial.' using errcode = '42501';
  end if;
  v_estado := case
    when not v_charges then 'fechado'
    when v_pilot then 'piloto'
    when v_auto and coalesce((v_cron ->> 'ativo')::boolean, false) then 'comercial'
    else 'parcial' end;
  return jsonb_build_object(
    'estado', v_estado,
    'chaves', jsonb_build_object('cobrancas_ligadas', v_charges, 'modo_piloto', v_pilot,
      'confirmacao_automatica', v_auto, 'reconciliador', v_cron),
    'ofertas_com_pix', coalesce((select jsonb_agg(jsonb_build_object('offering_id', po.offering_id,
                 'title', coalesce(nullif(btrim(o.document ->> 'title'), ''), nullif(btrim(d.document ->> 'title'), ''), po.offering_id),
                 'amount_cents', sp.amount_cents)
                                                    order by po.offering_id)
        from public.pay_offering_policies po
        join public.op_records o on o.collection = 'activity_offerings' and o.id = po.offering_id
             and coalesce((o.document ->> 'active')::boolean, true)
        left join public.op_records d on d.collection = 'activity_definitions' and d.id = o.document ->> 'definition_id'
        join public.appointment_service_prices sp on sp.offering_id = po.offering_id and sp.active
       where po.enabled and po.require_prepayment), '[]'::jsonb),
    'preflight', public.pay_commercial_preflight(),
    'saude_reconciliacao', public.pay_reconcile_health(),
    'candidatos_reconciliador', (public.pay_reconcile_candidates_snapshot() ->> 'total')::integer,
    'revisao_reconciliador', public.pay_reconcile_candidates_snapshot(),
    'quarentenas_ativas', (select count(*) from public.appointment_payment_quarantines q where q.status = 'ativa'),
    'cobrancas_abertas', (select count(*) from public.appointment_payments p where p.status in ('criando', 'aguardando_pagamento')),
    'ultimo_evento_em', (select max(received_at) from public.appointment_payment_events),
    'dependencias_externas', jsonb_build_object('verificadas_no_banco', false,
      'itens', jsonb_build_array('Funcao do webhook publicada e com segredo do Asaas', 'Chave de acesso ao Asaas na funcao de criacao',
                                 'Webhook cadastrado no painel do Asaas')),
    'historico', coalesce((select jsonb_agg(jsonb_build_object('quando', h.created_at, 'chave', h.setting, 'de', h.old_value,
                  'para', h.new_value, 'origem', h.source, 'acao', h.action, 'motivo', h.reason, 'autor', h.actor) order by h.seq desc)
        from (select * from public.pay_config_history order by seq desc limit 20) h), '[]'::jsonb));
end;
$$;

create function public.admin_pay_config_history(p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner consulta o historico financeiro.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('quando', h.created_at, 'chave', h.setting, 'de', h.old_value,
            'para', h.new_value, 'origem', h.source, 'acao', h.action, 'motivo', h.reason, 'autor', h.actor, 'detalhe', h.detail)
            order by h.seq desc)
    from (select * from public.pay_config_history order by seq desc limit greatest(1, least(coalesce(p_limit, 50), 200))) h), '[]'::jsonb);
end;
$$;

-- Marca a origem/acao/motivo da transacao para o gatilho de auditoria.
create function public.admin_pay_verify_dependency(p_key text, p_evidence text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner registra a homologacao financeira.' using errcode = '42501';
  end if;
  if p_key not in ('provider_api', 'webhook_delivery', 'reconciler_execution')
     or char_length(btrim(coalesce(p_evidence, ''))) not between 10 and 300 then
    raise exception 'Informe a dependencia e uma referencia de evidencia (10 a 300 caracteres).' using errcode = '22023';
  end if;
  insert into public.pay_config_history(setting, new_value, source, action, reason, actor)
  values (p_key, true, 'owner_rpc', 'homologacao', btrim(p_evidence), (select auth.uid()));
  return public.admin_pay_commercial_status();
end;
$$;

-- Marca a origem/acao/motivo da transacao para o gatilho de auditoria.
create function public.pay_cfg_mark(p_action text, p_reason text) returns void
language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.set_config('potala.pay_cfg_source', 'owner_rpc', true);
  perform pg_catalog.set_config('potala.pay_cfg_action', coalesce(p_action, ''), true);
  perform pg_catalog.set_config('potala.pay_cfg_reason', coalesce(p_reason, ''), true);
end;
$$;

-- Motivo: obrigatorio e identificavel para ativacao; opcional (com texto padrao) no bloqueio de emergencia.
create function public.pay_cfg_reason(p_reason text, p_required boolean, p_default text) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := btrim(coalesce(p_reason, ''));
begin
  if v = '' and not p_required then return p_default; end if;
  if char_length(v) < 10 or char_length(v) > 300 then
    raise exception 'Informe o motivo da mudanca (10 a 300 caracteres).' using errcode = '22023';
  end if;
  return v;
end;
$$;

-- 6) Ativacao comercial integrada. A ordem e imposta aqui: confirmacao automatica ANTES de abrir cobrancas, saida do modo
--    piloto e abertura no mesmo comando atomico. Preflight reprovado = nada muda.
create function public.admin_pay_commercial_enable(p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_reason text; v_pf jsonb;
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner ativa a operacao comercial.' using errcode = '42501';
  end if;
  v_reason := public.pay_cfg_reason(p_reason, true, null);
  perform pg_catalog.pg_advisory_xact_lock(8713001);
  perform 1 from public.pay_runtime_settings where singleton for update;
  if not found then raise exception 'Configuracao financeira ausente.' using errcode = 'PT409'; end if;
  perform 1 from public.pay_auto_confirm_settings where singleton for update;
  if not found then raise exception 'Configuracao da confirmacao automatica ausente.' using errcode = 'PT409'; end if;
  v_pf := public.pay_commercial_preflight();
  if not (v_pf ->> 'ready')::boolean then
    raise exception 'Preflight comercial reprovado: %', (v_pf -> 'bloqueios')::text using errcode = 'PT409', hint = v_pf::text;
  end if;
  perform public.pay_cfg_mark('ativar_comercial', v_reason);
  update public.pay_auto_confirm_settings set enabled = true where singleton and not enabled;
  update public.pay_runtime_settings set charges_enabled = true, pilot_only = false
   where singleton and (not charges_enabled or pilot_only);
  return public.admin_pay_commercial_status();
end;
$$;

-- 7) Bloqueio de emergencia: fecha SOMENTE novas cobrancas. Nao cancela, nao libera, nao toca webhook/recebimento/
--    confirmacao/reconciliacao/auditoria. Idempotente.
create function public.admin_pay_commercial_pause(p_reason text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_reason text;
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner aciona o bloqueio de emergencia.' using errcode = '42501';
  end if;
  v_reason := public.pay_cfg_reason(p_reason, false, 'Bloqueio de emergencia pela Central Financeira');
  perform pg_catalog.pg_advisory_xact_lock(8713001);
  perform 1 from public.pay_runtime_settings where singleton for update;
  if not found then raise exception 'Configuracao financeira ausente.' using errcode = 'PT409'; end if;
  perform public.pay_cfg_mark('bloqueio_emergencia', v_reason);
  update public.pay_runtime_settings set charges_enabled = false where singleton and charges_enabled;
  -- O bloqueio nao depende de consultas auxiliares (cron, Vault, saude ou eventos).
  return jsonb_build_object('estado', 'fechado', 'chaves', jsonb_build_object('cobrancas_ligadas', false));
end;
$$;

-- 8) Controles avancados (diagnostico e contencao). Abrir cobranca fora do modo piloto passa pelo MESMO preflight.
create function public.admin_pay_set_charges_enabled(p_enabled boolean, p_reason text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_reason text; v_pilot boolean; v_pf jsonb;
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner altera a trava de cobrancas.' using errcode = '42501';
  end if;
  if p_enabled is null then raise exception 'Valor invalido.' using errcode = '22023'; end if;
  v_reason := public.pay_cfg_reason(p_reason, p_enabled, 'Bloqueio de emergencia pela Central Financeira');
  perform pg_catalog.pg_advisory_xact_lock(8713001);
  select pilot_only into v_pilot from public.pay_runtime_settings where singleton for update;
  if not found then raise exception 'Configuracao financeira ausente.' using errcode = 'PT409'; end if;
  if p_enabled and not v_pilot then
    perform 1 from public.pay_auto_confirm_settings where singleton and enabled for update;
    if not found then
      raise exception 'Ligue a confirmacao automatica antes de abrir cobrancas comerciais.' using errcode = 'PT409';
    end if;
    v_pf := public.pay_commercial_preflight();
    if not (v_pf ->> 'ready')::boolean then
      raise exception 'Preflight comercial reprovado: %', (v_pf -> 'bloqueios')::text using errcode = 'PT409', hint = v_pf::text;
    end if;
  end if;
  perform public.pay_cfg_mark(case when p_enabled then 'chave_avancada' else 'bloqueio_emergencia' end, v_reason);
  update public.pay_runtime_settings set charges_enabled = p_enabled where singleton and charges_enabled is distinct from p_enabled;
  return public.admin_pay_commercial_status();
end;
$$;

create function public.admin_pay_set_auto_confirm(p_enabled boolean, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_reason text; v_charges boolean; v_pilot boolean;
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner altera a confirmacao automatica.' using errcode = '42501';
  end if;
  if p_enabled is null then raise exception 'Valor invalido.' using errcode = '22023'; end if;
  v_reason := public.pay_cfg_reason(p_reason, true, null);
  perform pg_catalog.pg_advisory_xact_lock(8713001);
  select charges_enabled, pilot_only into v_charges, v_pilot from public.pay_runtime_settings where singleton for update;
  if not found then raise exception 'Configuracao financeira ausente.' using errcode = 'PT409'; end if;
  if not p_enabled and v_charges and not v_pilot then
    raise exception 'Bloqueie novas cobrancas antes de desligar a confirmacao automatica.' using errcode = 'PT409';
  end if;
  perform 1 from public.pay_auto_confirm_settings where singleton for update;
  if not found then raise exception 'Configuracao da confirmacao automatica ausente.' using errcode = 'PT409'; end if;
  perform public.pay_cfg_mark('chave_avancada', v_reason);
  update public.pay_auto_confirm_settings set enabled = p_enabled where singleton and enabled is distinct from p_enabled;
  return public.admin_pay_commercial_status();
end;
$$;

-- Ligar o reconciliador exige que o Owner declare quantos candidatos ele viu (p_expected_candidates): se o cenario mudou,
-- recusa. O reconciliador SEMPRE confirma o estado no Asaas antes de agir; o numero e so para a decisao ser consciente.
create function public.admin_pay_set_reconcile_cron(p_active boolean, p_reason text, p_expected_candidates integer default null,
  p_expected_revision text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_reason text; v_before jsonb; v_snapshot jsonb; v_now integer; v_charges boolean; v_pilot boolean;
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner altera o reconciliador financeiro.' using errcode = '42501';
  end if;
  if p_active is null then raise exception 'Valor invalido.' using errcode = '22023'; end if;
  v_reason := public.pay_cfg_reason(p_reason, true, null);
  perform pg_catalog.pg_advisory_xact_lock(8713001);
  select charges_enabled, pilot_only into v_charges, v_pilot from public.pay_runtime_settings where singleton for update;
  if not found then raise exception 'Configuracao financeira ausente.' using errcode = 'PT409'; end if;
  if not p_active and v_charges and not v_pilot then
    raise exception 'Bloqueie novas cobrancas antes de pausar o reconciliador.' using errcode = 'PT409';
  end if;
  v_before := public.pay_reconcile_cron_state();
  if not coalesce((v_before ->> 'existe')::boolean, false) then
    raise exception 'Job do reconciliador financeiro nao esta agendado.' using errcode = 'P0002';
  end if;
  v_snapshot := public.pay_reconcile_candidates_snapshot();
  v_now := (v_snapshot ->> 'total')::integer;
  if p_active then
    if not coalesce(public.pay_reconcile_secret_present(), false) then
      raise exception 'Segredo do reconciliador nao verificavel.' using errcode = 'PT409';
    end if;
    if not exists (select 1 from public.pay_config_history h
                   where h.setting = 'reconciler_execution' and h.action = 'homologacao'
                     and h.created_at > now() - interval '30 days') then
      raise exception 'Homologacao supervisionada do reconciliador pendente.' using errcode = 'PT409';
    end if;
    if p_expected_candidates is null or p_expected_candidates is distinct from v_now
       or p_expected_revision is distinct from (v_snapshot ->> 'revisao') then
      raise exception 'O cenario mudou: revisao dos candidatos diferente. Confira e confirme de novo.' using errcode = 'PT409';
    end if;
  end if;
  if (v_before ->> 'ativo')::boolean is distinct from p_active then
    perform public.pay_reconcile_cron_set(p_active);
    insert into public.pay_config_history(setting, old_value, new_value, source, action, reason, actor, detail)
    values ('reconcile_cron', (v_before ->> 'ativo')::boolean, p_active, 'owner_rpc', 'chave_avancada', v_reason,
            (select auth.uid()), v_snapshot);
  end if;
  return public.admin_pay_commercial_status();
end;
$$;

-- Privilegios: so autenticado (com checagem de Owner dentro) e service_role; internas so service_role.
revoke all on function public.pay_config_audit() from public, anon, authenticated;
revoke all on function public.pay_config_history_immutable() from public, anon, authenticated;
revoke all on function public.pay_reconcile_cron_state() from public, anon, authenticated;
revoke all on function public.pay_reconcile_secret_present() from public, anon, authenticated;
revoke all on function public.pay_reconcile_cron_set(boolean) from public, anon, authenticated;
revoke all on function public.pay_pf_item(text, boolean, boolean, text) from public, anon, authenticated;
revoke all on function public.pay_commercial_preflight() from public, anon, authenticated;
revoke all on function public.pay_cfg_mark(text, text) from public, anon, authenticated;
revoke all on function public.pay_cfg_reason(text, boolean, text) from public, anon, authenticated;
revoke all on function public.admin_pay_commercial_status() from public, anon;
revoke all on function public.admin_pay_config_history(integer) from public, anon;
revoke all on function public.admin_pay_verify_dependency(text, text) from public, anon;
revoke all on function public.admin_pay_commercial_enable(text) from public, anon;
revoke all on function public.admin_pay_commercial_pause(text) from public, anon;
revoke all on function public.admin_pay_set_charges_enabled(boolean, text) from public, anon;
revoke all on function public.admin_pay_set_auto_confirm(boolean, text) from public, anon;
revoke all on function public.admin_pay_set_reconcile_cron(boolean, text, integer, text) from public, anon;
revoke all on function public.pay_reconcile_candidates_snapshot() from public, anon, authenticated;
grant execute on function public.admin_pay_commercial_status() to authenticated;
grant execute on function public.admin_pay_config_history(integer) to authenticated;
grant execute on function public.admin_pay_verify_dependency(text, text) to authenticated;
grant execute on function public.admin_pay_commercial_enable(text) to authenticated;
grant execute on function public.admin_pay_commercial_pause(text) to authenticated;
grant execute on function public.admin_pay_set_charges_enabled(boolean, text) to authenticated;
grant execute on function public.admin_pay_set_auto_confirm(boolean, text) to authenticated;
grant execute on function public.admin_pay_set_reconcile_cron(boolean, text, integer, text) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.pay_reconcile_cron_state() to service_role';
    execute 'grant execute on function public.pay_commercial_preflight() to service_role';
    execute 'grant execute on function public.admin_pay_commercial_status() to service_role';
    execute 'grant execute on function public.admin_pay_config_history(integer) to service_role';
    execute 'grant execute on function public.admin_pay_commercial_enable(text) to service_role';
    execute 'grant execute on function public.admin_pay_commercial_pause(text) to service_role';
    execute 'grant execute on function public.admin_pay_set_charges_enabled(boolean, text) to service_role';
    execute 'grant execute on function public.admin_pay_set_auto_confirm(boolean, text) to service_role';
    execute 'grant execute on function public.admin_pay_set_reconcile_cron(boolean, text, integer, text) to service_role';
  end if;
end $$;

commit;
