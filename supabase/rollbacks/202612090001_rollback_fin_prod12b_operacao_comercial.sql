-- Reversao da FIN-PROD-12B. Idempotente. NAO altera nenhuma chave financeira: charges_enabled, pilot_only,
-- pay_auto_confirm_settings.enabled e o cron permanecem exatamente como estao no momento da reversao.
-- Recusa a reversao quando existe historico ou operacao aberta; nunca apaga auditoria financeira.
begin;

select pg_catalog.pg_advisory_xact_lock(8713001);
do $$ begin
  perform 1 from public.pay_runtime_settings where singleton for update;
  perform 1 from public.pay_auto_confirm_settings where singleton for update;
  lock table public.pay_config_history in share row exclusive mode;
  if (select charges_enabled from public.pay_runtime_settings where singleton)
     or (select enabled from public.pay_auto_confirm_settings where singleton)
     or coalesce((public.pay_reconcile_cron_state() ->> 'ativo')::boolean, false)
     or exists (select 1 from public.pay_config_history) then
    raise exception 'Rollback financeiro recusado: operacao ou historico existente. Preserve a migration e os registros.' using errcode = 'PT409';
  end if;
end $$;

drop trigger if exists pay_config_audit_runtime on public.pay_runtime_settings;
drop trigger if exists pay_config_audit_auto_confirm on public.pay_auto_confirm_settings;

drop function if exists public.admin_pay_set_reconcile_cron(boolean, text, integer, text);
drop function if exists public.admin_pay_set_auto_confirm(boolean, text);
drop function if exists public.admin_pay_set_charges_enabled(boolean, text);
drop function if exists public.admin_pay_commercial_pause(text);
drop function if exists public.admin_pay_commercial_enable(text);
drop function if exists public.admin_pay_config_history(integer);
drop function if exists public.admin_pay_verify_dependency(text, text);
drop function if exists public.admin_pay_commercial_status();
drop function if exists public.pay_cfg_reason(text, boolean, text);
drop function if exists public.pay_cfg_mark(text, text);
drop function if exists public.pay_commercial_preflight();
drop function if exists public.pay_pf_item(text, boolean, boolean, text);
drop function if exists public.pay_reconcile_cron_set(boolean);
drop function if exists public.pay_reconcile_secret_present();
drop function if exists public.pay_reconcile_candidates_snapshot();
drop function if exists public.pay_reconcile_cron_state();
drop function if exists public.pay_config_audit();

drop trigger if exists pay_config_history_no_truncate on public.pay_config_history;
drop trigger if exists pay_config_history_no_change on public.pay_config_history;
drop table if exists public.pay_config_history;
drop function if exists public.pay_config_history_immutable();

commit;
