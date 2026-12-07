import { buscarOfertasPublicas, encontrarOfertasExatas, filtrarOfertas, renderizarOfertas } from "./catalogo-publico.js";
import "./feedback.js";
import { SECTION_RESOURCES, filterSectionResources, normalizeResourceQuery } from "../home/section-resources.js";
import { buscarInstituto } from "../ux02-institutional-search.js";
import { pontuarBloco } from "../home/home-busca.js";
import { caminhosDaConsulta, correspondeAoElenco, recusaConsulta, termosDoElenco } from "./consulta-elenco.js";

const diretorio = document.querySelector("[data-care-directory]");
const busca = diretorio.querySelector("[data-care-directory-search]");
const campo = busca.querySelector("input");
const categoria = busca.querySelector("[data-care-category]");
const modo = busca.querySelector("[data-care-mode]");
const profissional = busca.querySelector("[data-care-professional]");
const limpar = busca.querySelector("[data-care-reset]");
const catalogo = document.querySelector("[data-care-catalog]");
const orientacao = busca.querySelector("[data-care-directory-links]");
const relacionadosRaiz = busca.querySelector("[data-care-related]");
const alfabeto = diretorio.querySelector(".care-alfabeto");
const AREAS_RELACIONADAS = new Set(["profissionais", "cursos", "atividades", "programacao", "blog"]);
const endereco = new URLSearchParams(window.location.search);
const status = busca.querySelector("[data-care-directory-status]");
const secoes = Array.from(diretorio.querySelectorAll(".care-diretorio-grade section"), (secao) => ({
  id: secao.id,
  secao,
  lista: secao.querySelector(".care-elenco-lista"),
  itens: Array.from(secao.querySelectorAll(".care-elenco-lista > li"), (item) => ({
    item,
    texto: normalizeResourceQuery(item.textContent),
  })),
}));
let ofertas = [];
let estado = "carregando";
let indiceInstitucional = {};
campo.value = endereco.get("busca") || "";
const modoInicial = endereco.get("modalidade");

function atualizar() {
  const consulta = campo.value;
  const termos = termosDoElenco(consulta);
  const recusando = recusaConsulta(consulta);
  const categoriaEscolhida = categoria.value;
  const filtrandoOfertas = Boolean(modo.value || profissional.value);
  const ofertasDaCategoria = categoriaEscolhida ? ofertas.filter((oferta) => {
    const secao = secoes.find(({ id }) => id === categoriaEscolhida);
    const nome = normalizeResourceQuery(oferta.service);
    return secao?.itens.some(({ texto }) => texto === nome);
  }) : ofertas;
  const encontradas = recusando ? [] : filtrarOfertas(ofertasDaCategoria, termos.join(" "), modo.value, profissional.value);
  const nomesDasOfertas = new Set(encontradas.map((oferta) => normalizeResourceQuery(oferta.service)));
  let total = 0;
  for (const { id, secao, lista, itens } of secoes) {
    let visiveis = 0;
    for (const { item, texto } of itens) {
      item.hidden = recusando || Boolean(categoriaEscolhida && id !== categoriaEscolhida)
        || !correspondeAoElenco(texto, termos)
        || (filtrandoOfertas && !nomesDasOfertas.has(texto));
      if (!item.hidden) visiveis += 1;
    }
    secao.hidden = Boolean(categoriaEscolhida && id !== categoriaEscolhida) || visiveis === 0;
    lista.hidden = visiveis === 0;
    total += visiveis;
  }
  alfabeto.hidden = Boolean(recusando || termos.length || filtrandoOfertas || (categoriaEscolhida && categoriaEscolhida !== "tecnicas"));
  const relacionados = recusando ? [{ label: "Conversar com a Recepção", href: "recepcao.html#fale-conosco" }]
    : consulta.trim() ? [...caminhosDaConsulta(consulta), ...filterSectionResources(SECTION_RESOURCES.atendimentos.resources, consulta)]
      .filter((caminho, indice, caminhos) => caminhos.findIndex((outro) => outro.href === caminho.href) === indice).slice(0, 4)
    : [];
  orientacao.replaceChildren(...relacionados.map(({ label, href }) => {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = href;
    link.textContent = label;
    item.append(link);
    return item;
  }));
  const destinosExistentes = new Set(relacionados.map(({ href }) => href.split(/[?#]/, 1)[0]));
  const outrasAreas = termos.length && !recusando
    ? buscarInstituto(termos.join(" "), indiceInstitucional, 8).filter((documento) => AREAS_RELACIONADAS.has(documento.id)
      && pontuarBloco(documento, termos, indiceInstitucional) >= 3
      && !destinosExistentes.has(documento.href.split(/[?#]/, 1)[0])).slice(0, 3)
    : [];
  status.textContent = recusando ? "A busca não interpreta preferências de exclusão. Converse com a Recepção para encontrar um caminho adequado."
    : !termos.length && consulta.trim() ? "Digite o nome de uma prática ou percorra o elenco completo."
    : !termos.length && !categoriaEscolhida && !filtrandoOfertas ? ""
    : total === 0 ? outrasAreas.length || relacionados.length
      ? "Nenhuma prática correspondente no elenco. Explore os caminhos relacionados ou consulte a Recepção."
      : "Nenhuma prática correspondente no elenco. Você pode consultar a Recepção."
    : total + (total === 1 ? " prática no elenco." : " práticas no elenco.");
  relacionadosRaiz.hidden = outrasAreas.length === 0;
  relacionadosRaiz.querySelector("ul").replaceChildren(...outrasAreas.map(({ title, href }) => {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = href;
    link.textContent = title;
    item.append(link);
    return item;
  }));
  renderizarOfertas(catalogo, encontradas, estado);
}

busca.hidden = false;
campo.addEventListener("input", atualizar);
// A pesquisa de caminhos na abertura e o elenco compartilham a mesma consulta.
const buscaDaAbertura = document.querySelector('[data-resource-hero="atendimentos"] [data-resource-hero-search]');
buscaDaAbertura?.addEventListener("input", () => { campo.value = buscaDaAbertura.value; atualizar(); });
buscaDaAbertura?.addEventListener("keydown", (evento) => {
  if (evento.key !== "Enter") return;
  evento.preventDefault();
  diretorio.scrollIntoView({ behavior: "auto", block: "start" });
  campo.focus();
});
categoria.addEventListener("change", atualizar);
profissional.addEventListener("change", atualizar);
modo.addEventListener("change", atualizar);
limpar.addEventListener("click", () => {
  campo.value = categoria.value = modo.value = profissional.value = "";
  atualizar();
  campo.focus();
});
atualizar();

fetch(new URL("../home/busca-indice.json", import.meta.url))
  .then((resposta) => resposta.ok ? resposta.json() : {})
  .then((indice) => { indiceInstitucional = indice; atualizar(); })
  .catch(() => { /* O elenco e os caminhos da Recepção continuam disponíveis. */ });

try {
  ofertas = await buscarOfertasPublicas();
  estado = ofertas.length ? "" : "vazio";
  for (const nome of [...new Set(ofertas.flatMap((oferta) => oferta.professionals))].sort((a, b) => a.localeCompare(b, "pt-BR"))) {
    profissional.add(new Option(nome, nome));
  }
  modo.disabled = profissional.disabled = !ofertas.length;
  if (ofertas.length && ["online", "presencial"].includes(modoInicial)) modo.value = modoInicial;
  for (const { id, itens } of secoes) {
    if (id !== "tecnicas") continue;
    for (const { item, texto } of itens) {
      const correspondentes = encontrarOfertasExatas(ofertas, texto);
      if (!correspondentes.length) continue;
      const acao = document.createElement("a");
      acao.className = "care-elenco-acao";
      acao.href = correspondentes.length === 1
        ? "/meu-potala/atendimentos?" + new URLSearchParams({ atendimento: correspondentes[0].id })
        : "atendimentos.html?" + new URLSearchParams({ busca: item.textContent.trim() }) + "#catalogo";
      acao.textContent = correspondentes.length === 1 ? "Solicitar atendimento" : "Comparar ofertas";
      item.append(acao);
    }
  }
} catch {
  estado = "indisponivel";
}
if (!ofertas.length && modoInicial) document.querySelector("[data-care-mode-fallback]").hidden = false;
atualizar();
