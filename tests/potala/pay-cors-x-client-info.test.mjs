import { test } from "node:test";
import assert from "node:assert/strict";
import { criarCriarPagamentoHandler } from "../../supabase/functions/create-appointment-payment/handler.ts";

/*
 * HOM-PROD-05 | Hotfix CORS da criacao do Pix.
 * O frontend chama a funcao com client.functions.invoke(); o cliente Supabase monta SEMPRE estes quatro cabecalhos
 * (capturados no navegador em producao): apikey, authorization, content-type e x-client-info. A funcao so liberava tres,
 * o preflight falhava e a cobranca nem chegava ao servidor. TUDO com deps simuladas: nenhuma rede, nenhuma cobranca.
 */
const OFICIAL = "https://wind-theme.vercel.app";
const CABECALHOS_DO_FRONTEND = ["apikey", "authorization", "content-type", "x-client-info"];
const REQ = "11111111-1111-4111-8111-111111111111";
const KEY = "22222222-2222-4222-8222-222222222222";

function montar(over = {}) {
  const efeitos = [];
  const marca = (nome) => async (...a) => { efeitos.push([nome, ...a]); return { data: null, error: { code: "PT503" } }; };
  const deps = {
    env: (nome) => ({ PAYMENTS_ENABLED: "true", ASAAS_ENV: "sandbox", ASAAS_API_KEY: "chave_sbx_FICTICIA_".padEnd(48, "s"), ASAAS_WEBHOOK_TOKEN: "token-webhook-FICTICIO-".padEnd(48, "w"), PAYMENT_ALLOWED_ORIGINS: OFICIAL })[nome],
    fetch: async (...a) => { efeitos.push(["fetch", ...a]); return Response.json({}); },
    usuarioDoJwt: async (...a) => { efeitos.push(["usuarioDoJwt", ...a]); return { id: "user-a" }; },
    preparar: marca("preparar"),
    dadosCliente: async (...a) => { efeitos.push(["dadosCliente", ...a]); return null; },
    salvarClienteAsaas: async (...a) => { efeitos.push(["salvarClienteAsaas", ...a]); },
    registrar: async (...a) => { efeitos.push(["registrar", ...a]); return {}; },
    falhar: async (...a) => { efeitos.push(["falhar", ...a]); },
    ...over,
  };
  return { efeitos, handler: criarCriarPagamentoHandler(deps) };
}
const preflight = (handler, origem, pedidos = CABECALHOS_DO_FRONTEND.join(",")) => handler(new Request("https://edge.example/functions/v1/create-appointment-payment", {
  method: "OPTIONS",
  headers: { ...(origem ? { origin: origem } : {}), "access-control-request-method": "POST", "access-control-request-headers": pedidos },
}));
const lista = (valor) => String(valor ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);

test("cors | preflight da origem oficial: 204, origem refletida e todos os cabecalhos que o frontend envia", async () => {
  const { handler } = montar();
  const r = await preflight(handler, OFICIAL);
  assert.equal(r.status, 204);
  assert.equal(r.headers.get("access-control-allow-origin"), OFICIAL);
  assert.equal(r.headers.get("vary"), "Origin");
  assert.deepEqual(lista(r.headers.get("access-control-allow-methods")).sort(), ["options", "post"]);
  const permitidos = lista(r.headers.get("access-control-allow-headers"));
  for (const h of CABECALHOS_DO_FRONTEND) assert.ok(permitidos.includes(h), `cabecalho ${h} precisa estar liberado`);
  assert.ok(permitidos.includes("x-client-info"), "regressao: x-client-info foi o cabecalho que bloqueou o primeiro Pix");
});

test("cors | sem curinga: origem e cabecalhos continuam restritos", async () => {
  const { handler } = montar();
  const r = await preflight(handler, OFICIAL);
  assert.notEqual(r.headers.get("access-control-allow-origin"), "*");
  const permitidos = lista(r.headers.get("access-control-allow-headers"));
  assert.equal(permitidos.includes("*"), false);
  assert.deepEqual([...permitidos].sort(), ["apikey", "authorization", "content-type", "x-client-info"]);
  assert.equal(r.headers.get("access-control-allow-credentials"), null);
});

test("cors | origem nao autorizada (ou ausente) nao recebe nenhuma permissao", async () => {
  const { handler } = montar();
  for (const origem of ["https://exemplo-invasor.com", "https://wind-theme.vercel.app.evil.example", "http://wind-theme.vercel.app", "https://WIND-THEME.vercel.app", null]) {
    const r = await preflight(handler, origem);
    assert.equal(r.status, 204, String(origem));
    for (const h of ["access-control-allow-origin", "access-control-allow-headers", "access-control-allow-methods"]) assert.equal(r.headers.get(h), null, `${origem} ${h}`);
  }
});

test("cors | OPTIONS nao tem efeito financeiro: nada e preparado, consultado, gravado nem enviado ao Asaas", async () => {
  const { handler, efeitos } = montar();
  await preflight(handler, OFICIAL);
  await preflight(handler, "https://exemplo-invasor.com");
  await preflight(handler, null);
  assert.deepEqual(efeitos, []);
});

test("cors | POST sem autenticacao continua 401, com CORS da origem oficial, e nao toca no banco nem no Asaas", async () => {
  const { handler, efeitos } = montar();
  const corpo = JSON.stringify({ request_id: REQ, idempotency_key: KEY });
  const r = await handler(new Request("https://edge.example", { method: "POST", headers: { "content-type": "application/json", origin: OFICIAL }, body: corpo }));
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("access-control-allow-origin"), OFICIAL);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.deepEqual(efeitos, []);
});

test("cors | JWT nao reconhecido: 401 e nenhuma reserva interna nem chamada ao Asaas", async () => {
  const { handler, efeitos } = montar({ usuarioDoJwt: async () => null });
  const r = await handler(new Request("https://edge.example", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer jwt-invalido", origin: OFICIAL }, body: JSON.stringify({ request_id: REQ, idempotency_key: KEY }) }));
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("access-control-allow-origin"), OFICIAL);
  assert.equal(efeitos.some(([nome]) => nome === "preparar" || nome === "fetch" || nome === "registrar"), false);
});

test("cors | metodos fora de POST/OPTIONS seguem recusados (405) e as protecoes financeiras seguem na frente", async () => {
  const { handler, efeitos } = montar();
  for (const metodo of ["GET", "PUT", "DELETE", "PATCH"]) {
    const r = await handler(new Request("https://edge.example", { method: metodo, headers: { origin: OFICIAL } }));
    assert.equal(r.status, 405, metodo);
  }
  assert.deepEqual(efeitos, []);
});

test("cors | corpo com campo de valor continua rejeitado antes de qualquer efeito (valor vem do banco)", async () => {
  const { handler, efeitos } = montar();
  for (const extra of [{ amount: 1 }, { valor: 1 }, { amount_cents: 1 }]) {
    const r = await handler(new Request("https://edge.example", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer jwt", origin: OFICIAL }, body: JSON.stringify({ request_id: REQ, idempotency_key: KEY, ...extra }) }));
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.equal(r.headers.get("access-control-allow-origin"), OFICIAL);
  }
  assert.equal(efeitos.some(([nome]) => nome === "preparar" || nome === "fetch"), false);
});

test("cors | PAY-13: com a chave geral fechada (PT503) a funcao responde 503 e nao fala com o Asaas", async () => {
  const { handler, efeitos } = montar();
  const r = await handler(new Request("https://edge.example", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer jwt", origin: OFICIAL }, body: JSON.stringify({ request_id: REQ, idempotency_key: KEY }) }));
  assert.equal(r.status, 503);
  assert.equal(r.headers.get("access-control-allow-origin"), OFICIAL);
  assert.equal(efeitos.filter(([nome]) => nome === "preparar").length, 1);
  assert.equal(efeitos.some(([nome]) => nome === "fetch" || nome === "registrar" || nome === "dadosCliente"), false);
});
