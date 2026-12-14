-- Mural de Luz: intenções deixadas por visitantes, lidas pela equipe ANTES de aparecerem.
--
-- NÃO APLICADA: este arquivo só entra no banco com autorização expressa. Enquanto a
-- tabela não existir, o site não mostra o mural (a leitura falha e o bloco não é montado).
--
-- Regras:
--  * visitante só INSERE (nome e intenção); a situação nasce "pending" e ele não a escolhe;
--  * todos leem apenas o que a administração aprovou;
--  * só a administração lê tudo, aprova, recusa e apaga.

begin;

create table if not exists public.mural_messages (
  id uuid primary key default gen_random_uuid(),
  author_name text not null check (char_length(btrim(author_name)) between 1 and 40),
  intention text not null check (char_length(btrim(intention)) between 3 and 280),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create index if not exists mural_messages_status_created_idx
  on public.mural_messages (status, created_at desc);

alter table public.mural_messages enable row level security;
revoke all on table public.mural_messages from public, anon, authenticated;
grant insert (author_name, intention) on table public.mural_messages to anon, authenticated;
grant select (id, author_name, intention, status, created_at, reviewed_at) on table public.mural_messages to anon, authenticated;
grant update (status, reviewed_at) on table public.mural_messages to authenticated;
grant delete on table public.mural_messages to authenticated;

drop policy if exists "visitante deixa intencao" on public.mural_messages;
create policy "visitante deixa intencao" on public.mural_messages
  for insert to anon, authenticated
  with check (status = 'pending' and reviewed_at is null);

drop policy if exists "todos leem intencoes aprovadas" on public.mural_messages;
create policy "todos leem intencoes aprovadas" on public.mural_messages
  for select to anon, authenticated
  using (status = 'approved');

drop policy if exists "administracao le todas as intencoes" on public.mural_messages;
create policy "administracao le todas as intencoes" on public.mural_messages
  for select to authenticated
  using ((select public.is_portal_admin()));

drop policy if exists "administracao modera intencoes" on public.mural_messages;
create policy "administracao modera intencoes" on public.mural_messages
  for update to authenticated
  using ((select public.is_portal_admin()))
  with check ((select public.is_portal_admin()));

drop policy if exists "administracao apaga intencoes" on public.mural_messages;
create policy "administracao apaga intencoes" on public.mural_messages
  for delete to authenticated
  using ((select public.is_portal_admin()));

commit;
