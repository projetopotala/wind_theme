import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { caminhosDaConsulta, correspondeAoElenco, recusaConsulta, termosDoElenco } from "../../outputs/js/atendimentos/consulta-elenco.js";

const pagina = readFileSync(new URL("../../outputs/atendimentos.html", import.meta.url), "utf8");
const diretorio = readFileSync(new URL("../../outputs/js/atendimentos/diretorio.js", import.meta.url), "utf8");

test("frases do cliente encontram a prática ou um destino institucional verificável", () => {
  const casos = [
    ["É minha primeira visita", "recepcao.html#fale-conosco"],
    ["Procuro um oráculo", "oraculos.html"],
    ["Quero atendimento online", "atendimentos.html?modalidade=online#explorar-atendimentos"],
    ["Estou procurando um profissional", "especialistas.html"],
    ["Estou com dificuldades para dormir", "recepcao.html#fale-conosco"],
    ["Preciso de orientação", "recepcao.html#fale-conosco"],
    ["Quero aprender Yoga", "atividades.html"],
    ["Quero conhecer um curso de astrologia", "cursos.html"],
    ["Quero participar de uma atividade", "atividades.html"],
  ];
  for (const [frase, href] of casos) assert.ok(caminhosDaConsulta(frase).some((item) => item.href === href), frase);
  for (const [frase, nome] of [["Procuro psicoterapia", "Psicoterapia"], ["Gostaria de uma massagem", "Massagem"], ["Quero conhecer acupuntura", "Acupuntura"]]) {
    assert.equal(correspondeAoElenco(nome, termosDoElenco(frase)), true, frase);
  }
  assert.ok(caminhosDaConsulta("Não sei qual técnica escolher").some((item) => item.href.startsWith("recepcao.html")));
});

test("negação e consulta vazia não fingem uma recomendação", () => {
  assert.equal(recusaConsulta("Não quero massagem"), true);
  assert.deepEqual(caminhosDaConsulta("Não quero massagem"), []);
  assert.deepEqual(caminhosDaConsulta(""), []);
  assert.deepEqual(termosDoElenco("É minha primeira visita"), []);
});

test("as duas buscas usam o mesmo texto, e o catálogo continua separado do elenco", () => {
  assert.match(diretorio, /buscaDaAbertura\?\.addEventListener\("input"/);
  assert.match(diretorio, /campo\.value = buscaDaAbertura\.value; atualizar\(\)/);
  assert.match(diretorio, /buscarOfertasPublicas\(\)/);
  assert.match(pagina, /id="tecnicas"/);
  assert.match(pagina, /id="catalogo"/);
  assert.match(pagina, /data-care-feedback/);
});
