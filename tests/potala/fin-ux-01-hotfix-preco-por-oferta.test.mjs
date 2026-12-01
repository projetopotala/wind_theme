import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  camposDePreco, codigoDaOferta, createServicosAtendimento, identificarOferta, ofertaParaPreco, renderizarServicos, resolverOfertaDoPreco, validarServico,
} from "../../outputs/js/admin/servicos-atendimento.js";

/*
 * HOTFIX FIN-UX-01: servico com VARIAS ofertas ativas na mesma modalidade (caso real: "Meditacao", duas ofertas Online legadas,
 * uma com R$ 150,00 e outra sem preco). O formulario precisa de um campo por oferta, identificado, e o preco so pode ser
 * gravado na oferta identificada no campo (offering_id explicito), nunca na "primeira da modalidade".
 */
const OA = "27cd4878-1111-4111-8111-aaaaaaaaaaaa"; // R$ 150,00
const OB = "9dfa19f3-2222-4222-8222-bbbbbbbbbbbb"; // sem preco
const PRECOS = [{ offering_id: OA, amount_cents: 15000, price_active: true }];

const base = (extra = {}) => ({
  profiles: [
    { id: "p1", display_name: "Ana", roles: ["professional"], active: true },
    { id: "p2", display_name: "Bia", roles: ["professional"], active: true },
  ],
  activity_definitions: [{ id: "d", title: "Meditação", kind: "appointment", duration_minutes: 60 }, { id: "d2", title: "Outro serviço", kind: "appointment", duration_minutes: 60 }],
  activity_offerings: [
    { id: OA, title: "Meditação", definition_id: "d", mode: "online", professional_id: "p1", active: true, capacity: 1, price_text: "100R$" },
    { id: OB, title: "Meditação", definition_id: "d", mode: "online", professional_id: "p2", active: true, capacity: 1 },
    { id: "of-outro", title: "Outro serviço", definition_id: "d2", mode: "online", professional_id: "p1", active: true, capacity: 1 },
  ],
  offering_professionals: [], enrollments: [], schedule_items: [], ...extra,
});
const dados = (extra = {}) => ({ servicoId: "d", nome: "Meditação", nomeOriginal: "Meditação", descricao: "", modalidade: "online", duracao: 60, profissionais: ["p1"], fixo: true, status: "ativo", precos: {}, ...extra });

test("duas ofertas Online: um campo por oferta, chave = offering_id, com profissional, codigo e preco atual de CADA uma", () => {
  const campos = camposDePreco(dados(), base(), PRECOS);
  assert.equal(campos.length, 2);
  assert.deepEqual(campos.map((c) => c.chave), [OA, OB]);
  assert.deepEqual(campos.map((c) => c.ofertaId), [OA, OB]);
  assert.deepEqual(campos.map((c) => c.codigo), ["27cd4878", "9dfa19f3"]);
  assert.deepEqual(campos.map((c) => c.centavos), [15000, null], "R$ 150,00 e sem preco, cada um na sua oferta");
  assert.deepEqual(campos.map((c) => c.quem), ["Ana", "Bia"]);
  assert.ok(campos.every((c) => c.multiplas && c.totalNaModalidade === 2 && c.bloqueio === ""));
  assert.equal(campos[0].rotulo, "Online · Ana · oferta #27cd4878");
  assert.equal(codigoDaOferta(OB), "9dfa19f3");
  assert.equal(identificarOferta(base(), base().activity_offerings[1]).texto, "Online · Bia · oferta #9dfa19f3");
});

test("formulario: dois campos identificados, aviso de varias ofertas e divergencia so na oferta que tem texto antigo", () => {
  const html = renderizarServicos(base(), { formulario: dados(), precos: PRECOS, podeSalvarPreco: true });
  assert.equal((html.match(/data-serv-preco-campo="/g) || []).length, 2);
  assert.match(html, new RegExp(`name="preco:${OA}"[^>]*value="150,00"`));
  assert.match(html, new RegExp(`name="preco:${OB}"[^>]*value=""`));
  assert.match(html, /data-serv-ofertas-multiplas="online"/);
  assert.match(html, /Este serviço tem 2 ofertas ativas em Online/);
  assert.match(html, /Preço oficial — Online · Ana · oferta #27cd4878 em R\$/);
  assert.match(html, /Preço oficial — Online · Bia · oferta #9dfa19f3 em R\$/);
  assert.equal((html.match(/data-serv-divergencia/g) || []).length > 0, true);
  assert.match(html, new RegExp(`data-serv-preco-oferta="${OA}"`));
  assert.match(html, new RegExp(`data-serv-preco-oferta="${OB}"`));
});

test("card: com varias ofertas na modalidade cada linha de preco diz de qual oferta e; oferta unica mantem o texto simples", () => {
  const html = renderizarServicos(base(), { precos: PRECOS, podeSalvarPreco: true });
  assert.match(html, /Preço financeiro \(Online · Ana · oferta #27cd4878\): <strong>R\$\s150,00/);
  assert.match(html, /Preço financeiro \(Online · Bia · oferta #9dfa19f3\): <strong>não definido/);
  assert.match(html, /Preço financeiro \(Online\): <strong>não definido/, "o outro servico, com uma so oferta, continua como antes");
});

test("oferta unica: um campo, sem aviso, mesma experiencia de antes; multiprofissional: campo editavel identificando os vinculados", () => {
  const unica = base({ activity_offerings: [base().activity_offerings[0]] });
  const [c] = camposDePreco(dados(), unica, PRECOS);
  assert.equal(camposDePreco(dados(), unica, PRECOS).length, 1);
  assert.equal(c.multiplas, false); assert.equal(c.chave, OA); assert.equal(c.centavos, 15000);
  assert.doesNotMatch(renderizarServicos(unica, { formulario: dados(), precos: PRECOS, podeSalvarPreco: true }), /data-serv-ofertas-multiplas/);

  const multi = base({
    activity_offerings: [{ id: "om", title: "Meditação", definition_id: "d", mode: "online", professional_id: null, active: true, capacity: 1 }],
    offering_professionals: [{ id: "l1", offering_id: "om", professional_id: "p1", active: true }, { id: "l2", offering_id: "om", professional_id: "p2", active: true }],
  });
  const [m] = camposDePreco(dados({ fixo: false }), multi, []);
  assert.equal(m.bloqueio, ""); assert.equal(m.quem, "Ana, Bia"); assert.equal(m.chave, "om"); assert.equal(m.multiplas, false);
});

test("servico inativo: sem campo editavel, com a explicacao; oferta inativa nunca vira campo", () => {
  const html = renderizarServicos(base(), { formulario: dados({ status: "inativo" }), precos: PRECOS, podeSalvarPreco: true });
  assert.doesNotMatch(html, /name="preco:/);
  assert.match(html, /Ative o serviço para definir o preço/);
  assert.doesNotMatch(html, /data-serv-ofertas-multiplas/, "sem campo editavel nao ha aviso para digitar");
  assert.match(html, /Preço oficial — Online · Ana · oferta #27cd4878/, "mesmo bloqueado, cada oferta continua identificada");
  const inativas = base({ activity_offerings: base().activity_offerings.map((o) => ({ ...o, active: false })) });
  const campos = camposDePreco(dados(), inativas, PRECOS);
  assert.equal(campos.length, 1, "sem oferta ativa: uma linha por modalidade, nunca uma por oferta inativa");
  assert.equal(campos[0].ofertaId, "");
});

test("resolverOfertaDoPreco: so ofertas deste servico e ativas; modalidade so vale com exatamente uma ativa", () => {
  const s = base();
  assert.equal(resolverOfertaDoPreco(s, dados(), OB).oferta.id, OB);
  assert.match(resolverOfertaDoPreco(s, dados(), "of-outro").erro, /não pertence mais a este serviço/, "oferta de outro servico");
  assert.match(resolverOfertaDoPreco(s, dados(), "inexistente").erro, /não pertence/);
  assert.match(resolverOfertaDoPreco(s, dados(), "online").erro, /mais de uma oferta ativa/);
  assert.equal(ofertaParaPreco(s, dados(), "online"), null, "nunca escolhe a primeira de varias");
  s.activity_offerings[1].active = false;
  assert.equal(resolverOfertaDoPreco(s, dados(), "online").oferta.id, OA, "uma so ativa: a modalidade resolve");
  assert.match(resolverOfertaDoPreco(s, dados(), OB).erro, /inativa/);
});

test("validarServico: zero e invalido recusados citando a oferta certa; vazio passa", () => {
  const s = base();
  assert.deepEqual(validarServico(dados({ precos: { [OA]: "", [OB]: "" } }), s), []);
  assert.deepEqual(validarServico(dados({ precos: { [OB]: "200,00" } }), s), []);
  assert.match(validarServico(dados({ precos: { [OB]: "0,00" } }), s).join(" "), /Preço Online · Bia · oferta #9dfa19f3: O preço não pode ser zero/);
  assert.match(validarServico(dados({ precos: { [OA]: "abc" } }), s).join(" "), /Preço Online · Ana · oferta #27cd4878: Valor inválido/);
  assert.match(validarServico(dados({ precos: { [OB]: "-5" } }), s).join(" "), /oferta #9dfa19f3/);
});

function montar({ digitados, precos = PRECOS, comando, salvar, snapExtra } = {}) {
  const ouvintes = {}; const ordem = []; const chamadas = [];
  const snap = base(snapExtra);
  const formEl = {
    elements: { nome: { value: "Meditação" }, descricao: { value: "" }, modalidade: { value: "online" }, duracao: { value: "60" }, status: { value: "ativo" }, fixo: { checked: true } },
    querySelectorAll: (sel) => (sel.includes("preco") ? Object.entries(digitados || {}).map(([k, v]) => ({ dataset: { servPrecoCampo: k }, value: v })) : [{ value: "p1" }]),
  };
  const root = { innerHTML: "", addEventListener: (t, f) => { ouvintes[t] = f; }, removeEventListener() {}, querySelector: () => formEl };
  const operations = {
    snapshot: snap,
    command: async (...a) => { ordem.push("cmd"); if (comando) return comando(...a); return {}; },
    refresh: async () => { ordem.push("refresh"); },
  };
  const c = createServicosAtendimento({
    root, operations, carregarPrecos: async () => precos,
    salvarPreco: async (id, centavos) => { ordem.push("preco"); chamadas.push([id, centavos]); if (salvar) return salvar(id, centavos); return undefined; },
  });
  const editar = () => ouvintes.click({ target: { closest: (sel) => (sel.includes("data-serv-editar") ? { dataset: { servEditar: "d" } } : null) } });
  const salvarClick = () => ouvintes.click({ target: { closest: (sel) => (sel.includes("data-serv-salvar") ? {} : sel.includes("data-serv-form") ? formEl : null) } });
  return { c, root, ordem, chamadas, editar, salvarClick };
}
const aguardar = () => new Promise((r) => setTimeout(r, 0));
const rodar = async (opcoes) => { const t = montar(opcoes); await aguardar(); await t.editar(); await t.salvarClick(); return t; };

test("salvar: valor digitado na oferta SEM preco grava somente nela (nunca na R$ 150,00)", async () => {
  const t = await rodar({ digitados: { [OB]: "200,00" } });
  assert.deepEqual(t.chamadas, [[OB, 20000]]);
  assert.match(t.root.innerHTML, /Preço oficial salvo \(Online · Bia · oferta #9dfa19f3 R\$\s200,00\)/);
  t.c.destroy();
});

test("salvar: valor na oferta com R$ 150,00 grava nela; iguais ao atual e em branco nao chamam o servidor", async () => {
  const so = await rodar({ digitados: { [OA]: "180,00" } });
  assert.deepEqual(so.chamadas, [[OA, 18000]]);
  const igual = await rodar({ digitados: { [OA]: "150,00", [OB]: "" } });
  assert.deepEqual(igual.chamadas, []);
  assert.match(igual.root.innerHTML, /já era esse valor/);
  const misto = await rodar({ digitados: { [OA]: "150,00", [OB]: "200,00" } });
  assert.deepEqual(misto.chamadas, [[OB, 20000]], "so a oferta efetivamente modificada");
  so.c.destroy(); igual.c.destroy(); misto.c.destroy();
});

test("salvar: as duas ofertas alteradas geram duas chamadas, cada uma com o seu offering_id, depois do servico", async () => {
  const t = await rodar({ digitados: { [OA]: "180,00", [OB]: "200,00" } });
  assert.deepEqual(t.chamadas, [[OA, 18000], [OB, 20000]]);
  assert.ok(t.ordem.indexOf("preco") > t.ordem.lastIndexOf("cmd"));
  t.c.destroy();
});

test("falha parcial: uma oferta salva e outra recusada; o resultado vem por oferta e o estado real e recarregado", async () => {
  const t = await rodar({
    digitados: { [OA]: "180,00", [OB]: "200,00" },
    salvar: async (id) => { if (id === OB) throw new Error("A oferta nao possui profissional ativo e publicado."); },
  });
  assert.deepEqual(t.chamadas, [[OA, 18000], [OB, 20000]], "a falha de uma nao impede a outra");
  assert.match(t.root.innerHTML, /Preço oficial salvo \(Online · Ana · oferta #27cd4878 R\$\s180,00\)/);
  assert.match(t.root.innerHTML, /o preço NÃO foi salvo \(Online · Bia · oferta #9dfa19f3: A oferta nao possui profissional ativo e publicado\.\)/);
  assert.ok(t.ordem.lastIndexOf("refresh") > t.ordem.lastIndexOf("preco"), "recarrega ofertas e precos depois da falha");
  t.c.destroy();
});

test("salvar: valor zero ou invalido para antes de qualquer gravacao, citando a oferta", async () => {
  for (const ruim of ["0,00", "abc", "-5", "1000000,00"]) {
    const t = await rodar({ digitados: { [OB]: ruim } });
    assert.deepEqual(t.ordem, [], `nada gravado com "${ruim}"`);
    assert.match(t.root.innerHTML, /oferta #9dfa19f3/);
    t.c.destroy();
  }
});

test("salvar: chave que nao e oferta ativa deste servico NAO grava (oferta de outro servico, modalidade ambigua, inexistente)", async () => {
  for (const chave of ["of-outro", "online", "inexistente"]) {
    const t = await rodar({ digitados: { [chave]: "200,00" } });
    assert.deepEqual(t.chamadas, [], `nenhuma chamada para a chave ${chave}`);
    assert.match(t.root.innerHTML, /o preço NÃO foi salvo/);
    t.c.destroy();
  }
  const inativa = await rodar({ digitados: { [OB]: "200,00" }, snapExtra: { activity_offerings: base().activity_offerings.map((o) => (o.id === OB ? { ...o, active: false } : o)) } });
  assert.deepEqual(inativa.chamadas, [], "oferta que ficou inativa nao recebe preco");
  inativa.c.destroy();
});

test("layout: avisos e rotulos longos quebram linha dentro do quadro (320, 390, 768 e 1366 px)", () => {
  const css = readFileSync(new URL("../../outputs/css/admin.css", import.meta.url), "utf8");
  assert.match(css, /\.serv-precos-form[^{]*\{[^}]*overflow-wrap: anywhere/);
  assert.match(css, /\.serv-precos-form \.serv-aviso/);
});

test("protecoes: a RPC financeira nao muda e o servidor continua recebendo so offering_id, valor e p_active", () => {
  const entry = readFileSync(new URL("../../outputs/js/admin/admin-entry.js", import.meta.url), "utf8");
  assert.match(entry, /client\.rpc\("admin_set_appointment_service_price", \{ p_offering_id: ofertaId, p_amount_cents: centavos, p_active: true \}\)/);
  const serv = readFileSync(new URL("../../outputs/js/admin/servicos-atendimento.js", import.meta.url), "utf8");
  assert.doesNotMatch(serv, /PAGAMENTOS_PIX|admin_set_pay_|create_pix|asaas|payments_enabled|require_prepayment/i);
  const sql = readFileSync(new URL("../../supabase/migrations/202612010001_fin_ux01_preco_oferta_multiprofissional.sql", import.meta.url), "utf8");
  assert.match(sql, /admin_set_appointment_service_price/);
});
