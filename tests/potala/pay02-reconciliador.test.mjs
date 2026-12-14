import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { criarReconciliadorHandler } from "../../supabase/functions/reconcile-appointment-payments/handler.ts";
import { criarDepsSupabase } from "../../supabase/functions/reconcile-appointment-payments/rpc.ts";

/*
 * PAY-02 | Reconciliador. Tudo com fetch simulado e dependencias em memoria: nenhuma rede, nenhuma credencial real.
 * Garantia central testada: o reconciliador NUNCA cria cobranca (nenhum POST /payments) e NUNCA libera horario sem prova.
 */
const CHAVE = "chave_sbx_FICTICIA_".padEnd(48, "s");
const TOKEN_WH = "token-webhook-FICTICIO-".padEnd(48, "w");
const SEGREDO = "segredo-reconciliador-FICTICIO-".padEnd(48, "r");
const ENV = { PAYMENTS_ENABLED: "true", ASAAS_ENV: "sandbox", ASAAS_API_KEY: CHAVE, ASAAS_WEBHOOK_TOKEN: TOKEN_WH, PAYMENTS_RECONCILE_TOKEN: SEGREDO };
const REF = "appointment:44444444-4444-4444-8444-444444444444";
const PAG = "55555555-5555-4555-8555-555555555555";

test("agendamento preparado | nasce pausado, usa Vault e nao versiona token", () => {
  const sql = readFileSync(new URL("../../ops/payments/reconciliation/01-criar-segredo-e-job.sql", import.meta.url), "utf8");
  assert.match(sql, /begin;[\s\S]*cron\.schedule[\s\S]*active := false[\s\S]*commit;/i,
    "agendamento e pausa precisam ficar invisiveis ate o mesmo commit");
  assert.match(sql, /vault\.decrypted_secrets[\s\S]*potala_pay_reconcile_token/);
  assert.match(sql, /'\*\/5 \* \* \* \*'/);
  assert.doesNotMatch(sql, /PAYMENTS_RECONCILE_TOKEN\s*=\s*\S+/);
});

test("aplicador operacional | recupera token apenas do DPAPI e limpa memoria/ambiente", () => {
  const ps = readFileSync(new URL("../../ops/payments/reconciliation/aplicar-reconciliacao.ps1", import.meta.url), "utf8");
  assert.match(ps, /payments-reconcile-token\.dpapi/);
  assert.match(ps, /ConvertTo-SecureString/);
  assert.match(ps, /SecureStringToBSTR/);
  assert.match(ps, /ZeroFreeBSTR/);
  assert.match(ps, /Remove-Item Env:PAY_RECONCILE_TOKEN/);
  assert.doesNotMatch(ps, /pay03-travado\.env/);
  assert.doesNotMatch(ps, /PAYMENTS_RECONCILE_TOKEN\s*=/);
});

const cob = (extra = {}) => ({ id: "pay_1", status: "PENDING", value: 150, externalReference: REF, dueDate: "2026-11-26", billingType: "PIX", ...extra });
// Respostas em sequencia (a ultima se repete): modela a cobranca REAL mudando entre a consulta previa e o cancelamento.
const seq = (...rs) => { let i = 0; return () => rs[Math.min(i++, rs.length - 1)]; };
const linha = (extra = {}) => ({ payment_id: PAG, provider_payment_id: "pay_1", external_reference: REF, status: "aguardando_pagamento", amount_cents: 15000, pix_ready: true, motivo: "conferir", ...extra });
const expirado = (extra = {}) => ({ payment_id: PAG, request_id: "req", status: "aguardando_pagamento", provider_payment_id: "pay_1", amount_cents: 15000, external_reference: REF, ...extra });

function montar({ env = ENV, rotas = {}, conferir = [], expirados = [], liberar = "liberada", desconhecidas = null, registrarErro = false, eventoResultado = "aplicado", tentativas = null, lease = null, ttlLease = null, guarda = "liberado", marcadorErro = false } = {}) {
  const marcadores = [];
  const fetches = []; const atesLista = []; const atesLiberar = []; const eventos = []; const revisoes = []; const liberadas = []; const registros = []; const logs = [];
  let chamadasLease = 0;
  const deps = {
    env: (n) => env[n],
    fetch: async (url, init) => {
      const caminho = new URL(url).pathname.replace(/^\/v3/, "");
      const chave = `${init.method} ${caminho}`;
      fetches.push({ chave, url, headers: init.headers, body: init.body ?? null });
      const r = rotas[chave] ?? rotas[`${init.method} *`];
      if (r === undefined) return new Response("{}", { status: 404 });
      const v = await (typeof r === "function" ? r(url, init) : r);
      if (v instanceof Error) throw v;
      return v instanceof Response ? v.clone() : Response.json(v);
    },
    agora: () => new Date("2026-11-25T12:00:00Z"),
    listarConferir: async () => conferir.map((l) => ({ ...l })),
    listarExpirados: async (ate) => { atesLista.push(ate); return expirados; },
    registrarId: async (...a) => { registros.push(a); return registrarErro ? { error: true } : {}; },
    aplicarEvento: async (e) => { eventos.push(e); return { resultado: eventoResultado }; },
    abrirRevisao: async (...a) => { revisoes.push(a); },
    liberarReserva: async (id, ate) => { liberadas.push(id); atesLiberar.push(ate); return liberar; },
    // FIN-PROD-10D: guarda obrigatoria (falha fechada) e marcador de cancelamento externo; por padrao autorizam, como o banco faria
    // para uma cobranca vencida sem quarentena.
    guardarCancelamento: async (id) => { marcadores.push(["guarda", id]); if (guarda instanceof Error) throw guarda; return guarda; },
    concluirCancelamento: async (id, tentativa, r) => { marcadores.push([r, id]); if (marcadorErro) throw new Error("falha_marcador_cancelamento"); return true; },
    desconhecidas: async (itens) => (desconhecidas ? desconhecidas(itens) : []),
    log: (l) => logs.push(l),
    // Opcionais: so existem quando o teste os pede (os demais testes rodam exatamente como antes).
    ...(tentativas ? { registrarTentativa: async (id, ok, motivo) => { tentativas.push([id, ok, motivo]); } } : {}),
    ...(lease ? { adquirirLease: async (holder, ttl) => lease(++chamadasLease, holder, ttl), encerrarLease: async () => {}, ...(ttlLease ? { leaseTtlSegundos: () => ttlLease } : {}) } : {}),
  };
  const handler = criarReconciliadorHandler(deps);
  const chamar = (metodo = "POST", token = SEGREDO) => handler(new Request("https://edge.example", { method: metodo, headers: token === null ? {} : { "x-reconcile-token": token } }));
  return { chamar, marcadores, fetches, atesLista, atesLiberar, eventos, revisoes, liberadas, registros, logs, tipos: () => revisoes.map((r) => r[2]), posts: () => fetches.filter((f) => f.chave === "POST /payments"), deletes: () => fetches.filter((f) => f.chave.startsWith("DELETE")), escritas: () => fetches.filter((f) => !f.chave.startsWith("GET ") && !f.chave.startsWith("DELETE ")) };
}

/* ---------------- Autenticacao e travas ---------------- */
test("reconciliador | so POST; sem integracao ativa ou sem segredo proprio valido: 503 fechado e zero chamadas", async () => {
  assert.equal((await montar().chamar("GET")).status, 405);
  const casos = [
    { ...ENV, PAYMENTS_ENABLED: "false" },
    { ...ENV, PAYMENTS_RECONCILE_TOKEN: undefined },
    { ...ENV, PAYMENTS_RECONCILE_TOKEN: "curto" },
    { ...ENV, PAYMENTS_RECONCILE_TOKEN: `${SEGREDO} x` },
    { ...ENV, PAYMENTS_RECONCILE_TOKEN: CHAVE },
    { ...ENV, PAYMENTS_RECONCILE_TOKEN: TOKEN_WH },
    { ...ENV, ASAAS_ENV: "production" }, // sem a confirmacao explicita de producao
  ];
  for (const env of casos) {
    const m = montar({ env, conferir: [linha()], expirados: [expirado()] });
    assert.equal((await m.chamar()).status, 503, JSON.stringify(Object.keys(env).filter((k) => env[k] === undefined)));
    assert.equal(m.fetches.length + m.eventos.length + m.liberadas.length, 0);
  }
});

test("reconciliador | token errado, ausente ou parecido: 401 sem tocar em nada; a API Key nao serve de token", async () => {
  for (const t of [null, "", "errado", SEGREDO.slice(0, -1), `${SEGREDO}x`, CHAVE, TOKEN_WH]) {
    const m = montar({ conferir: [linha()], expirados: [expirado()] });
    assert.equal((await m.chamar("POST", t)).status, 401, String(t));
    assert.equal(m.fetches.length + m.eventos.length + m.liberadas.length, 0);
  }
});

/* ---------------- A) Sem id ---------------- */
test("sem_id | achou exatamente uma com valor e referencia certos: vincula e recupera o QR; nunca cria", async () => {
  const m = montar({ conferir: [linha({ provider_payment_id: null, pix_ready: false, motivo: "sem_id" })], rotas: {
    "GET /payments": { data: [cob()] }, "GET /payments/pay_1/pixQrCode": { encodedImage: "aW1n", payload: "000201", expirationDate: "2099-12-01 10:00:00" } } });
  const corpo = await (await m.chamar()).json();
  assert.deepEqual([corpo.vinculadas, corpo.qr_recuperados, corpo.erros], [1, 1, 0]);
  assert.deepEqual(m.registros.map((r) => [r[0], r[1], r[2] === null ? "sem-qr" : "com-qr"]), [[PAG, "pay_1", "sem-qr"], [PAG, "pay_1", "com-qr"]]);
  assert.equal(m.posts().length, 0);
  assert.equal(m.revisoes.length, 0);
});

test("sem_id | nenhuma encontrada: abre revisao e NAO cancela, NAO cria, NAO libera (ausencia nao e prova)", async () => {
  const m = montar({ conferir: [linha({ provider_payment_id: null, motivo: "sem_id" })], rotas: { "GET /payments": { data: [] } } });
  const corpo = await (await m.chamar()).json();
  assert.deepEqual(m.tipos(), ["sem_id_no_provedor"]);
  assert.deepEqual([corpo.revisoes_abertas, m.eventos.length, m.liberadas.length, m.posts().length, m.registros.length], [1, 0, 0, 0, 0]);
  assert.equal(m.fetches.some((f) => f.chave.startsWith("DELETE")), false);
});

test("sem_id | varias encontradas: nao escolhe; revisao multiplas_no_provedor", async () => {
  const m = montar({ conferir: [linha({ provider_payment_id: null, motivo: "sem_id" })], rotas: { "GET /payments": { data: [cob(), cob({ id: "pay_2" })] } } });
  await m.chamar();
  assert.deepEqual(m.tipos(), ["multiplas_no_provedor"]);
  assert.deepEqual([m.registros.length, m.posts().length], [0, 0]);
});

test("sem_id | valor ou referencia diferentes: divergencia financeira e NAO vincula", async () => {
  for (const diferente of [{ value: 149.99 }, { externalReference: "appointment:outra" }]) {
    const m = montar({ conferir: [linha({ provider_payment_id: null, motivo: "sem_id" })], rotas: { "GET /payments": { data: [cob(diferente)] } } });
    await m.chamar();
    assert.deepEqual(m.tipos(), ["divergencia_financeira"], JSON.stringify(diferente));
    assert.equal(m.registros.length, 0);
  }
});

test("sem_id | timeout na consulta ao Asaas: conta erro, nao abre 'sem cobranca', nao cancela e nao cria", async () => {
  const m = montar({ conferir: [linha({ provider_payment_id: null, motivo: "sem_id" })], rotas: { "GET /payments": new Error("timeout") } });
  const corpo = await (await m.chamar()).json();
  assert.equal(corpo.erros >= 1, true);
  assert.deepEqual([m.revisoes.length, m.registros.length, m.liberadas.length, m.posts().length], [0, 0, 0, 0]);
});

test("sem_id | falha ao gravar o vinculo: erro contado e nada mais acontece", async () => {
  const m = montar({ registrarErro: true, conferir: [linha({ provider_payment_id: null, motivo: "sem_id" })], rotas: { "GET /payments": { data: [cob()] } } });
  const corpo = await (await m.chamar()).json();
  assert.deepEqual([corpo.vinculadas, corpo.erros, m.fetches.filter((f) => f.chave.endsWith("pixQrCode")).length], [0, 1, 0]);
});

/* ---------------- A) Sem QR e conferencia de status ---------------- */
test("sem_qr | busca o QR da cobranca ja vinculada e grava; falha no QR nunca cancela", async () => {
  const ok = montar({ conferir: [linha({ motivo: "sem_qr", pix_ready: false })], rotas: { "GET /payments/pay_1/pixQrCode": { encodedImage: "aW1n", payload: "000201", expirationDate: "2099-12-01 10:00:00" } } });
  assert.equal((await (await ok.chamar()).json()).qr_recuperados, 1);
  const ruim = montar({ conferir: [linha({ motivo: "sem_qr", pix_ready: false })], rotas: { "GET /payments/pay_1/pixQrCode": new Error("timeout") } });
  const corpo = await (await ruim.chamar()).json();
  assert.deepEqual([corpo.erros >= 1, ruim.eventos.length, ruim.liberadas.length, ruim.fetches.some((f) => f.chave.startsWith("DELETE"))], [true, 0, 0, false]);
});

test("conferir | evento perdido: aplica o status real pela mesma funcao do webhook, com id deterministico (idempotente)", async () => {
  const casos = [["RECEIVED", "PAYMENT_RECEIVED"], ["CONFIRMED", "PAYMENT_CONFIRMED"], ["OVERDUE", "PAYMENT_OVERDUE"], ["REFUNDED", "PAYMENT_REFUNDED"]];
  for (const [statusAsaas, evento] of casos) {
    const m = montar({ conferir: [linha()], rotas: { "GET /payments/pay_1": cob({ status: statusAsaas }) } });
    await m.chamar();
    assert.equal(m.eventos.length, 1, statusAsaas);
    assert.deepEqual(m.eventos[0], { eventId: `recon:pay_1:${statusAsaas}`, evento, provedorId: "pay_1", referenciaExterna: REF, valorCentavos: 15000, statusAsaas, billingType: "PIX" });
    assert.equal(m.posts().length, 0);
  }
});

test("conferir | status igual ao interno, status desconhecido ou reembolso em andamento", async () => {
  const igual = montar({ conferir: [linha()], rotas: { "GET /payments/pay_1": cob({ status: "PENDING" }) } });
  await igual.chamar(); assert.equal(igual.eventos.length, 0);
  const novo = montar({ conferir: [linha()], rotas: { "GET /payments/pay_1": cob({ status: "STATUS_NOVO_DO_FUTURO" }) } });
  await novo.chamar(); assert.deepEqual([novo.eventos.length, novo.logs.some((l) => l.evento === "recon_status_desconhecido")], [0, true]);
  const reembolso = montar({ conferir: [linha({ status: "recebido" })], rotas: { "GET /payments/pay_1": cob({ status: "REFUND_REQUESTED" }) } });
  await reembolso.chamar(); assert.equal(reembolso.eventos[0].evento, "PAYMENT_REFUND_IN_PROGRESS");
});

test("conferir | evidencia divergente (valor, referencia, identidade ou meio): INTERROMPE a aplicacao, abre revisao e conta como falha, nunca como sucesso", async () => {
  for (const [extra, campo] of [[{ value: 99 }, "valor"], [{ externalReference: "appointment:outra" }, "referencia_externa"], [{ id: "pay_outra" }, "identidade"], [{ billingType: "BOLETO" }, "meio_de_pagamento"]]) {
    // Status RECEIVED: sem a protecao, o evento de recebimento seria aplicado e o item contaria como sucesso.
    const tentativas = [];
    const m = montar({ tentativas, conferir: [linha()], rotas: { "GET /payments/pay_1": cob({ ...extra, status: "RECEIVED" }) } });
    const corpo = await (await m.chamar()).json();
    assert.deepEqual(m.tipos(), ["divergencia_financeira"], campo);
    assert.equal(m.revisoes[0][3].campo, campo);
    assert.equal(m.eventos.length, 0, `${campo}: nenhum evento pode ser aplicado`);
    assert.deepEqual(tentativas, [[PAG, false, "divergencia_financeira"]], `${campo}: uma unica anotacao, de FALHA`);
    assert.deepEqual([corpo.eventos_aplicados, m.liberadas.length, m.posts().length, m.deletes().length], [0, 0, 0, 0], campo);
  }
});

test("conferir | cobranca coerente com o banco: segue o fluxo normal e conta como sucesso", async () => {
  const tentativas = [];
  const m = montar({ tentativas, conferir: [linha()], rotas: { "GET /payments/pay_1": cob({ status: "RECEIVED" }) } });
  await m.chamar();
  assert.deepEqual([m.eventos.map((e) => e.evento), tentativas], [["PAYMENT_RECEIVED"], [[PAG, true, null]]]);
});

test("aplicar | o evento leva a referencia, o valor e o meio de pagamento REAIS do provedor (nunca os locais)", async () => {
  // HOM-PROD-07C: toda resposta aplicada ja foi validada contra o banco; o que segue e exatamente o que o provedor disse.
  // A resposta divergente nunca chega a ser aplicada (ver os testes "DELETE recusado" abaixo).
  const m = montar({ expirados: [expirado()], rotas: {
    "DELETE /payments/pay_1": new Response("{}", { status: 400 }),
    "GET /payments/pay_1": seq(cob(), cob({ status: "RECEIVED" })) } });
  await m.chamar();
  assert.equal(m.eventos.length, 1);
  assert.deepEqual([m.eventos[0].provedorId, m.eventos[0].referenciaExterna, m.eventos[0].valorCentavos, m.eventos[0].billingType], ["pay_1", REF, 15000, "PIX"]);
  assert.equal(m.liberadas.length, 0);
});

test("aplicar | meio de pagamento ausente na resposta segue como nulo (nao e preenchido com PIX)", async () => {
  const m = montar({ conferir: [linha()], rotas: { "GET /payments/pay_1": cob({ status: "RECEIVED", billingType: undefined }) } });
  await m.chamar();
  assert.deepEqual([m.eventos.length, m.eventos[0]?.billingType], [1, null]);
});

test("conferir | cobranca removida no Asaas: aplica PAYMENT_DELETED so se o banco ainda nao esta cancelado", async () => {
  const a = montar({ conferir: [linha()], rotas: { "GET /payments/pay_1": cob({ deleted: true }) } });
  await a.chamar(); assert.equal(a.eventos[0].evento, "PAYMENT_DELETED");
  const b = montar({ conferir: [linha({ status: "cancelado" })], rotas: { "GET /payments/pay_1": cob({ deleted: true }) } });
  await b.chamar(); assert.equal(b.eventos.length, 0);
});

test("conferir | resultado 'duplicado'/'sem_mudanca' nao conta como evento aplicado (reexecucao e inofensiva)", async () => {
  const m = montar({ eventoResultado: "duplicado", conferir: [linha()], rotas: { "GET /payments/pay_1": cob({ status: "RECEIVED" }) } });
  assert.equal((await (await m.chamar()).json()).eventos_aplicados, 0);
});

/* ---------------- B) Reservas expiradas ---------------- */
test("expirada | consulta a cobranca real, cancela no Asaas, confirma a remocao, aplica PAYMENT_DELETED e so depois libera (nessa ordem)", async () => {
  const ordem = [];
  const m = montar({ expirados: [expirado()], rotas: {
    "DELETE /payments/pay_1": () => { ordem.push("delete"); return { deleted: true, id: "pay_1" }; },
    "GET /payments/pay_1": (() => { let n = 0; return () => { ordem.push("get"); return n++ === 0 ? cob() : cob({ deleted: true }); }; })() } });
  const orig = m.eventos.push.bind(m.eventos); m.eventos.push = (e) => { ordem.push("evento"); return orig(e); };
  const origL = m.liberadas.push.bind(m.liberadas); m.liberadas.push = (x) => { ordem.push("liberar"); return origL(x); };
  const corpo = await (await m.chamar()).json();
  assert.deepEqual(ordem, ["get", "delete", "get", "evento", "liberar"]);
  assert.deepEqual([corpo.canceladas_no_asaas, corpo.reservas_liberadas, m.eventos[0].evento, m.posts().length], [1, 1, "PAYMENT_DELETED", 0]);
});

test("expirada | pagamento chega entre a consulta e o cancelamento, Asaas recusa a exclusao: confere o status real, abre revisao e NUNCA libera", async () => {
  const m = montar({ expirados: [expirado()], rotas: { "DELETE /payments/pay_1": new Response("{}", { status: 400 }), "GET /payments/pay_1": seq(cob(), cob({ status: "RECEIVED" })) } });
  const corpo = await (await m.chamar()).json();
  assert.deepEqual(m.tipos(), ["falha_cancelamento_hold"]);
  assert.equal(m.eventos[0].evento, "PAYMENT_RECEIVED");
  assert.deepEqual([m.liberadas.length, corpo.reservas_liberadas], [0, 0]);
});

test("expirada | timeout na exclusao: resultado inconclusivo, revisao aberta e horario mantido", async () => {
  const m = montar({ expirados: [expirado()], rotas: { "DELETE /payments/pay_1": new Error("timeout"), "GET /payments/pay_1": new Error("timeout") } });
  await m.chamar();
  assert.deepEqual(m.tipos(), ["falha_cancelamento_hold"]);
  assert.deepEqual([m.liberadas.length, m.eventos.length], [0, 0]);
});

/* ---------------- B) HOM-PROD-07: protecao contra cancelamento indevido ---------------- */
const nenhumaEscrita = (m) => assert.deepEqual([m.deletes().length, m.posts().length, m.escritas().length], [0, 0, 0]);

test("protecao B | consulta previa mostra dinheiro/analise (recebido, confirmado, em analise): NAO cancela, aplica o estado real e NAO libera", async () => {
  for (const [status, evento] of [["RECEIVED", "PAYMENT_RECEIVED"], ["CONFIRMED", "PAYMENT_CONFIRMED"], ["AWAITING_RISK_ANALYSIS", "PAYMENT_AUTHORIZED"]]) {
    const m = montar({ expirados: [expirado()], rotas: { "GET /payments/pay_1": cob({ status }) } });
    const corpo = await (await m.chamar()).json();
    nenhumaEscrita(m);
    assert.deepEqual([m.eventos.map((e) => e.evento), m.liberadas.length, m.tipos()], [[evento], 0, []], status);
    assert.deepEqual([corpo.canceladas_no_asaas, corpo.reservas_liberadas, corpo.cancelamentos_evitados], [0, 0, 1], status);
  }
});

test("protecao B | estorno e contestacao na consulta previa: NAO cancela, aplica o estado real e NAO libera", async () => {
  for (const [status, evento] of [["REFUND_REQUESTED", "PAYMENT_REFUND_IN_PROGRESS"], ["REFUND_IN_PROGRESS", "PAYMENT_REFUND_IN_PROGRESS"], ["REFUNDED", "PAYMENT_REFUNDED"], ["CHARGEBACK_REQUESTED", "PAYMENT_CHARGEBACK_REQUESTED"]]) {
    const m = montar({ expirados: [expirado()], rotas: { "GET /payments/pay_1": cob({ status }) } });
    await m.chamar();
    nenhumaEscrita(m);
    assert.deepEqual([m.eventos.map((e) => e.evento), m.liberadas.length], [[evento], 0], status);
  }
});

test("protecao B | consulta previa inconclusiva (timeout, 5xx, 404): NAO cancela, NAO libera, nenhum evento e revisao para o Owner", async () => {
  for (const resposta of [new Error("timeout"), new Response("{}", { status: 500 }), new Response("{}", { status: 404 })]) {
    const m = montar({ expirados: [expirado()], rotas: { "GET /payments/pay_1": resposta } });
    const corpo = await (await m.chamar()).json();
    nenhumaEscrita(m);
    assert.deepEqual([m.tipos(), m.liberadas.length, m.eventos.length, corpo.cancelamentos_evitados], [["falha_cancelamento_hold"], 0, 0, 1]);
    assert.equal(m.revisoes[0][3].etapa, "consulta_previa");
  }
});

test("protecao B | status desconhecido do Asaas: NAO cancela, NAO libera e abre revisao", async () => {
  const m = montar({ expirados: [expirado()], rotas: { "GET /payments/pay_1": cob({ status: "STATUS_NOVO_DO_ASAAS" }) } });
  await m.chamar();
  nenhumaEscrita(m);
  assert.deepEqual([m.tipos(), m.liberadas.length, m.eventos.length], [["falha_cancelamento_hold"], 0, 0]);
});

test("protecao B | cobranca com id, valor ou referencia diferentes do banco: NAO cancela, NAO libera, revisao de divergencia", async () => {
  for (const extra of [{ value: 1 }, { externalReference: "appointment:outra-coisa" }, { id: "pay_outra" }]) {
    const m = montar({ expirados: [expirado()], rotas: { "GET /payments/pay_1": cob(extra) } });
    await m.chamar();
    nenhumaEscrita(m);
    assert.deepEqual([m.tipos(), m.liberadas.length, m.eventos.length], [["divergencia_financeira"], 0, 0], JSON.stringify(extra));
  }
});

test("protecao B | ja removida no Asaas: alinha o banco (PAYMENT_DELETED) sem chamar DELETE e so entao libera", async () => {
  const m = montar({ expirados: [expirado()], rotas: { "GET /payments/pay_1": cob({ deleted: true }) } });
  const corpo = await (await m.chamar()).json();
  nenhumaEscrita(m);
  assert.deepEqual([m.eventos.map((e) => e.evento), m.liberadas.length, corpo.canceladas_no_asaas], [["PAYMENT_DELETED"], 1, 0]);
});

test("protecao B | OVERDUE sem pagamento continua cancelavel (so PENDING/OVERDUE podem ser canceladas)", async () => {
  const m = montar({ expirados: [expirado()], rotas: { "DELETE /payments/pay_1": { deleted: true, id: "pay_1" }, "GET /payments/pay_1": seq(cob({ status: "OVERDUE" }), cob({ deleted: true })) } });
  const corpo = await (await m.chamar()).json();
  assert.deepEqual([m.deletes().length, m.posts().length, m.escritas().length, corpo.canceladas_no_asaas, m.liberadas.length], [1, 0, 0, 1, 1]);
});

test("protecao B | DELETE aceito mas a cobranca nao aparece removida (pagamento no meio): aplica o estado real, abre revisao e NAO libera", async () => {
  const m = montar({ expirados: [expirado()], rotas: { "DELETE /payments/pay_1": { deleted: true, id: "pay_1" }, "GET /payments/pay_1": seq(cob(), cob({ status: "RECEIVED" })) } });
  await m.chamar();
  assert.deepEqual([m.eventos.map((e) => e.evento), m.tipos(), m.liberadas.length], [["PAYMENT_RECEIVED"], ["falha_cancelamento_hold"], 0]);
  assert.equal(m.revisoes[0][3].etapa, "pos_cancelamento");
});

test("protecao B | DELETE aceito e a consulta posterior falha: NAO presume remocao, NAO aplica, NAO libera e abre revisao inconclusiva", async () => {
  for (const falha of [new Error("timeout"), new Response("{}", { status: 500 }), new Response("{}", { status: 404 })]) {
    const m = montar({ expirados: [expirado()], rotas: { "DELETE /payments/pay_1": { deleted: true, id: "pay_1" }, "GET /payments/pay_1": seq(cob(), falha) } });
    const corpo = await (await m.chamar()).json();
    assert.deepEqual([m.deletes().length, m.eventos.length, m.liberadas.length, m.posts().length], [1, 0, 0, 0]);
    assert.deepEqual(m.tipos(), ["falha_cancelamento_hold"]);
    assert.deepEqual([m.revisoes[0][3].etapa, m.revisoes[0][3].motivo, m.revisoes[0][3].delete_aceito], ["pos_cancelamento", "consulta_posterior_inconclusiva", true]);
    assert.deepEqual([corpo.canceladas_no_asaas, corpo.cancelamento_inconclusivo, corpo.reservas_liberadas], [1, 1, 0]);
  }
});

test("protecao B | recuperacao idempotente: depois do DELETE inconclusivo, a rodada seguinte ve a cobranca removida, aplica PAYMENT_DELETED e libera sem novo DELETE", async () => {
  const primeira = montar({ expirados: [expirado()], rotas: { "DELETE /payments/pay_1": { deleted: true, id: "pay_1" }, "GET /payments/pay_1": seq(cob(), new Error("timeout")) } });
  await primeira.chamar();
  assert.deepEqual([primeira.eventos.length, primeira.liberadas.length], [0, 0]);
  // O banco continua 'aguardando_pagamento' (nada foi aplicado), entao a mesma reserva volta na listagem.
  const segunda = montar({ expirados: [expirado()], rotas: { "GET /payments/pay_1": cob({ deleted: true }) } });
  const corpo = await (await segunda.chamar()).json();
  assert.deepEqual([segunda.deletes().length, segunda.eventos.map((e) => e.eventId), segunda.liberadas.length, corpo.reservas_liberadas], [0, ["recon:pay_1:DELETED"], 1, 1]);
});

test("protecao B | recuperacao pelo webhook: o banco ja cancelado pelo PAYMENT_DELETED so libera, sem tocar no Asaas", async () => {
  const m = montar({ expirados: [expirado({ status: "cancelado" })] });
  await m.chamar();
  // (a varredura de orfas, passo C, lista cobrancas por data; nada e consultado ou excluido por id)
  assert.deepEqual([m.fetches.filter((f) => f.chave.includes("pay_1")).length, m.deletes().length, m.liberadas.length], [0, 0, 1]);
});

test("protecao B | pos-cancelamento com identidade, valor, referencia ou meio diferentes (ou meio ausente): NAO aplica e NAO libera", async () => {
  for (const [extra, campo] of [[{ id: "pay_outra" }, "identidade"], [{ value: 1 }, "valor"], [{ externalReference: "appointment:outra" }, "referencia_externa"], [{ billingType: "BOLETO" }, "meio_de_pagamento"], [{ billingType: undefined }, "meio_de_pagamento_ausente"]]) {
    const m = montar({ expirados: [expirado()], rotas: { "DELETE /payments/pay_1": { deleted: true, id: "pay_1" }, "GET /payments/pay_1": seq(cob(), cob({ deleted: true, ...extra })) } });
    await m.chamar();
    assert.deepEqual([m.eventos.length, m.liberadas.length], [0, 0], campo);
    assert.deepEqual(m.tipos(), ["divergencia_financeira"], campo);
    assert.deepEqual([m.revisoes[0][3].etapa, m.revisoes[0][3].campo], ["pos_cancelamento", campo]);
  }
});

test("protecao B | consulta previa sem meio de pagamento ou com meio diferente de PIX: NAO cancela e NAO libera", async () => {
  for (const [extra, campo] of [[{ billingType: "BOLETO" }, "meio_de_pagamento"], [{ billingType: undefined }, "meio_de_pagamento_ausente"]]) {
    const m = montar({ expirados: [expirado()], rotas: { "GET /payments/pay_1": cob(extra) } });
    await m.chamar();
    nenhumaEscrita(m);
    assert.deepEqual([m.tipos(), m.revisoes[0][3].campo, m.liberadas.length, m.eventos.length], [["divergencia_financeira"], campo, 0, 0], campo);
  }
});

test("lease (simulado) | perdido ANTES do DELETE: nenhuma exclusao externa, nenhum evento, nenhuma liberacao", async () => {
  // ttl curto = a execucao reconfirma o lease a cada checagem. Chamada 1 = abrir, 2 = inicio do item, 3 = depois da consulta previa,
  // 4 = antes do DELETE (perdido aqui).
  const m = montar({ ttlLease: 30, lease: (n) => ({ ok: n < 4 }), expirados: [expirado()], rotas: { "DELETE /payments/pay_1": { deleted: true, id: "pay_1" }, "GET /payments/pay_1": cob() } });
  const corpo = await (await m.chamar()).json();
  assert.deepEqual([m.deletes().length, m.eventos.length, m.liberadas.length, corpo.interrompido], [0, 0, 0, "lease_perdido"]);
});

test("lease (simulado) | perdido DEPOIS da resposta do Asaas (resposta chegou tarde): nao grava nem libera; a proxima rodada conclui", async () => {
  // Chamada 1 = abrir, 2 = inicio do item, 3 = depois da consulta previa, 4 = antes da guarda, 5 = depois da guarda e antes do DELETE (11A), 6 = depois da consulta posterior, antes de gravar.
  const m = montar({ ttlLease: 30, lease: (n) => ({ ok: n < 6 }), expirados: [expirado()], rotas: { "DELETE /payments/pay_1": { deleted: true, id: "pay_1" }, "GET /payments/pay_1": seq(cob(), cob({ deleted: true })) } });
  const corpo = await (await m.chamar()).json();
  assert.deepEqual([m.deletes().length, m.eventos.length, m.liberadas.length, corpo.interrompido], [1, 0, 0, "lease_perdido"]);
  const proxima = montar({ expirados: [expirado()], rotas: { "GET /payments/pay_1": cob({ deleted: true }) } });
  await proxima.chamar();
  assert.deepEqual([proxima.deletes().length, proxima.eventos.map((e) => e.evento), proxima.liberadas.length], [0, ["PAYMENT_DELETED"], 1]);
});

test("duas execucoes ao mesmo tempo (simulado, lease compartilhado) | so uma processa; a outra pula sem tocar em nada", async () => {
  // Simulacao em JavaScript: a exclusao mutua REAL do lease no banco esta provada em ops/payments/concorrencia-real.
  let dono = null;
  const lease = (_n, holder) => { if (dono === null || dono === holder) { dono = holder; return { ok: true }; } return { ok: false, ocupado: true }; };
  let soltar; const segura = new Promise((r) => { soltar = r; });
  const rotasA = { "DELETE /payments/pay_1": { deleted: true, id: "pay_1" }, "GET /payments/pay_1": async () => { await segura; return cob(); } };
  const a = montar({ lease, expirados: [expirado()], rotas: rotasA });
  const b = montar({ lease, expirados: [expirado()], rotas: { "DELETE /payments/pay_1": { deleted: true, id: "pay_1" }, "GET /payments/pay_1": cob() } });
  const pa = a.chamar();
  await new Promise((r) => setTimeout(r, 20)); // A ja esta com o lease e parada na consulta previa
  const corpoB = await (await b.chamar()).json();
  assert.deepEqual([corpoB.pulado, b.fetches.length, b.deletes().length, b.eventos.length, b.liberadas.length], ["lease_ocupado", 0, 0, 0, 0]);
  soltar();
  const corpoA = await (await pa).json();
  assert.equal(a.deletes().length, 1);
  assert.equal(corpoA.pulado, undefined);
});

test("protecao B | Asaas fora do ar (todo GET falha): nada e cancelado nem liberado e a execucao termina sem derrubar o restante", async () => {
  const m = montar({ expirados: [expirado(), expirado({ payment_id: "66666666-6666-4666-8666-666666666666", provider_payment_id: "pay_2" })], rotas: { "GET *": new Error("indisponivel") } });
  const resposta = await m.chamar();
  assert.equal(resposta.status, 200);
  nenhumaEscrita(m);
  assert.deepEqual([m.liberadas.length, m.eventos.length, m.tipos()], [0, 0, ["falha_cancelamento_hold", "falha_cancelamento_hold"]]);
});

test("protecao B | so GET e DELETE: nunca POST/PUT/PATCH ao Asaas, mesmo no caminho feliz do cancelamento", async () => {
  const m = montar({ expirados: [expirado()], rotas: { "DELETE /payments/pay_1": { deleted: true, id: "pay_1" }, "GET /payments/pay_1": seq(cob(), cob({ deleted: true })) } });
  await m.chamar();
  assert.deepEqual([m.posts().length, m.escritas().length], [0, 0]);
});

test("protecao B | carencia: a listagem e a liberacao recebem agora menos 15 minutos (a reserva so e tratada depois disso)", async () => {
  const m = montar({ expirados: [expirado({ status: "cancelado" })] });
  await m.chamar();
  assert.equal(m.atesLista[0].toISOString(), "2026-11-25T11:45:00.000Z");
  assert.equal(m.atesLiberar[0].toISOString(), "2026-11-25T11:45:00.000Z");
});

test("expirada | sem id da cobranca: nao assume que nada foi criado; revisao e horario mantido", async () => {
  const m = montar({ expirados: [expirado({ provider_payment_id: null })] });
  await m.chamar();
  assert.deepEqual(m.tipos(), ["hold_expirado_sem_id"]);
  assert.deepEqual([m.liberadas.length, m.fetches.filter((f) => f.chave !== "GET /payments").length], [0, 0]);
});

test("expirada | ja cancelada no banco: nao chama o Asaas, apenas libera o horario", async () => {
  const m = montar({ expirados: [expirado({ status: "cancelado" })] });
  const corpo = await (await m.chamar()).json();
  assert.deepEqual([m.fetches.filter((f) => f.chave.startsWith("DELETE")).length, m.liberadas.length, corpo.reservas_liberadas], [0, 1, 1]);
});

test("expirada | liberacao recusada pelo banco abre revisao; 'outra cobranca aberta' e 'ja tratada' sao apenas logados", async () => {
  const bloqueada = montar({ expirados: [expirado({ status: "cancelado" })], liberar: "cobranca_ativa_encontrada" });
  await bloqueada.chamar(); assert.deepEqual(bloqueada.tipos(), ["liberacao_bloqueada"]);
  for (const motivo of ["outra_cobranca_aberta", "solicitacao_ja_tratada"]) {
    const m = montar({ expirados: [expirado({ status: "cancelado" })], liberar: motivo });
    const corpo = await (await m.chamar()).json();
    assert.deepEqual([m.revisoes.length, corpo.reservas_liberadas, m.logs.some((l) => l.evento === "recon_liberacao_nao_necessaria")], [0, 0, true], motivo);
  }
});

/* ---------------- C) Orfas ---------------- */
test("orfas | cobrancas do Asaas com nossa referencia que o banco desconhece viram revisao; nada e alterado", async () => {
  const m = montar({
    rotas: { "GET /payments": { data: [{ id: "pay_x", externalReference: "appointment:a" }, { id: "pay_y", externalReference: "outro-sistema:1" }, { id: "pay_z" }], hasMore: false } },
    desconhecidas: (itens) => itens.filter((i) => i.id === "pay_x") });
  const corpo = await (await m.chamar()).json();
  assert.equal(corpo.asaas_autenticado, true, "GET autenticado e valido comprova a conexao real");
  assert.deepEqual([corpo.orfas, m.tipos(), m.revisoes[0][1]], [1, ["orfa_no_provedor"], "pay_x"]);
  assert.deepEqual([m.eventos.length, m.liberadas.length, m.posts().length, m.fetches.some((f) => f.chave.startsWith("DELETE"))], [0, 0, 0, false]);
});

test("conectividade | erros=0 nao substitui prova de GET autenticado concluido", async () => {
  const ok = montar({ rotas: { "GET /payments": { data: [], hasMore: false } } });
  const respostaOk = await (await ok.chamar()).json();
  assert.deepEqual([respostaOk.asaas_autenticado, respostaOk.erros], [true, 0]);

  const falha = montar({ rotas: { "GET /payments": new Response("{}", { status: 401 }) } });
  const respostaFalha = await (await falha.chamar()).json();
  assert.deepEqual([respostaFalha.asaas_autenticado, respostaFalha.erros], [false, 1]);
});

test("orfas | so refs com o prefixo appointment: sao enviadas ao banco; paginacao limitada a 5 paginas", async () => {
  let paginas = 0; let recebidas = null;
  const m = montar({
    rotas: { "GET /payments": () => { paginas++; return { data: [{ id: `pay_${paginas}`, externalReference: "appointment:q" }, { id: "alheia", externalReference: "x" }], hasMore: true }; } },
    desconhecidas: (itens) => { recebidas = itens; return []; } });
  await m.chamar();
  assert.equal(paginas, 5);
  assert.deepEqual(recebidas.map((i) => i.id), ["pay_1", "pay_2", "pay_3", "pay_4", "pay_5"]);
});

/* ---------------- Limites e sigilo ---------------- */
test("limite por execucao: no maximo 50 itens por etapa", async () => {
  const conferir = Array.from({ length: 80 }, (_, i) => linha({ payment_id: `p${i}` }));
  const m = montar({ conferir, rotas: { "GET /payments/pay_1": cob({ status: "RECEIVED" }) } });
  await m.chamar();
  assert.equal(m.eventos.length, 50);
});

test("garantia | em nenhum cenario ha POST /payments nem POST /customers (o reconciliador nunca cria nada no Asaas)", async () => {
  const m = montar({
    conferir: [linha({ provider_payment_id: null, motivo: "sem_id" }), linha({ payment_id: "b", motivo: "sem_qr", pix_ready: false }), linha({ payment_id: "c" })],
    expirados: [expirado({ payment_id: "d" }), expirado({ payment_id: "e", provider_payment_id: null })],
    rotas: { "GET /payments": { data: [] }, "GET /payments/pay_1": cob({ status: "RECEIVED" }), "GET /payments/pay_1/pixQrCode": { encodedImage: "x", payload: "y", expirationDate: "2099-12-01 10:00:00" }, "DELETE /payments/pay_1": { deleted: true } } });
  await m.chamar();
  assert.equal(m.fetches.some((f) => f.chave.startsWith("POST ")), false);
  assert.equal(m.fetches.every((f) => f.url.startsWith("https://api-sandbox.asaas.com/v3/") || f.url.startsWith("https://sandbox.asaas.com/api/v3/")), true, m.fetches.map((f) => f.url).join(","));
});

test("sigilo | a chave so vai no header access_token; resposta, logs e revisoes nao a contem nem tem dados pessoais", async () => {
  const m = montar({ conferir: [linha()], expirados: [expirado({ payment_id: "d", provider_payment_id: null })], rotas: { "GET /payments/pay_1": cob({ status: "RECEIVED" }) } });
  const resposta = await (await m.chamar()).text();
  assert.equal(m.fetches.every((f) => f.headers.access_token === CHAVE), true);
  const tudo = JSON.stringify({ resposta, logs: m.logs, revisoes: m.revisoes });
  for (const proibido of [CHAVE, SEGREDO, TOKEN_WH, "cpf", "email"]) assert.equal(tudo.includes(proibido), false, proibido);
});

/* ---------------- PAY-12B | lease, backoff e registro de tentativas ---------------- */
function montarLease({ lease = [], ttl = 30, conferir = [], rotas = {}, tentativaErro = false, encerrarErro = false } = {}) {
  const pedidos = []; const anotacoes = []; const soltos = []; const logs = []; const eventos = [];
  let i = 0;
  const deps = {
    env: (n) => ENV[n],
    fetch: async (url, init) => {
      const caminho = new URL(url).pathname.replace(/^\/v3/, "");
      const r = rotas[`${init.method} ${caminho}`] ?? rotas[`${init.method} *`];
      if (r === undefined) return new Response("{}", { status: 404 });
      const v = typeof r === "function" ? r(url, init) : r;
      if (v instanceof Error) throw v;
      return v instanceof Response ? v.clone() : Response.json(v);
    },
    agora: () => new Date("2026-11-25T12:00:00Z"),
    listarConferir: async () => conferir.map((l) => ({ ...l })),
    listarExpirados: async () => [],
    registrarId: async () => ({}),
    aplicarEvento: async (e) => { eventos.push(e); return { resultado: "aplicado" }; },
    abrirRevisao: async () => {},
    liberarReserva: async () => "liberada",
    desconhecidas: async () => [],
    execucaoId: () => "exec-fixa-1",
    leaseTtlSegundos: () => ttl,
    adquirirLease: async (holder, t) => { pedidos.push({ holder, ttl: t }); const r = lease[Math.min(i, lease.length - 1)]; i += 1; return r ?? { ok: true }; },
    encerrarLease: async (holder) => { if (encerrarErro) throw new Error("falhou"); soltos.push(holder); },
    registrarTentativa: async (id, ok, motivo) => { if (tentativaErro) throw new Error("rpc fora"); anotacoes.push({ id, ok, motivo }); },
    log: (l) => logs.push(l),
  };
  const handler = criarReconciliadorHandler(deps);
  return { chamar: () => handler(new Request("https://edge.example", { method: "POST", headers: { "x-reconcile-token": SEGREDO } })), pedidos, anotacoes, soltos, logs, eventos };
}

test("PAY-12 | pega o lease antes de processar, com id proprio da execucao, e solta no fim", async () => {
  const m = montarLease({ conferir: [], ttl: 600 });
  const r = await (await m.chamar()).json();
  assert.equal(r.ok, true); assert.equal(r.com_lease, true); assert.equal(r.execucao, "exec-fixa-1");
  assert.deepEqual(m.pedidos[0], { holder: "exec-fixa-1", ttl: 600 }, "pede o lease uma vez, com o id da execucao");
  assert.deepEqual(m.soltos, ["exec-fixa-1"], "solta ao final");
  assert.equal(r.interrompido, null);
});

test("PAY-12 | lease ocupado por outra execucao: nao processa nada e devolve 200 sem erro", async () => {
  const m = montarLease({ lease: [{ ok: false, ocupado: true }], conferir: [linha()], rotas: { "GET *": cob() } });
  const resp = await m.chamar(); const r = await resp.json();
  assert.equal(resp.status, 200); assert.equal(r.pulado, "lease_ocupado");
  assert.equal(r.vinculadas, undefined, "nem comeca a rodada");
  assert.deepEqual(m.anotacoes, []); assert.deepEqual(m.soltos, [], "nao solta o lease de quem o tem");
  assert.ok(m.logs.some((l) => l.evento === "recon_pulado"));
});

test("HOM-PROD-08 | banco sem a RPC de lease (ausente): FALHA FECHADA, nada e processado nem gravado", async () => {
  // Antes (PAY-12) a rodada seguia sem lease. Pendencia da 07D: sem provar que e a unica dona, a execucao nao faz nada.
  const m = montarLease({ lease: [{ ok: false, ausente: true }], conferir: [linha({ status: "vencido" })], rotas: { "GET /payments/pay_1": cob({ status: "RECEIVED", value: 150 }) } });
  const resp = await m.chamar(); const r = await resp.json();
  assert.equal(resp.status, 200); assert.equal(r.ok, true); assert.equal(r.pulado, "lease_ausente");
  assert.equal(r.eventos_aplicados, undefined, "nenhum item foi processado");
  assert.deepEqual(m.eventos, [], "nenhum evento financeiro aplicado");
  assert.deepEqual(m.anotacoes, []); assert.deepEqual(m.soltos, [], "nao havia lease para soltar");
  assert.ok(m.logs.some((l) => l.evento === "recon_sem_lease"));
});

test("PAY-12 | falha da RPC do lease (nao e ausencia): nao processa, por seguranca", async () => {
  const m = montarLease({ lease: [{ ok: false, erro: true }], conferir: [linha()], rotas: { "GET *": cob() } });
  const r = await (await m.chamar()).json();
  assert.equal(r.pulado, "lease_indisponivel"); assert.equal(r.eventos_aplicados, undefined);
});

test("PAY-12 | perdeu o lease no meio: para, marca interrompido e nao solta a rodada de outro", async () => {
  // ttl 30 s com margem de 60 s: renova a cada checagem (abrir, inicio do item 1, depois da consulta do item 1, e, desde a
  // HOM-PROD-08B, tambem antes de aplicar o evento e antes de anotar a tentativa do item 1); a checagem do inicio do
  // item 2 falha. Mesma regra de antes: so o item 1 e processado e quem perdeu o lease nao o solta.
  const m = montarLease({
    ttl: 30,
    lease: [{ ok: true }, { ok: true }, { ok: true }, { ok: true }, { ok: true }, { ok: false, ocupado: true }],
    conferir: [linha({ payment_id: "p1" }), linha({ payment_id: "p2" }), linha({ payment_id: "p3" })],
    rotas: { "GET /payments/pay_1": cob({ status: "RECEIVED", value: 150 }) },
  });
  const r = await (await m.chamar()).json();
  assert.equal(r.interrompido, "lease_perdido");
  assert.equal(m.anotacoes.length, 1, "so o primeiro item foi processado");
  assert.equal(m.anotacoes[0].id, "p1");
  assert.deepEqual(m.soltos, [], "quem perdeu o lease nao o solta");
  assert.ok(m.logs.some((l) => l.evento === "recon_lease_perdido"));
});

test("PAY-12 | registra sucesso quando o item chega a desfecho e falha quando o Asaas e inconclusivo", async () => {
  const ok = montarLease({ ttl: 600, conferir: [linha({ status: "vencido" })], rotas: { "GET /payments/pay_1": cob({ status: "RECEIVED", value: 150 }) } });
  await ok.chamar();
  assert.deepEqual(ok.anotacoes, [{ id: PAG, ok: true, motivo: null }]);

  const timeout = montarLease({ ttl: 600, conferir: [linha()], rotas: { "GET /payments/pay_1": new Response("", { status: 503 }) } });
  const r = await (await timeout.chamar()).json();
  assert.equal(timeout.anotacoes.length, 1);
  assert.equal(timeout.anotacoes[0].ok, false, "5xx e inconclusivo: nunca sucesso financeiro");
  assert.ok(r.erros >= 1);
});

test("PAY-12 | status desconhecido e item mandado para revisao contam como falha, nao como sucesso", async () => {
  const desconhecido = montarLease({ ttl: 600, conferir: [linha()], rotas: { "GET /payments/pay_1": cob({ status: "STATUS_QUE_NAO_CONHECEMOS" }) } });
  await desconhecido.chamar();
  assert.deepEqual(desconhecido.anotacoes, [{ id: PAG, ok: false, motivo: "status_desconhecido" }]);

  const semId = montarLease({ ttl: 600, conferir: [linha({ provider_payment_id: null, motivo: "sem_id" })], rotas: { "GET /payments": { data: [], hasMore: false } } });
  await semId.chamar();
  assert.deepEqual(semId.anotacoes, [{ id: PAG, ok: false, motivo: "sem_id_no_provedor" }]);
});

test("PAY-12 | falha das RPCs de tentativa e de encerramento nao derruba a execucao", async () => {
  const m = montarLease({ ttl: 600, tentativaErro: true, encerrarErro: true, conferir: [linha({ status: "vencido" })], rotas: { "GET /payments/pay_1": cob({ status: "RECEIVED", value: 150 }) } });
  const resp = await m.chamar(); const r = await resp.json();
  assert.equal(resp.status, 200); assert.equal(r.eventos_aplicados, 1);
  assert.equal(r.tentativas_registradas, 0, "a anotacao falhou, mas o trabalho financeiro seguiu");
  assert.ok(m.logs.some((l) => l.evento === "recon_lease_nao_solto"));
});

test("PAY-12 | idempotencia preservada: o id do evento continua deterministico por cobranca e status", async () => {
  const m = montarLease({ ttl: 600, conferir: [linha({ status: "vencido" })], rotas: { "GET /payments/pay_1": cob({ status: "RECEIVED", value: 150 }) } });
  await m.chamar();
  assert.equal(m.eventos[0].eventId, "recon:pay_1:RECEIVED");
});

test("PAY-12 | varredor de reservas sem cobranca roda na mesma execucao, sob o mesmo lease", async () => {
  let chamadas = 0;
  const base = montarLease({ ttl: 600 });
  // Reaproveita o molde, acrescentando a etapa D.
  const deps = { ...base, };
  const m = (() => {
    const pedidos = []; const soltos = []; const logs = [];
    const handler = criarReconciliadorHandler({
      env: (n) => ENV[n], fetch: async () => new Response("{}", { status: 404 }), agora: () => new Date("2026-11-25T12:00:00Z"),
      listarConferir: async () => [], listarExpirados: async () => [], registrarId: async () => ({}),
      aplicarEvento: async () => ({ resultado: "aplicado" }), abrirRevisao: async () => {}, liberarReserva: async () => "liberada",
      desconhecidas: async () => [], execucaoId: () => "exec-d", leaseTtlSegundos: () => 600,
      adquirirLease: async (h, t) => { pedidos.push({ h, t }); return { ok: true }; },
      encerrarLease: async (h) => { soltos.push(h); },
      varrerReservasSemCobranca: async () => { chamadas += 1; return 2; },
      log: (l) => logs.push(l),
    });
    return { chamar: () => handler(new Request("https://edge.example", { method: "POST", headers: { "x-reconcile-token": SEGREDO } })), pedidos, soltos, logs };
  })();
  const r = await (await m.chamar()).json();
  assert.equal(chamadas, 1, "a varredura roda uma vez por execucao");
  assert.equal(r.reservas_sem_cobranca_liberadas, 2);
  assert.deepEqual(m.soltos, ["exec-d"], "o lease cobre a varredura e so e solto depois dela");
  void deps;
});

test("PAY-12 | execucao interrompida nao chega a varrer reservas sem cobranca", async () => {
  let chamadas = 0;
  const handler = criarReconciliadorHandler({
    env: (n) => ENV[n], fetch: async () => new Response("{}", { status: 404 }), agora: () => new Date("2026-11-25T12:00:00Z"),
    listarConferir: async () => [linha({ payment_id: "p1" }), linha({ payment_id: "p2" })],
    listarExpirados: async () => [], registrarId: async () => ({}),
    aplicarEvento: async () => ({ resultado: "aplicado" }), abrirRevisao: async () => {}, liberarReserva: async () => "liberada",
    desconhecidas: async () => [], execucaoId: () => "exec-e", leaseTtlSegundos: () => 30,
    adquirirLease: (() => { let i = 0; return async () => { i += 1; return i === 1 ? { ok: true } : { ok: false, ocupado: true }; }; })(),
    encerrarLease: async () => {},
    varrerReservasSemCobranca: async () => { chamadas += 1; return 1; },
  });
  const r = await (await handler(new Request("https://edge.example", { method: "POST", headers: { "x-reconcile-token": SEGREDO } }))).json();
  assert.equal(r.interrompido, "lease_perdido");
  assert.equal(chamadas, 0, "sem lease, nenhuma reserva e liberada");
  assert.equal(r.reservas_sem_cobranca_liberadas, null);
});

test("PAY-12 | falha da varredura conta erro e nao derruba a execucao", async () => {
  const handler = criarReconciliadorHandler({
    env: (n) => ENV[n], fetch: async () => new Response("{}", { status: 404 }), agora: () => new Date("2026-11-25T12:00:00Z"),
    listarConferir: async () => [], listarExpirados: async () => [], registrarId: async () => ({}),
    aplicarEvento: async () => ({ resultado: "aplicado" }), abrirRevisao: async () => {}, liberarReserva: async () => "liberada",
    desconhecidas: async () => [], execucaoId: () => "exec-f", leaseTtlSegundos: () => 600,
    adquirirLease: async () => ({ ok: true }), encerrarLease: async () => {},
    varrerReservasSemCobranca: async () => { throw new Error("rpc fora"); },
  });
  const resp = await handler(new Request("https://edge.example", { method: "POST", headers: { "x-reconcile-token": SEGREDO } }));
  const r = await resp.json();
  assert.equal(resp.status, 200); assert.ok(r.erros >= 1); assert.equal(r.reservas_sem_cobranca_liberadas, null);
});

/* ---------------- HOM-PROD-07C | erros de RPC, reconsulta apos DELETE recusado e lease nos caminhos residuais ---------------- */
// O cliente Supabase devolve { data, error } e NAO lanca. rpc.ts (a ligacao real usada pelo index.ts) tem de conferir `error`.
const DB_ERRO = { code: "XX000", message: `falha interna com CPF 123.456.789-00, email a@b.co e chave ${CHAVE}` };
function adminFalso(respostas = {}, chamadas = []) {
  return { rpc: async (nome, args) => { chamadas.push([nome, args]); const r = respostas[nome]; const v = typeof r === "function" ? r(args) : r; return v ?? { data: null, error: null }; } };
}
function montarRpc({ respostas = {}, rotas = {}, chamadas = [] } = {}) {
  const logs = [];
  const handler = criarReconciliadorHandler({
    env: (n) => ENV[n],
    fetch: async (url, init) => {
      const caminho = new URL(url).pathname.replace(/^\/v3/, "");
      const r = rotas[`${init.method} ${caminho}`] ?? rotas[`${init.method} *`];
      if (r === undefined) return new Response("{}", { status: 404 });
      const v = typeof r === "function" ? r(url, init) : r;
      if (v instanceof Error) throw v;
      return v instanceof Response ? v.clone() : Response.json(v);
    },
    agora: () => new Date("2026-11-25T12:00:00Z"),
    ...criarDepsSupabase(adminFalso({ pay_reconcile_begin: { data: true, error: null }, pay_list_reconcilable: { data: [], error: null }, pay_list_expired_unpaid: { data: [], error: null }, pay_release_unpaid_prepayment_holds: { data: 0, error: null }, ...respostas }, chamadas)),
    execucaoId: () => "exec-rpc-1",
    log: (l) => logs.push(l),
  });
  return { chamar: () => handler(new Request("https://edge.example", { method: "POST", headers: { "x-reconcile-token": SEGREDO } })), logs, chamadas };
}

test("RPC | index.ts usa a ligacao verificada (nenhuma chamada admin.rpc solta) e rpc.ts nunca ignora o retorno de uma RPC", () => {
  const index = readFileSync(new URL("../../supabase/functions/reconcile-appointment-payments/index.ts", import.meta.url), "utf8");
  assert.match(index, /criarDepsSupabase\(admin\)/);
  assert.doesNotMatch(index, /admin\.rpc\(/, "o index nao pode voltar a chamar RPC sem conferir o erro");
  const rpc = readFileSync(new URL("../../supabase/functions/reconcile-appointment-payments/rpc.ts", import.meta.url), "utf8");
  assert.doesNotMatch(rpc, /^\s*await admin\.rpc\(/m, "toda RPC precisa ter o retorno lido");
});

test("RPC | pay_log_review, pay_reconcile_note_attempt e pay_reconcile_end: error do banco LANCA, sem repassar a mensagem do banco", async () => {
  const deps = criarDepsSupabase(adminFalso({
    pay_log_review: { data: null, error: DB_ERRO }, pay_reconcile_note_attempt: { data: null, error: DB_ERRO }, pay_reconcile_end: { data: null, error: DB_ERRO },
  }));
  for (const [nome, chamar] of [
    ["abrirRevisao", () => deps.abrirRevisao(PAG, "pay_1", "divergencia_financeira", {})],
    ["registrarTentativa", () => deps.registrarTentativa(PAG, false, "x")],
    ["encerrarLease", () => deps.encerrarLease("exec")],
  ]) {
    await assert.rejects(chamar, (e) => { assert.equal(/CPF|123\.456|@|chave_sbx|falha interna/.test(String(e.message)), false, nome); return true; }, nome);
  }
});

test("RPC | pay_log_review devolve true (gravou) ou false (ja havia revisao aberta); pay_reconcile_end false = nao era o dono", async () => {
  assert.equal(await criarDepsSupabase(adminFalso({ pay_log_review: { data: true, error: null } })).abrirRevisao(PAG, null, "orfa_no_provedor", {}), true);
  assert.equal(await criarDepsSupabase(adminFalso({ pay_log_review: { data: false, error: null } })).abrirRevisao(PAG, null, "orfa_no_provedor", {}), false);
  await assert.doesNotReject(criarDepsSupabase(adminFalso({ pay_reconcile_end: { data: true, error: null } })).encerrarLease("exec"));
  await assert.rejects(criarDepsSupabase(adminFalso({ pay_reconcile_end: { data: false, error: null } })).encerrarLease("exec"), /lease_nao_era_dono/);
  await assert.doesNotReject(criarDepsSupabase(adminFalso({ pay_reconcile_note_attempt: { data: { attempts: 0, gave_up: false }, error: null } })).registrarTentativa(PAG, true, null));
});

test("RPC | o reconciliador NAO conta revisao, tentativa nem encerramento que o banco recusou, e nao vaza segredo nem dado pessoal", async () => {
  const m = montarRpc({
    respostas: {
      pay_list_reconcilable: { data: [linha()], error: null },
      pay_log_review: { data: null, error: DB_ERRO }, pay_reconcile_note_attempt: { data: null, error: DB_ERRO }, pay_reconcile_end: { data: null, error: DB_ERRO },
    },
    rotas: { "GET /payments/pay_1": cob({ value: 99 }) }, // divergente: o item vai para revisao e para o backoff
  });
  const corpo = await (await m.chamar()).json();
  assert.deepEqual([corpo.revisoes_abertas, corpo.revisoes_ja_abertas, corpo.tentativas_registradas], [0, 0, 0], "nada foi gravado, nada pode ser contado");
  assert.ok(corpo.erros >= 2, "revisao e tentativa recusadas contam como erro");
  const eventos = m.logs.map((l) => l.evento);
  for (const esperado of ["recon_revisao_nao_registrada", "recon_tentativa_nao_registrada", "recon_lease_nao_solto"]) assert.ok(eventos.includes(esperado), esperado);
  const tudo = JSON.stringify({ corpo, logs: m.logs });
  for (const proibido of ["123.456.789-00", "a@b.co", CHAVE, "falha interna", SEGREDO]) assert.equal(tudo.includes(proibido), false, proibido);
});

test("RPC | revisao ja aberta (pay_log_review = false) nao e contada como gravacao nova; revisao gravada (true) e contada", async () => {
  for (const [data, abertas, jaAbertas] of [[true, 1, 0], [false, 0, 1]]) {
    const m = montarRpc({ respostas: { pay_list_reconcilable: { data: [linha()], error: null }, pay_log_review: { data, error: null } }, rotas: { "GET /payments/pay_1": cob({ value: 99 }) } });
    const corpo = await (await m.chamar()).json();
    assert.deepEqual([corpo.revisoes_abertas, corpo.revisoes_ja_abertas], [abertas, jaAbertas], String(data));
  }
});

test("RPC | tentativa confirmada pelo banco e contada; encerramento confirmado solta o lease sem alarme", async () => {
  const m = montarRpc({ respostas: { pay_list_reconcilable: { data: [linha()], error: null }, pay_reconcile_note_attempt: { data: { attempts: 0, gave_up: false }, error: null }, pay_reconcile_end: { data: true, error: null } }, rotas: { "GET /payments/pay_1": cob(), "GET /payments": { data: [], hasMore: false } } });
  const corpo = await (await m.chamar()).json();
  assert.deepEqual([corpo.tentativas_registradas, corpo.erros], [1, 0]);
  assert.equal(m.logs.some((l) => l.evento === "recon_lease_nao_solto"), false);
  assert.ok(m.chamadas.some(([nome]) => nome === "pay_reconcile_end"));
});

/* --- reconsulta apos DELETE recusado: mesma exigencia da consulta previa --- */
const recusa = (segunda) => montar({ expirados: [expirado()], rotas: { "DELETE /payments/pay_1": new Response("{}", { status: 400 }), "GET /payments/pay_1": seq(cob(), segunda) } });
const nadaAplicadoNemLiberado = (m) => assert.deepEqual([m.eventos.length, m.liberadas.length, m.deletes().length, m.posts().length], [0, 0, 1, 0]);

test("DELETE recusado | reconsulta com identidade, referencia, valor ou meio diferentes (ou meio ausente): NAO aplica evento, NAO libera e abre revisao de divergencia", async () => {
  for (const [extra, campo] of [
    [{ id: "pay_9" }, "identidade"], [{ value: 99 }, "valor"], [{ externalReference: "appointment:outro" }, "referencia_externa"],
    [{ billingType: "BOLETO" }, "meio_de_pagamento"], [{ billingType: undefined }, "meio_de_pagamento_ausente"],
  ]) {
    const m = recusa(cob({ status: "RECEIVED", ...extra }));
    await m.chamar();
    nadaAplicadoNemLiberado(m);
    assert.deepEqual(m.tipos(), ["divergencia_financeira"], campo);
    assert.deepEqual([m.revisoes[0][3].etapa, m.revisoes[0][3].campo], ["cancelamento_recusado", campo], campo);
  }
});

test("DELETE recusado | reconsulta inconclusiva (timeout, 5xx, 404): NAO aplica evento, NAO libera e abre revisao", async () => {
  for (const segunda of [new Error("timeout"), new Response("{}", { status: 503 }), new Response("{}", { status: 404 })]) {
    const m = recusa(segunda);
    await m.chamar();
    nadaAplicadoNemLiberado(m);
    assert.deepEqual(m.tipos(), ["falha_cancelamento_hold"]);
    assert.deepEqual([m.revisoes[0][3].etapa, m.revisoes[0][3].reconsulta, m.revisoes[0][3].status_asaas], ["cancelamento", "inconclusiva", null]);
  }
});

test("DELETE recusado | status que nao sabemos traduzir: NAO aplica evento, NAO libera e abre revisao", async () => {
  const m = recusa(cob({ status: "STATUS_QUE_NAO_CONHECEMOS" }));
  await m.chamar();
  nadaAplicadoNemLiberado(m);
  assert.deepEqual(m.tipos(), ["falha_cancelamento_hold"]);
  assert.equal(m.revisoes[0][3].acao, "nada_aplicado_nem_liberado");
});

test("DELETE recusado | reconsulta mostra a cobranca removida: NAO aplica status, NAO libera agora; a rodada seguinte conclui sem novo DELETE", async () => {
  const m = recusa(cob({ deleted: true }));
  await m.chamar();
  nadaAplicadoNemLiberado(m);
  assert.deepEqual(m.tipos(), ["falha_cancelamento_hold"]);
  assert.equal(m.revisoes[0][3].removida, true);
  const proxima = montar({ expirados: [expirado()], rotas: { "GET /payments/pay_1": cob({ deleted: true }) } });
  await proxima.chamar();
  assert.deepEqual([proxima.deletes().length, proxima.eventos.map((e) => e.evento), proxima.liberadas.length], [0, ["PAYMENT_DELETED"], 1]);
});

test("DELETE recusado | reconsulta VALIDA com dinheiro ou reembolso: aplica o estado real (evento do provedor, sem inventar nada) e NUNCA libera", async () => {
  for (const [status, evento] of [["RECEIVED", "PAYMENT_RECEIVED"], ["CONFIRMED", "PAYMENT_CONFIRMED"], ["REFUND_REQUESTED", "PAYMENT_REFUND_IN_PROGRESS"]]) {
    const m = recusa(cob({ status }));
    await m.chamar();
    assert.deepEqual([m.eventos.map((e) => e.evento), m.liberadas.length], [[evento], 0], status);
    assert.deepEqual([m.eventos[0].provedorId, m.eventos[0].valorCentavos, m.eventos[0].referenciaExterna, m.eventos[0].billingType], ["pay_1", 15000, REF, "PIX"]);
    assert.deepEqual(m.tipos(), ["falha_cancelamento_hold"], status);
  }
});

/* --- lease nos caminhos residuais (SIMULADO em JavaScript; a exclusao mutua real esta em ops/payments/concorrencia-real) --- */
// Chamada ao lease: 1 = abrir, 2 = inicio do item, 3 = depois da primeira consulta externa, 4 = antes do DELETE,
// 5 = depois da reconsulta (DELETE recusado ou consulta posterior). `ok: n < K` perde o lease exatamente na K-esima checagem.
const perdeEm = (k) => ({ ttlLease: 30, lease: (n) => ({ ok: n < k }) });
const nadaGravado = (m, corpo) => assert.deepEqual([m.eventos.length, m.revisoes.length, m.liberadas.length, m.registros.length, corpo.interrompido], [0, 0, 0, 0, "lease_perdido"]);

test("lease (simulado) | passo A: consulta de conferencia que chega depois de perder o lease nao aplica evento nem abre revisao", async () => {
  for (const [rota, nome] of [[cob({ status: "RECEIVED" }), "evento"], [cob({ value: 99 }), "divergencia"]]) {
    const m = montar({ ...perdeEm(3), conferir: [linha({ status: "vencido" })], rotas: { "GET /payments/pay_1": rota } });
    nadaGravado(m, await (await m.chamar()).json());
    assert.ok(m.logs.some((l) => l.evento === "recon_lease_perdido"), nome);
  }
});

test("lease (simulado) | passo A: recuperacao de ID (consulta por referencia) que chega depois de perder o lease nao vincula nem abre revisao", async () => {
  for (const rota of [{ data: [cob()] }, { data: [] }]) {
    const m = montar({ ...perdeEm(3), conferir: [linha({ provider_payment_id: null, pix_ready: false, motivo: "sem_id" })], rotas: { "GET /payments": rota } });
    nadaGravado(m, await (await m.chamar()).json());
  }
});

test("lease (simulado) | passo A: recuperacao de QR que chega depois de perder o lease nao grava o QR", async () => {
  const m = montar({ ...perdeEm(3), conferir: [linha({ motivo: "sem_qr", pix_ready: false })], rotas: { "GET /payments/pay_1/pixQrCode": { encodedImage: "aW1n", payload: "000201", expirationDate: "2099-12-01 10:00:00" } } });
  nadaGravado(m, await (await m.chamar()).json());
});

test("lease (simulado) | passo B: cobranca ja removida no provedor, lease perdido depois da consulta: nao alinha o banco e nao libera", async () => {
  const m = montar({ ...perdeEm(3), expirados: [expirado()], rotas: { "GET /payments/pay_1": cob({ deleted: true }) } });
  const corpo = await (await m.chamar()).json();
  nadaGravado(m, corpo);
  assert.equal(m.deletes().length, 0);
});

test("lease (simulado) | passo B: consulta previa que falha depois de perder o lease nao abre revisao", async () => {
  const m = montar({ ...perdeEm(3), expirados: [expirado()], rotas: { "GET /payments/pay_1": new Error("timeout") } });
  nadaGravado(m, await (await m.chamar()).json());
});

test("lease (simulado) | passo B: DELETE recusado, lease perdido na reconsulta: nao aplica evento, nao revisa e nao libera", async () => {
  const m = montar({ ...perdeEm(6), expirados: [expirado()], rotas: { "DELETE /payments/pay_1": new Response("{}", { status: 400 }), "GET /payments/pay_1": seq(cob(), cob({ status: "RECEIVED" })) } });
  const corpo = await (await m.chamar()).json();
  nadaGravado(m, corpo);
  assert.equal(m.deletes().length, 1, "o unico DELETE foi feito enquanto ainda era dono");
});

test("lease (simulado) | passo B: resposta posterior nao removida, lease perdido na consulta posterior: nao aplica estado, nao revisa e nao libera", async () => {
  const m = montar({ ...perdeEm(6), expirados: [expirado()], rotas: { "DELETE /payments/pay_1": { deleted: true, id: "pay_1" }, "GET /payments/pay_1": seq(cob(), cob({ status: "RECEIVED" })) } });
  const corpo = await (await m.chamar()).json();
  nadaGravado(m, corpo);
  assert.equal(m.deletes().length, 1);
});

test("lease (simulado) | passo B: liberacao de reserva ja cancelada no banco so ocorre com o lease nosso", async () => {
  const perdido = montar({ ...perdeEm(3), expirados: [expirado({ status: "cancelado" })] });
  nadaGravado(perdido, await (await perdido.chamar()).json());
  assert.equal(perdido.fetches.length, 0);
  const dono = montar({ ttlLease: 30, lease: () => ({ ok: true }), expirados: [expirado({ status: "cancelado" })] });
  await dono.chamar();
  assert.equal(dono.liberadas.length, 1, "com o lease, a liberacao continua acontecendo");
});

test("lease (simulado) | cobrancas orfas: revisao so e aberta por quem ainda e dono depois das consultas paginadas", async () => {
  const rotas = { "GET /payments": { data: [{ id: "pay_x", externalReference: "appointment:a" }], hasMore: false } };
  const perdido = montar({ ...perdeEm(2), rotas, desconhecidas: (itens) => itens });
  const corpo = await (await perdido.chamar()).json();
  assert.deepEqual([perdido.revisoes.length, corpo.orfas, corpo.interrompido], [0, 0, "lease_perdido"]);
  const dono = montar({ ttlLease: 30, lease: () => ({ ok: true }), rotas, desconhecidas: (itens) => itens });
  assert.equal((await (await dono.chamar()).json()).orfas, 1);
});
