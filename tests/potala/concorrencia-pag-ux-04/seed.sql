-- Dados 100% sinteticos para o teste de concorrencia da PAG-UX-04 (cluster PostgreSQL descartavel; nunca apontar para Supabase).
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-0000000000f1','owner@ux04.test'),
 ('00000000-0000-0000-0000-0000000000a1','a1@ux04.test'),
 ('00000000-0000-0000-0000-0000000000b1','b1@ux04.test');
insert into public.users(id,role,name,email,active) values ('00000000-0000-0000-0000-0000000000f1','owner','Owner','owner@ux04.test',true);
insert into public.op_records(collection,id,document) values
 ('profiles','ux-prof',jsonb_build_object('display_name','Profissional','active',true,'published',true,'roles',jsonb_build_array('professional'))),
 ('activity_definitions','ux-def',jsonb_build_object('id','ux-def','kind','appointment','title','Atendimento')),
 ('activity_offerings','ux-of',jsonb_build_object('title','Atendimento','definition_id','ux-def','active',true,'published',true,'mode','online','professional_id','ux-prof'));
insert into public.appointment_service_prices(offering_id,amount_cents,active) values ('ux-of',15000,true);
insert into public.pay_offering_policies(offering_id,enabled,require_prepayment,updated_by,updated_at)
 values ('ux-of',true,true,'00000000-0000-0000-0000-0000000000f1', now() - interval '10 days');
update public.pay_runtime_settings set charges_enabled = true;

-- R1 (2 h) e R2 (recem-criado; o roteiro o envelhece antes do cenario 2): pedidos recebidos, com horario reservado e sem cobranca (elegiveis para a varredura).
create temp table _ids(nome text, id uuid);
do $$
declare r uuid; s uuid; n int;
begin
  for n in 1..2 loop
    insert into public.appointment_requests(idempotency_key,service,modality,requester_name,contact_type,contact,preferred_date,preferred_period,requester_user_id,offering_id,created_at)
    values (gen_random_uuid(),'Atendimento','online','Cliente Teste','email','c'||n||'@ux04.test',current_date+3,'tarde','00000000-0000-0000-0000-0000000000a1','ux-of', case when n = 1 then now() - interval '2 hours' else now() end) returning id into r;
    insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,status,held_by_request_id,created_by)
    values ('ux-of','ux-prof', now() + make_interval(days => 2 + n), now() + make_interval(days => 2 + n) + interval '1 hour','held', r, '00000000-0000-0000-0000-0000000000f1') returning id into s;
    update public.appointment_requests set appointment_slot_id = s where id = r;
  end loop;
  -- S3: horario livre para os dois clientes disputarem.
  insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,created_by)
  values ('ux-of','ux-prof', now() + interval '9 days', now() + interval '9 days 1 hour','00000000-0000-0000-0000-0000000000f1');
end $$;
