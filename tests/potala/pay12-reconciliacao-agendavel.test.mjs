import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/*
 * PAY-12 | Banco: lease da reconciliacao, backoff por cobranca, desistencia com revisao e leitura de saude.
 * Aplica TODAS as migrations reais em PGlite; cada teste roda em transacao desfeita. Sem rede, sem Asaas.
 * Limite conhecido: o PGlite tem uma conexao so, entao a exclusao mutua real do lease (FOR UPDATE entre sessoes)
 * nao e exercitada aqui; o que se testa e a REGRA (quem pode pegar, renovar e soltar).
 */
const DIR = new URL("../../supabase/migrations/", import.meta.url);
const ROLLBACK = new URL("../../supabase/rollbacks/202612040001_rollback_pay12_reconciliacao_agendavel.sql", import.meta.url);
const MIGRATION = new URL("../../supabase/migrations/202612040001_pay12_reconciliacao_agendavel.sql", import.meta.url);
const U = { A: "00000000-0000-0000-0000-0000000000a1", OWNER: "00000000-0000-0000-0000-0000000000f1" };
const OFERTA = "pay12-oferta";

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
for (const [k, e] of [["A", "a"], ["OWNER", "owner"]]) await db.query("insert into auth.users(id, email) values ($1,$2)", [U[k], `${e}@pay12.test`]);
await db.query("insert into public.users(id,role,name,email,active) values ($1,'owner','Owner','owner@pay12.test',true)", [U.OWNER]);
after(async () => { await db.close(); });

async function tx(fn) { await db.exec("begin"); try { return await fn(); } finally { await db.exec("rollback"); } }
async function como(papel, sql, params = []) {
  await db.exec("savepoint cmd");
  try {
    await db.exec(`set local role ${papel}`);
    const r = await db.query(sql, params);
    await db.exec("reset role; release savepoint cmd");
    return { ok: true, rows: r.rows };
  } catch (e) {
    await db.exec("rollback to savepoint cmd; reset role");
    return { ok: false, code: e.code, message: String(e.message) };
  }
}
const um = async (sql, p = []) => (await db.query(sql, p)).rows[0];

// Uma cobranca real, pelo mesmo caminho do servidor: oferta com preco, horario reservado, pedido e prepare.
async function cobrancaReal() {
  await db.exec("update public.pay_runtime_settings set charges_enabled = true where singleton");
  await db.query("insert into public.op_records(collection,id,document) values ('profiles','pay12-prof',jsonb_build_object('display_name','Profissional','active',true,'published',true,'roles',jsonb_build_array('professional'))),('activity_definitions','pay12-def',jsonb_build_object('id','pay12-def','kind','appointment','title','Atendimento')),('activity_offerings',$1::text,jsonb_build_object('definition_id','pay12-def','active',true,'published',true,'professional_id','pay12-prof'))", [OFERTA]);
  await db.query("insert into public.appointment_service_prices(offering_id, amount_cents, active) values ($1, 15000, true)", [OFERTA]);
  // PAY-11: alem da trava global, a oferta precisa do opt-in do Owner para a cobranca ser permitida.
  await db.query("select set_config('test.uid', $1, true)", [U.OWNER]);
  await db.query("select public.admin_set_pay_offering_policy($1, true, true)", [OFERTA]);
  await db.query("select set_config('test.uid', '', true)");
  const r = await um(`insert into public.appointment_requests(idempotency_key, service, modality, requester_name, contact_type, contact, preferred_date, preferred_period, requester_user_id, offering_id)
    values (gen_random_uuid(), 'Atendimento teste', 'online', 'Cliente A', 'email', 'a@pay12.test', current_date + 3, 'tarde', $1, $2) returning id`, [U.A, OFERTA]);
  const s = await um(`insert into public.appointment_slots(offering_id, professional_profile_id, starts_at, ends_at, status, held_by_request_id, created_by)
    values ($1, 'pay12-prof', now() + interval '3 days', now() + interval '3 days 1 hour', 'held', $2, $3) returning id`, [OFERTA, r.id, U.OWNER]);
  await db.query("update public.appointment_requests set appointment_slot_id = $1 where id = $2", [s.id, r.id]);
  const p = await um("select (public.pay_prepare_appointment_payment($1,$2,gen_random_uuid(),30))->>'id' as id", [U.A, r.id]);
  await db.query("select public.pay_register_provider_charge($1::uuid,'pay12_ext_1','00020126-PIX-PAY12', now() + interval '30 minutes')", [p.id]);
  // Envelhece a cobranca para ela entrar na lista do reconciliador.
  await db.query("update public.appointment_payments set created_at = now() - interval '2 hours', last_event_at = now() - interval '2 hours' where id = $1", [p.id]);
  return p.id;
}
const naLista = async (id) => (await um("select count(*)::int as n from public.pay_list_reconcilable(now(), 10) where payment_id = $1", [id])).n === 1;
const tentativa = async (id, ok, motivo = null) => (await um("select public.pay_reconcile_note_attempt($1,$2,$3) as v", [id, ok, motivo])).v;

test("lease | um por vez: outro executor nao assume o lease vigente, o mesmo renova e so o dono solta", () => tx(async () => {
  assert.equal((await um("select public.pay_reconcile_begin('run-1') as v")).v, true, "o primeiro pega");
  assert.equal((await um("select public.pay_reconcile_begin('run-2') as v")).v, false, "o segundo nao atropela");
  assert.equal((await um("select public.pay_reconcile_begin('run-1') as v")).v, true, "o mesmo renova (reexecucao inofensiva)");
  assert.equal((await um("select public.pay_reconcile_end('run-2') as v")).v, false, "execucao atrasada nao solta a rodada de outra");
  assert.equal((await um("select public.pay_reconcile_end('run-1') as v")).v, true);
  assert.equal((await um("select public.pay_reconcile_begin('run-2') as v")).v, true, "solto, o proximo assume");
}));

test("lease | expira sozinho: execucao morta nao trava as seguintes", () => tx(async () => {
  await db.query("select public.pay_reconcile_begin('run-morta')");
  await db.exec("update public.pay_reconcile_lease set expires_at = now() - interval '1 second' where singleton");
  assert.equal((await um("select public.pay_reconcile_begin('run-nova') as v")).v, true, "lease vencido e assumido");
  const l = await um("select holder from public.pay_reconcile_lease where singleton");
  assert.equal(l.holder, "run-nova");
}));

test("lease | parametros invalidos sao recusados (sem dono, prazo curto demais ou longo demais)", () => tx(async () => {
  for (const sql of ["select public.pay_reconcile_begin(null)", "select public.pay_reconcile_begin('')",
    "select public.pay_reconcile_begin('r', interval '10 seconds')", "select public.pay_reconcile_begin('r', interval '2 hours')"]) {
    const r = await como("service_role", sql);
    assert.equal(r.ok, false, sql); assert.equal(r.code, "22023", sql);
  }
}));

test("backoff | falhas sucessivas espacam 5, 15 e 60 minutos; sucesso limpa o historico", () => tx(async () => {
  const id = await cobrancaReal();
  const t1 = await tentativa(id, false, "timeout no provedor");
  assert.equal(t1.attempts, 1); assert.equal(t1.gave_up, false);
  const m1 = (await um("select round(extract(epoch from (next_attempt_at - now()))/60)::int as m from public.pay_reconcile_attempts where payment_id = $1", [id])).m;
  assert.equal(m1, 5, "primeira espera de 5 min");
  await tentativa(id, false);
  assert.equal((await um("select round(extract(epoch from (next_attempt_at - now()))/60)::int as m from public.pay_reconcile_attempts where payment_id = $1", [id])).m, 15);
  await tentativa(id, false);
  assert.equal((await um("select round(extract(epoch from (next_attempt_at - now()))/60)::int as m from public.pay_reconcile_attempts where payment_id = $1", [id])).m, 60);
  await tentativa(id, false);
  assert.equal((await um("select round(extract(epoch from (next_attempt_at - now()))/60)::int as m from public.pay_reconcile_attempts where payment_id = $1", [id])).m, 60, "teto de 60 min");
  const ok = await tentativa(id, true);
  assert.equal(ok.attempts, 0);
  assert.equal((await um("select count(*)::int as n from public.pay_reconcile_attempts where payment_id = $1", [id])).n, 0, "sucesso apaga o historico");
}));

test("backoff | a lista do reconciliador respeita a espera e volta quando o prazo chega", () => tx(async () => {
  const id = await cobrancaReal();
  assert.equal(await naLista(id), true, "sem tentativa registrada aparece como antes");
  await tentativa(id, false, "5xx");
  assert.equal(await naLista(id), false, "em espera, sai da lista");
  await db.query("update public.pay_reconcile_attempts set next_attempt_at = now() - interval '1 second' where payment_id = $1", [id]);
  assert.equal(await naLista(id), true, "passado o prazo, volta");
}));

test("teto | passadas 24 h desiste, abre UMA revisao falha_conciliacao e nao tenta mais", () => tx(async () => {
  const id = await cobrancaReal();
  await tentativa(id, false, "indisponivel");
  await db.query("update public.pay_reconcile_attempts set first_failed_at = now() - interval '25 hours' where payment_id = $1", [id]);
  const d = await tentativa(id, false, "ainda indisponivel");
  assert.equal(d.gave_up, true); assert.equal(d.next_attempt_at, null);
  const linha = await um("select gave_up_at is not null as desistiu, next_attempt_at from public.pay_reconcile_attempts where payment_id = $1", [id]);
  assert.equal(linha.desistiu, true); assert.equal(linha.next_attempt_at, null);
  assert.equal((await um("select count(*)::int as n from public.pay_reconciliation_log where payment_id = $1 and kind = 'falha_conciliacao' and resolved_at is null", [id])).n, 1);
  assert.equal(await naLista(id), false, "entregue a revisao manual, sai da lista para sempre");
  const d2 = await tentativa(id, false, "mais uma");
  assert.equal(d2.gave_up, true, "continua desistida");
  assert.equal((await um("select count(*)::int as n from public.pay_reconciliation_log where payment_id = $1 and kind = 'falha_conciliacao'", [id])).n, 1, "nao abre uma segunda revisao");
}));

test("tentativa | cobranca inexistente e parametros invalidos falham fechados", () => tx(async () => {
  const r = await como("service_role", "select public.pay_reconcile_note_attempt('00000000-0000-0000-0000-0000000000ff', false)");
  assert.equal(r.ok, false); assert.equal(r.code, "P0002");
  const r2 = await como("service_role", "select public.pay_reconcile_note_attempt(null, false)");
  assert.equal(r2.ok, false); assert.equal(r2.code, "22023");
}));

test("saude | contadores para alarme, sem nenhum dado pessoal", () => tx(async () => {
  const id = await cobrancaReal();
  await db.query("select public.pay_reconcile_begin('run-saude')");
  await tentativa(id, false, "timeout");
  const h = (await um("select public.pay_reconcile_health() as v")).v;
  assert.equal(h.lease_ativo, true); assert.ok(h.lease_expira_em_s > 0);
  assert.equal(h.em_backoff, 1); assert.equal(h.desistidas, 0);
  assert.equal(h.cobrancas_a_conferir, 0, "a cobranca em espera nao conta como pendente agora");
  const texto = JSON.stringify(h);
  assert.equal(/cpf|email|@|pix|00020126|documento/i.test(texto), false, "nada pessoal na leitura de saude");
}));

test("privilegios | nenhuma das funcoes novas e chamavel por anon ou authenticated; service_role executa", () => tx(async () => {
  const chamadas = [
    "select public.pay_reconcile_begin('x')",
    "select public.pay_reconcile_end('x')",
    "select public.pay_reconcile_health()",
    "select public.pay_list_reconcilable()",
  ];
  for (const papel of ["anon", "authenticated"]) {
    for (const sql of chamadas) {
      const r = await como(papel, sql);
      assert.equal(r.ok, false, `${papel}: ${sql}`);
      assert.equal(r.code, "42501", `${papel}: ${sql}`);
    }
    const t = await como(papel, "select * from public.pay_reconcile_attempts");
    assert.equal(t.ok, false, `${papel} nao le a tabela de tentativas`);
    const l = await como(papel, "select * from public.pay_reconcile_lease");
    assert.equal(l.ok, false, `${papel} nao le o lease`);
  }
  assert.equal((await como("service_role", "select public.pay_reconcile_health() as v")).ok, true);
}));

test("migration | so objetos novos; nao mexe em pagamentos, precos, politicas nem no gate da PAG-SEC-01", () => tx(async () => {
  for (const f of ["pay_prepayment_gate(uuid,uuid,text,timestamptz)", "pay_apply_webhook_event(text,text,text,text,text,integer,integer,text,text)",
    "pay_release_expired_hold(uuid,timestamptz)", "pay_prepare_appointment_payment(uuid,uuid,uuid,integer)"]) {
    assert.notEqual((await um("select to_regprocedure($1) as r", [`public.${f}`])).r, null, f);
  }
  const def = (await um("select pg_get_functiondef('public.pay_list_reconcilable(timestamptz,integer)'::regprocedure) as d")).d;
  assert.match(def, /pay_reconcile_attempts/, "a lista passou a respeitar o backoff");
  assert.match(def, /SET search_path TO ''/i, "search_path vazio preservado");
  for (const t of ["pay_reconcile_lease", "pay_reconcile_attempts"]) {
    assert.equal((await um("select relrowsecurity as rls from pg_class where oid = $1::regclass", [`public.${t}`])).rls, true, t);
  }
}));

test("rollback | devolve a lista da PAY-02, remove os objetos novos e recusa com revisao aberta; a migration reaplica", () => tx(async () => {
  const id = await cobrancaReal();
  await tentativa(id, false);
  await db.query("update public.pay_reconcile_attempts set first_failed_at = now() - interval '25 hours' where payment_id = $1", [id]);
  await tentativa(id, false);
  const sql = readFileSync(ROLLBACK, "utf8").replace(/^\s*(begin|commit);\s*$/gim, "");
  await db.exec("savepoint rb");
  let recusa = null;
  try { await db.exec(sql); } catch (e) { recusa = String(e.message); }
  await db.exec("rollback to savepoint rb");
  assert.ok(recusa, "nao reverte com falha_conciliacao aberta");
  assert.match(recusa, /falha_conciliacao/);
  await db.query("select public.pay_resolve_review((select id from public.pay_reconciliation_log where kind='falha_conciliacao' and resolved_at is null limit 1), 'conferido no painel')");
  await db.exec(sql);
  for (const f of ["pay_reconcile_begin(text,interval)", "pay_reconcile_end(text)", "pay_reconcile_note_attempt(uuid,boolean,text)", "pay_reconcile_health(timestamptz)"]) {
    assert.equal((await um("select to_regprocedure($1) as r", [`public.${f}`])).r, null, f);
  }
  for (const t of ["pay_reconcile_lease", "pay_reconcile_attempts"]) {
    assert.equal((await um("select to_regclass($1) as r", [`public.${t}`])).r, null, t);
  }
  const def = (await um("select pg_get_functiondef('public.pay_list_reconcilable(timestamptz,integer)'::regprocedure) as d")).d;
  assert.doesNotMatch(def, /pay_reconcile_attempts/, "voltou ao texto da PAY-02");
  assert.equal((await um("select count(*)::int as n from public.appointment_payments where id = $1", [id])).n, 1, "o pagamento continua la");
  const hist = await um("select kind, detail->>'kind_original' as original from public.pay_reconciliation_log where payment_id = $1 order by id desc limit 1", [id]);
  assert.equal(hist.kind, "revisao_financeira", "a revisao resolvida nao e apagada, so volta a um motivo da PAY-02");
  assert.equal(hist.original, "falha_conciliacao", "o rotulo original fica guardado no detalhe");
  await db.exec(readFileSync(MIGRATION, "utf8").replace(/^\s*(begin|commit);\s*$/gim, ""));
  assert.notEqual((await um("select to_regprocedure('public.pay_reconcile_begin(text,interval)') as r")).r, null, "reaplicar e seguro");
}));
