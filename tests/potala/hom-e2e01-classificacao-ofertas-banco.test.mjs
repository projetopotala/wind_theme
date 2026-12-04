import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/*
 * HOM-E2E-01 | Classificacao das ofertas na Central Financeira (migration 202612070001).
 * Reproduz os dois defeitos vistos em producao e prova a correcao:
 *   1) "Curso de Meditacao Potala" aparecia em "Precos dos atendimentos";
 *   2) "Habilitar Pix nesta turma" era oferecido para turmas que admin_set_course_pix_policy recusa,
 *      sem dizer o motivo.
 * Sem rede, sem Asaas, sem dado real. Cada teste roda em transacao desfeita.
 */
const DIR = new URL("../../supabase/migrations/", import.meta.url);
const ROLLBACK = new URL("../../supabase/rollbacks/202612070001_rollback_hom_e2e01_classificacao_ofertas.sql", import.meta.url);
const U = { owner: "00000000-0000-0000-0000-0000000000a1", cliente: "00000000-0000-0000-0000-0000000000c1" };
const FUTURO = new Date(Date.now() + 10 * 864e5);
const PASSADO = new Date(Date.now() - 10 * 864e5);
const iso = (d) => d.toISOString();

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
for (const a of readdirSync(DIR).sort()) await db.exec(readFileSync(new URL(a, DIR), "utf8"));
await db.exec("grant usage on schema public, auth to anon, authenticated, service_role; grant execute on function auth.uid() to anon, authenticated, service_role");
await db.query("insert into auth.users(id,email) values ($1,'owner@potala.test'),($2,'cliente@potala.test')", [U.owner, U.cliente]);
await db.query("insert into public.users(id,role,name,email,active) values ($1,'owner','Owner','owner@potala.test',true)", [U.owner]);

const um = async (sql, p = []) => (await db.query(sql, p)).rows[0];
async function comoOwner(sql, p = []) {
  await db.query("select set_config('test.uid',$1,true)", [U.owner]);
  const r = await db.query(sql, p);
  await db.query("select set_config('test.uid','',true)");
  return r.rows[0];
}
async function tx(fn) { await db.exec("begin"); try { return await fn(); } finally { await db.exec("rollback"); } }

/* Espelha producao: um atendimento com preco e uma turma de curso, cada um com sua definicao. */
async function cenario({ turmaPublicada = true, preco = 15000, aulaFutura = true, demo = false } = {}) {
  const titulo = demo ? "TESTE INTERNO - Turma de Demonstracao" : "Curso de Meditacao Potala";
  await db.query(`insert into public.op_records(collection,id,document) values
    ('profiles','prof',jsonb_build_object('display_name','Professora','active',true,'published',true,'roles',jsonb_build_array('professional'))),
    ('activity_definitions','def-atend',jsonb_build_object('id','def-atend','kind','appointment','title','Tironi Tech')),
    ('activity_definitions','def-curso',jsonb_build_object('id','def-curso','kind','course','title',$1::text,'summary','Curso de meditacao','published',true,'price_cents',$2::int)),
    ('activity_offerings','of-atend',jsonb_build_object('title','Tironi Tech','definition_id','def-atend','professional_id','prof','mode','online','active',true,'published',true)),
    ('activity_offerings','of-curso',jsonb_build_object('title',$1::text,'definition_id','def-curso','professional_id','prof','mode','online','active',true,'published',$3::boolean,'capacity',5,'summary','Curso de meditacao','price_cents',$2::int))`,
  [titulo, preco, turmaPublicada]);
  await db.query("insert into public.appointment_service_prices(offering_id,amount_cents,active) values ('of-atend',10000,true)");
  const quando = aulaFutura ? FUTURO : PASSADO;
  await db.query(`insert into public.op_records(collection,id,document) values
    ('schedule_items','aula-1',jsonb_build_object('offering_id','of-curso','kind','course','status','booked','title','Aula','mode','online','starts_at',$1::text,'ends_at',$2::text))`,
  [iso(quando), iso(new Date(quando.getTime() + 36e5))]);
}

test("precos dos atendimentos: a oferta de CURSO sai da lista; o atendimento permanece", () => tx(async () => {
  await cenario();
  const r = await comoOwner("select public.admin_list_appointment_service_prices() v");
  const ids = r.v.map((x) => x.offering_id);
  assert.deepEqual(ids, ["of-atend"], "curso nao e atendimento: a categoria vem do kind da definicao, nao do titulo");
  assert.equal(r.v[0].amount_cents, 10000, "o preco oficial do atendimento continua intacto");
  /* A classificacao nao depende do titulo: renomear o curso para algo parecido com atendimento nao o move. */
  await db.query("update public.op_records set document = document || jsonb_build_object('title','Atendimento de meditacao') where id='of-curso'");
  const r2 = await comoOwner("select public.admin_list_appointment_service_prices() v");
  assert.deepEqual(r2.v.map((x) => x.offering_id), ["of-atend"], "o titulo nao reclassifica a oferta");
}));

test("Pix dos cursos: turma aberta e elegivel; o atendimento nunca entra nessa lista", () => tx(async () => {
  await cenario();
  const r = await comoOwner("select public.admin_list_course_pix() v");
  assert.deepEqual(r.v.policies.map((p) => p.offering_id), ["of-curso"], "so ofertas de curso");
  const p = r.v.policies[0];
  assert.equal(p.eligible, true, p.blocker);
  assert.equal(p.blocker, null);
  assert.equal(p.open_in_catalog, true);
  /* O servidor aceita de fato: interface e servidor concordam. */
  const ok = await comoOwner("select public.admin_set_course_pix_policy('of-curso',true) v");
  assert.equal(ok.v.enabled, true);
}));

test("Pix dos cursos: cada recusa do servidor tem um motivo correspondente na lista", () => {
  const casos = [
    [{ turmaPublicada: false }, /n[aã]o publicada/i],
    [{ preco: 0 }, /gratuita/i],
    [{ aulaFutura: false }, /aula futura|vagas/i],
    [{ demo: true }, /teste|demonstra/i],
  ];
  return casos.reduce((antes, [opcoes, esperado]) => antes.then(() => tx(async () => {
    await cenario(opcoes);
    const r = await comoOwner("select public.admin_list_course_pix() v");
    const p = r.v.policies.find((x) => x.offering_id === "of-curso");
    assert.equal(p.eligible, false, `deveria ser inelegivel: ${JSON.stringify(opcoes)}`);
    assert.match(String(p.blocker || ""), esperado, `motivo ausente ou errado para ${JSON.stringify(opcoes)}`);
    /* E o servidor recusa mesmo: a lista nao e mais permissiva que a validacao. */
    let recusou = false;
    try { await comoOwner("select public.admin_set_course_pix_policy('of-curso',true) v"); }
    catch (e) { recusou = true; assert.equal(e.code, "22023"); }
    assert.equal(recusou, true, `o servidor deveria recusar ${JSON.stringify(opcoes)}`);
  })), Promise.resolve());
});

test("somente o Owner le as duas listas", () => tx(async () => {
  await cenario();
  for (const f of ["admin_list_appointment_service_prices()", "admin_list_course_pix()"]) {
    let negou = false; let codigo = "";
    await db.exec("savepoint p");
    try { await db.query(`select public.${f}`); await db.exec("release savepoint p"); }
    catch (e) { negou = true; codigo = e.code; await db.exec("rollback to savepoint p"); }
    assert.equal(negou, true, f);
    assert.equal(codigo, "42501", f);
  }
}));

test("rollback devolve os textos anteriores e nao toca dados", () => tx(async () => {
  await cenario();
  const antes = Number((await um("select count(*)::int n from public.op_records")).n);
  await db.exec(readFileSync(ROLLBACK, "utf8").replace(/^[ \t]*begin;[ \t]*$/im, "").replace(/^[ \t]*commit;[ \t]*$/im, ""));
  const r = await comoOwner("select public.admin_list_appointment_service_prices() v");
  assert.ok(r.v.some((x) => x.offering_id === "of-curso"), "revertido, o vazamento volta (comportamento anterior)");
  const c = await comoOwner("select public.admin_list_course_pix() v");
  assert.equal(c.v.policies[0].blocker, undefined, "revertido, a lista volta sem motivo");
  assert.equal(Number((await um("select count(*)::int n from public.op_records")).n), antes, "nenhum dado alterado");
}));
