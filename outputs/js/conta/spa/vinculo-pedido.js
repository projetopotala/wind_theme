/*
 * PAG-UX-04: vinculo entre o pedido, o horario reservado e o valor oficial.
 * Os dados vem de my_appointment_request_context() (banco): a tela nao adivinha oferta, profissional, valor nem
 * situacao do pagamento. A etapa e a do servidor (mesma regra de "pago" da PAY-01 / PAG-SEC-01); aqui so se traduz em frase.
 * Sem o contexto (migration ainda nao aplicada, falha de leitura) nada muda: o pedido segue como era.
 * Nao cria cobranca, nao mostra id interno e nunca apresenta a previa Pix como cobranca real.
 */
import { e } from "./vistas/comum.js";
import { precoLegivel, quandoLegivel } from "./selecao-atendimento.js";

const ETAPAS = new Set([
  "aguardando_horario", "horario_indisponivel", "aguardando_confirmacao", "pagamento_indisponivel", "pagamento_disponivel",
  "criando_pagamento", "aguardando_pagamento", "pagamento_em_processamento", "pagamento_identificado", "pago_aguardando_confirmacao",
  "pagamento_em_conferencia", "pagamento_vencido", "pagamento_cancelado", "pagamento_estornado", "pagamento_em_contestacao",
  "confirmado", "encerrado",
]);

export function comVinculo(atendimentos, contexto) {
  const lista = Array.isArray(atendimentos) ? atendimentos : [];
  const porPedido = new Map((Array.isArray(contexto) ? contexto : [])
    .filter((item) => item && typeof item.request_id === "string" && ETAPAS.has(item.stage))
    .map((item) => [item.request_id, item]));
  if (!porPedido.size) return lista;
  return lista.map((pedido) => (porPedido.has(pedido.id) ? { ...pedido, vinculo: porPedido.get(pedido.id) } : pedido));
}

const inteiroPositivo = (valor) => Number.isInteger(valor) && valor > 0;

/* Com contexto oficial: valor congelado na cobranca, senao preco oficial vigente, senao nada (nunca o do catalogo). */
export function precoOficialDoVinculo(pedido) {
  const vinculo = pedido?.vinculo;
  if (!vinculo) return "";
  if (inteiroPositivo(vinculo.charged_amount_cents)) return precoLegivel(vinculo.charged_amount_cents);
  return inteiroPositivo(vinculo.amount_cents) ? precoLegivel(vinculo.amount_cents) : "";
}

export function mensagemDaEtapa(vinculo) {
  if (!vinculo) return "";
  switch (vinculo.stage) {
    case "aguardando_horario":
      return vinculo.prepayment_required
        ? "Seu pedido aguarda a definição do horário. Nenhuma cobrança é criada antes de existir um horário reservado para você."
        : "Seu pedido aguarda a definição do horário pela equipe.";
    case "horario_indisponivel":
      return "O horário reservado não está mais disponível para pagamento. A equipe vai orientar os próximos passos; nada foi cobrado.";
    case "pagamento_indisponivel":
      return "O pagamento online deste atendimento ainda não está disponível. Seu horário segue reservado para análise da equipe e nada foi cobrado.";
    case "pagamento_disponivel":
      return "O pagamento deste atendimento já pode ser feito, pelo valor oficial do serviço.";
    case "criando_pagamento":
      return "Estamos preparando o seu pagamento.";
    case "aguardando_pagamento":
      return "Aguardando o pagamento do Pix.";
    case "pagamento_em_processamento":
      return "Seu pagamento está em processamento.";
    case "pagamento_identificado":
      return "Pagamento identificado. Aguardando a confirmação final.";
    case "pago_aguardando_confirmacao":
      return "Pagamento recebido. Aguardando a confirmação da equipe.";
    case "pagamento_em_conferencia":
      return "Pagamento recebido. A equipe está conferindo o seu pedido antes de confirmar o atendimento.";
    case "pagamento_vencido":
      return "O prazo do Pix venceu. Fale com a equipe antes de pagar novamente.";
    case "pagamento_cancelado":
      return "A cobrança foi cancelada. Fale com a equipe para seguir com o atendimento.";
    case "pagamento_estornado":
      return "O pagamento foi estornado. A equipe vai orientar os próximos passos.";
    case "pagamento_em_contestacao":
      return "O pagamento está em análise. A equipe vai orientar os próximos passos.";
    default:
      return "";
  }
}

function linhaDoValor(vinculo, preco) {
  if (inteiroPositivo(vinculo.charged_amount_cents)) return `Valor da cobrança ${e(preco)}`;
  if (preco) return `Valor oficial ${e(preco)}`;
  return "Valor ainda não definido para este atendimento";
}

export function linhaDoVinculo(pedido) {
  const vinculo = pedido?.vinculo;
  if (!vinculo || !["recebida", "em_contato"].includes(pedido.status)) return "";
  const preco = precoOficialDoVinculo(pedido);
  const partes = [
    vinculo.professional_name ? `Com ${e(vinculo.professional_name)}` : "",
    vinculo.starts_at ? e(quandoLegivel(vinculo.starts_at)) : "",
    linhaDoValor(vinculo, preco),
  ].filter(Boolean);
  const congelado = inteiroPositivo(vinculo.charged_amount_cents) && inteiroPositivo(vinculo.amount_cents) && vinculo.charged_amount_cents !== vinculo.amount_cents;
  const mensagem = [mensagemDaEtapa(vinculo), congelado ? "O valor da cobrança já criada é mantido, mesmo que o preço do serviço tenha mudado." : ""].filter(Boolean).join(" ");
  if (!mensagem && !partes.length) return "";
  return `<div class="mp-vinculo-pedido" data-vinculo-etapa="${e(vinculo.stage)}"><p class="mp-cartao-detalhe">${partes.join(" · ")}</p>${mensagem ? `<p class="mp-nota">${e(mensagem)}</p>` : ""}</div>`;
}
