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

test("o interruptor do cadastro profissional esta desligado", () => {
  assert.equal(CADASTRO_PROFISSIONAL_ATIVO, false);
});

test("a pagina publica so informa a indisponibilidade, com noindex e sem formulario", () => {
  const html = ler("cadastro-profissional.html");
  const visivel = semComentarios(html);
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(visivel, /ainda não está disponível/);
  assert.doesNotMatch(visivel, /<form/i);
  assert.doesNotMatch(visivel, /<input|<select|<textarea|type="submit"/i);
  assert.doesNotMatch(visivel, /planos-profissional\.js/);
  assert.doesNotMatch(visivel, /Enviar pedido|Plano Vitrine|Destaque Total|Diretório Base|R\$ \d/);
});

test("nenhum link publico anuncia o cadastro", () => {
  assert.equal(MENU_ITEMS.find((item) => item.key === "profissionais").extra, undefined);
  for (const arquivo of ["profissionais.html", "travessia.html"]) {
    assert.doesNotMatch(semComentarios(ler(arquivo)), /cadastro-profissional\.html/, arquivo);
  }
  assert.doesNotMatch(semComentarios(ler("travessia.html")), /Seja um profissional Potala/);
});

test("a busca publica e o assistente nao anunciam o cadastro como disponivel", () => {
  for (const arquivo of ["js/home/busca-indice.json", "ia/conhecimento.json"]) {
    assert.doesNotMatch(ler(arquivo), /cadastro-profissional|Cadastrar-se|Cadastro de profissionais|Seja um profissional Potala/i, arquivo);
  }
});

test("nenhum envio sai enquanto desativado: nem pelo formulario, nem por enviarInteresse", async () => {
  assert.equal(iniciarCadastro({ querySelector: () => { throw new Error("nao deveria procurar o formulario"); } }), null);
  const pedido = montarCadastro({ nome: "Ana", email: "ana@example.com", tecnica: "Reiki", modalidade: "online", plano: "base", exibicao: "nome" });
  let chamadas = 0;
  const rest = { inserir: async () => { chamadas += 1; } };
  await assert.rejects(() => enviarInteresse(pedido, { rest }), /ainda não está disponível/);
  assert.equal(chamadas, 0);
  // os outros interesses continuam funcionando
  await enviarInteresse({ kind: "curso", subject: "Interesse", details: {} }, { rest });
  assert.equal(chamadas, 1);
});

test("o codigo original, o formulario e a migration ficam preservados", () => {
  const original = readFileSync(new URL("../../docs/cadastro-profissional/cadastro-profissional.ativo.html", import.meta.url), "utf8");
  assert.match(original, /data-cadastro-profissional/);
  assert.match(original, /Enviar pedido de cadastro/);
  assert.ok(existsSync(new URL("../../supabase/migrations/202612010002_cadastro_profissional_interesse.sql", import.meta.url)));
  assert.ok(existsSync(new URL("js/planos-profissional.js", raiz)));
  assert.match(ler("js/shared/portal-menu.js"), /CADASTRO_PROFISSIONAL_ATIVO \? \{ extra/);
});
