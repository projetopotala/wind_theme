-- HOM-PROD-03 | Catalogo publico de atendimentos (list_public_appointment_offerings).
--
-- Corretiva minima. A migration 20261203135034_catalogo_publico_atendimentos.sql (PR #152) esta na main, mas tem versao
-- ANTERIOR a ultima aplicada no banco oficial (202612070001); o CLI so a aplicaria com --include-all, que o projeto nao usa.
-- Em producao a RPC nunca foi criada, e o PostgREST responde 404/PGRST202 ao catalogo publico de atendimentos.
--
-- Esta migration entrega exatamente a mesma funcao, com versao posterior, em "create or replace". Em um banco novo a cadeia
-- aplica a original (create) e depois esta (replace, texto identico): resultado igual. Em producao, so esta e aplicada.
--
-- Somente leitura: nao cria tabela, nao altera dado, RLS, preco, politica, PAY-01..PAY-13, charges_enabled, cron ou segredos.
-- Expoe apenas id, nome do servico, modalidade, resumo e nomes de profissionais JA publicados, de ofertas publicadas e ativas.
-- Reversao: supabase/rollbacks/202612070002_rollback_hom_prod03_catalogo_publico_atendimentos.sql
begin;

create or replace function public.list_public_appointment_offerings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', o.id,
    'service', coalesce(nullif(btrim(d.document ->> 'title'), ''), btrim(o.document ->> 'title')),
    'modality', case when o.document ->> 'mode' = 'online' then 'online' else 'presencial' end,
    'summary', coalesce(o.document ->> 'summary', ''),
    'professionals', p.names
  ) order by d.document ->> 'title', o.id), '[]'::jsonb)
  from public.op_records o
  join public.op_records d on d.collection = 'activity_definitions'
    and d.id = o.document ->> 'definition_id'
    and d.document ->> 'kind' = 'appointment'
  cross join lateral (
    select jsonb_agg(pr.document ->> 'display_name' order by pr.document ->> 'display_name', pr.id) as names
    from public.op_records pr
    where pr.collection = 'profiles'
      and pr.document ->> 'published' = 'true'
      and nullif(btrim(pr.document ->> 'display_name'), '') is not null
      and (
        pr.id = o.document ->> 'professional_id'
        or (nullif(o.document ->> 'professional_id', '') is null and exists (
          select 1 from public.op_records l
          where l.collection = 'offering_professionals'
            and l.document ->> 'offering_id' = o.id
            and l.document ->> 'professional_id' = pr.id
        ))
      )
      and public.appointment_professional_authorized(o.id, pr.id, true)
  ) p
  where o.collection = 'activity_offerings'
    and o.document ->> 'published' = 'true'
    and coalesce(o.document ->> 'active', 'true') = 'true'
    and coalesce(d.document ->> 'active', 'true') = 'true'
    and coalesce(nullif(btrim(d.document ->> 'title'), ''), nullif(btrim(o.document ->> 'title'), '')) is not null
    and p.names is not null;
$$;

revoke all on function public.list_public_appointment_offerings() from public, anon, authenticated;
grant execute on function public.list_public_appointment_offerings() to anon, authenticated;

commit;
