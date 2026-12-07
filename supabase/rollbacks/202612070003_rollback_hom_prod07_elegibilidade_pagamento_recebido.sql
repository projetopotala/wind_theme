-- HOM-PROD-07: reversao da migration 202612070003. NAO APLICADA.
-- Devolve pay_apply_webhook_event ao texto da PAY-01 (202611250002), remove as funcoes novas e restaura a lista anterior
-- de tipos de revisao. As colunas eligibility_basis, eligibility_decided_at e provider_event_at PERMANECEM (anulaveis e
-- inofensivas) para preservar a auditoria; nenhum dado financeiro e apagado ou alterado.
-- Recusa se houver registro dos tipos novos, para nao perder pendencia ou auditoria do Owner: tratar antes.
-- Pagamentos ja marcados 'elegivel' pela regra nova continuam 'elegivel' (o dinheiro e o horario seguem validos).
-- A linha 202612070003 do historico so sai com migration repair (autorizacao propria).

begin;

do $$
begin
  if exists (select 1 from public.pay_reconciliation_log where kind in ('pago_apos_prazo_reserva_mantida', 'reavaliacao_elegibilidade')) then
    raise exception 'Ha registros de auditoria da HOM-PROD-07; trate-os antes de reverter.' using errcode = '55000';
  end if;
end $$;

create or replace function public.pay_apply_webhook_event(
  p_provider_event_id text, p_event text, p_event_created text, p_provider_payment_id text, p_external_reference text,
  p_value_cents integer, p_original_value_cents integer, p_provider_status text, p_billing_type text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  pay public.appointment_payments; r public.appointment_requests; slot public.appointment_slots;
  proximo record; resultado text; novo_estado text; divergiu boolean; desfecho text;
begin
  if p_provider_event_id is null or char_length(p_provider_event_id) not between 1 and 120
     or p_event is null or p_event !~ '^[A-Z_]{3,80}$' or p_provider_payment_id is null then
    raise exception 'Evento invalido.' using errcode = '22023';
  end if;
  -- Serializa entregas simultaneas do mesmo evento (o Asaas entrega "at least once").
  perform pg_advisory_xact_lock(hashtextextended('pay-event:' || p_provider_event_id, 0));
  if exists (select 1 from public.appointment_payment_events where provider_event_id = p_provider_event_id) then
    return jsonb_build_object('resultado', 'duplicado');
  end if;

  select * into pay from public.appointment_payments where provider_payment_id = p_provider_payment_id for update;
  if not found and p_external_reference is not null then
    select * into pay from public.appointment_payments
     where external_reference = p_external_reference and (provider_payment_id is null or provider_payment_id = p_provider_payment_id)
     for update;
  end if;
  if not found then
    insert into public.appointment_payment_events (provider_event_id, provider_payment_id, event, event_created, provider_status, value_cents, outcome)
    values (p_provider_event_id, p_provider_payment_id, p_event, p_event_created, p_provider_status, p_value_cents, 'sem_correspondencia');
    return jsonb_build_object('resultado', 'sem_correspondencia');
  end if;

  select * into proximo from public.pay_next_state(pay.status, p_event);
  resultado := proximo.outcome; novo_estado := proximo.next_state;
  -- Valor, moeda e meio conferidos contra o que o SERVIDOR gravou. A diferenca por juros/multa e aceita apenas se o
  -- valor original da cobranca continuar igual ao esperado.
  divergiu := (p_value_cents is distinct from pay.amount_cents and p_original_value_cents is distinct from pay.amount_cents)
              or (p_billing_type is not null and p_billing_type <> pay.billing_type)
              or (p_external_reference is not null and p_external_reference <> pay.external_reference);
  if divergiu and pay.status <> 'divergente' and proximo.known then
    resultado := 'divergencia'; novo_estado := 'divergente';
  end if;

  if resultado in ('aplicado', 'divergencia') or pay.provider_payment_id is null then
    desfecho := pay.reservation_outcome;
    if novo_estado = 'recebido' then
      select * into r from public.appointment_requests where id = pay.request_id;
      select * into slot from public.appointment_slots where id = r.appointment_slot_id;
      desfecho := case
        when pay.reservation_outcome = 'revisao' then 'revisao' -- estorno ja em andamento: nao volta a ser elegivel
        when found and r.status in ('recebida', 'em_contato', 'encerrada') and slot.held_by_request_id = r.id
             and slot.status in ('held', 'booked') and (slot.status = 'booked' or pay.hold_expires_at >= now())
          then 'elegivel' else 'pagamento_tardio' end;
    elsif novo_estado in ('estornado', 'em_contestacao', 'divergente') and pay.reservation_outcome = 'elegivel' then
      desfecho := 'revisao';
    end if;
    update public.appointment_payments
       set status = novo_estado,
           provider_payment_id = coalesce(provider_payment_id, p_provider_payment_id),
           confirmed_at = case when novo_estado = 'confirmado' then coalesce(confirmed_at, now()) else confirmed_at end,
           received_at = case when novo_estado = 'recebido' then coalesce(received_at, now()) else received_at end,
           refunded_at = case when novo_estado = 'estornado' then coalesce(refunded_at, now()) else refunded_at end,
           reservation_outcome = desfecho, last_event_at = now()
     where id = pay.id;
  end if;

  -- R4: estorno em andamento NAO muda o estado financeiro (o historico fica), mas tira a elegibilidade para confirmar
  -- o atendimento: a cobranca vai para revisao manual. Nenhuma politica de reembolso e decidida aqui; REFUND_DENIED
  -- tambem nao devolve a elegibilidade sozinho (exige revisao do Owner).
  if p_event = 'PAYMENT_REFUND_IN_PROGRESS' and resultado = 'sem_mudanca'
     and pay.reservation_outcome in ('elegivel', 'pendente') then
    update public.appointment_payments set reservation_outcome = 'revisao', last_event_at = now() where id = pay.id;
    resultado := 'aplicado';
  end if;

  insert into public.appointment_payment_events (provider_event_id, payment_id, provider_payment_id, event, event_created,
    provider_status, value_cents, outcome, from_status, to_status)
  values (p_provider_event_id, pay.id, p_provider_payment_id, p_event, p_event_created, p_provider_status, p_value_cents,
    resultado, pay.status, novo_estado);
  return jsonb_build_object('resultado', resultado);
end;
$$;

drop function public.admin_pay_reevaluate_eligibility(uuid, text);
drop function public.pay_reevaluate_eligibility(uuid, uuid, text);
drop function public.pay_evaluate_eligibility(uuid, timestamptz);
drop function public.pay_parse_provider_time(text);

alter table public.pay_reconciliation_log drop constraint if exists pay_reconciliation_log_kind_check;
alter table public.pay_reconciliation_log add constraint pay_reconciliation_log_kind_check check (kind in (
  'sem_id_no_provedor', 'multiplas_no_provedor', 'orfa_no_provedor', 'divergencia_status', 'divergencia_financeira',
  'pago_sem_atendimento', 'revisao_financeira', 'hold_expirado_sem_id', 'falha_cancelamento_hold', 'liberacao_bloqueada',
  'falha_conciliacao'));

commit;
