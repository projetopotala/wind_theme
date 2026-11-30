import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/*
 * ATEND-01 contra o BANCO REAL (todas as migrations; só auth/storage simulados):
 * ativar/desativar atendimento somente pelo Owner, sem apagar nada, sem tocar preço, sem abrir Pix
 * e sem permitir NOVA cobrança em oferta desativada.
 */
const DIR = new URL("../../supabase/migrations/", import.meta.url);
const MIGRACAO = new URL("../../supabase/migrations/202611300001_atendimentos_ativacao_owner.sql", import.meta.url);
const ROLLBACK = new URL("../../supabase/rollbacks/202611300001_rollback_atendimentos_ativacao_owner.sql", import.meta.url);
const U = {
  OWNER: "00000000-0000-0000-0000-0000000000f1", ADMIN: "00000000-0000-0000-0000-0000000000f2",
  CLIENT: "00000000-0000-0000-0000-0000000000a1", OTHER: "00000000-0000-0000-0000-0000000000b1",
};
const OFFER = "atend-oferta-meditacao", DEF = "atend-def-meditacao", PROF = "atend-profissional";
const KEY = "dddddddd-0000-4000-8000-000000000001";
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
for (const [id, name] of [[U.OWNER, "Owner"], [U.ADMIN, "Admin"], [U.CLIENT, "Cliente"], [U.OTHER, "Outro"]])
  await db.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,jsonb_build_object('full_name',$3::text))", [id, `${name.toLowerCase()}@atend01.test`, name]);
await db.query("insert into public.users(id,role,name,email,active) values ($1,'owner','Owner','owner@atend01.test',true),($2,'admin','Admin','admin@atend01.test',true)", [U.OWNER, U.ADMIN]);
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
const oferta = async () => (await um("select document from public.op_records where collection='activity_offerings' and id=$1", [OFFER])).document;

/* Espelha a produção: a oferta NÃO tem a chave `active` (ativa por padrão) e o texto legado "100R$". */
async function seed({ preco = true } = {}) {
  await db.query("insert into public.op_records(collection,id,document) values('profiles',$1::text,jsonb_build_object('id',$1::text,'display_name','Profissional Potala','active',true,'published',true,'roles',jsonb_build_array('professional')))", [PROF]);
  await db.query("insert into public.op_records(collection,id,document) values('activity_definitions',$1::text,jsonb_build_object('id',$1::text,'title','Meditação','kind','appointment','duration_minutes',60))", [DEF]);
  await db.query("insert into public.op_records(collection,id,document) values('activity_offerings',$1::text,jsonb_build_object('id',$1::text,'title','Atendimento Potala','definition_id',$2::text,'mode','online','capacity',1,'published',false,'professional_id',$3::text,'price_text','100R$'))", [OFFER, DEF, PROF]);
  if (preco) await db.query("insert into public.appointment_service_prices(offering_id,amount_cents,active) values ($1,15000,true)", [OFFER]);
}
async function pedidoReservado(uid, dias = 3) {
  const req = (await um(`insert into public.appointment_requests(idempotency_key,service,modality,requester_name,contact_type,contact,preferred_date,preferred_period,requester_user_id,offering_id)
    values(gen_random_uuid(),'Atendimento','online','Cliente','email','x@y.test',current_date+3,'tarde',$1,$2) returning id`, [uid, OFFER])).id;
  const slot = (await um(`insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,status,held_by_request_id,created_by)
    values($1,$2,now()+make_interval(days=>$4),now()+make_interval(days=>$4)+interval '1 hour','held',$3,$5) returning id`, [OFFER, PROF, req, dias, U.OWNER])).id;
  await db.query("update public.appointment_requests set appointment_slot_id=$1 where id=$2", [slot, req]);
  return { req, slot };
}
/* Mesmo caminho da Central: op_apply com offering.save. */
async function alternar(uid, ativo) {
  const doc = await oferta();
  const rev = (await um("select revision from public.op_meta where id=1")).revision;
  return as(uid, "select public.op_apply($1::bigint,$2,'offering.save',$3::jsonb,'{}'::jsonb,$4::jsonb) r",
    [rev, `k-${Math.random()}`, JSON.stringify({ id: OFFER, active: ativo }), JSON.stringify([{ table: "activity_offerings", id: OFFER, after: { ...doc, active: ativo } }])]);
}
const futuro = (dias, horas = 0) => new Date(Date.now() + dias * 864e5 + horas * 36e5).toISOString();
const criarHorario = (uid, dias = 5) => as(uid, "select public.create_appointment_slot($1::jsonb) r", [JSON.stringify({ offering_id: OFFER, professional_profile_id: PROF, starts_at: futuro(dias), ends_at: futuro(dias, 1), room_id: null })]);

test("a migration só cria guardas: sem dados, sem preço, sem Pix, sem cron", () => {
  const sql = readFileSync(MIGRACAO, "utf8").replace(/--.*$/gm, "");
  assert.equal((sql.match(/create trigger/gi) || []).length, 3);
  assert.ok(!/security definer(?![^;]*set search_path = '')/i.test(sql.replace(/security definer set search_path = ''/gi, "")), "toda função privilegiada fixa o search_path");
  assert.ok(!/\b(insert\s+into|delete\s+from|update\s+public\.|alter\s+table|cron\.|pay_runtime_settings|appointment_service_prices|pay_offering_policies)\b/i.test(sql));
});

test("somente o Owner ativa/desativa; admin e cliente são recusados; edições comuns seguem livres", () => tx(async () => {
  await seed();
  const admin = await alternar(U.ADMIN, false);
  assert.equal(admin.ok, false); assert.equal(admin.code, "42501"); assert.match(admin.message, /Owner/);
  const cliente = await alternar(U.CLIENT, false);
  assert.equal(cliente.ok, false); assert.equal(cliente.code, "42501");
  assert.equal((await oferta()).active, undefined, "nada mudou");
  const doc = await oferta();
  const rev = (await um("select revision from public.op_meta where id=1")).revision;
  const edicao = await as(U.ADMIN, "select public.op_apply($1::bigint,$2,'offering.save','{\"id\":\"x\"}'::jsonb,'{}'::jsonb,$3::jsonb) r",
    [rev, `k-${Math.random()}`, JSON.stringify([{ table: "activity_offerings", id: OFFER, after: { ...doc, summary: "Texto novo" } }])]);
  assert.equal(edicao.ok, true, edicao.message);
  assert.equal((await oferta()).summary, "Texto novo", "admin ainda edita os demais campos");
  const off = await alternar(U.OWNER, false);
  assert.equal(off.ok, true, off.message);
  assert.equal((await oferta()).active, false);
  const on = await alternar(U.OWNER, true);
  assert.equal(on.ok, true, on.message);
  assert.equal((await oferta()).active, true);
  assert.equal(await n("select 1 from public.op_records where collection='audit_events' and document->>'action'='offering.save' and document->'changes'->0->'after'->>'active'='false'"), 1, "desativação auditada");
}));

test("desativada: nenhum horário e nenhum pedido novo; nada é apagado; reativar restaura o mesmo horário", () => tx(async () => {
  await seed();
  const horario = await criarHorario(U.OWNER);
  assert.equal(horario.ok, true, horario.message);
  const slotId = horario.rows[0].r.id;
  assert.equal((await as(U.CLIENT, "select public.list_appointment_offerings() l")).rows[0].l.length, 1);
  assert.equal((await as(U.CLIENT, "select public.list_available_appointment_slots() l")).rows[0].l.length, 1);

  assert.equal((await alternar(U.OWNER, false)).ok, true);
  assert.equal((await as(U.CLIENT, "select public.list_appointment_offerings() l")).rows[0].l.length, 0, "some do cliente");
  assert.equal((await as(U.CLIENT, "select public.list_available_appointment_slots() l")).rows[0].l.length, 0, "horário livre fica oculto");
  const pedido = await as(U.CLIENT, "select public.submit_appointment_slot_request(gen_random_uuid(), $1::uuid) r", [slotId]);
  assert.equal(pedido.ok, false, "pedido novo recusado");
  const novo = await criarHorario(U.OWNER, 6);
  assert.equal(novo.ok, false, "horário novo recusado");
  const slot = await um("select status, held_by_request_id from public.appointment_slots where id=$1", [slotId]);
  assert.equal(slot.status, "available", "horário existente preservado, não cancelado");
  assert.equal(await n("select 1 from public.appointment_requests"), 0);

  assert.equal((await alternar(U.OWNER, true)).ok, true);
  assert.equal((await as(U.CLIENT, "select public.list_available_appointment_slots() l")).rows[0].l.length, 1, "reativar devolve o horário");
  const ok = await as(U.CLIENT, "select public.submit_appointment_slot_request(gen_random_uuid(), $1::uuid) r", [slotId]);
  assert.equal(ok.ok, true, ok.message);
  assert.equal((await um("select status from public.appointment_slots where id=$1", [slotId])).status, "held");
}));

test("desativar preserva pedido em andamento, consulta confirmada, preço, texto da oferta e não cria cobrança nem Pix", () => tx(async () => {
  await seed();
  const { req, slot } = await pedidoReservado(U.CLIENT);
  const confirmado = await pedidoReservado(U.OTHER, 8);
  await db.exec("set session_replication_role=replica");
  await db.query("insert into public.op_records(collection,id,document) values('schedule_items','atend-agenda',jsonb_build_object('id','atend-agenda','title','Atendimento','kind','appointment','status','booked'))");
  await db.exec("set session_replication_role=origin");
  await db.query("update public.appointment_requests set reservation_schedule_id='atend-agenda',status='encerrada' where id=$1", [confirmado.req]);
  await db.query("update public.appointment_slots set status='booked' where id=$1", [confirmado.slot]);
  const antes = {
    pedidos: (await db.query("select id,status,appointment_slot_id,reservation_schedule_id from public.appointment_requests order by id")).rows,
    slots: (await db.query("select id,status,held_by_request_id from public.appointment_slots order by id")).rows,
    agenda: (await db.query("select document from public.op_records where collection='schedule_items'")).rows,
    preco: (await db.query("select offering_id,amount_cents,currency,active from public.appointment_service_prices")).rows,
  };
  assert.equal((await alternar(U.OWNER, false)).ok, true);
  assert.deepEqual((await db.query("select id,status,appointment_slot_id,reservation_schedule_id from public.appointment_requests order by id")).rows, antes.pedidos);
  assert.deepEqual((await db.query("select id,status,held_by_request_id from public.appointment_slots order by id")).rows, antes.slots);
  assert.deepEqual((await db.query("select document from public.op_records where collection='schedule_items'")).rows, antes.agenda);
  assert.deepEqual((await db.query("select offering_id,amount_cents,currency,active from public.appointment_service_prices")).rows, antes.preco, "R$ 150,00 intacto");
  assert.equal((await oferta()).price_text, "100R$", "texto legado não foi apagado nem corrigido");
  assert.equal(await n("select 1 from public.appointment_payments"), 0);
  assert.equal(await n("select 1 from public.pay_offering_policies"), 0);
  assert.equal(await n("select 1 from public.pay_pilot_authorizations"), 0);
  assert.equal((await um("select charges_enabled from public.pay_runtime_settings")).charges_enabled, false);
  assert.equal((await alternar(U.OWNER, true)).ok, true);
  assert.equal(await n("select 1 from public.pay_offering_policies"), 0, "reativar não habilita Pix");
  assert.equal((await um("select charges_enabled from public.pay_runtime_settings")).charges_enabled, false);
  assert.ok(req && slot);
}));

test("oferta desativada não recebe NOVA cobrança (piloto e política); cobrança já criada continua recuperável", () => tx(async () => {
  await seed();
  assert.equal((await as(U.OWNER, "select public.admin_set_pay_offering_policy($1,true,true)", [OFFER])).ok, true);
  await db.exec("update public.pay_runtime_settings set charges_enabled=true");
  const a = await pedidoReservado(U.CLIENT, 3);
  const b = await pedidoReservado(U.OTHER, 4);
  await db.query("insert into public.pay_pilot_authorizations(request_id,user_id,expires_at,enabled,created_by) values($1,$2,now()+interval '1 day',true,$3)", [b.req, U.OTHER, U.OWNER]);
  const primeira = await as(U.CLIENT, "select public.pay_prepare_appointment_payment($1,$2,$3::uuid,30) r", [U.CLIENT, a.req, KEY], "service_role");
  assert.equal(primeira.ok, true, primeira.message);
  assert.equal(await n("select 1 from public.appointment_payments"), 1);

  assert.equal((await alternar(U.OWNER, false)).ok, true);
  assert.equal((await as(U.CLIENT, "select public.pay_charge_allowed($1,$2) v", [U.CLIENT, a.req], "service_role")).rows[0].v, false, "caminho normal bloqueado");
  const repetida = await as(U.CLIENT, "select public.pay_prepare_appointment_payment($1,$2,$3::uuid,30) r", [U.CLIENT, a.req, KEY], "service_role");
  assert.equal(repetida.ok, true, "cobrança já iniciada continua recuperável");
  assert.equal(await n("select 1 from public.appointment_payments"), 1, "sem duplicar");
  assert.equal((await as(U.OTHER, "select public.pay_charge_allowed($1,$2) v", [U.OTHER, b.req], "service_role")).rows[0].v, true, "o piloto, sozinho, ainda passaria");
  const piloto = await as(U.OTHER, "select public.pay_prepare_appointment_payment($1,$2,gen_random_uuid(),30) r", [U.OTHER, b.req], "service_role");
  assert.equal(piloto.ok, false); assert.equal(piloto.code, "PT503"); assert.match(piloto.message, /desativado/i);
  assert.equal(await n("select 1 from public.appointment_payments"), 1, "nenhuma nova cobrança");

  assert.equal((await alternar(U.OWNER, true)).ok, true);
  const liberado = await as(U.OTHER, "select public.pay_prepare_appointment_payment($1,$2,gen_random_uuid(),30) r", [U.OTHER, b.req], "service_role");
  assert.equal(liberado.ok, true, liberado.message);
}));

test("a guarda vale só para atendimentos: oferta de curso continua editável pela administração", () => tx(async () => {
  await db.query("insert into public.op_records(collection,id,document) values('activity_definitions','def-curso',jsonb_build_object('id','def-curso','title','Curso','kind','course'))");
  await db.query("insert into public.op_records(collection,id,document) values('activity_offerings','of-curso',jsonb_build_object('id','of-curso','title','Turma','definition_id','def-curso','mode','online','capacity',5))");
  const doc = (await um("select document from public.op_records where collection='activity_offerings' and id='of-curso'")).document;
  const rev = (await um("select revision from public.op_meta where id=1")).revision;
  const r = await as(U.ADMIN, "select public.op_apply($1::bigint,$2,'offering.save','{\"id\":\"of-curso\"}'::jsonb,'{}'::jsonb,$3::jsonb) r",
    [rev, `k-${Math.random()}`, JSON.stringify([{ table: "activity_offerings", id: "of-curso", after: { ...doc, active: false } }])]);
  assert.equal(r.ok, true, r.message);
}));

test("rollback remove só as guardas e não toca dados; a migration não alterou nenhum dado existente", () => tx(async () => {
  await seed();
  const GUARDAS = "'appointment_offering_active_guard','appointment_definition_guard','appointment_payment_offering_active_guard'";
  assert.equal(await n(`select 1 from pg_trigger where tgname in (${GUARDAS}) and not tgisinternal`), 3);
  assert.equal((await alternar(U.ADMIN, false)).ok, false);
  await db.exec(readFileSync(ROLLBACK, "utf8"));
  assert.equal(await n(`select 1 from pg_trigger where tgname in (${GUARDAS}) and not tgisinternal`), 0);
  assert.equal(await n("select 1 from pg_proc where proname in ('appointment_offering_active_guard','appointment_definition_guard','appointment_payment_offering_active_guard','appointment_require_owner','appointment_offering_kind')"), 0);
  assert.equal((await alternar(U.ADMIN, false)).ok, true, "sem a guarda, volta ao comportamento anterior");
  assert.equal(await n("select 1 from public.appointment_service_prices"), 1);
}));

test("sem contorno em dois passos: admin não troca atividade, tipo nem apaga para esconder o atendimento", () => tx(async () => {
  await seed();
  await db.query("insert into public.op_records(collection,id,document) values('activity_definitions','def-curso',jsonb_build_object('id','def-curso','title','Curso','kind','course'))");
  const rev = async () => (await um("select revision from public.op_meta where id=1")).revision;
  const op = async (uid, tabela, id, depois) => as(uid, "select public.op_apply($1::bigint,$2,$3,'{\"id\":\"x\"}'::jsonb,'{}'::jsonb,$4::jsonb) r",
    [await rev(), `k-${Math.random()}`, tabela === "activity_offerings" ? "offering.save" : "definition.save", JSON.stringify([{ table: tabela, id, after: depois }])]);
  const def = (await um("select document from public.op_records where collection='activity_definitions' and id=$1", [DEF])).document;
  const of = await oferta();
  for (const [rotulo, r] of [
    ["trocar a atividade da oferta e desativar", await op(U.ADMIN, "activity_offerings", OFFER, { ...of, definition_id: "def-curso", active: false })],
    ["trocar só a atividade da oferta", await op(U.ADMIN, "activity_offerings", OFFER, { ...of, definition_id: "def-curso" })],
    ["trocar o tipo da atividade", await op(U.ADMIN, "activity_definitions", DEF, { ...def, kind: "course" })],
    ["apagar a atividade", await op(U.ADMIN, "activity_definitions", DEF, null)],
    ["apagar a oferta", await op(U.ADMIN, "activity_offerings", OFFER, null)],
  ]) { assert.equal(r.ok, false, rotulo); assert.equal(r.code, "42501", rotulo); }
  assert.deepEqual(await oferta(), of, "nada mudou");
  const renomear = await op(U.ADMIN, "activity_definitions", DEF, { ...def, title: "Meditação guiada", duration_minutes: 45 });
  assert.equal(renomear.ok, true, "editar título e duração continua livre: " + renomear.message);
  const cursoKind = await op(U.ADMIN, "activity_definitions", "def-curso", { id: "def-curso", title: "Curso", kind: "workshop" });
  assert.equal(cursoKind.ok, true, "mudar o tipo de atividade que não é atendimento continua livre: " + cursoKind.message);
  assert.equal((await op(U.OWNER, "activity_definitions", DEF, { ...def, kind: "course" })).ok, true, "o Owner pode");
}));

test("webhook e reconciliação continuam funcionando em cobrança existente de oferta desativada", () => tx(async () => {
  await seed();
  assert.equal((await as(U.OWNER, "select public.admin_set_pay_offering_policy($1,true,true)", [OFFER])).ok, true);
  await db.exec("update public.pay_runtime_settings set charges_enabled=true");
  const a = await pedidoReservado(U.CLIENT, 3);
  const pay = (await as(U.CLIENT, "select public.pay_prepare_appointment_payment($1,$2,$3::uuid,30) r", [U.CLIENT, a.req, KEY], "service_role")).rows[0].r;
  const prov = `pay_${pay.id.slice(0, 8)}`;
  const reg = await as(U.CLIENT, "select public.pay_register_provider_charge($1::uuid,$2,'000201',now() + interval '1 day') v", [pay.id, prov], "service_role");
  assert.equal(reg.ok, true, reg.message);
  assert.equal((await alternar(U.OWNER, false)).ok, true);
  const fila = await as(U.OWNER, "select * from public.pay_list_reconcilable(now() + interval '2 hours', 10)", [], "service_role");
  assert.equal(fila.ok, true, fila.message);
  assert.equal(fila.rows.length, 1, "a reconciliação ainda enxerga a cobrança");
  const evento = await as(U.OWNER, "select public.pay_apply_webhook_event('evt_atend01','PAYMENT_RECEIVED','2026-11-25 10:00:00',$1,$2,15000,null,'X','PIX') v", [prov, pay.external_reference], "service_role");
  assert.equal(evento.ok, true, evento.message);
  assert.equal(evento.rows[0].v.resultado, "aplicado");
  assert.notEqual((await um("select status from public.appointment_payments where id=$1", [pay.id])).status, "aguardando_pagamento", "o webhook atualizou a cobrança existente");
  assert.equal(await n("select 1 from public.appointment_payments"), 1);
}));

test("reativar só devolve horário futuro ainda válido; charges_enabled=false segue obrigatório", () => tx(async () => {
  await seed();
  const vencido = (await criarHorario(U.OWNER, 5)).rows[0].r.id;
  const valido = (await criarHorario(U.OWNER, 7)).rows[0].r.id;
  assert.equal((await alternar(U.OWNER, false)).ok, true);
  await db.query("update public.appointment_slots set starts_at=now() - interval '3 hours', ends_at=now() - interval '2 hours' where id=$1", [vencido]);
  assert.equal((await alternar(U.OWNER, true)).ok, true);
  const lista = (await as(U.CLIENT, "select public.list_available_appointment_slots() l")).rows[0].l;
  assert.deepEqual(lista.map((x) => x.id), [valido], "o horário que venceu durante a desativação não volta");
  assert.equal((await as(U.CLIENT, "select public.submit_appointment_slot_request(gen_random_uuid(), $1::uuid) r", [vencido])).ok, false);
  assert.equal(await n("select 1 from public.pay_offering_policies"), 0, "reativar não habilita Pix");
  const b = await pedidoReservado(U.OTHER, 4);
  await db.query("insert into public.pay_pilot_authorizations(request_id,user_id,expires_at,enabled,created_by) values($1,$2,now()+interval '1 day',true,$3)", [b.req, U.OTHER, U.OWNER]);
  const sem = await as(U.OTHER, "select public.pay_prepare_appointment_payment($1,$2,gen_random_uuid(),30) r", [U.OTHER, b.req], "service_role");
  assert.equal(sem.ok, false); assert.equal(sem.code, "PT503"); assert.match(sem.message, /nao autorizadas/i, "a trava global continua mandando");
  assert.equal(await n("select 1 from public.appointment_payments"), 0);
}));

test("sem auth.uid(): papéis comuns são recusados mesmo com DML e RLS liberados; só manutenção identificada passa", () => tx(async () => {
  await seed();
  /* Defesa em profundidade: libera DML e RLS aos papéis comuns, de modo que SÓ o gatilho os detenha. */
  await db.exec("grant all on public.op_records to anon, authenticated, service_role; create policy t_abre on public.op_records for all to anon, authenticated, service_role using (true) with check (true)");
  const tentativas = (role) => [
    ["desativar", `update public.op_records set document = jsonb_set(document,'{active}','false'::jsonb) where collection='activity_offerings' and id='${OFFER}'`],
    ["trocar atividade", `update public.op_records set document = jsonb_set(document,'{definition_id}','"x"'::jsonb) where collection='activity_offerings' and id='${OFFER}'`],
    ["trocar o tipo", `update public.op_records set document = jsonb_set(document,'{kind}','"course"'::jsonb) where collection='activity_definitions' and id='${DEF}'`],
    ["apagar a oferta", `delete from public.op_records where collection='activity_offerings' and id='${OFFER}'`],
    ["apagar a atividade", `delete from public.op_records where collection='activity_definitions' and id='${DEF}'`],
  ].map(([nome, sql]) => [role, nome, sql]);
  for (const role of ["anon", "authenticated"]) {
    for (const [r, nome, sql] of tentativas(role)) {
      const x = await as(null, sql, [], r);
      assert.equal(x.ok, false, `${r} sem auth.uid() não pode: ${nome}`);
      assert.equal(x.code, "42501", `${r}/${nome}: ${x.message}`);
    }
  }
  assert.equal((await oferta()).active, undefined, "nada mudou");
  assert.equal((await um("select document->>'kind' k from public.op_records where collection='activity_definitions' and id=$1", [DEF])).k, "appointment");
  /* Manutenção explicitamente privilegiada continua possível (e reversível). */
  const svc = await as(null, `update public.op_records set document = jsonb_set(document,'{active}','false'::jsonb) where collection='activity_offerings' and id='${OFFER}'`, [], "service_role");
  assert.equal(svc.ok, true, svc.message);
  await db.exec(`update public.op_records set document = jsonb_set(document,'{active}','true'::jsonb) where collection='activity_offerings' and id='${OFFER}'`);
  assert.equal((await oferta()).active, true, "sessão de manutenção (postgres) segue livre");
}));

test("a migration identifica a manutenção por papel explícito, não por 'sem usuário'", () => {
  const sql = readFileSync(MIGRACAO, "utf8").replace(/--.*$/gm, "");
  const corpo = sql.slice(sql.indexOf("function public.appointment_require_owner"), sql.indexOf("revoke all on function public.appointment_require_owner"));
  assert.match(corpo, /service_role/); assert.match(corpo, /session_user/);
  assert.doesNotMatch(corpo, /auth\.uid\(\)\)\s+is not null and not/, "não aceita uid nulo como autorização por si só");
});
