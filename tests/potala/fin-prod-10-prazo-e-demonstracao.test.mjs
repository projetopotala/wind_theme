import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { horaDoPrazo, prazoOficial, restanteDoPrazo, textoDaContagem } from "../../outputs/js/conta/pagamentos/prazo-pix.js";
import { painelPix, resultadoDaResposta } from "../../outputs/js/conta/pagamentos/painel-pix.js";
import { ambienteDeDemonstracao } from "../../outputs/js/conta/pagamentos/pix-demonstracao.js";
import atendimentos from "../../outputs/js/conta/spa/vistas/atendimentos.js";
import cursos from "../../outputs/js/conta/spa/vistas/cursos.js";

/* FIN-PROD-10 | Prazo oficial da reserva (30 min do servidor) e fim do QR de demonstracao em conta real. Sem rede. */
const ID = "11111111-1111-4111-8111-111111111111";
const PEDIDO = { id: ID, servico: "Atendimento teste", horario: "quarta-feira, 26 de novembro de 2026 às 10:00" };
const COPIA = "00020126580014br.gov.bcb.pix0136TESTE";
const PAGO = { request_id: ID, status: "aguardando_pagamento", amount_cents: 15000, pix_copy_paste: COPIA, pix_expires_at: "2027-12-07T23:59:00Z", hold_expires_at: "2099-12-01T13:00:00Z" };

/* ---------------- helpers puros ---------------- */
test("prazo-pix | o prazo oficial e o da reserva; o vencimento do QR no provedor nunca vira prazo", () => {
  assert.equal(prazoOficial({ hold_expires_at: "2099-12-01T13:00:00Z" }).toISOString(), "2099-12-01T13:00:00.000Z");
  assert.equal(prazoOficial({ pix_expires_at: "2027-12-07T23:59:00Z" }), null, "so o QR expira em 12 meses: nao e prazo para pagar");
  assert.equal(prazoOficial(null, { hold_expires_at: "2099-12-01T13:00:00Z" }).toISOString(), "2099-12-01T13:00:00.000Z", "resposta da tentativa tambem vale");
  assert.equal(prazoOficial({ hold_expires_at: "2099-12-01T13:00:00Z" }, { hold_expires_at: "2000-01-01T00:00:00Z" }).getUTCFullYear(), 2099, "o registro do banco prevalece");
  for (const ruim of [undefined, null, "", "nao-e-data", 123, {}]) assert.equal(prazoOficial({ hold_expires_at: ruim }), null, String(ruim));
});

test("prazo-pix | contagem sai de (prazo oficial - agora): recarregar a pagina nao reinicia os 30 minutos", () => {
  const ate = new Date("2026-12-08T15:30:00Z");
  assert.equal(restanteDoPrazo(ate, new Date("2026-12-08T15:00:00Z")), 30 * 60 * 1000);
  assert.equal(restanteDoPrazo(ate, new Date("2026-12-08T15:10:00Z")), 20 * 60 * 1000);
  assert.equal(restanteDoPrazo(ate, new Date("2026-12-08T15:31:00Z")) < 0, true);
  assert.equal(restanteDoPrazo("lixo", new Date()), 0);
  assert.equal(restanteDoPrazo(ate, "lixo"), 0);
});

test("prazo-pix | texto da contagem", () => {
  assert.equal(textoDaContagem(29 * 60 * 1000 + 5000), "29 min 05 s");
  assert.equal(textoDaContagem(45 * 1000), "45 s");
  assert.equal(textoDaContagem(2 * 3600 * 1000 + 5 * 60 * 1000), "2 h 05 min");
  for (const fim of [0, -1, NaN, Infinity, undefined]) assert.equal(textoDaContagem(fim), "Prazo encerrado", String(fim));
});

test("prazo-pix | hora do prazo no fuso de Sao Paulo", () => {
  assert.equal(horaDoPrazo(new Date("2026-12-08T15:30:00Z")), "12:30");
  assert.equal(horaDoPrazo("lixo"), "");
});

/* ---------------- painel ---------------- */
test("painel | mostra ate que horas pagar e a contagem a partir do prazo da reserva, e explica o que acontece depois", () => {
  const h = painelPix({ pedido: PEDIDO, pagamento: PAGO });
  assert.match(h, /data-prazo-pix/);
  assert.match(h, /<time data-prazo-ate="2099-12-01T13:00:00\.000Z">/);
  assert.match(h, /Pague até 10:00/);
  assert.match(h, /a reserva termina e o horário pode voltar a ficar disponível/);
});

test("painel | a data de validade do QR no provedor nao aparece como prazo para pagar", () => {
  const h = painelPix({ pedido: PEDIDO, pagamento: PAGO });
  assert.equal(h.includes("2027"), false);
  assert.equal(/Pague até[^<]*2027/.test(h), false);
});

test("painel | com prazo da reserva encerrado nao mostra QR nem codigo; so a contagem de resposta da tentativa tambem vale", () => {
  const passado = painelPix({ pedido: PEDIDO, pagamento: { ...PAGO, hold_expires_at: "2020-01-01T00:00:00Z" } });
  for (const ausente of ["mp-pix-qr", "data-pix-codigo", "copiar-pix", "pagar-pix", "data-prazo-ate"]) assert.equal(passado.includes(ausente), false, ausente);
  assert.match(passado, /data-pix-prazo-encerrado/);
  const daResposta = painelPix({ pedido: PEDIDO, resultado: { pix: { copia_e_cola: COPIA, imagem_base64: "aW1hZ2Vt" }, hold_expires_at: "2020-01-01T00:00:00Z" } });
  assert.match(daResposta, /data-pix-prazo-encerrado/);
});

test("painel | resposta 200 do servidor leva o prazo da reserva adiante; sem prazo, o resultado fica como antes", () => {
  const pix = { copia_e_cola: COPIA, imagem_base64: "aW1hZ2Vt" };
  assert.deepEqual(resultadoDaResposta(200, { pix_ready: true, status: "aguardando_pagamento", pix }), { pix, estado: "aguardando_pagamento" });
  assert.deepEqual(resultadoDaResposta(200, { pix_ready: true, status: "aguardando_pagamento", pix, hold_expires_at: "2099-12-01T13:00:00Z" }), { pix, estado: "aguardando_pagamento", hold_expires_at: "2099-12-01T13:00:00Z" });
  assert.equal("hold_expires_at" in resultadoDaResposta(200, { pix_ready: true, pix, hold_expires_at: 123 }), false, "so texto");
});

test("painel | enquanto o servidor responde, o botao mostra 'Gerando Pix…'", () => {
  const h = painelPix({ pedido: PEDIDO, resultado: { carregando: true } });
  assert.match(h, /Gerando Pix…/);
  assert.match(h, /disabled aria-busy="true"/);
});

/* ---------------- ambiente de demonstracao ---------------- */
test("ambienteDeDemonstracao | so quando o estado diz explicitamente", () => {
  assert.equal(ambienteDeDemonstracao({ demonstracao: true }), true);
  assert.equal(ambienteDeDemonstracao({ dadosEmReserva: true }), true);
  for (const estado of [null, undefined, {}, { demonstracao: false }, { demonstracao: "true" }, "demonstracao"]) assert.equal(ambienteDeDemonstracao(estado), false, JSON.stringify(estado));
});

const OPCOES = [{ id: "med-a", service: "Meditação", modality: "online" }];
const SELECAO = [{ offering_id: "med-a", professionals: [{ id: "p1", name: "Ana" }], price_cents: 15000, currency: "BRL" }];
const PEDIDO_PENDENTE = { id: ID, servico: "Meditação", modalidade: "online", status: "recebida", dataPreferida: "2099-01-10", periodoPreferido: "manha", horarioId: null, inicio: null, reservaId: null };
const telaAtendimentos = (estado) => atendimentos.renderizar({ estado, atendimentoDisponivel: true, opcoesAtendimento: OPCOES, horariosAtendimento: [], selecaoAtendimento: SELECAO, agora: new Date("2026-12-02T12:00:00Z"), atendimentos: [PEDIDO_PENDENTE] });

test("atendimentos | conta real nunca ve QR de demonstracao; ambiente de demonstracao continua vendo", () => {
  for (const real of [null, undefined, {}, { demonstracao: false }]) {
    const h = telaAtendimentos(real);
    assert.equal(h.includes("data-pix-demo-compacto"), false, JSON.stringify(real));
    assert.equal(/DEMONSTRA[ÇC][ÃA]O/i.test(h), false, "nenhuma ilustracao marcada como demonstracao");
    assert.match(h, /Meditação/, "o pedido continua aparecendo");
  }
  assert.match(telaAtendimentos({ demonstracao: true }), /data-pix-demo-compacto/);
  assert.match(telaAtendimentos({ dadosEmReserva: true }), /data-pix-demo-compacto/);
});

const CURSOS_PUBLICOS = [{ id: "c1", title: "Curso de Meditação", mode: "online", teacher_name: "Ana", price_cents: 12000 }];
const telaCursos = (estado) => cursos.renderizar({ estado, inscricoes: [], progressos: [], agora: new Date("2026-12-02T12:00:00Z"), inscricoesCursos: [], cursosPublicos: CURSOS_PUBLICOS });

test("cursos | conta real nao ve catalogo nem painel de Pix de demonstracao; ambiente de demonstracao ve", () => {
  for (const real of [null, undefined, {}, { demonstracao: false }]) {
    const h = telaCursos(real);
    assert.equal(h.includes("data-curso-demo"), false, JSON.stringify(real));
    assert.equal(h.includes("data-pix-demo"), false);
    assert.equal(h.includes("Visualizar pagamento Pix"), false);
  }
  const demo = telaCursos({ demonstracao: true });
  assert.match(demo, /data-curso-demo="c1"/);
  assert.match(demo, /data-pix-demo="curso"/);
});

/* ---------------- app.js: contagem so de exibicao ---------------- */
test("app | a contagem regressiva so exibe: nao chama o servidor, nao reinicia prazo e redesenha ao terminar", () => {
  const app = readFileSync(new URL("../../outputs/js/conta/spa/app.js", import.meta.url), "utf8");
  assert.ok(app.includes("agendarContagem()"), "a contagem e agendada ao desenhar");
  const inicio = app.indexOf("function agendarContagem");
  assert.ok(inicio > 0);
  const corpo = app.slice(inicio, inicio + 1500);
  assert.ok(corpo.includes("data-prazo-ate"), "le o instante oficial do proprio elemento");
  assert.equal(/criarPagamentoPix|functions\.invoke|fetch\(/.test(corpo), false, "contagem nao toca a rede");
  assert.ok(corpo.includes('desenhar("atualizacao")'), "ao terminar, redesenha para o estado oficial");
});
