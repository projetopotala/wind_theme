import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { criarReconciliadorHandler } from "../../supabase/functions/reconcile-appointment-payments/handler.ts";
import { criarDepsSupabase } from "../../supabase/functions/reconcile-appointment-payments/rpc.ts";

/*
 * FIN-PROD-10C | Guarda do reconciliador imediatamente antes do cancelamento no Asaas. Tudo em memoria: nenhuma rede, nenhum
 * Asaas, nenhuma credencial real. A Edge Function NAO e publicada por este teste nem por esta PR.
 */
const CHAVE = "chave_sbx_FICTICIA_".padEnd(48, "s");
const SEGREDO = "segredo-reconciliador-FICTICIO-".padEnd(48, "r");
const ENV = { PAYMENTS_ENABLED: "true", ASAAS_ENV: "sandbox", ASAAS_API_KEY: CHAVE, ASAAS_WEBHOOK_TOKEN: "token-webhook-FICTICIO-".padEnd(48, "w"), PAYMENTS_RECONCILE_TOKEN: SEGREDO };
const REF = "appointment:44444444-4444-4444-8444-444444444444";
const PAG = "55555555-5555-4555-8555-555555555555";
const cob = (extra = {}) => ({ id: "pay_1", status: "PENDING", value: 150, externalReference: REF, dueDate: "2026-11-26", billingType: "PIX", ...extra });
const expirado = () => ({ payment_id: PAG, request_id: "req", status: "vencido", provider_payment_id: "pay_1", amount_cents: 15000, external_reference: REF });

function montar({ guarda, aoConsultar = () => {} } = {}) {
  const fetches = []; const liberadas = []; const guardas = []; let gets = 0;
  const deps = {
    env: (n) => ENV[n],
    fetch: async (url, init) => {
      const chave = `${init.method} ${new URL(url).pathname.replace(/^\/v3/, "")}`;
      fetches.push(chave);
      if (chave === "GET /payments/pay_1") { gets += 1; aoConsultar(gets); return Response.json(gets === 1 ? cob() : cob({ deleted: true })); }
      if (chave === "DELETE /payments/pay_1") return Response.json({ deleted: true, id: "pay_1" });
      return chave === "GET /payments" ? Response.json({ data: [], hasMore: false }) : new Response("{}", { status: 404 });
    },
    agora: () => new Date("2026-11-25T12:00:00Z"),
    listarConferir: async () => [], listarExpirados: async () => [expirado()], registrarId: async () => ({}),
    aplicarEvento: async () => ({ resultado: "aplicado" }), abrirRevisao: async () => true,
    liberarReserva: async (id) => { liberadas.push(id); return "liberada"; }, desconhecidas: async () => [],
    ...(guarda ? { guardarCancelamento: async (id, ate) => { guardas.push([id, ate instanceof Date]); return guarda(); } } : {}),
  };
  const handler = criarReconciliadorHandler(deps);
  return { chamar: async () => (await handler(new Request("https://edge.example", { method: "POST", headers: { "x-reconcile-token": SEGREDO } }))).json(), fetches, liberadas, guardas, deletes: () => fetches.filter((f) => f.startsWith("DELETE")), posts: () => fetches.filter((f) => f === "POST /payments") };
}

test("guarda | 'liberado' deixa cancelar (uma unica consulta de guarda, logo antes do DELETE) e nunca cria cobranca", async () => {
  const m = montar({ guarda: () => "liberado" });
  const corpo = await m.chamar();
  assert.deepEqual([corpo.canceladas_no_asaas, corpo.reservas_liberadas, m.deletes().length, m.posts().length], [1, 1, 1, 0]);
  assert.deepEqual(m.guardas, [[PAG, true]]);
  assert.ok(m.fetches.indexOf("GET /payments/pay_1") < m.fetches.indexOf("DELETE /payments/pay_1"));
});

test("guarda | quarentena aberta DEPOIS da listagem e DURANTE a consulta ao Asaas: nada e cancelado nem liberado", async () => {
  let quarentena = false;
  const m = montar({ guarda: () => (quarentena ? "em_quarentena_financeira" : "liberado"), aoConsultar: () => { quarentena = true; } });
  const corpo = await m.chamar();
  assert.deepEqual([m.deletes().length, corpo.canceladas_no_asaas, corpo.reservas_liberadas, m.liberadas.length, corpo.protegidos_quarentena, corpo.cancelamentos_evitados], [0, 0, 0, 0, 1, 1]);
  assert.equal(m.posts().length, 0);
});

test("guarda | 'pagamento mantido', prazo nao vencido, estado nao cancelavel, inexistente ou valor fora do contrato: nunca cancela", async () => {
  for (const g of ["em_quarentena_financeira", "prazo_nao_venceu", "estado_nao_cancelavel", "inexistente", "qualquer-coisa", undefined, null]) {
    const m = montar({ guarda: () => g });
    const corpo = await m.chamar();
    assert.deepEqual([m.deletes().length, m.liberadas.length, corpo.canceladas_no_asaas], [0, 0, 0], String(g));
  }
});

test("guarda | erro ao consultar a guarda: falha fechada (nada cancelado, erro contado)", async () => {
  const m = montar({ guarda: () => { throw new Error("banco indisponivel"); } });
  const corpo = await m.chamar();
  assert.deepEqual([m.deletes().length, m.liberadas.length, corpo.erros >= 1], [0, 0, true]);
});

test("guarda | sem a dependencia (banco sem a migration de quarentena) o fluxo e o anterior", async () => {
  const m = montar({});
  const corpo = await m.chamar();
  assert.deepEqual([corpo.canceladas_no_asaas, m.deletes().length], [1, 1]);
});

test("rpc | guardarCancelamento: contrato fechado, banco sem a funcao libera, outros erros nunca liberam", async () => {
  const chamadas = [];
  const mk = (resposta) => criarDepsSupabase({ rpc: async (nome, args) => { chamadas.push([nome, args]); return resposta; } });
  const ate = new Date("2026-11-25T11:50:00Z");
  assert.equal(await mk({ data: "liberado", error: null }).guardarCancelamento(PAG, ate), "liberado");
  assert.deepEqual(chamadas[0], ["pay_guard_external_cancel", { p_payment_id: PAG, p_now: ate.toISOString() }]);
  assert.equal(await mk({ data: "em_quarentena_financeira", error: null }).guardarCancelamento(PAG), "em_quarentena_financeira");
  assert.equal(await mk({ data: null, error: { code: "PGRST202" } }).guardarCancelamento(PAG, ate), "liberado");
  assert.equal(await mk({ data: null, error: { code: "42883" } }).guardarCancelamento(PAG, ate), "liberado");
  for (const ruim of [{ data: null, error: { code: "57014" } }, { data: "novo_valor", error: null }, { data: true, error: null }, { data: null, error: null }]) {
    assert.equal(await mk(ruim).guardarCancelamento(PAG, ate), "erro", JSON.stringify(ruim));
  }
});

test("codigo | o reconciliador e a criacao de cobranca nao ganharam POST de cobranca nem cancelamento fora do fluxo guardado", () => {
  const h = readFileSync(new URL("../../supabase/functions/reconcile-appointment-payments/handler.ts", import.meta.url), "utf8");
  assert.equal((h.match(/cancelarCobranca\(/g) ?? []).length, 1, "um unico ponto de cancelamento externo");
  assert.ok(h.indexOf("guardarCancelamento(x.payment_id") < h.indexOf("asaas.cancelarCobranca("), "a guarda vem antes do DELETE");
  assert.equal(/criarCobranca|POST \/payments/.test(h.replace(/\/\/.*$/gm, "")), false);
  const c = readFileSync(new URL("../../supabase/functions/create-appointment-payment/handler.ts", import.meta.url), "utf8");
  assert.match(c, /PT410[\s\S]{0,200}prazo_curto|prazo_curto/);
});
