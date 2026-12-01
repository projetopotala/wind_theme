-- Pedido público de cadastro de profissional, com o plano escolhido.
-- Entra em site_interests. Não cria perfil, não publica e não cobra.

begin;

alter table public.site_interests
  drop constraint if exists site_interests_kind_check;

alter table public.site_interests
  add constraint site_interests_kind_check
  check (kind in ('curso', 'experiencia-cultural', 'retorno-recepcao', 'cadastro-profissional'));

alter table public.site_interests
  add constraint site_interests_cadastro_profissional_plan_check
  check (
    kind <> 'cadastro-profissional'
    or coalesce(details ->> 'plano_id', '') in ('base', 'vitrine', 'destaque')
  );

drop policy if exists "visitante envia interesse" on public.site_interests;
create policy "visitante envia interesse" on public.site_interests
  for insert to anon, authenticated
  with check (
    kind in ('curso', 'experiencia-cultural', 'retorno-recepcao')
    or (
      kind = 'cadastro-profissional'
      and coalesce(details ->> 'plano_id', '') in ('base', 'vitrine', 'destaque')
    )
  );

commit;
