import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buscarInstituto } from "../../outputs/js/ux02-institutional-search.js";
import { filterSectionResources, SECTION_RESOURCES } from "../../outputs/js/home/section-resources.js";

const raiz = new URL("../../outputs/", import.meta.url);
const ler = (caminho) => readFileSync(new URL(caminho, raiz), "utf8");
const indice = JSON.parse(ler("js/home/busca-indice.json"));
const html = ler("atendimentos.html");
const diretorio = ler("js/atendimentos/diretorio.js");
const oraculos = ler("oraculos.html");

test("a Praça reutiliza a busca institucional para conteúdos de outras áreas", () => {
  assert.match(html, /data-care-related/);
  assert.match(diretorio, /buscarInstituto\(consulta, indiceInstitucional/);
  assert.match(diretorio, /busca-indice\.json/);
  for (const [consulta, destino] of [["yoga", "atividades"], ["oficina", "cursos"], ["evento", "programacao"], ["profissional", "profissionais"], ["blog", "blog"]]) {
    assert.ok(buscarInstituto(consulta, indice).some(({ id }) => id === destino), `${consulta} deve encontrar ${destino}`);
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
