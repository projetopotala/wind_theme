/*
 * PAG-UX-01 | PR 1 — Linha do tempo da jornada do pedido (somente apresentação).
 *
 * Módulo puro: sem rede, sem DOM, sem storage e sem relógio implícito. Recebe os dados que a
 * tela já carregou e devolve etapas + HTML escapado. Nunca calcula valores, nunca cria estado de
 * pagamento e não decide acesso: "liberado" só espelha a resposta `open` do
 * appointment_room_context para consulta confirmada.
 * O Pix demonstrativo não passa por aqui, portanto nunca influencia o resultado.
 */

export const ESTADOS_DA_ETAPA = Object.freeze(["feito", "atual", "pendente", "bloqueado", "falhou", "nao_se_aplica"]);

const ROTULO_DO_ESTADO = Object.freeze({
  feito: "Concluído",
  atual: "Em andamento",
  pendente: "A seguir",
  bloqueado: "Indisponível",
  falhou: "Atenção",
  nao_se_aplica: "Não se aplica",
});

const PAGAMENTO_EM_ANDAMENTO = Object.freeze(["criando", "aguardando_pagamento", "em_processamento", "confirmado"]);
const PAGAMENTO_COM_PROBLEMA = Object.freeze(["vencido", "cancelado", "estornado", "em_contestacao", "divergente"]);

const STATUS_CONHECIDOS = Object.freeze(["recebida", "em_contato", "encerrada", "cancelada"]);

const ESCAPES = Object.freeze({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" });
const escapar = (valor) => String(valor ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]);

const passo = (id, nome, estado, texto) => ({ id, nome, estado, texto });

const ETAPAS_DE_PAGAMENTO = new Set(["pagamento_indisponivel", "pagamento_disponivel", "criando_pagamento", "aguardando_pagamento", "pagamento_em_processamento", "pagamento_identificado", "pago_aguardando_confirmacao", "pagamento_em_conferencia", "pagamento_vencido", "pagamento_cancelado", "pagamento_estornado", "pagamento_em_contestacao"]);

/* HOM-PROD-08: o chamador (a tela) traduz o estado do servidor com estadoDeLiberacao(); aqui so se aceita o formato conhecido. */
const liberacaoResolvida = (v) => (v && typeof v === "object" && typeof v.id === "string" && typeof v.texto === "string" && typeof v.rotulo === "string" ? v : null);

/* Preço é informativo. A obrigação vem do estado oficial do pedido ou da decisão da sala. */
function pagamentoAplicavel({ pedido, pagamento }) {
  if (pedido.salaCliente === "payment_required") return true;
  const vinculo = pedido.vinculo;
  return Boolean(pagamento?.status) || (vinculo?.payment_state && vinculo.payment_state !== "nenhum")
    || ETAPAS_DE_PAGAMENTO.has(vinculo?.stage)
    || (vinculo?.prepayment_required === true && vinculo.stage === "horario_indisponivel");
}

/**
 * Jornada de um pedido de atendimento.
 * @returns {{ passos: object[], resumo: string, proximaAcao: string, acessoLiberado: boolean } | null}
 */
export function jornadaDeAtendimento({ pedido, pagamento = null, liberacao: liberacaoDoServidor = null } = {}) {
  if (!pedido || typeof pedido !== "object" || !pedido.status) return null;
  const status = pedido.status;
  const cancelado = status === "cancelada";
  const horarioConfirmado = status === "encerrada" && Boolean(pedido.reservaId);
  const encerradoSemHorario = status === "encerrada" && !pedido.reservaId;
  const cobra = !cancelado && !encerradoSemHorario && pagamentoAplicavel({ pedido, pagamento });
  const estadoOficial = pedido.vinculo?.payment_state ?? null;
  const statusPagamento = estadoOficial && estadoOficial !== "nenhum" ? estadoOficial : pagamento?.status ?? null;
  const emConferencia = estadoOficial === "recebido_em_conferencia" || pedido.vinculo?.stage === "pagamento_em_conferencia"
    || pedido.salaCliente === "payment_required" || (statusPagamento === "recebido" && estadoOficial !== "recebido_elegivel");
  const pago = estadoOficial === "recebido_elegivel" && !emConferencia;

  const solicitacao = passo("solicitacao", "Solicitação", "feito", "Pedido enviado.");

  let horario;
  if (cancelado) horario = passo("horario", "Horário", "nao_se_aplica", "Pedido cancelado.");
  else if (encerradoSemHorario) horario = passo("horario", "Horário", "nao_se_aplica", "Pedido encerrado sem horário confirmado.");
  else if (horarioConfirmado) horario = passo("horario", "Horário", "feito", "Horário confirmado.");
  else if (!STATUS_CONHECIDOS.includes(status)) horario = passo("horario", "Horário", "atual", "Situação do pedido em atualização.");
  else if (pedido.horarioId || pedido.inicio) horario = passo("horario", "Horário", "atual", "Horário escolhido. A equipe ainda vai confirmar.");
  else if (status === "em_contato") horario = passo("horario", "Horário", "atual", "A equipe está combinando o horário com você.");
  else horario = passo("horario", "Horário", "atual", "Aguardando a equipe indicar um horário. Não há agendamento automático.");

  let pagamentoPasso = null;
  if (cobra) {
    if (pago) pagamentoPasso = passo("pagamento", "Pagamento", "feito", "Pagamento recebido.");
    else if (emConferencia && ["recebido", "recebido_elegivel", "recebido_em_conferencia"].includes(statusPagamento)) pagamentoPasso = passo("pagamento", "Pagamento", "falhou", "Pagamento em conferência. Fale com a equipe.");
    else if (PAGAMENTO_COM_PROBLEMA.includes(statusPagamento)) pagamentoPasso = passo("pagamento", "Pagamento", "falhou", "O pagamento precisa de atenção. Fale com a equipe.");
    else if (pedido.vinculo?.prepayment_required === true && ["pagamento_indisponivel", "horario_indisponivel"].includes(pedido.vinculo.stage)) pagamentoPasso = passo("pagamento", "Pagamento", "bloqueado", "Pagamento ainda não disponível para este horário. Aguarde a equipe.");
    else if (statusPagamento === "confirmado") pagamentoPasso = passo("pagamento", "Pagamento", "atual", "Pagamento identificado. Aguardando a confirmação final.");
    else if (PAGAMENTO_EM_ANDAMENTO.includes(statusPagamento)) pagamentoPasso = passo("pagamento", "Pagamento", "atual", "Pagamento em andamento.");
    else if (statusPagamento) pagamentoPasso = passo("pagamento", "Pagamento", "pendente", "Situação do pagamento em atualização.");
    else if (horario.estado === "feito" || pedido.horarioId) pagamentoPasso = passo("pagamento", "Pagamento", "pendente", "Aguardando o pagamento.");
    else pagamentoPasso = passo("pagamento", "Pagamento", "bloqueado", "Disponível depois que o horário estiver reservado.");
  }

  /* A sala só aparece liberada quando o servidor devolve open; preço ou pagamento isolados não bastam. */
  const acessoLiberado = horarioConfirmado && pedido.salaCliente === "open";
  let liberacao;
  if (cancelado || encerradoSemHorario) liberacao = passo("liberacao", "Liberação", "nao_se_aplica", "Sem acesso a liberar.");
  else if (acessoLiberado) liberacao = passo("liberacao", "Liberação", "feito", "Atendimento liberado. Os detalhes estão na sua Agenda.");
  else if (horarioConfirmado && pedido.modalidade !== "online" && !cobra) liberacao = passo("liberacao", "Liberação", "feito", "Consulta presencial confirmada. Confira os detalhes na Agenda.");
  else if (horarioConfirmado && pedido.salaCliente === "too_early") liberacao = passo("liberacao", "Liberação", "pendente", "Consulta confirmada. A sala abre no horário informado.");
  else if (horarioConfirmado && ["expired", "closed"].includes(pedido.salaCliente)) liberacao = passo("liberacao", "Liberação", "nao_se_aplica", "A sala deste atendimento não está mais aberta.");
  else if (horarioConfirmado && pedido.salaCliente === "unavailable") liberacao = passo("liberacao", "Liberação", "bloqueado", "Não foi possível conferir a liberação da sala. Atualize a página.");
  else if (horarioConfirmado && !cobra) liberacao = passo("liberacao", "Liberação", "pendente", "Consulta confirmada na Agenda. A disponibilidade da sala depende da decisão do servidor.");
  else liberacao = passo("liberacao", "Liberação", "bloqueado", cobra ? "Acontece depois do horário confirmado e do pagamento." : "Acontece depois da confirmação do horário.");

  /* HOM-PROD-08: estado da liberacao automatica devolvido pelo servidor (so antes do horario confirmado). Desconhecido => nada muda.
     Pagamento AGENDADO no banco continua 'aguardando': o navegador nunca decide que o valor foi recebido. */
  const lib = cancelado || encerradoSemHorario || horarioConfirmado ? null : liberacaoResolvida(liberacaoDoServidor);
  if (lib) {
    if (lib.id === "pagamento_recebido" || lib.id === "processando_confirmacao") pagamentoPasso = passo("pagamento", "Pagamento", "feito", "Pagamento recebido.");
    if (lib.id === "processando_confirmacao") horario = passo("horario", "Horário", "atual", lib.texto);
    if (lib.id === "pagamento_em_revisao" || lib.id === "cobranca_expirada") pagamentoPasso = passo("pagamento", "Pagamento", "falhou", lib.texto);
    if (lib.id === "aguardando_pagamento" && !pagamentoPasso) pagamentoPasso = passo("pagamento", "Pagamento", "atual", lib.texto);
  }
  const passos = [solicitacao, horario, ...(pagamentoPasso ? [pagamentoPasso] : []), liberacao];
  const atual = passos.find((p) => p.estado === "atual" || p.estado === "falhou") ?? passos.find((p) => p.estado === "pendente");
  const resumo = lib && lib.id !== "pagamento_recebido" ? lib.texto : cancelado ? "Pedido cancelado."
    : encerradoSemHorario ? "Pedido encerrado."
      : acessoLiberado ? "Tudo certo: atendimento liberado."
        : horarioConfirmado && !cobra ? "Horário confirmado. Os detalhes estão na sua Agenda."
          : atual ? atual.texto : "";
  return { passos, resumo, proximaAcao: atual?.id ?? "", acessoLiberado, ...(lib ? { liberacao: lib.id, rotuloLiberacao: lib.rotulo, aviso: lib.detalhe } : {}) };
}

/* Adaptador para cursos (testado, ainda não ligado a nenhuma tela). Estados do contrato de matrícula. */
export function jornadaDeCurso({ pedido, pagamento = null, pagamentoVisivel = false } = {}) {
  if (!pedido || typeof pedido !== "object" || !pedido.status) return null;
  const s = pedido.status;
  const recusado = s === "recusada" || s === "cancelada";
  const matriculado = s === "matriculada";
  const cobra = !recusado && pagamentoVisivel === true && (Boolean(pagamento?.status) || ["aguardando_pagamento", "pagamento_confirmado", "matriculada"].includes(s));
  const solicitacao = passo("solicitacao", "Solicitação", "feito", "Pedido enviado.");
  let pag = null;
  if (cobra) {
    if (s === "pagamento_confirmado" || matriculado) pag = passo("pagamento", "Pagamento", "feito", "Pagamento confirmado.");
    else if (pagamento?.status === "recebido") pag = passo("pagamento", "Pagamento", "feito", "Pagamento recebido. Processando a matrícula.");
    else if (s === "aguardando_pagamento") pag = passo("pagamento", "Pagamento", "atual", "Aguardando o pagamento.");
    else pag = passo("pagamento", "Pagamento", "pendente", "Aguardando a equipe.");
  }
  let liberacao;
  if (recusado) liberacao = passo("liberacao", "Liberação", "nao_se_aplica", s === "recusada" ? "Pedido não aceito." : "Pedido cancelado.");
  else if (matriculado) liberacao = passo("liberacao", "Liberação", "feito", "Matrícula confirmada.");
  else if (pagamento?.status === "recebido") liberacao = passo("liberacao", "Liberação", "atual", "Processando a matrícula.");
  else liberacao = passo("liberacao", "Liberação", "bloqueado", "Acontece depois da confirmação da matrícula.");
  const passos = [solicitacao, ...(pag ? [pag] : []), liberacao];
  const atual = passos.find((p) => p.estado === "atual") ?? passos.find((p) => p.estado === "pendente");
  return { passos, resumo: recusado ? liberacao.texto : matriculado ? "Matrícula confirmada." : atual?.texto ?? "", proximaAcao: atual?.id ?? "", acessoLiberado: matriculado };
}

/** HTML escapado. Estado também em texto (não só cor); etapa atual marcada com aria-current. */
export function renderizarJornada(jornada) {
  if (!jornada?.passos?.length) return "";
  const itens = jornada.passos.map((p) => `<li class="mp-jornada-passo" data-estado="${escapar(p.estado)}"${p.estado === "atual" || p.estado === "falhou" ? ' aria-current="step"' : ""}>
      <span class="mp-jornada-marca" aria-hidden="true"></span>
      <span class="mp-jornada-nome">${escapar(p.nome)}</span>
      <span class="mp-jornada-estado">${escapar(ROTULO_DO_ESTADO[p.estado] ?? "")}</span>
    </li>`).join("");
  return `<div class="mp-jornada" role="group" aria-label="Andamento do pedido">
    <ol class="mp-jornada-passos">${itens}</ol>
    ${jornada.rotuloLiberacao ? `<p class="mp-jornada-situacao" data-liberacao="${escapar(jornada.liberacao)}"><strong>${escapar(jornada.rotuloLiberacao)}</strong></p>` : ""}
    ${jornada.resumo ? `<p class="mp-jornada-resumo">${escapar(jornada.resumo)}</p>` : ""}
    ${jornada.aviso ? `<p class="mp-jornada-aviso mp-nota">${escapar(jornada.aviso)}</p>` : ""}
  </div>`;
}
