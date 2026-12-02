-- PAG-SEC-01: pre-pagamento no servidor (confirmacao, cancelamento e acesso as salas). PREPARADA, NAO APLICADA.
--
-- Problema confirmado (somente leitura em producao e testes isolados):
--   * confirm_appointment_request_reservation(_core) nunca consulta pagamento: o Owner/admin confirma a consulta mesmo
--     quando a oferta exige pre-pagamento (pay_offering_policies.enabled e require_prepayment) e nao ha cobranca recebida.
--   * appointment_room_context (usada por issue_appointment_room_access, mensagens e encerramento da sala) so olha status,
--     reserva, modalidade e horario: uma consulta sem pagamento abre a sala igual a uma paga.
--   * cancel_my_appointment_request e o UPDATE direto para 'cancelada' liberam o horario sem olhar cobranca ativa.
--
-- O que esta migration faz (aditivo; nenhuma tabela, politica RLS, preco ou dado existente e alterado):
--   1) pay_prepayment_in_force_at(oferta, instante): a politica de pre-pagamento estava em vigor naquele instante? Deriva da
--      trilha audit_events gravada por admin_set_pay_offering_policy (acao pay_offering.enabled/disabled). Sem prova: false.
--   2) pay_prepayment_gate(pedido, solicitante, oferta, confirmado_em): decisao unica, no servidor, em texto:
--        not_required | legacy | paid  -> liberado;  no_payment | charges_disabled | pending | expired | dispute | refunded | cancelled | review -> bloqueado.
--      Somente cobranca 'recebido' com reservation_outcome='elegivel', do mesmo pedido, da mesma oferta e do solicitante,
--      conta como paga (mesma regra de pay_payment_allows_confirmation / PAY-01).
--      LEGADO: consulta ja confirmada (reservation_confirmed_at) antes de a politica da oferta estar em vigor, comprovado pela
--      trilha de auditoria, segue liberada e nunca gera cobranca retroativa. Sem prova de data, nao ha legado (falha fechada).
--   3) Gatilho appointment_requests_pay_guard_confirm: nenhuma insercao/atualizacao grava reservation_schedule_id
--      (confirmacao) sem o gate liberar. Vale para RPC, UPDATE direto de admin e qualquer funcao interna.
--   4) Gatilho appointment_requests_pay_guard_cancel: nenhuma transicao para 'cancelada' com cobranca ativa (status fora
--      de cancelado/estornado). Mesmo criterio de pay_guard_cancelled_appointment (PAY-11). O cancelamento automatico de
--      pay_release_expired_hold continua valido: so ocorre com a cobranca ja 'cancelado'.
--   5) appointment_room_context passa a devolver state='payment_required' (mais o motivo) quando a consulta confirmada nao
--      tem o pagamento exigido. Como issue_appointment_room_access, list/post de mensagens e o encerramento exigem
--      state='open', todas as portas da sala ficam fechadas por esta unica mudanca.
--
-- Nao faz: nao cria cobranca, nao altera preco/politica, nao estorna, nao ativa Asaas, nao toca cadastro profissional.
-- Funcoes novas: SECURITY DEFINER, search_path vazio, sem EXECUTE para public/anon/authenticated.
-- Dependencias: PAY-01 (appointment_payments), PAY-11 (pay_offering_policies + audit_events), sala 202611160005.
-- Aplicar somente com autorizacao expressa do Owner, em uma transacao (nao usar db push nem migration repair).
-- Reversao: supabase/rollbacks/202612020001_rollback_pag_sec01_prepagamento_salas.sql

begin;

do $$
begin
  if to_regclass('public.appointment_requests') is null or to_regclass('public.appointment_payments') is null
     or to_regclass('public.pay_offering_policies') is null or to_regclass('public.op_records') is null
     or to_regprocedure('public.appointment_request_booked_window(uuid)') is null then
    raise exception 'pag-sec-01: pre-requisitos ausentes (PAY-01, PAY-11 e sala sem horario)';
  end if;
end;
$$;

-- 1) A politica de pre-pagamento estava em vigor em p_at? (trilha auditavel; ultimo evento ate p_at decide)
create function public.pay_prepayment_in_force_at(p_offering_id text, p_at timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select coalesce((a.document -> 'changes' -> 0 -> 'after' ->> 'enabled')::boolean, false)
       and coalesce((a.document -> 'changes' -> 0 -> 'after' ->> 'require_prepayment')::boolean, true)
    from public.op_records a
    where a.collection = 'audit_events'
      and a.document ->> 'action' in ('pay_offering.enabled', 'pay_offering.disabled')
      and a.document -> 'changes' -> 0 ->> 'table' = 'pay_offering_policies'
      and a.document -> 'changes' -> 0 ->> 'id' = p_offering_id
      and (a.document ->> 'at')::timestamptz <= p_at
    order by (a.document ->> 'at')::timestamptz desc, a.updated_at desc
    limit 1), false)
$$;

-- 2) Decisao unica do pre-pagamento. p_confirmed_at nulo = a reserva ainda esta sendo confirmada agora (nunca e legado).
create function public.pay_prepayment_gate(p_request_id uuid, p_requester uuid, p_offering_id text, p_confirmed_at timestamptz)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  pol public.pay_offering_policies;
  v_status text;
begin
  if p_offering_id is null then return 'not_required'; end if;
  select * into pol from public.pay_offering_policies where offering_id = p_offering_id;
  if not found or not pol.enabled or not pol.require_prepayment then return 'not_required'; end if;
  -- Legado exige PROVA: a trilha tem eventos desta oferta e, na data da confirmacao, a politica ainda nao estava em vigor.
  if p_confirmed_at is not null
     and exists (select 1 from public.op_records a
                  where a.collection = 'audit_events' and a.document ->> 'action' in ('pay_offering.enabled', 'pay_offering.disabled')
                    and a.document -> 'changes' -> 0 ->> 'table' = 'pay_offering_policies'
                    and a.document -> 'changes' -> 0 ->> 'id' = p_offering_id)
     and not public.pay_prepayment_in_force_at(p_offering_id, p_confirmed_at) then
    return 'legacy';
  end if;
  if exists (select 1 from public.appointment_payments p
              where p.request_id = p_request_id and p.offering_id = p_offering_id and p.client_id = p_requester
                and public.pay_state_clears_reservation(p.status) and p.reservation_outcome = 'elegivel') then
    return 'paid';
  end if;
  select p.status into v_status from public.appointment_payments p
   where p.request_id = p_request_id and p.offering_id = p_offering_id and p.client_id = p_requester
   order by case p.status
              when 'recebido' then 1 when 'divergente' then 1
              when 'criando' then 2 when 'aguardando_pagamento' then 2 when 'em_processamento' then 2 when 'confirmado' then 2
              when 'vencido' then 3 when 'em_contestacao' then 4 when 'estornado' then 5 when 'cancelado' then 6 else 7 end,
            p.created_at desc
   limit 1;
  -- Cobrancas globais desligadas e nenhuma cobranca viva: nao ha como gerar o pagamento exigido. Segue BLOQUEADO (nunca
  -- vira 'paid' por ausencia de cobranca), mas com motivo proprio para a interface nao mostrar um erro generico.
  if (v_status is null or v_status in ('vencido', 'cancelado')) and not public.pay_charges_enabled() then
    return 'charges_disabled';
  end if;
  if v_status is null then return 'no_payment'; end if;
  return case v_status
    when 'recebido' then 'review'
    when 'divergente' then 'review'
    when 'criando' then 'pending'
    when 'aguardando_pagamento' then 'pending'
    when 'em_processamento' then 'pending'
    when 'confirmado' then 'pending'
    when 'vencido' then 'expired'
    when 'em_contestacao' then 'dispute'
    when 'estornado' then 'refunded'
    when 'cancelado' then 'cancelled'
    else 'no_payment' end;
end;
$$;

-- 3) Confirmacao: nenhuma reserva nasce sem o gate liberar (qualquer caminho de escrita).
create function public.pay_guard_request_confirmation() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_gate text;
begin
  if new.reservation_schedule_id is null then return new; end if;
  if tg_op = 'UPDATE' and old.reservation_schedule_id is not null then return new; end if;
  v_gate := public.pay_prepayment_gate(new.id, new.requester_user_id, new.offering_id, null);
  if v_gate not in ('not_required', 'paid') then
    raise exception 'Este atendimento exige pagamento recebido antes da confirmacao (%).', v_gate
      using errcode = 'PT402', hint = v_gate;
  end if;
  return new;
end;
$$;
create trigger appointment_requests_pay_guard_confirm before insert or update of reservation_schedule_id, status
  on public.appointment_requests for each row execute function public.pay_guard_request_confirmation();

-- 4) Cancelamento: nunca libera o horario deixando cobranca ativa sem tratamento.
create function public.pay_guard_request_cancellation() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_status text;
begin
  if new.status is distinct from 'cancelada' or old.status = 'cancelada' then return new; end if;
  select p.status into v_status from public.appointment_payments p
   where p.request_id = new.id and p.status not in ('cancelado', 'estornado') limit 1;
  if found then
    raise exception 'Este atendimento tem cobranca ativa (%). Resolva o pagamento antes de cancelar.', v_status
      using errcode = 'PT409', hint = v_status;
  end if;
  return new;
end;
$$;
create trigger appointment_requests_pay_guard_cancel before update of status
  on public.appointment_requests for each row execute function public.pay_guard_request_cancellation();

-- 5) Sala: mesma funcao de producao (202611160005), com a unica adicao do gate antes dos estados de horario.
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
  v_gate text;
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
  v_gate := public.pay_prepayment_gate(r.id, r.requester_user_id, r.offering_id, r.reservation_confirmed_at);
  if v_gate not in ('not_required', 'legacy', 'paid') then
    return jsonb_build_object('state', 'payment_required', 'role', who, 'reason', v_gate);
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

-- 6) Revogacao de acesso a salas quando o estado financeiro muda.
-- LiveKit Cloud: remover o participante com revokeTokenTs (agora + 5 s) rejeita no provedor os tokens emitidos antes desse
-- instante (a revogacao vale por cerca de 10 min; o token dura 90 s). Um token emitido depois do corte e aceito. A revogacao
-- real e remover participantes, apagar a sala e confirmar que ela sumiu (livekit-revoke.ts), que o varredor
-- sweep-appointment-rooms (a cada minuto) faz para as sessoes devolvidas por
-- appointment_rooms_pending_revocation. Antes, o varredor ignorava o pagamento: uma sala aberta continuava aberta depois de
-- estorno/cancelamento da cobranca. Agora a sessao tambem e devolvida quando o gate de pre-pagamento
-- nao libera. Consultas pagas, sem politica e legadas (comprovadas pela trilha) nao entram.
create function public.pay_room_payment_blocked(p_request_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select public.pay_prepayment_gate(r.id, r.requester_user_id, r.offering_id, r.reservation_confirmed_at)
                          not in ('not_required', 'legacy', 'paid')
                   from public.appointment_requests r where r.id = p_request_id), false)
$$;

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
      or sl.ends_at + interval '30 minutes' < clock_timestamp()
      or public.pay_room_payment_blocked(r.id))
  order by s.created_at
  limit greatest(1, least(coalesce(p_limit, 50), 200));
$function$;

-- mark_appointment_room_revoked NAO e alterada de proposito: um bloqueio financeiro nunca grava revoked_at. A sessao continua
-- na fila e o varredor a revoga de novo a cada passada (idempotente) ate o pagamento ser regularizado ou a janela terminar
-- (quando a regra de tempo ja existente marca a sessao). Isso cobre a unica brecha do provedor: um token emitido antes da
-- mudanca financeira (TTL 90 s) pode recriar a sala depois de apagada; a passada seguinte a apaga outra vez. Sem estado novo:
-- se o pagamento for regularizado, a sala abre normalmente e a sessao nunca foi marcada como encerrada.
-- Privilegios: nada novo para anon/authenticated. A funcao de sala mantem os grants de producao
-- (revoke public/anon; execute authenticated), reafirmados abaixo.
revoke all on function public.pay_prepayment_in_force_at(text, timestamptz) from public, anon, authenticated;
revoke all on function public.pay_prepayment_gate(uuid, uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.pay_guard_request_confirmation() from public, anon, authenticated;
revoke all on function public.pay_guard_request_cancellation() from public, anon, authenticated;
revoke all on function public.pay_room_payment_blocked(uuid) from public, anon, authenticated;
revoke all on function public.appointment_rooms_pending_revocation(integer) from public, anon, authenticated;
revoke all on function public.appointment_room_context(uuid) from public, anon;
grant execute on function public.appointment_room_context(uuid) to authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.pay_prepayment_gate(uuid, uuid, text, timestamptz) to service_role';
    execute 'grant execute on function public.pay_prepayment_in_force_at(text, timestamptz) to service_role';
  end if;
end;
$$;

commit;
