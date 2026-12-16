import { montarGuiaAstrologias } from "../atendimentos/atlas-astrologias.js";
import { montarRodaAstrologias } from "../atendimentos/roda-astrologias.js";
import { astrologias } from "./acervo.js";

export function montarPraca() {
  const praca = document.querySelector("[data-praca]");
  const menu = praca.querySelector("[data-praca-opcoes]");
  const opcoes = [...menu.querySelectorAll('input[type="radio"]')];
  const cenas = new Map(opcoes.map(opcao => [opcao.value, document.getElementById(opcao.value)]));
  const resultados = praca.querySelector("#p2-praca-resultados");
  const ver = praca.querySelector("[data-praca-ver]");
  const pausa = praca.querySelector("[data-praca-pausa]");

  for (const opcao of opcoes) {
    const imagem = cenas.get(opcao.value).querySelector("img").cloneNode();
    imagem.draggable = false;
    opcao.parentElement.prepend(imagem);
  }

  function selecionar(id) {
    const ativa = opcoes.find(opcao => opcao.value === id) ?? opcoes.find(opcao => opcao.checked) ?? opcoes[0];
    ativa.checked = true;
    for (const [idCena, cena] of cenas) cena.hidden = idCena !== ativa.value;
  }

  ver.addEventListener("click", () => {
    resultados.focus({ preventScroll: true });
    resultados.scrollIntoView({ block: "start" });
  });
  pausa.addEventListener("click", () => {
    const pausada = praca.toggleAttribute("data-orbita-pausada");
    pausa.textContent = pausada ? "Retomar órbita" : "Pausar órbita";
  });
  menu.addEventListener("change", ({ target }) => {
    selecionar(target.value);
    history.replaceState(history.state, "", `#${target.value}`);
  });
  selecionar();
  window.addEventListener("pageshow", () => selecionar(location.hash.slice(1)));
  return selecionar;
}

export function montarEscolas(abrirFicha) {
  const secao = document.getElementById("astrologias");
  const lista = secao.querySelector("#atlas-astrologias-lista");
  const entradas = astrologias.map(escola => {
    const item = document.createElement("li");
    const botao = document.createElement("button");
    const foto = document.createElement("img");
    foto.src = escola.imagem;
    foto.alt = "";
    foto.loading = "lazy";
    foto.width = 64;
    foto.height = 48;
    botao.type = "button";
    botao.append(foto, escola.nome);
    botao.addEventListener("click", () => abrirFicha(escola,botao));
    item.append(botao);
    return { ...escola, item };
  });
  lista.replaceChildren(...entradas.map(({item}) => item));
  montarGuiaAstrologias(secao,new Map(entradas.map(escola => [escola.nome, escola])),abrirFicha);
  const painel = secao.querySelector(".astro-wheel-view");
  function iniciarRoda() {
    if (!painel.open) return;
    montarRodaAstrologias(secao,entradas,abrirFicha).atualizar();
    painel.removeEventListener("toggle",iniciarRoda);
  }
  painel.addEventListener("toggle",iniciarRoda);
}
