import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import vista from "../../outputs/js/conta/spa/vistas/atendimentos.js";
import {
  TEXTO_SERVICO_INDISPONIVEL, TEXTO_VALOR_NAO_DEFINIDO, catalogoDeServicos, estadoDaSelecao, horarioInicialDaOferta, montarSelecao,
} from "../../outputs/js/conta/spa/selecao-atendimento.js";
import {
  camposDePreco, createServicosAtendimento, ofertaParaPreco, renderizarServicos, validarPrecoDigitado, validarServico,
} from "../../outputs/js/admin/servicos-atendimento.js";

/* ---------- cliente: valor oficial e disponibilidade, mesmo sem horario ---------- */
const AGORA = new Date("2026-11-30T12:00:00Z");
const OPCOES = [
  { id: "of-a", service: "Meditação guiada", professional: "Ana", modality: "online" },
  { id: "of-b", service: "Reiki", professional: "Bruno", modality: "presencial" },
  { id: "of-c", service: "Constelação", professional: "", modality: "presencial" },
];
const prof = (id, name) => ({ id, name });
const SELECAO = [
  { offering_id: "of-a", professionals: [prof("p1", "Ana")], price_cents: 15000, currency: "BRL" },
  { offering_id: "of-b", professionals: [prof("p2", "Bruno")], price_cents: null, currency: null },
  { offering_id: "of-c", professionals: [], price_cents: null, currency: null },
];
const render = (extra = {}) => vista.renderizar({ atendimentoDisponivel: true, opcoesAtendimento: OPCOES, horariosAtendimento: [], selecaoAtendimento: SELECAO, agora: AGORA, ...extra });
/* PAG-UX-03: o quadro virou o catálogo "Escolha seu atendimento" (mesmo marcador data-servicos-valores). */
const quadro = (html) => (html.match(/<section class="mp-servicos-valores mp-catalogo"[\s\S]*?<\/section>/) || [""])[0];

test("catalogo: valor oficial, valor nao definido (nunca gratuito) e indisponivel; ignora o que o servidor nao reconhece", () => {
  const c = catalogoDeServicos([...OPCOES, OPCOES[0], { id: "desconhecida", service: "X", modality: "online" }], SELECAO);
  assert.deepEqual(c.map((i) => i.id), ["of-a", "of-b", "of-c"], "sem duplicar e sem oferta que o servidor nao lista");
  assert.equal(c[0].valor, "R$ 150,00".replace(" ", " "));
  assert.equal(c[0].disponivel, true);
  assert.equal(c[1].valor, ""); assert.equal(c[1].valorTexto, TEXTO_VALOR_NAO_DEFINIDO);
  assert.equal(c[2].disponivel, false);
  assert.doesNotMatch(JSON.stringify(c), /gratuit/i);
  for (const ruim of [0, -5, 1.5, "15000", null, undefined]) {
    const x = catalogoDeServicos([OPCOES[0]], [{ offering_id: "of-a", professionals: [prof("p1", "Ana")], price_cents: ruim }]);
    assert.equal(x[0].valor, "", `preco ${String(ruim)} nunca vira valor`);
    assert.equal(x[0].valorTexto, TEXTO_VALOR_NAO_DEFINIDO);
  }
  assert.deepEqual(catalogoDeServicos(OPCOES, null), [], "modo legado: nenhum valor inventado");
});

test("tela: valor e disponibilidade aparecem SEM nenhum horario aberto", () => {
  const html = render();
  const q = quadro(html);
  assert.ok(q, "quadro Servicos e valores presente");
  assert.match(q, /Meditação guiada[\s\S]*?R\$\s150,00/);
  assert.match(q, /data-servico-id="of-b"[^>]*data-servico-valor="indefinido"[\s\S]*?Valor ainda não definido/);
  assert.doesNotMatch(q, /gratuit/i);
  assert.match(q, /cobrança por Pix só é criada depois que você confirma/);
  assert.match(html, /data-form="atendimento-sem-horario"/, "pedido sem horario continua disponivel para o que tem profissional");
  assert.match(html, /<option value="of-a"[^>]*>Meditação guiada · Online · R\$\s150,00<\/option>/);
  assert.match(html, /<option value="of-b"[^>]*>Reiki · Presencial<\/option>/, "sem valor oficial: o rotulo nao ganha valor nem 'gratis'");
});

test("tela: servico sem profissional elegivel e identificado e NAO pode ser pedido", () => {
  const html = render();
  const q = quadro(html);
  assert.match(q, /data-servico-id="of-c"[^>]*data-servico-disponivel="0"/);
  assert.ok(q.includes(TEXTO_SERVICO_INDISPONIVEL));
  assert.match(q, /data-servico-indisponivel/);
  assert.doesNotMatch(html, /<option value="of-c"/, "fora de todos os selects de pedido");
  const comHorario = render({ horariosAtendimento: [{ id: "h1", offering_id: "of-a", professional_profile_id: "p1", starts_at: "2099-01-10T13:00:00Z", ends_at: "2099-01-10T14:00:00Z" }] });
  assert.doesNotMatch(comHorario, /<option value="of-c"/);
  assert.match(comHorario, /data-form="atendimento"[ >]/);
});

test("tela: com TODOS indisponiveis o quadro explica cada servico e nenhum formulario de pedido existe", () => {
  const html = render({ selecaoAtendimento: SELECAO.map((s) => ({ ...s, professionals: [] })) });
  assert.match(html, /data-sem-profissionais/);
  assert.equal((quadro(html).match(/data-servico-indisponivel/g) || []).length, 3);
  assert.doesNotMatch(html, /data-form="atendimento-sem-horario"/);
  assert.doesNotMatch(html, /data-form="atendimento"[ >]/);
});

test("tela: leitura da selecao ausente ou com falha nao mostra valor nem libera pedido indevido", () => {
  assert.doesNotMatch(render({ selecaoAtendimento: null }), /data-servicos-valores/);
  const falhou = render({ selecaoAtendimento: null, falhas: ["selecaoAtendimento"] });
  assert.doesNotMatch(falhou, /data-servicos-valores/);
  assert.doesNotMatch(falhou, /data-form="atendimento/);
});

test("tela: oferta aberta pelo endereco e marcada no quadro (inclusive a indisponivel)", () => {
  const html = render({ parametros: new URLSearchParams("atendimento=of-c") });
  assert.match(quadro(html), /data-servico-id="of-c"[^>]*aria-current="true"/);
});

test("MP-03 preservada: cinco profissionais exigem escolha explicita; um unico e automatico; valor no resumo", () => {
  const cinco = ["p1", "p2", "p3", "p4", "p5"].map((id, i) => prof(id, `Profissional ${i + 1}`));
  const selecao = [{ offering_id: "of-a", professionals: cinco, price_cents: 15000, currency: "BRL" }, SELECAO[1], SELECAO[2]];
  const horarios = cinco.map((p, i) => ({ id: `h${i}`, offering_id: "of-a", professional_profile_id: p.id, starts_at: `2099-01-1${i}T13:00:00Z`, ends_at: `2099-01-1${i}T14:00:00Z` }));
  const { ofertas } = montarSelecao({ opcoes: OPCOES, horarios, selecao });
  const a = ofertas.find((o) => o.id === "of-a");
  assert.equal(a.profissionais.length, 5);
  assert.equal(horarioInicialDaOferta(a), null, "com varios, nenhum horario nem profissional pre-escolhido");
  assert.equal(estadoDaSelecao(ofertas, { ofertaId: "of-a" }).profissional, null);
  const escolhido = estadoDaSelecao(ofertas, { ofertaId: "of-a", profissionalId: "p3", horarioId: "h2" });
  assert.equal(escolhido.resumo.profissional, "Profissional 3");
  assert.match(escolhido.resumo.preco, /150,00/);
  const html = render({ horariosAtendimento: horarios, selecaoAtendimento: selecao });
  assert.equal((html.match(/name="profissionalId"/g) || []).length, 5);
  assert.doesNotMatch(html, /name="profissionalId"[^>]*checked/);
  /* um unico profissional com horario: seleciona sozinho, como na MP-03 */
  const unico = montarSelecao({ opcoes: OPCOES, horarios: [horarios[0]], selecao: [{ offering_id: "of-a", professionals: [cinco[0]], price_cents: 15000 }] }).ofertas[0];
  assert.equal(estadoDaSelecao([unico], { ofertaId: "of-a" }).profissional.id, "p1");
});

/* ---------- Owner: preco oficial no formulario do servico ---------- */
test("validarPrecoDigitado: vazio nao altera; zero, negativo, lixo e acima do maximo sao recusados", () => {
  assert.deepEqual(validarPrecoDigitado("  "), { vazio: true, centavos: null, erro: "" });
  assert.equal(validarPrecoDigitado("150").centavos, 15000);
  assert.equal(validarPrecoDigitado("150,5").centavos, 15050);
  assert.equal(validarPrecoDigitado("R$ 1.234,56").centavos, 123456);
  for (const ruim of ["0", "0,00", "-10", "abc", "10,999", "1000000,00"]) {
    const r = validarPrecoDigitado(ruim);
    assert.equal(r.centavos, null, ruim); assert.ok(r.erro, `${ruim} tem mensagem`);
  }
  assert.match(validarPrecoDigitado("0").erro, /não pode ser zero/);
  assert.equal(validarPrecoDigitado("999999,99").centavos, 99999999);
});

const estadoAdmin = (extra = {}) => ({
  profiles: [{ id: "p1", display_name: "Ana", roles: ["professional"], active: true }, { id: "p2", display_name: "Bia", roles: ["professional"], active: true }],
  activity_definitions: [{ id: "d", title: "Acolhimento", kind: "appointment", duration_minutes: 50 }],
  activity_offerings: [{ id: "ol", title: "Acolhimento", definition_id: "d", mode: "online", professional_id: "p1", active: true, capacity: 1, price_text: "100R$" }],
  offering_professionals: [], enrollments: [], schedule_items: [], ...extra,
});
const PRECOS = [{ offering_id: "ol", amount_cents: 15000, price_active: true }];
const dadosForm = (extra = {}) => ({ servicoId: "d", nome: "Acolhimento", nomeOriginal: "Acolhimento", descricao: "", modalidade: "online", duracao: 50, profissionais: ["p1"], fixo: true, status: "ativo", precos: {}, ...extra });

test("campos de preco: editavel so para oferta ativa com profissional fixo e Owner; bloqueios explicam o motivo", () => {
  const s = estadoAdmin();
  const [ok] = camposDePreco(dadosForm(), s, PRECOS);
  assert.equal(ok.bloqueio, ""); assert.equal(ok.centavos, 15000); assert.equal(ok.divergente, true, "100R$ difere de R$ 150,00");
  assert.equal(camposDePreco(dadosForm({ fixo: false }), s, PRECOS)[0].bloqueio, "", "multiprofissional: campo editavel (MP-02 no servidor)");
  assert.match(camposDePreco(dadosForm({ status: "inativo" }), s, PRECOS)[0].bloqueio, /Ative o serviço/);
  assert.match(camposDePreco(dadosForm(), s, null)[0].bloqueio, /Owner/);
  assert.match(camposDePreco(dadosForm(), s, PRECOS, false)[0].bloqueio, /Owner/);
  assert.equal(camposDePreco(dadosForm({ modalidade: "ambas" }), s, PRECOS).length, 2);
});

test("formulario: campo de preco por modalidade, preco atual e aviso de divergencia; bloqueado nao tem input", () => {
  const s = estadoAdmin();
  const html = renderizarServicos(s, { formulario: dadosForm(), precos: PRECOS, podeSalvarPreco: true });
  assert.match(html, /name="preco:ol"[^>]*value="150,00"/);
  assert.match(html, /Preço financeiro atual: <strong>R\$\s150,00/);
  assert.match(html, /data-serv-divergencia/);
  assert.match(html, /Não existe preço zero/);
  assert.match(html, /não habilita Pix nem cria cobrança/i);
  const multi = renderizarServicos(s, { formulario: dadosForm({ fixo: false }), precos: PRECOS, podeSalvarPreco: true });
  assert.match(multi, /name="preco:ol"/);
  assert.doesNotMatch(multi, /data-serv-preco-bloqueado/);
  const semOwner = renderizarServicos(s, { formulario: dadosForm(), precos: null, podeSalvarPreco: false });
  assert.doesNotMatch(semOwner, /name="preco:/);
  const semPreco = renderizarServicos(estadoAdmin(), { formulario: dadosForm(), precos: [], podeSalvarPreco: true });
  assert.match(semPreco, /não definido<\/strong> \(o cliente verá "Valor ainda não definido"; isso não significa gratuito\)/);
});

test("validarServico: preco invalido bloqueia o salvamento; vazio passa", () => {
  const s = estadoAdmin();
  assert.deepEqual(validarServico(dadosForm({ precos: { online: "" } }), s), []);
  assert.deepEqual(validarServico(dadosForm({ precos: { online: "180,00" } }), s), []);
  assert.match(validarServico(dadosForm({ precos: { online: "0,00" } }), s).join(" "), /Preço online: O preço não pode ser zero/);
  assert.match(validarServico(dadosForm({ precos: { online: "abc" } }), s).join(" "), /Valor inválido/);
});

function montar({ precoDigitado = "180,00", digitados = null, precos = PRECOS, comando, salvar, snapExtra, fixo = true, status = "ativo" } = {}) {
  const ouvintes = {}; const ordem = []; const chamadas = [];
  const snap = estadoAdmin(snapExtra);
  const formEl = {
    elements: { nome: { value: "Acolhimento" }, descricao: { value: "" }, modalidade: { value: "online" }, duracao: { value: "50" }, status: { value: status }, fixo: { checked: fixo } },
    querySelectorAll: (sel) => (sel.includes("preco") ? Object.entries(digitados || { ol: precoDigitado }).map(([k, v]) => ({ dataset: { servPrecoCampo: k }, value: v })) : [{ value: "p1" }]),
  };
  const root = { innerHTML: "", addEventListener: (t, f) => { ouvintes[t] = f; }, removeEventListener() {}, querySelector: () => formEl };
  const operations = {
    snapshot: snap,
    command: async (...a) => { ordem.push("cmd"); if (comando) return comando(...a); return {}; },
    refresh: async () => { ordem.push("refresh"); },
  };
  const c = createServicosAtendimento({
    root, operations, carregarPrecos: async () => precos,
    salvarPreco: salvar === null ? undefined : async (id, centavos) => { ordem.push("preco"); chamadas.push([id, centavos]); if (salvar) return salvar(id, centavos); return undefined; },
  });
  const editar = () => ouvintes.click({ target: { closest: (sel) => (sel.includes("data-serv-editar") ? { dataset: { servEditar: "d" } } : null) } });
  const salvarClick = () => ouvintes.click({ target: { closest: (sel) => (sel.includes("data-serv-salvar") ? {} : sel.includes("data-serv-form") ? formEl : null) } });
  return { c, root, ordem, chamadas, editar, salvarClick };
}
const aguardar = () => new Promise((r) => setTimeout(r, 0));

test("salvar: servico primeiro, preco depois; chamada atomica por modalidade com p_active true e valor em centavos", async () => {
  const t = montar();
  await aguardar(); await t.editar(); await t.salvarClick();
  assert.deepEqual(t.chamadas, [["ol", 18000]]);
  assert.ok(t.ordem.indexOf("preco") > t.ordem.lastIndexOf("cmd"), "preco so depois de todos os comandos do servico");
  assert.match(t.root.innerHTML, /Preço oficial salvo \(Online · Ana · oferta #ol R\$\s180,00\)/);
  t.c.destroy();
});

test("salvar: campo em branco ou valor igual ao atual NAO chama o servidor", async () => {
  const branco = montar({ precoDigitado: "" });
  await aguardar(); await branco.editar(); await branco.salvarClick();
  assert.deepEqual(branco.chamadas, []);
  const igual = montar({ precoDigitado: "150,00" });
  await aguardar(); await igual.editar(); await igual.salvarClick();
  assert.deepEqual(igual.chamadas, []);
  assert.match(igual.root.innerHTML, /já era esse valor/);
  branco.c.destroy(); igual.c.destroy();
});

test("salvar: preco zero ou invalido para antes de qualquer gravacao", async () => {
  const t = montar({ precoDigitado: "0,00" });
  await aguardar(); await t.editar(); await t.salvarClick();
  assert.deepEqual(t.ordem, [], "nenhum comando nem preco");
  assert.match(t.root.innerHTML, /O preço não pode ser zero/);
  t.c.destroy();
});

test("falha parcial: preco recusado NAO desfaz o servico e a mensagem diz exatamente o que ficou salvo", async () => {
  const t = montar({ salvar: async () => { throw new Error("Somente o Owner administra precos de atendimentos."); } });
  await aguardar(); await t.editar(); await t.salvarClick();
  assert.ok(t.ordem.includes("cmd"), "servico gravado");
  assert.match(t.root.innerHTML, /o serviço foi salvo, mas o preço NÃO foi salvo \(Online · Ana · oferta #ol: Somente o Owner/);
  assert.match(t.root.innerHTML, /Editar e tente de novo/);
  t.c.destroy();
});

test("falha do servico: o preco nem e tentado", async () => {
  const t = montar({ comando: async () => { throw new Error("falha de rede"); } });
  await aguardar(); await t.editar(); await t.salvarClick();
  assert.deepEqual(t.chamadas, []);
  assert.match(t.root.innerHTML, /Não foi possível salvar/);
  t.c.destroy();
});

test("sem a dependencia (nao Owner) o formulario nao tem campo e nada e chamado", async () => {
  const t = montar({ salvar: null, precos: null });
  await aguardar(); await t.editar();
  assert.doesNotMatch(t.root.innerHTML, /name="preco:/);
  assert.match(t.root.innerHTML, /data-serv-preco-bloqueado="online"/);
  t.c.destroy();
});

test("ofertaParaPreco acha a oferta ativa pelo servico existente ou, para servico novo, pelo nome salvo", () => {
  const s = estadoAdmin();
  assert.equal(ofertaParaPreco(s, dadosForm(), "online").id, "ol");
  assert.equal(ofertaParaPreco(s, dadosForm({ servicoId: "", nome: "  acolhimento " }), "online").id, "ol");
  assert.equal(ofertaParaPreco(s, dadosForm(), "presencial"), null);
  s.activity_offerings[0].active = false;
  assert.equal(ofertaParaPreco(s, dadosForm(), "online"), null, "oferta inativa nao recebe preco");
});

test("css mobile: item de servico em coluna sem quebra em colunas (aviso nao sai do quadro em 320px)", () => {
  const css = readFileSync(new URL("../../outputs/css/conta.css", import.meta.url), "utf8");
  const bloco = (css.match(/@media \(max-width: 520px\) \{ \.mp-servico-valor[^\n]*\}/) || [""])[0];
  assert.match(bloco, /flex-direction: column; flex-wrap: nowrap/);
  assert.match(bloco, /\.mp-servico-aviso \{ flex-basis: auto; \}/);
});

/* ---------- protecoes financeiras intactas ---------- */
test("protecoes: so o RPC existente do Owner, sem Pix, sem cobranca", () => {
  const entry = readFileSync(new URL("../../outputs/js/admin/admin-entry.js", import.meta.url), "utf8");
  assert.match(entry, /client\.rpc\("admin_set_appointment_service_price", \{ p_offering_id: ofertaId, p_amount_cents: centavos, p_active: true \}\)/);
  const serv = readFileSync(new URL("../../outputs/js/admin/servicos-atendimento.js", import.meta.url), "utf8");
  assert.doesNotMatch(serv, /PAGAMENTOS_PIX|admin_set_pay_|create_pix|asaas|payments_enabled|require_prepayment/i);
  const cli = readFileSync(new URL("../../outputs/js/conta/spa/selecao-atendimento.js", import.meta.url), "utf8")
    + readFileSync(new URL("../../outputs/js/conta/spa/vistas/atendimentos.js", import.meta.url), "utf8");
  assert.doesNotMatch(cli, /admin_|\.rpc\(\s*"pay|appointment_payments/);
  const cfg = readFileSync(new URL("../../outputs/js/conta/pagamentos/config.js", import.meta.url), "utf8");
  assert.match(cfg, /PAGAMENTOS_PIX_ATIVO = false/);
  assert.match(cfg, /PAGAMENTOS_PIX_INFORMATIVO = false/);
});
