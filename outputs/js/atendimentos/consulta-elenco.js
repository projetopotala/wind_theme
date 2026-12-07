import { termosDaBusca } from "../home/home-busca.js";
import { normalizeResourceQuery } from "../home/section-resources.js";

const INTENCAO = new Set(["gostaria", "informacoes", "informacao", "conhecer", "atendimento", "atendimentos", "tecnica", "tecnicas", "orientacao", "sobre", "qual", "nao", "sei", "minha", "primeira", "visita", "estou", "procurando", "preciso", "dificuldades", "escolher", "aprender", "participar", "profissional", "curso", "atividade"]);

export function termosDoElenco(consulta) {
  return termosDaBusca(consulta).filter((termo) => !INTENCAO.has(termo));
}

export function recusaConsulta(consulta) {
  return /\bnao\s+(?:quero|procuro|busco|gostaria|desejo)\b|\bquero\s+evitar\b/.test(normalizeResourceQuery(consulta));
}

export function correspondeAoElenco(nome, termos) {
  const texto = normalizeResourceQuery(nome);
  return termos.every((termo) => texto.includes(termo));
}

// Apenas destinos institucionais conhecidos. Não infere indicação clínica ou oferta disponível.
export function caminhosDaConsulta(consulta) {
  const texto = normalizeResourceQuery(consulta);
  if (!texto || recusaConsulta(consulta)) return [];
  if (/\b(primeira visita|nao sei|orientacao|preciso de ajuda|dormir|sono|sintoma|dor)\b/.test(texto))
    return [{ label: "Conversar com a Recepção", href: "recepcao.html#fale-conosco" }];
  if (/\b(curso|aprender|estudar)\b/.test(texto) && /\bastrologia\b/.test(texto))
    return [{ label: "Conhecer os Cursos", href: "cursos.html" }];
  if (/\b(atividade|atividades|yoga|ioga)\b/.test(texto))
    return [{ label: "Conhecer Atividades", href: "atividades.html" }];
  if (/\b(profissional|profissionais|especialista|especialistas)\b/.test(texto))
    return [{ label: "Conhecer os profissionais", href: "especialistas.html" }];
  if (/\b(online|presencial)\b/.test(texto))
    return [{ label: "Consultar ofertas publicadas", href: `atendimentos.html?modalidade=${/\bonline\b/.test(texto) ? "online" : "presencial"}#explorar-atendimentos` }];
  if (/\b(oraculo|oraculos|taro|tarot|runas|buzios)\b/.test(texto))
    return [{ label: "Conhecer os Oráculos", href: "oraculos.html" }];
  return [];
}
