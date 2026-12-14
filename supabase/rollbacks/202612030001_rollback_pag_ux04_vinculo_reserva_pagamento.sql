-- PAG-UX-04: reversao da migration 202612030001. NAO APLICADA.
-- Devolve pay_charge_allowed ao texto da PAY-11 (202611270002) e remove as tres funcoes novas.
-- Nao apaga nem altera dados. A linha 202612030001 do historico so sai com migration repair (autorizacao propria).
begin;

create or replace function public.pay_charge_allowed(p_user_id uuid, p_request_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.pay_charges_enabled() and (
    public.pay_pilot_authorized(p_user_id, p_request_id)
    or public.pay_normal_offering_authorized(p_user_id, p_request_id)
  )
$$;

drop function if exists public.pay_release_unpaid_prepayment_holds(timestamptz, interval, integer);
drop function if exists public.my_appointment_request_context();
drop function if exists public.pay_request_payment_state(uuid);
drop function if exists public.pay_request_payment_ref(uuid);
drop function if exists public.pay_request_binding(uuid);

commit;
