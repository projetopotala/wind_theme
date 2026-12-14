-- PAG-UX-04: vinculo entre reserva de horario, solicitacao e pre-pagamento.
--
-- Diagnostico (main c2edc84): o cliente ja escolhe um horario publicado (submit_appointment_slot_request), o horario
-- vira 'held' preso ao pedido e o valor sai de appointment_service_prices. Faltava:
--   1) a cobranca futura nao conferia, de uma vez so, se oferta do pedido = oferta do horario, se o profissional do
--      horario ainda esta autorizado e se a oferta continua ativa (pay_normal_offering_authorized so olhava preco,
--      politica, pedido e horario "held");
--   2) list_my_appointment_requests nao devolve offering_id; a tela adivinhava o valor pelo catalogo (PAG-UX-03);
--   3) um horario preso por pedido que exige pre-pagamento e nunca recebe cobranca ficava preso para sempre.
--
-- Mudancas ADITIVAS, sem tabela nova, sem coluna nova, sem dado alterado, sem cobranca criada:
--   * pay_request_binding(request) -> 'ok' ou o motivo (uma unica regra, em SQL);
--   * pay_charge_allowed passa a exigir binding 'ok' alem do que ja exigia (mesma assinatura e mesmos privilegios);
--   * my_appointment_request_context() -> leitura do PROPRIO cliente: oferta, profissional, horario, valor oficial
--     e a etapa em linguagem de estado (nenhum id interno de pagamento, nenhuma tabela);
--   * pay_request_payment_state -> estado financeiro pelas mesmas primitivas da PAY-01 / gate da PAG-SEC-01;
--   * pay_release_unpaid_prepayment_holds -> varredura service_role (30 min) de pedido "recebida" que exige pre-pagamento e
--     nunca recebeu cobranca. Inerte com charges_enabled=false e nao agendada aqui.
-- list_my_appointment_requests nao e tocada (contrato e testes preservados).
-- Reversao: supabase/rollbacks/202612030001_rollback_pag_ux04_vinculo_reserva_pagamento.sql.

begin;

-- 1) Regra unica: o pedido e o horario reservado formam um par valido para cobrar?
create function public.pay_request_binding(p_request_id uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare r public.appointment_requests; s public.appointment_slots;
begin
  select * into r from public.appointment_requests where id = p_request_id;
  if not found or r.offering_id is null then return 'sem_pedido'; end if;
  if r.appointment_slot_id is null then return 'sem_horario'; end if;
  select * into s from public.appointment_slots where id = r.appointment_slot_id;
  if not found or s.status <> 'held' or s.held_by_request_id is distinct from r.id then return 'horario_nao_reservado'; end if;
  if s.starts_at <= now() then return 'horario_vencido'; end if;
  if s.offering_id is distinct from r.offering_id then return 'oferta_diferente'; end if;
  if not exists (select 1 from public.op_records o where o.collection = 'activity_offerings' and o.id = r.offering_id
                   and coalesce((o.document ->> 'active')::boolean, true)) then return 'oferta_inativa'; end if;
  if not public.appointment_professional_authorized(r.offering_id, s.professional_profile_id, true) then
    return 'profissional_nao_autorizado';
  end if;
  if r.professional_profile_id is not null and r.professional_profile_id is distinct from s.professional_profile_id then
    return 'profissional_diferente';
  end if;
  if not exists (select 1 from public.appointment_service_prices sp where sp.offering_id = r.offering_id and sp.active) then
    return 'sem_preco';
  end if;
  return 'ok';
end;
$$;

-- 2) A trava de cobranca passa a exigir o vinculo valido. Piloto e oferta normal continuam como antes.
--    'sem_preco' e 'oferta_inativa' seguem sendo recusados com a frase propria de cada um (PT422 em
--    pay_prepare_appointment_payment; "desativado" em pay_insert_guard), como ja ocorria: aqui entram os casos novos
--    (horario de outra oferta, profissional diferente ou sem autorizacao vigente, horario vencido ou nao reservado).
create or replace function public.pay_charge_allowed(p_user_id uuid, p_request_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.pay_charges_enabled()
     and public.pay_request_binding(p_request_id) in ('ok', 'sem_preco', 'oferta_inativa')
     and (public.pay_pilot_authorized(p_user_id, p_request_id)
          or public.pay_normal_offering_authorized(p_user_id, p_request_id))
$$;

-- 3) Estado financeiro do pedido, a partir das MESMAS primitivas da PAY-01 (pay_state_clears_reservation e
--    reservation_outcome = 'elegivel'), a mesma regra que pay_prepayment_gate (PAG-SEC-01) e
--    pay_payment_allows_confirmation usam para dizer "pago". Nao ha segunda definicao de pagamento valido:
--    um teste compara este resultado com o gate para todas as combinacoes de estado e desfecho.
--    A cobranca exibida segue a mesma prioridade do gate (viva antes de vencida, vencida antes de estornada...).
--    A cobranca de referencia e UMA SO (pay_request_payment_ref): o estado exibido e o valor congelado saem da MESMA
--    linha, com o MESMO filtro do gate (pedido + cliente + oferta do pedido) e a MESMA prioridade. Sem isso, um pedido
--    com varias cobrancas historicas podia mostrar o estado de uma linha e o valor de outra.
create function public.pay_request_payment_ref(p_request_id uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select p.id
    from public.appointment_requests r
    join public.appointment_payments p
      on p.request_id = r.id and p.client_id = r.requester_user_id and p.offering_id = r.offering_id
   where r.id = p_request_id
   order by case when public.pay_state_clears_reservation(p.status) and p.reservation_outcome = 'elegivel' then 0 else 1 end,
            case p.status
              when 'recebido' then 1 when 'divergente' then 1
              when 'criando' then 2 when 'aguardando_pagamento' then 2 when 'em_processamento' then 2 when 'confirmado' then 2
              when 'vencido' then 3 when 'em_contestacao' then 4 when 'estornado' then 5 when 'cancelado' then 6 else 7 end,
            p.created_at desc
   limit 1
$$;

create function public.pay_request_payment_state(p_request_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
      when public.pay_state_clears_reservation(p.status) and p.reservation_outcome = 'elegivel' then 'recebido_elegivel'
      when p.status = 'recebido' then 'recebido_em_conferencia'
      else p.status end
    from public.appointment_payments p
    where p.id = public.pay_request_payment_ref(p_request_id)), 'nenhum')
$$;

-- 4) Leitura do proprio cliente: o que foi pedido, com quem, quando, quanto e em que etapa esta.
--    amount_cents = preco oficial VIGENTE (null sem preco ativo; nunca inventado); charged_amount_cents = valor
--    CONGELADO na cobranca, quando existe (e o que o cliente paga).
create function public.my_appointment_request_context() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x.item order by x.created_at desc), '[]'::jsonb) from (
    select r.created_at, jsonb_build_object(
      'request_id', r.id,
      'offering_id', r.offering_id,
      'professional_profile_id', coalesce(s.professional_profile_id, r.professional_profile_id),
      'professional_name', nullif(btrim(p.document ->> 'display_name'), ''),
      'starts_at', s.starts_at, 'ends_at', s.ends_at,
      'amount_cents', sp.amount_cents, 'currency', sp.currency,
      'charged_amount_cents', pg.amount_cents,
      'price_state', case when pg.amount_cents is not null then 'cobranca' when sp.offering_id is not null then 'oficial' else 'sem_preco' end,
      'prepayment_required', coalesce(po.enabled and po.require_prepayment, false),
      'payment_state', pst.v,
      'stage', case
        when r.status = 'cancelada' then 'encerrado'
        when r.reservation_schedule_id is not null then 'confirmado'
        when r.status not in ('recebida', 'em_contato') then 'encerrado'
        when r.appointment_slot_id is null and pst.v = 'nenhum' then 'aguardando_horario'
        when pst.v = 'recebido_elegivel' then 'pago_aguardando_confirmacao'
        when pst.v in ('recebido_em_conferencia', 'divergente') then 'pagamento_em_conferencia'
        when pst.v = 'criando' then 'criando_pagamento'
        when pst.v = 'aguardando_pagamento' then 'aguardando_pagamento'
        when pst.v = 'em_processamento' then 'pagamento_em_processamento'
        when pst.v = 'confirmado' then 'pagamento_identificado'
        when pst.v = 'vencido' then 'pagamento_vencido'
        when pst.v = 'em_contestacao' then 'pagamento_em_contestacao'
        when pst.v = 'estornado' then 'pagamento_estornado'
        when r.appointment_slot_id is null then 'aguardando_horario'
        when not coalesce(po.enabled and po.require_prepayment, false) then 'aguardando_confirmacao'
        when b.v <> 'ok' then 'horario_indisponivel'
        when public.pay_charge_allowed(r.requester_user_id, r.id) then 'pagamento_disponivel'
        when pst.v = 'cancelado' then 'pagamento_cancelado'
        else 'pagamento_indisponivel' end,
      'reason', case when r.reservation_schedule_id is null and r.appointment_slot_id is not null and pst.v = 'nenhum'
                      and coalesce(po.enabled and po.require_prepayment, false) and b.v <> 'ok' then b.v end
    ) as item
    from public.appointment_requests r
    cross join lateral (select public.pay_request_binding(r.id) as v) b
    cross join lateral (select public.pay_request_payment_state(r.id) as v) pst
    left join public.appointment_slots s on s.id = r.appointment_slot_id
    left join public.op_records p on p.collection = 'profiles' and p.id = coalesce(s.professional_profile_id, r.professional_profile_id)
    left join public.appointment_service_prices sp on sp.offering_id = r.offering_id and sp.active
    left join public.pay_offering_policies po on po.offering_id = r.offering_id
    left join public.appointment_payments pg
      on pg.id = public.pay_request_payment_ref(r.id) and pg.status not in ('cancelado', 'estornado')
    where r.requester_user_id = (select auth.uid()) and r.offering_id is not null
  ) x
$$;

-- 5) Libera horario de pedido que exige pre-pagamento e NUNCA recebeu cobranca. Nao cancela cobranca de provedor: se
--    existe QUALQUER linha em appointment_payments o pedido sai do escopo (cobranca vencida, cancelada, recebida ou
--    tardia segue so pela reconciliacao PAY-02: provedor primeiro, depois pay_release_expired_hold).
--    Prazo inicial 30 minutos (mesmo prazo padrao da cobranca Pix em pay_prepare_appointment_payment), nunca depois do
--    inicio do horario. Pedido em_contato, legado (criado antes da ultima mudanca da politica), politica desligada ou
--    cobrancas globais desligadas: nunca liberado. Ordem de locks igual a pay_prepare_appointment_payment
--    (pedido, depois horario) e TODAS as condicoes sao revalidadas depois do lock.
create function public.pay_release_unpaid_prepayment_holds(p_now timestamptz default now(), p_max_age interval default interval '30 minutes', p_limit integer default 50)
returns integer language plpgsql security definer set search_path = '' as $$
declare c record; r public.appointment_requests; s public.appointment_slots; po public.pay_offering_policies;
        v_enabled boolean; n integer := 0;
begin
  if p_now is null or p_max_age is null or p_max_age < interval '5 minutes' or p_limit is null or p_limit not between 1 and 500 then
    raise exception 'Parametros invalidos.' using errcode = '22023';
  end if;
  if not public.pay_charges_enabled() then return 0; end if;
  for c in
    select q.id from public.appointment_requests q
      join public.pay_offering_policies pol on pol.offering_id = q.offering_id and pol.enabled and pol.require_prepayment
     where q.status = 'recebida' and q.reservation_schedule_id is null and q.appointment_slot_id is not null
       and q.created_at > pol.updated_at
       and not exists (select 1 from public.appointment_payments a where a.request_id = q.id)
     order by q.created_at limit p_limit * 4
  loop
    exit when n >= p_limit;
    select * into r from public.appointment_requests where id = c.id for update skip locked;
    if not found or r.status <> 'recebida' or r.reservation_schedule_id is not null or r.appointment_slot_id is null then continue; end if;
    select * into s from public.appointment_slots where id = r.appointment_slot_id for update;
    if not found or s.status <> 'held' or s.held_by_request_id is distinct from r.id then continue; end if;
    -- A politica e a chave global entram no lock: 'for share' espera a transacao concorrente e re-le a versao commitada
    -- (READ COMMITTED), de modo que desligar a politica ou as cobrancas durante a varredura nunca libera o horario.
    select * into po from public.pay_offering_policies where offering_id = r.offering_id for share;
    if not found or not po.enabled or not po.require_prepayment or r.created_at <= po.updated_at then continue; end if;
    select g.charges_enabled into v_enabled from public.pay_runtime_settings g where g.singleton for share;
    if not coalesce(v_enabled, false) then return n; end if;
    if exists (select 1 from public.appointment_payments a where a.request_id = r.id) then continue; end if;
    if least(r.created_at + p_max_age, s.starts_at) >= p_now then continue; end if;
    update public.appointment_requests set status = 'cancelada', cancelled_at = p_now, cancelled_by = null where id = r.id;
    update public.appointment_slots set status = 'available', held_by_request_id = null, updated_at = now() where id = s.id;
    insert into public.appointment_request_events (request_id, actor_id, event_type, from_status, to_status)
    values (r.id, null, 'cancelled', 'recebida', 'cancelada');
    n := n + 1;
  end loop;
  return n;
end;
$$;

revoke all on function public.pay_request_payment_ref(uuid) from public, anon, authenticated;
revoke all on function public.pay_request_payment_state(uuid) from public, anon, authenticated;

revoke all on function public.pay_request_binding(uuid) from public, anon, authenticated;
revoke all on function public.pay_release_unpaid_prepayment_holds(timestamptz, interval, integer) from public, anon, authenticated;
revoke all on function public.my_appointment_request_context() from public, anon;
grant execute on function public.my_appointment_request_context() to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.pay_request_binding(uuid) to service_role';
    execute 'grant execute on function public.pay_request_payment_ref(uuid) to service_role';
    execute 'grant execute on function public.pay_request_payment_state(uuid) to service_role';
    execute 'grant execute on function public.pay_release_unpaid_prepayment_holds(timestamptz, interval, integer) to service_role';
  end if;
end $$;

commit;

