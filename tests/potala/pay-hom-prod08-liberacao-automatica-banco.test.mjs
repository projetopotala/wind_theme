import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/*
 * HOM-PROD-08 | Liberacao automatica apos pagamento (atendimentos). Banco real em PGlite com TODAS as migrations.
 * Garante: chave propria nasce desligada; Pix pendente/agendado nunca libera; recebimento elegivel confirma a reserva pelo
 * MESMO nucleo do Owner com ator de sistema restrito, de forma atomica, idempotente e auditada; qualquer condicao ausente
 * deixa tudo intacto e abre pendencia do Owner; falha transitoria e recuperavel; a sala segue a regra -15/+30 min.
 */
const DIR = new URL("../../supabase/migrations/", import.meta.url);
const ROLLBACK = new URL("../../supabase/rollbacks/202612070004_rollback_hom_prod08_liberacao_automatica.sql", import.meta.url);
// md5 de pg_get_functiondef conferidos no banco OFICIAL em 07/12/2026 (antes da HOM-PROD-08).
const PROD = { core: "25c9b15bcad0350b4ca5cb3c3e72a137", wrapper: "50d2d2b46c3ba6e390ab40f13314d8e5", sala: "4ee2be45eef93deb106d58a981274cf6" };
const U = { A: "00000000-0000-0000-0000-0000000000a1", B: "00000000-0000-0000-0000-0000000000b1", OWNER: "00000000-0000-0000-0000-0000000000f1" };
const OFERTA = "hp08-oferta";

async function montar(ate) {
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
  for (const a of readdirSync(DIR).sort()) {
    if (ate && a >= ate) break;
    await db.exec(readFileSync(new URL(a, DIR), "utf8"));
  }
  await db.exec("grant usage on schema public, auth to anon, authenticated, service_role; grant execute on function auth.uid() to anon, authenticated, service_role");
  for (const [k, e] of [["A", "a"], ["B", "b"], ["OWNER", "owner"]]) await db.query("insert into auth.users(id, email) values ($1,$2)", [U[k], `${e}@hp08.test`]);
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
const n = async (sql, params = []) => Number((await um(sql, params)).n);

/** Cenario: dois clientes (A e B), cada um com pedido online + horario 'held'. minutos = antecedencia do inicio de A. */
async function semear({ minutosA = 3 * 24 * 60, ligar = true } = {}) {
  const ids = {};
  await db.query("update public.pay_runtime_settings set charges_enabled = true");
  await db.query(`insert into public.op_records(collection,id,document) values
    ('profiles','prof-A',jsonb_build_object('id','prof-A','display_name','Profissional','active',true,'published',true,'roles',jsonb_build_array('professional'))),
    ('activity_definitions','hp08-def',jsonb_build_object('id','hp08-def','kind','appointment','title',$1::text)),
    ('activity_offerings',$1::text,jsonb_build_object('id',$1::text,'definition_id','hp08-def','active',true,'published',true,'professional_id','prof-A','mode','online'))`, [OFERTA]);
  await db.query("insert into public.appointment_service_prices(offering_id, amount_cents, active) values ($1, 15000, true)", [OFERTA]);
  await db.query("insert into public.pay_offering_policies(offering_id, enabled, require_prepayment, updated_by) values ($1, true, true, $2)", [OFERTA, U.OWNER]);
  for (const k of ["A", "B"]) {
    const r = await db.query(`insert into public.appointment_requests(idempotency_key, service, modality, requester_name, contact_type, contact, preferred_date, preferred_period, requester_user_id, offering_id)
      values (gen_random_uuid(), 'Atendimento teste', 'online', $1, 'email', $2, current_date + 3, 'tarde', $3, $4) returning id`, [`Cliente ${k}`, `${k.toLowerCase()}@hp08.test`, U[k], OFERTA]);
    const min = k === "A" ? minutosA : 4 * 24 * 60;
    const s = await db.query(`insert into public.appointment_slots(offering_id, professional_profile_id, starts_at, ends_at, status, held_by_request_id, created_by)
      values ($1, 'prof-A', now() + make_interval(mins => $2::int), now() + make_interval(mins => $2::int + 60), 'held', $3, $4) returning id`, [OFERTA, min, r.rows[0].id, U.OWNER]);
    await db.query("update public.appointment_requests set appointment_slot_id = $1 where id = $2", [s.rows[0].id, r.rows[0].id]);
    ids[k] = { req: r.rows[0].id, slot: s.rows[0].id };
  }
  await db.query(`insert into public.pay_pilot_authorizations(request_id,user_id,expires_at,enabled,created_by)
    values ($1,$2,now()+interval '2 hours',true,$3),($4,$5,now()+interval '2 hours',true,$3)`, [ids.A.req, U.A, U.OWNER, ids.B.req, U.B]);
  if (ligar) await db.query("update public.pay_auto_confirm_settings set enabled = true");
  return ids;
}
const KEY = (k) => `00000000-0000-4000-8000-${String(k).padStart(12, "0")}`;
let evN = 0;
const prov = (pay) => `pay_${pay.id.slice(0, 8)}`;
async function preparar(k, ids) {
  /* FIN-PROD-10B: cobranca NOVA exige 30 min de folga ate o horario. Estes testes exercitam a SALA (janelas curtas):
     a cobranca nasce com o horario distante e o horario volta ao valor do teste, com o prazo igual ao de antes (menor entre 30 min e o inicio). */
  const orig = (await db.query("select starts_at, ends_at from public.appointment_slots where id=$1", [ids[k].slot])).rows[0];
  await db.query("update public.appointment_slots set starts_at = now() + interval '3 hours', ends_at = now() + interval '4 hours' where id = $1", [ids[k].slot]);
  const r = await svc("select public.pay_prepare_appointment_payment($1,$2,$3,30) as v", [U[k], ids[k].req, KEY(k === "A" ? 1 : 2)]);
  assert.equal(r.ok, true, r.message);
  const p = r.rows[0].v;
  await db.query("update public.appointment_slots set starts_at = $2, ends_at = $3 where id = $1", [ids[k].slot, orig.starts_at, orig.ends_at]);
  await db.query("update public.appointment_payments set hold_expires_at = least(hold_expires_at, $2::timestamptz) where id = $1", [p.id, orig.starts_at]);
  const reg = await svc("select public.pay_register_provider_charge($1,$2,'000201',now() + interval '1 day') as v", [p.id, prov(p)]);
  assert.equal(reg.ok, true, reg.message);
  return p;
}
async function evento(pay, ev, { valor = 15000, id = null, criado = "2026-12-07 10:00:00" } = {}) {
  const r = await svc("select public.pay_apply_webhook_event($1,$2,$3,$4,$5,$6,$7,$8,$9) as v",
    [id ?? `evt_${++evN}`, ev, criado, prov(pay), pay.external_reference, valor, null, "X", "PIX"]);
  assert.equal(r.ok, true, r.message);
  return r.rows[0].v.resultado;
}
async function pagoAte(k, ids) { const p = await preparar(k, ids); await evento(p, "PAYMENT_CREATED"); return p; }
async function recebido(k, ids) { const p = await pagoAte(k, ids); assert.equal(await evento(p, "PAYMENT_RECEIVED"), "aplicado"); return p; }
const auto = async (id) => { const r = await svc("select public.pay_auto_confirm_reservation($1) as v", [id]); assert.equal(r.ok, true, r.message); return r.rows[0].v; };
const pedido = (id) => um("select status, reservation_schedule_id, reservation_confirmed_by, reservation_confirmed_at from public.appointment_requests where id=$1", [id]);
const slotDe = (id) => um("select status, held_by_request_id from public.appointment_slots where id=$1", [id]);
const agendas = (req) => n("select count(*)::int n from public.op_records where collection='schedule_items' and document->>'appointment_request_id'=$1", [req]);
const estado = (id) => um("select status, attempts, last_reason, schedule_id from public.pay_auto_confirmations where payment_id=$1", [id]);
const revisoes = (id) => db.query("select kind, resolved_at, detail from public.pay_reconciliation_log where payment_id=$1 and kind='confirmacao_automatica_bloqueada'", [id]).then((r) => r.rows);
const auditorias = (acao) => n("select count(*)::int n from public.op_records where collection='audit_events' and document->>'action'=$1", [acao]);
const sala = async (uid, req) => (await como("authenticated", uid, "select public.appointment_room_context($1) as v", [req])).rows[0].v;
async function ownerAtivo() { await db.query("insert into public.users(id,email,name,role,active) values ($1,$2,'Owner','owner',true) on conflict (id) do update set role='owner',active=true", [U.OWNER, "owner@hp08.test"]); }

/* ---------------- Estrutura, chave propria e privilegios ---------------- */
test("a chave propria nasce DESLIGADA e e independente de charges_enabled", async () => {
  const fresco = await montar();
  try {
    assert.equal((await fresco.query("select enabled from public.pay_auto_confirm_settings")).rows[0].enabled, false);
    assert.equal((await fresco.query("select public.pay_auto_confirm_enabled() as v")).rows[0].v, false);
    assert.equal((await fresco.query("select charges_enabled from public.pay_runtime_settings")).rows[0].charges_enabled, false);
  } finally { await fresco.close(); }
  await tx(async () => {
    await db.query("update public.pay_runtime_settings set charges_enabled = true");
    assert.equal((await um("select public.pay_auto_confirm_enabled() as v")).v, false, "ligar cobrancas NAO liga a liberacao automatica");
  });
});

test("privilegios | anon/authenticated nao executam nada novo; service_role so as funcoes de servico; tabelas fechadas", async () => {
  for (const fn of ["pay_auto_confirm_reservation(uuid)", "pay_auto_confirm_by_provider(text)", "pay_auto_confirm_candidates(integer)",
    "pay_auto_confirm_note(uuid,uuid,text,text,text,boolean)", "pay_auto_confirm_is_system(uuid)", "pay_auto_confirm_enabled()",
    "course_pix_retry_enrollment(uuid)", "course_pix_pending_enrollments(integer)", "confirm_appointment_request_reservation_core(uuid,timestamptz,text,jsonb)"]) {
    for (const role of ["anon", "authenticated"]) {
      assert.equal((await um("select has_function_privilege($1, $2, 'EXECUTE') as v", [role, `public.${fn}`])).v, false, `${role} nao executa ${fn}`);
    }
  }
  for (const fn of ["pay_auto_confirm_reservation(uuid)", "pay_auto_confirm_by_provider(text)", "pay_auto_confirm_candidates(integer)", "course_pix_retry_enrollment(uuid)"]) {
    assert.equal((await um("select has_function_privilege('service_role', $1, 'EXECUTE') as v", [`public.${fn}`])).v, true, fn);
  }
  assert.equal((await um("select has_function_privilege('service_role', 'public.pay_auto_confirm_note(uuid,uuid,text,text,text,boolean)', 'EXECUTE') as v")).v, false, "interna: sem service_role");
  assert.equal((await um("select has_function_privilege('authenticated', 'public.my_appointment_release_state(uuid)', 'EXECUTE') as v")).v, true);
  assert.equal((await um("select has_function_privilege('anon', 'public.my_appointment_release_state(uuid)', 'EXECUTE') as v")).v, false);
  for (const t of ["pay_auto_confirm_settings", "pay_auto_confirmations", "pay_auto_confirm_ctx"]) {
    for (const role of ["anon", "authenticated", "service_role"]) {
      assert.equal((await um("select has_table_privilege($1, $2, 'SELECT') as v", [role, `public.${t}`])).v, false, `${role} nao le ${t}`);
    }
  }
});

test("ator de sistema | ninguem forja o marcador: nem authenticated, nem service_role, nem chamada direta ao wrapper/nucleo", () => tx(async () => {
  const ids = await semear();
  await recebido("A", ids);
  const forjar = await como("authenticated", U.A, "insert into public.pay_auto_confirm_ctx(txid, request_id) values (txid_current(), $1)", [ids.A.req]);
  assert.equal(forjar.ok, false);
  const forjarSvc = await svc("insert into public.pay_auto_confirm_ctx(txid, request_id) values (txid_current(), $1)", [ids.A.req]);
  assert.equal(forjarSvc.ok, false);
  const p = await pedido(ids.A.req);
  const sched = JSON.stringify({ offering_id: OFERTA, professional_profile_id: "prof-A", starts_at: new Date(Date.now() + 3 * 864e5).toISOString(), ends_at: new Date(Date.now() + 3 * 864e5 + 36e5).toISOString() });
  // Cliente comum (nao admin) e service_role chamando o wrapper/nucleo diretamente continuam recusados.
  const cli = await como("authenticated", U.A, "select public.confirm_appointment_request_reservation($1,now(),'x-forjado',$2::jsonb)", [ids.A.req, sched]);
  assert.equal(cli.ok, false); assert.equal(cli.code, "42501");
  const direto = await svc("select public.confirm_appointment_request_reservation($1,now(),'x-forjado',$2::jsonb)", [ids.A.req, sched]);
  assert.equal(direto.ok, false);
  const nucleo = await svc("select public.confirm_appointment_request_reservation_core($1,now(),'x-forjado',$2::jsonb)", [ids.A.req, sched]);
  assert.equal(nucleo.ok, false);
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, p.reservation_schedule_id);
  assert.equal(await agendas(ids.A.req), 0);
  // Ligado ou nao, usuario autenticado nao chama a funcao automatica.
  assert.equal((await como("authenticated", U.A, "select public.pay_auto_confirm_reservation($1)", [KEY(1)])).ok, false);
}));

test("reversibilidade | o rollback devolve nucleo, wrapper e sala EXATAMENTE ao texto de producao (md5 oficial)", async () => {
  const d = await montar();
  try {
    const md5 = async (sig) => (await d.query(`select md5(pg_get_functiondef('public.${sig}'::regprocedure)) as m`)).rows[0].m;
    const core = "confirm_appointment_request_reservation_core(uuid,timestamptz,text,jsonb)";
    const wrap = "confirm_appointment_request_reservation(uuid,timestamptz,text,jsonb)";
    assert.notEqual(await md5(core), PROD.core, "a migration altera o nucleo");
    assert.notEqual(await md5(wrap), PROD.wrapper, "a migration altera o wrapper");
    assert.equal(await md5("appointment_room_context(uuid)"), PROD.sala, "a sala NAO e tocada");
    await d.exec(readFileSync(ROLLBACK, "utf8"));
    assert.equal(await md5(core), PROD.core);
    assert.equal(await md5(wrap), PROD.wrapper);
    assert.equal(await md5("appointment_room_context(uuid)"), PROD.sala);
    assert.equal((await d.query("select to_regclass('public.pay_auto_confirmations') as t")).rows[0].t, null);
    assert.equal((await d.query("select to_regprocedure('public.pay_auto_confirm_reservation(uuid)') as t")).rows[0].t, null);
    // Reaplicar depois do rollback e seguro.
    await d.exec(readFileSync(new URL("202612070004_hom_prod08_liberacao_automatica.sql", DIR), "utf8"));
    assert.equal((await d.query("select enabled from public.pay_auto_confirm_settings")).rows[0].enabled, false);
  } finally { await d.close(); }
});

test("a base de comparacao e o texto de producao: ate a 202612070003 os md5 batem com o banco oficial", async () => {
  const d = await montar("202612070004");
  try {
    const md5 = async (sig) => (await d.query(`select md5(pg_get_functiondef('public.${sig}'::regprocedure)) as m`)).rows[0].m;
    assert.equal(await md5("confirm_appointment_request_reservation_core(uuid,timestamptz,text,jsonb)"), PROD.core);
    assert.equal(await md5("confirm_appointment_request_reservation(uuid,timestamptz,text,jsonb)"), PROD.wrapper);
    assert.equal(await md5("appointment_room_context(uuid)"), PROD.sala);
  } finally { await d.close(); }
});

/* ---------------- Chave desligada e Pix que ainda nao foi recebido ---------------- */
test("desligada | nada e gravado e o fluxo manual do Owner segue identico", () => tx(async () => {
  const ids = await semear({ ligar: false });
  const p = await recebido("A", ids);
  assert.deepEqual(await auto(p.id), { resultado: "desligado" });
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, null);
  assert.equal(await n("select count(*)::int n from public.pay_auto_confirmations"), 0);
  assert.equal((await svc("select count(*)::int n from public.pay_auto_confirm_candidates(10)")).rows[0].n, 0);
  assert.equal((await svc("select public.pay_auto_confirm_by_provider($1) as v", [prov(p)])).rows[0].v.resultado, "desligado");
  // Owner confirma pelo caminho manual existente.
  await ownerAtivo();
  const ped = await um("select updated_at from public.appointment_requests where id=$1", [ids.A.req]);
  const sl = await um("select starts_at, ends_at from public.appointment_slots where id=$1", [ids.A.slot]);
  const r = await como("authenticated", U.OWNER, "select public.confirm_appointment_request_reservation($1,$2,'manual-1',$3::jsonb) as v",
    [ids.A.req, ped.updated_at, JSON.stringify({ offering_id: OFERTA, professional_profile_id: "prof-A", starts_at: sl.starts_at, ends_at: sl.ends_at })]);
  assert.equal(r.ok, true, r.message);
  const c = await pedido(ids.A.req);
  assert.equal(c.reservation_confirmed_by, U.OWNER, "a confirmacao manual continua atribuida ao Owner");
  assert.equal(await auditorias("appointment.auto_confirm_after_payment"), 0);
}));

test("Pix pendente (inclui o AGENDADO no banco) nunca libera: sem recebimento nao ha reserva", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids); // PAYMENT_CREATED: o Asaas segue PENDING ate o Pix ser efetivado
  assert.equal((await auto(p.id)).resultado, "aguardando_pagamento");
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, null);
  assert.equal((await slotDe(ids.A.slot)).status, "held");
  assert.equal(await n("select count(*)::int n from public.pay_auto_confirmations"), 0);
  const st = (await como("authenticated", U.A, "select public.my_appointment_release_state($1) as v", [ids.A.req])).rows[0].v;
  assert.equal(st.state, "aguardando_pagamento");
  // PAYMENT_CONFIRMED (cartao/analise) tambem nao e recebimento: continua sem liberar.
  assert.equal(await evento(p, "PAYMENT_CONFIRMED"), "aplicado");
  assert.equal((await auto(p.id)).resultado, "aguardando_pagamento");
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, null);
}));

/* ---------------- Confirmacao automatica ---------------- */
test("recebido e elegivel | confirma pelo nucleo existente, com ator de sistema, agenda, slot, auditoria e estado do cliente", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  const r = await auto(p.id);
  assert.equal(r.resultado, "confirmado");
  const ped = await pedido(ids.A.req);
  assert.equal(ped.status, "encerrada");
  assert.ok(ped.reservation_schedule_id);
  assert.equal(ped.reservation_confirmed_by, null, "nao se passa por Owner nem por usuario");
  assert.ok(ped.reservation_confirmed_at);
  assert.equal((await slotDe(ids.A.slot)).status, "booked");
  const ag = await um("select document from public.op_records where collection='schedule_items' and id=$1", [ped.reservation_schedule_id]);
  const sl = await um("select starts_at, ends_at from public.appointment_slots where id=$1", [ids.A.slot]);
  assert.equal(ag.document.status, "booked");
  assert.equal(ag.document.offering_id, OFERTA);
  assert.equal(ag.document.professional_id, "prof-A");
  assert.equal(ag.document.mode, "online");
  assert.equal(ag.document.appointment_request_id, ids.A.req);
  assert.equal(new Date(ag.document.starts_at).getTime(), new Date(sl.starts_at).getTime());
  assert.equal(new Date(ag.document.ends_at).getTime(), new Date(sl.ends_at).getTime());
  const cli = await um("select document from public.op_records where collection='profiles' and id=$1", [ag.document.client_id]);
  assert.ok(cli.document.roles.includes("client"));
  // Auditoria: a do nucleo (ator de sistema) + a da liberacao automatica, ambas sem se passar por pessoa.
  const aud = await um("select document from public.op_records where collection='audit_events' and document->>'action'='appointment.confirm_reservation'");
  assert.equal(aud.document.actor, "Confirmação automática (pagamento recebido)");
  assert.match(aud.document.reason, /Pix recebido/);
  assert.equal(await auditorias("appointment.auto_confirm_after_payment"), 1);
  assert.deepEqual({ ...(await estado(p.id)), attempts: undefined }, { status: "confirmado", attempts: undefined, last_reason: "confirmado", schedule_id: ped.reservation_schedule_id });
  assert.equal((await revisoes(p.id)).length, 0);
  assert.equal(await n("select count(*)::int n from public.pay_auto_confirm_ctx"), 0, "marcador removido");
  // Cliente enxerga o proprio estado; outro cliente nao.
  assert.equal((await como("authenticated", U.A, "select public.my_appointment_release_state($1) as v", [ids.A.req])).rows[0].v.state, "atendimento_confirmado");
  assert.equal((await como("authenticated", U.B, "select public.my_appointment_release_state($1) as v", [ids.A.req])).rows[0].v.state, "denied");
  assert.equal((await como("anon", null, "select public.my_appointment_release_state($1) as v", [ids.A.req])).ok, false);
  // O outro cliente e seu horario ficam intactos.
  assert.equal((await pedido(ids.B.req)).reservation_schedule_id, null);
  assert.equal((await slotDe(ids.B.slot)).status, "held");
}));

test("idempotencia | repetir, webhook duplicado e retorno do webhook nunca duplicam reserva, agenda ou auditoria", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  const evt = "evt_unico_recebido";
  assert.equal(await evento(p, "PAYMENT_RECEIVED", { id: evt }), "aplicado");
  const a = await auto(p.id);
  const b = await auto(p.id);
  const c = (await svc("select public.pay_auto_confirm_by_provider($1) as v", [prov(p)])).rows[0].v;
  assert.equal(a.resultado, "confirmado");
  assert.equal(b.resultado, "ja_confirmado"); assert.equal(b.schedule_id, a.schedule_id);
  assert.equal(c.resultado, "ja_confirmado");
  assert.equal(await evento(p, "PAYMENT_RECEIVED", { id: evt }), "duplicado");
  assert.equal((await auto(p.id)).resultado, "ja_confirmado");
  assert.equal(await agendas(ids.A.req), 1);
  assert.equal(await auditorias("appointment.auto_confirm_after_payment"), 1);
  assert.equal(await auditorias("appointment.confirm_reservation"), 1);
  assert.equal((await svc("select count(*)::int n from public.pay_auto_confirm_candidates(10)")).rows[0].n, 0, "sai da fila depois de confirmado");
}));

test("reserva ja criada pelo Owner antes | o automatico reconhece, nao duplica e nao sobrescreve", () => tx(async () => {
  const ids = await semear({ ligar: false });
  const p = await recebido("A", ids);
  await ownerAtivo();
  const ped = await um("select updated_at from public.appointment_requests where id=$1", [ids.A.req]);
  const sl = await um("select starts_at, ends_at from public.appointment_slots where id=$1", [ids.A.slot]);
  const m = await como("authenticated", U.OWNER, "select public.confirm_appointment_request_reservation($1,$2,'manual-2',$3::jsonb) as v",
    [ids.A.req, ped.updated_at, JSON.stringify({ offering_id: OFERTA, professional_profile_id: "prof-A", starts_at: sl.starts_at, ends_at: sl.ends_at })]);
  assert.equal(m.ok, true, m.message);
  await db.query("update public.pay_auto_confirm_settings set enabled = true");
  const r = await auto(p.id);
  assert.equal(r.resultado, "ja_confirmado");
  assert.equal(await agendas(ids.A.req), 1);
  assert.equal((await pedido(ids.A.req)).reservation_confirmed_by, U.OWNER);
  assert.equal((await estado(p.id)).status, "ja_reservado");
}));

/* ---------------- Condicoes que bloqueiam (nada muda; pendencia do Owner) ---------------- */
test("horario ja iniciado no momento da confirmacao | bloqueia, mantem revisao financeira e nunca confirma retroativamente", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  await db.query("update public.appointment_slots set starts_at = now() - interval '10 minutes', ends_at = now() + interval '50 minutes' where id=$1", [ids.A.slot]);
  const r = await auto(p.id);
  assert.deepEqual([r.resultado, r.motivo], ["bloqueado", "horario_ja_iniciado"]);
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, null);
  assert.equal(await agendas(ids.A.req), 0);
  assert.equal((await estado(p.id)).status, "bloqueado");
  assert.equal((await revisoes(p.id)).length, 1);
  assert.equal((await auto(p.id)).resultado, "bloqueado");
  assert.equal((await revisoes(p.id)).length, 1, "pendencia aberta uma unica vez");
  assert.equal((await como("authenticated", U.A, "select public.my_appointment_release_state($1) as v", [ids.A.req])).rows[0].v.state, "pagamento_em_revisao");
}));

test("pagamento tardio (horario liberado ou de terceiro) | jamais reserva de novo nem tira horario de outro cliente", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  await db.query("update public.appointment_slots set status='available', held_by_request_id=null where id=$1", [ids.A.slot]);
  assert.equal(await evento(p, "PAYMENT_RECEIVED"), "aplicado");
  assert.equal((await um("select reservation_outcome o from public.appointment_payments where id=$1", [p.id])).o, "pagamento_tardio");
  const r = await auto(p.id);
  assert.deepEqual([r.resultado, r.motivo], ["bloqueado", "desfecho_pagamento_tardio"]);
  assert.equal((await slotDe(ids.A.slot)).status, "available");
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, null);
  assert.equal(await agendas(ids.A.req), 0);
  // Horario de A passa a outro cliente: nada muda no horario de B.
  assert.equal((await slotDe(ids.B.slot)).held_by_request_id, ids.B.req);
}));

test("estorno ou contestacao antes da confirmacao | revisao: nunca confirma", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  assert.equal(await evento(p, "PAYMENT_REFUND_IN_PROGRESS"), "aplicado");
  const r = await auto(p.id);
  assert.deepEqual([r.resultado, r.motivo], ["bloqueado", "desfecho_revisao"]);
  const q = await recebido("B", ids);
  assert.equal(await evento(q, "PAYMENT_CHARGEBACK_REQUESTED"), "aplicado");
  const r2 = await auto(q.id);
  const sq = await um("select status, reservation_outcome from public.appointment_payments where id=$1", [q.id]);
  assert.equal(r2.resultado, "bloqueado", JSON.stringify({ r2, sq }));
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, null);
  assert.equal((await pedido(ids.B.req)).reservation_schedule_id, null);
}));

test("estorno DEPOIS da confirmacao | reserva fica para decisao do Owner e a sala fecha pelo gate financeiro", () => tx(async () => {
  const ids = await semear({ minutosA: 10 });
  const p = await recebido("A", ids);
  assert.equal((await auto(p.id)).resultado, "confirmado");
  assert.equal((await sala(U.A, ids.A.req)).state, "open", "dentro da janela de 15 min antes");
  assert.equal(await evento(p, "PAYMENT_REFUNDED"), "aplicado");
  assert.equal((await pedido(ids.A.req)).status, "encerrada", "nada e cancelado automaticamente");
  const s = await sala(U.A, ids.A.req);
  assert.equal(s.state, "payment_required");
  assert.equal((await auto(p.id)).resultado, "ja_confirmado");
}));

test("cancelamento do cliente depois do pagamento recebido e recusado enquanto a cobranca esta ativa", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  await como("authenticated", U.A, "update public.appointment_requests set status='cancelada' where id=$1", [ids.A.req]);
  assert.notEqual((await pedido(ids.A.req)).status, "cancelada", "UPDATE direto nao cancela (RLS/gatilho)");
  const c2 = await como("authenticated", U.A, "select public.cancel_my_appointment_request($1) as v", [ids.A.req]);
  assert.equal(c2.ok, false, JSON.stringify(c2));
  assert.notEqual((await pedido(ids.A.req)).status, "cancelada", "cobranca recebida exige tratamento financeiro antes de cancelar");
  // Cancelamento direto como dono do banco tambem e recusado pelo gatilho financeiro (qualquer caminho de escrita).
  await db.exec("savepoint cancela_direto");
  const direto = await db.query("update public.appointment_requests set status='cancelada' where id=$1", [ids.A.req]).then(() => "executou", (e) => e.code);
  await db.exec("rollback to savepoint cancela_direto");
  assert.equal(direto, "PT409");
  assert.equal((await auto(p.id)).resultado, "confirmado");
}));

test("profissional desvinculado da oferta | o ator de sistema NUNCA usa a excecao do Owner; Owner ainda pode confirmar", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  await db.query("update public.op_records set document = jsonb_set(document, '{professional_id}', '\"prof-OUTRO\"') where collection='activity_offerings' and id=$1", [OFERTA]);
  const r = await auto(p.id);
  assert.equal(r.resultado, "bloqueado");
  assert.match(r.motivo, /^erro_22023$/);
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, null);
  assert.equal(await agendas(ids.A.req), 0);
  assert.equal((await slotDe(ids.A.slot)).status, "held", "atomico: nada parcial");
  assert.equal((await revisoes(p.id)).length, 1);
  // A excecao de vinculo revogado continua exclusiva do Owner (caminho manual intacto).
  await ownerAtivo();
  const ped = await um("select updated_at from public.appointment_requests where id=$1", [ids.A.req]);
  const sl = await um("select starts_at, ends_at from public.appointment_slots where id=$1", [ids.A.slot]);
  const m = await como("authenticated", U.OWNER, "select public.confirm_appointment_request_reservation($1,$2,'manual-3',$3::jsonb) as v",
    [ids.A.req, ped.updated_at, JSON.stringify({ offering_id: OFERTA, professional_profile_id: "prof-A", starts_at: sl.starts_at, ends_at: sl.ends_at })]);
  assert.equal(m.ok, true, m.message);
}));

test("conflito operacional (profissional ja ocupado no mesmo horario) | bloqueia sem efeito parcial", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  const sl = await um("select starts_at, ends_at from public.appointment_slots where id=$1", [ids.A.slot]);
  // Agenda do profissional ja ocupada no mesmo intervalo por outro item.
  await db.query(`insert into public.op_records(collection,id,document) values ('schedule_items','ocupado-1',
    jsonb_build_object('id','ocupado-1','title','Outro','kind','appointment','offering_id',$1::text,'professional_id','prof-A','client_id','c-x','mode','online',
      'starts_at',to_char($2::timestamptz at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'ends_at',to_char($3::timestamptz at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'participants',1,'setup_minutes',0,'teardown_minutes',0,'status','booked'))`, [OFERTA, sl.starts_at, sl.ends_at]);
  const r = await auto(p.id);
  // O banco recusa a dupla reserva do profissional (exclusion_violation 23P01): bloqueio deterministico, sem efeito parcial.
  assert.deepEqual([r.resultado, r.motivo], ["bloqueado", "erro_23P01"]);
  assert.equal(await agendas(ids.A.req), 0);
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, null);
  assert.equal((await slotDe(ids.A.slot)).status, "held", "o horario segue retido ate a revisao do Owner");
  assert.equal(await auditorias("appointment.auto_confirm_after_payment"), 0);
  assert.equal((await estado(p.id)).status, "bloqueado");
  assert.equal((await revisoes(p.id)).length, 1, "uma unica pendencia para o Owner");
  assert.equal((await auto(p.id)).resultado, "bloqueado", "repetir nao muda nada");
  assert.equal((await revisoes(p.id)).length, 1, "nem duplica a pendencia");
  assert.equal((await svc("select count(*)::int n from public.pay_auto_confirm_candidates(10)")).rows[0].n, 0, "bloqueado nao volta para a fila automatica");
}));

/* ---------------- Falha temporaria e recuperacao ---------------- */
async function armarFalha() {
  await db.exec(`create table public.t_falha(on_ boolean); insert into public.t_falha values (true);
    create function public.t_falha_fn() returns trigger language plpgsql as $$ begin
      if exists (select 1 from public.t_falha where on_) then raise exception 'indisponivel' using errcode = '55P03'; end if; return new; end $$;
    create trigger t_falha_trg before insert on public.op_records for each row when (new.collection = 'schedule_items') execute function public.t_falha_fn();`);
}
test("falha temporaria | nada parcial, tenta de novo pela fila e confirma uma unica vez", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  await armarFalha();
  const r1 = await auto(p.id);
  assert.deepEqual([r1.resultado, r1.motivo], ["tentar_novamente", "erro_55P03"]);
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, null);
  assert.equal(await agendas(ids.A.req), 0);
  assert.equal((await slotDe(ids.A.slot)).status, "held");
  assert.equal(await n("select count(*)::int n from public.pay_auto_confirm_ctx"), 0);
  assert.equal(await auditorias("appointment.auto_confirm_after_payment"), 0);
  const e1 = await estado(p.id);
  assert.deepEqual([e1.status, e1.attempts], ["pendente", 1]);
  assert.equal((await svc("select count(*)::int n from public.pay_auto_confirm_candidates(10)")).rows[0].n, 0, "ainda em recuo");
  await db.query("update public.pay_auto_confirmations set next_attempt_at = now() - interval '1 second'");
  assert.deepEqual((await svc("select payment_id from public.pay_auto_confirm_candidates(10)")).rows.map((x) => x.payment_id), [p.id]);
  await db.query("update public.t_falha set on_ = false");
  assert.equal((await auto(p.id)).resultado, "confirmado");
  assert.equal(await agendas(ids.A.req), 1);
  assert.equal((await auto(p.id)).resultado, "ja_confirmado");
  assert.equal(await agendas(ids.A.req), 1);
}));

test("falha persistente | apos 5 tentativas vira pendencia do Owner e deixa de ser repetida", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  await armarFalha();
  for (let i = 1; i <= 4; i++) {
    assert.equal((await auto(p.id)).resultado, "tentar_novamente", `tentativa ${i}`);
    await db.query("update public.pay_auto_confirmations set next_attempt_at = now() - interval '1 second'");
  }
  const ultima = await auto(p.id);
  assert.equal(ultima.resultado, "bloqueado");
  assert.equal((await estado(p.id)).status, "bloqueado");
  assert.equal((await revisoes(p.id)).length, 1);
  assert.equal((await auto(p.id)).resultado, "bloqueado");
  assert.equal((await svc("select count(*)::int n from public.pay_auto_confirm_candidates(10)")).rows[0].n, 0);
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, null);
}));

/* ---------------- Sala: regra existente preservada ---------------- */
test("sala | abre 15 min antes, fecha 30 min apos o fim, sem acesso antecipado e so com pagamento valido", () => tx(async () => {
  const idsTarde = await semear({ minutosA: 20 });
  const p = await recebido("A", idsTarde);
  assert.equal((await auto(p.id)).resultado, "confirmado");
  assert.equal((await sala(U.A, idsTarde.A.req)).state, "too_early", "20 min antes: ainda fechada");
  const slot = idsTarde.A.slot;
  await db.query("update public.appointment_slots set starts_at = now() + interval '14 minutes', ends_at = now() + interval '74 minutes' where id=$1", [slot]);
  assert.equal((await sala(U.A, idsTarde.A.req)).state, "open", "14 min antes: aberta");
  await db.query("update public.appointment_slots set starts_at = now() - interval '2 hours', ends_at = now() - interval '29 minutes' where id=$1", [slot]);
  assert.equal((await sala(U.A, idsTarde.A.req)).state, "open", "ate 30 min apos o fim");
  await db.query("update public.appointment_slots set ends_at = now() - interval '31 minutes' where id=$1", [slot]);
  assert.equal((await sala(U.A, idsTarde.A.req)).state, "expired");
  assert.equal((await sala(U.B, idsTarde.A.req)).state, "denied", "outro cliente nunca entra");
}));

test("sala | pedido sem pagamento recebido nao abre, mesmo confirmado pelo Owner antes (gate financeiro intacto)", () => tx(async () => {
  const ids = await semear({ ligar: false, minutosA: 10 });
  await pagoAte("A", ids);
  await ownerAtivo();
  const ped = await um("select updated_at from public.appointment_requests where id=$1", [ids.A.req]);
  const sl = await um("select starts_at, ends_at from public.appointment_slots where id=$1", [ids.A.slot]);
  const m = await como("authenticated", U.OWNER, "select public.confirm_appointment_request_reservation($1,$2,'manual-4',$3::jsonb)",
    [ids.A.req, ped.updated_at, JSON.stringify({ offering_id: OFERTA, professional_profile_id: "prof-A", starts_at: sl.starts_at, ends_at: sl.ends_at })]);
  assert.equal(m.ok, false, "o gatilho do banco recusa a reserva sem pagamento recebido e elegivel");
  assert.equal(m.code, "PT402");
}));

/* ---------------- Estados do cliente ---------------- */
test("estados do Meu Potala | aguardando, recebido (chave desligada), processando, revisao e confirmado", () => tx(async () => {
  const ids = await semear({ ligar: false });
  const est = async (u, r) => (await como("authenticated", u, "select public.my_appointment_release_state($1) as v", [r])).rows[0].v.state;
  assert.equal(await est(U.A, ids.A.req), "sem_cobranca");
  const p = await pagoAte("A", ids);
  assert.equal(await est(U.A, ids.A.req), "aguardando_pagamento");
  await evento(p, "PAYMENT_RECEIVED");
  assert.equal(await est(U.A, ids.A.req), "pagamento_recebido", "recebido, aguardando o Instituto confirmar (chave desligada)");
  await db.query("update public.pay_auto_confirm_settings set enabled = true");
  assert.equal(await est(U.A, ids.A.req), "processando_confirmacao");
  await auto(p.id);
  assert.equal(await est(U.A, ids.A.req), "atendimento_confirmado");
  const q = await pagoAte("B", ids);
  await evento(q, "PAYMENT_RECEIVED");
  await evento(q, "PAYMENT_REFUND_IN_PROGRESS");
  assert.equal(await est(U.B, ids.B.req), "pagamento_em_revisao");
}));

test("sem evento fabricado: nada neste conjunto altera pagamentos por conta propria alem dos eventos aplicados", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids);
  const antes = await um("select status, reservation_outcome, received_at from public.appointment_payments where id=$1", [p.id]);
  await auto(p.id);
  const depois = await um("select status, reservation_outcome, received_at from public.appointment_payments where id=$1", [p.id]);
  assert.deepEqual(depois, antes);
  assert.equal(await n("select count(*)::int n from public.appointment_payment_events where payment_id=$1", [p.id]), 1);
}));
