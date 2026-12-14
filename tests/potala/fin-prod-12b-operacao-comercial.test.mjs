import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/*
 * FIN-PROD-12B | Operacao comercial autonoma: preflight no servidor, ativacao integrada, bloqueio de emergencia,
 * controles avancados, cron restrito ao job do reconciliador, historico append-only e quarentena preservada.
 * Aplica TODAS as migrations reais em PGlite (pg_cron simulado so com o necessario); cada teste roda em transacao
 * desfeita. Sem rede, sem Asaas, sem Pix real.
 */
const DIR = new URL("../../supabase/migrations/", import.meta.url);
const MIGRATION = new URL("../../supabase/migrations/202612090001_fin_prod12b_operacao_comercial.sql", import.meta.url);
const ROLLBACK = new URL("../../supabase/rollbacks/202612090001_rollback_fin_prod12b_operacao_comercial.sql", import.meta.url);
const U = { OWNER: "00000000-0000-0000-0000-0000000000f1", A: "00000000-0000-0000-0000-0000000000a1", B: "00000000-0000-0000-0000-0000000000b1" };
const OFERTA = "fin12b-oferta", PROF = "fin12b-prof";
const MOTIVO = "Abertura comercial do Instituto";

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create schema auth; create schema extensions; create schema storage; create schema vault;
  create table vault.secrets(name text primary key);
  insert into vault.secrets(name) values ('potala_pay_reconcile_token');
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
// pg_cron simulado: o job 1 (varredor de salas) e o job do reconciliador financeiro. So o necessario para provar o recorte.
await db.exec(`
  create schema cron;
  create table cron.job(jobid bigserial primary key, jobname text, schedule text, active boolean not null default true);
  create function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null)
    returns void language sql as $$ update cron.job set active = coalesce($6, active) where jobid = $1 $$;
  insert into cron.job(jobname, schedule, active) values ('potala-livekit-sweeper', '* * * * *', true), ('potala-pay-reconcile-v1', '*/5 * * * *', false);
`);
for (const [k, e] of [["OWNER", "owner"], ["A", "a"], ["B", "b"]]) await db.query("insert into auth.users(id, email) values ($1,$2)", [U[k], `${e}@fin12b.test`]);
await db.query("insert into public.users(id,role,name,email,active) values ($1,'owner','Owner','owner@fin12b.test',true)", [U.OWNER]);
after(async () => { await db.close(); });

async function tx(fn) { await db.exec("begin"); try { return await fn(); } finally { await db.exec("rollback"); } }
const um = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const n = async (sql, p = []) => Number((await um(sql, p)).n);
async function como(papel, sql, params = [], uid = null) {
  await db.exec("savepoint cmd");
  try {
    await db.exec(`set local role ${papel}`);
    await db.query("select set_config('test.uid', $1, true)", [uid ?? ""]);
    const r = await db.query(sql, params);
    await db.exec("reset role; release savepoint cmd");
    return { ok: true, rows: r.rows };
  } catch (e) {
    await db.exec("rollback to savepoint cmd; reset role");
    return { ok: false, code: e.code, message: String(e.message) };
  }
}
const own = (sql, p = []) => como("authenticated", sql, p, U.OWNER);
const svc = (sql, p = []) => como("service_role", sql, p);
async function ok(r) { assert.equal(r.ok, true, r.message); return r.rows[0].v; }
const status = async () => ok(await own("select public.admin_pay_commercial_status() v"));
const hist = async () => (await db.query("select setting, old_value, new_value, source, action, reason, actor from public.pay_config_history order by seq")).rows;
const chaves = async () => um("select (select charges_enabled from public.pay_runtime_settings) c, (select pilot_only from public.pay_runtime_settings) p, (select enabled from public.pay_auto_confirm_settings) a, (select active from cron.job where jobname='potala-pay-reconcile-v1') j, (select active from cron.job where jobname='potala-livekit-sweeper') s");

/** Servico com Pix (politica ligada + preco ativo) e dois clientes com pedido e horario reservado. Nenhuma autorizacao de piloto. */
async function semear({ servico = true } = {}) {
  const ids = {};
  {
    await db.query(`insert into public.op_records(collection,id,document) values
      ('profiles',$1,jsonb_build_object('id',$1::text,'display_name','Profissional','active',true,'published',true,'roles',jsonb_build_array('professional'))),
      ('activity_definitions','fin12b-def',jsonb_build_object('id','fin12b-def','kind','appointment','title','Atendimento')),
      ('activity_offerings',$2::text,jsonb_build_object('id',$2::text,'definition_id','fin12b-def','active',true,'published',true,'professional_id',$1,'mode','online'))`, [PROF, OFERTA]);
    await db.query("insert into public.appointment_service_prices(offering_id, amount_cents, active) values ($1, 15000, true)", [OFERTA]);
    if (servico) await db.query("insert into public.pay_offering_policies(offering_id, enabled, require_prepayment, updated_by) values ($1, true, true, $2)", [OFERTA, U.OWNER]);
  }
  for (const k of ["A", "B"]) {
    const r = await db.query(`insert into public.appointment_requests(idempotency_key, service, modality, requester_name, contact_type, contact, preferred_date, preferred_period, requester_user_id, offering_id)
      values (gen_random_uuid(), 'Atendimento', 'online', $1, 'email', $2, current_date + 3, 'tarde', $3, $4) returning id`, [`Cliente ${k}`, `${k.toLowerCase()}@fin12b.test`, U[k], OFERTA]);
    const min = (k === "A" ? 3 : 4) * 24 * 60;
    const s = await db.query(`insert into public.appointment_slots(offering_id, professional_profile_id, starts_at, ends_at, status, held_by_request_id, created_by)
      values ($1, $2, now() + make_interval(mins => $3::int), now() + make_interval(mins => $3::int + 60), 'held', $4, $5) returning id`, [OFERTA, PROF, min, r.rows[0].id, U.OWNER]);
    await db.query("update public.appointment_requests set appointment_slot_id = $1 where id = $2", [s.rows[0].id, r.rows[0].id]);
    ids[k] = { req: r.rows[0].id, slot: s.rows[0].id };
  }
  return ids;
}
/** Deixa tudo pronto para a ativacao (reconciliador ligado pelo caminho oficial, com candidatos = 0). */
async function prontoParaAtivar() {
  const ids = await semear();
  await ligarCron();
  for (const chave of ["provider_api", "webhook_delivery"])
    await ok(await own("select public.admin_pay_verify_dependency($1,$2) v", [chave, `Evidencia sintetica verificada para ${chave}`]));
  return ids;
}
async function ligarCron() {
  await ok(await own("select public.admin_pay_verify_dependency('reconciler_execution',$1) v", ["Execucao supervisionada sintetica do reconciliador"]));
  const revisao = (await status()).revisao_reconciliador;
  return ok(await own("select public.admin_pay_set_reconcile_cron(true, $1, $2, $3) v",
    ["Reconciliador ligado depois da chamada manual", revisao.total, revisao.revisao]));
}
const KEY = (k) => `00000000-0000-4000-8000-${String(k).padStart(12, "0")}`;
let evN = 0;
const prov = (pay) => `pay_${pay.id.slice(0, 8)}`;
async function preparar(k, ids, chave = null) {
  const r = await svc("select public.pay_prepare_appointment_payment($1,$2,$3,30) as v", [U[k], ids[k].req, chave ?? KEY(k === "A" ? 1 : 2)]);
  if (!r.ok) return r;
  const p = r.rows[0].v;
  const reg = await svc("select public.pay_register_provider_charge($1,$2,'000201',now() + interval '1 day') as v", [p.id, prov(p)]);
  assert.equal(reg.ok, true, reg.message);
  return { ok: true, pay: p };
}
async function evento(pay, ev) {
  const r = await svc("select public.pay_apply_webhook_event($1,$2,$3,$4,$5,$6,$7,$8,$9) as v",
    [`evt_${++evN}`, ev, "2026-12-09 10:00:00", prov(pay), pay.external_reference, 15000, null, "X", "PIX"]);
  assert.equal(r.ok, true, r.message);
  return r.rows[0].v.resultado;
}
const vencer = async (payId) => {
  await db.exec("set session_replication_role=replica");
  await db.query("update public.appointment_payments set hold_expires_at = now() - interval '5 minutes' where id = $1", [payId]);
  await db.exec("set session_replication_role=origin");
};

test("aplicar a migration nao liga nada: chaves como estavam, historico vazio, estado 'fechado'", () => tx(async () => {
  const c = await chaves();
  assert.deepEqual([c.c, c.p, c.a, c.j, c.s], [false, false, false, false, true]);
  assert.equal(await n("select count(*)::int n from public.pay_config_history"), 0);
  const s = await status();
  assert.equal(s.estado, "fechado");
  assert.equal(s.chaves.cobrancas_ligadas, false);
  assert.equal(s.chaves.reconciliador.existe, true);
  assert.equal(s.preflight.ready, false);
}));

test("seguranca | so o Owner executa; anon e usuario comum recusados; internas e tabelas fechadas ao navegador", () => tx(async () => {
  const chamadas = [
    "select public.admin_pay_commercial_status() v", "select public.admin_pay_config_history(10) v",
    "select public.admin_pay_commercial_enable('Motivo de teste valido') v", "select public.admin_pay_commercial_pause('Motivo de teste valido') v",
    "select public.admin_pay_set_charges_enabled(false,'Motivo de teste valido') v", "select public.admin_pay_set_auto_confirm(false,'Motivo de teste valido') v",
    "select public.admin_pay_set_reconcile_cron(false,'Motivo de teste valido',0) v"];
  for (const sql of chamadas) {
    const a = await como("authenticated", sql, [], U.A);
    assert.equal(a.ok, false, `cliente comum: ${sql}`); assert.equal(a.code, "42501", sql);
    const an = await como("anon", sql, []);
    assert.equal(an.ok, false, `anon: ${sql}`); assert.equal(an.code, "42501", sql);
    const sv = await svc(sql);
    assert.equal(sv.ok, false, `service_role sem Owner nao e Owner: ${sql}`); assert.equal(sv.code, "42501", sql);
  }
  for (const sql of ["select public.pay_commercial_preflight() v", "select public.pay_reconcile_cron_set(true)", "select public.pay_reconcile_cron_state() v",
    "select public.pay_cfg_mark('x','y')", "update public.pay_runtime_settings set charges_enabled = true",
    "update public.pay_auto_confirm_settings set enabled = true", "select * from public.pay_config_history", "insert into public.pay_config_history(setting, source) values ('charges_enabled','sql')"]) {
    const r = await como("authenticated", sql, [], U.OWNER);
    assert.equal(r.ok, false, `Owner no navegador nao faz: ${sql}`); assert.equal(r.code, "42501", sql);
  }
  assert.deepEqual(await chaves().then((c) => [c.c, c.p, c.a, c.j]), [false, false, false, false]);
}));

test("preflight | sem servico com Pix a ativacao e recusada e NADA muda", () => tx(async () => {
  await semear({ servico: false });
  await ligarCron();
  const antes = await chaves();
  const r = await own("select public.admin_pay_commercial_enable($1) v", [MOTIVO]);
  assert.equal(r.ok, false); assert.equal(r.code, "PT409");
  assert.match(r.message, /ofertas_com_pix/);
  assert.deepEqual(await chaves(), antes, "nenhuma chave mudou");
  assert.equal((await hist()).filter((h) => h.action === "ativar_comercial").length, 0, "nada de ativacao no historico");
}));

test("preflight | Vault nao verificavel falha fechado; evidencias externas exigem Owner e ficam auditadas", () => tx(async () => {
  await semear();
  await ligarCron();
  await db.exec("drop table vault.secrets");
  let s = await status();
  assert.ok(s.preflight.bloqueios.includes("segredo_reconciliador"));
  assert.equal(s.preflight.ready, false);
  const cliente = await como("authenticated", "select public.admin_pay_verify_dependency('provider_api','Teste real autorizado') v", [], U.A);
  assert.equal(cliente.code, "42501");
  const anon = await como("anon", "select public.admin_pay_verify_dependency('provider_api','Teste real autorizado') v");
  assert.equal(anon.code, "42501");
  for (const key of ["provider_api", "webhook_delivery"])
    await ok(await own("select public.admin_pay_verify_dependency($1,$2) v", [key, `Referencia sintetica de ${key}`]));
  s = await status();
  assert.equal(s.preflight.ready, false, "homologacao nao substitui verificacao do segredo no cofre");
  assert.equal((await hist()).filter((h) => h.action === "homologacao").length, 3);
}));

test("preflight | reconciliador pausado bloqueia; motivo curto e recusado; politica sem preco ativo bloqueia", () => tx(async () => {
  await semear();
  let r = await own("select public.admin_pay_commercial_enable($1) v", [MOTIVO]);
  assert.equal(r.code, "PT409"); assert.match(r.message, /reconciliador_ativo/); assert.doesNotMatch(r.message, /ofertas_com_pix/);
  r = await own("select public.admin_pay_commercial_enable('curto') v");
  assert.equal(r.ok, false); assert.equal(r.code, "22023");
  await ligarCron();
  await db.query("update public.appointment_service_prices set active = false where offering_id = $1", [OFERTA]);
  r = await own("select public.admin_pay_commercial_enable($1) v", [MOTIVO]);
  assert.equal(r.code, "PT409"); assert.match(r.message, /ofertas_com_pix/); assert.match(r.message, /politicas_coerentes/);
}));

test("preflight | revisao financeira critica aberta bloqueia a abertura comercial", () => tx(async () => {
  const ids = await prontoParaAtivar();
  const p = (await preparar("A", ids, KEY(1)));
  assert.equal(p.ok, false, "cobrancas ainda fechadas: nao cria");
  await db.query("update public.pay_runtime_settings set charges_enabled = true");
  const q = await preparar("A", ids);
  assert.equal(q.ok, true);
  await db.query("update public.pay_runtime_settings set charges_enabled = false");
  await db.query("insert into public.pay_reconciliation_log(payment_id, kind, detail) values ($1, 'divergencia_financeira', '{}'::jsonb)", [q.pay.id]);
  const r = await own("select public.admin_pay_commercial_enable($1) v", [MOTIVO]);
  assert.equal(r.code, "PT409"); assert.match(r.message, /sem_revisao_critica_aberta/);
}));

test("cron | so o job do reconciliador; candidatos esperados obrigatorios; job 1 intocado; historico registrado", () => tx(async () => {
  const ids = await semear();
  await db.query("update public.pay_runtime_settings set charges_enabled = true");
  const a = await preparar("A", ids); const b = await preparar("B", ids);
  await db.query("update public.pay_runtime_settings set charges_enabled = false");
  await vencer(a.pay.id); await vencer(b.pay.id);
  assert.equal((await status()).candidatos_reconciliador, 2);
  await ok(await own("select public.admin_pay_verify_dependency('reconciler_execution',$1) v", ["Execucao supervisionada sintetica do reconciliador"]));
  let r = await own("select public.admin_pay_set_reconcile_cron(true, $1, 0) v", ["Reconciliador ligado depois da chamada manual"]);
  assert.equal(r.code, "PT409"); assert.match(r.message, /revisao/);
  r = await own("select public.admin_pay_set_reconcile_cron(true, $1, null) v", ["Reconciliador ligado depois da chamada manual"]);
  assert.equal(r.code, "PT409", "sem numero esperado nao liga");
  assert.equal((await chaves()).j, false);
  await ligarCron();
  const c = await chaves();
  assert.equal(c.j, true); assert.equal(c.s, true, "job do varredor de salas segue como estava");
  assert.equal(await n("select count(*)::int n from cron.job"), 2);
  await ok(await own("select public.admin_pay_set_reconcile_cron(false, $1) v", ["Reconciliador pausado para conferencia"]));
  assert.equal((await chaves()).j, false); assert.equal((await chaves()).s, true);
  const h = (await hist()).filter((x) => x.setting === "reconcile_cron");
  assert.deepEqual(h.map((x) => [x.old_value, x.new_value, x.source, x.action]), [[false, true, "owner_rpc", "chave_avancada"], [true, false, "owner_rpc", "chave_avancada"]]);
  assert.equal(h[0].actor, U.OWNER);
  await db.query("delete from cron.job where jobname = 'potala-pay-reconcile-v1'");
  r = await own("select public.admin_pay_set_reconcile_cron(false, $1) v", ["Reconciliador pausado para conferencia"]);
  assert.equal(r.code, "P0002", "sem job agendado nao inventa um");
}));

test("cron | nao liga sem evidencia supervisionada e segredo verificavel, mesmo com candidatos revisados", () => tx(async () => {
  await semear();
  const revisao = (await status()).revisao_reconciliador;
  const args = ["Ativacao supervisionada em teste", revisao.total, revisao.revisao];
  let r = await own("select public.admin_pay_set_reconcile_cron(true,$1,$2,$3) v", args);
  assert.equal(r.code, "PT409"); assert.match(r.message, /Homologacao supervisionada/);
  assert.equal((await chaves()).j, false);
  await ok(await own("select public.admin_pay_verify_dependency('reconciler_execution',$1) v", ["Execucao supervisionada sintetica do reconciliador"]));
  await db.query("delete from vault.secrets where name = 'potala_pay_reconcile_token'");
  r = await own("select public.admin_pay_set_reconcile_cron(true,$1,$2,$3) v", args);
  assert.equal(r.code, "PT409"); assert.match(r.message, /Segredo/);
  assert.equal((await chaves()).j, false);
  await db.query("insert into vault.secrets(name) values ('potala_pay_reconcile_token')");
  await ok(await own("select public.admin_pay_set_reconcile_cron(true,$1,$2,$3) v", args));
  assert.equal((await chaves()).j, true);
}));

test("cron | mesma contagem com outro pagamento recusa revisao antiga", () => tx(async () => {
  const ids = await semear();
  await ok(await own("select public.admin_pay_verify_dependency('reconciler_execution',$1) v", ["Execucao supervisionada sintetica do reconciliador"]));
  await db.query("update public.pay_runtime_settings set charges_enabled = true");
  const a = await preparar("A", ids); const b = await preparar("B", ids);
  await db.query("update public.pay_runtime_settings set charges_enabled = false");
  await vencer(a.pay.id);
  const antiga = (await status()).revisao_reconciliador;
  assert.equal(antiga.total, 1);
  await db.exec("set session_replication_role=replica");
  await db.query("update public.appointment_payments set hold_expires_at = now() + interval '1 day' where id = $1", [a.pay.id]);
  await db.exec("set session_replication_role=origin");
  await vencer(b.pay.id);
  const atual = (await status()).revisao_reconciliador;
  assert.equal(atual.total, 1);
  assert.notEqual(atual.revisao, antiga.revisao);
  const r = await own("select public.admin_pay_set_reconcile_cron(true,$1,1,$2) v", ["Ativacao supervisionada em teste", antiga.revisao]);
  assert.equal(r.code, "PT409");
  assert.equal((await chaves()).j, false);
}));

test("ativacao integrada | ordem segura, estado comercial, historico completo e idempotencia", () => tx(async () => {
  await prontoParaAtivar();
  const s0 = await status();
  assert.equal(s0.preflight.ready, true, JSON.stringify(s0.preflight.bloqueios));
  assert.equal(s0.ofertas_com_pix.length, 1); assert.equal(s0.ofertas_com_pix[0].amount_cents, 15000);
  const s = await ok(await own("select public.admin_pay_commercial_enable($1) v", [MOTIVO]));
  assert.equal(s.estado, "comercial");
  assert.deepEqual([s.chaves.cobrancas_ligadas, s.chaves.modo_piloto, s.chaves.confirmacao_automatica], [true, false, true]);
  const h = (await hist()).filter((x) => ["auto_confirm", "charges_enabled"].includes(x.setting));
  assert.deepEqual(h.map((x) => [x.setting, x.old_value, x.new_value, x.source, x.action, x.reason, x.actor]), [
    ["auto_confirm", false, true, "owner_rpc", "ativar_comercial", MOTIVO, U.OWNER],
    ["charges_enabled", false, true, "owner_rpc", "ativar_comercial", MOTIVO, U.OWNER]], "confirmacao automatica ANTES das cobrancas");
  const antes = (await hist()).length;
  await ok(await own("select public.admin_pay_commercial_enable($1) v", [MOTIVO]));
  assert.equal((await hist()).length, antes, "repetir nao muda nem duplica");
}));

test("ativacao saindo do modo piloto | uma so troca atomica; cobranca nunca fica aberta para todos sem passar pelo preflight", () => tx(async () => {
  await prontoParaAtivar();
  await db.query("update public.pay_runtime_settings set pilot_only = true");
  await db.query("update public.pay_runtime_settings set charges_enabled = true");
  const s = await ok(await own("select public.admin_pay_commercial_enable($1) v", [MOTIVO]));
  assert.equal(s.estado, "comercial");
  assert.deepEqual((await hist()).filter((x) => x.action === "ativar_comercial").map((x) => x.setting).sort(), ["auto_confirm", "pilot_only"],
    "so o que mudou e registrado: auto_confirm e pilot_only (charges ja estava ligada)");
  assert.equal((await chaves()).c, true);
}));

test("jornada comercial no banco | dois clientes pagam sem autorizacao individual do Owner e a reserva e confirmada sozinha", () => tx(async () => {
  const ids = await prontoParaAtivar();
  assert.equal(await n("select count(*)::int n from public.pay_pilot_authorizations"), 0, "nenhuma autorizacao individual");
  await ok(await own("select public.admin_pay_commercial_enable($1) v", [MOTIVO]));
  const a = await preparar("A", ids); const b = await preparar("B", ids);
  assert.equal(a.ok, true, a.message); assert.equal(b.ok, true, b.message);
  assert.notEqual(a.pay.id, b.pay.id);
  for (const [k, p] of [["A", a.pay], ["B", b.pay]]) {
    await evento(p, "PAYMENT_CREATED");
    assert.equal(await evento(p, "PAYMENT_RECEIVED"), "aplicado");
    await ok(await svc("select public.pay_auto_confirm_reservation($1) v", [p.id]));
    const req = await um("select reservation_schedule_id from public.appointment_requests where id = $1", [ids[k].req]);
    assert.ok(req.reservation_schedule_id, `${k}: reserva confirmada automaticamente`);
  }
}));

test("bloqueio de emergencia | fecha SO novas cobrancas: recebimento, confirmacao, cron e cobranca existente seguem", () => tx(async () => {
  const ids = await prontoParaAtivar();
  await ok(await own("select public.admin_pay_commercial_enable($1) v", [MOTIVO]));
  const a = await preparar("A", ids);
  assert.equal(a.ok, true);
  await evento(a.pay, "PAYMENT_CREATED");
  const antes = await um("select status, hold_expires_at from public.appointment_payments where id = $1", [a.pay.id]);
  const s = await ok(await own("select public.admin_pay_commercial_pause('Suspeita de cobranca indevida') v"));
  assert.equal(s.estado, "fechado");
  assert.deepEqual(await chaves().then((c) => [c.c, c.p, c.a, c.j, c.s]), [false, false, true, true, true], "so charges_enabled mudou");
  const depois = await um("select status, hold_expires_at from public.appointment_payments where id = $1", [a.pay.id]);
  assert.deepEqual(depois, antes, "nada cancelado nem liberado");
  assert.equal(await n("select count(*)::int n from public.appointment_payments where status = 'cancelado'"), 0);
  const nova = await svc("select public.pay_prepare_appointment_payment($1,$2,$3,30) as v", [U.B, ids.B.req, KEY(2)]);
  assert.equal(nova.ok, false); assert.equal(nova.code, "PT503", "nova cobranca bloqueada");
  const mesma = await svc("select public.pay_prepare_appointment_payment($1,$2,$3,30) as v", [U.A, ids.A.req, KEY(1)]);
  assert.equal(mesma.ok, true, "reenvio com a mesma chave recupera a cobranca existente"); assert.equal(mesma.rows[0].v.id, a.pay.id);
  assert.equal(await evento(a.pay, "PAYMENT_RECEIVED"), "aplicado", "webhook segue registrando o recebimento");
  await ok(await svc("select public.pay_auto_confirm_reservation($1) v", [a.pay.id]));
  assert.ok((await um("select reservation_schedule_id from public.appointment_requests where id = $1", [ids.A.req])).reservation_schedule_id, "confirmacao automatica segue");
  const h = (await hist()).filter((x) => x.action === "bloqueio_emergencia");
  assert.deepEqual(h.map((x) => [x.setting, x.old_value, x.new_value, x.reason]), [["charges_enabled", true, false, "Suspeita de cobranca indevida"]]);
  const n0 = (await hist()).length;
  await ok(await own("select public.admin_pay_commercial_pause(null) v"));
  assert.equal((await hist()).length, n0, "idempotente");
}));

test("bloqueio de emergencia | sem motivo usa texto padrao e e o caminho mais rapido do Owner", () => tx(async () => {
  await prontoParaAtivar();
  await ok(await own("select public.admin_pay_commercial_enable($1) v", [MOTIVO]));
  await ok(await own("select public.admin_pay_commercial_pause('   ') v"));
  const h = (await hist()).filter((x) => x.action === "bloqueio_emergencia");
  assert.equal(h.length, 1); assert.match(h[0].reason, /Bloqueio de emergencia/);
}));

test("quarentena e reconciliacao | Pix em quarentena fica fora dos candidatos; vencido nao quarentenado conta; nada e cancelado", () => tx(async () => {
  const ids = await semear();
  await db.query("update public.pay_runtime_settings set charges_enabled = true");
  const original = await preparar("A", ids); const outro = await preparar("B", ids);
  await db.query("update public.pay_runtime_settings set charges_enabled = false");
  await vencer(original.pay.id); await vencer(outro.pay.id);
  await ok(await own("select public.admin_pay_quarantine_open($1, 'Pix original preservado em quarentena') v", [original.pay.id]));
  const s = await status();
  assert.equal(s.quarentenas_ativas, 1);
  assert.equal(s.candidatos_reconciliador, 1, "so o nao protegido; vencimento por si so nao prova ausencia de pagamento");
  const q = s.preflight.itens.find((i) => i.chave === "quarentenas_ativas");
  assert.equal(q.bloqueante, false);
  assert.equal(await n("select count(*)::int n from public.appointment_payments where status = 'cancelado'"), 0, "nenhuma consulta ou ativacao cancela");
  const r = await own("select public.admin_pay_set_reconcile_cron(true, $1, 2) v", ["Reconciliador ligado depois da chamada manual"]);
  assert.equal(r.code, "PT409", "contagem errada recusada");
}));

test("controles avancados | nao desligam confirmacao nem reconciliador com cobrancas comerciais abertas", () => tx(async () => {
  await prontoParaAtivar();
  await ok(await own("select public.admin_pay_commercial_enable($1) v", [MOTIVO]));
  let s = await own("select public.admin_pay_set_auto_confirm(false, $1) v", ["Conferencia manual temporaria"]);
  assert.equal(s.code, "PT409");
  s = await own("select public.admin_pay_set_reconcile_cron(false, $1) v", ["Pausar reconciliador temporariamente"]);
  assert.equal(s.code, "PT409");
  assert.deepEqual(await chaves().then((c) => [c.c, c.a, c.j]), [true, true, true]);
  await ok(await own("select public.admin_pay_commercial_pause(null) v"));
  await ok(await own("select public.admin_pay_set_auto_confirm(false, $1) v", ["Conferencia manual temporaria"]));
  await ok(await own("select public.admin_pay_set_reconcile_cron(false, $1) v", ["Pausar reconciliador temporariamente"]));
  const r = await own("select public.admin_pay_set_auto_confirm(true, '') v");
  assert.equal(r.code, "22023", "motivo obrigatorio nos controles avancados");
}));

test("controle avancado de cobrancas | abrir fora do piloto passa pelo mesmo preflight; no piloto e fechar seguem possiveis", () => tx(async () => {
  await semear({ servico: false });
  await ok(await own("select public.admin_pay_set_auto_confirm(true,$1) v", [MOTIVO]));
  let r = await own("select public.admin_pay_set_charges_enabled(true, $1) v", [MOTIVO]);
  assert.equal(r.code, "PT409"); assert.match(r.message, /ofertas_com_pix/);
  assert.equal((await chaves()).c, false);
  await db.query("update public.pay_runtime_settings set pilot_only = true");
  await ok(await own("select public.admin_pay_set_charges_enabled(true, $1) v", ["Janela do piloto exclusivo"]));
  assert.equal((await chaves()).c, true, "no modo piloto o fluxo existente segue valendo");
  await ok(await own("select public.admin_pay_set_charges_enabled(false) v"));
  assert.equal((await chaves()).c, false);
  r = await own("select public.admin_pay_set_charges_enabled(true) v");
  assert.equal(r.code, "22023", "abrir exige motivo");
}));

test("controle avancado | preflight aprovado e cron ativo nao abrem cobrancas comerciais sem auto-confirmacao", () => tx(async () => {
  await prontoParaAtivar();
  assert.equal((await status()).preflight.ready, true);
  assert.deepEqual(await chaves().then((c) => [c.c, c.p, c.a, c.j]), [false, false, false, true]);
  const antes = await n("select count(*)::int n from public.pay_config_history");
  const r = await own("select public.admin_pay_set_charges_enabled(true,$1) v", [MOTIVO]);
  assert.equal(r.code, "PT409"); assert.match(r.message, /confirmacao automatica/);
  assert.deepEqual(await chaves().then((c) => [c.c, c.p, c.a, c.j]), [false, false, false, true]);
  assert.equal(await n("select count(*)::int n from public.pay_config_history"), antes, "recusa nao altera configuracao nem historico");
  await ok(await own("select public.admin_pay_set_auto_confirm(true,$1) v", [MOTIVO]));
  await ok(await own("select public.admin_pay_set_charges_enabled(true,$1) v", [MOTIVO]));
  assert.equal((await chaves()).c, true);
}));

test("auditoria | mudanca por SQL direto tambem e registrada (origem sql, sem autor); historico e somente de acrescimo", () => tx(async () => {
  await db.query("update public.pay_runtime_settings set charges_enabled = true");
  await db.query("update public.pay_auto_confirm_settings set enabled = true");
  await db.query("update public.pay_runtime_settings set charges_enabled = true");
  const h = await hist();
  assert.deepEqual(h.map((x) => [x.setting, x.old_value, x.new_value, x.source, x.action, x.actor]), [
    ["charges_enabled", false, true, "sql", null, null], ["auto_confirm", false, true, "sql", null, null]], "mudanca sem alteracao nao gera linha");
  for (const sql of ["update public.pay_config_history set reason = 'x'", "delete from public.pay_config_history", "truncate public.pay_config_history"]) {
    await db.exec("savepoint s");
    let erro = null;
    try { await db.exec(sql); } catch (e) { erro = e; }
    await db.exec("rollback to savepoint s");
    assert.ok(erro, sql); assert.equal(erro.code, "42501", sql);
  }
  const hs = await ok(await own("select public.admin_pay_config_history(1) v"));
  assert.equal(hs.length, 1, "limite respeitado");
}));

test("rollback | historico e operacao aberta recusam exclusao destrutiva", () => tx(async () => {
  await prontoParaAtivar();
  await ok(await own("select public.admin_pay_commercial_enable($1) v", [MOTIVO]));
  const limpar = (u) => readFileSync(u, "utf8").replace(/^\s*(begin|commit);\s*$/gim, "");
  await db.exec("savepoint tentativa_rollback");
  await assert.rejects(db.exec(limpar(ROLLBACK)), /Rollback financeiro recusado/);
  await db.exec("rollback to savepoint tentativa_rollback");
  assert.ok(await n("select count(*)::int n from public.pay_config_history") > 0);
  assert.ok((await um("select to_regprocedure('public.admin_pay_commercial_status()') r")).r);
}));

test("rollback | sem operacao e sem historico permite reversao e reaplicacao", () => tx(async () => {
  const limpar = (u) => readFileSync(u, "utf8").replace(/^\s*(begin|commit);\s*$/gim, "");
  await db.exec(limpar(ROLLBACK));
  assert.equal((await um("select to_regclass('public.pay_config_history') r")).r, null);
  await db.exec(limpar(MIGRATION));
  assert.equal((await status()).estado, "fechado");
}));

test("codigo | todas as RPCs que mudam chave usam o lock do modo piloto, o Owner e search_path vazio; o job 1 nunca e citado e nada de service_role no navegador", () => {
  const sql = readFileSync(MIGRATION, "utf8");
  for (const f of ["admin_pay_commercial_enable", "admin_pay_commercial_pause", "admin_pay_set_charges_enabled", "admin_pay_set_auto_confirm", "admin_pay_set_reconcile_cron"]) {
    const i = sql.indexOf(`create function public.${f}(`);
    assert.ok(i > 0, f);
    const corpo = sql.slice(i, sql.indexOf("\n$$;", i));
    assert.match(corpo, /course_payment_is_owner\(\)/, `${f}: Owner`);
    assert.match(corpo, /pg_advisory_xact_lock\(8713001\)/, `${f}: lock`);
    assert.match(corpo, /security definer set search_path = ''/, `${f}: search_path vazio`);
  }
  const codigo = sql.slice(sql.indexOf("\nbegin;"));
  assert.equal((codigo.match(/potala-pay-reconcile-v1/g) ?? []).length, 2, "o unico job nomeado e o do reconciliador (leitura e escrita)");
  assert.doesNotMatch(codigo, /sweeper|livekit/i, "job 1 nunca citado no codigo");
  assert.doesNotMatch(codigo, /cron\.(schedule|unschedule)/, "nao cria nem remove job");
  const ui = readdirSync(new URL("../../outputs/js/admin/", import.meta.url)).filter((f) => f.endsWith(".js"));
  for (const f of ui) assert.doesNotMatch(readFileSync(new URL(`../../outputs/js/admin/${f}`, import.meta.url), "utf8"), /service_role/, f);
});
