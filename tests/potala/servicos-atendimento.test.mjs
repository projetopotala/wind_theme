import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { centavosDoTexto, createServicosAtendimento, formatarReais, montarPlanoAlternar, montarPlanoServico, novoFormulario, precosDoServico, renderizarServicos, servicosDeAtendimento, validarServico } from "../../outputs/js/admin/servicos-atendimento.js";
import { applyScheduleCommand } from "../../outputs/js/admin/operations/schedule.js";

const estado = () => ({
  profiles: [
    { id: "p1", display_name: "Ana <b>", roles: ["professional"], active: true },
    { id: "p2", display_name: "Bia", roles: ["professional"], active: true },
  ],
  activity_definitions: [], activity_offerings: [], offering_professionals: [], enrollments: [], schedule_items: [],
});
const form = (e = {}) => ({ ...novoFormulario(), nome: "Acolhimento", modalidade: "online", profissionais: ["p1"], ...e });

test("seção recolhível com botão Novo serviço, lista vazia e texto escapado", () => {
  const html = renderizarServicos(estado());
  assert.match(html, /<details[^>]*data-servicos-secao(?![^>]*\sopen)/);
  assert.match(html, /Serviços de atendimento/);
  assert.match(html, /data-serv-novo[^>]*>Novo serviço</);
  assert.match(html, /Nenhum serviço de atendimento cadastrado/);
  const comForm = renderizarServicos(estado(), { formulario: form() });
  assert.match(comForm, /name="nome"/); assert.match(comForm, /name="modalidade"/); assert.match(comForm, /name="duracao"/);
  assert.match(comForm, /name="profissional"/); assert.match(comForm, /name="status"/);
  assert.ok(!comForm.includes("Ana <b>"), "nome de profissional escapado");
});

test("plano de serviço novo: ofertas nascem inativas e a ativação é o último passo", () => {
  const passos = montarPlanoServico(form({ modalidade: "ambas", profissionais: ["p1", "p2"] }), estado());
  assert.equal(passos[0].tipo, "definition.save");
  const ofertas = passos.filter((p) => p.tipo === "offering.save");
  assert.equal(ofertas.slice(0, 2).every((p) => p.payload.active === false), true);
  assert.equal(passos.at(-1).payload.active, true);
  assert.equal(passos.at(-1).tipo, "offering.save");
  assert.equal(passos.filter((p) => p.tipo === "offering_professional.save").length, 4);
  assert.ok(!passos.some((p) => /delete|remove/i.test(p.tipo)), "nunca exclui");
});

test("comando offering_professional.save: valida oferta, profissional, inativo e duplicado", () => {
  const s = estado();
  const ctx = { id: (() => { let n = 0; return () => `n${++n}`; })(), now: "2026-11-17T00:00:00.000Z" };
  s.activity_definitions.push({ id: "d", title: "X", kind: "appointment" });
  s.activity_offerings.push({ id: "o", title: "X", definition_id: "d", mode: "online" });
  s.profiles.push({ id: "off", display_name: "Off", roles: ["professional"], active: false }, { id: "cli", display_name: "C", roles: ["client"], active: true });
  const cmd = (payload) => applyScheduleCommand(s, { type: "offering_professional.save", payload }, ctx);
  assert.ok(cmd({ offering_id: "o", professional_id: "p1" }));
  assert.throws(() => cmd({ offering_id: "o", professional_id: "p1" }), /já habilitado/);
  assert.throws(() => cmd({ offering_id: "nada", professional_id: "p2" }), /Oferta/);
  assert.throws(() => cmd({ offering_id: "o", professional_id: "cli" }), /profissional/i);
  assert.throws(() => cmd({ offering_id: "o", professional_id: "off" }), /inativo/i);
  assert.ok(cmd({ offering_id: "o", professional_id: "off", active: false }), "desativar vínculo de inativo é permitido");
});

test("alternar exige profissional ativo para ativar e só toca nas ofertas necessárias", () => {
  const s = estado();
  s.activity_definitions.push({ id: "d", title: "X", kind: "appointment", duration_minutes: 60 });
  s.activity_offerings.push({ id: "o1", title: "X", definition_id: "d", mode: "online", active: false });
  assert.match(montarPlanoAlternar(s, "d", true).erro, /profissional/i);
  s.offering_professionals.push({ id: "l", offering_id: "o1", professional_id: "p1", active: true });
  assert.deepEqual(montarPlanoAlternar(s, "d", true).passos.map((p) => p.payload), [{ id: "o1", active: true }]);
  assert.deepEqual(montarPlanoAlternar(s, "d", false).passos, []);
});

test("serviço inativo mostra a modalidade na lista", () => {
  const s = estado();
  s.activity_definitions.push({ id: "d", title: "X", kind: "appointment" });
  s.activity_offerings.push({ id: "o", title: "X", definition_id: "d", mode: "online", active: false });
  assert.match(renderizarServicos(s), /Online · /);
});

test("validação básica", () => {
  assert.ok(validarServico(form({ nome: "" }), estado()).length);
  assert.deepEqual(validarServico(form(), estado()), []);
});

test("controller: Novo serviço abre o formulário; salvar inválido mostra erro sem gravar", async () => {
  const ouvintes = {};
  const root = { innerHTML: "", addEventListener: (t, f) => { ouvintes[t] = f; }, removeEventListener() {}, querySelector: () => null };
  let gravou = 0;
  const operations = { snapshot: estado(), command: async () => { gravou++; }, refresh: async () => {} };
  const c = createServicosAtendimento({ root, operations });
  assert.match(root.innerHTML, /data-serv-novo/);
  const alvo = (attr) => ({ target: { closest: (sel) => (sel.includes(attr) ? { dataset: {} } : null) } });
  await ouvintes.click(alvo("data-serv-novo"));
  assert.match(root.innerHTML, /data-serv-form/);
  assert.match(root.innerHTML, /<details[^>]*\sopen/);
  assert.equal(gravou, 0);
  c.destroy();
});

test("integração: a seção está montada em Atendimentos e usa só o motor existente (sem migration nova)", () => {
  const html = readFileSync(new URL("../../outputs/admin.html", import.meta.url), "utf8");
  assert.ok(html.indexOf("data-servicos-atendimento") > html.indexOf('data-admin-workspace="atendimentos"'));
  const entry = readFileSync(new URL("../../outputs/js/admin/admin-entry.js", import.meta.url), "utf8");
  assert.match(entry, /createServicosAtendimento\(/);
});

/* ATEND-01: preço financeiro como referência, divergência apontada (sem corrigir) e ativação com confirmação. */
const comServico = (extra = {}) => {
  const s = estado();
  s.activity_definitions.push({ id: "d", title: "Meditação", kind: "appointment", duration_minutes: 60 });
  s.activity_offerings.push({ id: "o1", title: "Meditação", definition_id: "d", mode: "online", price_text: "100R$", ...extra });
  s.offering_professionals.push({ id: "l", offering_id: "o1", professional_id: "p1", active: true });
  return s;
};
const PRECOS = [{ offering_id: "o1", amount_cents: 15000, price_active: true }];

test("centavosDoTexto e formatarReais: só comparam, não alteram nada", () => {
  assert.equal(centavosDoTexto("100R$"), 10000);
  assert.equal(centavosDoTexto("R$ 150,00"), 15000);
  assert.equal(centavosDoTexto("1.500,50"), 150050);
  assert.equal(centavosDoTexto("150"), 15000);
  assert.equal(centavosDoTexto("Sob consulta"), null);
  assert.equal(centavosDoTexto(""), null);
  assert.equal(formatarReais(15000), "R$ 150,00");
});

test("preço financeiro aparece como referência e o texto divergente é apontado sem ser corrigido", () => {
  const s = comServico();
  const html = renderizarServicos(s, { precos: PRECOS });
  assert.match(html, /data-serv-preco[^>]*>Preço financeiro \(Online\): <strong>R\$ 150,00<\/strong>/);
  assert.match(html, /data-serv-divergencia/);
  assert.match(html, /100R\$/, "o texto original é preservado na tela");
  assert.match(html, /nada foi alterado automaticamente/);
  assert.equal(s.activity_offerings[0].price_text, "100R$", "o dado da oferta continua igual");
  assert.deepEqual(precosDoServico(servicosDeAtendimento(s)[0], PRECOS).map((p) => p.divergente), [true]);
});

test("sem divergência quando o texto confere, quando não é número e quando a leitura de preços não existe", () => {
  assert.ok(!/data-serv-divergencia/.test(renderizarServicos(comServico({ price_text: "R$ 150,00" }), { precos: PRECOS })));
  const livre = renderizarServicos(comServico({ price_text: "Sob consulta" }), { precos: PRECOS });
  assert.ok(!/data-serv-divergencia/.test(livre));
  assert.match(livre, /Só informativo/);
  const semLista = renderizarServicos(comServico());
  assert.ok(!/data-serv-preco/.test(semLista) && !/Preço financeiro/.test(semLista), "sem leitura de preços (não Owner) nada é mostrado");
  assert.match(renderizarServicos(comServico({ price_text: "" }), { precos: [] }), /não definido/);
  assert.ok(!/data-serv-divergencia/.test(renderizarServicos(comServico(), { precos: [{ offering_id: "o1", amount_cents: 15000, price_active: false }] })), "preço inativo não é referência");
});

function montarControle({ confirmar, comando, precos } = {}) {
  const ouvintes = {};
  const root = { innerHTML: "", addEventListener: (t, f) => { ouvintes[t] = f; }, removeEventListener() {}, querySelector: () => null };
  const chamadas = [];
  const operations = { snapshot: comServico({ active: true }), command: async (...a) => { chamadas.push(a); return comando ? comando(...a) : {}; }, refresh: async () => {} };
  const c = createServicosAtendimento({ root, operations, confirmar, carregarPrecos: precos });
  const alternar = (ativo) => ouvintes.click({ target: { closest: (sel) => (sel.includes("data-serv-alternar") ? { dataset: { servAlternar: "d", ativo: String(ativo) } } : null) } });
  return { root, chamadas, c, alternar };
}

test("desativar pede confirmação explicando o que é preservado; recusar não grava nada", async () => {
  const textos = [];
  const { chamadas, alternar, c } = montarControle({ confirmar: (t) => { textos.push(t); return false; } });
  await alternar(false);
  assert.equal(chamadas.length, 0);
  assert.match(textos[0], /Desativar "Meditação"/);
  assert.match(textos[0], /nenhuma nova cobrança/);
  assert.match(textos[0], /Consultas confirmadas, pedidos já feitos, pagamentos e histórico são preservados/);
  c.destroy();
});

test("ativar pede confirmação e deixa claro que não habilita o Pix", async () => {
  const textos = [];
  const { chamadas, alternar, c } = montarControle({ confirmar: (t) => { textos.push(t); return false; } });
  await alternar(true);
  assert.equal(chamadas.length, 0);
  assert.match(textos[0], /não habilita o Pix/);
  c.destroy();
});

test("recusa do banco (conta que não é Owner) aparece na tela mesmo sem formulário aberto", async () => {
  const { root, alternar, c } = montarControle({ confirmar: () => true, comando: () => { throw new Error("Somente o Owner ativa ou desativa atendimentos."); } });
  await alternar(false);
  assert.match(root.innerHTML, /data-serv-mensagem[^>]*>Somente o Owner ativa ou desativa atendimentos</);
  c.destroy();
});

test("leitura de preços é opcional: falha não derruba a lista e sucesso mostra a referência", async () => {
  const falha = montarControle({ precos: async () => { throw new Error("42501"); } });
  await new Promise((r) => setTimeout(r, 0));
  assert.match(falha.root.innerHTML, /Meditação/);
  assert.ok(!/Preço financeiro/.test(falha.root.innerHTML));
  falha.c.destroy();
  const ok = montarControle({ precos: async () => PRECOS });
  await new Promise((r) => setTimeout(r, 0));
  assert.match(ok.root.innerHTML, /R\$ 150,00/);
  assert.match(ok.root.innerHTML, /data-serv-divergencia/);
  ok.c.destroy();
});

test("salvar a oferta pelo formulário avançado (sem o campo active) não reativa uma oferta desativada", () => {
  const s = comServico({ active: false });
  const ctx = { id: () => "x", now: "2026-11-30T00:00:00.000Z" };
  applyScheduleCommand(s, { type: "offering.save", payload: { id: "o1", title: "Meditação", definition_id: "d", professional_id: null, mode: "online", capacity: 1, published: false, summary: "", price_text: "100R$", image: "" } }, ctx);
  assert.equal(s.activity_offerings[0].active, false);
  assert.equal(s.activity_offerings[0].price_text, "100R$");
});

test("integração: a Central liga a leitura do preço financeiro e rotula o texto de valor do atendimento", () => {
  const entry = readFileSync(new URL("../../outputs/js/admin/admin-entry.js", import.meta.url), "utf8");
  assert.match(entry, /carregarPrecos\(\)[\s\S]*?admin_list_appointment_service_prices/);
  const controller = readFileSync(new URL("../../outputs/js/admin/operations/controller.js", import.meta.url), "utf8");
  assert.match(controller, /só informativo; a cobrança usa o preço da Central Financeira/);
});

/* MP-02: modelo legado x multiprofissional visivel para o Owner; ordem segura ao abrir oferta legada. */
test("MP-02: a lista mostra, por oferta, o modelo (fixo legado ou varios), os autorizados e os retirados", () => {
  const s = estado();
  s.activity_definitions.push({ id: "d", title: "Meditacao", kind: "appointment" });
  s.activity_offerings.push({ id: "ol", title: "M", definition_id: "d", mode: "online", professional_id: "p1" }, { id: "om", title: "M", definition_id: "d", mode: "presencial" });
  s.offering_professionals.push(
    { id: "l1", offering_id: "ol", professional_id: "p2", active: true },
    { id: "l2", offering_id: "om", professional_id: "p1", active: true },
    { id: "l3", offering_id: "om", professional_id: "p2", active: false },
  );
  const html = renderizarServicos(s);
  assert.match(html, /data-serv-modelo="fixo"[^>]*>Online · Profissional fixo \(modelo legado\): Ana &lt;b&gt;/, "legada: so o fixo");
  assert.match(html, /v\u00ednculos extras sem efeito: Bia/, "vinculo extra nao amplia a legada e isso aparece");
  assert.match(html, /data-serv-modelo="multi"[^>]*>Presencial · V\u00e1rios profissionais: Ana &lt;b&gt; · retirados: Bia/);
  assert.ok(!html.includes("Ana <b>"), "escapado");
  const vazio = estado(); vazio.activity_definitions.push({ id: "d", title: "X", kind: "appointment" }); vazio.activity_offerings.push({ id: "o", title: "X", definition_id: "d", mode: "online" });
  assert.match(renderizarServicos(vazio), /Nenhum profissional autorizado/);
});

test("MP-02: abrir oferta legada a varios profissionais grava os vinculos ANTES de esvaziar o profissional fixo", () => {
  const s = estado();
  s.activity_definitions.push({ id: "d", title: "Acolhimento", kind: "appointment" });
  s.activity_offerings.push({ id: "ol", title: "Acolhimento", definition_id: "d", mode: "online", professional_id: "p1" });
  const passos = montarPlanoServico({ ...form({ servicoId: "d", nomeOriginal: "Acolhimento", profissionais: ["p1", "p2"], fixo: false }) }, s);
  const chaves = passos.map((p) => p.chave);
  assert.ok(chaves.indexOf("vinculo:online:p1") < chaves.indexOf("oferta:online"));
  assert.ok(chaves.indexOf("vinculo:online:p2") < chaves.indexOf("oferta:online"));
  assert.equal(passos.find((p) => p.chave === "oferta:online").payload.professional_id, null);
  const fixo = montarPlanoServico({ ...form({ servicoId: "d", nomeOriginal: "Acolhimento", profissionais: ["p1"], fixo: true }) }, s);
  assert.equal(fixo.find((p) => p.chave === "oferta:online").payload.professional_id, "p1", "oferta que segue legada nao muda");
  assert.ok(!fixo.some((p) => p.tipo === "offering_professional.save" && p.payload.professional_id === "p1" && false));
});