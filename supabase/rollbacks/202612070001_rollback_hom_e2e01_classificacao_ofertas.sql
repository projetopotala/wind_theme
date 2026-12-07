-- HOM-E2E-01: reversao da migration 202612070001. NAO APLICADA.
-- Devolve admin_list_appointment_service_prices e admin_list_course_pix aos textos anteriores
-- (PAY-11 e 202612060001). Nao apaga nem altera dados: as duas funcoes sao somente leitura.
--
-- ATENCAO: reverter faz voltar o vazamento de categoria (ofertas de curso em "Precos dos atendimentos"),
-- a tela volta a oferecer "Habilitar Pix nesta turma" sem motivo, e as duas GRAVACOES voltam a aceitar
-- oferta de curso: admin_set_appointment_service_price e admin_set_pay_offering_policy perdem a guarda de
-- categoria. A validacao de admin_set_course_pix_policy permanece intacta em todos os casos.
-- Os corpos restaurados abaixo sao exatamente os de FIN-UX-01 (202612010001), PAY-11 (202611270002) e
-- MP-02 (202611300002, reserva de horario).
--
-- GUARDA: reverter com as cobrancas LIGADAS reabriria, no mesmo instante, o caminho de gravacao financeira
-- sobre oferta de curso. A reversao so e permitida com a trava global desligada, e FALHA DE FORMA SEGURA
-- quando o estado das travas nao pode ser determinado — sem nunca alterar configuracao financeira para
-- viabilizar a propria reversao. pay_charges_enabled() e o mecanismo oficial (PAY-02), o mesmo que PAY-13
-- usa; o lock consultivo serializa contra uma mudanca de trava em curso em outra sessao.
-- CORRECAO (HOM-PROD-02): a primeira versao da guarda lia pay_charges_enabled(), que devolve false quando
-- a linha singleton nao existe, e tomava um advisory de chave propria que ninguem mais usa. A guarda agora
-- confirma a tabela e a linha, le charges_enabled direto com FOR UPDATE (o mesmo bloqueio de linha do
-- PAY-13) e recusa linha ausente, valor nulo e valor ligado.

begin;

do $$
declare v_ligada boolean;
begin
  if to_regclass('public.pay_runtime_settings') is null then
    raise exception 'hom-e2e01 rollback: nao foi possivel determinar o estado das travas financeiras (pay_runtime_settings ausente). Reversao interrompida.';
  end if;
  /* Mesma ordem do PAY-13 (admin_set_pay_pilot_only): advisory 8713001 e, depois, a linha singleton
     FOR UPDATE. E o bloqueio da LINHA que serializa: toda mudanca de trava e um UPDATE dessa linha, e as
     leituras do caminho de cobranca usam FOR SHARE. Le charges_enabled DIRETO da linha, porque
     pay_charges_enabled() devolve false (COALESCE) quando a linha nao existe, o que faria "configuracao
     ausente" passar por "cobrancas desligadas". */
  perform pg_catalog.pg_advisory_xact_lock(8713001);
  select s.charges_enabled into v_ligada
    from public.pay_runtime_settings s where s.singleton for update;
  if not found then
    raise exception 'hom-e2e01 rollback: configuracao financeira ausente (linha singleton inexistente). Reversao interrompida.';
  end if;
  if v_ligada is null then
    raise exception 'hom-e2e01 rollback: estado das travas financeiras indeterminado. Reversao interrompida.';
  end if;
  if v_ligada then
    raise exception 'hom-e2e01 rollback: desligue charges_enabled antes de reverter. Reverter com as cobrancas ligadas reabre a gravacao financeira sobre oferta de curso.';
  end if;
end;
$$;

create or replace function public.admin_list_appointment_service_prices() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_result jsonb;
begin
  if not public.course_payment_is_owner() then raise exception 'Somente o Owner administra precos de atendimentos.' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('offering_id',o.id,'title',coalesce(nullif(btrim(o.document->>'title'),''),o.id),
    'published',coalesce((o.document->>'published')::boolean,false),'professional_name',coalesce(nullif(btrim(p.document->>'display_name'),''),'Profissional nao identificado'),
    'professional_eligible',p.id is not null and coalesce((p.document->>'active')::boolean,true) and coalesce((p.document->>'published')::boolean,false) and coalesce(p.document->'roles','[]'::jsonb)?'professional',
    'test_or_demo',public.pay_admin_offering_is_test(o.document,p.document),'amount_cents',sp.amount_cents,'currency',coalesce(sp.currency,'BRL'),
    'price_active',coalesce(sp.active,false),'payments_enabled',coalesce(po.enabled,false),'require_prepayment',coalesce(po.require_prepayment,true),'updated_at',sp.updated_at)
    order by lower(coalesce(nullif(btrim(o.document->>'title'),''),o.id))),'[]'::jsonb) into v_result
  from public.op_records o left join public.op_records p on p.collection='profiles' and p.id=nullif(btrim(o.document->>'professional_id'),'')
  left join public.appointment_service_prices sp on sp.offering_id=o.id left join public.pay_offering_policies po on po.offering_id=o.id
  where o.collection='activity_offerings' and coalesce((o.document->>'active')::boolean,true);
  return v_result;
end;
$$;

create or replace function public.admin_list_course_pix() returns jsonb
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

-- Gravacoes: corpos anteriores, sem a guarda de categoria.
create or replace function public.admin_set_appointment_service_price(
  p_offering_id text, p_amount_cents integer, p_active boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := (select auth.uid());
  v_offering public.op_records;
  v_professional public.op_records;
  v_eligible boolean;
  v_before public.appointment_service_prices;
  v_after public.appointment_service_prices;
  v_audit_id text := gen_random_uuid()::text;
  v_actor_name text;
begin
  if not public.course_payment_is_owner() then
    raise exception 'Somente o Owner administra precos de atendimentos.' using errcode = '42501';
  end if;
  if p_offering_id is null or char_length(btrim(p_offering_id)) not between 1 and 160
     or p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > 99999999
     or p_active is null then
    raise exception 'Preco de atendimento invalido.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('appointment-price:' || btrim(p_offering_id), 0));
  select * into v_offering from public.op_records
   where collection = 'activity_offerings' and id = btrim(p_offering_id)
     and coalesce((document ->> 'active')::boolean, true);
  if not found then raise exception 'Oferta nao encontrada ou inativa.' using errcode = 'P0002'; end if;

  if v_offering.document ->> 'professional_id' is not null then
    /* Oferta legada: regra anterior, sem mudanca. */
    select * into v_professional from public.op_records
     where collection = 'profiles' and id = nullif(btrim(v_offering.document ->> 'professional_id'), '');
    if not found
       or not coalesce((v_professional.document ->> 'active')::boolean, true)
       or not coalesce((v_professional.document ->> 'published')::boolean, false)
       or not (coalesce(v_professional.document -> 'roles', '[]'::jsonb) ? 'professional') then
      raise exception 'A oferta nao possui profissional ativo e publicado.' using errcode = '22023';
    end if;
    if public.pay_admin_offering_is_test(v_offering.document, v_professional.document) then
      raise exception 'Ofertas de teste ou demonstracao nao podem receber preco.' using errcode = '22023';
    end if;
  else
    /* Oferta multiprofissional: precisa de ao menos um profissional elegivel pela regra da MP-02. */
    if public.pay_admin_offering_is_test(v_offering.document, null::jsonb) then
      raise exception 'Ofertas de teste ou demonstracao nao podem receber preco.' using errcode = '22023';
    end if;
    select exists (
      select 1
        from public.op_records vinculo
        join public.op_records perfil on perfil.collection = 'profiles' and perfil.id = vinculo.document ->> 'professional_id'
       where vinculo.collection = 'offering_professionals'
         and vinculo.document ->> 'offering_id' = v_offering.id
         and public.appointment_professional_authorized(v_offering.id, vinculo.document ->> 'professional_id', true)
         and not public.pay_admin_offering_is_test(v_offering.document, perfil.document)
    ) into v_eligible;
    if not v_eligible then
      raise exception 'A oferta nao possui profissional ativo e publicado.' using errcode = '22023';
    end if;
  end if;

  select * into v_before from public.appointment_service_prices where offering_id = v_offering.id;
  insert into public.appointment_service_prices (offering_id, amount_cents, currency, active, updated_at)
  values (v_offering.id, p_amount_cents, 'BRL', p_active, now())
  on conflict (offering_id) do update set
    amount_cents = excluded.amount_cents, currency = 'BRL', active = excluded.active, updated_at = excluded.updated_at
  returning * into v_after;

  if v_before is null or (v_before.amount_cents, v_before.currency, v_before.active)
      is distinct from (v_after.amount_cents, v_after.currency, v_after.active) then
    select coalesce(nullif(btrim(name), ''), 'Owner') into v_actor_name from public.users where id = v_actor;
    insert into public.op_records (collection, id, document, updated_at) values (
      'audit_events', v_audit_id, jsonb_build_object(
        'id', v_audit_id, 'actor', coalesce(v_actor_name, 'Owner'), 'actor_id', v_actor,
        'at', to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'action', 'appointment_price.changed', 'reason', 'Central Financeira',
        'changes', jsonb_build_array(jsonb_build_object(
          'table', 'appointment_service_prices', 'id', v_offering.id,
          'before', case when v_before is null then null else jsonb_build_object('amount_cents', v_before.amount_cents, 'currency', v_before.currency, 'active', v_before.active) end,
          'after', jsonb_build_object('amount_cents', v_after.amount_cents, 'currency', v_after.currency, 'active', v_after.active)
        ))
      ), clock_timestamp());
  end if;

  return jsonb_build_object('offering_id', v_after.offering_id, 'amount_cents', v_after.amount_cents,
    'currency', v_after.currency, 'active', v_after.active, 'updated_at', v_after.updated_at);
end;
$$;

create or replace function public.admin_set_pay_offering_policy(p_offering_id text, p_enabled boolean, p_require_prepayment boolean default true)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_actor uuid := (select auth.uid()); v_before public.pay_offering_policies; v_after public.pay_offering_policies;
  v_offer public.op_records; v_audit_id text := gen_random_uuid()::text; v_actor_name text;
begin
  if not public.course_payment_is_owner() then raise exception 'Somente o Owner administra pagamentos por oferta.' using errcode='42501'; end if;
  if p_offering_id is null or p_enabled is null or p_require_prepayment is null then raise exception 'Politica de pagamento invalida.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('pay-offering:' || btrim(p_offering_id), 0));
  select * into v_offer from public.op_records where collection='activity_offerings' and id=btrim(p_offering_id);
  if not found then raise exception 'Oferta nao encontrada.' using errcode='P0002'; end if;
  if p_enabled and not coalesce((v_offer.document->>'active')::boolean,true) then
    raise exception 'Oferta inativa nao pode habilitar pagamentos.' using errcode='22023';
  end if;
  if public.pay_admin_offering_is_test(v_offer.document, (select document from public.op_records where collection='profiles' and id=v_offer.document->>'professional_id')) then
    raise exception 'Oferta de teste ou demonstracao nao pode receber pagamentos.' using errcode='22023';
  end if;
  if p_enabled and not exists(select 1 from public.appointment_service_prices where offering_id=v_offer.id and active) then
    raise exception 'Ative um preco antes de habilitar pagamentos.' using errcode='22023';
  end if;
  select * into v_before from public.pay_offering_policies where offering_id=v_offer.id for update;
  insert into public.pay_offering_policies(offering_id,enabled,require_prepayment,updated_by)
  values(v_offer.id,p_enabled,p_require_prepayment,v_actor)
  on conflict(offering_id) do update set enabled=excluded.enabled,require_prepayment=excluded.require_prepayment,updated_by=excluded.updated_by,updated_at=now()
  returning * into v_after;
  if v_before is null or (v_before.enabled,v_before.require_prepayment) is distinct from (v_after.enabled,v_after.require_prepayment) then
    select coalesce(nullif(btrim(name),''),'Owner') into v_actor_name from public.users where id=v_actor;
    insert into public.op_records(collection,id,document,updated_at) values('audit_events',v_audit_id,jsonb_build_object(
      'id',v_audit_id,'actor',coalesce(v_actor_name,'Owner'),'actor_id',v_actor,'at',to_char(clock_timestamp() at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'action',case when p_enabled then 'pay_offering.enabled' else 'pay_offering.disabled' end,'reason','Central Financeira',
      'changes',jsonb_build_array(jsonb_build_object('table','pay_offering_policies','id',v_offer.id,'before',case when v_before is null then null else to_jsonb(v_before) - 'updated_by' end,'after',to_jsonb(v_after) - 'updated_by'))),clock_timestamp());
  end if;
  return jsonb_build_object('offering_id',v_after.offering_id,'enabled',v_after.enabled,'require_prepayment',v_after.require_prepayment);
end;
$$;

-- Reserva de horario: corpo anterior, sem a releitura da chave depois do lock. Reverter faz voltar o
-- PT409 enganoso no duplo clique concorrente; os dados seguem corretos nos dois casos.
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

drop function if exists public.pay_offering_is_appointment(text);

commit;
