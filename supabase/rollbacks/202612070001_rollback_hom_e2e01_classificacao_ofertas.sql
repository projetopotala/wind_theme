-- HOM-E2E-01: reversao da migration 202612070001. NAO APLICADA.
-- Devolve admin_list_appointment_service_prices e admin_list_course_pix aos textos anteriores
-- (PAY-11 e 202612060001). Nao apaga nem altera dados: as duas funcoes sao somente leitura.
--
-- ATENCAO: reverter faz voltar o vazamento de categoria (ofertas de curso em "Precos dos atendimentos")
-- e a tela volta a oferecer "Habilitar Pix nesta turma" sem motivo para turmas que o servidor recusa.
-- A validacao do servidor em admin_set_course_pix_policy permanece intacta nos dois casos.

begin;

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

commit;
