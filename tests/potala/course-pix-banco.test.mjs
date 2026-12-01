import test from "node:test";
import assert from "node:assert/strict";
import { montar, U } from "./cursos-inscricao-banco.test.mjs";

const KEY = "aaaaaaaa-1111-4111-8111-111111111111";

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
