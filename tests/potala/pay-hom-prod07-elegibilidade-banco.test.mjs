import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/*
 * HOM-PROD-07 | Elegibilidade de pagamento recebido. Banco real em PGlite, TODAS as migrations (incluindo a 202612070003).
 * Garante: o horario de PROCESSAMENTO nao pune o cliente; o horario so e honrado se continuar reservado ao proprio pedido;
 * nunca reserva de novo um horario liberado nem tira o de outro cliente; reavaliacao restrita, auditada e idempotente.
 */
const DIR = new URL("../../supabase/migrations/", import.meta.url);
const MIGRATION = new URL("202612070003_hom_prod07_elegibilidade_pagamento_recebido.sql", DIR);
const ROLLBACK = new URL("../../supabase/rollbacks/202612070003_rollback_hom_prod07_elegibilidade_pagamento_recebido.sql", import.meta.url);
const U = { A: "00000000-0000-0000-0000-0000000000a1", B: "00000000-0000-0000-0000-0000000000b1", OWNER: "00000000-0000-0000-0000-0000000000f1" };
const OFERTA = "hp07-oferta";

async function montar() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth; create schema extensions; create schema storage;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz default now(), deleted_at timestamptz, raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
    create function auth.role() returns text language sql stable as $$ select 'authenticated' $$;
    create table storage.buckets(id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text, metadata jsonb);
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql immutable as $x$ select string_to_array(name, '/') $x$;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  `);
  for (const a of readdirSync(DIR).sort()) await db.exec(readFileSync(new URL(a, DIR), "utf8"));
  await db.exec("grant usage on schema public, auth to anon, authenticated, service_role; grant execute on function auth.uid() to anon, authenticated, service_role");
  for (const [k, e] of [["A", "a"], ["B", "b"], ["OWNER", "owner"]]) await db.query("insert into auth.users(id, email) values ($1,$2)", [U[k], `${e}@hp07.test`]);
  return db;
}
const db = await montar();
after(async () => { await db.close(); });

async function tx(fn) { await db.exec("begin"); try { return await fn(); } finally { await db.exec("rollback"); } }
async function como(papel, uid, sql, params = []) {
  await db.exec("savepoint cmd");
  try {
    await db.exec(`set local role ${papel}`);
    await db.query("select set_config('test.uid', $1, true)", [uid ?? ""]);
    const r = await db.query(sql, params);
    await db.exec("reset role");
    await db.exec("release savepoint cmd");
    return { ok: true, rows: r.rows };
  } catch (e) {
    await db.exec("rollback to savepoint cmd");
    await db.exec("reset role");
    return { ok: false, code: e.code, message: String(e.message) };
  }
}
const svc = (sql, params) => como("service_role", null, sql, params);
const um = async (sql, params = []) => (await db.query(sql, params)).rows[0];

async function semear() {
  const ids = {};
  await db.query("update public.pay_runtime_settings set charges_enabled = true");
  await db.query("insert into public.op_records(collection,id,document) values ('profiles','prof-A',jsonb_build_object('id','prof-A','display_name','Profissional','active',true,'published',true,'roles',jsonb_build_array('professional'))),('activity_definitions','hp07-def',jsonb_build_object('id','hp07-def','kind','appointment','title',$1::text)),('activity_offerings',$1::text,jsonb_build_object('id',$1::text,'definition_id','hp07-def','active',true,'published',true,'professional_id','prof-A'))", [OFERTA]);
  await db.query("insert into public.appointment_service_prices(offering_id, amount_cents, active) values ($1, 15000, true)", [OFERTA]);
  for (const k of ["A", "B"]) {
    const r = await db.query(`insert into public.appointment_requests(idempotency_key, service, modality, requester_name, contact_type, contact, preferred_date, preferred_period, requester_user_id, offering_id)
      values (gen_random_uuid(), 'Atendimento teste', 'online', $1, 'email', $2, current_date + 3, 'tarde', $3, $4) returning id`, [`Cliente ${k}`, `${k.toLowerCase()}@hp07.test`, U[k], OFERTA]);
    const s = await db.query(`insert into public.appointment_slots(offering_id, professional_profile_id, starts_at, ends_at, status, held_by_request_id, created_by)
      values ($1, $2, now() + interval '3 days' + ('${k}' = 'B')::int * interval '2 hours', now() + interval '3 days 1 hour' + ('${k}' = 'B')::int * interval '2 hours', 'held', $3, $4) returning id`, [OFERTA, "prof-A", r.rows[0].id, U.OWNER]);
    await db.query("update public.appointment_requests set appointment_slot_id = $1 where id = $2", [s.rows[0].id, r.rows[0].id]);
    ids[k] = { req: r.rows[0].id, slot: s.rows[0].id };
  }
  await db.query(`insert into public.pay_pilot_authorizations(request_id,user_id,expires_at,enabled,created_by)
    values ($1,$2,now()+interval '2 hours',true,$3),($4,$5,now()+interval '2 hours',true,$3)`, [ids.A.req, U.A, U.OWNER, ids.B.req, U.B]);
  return ids;
}
const KEY = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let evN = 0;
const prov = (pay) => `pay_${pay.id.slice(0, 8)}`;
async function preparar(k, ids, n = k === "A" ? 1 : 2) {
  const r = await svc("select public.pay_prepare_appointment_payment($1,$2,$3,30) as v", [U[k], ids[k].req, KEY(n)]);
  assert.equal(r.ok, true, r.message);
  return r.rows[0].v;
}
async function registrar(p) {
  const reg = await svc("select public.pay_register_provider_charge($1,$2,'000201',now() + interval '1 day') as v", [p.id, prov(p)]);
  assert.equal(reg.ok, true, reg.message);
}
async function evento(pay, ev, { valor = 15000, original = null, tipo = "PIX", id = null, ref = undefined, criado = "2026-11-25 10:00:00" } = {}) {
  const r = await svc("select public.pay_apply_webhook_event($1,$2,$3,$4,$5,$6,$7,$8,$9) as v",
    [id ?? `evt_${++evN}`, ev, criado, prov(pay), ref === undefined ? pay.external_reference : ref, valor, original, "X", tipo]);
  assert.equal(r.ok, true, r.message);
  return r.rows[0].v.resultado;
}
async function pagoAte(k, ids, n) { const p = await preparar(k, ids, n); await registrar(p); await evento(p, "PAYMENT_CREATED"); return p; }
const expirar = (p, h = "1 minute") => db.query(`update public.appointment_payments set hold_expires_at = now() - interval '${h}' where id = $1`, [p.id]);
const linha = (id) => um("select status, reservation_outcome, eligibility_basis, eligibility_decided_at, provider_event_at, received_at, hold_expires_at from public.appointment_payments where id=$1", [id]);
const slotDe = (id) => um("select status, held_by_request_id from public.appointment_slots where id=$1", [id]);
const permite = async (req) => (await svc("select public.pay_payment_allows_confirmation($1) as v", [req])).rows[0].v;
const revisoes = async (id, kind) => (await db.query("select kind, resolved_at, resolved_note, detail from public.pay_reconciliation_log where payment_id=$1 and kind=$2 order by id", [id, kind])).rows;
const nEventos = async (id) => (await um("select count(*)::int n from public.appointment_payment_events where payment_id=$1", [id])).n;
async function ownerAtivo() { await db.query("insert into public.users(id,email,name,role,active) values ($1,$2,'Owner','owner',true) on conflict (id) do update set role='owner',active=true", [U.OWNER, "owner@hp07.test"]); }

/* ---------------- Regra nova: dentro do prazo, atraso de processamento e pagamento tardio ---------------- */
test("dentro do prazo | recebido com a reserva valida e elegivel (no_prazo), sem revisao informativa", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  assert.equal(await evento(p, "PAYMENT_RECEIVED"), "aplicado");
  const e = await linha(p.id);
  assert.deepEqual([e.status, e.reservation_outcome, e.eligibility_basis], ["recebido", "elegivel", "no_prazo"]);
  assert.ok(e.eligibility_decided_at);
  assert.equal(await permite(ids.A.req), true);
  assert.equal((await revisoes(p.id, "pago_apos_prazo_reserva_mantida")).length, 0);
  assert.equal((await revisoes(p.id, "pago_sem_atendimento")).length, 0);
}));

test("webhook atrasado | reserva vencida, horario ainda do proprio pedido: honra, audita e distingue os quatro instantes", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await expirar(p);
  assert.equal(await evento(p, "PAYMENT_RECEIVED", { criado: "2026-11-25 10:00:00" }), "aplicado");
  const e = await linha(p.id);
  assert.deepEqual([e.status, e.reservation_outcome, e.eligibility_basis], ["recebido", "elegivel", "apos_prazo_reserva_mantida"]);
  assert.equal(await permite(ids.A.req), true);
  // Instantes distintos: evento do Asaas (Brasilia, UTC-3), processamento (agora) e expiracao da reserva (passado).
  assert.equal(new Date(e.provider_event_at).toISOString(), "2026-11-25T13:00:00.000Z");
  assert.ok(new Date(e.eligibility_decided_at) > new Date(e.hold_expires_at), "processado depois do prazo");
  assert.notEqual(new Date(e.provider_event_at).getTime(), new Date(e.eligibility_decided_at).getTime());
  const rev = await revisoes(p.id, "pago_apos_prazo_reserva_mantida");
  assert.equal(rev.length, 1);
  assert.equal(rev[0].resolved_at, null, "o Owner enxerga e da baixa");
  assert.equal(rev[0].detail.horario, "mantido_ao_proprio_pedido");
  assert.equal((await revisoes(p.id, "pago_sem_atendimento")).length, 0);
  assert.equal((await slotDe(ids.A.slot)).held_by_request_id, ids.A.req, "horario intocado");
}));

test("pagamento realmente tardio | reserva vencida ha horas, horario ainda do pedido: tambem honra (politica a aprovar)", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await expirar(p, "5 hours");
  await evento(p, "PAYMENT_RECEIVED");
  assert.equal((await linha(p.id)).reservation_outcome, "elegivel");
  assert.equal((await linha(p.id)).eligibility_basis, "apos_prazo_reserva_mantida");
}));

test("reserva confirmada (booked) para o proprio pedido | elegivel no_prazo mesmo apos hold_expires_at", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await expirar(p);
  await db.query("update public.appointment_slots set status='booked' where id=$1", [ids.A.slot]);
  await evento(p, "PAYMENT_RECEIVED");
  const e = await linha(p.id);
  assert.deepEqual([e.reservation_outcome, e.eligibility_basis], ["elegivel", "no_prazo"]);
}));

/* ---------------- Casos em que NAO honra: nunca reserva de novo, nunca tira de terceiro ---------------- */
test("horario liberado | recebido depois da liberacao fica pagamento_tardio, revisao aberta e o horario NAO e reservado de novo", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await expirar(p);
  await db.query("update public.appointment_slots set status='available', held_by_request_id=null where id=$1", [ids.A.slot]);
  await evento(p, "PAYMENT_RECEIVED");
  const e = await linha(p.id);
  assert.deepEqual([e.status, e.reservation_outcome, e.eligibility_basis], ["recebido", "pagamento_tardio", null]);
  assert.equal(await permite(ids.A.req), false);
  assert.equal((await revisoes(p.id, "pago_sem_atendimento")).length, 1);
  assert.deepEqual(await slotDe(ids.A.slot), { status: "available", held_by_request_id: null }, "nao reserva de novo");
}));

test("horario de outro cliente | nunca e retirado: recebido vira pagamento_tardio e o terceiro segue com o horario", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await expirar(p);
  const c = await um(`insert into public.appointment_requests(idempotency_key, service, modality, requester_name, contact_type, contact, preferred_date, preferred_period, requester_user_id, offering_id)
    values (gen_random_uuid(), 'Atendimento teste', 'online', 'Terceiro', 'email', 'c@hp07.test', current_date + 3, 'tarde', $1, $2) returning id`, [U.B, OFERTA]);
  await db.query("update public.appointment_slots set held_by_request_id=$1 where id=$2", [c.id, ids.A.slot]);
  await evento(p, "PAYMENT_RECEIVED");
  assert.equal((await linha(p.id)).reservation_outcome, "pagamento_tardio");
  assert.equal((await slotDe(ids.A.slot)).held_by_request_id, c.id, "horario do terceiro intocado");
  assert.equal(await permite(ids.A.req), false);
}));

test("atendimento cancelado | recebido depois do cancelamento e pagamento_tardio, nunca confirma", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await db.exec("alter table public.appointment_requests disable trigger appointment_requests_pay_guard_cancel");
  await db.query("update public.appointment_requests set status='cancelada' where id=$1", [ids.A.req]);
  await db.exec("alter table public.appointment_requests enable trigger appointment_requests_pay_guard_cancel");
  await evento(p, "PAYMENT_RECEIVED");
  assert.equal((await linha(p.id)).reservation_outcome, "pagamento_tardio");
  assert.equal(await permite(ids.A.req), false);
}));

test("horario ja passado | atendimento que nao pode mais ocorrer nao e confirmado", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await db.exec("alter table public.appointment_slots disable trigger all");
  await db.query("update public.appointment_slots set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour' where id=$1", [ids.A.slot]);
  await db.exec("alter table public.appointment_slots enable trigger all");
  await evento(p, "PAYMENT_RECEIVED");
  assert.equal((await linha(p.id)).reservation_outcome, "pagamento_tardio");
  assert.equal(await permite(ids.A.req), false);
}));

test("oferta ou profissional divergentes | nao honra", () => tx(async () => {
  for (const alterar of [
    "update public.appointment_slots set offering_id='outra-oferta' where id=$1",
    "update public.appointment_slots set professional_profile_id='prof-outro' where id=$1",
  ]) {
    await db.exec("savepoint s1");
    const ids = await semear();
    // A checagem de profissional so existe quando o pedido ja tem profissional definido.
    await db.query("update public.appointment_requests set professional_profile_id='prof-A' where id=$1", [ids.A.req]);
    const p = await pagoAte("A", ids);
    await db.exec("alter table public.appointment_slots disable trigger all");
    await db.query(alterar, [ids.A.slot]);
    await db.exec("alter table public.appointment_slots enable trigger all");
    await evento(p, "PAYMENT_RECEIVED");
    assert.equal((await linha(p.id)).reservation_outcome, "pagamento_tardio", alterar);
    await db.exec("rollback to savepoint s1");
  }
}));

test("valor, referencia e meio divergentes | viram divergente/revisao e nunca elegivel, mesmo com horario mantido", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  assert.equal(await evento(p, "PAYMENT_RECEIVED", { valor: 100 }), "divergencia");
  assert.deepEqual([(await linha(p.id)).status, (await linha(p.id)).reservation_outcome], ["divergente", "pendente"]);
  assert.equal(await permite(ids.A.req), false);
  const q = await pagoAte("B", ids);
  assert.equal(await evento(q, "PAYMENT_RECEIVED", { ref: "appointment:outra" }), "divergencia");
  assert.equal((await linha(q.id)).status, "divergente");
  assert.equal(await permite(ids.B.req), false);
}));

test("estorno e contestacao | pagamento elegivel vai para revisao e perde a elegibilidade", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await expirar(p);
  await evento(p, "PAYMENT_RECEIVED");
  assert.equal(await permite(ids.A.req), true);
  await evento(p, "PAYMENT_REFUND_IN_PROGRESS");
  assert.equal((await linha(p.id)).reservation_outcome, "revisao");
  assert.equal(await permite(ids.A.req), false);
  const q = await pagoAte("B", ids);
  await evento(q, "PAYMENT_RECEIVED");
  await evento(q, "PAYMENT_CHARGEBACK_REQUESTED");
  assert.deepEqual([(await linha(q.id)).status, (await linha(q.id)).reservation_outcome], ["em_contestacao", "revisao"]);
}));

/* ---------------- Idempotencia e ordem ---------------- */
test("evento duplicado | mesmo id nao reaplica, nao duplica revisao nem muda auditoria", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await expirar(p);
  assert.equal(await evento(p, "PAYMENT_RECEIVED", { id: "evt_dup" }), "aplicado");
  const antes = await linha(p.id); const n = await nEventos(p.id);
  assert.equal(await evento(p, "PAYMENT_RECEIVED", { id: "evt_dup" }), "duplicado");
  assert.deepEqual(await linha(p.id), antes);
  assert.equal(await nEventos(p.id), n);
  assert.equal((await revisoes(p.id, "pago_apos_prazo_reserva_mantida")).length, 1);
}));

test("reprocessamento | outro id com o mesmo recebimento e sem_mudanca e preserva base e instantes", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await expirar(p);
  await evento(p, "PAYMENT_RECEIVED", { criado: "2026-11-25 10:00:00" });
  const antes = await linha(p.id);
  assert.equal(await evento(p, "PAYMENT_RECEIVED", { criado: "2026-11-25 11:30:00" }), "sem_mudanca");
  assert.deepEqual(await linha(p.id), antes);
  assert.equal((await revisoes(p.id, "pago_apos_prazo_reserva_mantida")).length, 1);
}));

test("fora de ordem | CREATED/CONFIRMED depois de RECEIVED sao obsoletos e nao desfazem a elegibilidade", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await evento(p, "PAYMENT_RECEIVED");
  assert.equal(await evento(p, "PAYMENT_CONFIRMED"), "obsoleto");
  assert.equal(await evento(p, "PAYMENT_CREATED"), "obsoleto"); // regressao de estado e obsoleta no motor original
  const e = await linha(p.id);
  assert.deepEqual([e.status, e.reservation_outcome], ["recebido", "elegivel"]);
  assert.equal(await permite(ids.A.req), true);
}));

test("confirmado antes de recebido | so o recebimento decide a elegibilidade", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await evento(p, "PAYMENT_CONFIRMED");
  assert.deepEqual([(await linha(p.id)).status, (await linha(p.id)).reservation_outcome], ["confirmado", "pendente"]);
  assert.equal(await permite(ids.A.req), false);
  await expirar(p);
  await evento(p, "PAYMENT_RECEIVED");
  assert.equal((await linha(p.id)).reservation_outcome, "elegivel");
}));

/* ---------------- Concorrencia possivel entre cancelamento/liberacao e pagamento ---------------- */
test("tentativa cancelada anterior + cobranca viva | liberar o horario vencido e bloqueado e o recebimento posterior e honrado (caso do piloto)", () => tx(async () => {
  const ids = await semear();
  const velha = await preparar("A", ids, 1);
  assert.equal((await svc("select public.pay_fail_creation($1,'cliente_sem_documento')", [velha.id])).ok, true);
  assert.equal((await linha(velha.id)).status, "cancelado");
  const viva = await preparar("A", ids, 11);
  assert.notEqual(viva.id, velha.id);
  await registrar(viva); await evento(viva, "PAYMENT_CREATED");
  await expirar(velha, "2 hours"); await expirar(viva);
  const lib = await svc("select public.pay_release_expired_hold($1, now()) v", [velha.id]);
  assert.equal(lib.rows[0].v, "outra_cobranca_aberta");
  assert.equal((await slotDe(ids.A.slot)).held_by_request_id, ids.A.req, "horario preservado");
  await evento(viva, "PAYMENT_RECEIVED");
  assert.deepEqual([(await linha(viva.id)).reservation_outcome, (await linha(viva.id)).eligibility_basis], ["elegivel", "apos_prazo_reserva_mantida"]);
  assert.equal(await permite(ids.A.req), true);
  assert.equal((await svc("select public.pay_release_expired_hold($1, now()) v", [velha.id])).rows[0].v, "outra_cobranca_aberta", "recebido tambem bloqueia a liberacao");
  assert.equal((await slotDe(ids.A.slot)).held_by_request_id, ids.A.req);
}));

test("cancelamento antes do pagamento | DELETED cancela e RECEIVED depois diverge (dinheiro em cobranca cancelada vai para revisao)", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await expirar(p);
  await evento(p, "PAYMENT_DELETED");
  assert.equal((await linha(p.id)).status, "cancelado");
  assert.equal(await evento(p, "PAYMENT_RECEIVED"), "divergencia");
  assert.deepEqual([(await linha(p.id)).status, (await linha(p.id)).reservation_outcome], ["divergente", "pendente"]);
  assert.equal(await permite(ids.A.req), false);
  assert.equal((await revisoes(p.id, "divergencia_financeira")).length, 1);
}));

/* ---------------- Reavaliacao oficial ---------------- */
async function tardioComHorarioMantido(ids) { // estado herdado da regra antiga: recebido + tardio com o horario ainda do pedido
  const p = await pagoAte("A", ids);
  await expirar(p);
  await db.exec("alter table public.appointment_payments disable trigger appointment_payments_review_on_change");
  await evento(p, "PAYMENT_RECEIVED");
  await db.query("update public.appointment_payments set reservation_outcome='pagamento_tardio', eligibility_basis=null where id=$1", [p.id]);
  await db.exec("alter table public.appointment_payments enable trigger appointment_payments_review_on_change");
  await svc("select public.pay_log_review($1,$2,'pago_sem_atendimento','{}'::jsonb)", [p.id, prov(p)]);
  return p;
}

test("reavaliacao | promove recebido+tardio com horario mantido: audita, fecha a revisao antiga, nao cria evento nem muda estado", () => tx(async () => {
  const ids = await semear();
  const p = await tardioComHorarioMantido(ids);
  const eventos = await nEventos(p.id);
  const r = await svc("select public.pay_reevaluate_eligibility($1,$2,'horario seguia reservado ao pedido') v", [p.id, U.OWNER]);
  assert.equal(r.ok, true, r.message);
  assert.equal(r.rows[0].v.resultado, "reavaliado");
  const e = await linha(p.id);
  assert.deepEqual([e.status, e.reservation_outcome, e.eligibility_basis], ["recebido", "elegivel", "reavaliado_reserva_mantida"]);
  assert.equal(await permite(ids.A.req), true);
  assert.equal(await nEventos(p.id), eventos, "nenhum evento fabricado ou apagado");
  const aud = await revisoes(p.id, "reavaliacao_elegibilidade");
  assert.equal(aud.length, 1); assert.ok(aud[0].resolved_at); assert.match(aud[0].resolved_note, /horario seguia reservado/);
  assert.equal(aud[0].detail.ator, U.OWNER);
  assert.ok((await revisoes(p.id, "pago_sem_atendimento"))[0].resolved_at, "revisao antiga fechada com nota");
  // idempotente: segunda chamada nao muda nada nem duplica auditoria
  const antes = await linha(p.id);
  const r2 = await svc("select public.pay_reevaluate_eligibility($1,$2,'de novo') v", [p.id, U.OWNER]);
  assert.deepEqual([r2.rows[0].v.resultado, r2.rows[0].v.motivo], ["nao_aplicavel", "ja_elegivel"]);
  assert.deepEqual(await linha(p.id), antes);
  assert.equal((await revisoes(p.id, "reavaliacao_elegibilidade")).length, 1);
}));

test("reavaliacao | horario liberado ou de terceiro: mantem tardio, nao reserva de novo, revisao segue aberta", () => tx(async () => {
  const ids = await semear();
  const p = await tardioComHorarioMantido(ids);
  await db.query("update public.appointment_slots set status='available', held_by_request_id=null where id=$1", [ids.A.slot]);
  const r = await svc("select public.pay_reevaluate_eligibility($1,$2,'tentativa') v", [p.id, U.OWNER]);
  assert.deepEqual([r.rows[0].v.resultado, r.rows[0].v.motivo], ["mantido", "horario_liberado"]);
  assert.equal((await linha(p.id)).reservation_outcome, "pagamento_tardio");
  assert.deepEqual(await slotDe(ids.A.slot), { status: "available", held_by_request_id: null });
  assert.equal((await revisoes(p.id, "pago_sem_atendimento"))[0].resolved_at, null);
  assert.equal((await revisoes(p.id, "reavaliacao_elegibilidade")).length, 0);
}));

test("reavaliacao | so recebido+pagamento_tardio; justificativa obrigatoria; revisao e divergencia nunca promovidas", () => tx(async () => {
  const ids = await semear();
  const aguardando = await pagoAte("A", ids);
  assert.equal((await svc("select public.pay_reevaluate_eligibility($1,$2,'x') v", [aguardando.id, U.OWNER])).rows[0].v.motivo, "pagamento_nao_recebido");
  const p = await tardioComHorarioMantido(ids);
  for (const nota of ["", "   ", "x".repeat(201)]) {
    const r = await svc("select public.pay_reevaluate_eligibility($1,$2,$3) v", [p.id, U.OWNER, nota]);
    assert.equal(r.ok, false); assert.equal(r.code, "22023");
  }
  await db.query("update public.appointment_payments set reservation_outcome='revisao' where id=$1", [p.id]);
  assert.equal((await svc("select public.pay_reevaluate_eligibility($1,$2,'x') v", [p.id, U.OWNER])).rows[0].v.motivo, "estado_revisao");
  assert.equal((await svc("select public.pay_reevaluate_eligibility($1,$2,'x') v", [crypto.randomUUID(), U.OWNER])).rows[0].v.resultado, "inexistente");
}));

/* ---------------- Privilegios, RLS e utilitarios ---------------- */
test("privilegios | funcoes financeiras novas so para service_role; unica porta autenticada exige Owner ativo", async () => {
  const sigs = { pay_parse_provider_time: "(text)", pay_evaluate_eligibility: "(uuid, timestamptz)", pay_reevaluate_eligibility: "(uuid, uuid, text)", admin_pay_reevaluate_eligibility: "(uuid, text)" };
  for (const [nome, assin] of Object.entries(sigs)) {
    const sig = `public.${nome}${assin}`;
    const q = async (papel) => (await db.query("select has_function_privilege($1,$2::regprocedure,'execute') v", [papel, sig])).rows[0].v;
    assert.equal(await q("anon"), false, `anon ${nome}`);
    assert.equal(await q("service_role"), true, `service_role ${nome}`);
    assert.equal(await q("authenticated"), nome === "admin_pay_reevaluate_eligibility", `authenticated ${nome}`);
    const f = await um("select prosecdef, proconfig from pg_proc where oid=$1::regprocedure", [sig]);
    if (nome !== "pay_parse_provider_time") assert.equal(f.prosecdef, true);
    assert.ok((f.proconfig ?? []).some((c) => /^search_path=/.test(c)), `${nome} com search_path fixo`);
  }
});

test("admin | cliente comum e anon nao reavaliam; Owner ativo reavalia pela porta autenticada", () => tx(async () => {
  const ids = await semear();
  const p = await tardioComHorarioMantido(ids);
  await ownerAtivo();
  const cliente = await como("authenticated", U.A, "select public.admin_pay_reevaluate_eligibility($1,'x') v", [p.id]);
  assert.equal(cliente.ok, false); assert.equal(cliente.code, "42501");
  const anon = await como("anon", null, "select public.admin_pay_reevaluate_eligibility($1,'x') v", [p.id]);
  assert.equal(anon.ok, false); assert.equal(anon.code, "42501");
  assert.equal((await linha(p.id)).reservation_outcome, "pagamento_tardio");
  const dono = await como("authenticated", U.OWNER, "select public.admin_pay_reevaluate_eligibility($1,'Owner conferiu o horario') v", [p.id]);
  assert.equal(dono.ok, true, dono.message);
  assert.equal(dono.rows[0].v.resultado, "reavaliado");
  assert.equal((await revisoes(p.id, "reavaliacao_elegibilidade"))[0].detail.ator, U.OWNER);
}));

test("RLS | outro cliente nao le o pagamento e cliente nenhum altera colunas de elegibilidade", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await evento(p, "PAYMENT_RECEIVED");
  const b = await como("authenticated", U.B, "select eligibility_basis from public.appointment_payments where id=$1", [p.id]);
  assert.equal(b.ok === false || b.rows.length === 0, true, "B nao enxerga o pagamento de A");
  for (const u of [U.A, U.B]) {
    const w = await como("authenticated", u, "update public.appointment_payments set reservation_outcome='elegivel', eligibility_basis='no_prazo' where id=$1", [p.id]);
    assert.equal(w.ok === false || (await db.query("select 1 from public.appointment_payments where id=$1 and eligibility_basis is distinct from 'no_prazo'", [p.id])).rows.length === 1, true);
  }
  const anon = await como("anon", null, "select count(*)::int n from public.appointment_payments");
  assert.equal(anon.ok === false || anon.rows[0].n === 0, true);
}));

test("pay_parse_provider_time | horario de Brasilia; formato invalido ou data impossivel viram nulo", async () => {
  const v = async (t) => (await db.query("select public.pay_parse_provider_time($1) v", [t])).rows[0].v;
  assert.equal(new Date(await v("2026-12-07 09:59:14")).toISOString(), "2026-12-07T12:59:14.000Z");
  for (const t of [null, "", "2026-12-07", "2026-12-07T09:59:14Z", "2026-13-45 25:61:61", "ontem", "2026-12-07 09:59:14; drop table x"]) assert.equal(await v(t), null, String(t));
});

/* ---------------- Migration e rollback ---------------- */
test("migration | nao altera preco, travas, cron, politica, nem apaga/escreve dados financeiros", () => {
  const sql = readFileSync(MIGRATION, "utf8");
  assert.doesNotMatch(sql, /charges_enabled|pilot_only|cron\.|appointment_service_prices|pay_pilot_authorizations/i);
  assert.doesNotMatch(sql, /\b(delete\s+from|truncate|drop\s+table)\b/i);
  assert.doesNotMatch(sql, /insert\s+into\s+public\.appointment_payment_events\s*\(provider_event_id,\s*payment_id[^;]*'(REAVALIACAO|MANUAL)/i);
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;/m);
});

test("rollback | restaura o texto da PAY-01, remove o novo e recusa se houver auditoria; colunas e dados ficam", async () => {
  const sql = readFileSync(ROLLBACK, "utf8");
  assert.match(sql, /pay\.hold_expires_at >= now\(\)/, "volta a regra original");
  assert.match(sql, /drop function public\.admin_pay_reevaluate_eligibility/);
  assert.doesNotMatch(sql, /drop column|drop table|delete from|truncate/i);
  // execucao real: banco com a migration, depois rollback, depois estado coerente.
  const b = await montar();
  try {
    await b.exec(sql);
    const fn = (await b.query("select count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and proname in ('pay_evaluate_eligibility','pay_reevaluate_eligibility','admin_pay_reevaluate_eligibility','pay_parse_provider_time')")).rows[0].n;
    assert.equal(fn, 0);
    const cols = (await b.query("select count(*)::int n from information_schema.columns where table_name='appointment_payments' and column_name in ('eligibility_basis','eligibility_decided_at','provider_event_at')")).rows[0].n;
    assert.equal(cols, 3, "auditoria preservada");
    const def = (await b.query("select pg_get_functiondef('public.pay_apply_webhook_event(text,text,text,text,text,integer,integer,text,text)'::regprocedure) d")).rows[0].d;
    assert.match(def, /hold_expires_at >= now\(\)/);
    assert.doesNotMatch(def, /pay_evaluate_eligibility/);
  } finally { await b.close(); }
  // recusa quando ha auditoria da HOM-PROD-07
  const c = await montar();
  try {
    await c.query("update public.pay_runtime_settings set charges_enabled=true");
    await c.query("insert into public.pay_reconciliation_log(kind, detail) values ('reavaliacao_elegibilidade','{}'::jsonb)");
    await assert.rejects(c.exec(sql), /auditoria da HOM-PROD-07/);
  } finally { await c.close(); }
});
