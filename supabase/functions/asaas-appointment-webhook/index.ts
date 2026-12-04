// PAY-01 (NAO PUBLICAR nem cadastrar este webhook no Asaas de producao nesta fase).
// Autenticacao por segredo em `asaas-access-token` dentro do handler compartilhado; por isso verify_jwt = false.
import { createClient } from "npm:@supabase/supabase-js@2";
import { criarWebhookHandler } from "../_shared/pagamentos/webhook.ts";

const env = (nome: string) => Deno.env.get(nome);

Deno.serve((request: Request) => {
  const admin = createClient(env("SUPABASE_URL") ?? "", env("SUPABASE_SERVICE_ROLE_KEY") ?? "", { auth: { persistSession: false } });
  const handler = criarWebhookHandler({
    env,
    log: (linha) => console.log(JSON.stringify(linha)),
    registrar: async (e) => {
      // Eventos posteriores podem omitir externalReference. O id Asaas ja vinculado decide o destino.
      // Se a leitura de titularidade falhar, o webhook responde 503 e o Asaas tenta novamente.
      const conhecido = e.referenciaExterna?.startsWith("course:") === true ? false
        : await admin.rpc("course_pix_owns_provider", { p_provider: e.pagamentoId }).then((r) => {
          if (r.error) throw new Error("falha_roteamento_curso");
          return r.data === true;
        });
      const curso = e.referenciaExterna?.startsWith("course:") === true || conhecido;
      const chamada = curso
        ? admin.rpc("course_pix_apply_event", {
          p_event_id: e.eventId, p_event: e.evento, p_provider: e.pagamentoId,
          p_external: e.referenciaExterna, p_value: e.valorCentavos, p_billing: e.metodo,
        })
        : admin.rpc("pay_apply_webhook_event", {
          p_provider_event_id: e.eventId, p_event: e.evento, p_event_created: e.dataCriacao, p_provider_payment_id: e.pagamentoId,
          p_external_reference: e.referenciaExterna, p_value_cents: e.valorCentavos, p_original_value_cents: e.valorOriginalCentavos,
          p_provider_status: e.statusAsaas, p_billing_type: e.metodo,
        });
      return await chamada.then((r: { data: unknown; error: unknown }) => ({ data: r.data as { resultado: never } | null, error: r.error }));
    },
  });
  return handler(request);
});
