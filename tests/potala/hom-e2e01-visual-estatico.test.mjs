import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/*
 * HOM-E2E-01 §9 | As duas queixas visuais concretas eram AUSENCIA DE DECLARACAO no CSS, e isso se
 * verifica por leitura — sem navegador e sem afirmar nada sobre renderizacao:
 *   1) os campos da Central declaravam apenas tamanho, entao o navegador desenhava o controle claro
 *      (inputs brancos) e o seletor de data/hora nativo claro sobre o tema escuro;
 *   2) os botoes do catalogo de cursos declaravam apenas tamanho e fonte, entao vinham com a aparencia
 *      nativa (cinza, quadrada) em vez da identidade do Potala.
 * A homologacao visual propriamente dita (V01-V03, overflow nas cinco larguras) exige navegador e
 * continua BLOCKED; este teste so impede a volta das duas regressoes.
 */
const css = (f) => readFileSync(new URL(`../../outputs/css/${f}`, import.meta.url), "utf8");
const bloco = (texto, seletor) => {
  const i = texto.indexOf(seletor);
  assert.notEqual(i, -1, `seletor ausente: ${seletor}`);
  return texto.slice(i, texto.indexOf("}", i) + 1);
};

test("Central: os controles declaram cor e color-scheme, nao so tamanho", () => {
  const t = css("admin-painel.css");
  /* color-scheme resolve os controles NATIVOS, inclusive date e time, que o curso usa. */
  assert.match(bloco(t, ".admin{"), /color-scheme\s*:\s*dark/, "sem color-scheme o seletor de data vem claro");
  const campos = bloco(t, '.admin :is(input,select,textarea):not([type="checkbox"]):not([type="radio"])');
  for (const prop of ["color", "background", "border"]) {
    assert.match(campos, new RegExp(`${prop}\\s*:`), `campo sem ${prop}: o navegador aplica o padrao claro`);
  }
  /* Foco visivel: acessibilidade nao pode depender do contorno padrao sobre fundo escuro. */
  assert.match(t, /\.admin :is\(input,select,textarea\):focus-visible\{[^}]*outline\s*:/, "sem foco visivel proprio");
  assert.match(t, /::placeholder\{[^}]*opacity/, "placeholder sem contraste controlado");
});

test("catalogo de cursos: os botoes saem da aparencia nativa, na linguagem do tema", () => {
  const t = css("catalogo-publico.css");
  const b = bloco(t, ".cp-interesse{");
  for (const prop of ["background", "border", "border-radius"]) {
    assert.match(b, new RegExp(`${prop}\\s*:`), `botao sem ${prop}: fica com a aparencia nativa`);
  }
  assert.match(b, /color\s*:\s*inherit/, "o botao precisa herdar a cor do tema");
  /* Sem cor fora do tema: a identidade vem de color-mix sobre currentColor, como os cartoes. */
  assert.match(b, /color-mix\(in srgb,currentColor/, "deve usar a mesma linguagem dos cartoes");
  assert.doesNotMatch(b, /#[0-9a-f]{3,8}\b/i, "nenhuma cor literal nova no botao");
  /* Estados que faltavam: foco, hover e desabilitado. */
  assert.match(t, /\.cp-interesse:hover,\.cp-interesse:focus-visible\{/, "sem estado de foco/hover");
  assert.match(t, /\.cp-interesse:disabled\{/, "sem estado desabilitado");
  /* A acao principal se distingue sem sair do tema. */
  assert.match(bloco(t, ".cp-inscrever{"), /color-mix\(in srgb,currentColor/);
});

test("alvos de toque dos botoes corrigidos seguem acessiveis", () => {
  assert.match(bloco(css("catalogo-publico.css"), ".cp-interesse{"), /min-height\s*:\s*2\.75rem/, "44px de alvo de toque");
  assert.match(bloco(css("admin-painel.css"), ".pg-config-item input{"), /min-height\s*:\s*44px/);
});
