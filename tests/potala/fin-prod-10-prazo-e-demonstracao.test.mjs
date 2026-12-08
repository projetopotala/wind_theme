import { test, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agoraOficial, ajustarRelogio, relogioConfiavel, reiniciarRelogio, horaDoPrazo, prazoOficial, prazoPlausivel, restanteDoPrazo, textoDaContagem } from "../../outputs/js/conta/pagamentos/prazo-pix.js";
import { AVISO_PRAZO_INDISPONIVEL, painelPix, resultadoDaResposta } from "../../outputs/js/conta/pagamentos/painel-pix.js";
import { ambienteDeDemonstracao } from "../../outputs/js/conta/pagamentos/pix-demonstracao.js";
import atendimentos from "../../outputs/js/conta/spa/vistas/atendimentos.js";
import cursos from "../../outputs/js/conta/spa/vistas/cursos.js";

/* FIN-PROD-10 | Prazo oficial da reserva (30 min do servidor) e fim do QR de demonstracao em conta real. Sem rede. */
const ID = "11111111-1111-4111-8111-111111111111";
const PEDIDO = { id: ID, servico: "Atendimento teste", horario: "quarta-feira, 26 de novembro de 2026 às 10:00" };
const COPIA = "00020126580014br.gov.bcb.pix0136TESTE";
const EM_20_MIN = new Date(Date.now() + 20 * 60 * 1000).toISOString();
const PAGO = { request_id: ID, status: "aguardando_pagamento", amount_cents: 15000, pix_copy_paste: COPIA, pix_expires_at: "2027-12-07T23:59:00Z", hold_expires_at: EM_20_MIN };
const PIX = { copia_e_cola: COPIA, imagem_base64: "aW1hZ2Vt" };

/* Referencia do relogio do servidor: sem ela nenhum prazo e afirmado (FIN-PROD-10C). Cada teste parte de "servidor = agora". */
beforeEach(() => { ajustarRelogio(Date.now()); });
afterEach(() => { reiniciarRelogio(); });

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

test("relogio | a referencia e a hora do servidor + relogio monotono: o relogio de parede do aparelho nao entra na conta", () => {
  const prazo = new Date(Date.now() + 20 * 60 * 1000);
  /* servidor 10 min a frente do aparelho */
  ajustarRelogio(Date.now() + 10 * 60 * 1000);
  assert.ok(Math.abs(restanteDoPrazo(prazo, agoraOficial()) - 10 * 60 * 1000) < 2000);
  /* servidor 10 min atras */
  ajustarRelogio(Date.now() - 10 * 60 * 1000);
  assert.ok(Math.abs(restanteDoPrazo(prazo, agoraOficial()) - 30 * 60 * 1000) < 2000);
  /* o aparelho muda de hora no meio da sessao (+3 h): a contagem oficial nao se mexe */
  ajustarRelogio(Date.now());
  const antes = restanteDoPrazo(prazo, agoraOficial());
  const real = Date.now;
  Date.now = () => real() + 3 * 3600 * 1000;
  try { assert.ok(Math.abs(restanteDoPrazo(prazo, agoraOficial()) - antes) < 2000, "mudanca do relogio local nao altera o prazo oficial"); }
  finally { Date.now = real; }
});

test("relogio | latencia: a leitura vale no ponto medio da requisicao (nao no fim)", () => {
  const t0 = performance.now();
  /* a resposta chegou 2 s depois do pedido; o servidor carimbou a hora no meio (t0 + 1 s) */
  ajustarRelogio(1_800_000_000_000, t0 + 1000);
  const dif = agoraOficial().valueOf() - (1_800_000_000_000 + (performance.now() - (t0 + 1000)));
  assert.ok(Math.abs(dif) < 5);
});

test("relogio | sem referencia, referencia invalida ou velha demais: nao e confiavel", () => {
  reiniciarRelogio();
  assert.equal(relogioConfiavel(), false, "nunca lido");
  for (const ruim of [NaN, 0, -5, "x", null, undefined]) assert.equal(ajustarRelogio(ruim), false, String(ruim));
  assert.equal(relogioConfiavel(), false, "valores invalidos nao criam referencia");
  assert.equal(ajustarRelogio(Date.now()), true);
  assert.equal(relogioConfiavel(), true);
  ajustarRelogio(Date.now(), performance.now() - 11 * 60 * 1000);
  assert.equal(relogioConfiavel(), false, "referencia com mais de 10 min (aba suspensa) nao vale");
  /* uma leitura invalida depois nao apaga a boa */
  ajustarRelogio(Date.now());
  ajustarRelogio(NaN);
  assert.equal(relogioConfiavel(), true);
});
test("prazo-pix | so um prazo comercial (ate 30 min + 1 de tolerancia) e plausivel; 24 h nao e prazo de 30 min", () => {
  const agora = new Date();
  assert.equal(prazoPlausivel(new Date(agora.valueOf() + 25 * 60 * 1000), agora), true);
  assert.equal(prazoPlausivel(new Date(agora.valueOf() + 31 * 60 * 1000), agora), true);
  assert.equal(prazoPlausivel(new Date(agora.valueOf() + 32 * 60 * 1000), agora), false);
  assert.equal(prazoPlausivel(new Date(agora.valueOf() + 24 * 3600 * 1000), agora), false, "24 h nunca e prazo de pagamento");
  assert.equal(prazoPlausivel(new Date(agora.valueOf() - 60 * 1000), agora), true, "ja passou: plausivel, so encerrado");
  assert.equal(prazoPlausivel(new Date("2099-01-01T00:00:00Z"), agora), false);
  assert.equal(prazoPlausivel(null, agora), false);
});
/* ---------------- painel ---------------- */
test("painel | mostra ate que horas pagar e a contagem a partir do prazo da reserva, e explica o que acontece depois", () => {
  const h = painelPix({ pedido: PEDIDO, pagamento: PAGO });
  assert.match(h, /data-prazo-pix/);
  assert.ok(h.includes(`<time data-prazo-ate="${EM_20_MIN}">`));
  assert.ok(h.includes(`Pague até ${horaDoPrazo(EM_20_MIN)}`));
  assert.match(h, /a reserva termina e o horário pode voltar a ficar disponível/);
  assert.match(h, /data-pix-codigo/);
});

test("painel | a data de validade do QR no provedor nao aparece como prazo para pagar", () => {
  const h = painelPix({ pedido: PEDIDO, pagamento: PAGO });
  assert.equal(h.includes("2027"), false);
});

test("painel | com prazo da reserva encerrado nao mostra QR nem codigo; o da resposta da tentativa tambem vale", () => {
  const passado = painelPix({ pedido: PEDIDO, pagamento: { ...PAGO, hold_expires_at: "2020-01-01T00:00:00Z" } });
  for (const ausente of ["mp-pix-qr", "data-pix-codigo", "copiar-pix", "pagar-pix", "data-prazo-ate"]) assert.equal(passado.includes(ausente), false, ausente);
  assert.match(passado, /data-pix-prazo-encerrado/);
  const daResposta = painelPix({ pedido: PEDIDO, resultado: { pix: PIX, hold_expires_at: "2020-01-01T00:00:00Z" } });
  assert.match(daResposta, /data-pix-prazo-encerrado/);
});

test("painel | prazo ausente, ilegivel ou impossivel: nao orienta a pagar, nao mostra QR e nao diz que o prazo terminou", () => {
  const casos = [{ ...PAGO, hold_expires_at: null }, { ...PAGO, hold_expires_at: "nao-e-data" }, { ...PAGO, hold_expires_at: "2099-12-01T13:00:00Z" }];
  for (const pagamento of casos) {
    const h = painelPix({ pedido: PEDIDO, pagamento });
    for (const ausente of ["mp-pix-qr", "data-pix-codigo", "copiar-pix", "data-prazo-ate", "data-pix-prazo-encerrado", "pagar-pix"]) assert.equal(h.includes(ausente), false, `${pagamento.hold_expires_at}: ${ausente}`);
    assert.equal(/Pague pelo QR Code|Pague até|antes do prazo/.test(h), false, "nao orienta a pagar");
    assert.match(h, /data-pix-prazo-indisponivel/);
    assert.ok(h.includes(AVISO_PRAZO_INDISPONIVEL));
    assert.match(h, /data-status="aguardando_pagamento"/, "o status continua sendo o do servidor");
  }
});

test("painel | QR antigo guardado na tela nunca aparece em recebido, estornado, em revisao, vencido ou cancelado", () => {
  for (const status of ["recebido", "em_processamento", "confirmado", "estornado", "em_contestacao", "divergente", "vencido", "cancelado"]) {
    const h = painelPix({ pedido: PEDIDO, pagamento: { ...PAGO, status }, resultado: { pix: PIX, hold_expires_at: EM_20_MIN } });
    for (const ausente of ["mp-pix-qr", "data-pix-codigo", "copiar-pix", "data-prazo-ate", "<img", "<textarea"]) assert.equal(h.includes(ausente), false, `${status}: ${ausente}`);
  }
});

test("painel | relogio do aparelho errado: a hora do servidor decide se o prazo terminou, nao o relogio local", () => {
  const prazo = new Date(Date.now() + 20 * 60 * 1000).toISOString();
  const pagamento = { ...PAGO, hold_expires_at: prazo };
  /* aparelho ATRASADO 30 min: pelo relogio local o prazo parece longe; para o servidor ja terminou */
  ajustarRelogio(Date.now() + 30 * 60 * 1000);
  assert.match(painelPix({ pedido: PEDIDO, pagamento }), /data-pix-prazo-encerrado/);
  /* aparelho ADIANTADO 10 min: o servidor esta 10 min atras, sobra tempo e o codigo continua valido */
  ajustarRelogio(Date.now() - 10 * 60 * 1000);
  const h = painelPix({ pedido: PEDIDO, pagamento });
  assert.match(h, /data-pix-codigo/); assert.equal(h.includes("data-pix-prazo-encerrado"), false);
  assert.match(h, /restam <strong><time data-prazo-ate="[^"]+">(29|30) min/);
});

test("painel | resposta 200 do servidor leva o prazo da reserva adiante; sem prazo, o resultado fica como antes", () => {
  assert.deepEqual(resultadoDaResposta(200, { pix_ready: true, status: "aguardando_pagamento", pix: PIX }), { pix: PIX, estado: "aguardando_pagamento" });
  assert.deepEqual(resultadoDaResposta(200, { pix_ready: true, status: "aguardando_pagamento", pix: PIX, hold_expires_at: EM_20_MIN }), { pix: PIX, estado: "aguardando_pagamento", hold_expires_at: EM_20_MIN });
  assert.equal("hold_expires_at" in resultadoDaResposta(200, { pix_ready: true, pix: PIX, hold_expires_at: 123 }), false, "so texto");
});

test("painel | enquanto o servidor responde, o botao mostra 'Gerando Pix…'", () => {
  const h = painelPix({ pedido: PEDIDO, resultado: { carregando: true } });
  assert.match(h, /Gerando Pix…/);
  assert.match(h, /disabled aria-busy="true"/);
});

test("painel | o painel pode receber foco (para levar a pessoa direto ao pagamento)", () => {
  assert.match(painelPix({ pedido: PEDIDO }), /<section class="mp-pagamento" data-pagamento-pix data-pedido="[0-9a-f-]{36}" tabindex="-1"/);
});

/* ---------------- ambiente de demonstracao ---------------- */
test("ambienteDeDemonstracao | somente quando o estado diz explicitamente; contingencia de dados nao e demonstracao", () => {
  assert.equal(ambienteDeDemonstracao({ demonstracao: true }), true);
  for (const estado of [null, undefined, {}, { demonstracao: false }, { demonstracao: "true" }, { dadosEmReserva: true }, { demonstracao: false, dadosEmReserva: true }, "demonstracao"]) assert.equal(ambienteDeDemonstracao(estado), false, JSON.stringify(estado));
});

const OPCOES = [{ id: "med-a", service: "Meditação", modality: "online" }];
const SELECAO = [{ offering_id: "med-a", professionals: [{ id: "p1", name: "Ana" }], price_cents: 15000, currency: "BRL" }];
const PEDIDO_PENDENTE = { id: ID, servico: "Meditação", modalidade: "online", status: "recebida", dataPreferida: "2099-01-10", periodoPreferido: "manha", horarioId: null, inicio: null, reservaId: null };
const telaAtendimentos = (estado, extra = {}) => atendimentos.renderizar({ estado, atendimentoDisponivel: true, opcoesAtendimento: OPCOES, horariosAtendimento: [], selecaoAtendimento: SELECAO, agora: new Date("2026-12-02T12:00:00Z"), atendimentos: [PEDIDO_PENDENTE], ...extra });

test("atendimentos | conta real nunca ve QR de demonstracao, nem com falha de conexao; ambiente de demonstracao continua vendo", () => {
  for (const real of [null, undefined, {}, { demonstracao: false }, { dadosEmReserva: true }]) {
    const h = telaAtendimentos(real);
    assert.equal(h.includes("data-pix-demo-compacto"), false, JSON.stringify(real));
    assert.equal(/DEMONSTRA[ÇC][ÃA]O/i.test(h), false, "nenhuma ilustracao marcada como demonstracao");
    assert.match(h, /Meditação/, "o pedido continua aparecendo");
  }
  assert.match(telaAtendimentos({ demonstracao: true }), /data-pix-demo-compacto/);
});

test("atendimentos | caminho comercial normal: o servidor libera o pedido (opcao normal) sem autorizacao individual do piloto", () => {
  const opcoes = { [ID]: { request_id: ID, mode: "normal", charge_allowed: true, amount_cents: 15000, currency: "BRL" } };
  for (const ativo of [false, true]) {
    const h = telaAtendimentos(null, { pagamentosPix: { ativo, pedidosAutorizados: [ID], opcoes, porPedido: {}, resultados: {} } });
    assert.match(h, /data-pagamento-pix/, `ativo=${ativo}`);
    assert.match(h, /data-form="pagar-pix"/);
  }
  /* sem liberacao do servidor e sem a chave global: nada de painel */
  assert.equal(telaAtendimentos(null, { pagamentosPix: { ativo: false, pedidosAutorizados: [], opcoes: {}, porPedido: {}, resultados: {} } }).includes("data-pagamento-pix"), false);
});

const CURSOS_PUBLICOS = [{ id: "c1", title: "Curso de Meditação", mode: "online", teacher_name: "Ana", price_cents: 12000 }];
const telaCursos = (estado) => cursos.renderizar({ estado, inscricoes: [], progressos: [], agora: new Date("2026-12-02T12:00:00Z"), inscricoesCursos: [], cursosPublicos: CURSOS_PUBLICOS });

test("cursos | conta real nao ve catalogo nem painel de Pix de demonstracao; ambiente de demonstracao ve", () => {
  for (const real of [null, undefined, {}, { demonstracao: false }, { dadosEmReserva: true }]) {
    const h = telaCursos(real);
    assert.equal(h.includes("data-curso-demo"), false, JSON.stringify(real));
    assert.equal(h.includes("data-pix-demo"), false);
    assert.equal(h.includes("Visualizar pagamento Pix"), false);
  }
  const demo = telaCursos({ demonstracao: true });
  assert.match(demo, /data-curso-demo="c1"/);
  assert.match(demo, /data-pix-demo="curso"/);
});

/* ---------------- app.js: so exibe, conduz e le; o servidor decide ---------------- */
const app = readFileSync(new URL("../../outputs/js/conta/spa/app.js", import.meta.url), "utf8");
const trecho = (de, ate) => app.slice(app.indexOf(de), app.indexOf(ate, app.indexOf(de)));

test("app | a contagem so exibe: nao chama o servidor para cobrar/cancelar e, ao zerar, le o estado real", () => {
  const contagem = trecho("function agendarContagem", "HOM-PROD-08B | Atualizacao");
  assert.ok(contagem.includes("data-prazo-ate"), "le o instante oficial do proprio elemento");
  assert.equal(/criarPagamentoPix|cancelarAtendimento|functions\.invoke|fetch\(|sessao\./.test(contagem), false, "nada financeiro pelo navegador");
  assert.ok(contagem.includes("revalidarEstado(true)"), "ao zerar, releitura do servidor");
  assert.ok(contagem.includes("agoraOficial()"), "usa a hora corrigida pelo servidor");
  assert.ok(contagem.includes("ocupado"), "quem digita nao perde o formulario");
});

test("app | a releitura nao interrompe quem esta digitando e informa o resultado", () => {
  const rev = trecho("async function revalidarEstado", "function agendarRevisao");
  assert.ok(rev.includes('return "ocupado"'));
  assert.ok(rev.includes('return "falhou"') && rev.includes('return "feito"'));
});

test("app | 'Gerando Pix…' e acionado pela requisicao real e o botao fica desabilitado", () => {
  assert.ok(app.includes('}, null, "Gerando Pix…");'), "o envio do formulario passa o rotulo ocupado");
  const agir = trecho("async function agir", "const removerDe");
  assert.ok(agir.includes("botao.disabled = true") && agir.includes("botao.textContent = rotuloOcupado"));
  assert.ok(agir.includes("botao.textContent = rotuloAntes"), "falha restaura o rotulo");
});

test("app | apos confirmar a solicitacao leva ao pagamento do pedido RECEM-CRIADO, sem criar cobranca", () => {
  assert.ok(app.includes("const recibo = await sessao.solicitarHorarioAtendimento"), "usa o id devolvido pelo servidor");
  assert.ok(app.includes("return recibo?.id ?? null;"));
  assert.equal(app.includes("conduzirAoPagamento = true"), false, "nao ha mais flag sem pedido");
  const conduz = trecho("function conduzirAoPainelDePagamento", "function trocar");
  assert.ok(conduz.includes("painelDoPedido(palco, pedidoId)") && conduz.includes("focus"));
  assert.equal(/paineis\[0\]|find\(|\?\? paineis/.test(conduz), false, "sem painel de outro pedido como alternativa");
  assert.equal(/criarPagamentoPix|functions\.invoke/.test(conduz), false);
  assert.equal([...app.matchAll(/criarPagamentoPix\(/g)].length, 1, "a unica cobranca continua sendo o envio do formulario");
});
test("app | ligar PAGAMENTOS_PIX_ATIVO nao descarta as opcoes financeiras nem as autorizacoes do servidor", () => {
  const bloco = trecho("pagamentosPix: (PAGAMENTOS_PIX_ATIVO", "let corpo;");
  assert.ok(bloco.includes("ativo: PAGAMENTOS_PIX_ATIVO") && bloco.includes("opcoes: opcoesPix") && bloco.includes("pedidosAutorizados"));
  assert.ok(app.includes('item.mode === "normal" && item.charge_allowed === true'), "pedido normal liberado pelo servidor");
});
