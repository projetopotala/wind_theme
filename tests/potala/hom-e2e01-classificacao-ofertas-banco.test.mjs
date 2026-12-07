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
/* O arquivo de rollback traz begin/commit proprios; dentro da transacao do teste isso encerraria tudo. */
const semTransacao = (sql) => sql.replace(/^[ \t]*begin;[ \t]*$/im, "").replace(/^[ \t]*commit;[ \t]*$/im, "");

/* Espelha producao: um atendimento com preco e uma turma de curso, cada um com sua definicao. */
async function cenario({ turmaPublicada = true, preco = 15000, aulaFutura = true, demo = false, vagas = 5 } = {}) {
  const titulo = demo ? "TESTE INTERNO - Turma de Demonstracao" : "Curso de Meditacao Potala";
  await db.query(`insert into public.op_records(collection,id,document) values
    ('profiles','prof',jsonb_build_object('display_name','Professora','active',true,'published',true,'roles',jsonb_build_array('professional'))),
    ('activity_definitions','def-atend',jsonb_build_object('id','def-atend','kind','appointment','title','Tironi Tech')),
    ('activity_definitions','def-curso',jsonb_build_object('id','def-curso','kind','course','title',$1::text,'summary','Curso de meditacao','published',true,'price_cents',$2::int)),
    ('activity_offerings','of-atend',jsonb_build_object('title','Tironi Tech','definition_id','def-atend','professional_id','prof','mode','online','active',true,'published',true)),
    ('activity_offerings','of-curso',jsonb_build_object('title',$1::text,'definition_id','def-curso','professional_id','prof','mode','online','active',true,'published',$3::boolean,'capacity',$4::int,'summary','Curso de meditacao','price_cents',$2::int))`,
  [titulo, preco, turmaPublicada, vagas]);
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

/* §4.1 — a separacao tem de valer na GRAVACAO, nao so na leitura: a RPC e chamada direto, como Owner. */
test("gravacao: oferta de CURSO nao recebe preco nem politica de atendimento, nem por chamada direta", () => tx(async () => {
  await cenario();
  for (const [sql, nome] of [
    ["select public.admin_set_appointment_service_price('of-curso', 15000, true) v", "preco de atendimento"],
    ["select public.admin_set_pay_offering_policy('of-curso', true, true) v", "politica de pre-pagamento"],
    ["select public.admin_set_pay_offering_policy('of-curso', false, false) v", "politica desabilitada"],
  ]) {
    let codigo = ""; let msg = "";
    await db.exec("savepoint g");
    try { await comoOwner(sql); await db.exec("release savepoint g"); }
    catch (e) { codigo = e.code; msg = String(e.message); await db.exec("rollback to savepoint g"); }
    assert.equal(codigo, "22023", `${nome} deveria ser recusado`);
    assert.match(msg, /n[aã]o e de atendimento|não é de atendimento/i, nome);
  }
  /* E nada foi gravado: a tabela financeira de atendimentos nao conhece a turma. */
  assert.equal(Number((await um("select count(*)::int n from public.appointment_service_prices where offering_id='of-curso'")).n), 0);
  assert.equal(Number((await um("select count(*)::int n from public.pay_offering_policies where offering_id='of-curso'")).n), 0);
}));

test("gravacao: o atendimento legitimo continua aceito, com a regra anterior intacta", () => tx(async () => {
  await cenario();
  const p = await comoOwner("select public.admin_set_appointment_service_price('of-atend', 12345, true) v");
  assert.equal(p.v.amount_cents, 12345);
  const pol = await comoOwner("select public.admin_set_pay_offering_policy('of-atend', true, true) v");
  assert.equal(pol.v.enabled, true);
  assert.equal(pol.v.require_prepayment, true);
  assert.equal((await um("select public.pay_offering_is_appointment('of-atend') v")).v, true);
  assert.equal((await um("select public.pay_offering_is_appointment('of-curso') v")).v, false);
  assert.equal((await um("select public.pay_offering_is_appointment(null) v")).v, false, "id nulo nao e atendimento");
}));

test("gravacao: Cliente e anon nao executam as gravacoes financeiras de atendimento", () => tx(async () => {
  await cenario();
  for (const papel of ["authenticated", "anon"]) {
    for (const sql of [
      "select public.admin_set_appointment_service_price('of-atend', 999, true)",
      "select public.admin_set_pay_offering_policy('of-atend', true, true)",
      "select public.pay_offering_is_appointment('of-atend')",
    ]) {
      let negou = false; let codigo = "";
      await db.exec("savepoint s");
      try {
        await db.exec(`set local role ${papel}`);
        await db.query("select set_config('test.uid',$1,true)", [papel === "authenticated" ? U.cliente : ""]);
        await db.query(sql);
        await db.exec("reset role; release savepoint s");
      } catch (e) { negou = true; codigo = e.code; await db.exec("rollback to savepoint s; reset role"); }
      assert.equal(negou, true, `${papel}: ${sql}`);
      assert.ok(["42501", "42883"].includes(codigo), `${papel}: ${sql} -> ${codigo}`);
    }
  }
}));

/* §4.4 — elegibilidades separadas: turma ESGOTADA ainda habilita Pix (alunos inscritos seguem pagando). */
test("turma esgotada continua elegivel para habilitar Pix, e o motivo nunca diz 'sem vagas'", () => tx(async () => {
  await cenario({ vagas: 1 });
  /* Uma inscricao ocupa a unica vaga (course_seats_taken le op_records/enrollments com status active). */
  await db.query(`insert into public.op_records(collection,id,document) values
    ('enrollments','insc-1',jsonb_build_object('id','insc-1','offering_id','of-curso','profile_id','prof','status','active'))`);
  assert.equal(Number((await um("select public.course_seats_taken('of-curso') n")).n), 1, "a vaga foi ocupada");
  const r = await comoOwner("select public.admin_list_course_pix() v");
  const p = r.v.policies.find((x) => x.offering_id === "of-curso");
  assert.equal(p.open_in_catalog, true, "esgotada segue no catalogo");
  assert.equal(p.eligible, true, `esgotada deve poder habilitar Pix: ${p.blocker}`);
  assert.equal(p.blocker, null);
  /* E o servidor concorda. */
  const ok = await comoOwner("select public.admin_set_course_pix_policy('of-curso',true) v");
  assert.equal(ok.v.enabled, true);
}));

test("turma habilitada pode sempre ser DESativada, qualquer que seja o estado dela", () => tx(async () => {
  await cenario();
  await comoOwner("select public.admin_set_course_pix_policy('of-curso',true) v");
  /* Despublicar depois de habilitar nao pode travar o Owner na posicao ligada. */
  await db.query("update public.op_records set document = document || '{\"published\":false}'::jsonb where id='of-curso'");
  const r = await comoOwner("select public.admin_list_course_pix() v");
  const p = r.v.policies.find((x) => x.offering_id === "of-curso");
  assert.equal(p.eligible, true, "habilitada: a acao disponivel e desativar");
  assert.equal(p.blocker, null);
  const off = await comoOwner("select public.admin_set_course_pix_policy('of-curso',false) v");
  assert.equal(off.v.enabled, false);
}));

/* §4.1 — matriz completa de categoria. A regra e positiva: so 'appointment' passa. */
test("matriz de categoria: so appointment grava preco e politica de atendimento", () => tx(async () => {
  await cenario();
  const recusadas = ["course", "workshop", "lecture", "event", "cultural", "rental", "activity", "group", "quemsabe"];
  let i = 0;
  for (const kind of recusadas) {
    i += 1;
    const def = `def-${i}`; const of = `of-${i}`;
    await db.query("insert into public.op_records(collection,id,document) values ('activity_definitions',$1::text,jsonb_build_object('id',$1::text,'kind',$2::text,'title','X')),('activity_offerings',$3::text,jsonb_build_object('id',$3::text,'title','Oferta','definition_id',$1::text,'professional_id','prof','mode','online','active',true,'published',true))", [def, kind, of]);
    assert.equal((await um("select public.pay_offering_is_appointment($1) v", [of])).v, false, `kind ${kind} nao e atendimento`);
    let codigo = "";
    await db.exec("savepoint k");
    try { await comoOwner(`select public.admin_set_appointment_service_price('${of}', 1000, true) v`); await db.exec("release savepoint k"); }
    catch (e) { codigo = e.code; await db.exec("rollback to savepoint k"); }
    assert.equal(codigo, "22023", `kind ${kind} deveria ser recusado`);
  }
  /* Cadastro incompleto tambem nao e base para preco: categoria indefinida nao e contrato. */
  await db.query("insert into public.op_records(collection,id,document) values ('activity_offerings','of-sem-def',jsonb_build_object('id','of-sem-def','title','Sem definicao','professional_id','prof','mode','online','active',true,'published',true))");
  await db.query("insert into public.op_records(collection,id,document) values ('activity_offerings','of-def-fantasma',jsonb_build_object('id','of-def-fantasma','title','Definicao inexistente','definition_id','nao-existe','professional_id','prof','mode','online','active',true,'published',true))");
  for (const of of ["of-sem-def", "of-def-fantasma"]) {
    assert.equal((await um("select public.pay_offering_is_appointment($1) v", [of])).v, false, of);
    let codigo = "";
    await db.exec("savepoint d");
    try { await comoOwner(`select public.admin_set_pay_offering_policy('${of}', false, false) v`); await db.exec("release savepoint d"); }
    catch (e) { codigo = e.code; await db.exec("rollback to savepoint d"); }
    assert.equal(codigo, "22023", `${of} deveria ser recusado`);
  }
  /* Oferta inexistente continua P0002, nao 22023: a categoria e conferida depois da existencia. */
  let inex = "";
  await db.exec("savepoint x");
  try { await comoOwner("select public.admin_set_appointment_service_price('nao-existe', 1000, true) v"); await db.exec("release savepoint x"); }
  catch (e) { inex = e.code; await db.exec("rollback to savepoint x"); }
  assert.equal(inex, "P0002", "oferta inexistente mantem o codigo de nao encontrada");
  /* E o atendimento legitimo passa, inclusive multiprofissional (sem professional_id direto, MP-02). */
  assert.equal((await um("select public.pay_offering_is_appointment('of-atend') v")).v, true);
  await db.query("insert into public.op_records(collection,id,document) values ('activity_offerings','of-multi',jsonb_build_object('id','of-multi','title','Multi','definition_id','def-atend','mode','online','active',true,'published',true)),('offering_professionals','vinc-1',jsonb_build_object('id','vinc-1','offering_id','of-multi','professional_id','prof','active',true))");
  assert.equal((await um("select public.pay_offering_is_appointment('of-multi') v")).v, true, "multiprofissional e atendimento pela definicao");
}));

/* §3 — a reversao nao pode reabrir a gravacao financeira com as cobrancas ligadas. */
test("rollback RECUSA com charges_enabled ligada, e preserva as definicoes", () => tx(async () => {
  await cenario();
  await db.exec("update public.pay_runtime_settings set charges_enabled = true where singleton");
  assert.equal((await um("select public.pay_charges_enabled() v")).v, true);
  let recusou = false; let msg = "";
  await db.exec("savepoint r");
  try { await db.exec(semTransacao(readFileSync(ROLLBACK, "utf8"))); await db.exec("release savepoint r"); }
  catch (e) { recusou = true; msg = String(e.message); await db.exec("rollback to savepoint r"); }
  assert.equal(recusou, true, "a reversao deveria ser recusada");
  assert.match(msg, /desligue charges_enabled/i);
  /* E as definicoes seguem as da migration: o vazamento NAO voltou. */
  const r = await comoOwner("select public.admin_list_appointment_service_prices() v");
  assert.deepEqual(r.v.map((x) => x.offering_id), ["of-atend"], "a lista nova foi preservada");
  assert.equal((await um("select to_regprocedure('public.pay_offering_is_appointment(text)') is not null v")).v, true, "o helper continua");
  /* Nenhuma configuracao financeira foi alterada pela tentativa. */
  assert.equal((await um("select charges_enabled from public.pay_runtime_settings")).charges_enabled, true, "a trava nao foi mexida para viabilizar o rollback");
}));

test("rollback AUTORIZADO com as cobrancas desligadas restaura as CINCO funcoes e preserva registros", () => tx(async () => {
  await cenario();
  /* Dados que precisam sobreviver intactos. */
  await comoOwner("select public.admin_set_appointment_service_price('of-atend', 12345, true) v");
  await comoOwner("select public.admin_set_pay_offering_policy('of-atend', false, true) v");
  const registros = Number((await um("select count(*)::int n from public.op_records")).n);
  const precos = Number((await um("select count(*)::int n from public.appointment_service_prices")).n);
  const politicas = Number((await um("select count(*)::int n from public.pay_offering_policies")).n);
  assert.equal((await um("select public.pay_charges_enabled() v")).v, false, "cenario nasce com a trava desligada");

  await db.exec(semTransacao(readFileSync(ROLLBACK, "utf8")));

  /* 1 e 2: as duas leituras voltam ao texto anterior. */
  const r = await comoOwner("select public.admin_list_appointment_service_prices() v");
  assert.ok(r.v.some((x) => x.offering_id === "of-curso"), "a lista de precos volta a incluir curso");
  const c = await comoOwner("select public.admin_list_course_pix() v");
  assert.equal(c.v.policies[0].blocker, undefined, "a lista de cursos volta sem motivo");
  /* 3 e 4: as duas gravacoes voltam a aceitar oferta de curso. */
  const preco = await comoOwner("select public.admin_set_appointment_service_price('of-curso', 15000, true) v");
  assert.equal(preco.v.amount_cents, 15000);
  const pol = await comoOwner("select public.admin_set_pay_offering_policy('of-curso', false, true) v");
  assert.equal(pol.v.offering_id, "of-curso");
  /* 5: a reserva de horario volta ao corpo anterior, sem a releitura da chave depois do lock. */
  const def = (await um("select pg_get_functiondef(to_regprocedure('public.submit_appointment_slot_request(uuid,uuid)')) d")).d;
  assert.doesNotMatch(def, /releia a chave|HOM-E2E-01/i, "o corpo anterior da reserva foi restaurado");
  assert.match(def, /for update/i, "e o lock do horario continua la");
  /* Somente o auxiliar novo sai. */
  assert.equal((await um("select to_regprocedure('public.pay_offering_is_appointment(text)') is null v")).v, true);
  for (const f of ["admin_list_appointment_service_prices()", "admin_list_course_pix()", "admin_set_appointment_service_price(text,integer,boolean)", "admin_set_pay_offering_policy(text,boolean,boolean)", "submit_appointment_slot_request(uuid,uuid)"]) {
    assert.equal((await um(`select to_regprocedure('public.${f}') is not null v`)).v, true, `${f} continua existindo`);
  }
  /* Registros intactos. A contagem CRESCE de propria: as gravacoes acima geram auditoria em op_records,
     entao o que se verifica e que nada foi APAGADO e que os cadastros seguidos continuam lá. */
  assert.ok(Number((await um("select count(*)::int n from public.op_records")).n) >= registros, "nenhum registro apagado");
  for (const id of ["of-atend", "of-curso", "def-atend", "def-curso", "prof", "aula-1"]) {
    assert.equal(Number((await um("select count(*)::int n from public.op_records where id = $1", [id])).n), 1, `${id} preservado`);
  }
  assert.ok(Number((await um("select count(*)::int n from public.appointment_service_prices")).n) >= precos);
  assert.ok(Number((await um("select count(*)::int n from public.pay_offering_policies")).n) >= politicas);
  assert.equal(Number((await um("select amount_cents::int n from public.appointment_service_prices where offering_id='of-atend'")).n), 12345, "o preco do atendimento ficou como estava");
}));

/* Roda o arquivo de rollback dentro de um savepoint e devolve { recusou, msg }. */
async function tentarRollback(nome) {
  let recusou = false; let msg = "";
  await db.exec(`savepoint ${nome}`);
  try { await db.exec(semTransacao(readFileSync(ROLLBACK, "utf8"))); await db.exec(`release savepoint ${nome}`); }
  catch (e) { recusou = true; msg = String(e.message); await db.exec(`rollback to savepoint ${nome}`); }
  return { recusou, msg };
}

test("rollback RECUSA configuracao financeira AUSENTE (linha singleton inexistente), e preserva tudo", () => tx(async () => {
  await cenario();
  const registros = Number((await um("select count(*)::int n from public.op_records")).n);
  await db.exec("delete from public.pay_runtime_settings where singleton");
  assert.equal(Number((await um("select count(*)::int n from public.pay_runtime_settings")).n), 0, "linha removida");
  /* Prova de que a guarda ANTERIOR era enganada: sem a linha, pay_charges_enabled() devolve false
     (COALESCE), isto e, "ausente" se passava por "desligada" e o rollback seria PERMITIDO. */
  assert.equal((await um("select public.pay_charges_enabled() v")).v, false, "a funcao mascara a ausencia");
  const r = await tentarRollback("s1");
  assert.equal(r.recusou, true, "sem a linha nao ha como saber: nao reverte");
  assert.match(r.msg, /configuracao financeira ausente|singleton/i);
  /* Nada mudou: as definicoes novas continuam e nenhum registro foi tocado. */
  const lista = await comoOwner("select public.admin_list_appointment_service_prices() v");
  assert.deepEqual(lista.v.map((x) => x.offering_id), ["of-atend"], "a lista nova foi preservada");
  assert.equal((await um("select to_regprocedure('public.pay_offering_is_appointment(text)') is not null v")).v, true, "o helper continua");
  assert.equal(Number((await um("select count(*)::int n from public.op_records")).n), registros, "nenhum registro tocado");
}));

test("rollback RECUSA com a tabela pay_runtime_settings ausente", () => tx(async () => {
  await cenario();
  await db.exec("drop table public.pay_runtime_settings cascade");
  const r = await tentarRollback("s2");
  assert.equal(r.recusou, true, "sem a tabela de configuracao nao reverte");
  assert.match(r.msg, /pay_runtime_settings ausente|nao foi possivel determinar/i);
  assert.equal((await um("select to_regprocedure('public.pay_offering_is_appointment(text)') is not null v")).v, true, "o helper continua");
}));

test("rollback RECUSA charges_enabled indeterminado (nulo)", () => tx(async () => {
  await cenario();
  /* A coluna nasce NOT NULL; se alguem a afrouxar e gravar nulo, o estado e indeterminado e para. */
  await db.exec("alter table public.pay_runtime_settings alter column charges_enabled drop not null");
  await db.exec("update public.pay_runtime_settings set charges_enabled = null where singleton");
  const r = await tentarRollback("s3");
  assert.equal(r.recusou, true, "nulo e indeterminado: nao reverte");
  assert.match(r.msg, /indeterminado/i);
}));

test("rollback toma o bloqueio de LINHA do PAY-13 (FOR UPDATE), nao um advisory proprio", () => {
  const sql = readFileSync(ROLLBACK, "utf8");
  assert.match(sql, /pg_advisory_xact_lock\(8713001\)/, "mesma chave advisory que o PAY-13 usa");
  assert.match(sql, /from public\.pay_runtime_settings s where s\.singleton for update/i, "bloqueio da linha singleton");
  assert.doesNotMatch(sql, /hashtextextended\('pay-runtime-settings'/, "a chave inventada, que nada mais toma, saiu");
  assert.doesNotMatch(sql, /execute 'select public\.pay_charges_enabled\(\)'/, "nao le pela funcao com COALESCE");
});

test("rollback devolve os textos anteriores e nao toca dados", () => tx(async () => {
  await cenario();
  const antes = Number((await um("select count(*)::int n from public.op_records")).n);
  await db.exec(semTransacao(readFileSync(ROLLBACK, "utf8")));
  const r = await comoOwner("select public.admin_list_appointment_service_prices() v");
  assert.ok(r.v.some((x) => x.offering_id === "of-curso"), "revertido, o vazamento volta (comportamento anterior)");
  const c = await comoOwner("select public.admin_list_course_pix() v");
  assert.equal(c.v.policies[0].blocker, undefined, "revertido, a lista volta sem motivo");
  assert.equal(Number((await um("select count(*)::int n from public.op_records")).n), antes, "nenhum dado alterado");
  assert.equal((await um("select to_regprocedure('public.pay_offering_is_appointment(text)') is null v")).v, true, "o helper sai");
  const volta = await comoOwner("select public.admin_set_appointment_service_price('of-curso', 15000, true) v");
  assert.equal(volta.v.amount_cents, 15000, "revertido, a gravacao volta a aceitar curso (comportamento anterior)");
}));
