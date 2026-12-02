import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const DIR = new URL("../../supabase/migrations/", import.meta.url);
const U = { OWNER: "00000000-0000-0000-0000-0000000000f1", CLIENT: "00000000-0000-0000-0000-0000000000a1", OTHER: "00000000-0000-0000-0000-0000000000b1" };
const OFFER = "pay11-oferta"; const PROF = "pay11-prof";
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
for (const id of Object.values(U)) await db.query("insert into auth.users(id,email) values($1,$2)",[id,`${id.slice(-2)}@pay11.test`]);
await db.query("insert into public.users(id,role,name,email,active) values($1,'owner','Owner','owner@pay11.test',true)",[U.OWNER]);
after(async()=>db.close());
async function as(uid,sql,p=[],role="authenticated"){await db.exec("savepoint q");try{await db.exec(`set local role ${role}`);await db.query("select set_config('test.uid',$1,true)",[uid]);const r=await db.query(sql,p);await db.exec("reset role; release savepoint q");return{ok:true,rows:r.rows};}catch(e){await db.exec("rollback to savepoint q; reset role");return{ok:false,code:e.code,message:String(e.message)};}}
async function tx(fn){await db.exec("begin");try{return await fn();}finally{await db.exec("rollback");}}
const OFFER2 = "ux04-oferta-b"; const PROF2 = "ux04-prof-b";
async function seedBase() {
  await db.query("insert into public.op_records(collection,id,document) values('profiles',$1,jsonb_build_object('display_name','Profissional A','active',true,'published',true,'roles',jsonb_build_array('professional'))),('profiles',$2,jsonb_build_object('display_name','Profissional B','active',true,'published',true,'roles',jsonb_build_array('professional')))", [PROF, PROF2]);
  await db.query("insert into public.op_records(collection,id,document) values('activity_definitions','pay11-def',jsonb_build_object('id','pay11-def','kind','appointment','title','Atendimento'))");
  await db.query("insert into public.op_records(collection,id,document) values('activity_offerings',$1::text,jsonb_build_object('title','Atendimento','definition_id','pay11-def','active',true,'published',true,'mode','online','professional_id',$2::text)),('activity_offerings',$3::text,jsonb_build_object('title','Outro','definition_id','pay11-def','active',true,'published',true,'mode','online','professional_id',$4::text))", [OFFER, PROF, OFFER2, PROF2]);
  await db.query("insert into public.appointment_service_prices(offering_id,amount_cents,active) values($1,15000,true),($2,9000,true)", [OFFER, OFFER2]);
}
async function novoHorario(oferta = OFFER, prof = PROF, dias = 3) {
  return (await db.query("insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,created_by) values($1,$2,now()+make_interval(days=>$3),now()+make_interval(days=>$3)+interval '1 hour',$4) returning id", [oferta, prof, dias, U.OWNER])).rows[0].id;
}
const K = () => crypto.randomUUID();
async function reservar(uid, slot, chave = K()) { return as(uid, "select public.submit_appointment_slot_request($1,$2) v", [chave, slot]); }
async function contexto(uid) { return (await as(uid, "select public.my_appointment_request_context() v")).rows[0].v; }
async function politica(oferta = OFFER) { return as(U.OWNER, "select public.admin_set_pay_offering_policy($1,true,true)", [oferta]); }
const ligar = () => db.exec("update public.pay_runtime_settings set charges_enabled=true");
const binding = async (req) => (await as(U.CLIENT, "select public.pay_request_binding($1) v", [req], "service_role")).rows[0].v;
const permitida = async (uid, req) => (await as(uid, "select public.pay_charge_allowed($1,$2) v", [uid, req], "service_role")).rows[0].v;

test("reserva valida: horario publicado vira 'held' preso ao pedido e o contexto liga cliente, oferta, profissional, horario e valor oficial", () => tx(async () => {
  await seedBase(); const slot = await novoHorario();
  const r = await reservar(U.CLIENT, slot); assert.equal(r.ok, true, r.message);
  const req = r.rows[0].v.id;
  const s = (await db.query("select status, held_by_request_id from public.appointment_slots where id=$1", [slot])).rows[0];
  assert.deepEqual([s.status, s.held_by_request_id], ["held", req]);
  const c = (await contexto(U.CLIENT))[0];
  assert.equal(c.request_id, req); assert.equal(c.offering_id, OFFER); assert.equal(c.professional_profile_id, PROF);
  assert.equal(c.professional_name, "Profissional A"); assert.equal(c.amount_cents, 15000); assert.ok(c.starts_at);
  assert.equal(c.stage, "aguardando_confirmacao"); assert.equal(c.prepayment_required, false);
  assert.equal(JSON.stringify(c).includes("payment_id"), false);
}));

test("horario indisponivel, vencido e reserva duplicada: PT409 e nenhum segundo pedido", () => tx(async () => {
  await seedBase(); const slot = await novoHorario(); const passado = await novoHorario(OFFER, PROF, 5);
  await db.query("update public.appointment_slots set starts_at=now()-interval '2 hours', ends_at=now()-interval '1 hour' where id=$1", [passado]);
  assert.equal((await reservar(U.CLIENT, slot)).ok, true);
  const outro = await reservar(U.OTHER, slot); assert.equal(outro.ok, false); assert.equal(outro.code, "PT409");
  assert.equal((await reservar(U.OTHER, passado)).code, "PT409");
  assert.equal((await db.query("select count(*)::int n from public.appointment_requests where appointment_slot_id=$1", [slot])).rows[0].n, 1);
  assert.deepEqual(await contexto(U.OTHER), []);
}));

test("reenvio idempotente devolve o mesmo pedido; chave reutilizada em outro horario e recusada", () => tx(async () => {
  await seedBase(); const a = await novoHorario(); const b = await novoHorario(OFFER, PROF, 6); const chave = K();
  const p1 = await reservar(U.CLIENT, a, chave); const p2 = await reservar(U.CLIENT, a, chave);
  assert.equal(p2.rows[0].v.id, p1.rows[0].v.id); assert.equal(p2.rows[0].v.replayed, true);
  assert.equal((await reservar(U.CLIENT, b, chave)).code, "PT409");
  assert.equal((await db.query("select count(*)::int n from public.appointment_requests where requester_user_id=$1", [U.CLIENT])).rows[0].n, 1);
}));

test("dois clientes pelo mesmo horario (serializado: PGlite tem uma conexao so; a protecao real e FOR UPDATE + indice unico parcial)", () => tx(async () => {
  await seedBase(); const slot = await novoHorario();
  const [a, b] = [await reservar(U.CLIENT, slot), await reservar(U.OTHER, slot)];
  assert.equal([a.ok, b.ok].filter(Boolean).length, 1);
  await db.exec("savepoint dup");
  await assert.rejects(db.query("insert into public.appointment_requests(idempotency_key,service,modality,requester_name,contact_type,contact,preferred_date,preferred_period,requester_user_id,offering_id,appointment_slot_id) values(gen_random_uuid(),'Atendimento','online','Cliente Teste','email','x@y.test',current_date+3,'tarde',$1,$2,$3)", [U.OTHER, OFFER, slot]), /unique|duplicate|uniq/i);
  await db.exec("rollback to savepoint dup");
}));

test("pedido sem horario: etapa 'aguardando_horario', nenhuma cobranca possivel e nenhum horario e inventado", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  const r = await as(U.CLIENT, "select public.submit_authenticated_appointment_request($1,$2,'online',current_date+3,'tarde') v", [K(), OFFER]);
  assert.equal(r.ok, true, r.message); const req = r.rows[0].v.id;
  const c = (await contexto(U.CLIENT))[0]; assert.equal(c.stage, "aguardando_horario"); assert.equal(c.starts_at, null);
  assert.equal(await binding(req), "sem_horario");
  assert.equal(await permitida(U.CLIENT, req), false);
  assert.equal((await db.query("select count(*)::int n from public.appointment_slots")).rows[0].n, 0);
  assert.equal((await db.query("select count(*)::int n from public.appointment_payments")).rows[0].n, 0);
}));

test("pre-pagamento obrigatorio: sem trava global 'pagamento_indisponivel'; com trava e vinculo valido 'pagamento_disponivel'", () => tx(async () => {
  await seedBase(); await politica(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  let c = (await contexto(U.CLIENT))[0]; assert.equal(c.prepayment_required, true); assert.equal(c.stage, "pagamento_indisponivel");
  await ligar(); c = (await contexto(U.CLIENT))[0]; assert.equal(c.stage, "pagamento_disponivel");
  assert.equal(await binding(req), "ok");
}));

test("oferta do horario diferente da do pedido: sem cobranca e etapa 'horario_indisponivel'", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  await db.query("update public.appointment_slots set offering_id=$1, professional_profile_id=$2 where id=$3", [OFFER2, PROF2, slot]);
  assert.equal(await binding(req), "oferta_diferente");
  assert.equal(await permitida(U.CLIENT, req), false);
  const c = (await contexto(U.CLIENT))[0]; assert.equal(c.stage, "horario_indisponivel"); assert.equal(c.reason, "oferta_diferente");
  const p = await as(U.CLIENT, "select public.pay_prepare_appointment_payment($1,$2,$3) v", [U.CLIENT, req, K()], "service_role");
  assert.equal(p.ok, false); assert.equal(p.code, "PT503");
}));

test("profissional diferente ou sem autorizacao vigente no momento da cobranca bloqueia", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  await db.query("update public.appointment_requests set professional_profile_id=$1 where id=$2", [PROF2, req]);
  assert.equal(await binding(req), "profissional_diferente");
  await db.query("update public.appointment_requests set professional_profile_id=null where id=$1", [req]);
  assert.equal(await binding(req), "ok");
  await db.query("update public.op_records set document=document||'{\"published\":false}'::jsonb where collection='profiles' and id=$1", [PROF]);
  assert.equal(await binding(req), "profissional_nao_autorizado");
  assert.equal(await permitida(U.CLIENT, req), false);
}));

test("oferta sem preco oficial ativo: nao ha cobranca e o contexto nao inventa valor", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  await db.query("update public.appointment_service_prices set active=false where offering_id=$1", [OFFER]);
  assert.equal(await binding(req), "sem_preco");
  const c = (await contexto(U.CLIENT))[0]; assert.equal(c.amount_cents, null); assert.equal(c.stage, "horario_indisponivel");
}));

test("valor vem so do banco: a cobranca usa o preco oficial vigente e nao aceita valor externo", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  const manipulado = await as(U.CLIENT, "select public.pay_prepare_appointment_payment($1,$2,$3,30,99) v", [U.CLIENT, req, K()], "service_role");
  assert.equal(manipulado.ok, false);
  const p = await as(U.CLIENT, "select public.pay_prepare_appointment_payment($1,$2,$3) v", [U.CLIENT, req, K()], "service_role");
  assert.equal(p.ok, true, p.message); assert.equal(p.rows[0].v.amount_cents ?? p.rows[0].v.amount, 15000);
  assert.equal((await contexto(U.CLIENT))[0].stage, "criando_pagamento");
}));

test("outro cliente nao autorizado: sem contexto, sem cobranca", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  assert.deepEqual(await contexto(U.OTHER), []);
  assert.equal(await permitida(U.OTHER, req), false);
  assert.equal((await as(U.OTHER, "select public.pay_prepare_appointment_payment($1,$2,$3) v", [U.OTHER, req, K()], "service_role")).ok, false);
}));

test("oferta sem politica ou sem preco (legado/gratuita): sem exigencia nova e contrato de list_my_appointment_requests intacto", () => tx(async () => {
  await seedBase(); const slot = await novoHorario(); await reservar(U.CLIENT, slot);
  await db.query("update public.appointment_service_prices set active=false where offering_id=$1", [OFFER]);
  const c = (await contexto(U.CLIENT))[0]; assert.equal(c.stage, "aguardando_confirmacao"); assert.equal(c.reason, null);
  const lista = (await as(U.CLIENT, "select public.list_my_appointment_requests() v")).rows[0].v;
  assert.equal(lista.length, 1); assert.equal(lista[0].offering_id, undefined);
}));

test("varredura de reserva sem cobranca: inerte com trava desligada; libera so 'recebida' antiga, sem cobranca, criada depois da politica", () => tx(async () => {
  await seedBase(); await politica();
  const s = [await novoHorario(), await novoHorario(OFFER, PROF, 4), await novoHorario(OFFER, PROF, 5), await novoHorario(OFFER, PROF, 6)];
  const r1 = (await reservar(U.CLIENT, s[0])).rows[0].v.id; const r2 = (await reservar(U.OTHER, s[1])).rows[0].v.id;
  const r3 = (await reservar(U.CLIENT, s[2])).rows[0].v.id; const r4 = (await reservar(U.OTHER, s[3])).rows[0].v.id;
  await db.query("update public.pay_offering_policies set updated_at=now()-interval '10 days'");
  await db.query("update public.appointment_requests set created_at=now()-interval '2 days' where id in ($1,$2,$3)", [r1, r2, r3]);
  await db.query("update public.appointment_requests set status='em_contato' where id=$1", [r3]);
  const varrer = async () => (await as(U.OWNER, "select public.pay_release_unpaid_prepayment_holds() v", [], "service_role")).rows[0].v;
  assert.equal(await varrer(), 0);
  await ligar();
  await db.query("insert into public.appointment_payments(request_id,client_id,offering_id,idempotency_key,external_reference,amount_cents,due_date,hold_expires_at) values($1,$2,$3,gen_random_uuid(),'appointment:ux04',15000,current_date+1,now()+interval '1 hour')", [r2, U.OTHER, OFFER]);
  assert.equal(await varrer(), 1);
  const st = async (id) => (await db.query("select status from public.appointment_requests where id=$1", [id])).rows[0].status;
  assert.deepEqual([await st(r1), await st(r2), await st(r3), await st(r4)], ["cancelada", "recebida", "em_contato", "recebida"]);
  assert.equal((await db.query("select status from public.appointment_slots where id=$1", [s[0]])).rows[0].status, "available");
  assert.equal((await db.query("select status from public.appointment_slots where id=$1", [s[1]])).rows[0].status, "held");
  assert.equal(await varrer(), 0);
  await db.query("update public.pay_offering_policies set updated_at=now()");
  await db.query("update public.appointment_requests set created_at=now()-interval '3 days' where id=$1", [r4]);
  assert.equal(await varrer(), 0);
}));

test("privilegios: binding e varredura nao sao chamaveis por authenticated; anon nao le o contexto", () => tx(async () => {
  await seedBase(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  assert.equal((await as(U.CLIENT, "select public.pay_request_binding($1)", [req])).code, "42501");
  assert.equal((await as(U.CLIENT, "select public.pay_release_unpaid_prepayment_holds()")).code, "42501");
  assert.equal((await as(U.CLIENT, "select public.my_appointment_request_context()", [], "anon")).code, "42501");
}));

/* ---- PAG-UX-04B ---- */
async function cobranca(req, status, outcome = "pendente", amount = 15000) {
  await db.exec("set session_replication_role=replica");
  await db.query("insert into public.appointment_payments(request_id,client_id,offering_id,idempotency_key,external_reference,amount_cents,status,reservation_outcome,due_date,hold_expires_at) values($1,$2,$3,gen_random_uuid(),'appointment:'||gen_random_uuid()::text,$4,$5,$6,current_date+1,now()+interval '1 hour')", [req, U.CLIENT, OFFER, amount, status, outcome]);
  await db.exec("set session_replication_role=origin");
}
const limparCobrancas = async () => { await db.exec("set session_replication_role=replica"); await db.exec("delete from public.appointment_payments"); await db.exec("set session_replication_role=origin"); };

test("matriz financeira: estado do contexto = regra de 'pago' do gate da PAG-SEC-01; so 'recebido + elegivel' vale como pago", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  const matriz = [
    ["criando", "pendente", "criando_pagamento", "pending"], ["aguardando_pagamento", "pendente", "aguardando_pagamento", "pending"],
    ["em_processamento", "pendente", "pagamento_em_processamento", "pending"], ["confirmado", "pendente", "pagamento_identificado", "pending"],
    ["recebido", "elegivel", "pago_aguardando_confirmacao", "paid"], ["recebido", "pagamento_tardio", "pagamento_em_conferencia", "review"],
    ["recebido", "revisao", "pagamento_em_conferencia", "review"], ["recebido", "pendente", "pagamento_em_conferencia", "review"],
    ["divergente", "pendente", "pagamento_em_conferencia", "review"], ["vencido", "pendente", "pagamento_vencido", "expired"],
    ["em_contestacao", "pendente", "pagamento_em_contestacao", "dispute"], ["estornado", "pendente", "pagamento_estornado", "refunded"],
    ["cancelado", "pendente", "pagamento_disponivel", "cancelled"],
  ];
  for (const [status, outcome, etapa, gate] of matriz) {
    await limparCobrancas(); await cobranca(req, status, outcome);
    assert.equal((await contexto(U.CLIENT))[0].stage, etapa, `${status}/${outcome}`);
    const g = (await as(U.CLIENT, "select public.pay_prepayment_gate($1,$2,$3,null) v", [req, U.CLIENT, OFFER], "service_role")).rows[0].v;
    assert.equal(g, gate, `gate ${status}/${outcome}`);
    const pago = (await as(U.CLIENT, "select public.pay_payment_allows_confirmation($1) v", [req], "service_role")).rows[0].v;
    assert.equal((await contexto(U.CLIENT))[0].stage === "pago_aguardando_confirmacao", g === "paid" && pago, `pago ${status}/${outcome}`);
  }
  await limparCobrancas(); await cobranca(req, "cancelado"); await db.exec("update public.pay_runtime_settings set charges_enabled=false");
  assert.equal((await contexto(U.CLIENT))[0].stage, "pagamento_cancelado", "cancelada com cobrancas desligadas");
}));

test("cobranca vencida/cancelada nao libera 'pago'; cobranca viva tem prioridade sobre uma cancelada antiga", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  await cobranca(req, "cancelado"); assert.equal((await contexto(U.CLIENT))[0].stage, "pagamento_disponivel");
  await cobranca(req, "aguardando_pagamento"); assert.equal((await contexto(U.CLIENT))[0].stage, "aguardando_pagamento");
}));

test("preco: sem preco ativo fica 'sem_preco' (null, nunca inventado); cobranca congela o valor mesmo se o catalogo mudar", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  let c = (await contexto(U.CLIENT))[0]; assert.equal(c.price_state, "oficial"); assert.equal(c.charged_amount_cents, null);
  assert.equal((await as(U.CLIENT, "select public.pay_prepare_appointment_payment($1,$2,$3) v", [U.CLIENT, req, K()], "service_role")).ok, true);
  await db.query("update public.appointment_service_prices set amount_cents=20000 where offering_id=$1", [OFFER]);
  c = (await contexto(U.CLIENT))[0]; assert.deepEqual([c.price_state, c.amount_cents, c.charged_amount_cents], ["cobranca", 20000, 15000]);
  await db.query("update public.appointment_service_prices set active=false where offering_id=$1", [OFFER]);
  c = (await contexto(U.CLIENT))[0]; assert.deepEqual([c.amount_cents, c.charged_amount_cents], [null, 15000]);
  await limparCobrancas(); c = (await contexto(U.CLIENT))[0]; assert.equal(c.price_state, "sem_preco");
}));

test("retencao de 30 min: nao libera antes do prazo; libera depois; nunca depois do inicio do horario; horario ja vencido libera", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  await db.query("update public.pay_offering_policies set updated_at=now()-interval '10 days'");
  const s = [await novoHorario(), await novoHorario(OFFER, PROF, 4), await novoHorario(OFFER, PROF, 5), await novoHorario(OFFER, PROF, 6)];
  const r = []; for (const [i, id] of s.entries()) r.push((await reservar(i % 2 ? U.OTHER : U.CLIENT, id)).rows[0].v.id);
  const varrer = async () => (await as(U.OWNER, "select public.pay_release_unpaid_prepayment_holds() v", [], "service_role")).rows[0].v;
  const st = async (id) => (await db.query("select status from public.appointment_requests where id=$1", [id])).rows[0].status;
  await db.query("update public.appointment_requests set created_at=now()-interval '29 minutes' where id=$1", [r[0]]);
  await db.query("update public.appointment_requests set created_at=now()-interval '31 minutes' where id=$1", [r[1]]);
  // horario comeca em 10 min e o pedido tem 5 min: o prazo efetivo e o inicio do horario (futuro), nao libera ainda
  await db.query("update public.appointment_requests set created_at=now()-interval '5 minutes' where id=$1", [r[2]]);
  await db.query("update public.appointment_slots set starts_at=now()+interval '10 minutes', ends_at=now()+interval '70 minutes' where id=$1", [s[2]]);
  // horario ja vencido, pedido recente
  await db.query("update public.appointment_requests set created_at=now()-interval '6 minutes' where id=$1", [r[3]]);
  await db.query("update public.appointment_slots set starts_at=now()-interval '5 minutes', ends_at=now()+interval '55 minutes' where id=$1", [s[3]]);
  assert.equal(await varrer(), 2);
  assert.deepEqual([await st(r[0]), await st(r[1]), await st(r[2]), await st(r[3])], ["recebida", "cancelada", "recebida", "cancelada"]);
}));

test("varredura nunca solta: em_contato, cobranca de qualquer estado (vencida, cancelada, recebida, tardia), politica desligada ou alterada depois do pedido, legado", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  await db.query("update public.pay_offering_policies set updated_at=now()-interval '10 days'");
  const casos = ["em_contato", "vencido", "cancelado", "recebido", "tardio", "politica", "legado"]; const r = {};
  for (const [i, nome] of casos.entries()) r[nome] = (await reservar(i % 2 ? U.OTHER : U.CLIENT, await novoHorario(OFFER, PROF, 3 + i))).rows[0].v.id;
  await db.query("update public.appointment_requests set created_at=now()-interval '2 hours'");
  await db.query("update public.appointment_requests set status='em_contato' where id=$1", [r.em_contato]);
  await cobranca(r.vencido, "vencido"); await cobranca(r.cancelado, "cancelado"); await cobranca(r.recebido, "recebido", "elegivel"); await cobranca(r.tardio, "recebido", "pagamento_tardio");
  await db.query("update public.appointment_requests set created_at=now()-interval '6 days' where id=$1", [r.legado]);
  const varrer = async () => (await as(U.OWNER, "select public.pay_release_unpaid_prepayment_holds() v", [], "service_role")).rows[0].v;
  // a politica passa a valer depois do pedido legado e do pedido 'politica' ser criado? so o legado e anterior
  await db.query("update public.pay_offering_policies set updated_at=now()-interval '1 day'");
  await db.query("update public.appointment_requests set created_at=now()-interval '2 days' where id=$1", [r.politica]);
  assert.equal(await varrer(), 0, "politica mudou depois de todos os pedidos que o 30 min alcancaria");
  await db.query("update public.pay_offering_policies set updated_at=now()-interval '5 days'");
  await db.query("update public.pay_offering_policies set enabled=false");
  assert.equal(await varrer(), 0, "politica desligada");
  await db.query("update public.pay_offering_policies set enabled=true, updated_at=now()-interval '5 days'");
  assert.equal(await varrer(), 1, "so 'politica' (criada 2 dias atras) e liberado; legado e anterior a politica, os demais tem cobranca ou estao em contato");
  const st = async (id) => (await db.query("select status from public.appointment_requests where id=$1", [id])).rows[0].status;
  for (const k of ["em_contato", "vencido", "cancelado", "recebido", "tardio", "legado"]) assert.notEqual(await st(r[k]), "cancelada", k);
}));

test("pedido liberado pela varredura nao aceita nova cobranca (nenhuma cobranca nasce para pedido cancelado)", () => tx(async () => {
  await seedBase(); await politica(); await ligar();
  await db.query("update public.pay_offering_policies set updated_at=now()-interval '10 days'");
  const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  await db.query("update public.appointment_requests set created_at=now()-interval '2 hours' where id=$1", [req]);
  assert.equal((await as(U.OWNER, "select public.pay_release_unpaid_prepayment_holds() v", [], "service_role")).rows[0].v, 1);
  assert.equal((await db.query("select status from public.appointment_slots where id=$1", [slot])).rows[0].status, "available");
  const p = await as(U.CLIENT, "select public.pay_prepare_appointment_payment($1,$2,$3) v", [U.CLIENT, req, K()], "service_role");
  assert.equal(p.ok, false, "pedido cancelado nao gera cobranca");
  assert.equal((await db.query("select count(*)::int n from public.appointment_payments")).rows[0].n, 0);
}));

test("varredura em cobrancas desligadas: inerte, sem retencao nova nem cancelamento (solicitacoes legitimas preservadas)", () => tx(async () => {
  await seedBase(); await politica();
  await db.query("update public.pay_offering_policies set updated_at=now()-interval '10 days'");
  const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  await db.query("update public.appointment_requests set created_at=now()-interval '9 days' where id=$1", [req]);
  assert.equal((await as(U.OWNER, "select public.pay_release_unpaid_prepayment_holds() v", [], "service_role")).rows[0].v, 0);
  assert.equal((await db.query("select status from public.appointment_requests where id=$1", [req])).rows[0].status, "recebida");
}));

test("seguranca: contexto so do auth.uid(); funcoes internas com search_path vazio e sem acesso de cliente/anon", () => tx(async () => {
  await seedBase(); const slot = await novoHorario(); await reservar(U.CLIENT, slot);
  assert.equal((await contexto(U.OTHER)).length, 0); assert.equal((await contexto(U.CLIENT)).length, 1);
  for (const f of ["pay_request_binding(uuid)", "pay_request_payment_state(uuid)", "pay_release_unpaid_prepayment_holds(timestamptz,interval,integer)", "my_appointment_request_context()"]) {
    const row = (await db.query("select p.prosecdef, p.proconfig from pg_proc p where p.oid=$1::regprocedure", [`public.${f}`])).rows[0];
    assert.equal(row.prosecdef, true, f); assert.ok(String(row.proconfig).includes("search_path="), f);
  }
  const x = (await as(U.CLIENT, "select public.pay_request_payment_state($1)", [U.CLIENT])); assert.equal(x.code, "42501");
  assert.equal((await as(U.CLIENT, "select public.my_appointment_request_context()", [], "anon")).code, "42501");
}));

test("pedidos sem pre-pagamento e legados: contexto nunca exige pagamento nem mostra erro", () => tx(async () => {
  await seedBase(); const slot = await novoHorario(); await reservar(U.CLIENT, slot);
  const c = (await contexto(U.CLIENT))[0]; assert.equal(c.stage, "aguardando_confirmacao"); assert.equal(c.payment_state, "nenhum"); assert.equal(c.reason, null);
}));

test("rollback da PAG-UX-04 preserva a PAG-SEC-01 e devolve pay_charge_allowed ao texto da PAY-11", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  const antes = (await db.query("select pg_get_functiondef('public.pay_charge_allowed(uuid,uuid)'::regprocedure) d")).rows[0].d;
  assert.match(antes, /pay_request_binding/);
  const sql = readFileSync(new URL("../../supabase/rollbacks/202612030001_rollback_pag_ux04_vinculo_reserva_pagamento.sql", import.meta.url), "utf8").replace(/^\s*(begin|commit);\s*$/gim, "");
  await db.exec(sql);
  const depois = (await db.query("select pg_get_functiondef('public.pay_charge_allowed(uuid,uuid)'::regprocedure) d")).rows[0].d;
  assert.doesNotMatch(depois, /pay_request_binding/);
  for (const f of ["pay_request_binding(uuid)", "pay_request_payment_ref(uuid)", "pay_request_payment_state(uuid)", "my_appointment_request_context()", "pay_release_unpaid_prepayment_holds(timestamptz,interval,integer)"]) {
    assert.equal((await db.query("select to_regprocedure($1) r", [`public.${f}`])).rows[0].r, null, f);
  }
  for (const f of ["pay_prepayment_gate(uuid,uuid,text,timestamptz)", "pay_room_payment_blocked(uuid)"]) assert.notEqual((await db.query("select to_regprocedure($1) r", [`public.${f}`])).rows[0].r, null, f);
  assert.equal((await db.query("select count(*)::int n from pg_trigger where tgname in ('appointment_requests_pay_guard_confirm','appointment_requests_pay_guard_cancel')")).rows[0].n, 2);
  assert.equal((await as(U.CLIENT, "select public.pay_charge_allowed($1,$2) v", [U.CLIENT, req], "service_role")).rows[0].v, true, "o comportamento anterior volta");
}));

test("casos sem_preco e oferta_inativa continuam bloqueados pelas travas antigas, inclusive no piloto", () => tx(async () => {
  await seedBase(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  await db.query("insert into public.pay_pilot_authorizations(request_id,user_id,expires_at,enabled,created_by) values($1,$2,now()+interval '1 day',true,$3)", [req, U.CLIENT, U.OWNER]);
  await db.query("update public.appointment_service_prices set active=false where offering_id=$1", [OFFER]);
  const semPreco = await as(U.CLIENT, "select public.pay_prepare_appointment_payment($1,$2,$3) v", [U.CLIENT, req, K()], "service_role");
  assert.equal(semPreco.code, "PT422", "piloto sem preco: PT422 (trava antiga)");
  await db.query("update public.appointment_service_prices set active=true where offering_id=$1", [OFFER]);
  await db.exec("set session_replication_role=replica");
  await db.query("update public.op_records set document=document||'{\"active\":false}'::jsonb where collection='activity_offerings' and id=$1", [OFFER]);
  await db.exec("set session_replication_role=origin");
  const inativa = await as(U.CLIENT, "select public.pay_prepare_appointment_payment($1,$2,$3) v", [U.CLIENT, req, K()], "service_role");
  assert.equal(inativa.ok, false); assert.equal(await binding(req), "oferta_inativa");
  assert.equal((await db.query("select count(*)::int n from public.appointment_payments")).rows[0].n, 0, "nenhuma cobranca nasceu");
}));

/* ---- PAG-UX-04B (2): varias cobrancas no mesmo pedido ---- */
async function cobrancaDe(req, status, outcome, amount, cliente = U.CLIENT, oferta = OFFER, idadeMin = 0) {
  await db.exec("set session_replication_role=replica");
  await db.query("insert into public.appointment_payments(request_id,client_id,offering_id,idempotency_key,external_reference,amount_cents,status,reservation_outcome,due_date,hold_expires_at,created_at) values($1,$2,$3,gen_random_uuid(),'appointment:'||gen_random_uuid()::text,$4,$5,$6,current_date+1,now()+interval '1 hour',now()-make_interval(mins=>$7))", [req, cliente, oferta, amount, status, outcome, idadeMin]);
  await db.exec("set session_replication_role=origin");
}
const refDe = async (req) => (await as(U.CLIENT, "select public.pay_request_payment_ref($1) v", [req], "service_role")).rows[0].v;
const gateDe = async (req) => (await as(U.CLIENT, "select public.pay_prepayment_gate($1,$2,$3,null) v", [req, U.CLIENT, OFFER], "service_role")).rows[0].v;

test("historico de cobrancas: estado e valor congelado saem da MESMA cobranca de referencia, a mesma do gate", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  // paga e elegivel (antiga, 15000) + estorno posterior de outro valor (22000) + cancelada ainda mais recente (33000)
  await cobrancaDe(req, "recebido", "elegivel", 15000, U.CLIENT, OFFER, 90);
  await cobrancaDe(req, "estornado", "pendente", 22000, U.CLIENT, OFFER, 60);
  await cobrancaDe(req, "cancelado", "pendente", 33000, U.CLIENT, OFFER, 1);
  const ref = (await db.query("select id, amount_cents from public.appointment_payments where request_id=$1 and status='recebido'", [req])).rows[0];
  assert.equal(await refDe(req), ref.id, "a referencia e a cobranca paga e elegivel, nao a mais recente");
  assert.equal(await gateDe(req), "paid");
  const c = (await contexto(U.CLIENT))[0];
  assert.equal(c.payment_state, "recebido_elegivel");
  assert.equal(c.stage, "pago_aguardando_confirmacao");
  assert.equal(c.charged_amount_cents, 15000, "valor congelado da cobranca paga, nunca do estorno ou do cancelamento");
  assert.equal(c.price_state, "cobranca");
  assert.equal(c.amount_cents, 15000);
}));

test("so historico encerrado (cancelada/estornada): nenhum valor de cobranca e exibido e o preco volta ao oficial", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  await cobrancaDe(req, "estornado", "pendente", 22000, U.CLIENT, OFFER, 60);
  await cobrancaDe(req, "cancelado", "pendente", 33000, U.CLIENT, OFFER, 1);
  const c = (await contexto(U.CLIENT))[0];
  assert.equal(c.charged_amount_cents, null, "sem cobranca viva nao ha valor congelado a pagar");
  assert.equal(c.price_state, "oficial");
  assert.equal(c.amount_cents, 15000);
  assert.equal(c.payment_state, "estornado", "a referencia segue a prioridade do gate: estorno antes de cancelamento");
  assert.equal(await gateDe(req), "refunded");
}));

test("cobranca viva vencida com valor diferente do catalogo: paga-se o valor congelado e a divergencia aparece", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  await cobrancaDe(req, "vencido", "pendente", 12500, U.CLIENT, OFFER, 50);
  await db.query("update public.appointment_service_prices set amount_cents=19900 where offering_id=$1", [OFFER]);
  const c = (await contexto(U.CLIENT))[0];
  assert.equal(c.charged_amount_cents, 12500); assert.equal(c.amount_cents, 19900);
  assert.equal(c.price_state, "cobranca"); assert.equal(c.payment_state, "vencido");
  assert.equal(c.stage, "pagamento_vencido"); assert.equal(await gateDe(req), "expired");
}));

test("cobranca de outro cliente ou de outra oferta no mesmo pedido nao vira estado nem valor (mesmo filtro do gate)", () => tx(async () => {
  await seedBase(); await politica(); await ligar(); const slot = await novoHorario(); const req = (await reservar(U.CLIENT, slot)).rows[0].v.id;
  await cobrancaDe(req, "cancelado", "pendente", 70000, U.OTHER, OFFER, 20);
  await cobrancaDe(req, "estornado", "pendente", 80000, U.CLIENT, OFFER2, 10);
  assert.equal(await refDe(req), null, "nenhuma das duas corresponde a pedido + cliente + oferta");
  const c = (await contexto(U.CLIENT))[0];
  assert.equal(c.payment_state, "nenhum"); assert.equal(c.charged_amount_cents, null);
  assert.equal(c.price_state, "oficial");
  assert.equal(await gateDe(req), "no_payment");
}));

test("varredor: politica e chave global entram no lock compartilhado, para alteracao concorrente nao liberar horario", () => tx(async () => {
  const d = (await db.query("select pg_get_functiondef('public.pay_release_unpaid_prepayment_holds(timestamptz,interval,integer)'::regprocedure) d")).rows[0].d;
  assert.match(d, /pay_offering_policies[\s\S]{0,120}for share/, "politica revalidada com for share");
  assert.match(d, /pay_runtime_settings[\s\S]{0,120}for share/, "charges_enabled revalidado com for share");
  assert.match(d, /for update skip locked[\s\S]*for update[\s\S]*for share/, "ordem: pedido, horario, depois politica e chave global");
}));
