/**
 * HOM-E2E-01 §5 | Fixture visual isolada. Monta uma pagina com o CSS REAL do repositorio e so os
 * dois controles reclamados pelo Owner: os campos da Central (tema escuro) e os botoes do catalogo
 * publico. A Central e o catalogo servidos pelo preview nao renderizam esses elementos sem ambiente
 * configurado e sem dado, entao esta fixture e a unica forma de ver a correcao sem tocar producao.
 *
 *   node scripts/hom-e2e01-fixture-visual.mjs
 *
 * Nao usa dado real, nao autentica e nao acessa rede: le os dois arquivos .css do disco e os embute.
 */
import { mkdirSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const saida = join(tmpdir(), "potala-fixture-visual-hom-e2e01");
const css = (p) => readFileSync(join(root, "outputs", "css", p), "utf8");

const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>HOM-E2E-01 fixture visual</title>
<style>${css("admin-painel.css")}</style>
<style>${css("catalogo-publico.css")}</style>
<style>
  body{margin:0;font-family:system-ui,sans-serif}
  .faixa{padding:24px}
  .escuro{background:#141210;color:#f2e9dc}
  .claro{background:#faf5ec;color:#2b2119}
  h2{font-size:15px;letter-spacing:.08em;text-transform:uppercase;opacity:.75;margin:0 0 14px}
  .linha{display:grid;gap:12px;max-width:520px}
  .cp-grade{display:grid;gap:12px;max-width:520px;justify-items:start}
</style></head><body>

<section class="faixa escuro admin">
  <h2>Central operacional — campos</h2>
  <div class="linha">
    <input type="text" placeholder="Titulo da turma">
    <input type="number" value="5">
    <input type="date" value="2026-12-18">
    <select><option>Selecione o professor</option></select>
    <textarea rows="3" placeholder="Descricao"></textarea>
    <label><input type="checkbox"> Abrir inscricoes</label>
  </div>
</section>

<section class="faixa claro">
  <h2>Catalogo publico — botoes</h2>
  <div class="cp-grade">
    <button class="cp-interesse" type="button">Tenho interesse</button>
    <button class="cp-interesse cp-inscrever" type="button">Inscrever-me</button>
    <button class="cp-interesse" type="button" disabled>Turma lotada</button>
  </div>
</section>

</body></html>`;

mkdirSync(saida, { recursive: true });
const pagina = join(saida, "fixture.html");
writeFileSync(pagina, html, "utf8");

const candidatos = [
  process.env.POTALA_CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);
const chrome = candidatos.find((c) => existsSync(c));
if (!chrome) { console.log("BLOCKED: nenhum navegador encontrado."); process.exit(2); }

function rodar(bin, args, ms) {
  return new Promise((resolve) => {
    const p = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    const t = setTimeout(() => p.kill("SIGKILL"), ms);
    p.stderr.on("data", (d) => { err += d; });
    p.on("close", () => { clearTimeout(t); resolve({ stderr: err }); });
    p.on("error", (e) => { clearTimeout(t); resolve({ stderr: String(e) }); });
  });
}

for (const [w, h] of [[320, 1000], [390, 1000], [768, 1000], [1366, 1000], [1920, 1000]]) {
  const arquivo = join(saida, `fixture-${w}.png`);
  const r = await rodar(chrome, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-sync", "--no-sandbox", `--user-data-dir=${join(saida, `.perfil-${w}`)}`,
    "--virtual-time-budget=3000", `--window-size=${w},${h}`, `--screenshot=${arquivo}`, `file:///${pagina.replace(/\\/g, "/")}`,
  ], 60000);
  console.log(`${existsSync(arquivo) ? "OK   " : "FALHA"} fixture @ ${w}px ${existsSync(arquivo) ? arquivo : (r.stderr || "").slice(-200)}`);
}
console.log(`\nFixture e capturas em ${saida}`);
