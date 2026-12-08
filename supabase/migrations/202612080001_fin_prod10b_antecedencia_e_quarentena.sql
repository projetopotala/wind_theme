-- ============================================================================
-- FIN-PROD-10B / PR-2 - antecedencia minima de pre-pagamento e quarentena financeira.
-- NAO aplicar em producao sem aprovacao do Owner. Nenhuma funcao daqui liga cobrancas, cron ou Pix.
--
-- Prazos (nao confundir):
--   * prazo comercial de pagamento  = hold_expires_at da cobranca (30 min, nunca depois do inicio do horario);
--   * prazo da reserva              = o mesmo hold, aplicado a sala/horario pelo servidor;
--   * cancelamento efetivo no provedor = so quando o reconciliador (cron) roda: carencia + intervalo do cron;
--   * recebimento tardio            = pagamento que chega depois do prazo, tratado pela elegibilidade (HOM-PROD-07).
-- O QR do Asaas e dinamico e vale ate dueDate (data): os 30 minutos existem so aqui no banco.
-- ============================================================================
begin;

-- 1) Relogio oficial do servidor (so leitura) para a contagem regressiva do navegador.
create or replace function public.pay_server_now() returns timestamptz
language sql volatile security definer set search_path = '' as $$ select clock_timestamp() $$;
revoke all on function public.pay_server_now() from public, anon;
grant execute on function public.pay_server_now() to authenticated, service_role;

-- 2) Constantes e regra unica da antecedencia (45 min = 30 min de pagamento + 15 min de folga entre pedido e Pix).
create or replace function public.appointment_prepayment_lead_minutes() returns integer
language sql immutable set search_path = '' as $$ select 45 $$;
create or replace function public.appointment_prepayment_hold_minutes() returns integer
language sql immutable set search_path = '' as $$ select 30 $$;

create or replace function public.appointment_prepayment_required(p_offering_id text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select pol.enabled and pol.require_prepayment
                     from public.pay_offering_policies pol where pol.offering_id = p_offering_id), false)
$$;

-- Atendimento sem pre-pagamento nunca e afetado: a regra so vale para oferta com politica ativa que exige pre-pagamento.
create or replace function public.appointment_slot_meets_prepayment_lead(p_offering_id text, p_starts_at timestamptz, p_now timestamptz default now())
returns boolean language sql stable security definer set search_path = '' as $$
  select not public.appointment_prepayment_required(p_offering_id)
      or p_starts_at >= p_now + make_interval(mins => public.appointment_prepayment_lead_minutes())
$$;

revoke all on function public.appointment_prepayment_lead_minutes() from public, anon, authenticated;
revoke all on function public.appointment_prepayment_hold_minutes() from public, anon, authenticated;
revoke all on function public.appointment_prepayment_required(text) from public, anon, authenticated;
revoke all on function public.appointment_slot_meets_prepayment_lead(text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.appointment_prepayment_lead_minutes() to service_role;
grant execute on function public.appointment_prepayment_hold_minutes() to service_role;
grant execute on function public.appointment_prepayment_required(text) to service_role;
grant execute on function public.appointment_slot_meets_prepayment_lead(text, timestamptz, timestamptz) to service_role;

-- 3) Quarentena financeira: protege um pagamento ja existente contra cancelamento/liberacao AUTOMATICOS.
--    Nao cancela, nao estorna, nao apaga e nao libera nada. Nao toca em webhook, recibo nem auditoria.
--    So o Owner abre, revisa e encerra; cada passo fica em trilha append-only. Nenhum identificador fixo no codigo.
create table public.appointment_payment_quarantines (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  payment_id uuid not null references public.appointment_payments(id),
  status text not null default 'ativa' check (status in ('ativa', 'encerrada')),
  reason text not null check (char_length(btrim(reason)) between 10 and 500),
  opened_by uuid not null,
  opened_at timestamptz not null default now(),
  closed_by uuid,
  closed_at timestamptz,
  closing_decision text check (closing_decision in ('manter_pagamento', 'retomar_conciliacao_normal')),
  closing_note text check (closing_note is null or char_length(btrim(closing_note)) between 10 and 500),
  constraint appointment_payment_quarantines_closing_ok check (
    (status = 'ativa' and closed_at is null and closed_by is null and closing_decision is null and closing_note is null)
    or (status = 'encerrada' and closed_at is not null and closed_by is not null and closing_decision is not null and closing_note is not null))
);
create unique index appointment_payment_quarantines_one_active
  on public.appointment_payment_quarantines (payment_id) where status = 'ativa';

create table public.appointment_payment_quarantine_events (
  id bigint generated always as identity primary key,
  quarantine_id uuid not null references public.appointment_payment_quarantines(id),
  event text not null check (event in ('aberta', 'revisada', 'encerrada')),
  actor_id uuid not null,
  note text,
  created_at timestamptz not null default now()
);

alter table public.appointment_payment_quarantines enable row level security;
alter table public.appointment_payment_quarantine_events enable row level security;
revoke all on public.appointment_payment_quarantines from public, anon, authenticated;
revoke all on public.appointment_payment_quarantine_events from public, anon, authenticated;
grant select on public.appointment_payment_quarantines to service_role;
grant select on public.appointment_payment_quarantine_events to service_role;

create or replace function public.pay_quarantine_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'appointment_payment_quarantine_events' then
    raise exception 'A trilha da quarentena financeira e somente de inclusao.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Uma quarentena financeira nunca e apagada; encerre-a com decisao registrada.' using errcode = '42501';
  end if;
  if old.status = 'encerrada' or new.payment_id <> old.payment_id or new.reason <> old.reason
     or new.opened_by <> old.opened_by or new.opened_at <> old.opened_at or new.seq <> old.seq then
    raise exception 'Alteracao nao permitida na quarentena financeira.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger appointment_payment_quarantines_guard before update or delete on public.appointment_payment_quarantines
  for each row execute function public.pay_quarantine_guard();
create trigger appointment_payment_quarantine_events_guard before update or delete on public.appointment_payment_quarantine_events
  for each row execute function public.pay_quarantine_guard();
revoke all on function public.pay_quarantine_guard() from public, anon, authenticated;

create or replace function public.pay_quarantine_active(p_payment_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.appointment_payment_quarantines q where q.payment_id = p_payment_id and q.status = 'ativa')
$$;
revoke all on function public.pay_quarantine_active(uuid) from public, anon, authenticated;
grant execute on function public.pay_quarantine_active(uuid) to service_role;

-- Semantica unica da quarentena (FIN-PROD-10C):
--   * 'ativa'                    -> o pagamento NAO entra em cancelamento nem liberacao automaticos;
--   * 'manter_pagamento'         -> decisao do Owner de preservar a cobranca: a protecao continua DEPOIS do encerramento,
--                                   ate que o Owner abra nova quarentena e decida 'retomar_conciliacao_normal';
--   * 'retomar_conciliacao_normal' -> o pagamento volta as regras normais do reconciliador.
-- Vale a quarentena MAIS RECENTE do pagamento.
create or replace function public.pay_auto_cancel_protected(p_payment_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select q.status = 'ativa' or q.closing_decision = 'manter_pagamento'
                     from public.appointment_payment_quarantines q
                    where q.payment_id = p_payment_id order by q.seq desc limit 1), false)
$$;
revoke all on function public.pay_auto_cancel_protected(uuid) from public, anon, authenticated;
grant execute on function public.pay_auto_cancel_protected(uuid) to service_role;

-- FIN-PROD-10D: MARCADOR PERSISTENTE de cancelamento externo (DELETE no provedor).
-- A trava FOR UPDATE termina antes da chamada ao Asaas; nenhuma transacao SQL cobre uma chamada HTTP. Por isso a coordenacao
-- entre "abrir quarentena" e "cancelar no provedor" e feita por um marcador gravado ANTES do DELETE e resolvido DEPOIS:
--   * em_andamento -> o reconciliador autorizado vai (ou foi) chamar o DELETE; vale ate expires_at (10 min, acima do tempo
--                     maximo de uma execucao da Edge Function; passado isso a execucao esta morta e o resultado e desconhecido);
--   * concluido    -> provedor mostrou a cobranca removida;
--   * recusado     -> DELETE recusado e a reconsulta mostrou que a cobranca segue viva (nada foi cancelado);
--   * inconclusivo -> nao se sabe se o provedor cancelou (timeout, resposta ruim, divergencia): a RESERVA e MANTIDA;
--   * substituido  -> marcador antigo (inconclusivo/expirado) trocado por um novo depois de a cobranca ter sido reconsultada.
-- Efeitos: (a) abrir quarentena e RECUSADO enquanto um cancelamento esta em andamento (nao ha como desfazer um DELETE ja
-- enviado; promete-se so a exclusao mutua da decisao, nao atomicidade distribuida); (b) quarentena aberta depois de um
-- cancelamento inconclusivo e aceita e registra o aviso; (c) a reserva nunca e liberada enquanto o resultado for desconhecido.
-- Webhook, recebimentos legitimos e auditoria nao consultam este marcador.
create table public.appointment_payment_external_cancels (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  attempt_id uuid not null unique,
  payment_id uuid not null references public.appointment_payments(id),
  status text not null default 'em_andamento' check (status in ('em_andamento', 'concluido', 'recusado', 'inconclusivo', 'substituido')),
  started_at timestamptz not null default now(),
  expires_at timestamptz not null,
  finished_at timestamptz,
  constraint appointment_payment_external_cancels_ok check (
    (status = 'em_andamento' and finished_at is null) or (status <> 'em_andamento' and finished_at is not null))
);
create unique index appointment_payment_external_cancels_one_open
  on public.appointment_payment_external_cancels (payment_id) where status = 'em_andamento';
create index appointment_payment_external_cancels_payment on public.appointment_payment_external_cancels (payment_id, seq desc);
alter table public.appointment_payment_external_cancels enable row level security;
revoke all on public.appointment_payment_external_cancels from public, anon, authenticated;
grant select on public.appointment_payment_external_cancels to service_role;

create or replace function public.pay_external_cancel_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A trilha de cancelamento externo e somente de inclusao.' using errcode = '42501';
  end if;
  if old.status in ('concluido', 'recusado', 'substituido') or new.payment_id <> old.payment_id or new.started_at <> old.started_at
     or new.expires_at <> old.expires_at or new.seq <> old.seq or new.attempt_id <> old.attempt_id
     or (old.status = 'inconclusivo' and new.status <> 'substituido') then
    raise exception 'Alteracao nao permitida na trilha de cancelamento externo.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger appointment_payment_external_cancels_guard before update or delete on public.appointment_payment_external_cancels
  for each row execute function public.pay_external_cancel_guard();
revoke all on function public.pay_external_cancel_guard() from public, anon, authenticated;

-- Estado do cancelamento externo MAIS RECENTE: 'nenhum' | 'em_andamento' (vigente) | 'inconclusivo' (inconclusivo ou
-- em andamento ja expirado: o resultado do DELETE e desconhecido).
create or replace function public.pay_external_cancel_state(p_payment_id uuid, p_now timestamptz default now()) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select case when c.status = 'em_andamento' and c.expires_at > p_now then 'em_andamento'
                               when c.status in ('em_andamento', 'inconclusivo') then 'inconclusivo'
                               else 'nenhum' end
                     from public.appointment_payment_external_cancels c
                    where c.payment_id = p_payment_id order by c.seq desc limit 1), 'nenhum')
$$;
revoke all on function public.pay_external_cancel_state(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.pay_external_cancel_state(uuid, timestamptz) to service_role;

-- Chamada pelo reconciliador IMEDIATAMENTE antes do DELETE no provedor. Trava a linha do pagamento (a abertura da quarentena
-- trava a mesma linha) e decide; se autorizar, GRAVA o marcador na mesma transacao. Sem 'liberado' nao ha DELETE.
-- FIN-PROD-11A: tres relogios separados. (1) p_corte e SO o corte de elegibilidade (o reconciliador passa agora - carencia de
-- 15 min); nunca vira data do marcador. (2) started_at/expires_at usam o relogio OFICIAL do banco (now()): o marcador sempre
-- nasce vigente por 10 min. (3) a finalizacao tambem usa o relogio do banco. p_attempt identifica a tentativa (uuid gerado
-- pela execucao, unico na tabela): reutilizar um id ja gravado NAO libera. Um marcador anterior inconclusivo/expirado e
-- substituido (o reconciliador acabou de reconsultar a cobranca viva no provedor e a execucao anterior ja nao existe).
-- 10 min NAO e prova de seguranca por si so: e o teto do tempo de uma execucao; sem 'liberado' nunca ha DELETE.
create or replace function public.pay_begin_external_cancel(p_payment_id uuid, p_attempt uuid, p_corte timestamptz default now()) returns text
language plpgsql security definer set search_path = '' as $$
declare pay public.appointment_payments; estado text; agora timestamptz := now();
begin
  if p_attempt is null then return 'tentativa_invalida'; end if;
  select * into pay from public.appointment_payments where id = p_payment_id for update;
  if not found then return 'inexistente'; end if;
  if public.pay_auto_cancel_protected(pay.id) then return 'em_quarentena_financeira'; end if;
  if pay.hold_expires_at >= coalesce(p_corte, agora) then return 'prazo_nao_venceu'; end if;
  if pay.status not in ('criando', 'aguardando_pagamento', 'vencido') then return 'estado_nao_cancelavel'; end if;
  if exists (select 1 from public.appointment_payment_external_cancels where attempt_id = p_attempt) then return 'tentativa_repetida'; end if;
  estado := public.pay_external_cancel_state(pay.id, agora);
  if estado = 'em_andamento' then return 'cancelamento_em_andamento'; end if;
  if estado = 'inconclusivo' then
    update public.appointment_payment_external_cancels
       set status = 'substituido', finished_at = agora
     where payment_id = pay.id and status in ('em_andamento', 'inconclusivo');
  end if;
  insert into public.appointment_payment_external_cancels (attempt_id, payment_id, started_at, expires_at)
  values (p_attempt, pay.id, agora, agora + interval '10 minutes');
  return 'liberado';
end;
$$;

-- Resolve EXATAMENTE o marcador desta tentativa depois da chamada externa. Devolve false quando essa tentativa nao esta mais
-- em andamento (ja substituida, resolvida ou inexistente): quem chama NAO trata false como sucesso. Nunca atinge o marcador
-- de outra tentativa, mesmo mais recente.
create or replace function public.pay_finish_external_cancel(p_payment_id uuid, p_attempt uuid, p_outcome text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare linhas integer;
begin
  if p_outcome is null or p_outcome not in ('concluido', 'recusado', 'inconclusivo') then
    raise exception 'Resultado de cancelamento externo invalido.' using errcode = '22023';
  end if;
  if p_attempt is null then return false; end if;
  perform 1 from public.appointment_payments where id = p_payment_id for update;
  update public.appointment_payment_external_cancels set status = p_outcome, finished_at = now()
   where payment_id = p_payment_id and attempt_id = p_attempt and status = 'em_andamento';
  get diagnostics linhas = row_count;
  return linhas > 0;
end;
$$;
revoke all on function public.pay_begin_external_cancel(uuid, uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.pay_finish_external_cancel(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.pay_begin_external_cancel(uuid, uuid, timestamptz) to service_role;
grant execute on function public.pay_finish_external_cancel(uuid, uuid, text) to service_role;

create or replace function public.admin_pay_quarantine_open(p_payment_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare pay public.appointment_payments; novo uuid; ator uuid := (select auth.uid()); cancelamento text;
begin
  if ator is null or not public.course_payment_is_owner() then
    raise exception 'Somente o Owner abre uma quarentena financeira.' using errcode = '42501';
  end if;
  if p_payment_id is null or p_reason is null or char_length(btrim(p_reason)) not between 10 and 500 then
    raise exception 'Informe o pagamento e o motivo (10 a 500 caracteres).' using errcode = '22023';
  end if;
  select * into pay from public.appointment_payments where id = p_payment_id for update;
  if not found then raise exception 'Cobranca nao encontrada.' using errcode = 'P0002'; end if;
  if pay.status = 'cancelado' then
    raise exception 'Cobranca ja cancelada: nao ha o que proteger.' using errcode = '22023';
  end if;
  if public.pay_quarantine_active(pay.id) then
    raise exception 'Esta cobranca ja esta em quarentena.' using errcode = '22023';
  end if;
  -- FIN-PROD-10D: nao se abre quarentena enquanto um cancelamento externo esta em andamento (um DELETE ja enviado nao se desfaz).
  cancelamento := public.pay_external_cancel_state(pay.id);
  if cancelamento = 'em_andamento' then
    raise exception 'Ha um cancelamento externo em andamento para esta cobranca. Aguarde a conclusao (ate 10 minutos) e tente de novo.' using errcode = 'P0001';
  end if;
  insert into public.appointment_payment_quarantines (payment_id, reason, opened_by)
  values (pay.id, btrim(p_reason), ator) returning id into novo;
  insert into public.appointment_payment_quarantine_events (quarantine_id, event, actor_id, note)
  values (novo, 'aberta', ator, btrim(p_reason)
    || case when cancelamento = 'inconclusivo' then ' [AVISO: cancelamento externo anterior inconclusivo; confirmar o estado real no provedor]' else '' end);
  return jsonb_build_object('quarantine_id', novo, 'payment_id', pay.id, 'payment_status', pay.status, 'active', true,
    'cancelamento_externo_inconclusivo', cancelamento = 'inconclusivo');
end;
$$;

create or replace function public.admin_pay_quarantine_review(p_quarantine_id uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare q public.appointment_payment_quarantines; ator uuid := (select auth.uid());
begin
  if ator is null or not public.course_payment_is_owner() then
    raise exception 'Somente o Owner revisa uma quarentena financeira.' using errcode = '42501';
  end if;
  if p_note is null or char_length(btrim(p_note)) not between 10 and 500 then
    raise exception 'Registre a revisao (10 a 500 caracteres).' using errcode = '22023';
  end if;
  select * into q from public.appointment_payment_quarantines where id = p_quarantine_id for update;
  if not found or q.status <> 'ativa' then raise exception 'Quarentena ativa nao encontrada.' using errcode = 'P0002'; end if;
  insert into public.appointment_payment_quarantine_events (quarantine_id, event, actor_id, note)
  values (q.id, 'revisada', ator, btrim(p_note));
  return jsonb_build_object('quarantine_id', q.id, 'active', true);
end;
$$;

-- Encerramento: o pagamento nao muda de estado aqui. 'manter_pagamento' PRESERVA a protecao contra cancelamento/liberacao
-- automaticos (ver pay_auto_cancel_protected); 'retomar_conciliacao_normal' devolve o pagamento as regras normais do
-- reconciliador (que, se o prazo ja venceu e nao houve recebimento, podera cancelar no provedor apos reconsulta e liberar a reserva).
create or replace function public.admin_pay_quarantine_close(p_quarantine_id uuid, p_decision text, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare q public.appointment_payment_quarantines; ator uuid := (select auth.uid());
begin
  if ator is null or not public.course_payment_is_owner() then
    raise exception 'Somente o Owner encerra uma quarentena financeira.' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('manter_pagamento', 'retomar_conciliacao_normal')
     or p_note is null or char_length(btrim(p_note)) not between 10 and 500 then
    raise exception 'Informe a decisao e a justificativa (10 a 500 caracteres).' using errcode = '22023';
  end if;
  select * into q from public.appointment_payment_quarantines where id = p_quarantine_id for update;
  if not found or q.status <> 'ativa' then raise exception 'Quarentena ativa nao encontrada.' using errcode = 'P0002'; end if;
  update public.appointment_payment_quarantines
     set status = 'encerrada', closed_by = ator, closed_at = now(), closing_decision = p_decision, closing_note = btrim(p_note)
   where id = q.id;
  insert into public.appointment_payment_quarantine_events (quarantine_id, event, actor_id, note)
  values (q.id, 'encerrada', ator, p_decision || ': ' || btrim(p_note));
  return jsonb_build_object('quarantine_id', q.id, 'active', false, 'decision', p_decision,
    'protegido_contra_cancelamento_automatico', p_decision = 'manter_pagamento');
end;
$$;

-- Consulta financeira (somente Owner). Sem identificador do provedor, sem Pix, sem CPF.
create or replace function public.admin_pay_quarantine_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner consulta as quarentenas financeiras.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'quarantine_id', q.id, 'status', q.status, 'reason', q.reason, 'opened_at', q.opened_at, 'closed_at', q.closed_at,
      'closing_decision', q.closing_decision, 'payment_id', p.id, 'payment_status', p.status,
      'request_id', p.request_id, 'amount_cents', p.amount_cents, 'hold_expires_at', p.hold_expires_at,
      'reservation_outcome', p.reservation_outcome, 'has_provider_charge', p.provider_payment_id is not null,
      'reviews', (select count(*) from public.appointment_payment_quarantine_events e where e.quarantine_id = q.id and e.event = 'revisada'))
      order by q.opened_at desc)
    from (select * from public.appointment_payment_quarantines order by opened_at desc limit 50) q
    join public.appointment_payments p on p.id = q.payment_id), '[]'::jsonb);
end;
$$;

-- 4) Simulacao (somente leitura) do que o reconciliador trataria. NAO consulta o Asaas, NAO cancela, NAO libera, NAO grava:
--    o estado financeiro real so existe no provedor. Ter provider_payment_id NAO e prova de que a cobranca sera cancelada:
--    o reconciliador reconsulta o Asaas antes e so cancela PENDING/OVERDUE; recebido, em analise, estorno ou divergencia nunca cancelam.
create or replace function public.admin_pay_reconcile_dry_run(p_now timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner consulta a simulacao do reconciliador.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'agora', p_now,
    'somente_leitura', true,
    'charges_enabled', public.pay_charges_enabled(),
    'auto_confirmacao_ligada', public.pay_auto_confirm_enabled(),
    -- candidatos internos: vencidos segundo o banco e NAO protegidos. Nada aqui afirma cancelamento.
    'candidatos_internos', coalesce((select jsonb_agg(jsonb_build_object(
        'payment_id', x.payment_id, 'request_id', x.request_id, 'status_interno', x.status,
        'tem_cobranca_no_provedor', x.provider_payment_id is not null,
        'estado_real_no_asaas', 'nao_consultado',
        'cancelamento_no_provedor', case
            when x.status = 'cancelado' then 'nao_aplicavel_ja_cancelada_internamente'
            when x.provider_payment_id is null then 'nao_aplicavel_sem_cobranca_no_provedor_vira_revisao'
            else 'somente_se_asaas_responder_pendente_ou_vencida' end,
        'reserva_liberavel', exists (select 1 from public.appointment_requests r
            join public.appointment_slots s on s.id = r.appointment_slot_id
           where r.id = x.request_id and r.status in ('recebida', 'em_contato') and r.reservation_schedule_id is null
             and s.status = 'held' and s.held_by_request_id = r.id)))
      from public.pay_list_expired_unpaid(p_now) x), '[]'::jsonb),
    'protegidos_quarentena_ativa', coalesce((select jsonb_agg(p.id) from public.appointment_payments p
        where p.hold_expires_at < p_now and exists (select 1 from public.appointment_payment_quarantines q
          where q.payment_id = p.id and q.status = 'ativa')), '[]'::jsonb),
    'protegidos_pagamento_mantido', coalesce((select jsonb_agg(p.id) from public.appointment_payments p
        where p.hold_expires_at < p_now and public.pay_auto_cancel_protected(p.id)
          and not exists (select 1 from public.appointment_payment_quarantines q where q.payment_id = p.id and q.status = 'ativa')), '[]'::jsonb),
    -- pedidos com reserva e sem NENHUMA cobranca (seguem pela varredura propria, sem Asaas)
    'solicitacoes_sem_cobranca', coalesce((select jsonb_agg(r.id) from public.appointment_requests r
        join public.appointment_slots s on s.id = r.appointment_slot_id and s.held_by_request_id = r.id and s.status = 'held'
       where r.status in ('recebida', 'em_contato') and r.reservation_schedule_id is null
         and public.appointment_prepayment_required(r.offering_id)
         and not exists (select 1 from public.appointment_payments p where p.request_id = r.id)), '[]'::jsonb),
    -- recebimentos em recuperacao: dinheiro ja registrado; nunca cancelados, so seguem para a confirmacao/revisao
    'recebimentos_em_recuperacao', coalesce((select jsonb_agg(jsonb_build_object('payment_id', p.id, 'status', p.status, 'reserva', p.reservation_outcome))
        from public.appointment_payments p
       where p.status in ('recebido', 'em_processamento', 'em_contestacao', 'divergente')
         and exists (select 1 from public.appointment_requests r where r.id = p.request_id and r.reservation_schedule_id is null
                       and r.status in ('recebida', 'em_contato'))), '[]'::jsonb),
    -- FIN-PROD-10D: cobrancas com cancelamento externo em andamento ou de resultado desconhecido (reserva mantida)
    'cancelamentos_externos_pendentes', coalesce((select jsonb_agg(jsonb_build_object('payment_id', p.id, 'estado', public.pay_external_cancel_state(p.id)))
        from public.appointment_payments p
       where public.pay_external_cancel_state(p.id) <> 'nenhum'), '[]'::jsonb),
    'matriculas_pendentes', (select count(*) from public.course_pix_payments c
        where c.status = 'recebido' and c.enrollment_outcome = 'matricula_pendente'));
end;
$$;
revoke all on function public.admin_pay_quarantine_open(uuid, text) from public, anon;
revoke all on function public.admin_pay_quarantine_review(uuid, text) from public, anon;
revoke all on function public.admin_pay_quarantine_close(uuid, text, text) from public, anon;
revoke all on function public.admin_pay_quarantine_list() from public, anon;
revoke all on function public.admin_pay_reconcile_dry_run(timestamptz) from public, anon;
grant execute on function public.admin_pay_quarantine_open(uuid, text) to authenticated;
grant execute on function public.admin_pay_quarantine_review(uuid, text) to authenticated;
grant execute on function public.admin_pay_quarantine_close(uuid, text, text) to authenticated;
grant execute on function public.admin_pay_quarantine_list() to authenticated;
grant execute on function public.admin_pay_reconcile_dry_run(timestamptz) to authenticated;

-- 5) Funcoes vigentes com a antecedencia e a quarentena (mesmos corpos, acrescidos de uma condicao cada).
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
    and public.appointment_slot_meets_prepayment_lead(s.offering_id, s.starts_at)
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
  -- FIN-PROD-10B: horario de oferta com pre-pagamento exige antecedencia minima (45 min = 30 de pagamento + 15 de folga).
  if not public.appointment_slot_meets_prepayment_lead(slot.offering_id, slot.starts_at) then
    raise exception 'Este horario exige pagamento antecipado e esta muito proximo para ser reservado.' using errcode = 'PT409';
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

create or replace function public.pay_prepare_appointment_payment(p_user_id uuid, p_request_id uuid, p_idempotency_key uuid, p_hold_minutes integer default 30)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.appointment_requests; slot public.appointment_slots; preco public.appointment_service_prices;
  pay public.appointment_payments; hold timestamptz; novo uuid := gen_random_uuid(); minutos_hold integer := p_hold_minutes;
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
  -- FIN-PROD-10D: oferta com pre-pagamento. (1) O prazo comercial e FIXADO PELO SERVIDOR (30 min); o valor enviado pela Edge
  -- Function (PAYMENT_HOLD_MINUTES, configuravel de 5 a 1440) nao pode encurta-lo nem alonga-lo. (2) So nasce cobranca NOVA se
  -- o horario estiver a pelo menos 45 min (30 de pagamento + 15 de folga operacional): o hold termina sempre >= 15 min antes
  -- do horario, tambem na criacao de cobranca nova. Recuperacao idempotente (acima) nao passa por aqui.
  if public.appointment_prepayment_required(r.offering_id) then
    minutos_hold := public.appointment_prepayment_hold_minutes();
    if slot.starts_at < now() + make_interval(mins => public.appointment_prepayment_lead_minutes()) then
      raise exception 'Faltam menos de 45 minutos para o horario: escolha outro horario disponivel.' using errcode = 'PT410';
    end if;
  end if;
  select * into preco from public.appointment_service_prices where offering_id = r.offering_id and active;
  if not found then
    raise exception 'Este atendimento ainda nao tem valor definido para pagamento online.' using errcode = 'PT422';
  end if;
  hold := least(now() + make_interval(mins => minutos_hold), slot.starts_at);
  insert into public.appointment_payments (id, request_id, client_id, offering_id, idempotency_key, external_reference,
    amount_cents, currency, due_date, hold_expires_at)
  values (novo, r.id, p_user_id, r.offering_id, p_idempotency_key, 'appointment:' || novo::text,
    preco.amount_cents, preco.currency, (hold at time zone 'America/Sao_Paulo')::date, hold)
  returning * into pay;
  return public.pay_payment_json(pay, false);
end;
$$;

-- FIN-PROD-10D: os 30 minutos comerciais contam a partir do QR disponivel, nao do inicio da preparacao. Quando o Pix e gravado pela
-- primeira vez (cobranca de oferta com pre-pagamento), o prazo e REANCORADO para agora + 30 min, so para frente e nunca alem de
-- (horario - 15 min de folga). Como a cobranca nova exige 45 min de antecedencia, a folga de 15 min nunca e consumida.
-- Mesmo corpo da versao anterior (PAY-01), acrescido do reancoramento; assinatura e privilegios inalterados.
create or replace function public.pay_register_provider_charge(p_payment_id uuid, p_provider_payment_id text, p_pix_payload text, p_pix_expires_at timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare pay public.appointment_payments; anterior text; inicio timestamptz; limite timestamptz;
begin
  if p_payment_id is null or p_provider_payment_id is null or char_length(p_provider_payment_id) not between 1 and 120 then
    raise exception 'Registro de cobranca invalido.' using errcode = '22023';
  end if;
  select * into pay from public.appointment_payments where id = p_payment_id for update;
  if not found then raise exception 'Cobranca nao encontrada.' using errcode = 'P0002'; end if;
  if pay.provider_payment_id is not null and pay.provider_payment_id <> p_provider_payment_id then
    raise exception 'A cobranca ja esta vinculada a outro identificador do provedor.' using errcode = '23503';
  end if;
  anterior := pay.pix_copy_paste;
  update public.appointment_payments
     set provider_payment_id = p_provider_payment_id,
         pix_copy_paste = coalesce(p_pix_payload, pix_copy_paste), pix_expires_at = coalesce(p_pix_expires_at, pix_expires_at),
         status = case when status = 'criando' then 'aguardando_pagamento' else status end
   where id = p_payment_id returning * into pay;
  -- FIN-PROD-11A: so a PRIMEIRA gravacao do QR reancora (anterior is null). Recarga, recuperacao ou regravacao do mesmo Pix nunca
  -- mexe no prazo. Tambem nunca ressuscita um prazo ja vencido (hold_expires_at > now()) e o credito de latencia e limitado a
  -- 5 minutos sobre o prazo original: se o QR demorar mais, a pessoa recebe MENOS de 30 min (a Edge devolve o prazo real).
  if p_pix_payload is not null and anterior is null and pay.status = 'aguardando_pagamento' and pay.hold_expires_at > now()
     and public.appointment_prepayment_required(pay.offering_id) then
    select s.starts_at into inicio from public.appointment_requests r
      join public.appointment_slots s on s.id = r.appointment_slot_id where r.id = pay.request_id;
    if inicio is not null then
      limite := least(now() + make_interval(mins => public.appointment_prepayment_hold_minutes()),
                      pay.hold_expires_at + interval '5 minutes',
                      inicio - make_interval(mins => public.appointment_prepayment_lead_minutes() - public.appointment_prepayment_hold_minutes()));
      if limite > pay.hold_expires_at then
        update public.appointment_payments set hold_expires_at = limite where id = pay.id returning * into pay;
      end if;
    end if;
  end if;
  return public.pay_payment_json(pay, false);
end;
$$;
revoke all on function public.pay_register_provider_charge(uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.pay_register_provider_charge(uuid, text, text, timestamptz) to service_role;

create or replace function public.pay_list_expired_unpaid(p_now timestamptz default now())
returns table (payment_id uuid, request_id uuid, status text, provider_payment_id text, amount_cents integer, external_reference text)
language sql stable security definer set search_path = '' as $$
  select p.id, p.request_id, p.status, p.provider_payment_id, p.amount_cents, p.external_reference
  from public.appointment_payments p
  where p.hold_expires_at < p_now
    and not public.pay_auto_cancel_protected(p.id)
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
  if public.pay_auto_cancel_protected(pay.id) then return 'em_quarentena_financeira'; end if;
  if pay.status <> 'cancelado' then return 'cobranca_nao_cancelada'; end if;
  if pay.hold_expires_at >= p_now then return 'prazo_nao_venceu'; end if;
  -- FIN-PROD-10D: cancelamento externo em andamento ou com resultado desconhecido: a reserva so cai com o provedor confirmando.
  -- (Aqui o pagamento ja esta 'cancelado' internamente, ou seja, o provedor confirmou a remocao; o marcador so impede liberar
  -- enquanto um DELETE vigente nao foi resolvido.)
  if public.pay_external_cancel_state(pay.id) = 'em_andamento' then return 'cancelamento_em_andamento'; end if;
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

-- Privilegios identicos aos anteriores (as funcoes acima sao recriadas com os mesmos nomes e assinaturas).
revoke all on function public.pay_prepare_appointment_payment(uuid, uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.pay_list_expired_unpaid(timestamptz) from public, anon, authenticated;
revoke all on function public.pay_release_expired_hold(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.pay_prepare_appointment_payment(uuid, uuid, uuid, integer) to service_role;
grant execute on function public.pay_list_expired_unpaid(timestamptz) to service_role;
grant execute on function public.pay_release_expired_hold(uuid, timestamptz) to service_role;
revoke all on function public.list_available_appointment_slots(text) from public, anon;
grant execute on function public.list_available_appointment_slots(text) to authenticated;
revoke all on function public.submit_appointment_slot_request(uuid, uuid) from public, anon;
grant execute on function public.submit_appointment_slot_request(uuid, uuid) to authenticated;

commit;