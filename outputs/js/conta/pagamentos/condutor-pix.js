/*
 * FIN-PROD-10C | Operacoes de DOM do pagamento por Pix, separadas do app.js para serem testadas com um DOM falso.
 * Nada aqui fala com o servidor, cria cobranca, cancela ou libera reserva: so escolhe o painel certo e esconde um QR vencido.
 */

/**
 * Painel de pagamento do pedido informado. Compara o identificador exato: nunca devolve o painel de OUTRO pedido
 * (nem o "primeiro com formulario") como alternativa. Sem id ou sem painel desse pedido: null.
 */
export function painelDoPedido(raiz, pedidoId) {
  const id = typeof pedidoId === "string" ? pedidoId.trim() : "";
  if (!id) return null;
  const paineis = Array.from(raiz?.querySelectorAll?.("[data-pagamento-pix]") ?? []);
  return paineis.find((painel) => painel.getAttribute?.("data-pedido") === id) ?? null;
}

/**
 * Esconde AGORA todo QR/Copia e Cola cujo prazo terminou (ou cuja referencia de relogio deixou de ser confiavel) e deixa um
 * aviso no lugar. Mexe so no bloco do Pix: formularios digitados, outros pagamentos e o foco ficam como estao.
 *  - restanteMs(atributoPrazo): milissegundos que faltam para o prazo oficial.
 *  - confiavel: false quando nao ha referencia recente do relogio do servidor (nenhum prazo pode ser afirmado).
 * Devolve { escondidos, ativos }: quantos blocos sairam e quantas contagens seguem correndo.
 */
export function esconderPixVencido(raiz, { documento, restanteMs, confiavel, textoEncerrado, textoSemReferencia, textoContagem }) {
  let escondidos = 0;
  let ativos = 0;
  for (const relogio of Array.from(raiz?.querySelectorAll?.("[data-prazo-ate]") ?? [])) {
    const restante = restanteMs(relogio.getAttribute("data-prazo-ate"));
    const vencido = restante <= 0;
    if (confiavel && !vencido) {
      relogio.textContent = textoContagem(restante);
      ativos += 1;
      continue;
    }
    const bloco = relogio.closest?.("[data-pix]") ?? null;
    const aviso = documento.createElement("p");
    aviso.className = "mp-aviso";
    aviso.setAttribute("role", "status");
    aviso.setAttribute(confiavel ? "data-pix-prazo-encerrado" : "data-pix-prazo-indisponivel", "");
    aviso.textContent = confiavel ? textoEncerrado : textoSemReferencia;
    if (bloco) { bloco.replaceWith(aviso); escondidos += 1; }
    else relogio.textContent = textoContagem(0);
  }
  return { escondidos, ativos };
}
