/*
 * FIN-PROD-12A | Pix automatico apos "Confirmar solicitacao".
 *
 * Este modulo NAO cria cobranca e NAO fala com o servidor. Ele so aciona, uma vez, o envio JA existente do painel de pagamento
 * do pedido RECEM-CRIADO (o mesmo envio que o clique em "Pagar com Pix" faria). Por isso continuam valendo, sem copia, todas as
 * protecoes do caminho unico: chave de idempotencia, uma cobranca aberta por pedido, recuperacao da cobranca existente,
 * antecedencia minima, valor oficial, travas financeiras e o pedido de nome/documento so quando o servidor disser que faltam.
 *
 * Nunca e chamado ao abrir ou recarregar a pagina: quem o chama e o app.js, com o id devolvido pelo servidor na confirmacao.
 */
import { painelDoPedido } from "./condutor-pix.js";

/**
 * Devolve true somente se o envio foi acionado. Condicoes (todas):
 *  - existe o painel do pedido EXATO informado (nunca o de outro pedido);
 *  - o painel tem o formulario de pagamento desse mesmo pedido;
 *  - o formulario NAO esta pedindo nome/documento (se pede, o cliente preenche e envia: nada e adivinhado);
 *  - nenhum envio esta em andamento naquele botao.
 */
export function iniciarPixAutomatico(raiz, pedidoId) {
  const id = typeof pedidoId === "string" ? pedidoId.trim() : "";
  if (!id) return false;
  const painel = painelDoPedido(raiz, id);
  if (!painel) return false;
  const envio = painel.querySelector?.("[data-form='pagar-pix']") ?? null;
  if (!envio || envio.getAttribute?.("data-pedido") !== id) return false;
  if (envio.querySelector?.("[name='nome'], [name='documento']")) return false;
  const botao = envio.querySelector?.("[type='submit']") ?? null;
  if (!botao || botao.disabled || botao.getAttribute?.("aria-busy") === "true") return false;
  if (typeof envio.requestSubmit !== "function") return false;
  envio.setAttribute("data-automatico", "true");
  envio.requestSubmit(botao);
  return true;
}
