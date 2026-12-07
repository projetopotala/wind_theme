/*
 * HOM-PROD-02 §4 | Concorrencia REAL da guarda do rollback 202612070001 contra mudancas da configuracao
 * financeira. PGlite tem uma conexao e nao prova serializacao; aqui sobe um PostgreSQL descartavel,
 * sem Docker, aplica TODAS as migrations reais (inclui a 202612070001 e o PAY-13) e executa o ARQUIVO DE
 * ROLLBACK REAL em conexoes independentes, enquanto outra conexao altera pay_runtime_settings.
 * Mesmo padrao homologado de scripts/pay13-concorrencia-postgres.mjs.
 *
 *   node scripts/hom-e2e01-rollback-concorrencia-postgres.mjs
 *
 * Seguranca: diretorio exclusivo (mkdtemp), porta propria validada livre, so 127.0.0.1, ON_ERROR_STOP,
 * codigo de saida conferido, encerramento no finally, logs preservados. Nao le variavel de producao,
 * nao toca Asaas, nao cria cobranca. O rollback roda SOMENTE neste cluster descartavel.
 */
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const ROLLBACK = join(root, "supabase/rollbacks/202612070001_rollback_hom_e2e01_classificacao_ofertas.sql");
const candidatos = [process.env.PGBIN, "C:/Program Files/PostgreSQL/18/bin", "C:/Program Files/PostgreSQL/17/bin", "/usr/lib/postgresql/18/bin", "/usr/lib/postgresql/17/bin"].filter(Boolean);
const win = process.platform === "win32";
const bin = candidatos.find((d) => existsSync(join(d, win ? "initdb.exe" : "initdb")));
if (!bin) { console.log("BLOCKED: PostgreSQL nao encontrado. Defina PGBIN."); process.exit(2); }
const exe = (n) => join(bin, win ? `${n}.exe` : n);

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
const port = await portaLivre(55701);
const tmp = mkdtempSync(join(tmpdir(), "hom-e2e01-rb-"));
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
/* Conexao independente de verdade, com atraso para sobrepor. `args` = ["-c", sql] ou ["-f", arquivo]. */
function sessao(args, atraso = 0) {
  return new Promise((resolve) => setTimeout(() => {
    const t0 = Date.now();
    const p = spawn(exe("psql"), ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "-d", "postgres", "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose", ...args]);
    let out = ""; let err = "";
    const limite = setTimeout(() => { try { p.kill(); } catch { /* ja saiu */ } }, 90000);
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { err += d; });
    p.on("close", (code) => { clearTimeout(limite); resolve({ code, out: out.trim(), err: err.trim(), ms: Date.now() - t0 }); });
  }, atraso));
}
const rollback = (atraso) => sessao(["-f", ROLLBACK], atraso);

const resultados = [];
function checar(nome, ok, detalhe = "") {
  resultados.push({ nome, ok });
  console.log(`${ok ? "PASS" : "FALHA"} ${nome}${ok || !detalhe ? "" : ` | ${detalhe}`}`);
}
const FUNCS = ["admin_list_appointment_service_prices()", "admin_list_course_pix()", "admin_set_appointment_service_price(text,integer,boolean)", "admin_set_pay_offering_policy(text,boolean,boolean)", "submit_appointment_slot_request(uuid,uuid)"];
const impressao = () => sql(`select md5(string_agg(pg_get_functiondef(to_regprocedure('public.${FUNCS[0]}')) || ${FUNCS.slice(1).map((f) => `pg_get_functiondef(to_regprocedure('public.${f}'))`).join(" || ")}, ''))`);
const helperExiste = () => sql("select to_regprocedure('public.pay_offering_is_appointment(text)') is not null") === "t";
const cobrancas = () => sql("select charges_enabled from public.pay_runtime_settings where singleton");

let ligado = false;
try {
  run("initdb", ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--locale=C"]);
  const start = spawnSync(exe("pg_ctl"), ["-D", data, "-o", `-p ${port} -c listen_addresses=127.0.0.1`, "-l", join(tmp, "log.txt"), "-w", "start"], { stdio: "ignore" });
  if (start.status !== 0) throw Error(`pg_ctl start saiu com ${start.status}: ${readFileSync(join(tmp, "log.txt"), "utf8").slice(-600)}`);
  ligado = true;
  const dir = sql("show data_directory");
  if (!dir.replace(/\\/g, "/").includes(tmp.replace(/\\/g, "/"))) throw Error(`cluster inesperado: ${dir}`);
  checar("cluster descartavel proprio desta execucao", true);

  const teste = readFileSync(join(root, "tests/potala/pay13-modo-piloto-exclusivo.test.mjs"), "utf8");
  const pre = /await db\.exec\(`([\s\S]*?)`\);/.exec(teste)?.[1];
  if (!pre) throw Error("preambulo nao encontrado no teste do portal");
  arquivo(`create extension if not exists pgcrypto;\n${pre}`);
  /* Aplica tudo MENOS a 202612070001, fotografa o texto das cinco funcoes (o estado que esta em producao
     antes da publicacao), e so entao aplica a migration. Assim o rollback e comparado com o original. */
  const todas = readdirSync(join(root, "supabase/migrations")).filter((x) => x.endsWith(".sql")).sort();
  const ALVO = "202612070001_hom_e2e01_classificacao_ofertas.sql";
  for (const nome of todas.filter((x) => x !== ALVO)) arquivo(readFileSync(join(root, "supabase/migrations", nome), "utf8"));
  const textoDasFuncoes = () => sql(`select string_agg(p.proname || '=' || md5(p.prosrc), ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('admin_list_appointment_service_prices','admin_list_course_pix','admin_set_appointment_service_price','admin_set_pay_offering_policy','submit_appointment_slot_request')`);
  const textoOriginal = textoDasFuncoes();
  checar("fotografia do texto original das cinco funcoes (antes da 202612070001)", textoOriginal.split(",").length === 5, textoOriginal);
  arquivo(readFileSync(join(root, "supabase/migrations", ALVO), "utf8"));
  checar("todas as migrations reais aplicadas, inclusive 202612070001", helperExiste());
  checar("a migration de fato mudou o texto das funcoes (a comparacao nao e vazia)", textoDasFuncoes() !== textoOriginal);
  checar("a configuracao financeira nasce desligada", cobrancas() === "f", `charges_enabled=${cobrancas()}`);

  const ant = impressao();
  const registros = Number(sql("select count(*) from public.op_records"));

  /* R1: uma mudanca CONCORRENTE liga as cobrancas enquanto o rollback comeca. O rollback precisa
     ESPERAR o bloqueio da linha, enxergar o valor confirmado (true) e recusar. */
  const ligar = sessao(["-c", "begin; update public.pay_runtime_settings set charges_enabled = true where singleton; select pg_sleep(5); commit;"]);
  const r1 = await rollback(1200);
  await ligar;
  checar("R1 a mudanca concorrente confirmou: cobrancas ligadas", cobrancas() === "t", `charges_enabled=${cobrancas()}`);
  checar("R1 o rollback ESPEROU a transacao que mexia na trava (serializacao pelo bloqueio da linha)", r1.ms >= 3000, `esperou ${r1.ms} ms`);
  checar("R1 depois de esperar, viu o valor confirmado e RECUSOU", r1.code !== 0 && /desligue charges_enabled/i.test(r1.err), `code=${r1.code} err=${r1.err.slice(0, 200)}`);
  checar("R1 recusado: as cinco definicoes nao mudaram e o helper continua", impressao() === ant && helperExiste());

  /* R2: o advisory 8713001 e o do PAY-13; quem o segura (como admin_set_pay_pilot_only) faz o rollback esperar. */
  const seguro = sessao(["-c", "begin; select pg_advisory_xact_lock(8713001); select pg_sleep(4); commit;"]);
  const r2 = await rollback(1200);
  await seguro;
  checar("R2 o rollback espera quem segura o advisory do PAY-13 (8713001)", r2.ms >= 2000, `esperou ${r2.ms} ms`);
  checar("R2 com cobrancas ligadas segue RECUSANDO", r2.code !== 0 && /desligue charges_enabled/i.test(r2.err));
  checar("R2 nenhuma configuracao financeira foi alterada pelo rollback", cobrancas() === "t");

  /* R3: ate sem concorrencia, ligado e ligado. Definicoes e registros intactos. */
  const r3 = await rollback();
  checar("R3 sem concorrencia tambem recusa, e rapido", r3.code !== 0 && r3.ms < 3000, `code=${r3.code} ${r3.ms} ms`);
  checar("R3 registros e definicoes preservados apos tres recusas", impressao() === ant && Number(sql("select count(*) from public.op_records")) === registros);

  /* R4: o Owner DESLIGA concorrentemente (segurando advisory e linha, como o PAY-13). O rollback espera,
     enxerga false e so entao e permitido: prova que a espera nao e uma recusa cega. */
  sql("update public.pay_runtime_settings set charges_enabled = true where singleton");
  const desligar = sessao(["-c", "begin; select pg_advisory_xact_lock(8713001); update public.pay_runtime_settings set charges_enabled = false where singleton; select pg_sleep(4); commit;"]);
  const r4 = await rollback(1200);
  await desligar;
  checar("R4 o rollback esperou a transacao que desligava a trava", r4.ms >= 2000, `esperou ${r4.ms} ms`);
  checar("R4 cobrancas desligadas: o rollback e PERMITIDO e termina sem erro", r4.code === 0, `code=${r4.code} err=${r4.err.slice(0, 300)}`);
  checar("R4 o rollback restaurou as definicoes anteriores (o helper novo saiu)", !helperExiste() && impressao() !== ant);
  const depoisDoRollback = textoDasFuncoes();
  checar("R4 FIDELIDADE: o texto das CINCO funcoes e identico ao original, funcao por funcao", depoisDoRollback === textoOriginal, `original=${textoOriginal} | apos=${depoisDoRollback}`);
  checar("R4 a trava segue desligada, nao foi alterada pelo rollback", cobrancas() === "f");
  checar("R4 nenhum registro apagado pelo rollback", Number(sql("select count(*) from public.op_records")) >= registros);
} catch (e) {
  checar(`execucao interrompida: ${String(e.message).slice(0, 300)}`, false);
} finally {
  if (ligado) {
    try { run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]); } catch { console.log("aviso: pg_ctl stop falhou; o cluster pode seguir no ar"); }
  }
  console.log(`\nPostgreSQL descartavel encerrado. Logs e artefatos em ${tmp}`);
  const falhas = resultados.filter((r) => !r.ok).length;
  console.log(`${resultados.length - falhas} de ${resultados.length} verificacoes conforme o esperado.`);
  process.exitCode = falhas ? 1 : 0;
}
