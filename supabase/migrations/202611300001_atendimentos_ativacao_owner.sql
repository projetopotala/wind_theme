-- ATEND-01: ativar/desativar atendimento pela Central, somente pelo Owner, sem apagar nada.
--
-- Nao altera precos, politicas, PAY-01..PAY-11, charges_enabled, cron nem segredos.
-- 1) Mudar `active`, trocar a atividade ou apagar uma oferta do tipo "appointment" exige o Owner ativo (e o mesmo vale
--    para trocar o tipo ou apagar a atividade "appointment", para nao haver contorno em dois passos).
--    Sem usuario autenticado (auth.uid() nulo) so passa a manutencao explicitamente privilegiada: service_role,
--    postgres/supabase_admin (migracao, cron, SQL de manutencao). Qualquer outro papel (anon, authenticated, ...) e
--    recusado: a ausencia de auth.uid() nao e autorizacao para papeis comuns.
--    Criar a oferta (insert) e editar outros campos nao sao afetados.
-- 2) Desativar e reversivel e nao cancela nada: horarios disponiveis ficam ocultos (as RPCs ja exigem oferta ativa),
--    consultas confirmadas, pedidos, pagamentos e auditoria permanecem.
-- 3) Oferta desativada nao recebe NOVA cobranca por nenhum caminho (piloto ou normal). Pagamento ja criado
--    continua recuperavel, pois a PAY-01 devolve o existente antes de qualquer insert.

-- Tipo ("kind") da atividade de uma oferta; null quando a atividade nao existe.
create function public.appointment_offering_kind(p_definition_id text) returns text
language sql stable security definer set search_path = '' as $$
  select d.document ->> 'kind' from public.op_records d
   where d.collection = 'activity_definitions' and d.id = p_definition_id
$$;
revoke all on function public.appointment_offering_kind(text) from public, anon, authenticated;

-- Usuario autenticado que nao seja o Owner ativo e recusado. Sem usuario so passa manutencao privilegiada identificada
-- pelo papel da sessao (`role`, definido pelo SET ROLE do PostgREST) e, quando nao ha SET ROLE, pelo login da sessao.
create function public.appointment_require_owner() returns void
language plpgsql security definer set search_path = '' as $$
declare v_role text := coalesce(nullif(current_setting('role', true), ''), 'none');
begin
  if (select auth.uid()) is not null then
    if not public.course_payment_is_owner() then
      raise exception 'Somente o Owner ativa ou desativa atendimentos.' using errcode = '42501';
    end if;
    return;
  end if;
  if v_role in ('service_role', 'postgres', 'supabase_admin')
     or (v_role = 'none' and session_user in ('postgres', 'supabase_admin')) then
    return;
  end if;
  raise exception 'Somente o Owner ativa ou desativa atendimentos.' using errcode = '42501';
end;
$$;
revoke all on function public.appointment_require_owner() from public, anon, authenticated;

-- Oferta de atendimento: mudar `active`, trocar a atividade a que pertence ou apagar exige o Owner.
-- Trocar/apagar a atividade entra aqui porque, sem isso, o admin esconderia o tipo "appointment" para contornar a guarda.
create function public.appointment_offering_active_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_old text; v_new text;
begin
  v_old := public.appointment_offering_kind(old.document ->> 'definition_id');
  if tg_op = 'DELETE' then
    if v_old = 'appointment' then perform public.appointment_require_owner(); end if;
    return old;
  end if;
  v_new := public.appointment_offering_kind(new.document ->> 'definition_id');
  if coalesce((old.document ->> 'active')::boolean, true) is not distinct from coalesce((new.document ->> 'active')::boolean, true)
     and (old.document ->> 'definition_id') is not distinct from (new.document ->> 'definition_id')
     and new.collection = old.collection then
    return new;
  end if;
  if v_old = 'appointment' or v_new = 'appointment' then perform public.appointment_require_owner(); end if;
  return new;
end;
$$;
revoke all on function public.appointment_offering_active_guard() from public, anon, authenticated;

create trigger appointment_offering_active_guard before update or delete on public.op_records
for each row when (old.collection = 'activity_offerings')
execute function public.appointment_offering_active_guard();

-- Atividade do tipo atendimento: trocar o tipo ou apagar exige o Owner (editar titulo/duracao continua livre).
create function public.appointment_definition_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.document ->> 'kind' = 'appointment' then perform public.appointment_require_owner(); end if;
    return old;
  end if;
  if (old.document ->> 'kind') is distinct from (new.document ->> 'kind')
     and 'appointment' in (coalesce(old.document ->> 'kind', ''), coalesce(new.document ->> 'kind', '')) then
    perform public.appointment_require_owner();
  end if;
  return new;
end;
$$;
revoke all on function public.appointment_definition_guard() from public, anon, authenticated;

create trigger appointment_definition_guard before update or delete on public.op_records
for each row when (old.collection = 'activity_definitions')
execute function public.appointment_definition_guard();

create function public.appointment_payment_offering_active_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.op_records o
              where o.collection = 'activity_offerings' and o.id = new.offering_id
                and not coalesce((o.document ->> 'active')::boolean, true)) then
    raise exception 'Atendimento desativado: novas cobrancas estao bloqueadas.' using errcode = 'PT503';
  end if;
  return new;
end;
$$;
revoke all on function public.appointment_payment_offering_active_guard() from public, anon, authenticated;

create trigger appointment_payment_offering_active_guard before insert on public.appointment_payments
for each row execute function public.appointment_payment_offering_active_guard();
