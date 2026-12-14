-- PAG-SEC-01: reversao da migration 202612020001 (pre-pagamento em confirmacao, cancelamento e sala). NAO APLICADA.
-- Remove os gatilhos e as funcoes novas e devolve appointment_room_context ao texto exato de Producao
-- (copiado por leitura em 2026-12-02, md5 a6bed969dc3dbe4aa12628645e220306). Nao apaga nem altera dados.
-- Depois de aplicar, a linha 202612020001 do historico de migrations so sai com migration repair (exige autorizacao propria).
begin;

drop trigger if exists appointment_requests_pay_guard_confirm on public.appointment_requests;
drop trigger if exists appointment_requests_pay_guard_cancel on public.appointment_requests;
drop function if exists public.pay_guard_request_confirmation();
drop function if exists public.pay_guard_request_cancellation();
CREATE OR REPLACE FUNCTION public.appointment_room_context(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := (select auth.uid());
  r public.appointment_requests%rowtype;
  v_inicio timestamptz;
  v_fim timestamptz;
  who text;
  state text;
  opens timestamptz;
  closes timestamptz;
  closed timestamptz;
begin
  if actor is null or p_request_id is null then
    return jsonb_build_object('state', 'denied');
  end if;
  select * into r from public.appointment_requests where id = p_request_id;
  if not found then
    return jsonb_build_object('state', 'denied');
  end if;
  if r.requester_user_id is not distinct from actor then
    who := 'client';
  elsif r.professional_profile_id is not null
    and (select public.is_appointment_professional(r.professional_profile_id)) then
    who := 'professional';
  else
    return jsonb_build_object('state', 'denied');
  end if;
  if r.status = 'cancelada' then
    return jsonb_build_object('state', 'cancelled', 'role', who);
  end if;
  if r.status <> 'encerrada' or r.reservation_schedule_id is null or r.modality <> 'online' then
    return jsonb_build_object('state', 'not_confirmed', 'role', who);
  end if;
  select t.starts_at, t.ends_at into v_inicio, v_fim from public.appointment_request_booked_window(r.id) t;
  if v_inicio is null or v_fim is null then
    return jsonb_build_object('state', 'not_confirmed', 'role', who);
  end if;
  opens := v_inicio - interval '15 minutes';
  closes := v_fim + interval '30 minutes';
  select closed_at into closed from public.appointment_room_sessions where request_id = r.id;
  state := case
    when closed is not null then 'closed'
    when clock_timestamp() < opens then 'too_early'
    when clock_timestamp() > closes then 'expired'
    else 'open'
  end;
  return jsonb_build_object('state', state, 'role', who,
    'starts_at', v_inicio, 'ends_at', v_fim,
    'opens_at', opens, 'closes_at', closes,
    'service', r.service, 'requester_name', r.requester_name);
end;
$function$;

revoke all on function public.appointment_room_context(uuid) from public, anon;
grant execute on function public.appointment_room_context(uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.appointment_rooms_pending_revocation(p_limit integer DEFAULT 50)
 RETURNS TABLE(session_id uuid, request_id uuid, room_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select s.id, s.request_id, s.provider_room_name
  from public.appointment_room_sessions s
  join public.appointment_requests r on r.id = s.request_id
  left join lateral public.appointment_request_booked_window(r.id) sl on true
  where s.provider = 'livekit' and s.revoked_at is null
    and (s.closed_at is not null
      or r.status = 'cancelada'
      or sl.ends_at is null
      or sl.ends_at + interval '30 minutes' < clock_timestamp())
  order by s.created_at
  limit greatest(1, least(coalesce(p_limit, 50), 200));
$function$;

revoke all on function public.appointment_rooms_pending_revocation(integer) from public, anon, authenticated;
drop function if exists public.pay_room_payment_blocked(uuid);

drop function if exists public.pay_prepayment_gate(uuid, uuid, text, timestamptz);
drop function if exists public.pay_prepayment_in_force_at(text, timestamptz);

commit;