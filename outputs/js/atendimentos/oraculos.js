import { buscarOfertasPublicas, encontrarOfertasExatas } from "./catalogo-publico.js";

const filtro = document.querySelector("[data-oraculo-busca]");
const campo = filtro.querySelector("input");
const grupoSelecionado = filtro.querySelector("[data-oraculo-filtro-grupo]");
const status = filtro.querySelector("[data-oraculo-status]");
const grupos = [...document.querySelectorAll("[data-oraculo-grupo]")].map((grupo) => ({
  grupo,
  itens: [...grupo.querySelectorAll("[data-oraculo]")],
}));
const normalizar = (texto) => texto.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
const equivalentes = { tarot: "taro", runas: "runa", buzios: "buzio", cartas: "carta" };

function atualizar() {
  const palavras = (normalizar(campo.value).match(/[\p{L}\p{N}]+/gu) || [])
    .map((palavra) => equivalentes[palavra] || palavra);
  let encontrados = 0;
  for (const { grupo, itens } of grupos) {
    let visiveis = 0;
    for (const item of itens) {
      const descricao = [item.querySelector("h3")?.textContent, item.querySelector("h3 + p")?.textContent].join(" ");
      item.hidden = !palavras.every((palavra) => normalizar(descricao).includes(palavra));
      if (!item.hidden) visiveis += 1;
    }
    grupo.hidden = visiveis === 0 || (grupoSelecionado.value && grupo.querySelector("h2")?.id !== grupoSelecionado.value);
    if (grupo.hidden) continue;
    encontrados += visiveis;
  }
  status.textContent = encontrados === 0 ? "Nenhum oráculo encontrado."
    : encontrados === 1 ? "1 oráculo encontrado." : encontrados + " oráculos encontrados.";
}

filtro.hidden = false;
campo.addEventListener("input", atualizar);
grupoSelecionado.addEventListener("change", atualizar);
atualizar();

try {
  const ofertas = await buscarOfertasPublicas();
  for (const { itens } of grupos) {
    for (const item of itens) {
      const nome = item.querySelector("h3")?.textContent?.trim();
      const acao = item.querySelector(".oraculos-oferta a");
      if (!nome || !acao) continue;
      const correspondentes = encontrarOfertasExatas(ofertas, nome);
      if (correspondentes.length === 1) {
        acao.href = "/meu-potala/atendimentos?" + new URLSearchParams({ atendimento: correspondentes[0].id });
        acao.firstChild.textContent = "Solicitar atendimento";
      } else if (correspondentes.length > 1) {
        acao.href = "atendimentos.html?" + new URLSearchParams({ busca: nome }) + "#catalogo";
        acao.firstChild.textContent = "Comparar ofertas publicadas";
      }
    }
  }
} catch {
  // A Recepção continua acessível quando o catálogo operacional não responder.
}
