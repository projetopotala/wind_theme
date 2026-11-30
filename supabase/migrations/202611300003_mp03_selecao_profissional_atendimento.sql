-- MP-03: selecao de profissional pelo cliente (somente leitura, aditiva e reversivel).
--
-- Cria UMA funcao nova. Nenhuma funcao, tabela, politica, gatilho ou dado existente e alterado:
--   * list_appointment_offerings, list_available_appointment_slots e submit_appointment_slot_request seguem iguais;
--   * a decisao de quem pode atender continua sendo appointment_professional_authorized (MP-02), reutilizada aqui;
--   * nao cria horario, pedido, preco, cobranca, politica Pix, cron nem segredo.
--
-- list_appointment_selection() devolve, por oferta ATIVA de atendimento:
--   * os profissionais EXPRESSAMENTE autorizados agora (oferta legada = so o profissional fixo; oferta
--     multiprofissional = vinculos ativos), com perfil ativo, publicado e com papel "professional";
--   * o preco oficial (appointment_service_prices) apenas quando ha preco ATIVO; sem preco, price_cents = null
--     (a tela nao presume gratuidade). price_text nunca e usado como valor de cobranca.
-- Retorna somente id e nome publico do profissional. Sem e-mail, telefone, conta ou dado interno.
-- Quem chama sem sessao recebe lista vazia. A propria conta profissional nao se ve como opcao (igual aos horarios).
-- A validacao final continua no servidor: submit_appointment_slot_request recusa horario de quem nao esta autorizado.

create function public.list_appointment_selection()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when (select auth.uid()) is null then '[]'::jsonb else coalesce(jsonb_agg(
    jsonb_build_object(
      'offering_id', o.id,
      'professionals', (
        select coalesce(jsonb_agg(
          jsonb_build_object('id', p.id, 'name', p.document ->> 'display_name')
          order by p.document ->> 'display_name', p.id
        ), '[]'::jsonb)
          from public.op_records p
         where p.collection = 'profiles'
           and p.id in (
             select o.document ->> 'professional_id' where o.document ->> 'professional_id' is not null
             union
             select l.document ->> 'professional_id'
               from public.op_records l
              where o.document ->> 'professional_id' is null
                and l.collection = 'offering_professionals'
                and l.document ->> 'offering_id' = o.id
           )
           and nullif(btrim(p.document ->> 'display_name'), '') is not null
           and public.appointment_professional_authorized(o.id, p.id, true)
           and not exists (
             select 1 from public.appointment_profile_accounts a
              where a.user_id = (select auth.uid()) and a.active and a.profile_id = p.id
           )
      ),
      'price_cents', pr.amount_cents,
      'currency', case when pr.amount_cents is null then null else pr.currency end
    )
    order by o.id
  ), '[]'::jsonb) end
  from public.op_records o
  join public.op_records d
    on d.collection = 'activity_definitions' and d.id = o.document ->> 'definition_id'
  left join public.appointment_service_prices pr
    on pr.offering_id = o.id and pr.active
  where o.collection = 'activity_offerings'
    and d.document ->> 'kind' = 'appointment'
    and coalesce((o.document ->> 'active')::boolean, true);
$$;
revoke all on function public.list_appointment_selection() from public, anon, authenticated;
grant execute on function public.list_appointment_selection() to authenticated;
