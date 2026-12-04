begin;
do $$ begin
  if exists(select 1 from public.course_pix_payments)
     or exists(select 1 from public.course_pix_events) then
    raise exception 'rollback bloqueado: existem tentativas ou eventos Pix de cursos que exigem preservacao';
  end if;
end $$;
drop function if exists public.admin_set_course_pix_policy(text,boolean);
drop function if exists public.admin_list_course_pix_events(uuid);
drop function if exists public.admin_list_course_pix();
drop trigger if exists course_pix_guard_manual_receipt on public.course_enrollment_payments;
drop function if exists public.course_pix_guard_manual_receipt();
drop trigger if exists course_pix_guard_enrollment_cancel on public.course_enrollment_requests;
drop function if exists public.course_pix_guard_enrollment_cancel();
drop function if exists public.my_course_enrollment_requests();
drop function if exists public.course_pix_apply_event(text,text,text,text,integer,text);
drop function if exists public.course_pix_fail(uuid,text);
drop function if exists public.course_pix_note_reconcile(uuid,boolean,text);
drop function if exists public.course_pix_list_reconcilable(integer);
drop function if exists public.course_pix_owns_provider(text);
drop function if exists public.course_pix_register(uuid,text,text,timestamptz);
drop function if exists public.course_pix_prepare(uuid,uuid,uuid);
drop function if exists public.course_pix_json(public.course_pix_payments,boolean);
drop trigger if exists course_pix_insert_guard on public.course_pix_payments;
drop function if exists public.course_pix_insert_guard();
drop function if exists public.course_pix_allowed(text);
drop table if exists public.course_pix_events;
drop table if exists public.course_pix_payments;
drop table if exists public.course_pix_policies;
create or replace function public.my_course_enrollment_requests()
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',r.id,'status',r.status,'price_cents',r.price_cents,'created_at',r.created_at,'updated_at',r.updated_at,
    'offering_id',r.offering_id,'course_title',left(coalesce(nullif(btrim(d.document->>'title'),''),nullif(btrim(o.document->>'title'),''),'Curso'),160),
    'mode',case when o.document->>'mode'='online' then 'online' else 'presencial' end,
    'next_session_at',(select min((s.document->>'starts_at')::timestamptz) from public.op_records s
      where s.collection='schedule_items' and s.document->>'offering_id'=r.offering_id
        and coalesce(s.document->>'status','booked')='booked' and (s.document->>'ends_at')::timestamptz>now())
  ) order by r.created_at desc),'[]'::jsonb)
  from public.course_enrollment_requests r
  left join public.op_records o on o.collection='activity_offerings' and o.id=r.offering_id
  left join public.op_records d on d.collection='activity_definitions' and d.id=r.course_id
  where r.user_id=(select auth.uid())
$$;
revoke all on function public.my_course_enrollment_requests() from public,anon,authenticated;
grant execute on function public.my_course_enrollment_requests() to authenticated;
commit;
