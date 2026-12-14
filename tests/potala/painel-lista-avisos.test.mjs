import test from "node:test";
import assert from "node:assert/strict";
import { renderView } from "../../outputs/js/admin/operations/views.js";
import { carregarRecebidos } from "../../outputs/js/admin/recebidos.js";

const vazio = () => ({ rooms: [], schedule_items: [], maintenance_orders: [], inventory_items: [], inventory_balances: [], inventory_assets: [], inventory_movements: [], activity_definitions: [], activity_offerings: [], enrollments: [], profiles: [], audit_events: [], recurring_schedules: [], resource_needs: [], financial_entries: [] });
const painel = (recebidos) => renderView("reports", new Proxy(vazio(), { get: (t, k) => (k in t ? t[k] : []) }), { date: "2026-12-14", recebidos });

test("a lista de avisos mostra e-mail, data e origem legível", () => {
  const html = painel({
    interesses: [], inscritos: 2,
    inscricoes: [
      { id: "1", email: "ana@exemplo.com", source: "avise-programacao", created_at: "2026-12-14T14:00:00Z" },
      { id: "2", email: "bia@exemplo.com", source: "blog", created_at: "2026-12-10T12:00:00Z" },
    ],
  });
  assert.match(html, /Lista de avisos/);
  assert.match(html, /ana@exemplo\.com/);
  assert.match(html, /Avise-me · Programação/);
  assert.match(html, /Inspirações do Blog/);
  assert.match(html, /envio é manual/i);
});

test("origem desconhecida aparece como veio; lista vazia diz que ninguém pediu ainda", () => {
  assert.match(painel({ interesses: [], inscritos: 1, inscricoes: [{ id: "1", email: "c@x.com", source: "outra", created_at: "2026-12-14T14:00:00Z" }] }), /outra/);
  assert.match(painel({ interesses: [], inscritos: 0, inscricoes: [] }), /Ninguém pediu aviso ainda/);
});

test("e-mail e origem entram escapados, sem virar HTML", () => {
  const html = painel({ interesses: [], inscritos: 1, inscricoes: [{ id: "1", email: "<img src=x onerror=alert(1)>@x.com", source: "<b>x</b>", created_at: "2026-12-14T14:00:00Z" }] });
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<b>x<\/b>/);
});

test("sem a lista (dados antigos ou falha), o painel não quebra", () => {
  assert.match(painel({ interesses: [], inscritos: 0 }), /Ninguém pediu aviso ainda/);
  assert.doesNotMatch(painel({ erro: "falhou" }), /Lista de avisos/);
});

test("carregarRecebidos lê e-mail, origem e data da lista, mais novos primeiro, e devolve o total", async () => {
  const pedidos = [];
  const consulta = (tabela, dados, count) => {
    const q = { select(colunas, opc) { pedidos.push({ tabela, colunas, opc }); return q; }, order(c, o) { pedidos.push({ tabela, ordem: [c, o] }); return q; }, limit(n) { pedidos.push({ tabela, limite: n }); return q; }, then(res) { res({ data: dados, count, error: null }); } };
    return q;
  };
  const client = { from: (t) => (t === "site_interests" ? consulta(t, [], 0) : consulta(t, [{ id: "1", email: "a@b.com", source: "blog", created_at: "2026-12-14T00:00:00Z" }], 7)) };
  const r = await carregarRecebidos(client);
  assert.equal(r.inscritos, 7);
  assert.equal(r.inscricoes.length, 1);
  const n = pedidos.filter((p) => p.tabela === "newsletter_subscriptions");
  assert.match(n.find((p) => p.colunas).colunas, /email,source,created_at/);
  assert.deepEqual(n.find((p) => p.ordem).ordem, ["created_at", { ascending: false }]);
});
