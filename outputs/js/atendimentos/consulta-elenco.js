import { termosDaBusca } from "../home/home-busca.js";
import { normalizeResourceQuery } from "../home/section-resources.js";

const INTENCAO = new Set(["gostaria", "informacoes", "informacao", "conhecer", "atendimento", "atendimentos", "tecnica", "tecnicas", "orientacao", "sobre", "qual", "nao", "sei", "minha", "primeira", "visita", "estou", "procurando", "preciso", "dificuldades", "escolher", "aprender", "participar", "profissional", "curso", "atividade"]);

export function termosDoElenco(consulta) {
  const nome = normalizeResourceQuery(consulta)
    .replace(/\bcraniossacral\b/g, "craniossacal")
    .replace(/\bcognitivo[- ]comportamental\b/g, "cognitiva comportamental")
    .replace(/\bemotional freedom techniques\b/g, "emotional freedom technique");
  return termosDaBusca(nome).filter((termo) => !INTENCAO.has(termo));
}

export function recusaConsulta(consulta) {
  return /\bnao\s+(?:quero|procuro|busco|gostaria|desejo)\b|\bquero\s+evitar\b/.test(normalizeResourceQuery(consulta));
}

export function correspondeAoElenco(nome, termos) {
  if (!termos.length) return false;
  const texto = normalizeResourceQuery(nome);
  return termos.every((termo) => texto.includes(termo));
}

// Apenas destinos institucionais conhecidos. Não infere indicação clínica ou oferta disponível.
export function caminhosDaConsulta(consulta) {
  const texto = normalizeResourceQuery(consulta);
  if (!texto || recusaConsulta(consulta)) return [];
  if (/\bprimeira visita\b/.test(texto))
    return [{ label: "Começar pela Recepção", href: "recepcao.html#primeiro-passo" }];
  if (/\b(nao sei|orientacao|preciso de ajuda)\b/.test(texto))
    return [{ label: "Compreender antes de escolher", href: "atendimentos.html#orientacao" }, { label: "Conhecer o Aconselhamento Holístico", href: "recepcao.html#aconselhamento-holistico" }, { label: "Falar com a Recepção", href: "recepcao.html#fale-conosco" }];
  if (/\b(dormir|sono|sintoma|dor|fibromialgia|ansiedade|depressao)\b/.test(texto))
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

export function fichaOracularDaConsulta(consulta, fichas) {
  const texto = normalizeResourceQuery(consulta);
  if (recusaConsulta(consulta)) return null;
  const correspondentes = fichas.filter(({ nome }) => {
    const nomeNormalizado = normalizeResourceQuery(nome);
    return nomeNormalizado.length >= 5 && texto.includes(nomeNormalizado);
  });
  return correspondentes.length === 1 ? correspondentes[0] : null;
}
