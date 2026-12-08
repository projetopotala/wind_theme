-- ROLLBACK de 202612080001_fin_prod10b_antecedencia_e_quarentena.sql (FIN-PROD-10B / PR-2).
-- NAO DESTRUTIVO: este rollback se RECUSA a rodar quando existe qualquer quarentena financeira ou evento da trilha
-- (ativa ou encerrada). Nesse caso nada e alterado: a protecao e o historico financeiro permanecem. Ele so remove as
-- estruturas quando as duas tabelas estao vazias (ou ainda nao existem) e restaura as cinco funcoes aos corpos anteriores.
begin;

-- FIN-PROD-10D: PROTECAO TRANSACIONAL. As tres tabelas de trilha sao TRAVADAS (ACCESS EXCLUSIVE) antes da contagem e a trava
-- dura ate o commit: nenhuma insercao concorrente consegue entrar entre a contagem e a remocao. Uma sessao que tente inserir
-- depois do commit encontra a tabela removida e falha, sem perder trilha anterior (a contagem ja garantiu que nao havia nenhuma).
-- lock_timeout evita ficar esperando indefinidamente por uma transacao longa: o rollback aborta sem alterar nada.
set local lock_timeout = '10s';

do $guard$
declare n_quar bigint := 0; n_evt bigint := 0; n_cancel bigint := 0;
begin
  if to_regclass('public.appointment_payment_quarantines') is not null then
    execute 'lock table public.appointment_payment_quarantines in access exclusive mode';
  end if;
  if to_regclass('public.appointment_payment_quarantine_events') is not null then
    execute 'lock table public.appointment_payment_quarantine_events in access exclusive mode';
  end if;
  if to_regclass('public.appointment_payment_external_cancels') is not null then
    execute 'lock table public.appointment_payment_external_cancels in access exclusive mode';
  end if;
  if to_regclass('public.appointment_payment_quarantines') is not null then
    execute 'select count(*) from public.appointment_payment_quarantines' into n_quar;
  end if;
  if to_regclass('public.appointment_payment_quarantine_events') is not null then
    execute 'select count(*) from public.appointment_payment_quarantine_events' into n_evt;
  end if;
  if to_regclass('public.appointment_payment_external_cancels') is not null then
    execute 'select count(*) from public.appointment_payment_external_cancels' into n_cancel;
  end if;
  if n_quar > 0 or n_evt > 0 or n_cancel > 0 then
    raise exception 'Rollback recusado: ha % quarentena(s) financeira(s), % evento(s) de auditoria e % registro(s) de cancelamento externo. Dados e trilha foram preservados; nada foi alterado. Use contencao ou correcao progressiva.', n_quar, n_evt, n_cancel
      using errcode = 'P0001';
  end if;
end
$guard$;

-- Restaura pay_register_provider_charge ao corpo do PAY-01 (sem o reancoramento do prazo pelo QR).
create or replace function public.pay_register_provider_charge(p_payment_id uuid, p_provider_payment_id text, p_pix_payload text, p_pix_expires_at timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare pay public.appointment_payments;
begin
  if p_payment_id is null or p_provider_payment_id is null or char_length(p_provider_payment_id) not between 1 and 120 then
    raise exception 'Registro de cobranca invalido.' using errcode = '22023';
  end if;
  select * into pay from public.appointment_payments where id = p_payment_id for update;
  if not found then raise exception 'Cobranca nao encontrada.' using errcode = 'P0002'; end if;
  if pay.provider_payment_id is not null and pay.provider_payment_id <> p_provider_payment_id then
    raise exception 'A cobranca ja esta vinculada a outro identificador do provedor.' using errcode = '23503';
  end if;
  -- Se o webhook PAYMENT_CREATED chegou antes, o estado ja avancou: nao o fazemos retroceder.
  -- Chamada em duas etapas (B1): 1) so o id externo (payload nulo), logo apos criar a cobranca; 2) o Pix, quando o QR
  -- estiver disponivel (ou numa recuperacao posterior). Um payload nulo nunca apaga um Pix ja gravado.
  update public.appointment_payments
     set provider_payment_id = p_provider_payment_id,
         pix_copy_paste = coalesce(p_pix_payload, pix_copy_paste), pix_expires_at = coalesce(p_pix_expires_at, pix_expires_at),
         status = case when status = 'criando' then 'aguardando_pagamento' else status end
   where id = p_payment_id returning * into pay;
  return public.pay_payment_json(pay, false);
end;
$$;

create or replace function public.pay_list_expired_unpaid(p_now timestamptz default now())
returns table (payment_id uuid, request_id uuid, status text, provider_payment_id text, amount_cents integer, external_reference text)
language sql stable security definer set search_path = '' as $$
  select p.id, p.request_id, p.status, p.provider_payment_id, p.amount_cents, p.external_reference
  from public.appointment_payments p
  where p.hold_expires_at < p_now
    and (p.status in ('criando', 'aguardando_pagamento', 'vencido')
         or (p.status = 'cancelado' and exists (
               select 1 from public.appointment_requests r join public.appointment_slots s on s.id = r.appointment_slot_id
                where r.id = p.request_id and r.status in ('recebida', 'em_contato')
                  and s.status = 'held' and s.held_by_request_id = r.id)))
  order by p.hold_expires_at limit 100
$$;

create or replace function public.pay_release_expired_hold(p_payment_id uuid, p_now timestamptz default now()) returns text
language plpgsql security definer set search_path = '' as $$
declare pay public.appointment_payments; r public.appointment_requests;
begin
  select * into pay from public.appointment_payments where id = p_payment_id for update;
  if not found then return 'inexistente'; end if;
  if pay.status <> 'cancelado' then return 'cobranca_nao_cancelada'; end if;
  if pay.hold_expires_at >= p_now then return 'prazo_nao_venceu'; end if;
  select * into r from public.appointment_requests where id = pay.request_id for update;
  if not found then return 'sem_solicitacao'; end if;
  if r.status not in ('recebida', 'em_contato') or r.reservation_schedule_id is not null then return 'solicitacao_ja_tratada'; end if;
  if exists (select 1 from public.appointment_payments o where o.request_id = r.id and o.id <> pay.id
             and o.status in ('criando', 'aguardando_pagamento', 'em_processamento', 'confirmado', 'recebido', 'vencido', 'em_contestacao', 'divergente')) then
    return 'outra_cobranca_aberta';
  end if;
  update public.appointment_requests set status = 'cancelada', cancelled_at = now(), cancelled_by = null where id = r.id;
  update public.appointment_slots set status = 'available', held_by_request_id = null, updated_at = now()
   where id = r.appointment_slot_id and status = 'held' and held_by_request_id = r.id;
  insert into public.appointment_request_events (request_id, actor_id, event_type, from_status, to_status)
  values (r.id, null, 'cancelled', r.status, 'cancelada');
  return 'liberada';
end;
$$;

create or replace function public.pay_prepare_appointment_payment(p_user_id uuid, p_request_id uuid, p_idempotency_key uuid, p_hold_minutes integer default 30)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.appointment_requests; slot public.appointment_slots; preco public.appointment_service_prices;
  pay public.appointment_payments; hold timestamptz; novo uuid := gen_random_uuid();
begin
  if p_user_id is null or p_request_id is null or p_idempotency_key is null
     or p_hold_minutes is null or p_hold_minutes not between 5 and 1440 then
    raise exception 'Pedido de pagamento invalido.' using errcode = '22023';
  end if;
  select * into pay from public.appointment_payments where idempotency_key = p_idempotency_key;
  if found then
    if pay.client_id <> p_user_id or pay.request_id <> p_request_id then
      raise exception 'Acesso negado.' using errcode = '42501';
    end if;
    return public.pay_payment_json(pay, true);
  end if;
  select * into r from public.appointment_requests where id = p_request_id for update;
  if not found or r.requester_user_id is distinct from p_user_id then
    raise exception 'Solicitacao nao encontrada.' using errcode = 'P0002';
  end if;
  if r.status not in ('recebida', 'em_contato') or r.reservation_schedule_id is not null or r.appointment_slot_id is null then
    raise exception 'A solicitacao nao esta em um estado que permita pagamento.' using errcode = '22023';
  end if;
  select * into slot from public.appointment_slots where id = r.appointment_slot_id for update;
  if not found or slot.status <> 'held' or slot.held_by_request_id is distinct from r.id or slot.starts_at <= now() then
    raise exception 'O horario nao esta mais reservado para esta solicitacao.' using errcode = '22023';
  end if;
  select * into pay from public.appointment_payments
   where request_id = r.id and status in ('criando', 'aguardando_pagamento', 'em_processamento', 'confirmado', 'recebido', 'vencido', 'em_contestacao', 'divergente');
  if found then return public.pay_payment_json(pay, true); end if;
  if not public.pay_charge_allowed(p_user_id, p_request_id) then
    raise exception 'Cobrancas ainda nao autorizadas.' using errcode = 'PT503';
  end if;
  select * into preco from public.appointment_service_prices where offering_id = r.offering_id and active;
  if not found then
    raise exception 'Este atendimento ainda nao tem valor definido para pagamento online.' using errcode = 'PT422';
  end if;
  hold := least(now() + make_interval(mins => p_hold_minutes), slot.starts_at);
  insert into public.appointment_payments (id, request_id, client_id, offering_id, idempotency_key, external_reference,
    amount_cents, currency, due_date, hold_expires_at)
  values (novo, r.id, p_user_id, r.offering_id, p_idempotency_key, 'appointment:' || novo::text,
    preco.amount_cents, preco.currency, (hold at time zone 'America/Sao_Paulo')::date, hold)
  returning * into pay;
  return public.pay_payment_json(pay, false);
end;
$$;

CREATE OR REPLACE FUNCTION public.list_available_appointment_slots(p_offering_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case when (select auth.uid()) is null then '[]'::jsonb else coalesce(jsonb_agg(
    jsonb_build_object('id', s.id, 'offering_id', s.offering_id,
      'professional_profile_id', s.professional_profile_id,
      'starts_at', s.starts_at, 'ends_at', s.ends_at)
    order by s.starts_at
  ), '[]'::jsonb) end
  from public.appointment_slots s
  join public.op_records o on o.collection = 'activity_offerings' and o.id = s.offering_id
  join public.op_records p on p.collection = 'profiles' and p.id = s.professional_profile_id
  where s.status = 'available' and s.starts_at > now()
    and (p_offering_id is null or s.offering_id = p_offering_id)
    and coalesce((o.document ->> 'active')::boolean, true)
    and coalesce((p.document ->> 'active')::boolean, true)
    and coalesce((p.document ->> 'published')::boolean, false)
    and coalesce(p.document -> 'roles', '[]'::jsonb) ? 'professional'
    and public.appointment_professional_authorized(s.offering_id, s.professional_profile_id, true)
    and not exists (
      select 1 from public.appointment_profile_accounts a
      where a.user_id = (select auth.uid()) and a.active and a.profile_id = s.professional_profile_id
    );
$function$;

CREATE OR REPLACE FUNCTION public.submit_appointment_slot_request(p_idempotency_key uuid, p_slot_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := (select auth.uid());
  slot public.appointment_slots%rowtype;
  prior public.appointment_requests%rowtype;
  offering public.op_records%rowtype;
  receipt jsonb;
  request_id uuid;
  period text;
begin
  if actor is null then raise exception 'Entre no Meu Potala para solicitar atendimento.' using errcode = '42501'; end if;
  if p_idempotency_key is null or p_slot_id is null then raise exception 'Escolha um horário válido.' using errcode = '22023'; end if;

  select * into prior from public.appointment_requests where idempotency_key = p_idempotency_key;
  if found then
    if prior.requester_user_id is distinct from actor or prior.appointment_slot_id is distinct from p_slot_id then
      raise exception 'Chave reutilizada com outro horário.' using errcode = 'PT409';
    end if;
    return jsonb_build_object('id', prior.id, 'status', prior.status, 'replayed', true);
  end if;

  select * into slot from public.appointment_slots where id = p_slot_id for update;
  if not found or slot.status <> 'available' or slot.starts_at <= now() then
    -- HOM-E2E-01: sob concorrencia real a leitura idempotente acima pode ter ocorrido ANTES de a outra
    -- sessao confirmar; esta sessao entao esperou no lock do horario e encontrou 'held'. Com o horario
    -- travado, releia a chave: se o pedido desta mesma chave, deste mesmo cliente e deste mesmo horario
    -- ja existe, ele e devolvido como repeticao, em vez de recusar uma reserva que deu certo.
    select * into prior from public.appointment_requests where idempotency_key = p_idempotency_key;
    if found and prior.requester_user_id = actor and prior.appointment_slot_id = p_slot_id then
      return jsonb_build_object('id', prior.id, 'status', prior.status, 'replayed', true);
    end if;
    raise exception 'Horário não está mais disponível.' using errcode = 'PT409';
  end if;
  if exists (select 1 from public.appointment_profile_accounts a
      where a.user_id = actor and a.active and a.profile_id = slot.professional_profile_id) then
    raise exception 'Este horário é seu como profissional; ele fica disponível para os clientes.' using errcode = '42501';
  end if;
  select * into offering from public.op_records
    where collection = 'activity_offerings' and id = slot.offering_id
      and coalesce((document ->> 'active')::boolean, true);
  if not found or not public.appointment_professional_authorized(slot.offering_id, slot.professional_profile_id, true) then
    raise exception 'Serviço indisponível para este profissional.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.op_records p where p.collection = 'profiles'
      and p.id = slot.professional_profile_id
      and coalesce((p.document ->> 'active')::boolean, true)
      and coalesce((p.document ->> 'published')::boolean, false)
      and coalesce(p.document -> 'roles', '[]'::jsonb) ? 'professional') then
    raise exception 'Profissional indisponível.' using errcode = '22023';
  end if;

  period := case when extract(hour from slot.starts_at at time zone 'America/Sao_Paulo') < 12 then 'manha'
                 when extract(hour from slot.starts_at at time zone 'America/Sao_Paulo') < 18 then 'tarde' else 'noite' end;
  receipt := public.submit_authenticated_appointment_request(p_idempotency_key, slot.offering_id,
    coalesce(offering.document ->> 'mode', 'presencial'),
    (slot.starts_at at time zone 'America/Sao_Paulo')::date, period);
  request_id := (receipt ->> 'id')::uuid;
  update public.appointment_requests set appointment_slot_id = slot.id where id = request_id;
  update public.appointment_slots set status = 'held', held_by_request_id = request_id, updated_at = now() where id = slot.id;
  insert into public.appointment_request_events(request_id, actor_id, event_type, to_status)
    values(request_id, actor, 'requested', 'recebida');
  return jsonb_build_object('id', request_id, 'status', 'recebida', 'replayed', false);
exception when unique_violation then
  raise exception 'Horário não está mais disponível.' using errcode = 'PT409';
end;
$function$;

drop function if exists public.admin_pay_reconcile_dry_run(timestamptz);
drop function if exists public.admin_pay_quarantine_list();
drop function if exists public.admin_pay_quarantine_close(uuid, text, text);
drop function if exists public.admin_pay_quarantine_review(uuid, text);
drop function if exists public.admin_pay_quarantine_open(uuid, text);
drop function if exists public.pay_finish_external_cancel(uuid, uuid, text);
drop function if exists public.pay_begin_external_cancel(uuid, uuid, timestamptz);
drop function if exists public.pay_external_cancel_state(uuid, timestamptz);
drop table if exists public.appointment_payment_external_cancels;
drop function if exists public.pay_external_cancel_guard();
drop function if exists public.pay_guard_external_cancel(uuid, timestamptz);
drop function if exists public.pay_auto_cancel_protected(uuid);
drop function if exists public.pay_quarantine_active(uuid);
drop table if exists public.appointment_payment_quarantine_events;
drop table if exists public.appointment_payment_quarantines;
drop function if exists public.pay_quarantine_guard();
drop function if exists public.appointment_slot_meets_prepayment_lead(text, timestamptz, timestamptz);
drop function if exists public.appointment_prepayment_required(text);
drop function if exists public.appointment_prepayment_hold_minutes();
drop function if exists public.appointment_prepayment_lead_minutes();
drop function if exists public.pay_server_now();

commit;