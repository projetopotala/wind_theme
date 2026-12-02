// PAG-SEC-01: pre-pagamento no servidor (confirmacao, cancelamento e acesso as salas). Isolado (PGlite), sem dados reais.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const DIR = new URL("../../supabase/migrations/", import.meta.url);
const MIGRACAO = new URL("../../supabase/migrations/202612020001_pag_sec01_prepagamento_salas.sql", import.meta.url);
const ROLLBACK = new URL("../../supabase/rollbacks/202612020001_rollback_pag_sec01_prepagamento_salas.sql", import.meta.url);
const U = {
  OWNER: "00000000-0000-0000-0000-0000000000f1", CLIENT: "00000000-0000-0000-0000-0000000000a1",
  OTHER: "00000000-0000-0000-0000-0000000000b1", PROFU: "00000000-0000-0000-0000-0000000000c1",
};
const OFFER = "sec01-oferta", OFFER2 = "sec01-oferta-2", PROF = "sec01-prof", DEF = "sec01-def";

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth; create schema extensions; create schema storage;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz default now(),deleted_at timestamptz,raw_user_meta_data jsonb default '{}'::jsonb);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
create function auth.jwt() returns jsonb language sql stable as $$select '{}'::jsonb$$;
create function auth.role() returns text language sql stable as $$select 'authenticated'$$;
create table storage.buckets(id text primary key,name text,public boolean default false,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,owner uuid,owner_id text,metadata jsonb);
alter table storage.objects enable row level security; create function storage.foldername(name text) returns text[] language sql immutable as $$select string_to_array(name,'/')$$;
alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
alter default privileges in schema public grant all on functions to anon,authenticated,service_role;
alter default privileges in schema public grant all on sequences to anon,authenticated,service_role;`);
for (const file of readdirSync(DIR).sort()) await db.exec(readFileSync(new URL(file, DIR), "utf8"));
await db.exec("grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role");
for (const [id, nome] of [[U.OWNER, "owner"], [U.CLIENT, "cliente"], [U.OTHER, "outro"], [U.PROFU, "prof"]])
  await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${nome}@sec01.test`]);
await db.query("insert into public.users(id,role,name,email,active) values($1,'owner','Owner','owner@sec01.test',true)", [U.OWNER]);
after(async () => db.close());

async function as(uid, sql, p = [], role = "authenticated") {
  await db.exec("savepoint q");
  try {
    await db.exec(`set local role ${role}`); await db.query("select set_config('test.uid',$1,true)", [uid ?? ""]);
    const r = await db.query(sql, p);
    await db.exec("reset role"); await db.query("select set_config('test.uid','',true)"); await db.exec("release savepoint q");
    return { ok: true, rows: r.rows };
  } catch (e) {
    await db.exec("rollback to savepoint q"); await db.exec("reset role"); await db.query("select set_config('test.uid','',true)");
    return { ok: false, code: e.code, message: String(e.message) };
  }
}
async function falha(sql, p = []) {
  await db.exec("savepoint f");
  try { await db.query(sql, p); await db.exec("release savepoint f"); return null; }
  catch (e) { await db.exec("rollback to savepoint f"); return { code: e.code, message: String(e.message) }; }
}
async function tx(fn) { await db.exec("begin"); try { return await fn(); } finally { await db.exec("rollback"); } }
const um = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const futuro = (min) => new Date(Date.now() + min * 60000).toISOString();
let seq = 0; const proximoInicio = () => 10 + 130 * ++seq;

async function base({ politica = null, ofertas = [OFFER] } = {}) {
  await db.query("insert into public.op_records(collection,id,document) values('profiles',$1::text,jsonb_build_object('id',$1::text,'display_name','Profissional','active',true,'published',true,'roles',jsonb_build_array('professional')))", [PROF]);
  await db.query("insert into public.op_records(collection,id,document) values('profiles',$1::text,jsonb_build_object('id',$1::text,'display_name','Cliente','email','cliente@sec01.test','active',true,'roles',jsonb_build_array('client')))", [U.CLIENT]);
  await db.query("insert into public.op_records(collection,id,document) values('activity_definitions',$1::text,jsonb_build_object('id',$1::text,'kind','appointment','title','Atendimento'))", [DEF]);
  for (const o of ofertas) {
    await db.query("insert into public.op_records(collection,id,document) values('activity_offerings',$1::text,jsonb_build_object('id',$1::text,'title','Atendimento','definition_id',$2::text,'mode','online','capacity',1,'active',true,'published',true,'professional_id',$3::text))", [o, DEF, PROF]);
    await db.query("insert into public.appointment_service_prices(offering_id,amount_cents,active) values($1,15000,true)", [o]);
  }
  if (politica) await politicaOferta(OFFER, politica.enabled ?? true, politica.prepay ?? true);
}
const politicaOferta = (o, enabled, prepay = true) => as(U.OWNER, "select public.admin_set_pay_offering_policy($1,$2,$3) r", [o, enabled, prepay]);
async function pedido({ cliente = U.CLIENT, oferta = OFFER } = {}) {
  return (await um("insert into public.appointment_requests(idempotency_key,service,modality,requester_name,contact_type,contact,preferred_date,preferred_period,requester_user_id,offering_id) values(gen_random_uuid(),'Atendimento','online','Cliente','email','cliente@sec01.test',current_date+3,'tarde',$1,$2) returning id", [cliente, oferta])).id;
}
async function cobranca(req, status, { outcome = "pendente", oferta = OFFER, cliente = U.CLIENT } = {}) {
  await db.exec("set session_replication_role=replica");
  const pay = await um(`insert into public.appointment_payments(request_id,client_id,offering_id,idempotency_key,external_reference,provider_payment_id,amount_cents,due_date,hold_expires_at,status,reservation_outcome,received_at)
    values($1,$2,$3,gen_random_uuid(),'appointment:'||gen_random_uuid()::text,'pay_'||replace(gen_random_uuid()::text,'-',''),15000,current_date+1,now()+interval '30 minutes',$4,$5,case when $4='recebido' then now() end) returning id`, [req, cliente, oferta, status, outcome]);
  await db.exec("set session_replication_role=origin");
  return pay.id;
}
const confirmar = (req, { uid = U.OWNER, inicio = proximoInicio(), off = OFFER } = {}) => as(uid,
  `select public.confirm_appointment_request_reservation($1::uuid,(select updated_at from public.appointment_requests where id=$1::uuid),$2,$3::jsonb) r`,
  [req, `sec01-${Math.random()}`, JSON.stringify({ offering_id: off, professional_profile_id: PROF, client_profile_id: U.CLIENT, starts_at: futuro(inicio), ends_at: futuro(inicio + 60) })]);
const estadoPedido = (req) => um("select status, reservation_schedule_id from public.appointment_requests where id=$1", [req]);
const sala = async (req, uid = U.CLIENT) => (await as(uid, "select public.appointment_room_context($1) c", [req])).rows?.[0]?.c;

// ---------- confirmacao ----------
test("oferta com pre-pagamento: sem cobranca a confirmacao e barrada em qualquer caminho e nada muda", () => tx(async () => {
  await base({ politica: {} });
  const req = await pedido();
  const r = await confirmar(req);
  assert.equal(r.ok, false); assert.equal(r.code, "PT402"); assert.match(r.message, /pagamento/i);
  assert.deepEqual(await estadoPedido(req), { status: "recebida", reservation_schedule_id: null });
  // contorno direto (UPDATE de administrador / funcao interna): o gatilho vale para todos
  await db.exec("set session_replication_role=replica");
  await db.query("insert into public.op_records(collection,id,document) values('schedule_items','sec01-x',jsonb_build_object('id','sec01-x','title','a','kind','appointment','status','booked'))");
  await db.exec("set session_replication_role=origin");
  const direto = await falha("update public.appointment_requests set reservation_schedule_id='sec01-x', status='encerrada' where id=$1", [req]);
  assert.equal(direto?.code, "PT402");
  assert.equal((await um("select count(*)::int n from public.appointment_payments")).n, 0, "nenhuma cobranca criada");
}));

test("cada estado de cobranca que nao e 'recebido elegivel' bloqueia a confirmacao, com o motivo certo", () => tx(async () => {
  await base({ politica: {} });
  const casos = [["criando", "pendente", "pending"], ["aguardando_pagamento", "pendente", "pending"], ["em_processamento", "pendente", "pending"],
    ["confirmado", "pendente", "pending"], ["vencido", "pendente", "expired"], ["cancelado", "pendente", "cancelled"], ["estornado", "revisao", "refunded"],
    ["em_contestacao", "revisao", "dispute"], ["divergente", "revisao", "review"], ["recebido", "pagamento_tardio", "review"], ["recebido", "revisao", "review"]];
  for (const [status, outcome, motivo] of casos) {
    const req = await pedido(); await cobranca(req, status, { outcome });
    const r = await confirmar(req);
    assert.equal(r.code, "PT402", `${status}/${outcome}`);
    const gate = (await um("select public.pay_prepayment_gate($1,$2,$3,null) g", [req, U.CLIENT, OFFER])).g;
    assert.equal(gate, motivo, `${status}/${outcome}`);
    assert.equal((await estadoPedido(req)).status, "recebida");
  }
}));

test("cobranca recebida e elegivel libera a confirmacao; a unica porta e o estado exigido pelo contrato", () => tx(async () => {
  await base({ politica: {} });
  const req = await pedido(); await cobranca(req, "recebido", { outcome: "elegivel" });
  const r = await confirmar(req);
  assert.equal(r.ok, true, r.message);
  assert.equal((await estadoPedido(req)).status, "encerrada");
}));

test("pagamento de outra oferta ou de outro cliente nao vale para este pedido", () => tx(async () => {
  await base({ politica: {}, ofertas: [OFFER, OFFER2] });
  const a = await pedido(); await cobranca(a, "recebido", { outcome: "elegivel", oferta: OFFER2 });
  assert.equal((await confirmar(a)).code, "PT402", "cobranca recebida de outra oferta");
  const b = await pedido(); await cobranca(b, "recebido", { outcome: "elegivel", cliente: U.OTHER });
  assert.equal((await confirmar(b)).code, "PT402", "cobranca recebida de outro cliente");
  const c = await pedido(); await cobranca(c, "recebido", { outcome: "elegivel" });
  assert.equal((await confirmar(c)).ok, true, "controle: a cobranca certa passa");
  // pagamento de um pedido nao libera outro pedido da mesma pessoa
  const d = await pedido();
  assert.equal((await confirmar(d)).code, "PT402");
}));

test("sem politica, politica desligada ou sem exigencia de pre-pagamento: nada muda (sem regressao)", () => tx(async () => {
  await base({ ofertas: [OFFER, OFFER2] });
  assert.equal((await confirmar(await pedido())).ok, true, "oferta sem politica");
  await politicaOferta(OFFER, true, false);
  assert.equal((await confirmar(await pedido())).ok, true, "politica sem exigir pre-pagamento");
  await politicaOferta(OFFER, false, true);
  assert.equal((await confirmar(await pedido())).ok, true, "politica desabilitada");
  await politicaOferta(OFFER2, true, true);
  assert.equal((await confirmar(await pedido({ oferta: OFFER2 }), { off: OFFER2 })).code, "PT402", "controle: outra oferta com exigencia");
}));

test("RPC de confirmacao segue restrita: cliente e anonimo nao confirmam; replay idempotente e segunda reserva continuam", () => tx(async () => {
  await base({ politica: {} });
  const req = await pedido(); await cobranca(req, "recebido", { outcome: "elegivel" });
  assert.equal((await confirmar(req, { uid: U.CLIENT })).code, "42501");
  assert.equal((await confirmar(req, { uid: null })).ok, false);
  const chave = "sec01-fixa";
  const args = [req, chave, JSON.stringify({ offering_id: OFFER, professional_profile_id: PROF, client_profile_id: U.CLIENT, starts_at: futuro(30), ends_at: futuro(90) })];
  const sql = "select public.confirm_appointment_request_reservation($1::uuid,(select updated_at from public.appointment_requests where id=$1::uuid),$2,$3::jsonb) r";
  const antes = (await um("select updated_at from public.appointment_requests where id=$1", [req])).updated_at;
  const um1 = await as(U.OWNER, sql, args); assert.equal(um1.ok, true, um1.message);
  const replay = await as(U.OWNER, "select public.confirm_appointment_request_reservation($1::uuid,$4::timestamptz,$2,$3::jsonb) r", [...args, antes]);
  assert.equal(replay.ok, true, "mesma chave devolve o resultado gravado");
  assert.equal((await confirmar(req)).ok, false, "pedido ja reservado nao reserva de novo");
}));

// ---------- sala ----------
async function confirmadoSemGate(req, { inicio = 5, confirmadoEm = null } = {}) {
  seq += 1;
  // simula estado ja existente no banco (confirmado antes da regra): desliga so o gatilho novo, dentro da transacao
  await db.exec("alter table public.appointment_requests disable trigger appointment_requests_pay_guard_confirm");
  const r = await confirmar(req, { inicio }); assert.equal(r.ok, true, r.message);
  await db.exec("alter table public.appointment_requests enable trigger appointment_requests_pay_guard_confirm");
  if (confirmadoEm) await db.query("update public.appointment_requests set reservation_confirmed_at=$2 where id=$1", [req, confirmadoEm]);
}

test("sala: consulta confirmada depois da politica, sem pagamento, nao abre; com pagamento recebido abre", () => tx(async () => {
  await base({ politica: {} });
  const req = await pedido(); await confirmadoSemGate(req);
  assert.deepEqual({ s: (await sala(req)).state, r: (await sala(req)).reason }, { s: "payment_required", r: "no_payment" });
  const pend = await cobranca(req, "aguardando_pagamento");
  assert.equal((await sala(req)).reason, "pending");
  await db.query("update public.appointment_payments set status='recebido', reservation_outcome='elegivel', received_at=now() where id=$1", [pend]);
  assert.equal((await sala(req)).state, "open");
  await db.query("update public.appointment_payments set status='estornado', reservation_outcome='revisao' where id=$1", [pend]);
  assert.equal((await sala(req)).state, "payment_required", "estorno fecha a sala");
}));

test("sala: tentativa direta de acesso (token e mensagens) falha enquanto exige pagamento; so o dono da consulta e nenhuma outra pessoa", () => tx(async () => {
  await base({ politica: {} });
  const req = await pedido(); await confirmadoSemGate(req);
  const token = await as(U.CLIENT, "select public.issue_appointment_room_access($1) r", [req]);
  assert.equal(token.code, "P0001"); assert.match(token.message, /payment_required/);
  assert.equal((await as(U.CLIENT, "select public.list_appointment_room_messages($1,0) r", [req])).code, "P0001");
  assert.equal((await as(U.CLIENT, "select public.post_appointment_room_message($1,'oi') r", [req])).code, "P0001");
  assert.equal((await as(U.OTHER, "select public.issue_appointment_room_access($1) r", [req])).code, "42501", "outra pessoa: negado");
  assert.equal((await as(null, "select public.issue_appointment_room_access($1) r", [req], "anon")).ok, false, "anonimo: negado");
  assert.equal((await um("select count(*)::int n from public.appointment_room_sessions")).n, 0, "nenhuma sala/sessao criada");
  await cobranca(req, "recebido", { outcome: "elegivel" });
  assert.equal((await as(U.CLIENT, "select public.issue_appointment_room_access($1) r", [req])).ok, true);
}));

test("sala: pagamento existente nao libera horario nao confirmado nem fora da janela", () => tx(async () => {
  await base({ politica: {} });
  const naoConfirmado = await pedido(); await cobranca(naoConfirmado, "recebido", { outcome: "elegivel" });
  assert.equal((await sala(naoConfirmado)).state, "not_confirmed", "pago, mas horario nao confirmado");
  const cedo = await pedido(); await cobranca(cedo, "recebido", { outcome: "elegivel" });
  assert.equal((await confirmar(cedo, { inicio: 180 })).ok, true);
  assert.equal((await sala(cedo)).state, "too_early", "pago e confirmado, mas fora da janela");
  const expirada = await pedido(); await cobranca(expirada, "recebido", { outcome: "elegivel" });
  assert.equal((await confirmar(expirada, { inicio: 10 })).ok, true);
  await db.query("update public.op_records set document=jsonb_set(jsonb_set(document,'{starts_at}',to_jsonb($2::text)),'{ends_at}',to_jsonb($3::text)) where collection='schedule_items' and document->>'appointment_request_id'=$1", [expirada, new Date(Date.now() - 4 * 3600e3).toISOString(), new Date(Date.now() - 3 * 3600e3).toISOString()]);
  assert.equal((await sala(expirada)).state, "expired");
}));

// ---------- legado ----------
test("legado: consulta confirmada antes de a politica estar em vigor segue liberada, sem cobranca retroativa; a posterior nao", () => tx(async () => {
  await base();
  const antiga = await pedido(); assert.equal((await confirmar(antiga, { inicio: 5 })).ok, true);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal((await politicaOferta(OFFER, true, true)).ok, true);
  assert.equal((await sala(antiga)).state, "open", "legado preservado");
  assert.equal((await um("select public.pay_prepayment_gate($1,$2,$3,(select reservation_confirmed_at from public.appointment_requests where id=$1)) g", [antiga, U.CLIENT, OFFER])).g, "legacy");
  assert.equal((await um("select count(*)::int n from public.appointment_payments")).n, 0, "nenhuma cobranca retroativa");
  const nova = await pedido(); assert.equal((await confirmar(nova)).code, "PT402", "apos a politica: exige pagamento");
}));

test("legado: politica ligada, desligada e religada decide pela data de cada confirmacao (trilha auditavel)", () => tx(async () => {
  await base(); const T = async () => new Promise((r) => setTimeout(r, 15));
  await politicaOferta(OFFER, true, true); await T();
  await politicaOferta(OFFER, false, true); await T();
  const durante = await pedido(); assert.equal((await confirmar(durante, { inicio: 5 })).ok, true, "politica desligada: confirma");
  await T(); await politicaOferta(OFFER, true, true); await T();
  assert.equal((await sala(durante)).state, "open", "confirmada na janela desligada = legado");
  const depois = await pedido(); await confirmadoSemGate(depois, { inicio: 400 });
  assert.equal((await sala(depois)).state, "payment_required", "confirmada com a politica em vigor");
}));

test("legado sem prova de data: falha fechada (nao ha regra arbitraria)", () => tx(async () => {
  await base();
  const req = await pedido(); assert.equal((await confirmar(req)).ok, true);
  await db.exec("set session_replication_role=replica");
  await db.query("insert into public.pay_offering_policies(offering_id,enabled,require_prepayment,updated_by) values($1,true,true,$2)", [OFFER, U.OWNER]);
  await db.exec("set session_replication_role=origin");
  assert.equal((await sala(req)).state, "payment_required", "politica sem trilha de auditoria: nao se presume legado");
}));

// ---------- cancelamento ----------
test("cancelamento pelo cliente: sem cobranca ou com cobranca encerrada libera o horario; cobranca ativa bloqueia e preserva tudo", () => tx(async () => {
  await base({ politica: {} });
  const ativos = ["criando", "aguardando_pagamento", "em_processamento", "confirmado", "recebido", "vencido", "em_contestacao", "divergente"];
  for (const status of ativos) {
    const req = await pedido(); await cobranca(req, status, { outcome: status === "recebido" ? "elegivel" : "pendente" });
    const r = await as(U.CLIENT, "select public.cancel_my_appointment_request($1) r", [req]);
    assert.equal(r.code, "PT409", status); assert.match(r.message, /cobranca|pagamento/i);
    assert.equal((await estadoPedido(req)).status, "recebida", `${status}: pedido preservado`);
  }
  for (const status of ["cancelado", "estornado"]) {
    const req = await pedido(); await cobranca(req, status);
    assert.equal((await as(U.CLIENT, "select public.cancel_my_appointment_request($1) r", [req])).ok, true, status);
  }
  const semCobranca = await pedido();
  assert.equal((await as(U.CLIENT, "select public.cancel_my_appointment_request($1) r", [semCobranca])).ok, true);
  const outro = await pedido();
  assert.equal((await as(U.OTHER, "select public.cancel_my_appointment_request($1) r", [outro])).code, "42501", "pedido de outra pessoa");
}));

test("cancelamento: caminho administrativo direto tambem barra cobranca ativa; liberacao por prazo continua so com cobranca cancelada", () => tx(async () => {
  await base({ politica: {} });
  const req = await pedido(); const pay = await cobranca(req, "aguardando_pagamento");
  const direto = await falha("update public.appointment_requests set status='cancelada', cancelled_at=now() where id=$1", [req]);
  assert.equal(direto?.code, "PT409");
  await db.query("update public.appointment_payments set status='cancelado', hold_expires_at=now()-interval '1 hour' where id=$1", [pay]);
  const lib = await as(null, "select public.pay_release_expired_hold($1, now()) v", [pay], "service_role");
  assert.equal(lib.rows[0].v, "liberada"); assert.equal((await estadoPedido(req)).status, "cancelada");
}));

// ---------- ordem de eventos (a concorrencia real de conexoes nao cabe no PGlite; aqui, as intercalacoes possiveis) ----------
test("intercalacao: pagamento recebido depois do cancelamento vira pagamento tardio; cancelar depois do recebimento e barrado", () => tx(async () => {
  await base({ politica: {} });
  const evento = (id, ev, provider) => as(null, "select public.pay_apply_webhook_event($1,$2,'2026-12-02T10:00:00Z',$3,null,15000,15000,'RECEIVED','PIX') r", [id, ev, provider], "service_role");
  const a = await pedido(); const pa = await cobranca(a, "cancelado");
  await as(U.CLIENT, "select public.cancel_my_appointment_request($1) r", [a]);
  const prov = (await um("select provider_payment_id p from public.appointment_payments where id=$1", [pa])).p;
  await db.query("update public.appointment_payments set status='aguardando_pagamento' where id=$1", [pa]);
  assert.equal((await evento("e1", "PAYMENT_RECEIVED", prov)).ok, true);
  assert.equal((await um("select reservation_outcome o from public.appointment_payments where id=$1", [pa])).o, "pagamento_tardio");
  const b = await pedido();
  const slot = (await um("insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,status,held_by_request_id,created_by) values($1,$2,now()+interval '3 days',now()+interval '3 days 1 hour','held',$3,$4) returning id", [OFFER, PROF, b, U.OWNER])).id;
  await db.query("update public.appointment_requests set appointment_slot_id=$1 where id=$2", [slot, b]);
  const pb = await cobranca(b, "aguardando_pagamento");
  const provB = (await um("select provider_payment_id p from public.appointment_payments where id=$1", [pb])).p;
  assert.equal((await evento("e2", "PAYMENT_RECEIVED", provB)).ok, true);
  assert.equal((await um("select reservation_outcome o from public.appointment_payments where id=$1", [pb])).o, "elegivel");
  assert.equal((await as(U.CLIENT, "select public.cancel_my_appointment_request($1) r", [b])).code, "PT409", "recebido: cancelar e barrado");
  const ok = await confirmar(b); assert.equal(ok.ok, true, ok.message);
  assert.equal((await evento("e3", "PAYMENT_REFUNDED", provB)).ok, true);
  assert.equal((await sala(b)).state, "payment_required", "estorno depois da reserva fecha a sala (revisao do Owner)");
}));

// ---------- privilegios e contrato ----------
test("funcoes novas: sem EXECUTE para anonimo e autenticado; SECURITY DEFINER com search_path vazio", () => tx(async () => {
  for (const f of ["pay_prepayment_gate(uuid,uuid,text,timestamptz)", "pay_prepayment_in_force_at(text,timestamptz)", "pay_guard_request_confirmation()", "pay_guard_request_cancellation()"]) {
    const v = await um("select has_function_privilege('anon',$1,'execute') a, has_function_privilege('authenticated',$1,'execute') u, (select prosecdef from pg_proc where oid=$1::regprocedure) d, (select proconfig::text from pg_proc where oid=$1::regprocedure) c", [`public.${f}`]);
    assert.deepEqual([v.a, v.u, v.d], [false, false, true], f); assert.match(v.c, /search_path/, f);
  }
  const bloqueio = await as(U.CLIENT, "select public.pay_prepayment_gate(gen_random_uuid(),null,null,null) g");
  assert.equal(bloqueio.ok, false); assert.equal(bloqueio.code, "42501");
  assert.equal((await um("select has_function_privilege('anon','public.appointment_room_context(uuid)','execute') a, has_function_privilege('authenticated','public.appointment_room_context(uuid)','execute') u")).a, false);
}));

test("a migration nao toca dados, precos, politicas, cobrancas nem Pix; o rollback desfaz tudo e restaura a sala de producao", () => {
  const sql = readFileSync(MIGRACAO, "utf8").replace(/--.*$/gm, "");
  assert.ok(!/\b(insert\s+into|update\s+public\.|delete\s+from|truncate|alter\s+table|drop\s+table|cron\.|create\s+extension)\b/i.test(sql));
  assert.ok(!/appointment_service_prices|pay_runtime_settings|charges_enabled/i.test(sql));
  assert.ok(!/security definer(?![^;]*set search_path)/i.test(sql.replace(/SECURITY DEFINER\s+SET search_path TO ''/gi, "security definer set search_path = ''")));
  const roll = readFileSync(ROLLBACK, "utf8").replace(/--.*$/gm, "");
  for (const obj of ["appointment_requests_pay_guard_confirm", "appointment_requests_pay_guard_cancel", "pay_guard_request_confirmation", "pay_guard_request_cancellation", "pay_prepayment_gate", "pay_prepayment_in_force_at", "appointment_room_context"])
    assert.match(roll, new RegExp(obj), `rollback cobre ${obj}`);
  assert.ok(!/payment_required/.test(roll), "rollback devolve a sala ao texto anterior");
});
