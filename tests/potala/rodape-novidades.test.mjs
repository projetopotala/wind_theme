import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ORIGEM_NOVIDADES, montarNovidades } from "../../outputs/js/shared/rodape-vivo.js";
import { origemValida } from "../../outputs/js/shared/avise-me.js";

const fonte = await readFile("outputs/js/shared/rodape-vivo.js", "utf8");

function criarDoc() {
  const criar = (tag) => ({
    tag, children: [], attrs: {}, listeners: {}, className: "", textContent: "", value: "", disabled: false,
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
    appendChild(c) { this.children.push(c); return c; },
    append(...cs) { this.children.push(...cs); },
    addEventListener(t, f) { this.listeners[t] = f; },
    reset() { this.resetou = true; },
    focus() { this.focado = true; },
  });
  return { createElement: criar };
}

const achar = (no, tag) => no.children.find((c) => c.tag === tag);

function montar(rest) {
  const secao = montarNovidades(criarDoc(), { rest });
  const form = achar(secao, "form");
  return {
    secao, form,
    campo: achar(form, "input"),
    botao: achar(form, "button"),
    status: form.children.find((c) => c.tag === "p"),
    enviar: () => form.listeners.submit({ preventDefault() {} }),
  };
}

test("a origem do rodapé é um nome curto válido, diferente da Programação", () => {
  assert.equal(ORIGEM_NOVIDADES, "avise-rodape");
  assert.equal(origemValida(ORIGEM_NOVIDADES), true);
});

test("o bloco tem título, campo com rótulo ligado, botão e aviso de privacidade", () => {
  const { secao, form, campo, botao, status } = montar({ rpc: async () => {} });
  assert.equal(secao.className, "rodape-vivo__novidades");
  assert.equal(achar(secao, "h2").textContent, "Quero receber novidades");
  assert.equal(secao.attrs["aria-labelledby"], achar(secao, "h2").attrs.id);
  const rotulo = achar(form, "label");
  assert.equal(rotulo.attrs.for, campo.attrs.id);
  assert.equal(campo.attrs.type, "email");
  assert.equal(campo.attrs.autocomplete, "email");
  assert.equal(botao.attrs.type, "submit");
  assert.equal(status.attrs.role, "status");
  assert.match(secao.children.at(-1).textContent, /só com a equipe do Instituto/);
});

test("o campo tem identificador próprio, para não repetir o do Avise-me da Programação", () => {
  const { campo } = montar({ rpc: async () => {} });
  assert.equal(campo.attrs.id, "rv-novidades-email");
  assert.notEqual(campo.attrs.id, "avise-me-email");
});

test("e-mail inválido não chega ao banco e devolve o foco ao campo", async () => {
  let chamou = false;
  const { campo, status, enviar } = montar({ rpc: async () => { chamou = true; } });
  campo.value = "sem-arroba";
  await enviar();
  assert.equal(chamou, false);
  assert.equal(status.textContent, "Informe um e-mail válido.");
  assert.equal(campo.attrs["aria-invalid"], "true");
  assert.equal(campo.focado, true);
});

test("e-mail válido vai para subscribe_newsletter com a origem do rodapé e só então confirma", async () => {
  const chamadas = [];
  const { campo, form, botao, status, enviar } = montar({ rpc: async (nome, args) => { chamadas.push([nome, args]); } });
  campo.value = "  pessoa@exemplo.com ";
  await enviar();
  assert.deepEqual(chamadas, [["subscribe_newsletter", { p_email: "pessoa@exemplo.com", p_source: "avise-rodape" }]]);
  assert.equal(form.resetou, true);
  assert.equal(botao.disabled, false);
  assert.equal(status.textContent, "Pronto. Vamos avisar você quando houver novidade.");
});

test("se o banco recusar, a tela não confirma e mostra aviso simples", async () => {
  const { campo, form, status, enviar } = montar({ rpc: async () => { throw new Error("falhou"); } });
  campo.value = "pessoa@exemplo.com";
  await enviar();
  assert.equal(form.resetou, undefined);
  assert.equal(status.textContent, "Não foi possível registrar agora. Tente de novo em instantes.");
});

test("o rodapé não fala com o banco por conta própria: só usa a função do Avise-me", () => {
  assert.match(fonte, /from "\.\/avise-me\.js"/);
  assert.doesNotMatch(fonte, /fetch\(|supabase|XMLHttpRequest|sendBeacon|\.rpc\(/i);
  assert.doesNotMatch(fonte, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
});
