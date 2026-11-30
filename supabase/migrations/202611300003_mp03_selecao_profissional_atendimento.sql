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
--
-- Revisao de seguranca (PR #130): submit_authenticated_appointment_request (pedido SEM horario) passa a recusar,
-- com 22023, oferta sem profissional habilitado. Mesma assinatura, mesmo retorno, mesma idempotencia e mesmos limites;
-- so acrescenta a guarda de elegibilidade. Nao altera pedidos, consultas, ofertas ou profissionais existentes.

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

-- Pedido sem horario: corpo vigente (202611160003) + guarda de elegibilidade.
create or replace function public.submit_authenticated_appointment_request(
  p_idempotency_key uuid,
  p_offering_id text,
  p_modality text,
  p_preferred_date date,
  p_preferred_period text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  requester_id uuid := (select auth.uid());
  offering public.op_records%rowtype;
  definition public.op_records%rowtype;
  professional_id text;
  requester_name text;
  requester_email text;
  receipt jsonb;
  request_id uuid;
  existing public.appointment_requests%rowtype;
  already_existed boolean := false;
begin
  if requester_id is null then
    raise exception 'Entre no Meu Potala para solicitar atendimento.' using errcode = '42501';
  end if;
  if p_idempotency_key is null or p_offering_id is null or btrim(p_offering_id) = '' then
    raise exception 'Revise os campos da solicitação.' using errcode = '22023';
  end if;

  select * into offering from public.op_records
   where collection = 'activity_offerings' and id = p_offering_id
     and coalesce((document ->> 'active')::boolean, true);
  if not found then
    raise exception 'Serviço indisponível.' using errcode = '22023';
  end if;
  if p_modality is distinct from coalesce(offering.document ->> 'mode', 'presencial') then
    raise exception 'Modalidade indisponivel para esta oferta.' using errcode = '22023';
  end if;

  select * into definition from public.op_records
   where collection = 'activity_definitions' and id = offering.document ->> 'definition_id';
  if not found then
    raise exception 'Serviço indisponível.' using errcode = '22023';
  end if;

  if definition.document ->> 'kind' is distinct from 'appointment' then
    raise exception 'Esta oferta nao e um atendimento.' using errcode = '22023';
  end if;

  -- Somente o profissional fixado na propria oferta acompanha o pedido. Os ligados por offering_professionals
  -- sao opcoes do Owner na confirmacao (que valida o vinculo); assim o Owner decide quem atende.
  professional_id := offering.document ->> 'professional_id';
  if professional_id is not null and not exists (
    select 1 from public.op_records as perfil
    where perfil.collection = 'profiles' and perfil.id = professional_id
      and coalesce(perfil.document -> 'roles', '[]'::jsonb) ? 'professional'
  ) then
    raise exception 'Serviço sem profissional habilitado.' using errcode = '22023';
  end if;

  select left(coalesce(nullif(btrim(perfil.display_name), ''), nullif(btrim(usuario.raw_user_meta_data ->> 'full_name'), ''), split_part(usuario.email, '@', 1)), 100),
         lower(usuario.email)
    into requester_name, requester_email
  from auth.users as usuario
  left join public.profiles as perfil on perfil.id = usuario.id
  where usuario.id = requester_id;
  if not exists (
    select 1 from auth.users as usuario
    where usuario.id = requester_id
      and usuario.email_confirmed_at is not null
  ) then
    raise exception 'Confirme seu e-mail antes de solicitar atendimento.' using errcode = '42501';
  end if;

  if requester_email is null then
    raise exception 'Conta sem contato confirmado.' using errcode = '22023';
  end if;

  select * into existing from public.appointment_requests
    where idempotency_key = p_idempotency_key;
  already_existed := found;
  if found and (existing.requester_user_id is distinct from requester_id
    or existing.offering_id is distinct from offering.id
    or existing.professional_profile_id is distinct from professional_id) then
    raise exception 'Chave de solicitação reutilizada com outros dados.' using errcode = 'PT409';
  end if;

  -- MP-03: a elegibilidade e decidida aqui, no servidor, pela regra unica do MP-02 (publicado = true).
  --   * oferta com profissional fixo: ele precisa estar autorizado agora;
  --   * oferta multiprofissional: precisa existir ao menos um vinculo elegivel.
  -- O pedido continua sem profissional escolhido nesse caso (o Owner atribui ao confirmar);
  -- o primeiro profissional nunca e atribuido automaticamente. Pedidos anteriores nao sao tocados e a repeticao
  -- idempotente de um pedido ja gravado (already_existed) continua devolvendo o mesmo recibo.
  if not already_existed then
    if professional_id is not null then
      if not public.appointment_professional_authorized(offering.id, professional_id, true) then
        raise exception 'Serviço sem profissional habilitado.' using errcode = '22023';
      end if;
    elsif not exists (
      select 1 from public.op_records as vinculo
      where vinculo.collection = 'offering_professionals'
        and vinculo.document ->> 'offering_id' = offering.id
        and public.appointment_professional_authorized(offering.id, vinculo.document ->> 'professional_id', true)
    ) then
      raise exception 'Serviço sem profissional habilitado.' using errcode = '22023';
    end if;
  end if;

  receipt := public.submit_appointment_request(
    p_idempotency_key,
    coalesce(definition.document ->> 'title', offering.document ->> 'title'),
    p_modality,
    requester_name,
    'email',
    requester_email,
    p_preferred_date,
    p_preferred_period
  );
  request_id := (receipt ->> 'id')::uuid;

  -- Uma repetição idempotente não toca updated_at nem muda a associação.
  if already_existed then
    return receipt;
  end if;

  update public.appointment_requests as request
     set requester_user_id = requester_id,
         offering_id = offering.id,
         professional_profile_id = professional_id
   where request.id = request_id
     and (request.requester_user_id is null or request.requester_user_id = requester_id)
     and (request.offering_id is null or request.offering_id = offering.id)
     and (request.professional_profile_id is null or request.professional_profile_id = professional_id);
  if not found then
    raise exception 'A solicitação mudou. Tente novamente.' using errcode = 'PT409';
  end if;
  return receipt;
end;
$$;

revoke all on function public.submit_authenticated_appointment_request(uuid,text,text,date,text) from public, anon;
grant execute on function public.submit_authenticated_appointment_request(uuid,text,text,date,text) to authenticated;
