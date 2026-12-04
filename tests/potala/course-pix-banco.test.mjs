import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { montar, U } from "./cursos-inscricao-banco.test.mjs";

const KEY = "aaaaaaaa-1111-4111-8111-111111111111";
const ROLLBACK_PIX = readFileSync(new URL("../../supabase/rollbacks/202612060001_rollback_course_pix_payments.sql", import.meta.url), "utf8");

async function cenario() {
  const t = await montar();
  await t.turmaAberta("pix-curso", { preco: 19900, vagas: 2 });
  const req = (await t.pedir(U.a1, "pix-curso")).r.id;
  await t.decidir(req, "aprovar");
  return { ...t, req };
}

const abrirTravaNoBancoIsolado = (db) => db.query("update public.pay_runtime_settings set charges_enabled=true where singleton");

test("politica nasce fechada; nenhuma cobranca e criada", async () => {
  const { db, como, req } = await cenario();
  await assert.rejects(() => como(null, "select public.course_pix_prepare($1,$2,$3) v", [U.a1, req, KEY], "service_role"), /ainda nao habilitado/i);
  assert.equal(Number((await db.query("select count(*) n from public.course_pix_payments")).rows[0].n), 0);
});

test("politica Pix dos cursos so pode ser consultada e alterada pelo Owner", async () => {
  const { como, db } = await cenario();
  await assert.rejects(() => como(U.a1, "select public.admin_list_course_pix()"), /Owner|permission denied/i);
  await assert.rejects(() => como(U.a1, "select public.admin_set_course_pix_policy('pix-curso',true)"), /Owner|permission denied/i);
  await assert.rejects(() => como(null, "select public.admin_set_course_pix_policy('pix-curso',true)"), /Owner|permission denied/i);
  const antes = (await como(U.owner, "select public.admin_list_course_pix() v")).rows[0].v;
  assert.equal(antes.policies.find((p) => p.offering_id === "pix-curso").enabled, false);
  await assert.rejects(() => como(U.owner, "select public.admin_set_course_pix_policy('pix-curso',true)"), /teste nao pode habilitar/i);
  await como(U.owner, "select public.admin_set_course_pix_policy('pix-curso',false)");
  assert.equal((await db.query("select enabled from public.course_pix_policies where offering_id='pix-curso'")).rows[0].enabled, false);
  assert.equal(Number((await db.query("select count(*) n from public.course_pix_payments")).rows[0].n), 0);
});

test("oferta habilitada congela valor e repeticao nao duplica", async () => {
  const { db, como, req } = await cenario();
  await db.query("insert into public.course_pix_policies(offering_id,enabled) values('pix-curso',true)");
  await abrirTravaNoBancoIsolado(db);
  const a = (await como(null, "select public.course_pix_prepare($1,$2,$3) v", [U.a1, req, KEY], "service_role")).rows[0].v;
  const b = (await como(null, "select public.course_pix_prepare($1,$2,$3) v", [U.a1, req, KEY], "service_role")).rows[0].v;
  assert.equal(a.amount_cents, 19900); assert.equal(b.id, a.id); assert.equal(b.replayed, true);
  assert.match(a.external_reference, /^course:[0-9a-f-]{36}$/);
  assert.equal(Number((await db.query("select count(*) n from public.course_pix_payments")).rows[0].n), 1);
});

test("cliente alheio nao prepara nem le; payload Pix reaparece na leitura autenticada", async () => {
  const { como, req, db } = await cenario();
  await db.query("insert into public.course_pix_policies(offering_id,enabled) values('pix-curso',true)");
  await abrirTravaNoBancoIsolado(db);
  await assert.rejects(() => como(null, "select public.course_pix_prepare($1,$2,$3)", [U.a2, req, KEY], "service_role"), /inexistente|negado/i);
  const p = (await como(null, "select public.course_pix_prepare($1,$2,$3) v", [U.a1, req, KEY], "service_role")).rows[0].v;
  await como(null, "select public.course_pix_register($1,'pay_test','000201TESTE',now()+interval '1 hour')", [p.id], "service_role");
  const meus = (await como(U.a1, "select public.my_course_enrollment_requests() v")).rows[0].v;
  assert.equal(meus[0].pix.pix_copy_paste, "000201TESTE");
  assert.equal((await como(U.a2, "select public.my_course_enrollment_requests() v")).rows[0].v.length, 0);
});

test("PAYMENT_RECEIVED confirma uma vez; evento repetido e idempotente", async () => {
  const { como, req, db } = await cenario();
  await db.query("insert into public.course_pix_policies(offering_id,enabled) values('pix-curso',true)");
  await abrirTravaNoBancoIsolado(db);
  const p = (await como(null, "select public.course_pix_prepare($1,$2,$3) v", [U.a1, req, KEY], "service_role")).rows[0].v;
  await como(null, "select public.course_pix_register($1,'pay_test',null,null)", [p.id], "service_role");
  const sql = "select public.course_pix_apply_event('evt_1','PAYMENT_RECEIVED','pay_test',$1,19900,'PIX') v";
  assert.equal((await como(null, sql, [p.external_reference], "service_role")).rows[0].v.resultado, "aplicado");
  assert.equal((await como(null, sql, [p.external_reference], "service_role")).rows[0].v.resultado, "duplicado");
  assert.equal((await db.query("select status from public.course_enrollment_requests where id=$1", [req])).rows[0].status, "matriculada");
  assert.equal(Number((await db.query("select count(*) n from public.course_pix_events")).rows[0].n), 1);
});

test("evento financeiro malformado e recusado antes de tocar no pagamento", async () => {
  const { como, req, db } = await cenario();
  await db.query("insert into public.course_pix_policies(offering_id,enabled) values('pix-curso',true)");
  await abrirTravaNoBancoIsolado(db);
  const p = (await como(null, "select public.course_pix_prepare($1,$2,$3) v", [U.a1, req, KEY], "service_role")).rows[0].v;
  await como(null, "select public.course_pix_register($1,'pay_test',null,null)", [p.id], "service_role");
  await assert.rejects(
    () => como(null, "select public.course_pix_apply_event(null,'PAYMENT_RECEIVED','pay_test',$1,19900,'PIX')", [p.external_reference], "service_role"),
    /evento financeiro invalido/i,
  );
  assert.equal((await db.query("select status from public.course_pix_payments where id=$1", [p.id])).rows[0].status, "aguardando_pagamento");
  assert.equal(Number((await db.query("select count(*) n from public.course_pix_events")).rows[0].n), 0);
});

test("PAY-13 impede Pix de curso mesmo com trava global aberta e politica da turma", async () => {
  const { db, como, req } = await cenario();
  await db.query("insert into public.course_pix_policies(offering_id,enabled) values('pix-curso',true)");
  await abrirTravaNoBancoIsolado(db);
  await db.query("update public.pay_runtime_settings set pilot_only=true where singleton");
  await assert.rejects(() => como(null, "select public.course_pix_prepare($1,$2,$3)", [U.a1, req, KEY], "service_role"), /nao habilitado/i);
  assert.equal(Number((await db.query("select count(*) n from public.course_pix_payments")).rows[0].n), 0);
});

test("identidade Asaas divergente nao libera matricula", async () => {
  const { db, como, req } = await cenario();
  await db.query("insert into public.course_pix_policies(offering_id,enabled) values('pix-curso',true)");
  await abrirTravaNoBancoIsolado(db);
  const p = (await como(null, "select public.course_pix_prepare($1,$2,$3) v", [U.a1, req, KEY], "service_role")).rows[0].v;
  await como(null, "select public.course_pix_register($1,'pay_original',null,null)", [p.id], "service_role");
  const resultado = (await como(null, "select public.course_pix_apply_event('evt_outro','PAYMENT_RECEIVED','pay_alheio',$1,19900,'PIX') v", [p.external_reference], "service_role")).rows[0].v;
  assert.equal(resultado.resultado, "divergencia");
  assert.equal((await db.query("select status from public.course_enrollment_requests where id=$1", [req])).rows[0].status, "aguardando_pagamento");
  assert.equal((await db.query("select provider_payment_id from public.course_pix_payments where id=$1", [p.id])).rows[0].provider_payment_id, "pay_original");
});

test("cancelamento de inscricao com cobranca externa exige revisao", async () => {
  const { db, como, req } = await cenario();
  await db.query("insert into public.course_pix_policies(offering_id,enabled) values('pix-curso',true)");
  await abrirTravaNoBancoIsolado(db);
  const p = (await como(null, "select public.course_pix_prepare($1,$2,$3) v", [U.a1, req, KEY], "service_role")).rows[0].v;
  await como(null, "select public.course_pix_register($1,'pay_test',null,null)", [p.id], "service_role");
  await assert.rejects(() => como(U.a1, "select public.cancel_my_course_enrollment_request($1)", [req]), /revisao financeira/i);
  assert.equal((await db.query("select status from public.course_enrollment_requests where id=$1", [req])).rows[0].status, "aguardando_pagamento");
});

test("recebimento manual legitimo permanece; tentativa Pix aberta impede registro manual", async () => {
  const a = await cenario();
  const versao = (await a.db.query("select updated_at from public.course_enrollment_requests where id=$1", [a.req])).rows[0].updated_at;
  const manual = (ctx, req, v, key) => ctx.como(U.owner,
    "select public.admin_register_manual_course_payment($1::uuid,$2::uuid,$3::timestamptz,19900,'pix',current_date,'teste controlado')",
    [key, req, v]);
  await manual(a, a.req, versao, "aaaaaaaa-2222-4111-8111-111111111111");
  assert.equal((await a.db.query("select status from public.course_enrollment_requests where id=$1", [a.req])).rows[0].status, "matriculada");

  const b = await cenario();
  await b.db.query("insert into public.course_pix_policies(offering_id,enabled) values('pix-curso',true)");
  await abrirTravaNoBancoIsolado(b.db);
  await b.como(null, "select public.course_pix_prepare($1,$2,$3)", [U.a1, b.req, KEY], "service_role");
  const v = (await b.db.query("select updated_at from public.course_enrollment_requests where id=$1", [b.req])).rows[0].updated_at;
  await assert.rejects(() => manual(b, b.req, v, "aaaaaaaa-3333-4111-8111-111111111111"), /tentativa Pix/i);
  assert.equal(Number((await b.db.query("select count(*) n from public.course_enrollment_payments")).rows[0].n), 0);
});

test("rollback preserva ate tentativa Pix criando sem identificador Asaas", async () => {
  const { db, como, req } = await cenario();
  await db.query("insert into public.course_pix_policies(offering_id,enabled) values('pix-curso',true)");
  await abrirTravaNoBancoIsolado(db);
  await como(null, "select public.course_pix_prepare($1,$2,$3)", [U.a1, req, KEY], "service_role");
  await assert.rejects(() => db.exec(ROLLBACK_PIX), /rollback bloqueado/i);
  await db.exec("rollback");
  assert.equal(Number((await db.query("select count(*) n from public.course_pix_payments")).rows[0].n), 1);
});

test("estorno retira a matricula operacional e preserva o historico financeiro", async () => {
  const { db, como, req } = await cenario();
  await db.query("insert into public.course_pix_policies(offering_id,enabled) values('pix-curso',true)");
  await abrirTravaNoBancoIsolado(db);
  const p = (await como(null, "select public.course_pix_prepare($1,$2,$3) v", [U.a1, req, KEY], "service_role")).rows[0].v;
  await como(null, "select public.course_pix_register($1,'pay_test',null,null)", [p.id], "service_role");
  await como(null, "select public.course_pix_apply_event('evt_recebido','PAYMENT_RECEIVED','pay_test',$1,19900,'PIX')", [p.external_reference], "service_role");
  assert.equal((await db.query("select status from public.course_enrollment_requests where id=$1", [req])).rows[0].status, "matriculada");
  await como(null, "select public.course_pix_apply_event('evt_estorno','PAYMENT_REFUNDED','pay_test',$1,19900,'PIX')", [p.external_reference], "service_role");
  await como(null, "select public.course_pix_apply_event('evt_estorno','PAYMENT_REFUNDED','pay_test',$1,19900,'PIX')", [p.external_reference], "service_role");
  await como(null, "select public.course_pix_apply_event('evt_recebido_atrasado','PAYMENT_RECEIVED','pay_test',$1,19900,'PIX')", [p.external_reference], "service_role");
  assert.equal((await db.query("select status from public.course_enrollment_requests where id=$1", [req])).rows[0].status, "aguardando_pagamento");
  const op = await db.query("select document->>'status' status from public.op_records where collection='enrollments' and document->>'request_id'=$1", [req]);
  assert.equal(op.rows[0].status, "cancelled");
  assert.equal((await db.query("select status from public.course_pix_payments where id=$1", [p.id])).rows[0].status, "estornado");
});

test("evento Pix antigo nao retira matricula comprovadamente manual", async () => {
  const { db, como, req } = await cenario();
  const versao = (await db.query("select updated_at from public.course_enrollment_requests where id=$1", [req])).rows[0].updated_at;
  await como(U.owner, "select public.admin_register_manual_course_payment($1::uuid,$2::uuid,$3::timestamptz,19900,'pix',current_date,'registro manual')",
    ["aaaaaaaa-4444-4111-8111-111111111111", req, versao]);
  // Representa dado historico sobreposto anterior ao bloqueio; nao e caminho publico de criacao.
  await db.exec("alter table public.course_pix_payments disable trigger course_pix_insert_guard");
  await db.query("insert into public.course_pix_payments(request_id,user_id,offering_id,idempotency_key,external_reference,provider_payment_id,amount_cents,due_date,status,enrollment_outcome) values($1,$2,'pix-curso',$3,'course:legacy-manual','pay_legacy',19900,current_date,'recebido','matriculada')",
    [req, U.a1, "aaaaaaaa-5555-4111-8111-111111111111"]);
  await db.exec("alter table public.course_pix_payments enable trigger course_pix_insert_guard");
  await como(null, "select public.course_pix_apply_event('evt_legacy_refund','PAYMENT_REFUNDED','pay_legacy','course:legacy-manual',19900,'PIX')", [], "service_role");
  assert.equal((await db.query("select status from public.course_enrollment_requests where id=$1", [req])).rows[0].status, "matriculada");
  const op = await db.query("select document->>'status' status from public.op_records where collection='enrollments' and document->>'request_id'=$1", [req]);
  assert.equal(op.rows[0].status, "active");
});
