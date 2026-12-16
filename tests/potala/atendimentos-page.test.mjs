import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const pageUrl = new URL("../../outputs/atendimentos.html", import.meta.url);
const styleUrl = new URL("../../outputs/css/atendimentos.css", import.meta.url);
const redesignUrl = new URL("../../outputs/css/atendimentos-redesign.css", import.meta.url);
const atlasUrl = new URL("../../outputs/css/atendimentos-atlas.css", import.meta.url);
const editorial = new URL("../../outputs/media/atendimentos-editorial/", import.meta.url);
const aberturaUrl = new URL("../../outputs/css/atendimentos-percurso.css", import.meta.url);
const videoUrl = new URL("../../outputs/media/atendimentos-hero.mp4", import.meta.url);

test("a chegada oferece três caminhos navegáveis desde o HTML e só prioriza a cena inicial", async () => {
  const html = await readFile(pageUrl, "utf8");
  const hero = html.split('id="inicio"')[1].split("</section>")[0];
  assert.match(hero, /<h1[^>]*>[\s\S]*Atendimentos/);
  for (const id of ["orientacao", "lista-oraculos", "ceu-de-agora"]) {
    assert.ok(hero.includes(`href="#${id}"`));
    assert.ok(html.includes(`id="${id}"`));
  }
  assert.equal(html.match(/fetchpriority="high"/g)?.length, 1);
  assert.ok(html.includes("percurso__paisagem"));
  assert.ok(hero.includes('href="/meu-potala/atendimentos"'));
  assert.ok(html.includes("praca-continua-mobile.webp"));
  assert.doesNotMatch(html, /media\/atendimentos-portal/);
});

test("o guia mostra as cinco intenções no HTML e a cena de acolhimento depende de um comando de reprodução", async () => {
  const html = await readFile(pageUrl, "utf8");
  const guia = html.match(/id="caminhos"[\s\S]*?<\/section>/)?.[0] ?? "";
  const caminhos = [...guia.matchAll(/<article class="atlas-scene" id="([^"]+)"/g)].map(([, id]) => id);
  assert.deepEqual(caminhos, ["caminho-escuta", "caminho-corpo", "caminho-carreira", "caminho-presenca", "caminho-simbolos"]);
  for (const id of caminhos) assert.ok(guia.includes(`href="#${id}"`));
  assert.ok(html.indexOf('id="caminhos"') < html.indexOf('id="orientacao"'));
  assert.match(html, /<video aria-hidden="true" muted playsinline loop preload="none" poster="media\/atendimentos-hero\.webp" data-src="media\/atendimentos-hero\.mp4">/);
  assert.match(html, /<button type="button" hidden data-atlas-play>/);
});

test("a página orienta antes de apresentar possibilidades de atendimento", async () => {
  const html = await readFile(pageUrl, "utf8");

  assert.match(html, /id="orientacao"/);
  assert.match(html, /id="orientation-title">Antes de começar<\/h2>/);
  assert.match(html, /id="possibilidades"/);
  assert.match(html, /nove famílias de técnicas/i);
  assert.match(html, /id="oraculos"/);
  assert.match(html, /id="acesso"/);
  assert.match(html, /presencial e online/i);
  assert.match(html, /atendimento solidário/i);
  assert.match(html, /href="travessia\.html"[^>]*>Voltar à travessia/i);
});

test("a composição encaixa os módulos em coluna no celular e respeita movimento reduzido", async () => {
  const css = await readFile(atlasUrl, "utf8");
  const abertura = await readFile(aberturaUrl, "utf8");
  assert.match(abertura, /@media\s*\(max-width:\s*720px\)/);
  assert.match(abertura, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /\.atlas-astro-guide/);
});

test("as três cenas têm fotografias responsivas compactas e o vídeo é opcional", async () => {
  for (const [nome, largura] of [["praca-continua", 1024], ["praca-continua-mobile", 720], ["conchas", 640]]) {
    const arquivo = new URL(nome + ".webp", editorial);
    assert.equal((await sharp(fileURLToPath(arquivo)).metadata()).width, largura);
    assert.ok((await stat(arquivo)).size < 400 * 1024);
  }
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
