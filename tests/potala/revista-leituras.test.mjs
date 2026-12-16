import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const html = await readFile("outputs/revista.html", "utf8");
const css = await readFile("outputs/css/revista-leituras.css", "utf8");
const cards = ["card-musica", "card-longevidade", "card-calor-sono", "card-cultura"];
const detalhes = [...html.matchAll(/<details class="magazine-leitura">[\s\S]*?<\/details>/g)].map((m) => m[0]);
const texto = detalhes.join(" ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("cada um dos quatro cartões abre a sua leitura no próprio cartão", () => {
  assert.equal(detalhes.length, 4);
  for (const id of cards) {
    const ini = html.indexOf(`<article id="${id}"`);
    assert.ok(ini > 0, `cartão ${id} sem id`);
    const fim = html.indexOf("</article>", ini);
    assert.ok(html.slice(ini, fim).includes('<details class="magazine-leitura">'), `${id} sem leitura`);
  }
  for (const d of detalhes) assert.equal((d.match(/<p[ >]/g) || []).length, 4);
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
});

test("os destaques da abertura apontam para as publicações da Revista", () => {
  const galeria = html.match(/<section class="revista-capas"[\s\S]*?<\/section>/)?.[0] || "";
  const alvos = [...galeria.matchAll(/class="capa-pauta" href="#([\w-]+)"/g)].map((m) => m[1]);
  assert.ok(alvos.length >= 3);
  for (const id of alvos) assert.match(html, new RegExp(`id="${id}" data-acervo-item`));
});

test("as publicações e as capas antecedem os ensaios autorais e o rodapé", () => {
  assert.doesNotMatch(html, /magazine-leituras/);
  const main = html.slice(html.indexOf('id="conteudo"'), html.indexOf("</main>"));
  const filhos = [...main.matchAll(/^ {4}<(header|section|footer)\b[^>]*>/gm)]
    .map(([abertura, tipo]) => abertura.match(/ id="([^"]+)"/)?.[1] || tipo);
  assert.deepEqual(filhos, ["header", "capas", "publicacoes", "pautas", "aprendizado", "footer"]);
});

test("a leitura entra depois do <small> do cartão, sem deslocar h3 e p que o editor do site usa", () => {
  for (const id of cards) {
    const ini = html.indexOf(`<article id="${id}"`);
    const bloco = html.slice(ini, html.indexOf("</article>", ini));
    const div = bloco.slice(bloco.indexOf("<div><span>"));
    assert.match(div, /^<div><span>[^<]+<\/span><h3>[^<]+<\/h3><p>[^<]+<\/p><small>[^<]+<\/small>/);
  }
});

test("sem números, estudos, promessas, doenças ou autoria inventada", () => {
  assert.doesNotMatch(texto, /\d+\s?%|\bsegundo (estudo|pesquisa)|cientistas|estudos (mostram|comprovam)|comprovad/i);
  assert.doesNotMatch(texto, /\b(cura|curar|curamos|garantid[oa]|garantimos|trata(r|mento) )/i);
  assert.doesNotMatch(texto, /ansiedade|depress|p[âa]nico|transtorno|ins[ôo]nia|alzheimer|demência/i);
  assert.match(texto, /não substitui orientação profissional/);
  assert.match(texto, /não uma orientação de saúde/);
});

test("todo link interno das leituras aponta para uma página que existe", () => {
  const hrefs = [...texto.length ? detalhes.join(" ").matchAll(/href="([^"#?:]+\.html)(?:[?#][^"]*)?"/g) : []].map((m) => m[1]);
  assert.ok(hrefs.length >= 2);
  for (const href of new Set(hrefs)) assert.ok(existsSync(`outputs/${href}`), `${href} não existe`);
});

test("CSS escopado nas leituras e carregado pela página", () => {
  assert.match(html, /href="css\/revista-leituras\.css"/);
  const seletores = css.replace(/\/\*[\s\S]*?\*\//g, "").split("{").slice(0, -1).map((b) => b.split("}").pop().trim()).filter((s) => s && !s.startsWith("@"));
  for (const sel of seletores) for (const parte of sel.split(",")) assert.match(parte.trim(), /^\.magazine-(leitura\b|grid article:has\(\.magazine-leitura)/, parte);
});
