// HOM-PROD-07 | DIAGNOSTICO TEMPORARIO, SOMENTE LEITURA. NAO MESCLAR NA MAIN. Remover da producao apos a evidencia.
//
// O que faz: dois GET na cobranca FIXA do piloto (GET /payments/{id} e GET /payments/{id}/status) e devolve apenas
// campos financeiros de uma lista fechada. Nao le o corpo da requisicao, nao aceita identificador de fora, nao fala
// com o banco, nao faz POST/PUT/PATCH/DELETE, nao lista cobrancas nem clientes.
// O que nunca devolve nem registra: API Key, token, CPF, nome, QR Code/copia e cola, id de cliente, referencia externa.
import { lerConfigAsaas } from "../_shared/pagamentos/config.ts";

export const COBRANCA_FIXA = "pay_0_s60bc0qiey5b2b";
export const REFERENCIA_ESPERADA = "appointment:2c807a2c-4484-4864-83ad-53a694b22eda";
export const VALOR_ESPERADO_REAIS = 5;

type Env = (nome: string) => string | undefined;
export type DiagDeps = {
  env: Env;
  fetch: (url: string, init: { method: "GET"; headers: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;
  agora?: () => Date;
  log?: (linha: Record<string, unknown>) => void;
};

const responder = (status: number, corpo: Record<string, unknown>) => Response.json(corpo, { status, headers: { "Cache-Control": "no-store" } });

function iguais(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Saneadores: so passa o que tem o formato esperado. Qualquer outra coisa vira null, nunca texto livre do provedor.
const enumeracao = (v: unknown): string | null => (typeof v === "string" && /^[A-Z][A-Z0-9_]{1,39}$/.test(v) ? v : null);
const data = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/.test(v) ? v : null);
const numero = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const booleano = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

async function pegar(deps: DiagDeps, baseUrl: string, apiKey: string, caminho: string): Promise<{ http: number | null; json: Record<string, unknown> | null }> {
  try {
    const r = await deps.fetch(`${baseUrl}${caminho}`, {
      method: "GET",
      headers: { access_token: apiKey, "Content-Type": "application/json", "User-Agent": "Instituto-Potala-Diag/1.0" },
      signal: AbortSignal.timeout(8000),
    });
    let json: Record<string, unknown> | null = null;
    try { const j = await r.json(); json = j && typeof j === "object" && !Array.isArray(j) ? j as Record<string, unknown> : null; } catch { json = null; }
    return { http: r.status, json };
  } catch { return { http: null, json: null }; }
}

export function criarDiagHandler(deps: DiagDeps) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return responder(405, { message: "Método não permitido." });
    const config = lerConfigAsaas(deps.env);
    const segredo = deps.env("PAYMENTS_RECONCILE_TOKEN") ?? "";
    // Falha fechada: sem integracao ativa ou sem segredo proprio valido, nada roda.
    if (!config.ativo || segredo.length < 32 || /\s/.test(segredo) || segredo === config.apiKey || segredo === config.webhookToken) {
      deps.log?.({ evento: "diag_indisponivel" });
      return responder(503, { message: "Indisponível." });
    }
    const recebido = request.headers.get("x-reconcile-token") ?? "";
    if (!iguais(recebido, segredo)) { deps.log?.({ evento: "diag_negado" }); return responder(401, { message: "Não autorizado." }); }

    // O corpo da requisicao e IGNORADO de proposito: o identificador e fixo.
    const base = `/payments/${COBRANCA_FIXA}`;
    const p = await pegar(deps, config.baseUrl, config.apiKey, base);
    const s = await pegar(deps, config.baseUrl, config.apiKey, `${base}/status`);
    deps.log?.({ evento: "diag_consulta", http_cobranca: p.http, http_status: s.http });

    const j = p.json;
    const valor = j ? numero(j.value) : null;
    const resposta = {
      ok: p.http === 200 && j !== null,
      ambiente: config.ambiente,
      consultado_em: (deps.agora?.() ?? new Date()).toISOString(),
      http: { cobranca: p.http, status: s.http },
      cobranca: j ? {
        id_confere: j.id === COBRANCA_FIXA,
        referencia_confere: j.externalReference === REFERENCIA_ESPERADA,
        valor_confere: valor !== null && Math.round(valor * 100) === Math.round(VALOR_ESPERADO_REAIS * 100),
        status: enumeracao(j.status),
        tipo_cobranca: enumeracao(j.billingType),
        valor,
        valor_liquido: numero(j.netValue),
        data_criacao: data(j.dateCreated),
        vencimento: data(j.dueDate),
        data_pagamento: data(j.paymentDate),
        data_confirmacao: data(j.confirmedDate),
        data_pagamento_cliente: data(j.clientPaymentDate),
        data_credito: data(j.creditDate),
        credito_estimado: data(j.estimatedCreditDate),
        removida: booleano(j.deleted),
        antecipada: booleano(j.anticipated),
        reembolsos: Array.isArray(j.refunds) ? j.refunds.length : (j.refunds === null || j.refunds === undefined ? 0 : null),
        tem_transacao_pix: typeof j.pixTransaction === "string" && j.pixTransaction.length > 0,
      } : null,
      endpoint_status: s.json ? { status: enumeracao(s.json.status) } : null,
    };
    return responder(resposta.ok ? 200 : 502, resposta);
  };
}
