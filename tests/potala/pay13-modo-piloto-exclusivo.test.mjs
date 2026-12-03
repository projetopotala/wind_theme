import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/*
 * PAY-13 | Modo piloto exclusivo: a politica de pre-pagamento continua LIGADA (confirmacao e sala seguem exigindo
 * pagamento) e, mesmo assim, so o par pedido/cliente autorizado consegue criar cobranca.
 * Aplica TODAS as migrations reais em PGlite; cada teste roda em transacao desfeita. Sem rede, sem Asaas.
 */
const DIR = new URL("../../supabase/migrations/", import.meta.url);
const ROLLBACK = new URL("../../supabase/rollbacks/202612050001_rollback_pay13_modo_piloto_exclusivo.sql", import.meta.url);
const U = { OWNER: "00000000-0000-0000-0000-0000000000f1", A: "00000000-0000-0000-0000-0000000000a1", B: "00000000-0000-0000-0000-0000000000b1" };
const OFERTA = "pay13-oferta", OFERTA2 = "pay13-oferta-b", PROF = "pay13-prof";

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
for (const [k, e] of [["OWNER", "owner"], ["A", "a"], ["B", "b"]]) await db.query("insert into auth.users(id, email) values ($1,$2)", [U[k], `${e}@pay13.test`]);
await db.query("insert into public.users(id,role,name,email,active) values ($1,'owner','Owner','owner@pay13.test',true)", [U.OWNER]);
after(async () => { await db.close(); });

async function tx(fn) { await db.exec("begin"); try { return await fn(); } finally { await db.exec("rollback"); } }
const um = async (sql, p = []) => (await db.query(sql, p)).rows[0];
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

// Cenario real: duas ofertas com preco e politica LIGADA, um profissional, horarios futuros, clientes A e B.
async function cenario({ exclusivo = true } = {}) {
  await db.query(`insert into public.op_records(collection,id,document) values
    ('profiles',$1,jsonb_build_object('display_name','Profissional','active',true,'published',true,'roles',jsonb_build_array('professional'))),
    ('activity_definitions','pay13-def',jsonb_build_object('id','pay13-def','kind','appointment','title','Atendimento')),
    ('activity_offerings',$2::text,jsonb_build_object('definition_id','pay13-def','active',true,'published',true,'professional_id',$1)),
    ('activity_offerings',$3::text,jsonb_build_object('definition_id','pay13-def','active',true,'published',true,'professional_id',$1))`, [PROF, OFERTA, OFERTA2]);
  await db.query("insert into public.appointment_service_prices(offering_id,amount_cents,active) values ($1,10000,true),($2,15000,true)", [OFERTA, OFERTA2]);
  await db.query("select set_config('test.uid', $1, true)", [U.OWNER]);
  for (const o of [OFERTA, OFERTA2]) await db.query("select public.admin_set_pay_offering_policy($1, true, true)", [o]);
  await db.query("select set_config('test.uid', '', true)");
  const ids = {};
  let i = 0;
  for (const [nome, cliente, oferta] of [["pilotoA", U.A, OFERTA], ["outroA", U.A, OFERTA], ["clienteB", U.B, OFERTA], ["outraOferta", U.A, OFERTA2]]) {
    i += 1;
    const r = await um(`insert into public.appointment_requests(idempotency_key, service, modality, requester_name, contact_type, contact, preferred_date, preferred_period, requester_user_id, offering_id)
      values (gen_random_uuid(), 'Atendimento', 'online', 'Cliente', 'email', 'c@pay13.test', current_date + 3, 'tarde', $1, $2) returning id`, [cliente, oferta]);
    const s = await um(`insert into public.appointment_slots(offering_id, professional_profile_id, starts_at, ends_at, status, held_by_request_id, created_by)
      values ($1, $2, now() + make_interval(days => 3, hours => $3), now() + make_interval(days => 3, hours => $3) + interval '1 hour', 'held', $4, $5) returning id`, [oferta, PROF, i, r.id, U.OWNER]);
    await db.query("update public.appointment_requests set appointment_slot_id = $1 where id = $2", [s.id, r.id]);
    ids[nome] = { req: r.id, slot: s.id, cliente };
  }
  await db.exec("update public.pay_runtime_settings set charges_enabled = true where singleton");
  if (exclusivo) await modoPiloto(true);
  return ids;
}
const autorizar = async (req, cliente, horas = 2, enabled = true) => {
  await db.query("select set_config('test.uid', $1, true)", [U.OWNER]);
  const r = await db.query("select public.admin_set_pay_pilot_authorization($1,$2, now() + make_interval(hours => $3), $4) v", [req, cliente, horas, enabled]);
  await db.query("select set_config('test.uid', '', true)");
  return r;
};
const modoPiloto = async (v) => {
  await db.query("select set_config('test.uid', $1, true)", [U.OWNER]);
  await db.query("select public.admin_pay_set_pilot_only($1)", [v]);
  await db.query("select set_config('test.uid', '', true)");
};
const podeCobrar = async (cliente, req) => (await um("select public.pay_charge_allowed($1,$2) v", [cliente, req])).v;
const cobrar = async (cliente, req, chave = null) =>
  await como("service_role", "select (public.pay_prepare_appointment_payment($1,$2,$3,30))->>'id' as id", [cliente, req, chave ?? crypto.randomUUID()]);
// Confirmacao administrativa: roda com o dono da tabela, como a RPC real, para exercitar o GATILHO e nao a RLS.
async function confirmar(req) {
  await db.exec("savepoint conf");
  try {
    await db.query("update public.appointment_requests set reservation_schedule_id = 'sched-piloto' where id = $1", [req]);
    await db.exec("release savepoint conf");
    return { ok: true };
  } catch (e) {
    await db.exec("rollback to savepoint conf");
    return { ok: false, code: e.code, message: String(e.message) };
  }
}

test("A e B | autorizado cobra; outro cliente da MESMA oferta nao, com a politica ligada", () => tx(async () => {
  const ids = await cenario();
  assert.equal((await um("select public.pay_pilot_only() v")).v, true, "o roteiro do piloto liga a chave antes das cobrancas");
  await autorizar(ids.pilotoA.req, U.A);
  assert.equal(await podeCobrar(U.A, ids.pilotoA.req), true, "A: autorizado pode");
  assert.equal(await podeCobrar(U.B, ids.clienteB.req), false, "B: mesma oferta, sem autorizacao, nao pode");
  const b = await cobrar(U.B, ids.clienteB.req);
  assert.equal(b.ok, false); assert.equal(b.code, "PT503");
  const a = await cobrar(U.A, ids.pilotoA.req);
  assert.equal(a.ok, true, a.message); assert.ok(a.rows[0].id);
  assert.equal((await um("select count(*)::int n from public.appointment_payments")).n, 1, "uma unica cobranca no banco");
}));

test("C e D | outra oferta e outro pedido do MESMO cliente continuam bloqueados", () => tx(async () => {
  const ids = await cenario();
  await autorizar(ids.pilotoA.req, U.A);
  assert.equal(await podeCobrar(U.A, ids.outroA.req), false, "outro pedido do mesmo cliente");
  assert.equal(await podeCobrar(U.A, ids.outraOferta.req), false, "outra oferta do mesmo cliente");
  for (const k of ["outroA", "outraOferta"]) {
    const r = await cobrar(U.A, ids[k].req);
    assert.equal(r.ok, false, k); assert.equal(r.code, "PT503", k);
  }
  assert.equal((await um("select count(*)::int n from public.appointment_payments")).n, 0);
}));

test("E | autorizacao expirada ou revogada nao cobra, e o caminho normal segue fechado pela chave do Owner", () => tx(async () => {
  const ids = await cenario();
  await autorizar(ids.pilotoA.req, U.A);
  await db.query("update public.pay_pilot_authorizations set expires_at = now() - interval '1 minute' where request_id = $1", [ids.pilotoA.req]);
  assert.equal((await um("select public.pay_pilot_running() v")).v, false, "expirada: o indicador do painel cai");
  assert.equal(await podeCobrar(U.A, ids.pilotoA.req), false,
    "mesmo assim nao cobra: sem a chave do Owner o proprio cliente do piloto voltaria pelo caminho normal");
  await db.query("update public.pay_pilot_authorizations set expires_at = now() + interval '2 hours', enabled = false where request_id = $1", [ids.pilotoA.req]);
  assert.equal(await podeCobrar(U.A, ids.pilotoA.req), false, "revogada");
  const r = await cobrar(U.A, ids.pilotoA.req);
  assert.equal(r.ok, false); assert.equal(r.code, "PT503");
}));

test("F | charges_enabled=false bloqueia mesmo com autorizacao vigente", () => tx(async () => {
  const ids = await cenario();
  await autorizar(ids.pilotoA.req, U.A);
  await db.exec("update public.pay_runtime_settings set charges_enabled = false where singleton");
  assert.equal(await podeCobrar(U.A, ids.pilotoA.req), false);
  const r = await cobrar(U.A, ids.pilotoA.req);
  assert.equal(r.ok, false); assert.equal(r.code, "PT503");
}));

test("G e H | sem pagamento nao confirma; recebido e elegivel confirma (politica segue exigindo)", () => tx(async () => {
  const ids = await cenario();
  await autorizar(ids.pilotoA.req, U.A);
  assert.equal(await um("select public.pay_prepayment_gate($1,$2,$3,null) v", [ids.pilotoA.req, U.A, OFERTA]).then((r) => r.v), "no_payment",
    "a politica continua exigindo pre-pagamento: o modo piloto nao afrouxa o gate");
  // A confirmacao real roda com o dono da tabela (RPC SECURITY DEFINER), nao sob um papel sujeito a RLS: aqui o
  // que interessa e o GATILHO, e sob 'service_role' deste preambulo a RLS filtraria a linha e nada seria atualizado.
  const semPag = await confirmar(ids.pilotoA.req);
  assert.equal(semPag.ok, false, "sem pagamento a confirmacao e recusada");
  assert.equal(semPag.code, "PT402");
  const pay = (await cobrar(U.A, ids.pilotoA.req)).rows[0].id;
  await db.query("select public.pay_register_provider_charge($1::uuid,'pay13_ext','00020126-PIX', now() + interval '30 minutes')", [pay]);
  const ref = (await um("select external_reference r from public.appointment_payments where id = $1", [pay])).r;
  for (const [e, s] of [["PAYMENT_CONFIRMED", "CONFIRMED"], ["PAYMENT_RECEIVED", "RECEIVED"]]) {
    await db.query("select public.pay_apply_webhook_event($1,$2,now()::text,'pay13_ext',$3,10000,10000,$4,'PIX')", [`evt_${e}`, e, ref, s]);
  }
  assert.equal((await um("select status||'/'||reservation_outcome v from public.appointment_payments where id = $1", [pay])).v, "recebido/elegivel");
  assert.equal(await um("select public.pay_prepayment_gate($1,$2,$3,null) v", [ids.pilotoA.req, U.A, OFERTA]).then((r) => r.v), "paid");
  const comPag = await confirmar(ids.pilotoA.req);
  assert.equal(comPag.ok, true, comPag.message);
  assert.equal((await um("select reservation_schedule_id v from public.appointment_requests where id = $1", [ids.pilotoA.req])).v, "sched-piloto");
  assert.equal((await um("select public.pay_room_payment_blocked($1) v", [ids.pilotoA.req])).v, false, "sala liberada");
}));

test("I | estorno e contestacao voltam a bloquear a sala", () => tx(async () => {
  const ids = await cenario();
  await autorizar(ids.pilotoA.req, U.A);
  const pay = (await cobrar(U.A, ids.pilotoA.req)).rows[0].id;
  await db.query("select public.pay_register_provider_charge($1::uuid,'pay13_ext','00020126-PIX', now() + interval '30 minutes')", [pay]);
  const ref = (await um("select external_reference r from public.appointment_payments where id = $1", [pay])).r;
  for (const [e, s] of [["PAYMENT_CONFIRMED", "CONFIRMED"], ["PAYMENT_RECEIVED", "RECEIVED"]]) {
    await db.query("select public.pay_apply_webhook_event($1,$2,now()::text,'pay13_ext',$3,10000,10000,$4,'PIX')", [`evt_${e}`, e, ref, s]);
  }
  assert.equal((await um("select public.pay_room_payment_blocked($1) v", [ids.pilotoA.req])).v, false);
  await db.query("select public.pay_apply_webhook_event('evt_ref','PAYMENT_REFUNDED',now()::text,'pay13_ext',$1,10000,10000,'REFUNDED','PIX')", [ref]);
  assert.equal((await um("select status v from public.appointment_payments where id = $1", [pay])).v, "estornado");
  assert.equal((await um("select public.pay_room_payment_blocked($1) v", [ids.pilotoA.req])).v, true, "estorno fecha a sala de novo");
  assert.equal((await um("select public.pay_payment_allows_confirmation($1) v", [ids.pilotoA.req])).v, false);
}));

test("J | reenvio idempotente devolve a MESMA cobranca, com a mesma chave ou com outra", () => tx(async () => {
  const ids = await cenario();
  await autorizar(ids.pilotoA.req, U.A);
  const chave = crypto.randomUUID();
  const p1 = (await cobrar(U.A, ids.pilotoA.req, chave)).rows[0].id;
  const p2 = (await cobrar(U.A, ids.pilotoA.req, chave)).rows[0].id;
  const p3 = (await cobrar(U.A, ids.pilotoA.req)).rows[0].id;
  assert.equal(p2, p1, "mesma chave");
  assert.equal(p3, p1, "outra chave, cobranca aberta: recupera em vez de criar");
  assert.equal((await um("select count(*)::int n from public.appointment_payments")).n, 1);
}));

test("K | depois de cancelada, vencida ou estornada, a MESMA autorizacao nao abre a segunda cobranca", () => tx(async () => {
  const ids = await cenario();
  await autorizar(ids.pilotoA.req, U.A);
  const pay = (await cobrar(U.A, ids.pilotoA.req)).rows[0].id;
  assert.equal(await podeCobrar(U.A, ids.pilotoA.req), false, "a autorizacao ja foi consumida pela cobranca criada");
  // Cancelada: o indice unico libera, mas o piloto nao.
  await db.exec("set session_replication_role=replica");
  await db.query("update public.appointment_payments set status = 'cancelado' where id = $1", [pay]);
  await db.exec("set session_replication_role=origin");
  assert.equal(await podeCobrar(U.A, ids.pilotoA.req), false, "cancelada nao reabre");
  const r = await cobrar(U.A, ids.pilotoA.req);
  assert.equal(r.ok, false); assert.equal(r.code, "PT503");
  assert.equal((await um("select count(*)::int n from public.appointment_payments")).n, 1, "continua uma so");
  // Nova autorizacao EXPRESSA do Owner reabre exatamente uma. Na operacao real a reautorizacao vem DEPOIS da
  // cobranca; aqui o PGlite congela now() dentro da transacao, entao a cobranca e envelhecida para refletir isso.
  await db.query("update public.appointment_payments set created_at = created_at - interval '10 minutes' where id = $1", [pay]);
  await autorizar(ids.pilotoA.req, U.A, 3);
  assert.equal(await podeCobrar(U.A, ids.pilotoA.req), true, "reautorizar libera a proxima");
  const r2 = await cobrar(U.A, ids.pilotoA.req);
  assert.equal(r2.ok, true, r2.message);
  assert.equal((await um("select count(*)::int n from public.appointment_payments")).n, 2);
  assert.equal(await podeCobrar(U.A, ids.pilotoA.req), false, "e consome de novo");
}));

test("L | encerrar o piloto nao impede webhook, estorno nem liberacao de reserva da cobranca existente", () => tx(async () => {
  const ids = await cenario();
  await autorizar(ids.pilotoA.req, U.A);
  const pay = (await cobrar(U.A, ids.pilotoA.req)).rows[0].id;
  await db.query("select public.pay_register_provider_charge($1::uuid,'pay13_ext','00020126-PIX', now() + interval '30 minutes')", [pay]);
  const ref = (await um("select external_reference r from public.appointment_payments where id = $1", [pay])).r;
  // Encerramento do piloto: autorizacao revogada e trava global desligada.
  await autorizar(ids.pilotoA.req, U.A, 2, false);
  await db.exec("update public.pay_runtime_settings set charges_enabled = false where singleton");
  const r = await db.query("select (public.pay_apply_webhook_event('evt_pos','PAYMENT_RECEIVED',now()::text,'pay13_ext',$1,10000,10000,'RECEIVED','PIX'))->>'resultado' v", [ref]);
  assert.equal(r.rows[0].v, "aplicado", "o webhook continua aplicando depois do encerramento");
  assert.equal((await um("select status v from public.appointment_payments where id = $1", [pay])).v, "recebido");
  await db.query("select public.pay_apply_webhook_event('evt_del','PAYMENT_DELETED',now()::text,'pay13_ext',$1,10000,10000,'DELETED','PIX')", [ref]);
  const lib = await um("select public.pay_release_expired_hold($1) v", [pay]);
  assert.ok(typeof lib.v === "string", "a liberacao de reserva segue executavel");
}));

test("modo normal | com a chave desligada o caminho por oferta vale como hoje, mesmo havendo piloto autorizado", () => tx(async () => {
  const ids = await cenario({ exclusivo: false });
  assert.equal(await podeCobrar(U.B, ids.clienteB.req), true, "sem a chave: a politica da oferta autoriza, como hoje");
  await autorizar(ids.pilotoA.req, U.A);
  assert.equal((await um("select public.pay_pilot_running() v")).v, true, "o painel mostra que ha piloto vigente");
  assert.equal(await podeCobrar(U.B, ids.clienteB.req), true,
    "existir autorizacao NAO fecha o caminho normal por efeito colateral: a autoridade e a chave do Owner");
  assert.equal(await podeCobrar(U.A, ids.pilotoA.req), true, "o par autorizado tambem passa");
  await modoPiloto(true);
  assert.equal(await podeCobrar(U.B, ids.clienteB.req), false, "ligada a chave, so o par autorizado segue");
  assert.equal(await podeCobrar(U.A, ids.pilotoA.req), true);
  await modoPiloto(false);
  assert.equal(await podeCobrar(U.B, ids.clienteB.req), true, "desligada a chave, o caminho normal volta");
}));

test("privilegios | cliente e anon nao executam as funcoes internas do piloto", () => tx(async () => {
  await cenario();
  for (const papel of ["anon", "authenticated"]) {
    for (const f of ["select public.pay_pilot_running()", "select public.pay_pilot_charge_available(null,null)", "select public.pay_charge_allowed(null,null)"]) {
      const r = await como(papel, f);
      assert.equal(r.ok, false, `${papel}: ${f}`); assert.equal(r.code, "42501", `${papel}: ${f}`);
    }
  }
}));

test("painel | a visao geral do Owner mostra as DUAS travas", () => tx(async () => {
  await cenario();
  const v = (await como("authenticated", "select public.admin_pay_overview() v", [], U.OWNER)).rows[0].v;
  assert.equal(v.charges_enabled, true);
  assert.equal(v.modo_piloto, true); assert.equal(v.piloto_vigente, false); assert.equal(v.piloto_autorizacoes, 0);
  for (const k of ["total", "por_situacao", "revisoes_abertas", "ultimo_evento_em"]) assert.ok(k in v, k);
}));

test("rollback | recusa com cobrancas ligadas, devolve os textos anteriores e reabre o caminho normal", () => tx(async () => {
  const ids = await cenario();
  const sql = readFileSync(ROLLBACK, "utf8").replace(/^\s*(begin|commit);\s*$/gim, "");
  await db.exec("savepoint rb");
  let recusa = null;
  try { await db.exec(sql); } catch (e) { recusa = String(e.message); }
  await db.exec("rollback to savepoint rb");
  assert.ok(recusa, "nao reverte com charges_enabled ligada");
  assert.match(recusa, /charges_enabled/);
  await db.exec("update public.pay_runtime_settings set charges_enabled = false where singleton");
  await db.exec(sql);
  for (const f of ["pay_pilot_running()", "pay_pilot_only()", "pay_pilot_charge_available(uuid,uuid)", "admin_pay_set_pilot_only(boolean)"]) {
    assert.equal((await um("select to_regprocedure($1) r", [`public.${f}`])).r, null, f);
  }
  const def = (await um("select pg_get_functiondef('public.pay_charge_allowed(uuid,uuid)'::regprocedure) d")).d;
  assert.doesNotMatch(def, /pay_pilot_running/, "voltou ao texto da PAG-UX-04");
  assert.match(def, /pay_request_binding/, "o vinculo da PAG-UX-04 continua exigido");
  await db.exec("update public.pay_runtime_settings set charges_enabled = true where singleton");
  assert.equal(await podeCobrar(U.B, ids.clienteB.req), true, "sem PAY-13, o caminho normal volta a abrir");
}));


