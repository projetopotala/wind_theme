import assert from "node:assert/strict";
import test from "node:test";

import { dadosDoCurso, estadoOficialDaTurma, mensagemDoSalvamento, montarPlanoNovoCurso, novoFormulario, renderizarNovoCurso, textoDaAula, validarNovoCurso } from "../../outputs/js/admin/novo-curso.js";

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
  /* Publicado com turma e aula futura, confirmado pelo servidor: inscricao aberta. */
  assert.match(mensagemDoSalvamento({ ...dadosDoCurso(comAulaFutura, "d-med"), publicar: true }, { ok: true, aberta: true }), /inscri/i);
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

/* Interface da Central Financeira: a turma inelegivel explica o motivo e nao oferece a acao. */
test("Pix dos cursos: a turma inelegivel diz o motivo e o botao fica desabilitado", async () => {
  const { motivoDaTurma, renderizarCursosPix } = await import("../../outputs/js/admin/pagamentos-pix-admin.js");
  const bloqueada = { offering_id: "of-1", title: "Curso X", price_cents: 15000, published: true, enabled: false, eligible: false, blocker: "Turma sem aula futura ou sem vagas: ela não está aberta no catálogo." };
  const html = renderizarCursosPix({ policies: [bloqueada], payments: [] });
  assert.match(html, /sem aula futura/i, "o motivo do servidor aparece na tela");
  assert.match(html, /data-pg-course-toggle[^>]*disabled/, "e a acao impossivel fica desabilitada");
  const aberta = { offering_id: "of-2", title: "Curso Y", price_cents: 15000, published: true, enabled: false, eligible: true, blocker: null };
  const html2 = renderizarCursosPix({ policies: [aberta], payments: [] });
  assert.doesNotMatch(html2, /data-pg-course-blocker/, "turma elegivel nao mostra impedimento");
  assert.doesNotMatch(html2, /data-pg-course-toggle[^>]*disabled/, "e o botao fica ativo");
  /* Banco anterior a 202612070001 (sem blocker): nao oferece acao impossivel. */
  assert.match(motivoDaTurma({ offering_id: "x", published: false, price_cents: 15000, enabled: false }), /n[aã]o publicada/i);
  assert.equal(motivoDaTurma({ offering_id: "x", published: true, price_cents: 15000, enabled: true }), "", "turma habilitada pode ser desativada");
});

/* §4.2 — aulas existentes aparecem para LEITURA; os campos de nova aula seguem vazios, para nao duplicar. */
test("as aulas futuras ja marcadas aparecem, e os campos de nova aula continuam vazios", () => {
  const d = dadosDoCurso(comAulaFutura, "d-med");
  assert.equal(d.aulasDaTurmaFuturas.length, 1, "a aula futura e exibida");
  assert.equal(d.aulasDaTurmaFuturas[0].id, "s-futura");
  assert.deepEqual(d.aula, { data: "", inicio: "", fim: "", salaId: "", link: "" }, "nova aula nasce vazia: preenche-la duplicaria a existente");
  const html = renderizarNovoCurso(d, comAulaFutura, { interessados: [], imagens: [] });
  assert.match(html, /Aulas j[áa] marcadas desta turma/i);
  assert.match(html, /acrescentam outra aula/i, "o rotulo distingue acrescentar de alterar");
  assert.match(html, /data-nc-aula="s-futura"/);
  /* Aula no passado nao e listada como futura (a Agenda guarda o historico). */
  assert.equal(dadosDoCurso(S, "d-med").aulasDaTurmaFuturas.length, 0);
  /* Salvar sem preencher nova aula nao gera passo de aula: nenhuma duplicacao. */
  const chaves = montarPlanoNovoCurso({ ...d, publicar: true }, comAulaFutura).map((p) => p.chave);
  assert.deepEqual(chaves, ["curso", "turma", "publicar:curso", "publicar:turma"], "sem aula nova, nenhum schedule.save");
});

test("curso com varias turmas: a edicao usa a turma pedida e avisa que ha outras", () => {
  const duas = {
    ...comAulaFutura,
    activity_offerings: [
      ...comAulaFutura.activity_offerings,
      { id: "o-med-2", title: "Turma da tarde", definition_id: "d-med", professional_id: "prof", mode: "presencial", capacity: 9, published: false, price_cents: 20000 },
    ],
  };
  const primeira = dadosDoCurso(duas, "d-med");
  assert.equal(primeira.totalTurmas, 2);
  assert.equal(primeira.turmaId, "o-med", "sem id explicito, a primeira");
  const segunda = dadosDoCurso(duas, "d-med", "o-med-2");
  assert.equal(segunda.turmaId, "o-med-2", "com id explicito, a turma pedida");
  assert.equal(segunda.capacidade, 9);
  assert.equal(segunda.modalidade, "presencial");
  assert.equal(segunda.turmaPublicada, false);
  /* O plano grava a turma pedida, nunca a outra. */
  const passos = montarPlanoNovoCurso({ ...segunda, publicar: false }, duas);
  assert.equal(passos.find((p) => p.chave === "turma").payload.id, "o-med-2");
  const html = renderizarNovoCurso(segunda, duas, { interessados: [], imagens: [] });
  assert.match(html, /2 turmas/, "o Owner precisa saber que ha outras turmas");
  assert.match(html, /Organizar um curso/, "e para onde ir para as demais");
  /* Turma inexistente NAO cai em outra turma: trocar a turma editada sem o Owner perceber era o defeito
     que §4.2 nomeia. Fica sem turma, sinalizada, e gravar e recusado com mensagem propria. */
  const invalida = dadosDoCurso(duas, "d-med", "o-inexistente");
  assert.equal(invalida.turmaInvalida, true);
  assert.equal(invalida.turmaId, "", "nenhuma substituicao silenciosa");
  assert.match(validarNovoCurso(invalida, duas).join(" | "), /n[aã]o existe mais/i);
  assert.match(mensagemDoSalvamento(invalida), /n[aã]o existe mais/i);
  /* Varias turmas sem escolha explicita: leitura permitida, gravacao exige escolha inequivoca. */
  assert.equal(primeira.turmaAmbigua, true);
  assert.match(validarNovoCurso({ ...primeira, publicar: true }, duas).join(" | "), /mais de uma turma/i);
  assert.equal(segunda.turmaAmbigua, false, "com id explicito nao ha ambiguidade");
  assert.deepEqual(validarNovoCurso({ ...segunda, publicar: true, aula: { data: dia(AMANHA), inicio: "9:00".padStart(5, "0"), fim: "10:00" } }, duas).filter((x) => /turma/i.test(x)), []);
});

test("a aula e apresentada no fuso do Instituto, sem deslocar o dia", () => {
  /* 2026-12-04T21:00Z = 18:00 em Sao Paulo, mesmo dia. */
  const texto = textoDaAula({ starts_at: "2026-12-04T21:00:00.000Z", ends_at: "2026-12-05T01:00:00.000Z" });
  assert.match(texto, /04\/12/, "o dia e o local, nao o UTC");
  assert.match(texto, /18:00/);
  assert.match(texto, /22:00/, "o termino tambem e local");
  assert.equal(textoDaAula({ starts_at: "invalido" }), "");
});

/* §4.3 — a confirmacao distingue cada motivo pelo qual o catalogo nao mostra a turma como aberta. */
test("a confirmacao nomeia o impedimento real: inativa, incompleta, sem aula, esgotada", () => {
  const base = { ...dadosDoCurso(comAulaFutura, "d-med"), publicar: true };
  /* Sem estado oficial a frase NAO afirma inscricao aberta: isso agora depende do servidor. */
  assert.doesNotMatch(mensagemDoSalvamento(base), /inscri[çc][aã]o aberta/i);
  assert.match(mensagemDoSalvamento(base, { ok: true, aberta: true, vagasRestantes: 3 }), /inscri[çc][aã]o aberta/i);
  assert.match(mensagemDoSalvamento({ ...base, turmaAtiva: false }), /desativada/i);
  assert.match(mensagemDoSalvamento({ ...base, turmaPublicada: false }), /n[aã]o foi divulgada/i);
  assert.match(mensagemDoSalvamento({ ...base, professorId: "" }), /incompleto/i);
  assert.match(mensagemDoSalvamento({ ...base, capacidade: "" }), /incompleto/i);
  assert.match(mensagemDoSalvamento({ ...base, aulasFuturas: 0 }), /aula futura/i);
  /* Esgotada aparece no site e NAO bloqueia quem ja se inscreveu de pagar. */
  const lotada = mensagemDoSalvamento({ ...base, esgotada: true });
  assert.match(lotada, /lotada/i);
  assert.match(lotada, /fluxo de pagamento vigente/i, "nao afirma pagamento liberado nem interrompido");
  assert.doesNotMatch(lotada, /inscri[çc][aã]o aberta/i);
});

test("esgotada e lida das inscricoes ocupadas, nao presumida", () => {
  const cheia = {
    ...comAulaFutura,
    enrollments: [{ id: "e1", offering_id: "o-med", profile_id: "p1", status: "active" },
      { id: "e2", offering_id: "o-med", profile_id: "p2", status: "active" },
      { id: "e3", offering_id: "o-med", profile_id: "p3", status: "active" },
      { id: "e4", offering_id: "o-med", profile_id: "p4", status: "active" },
      { id: "e5", offering_id: "o-med", profile_id: "p5", status: "active" }],
  };
  assert.equal(dadosDoCurso(comAulaFutura, "d-med").esgotada, false, "5 vagas, ninguem inscrito");
  assert.equal(dadosDoCurso(cheia, "d-med").esgotada, true, "5 vagas, 5 ocupadas");
});

/* §4.1 — as vagas vem do SERVIDOR. course_seats_taken soma matriculas E pedidos pendentes; a contagem
 * local (ocupadas) so ve matriculas, e por isso nao pode decidir se a inscricao abriu. */
test("estado oficial da turma e lido de list_public_courses, nao calculado aqui", async () => {
  const chamadas = [];
  const client = (resposta) => ({ rpc: async (nome) => { chamadas.push(nome); return resposta; } });

  /* Turma com vagas: aberta, com o numero que o servidor informou. */
  const comVaga = await estadoOficialDaTurma(client({ data: [{ id: "o-med", availability: "disponivel", spots_left: 3 }], error: null }), "o-med");
  assert.deepEqual(comVaga, { ok: true, aberta: true, esgotada: false, vagasRestantes: 3 });
  assert.deepEqual(chamadas, ["list_public_courses"], "usa a RPC existente, sem duplicar a regra");

  /* Turma lotada: o servidor diz esgotado, qualquer que seja a causa (matriculas OU pedidos pendentes). */
  const lotada = await estadoOficialDaTurma(client({ data: [{ id: "o-med", availability: "esgotado", spots_left: 0 }], error: null }), "o-med");
  assert.equal(lotada.esgotada, true);
  assert.equal(lotada.aberta, false);

  /* Turma ausente do catalogo: nao esta aberta. */
  assert.deepEqual(await estadoOficialDaTurma(client({ data: [], error: null }), "o-med"), { ok: true, aberta: false });

  /* Falha na consulta e DIFERENTE de falha no salvamento. */
  assert.deepEqual(await estadoOficialDaTurma(client({ data: null, error: { message: "rede" } }), "o-med"), { ok: false });
  assert.deepEqual(await estadoOficialDaTurma({ rpc: async () => { throw new Error("caiu"); } }, "o-med"), { ok: false });
  assert.deepEqual(await estadoOficialDaTurma(null, "o-med"), { ok: false });
});

test("a confirmacao separa falha de consulta de falha de salvamento", () => {
  const base = { ...dadosDoCurso(comAulaFutura, "d-med"), publicar: true };
  const naoConferido = mensagemDoSalvamento(base, { ok: false });
  assert.match(naoConferido, /salvo/i, "o salvamento deu certo");
  assert.match(naoConferido, /n[aã]o conseguimos conferir/i, "e isso e dito como falha de CONSULTA");
  assert.doesNotMatch(naoConferido, /inscri[çc][aã]o aberta/i, "nunca afirma abertura sem confirmacao");
  /* Vagas comprometidas por pedidos pendentes: o servidor diz esgotado e a frase acompanha. */
  const porPedidos = mensagemDoSalvamento(base, { ok: true, aberta: false, esgotada: true, vagasRestantes: 0 });
  assert.match(porPedidos, /lotada/i);
  assert.doesNotMatch(porPedidos, /inscri[çc][aã]o aberta/i);
  /* Turma divulgada que o servidor nao lista: diagnostico, sem afirmar abertura. */
  const ausente = mensagemDoSalvamento(base, { ok: true, aberta: false });
  assert.doesNotMatch(ausente, /inscri[çc][aã]o aberta/i);
  assert.match(ausente, /ainda n[aã]o a lista como aberta/i);
  /* Turma desativada continua com motivo proprio, antes de qualquer consulta. */
  assert.match(mensagemDoSalvamento({ ...base, turmaAtiva: false }, { ok: true, aberta: true }), /desativada/i);
});
