/*
 * HOM-E2E-01 §5 | Concorrencia REAL na reserva de horario de atendimento (cenario A03 da matriz).
 *
 * PGlite abre uma conexao, entao pag-ux-04-reserva-prepagamento-banco.test.mjs declara no nome do
 * cenario que a protecao real (FOR UPDATE + indice unico parcial) nao e exercitada la. Este script
 * sobe um PostgreSQL descartavel, sem Docker, aplica TODAS as migrations reais e dispara conexoes
 * independentes de verdade. Mesmo padrao homologado de scripts/pay13-concorrencia-postgres.mjs.
 *
 *   node scripts/hom-e2e01-slot-concorrencia-postgres.mjs
 *
 * Seguranca: diretorio exclusivo por execucao (mkdtemp), porta propria validada livre, conexao so
 * em 127.0.0.1, ON_ERROR_STOP em tudo que precisa concluir, codigo de saida conferido em initdb,
 * pg_ctl e psql, encerramento no finally e logs preservados. Nao le variavel de producao, nao toca
 * Asaas, nao cria cobranca. Dados sinteticos.
 */
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
/* Aceita 17 ou 18; o caminho tambem pode vir por PGBIN, sem depender de variavel de producao. */
const candidatos = [process.env.PGBIN, "C:/Program Files/PostgreSQL/18/bin", "C:/Program Files/PostgreSQL/17/bin", "/usr/lib/postgresql/18/bin", "/usr/lib/postgresql/17/bin"].filter(Boolean);
const win = process.platform === "win32";
const bin = candidatos.find((d) => existsSync(join(d, win ? "initdb.exe" : "initdb")));
if (!bin) {
  console.log("BLOCKED: PostgreSQL nao encontrado. Procurado em:\n  " + candidatos.join("\n  "));
  console.log("Defina PGBIN com a pasta bin do PostgreSQL e rode de novo.");
  process.exit(2);
}
const exe = (n) => join(bin, win ? `${n}.exe` : n);

/* Porta propria, confirmada livre antes de usar. */
async function portaLivre(inicio) {
  for (let p = inicio; p < inicio + 40; p += 1) {
    const ok = await new Promise((resolve) => {
      const s = createServer();
      s.once("error", () => resolve(false));
      s.once("listening", () => s.close(() => resolve(true)));
      s.listen(p, "127.0.0.1");
    });
    if (ok) return p;
  }
  throw Error("nenhuma porta local livre");
}
const port = await portaLivre(55601);

/* Diretorio exclusivo desta execucao, com marcador de propriedade. */
const tmp = mkdtempSync(join(tmpdir(), "hom-e2e01-slot-"));
const data = join(tmp, "data");
writeFileSync(join(tmp, "PERTENCE-AO-TESTE-HOM-E2E01"), `criado em ${new Date().toISOString()}\nporta ${port}\n`);

function run(n, args, opts = {}) {
  const r = spawnSync(exe(n), args, { encoding: "utf8", ...opts });
  if (r.status !== 0) throw Error(`${n} saiu com ${r.status}: ${(r.stderr || r.stdout || "").slice(-600)}`);
  return (r.stdout || "").trim();
}
const base = ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "-d", "postgres", "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1"];
const sql = (s) => run("psql", [...base, "-c", s]);
function arquivo(s) {
  const p = join(tmp, `sql-${Math.random().toString(16).slice(2)}.sql`);
  writeFileSync(p, s);
  run("psql", [...base, "-f", p]);
}
const uuid = (saida) => saida.split(/\r?\n/).map((x) => x.trim()).find((x) => /^[0-9a-f-]{36}$/.test(x));
/* Conexao independente de verdade: processo psql proprio, com atraso opcional para sobrepor. */
function sessao(s, atraso = 0) {
  return new Promise((resolve) => setTimeout(() => {
    /* VERBOSITY=verbose para o SQLSTATE aparecer: a prova e o codigo do contrato, nao a mensagem. */
    const p = spawn(exe("psql"), ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "-d", "postgres", "-X", "-A", "-t", "-v", "VERBOSITY=verbose", "-c", s]);
    let out = ""; let err = "";
    const limite = setTimeout(() => { try { p.kill(); } catch { /* ja saiu */ } }, 60000);
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { err += d; });
    p.on("close", (code) => { clearTimeout(limite); resolve({ code, out: out.trim(), err: err.trim() }); });
  }, atraso));
}

const OWNER = "00000000-0000-0000-0000-0000000000f1";
const A = "00000000-0000-0000-0000-0000000000a1";
const B = "00000000-0000-0000-0000-0000000000b1";
const resultados = [];
function checar(nome, ok, detalhe = "") {
  resultados.push({ nome, ok });
  console.log(`${ok ? "PASS" : "FALHA"} ${nome}${ok || !detalhe ? "" : ` | ${detalhe}`}`);
}

let ligado = false;
try {
  run("initdb", ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--locale=C"]);
  const start = spawnSync(exe("pg_ctl"), ["-D", data, "-o", `-p ${port} -c listen_addresses=127.0.0.1`, "-l", join(tmp, "log.txt"), "-w", "start"], { stdio: "ignore" });
  if (start.status !== 0) throw Error(`pg_ctl start saiu com ${start.status}: ${readFileSync(join(tmp, "log.txt"), "utf8").slice(-600)}`);
  ligado = true;
  /* Confere que estamos no banco descartavel, e nao em outro cluster por acidente. */
  const dir = sql("show data_directory");
  if (!dir.replace(/\\/g, "/").includes(tmp.replace(/\\/g, "/"))) throw Error(`cluster inesperado: ${dir}`);
  checar("cluster descartavel proprio desta execucao", true);

  /* Preambulo igual ao dos testes do portal, reaproveitado do arquivo de teste para nao divergir. */
  const teste = readFileSync(join(root, "tests/potala/pay13-modo-piloto-exclusivo.test.mjs"), "utf8");
  const pre = /await db\.exec\(`([\s\S]*?)`\);/.exec(teste)?.[1];
  if (!pre) throw Error("preambulo nao encontrado no teste do portal");
  arquivo(`create extension if not exists pgcrypto;\n${pre}`);
  for (const nome of readdirSync(join(root, "supabase/migrations")).filter((x) => x.endsWith(".sql")).sort()) {
    arquivo(readFileSync(join(root, "supabase/migrations", nome), "utf8"));
  }
  arquivo("grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role;");

  /* O nome do solicitante sai de split_part(email,'@',1) quando nao ha perfil, e submit_appointment_request
     exige de 2 a 100 caracteres: um local-part de uma letra reprovaria o cenario, nao o contrato. */
  sql(`insert into auth.users(id,email) values ('${OWNER}','owner@e2e.test'),('${A}','clientea@e2e.test'),('${B}','clienteb@e2e.test'); insert into public.users(id,role,name,email,active) values ('${OWNER}','owner','Owner','owner@e2e.test',true)`);
  sql(`insert into public.op_records(collection,id,document) values ('profiles','prof-e2e','{"display_name":"Profissional E2E","active":true,"published":true,"roles":["professional"]}'),('activity_definitions','def-e2e','{"id":"def-e2e","kind":"appointment","title":"Atendimento E2E"}'),('activity_offerings','of-e2e','{"definition_id":"def-e2e","active":true,"published":true,"professional_id":"prof-e2e","mode":"online"}'); insert into public.appointment_service_prices(offering_id,amount_cents,active) values ('of-e2e',10000,true)`);

  /* appointment_slots tem indice unico (profissional, inicio, fim): cada cenario precisa do seu horario. */
  let hora = 0;
  const novoSlot = () => {
    hora += 2;
    return uuid(sql(`insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,status,created_by) values ('of-e2e','prof-e2e',date_trunc('hour',now())+interval '3 days ${hora} hours',date_trunc('hour',now())+interval '3 days ${hora + 1} hours','available','${OWNER}') returning id`));
  };

  /* Uma reserva sincrona primeiro: se o cenario estiver incompleto, o erro aparece inteiro agora,
     em vez de virar seis falhas sem causa. */
  const ensaio = novoSlot();
  try {
    sql(`select set_config('test.uid','${A}',false); set role authenticated; select (public.submit_appointment_slot_request(gen_random_uuid(),'${ensaio}'))::text; reset role;`);
    checar("cenario valido: uma reserva sequencial funciona", true);
  } catch (e) {
    checar("cenario valido: uma reserva sequencial funciona", false, String(e.message).slice(0, 700));
    throw e;
  }
  const reservar = (uid, slot, chave, dormir) =>
    `begin; select set_config('test.uid','${uid}',true); set local role authenticated; select (public.submit_appointment_slot_request(${chave},'${slot}'))::text;${dormir ? " select pg_sleep(2);" : ""} commit;`;

  /* --- A03: dois clientes DIFERENTES disputam o mesmo horario --- */
  let slot = novoSlot();
  let [s1, s2] = await Promise.all([
    sessao(reservar(A, slot, "gen_random_uuid()", true)),
    sessao(reservar(B, slot, "gen_random_uuid()", false), 300),
  ]);
  let pedidos = sql(`select count(*) from public.appointment_requests where appointment_slot_id='${slot}'`);
  const vencedoras = [s1, s2].filter((x) => x.code === 0).length;
  checar("A03 exatamente uma sessao reservou o horario", vencedoras === 1, JSON.stringify({ s1: s1.code, s2: s2.code }));
  checar("A03 um unico pedido para o horario disputado", pedidos === "1", `pedidos=${pedidos}`);
  const preso = sql(`select (s.status='held' and s.held_by_request_id=r.id)::text from public.appointment_slots s join public.appointment_requests r on r.appointment_slot_id=s.id where s.id='${slot}'`);
  checar("A03 o horario ficou 'held' preso ao pedido vencedor", preso === "true", `preso=${preso}`);
  /* A recusa precisa ser o SQLSTATE do contrato, nao uma mensagem generica. */
  const perdedora = [s1, s2].find((x) => x.code !== 0);
  checar("A03 a perdedora recusou com o SQLSTATE do contrato (PT409)", /PT409/.test(perdedora?.err || ""), `err=${(perdedora?.err || "").slice(0, 400)}`);

  /* --- Mesmo cliente, MESMA chave de idempotencia, em paralelo --- */
  slot = novoSlot();
  const chave = uuid(sql("select gen_random_uuid()"));
  [s1, s2] = await Promise.all([
    sessao(reservar(A, slot, `'${chave}'`, true)),
    sessao(reservar(A, slot, `'${chave}'`, false), 300),
  ]);
  pedidos = sql(`select count(*) from public.appointment_requests where appointment_slot_id='${slot}'`);
  checar("idempotencia concorrente: mesma chave cria UM pedido", pedidos === "1", `pedidos=${pedidos}`);
  checar("idempotencia concorrente: as DUAS sessoes recebem o pedido, sem PT409 enganoso", s1.code === 0 && s2.code === 0, JSON.stringify({ s1: s1.code, s2: s2.code, e1: s1.err.slice(0, 200), e2: s2.err.slice(0, 200) }));

  /* --- Mesmo cliente, tentativas DISTINTAS: a segunda nao cria outro pedido para o mesmo slot --- */
  slot = novoSlot();
  [s1, s2] = await Promise.all([
    sessao(reservar(A, slot, "gen_random_uuid()", true)),
    sessao(reservar(A, slot, "gen_random_uuid()", false), 300),
  ]);
  pedidos = sql(`select count(*) from public.appointment_requests where appointment_slot_id='${slot}'`);
  checar("tentativas distintas do mesmo cliente nao duplicam a reserva", pedidos === "1", `pedidos=${pedidos}`);

  /* --- Cancelamento e nova reserva: o horario volta a ser disputavel, uma vez so --- */
  const pedidoAtual = uuid(sql(`select id::text from public.appointment_requests where appointment_slot_id='${slot}' limit 1`));
  sql(`update public.appointment_requests set status='cancelada', cancelled_at=now() where id='${pedidoAtual}'`);
  sql(`update public.appointment_slots set status='available', held_by_request_id=null where id='${slot}'`);
  [s1, s2] = await Promise.all([
    sessao(reservar(B, slot, "gen_random_uuid()", true)),
    sessao(reservar(A, slot, "gen_random_uuid()", false), 300),
  ]);
  const depois = sql(`select count(*) from public.appointment_requests where appointment_slot_id='${slot}' and status in ('recebida','em_contato')`);
  checar("apos cancelar, o horario e reservavel de novo por UMA sessao", depois === "1", `ativos=${depois}`);
} catch (e) {
  checar(`execucao interrompida: ${String(e.message).slice(0, 300)}`, false);
} finally {
  if (ligado) {
    try { run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]); } catch { console.log("aviso: pg_ctl stop falhou; o cluster pode seguir no ar"); }
  }
  /* Logs preservados de proposito: o diretorio e exclusivo e marcado, e nao e removido aqui. */
  console.log(`\nPostgreSQL descartavel encerrado. Logs e artefatos em ${tmp}`);
  const falhas = resultados.filter((r) => !r.ok).length;
  console.log(`${resultados.length - falhas} de ${resultados.length} verificacoes conforme o esperado.`);
  process.exitCode = falhas ? 1 : 0;
}
