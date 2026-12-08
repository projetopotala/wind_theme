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
      const aplicado = await chamada.then((r: { data: unknown; error: unknown }) => ({ data: r.data as { resultado: never } | null, error: r.error }));
      // HOM-PROD-08: depois que o evento financeiro de ATENDIMENTO foi gravado, tenta a confirmacao automatica. Fica FORA do
      // caminho critico: qualquer falha (banco sem a migration, chave desligada, erro transitorio) e engolida aqui e o
      // webhook continua respondendo pelo resultado do evento. A recuperacao e idempotente e vem do reconciliador
      // (pay_auto_confirm_candidates). Com a chave desligada a RPC devolve 'desligado' e nao grava nada.
      // HOM-PROD-08B: so o RECEBIMENTO legitimo (PAYMENT_RECEIVED aplicado ou repetido) dispara a tentativa. Eventos como
      // CREATED/UPDATED/CONFIRMED/AUTHORIZED, estorno, contestacao ou eventos desconhecidos nunca chamam a confirmacao.
      const resultadoEvento = (aplicado.data as { resultado?: string } | null)?.resultado;
      if (!curso && !aplicado.error && e.evento === "PAYMENT_RECEIVED" && (resultadoEvento === "aplicado" || resultadoEvento === "duplicado")) {
        try {
          const r = await admin.rpc("pay_auto_confirm_by_provider", { p_provider_payment_id: e.pagamentoId });
          if (r.error) console.log(JSON.stringify({ evento: "auto_confirm_indisponivel" }));
          else console.log(JSON.stringify({ evento: "auto_confirm", resultado: (r.data as { resultado?: string } | null)?.resultado ?? null }));
        } catch { console.log(JSON.stringify({ evento: "auto_confirm_excecao" })); }
      }
      return aplicado;
    },
  });
  return handler(request);
});
