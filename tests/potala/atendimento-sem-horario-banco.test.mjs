import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/* Pedido de atendimento SEM horario, com TODAS as migrations reais (auth/storage simulados). */
const DIR = new URL("../../supabase/migrations/", import.meta.url);
const DIA = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
const U = { owner: "00000000-0000-0000-0000-0000000000a1", prof: "00000000-0000-0000-0000-0000000000b1", cliente: "00000000-0000-0000-0000-0000000000c1", outro: "00000000-0000-0000-0000-0000000000c2" };

async function montar() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth; create schema extensions; create schema storage;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz default now(), deleted_at timestamptz, raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
    create table storage.buckets(id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text, metadata jsonb);
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql immutable as $x$ select string_to_array(name, '/') $x$;
    create function auth.role() returns text language sql stable as $$ select 'authenticated' $$;
  `);
  for (const a of readdirSync(DIR).sort()) await db.exec(readFileSync(new URL(a, DIR), "utf8"));
  await db.exec("grant usage on schema public, auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated");
  for (const [k, email] of [["owner", "owner@potala.test"], ["prof", "prof@potala.test"], ["cliente", "cliente@potala.test"], ["outro", "outro@potala.test"]]) {
    await db.query("insert into auth.users(id, email) values ($1,$2)", [U[k], email]);
  }
  await db.query("insert into public.users(id, role, name, email) values ($1,'owner','owner','owner@potala.test') on conflict (id) do update set role='owner'", [U.owner]);
  const doc = (col, id, d) => db.query("insert into public.op_records(collection, id, document) values ($1,$2,$3::jsonb)", [col, id, JSON.stringify({ id, ...d })]);
  await doc("profiles", "perfil-prof", { display_name: "TESTE INTERNO Profissional", email: "prof@potala.test", roles: ["professional"], active: true, published: true });
  await doc("activity_definitions", "def", { title: "TESTE INTERNO Meditação", kind: "appointment" });
  await doc("activity_offerings", "oferta", { title: "TESTE INTERNO Meditação online", definition_id: "def", professional_id: "perfil-prof", mode: "online", capacity: 1 });
  await db.query("insert into public.appointment_profile_accounts(user_id, profile_id, active) values ($1,'perfil-prof',true)", [U.prof]);
  /* Servico SEM profissional pre-atribuido, com um profissional ligado pela operacao (offering_professionals). */
  await doc("profiles", "perfil-prof2", { display_name: "TESTE INTERNO Profissional 2", email: "prof2@potala.test", roles: ["professional"], active: true, published: true });
  await doc("activity_offerings", "aberta", { title: "TESTE INTERNO Acolhimento online", definition_id: "def", mode: "online", capacity: 1 });
  await doc("offering_professionals", "vinc-1", { offering_id: "aberta", professional_id: "perfil-prof2", active: true });
  await doc("activity_offerings", "orfa", { title: "TESTE INTERNO Sem ninguem ligado", definition_id: "def", mode: "online", capacity: 1 });
  const como = async (uid, sql, params) => {
    await db.exec(`set test.uid = '${uid}'; set role authenticated`);
    try { return await db.query(sql, params); } finally { await db.exec("reset role; set test.uid = ''"); }
  };
  const pedir = async (uid, chave, extra = {}) => {
    const a = { oferta: "oferta", modo: "online", dia: DIA, periodo: "tarde", ...extra };
    try { return { ok: true, r: (await como(uid, "select public.submit_authenticated_appointment_request($1::uuid,$2,$3,$4::date,$5) as r", [chave, a.oferta, a.modo, a.dia, a.periodo])).rows[0].r }; }
    catch (e) { return { ok: false, code: e.code, message: e.message }; }
  };
  return { db, como, pedir };
}

test("cliente pede sem horario: pedido gravado com a identidade da sessao e estado recebida", async () => {
  const { db, como, pedir } = await montar();
  assert.ok((await como(U.cliente, "select public.list_appointment_offerings() as l")).rows[0].l.some((s) => s.id === "oferta"), "servico publicado aparece");
  const r = await pedir(U.cliente, "bbbbbbbb-0000-0000-0000-000000000001");
  assert.equal(r.ok, true, r.message);
  assert.equal(r.r.status, "recebida");
  const linha = (await db.query("select requester_user_id, offering_id, preferred_date::text d, preferred_period, status, appointment_slot_id, reservation_schedule_id from public.appointment_requests")).rows[0];
  assert.equal(linha.requester_user_id, U.cliente);
  assert.equal(linha.offering_id, "oferta");
  assert.equal(linha.d, DIA);
  assert.equal(linha.preferred_period, "tarde");
  assert.equal(linha.status, "recebida");
  assert.equal(linha.appointment_slot_id, null, "nenhum horario reservado");
  assert.equal(linha.reservation_schedule_id, null, "nenhuma consulta marcada");
  /* repetir o envio (mesma chave) nao duplica */
  assert.equal((await pedir(U.cliente, "bbbbbbbb-0000-0000-0000-000000000001")).ok, true);
  assert.equal(Number((await db.query("select count(*) n from public.appointment_requests")).rows[0].n), 1);
});

test("aparece em Meu Potala do cliente, nao para outro cliente, e chega a fila do Owner", async () => {
  const { como, pedir } = await montar();
  await pedir(U.cliente, "bbbbbbbb-0000-0000-0000-000000000002");
  const meus = (await como(U.cliente, "select public.list_my_appointment_requests() as l")).rows[0].l;
  assert.equal(meus.length, 1);
  const deOutro = (await como(U.outro, "select public.list_my_appointment_requests() as l")).rows[0].l;
  assert.equal(deOutro.length, 0, "isolamento entre clientes");
  const diretoOutro = await como(U.outro, "select count(*) n from public.appointment_requests").catch(() => ({ rows: [{ n: 0 }] }));
  assert.equal(Number(diretoOutro.rows[0].n), 0, "RLS: outro cliente nao le a tabela");
  const fila = await como(U.owner, "select status, offering_id from public.appointment_requests");
  assert.equal(fila.rows.length, 1, "Owner ve o pedido na fila");
  assert.equal(fila.rows[0].status, "recebida");
});

test("anonimo nao pede; modalidade ou servico errados sao recusados", async () => {
  const { db, pedir } = await montar();
  await db.exec("set role anon");
  await assert.rejects(() => db.query("select public.submit_authenticated_appointment_request('bbbbbbbb-0000-0000-0000-000000000009'::uuid,'oferta','online','2026-12-01'::date,'tarde')"), /permission denied/i);
  await db.exec("reset role");
  assert.equal((await pedir(U.cliente, "bbbbbbbb-0000-0000-0000-000000000003", { modo: "presencial" })).code, "22023");
  assert.equal((await pedir(U.cliente, "bbbbbbbb-0000-0000-0000-000000000004", { oferta: "nao-existe" })).code, "22023");
});

test("cliente pede servico sem profissional; Owner escolhe profissional e horario e confirma", async () => {
  const { db, como, pedir } = await montar();
  const servicos = (await como(U.cliente, "select public.list_appointment_offerings() as l")).rows[0].l;
  assert.ok(servicos.find((s) => s.id === "aberta"), "servico com profissionais ligados aparece");
  const orfa = servicos.find((s) => s.id === "orfa");
  assert.ok(orfa, "servico sem nenhum profissional tambem aparece");
  assert.equal(orfa.professional, null);
  const r = await pedir(U.cliente, "bbbbbbbb-0000-0000-0000-000000000011", { oferta: "aberta" });
  assert.equal(r.ok, true, r.message);
  const pedido = (await db.query("select id, updated_at, professional_profile_id from public.appointment_requests where offering_id='aberta'")).rows[0];
  assert.equal(pedido.professional_profile_id, null, "Owner decide depois");

  const inicio = new Date(Date.now() + 8 * 864e5); inicio.setUTCHours(13, 0, 0, 0);
  const fim = new Date(inicio.valueOf() + 50 * 60e3);
  const confirmar = (id, quando, prof, chave, ini = inicio, fi = fim) => como(U.owner,
    "select public.confirm_appointment_request_reservation($1::uuid,$2::timestamptz,$3,$4::jsonb) as r",
    [id, quando, chave, JSON.stringify({ starts_at: ini.toISOString(), ends_at: fi.toISOString(), professional_profile_id: prof, offering_id: "aberta", room_id: null, notes: "" })])
    .then((x) => ({ ok: true, r: x.rows[0].r })).catch((e) => ({ ok: false, code: e.code, message: e.message }));

  const errado = await confirmar(pedido.id, pedido.updated_at, "perfil-prof", "cccccccc-0000-4000-8000-000000000001");
  assert.equal(errado.ok, false, "profissional nao ligado ao servico e recusado");

  const ok = await confirmar(pedido.id, pedido.updated_at, "perfil-prof2", "cccccccc-0000-4000-8000-000000000002");
  assert.equal(ok.ok, true, ok.message);
  const depois = (await db.query("select professional_profile_id, reservation_schedule_id, status from public.appointment_requests where id=$1", [pedido.id])).rows[0];
  assert.equal(depois.professional_profile_id, "perfil-prof2");
  assert.ok(depois.reservation_schedule_id, "consulta criada na agenda existente");

  /* conflito: outro pedido no mesmo horario do mesmo profissional e recusado */
  await pedir(U.outro, "bbbbbbbb-0000-0000-0000-000000000012", { oferta: "aberta" });
  const p2 = (await db.query("select id, updated_at from public.appointment_requests where offering_id='aberta' and reservation_schedule_id is null")).rows[0];
  const conflito = await confirmar(p2.id, p2.updated_at, "perfil-prof2", "cccccccc-0000-4000-8000-000000000003");
  assert.equal(conflito.ok, false, "agenda protegida contra conflito");

  /* o cliente acompanha; o outro cliente nao ve o pedido alheio */
  const meus = (await como(U.cliente, "select public.list_my_appointment_requests() as l")).rows[0].l;
  assert.equal(meus.length, 1);
  assert.ok(!JSON.stringify((await como(U.outro, "select public.list_my_appointment_requests() as l")).rows[0].l).includes(pedido.id));
});

test("conta comum nao confirma; servico sem ninguem ligado nao pode ser confirmado", async () => {
  const { db, como, pedir } = await montar();
  /* MP-03: pedido NOVO em servico sem ninguem habilitado e recusado (ver mp03-selecao-profissional-banco). O pedido
     abaixo e um pedido ANTIGO: feito quando havia profissional e que ficou sem ninguem habilitado depois. */
  await db.query("insert into public.op_records(collection, id, document) values ('offering_professionals','vinc-orfa',$1::jsonb)", [JSON.stringify({ id: "vinc-orfa", offering_id: "orfa", professional_id: "perfil-prof2", active: true })]);
  const feito = await pedir(U.cliente, "bbbbbbbb-0000-0000-0000-000000000021", { oferta: "orfa" });
  assert.equal(feito.ok, true, feito.message);
  await db.query("update public.op_records set document = document || '{\"active\": false}'::jsonb where collection='profiles' and id='perfil-prof2'");
  const p = (await db.query("select id, updated_at from public.appointment_requests where offering_id='orfa'")).rows[0];
  const inicio = new Date(Date.now() + 9 * 864e5); const fim = new Date(inicio.valueOf() + 3600e3);
  const args = [p.id, p.updated_at, "cccccccc-0000-4000-8000-000000000021", JSON.stringify({ starts_at: inicio.toISOString(), ends_at: fim.toISOString(), professional_profile_id: "perfil-prof2", offering_id: "orfa" })];
  await assert.rejects(() => como(U.cliente, "select public.confirm_appointment_request_reservation($1::uuid,$2::timestamptz,$3,$4::jsonb)", args));
  await assert.rejects(() => como(U.owner, "select public.confirm_appointment_request_reservation($1::uuid,$2::timestamptz,$3,$4::jsonb)", args));
});

test("rollback volta a fechar o pedido sem horario para contas logadas", async () => {
  const { db, pedir } = await montar();
  await db.exec(readFileSync(new URL("../../supabase/rollbacks/202611160003_rollback_atendimento_sem_horario.sql", import.meta.url), "utf8"));
  const r = await pedir(U.cliente, "bbbbbbbb-0000-0000-0000-000000000031");
  assert.equal(r.ok, false);
  assert.match(r.message, /permission denied/i);
});
test("REGRESSAO 16/11: consulta confirmada de pedido sem horario aparece com data futura; sem duplicar", async () => {
  const { db, como, pedir } = await montar();
  const r = await pedir(U.cliente, "dddddddd-0000-0000-0000-000000000001", { oferta: "oferta" });
  assert.equal(r.ok, true, r.message);
  const p = (await db.query("select id, updated_at from public.appointment_requests where requester_user_id=$1", [U.cliente])).rows[0];
  const inicio = new Date(Date.now() + 2 * 864e5); inicio.setUTCHours(12, 0, 0, 0);
  const fim = new Date(inicio.valueOf() + 3600e3);
  const conf = (chave, quando = p.updated_at) => como(U.owner, "select public.confirm_appointment_request_reservation($1::uuid,$2::timestamptz,$3,$4::jsonb) as r",
    [p.id, quando, chave, JSON.stringify({ starts_at: inicio.toISOString(), ends_at: fim.toISOString(), room_id: null, notes: "" })])
    .then((x) => ({ ok: true, r: x.rows[0].r }), (e) => ({ ok: false, code: e.code, message: e.message }));
  const primeira = await conf("eeeeeeee-0000-4000-8000-000000000001");
  assert.equal(primeira.ok, true, primeira.message);
  const agendas = async () => Number((await db.query("select count(*) n from public.op_records where collection='schedule_items' and document->>'appointment_request_id'=$1", [p.id])).rows[0].n);
  assert.equal(await agendas(), 1);

  /* repetir com a mesma chave nao cria outra consulta */
  await conf("eeeeeeee-0000-4000-8000-000000000001");
  assert.equal(await agendas(), 1, "replay idempotente");
  /* outra confirmacao (outra chave) do mesmo pedido e bloqueada */
  const atual = (await db.query("select updated_at from public.appointment_requests where id=$1", [p.id])).rows[0].updated_at;
  const segunda = await conf("eeeeeeee-0000-4000-8000-000000000002", atual);
  assert.equal(segunda.ok, false, "segunda confirmacao recusada");
  assert.equal(await agendas(), 1, "continua uma consulta");

  /* o cliente ve a consulta com inicio/fim da agenda (futura => confirmada, nunca 'anterior') */
  const meus = (await como(U.cliente, "select public.list_my_appointment_requests() as l")).rows[0].l;
  assert.equal(meus.length, 1);
  assert.equal(meus[0].status, "encerrada");
  assert.ok(meus[0].reservation_schedule_id);
  assert.equal(new Date(meus[0].starts_at).toISOString(), inicio.toISOString());
  assert.equal(new Date(meus[0].ends_at).toISOString(), fim.toISOString());
  /* outro cliente nao recebe nada disso */
  assert.equal((await como(U.outro, "select public.list_my_appointment_requests() as l")).rows[0].l.length, 0);
});

test("rollback da 202611160004 volta ao comportamento anterior (sem datas da agenda)", async () => {
  const { db, como, pedir } = await montar();
  await pedir(U.cliente, "dddddddd-0000-0000-0000-000000000011", { oferta: "oferta" });
  const p = (await db.query("select id, updated_at from public.appointment_requests")).rows[0];
  const ini = new Date(Date.now() + 3 * 864e5); const fim = new Date(ini.valueOf() + 3600e3);
  await como(U.owner, "select public.confirm_appointment_request_reservation($1::uuid,$2::timestamptz,$3,$4::jsonb)", [p.id, p.updated_at, "eeeeeeee-0000-4000-8000-000000000011", JSON.stringify({ starts_at: ini.toISOString(), ends_at: fim.toISOString() })]);
  await db.exec(readFileSync(new URL("../../supabase/rollbacks/202611160004_rollback_consulta_sem_horario_na_lista.sql", import.meta.url), "utf8"));
  assert.equal((await como(U.cliente, "select public.list_my_appointment_requests() as l")).rows[0].l[0].starts_at, null);
});
