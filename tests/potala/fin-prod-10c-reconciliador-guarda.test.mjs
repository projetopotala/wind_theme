import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { criarReconciliadorHandler } from "../../supabase/functions/reconcile-appointment-payments/handler.ts";
import { criarDepsSupabase } from "../../supabase/functions/reconcile-appointment-payments/rpc.ts";

/*
 * FIN-PROD-10C/10D | Guarda do reconciliador imediatamente antes do cancelamento no Asaas, agora em FALHA FECHADA e com o
 * marcador de cancelamento em andamento. Tudo em memoria: nenhuma rede, nenhum Asaas, nenhuma credencial real. A Edge Function
 * NAO e publicada por este teste nem por esta PR.
 */
const CHAVE = "chave_sbx_FICTICIA_".padEnd(48, "s");
const SEGREDO = "segredo-reconciliador-FICTICIO-".padEnd(48, "r");
const ENV = { PAYMENTS_ENABLED: "true", ASAAS_ENV: "sandbox", ASAAS_API_KEY: CHAVE, ASAAS_WEBHOOK_TOKEN: "token-webhook-FICTICIO-".padEnd(48, "w"), PAYMENTS_RECONCILE_TOKEN: SEGREDO };
const REF = "appointment:44444444-4444-4444-8444-444444444444";
const PAG = "55555555-5555-4555-8555-555555555555";
const cob = (extra = {}) => ({ id: "pay_1", status: "PENDING", value: 150, externalReference: REF, dueDate: "2026-11-26", billingType: "PIX", ...extra });
const expirado = () => ({ payment_id: PAG, request_id: "req", status: "vencido", provider_payment_id: "pay_1", amount_cents: 15000, external_reference: REF });

// gets: respostas sucessivas de GET /payments/pay_1 (a ultima se repete). Uma funcao que lanca simula resposta inconclusiva.
function montar({ guarda, semGuarda = false, semConcluir = false, aoConsultar = () => {}, gets = [() => cob(), () => cob({ deleted: true })], deleteStatus = 200, concluirErro = false } = {}) {
  const fetches = []; const liberadas = []; const ordem = []; const marcadores = []; let n = 0;
  const deps = {
    env: (k) => ENV[k],
    fetch: async (url, init) => {
      const chave = `${init.method} ${new URL(url).pathname.replace(/^\/v3/, "")}`;
      fetches.push(chave); ordem.push(chave);
      if (chave === "GET /payments/pay_1") { n += 1; aoConsultar(n); return Response.json(gets[Math.min(n - 1, gets.length - 1)]()); }
      if (chave === "DELETE /payments/pay_1") return deleteStatus === 200 ? Response.json({ deleted: true, id: "pay_1" }) : new Response("{}", { status: deleteStatus });
      return chave === "GET /payments" ? Response.json({ data: [], hasMore: false }) : new Response("{}", { status: 404 });
    },
    agora: () => new Date("2026-11-25T12:00:00Z"),
    listarConferir: async () => [], listarExpirados: async () => [expirado()], registrarId: async () => ({}),
    aplicarEvento: async () => ({ resultado: "aplicado" }), abrirRevisao: async () => true,
    liberarReserva: async (id) => { ordem.push("LIBERAR"); liberadas.push(id); return "liberada"; }, desconhecidas: async () => [],
    ...(guarda && !semGuarda ? { guardarCancelamento: async (id, ate) => { ordem.push("GUARDA"); marcadores.push(["guarda", id, ate instanceof Date]); return guarda(); } } : {}),
    ...(semConcluir ? {} : { concluirCancelamento: async (id, r) => { ordem.push(`MARCADOR:${r}`); marcadores.push([r, id]); if (concluirErro) throw new Error("falha_marcador_cancelamento"); } }),
  };
  const handler = criarReconciliadorHandler(deps);
  return { chamar: async () => (await handler(new Request("https://edge.example", { method: "POST", headers: { "x-reconcile-token": SEGREDO } }))).json(), fetches, liberadas, ordem, marcadores, deletes: () => fetches.filter((f) => f.startsWith("DELETE")), posts: () => fetches.filter((f) => f === "POST /payments") };
}
const inconclusiva = () => { throw new Error("rede"); };

test("guarda | 'liberado' deixa cancelar: guarda -> DELETE -> marcador concluido -> liberacao; nunca cria cobranca", async () => {
  const m = montar({ guarda: () => "liberado" });
  const corpo = await m.chamar();
  assert.deepEqual([corpo.canceladas_no_asaas, corpo.reservas_liberadas, m.deletes().length, m.posts().length], [1, 1, 1, 0]);
  assert.deepEqual(m.marcadores[0], ["guarda", PAG, true]);
  assert.deepEqual(m.ordem.filter((o) => ["GUARDA", "DELETE /payments/pay_1", "MARCADOR:concluido", "LIBERAR"].includes(o)), ["GUARDA", "DELETE /payments/pay_1", "MARCADOR:concluido", "LIBERAR"]);
});

test("guarda | quarentena aberta DEPOIS da listagem e DURANTE a consulta ao Asaas: nada e cancelado nem liberado", async () => {
  let quarentena = false;
  const m = montar({ guarda: () => (quarentena ? "em_quarentena_financeira" : "liberado"), aoConsultar: () => { quarentena = true; } });
  const corpo = await m.chamar();
  assert.deepEqual([m.deletes().length, corpo.canceladas_no_asaas, corpo.reservas_liberadas, m.liberadas.length, corpo.protegidos_quarentena, corpo.cancelamentos_evitados], [0, 0, 0, 0, 1, 1]);
  assert.equal(m.posts().length, 0);
  assert.equal(m.marcadores.some(([k]) => k !== "guarda"), false, "sem DELETE nao ha marcador a resolver");
});

test("guarda | so o texto exato 'liberado' autoriza: cancelamento em andamento, pagamento mantido, prazo, estado, inexistente, lixo, undefined e null nunca cancelam", async () => {
  for (const g of ["em_quarentena_financeira", "cancelamento_em_andamento", "prazo_nao_venceu", "estado_nao_cancelavel", "inexistente", "qualquer-coisa", "LIBERADO", "", true, undefined, null]) {
    const m = montar({ guarda: () => g });
    const corpo = await m.chamar();
    assert.deepEqual([m.deletes().length, m.liberadas.length, corpo.canceladas_no_asaas], [0, 0, 0], String(g));
  }
});

test("guarda | erro ou excecao na guarda: falha fechada (nada cancelado, erro contado)", async () => {
  const m = montar({ guarda: () => { throw new Error("banco indisponivel"); } });
  const corpo = await m.chamar();
  assert.deepEqual([m.deletes().length, m.liberadas.length, corpo.erros >= 1], [0, 0, true]);
});

test("guarda | DEPENDENCIA AUSENTE (sem guardarCancelamento) tambem e falha fechada: nenhum DELETE, erro contado", async () => {
  const m = montar({ guarda: () => "liberado", semGuarda: true });
  const corpo = await m.chamar();
  assert.deepEqual([m.deletes().length, m.liberadas.length, corpo.canceladas_no_asaas, corpo.erros >= 1], [0, 0, 0, true]);
});

test("marcador | DELETE recusado e cobranca ainda viva: 'recusado'; nada liberado", async () => {
  const m = montar({ guarda: () => "liberado", deleteStatus: 500, gets: [() => cob(), () => cob()] });
  const corpo = await m.chamar();
  assert.deepEqual(m.marcadores.filter(([k]) => k !== "guarda").map(([k]) => k), ["recusado"]);
  assert.deepEqual([corpo.canceladas_no_asaas, m.liberadas.length], [0, 0]);
});

test("marcador | DELETE recusado e a reconsulta falha: 'inconclusivo' (reserva mantida)", async () => {
  const m = montar({ guarda: () => "liberado", deleteStatus: 500, gets: [() => cob(), inconclusiva] });
  const corpo = await m.chamar();
  assert.deepEqual(m.marcadores.filter(([k]) => k !== "guarda").map(([k]) => k), ["inconclusivo"]);
  assert.deepEqual([corpo.canceladas_no_asaas, m.liberadas.length], [0, 0]);
});

test("marcador | DELETE aceito mas a consulta posterior falha: 'inconclusivo', sem liberar", async () => {
  const m = montar({ guarda: () => "liberado", gets: [() => cob(), inconclusiva] });
  const corpo = await m.chamar();
  assert.deepEqual(m.marcadores.filter(([k]) => k !== "guarda").map(([k]) => k), ["inconclusivo"]);
  assert.deepEqual([corpo.cancelamento_inconclusivo, m.liberadas.length], [1, 0]);
});

test("marcador | DELETE aceito mas a cobranca NAO aparece removida: 'inconclusivo', sem liberar", async () => {
  const m = montar({ guarda: () => "liberado", gets: [() => cob(), () => cob()] });
  await m.chamar();
  assert.deepEqual(m.marcadores.filter(([k]) => k !== "guarda").map(([k]) => k), ["inconclusivo"]);
  assert.equal(m.liberadas.length, 0);
});

test("marcador | falha ao resolver o marcador nao derruba a rodada nem liberta por engano: erro contado, marcador expira como inconclusivo", async () => {
  const m = montar({ guarda: () => "liberado", gets: [() => cob(), inconclusiva], concluirErro: true });
  const corpo = await m.chamar();
  assert.ok(corpo.erros >= 1);
  assert.equal(m.liberadas.length, 0);
});

test("rpc | guardarCancelamento: chama pay_begin_external_cancel; contrato fechado; funcao ausente, erro, excecao e lixo NUNCA liberam", async () => {
  const chamadas = [];
  const mk = (resposta) => criarDepsSupabase({ rpc: async (nome, args) => { chamadas.push([nome, args]); if (resposta instanceof Error) throw resposta; return resposta; } });
  const ate = new Date("2026-11-25T11:50:00Z");
  assert.equal(await mk({ data: "liberado", error: null }).guardarCancelamento(PAG, ate), "liberado");
  assert.deepEqual(chamadas[0], ["pay_begin_external_cancel", { p_payment_id: PAG, p_now: ate.toISOString() }]);
  for (const ok of ["em_quarentena_financeira", "cancelamento_em_andamento", "prazo_nao_venceu", "estado_nao_cancelavel", "inexistente"]) {
    assert.equal(await mk({ data: ok, error: null }).guardarCancelamento(PAG), ok);
  }
  for (const ruim of [{ data: null, error: { code: "PGRST202" } }, { data: null, error: { code: "42883" } }, { data: null, error: { code: "57014" } },
    { data: "novo_valor", error: null }, { data: true, error: null }, { data: null, error: null }, new Error("rede")]) {
    assert.equal(await mk(ruim).guardarCancelamento(PAG, ate), "erro", String(ruim?.error?.code ?? ruim?.data ?? ruim));
  }
});

test("rpc | concluirCancelamento: chama pay_finish_external_cancel; erro ou retorno nao booleano LANCA", async () => {
  const chamadas = [];
  const mk = (resposta) => criarDepsSupabase({ rpc: async (nome, args) => { chamadas.push([nome, args]); return resposta; } });
  const ate = new Date("2026-11-25T11:50:00Z");
  await mk({ data: true, error: null }).concluirCancelamento(PAG, "concluido", ate);
  assert.deepEqual(chamadas[0], ["pay_finish_external_cancel", { p_payment_id: PAG, p_outcome: "concluido", p_now: ate.toISOString() }]);
  await mk({ data: false, error: null }).concluirCancelamento(PAG, "inconclusivo");
  for (const ruim of [{ data: null, error: { code: "PGRST202" } }, { data: null, error: null }, { data: "ok", error: null }]) {
    await assert.rejects(() => mk(ruim).concluirCancelamento(PAG, "recusado"), /marcador_cancelamento/);
  }
});

test("codigo | um unico ponto de cancelamento externo, sempre depois da guarda; sem POST de cobranca; rpc.ts nao libera por funcao ausente", () => {
  const h = readFileSync(new URL("../../supabase/functions/reconcile-appointment-payments/handler.ts", import.meta.url), "utf8");
  assert.equal((h.match(/cancelarCobranca\(/g) ?? []).length, 1, "um unico ponto de cancelamento externo");
  assert.ok(h.indexOf("guardarCancelamento(x.payment_id") < h.indexOf("asaas.cancelarCobranca("), "a guarda vem antes do DELETE");
  assert.match(h, /typeof deps\.guardarCancelamento === "function"[\s\S]{0,160}: "erro"/, "dependencia ausente = erro");
  assert.equal(/criarCobranca|POST \/payments/.test(h.replace(/\/\/.*$/gm, "")), false);
  const r = readFileSync(new URL("../../supabase/functions/reconcile-appointment-payments/rpc.ts", import.meta.url), "utf8");
  const corpo = r.slice(r.indexOf("guardarCancelamento: async"), r.indexOf("concluirCancelamento: async"));
  assert.equal(/"liberado"\s*:/.test(corpo.replace(/\/\/.*$/gm, "")) || /\?\s*"liberado"/.test(corpo), false, "nenhum caminho de erro devolve 'liberado'");
  assert.equal(/PGRST202|42883/.test(corpo.replace(/\/\/.*$/gm, "")), false, "funcao ausente nao e tratada como liberacao");
  const c = readFileSync(new URL("../../supabase/functions/create-appointment-payment/handler.ts", import.meta.url), "utf8");
  assert.match(c, /PT410[\s\S]{0,200}prazo_curto|prazo_curto/);
});
