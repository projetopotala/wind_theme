import { pontuarBloco, termosDaBusca } from "./home/home-busca.js";
import { JOURNEY_REGIONS } from "./home/journey-data.js";
import { sectionResourcesFor } from "./home/section-resources.js";

const EXCLUIDOS = new Set(["marketplace"]);
// Territórios de descoberta são pesquisáveis sem se tornarem capítulos da Travessia.
const TERRITORIOS = [
  { id: "oraculos", title: "Oráculos", category: "Leituras simbólicas", summary: "Conheça modalidades, tradições, diferenças e limites das leituras.", body: "oráculo oraculos leitura simbólica interpretar cartas jogos consulta agendar leitura", tags: ["tarô tarot baralho búzios runas i-ching"], href: "oraculos.html" },
  { id: "taro-de-marselha", title: "Tarô de Marselha", category: "Oráculos", summary: "Conheça os arcanos e a linguagem simbólica desta modalidade.", tags: ["tarot tarô cartas"], href: "oraculos.html#taro-de-marselha" },
  { id: "baralho-cigano", title: "Baralho Cigano", category: "Oráculos", summary: "Conheça as cartas e imagens desta modalidade.", href: "oraculos.html#baralho-cigano" },
  { id: "buzios", title: "Búzios", category: "Oráculos", summary: "Conheça a leitura de conchas e suas tradições.", href: "oraculos.html#buzios" },
  { id: "runas-nordicas", title: "Runas Nórdicas", category: "Oráculos", summary: "Conheça a leitura dos sinais rúnicos.", tags: ["runas"], href: "oraculos.html#runas-nordicas" },
  { id: "i-ching", title: "I-Ching", category: "Oráculos", summary: "Conheça o Livro das Mutações e sua leitura simbólica.", href: "oraculos.html#i-ching" },
];
const INTENCOES = {
  "quem-somos": ["conhecer instituto história missão valores filosofia propósito"],
  recepcao: ["não sei começar primeiro passo ajuda orientação contato dúvida falar alguém whatsapp telefone email"],
  atendimentos: ["atendimento técnica terapia cuidado presencial online modalidade"],
  cursos: ["curso formação oficina aprender aprendizagem professor inscrição"],
  atividades: ["atividade aula prática yoga pilates desenho dança música tai chi qi gong"],
  profissionais: ["profissional profissionais especialista especialistas terapeuta perfil trajetória atuação"],
  programacao: ["programação agenda data evento eventos horário acontece"],
  "arte-cultura": ["arte cultura cinema biblioteca sarau exposição música convivência"],
  inspiracao: ["inspiração pausa respiração meditação reflexão presença"],
  revista: ["revista ciência sociedade ambiente leitura atualidade"],
  blog: ["blog artigo artigos caderno oráculo coluna leitura"],
};

export function documentosInstitucionais() {
  return [...JOURNEY_REGIONS
    .filter((item) => !String(item.id).startsWith("novidade-") && !EXCLUIDOS.has(item.id))
    .map((item) => {
      const recursos = sectionResourcesFor(item);
      const detalhes = recursos.resources.flatMap((recurso) => [recurso.label, recurso.description, recurso.keywords]);
      return {
        id: item.id,
        title: item.title,
        category: item.category,
        summary: recursos.intro || item.description,
        body: [item.description, recursos.prompt, recursos.search, ...detalhes].filter(Boolean).join(" "),
        tags: [...(item.tags || []), ...(INTENCOES[item.id] || [])],
        href: item.href,
      };
    }), ...TERRITORIOS];
}

export function buscarInstituto(texto, indice = {}, limite = 5) {
  const termos = termosDaBusca(texto);
  if (!termos.length) return [];

  // Uma intenção de solicitar leitura deve abrir o território antes de artigos editoriais.
  const pedirLeitura = /\b(agendar|solicitar|marcar)\b/i.test(texto)
    && /\b(leitura|or[aá]culo|tar[oô]|tarot)\b/i.test(texto);

  return documentosInstitucionais()
    .map((documento, ordem) => ({ documento, ordem, pontuacao: pontuarBloco(documento, termos, indice) + (pedirLeitura && documento.id === "oraculos" ? 100 : 0) }))
    .filter(({ pontuacao }) => pontuacao > 0)
    .sort((a, b) => b.pontuacao - a.pontuacao || a.ordem - b.ordem)
    .slice(0, limite)
    .map(({ documento }) => documento);
}
