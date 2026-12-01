-- Desfaz 202612010003_meu_perfil_telefone_cpf.sql.
-- ATENCAO: apaga os telefones e CPFs ja informados pelas pessoas (as colunas deixam de existir).
-- Nome, cidade, frase e interesses nao sao tocados.

begin;

alter table public.profiles drop constraint if exists profiles_phone_check;
alter table public.profiles drop constraint if exists profiles_cpf_check;
alter table public.profiles drop column if exists phone;
alter table public.profiles drop column if exists cpf;
drop function if exists public.cpf_valido(text);

commit;
