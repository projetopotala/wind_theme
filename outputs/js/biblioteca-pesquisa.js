import { normalizeResourceQuery } from "./home/section-resources.js";

const temas = {
  movimento: '"tai chi" OR taijiquan OR yoga OR qigong',
  mente: 'mindfulness OR meditation',
  praticas: 'acupuncture OR "integrative medicine" OR "traditional medicine"',
  cotidiano: '"sleep regularity" OR "sleep hygiene"',
  comunidade: '"social connection" OR "social isolation" OR "community health"',
};
const tipos = {
  revisao: 'PUB_TYPE:"systematic review" OR PUB_TYPE:"meta-analysis" OR PUB_TYPE:"review"',
  ensaio: 'PUB_TYPE:"randomized controlled trial"',
  observacional: 'PUB_TYPE:"observational study" OR TITLE_ABS:"cohort study" OR TITLE_ABS:qualitative',
  economia: 'TITLE_ABS:"cost effectiveness" OR TITLE_ABS:"economic evaluation"',
};
const termosConhecidos = new Map([
  ["acupuntura", "acupuncture"], ["meditacao", "meditation"], ["ioga", "yoga"],
  ["sono", "sleep"], ["estresse", "stress"], ["ansiedade", "anxiety"],
  ["atencao plena", "mindfulness"], ["tai chi", "tai chi"], ["dor cronica", "chronic pain"],
  ["praticas integrativas", "integrative medicine"], ["conexao social", "social connection"],
  ["queda", "fall"], ["quedas", "falls"], ["brasil", "brazil"],
]);

const acervo = document.querySelector("[data-acervo]");
const busca = acervo.querySelector("[data-acervo-query]");
const tema = acervo.querySelector("[data-acervo-tema]");
const tipo = acervo.querySelector("[data-acervo-tipo]");
const botao = acervo.querySelector("[data-epmc-buscar]");
const lista = acervo.querySelector("[data-epmc-resultados]");
const status = acervo.querySelector("[data-epmc-status]");
const fonte = acervo.querySelector("[data-epmc-fonte]");
const idsLocais = new Set([...acervo.querySelectorAll(".biblioteca-ficha [href]")].map(link =>
  link.pathname.match(/\/articles\/(PMC\d+)\//)?.[1]));
let pesquisa;

function montarConsulta() {
  const termo = normalizeResourceQuery(busca.value).replace(/[^a-z0-9]+/g, " ").trim();
  const palavras = termosConhecidos.has(termo)
    ? [termosConhecidos.get(termo)]
    : termo.split(" ").filter(Boolean).slice(0, 8).map(palavra => termosConhecidos.get(palavra) || palavra);
  const blocos = ["OPEN_ACCESS:Y", "IN_EPMC:Y", "SRC:MED",
    'NOT PUB_TYPE:"retracted publication"', 'NOT PUB_TYPE:"retraction of publication"'];
  if (tema.value) blocos.push(`(${temas[tema.value]})`);
  if (tipo.value) blocos.push(`(${tipos[tipo.value]})`);
  if (palavras.length) blocos.push(...palavras.map(palavra => `TITLE_ABS:"${palavra}"`));
  if (!tema.value && !palavras.length) blocos.push('("integrative medicine" OR "traditional medicine" OR mindfulness OR yoga OR acupuncture)');
  return blocos.join(" AND ");
}

function mostrarArtigos(artigos) {
  const resultados = [];
  const vistos = new Set(idsLocais);
  for (const artigo of artigos) {
    if (!/^PMC\d+$/.test(artigo.pmcid) || !artigo.title || vistos.has(artigo.pmcid)) continue;
    vistos.add(artigo.pmcid);
    const item = document.createElement("li");
    const link = document.createElement("a");
    const detalhes = document.createElement("p");
    link.href = `https://europepmc.org/articles/${artigo.pmcid}`;
    link.textContent = artigo.title;
    detalhes.textContent = [artigo.authorString, artigo.journalTitle, artigo.pubYear].filter(Boolean).join(" · ");
    item.append(link, detalhes);
    resultados.push(item);
  }
  lista.replaceChildren(...resultados);
  lista.hidden = !resultados.length;
  status.textContent = resultados.length === 0 ? "Nenhum estudo adicional encontrado. Experimente outro tema ou termo."
    : resultados.length === 1 ? "1 estudo adicional encontrado na Europe PMC."
      : `${resultados.length} estudos adicionais encontrados na Europe PMC.`;
}

function atualizarLink() {
  const url = new URL("https://europepmc.org/search");
  url.searchParams.set("query", montarConsulta());
  fonte.href = url.href;
}

acervo.addEventListener("acervo:alterado", () => {
  atualizarLink();
  pesquisa?.abort();
  pesquisa = undefined;
  lista.replaceChildren();
  lista.hidden = true;
  status.textContent = "";
  botao.removeAttribute("aria-busy");
});

botao.addEventListener("click", async () => {
  if (pesquisa) return;
  const pedido = new AbortController();
  pesquisa = pedido;
  const prazo = setTimeout(() => pedido.abort("timeout"), 15_000);
  botao.setAttribute("aria-busy", "true");
  lista.hidden = true;
  status.textContent = "Buscando estudos na Europe PMC…";
  const url = new URL("https://www.ebi.ac.uk/europepmc/webservices/rest/search");
  url.search = new URLSearchParams({query: montarConsulta(), format:"json", pageSize:"12"});
  try {
    const resposta = await fetch(url, {signal: pedido.signal, credentials: "omit", referrerPolicy: "no-referrer"});
    if (!resposta.ok) throw new Error("Falha na consulta");
    const dados = await resposta.json();
    if (pesquisa === pedido) mostrarArtigos(dados.resultList?.result || []);
  } catch {
    if (pesquisa === pedido) status.textContent = "A busca externa demorou ou está indisponível. Tente novamente ou abra a Europe PMC pelo link.";
  } finally {
    clearTimeout(prazo);
    if (pesquisa === pedido) {
      pesquisa = undefined;
      botao.removeAttribute("aria-busy");
    }
  }
});

atualizarLink();
botao.hidden = false;
