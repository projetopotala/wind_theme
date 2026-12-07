
/*
 * HOM-PROD-08 | Estados da liberação automática no Meu Potala (somente apresentação).
 *
 * Módulo puro: sem rede, sem DOM, sem relógio. O navegador NUNCA decide que um pagamento foi recebido nem que um
 * atendimento ou matrícula foi confirmado: apenas traduz o estado que o servidor devolveu (my_appointment_release_state
 * para atendimentos; situação do pedido e do Pix para cursos). Valor desconhecido nunca vira "recebido" nem "liberado":
 * cai em null e a tela mantém o comportamento anterior.
 *
 * Pagamento AGENDADO no banco ainda é "Aguardando pagamento": só conta quando o Asaas informa o recebimento.
 */

const ESTADOS = Object.freeze({
  aguardando_pagamento: { rotulo: "Aguardando pagamento", etapa: "atual", texto: "Aguardando o pagamento.", detalhe: "O Instituto ainda não recebeu o valor. Um pagamento agendado no banco só conta quando o valor for efetivamente recebido." },
  pagamento_em_processamento: { rotulo: "Pagamento em andamento", etapa: "atual", texto: "Pagamento em andamento.", detalhe: "O banco ainda está processando o pagamento. Não é preciso pagar de novo." },
  pagamento_recebido: { rotulo: "Pagamento recebido", etapa: "feito", texto: "Pagamento recebido.", detalhe: "O valor foi recebido. A equipe confirma o atendimento em seguida." },
  processando_confirmacao: { rotulo: "Processando confirmação", etapa: "atual", texto: "Pagamento recebido. Processando a confirmação do atendimento.", detalhe: "Não é preciso fazer mais nada nem pagar de novo. A confirmação aparece aqui e na sua Agenda." },
  atendimento_confirmado: { rotulo: "Atendimento confirmado", etapa: "feito", texto: "Atendimento confirmado.", detalhe: "Os detalhes estão na sua Agenda." },
  confirmado: { rotulo: "Atendimento confirmado", etapa: "feito", texto: "Atendimento confirmado.", detalhe: "Os detalhes estão na sua Agenda." },
  pagamento_em_revisao: { rotulo: "Pagamento em revisão", etapa: "falhou", texto: "Pagamento em revisão. A equipe vai conferir.", detalhe: "Não pague de novo. A equipe do Instituto entrará em contato." },
  cobranca_expirada: { rotulo: "Cobrança expirada", etapa: "falhou", texto: "A cobrança expirou.", detalhe: "Se você já pagou, aguarde: pagamentos tardios são conferidos pela equipe." },
});

/** Estado de liberação de um pedido de atendimento, ou null quando o servidor não informou (ou informou algo desconhecido). */
export function estadoDeLiberacao(valor) {
  const chave = typeof valor === "string" ? valor : valor?.state;
  return typeof chave === "string" && Object.hasOwn(ESTADOS, chave) ? { id: chave, ...ESTADOS[chave] } : null;
}

/** "Meus cursos" / pedido de inscrição: o que mostrar com a situação do pedido e do Pix gravadas pelo servidor. */
const PIX_ABERTO = new Set(["criando", "aguardando_pagamento"]);
const PIX_EM_ANDAMENTO = new Set(["em_processamento", "confirmado"]);
const PIX_EM_REVISAO = new Set(["divergente", "em_contestacao", "estornado"]);

export function situacaoDoPedidoDeCurso(pedido) {
  if (!pedido || typeof pedido !== "object") return null;
  const status = pedido.status;
  const pix = pedido.pix && typeof pedido.pix === "object" ? pedido.pix.status : null;
  if (status === "matriculada") return { id: "matricula_confirmada", rotulo: "Matrícula confirmada", nota: "Sua vaga está garantida. O acesso ao conteúdo aparece em Meus cursos." };
  if (status === "recusada" || status === "cancelada") return null;
  if (pix === "recebido" && status !== "matriculada") {
    // Pagamento recebido e a matrícula ainda não existe: a recuperação automática refaz a matrícula; nunca é "pagamento pendente".
    return { id: "processando_matricula", rotulo: "Processando matrícula", nota: "Pagamento recebido. A matrícula está sendo concluída. Não é preciso pagar de novo." };
  }
  if (PIX_EM_REVISAO.has(pix)) return { id: "pagamento_em_revisao", rotulo: "Pagamento em revisão", nota: "Não pague de novo. A equipe do Instituto entrará em contato." };
  if (PIX_EM_ANDAMENTO.has(pix)) return { id: "pagamento_em_andamento", rotulo: "Pagamento em andamento", nota: "O banco ainda está processando o pagamento. Não é preciso pagar de novo." };
  if (PIX_ABERTO.has(pix)) return { id: "aguardando_pagamento", rotulo: "Aguardando pagamento", nota: "O Instituto ainda não recebeu o valor. Um pagamento agendado no banco só conta quando o valor for efetivamente recebido." };
  return null;
}

/** "Acesso disponível" só quando a matrícula existe E o servidor entregou o endereço do conteúdo. */
export function acessoDisponivelDoCurso(inscricao) {
  return Boolean(inscricao && typeof inscricao.conteudoHref === "string" && inscricao.conteudoHref.length > 0);
}
