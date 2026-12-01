-- Remove o tipo de interesse do cadastro de profissional somente enquanto
-- nenhum pedido desse tipo existir. Pedidos reais nunca são apagados pelo
-- rollback: primeiro devem ser preservados por um procedimento específico.

begin;

do $$
begin
  if exists (
    select 1
    from public.site_interests
    where kind = 'cadastro-profissional'
  ) then
    raise exception 'rollback interrompido: existem pedidos de cadastro profissional';
  end if;
end $$;

alter table public.site_interests
  drop constraint if exists site_interests_cadastro_profissional_plan_check;

alter table public.site_interests drop constraint if exists site_interests_kind_check;

alter table public.site_interests
  add constraint site_interests_kind_check
  check (kind in ('curso', 'experiencia-cultural', 'retorno-recepcao'));

drop policy if exists "visitante envia interesse" on public.site_interests;
create policy "visitante envia interesse" on public.site_interests
  for insert to anon, authenticated
  with check (kind in ('curso', 'experiencia-cultural', 'retorno-recepcao'));

commit;
