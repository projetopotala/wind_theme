-- PAY-12: reversao da migration 202612040001. NAO APLICADA.
-- Devolve pay_list_reconcilable ao texto da PAY-02 (202611250003), remove as funcoes e tabelas novas e restaura a
-- lista original de motivos de revisao. Nao apaga nem altera dados financeiros.
-- Recusa se houver revisao 'falha_conciliacao' aberta: resolver antes, para nao perder pendencia do Owner.
-- A linha 202612040001 do historico so sai com migration repair (autorizacao propria).

begin;

do $$
begin
  if exists (select 1 from public.pay_reconciliation_log
              where kind = 'falha_conciliacao' and resolved_at is null) then
    raise exception 'pay-12 rollback: existe revisao falha_conciliacao aberta; resolver antes de reverter';
  end if;
end;
$$;

create or replace function public.pay_list_reconcilable(p_now timestamptz default now(), p_min_age_minutes integer default 10)
returns table (payment_id uuid, provider_payment_id text, external_reference text, status text, amount_cents integer, pix_ready boolean, motivo text)
language sql stable security definer set search_path = '' as $$
  select x.payment_id, x.provider_payment_id, x.external_reference, x.status, x.amount_cents, x.pix_ready, x.motivo
  from (
    select p.id as payment_id, p.provider_payment_id, p.external_reference, p.status, p.amount_cents,
           (p.pix_copy_paste is not null) as pix_ready, p.created_at,
           case
             when p.provider_payment_id is null then 'sem_id'
             when p.pix_copy_paste is null and p.status in ('criando', 'aguardando_pagamento') then 'sem_qr'
             else 'conferir'
           end as motivo
    from public.appointment_payments p
    where (p.provider_payment_id is null and p.status = 'criando'
             and p.created_at < p_now - make_interval(mins => greatest(p_min_age_minutes, 1)))
       or (p.provider_payment_id is not null and p.pix_copy_paste is null and p.status in ('criando', 'aguardando_pagamento')
             and p.created_at < p_now - make_interval(mins => least(greatest(p_min_age_minutes, 1), 2)))
       or (p.provider_payment_id is not null and p.status in ('aguardando_pagamento', 'em_processamento', 'confirmado', 'vencido', 'em_contestacao')
             and coalesce(p.last_event_at, p.created_at) < p_now - make_interval(mins => greatest(p_min_age_minutes, 1)))
  ) x order by x.created_at limit 200
$$;

drop function if exists public.pay_reconcile_health(timestamptz);
drop function if exists public.pay_reconcile_note_attempt(uuid, boolean, text);
drop function if exists public.pay_reconcile_end(text);
drop function if exists public.pay_reconcile_begin(text, interval);
drop table if exists public.pay_reconcile_attempts;
drop table if exists public.pay_reconcile_lease;

-- Revisoes 'falha_conciliacao' JA RESOLVIDAS nao podem ser apagadas nem podem derrubar a constraint antiga:
-- voltam a 'revisao_financeira' (motivo valido na PAY-02) guardando o rotulo original no detalhe. Nada e perdido.
update public.pay_reconciliation_log
   set kind = 'revisao_financeira',
       detail = detail || jsonb_build_object('kind_original', 'falha_conciliacao')
 where kind = 'falha_conciliacao';

alter table public.pay_reconciliation_log drop constraint if exists pay_reconciliation_log_kind_check;
alter table public.pay_reconciliation_log add constraint pay_reconciliation_log_kind_check check (kind in (
  'sem_id_no_provedor', 'multiplas_no_provedor', 'orfa_no_provedor', 'divergencia_status', 'divergencia_financeira',
  'pago_sem_atendimento', 'revisao_financeira', 'hold_expirado_sem_id', 'falha_cancelamento_hold', 'liberacao_bloqueada'));

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.pay_list_reconcilable(timestamptz, integer) to service_role';
  end if;
end $$;

commit;
