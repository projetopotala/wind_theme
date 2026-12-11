import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ler = (caminho) => readFileSync(new URL(`../../outputs/${caminho}`, import.meta.url), "utf8");
const html = ler("atendimentos.html");
const montador = ler("js/atendimentos/descoberta-bento.js");
const motor = ler("js/atendimentos/bento.js");
const css = ler("css/atendimentos-bento.css");

test("a grade bento é carregada pela página e o HTML original da abertura fica intacto", () => {
  assert.match(html, /css\/atendimentos-bento\.css/);
  assert.match(html, /js\/atendimentos\/descoberta-bento\.js/);
  for (const trecho of [
    'class="care-diretorio-intro"',
    'id="diretorio-titulo"',
    'class="care-diretorio-entradas"',
    'class="care-descoberta-publicada"',
    "data-care-directory-search",
  ]) assert.ok(html.includes(trecho), trecho);
  for (const href of ['href="#tecnicas"', 'href="#lista-oraculos"', 'href="#astrologias"', 'href="#catalogo"']) {
    assert.ok(html.includes(href), href);
  }
});

test("o montador valida tudo antes de mover elementos e cai de volta no HTML original em caso de erro", () => {
  assert.match(montador, /caminhos\.length !== 4/);
  assert.match(montador, /leituras\.every/);
  assert.ok(montador.indexOf("leituras.every") < montador.indexOf("intro.before(raiz)"));
  assert.match(montador, /try \{\s*montar\(\);\s*\} catch/);
  const semComentarios = (montador + motor).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(semComentarios, /from ["']react["']|\bReact\b/);
});

test("o motor respeita movimento reduzido e limpa seus ouvintes", () => {
  assert.match(motor, /prefers-reduced-motion: reduce/);
  for (const evento of ["pointermove", "pointerdown", "pointerup", "pointercancel", "scroll", "resize", "pointerout", "click"]) {
    assert.match(motor, new RegExp(`removeEventListener\\("${evento}"|removeEventListener\\('${evento}'`), evento);
  }
});

test("o estilo fica escopado em .care-bento e é responsivo", () => {
  const seletores = css.replace(/\/\*[\s\S]*?\*\//g, "").match(/^[^{}@][^{}]*(?=\{)/gm) ?? [];
  for (const s of seletores.filter((x) => !x.trim().startsWith("@"))) {
    for (const parte of s.split(",")) assert.match(parte.trim(), /^(\.care-bento|a\.care-bento__card)/, parte);
  }
  assert.match(css, /max-width: 899px/);
  assert.match(css, /max-width: 559px/);
  assert.match(css, /prefers-reduced-motion/);
});
