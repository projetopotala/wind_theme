// PAY-02 (NAO PUBLICAR sem autorizacao do Owner). Liga o reconciliador ao Supabase com a credencial privilegiada.
// Chamado por agendamento (ex.: a cada 5 minutos) com o header x-reconcile-token. Nunca cria cobranca.
import { createClient } from "npm:@supabase/supabase-js@2";
import { criarReconciliadorHandler } from "./handler.ts";

const env = (nome: string) => Deno.env.get(nome);

Deno.serve((request: Request) => {
  const admin = createClient(env("SUPABASE_URL") ?? "", env("SUPABASE_SERVICE_ROLE_KEY") ?? "", { auth: { persistSession: false } });
  const handler = criarReconciliadorHandler({
    env,
    fetch: (url, init) => fetch(url, init),
    agora: () => new Date(),
    listarConferir: async (idade) => {
      const { data, error } = await admin.rpc("pay_list_reconcilable", { p_min_age_minutes: idade });
      if (error) throw new Error("falha_lista");
      return data ?? [];
    },
    listarExpirados: async (ate) => {
      const { data, error } = await admin.rpc("pay_list_expired_unpaid", ate ? { p_now: ate.toISOString() } : {});
      if (error) throw new Error("falha_lista");
      return data ?? [];
    },
    registrarId: async (id, asaasId, qr) => await admin.rpc("pay_register_provider_charge", { p_payment_id: id, p_provider_payment_id: asaasId, p_pix_payload: qr?.copiaECola ?? null, p_pix_expires_at: qr?.expiraEm ?? null }),
    aplicarEvento: async (e) => {
      const r = await admin.rpc("pay_apply_webhook_event", {
        p_provider_event_id: e.eventId, p_event: e.evento, p_event_created: null, p_provider_payment_id: e.provedorId,
        p_external_reference: e.referenciaExterna, p_value_cents: e.valorCentavos, p_original_value_cents: null, p_provider_status: e.statusAsaas, p_billing_type: e.billingType ?? null,
      });
      return { resultado: (r.data as { resultado?: string } | null)?.resultado, error: r.error };
    },
    abrirRevisao: async (pagId, asaasId, tipo, detalhe) => { await admin.rpc("pay_log_review", { p_payment_id: pagId, p_provider_payment_id: asaasId, p_kind: tipo, p_detail: detalhe }); },
    liberarReserva: async (id, ate) => {
      const { data, error } = await admin.rpc("pay_release_expired_hold", ate ? { p_payment_id: id, p_now: ate.toISOString() } : { p_payment_id: id });
      return error ? "erro" : String(data);
    },
    desconhecidas: async (itens) => {
      const { data, error } = await admin.rpc("pay_unknown_charges", { p_items: itens });
      if (error) throw new Error("falha_orfas");
      return data ?? [];
    },
    // PAY-12. Banco SEM a migration 202612040001 responde PGRST202/42883: devolvemos 'ausente' e o reconciliador
    // segue como antes, sem lease e sem backoff. Nenhuma outra falha vira 'ausente'.
    execucaoId: () => crypto.randomUUID(),
    adquirirLease: async (holder, ttl) => {
      const { data, error } = await admin.rpc("pay_reconcile_begin", { p_holder: holder, p_ttl: `${ttl} seconds` });
      if (error) {
        const c = (error as { code?: string }).code ?? "";
        if (c === "PGRST202" || c === "42883") return { ok: false, ausente: true };
        return { ok: false, erro: true };
      }
      return { ok: data === true, ocupado: data !== true };
    },
    encerrarLease: async (holder) => { await admin.rpc("pay_reconcile_end", { p_holder: holder }); },
    registrarTentativa: async (id, ok, motivo) => { await admin.rpc("pay_reconcile_note_attempt", { p_payment_id: id, p_ok: ok, p_reason: motivo }); },
    // PAG-UX-04: reservas sem nenhuma cobranca. Banco sem a 202612030001 responde PGRST202/42883 e a etapa e pulada.
    varrerReservasSemCobranca: async () => {
      const { data, error } = await admin.rpc("pay_release_unpaid_prepayment_holds", {});
      if (error) {
        const c = (error as { code?: string }).code ?? "";
        if (c === "PGRST202" || c === "42883") return 0;
        throw new Error("falha_varredura");
      }
      return Number(data ?? 0);
    },
    listarCursosConferir: async (idade) => {
      const { data, error } = await admin.rpc("course_pix_list_reconcilable", { p_min_age_minutes: idade });
      if (error) throw new Error("falha_lista_cursos");
      return data ?? [];
    },
    registrarCursoId: async (id, asaasId, qr) => await admin.rpc("course_pix_register", {
      p_id: id, p_provider: asaasId, p_payload: qr?.copiaECola ?? null, p_expires: qr?.expiraEm ?? null,
    }),
    aplicarCursoEvento: async (e) => {
      const { data, error } = await admin.rpc("course_pix_apply_event", {
        p_event_id: e.eventId, p_event: e.evento, p_provider: e.provedorId,
        p_external: e.referenciaExterna, p_value: e.valorCentavos, p_billing: "PIX",
      });
      return { resultado: (data as { resultado?: string } | null)?.resultado, error };
    },
    anotarCurso: async (id, ok, motivo) => {
      const { error } = await admin.rpc("course_pix_note_reconcile", { p_id: id, p_ok: ok, p_reason: motivo });
      if (error) throw new Error("falha_tentativa_curso");
    },
    log: (linha) => console.log(JSON.stringify(linha)),
  });
  return handler(request);
});
