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
  assert.equal(recusada.ok, false); assert.equal(recusada.code, "PT410", "erro proprio: o front orienta a escolher outro horario");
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
  assert.notEqual(r.code, "PT410", "a regra de antecedencia nao se aplica sem pre-pagamento");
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
  assert.deepEqual(sim.candidatos_internos.map((x) => x.payment_id), [exposto]);
  assert.equal(sim.candidatos_internos[0].estado_real_no_asaas, "nao_consultado");
  assert.equal(sim.somente_leitura, true);
  assert.deepEqual(sim.protegidos_quarentena_ativa, [protegido]);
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

/* ===================== FIN-PROD-10C ===================== */
const protegido = async (pagamento) => (await db.query("select public.pay_auto_cancel_protected($1) v", [pagamento])).rows[0].v;
/* FIN-PROD-10D: a guarda agora AUTORIZA E GRAVA o marcador de cancelamento em andamento (pay_begin_external_cancel). */
/* FIN-PROD-11A: cada chamada e uma tentativa com id proprio (ultimaTentativa); o segundo argumento e SO o corte de elegibilidade. */
let ultimaTentativa = null;
const guarda = async (pagamento, corte = null, tentativa = crypto.randomUUID()) => { const r = (await as(U.CLIENT, "select public.pay_begin_external_cancel($1, $2::uuid, coalesce($3::timestamptz, now())) v", [pagamento, tentativa, corte], "service_role")).rows[0].v; if (r === "liberado") ultimaTentativa = tentativa; return r; }; /* ultimaTentativa = ultima AUTORIZADA */
const finalizar = async (pagamento, resultado, tentativa = ultimaTentativa) => (await as(U.CLIENT, "select public.pay_finish_external_cancel($1,$2::uuid,$3) v", [pagamento, tentativa, resultado], "service_role"));
const estadoCancelamento = async (pagamento, em = null) => (await db.query("select public.pay_external_cancel_state($1, coalesce($2::timestamptz, now())) v", [pagamento, em])).rows[0].v;
const abrir = (pagamento, motivo = "Pix original preservado para revisao do Owner") => as(U.OWNER, "select public.admin_pay_quarantine_open($1,$2) v", [pagamento, motivo]);
const fechar = (q, decisao, nota = "Decisao registrada pelo Owner na revisao") => as(U.OWNER, "select public.admin_pay_quarantine_close($1,$2,$3) v", [q, decisao, nota]);
async function pagamentoVencido() {
  await seedBase(); await politica(); await ligar();
  const slot = await slotEm(90); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  return { slot, req, pagamento: await cobrancaVencida(req) };
}

const minutosDoHold = async (req) => Number((await db.query("select extract(epoch from (hold_expires_at - now()))/60 m from public.appointment_payments where request_id=$1", [req])).rows[0].m);
const moverHorario = (slot, minutos) => db.query("update public.appointment_slots set starts_at=now()+make_interval(mins=>$2), ends_at=now()+make_interval(mins=>$2+60) where id=$1", [slot, minutos]);
const prepararCom = (uid, req, holdMin) => as(uid, "select public.pay_prepare_appointment_payment($1,$2,$3,$4) v", [uid, req, K(), holdMin], "service_role");

test("prazo (10D): cobranca NOVA exige 45 min (30 + 15 de folga) e sempre recebe os 30 min inteiros", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const longe = await slotEm(60); const justo = await slotEm(50); const curto = await slotEm(50); const quase = await slotEm(50);
  const rl = (await reservar(U.CLIENT, longe)).rows[0].v.id; const rj = (await reservar(U.OTHER, justo)).rows[0].v.id;
  const rc = (await reservar(U.OWNER, curto)).rows[0].v.id; const rq = (await reservar(U.CLIENT, quase)).rows[0].v.id;
  const a = await preparar(U.CLIENT, rl); assert.equal(a.ok, true, a.message);
  const minutos = await minutosDoHold(rl);
  assert.ok(minutos > 29.9 && minutos <= 30.01, `prazo comercial de 30 min, achei ${minutos}`);
  await moverHorario(justo, 46);
  const b = await preparar(U.OTHER, rj); assert.equal(b.ok, true, b.message);
  assert.ok(await minutosDoHold(rj) > 29.9, "com 46 min de antecedencia o prazo continua inteiro e sobram 16 min de folga");
  // 30..44 min: ANTES da correcao ainda gerava cobranca (so exigia 30); agora nao gera
  for (const [slot, req, uid, min] of [[curto, rc, U.OWNER, 29], [quase, rq, U.CLIENT, 44]]) {
    await moverHorario(slot, min);
    const c = await preparar(uid, req);
    assert.equal(c.ok, false, `${min} min`); assert.equal(c.code, "PT410", `${min} min`);
    assert.match(c.message, /escolha outro horario/i); assert.match(c.message, /45 minutos/);
    assert.equal((await db.query("select count(*)::int n from public.appointment_payments where request_id=$1", [req])).rows[0].n, 0, "nenhuma cobranca nasce");
    assert.equal((await db.query("select status from public.appointment_slots where id=$1", [slot])).rows[0].status, "held", "a reserva existente nao e tocada");
  }
}));

test("prazo (10D): a recuperacao idempotente de cobranca existente nao depende da antecedencia", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const slot = await slotEm(60); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id; const chave = K();
  const a = await as(U.CLIENT, "select public.pay_prepare_appointment_payment($1,$2,$3) v", [U.CLIENT, req, chave], "service_role"); assert.equal(a.ok, true, a.message);
  await moverHorario(slot, 20);
  const b = await as(U.CLIENT, "select public.pay_prepare_appointment_payment($1,$2,$3) v", [U.CLIENT, req, chave], "service_role");
  assert.equal(b.ok, true, "mesma chave: devolve a cobranca ja criada"); assert.equal(b.rows[0].v.replayed, true);
  const c = await preparar(U.CLIENT, req);
  assert.equal(c.ok, true, "outra chave com cobranca aberta: devolve a existente"); assert.equal(c.rows[0].v.replayed, true);
  assert.equal((await db.query("select count(*)::int n from public.appointment_payments where request_id=$1", [req])).rows[0].n, 1);
}));

test("prazo (10D): o servidor fixa os 30 min; PAYMENT_HOLD_MINUTES da Edge nao encurta nem alonga a oferta com pre-pagamento", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const s1 = await slotEm(120); const s2 = await slotEm(120); const s3 = await slotEm(120);
  const r1 = (await reservar(U.CLIENT, s1)).rows[0].v.id; const r2 = (await reservar(U.OTHER, s2)).rows[0].v.id; const r3 = (await reservar(U.OWNER, s3)).rows[0].v.id;
  for (const [uid, req, cfg] of [[U.CLIENT, r1, 5], [U.OTHER, r2, 120], [U.OWNER, r3, 30]]) {
    const r = await prepararCom(uid, req, cfg); assert.equal(r.ok, true, r.message);
    const m = await minutosDoHold(req);
    assert.ok(m > 29.9 && m <= 30.01, `config ${cfg} min -> prazo ${m}`);
  }
}));

test("prazo (10D): os 30 min contam a partir do QR: ao gravar o Pix pela primeira vez o prazo e reancorado, so para frente e nunca alem da folga de 15 min", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const folgado = await slotEm(90); const justo = await slotEm(46);
  const rf = (await reservar(U.CLIENT, folgado)).rows[0].v.id; const rj = (await reservar(U.OTHER, justo)).rows[0].v.id;
  for (const [uid, req, limiteMin] of [[U.CLIENT, rf, 30], [U.OTHER, rj, 30]]) {
    const p = (await preparar(uid, req)).rows[0].v; assert.equal(p.status, "criando");
    await db.query("update public.appointment_payments set hold_expires_at = hold_expires_at - interval '2 minutes' where id=$1", [p.id]); // 2 min gastos gerando o Pix
    const so_id = await as(uid, "select public.pay_register_provider_charge($1,$2,null,null) v", [p.id, "pay_sint_" + req.slice(0, 8)], "service_role"); assert.equal(so_id.ok, true, so_id.message);
    assert.ok(await minutosDoHold(req) < 28.1, "so o id externo gravado: o prazo NAO e mexido");
    const reg = await as(uid, "select public.pay_register_provider_charge($1,$2,'00020126SINTETICO',now()+interval '1 day') v", [p.id, "pay_sint_" + req.slice(0, 8)], "service_role"); assert.equal(reg.ok, true, reg.message);
    const m = await minutosDoHold(req);
    assert.ok(m > 29.9 && m <= limiteMin + 0.01, `QR gravado: 30 min inteiros a partir daqui, achei ${m}`);
    assert.equal(new Date(reg.rows[0].v.hold_expires_at).getTime(), new Date((await db.query("select hold_expires_at h from public.appointment_payments where id=$1", [p.id])).rows[0].h).getTime(), "a resposta traz o prazo vigente");
    await db.query("update public.appointment_payments set hold_expires_at = hold_expires_at - interval '3 minutes' where id=$1", [p.id]);
    await as(uid, "select public.pay_register_provider_charge($1,$2,'00020126SINTETICO',now()+interval '1 day') v", [p.id, "pay_sint_" + req.slice(0, 8)], "service_role");
    assert.ok(await minutosDoHold(req) < 27.1, "regravar o mesmo Pix (recuperacao) nao estende o prazo de novo");
  }
  const limite = (await db.query("select extract(epoch from (s.starts_at - p.hold_expires_at))/60 m from public.appointment_payments p join public.appointment_requests r on r.id=p.request_id join public.appointment_slots s on s.id=r.appointment_slot_id where p.request_id=$1", [rj])).rows[0].m;
  assert.ok(Number(limite) >= 15, `a folga de 15 min nunca e consumida (sobraram ${limite})`);
}));

test("quarentena: 'manter_pagamento' protege tambem DEPOIS de encerrada; 'retomar' devolve as regras normais", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  const q1 = (await abrir(pagamento)).rows[0].v.quarantine_id;
  assert.equal(await protegido(pagamento), true);
  const mantido = await fechar(q1, "manter_pagamento");
  assert.equal(mantido.rows[0].v.protegido_contra_cancelamento_automatico, true);
  assert.equal((await db.query("select status from public.appointment_payment_quarantines where id=$1", [q1])).rows[0].status, "encerrada");
  assert.equal(await protegido(pagamento), true, "encerrada com manter: continua protegida");
  assert.equal((await expirados()).some((x) => x.payment_id === pagamento), false, "nunca volta a lista do reconciliador");
  assert.equal(await guarda(pagamento), "em_quarentena_financeira");
  assert.equal((await as(U.CLIENT, "select public.pay_release_expired_hold($1) v", [pagamento], "service_role")).rows[0].v, "em_quarentena_financeira");
  // so uma nova decisao do Owner devolve a cobranca as regras normais
  const q2 = (await abrir(pagamento, "Nova revisao para decidir o destino da cobranca")).rows[0].v.quarantine_id;
  assert.equal(await protegido(pagamento), true);
  const retomado = await fechar(q2, "retomar_conciliacao_normal");
  assert.equal(retomado.rows[0].v.protegido_contra_cancelamento_automatico, false);
  assert.equal(await protegido(pagamento), false);
  assert.equal((await expirados()).some((x) => x.payment_id === pagamento), true);
  assert.equal(await guarda(pagamento), "liberado");
}));

test("concorrencia: quarentena aberta DEPOIS da listagem e da reconsulta ao Asaas ainda barra o cancelamento e a liberacao", () => tx(async () => {
  const { slot, req, pagamento } = await pagamentoVencido();
  const listaCarregada = await expirados();                       // o reconciliador ja leu a lista...
  assert.equal(listaCarregada.some((x) => x.payment_id === pagamento), true);
  await abrir(pagamento);                                          // ...e o Owner abre a quarentena no meio da rodada
  assert.equal(await guarda(pagamento), "em_quarentena_financeira", "a guarda NAO depende da lista carregada antes");
  assert.equal(await estadoCancelamento(pagamento), "nenhum", "recusada a guarda, nenhum marcador e gravado");
  // mesmo se o cancelamento externo ja tivesse acontecido (webhook PAYMENT_DELETED legitimo), a reserva nao e liberada
  await db.query("update public.appointment_payments set status='cancelado' where id=$1", [pagamento]);
  const lib = await as(U.CLIENT, "select public.pay_release_expired_hold($1) v", [pagamento], "service_role");
  assert.equal(lib.rows[0].v, "em_quarentena_financeira");
  assert.equal((await db.query("select status from public.appointment_slots where id=$1", [slot])).rows[0].status, "held");
  assert.equal((await db.query("select status from public.appointment_requests where id=$1", [req])).rows[0].status, "recebida");
}));

test("guarda do cancelamento: so 'liberado' para vencida e nao protegida; prazo, estado de dinheiro e inexistente nunca liberam", () => tx(async () => {
  const { req, pagamento } = await pagamentoVencido();
  assert.equal(await guarda(pagamento), "liberado");
  assert.equal(await guarda(pagamento, new Date(Date.now() - 24 * 3600 * 1000).toISOString()), "prazo_nao_venceu");
  assert.equal(await guarda(K()), "inexistente");
  for (const estado of ["recebido", "em_processamento", "em_contestacao", "divergente", "confirmado"]) {
    await db.query("update public.appointment_payments set status=$2 where id=$1", [pagamento, estado]);
    assert.equal(await guarda(pagamento), "estado_nao_cancelavel", estado);
  }
  assert.equal((await as(U.CLIENT, "select public.pay_begin_external_cancel($1, gen_random_uuid())", [pagamento])).ok, false, "cliente nao chama a guarda");
  assert.equal((await as(U.CLIENT, "select public.pay_finish_external_cancel($1, gen_random_uuid(), 'concluido')", [pagamento])).ok, false, "cliente nao resolve o marcador");
  assert.ok(req);
}));

/* ===================== FIN-PROD-10D: marcador de cancelamento em andamento ===================== */
const inserirMarcador = (pagamento, iniciouHaMin, expiraEmMin, status = "em_andamento", tentativa = crypto.randomUUID()) =>
  db.query("insert into public.appointment_payment_external_cancels(attempt_id,payment_id,status,started_at,expires_at,finished_at) values($5,$1,$2,now()-make_interval(mins=>$3),now()+make_interval(mins=>$4), case when $2='em_andamento' then null else now() end)", [pagamento, status, iniciouHaMin, expiraEmMin, tentativa]);

test("prazo (11A): QR tardio nao revive prazo vencido, credito de latencia limitado a 5 min e recarga/recuperacao nao reancoram", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const slot = await slotEm(180);
  const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  const p = (await preparar(U.CLIENT, req)).rows[0].v;
  const hold = async () => (await db.query("select extract(epoch from (hold_expires_at - now()))/60 m from public.appointment_payments where id=$1", [p.id])).rows[0].m;
  const reg = (payload) => as(U.CLIENT, "select public.pay_register_provider_charge($1,'pay_sint_11a',$2,now()+interval '1 day') v", [p.id, payload], "service_role");
  // 1) 12 min de latencia ate o primeiro QR: o prazo original (30 - 12 = 18 min restantes) so ganha +5 min de credito
  await db.query("update public.appointment_payments set hold_expires_at = now() + interval '18 minutes' where id=$1", [p.id]);
  assert.equal((await reg("00020126SINTETICO")).ok, true);
  const m1 = await hold(); assert.ok(m1 > 22.9 && m1 <= 23.01, `credito limitado a 5 min: ${m1}`);
  // 2) recarga / recuperacao do mesmo QR (ja registrado): nao mexe
  assert.equal((await reg("00020126SINTETICO")).ok, true);
  assert.ok(Math.abs((await hold()) - m1) < 0.05, "regravar o QR nao reancora");
  await db.query("update public.appointment_payments set hold_expires_at = hold_expires_at - interval '4 minutes' where id=$1", [p.id]);
  assert.equal((await reg("00020126OUTROQR")).ok, true);
  assert.ok((await hold()) < m1 - 3.9, "QR diferente em recarga tambem nao reancora");
}));

test("prazo (11A): primeiro QR so depois do prazo vencido nao revive o prazo", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const slot = await slotEm(180);
  const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  const p = (await preparar(U.CLIENT, req)).rows[0].v;
  await db.query("update public.appointment_payments set hold_expires_at = now() - interval '3 minutes' where id=$1", [p.id]);
  const r = await as(U.CLIENT, "select public.pay_register_provider_charge($1,'pay_sint_11a2','00020126SINTETICO',now()+interval '1 day') v", [p.id], "service_role");
  assert.equal(r.ok, true, r.message);
  const m = (await db.query("select extract(epoch from (hold_expires_at - now()))/60 m from public.appointment_payments where id=$1", [p.id])).rows[0].m;
  assert.ok(m < 0, `prazo vencido continua vencido: ${m}`);
}));

test("marcador (11A): corte retroativo de 15 min e SO elegibilidade - o marcador nasce vigente pelo relogio do banco (10 min cheios)", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  await db.query("update public.appointment_payments set hold_expires_at = now() - interval '20 minutes' where id=$1", [pagamento]);
  const corte = (await db.query("select (now() - interval '15 minutes')::text c")).rows[0].c;
  assert.equal(await guarda(pagamento, corte), "liberado");
  const m = (await db.query("select attempt_id::text attempt_id, extract(epoch from (expires_at - now()))/60 vida, extract(epoch from (now() - started_at)) idade from public.appointment_payment_external_cancels where payment_id=$1", [pagamento])).rows[0];
  assert.equal(m.attempt_id, ultimaTentativa);
  assert.ok(m.vida > 9.9 && m.vida <= 10.01, `vida real do marcador ${m.vida} min (nunca 5 min por causa do corte)`);
  assert.ok(m.idade >= 0 && m.idade < 5, "started_at e o relogio do banco, nao o corte");
  assert.equal(await estadoCancelamento(pagamento), "em_andamento", "recem-criado e vigente");
  const q = await abrir(pagamento);
  assert.equal(q.ok, false, "quarentena recusada durante o DELETE"); assert.equal(q.code, "P0001");
}));

test("marcador (11A): dentro da carencia (vencido ha 5 min, corte de 15) nao libera; o corte nao vira data do marcador", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  await db.query("update public.appointment_payments set hold_expires_at = now() - interval '5 minutes' where id=$1", [pagamento]);
  const corte = (await db.query("select (now() - interval '15 minutes')::text c")).rows[0].c;
  assert.equal(await guarda(pagamento, corte), "prazo_nao_venceu");
  assert.equal((await db.query("select count(*)::int n from public.appointment_payment_external_cancels")).rows[0].n, 0);
}));

test("marcador (11A): finalizacao so atinge a tentativa dela; finalizacao tardia de marcador antigo (substituido) devolve false e nao toca o novo", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  const A = crypto.randomUUID();
  await inserirMarcador(pagamento, 20, -10, "em_andamento", A);          // execucao antiga morta (expirada)
  assert.equal(await guarda(pagamento), "liberado");                      // tentativa B substitui A
  const B = ultimaTentativa;
  const st = async () => (await db.query("select status from public.appointment_payment_external_cancels where payment_id=$1 order by seq", [pagamento])).rows.map((x) => x.status);
  assert.deepEqual(await st(), ["substituido", "em_andamento"]);
  assert.equal((await finalizar(pagamento, "concluido", A)).rows[0].v, false, "A ja foi substituida: false, nao e sucesso");
  assert.deepEqual(await st(), ["substituido", "em_andamento"], "o marcador B continua intacto");
  assert.equal(await estadoCancelamento(pagamento), "em_andamento");
  assert.equal((await finalizar(pagamento, "concluido", crypto.randomUUID())).rows[0].v, false, "id desconhecido: false");
  assert.equal((await finalizar(pagamento, "concluido", null)).rows[0].v, false, "sem id: false");
  assert.equal((await finalizar(pagamento, "inconclusivo", B)).rows[0].v, true);
  assert.equal((await finalizar(pagamento, "concluido", B)).rows[0].v, false, "ja resolvido: nao resolve duas vezes");
}));

test("marcador (11A): execucao interrompida (marcador vencido) vale inconclusivo; a propria tentativa ainda finaliza tarde se ninguem a substituiu", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  const A = crypto.randomUUID();
  await inserirMarcador(pagamento, 20, -10, "em_andamento", A);
  assert.equal(await estadoCancelamento(pagamento), "inconclusivo");
  assert.equal((await finalizar(pagamento, "inconclusivo", A)).rows[0].v, true);
  assert.equal(await estadoCancelamento(pagamento), "inconclusivo");
}));

test("marcador (11A): nova tentativa apos recuperacao segura; reutilizar o id nao libera; finalizar de outro pagamento nao atinge", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  assert.equal(await guarda(pagamento), "liberado"); const A = ultimaTentativa;
  assert.equal((await finalizar(pagamento, "inconclusivo", A)).rows[0].v, true);
  assert.equal(await guarda(pagamento, null, A), "tentativa_repetida", "id ja usado nunca autoriza");
  assert.equal(await guarda(pagamento, null, null), "tentativa_invalida");
  assert.equal(await guarda(pagamento), "liberado", "inconclusivo + reconsulta viva: nova tentativa com id novo");
  const B = ultimaTentativa;
  assert.notEqual(A, B);
  const outro = (await db.query("select gen_random_uuid() u")).rows[0].u;
  assert.equal((await finalizar(outro, "concluido", B)).rows[0].v, false, "tentativa de outro pagamento nao e resolvida");
  assert.equal(await estadoCancelamento(pagamento), "em_andamento");
}));

test("concorrencia (10D): a guarda GRAVA o marcador; a segunda tentativa e recusada; a quarentena NAO abre enquanto o cancelamento esta em andamento", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  assert.equal(await guarda(pagamento), "liberado");
  assert.equal(await estadoCancelamento(pagamento), "em_andamento");
  assert.equal(await guarda(pagamento), "cancelamento_em_andamento", "nao ha dois DELETE simultaneos para a mesma cobranca");
  const q = await abrir(pagamento);
  assert.equal(q.ok, false); assert.match(q.message, /cancelamento externo em andamento/i);
  assert.equal((await db.query("select count(*)::int n from public.appointment_payment_quarantines")).rows[0].n, 0, "nenhuma quarentena criada");
  assert.equal(await protegido(pagamento), false);
  // resolvido o cancelamento, a quarentena volta a poder ser aberta (cobranca ainda viva: 'recusado')
  assert.equal((await finalizar(pagamento, "recusado")).rows[0].v, true);
  assert.equal(await estadoCancelamento(pagamento), "nenhum");
  assert.equal((await abrir(pagamento)).ok, true);
}));

test("concorrencia (10D): quarentena aberta ANTES da guarda impede o marcador; marcador ANTES impede a quarentena (exclusao mutua da decisao)", () => tx(async () => {
  const a = await pagamentoVencido();
  await abrir(a.pagamento);
  assert.equal(await guarda(a.pagamento), "em_quarentena_financeira");
  assert.equal((await db.query("select count(*)::int n from public.appointment_payment_external_cancels where payment_id=$1", [a.pagamento])).rows[0].n, 0);
}));

test("resultado inconclusivo (10D): o marcador fica 'inconclusivo', a quarentena aberta depois e aceita COM AVISO e a reserva nunca e liberada", () => tx(async () => {
  const { slot, req, pagamento } = await pagamentoVencido();
  assert.equal(await guarda(pagamento), "liberado");
  assert.equal((await finalizar(pagamento, "inconclusivo")).rows[0].v, true);
  assert.equal(await estadoCancelamento(pagamento), "inconclusivo");
  assert.equal((await finalizar(pagamento, "inconclusivo")).rows[0].v, false, "sem marcador em andamento nada e resolvido");
  const q = await abrir(pagamento);
  assert.equal(q.ok, true, q.message); assert.equal(q.rows[0].v.cancelamento_externo_inconclusivo, true);
  const evento = (await db.query("select note from public.appointment_payment_quarantine_events where quarantine_id=$1", [q.rows[0].v.quarantine_id])).rows[0].note;
  assert.match(evento, /cancelamento externo anterior inconclusivo/i);
  // o provedor cancelou de fato (webhook PAYMENT_DELETED chega depois): a reserva continua presa pela quarentena
  await db.query("update public.appointment_payments set status='cancelado' where id=$1", [pagamento]);
  assert.equal((await as(U.CLIENT, "select public.pay_release_expired_hold($1) v", [pagamento], "service_role")).rows[0].v, "em_quarentena_financeira");
  assert.equal((await db.query("select status from public.appointment_slots where id=$1", [slot])).rows[0].status, "held");
  assert.equal((await db.query("select status from public.appointment_requests where id=$1", [req])).rows[0].status, "recebida");
}));

test("resultado inconclusivo (10D): sem quarentena, nova rodada que reconsulta a cobranca viva substitui o marcador antigo e pode tentar de novo", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  await guarda(pagamento); await finalizar(pagamento, "inconclusivo");
  assert.equal(await guarda(pagamento), "liberado", "inconclusivo + cobranca reconsultada viva: novo marcador");
  const linhas = (await db.query("select status from public.appointment_payment_external_cancels where payment_id=$1 order by seq", [pagamento])).rows.map((x) => x.status);
  assert.deepEqual(linhas, ["substituido", "em_andamento"]);
}));

test("marcador expirado (10D): execucao morta (>10 min) vale como inconclusivo: nao bloqueia a quarentena, avisa, e a guarda o substitui", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  await inserirMarcador(pagamento, 20, -10);                       // comecou ha 20 min, expirou ha 10 min
  assert.equal(await estadoCancelamento(pagamento), "inconclusivo");
  const q = await abrir(pagamento);
  assert.equal(q.ok, true, q.message); assert.equal(q.rows[0].v.cancelamento_externo_inconclusivo, true);
}));

test("marcador expirado (10D): sem quarentena, a guarda substitui o marcador de uma execucao morta e autoriza de novo", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  await inserirMarcador(pagamento, 20, -10);
  assert.equal(await guarda(pagamento), "liberado");
  const linhas = (await db.query("select status from public.appointment_payment_external_cancels where payment_id=$1 order by seq", [pagamento])).rows.map((x) => x.status);
  assert.deepEqual(linhas, ["substituido", "em_andamento"]);
}));

test("marcador vigente (10D): dentro dos 10 min vale 'em_andamento'; a liberacao da reserva tambem espera", () => tx(async () => {
  const { slot, pagamento } = await pagamentoVencido();
  await inserirMarcador(pagamento, 1, 9);
  assert.equal(await estadoCancelamento(pagamento), "em_andamento");
  await db.query("update public.appointment_payments set status='cancelado' where id=$1", [pagamento]);
  assert.equal((await as(U.CLIENT, "select public.pay_release_expired_hold($1) v", [pagamento], "service_role")).rows[0].v, "cancelamento_em_andamento");
  assert.equal((await db.query("select status from public.appointment_slots where id=$1", [slot])).rows[0].status, "held");
  await db.query("update public.appointment_payment_external_cancels set status='concluido', finished_at=now() where payment_id=$1", [pagamento]);
  assert.equal((await as(U.CLIENT, "select public.pay_release_expired_hold($1) v", [pagamento], "service_role")).rows[0].v, "liberada", "concluido: o fluxo normal libera");
}));

test("marcador (10D): resultado invalido e recusado; trilha so de inclusao (sem DELETE, estados finais imutaveis); simulacao lista os pendentes", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  await guarda(pagamento);
  const ruim = await finalizar(pagamento, "qualquer"); assert.equal(ruim.ok, false); assert.equal(ruim.code, "22023");
  assert.equal((await finalizar(pagamento, "concluido")).rows[0].v, true);
  for (const sql of ["delete from public.appointment_payment_external_cancels", "update public.appointment_payment_external_cancels set status='em_andamento', finished_at=null"]) {
    await db.exec("savepoint t"); let codigo = null;
    try { await db.exec(sql); } catch (e) { codigo = e.code; await db.exec("rollback to savepoint t"); }
    assert.equal(codigo, "42501", sql);
  }
}));

test("simulacao (10D): lista os cancelamentos externos pendentes (em andamento e inconclusivos) sem gravar nada", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  assert.deepEqual((await as(U.OWNER, "select public.admin_pay_reconcile_dry_run() v")).rows[0].v.cancelamentos_externos_pendentes, []);
  await guarda(pagamento);
  const antes = (await db.query("select count(*)::int n from public.appointment_payment_external_cancels")).rows[0].n;
  const sim = (await as(U.OWNER, "select public.admin_pay_reconcile_dry_run() v")).rows[0].v;
  assert.deepEqual(sim.cancelamentos_externos_pendentes, [{ payment_id: pagamento, estado: "em_andamento" }]);
  await finalizar(pagamento, "inconclusivo");
  assert.deepEqual((await as(U.OWNER, "select public.admin_pay_reconcile_dry_run() v")).rows[0].v.cancelamentos_externos_pendentes, [{ payment_id: pagamento, estado: "inconclusivo" }]);
  await finalizar(pagamento, "concluido");
  assert.equal((await db.query("select count(*)::int n from public.appointment_payment_external_cancels")).rows[0].n, antes, "a simulacao nao grava marcador");
}));

test("simulacao: separa candidato interno, estado real (nao consultado), cancelamento permitido, reserva liberavel, protegidos, sem cobranca, recebimentos e matriculas", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const slots = [await slotEm(90), await slotEm(95), await slotEm(100), await slotEm(105), await slotEm(110)];
  const users = [U.CLIENT, U.OTHER, U.OWNER];
  const r = [];
  for (let i = 0; i < 5; i++) r.push((await reservar(i < 3 ? users[i] : U.CLIENT, slots[i])).rows[0].v.id);
  const comCobranca = await cobrancaVencida(r[0], U.CLIENT);
  const semIdNoProvedor = (await db.query("insert into public.appointment_payments(request_id,client_id,offering_id,idempotency_key,external_reference,amount_cents,status,due_date,hold_expires_at) values($1,$2,$3,gen_random_uuid(),$4,15000,$5,current_date,now()-$6::interval) returning id", [r[1], U.OTHER, OFFER, "appointment:" + K(), "vencido", "2 hours"])).rows[0].id;
  const emQuarentena = await cobrancaVencida(r[2], U.OWNER); await abrir(emQuarentena);
  const recebido = await cobrancaVencida(r[3], U.CLIENT); await db.query("update public.appointment_payments set status='recebido' where id=$1", [recebido]);
  /* r[4]: reservado, sem nenhuma cobranca */
  const antes = (await db.query("select (select count(*) from public.appointment_payments) p, (select count(*) from public.appointment_slots where status='held') s, (select count(*) from public.appointment_payment_quarantines) q")).rows[0];
  const sim = (await as(U.OWNER, "select public.admin_pay_reconcile_dry_run() v")).rows[0].v;
  const por = Object.fromEntries(sim.candidatos_internos.map((x) => [x.payment_id, x]));
  assert.ok(por[comCobranca] && por[semIdNoProvedor], "candidatos internos");
  assert.equal(por[comCobranca].tem_cobranca_no_provedor, true);
  assert.equal(por[comCobranca].estado_real_no_asaas, "nao_consultado");
  assert.equal(por[comCobranca].cancelamento_no_provedor, "somente_se_asaas_responder_pendente_ou_vencida", "ter id no provedor NAO e cancelamento certo");
  assert.match(por[semIdNoProvedor].cancelamento_no_provedor, /^nao_aplicavel_sem_cobranca/);
  assert.equal(por[comCobranca].reserva_liberavel, true);
  assert.equal(por[emQuarentena], undefined, "quarentena ativa nao e candidata");
  assert.deepEqual(sim.protegidos_quarentena_ativa, [emQuarentena]);
  assert.deepEqual(sim.solicitacoes_sem_cobranca, [r[4]]);
  assert.deepEqual(sim.recebimentos_em_recuperacao.map((x) => x.payment_id), [recebido]);
  assert.equal(por[recebido], undefined, "recebimento nunca e candidato a cancelamento");
  assert.equal(Number(sim.matriculas_pendentes), 0);
  const depois = (await db.query("select (select count(*) from public.appointment_payments) p, (select count(*) from public.appointment_slots where status='held') s, (select count(*) from public.appointment_payment_quarantines) q")).rows[0];
  assert.deepEqual(depois, antes, "somente leitura: nada cancelado, liberado ou gravado");
  assert.equal(JSON.stringify(sim).includes("provider_payment_id"), false);
}));

/* ---- rollback nao destrutivo: roda o arquivo real em PGlite, dentro de uma transacao descartada ---- */
const ROLLBACK = readFileSync(new URL("../../supabase/rollbacks/202612080001_rollback_fin_prod10b_antecedencia_e_quarentena.sql", import.meta.url), "utf8")
  .replace(/^\s*begin;/im, "").replace(/commit;\s*$/i, "");
async function rodarRollback() {
  await db.exec("savepoint rb");
  try { await db.exec(ROLLBACK); return { ok: true }; }
  catch (e) { await db.exec("rollback to savepoint rb"); return { ok: false, code: e.code, message: String(e.message) }; }
}
const existe = async (nome) => (await db.query("select to_regclass($1) t", [nome])).rows[0].t !== null;

test("rollback: sem registros remove as estruturas e restaura as funcoes anteriores", () => tx(async () => {
  const r = await rodarRollback();
  assert.equal(r.ok, true, r.message);
  assert.equal(await existe("public.appointment_payment_quarantines"), false);
  assert.equal(await existe("public.appointment_payment_quarantine_events"), false);
  const fn = (await db.query("select pg_get_functiondef('public.pay_list_expired_unpaid(timestamptz)'::regprocedure) d")).rows[0].d;
  assert.equal(/quarantine|protected/i.test(fn), false, "corpo anterior restaurado");
}));

test("rollback: com quarentena ATIVA recusa, nao apaga dados nem trilha e mantem a protecao", () => tx(async () => {
  const { pagamento } = await pagamentoVencido(); await abrir(pagamento);
  const r = await rodarRollback();
  assert.equal(r.ok, false); assert.equal(r.code, "P0001"); assert.match(r.message, /Rollback recusado/);
  assert.equal((await db.query("select count(*)::int n from public.appointment_payment_quarantines")).rows[0].n, 1);
  assert.equal((await db.query("select count(*)::int n from public.appointment_payment_quarantine_events")).rows[0].n, 1);
  assert.equal(await protegido(pagamento), true);
}));

test("rollback: com quarentena ENCERRADA (e trilha) tambem recusa e preserva tudo", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  const q = (await abrir(pagamento)).rows[0].v.quarantine_id; await fechar(q, "manter_pagamento");
  const r = await rodarRollback();
  assert.equal(r.ok, false); assert.match(r.message, /1 quarentena/);
  assert.equal((await db.query("select count(*)::int n from public.appointment_payment_quarantine_events where quarantine_id=$1", [q])).rows[0].n, 2);
  assert.equal(await protegido(pagamento), true, "pagamento mantido continua protegido");
}));

test("rollback (10D): so com registro de cancelamento externo (sem quarentena) tambem recusa e preserva a trilha", () => tx(async () => {
  const { pagamento } = await pagamentoVencido();
  assert.equal(await guarda(pagamento), "liberado");
  const r = await rodarRollback();
  assert.equal(r.ok, false); assert.equal(r.code, "P0001"); assert.match(r.message, /1 registro\(s\) de cancelamento externo/);
  assert.equal(await existe("public.appointment_payment_external_cancels"), true);
  assert.equal((await db.query("select count(*)::int n from public.appointment_payment_external_cancels")).rows[0].n, 1);
  const f = (await db.query("select pg_get_functiondef('public.pay_register_provider_charge(uuid,text,text,timestamptz)'::regprocedure) d")).rows[0].d;
  assert.match(f, /hold_expires_at/, "recusado: nenhuma funcao foi restaurada");
}));

test("rollback (10D): sem registros remove tambem o marcador e restaura pay_register_provider_charge ao corpo anterior", () => tx(async () => {
  const r = await rodarRollback();
  assert.equal(r.ok, true, r.message);
  assert.equal(await existe("public.appointment_payment_external_cancels"), false);
  const f = (await db.query("select pg_get_functiondef('public.pay_register_provider_charge(uuid,text,text,timestamptz)'::regprocedure) d")).rows[0].d;
  assert.equal(/hold_expires_at|prepayment/.test(f), false, "sem o reancoramento do prazo");
  for (const fn of ["pay_begin_external_cancel", "pay_finish_external_cancel", "pay_external_cancel_state", "pay_external_cancel_guard"]) {
    assert.equal((await db.query("select count(*)::int n from pg_proc where proname=$1", [fn])).rows[0].n, 0, fn);
  }
}));

test("rollback (10D): protecao transacional - as tres tabelas de trilha sao travadas (ACCESS EXCLUSIVE) ANTES da contagem, com lock_timeout e sem DELETE/TRUNCATE", () => {
  const lock = ROLLBACK.search(/set local lock_timeout/i);
  const contagem = ROLLBACK.search(/select count\(\*\) from public\.appointment_payment_quarantines/);
  assert.ok(lock >= 0 && lock < contagem, "lock_timeout definido antes de travar e contar");
  for (const t of ["appointment_payment_quarantines", "appointment_payment_quarantine_events", "appointment_payment_external_cancels"]) {
    const i = ROLLBACK.indexOf(`lock table public.${t} in access exclusive mode`);
    assert.ok(i >= 0 && i < contagem, `${t} travada antes da contagem`);
    assert.ok(i < ROLLBACK.search(/drop table/i), `${t} travada antes de qualquer drop`);
  }
  assert.equal(/\b(delete\s+from|truncate)\b/i.test(ROLLBACK), false);
});

test("rollback: o arquivo nunca apaga dados (sem DELETE/TRUNCATE) e a guarda vem antes de qualquer alteracao", () => {
  assert.equal(/\b(delete\s+from|truncate)\b/i.test(ROLLBACK), false);
  assert.ok(ROLLBACK.indexOf("Rollback recusado") < ROLLBACK.search(/create or replace function|drop (table|function)/i), "a guarda precede qualquer drop ou recriacao");
});