import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  CONTRASTE_NORMAL,
  CONTRASTE_GRANDE,
  lerCor,
  luminancia,
  razao,
  minimoPara,
  corAjustada,
} from "../../outputs/js/shared/contraste-reforcado.js";

const fonte = await readFile("outputs/js/shared/contraste-reforcado.js", "utf8");
const cabecalho = await readFile("outputs/css/cabecalho-sobre-foto.css", "utf8");

test("limites seguem o nível AAA: 7:1 para texto comum e 4,5:1 para texto grande", () => {
  assert.equal(CONTRASTE_NORMAL, 7);
  assert.equal(CONTRASTE_GRANDE, 4.5);
  assert.equal(minimoPara({ tamanhoPx: 16, peso: 400 }), 7);
  assert.equal(minimoPara({ tamanhoPx: 24, peso: 400 }), 4.5);
  assert.equal(minimoPara({ tamanhoPx: 19, peso: 700 }), 4.5);
  assert.equal(minimoPara({ tamanhoPx: 19, peso: 400 }), 7);
});

test("razão de contraste: preto sobre branco é 21 e cores iguais dão 1", () => {
  const preto = lerCor("rgb(0, 0, 0)");
  const branco = lerCor("rgb(255, 255, 255)");
  assert.ok(Math.abs(razao(preto, branco) - 21) < 0.01);
  assert.ok(Math.abs(razao(branco, branco) - 1) < 0.001);
  assert.ok(luminancia(branco) > luminancia(preto));
});

test("dourado claro sobre creme é escurecido até o mínimo, mantendo o tom", () => {
  const frente = lerCor("rgb(185, 143, 87)");
  const fundo = lerCor("rgb(240, 228, 212)");
  assert.ok(razao(frente, fundo) < 4.5);
  const nova = corAjustada(frente, fundo, 7, 1);
  assert.ok(nova, "deveria ajustar");
  const { r, g, b } = nova;
  assert.ok(razao({ r, g, b, a: 1 }, fundo) >= 7 - 0.05);
  assert.ok(r >= g && g >= b, "continua dourado/marrom, sem virar cinza ou outra cor");
});

test("texto claro sobre fundo escuro é clareado, não escurecido", () => {
  const frente = lerCor("rgb(120, 110, 100)");
  const fundo = lerCor("rgb(30, 25, 20)");
  const nova = corAjustada(frente, fundo, 7, 1);
  assert.ok(nova);
  assert.ok(nova.r > 120);
});

test("cor que já atende não é mexida", () => {
  const frente = lerCor("rgb(30, 20, 15)");
  const fundo = lerCor("rgb(240, 228, 212)");
  assert.equal(corAjustada(frente, fundo, 7, 1), null);
});

test("o módulo só mexe em cor e guarda o original; nada de rede, armazenamento ou HTML injetado", () => {
  assert.doesNotMatch(fonte, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(fonte, /fetch\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|cookie/);
  assert.match(fonte, /data-rv-cor/);
  assert.match(fonte, /restaurarContraste/);
  assert.match(fonte, /MutationObserver/);
});

test("cabeçalho claro de Temas e Para empresas fica escopado por página", () => {
  const seletores = cabecalho.replace(/\/\*[\s\S]*?\*\//g, "").split("{").slice(0, -1).map((b) => b.split("}").pop().trim()).filter(Boolean);
  assert.ok(seletores.length > 0);
  for (const sel of seletores) for (const parte of sel.split(",")) assert.match(parte.trim(), /^body\[data-section="(temas|para-empresas)"\]/, parte);
});

test("as duas páginas carregam o cabeçalho claro", async () => {
  for (const pagina of ["temas.html", "para-empresas.html"]) {
    const html = await readFile(`outputs/${pagina}`, "utf8");
    assert.match(html, /css\/cabecalho-sobre-foto\.css/, pagina);
  }
});
