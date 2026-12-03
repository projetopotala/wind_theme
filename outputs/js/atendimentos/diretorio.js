import { normalizeResourceQuery } from "../home/section-resources.js";

const diretorio = document.querySelector("[data-care-directory]");
const busca = diretorio.querySelector("[data-care-directory-search]");
const campo = busca.querySelector("input");
const status = busca.querySelector("[data-care-directory-status]");
const secoes = Array.from(diretorio.querySelectorAll(".care-diretorio-grade section"), (secao) => ({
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
  if (termos.length && estadosAnteriores === null) {
    estadosAnteriores = secoes.map(({ detalhes }) => detalhes.open);
  }

  let total = 0;
  for (const [indice, { lista, detalhes, itens }] of secoes.entries()) {
    let destaques = 0;
    let adicionais = 0;
    for (const { item, texto, expandido } of itens) {
      item.hidden = !termos.every((termo) => texto.includes(termo));
      if (item.hidden) continue;
      if (expandido) adicionais += 1;
      else destaques += 1;
    }
    total += destaques + adicionais;
    lista.hidden = destaques === 0;
    detalhes.hidden = adicionais === 0;
    if (termos.length) detalhes.open = adicionais > 0;
    else if (estadosAnteriores) detalhes.open = estadosAnteriores[indice];
  }

  if (!termos.length) estadosAnteriores = null;
  status.textContent = !termos.length ? "" : total === 0 ? "Nenhuma opção encontrada."
    : total === 1 ? "1 opção encontrada." : total + " opções encontradas.";
}

busca.hidden = false;
campo.addEventListener("input", atualizar);
atualizar();
