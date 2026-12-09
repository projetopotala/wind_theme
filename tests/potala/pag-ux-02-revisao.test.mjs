import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vista from "../../outputs/js/conta/spa/vistas/atendimentos.js";
import {
  JANELA_CONFIRMACAO_MS, PROXIMOS_PASSOS_COM_HORARIO, PROXIMOS_PASSOS_SEM_HORARIO, ROTULO_CONFIRMAR, ROTULO_REVISAR, SEM_HORARIO_DEFINIDO,
  SEM_PROFISSIONAL_DEFINIDO, VALOR_NAO_DEFINIDO, confirmacaoMuitoRapida, diaLegivel, emRevisao, entrarNaRevisao, htmlDasLinhas, linhasDaRevisaoSemHorario, sairDaRevisao,
} from "../../outputs/js/conta/spa/revisao-solicitacao.js";
import { TEXTO_PRECO_INDEFINIDO, estadoDaSelecao, montarSelecao } from "../../outputs/js/conta/spa/selecao-atendimento.js";

/* PAG-UX-02 | Revisão antes de confirmar: apresentação pura. Sem rede, sem banco, sem cobrança. */
const AGORA = new Date("2026-12-01T12:00:00Z");
const H = (id, oferta, prof, dia, hora = 13) => ({ id, offering_id: oferta, professional_profile_id: prof, starts_at: `2099-01-${dia}T${hora}:00:00Z`, ends_at: `2099-01-${dia}T${hora + 1}:00:00Z` });
/* Duas ofertas com a MESMA modalidade (online) e preços diferentes: a identificação é por offering_id. */
const OPCOES = [
  { id: "of-ana", service: "Meditação", professional: "Ana", modality: "online" },
  { id: "of-caio", service: "Meditação", professional: "Caio", modality: "online" },
  { id: "of-bruno", service: "Reiki", professional: "Bruno", modality: "presencial" },
];
const SELECAO = [
  { offering_id: "of-ana", professionals: [{ id: "p-ana", name: "Ana" }], price_cents: 15000 },
  { offering_id: "of-caio", professionals: [{ id: "p-caio", name: "Caio" }], price_cents: 10000 },
  { offering_id: "of-bruno", professionals: [{ id: "p-bruno", name: "Bruno" }], price_cents: null },
];
const HORARIOS = [H("h-ana", "of-ana", "p-ana", "10"), H("h-caio", "of-caio", "p-caio", "11"), H("h-bruno", "of-bruno", "p-bruno", "12")];
const render = (extra = {}) => vista.renderizar({ atendimentoDisponivel: true, opcoesAtendimento: OPCOES, horariosAtendimento: HORARIOS, selecaoAtendimento: SELECAO, agora: AGORA, ...extra });
const ofertas = montarSelecao({ opcoes: OPCOES, horarios: HORARIOS, selecao: SELECAO }).ofertas;

/* ---- DOM mínimo, só para exercitar entrar/sair da revisão sem navegador ---- */
class El {
  constructor(attrs = {}, hidden = false) { this.attrs = attrs; this.hidden = hidden; this.dataset = {}; this.textContent = ""; this.innerHTML = ""; this.filhos = []; this.focado = false; }
  focus() { this.focado = true; }
  casa(seletor) {
    return seletor.split(",").map((s) => s.trim()).some((s) => {
      const m = s.match(/^\[([\w-]+)(?:='([^']*)')?\]$/);
      return m ? (m[2] === undefined ? m[1] in this.attrs : this.attrs[m[1]] === m[2]) : this.attrs.tag === s;
    });
  }
  querySelectorAll(seletor) { return this.filhos.filter((f) => f.casa(seletor)); }
  querySelector(seletor) { return this.querySelectorAll(seletor)[0] || null; }
}
function formularioFalso() {
  const form = new El();
  const passoVisivel = new El({ "data-oculta-na-revisao": "" });
  const passoJaEscondido = new El({ "data-oculta-na-revisao": "" }, true);
  const titulo = new El({ "data-revisao": "", "data-revisao-titulo": "" }, true);
  const linhas = new El({ "data-revisao-linhas": "" });
  const passos = new El({ "data-revisao": "" }, true);
  const voltar = new El({ "data-revisao-voltar": "" }, true);
  const enviar = new El({ type: "submit" }); enviar.textContent = ROTULO_REVISAR;
  const campo = new El({ tag: "select" });
  form.filhos = [passoVisivel, passoJaEscondido, titulo, linhas, passos, voltar, enviar, campo];
  return { form, passoVisivel, passoJaEscondido, titulo, linhas, passos, voltar, enviar, campo };
}

test("revisão (com horário): botão passa a 'Revisar solicitação'; 'Solicitar atendimento' não grava mais direto", () => {
  const html = render();
  const form = html.match(/<form[^>]*data-form="atendimento"[\s\S]*?<\/form>/)[0];
  assert.match(form, new RegExp(`type="submit">${ROTULO_REVISAR}<`));
  assert.doesNotMatch(form, /Solicitar atendimento/);
  assert.match(form, /data-revisao-voltar hidden>Voltar</);
  assert.ok(form.includes(PROXIMOS_PASSOS_COM_HORARIO));
  assert.match(form, /data-revisao-titulo[^>]*hidden>Revise antes de confirmar</);
  assert.doesNotMatch(form, /congelad|garantid|fixo|gratuit/i);
});

test("revisão: resumo traz serviço, profissional, modalidade, quando, duração e valor reais", () => {
  const e = estadoDaSelecao(ofertas, { ofertaId: "of-ana", profissionalId: "p-ana", horarioId: "h-ana" });
  assert.equal(e.resumo.servico, "Meditação");
  assert.equal(e.resumo.profissional, "Ana");
  assert.equal(e.resumo.modalidade, "Online");
  assert.match(e.resumo.preco, /150,00/);
  assert.equal(e.resumo.duracao, "1 h");
  assert.ok(e.resumo.quando);
});

test("duas ofertas na mesma modalidade: profissional e preço seguem o offering_id escolhido", () => {
  const ana = estadoDaSelecao(ofertas, { ofertaId: "of-ana", profissionalId: "p-ana", horarioId: "h-ana" }).resumo;
  const caio = estadoDaSelecao(ofertas, { ofertaId: "of-caio", profissionalId: "p-caio", horarioId: "h-caio" }).resumo;
  assert.match(ana.preco, /150,00/); assert.equal(ana.profissional, "Ana");
  assert.match(caio.preco, /100,00/); assert.equal(caio.profissional, "Caio");
  /* horário de outra oferta não vale para esta */
  assert.equal(estadoDaSelecao(ofertas, { ofertaId: "of-ana", profissionalId: "p-ana", horarioId: "h-caio" }).resumo, null);
});

test("oferta sem preço: 'Valor ainda não definido', nunca gratuito; dados incompletos não geram resumo", () => {
  const r = estadoDaSelecao(ofertas, { ofertaId: "of-bruno", profissionalId: "p-bruno", horarioId: "h-bruno" }).resumo;
  assert.equal(r.preco, TEXTO_PRECO_INDEFINIDO);
  assert.ok(r.preco.startsWith(VALOR_NAO_DEFINIDO));
  assert.doesNotMatch(r.preco, /gratuit|grátis|R\$ ?0/i);
  assert.equal(r.comPreco, false);
  for (const escolha of [{}, { ofertaId: "of-ana" }, { ofertaId: "of-ana", profissionalId: "p-ana" }, { ofertaId: "inexistente" }]) assert.equal(estadoDaSelecao(ofertas, escolha).resumo, null);
});

test("descrição e área ausentes no modelo: nada é inventado no resumo nem na revisão", () => {
  const html = render();
  assert.doesNotMatch(html, /Descrição|Especialidade|Área de atua|benefício|finalidade/i);
});

test("revisão (sem horário): linhas honestas — equipe escolhe profissional e horário; valor ausente não é gratuito", () => {
  const completo = linhasDaRevisaoSemHorario({ servico: "Reiki", modalidade: "presencial", valorTexto: "R$ 100,00", dia: "2026-12-18", periodo: "Manhã" });
  const mapa = Object.fromEntries(completo.map((l) => [l.rotulo, l.valor]));
  assert.deepEqual(mapa, { Atendimento: "Reiki", Profissional: SEM_PROFISSIONAL_DEFINIDO, Modalidade: "Presencial", Preferência: "18/12/2026 · Manhã", Horário: SEM_HORARIO_DEFINIDO, Valor: "R$ 100,00" });
  for (const valorTexto of [undefined, "", "   ", null]) {
    const l = linhasDaRevisaoSemHorario({ servico: "Reiki", modalidade: "online", valorTexto, dia: "2026-12-18", periodo: "Tarde" });
    assert.equal(l.find((x) => x.rotulo === "Valor").valor, VALOR_NAO_DEFINIDO);
  }
  assert.deepEqual(linhasDaRevisaoSemHorario({}), []);
  assert.equal(linhasDaRevisaoSemHorario({ servico: "X", dia: "xx", periodo: "" }).find((x) => x.rotulo === "Preferência").valor, "Não informada");
  assert.equal(diaLegivel("2026-12-18"), "18/12/2026");
  assert.equal(diaLegivel("18/12/2026"), "");
});

test("revisão: texto de fora é escapado", () => {
  const h = htmlDasLinhas([{ rotulo: "<b>x</b>", valor: '<img src=x onerror="a">' }]);
  assert.doesNotMatch(h, /<img|<b>/);
  assert.match(h, /&lt;img/);
});

test("formulário sem horário: opções carregam data-valor oficial ou 'Valor ainda não definido'; revisão e botões presentes", () => {
  const html = render({ horariosAtendimento: [] });
  const form = html.match(/<form[^>]*data-form="atendimento-sem-horario"[\s\S]*?<\/form>/)[0];
  assert.match(form, /value="of-ana"[^>]*data-valor="R\$&nbsp;150,00"|value="of-ana"[^>]*data-valor="R\$[^"]*150,00"/);
  assert.match(form, /value="of-bruno"[^>]*data-valor="Valor ainda não definido"/);
  assert.match(form, new RegExp(`type="submit">${ROTULO_REVISAR}<`));
  assert.match(form, /data-revisao-voltar hidden>Voltar</);
  assert.ok(form.includes(PROXIMOS_PASSOS_SEM_HORARIO));
  assert.match(form, /<dl data-revisao-linhas>/);
  assert.doesNotMatch(form, /congelad|garantid|gratuit/i);
});

test("próximos passos (sem horário): não é pagamento nem horário confirmado; sem promessa de preço congelado", () => {
  const t = PROXIMOS_PASSOS_SEM_HORARIO;
  assert.match(t, /nenhuma cobrança é criada agora/i);
  assert.match(t, /não é uma consulta marcada nem um pagamento/i);
  assert.doesNotMatch(t, /congelad|garantid|pago|confirmad[ao] com sucesso/i);
});

test("FIN-PROD-12A | revisão com horário avisa ANTES que um Pix com o valor oficial será preparado e não diz que nenhuma cobrança é criada", () => {
  const t = PROXIMOS_PASSOS_COM_HORARIO;
  assert.match(t, /Pix com o valor oficial/);
  assert.match(t, /prazo mostrado na tela/);
  assert.match(t, /reserva é liberada/);
  assert.match(t, /só entra na Agenda depois da confirmação/);
  assert.doesNotMatch(t, /nenhuma cobrança/i);
  assert.doesNotMatch(t, /congelad|garantid|confirmad[ao] com sucesso/i);
});

test("entrar e voltar: esconde só o que estava visível, restaura sem perder a seleção e troca os rótulos", () => {
  const { form, passoVisivel, passoJaEscondido, titulo, linhas, passos, voltar, enviar, campo } = formularioFalso();
  assert.equal(emRevisao(form), false);
  assert.equal(sairDaRevisao(form), false, "sair sem estar em revisão não faz nada");
  assert.equal(entrarNaRevisao(form, [{ rotulo: "Valor", valor: "R$ 1,00" }]), true);
  assert.equal(emRevisao(form), true);
  assert.equal(passoVisivel.hidden, true);
  assert.equal(passoJaEscondido.hidden, true);
  assert.equal(titulo.hidden, false); assert.equal(passos.hidden, false); assert.equal(voltar.hidden, false);
  assert.match(linhas.innerHTML, /R\$ 1,00/);
  assert.equal(enviar.textContent, ROTULO_CONFIRMAR);
  assert.equal(titulo.focado, true, "foco vai para o título da revisão");
  assert.equal(entrarNaRevisao(form), false, "entrar duas vezes não duplica");
  assert.equal(sairDaRevisao(form), true);
  assert.equal(emRevisao(form), false);
  assert.equal(passoVisivel.hidden, false);
  assert.equal(passoJaEscondido.hidden, true, "o que já estava escondido pela seleção continua escondido");
  assert.equal(titulo.hidden, true); assert.equal(voltar.hidden, true);
  assert.equal(enviar.textContent, ROTULO_REVISAR);
  assert.equal(campo.focado, true, "foco volta ao primeiro campo");
  assert.equal(entrarNaRevisao(form), true, "voltar e revisar de novo funciona");
});

test("app: abrir a revisão nunca grava; cada gravação tem um único ponto, atrás da revisão e do aria-busy", () => {
  const app = readFileSync(new URL("../../outputs/js/conta/spa/app.js", import.meta.url), "utf8");
  for (const [chamada, ramo] of [["sessao.solicitarAtendimento(", "semHorario"], ["sessao.solicitarHorarioAtendimento(", "pedido"]]) {
    assert.equal(app.split(chamada).length - 1, 1, `${chamada} aparece uma única vez`);
    const posGravar = app.indexOf(chamada);
    const posRevisao = app.lastIndexOf(`if (!emRevisao(${ramo}))`, posGravar);
    assert.ok(posRevisao > 0 && posRevisao < posGravar, `${ramo}: a revisão vem antes da gravação`);
    const trecho = app.slice(posRevisao, posGravar);
    assert.match(trecho, /entrarNaRevisao\(/);
    assert.match(trecho, /return;/, "abrir a revisão encerra o tratamento sem gravar");
    assert.match(trecho, /aria-busy"\) === "true"\) return;/, "clique repetido durante o envio é ignorado");
    assert.match(trecho, /dataset\.idempotencia \|\|= /, "mesma chave de idempotência no envio");
  }
  assert.match(app, /\[data-revisao-voltar\]/);
  assert.match(app, /sairDaRevisao\(formulario, \{ focar: false \}\)/, "mudar a seleção sai da revisão");
});

test("sem efeito financeiro: o módulo não toca em rede, pagamento, preço, storage ou relógio", () => {
  const src = readFileSync(new URL("../../outputs/js/conta/spa/revisao-solicitacao.js", import.meta.url), "utf8");
  for (const proibido of ["fetch(", "localStorage", "sessionStorage", "Date.now", "new Date", "supabase", "criarPagamentoPix", "PAGAMENTOS_", "import ", "price_cents", "amount_cents"]) assert.equal(src.includes(proibido), false, proibido);
});

test("compatível com a linha do tempo da PR #139 e com o Pix demonstrativo", () => {
  const pedido = { id: "11111111-1111-4111-8111-111111111111", servico: "Meditação", modalidade: "online", status: "recebida", dataPreferida: "2099-01-10", periodoPreferido: "manha", horarioId: null, inicio: null, reservaId: null };
  const html = render({ atendimentos: [pedido] });
  assert.match(html, /class="mp-jornada"/);
  /* PAG-UX-03: o link/botão "Visualizar pagamento Pix" saiu do resumo e do catálogo; o Pix demonstrativo aparece no contexto do pedido. */
  assert.doesNotMatch(html, /data-demo-selecao/);
  assert.doesNotMatch(html, /Visualizar pagamento Pix/);
  assert.match(html, /data-form="atendimento"/);
});

/* ---- Regressões achadas na homologação com os handlers REAIS do app.js (Chrome + backend simulado) ---- */
const APP = readFileSync(new URL("../../outputs/js/conta/spa/app.js", import.meta.url), "utf8");

test("regressão: confirmar logo após abrir a revisão é ignorado (duplo clique em 'Revisar' não envia o pedido)", () => {
  const { form } = formularioFalso();
  assert.equal(confirmacaoMuitoRapida(form, 5_000), false, "fora da revisão não há o que proteger");
  assert.equal(entrarNaRevisao(form, null, 10_000), true);
  assert.equal(confirmacaoMuitoRapida(form, 10_000), true);
  assert.equal(confirmacaoMuitoRapida(form, 10_000 + JANELA_CONFIRMACAO_MS - 1), true);
  assert.equal(confirmacaoMuitoRapida(form, 10_000 + JANELA_CONFIRMACAO_MS), false, "depois da janela, confirmar funciona");
  assert.ok(JANELA_CONFIRMACAO_MS >= 500 && JANELA_CONFIRMACAO_MS <= 1000, "janela curta: não atrapalha quem leu o resumo");
  sairDaRevisao(form);
  assert.equal(confirmacaoMuitoRapida(form, 10_001), false, "voltar zera a proteção");
  for (const [ramo, abertura] of [["semHorario", /entrarNaRevisao\(semHorario, linhasDaRevisaoSemHorario\([\s\S]*?\}\), Date\.now\(\)\)/], ["pedido", /entrarNaRevisao\(pedido, null, Date\.now\(\)\)/]]) {
    const posRevisao = APP.lastIndexOf(`if (!emRevisao(${ramo}))`, APP.indexOf(ramo === "semHorario" ? "sessao.solicitarAtendimento(" : "sessao.solicitarHorarioAtendimento("));
    const posGravar = APP.indexOf(ramo === "semHorario" ? "sessao.solicitarAtendimento(" : "sessao.solicitarHorarioAtendimento(");
    const trecho = APP.slice(posRevisao, posGravar);
    assert.match(trecho, abertura, `${ramo}: a abertura da revisão carimba a hora`);
    const rapido = trecho.indexOf(`confirmacaoMuitoRapida(${ramo}, Date.now())) return;`);
    assert.ok(rapido > 0, `${ramo}: confirmação imediata é ignorada`);
    assert.ok(rapido < trecho.indexOf('aria-busy") === "true"'), `${ramo}: a proteção vem antes de qualquer envio`);
  }
});

test("regressão: o formulário sem horário também invalida a revisão e a chave de idempotência ao mudar um campo", () => {
  const ini = APP.indexOf("const aoMudarPreferencia");
  const trecho = APP.slice(ini, APP.indexOf("const aoEnviar", ini));
  const ramoB = trecho.slice(trecho.indexOf("[data-form='atendimento-sem-horario']"));
  assert.ok(trecho.includes("[data-form='atendimento-sem-horario']"), "o ramo do formulário sem horário existe");
  assert.match(ramoB, /delete \w+\.dataset\.idempotencia/, "dados novos não reutilizam a chave do pedido anterior");
  assert.match(ramoB, /sairDaRevisao\(\w+, \{ focar: false \}\)/, "resumo antigo é descartado");
});

test("regressão (visual): só o VALOR é destacado e o resumo usa colunas que nunca esmagam o texto", () => {
  const css = readFileSync(new URL("../../outputs/css/conta.css", import.meta.url), "utf8");
  const bloco = css.slice(css.indexOf("PAG-UX-02 | Revisão antes de confirmar"));
  assert.ok(bloco.length > 100, "bloco PAG-UX-02 do CSS existe");
  /* cada <dd> é o único do seu <div>: dd:last-of-type casaria com todas as linhas e nada ficaria em destaque */
  assert.doesNotMatch(bloco, /dd:last-of-type/);
  assert.match(bloco, /\.mp-resumo-selecao dl > div:last-child dd \{[^}]*font-weight: 700/);
  assert.match(bloco, /\.mp-resumo-selecao dl \{ grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 200px\), 1fr\)\)/);
  assert.match(bloco, /\.mp-resumo-selecao \.mp-botao \{[^}]*max-width: 100%[^}]*white-space: normal/);
});

test("regressão: o serviço do resumo (sem horário) vem de data-servico — sem modalidade nem preço do rótulo", () => {
  const form = render({ horariosAtendimento: [] }).match(/<form[^>]*data-form="atendimento-sem-horario"[\s\S]*?<\/form>/)[0];
  assert.match(form, /value="of-ana"[^>]*data-servico="Meditação"/);
  assert.match(form, /value="of-bruno"[^>]*data-servico="Reiki"/);
  assert.match(APP, /opcao\.dataset\.servico/);
  assert.doesNotMatch(APP, /String\(opcao\.textContent \|\| ""\)\.replace/, "o rótulo (com preço) não é mais a fonte do nome do serviço");
});

test("regressao: falha de envio e recuperavel e idempotente (chave so cai depois do sucesso; revisao e botao sobrevivem ao erro)", () => {
  /* Os dois fluxos: a chave nasce uma vez (||=) e so e apagada DEPOIS do await que grava com sucesso. */
  for (const [ramo, gravar] of [["semHorario", "sessao.solicitarAtendimento("], ["pedido", "sessao.solicitarHorarioAtendimento("]]) {
    const ini = APP.indexOf(gravar);
    const trecho = APP.slice(ini, APP.indexOf("dados = null;", ini));
    assert.match(trecho, new RegExp(`idempotencia: ${ramo}\\.dataset\\.idempotencia`), `${ramo}: o envio usa a chave guardada no formulario`);
    assert.match(trecho, new RegExp(`\\}\\);\\s*delete ${ramo}\\.dataset\\.idempotencia;`), `${ramo}: a chave so e apagada depois do envio concluir`);
  }
  /* O erro nao desmonta nada: avisa, reabilita o botao e nao sai da revisao (a chave e os dados ficam para tentar de novo). */
  const ini = APP.indexOf("async function agir(");
  const agir = APP.slice(ini, APP.indexOf("\n  }\n", ini));
  const aoErrar = agir.slice(agir.indexOf("catch (erro)"));
  assert.match(aoErrar, /anunciar\(mensagemDoErro\(erro\)\)/, "o erro e informado");
  assert.match(aoErrar, /botao\.disabled = false/, "o botao volta a ficar disponivel");
  assert.match(aoErrar, /removeAttribute\("aria-busy"\)/, "aria-busy e limpo");
  assert.doesNotMatch(aoErrar, /sairDaRevisao|idempotencia|desenhar\(/, "erro nao descarta revisao, chave nem redesenha a tela");
});
