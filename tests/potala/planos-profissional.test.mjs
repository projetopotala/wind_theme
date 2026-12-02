import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { montarCadastro } from "../../outputs/js/planos-profissional.js";
import { TIPOS_DE_INTERESSE } from "../../outputs/js/shared/participacao.js";

const raiz = new URL("../../outputs/", import.meta.url);
const ler = (nome) => readFileSync(new URL(nome, raiz), "utf8");
// A pagina publica esta desativada (veja cadastro-profissional-desativado.test.mjs); o formulario
// fica preservado em docs/ e continua coberto aqui para a ativacao futura.
const html = readFileSync(new URL("../../docs/cadastro-profissional/cadastro-profissional.ativo.html", import.meta.url), "utf8");

const base = {
  nome: "Ana Luz",
  email: "ana@example.com",
  whatsapp: "19 99999-0000",
  cidade: "Indaiatuba",
  estado: "SP",
  especialidades: "Acupuntura e ventosas",
  sobre: "Escuta o corpo antes de nomear a técnica e atende em Indaiatuba.",
};

test("a página pede contato, cidade, estado, especialidades e um texto sobre a pessoa", () => {
  assert.match(html, /data-cadastro-profissional/);
  assert.match(html, /name="email"/);
  assert.match(html, /name="whatsapp"/);
  assert.match(html, /name="cidade"/);
  assert.match(html, /name="estado"/);
  assert.match(html, /name="contato"/);
  assert.match(html, /name="especialidades"/);
  assert.match(html, /name="sobre"/);
  assert.doesNotMatch(html, /Diretório Base|Plano Vitrine|Destaque Total|name="plano"/);
  assert.match(ler("js/shared/portal-menu.js"), /cadastro-profissional\.html/);
});

test("o pedido leva os dados do formulário, sem plano", () => {
  const pedido = montarCadastro({ ...base, contato: "Instagram @analuz" });
  assert.equal(pedido.kind, "cadastro-profissional");
  assert.equal(pedido.subject, "Cadastro · Ana Luz");
  assert.equal(pedido.details.email, "ana@example.com");
  assert.equal(pedido.details.whatsapp, "19 99999-0000");
  assert.equal(pedido.details.cidade, "Indaiatuba");
  assert.equal(pedido.details.estado, "SP");
  assert.equal(pedido.details.especialidades, "Acupuntura e ventosas");
  assert.equal(pedido.details.contato, "Instagram @analuz");
  assert.equal(pedido.details.plano, undefined);

  assert.throws(() => montarCadastro({ ...base, estado: "" }), /estado/);
  assert.throws(() => montarCadastro({ ...base, sobre: "curto" }), /sobre/);
  assert.throws(() => montarCadastro({ ...base, whatsapp: "123" }), /WhatsApp/);
});

test("o banco e a Central reconhecem o novo tipo de interesse", () => {
  assert.ok(TIPOS_DE_INTERESSE.includes("cadastro-profissional"));
  const sql = readFileSync(new URL("../../supabase/migrations/202612010002_cadastro_profissional_interesse.sql", import.meta.url), "utf8");
  assert.match(sql, /'cadastro-profissional'/);
  assert.match(ler("js/admin/operations/views.js"), /'cadastro-profissional':'Cadastro de profissional'/);
});
