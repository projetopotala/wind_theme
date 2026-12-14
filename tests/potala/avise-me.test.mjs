import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { emailValido, origemValida, enviarAviseMe, ORIGEM_PADRAO } from "../../outputs/js/shared/avise-me.js";

const fonte = await readFile("outputs/js/shared/avise-me.js", "utf8");
const css = await readFile("outputs/css/avise-me.css", "utf8");
const html = await readFile("outputs/programacao.html", "utf8");
const pagina = await readFile("outputs/js/programacao/avise-me-programacao.js", "utf8");

test("valida o e-mail antes de enviar", () => {
  assert.equal(emailValido("pessoa@exemplo.com"), true);
  assert.equal(emailValido("  pessoa@exemplo.com "), true);
  for (const ruim of ["", "   ", "sem-arroba", "a@b", "a b@c.com", null, undefined, `${"a".repeat(250)}@x.com`]) assert.equal(emailValido(ruim), false, String(ruim));
});

test("a origem do aviso é um nome curto e simples", () => {
  assert.equal(origemValida(ORIGEM_PADRAO), true);
  assert.equal(origemValida("avise-cursos"), true);
  for (const ruim of ["", "Avise", "avise_x", "-x", "a".repeat(41), "x y"]) assert.equal(origemValida(ruim), false, ruim);
});

test("envia pela função subscribe_newsletter, sem tabela nova, com e-mail aparado", async () => {
  const chamadas = [];
  const rest = { rpc: async (nome, args) => { chamadas.push([nome, args]); } };
  await enviarAviseMe("  pessoa@exemplo.com ", "avise-programacao", { rest });
  assert.deepEqual(chamadas, [["subscribe_newsletter", { p_email: "pessoa@exemplo.com", p_source: "avise-programacao" }]]);
});

test("e-mail inválido ou origem inválida não chega ao banco", async () => {
  let chamou = false;
  const rest = { rpc: async () => { chamou = true; } };
  await assert.rejects(() => enviarAviseMe("ruim", "avise-programacao", { rest }), /e-mail válido/);
  await assert.rejects(() => enviarAviseMe("a@b.com", "Origem Ruim", { rest }), TypeError);
  assert.equal(chamou, false);
});

test("a falha do banco chega a quem chamou, para a tela não confirmar sem o banco aceitar", async () => {
  const rest = { rpc: async () => { throw new Error("falhou"); } };
  await assert.rejects(() => enviarAviseMe("a@b.com", "avise-programacao", { rest }), /falhou/);
});

test("o módulo só usa textContent e a função pública do banco; nada de HTML injetado nem armazenamento", () => {
  assert.doesNotMatch(fonte, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(fonte, /localStorage|sessionStorage|document\.cookie|sendBeacon/);
  assert.match(fonte, /subscribe_newsletter/);
  const codigo = fonte.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(codigo, /newsletter_subscriptions|site_interests|\.insert\(|\.from\(/);
});

test("CSS escopado em .avise-me", () => {
  const seletores = css.replace(/\/\*[\s\S]*?\*\//g, "").split("{").slice(0, -1).map((b) => b.split("}").pop().trim()).filter((s) => s && !s.startsWith("@"));
  assert.ok(seletores.length > 5);
  for (const sel of seletores) for (const parte of sel.split(",")) assert.match(parte.trim(), /^\.avise-me(?![a-z0-9])/, parte);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

test("a Programação carrega o Avise-me como acréscimo; o HTML não ganha formulário fixo", () => {
  assert.match(html, /css\/avise-me\.css/);
  assert.match(html, /js\/programacao\/avise-me-programacao\.js/);
  assert.doesNotMatch(html, /data-avise-me|avise-me__form/);
  assert.match(pagina, /inserirAviseMe/);
  assert.match(pagina, /\.guided-closing/);
});

test("o bloco entra antes do fecho, com rótulo no campo e aviso de resultado", async () => {
  const filhos = [];
  const criar = (tag) => {
    const n = { tag, children: [], attrs: {}, listeners: {}, className: "", textContent: "", setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; }, appendChild(c) { this.children.push(c); return c; }, append(...cs) { this.children.push(...cs); }, addEventListener(t, f) { this.listeners[t] = f; }, reset() {}, focus() {} };
    return n;
  };
  const alvo = { parentNode: { insertBefore(novo, ref) { filhos.push([novo, ref]); } } };
  const doc = { createElement: criar, querySelector: (s) => (s === ".guided-closing" ? alvo : null) };
  const { inserirAviseMe } = await import("../../outputs/js/shared/avise-me.js");
  const secao = inserirAviseMe(doc, { antesDe: ".guided-closing", origem: "avise-programacao", kicker: "k", titulo: "t", texto: "x" });
  assert.ok(secao);
  assert.equal(filhos.length, 1);
  assert.equal(filhos[0][1], alvo);
  const form = secao.children.find((c) => c.tag === "form");
  const rotulo = form.children.find((c) => c.tag === "label");
  assert.equal(rotulo.attrs.for, "avise-me-email");
  const status = form.children.find((c) => c.attrs.role === "status");
  assert.equal(status.attrs["aria-live"], "polite");
});

test("sem o ponto de encaixe, a página fica como era", async () => {
  const { inserirAviseMe } = await import("../../outputs/js/shared/avise-me.js");
  const doc = { createElement() { throw new Error("não deveria criar nada"); }, querySelector: () => null };
  assert.equal(inserirAviseMe(doc, { antesDe: ".nao-existe" }), null);
});
