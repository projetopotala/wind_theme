import { test } from "node:test";
import assert from "node:assert/strict";
import { comVinculo, linhaDoVinculo, mensagemDaEtapa, precoOficialDoVinculo } from "../../outputs/js/conta/spa/vinculo-pedido.js";

const ID = "11111111-1111-4111-8111-111111111111";
const ctx = (extra = {}) => ({ request_id: ID, offering_id: "of-1", professional_name: "Ana <b>", starts_at: "2030-01-10T15:00:00Z", amount_cents: 15000, prepayment_required: true, stage: "pagamento_indisponivel", ...extra });

test("sem contexto (migration ausente ou falha de leitura) o pedido segue exatamente como era", () => {
  const pedidos = [{ id: ID, status: "recebida" }];
  assert.equal(comVinculo(pedidos, []), pedidos);
  assert.equal(comVinculo(pedidos, null), pedidos);
  assert.equal(linhaDoVinculo(pedidos[0]), "");
});

test("o contexto e ligado so ao pedido do mesmo id e ignora etapa desconhecida", () => {
  const pedidos = [{ id: ID, status: "recebida" }, { id: "outro", status: "recebida" }];
  const r = comVinculo(pedidos, [ctx(), ctx({ request_id: "outro", stage: "inventada" })]);
  assert.equal(r[0].vinculo.offering_id, "of-1"); assert.equal(r[1].vinculo, undefined);
});

test("mostra profissional, horario e valor oficial escapados; sem ids, tabelas nem estados internos", () => {
  const html = linhaDoVinculo(comVinculo([{ id: ID, status: "recebida" }], [ctx()])[0]);
  assert.match(html, /Com Ana &lt;b&gt;/); assert.match(html, /Valor oficial/); assert.match(html, /R\$\s?150,00/);
  assert.doesNotMatch(html, new RegExp(ID)); assert.doesNotMatch(html, /appointment|payment|pagamento_indisponivel(?!")/);
  assert.match(html, /nada foi cobrado/);
});

test("etapas explicam o que acontece: sem horario, horario indisponivel, aguardando e pago", () => {
  assert.match(mensagemDaEtapa(ctx({ stage: "aguardando_horario" })), /Nenhuma cobrança é criada antes/);
  assert.doesNotMatch(mensagemDaEtapa(ctx({ stage: "aguardando_horario", prepayment_required: false })), /cobrança/);
  assert.match(mensagemDaEtapa(ctx({ stage: "horario_indisponivel" })), /não está mais disponível/);
  assert.match(mensagemDaEtapa(ctx({ stage: "aguardando_pagamento" })), /Pix/);
  assert.match(mensagemDaEtapa(ctx({ stage: "pago_aguardando_confirmacao" })), /Pagamento recebido/);
  assert.equal(mensagemDaEtapa(ctx({ stage: "aguardando_confirmacao" })), "");
});

test("so aparece em pedido aberto; consulta confirmada ou cancelada nao ganha linha", () => {
  assert.equal(linhaDoVinculo({ id: ID, status: "encerrada", vinculo: ctx() }), "");
  assert.equal(linhaDoVinculo({ id: ID, status: "cancelada", vinculo: ctx() }), "");
  assert.equal(precoOficialDoVinculo({ vinculo: ctx({ amount_cents: null }) }), "");
});

/* ---- PAG-UX-04B: preco oficial x congelado, sem fallback do catalogo com contexto, estados financeiros ---- */
import vista from "../../outputs/js/conta/spa/vistas/atendimentos.js";

const OPCOES_B = [{ id: "med-a", service: "Meditação", modality: "online" }];
const SELECAO_B = [{ offering_id: "med-a", professionals: [{ id: "p1", name: "Ana" }], price_cents: 15000, currency: "BRL" }];
const AGORA_B = new Date("2026-12-02T12:00:00Z");
const PEDIDO_B = { id: ID, servico: "Meditação", modalidade: "online", status: "recebida", dataPreferida: "2099-01-10", periodoPreferido: "manha", horarioId: null, inicio: null, reservaId: null };
const telaCompleta = (vinculo, estado = { demonstracao: true }) => vista.renderizar({ estado, atendimentoDisponivel: true, opcoesAtendimento: OPCOES_B, horariosAtendimento: [], selecaoAtendimento: SELECAO_B, agora: AGORA_B, atendimentos: [vinculo === undefined ? PEDIDO_B : { ...PEDIDO_B, vinculo }] });
const tela = (v) => ((telaCompleta(v).split('<li class="mp-atendimento">')[1] || '').split('</section>')[0]);

test("sem contexto oficial o fallback legado do catalogo continua (previa demonstrativa)", () => {
  assert.equal(tela(undefined).includes("data-pix-demo-compacto"), true);
});

test("com contexto oficial e sem preco valido: nada de preco do catalogo, nada de 'gratuito', nenhuma previa Pix", () => {
  const html = tela(ctx({ amount_cents: null, charged_amount_cents: null, price_state: "sem_preco", payment_state: "nenhum", stage: "aguardando_confirmacao" }));
  assert.equal(html.includes("data-pix-demo-compacto"), false);
  assert.doesNotMatch(html, /150,00/); assert.doesNotMatch(html, /gratuit/i);
  assert.match(html, /Valor ainda não definido/);
});

test("com contexto oficial e preco vigente a previa usa o valor oficial do banco, nao o do catalogo", () => {
  const html = tela(ctx({ amount_cents: 20000, payment_state: "nenhum", stage: "pagamento_indisponivel" }));
  assert.match(html, /data-pix-demo-compacto/); assert.match(html, /200,00/); assert.doesNotMatch(html, /150,00/);
});

test("com cobranca criada: mostra o valor CONGELADO, nao a previa, e avisa que o preco mudou", () => {
  const html = tela(ctx({ amount_cents: 20000, charged_amount_cents: 15000, price_state: "cobranca", payment_state: "aguardando_pagamento", stage: "aguardando_pagamento" }));
  assert.equal(html.includes("data-pix-demo-compacto"), false, "com cobranca real nao existe previa");
  assert.match(html, /Valor da cobrança/); assert.match(html, /150,00/); assert.doesNotMatch(html, /Valor oficial/);
  assert.match(html, /valor da cobrança já criada é mantido/);
});

test("cada situacao financeira tem frase propria e nenhuma fora do 'recebido elegivel' diz que o atendimento esta liberado", () => {
  const etapas = ["criando_pagamento", "aguardando_pagamento", "pagamento_em_processamento", "pagamento_identificado", "pago_aguardando_confirmacao", "pagamento_em_conferencia", "pagamento_vencido", "pagamento_cancelado", "pagamento_estornado", "pagamento_em_contestacao"];
  const frases = etapas.map((stage) => mensagemDaEtapa(ctx({ stage })));
  assert.equal(new Set(frases).size, etapas.length, "frases distintas");
  for (const [i, f] of frases.entries()) {
    assert.ok(f, etapas[i]);
    assert.doesNotMatch(f, /liberad|confirmado!|consulta confirmada/i);
    if (etapas[i] !== "pago_aguardando_confirmacao" && etapas[i] !== "pagamento_em_conferencia") assert.doesNotMatch(f, /Pagamento recebido/);
  }
  assert.match(mensagemDaEtapa(ctx({ stage: "pagamento_em_conferencia" })), /conferindo/);
});
