/*
 * PAG-UX-02 | Revisão antes de confirmar a solicitação de atendimento (somente apresentação).
 *
 * O formulário existente passa a ter duas etapas no próprio lugar: "Revisar solicitação" (nada é enviado) e
 * "Confirmar solicitação" (o envio de sempre, com a mesma chave de idempotência). Este módulo não conhece
 * rede, preço nem regra de agendamento: só mostra o que a tela já tem e troca o estado do formulário.
 * Não afirma preço congelado, pagamento nem horário confirmado.
 */

export const ROTULO_REVISAR = "Revisar solicitação";
export const ROTULO_CONFIRMAR = "Confirmar solicitação";
export const SEM_PROFISSIONAL_DEFINIDO = "A equipe escolhe";
export const SEM_HORARIO_DEFINIDO = "A equipe define";
export const VALOR_NAO_DEFINIDO = "Valor ainda não definido";

export const PROXIMOS_PASSOS_COM_HORARIO = "Ao confirmar, reservamos o horário e enviamos seu pedido à equipe. Se este atendimento tiver pagamento por Pix, preparamos agora o Pix com o valor oficial do serviço (o Valor acima): você terá o prazo mostrado na tela para pagar, e sem pagamento a reserva é liberada. A consulta só entra na Agenda depois da confirmação.";
export const PROXIMOS_PASSOS_SEM_HORARIO = "Ao confirmar, a equipe recebe seu pedido e responde com profissional e horário. Isto não é uma consulta marcada nem um pagamento: nenhuma cobrança é criada agora.";

const ESCAPES = Object.freeze({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" });
const escapar = (valor) => String(valor ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]);
const texto = (valor) => (typeof valor === "string" ? valor.trim() : "");

/* Dia vindo do campo de data (AAAA-MM-DD) para DD/MM/AAAA; qualquer outra forma vira vazio, nunca um dia inventado. */
export function diaLegivel(dia) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(dia || "")) ? String(dia).split("-").reverse().join("/") : "";
}

/*
 * Linhas da revisão do pedido SEM horário. Só informa o que a pessoa escolheu; profissional e horário são da equipe.
 * Valor ausente aparece como "Valor ainda não definido", nunca como gratuito.
 */
export function linhasDaRevisaoSemHorario({ servico, modalidade, valorTexto, dia, periodo } = {}) {
  const nome = texto(servico);
  if (!nome) return [];
  const valor = texto(valorTexto);
  const quando = [diaLegivel(dia), texto(periodo)].filter(Boolean).join(" · ");
  return [
    { rotulo: "Atendimento", valor: nome },
    { rotulo: "Profissional", valor: SEM_PROFISSIONAL_DEFINIDO },
    { rotulo: "Modalidade", valor: modalidade === "online" ? "Online" : "Presencial" },
    { rotulo: "Preferência", valor: quando || "Não informada" },
    { rotulo: "Horário", valor: SEM_HORARIO_DEFINIDO },
    { rotulo: "Valor", valor: valor || VALOR_NAO_DEFINIDO },
  ];
}

export function htmlDasLinhas(linhas) {
  return (Array.isArray(linhas) ? linhas : []).map((l) => `<div><dt>${escapar(l.rotulo)}</dt><dd>${escapar(l.valor)}</dd></div>`).join("");
}

export const emRevisao = (form) => form?.dataset?.etapa === "revisao";

/* Janela (ms) logo apos abrir a revisao em que um "confirmar" e ignorado: um duplo clique em "Revisar" nao pode enviar o pedido. */
export const JANELA_CONFIRMACAO_MS = 700;

/* `agora` (em milissegundos) vem de quem chama: este modulo nao le o relogio. */
export function confirmacaoMuitoRapida(form, agora) {
  if (!emRevisao(form)) return false;
  const abertaEm = Number(form.dataset.revisaoEm);
  return Number.isFinite(abertaEm) && agora - abertaEm < JANELA_CONFIRMACAO_MS;
}

function rotuloDoEnvio(form, texto) {
  const botao = form.querySelector("[type='submit']");
  if (botao) botao.textContent = texto;
}

/* Entra na etapa de revisão: esconde os campos, mostra o resumo, "Voltar" e o botão de confirmar. Não envia nada. */
export function entrarNaRevisao(form, linhas = null, agora = 0) {
  if (!form || emRevisao(form)) return false;
  form.dataset.etapa = "revisao";
  form.dataset.revisaoEm = String(agora);
  /* Só esconde (e depois restaura) o que estava visível: etapas já escondidas pela seleção continuam como estavam. */
  for (const item of form.querySelectorAll("[data-oculta-na-revisao]")) {
    if (item.hidden) continue;
    item.hidden = true;
    item.dataset.revisaoOcultou = "1";
  }
  const lista = form.querySelector("[data-revisao-linhas]");
  if (lista && linhas) lista.innerHTML = htmlDasLinhas(linhas);
  for (const painel of form.querySelectorAll("[data-revisao]")) painel.hidden = false;
  const voltar = form.querySelector("[data-revisao-voltar]");
  if (voltar) voltar.hidden = false;
  rotuloDoEnvio(form, ROTULO_CONFIRMAR);
  form.querySelector("[data-revisao-titulo]")?.focus?.();
  return true;
}

/* Volta a editar: a seleção feita é preservada (os campos só foram escondidos). */
export function sairDaRevisao(form, { focar = true } = {}) {
  if (!form || !emRevisao(form)) return false;
  delete form.dataset.etapa;
  delete form.dataset.revisaoEm;
  for (const item of form.querySelectorAll("[data-oculta-na-revisao]")) {
    if (item.dataset.revisaoOcultou !== "1") continue;
    item.hidden = false;
    delete item.dataset.revisaoOcultou;
  }
  for (const painel of form.querySelectorAll("[data-revisao]")) painel.hidden = true;
  const voltar = form.querySelector("[data-revisao-voltar]");
  if (voltar) voltar.hidden = true;
  rotuloDoEnvio(form, ROTULO_REVISAR);
  if (focar) form.querySelector("select, input")?.focus?.();
  return true;
}
