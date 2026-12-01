import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { montarCadastro } from "../../outputs/js/planos-profissional.js";
import { TIPOS_DE_INTERESSE } from "../../outputs/js/shared/participacao.js";

const raiz = new URL("../../outputs/", import.meta.url);
const ler = (nome) => readFileSync(new URL(nome, raiz), "utf8");
const html = ler("cadastro-profissional.html");

const base = {
  nome: "Ana Luz",
  email: "ana@example.com",
  telefone: "19 99999-0000",
  cidade: "Indaiatuba",
  tecnica: "Acupuntura",
  modalidade: "presencial",
};

test("a página apresenta os três planos do anexo, com preço, conteúdo e posição", () => {
  assert.match(html, /Diretório Base/);
  assert.match(html, /Sem destaque/);
  assert.match(html, /Gratuito/);
  assert.match(html, /Comissão ou split somente se atender/);
  assert.match(html, /Solicitar via Recepção Potala/);
  assert.match(html, /Sem foto grande/);
  assert.match(html, /fim da lista de cada especialidade/);

  assert.match(html, /Plano Vitrine/);
  assert.match(html, /Caminho do meio/);
  assert.match(html, /R\$ 49 a R\$ 79/);
  assert.match(html, /Profissional Verificado Potala/);
  assert.match(html, /agendamento rápido/);
  assert.match(html, /Acima de todos os gratuitos/);

  assert.match(html, /Destaque Total/);
  assert.match(html, /Autoridade/);
  assert.match(html, /R\$ 129 a R\$ 190/);
  assert.match(html, /Artigos no Blog/);
  assert.match(html, /Vídeo de apresentação/);
  assert.match(html, /Rodízio na capa/);
  assert.match(html, /Topo das buscas internas/);
});

test("o formulário pede o que cada plano publica e o restante começa desligado", () => {
  assert.match(html, /data-cadastro-profissional/);
  assert.match(html, /name="plano" value="base" required/);
  assert.match(html, /data-plano-campos="base"[^>]*hidden/);
  assert.match(html, /data-plano-campos="vitrine"[^>]*hidden/);
  assert.match(html, /data-plano-campos="destaque"[^>]*hidden/);
  assert.match(html, /name="exibicao"/);
  assert.match(html, /name="minibio"/);
  assert.match(html, /name="artigos"/);
  assert.match(ler("profissionais.html"), /href="cadastro-profissional\.html"/);
  assert.match(ler("js/shared/portal-menu.js"), /cadastro-profissional\.html/);
});

test("o pedido leva só os dados do plano escolhido", () => {
  const direto = montarCadastro({ ...base, plano: "base", exibicao: "inicial", minibio: "não entra no base" });
  assert.equal(direto.kind, "cadastro-profissional");
  assert.equal(direto.subject, "Diretório Base · Ana Luz");
  assert.equal(direto.details.plano_id, "base");
  assert.equal(direto.details.exibicao, "Nome e inicial");
  assert.equal(direto.details.minibio, undefined);
  assert.equal(direto.details.modalidade, "Presencial");

  assert.throws(() => montarCadastro({ ...base, plano: "vitrine", minibio: "curta" }), /minibio/);
  const vitrine = montarCadastro({
    ...base,
    plano: "vitrine",
    minibio: "Escuta o corpo antes de nomear a técnica.",
    terapias: "Acupuntura e ventosas",
    registro: "CRFa 1234",
  });
  assert.equal(vitrine.details.plano, "Plano Vitrine");
  assert.equal(vitrine.details.plano_id, "vitrine");
  assert.equal(vitrine.details.terapias, "Acupuntura e ventosas");
  assert.equal(vitrine.details.artigos, undefined);

  const destaque = montarCadastro({
    ...base,
    plano: "destaque",
    minibio: "Escreve e atende a partir da mesma escuta.",
    terapias: "Acupuntura",
    artigos: "Dor lombar e sono",
    video: "sim",
    produtos: "Óleo de lavanda",
  });
  assert.equal(destaque.subject, "Destaque Total · Ana Luz");
  assert.equal(destaque.details.plano_id, "destaque");
  assert.equal(destaque.details.artigos, "Dor lombar e sono");
  assert.equal(destaque.details.video, "Sim");
  assert.equal(destaque.details.produtos, "Óleo de lavanda");
});

test("o banco e a Central reconhecem o novo tipo de interesse", () => {
  assert.ok(TIPOS_DE_INTERESSE.includes("cadastro-profissional"));
  const sql = readFileSync(new URL("../../supabase/migrations/202612010002_cadastro_profissional_interesse.sql", import.meta.url), "utf8");
  assert.match(sql, /'cadastro-profissional'/);
  assert.match(sql, /drop constraint if exists site_interests_kind_check/);
  assert.doesNotMatch(sql, /pg_get_constraintdef/);
  assert.match(sql, /coalesce\(details ->> 'plano_id', ''\) in \('base', 'vitrine', 'destaque'\)/);
  assert.match(ler("js/admin/operations/views.js"), /'cadastro-profissional':'Cadastro de profissional'/);
});

test("o rollback não apaga pedidos de cadastro profissional", () => {
  const rollback = readFileSync(new URL("../../supabase/rollbacks/202612010002_rollback_cadastro_profissional_interesse.sql", import.meta.url), "utf8");
  assert.doesNotMatch(rollback, /delete\s+from\s+public\.site_interests/i);
  assert.match(rollback, /rollback interrompido: existem pedidos de cadastro profissional/);
});
