import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { estadoDeLiberacao, situacaoDoPedidoDeCurso, acessoDisponivelDoCurso } from "../../outputs/js/conta/pagamentos/liberacao.js";
import { jornadaDeAtendimento, jornadaDeCurso, renderizarJornada } from "../../outputs/js/conta/spa/jornada-pedido.js";
import { pedidosDeInscricao } from "../../outputs/js/conta/spa/vistas/cursos.js";

/*
 * HOM-PROD-08 | Meu Potala: estados da liberacao automatica. O navegador so TRADUZ o que o servidor gravou: nunca decide
 * que um pagamento foi recebido, que o atendimento foi confirmado ou que a sala abre. Pix agendado nao e pagamento recebido.
 */
const ler = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");
const jornada = (args) => jornadaDeAtendimento({ ...args, liberacao: estadoDeLiberacao(args.pedido?.liberacao) });
const PEDIDO = (extra = {}) => ({ id: "11111111-1111-4111-8111-111111111111", status: "recebida", horarioId: "slot", inicio: "2026-12-20T13:00:00Z", modalidade: "online", ...extra });
const vinculo = (payment_state, stage = "aguardando_pagamento") => ({ payment_state, stage, prepayment_required: true });

test("estadoDeLiberacao | so aceita estados conhecidos do servidor; o resto vira null (a tela segue como antes)", () => {
  for (const estado of ["aguardando_pagamento", "pagamento_em_processamento", "pagamento_recebido", "processando_confirmacao", "atendimento_confirmado", "pagamento_em_revisao", "cobranca_expirada"]) {
    assert.equal(estadoDeLiberacao(estado)?.id, estado);
    assert.equal(estadoDeLiberacao({ state: estado })?.id, estado);
  }
  for (const estranho of [null, undefined, "", "liberado", "recebido", "__proto__", "constructor", 7, {}, { state: "toString" }]) assert.equal(estadoDeLiberacao(estranho), null, String(estranho));
});

test("rotulos exatos pedidos para o cliente", () => {
  assert.equal(estadoDeLiberacao("aguardando_pagamento").rotulo, "Aguardando pagamento");
  assert.equal(estadoDeLiberacao("pagamento_recebido").rotulo, "Pagamento recebido");
  assert.equal(estadoDeLiberacao("processando_confirmacao").rotulo, "Processando confirmação");
  assert.equal(estadoDeLiberacao("atendimento_confirmado").rotulo, "Atendimento confirmado");
  assert.equal(estadoDeLiberacao("pagamento_em_revisao").rotulo, "Pagamento em revisão");
});

test("atendimento | Pix agendado ou aberto: 'Aguardando pagamento', nunca 'Pagamento recebido', e explica que agendamento so conta quando recebido", () => {
  const j = jornada({ pedido: PEDIDO({ liberacao: "aguardando_pagamento", vinculo: vinculo("aguardando_pagamento") }), pagamento: { status: "aguardando_pagamento" } });
  assert.equal(j.rotuloLiberacao, "Aguardando pagamento");
  const pag = j.passos.find((p) => p.id === "pagamento");
  assert.notEqual(pag.estado, "feito");
  const html = renderizarJornada(j);
  assert.match(html, /Aguardando pagamento/); assert.match(html, /agendado no banco/i);
  assert.doesNotMatch(html, /Pagamento recebido/);
  assert.equal(j.acessoLiberado, false);
});

test("atendimento | recebido e elegivel com a confirmacao automatica LIGADA: 'Processando confirmacao', sem pedir nada ao cliente", () => {
  const j = jornada({ pedido: PEDIDO({ liberacao: "processando_confirmacao", vinculo: vinculo("recebido_elegivel", "pago_aguardando_confirmacao") }), pagamento: { status: "recebido" } });
  assert.equal(j.rotuloLiberacao, "Processando confirmação");
  assert.equal(j.passos.find((p) => p.id === "pagamento").estado, "feito");
  assert.match(j.resumo, /Processando a confirmação/);
  assert.match(j.aviso, /nem pagar de novo/);
  assert.equal(j.acessoLiberado, false, "a sala so abre quando o servidor devolve open");
  assert.equal(j.passos.find((p) => p.id === "liberacao").estado, "bloqueado");
});

test("atendimento | recebido com a chave DESLIGADA: 'Pagamento recebido' (a equipe confirma), sem prometer liberacao", () => {
  const j = jornada({ pedido: PEDIDO({ liberacao: "pagamento_recebido", vinculo: vinculo("recebido_elegivel", "pago_aguardando_confirmacao") }), pagamento: { status: "recebido" } });
  assert.equal(j.rotuloLiberacao, "Pagamento recebido");
  assert.equal(j.acessoLiberado, false);
  assert.doesNotMatch(renderizarJornada(j), /Processando/);
});

test("atendimento | revisao financeira e cobranca expirada aparecem como atencao, sem acao de pagar de novo", () => {
  for (const [estado, rotulo] of [["pagamento_em_revisao", "Pagamento em revisão"], ["cobranca_expirada", "Cobrança expirada"]]) {
    const j = jornada({ pedido: PEDIDO({ liberacao: estado, vinculo: vinculo("recebido_em_conferencia", "pagamento_em_conferencia") }), pagamento: { status: "recebido" } });
    assert.equal(j.rotuloLiberacao, rotulo);
    assert.equal(j.passos.find((p) => p.id === "pagamento").estado, "falhou");
    assert.equal(j.acessoLiberado, false);
  }
  assert.match(estadoDeLiberacao("pagamento_em_revisao").detalhe, /Não pague de novo/);
});

test("atendimento | confirmado, cancelado e encerrado sem horario: o estado de liberacao nunca sobrescreve o desfecho", () => {
  const confirmado = jornada({ pedido: PEDIDO({ status: "encerrada", reservaId: "sched", liberacao: "aguardando_pagamento", salaCliente: "open", vinculo: vinculo("recebido_elegivel", "pagamento_confirmado") }), pagamento: { status: "recebido" } });
  assert.equal(confirmado.rotuloLiberacao, undefined); assert.equal(confirmado.acessoLiberado, true);
  const cancelado = jornada({ pedido: PEDIDO({ status: "cancelada", liberacao: "processando_confirmacao" }) });
  assert.equal(cancelado.resumo, "Pedido cancelado."); assert.equal(cancelado.rotuloLiberacao, undefined);
  const semHorario = jornada({ pedido: PEDIDO({ status: "encerrada", reservaId: null, liberacao: "processando_confirmacao" }) });
  assert.equal(semHorario.rotuloLiberacao, undefined);
});

test("atendimento | sem o campo (banco sem a migration) a jornada e IDENTICA a de antes", () => {
  const base = { pedido: PEDIDO({ vinculo: vinculo("aguardando_pagamento") }), pagamento: { status: "aguardando_pagamento" } };
  const antes = jornada(base);
  const comNull = jornada({ ...base, pedido: { ...base.pedido, liberacao: null } });
  const desconhecido = jornada({ ...base, pedido: { ...base.pedido, liberacao: "inventado" } });
  assert.deepEqual(comNull, antes); assert.deepEqual(desconhecido, antes);
  assert.equal("rotuloLiberacao" in antes, false);
});

test("atendimento | HTML escapado e sem scripts mesmo com texto hostil vindo do servidor", () => {
  const j = jornada({ pedido: PEDIDO({ liberacao: "processando_confirmacao", vinculo: vinculo("recebido_elegivel") }) });
  j.aviso = "<img src=x onerror=alert(1)>"; j.rotuloLiberacao = "<b>x</b>";
  const html = renderizarJornada(j);
  assert.doesNotMatch(html, /<img|<b>/);
});

/* ---------------- cursos ---------------- */
test("curso | Pix aberto/agendado nunca e 'recebido'; recebido sem matricula e 'Processando matricula'; revisao nao pede novo pagamento", () => {
  const aberto = situacaoDoPedidoDeCurso({ status: "aguardando_pagamento", pix: { status: "aguardando_pagamento" } });
  assert.equal(aberto.rotulo, "Aguardando pagamento"); assert.match(aberto.nota, /agendado no banco/);
  assert.equal(situacaoDoPedidoDeCurso({ status: "aguardando_pagamento", pix: { status: "em_processamento" } }).rotulo, "Pagamento em andamento");
  const recebido = situacaoDoPedidoDeCurso({ status: "aguardando_pagamento", pix: { status: "recebido" } });
  assert.equal(recebido.rotulo, "Processando matrícula"); assert.match(recebido.nota, /não é preciso pagar de novo/i);
  assert.equal(situacaoDoPedidoDeCurso({ status: "aguardando_pagamento", pix: { status: "divergente" } }).rotulo, "Pagamento em revisão");
  assert.equal(situacaoDoPedidoDeCurso({ status: "matriculada", pix: { status: "recebido" } }).rotulo, "Matrícula confirmada");
  for (const sem of [null, {}, { status: "solicitada" }, { status: "recusada", pix: { status: "recebido" } }, { status: "cancelada", pix: { status: "aguardando_pagamento" } }]) assert.equal(situacaoDoPedidoDeCurso(sem), null, JSON.stringify(sem));
});

test("curso | tela: cada situacao aparece com o rotulo certo e Pix recebido nunca fica como 'aguardando'", () => {
  const html = pedidosDeInscricao([
    { id: "a", status: "aguardando_pagamento", course_title: "A", price_cents: 100, pix: { status: "aguardando_pagamento", pix_expires_at: "2099-01-01T00:00:00Z" } },
    { id: "b", status: "aguardando_pagamento", course_title: "B", price_cents: 100, pix: { status: "recebido" } },
    { id: "c", status: "matriculada", course_title: "C", price_cents: 100, pix: { status: "recebido" } },
    { id: "d", status: "aguardando_pagamento", course_title: "D", price_cents: 100, pix: { status: "divergente" } },
  ]);
  const cartao = (id) => html.split(`data-inscricao-curso="${id}"`)[1].split("</li>")[0];
  assert.match(cartao("a"), /Aguardando pagamento/); assert.doesNotMatch(cartao("a"), /Processando matrícula|Matrícula confirmada/);
  assert.match(cartao("b"), /Processando matrícula/); assert.doesNotMatch(cartao("b"), /data-form="pagar-pix-curso"/, "recebido nunca oferece pagar de novo");
  assert.match(cartao("c"), /Matrícula confirmada/);
  assert.match(cartao("d"), /Pagamento em revisão/);
  assert.doesNotMatch(cartao("b"), /Situação do Pix:<\/strong> recebido/);
});

test("curso | jornada: recebido sem matricula = 'Processando a matricula'; matriculado = confirmada; Pix aberto nao e recebido", () => {
  const por = (status, pagamento) => jornadaDeCurso({ pedido: { status }, pagamento, pagamentoVisivel: true });
  const proc = por("aguardando_pagamento", { status: "recebido" });
  assert.equal(proc.passos.find((p) => p.id === "pagamento").texto, "Pagamento recebido. Processando a matrícula.");
  assert.equal(proc.passos.find((p) => p.id === "liberacao").texto, "Processando a matrícula.");
  assert.equal(proc.acessoLiberado, false);
  assert.equal(por("matriculada", { status: "recebido" }).acessoLiberado, true);
  const aberto = por("aguardando_pagamento", { status: "aguardando_pagamento" });
  assert.equal(aberto.passos.find((p) => p.id === "pagamento").estado, "atual");
});

test("curso | 'Acesso disponivel' so com matricula E endereco do conteudo entregue pelo servidor", () => {
  assert.equal(acessoDisponivelDoCurso({ conteudoHref: "/curso/x" }), true);
  for (const sem of [null, {}, { conteudoHref: "" }, { conteudoHref: null }]) assert.equal(acessoDisponivelDoCurso(sem), false);
});

/* ---------------- fiacao e seguranca do navegador ---------------- */
test("navegador | so le o estado (RPC de leitura); nunca chama confirmacao, matricula ou RPC de servico", () => {
  const fontes = ["outputs/js/conta/adaptadores/supabase.js", "outputs/js/conta/spa/app.js", "outputs/js/conta/spa/jornada-pedido.js", "outputs/js/conta/pagamentos/liberacao.js", "outputs/js/conta/spa/vistas/cursos.js", "outputs/js/conta/sessao.js"];
  for (const f of fontes) {
    const src = ler(f);
    assert.doesNotMatch(src, /pay_auto_confirm_(reservation|by_provider|candidates|note)|course_pix_retry_enrollment|course_pix_pending_enrollments|pay_auto_confirm_settings/, f);
    assert.doesNotMatch(src, /confirm_appointment_request_reservation|confirm_course_enrollment_payment/, f);
  }
  const adapter = ler("outputs/js/conta/adaptadores/supabase.js");
  assert.match(adapter, /client\.rpc\("my_appointment_release_state", \{ p_request_id: pedido\.id \}\)/);
  assert.match(ler("outputs/js/conta/spa/app.js"), /sessao\.estadosLiberacao\(resultado\.atendimentos\)/);
});

test("navegador | falha na leitura da liberacao nao derruba a tela e a demonstracao devolve lista vazia", () => {
  const app = ler("outputs/js/conta/spa/app.js");
  const i = app.indexOf("sessao.estadosLiberacao(");
  assert.match(app.slice(i - 60, i + 200), /try \{[\s\S]*estadosLiberacao[\s\S]*\} catch \{\s*resultado\.estadosLiberacao = \[\];/);
  assert.match(ler("outputs/js/conta/adaptadores/demonstracao.js"), /async estadosLiberacao\(\) \{ return \[\]; \}/);
});

/* ---------------- HOM-PROD-08B: estados de curso por desfecho + atualizacao sem recarregar ---------------- */
import { aguardaAtualizacaoDoServidor } from "../../outputs/js/conta/pagamentos/liberacao.js";

const PEDIDO_CURSO = (status, pix) => ({ id: "x", status, course_title: "C", price_cents: 100, pix });

test("curso 08B | cada desfecho do servidor tem o seu estado e nunca promete o que nao aconteceu", () => {
  const sit = (status, pix) => situacaoDoPedidoDeCurso(PEDIDO_CURSO(status, pix));
  assert.equal(sit("aguardando_pagamento", { status: "recebido", enrollment_outcome: "matricula_pendente" }).rotulo, "Matrícula pendente");
  assert.equal(sit("aguardando_pagamento", { status: "recebido", enrollment_outcome: "pendente" }).rotulo, "Processando matrícula");
  assert.equal(sit("aguardando_pagamento", { status: "recebido" }).rotulo, "Processando matrícula");
  assert.equal(sit("aguardando_pagamento", { status: "recebido", enrollment_outcome: "pagamento_tardio" }).rotulo, "Pagamento tardio");
  assert.equal(sit("cancelada", { status: "recebido", enrollment_outcome: "pagamento_tardio" }).rotulo, "Pagamento tardio");
  assert.equal(sit("aguardando_pagamento", { status: "recebido", enrollment_outcome: "revisao" }).rotulo, "Pagamento em revisão");
  assert.equal(sit("matriculada", { status: "recebido", enrollment_outcome: "matriculada" }).rotulo, "Matrícula confirmada");
  assert.equal(sit("matriculada", { status: "recebido", enrollment_outcome: "revisao" }).rotulo, "Pagamento em revisão", "matricula nao comprovada nao e 'confirmada'");
  assert.equal(sit("aguardando_pagamento", { status: "estornado" }).rotulo, "Estorno");
  assert.equal(sit("aguardando_pagamento", { status: "em_contestacao" }).rotulo, "Contestação");
  assert.equal(sit("matriculada", { status: "estornado" }).rotulo, "Estorno", "estorno nunca aparece como matricula confirmada");
  assert.equal(sit("matriculada", { status: "em_contestacao" }).rotulo, "Contestação");
  assert.equal(sit("cancelada", { status: "recebido" }), null, "sem o desfecho do servidor, pedido encerrado segue como antes");
});

test("curso 08B | revisao definitiva nunca aparece como 'Processando matricula' e nenhum estado manda pagar de novo", () => {
  for (const [status, pix] of [["aguardando_pagamento", { status: "recebido", enrollment_outcome: "revisao" }], ["aguardando_pagamento", { status: "estornado" }], ["aguardando_pagamento", { status: "em_contestacao" }], ["aguardando_pagamento", { status: "divergente" }], ["cancelada", { status: "recebido", enrollment_outcome: "pagamento_tardio" }]]) {
    const s = situacaoDoPedidoDeCurso(PEDIDO_CURSO(status, pix));
    assert.doesNotMatch(s.rotulo, /Processando|Aguardando/); assert.equal(s.acompanhar, false);
    assert.match(s.nota, /não pague de novo/i);
  }
});

test("curso 08B | tela: rotulo certo por situacao (data-situacao) e sem formulario de pagar de novo", () => {
  const html = pedidosDeInscricao([
    { id: "p", status: "aguardando_pagamento", course_title: "P", price_cents: 100, pix: { status: "recebido", enrollment_outcome: "matricula_pendente" } },
    { id: "t", status: "cancelada", course_title: "T", price_cents: 100, pix: { status: "recebido", enrollment_outcome: "pagamento_tardio" } },
    { id: "e", status: "aguardando_pagamento", course_title: "E", price_cents: 100, pix: { status: "estornado" } },
    { id: "c", status: "aguardando_pagamento", course_title: "K", price_cents: 100, pix: { status: "em_contestacao" } },
    { id: "r", status: "aguardando_pagamento", course_title: "R", price_cents: 100, pix: { status: "recebido", enrollment_outcome: "revisao" } },
  ]);
  const cartao = (id) => html.split(`data-inscricao-curso="${id}"`)[1].split("</li>")[0];
  for (const [id, situacao, rotulo] of [["p", "matricula_pendente", "Matrícula pendente"], ["t", "pagamento_tardio", "Pagamento tardio"], ["e", "estorno", "Estorno"], ["c", "contestacao", "Contestação"], ["r", "pagamento_em_revisao", "Pagamento em revisão"]]) {
    assert.match(cartao(id), new RegExp(`data-situacao="${situacao}"`), id); assert.match(cartao(id), new RegExp(rotulo), id);
    assert.doesNotMatch(cartao(id), /data-form="pagar-pix-curso"/, `${id}: nunca oferece pagar de novo`);
  }
});

test("atualizacao 08B | so rele o servidor enquanto ha algo a esperar; estados definitivos nunca pedem nova leitura", () => {
  const esperando = [
    { estadosLiberacao: [{ request_id: "a", state: "aguardando_pagamento" }] },
    { estadosLiberacao: [{ request_id: "a", state: "processando_confirmacao" }] },
    { estadosLiberacao: [{ request_id: "a", state: "pagamento_recebido" }] },
    { inscricoesCursos: [PEDIDO_CURSO("aguardando_pagamento", { status: "aguardando_pagamento" })] },
    { inscricoesCursos: [PEDIDO_CURSO("aguardando_pagamento", { status: "recebido", enrollment_outcome: "matricula_pendente" })] },
    { inscricoesCursos: [PEDIDO_CURSO("aguardando_pagamento", { status: "recebido" })] },
  ];
  for (const d of esperando) assert.equal(aguardaAtualizacaoDoServidor(d), true, JSON.stringify(d));
  const definitivos = [
    null, undefined, {}, { estadosLiberacao: [] },
    { estadosLiberacao: [{ state: "confirmado" }, { state: "atendimento_confirmado" }, { state: "pagamento_em_revisao" }, { state: "cobranca_expirada" }] },
    { inscricoesCursos: [PEDIDO_CURSO("matriculada", { status: "recebido", enrollment_outcome: "matriculada" })] },
    { inscricoesCursos: [PEDIDO_CURSO("aguardando_pagamento", { status: "recebido", enrollment_outcome: "revisao" }), PEDIDO_CURSO("aguardando_pagamento", { status: "estornado" }), PEDIDO_CURSO("aguardando_pagamento", { status: "em_contestacao" })] },
    { inscricoesCursos: [PEDIDO_CURSO("cancelada", { status: "recebido", enrollment_outcome: "pagamento_tardio" })] },
  ];
  for (const d of definitivos) assert.equal(aguardaAtualizacaoDoServidor(d), false, JSON.stringify(d));
});

test("atualizacao 08B | revalida sem recarregar: so le, respeita quem digita, aba escondida, leitura falha e teto", () => {
  const app = ler("outputs/js/conta/spa/app.js");
  assert.match(app, /INTERVALO_DE_REVISAO_MS = 20_000/); assert.match(app, /MAXIMO_DE_REVISOES = 45/);
  assert.match(app, /addEventListener\("visibilitychange", aoVoltarParaAba\)/); assert.match(app, /removeEventListener\("visibilitychange", aoVoltarParaAba\)/);
  const corpo = app.slice(app.indexOf("async function revalidarEstado()"), app.indexOf("function agendarRevisao()"));
  assert.match(corpo, /aguardaAtualizacaoDoServidor\(dados\)/, "so quando ha algo a esperar");
  assert.match(corpo, /input, textarea, select/, "nao interrompe quem esta digitando");
  assert.match(corpo, /novo\.falhas\.length > 0/, "leitura incompleta nao troca o que a pessoa ve");
  assert.doesNotMatch(corpo, /\.rpc\(|confirm|retry|auto_confirm/);
  assert.match(app.slice(app.indexOf("function agendarRevisao()"), app.indexOf("const aoVoltarParaAba")), /documento\.visibilityState !== "hidden"/);
  assert.match(app, /clearTimeout\?\.\(temporizadorDeRevisao\)/, "destroy limpa o temporizador");
});
