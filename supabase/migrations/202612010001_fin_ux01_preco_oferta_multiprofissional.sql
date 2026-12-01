-- FIN-UX-01 (PR A): preco oficial tambem para ofertas MULTIPROFISSIONAIS.
--
-- Mudanca minima em admin_set_appointment_service_price (PAY-10): so a regra "a oferta tem profissional elegivel".
--   * Oferta LEGADA (document.professional_id preenchido): regra ANTERIOR, identica (profissional fixo ativo, publicado,
--     com papel professional; oferta de teste/demo continua recusada).
--   * Oferta MULTIPROFISSIONAL (sem professional_id): exige ao menos UM vinculo ativo em offering_professionals que a regra
--     da MP-02 (appointment_professional_authorized, require_published = true) autorize e que nao seja profissional de
--     teste/demo. Sem isso, recusa com a MESMA mensagem e codigo de antes (22023).
-- Preservado sem alteracao: assinatura, retorno, Owner-only (42501), valor inteiro > 0 e <= 99.999.999 (zero recusado),
-- oferta ativa obrigatoria, advisory lock por oferta, upsert atomico e auditoria appointment_price.changed.
-- NAO muda admin_list_appointment_service_prices (professional_eligible segue por professional_id) nem as politicas PAY:
-- habilitar Pix por oferta continua sendo outra acao do Owner, atras de charges_enabled (false). Sem preco real alterado.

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

revoke all on function public.admin_set_appointment_service_price(text, integer, boolean) from public, anon, authenticated;
grant execute on function public.admin_set_appointment_service_price(text, integer, boolean) to authenticated;
