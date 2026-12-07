import { termosDaBusca } from "../home/home-busca.js";
import { normalizeResourceQuery } from "../home/section-resources.js";

const INTENCAO = new Set(["gostaria", "informacoes", "informacao", "conhecer", "atendimento", "atendimentos", "tecnica", "tecnicas", "orientacao", "sobre", "qual", "nao", "sei"]);

export function termosDoElenco(consulta) {
  return termosDaBusca(consulta).filter((termo) => !INTENCAO.has(termo));
}

export function correspondeAoElenco(nome, termos) {
  const texto = normalizeResourceQuery(nome);
  return termos.every((termo) => texto.includes(termo));
}
