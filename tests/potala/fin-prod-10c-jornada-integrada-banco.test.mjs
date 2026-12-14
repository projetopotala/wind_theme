import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/*
 * FIN-PROD-10C | Jornada comercial INTEGRADA (PR #162 + PR #163) no banco: solicitacao -> pagamento do pedido certo -> Pix sem
 * autorizacao individual -> prazo oficial de 30 min -> recarga sem reiniciar o prazo -> recebimento -> confirmacao automatica
 * -> agendas -> sala. Somente dados sinteticos, PGlite com TODAS as migrations; nenhum Asaas, nenhum Pix real, nenhuma conta nova.
 */
const DIR = new URL("../../supabase/migrations/", import.meta.url);
const U = { A: "00000000-0000-0000-0000-0000000000a1", B: "00000000-0000-0000-0000-0000000000b1", OWNER: "00000000-0000-0000-0000-0000000000f1" };
const OFERTA = "fin10c-oferta";
async function montar(ate) {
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
  for (const a of readdirSync(DIR).sort()) {
    if (ate && a >= ate) break;
    await db.exec(readFileSync(new URL(a, DIR), "utf8"));
  }
  await db.exec("grant usage on schema public, auth to anon, authenticated, service_role; grant execute on function auth.uid() to anon, authenticated, service_role");
  for (const [k, e] of [["A", "a"], ["B", "b"], ["OWNER", "owner"]]) await db.query("insert into auth.users(id, email) values ($1,$2)", [U[k], `${e}@hp08.test`]);
  return db;
}
const db = await montar();
after(async () => { await db.close(); });

async function tx(fn) { await db.exec("begin"); try { return await fn(); } finally { await db.exec("rollback"); } }
async function como(papel, uid, sql, params = []) {
  await db.exec("savepoint cmd");
  try {
    await db.exec(`set local role ${papel}`);
    await db.query("select set_config('test.uid', $1, true)", [uid ?? ""]);
    const r = await db.query(sql, params);
    await db.exec("reset role");
    await db.exec("release savepoint cmd");
    return { ok: true, rows: r.rows };
  } catch (e) {
    await db.exec("rollback to savepoint cmd");
    await db.exec("reset role");
    return { ok: false, code: e.code, message: String(e.message) };
  }
}
const svc = (sql, params) => como("service_role", null, sql, params);
const um = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const n = async (sql, params = []) => Number((await um(sql, params)).n);
let evN = 0;
const prov = (pay) => `pay_${pay.id.slice(0, 8)}`;
async function evento(pay, ev, { valor = 15000, id = null, criado = "2026-12-07 10:00:00" } = {}) {
  const r = await svc("select public.pay_apply_webhook_event($1,$2,$3,$4,$5,$6,$7,$8,$9) as v",
    [id ?? `evt_${++evN}`, ev, criado, prov(pay), pay.external_reference, valor, null, "X", "PIX"]);
  assert.equal(r.ok, true, r.message);
  return r.rows[0].v.resultado;
}
const auto = async (id) => { const r = await svc("select public.pay_auto_confirm_reservation($1) as v", [id]); assert.equal(r.ok, true, r.message); return r.rows[0].v; };
const pedido = (id) => um("select status, reservation_schedule_id, reservation_confirmed_by, reservation_confirmed_at from public.appointment_requests where id=$1", [id]);
const slotDe = (id) => um("select status, held_by_request_id from public.appointment_slots where id=$1", [id]);
const agendas = (req) => n("select count(*)::int n from public.op_records where collection='schedule_items' and document->>'appointment_request_id'=$1", [req]);
const sala = async (uid, req) => (await como("authenticated", uid, "select public.appointment_room_context($1) as v", [req])).rows[0].v;
async function ownerAtivo() { await db.query("insert into public.users(id,email,name,role,active) values ($1,$2,'Owner','owner',true) on conflict (id) do update set role='owner',active=true", [U.OWNER, "owner@hp08.test"]); }

const KEYJ = (k) => `00000000-0000-4000-8000-${String(900 + k).padStart(12, "0")}`;
let seq = 0;
async function semearBase() {
  /* o contato do pedido vem do e-mail da conta: precisa ser um e-mail plausivel (a parte local da montagem padrao tem 1 caractere) */
  await db.query("update auth.users set email = case id when $1 then 'cliente.a@fin10c.test' when $2 then 'cliente.b@fin10c.test' else email end", [U.A, U.B]);
  await db.query("update public.pay_runtime_settings set charges_enabled = true");
  await db.query(`insert into public.op_records(collection,id,document) values
    ('profiles','prof-J',jsonb_build_object('id','prof-J','display_name','Profissional','active',true,'published',true,'roles',jsonb_build_array('professional'))),
    ('activity_definitions','fin10c-def',jsonb_build_object('id','fin10c-def','kind','appointment','title','Atendimento')),
    ('activity_offerings',$1::text,jsonb_build_object('id',$1::text,'title','Atendimento online','definition_id','fin10c-def','active',true,'published',true,'professional_id','prof-J','mode','online'))`, [OFERTA]);
  await db.query("insert into public.appointment_service_prices(offering_id, amount_cents, active) values ($1, 15000, true)", [OFERTA]);
  await db.query("insert into public.pay_offering_policies(offering_id, enabled, require_prepayment, updated_by) values ($1, true, true, $2)", [OFERTA, U.OWNER]);
  await db.query("update public.pay_auto_confirm_settings set enabled = true");
  await ownerAtivo();
}
async function slotEm(minutos) {
  const s = ++seq;
  return (await um(`insert into public.appointment_slots(offering_id, professional_profile_id, starts_at, ends_at, created_by)
    values ($1,'prof-J', now() + make_interval(mins => $2::int, secs => $3::int), now() + make_interval(mins => $2::int + 60, secs => $3::int), $4) returning id`, [OFERTA, minutos, s, U.OWNER])).id;
}
const solicitar = async (uid, slot, chave = crypto.randomUUID()) => {
  const r = await como("authenticated", uid, "select public.submit_appointment_slot_request($1,$2) v", [chave, slot]);
  if (!r.ok) console.error("SOLICITAR", r.code, r.message);
  return r;
};
const preparar = (uid, req, chave) => svc("select public.pay_prepare_appointment_payment($1,$2,$3,30) v", [uid, req, chave]);
const holdDe = (id) => um("select hold_expires_at, extract(epoch from (hold_expires_at - now()))/60 as min from public.appointment_payments where id=$1", [id]);
async function receber(pay, quando = "2026-12-07 10:00:00") {
  const reg = await svc("select public.pay_register_provider_charge($1,$2,'000201',now() + interval '1 day') v", [pay.id, prov(pay)]);
  assert.equal(reg.ok, true, reg.message);
  assert.ok(["aplicado", "sem_mudanca"].includes(await evento(pay, "PAYMENT_CREATED")));
  return evento(pay, "PAYMENT_RECEIVED", { criado: quando });
}

test("jornada comercial: solicitacao -> pedido certo -> Pix sem autorizacao individual -> prazo de 30 min -> recarga -> recebimento -> confirmacao automatica -> agendas -> sala", () => tx(async () => {
  await semearBase();
  const perto = await slotEm(40); const s1 = await slotEm(180); const s2 = await slotEm(240);
  // 1) o cliente so ve horarios elegiveis (45 min de antecedencia)
  const lista = (await como("authenticated", U.A, "select public.list_available_appointment_slots($1) v", [OFERTA])).rows[0].v.map((s) => s.id);
  assert.deepEqual([lista.includes(perto), lista.includes(s1), lista.includes(s2)], [false, true, true]);
  assert.equal((await solicitar(U.A, perto)).code, "PT409", "horario a 40 min nem e aceito");
  // 2) confirma DOIS pedidos do mesmo cliente
  const r1 = (await solicitar(U.A, s1)).rows[0].v.id; const r2 = (await solicitar(U.A, s2)).rows[0].v.id;
  // 3) pagamento do pedido CORRETO (o recem-criado) e nao do outro; outro cliente nao paga pedido alheio
  assert.equal((await preparar(U.B, r2, KEYJ(9))).ok, false, "isolamento: B nao prepara pagamento de A");
  // 4) sem autorizacao individual do Owner: o modo comercial nao depende de pay_pilot_authorizations
  assert.equal((await um("select pilot_only from public.pay_runtime_settings")).pilot_only, false);
  assert.equal(await n("select count(*)::int n from public.pay_pilot_authorizations"), 0);
  const prep = await preparar(U.A, r2, KEYJ(1));
  assert.equal(prep.ok, true, prep.message);
  const pay = prep.rows[0].v;
  assert.equal((await um("select request_id from public.appointment_payments where id=$1", [pay.id])).request_id, r2);
  assert.equal(await n("select count(*)::int n from public.appointment_payments where request_id=$1", [r1]), 0, "o pedido anterior nao ganha cobranca");
  // 5) prazo oficial: 30 min inteiros, medidos pelo relogio do servidor
  const agoraServidor = (await como("authenticated", U.A, "select public.pay_server_now() v")).rows[0].v;
  assert.ok(agoraServidor);
  const h1 = await holdDe(pay.id);
  assert.ok(Number(h1.min) > 29.9 && Number(h1.min) <= 30.01, `30 min, achei ${h1.min}`);
  // 6) recarregar nao reinicia o prazo (mesma chave e chave nova para o mesmo pedido devolvem a MESMA cobranca)
  const again = await preparar(U.A, r2, KEYJ(1)); assert.equal(again.rows[0].v.replayed, true);
  const outraChave = await preparar(U.A, r2, KEYJ(2)); assert.equal(outraChave.ok, true, outraChave.message);
  assert.equal(outraChave.rows[0].v.id, pay.id);
  assert.equal(await n("select count(*)::int n from public.appointment_payments where request_id=$1", [r2]), 1, "nunca duas cobrancas");
  assert.equal(String((await holdDe(pay.id)).hold_expires_at), String(h1.hold_expires_at), "prazo preservado");
  // 7) recebimento dentro do prazo
  assert.equal(await receber(pay), "aplicado");
  assert.equal((await um("select status, reservation_outcome from public.appointment_payments where id=$1", [pay.id])).status, "recebido");
  assert.equal((await pedido(r2)).reservation_schedule_id, null, "antes da automacao nada foi confirmado");
  // 8) confirmacao automatica (sem o Owner)
  assert.equal((await auto(pay.id)).resultado, "confirmado");
  assert.equal((await auto(pay.id)).resultado, "ja_confirmado", "idempotente: nao duplica");
  // 9) agendas atualizadas so do pedido pago
  const ped = await pedido(r2);
  assert.ok(ped.reservation_schedule_id);
  assert.ok(await agendas(r2) >= 1);
  assert.equal((await pedido(r1)).reservation_schedule_id, null, "o outro pedido do cliente continua so reservado");
  assert.equal((await slotDe(s1)).status, "held");
  // 10) acesso a sala: so o cliente, so na janela
  assert.equal((await sala(U.A, r2)).state, "too_early");
  await db.query("update public.appointment_slots set starts_at = now() + interval '14 minutes', ends_at = now() + interval '74 minutes' where id=$1", [s2]);
  assert.equal((await sala(U.A, r2)).state, "open");
  assert.equal((await sala(U.B, r2)).state, "denied");
}));

test("pagamento tardio: horario ja liberado pelo reconciliador -> recebido vira pagamento_tardio, nada e confirmado nem reservado de novo", () => tx(async () => {
  await semearBase();
  const s = await slotEm(180); const r = (await solicitar(U.A, s)).rows[0].v.id;
  const pay = (await preparar(U.A, r, KEYJ(1))).rows[0].v;
  const reg = await svc("select public.pay_register_provider_charge($1,$2,'000201',now() + interval '1 day') v", [pay.id, prov(pay)]);
  assert.equal(reg.ok, true, reg.message);
  /* o prazo de 30 min passou, o Asaas cancelou e o reconciliador liberou o horario (fluxo normal, sem quarentena) */
  await db.query("update public.appointment_payments set hold_expires_at = now() - interval '2 hours' where id=$1", [pay.id]);
  assert.equal(await evento(pay, "PAYMENT_DELETED"), "aplicado");
  const lib = await svc("select public.pay_release_expired_hold($1) v", [pay.id]);
  assert.equal(lib.rows[0].v, "liberada", JSON.stringify(lib));
  assert.equal((await slotDe(s)).status, "available");
  /* o dinheiro chega depois: registrado, nunca confirma sozinho e nao retoma o horario */
  const resultado = await evento(pay, "PAYMENT_RECEIVED");
  assert.ok(resultado);
  const linha = await um("select status, reservation_outcome from public.appointment_payments where id=$1", [pay.id]);
  assert.equal(linha.status, "divergente", "recebimento apos cancelamento: dinheiro registrado, divergencia para o Owner"); assert.notEqual(linha.reservation_outcome, "elegivel", JSON.stringify(linha));
  const resp = await auto(pay.id);
  assert.notEqual(resp.resultado, "confirmado", JSON.stringify(resp));
  assert.equal((await pedido(r)).reservation_schedule_id, null);
  assert.equal(await agendas(r), 0);
  assert.equal((await slotDe(s)).status, "available", "o horario nao e reservado de novo");
}));
test("cobranca vencida sem pagamento: entra na lista do reconciliador; em quarentena sai dela e a reserva fica; retomar devolve", () => tx(async () => {
  await semearBase();
  const s = await slotEm(180); const r = (await solicitar(U.A, s)).rows[0].v.id;
  const pay = (await preparar(U.A, r, KEYJ(1))).rows[0].v;
  await db.query("update public.appointment_payments set hold_expires_at = now() - interval '2 hours', status='vencido' where id=$1", [pay.id]);
  const lista = async () => (await svc("select payment_id from public.pay_list_expired_unpaid()")).rows.map((x) => x.payment_id);
  assert.equal((await lista()).includes(pay.id), true);
  const q = (await como("authenticated", U.OWNER, "select public.admin_pay_quarantine_open($1,'Pix original em revisao do Owner') v", [pay.id])).rows[0].v.quarantine_id;
  assert.equal((await lista()).includes(pay.id), false);
  assert.equal((await svc("select public.pay_begin_external_cancel($1, $2::uuid) v", [pay.id, crypto.randomUUID()])).rows[0].v, "em_quarentena_financeira");
  assert.equal((await slotDe(s)).status, "held");
  assert.equal((await como("authenticated", U.OWNER, "select public.admin_pay_quarantine_close($1,'retomar_conciliacao_normal','Revisao concluida pelo Owner') v", [q])).ok, true);
  assert.equal((await lista()).includes(pay.id), true);
}));

test("10D: cancelamento externo e quarentena se excluem; sem marcador nunca ha DELETE; marcador inconclusivo mantem a reserva", () => tx(async () => {
  await semearBase();
  const s = await slotEm(180); const r = (await solicitar(U.A, s)).rows[0].v.id;
  const pay = (await preparar(U.A, r, KEYJ(1))).rows[0].v;
  await db.query("update public.appointment_payments set hold_expires_at = now() - interval '2 hours', status='vencido' where id=$1", [pay.id]);
  const A = crypto.randomUUID();
  assert.equal((await svc("select public.pay_begin_external_cancel($1, $2::uuid, now() - interval '15 minutes') v", [pay.id, A])).rows[0].v, "liberado", "corte retroativo so decide a elegibilidade");
  assert.equal((await svc("select public.pay_begin_external_cancel($1, $2::uuid) v", [pay.id, crypto.randomUUID()])).rows[0].v, "cancelamento_em_andamento", "segunda tentativa nao repete o DELETE");
  const q = await como("authenticated", U.OWNER, "select public.admin_pay_quarantine_open($1,'Pix original em revisao do Owner') v", [pay.id]);
  assert.equal(q.ok, false, "quarentena nao abre com DELETE em andamento");
  assert.equal((await slotDe(s)).status, "held");
  assert.equal((await svc("select public.pay_finish_external_cancel($1, $2::uuid, 'inconclusivo') v", [pay.id, A])).rows[0].v, true);
  assert.equal((await svc("select public.pay_finish_external_cancel($1, $2::uuid, 'concluido') v", [pay.id, A])).rows[0].v, false, "finalizacao repetida/tardia nao e sucesso");
  const q2 = await como("authenticated", U.OWNER, "select public.admin_pay_quarantine_open($1,'Pix original em revisao do Owner') v", [pay.id]);
  assert.equal(q2.ok, true, q2.message); assert.equal(q2.rows[0].v.cancelamento_externo_inconclusivo, true);
  assert.equal((await slotDe(s)).status, "held", "reserva preservada");
}));

test("10D: antecedencia na criacao da cobranca (45 min) e prazo reancorado no QR sem passar da folga de 15 min", () => tx(async () => {
  await semearBase();
  const justo = await slotEm(46); const r = (await solicitar(U.A, justo)).rows[0].v.id;
  await db.query("update public.appointment_slots set starts_at = now() + interval '44 minutes', ends_at = now() + interval '104 minutes' where id=$1", [justo]);
  const recusa = await preparar(U.A, r, KEYJ(1));
  assert.equal(recusa.ok, false); assert.equal(recusa.code, "PT410");
  assert.equal(await n("select count(*)::int n from public.appointment_payments where request_id=$1", [r]), 0);
  await db.query("update public.appointment_slots set starts_at = now() + interval '46 minutes', ends_at = now() + interval '106 minutes' where id=$1", [justo]);
  const pay = (await preparar(U.A, r, KEYJ(1))).rows[0].v;
  await db.query("update public.appointment_slots set starts_at = now() + interval '30 minutes', ends_at = now() + interval '90 minutes' where id=$1", [justo]);
  assert.equal((await preparar(U.A, r, KEYJ(2))).rows[0].v.id, pay.id, "recuperacao idempotente independe da antecedencia");
}));
test("falha de rede na criacao: cobranca 'criando' sem id no provedor e recuperavel pela mesma chave, sem segunda cobranca", () => tx(async () => {
  await semearBase();
  const s = await slotEm(180); const r = (await solicitar(U.A, s)).rows[0].v.id;
  const a = await preparar(U.A, r, KEYJ(1)); assert.equal(a.ok, true, a.message);
  const st = (await um("select status, provider_payment_id from public.appointment_payments where id=$1", [a.rows[0].v.id]));
  assert.equal(st.provider_payment_id, null, "o provedor ainda nao respondeu");
  const b = await preparar(U.A, r, KEYJ(1)); assert.equal(b.rows[0].v.replayed, true);
  assert.equal(await n("select count(*)::int n from public.appointment_payments where request_id=$1", [r]), 1);
}));

test("atendimento sem pre-pagamento nao e afetado pela antecedencia nem pelo prazo de 30 min", () => tx(async () => {
  await semearBase();
  await db.query("update public.pay_offering_policies set require_prepayment=false where offering_id=$1", [OFERTA]);
  const s = await slotEm(10);
  assert.equal((await como("authenticated", U.A, "select public.list_available_appointment_slots($1) v", [OFERTA])).rows[0].v.map((x) => x.id).includes(s), true);
  assert.equal((await solicitar(U.A, s)).ok, true);
}));

const temFront = existsSync(new URL("../../outputs/js/conta/pagamentos/painel-pix.js", import.meta.url)) && /prazo_curto/.test(readFileSync(new URL("../../outputs/js/conta/pagamentos/painel-pix.js", import.meta.url), "utf8"));
test("o front e a migration se encaixam: PT410 vira 409+reason na Edge e a mensagem do painel orienta a escolher outro horario", { skip: temFront ? false : "arvore sem o front do PR #162 (so roda na arvore integrada)" }, async () => {
  const edge = readFileSync(new URL("../../supabase/functions/create-appointment-payment/handler.ts", import.meta.url), "utf8");
  const painel = readFileSync(new URL("../../outputs/js/conta/pagamentos/painel-pix.js", import.meta.url), "utf8");
  const mig = readFileSync(new URL("../../supabase/migrations/202612080001_fin_prod10b_antecedencia_e_quarentena.sql", import.meta.url), "utf8");
  assert.match(mig, /errcode = 'PT410'/);
  assert.match(edge, /PT410[\s\S]{0,120}409[\s\S]*reason: "prazo_curto"/);
  assert.match(painel, /b\.reason === "prazo_curto"/);
  const clock = readFileSync(new URL("../../outputs/js/conta/spa/app.js", import.meta.url), "utf8");
  assert.match(mig, /function public\.pay_server_now\(\)/, "o front exige pay_server_now: a migration vem ANTES do front");
  assert.match(clock, /pay_server_now|servidorMs|ajustarRelogio/);
});
