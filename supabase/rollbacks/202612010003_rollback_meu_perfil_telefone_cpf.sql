-- Desfaz 202612010003_meu_perfil_telefone_cpf.sql.
-- PROTEGIDO: este rollback APAGA os telefones e CPFs ja informados (as colunas deixam de existir).
-- Por isso ele se recusa a rodar se houver qualquer valor guardado, a menos que quem executa confirme
-- de forma explicita, DEPOIS de ter feito e conferido o backup de public.profiles:
--
--   set potala.rollback_confirmado = 'sim';
--   (e so entao executar este arquivo, na mesma sessao)
--
-- Sem dados guardados, roda normalmente. Nome, cidade, frase e interesses nao sao tocados.
-- Alternativa que NAO perde dados (so remove as regras, mantem as colunas): ver o comentario no fim.

begin;

do $$
declare
  guardados integer;
begin
  select count(*) into guardados from public.profiles where phone is not null or cpf is not null;
  if guardados > 0 and coalesce(current_setting('potala.rollback_confirmado', true), '') <> 'sim' then
    raise exception 'Rollback recusado: % perfil(is) com telefone ou CPF guardado. Faca o backup de public.profiles e confirme com set potala.rollback_confirmado = ''sim''.', guardados;
  end if;
end $$;

alter table public.profiles drop constraint if exists profiles_phone_check;
alter table public.profiles drop constraint if exists profiles_cpf_check;
alter table public.profiles drop column if exists phone;
alter table public.profiles drop column if exists cpf;
drop function if exists public.cpf_valido(text);

commit;

-- Alternativa sem perda de dados (nao faz parte da execucao acima):
--   alter table public.profiles drop constraint if exists profiles_phone_check;
--   alter table public.profiles drop constraint if exists profiles_cpf_check;
-- Os valores continuam guardados e protegidos pela RLS; a tela volta a funcionar normalmente.
