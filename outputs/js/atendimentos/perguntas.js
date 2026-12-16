import { normalizeResourceQuery } from "../home/section-resources.js";

function termos(valor) {
  return normalizeResourceQuery(valor).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

export function montarPerguntas() {
  const lista = document.querySelector("[data-faq-lista]");
  const filtros = document.querySelector("[data-faq-filtros]");
  const entrada = filtros.querySelector("[data-faq-busca]");
  const tema = filtros.querySelector("[data-faq-tema]");
  const status = filtros.querySelector("[data-faq-status]");
  const resultados = document.querySelector("[data-faq-resultados]");
  const itensResultados = resultados.querySelector("[data-faq-resultados-itens]");
  const perguntas = [...lista.children].map(elemento => ({
    elemento,
    assunto: elemento.dataset.faq,
    gatilhos: elemento.dataset.termos.split("|").map(termos),
    rotulo: termos(elemento.querySelector("summary").textContent),
  }));
  let ultimaSelecao = "";

  function filtrarPainel() {
    const busca = termos(entrada.value);
    const palavras = busca.split(" ").filter(Boolean);
    let total = 0;
    for (const pergunta of perguntas) {
      const texto = [pergunta.rotulo, ...pergunta.gatilhos].join(" ");
      const corresponde = (!tema.value || tema.value === pergunta.assunto)
        && palavras.every(palavra => texto.includes(palavra));
      pergunta.elemento.hidden = !corresponde;
      if (corresponde) total += 1;
    }
    status.textContent = total === 0 ? "Nenhuma pergunta encontrada. Tente outro termo."
      : total === 1 ? "1 pergunta encontrada." : total + " perguntas encontradas.";
  }

  entrada.addEventListener("input", filtrarPainel);
  tema.addEventListener("change", filtrarPainel);
  filtros.hidden = false;

  return function buscarPerguntas(consulta) {
    const busca = termos(consulta);
    const correspondencias = [];
    if (busca) {
      for (const pergunta of perguntas) {
        const exata = pergunta.rotulo === busca;
        const palavra = pergunta.gatilhos.reduce((maior, gatilho) =>
          ` ${busca} `.includes(` ${gatilho} `) ? Math.max(maior, gatilho.length) : maior, 0);
        if (exata || palavra) correspondencias.push({ pergunta, peso: exata ? 100 : palavra });
      }
    }
    const selecionadas = correspondencias.sort((a,b) => b.peso - a.peso).slice(0,3);
    const chave = selecionadas.map(({ pergunta }) => pergunta.elemento.id).join(" ");
    if (chave !== ultimaSelecao) {
      ultimaSelecao = chave;
      itensResultados.replaceChildren(...selecionadas.map(({ pergunta }) => {
        const item = pergunta.elemento.cloneNode(true);
        item.removeAttribute("id");
        item.hidden = false;
        item.open = false;
        return item;
      }));
    }
    resultados.hidden = !selecionadas.length;
    return selecionadas.length;
  };
}
