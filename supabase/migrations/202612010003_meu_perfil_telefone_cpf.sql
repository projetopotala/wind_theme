-- MEU PERFIL: telefone e CPF opcionais, da propria pessoa.
--
-- Onde: public.profiles (a tabela que o Meu Potala ja usa para nome, cidade, frase e interesses).
-- Nao reaproveita pay_payer_profiles (pagador: so tipo e ultimos 4 digitos, outra finalidade) nem o cadastro profissional.
--
-- Privacidade (nada disto muda o que ja existe):
--   * profiles tem RLS: cada pessoa le, cria e altera SO a propria linha; anon nao tem acesso algum. As colunas novas herdam
--     isso. Esta migration nao concede nada a anon e revoga explicitamente as colunas novas de anon/public.
--   * O CPF nao entra em diretorios, paginas publicas nem relatorios: nenhuma funcao existente seleciona estas colunas
--     (admin_list_accounts e as RPCs de atendimento leem apenas display_name).
--   * Sem trigger de auditoria em profiles: o valor nao e copiado para registro nenhum.
--
-- Validacao no SERVIDOR (a mascara da tela e so apresentacao):
--   * phone: so digitos, DDD 11-99 + celular (9 + 8 digitos) ou fixo (2-5 + 7 digitos).
--   * cpf:   so digitos, 11, nao repetidos, com os dois digitos verificadores corretos (public.cpf_valido).
--   * Vazio e NULL (campos opcionais; nada obrigatorio nesta etapa).
-- Sem unicidade: o CPF nao identifica a conta nem bloqueia ninguem.
--
-- Idempotente. Rollback em supabase/rollbacks/202612010003_rollback_meu_perfil_telefone_cpf.sql.

begin;

create or replace function public.cpf_valido(p_cpf text)
returns boolean
language plpgsql
immutable
strict
set search_path = ''
as $$
declare
  soma integer;
  resto integer;
  i integer;
begin
  if p_cpf !~ '^[0-9]{11}$' or p_cpf = repeat(substr(p_cpf, 1, 1), 11) then
    return false;
  end if;

  soma := 0;
  for i in 1..9 loop
    soma := soma + substr(p_cpf, i, 1)::integer * (11 - i);
  end loop;
  resto := (soma * 10) % 11;
  if resto = 10 then resto := 0; end if;
  if resto <> substr(p_cpf, 10, 1)::integer then
    return false;
  end if;

  soma := 0;
  for i in 1..10 loop
    soma := soma + substr(p_cpf, i, 1)::integer * (12 - i);
  end loop;
  resto := (soma * 10) % 11;
  if resto = 10 then resto := 0; end if;
  return resto = substr(p_cpf, 11, 1)::integer;
end;
$$;

revoke all on function public.cpf_valido(text) from public, anon;
grant execute on function public.cpf_valido(text) to authenticated;

alter table public.profiles add column if not exists phone text;
alter table public.profiles add column if not exists cpf text;

alter table public.profiles drop constraint if exists profiles_phone_check;
alter table public.profiles
  add constraint profiles_phone_check
  check (phone is null or phone ~ '^[1-9][1-9](9[0-9]{8}|[2-5][0-9]{7})$');

alter table public.profiles drop constraint if exists profiles_cpf_check;
alter table public.profiles
  add constraint profiles_cpf_check
  check (cpf is null or public.cpf_valido(cpf));

-- A propria pessoa continua sendo a unica a ler/gravar (policies ja existentes). Anon nunca.
revoke all (phone, cpf) on table public.profiles from public, anon;

comment on column public.profiles.phone is 'Telefone da pessoa (so digitos, DDD + numero). Opcional; so a propria pessoa le.';
comment on column public.profiles.cpf is 'CPF da pessoa (so digitos, validado). Opcional; so a propria pessoa le. Nunca em paginas publicas, relatorios ou logs.';

commit;
