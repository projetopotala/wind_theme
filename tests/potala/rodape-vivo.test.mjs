import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import {
  CONTATO, RODAPES_CONHECIDOS, aplicarPreferencias, classesDasPreferencias,
  linkDoEmail, linkDoMapa, linkDoWhatsapp, montarRodapeVivo, normalizarPreferencias,
} from "../../outputs/js/shared/rodape-vivo.js";

const fonte = await readFile("outputs/js/shared/rodape-vivo.js", "utf8");
const css = await readFile("outputs/css/rodape-vivo.css", "utf8");
const secoes = await readFile("outputs/js/secoes.js", "utf8");

test("preferências: valores inválidos voltam ao padrão e só quatro opções existem", () => {
  assert.deepEqual(normalizarPreferencias(null), { texto: 0, links: false, movimento: false, contraste: false });
  assert.deepEqual(normalizarPreferencias({ texto: 9, links: "sim", movimento: 1, contraste: "sim" }), { texto: 0, links: false, movimento: false, contraste: false });
  assert.deepEqual(normalizarPreferencias({ texto: 2, links: true, movimento: true, contraste: true }), { texto: 2, links: true, movimento: true, contraste: true });
  assert.deepEqual(classesDasPreferencias({ texto: 1, links: true, movimento: true, contraste: true }), ["rv-texto-1", "rv-links", "rv-sem-movimento", "rv-contraste"]);
  assert.deepEqual(classesDasPreferencias({}), []);
});

test("aplicarPreferencias troca as classes sem deixar sobras", () => {
  const classes = new Set(["js", "rv-texto-2"]);
  const doc = { documentElement: { classList: { remove: (...n) => n.forEach((c) => classes.delete(c)), add: (...n) => n.forEach((c) => classes.add(c)) } } };
  aplicarPreferencias(doc, { texto: 1, links: true });
  assert.deepEqual([...classes].sort(), ["js", "rv-links", "rv-texto-1"]);
  aplicarPreferencias(doc, {});
  assert.deepEqual([...classes], ["js"]);
});

test("contato e links: dados do Instituto e mensagens só abrem e-mail/WhatsApp/mapa", () => {
  assert.equal(CONTATO.email, "contato@institutopotala.com");
  assert.equal(linkDoEmail("Dúvida ou sugestão"), "mailto:contato@institutopotala.com?subject=D%C3%BAvida%20ou%20sugest%C3%A3o");
  assert.match(linkDoWhatsapp("Olá!"), /^https:\/\/wa\.me\/5519997766131\?text=Ol%C3%A1!$/);
  assert.match(linkDoMapa(), /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=Rua%2024%20de%20Maio/);
  assert.equal(CONTATO.telefoneLink, "tel:+551938346147");
});

test("sem rodapé conhecido, nada é montado (só as preferências são aplicadas)", () => {
  const classes = new Set();
  const doc = {
    documentElement: { classList: { remove() {}, add: (...n) => n.forEach((c) => classes.add(c)) } },
    querySelector: () => null,
  };
  const storage = { getItem: () => JSON.stringify({ texto: 1 }), setItem() {} };
  assert.equal(montarRodapeVivo({ doc, storage }), null);
  assert.deepEqual([...classes], ["rv-texto-1"]);
});

test("módulo: sem banco, sem innerHTML, sem rede, e só grava a preferência de leitura", () => {
  assert.doesNotMatch(fonte, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
  assert.doesNotMatch(fonte, /fetch\(|supabase|XMLHttpRequest|sendBeacon|\.rpc\(/i);
  assert.equal((fonte.match(/setItem\(/g) || []).length, 1);
  assert.match(fonte, /rel = "noopener noreferrer"/);
});

test("CSS: tudo escopado em .rodape-vivo ou em html.rv-*", () => {
  const seletores = css.replace(/\/\*[\s\S]*?\*\//g, "").split("{").slice(0, -1).map((b) => b.split("}").pop().trim()).filter((s) => s && !s.startsWith("@"));
  assert.ok(seletores.length > 10);
  for (const sel of seletores) for (const parte of sel.split(",")) assert.match(parte.trim(), /^(\.rodape-vivo|html\.rv-)/, parte);
});

test("ligação: um único ponto em secoes.js, com tratamento de falha", () => {
  assert.equal((secoes.match(/rodape-vivo\.js/g) || []).length, 1);
  assert.match(secoes, /import\("\.\/shared\/rodape-vivo\.js"\)[\s\S]{0,160}\.catch\(/);
});

test("páginas existentes não foram alteradas: rodapés conhecidos continuam estáticos e sem faixa embutida", async () => {
  const arquivos = (await readdir("outputs")).filter((n) => n.endsWith(".html"));
  const classes = RODAPES_CONHECIDOS.split(",").map((s) => s.trim().slice(1));
  let achados = 0;
  for (const nome of arquivos) {
    const html = await readFile(`outputs/${nome}`, "utf8");
    assert.doesNotMatch(html, /rodape-vivo/, nome);
    if (classes.some((c) => html.includes(`class="${c}`))) achados += 1;
  }
  assert.ok(achados >= 15, `esperava ao menos 15 páginas com rodapé conhecido, achei ${achados}`);
});
