-- Remove o tipo de interesse do cadastro de profissional.
-- Apaga os pedidos desse tipo: o check antigo não os aceita.

begin;

delete from public.site_interests where kind = 'cadastro-profissional';

alter table public.site_interests drop constraint if exists site_interests_kind_check;

alter table public.site_interests
  add constraint site_interests_kind_check
  check (kind in ('curso', 'experiencia-cultural', 'retorno-recepcao'));

drop policy if exists "visitante envia interesse" on public.site_interests;
create policy "visitante envia interesse" on public.site_interests
  for insert to anon, authenticated
  with check (kind in ('curso', 'experiencia-cultural', 'retorno-recepcao'));

commit;
