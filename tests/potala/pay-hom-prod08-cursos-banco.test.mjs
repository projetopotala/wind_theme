import test from "node:test";
import assert from "node:assert/strict";
import { montar, U } from "./cursos-inscricao-banco.test.mjs";

/*
 * HOM-PROD-08 | Cursos: matricula automatica recuperavel. PGlite com TODAS as migrations reais (inclui 202612070004).
 * Antes: se confirm_course_enrollment_payment falhasse dentro do webhook, o erro era engolido e o pagamento ficava
 * como 'pagamento_tardio' (sem recuperacao). Agora fica 'matricula_pendente' e e refeito de forma idempotente.
 */
const KEY = "aaaaaaaa-1111-4111-8111-111111111111";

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
  const receber = (evt = "evt_recebido") => svc("select public.course_pix_apply_event($1,'PAYMENT_RECEIVED','pay_curso',$2,19900,'PIX') v", [evt, p.external_reference]).then((r) => r.rows[0].v);
  const pagamento = async () => (await t.db.query("select status, enrollment_outcome, reconcile_issue from public.course_pix_payments where id=$1", [p.id])).rows[0];
  const tentar = () => svc("select public.course_pix_retry_enrollment($1) v", [p.id]).then((r) => r.rows[0].v);
  const pendentes = () => svc("select * from public.course_pix_pending_enrollments(20)").then((r) => r.rows.map((x) => x.payment_id));
  // Falha controlada da matricula automatica: gatilho de teste (code 40001 = transitorio; 22023 = deterministico).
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
  return { ...t, req, p, svc, receber, pagamento, tentar, pendentes, armarFalha, desarmarFalha };
}

test("caminho normal NAO muda: recebido matricula na hora, desfecho 'matriculada', sem pendencia", async () => {
  const c = await cenario();
  assert.equal((await c.receber()).resultado, "aplicado");
  assert.equal(await c.status(c.req), "matriculada");
  assert.deepEqual(await c.pagamento(), { status: "recebido", enrollment_outcome: "matriculada", reconcile_issue: null });
  assert.deepEqual(await c.pendentes(), []);
  assert.equal((await c.tentar()).resultado, "ja_matriculada", "refazer e inofensivo");
  assert.equal(Number((await c.db.query("select count(*) n from public.op_records where collection='enrollments' and document->>'request_id'=$1", [c.req])).rows[0].n), 1);
});

test("falha transitoria na matricula: pagamento recebido fica 'matricula_pendente' (nao 'pagamento_tardio') e o webhook responde normalmente", async () => {
  const c = await cenario();
  await c.armarFalha("40001");
  const r = await c.receber();
  assert.equal(r.resultado, "aplicado", "o dinheiro foi registrado; a falha da matricula nao derruba o evento");
  assert.equal(await c.status(c.req), "aguardando_pagamento", "nada foi matriculado");
  assert.equal((await c.pagamento()).status, "recebido");
  assert.equal((await c.pagamento()).enrollment_outcome, "matricula_pendente");
  assert.deepEqual(await c.pendentes(), [c.p.id]);
});

test("recuperacao: com a falha resolvida a matricula e refeita UMA vez e o pedido some da fila", async () => {
  const c = await cenario();
  await c.armarFalha("40001"); await c.receber();
  assert.equal((await c.tentar()).resultado, "tentar_novamente", "enquanto a falha persiste, segue pendente");
  assert.equal((await c.pagamento()).enrollment_outcome, "matricula_pendente");
  assert.match((await c.pagamento()).reconcile_issue, /matricula_40001/);
  await c.desarmarFalha();
  assert.equal((await c.tentar()).resultado, "matriculada");
  assert.equal(await c.status(c.req), "matriculada");
  assert.deepEqual(await c.pagamento(), { status: "recebido", enrollment_outcome: "matriculada", reconcile_issue: null });
  assert.deepEqual(await c.pendentes(), []);
  for (let i = 0; i < 3; i++) assert.equal((await c.tentar()).resultado, "ja_matriculada");
  assert.equal(Number((await c.db.query("select count(*) n from public.op_records where collection='enrollments' and document->>'request_id'=$1", [c.req])).rows[0].n), 1, "uma unica matricula operacional");
});

test("webhook repetido durante a pendencia nao matricula em duplicidade nem muda o desfecho", async () => {
  const c = await cenario();
  await c.armarFalha("40001"); await c.receber();
  await c.desarmarFalha();
  assert.equal((await c.receber("evt_recebido")).resultado, "duplicado");
  const outro = await c.receber("evt_recebido_2");
  assert.ok(["duplicado", "sem_mudanca", "aplicado"].includes(outro.resultado), outro.resultado);
  assert.equal(await c.status(c.req), "aguardando_pagamento", "evento repetido nao substitui a recuperacao");
  assert.equal((await c.tentar()).resultado, "matriculada");
  assert.equal(await c.status(c.req), "matriculada");
});

test("falha deterministica: vai para revisao do Owner, sai da fila e nunca matricula sozinha", async () => {
  const c = await cenario();
  await c.armarFalha("22023"); await c.receber();
  const r = await c.tentar();
  assert.equal(r.resultado, "revisao");
  assert.equal((await c.pagamento()).enrollment_outcome, "revisao");
  assert.deepEqual(await c.pendentes(), []);
  await c.desarmarFalha();
  assert.equal((await c.tentar()).resultado, "nao_aplicavel", "revisao exige decisao humana; a recuperacao nao reabre");
  assert.equal(await c.status(c.req), "aguardando_pagamento");
});

test("inscricao cancelada antes do pagamento: 'pagamento_tardio' (nunca 'matricula_pendente'), sem matricula", async () => {
  const c = await cenario();
  // o pedido deixa de aguardar pagamento antes do dinheiro chegar
  // (o guarda normal recusa cancelar pedido com Pix: aqui o estado e forcado so para simular o desfecho tardio)
  await c.db.exec("set session_replication_role = replica");
  await c.db.query("update public.course_enrollment_requests set status='cancelada' where id=$1", [c.req]);
  await c.db.exec("set session_replication_role = origin");
  assert.equal((await c.receber()).resultado, "aplicado");
  assert.equal((await c.pagamento()).enrollment_outcome, "pagamento_tardio");
  assert.deepEqual(await c.pendentes(), []);
  assert.equal((await c.tentar()).resultado, "nao_aplicavel");
  assert.equal(await c.status(c.req), "cancelada");
});

test("estorno ou contestacao durante a pendencia: revisao financeira, sem matricula nem recuperacao", async () => {
  const c = await cenario();
  await c.armarFalha("40001"); await c.receber();
  await c.desarmarFalha();
  const e = await c.svc("select public.course_pix_apply_event('evt_estorno','PAYMENT_REFUNDED','pay_curso',$1,19900,'PIX') v", [c.p.external_reference]);
  assert.ok(["aplicado", "divergencia"].includes(e.rows[0].v.resultado), e.rows[0].v.resultado);
  assert.equal((await c.pagamento()).enrollment_outcome, "revisao");
  assert.deepEqual(await c.pendentes(), []);
  assert.equal((await c.tentar()).resultado, "nao_aplicavel");
  assert.equal(await c.status(c.req), "aguardando_pagamento");
});

test("pagamento ainda NAO recebido (inclui Pix agendado/pendente): recuperacao nao se aplica e nada e matriculado", async () => {
  const c = await cenario();
  assert.equal((await c.tentar()).resultado, "nao_aplicavel");
  assert.deepEqual(await c.pendentes(), []);
  assert.equal(await c.status(c.req), "aguardando_pagamento");
  assert.equal((await c.svc("select public.course_pix_retry_enrollment('99999999-9999-4999-8999-999999999999') v")).rows[0].v.resultado, "inexistente");
});

test("permissoes: so service_role chama a recuperacao; cliente, anonimo e Owner logado nao", async () => {
  const c = await cenario();
  for (const uid of [U.a1, U.a2, U.owner, null]) {
    await assert.rejects(() => c.como(uid, "select public.course_pix_retry_enrollment($1)", [c.p.id]), /permission denied|denied/i, String(uid));
    await assert.rejects(() => c.como(uid, "select * from public.course_pix_pending_enrollments(5)"), /permission denied|denied/i, String(uid));
  }
  assert.equal((await c.tentar()).resultado, "nao_aplicavel");
});

test("isolamento: o aluno B nunca ve nem altera o pagamento do aluno A, antes e depois da recuperacao", async () => {
  const c = await cenario();
  await c.armarFalha("40001"); await c.receber();
  assert.equal((await c.como(U.a2, "select public.my_course_enrollment_requests() v")).rows[0].v.length, 0);
  const meu = (await c.como(U.a1, "select public.my_course_enrollment_requests() v")).rows[0].v;
  assert.equal(meu[0].status, "aguardando_pagamento");
  assert.equal(meu[0].pix.status, "recebido", "o aluno ve 'recebido + aguardando matricula' (a tela mostra 'Processando matricula')");
  await c.desarmarFalha(); await c.tentar();
  assert.equal((await c.como(U.a2, "select public.my_course_enrollment_requests() v")).rows[0].v.length, 0);
  assert.equal((await c.como(U.a1, "select public.my_course_enrollment_requests() v")).rows[0].v[0].status, "matriculada");
  assert.equal((await c.como(U.a2, "select count(*)::int n from public.course_pix_payments")).rows[0].n, 0, "RLS: B nao le pagamentos de A");
});

test("matriculas manuais e o recebimento manual continuam como estavam", async () => {
  const c = await cenario({ vagas: 3 });
  await c.salvar("enrollment.save", "enrollments", { id: "e-manual", profile_id: "aluno-op", offering_id: "pix-curso", status: "active" });
  const antes = (await c.db.query("select document from public.op_records where collection='enrollments' and id='e-manual'")).rows[0].document;
  await c.armarFalha("40001"); await c.receber(); await c.desarmarFalha(); await c.tentar();
  const depois = (await c.db.query("select document from public.op_records where collection='enrollments' and id='e-manual'")).rows[0].document;
  assert.deepEqual(depois, antes, "a matricula manual nao foi tocada");
  assert.equal(Number((await c.db.query("select count(*) n from public.op_records where collection='enrollments' and document->>'offering_id'='pix-curso'")).rows[0].n), 2, "manual + automatica");
});
