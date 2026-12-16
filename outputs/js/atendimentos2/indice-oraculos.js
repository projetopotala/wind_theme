import { normalizar } from "./acervo.js";

const porPagina = 9;
const destaques = new Map([
  "taro-de-marselha", "baralho-do-ze-pelintra", "runas-nordicas", "baralho-cigano",
  "taro-de-waite", "buzios", "taro-de-thoth", "ogham-celta", "i-ching",
].map((id, indice) => [id, indice]));
const filtros = [
  ["", "Todas"],
  ["grupo-1", "Baralhos"],
  ["grupo-2", "Tarôs"],
  ["grupo-3", "Outros métodos"],
];
const outrosNomes = {
  "baralho-cigano": "Petit Lenormand",
  "taro-de-waite": "Rider Waite Smith",
  "buzios": "Jogo de búzios",
  "teimancia-leitura-da-borra-do-cha": "Tasseomancia tasseografia",
  "cafeomancia-leitura-da-borra-do-cafe": "Tasseomancia tasseografia",
};
const indexar = texto => normalizar(texto).replace(/[^a-z0-9]+/g, " ").trim();

function cartao(item, abrir) {
  const linha = document.createElement("li");
  const link = document.createElement("a");
  const foto = document.createElement("img");
  const fotoMoldura = document.createElement("span");
  const texto = document.createElement("div");
  const categoria = document.createElement("small");
  const titulo = document.createElement("h4");
  const resumo = document.createElement("p");
  const seta = document.createElement("span");
  link.href = `#ficha/oraculos/${item.id}`;
  link.className = "p2-oracle-entry";
  link.setAttribute("aria-labelledby", `p2-acervo-${item.id}`);
  foto.className = "p2-oracle-entry-image";
  foto.src = item.imagem;
  foto.alt = "";
  foto.width = 148;
  foto.height = 148;
  foto.loading = "lazy";
  foto.decoding = "async";
  fotoMoldura.className = "p2-oracle-entry-art";
  fotoMoldura.append(foto);
  categoria.textContent = item.categoria;
  titulo.id = `p2-acervo-${item.id}`;
  titulo.textContent = item.nome;
  resumo.textContent = item.resumo;
  seta.className = "p2-oracle-entry-arrow";
  seta.setAttribute("aria-hidden", "true");
  seta.textContent = "↗";
  texto.append(categoria, titulo, resumo);
  link.append(fotoMoldura, texto, seta);
  link.addEventListener("click", evento => {
    if (evento.button || evento.metaKey || evento.ctrlKey || evento.shiftKey || evento.altKey) return;
    evento.preventDefault();
    abrir(item, link);
  });
  linha.append(link);
  return linha;
}

export function montarIndiceOraculos(raiz, abrir) {
  const busca = raiz.querySelector("[data-oracle-query]");
  const categorias = raiz.querySelector("[data-oracle-filters]");
  const lista = raiz.querySelector("[data-oracle-results]");
  const contagem = raiz.querySelector("[data-oracle-count]");
  const mais = raiz.querySelector("[data-oracle-more]");
  const acervoEmTexto = raiz.querySelector("[data-oracle-fallback]");
  let grupo = "";
  let indice = [];
  let resultados = [];

  function mostrarMais() {
    const inicio = lista.children.length;
    const entradas = resultados.slice(inicio, inicio + porPagina).map(item => cartao(item, abrir));
    lista.append(...entradas);
    const total = resultados.length;
    const exibidos = lista.children.length;
    contagem.textContent = total
      ? (exibidos < total ? `${exibidos} de ${total} leituras` : `${total} ${total === 1 ? "leitura" : "leituras"}`)
      : "Nenhuma leitura encontrada. Experimente outro termo ou filtro.";
    mais.hidden = exibidos >= total;
    return entradas;
  }

  function filtrar() {
    const termos = indexar(busca.value).split(" ").filter(Boolean);
    resultados = indice.filter(({ item, texto }) => (!grupo || item.grupo === grupo)
      && termos.every(termo => texto.includes(termo))).map(({ item }) => item);
    lista.replaceChildren();
    mostrarMais();
  }

  busca.addEventListener("input", filtrar);
  mais.addEventListener("click", () => mostrarMais()[0]?.firstElementChild.focus());
  return {
    carregar(itens) {
      indice = itens.map(item => ({
        item, texto: indexar([item.nome, item.categoria, item.resumo, outrosNomes[item.id]].join(" ")),
      })).sort((a, b) => (destaques.get(a.item.id) ?? porPagina) - (destaques.get(b.item.id) ?? porPagina)
        || a.item.nome.localeCompare(b.item.nome, "pt-BR"));
      categorias.replaceChildren(...filtros.map(([valor, rotulo]) => {
        const botao = document.createElement("button");
        botao.type = "button";
        botao.textContent = rotulo;
        botao.setAttribute("aria-pressed", String(valor === grupo));
        botao.addEventListener("click", () => {
          grupo = valor;
          for (const filtro of categorias.children) filtro.setAttribute("aria-pressed", String(filtro === botao));
          filtrar();
        });
        return botao;
      }));
      categorias.hidden = busca.disabled = false;
      acervoEmTexto.hidden = true;
      filtrar();
    },
    indisponivel() {
      contagem.textContent = "As leituras estão temporariamente indisponíveis.";
      acervoEmTexto.hidden = false;
    },
  };
}
