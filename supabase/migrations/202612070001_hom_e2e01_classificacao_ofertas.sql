-- HOM-E2E-01: classificacao das ofertas na Central Financeira. NAO APLICADA.
--
-- Problema 1 (vazamento de categoria): admin_list_appointment_service_prices listava TODA oferta ativa, sem
-- olhar o tipo da definicao. Por isso "Curso de Meditacao Potala" aparecia em "Precos dos atendimentos" ao lado
-- dos atendimentos reais. Nenhum dado financeiro errado foi criado: nenhuma oferta de curso tem linha em
-- appointment_service_prices nem em pay_offering_policies. O defeito era de exibicao, e abria a porta para o
-- Owner definir preco de atendimento sobre uma turma de curso.
--   Correcao: a lista passa a exigir definicao com kind = 'appointment', o mesmo critério que
--   list_appointment_offerings ja usava. Em producao isso retira exatamente as 5 ofertas de curso e mantem
--   as 7 ofertas de atendimento.
--
-- Problema 2 (interface sem motivo): admin_list_course_pix devolvia por turma apenas title, published,
-- price_cents e enabled. A tela nao tinha como saber que admin_set_course_pix_policy tambem exige turma ABERTA
-- no catalogo (aula futura e vagas) e recusa turma de teste, entao oferecia "Habilitar Pix nesta turma" para
-- turmas que o servidor jamais aceitaria, sem explicar nada.
--   Correcao: cada politica passa a trazer 'eligible' e 'blocker', calculados com as MESMAS regras de
--   admin_set_course_pix_policy, para a tela desabilitar e dizer o motivo. Nenhuma regra e afrouxada: a
--   validacao do servidor continua inteira e e ela que decide.
--
-- Problema 3 (gravacao sem categoria): admin_set_appointment_service_price e admin_set_pay_offering_policy
-- validavam Owner, oferta ativa, profissional elegivel e demonstracao, mas NUNCA o tipo da definicao. O Owner
-- conseguia, pela Central, gravar preco de atendimento e politica de pre-pagamento sobre uma turma de curso:
-- a oferta 0f156ad1 ("Curso de Meditacao Potala") passava em todas as checagens existentes. Filtrar somente a
-- leitura (problema 1) escondia o botao, mas a RPC continuava aceitando a chamada direta.
--   Correcao: pay_offering_is_appointment() decide pela estrutura oficial do cadastro (kind da definicao) e
--   guarda as duas gravacoes. A elegibilidade multiprofissional da MP-02 e o fluxo de cursos ficam intactos.
--
-- Problema 4 (elegibilidades misturadas): 'open_in_catalog' tratava junto duas perguntas diferentes. Uma turma
-- ESGOTADA continua em list_public_courses e admin_set_course_pix_policy a aceita — alunos ja inscritos ainda
-- podem pagar —, mas a mensagem dizia "sem vagas", o que faria o Owner acreditar que o recebimento estava
-- bloqueado. A lista passa a trazer 'availability' e 'spots_left' em separado, e o motivo nomeia apenas o que
-- de fato impede habilitar: ausencia de aula futura.
--
-- Problema 5 (idempotencia sob concorrencia real): em submit_appointment_slot_request a leitura idempotente
-- por idempotency_key acontece ANTES do `for update` no horario. Com duas conexoes de verdade, a segunda
-- sessao le a chave quando a primeira ainda nao confirmou (nada encontrado), espera no lock do horario e,
-- ao prosseguir, ve status 'held' e recusa com PT409 'Horario nao esta mais disponivel' — mesmo sendo a
-- REPETICAO da propria reserva que acabou de dar certo. Para o cliente, um duplo clique mostra falha numa
-- reserva bem-sucedida. Os dados ficam corretos (um pedido so); o que se perde e a resposta idempotente.
--   Nenhum teste em PGlite podia pegar isso: PGlite abre uma conexao e serializa as chamadas. O defeito
--   apareceu em scripts/hom-e2e01-slot-concorrencia-postgres.mjs, com duas conexoes reais.
--   Correcao: com o horario ja travado, reler a chave antes de recusar. Se o pedido desta chave, deste
--   cliente e deste horario existe, devolve-o como repeticao. Em READ COMMITTED a releitura apos o lock ve
--   o commit da outra sessao. Nada mais do corpo muda, e a recusa legitima (horario de outra pessoa,
--   vencido ou inexistente) continua PT409.
--
-- Nao altera preco, politica, estado financeiro, cobranca, matricula, cadastro ou LiveKit. As duas listas sao
-- somente leitura; as duas gravacoes apenas ganham uma recusa a mais, sem mudar o que ja era aceito.
-- Reversao: supabase/rollbacks/202612070001_rollback_hom_e2e01_classificacao_ofertas.sql

begin;

do $$
begin
  if to_regprocedure('public.admin_list_appointment_service_prices()') is null
     or to_regprocedure('public.admin_list_course_pix()') is null
     or to_regprocedure('public.list_public_courses()') is null
     or to_regprocedure('public.pay_admin_offering_is_test(jsonb,jsonb)') is null then
    raise exception 'hom-e2e01: pre-requisitos ausentes (PAY-10, PAY-11 e course_pix)';
  end if;
end;
$$;

-- 0) Categoria oficial da oferta, pelo kind da definicao e nunca pelo titulo.
--    Criterio POSITIVO: a oferta precisa ter definicao com kind = 'appointment'. E o mesmo criterio de
--    list_appointment_offerings e list_appointment_selection, entao o Owner precifica exatamente o que o
--    Cliente pode agendar, e qualquer outra categoria — course, workshop, lecture, event, cultural, ou
--    qualquer kind futuro ainda nao previsto — fica fora por construcao, sem lista de exclusao a manter.
--    Cadastro incompleto (sem definition_id, ou apontando definicao inexistente) tambem fica fora: uma
--    categoria financeira indefinida nao e base legitima para preco nem para politica de pre-pagamento.
--    Levantamento em producao (04/12): das 13 ofertas existentes, 8 sao appointment e 5 course. NENHUMA
--    sem definicao, NENHUMA com kind desconhecido. Preco existe em 2 ofertas e politica em 1, todas
--    appointment. Logo a regra positiva nao retira nada legitimo que exista hoje.
create or replace function public.pay_offering_is_appointment(p_offering_id text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from public.op_records o
      join public.op_records d on d.collection = 'activity_definitions'
       and d.id = nullif(btrim(o.document ->> 'definition_id'), '')
     where o.collection = 'activity_offerings'
       and o.id = nullif(btrim(p_offering_id), '')
       and d.document ->> 'kind' = 'appointment'
  )
$$;
revoke all on function public.pay_offering_is_appointment(text) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.pay_offering_is_appointment(text) to service_role';
  end if;
end $$;

-- 1) Precos dos atendimentos: so ofertas cuja definicao e de atendimento.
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
  from public.op_records o
  -- A categoria vem da estrutura oficial do cadastro (kind da definicao), nunca do titulo.
  join public.op_records d on d.collection='activity_definitions' and d.id=nullif(btrim(o.document->>'definition_id'),'')
   and d.document->>'kind'='appointment'
  left join public.op_records p on p.collection='profiles' and p.id=nullif(btrim(o.document->>'professional_id'),'')
  left join public.appointment_service_prices sp on sp.offering_id=o.id left join public.pay_offering_policies po on po.offering_id=o.id
  where o.collection='activity_offerings' and coalesce((o.document->>'active')::boolean,true);
  return v_result;
end;
$$;

-- 2) Pix dos cursos: cada turma diz se pode habilitar e, quando nao, por que.
create or replace function public.admin_list_course_pix() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.course_payment_is_owner() then raise exception 'Somente o Owner consulta o Pix dos cursos.' using errcode='42501'; end if;
  return jsonb_build_object(
    'policies',coalesce((
      with catalogo as (
        -- MESMO criterio de admin_set_course_pix_policy: estar em list_public_courses com preco positivo.
        -- Turma ESGOTADA continua aqui, e continua podendo habilitar Pix: alunos ja inscritos ainda pagam.
        -- 'availability' e 'spots_left' viajam em separado, para a tela distinguir esgotado de inelegivel.
        select c->>'id' as id, c->>'availability' as availability,
               case when jsonb_typeof(c->'spots_left') = 'number' then (c->>'spots_left')::integer end as spots_left
          from jsonb_array_elements(public.list_public_courses()) c
         where (c->>'price_cents') ~ '^[1-9][0-9]{0,8}$'
      ), turmas as (
        select o.id,
               coalesce(o.document->>'title',d.document->>'title') as title,
               coalesce((o.document->>'published')::boolean,false) as published,
               case when (o.document->>'price_cents') ~ '^[0-9]{1,9}$' then (o.document->>'price_cents')::integer
                    when (d.document->>'price_cents') ~ '^[0-9]{1,9}$' then (d.document->>'price_cents')::integer end as price_cents,
               coalesce(pol.enabled,false) as enabled,
               -- Condicoes booleanas explicitas: titulo nulo nao deve virar NULL silencioso no case.
               (coalesce(o.document->>'title','') ~* '(teste|demo|demonstra)'
                or coalesce(d.document->>'title','') ~* '(teste|demo|demonstra)') as test_or_demo,
               exists (select 1 from catalogo c where c.id=o.id) as open_in_catalog,
               (select c.availability from catalogo c where c.id=o.id) as availability,
               (select c.spots_left from catalogo c where c.id=o.id) as spots_left
          from public.op_records o
          join public.op_records d on d.collection='activity_definitions' and d.id=o.document->>'definition_id'
          left join public.course_pix_policies pol on pol.offering_id=o.id
         where o.collection='activity_offerings' and d.document->>'kind' in ('course','workshop','lecture','event','cultural')
      )
      select jsonb_agg(jsonb_build_object(
        'offering_id',t.id,'title',t.title,'published',t.published,'price_cents',t.price_cents,'enabled',t.enabled,
        'test_or_demo',t.test_or_demo,'open_in_catalog',t.open_in_catalog,
        -- Informativos, nunca impedimento: turma esgotada segue elegivel para habilitar o Pix.
        'availability',t.availability,'spots_left',t.spots_left,
        -- Mesmas regras de admin_set_course_pix_policy, na mesma ordem de prioridade. 'enabled' primeiro:
        -- quem ja esta habilitado sempre pode ser DESativado, qualquer que seja o estado da turma.
        'eligible',t.enabled or (not t.test_or_demo and t.published and coalesce(t.price_cents,0) > 0 and t.open_in_catalog),
        'blocker',case
          when t.enabled then null
          when t.test_or_demo then 'Turma de teste ou demonstração: o Pix não pode ser habilitado.'
          when not t.published then 'Turma não publicada: publique a turma antes de habilitar o Pix.'
          when t.price_cents is null then 'Turma sem preço definido: defina o valor do curso.'
          when t.price_cents = 0 then 'Turma gratuita: não há cobrança para habilitar.'
          when not t.open_in_catalog then 'Turma sem aula futura: ela não está aberta no catálogo.'
          else null end)
        order by t.id) from turmas t), '[]'::jsonb),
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

-- 3) Gravacoes: a categoria passa a ser exigida. Os corpos vigentes (FIN-UX-01 e PAY-11) sao preservados
--    integralmente; a unica mudanca e a recusa de oferta que nao e de atendimento. Nada que ja era aceito
--    passa a ser recusado alem disso.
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
  -- HOM-E2E-01: preco de ATENDIMENTO exige oferta de atendimento, pela categoria oficial do cadastro.
  -- A guarda vem DEPOIS da busca de proposito: oferta inexistente ou inativa continua devolvendo P0002,
  -- que e mais informativo e e o contrato que a Central ja trata.
  if not public.pay_offering_is_appointment(v_offering.id) then
    raise exception 'Esta oferta nao e de atendimento: confira a atividade do cadastro.' using errcode = '22023';
  end if;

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
  -- HOM-E2E-01: politica de pre-pagamento de ATENDIMENTO exige oferta de atendimento. Depois da busca,
  -- para oferta inexistente continuar em P0002.
  if not public.pay_offering_is_appointment(v_offer.id) then
    raise exception 'Esta oferta nao e de atendimento: confira a atividade do cadastro.' using errcode='22023';
  end if;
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

-- 4) Idempotencia da reserva sob concorrencia real. Mesmo corpo vigente da MP-02, com a releitura da
--    chave depois do lock do horario. Assinatura, privilegios e demais recusas inalterados.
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

commit;
