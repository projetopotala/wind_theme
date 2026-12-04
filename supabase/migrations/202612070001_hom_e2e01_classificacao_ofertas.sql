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
-- Nao altera preco, politica, estado financeiro, cobranca, matricula, cadastro ou LiveKit. Somente leitura.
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
      with abertas as (
        -- Turma aberta no catalogo: publicada, com aula futura, com vaga e com preco positivo.
        select c->>'id' as id from jsonb_array_elements(public.list_public_courses()) c
         where (c->>'price_cents') ~ '^[1-9][0-9]{0,8}$'
      ), turmas as (
        select o.id,
               coalesce(o.document->>'title',d.document->>'title') as title,
               coalesce((o.document->>'published')::boolean,false) as published,
               case when (o.document->>'price_cents') ~ '^[0-9]{1,9}$' then (o.document->>'price_cents')::integer
                    when (d.document->>'price_cents') ~ '^[0-9]{1,9}$' then (d.document->>'price_cents')::integer end as price_cents,
               coalesce(pol.enabled,false) as enabled,
               ((o.document->>'title') ~* '(teste|demo|demonstra)' or (d.document->>'title') ~* '(teste|demo|demonstra)') as test_or_demo,
               exists (select 1 from abertas a where a.id=o.id) as open_in_catalog
          from public.op_records o
          join public.op_records d on d.collection='activity_definitions' and d.id=o.document->>'definition_id'
          left join public.course_pix_policies pol on pol.offering_id=o.id
         where o.collection='activity_offerings' and d.document->>'kind' in ('course','workshop','lecture','event','cultural')
      )
      select jsonb_agg(jsonb_build_object(
        'offering_id',t.id,'title',t.title,'published',t.published,'price_cents',t.price_cents,'enabled',t.enabled,
        'test_or_demo',t.test_or_demo,'open_in_catalog',t.open_in_catalog,
        -- Mesmas regras de admin_set_course_pix_policy, na mesma ordem de prioridade.
        'eligible',t.enabled or (not t.test_or_demo and t.published and coalesce(t.price_cents,0) > 0 and t.open_in_catalog),
        'blocker',case
          when t.enabled then null
          when t.test_or_demo then 'Turma de teste ou demonstração: o Pix não pode ser habilitado.'
          when not t.published then 'Turma não publicada: publique a turma antes de habilitar o Pix.'
          when t.price_cents is null then 'Turma sem preço definido: defina o valor do curso.'
          when t.price_cents = 0 then 'Turma gratuita: não há cobrança para habilitar.'
          when not t.open_in_catalog then 'Turma sem aula futura ou sem vagas: ela não está aberta no catálogo.'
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

commit;
