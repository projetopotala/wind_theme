import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { criarCriarPagamentoHandler } from "../../supabase/functions/create-appointment-payment/handler.ts";
import { chaveDeEnvio, corpoDoPedidoDePagamento, painelPix, resultadoDaResposta } from "../../outputs/js/conta/pagamentos/painel-pix.js";
import { ajustarRelogio } from "../../outputs/js/conta/pagamentos/prazo-pix.js";
import { iniciarPixAutomatico } from "../../outputs/js/conta/pagamentos/pix-automatico.js";
ajustarRelogio(Date.now());

/*
 * FIN-PROD-12A | Pix automatico logo apos "Confirmar solicitacao".
 * O front so ACIONA o envio ja existente do painel (nenhuma chamada nova ao servidor). O servidor REAL (handler.ts) roda contra um banco
 * em memoria que imita pay_prepare_appointment_payment; o Asaas e simulado. Sem rede, sem cobranca real, sem documento real.
 */
const ORIGEM = "https://wind-theme.vercel.app";
const PEDIDO = "11111111-1111-4111-8111-111111111111";
const OUTRO = "22222222-2222-4222-8222-222222222222";
const ABERTOS = ["criando", "aguardando_pagamento", "em_processamento", "confirmado", "recebido", "vencido", "em_contestacao", "divergente"];
let seq = 0;
const chave = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

function servidor({ cadastro = true, travaFechada = false, prazoCurto = false, donoDoPedido = "user-cliente", asaasFalha = false } = {}) {
  const linhas = []; const asaas = { clientes: 0, cobrancas: 0, qr: 0 };
  let clienteAsaas = cadastro ? "cus_ja_cadastrado" : null;
  const preparado = (l, replayed) => ({ id: l.id, status: l.status, external_reference: `appointment:${l.id}`, amount_cents: 500, service_title: "Tironi Tech",
    hold_expires_at: "2099-01-01T00:00:00Z", due_date: "2099-01-01", provider_payment_id: l.provider, pix_ready: l.pix !== null, replayed });
  const deps = {
    env: (n) => ({ PAYMENTS_ENABLED: "true", ASAAS_ENV: "sandbox", ASAAS_API_KEY: "chave_sbx_FICTICIA_".padEnd(48, "s"), ASAAS_WEBHOOK_TOKEN: "token-webhook-FICTICIO-".padEnd(48, "w"), PAYMENT_ALLOWED_ORIGINS: ORIGEM })[n],
    usuarioDoJwt: async () => ({ id: "user-cliente" }),
    preparar: async (usuario, pedido, k) => {
      if (usuario !== donoDoPedido) return { error: { code: "P0002" } };           // pedido de outro cliente: "nao encontrado"
      const porChave = linhas.find((l) => l.chave === k); if (porChave) return { data: preparado(porChave, true) };
      const aberta = linhas.find((l) => l.pedido === pedido && ABERTOS.includes(l.status)); if (aberta) return { data: preparado(aberta, true) };
      if (travaFechada) return { error: { code: "PT503" } };
      if (prazoCurto) return { error: { code: "PT410" } };
      const l = { id: `pagamento-${linhas.length + 1}`, pedido, chave: k, status: "criando", provider: null, pix: null }; linhas.push(l);
      return { data: preparado(l, false) };
    },
    dadosCliente: async () => ({ nome: "", email: null, cpfCnpj: null, asaasClienteId: clienteAsaas }),
    salvarClienteAsaas: async (_u, id) => { clienteAsaas = id; },
    registrar: async (id, provider, qr) => { const l = linhas.find((x) => x.id === id); l.provider = provider; if (qr) { l.pix = qr.copiaECola; l.status = "aguardando_pagamento"; } return {}; },
    falhar: async (id) => { linhas.find((x) => x.id === id).status = "cancelado"; },
    fetch: async (url, init) => {
      if (url.includes("/customers?")) return Response.json({ data: [] });
      if (url.endsWith("/customers")) { asaas.clientes++; return Response.json({ id: "cus_teste" }); }
      if (url.endsWith("/pixQrCode")) { asaas.qr++; return Response.json({ encodedImage: "aW1n", payload: "000201TESTE", expirationDate: "2099-12-01 10:00:00" }); }
      if (url.endsWith("/payments") && init.method === "POST") { asaas.cobrancas++; if (asaasFalha) throw new Error("timeout"); const c = JSON.parse(init.body); return Response.json({ id: "pay_teste", status: "PENDING", value: c.value, externalReference: c.externalReference, dueDate: c.dueDate }); }
      return Response.json({}, { status: 404 });
    },
  };
  const handler = criarCriarPagamentoHandler(deps);
  const enviar = async (corpo) => { const r = await handler(new Request("https://edge.example/functions/v1/create-appointment-payment", { method: "POST", headers: { origin: ORIGEM, authorization: "Bearer jwt", "content-type": "application/json" }, body: JSON.stringify(corpo) })); return { status: r.status, corpo: await r.json() }; };
  return { linhas, asaas, enviar };
}
/* Como o app.js: chave por pedido, resposta traduzida por resultadoDaResposta. */
const envioDoPainel = async (srv, chaves, { pedido = PEDIDO, status, nome, documento } = {}) => {
  const k = chaveDeEnvio(chaves, pedido, status, chave);
  const { status: http, corpo } = await srv.enviar(corpoDoPedidoDePagamento({ pedidoId: pedido, idempotencia: k, nome, documento }));
  const resultado = resultadoDaResposta(http, corpo);
  if (resultado.pix || resultado.needsPayer) chaves.delete(pedido);
  return { http, resultado, chave: k };
};
const PEDIDO_TELA = { id: PEDIDO, servico: "Tironi Tech", horario: "09/12 15:00" };

/* ---------- DOM falso minimo (so o que o modulo usa) ---------- */
function botao({ ocupado = false, desabilitado = false } = {}) { return { disabled: desabilitado, getAttribute: (n) => (n === "aria-busy" && ocupado ? "true" : null) }; }
function envio({ pedido = PEDIDO, pedeDados = false, b = botao(), comRequestSubmit = true } = {}) {
  const f = { atributos: { "data-form": "pagar-pix", "data-pedido": pedido }, enviado: 0, ultimoBotao: null,
    getAttribute(n) { return this.atributos[n] ?? null; }, setAttribute(n, v) { this.atributos[n] = v; },
    querySelector(sel) { if (sel === "[type='submit']") return b; if (sel === "[name='nome'], [name='documento']") return pedeDados ? {} : null; return null; } };
  if (comRequestSubmit) f.requestSubmit = function (x) { this.enviado += 1; this.ultimoBotao = x; };
  return f;
}
function painelFalso(pedido, form) { return { getAttribute: (n) => (n === "data-pedido" ? pedido : null), querySelector: (sel) => (sel === "[data-form='pagar-pix']" ? form : null) }; }
const raiz = (...paineis) => ({ querySelectorAll: (sel) => (sel === "[data-pagamento-pix]" ? paineis : []) });

test("auto | pedido recem-criado com formulario simples: aciona o envio existente UMA vez", () => {
  const f = envio(); const r = raiz(painelFalso(PEDIDO, f));
  assert.equal(iniciarPixAutomatico(r, PEDIDO), true);
  assert.equal(f.enviado, 1);
  assert.equal(f.atributos["data-automatico"], "true");
});

test("auto | nunca aciona o painel de OUTRO pedido, nem sem id, nem sem painel", () => {
  const antigo = envio({ pedido: OUTRO }); const r = raiz(painelFalso(OUTRO, antigo));
  for (const id of [PEDIDO, "", "  ", null, undefined, 7]) assert.equal(iniciarPixAutomatico(r, id), false, String(id));
  assert.equal(antigo.enviado, 0, "pedido antigo nunca e cobrado por impulso");
  assert.equal(iniciarPixAutomatico(raiz(), PEDIDO), false);
  assert.equal(iniciarPixAutomatico(null, PEDIDO), false);
});

test("auto | formulario do pedido errado dentro do painel, ou sem formulario (gratuito/bloqueado/ja pago): nada acontece", () => {
  const errado = envio({ pedido: OUTRO });
  assert.equal(iniciarPixAutomatico(raiz(painelFalso(PEDIDO, errado)), PEDIDO), false);
  assert.equal(errado.enviado, 0);
  assert.equal(iniciarPixAutomatico(raiz(painelFalso(PEDIDO, null)), PEDIDO), false);
});

test("auto | se o formulario pede nome/documento, o cliente preenche: nada e enviado sozinho", () => {
  const f = envio({ pedeDados: true });
  assert.equal(iniciarPixAutomatico(raiz(painelFalso(PEDIDO, f)), PEDIDO), false);
  assert.equal(f.enviado, 0);
});

test("auto | duplo disparo: envio em andamento ou botao desabilitado nao aciona de novo; sem requestSubmit nao improvisa", () => {
  for (const b of [botao({ ocupado: true }), botao({ desabilitado: true })]) {
    const f = envio({ b }); assert.equal(iniciarPixAutomatico(raiz(painelFalso(PEDIDO, f)), PEDIDO), false); assert.equal(f.enviado, 0);
  }
  const antigo = envio({ comRequestSubmit: false });
  assert.equal(iniciarPixAutomatico(raiz(painelFalso(PEDIDO, antigo)), PEDIDO), false);
  assert.equal(antigo.atributos["data-automatico"], undefined);
});

test("auto | o modulo nao fala com o servidor nem cria cobranca", () => {
  const src = readFileSync(new URL("../../outputs/js/conta/pagamentos/pix-automatico.js", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.equal(/fetch\(|functions\.invoke|criarPagamento|sessao\.|localStorage|sessionStorage|setTimeout|setInterval/.test(src), false);
});

test("app | so a confirmacao de um atendimento aciona o Pix: abrir ou recarregar nunca preenche a marca", () => {
  const app = readFileSync(new URL("../../outputs/js/conta/spa/app.js", import.meta.url), "utf8");
  const atribuicoes = [...app.matchAll(/pixAutomaticoPara\s*=(?!=)\s*([^;]+);/g)].map((m) => m[1].trim());
  assert.deepEqual(atribuicoes.sort(), ["conduzirAoPagamento", "null", "null"].sort(), "uma unica atribuicao nao nula (confirmacao); as demais so zeram");
  const confirmacao = app.slice(app.indexOf("const recibo = await sessao.solicitarHorarioAtendimento"), app.indexOf("const form = evento.target.closest?.(\"[data-form='compromisso']\")"));
  assert.ok(confirmacao.includes("pixAutomaticoPara = conduzirAoPagamento"), "marca nasce no callback da confirmacao com o id devolvido pelo servidor");
  assert.equal(app.includes("conduzirAoPagamento = true"), false);
  /* O pedido SEM horario (equipe escolhe) nao tem pagamento: nao marca nada. */
  const semHorario = app.slice(app.indexOf("const semHorario ="), app.indexOf("const pedido = evento.target.closest?.(\"[data-form='atendimento']\")"));
  assert.equal(/pixAutomaticoPara|conduzirAoPagamento/.test(semHorario), false);
  /* A chamada de cobranca continua unica e so no tratador do envio. */
  assert.equal([...app.matchAll(/criarPagamentoPix\(/g)].length, 1);
  assert.equal(/iniciarPixAutomatico\(/.test(app.replace(/iniciarPixAutomatico\(palco, pedidoId\)/, "")), false, "uma unica chamada, dentro de conduzirAoPainelDePagamento");
  const conduz = app.slice(app.indexOf("function conduzirAoPainelDePagamento"), app.indexOf("function trocar"));
  assert.ok(conduz.includes("const automatico = pixAutomaticoPara === pedidoId") && conduz.includes("pixAutomaticoPara = null"), "marca de uso unico, do MESMO pedido");
  assert.ok(conduz.includes("if (automatico) iniciarPixAutomatico(palco, pedidoId)"));
});

test("app | o tratador do envio consome a marca (uso unico) e avisa 'Preparando seu Pix'", () => {
  const app = readFileSync(new URL("../../outputs/js/conta/spa/app.js", import.meta.url), "utf8");
  const inicio = app.indexOf("const pagarPix ="); const bloco = app.slice(inicio, app.indexOf("const semHorario =", inicio));
  assert.ok(bloco.includes('pagarPix.getAttribute("data-automatico") === "true"') && bloco.includes('pagarPix.removeAttribute("data-automatico")'));
  assert.match(bloco, /Preparando seu Pix\\u2026/);
  assert.ok(bloco.includes("chaveDeEnvio(chavesPix, pedidoId") && bloco.includes('aria-busy") === "true") return'), "mesma idempotencia e mesma guarda de duplo clique");
});

/* ---------- servidor real: o mesmo envio, agora acionado sozinho ---------- */
test("cliente COM cadastro de pagador | o envio automatico (sem payer) gera UM Pix; recarregar e clicar de novo nao cria outro", async () => {
  const srv = servidor({ cadastro: true }); const chaves = new Map();
  const r = await envioDoPainel(srv, chaves);
  assert.equal(r.http, 200);
  assert.ok(r.resultado.pix?.copia_e_cola);
  assert.deepEqual(srv.asaas, { clientes: 0, cobrancas: 1, qr: 1 }, "nenhum novo cadastro de pagador");
  for (let i = 0; i < 3; i++) { const e = await srv.enviar(corpoDoPedidoDePagamento({ pedidoId: PEDIDO, idempotencia: chave() })); assert.equal(e.status, 200); assert.equal(e.corpo.replayed, true); }
  assert.equal(srv.asaas.cobrancas, 1); assert.equal(srv.linhas.length, 1);
});

test("duplo clique | duas chamadas simultaneas com a MESMA chave resultam em uma cobranca", async () => {
  const srv = servidor(); const k = chave();
  const corpo = corpoDoPedidoDePagamento({ pedidoId: PEDIDO, idempotencia: k });
  const [a, b] = await Promise.all([srv.enviar(corpo), srv.enviar(corpo)]);
  assert.ok([a.status, b.status].every((s) => s === 200 || s === 409));
  assert.equal(srv.asaas.cobrancas, 1);
  assert.equal(srv.linhas.length, 1);
});

test("cliente SEM cadastro | 422 needs_payer: a tela pede SO nome e documento e o envio automatico nao repete", async () => {
  const srv = servidor({ cadastro: false }); const chaves = new Map();
  const r = await envioDoPainel(srv, chaves);
  assert.equal(r.http, 422); assert.deepEqual(r.resultado, { needsPayer: true });
  assert.deepEqual(srv.asaas, { clientes: 0, cobrancas: 0, qr: 0 });
  const tela = painelPix({ pedido: PEDIDO_TELA, pagamento: { request_id: PEDIDO, status: "cancelado", amount_cents: 500, pix_copy_paste: null, hold_expires_at: new Date(Date.now() + 20 * 60_000).toISOString() }, resultado: r.resultado });
  assert.match(tela, /name="nome"/); assert.match(tela, /name="documento"/); assert.match(tela, /Gerar Pix/);
  assert.equal(tela.includes("data-pix>"), false, "sem QR inventado");
  assert.equal(iniciarPixAutomatico(raiz(painelFalso(PEDIDO, envio({ pedeDados: true }))), PEDIDO), false);
  const dados = await envioDoPainel(srv, chaves, { status: "cancelado", nome: "Cliente de Teste Homologacao", documento: "529.982.247-25" });
  assert.equal(dados.http, 200); assert.equal(srv.asaas.cobrancas, 1);
});

test("cobrancas bloqueadas (PT503) | nenhuma cobranca nasce e a tela diz que o pagamento ainda nao esta disponivel, sem QR", async () => {
  const srv = servidor({ travaFechada: true }); const chaves = new Map();
  const r = await envioDoPainel(srv, chaves);
  assert.equal(r.http, 503); assert.match(r.resultado.mensagem, /ainda n.o est. dispon/);
  assert.equal(srv.linhas.length, 0); assert.equal(srv.asaas.cobrancas, 0);
  const tela = painelPix({ pedido: PEDIDO_TELA, resultado: r.resultado });
  assert.equal(tela.includes("data-pix>"), false); assert.equal(tela.includes("mp-pix-qr"), false);
});

test("antecedencia insuficiente (PT410) | recusa sem criar cobranca e orienta a escolher outro horario", async () => {
  const srv = servidor({ prazoCurto: true }); const chaves = new Map();
  const r = await envioDoPainel(srv, chaves);
  assert.equal(r.http, 409); assert.equal(r.resultado.prazoCurto, true); assert.match(r.resultado.mensagem, /escolha outro hor/i);
  assert.equal(srv.linhas.length, 0); assert.equal(srv.asaas.cobrancas, 0);
});

test("falha de rede durante a geracao | a cobranca fica preservada e nenhuma segunda e criada; a tela oferece recuperar a mesma", async () => {
  const srv = servidor({ asaasFalha: true }); const chaves = new Map();
  const r = await envioDoPainel(srv, chaves);
  assert.equal(r.http, 502); assert.equal(srv.asaas.cobrancas, 1); assert.equal(srv.linhas[0].status, "criando");
  for (const k of [r.chave, chave()]) { const n = await srv.enviar(corpoDoPedidoDePagamento({ pedidoId: PEDIDO, idempotencia: k })); assert.equal(n.status, 409); }
  assert.equal(srv.asaas.cobrancas, 1); assert.equal(srv.linhas.length, 1);
  /* Linha aberta mas sem Pix salvo (fechou a pagina no meio): o botao so recupera; ha nota explicando. */
  const aberta = { request_id: PEDIDO, status: "aguardando_pagamento", amount_cents: 500, pix_copy_paste: null, hold_expires_at: new Date(Date.now() + 20 * 60_000).toISOString() };
  const tela = painelPix({ pedido: PEDIDO_TELA, pagamento: aberta });
  assert.match(tela, /data-pix-recuperacao/); assert.match(tela, /nenhuma segunda cobran/); assert.match(tela, /Pagar com Pix/);
  /* Sem a situacao de recuperacao a nota nao aparece. */
  assert.equal(painelPix({ pedido: PEDIDO_TELA }).includes("data-pix-recuperacao"), false);
  assert.equal(painelPix({ pedido: PEDIDO_TELA, pagamento: { ...aberta, pix_copy_paste: "000201TESTE" } }).includes("data-pix-recuperacao"), false);
});

test("isolamento | outro cliente nao enxerga nem aciona o pedido alheio", async () => {
  const srv = servidor({ donoDoPedido: "outro-cliente" }); const chaves = new Map();
  const r = await envioDoPainel(srv, chaves);
  assert.equal(r.http, 404); assert.equal(srv.linhas.length, 0); assert.equal(srv.asaas.cobrancas, 0);
});

test("multiplos pedidos | o envio automatico e do pedido recem-criado; o antigo continua sem cobranca", async () => {
  const srv = servidor(); const chaves = new Map();
  await envioDoPainel(srv, chaves, { pedido: PEDIDO });
  assert.equal(srv.linhas.filter((l) => l.pedido === PEDIDO).length, 1);
  assert.equal(srv.linhas.filter((l) => l.pedido === OUTRO).length, 0);
});

test("prazo vencido | o QR some e nao ha formulario para gerar outro", () => {
  const venc = { request_id: PEDIDO, status: "aguardando_pagamento", amount_cents: 500, pix_copy_paste: "000201TESTE", hold_expires_at: new Date(Date.now() - 60_000).toISOString() };
  const tela = painelPix({ pedido: PEDIDO_TELA, pagamento: venc });
  assert.ok(tela.includes("data-pix-prazo-encerrado")); assert.equal(tela.includes("data-pix>"), false); assert.equal(tela.includes("pagar-pix"), false);
});

test("atendimento gratuito | sem painel de pagamento nao ha o que acionar", () => {
  assert.equal(iniciarPixAutomatico(raiz(), PEDIDO), false);
});

test("falha de rede no envio automatico: 'Preparando seu Pix' nao fica parado e a mesma chave recupera (nenhuma segunda cobranca)", () => {
  const app = readFileSync(new URL("../../outputs/js/conta/spa/app.js", import.meta.url), "utf8");
  assert.match(app, /catch \(erro\) \{[\s\S]{0,260}if \(automatico && aviso\?\.isConnected\) aviso\.textContent = /, "o catch do envio troca o texto de preparo quando e automatico");
  assert.match(app, /nenhuma segunda cobran\\u00e7a ser\\u00e1 criada/, "a mensagem diz que nenhuma segunda cobranca sera criada");
  assert.equal((app.match(/criarPagamentoPix\(/g) || []).length, 1, "continua existindo uma unica chamada de criacao");
});
