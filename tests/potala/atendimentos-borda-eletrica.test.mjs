import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ler = (caminho) => readFileSync(new URL(`../../outputs/${caminho}`, import.meta.url), "utf8");
const html = ler("atendimentos.html");
const montador = ler("js/atendimentos/borda-busca.js");
const motor = ler("js/atendimentos/electric-border.js");
const css = ler("css/atendimentos-borda.css");

test("a borda elétrica é carregada e o HTML original do bloco de busca fica intacto", () => {
  assert.match(html, /css\/atendimentos-borda\.css/);
  assert.match(html, /js\/atendimentos\/borda-busca\.js/);
  for (const trecho of ["data-care-directory-search", 'id="care-directory-query"', "data-care-reset", "data-care-directory-status"]) {
    assert.ok(html.includes(trecho), trecho);
  }
  assert.doesNotMatch(html, /care-busca-eletrica/);
});

test("o montador só move o bloco e volta ao original em caso de erro", () => {
  assert.match(montador, /moldura\.before\(busca\)/);
  assert.match(montador, /attributeFilter: \["hidden"\]/);
  assert.match(montador, /try \{\s*montar\(\);\s*\} catch/);
});

test("o motor é JavaScript puro, respeita movimento reduzido e limpa seus ouvintes", () => {
  const codigo = motor.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(codigo, /from ["']react["']|useRef|useEffect|useState/);
  assert.match(motor, /prefers-reduced-motion: reduce/);
  for (const evento of ["pointermove", "pointerdown", "visibilitychange", "webglcontextlost"]) {
    assert.match(motor, new RegExp(`removeEventListener\\(['"]${evento}['"]`), evento);
  }
  assert.match(motor, /export function iniciarBordaEletrica/);
});

test("o estilo fica escopado no bloco de busca", () => {
  const seletores = css.replace(/\/\*[\s\S]*?\*\//g, "").match(/^[^{}@][^{}]*(?=\{)/gm) ?? [];
  for (const s of seletores.filter((x) => !x.trim().startsWith("@"))) {
    for (const parte of s.split(",")) assert.match(parte.trim(), /^(#explorar-atendimentos|\.care-busca-eletrica)/, parte);
  }
});
