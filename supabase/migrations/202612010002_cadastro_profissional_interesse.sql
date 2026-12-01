-- Pedido público de cadastro de profissional, com o plano escolhido.
-- Entra em site_interests. Não cria perfil, não publica e não cobra.

begin;

do $$
declare
  nome text;
begin
  select c.conname into nome
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public'
    and t.relname = 'site_interests'
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%kind%in%';
  if nome is not null then
    execute format('alter table public.site_interests drop constraint %I', nome);
  end if;
end $$;

alter table public.site_interests
  add constraint site_interests_kind_check
  check (kind in ('curso', 'experiencia-cultural', 'retorno-recepcao', 'cadastro-profissional'));

drop policy if exists "visitante envia interesse" on public.site_interests;
create policy "visitante envia interesse" on public.site_interests
  for insert to anon, authenticated
  with check (kind in ('curso', 'experiencia-cultural', 'retorno-recepcao', 'cadastro-profissional'));

commit;
