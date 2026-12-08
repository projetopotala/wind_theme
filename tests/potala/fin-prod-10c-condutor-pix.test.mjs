import { resultadoDaResposta } from "../../outputs/js/conta/pagamentos/painel-pix.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { painelDoPedido, esconderPixVencido } from "../../outputs/js/conta/pagamentos/condutor-pix.js";

/* DOM falso minimo: so o que o condutor usa. */
function noPix(prazoAte) {
  const bloco = { tipo: "bloco", substituidoPor: null, replaceWith(novo) { this.substituidoPor = novo; } };
  const relogio = { atributos: { "data-prazo-ate": prazoAte }, textContent: "", getAttribute(n) { return this.atributos[n] ?? null; }, closest(sel) { return sel === "[data-pix]" ? bloco : null; } };
  return { bloco, relogio };
}
function painel(pedido) {
  return { getAttribute: (n) => (n === "data-pedido" ? pedido : null) };
}
function raizCom(itens) {
  return { querySelectorAll: (sel) => (sel === "[data-pagamento-pix]" ? itens.paineis ?? [] : sel === "[data-prazo-ate]" ? itens.relogios ?? [] : []) };
}
const documento = { createElement: () => ({ atributos: {}, setAttribute(n, v) { this.atributos[n] = v; } }) };
const textos = { textoEncerrado: "Prazo encerrado. Estamos conferindo.", textoSemReferencia: "Nao pague ainda.", textoContagem: (ms) => `restam ${ms}` };

test("painelDoPedido | devolve so o painel do pedido recem-criado, entre varios do mesmo cliente", () => {
  const a = painel("ped-antigo"), b = painel("ped-novo"), c = painel("ped-outro");
  const raiz = raizCom({ paineis: [a, b, c] });
  assert.equal(painelDoPedido(raiz, "ped-novo"), b);
  assert.equal(painelDoPedido(raiz, "ped-antigo"), a);
});

test("painelDoPedido | sem id, id desconhecido ou painel ausente: null, nunca o primeiro painel", () => {
  const raiz = raizCom({ paineis: [painel("ped-antigo")] });
  for (const id of [null, undefined, "", "   ", "ped-inexistente", 42]) assert.equal(painelDoPedido(raiz, id), null, String(id));
  assert.equal(painelDoPedido(raizCom({ paineis: [] }), "ped-antigo"), null);
  assert.equal(painelDoPedido(null, "x"), null);
});

test("esconderPixVencido | pagamento vencido sai na hora e vira aviso; o que ainda corre segue; nada e cancelado", () => {
  const vencido = noPix("agora-vencido"), vivo = noPix("ainda-vale");
  const restanteMs = (a) => (a === "agora-vencido" ? 0 : 120000);
  const r = esconderPixVencido(raizCom({ relogios: [vencido.relogio, vivo.relogio] }), { documento, restanteMs, confiavel: true, ...textos });
  assert.deepEqual(r, { escondidos: 1, ativos: 1 });
  assert.ok(vencido.bloco.substituidoPor, "bloco do QR vencido substituido");
  assert.equal(vencido.bloco.substituidoPor.textContent, textos.textoEncerrado);
  assert.ok("data-pix-prazo-encerrado" in vencido.bloco.substituidoPor.atributos);
  assert.equal(vivo.bloco.substituidoPor, null, "o outro pagamento segue intacto");
  assert.equal(vivo.relogio.textContent, "restam 120000");
});

test("esconderPixVencido | varios pagamentos vencendo juntos: todos saem", () => {
  const itens = [noPix("a"), noPix("b"), noPix("c")];
  const r = esconderPixVencido(raizCom({ relogios: itens.map((i) => i.relogio) }), { documento, restanteMs: () => -5, confiavel: true, ...textos });
  assert.deepEqual(r, { escondidos: 3, ativos: 0 });
  assert.ok(itens.every((i) => i.bloco.substituidoPor));
});

test("esconderPixVencido | sem referencia confiavel do servidor o QR some mesmo com prazo aparente e o aviso e 'nao pague ainda'", () => {
  const p = noPix("x");
  const r = esconderPixVencido(raizCom({ relogios: [p.relogio] }), { documento, restanteMs: () => 600000, confiavel: false, ...textos });
  assert.deepEqual(r, { escondidos: 1, ativos: 0 });
  assert.equal(p.bloco.substituidoPor.textContent, textos.textoSemReferencia);
  assert.ok("data-pix-prazo-indisponivel" in p.bloco.substituidoPor.atributos);
});

test("esconderPixVencido | so mexe no bloco do Pix (nao toca em formularios nem chama o servidor)", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../../outputs/js/conta/pagamentos/condutor-pix.js", import.meta.url), "utf8");
  assert.equal(/fetch\(|functions\.invoke|cancel|libera|innerHTML|form/i.test(src.replace(/\/\*[\s\S]*?\*\//g, "")), false);
});

test("resultadoDaResposta | 409 de prazo curto orienta a escolher outro horario; 409 comum continua 'em conferencia'", () => {
  const curto = resultadoDaResposta(409, { reason: "prazo_curto", message: "x" });
  assert.equal(curto.prazoCurto, true);
  assert.match(curto.mensagem, /escolha outro hor/i);
  assert.match(curto.mensagem, /Nenhum Pix foi gerado/);
  assert.equal(/conferid/i.test(curto.mensagem), false);
  const comum = resultadoDaResposta(409, { message: "x" });
  assert.equal(comum.prazoCurto, undefined);
  assert.match(comum.mensagem, /conferido/);
});