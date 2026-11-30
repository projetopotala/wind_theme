import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/*
 * MP-02 contra o BANCO REAL (todas as migrations; so auth/storage simulados): varios profissionais por oferta de
 * atendimento sem quebrar a oferta legada (profissional fixo), sem abrir Pix e sem converter nada sozinho.
 */
const DIR = new URL("../../supabase/migrations/", import.meta.url);
const MIGRACAO = new URL("../../supabase/migrations/202611300002_mp02_associacao_multiprofissional.sql", import.meta.url);
const ROLLBACK = new URL("../../supabase/rollbacks/202611300002_rollback_mp02_associacao_multiprofissional.sql", import.meta.url);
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
  await db.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,jsonb_build_object('full_name',$3::text))", [id, `${name.toLowerCase()}@mp02.test`, name]);
await db.query("insert into public.users(id,role,name,email,active) values ($1,'owner','Owner','owner@mp02.test',true),($2,'admin','Admin','admin@mp02.test',true)", [U.OWNER, U.ADMIN]);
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
/* Como superusuario (manutencao): captura o erro sem derrubar a transacao do teste. */
async function falha(sql, params = []) {
  await db.exec("savepoint f");
  try { await db.query(sql, params); await db.exec("release savepoint f"); return null; }
  catch (e) { await db.exec("rollback to savepoint f"); return { code: e.code, message: String(e.message) }; }
}
async function falhaExec(sql) {
  await db.exec("savepoint f");
  try { await db.exec(sql); await db.exec("release savepoint f"); return null; }
  catch (e) { await db.exec("rollback to savepoint f"); return { code: e.code, message: String(e.message) }; }
}
const um = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const n = async (sql, params = []) => Number((await um(`select count(*)::int n from (${sql}) t`, params)).n);
const autorizado = async (off, prof, pub = true) => (await um("select public.appointment_professional_authorized($1,$2,$3) a", [off, prof, pub])).a;
const futuro = (dias, horas = 0) => new Date(Date.now() + dias * 864e5 + horas * 36e5).toISOString();

const DEF = "mp-def-meditacao", DEFC = "mp-def-curso";
const P = (i) => `mp-prof-${i}`;
async function perfil(id, { active = true, published = true, roles = ["professional"] } = {}) {
  await db.query("insert into public.op_records(collection,id,document) values('profiles',$1::text,jsonb_build_object('id',$1::text,'display_name',$1::text,'active',$2::boolean,'published',$3::boolean,'roles',$4::jsonb))", [id, active, published, JSON.stringify(roles)]);
}
async function definicao(id, kind = "appointment") {
  await db.query("insert into public.op_records(collection,id,document) values('activity_definitions',$1::text,jsonb_build_object('id',$1::text,'title',$1::text,'kind',$2::text))", [id, kind]);
}
async function oferta(id, { fixo = null, def = DEF, active } = {}) {
  const doc = { id, title: id, definition_id: def, mode: "online", capacity: 1 };
  if (fixo) doc.professional_id = fixo;
  if (active !== undefined) doc.active = active;
  await db.query("insert into public.op_records(collection,id,document) values('activity_offerings',$1::text,$2::jsonb)", [id, JSON.stringify(doc)]);
}
async function vinculo(off, prof, active = true) {
  await db.query("insert into public.op_records(collection,id,document) values('offering_professionals',$1::text,jsonb_build_object('id',$1::text,'offering_id',$2::text,'professional_id',$3::text,'active',$4::boolean))", [`l-${off}-${prof}`, off, prof, active]);
}
async function opApply(uid, acao, changes) {
  const rev = (await um("select revision from public.op_meta where id=1")).revision;
  return as(uid, "select public.op_apply($1::bigint,$2,$3,'{}'::jsonb,'{}'::jsonb,$4::jsonb) r", [rev, `k-${Math.random()}`, acao, JSON.stringify(changes)]);
}
const link = (off, prof, extra = {}) => ({ id: `l-${off}-${prof}`, offering_id: off, professional_id: prof, active: true, ...extra });
const criarHorario = (uid, off, prof, dias = 5, horas = 0) => as(uid, "select public.create_appointment_slot($1::jsonb) r",
  [JSON.stringify({ offering_id: off, professional_profile_id: prof, starts_at: futuro(dias, horas), ends_at: futuro(dias, horas + 1), room_id: null })]);

test("a migration so cria guardas e a regra: sem dados, sem preco, sem Pix, sem cron; rollback cobre tudo", () => {
  const sql = readFileSync(MIGRACAO, "utf8").replace(/--.*$/gm, "");
  assert.ok(!/\b(alter\s+table|drop\s+table|delete\s+from|cron\.|pay_runtime_settings|appointment_service_prices|pay_offering_policies|btree_gist|create\s+extension)\b/i.test(sql));
  assert.ok(!/security definer(?![^;]*set search_path (=|to) '')/i.test(sql.replace(/security definer\s+set search_path (=|to) ''/gi, "")), "toda funcao privilegiada fixa o search_path");
  const roll = readFileSync(ROLLBACK, "utf8").replace(/--.*$/gm, "");
  for (const objeto of ["appointment_payment_professional_guard", "appointment_schedule_professional_guard", "appointment_offering_open_check", "appointment_offering_professional_guard_delete", "appointment_offering_professional_guard", "offering_professionals_par_uidx", "appointment_request_professional_retained", "appointment_professional_authorized"])
    assert.match(roll, new RegExp(objeto), `rollback remove ${objeto}`);
  assert.ok(!/\b(delete\s+from|truncate|update\s+public\.op_records)\b/i.test(roll), "rollback nao apaga dados");
});

test("oferta multiprofissional: cinco profissionais autorizados, o sexto e quem nao tem vinculo nao", () => tx(async () => {
  await definicao(DEF);
  for (let i = 1; i <= 6; i++) await perfil(P(i));
  await oferta("o-multi");
  for (let i = 1; i <= 5; i++) await vinculo("o-multi", P(i));
  for (let i = 1; i <= 5; i++) assert.equal(await autorizado("o-multi", P(i)), true, `profissional ${i}`);
  assert.equal(await autorizado("o-multi", P(6)), false, "sem vinculo nao ha autorizacao, mesmo ativo e publicado");
  assert.equal(await autorizado("o-multi", null), false);
  assert.equal(await autorizado("o-inexistente", P(1)), false);
}));

test("um profissional atua em varias ofertas; vinculo inativo, perfil inativo/nao publicado e oferta desativada recusam", () => tx(async () => {
  await definicao(DEF); await definicao(DEFC, "course");
  await perfil(P(1)); await perfil(P(2), { active: false }); await perfil(P(3), { published: false }); await perfil(P(4), { roles: ["client"] });
  await oferta("o-a"); await oferta("o-b"); await oferta("o-off", { active: false }); await oferta("o-curso", { def: DEFC }); await oferta("o-vazia");
  for (const o of ["o-a", "o-b", "o-off", "o-curso"]) await vinculo(o, P(1));
  await vinculo("o-a", P(2)); await vinculo("o-a", P(3));
  const semPapel = await falha("insert into public.op_records(collection,id,document) values('offering_professionals','l-cli',jsonb_build_object('id','l-cli','offering_id','o-a','professional_id',$1::text,'active',true))", [P(4)]);
  assert.ok(semPapel && semPapel.code === "22023", "nem vinculo se cria para quem nao tem papel de profissional");
  assert.equal(await autorizado("o-a", P(1)), true); assert.equal(await autorizado("o-b", P(1)), true);
  assert.equal(await autorizado("o-a", P(2)), false, "perfil inativo");
  assert.equal(await autorizado("o-a", P(3)), false, "nao publicado exigido");
  assert.equal(await autorizado("o-a", P(3), false), true, "caminho que nao exige publicacao (confirmacao)");
  assert.equal(await autorizado("o-a", P(4)), false, "sem papel de profissional");
  assert.equal(await autorizado("o-a", P(4), false), false);
  assert.equal(await autorizado("o-off", P(1)), false, "oferta desativada");
  assert.equal(await autorizado("o-curso", P(1)), false, "oferta que nao e de atendimento");
  assert.equal(await autorizado("o-vazia", P(1)), false, "oferta sem ninguem autorizado");
  await db.query("update public.op_records set document = document || '{\"active\":false}' where collection='offering_professionals' and id='l-o-a-mp-prof-1'");
  assert.equal(await autorizado("o-a", P(1)), false, "vinculo inativo");
  assert.equal(await autorizado("o-b", P(1)), true, "o outro vinculo do mesmo profissional segue valendo");
}));

test("oferta legada: so o profissional fixo; vinculos adicionais nao ampliam a oferta", () => tx(async () => {
  await definicao(DEF);
  await perfil(P(1)); await perfil(P(2)); await perfil(P(3));
  await oferta("o-legada", { fixo: P(1) });
  assert.equal(await autorizado("o-legada", P(1)), true, "o fixo continua autorizado sem vinculo algum");
  assert.equal(await autorizado("o-legada", P(2)), false, "outro profissional ativo nao assume a oferta");
  await vinculo("o-legada", P(2));
  assert.equal(await autorizado("o-legada", P(2)), false, "vinculo adicional nao converte nem amplia a oferta legada");
  await db.query("update public.op_records set document = document || '{\"active\":false}' where collection='offering_professionals' and id='l-o-legada-mp-prof-2'");
  assert.equal(await autorizado("o-legada", P(1)), true);
}));

test("so o Owner cria/ativa vinculo de atendimento; par duplicado, par alterado e exclusao sao recusados", () => tx(async () => {
  await definicao(DEF); await definicao(DEFC, "course");
  await perfil(P(1)); await perfil(P(2)); await perfil("mp-cliente", { roles: ["client"] });
  await oferta("o-multi"); await oferta("o-curso", { def: DEFC });
  const admin = await opApply(U.ADMIN, "offering_professional.save", [{ table: "offering_professionals", id: "l1", after: link("o-multi", P(1), { id: "l1" }) }]);
  assert.equal(admin.ok, false); assert.equal(admin.code, "42501");
  const cliente = await opApply(U.CLIENT, "offering_professional.save", [{ table: "offering_professionals", id: "l1", after: link("o-multi", P(1), { id: "l1" }) }]);
  assert.equal(cliente.ok, false);
  assert.equal(await n("select 1 from public.op_records where collection='offering_professionals'"), 0, "nada foi gravado");
  const semPapel = await opApply(U.OWNER, "offering_professional.save", [{ table: "offering_professionals", id: "lx", after: link("o-multi", "mp-cliente", { id: "lx" }) }]);
  assert.equal(semPapel.ok, false); assert.equal(semPapel.code, "22023");
  const dono = await opApply(U.OWNER, "offering_professional.save", [{ table: "offering_professionals", id: "l1", after: link("o-multi", P(1), { id: "l1" }) }]);
  assert.equal(dono.ok, true, dono.message);
  assert.equal(await autorizado("o-multi", P(1)), true);
  const duplicado = await opApply(U.OWNER, "offering_professional.save", [{ table: "offering_professionals", id: "l2", after: link("o-multi", P(1), { id: "l2" }) }]);
  assert.equal(duplicado.ok, false); assert.equal(duplicado.code, "23505", "mesmo par nao se repete");
  const troca = await opApply(U.OWNER, "offering_professional.save", [{ table: "offering_professionals", id: "l1", after: link("o-multi", P(2), { id: "l1" }) }]);
  assert.equal(troca.ok, false); assert.equal(troca.code, "23514", "o par e imutavel");
  const apagar = await opApply(U.OWNER, "offering_professional.save", [{ table: "offering_professionals", id: "l1", after: null }]);
  assert.equal(apagar.ok, false); assert.equal(apagar.code, "23503", "historico nao se apaga");
  const adminRetira = await opApply(U.ADMIN, "offering_professional.save", [{ table: "offering_professionals", id: "l1", after: link("o-multi", P(1), { id: "l1", active: false }) }]);
  assert.equal(adminRetira.ok, false); assert.equal(adminRetira.code, "42501");
  const retira = await opApply(U.OWNER, "offering_professional.save", [{ table: "offering_professionals", id: "l1", after: link("o-multi", P(1), { id: "l1", active: false }) }]);
  assert.equal(retira.ok, true, retira.message);
  assert.equal(await autorizado("o-multi", P(1)), false, "revogar bloqueia");
  assert.equal(await n("select 1 from public.op_records where collection='offering_professionals' and id='l1'"), 1, "registro preservado");
  const curso = await opApply(U.ADMIN, "offering_professional.save", [{ table: "offering_professionals", id: "lc", after: link("o-curso", P(1), { id: "lc" }) }]);
  assert.equal(curso.ok, true, "vinculo de curso segue como antes (fora do escopo da MP-02)");
}));

test("trocar o profissional fixo ou o tipo da oferta exige o Owner (sem contorno indireto)", () => tx(async () => {
  await definicao(DEF); await definicao(DEFC, "course");
  await perfil(P(1)); await perfil(P(2));
  await oferta("o-legada", { fixo: P(1) });
  const doc = (await um("select document from public.op_records where collection='activity_offerings' and id='o-legada'")).document;
  const admin = await opApply(U.ADMIN, "offering.save", [{ table: "activity_offerings", id: "o-legada", after: { ...doc, professional_id: P(2) } }]);
  assert.equal(admin.ok, false); assert.equal(admin.code, "42501");
  const tipo = await opApply(U.ADMIN, "offering.save", [{ table: "activity_offerings", id: "o-legada", after: { ...doc, definition_id: DEFC } }]);
  assert.equal(tipo.ok, false); assert.equal(tipo.code, "42501");
  const edicao = await opApply(U.ADMIN, "offering.save", [{ table: "activity_offerings", id: "o-legada", after: { ...doc, summary: "texto" } }]);
  assert.equal(edicao.ok, true, "edicao comum segue livre");
  assert.equal(await autorizado("o-legada", P(2)), false);
  const dono = await opApply(U.OWNER, "offering.save", [{ table: "activity_offerings", id: "o-legada", after: { ...doc, professional_id: P(2) } }]);
  assert.equal(dono.ok, true, dono.message);
  assert.equal(await autorizado("o-legada", P(2)), true); assert.equal(await autorizado("o-legada", P(1)), false);
}));

test("legado -> multiprofissional: exige vinculo valido ao final da transacao; com o vinculo, passa", () => tx(async () => {
  await definicao(DEF);
  await perfil(P(1)); await perfil(P(2));
  await oferta("o-legada", { fixo: P(1) });
  const abrir = "update public.op_records set document = document - 'professional_id' where collection='activity_offerings' and id='o-legada'; set constraints appointment_offering_open_check immediate;";
  const sem = await falhaExec(abrir);
  assert.ok(sem && sem.code === "PT422", `sem vinculo a oferta nao abre: ${sem?.message}`);
  assert.equal(await autorizado("o-legada", P(1)), true, "a recusa desfez a operacao: oferta segue legada");
  await vinculo("o-legada", P(1)); await vinculo("o-legada", P(2));
  assert.equal(await falhaExec(abrir), null, "com vinculos validos passa");
  assert.equal(await autorizado("o-legada", P(1)), true); assert.equal(await autorizado("o-legada", P(2)), true);
}));

test("agenda: dois profissionais na mesma oferta; horario nao autorizado e recusado; revogar bloqueia novas reservas", () => tx(async () => {
  await definicao(DEF);
  await perfil(P(1)); await perfil(P(2)); await perfil(P(3));
  await oferta("o-multi"); await oferta("o-legada", { fixo: P(1) }); await oferta("o-outra");
  await vinculo("o-multi", P(1)); await vinculo("o-multi", P(2)); await vinculo("o-outra", P(1));
  const a = await criarHorario(U.ADMIN, "o-multi", P(1), 5);
  const b = await criarHorario(U.ADMIN, "o-multi", P(2), 5);
  assert.equal(a.ok, true, a.message); assert.equal(b.ok, true, b.message);
  const nao = await criarHorario(U.ADMIN, "o-multi", P(3), 5);
  assert.equal(nao.ok, false); assert.equal(nao.code, "22023"); assert.match(nao.message, /incompat/i);
  const outroNaLegada = await criarHorario(U.ADMIN, "o-legada", P(2), 5);
  assert.equal(outroNaLegada.ok, false, "legada recusa quem nao e o fixo");
  const fixo = await criarHorario(U.ADMIN, "o-legada", P(1), 6);
  assert.equal(fixo.ok, true, fixo.message);
  const sobreposto = await criarHorario(U.ADMIN, "o-outra", P(1), 5);
  assert.equal(sobreposto.ok, false); assert.equal(sobreposto.code, "PT409", "mesmo profissional nao fica em dois servicos ao mesmo tempo");
  const cliente = await criarHorario(U.CLIENT, "o-multi", P(1), 8);
  assert.equal(cliente.ok, false); assert.equal(cliente.code, "42501", "cliente nao cria horario");
  const lista = await as(U.CLIENT, "select public.list_available_appointment_slots('o-multi') r");
  assert.equal(lista.rows[0].r.length, 2, "cliente ve os dois profissionais");
  const pedido = await as(U.CLIENT, "select public.submit_appointment_slot_request($1::uuid,$2::uuid) r", ["aaaaaaaa-0000-4000-8000-000000000001", a.rows[0].r.id]);
  assert.equal(pedido.ok, true, pedido.message);
  const repetido = await as(U.CLIENT, "select public.submit_appointment_slot_request($1::uuid,$2::uuid) r", ["aaaaaaaa-0000-4000-8000-000000000002", a.rows[0].r.id]);
  assert.equal(repetido.ok, false); assert.equal(repetido.code, "PT409", "reserva duplicada");
  const revogar = await opApply(U.OWNER, "offering_professional.save", [{ table: "offering_professionals", id: "l-o-multi-mp-prof-2", after: link("o-multi", P(2), { id: "l-o-multi-mp-prof-2", active: false }) }]);
  assert.equal(revogar.ok, true, revogar.message);
  const lista2 = await as(U.CLIENT, "select public.list_available_appointment_slots('o-multi') r");
  assert.equal(lista2.rows[0].r.length, 0, "horario do profissional revogado some (o outro esta reservado)");
  const barrado = await as(U.CLIENT, "select public.submit_appointment_slot_request($1::uuid,$2::uuid) r", ["aaaaaaaa-0000-4000-8000-000000000003", b.rows[0].r.id]);
  assert.equal(barrado.ok, false); assert.equal(barrado.code, "22023", "solicitar horario de profissional sem vinculo vigente");
  assert.equal(await n("select 1 from public.appointment_slots where id=$1 and status='held'", [a.rows[0].r.id]), 1, "reserva anterior preservada");
  assert.equal(await n("select 1 from public.appointment_slots where id=$1 and status='available'", [b.rows[0].r.id]), 1, "horario revogado permanece (historico), so deixa de ser oferecido");
}));

test("consulta confirmada: trocar oferta/profissional exige autorizacao; consultas antigas continuam editaveis", () => tx(async () => {
  await definicao(DEF);
  await perfil(P(1)); await perfil(P(2));
  await oferta("o-multi"); await vinculo("o-multi", P(1));
  const item = (id, prof) => JSON.stringify({ id, kind: "appointment", origin: "appointment_request", mode: "online", offering_id: "o-multi", professional_id: prof, status: "booked", starts_at: futuro(9), ends_at: futuro(9, 1) });
  const ruim = await falha("insert into public.op_records(collection,id,document) values('schedule_items','s-ruim',$1::jsonb)", [item("s-ruim", P(2))]);
  assert.ok(ruim && ruim.code === "22023" && /nao autorizado/i.test(ruim.message), ruim?.message);
  assert.equal(await falha("insert into public.op_records(collection,id,document) values('schedule_items','s-ok',$1::jsonb)", [item("s-ok", P(1))]), null);
  const outraOrigem = JSON.stringify({ id: "s-manual", kind: "appointment", origin: "manual", mode: "online", offering_id: "o-multi", professional_id: P(2), status: "booked", starts_at: futuro(9), ends_at: futuro(9, 1) });
  assert.equal(await falha("insert into public.op_records(collection,id,document) values('schedule_items','s-manual',$1::jsonb)", [outraOrigem]), null, "agenda manual fora do escopo");
  const troca = await falha("update public.op_records set document = jsonb_set(document,'{professional_id}','\"mp-prof-2\"') where collection='schedule_items' and id='s-ok'");
  assert.ok(troca && troca.code === "22023", "reatribuir a consulta a profissional nao autorizado");
  await db.query("update public.op_records set document = document || '{\"active\":false}' where collection='offering_professionals'");
  assert.equal(await falha("update public.op_records set document = jsonb_set(document,'{status}','\"cancelled\"') where collection='schedule_items' and id='s-ok'"), null, "consulta antiga permanece editavel/cancelavel mesmo apos revogar");
}));

test("pagamento: profissional sem autorizacao nao origina cobranca nova; Pix segue fechado", () => tx(async () => {
  await definicao(DEF);
  await perfil(P(1)); await perfil(P(2));
  await oferta("o-multi"); await vinculo("o-multi", P(1));
  assert.equal((await um("select charges_enabled from public.pay_runtime_settings")).charges_enabled, false);
  const req = (await um(`insert into public.appointment_requests(idempotency_key,service,modality,requester_name,contact_type,contact,preferred_date,preferred_period,requester_user_id,offering_id)
    values(gen_random_uuid(),'Atendimento','online','Cliente','email','x@y.test',current_date+3,'tarde',null,'o-multi') returning id`)).id;
  const slot = (await um(`insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,status,held_by_request_id,created_by)
    values('o-multi',$2,now()+interval '3 days',now()+interval '3 days 1 hour','held',$1,$3) returning id`, [req, P(2), U.OWNER])).id;
  await db.query("update public.appointment_requests set appointment_slot_id=$1 where id=$2", [slot, req]);
  const cobranca = () => falha(`insert into public.appointment_payments(request_id,client_id,offering_id,idempotency_key,external_reference,amount_cents,currency,due_date,hold_expires_at)
    values($1,$2,'o-multi',gen_random_uuid(),'appointment:'||gen_random_uuid()::text,15000,'BRL',current_date+1,now()+interval '30 minutes')`, [req, U.CLIENT]);
  const bloqueada = await cobranca();
  assert.ok(bloqueada && bloqueada.code === "PT503" && /Profissional sem autorizacao vigente/i.test(bloqueada.message), bloqueada?.message);
  assert.equal(await n("select 1 from public.appointment_payments"), 0);
  await db.query("update public.appointment_slots set professional_profile_id=$1 where id=$2", [P(1), slot]);
  const liberada = await cobranca();
  assert.ok(!liberada || !/autorizacao vigente/i.test(liberada.message), "com profissional autorizado a guarda nao interfere (outras guardas PAY seguem valendo)");
  assert.equal((await um("select charges_enabled from public.pay_runtime_settings")).charges_enabled, false, "Pix segue fechado");
}));

/* ===== Revisao da PR #129: obrigacoes anteriores a revogacao e conversao legada ===== */
const svc = (sql, params = []) => as(null, sql, params, "service_role");
let evN = 0;
const prov = (pay) => `pay_${pay.id.slice(0, 8)}`;
async function evento(pay, ev) {
  const r = await svc("select public.pay_apply_webhook_event($1,$2,$3,$4,$5,$6,$7,$8,$9) as v",
    [`evt_mp02_${++evN}`, ev, "2026-11-25 10:00:00", prov(pay), pay.external_reference, 15000, null, "X", "PIX"]);
  assert.equal(r.ok, true, r.message);
  return r.rows[0].v.resultado;
}
/* Conversao em uma unica chamada de op_apply; a checagem deferida (fim da transacao) e forcada aqui porque o teste roda dentro de uma transacao maior. */
async function converter(changes, acao = "offering.save") {
  await db.exec("savepoint cv");
  const r = await opApply(U.OWNER, acao, changes);
  if (!r.ok) { await db.exec("rollback to savepoint cv"); return r; }
  const e = await falhaExec("set constraints appointment_offering_open_check immediate");
  if (e) { await db.exec("rollback to savepoint cv"); return { ok: false, code: e.code, message: e.message }; }
  await db.exec("set constraints appointment_offering_open_check deferred"); await db.exec("release savepoint cv");
  return r;
}
const revogarVinculo = (off, prof) => opApply(U.OWNER, "offering_professional.save",
  [{ table: "offering_professionals", id: `l-${off}-${prof}`, after: link(off, prof, { id: `l-${off}-${prof}`, active: false }) }]);

/* Cliente com pedido que segura o horario de `prof` (e, opcionalmente, cobranca ja registrada e paga). */
async function pedidoReservado(off, prof, { cobranca = false, chave = 1 } = {}) {
  if (!(await n("select 1 from public.op_records where collection='profiles' and id=$1", [U.CLIENT])))
    await perfil(U.CLIENT, { roles: ["client"], published: false });
  const req = (await um(`insert into public.appointment_requests(idempotency_key,service,modality,requester_name,contact_type,contact,preferred_date,preferred_period,requester_user_id,offering_id)
    values(gen_random_uuid(),'Atendimento','online','Cliente','email','x@y.test',current_date+3,'tarde',null,$1) returning id`, [off])).id;
  const slot = (await um(`insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,status,held_by_request_id,created_by)
    values($1,$2,now()+interval '3 days'+($4::int * interval '2 hours'),now()+interval '3 days 1 hour'+($4::int * interval '2 hours'),'held',$3,$5) returning id`, [off, prof, req, chave, U.OWNER])).id;
  await db.query("update public.appointment_requests set appointment_slot_id=$1 where id=$2", [slot, req]);
  let pay = null;
  if (cobranca) {
    await db.exec("alter table public.appointment_payments disable trigger appointment_payments_insert_guard"); // piloto/PAY-02: fora do escopo; revertido com a transacao
    pay = (await um(`insert into public.appointment_payments(request_id,client_id,offering_id,idempotency_key,external_reference,amount_cents,currency,due_date,hold_expires_at)
      values($1,$2,$3,gen_random_uuid(),'appointment:'||gen_random_uuid()::text,15000,'BRL',current_date+1,now()+interval '30 minutes') returning *`, [req, U.CLIENT, off]));
    const reg = await svc("select public.pay_register_provider_charge($1,$2,null,null)", [pay.id, prov(pay)]);
    assert.equal(reg.ok, true, reg.message);
  }
  return { req, slot, pay };
}
const confirmar = (uid, req, prof, off, chave = "c1") => as(uid,
  `select public.confirm_appointment_request_reservation($1::uuid,(select updated_at from public.appointment_requests where id=$1::uuid),$2,$3::jsonb) r`,
  [req, `mp02-conf-${chave}-${Math.random()}`, JSON.stringify({ offering_id: off, professional_profile_id: prof, client_profile_id: U.CLIENT, starts_at: futuro(7), ends_at: futuro(7, 1) })]);

test("revogacao com pedido reservado e sem cobranca: Owner conclui e cancela; admin comum, novos pedidos e novas cobrancas seguem barrados", () => tx(async () => {
  await definicao(DEF); await perfil(P(1)); await perfil(P(2));
  await oferta("o-multi"); await vinculo("o-multi", P(1)); await vinculo("o-multi", P(2));
  const a = await pedidoReservado("o-multi", P(2), { chave: 1 });
  const b = await pedidoReservado("o-multi", P(2), { chave: 2 });
  assert.equal((await revogarVinculo("o-multi", P(2))).ok, true);
  assert.equal(await autorizado("o-multi", P(2)), false, "revogado: nada novo");
  // Novas operacoes comerciais continuam barradas:
  const novoHorario = await criarHorario(U.ADMIN, "o-multi", P(2), 9);
  assert.equal(novoHorario.ok, false); assert.equal(novoHorario.code, "22023");
  assert.equal(await n("select 1 from public.appointment_payments"), 0);
  // Obrigacao anterior: admin comum nao conclui; Owner conclui.
  const admin = await confirmar(U.ADMIN, a.req, P(2), "o-multi");
  assert.equal(admin.ok, false); assert.equal(admin.code, "42501", "so o Owner usa a excecao");
  const dono = await confirmar(U.OWNER, a.req, P(2), "o-multi");
  assert.equal(dono.ok, true, dono.message);
  assert.equal((await um("select status from public.appointment_requests where id=$1", [a.req])).status, "encerrada");
  const agenda = await um("select document from public.op_records where collection='schedule_items' and document->>'appointment_request_id'=$1", [a.req]);
  assert.equal(agenda.document.professional_id, P(2));
  assert.equal(await n("select 1 from public.op_records where collection='audit_events' and document->>'action'='appointment.confirm_reservation'"), 1, "auditavel");
  // Cancelamento do outro pedido (sem cobranca) segue livre: libera o horario.
  await db.query("update public.appointment_requests set status='cancelada' where id=$1", [b.req]);
  assert.equal((await um("select status from public.appointment_requests where id=$1", [b.req])).status, "cancelada");
}));

test("revogado sem pedido que o retenha: confirmar com ele e recusado (excecao nao vira brecha)", () => tx(async () => {
  await definicao(DEF); await perfil(P(1)); await perfil(P(2));
  await oferta("o-multi"); await vinculo("o-multi", P(1)); await vinculo("o-multi", P(2));
  const livre = (await um(`insert into public.appointment_requests(idempotency_key,service,modality,requester_name,contact_type,contact,preferred_date,preferred_period,requester_user_id,offering_id)
    values(gen_random_uuid(),'Atendimento','online','Cliente','email','x@y.test',current_date+3,'tarde',null,'o-multi') returning id`)).id;
  await perfil(U.CLIENT, { roles: ["client"], published: false });
  const outro = await pedidoReservado("o-multi", P(1), { chave: 3 });
  await revogarVinculo("o-multi", P(2));
  const semHorario = await confirmar(U.OWNER, livre, P(2), "o-multi");
  assert.equal(semHorario.ok, false); assert.equal(semHorario.code, "22023", "pedido sem horario/cobranca do profissional");
  const horarioDeOutro = await confirmar(U.OWNER, outro.req, P(2), "o-multi");
  assert.equal(horarioDeOutro.ok, false); assert.equal(horarioDeOutro.code, "22023", "o horario retido e de outro profissional");
  const autorizadoOk = await confirmar(U.OWNER, outro.req, P(1), "o-multi");
  assert.equal(autorizadoOk.ok, true, autorizadoOk.message);
  assert.equal(await n("select 1 from public.op_records where collection='schedule_items'"), 1, "nada foi gravado pelas recusas");
}));

test("pagamento anterior a revogacao: webhook reconcilia, estorno vai para revisao e o Owner ainda conclui; nada e perdido", () => tx(async () => {
  await definicao(DEF); await perfil(P(1)); await perfil(P(2));
  await oferta("o-multi"); await vinculo("o-multi", P(1)); await vinculo("o-multi", P(2));
  const pedido = await pedidoReservado("o-multi", P(2), { cobranca: true });
  assert.equal((await revogarVinculo("o-multi", P(2))).ok, true);
  assert.equal(await n("select 1 from public.appointment_payments where id=$1", [pedido.pay.id]), 1, "a cobranca existente permanece");
  assert.equal(await evento(pedido.pay, "PAYMENT_RECEIVED"), "aplicado", "o webhook de um pagamento existente reconcilia apos a revogacao");
  const pago = await um("select status, reservation_outcome from public.appointment_payments where id=$1", [pedido.pay.id]);
  assert.deepEqual([pago.status, pago.reservation_outcome], ["recebido", "elegivel"]);
  assert.equal((await svc("select public.pay_payment_allows_confirmation($1) v", [pedido.req])).rows[0].v, true);
  // Nova cobranca para o mesmo profissional segue barrada (ja existe uma aberta; outra pessoa nao cria cobranca nova):
  const outroPedido = await pedidoReservado("o-multi", P(2), { chave: 4 });
  const nova = await falha(`insert into public.appointment_payments(request_id,client_id,offering_id,idempotency_key,external_reference,amount_cents,currency,due_date,hold_expires_at)
    values($1,$2,'o-multi',gen_random_uuid(),'appointment:'||gen_random_uuid()::text,15000,'BRL',current_date+1,now()+interval '30 minutes')`, [outroPedido.req, U.CLIENT]);
  assert.ok(nova && nova.code === "PT503" && /Profissional sem autorizacao vigente/i.test(nova.message), nova?.message);
  // Conclusao do atendimento ja pago: Owner confirma com o profissional que retem o horario.
  const conclusao = await confirmar(U.OWNER, pedido.req, P(2), "o-multi");
  assert.equal(conclusao.ok, true, conclusao.message);
  // Estorno posterior tambem reconcilia e fica registrado para revisao do Owner (sem estorno automatico).
  assert.equal(await evento(pedido.pay, "PAYMENT_REFUNDED"), "aplicado");
  const estornado = await um("select status, reservation_outcome from public.appointment_payments where id=$1", [pedido.pay.id]);
  assert.equal(estornado.status, "estornado"); assert.equal(estornado.reservation_outcome, "revisao");
  assert.equal(await n("select 1 from public.appointment_payment_events where payment_id=$1", [pedido.pay.id]), 2, "historico completo, auditavel");
}));

test("pagamento tardio apos revogacao e hold expirado: cobranca preservada, estado recuperavel pelo Owner (pagamento_tardio)", () => tx(async () => {
  await definicao(DEF); await perfil(P(2));
  await oferta("o-multi"); await vinculo("o-multi", P(2));
  const pedido = await pedidoReservado("o-multi", P(2), { cobranca: true });
  await revogarVinculo("o-multi", P(2));
  await db.query("update public.appointment_slots set status='available', held_by_request_id=null where id=$1", [pedido.slot]);
  assert.equal(await evento(pedido.pay, "PAYMENT_RECEIVED"), "aplicado");
  const t = await um("select status, reservation_outcome from public.appointment_payments where id=$1", [pedido.pay.id]);
  assert.deepEqual([t.status, t.reservation_outcome], ["recebido", "pagamento_tardio"], "nao confirma sozinho; fica para o Owner decidir");
  assert.equal((await svc("select public.pay_payment_allows_confirmation($1) v", [pedido.req])).rows[0].v, false);
  const dono = await confirmar(U.OWNER, pedido.req, P(2), "o-multi");
  assert.equal(dono.ok, false);
  assert.equal(dono.code, "22023"); assert.match(dono.message, /vinculad/i, "horario liberado: a excecao nao confirma horario expirado/liberado");
  assert.equal(await n("select 1 from public.appointment_payments where id=$1 and status='recebido'", [pedido.pay.id]), 1, "cobranca recebida preservada para decisao do Owner");
  assert.equal(await n("select 1 from public.appointment_payment_events where payment_id=$1", [pedido.pay.id]), 1);
}));

test("conversao legado -> multi em passos (como a Central): nenhum passo deixa a oferta aberta sem profissional; interrupcao e repeticao sao seguras", () => tx(async () => {
  await definicao(DEF); await perfil(P(1)); await perfil(P(2)); await perfil("mp-cliente", { roles: ["client"] });
  await oferta("o-legada", { fixo: P(1) });
  const doc = (await um("select document from public.op_records where collection='activity_offerings' and id='o-legada'")).document;
  const semFixo = { ...doc }; delete semFixo.professional_id;
  const L = (p) => ({ table: "offering_professionals", id: `l-o-legada-${p}`, after: link("o-legada", p) });
  const salvarVinculo = (p) => converter([L(p)], "offering_professional.save");
  const abrir = () => converter([{ table: "activity_offerings", id: "o-legada", after: semFixo }]);
  const fixoAtual = async () => (await um("select document->>'professional_id' p from public.op_records where id='o-legada'")).p;
  // (a) abrir sem nenhum vinculo valido: recusado; a oferta segue legada e o profissional original, autorizado.
  const sem = await abrir();
  assert.equal(sem.ok, false); assert.equal(sem.code, "PT422");
  assert.equal(await fixoAtual(), P(1)); assert.equal(await autorizado("o-legada", P(1)), true);
  // (b) vinculo invalido (sem papel de profissional): recusado, nada persiste.
  const ruim = await converter([{ table: "offering_professionals", id: "l-ruim", after: link("o-legada", "mp-cliente", { id: "l-ruim" }) }], "offering_professional.save");
  assert.equal(ruim.ok, false); assert.equal(ruim.code, "22023");
  assert.equal(await n("select 1 from public.op_records where collection='offering_professionals'"), 0);
  // (c) plano interrompido depois dos vinculos: vinculos extras sao inertes na oferta legada (nada meio convertido).
  assert.equal((await salvarVinculo(P(2))).ok, true);
  assert.equal(await fixoAtual(), P(1));
  assert.equal(await autorizado("o-legada", P(2)), false, "vinculo extra nao amplia oferta legada");
  assert.equal(await autorizado("o-legada", P(1)), true);
  // (d) plano completo: vinculo do original + do novo, depois abrir. O original segue autorizado, agora por vinculo.
  assert.equal((await salvarVinculo(P(1))).ok, true);
  const aberta = await abrir();
  assert.equal(aberta.ok, true, aberta.message);
  assert.equal(await fixoAtual(), null);
  assert.equal(await autorizado("o-legada", P(1)), true); assert.equal(await autorizado("o-legada", P(2)), true);
  // (e) repetir o plano inteiro nao duplica nem desfaz nada.
  for (const p of [P(1), P(2)]) assert.equal((await salvarVinculo(p)).ok, true);
  assert.equal((await abrir()).ok, true);
  assert.equal(await n("select 1 from public.op_records where collection='offering_professionals'"), 2, "sem vinculos duplicados");
  assert.equal(await autorizado("o-legada", P(1)), true); assert.equal(await autorizado("o-legada", P(2)), true);
}));

test("conversao preserva pedidos e horarios anteriores; quem ficou de fora segue concluivel pelo Owner (so o que ja retem)", () => tx(async () => {
  await definicao(DEF); await perfil(P(1)); await perfil(P(2));
  await oferta("o-legada", { fixo: P(1) });
  const antigo = await pedidoReservado("o-legada", P(1), { cobranca: false });
  const doc = (await um("select document from public.op_records where id='o-legada'")).document;
  const semFixo = { ...doc }; delete semFixo.professional_id;
  // Owner habilita SO o P2 e abre a oferta: P1 deixa de ser autorizado para o futuro.
  assert.equal((await converter([{ table: "offering_professionals", id: "l-o-legada-mp-prof-2", after: link("o-legada", P(2)) }], "offering_professional.save")).ok, true);
  const r = await converter([{ table: "activity_offerings", id: "o-legada", after: semFixo }]);
  assert.equal(r.ok, true, r.message);
  assert.equal(await autorizado("o-legada", P(1)), false);
  assert.equal(await n("select 1 from public.appointment_slots where id=$1 and status='held'", [antigo.slot]), 1, "horario anterior intacto");
  const novoP1 = await criarHorario(U.ADMIN, "o-legada", P(1), 9);
  assert.equal(novoP1.ok, false, "novo horario do profissional deixado de fora e barrado");
  const dono = await confirmar(U.OWNER, antigo.req, P(1), "o-legada");
  assert.equal(dono.ok, true, dono.message);
}));

/* ---------- Conversao atomica: convert_appointment_offering_to_multi ---------- */
const CONV = (uid, off, lista, role = "authenticated") => as(uid, "select public.convert_appointment_offering_to_multi($1,$2::text[]) r", [off, lista], role);
const estado = async (off) => ({
  fixo: (await um("select document->>'professional_id' p from public.op_records where collection='activity_offerings' and id=$1", [off])).p,
  vinculos: await n("select 1 from public.op_records where collection='offering_professionals' and document->>'offering_id'=$1", [off]),
  ativos: (await db.query("select document->>'professional_id' p from public.op_records where collection='offering_professionals' and document->>'offering_id'=$1 and coalesce((document->>'active')::boolean,true) order by 1", [off])).rows.map((r) => r.p),
  revisao: (await um("select revision from public.op_meta where id=1")).revision,
  auditoria: await n("select 1 from public.op_records where collection='audit_events' and document->>'action'='appointment.convert_offering_to_multi'"),
});

test("conversao atomica: cinco profissionais, original preservado, precos/pedidos/horarios/pagamentos intactos, auditoria e resultado verificavel", () => tx(async () => {
  await definicao(DEF); for (let i = 1; i <= 5; i++) await perfil(P(i));
  await oferta("o-legada", { fixo: P(1) });
  await db.query("update public.op_records set document = document || '{\"price_text\":\"R$ 150,00\",\"price_cents\":15000}'::jsonb where id='o-legada'");
  const antes = (await um("select document from public.op_records where id='o-legada'")).document;
  const pedido = await pedidoReservado("o-legada", P(1), { cobranca: true });
  const reqs = await n("select 1 from public.appointment_requests"), slots = await n("select 1 from public.appointment_slots"), pays = await n("select 1 from public.appointment_payments");
  const e0 = await estado("o-legada");
  const r = await CONV(U.OWNER, "o-legada", [P(3), P(1), P(5), P(2), P(4)]);
  assert.equal(r.ok, true, r.message);
  const res = r.rows[0].r;
  assert.equal(res.replayed, false); assert.equal(res.previous_professional_id, P(1));
  assert.deepEqual(res.professionals, [P(1), P(2), P(3), P(4), P(5)]); assert.equal(res.links_created.length, 5);
  assert.equal(res.revision, Number(e0.revisao) + 1);
  const e1 = await estado("o-legada");
  assert.equal(e1.fixo, null, "fixo removido");
  assert.deepEqual(e1.ativos, [P(1), P(2), P(3), P(4), P(5)]); assert.equal(e1.auditoria, 1); assert.equal(Number(e1.revisao), Number(e0.revisao) + 1);
  for (let i = 1; i <= 5; i++) assert.equal(await autorizado("o-legada", P(i)), true);
  const depois = (await um("select document from public.op_records where id='o-legada'")).document;
  const antesSem = { ...antes }; delete antesSem.professional_id;
  assert.deepEqual(depois, antesSem, "so o profissional fixo muda; preco e demais campos intactos");
  assert.equal(await n("select 1 from public.appointment_requests"), reqs); assert.equal(await n("select 1 from public.appointment_slots"), slots);
  assert.equal(await n("select 1 from public.appointment_payments"), pays);
  assert.equal(await n("select 1 from public.appointment_payments where id=$1 and status in ('aguardando_pagamento','criando')", [pedido.pay.id]), 1);
}));

test("conversao atomica: Owner ativo apenas; entradas invalidas nao deixam estado parcial", () => tx(async () => {
  await definicao(DEF); await perfil(P(1)); await perfil(P(2)); await perfil("mp-off", { active: false }); await perfil("mp-cli", { roles: ["client"] });
  await oferta("o-legada", { fixo: P(1) });
  const base = await estado("o-legada");
  const recusa = async (quem, lista, cod, off = "o-legada") => {
    const r = await CONV(quem, off, lista);
    assert.equal(r.ok, false, JSON.stringify(lista)); assert.equal(r.code, cod, r.message);
    assert.deepEqual(await estado("o-legada"), base, "nada mudou");
  };
  await recusa(U.ADMIN, [P(1), P(2)], "42501");
  await recusa(U.CLIENT, [P(1), P(2)], "42501");
  assert.equal((await as(null, "select public.convert_appointment_offering_to_multi('o-legada',array['mp-prof-1','mp-prof-2']) r", [], "service_role")).code, "42501", "sem usuario nao converte");
  assert.equal((await as(null, "select public.convert_appointment_offering_to_multi('o-legada',array['mp-prof-1']) r", [], "anon")).ok, false, "anon sem execute");
  await recusa(U.OWNER, [], "22023"); await recusa(U.OWNER, [P(1), P(1)], "22023"); await recusa(U.OWNER, [P(1), ""], "22023");
  await recusa(U.OWNER, [P(1), " " + P(2)], "22023"); await recusa(U.OWNER, [P(1), "mp-inexistente"], "22023");
  await recusa(U.OWNER, [P(1), "mp-off"], "22023", "o-legada"); await recusa(U.OWNER, [P(1), "mp-cli"], "22023");
  await recusa(U.OWNER, [P(2)], "22023"); // lista sem o profissional atual
  await recusa(U.OWNER, [P(1), P(2)], "22023", "o-inexistente");
  assert.equal((await as(U.OWNER, "select public.convert_appointment_offering_to_multi(null,array['a']) r")).code, "22023");
  assert.equal((await as(U.OWNER, "select public.convert_appointment_offering_to_multi('o-legada',null) r")).code, "22023");
  await definicao(DEFC, "course"); await oferta("o-curso", { def: DEFC });
  assert.equal((await CONV(U.OWNER, "o-curso", [P(1)])).code, "22023", "so ofertas de atendimento");
}));

test("conversao atomica: falha no meio desfaz TUDO (vinculos, fixo, auditoria e revisao)", () => tx(async () => {
  await definicao(DEF); await perfil(P(1)); await perfil(P(2)); await perfil(P(3));
  await oferta("o-legada", { fixo: P(1) });
  const base = await estado("o-legada");
  // Falha injetada no ultimo passo (auditoria), depois de vinculos e da oferta terem sido gravados dentro da RPC.
  await db.exec(`create function public.mp02_falha_teste() returns trigger language plpgsql as $$ begin raise exception 'falha injetada' using errcode = 'P0001'; end $$;
    create trigger mp02_falha_teste before insert on public.op_records for each row when (new.collection = 'audit_events' and new.document->>'action' = 'appointment.convert_offering_to_multi') execute function public.mp02_falha_teste()`);
  const r = await CONV(U.OWNER, "o-legada", [P(1), P(2), P(3)]);
  assert.equal(r.ok, false); assert.equal(r.code, "P0001");
  assert.deepEqual(await estado("o-legada"), base, "nenhuma conversao parcial");
  assert.equal(await autorizado("o-legada", P(2)), false); assert.equal(await autorizado("o-legada", P(1)), true);
  await db.exec("drop trigger mp02_falha_teste on public.op_records; drop function public.mp02_falha_teste()");
  const ok = await CONV(U.OWNER, "o-legada", [P(1), P(2), P(3)]);
  assert.equal(ok.ok, true, ok.message);
}));

test("conversao atomica: repeticao e segunda conversao da mesma oferta sao seguras (serializadas) e compativeis com oferta ja multiprofissional", () => tx(async () => {
  await definicao(DEF); await perfil(P(1)); await perfil(P(2)); await perfil(P(3));
  await oferta("o-legada", { fixo: P(1) });
  const a = await CONV(U.OWNER, "o-legada", [P(1), P(2)]);
  assert.equal(a.ok, true, a.message);
  const e1 = await estado("o-legada");
  const b = await CONV(U.OWNER, "o-legada", [P(2), P(1)]); // segunda tentativa (ex.: outra aba) com a mesma lista
  assert.equal(b.ok, true, b.message); assert.equal(b.rows[0].r.replayed, true);
  assert.deepEqual(await estado("o-legada"), e1, "repeticao nao grava, nao audita e nao muda a revisao");
  const c = await CONV(U.OWNER, "o-legada", [P(1), P(2), P(3)]); // outra lista concorrente depois da primeira
  assert.equal(c.ok, false); assert.equal(c.code, "PT409");
  assert.deepEqual(await estado("o-legada"), e1);
  // oferta ja multiprofissional desde o inicio (sem fixo): mesma lista = replay.
  await oferta("o-multi"); await vinculo("o-multi", P(1)); await vinculo("o-multi", P(2));
  const d = await CONV(U.OWNER, "o-multi", [P(1), P(2)]);
  assert.equal(d.ok, true); assert.equal(d.rows[0].r.replayed, true);
  assert.equal((await CONV(U.OWNER, "o-multi", [P(1)])).code, "PT409");
}));

test("conversao atomica: vinculos ja existentes sao reaproveitados e os fora da lista sao desativados (conjunto final = lista)", () => tx(async () => {
  await definicao(DEF); await perfil(P(1)); await perfil(P(2)); await perfil(P(3));
  await oferta("o-legada", { fixo: P(1) });
  await vinculo("o-legada", P(2), false); await vinculo("o-legada", P(3), true); // inertes na oferta legada
  const r = await CONV(U.OWNER, "o-legada", [P(1), P(2)]);
  assert.equal(r.ok, true, r.message);
  const res = r.rows[0].r;
  assert.deepEqual(res.links_created, [P(1)]); assert.deepEqual(res.links_reactivated, [P(2)]); assert.deepEqual(res.links_deactivated, [P(3)]);
  assert.deepEqual((await estado("o-legada")).ativos, [P(1), P(2)]);
  assert.equal(await n("select 1 from public.op_records where collection='offering_professionals' and document->>'offering_id'='o-legada'"), 3, "historico de vinculos preservado (nada apagado)");
}));

test("excecao do pedido anterior: cobranca registrada e ainda nao paga NAO permite concluir; cobranca nova segue barrada; nenhum estado de pagamento muda", () => tx(async () => {
  await definicao(DEF); await perfil(P(1)); await perfil(P(2));
  await oferta("o-multi"); await vinculo("o-multi", P(1)); await vinculo("o-multi", P(2));
  const pedido = await pedidoReservado("o-multi", P(2), { cobranca: true });
  assert.equal((await revogarVinculo("o-multi", P(2))).ok, true);
  const antes = await um("select status, reservation_outcome from public.appointment_payments where id=$1", [pedido.pay.id]);
  const tentativa = await confirmar(U.OWNER, pedido.req, P(2), "o-multi");
  assert.equal(tentativa.ok, false); assert.equal(tentativa.code, "22023", tentativa.message);
  assert.deepEqual(await um("select status, reservation_outcome from public.appointment_payments where id=$1", [pedido.pay.id]), antes, "pagamento pendente nao vira recebido");
  assert.equal(await n("select 1 from public.op_records where collection='schedule_items'"), 0, "nada agendado");
  // pagamento confirmado apos a revogacao e horario ainda retido: Owner conclui; outro profissional nao e trocado em silencio.
  assert.equal(await evento(pedido.pay, "PAYMENT_RECEIVED"), "aplicado");
  await perfil(P(3)); // profissional valido, mas sem vinculo e sem reter este pedido: a excecao nao troca o profissional
  const troca = await confirmar(U.OWNER, pedido.req, P(3), "o-multi", "troca");
  assert.equal(troca.ok, false, "a excecao nao serve a outro profissional sem vinculo"); assert.equal(troca.code, "22023");
  const admin = await confirmar(U.ADMIN, pedido.req, P(2), "o-multi", "adm");
  assert.equal(admin.ok, false); assert.equal(admin.code, "42501");
  const ok = await confirmar(U.OWNER, pedido.req, P(2), "o-multi", "ok");
  assert.equal(ok.ok, true, ok.message);
  // horario ja iniciado nao e retido (disponibilidade): cobrir via horario no passado em outro pedido.
  const velho = await pedidoReservado("o-multi", P(2), { chave: 6 });
  await db.exec("alter table public.appointment_slots disable trigger user");
  await db.query("update public.appointment_slots set starts_at=now()-interval '2 hours', ends_at=now()-interval '1 hour' where id=$1", [velho.slot]);
  await db.exec("alter table public.appointment_slots enable trigger user");
  const passado = await confirmar(U.OWNER, velho.req, P(2), "o-multi", "velho");
  assert.equal(passado.ok, false); assert.equal(passado.code, "22023");
}));

test("seguranca da RPC de conversao e do auxiliar de Owner: search_path vazio, grants minimos, trava, sem user_metadata", () => {
  const mig = readFileSync(MIGRACAO, "utf8");
  const i = mig.indexOf("create function public.convert_appointment_offering_to_multi");
  const corpo = mig.slice(i, mig.indexOf("-- Reserva confirmada a partir de pedido:", i));
  assert.match(corpo, /security definer set search_path = ''/);
  assert.match(corpo, /course_payment_is_owner\(\)/); assert.match(corpo, /pg_advisory_xact_lock/); assert.match(corpo, /from public\.op_meta where id = 1 for update/);
  assert.match(corpo, /revoke all on function public\.convert_appointment_offering_to_multi\(text, text\[\]\) from public, anon, authenticated;/);
  assert.match(corpo, /grant execute on function public\.convert_appointment_offering_to_multi\(text, text\[\]\) to authenticated;/);
  assert.ok(!/user_metadata|raw_user_meta_data|app_metadata/i.test(mig.replace(/--.*$/gm, "")));
  assert.match(mig, /revoke all on function public\.appointment_require_active_owner\(\) from public, anon, authenticated;/);
});

test("GATE grants efetivos da RPC: PUBLIC e anon sem EXECUTE, authenticated com EXECUTE; controle interno recusa nao-Owner e Owner inativo", () => tx(async () => {
  const fn = "public.convert_appointment_offering_to_multi(text,text[])";
  const reg = (await um(`select '${fn}'::regprocedure::oid o`)).o;
  const priv = async (papel) => (await um("select has_function_privilege($1, $2::oid, 'execute') p", [papel, reg])).p;
  assert.equal(await priv("anon"), false); assert.equal(await priv("authenticated"), true);
  const acl = (await um("select proacl::text a, prosecdef sd, proconfig cfg from pg_proc where oid = $1::oid", [reg]));
  assert.equal(acl.sd, true); assert.deepEqual(acl.cfg, ["search_path=\"\""]);
  assert.ok(!/(^|[{,])=X/.test(acl.a), "PUBLIC (grantee vazio) sem EXECUTE: " + acl.a);
  assert.ok(!/(^|[{,])anon=/.test(acl.a), "anon fora do ACL: " + acl.a);
  assert.match(acl.a, /(^|[{,])authenticated=X\//);
  // anon: barrado pelo privilegio (antes de qualquer logica); sem usuario no authenticated: barrado pela funcao.
  const anon = await as(null, "select public.convert_appointment_offering_to_multi('o-x',array['a']) r", [], "anon");
  assert.equal(anon.ok, false); assert.match(anon.message, /permission denied/i);
  await definicao(DEF); await perfil(P(1)); await perfil(P(2)); await oferta("o-legada", { fixo: P(1) });
  const base = await estado("o-legada");
  const semUsuario = await CONV(null, "o-legada", [P(1), P(2)]);
  assert.equal(semUsuario.ok, false); assert.equal(semUsuario.code, "42501"); assert.doesNotMatch(semUsuario.message, /permission denied/i);
  // authenticated nao-Owner (admin, cliente, profissional): invoca (tem EXECUTE) e e recusado pelo controle interno.
  for (const u of [U.ADMIN, U.CLIENT, U.PROFU]) { const r = await CONV(u, "o-legada", [P(1), P(2)]); assert.equal(r.ok, false); assert.equal(r.code, "42501"); assert.match(r.message, /Somente o Owner/); }
  // Owner INATIVO: recusado; reativado: autorizado.
  await db.query("update public.users set active=false where id=$1", [U.OWNER]);
  const inativo = await CONV(U.OWNER, "o-legada", [P(1), P(2)]);
  assert.equal(inativo.ok, false); assert.equal(inativo.code, "42501");
  assert.deepEqual(await estado("o-legada"), base, "nada mudou nas recusas");
  await db.query("update public.users set active=true where id=$1", [U.OWNER]);
  // Identidade so por auth.uid(): claims/metadados do cliente nao concedem nada.
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "owner", user_metadata: { role: "owner" }, app_metadata: { role: "owner" } })]);
  const forjado = await CONV(U.ADMIN, "o-legada", [P(1), P(2)]);
  assert.equal(forjado.ok, false); assert.equal(forjado.code, "42501");
  await db.query("select set_config('request.jwt.claims', '', true)");
  const ok = await CONV(U.OWNER, "o-legada", [P(1), P(2)]);
  assert.equal(ok.ok, true, ok.message);
  // Nenhuma funcao intermediaria chama a RPC (sem caminho alternativo que a contorne com outros privilegios).
  assert.equal(await n("select 1 from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname='public' and p.oid <> $1::oid and p.prosrc ilike '%convert_appointment_offering_to_multi%'", [reg]), 0);
  const corpo = (await um("select prosrc from pg_proc where oid=$1::oid", [reg])).prosrc;
  assert.ok(!/current_setting|jwt|user_metadata|app_metadata/i.test(corpo), "identidade vem so de auth.uid()");
}));

test("rollback restaura o core de confirmacao e remove o auxiliar; guardas de ofertas continuam so do Owner", () => {
  const roll = readFileSync(ROLLBACK, "utf8").replace(/--.*$/gm, "");
  assert.match(roll, /confirm_appointment_request_reservation_core/);
  assert.match(roll, /drop function if exists public\.appointment_request_professional_retained/);
  assert.match(roll, /drop function if exists public\.convert_appointment_offering_to_multi\(text, text\[\]\)/);
  assert.match(roll, /drop function if exists public\.appointment_require_active_owner\(\)/);
  const mig = readFileSync(MIGRACAO, "utf8");
  assert.ok(!/[─-╿�]/.test(mig + readFileSync(ROLLBACK, "utf8")), "sem caracteres corrompidos (mojibake) nas mensagens");
  assert.ok(!/delete\s+from|truncate/i.test(mig.replace(/--.*$/gm, "")));
});
