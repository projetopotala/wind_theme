import { test } from "node:test";
import assert from "node:assert/strict";
import { criarReconciliadorHandler } from "../../supabase/functions/reconcile-appointment-payments/handler.ts";

const segredo = "token-de-teste-reconciliacao-curso-".padEnd(48, "x");
const env = { PAYMENTS_ENABLED: "true", PAYMENTS_PRODUCTION_ACK: "cobrancas-reais-autorizadas", ASAAS_ENV: "production",
  ASAAS_API_KEY: "chave-ficticia-para-fetch-local-".padEnd(48, "a"), ASAAS_WEBHOOK_TOKEN: "webhook-ficticio-".padEnd(48, "w"), PAYMENTS_RECONCILE_TOKEN: segredo };
const ref = "course:11111111-1111-4111-8111-111111111111";
const linha = { payment_id: "11111111-1111-4111-8111-111111111111", provider_payment_id: null, external_reference: ref,
  status: "criando", amount_cents: 19900, pix_ready: false, motivo: "sem_id" };

function montar({ cobranca = { id: "pay_curso", status: "PENDING", value: 199, externalReference: ref, billingType: "PIX" }, curso = linha } = {}) {
  const chamadas = [], registros = [], eventos = [], tentativas = [];
  const handler = criarReconciliadorHandler({
    env: (nome) => env[nome], agora: () => new Date(),
    fetch: async (url, init) => {
      chamadas.push({ method: init.method, url });
      if (url.includes("/pixQrCode")) return Response.json({ encodedImage: "aW1n", payload: "000201LOCAL", expirationDate: "2099-01-01T00:00:00Z" });
      if (url.includes("externalReference=")) return Response.json({ data: [cobranca] });
      return Response.json({ data: [] });
    },
    listarConferir: async () => [], listarExpirados: async () => [],
    registrarId: async () => ({}), aplicarEvento: async () => ({}), abrirRevisao: async () => {},
    liberarReserva: async () => "nao_aplicavel", desconhecidas: async () => [],
    listarCursosConferir: async () => [{ ...curso }],
    registrarCursoId: async (...args) => { registros.push(args); return {}; },
    aplicarCursoEvento: async (e) => { eventos.push(e); return { resultado: "aplicado" }; },
    anotarCurso: async (...args) => { tentativas.push(args); },
  });
  const chamar = () => handler(new Request("https://edge.local", { method: "POST", headers: { "x-reconcile-token": segredo } }));
  return { chamar, chamadas, registros, eventos, tentativas };
}

test("reconciliador de cursos recupera id e QR pelo mesmo lease, sem POST nem DELETE", async () => {
  const m = montar();
  const resposta = await m.chamar();
  const corpo = await resposta.json();
  assert.equal(resposta.status, 200);
  assert.equal(corpo.cursos_conferidos, 1);
  assert.equal(m.registros.length, 2);
  assert.equal(m.registros[0][2], null);
  assert.equal(m.registros[1][2].copiaECola, "000201LOCAL");
  assert.equal(m.chamadas.every((c) => c.method === "GET"), true);
});

test("reconciliador nao vincula cobranca de outra modalidade nem tenta criar outra", async () => {
  const m = montar({ cobranca: { id: "pay_boleto", status: "PENDING", value: 199, externalReference: ref, billingType: "BOLETO" } });
  const corpo = await (await m.chamar()).json();
  assert.equal(corpo.cursos_com_falha, 1);
  assert.equal(m.registros.length, 0);
  assert.equal(m.tentativas[0][2], "divergencia_financeira");
  assert.equal(m.chamadas.every((c) => c.method === "GET"), true);
});
