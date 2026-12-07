import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { criarDiagHandler, COBRANCA_FIXA, REFERENCIA_ESPERADA } from "../../supabase/functions/diag-asaas-pagamento-piloto/handler.ts";

/*
 * HOM-PROD-07 | Diagnostico temporario do Asaas. Fetch simulado: nenhuma rede, nenhuma credencial real.
 * Garantias: autenticacao obrigatoria e fechada, identificador fixo, somente GET nos dois caminhos autorizados,
 * resposta e logs sem segredo/CPF/QR, sem acesso a banco.
 */
const CHAVE = "chave_prod_FICTICIA_".padEnd(48, "k");
const TOKEN_WH = "token-webhook-FICTICIO-".padEnd(48, "w");
const SEGREDO = "segredo-reconciliador-FICTICIO-".padEnd(48, "r");
const ENV = { PAYMENTS_ENABLED: "true", ASAAS_ENV: "production", PAYMENTS_PRODUCTION_ACK: "cobrancas-reais-autorizadas", ASAAS_API_KEY: CHAVE, ASAAS_WEBHOOK_TOKEN: TOKEN_WH, PAYMENTS_RECONCILE_TOKEN: SEGREDO };
const CPF = "12345678909";
const PAYLOAD_PIX = "00020126580014br.gov.bcb.pix0136FICTICIO";

const corpoCobranca = (extra = {}) => ({
  id: COBRANCA_FIXA, status: "PENDING", billingType: "PIX", value: 5, netValue: 4.01, dateCreated: "2026-12-07", dueDate: "2026-12-07",
  externalReference: REFERENCIA_ESPERADA, customer: "cus_FICTICIO", cpfCnpj: CPF, description: "Nome Pessoa Real", deleted: false, anticipated: false,
  refunds: null, pixTransaction: null, payload: PAYLOAD_PIX, encodedImage: "AAAA", ...extra,
});

function montar({ env = ENV, cobranca = () => ({ http: 200, body: corpoCobranca() }), status = () => ({ http: 200, body: { status: "PENDING" } }) } = {}) {
  const chamadas = []; const logs = [];
  const handler = criarDiagHandler({
    env: (n) => env[n],
    fetch: async (url, init) => {
      chamadas.push({ url, method: init.method, headers: init.headers, body: init.body });
      const r = url.endsWith("/status") ? status() : cobranca();
      if (r.erro) throw new Error("rede");
      return new Response(JSON.stringify(r.body), { status: r.http, headers: { "content-type": "application/json" } });
    },
    agora: () => new Date("2026-12-07T13:40:00Z"),
    log: (l) => logs.push(l),
  });
  return { handler, chamadas, logs };
}
const req = (metodo = "POST", headers = {}, corpo = undefined) => new Request("https://x.test/diag", { method: metodo, headers, body: corpo });

test("autenticacao | sem token, token errado ou vazio => 401 e NENHUMA chamada ao Asaas", async () => {
  for (const h of [{}, { "x-reconcile-token": "errado" }, { "x-reconcile-token": "" }, { "x-reconcile-token": SEGREDO + "x" }, { "x-reconcile-token": SEGREDO.slice(0, -1) }, { authorization: `Bearer ${SEGREDO}` }]) {
    const { handler, chamadas } = montar();
    const r = await handler(req("POST", h));
    assert.equal(r.status, 401);
    assert.equal(chamadas.length, 0, "chamada nao autorizada nao pode chegar ao provedor");
  }
});

test("metodo | GET/PUT/DELETE => 405 sem chamar o provedor", async () => {
  for (const m of ["GET", "PUT", "DELETE", "PATCH"]) {
    const { handler, chamadas } = montar();
    const r = await handler(req(m, { "x-reconcile-token": SEGREDO }));
    assert.equal(r.status, 405);
    assert.equal(chamadas.length, 0);
  }
});

test("falha fechada | integracao desligada, producao sem ACK, segredo ausente/curto/igual a chave => 503 e nenhuma chamada", async () => {
  const casos = [
    { ...ENV, PAYMENTS_ENABLED: "false" },
    { ...ENV, PAYMENTS_PRODUCTION_ACK: undefined },
    { ...ENV, PAYMENTS_RECONCILE_TOKEN: undefined },
    { ...ENV, PAYMENTS_RECONCILE_TOKEN: "curto" },
    { ...ENV, PAYMENTS_RECONCILE_TOKEN: CHAVE },
    { ...ENV, ASAAS_API_KEY: undefined },
  ];
  for (const env of casos) {
    const { handler, chamadas } = montar({ env });
    const r = await handler(req("POST", { "x-reconcile-token": SEGREDO }));
    assert.equal(r.status, 503);
    assert.equal(chamadas.length, 0);
  }
});

test("consulta autorizada | exatamente dois GET, na cobranca fixa, sem corpo, so nos caminhos permitidos", async () => {
  const { handler, chamadas } = montar();
  const r = await handler(req("POST", { "x-reconcile-token": SEGREDO }));
  assert.equal(r.status, 200);
  assert.deepEqual(chamadas.map((c) => c.method), ["GET", "GET"]);
  assert.deepEqual(chamadas.map((c) => c.url), [
    `https://api.asaas.com/v3/payments/${COBRANCA_FIXA}`,
    `https://api.asaas.com/v3/payments/${COBRANCA_FIXA}/status`,
  ]);
  assert.ok(chamadas.every((c) => c.body === undefined), "nenhum corpo enviado ao provedor");
  assert.ok(chamadas.every((c) => c.headers.access_token === CHAVE), "credencial vai apenas no header");
});

test("identificador fixo | corpo e query da requisicao nao alteram a cobranca consultada", async () => {
  const { handler, chamadas } = montar();
  const r = await handler(new Request("https://x.test/diag?id=pay_OUTRA&payment=pay_OUTRA", { method: "POST", headers: { "x-reconcile-token": SEGREDO, "content-type": "application/json" }, body: JSON.stringify({ id: "pay_OUTRA", path: "/customers", listar: true }) }));
  assert.equal(r.status, 200);
  assert.ok(chamadas.every((c) => c.url.includes(COBRANCA_FIXA) && !c.url.includes("OUTRA") && !c.url.includes("customers")));
  assert.equal(chamadas.length, 2);
});

test("resposta | lista fechada de campos; nada de CPF, QR, payload, cliente, nome, referencia, chave ou token", async () => {
  const { handler } = montar();
  const r = await handler(req("POST", { "x-reconcile-token": SEGREDO }));
  const texto = await r.text();
  for (const proibido of [CHAVE, TOKEN_WH, SEGREDO, CPF, PAYLOAD_PIX, "AAAA", "cus_FICTICIO", "Nome Pessoa Real", REFERENCIA_ESPERADA, "payload", "encodedImage", "customer", "cpf", "description"]) {
    assert.ok(!texto.includes(proibido), `resposta nao pode conter: ${proibido}`);
  }
  const j = JSON.parse(texto);
  assert.equal(j.cobranca.status, "PENDING");
  assert.equal(j.cobranca.valor, 5);
  assert.equal(j.cobranca.valor_confere, true);
  assert.equal(j.cobranca.referencia_confere, true);
  assert.equal(j.cobranca.id_confere, true);
  assert.equal(j.endpoint_status.status, "PENDING");
  assert.equal(j.ambiente, "production");
});

test("logs | somente codigos e HTTP status; sem segredo, CPF, QR ou corpo do provedor", async () => {
  const { handler, logs } = montar();
  await handler(req("POST", { "x-reconcile-token": SEGREDO }));
  await handler(req("POST", { "x-reconcile-token": "errado" }));
  const t = JSON.stringify(logs);
  for (const proibido of [CHAVE, TOKEN_WH, SEGREDO, CPF, PAYLOAD_PIX, "Nome Pessoa Real", REFERENCIA_ESPERADA, "cus_FICTICIO"]) assert.ok(!t.includes(proibido), `log nao pode conter: ${proibido}`);
  assert.ok(logs.some((l) => l.evento === "diag_consulta") && logs.some((l) => l.evento === "diag_negado"));
});

test("divergencias | id, referencia ou valor diferentes aparecem como false, sem eco do valor do provedor", async () => {
  const { handler } = montar({ cobranca: () => ({ http: 200, body: corpoCobranca({ id: "pay_outra", externalReference: "appointment:outro", value: 7.5 }) }) });
  const j = await (await handler(req("POST", { "x-reconcile-token": SEGREDO }))).json();
  assert.equal(j.cobranca.id_confere, false);
  assert.equal(j.cobranca.referencia_confere, false);
  assert.equal(j.cobranca.valor_confere, false);
  assert.ok(!JSON.stringify(j).includes("appointment:outro") && !JSON.stringify(j).includes("pay_outra"));
});

test("saneamento | status/datas fora do formato viram null, nunca texto livre do provedor", async () => {
  const { handler } = montar({ cobranca: () => ({ http: 200, body: corpoCobranca({ status: "<script>alert(1)</script>", paymentDate: "ontem a noite 12345678909", billingType: "pix com cpf 123" }) }) });
  const j = await (await handler(req("POST", { "x-reconcile-token": SEGREDO }))).json();
  assert.equal(j.cobranca.status, null);
  assert.equal(j.cobranca.data_pagamento, null);
  assert.equal(j.cobranca.tipo_cobranca, null);
});

test("cobranca recebida | datas e liquidacao aparecem; pagamento ainda nao creditado e informado como esta", async () => {
  const { handler } = montar({
    cobranca: () => ({ http: 200, body: corpoCobranca({ status: "RECEIVED", paymentDate: "2026-12-07", confirmedDate: "2026-12-07", clientPaymentDate: "2026-12-07", creditDate: "2026-12-07", pixTransaction: "abc" }) }),
    status: () => ({ http: 200, body: { status: "RECEIVED" } }),
  });
  const j = await (await handler(req("POST", { "x-reconcile-token": SEGREDO }))).json();
  assert.equal(j.cobranca.status, "RECEIVED");
  assert.equal(j.cobranca.data_pagamento, "2026-12-07");
  assert.equal(j.cobranca.data_credito, "2026-12-07");
  assert.equal(j.cobranca.tem_transacao_pix, true);
});

test("falha do provedor | 5xx, 404, erro de rede e corpo invalido => 502 generico, sem vazar detalhe", async () => {
  for (const cobranca of [() => ({ http: 500, body: { errors: [{ description: "detalhe interno " + CHAVE }] } }), () => ({ http: 404, body: { errors: [] } }), () => ({ erro: true }), () => ({ http: 200, body: [1, 2] })]) {
    const { handler } = montar({ cobranca });
    const r = await handler(req("POST", { "x-reconcile-token": SEGREDO }));
    assert.equal(r.status, 502);
    const t = await r.text();
    assert.ok(!t.includes(CHAVE) && !t.includes("detalhe interno"));
  }
});

test("codigo | somente GET, sem escrita em banco, sem listagens, sem segredo embutido, caminhos fixos", () => {
  const fonte = readFileSync(new URL("../../supabase/functions/diag-asaas-pagamento-piloto/handler.ts", import.meta.url), "utf8");
  const index = readFileSync(new URL("../../supabase/functions/diag-asaas-pagamento-piloto/index.ts", import.meta.url), "utf8");
  assert.doesNotMatch(fonte, /method:\s*["'](POST|PUT|PATCH|DELETE)["']/);
  assert.doesNotMatch(fonte, /request\.(json|text|formData|arrayBuffer|url)/, "a requisicao so e lida para metodo e header");
  assert.doesNotMatch(fonte, /\/customers|\/payments\?|billingInfo|pixQrCode|offset=|limit=/);
  assert.doesNotMatch(index, /supabase-js|createClient|SERVICE_ROLE|\.rpc\(|\.from\(/);
  assert.doesNotMatch(fonte + index, /sbp_|_prod_[A-Za-z0-9]{10,}|\$aact_/);
  assert.match(fonte, /\/payments\/\$\{COBRANCA_FIXA\}/);
});
