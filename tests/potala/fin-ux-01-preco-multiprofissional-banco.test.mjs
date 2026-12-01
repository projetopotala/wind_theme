import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const DIR = new URL("../../supabase/migrations/", import.meta.url);
const MIGRATION = new URL("../../supabase/migrations/202612010001_fin_ux01_preco_oferta_multiprofissional.sql", import.meta.url);
const ROLLBACK = new URL("../../supabase/rollbacks/202612010001_rollback_fin_ux01_preco_oferta_multiprofissional.sql", import.meta.url);
const U = { OWNER: "00000000-0000-0000-0000-0000000000f1", CLIENT: "00000000-0000-0000-0000-0000000000a1" };
const MENSAGEM = /A oferta nao possui profissional ativo e publicado/;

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
for (const file of readdirSync(DIR).sort()) await db.exec(readFileSync(new URL(file, DIR), "utf8"));
await db.exec("grant usage on schema public, auth to anon, authenticated, service_role; grant execute on function auth.uid() to anon, authenticated, service_role");
for (const [id, nome] of [[U.OWNER, "owner"], [U.CLIENT, "cliente"]]) await db.query("insert into auth.users(id,email) values ($1,$2)", [id, `${nome}@fin-ux-01.test`]);
await db.query("insert into public.users(id,role,name,email,active) values ($1,'owner','Owner','owner@fin-ux-01.test',true)", [U.OWNER]);
after(async () => db.close());

async function tx(fn) { await db.exec("begin"); try { return await fn(); } finally { await db.exec("rollback"); } }
async function as(uid, sql, params = [], role = "authenticated") {
  await db.exec("savepoint cmd");
  try {
    await db.exec(`set local role ${role}`); await db.query("select set_config('test.uid',$1,true)", [uid ?? ""]);
    const r = await db.query(sql, params); await db.exec("reset role"); await db.exec("release savepoint cmd");
    return { ok: true, rows: r.rows };
  } catch (e) { await db.exec("rollback to savepoint cmd"); await db.exec("reset role"); return { ok: false, code: e.code, message: String(e.message) }; }
}
const owner = (sql, params) => as(U.OWNER, sql, params);
const preco = (oferta, cents = 15000, ativo = true) => owner("select public.admin_set_appointment_service_price($1,$2,$3) v", [oferta, cents, ativo]);

const op = (collection, id, document) => db.query("insert into public.op_records(collection,id,document) values ($1,$2,$3::jsonb)", [collection, id, JSON.stringify({ id, ...document })]);
const perfil = (id, extra = {}) => op("profiles", id, { display_name: `Profissional ${id.replace("teste", "t")}`, active: true, published: true, roles: ["professional"], ...extra });
const oferta = (id, extra = {}) => op("activity_offerings", id, { title: "Servico Potala", definition_id: "def-atend", mode: "online", active: true, published: true, capacity: 1, ...extra });
const vinculo = (ofertaId, profId, extra = {}) => op("offering_professionals", `vin-${ofertaId}-${profId}`, { offering_id: ofertaId, professional_id: profId, active: true, ...extra });
async function base() {
  await op("activity_definitions", "def-atend", { title: "Atendimento", kind: "appointment" });
  await op("activity_definitions", "def-curso", { title: "Curso", kind: "course" });
  await perfil("pro-a"); await perfil("pro-b");
}
const auditorias = async () => (await db.query("select count(*)::int n from public.op_records where collection='audit_events' and document->>'action'='appointment_price.changed'")).rows[0].n;
const linhaPreco = async (id) => (await db.query("select * from public.appointment_service_prices where offering_id=$1", [id])).rows[0] || null;

test("oferta LEGADA: regra anterior preservada (fixo elegivel grava; fixo nao elegivel e recusado; vinculos extras nao ampliam)", () => tx(async () => {
  await base();
  await oferta("of-fixa", { professional_id: "pro-a" });
  const r = await preco("of-fixa"); assert.equal(r.ok, true, r.message);
  assert.deepEqual(Object.keys(r.rows[0].v).sort(), ["active", "amount_cents", "currency", "offering_id", "updated_at"]);
  assert.equal((await linhaPreco("of-fixa")).amount_cents, 15000);
  await perfil("pro-rascunho", { published: false }); await perfil("pro-inativo", { active: false }); await perfil("pro-sem-papel", { roles: ["writer"] });
  for (const prof of ["pro-rascunho", "pro-inativo", "pro-sem-papel", "pro-inexistente"]) {
    await oferta(`of-${prof}`, { professional_id: prof });
    const x = await preco(`of-${prof}`); assert.equal(x.ok, false, prof); assert.equal(x.code, "22023"); assert.match(x.message, MENSAGEM);
    assert.equal(await linhaPreco(`of-${prof}`), null, "nada gravado");
  }
  /* MP-02: vinculos extras NAO ampliam oferta legada cujo profissional fixo nao e elegivel. */
  await vinculo("of-pro-rascunho", "pro-a");
  assert.match((await preco("of-pro-rascunho")).message, MENSAGEM);
}));

test("oferta MULTIPROFISSIONAL com profissional elegivel: grava, audita e devolve o mesmo contrato", () => tx(async () => {
  await base();
  await oferta("of-multi"); await vinculo("of-multi", "pro-a"); await vinculo("of-multi", "pro-b");
  const antes = await auditorias();
  const r = await preco("of-multi", 18000); assert.equal(r.ok, true, r.message);
  assert.deepEqual(Object.keys(r.rows[0].v).sort(), ["active", "amount_cents", "currency", "offering_id", "updated_at"]);
  assert.equal(r.rows[0].v.currency, "BRL");
  const row = await linhaPreco("of-multi"); assert.equal(row.amount_cents, 18000); assert.equal(row.active, true);
  assert.equal(await auditorias(), antes + 1);
  const a = (await db.query("select document from public.op_records where collection='audit_events' and document->>'action'='appointment_price.changed' order by updated_at desc limit 1")).rows[0].document;
  assert.deepEqual(a.changes[0].after, { amount_cents: 18000, currency: "BRL", active: true });
  assert.equal(a.changes[0].before, null);
  assert.equal(a.actor_id, U.OWNER);
  /* repetir o mesmo valor: sem nova auditoria; mudar: audita com antes/depois */
  assert.equal((await preco("of-multi", 18000)).ok, true); assert.equal(await auditorias(), antes + 1);
  assert.equal((await preco("of-multi", 20000, false)).ok, true); assert.equal(await auditorias(), antes + 2);
  assert.deepEqual((await linhaPreco("of-multi")).active, false);
}));

test("oferta MULTIPROFISSIONAL sem profissional elegivel e recusada e nada e gravado", () => tx(async () => {
  await base();
  /* O banco so aceita criar o vinculo com perfil valido (MP-02); o perfil piora DEPOIS, como acontece na vida real. */
  for (const id of ["pro-rascunho", "pro-inativo", "pro-sem-papel", "pro-teste"]) await perfil(id, id === "pro-teste" ? { display_name: "Profissional TESTE" } : {});
  const piora = async (id, patch) => db.query("update public.op_records set document = document || $2::jsonb where collection='profiles' and id=$1", [id, JSON.stringify(patch)]);
  await piora("pro-rascunho", { published: false }); await piora("pro-inativo", { active: false }); await piora("pro-sem-papel", { roles: ["writer"] });
  const casos = {
    "of-sem-vinculo": [],
    "of-vinculo-inativo": [["pro-a", { active: false }]],
    "of-rascunho": [["pro-rascunho"]],
    "of-profissional-inativo": [["pro-inativo"]],
    "of-sem-papel": [["pro-sem-papel"]],
    "of-so-teste": [["pro-teste"]],
    "of-todos-ruins": [["pro-rascunho"], ["pro-inativo"], ["pro-a", { active: false }]],
  };
  for (const [id, vinculos] of Object.entries(casos)) {
    await oferta(id);
    for (const [prof, extra] of vinculos) {
      /* cria o vinculo com o perfil valido e o piora em seguida */
      const real = (await db.query("select document from public.op_records where collection='profiles' and id=$1", [prof])).rows[0].document;
      await piora(prof, { published: true, active: true, roles: ["professional"] });
      await vinculo(id, prof, extra);
      await piora(prof, { published: real.published, active: real.active, roles: real.roles });
    }
    const antes = await auditorias();
    const r = await preco(id); assert.equal(r.ok, false, id); assert.equal(r.code, "22023", id); assert.match(r.message, MENSAGEM, id);
    assert.equal(await linhaPreco(id), null, `${id}: nenhuma linha de preco`); assert.equal(await auditorias(), antes, `${id}: nenhuma auditoria`);
  }
  /* basta UM elegivel entre varios inelegiveis */
  await oferta("of-misto"); await vinculo("of-misto", "pro-rascunho"); await vinculo("of-misto", "pro-teste"); await vinculo("of-misto", "pro-b");
  assert.equal((await preco("of-misto")).ok, true);
}));

test("oferta inativa, inexistente, de teste ou que nao e de atendimento: recusadas", () => tx(async () => {
  await base();
  await oferta("of-inativa-multi", { active: false }); await vinculo("of-inativa-multi", "pro-a");
  await oferta("of-inativa-fixa", { active: false, professional_id: "pro-a" });
  for (const id of ["of-inativa-multi", "of-inativa-fixa", "inexistente"]) {
    const r = await preco(id); assert.equal(r.ok, false); assert.equal(r.code, "P0002", id); assert.equal(await linhaPreco(id), null);
  }
  await oferta("of-teste", { title: "TESTE interno" }); await vinculo("of-teste", "pro-a");
  const t = await preco("of-teste"); assert.equal(t.ok, false); assert.equal(t.code, "22023"); assert.match(t.message, /teste ou demonstracao/);
  await oferta("of-curso", { definition_id: "def-curso" }); await vinculo("of-curso", "pro-a");
  const c = await preco("of-curso"); assert.equal(c.ok, false); assert.equal(c.code, "22023", "oferta de curso nao e atendimento: a regra da MP-02 a recusa"); assert.equal(await linhaPreco("of-curso"), null);
}));

test("contrato intacto: Owner-only, valor > 0 e <= 99.999.999, anon/cliente sem acesso", () => tx(async () => {
  await base(); await oferta("of-multi"); await vinculo("of-multi", "pro-a");
  for (const cents of [0, -1, 100000000]) { const r = await preco("of-multi", cents); assert.equal(r.ok, false, String(cents)); assert.equal(r.code, "22023"); assert.equal(await linhaPreco("of-multi"), null); }
  assert.equal((await owner("select public.admin_set_appointment_service_price($1,99999999,true) v", ["of-multi"])).ok, true);
  assert.equal((await owner("select public.admin_set_appointment_service_price($1,null,true)", ["of-multi"])).code, "22023");
  assert.equal((await owner("select public.admin_set_appointment_service_price($1,100,null)", ["of-multi"])).code, "22023");
  const cliente = await as(U.CLIENT, "select public.admin_set_appointment_service_price($1,15000,true)", ["of-multi"]);
  assert.equal(cliente.code, "42501"); assert.match(cliente.message, /Somente o Owner/);
  assert.equal((await as(null, "select public.admin_set_appointment_service_price($1,15000,true)", ["of-multi"], "anon")).ok, false);
  const acl = (await db.query(`select has_function_privilege('anon','public.admin_set_appointment_service_price(text,integer,boolean)','execute') anon,
    has_function_privilege('authenticated','public.admin_set_appointment_service_price(text,integer,boolean)','execute') auth,
    (select prosecdef from pg_proc where oid='public.admin_set_appointment_service_price(text,integer,boolean)'::regprocedure) secdef,
    (select pg_get_function_result(oid) from pg_proc where oid='public.admin_set_appointment_service_price(text,integer,boolean)'::regprocedure) ret`)).rows[0];
  assert.deepEqual(acl, { anon: false, auth: true, secdef: true, ret: "jsonb" });
}));

test("infraestrutura PAY intacta: preco em oferta multi nao habilita Pix, nao muda a listagem PAY e aparece para o cliente", () => tx(async () => {
  await base(); await oferta("of-multi"); await vinculo("of-multi", "pro-a");
  assert.equal((await preco("of-multi", 15000)).ok, true);
  assert.equal((await db.query("select public.pay_charges_enabled() v")).rows[0].v, false, "chave geral continua fechada");
  assert.equal((await db.query("select count(*)::int n from public.pay_offering_policies")).rows[0].n, 0, "nenhuma politica de Pix criada");
  assert.equal((await db.query("select count(*)::int n from public.appointment_payments")).rows[0].n, 0);
  const lista = (await owner("select public.admin_list_appointment_service_prices() v")).rows[0].v.find((x) => x.offering_id === "of-multi");
  assert.equal(lista.amount_cents, 15000); assert.equal(lista.payments_enabled, false);
  assert.equal(lista.professional_eligible, false, "a listagem PAY nao muda: habilitar Pix em oferta multi segue bloqueado na Central");
  const selecao = (await as(U.CLIENT, "select public.list_appointment_selection() v")).rows[0].v.find((x) => x.offering_id === "of-multi");
  assert.equal(selecao.price_cents, 15000, "o cliente passa a ver o valor oficial");
  assert.equal(selecao.professionals.length, 1);
  assert.equal((await db.query("select public.pay_charge_allowed($1, gen_random_uuid()) v", [U.CLIENT])).rows[0].v, false);
}));

test("rollback restaura a regra da PAY-10 (multi volta a ser recusada, legada continua) e a migration e reaplicavel", () => tx(async () => {
  await base(); await oferta("of-fixa", { professional_id: "pro-a" }); await oferta("of-multi"); await vinculo("of-multi", "pro-a");
  assert.equal((await preco("of-multi")).ok, true);
  await db.exec(readFileSync(ROLLBACK, "utf8"));
  assert.equal((await preco("of-fixa")).ok, true);
  const x = await preco("of-multi", 16000); assert.equal(x.ok, false); assert.equal(x.code, "22023");
  assert.equal((await linhaPreco("of-multi")).amount_cents, 15000, "preco ja gravado nao e apagado pelo rollback");
  assert.equal((await as(U.CLIENT, "select public.admin_set_appointment_service_price('of-fixa',1,true)")).code, "42501");
  await db.exec(readFileSync(MIGRATION, "utf8")); await db.exec(readFileSync(MIGRATION, "utf8"));
  assert.equal((await preco("of-multi", 17000)).ok, true);
}));

test("atomicidade: falha depois do bloqueio nao deixa preco nem auditoria parciais", () => tx(async () => {
  await base(); await oferta("of-multi"); await vinculo("of-multi", "pro-a");
  assert.equal((await preco("of-multi", 15000)).ok, true);
  const antes = { n: await auditorias(), row: await linhaPreco("of-multi") };
  /* tira o unico profissional elegivel: a proxima chamada falha e nada muda */
  await db.query("update public.op_records set document = document || '{\"published\": false}'::jsonb where collection='profiles' and id='pro-a'");
  const r = await preco("of-multi", 99900); assert.equal(r.ok, false); assert.equal(r.code, "22023");
  assert.equal(await auditorias(), antes.n); assert.deepEqual(await linhaPreco("of-multi"), antes.row);
}));

test("migration so troca a funcao: sem mudanca em tabelas, politicas PAY ou outras funcoes", () => {
  const sql = readFileSync(MIGRATION, "utf8");
  assert.equal((sql.match(/create or replace function/g) || []).length, 1);
  const codigo = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
  assert.doesNotMatch(codigo, /create table|alter table|drop |pay_offering_policies|charges_enabled/i);
  assert.match(sql, /appointment_professional_authorized\(v_offering\.id, vinculo\.document ->> 'professional_id', true\)/);
  assert.match(sql, /course_payment_is_owner\(\)/); assert.match(sql, /pg_advisory_xact_lock/); assert.match(sql, /appointment_price\.changed/);
  assert.match(readFileSync(ROLLBACK, "utf8"), /^-- Rollback FIN-UX-01/);
});
