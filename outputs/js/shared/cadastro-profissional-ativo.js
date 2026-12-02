/*
 * Interruptor do cadastro público de profissionais.
 *
 * DESLIGADO de propósito: o cadastro ainda não foi autorizado para publicação e
 * a migration 202612010002 (que libera o tipo "cadastro-profissional" no banco)
 * não foi aplicada. Enquanto for false, o menu não mostra o link, a página só
 * informa a indisponibilidade e nenhum envio sai do navegador.
 *
 * Para ativar no futuro: aplicar a migration, restaurar a página a partir de
 * docs/cadastro-profissional/cadastro-profissional.ativo.html, religar os
 * trechos marcados com CADASTRO-PROFISSIONAL-DESATIVADO e mudar para true.
 */
export const CADASTRO_PROFISSIONAL_ATIVO = false;
