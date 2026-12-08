import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { criarCriarPagamentoHandler } from "../../supabase/functions/create-appointment-payment/handler.ts";
import { chaveDeEnvio, corpoDoPedidoDePagamento, painelPix, resultadoDaResposta } from "../../outputs/js/conta/pagamentos/painel-pix.js";
import { ajustarRelogio } from "../../outputs/js/conta/pagamentos/prazo-pix.js";
/* FIN-PROD-10C: sem referencia do servidor nenhum prazo e afirmado; estes testes partem de "servidor = agora". */
ajustarRelogio(Date.now());

/*
 * HOM-PROD-05 | Jornada do pagador depois de "cancelado".
 * Um cliente sem cadastro no Asaas clica em "Pagar com Pix" sem informar nome/CPF: o servidor responde 422 needs_payer e encerra
 * a tentativa como "cancelado" (sem enviar cobranca). A tela tratava "cancelado" como final e nunca mostrava o formulario do
 * pagador. Aqui o servidor REAL (handler.ts) roda contra um banco em memoria que imita pay_prepare_appointment_payment; o Asaas
 * e simulado. Nenhuma rede, nenhuma cobranca real, nenhum documento real (CPF de teste publico, valido so nos digitos).
 */
const ORIGEM = "https://wind-theme.vercel.app";
const PEDIDO = "11111111-1111-4111-8111-111111111111";
const USUARIO = "user-cliente";
const CPF_DE_TESTE = "529.982.247-25";
const NOME = "Cliente de Teste Homologacao";
const ABERTOS = ["criando", "aguardando_pagamento", "em_processamento", "confirmado", "recebido", "vencido", "em_contestacao", "divergente"];

let sequencia = 0;
const novaChave = () => `00000000-0000-4000-8000-${String(++sequencia).padStart(12, "0")}`;

function servidor({ asaasFalhaNaCobranca = false } = {}) {
  const linhas = [];
  const asaas = { clientes: 0, cobrancas: 0, qr: 0 };
  const motivos = [];
  let clienteAsaas = null;
  const preparado = (l, replayed) => ({
    id: l.id, status: l.status, external_reference: `appointment:${l.id}`, amount_cents: 500, service_title: "Tironi Tech",
    hold_expires_at: "2099-01-01T00:00:00Z", due_date: "2099-01-01", provider_payment_id: l.provider, pix_ready: l.pix !== null, replayed,
  });
  const deps = {
    env: (n) => ({ PAYMENTS_ENABLED: "true", ASAAS_ENV: "sandbox", ASAAS_API_KEY: "chave_sbx_FICTICIA_".padEnd(48, "s"), ASAAS_WEBHOOK_TOKEN: "token-webhook-FICTICIO-".padEnd(48, "w"), PAYMENT_ALLOWED_ORIGINS: ORIGEM })[n],
    usuarioDoJwt: async () => ({ id: USUARIO }),
    // Imita pay_prepare: chave repetida devolve a MESMA linha; cobranca aberta do pedido tambem; "cancelado" nao bloqueia;
    // piloto: uma unica cobranca real no portal (qualquer linha que ja tenha id no provedor fecha a janela).
    preparar: async (_u, pedido, chave) => {
      const porChave = linhas.find((l) => l.chave === chave);
      if (porChave) return { data: preparado(porChave, true) };
      const aberta = linhas.find((l) => l.pedido === pedido && ABERTOS.includes(l.status));
      if (aberta) return { data: preparado(aberta, true) };
      if (linhas.some((l) => l.provider)) return { error: { code: "PT503" } };
      const l = { id: `pagamento-${linhas.length + 1}`, pedido, chave, status: "criando", provider: null, pix: null };
      linhas.push(l);
      return { data: preparado(l, false) };
    },
    dadosCliente: async () => ({ nome: "", email: null, cpfCnpj: null, asaasClienteId: clienteAsaas }),
    salvarClienteAsaas: async (_u, id) => { clienteAsaas = id; },
    registrar: async (id, provider, qr) => {
      const l = linhas.find((x) => x.id === id);
      l.provider = provider;
      if (qr) { l.pix = qr.copiaECola; l.status = "aguardando_pagamento"; }
      return {};
    },
    falhar: async (id, motivo) => { linhas.find((x) => x.id === id).status = "cancelado"; motivos.push(motivo); },
    fetch: async (url, init) => {
      if (url.includes("/customers?")) return Response.json({ data: [] });
      if (url.endsWith("/customers")) { asaas.clientes++; return Response.json({ id: "cus_teste" }); }
      if (url.endsWith("/pixQrCode")) { asaas.qr++; return Response.json({ encodedImage: "aW1n", payload: "000201TESTE", expirationDate: "2099-12-01 10:00:00" }); }
      if (url.endsWith("/payments") && init.method === "POST") {
        asaas.cobrancas++;
        if (asaasFalhaNaCobranca) throw new Error("timeout");
        const corpo = JSON.parse(init.body);
        return Response.json({ id: "pay_teste", status: "PENDING", value: corpo.value, externalReference: corpo.externalReference, dueDate: corpo.dueDate });
      }
      return Response.json({}, { status: 404 });
    },
  };
  const handler = criarCriarPagamentoHandler(deps);
  const enviar = async (corpo) => {
    const r = await handler(new Request("https://edge.example/functions/v1/create-appointment-payment", {
      method: "POST", headers: { origin: ORIGEM, authorization: "Bearer jwt", "content-type": "application/json" }, body: JSON.stringify(corpo),
    }));
    return { status: r.status, corpo: await r.json() };
  };
  return { linhas, asaas, motivos, enviar };
}

/* O que a tela le do banco (colunas do SELECT do cliente): so a linha mais recente do pedido. */
const linhaDaTela = (linhas) => {
  const l = [...linhas].reverse().find((x) => x.pedido === PEDIDO);
  return l ? { request_id: PEDIDO, status: l.status, amount_cents: 500, pix_copy_paste: l.pix, pix_expires_at: l.pix ? "2099-12-01T13:00:00Z" : null, hold_expires_at: new Date(Date.now() + 20 * 60_000).toISOString() } : null;
};
const clicar = async (srv, chaves, { pagamento, nome, documento }) => {
  const chave = chaveDeEnvio(chaves, PEDIDO, pagamento?.status, novaChave);
  const { status, corpo } = await srv.enviar(corpoDoPedidoDePagamento({ pedidoId: PEDIDO, idempotencia: chave, nome, documento }));
  const resultado = resultadoDaResposta(status, corpo);
  if (resultado.pix || resultado.needsPayer) chaves.delete(PEDIDO); // mesmo tratamento do app.js
  return { chave, status, resultado };
};
const PEDIDO_TELA = { id: PEDIDO, servico: "Tironi Tech", horario: "segunda-feira, 7 de dezembro de 2026 às 20:00" };
const tela = (srv, resultado, extra = {}) => painelPix({ pedido: PEDIDO_TELA, pagamento: linhaDaTela(srv.linhas), resultado, ...extra });

test("jornada | sem pagador: 422 needs_payer encerra a tentativa SEM enviar cobranca ao Asaas", async () => {
  const srv = servidor(); const chaves = new Map();
  assert.match(tela(srv), /Pagar com Pix/);
  assert.equal(tela(srv).includes('name="documento"'), false, "primeiro clique ainda nao pede dados");
  const r = await clicar(srv, chaves, { pagamento: linhaDaTela(srv.linhas) });
  assert.equal(r.status, 422);
  assert.deepEqual(r.resultado, { needsPayer: true });
  assert.deepEqual(srv.motivos, ["cliente_sem_documento"]);
  assert.deepEqual(srv.asaas, { clientes: 0, cobrancas: 0, qr: 0 }, "nada chegou ao Asaas");
  assert.equal(srv.linhas.length, 1);
  assert.equal(srv.linhas[0].status, "cancelado");
});

test("tela | cancelado sem Pix reabre o formulario do pagador, com e sem o resultado em memoria (atualizar a pagina)", async () => {
  const srv = servidor(); const chaves = new Map();
  await clicar(srv, chaves, { pagamento: null });
  for (const resultado of [{ needsPayer: true }, undefined]) {
    const h = tela(srv, resultado);
    assert.match(h, /data-status="cancelado"/);
    assert.match(h, /data-form="pagar-pix"/);
    assert.match(h, /name="nome"/);
    assert.match(h, /name="documento"/);
    assert.match(h, /Gerar Pix/);
    assert.match(h, /data-pix-tentativa-encerrada/);
    assert.equal(/solicite o atendimento novamente/i.test(h), false, "o texto antigo contradizia o formulario");
    assert.equal(h.includes("data-pix>"), false, "nenhum Pix inventado");
  }
});

test("tela | cancelado NAO reabre o formulario com criacao indisponivel (horario perdido) nem quando a linha ja tem Pix", () => {
  const cancelado = { request_id: PEDIDO, status: "cancelado", amount_cents: 500, pix_copy_paste: null, pix_expires_at: null };
  assert.equal(painelPix({ pedido: PEDIDO_TELA, pagamento: cancelado, permitirCriacao: false }).includes("pagar-pix"), false);
  assert.equal(painelPix({ pedido: PEDIDO_TELA, pagamento: { ...cancelado, pix_copy_paste: "000201TESTE" } }).includes("pagar-pix"), false);
  assert.match(painelPix({ pedido: PEDIDO_TELA, pagamento: cancelado, permitirCriacao: false }), /solicite o atendimento novamente/i);
});

test("tela | outros estados finais continuam sem formulario", () => {
  for (const status of ["vencido", "recebido", "confirmado", "estornado", "divergente", "em_processamento", "em_contestacao"]) {
    const h = painelPix({ pedido: PEDIDO_TELA, pagamento: { request_id: PEDIDO, status, amount_cents: 500, pix_copy_paste: null } });
    assert.equal(h.includes("pagar-pix"), false, status);
  }
});

test("idempotencia | repetir a chave da tentativa cancelada NAO cria cobranca; chave nova com dados cria UMA", async () => {
  const srv = servidor(); const chaves = new Map();
  const primeira = await clicar(srv, chaves, { pagamento: null });
  // Hazard que a correcao evita: mesmo com os dados, a chave antiga so devolve a linha cancelada.
  const velho = await srv.enviar(corpoDoPedidoDePagamento({ pedidoId: PEDIDO, idempotencia: primeira.chave, nome: NOME, documento: CPF_DE_TESTE }));
  assert.equal(velho.status, 200);
  assert.equal(velho.corpo.pix_ready, false);
  assert.equal(velho.corpo.status, "cancelado");
  assert.equal(srv.asaas.cobrancas, 0);
  // Fluxo corrigido: a tela mostra "cancelado", o clique usa chave nova e envia o pagador.
  const segunda = await clicar(srv, chaves, { pagamento: linhaDaTela(srv.linhas), nome: NOME, documento: CPF_DE_TESTE });
  assert.notEqual(segunda.chave, primeira.chave);
  assert.equal(segunda.status, 200);
  assert.ok(segunda.resultado.pix?.copia_e_cola, "Pix devolvido pelo servidor");
  assert.deepEqual(srv.asaas, { clientes: 1, cobrancas: 1, qr: 1 });
  assert.equal(srv.linhas.length, 2, "a tentativa anterior fica preservada");
  assert.equal(srv.linhas[0].status, "cancelado");
  assert.equal(srv.linhas[0].provider, null);
  assert.equal(srv.linhas[1].status, "aguardando_pagamento");
  assert.equal(srv.linhas[1].provider, "pay_teste");
});

test("duplicidade | depois do Pix, novos cliques e chaves novas nao criam outra cobranca", async () => {
  const srv = servidor(); const chaves = new Map();
  await clicar(srv, chaves, { pagamento: null });
  await clicar(srv, chaves, { pagamento: linhaDaTela(srv.linhas), nome: NOME, documento: CPF_DE_TESTE });
  const h = tela(srv);
  assert.match(h, /data-pix>/);
  assert.equal(h.includes("pagar-pix"), false, "com Pix valido nao ha formulario");
  for (let i = 0; i < 3; i++) {
    const r = await srv.enviar(corpoDoPedidoDePagamento({ pedidoId: PEDIDO, idempotencia: novaChave(), nome: NOME, documento: CPF_DE_TESTE }));
    assert.equal(r.status, 200);
    assert.equal(r.corpo.replayed, true);
  }
  assert.equal(srv.asaas.cobrancas, 1);
  assert.equal(srv.linhas.length, 2);
});

test("piloto | uma vez que existe cobranca no provedor, nenhuma nova nasce para outra chave/linha", async () => {
  const srv = servidor();
  srv.linhas.push({ id: "pagamento-x", pedido: "outro", chave: novaChave(), status: "cancelado", provider: "pay_antiga", pix: null });
  const r = await srv.enviar(corpoDoPedidoDePagamento({ pedidoId: PEDIDO, idempotencia: novaChave(), nome: NOME, documento: CPF_DE_TESTE }));
  assert.equal(r.status, 503);
  assert.equal(srv.asaas.cobrancas, 0);
});

test("pagador invalido | 422 payer_invalid antes de reservar qualquer coisa; a mensagem nao repete o documento", async () => {
  const srv = servidor(); const chaves = new Map();
  const r = await clicar(srv, chaves, { pagamento: null, nome: NOME, documento: "111.111.111-11" });
  assert.equal(r.status, 422);
  assert.deepEqual(r.resultado, { payerInvalid: true });
  assert.equal(srv.linhas.length, 0, "nenhuma linha criada");
  assert.deepEqual(srv.asaas, { clientes: 0, cobrancas: 0, qr: 0 });
  const h = tela(srv, r.resultado);
  assert.match(h, /Confira o nome completo/);
  assert.equal(h.includes("111.111.111-11"), false);
});

test("inconclusivo | falha ao enviar a cobranca mantem a linha 'criando' e NAO permite outra cobranca", async () => {
  const srv = servidor({ asaasFalhaNaCobranca: true }); const chaves = new Map();
  const r = await clicar(srv, chaves, { pagamento: null, nome: NOME, documento: CPF_DE_TESTE });
  assert.equal(r.status, 502);
  assert.equal(srv.linhas[0].status, "criando", "nao e cancelado: pode existir no Asaas");
  assert.equal(srv.asaas.cobrancas, 1);
  // A tela nao reabre o formulario do pagador por causa disso, e novas tentativas (mesma chave ou nova) nao enviam outra cobranca.
  assert.equal(tela(srv).includes('name="documento"'), false);
  for (const idempotencia of [r.chave, novaChave()]) {
    const nova = await srv.enviar(corpoDoPedidoDePagamento({ pedidoId: PEDIDO, idempotencia, nome: NOME, documento: CPF_DE_TESTE }));
    assert.equal(nova.status, 409);
  }
  assert.equal(srv.asaas.cobrancas, 1, "continua uma unica tentativa de cobranca");
  assert.equal(srv.linhas.length, 1);
});

test("chaveDeEnvio | mesma chave para repetir a mesma tentativa; chave nova so quando a tela mostra cancelado", () => {
  const chaves = new Map();
  const a = chaveDeEnvio(chaves, PEDIDO, undefined, novaChave);
  assert.equal(chaveDeEnvio(chaves, PEDIDO, "criando", novaChave), a);
  assert.equal(chaveDeEnvio(chaves, PEDIDO, "aguardando_pagamento", novaChave), a);
  const b = chaveDeEnvio(chaves, PEDIDO, "cancelado", novaChave);
  assert.notEqual(b, a);
  assert.equal(chaveDeEnvio(chaves, PEDIDO, "criando", novaChave), b);
  assert.notEqual(chaveDeEnvio(chaves, "outro-pedido", "cancelado", novaChave), b);
});

test("app | o envio usa chaveDeEnvio, ignora clique durante envio e nao guarda o documento", () => {
  const app = readFileSync(new URL("../../outputs/js/conta/spa/app.js", import.meta.url), "utf8");
  assert.match(app, /import \{ chaveDeEnvio \} from "\.\.\/pagamentos\/painel-pix\.js"/);
  const inicio = app.indexOf("const pagarPix =");
  const bloco = app.slice(inicio, app.indexOf("const semHorario =", inicio));
  assert.ok(inicio > 0 && bloco.length > 200, "bloco do envio localizado");
  assert.match(bloco, /chaveDeEnvio\(chavesPix, pedidoId/);
  assert.match(bloco, /aria-busy"\) === "true"\) return/);
  assert.equal(/resultadosPix\[pedidoId\] = \{[^}]*documento/.test(bloco), false);
  assert.equal(/localStorage|sessionStorage/.test(bloco), false);
});
