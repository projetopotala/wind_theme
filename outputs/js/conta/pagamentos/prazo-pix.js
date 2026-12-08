
/*
 * FIN-PROD-10 | Prazo oficial do Pix de atendimento (somente apresentação).
 *
 * Módulo puro: sem rede e sem DOM. O único estado é a referência do relógio do servidor (abaixo).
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
 * FIN-PROD-10C | Relógio oficial.
 *
 * O prazo é um instante do SERVIDOR. A única referência aceita é a hora que o próprio servidor informa (pay_server_now):
 * guardamos "hora do servidor" + "relógio MONÓTONO do navegador (performance.now) naquele momento" e calculamos
 *   agora oficial = hora do servidor + (performance.now - performance.now da leitura).
 * O relógio de parede do aparelho (Date.now) NÃO entra na conta: um aparelho adiantado, atrasado ou que mude de hora durante
 * a sessão não altera a contagem. A latência da leitura é compensada usando o ponto médio entre pedido e resposta.
 *
 * Sem referência (função ausente, falha de rede, ainda não lida) ou com referência velha demais (aba suspensa, aparelho
 * dormindo: o relógio monótono pode parar), o relógio NÃO é confiável: a tela não orienta a pagar e não diz que o prazo
 * terminou. Nunca decide nada nem altera dado financeiro: só controla o que é exibido.
 */
export const IDADE_MAXIMA_DA_REFERENCIA_MS = 10 * 60 * 1000;
const monotono = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
let referencia = null; // { servidorMs, monotonoMs }

/** Registra a hora do servidor lida em monotonoMs (ponto médio da requisição). Valor inválido não altera a referência. */
export function ajustarRelogio(servidorMs, monotonoMs = monotono()) {
  const servidor = Number(servidorMs);
  const mono = Number(monotonoMs);
  if (!Number.isFinite(servidor) || servidor <= 0 || !Number.isFinite(mono)) return false;
  referencia = { servidorMs: servidor, monotonoMs: mono };
  return true;
}
/** Descarta a referência (testes e troca de sessão). */
export function reiniciarRelogio() { referencia = null; }
/** True só com referência do servidor recente: sem ela nenhuma decisão de prazo é exibida. */
export function relogioConfiavel() {
  if (!referencia) return false;
  const idade = monotono() - referencia.monotonoMs;
  return idade >= -1000 && idade <= IDADE_MAXIMA_DA_REFERENCIA_MS;
}
/** Instante oficial agora (Date). Sem referência, devolve o relógio local SOMENTE para exibição; use relogioConfiavel() antes de decidir. */
export function agoraOficial() {
  if (!referencia) return new Date();
  return new Date(referencia.servidorMs + (monotono() - referencia.monotonoMs));
}

/*
 * A reserva dura no máximo 30 min e nasce na criação da cobrança: um prazo além de 31 min (30 + 1 de tolerância) NÃO é um
 * prazo comercial de pagamento (por exemplo, 24 h) e nunca é exibido como se fosse.
 */
export const PRAZO_COMERCIAL_MAXIMO_MS = 31 * 60 * 1000;
export const LIMITE_DE_PLAUSIBILIDADE_MS = PRAZO_COMERCIAL_MAXIMO_MS;
export function prazoPlausivel(ate, agora = agoraOficial()) {
  if (!(ate instanceof Date) || Number.isNaN(ate.valueOf())) return false;
  return ate.valueOf() - agora.valueOf() <= PRAZO_COMERCIAL_MAXIMO_MS;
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
