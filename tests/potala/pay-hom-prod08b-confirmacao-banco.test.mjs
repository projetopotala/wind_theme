import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/*
 * HOM-PROD-08B | Endurecimento da confirmacao automatica. Banco real em PGlite com TODAS as migrations.
 * Garante: webhook duplicado nao contorna o intervalo nem o limite; so recebimento comprovado confirma; falhas anteriores ao
 * bloco da confirmacao ficam registradas e recuperaveis; horario com microssegundos e preservado exatamente; chave lida
 * com FOR SHARE. (A concorrencia REAL fica em ops/payments/concorrencia-real.)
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
  const r = await svc("select public.pay_prepare_appointment_payment($1,$2,$3,30) as v", [U[k], ids[k].req, KEY(k === "A" ? 1 : 2)]);
  assert.equal(r.ok, true, r.message);
  const p = r.rows[0].v;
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


/* ---------------- HOM-PROD-08B: intervalo, limite, recebimento comprovado, falhas anteriores ao bloco, horario exato ---------------- */
async function armarFalha() {
  await db.exec(`create table public.t_falha(on_ boolean); insert into public.t_falha values (true);
    create function public.t_falha_fn() returns trigger language plpgsql as $$ begin
      if exists (select 1 from public.t_falha where on_) then raise exception 'indisponivel' using errcode = '55P03'; end if; return new; end $$;
    create trigger t_falha_trg before insert on public.op_records for each row when (new.collection = 'schedule_items') execute function public.t_falha_fn();`);
}
/** Falha ANTES do bloco da confirmacao: a leitura de auth.users (travas do cliente) passa a falhar com o SQLSTATE pedido. */
async function armarFalhaAntes(sqlstate) {
  await db.exec(`create table public.t_falha_antes(on_ boolean); insert into public.t_falha_antes values (true);
    create function public.t_falha_antes_fn() returns boolean language plpgsql as $$ begin
      if exists (select 1 from public.t_falha_antes where on_) then raise exception 'indisponivel' using errcode = '${sqlstate}'; end if; return true; end $$;
    alter table auth.users rename to users_real;
    create view auth.users as select * from auth.users_real where public.t_falha_antes_fn();
    grant select on auth.users to anon, authenticated, service_role;`);
}
const porProvedor = async (pay) => { const r = await svc("select public.pay_auto_confirm_by_provider($1) as v", [prov(pay)]); assert.equal(r.ok, true, r.message); return r.rows[0].v; };
const vencer = () => db.query("update public.pay_auto_confirmations set next_attempt_at = now() - interval '1 second'");

test("08B | webhook duplicado NAO contorna o intervalo de recuperacao nem o limite de tentativas", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  await armarFalha();
  const r1 = await auto(p.id);
  assert.deepEqual([r1.resultado, r1.motivo], ["tentar_novamente", "erro_55P03"]);
  assert.equal((await estado(p.id)).attempts, 1);
  await db.query("update public.t_falha set on_ = false");
  // Replays imediatos (webhook duplicado, entrega repetida, chamada direta): dentro do recuo, nada acontece e nada e contado.
  for (let i = 0; i < 3; i++) {
    const r = await porProvedor(p);
    assert.deepEqual([r.resultado, r.motivo], ["tentar_novamente", "aguardando_intervalo"]);
    assert.equal((await auto(p.id)).resultado, "tentar_novamente");
  }
  assert.equal((await estado(p.id)).attempts, 1, "tentativas nao consumidas pelo replay");
  assert.equal(await agendas(ids.A.req), 0);
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, null);
  await vencer();
  assert.equal((await porProvedor(p)).resultado, "confirmado");
  assert.equal(await agendas(ids.A.req), 1);
  assert.equal((await porProvedor(p)).resultado, "ja_confirmado");
  assert.equal(await agendas(ids.A.req), 1);
}));

test("08B | limite de tentativas: pendente com 5 tentativas nunca executa e abre uma unica pendencia do Owner", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  await db.query("insert into public.pay_auto_confirmations(payment_id, request_id, status, attempts, next_attempt_at, last_reason) values ($1,$2,'pendente',5,now() - interval '1 hour','erro_55P03')", [p.id, ids.A.req]);
  assert.equal((await svc("select count(*)::int n from public.pay_auto_confirm_candidates(10)")).rows[0].n, 0, "fora da fila de recuperacao");
  const r = await auto(p.id);
  assert.deepEqual([r.resultado, r.motivo], ["bloqueado", "limite_de_tentativas"]);
  assert.equal((await estado(p.id)).status, "bloqueado");
  assert.equal((await revisoes(p.id)).length, 1);
  assert.equal((await auto(p.id)).resultado, "bloqueado");
  assert.equal((await revisoes(p.id)).length, 1, "sem pendencia duplicada");
  assert.equal(await agendas(ids.A.req), 0);
}));

test("08B | so recebimento COMPROVADO confirma: criada, agendada, confirmada, atualizada e inconclusiva nunca confirmam", () => tx(async () => {
  const ids = await semear();
  const p = await pagoAte("A", ids); // PAYMENT_CREATED (Pix criado/agendado)
  for (const ev of ["PAYMENT_UPDATED", "PAYMENT_AUTHORIZED", "PAYMENT_CONFIRMED", "EVENTO_INEXISTENTE_X"]) {
    await evento(p, ev);
    const r = await auto(p.id);
    assert.equal(r.resultado, "aguardando_pagamento", ev);
    assert.equal(await agendas(ids.A.req), 0, ev);
    assert.equal(await estado(p.id), undefined, `${ev}: nada gravado`);
  }
  assert.equal((await pedido(ids.A.req)).reservation_schedule_id, null);
  assert.equal((await slotDe(ids.A.slot)).status, "held");
}));

test("08B | baixa manual (RECEIVED_IN_CASH) e 'recebido' sem evento de recebimento nunca confirmam: pendencia do Owner", () => tx(async () => {
  const ids = await semear();
  const pa = await pagoAte("A", ids);
  const r = await svc("select public.pay_apply_webhook_event($1,'PAYMENT_RECEIVED',$2,$3,$4,15000,null,'RECEIVED_IN_CASH','PIX') as v",
    [`evt_cash_${++evN}`, "2026-12-07 10:00:00", prov(pa), pa.external_reference]);
  assert.equal(r.ok, true, r.message);
  assert.equal((await um("select status from public.appointment_payments where id=$1", [pa.id])).status, "recebido");
  const a = await auto(pa.id);
  assert.deepEqual([a.resultado, a.motivo], ["bloqueado", "recebimento_nao_comprovado"]);
  assert.equal(await agendas(ids.A.req), 0);
  assert.equal((await revisoes(pa.id)).length, 1);
  // Estado 'recebido' fabricado direto na tabela (sem evento): idem.
  const pb = await pagoAte("B", ids);
  const f = await db.query("update public.appointment_payments set status='recebido', reservation_outcome='elegivel', received_at=now() where id=$1", [pb.id]).then(() => true, (e) => e.message);
  if (f === true) {
    const b = await auto(pb.id);
    assert.deepEqual([b.resultado, b.motivo], ["bloqueado", "recebimento_nao_comprovado"]);
    assert.equal(await agendas(ids.B.req), 0);
  }
}));

test("08B | falha ANTES do bloco da confirmacao (transitoria): vira tentativa registrada, com recuo, e se recupera", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  await armarFalhaAntes("55P03");
  const r1 = await auto(p.id);
  assert.deepEqual([r1.resultado, r1.motivo], ["tentar_novamente", "erro_55P03"]);
  const e1 = await estado(p.id);
  assert.deepEqual([e1.status, e1.attempts, e1.last_reason], ["pendente", 1, "erro_55P03"]);
  assert.equal(await agendas(ids.A.req), 0);
  assert.equal((await slotDe(ids.A.slot)).status, "held");
  assert.equal((await svc("select count(*)::int n from public.pay_auto_confirm_candidates(10)")).rows[0].n, 0, "em recuo");
  assert.equal((await auto(p.id)).motivo, "aguardando_intervalo");
  await vencer();
  assert.deepEqual((await svc("select payment_id from public.pay_auto_confirm_candidates(10)")).rows.map((x) => x.payment_id), [p.id]);
  await db.query("update public.t_falha_antes set on_ = false");
  assert.equal((await auto(p.id)).resultado, "confirmado");
  assert.equal(await agendas(ids.A.req), 1);
}));

test("08B | falha ANTES do bloco (persistente): 5 tentativas e pendencia do Owner; falha nao transitoria bloqueia na hora", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  await armarFalhaAntes("55P03");
  for (let i = 1; i <= 4; i++) {
    assert.equal((await auto(p.id)).resultado, "tentar_novamente", `tentativa ${i}`);
    await vencer();
  }
  assert.equal((await auto(p.id)).resultado, "bloqueado");
  assert.equal((await estado(p.id)).status, "bloqueado");
  assert.equal((await revisoes(p.id)).length, 1);
  assert.equal(await agendas(ids.A.req), 0);
}));

test("08B | falha ANTES do bloco (nao transitoria) e operacao nao inicializada ficam registradas e visiveis ao Owner", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  await armarFalhaAntes("XX001");
  const r = await auto(p.id);
  assert.deepEqual([r.resultado, r.motivo], ["bloqueado", "erro_XX001"]);
  assert.equal((await estado(p.id)).status, "bloqueado");
  assert.equal((await revisoes(p.id)).length, 1);
}));

test("08B | operacao nao inicializada (op_meta ausente) e tentativa transitoria registrada, nao silencio", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  await db.query("delete from public.op_meta");
  const r = await auto(p.id);
  assert.deepEqual([r.resultado, r.motivo], ["tentar_novamente", "operacao_nao_inicializada"]);
  const e = await estado(p.id);
  assert.deepEqual([e.status, e.attempts], ["pendente", 1]);
}));

test("08B | chave: lida com FOR SHARE (desligar espera as execucoes em curso) e desligada nunca grava nem confirma", () => tx(async () => {
  const def = (await um("select pg_get_functiondef('public.pay_auto_confirm_reservation(uuid)'::regprocedure) as d")).d;
  assert.match(def, /pay_auto_confirm_settings where singleton and enabled for share/);
  const ids = await semear();
  const p = await recebido("A", ids);
  await db.query("update public.pay_auto_confirm_settings set enabled = false");
  assert.equal((await auto(p.id)).resultado, "desligado");
  assert.equal((await porProvedor(p)).resultado, "desligado");
  assert.equal(await estado(p.id), undefined);
  assert.equal(await agendas(ids.A.req), 0);
  await db.query("update public.pay_auto_confirm_settings set enabled = true");
  assert.equal((await auto(p.id)).resultado, "confirmado");
}));

async function horarioExato(micros) {
  const ids = await semear();
  await db.query(`update public.appointment_slots
    set starts_at = date_trunc('minute', now()) + interval '3 days' + make_interval(secs => $2::numeric / 1000000),
        ends_at = date_trunc('minute', now()) + interval '3 days 60 minutes' + make_interval(secs => $2::numeric / 1000000)
    where id = $1`, [ids.A.slot, micros]);
  const p = await recebido("A", ids);
  const antes = await um("select starts_at::text s, ends_at::text e from public.appointment_slots where id=$1", [ids.A.slot]);
  const r = await auto(p.id);
  assert.equal(r.resultado, "confirmado", JSON.stringify(r));
  const depois = await um("select starts_at::text s, ends_at::text e, status, held_by_request_id from public.appointment_slots where id=$1", [ids.A.slot]);
  assert.deepEqual([depois.s, depois.e], [antes.s, antes.e], "o horario reservado nao muda");
  assert.equal(depois.status, "booked", "horario continua do cliente (nao foi liberado como reagendamento)");
  assert.equal(depois.held_by_request_id, ids.A.req);
  const rq = await um("select appointment_slot_id, reservation_schedule_id from public.appointment_requests where id=$1", [ids.A.req]);
  assert.equal(rq.appointment_slot_id, ids.A.slot, "pedido segue preso ao horario");
  const doc = (await um("select document d from public.op_records where collection='schedule_items' and id=$1", [rq.reservation_schedule_id])).d;
  const iguais = await um("select ($1::timestamptz = starts_at) i, ($2::timestamptz = ends_at) f from public.appointment_slots where id=$3", [doc.starts_at, doc.ends_at, ids.A.slot]);
  assert.deepEqual([iguais.i, iguais.f], [true, true], "horario do item da agenda e identico ao contratado");
  return { doc, ids };
}
test("08B | microssegundos: horario sub-milissegundo e preservado EXATAMENTE (sem falso reagendamento)", async () => {
  for (const micros of [123456, 1, 999999, 500]) {
    await tx(async () => {
      const { doc } = await horarioExato(micros);
      assert.match(doc.starts_at, /\.\d{6}Z$/, `micros=${micros}`);
    });
  }
});
test("08B | horario real (precisao de milissegundo/minuto) mantem o formato de 3 casas e tambem e exato", async () => {
  for (const micros of [0, 123000, 500000]) {
    await tx(async () => {
      const { doc } = await horarioExato(micros);
      assert.match(doc.starts_at, /\.\d{3}Z$/, `micros=${micros}`);
    });
  }
});
test("08B | automatica x manual: Owner confirmou antes; a automatica reconhece e nao altera o horario nem duplica", () => tx(async () => {
  await ownerAtivo();
  const ids = await semear();
  const p = await recebido("A", ids);
  const man = await como("authenticated", U.OWNER, `select public.confirm_appointment_request_reservation($1::uuid,(select updated_at from public.appointment_requests where id=$1::uuid),'owner-manual',
    (select jsonb_build_object('offering_id', s.offering_id,'professional_profile_id', s.professional_profile_id,'starts_at', to_char(s.starts_at at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'ends_at', to_char(s.ends_at at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'room_id', s.room_id) from public.appointment_slots s where s.id=$2::uuid)) as v`, [ids.A.req, ids.A.slot]);
  assert.equal(man.ok, true, man.message);
  const r = await auto(p.id);
  assert.equal(r.resultado, "ja_confirmado");
  assert.equal(await agendas(ids.A.req), 1);
  assert.equal((await slotDe(ids.A.slot)).status, "booked");
}));

/* ---------------- HOM-PROD-08B | G e H: guard do rollback e ciclo aplica -> reverte -> reaplica -> reverte ---------------- */
/** Trecho DO $$ ... $$ do proprio arquivo de rollback (o guard real), executavel dentro da transacao do teste. */
const GUARD = (() => {
  const m = readFileSync(ROLLBACK, "utf8").match(/do \$\$[\s\S]*?end \$\$;/);
  assert.ok(m, "o rollback tem o guard");
  return m[0];
})();
async function guardRecusa() {
  await db.exec("savepoint guard");
  try { await db.exec(GUARD); await db.exec("release savepoint guard"); return null; }
  catch (e) { await db.exec("rollback to savepoint guard"); return e.code; }
}

test("08B rollback | sem nenhum registro da HOM-PROD-08 o guard libera", () => tx(async () => {
  assert.equal(await guardRecusa(), null);
}));

test("08B rollback | item PENDENTE (mesmo sem tentativa) e trilha de tentativas BLOQUEIAM o rollback e nada e perdido", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  await db.query("insert into public.pay_auto_confirmations(payment_id, request_id, status, attempts, next_attempt_at) values ($1,$2,'pendente',0,now())", [p.id, ids.A.req]);
  assert.equal(await guardRecusa(), "55000", "pendente sem tentativa");
  await db.query("update public.pay_auto_confirmations set attempts = 2, last_reason = 'erro_55P03' where payment_id = $1", [p.id]);
  assert.equal(await guardRecusa(), "55000", "pendente com trilha de tentativas");
  const e = await estado(p.id);
  assert.deepEqual([e.status, e.attempts, e.last_reason], ["pendente", 2, "erro_55P03"], "trilha intacta apos a recusa");
  // Mesmo que o item deixe de estar 'pendente', a trilha de tentativas continua impedindo o rollback.
  await db.query("update public.pay_auto_confirmations set status = 'ja_reservado' where payment_id = $1", [p.id]);
  assert.equal(await guardRecusa(), "55000");
}));

test("08B rollback | confirmado, bloqueado e pendencia do Owner BLOQUEIAM o rollback", () => tx(async () => {
  const ids = await semear();
  const p = await recebido("A", ids);
  assert.equal((await auto(p.id)).resultado, "confirmado");
  assert.equal(await guardRecusa(), "55000", "confirmado");
  assert.equal(await agendas(ids.A.req), 1, "reserva confirmada permanece");
  const q = await recebido("B", ids);
  await db.query("insert into public.pay_auto_confirmations(payment_id, request_id, status, attempts, next_attempt_at, last_reason) values ($1,$2,'pendente',5,now(),'erro_55P03')", [q.id, ids.B.req]);
  await auto(q.id);
  assert.equal((await estado(q.id)).status, "bloqueado");
  assert.equal((await revisoes(q.id)).length, 1);
  await db.query("delete from public.pay_auto_confirmations where payment_id = $1", [p.id]);
  assert.equal(await guardRecusa(), "55000", "bloqueado + pendencia do Owner");
}));

test("08B rollback | ciclo completo: aplica -> reverte -> reaplica -> reverte, sempre devolvendo o texto de producao e a chave desligada", async () => {
  const d = await montar();
  try {
    const md5 = async (sig) => (await d.query(`select md5(pg_get_functiondef('public.${sig}'::regprocedure)) as m`)).rows[0].m;
    const core = "confirm_appointment_request_reservation_core(uuid,timestamptz,text,jsonb)";
    const wrap = "confirm_appointment_request_reservation(uuid,timestamptz,text,jsonb)";
    const aplicar = readFileSync(new URL("202612070004_hom_prod08_liberacao_automatica.sql", DIR), "utf8");
    const reverter = readFileSync(ROLLBACK, "utf8");
    for (let ciclo = 1; ciclo <= 2; ciclo++) {
      assert.equal((await d.query("select enabled from public.pay_auto_confirm_settings")).rows[0].enabled, false, `ciclo ${ciclo}: nasce desligada`);
      assert.equal((await d.query("select count(*)::int n from public.pay_auto_confirm_settings")).rows[0].n, 1);
      assert.equal((await d.query("select count(*)::int n from public.pay_auto_confirmations")).rows[0].n, 0);
      assert.notEqual(await md5(core), PROD.core);
      await d.exec(reverter);
      assert.equal(await md5(core), PROD.core, `ciclo ${ciclo}: nucleo de producao`);
      assert.equal(await md5(wrap), PROD.wrapper, `ciclo ${ciclo}: wrapper de producao`);
      assert.equal((await d.query("select to_regclass('public.pay_auto_confirmations') as t")).rows[0].t, null);
      assert.equal((await d.query("select to_regclass('public.pay_auto_confirm_settings') as t")).rows[0].t, null);
      await d.exec(aplicar);
    }
    // Estado final: reaplicado e desligado, sem registros.
    assert.equal((await d.query("select enabled from public.pay_auto_confirm_settings")).rows[0].enabled, false);
  } finally { await d.close(); }
});