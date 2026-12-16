import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buscarInstituto } from "../../outputs/js/ux02-institutional-search.js";
import { filterSectionResources, SECTION_RESOURCES } from "../../outputs/js/home/section-resources.js";
import { correspondeAoElenco, recusaConsulta, termosDoElenco } from "../../outputs/js/atendimentos/consulta-elenco.js";

const raiz = new URL("../../outputs/", import.meta.url);
const ler = (caminho) => readFileSync(new URL(caminho, raiz), "utf8");
const indice = JSON.parse(ler("js/home/busca-indice.json"));
const html = ler("atendimentos.html");
const diretorio = ler("js/atendimentos/diretorio.js");
const oraculos = ler("oraculos.html");
const pagina = ler("js/atendimentos2/pagina.js");
const nomesDoElenco = [...html.matchAll(/<li(?:\s[^>]*)?>(?:<a [^>]+>)?([^<]+)(?:<\/a>)?<\/li>/g)].map(([, nome]) => nome.trim());
nomesDoElenco.push(...[...oraculos.matchAll(/<h3>([^<]+)<\/h3>/g)].map(([, nome]) => nome.trim()));

test("frases completas encontram práticas reais do elenco e orientações existentes", () => {
  for (const [consulta, esperado] of [
    ["massagem", "Massagem Relaxante"],
    ["Quero uma massagem", "Massagem Relaxante"],
    ["Procuro psicoterapia", "Psicoterapia Energética"],
    ["Quero conhecer Tarô", "Tarô de Marselha"],
  ]) {
    const termos = termosDoElenco(consulta);
    assert.ok(nomesDoElenco.some((nome) => nome === esperado && correspondeAoElenco(nome, termos)), `${consulta} deve exibir ${esperado}`);
  }
  for (const [consulta, destino] of [
    ["Quero atendimento online", "atendimentos.html?modalidade=online#explorar-atendimentos"],
    ["Não sei qual técnica escolher", "atendimentos.html#orientacao"],
    ["Gostaria de orientação sobre ansiedade", "recepcao.html#fale-conosco"],
    ["Procuro informações sobre sono", "recepcao.html#fale-conosco"],
  ]) {
    const termos = termosDoElenco(consulta);
    assert.ok(filterSectionResources(SECTION_RESOURCES.atendimentos.resources, termos.join(" ")).some(({ href }) => href === destino), `${consulta} deve oferecer ${destino}`);
  }
});

test("Oráculos oferece publicações no capítulo editorial antes do diálogo de busca", () => {
  const descoberta = html.indexOf('class="p2-content-detail p2-publicacoes"');
  const busca = html.indexOf('id="explorar-atendimentos"');
  assert.ok(descoberta > 0 && descoberta < busca);
  assert.match(html.slice(descoberta, busca), /artigo\.html\?post=oraculo-de-hoje/);
  assert.match(html.slice(descoberta, busca), /escritor\.html\?nome=nucleo-de-oraculos/);
});

test("intenção vaga não vira recomendação e negação não oferece a prática recusada", () => {
  assert.deepEqual(termosDoElenco("Quero conhecer"), []);
  assert.match(diretorio, /Digite o nome de uma prática ou percorra o elenco completo/);
  for (const consulta of ["Não quero massagem", "Não procuro psicoterapia", "Quero evitar massagem"]) {
    assert.equal(recusaConsulta(consulta), true);
  }
  assert.equal(recusaConsulta("Não sei qual técnica escolher"), false);
  assert.match(diretorio, /item\.hidden = recusando/);
  assert.match(diretorio, /Conversar com a Recepção/);
});

test("a busca de Atendimentos reutiliza o índice institucional", () => {
  assert.match(html, /data-query-links/);
  assert.match(pagina, /buscarInstituto\(termos\.join\(" "\), indice/);
  assert.match(pagina, /busca-indice\.json/);
  for (const [consulta, destino] of [["yoga", "atividades"], ["oficina", "cursos"], ["evento", "programacao"], ["profissional", "profissionais"], ["blog", "blog"]]) {
    assert.ok(buscarInstituto(consulta, indice).some(({ id }) => id === destino));
  }
});

test("necessidades sem indicação clínica mantêm a orientação humana", () => {
  const recursos = SECTION_RESOURCES.atendimentos.resources;
  for (const consulta of ["ansiedade", "sono"]) {
    assert.ok(filterSectionResources(recursos, consulta).some(({ href }) => href.startsWith("recepcao.html")));
  }
  assert.ok(filterSectionResources(recursos, "taro").some(({ href }) => href === "oraculos.html"));
  assert.doesNotMatch(diretorio, /diagn[oó]stico|tratamento recomendado|terapia indicada/i);
});

test("o complemento preserva elenco, fichas e modo de falha do catálogo", () => {
  assert.match(diretorio, /estado = "indisponivel"/);
  assert.match(diretorio, /Recepção/);
  assert.doesNotMatch(diretorio, /service_role|ASAAS_API_KEY|create-appointment-payment/);
});

test("Oráculos conecta apenas conteúdos públicos específicos já verificados", () => {
  assert.match(oraculos, /artigo\.html\?post=oraculo-de-hoje/);
  assert.match(oraculos, /escritor\.html\?nome=nucleo-de-oraculos/);
  assert.equal((oraculos.match(/data-oraculo>/g) || []).length, 77);
});
