import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buscarInstituto, documentosInstitucionais } from "../../outputs/js/ux02-institutional-search.js";
import { itemAtual, MENU_ITEMS, menuHtml } from "../../outputs/js/shared/portal-menu.js";

const ler = (caminho) => readFile(new URL(`../../outputs/${caminho}`, import.meta.url), "utf8");

test("Oráculos tem acesso independente na Travessia e no menu", async () => {
  const travessia = await ler("travessia.html");
  const caminhos = travessia.match(/<nav class="chapters-direct-paths"[\s\S]*?<\/nav>/)?.[0] || "";
  assert.match(caminhos, /href="atendimentos.html"[\s\S]*href="oraculos.html"/);
  assert.equal(MENU_ITEMS.filter((item) => item.key === "oraculos").length, 1);
  assert.equal(itemAtual("/oraculos.html"), "oraculos");
  assert.match(menuHtml("oraculos"), /href="oraculos.html" aria-current="page"/);
});

test("a pesquisa encontra o território e fichas específicas sem alterar capítulos", async () => {
  const pagina = await ler("oraculos.html");
  assert.equal((pagina.match(/data-oraculo><h3>/g) || []).length, 77);
  const documentos = documentosInstitucionais();
  for (const [termo, id] of [["Oráculos", "oraculos"], ["Tarô de Marselha", "taro-de-marselha"], ["Baralho Cigano", "baralho-cigano"], ["Búzios", "buzios"], ["Runas", "runas-nordicas"], ["I-Ching", "i-ching"]]) {
    const resultado = buscarInstituto(termo, {}, 8);
    assert.ok(resultado.some((item) => item.id === id), termo);
    const ficha = documentos.find((item) => item.id === id);
    if (ficha?.href.includes("#")) assert.ok(pagina.includes(`id="${ficha.href.split("#")[1]}"`), termo);
  }
  assert.equal(buscarInstituto("Quero agendar uma leitura", {})[0]?.id, "oraculos");
});
