// HOM-PROD-07 | Concorrencia REAL do banco financeiro: Postgres de verdade (embedded-postgres, sem Docker), varias conexoes
// independentes e bloqueios por lock comprovados em pg_stat_activity. NAO faz parte do CI (depende de instalar o
// embedded-postgres fora do repositorio). Uso: node concorrencia-real.mjs [pasta-das-migrations]
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";

// Padrao: as migrations do proprio repositorio. Nunca conecta a banco existente: sobe um Postgres temporario em localhost
// e o descarta ao final. Dependencias (embedded-postgres, pg) ficam FORA do package.json da raiz: veja o README.
const MIGRATIONS = process.argv[2] ?? join(import.meta.dirname, "..", "..", "..", "supabase", "migrations");
const DATA = mkdtempSync(join(tmpdir(), "potala-pgreal-"));
const PORT = 54399;
const OFERTA = "conc-oferta";

const PREAMBULO = `
  create extension if not exists pgcrypto;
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
`;

const resultados = [];
async function cenario(nome, fn) {
  const t0 = Date.now();
  try { await fn(); resultados.push({ nome, ok: true }); console.log(`OK    ${nome} (${Date.now() - t0} ms)`); }
  catch (e) { resultados.push({ nome, ok: false, erro: e }); console.log(`FALHA ${nome}\n      ${String(e.message).split("\n").join("\n      ")}`); }
}

const servidor = new EmbeddedPostgres({ databaseDir: DATA, user: "postgres", password: "pw", port: PORT, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
await servidor.initialise();
await servidor.start();
await servidor.createDatabase("conc");
const novaConexao = async () => { const c = new pg.Client({ host: "localhost", port: PORT, user: "postgres", password: "pw", database: "conc" }); await c.connect(); c.pid = (await c.query("select pg_backend_pid() p")).rows[0].p; return c; };
const admin = await novaConexao();
console.log("Postgres:", (await admin.query("show server_version")).rows[0].server_version);

try {
  await admin.query(PREAMBULO);
  const arquivos = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  for (const a of arquivos) {
    try { await admin.query(readFileSync(join(MIGRATIONS, a), "utf8")); }
    catch (e) { throw new Error(`migration ${a}: ${e.message}`); }
  }
  console.log(`Migrations aplicadas: ${arquivos.length} (ultima: ${arquivos.at(-1)})`);
  await admin.query("grant usage on schema public, auth to anon, authenticated, service_role");

  // ---------- base ----------
  const dono = randomUUID();
  await admin.query("insert into auth.users(id,email) values ($1,'dono@conc.test')", [dono]);
  await admin.query("update public.pay_runtime_settings set charges_enabled = true");
  await admin.query(`insert into public.op_records(collection,id,document) values
    ('profiles','prof-A',jsonb_build_object('id','prof-A','display_name','Profissional','active',true,'published',true,'roles',jsonb_build_array('professional'))),
    ('activity_definitions','conc-def',jsonb_build_object('id','conc-def','kind','appointment','title',$1::text)),
    ('activity_offerings',$1::text,jsonb_build_object('id',$1::text,'definition_id','conc-def','active',true,'published',true,'professional_id','prof-A','mode','online'))`, [OFERTA]);
  await admin.query("insert into public.appointment_service_prices(offering_id, amount_cents, active) values ($1, 15000, true)", [OFERTA]);

  let seq = 0;
  const KEY = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const prov = (p) => `pay_${p.id.slice(0, 8)}`;
  async function novoPedido() {
    const uid = randomUUID(); const n = ++seq;
    await admin.query("insert into auth.users(id,email) values ($1,$2)", [uid, `c${n}@conc.test`]);
    const r = await admin.query(`insert into public.appointment_requests(idempotency_key, service, modality, requester_name, contact_type, contact, preferred_date, preferred_period, requester_user_id, offering_id)
      values (gen_random_uuid(),'Atendimento teste','online',$1,'email',$2,current_date + 3,'tarde',$3,$4) returning id`, [`Cliente ${n}`, `c${n}@conc.test`, uid, OFERTA]);
    const s = await admin.query(`insert into public.appointment_slots(offering_id, professional_profile_id, starts_at, ends_at, status, held_by_request_id, created_by)
      values ($1,'prof-A', date_trunc('minute', now()) + interval '3 days' + $2::int * interval '2 hours', date_trunc('minute', now()) + interval '3 days 1 hour' + $2::int * interval '2 hours','held',$3,$4) returning id`, [OFERTA, n, r.rows[0].id, dono]);
    await admin.query("update public.appointment_requests set appointment_slot_id=$1 where id=$2", [s.rows[0].id, r.rows[0].id]);
    await admin.query("insert into public.pay_pilot_authorizations(request_id,user_id,expires_at,enabled,created_by) values ($1,$2,now()+interval '2 hours',true,$3)", [r.rows[0].id, uid, dono]);
    return { uid, req: r.rows[0].id, slot: s.rows[0].id };
  }
  async function terceiro() { // pedido de outro cliente, SEM horario proprio (o horario sera "trocado" para ele)
    const o = await novoPedido();
    await admin.query("update public.appointment_requests set appointment_slot_id=null where id=$1", [o.req]);
    await admin.query("delete from public.appointment_slots where id=$1", [o.slot]);
    return o;
  }
  async function cobranca(ped, { registrar = true } = {}) {
    const p = (await admin.query("select public.pay_prepare_appointment_payment($1,$2,$3,30) v", [ped.uid, ped.req, KEY()])).rows[0].v;
    if (registrar) { await admin.query("select public.pay_register_provider_charge($1,$2,'000201',now() + interval '1 day')", [p.id, prov(p)]); await ev(admin, p, "PAYMENT_CREATED"); }
    return p;
  }
  let nEv = 0;
  const ev = async (c, p, evento, { valor = 15000 } = {}) => (await c.query("select public.pay_apply_webhook_event($1,$2,'2026-12-07 10:00:00',$3,$4,$5,null,'X','PIX') v", [`evt_${++nEv}_${randomUUID().slice(0, 6)}`, evento, prov(p), p.external_reference, valor])).rows[0].v.resultado;
  const expirar = (p) => admin.query("update public.appointment_payments set hold_expires_at = now() - interval '1 minute' where id=$1", [p.id]);
  const estado = async (p) => (await admin.query("select status, reservation_outcome outcome, eligibility_basis basis from public.appointment_payments where id=$1", [p.id])).rows[0];
  const slotDe = async (ped) => (await admin.query("select status, held_by_request_id h from public.appointment_slots where id=$1", [ped.slot])).rows[0];
  const reqStatus = async (ped) => (await admin.query("select status from public.appointment_requests where id=$1", [ped.req])).rows[0].status;
  async function legadoTardio(p) { // reproduz o estado deixado pela regra antiga: recebido + pagamento_tardio com o horario ainda do pedido
    await admin.query("begin"); await admin.query("set local session_replication_role = replica");
    await admin.query("update public.appointment_payments set reservation_outcome='pagamento_tardio', eligibility_basis=null where id=$1", [p.id]);
    await admin.query("commit");
    await admin.query("select public.pay_log_review($1,$2,'pago_sem_atendimento','{}'::jsonb)", [p.id, prov(p)]);
  }
  async function aguardarBloqueio(c, ms = 8000) {
    const fim = Date.now() + ms;
    while (Date.now() < fim) {
      const r = await admin.query("select wait_event_type t from pg_stat_activity where pid=$1", [c.pid]);
      if (r.rows[0]?.t === "Lock") return;
      await new Promise((ok) => setTimeout(ok, 25));
    }
    throw new Error("a segunda transacao NAO bloqueou em lock (concorrencia nao exercitada)");
  }
  // Roda "A abre transacao e segura os locks; B tenta; B precisa ficar BLOQUEADA; A confirma; B termina". Devolve os dois resultados.
  async function emOrdem(fnA, fnB) {
    const A = await novaConexao(); const B = await novaConexao();
    try {
      await A.query("begin");
      const ra = await fnA(A);
      const pb = fnB(B).then((v) => ({ v }), (e) => ({ e }));
      await aguardarBloqueio(B);
      await A.query("commit");
      const rb = await pb;
      if (rb.e) throw rb.e;
      return { a: ra, b: rb.v };
    } finally { await A.query("rollback").catch(() => {}); await A.end(); await B.end(); }
  }
  const release = (c, p) => c.query("select public.pay_release_expired_hold($1, now()) v", [p.id]).then((r) => r.rows[0].v);
  const reavaliar = (c, p) => c.query("select public.pay_reevaluate_eligibility($1,$2,'conc') v", [p.id, dono]).then((r) => r.rows[0].v);

  // ---------- cenarios ----------
  await cenario("webhook RECEIVED segura locks x liberacao do irmao cancelado: a liberacao ESPERA e nao solta o horario", async () => {
    const ped = await novoPedido();
    const velha = await cobranca(ped, { registrar: false });
    await admin.query("select public.pay_fail_creation($1,'cliente_sem_documento')", [velha.id]);
    const viva = await cobranca(ped);
    await expirar(velha); await expirar(viva);
    const { a, b } = await emOrdem((A) => ev(A, viva, "PAYMENT_RECEIVED"), (B) => release(B, velha));
    assert.equal(a, "aplicado"); assert.equal(b, "outra_cobranca_aberta");
    assert.deepEqual(await estado(viva), { status: "recebido", outcome: "elegivel", basis: "apos_prazo_reserva_mantida" });
    assert.equal((await slotDe(ped)).h, ped.req); assert.equal(await reqStatus(ped), "recebida");
  });

  await cenario("liberacao segura locks x webhook RECEIVED chega durante: o webhook ESPERA e depois e honrado (horario ainda do pedido)", async () => {
    const ped = await novoPedido();
    const velha = await cobranca(ped, { registrar: false });
    await admin.query("select public.pay_fail_creation($1,'cliente_sem_documento')", [velha.id]);
    const viva = await cobranca(ped);
    await expirar(velha); await expirar(viva);
    const { a, b } = await emOrdem((A) => release(A, velha), (B) => ev(B, viva, "PAYMENT_RECEIVED"));
    assert.equal(a, "outra_cobranca_aberta"); assert.equal(b, "aplicado");
    assert.deepEqual(await estado(viva), { status: "recebido", outcome: "elegivel", basis: "apos_prazo_reserva_mantida" });
    assert.equal((await slotDe(ped)).h, ped.req);
  });

  await cenario("cancelamento (DELETED) segura locks x RECEIVED: o recebimento ESPERA e vira divergencia, nunca some", async () => {
    const ped = await novoPedido(); const p = await cobranca(ped); await expirar(p);
    const { a, b } = await emOrdem((A) => ev(A, p, "PAYMENT_DELETED"), (B) => ev(B, p, "PAYMENT_RECEIVED"));
    assert.equal(a, "aplicado"); assert.equal(b, "divergencia");
    assert.deepEqual(await estado(p), { status: "divergente", outcome: "pendente", basis: null });
    const rev = await admin.query("select count(*)::int n from public.pay_reconciliation_log where payment_id=$1 and kind='divergencia_financeira' and resolved_at is null", [p.id]);
    assert.equal(rev.rows[0].n, 1);
  });

  await cenario("RECEIVED segura locks x DELETED: o cancelamento ESPERA e nao desfaz o pagamento recebido nem libera o horario", async () => {
    const ped = await novoPedido(); const p = await cobranca(ped); await expirar(p);
    const { a, b } = await emOrdem((A) => ev(A, p, "PAYMENT_RECEIVED"), (B) => ev(B, p, "PAYMENT_DELETED"));
    assert.equal(a, "aplicado");
    // DELETED depois de RECEIVED e anomalia do provedor: a regra existente (PAY-01) manda para divergente + revisao aberta.
    const e = await estado(p);
    assert.equal(e.status, "divergente", `estado apos DELETED tardio: ${JSON.stringify(e)} (retorno ${b})`);
    assert.notEqual(e.outcome, "elegivel", "nunca elegivel depois de divergencia");
    assert.equal((await admin.query("select public.pay_payment_allows_confirmation($1) v", [ped.req])).rows[0].v, false);
    assert.equal(await release(admin, p), "cobranca_nao_cancelada", "divergente nao libera horario");
    assert.equal((await slotDe(ped)).h, ped.req, "horario continua reservado ao cliente");
    assert.equal((await admin.query("select count(*)::int n from public.pay_reconciliation_log where payment_id=$1 and resolved_at is null", [p.id])).rows[0].n >= 1, true, "revisao financeira aberta");
  });

  await cenario("reavaliacao segura locks x ESTORNO em andamento: o estorno ESPERA e derruba para revisao (nunca fica elegivel)", async () => {
    const ped = await novoPedido(); const p = await cobranca(ped); await expirar(p);
    await ev(admin, p, "PAYMENT_RECEIVED"); await legadoTardio(p);
    const { a, b } = await emOrdem((A) => reavaliar(A, p), (B) => ev(B, p, "PAYMENT_REFUND_IN_PROGRESS"));
    assert.equal(a.resultado, "reavaliado"); assert.equal(b, "aplicado");
    assert.equal((await estado(p)).outcome, "revisao");
    assert.equal((await admin.query("select public.pay_payment_allows_confirmation($1) v", [ped.req])).rows[0].v, false);
  });

  await cenario("ESTORNO em andamento segura locks x reavaliacao: a reavaliacao ESPERA e nao promove", async () => {
    const ped = await novoPedido(); const p = await cobranca(ped); await expirar(p);
    await ev(admin, p, "PAYMENT_RECEIVED"); await legadoTardio(p);
    const { a, b } = await emOrdem((A) => ev(A, p, "PAYMENT_REFUND_IN_PROGRESS"), (B) => reavaliar(B, p));
    assert.equal(a, "aplicado"); assert.equal(b.resultado, "nao_aplicavel");
    assert.equal((await estado(p)).outcome, "revisao");
  });

  await cenario("troca de reserva (trava a solicitacao) x RECEIVED: o recebimento ESPERA e ve o horario de OUTRO pedido => pagamento_tardio", async () => {
    const ped = await novoPedido(); const outro = await terceiro(); const p = await cobranca(ped); await expirar(p);
    const { b } = await emOrdem(async (A) => {
      await A.query("select 1 from public.appointment_requests where id=$1 for update", [ped.req]);
      await A.query("update public.appointment_slots set held_by_request_id=$1 where id=$2", [outro.req, ped.slot]);
      return "trocado";
    }, (B) => ev(B, p, "PAYMENT_RECEIVED"));
    assert.equal(b, "aplicado");
    assert.deepEqual(await estado(p), { status: "recebido", outcome: "pagamento_tardio", basis: null });
    assert.equal((await slotDe(ped)).h, outro.req, "horario do terceiro intocado");
  });

  await cenario("RECEIVED segura a solicitacao x troca de reserva: a troca ESPERA e o pagamento ja nasceu elegivel", async () => {
    const ped = await novoPedido(); const outro = await terceiro(); const p = await cobranca(ped); await expirar(p);
    const { a } = await emOrdem((A) => ev(A, p, "PAYMENT_RECEIVED"), async (B) => {
      await B.query("begin"); await B.query("select 1 from public.appointment_requests where id=$1 for update", [ped.req]);
      await B.query("update public.appointment_slots set held_by_request_id=$1 where id=$2", [outro.req, ped.slot]); await B.query("commit"); return "trocado";
    });
    assert.equal(a, "aplicado");
    assert.equal((await estado(p)).outcome, "elegivel");
  });

  await cenario("mesmo evento entregue por 8 conexoes ao mesmo tempo: exatamente 1 'aplicado', 7 'duplicado', 1 linha de evento", async () => {
    const ped = await novoPedido(); const p = await cobranca(ped); await expirar(p);
    const cs = await Promise.all(Array.from({ length: 8 }, novaConexao));
    try {
      const id = `evt_dup_${randomUUID()}`;
      const rs = await Promise.all(cs.map((c) => c.query("select public.pay_apply_webhook_event($1,'PAYMENT_RECEIVED','2026-12-07 10:00:00',$2,$3,15000,null,'X','PIX') v", [id, prov(p), p.external_reference]).then((r) => r.rows[0].v.resultado)));
      assert.equal(rs.filter((x) => x === "aplicado").length, 1); assert.equal(rs.filter((x) => x === "duplicado").length, 7);
      assert.equal((await admin.query("select count(*)::int n from public.appointment_payment_events where provider_event_id=$1", [id])).rows[0].n, 1);
    } finally { await Promise.all(cs.map((c) => c.end())); }
  });

  await cenario("lease do reconciliador: 12 execucoes simultaneas, exatamente 1 assume a rodada", async () => {
    const cs = await Promise.all(Array.from({ length: 12 }, novaConexao));
    try {
      const rs = await Promise.all(cs.map((c, i) => c.query("select public.pay_reconcile_begin($1, interval '4 minutes') v", [`exec-${i}`]).then((r) => r.rows[0].v)));
      assert.equal(rs.filter(Boolean).length, 1);
      const dono1 = rs.findIndex(Boolean);
      assert.equal((await cs[(dono1 + 1) % 12].query("select public.pay_reconcile_end($1) v", [`exec-${(dono1 + 1) % 12}`])).rows[0].v, false, "so o dono solta");
      assert.equal((await cs[dono1].query("select public.pay_reconcile_end($1) v", [`exec-${dono1}`])).rows[0].v, true);
    } finally { await Promise.all(cs.map((c) => c.end())); }
  });


  // ---------- HOM-PROD-08: liberacao automatica x concorrencia ----------
  await admin.query("insert into public.users(id,email,name,role,active) values ($1,'dono@conc.test','Owner','owner',true) on conflict (id) do update set role='owner', active=true", [dono]);
  await admin.query("update public.pay_auto_confirm_settings set enabled = true");
  // Sem politica de pre-pagamento a confirmacao MANUAL do Owner e legitima sem pagamento (gate 'not_required'): o cenario real exige.
  await admin.query("insert into public.pay_offering_policies(offering_id, enabled, require_prepayment, updated_by) values ($1, true, true, $2) on conflict (offering_id) do update set enabled = true, require_prepayment = true", [OFERTA, dono]);
  const auto = (c, p) => c.query("select public.pay_auto_confirm_reservation($1) v", [p.id]).then((r) => r.rows[0].v);
  const agendasDe = async (ped) => (await admin.query("select count(*)::int n from public.op_records where collection='schedule_items' and document->>'appointment_request_id'=$1", [ped.req])).rows[0].n;
  const pedidoDe = async (ped) => (await admin.query("select status, reservation_schedule_id sid, reservation_confirmed_by by from public.appointment_requests where id=$1", [ped.req])).rows[0];
  const auditoriasAuto = async (ped) => (await admin.query("select count(*)::int n from public.op_records where collection='audit_events' and document->>'action'='appointment.auto_confirm_after_payment' and document::text like '%' || $1 || '%'", [ped.req])).rows[0].n;
  async function pronto() { // pedido + cobranca recebida e ELEGIVEL, ainda sem reserva confirmada
    const ped = await novoPedido(); const p = await cobranca(ped);
    assert.equal(await ev(admin, p, "PAYMENT_RECEIVED"), "aplicado");
    assert.equal((await estado(p)).outcome, "elegivel");
    return { ped, p };
  }
  const comoAuth = async (c, uid, sql, params) => { // dentro da transacao ja aberta: papel authenticated com a conta indicada
    await c.query("select set_config('test.uid',$1,true)", [uid]); await c.query("set local role authenticated");
    // Em transacao abortada o reset falharia (25P02) e mascararia o erro real: o rollback ja desfaz role e uid (ambos locais).
    try { return await c.query(sql, params); } finally { await c.query("reset role").catch(() => {}); await c.query("select set_config('test.uid','',true)").catch(() => {}); }
  };
  async function confirmarComoOwner(c, ped) {
    const r = (await c.query("select updated_at::text as updated_at from public.appointment_requests where id=$1", [ped.req])).rows[0];
    const sl = (await c.query("select starts_at, ends_at from public.appointment_slots where id=$1", [ped.slot])).rows[0];
    return comoAuth(c, dono, "select public.confirm_appointment_request_reservation($1,$2::timestamptz,$3,$4::jsonb) v",
      [ped.req, r.updated_at, KEY(), JSON.stringify({ offering_id: OFERTA, professional_profile_id: "prof-A", starts_at: sl.starts_at, ends_at: sl.ends_at })]);
  }

  await cenario("HOM-PROD-08 | 8 confirmacoes automaticas simultaneas do MESMO pagamento: 1 confirma, 7 reconhecem, 1 agenda, 1 auditoria", async () => {
    const { ped, p } = await pronto();
    const cs = await Promise.all(Array.from({ length: 8 }, novaConexao));
    try {
      const rs = await Promise.all(cs.map((c) => auto(c, p)));
      const res = rs.map((r) => r.resultado);
      assert.equal(res.filter((x) => x === "confirmado").length, 1, JSON.stringify(res));
      assert.equal(res.filter((x) => x === "ja_confirmado").length, 7, JSON.stringify(res));
      assert.equal(await agendasDe(ped), 1); assert.equal(await auditoriasAuto(ped), 1);
      const pd = await pedidoDe(ped); assert.equal(pd.status, "encerrada"); assert.equal(pd.by, null, "ator de sistema: nunca o Owner");
      const sl = await slotDe(ped); assert.deepEqual([sl.status, sl.h], ["booked", ped.req], "horario reservado ao proprio pedido");
    } finally { await Promise.all(cs.map((c) => c.end())); }
  });

  await cenario("HOM-PROD-08 | webhook duplicado (8 conexoes) + confirmacao automatica depois de cada um: 1 evento, 1 confirmacao, 1 agenda", async () => {
    const ped = await novoPedido(); const p = await cobranca(ped);
    const id = "evt_dup_auto_" + randomUUID().slice(0, 6);
    const cs = await Promise.all(Array.from({ length: 8 }, novaConexao));
    try {
      const rs = await Promise.all(cs.map(async (c) => {
        const a = (await c.query("select public.pay_apply_webhook_event($1,'PAYMENT_RECEIVED','2026-12-07 10:00:00',$2,$3,15000,null,'X','PIX') v", [id, prov(p), p.external_reference])).rows[0].v.resultado;
        const b = (await c.query("select public.pay_auto_confirm_by_provider($1) v", [prov(p)])).rows[0].v.resultado;
        return [a, b];
      }));
      assert.equal(rs.filter(([a]) => a === "aplicado").length, 1); assert.equal(rs.filter(([a]) => a === "duplicado").length, 7);
      assert.equal(rs.filter(([, b]) => b === "confirmado").length, 1, JSON.stringify(rs));
      assert.ok(rs.every(([, b]) => ["confirmado", "ja_confirmado"].includes(b)), JSON.stringify(rs));
      assert.equal(await agendasDe(ped), 1); assert.equal(await auditoriasAuto(ped), 1);
    } finally { await Promise.all(cs.map((c) => c.end())); }
  });

  await cenario("HOM-PROD-08 | confirmacao automatica segura locks x ESTORNO em andamento: o estorno ESPERA e depois derruba a elegibilidade; nada duplicado", async () => {
    const { ped, p } = await pronto();
    const { a, b } = await emOrdem((A) => auto(A, p), (B) => ev(B, p, "PAYMENT_REFUND_IN_PROGRESS"));
    assert.equal(a.resultado, "confirmado"); assert.equal(b, "aplicado");
    assert.equal(await agendasDe(ped), 1);
    const e = await estado(p); assert.notEqual(e.outcome, "elegivel", "estorno em andamento nunca deixa o pagamento elegivel");
  });

  await cenario("HOM-PROD-08 | ESTORNO em andamento segura locks x confirmacao automatica: a confirmacao ESPERA e BLOQUEIA (sem agenda, horario mantido)", async () => {
    const { ped, p } = await pronto();
    const { a, b } = await emOrdem((A) => ev(A, p, "PAYMENT_REFUND_IN_PROGRESS"), (B) => auto(B, p));
    assert.equal(a, "aplicado"); assert.equal(b.resultado, "bloqueado");
    assert.equal(await agendasDe(ped), 0); assert.equal((await pedidoDe(ped)).sid, null);
    assert.equal((await slotDe(ped)).h, ped.req);
  });

  await cenario("HOM-PROD-08 | CHARGEBACK segura locks x confirmacao automatica: bloqueia, nada confirmado", async () => {
    const { ped, p } = await pronto();
    const { a, b } = await emOrdem((A) => ev(A, p, "PAYMENT_CHARGEBACK_REQUESTED"), (B) => auto(B, p));
    assert.equal(a, "aplicado"); assert.equal(b.resultado, "bloqueado");
    assert.equal(await agendasDe(ped), 0); assert.equal((await slotDe(ped)).h, ped.req);
  });

  await cenario("HOM-PROD-08 | confirmacao automatica segura locks x confirmacao MANUAL do Owner: a manual ESPERA, nao duplica e nao troca o ator", async () => {
    const { ped, p } = await pronto();
    const A = await novaConexao(); const B = await novaConexao();
    try {
      await A.query("begin");
      const ra = await auto(A, p);
      const pb = (async () => { await B.query("begin"); try { const r = await confirmarComoOwner(B, ped); await B.query("commit"); return { r }; } catch (e) { await B.query("rollback"); return { e }; } })();
      await aguardarBloqueio(B);
      await A.query("commit");
      const rb = await pb;
      assert.equal(ra.resultado, "confirmado");
      assert.equal(await agendasDe(ped), 1, "uma unica reserva, " + (rb.e ? "manual recusada: " + rb.e.message : "manual repetiu sem duplicar"));
      assert.equal((await pedidoDe(ped)).by, null, "o ator gravado continua sendo o sistema (a auto chegou primeiro)");
      assert.equal((await slotDe(ped)).status, "booked");
    } finally { await A.query("rollback").catch(() => {}); await A.end(); await B.end(); }
  });

  await cenario("HOM-PROD-08 | confirmacao MANUAL do Owner segura locks x automatica: a automatica ESPERA e reconhece, sem segunda agenda", async () => {
    const { ped, p } = await pronto();
    const A = await novaConexao(); const B = await novaConexao();
    try {
      await A.query("begin");
      await confirmarComoOwner(A, ped);
      const pb = auto(B, p).then((v) => ({ v }), (e) => ({ e }));
      await aguardarBloqueio(B);
      await A.query("commit");
      const rb = await pb;
      assert.ok(!rb.e, rb.e?.message);
      assert.ok(["ja_confirmado", "bloqueado"].includes(rb.v.resultado), JSON.stringify(rb.v));
      assert.equal(await agendasDe(ped), 1);
      assert.equal((await pedidoDe(ped)).by, dono, "o Owner que confirmou primeiro continua como ator");
      assert.equal(await auditoriasAuto(ped), 0, "a automatica nao gravou auditoria de uma confirmacao que nao fez");
    } finally { await A.query("rollback").catch(() => {}); await A.end(); await B.end(); }
  });

  await cenario("HOM-PROD-08 | confirmacao automatica segura locks x CANCELAMENTO pelo cliente: o cancelamento ESPERA e e recusado (pagamento ativo)", async () => {
    const { ped, p } = await pronto();
    const A = await novaConexao(); const B = await novaConexao();
    try {
      await A.query("begin");
      const ra = await auto(A, p);
      const pb = (async () => { await B.query("begin"); try { await comoAuth(B, ped.uid, "select public.cancel_my_appointment_request($1)", [ped.req]); await B.query("commit"); return { ok: true }; } catch (e) { await B.query("rollback"); return { e }; } })();
      await aguardarBloqueio(B);
      await A.query("commit");
      const rb = await pb;
      assert.equal(ra.resultado, "confirmado");
      assert.ok(rb.e, "cancelar um atendimento confirmado e pago nao pode passar em silencio");
      assert.equal((await pedidoDe(ped)).status, "encerrada"); assert.equal(await agendasDe(ped), 1);
    } finally { await A.query("rollback").catch(() => {}); await A.end(); await B.end(); }
  });

  await cenario("HOM-PROD-08 | liberacao da reserva vencida segura locks x confirmacao automatica: a confirmacao ESPERA e a reserva do pagamento recebido NAO e solta", async () => {
    const { ped, p } = await pronto(); await expirar(p);
    const { a, b } = await emOrdem((A) => release(A, p), (B) => auto(B, p));
    assert.notEqual(a, "liberada", "pagamento recebido nunca libera o horario");
    assert.equal(b.resultado, "confirmado"); assert.equal(await agendasDe(ped), 1);
  });

  // ---------- HOM-PROD-08B: microssegundos, intervalo entre tentativas, limite, chave e recuperacao de curso ----------
  const unicaTx = async (c, fn) => { await c.query("begin"); try { const r = await fn(); await c.query("commit"); return r; } catch (e) { await c.query("rollback").catch(() => {}); throw e; } };
  const porProv = (c, p) => c.query("select public.pay_auto_confirm_by_provider($1) v", [prov(p)]).then((r) => r.rows[0].v);
  const estadoAuto = async (p) => (await admin.query("select status, attempts, last_reason from public.pay_auto_confirmations where payment_id=$1", [p.id])).rows[0];
  const revisoesAuto = async (p) => (await admin.query("select count(*)::int n from public.pay_reconciliation_log where payment_id=$1 and kind='confirmacao_automatica_bloqueada'", [p.id])).rows[0].n;
  const vencerAuto = (p) => admin.query("update public.pay_auto_confirmations set next_attempt_at = now() - interval '1 second' where payment_id=$1", [p.id]);
  const chaveAuto = (ligada) => admin.query("update public.pay_auto_confirm_settings set enabled = $1", [ligada]);
  const rajada = async (p, n = 8) => { // n conexoes ao mesmo tempo, metade pela funcao direta e metade pelo caminho do webhook
    const cs = await Promise.all(Array.from({ length: n }, novaConexao));
    try { return await Promise.all(cs.map((c, i) => (i % 2 ? auto(c, p) : porProv(c, p)))); } finally { await Promise.all(cs.map((c) => c.end())); }
  };
  async function armarFalhaAgenda() { // a gravacao da agenda passa a falhar com 55P03 (transitoria) ate desarmar
    await admin.query(`create table if not exists public.t_falha_conc(on_ boolean); delete from public.t_falha_conc; insert into public.t_falha_conc values (true);
      create or replace function public.t_falha_conc_fn() returns trigger language plpgsql as $$ begin
        if exists (select 1 from public.t_falha_conc where on_) then raise exception 'indisponivel' using errcode = '55P03'; end if; return new; end $$;
      drop trigger if exists t_falha_conc_trg on public.op_records;
      create trigger t_falha_conc_trg before insert on public.op_records for each row when (new.collection = 'schedule_items') execute function public.t_falha_conc_fn();`);
  }
  const desarmarFalhaAgenda = () => admin.query("update public.t_falha_conc set on_ = false");

  await cenario("HOM-PROD-08B | microssegundos: 8 confirmacoes simultaneas de horario sub-milissegundo preservam o horario EXATO e agendam uma unica vez", async () => {
    for (const micros of [123456, 1]) {
      const ped = await novoPedido();
      await admin.query(`update public.appointment_slots set starts_at = date_trunc('minute', starts_at) + make_interval(secs => $2::numeric / 1000000),
        ends_at = date_trunc('minute', ends_at) + make_interval(secs => $2::numeric / 1000000) where id = $1`, [ped.slot, micros]);
      const p = await cobranca(ped);
      assert.equal(await ev(admin, p, "PAYMENT_RECEIVED"), "aplicado");
      const antes = (await admin.query("select starts_at::text s, ends_at::text e from public.appointment_slots where id=$1", [ped.slot])).rows[0];
      const res = (await rajada(p)).map((r) => r.resultado);
      assert.equal(res.filter((x) => x === "confirmado").length, 1, `micros=${micros} ${JSON.stringify(res)}`);
      assert.ok(res.every((x) => ["confirmado", "ja_confirmado"].includes(x)), JSON.stringify(res));
      assert.equal(await agendasDe(ped), 1, `micros=${micros}: uma unica agenda`);
      const sl = (await admin.query("select starts_at::text s, ends_at::text e, status, held_by_request_id h from public.appointment_slots where id=$1", [ped.slot])).rows[0];
      assert.deepEqual([sl.s, sl.e], [antes.s, antes.e], `micros=${micros}: o horario reservado nao muda`);
      assert.deepEqual([sl.status, sl.h], ["booked", ped.req], `micros=${micros}: horario do proprio cliente, sem falso reagendamento`);
      const pd = await pedidoDe(ped);
      const doc = (await admin.query("select document d from public.op_records where collection='schedule_items' and id=$1", [pd.sid])).rows[0].d;
      const ig = (await admin.query("select ($1::timestamptz = starts_at) i, ($2::timestamptz = ends_at) f from public.appointment_slots where id=$3", [doc.starts_at, doc.ends_at, ped.slot])).rows[0];
      assert.deepEqual([ig.i, ig.f], [true, true], `micros=${micros}: o item da agenda e identico ao horario contratado`);
    }
  });

  await cenario("HOM-PROD-08B | intervalo entre tentativas: falha transitoria, 8 repeticoes simultaneas dentro do recuo nao consomem tentativa; vencido o recuo, 1 confirma", async () => {
    const { ped, p } = await pronto();
    await armarFalhaAgenda();
    try {
      const r1 = await auto(admin, p);
      assert.deepEqual([r1.resultado, r1.motivo], ["tentar_novamente", "erro_55P03"], JSON.stringify(r1));
      assert.equal((await estadoAuto(p)).attempts, 1);
    } finally { await desarmarFalhaAgenda(); }
    const dentro = (await rajada(p)).map((r) => r.resultado);
    assert.ok(dentro.every((x) => x === "tentar_novamente"), "dentro do recuo ninguem executa: " + JSON.stringify(dentro));
    assert.equal((await estadoAuto(p)).attempts, 1, "replay (webhook duplicado) nao consome tentativa");
    assert.equal(await agendasDe(ped), 0); assert.equal((await pedidoDe(ped)).sid, null);
    await vencerAuto(p);
    const depois = (await rajada(p)).map((r) => r.resultado);
    assert.equal(depois.filter((x) => x === "confirmado").length, 1, JSON.stringify(depois));
    assert.ok(depois.every((x) => ["confirmado", "ja_confirmado"].includes(x)), JSON.stringify(depois));
    assert.equal(await agendasDe(ped), 1); assert.equal(await auditoriasAuto(ped), 1);
    assert.equal((await slotDe(ped)).status, "booked");
  });

  await cenario("HOM-PROD-08B | limite de 5 tentativas: 8 chamadas simultaneas bloqueiam, abrem UMA pendencia do Owner e nunca agendam", async () => {
    const { ped, p } = await pronto();
    await admin.query("insert into public.pay_auto_confirmations(payment_id, request_id, status, attempts, next_attempt_at, last_reason) values ($1,$2,'pendente',5,now() - interval '1 hour','erro_55P03')", [p.id, ped.req]);
    const res = (await rajada(p)).map((r) => r.resultado);
    assert.ok(res.every((x) => x === "bloqueado"), JSON.stringify(res));
    assert.equal((await estadoAuto(p)).status, "bloqueado");
    assert.equal(await revisoesAuto(p), 1, "uma unica pendencia do Owner");
    assert.equal(await agendasDe(ped), 0); assert.equal((await slotDe(ped)).h, ped.req);
  });

  await cenario("HOM-PROD-08B | desligar a chave: a execucao em curso conclui antes (FOR SHARE) e, desligada, nada novo e gravado nem confirmado", async () => {
    try {
      const { ped, p } = await pronto();
      const { a, b } = await emOrdem((A) => auto(A, p), (B) => B.query("update public.pay_auto_confirm_settings set enabled = false").then(() => "desligado_aplicado"));
      assert.equal(a.resultado, "confirmado"); assert.equal(b, "desligado_aplicado", "desligar ESPEROU a execucao em curso");
      assert.equal(await agendasDe(ped), 1, "a execucao que ja tinha comecado foi concluida por inteiro");
      const q = await pronto();
      assert.equal((await auto(admin, q.p)).resultado, "desligado");
      assert.equal((await porProv(admin, q.p)).resultado, "desligado");
      assert.equal(await estadoAuto(q.p), undefined, "desligada: nao grava estado");
      assert.equal(await agendasDe(q.ped), 0);
      await chaveAuto(true);
      const r = await pronto();
      const { b: b2 } = await emOrdem((A) => A.query("update public.pay_auto_confirm_settings set enabled = false"), (B) => auto(B, r.p));
      assert.equal(b2.resultado, "desligado", "quem chega depois de desligar ve desligado");
      assert.equal(await agendasDe(r.ped), 0); assert.equal(await estadoAuto(r.p), undefined);
    } finally { await chaveAuto(true); }
  });

  // ---- Cursos: matricula pelo Pix (recuperacao da matricula x evento financeiro adverso) ----
  let nCurso = 0;
  const FALHA_CURSO = `
    create table if not exists public.t_falha_curso(on_ boolean); delete from public.t_falha_curso; insert into public.t_falha_curso values (true);
    create or replace function public.t_falha_curso_fn() returns trigger language plpgsql as $$ begin
      if exists (select 1 from public.t_falha_curso where on_) and new.status in ('pagamento_confirmado','matriculada') and old.status is distinct from new.status then
        raise exception 'falha de teste' using errcode = '40001'; end if; return new; end $$;
    drop trigger if exists t_falha_curso_trg on public.course_enrollment_requests;
    create trigger t_falha_curso_trg before update on public.course_enrollment_requests for each row execute function public.t_falha_curso_fn();`;
  async function cursoPendente() { // pedido aprovado, Pix criado, recebimento aplicado com falha transitoria na matricula => 'matricula_pendente'
    const n = ++nCurso; const oid = `conc-curso-${n}`; const aluno = randomUUID();
    await admin.query("insert into auth.users(id,email) values ($1,$2)", [aluno, `aluno${n}@conc.test`]);
    const salvar = (action, table, after) => unicaTx(admin, async () => {
      const rev = Number((await admin.query("select revision from public.op_meta where id = 1")).rows[0].revision);
      return comoAuth(admin, dono, "select public.op_apply($1,$2,$3,'{}'::jsonb,null,$4::jsonb) r", [rev, `kc-${n}-${++seq}`, action, JSON.stringify([{ table, id: after.id, after }])]);
    });
    const inicio = new Date(Date.now() + (10 * 24 + n * 3) * 3600e3);
    await salvar("definition.save", "activity_definitions", { id: `c-${oid}`, title: `TESTE INTERNO ${oid}`, kind: "course", summary: "Descricao", price_cents: 19900, published: true });
    await salvar("offering.save", "activity_offerings", { id: oid, title: `TESTE INTERNO ${oid}`, definition_id: `c-${oid}`, professional_id: "prof-A", mode: "online", capacity: 3, price_cents: 19900, summary: "Descricao", published: true });
    await admin.query("insert into public.op_records(collection,id,document) values ('schedule_items',$1,$2::jsonb)", [`aula-${oid}`, JSON.stringify({ id: `aula-${oid}`, title: "Aula", kind: "course", offering_id: oid, mode: "online", professional_id: "prof-A", starts_at: inicio.toISOString(), ends_at: new Date(inicio.valueOf() + 3600e3).toISOString(), status: "booked" })]);
    const req = (await unicaTx(admin, () => comoAuth(admin, aluno, "select public.request_course_enrollment($1::uuid,$2) r", [randomUUID(), oid]))).rows[0].r.id;
    const u = (await admin.query("select updated_at::text u from public.course_enrollment_requests where id=$1", [req])).rows[0].u;
    await unicaTx(admin, () => comoAuth(admin, dono, "select public.admin_decide_course_enrollment_request($1::uuid,$2::timestamptz,'aprovar') r", [req, u]));
    await admin.query("insert into public.course_pix_policies(offering_id,enabled) values($1,true)", [oid]);
    const pay = (await admin.query("select public.course_pix_prepare($1,$2,$3) v", [aluno, req, randomUUID()])).rows[0].v;
    const provCurso = `pay_curso_${n}`;
    await admin.query("select public.course_pix_register($1,$2,null,null)", [pay.id, provCurso]);
    const evC = async (c, nome, valor = 19900) => (await c.query("select public.course_pix_apply_event($1,$2,$3,$4,$5,'PIX') v", [`evc_${n}_${++nEv}_${randomUUID().slice(0, 6)}`, nome, provCurso, pay.external_reference, valor])).rows[0].v;
    const tentarC = (c) => c.query("select public.course_pix_retry_enrollment($1) v", [pay.id]).then((r) => r.rows[0].v);
    const pagC = async () => (await admin.query("select status, enrollment_outcome o from public.course_pix_payments where id=$1", [pay.id])).rows[0];
    const matriculasC = async () => (await admin.query("select count(*)::int n from public.op_records where collection='enrollments' and document->>'offering_id'=$1", [oid])).rows[0].n;
    const reqStatusC = async () => (await admin.query("select status from public.course_enrollment_requests where id=$1", [req])).rows[0].status;
    await admin.query(FALHA_CURSO);
    try { assert.equal((await evC(admin, "PAYMENT_RECEIVED")).resultado, "aplicado"); } finally { await admin.query("update public.t_falha_curso set on_ = false"); }
    assert.equal((await pagC()).o, "matricula_pendente", "recebido com falha transitoria: matricula pendente (nunca pagamento_tardio)");
    assert.equal(await matriculasC(), 0);
    return { evC, tentarC, pagC, matriculasC, reqStatusC };
  }

  await cenario("HOM-PROD-08B | cursos: ESTORNO em andamento segura locks x recuperacao da matricula: a recuperacao ESPERA e NAO matricula (revisao financeira)", async () => {
    const c = await cursoPendente();
    const { a, b } = await emOrdem((A) => c.evC(A, "PAYMENT_REFUND_IN_PROGRESS"), (B) => c.tentarC(B));
    assert.equal(a.resultado, "aplicado");
    assert.notEqual(b.resultado, "matriculada", JSON.stringify(b)); assert.notEqual(b.resultado, "ja_matriculada");
    assert.equal(await c.matriculasC(), 0, "nenhuma matricula durante revisao financeira");
    assert.equal((await c.pagC()).o, "revisao");
    assert.equal(await c.reqStatusC(), "aguardando_pagamento");
  });

  await cenario("HOM-PROD-08B | cursos: recuperacao segura locks x ESTORNO em andamento: o estorno ESPERA; matricula concluida nao e desfeita (decisao do Owner) e nao duplica", async () => {
    const c = await cursoPendente();
    const { a, b } = await emOrdem((A) => c.tentarC(A), (B) => c.evC(B, "PAYMENT_REFUND_IN_PROGRESS"));
    assert.ok(["matriculada", "ja_matriculada"].includes(a.resultado), JSON.stringify(a));
    // Matricula ja concluida: o evento fica registrado, mas nao desfaz a matricula sozinho (como nos atendimentos).
    assert.equal(b.resultado, "sem_mudanca", JSON.stringify(b));
    assert.equal(await c.matriculasC(), 1, "uma unica matricula operacional");
    assert.deepEqual(await c.pagC(), { status: "recebido", o: "matriculada" });
    assert.equal(await c.reqStatusC(), "matriculada");
  });

  await cenario("HOM-PROD-08B | cursos: 8 recuperacoes simultaneas da matricula pendente geram UMA matricula", async () => {
    const c = await cursoPendente();
    const cs = await Promise.all(Array.from({ length: 8 }, novaConexao));
    try {
      const rs = (await Promise.all(cs.map((x) => c.tentarC(x)))).map((r) => r.resultado);
      assert.ok(rs.every((x) => ["matriculada", "ja_matriculada"].includes(x)), JSON.stringify(rs));
      assert.equal(rs.filter((x) => x === "matriculada").length, 1, JSON.stringify(rs));
      assert.equal(await c.matriculasC(), 1);
      assert.deepEqual(await c.pagC(), { status: "recebido", o: "matriculada" });
      assert.equal(await c.reqStatusC(), "matriculada");
    } finally { await Promise.all(cs.map((x) => x.end())); }
  });

  await admin.query("drop trigger if exists t_falha_conc_trg on public.op_records; drop trigger if exists t_falha_curso_trg on public.course_enrollment_requests");
  await cenario("HOM-PROD-08 | estresse: 60 rodadas com RECEIVED, ESTORNO, CHARGEBACK, confirmacao automatica (x2), manual do Owner e cancelamento em conexoes concorrentes", async () => {
    const cs = await Promise.all(Array.from({ length: 6 }, novaConexao));
    const embaralhar = (a) => a.map((x) => [Math.random(), x]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
    const erros = []; const finais = {};
    try {
      for (let i = 0; i < 60; i++) {
        const ped = await novoPedido(); const p = await cobranca(ped);
        if (i % 2 === 0) await ev(admin, p, "PAYMENT_RECEIVED");
        const unica = async (c, fn) => { await c.query("begin"); try { const r = await fn(); await c.query("commit"); return r; } catch (e) { await c.query("rollback").catch(() => {}); throw e; } };
        const todas = [
          (c) => ev(c, p, "PAYMENT_RECEIVED"), (c) => ev(c, p, "PAYMENT_REFUND_IN_PROGRESS"), (c) => ev(c, p, "PAYMENT_CHARGEBACK_REQUESTED"),
          (c) => auto(c, p), (c) => auto(c, p),
          (c) => unica(c, () => confirmarComoOwner(c, ped)).catch((e) => { if (!/PT40|PT42|stale|revis|payment|pagamento/i.test(String(e.code ?? "") + e.message)) throw e; }),
          (c) => unica(c, () => comoAuth(c, ped.uid, "select public.cancel_my_appointment_request($1)", [ped.req])).catch((e) => { if (!/PT40|22023|payment|pagamento|cobranca/i.test(String(e.code ?? "") + e.message)) throw e; }),
        ];
        const ops = embaralhar(todas).slice(0, 3 + Math.floor(Math.random() * 4));
        const rs = await Promise.allSettled(ops.map((op, k) => op(cs[k])));
        for (const r of rs) if (r.status === "rejected") erros.push(`${r.reason.code ?? ""} ${r.reason.message}`);
        const e = await estado(p); const s = await slotDe(ped); const pd = await pedidoDe(ped); const ag = await agendasDe(ped);
        finais[`${e.status}/${pd.status}/${ag}`] = (finais[`${e.status}/${pd.status}/${ag}`] ?? 0) + 1;
        assert.ok(ag <= 1, `duas agendas para o mesmo pedido na rodada ${i}`);
        assert.ok(pd.status !== "encerrada" || (ag === 1 && s.status === "booked" && s.h === ped.req), `encerrada sem agenda ou sem horario reservado ao pedido na rodada ${i}: ${JSON.stringify({ pd, ag, s })}`);
        assert.ok(ag === 0 || pd.sid !== null, `agenda sem vinculo no pedido na rodada ${i}`);
        if (ag === 1) { // nenhuma agenda sem recebimento: precisa existir evento de recebimento aplicado para o pagamento
          const evs = (await admin.query("select event from public.appointment_payment_events where payment_id=$1 order by received_at, id", [p.id])).rows.map((x) => x.event);
          assert.ok(evs.some((x) => x === "PAYMENT_RECEIVED" || x === "PAYMENT_CONFIRMED"), `agenda SEM recebimento na rodada ${i}: pagamento=${JSON.stringify(e)} eventos=${JSON.stringify(evs)}`);
        }
        const refund = (await admin.query("select count(*)::int n from public.appointment_payment_events where payment_id=$1 and event in ('PAYMENT_REFUND_IN_PROGRESS','PAYMENT_CHARGEBACK_REQUESTED')", [p.id])).rows[0].n;
        assert.ok(!(refund > 0 && e.outcome === "elegivel"), `elegivel COM estorno/contestacao na rodada ${i}`);
      }
      assert.deepEqual(erros, [], "erros inesperados (inclui deadlock 40P01)");
      console.log("      estados finais (pagamento/pedido/agendas):", JSON.stringify(finais));
    } finally { await Promise.all(cs.map((c) => c.end())); }
  });

  await cenario("estresse: 80 rodadas com RECEIVED, DELETED, ESTORNO, reavaliacao e liberacao em conexoes concorrentes: sem deadlock e com invariantes", async () => {
    const cs = await Promise.all(Array.from({ length: 5 }, novaConexao));
    const embaralhar = (a) => a.map((x) => [Math.random(), x]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
    const erros = []; const finais = {};
    try {
      for (let i = 0; i < 80; i++) {
        const ped = await novoPedido(); const p = await cobranca(ped); await expirar(p);
        if (i % 2 === 0) { await ev(admin, p, "PAYMENT_RECEIVED"); await legadoTardio(p); }
        const todas = [
          (c) => ev(c, p, "PAYMENT_RECEIVED"), (c) => ev(c, p, "PAYMENT_DELETED"), (c) => ev(c, p, "PAYMENT_REFUND_IN_PROGRESS"),
          (c) => reavaliar(c, p), (c) => release(c, p), (c) => ev(c, p, "PAYMENT_RECEIVED"),
        ];
        const ops = embaralhar(todas).slice(0, 2 + Math.floor(Math.random() * 4)); // 2 a 5 operacoes concorrentes, combinacao aleatoria
        const rs = await Promise.allSettled(ops.map((op, k) => op(cs[k])));
        for (const r of rs) if (r.status === "rejected") erros.push(`${r.reason.code ?? ""} ${r.reason.message}`);
        const e = await estado(p); const s = await slotDe(ped);
        const refund = (await admin.query("select count(*)::int n from public.appointment_payment_events where payment_id=$1 and event='PAYMENT_REFUND_IN_PROGRESS'", [p.id])).rows[0].n;
        const chave = `${e.status}/${e.outcome}`; finais[chave] = (finais[chave] ?? 0) + 1;
        assert.ok(!(e.status === "cancelado" && e.outcome === "elegivel"), `cancelado e elegivel na rodada ${i}`);
        assert.ok(e.outcome !== "elegivel" || e.status === "recebido", `elegivel sem recebido na rodada ${i}: ${chave}`);
        assert.ok(!(refund > 0 && e.outcome === "elegivel"), `elegivel COM estorno em andamento na rodada ${i}`);
        assert.ok(!(e.status === "recebido" && s.h !== ped.req), `pago e recebido, mas horario liberado/tomado na rodada ${i}: ${JSON.stringify(s)}`);
      }
      assert.deepEqual(erros, [], "erros inesperados (inclui deadlock 40P01)");
      console.log("      estados finais:", JSON.stringify(finais));
    } finally { await Promise.all(cs.map((c) => c.end())); }
  });
} finally {
  await admin.end().catch(() => {});
  await servidor.stop().catch(() => {});
  rmSync(DATA, { recursive: true, force: true });
}
const falhas = resultados.filter((r) => !r.ok).length;
console.log(`\n${resultados.length - falhas}/${resultados.length} cenarios OK`);
process.exitCode = falhas ? 1 : 0;
