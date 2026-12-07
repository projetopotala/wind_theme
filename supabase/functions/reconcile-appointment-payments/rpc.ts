// HOM-PROD-07C: ligacao do reconciliador ao Supabase (RPCs). Fica separada do index.ts so para poder ser testada sem Deno
// nem rede: recebe qualquer cliente com `rpc(nome, args)`.
//
// REGRA CENTRAL: o cliente Supabase devolve `{ data, error }` e NAO lanca excecao sozinho. Toda gravacao feita por RPC
// confere `error` (e, quando a funcao devolve boolean, tambem o `data`) e LANCA quando a gravacao nao aconteceu, para o
// reconciliador nunca contar como registrada uma revisao, tentativa ou encerramento de lease que o banco recusou.
// Os erros lancados aqui sao codigos fixos: a mensagem do banco (que pode citar valores) nunca sai desta camada.
import type { ReconciliadorDeps } from "./handler.ts";

export type ClienteRpc = {
  rpc(nome: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};

export type DepsSupabase = Pick<ReconciliadorDeps,
  | "listarConferir" | "listarExpirados" | "registrarId" | "aplicarEvento" | "abrirRevisao" | "liberarReserva" | "desconhecidas"
  | "execucaoId" | "adquirirLease" | "encerrarLease" | "registrarTentativa" | "varrerReservasSemCobranca"
  | "listarCursosConferir" | "registrarCursoId" | "aplicarCursoEvento" | "anotarCurso">;

const codigo = (erro: unknown): string => (erro as { code?: string } | null)?.code ?? "";

export function criarDepsSupabase(admin: ClienteRpc): DepsSupabase {
  return {
    listarConferir: async (idade) => {
      const { data, error } = await admin.rpc("pay_list_reconcilable", { p_min_age_minutes: idade });
      if (error) throw new Error("falha_lista");
      return (data ?? []) as Awaited<ReturnType<ReconciliadorDeps["listarConferir"]>>;
    },
    listarExpirados: async (ate) => {
      const { data, error } = await admin.rpc("pay_list_expired_unpaid", ate ? { p_now: ate.toISOString() } : {});
      if (error) throw new Error("falha_lista");
      return (data ?? []) as Awaited<ReturnType<ReconciliadorDeps["listarExpirados"]>>;
    },
    registrarId: async (id, asaasId, qr) => {
      const { error } = await admin.rpc("pay_register_provider_charge", { p_payment_id: id, p_provider_payment_id: asaasId, p_pix_payload: qr?.copiaECola ?? null, p_pix_expires_at: qr?.expiraEm ?? null });
      return error ? { error: true } : {};
    },
    aplicarEvento: async (e) => {
      const r = await admin.rpc("pay_apply_webhook_event", {
        p_provider_event_id: e.eventId, p_event: e.evento, p_event_created: null, p_provider_payment_id: e.provedorId,
        p_external_reference: e.referenciaExterna, p_value_cents: e.valorCentavos, p_original_value_cents: null, p_provider_status: e.statusAsaas, p_billing_type: e.billingType ?? null,
      });
      return { resultado: (r.data as { resultado?: string } | null)?.resultado, error: r.error };
    },
    // pay_log_review devolve true (gravou) ou false (ja havia revisao aberta do mesmo tipo). Erro do banco LANCA.
    abrirRevisao: async (pagId, asaasId, tipo, detalhe) => {
      const { data, error } = await admin.rpc("pay_log_review", { p_payment_id: pagId, p_provider_payment_id: asaasId, p_kind: tipo, p_detail: detalhe });
      if (error) throw new Error("falha_revisao");
      return data === false ? false : true;
    },
    liberarReserva: async (id, ate) => {
      const { data, error } = await admin.rpc("pay_release_expired_hold", ate ? { p_payment_id: id, p_now: ate.toISOString() } : { p_payment_id: id });
      return error ? "erro" : String(data);
    },
    desconhecidas: async (itens) => {
      const { data, error } = await admin.rpc("pay_unknown_charges", { p_items: itens });
      if (error) throw new Error("falha_orfas");
      return (data ?? []) as Array<{ id: string; ref: string | null }>;
    },
    // PAY-12. Banco SEM a migration 202612040001 responde PGRST202/42883: devolvemos 'ausente' e o reconciliador
    // segue como antes, sem lease e sem backoff. Nenhuma outra falha vira 'ausente'.
    execucaoId: () => crypto.randomUUID(),
    adquirirLease: async (holder, ttl) => {
      const { data, error } = await admin.rpc("pay_reconcile_begin", { p_holder: holder, p_ttl: `${ttl} seconds` });
      if (error) {
        const c = codigo(error);
        if (c === "PGRST202" || c === "42883") return { ok: false, ausente: true };
        return { ok: false, erro: true };
      }
      return { ok: data === true, ocupado: data !== true };
    },
    // pay_reconcile_end devolve false quando quem chama nao e (mais) o dono: nada foi solto, e o reconciliador registra isso.
    encerrarLease: async (holder) => {
      const { data, error } = await admin.rpc("pay_reconcile_end", { p_holder: holder });
      if (error) throw new Error("falha_lease_fim");
      if (data !== true) throw new Error("lease_nao_era_dono");
    },
    // pay_reconcile_note_attempt lanca no banco para cobranca inexistente; erro do banco LANCA aqui tambem.
    registrarTentativa: async (id, ok, motivo) => {
      const { error } = await admin.rpc("pay_reconcile_note_attempt", { p_payment_id: id, p_ok: ok, p_reason: motivo });
      if (error) throw new Error("falha_tentativa");
    },
    // PAG-UX-04: reservas sem nenhuma cobranca. Banco sem a 202612030001 responde PGRST202/42883 e a etapa e pulada.
    varrerReservasSemCobranca: async () => {
      const { data, error } = await admin.rpc("pay_release_unpaid_prepayment_holds", {});
      if (error) {
        const c = codigo(error);
        if (c === "PGRST202" || c === "42883") return 0;
        throw new Error("falha_varredura");
      }
      return Number(data ?? 0);
    },
    listarCursosConferir: async (idade) => {
      const { data, error } = await admin.rpc("course_pix_list_reconcilable", { p_min_age_minutes: idade });
      if (error) throw new Error("falha_lista_cursos");
      return (data ?? []) as Awaited<ReturnType<NonNullable<ReconciliadorDeps["listarCursosConferir"]>>>;
    },
    registrarCursoId: async (id, asaasId, qr) => {
      const { error } = await admin.rpc("course_pix_register", { p_id: id, p_provider: asaasId, p_payload: qr?.copiaECola ?? null, p_expires: qr?.expiraEm ?? null });
      return error ? { error: true } : {};
    },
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
  };
}
