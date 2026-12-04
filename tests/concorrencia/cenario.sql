-- Cenario de atendimento: oferta ativa de atendimento, profissional elegivel, preco oficial e horario futuro.
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-0000000000f1','owner@e2e.test'),
 ('00000000-0000-0000-0000-0000000000a1','clientea@e2e.test'),
 ('00000000-0000-0000-0000-0000000000b1','clienteb@e2e.test');
insert into public.users(id,role,name,email,active) values ('00000000-0000-0000-0000-0000000000f1','owner','Owner','owner@e2e.test',true);
insert into public.op_records(collection,id,document) values
 ('profiles','prof-e2e',jsonb_build_object('id','prof-e2e','display_name','Profissional E2E','email','prof@e2e.test','active',true,'published',true,'roles',jsonb_build_array('professional'))),
 ('activity_definitions','def-e2e',jsonb_build_object('id','def-e2e','kind','appointment','title','Atendimento E2E')),
 ('activity_offerings','of-e2e',jsonb_build_object('id','of-e2e','title','Atendimento E2E','definition_id','def-e2e','professional_id','prof-e2e','mode','online','active',true,'published',true));
insert into public.appointment_service_prices(offering_id,amount_cents,active) values ('of-e2e',10000,true);

-- Um unico horario publicado, 3 dias a frente: e ele que os dois clientes vao disputar.
create table t_ids(nome text primary key, valor text);
with s as (
  insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,status,created_by)
  values ('of-e2e','prof-e2e', date_trunc('hour', now()) + interval '3 days', date_trunc('hour', now()) + interval '3 days 1 hour','available','00000000-0000-0000-0000-0000000000f1')
  returning id
)
insert into t_ids select 'slot', s.id::text from s;
