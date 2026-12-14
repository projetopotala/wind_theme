/*
 * A AGENDA VIVA DA PROGRAMAÇÃO — a parte que decide, sem tocar na página.
 *
 * A Programação sempre foi um índice das modalidades da casa (e continua sendo).
 * O que faltava era o que tem DATA: as turmas, oficinas, palestras e eventos que o
 * Instituto marcou para divulgação. Esses dados já são públicos — vêm da mesma
 * consulta somente leitura que alimenta a página de Cursos — e trazem o próximo
 * encontro de cada turma.
 *
 * Este módulo é só lógica: recebe as linhas do banco e um "agora", e devolve o que
 * é de hoje, da semana e dos dias seguintes. Não lê o DOM, não consulta o banco e
 * não guarda nada. Por isso é testável com datas fixas e funciona igual em
 * qualquer fuso de quem está olhando — o dia é sempre o dia do Instituto.
 *
 * Sem data marcada, o item NÃO entra: uma agenda com "a combinar" no meio seria a
 * resposta que parece ter respondido. Essas turmas continuam em Cursos.
 */
import { prepararCurso } from "../cursos/catalogo-publico.js";

export const FUSO = "America/Sao_Paulo";
export const JANELAS = Object.freeze(["hoje", "semana", "proximos"]);
export const ROTULO_DA_JANELA = Object.freeze({ hoje: "Hoje", semana: "Esta semana", proximos: "Mais adiante" });

/* Sem horário de término, um encontro de hoje some da lista duas horas depois de começar. */
const DURACAO_PADRAO_MS = 2 * 60 * 60 * 1000;
const DIAS_DA_SEMANA = 7;

const GRUPO_DO_TIPO = Object.freeze({ course: "course", workshop: "workshop", lecture: "lecture", event: "event", cultural: "event" });
const ROTULO_DO_TIPO = Object.freeze({ course: "Cursos", workshop: "Oficinas", lecture: "Palestras", event: "Eventos" });

function dataValida(iso) {
  if (typeof iso !== "string" || !iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/* "2026-12-14" no fuso do Instituto. */
export function chaveDoDia(valor, fuso = FUSO) {
  const d = valor instanceof Date ? valor : new Date(valor);
  return new Intl.DateTimeFormat("en-CA", { timeZone: fuso, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/* Quantos dias de calendário separam duas chaves "AAAA-MM-DD" (b - a). */
export function diasEntre(a, b) {
  const [ya, ma, da] = a.split("-").map(Number);
  const [yb, mb, db] = b.split("-").map(Number);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86400000);
}

/* A linha do banco no que a agenda usa. Devolve null se não for um encontro com data. */
export function prepararEncontro(bruto, fuso = FUSO) {
  const base = prepararCurso(bruto, fuso);
  if (!base) return null;
  const sessao = bruto.next_session && typeof bruto.next_session === "object" ? bruto.next_session : null;
  const inicio = dataValida(sessao?.starts_at);
  if (!inicio) return null;
  const fim = dataValida(sessao?.ends_at);
  const grupo = GRUPO_DO_TIPO[bruto.kind] || "course";
  return {
    ...base,
    inicio: inicio.toISOString(),
    fim: fim && fim > inicio ? fim.toISOString() : "",
    grupo,
    online: bruto.mode === "online",
    comVagas: !base.esgotado,
  };
}

export function prepararEncontros(brutos, fuso = FUSO) {
  return (Array.isArray(brutos) ? brutos : []).map((b) => prepararEncontro(b, fuso)).filter(Boolean);
}

/* Em que janela cai um encontro: hoje, semana (1 a 7 dias), proximos (depois disso) ou passou. */
export function janelaDoEncontro(encontro, agora = new Date(), fuso = FUSO) {
  const inicio = new Date(encontro.inicio);
  const dias = diasEntre(chaveDoDia(agora, fuso), chaveDoDia(inicio, fuso));
  if (dias < 0) return "passou";
  if (dias === 0) {
    const termina = encontro.fim ? new Date(encontro.fim) : new Date(inicio.getTime() + DURACAO_PADRAO_MS);
    return termina < agora ? "passou" : "hoje";
  }
  return dias <= DIAS_DA_SEMANA ? "semana" : "proximos";
}

const porInicio = (a, b) => new Date(a.inicio) - new Date(b.inicio) || a.titulo.localeCompare(b.titulo, "pt-BR");

export function filtrar(encontros, { tipo = "todos", modalidade = "todas", soComVagas = false } = {}) {
  return encontros.filter((e) => (tipo === "todos" || e.grupo === tipo)
    && (modalidade === "todas" || (modalidade === "online") === e.online)
    && (!soComVagas || e.comVagas));
}

/* { hoje: [...], semana: [...], proximos: [...] }, cada lista em ordem de início. Passados ficam de fora. */
export function agruparPorJanela(encontros, agora = new Date(), fuso = FUSO) {
  const grupos = { hoje: [], semana: [], proximos: [] };
  for (const e of encontros) {
    const j = janelaDoEncontro(e, agora, fuso);
    if (grupos[j]) grupos[j].push(e);
  }
  for (const j of JANELAS) grupos[j].sort(porInicio);
  return grupos;
}

/* Abre onde há o que ver: hoje, se houver; senão a primeira janela com encontros. */
export function janelaInicial(grupos) {
  return JANELAS.find((j) => grupos[j]?.length) || "hoje";
}

/* Os tipos que existem de fato nos dados — pastilha para o que não existe seria ruído. */
export function opcoesDeTipo(encontros) {
  const presentes = new Set(encontros.map((e) => e.grupo));
  return Object.keys(ROTULO_DO_TIPO).filter((g) => presentes.has(g)).map((g) => ({ id: g, rotulo: ROTULO_DO_TIPO[g] }));
}

export function haModalidadesMistas(encontros) {
  return new Set(encontros.map((e) => e.online)).size > 1;
}

/* O primeiro encontro depois de uma janela vazia: "o próximo é sábado, 14 de dezembro". */
export function proximoEncontro(grupos) {
  for (const j of JANELAS) if (grupos[j]?.length) return { janela: j, encontro: grupos[j][0] };
  return null;
}

/* ---- Texto de data e hora, sempre no fuso do Instituto ---- */
const sem = (txt) => String(txt || "").replace(/\./g, "").trim();

export function partesDoDia(iso, fuso = FUSO) {
  const d = new Date(iso);
  return {
    semana: sem(new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, weekday: "short" }).format(d)),
    dia: new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, day: "numeric" }).format(d),
    mes: sem(new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, month: "short" }).format(d)),
  };
}

export function horaCurta(iso, fuso = FUSO) {
  const p = new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, hour: "numeric", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  const h = p.find((x) => x.type === "hour")?.value || "";
  const m = p.find((x) => x.type === "minute")?.value || "00";
  return m === "00" ? `${h}h` : `${h}h${m}`;
}

export function faixaDeHorario(encontro, fuso = FUSO) {
  const ini = horaCurta(encontro.inicio, fuso);
  return encontro.fim ? `${ini} às ${horaCurta(encontro.fim, fuso)}` : ini;
}

/* "Hoje", "Amanhã" ou "sábado, 14 de dezembro". */
export function diaPorExtenso(iso, agora = new Date(), fuso = FUSO) {
  const dias = diasEntre(chaveDoDia(agora, fuso), chaveDoDia(iso, fuso));
  if (dias === 0) return "Hoje";
  if (dias === 1) return "Amanhã";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, weekday: "long", day: "numeric", month: "long" }).format(new Date(iso));
}
