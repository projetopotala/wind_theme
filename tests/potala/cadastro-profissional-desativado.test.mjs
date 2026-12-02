import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { CADASTRO_PROFISSIONAL_ATIVO } from "../../outputs/js/shared/cadastro-profissional-ativo.js";
import { MENU_ITEMS } from "../../outputs/js/shared/portal-menu.js";
import { enviarInteresse } from "../../outputs/js/shared/participacao.js";
import { iniciarCadastro } from "../../outputs/js/planos-profissional.js";

const raiz = new URL("../../outputs/", import.meta.url);
const ler = (nome) => readFileSync(new URL(nome, raiz), "utf8");
const semComentarios = (html) => html.replace(/<!--[\s\S]*?-->/g, "");

test("a chamada do cadastro de profissionais fica visível", () => {
  assert.equal(CADASTRO_PROFISSIONAL_ATIVO, true);
  const travessia = semComentarios(ler("travessia.html"));
  const depois = travessia.slice(travessia.indexOf("compartilhar."));
  assert.match(depois, /Seja um profissional Potala, ajude a melhorar o mundo\./);
  assert.match(depois, /href="cadastro-profissional\.html"/);
  assert.match(depois, /Fazer parte/);
  assert.equal(MENU_ITEMS.find((item) => item.key === "profissionais").extra.href, "cadastro-profissional.html");
  assert.match(semComentarios(ler("profissionais.html")), /href="cadastro-profissional\.html"[^>]*>Cadastrar um profissional/);
});

test("a página pública tem o formulário e não se declara indisponível", () => {
  const html = ler("cadastro-profissional.html");
  assert.match(html, /data-cadastro-profissional/);
  assert.match(html, /Enviar pedido de cadastro/);
  assert.match(html, /planos-profissional\.js/);
  assert.doesNotMatch(html, /noindex/);
  assert.doesNotMatch(html, /ainda não está disponível/);
});

test("o envio do cadastro chega ao interesse quando a chamada está ligada", async () => {
  const form = {
    dataset: {},
    querySelector: () => null,
    addEventListener: () => {},
  };
  assert.ok(iniciarCadastro({ querySelector: () => form }));
  let gravado = null;
  const rest = { inserir: async (_tabela, linha) => { gravado = linha; } };
  await enviarInteresse({ kind: "cadastro-profissional", subject: "Cadastro", details: { nome: "Ana" } }, { rest });
  assert.equal(gravado.kind, "cadastro-profissional");
});

test("o arquivo de referência e a migration continuam no repositório", () => {
  const original = readFileSync(new URL("../../docs/cadastro-profissional/cadastro-profissional.ativo.html", import.meta.url), "utf8");
  assert.match(original, /data-cadastro-profissional/);
  assert.match(original, /Enviar pedido de cadastro/);
  assert.ok(existsSync(new URL("../../supabase/migrations/202612010002_cadastro_profissional_interesse.sql", import.meta.url)));
  assert.match(ler("js/shared/portal-menu.js"), /CADASTRO_PROFISSIONAL_ATIVO \? \{ extra/);
});
