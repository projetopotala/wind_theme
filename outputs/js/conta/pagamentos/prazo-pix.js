/*
 * FIN-PROD-10 | Prazo oficial do Pix de atendimento (somente apresentação).
 *
 * Módulo puro: sem rede, sem DOM, sem relógio próprio (o "agora" entra por parâmetro).
 *
 * O prazo para pagar é o da RESERVA do horário, gravado pelo servidor em appointment_payments.hold_expires_at
 * (30 minutos a partir da criação da cobrança, nunca depois do início do horário). Ele é um instante absoluto:
 * recarregar a página não o reinicia, porque a contagem sempre sai de (prazo oficial - agora).
 *
 * NÃO confundir com pix_expires_at: é a validade do QR Code no Asaas (até 12 meses após o vencimento da cobrança) e
 * nunca deve ser mostrada como prazo para pagar. O navegador só exibe a contagem; quem decide que a reserva terminou,
 * quem cancela a cobrança e quem libera o horário é o servidor.
 */

/** Prazo oficial da reserva (Date) ou null quando o servidor não informou um instante válido. */
export function prazoOficial(pagamento, resultado) {
  const bruto = pagamento?.hold_expires_at ?? resultado?.hold_expires_at ?? null;
  if (typeof bruto !== "string" || !bruto) return null;
  const data = new Date(bruto);
  return Number.isNaN(data.valueOf()) ? null : data;
}

/*
 * Relógio oficial. O prazo é um instante do SERVIDOR; o relógio do aparelho pode estar errado. Quando o servidor informa a
 * hora dele (pay_server_now), guardamos só a diferença (servidor - aparelho) e a aplicamos ao "agora". Sem a resposta
 * (função ausente, falha de rede), a diferença é 0 e vale o relógio local, com a checagem de plausibilidade abaixo.
 * Nunca decide nada: só corrige o que a tela mostra.
 */
const LIMITE_DO_AJUSTE_MS = 24 * 3600 * 1000;
let deslocamentoDoRelogioMs = 0;
export function ajustarRelogio(servidorMs, aparelhoMs = Date.now()) {
  const dif = Number(servidorMs) - Number(aparelhoMs);
  deslocamentoDoRelogioMs = Number.isFinite(dif) && Math.abs(dif) <= LIMITE_DO_AJUSTE_MS ? Math.round(dif) : 0;
  return deslocamentoDoRelogioMs;
}
export function agoraOficial() { return new Date(Date.now() + deslocamentoDoRelogioMs); }

/* A reserva dura no máximo 30 min e o prazo nasce na criação da cobrança: um instante muito além disso é dado inconsistente. */
export const LIMITE_DE_PLAUSIBILIDADE_MS = 24 * 3600 * 1000;
export function prazoPlausivel(ate, agora = agoraOficial()) {
  if (!(ate instanceof Date) || Number.isNaN(ate.valueOf())) return false;
  return ate.valueOf() - agora.valueOf() <= LIMITE_DE_PLAUSIBILIDADE_MS;
}

/** Milissegundos que faltam para o prazo (negativo ou zero: já terminou). Entrada inválida: 0. */
export function restanteDoPrazo(ate, agora = agoraOficial()) {
  const fim = ate instanceof Date ? ate : new Date(ate);
  const ref = agora instanceof Date ? agora : new Date(agora);
  if (Number.isNaN(fim.valueOf()) || Number.isNaN(ref.valueOf())) return 0;
  return fim.valueOf() - ref.valueOf();
}

/** "29 min 05 s", "45 s" ou "Prazo encerrado". */
export function textoDaContagem(restanteMs) {
  if (!Number.isFinite(restanteMs) || restanteMs <= 0) return "Prazo encerrado";
  const total = Math.ceil(restanteMs / 1000);
  const horas = Math.floor(total / 3600);
  const minutos = Math.floor((total % 3600) / 60);
  const segundos = total % 60;
  if (horas > 0) return `${horas} h ${String(minutos).padStart(2, "0")} min`;
  if (minutos > 0) return `${minutos} min ${String(segundos).padStart(2, "0")} s`;
  return `${segundos} s`;
}

/** Hora local de São Paulo do prazo (HH:mm), ou "" quando não há prazo válido. */
export function horaDoPrazo(ate) {
  const data = ate instanceof Date ? ate : new Date(ate);
  if (Number.isNaN(data.valueOf())) return "";
  return new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }).format(data);
}
