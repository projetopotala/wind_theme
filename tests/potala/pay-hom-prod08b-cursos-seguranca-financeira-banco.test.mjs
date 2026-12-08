import test from "node:test";
import assert from "node:assert/strict";
import { montar, U } from "./cursos-inscricao-banco.test.mjs";

/*
 * HOM-PROD-08B | Cursos: a recuperacao da matricula NUNCA libera acesso durante revisao financeira, confere identidade,
 * oferta e valor, comprova que a matricula existe, nao duplica e preserva matricula manual. PGlite com todas as migrations.
 */
const KEY = "bbbbbbbb-2222-4222-8222-222222222222";

async function cenario({ vagas = 3 } = {}) {
  const t = await montar();
  await t.turmaAberta("pix-curso", { preco: 19900, vagas });
  const req = (await t.pedir(U.a1, "pix-curso")).r.id;
  await t.decidir(req, "aprovar");
  await t.db.query("insert into public.course_pix_policies(offering_id,enabled) values('pix-curso',true)");
  await t.db.query("update public.pay_runtime_settings set charges_enabled=true where singleton");
  const p = (await t.como(null, "select public.course_pix_prepare($1,$2,$3) v", [U.a1, req, KEY], "service_role")).rows[0].v;
  await t.como(null, "select public.course_pix_register($1,'pay_curso',null,null)", [p.id], "service_role");
  const svc = (sql, params) => t.como(null, sql, params, "service_role");
  const evento = (id, nome, valor = 19900) =>
    svc("select public.course_pix_apply_event($1,$2,'pay_curso',$3,$4,'PIX') v", [id, nome, p.external_reference, valor]).then((r) => r.rows[0].v);
  const receber = (evt = "evt_recebido") => evento(evt, "PAYMENT_RECEIVED");
  const pagamento = async () => (await t.db.query("select status, enrollment_outcome, reconcile_issue from public.course_pix_payments where id=$1", [p.id])).rows[0];
  const tentar = () => svc("select public.course_pix_retry_enrollment($1) v", [p.id]).then((r) => r.rows[0].v);
  const pendentes = () => svc("select * from public.course_pix_pending_enrollments(20)").then((r) => r.rows.map((x) => x.payment_id));
  const matriculas = async () => Number((await t.db.query("select count(*) n from public.op_records where collection='enrollments' and document->>'offering_id'='pix-curso'")).rows[0].n);
  const forcar = async (sql, params) => {
    await t.db.exec("set session_replication_role = replica");
    try { await t.db.query(sql, params); } finally { await t.db.exec("set session_replication_role = origin"); }
  };
  const armarFalha = async (sqlstate) => {
    await t.db.exec(`
      create or replace function public.__falha_matricula() returns trigger language plpgsql as $f$
      begin
        if new.status in ('pagamento_confirmado','matriculada') and old.status is distinct from new.status then
          raise exception 'falha de teste' using errcode = '${sqlstate}';
        end if;
        return new;
      end $f$;
      drop trigger if exists __falha_matricula on public.course_enrollment_requests;
      create trigger __falha_matricula before update on public.course_enrollment_requests for each row execute function public.__falha_matricula();`);
  };
  const desarmarFalha = () => t.db.exec("drop trigger if exists __falha_matricula on public.course_enrollment_requests");
  return { ...t, req, p, svc, evento, receber, pagamento, tentar, pendentes, matriculas, forcar, armarFalha, desarmarFalha };
}

// Pagamento recebido, matricula pendente por falha transitoria, e DEPOIS chega o evento financeiro adverso.
for (const evt of ["PAYMENT_REFUND_IN_PROGRESS", "PAYMENT_REFUND_DENIED", "PAYMENT_PARTIALLY_REFUNDED", "PAYMENT_CHARGEBACK_REQUESTED", "PAYMENT_CHARGEBACK_DISPUTE", "PAYMENT_AWAITING_CHARGEBACK_REVERSAL"]) {
  test(`08B cursos | ${evt} depois do recebimento e antes da matricula: revisao financeira, sem matricula e sem recuperacao`, async () => {
    const c = await cenario();
    await c.armarFalha("40001"); await c.receber(); await c.desarmarFalha();
    await c.evento(`evt_${evt}`, evt);
    for (let i = 0; i < 3; i++) {
      const r = await c.tentar();
      assert.notEqual(r.resultado, "matriculada", `${evt}: nunca matricula durante revisao financeira`);
      assert.notEqual(r.resultado, "ja_matriculada");
    }
    assert.equal((await c.pagamento()).enrollment_outcome, "revisao");
    assert.deepEqual(await c.pendentes(), []);
    assert.equal(await c.status(c.req), "aguardando_pagamento", "o pedido nao avancou");
    assert.equal(await c.matriculas(), 0, "nenhuma matricula operacional foi criada");
  });
}

test("08B cursos | reembolso em andamento ANTES do recebimento (ordem invertida): o recebimento posterior nao matricula", async () => {
  const c = await cenario();
  await c.evento("evt_refund_ip", "PAYMENT_REFUND_IN_PROGRESS");
  await c.receber();
  await c.tentar();
  assert.notEqual(await c.status(c.req), "matriculada");
  assert.equal(await c.matriculas(), 0);
  assert.notEqual((await c.pagamento()).enrollment_outcome, "matriculada");
});

test("08B cursos | reembolso NEGADO apos o recebimento tambem exige decisao humana (nao matricula sozinho)", async () => {
  const c = await cenario();
  await c.armarFalha("40001"); await c.receber(); await c.desarmarFalha();
  await c.evento("evt_refund_ip", "PAYMENT_REFUND_IN_PROGRESS");
  await c.evento("evt_refund_den", "PAYMENT_REFUND_DENIED");
  assert.equal((await c.tentar()).resultado, "nao_aplicavel");
  assert.equal(await c.status(c.req), "aguardando_pagamento");
  assert.equal(await c.matriculas(), 0);
});

test("08B cursos | divergencia financeira (valor diferente do contratado) nao matricula nem fica na fila", async () => {
  const c = await cenario();
  const r = await c.evento("evt_valor_errado", "PAYMENT_RECEIVED", 100);
  assert.notEqual(r.resultado, "matriculada");
  await c.tentar();
  assert.equal(await c.status(c.req), "aguardando_pagamento");
  assert.equal(await c.matriculas(), 0);
  assert.deepEqual(await c.pendentes(), []);
});

test("08B cursos | identidade: pedido que passou a ser de OUTRO aluno nao e matriculado pela recuperacao", async () => {
  const c = await cenario();
  await c.armarFalha("40001"); await c.receber(); await c.desarmarFalha();
  await c.forcar("update public.course_enrollment_requests set user_id=$1 where id=$2", [U.a2, c.req]);
  const r = await c.tentar();
  assert.equal(r.resultado, "revisao");
  assert.equal(r.motivo, "inscricao_divergente");
  assert.equal(await c.matriculas(), 0);
});

test("08B cursos | oferta: pedido de oferta diferente da cobranca nao e matriculado pela recuperacao", async () => {
  const c = await cenario();
  await c.armarFalha("40001"); await c.receber(); await c.desarmarFalha();
  await c.forcar("update public.course_enrollment_requests set offering_id='outra-oferta' where id=$1", [c.req]);
  const r = await c.tentar();
  assert.equal(r.resultado, "revisao");
  assert.equal(r.motivo, "inscricao_divergente");
  assert.equal(await c.matriculas(), 0);
});

test("08B cursos | valor contratado: preco do pedido diferente do valor cobrado vai para revisao", async () => {
  const c = await cenario();
  await c.armarFalha("40001"); await c.receber(); await c.desarmarFalha();
  await c.forcar("update public.course_enrollment_requests set price_cents=25000 where id=$1", [c.req]);
  const r = await c.tentar();
  assert.equal(r.resultado, "revisao");
  assert.equal(r.motivo, "valor_divergente");
  assert.equal(await c.matriculas(), 0);
});

test("08B cursos | prova de matricula: 'matriculada' sem matricula operacional existente NAO e declarada sucesso", async () => {
  const c = await cenario();
  await c.receber();
  assert.equal((await c.tentar()).resultado, "ja_matriculada");
  await c.forcar("delete from public.op_records where collection='enrollments' and document->>'offering_id'='pix-curso'");
  const r = await c.tentar();
  assert.equal(r.resultado, "revisao");
  assert.equal(r.motivo, "matricula_nao_comprovada");
  assert.equal((await c.pagamento()).enrollment_outcome, "revisao");
});

test("08B cursos | prova de matricula: matricula duplicada para o mesmo aluno e oferta nao e aceita como comprovada", async () => {
  const c = await cenario();
  await c.receber();
  const perfil = (await c.db.query("select profile_id from public.appointment_profile_accounts where user_id=$1", [U.a1])).rows[0]?.profile_id;
  assert.ok(perfil, "aluno com perfil operacional");
  // O indice unico (pessoa+turma) ja impede esta duplicata no uso normal; aqui ele e removido so para simular dado corrompido.
  await c.db.exec("drop index if exists public.op_records_enrollment_pessoa_turma");
  await c.db.query("insert into public.op_records(collection,id,document) values ('enrollments','e-duplicada',$1::jsonb)", [JSON.stringify({ id: "e-duplicada", profile_id: perfil, offering_id: "pix-curso", status: "active" })]);
  const r = await c.tentar();
  assert.equal(r.resultado, "revisao");
  assert.equal(r.motivo, "matricula_nao_comprovada");
});

test("08B cursos | matricula manual legitima do MESMO aluno e vinculada, nao duplicada, e o acesso e unico", async () => {
  const c = await cenario();
  // Cadastro operacional ja existente (mesmo e-mail do aluno) com matricula manual ativa na mesma oferta.
  const perfil = "perfil-manual-a1";
  await c.db.query("insert into public.op_records(collection,id,document) values ('profiles',$1,$2::jsonb)", [perfil, JSON.stringify({ id: perfil, display_name: "TESTE INTERNO A1", email: "a1@potala.test", roles: ["client"], active: true })]);
  await c.salvar("enrollment.save", "enrollments", { id: "e-manual-a1", profile_id: perfil, offering_id: "pix-curso", status: "active" });
  const antes = (await c.db.query("select document from public.op_records where collection='enrollments' and id='e-manual-a1'")).rows[0].document;
  assert.equal((await c.receber()).resultado, "aplicado");
  assert.equal(await c.status(c.req), "matriculada");
  assert.equal(await c.matriculas(), 1, "uma unica matricula: a manual foi vinculada");
  assert.deepEqual((await c.db.query("select document from public.op_records where collection='enrollments' and id='e-manual-a1'")).rows[0].document, antes);
  assert.equal((await c.tentar()).resultado, "ja_matriculada");
  assert.equal(await c.matriculas(), 1);
});

test("08B cursos | recuperacao idempotente: varias execucoes seguidas e em paralelo geram UMA matricula", async () => {
  const c = await cenario();
  await c.armarFalha("40001"); await c.receber(); await c.desarmarFalha();
  const rs = await Promise.all([c.tentar(), c.tentar(), c.tentar()]);
  assert.ok(rs.every((r) => ["matriculada", "ja_matriculada"].includes(r.resultado)), JSON.stringify(rs));
  assert.equal(await c.matriculas(), 1);
  assert.equal(await c.status(c.req), "matriculada");
  assert.deepEqual(await c.pagamento(), { status: "recebido", enrollment_outcome: "matriculada", reconcile_issue: null });
});

test("08B cursos | caminho feliz continua igual: recebimento legitimo matricula e e comprovado", async () => {
  const c = await cenario();
  assert.equal((await c.receber()).resultado, "aplicado");
  assert.equal(await c.status(c.req), "matriculada");
  assert.equal(await c.matriculas(), 1);
  assert.equal((await c.tentar()).resultado, "ja_matriculada");
});
