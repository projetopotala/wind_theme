import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  agruparPorJanela, chaveDoDia, diaPorExtenso, diasEntre, faixaDeHorario, filtrar, horaCurta, janelaDoEncontro, janelaInicial,
  opcoesDeTipo, partesDoDia, prepararEncontro, prepararEncontros, proximoEncontro,
} from "../../outputs/js/programacao/agenda-viva.js";

const outputs = new URL("../../outputs/", import.meta.url);

/* Sexta, 11/12/2026, 10h em São Paulo (13h UTC). */
const AGORA = new Date("2026-12-11T13:00:00Z");

const linha = (id, titulo, inicio, extra = {}) => ({
  id, title: titulo, kind: "course", mode: "presencial", capacity: 10, spots_left: 4, availability: "aberta", teacher_name: "Professora Teste",
  next_session: inicio ? { starts_at: inicio, ends_at: extra.fim ?? null, mode: "presencial" } : null,
  ...extra.campos,
});

const DADOS = [
  linha("a", "Hoje à tarde", "2026-12-11T18:00:00Z", { fim: "2026-12-11T20:00:00Z" }),
  linha("b", "Hoje de manhã, já acabou", "2026-12-11T11:00:00Z", { fim: "2026-12-11T12:00:00Z" }),
  linha("c", "Amanhã", "2026-12-12T13:00:00Z"),
  linha("d", "Dia sete", "2026-12-18T13:00:00Z"),
  linha("e", "Dia oito", "2026-12-19T13:00:00Z"),
  linha("f", "Sem data marcada", null),
  linha("g", "Ontem", "2026-12-10T13:00:00Z"),
  linha("h", "Oficina online lotada", "2026-12-13T13:00:00Z", { campos: { kind: "workshop", mode: "online", availability: "esgotado", spots_left: 0 } }),
  /* 01h UTC de sábado = 22h de sexta em São Paulo: ainda é HOJE para o Instituto. */
  linha("i", "Noite de sexta", "2026-12-12T01:00:00Z", { fim: "2026-12-12T03:00:00Z" }),
];

test("só entra o que tem encontro com data; sem data marcada fica de fora", () => {
  const e = prepararEncontros(DADOS);
  assert.equal(e.length, 8);
  assert.ok(!e.some((x) => x.id === "f"));
  assert.equal(prepararEncontro(null), null);
  assert.equal(prepararEncontro({ id: "x", title: "T", next_session: { starts_at: "lixo" } }), null);
  assert.equal(prepararEncontros("não é lista").length, 0);
});

test("o dia é o dia do Instituto (São Paulo), não o de quem vê nem o UTC", () => {
  assert.equal(chaveDoDia("2026-12-12T01:00:00Z"), "2026-12-11");
  assert.equal(chaveDoDia("2026-12-12T03:00:00Z"), "2026-12-12");
  assert.equal(diasEntre("2026-12-11", "2026-12-18"), 7);
  assert.equal(diasEntre("2026-12-31", "2027-01-02"), 2);
});

test("agrupa em hoje, esta semana (1 a 7 dias) e mais adiante, em ordem, sem passados", () => {
  const g = agruparPorJanela(prepararEncontros(DADOS), AGORA);
  assert.deepEqual(g.hoje.map((x) => x.id), ["a", "i"]);
  assert.deepEqual(g.semana.map((x) => x.id), ["c", "h", "d"]);
  assert.deepEqual(g.proximos.map((x) => x.id), ["e"]);
});

test("encontro de hoje que já terminou some; sem hora de término vale duas horas", () => {
  const base = { id: "z", titulo: "T", inicio: "2026-12-11T12:00:00Z", fim: "" };
  /* começou 1h antes de AGORA: ainda vale */
  assert.equal(janelaDoEncontro(base, AGORA), "hoje");
  /* começou 3h antes: já passou */
  assert.equal(janelaDoEncontro({ ...base, inicio: "2026-12-11T10:00:00Z" }, AGORA), "passou");
  assert.equal(janelaDoEncontro({ ...base, inicio: "2026-12-11T10:00:00Z", fim: "2026-12-11T14:00:00Z" }, AGORA), "hoje");
});

test("filtros por tipo, modalidade e vagas; opções só dos tipos que existem", () => {
  const e = prepararEncontros(DADOS);
  assert.deepEqual(filtrar(e, { tipo: "workshop" }).map((x) => x.id), ["h"]);
  assert.deepEqual(filtrar(e, { modalidade: "online" }).map((x) => x.id), ["h"]);
  assert.ok(!filtrar(e, { soComVagas: true }).some((x) => x.id === "h"));
  assert.equal(filtrar(e, {}).length, e.length);
  assert.deepEqual(opcoesDeTipo(e).map((o) => o.id), ["course", "workshop"]);
  assert.deepEqual(opcoesDeTipo([]), []);
});

test("evento cultural conta como Eventos", () => {
  const e = prepararEncontros([linha("k", "Sarau", "2026-12-12T13:00:00Z", { campos: { kind: "cultural" } })]);
  assert.equal(e[0].grupo, "event");
  assert.deepEqual(opcoesDeTipo(e).map((o) => o.rotulo), ["Eventos"]);
});

test("abre onde há o que ver e acha o próximo encontro quando a janela está vazia", () => {
  const e = prepararEncontros(DADOS);
  assert.equal(janelaInicial(agruparPorJanela(e, AGORA)), "hoje");
  const semHoje = agruparPorJanela(filtrar(e, { tipo: "workshop" }), AGORA);
  assert.equal(janelaInicial(semHoje), "semana");
  assert.equal(proximoEncontro(semHoje).encontro.id, "h");
  assert.equal(proximoEncontro(agruparPorJanela([], AGORA)), null);
  assert.equal(janelaInicial(agruparPorJanela([], AGORA)), "hoje");
});

test("textos de data e hora no fuso do Instituto", () => {
  const e = prepararEncontro(DADOS[0]);
  assert.equal(horaCurta("2026-12-11T18:00:00Z"), "15h");
  assert.equal(horaCurta("2026-12-11T18:30:00Z"), "15h30");
  assert.equal(faixaDeHorario(e), "15h às 17h");
  assert.equal(faixaDeHorario(prepararEncontro(DADOS[2])), "10h");
  assert.deepEqual(partesDoDia("2026-12-12T13:00:00Z"), { semana: "sáb", dia: "12", mes: "dez" });
  assert.equal(diaPorExtenso("2026-12-11T18:00:00Z", AGORA), "Hoje");
  assert.equal(diaPorExtenso("2026-12-12T13:00:00Z", AGORA), "Amanhã");
  assert.match(diaPorExtenso("2026-12-19T13:00:00Z", AGORA), /sábado, 19 de dezembro/);
});

test("a lógica é pura: sem DOM, sem rede, sem armazenamento", async () => {
  const fonte = (await readFile(new URL("js/programacao/agenda-viva.js", outputs), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(fonte, /document\.|window\.|fetch\(|localStorage|sessionStorage|supabase/i);
});

/* ---- A página: acréscimo seguro, sem mexer no que já existe ---- */
const sem = (txt) => txt.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("a Programação continua inteira: índice, categorias e fecho intactos, só com o CSS e o script novos", async () => {
  const html = await readFile(new URL("programacao.html", outputs), "utf8");
  assert.match(html, /<link rel="stylesheet" href="css\/programacao-agenda\.css">/);
  assert.match(html, /<script type="module" src="js\/programacao\/agenda-viva-ui\.js"><\/script>/);
  assert.match(html, /programacao-categorias\.js/);
  assert.match(html, /data-categorias/);
  assert.match(html, /Tudo o que acontece na casa\./);
  assert.match(html, /Você não precisa participar de tudo\./);
  assert.equal((html.match(/data-grupo="/g) || []).length, 7, "as 7 categorias continuam no HTML");
  assert.doesNotMatch(html, /data-agenda-viva/, "a agenda é montada por script, não escrita na página");
});

test("o montador não injeta HTML: texto só por textContent", async () => {
  const fonte = sem(await readFile(new URL("js/programacao/agenda-viva-ui.js", outputs), "utf8"));
  assert.doesNotMatch(fonte, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(fonte, /textContent/);
});

test("só lê a consulta pública de turmas e só em origem conhecida", async () => {
  const fonte = sem(await readFile(new URL("js/programacao/agenda-viva-ui.js", outputs), "utf8"));
  assert.match(fonte, /list_public_courses/);
  assert.doesNotMatch(fonte, /\.rpc\(\s*["'](?!list_public_courses)/, "nenhuma outra função do banco");
  assert.doesNotMatch(fonte, /\.from\(|\.insert\(|\.update\(|\.upsert\(|\.delete\(/, "somente leitura: nenhuma gravação");
  assert.match(fonte, /origem === "desconhecido"\) return/, "Preview sem banco autorizado: a página fica como está");
});

test("os dados de exemplo só aparecem em origem local e com ?exemplo — nunca no site publicado", async () => {
  const ui = sem(await readFile(new URL("js/programacao/agenda-viva-ui.js", outputs), "utf8"));
  assert.match(ui, /origem === "local" && new URLSearchParams\(globalThis\.location\.search\)\.has\("exemplo"\)/);
  assert.match(ui, /import\("\.\/agenda-viva-exemplo\.js"\)/, "carregado sob demanda, não importado de cara");
  assert.doesNotMatch(ui, /^import .*agenda-viva-exemplo/m);
  const ex = await import("../../outputs/js/programacao/agenda-viva-exemplo.js");
  const linhas = ex.linhasDeExemplo(AGORA);
  assert.ok(linhas.length >= 6 && linhas.every((l) => /\(exemplo\)$/.test(l.title)), "todo título de exemplo diz que é exemplo");
  const g = agruparPorJanela(prepararEncontros(linhas), AGORA);
  assert.ok(g.hoje.length && g.semana.length && g.proximos.length, "o exemplo cobre hoje, semana e mais adiante");
});

test("cada encontro leva à página de Cursos: a inscrição não acontece aqui", async () => {
  const ui = sem(await readFile(new URL("js/programacao/agenda-viva-ui.js", outputs), "utf8"));
  assert.match(ui, /hrefTurma = "cursos\.html"/);
  assert.doesNotMatch(ui, /request_course_enrollment|register_course_interest|pedirInscricao/);
});

test("o CSS fica todo dentro de .agenda-viva e respeita movimento reduzido", async () => {
  const css = sem(await readFile(new URL("css/programacao-agenda.css", outputs), "utf8"));
  const seletores = [...css.matchAll(/(^|\})\s*([^{}@]+)\{/g)].map((m) => m[2].trim()).filter(Boolean);
  const fora = seletores.filter((s) => s.split(",").some((p) => !p.trim().startsWith(".agenda-viva")));
  assert.deepEqual(fora, [], "seletores fora do escopo da agenda");
  assert.match(css, /prefers-reduced-motion: reduce/);
});
