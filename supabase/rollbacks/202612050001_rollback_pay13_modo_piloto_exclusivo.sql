-- PAY-13: reversao da migration 202612050001. NAO APLICADA.
-- Devolve pay_charge_allowed e admin_pay_overview aos textos da PAG-UX-04 e da PAY-06 e remove as funcoes novas.
-- Nao apaga nem altera dados financeiros.
--
-- ATENCAO: reverter REABRE o caminho normal por oferta mesmo com piloto vigente. Enquanto houver politica
-- habilitada com preco ativo, qualquer cliente dessa oferta com horario futuro reservado volta a poder criar
-- cobranca assim que charges_enabled estiver ligada. Por isso a reversao recusa com as cobrancas ligadas:
-- desligue a trava global antes. A linha 202612050001 do historico so sai com migration repair (autorizacao propria).

begin;

do $$
begin
  if public.pay_charges_enabled() then
    raise exception 'pay-13 rollback: desligue charges_enabled antes de reverter (a reversao reabre o caminho normal)';
  end if;
end;
$$;

create or replace function public.pay_charge_allowed(p_user_id uuid, p_request_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.pay_charges_enabled()
     and public.pay_request_binding(p_request_id) in ('ok', 'sem_preco', 'oferta_inativa')
     and (public.pay_pilot_authorized(p_user_id, p_request_id)
          or public.pay_normal_offering_authorized(p_user_id, p_request_id))
$$;

create or replace function public.admin_pay_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner acompanha os pagamentos.' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'charges_enabled', public.pay_charges_enabled(),
    'total', (select count(*) from public.appointment_payments),
    'por_situacao', coalesce((select jsonb_object_agg(s.status, s.n) from (
        select status, count(*) as n from public.appointment_payments group by status) s), '{}'::jsonb),
    'revisoes_abertas', (select count(*) from public.pay_reconciliation_log where resolved_at is null),
    'ultimo_evento_em', (select max(received_at) from public.appointment_payment_events)
  ) into r;
  return r;
end;
$$;

drop trigger if exists pay_pilot_one_active on public.pay_pilot_authorizations;
drop function if exists public.pay_pilot_one_active();
drop function if exists public.admin_pay_set_pilot_only(boolean);
drop function if exists public.pay_pilot_charge_available(uuid, uuid);
drop function if exists public.pay_pilot_running();
drop function if exists public.pay_pilot_only();
alter table public.pay_runtime_settings drop column if exists pilot_only;

commit;

