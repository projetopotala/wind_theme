import { normalizeResourceQuery } from "./home/section-resources.js";

for (const acervo of document.querySelectorAll("[data-acervo]")) {
  const filtros = acervo.querySelector("[data-acervo-filtros]");
  const busca = filtros.querySelector("[data-acervo-query]");
  const tema = filtros.querySelector("[data-acervo-tema]");
  const tipo = filtros.querySelector("[data-acervo-tipo]");
  const status = acervo.querySelector("[data-acervo-status]");
  const itens = [...acervo.querySelectorAll("[data-acervo-item]")].map(elemento => ({
    elemento,
    texto: normalizeResourceQuery(elemento.textContent + " " + elemento.dataset.termos).replace(/\s+/g, " "),
  }));

  function atualizar() {
    const palavras = normalizeResourceQuery(busca.value).split(/\s+/).filter(Boolean);
    let total = 0;
    for (const { elemento, texto } of itens) {
      const visivel = (!tema.value || tema.value === elemento.dataset.tema)
        && (!tipo.value || tipo.value === elemento.dataset.tipo)
        && palavras.every(palavra => texto.includes(palavra));
      elemento.hidden = !visivel;
      total += Number(visivel);
    }
    status.textContent = total === 0 ? "Nenhum resultado. Tente outro termo ou limpe os filtros."
      : total === 1 ? "1 resultado na seleção" : `${total} resultados na seleção`;
    acervo.dispatchEvent(new Event("acervo:alterado"));
  }

  filtros.addEventListener("input", atualizar);
  filtros.addEventListener("submit", evento => { evento.preventDefault(); atualizar(); });
  filtros.addEventListener("reset", () => requestAnimationFrame(atualizar));
  document.addEventListener("click", evento => {
    const link = evento.target.closest('a[href^="#"]');
    const destino = link && document.getElementById(link.hash.slice(1));
    if (destino?.hidden && destino.matches("[data-acervo-item]") && acervo.contains(destino)) {
      filtros.reset();
      atualizar();
    }
  });
  filtros.hidden = false;
  atualizar();
}
