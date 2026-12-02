/*
 * Interruptor do cadastro público de profissionais.
 *
 * LIGADO: a chamada fica na Travessia, em Profissionais e no menu.
 * A migration 202612010002 ainda precisa estar aplicada para o pedido
 * persistir em site_interests. Enquanto for false, o menu esconde o link
 * e nenhum envio sai do navegador.
 */
export const CADASTRO_PROFISSIONAL_ATIVO = true;
