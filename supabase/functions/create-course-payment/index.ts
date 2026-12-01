// PIX-COURSE-01: usa o mesmo cliente Asaas e as mesmas garantias de idempotencia dos atendimentos.
import { createClient } from "npm:@supabase/supabase-js@2";
import { criarCriarPagamentoHandler } from "../create-appointment-payment/handler.ts";

const env = (nome: string) => Deno.env.get(nome);

Deno.serve((request: Request) => {
  const admin = createClient(env("SUPABASE_URL") ?? "", env("SUPABASE_SERVICE_ROLE_KEY") ?? "", { auth: { persistSession: false } });
  return criarCriarPagamentoHandler({
    env,
    fetch: (url, init) => fetch(url, init),
    usuarioDoJwt: async (jwt) => {
      const { data, error } = await admin.auth.getUser(jwt);
      return error || !data.user ? null : { id: data.user.id };
    },
    preparar: async (usuarioId, requestId, chave) => await admin.rpc("course_pix_prepare", { p_user: usuarioId, p_request: requestId, p_key: chave }),
    dadosCliente: async (usuarioId) => {
      const { data, error } = await admin.rpc("pay_get_payer", { p_user_id: usuarioId });
      return error ? null : { nome: "", email: null, cpfCnpj: null, asaasClienteId: data?.asaas_customer_id ?? null };
    },
    salvarClienteAsaas: async (usuarioId, asaasId, tipo, ultimos4) => {
      const { error } = await admin.rpc("pay_save_payer", { p_user_id: usuarioId, p_asaas_customer_id: asaasId, p_kind: tipo, p_last4: ultimos4 });
      if (error) throw new Error("pagador_nao_salvo");
    },
    registrar: async (id, asaasId, qr) => await admin.rpc("course_pix_register", { p_id: id, p_provider: asaasId, p_payload: qr?.copiaECola ?? null, p_expires: qr?.expiraEm ?? null }),
    falhar: async (id, motivo) => { await admin.rpc("course_pix_fail", { p_id: id, p_reason: motivo }); },
    descricaoCobranca: (p) => `Curso - ${p.service_title}`,
    log: (linha) => console.log(JSON.stringify(linha)),
  })(request);
});
