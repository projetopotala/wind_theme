import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/*
 * HOM-PROD-03 | list_public_appointment_offerings() (migration 202612070002).
 * Em producao a funcao nunca existiu (a migration original ficou "fora de ordem"): 404/PGRST202.
 * Aqui: contrato publico, retorno vazio valido, nao exposicao de ofertas/profissionais nao publicados,
 * grants minimos, idempotencia com a original e reversao. Sem rede, sem dado real; cada teste em transacao desfeita.
 */
const DIR = new URL("../../supabase/migrations/", import.meta.url);
const MIG = "202612070002_hom_prod03_catalogo_publico_atendimentos.sql";
const ORIGINAL = "20261203135034_catalogo_publico_atendimentos.sql";
const ROLLBACK = new URL("../../supabase/rollbacks/202612070002_rollback_hom_prod03_catalogo_publico_atendimentos.sql", import.meta.url);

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
`);
const arquivos = readdirSync(DIR).filter((a) => a.endsWith(".sql")).sort();
for (const a of arquivos) await db.exec(readFileSync(new URL(a, DIR), "utf8"));
await db.exec("grant usage on schema public, auth to anon, authenticated, service_role");

async function tx(fn) { await db.exec("begin"); try { return await fn(); } finally { await db.exec("rollback"); } }
const semTransacao = (sql) => sql.replace(/^[ \t]*begin;[ \t]*$/im, "").replace(/^[ \t]*commit;[ \t]*$/im, "");
const comoAnon = async () => { await db.exec("set local role anon"); const r = await db.query("select public.list_public_appointment_offerings() v"); await db.exec("reset role"); return r.rows[0].v; };

async function cenario({ ofertaPublicada = true, ofertaAtiva = true, profPublicado = true, profAtivo = true, tipoDef = "appointment" } = {}) {
  await db.query(`insert into public.op_records(collection,id,document) values
    ('profiles','prof',jsonb_build_object('display_name','Profissional Teste','email','segredo@potala.test','phone','11999990000','active',$1::boolean,'published',$2::boolean,'roles',jsonb_build_array('professional'))),
    ('activity_definitions','def',jsonb_build_object('id','def','kind',$3::text,'title','Tironi Tech')),
    ('activity_offerings','of',jsonb_build_object('title','Tironi Tech','definition_id','def','professional_id','prof','mode','online','active',$4::boolean,'published',$5::boolean,'summary','Resumo publico','price_text','222'))`,
  [profAtivo, profPublicado, tipoDef, ofertaAtiva, ofertaPublicada]);
  await db.query("insert into public.appointment_service_prices(offering_id,amount_cents,active) values ('of',10000,true)");
}

test("a migration corretiva e a original existem e tem o mesmo corpo de funcao", () => {
  const corpo = (nome) => readFileSync(new URL(nome, DIR), "utf8").match(/\$\$([\s\S]*?)\$\$/)[1].trim();
  assert.ok(arquivos.includes(MIG) && arquivos.includes(ORIGINAL));
  assert.equal(corpo(MIG), corpo(ORIGINAL));
  assert.match(readFileSync(new URL(MIG, DIR), "utf8"), /create or replace function public\.list_public_appointment_offerings/);
});

test("nenhuma oferta publicada: retorno vazio valido (array vazio), nao erro", () => tx(async () => {
  await cenario({ ofertaPublicada: false });
  assert.deepEqual(await comoAnon(), []);
}));

test("oferta publicada com profissional publicado: contrato publico minimo, sem dados privados", () => tx(async () => {
  await cenario();
  const v = await comoAnon();
  assert.equal(v.length, 1);
  assert.deepEqual(Object.keys(v[0]).sort(), ["id", "modality", "professionals", "service", "summary"]);
  assert.equal(v[0].service, "Tironi Tech");
  assert.equal(v[0].modality, "online");
  assert.deepEqual(v[0].professionals, ["Profissional Teste"]);
  const texto = JSON.stringify(v);
  for (const proibido of ["segredo@potala.test", "11999990000", "10000", "222", "amount", "price", "email", "phone"]) assert.ok(!texto.includes(proibido), proibido);
}));

test("nao expoe oferta inativa, profissional nao publicado/inativo nem oferta que nao e atendimento", () => tx(async () => {
  for (const variacao of [{ ofertaAtiva: false }, { profPublicado: false }, { profAtivo: false }, { tipoDef: "course" }]) {
    await db.exec("savepoint s");
    await cenario(variacao);
    assert.deepEqual(await comoAnon(), [], JSON.stringify(variacao));
    await db.exec("rollback to savepoint s");
  }
}));

test("grants minimos: anon e authenticated executam; o helper interno continua negado a eles; a funcao e estavel e SECURITY DEFINER", async () => {
  const f = (await db.query(`select p.provolatile, p.prosecdef, p.proconfig::text cfg,
      has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='list_public_appointment_offerings'`)).rows[0];
  assert.equal(f.provolatile, "s");
  assert.equal(f.prosecdef, true);
  assert.ok(f.cfg.includes('search_path=\\"\\"'), f.cfg);
  assert.ok(f.anon && f.auth);
  const h = (await db.query(`select has_function_privilege('anon', 'public.appointment_professional_authorized(text,text,boolean)', 'execute') a,
      has_function_privilege('authenticated', 'public.appointment_professional_authorized(text,text,boolean)', 'execute') b`)).rows[0];
  assert.equal(h.a, false); assert.equal(h.b, false);
});

test("a funcao nao grava nada: contagens iguais antes e depois da chamada", () => tx(async () => {
  await cenario();
  const cont = async () => (await db.query("select (select count(*) from public.op_records) o, (select count(*) from public.appointment_service_prices) p, (select count(*) from public.pay_pilot_authorizations) a")).rows[0];
  const antes = await cont(); await comoAnon(); assert.deepEqual(await cont(), antes);
}));

test("reaplicar a migration e idempotente e a reversao remove a funcao sem tocar em dados", () => tx(async () => {
  await cenario();
  await db.exec(semTransacao(readFileSync(new URL(MIG, DIR), "utf8")));
  assert.equal((await comoAnon()).length, 1);
  await db.exec(semTransacao(readFileSync(ROLLBACK, "utf8")));
  assert.equal((await db.query("select count(*)::int n from pg_proc where proname='list_public_appointment_offerings'")).rows[0].n, 0);
  assert.equal((await db.query("select count(*)::int n from public.op_records")).rows[0].n, 3);
  await db.exec(semTransacao(readFileSync(new URL(MIG, DIR), "utf8")));
  assert.equal((await comoAnon()).length, 1);
}));

test("o frontend publico distingue vazio valido de indisponivel e nao quebra a pagina", () => {
  const lib = readFileSync(new URL("../../outputs/js/atendimentos/catalogo-publico.js", import.meta.url), "utf8");
  const dir = readFileSync(new URL("../../outputs/js/atendimentos/diretorio.js", import.meta.url), "utf8");
  const orac = readFileSync(new URL("../../outputs/js/atendimentos/oraculos.js", import.meta.url), "utf8");
  assert.match(lib, /list_public_appointment_offerings/);
  assert.match(lib, /Ainda não há ofertas divulgadas/);
  assert.match(lib, /catálogo de ofertas está indisponível/);
  assert.match(dir, /estado = ofertas\.length \? "" : "vazio"/);
  assert.match(dir, /try \{[\s\S]*buscarOfertasPublicas\(\)[\s\S]*\} catch/);
  assert.match(orac, /try \{[\s\S]*buscarOfertasPublicas\(\)[\s\S]*\} catch/);
});
