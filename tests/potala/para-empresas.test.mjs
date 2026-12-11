import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const html = await readFile("outputs/para-empresas.html", "utf8");
const css = await readFile("outputs/css/para-empresas.css", "utf8");
const js = await readFile("outputs/js/para-empresas/para-empresas.js", "utf8");
const texto = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("a página tem um único h1 e os três canais de contato do Instituto", () => {
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
  assert.match(html, /href="https:\/\/wa\.me\/5519997766131\?text=[^"]+"/);
  assert.match(html, /href="mailto:contato@institutopotala\.com/);
  assert.match(html, /href="tel:\+551938346147"/);
});

test("não promete resultado, não traz preço nem pacote fechado", () => {
  assert.doesNotMatch(texto, /\b(cura|curar|curamos|tratamos|resolve|elimina|garantid[oa])\b/i);
  assert.doesNotMatch(texto, /R\$\s?\d|\bdesconto\b|\bpromo[cç][aã]o\b/i);
  assert.match(texto, /não apresenta pacotes, valores nem resultados garantidos/);
  assert.match(texto, /não substituem programas de saúde e segurança do trabalho/);
});

test("a página é indexável, tem uma única entrada no Rodapé Vivo e links externos têm noopener", async () => {
  assert.doesNotMatch(html, /name="robots"/);
  const rodape = await readFile("outputs/js/shared/rodape-vivo.js", "utf8");
  assert.equal((rodape.match(/"para-empresas\.html"/g) || []).length, 1);
  for (const m of html.matchAll(/<a [^>]*target="_blank"[^>]*>/g)) assert.match(m[0], /rel="noopener noreferrer"/);
});

test("todo link interno aponta para uma página que existe", () => {
  const hrefs = [...html.matchAll(/<a [^>]*href="([^"#?:]+\.html)(?:[?#][^"]*)?"/g)].map((m) => m[1]);
  assert.ok(hrefs.length >= 5);
  for (const href of new Set(hrefs)) assert.ok(existsSync(`outputs/${href}`), `${href} não existe`);
});

test("assets referenciados existem e o módulo só monta o cabeçalho, sem innerHTML", () => {
  for (const f of ["outputs/css/para-empresas.css", "outputs/js/para-empresas/para-empresas.js", "outputs/media/home-travessia.webp"]) assert.ok(existsSync(f), f);
  assert.match(js, /mountPortalHeader/);
  assert.doesNotMatch(js, /innerHTML|fetch\(|supabase/i);
});

test("CSS escopado em .empresas-page", () => {
  const seletores = css.replace(/\/\*[\s\S]*?\*\//g, "").split("{").slice(0, -1).map((b) => b.split("}").pop().trim()).filter((s) => s && !s.startsWith("@"));
  for (const sel of seletores) for (const parte of sel.split(",")) assert.match(parte.trim(), /^\.empresas-page\b/, parte);
});
