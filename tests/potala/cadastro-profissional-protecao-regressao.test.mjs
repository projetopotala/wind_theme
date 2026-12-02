/*
 * PROD-SEC: trava contra a reativação acidental do cadastro público de profissionais.
 *
 * Histórico: a PR #141 ocultou o cadastro e o commit 12d6cbf o religou direto na main,
 * reescrevendo o teste de proteção no mesmo commit. Este arquivo existe para que uma
 * reativação NÃO possa passar por "ajustar o teste": ele não depende do interruptor
 * ser lido de outro teste, varre TODAS as páginas e índices, e só muda com a
 * autorização do Owner (ver .github/CODEOWNERS e docs/cadastro-profissional/PROTECAO.md).
 *
 * Para lançar o cadastro: o Owner autoriza por escrito, aplica a migration
 * 202612010002 e então altera estes testes na MESMA PR, com a revisão dele.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { CADASTRO_PROFISSIONAL_ATIVO } from "../../outputs/js/shared/cadastro-profissional-ativo.js";
import { MENU_ITEMS } from "../../outputs/js/shared/portal-menu.js";
import { enviarInteresse } from "../../outputs/js/shared/participacao.js";
import { iniciarCadastro } from "../../outputs/js/planos-profissional.js";

const raizUrl = new URL("../../outputs/", import.meta.url);
const raiz = raizUrl.pathname.replace(/^\/([A-Za-z]:)/, "$1");
const ler = (caminho) => readFileSync(join(raiz, caminho), "utf8");
const semComentarios = (texto) => texto.replace(/<!--[\s\S]*?-->/g, "").replace(/\/\*[\s\S]*?\*\//g, "");

function listar(pasta, aceita, achados = []) {
  for (const nome of readdirSync(pasta)) {
    const caminho = join(pasta, nome);
    if (nome === "vendor" || nome === "node_modules") continue;
    if (statSync(caminho).isDirectory()) listar(caminho, aceita, achados);
    else if (aceita(nome)) achados.push(caminho);
  }
  return achados;
}

const PAGINA = join(raiz, "cadastro-profissional.html");

test("o interruptor está desligado (qualquer valor diferente de false falha)", () => {
  assert.strictEqual(CADASTRO_PROFISSIONAL_ATIVO, false);
  const fonte = semComentarios(ler("js/shared/cadastro-profissional-ativo.js"));
  assert.match(fonte, /export const CADASTRO_PROFISSIONAL_ATIVO = false;/);
  assert.doesNotMatch(fonte, /CADASTRO_PROFISSIONAL_ATIVO\s*=\s*(true|!0|1)\b/);
});

test("o formulário público não reaparece, nem por rota direta", () => {
  const html = ler("cadastro-profissional.html");
  const visivel = semComentarios(html);
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(visivel, /ainda não está disponível/);
  assert.doesNotMatch(visivel, /<form|<input|<textarea|<select|type="submit"|data-cadastro-profissional|Enviar pedido/i);
  assert.doesNotMatch(visivel, /<script[^>]*planos-profissional|planos-profissional\.js/i);
});

test("nenhuma rota ou rewrite do Vercel entrega um formulário de cadastro", () => {
  const config = JSON.parse(ler("vercel.json"));
  for (const regra of [...(config.rewrites ?? []), ...(config.redirects ?? [])]) {
    const texto = JSON.stringify(regra);
    assert.doesNotMatch(texto, /cadastro-profissional|cadastro-profissionais|seja-profissional|cadastrar-profissional/i, texto);
  }
  // nenhuma outra página HTML pode carregar o formulário
  for (const arquivo of listar(raiz, (n) => n.endsWith(".html"))) {
    if (arquivo === PAGINA) continue;
    const visivel = semComentarios(readFileSync(arquivo, "utf8"));
    assert.doesNotMatch(visivel, /data-cadastro-profissional|planos-profissional\.js/, arquivo);
  }
});

test("nenhum convite público ou link de inscrição em páginas, menu e rodapés", () => {
  assert.equal(MENU_ITEMS.find((item) => item.key === "profissionais").extra, undefined);
  for (const arquivo of listar(raiz, (n) => n.endsWith(".html"))) {
    if (arquivo === PAGINA) continue;
    const visivel = semComentarios(readFileSync(arquivo, "utf8"));
    assert.doesNotMatch(visivel, /cadastro-profissional\.html/, `${arquivo}: link para o cadastro`);
    assert.doesNotMatch(visivel, /Seja um profissional Potala|Cadastrar um profissional/i, `${arquivo}: convite público`);
  }
  // nenhum script público monta link para a página
  for (const arquivo of listar(join(raiz, "js"), (n) => n.endsWith(".js"))) {
    // site/paginas.js é só o mapa de destinos do editor administrativo (função legítima, não é convite público)
    if (/(cadastro-profissional-ativo|planos-profissional)\.js$/.test(arquivo) || arquivo.endsWith(join("site", "paginas.js"))) continue;
    const fonte = semComentarios(readFileSync(arquivo, "utf8"));
    if (/cadastro-profissional\.html/.test(fonte)) {
      assert.match(fonte, /CADASTRO_PROFISSIONAL_ATIVO/, `${arquivo}: link ao cadastro sem depender do interruptor`);
    }
  }
});

test("busca, índices e Assistente não anunciam cadastro aberto", () => {
  const indices = listar(raiz, (n) => n.endsWith(".json"));
  assert.ok(indices.length > 0);
  for (const arquivo of indices) {
    const texto = readFileSync(arquivo, "utf8");
    assert.doesNotMatch(texto, /cadastro-profissional\.html|Cadastrar-se|Cadastro de profissionais|Seja um profissional Potala|Cadastrar um profissional/i, arquivo);
  }
  for (const nome of ["sitemap.xml", "robots.txt", "llms.txt"]) {
    if (existsSync(join(raiz, nome))) assert.doesNotMatch(ler(nome), /cadastro-profissional/, nome);
  }
});

test("nenhum envio sai: nem pelo formulário, nem pela função compartilhada", async () => {
  assert.equal(iniciarCadastro({ querySelector: () => { throw new Error("não deveria procurar o formulário"); } }), null);
  let chamadas = 0;
  const rest = { inserir: async () => { chamadas += 1; } };
  for (const kind of ["cadastro-profissional", "Cadastro-Profissional"]) {
    await assert.rejects(() => enviarInteresse({ kind, subject: "Cadastro", details: {} }, { rest }));
  }
  assert.equal(chamadas, 0);
});

test("o trabalho futuro continua preservado e a migration não foi aplicada por este código", () => {
  const original = readFileSync(new URL("../../docs/cadastro-profissional/cadastro-profissional.ativo.html", import.meta.url), "utf8");
  assert.match(original, /data-cadastro-profissional/);
  assert.ok(existsSync(new URL("../../supabase/migrations/202612010002_cadastro_profissional_interesse.sql", import.meta.url)));
  assert.ok(existsSync(join(raiz, "js/planos-profissional.js")));
});

test("a trava de proteção está instalada (CODEOWNERS e workflow dedicado)", () => {
  const dono = readFileSync(new URL("../../.github/CODEOWNERS", import.meta.url), "utf8");
  for (const caminho of ["cadastro-profissional-ativo.js", "cadastro-profissional.html", "cadastro-profissional-desativado.test.mjs", "cadastro-profissional-protecao-regressao.test.mjs"]) {
    assert.match(dono, new RegExp(caminho.replace(/\./g, "\\.")), caminho);
  }
  const fluxo = readFileSync(new URL("../../.github/workflows/guarda-cadastro-profissional.yml", import.meta.url), "utf8");
  assert.match(fluxo, /push:/);
  assert.match(fluxo, /cadastro-profissional-protecao-regressao\.test\.mjs/);
});
