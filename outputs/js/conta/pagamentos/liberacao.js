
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

/*
 * "Meus cursos" / pedido de inscrição: o que mostrar com a situação do pedido e do Pix gravadas pelo servidor.
 *
 * HOM-PROD-08B: além do status do Pix, vale o DESFECHO da matrícula que o servidor grava em pix.enrollment_outcome
 * (matriculada, matricula_pendente, pagamento_tardio, revisao). Revisão definitiva NUNCA aparece como "Processando
 * matrícula" (que promete conclusão automática), e estorno ou contestação nunca aparecem como matrícula confirmada.
 * `acompanhar: true` marca os estados que o servidor ainda vai mudar sozinho (a tela pode rever o estado sem recarregar).
 */
const PIX_ABERTO = new Set(["criando", "aguardando_pagamento"]);
const PIX_EM_ANDAMENTO = new Set(["em_processamento", "confirmado"]);

const SITUACAO = Object.freeze({
  matricula_confirmada: { id: "matricula_confirmada", rotulo: "Matrícula confirmada", nota: "Sua vaga está garantida. O acesso ao conteúdo aparece em Meus cursos.", acompanhar: false },
  matricula_pendente: { id: "matricula_pendente", rotulo: "Matrícula pendente", nota: "Pagamento recebido. A matrícula será concluída automaticamente. Não é preciso pagar de novo.", acompanhar: true },
  processando_matricula: { id: "processando_matricula", rotulo: "Processando matrícula", nota: "Pagamento recebido. A matrícula está sendo concluída. Não é preciso pagar de novo.", acompanhar: true },
  pagamento_tardio: { id: "pagamento_tardio", rotulo: "Pagamento tardio", nota: "O pagamento chegou depois do encerramento deste pedido. A equipe do Instituto vai conferir e entrar em contato. Não pague de novo.", acompanhar: false },
  pagamento_em_revisao: { id: "pagamento_em_revisao", rotulo: "Pagamento em revisão", nota: "Não pague de novo. A equipe do Instituto entrará em contato.", acompanhar: false },
  estorno: { id: "estorno", rotulo: "Estorno", nota: "O valor deste pagamento foi estornado. A equipe do Instituto entrará em contato sobre a sua inscrição. Não pague de novo.", acompanhar: false },
  contestacao: { id: "contestacao", rotulo: "Contestação", nota: "Este pagamento está em contestação. A equipe do Instituto vai conferir. Não pague de novo.", acompanhar: false },
  pagamento_em_andamento: { id: "pagamento_em_andamento", rotulo: "Pagamento em andamento", nota: "O banco ainda está processando o pagamento. Não é preciso pagar de novo.", acompanhar: true },
  aguardando_pagamento: { id: "aguardando_pagamento", rotulo: "Aguardando pagamento", nota: "O Instituto ainda não recebeu o valor. Um pagamento agendado no banco só conta quando o valor for efetivamente recebido.", acompanhar: true },
});

export function situacaoDoPedidoDeCurso(pedido) {
  if (!pedido || typeof pedido !== "object") return null;
  const status = pedido.status;
  const pixObj = pedido.pix && typeof pedido.pix === "object" ? pedido.pix : null;
  const pix = pixObj ? pixObj.status : null;
  const desfecho = typeof pixObj?.enrollment_outcome === "string" ? pixObj.enrollment_outcome : null;
  if (status === "recusada" || status === "cancelada") {
    // Pedido encerrado: só o desfecho "pagamento_tardio" (decidido pelo servidor) é mostrado; o resto segue como antes.
    return pix === "recebido" && desfecho === "pagamento_tardio" ? { ...SITUACAO.pagamento_tardio } : null;
  }
  // Disputa financeira vale mais do que qualquer outra leitura: nunca "Matrícula confirmada" durante estorno ou contestação.
  if (pix === "estornado") return { ...SITUACAO.estorno };
  if (pix === "em_contestacao") return { ...SITUACAO.contestacao };
  if (pix === "divergente") return { ...SITUACAO.pagamento_em_revisao };
  if (status === "matriculada") return desfecho === "revisao" ? { ...SITUACAO.pagamento_em_revisao } : { ...SITUACAO.matricula_confirmada };
  if (pix === "recebido") {
    // Pagamento recebido e a matrícula ainda não existe.
    if (desfecho === "revisao") return { ...SITUACAO.pagamento_em_revisao };
    if (desfecho === "pagamento_tardio") return { ...SITUACAO.pagamento_tardio };
    if (desfecho === "matricula_pendente") return { ...SITUACAO.matricula_pendente };
    return { ...SITUACAO.processando_matricula };
  }
  if (PIX_EM_ANDAMENTO.has(pix)) return { ...SITUACAO.pagamento_em_andamento };
  if (PIX_ABERTO.has(pix)) return { ...SITUACAO.aguardando_pagamento };
  return null;
}

/** "Acesso disponível" só quando a matrícula existe E o servidor entregou o endereço do conteúdo. */
export function acessoDisponivelDoCurso(inscricao) {
  return Boolean(inscricao && typeof inscricao.conteudoHref === "string" && inscricao.conteudoHref.length > 0);
}

/*
 * HOM-PROD-08B: a tela ainda está esperando algo que o SERVIDOR vai mudar sozinho (Pix a pagar, pagamento a processar,
 * confirmação ou matrícula a concluir)? Só então vale rever o estado sem a pessoa recarregar a página. Estados finais
 * (confirmado, revisão, tardio, estorno, contestação, expirado) nunca pedem nova leitura.
 */
const LIBERACAO_EM_ESPERA = new Set(["aguardando_pagamento", "pagamento_em_processamento", "pagamento_recebido", "processando_confirmacao"]);

export function aguardaAtualizacaoDoServidor(dados) {
  if (!dados || typeof dados !== "object") return false;
  const liberacoes = Array.isArray(dados.estadosLiberacao) ? dados.estadosLiberacao : [];
  if (liberacoes.some((item) => item && LIBERACAO_EM_ESPERA.has(typeof item === "string" ? item : item.state))) return true;
  const pedidos = Array.isArray(dados.inscricoesCursos) ? dados.inscricoesCursos : [];
  return pedidos.some((pedido) => situacaoDoPedidoDeCurso(pedido)?.acompanhar === true);
}
