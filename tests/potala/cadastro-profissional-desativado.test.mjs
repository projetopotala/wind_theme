import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { CADASTRO_PROFISSIONAL_ATIVO } from "../../outputs/js/shared/cadastro-profissional-ativo.js";
import { MENU_ITEMS } from "../../outputs/js/shared/portal-menu.js";
import { enviarInteresse } from "../../outputs/js/shared/participacao.js";
import { iniciarCadastro, montarCadastro } from "../../outputs/js/planos-profissional.js";

const raiz = new URL("../../outputs/", import.meta.url);
const ler = (nome) => readFileSync(new URL(nome, raiz), "utf8");
const semComentarios = (html) => html.replace(/<!--[\s\S]*?-->/g, "");

test("o cadastro profissional esta anunciado na Travessia, abaixo da apresentacao", () => {
  assert.equal(CADASTRO_PROFISSIONAL_ATIVO, true);
  const travessia = ler("travessia.html");
  const visivel = semComentarios(travessia);
  assert.match(travessia, /compartilhar\.[\s\S]*chapters-convite[\s\S]*Seja um profissional Potala/);
  assert.match(visivel, /Seja um profissional Potala, ajude a melhorar o mundo/);
  assert.match(visivel, /Fazer parte/);
  assert.match(visivel, /href="cadastro-profissional\.html"/);
});

test("o menu e a pagina de profissionais apontam para o cadastro", () => {
  assert.equal(MENU_ITEMS.find((item) => item.key === "profissionais").extra?.href, "cadastro-profissional.html");
  assert.match(semComentarios(ler("profissionais.html")), /href="cadastro-profissional\.html"/);
});

test("a pagina publica tem o formulario dos planos", () => {
  const html = semComentarios(ler("cadastro-profissional.html"));
  assert.match(html, /data-cadastro-profissional/);
  assert.match(html, /<form/i);
  assert.doesNotMatch(html, /ainda não está disponível/);
  assert.doesNotMatch(ler("cadastro-profissional.html"), /noindex/);
});

test("o pedido de cadastro segue para o banco quando o interruptor esta ligado", async () => {
  assert.equal(iniciarCadastro({ querySelector: () => null }), null);
  const pedido = montarCadastro({ nome: "Ana", email: "ana@example.com", whatsapp: "19 99999-0000", cidade: "Indaiatuba", estado: "SP", especialidades: "Reiki", sobre: "Atendo com escuta e presença há dez anos." });
  let chamadas = 0;
  const rest = { inserir: async () => { chamadas += 1; } };
  await enviarInteresse(pedido, { rest });
  assert.equal(chamadas, 1);
});

test("o formulario original e a migration continuam no repositorio", () => {
  const original = readFileSync(new URL("../../docs/cadastro-profissional/cadastro-profissional.ativo.html", import.meta.url), "utf8");
  assert.match(original, /data-cadastro-profissional/);
  assert.match(original, /Enviar pedido de cadastro/);
  assert.ok(existsSync(new URL("../../supabase/migrations/202612010002_cadastro_profissional_interesse.sql", import.meta.url)));
  assert.ok(existsSync(new URL("js/planos-profissional.js", raiz)));
  assert.match(ler("js/shared/portal-menu.js"), /CADASTRO_PROFISSIONAL_ATIVO \? \{ extra/);
});
