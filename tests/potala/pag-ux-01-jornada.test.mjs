import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { jornadaDeAtendimento, jornadaDeCurso, renderizarJornada } from "../../outputs/js/conta/spa/jornada-pedido.js";
import atendimentos from "../../outputs/js/conta/spa/vistas/atendimentos.js";

/* PAG-UX-01 PR 1 | Linha do tempo: apresentacao pura. Sem rede, sem banco, sem relogio implicito. */
const ID = "11111111-1111-4111-8111-111111111111";
const base = { id: ID, servico: "Meditação", modalidade: "online", status: "recebida", horarioId: null, inicio: null, reservaId: null };
const estados = (j) => Object.fromEntries(j.passos.map((p) => [p.id, p.estado]));
const COM_PRECO = { amount_cents: 15000, charge_allowed: true };
const visivel = { pagamentoVisivel: true, opcao: COM_PRECO };

test("pedido novo: solicitação feita, horário em espera, sem pagamento visível, nada liberado", () => {
  const j = jornadaDeAtendimento({ pedido: base });
  assert.deepEqual(estados(j), { solicitacao: "feito", horario: "atual", liberacao: "bloqueado" });
  assert.equal(j.acessoLiberado, false);
  assert.match(j.resumo, /equipe/i);
  assert.match(j.passos[1].texto, /Não há agendamento automático/);
});

test("horário escolhido e pendente: continua aguardando a equipe", () => {
  const j = jornadaDeAtendimento({ pedido: { ...base, status: "em_contato", horarioId: "h1", inicio: "2099-01-01T13:00:00Z" } });
  assert.equal(estados(j).horario, "atual");
  assert.equal(j.acessoLiberado, false);
});

test("horário confirmado sem evidência financeira: agenda confirmada, mas NÃO 'liberado' (ausência de contexto ≠ gratuito)", () => {
  for (const entrada of [{}, { pagamentoVisivel: true }, { pagamentoVisivel: true, opcao: {} }]) {
    const j = jornadaDeAtendimento({ pedido: { ...base, status: "encerrada", reservaId: "r1", horarioId: "h1" }, ...entrada });
    assert.deepEqual(estados(j), { solicitacao: "feito", horario: "feito", liberacao: "pendente" });
    assert.equal(j.acessoLiberado, false);
    assert.doesNotMatch(renderizarJornada(j), /liberado|gratuit|pago/i);
  }
});

test("linha de pagamento do pedido pesa mesmo com o contexto marcado como oculto", () => {
  const j = jornadaDeAtendimento({ pedido: { ...base, status: "encerrada", reservaId: "r1" }, pagamento: { status: "aguardando_pagamento" }, pagamentoVisivel: false });
  assert.equal(estados(j).pagamento, "atual");
  assert.equal(j.acessoLiberado, false);
});

test("status de pedido desconhecido: mensagem conservadora, sem inferir horário nem acesso", () => {
  const j = jornadaDeAtendimento({ pedido: { ...base, status: "algo_novo", reservaId: "r1" }, pagamento: { status: "recebido" }, ...visivel });
  assert.equal(j.acessoLiberado, false);
  assert.equal(estados(j).horario, "atual");
  assert.match(j.passos[1].texto, /atualização/);
  assert.doesNotMatch(renderizarJornada(j), /liberado/i);
});

test("obrigação oficial e sem horário reservado: pagamento bloqueado", () => {
  const j = jornadaDeAtendimento({ pedido: { ...base, vinculo: { stage: "pagamento_indisponivel" } }, ...visivel });
  assert.equal(estados(j).pagamento, "bloqueado");
  assert.equal(j.acessoLiberado, false);
});

test("obrigação oficial e horário escolhido: pagamento pendente, liberação bloqueada", () => {
  const j = jornadaDeAtendimento({ pedido: { ...base, status: "em_contato", horarioId: "h1", vinculo: { stage: "pagamento_disponivel" } }, ...visivel });
  assert.equal(estados(j).pagamento, "pendente");
  assert.equal(estados(j).liberacao, "bloqueado");
});

test("pagamento em andamento e 'confirmado' (identificado) nunca contam como pago", () => {
  for (const status of ["criando", "aguardando_pagamento", "em_processamento", "confirmado"]) {
    const j = jornadaDeAtendimento({ pedido: { ...base, status: "encerrada", reservaId: "r1", horarioId: "h1" }, pagamento: { status }, ...visivel });
    assert.equal(estados(j).pagamento, "atual", status);
    assert.equal(j.acessoLiberado, false, status);
    assert.equal(estados(j).liberacao, "bloqueado", status);
  }
});

test("pagamento recebido + sala aberta pelo servidor: liberação com cobrança", () => {
  const j = jornadaDeAtendimento({ pedido: { ...base, status: "encerrada", reservaId: "r1", horarioId: "h1", salaCliente: "open", vinculo: { payment_state: "recebido_elegivel" } }, pagamento: { status: "recebido" }, ...visivel });
  assert.deepEqual(estados(j), { solicitacao: "feito", horario: "feito", pagamento: "feito", liberacao: "feito" });
  assert.equal(j.acessoLiberado, true);
});

test("pagamento recebido sem horário confirmado não libera", () => {
  const j = jornadaDeAtendimento({ pedido: { ...base, status: "em_contato", horarioId: "h1" }, pagamento: { status: "recebido" }, ...visivel });
  assert.equal(j.acessoLiberado, false);
});

test("problemas de pagamento: atenção, sem liberar", () => {
  for (const status of ["vencido", "cancelado", "estornado", "em_contestacao", "divergente"]) {
    const j = jornadaDeAtendimento({ pedido: { ...base, status: "encerrada", reservaId: "r1" }, pagamento: { status }, ...visivel });
    assert.equal(estados(j).pagamento, "falhou", status);
    assert.equal(j.acessoLiberado, false, status);
  }
});

test("status de pagamento desconhecido não inventa estado final", () => {
  const j = jornadaDeAtendimento({ pedido: { ...base, status: "encerrada", reservaId: "r1" }, pagamento: { status: "xyz" }, ...visivel });
  assert.equal(estados(j).pagamento, "pendente");
  assert.equal(j.acessoLiberado, false);
});

test("cancelado e encerrado sem horário: nada a liberar, sem pagamento", () => {
  const c = jornadaDeAtendimento({ pedido: { ...base, status: "cancelada" }, ...visivel });
  assert.deepEqual(estados(c), { solicitacao: "feito", horario: "nao_se_aplica", liberacao: "nao_se_aplica" });
  assert.equal(c.resumo, "Pedido cancelado.");
  const e = jornadaDeAtendimento({ pedido: { ...base, status: "encerrada" }, ...visivel });
  assert.equal(estados(e).liberacao, "nao_se_aplica");
  assert.equal(e.acessoLiberado, false);
});

test("serviço sem preço: sem etapa de pagamento e nenhuma palavra 'gratuito'", () => {
  for (const opcao of [null, {}, { amount_cents: null }, { amount_cents: 0 }, { amount_cents: undefined }]) {
    const j = jornadaDeAtendimento({ pedido: base, pagamentoVisivel: true, opcao });
    assert.equal("pagamento" in estados(j), false);
    assert.doesNotMatch(renderizarJornada(j), /gratuit|grátis|sem custo|R\$/i);
  }
});

test("contexto de pagamento oculto: etapa não aparece mesmo com preço", () => {
  const j = jornadaDeAtendimento({ pedido: base, pagamentoVisivel: false, opcao: COM_PRECO });
  assert.equal("pagamento" in estados(j), false);
});

test("entradas incompletas ou legadas não quebram", () => {
  for (const entrada of [undefined, {}, { pedido: null }, { pedido: {} }, { pedido: { id: ID } }]) assert.equal(jornadaDeAtendimento(entrada), null);
  assert.equal(renderizarJornada(null), "");
  assert.equal(renderizarJornada({ passos: [] }), "");
  const j = jornadaDeAtendimento({ pedido: { status: "recebida" }, pagamento: undefined, opcao: undefined, pagamentoVisivel: true });
  assert.equal(j.acessoLiberado, false);
  const legado = jornadaDeAtendimento({ pedido: { status: "algo_novo" } });
  assert.equal(legado.acessoLiberado, false);
});

test("cursos: adaptador cobre os 6 estados e só libera com matrícula", () => {
  const por = (status, extra = {}) => jornadaDeCurso({ pedido: { status }, pagamentoVisivel: true, ...extra });
  assert.equal(por("solicitada").acessoLiberado, false);
  assert.equal(por("aguardando_pagamento").passos.find((p) => p.id === "pagamento").estado, "atual");
  assert.equal(por("pagamento_confirmado").acessoLiberado, false);
  assert.equal(por("matriculada").acessoLiberado, true);
  assert.equal(por("recusada").passos.at(-1).estado, "nao_se_aplica");
  assert.equal(por("cancelada").acessoLiberado, false);
  assert.equal(jornadaDeCurso({}), null);
});

test("HTML: escapa texto, marca etapa atual, estado em texto e sem controles", () => {
  const j = jornadaDeAtendimento({ pedido: base });
  j.passos[0].nome = '<img src=x onerror="a">';
  const h = renderizarJornada(j);
  assert.equal(h.includes("<img"), false);
  assert.match(h, /&lt;img/);
  assert.match(h, /aria-current="step"/);
  assert.match(h, /<ol class="mp-jornada-passos">/);
  assert.match(h, /Em andamento/);
  for (const proibido of ["<button", "<form", "<input", "<a ", "data-pix", "00020126"]) assert.equal(h.includes(proibido), false, proibido);
});

test("pureza: o módulo não usa rede, storage, relógio nem Supabase", () => {
  const src = readFileSync(new URL("../../outputs/js/conta/spa/jornada-pedido.js", import.meta.url), "utf8");
  for (const proibido of ["fetch(", "localStorage", "sessionStorage", "Date.now", "new Date", "supabase", "document.", "window.", "import "]) assert.equal(src.includes(proibido), false, proibido);
});

test("integração: pedido ativo e cancelado mostram a linha do tempo; o cancelado diz que foi cancelado", () => {
  const pedido = { ...base, dataPreferida: "2099-01-10", periodoPreferido: "manha" };
  const outro = { ...pedido, id: "22222222-2222-4222-8222-222222222222", status: "cancelada" };
  const html = atendimentos.renderizar({ atendimentos: [pedido, outro], pagamentosPix: null, agora: new Date("2098-01-01T00:00:00Z") });
  assert.equal((html.match(/class="mp-jornada"/g) || []).length, 2);
  assert.match(html, /mp-jornada-resumo">Pedido cancelado\./);
  assert.doesNotMatch(html, /gratuit/i);
});

test("integração: valor de outro pedido não aparece como pagamento deste; sem contexto, sem etapa", () => {
  const pedido = { ...base, dataPreferida: "2099-01-10", periodoPreferido: "manha" };
  const pix = { ativo: false, informativo: true, porPedido: {}, opcoes: { "99999999-9999-4999-8999-999999999999": COM_PRECO } };
  const semEtapa = atendimentos.renderizar({ atendimentos: [pedido], pagamentosPix: pix, agora: new Date("2098-01-01T00:00:00Z") });
  assert.doesNotMatch(semEtapa, /mp-jornada-nome">Pagamento/);
  const comEtapa = atendimentos.renderizar({ atendimentos: [pedido], pagamentosPix: { ...pix, opcoes: { [ID]: COM_PRECO } }, agora: new Date("2098-01-01T00:00:00Z") });
  assert.doesNotMatch(comEtapa, /mp-jornada-nome">Pagamento/, "preço sozinho não exige pagamento");
  assert.doesNotMatch(comEtapa, /Pagamento recebido/);
});

test("decisão oficial da sala prevalece sobre o preço e a consulta legada não ganha cobrança retroativa", () => {
  const confirmado = { ...base, status: "encerrada", reservaId: "r1", salaCliente: "open" };
  for (const opcao of [null, COM_PRECO]) {
    const j = jornadaDeAtendimento({ pedido: confirmado, opcao, pagamentoVisivel: true });
    assert.equal(j.acessoLiberado, true);
    assert.equal(estados(j).pagamento, undefined);
  }
});

test("servidor bloqueia sala por pagamento, mesmo com consulta confirmada", () => {
  const pedido = { ...base, status: "encerrada", reservaId: "r1", salaCliente: "payment_required" };
  const j = jornadaDeAtendimento({ pedido });
  assert.equal(estados(j).pagamento, "pendente");
  assert.equal(j.acessoLiberado, false);
});

test("sala cedo ou leitura indisponível não afirma acesso", () => {
  const pedido = { ...base, status: "encerrada", reservaId: "r1" };
  assert.equal(jornadaDeAtendimento({ pedido: { ...pedido, salaCliente: "too_early" } }).acessoLiberado, false);
  assert.equal(jornadaDeAtendimento({ pedido: { ...pedido, salaCliente: "unavailable" }, pagamento: { status: "recebido" } }).acessoLiberado, false);
});
