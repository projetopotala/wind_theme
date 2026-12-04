import { buscarOfertasPublicas, filtrarOfertas, renderizarOfertas } from "./catalogo-publico.js";
import "./feedback.js";
import { SECTION_RESOURCES, filterSectionResources, normalizeResourceQuery } from "../home/section-resources.js";

const diretorio = document.querySelector("[data-care-directory]");
const busca = diretorio.querySelector("[data-care-directory-search]");
const campo = busca.querySelector("input");
const categoria = busca.querySelector("[data-care-category]");
const modo = busca.querySelector("[data-care-mode]");
const profissional = busca.querySelector("[data-care-professional]");
const catalogo = document.querySelector("[data-care-catalog]");
const orientacao = busca.querySelector("[data-care-directory-links]");
const endereco = new URLSearchParams(window.location.search);
let ofertas = [];
let estado = "carregando";
campo.value = endereco.get("busca") || "";
const modoInicial = endereco.get("modalidade");
const status = busca.querySelector("[data-care-directory-status]");
const secoes = Array.from(diretorio.querySelectorAll(".care-diretorio-grade section"), (secao) => ({
  id: secao.id,
  secao,
  lista: secao.querySelector("ul"),
  detalhes: secao.querySelector("details"),
  itens: Array.from(secao.querySelectorAll("li"), (item) => ({
    item,
    texto: normalizeResourceQuery(item.textContent),
    expandido: Boolean(item.closest("details")),
  })),
}));
let estadosAnteriores = null;

function atualizar() {
  const termos = normalizeResourceQuery(campo.value).match(/[\p{L}\p{N}]+/gu) || [];
  const expandirResultados = Boolean(termos.length || modo.value || profissional.value);
  if (expandirResultados && estadosAnteriores === null) {
    estadosAnteriores = secoes.map(({ detalhes }) => detalhes.open);
  }

  const consulta = campo.value;
  const categoriaEscolhida = categoria.value;
  const modalidade = modo.value;
  const ofertasDaCategoria = categoriaEscolhida ? ofertas.filter((oferta) => {
    const nomes = secoes.find(({ id }) => id === categoriaEscolhida).itens;
    const nome = normalizeResourceQuery(oferta.service);
    return nomes.some(({ texto }) => texto === nome);
  }) : ofertas;
  const encontradas = filtrarOfertas(ofertasDaCategoria, consulta, modalidade, profissional.value);
  const nomesDasOfertas = new Set(encontradas.map((oferta) => normalizeResourceQuery(oferta.service)));
  const filtrandoOfertas = Boolean(modalidade || profissional.value);
  let total = 0;
  for (const [indice, { id, secao, lista, detalhes, itens }] of secoes.entries()) {
    let destaques = 0;
    let adicionais = 0;
    for (const { item, texto, expandido } of itens) {
      item.hidden = (categoriaEscolhida && id !== categoriaEscolhida)
        || (filtrandoOfertas ? !nomesDasOfertas.has(texto) : !termos.every((termo) => texto.includes(termo)));
      if (item.hidden) continue;
      if (expandido) adicionais += 1;
      else destaques += 1;
    }
    total += destaques + adicionais;
    secao.hidden = Boolean(categoriaEscolhida && id !== categoriaEscolhida) || destaques + adicionais === 0;
    lista.hidden = destaques === 0;
    detalhes.hidden = adicionais === 0;
    if (expandirResultados) detalhes.open = adicionais > 0;
    else if (estadosAnteriores) detalhes.open = estadosAnteriores[indice];
  }

  if (!expandirResultados) estadosAnteriores = null;
  status.textContent = !termos.length && !categoriaEscolhida && !filtrandoOfertas ? ""
    : total === 0 ? "Nenhuma opção correspondente na lista de práticas."
    : total + (total === 1 ? " prática na lista." : " práticas na lista.");
  const relacionados = consulta.trim() ? filterSectionResources(SECTION_RESOURCES.atendimentos.resources, consulta) : [];
  orientacao.replaceChildren(...relacionados.map(({ label, href }) => {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = href;
    link.textContent = label;
    item.append(link);
    return item;
  }));
  renderizarOfertas(catalogo, encontradas, estado);
}

busca.hidden = false;
campo.addEventListener("input", atualizar);
categoria.addEventListener("change", atualizar);
profissional.addEventListener("change", atualizar);
modo.addEventListener("change", atualizar);
atualizar();

try {
  ofertas = await buscarOfertasPublicas();
  estado = ofertas.length ? "" : "vazio";
  for (const nome of [...new Set(ofertas.flatMap((oferta) => oferta.professionals))].sort((a, b) => a.localeCompare(b, "pt-BR"))) {
    profissional.add(new Option(nome, nome));
  }
  modo.disabled = profissional.disabled = !ofertas.length;
  if (ofertas.length && ["online", "presencial"].includes(modoInicial)) modo.value = modoInicial;
} catch {
  estado = "indisponivel";
}
if (!ofertas.length && modoInicial) {
  document.querySelector("[data-care-mode-fallback]").hidden = false;
}
atualizar();
