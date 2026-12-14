import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { criarReconciliadorHandler } from "../../supabase/functions/reconcile-appointment-payments/handler.ts";
import { criarDepsSupabase } from "../../supabase/functions/reconcile-appointment-payments/rpc.ts";

/*
 * HOM-PROD-08 | Reconciliador: lease nos fluxos de cursos, falha fechada sem a RPC de lease, recuperacao idempotente da
 * liberacao automatica / matricula automatica e validacao ESTRITA do que o banco devolve. Tudo em memoria: nenhuma rede,
 * nenhuma credencial real, nenhum Asaas. O reconciliador continua sem criar cobranca (nenhum POST /payments).
 */
const CHAVE = "chave_sbx_FICTICIA_".padEnd(48, "s");
const TOKEN_WH = "token-webhook-FICTICIO-".padEnd(48, "w");
const SEGREDO = "segredo-reconciliador-FICTICIO-".padEnd(48, "r");
const ENV = { PAYMENTS_ENABLED: "true", ASAAS_ENV: "sandbox", ASAAS_API_KEY: CHAVE, ASAAS_WEBHOOK_TOKEN: TOKEN_WH, PAYMENTS_RECONCILE_TOKEN: SEGREDO };
const REF_CURSO = "course:66666666-6666-4666-8666-666666666666";
const CURSO_PAG = "77777777-7777-4777-8777-777777777777";
const PAG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PAG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PAG_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const cobCurso = (extra = {}) => ({ id: "pay_curso", status: "RECEIVED", value: 150, externalReference: REF_CURSO, dueDate: "2026-11-26", billingType: "PIX", ...extra });
const linhaCurso = (extra = {}) => ({ payment_id: CURSO_PAG, provider_payment_id: "pay_curso", external_reference: REF_CURSO, status: "aguardando_pagamento", amount_cents: 15000, pix_ready: true, motivo: "conferir", ...extra });

function montar({ lease = null, ttl = 30, cursos = [], rotas = {}, extra = {}, conferir = [] } = {}) {
  const fetches = []; const logs = []; const cursoEventos = []; const cursoAnotacoes = []; const cursoRegistros = []; const soltos = [];
  let i = 0;
  const deps = {
    env: (n) => ENV[n],
    fetch: async (url, init) => {
      const caminho = new URL(url).pathname.replace(/^\/v3/, "");
      fetches.push(`${init.method} ${caminho}`);
      const r = rotas[`${init.method} ${caminho}`] ?? rotas[`${init.method} *`];
      if (r === undefined) return new Response("{}", { status: 404 });
      return Response.json(typeof r === "function" ? r(url, init) : r);
    },
    agora: () => new Date("2026-11-25T12:00:00Z"),
    listarConferir: async () => conferir.map((l) => ({ ...l })),
    listarExpirados: async () => [], registrarId: async () => ({}), aplicarEvento: async () => ({ resultado: "aplicado" }),
    abrirRevisao: async () => true, liberarReserva: async () => "liberada", desconhecidas: async () => [],
    execucaoId: () => "exec-h08", leaseTtlSegundos: () => ttl,
    listarCursosConferir: async () => cursos.map((c) => ({ ...c })),
    registrarCursoId: async (...a) => { cursoRegistros.push(a); return {}; },
    aplicarCursoEvento: async (e) => { cursoEventos.push(e); return { resultado: "aplicado" }; },
    anotarCurso: async (id, ok, motivo) => { cursoAnotacoes.push({ id, ok, motivo }); },
    log: (l) => logs.push(l),
    ...(lease ? {
      adquirirLease: async () => { const r = lease[Math.min(i, lease.length - 1)]; i += 1; return r; },
      encerrarLease: async (h) => { soltos.push(h); },
    } : {}),
    ...extra,
  };
  const handler = criarReconciliadorHandler(deps);
  return { chamar: () => handler(new Request("https://edge.example", { method: "POST", headers: { "x-reconcile-token": SEGREDO } })), fetches, logs, cursoEventos, cursoAnotacoes, cursoRegistros, soltos };
}
const OK = { ok: true };
const ORFAS_VAZIAS = { "GET /payments": { data: [], hasMore: false } };
const PERDEU = { ok: false, ocupado: true };

/* ---------------- Lease nos fluxos de cursos ---------------- */
test("cursos | com o lease em maos o fluxo segue igual: evento aplicado e tentativa anotada", async () => {
  const m = montar({ lease: [OK], ttl: 600, cursos: [linhaCurso()], rotas: { "GET /payments/pay_curso": cobCurso() } });
  const r = await (await m.chamar()).json();
  assert.equal(r.interrompido, null);
  assert.equal(m.cursoEventos.length, 1); assert.equal(m.cursoEventos[0].evento, "PAYMENT_RECEIVED");
  assert.deepEqual(m.cursoAnotacoes, [{ id: CURSO_PAG, ok: true, motivo: null }]);
  assert.deepEqual(m.soltos, ["exec-h08"]);
});

test("cursos | lease perdido DEPOIS da consulta ao Asaas: nenhum evento, registro ou anotacao e gravado", async () => {
  // checagens: abrir (1), inicio do item (2), depois do GET (3 = perdeu). ttl 30 < margem 60 => renova a cada checagem.
  const m = montar({ lease: [OK, OK, PERDEU], ttl: 30, cursos: [linhaCurso()], rotas: { "GET /payments/pay_curso": cobCurso() } });
  const r = await (await m.chamar()).json();
  assert.equal(r.interrompido, "lease_perdido");
  assert.deepEqual(m.cursoEventos, []); assert.deepEqual(m.cursoRegistros, []); assert.deepEqual(m.cursoAnotacoes, []);
  assert.deepEqual(m.soltos, [], "quem perdeu o lease nao solta a rodada do outro");
  assert.equal(r.cursos_conferidos, 0);
});

test("cursos | lease perdido DEPOIS do evento e ANTES da anotacao: a tentativa nao e anotada", async () => {
  const m = montar({ lease: [OK, OK, OK, PERDEU], ttl: 30, cursos: [linhaCurso()], rotas: { "GET /payments/pay_curso": cobCurso() } });
  const r = await (await m.chamar()).json();
  assert.equal(r.interrompido, "lease_perdido");
  assert.equal(m.cursoEventos.length, 1, "o evento e idempotente e ja estava sendo aplicado sob o lease");
  assert.deepEqual(m.cursoAnotacoes, [], "sem lease, nem a anotacao e gravada");
});

test("cursos | lease perdido na recuperacao do QR e na vinculacao por referencia: nada e registrado", async () => {
  const qr = { "GET /payments/pay_curso/pixQrCode": { encodedImage: "x", payload: "000201", expirationDate: "2026-11-26 10:00:00" } };
  const semQr = montar({ lease: [OK, OK, PERDEU], ttl: 30, cursos: [linhaCurso({ motivo: "sem_qr" })], rotas: qr });
  assert.equal((await (await semQr.chamar()).json()).interrompido, "lease_perdido");
  assert.deepEqual(semQr.cursoRegistros, []);

  const semId = montar({ lease: [OK, OK, PERDEU], ttl: 30, cursos: [linhaCurso({ motivo: "sem_id", provider_payment_id: null })], rotas: { "GET /payments": { data: [cobCurso()], hasMore: false } } });
  assert.equal((await (await semId.chamar()).json()).interrompido, "lease_perdido");
  assert.deepEqual(semId.cursoRegistros, []);
});

test("cursos | nunca ha POST /payments nem DELETE, com ou sem lease", async () => {
  const m = montar({ lease: [OK], ttl: 600, cursos: [linhaCurso()], rotas: { "GET /payments/pay_curso": cobCurso() } });
  await m.chamar();
  assert.equal(m.fetches.some((f) => f === "POST /payments" || f.startsWith("DELETE")), false);
});

/* ---------------- Falha fechada sem lease ---------------- */
test("lease ausente (RPC inexistente): nada roda, nem cursos nem recuperacao automatica", async () => {
  let chamadas = 0;
  const m = montar({
    lease: [{ ok: false, ausente: true }], cursos: [linhaCurso()], rotas: { "GET /payments/pay_curso": cobCurso() },
    extra: { listarAutoConfirmar: async () => { chamadas++; return [PAG_A]; }, autoConfirmar: async () => { chamadas++; return "confirmado"; } },
  });
  const r = await (await m.chamar()).json();
  assert.equal(r.pulado, "lease_ausente");
  assert.equal(chamadas, 0); assert.deepEqual(m.cursoEventos, []); assert.deepEqual(m.fetches, []);
});

test("recuperacao automatica NAO roda quando a execucao nao tem lease (dependencia de lease nao ligada)", async () => {
  let chamadas = 0;
  const m = montar({ lease: null, extra: { listarAutoConfirmar: async () => { chamadas++; return [PAG_A]; }, autoConfirmar: async () => { chamadas++; return "confirmado"; }, listarMatriculasPendentes: async () => { chamadas++; return [CURSO_PAG]; }, retentarMatricula: async () => { chamadas++; return "matriculada"; } } });
  const r = await (await m.chamar()).json();
  assert.equal(chamadas, 0); assert.equal(r.auto_confirmadas, 0); assert.equal(r.matriculas_recuperadas, 0);
});

/* ---------------- Recuperacao idempotente ---------------- */
test("recuperacao | confirma pagamentos recebidos, conta cada resultado e nao fala com o Asaas", async () => {
  const chamadas = [];
  const m = montar({
    lease: [OK], ttl: 600, rotas: ORFAS_VAZIAS,
    extra: {
      listarAutoConfirmar: async (lim) => { chamadas.push(["listar", lim]); return [PAG_A, PAG_B, PAG_C]; },
      autoConfirmar: async (id) => { chamadas.push(["confirmar", id]); return ({ [PAG_A]: "confirmado", [PAG_B]: "bloqueado", [PAG_C]: "tentar_novamente" })[id]; },
      listarMatriculasPendentes: async () => [CURSO_PAG],
      retentarMatricula: async () => "matriculada",
    },
  });
  const r = await (await m.chamar()).json();
  assert.deepEqual([r.auto_confirmadas, r.auto_bloqueadas, r.auto_para_tentar_de_novo, r.auto_aguardando], [1, 1, 1, 0]);
  assert.equal(r.matriculas_recuperadas, 1);
  assert.deepEqual(chamadas.filter((c) => c[0] === "listar"), [["listar", 20]]);
  assert.deepEqual(m.fetches.filter((f) => f !== "GET /payments"), [], "a recuperacao so fala com o banco; o unico GET e a varredura de orfas, que ja existia");
  assert.equal(r.erros, 0);
});

test("recuperacao | falha de um item nao derruba os demais; resultado fora do contrato conta erro e nunca sucesso", async () => {
  const m = montar({
    lease: [OK], ttl: 600, rotas: ORFAS_VAZIAS,
    extra: {
      listarAutoConfirmar: async () => [PAG_A, PAG_B, PAG_C],
      autoConfirmar: async (id) => { if (id === PAG_A) throw new Error("falha_auto_confirmacao"); if (id === PAG_B) throw new Error("retorno_invalido_auto"); return "ja_confirmado"; },
    },
  });
  const r = await (await m.chamar()).json();
  assert.equal(r.erros, 2); assert.equal(r.auto_confirmadas, 1);
});

test("recuperacao | para quando o lease e perdido: nenhuma confirmacao depois disso", async () => {
  const confirmados = [];
  // abrir (1) ok; item 1 (2) ok; item 2 (3) perdeu.
  const m = montar({
    lease: [OK, OK, PERDEU], ttl: 30,
    extra: { listarAutoConfirmar: async () => [PAG_A, PAG_B, PAG_C], autoConfirmar: async (id) => { confirmados.push(id); return "confirmado"; } },
  });
  const r = await (await m.chamar()).json();
  assert.deepEqual(confirmados, [PAG_A]);
  assert.equal(r.interrompido, "lease_perdido");
});

test("recuperacao | falha da lista nao derruba a execucao e a matricula pendente ainda e tentada", async () => {
  const m = montar({ lease: [OK], ttl: 600, rotas: ORFAS_VAZIAS, extra: { listarAutoConfirmar: async () => { throw new Error("falha_lista_auto"); }, autoConfirmar: async () => "confirmado", listarMatriculasPendentes: async () => [CURSO_PAG], retentarMatricula: async () => "revisao" } });
  const resp = await m.chamar(); const r = await resp.json();
  assert.equal(resp.status, 200); assert.equal(r.erros, 1); assert.equal(r.matriculas_em_revisao, 1);
});

/* ---------------- rpc.ts: validacao estrita ---------------- */
const DB_ERRO = { code: "XX000", message: "falha interna com CPF 123.456.789-00 e a@b.co" };
const admin = (respostas = {}, chamadas = []) => ({ rpc: async (nome, args) => { chamadas.push([nome, args]); return respostas[nome] ?? { data: null, error: null }; } });
const semVazar = (e) => { assert.equal(/CPF|123\.456|a@b|falha interna/.test(String(e.message)), false); return true; };

test("rpc | lease: true = dono, false = ocupado, qualquer outra coisa e falha (nunca dono)", async () => {
  const r = async (data, error = null) => criarDepsSupabase(admin({ pay_reconcile_begin: { data, error } })).adquirirLease("h", 60);
  assert.deepEqual(await r(true), { ok: true });
  assert.deepEqual(await r(false), { ok: false, ocupado: true });
  for (const estranho of [null, undefined, "true", 1, {}, []]) assert.deepEqual(await r(estranho), { ok: false, erro: true }, JSON.stringify(estranho));
  assert.deepEqual(await r(null, { code: "PGRST202" }), { ok: false, ausente: true });
  assert.deepEqual(await r(null, { code: "42883" }), { ok: false, ausente: true });
  assert.deepEqual(await r(null, DB_ERRO), { ok: false, erro: true });
});

test("rpc | pay_log_review exige boolean e pay_reconcile_note_attempt exige objeto", async () => {
  const rev = (data) => criarDepsSupabase(admin({ pay_log_review: { data, error: null } })).abrirRevisao(PAG_A, null, "orfa_no_provedor", {});
  assert.equal(await rev(true), true); assert.equal(await rev(false), false);
  for (const estranho of [null, undefined, "true", 1, {}, []]) await assert.rejects(rev(estranho), semVazar, JSON.stringify(estranho));
  const tent = (data) => criarDepsSupabase(admin({ pay_reconcile_note_attempt: { data, error: null } })).registrarTentativa(PAG_A, true, null);
  await assert.doesNotReject(tent({ attempts: 0, gave_up: false }));
  for (const estranho of [null, undefined, true, "x", []]) await assert.rejects(tent(estranho), semVazar, JSON.stringify(estranho));
});

test("rpc | listas: so aceitam array (ou vazio); objeto solto e erro", async () => {
  for (const nome of ["pay_list_reconcilable", "pay_list_expired_unpaid"]) {
    const d = criarDepsSupabase(admin({ [nome]: { data: { x: 1 }, error: null } }));
    await assert.rejects(nome === "pay_list_reconcilable" ? d.listarConferir(10) : d.listarExpirados(), semVazar, nome);
  }
  await assert.rejects(criarDepsSupabase(admin({ course_pix_list_reconcilable: { data: "x", error: null } })).listarCursosConferir(10), semVazar);
  assert.deepEqual(await criarDepsSupabase(admin({ pay_list_reconcilable: { data: null, error: null } })).listarConferir(10), []);
});

test("rpc | confirmacao automatica: so resultados do contrato; erro do banco lanca codigo fixo sem repassar a mensagem", async () => {
  const chamadas = [];
  const conf = (data, error = null) => criarDepsSupabase(admin({ pay_auto_confirm_reservation: { data, error } }, chamadas)).autoConfirmar(PAG_A);
  for (const ok of ["confirmado", "ja_confirmado", "aguardando_pagamento", "bloqueado", "tentar_novamente", "desligado", "inexistente"]) assert.equal(await conf({ resultado: ok }), ok);
  for (const estranho of [null, {}, { resultado: "liberado" }, { resultado: 1 }, "confirmado", [{ resultado: "confirmado" }]]) await assert.rejects(conf(estranho), semVazar, JSON.stringify(estranho));
  await assert.rejects(conf(null, DB_ERRO), /falha_auto_confirmacao/);
  await assert.rejects(conf(null, DB_ERRO), semVazar);
  assert.deepEqual(chamadas[0], ["pay_auto_confirm_reservation", { p_payment_id: PAG_A }], "so o id interno do pagamento vai ao banco");
});

test("rpc | candidatos: so uuid de pagamento; banco sem a migration da lista vazia; outros erros lancam", async () => {
  const lista = (data, error = null) => criarDepsSupabase(admin({ pay_auto_confirm_candidates: { data, error } })).listarAutoConfirmar(20);
  assert.deepEqual(await lista([{ payment_id: PAG_A }, { payment_id: PAG_B }]), [PAG_A, PAG_B]);
  assert.deepEqual(await lista(null), []); assert.deepEqual(await lista([]), []);
  for (const estranho of [{ payment_id: PAG_A }, [{ payment_id: "nao-e-uuid" }], [{}], [PAG_A], "x"]) await assert.rejects(lista(estranho), semVazar, JSON.stringify(estranho));
  assert.deepEqual(await lista(null, { code: "PGRST202" }), []);
  await assert.rejects(lista(null, DB_ERRO), /falha_lista_auto/);
});

test("rpc | matricula: resultados fechados e lista de pendentes validada", async () => {
  const ret = (data, error = null) => criarDepsSupabase(admin({ course_pix_retry_enrollment: { data, error } })).retentarMatricula(CURSO_PAG);
  for (const ok of ["matriculada", "ja_matriculada", "tentar_novamente", "revisao", "pagamento_tardio", "nao_aplicavel", "inexistente"]) assert.equal(await ret({ resultado: ok }), ok);
  for (const estranho of [null, {}, { resultado: "pendente" }, "matriculada"]) await assert.rejects(ret(estranho), semVazar, JSON.stringify(estranho));
  await assert.rejects(ret(null, DB_ERRO), /falha_matricula/);
  const lista = (data, error = null) => criarDepsSupabase(admin({ course_pix_pending_enrollments: { data, error } })).listarMatriculasPendentes(20);
  assert.deepEqual(await lista([{ payment_id: CURSO_PAG }]), [CURSO_PAG]);
  await assert.rejects(lista([{ payment_id: "x" }]), semVazar);
  assert.deepEqual(await lista(null, { code: "42883" }), []);
});

/* ---------------- Fiacao estatica: webhook e Edge ---------------- */
const fonte = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");

test("webhook | a confirmacao automatica so e tentada para atendimento, depois do evento, fora do caminho critico", () => {
  const src = fonte("supabase/functions/asaas-appointment-webhook/index.ts");
  assert.equal((src.match(/pay_auto_confirm_by_provider/g) ?? []).length, 1, "um unico ponto de chamada");
  const iApply = src.indexOf("pay_apply_webhook_event"); const iAuto = src.indexOf("pay_auto_confirm_by_provider");
  assert.ok(iApply > 0 && iAuto > iApply, "depois de aplicar o evento financeiro");
  assert.match(src, /if \(!curso && !aplicado\.error && e\.evento === "PAYMENT_RECEIVED" && \(resultadoEvento === "aplicado" \|\| resultadoEvento === "duplicado"\)\)/,
    "08B: nunca para curso, nunca quando o evento falhou e SO para o recebimento legitimo (aplicado ou repetido)");
  const bloco = src.slice(src.lastIndexOf("try {", iAuto), src.indexOf("return aplicado;"));
  assert.match(bloco, /catch/, "dentro de try/catch: a falha nao derruba o webhook");
  assert.doesNotMatch(src, /confirm_appointment_request_reservation/, "o webhook nunca chama o nucleo de confirmacao diretamente");
  assert.doesNotMatch(src, /is_portal_admin|owner/i);
});

test("edge | o reconciliador usa so a ligacao verificada de rpc.ts e as RPCs novas nao tem escrita solta", () => {
  const index = fonte("supabase/functions/reconcile-appointment-payments/index.ts");
  assert.match(index, /criarDepsSupabase\(admin\)/); assert.doesNotMatch(index, /admin\.rpc\(/);
  const rpc = fonte("supabase/functions/reconcile-appointment-payments/rpc.ts");
  for (const nome of ["pay_auto_confirm_candidates", "pay_auto_confirm_reservation", "course_pix_pending_enrollments", "course_pix_retry_enrollment"]) assert.match(rpc, new RegExp(nome));
  assert.doesNotMatch(rpc, /pay_auto_confirm_note|pay_auto_confirm_is_system|appointment_payments|insert\(|update\(|\.from\(/, "so RPCs de servico, nenhuma tabela nem funcao interna");
  const handler = fonte("supabase/functions/reconcile-appointment-payments/handler.ts");
  assert.doesNotMatch(handler, /criarCobrancaPix\s*\(/);
  assert.doesNotMatch(handler, /\.catch\(\(\) => \(\{ ok: false, erro: true \}\)\)/, "o retorno do lease e sempre tipado (ResultadoLease)");
});

/* ---------------- HOM-PROD-08B: caminhos residuais de atendimento sob o lease ---------------- */
const REF_AT = "appointment:11111111-1111-4111-8111-111111111111";
const linhaAt = (extra = {}) => ({ payment_id: PAG_A, provider_payment_id: "pay_at", external_reference: REF_AT, status: "aguardando_pagamento", amount_cents: 15000, pix_ready: true, motivo: "conferir", ...extra });
const cobAt = (extra = {}) => ({ id: "pay_at", status: "PENDING", value: 150, externalReference: REF_AT, dueDate: "2026-11-26", billingType: "PIX", ...extra });

test("08B atendimento | erro na consulta ao Asaas COM o lease: a falha e anotada como tentativa (backoff) e nada e liberado", async () => {
  const tentativas = []; const liberadas = [];
  const m = montar({ lease: [OK], ttl: 600, conferir: [linhaAt()], rotas: { ...ORFAS_VAZIAS }, extra: { registrarTentativa: async (id, ok, motivo) => { tentativas.push({ id, ok, motivo }); }, liberarReserva: async (id) => { liberadas.push(id); return "liberada"; } } });
  const r = await (await m.chamar()).json();
  assert.equal(r.interrompido, null);
  assert.equal(tentativas.length, 1); assert.equal(tentativas[0].ok, false);
  assert.deepEqual(liberadas, []);
});

test("08B atendimento | erro na consulta ao Asaas e lease perdido DEPOIS: a tentativa NAO e anotada por quem nao e mais o dono", async () => {
  const tentativas = [];
  const m = montar({ lease: [OK, OK, PERDEU], ttl: 30, conferir: [linhaAt()], rotas: { ...ORFAS_VAZIAS }, extra: { registrarTentativa: async (id, ok, motivo) => { tentativas.push({ id, ok, motivo }); } } });
  const r = await (await m.chamar()).json();
  assert.equal(r.interrompido, "lease_perdido");
  assert.deepEqual(tentativas, [], "sem lease nao ha anotacao, mesmo no caminho de erro");
  assert.deepEqual(m.soltos, []);
});

test("08B atendimento | divergencia financeira e lease perdido ANTES de revisar: nenhuma revisao, tentativa ou evento e gravado", async () => {
  const revisoes = []; const eventos = []; const tentativas = [];
  const m = montar({ lease: [OK, OK, OK, PERDEU], ttl: 30, conferir: [linhaAt()], rotas: { "GET /payments/pay_at": cobAt({ value: 1 }), ...ORFAS_VAZIAS },
    extra: { abrirRevisao: async (...a) => { revisoes.push(a); return true; }, aplicarEvento: async (e) => { eventos.push(e); return { resultado: "aplicado" }; }, registrarTentativa: async (...a) => { tentativas.push(a); } } });
  const r = await (await m.chamar()).json();
  assert.equal(r.interrompido, "lease_perdido");
  assert.deepEqual(revisoes, []); assert.deepEqual(eventos, []); assert.deepEqual(tentativas, []);
});

test("08B atendimento | divergencia financeira COM o lease: abre revisao, nao aplica evento e nao libera", async () => {
  const revisoes = []; const eventos = []; const liberadas = [];
  const m = montar({ lease: [OK], ttl: 600, conferir: [linhaAt()], rotas: { "GET /payments/pay_at": cobAt({ value: 1 }), ...ORFAS_VAZIAS },
    extra: { abrirRevisao: async (...a) => { revisoes.push(a); return true; }, aplicarEvento: async (e) => { eventos.push(e); return { resultado: "aplicado" }; }, liberarReserva: async (id) => { liberadas.push(id); return "liberada"; } } });
  const r = await (await m.chamar()).json();
  assert.equal(r.interrompido, null);
  assert.equal(revisoes.length, 1); assert.equal(revisoes[0][2], "divergencia_financeira");
  assert.deepEqual(eventos, []); assert.deepEqual(liberadas, []);
});
