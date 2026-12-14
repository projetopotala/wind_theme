-- Pedido público de cadastro de profissional, com o plano escolhido.
-- Entra em site_interests. Não cria perfil, não publica e não cobra.

begin;

-- CORRECAO (CI): a constraint existente e 'kind = ANY (ARRAY[...])' - o pg_get_constraintdef nao contem 'in', entao o bloco anterior
-- nunca a encontrava e o ADD falhava com 'already exists'. O nome e fixo (site_interests_kind_check): basta dropar por nome.
alter table public.site_interests
  drop constraint if exists site_interests_kind_check;

alter table public.site_interests
  add constraint site_interests_kind_check
  check (kind in ('curso', 'experiencia-cultural', 'retorno-recepcao', 'cadastro-profissional'));

drop policy if exists "visitante envia interesse" on public.site_interests;
create policy "visitante envia interesse" on public.site_interests
  for insert to anon, authenticated
  with check (kind in ('curso', 'experiencia-cultural', 'retorno-recepcao', 'cadastro-profissional'));

commit;
