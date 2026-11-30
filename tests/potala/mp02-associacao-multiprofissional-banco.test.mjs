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
  for (const objeto of ["appointment_payment_professional_guard", "appointment_schedule_professional_guard", "appointment_offering_open_check", "appointment_offering_professional_guard_delete", "appointment_offering_professional_guard", "offering_professionals_par_uidx", "appointment_professional_authorized"])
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
    values(gen_random_uuid(),'Atendimento','online','Cliente','email','x@y.test',current_date+3,'tarde',$1,'o-multi') returning id`, [U.CLIENT])).id;
  const slot = (await um(`insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,status,held_by_request_id,created_by)
    values('o-multi',$2,now()+interval '3 days',now()+interval '3 days 1 hour','held',$1,$3) returning id`, [req, P(2), U.OWNER])).id;
  await db.query("update public.appointment_requests set appointment_slot_id=$1 where id=$2", [slot, req]);
  const cobranca = () => falha(`insert into public.appointment_payments(request_id,client_id,offering_id,idempotency_key,external_reference,amount_cents,currency,due_date,hold_expires_at)
    values($1,$2,'o-multi',gen_random_uuid(),'appointment:'||gen_random_uuid()::text,15000,'BRL',current_date+1,now()+interval '30 minutes')`, [req, U.CLIENT]);
  const bloqueada = await cobranca();
  assert.ok(bloqueada && bloqueada.code === "PT503" && /autoriza/i.test(bloqueada.message), bloqueada?.message);
  assert.equal(await n("select 1 from public.appointment_payments"), 0);
  await db.query("update public.appointment_slots set professional_profile_id=$1 where id=$2", [P(1), slot]);
  const liberada = await cobranca();
  assert.ok(!liberada || !/autorizacao vigente/i.test(liberada.message), "com profissional autorizado a guarda nao interfere (outras guardas PAY seguem valendo)");
  assert.equal((await um("select charges_enabled from public.pay_runtime_settings")).charges_enabled, false, "Pix segue fechado");
}));
