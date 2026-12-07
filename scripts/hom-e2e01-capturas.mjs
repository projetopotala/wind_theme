/*
 * HOM-E2E-01 §5 | Homologacao visual local: HTML e CSS REAIS servidos pelo preview do repositorio,
 * renderizados pelo Chrome instalado na maquina, nas cinco larguras pedidas. Sem Playwright, sem
 * instalar nada, sem tocar a protecao da Vercel e sem dado real.
 *
 *   node scripts/hom-e2e01-capturas.mjs
 *
 * As capturas sao SINTETICAS: paginas publicas e telas administrativas no estado nao autenticado,
 * com fixtures de demonstracao quando a rota as aceita. Nao comprovam renderizacao com dados reais
 * nem persistencia; servem para overflow, contraste de campos e aparencia de botoes.
 */
import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { createPreviewServer } from "./serve-outputs.mjs";

/* spawn assincrono, nunca spawnSync: o preview roda neste mesmo processo Node, e spawnSync bloqueia a
   thread, de modo que o servidor nao responde enquanto o Chrome espera a pagina. Com spawnSync toda
   captura esgotava o tempo limite sem gerar arquivo. */
function rodar(bin, args, ms) {
  return new Promise((resolve) => {
    const p = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    const t = setTimeout(() => { p.kill("SIGKILL"); }, ms);
    p.stderr.on("data", (d) => { err += d; });
    p.on("close", () => { clearTimeout(t); resolve({ stderr: err }); });
    p.on("error", (e) => { clearTimeout(t); resolve({ stderr: String(e) }); });
  });
}

/* Fora do repositorio de proposito: o perfil descartavel do Chrome tem arquivos travados enquanto o
   navegador vive, e dentro da worktree ele apareceria como ruido no git e resistiria a remocao. */
const saida = join(tmpdir(), "potala-capturas-hom-e2e01");
const candidatos = [
  process.env.POTALA_CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);
const chrome = candidatos.find((c) => existsSync(c));
if (!chrome) {
  console.log("BLOCKED: nenhum navegador encontrado. Procurado em:\n  " + candidatos.join("\n  "));
  process.exit(2);
}

const LARGURAS = [[320, 900], [390, 900], [768, 1024], [1366, 900], [1920, 1080]];
const PAGINAS = [
  ["cursos-publico", "/cursos.html"],
  ["atendimentos-publico", "/atendimentos.html"],
  ["central-admin", "/admin.html"],
  ["meu-potala-cursos", "/meu-potala/cursos?demo=visita"],
  ["meu-potala-atendimentos", "/meu-potala/atendimentos?demo=visita"],
];

mkdirSync(saida, { recursive: true });
const server = createPreviewServer();
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const linhas = [];
try {
  for (const [nome, rota] of PAGINAS) {
    for (const [w, h] of LARGURAS) {
      const arquivo = join(saida, `${nome}-${w}.png`);
      /* Perfil NOVO por captura. Reaproveitar um perfil ja aberto faz o Chrome entregar a alca para a
         instancia viva e sair sem capturar: era a causa das capturas vazias. E tem de ser
         --headless=new: o Chrome 132 removeu --headless=old, que abre uma janela normal, nunca
         captura e deixa o processo vivo segurando o perfil. O criterio e o arquivo existir. */
      const perfil = join(saida, `.perfil-${nome}-${w}`);
      const r = await rodar(chrome, [
        (process.env.POTALA_HEADLESS || "--headless=new"), "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
        "--disable-extensions", "--disable-sync", "--no-sandbox", `--user-data-dir=${perfil}`,
        "--virtual-time-budget=5000", `--window-size=${w},${h}`, `--screenshot=${arquivo}`, `${base}${rota}`,
      ], 60000);
      const ok = existsSync(arquivo);
      linhas.push(`${ok ? "OK   " : "FALHA"} ${nome} @ ${w}px -> ${ok ? arquivo : (r.stderr || "sem arquivo").slice(-200)}`);
      console.log(linhas.at(-1));
    }
  }
} finally {
  server.close();
  writeFileSync(join(saida, "LEIA-ME.txt"),
    `Capturas SINTETICAS da homologacao visual HOM-E2E-01.\nGeradas em ${new Date().toISOString()} com ${chrome}.\n`
    + "HTML e CSS reais do repositorio, servidos pelo preview local. Estado NAO autenticado; rotas de\n"
    + "Meu Potala usam a fixture ?demo=visita. Nao comprovam dados reais nem persistencia.\n\n"
    + linhas.join("\n") + "\n");
  console.log(`\nCapturas e LEIA-ME em ${saida}`);
}
