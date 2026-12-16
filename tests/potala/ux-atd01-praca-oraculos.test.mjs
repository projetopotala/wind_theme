import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { encontrarOfertasExatas } from "../../outputs/js/atendimentos/catalogo-publico.js";

const atendimentos = await readFile(new URL("../../outputs/atendimentos.html", import.meta.url), "utf8");
const oraculos = await readFile(new URL("../../outputs/oraculos.html", import.meta.url), "utf8");
const diretorio = await readFile(new URL("../../outputs/js/atendimentos/diretorio.js", import.meta.url), "utf8");
const oraculosJs = await readFile(new URL("../../outputs/js/atendimentos/oraculos.js", import.meta.url), "utf8");
const travessia = await readFile(new URL("../../outputs/travessia.html", import.meta.url), "utf8");
const capitulos = await readFile(new URL("../../outputs/js/ux02-chapters.js", import.meta.url), "utf8");

function secao(id) {
  return atendimentos.match(new RegExp('<section id="' + id + '"[\\s\\S]*?</section>'))?.[0] || "";
}

test("o elenco inteiro pode ser consultado sem JavaScript e preserva os totais publicados", () => {
  for (const [id, total] of [["tecnicas", 145], ["lista-oraculos", 77], ["astrologias", 27]]) {
    const bloco = secao(id);
    assert.ok(bloco, id);
    assert.equal((bloco.match(/<li(?:\s|>)/g) || []).length, total);
    if (id !== "tecnicas") {
      const lista = bloco.match(/<ul class="care-elenco-lista"[^>]*>/)?.[0] || "";
      assert.ok(lista);
      assert.doesNotMatch(lista, /hidden/);
      assert.doesNotMatch(bloco, /<details[^>]*>(?:(?!<\/details>)[\s\S])*?<ul class="care-elenco-lista"/);
    }
  }
  const tecnicas = secao("tecnicas");
  const grupos = [...tecnicas.matchAll(/<details class="care-tecnicas-grupo" id="categoria-[^"]+">\s*<summary>\s*<img src="(media\/tecnicas\/[^"]+\.webp)"[^>]*>\s*<span>[^<]+<\/span>\s*<\/summary>\s*<ul[^>]+>([\s\S]*?)<\/ul>\s*<\/details>/g)];
  assert.equal(grupos.length, 9);
  assert.equal(new Set(grupos.map(([, imagem]) => imagem)).size, 9);
  const nomes = grupos.flatMap(([, , lista]) => [...lista.matchAll(/<li[^>]*>([^<]+)<\/li>/g)].map(([, nome]) => nome));
  assert.equal(nomes.length, 145);
  assert.equal(new Set(nomes).size, 145);
  assert.match(atendimentos, /data-care-reset/);
  assert.match(diretorio, /normalizeResourceQuery/);
});

test("o acervo completo tem acesso direto e as 77 fichas mantêm seus IDs", () => {
  const indice = atendimentos.match(/<div class="oracle-index">[\s\S]*?<\/div>/)?.[0] || "";
  assert.match(indice, /<a href="oraculos\.html">[^<]+<\/a>/);
  assert.match(oraculos, /<h1>Oráculos<\/h1>/);
  assert.equal((oraculos.match(/data-oraculo>/g) || []).length, 77);
  for (const id of ["baralho-cigano", "buzios", "i-ching", "runas-nordicas", "taro-de-marselha", "taro-de-waite", "oraculo-da-deusa", "leitura-oracular-contextual"]) {
    assert.match(oraculos, new RegExp('id="' + id + '"'));
    assert.match(atendimentos, new RegExp('oraculos\\.html#' + id));
  }
  assert.match(oraculos, /id="oraculos-duvidas"/);
  assert.match(oraculos, /Uma leitura substitui acompanhamento médico ou psicológico/);
});

test("somente oferta pública de nome exato promove a ficha ao agendamento", () => {
  const ofertas = [
    { id: "1", service: "Tarô de Marselha" },
    { id: "2", service: "Tarô de Marselha Avançado" },
    { id: "3", service: "Búzios" },
  ];
  assert.deepEqual(encontrarOfertasExatas(ofertas, "Taro de Marselha").map((o) => o.id), ["1"]);
  assert.deepEqual(encontrarOfertasExatas(ofertas, "Tarô").map((o) => o.id), []);
  assert.deepEqual(encontrarOfertasExatas(ofertas, "Runas").map((o) => o.id), []);
  assert.match(oraculosJs, /recepcao|Recepção/);
  assert.doesNotMatch(oraculos, /atendimentos\.html\?busca=/);
});

test("as páginas não introduzem fluxo financeiro nem dados privados", () => {
  assert.doesNotMatch(atendimentos + oraculos + diretorio + oraculosJs, /create-appointment-payment|ASAAS_API_KEY|service_role|charges_enabled/i);
  assert.match(atendimentos, /list_public_appointment_offerings|data-care-catalog/);
});

test("a etapa de cuidado oferece os dois destinos sem acrescentar capítulo", () => {
  assert.match(capitulos, /chapter\.id === "atendimentos"/);
  assert.match(capitulos, /Conhecer os Atendimentos/);
  assert.match(capitulos, /Conhecer os Oráculos/);
  assert.match(capitulos, /href="oraculos\.html"/);
  assert.match(travessia, /<a href="oraculos\.html"><strong>Oráculos<\/strong>/);
  assert.match(capitulos, /\.slice\(0, 11\)/);
  assert.equal((travessia.match(/id="chapters-list"/g) || []).length, 1);
});
