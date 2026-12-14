import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { AFIRMACOES, FRASES, GRATIDOES, REFLEXOES } from "../../outputs/js/inspiration/reflexoes-do-dia.js";
import { CATEGORIAS, indiceDoDia, montarInspiracaoDoDia, numeroDoDia, textoDoDia } from "../../outputs/js/inspiration/inspiracao-do-dia.js";

const listas = { FRASES, REFLEXOES, AFIRMACOES, GRATIDOES };

test("cada lista tem 30 textos curtos, sem repetição", () => {
  for (const [nome, lista] of Object.entries(listas)) {
    assert.equal(lista.length, 30, nome);
    assert.equal(new Set(lista).size, lista.length, `${nome} tem repetição`);
    for (const t of lista) {
      assert.ok(t.length >= 12 && t.length <= 140, `${nome}: tamanho fora do esperado: ${t}`);
      assert.match(t, /[.?]$/, `${nome}: termina sem pontuação: ${t}`);
    }
  }
});

test("nenhuma promessa de resultado, nome de doença ou autoria", () => {
  const tudo = Object.values(listas).flat().join(" | ");
  assert.doesNotMatch(tudo, /\b(cura|curar|curamos|tratamento|garantid[oa]|garantimos|diagn[óo]stic)/i);
  assert.doesNotMatch(tudo, /ansiedade|depress|p[âa]nico|transtorno|ins[ôo]nia/i);
  assert.doesNotMatch(tudo, /—|–|\(\s*[A-ZÁÉÍÓÚ][a-zà-ú]+\s*\)/, "não deve parecer citação com autor");
});

test("o texto do dia é o mesmo durante o dia todo e muda de um dia para o outro", () => {
  const manha = new Date(2026, 11, 11, 6, 0);
  const noite = new Date(2026, 11, 11, 23, 59);
  const amanha = new Date(2026, 11, 12, 0, 1);
  for (const c of CATEGORIAS) {
    assert.equal(textoDoDia(c, manha), textoDoDia(c, noite));
    assert.notEqual(textoDoDia(c, manha), textoDoDia(c, amanha));
  }
  assert.equal(numeroDoDia(amanha) - numeroDoDia(manha), 1);
});

test("o ciclo completa em 30 dias e o índice nunca sai da lista", () => {
  const inicio = new Date(2026, 0, 1);
  for (const c of CATEGORIAS) {
    const vistos = new Set();
    for (let i = 0; i < 30; i += 1) {
      const d = new Date(2026, 0, 1 + i);
      const ix = indiceDoDia(d, c.lista.length, c.deslocamento);
      assert.ok(ix >= 0 && ix < c.lista.length);
      vistos.add(ix);
    }
    assert.equal(vistos.size, 30, `${c.rotulo}: devia passar por todos os textos em 30 dias`);
    assert.equal(indiceDoDia(new Date(2026, 0, 31), 30, c.deslocamento), indiceDoDia(inicio, 30, c.deslocamento));
  }
  assert.equal(indiceDoDia(new Date(), 0), 0);
});

test("atualiza só os quatro botões certos e o texto exibido do selecionado", () => {
  const botao = (rotulo, selecionado = false) => ({
    textContent: ` ${rotulo} `,
    dataset: { response: "texto antigo" },
    classList: { contains: (c) => c === "is-selected" && selecionado },
  });
  const botoes = [botao("Frase do dia", true), botao("Reflexão"), botao("Afirmação"), botao("Gratidão"), botao("Respiração"), botao("Música")];
  const resposta = { textContent: "texto antigo" };
  const grupo = {
    querySelector: (s) => (s === "[data-guided-response]" ? resposta : null),
    querySelectorAll: () => botoes,
  };
  const doc = { querySelector: () => ({ closest: () => grupo }) };
  const data = new Date(2026, 11, 11, 12, 0);
  assert.equal(montarInspiracaoDoDia({ doc, data }), 4);
  assert.equal(botoes[0].dataset.response, textoDoDia(CATEGORIAS[0], data));
  assert.equal(resposta.textContent, botoes[0].dataset.response);
  assert.match(botoes[1].dataset.response, /^Reflexão do dia: /);
  assert.match(botoes[2].dataset.response, /^Afirmação positiva: /);
  assert.match(botoes[3].dataset.response, /^Prática de gratidão: /);
  assert.equal(botoes[4].dataset.response, "texto antigo");
  assert.equal(botoes[5].dataset.response, "texto antigo");
});

test("sem a estrutura esperada, não faz nada", () => {
  assert.equal(montarInspiracaoDoDia({ doc: { querySelector: () => null } }), 0);
  assert.equal(montarInspiracaoDoDia({ doc: null }), 0);
});

test("a página carrega o módulo uma vez, o módulo não usa rede, banco nem armazenamento", async () => {
  const html = await readFile("outputs/inspiracao.html", "utf8");
  assert.equal((html.match(/js\/inspiration\/inspiracao-do-dia\.js/g) || []).length, 1);
  // os textos de antes seguem no HTML, como plano B se o módulo falhar
  assert.match(html, /data-response="Frase do dia: entre uma resposta/);
  const js = await readFile("outputs/js/inspiration/inspiracao-do-dia.js", "utf8");
  assert.doesNotMatch(js, /innerHTML|fetch\(|supabase|localStorage|sessionStorage|document\.cookie/i);
  assert.match(js, /catch \(erro\)/);
});
