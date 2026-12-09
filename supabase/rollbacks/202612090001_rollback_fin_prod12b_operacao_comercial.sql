-- Reversao da FIN-PROD-12B. Idempotente. NAO altera nenhuma chave financeira: charges_enabled, pilot_only,
-- pay_auto_confirm_settings.enabled e o cron permanecem exatamente como estao no momento da reversao.
-- ATENCAO: remove o historico pay_config_history. Exporte-o antes se precisar preserva-lo:
--   copy (select * from public.pay_config_history order by seq) to stdout with csv header;
-- Para FECHAR cobrancas antes de reverter, use admin_pay_commercial_pause (ou update direto em pay_runtime_settings).
begin;

drop trigger if exists pay_config_audit_runtime on public.pay_runtime_settings;
drop trigger if exists pay_config_audit_auto_confirm on public.pay_auto_confirm_settings;

drop function if exists public.admin_pay_set_reconcile_cron(boolean, text, integer);
drop function if exists public.admin_pay_set_auto_confirm(boolean, text);
drop function if exists public.admin_pay_set_charges_enabled(boolean, text);
drop function if exists public.admin_pay_commercial_pause(text);
drop function if exists public.admin_pay_commercial_enable(text);
drop function if exists public.admin_pay_config_history(integer);
drop function if exists public.admin_pay_commercial_status();
drop function if exists public.pay_cfg_reason(text, boolean, text);
drop function if exists public.pay_cfg_mark(text, text);
drop function if exists public.pay_commercial_preflight();
drop function if exists public.pay_pf_item(text, boolean, boolean, text);
drop function if exists public.pay_reconcile_cron_set(boolean);
drop function if exists public.pay_reconcile_secret_present();
drop function if exists public.pay_reconcile_cron_state();
drop function if exists public.pay_config_audit();

drop trigger if exists pay_config_history_no_truncate on public.pay_config_history;
drop trigger if exists pay_config_history_no_change on public.pay_config_history;
drop table if exists public.pay_config_history;
drop function if exists public.pay_config_history_immutable();

commit;
