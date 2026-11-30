-- Reverte ATEND-01. Nao altera dados: apenas remove as guardas e suas funcoes auxiliares.
drop trigger if exists appointment_payment_offering_active_guard on public.appointment_payments;
drop function if exists public.appointment_payment_offering_active_guard();
drop trigger if exists appointment_definition_guard on public.op_records;
drop function if exists public.appointment_definition_guard();
drop trigger if exists appointment_offering_active_guard on public.op_records;
drop function if exists public.appointment_offering_active_guard();
drop function if exists public.appointment_require_owner();
drop function if exists public.appointment_offering_kind(text);
