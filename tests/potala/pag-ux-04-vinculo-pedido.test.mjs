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
