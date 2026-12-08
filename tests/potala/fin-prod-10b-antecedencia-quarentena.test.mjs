/*
 * FIN-PROD-10B / PR-2 - antecedencia minima de pre-pagamento, relogio do servidor e quarentena financeira.
 * Reaplica TODAS as migrations em PGlite (nada de producao, nada de Docker, nenhum Pix real).
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const DIR = new URL("../../supabase/migrations/", import.meta.url);
const NOME_MIGRATION = "202612080001_fin_prod10b_antecedencia_e_quarentena.sql";
const U = { OWNER: "00000000-0000-0000-0000-0000000000f1", CLIENT: "00000000-0000-0000-0000-0000000000a1", OTHER: "00000000-0000-0000-0000-0000000000b1" };
const OFFER = "pay11-oferta"; const PROF = "pay11-prof"; const LIVRE = "fin10b-livre"; const PROF_L = "fin10b-prof-livre";
const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth; create schema extensions; create schema storage;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz default now(),deleted_at timestamptz,raw_user_meta_data jsonb default '{}'::jsonb);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
create function auth.jwt() returns jsonb language sql stable as $$select '{}'::jsonb$$;
create function auth.role() returns text language sql stable as $$select 'authenticated'$$;
create table storage.buckets(id text primary key,name text,public boolean default false,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,owner uuid,owner_id text,metadata jsonb);
alter table storage.objects enable row level security; create function storage.foldername(name text) returns text[] language sql immutable as $$select string_to_array(name,'/')$$;
alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
alter default privileges in schema public grant all on functions to anon,authenticated,service_role;
alter default privileges in schema public grant all on sequences to anon,authenticated,service_role;`);
for (const file of readdirSync(DIR).sort()) await db.exec(readFileSync(new URL(file, DIR), "utf8"));
await db.exec("grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role");
for (const id of Object.values(U)) await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${id.slice(-2)}@fin10b.test`]);
await db.query("insert into public.users(id,role,name,email,active) values($1,'owner','Owner','owner@fin10b.test',true)", [U.OWNER]);
after(async () => db.close());

async function as(uid, sql, p = [], role = "authenticated") {
  await db.exec("savepoint q");
  try {
    await db.exec(`set local role ${role}`);
    await db.query("select set_config('test.uid',$1,true)", [uid]);
    const r = await db.query(sql, p);
    await db.exec("reset role; release savepoint q");
    return { ok: true, rows: r.rows };
  } catch (e) { await db.exec("rollback to savepoint q; reset role"); return { ok: false, code: e.code, message: String(e.message) }; }
}
async function tx(fn) { await db.exec("begin"); try { return await fn(); } finally { await db.exec("rollback"); } }
const K = () => crypto.randomUUID();

async function seedBase() {
  await db.query("insert into public.op_records(collection,id,document) values('profiles',$1,jsonb_build_object('display_name','Profissional A','active',true,'published',true,'roles',jsonb_build_array('professional'))),('profiles',$2,jsonb_build_object('display_name','Profissional L','active',true,'published',true,'roles',jsonb_build_array('professional')))", [PROF, PROF_L]);
  await db.query("insert into public.op_records(collection,id,document) values('activity_definitions','pay11-def',jsonb_build_object('id','pay11-def','kind','appointment','title','Atendimento'))");
  await db.query("insert into public.op_records(collection,id,document) values('activity_offerings',$1::text,jsonb_build_object('title','Com pre-pagamento','definition_id','pay11-def','active',true,'published',true,'mode','online','professional_id',$2::text)),('activity_offerings',$3::text,jsonb_build_object('title','Gratuito','definition_id','pay11-def','active',true,'published',true,'mode','online','professional_id',$4::text))", [OFFER, PROF, LIVRE, PROF_L]);
  await db.query("insert into public.appointment_service_prices(offering_id,amount_cents,active) values($1,15000,true),($2,9000,true)", [OFFER, LIVRE]);
}
let sequencia = 0; /* now() e constante dentro da transacao do teste: o desvio em segundos evita choque no indice unico */
async function slotEm(minutos, oferta = OFFER, prof = PROF) {
  const seg = ++sequencia;
  return (await db.query("insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,created_by) values($1,$2,now()+make_interval(mins=>$3,secs=>$5),now()+make_interval(mins=>$3+60,secs=>$5),$4) returning id", [oferta, prof, minutos, U.OWNER, seg])).rows[0].id;
}
const reservar = (uid, slot, chave = K()) => as(uid, "select public.submit_appointment_slot_request($1,$2) v", [chave, slot]);
const politica = (oferta = OFFER, exige = true) => as(U.OWNER, "select public.admin_set_pay_offering_policy($1,true,$2)", [oferta, exige]);
const ligar = () => db.exec("update public.pay_runtime_settings set charges_enabled=true");
const listados = async (uid, oferta = null) => (await as(uid, "select public.list_available_appointment_slots($1) v", [oferta])).rows[0].v.map((s) => s.id);
const preparar = (uid, req, chave = K()) => as(uid, "select public.pay_prepare_appointment_payment($1,$2,$3) v", [uid, req, chave], "service_role");
async function cobrancaVencida(req, cliente = U.CLIENT, oferta = OFFER, status = "vencido") {
  return (await db.query("insert into public.appointment_payments(request_id,client_id,offering_id,idempotency_key,external_reference,amount_cents,status,provider_payment_id,due_date,hold_expires_at) values($1,$2,$3,gen_random_uuid(),'appointment:'||gen_random_uuid()::text,15000,$4,'pay_sintetico_'||substr(gen_random_uuid()::text,1,8),current_date,now()-interval '2 hours') returning id", [req, cliente, oferta, status])).rows[0].id;
}
const expirados = async () => (await as(U.CLIENT, "select * from public.pay_list_expired_unpaid()", [], "service_role")).rows;

test("relogio oficial: autenticado le o instante do servidor; anonimo nao", () => tx(async () => {
  const r = await as(U.CLIENT, "select extract(epoch from (public.pay_server_now() - now())) d");
  assert.equal(r.ok, true, r.message); assert.ok(Math.abs(Number(r.rows[0].d)) < 5);
  assert.equal((await as(U.CLIENT, "select public.pay_server_now()", [], "anon")).ok, false);
}));

test("antecedencia: oferta com pre-pagamento nao lista nem reserva horario a menos de 45 min", () => tx(async () => {
  await seedBase(); await politica();
  const perto = await slotEm(40); const longe = await slotEm(50);
  const ids = await listados(U.CLIENT);
  assert.equal(ids.includes(perto), false, "40 min: fora da lista"); assert.equal(ids.includes(longe), true, "50 min: listado");
  const recusa = await reservar(U.CLIENT, perto);
  assert.equal(recusa.ok, false); assert.equal(recusa.code, "PT409");
  assert.equal((await db.query("select status from public.appointment_slots where id=$1", [perto])).rows[0].status, "available");
  assert.equal((await reservar(U.CLIENT, longe)).ok, true);
}));

test("antecedencia: sem pre-pagamento (sem politica, politica sem exigencia) nada muda", () => tx(async () => {
  await seedBase();
  const semPolitica = await slotEm(10); const livre = await slotEm(10, LIVRE, PROF_L);
  assert.equal((await listados(U.CLIENT)).includes(semPolitica), true);
  assert.equal((await reservar(U.CLIENT, semPolitica)).ok, true);
  await politica(LIVRE, false);
  assert.equal((await listados(U.OTHER)).includes(livre), true);
  assert.equal((await reservar(U.OTHER, livre)).ok, true);
  assert.equal(await db.query("select public.appointment_slot_meets_prepayment_lead('inexistente', now(), now()) v").then((r) => r.rows[0].v), true);
}));

test("antecedencia: reserva existente nao e alterada e a repeticao idempotente continua devolvendo o mesmo pedido", () => tx(async () => {
  await seedBase(); await politica();
  const slot = await slotEm(60); const chave = K();
  const a = await reservar(U.CLIENT, slot, chave); assert.equal(a.ok, true, a.message);
  await db.query("update public.appointment_slots set starts_at=now()+interval '10 minutes', ends_at=now()+interval '70 minutes' where id=$1", [slot]);
  const b = await reservar(U.CLIENT, slot, chave);
  assert.equal(b.ok, true, b.message); assert.equal(b.rows[0].v.id, a.rows[0].v.id); assert.equal(b.rows[0].v.replayed, true);
  assert.equal((await db.query("select status from public.appointment_slots where id=$1", [slot])).rows[0].status, "held");
}));

test("criacao de cobranca: exige os 30 min de pagamento antes do horario; cobranca ja criada segue recuperavel", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const s1 = await slotEm(50); const s2 = await slotEm(50);
  const r1 = (await reservar(U.CLIENT, s1)).rows[0].v.id; const r2 = (await reservar(U.OTHER, s2)).rows[0].v.id;
  const chave = K();
  const p1 = await preparar(U.CLIENT, r1, chave);
  assert.equal(p1.ok, true, p1.message); assert.equal(p1.rows[0].v.replayed, false);
  // o tempo passa entre o pedido e o clique: restam 20 min para o horario
  await db.query("update public.appointment_slots set starts_at=now()+interval '20 minutes', ends_at=now()+interval '80 minutes' where id=$1", [s2]);
  const recusada = await preparar(U.OTHER, r2);
  assert.equal(recusada.ok, false); assert.equal(recusada.code, "PT409");
  assert.equal((await db.query("select count(*)::int n from public.appointment_payments where request_id=$1", [r2])).rows[0].n, 0, "nenhuma linha financeira nasce");
  // o primeiro cliente ja tinha cobranca: com o horario a 5 min ela continua devolvida (idempotencia)
  await db.query("update public.appointment_slots set starts_at=now()+interval '5 minutes', ends_at=now()+interval '65 minutes' where id=$1", [s1]);
  const repetida = await preparar(U.CLIENT, r1, chave);
  assert.equal(repetida.ok, true, repetida.message); assert.equal(repetida.rows[0].v.replayed, true);
}));

test("criacao de cobranca: oferta sem pre-pagamento nao ganha a regra nova", () => tx(async () => {
  await seedBase(); await politica(LIVRE, false); await ligar();
  const s = await slotEm(20, LIVRE, PROF_L); const req = (await reservar(U.CLIENT, s)).rows[0].v.id;
  const r = await preparar(U.CLIENT, req);
  assert.notEqual(r.code, "PT409", "a regra de antecedencia nao se aplica sem pre-pagamento");
}));

test("quarentena: so o Owner abre; a cobranca nao muda e sai do reconciliador e da liberacao automatica", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const slot = await slotEm(90); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  const pagamento = await cobrancaVencida(req);
  assert.equal((await expirados()).some((x) => x.payment_id === pagamento), true, "antes: o reconciliador processaria");
  assert.equal((await as(U.CLIENT, "select public.admin_pay_quarantine_open($1,'motivo bastante longo')", [pagamento])).code, "42501");
  assert.equal((await as(U.OWNER, "select public.admin_pay_quarantine_open($1,'curto')", [pagamento])).code, "22023");
  const aberta = await as(U.OWNER, "select public.admin_pay_quarantine_open($1,'Pix original preservado para revisao do Owner') v", [pagamento]);
  assert.equal(aberta.ok, true, aberta.message);
  assert.equal((await as(U.OWNER, "select public.admin_pay_quarantine_open($1,'segunda tentativa na mesma cobranca')", [pagamento])).code, "22023");
  const linha = (await db.query("select status, provider_payment_id, hold_expires_at from public.appointment_payments where id=$1", [pagamento])).rows[0];
  assert.equal(linha.status, "vencido"); assert.ok(linha.provider_payment_id);
  assert.equal((await expirados()).some((x) => x.payment_id === pagamento), false, "depois: fora da lista do reconciliador");
  const liberar = await as(U.CLIENT, "select public.pay_release_expired_hold($1) v", [pagamento], "service_role");
  assert.equal(liberar.rows[0].v, "em_quarentena_financeira");
  assert.equal((await db.query("select status from public.appointment_slots where id=$1", [slot])).rows[0].status, "held", "a reserva nao e liberada");
  assert.equal((await db.query("select status from public.appointment_requests where id=$1", [req])).rows[0].status, "recebida");
}));

test("quarentena: recibo legitimo continua valendo (a cobranca pode receber pagamento) e nao nasce segunda cobranca", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const slot = await slotEm(90); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  const pagamento = await cobrancaVencida(req);
  await as(U.OWNER, "select public.admin_pay_quarantine_open($1,'Pix original preservado para revisao do Owner')", [pagamento]);
  await db.query("update public.appointment_payments set status='recebido' where id=$1", [pagamento]);
  assert.equal((await db.query("select status from public.appointment_payments where id=$1", [pagamento])).rows[0].status, "recebido");
  const outra = await preparar(U.CLIENT, req);
  assert.equal(outra.ok, true, outra.message);
  assert.equal(outra.rows[0].v.id, pagamento, "devolve a cobranca existente, nunca cria outra");
  assert.equal((await db.query("select count(*)::int n from public.appointment_payments where request_id=$1", [req])).rows[0].n, 1);
}));

test("quarentena: revisao, consulta e encerramento ficam na trilha; encerrar com retomada devolve a cobranca ao reconciliador", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const slot = await slotEm(90); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  const pagamento = await cobrancaVencida(req);
  const q = (await as(U.OWNER, "select public.admin_pay_quarantine_open($1,'Pix original preservado para revisao do Owner') v", [pagamento])).rows[0].v.quarantine_id;
  assert.equal((await as(U.CLIENT, "select public.admin_pay_quarantine_review($1,'revisao de quem nao e owner')", [q])).code, "42501");
  assert.equal((await as(U.OWNER, "select public.admin_pay_quarantine_review($1,'Conferido o extrato do provedor pelo Owner') v", [q])).ok, true);
  const lista = await as(U.OWNER, "select public.admin_pay_quarantine_list() v");
  assert.equal(lista.rows[0].v.length, 1); assert.equal(lista.rows[0].v[0].reviews, 1); assert.equal(lista.rows[0].v[0].has_provider_charge, true);
  const texto = JSON.stringify(lista.rows[0].v);
  assert.equal(/provider_payment_id|copy_paste|cpf|document/i.test(texto), false, "a consulta nao expoe identificador do provedor, Pix ou CPF");
  assert.equal((await as(U.CLIENT, "select public.admin_pay_quarantine_list()")).code, "42501");
  assert.equal((await as(U.OWNER, "select public.admin_pay_quarantine_close($1,'qualquer','Encerrando por decisao do Owner')", [q])).code, "22023");
  const fim = await as(U.OWNER, "select public.admin_pay_quarantine_close($1,'retomar_conciliacao_normal','Revisao concluida pelo Owner') v", [q]);
  assert.equal(fim.ok, true, fim.message);
  assert.equal((await expirados()).some((x) => x.payment_id === pagamento), true, "sem quarentena ativa volta a regra normal");
  assert.equal((await as(U.OWNER, "select public.admin_pay_quarantine_close($1,'manter_pagamento','Encerrando de novo a mesma quarentena')", [q])).code, "P0002");
  const eventos = (await db.query("select event from public.appointment_payment_quarantine_events where quarantine_id=$1 order by id", [q])).rows.map((e) => e.event);
  assert.deepEqual(eventos, ["aberta", "revisada", "encerrada"]);
}));

test("quarentena: trilha append-only, sem exclusao, sem acesso direto de cliente e sem identificador fixo no codigo", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const slot = await slotEm(90); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  const pagamento = await cobrancaVencida(req);
  const q = (await as(U.OWNER, "select public.admin_pay_quarantine_open($1,'Pix original preservado para revisao do Owner') v", [pagamento])).rows[0].v.quarantine_id;
  for (const sql of ["update public.appointment_payment_quarantine_events set note='x'", "delete from public.appointment_payment_quarantine_events", "delete from public.appointment_payment_quarantines", "update public.appointment_payment_quarantines set reason='alterado depois da abertura'"]) {
    await db.exec("savepoint t"); await assert.rejects(db.exec(sql), /somente de inclusao|nunca e apagada|Alteracao nao permitida/); await db.exec("rollback to savepoint t");
  }
  for (const papel of ["authenticated", "anon"]) {
    assert.equal((await as(U.CLIENT, "select * from public.appointment_payment_quarantines", [], papel)).ok, false);
    assert.equal((await as(U.CLIENT, "insert into public.appointment_payment_quarantines(payment_id,reason,opened_by) values($1,'inclusao direta indevida',$2)", [pagamento, U.CLIENT], papel)).ok, false);
  }
  assert.equal((await as(U.CLIENT, "select public.pay_quarantine_active($1)", [pagamento])).ok, false, "funcao interna nao e chamavel por cliente");
  const migration = readFileSync(new URL(NOME_MIGRATION, DIR), "utf8");
  assert.equal(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(migration), false, "nenhum uuid fixo na migration");
  assert.equal(/2c807a2c|f716782f|pay_sintetico/.test(migration), false, "nenhum identificador de pagamento fixo");
  assert.ok(q);
}));

test("simulacao do reconciliador: so o Owner le, nao altera nada e mostra o que a quarentena protege", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const s1 = await slotEm(90); const s2 = await slotEm(95);
  const r1 = (await reservar(U.CLIENT, s1)).rows[0].v.id; const r2 = (await reservar(U.OTHER, s2)).rows[0].v.id;
  const protegido = await cobrancaVencida(r1); const exposto = await cobrancaVencida(r2, U.OTHER);
  await as(U.OWNER, "select public.admin_pay_quarantine_open($1,'Pix original preservado para revisao do Owner')", [protegido]);
  const antes = (await db.query("select (select count(*) from public.appointment_payments) p, (select count(*) from public.appointment_slots where status='held') s")).rows[0];
  assert.equal((await as(U.CLIENT, "select public.admin_pay_reconcile_dry_run()")).code, "42501");
  const sim = (await as(U.OWNER, "select public.admin_pay_reconcile_dry_run() v")).rows[0].v;
  assert.deepEqual(sim.processaria.map((x) => x.payment_id), [exposto]);
  assert.equal(sim.processaria[0].cancelaria_no_provedor, true);
  assert.equal(Number(sim.protegidos_por_quarentena), 1);
  assert.equal(JSON.stringify(sim).includes("provider_payment_id"), false);
  const depois = (await db.query("select (select count(*) from public.appointment_payments) p, (select count(*) from public.appointment_slots where status='held') s")).rows[0];
  assert.deepEqual(depois, antes, "a simulacao e somente leitura");
}));

test("rollback: restaura as funcoes anteriores e remove o que a migration criou (arquivo presente e coerente)", () => {
  const rb = readFileSync(new URL("../../supabase/rollbacks/202612080001_rollback_fin_prod10b_antecedencia_e_quarentena.sql", import.meta.url), "utf8");
  for (const f of ["pay_list_expired_unpaid", "pay_release_expired_hold", "pay_prepare_appointment_payment", "list_available_appointment_slots", "submit_appointment_slot_request"]) {
    assert.match(rb, new RegExp(`function public\\.${f}\\(`, "i"), `rollback restaura ${f}`);
  }
  assert.doesNotMatch(rb, /pay_quarantine_active\(p\.id\)|appointment_slot_meets_prepayment_lead\(s\./, "os corpos restaurados nao referenciam o que sera removido");
  for (const alvo of ["appointment_payment_quarantines", "appointment_payment_quarantine_events", "pay_server_now"]) assert.match(rb, new RegExp(`drop (table|function) if exists public\\.${alvo}`));
});
