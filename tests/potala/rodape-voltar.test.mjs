import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import test from "node:test";
import { DESTINOS_VOLTAR, destinosVoltar, montarVoltar } from "../../outputs/js/shared/rodape-vivo.js";

function criarDoc() {
  const criar = (tag) => ({
    tag, children: [], attrs: {}, className: "", textContent: "",
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { this.children.push(c); return c; },
    append(...cs) { this.children.push(...cs); },
  });
  return { createElement: criar };
}

test("todo atalho aponta para uma página que existe", async () => {
  for (const d of DESTINOS_VOLTAR) await access(`outputs/${d.href}`);
});

test("ficam de fora o cadastro profissional (oculto) e o Marketplace (outro site)", () => {
  const todos = JSON.stringify(DESTINOS_VOLTAR);
  assert.doesNotMatch(todos, /cadastro-profissional|marketplace|admin|pix|meu-potala/i);
});

test("a página em que a pessoa está não aparece como atalho", () => {
  assert.ok(destinosVoltar("/cursos.html").every((d) => d.href !== "cursos.html"));
  assert.equal(destinosVoltar("/cursos.html").length, DESTINOS_VOLTAR.length - 1);
  assert.equal(destinosVoltar("/blog.html?x=1#topo").some((d) => d.href === "blog.html"), false);
  assert.equal(destinosVoltar("").length, DESTINOS_VOLTAR.length);
  assert.equal(destinosVoltar("/").length, DESTINOS_VOLTAR.length);
});

test("o bloco é uma navegação com título ligado e links comuns, sem nada abrindo em outra aba", () => {
  const nav = montarVoltar(criarDoc(), { pagina: "/programacao.html" });
  assert.equal(nav.tag, "nav");
  const h2 = nav.children.find((c) => c.tag === "h2");
  assert.equal(h2.textContent, "Quero voltar para…");
  assert.equal(nav.attrs["aria-labelledby"], h2.attrs.id);
  const links = nav.children.find((c) => c.tag === "ul").children.map((li) => li.children[0]);
  assert.equal(links.length, DESTINOS_VOLTAR.length - 1);
  for (const a of links) {
    assert.match(a.attrs.href, /^[a-z-]+\.html$/);
    assert.equal(a.target, undefined);
  }
});
