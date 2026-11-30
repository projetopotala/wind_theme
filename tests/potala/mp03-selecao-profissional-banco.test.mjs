import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/*
 * MP-03 contra o BANCO REAL (todas as migrations; so auth/storage simulados): list_appointment_selection mostra ao cliente
 * somente profissionais expressamente autorizados (regra MP-02) e o preco oficial ativo, sem alterar nada.
 */
const DIR = new URL("../../supabase/migrations/", import.meta.url);
const MIGRACAO = new URL("../../supabase/migrations/202611300003_mp03_selecao_profissional_atendimento.sql", import.meta.url);
const ROLLBACK = new URL("../../supabase/rollbacks/202611300003_rollback_mp03_selecao_profissional_atendimento.sql", import.meta.url);
const U = {
  OWNER: "00000000-0000-0000-0000-0000000000f1", ADMIN: "00000000-0000-0000-0000-0000000000f2",
  CLIENT: "00000000-0000-0000-0000-0000000000a1", PROFU: "00000000-0000-0000-0000-0000000000c1",
};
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
for (const [id, name] of [[U.OWNER, "Owner"], [U.ADMIN, "Admin"], [U.CLIENT, "Cliente"], [U.PROFU, "Prof"]])
  await db.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,jsonb_build_object('full_name',$3::text))", [id, `${name.toLowerCase()}@mp03.test`, name]);
await db.query("insert into public.users(id,role,name,email,active) values ($1,'owner','Owner','owner@mp03.test',true),($2,'admin','Admin','admin@mp03.test',true)", [U.OWNER, U.ADMIN]);
after(async () => db.close());

async function tx(fn) { await db.exec("begin"); try { return await fn(); } finally { await db.exec("rollback"); } }
async function as(uid, sql, params = [], role = "authenticated") {
  await db.exec("savepoint q");
  try {
    await db.exec(`set local role ${role}`);
    await db.query("select set_config('test.uid',$1,true)", [uid ?? ""]);
    const r = await db.query(sql, params);
    await db.exec("reset role"); await db.query("select set_config('test.uid','',true)"); await db.exec("release savepoint q");
    return { ok: true, rows: r.rows };
  } catch (e) {
    await db.exec("rollback to savepoint q"); await db.exec("reset role"); await db.query("select set_config('test.uid','',true)");
    return { ok: false, code: e.code, message: String(e.message) };
  }
}
const um = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const n = async (sql, params = []) => Number((await um(`select count(*)::int n from (${sql}) t`, params)).n);
const futuro = (dias, horas = 0) => new Date(Date.now() + dias * 864e5 + horas * 36e5).toISOString();

const DEF = "mp3-def-meditacao", DEFC = "mp3-def-curso";
const P = (i) => `mp3-prof-${i}`;
async function perfil(id, { active = true, published = true, roles = ["professional"], nome = id } = {}) {
  await db.query("insert into public.op_records(collection,id,document) values('profiles',$1::text,jsonb_build_object('id',$1::text,'display_name',$5::text,'active',$2::boolean,'published',$3::boolean,'roles',$4::jsonb))", [id, active, published, JSON.stringify(roles), nome]);
}
async function definicao(id, kind = "appointment") {
  await db.query("insert into public.op_records(collection,id,document) values('activity_definitions',$1::text,jsonb_build_object('id',$1::text,'title',$1::text,'kind',$2::text))", [id, kind]);
}
async function oferta(id, { fixo = null, def = DEF, active, priceText } = {}) {
  const doc = { id, title: id, definition_id: def, mode: "online", capacity: 1 };
  if (fixo) doc.professional_id = fixo;
  if (active !== undefined) doc.active = active;
  if (priceText) doc.price_text = priceText;
  await db.query("insert into public.op_records(collection,id,document) values('activity_offerings',$1::text,$2::jsonb)", [id, JSON.stringify(doc)]);
}
async function vinculo(off, prof, active = true) {
  await db.query("insert into public.op_records(collection,id,document) values('offering_professionals',$1::text,jsonb_build_object('id',$1::text,'offering_id',$2::text,'professional_id',$3::text,'active',$4::boolean))", [`l-${off}-${prof}`, off, prof, active]);
}
const criarHorario = (uid, off, prof, dias = 5, horas = 0) => as(uid, "select public.create_appointment_slot($1::jsonb) r",
  [JSON.stringify({ offering_id: off, professional_profile_id: prof, starts_at: futuro(dias, horas), ends_at: futuro(dias, horas + 1), room_id: null })]);
const selecao = async (uid = U.CLIENT) => {
  const r = await as(uid, "select public.list_appointment_selection() r");
  assert.equal(r.ok, true, r.message);
  return r.rows[0].r;
};
const daOferta = (lista, id) => lista.find((item) => item.offering_id === id);
const nomes = (item) => item.professionals.map((p) => p.name);

test("migration: so uma funcao de leitura; sem dados, preco, Pix ou cron; grants e search_path; rollback a remove", () => {
  const sql = readFileSync(MIGRACAO, "utf8").replace(/--.*$/gm, "");
  assert.equal((sql.match(/create\s+(or\s+replace\s+)?function/gi) || []).length, 1, "cria uma unica funcao");
  assert.ok(!/\b(alter\s+table|drop\s+|delete\s+from|insert\s+into|update\s+public|truncate|cron\.|pay_runtime_settings|pay_offering_policies|create\s+table|create\s+trigger|create\s+policy|create\s+extension)\b/i.test(sql), "nao escreve nem altera nada");
  assert.match(sql, /security definer\s+set search_path = ''/i);
  assert.match(sql, /revoke all on function public\.list_appointment_selection\(\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.list_appointment_selection\(\) to authenticated/);
  const roll = readFileSync(ROLLBACK, "utf8").replace(/--.*$/gm, "");
  assert.match(roll, /drop function if exists public\.list_appointment_selection\(\)/);
  assert.ok(!/\b(delete\s+from|truncate|update\s+public)\b/i.test(roll));
});

test("permissoes: anon e PUBLIC nao executam; sem sessao a lista e vazia; cliente autenticado executa", () => tx(async () => {
  const acl = await um("select p.proacl::text acl, p.prosecdef sd, p.proconfig cfg from pg_proc p where p.proname='list_appointment_selection'");
  assert.equal(acl.sd, true);
  assert.deepEqual(acl.cfg, ["search_path=\"\""]);
  assert.ok(!/(^|[{,])=X/.test(acl.acl), "PUBLIC sem EXECUTE");
  const anon = await as(null, "select public.list_appointment_selection() r", [], "anon");
  assert.equal(anon.ok, false); assert.equal(anon.code, "42501");
  const semSessao = await as(null, "select public.list_appointment_selection() r");
  assert.deepEqual(semSessao.rows[0].r, []);
  assert.equal((await as(U.CLIENT, "select public.list_appointment_selection() r")).ok, true);
}));

test("oferta com cinco profissionais: todos listados, ordenados, so id e nome (sem dado interno)", () => tx(async () => {
  await definicao(DEF);
  for (let i = 5; i >= 1; i--) await perfil(P(i), { nome: `Profissional ${i}` });
  await oferta("o-multi");
  for (let i = 1; i <= 5; i++) await vinculo("o-multi", P(i));
  const item = daOferta(await selecao(), "o-multi");
  assert.deepEqual(nomes(item), ["Profissional 1", "Profissional 2", "Profissional 3", "Profissional 4", "Profissional 5"]);
  for (const profissional of item.professionals) assert.deepEqual(Object.keys(profissional).sort(), ["id", "name"], "nenhum e-mail, telefone ou conta");
  assert.deepEqual(Object.keys(item).sort(), ["currency", "offering_id", "price_cents", "professionals"]);
}));

test("oferta legada: somente o profissional fixo, mesmo com vinculos extras (MP-02: nao ha uniao permissiva)", () => tx(async () => {
  await definicao(DEF);
  await perfil(P(1), { nome: "Fixo" }); await perfil(P(2), { nome: "Extra" });
  await oferta("o-legada", { fixo: P(1) });
  await vinculo("o-legada", P(2));
  assert.deepEqual(nomes(daOferta(await selecao(), "o-legada")), ["Fixo"]);
}));

test("nao lista vinculo revogado, perfil inativo, nao publicado, sem papel profissional nem sem nome", () => tx(async () => {
  await definicao(DEF);
  await perfil(P(1), { nome: "Valido" });
  await perfil(P(2), { nome: "Revogado" });
  await perfil(P(3), { nome: "Inativo", active: false });
  await perfil(P(4), { nome: "Rascunho", published: false });
  await perfil(P(5), { nome: "Perdeu o papel" });
  await perfil(P(6), { nome: "Sem nome depois" });
  await oferta("o-multi");
  await vinculo("o-multi", P(1)); await vinculo("o-multi", P(2), false); await vinculo("o-multi", P(3));
  await vinculo("o-multi", P(4)); await vinculo("o-multi", P(5)); await vinculo("o-multi", P(6));
  /* o vinculo so nasce com papel e perfil validos (MP-02); depois, perder o papel ou o nome tira a pessoa da lista */
  await db.query("update public.op_records set document = jsonb_set(document,'{roles}','[\"student\"]') where collection='profiles' and id=$1", [P(5)]);
  await db.query("update public.op_records set document = jsonb_set(document,'{display_name}','\"   \"') where collection='profiles' and id=$1", [P(6)]);
  assert.deepEqual(nomes(daOferta(await selecao(), "o-multi")), ["Valido"]);
}));

test("oferta desativada e oferta de curso nao aparecem; oferta sem profissional elegivel aparece com lista vazia", () => tx(async () => {
  await definicao(DEF); await definicao(DEFC, "course");
  await perfil(P(1));
  await oferta("o-off", { active: false }); await vinculo("o-off", P(1));
  await oferta("o-curso", { def: DEFC }); await vinculo("o-curso", P(1));
  await oferta("o-vazia");
  const lista = await selecao();
  assert.equal(daOferta(lista, "o-off"), undefined);
  assert.equal(daOferta(lista, "o-curso"), undefined);
  assert.deepEqual(daOferta(lista, "o-vazia").professionals, [], "a tela usa isto para impedir novos pedidos");
}));

test("preco: so o oficial ATIVO (appointment_service_prices); sem preco ou inativo vem nulo; price_text nunca vira valor", () => tx(async () => {
  await definicao(DEF);
  await perfil(P(1));
  await oferta("o-com", { fixo: P(1), priceText: "100R$" });
  await oferta("o-sem", { fixo: P(1) });
  await oferta("o-inativo", { fixo: P(1) });
  await db.query("insert into public.appointment_service_prices(offering_id, amount_cents, active) values ('o-com', 15000, true), ('o-inativo', 9900, false)");
  const lista = await selecao();
  assert.equal(daOferta(lista, "o-com").price_cents, 15000, "R$ 150,00 vem da tabela financeira, nao do texto 100R$");
  assert.equal(daOferta(lista, "o-com").currency, "BRL");
  assert.equal(daOferta(lista, "o-sem").price_cents, null);
  assert.equal(daOferta(lista, "o-sem").currency, null);
  assert.equal(daOferta(lista, "o-inativo").price_cents, null, "preco inativo nao e exibido");
  assert.equal((await as(U.CLIENT, "select count(*)::int n from public.appointment_service_prices")).ok, false, "a tabela continua inacessivel ao cliente");
}));

test("a propria conta profissional nao aparece como opcao (igual aos horarios)", () => tx(async () => {
  await definicao(DEF);
  await perfil(P(1), { nome: "Eu" }); await perfil(P(2), { nome: "Outra pessoa" });
  await oferta("o-multi"); await vinculo("o-multi", P(1)); await vinculo("o-multi", P(2));
  await db.query("insert into public.appointment_profile_accounts(user_id, profile_id, active) values ($1,$2,true)", [U.PROFU, P(1)]);
  assert.deepEqual(nomes(daOferta(await selecao(U.PROFU), "o-multi")), ["Outra pessoa"]);
  assert.deepEqual(nomes(daOferta(await selecao(U.CLIENT), "o-multi")), ["Eu", "Outra pessoa"]);
}));

test("horarios e selecao coerentes: profissional com e sem horario; troca de profissional; reserva e conflito; revogacao", () => tx(async () => {
  await definicao(DEF);
  await perfil(P(1), { nome: "Com horario" }); await perfil(P(2), { nome: "Outro com horario" }); await perfil(P(3), { nome: "Sem horario" });
  await oferta("o-multi"); await oferta("o-legada", { fixo: P(1) });
  await vinculo("o-multi", P(1)); await vinculo("o-multi", P(2)); await vinculo("o-multi", P(3));
  const a = await criarHorario(U.ADMIN, "o-multi", P(1), 5);
  const b = await criarHorario(U.ADMIN, "o-multi", P(2), 5);
  assert.equal(a.ok, true, a.message); assert.equal(b.ok, true, b.message);
  const slots = (await as(U.CLIENT, "select public.list_available_appointment_slots(null) r")).rows[0].r;
  const lista = await selecao();
  const ids = new Set(daOferta(lista, "o-multi").professionals.map((p) => p.id));
  for (const slot of slots) assert.ok(ids.has(slot.professional_profile_id), "todo horario oferecido e de profissional listado na selecao");
  assert.ok(ids.has(P(3)) && !slots.some((s) => s.professional_profile_id === P(3)), "profissional sem horario aparece na selecao e nao tem horario");
  assert.deepEqual(nomes(daOferta(lista, "o-legada")), ["Com horario"], "oferta legada preservada");

  const antes = { slots: await n("select 1 from public.appointment_slots"), registros: await n("select 1 from public.op_records"), pedidos: await n("select 1 from public.appointment_requests") };
  const pedido = await as(U.CLIENT, "select public.submit_appointment_slot_request($1::uuid,$2::uuid) r", ["bbbbbbbb-0000-4000-8000-000000000001", b.rows[0].r.id]);
  assert.equal(pedido.ok, true, pedido.message);
  const salvo = await um("select s.professional_profile_id p, r.offering_id o from public.appointment_requests r join public.appointment_slots s on s.id = r.appointment_slot_id where r.id=$1::uuid", [pedido.rows[0].r.id]);
  assert.equal(salvo.p, P(2), "o pedido guarda o profissional do horario escolhido, sem substituicao silenciosa");
  assert.equal(salvo.o, "o-multi");
  const concorrente = await as(U.CLIENT, "select public.submit_appointment_slot_request($1::uuid,$2::uuid) r", ["bbbbbbbb-0000-4000-8000-000000000002", b.rows[0].r.id]);
  assert.equal(concorrente.ok, false); assert.equal(concorrente.code, "PT409", "horario ocupado e recusado");
  assert.equal(antes.slots, await n("select 1 from public.appointment_slots"), "selecao nao cria horarios");
  assert.equal(antes.registros, await n("select 1 from public.op_records"), "selecao nao altera registros");
  assert.equal(antes.pedidos + 1, await n("select 1 from public.appointment_requests"), "apenas o pedido solicitado foi criado");

  /* o servidor revalida: depois de revogado o vinculo, o horario restante deixa de ser oferecido e e recusado */
  await db.query("update public.op_records set document = jsonb_set(document,'{active}','false') where collection='offering_professionals' and id='l-o-multi-mp3-prof-1'");
  const semAcesso = await as(U.CLIENT, "select public.submit_appointment_slot_request($1::uuid,$2::uuid) r", ["bbbbbbbb-0000-4000-8000-000000000003", a.rows[0].r.id]);
  assert.equal(semAcesso.ok, false); assert.equal(semAcesso.code, "22023");
  const depois = await selecao();
  assert.ok(!daOferta(depois, "o-multi").professionals.some((p) => p.id === P(1)), "vinculo revogado some da selecao");
}));
