-- ATEND-01: ativar/desativar atendimento pela Central, somente pelo Owner, sem apagar nada.
--
-- Nao altera precos, politicas, PAY-01..PAY-11, charges_enabled, cron nem segredos.
-- 1) Mudar `active` de uma oferta cuja atividade e do tipo "appointment" exige o Owner ativo.
--    Contextos sem usuario autenticado (migracao, manutencao) seguem permitidos.
--    Criar a oferta (insert) e editar outros campos nao sao afetados.
-- 2) Desativar e reversivel e nao cancela nada: horarios disponiveis ficam ocultos (as RPCs ja exigem oferta ativa),
--    consultas confirmadas, pedidos, pagamentos e auditoria permanecem.
-- 3) Oferta desativada nao recebe NOVA cobranca por nenhum caminho (piloto ou normal). Pagamento ja criado
--    continua recuperavel, pois a PAY-01 devolve o existente antes de qualquer insert.

create function public.appointment_offering_active_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_kind text;
begin
  if coalesce((old.document ->> 'active')::boolean, true) is not distinct from coalesce((new.document ->> 'active')::boolean, true) then
    return new;
  end if;
  select d.document ->> 'kind' into v_kind from public.op_records d
   where d.collection = 'activity_definitions' and d.id = new.document ->> 'definition_id';
  if v_kind is distinct from 'appointment' then return new; end if;
  if (select auth.uid()) is not null and not public.course_payment_is_owner() then
    raise exception 'Somente o Owner ativa ou desativa atendimentos.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.appointment_offering_active_guard() from public, anon, authenticated;

create trigger appointment_offering_active_guard before update on public.op_records
for each row when (old.collection = 'activity_offerings' and new.collection = 'activity_offerings')
execute function public.appointment_offering_active_guard();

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
