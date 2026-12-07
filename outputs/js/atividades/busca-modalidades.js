import { termosDaBusca } from "../home/home-busca.js";
import { normalizeResourceQuery } from "../home/section-resources.js";

const INTENCAO = new Set(["existe", "atividade", "atividades", "ajuda", "tenho", "mais", "anos", "comeco", "comecar", "aprender", "informacoes", "sobre", "gostaria", "modalidade", "modalidades", "aula", "aulas"]);
const NEGATIVA = /\bnao\s+(?:quero|procuro|busco|gostaria|desejo)\b|\bquero\s+evitar\b/;
const CLINICA = /\b(fibromialgia|ansiedade|depressao|dor|doenca|tratamento|sintoma)\b/;
const EQUIVALENTES = { instrumento: ["violao", "violino"], instrumentos: ["violao", "violino"], musical: ["violao", "violino", "canto"], musica: ["violao", "violino", "canto"], iniciante: ["iniciante", "iniciantes", "sem experiencia", "primeiro", "todos os niveis"], iniciantes: ["iniciante", "iniciantes", "sem experiencia", "primeiro", "todos os niveis"] };

export function buscarModalidades(modalidades, consulta) {
  const texto = normalizeResourceQuery(consulta);
  if (NEGATIVA.test(texto)) return { itens: [], mensagem: "A busca não interpreta exclusões. Converse com a Recepção para escolher com segurança." };
  if (CLINICA.test(texto)) return { itens: [], mensagem: "Para dúvidas de saúde, converse com a Recepção. Esta busca não faz recomendações clínicas." };
  const termos = termosDaBusca(texto).filter((termo) => !INTENCAO.has(termo) && !/^\d+$/.test(termo));
  if (!termos.length) return { itens: [], mensagem: "Digite uma modalidade ou converse com a Recepção para receber orientação." };
  const itens = modalidades.filter(({ nome, grupo, detalhes }) => {
    const alvo = normalizeResourceQuery(`${nome} ${grupo} ${detalhes}`);
    return termos.every((termo) => (EQUIVALENTES[termo] || [termo]).some((sinonimo) => alvo.includes(sinonimo)));
  });
  return { itens, mensagem: itens.length ? `${itens.length} ${itens.length === 1 ? "modalidade encontrada" : "modalidades encontradas"}. Confirme turma, professor e vagas com a Recepção.` : "Nenhuma modalidade correspondente neste elenco. Converse com a Recepção." };
}

export function modalidadesDaPagina(doc) {
  return [...doc.querySelectorAll("#possibilidades details.photo-aula")].map((aula) => ({
    id: aula.id,
    nome: aula.querySelector(":scope > summary")?.textContent.trim() || "",
    grupo: aula.closest("article")?.querySelector("h3")?.textContent.trim() || "",
    detalhes: aula.textContent.trim(),
  }));
}
