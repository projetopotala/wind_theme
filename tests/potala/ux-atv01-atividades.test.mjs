import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buscarModalidades } from "../../outputs/js/atividades/busca-modalidades.js";

const html = readFileSync(new URL("../../outputs/atividades.html", import.meta.url), "utf8");
const aulas = [...html.matchAll(/<details class="photo-aula" id="(atividade-\d+)"[^>]*>\s*<summary>([^<]+)<\/summary>([\s\S]*?)<\/details>/g)]
  .map(([, id, nome, detalhes]) => ({ id, nome, detalhes, grupo: "" }));

test("as 22 modalidades editoriais têm destino individual preservado", () => {
  assert.equal(aulas.length, 22);
  assert.equal(new Set(aulas.map((a) => a.id)).size, 22);
});

test("busca por modalidade e linguagem natural encontra destinos reais", () => {
  assert.ok(buscarModalidades(aulas, "Existe Yoga para iniciantes?").itens.some((a) => a.nome === "Yoga"));
  assert.ok(buscarModalidades(aulas, "Quero aprender um instrumento musical.").itens.some((a) => a.nome === "Violão"));
  assert.ok(buscarModalidades(aulas, "tai chi").itens.some((a) => a.nome === "Tai chi chuan"));
});

test("questões clínicas, vagas desconhecidas e negação encaminham à Recepção", () => {
  for (const q of ["Qual atividade ajuda na fibromialgia?", "Tenho mais de 60 anos. Por onde começo?", "não quero yoga"]) {
    const r = buscarModalidades(aulas, q);
    assert.equal(r.itens.length, 0);
    assert.match(r.mensagem, /Recepção/);
  }
});

test("FAQ e aula experimental não prometem reserva", () => {
  assert.match(html, /Dúvidas frequentes/);
  assert.match(html, /Nenhuma reserva é criada nesta página/);
  assert.match(html, /horários e vagas precisam de confirmação/);
  assert.match(html, /href="recepcao.html#fale-conosco"/);
});
