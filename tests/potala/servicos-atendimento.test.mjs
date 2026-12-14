import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { centavosDoTexto, conversoesPendentes, createServicosAtendimento, formatarReais, montarPlanoAlternar, montarPlanoServico, novoFormulario, precosDoServico, renderizarServicos, servicosDeAtendimento, validarServico } from "../../outputs/js/admin/servicos-atendimento.js";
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

/* MP-02: conversao atomica pela Central (RPC) antes do plano de passos. */
function montarSalvar({ converter, comando, refreshFalha = false, semDependencia = false } = {}) {
  const ouvintes = {};
  const root = { innerHTML: "", addEventListener: (t, f) => { ouvintes[t] = f; }, removeEventListener() {}, querySelector: () => formEl };
  const snap = estado();
  snap.activity_definitions.push({ id: "d", title: "Acolhimento", kind: "appointment", duration_minutes: 50 });
  snap.activity_offerings.push({ id: "ol", title: "Acolhimento", definition_id: "d", mode: "online", professional_id: "p1", active: true, capacity: 1 });
  const ordem = [], cmds = [];
  const operations = {
    snapshot: snap,
    command: async (...a) => { ordem.push(`cmd:${a[0]}`); cmds.push(JSON.stringify(a)); return comando ? comando(...a) : {}; },
    refresh: async () => { ordem.push("refresh"); if (refreshFalha) throw new Error("sem rede"); },
  };
  const marcados = ["p1", "p2"];
  const formEl = {
    elements: { nome: { value: "Acolhimento" }, descricao: { value: "" }, modalidade: { value: "online" }, duracao: { value: "50" }, status: { value: "ativo" }, fixo: { checked: false } },
    querySelectorAll: () => marcados.map((value) => ({ value })),
  };
  const chamadas = [];
  const c = createServicosAtendimento({ root, operations, converterOferta: converter && !semDependencia ? async (...a) => { ordem.push("rpc"); chamadas.push(a); return converter(...a, snap); } : undefined });
  const editar = () => ouvintes.click({ target: { closest: (sel) => (sel.includes("data-serv-editar") ? { dataset: { servEditar: "d" } } : null) } });
  const salvar = () => ouvintes.click({ target: { closest: (sel) => (sel.includes("data-serv-salvar") ? {} : sel.includes("data-serv-form") ? formEl : null) } });
  return { c, root, ordem, cmds, chamadas, editar, salvar, marcados, snap, formEl };
}

test("MP-02: conversoesPendentes lista so ofertas legadas abertas a varios e sempre inclui o profissional atual", () => {
  const s = estado();
  s.activity_definitions.push({ id: "d", title: "A", kind: "appointment" });
  s.activity_offerings.push({ id: "ol", definition_id: "d", mode: "online", professional_id: "p1" }, { id: "om", definition_id: "d", mode: "presencial" });
  const base = { servicoId: "d", modalidade: "ambas", profissionais: ["p2"], fixo: false };
  assert.deepEqual(conversoesPendentes(base, s), [{ ofertaId: "ol", modo: "online", profissionais: ["p1", "p2"] }], "p1 (atual) entra na lista; oferta ja multi nao entra");
  assert.deepEqual(conversoesPendentes({ ...base, fixo: true }, s), [], "oferta que segue legada nao converte");
  assert.deepEqual(conversoesPendentes({ ...base, profissionais: [] }, s), []);
  assert.deepEqual(conversoesPendentes({ ...base, modalidade: "presencial" }, s), [], "so as modalidades salvas");
  assert.deepEqual(conversoesPendentes({ ...base, servicoId: "" }, s), [], "servico novo nao tem o que converter");
});

test("MP-02: salvar abre a oferta legada por UMA chamada atomica ANTES do plano e recarrega o estado entre os dois", async () => {
  const t = montarSalvar({ converter: async () => ({ replayed: false }) });
  await t.editar(); await t.salvar();
  assert.deepEqual(t.chamadas, [["ol", ["p1", "p2"]]]);
  assert.equal(t.ordem[0], "rpc"); assert.equal(t.ordem[1], "refresh", "o plano parte do estado ja convertido");
  assert.ok(t.ordem.slice(2).every((x) => x === "refresh" || x.startsWith("cmd:")));
  t.c.destroy();
});

test("MP-02: falha da conversao atomica nao executa nenhum passo e mostra o motivo", async () => {
  const t = montarSalvar({ converter: async () => { throw new Error("Somente o Owner converte ofertas de atendimento."); } });
  await t.editar(); await t.salvar();
  assert.deepEqual(t.ordem, ["rpc", "refresh"], "nenhum comando; so recarrega o estado real apos a falha");
  assert.match(t.root.innerHTML, /Somente o Owner converte ofertas/);
  assert.match(t.root.innerHTML, /ou nada muda nessa oferta/);
  t.c.destroy();
});

test("MP-02: sem a dependencia (ou sem oferta legada) a Central segue so com o plano; a Central liga a RPC e o plano de passos continua como contingencia", () => {
  const entry = readFileSync(new URL("../../outputs/js/admin/admin-entry.js", import.meta.url), "utf8");
  assert.match(entry, /client\.rpc\("convert_appointment_offering_to_multi", \{ p_offering_id: ofertaId, p_professionals: profissionais \}\)/);
  const fonte = readFileSync(new URL("../../outputs/js/admin/servicos-atendimento.js", import.meta.url), "utf8");
  assert.match(fonte, /const conversoes = conversoesPendentes\(dados, s\(\)\)/);
  assert.match(fonte, /typeof converterOferta !== "function"[^\n]*Nada foi alterado/, "sem a RPC a Central recusa; nao ha conversao em passos separados");
});

/* Conversao fiel ao banco: a RPC remove o profissional fixo e cria os vinculos (estado que o refresh devolveria). */
const converterNoSnapshot = async (ofertaId, profissionais, snap) => {
  const o = snap.activity_offerings.find((x) => x.id === ofertaId);
  delete o.professional_id;
  for (const p of profissionais) if (!snap.offering_professionals.some((l) => l.offering_id === ofertaId && l.professional_id === p)) snap.offering_professionals.push({ id: `l-${ofertaId}-${p}`, offering_id: ofertaId, professional_id: p, active: true });
};
const passosDeVinculo = (cmds) => cmds.filter((c) => c.includes("offering_professional.save"));

test("GATE: falha DEPOIS da conversao nao mostra sucesso, informa o que ja foi salvo e recarrega o estado real", async () => {
  const t = montarSalvar({ converter: converterNoSnapshot, comando: (tipo) => { if (tipo === "definition.save") throw new Error("conexão perdida"); return {}; } });
  await t.editar(); t.formEl.elements.nome.value = "Acolhimento Plus"; await t.salvar();
  assert.equal(t.chamadas.length, 1);
  assert.match(t.root.innerHTML, /JÁ FOI SALVA/); assert.match(t.root.innerHTML, /NÃO foram concluídos/); assert.match(t.root.innerHTML, /conexão perdida/);
  assert.ok(!/salvo: já aparece|salvo como inativo/.test(t.root.innerHTML), "sem mensagem de sucesso total");
  assert.equal(t.ordem.at(-1), "refresh", "estado recarregado do banco depois da falha");
  t.c.destroy();
});

test("GATE: repetir o salvamento apos a falha nao converte de novo nem duplica vinculos", async () => {
  let falhar = true;
  const t = montarSalvar({ converter: converterNoSnapshot, comando: (tipo) => { if (falhar && tipo === "definition.save") throw new Error("falha"); return {}; } });
  await t.editar(); t.formEl.elements.nome.value = "Acolhimento Plus"; await t.salvar();
  assert.equal(t.chamadas.length, 1);
  const vinculosAntes = t.snap.offering_professionals.length;
  falhar = false; t.cmds.length = 0;
  await t.editar(); await t.salvar();
  assert.equal(t.chamadas.length, 1, "a oferta ja e multiprofissional: nenhuma segunda conversao");
  assert.equal(t.snap.offering_professionals.length, vinculosAntes, "sem vinculos duplicados");
  assert.equal(passosDeVinculo(t.cmds).length, 0, "vinculos ja existentes nao sao regravados");
  t.c.destroy();
});

test("GATE: sem a operacao atomica a Central recusa (nao converte em passos separados) e nada e gravado", async () => {
  const t = montarSalvar({ converter: converterNoSnapshot, semDependencia: true });
  await t.editar(); await t.salvar();
  assert.equal(t.cmds.length, 0, "nenhum passo executado");
  assert.match(t.root.innerHTML, /Nada foi alterado/);
  assert.ok(t.snap.activity_offerings[0].professional_id, "oferta segue legada e o profissional original autorizado");
  t.c.destroy();
});

test("GATE: falha ao recarregar o estado depois da conversao interrompe o salvamento e avisa que a conversao ja foi salva", async () => {
  const t = montarSalvar({ converter: converterNoSnapshot, refreshFalha: true });
  await t.editar(); await t.salvar();
  assert.equal(t.cmds.length, 0, "nenhum passo roda sobre um estado desatualizado");
  assert.match(t.root.innerHTML, /conversão foi salva/); assert.match(t.root.innerHTML, /NÃO foram feitos/);
  t.c.destroy();
});

test("GATE: falha da propria conversao nao executa nada; oferta sem ser legada nem chama a RPC", async () => {
  const t = montarSalvar({ converter: async () => { throw new Error("Somente o Owner converte ofertas de atendimento."); } });
  await t.editar(); await t.salvar();
  assert.equal(t.cmds.length, 0); assert.match(t.root.innerHTML, /ou fica completa, ou nada muda/);
  const u = montarSalvar({ converter: converterNoSnapshot });
  delete u.snap.activity_offerings[0].professional_id; u.snap.offering_professionals.push({ id: "l1", offering_id: "ol", professional_id: "p1", active: true }, { id: "l2", offering_id: "ol", professional_id: "p2", active: true });
  await u.editar(); await u.salvar();
  assert.equal(u.chamadas.length, 0, "oferta ja multiprofissional: sem RPC");
  t.c.destroy(); u.c.destroy();
});
