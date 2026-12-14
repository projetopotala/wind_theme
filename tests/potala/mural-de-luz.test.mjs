import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { validarMensagem, lerMural, enviarMensagem, iniciarMural } from "../../outputs/js/shared/mural-de-luz.js";
import { renderizarMuralPainel, separarMural, createMuralPainel } from "../../outputs/js/admin/mural-painel.js";
import { renderView } from "../../outputs/js/admin/operations/views.js";

const ler = (c) => readFile(c, "utf8");
const sql = await ler("supabase/migrations/202612140001_mural_de_luz.sql");
const rollback = await ler("supabase/rollbacks/202612140001_rollback_mural_de_luz.sql");
const publico = await ler("outputs/js/shared/mural-de-luz.js");
const css = await ler("outputs/css/mural-de-luz.css");
const html = await ler("outputs/atendimentos.html");
const entrada = await ler("outputs/js/admin/admin-entry.js");

test("valida nome e intenção antes de enviar", () => {
  assert.deepEqual(validarMensagem({ nome: "Ana", intencao: "Luz para todos" }), {});
  assert.ok(validarMensagem({ nome: "", intencao: "Luz" }).nome);
  assert.ok(validarMensagem({ nome: "A".repeat(41), intencao: "Luz" }).nome);
  assert.ok(validarMensagem({ nome: "Ana", intencao: "ab" }).intencao);
  assert.ok(validarMensagem({ nome: "Ana", intencao: "x".repeat(281) }).intencao);
  assert.deepEqual(validarMensagem({ nome: " Ana ", intencao: " Luz " }), {});
});

test("só envia nome e intenção; a situação nasce no banco, nunca no site", async () => {
  const gravados = [];
  await enviarMensagem({ nome: " Ana ", intencao: " Luz para todos " }, { rest: { inserir: async (t, l) => gravados.push([t, l]) } });
  assert.deepEqual(gravados, [["mural_messages", { author_name: "Ana", intention: "Luz para todos" }]]);
  await assert.rejects(() => enviarMensagem({ nome: "", intencao: "Luz" }, { rest: { inserir: async () => { throw new Error("não deveria"); } } }));
});

test("lê só as aprovadas, mais novas primeiro, no máximo 30", async () => {
  let pedido;
  const rest = { ler: async (t, p) => { pedido = [t, p]; return [{ id: 1, author_name: "Ana", intention: "Luz" }, { id: 2, author_name: "", intention: "sem nome" }]; } };
  const itens = await lerMural(rest);
  assert.equal(pedido[0], "mural_messages");
  assert.equal(pedido[1].status, "eq.approved");
  assert.equal(pedido[1].order, "created_at.desc");
  assert.equal(pedido[1].limit, "30");
  assert.deepEqual(itens, [{ id: "1", nome: "Ana", intencao: "Luz" }]);
});

test("se o banco falha (ou a tabela não existe), o bloco não é montado e a página fica como era", async () => {
  const inserido = [];
  const doc = { querySelector: (s) => (s === ".care-footer" ? { parentNode: { insertBefore: (n) => inserido.push(n) } } : null), createElement() { throw new Error("não deveria criar nada"); } };
  const r = await iniciarMural(doc, { antesDe: ".care-footer", rest: { ler: async () => { throw new Error("PGRST205"); } } });
  assert.equal(r, null);
  assert.equal(inserido.length, 0);
});

test("o módulo público só usa textContent e as chamadas de ler e inserir", () => {
  assert.doesNotMatch(publico, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(publico, /localStorage|sessionStorage|document\.cookie|sendBeacon/);
  assert.doesNotMatch(publico, /\.update\(|\.delete\(|status:\s*["']approved/);
});

test("CSS escopado em .mural-luz e a Atendimentos carrega o mural como acréscimo", () => {
  const seletores = css.replace(/\/\*[\s\S]*?\*\//g, "").split("{").slice(0, -1).map((b) => b.split("}").pop().trim()).filter((s) => s && !s.startsWith("@"));
  assert.ok(seletores.length > 5);
  for (const sel of seletores) for (const parte of sel.split(",")) assert.match(parte.trim(), /^\.mural-luz(?![a-z0-9])/, parte);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(html, /css\/mural-de-luz\.css/);
  assert.match(html, /js\/atendimentos\/mural-de-luz\.js/);
  assert.doesNotMatch(html, /data-mural-de-luz|mural-luz__form/);
});

test("migration: visitante só insere, só o aprovado é público, só a administração modera", () => {
  const limpo = sql.replace(/--.*$/gm, "");
  assert.match(limpo, /create table if not exists public\.mural_messages/);
  assert.match(limpo, /enable row level security/);
  assert.match(limpo, /grant insert \(author_name, intention\) on table public\.mural_messages to anon, authenticated;/);
  assert.match(limpo, /with check \(status = 'pending' and reviewed_at is null\)/);
  assert.match(limpo, /using \(status = 'approved'\)/);
  assert.match(limpo, /grant update \(status, reviewed_at\) on table public\.mural_messages to authenticated;/);
  assert.doesNotMatch(limpo, /grant [^;]*update[^;]*on table public\.mural_messages to [^;]*anon/);
  assert.doesNotMatch(limpo, /grant [^;]*(delete|update)[^;]* on table public\.mural_messages to [^;]*\banon\b/);
  assert.equal((limpo.match(/is_portal_admin\(\)/g) || []).length >= 3, true);
  assert.match(sql, /NÃO APLICADA/);
});

test("rollback desfaz só a tabela do mural", () => {
  assert.match(rollback.replace(/--.*$/gm, ""), /drop table if exists public\.mural_messages/);
  assert.doesNotMatch(rollback.replace(/--.*$/gm, ""), /blog_comments|site_interests|newsletter/);
});

test("painel: aguardando e publicadas separadas, com Aprovar, Recusar e Retirar", () => {
  const linhas = [
    { id: "a", author_name: "Ana", intention: "Luz", status: "pending", created_at: "2026-12-14T10:00:00Z" },
    { id: "b", author_name: "Bia", intention: "Paz", status: "approved", created_at: "2026-12-13T10:00:00Z" },
    { id: "c", author_name: "Cris", intention: "Recusada", status: "rejected", created_at: "2026-12-12T10:00:00Z" },
  ];
  const { aguardando, publicadas } = separarMural(linhas);
  assert.equal(aguardando.length, 1);
  assert.equal(publicadas.length, 1);
  const h = renderizarMuralPainel(linhas);
  assert.match(h, /Aguardando leitura \(1\)/);
  assert.match(h, /data-mural-acao="approved" data-id="a"/);
  assert.match(h, /data-mural-acao="rejected" data-id="a"/);
  assert.match(h, /Retirar do mural/);
  assert.doesNotMatch(h, /Recusada/);
});

test("painel: texto de visitante entra escapado e a tabela ausente não quebra", () => {
  const h = renderizarMuralPainel([{ id: "x", author_name: "<b>n</b>", intention: "<img src=x onerror=alert(1)>", status: "pending", created_at: "2026-12-14T10:00:00Z" }]);
  assert.doesNotMatch(h, /<img src=x/);
  assert.doesNotMatch(h, /<b>n<\/b>/);
  assert.match(renderizarMuralPainel([], { semTabela: true }), /ainda não foi ativado/);
});

test("painel: moderar grava só situação e data, e confirma que uma linha mudou", async () => {
  const chamadas = [];
  const q = (tabela) => ({
    select() { return this; }, order() { return this; }, limit() { return Promise.resolve({ data: [], error: null }); },
    update(v) { chamadas.push(["update", tabela, v]); return { eq(c, id) { chamadas.push(["eq", c, id]); return { select: () => Promise.resolve({ data: [{ id }], error: null }) }; } }; },
  });
  const painel = createMuralPainel({ root: { addEventListener() {}, querySelector: () => null }, client: { from: q } });
  await painel.moderar("a", "approved");
  const up = chamadas.find((c) => c[0] === "update");
  assert.deepEqual(Object.keys(up[2]).sort(), ["reviewed_at", "status"]);
  assert.equal(up[2].status, "approved");
  await assert.rejects(() => painel.moderar("a", "pending"), TypeError);
  const vazio = createMuralPainel({ root: { addEventListener() {}, querySelector: () => null }, client: { from: () => ({ select() { return this; }, order() { return this; }, limit: () => Promise.resolve({ data: [], error: null }), update: () => ({ eq: () => ({ select: () => Promise.resolve({ data: [], error: null }) }) }) }) } });
  await assert.rejects(() => vazio.moderar("zzz", "approved"), /salvar/);
});

test("o cartão do mural está nos Relatórios e o painel monta e redesenha o módulo", () => {
  const vazio = new Proxy({ rooms: [], schedule_items: [], maintenance_orders: [], inventory_items: [], inventory_balances: [], inventory_assets: [], inventory_movements: [], activity_definitions: [], activity_offerings: [], enrollments: [], profiles: [], audit_events: [] }, { get: (t, k) => (k in t ? t[k] : []) });
  assert.match(renderView("reports", vazio, { date: "2026-12-14", recebidos: { interesses: [], inscritos: 0, inscricoes: [] } }), /data-mural-painel/);
  assert.match(entrada, /createMuralPainel\(\{ root: panel, client \}\)/);
  assert.match(entrada, /muralPainel\?\.render\(\)/);
});
