import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const pageUrl = new URL("../../outputs/atendimentos.html", import.meta.url);
const styleUrl = new URL("../../outputs/css/atendimentos.css", import.meta.url);
const redesignUrl = new URL("../../outputs/css/atendimentos-redesign.css", import.meta.url);
const atlasUrl = new URL("../../outputs/css/atendimentos-atlas.css", import.meta.url);
const capaDesktop = new URL("../../outputs/media/atendimentos-portal.webp", import.meta.url);
const capaMobile = new URL("../../outputs/media/atendimentos-portal-mobile.webp", import.meta.url);
const videoUrl = new URL("../../outputs/media/atendimentos-hero.mp4", import.meta.url);

test("Atendimentos abre com imagem priorizada e recorte próprio no celular", async () => {
  const html = await readFile(pageUrl, "utf8");
  const hero = html.match(/<section class="care-hero atlas-hero"[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.match(html, /<link rel="preload" as="image" href="media\/atendimentos-portal\.webp" media="\(min-width: 681px\)"/);
  assert.match(html, /<link rel="preload" as="image" href="media\/atendimentos-portal-mobile\.webp" media="\(max-width: 680px\)"/);
  assert.match(hero, /<picture class="atlas-hero__media"/);
  assert.match(hero, /srcset="media\/atendimentos-portal-mobile\.webp"/);
  assert.match(hero, /fetchpriority="high"/);
  assert.match(hero, /<h1[^>]*>Atendimentos<\/h1>/);
  assert.match(hero, /href="#caminhos">Encontrar meu caminho/);
  assert.doesNotMatch(hero, /<video/);
});

test("o guia mostra as quatro intenções no HTML e a cena de acolhimento depende de um comando de reprodução", async () => {
  const html = await readFile(pageUrl, "utf8");
  const guia = html.match(/id="caminhos"[\s\S]*?<\/section>/)?.[0] ?? "";
  const caminhos = [...guia.matchAll(/<article class="atlas-scene" id="([^"]+)"/g)].map(([, id]) => id);
  assert.deepEqual(caminhos, ["caminho-escuta", "caminho-corpo", "caminho-presenca", "caminho-simbolos"]);
  for (const id of caminhos) assert.ok(guia.includes(`href="#${id}"`));
  assert.ok(html.indexOf('id="caminhos"') < html.indexOf('id="orientacao"'));
  assert.match(html, /<video aria-hidden="true" muted playsinline loop preload="none" poster="media\/atendimentos-hero\.webp" data-src="media\/atendimentos-hero\.mp4">/);
  assert.match(html, /<button type="button" hidden data-atlas-play>/);
});

test("a página orienta antes de apresentar possibilidades de atendimento", async () => {
  const html = await readFile(pageUrl, "utf8");

  assert.match(html, /id="orientacao"/);
  assert.match(html, /Compreender vem antes de escolher/i);
  assert.match(html, /id="possibilidades"/);
  assert.match(html, /mais de 150/i);
  assert.match(html, /id="oraculos"/);
  assert.match(html, /id="acesso"/);
  assert.match(html, /presencial e online/i);
  assert.match(html, /atendimento solidário/i);
  assert.match(html, /href="travessia\.html"[^>]*>Voltar à travessia/i);
});

test("a composição encaixa os módulos em coluna no celular e respeita movimento reduzido", async () => {
  const css = await readFile(atlasUrl, "utf8");
  assert.match(css, /\.atlas-hero__inner\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:/s);
  assert.match(css, /@media\s*\(max-width:\s*920px\)[\s\S]*?\.atlas-hero__inner\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
  assert.match(css, /@media\s*\(max-width:\s*680px\)[\s\S]*?\.atlas-astro-guide\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.atlas-hero__media img\s*\{ transform: none; \}/s);
});

test("o Atlas tem capas responsivas compactas e vídeo sob demanda", async () => {
  const desktop = await sharp(fileURLToPath(capaDesktop)).metadata();
  const mobile = await sharp(fileURLToPath(capaMobile)).metadata();
  assert.ok(desktop.width >= 1500);
  assert.ok(mobile.width < desktop.width);
  assert.ok((await stat(capaDesktop)).size < 300 * 1024);
  assert.ok((await stat(capaMobile)).size < 150 * 1024);
  assert.ok((await stat(videoUrl)).size < 350 * 1024);
});

test("navegação de Atendimentos tem alvos de ~44px e o retorno vai para a Travessia", async () => {
  const html = await readFile(pageUrl, "utf8");
  const css = (await readFile(styleUrl, "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
  const redesign = (await readFile(redesignUrl, "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");

  assert.match(html, /<a href="travessia\.html">Voltar à travessia<\/a>/);
  assert.doesNotMatch(html, /href="transcendido\.html"/, "o rodapé não deve voltar para a Home");
  assert.match(css, /\.care-footer a\s*\{[^}]*min-height:\s*44px/);
  assert.match(redesign, /\[data-section="atendimentos"\] \.portal-header__brand\s*\{[^}]*min-height:\s*44px/);
  assert.match(redesign, /\[data-section="atendimentos"\] \.portal-header__nav a\s*\{[^}]*padding-block:\s*16px/);
});

test("cabeçalho: o link Travessia de Atendimentos vai a travessia.html e a marca também leva à Travessia", async () => {
  const { mountPortalHeader } = await import("../../outputs/js/shared/portal-header.js");
  const montar = (opcoes) => {
    let header = null;
    mountPortalHeader({ ...opcoes, documentRef: { querySelector: () => null, createElement: () => ({}), body: { prepend: (h) => { header = h; } } } });
    return header.innerHTML;
  };
  const atendimentos = montar({ current: "atendimentos", travessiaHref: "travessia.html" });
  assert.match(atendimentos, /class="portal-header__brand" href="travessia\.html"/);
  assert.match(atendimentos, /<a href="travessia\.html">Travessia<\/a>/);

  // as outras páginas não mudam: sem a opção, o padrão também é a Travessia
  const padrao = montar({ current: "cursos" });
  assert.match(padrao, /<a href="travessia\.html">Travessia<\/a>/);

  // e só Atendimentos passa a opção
  const secoes = await readFile(new URL("../../outputs/js/secoes.js", import.meta.url), "utf8");
  assert.match(secoes, /mountPortalHeader\(\{ current, \.\.\.\(current === "atendimentos" \? \{ travessiaHref: "travessia\.html" \} : \{\}\) \}\)/);
});
