/*
 * PAG-UX-01 | PR 1 — Linha do tempo da jornada do pedido (somente apresentação).
 *
 * Módulo puro: sem rede, sem DOM, sem storage e sem relógio implícito. Recebe os dados que a
 * tela já carregou e devolve etapas + HTML escapado. Nunca calcula valores, nunca cria estado de
 * pagamento e nunca decide acesso: "liberado" só aparece quando o pedido já traz a confirmação
 * operacional (horário reservado) e, se houver cobrança, o pagamento está `recebido`.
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

function temValor(opcao) {
  return Number.isFinite(opcao?.amount_cents) && opcao.amount_cents > 0;
}

/* A etapa de pagamento só existe quando há contexto adequado: cobrança autorizada, linha de pagamento ou valor definido. */
function pagamentoAplicavel({ pagamentoVisivel, pagamento, opcao }) {
  if (pagamento?.status) return true; /* linha de pagamento do próprio pedido é evidência de obrigação, mesmo com o painel oculto */
  return pagamentoVisivel === true && temValor(opcao);
}

/**
 * Jornada de um pedido de atendimento.
 * @returns {{ passos: object[], resumo: string, proximaAcao: string, acessoLiberado: boolean } | null}
 */
export function jornadaDeAtendimento({ pedido, pagamento = null, opcao = null, pagamentoVisivel = false } = {}) {
  if (!pedido || typeof pedido !== "object" || !pedido.status) return null;
  const status = pedido.status;
  const cancelado = status === "cancelada";
  const horarioConfirmado = status === "encerrada" && Boolean(pedido.reservaId);
  const encerradoSemHorario = status === "encerrada" && !pedido.reservaId;
  const cobra = !cancelado && !encerradoSemHorario && pagamentoAplicavel({ pagamentoVisivel, pagamento, opcao });
  const statusPagamento = pagamento?.status ?? null;
  const pago = statusPagamento === "recebido";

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
    else if (PAGAMENTO_COM_PROBLEMA.includes(statusPagamento)) pagamentoPasso = passo("pagamento", "Pagamento", "falhou", "O pagamento precisa de atenção. Fale com a equipe.");
    else if (statusPagamento === "confirmado") pagamentoPasso = passo("pagamento", "Pagamento", "atual", "Pagamento identificado. Aguardando a confirmação final.");
    else if (PAGAMENTO_EM_ANDAMENTO.includes(statusPagamento)) pagamentoPasso = passo("pagamento", "Pagamento", "atual", "Pagamento em andamento.");
    else if (statusPagamento) pagamentoPasso = passo("pagamento", "Pagamento", "pendente", "Situação do pagamento em atualização.");
    else if (horario.estado === "feito" || pedido.horarioId) pagamentoPasso = passo("pagamento", "Pagamento", "pendente", "Aguardando o pagamento.");
    else pagamentoPasso = passo("pagamento", "Pagamento", "bloqueado", "Disponível depois que o horário estiver reservado.");
  }

  /* Só há "liberado" com evidência financeira positiva: sem contexto de pagamento não se presume gratuidade. */
  const acessoLiberado = horarioConfirmado && cobra && pago;
  let liberacao;
  if (cancelado || encerradoSemHorario) liberacao = passo("liberacao", "Liberação", "nao_se_aplica", "Sem acesso a liberar.");
  else if (acessoLiberado) liberacao = passo("liberacao", "Liberação", "feito", "Atendimento liberado. Os detalhes estão na sua Agenda.");
  else if (horarioConfirmado && !cobra) liberacao = passo("liberacao", "Liberação", "pendente", "Consulta confirmada na Agenda. A confirmação financeira não é exibida aqui.");
  else liberacao = passo("liberacao", "Liberação", "bloqueado", cobra ? "Acontece depois do horário confirmado e do pagamento." : "Acontece depois da confirmação do horário.");

  const passos = [solicitacao, horario, ...(pagamentoPasso ? [pagamentoPasso] : []), liberacao];
  const atual = passos.find((p) => p.estado === "atual" || p.estado === "falhou") ?? passos.find((p) => p.estado === "pendente");
  const resumo = cancelado ? "Pedido cancelado."
    : encerradoSemHorario ? "Pedido encerrado."
      : acessoLiberado ? "Tudo certo: atendimento liberado."
        : horarioConfirmado && !cobra ? "Horário confirmado. Os detalhes estão na sua Agenda."
          : atual ? atual.texto : "";
  return { passos, resumo, proximaAcao: atual?.id ?? "", acessoLiberado };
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
    else if (s === "aguardando_pagamento") pag = passo("pagamento", "Pagamento", "atual", "Aguardando o pagamento.");
    else pag = passo("pagamento", "Pagamento", "pendente", "Aguardando a equipe.");
  }
  let liberacao;
  if (recusado) liberacao = passo("liberacao", "Liberação", "nao_se_aplica", s === "recusada" ? "Pedido não aceito." : "Pedido cancelado.");
  else if (matriculado) liberacao = passo("liberacao", "Liberação", "feito", "Matrícula confirmada.");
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
    ${jornada.resumo ? `<p class="mp-jornada-resumo">${escapar(jornada.resumo)}</p>` : ""}
  </div>`;
}
