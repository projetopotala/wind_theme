-- PAY-12: o que falta para a reconciliacao periodica poder ser LIGADA com seguranca. NAO APLICADA e NAO AGENDADA.
-- A revisao pre-producao da PAY-02 listou tres pendencias antes de qualquer agendador: lease de concorrencia,
-- limite de tentativas com backoff e revisao quando o teto e atingido. Esta migration entrega as tres, mais uma
-- leitura de saude para alarme. Nada aqui agenda nada: quem chama continua sendo o reconciliador, sob service_role.
--
-- O que faz:
--   1) pay_reconcile_lease (1 linha): pay_reconcile_begin/pay_reconcile_end. Duas execucoes simultaneas nao se
--      atropelam; o lease expira sozinho, para uma execucao morta nao travar as seguintes.
--   2) pay_reconcile_attempts: tentativas por cobranca, com next_attempt_at em backoff 5 -> 15 -> 60 min.
--      Passadas 24 h da primeira falha, desiste, abre UMA revisao 'falha_conciliacao' e para de tentar.
--   3) pay_list_reconcilable passa a respeitar o backoff (mesma assinatura e mesmo retorno; cobranca sem
--      tentativa registrada continua aparecendo como antes).
--   4) pay_reconcile_health(): contadores para alarme, sem dado pessoal.
--
-- Nao faz: nao cria cobranca, nao altera estado financeiro, nao libera horario, nao agenda, nao toca preco,
-- politica, cadastro profissional, IA ou LiveKit. Nenhuma funcao executavel por anon ou authenticated.
-- Aplicar somente com autorizacao expressa do Owner, em uma transacao (nao usar db push nem migration repair).
-- Reversao: supabase/rollbacks/202612040001_rollback_pay12_reconciliacao_agendavel.sql

begin;

do $$
begin
  if to_regclass('public.appointment_payments') is null or to_regclass('public.pay_reconciliation_log') is null
     or to_regprocedure('public.pay_log_review(uuid,text,text,jsonb)') is null
     or to_regprocedure('public.pay_list_reconcilable(timestamptz,integer)') is null then
    raise exception 'pay-12: pre-requisitos ausentes (PAY-01 e PAY-02)';
  end if;
end;
$$;

-- 'falha_conciliacao' passa a ser um motivo valido de revisao (a lista anterior continua inteira).
alter table public.pay_reconciliation_log drop constraint if exists pay_reconciliation_log_kind_check;
alter table public.pay_reconciliation_log add constraint pay_reconciliation_log_kind_check check (kind in (
  'sem_id_no_provedor', 'multiplas_no_provedor', 'orfa_no_provedor', 'divergencia_status', 'divergencia_financeira',
  'pago_sem_atendimento', 'revisao_financeira', 'hold_expirado_sem_id', 'falha_cancelamento_hold', 'liberacao_bloqueada',
  'falha_conciliacao'));

-- 1) Lease: uma execucao por vez, com expiracao propria.
create table public.pay_reconcile_lease (
  singleton boolean primary key default true check (singleton),
  holder text check (holder is null or char_length(holder) between 1 and 120),
  acquired_at timestamptz,
  expires_at timestamptz
);
insert into public.pay_reconcile_lease (singleton) values (true);
alter table public.pay_reconcile_lease enable row level security;
revoke all on table public.pay_reconcile_lease from public, anon, authenticated;

create function public.pay_reconcile_begin(p_holder text, p_ttl interval default interval '4 minutes')
returns boolean language plpgsql security definer set search_path = '' as $$
declare l public.pay_reconcile_lease;
begin
  if p_holder is null or char_length(p_holder) not between 1 and 120
     or p_ttl is null or p_ttl < interval '30 seconds' or p_ttl > interval '30 minutes' then
    raise exception 'Parametros invalidos.' using errcode = '22023';
  end if;
  select * into l from public.pay_reconcile_lease where singleton for update;
  -- Lease vigente de OUTRO: nao assume. O mesmo holder renova (reexecucao da propria rodada e inofensiva).
  if l.expires_at is not null and l.expires_at > now() and l.holder is distinct from p_holder then
    return false;
  end if;
  update public.pay_reconcile_lease
     set holder = p_holder, acquired_at = now(), expires_at = now() + p_ttl
   where singleton;
  return true;
end;
$$;

create function public.pay_reconcile_end(p_holder text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare l public.pay_reconcile_lease;
begin
  select * into l from public.pay_reconcile_lease where singleton for update;
  -- So o dono solta o lease: uma execucao atrasada nunca libera a rodada de outra.
  if l.holder is distinct from p_holder then return false; end if;
  update public.pay_reconcile_lease set holder = null, acquired_at = null, expires_at = null where singleton;
  return true;
end;
$$;

-- 2) Tentativas por cobranca, com backoff e teto.
create table public.pay_reconcile_attempts (
  payment_id uuid primary key references public.appointment_payments (id) on delete restrict,
  attempts integer not null default 0 check (attempts between 0 and 1000),
  first_failed_at timestamptz not null default now(),
  next_attempt_at timestamptz,
  gave_up_at timestamptz,
  last_reason text check (last_reason is null or char_length(last_reason) <= 200),
  updated_at timestamptz not null default now()
);
create index pay_reconcile_attempts_proxima on public.pay_reconcile_attempts (next_attempt_at)
  where gave_up_at is null;
alter table public.pay_reconcile_attempts enable row level security;
revoke all on table public.pay_reconcile_attempts from public, anon, authenticated;

-- Backoff 5 -> 15 -> 60 min; teto de 24 h desde a primeira falha. Ao desistir abre UMA revisao e para de tentar.
create function public.pay_reconcile_note_attempt(p_payment_id uuid, p_ok boolean, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.pay_reconcile_attempts; v_espera interval; v_desistiu boolean := false;
begin
  if p_payment_id is null or p_ok is null then
    raise exception 'Parametros invalidos.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.appointment_payments where id = p_payment_id) then
    raise exception 'Cobranca inexistente.' using errcode = 'P0002';
  end if;
  if p_ok then
    delete from public.pay_reconcile_attempts where payment_id = p_payment_id;
    return jsonb_build_object('attempts', 0, 'gave_up', false);
  end if;
  insert into public.pay_reconcile_attempts (payment_id, attempts, next_attempt_at, last_reason)
       values (p_payment_id, 1, now() + interval '5 minutes', left(coalesce(p_reason, ''), 200))
  on conflict (payment_id) do update
     set attempts = public.pay_reconcile_attempts.attempts + 1,
         last_reason = left(coalesce(p_reason, ''), 200),
         updated_at = now()
  returning * into a;
  if a.gave_up_at is not null then
    return jsonb_build_object('attempts', a.attempts, 'gave_up', true, 'next_attempt_at', null);
  end if;
  v_espera := case when a.attempts <= 1 then interval '5 minutes'
                   when a.attempts = 2 then interval '15 minutes'
                   else interval '60 minutes' end;
  if now() >= a.first_failed_at + interval '24 hours' then
    v_desistiu := true;
    update public.pay_reconcile_attempts set gave_up_at = now(), next_attempt_at = null where payment_id = p_payment_id;
    perform public.pay_log_review(p_payment_id, null, 'falha_conciliacao',
      jsonb_build_object('attempts', a.attempts, 'reason', left(coalesce(p_reason, ''), 200)));
  else
    update public.pay_reconcile_attempts set next_attempt_at = now() + v_espera where payment_id = p_payment_id;
  end if;
  return jsonb_build_object('attempts', a.attempts, 'gave_up', v_desistiu,
    'next_attempt_at', case when v_desistiu then null else now() + v_espera end);
end;
$$;

-- 3) A lista do reconciliador passa a respeitar o backoff. Mesma assinatura, mesmo retorno, mesma ordem.
create or replace function public.pay_list_reconcilable(p_now timestamptz default now(), p_min_age_minutes integer default 10)
returns table (payment_id uuid, provider_payment_id text, external_reference text, status text, amount_cents integer, pix_ready boolean, motivo text)
language sql stable security definer set search_path = '' as $$
  select x.payment_id, x.provider_payment_id, x.external_reference, x.status, x.amount_cents, x.pix_ready, x.motivo
  from (
    select p.id as payment_id, p.provider_payment_id, p.external_reference, p.status, p.amount_cents,
           (p.pix_copy_paste is not null) as pix_ready, p.created_at,
           case
             when p.provider_payment_id is null then 'sem_id'
             when p.pix_copy_paste is null and p.status in ('criando', 'aguardando_pagamento') then 'sem_qr'
             else 'conferir'
           end as motivo
    from public.appointment_payments p
    left join public.pay_reconcile_attempts t on t.payment_id = p.id
    where ((p.provider_payment_id is null and p.status = 'criando'
             and p.created_at < p_now - make_interval(mins => greatest(p_min_age_minutes, 1)))
       or (p.provider_payment_id is not null and p.pix_copy_paste is null and p.status in ('criando', 'aguardando_pagamento')
             and p.created_at < p_now - make_interval(mins => least(greatest(p_min_age_minutes, 1), 2)))
       or (p.provider_payment_id is not null and p.status in ('aguardando_pagamento', 'em_processamento', 'confirmado', 'vencido', 'em_contestacao')
             and coalesce(p.last_event_at, p.created_at) < p_now - make_interval(mins => greatest(p_min_age_minutes, 1))))
      -- Backoff: so entra quem nao esta esperando a proxima tentativa e nao foi entregue a revisao manual.
      and t.gave_up_at is null
      and (t.next_attempt_at is null or t.next_attempt_at <= p_now)
  ) x order by x.created_at limit 200
$$;

-- 4) Saude da reconciliacao, para alarme. So contadores e idades; nenhum dado pessoal.
create function public.pay_reconcile_health(p_now timestamptz default now()) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'lease_ativo', coalesce((select l.expires_at > p_now from public.pay_reconcile_lease l where l.singleton), false),
    'lease_expira_em_s', (select greatest(0, extract(epoch from (l.expires_at - p_now))::integer)
                            from public.pay_reconcile_lease l where l.singleton and l.expires_at > p_now),
    'em_backoff', (select count(*) from public.pay_reconcile_attempts t where t.gave_up_at is null and t.next_attempt_at > p_now),
    'desistidas', (select count(*) from public.pay_reconcile_attempts t where t.gave_up_at is not null),
    'revisoes_abertas', (select count(*) from public.pay_reconciliation_log r where r.resolved_at is null),
    'revisao_aberta_mais_antiga_min', (select floor(extract(epoch from (p_now - min(r.created_at))) / 60)::integer
                                         from public.pay_reconciliation_log r where r.resolved_at is null),
    'cobrancas_a_conferir', (select count(*) from public.pay_list_reconcilable(p_now, 10))
  )
$$;

revoke all on function public.pay_reconcile_begin(text, interval) from public, anon, authenticated;
revoke all on function public.pay_reconcile_end(text) from public, anon, authenticated;
revoke all on function public.pay_reconcile_note_attempt(uuid, boolean, text) from public, anon, authenticated;
revoke all on function public.pay_reconcile_health(timestamptz) from public, anon, authenticated;
revoke all on function public.pay_list_reconcilable(timestamptz, integer) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.pay_reconcile_begin(text, interval) to service_role';
    execute 'grant execute on function public.pay_reconcile_end(text) to service_role';
    execute 'grant execute on function public.pay_reconcile_note_attempt(uuid, boolean, text) to service_role';
    execute 'grant execute on function public.pay_reconcile_health(timestamptz) to service_role';
    execute 'grant execute on function public.pay_list_reconcilable(timestamptz, integer) to service_role';
  end if;
end $$;

commit;
