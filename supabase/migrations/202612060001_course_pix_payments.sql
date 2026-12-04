-- PIX-COURSE-01: cobranca Pix dinamica de cursos, separada dos recebimentos manuais.
-- Nasce fechada: nenhuma oferta autorizada, e o modo piloto exclusivo bloqueia cursos.
begin;

do $$ begin
  if to_regclass('public.course_enrollment_requests') is null
     or to_regclass('public.course_enrollment_payments') is null
     or to_regprocedure('public.pay_next_state(text,text)') is null then
    raise exception 'course-pix: dependencias PAY/cursos ausentes';
  end if;
end $$;

create table public.course_pix_policies (
  offering_id text primary key,
  enabled boolean not null default false,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table public.course_pix_payments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.course_enrollment_requests(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  offering_id text not null,
  idempotency_key uuid not null unique,
  external_reference text not null unique,
  provider_payment_id text unique,
  amount_cents integer not null check (amount_cents > 0 and amount_cents <= 999999999),
  currency text not null default 'BRL' check (currency='BRL'),
  status text not null default 'criando' check (status in
    ('criando','aguardando_pagamento','em_processamento','confirmado','recebido','vencido','cancelado','estornado','em_contestacao','divergente')),
  due_date date not null,
  pix_copy_paste text,
  pix_expires_at timestamptz,
  enrollment_outcome text not null default 'pendente'
    check (enrollment_outcome in ('pendente','matriculada','pagamento_tardio','revisao')),
  failure_reason text,
  received_at timestamptz,
  refunded_at timestamptz,
  last_event_at timestamptz,
  reconcile_attempts integer not null default 0,
  next_reconcile_at timestamptz not null default now(),
  reconcile_issue text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index course_pix_one_open on public.course_pix_payments(request_id)
  where status in ('criando','aguardando_pagamento','em_processamento','confirmado','recebido','vencido','em_contestacao','divergente');
-- Uma cobranca efetivamente identificada no Asaas consome o pedido, mesmo apos vencimento ou estorno.
create unique index course_pix_one_provider_per_request on public.course_pix_payments(request_id)
  where provider_payment_id is not null;

create table public.course_pix_events (
  id bigint generated always as identity primary key,
  provider_event_id text not null unique,
  payment_id uuid references public.course_pix_payments(id) on delete restrict,
  provider_payment_id text,
  event text not null,
  outcome text not null,
  from_status text,
  to_status text,
  received_at timestamptz not null default now()
);

alter table public.course_pix_policies enable row level security;
alter table public.course_pix_payments enable row level security;
alter table public.course_pix_events enable row level security;
revoke all on public.course_pix_policies, public.course_pix_payments, public.course_pix_events from public,anon,authenticated;
grant select(request_id,status,amount_cents,currency,pix_copy_paste,pix_expires_at,enrollment_outcome,updated_at)
  on public.course_pix_payments to authenticated;
create policy course_pix_own on public.course_pix_payments for select to authenticated
  using (user_id=(select auth.uid()));

create function public.course_pix_guard() returns trigger language plpgsql set search_path='' as $$
begin
  if (new.request_id,new.user_id,new.offering_id,new.amount_cents,new.currency,new.external_reference,new.idempotency_key)
     is distinct from
     (old.request_id,old.user_id,old.offering_id,old.amount_cents,old.currency,old.external_reference,old.idempotency_key) then
    raise exception 'Vinculo e valor da cobranca sao imutaveis.' using errcode='23503';
  end if;
  if old.provider_payment_id is not null and new.provider_payment_id is distinct from old.provider_payment_id then
    raise exception 'Identificador Asaas imutavel.' using errcode='23503';
  end if;
  new.updated_at:=now(); return new;
end $$;
create trigger course_pix_guard before update on public.course_pix_payments for each row execute function public.course_pix_guard();

-- O recebimento manual e o Pix disputam o mesmo pedido sob lock da inscricao.
-- Uma tentativa Asaas inconclusiva nao pode ser considerada cancelada por suposicao.
create function public.course_pix_guard_manual_receipt() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.course_enrollment_requests where id=new.request_id for update;
  if exists (select 1 from public.course_pix_payments p where p.request_id=new.request_id
      and (p.provider_payment_id is not null or p.status <> 'cancelado')) then
    raise exception 'Existe uma tentativa Pix para esta inscricao. Concilie antes do recebimento manual.' using errcode='PT409';
  end if;
  return new;
end $$;
create trigger course_pix_guard_manual_receipt before insert on public.course_enrollment_payments
  for each row execute function public.course_pix_guard_manual_receipt();

create function public.course_pix_allowed(p_offering text) returns boolean language sql stable security definer set search_path='' as $$
  select public.pay_charges_enabled()
    and not public.pay_pilot_only()
    and coalesce((select enabled from public.course_pix_policies where offering_id=p_offering),false)
$$;

create function public.course_pix_insert_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.course_enrollment_requests where id=new.request_id for update;
  perform 1 from public.pay_runtime_settings where singleton for share;
  perform 1 from public.course_pix_policies where offering_id=new.offering_id for share;
  if exists(select 1 from public.course_enrollment_payments m where m.request_id=new.request_id and m.status='registrado') then
    raise exception 'Inscricao ja possui recebimento manual.' using errcode='PT409';
  end if;
  if not public.course_pix_allowed(new.offering_id) or not exists(
    select 1 from public.course_enrollment_requests r
    where r.id=new.request_id and r.user_id=new.user_id and r.offering_id=new.offering_id
      and r.status='aguardando_pagamento' and r.price_cents=new.amount_cents and r.price_cents>0
  ) or not exists (
    select 1 from jsonb_array_elements(public.list_public_courses()) c where c->>'id'=new.offering_id
  ) then raise exception 'Cobranca de curso ainda nao autorizada.' using errcode='PT503'; end if;
  return new;
end $$;
create trigger course_pix_insert_guard before insert on public.course_pix_payments
  for each row execute function public.course_pix_insert_guard();

create function public.course_pix_json(p public.course_pix_payments,p_replayed boolean) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',p.id,'status',p.status,'external_reference',p.external_reference,
    'amount_cents',p.amount_cents,'service_title',coalesce(d.document->>'title',o.document->>'title','Curso'),
    'hold_expires_at',null,
    'due_date',p.due_date,'provider_payment_id',p.provider_payment_id,'pix_ready',p.pix_copy_paste is not null,
    'replayed',p_replayed)
  from public.op_records o left join public.op_records d
    on d.collection='activity_definitions' and d.id=o.document->>'definition_id'
  where o.collection='activity_offerings' and o.id=p.offering_id
$$;

create function public.course_pix_prepare(p_user uuid,p_request uuid,p_key uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.course_enrollment_requests; pay public.course_pix_payments; novo uuid:=gen_random_uuid();
begin
  if p_user is null or p_request is null or p_key is null then raise exception 'Pedido invalido.' using errcode='22023'; end if;
  select * into pay from public.course_pix_payments where idempotency_key=p_key;
  if found then
    if pay.user_id<>p_user or pay.request_id<>p_request then raise exception 'Acesso negado.' using errcode='42501'; end if;
    return public.course_pix_json(pay,true);
  end if;
  select * into r from public.course_enrollment_requests where id=p_request for update;
  if not found or r.user_id<>p_user then raise exception 'Inscricao inexistente.' using errcode='P0002'; end if;
  select * into pay from public.course_pix_payments where request_id=r.id and status in
    ('criando','aguardando_pagamento','em_processamento','confirmado','recebido','vencido','em_contestacao','divergente');
  if found then return public.course_pix_json(pay,true); end if;
  if exists (select 1 from public.course_pix_payments where request_id=r.id and provider_payment_id is not null) then
    raise exception 'Cobranca anterior exige revisao financeira.' using errcode='PT409';
  end if;
  if r.status<>'aguardando_pagamento' or r.price_cents<=0 then raise exception 'Inscricao nao aguarda pagamento.' using errcode='22023'; end if;
  -- Mantem a decisao de flags/politica estavel ate o insert protegido terminar.
  perform 1 from public.pay_runtime_settings where singleton for share;
  perform 1 from public.course_pix_policies where offering_id=r.offering_id for share;
  if not public.course_pix_allowed(r.offering_id) then raise exception 'Pix desta turma ainda nao habilitado.' using errcode='PT503'; end if;
  insert into public.course_pix_payments(id,request_id,user_id,offering_id,idempotency_key,external_reference,amount_cents,due_date)
  values(novo,r.id,r.user_id,r.offering_id,p_key,'course:'||novo::text,r.price_cents,(now() at time zone 'America/Sao_Paulo')::date+1)
  returning * into pay;
  return public.course_pix_json(pay,false);
end $$;

create function public.course_pix_register(p_id uuid,p_provider text,p_payload text,p_expires timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare pay public.course_pix_payments;
begin
  select * into pay from public.course_pix_payments where id=p_id for update;
  if not found then raise exception 'Cobranca inexistente.' using errcode='P0002'; end if;
  if pay.provider_payment_id is not null and pay.provider_payment_id<>p_provider then raise exception 'Identificador divergente.' using errcode='23503'; end if;
  update public.course_pix_payments set provider_payment_id=p_provider,
    pix_copy_paste=coalesce(p_payload,pix_copy_paste),pix_expires_at=coalesce(p_expires,pix_expires_at),
    status=case when status='criando' then 'aguardando_pagamento' else status end where id=p_id returning * into pay;
  return public.course_pix_json(pay,false);
end $$;

create function public.course_pix_fail(p_id uuid,p_reason text) returns void language sql security definer set search_path='' as $$
  update public.course_pix_payments set status='cancelado',failure_reason=left(coalesce(p_reason,'falha_criacao'),120)
  where id=p_id and status='criando' and provider_payment_id is null
$$;

create function public.course_pix_owns_provider(p_provider text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (select 1 from public.course_pix_payments where provider_payment_id=p_provider)
$$;

-- O reconciliador existente usa o mesmo token, cliente Asaas e lease de PAY-12.
-- Apenas lista e anota tentativas; nenhuma destas RPCs cria ou cancela cobrancas.
create function public.course_pix_list_reconcilable(p_min_age_minutes integer) returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
    select p.id as payment_id,p.provider_payment_id,p.external_reference,p.status,p.amount_cents,
      p.pix_copy_paste is not null as pix_ready,
      case when p.provider_payment_id is null then 'sem_id'
           when p.pix_copy_paste is null and p.status in ('criando','aguardando_pagamento') then 'sem_qr'
           else 'conferir' end as motivo
    from public.course_pix_payments p
    where p.created_at <= now() - make_interval(mins => greatest(0,least(coalesce(p_min_age_minutes,10),1440)))
      and p.next_reconcile_at <= now()
      and p.created_at > now() - interval '90 days'
      and p.status in ('criando','aguardando_pagamento','em_processamento','confirmado','recebido','vencido','em_contestacao')
    order by p.next_reconcile_at,p.created_at limit 50
  ) q
$$;
create function public.course_pix_note_reconcile(p_id uuid,p_ok boolean,p_reason text) returns void
language sql volatile security definer set search_path='' as $$
  update public.course_pix_payments set
    reconcile_attempts=case when p_ok then 0 else least(reconcile_attempts+1,12) end,
    next_reconcile_at=now()+case when p_ok then
      case when status in ('recebido','confirmado') then interval '6 hours' else interval '15 minutes' end
      else make_interval(mins => least(1440,5*power(2,least(reconcile_attempts,8))::integer)) end,
    reconcile_issue=case when p_ok then null else left(coalesce(p_reason,'falha'),100) end
  where id=p_id
$$;

-- Cancelar uma inscricao com Pix aberto ou recebido exige tratamento financeiro explicito.
-- O gatilho nao altera recebimentos manuais nem matriculas historicas.
create function public.course_pix_guard_enrollment_cancel() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status in ('cancelada','recusada') and old.status is distinct from new.status
     and exists (select 1 from public.course_pix_payments p where p.request_id=old.id
       and (p.provider_payment_id is not null or p.status='criando')) then
    raise exception 'Inscricao com Pix exige revisao financeira antes do cancelamento.' using errcode='PT409';
  end if;
  return new;
end $$;
create trigger course_pix_guard_enrollment_cancel before update of status on public.course_enrollment_requests
  for each row execute function public.course_pix_guard_enrollment_cancel();

create function public.course_pix_apply_event(p_event_id text,p_event text,p_provider text,p_external text,p_value integer,p_billing text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare pay public.course_pix_payments; r public.course_enrollment_requests; nxt record; outc text; target text;
begin
  if nullif(btrim(p_event_id),'') is null or length(p_event_id)>160
    or nullif(btrim(p_event),'') is null or length(p_event)>80
    or nullif(btrim(p_provider),'') is null or length(p_provider)>160 then
    raise exception 'evento financeiro invalido' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('course-pix-event:'||p_event_id,0));
  if exists(select 1 from public.course_pix_events where provider_event_id=p_event_id) then return jsonb_build_object('resultado','duplicado'); end if;
  select * into pay from public.course_pix_payments where provider_payment_id=p_provider for update;
  if not found and p_external is not null then select * into pay from public.course_pix_payments where external_reference=p_external for update; end if;
  if not found then
    insert into public.course_pix_events(provider_event_id,provider_payment_id,event,outcome) values(p_event_id,p_provider,p_event,'sem_correspondencia');
    return jsonb_build_object('resultado','sem_correspondencia');
  end if;
  if pay.provider_payment_id is not null and pay.provider_payment_id <> p_provider then
    insert into public.course_pix_events(provider_event_id,payment_id,provider_payment_id,event,outcome,from_status,to_status)
    values(p_event_id,pay.id,p_provider,p_event,'divergencia',pay.status,pay.status);
    update public.course_pix_payments set enrollment_outcome='revisao' where id=pay.id;
    return jsonb_build_object('resultado','divergencia');
  end if;
  select * into nxt from public.pay_next_state(pay.status,p_event); outc:=nxt.outcome; target:=nxt.next_state;
  if (p_value is distinct from pay.amount_cents or coalesce(p_billing,'PIX')<>'PIX' or (p_external is not null and p_external<>pay.external_reference)) then
    outc:='divergencia'; target:='divergente';
  end if;
  if outc in ('aplicado','divergencia') then
    update public.course_pix_payments set status=target,provider_payment_id=coalesce(provider_payment_id,p_provider),
      received_at=case when target='recebido' then coalesce(received_at,now()) else received_at end,
      refunded_at=case when target='estornado' then coalesce(refunded_at,now()) else refunded_at end,last_event_at=now() where id=pay.id;
    if target='recebido' then
      select * into r from public.course_enrollment_requests where id=pay.request_id for update;
      begin
        if r.status='aguardando_pagamento' then
          perform public.confirm_course_enrollment_payment(r.id,pay.amount_cents);
          update public.course_pix_payments set enrollment_outcome='matriculada' where id=pay.id;
        else update public.course_pix_payments set enrollment_outcome='pagamento_tardio' where id=pay.id; end if;
      exception when others then
        update public.course_pix_payments set enrollment_outcome='pagamento_tardio' where id=pay.id;
      end;
    elsif target in ('estornado','em_contestacao','divergente') then
      update public.course_pix_payments set enrollment_outcome='revisao' where id=pay.id;
      select * into r from public.course_enrollment_requests where id=pay.request_id for update;
      if pay.enrollment_outcome='matriculada' and r.status='matriculada' and r.op_enrollment_id is not null
         and exists(select 1 from public.op_records e where e.collection='enrollments' and e.id=r.op_enrollment_id
           and e.document->>'origin'='course_enrollment_request' and e.document->>'request_id'=pay.request_id::text)
         and not exists(select 1 from public.course_enrollment_payments m where m.request_id=r.id and m.status='registrado') then
        perform public.course_enrollment_dematerialize(r.op_enrollment_id);
        update public.course_enrollment_requests set status='aguardando_pagamento',updated_at=clock_timestamp() where id=r.id;
        insert into public.course_enrollment_request_events(request_id,actor_id,actor_kind,from_status,to_status)
        values(r.id,null,'servidor','matriculada','aguardando_pagamento');
      end if;
    end if;
  end if;
  insert into public.course_pix_events(provider_event_id,payment_id,provider_payment_id,event,outcome,from_status,to_status)
  values(p_event_id,pay.id,p_provider,p_event,outc,pay.status,target);
  return jsonb_build_object('resultado',outc);
end $$;

-- Estado autenticado para Meu Potala. Nunca devolve id do Asaas nem dados de outro aluno.
create or replace function public.my_course_enrollment_requests()
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',r.id,'status',r.status,'price_cents',r.price_cents,'created_at',r.created_at,'updated_at',r.updated_at,
    'offering_id',r.offering_id,'course_title',left(coalesce(nullif(btrim(d.document->>'title'),''),nullif(btrim(o.document->>'title'),''),'Curso'),160),
    'mode',case when o.document->>'mode'='online' then 'online' else 'presencial' end,
    'next_session_at',(select min((s.document->>'starts_at')::timestamptz) from public.op_records s
      where s.collection='schedule_items' and s.document->>'offering_id'=r.offering_id
        and coalesce(s.document->>'status','booked')='booked' and (s.document->>'ends_at')::timestamptz>now()),
    'pix',case when p.id is null then null else jsonb_build_object('status',p.status,'amount_cents',p.amount_cents,
      'pix_copy_paste',p.pix_copy_paste,'pix_expires_at',p.pix_expires_at,'enrollment_outcome',p.enrollment_outcome) end,
    'pix_enabled',public.course_pix_allowed(r.offering_id)
  ) order by r.created_at desc),'[]'::jsonb)
  from public.course_enrollment_requests r
  left join public.op_records o on o.collection='activity_offerings' and o.id=r.offering_id
  left join public.op_records d on d.collection='activity_definitions' and d.id=r.course_id
  left join lateral (select x.* from public.course_pix_payments x where x.request_id=r.id order by x.created_at desc limit 1) p on true
  where r.user_id=(select auth.uid())
$$;

create function public.admin_list_course_pix() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.course_payment_is_owner() then raise exception 'Somente o Owner consulta o Pix dos cursos.' using errcode='42501'; end if;
  return jsonb_build_object(
    'policies',coalesce((select jsonb_agg(jsonb_build_object(
      'offering_id',o.id,'title',coalesce(o.document->>'title',d.document->>'title'),
      'published',coalesce((o.document->>'published')::boolean,false),
      'price_cents',case when (o.document->>'price_cents') ~ '^[0-9]{1,9}$' then (o.document->>'price_cents')::integer
        when (d.document->>'price_cents') ~ '^[0-9]{1,9}$' then (d.document->>'price_cents')::integer end,
      'enabled',coalesce(pol.enabled,false)) order by o.id)
      from public.op_records o join public.op_records d on d.collection='activity_definitions' and d.id=o.document->>'definition_id'
      left join public.course_pix_policies pol on pol.offering_id=o.id
      where o.collection='activity_offerings' and d.document->>'kind' in ('course','workshop','lecture','event','cultural')), '[]'::jsonb),
    'payments',coalesce((select jsonb_agg(jsonb_build_object(
      'id',p.id,'request_id',p.request_id,'provider_payment_id',p.provider_payment_id,
      'course',coalesce(d.document->>'title',o.document->>'title','Curso'),
      'student',left(coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'),''),'Aluno'),120),
      'amount_cents',p.amount_cents,'status',p.status,'enrollment_outcome',p.enrollment_outcome,
      'reconcile_issue',p.reconcile_issue,'created_at',p.created_at,'updated_at',p.updated_at)
      order by p.created_at desc)
      from (select * from public.course_pix_payments order by created_at desc limit 100) p
      join auth.users u on u.id=p.user_id
      left join public.op_records o on o.collection='activity_offerings' and o.id=p.offering_id
      left join public.op_records d on d.collection='activity_definitions' and d.id=o.document->>'definition_id'), '[]'::jsonb));
end $$;

create function public.admin_list_course_pix_events(p_payment_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.course_payment_is_owner() then raise exception 'Somente o Owner consulta o historico financeiro.' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('event',e.event,'outcome',e.outcome,
    'from_status',e.from_status,'to_status',e.to_status,'received_at',e.received_at) order by e.received_at)
    from public.course_pix_events e where e.payment_id=p_payment_id), '[]'::jsonb);
end $$;

create function public.admin_set_course_pix_policy(p_offering_id text,p_enabled boolean) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_actor uuid:=(select auth.uid()); v_before public.course_pix_policies; v_after public.course_pix_policies;
  v_offer public.op_records; v_audit_id text:=gen_random_uuid()::text;
begin
  if not public.course_payment_is_owner() then raise exception 'Somente o Owner altera o Pix dos cursos.' using errcode='42501'; end if;
  if nullif(btrim(p_offering_id),'') is null or p_enabled is null then raise exception 'Politica invalida.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('course-pix-policy:'||btrim(p_offering_id),0));
  select * into v_offer from public.op_records where collection='activity_offerings' and id=btrim(p_offering_id);
  if not found then raise exception 'Turma inexistente.' using errcode='P0002'; end if;
  if not exists (select 1 from public.op_records d where d.collection='activity_definitions'
      and d.id=v_offer.document->>'definition_id'
      and d.document->>'kind' in ('course','workshop','lecture','event','cultural')) then
    raise exception 'Oferta nao e de curso.' using errcode='22023';
  end if;
  if p_enabled and not exists(select 1 from jsonb_array_elements(public.list_public_courses()) c
      where c->>'id'=v_offer.id and (c->>'price_cents') ~ '^[1-9][0-9]{0,8}$') then
    raise exception 'A turma precisa estar publicada, aberta e com preco positivo.' using errcode='22023';
  end if;
  if p_enabled and (v_offer.document->>'title' ~* '(teste|demo|demonstra)'
     or exists(select 1 from public.op_records d where d.collection='activity_definitions'
       and d.id=v_offer.document->>'definition_id' and d.document->>'title' ~* '(teste|demo|demonstra)')) then
    raise exception 'Turma de teste nao pode habilitar Pix.' using errcode='22023';
  end if;
  select * into v_before from public.course_pix_policies where offering_id=v_offer.id for update;
  insert into public.course_pix_policies(offering_id,enabled,updated_by)
    values(v_offer.id,p_enabled,v_actor)
    on conflict(offering_id) do update set enabled=excluded.enabled,updated_by=excluded.updated_by,updated_at=now()
    returning * into v_after;
  if v_before is null or v_before.enabled is distinct from v_after.enabled then
    insert into public.op_records(collection,id,document,updated_at) values('audit_events',v_audit_id,
      jsonb_build_object('id',v_audit_id,'actor','Owner','actor_id',v_actor,'at',to_char(clock_timestamp() at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'action',case when p_enabled then 'course_pix.enabled' else 'course_pix.disabled' end,'reason','Central Financeira',
        'changes',jsonb_build_array(jsonb_build_object('table','course_pix_policies','id',v_offer.id,
          'before',case when v_before is null then null else to_jsonb(v_before)-'updated_by' end,
          'after',to_jsonb(v_after)-'updated_by'))),clock_timestamp());
  end if;
  return jsonb_build_object('offering_id',v_after.offering_id,'enabled',v_after.enabled);
end $$;

revoke all on function public.admin_list_course_pix(),public.admin_list_course_pix_events(uuid),
 public.admin_set_course_pix_policy(text,boolean) from public,anon,authenticated;
grant execute on function public.admin_list_course_pix(),public.admin_list_course_pix_events(uuid),
 public.admin_set_course_pix_policy(text,boolean) to authenticated;

revoke all on function public.course_pix_allowed(text),public.course_pix_json(public.course_pix_payments,boolean),
 public.course_pix_insert_guard(),public.course_pix_guard_manual_receipt(),
 public.course_pix_owns_provider(text),public.course_pix_guard_enrollment_cancel(),
 public.course_pix_list_reconcilable(integer),public.course_pix_note_reconcile(uuid,boolean,text),
 public.course_pix_prepare(uuid,uuid,uuid),public.course_pix_register(uuid,text,text,timestamptz),
 public.course_pix_fail(uuid,text),public.course_pix_apply_event(text,text,text,text,integer,text) from public,anon,authenticated;
grant execute on function public.course_pix_prepare(uuid,uuid,uuid),public.course_pix_register(uuid,text,text,timestamptz),
 public.course_pix_fail(uuid,text),public.course_pix_owns_provider(text),
 public.course_pix_list_reconcilable(integer),public.course_pix_note_reconcile(uuid,boolean,text),
 public.course_pix_apply_event(text,text,text,text,integer,text) to service_role;
grant select,insert,update on public.course_pix_payments to service_role;
grant select,insert on public.course_pix_events to service_role;

commit;
