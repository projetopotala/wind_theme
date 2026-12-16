import { normalizar } from "./acervo.js";

const tamanhoPagina = 18;
const montagens = new WeakMap();
let fonte;

function carregarIndices() {
  fonte ??= fetch(new URL("./acervo-index-tironi.json", import.meta.url))
    .then(resposta => {
      if (!resposta.ok) throw new Error("Acervo indisponível");
      return resposta.json();
    })
    .catch(erro => {
      fonte = undefined;
      throw erro;
    });
  return fonte;
}

function normalizarItens(dados, perguntas) {
  if (perguntas) return dados.banco.map(({ q, a, cat, sub }) => ({
    titulo: q, texto: a, tema: cat, assunto: sub,
  }));
  return dados.modalidades.map(({ name, description, family, nature }) => ({
    titulo: name, texto: description, tema: family, assunto: nature,
  }));
}

function entrada({ titulo, texto, tema, assunto }) {
  const item = document.createElement("details");
  const resumo = document.createElement("summary");
  const categoria = document.createElement("p");
  const descricao = document.createElement("p");
  resumo.textContent = titulo;
  categoria.className = "p2-documental-assunto";
  categoria.textContent = [tema, assunto].filter(Boolean).join(" · ");
  descricao.textContent = texto;
  item.append(resumo, categoria, descricao);
  return item;
}

export async function montarIndiceTironi(secao, inicial) {
  const montada = montagens.get(secao);
  if (montada) {
    if (inicial) montada.definirLetra(inicial);
    return;
  }
  const estado = { definirLetra: valor => { inicial = valor; } };
  montagens.set(secao, estado);
  const perguntas = secao.id === "banco-vivo";
  const campo = secao.querySelector("[data-tironi-busca]");
  const tema = secao.querySelector("[data-tironi-tema]");
  const letra = secao.querySelector("[data-tironi-letra]");
  const status = secao.querySelector("[data-tironi-status]");
  const lista = secao.querySelector("[data-tironi-lista]");
  const mais = secao.querySelector("[data-tironi-mais]");
  status.textContent = "Carregando acervo…";
  lista.setAttribute("aria-busy", "true");

  try {
    const dados = await carregarIndices();
    const itens = normalizarItens(dados, perguntas).map(item => ({
      ...item, indice: normalizar([item.titulo, item.tema, item.assunto, item.texto].join(" ")),
    }));
    const temas = perguntas ? [...new Set(itens.map(item => item.tema))] : dados.familias.map(familia => familia.name);
    tema.replaceChildren(new Option(perguntas ? "Todos" : "Todas", ""), ...temas.map(nome => new Option(nome, nome)));
    if (letra) {
      const letras = [...new Set(itens.map(item => normalizar(item.titulo).charAt(0)))].sort();
      letra.replaceChildren(new Option("Todas", ""), ...letras.map(inicial => new Option(inicial.toUpperCase(), inicial)));
    }
    let encontrados = [];

    function appendPagina() {
      const inicio = lista.children.length;
      const entradas = encontrados.slice(inicio, inicio + tamanhoPagina).map(entrada);
      lista.append(...entradas);
      const total = encontrados.length;
      const nome = perguntas ? (total === 1 ? "pergunta" : "perguntas") : (total === 1 ? "modalidade" : "modalidades");
      status.textContent = total
        ? `${total} ${nome} · ${lista.children.length} em exibição`
        : "Nenhum resultado. Experimente outro termo ou assunto.";
      mais.hidden = lista.children.length >= total;
      return entradas;
    }

    function filtrar() {
      const termos = normalizar(campo.value).trim().split(/\s+/).filter(Boolean);
      encontrados = itens.filter(item =>
        (!tema.value || item.tema === tema.value)
        && (!letra?.value || normalizar(item.titulo).startsWith(letra.value))
        && termos.every(termo => item.indice.includes(termo))
      );
      lista.replaceChildren();
      appendPagina();
    }

    campo.addEventListener("input", filtrar);
    tema.addEventListener("change", filtrar);
    letra?.addEventListener("change", filtrar);
    estado.definirLetra = valor => {
      if (letra && [...letra.options].some(opcao => opcao.value === valor)) {
        letra.value = valor;
        filtrar();
      }
    };
    mais.addEventListener("click", () => appendPagina()[0]?.querySelector("summary").focus());
    if (inicial && letra && [...letra.options].some(opcao => opcao.value === inicial)) letra.value = inicial;
    filtrar();
  } catch {
    montagens.delete(secao);
    status.textContent = "O acervo está indisponível no momento.";
    const tentar = document.createElement("button");
    tentar.className = "p2-primary";
    tentar.type = "button";
    tentar.textContent = "Tentar novamente";
    tentar.addEventListener("click", () => {
      montarIndiceTironi(secao);
      campo.focus();
    });
    lista.replaceChildren(tentar);
  } finally {
    lista.removeAttribute("aria-busy");
  }
}
