import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { criarDadosSupabase } from "../../outputs/js/conta/adaptadores/supabase.js";
import { ligacaoDaSala } from "../../outputs/js/conta/spa/vistas/atendimentos.js";
import atendimentos from "../../outputs/js/conta/spa/vistas/atendimentos.js";
import { jornadaDeAtendimento } from "../../outputs/js/conta/spa/jornada-pedido.js";
import { leituraAindaPertenceASessao } from "../../outputs/js/conta/spa/app.js";
import { ajustarRelogio } from "../../outputs/js/conta/pagamentos/prazo-pix.js";
/* FIN-PROD-10C: sem referencia do servidor nenhum prazo e afirmado; estes testes partem de "servidor = agora". */
ajustarRelogio(Date.now());

const ID = "11111111-1111-4111-8111-111111111111";
const pedido = { id: ID, status: "encerrada", modalidade: "online", reservaId: "r1", inicio: "2099-01-01T15:00:00Z" };

test("contexto da sala consulta apenas pedidos próprios confirmados e devolve estado mínimo", async () => {
  const chamadas = [];
  const dados = criarDadosSupabase({ client: { from() {}, async rpc(nome, args) {
    chamadas.push([nome, args]);
    return { data: { role: "client", state: "open", requester_name: "Não propagar" }, error: null };
  } } });
  const estados = await dados.contextosSalaCliente([pedido, { ...pedido, id: "22222222-2222-4222-8222-222222222222", status: "recebida" }]);
  assert.deepEqual(chamadas, [["appointment_room_context", { p_request_id: ID }]]);
  assert.deepEqual(estados, [{ request_id: ID, state: "open" }]);
});

test("falha ou papel inesperado fecha a apresentação da sala", async () => {
  for (const resposta of [{ data: null, error: { code: "PGRST301" } }, { data: { role: "professional", state: "open" }, error: null }]) {
    const dados = criarDadosSupabase({ client: { from() {}, async rpc() { return resposta; } } });
    assert.deepEqual(await dados.contextosSalaCliente([pedido]), [{ request_id: ID, state: "unavailable" }]);
  }
  assert.doesNotMatch(ligacaoDaSala({ ...pedido, salaCliente: "unavailable" }, "confirmada"), /Entrar na sala/);
});

test("preço não exige pagamento; decisão do servidor controla a sala", () => {
  const op = { amount_cents: 15000 };
  const legado = jornadaDeAtendimento({ pedido: { ...pedido, salaCliente: "open" }, opcao: op, pagamentoVisivel: true });
  assert.equal(legado.passos.some((etapa) => etapa.id === "pagamento"), false);
  assert.equal(legado.acessoLiberado, true);
  const bloqueado = jornadaDeAtendimento({ pedido: { ...pedido, salaCliente: "payment_required" }, opcao: op });
  assert.equal(bloqueado.passos.find((etapa) => etapa.id === "pagamento")?.texto, "Aguardando o pagamento.");
  assert.equal(bloqueado.acessoLiberado, false);
  assert.doesNotMatch(ligacaoDaSala({ ...pedido, salaCliente: "payment_required" }, "confirmada"), /Entrar na sala/);
});

test("pagamento recebido elegível e em conferência preservam estados distintos", () => {
  const recebido = { status: "recebido" };
  const elegivel = jornadaDeAtendimento({ pedido: { ...pedido, salaCliente: "too_early", vinculo: { stage: "pago_aguardando_confirmacao", payment_state: "recebido_elegivel" } }, pagamento: recebido });
  assert.equal(elegivel.passos.find((etapa) => etapa.id === "pagamento")?.estado, "feito");
  assert.equal(elegivel.acessoLiberado, false);
  const conferencia = jornadaDeAtendimento({ pedido: { ...pedido, salaCliente: "payment_required", vinculo: { stage: "pagamento_em_conferencia" } }, pagamento: recebido });
  assert.equal(conferencia.passos.find((etapa) => etapa.id === "pagamento")?.estado, "falhou");
  assert.equal(conferencia.acessoLiberado, false);
});

test("status recebido isolado não comprova elegibilidade; contexto oficial distingue conferência e estorno", () => {
  for (const [payment_state, esperado] of [["recebido_em_conferencia", "falhou"], ["estornado", "falhou"], ["em_contestacao", "falhou"], ["nenhum", "falhou"]]) {
    const atual = jornadaDeAtendimento({ pedido: { ...pedido, salaCliente: "payment_required", vinculo: { payment_state } }, pagamento: { status: "recebido" } });
    assert.equal(atual.passos.find((etapa) => etapa.id === "pagamento")?.estado, esperado);
    assert.equal(atual.acessoLiberado, false);
  }
});

test("consulta com cobrança mostra snapshot financeiro em vez do preço atual", () => {
  const html = atendimentos.renderizar({ atendimentos: [{ ...pedido, servico: "Meditação", salaCliente: "too_early", vinculo: { payment_state: "recebido_elegivel", charged_amount_cents: 10000 } }], agora: new Date("2026-12-01T12:00:00Z"), pagamentosPix: { ativo: false, opcoes: { [ID]: { amount_cents: 15000, currency: "BRL" } }, porPedido: { [ID]: { status: "recebido", amount_cents: 10000 } } } });
  assert.match(html, /Valor da cobrança:.*100,00/);
  assert.doesNotMatch(html, /Preço atual da oferta:.*150,00|nenhuma cobrança retroativa/);
});

test("horário ou pagamento indisponível não oferecem novo Pix", () => {
  for (const stage of ["pagamento_indisponivel", "horario_indisponivel"]) {
    const base = { ...pedido, status: "recebida", servico: "Meditação", vinculo: { stage, payment_state: "nenhum", prepayment_required: true } };
    const pix = { ativo: true, porPedido: {}, opcoes: {} };
    const html = atendimentos.renderizar({ atendimentos: [base], agora: new Date("2026-12-01T12:00:00Z"), pagamentosPix: pix });
    assert.doesNotMatch(html, /data-form="pagar-pix"/);
    const recuperacao = atendimentos.renderizar({ atendimentos: [base], agora: new Date("2026-12-01T12:00:00Z"), pagamentosPix: { ...pix, porPedido: { [ID]: { status: "aguardando_pagamento", amount_cents: 10000, pix_copy_paste: "CODIGO_EXISTENTE", hold_expires_at: new Date(Date.now() + 20 * 60_000).toISOString() } } } });
    assert.match(recuperacao, /CODIGO_EXISTENTE/);
    assert.doesNotMatch(recuperacao, /data-form="pagar-pix"/);
  }
});

test("estorno e contestação continuam visíveis em consulta confirmada, sem entrada na sala", () => {
  for (const status of ["estornado", "em_contestacao", "divergente"]) {
    const atual = { ...pedido, salaCliente: "payment_required" };
    const jornada = jornadaDeAtendimento({ pedido: atual, pagamento: { status } });
    assert.equal(jornada.passos.find((etapa) => etapa.id === "pagamento")?.estado, "falhou");
    assert.doesNotMatch(ligacaoDaSala(atual, "confirmada"), /Entrar na sala/);
  }
});

test("adaptador preguiçoso encaminha as duas leituras oficiais", () => {
  const fonte = readFileSync(new URL("../../outputs/js/conta/conta.js", import.meta.url), "utf8");
  assert.match(fonte, /contextoPedidos: delegar\("contextoPedidos"\)/);
  assert.match(fonte, /contextosSalaCliente: delegar\("contextosSalaCliente"\)/);
});

test("resposta atrasada não publica dados após logout, troca de conta ou nova leitura", () => {
  const requisicao = { usuarioId: "cliente-a" };
  const autenticado = { status: "autenticado", usuario: { id: "cliente-a" } };
  assert.equal(leituraAindaPertenceASessao(requisicao, requisicao, autenticado), true);
  assert.equal(leituraAindaPertenceASessao(requisicao, requisicao, { status: "visitante", usuario: null }), false);
  assert.equal(leituraAindaPertenceASessao(requisicao, requisicao, { status: "carregando", usuario: { id: "cliente-a" } }), false);
  assert.equal(leituraAindaPertenceASessao(requisicao, requisicao, { status: "autenticado", usuario: { id: "cliente-b" } }), false);
  assert.equal(leituraAindaPertenceASessao(requisicao, null, autenticado), false);
  assert.equal(leituraAindaPertenceASessao(requisicao, { usuarioId: "cliente-a" }, autenticado), false);
});
