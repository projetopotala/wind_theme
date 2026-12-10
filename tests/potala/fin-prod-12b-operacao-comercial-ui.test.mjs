import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPagamentosPixAdmin, renderizarPainel, renderizarQuarentenas } from "../../outputs/js/admin/pagamentos-pix-admin.js";
import { renderizarOperacaoComercial, mensagemComercial, ESTADOS_COMERCIAIS, ROTULOS_DE_REQUISITO } from "../../outputs/js/admin/operacao-comercial-admin.js";

/* FIN-PROD-12B | Secao "Operacao comercial" da Central Financeira: estados, requisitos, acoes e erros. Sem rede, sem banco. */
const item = (chave, ok, bloqueante = true, detalhe = "detalhe") => ({ chave, ok, bloqueante, detalhe });
const PRONTO = [item("ofertas_com_pix", true), item("politicas_coerentes", true), item("reconciliador_agendado", true), item("reconciliador_ativo", true),
  item("segredo_reconciliador", true), item("sem_revisao_critica_aberta", true), item("reconciliacao_sem_desistencia", true, false), item("sem_piloto_vigente", true, false), item("quarentenas_ativas", true, false)];
const base = (extra = {}) => ({
  estado: "fechado",
  chaves: { cobrancas_ligadas: false, modo_piloto: false, confirmacao_automatica: false, reconciliador: { disponivel: true, existe: true, ativo: true } },
  ofertas_com_pix: [{ offering_id: "off-1", title: "Meditação", amount_cents: 15000 }],
  preflight: { ready: true, bloqueios: [], itens: PRONTO },
  saude_reconciliacao: { revisoes_abertas: 0 }, candidatos_reconciliador: 3,
  revisao_reconciliador: { total: 3, revisao: "abc123", itens: [] },
  quarentenas_ativas: 1, cobrancas_abertas: 2, ultimo_evento_em: null,
  dependencias_externas: { verificadas_no_banco: false, itens: ["Funcao do webhook publicada e com segredo do Asaas"] },
  historico: [], ...extra });

test("estado fechado e pronto: um botao de ativar habilitado, motivo padrao, requisitos e servicos visiveis", () => {
  const h = renderizarOperacaoComercial(base());
  assert.match(h, /data-oc-badge="fechado"/); assert.match(h, /Fechado/);
  assert.match(h, /data-oc-ativar(?![^>]*disabled)[^>]*>Ativar operação comercial/);
  assert.match(h, /data-oc-motivo[^>]*value="Abertura comercial do Instituto"/);
  assert.match(h, /Meditação/); assert.doesNotMatch(h, /<span>off-1<\/span>/); assert.match(h, /R\$\s?150,00/);
  assert.equal((h.match(/data-oc-req="/g) || []).length, PRONTO.length);
  assert.match(h, /Requisitos operacionais atendidos/);
  assert.match(h, /<details class="oc-detalhes"><summary>Diagnóstico e segurança<\/summary>/);
  assert.match(h, /<details class="oc-detalhes"><summary>Histórico de mudanças<\/summary>/);
  assert.doesNotMatch(h, /<details class="oc-detalhes" open/);
  assert.equal(h.includes("data-oc-pausar"), false, "fechado: nao ha botao de bloqueio");
  assert.match(h, /Fora do banco/);
});

test("quarentenas ficam visiveis e a Central oferece revisao sem liberar cancelamento automatico", () => {
  const h = renderizarQuarentenas([{ quarantine_id: "q-1", request_id: "r-1", amount_cents: 500,
    status: "ativa", payment_status: "aguardando_pagamento", reason: "Revisao financeira", opened_at: "2026-12-09T10:00:00Z" }]);
  assert.match(h, /Proteção ativa/);
  assert.match(h, /Registrar revisão/);
  assert.match(h, /Encerrar mantendo a proteção/);
  assert.doesNotMatch(h, /retomar_conciliacao_normal/);
});

test("requisito pendente: botao desabilitado e a lista mostra qual item falta", () => {
  const itens = PRONTO.map((i) => (i.chave === "reconciliador_ativo" ? { ...i, ok: false, detalhe: "Reconciliador pausado" } : i));
  const h = renderizarOperacaoComercial(base({ preflight: { ready: false, bloqueios: ["reconciliador_ativo"], itens } }));
  assert.match(h, /data-oc-ativar[^>]*disabled/);
  assert.match(h, /data-oc-req="reconciliador_ativo" data-oc-req-estado="pendente"/);
  assert.match(h, /role="alert"><strong>Pendências críticas:<\/strong>/);
  assert.match(h, /Reconciliador pausado/);
  assert.match(h, /data-oc-bloqueado/);
  assert.match(h, /data-oc-req="quarentenas_ativas" data-oc-req-estado="ok"/);
});

test("aviso nao bloqueia; comercial mostra o bloqueio de emergencia e esconde o botao de ativar", () => {
  const itens = PRONTO.map((i) => (i.chave === "sem_piloto_vigente" ? { ...i, ok: false } : i));
  const h = renderizarOperacaoComercial(base({ estado: "comercial", chaves: { cobrancas_ligadas: true, modo_piloto: false, confirmacao_automatica: true, reconciliador: { existe: true, ativo: true } }, preflight: { ready: true, bloqueios: [], itens } }));
  assert.match(h, /data-oc-badge="comercial"/); assert.match(h, /data-oc-req="sem_piloto_vigente" data-oc-req-estado="aviso"/);
  assert.match(h, /data-oc-pausar/); assert.equal(h.includes("data-oc-ativar"), false);
  assert.match(h, /Nada é cancelado ou liberado/);
});

test("parcial e piloto tem texto proprio; avancados mostram candidatos e o alvo de cada chave", () => {
  assert.match(ESTADOS_COMERCIAIS.parcial.texto, /falta confirmação automática ou reconciliador/);
  const h = renderizarOperacaoComercial(base({ estado: "parcial", chaves: { cobrancas_ligadas: true, modo_piloto: false, confirmacao_automatica: false, reconciliador: { existe: true, ativo: false } } }));
  assert.match(h, /Configuração parcial/);
  assert.match(h, /role="alert"><strong>Pendências críticas:<\/strong>/);
  assert.match(h, /data-oc-auto="true"[^>]*>Ligar/); assert.match(h, /data-oc-cron="true" data-oc-candidatos="3"/);
  assert.match(h, /3 cobrança\(s\) vencida\(s\) a conferir no Asaas/);
});

test("historico, nao instalado, erro e carregando", () => {
  const h = renderizarOperacaoComercial(base({ historico: [{ quando: "2026-12-09T13:00:00Z", chave: "charges_enabled", de: false, para: true, motivo: "Abertura <b>comercial</b>", origem: "owner_rpc" }] }));
  assert.match(h, /Cobranças<\/strong>: desligado → <strong>ligado/); assert.match(h, /Central/); assert.equal(h.includes("<b>"), false, "motivo escapado");
  assert.match(renderizarOperacaoComercial(null, { instalado: false }), /ainda não foi instalada/);
  assert.match(renderizarOperacaoComercial(null, { erro: "Falhou" }), /role="alert"/);
  assert.match(renderizarOperacaoComercial(null), /Carregando/);
  assert.match(renderizarOperacaoComercial(base()), /Nenhuma mudança registrada/);
});

test("mensagens de erro do servidor viram texto claro, sem detalhe interno", () => {
  assert.match(mensagemComercial({ code: "42501" }), /Somente o Owner/);
  assert.match(mensagemComercial({ code: "22023" }), /motivo/);
  assert.match(mensagemComercial({ code: "P0002" }), /não está agendado/);
  const pf = mensagemComercial({ code: "PT409", message: 'Preflight comercial reprovado: ["ofertas_com_pix","reconciliador_ativo"]' });
  assert.match(pf, new RegExp(ROTULOS_DE_REQUISITO.ofertas_com_pix.slice(0, 20))); assert.match(pf, /Reconciliador financeiro ativo/);
  assert.match(mensagemComercial({ code: "PT409", message: "O cenario mudou: 4 candidato(s) agora." }), /cenário mudou/);
  assert.match(mensagemComercial(new Error("boom: select * from")), /Nada foi alterado/);
  assert.equal(/select|boom|stack/i.test(mensagemComercial(new Error("boom: select * from"))), false);
});

/* -------- comportamento com cliente falso -------- */
function raizFalsa(campos = {}) {
  const ouvintes = {};
  return { hidden: false, innerHTML: "", addEventListener(t, f) { ouvintes[t] = f; }, querySelector: (s) => campos[s] ?? null, disparar(t, alvo) { return ouvintes[t]({ target: alvo }); } };
}
const botao = (attr, valor = "", extras = {}) => ({ closest: (s) => (s === `[${attr}]` ? { getAttribute: (n) => (n === attr ? valor : extras[n] ?? null) } : null) });
function clienteFalso(respostas = {}) {
  const chamadas = [];
  return { chamadas, rpc: async (nome, args) => { chamadas.push([nome, args]); const r = respostas[nome]; return typeof r === "function" ? r(args) : (r ?? { data: null, error: null }); } };
}
const VISAO = { charges_enabled: false, total: 0, por_situacao: {}, revisoes_abertas: 0, ultimo_evento_em: null };
const LEITURAS = { admin_pay_overview: { data: VISAO, error: null }, admin_list_appointment_payments: { data: [], error: null }, admin_list_appointment_service_prices: { data: [], error: null },
  admin_list_pay_pilot_candidates: { data: [], error: null }, admin_pay_commercial_status: { data: base(), error: null } };
const gravacoes = (c) => c.chamadas.filter(([n]) => /^admin_pay_(commercial_(enable|pause)|set_)/.test(n));
async function montar(resp = {}, confirmar = () => true, campos = {}) {
  const cliente = clienteFalso({ ...LEITURAS, ...resp }); const raiz = raizFalsa(campos);
  const p = createPagamentosPixAdmin({ root: raiz, client: cliente, confirmar }); await p.iniciar();
  return { cliente, raiz };
}
const tick = () => new Promise((r) => setImmediate(r));

test("carrega o estado comercial junto com o painel e desenha a secao", async () => {
  const { cliente, raiz } = await montar();
  assert.ok(cliente.chamadas.some(([n]) => n === "admin_pay_commercial_status"));
  assert.match(raiz.innerHTML, /id="oc-titulo"/); assert.match(raiz.innerHTML, /Operação comercial/);
});

test("migration ainda nao instalada (PGRST202): secao avisa e o resto do painel segue", async () => {
  const { raiz } = await montar({ admin_pay_commercial_status: { data: null, error: { code: "PGRST202" } } });
  assert.match(raiz.innerHTML, /data-oc-instalado="false"/); assert.match(raiz.innerHTML, /Pagamentos por Pix/);
});

test("falha ao ler o estado comercial nao derruba o painel e mostra aviso", async () => {
  const { raiz } = await montar({ admin_pay_commercial_status: { data: null, error: { code: "42501" } } });
  assert.match(raiz.innerHTML, /Somente o Owner ativo altera a operação comercial/); assert.match(raiz.innerHTML, /Pagamentos por Pix/);
  assert.match(raiz.innerHTML, /data-oc-pausar/, "bloqueio emergencial continua acessivel apesar da falha de leitura");
});

test("falha de leitura do status nao impede o Owner de chamar o bloqueio emergencial", async () => {
  const { cliente, raiz } = await montar({
    admin_pay_commercial_status: { data: null, error: { code: "XX" } },
    admin_pay_commercial_pause: { data: { estado: "fechado" }, error: null },
  });
  await raiz.disparar("click", botao("data-oc-pausar")); await tick(); await tick();
  assert.deepEqual(gravacoes(cliente).map(([n]) => n), ["admin_pay_commercial_pause"]);
  assert.match(raiz.innerHTML, /data-oc-pausar/);
});

test("ativar: pede confirmacao, envia o motivo e relê o estado; recusa do usuario nao chama o banco", async () => {
  const campo = { "[data-oc-motivo]": { value: "  Abertura para o primeiro ciclo  " } };
  let perguntas = [];
  const { cliente, raiz } = await montar({ admin_pay_commercial_enable: { data: base({ estado: "comercial" }), error: null } }, (t) => { perguntas.push(t); return true; }, campo);
  await raiz.disparar("click", botao("data-oc-ativar")); await tick(); await tick();
  assert.match(perguntas[0], /sem a sua autorização individual/);
  assert.deepEqual(gravacoes(cliente), [["admin_pay_commercial_enable", { p_reason: "Abertura para o primeiro ciclo" }]]);
  assert.ok(cliente.chamadas.filter(([n]) => n === "admin_pay_commercial_status").length >= 2, "relê o estado depois da mudanca");
  assert.match(raiz.innerHTML, /Operação comercial ativada/);
  const recusado = await montar({}, () => false);
  await recusado.raiz.disparar("click", botao("data-oc-ativar")); await tick();
  assert.deepEqual(gravacoes(recusado.cliente), []);
});

test("preflight reprovado no servidor: mensagem com o requisito pendente e estado relido", async () => {
  const erro = { code: "PT409", message: 'Preflight comercial reprovado: ["reconciliador_ativo"]' };
  const { cliente, raiz } = await montar({ admin_pay_commercial_enable: { data: null, error: erro } });
  await raiz.disparar("click", botao("data-oc-ativar")); await tick(); await tick();
  assert.match(raiz.innerHTML, /Ainda há requisitos pendentes: Reconciliador financeiro ativo/);
  assert.ok(cliente.chamadas.filter(([n]) => n === "admin_pay_commercial_status").length >= 2);
});

test("bloqueio de emergencia: uma confirmacao e uma chamada, sem motivo obrigatorio", async () => {
  const { cliente, raiz } = await montar({ admin_pay_commercial_pause: { data: base(), error: null } });
  await raiz.disparar("click", botao("data-oc-pausar")); await tick(); await tick();
  assert.deepEqual(gravacoes(cliente).map(([n]) => n), ["admin_pay_commercial_pause"]);
  assert.match(raiz.innerHTML, /Novas cobranças bloqueadas/);
});

test("avancados: motivo obrigatorio; reconciliador envia o numero de candidatos visto; desligar nao envia", async () => {
  const curto = await montar({}, () => true, { "[data-oc-motivo-avancado]": { value: "curto" } });
  await curto.raiz.disparar("click", botao("data-oc-auto", "true")); await tick();
  assert.deepEqual(gravacoes(curto.cliente), []); assert.match(curto.raiz.innerHTML, /Informe o motivo/);
  const campos = { "[data-oc-motivo-avancado]": { value: "Reconciliador depois da chamada manual" } };
  const ligar = await montar({ admin_pay_set_reconcile_cron: { data: base(), error: null } }, () => true, campos);
  await ligar.raiz.disparar("click", botao("data-oc-cron", "true", { "data-oc-candidatos": "3", "data-oc-revisao": "abc123" })); await tick(); await tick();
  assert.deepEqual(gravacoes(ligar.cliente), [["admin_pay_set_reconcile_cron", { p_active: true, p_reason: "Reconciliador depois da chamada manual", p_expected_candidates: 3, p_expected_revision: "abc123" }]]);
  const desligar = await montar({ admin_pay_set_reconcile_cron: { data: base(), error: null } }, () => true, campos);
  await desligar.raiz.disparar("click", botao("data-oc-cron", "false", { "data-oc-candidatos": "3" })); await tick(); await tick();
  assert.deepEqual(gravacoes(desligar.cliente), [["admin_pay_set_reconcile_cron", { p_active: false, p_reason: "Reconciliador depois da chamada manual", p_expected_candidates: null, p_expected_revision: null }]]);
  const auto = await montar({ admin_pay_set_auto_confirm: { data: base(), error: null } }, () => true, campos);
  await auto.raiz.disparar("click", botao("data-oc-auto", "false")); await tick(); await tick();
  assert.deepEqual(gravacoes(auto.cliente), [["admin_pay_set_auto_confirm", { p_enabled: false, p_reason: "Reconciliador depois da chamada manual" }]]);
});

test("homologacao externa exige referencia e usa apenas a RPC Owner", async () => {
  const campos = { "[data-oc-evidencia]": { value: "Execucao supervisionada com registro 123" } };
  const { cliente, raiz } = await montar({ admin_pay_verify_dependency: { data: base(), error: null } }, () => true, campos);
  await raiz.disparar("click", botao("data-oc-verificar", "reconciler_execution")); await tick(); await tick();
  assert.ok(cliente.chamadas.some(([nome, args]) => nome === "admin_pay_verify_dependency"
    && args.p_key === "reconciler_execution" && args.p_evidence === campos["[data-oc-evidencia]"].value));
});

test("fonte | so RPCs do Owner, nenhuma escrita direta, nenhum segredo e a descricao do painel nao promete 'nenhuma cobranca'", () => {
  const sec = readFileSync(new URL("../../outputs/js/admin/operacao-comercial-admin.js", import.meta.url), "utf8");
  const painel = readFileSync(new URL("../../outputs/js/admin/pagamentos-pix-admin.js", import.meta.url), "utf8");
  for (const fonte of [sec, painel]) for (const proibido of [".from(", ".insert(", ".update(", ".delete(", ".upsert(", "functions.invoke", "fetch(", "service_role", "localStorage"]) assert.equal(fonte.includes(proibido), false, proibido);
  const rpcs = new Set([...painel.matchAll(/rpc\("(admin_pay_[a-z_]+)"/g)].map((m) => m[1]));
  for (const r of ["admin_pay_commercial_status", "admin_pay_commercial_enable", "admin_pay_commercial_pause", "admin_pay_set_auto_confirm", "admin_pay_set_reconcile_cron"]) assert.ok(rpcs.has(r), r);
  assert.equal(/Nenhuma ação desta tela abre a trava geral/.test(renderizarPainel({ visao: VISAO })), false);
});
