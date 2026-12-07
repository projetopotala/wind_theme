-- HOM-PROD-07 | Elegibilidade de pagamento recebido: o prazo da reserva protege o horario, nao pune o cliente.
-- NAO APLICAR sem autorizacao expressa do Owner. PR Draft. Nao usar db push, migration repair ou --include-all.
--
-- Defeito corrigido (comprovado no banco oficial): pay_apply_webhook_event decidia "elegivel" com
--   pay.hold_expires_at >= now()
-- isto e, pelo HORARIO DE PROCESSAMENTO do evento no Supabase. Pagamento feito em dia, mas reconhecido pelo Asaas ou
-- entregue depois do prazo, virava 'pagamento_tardio' mesmo com o horario ainda reservado ao proprio cliente.
--
-- Regra nova (politica comercial a aprovar pelo Owner antes da publicacao):
--   O recebimento legitimo e elegivel quando o horario CONTINUA legitimamente reservado ao proprio pedido, mesmo que o
--   evento seja processado depois de hold_expires_at. O prazo deixa de ser o criterio; passa a ser apenas o momento em
--   que o horario pode ser liberado a outro cliente. Se o horario ja foi liberado (available), esta desvinculado ou
--   pertence a outro pedido, o desfecho continua 'pagamento_tardio' e a revisao financeira do Owner continua aberta:
--   NUNCA se reserva de novo um horario liberado e NUNCA se tira horario de outro cliente.
--
-- Condicoes de elegibilidade (pay_evaluate_eligibility), todas verificadas no banco:
--   - o evento foi aplicado como 'recebido' (valor, meio e referencia externa ja conferidos pelo proprio
--     pay_apply_webhook_event: divergencia vira 'divergente', nunca 'recebido');
--   - o pagamento nao esta em revisao (estorno, contestacao ou divergencia);
--   - a solicitacao segue recebida/em_contato/encerrada (nao cancelada);
--   - o horario esta 'held' ou 'booked' e held_by_request_id e ESTE pedido;
--   - oferta do pagamento, da solicitacao e do horario coincidem; profissional do horario = o do pedido, quando houver;
--   - o atendimento ainda pode ocorrer: o horario nao terminou e, se a reserva ainda NAO foi confirmada ('held'), tambem nao
--     comecou (inicio no futuro). Reserva confirmada ('booked') segue elegivel ate o FIM do horario (operacao em andamento);
--   - nenhum estorno, contestacao ou divergencia ja registrados (eventos do pagamento ou revisao financeira aberta), inclusive
--     em pagamento que a regra antiga ja tinha classificado 'pagamento_tardio'.
--
-- Quatro instantes DISTINTOS (nenhuma precisao que o provedor nao fornece e inventada):
--   1) pagamento efetivo pelo cliente: o Asaas informa apenas DATA (paymentDate/confirmedDate/creditDate), sem hora.
--      Nao e gravado como instante e nao decide elegibilidade.
--   2) evento do Asaas: p_event_created, com hora, em horario de Brasilia. Gravado em provider_event_at (auditoria).
--      Quando o recebimento vem da conciliacao, o evento e equivalente e p_event_created e nulo: provider_event_at fica nulo.
--   3) processamento no Supabase: now() no momento da decisao, gravado em eligibility_decided_at (received_at ja existe).
--   4) expiracao da reserva: hold_expires_at, imutavel.
-- Nenhum horario vindo do navegador ou do cliente e usado como prova financeira.
--
-- Auditoria: eligibility_basis ('no_prazo' | 'apos_prazo_reserva_mantida' | 'reavaliado_reserva_mantida'); e, quando honrado
-- depois do prazo, uma revisao informativa 'pago_apos_prazo_reserva_mantida' para o Owner.
--
-- Reavaliacao oficial e restrita de um pagamento ja classificado 'pagamento_tardio' (ex.: o do piloto, se o recebimento
-- for processado antes desta correcao): pay_reevaluate_eligibility (service_role) e admin_pay_reevaluate_eligibility
-- (Owner). Nao fabrica evento, nao toca em eventos anteriores, nao altera estado financeiro, nao contorna idempotencia,
-- exige justificativa, so promove pagamento 'recebido' + 'pagamento_tardio' cuja regra hoje se cumpre, e registra auditoria.
--
-- Reaplicacao: esta migration e idempotente (colunas 'if not exists', funcoes 'create or replace', constraints recriadas), de modo
-- que reaplicar depois do rollback (que mantem as 3 colunas de auditoria) ou aplicar duas vezes e seguro e nao toca em dados.
--
-- Reversao: supabase/rollbacks/202612070003_rollback_hom_prod07_elegibilidade_pagamento_recebido.sql
begin;

-- 1) Auditoria no proprio pagamento (colunas anulaveis; o guard de imutabilidade nao as cobre).
alter table public.appointment_payments
  add column if not exists eligibility_basis text,
  add column if not exists eligibility_decided_at timestamptz,
  add column if not exists provider_event_at timestamptz;
alter table public.appointment_payments drop constraint if exists appointment_payments_eligibility_basis_check;
alter table public.appointment_payments add constraint appointment_payments_eligibility_basis_check
  check (eligibility_basis is null or eligibility_basis in ('no_prazo', 'apos_prazo_reserva_mantida', 'reavaliado_reserva_mantida'));

-- 2) Dois novos tipos de registro (a lista anterior continua inteira).
alter table public.pay_reconciliation_log drop constraint if exists pay_reconciliation_log_kind_check;
alter table public.pay_reconciliation_log add constraint pay_reconciliation_log_kind_check check (kind in (
  'sem_id_no_provedor', 'multiplas_no_provedor', 'orfa_no_provedor', 'divergencia_status', 'divergencia_financeira',
  'pago_sem_atendimento', 'revisao_financeira', 'hold_expirado_sem_id', 'falha_cancelamento_hold', 'liberacao_bloqueada',
  'falha_conciliacao', 'pago_apos_prazo_reserva_mantida', 'reavaliacao_elegibilidade'));

-- 3) Hora do evento do Asaas (formato 'YYYY-MM-DD HH24:MI:SS', horario de Brasilia). Formato invalido => nulo.
create or replace function public.pay_parse_provider_time(p_text text) returns timestamptz
language plpgsql stable set search_path = '' as $$
begin
  if p_text is null or p_text !~ '^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$' then return null; end if;
  return (p_text::timestamp) at time zone 'America/Sao_Paulo';
exception when others then
  return null;
end;
$$;

-- 4) Avaliacao unica de elegibilidade. Somente leitura. Devolve a base (quando elegivel) ou o motivo (quando nao).
create or replace function public.pay_evaluate_eligibility(p_payment_id uuid, p_now timestamptz default now())
returns table (eligible boolean, basis text, reason text)
language plpgsql stable security definer set search_path = '' as $$
declare
  pay public.appointment_payments; r public.appointment_requests; s public.appointment_slots; v_reason text;
begin
  select * into pay from public.appointment_payments where id = p_payment_id;
  if not found then v_reason := 'pagamento_inexistente'; end if;
  if v_reason is null and pay.reservation_outcome = 'revisao' then v_reason := 'em_revisao_financeira'; end if;
  if v_reason is null and pay.status in ('estornado', 'em_contestacao', 'divergente', 'cancelado') then
    v_reason := 'estado_financeiro_impeditivo';
  end if;
  -- Estorno, contestacao ou divergencia JA registrados. Olha o historico de eventos (e nao so o desfecho) para proteger tambem
  -- o pagamento que a regra antiga classificou 'pagamento_tardio' e que depois recebeu PAYMENT_REFUND_IN_PROGRESS.
  if v_reason is null and exists (
    select 1 from public.appointment_payment_events e
     where e.payment_id = pay.id
       and e.event in ('PAYMENT_REFUND_IN_PROGRESS', 'PAYMENT_REFUNDED', 'PAYMENT_PARTIALLY_REFUNDED', 'PAYMENT_REFUND_DENIED',
                       'PAYMENT_CHARGEBACK_REQUESTED', 'PAYMENT_CHARGEBACK_DISPUTE', 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL',
                       'PAYMENT_RECEIVED_IN_CASH_UNDONE')) then
    v_reason := 'estorno_ou_contestacao_registrado';
  end if;
  if v_reason is null and exists (
    select 1 from public.pay_reconciliation_log l
     where l.payment_id = pay.id and l.resolved_at is null
       and l.kind in ('divergencia_financeira', 'divergencia_status', 'revisao_financeira')) then
    v_reason := 'revisao_financeira_aberta';
  end if;
  if v_reason is null then
    select * into r from public.appointment_requests where id = pay.request_id;
    if not found then v_reason := 'solicitacao_inexistente';
    elsif r.status not in ('recebida', 'em_contato', 'encerrada') then v_reason := 'solicitacao_encerrada_ou_cancelada';
    end if;
  end if;
  if v_reason is null then
    select * into s from public.appointment_slots where id = r.appointment_slot_id;
    if not found then v_reason := 'horario_inexistente';
    elsif s.held_by_request_id is null then v_reason := case when s.status = 'available' then 'horario_liberado' else 'horario_desvinculado' end;
    elsif s.held_by_request_id <> r.id then v_reason := 'horario_de_outro_pedido';
    elsif s.status not in ('held', 'booked') then v_reason := 'horario_indisponivel';
    end if;
  end if;
  if v_reason is null and (s.offering_id is distinct from pay.offering_id or r.offering_id is distinct from pay.offering_id) then
    v_reason := 'oferta_divergente';
  end if;
  if v_reason is null and r.professional_profile_id is not null and s.professional_profile_id is distinct from r.professional_profile_id then
    v_reason := 'profissional_divergente';
  end if;
  -- Atendimento encerrado: nunca. Reserva ainda NAO confirmada ('held') que ja comecou: nao habilita atendimento retroativo.
  -- Reserva confirmada ('booked') segue elegivel ate o fim do horario (operacao legitima em andamento).
  if v_reason is null and s.ends_at <= p_now then v_reason := 'horario_passado'; end if;
  if v_reason is null and s.status = 'held' and s.starts_at <= p_now then v_reason := 'horario_ja_iniciado'; end if;
  eligible := v_reason is null;
  reason := v_reason;
  basis := case when v_reason is not null then null
                when s.status = 'booked' or pay.hold_expires_at >= p_now then 'no_prazo'
                else 'apos_prazo_reserva_mantida' end;
  return next;
end;
$$;

-- 5) Webhook/conciliacao: mesma funcao (mesma assinatura e privilegios), trocando SOMENTE a decisao do desfecho 'recebido'
-- e acrescentando a auditoria. Todo o resto e identico ao texto da 202611250002.
create or replace function public.pay_apply_webhook_event(
  p_provider_event_id text, p_event text, p_event_created text, p_provider_payment_id text, p_external_reference text,
  p_value_cents integer, p_original_value_cents integer, p_provider_status text, p_billing_type text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  pay public.appointment_payments; proximo record; resultado text; novo_estado text; divergiu boolean; desfecho text;
  ev record; v_basis text;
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
      -- Serializa com cancelamento/liberacao do horario do mesmo pedido (ambos travam a solicitacao).
      perform 1 from public.appointment_requests where id = pay.request_id for update;
      select * into ev from public.pay_evaluate_eligibility(pay.id);
      desfecho := case
        when pay.reservation_outcome = 'revisao' then 'revisao' -- estorno ja em andamento: nao volta a ser elegivel
        when ev.eligible then 'elegivel'
        else 'pagamento_tardio' end;
      v_basis := case when desfecho = 'elegivel' then ev.basis else null end;
    elsif novo_estado in ('estornado', 'em_contestacao', 'divergente') and pay.reservation_outcome = 'elegivel' then
      desfecho := 'revisao';
    end if;
    update public.appointment_payments
       set status = novo_estado,
           provider_payment_id = coalesce(provider_payment_id, p_provider_payment_id),
           confirmed_at = case when novo_estado = 'confirmado' then coalesce(confirmed_at, now()) else confirmed_at end,
           received_at = case when novo_estado = 'recebido' then coalesce(received_at, now()) else received_at end,
           refunded_at = case when novo_estado = 'estornado' then coalesce(refunded_at, now()) else refunded_at end,
           eligibility_basis = case when novo_estado = 'recebido' then v_basis else eligibility_basis end,
           eligibility_decided_at = case when novo_estado = 'recebido' then now() else eligibility_decided_at end,
           provider_event_at = case when novo_estado = 'recebido' then coalesce(provider_event_at, public.pay_parse_provider_time(p_event_created)) else provider_event_at end,
           reservation_outcome = desfecho, last_event_at = now()
     where id = pay.id;
    -- Honrado depois do prazo porque o horario seguia reservado ao proprio pedido: o Owner enxerga e pode dar baixa.
    if v_basis = 'apos_prazo_reserva_mantida' then
      perform public.pay_log_review(pay.id, p_provider_payment_id, 'pago_apos_prazo_reserva_mantida', jsonb_build_object(
        'prazo_da_reserva', pay.hold_expires_at, 'processado_em', now(),
        'evento_asaas_em', public.pay_parse_provider_time(p_event_created), 'horario', 'mantido_ao_proprio_pedido'));
    end if;
  end if;

  -- R4: estorno em andamento NAO muda o estado financeiro (o historico fica), mas tira a elegibilidade para confirmar
  -- o atendimento: a cobranca vai para revisao manual. Nenhuma politica de reembolso e decidida aqui; REFUND_DENIED
  -- tambem nao devolve a elegibilidade sozinho (exige revisao do Owner).
  -- HOM-PROD-07: inclui 'pagamento_tardio'. Sem isso, um pagamento recebido e classificado tardio que recebe o estorno em
  -- andamento ficaria 'pagamento_tardio' e a reavaliacao poderia promove-lo a elegivel.
  if p_event = 'PAYMENT_REFUND_IN_PROGRESS' and resultado = 'sem_mudanca'
     and pay.reservation_outcome in ('elegivel', 'pendente', 'pagamento_tardio') then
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

-- 6) Reavaliacao oficial de um pagamento 'recebido' + 'pagamento_tardio'. Idempotente; nunca reserva horario de novo.
create or replace function public.pay_reevaluate_eligibility(p_payment_id uuid, p_actor uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare pay public.appointment_payments; ev record; v_note text := btrim(coalesce(p_note, ''));
begin
  if char_length(v_note) = 0 or char_length(v_note) > 200 then
    raise exception 'Informe a justificativa da reavaliacao (ate 200 caracteres).' using errcode = '22023';
  end if;
  select * into pay from public.appointment_payments where id = p_payment_id for update;
  if not found then return jsonb_build_object('resultado', 'inexistente'); end if;
  if pay.status <> 'recebido' then return jsonb_build_object('resultado', 'nao_aplicavel', 'motivo', 'pagamento_nao_recebido'); end if;
  if pay.reservation_outcome <> 'pagamento_tardio' then
    return jsonb_build_object('resultado', 'nao_aplicavel',
      'motivo', case when pay.reservation_outcome = 'elegivel' then 'ja_elegivel' else 'estado_' || pay.reservation_outcome end);
  end if;
  perform 1 from public.appointment_requests where id = pay.request_id for update;
  select * into ev from public.pay_evaluate_eligibility(pay.id);
  if not ev.eligible then return jsonb_build_object('resultado', 'mantido', 'motivo', ev.reason); end if;
  update public.appointment_payments
     set reservation_outcome = 'elegivel', eligibility_basis = 'reavaliado_reserva_mantida', eligibility_decided_at = now()
   where id = pay.id;
  insert into public.pay_reconciliation_log (payment_id, provider_payment_id, kind, detail, resolved_at, resolved_note)
  values (pay.id, pay.provider_payment_id, 'reavaliacao_elegibilidade',
    jsonb_build_object('de', 'pagamento_tardio', 'para', 'elegivel', 'base_na_reavaliacao', ev.basis, 'ator', p_actor, 'reavaliado_em', now()),
    now(), left('Reavaliado: ' || v_note, 300));
  update public.pay_reconciliation_log set resolved_at = now(), resolved_note = 'Resolvida pela reavaliacao de elegibilidade (horario mantido ao pedido).'
   where payment_id = pay.id and kind = 'pago_sem_atendimento' and resolved_at is null;
  return jsonb_build_object('resultado', 'reavaliado', 'base', ev.basis);
end;
$$;

create or replace function public.admin_pay_reevaluate_eligibility(p_payment_id uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner reavalia a elegibilidade de um pagamento.' using errcode = '42501';
  end if;
  return public.pay_reevaluate_eligibility(p_payment_id, auth.uid(), p_note);
end;
$$;

-- 7) Privilegios: funcoes financeiras so para service_role; a unica porta autenticada exige Owner dentro da funcao.
revoke all on function public.pay_parse_provider_time(text) from public, anon, authenticated;
revoke all on function public.pay_evaluate_eligibility(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.pay_reevaluate_eligibility(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.admin_pay_reevaluate_eligibility(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_pay_reevaluate_eligibility(uuid, text) to authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.pay_parse_provider_time(text) to service_role';
    execute 'grant execute on function public.pay_evaluate_eligibility(uuid, timestamptz) to service_role';
    execute 'grant execute on function public.pay_reevaluate_eligibility(uuid, uuid, text) to service_role';
    execute 'grant execute on function public.admin_pay_reevaluate_eligibility(uuid, text) to service_role';
  end if;
end $$;

commit;
