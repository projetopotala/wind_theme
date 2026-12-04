import assert from "node:assert/strict";
import test from "node:test";

import { dadosDoCurso, mensagemDoSalvamento, montarPlanoNovoCurso, novoFormulario, renderizarNovoCurso, validarNovoCurso } from "../../outputs/js/admin/novo-curso.js";

/*
 * HOM-E2E-01 | Abertura de turma: o curso publicado com turma SEM aula futura nao entra no catalogo como
 * aberto (list_public_courses exige aula com termino futuro), mas a Central anunciava "Curso publicado.
 * Ele ja aparece no site". Caso real de producao: a oferta 0f156ad1 ("Curso de Meditacao Potala") tinha
 * professor, 5 vagas, preco e publicacao, e apenas duas aulas de novembro — nenhuma futura.
 */
const ONTEM = new Date(Date.now() - 2 * 864e5);
const AMANHA = new Date(Date.now() + 3 * 864e5);
const dia = (d) => d.toISOString().slice(0, 10);

/* Espelha o caso de producao: curso e turma publicados, com aula apenas no passado. */
const S = {
  activity_definitions: [{ id: "d-med", title: "Curso de Meditacao Potala", kind: "course", summary: "Curso de meditacao", published: true, price_cents: 15000 }],
  activity_offerings: [{ id: "o-med", title: "Curso de Meditacao Potala", definition_id: "d-med", professional_id: "prof", mode: "online", capacity: 5, published: true, price_cents: 15000, summary: "Curso de meditacao" }],
  profiles: [{ id: "prof", display_name: "Professora", roles: ["professional"], active: true }],
  rooms: [], enrollments: [], offering_professionals: [],
  schedule_items: [
    { id: "s-passada-1", offering_id: "o-med", kind: "course", status: "booked", starts_at: `${dia(ONTEM)}T18:00:00.000Z`, ends_at: `${dia(ONTEM)}T20:00:00.000Z` },
  ],
};
const comAulaFutura = {
  ...S,
  schedule_items: [...S.schedule_items,
    { id: "s-futura", offering_id: "o-med", kind: "course", status: "booked", starts_at: `${dia(AMANHA)}T18:00:00.000Z`, ends_at: `${dia(AMANHA)}T20:00:00.000Z` }],
};

test("o formulario informa quantas aulas futuras a turma tem (o que decide a vitrine)", () => {
  const sem = dadosDoCurso(S, "d-med");
  assert.equal(sem.turmaId, "o-med");
  assert.equal(sem.aulasFuturas, 0, "a turma de producao so tinha aulas de novembro");
  assert.equal(sem.turmaPublicada, true);
  assert.equal(dadosDoCurso(comAulaFutura, "d-med").aulasFuturas, 1);
});

test("publicar turma SEM aula futura e recusado: era isso que produzia 'Sem turma aberta'", () => {
  const dados = { ...dadosDoCurso(S, "d-med"), publicar: true };
  const erros = validarNovoCurso(dados, S).join(" | ");
  assert.match(erros, /aula/i, "precisa dizer que falta aula futura");
  assert.match(erros, /futur/i);
  /* Com a data da proxima aula preenchida, a mesma edicao passa. */
  const ok = { ...dados, aula: { data: dia(AMANHA), inicio: "18:00", fim: "20:00", salaId: "", link: "" } };
  assert.deepEqual(validarNovoCurso(ok, S), [], "informando a proxima aula, abre");
  /* Turma que JA tem aula futura nao precisa de outra. */
  assert.deepEqual(validarNovoCurso({ ...dadosDoCurso(comAulaFutura, "d-med"), publicar: true }, comAulaFutura), []);
});

test("a confirmacao diz o que de fato acontece no site, e nunca inscricao que nao abriu", () => {
  /* Publicado com turma e aula futura: inscricao aberta. */
  assert.match(mensagemDoSalvamento(dadosDoCurso(comAulaFutura, "d-med")), /inscri/i);
  /* Publicado sem turma: so interesse. Nao pode prometer inscricao. */
  const semTurma = { ...dadosDoCurso(S, "d-med"), comTurma: false, turmaId: "", aulasFuturas: 0 };
  const msg = mensagemDoSalvamento(semTurma);
  assert.match(msg, /interesse/i, "sem turma, o site mostra 'Tenho interesse'");
  assert.doesNotMatch(msg, /inscriç(ão|oes) aberta/i);
  /* Rascunho: nao aparece. */
  assert.match(mensagemDoSalvamento({ ...novoFormulario(), publicar: false }), /n[aã]o aparece/i);
});

test("a tela mostra o estado da turma: aulas futuras e publicacao da turma", () => {
  const html = renderizarNovoCurso(dadosDoCurso(S, "d-med"), S, { interessados: [], imagens: [] });
  assert.match(html, /sem aula futura/i, "o Owner precisa ver por que a turma nao abre");
});

test("o plano de uma turma existente sem aula futura inclui a aula informada agora", () => {
  const dados = { ...dadosDoCurso(S, "d-med"), publicar: true, aula: { data: dia(AMANHA), inicio: "18:00", fim: "20:00", salaId: "", link: "" } };
  const chaves = montarPlanoNovoCurso(dados, S).map((p) => p.chave);
  assert.deepEqual(chaves, ["curso", "turma", "aula:1", "publicar:curso", "publicar:turma"]);
});
