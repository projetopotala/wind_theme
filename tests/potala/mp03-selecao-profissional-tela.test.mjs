import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { criarDadosSupabase } from "../../outputs/js/conta/adaptadores/supabase.js";
import vista, { TEXTO_SELECAO_INDISPONIVEL } from "../../outputs/js/conta/spa/vistas/atendimentos.js";
import {
  SEM_NOME, TEXTO_PRECO_INDEFINIDO, aplicarSelecaoNoFormulario, estadoDaSelecao, horarioInicialDaOferta,
  montarSelecao, ofertasParaPedidoSemHorario, precoLegivel,
} from "../../outputs/js/conta/spa/selecao-atendimento.js";

const AGORA = new Date("2026-11-30T12:00:00Z");
const OPCOES = [
  { id: "of-multi", service: "Meditação guiada", professional: "Ana", modality: "online" },
  { id: "of-legada", service: "Reiki", professional: "Bruno", modality: "presencial" },
];
const H = (id, oferta, prof, dia, hora = 13) => ({ id, offering_id: oferta, professional_profile_id: prof, starts_at: `2099-01-${dia}T${hora}:00:00Z`, ends_at: `2099-01-${dia}T${hora + 1}:00:00Z` });
const SELECAO = [
  { offering_id: "of-multi", professionals: [{ id: "p-ana", name: "Ana" }, { id: "p-caio", name: "Caio" }, { id: "p-dora", name: "Dora" }], price_cents: 15000, currency: "BRL" },
  { offering_id: "of-legada", professionals: [{ id: "p-bruno", name: "Bruno" }], price_cents: null, currency: null },
];
const HORARIOS = [H("h1", "of-multi", "p-ana", "10"), H("h2", "of-multi", "p-ana", "11"), H("h3", "of-multi", "p-caio", "10", 15), H("h4", "of-legada", "p-bruno", "12")];
const render = (extra = {}) => vista.renderizar({ atendimentoDisponivel: true, opcoesAtendimento: OPCOES, horariosAtendimento: HORARIOS, selecaoAtendimento: SELECAO, agora: AGORA, ...extra });

test("modelo: agrupa por oferta e profissional, ordena horarios e lista todos os habilitados (inclusive sem horario)", () => {
  const { ofertas, disponivel } = montarSelecao({ opcoes: OPCOES, horarios: [...HORARIOS].reverse(), selecao: SELECAO });
  assert.equal(disponivel, true);
  const multi = ofertas.find((o) => o.id === "of-multi");
  assert.deepEqual(multi.profissionais.map((p) => p.nome), ["Ana", "Caio", "Dora"]);
  assert.deepEqual(multi.profissionais[0].horarios.map((h) => h.id), ["h1", "h2"], "horarios em ordem");
  assert.equal(multi.profissionais[2].horarios.length, 0, "Dora e habilitada mas nao tem horario");
  assert.equal(multi.preco.centavos, 15000);
  assert.equal(ofertas.find((o) => o.id === "of-legada").preco, null);
});

test("modelo: nao duplica oferta nem horario e descarta horario de quem o servidor nao lista", () => {
  const duplicados = [...HORARIOS, HORARIOS[0], H("h9", "of-multi", "p-intruso", "20")];
  const { ofertas } = montarSelecao({ opcoes: [...OPCOES, OPCOES[0]], horarios: duplicados, selecao: SELECAO });
  assert.equal(ofertas.filter((o) => o.id === "of-multi").length, 1);
  const todos = ofertas.flatMap((o) => o.profissionais.flatMap((p) => p.horarios.map((h) => h.id)));
  assert.equal(new Set(todos).size, todos.length);
  assert.ok(!todos.includes("h9"), "horario de profissional nao autorizado nao e mostrado");
});

test("modelo: oferta que o servidor nao reconhece some; sem funcao no banco nao inventa nome", () => {
  const inicial = montarSelecao({ opcoes: OPCOES, horarios: HORARIOS, selecao: SELECAO }).ofertas;
  assert.equal(horarioInicialDaOferta(inicial.find((o) => o.id === "of-multi")), null, "varios profissionais: nenhum horario pre-escolhido");
  assert.equal(horarioInicialDaOferta(inicial.find((o) => o.id === "of-legada")).id, "h4", "um profissional: horario mais proximo");
  const sem = montarSelecao({ opcoes: OPCOES, horarios: HORARIOS, selecao: [SELECAO[1]] });
  assert.deepEqual(sem.ofertas.map((o) => o.id), ["of-legada"]);
  const legado = montarSelecao({ opcoes: OPCOES, horarios: HORARIOS, selecao: null });
  assert.equal(legado.disponivel, false);
  const multi = legado.ofertas.find((o) => o.id === "of-multi");
  assert.deepEqual(multi.profissionais.map((p) => p.nome), ["", ""], "dois profissionais sem nomes confiaveis: nenhum nome e atribuido por palpite");
  assert.equal(legado.ofertas.find((o) => o.id === "of-legada").profissionais[0].nome, "Bruno", "um unico profissional: usa o nome que a oferta ja informa");
});

test("estado: escolha explicita com varios profissionais; unico profissional e automatico; horario de outro profissional e descartado", () => {
  const { ofertas } = montarSelecao({ opcoes: OPCOES, horarios: HORARIOS, selecao: SELECAO });
  const semProf = estadoDaSelecao(ofertas, { ofertaId: "of-multi" });
  assert.equal(semProf.profissional, null, "com varios, nunca escolhe por conta propria");
  assert.equal(semProf.resumo, null);
  const unico = estadoDaSelecao(ofertas, { ofertaId: "of-legada" });
  assert.equal(unico.profissional.id, "p-bruno");
  const troca = estadoDaSelecao(ofertas, { ofertaId: "of-multi", profissionalId: "p-caio", horarioId: "h1" });
  assert.equal(troca.horario, null, "h1 e da Ana: ao escolher Caio o horario antigo nao vale");
  assert.equal(troca.pronto, false);
  const semHorario = estadoDaSelecao(ofertas, { ofertaId: "of-multi", profissionalId: "p-dora" });
  assert.equal(semHorario.profissional, null, "profissional sem horario nao pode ser escolhido");
  const completo = estadoDaSelecao(ofertas, { ofertaId: "of-multi", profissionalId: "p-caio", horarioId: "h3" });
  assert.equal(completo.pronto, true);
  assert.equal(completo.resumo.profissional, "Caio");
  assert.equal(completo.resumo.servico, "Meditação guiada");
  assert.equal(completo.resumo.preco, precoLegivel(15000));
  assert.match(completo.resumo.preco, /150,00/);
  assert.equal(completo.resumo.duracao, "1 h");
  assert.equal(completo.resumo.modalidade, "Online");
});

test("preco: sem preco oficial o resumo nao presume gratuito nem inventa valor", () => {
  const { ofertas } = montarSelecao({ opcoes: OPCOES, horarios: HORARIOS, selecao: SELECAO });
  const estado = estadoDaSelecao(ofertas, { ofertaId: "of-legada", horarioId: "h4" });
  assert.equal(estado.resumo.preco, TEXTO_PRECO_INDEFINIDO);
  assert.doesNotMatch(estado.resumo.preco, /gratuit|gr[aá]tis|R\$/i);
  assert.equal(precoLegivel(0), "");
  assert.equal(precoLegivel(null), "");
  assert.equal(SEM_NOME, "Profissional do Instituto");
});

test("pedido sem horario: remove so as ofertas sem profissional elegivel (e so quando a selecao existe)", () => {
  const selecao = [...SELECAO, { offering_id: "of-vazia", professionals: [], price_cents: null, currency: null }];
  const opcoes = [...OPCOES, { id: "of-vazia", service: "Sem ninguém", professional: "X", modality: "online" }];
  assert.deepEqual(ofertasParaPedidoSemHorario(opcoes, selecao).map((o) => o.id), ["of-multi", "of-legada"]);
  assert.equal(ofertasParaPedidoSemHorario(opcoes, null).length, 3, "sem a funcao nova, nada muda");
});

test("tela: passos Atendimento -> Profissional -> Horario -> Resumo, com os cinco campos e os profissionais da oferta", () => {
  const html = render();
  assert.match(html, /data-form="atendimento"/);
  for (const passo of ["atendimento", "profissional", "horario"]) assert.match(html, new RegExp(`data-passo="${passo}"`));
  assert.match(html, /data-selecao-resumo/);
  assert.match(html, /data-profissionais-de="of-multi"/);
  for (const nome of ["Ana", "Caio", "Dora"]) assert.match(html, new RegExp(`<strong>${nome}</strong>`));
  assert.match(html, /<strong>Dora<\/strong> <small>Sem horários abertos agora<\/small>/);
  assert.match(html, /name="profissionalId" value="p-dora" disabled/, "profissional sem horario nao e selecionavel");
  assert.match(html, /name="horarioId"/, "o envio continua pelo horarioId de sempre");
  assert.match(html, /Pix com o valor oficial é preparado logo após a confirmação/);
  assert.doesNotMatch(html, /Pagar agora|Confirmar pagamento|Já paguei|data-form="pagar-pix"/);
  /* PAG-UX-03: o link e o painel solto de Pix saíram da seleção; a demonstração só aparece no contexto de um pedido. */
  assert.doesNotMatch(html, /Visualizar pagamento Pix/);
  assert.doesNotMatch(html, /DEMONSTRAÇÃO — Este QR Code não realiza pagamentos/);
});

test("tela: nao inventa foto, biografia, especialidade ou certificacao", () => {
  const html = render();
  assert.doesNotMatch(html, /<img|foto|biografia|especialidade|certifica/i);
});

test("tela: com varios profissionais nada vem escolhido; o resumo comeca escondido", () => {
  const html = render();
  assert.doesNotMatch(html, /name="profissionalId"[^>]* checked/);
  assert.match(html, /data-selecao-resumo aria-live="polite" hidden/);
  assert.match(html, /<option value="" selected>Escolha o atendimento<\/option>/);
});

test("tela: oferta legada com um profissional mantem o comportamento simples (vem do catalogo ja escolhido)", () => {
  const html = render({ parametros: new URLSearchParams("atendimento=of-legada") });
  assert.match(html, /data-atendimento-escolhido="of-legada"[^>]*>Você veio de <strong>Reiki<\/strong>, com Bruno\./);
  assert.match(html, /name="profissionalId" value="p-bruno" checked/);
  assert.match(html, /<option value="h4"[^>]* selected/);
  assert.match(html, /<dd data-resumo="profissional">Bruno<\/dd>/);
  assert.match(html, /Valor ainda não definido para este atendimento/);
});

test("tela: vindo do catalogo com varios profissionais, escolhe a oferta mas NAO o profissional", () => {
  const html = render({ parametros: new URLSearchParams("atendimento=of-multi") });
  assert.match(html, /Você veio de <strong>Meditação guiada<\/strong>\. Escolha o profissional que prefere/);
  assert.doesNotMatch(html, /name="profissionalId"[^>]* checked/);
  assert.doesNotMatch(html, /<option value="h\d"[^>]* selected/);
});

test("tela: preco oficial aparece no resumo quando ja ha escolha completa", () => {
  const html = render({ horariosAtendimento: [H("h4", "of-legada", "p-bruno", "12")], parametros: new URLSearchParams("atendimento=of-legada"),
    selecaoAtendimento: [SELECAO[0], { ...SELECAO[1], price_cents: 20000, currency: "BRL" }] });
  assert.match(html, /<dd data-resumo="preco">R\$\s200,00<\/dd>/);
});

test("tela: nomes e ids sao escapados", () => {
  const selecao = [{ offering_id: "of-legada", professionals: [{ id: "p-x", name: "<img src=x onerror=1>" }], price_cents: null, currency: null }];
  const html = render({ selecaoAtendimento: selecao, horariosAtendimento: [H("h4", "of-legada", "p-x", "12")] });
  assert.doesNotMatch(html, /<img src=x/);
});

test("tela: sem horarios abertos mas com profissionais habilitados, o pedido por preferencia continua", () => {
  const html = render({ horariosAtendimento: [] });
  assert.doesNotMatch(html, /data-form="atendimento"[ >]/);
  assert.match(html, /data-form="atendimento-sem-horario"/);
  assert.match(html, /value="of-multi"/);
});

test("tela: nenhum profissional elegivel impede novos pedidos com mensagem clara", () => {
  const html = render({ horariosAtendimento: [], selecaoAtendimento: SELECAO.map((s) => ({ ...s, professionals: [] })) });
  assert.match(html, /data-sem-profissionais/);
  assert.match(html, /nenhum atendimento tem profissional habilitado/);
  assert.doesNotMatch(html, /data-form="atendimento-sem-horario"/);
  assert.doesNotMatch(html, /data-form="atendimento"[ >]/);
});

test("tela: sem a funcao no banco (selecao nula) o fluxo anterior segue funcionando e nunca rotula com nome errado", () => {
  const html = render({ selecaoAtendimento: null });
  assert.match(html, /data-form="atendimento"/);
  assert.match(html, /data-form="atendimento-sem-horario"/);
  assert.doesNotMatch(html, /<strong>Caio<\/strong>/);
  assert.match(html, new RegExp(`<strong>${SEM_NOME}</strong>`), "varios profissionais sem nomes confiaveis: nome generico");
});

test("compatibilidade: pedidos e consultas ja confirmadas continuam nas mesmas secoes", () => {
  const html = render({ atendimentos: [{ id: "a199a61e-0000-4000-8000-000000000000", servico: "Meditação", modalidade: "online", status: "encerrada", reservaId: "r1", inicio: "2099-02-01T12:00:00Z", fim: "2099-02-01T13:00:00Z" }] });
  const confirmadas = html.split('id="mp-atendimentos-confirmados"')[1].split('id="mp-atendimentos-historico"')[0];
  assert.match(confirmadas, /Meditação/);
  assert.match(html, /data-form="atendimento"/);
});

test("aplicar: troca de oferta e profissional atualiza grupos, horarios e resumo; campos escondidos nao seguem no envio", () => {
  const { ofertas } = montarSelecao({ opcoes: OPCOES, horarios: HORARIOS, selecao: SELECAO });
  const el = (extra = {}) => ({ hidden: false, disabled: false, checked: false, dataset: {}, ...extra });
  const radios = [el({ value: "p-ana", dataset: {} }), el({ value: "p-caio", dataset: {} })];
  radios[0].checked = true;
  const grupoMulti = { dataset: { profissionaisDe: "of-multi" }, hidden: true, querySelectorAll: () => radios };
  const opcoesH = [
    el({ dataset: { oferta: "of-multi", profissional: "p-ana" } }), el({ dataset: { oferta: "of-multi", profissional: "p-caio" } }),
  ];
  const selectHorario = { value: "h3", querySelectorAll: () => opcoesH };
  const selectOferta = { value: "of-multi" };
  const linhas = ["servico", "profissional", "quando", "duracao", "modalidade", "preco"].map((k) => ({ dataset: { resumo: k }, textContent: "" }));
  const caixa = { hidden: true, querySelectorAll: () => linhas };
  const passoProf = { hidden: true }; const passoHor = { hidden: true };
  const form = {
    dataset: { selecao: JSON.stringify(ofertas) },
    querySelector: (seletor) => ({
      "[data-selecao-campo=\"oferta\"]": selectOferta, "[data-selecao-campo=\"horario\"]": selectHorario,
      "[name='profissionalId']:checked": radios.find((r) => r.checked) || null, "[data-passo='profissional']": passoProf,
      "[data-passo='horario']": passoHor, "[data-selecao-resumo]": caixa,
    })[seletor] ?? null,
    querySelectorAll: (seletor) => (seletor === "[data-profissionais-de]" ? [grupoMulti] : []),
  };
  /* Ana estava marcada e h3 e do Caio: o horario nao vale para a Ana */
  const estado = aplicarSelecaoNoFormulario(form);
  assert.equal(estado.profissional.id, "p-ana");
  assert.equal(grupoMulti.hidden, false);
  assert.equal(passoProf.hidden, false); assert.equal(passoHor.hidden, false);
  assert.equal(selectHorario.value, "", "horario de outro profissional foi descartado");
  assert.equal(opcoesH[0].disabled, false); assert.equal(opcoesH[1].disabled, true, "horario do Caio escondido e desabilitado");
  assert.equal(caixa.hidden, true, "sem horario nao ha resumo");
  /* Escolhe Caio e o horario dele */
  radios[0].checked = false; radios[1].checked = true; selectHorario.value = "h3";
  const depois = aplicarSelecaoNoFormulario(form);
  assert.equal(depois.pronto, true);
  assert.equal(opcoesH[0].disabled, true); assert.equal(opcoesH[1].disabled, false);
  assert.equal(caixa.hidden, false);
  assert.equal(linhas.find((l) => l.dataset.resumo === "profissional").textContent, "Caio");
  assert.match(linhas.find((l) => l.dataset.resumo === "preco").textContent, /150,00/);
  /* Trocar de atendimento esconde o grupo e desabilita seus campos */
  selectOferta.value = "";
  aplicarSelecaoNoFormulario(form);
  assert.equal(grupoMulti.hidden, true);
  assert.ok(radios.every((r) => r.disabled && !r.checked));
  assert.equal(selectHorario.value, "");
});

test("app e adaptador: leitura nova falha sem quebrar, envio segue pelo horarioId e a mudanca reaplica a selecao", () => {
  const app = readFileSync(new URL("../../outputs/js/conta/spa/app.js", import.meta.url), "utf8");
  assert.match(app, /sessao\.selecaoAtendimento\(\)[\s\S]*?lista: null, erro/);
  assert.match(app, /aplicarSelecaoNoFormulario\(formulario\)/);
  assert.match(app, /solicitarHorarioAtendimento\(\{ idempotencia: pedido\.dataset\.idempotencia, horarioId: campos\.horarioId \}\)/);
  const adaptador = readFileSync(new URL("../../outputs/js/conta/adaptadores/supabase.js", import.meta.url), "utf8");
  assert.match(adaptador, /rpc\("list_appointment_selection"\)/);
  assert.match(adaptador, /\["PGRST202", "42883"\]\.includes\(error\.code\)\) return null/);
  assert.doesNotMatch(adaptador, /price_text/, "price_text nunca e fonte de valor");
});

test("compatibilidade: horario no formato antigo (sem profissional) so e aceito sem a selecao nova, sob id neutro", () => {
  const antigo = [{ id: "hx", offering_id: "of-legada", starts_at: "2099-01-12T13:00:00Z", ends_at: "2099-01-12T14:00:00Z" }];
  const legado = montarSelecao({ opcoes: OPCOES, horarios: antigo, selecao: null }).ofertas.find((o) => o.id === "of-legada");
  assert.equal(legado.comHorarios, true);
  assert.equal(legado.profissionais[0].nome, "Bruno");
  const novo = montarSelecao({ opcoes: OPCOES, horarios: antigo, selecao: SELECAO }).ofertas.find((o) => o.id === "of-legada");
  assert.equal(novo.comHorarios, false, "com a selecao do servidor, horario sem dono conhecido nao e oferecido");
});


/* ----------------------------------------------------------------------------------------------------------------
 * Revisao de seguranca (PR #130): o modo anterior so existe quando a funcao NAO existe no banco.
 * ---------------------------------------------------------------------------------------------------------------- */
const clienteCom = (resposta) => ({ from: () => { throw new Error("sem tabela"); }, rpc: async (nome) => { if (nome !== "list_appointment_selection") throw new Error(nome); return typeof resposta === "function" ? resposta() : resposta; } });
const lerSelecao = (resposta) => criarDadosSupabase({ client: clienteCom(resposta) }).selecaoAtendimento();
const SEM_FORMULARIOS = (html) => {
  assert.doesNotMatch(html, /data-form="atendimento"/);
  assert.doesNotMatch(html, /data-form="atendimento-sem-horario"/);
  assert.doesNotMatch(html, /name="horarioId"/);
  assert.doesNotMatch(html, /name="profissionalId"/);
};

test("fallback (1): funcao inexistente (PGRST202 ou 42883) e o UNICO caso que devolve null e volta ao modo anterior", async () => {
  for (const code of ["PGRST202", "42883"]) assert.equal(await lerSelecao({ data: null, error: { code, message: "function does not exist" } }), null, code);
  const html = render({ selecaoAtendimento: null, falhas: [] });
  assert.match(html, /data-form="atendimento"/);
  assert.doesNotMatch(html, /data-selecao-indisponivel/);
});

test("fallback (2)(3)(4): sessao expirada, recusa 42501 e erro de rede lancam erro (nunca modo anterior) e a tela nao oferece horario nem pedido", async () => {
  const falhas = [
    { data: null, error: { code: "PGRST301", status: 401, message: "JWT expired" } },
    { data: null, error: { code: "42501", message: "permission denied for function list_appointment_selection" } },
    { data: null, error: { code: "", message: "TypeError: Failed to fetch" } },
    { data: null, error: { message: "network error" } },
    { data: null, error: { code: "PGRST116", message: "outro erro" } },
  ];
  for (const resposta of falhas) await assert.rejects(() => lerSelecao(resposta), undefined, JSON.stringify(resposta.error));
  await assert.rejects(() => lerSelecao(() => { throw new TypeError("Failed to fetch"); }));
  const html = render({ selecaoAtendimento: null, falhas: ["selecaoAtendimento"] });
  SEM_FORMULARIOS(html);
  assert.match(html, /data-selecao-indisponivel/);
  assert.match(html, /role="alert"/);
  assert.match(html, /data-acao="recarregar"/, "oferece tentar de novo");
  assert.ok(html.includes(TEXTO_SELECAO_INDISPONIVEL.replace("Por segurança", "Por segurança")) || html.includes("Por seguran"));
  assert.doesNotMatch(html, /Ana|Caio|Dora|Bruno/, "nenhum nome de profissional por suposicao");
});

test("falha da selecao nao esconde pedidos e consultas ja existentes", () => {
  const atendimentos = [{ id: "a199a61e-0000-4000-8000-000000000000", servico: "Meditação", modalidade: "online", status: "encerrada", reservaId: "r1", inicio: "2099-02-01T12:00:00Z", fim: "2099-02-01T13:00:00Z" }];
  const html = render({ selecaoAtendimento: null, falhas: ["selecaoAtendimento"], atendimentos });
  const confirmadas = html.split('id="mp-atendimentos-confirmados"')[1].split('id="mp-atendimentos-historico"')[0];
  assert.match(confirmadas, /Meditação/);
  assert.match(html, /data-selecao-indisponivel/);
});

test("fallback (5): lista vazia valida nao e falha nem modo anterior: nenhum profissional, nenhum pedido novo", async () => {
  assert.deepEqual(await lerSelecao({ data: [], error: null }), []);
  assert.deepEqual(await lerSelecao({ data: "lixo", error: null }), [], "resposta inesperada vira lista vazia, nunca nomes");
  const html = render({ horariosAtendimento: [], selecaoAtendimento: [] });
  SEM_FORMULARIOS(html);
  assert.doesNotMatch(html, /data-selecao-indisponivel/);
});

test("fallback (6)(7)(8): profissionais revogados somem; um profissional legado e simples; cinco habilitados aparecem todos", () => {
  const revogado = render({ selecaoAtendimento: SELECAO.map((s) => (s.offering_id === "of-multi" ? { ...s, professionals: [{ id: "p-ana", name: "Ana" }] } : s)) });
  assert.doesNotMatch(revogado, /<strong>Caio<\/strong>/);
  assert.doesNotMatch(revogado, /value="p-caio"/);
  const legado = render({ selecaoAtendimento: SELECAO.filter((s) => s.offering_id === "of-legada"), opcoesAtendimento: OPCOES.filter((o) => o.id === "of-legada"), horariosAtendimento: HORARIOS.filter((h) => h.offering_id === "of-legada") });
  assert.match(legado, /Bruno/);
  const cinco = ["p1", "p2", "p3", "p4", "p5"].map((id, i) => ({ id, name: `Profissional ${i + 1}` }));
  const htmlCinco = render({ selecaoAtendimento: [{ offering_id: "of-multi", professionals: cinco, price_cents: 15000, currency: "BRL" }], opcoesAtendimento: [OPCOES[0]], horariosAtendimento: cinco.map((p, i) => H(`hh${i}`, "of-multi", p.id, String(10 + i))) });
  assert.equal((htmlCinco.match(/name="profissionalId"/g) || []).length, 5, "cinco opcoes explicitas");
  assert.doesNotMatch(htmlCinco, /name="profissionalId"[^>]*checked/, "nenhum vem escolhido");
});

test("pedido sem horario legado: continua sem escolher profissional e avisa que a equipe atribui depois", () => {
  const html = render({ horariosAtendimento: [] });
  assert.match(html, /data-form="atendimento-sem-horario"/);
  assert.match(html, /A equipe responde com profissional e horário/);
  assert.doesNotMatch(html.split('data-form="atendimento-sem-horario"')[1].split("</form>")[0], /profissionalId/);
});

test("app: erro da selecao vira falha visivel (falhas) e nunca e engolido como modo anterior", () => {
  const app = readFileSync(new URL("../../outputs/js/conta/spa/app.js", import.meta.url), "utf8");
  assert.match(app, /nome: "selecaoAtendimento", lista: null, erro/);
  assert.match(app, /resultado\.falhas = respostas\.filter\(\(resposta\) => resposta\.erro\)/);
  const vistaFonte = readFileSync(new URL("../../outputs/js/conta/spa/vistas/atendimentos.js", import.meta.url), "utf8");
  assert.match(vistaFonte, /leituraFalhou\(falhas, "selecaoAtendimento"\)/);
});
