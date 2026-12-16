import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const pageUrl = new URL("../../outputs/atendimentos.html", import.meta.url);
const styleUrl = new URL("../../outputs/css/atendimentos2.css", import.meta.url);
const editorial = new URL("../../outputs/media/atendimentos2/", import.meta.url);
const videoUrl = new URL("../../outputs/media/atendimentos-hero.mp4", import.meta.url);

test("a abertura imersiva é a página oficial e a prévia redireciona preservando os links", async () => {
  const html = await readFile(pageUrl, "utf8");
  const hero = html.split('id="inicio"')[1].split("</section>")[0];
  const previa = await readFile(new URL("../../outputs/atendimentos2.html", import.meta.url), "utf8");
  assert.match(hero, /<h1 id="inicio-titulo">Todo cuidado/);
  for (const id of ["caminhos", "recepcao", "astrologias", "leituras"]) {
    assert.ok(hero.includes(`href="#${id}"`));
    assert.ok(html.includes(`id="${id}"`));
  }
  assert.equal(html.match(/fetchpriority="high"/g)?.length, 1);
  assert.match(hero, /media\/atendimentos2\/abertura-mobile\.webp/);
  assert.match(previa, /rel="canonical" href="atendimentos\.html"/);
  assert.match(previa, /location\.replace\("atendimentos\.html" \+ location\.search \+ location\.hash\)/);
  assert.doesNotMatch(previa, /js\/atendimentos2\/pagina\.js/);
});

test("a Praça oferece cinco intenções e o vídeo depende de uma ação de reprodução", async () => {
  const html = await readFile(pageUrl, "utf8");
  const guia = html.match(/id="caminhos"[\s\S]*?<\/section>/)?.[0] ?? "";
  const caminhos = [...guia.matchAll(/<article class="p2-praca-scene" id="([^"]+)"/g)].map(([, id]) => id);
  assert.deepEqual(caminhos, ["caminho-escuta", "caminho-corpo", "caminho-carreira", "caminho-presenca", "caminho-simbolos"]);
  for (const id of caminhos) assert.ok(guia.includes(`aria-controls="${id}"`));
  assert.match(html, /<video controls playsinline preload="none"/);
});

test("a página oferece acolhimento, repertório e acesso aos atendimentos", async () => {
  const html = await readFile(pageUrl, "utf8");
  for (const id of ["recepcao", "possibilidades", "familias-tecnicas", "oraculos", "acesso", "atendimento"]) {
    assert.ok(html.includes(`id="${id}"`));
  }
  assert.match(html, /Antes de começar/);
  assert.match(html, /presencial e online/i);
  assert.match(html, /atendimento solidário/i);
  assert.match(html, /href="travessia\.html"[^>]*>Voltar à travessia/i);
});

test("a composição adapta a navegação ao celular e respeita movimento reduzido", async () => {
  const css = await readFile(styleUrl, "utf8");
  assert.match(css, /@media\s*\(max-width:\s*660px\)/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /\.atlas-astro-guide/);
});

test("as fotos da abertura são responsivas e o vídeo de acolhimento é opcional", async () => {
  const [desktop, mobile] = await Promise.all(["abertura", "abertura-mobile"].map(async nome => {
    const arquivo = new URL(nome + ".webp", editorial);
    assert.ok((await stat(arquivo)).size < 400 * 1024);
    return (await sharp(fileURLToPath(arquivo)).metadata()).width;
  }));
  assert.ok(mobile < desktop);
  assert.ok((await stat(videoUrl)).size < 350 * 1024);
});

test("a navegação mantém áreas de toque e o rodapé retorna à Travessia", async () => {
  const html = await readFile(pageUrl, "utf8");
  const css = await readFile(styleUrl, "utf8");
  assert.match(html, /<a href="travessia\.html">Voltar à Travessia/);
  assert.match(css, /\.p2-nav a\s*\{[^}]*min-height:\s*44px/);
  assert.match(css, /\.p2-footer button\s*\{[^}]*min-height:\s*44px/);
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
