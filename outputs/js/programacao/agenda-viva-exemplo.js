/*
 * DADOS DE EXEMPLO DA AGENDA — só para ver a página funcionando no computador de quem desenvolve.
 *
 * Este arquivo só é carregado quando o endereço é local (localhost / 127.0.0.1) E traz
 * "?exemplo" na URL (veja agenda-viva-ui.js). No site publicado, a agenda mostra
 * apenas as turmas que o Instituto marcou para divulgação — nada daqui.
 *
 * As linhas imitam o formato de list_public_courses e são calculadas a partir de "agora",
 * para sempre haver algo hoje, nesta semana e mais adiante.
 */
const HORA = 60 * 60 * 1000;
const DIA = 24 * HORA;

export function linhasDeExemplo(agora = new Date()) {
  const em = (ms, duracaoH = 2) => ({ starts_at: new Date(agora.getTime() + ms).toISOString(), ends_at: new Date(agora.getTime() + ms + duracaoH * HORA).toISOString() });
  const linha = (id, title, kind, mode, offset, extra = {}) => ({
    id, title: `${title} (exemplo)`, summary: "", kind, mode, capacity: 12, spots_left: 5, availability: "aberta", price_cents: 12000,
    teacher_name: "Professora de exemplo", next_session: { ...em(offset), mode }, ...extra,
  });
  return [
    linha("ex-1", "Yoga para iniciantes", "course", "presencial", 1 * HORA),
    linha("ex-2", "Roda de conversa sobre o luto", "event", "presencial", 3 * HORA, { price_cents: 0, spots_left: 20, capacity: 30 }),
    linha("ex-3", "Oficina de escrita criativa", "workshop", "presencial", 1 * DIA + 2 * HORA),
    linha("ex-4", "Meditação guiada online", "course", "online", 3 * DIA, { price_cents: 8000 }),
    linha("ex-5", "Palestra: o sono e a rotina", "lecture", "online", 5 * DIA, { price_cents: 0 }),
    linha("ex-6", "Sarau de primavera", "cultural", "presencial", 6 * DIA, { price_cents: 0 }),
    linha("ex-7", "Oficina de aquarela", "workshop", "presencial", 10 * DIA, { availability: "esgotado", spots_left: 0 }),
    linha("ex-8", "Formação em terapias integrativas", "course", "presencial", 21 * DIA, { price_cents: 45000 }),
  ];
}
