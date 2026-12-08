import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import vista, { AVISO_VINCULO_DEMO, ligacaoDaSala, precoDoPedidoPeloCatalogo } from "../../outputs/js/conta/spa/vistas/atendimentos.js";
import { catalogoDeServicos, escolherAtendimento } from "../../outputs/js/conta/spa/selecao-atendimento.js";
import { AVISO_PIX_DEMONSTRACAO, pixDemonstrativoCompacto } from "../../outputs/js/conta/pagamentos/pix-demonstracao.js";
import { PAGAMENTOS_PIX_ATIVO } from "../../outputs/js/conta/pagamentos/config.js";

const ler = (caminho) => readFileSync(new URL(caminho, import.meta.url), "utf8");
const AGORA = new Date("2026-12-02T12:00:00Z");
const prof = (id, name) => ({ id, name });
const OPCOES = [
  { id: "med-a", service: "Meditação", modality: "online" },
  { id: "med-b", service: "Meditação", modality: "online" },
  { id: "reiki", service: "Reiki", modality: "presencial" },
  { id: "const", service: "Constelação", modality: "presencial" },
  { id: "dupla", service: "Escuta", modality: "online" },
];
const SELECAO = [
  { offering_id: "med-a", professionals: [prof("p1", "Ana")], price_cents: 15000, currency: "BRL" },
  { offering_id: "med-b", professionals: [prof("p2", "Bruno")], price_cents: null, currency: null },
  { offering_id: "reiki", professionals: [prof("p3", "Caio")], price_cents: null, currency: null },
  { offering_id: "const", professionals: [], price_cents: null, currency: null },
  { offering_id: "dupla", professionals: [prof("p4", "Dora"), prof("p5", "Eli")], price_cents: 9000, currency: "BRL" },
];
const render = (extra = {}) => vista.renderizar({ atendimentoDisponivel: true, opcoesAtendimento: OPCOES, horariosAtendimento: [], selecaoAtendimento: SELECAO, agora: AGORA, ...extra });
const catalogo = (html) => (html.match(/<section class="mp-servicos-valores mp-catalogo"[\s\S]*?<\/section>/) || [""])[0];
const oferta = (html, id) => (html.match(new RegExp(`<li class="mp-oferta" data-servico-id="${id}"[\\s\\S]*?</li>`)) || [""])[0];
const PEDIDO = { id: "11111111-1111-4111-8111-111111111111", servico: "Meditação", modalidade: "online", status: "recebida", dataPreferida: "2099-01-10", periodoPreferido: "manha", horarioId: null, inicio: null, reservaId: null };

test("catálogo: título, subtítulo e três grupos vindos dos dados reais", () => {
  const c = catalogo(render());
  assert.match(c, /Escolha seu atendimento/);
  assert.match(c, /Conheça os atendimentos disponíveis, escolha o profissional e confira os valores antes de solicitar\./);
  assert.match(c, /data-ofertas-grupo="disponiveis"/);
  assert.match(c, /data-ofertas-grupo="valor-a-definir"/);
  assert.match(c, /data-ofertas-grupo="indisponiveis"/);
  assert.doesNotMatch(c, /Serviços e valores/);
});

test("ofertas da mesma modalidade não são agrupadas: cada offering_id tem sua linha, profissional e valor", () => {
  const html = render();
  const a = oferta(html, "med-a");
  const b = oferta(html, "med-b");
  assert.match(a, /Meditação/); assert.match(a, /Com Ana/); assert.match(a.replace(/\u00a0/g, " "), /R\$ 150,00/);
  assert.match(b, /Meditação/); assert.match(b, /Com Bruno/); assert.match(b, /Valor ainda não definido/);
  assert.doesNotMatch(b, /Ana/);
  assert.match(a, /data-id="med-a"/); assert.match(b, /data-id="med-b"/);
});

test("duas pessoas na mesma oferta: ambas aparecem; sem nome usa texto neutro e nunca inventa", () => {
  assert.match(oferta(render(), "dupla"), /Com Dora e Eli/);
  const semNome = render({ selecaoAtendimento: [{ offering_id: "med-a", professionals: [{ id: "p1", name: "" }], price_cents: 15000 }], opcoesAtendimento: [OPCOES[0]] });
  assert.match(oferta(semNome, "med-a"), /Profissional definido pela equipe/);
  const muitos = render({ selecaoAtendimento: [{ offering_id: "med-a", professionals: [{ id: "p1" }, { id: "p2" }, { id: "p3" }], price_cents: 15000 }], opcoesAtendimento: [OPCOES[0]] });
  assert.match(oferta(muitos, "med-a"), /3 profissionais habilitados/);
});

test("ações por estado: valor definido, valor a definir e indisponível (sem ação de contratar)", () => {
  const html = render();
  assert.match(oferta(html, "med-a"), /data-acao="escolher-atendimento"[^>]*>Escolher atendimento<\/button>/);
  const semValor = oferta(html, "reiki");
  assert.match(semValor, /data-acao="escolher-atendimento"[^>]*>Solicitar informações<\/button>/);
  assert.doesNotMatch(semValor, /gratuit|R\$ 0|R\$\s?0,00/i, "sem valor nunca vira grátis");
  const indisponivel = oferta(html, "const");
  assert.match(indisponivel, /Indisponível no momento/);
  assert.match(indisponivel, /data-servico-indisponivel/);
  assert.doesNotMatch(indisponivel, /<button/);
  assert.doesNotMatch(indisponivel, /data-acao=/);
  assert.doesNotMatch(html, /<option value="const"/, "fora de todos os selects de pedido");
});

test("valor ausente não é indisponibilidade e preço zero não é gratuito", () => {
  const zero = render({ selecaoAtendimento: [{ offering_id: "reiki", professionals: [prof("p3", "Caio")], price_cents: 0 }], opcoesAtendimento: [OPCOES[2]] });
  const o = oferta(zero, "reiki");
  assert.match(o, /data-oferta-estado="sem-valor"/);
  assert.match(o, /Valor ainda não definido/);
  assert.doesNotMatch(o, /gratuit/i);
  assert.match(o, /Solicitar informações/);
});

test("sem profissional habilitado em nenhuma oferta: tudo indisponível, nenhum botão de escolha", () => {
  const html = render({ selecaoAtendimento: SELECAO.map((s) => ({ ...s, professionals: [] })) });
  assert.doesNotMatch(catalogo(html), /data-acao="escolher-atendimento"/);
  assert.equal((catalogo(html).match(/data-servico-indisponivel/g) || []).length, OPCOES.length);
  assert.doesNotMatch(html, /data-form="atendimento/);
});

test("modo legado ou leitura que falhou: nenhum catálogo e nenhum valor inventado", () => {
  assert.equal(catalogo(render({ selecaoAtendimento: null })), "");
  assert.equal(catalogo(render({ selecaoAtendimento: null, falhas: ["selecaoAtendimento"] })), "");
});

test("sem link de Pix na lista nem no resumo; o painel solto saiu da tela de atendimentos", () => {
  const html = render({ horariosAtendimento: [{ id: "h1", offering_id: "med-a", professional_profile_id: "p1", starts_at: "2099-01-10T13:00:00Z", ends_at: "2099-01-10T14:00:00Z" }] });
  for (const proibido of ["Visualizar pagamento Pix", "abrir-pix-demo", "data-demo-selecao", 'data-pix-demo="atendimento"']) assert.equal(html.includes(proibido), false, proibido);
});

test("Pix demonstrativo compacto: aviso, valor oficial e nenhum código pagável, botão de pagar ou de copiar", () => {
  const html = pixDemonstrativoCompacto({ servico: "Meditação", profissional: "Ana", valor: "R$ 150,00", vinculo: AVISO_VINCULO_DEMO });
  assert.match(html, /Pagamento Pix/);
  assert.match(html, new RegExp(AVISO_PIX_DEMONSTRACAO));
  assert.match(html, /Ilustração não pagável/);
  assert.match(html, /Ana/);
  assert.match(html, /R\$ 150,00/);
  for (const proibido of ["000201", "br.gov.bcb.pix", "pix_copy_paste", "Copia e Cola", "Copiar código", "Pagar agora", "Já paguei", "Pagamento aguardando", "textarea", "<canvas", "<button", "<input", "<form", "asaas", "provider_payment", "data-acao"]) {
    assert.equal(html.toLowerCase().includes(proibido.toLowerCase()), false, proibido);
  }
  assert.equal(pixDemonstrativoCompacto({ servico: "Meditação", valor: "" }), "", "sem valor oficial não há bloco");
  assert.equal(pixDemonstrativoCompacto({ servico: "", valor: "R$ 1,00" }), "");
  assert.match(pixDemonstrativoCompacto({ servico: "<b>x</b>", valor: "R$ 1,00" }), /&lt;b&gt;x&lt;\/b&gt;/);
});

test("Pix demonstrativo aparece no contexto do pedido aguardando, ligado ao valor oficial, sem prometer cobrança", () => {
  const html = render({ estado: { demonstracao: true }, atendimentos: [PEDIDO], selecaoAtendimento: [SELECAO[0]], opcoesAtendimento: [OPCOES[0]] });
  const pedido = html.split('<li class="mp-atendimento">')[1] || "";
  assert.match(pedido, /data-pix-demo-compacto/);
  assert.match(pedido.replace(/\u00a0/g, " "), /R\$ 150,00/);
  assert.match(pedido, new RegExp(AVISO_PIX_DEMONSTRACAO));
  assert.match(pedido, /não está ligada a uma cobrança/);
  assert.match(pedido, /class="mp-jornada"/, "a linha do tempo da PR #139 continua");
  assert.equal((html.match(/data-pix-demo-compacto/g) || []).length, 1, "um só QR, sem duplicar na jornada");
});

test("sem valor único e oficial para o serviço, o pedido não recebe Pix demonstrativo", () => {
  const ambiguo = render({ atendimentos: [PEDIDO], selecaoAtendimento: [SELECAO[0], { ...SELECAO[1], price_cents: 20000 }], opcoesAtendimento: OPCOES.slice(0, 2) });
  assert.equal(ambiguo.includes("data-pix-demo-compacto"), false, "dois valores para o mesmo serviço e modalidade");
  const semValor = render({ atendimentos: [PEDIDO], selecaoAtendimento: [{ ...SELECAO[0], price_cents: null }], opcoesAtendimento: [OPCOES[0]] });
  assert.equal(semValor.includes("data-pix-demo-compacto"), false);
  assert.equal(precoDoPedidoPeloCatalogo([])(PEDIDO), "");
  const unico = precoDoPedidoPeloCatalogo(catalogoDeServicos([OPCOES[0]], [SELECAO[0]]));
  assert.match(unico(PEDIDO), /150,00/);
  assert.equal(unico({ ...PEDIDO, modalidade: "presencial" }), "");
});

test("consulta confirmada antes do pré-pagamento (legado): acesso e linha do tempo preservados, sem cobrança retroativa nem Pix", () => {
  const futuro = new Date(AGORA.valueOf() + 60 * 60 * 1000).toISOString();
  const legado = { ...PEDIDO, status: "encerrada", reservaId: "r1", salaCliente: "open", inicio: futuro, fim: new Date(AGORA.valueOf() + 2 * 60 * 60 * 1000).toISOString() };
  const html = render({ atendimentos: [legado] });
  assert.match(html, /Consulta confirmada/);
  assert.match(html, /class="mp-jornada"/);
  assert.equal(html.includes("data-pix-demo-compacto"), false, "confirmada não ganha demonstração de cobrança");
  /* O servidor reconheceu a consulta legada e abriu a sala. */
  const dentro = ligacaoDaSala({ ...legado, inicio: new Date(AGORA.valueOf() + 5 * 60 * 1000).toISOString() }, "confirmada", AGORA);
  assert.match(dentro, /Entrar na sala/);
});

/* ---- Escolher só prepara o formulário existente ---- */
function palcoFalso({ comHorario = true } = {}) {
  const chamadas = { eventos: [], envios: 0, foco: 0 };
  const opcoes = (ids) => ids.map((value) => ({ value }));
  const seletor = (ids) => ({ options: opcoes(ids), value: "", dispatchEvent(ev) { chamadas.eventos.push(ev.type); return true; }, focus() { chamadas.foco += 1; } });
  const selA = seletor(["med-a", "dupla"]);
  const selB = seletor(["med-a", "med-b", "reiki", "dupla"]);
  const formA = { querySelector: (s) => (s.includes("selecao-campo='oferta'") ? selA : null), scrollIntoView() {}, submit() { chamadas.envios += 1; }, requestSubmit() { chamadas.envios += 1; } };
  const formB = { querySelector: (s) => (s.includes("select[name='ofertaId']") ? selB : null), scrollIntoView() {}, submit() { chamadas.envios += 1; }, requestSubmit() { chamadas.envios += 1; } };
  const itens = ["med-a", "reiki"].map((id) => ({ dataset: { servicoId: id }, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } }));
  const palco = {
    ownerDocument: { defaultView: { Event: class { constructor(type) { this.type = type; } } } },
    querySelector: (s) => (s === "[data-form='atendimento']" ? (comHorario ? formA : null) : s === "[data-form='atendimento-sem-horario']" ? formB : null),
    querySelectorAll: () => itens,
  };
  return { palco, selA, selB, itens, chamadas };
}

test("escolher atendimento: preenche a oferta no formulário certo, avisa a tela e nunca envia", () => {
  const { palco, selA, selB, itens, chamadas } = palcoFalso();
  assert.equal(escolherAtendimento(palco, { dataset: { id: "med-a" } }), true);
  assert.equal(selA.value, "med-a");
  assert.equal(selB.value, "", "com horário, o formulário sem horário não é tocado");
  assert.deepEqual(chamadas.eventos, ["change"], "o 'change' é o que descarta revisão e chave de idempotência anteriores");
  assert.equal(chamadas.envios, 0);
  assert.equal(itens[0].attrs["aria-current"], "true");
  assert.equal(itens[1].attrs["aria-current"], undefined);
  assert.equal(chamadas.foco, 1);
});

test("escolher oferta sem horário usa o pedido sem horário; id desconhecido ou vazio não faz nada", () => {
  const { palco, selA, selB, chamadas } = palcoFalso();
  assert.equal(escolherAtendimento(palco, { dataset: { id: "reiki" } }), true);
  assert.equal(selB.value, "reiki"); assert.equal(selA.value, "");
  assert.equal(escolherAtendimento(palco, { dataset: { id: "nao-existe" } }), false);
  assert.equal(escolherAtendimento(palco, { dataset: {} }), false);
  assert.equal(chamadas.envios, 0);
});

test("app.js: a ação só prepara o formulário e a troca de seleção continua invalidando a revisão e a chave", () => {
  const app = ler("../../outputs/js/conta/spa/app.js");
  assert.match(app, /"escolher-atendimento": \(botao\) => \{ escolherAtendimento\(palco, botao\); \}/);
  const linha = app.split("\n").find((l) => l.includes('"escolher-atendimento"')) || "";
  for (const proibido of ["solicitar", "agir(", "sessao.", "criarPagamentoPix", "submit"]) assert.equal(linha.includes(proibido), false, proibido);
  assert.match(app, /delete formulario\.dataset\.idempotencia;\s*sairDaRevisao\(formulario, \{ focar: false \}\);\s*aplicarSelecaoNoFormulario\(formulario\)/);
  assert.match(app, /delete formularioSemHorario\.dataset\.idempotencia;\s*sairDaRevisao\(formularioSemHorario, \{ focar: false \}\)/);
});

test("fronteiras: nada financeiro foi tocado e as flags continuam fechadas", () => {
  assert.equal(PAGAMENTOS_PIX_ATIVO, false);
  assert.match(ler("../../outputs/js/conta/pagamentos/config.js"), /PAGAMENTOS_PIX_ATIVO = false/);
  const fontes = [ler("../../outputs/js/conta/pagamentos/pix-demonstracao.js"), ler("../../outputs/js/conta/spa/vistas/atendimentos.js"), ler("../../outputs/js/conta/spa/selecao-atendimento.js")].join("\n");
  for (const chamada of ["fetch(", ".rpc(", ".from(", "create-appointment-payment", "supabase/migrations", "supabase/functions"]) assert.equal(fontes.includes(chamada), false, chamada);
});

test("CSS: catálogo e Pix compacto responsivos, QR entre 120 e 150 px, sem overflow e com contraste forçado", () => {
  const css = ler("../../outputs/css/conta.css");
  assert.match(css, /\.mp-lista-ofertas \{[^}]*minmax\(min\(100%, 290px\), 1fr\)/);
  assert.match(css, /\.mp-oferta \{[^}]*overflow-wrap: anywhere/);
  assert.match(css, /\.mp-pix-compacto \.mp-pix-demo-figura \{ width: clamp\(120px, 22vw, 150px\)/);
  assert.match(css, /@media \(max-width: 520px\) \{ \.mp-lista-ofertas/);
  assert.match(css, /@media \(forced-colors: active\) \{ \.mp-oferta, \.mp-pix-compacto/);
  assert.match(css, /\.mp-oferta-acao \.mp-botao \{[^}]*min-height: 48px[^}]*white-space: normal/);
  assert.match(css, /\.mp-oferta-acao \.mp-botao \{ width: 100%; padding-inline: 12px/);
});
