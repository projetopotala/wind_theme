/*
 * Interruptor do cadastro público de profissionais.
 *
 * Ligado: a Travessia, o menu e a página de profissionais anunciam o cadastro.
 * A migration 202612010002 precisa estar aplicada no banco para o pedido ser
 * gravado. Enquanto for false, o menu esconde o link e nenhum envio sai.
 */
export const CADASTRO_PROFISSIONAL_ATIVO = true;
