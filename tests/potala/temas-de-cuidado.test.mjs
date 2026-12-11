import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const html = await readFile("outputs/temas.html", "utf8");
const css = await readFile("outputs/css/temas.css", "utf8");
const js = await readFile("outputs/js/temas/temas.js", "utf8");
const texto = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("a página tem cinco temas e a porta final para a Recepção", () => {
  const temas = [...html.matchAll(/data-tema="([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(temas, ["desacelerar", "perda-e-mudanca", "corpo", "autoconhecimento", "aprender-e-conviver"]);
  assert.match(html, /href="recepcao\.html#fale-conosco"/);
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
});

test("nenhuma promessa de resultado nem nome de doença", () => {
  assert.doesNotMatch(texto, /\b(cura|curar|curamos|tratamos|resolve|elimina|garantid[oa])\b/i);
  assert.doesNotMatch(texto, /ansiedade|depress|p[âa]nico|transtorno|luto|insônia|insonia/i);
});

test("traz o aviso de que não é diagnóstico nem substitui acompanhamento, e o caminho de urgência", () => {
  assert.match(texto, /não substituem o acompanhamento de um psicólogo, psiquiatra ou médico/);
  assert.match(texto, /CVV \(188/);
  assert.match(texto, /SAMU \(192\)/);
});

test("a página é indexável e Atendimentos tem uma única entrada para ela", async () => {
  assert.doesNotMatch(html, /name="robots"/);
  const atend = await readFile("outputs/atendimentos.html", "utf8");
  assert.equal((atend.match(/href="temas\.html"/g) || []).length, 1);
  assert.match(atend, /<details><summary>Quero começar pelo que estou vivendo\.<\/summary>/);
});

test("todo link interno aponta para uma página que existe", () => {
  const hrefs = [...html.matchAll(/<a [^>]*href="([^"#?]+\.html)(?:[?#][^"]*)?"/g)].map((m) => m[1]);
  assert.ok(hrefs.length >= 10);
  for (const href of new Set(hrefs)) assert.ok(existsSync(`outputs/${href}`), `${href} não existe`);
});

test("âncoras estáticas usadas existem na página de destino", async () => {
  const recepcao = await readFile("outputs/recepcao.html", "utf8");
  for (const id of ["aconselhamento-holistico", "fale-conosco"]) assert.match(recepcao, new RegExp(`id="${id}"`), id);
  const atend = await readFile("outputs/atendimentos.html", "utf8");
  assert.match(atend, /id="explorar-atendimentos"/);
});

test("assets referenciados existem e o módulo só monta o cabeçalho, sem innerHTML", () => {
  for (const f of ["outputs/css/temas.css", "outputs/js/temas/temas.js", "outputs/media/home-travessia.webp"]) assert.ok(existsSync(f), f);
  assert.match(js, /mountPortalHeader/);
  assert.doesNotMatch(js, /innerHTML|fetch\(|supabase/i);
});

test("CSS escopado em .temas-page e respeita movimento reduzido", () => {
  const seletores = css.replace(/\/\*[\s\S]*?\*\//g, "").split("{").slice(0, -1).map((b) => b.split("}").pop().trim()).filter((s) => s && !s.startsWith("@"));
  for (const sel of seletores) for (const parte of sel.split(",")) assert.match(parte.trim(), /^\.temas-page\b/, parte);
  assert.match(css, /prefers-reduced-motion/);
});
