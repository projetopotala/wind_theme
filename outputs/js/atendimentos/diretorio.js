import { buscarOfertasPublicas, encontrarOfertasExatas, filtrarOfertas, renderizarOfertas } from "./catalogo-publico.js";
import "./feedback.js";
import { SECTION_RESOURCES, filterSectionResources, normalizeResourceQuery } from "../home/section-resources.js";
import { buscarInstituto } from "../ux02-institutional-search.js";
import { pontuarBloco } from "../home/home-busca.js";
import { caminhosDaConsulta, correspondeAoElenco, fichaOracularDaConsulta, recusaConsulta, termosDoElenco } from "./consulta-elenco.js";
import { conectarConsultas } from "./sincronizar-consultas.js";
import { montarEspecialidades } from "./especialidades.js";
import { montarPerguntas } from "./perguntas.js";

const diretorio = document.querySelector("[data-care-directory]");
const busca = diretorio.querySelector("[data-care-directory-search]");
const campo = busca.querySelector("input");
const categoria = busca.querySelector("[data-care-category]");
const modo = busca.querySelector("[data-care-mode]");
const profissional = busca.querySelector("[data-care-professional]");
const limpar = busca.querySelector("[data-care-reset]");
const abertura = document.querySelector('[data-resource-hero="atendimentos"]');
const catalogo = document.querySelector("[data-care-catalog]");
const orientacao = busca.querySelector("[data-care-directory-links]");
const relacionadosRaiz = busca.querySelector("[data-care-related]");
const AREAS_RELACIONADAS = new Set(["profissionais", "cursos", "atividades", "programacao", "blog"]);
const endereco = new URLSearchParams(window.location.search);
const status = busca.querySelector("[data-care-directory-status]");
const buscarPerguntas = montarPerguntas();
const secoes = Array.from(diretorio.querySelectorAll(".care-diretorio-grade section"), (secao) => {
  const listas = Array.from(secao.querySelectorAll(".care-elenco-lista"), (lista) => ({
    grupo: lista.closest(".care-tecnicas-grupo"),
    abertoSemFiltro: false,
    itens: Array.from(lista.children, (item) => ({
      item,
      texto: normalizeResourceQuery(item.textContent),
    })),
  }));
  return { id: secao.id, secao, listas, itens: listas.flatMap(({ itens }) => itens) };
});
const fichasOraculares = Array.from(diretorio.querySelectorAll("#lista-oraculos .care-elenco-lista a"), (link) => ({ nome: link.textContent, href: link.getAttribute("href") }));
const especialidades = montarEspecialidades(diretorio, secoes);
let ofertas = [];
let estado = "carregando";
let indiceInstitucional = {};
let filtroAnterior = "";
campo.value = endereco.get("busca") || "";
const modoInicial = endereco.get("modalidade");

function atualizar() {
  const consulta = campo.value;
  const termos = termosDoElenco(consulta);
  const recusando = recusaConsulta(consulta);
  const totalPerguntas = buscarPerguntas(recusando ? "" : consulta);
  const orientacaoSemTermo = Boolean(consulta.trim() && !termos.length);
  const destinoExterno = caminhosDaConsulta(consulta).some(({ href }) => /^(atividades|cursos|especialistas|recepcao)\.html/.test(href));
  const semOfertaDeAtendimento = caminhosDaConsulta(consulta).some(({ href }) => /^(atividades|cursos|recepcao)\.html/.test(href));
  const categoriaEscolhida = categoria.value;
  const filtrandoOfertas = Boolean(modo.value || profissional.value);
  const filtroAtual = consulta.trim() || filtrandoOfertas
    ? JSON.stringify([consulta.trim(), modo.value, profissional.value, categoriaEscolhida])
    : "";
  const filtroMudou = filtroAtual !== filtroAnterior;
  const ofertasDaCategoria = categoriaEscolhida ? ofertas.filter((oferta) => {
    const secao = secoes.find(({ id }) => id === categoriaEscolhida);
    const nome = normalizeResourceQuery(oferta.service);
    return secao?.itens.some(({ texto }) => texto === nome);
  }) : ofertas;
  const encontradas = recusando || semOfertaDeAtendimento || orientacaoSemTermo && !modo.value && !profissional.value ? []
    : filtrarOfertas(ofertasDaCategoria, termos.join(" "), modo.value, profissional.value);
  const nomesDasOfertas = new Set(encontradas.map((oferta) => normalizeResourceQuery(oferta.service)));
  let total = 0;
  for (const { id, secao, listas } of secoes) {
    const foraDaCategoria = Boolean(categoriaEscolhida && id !== categoriaEscolhida);
    let visiveis = 0;
    for (const lista of listas) {
      const { grupo, itens } = lista;
      let visiveisNaLista = 0;
      for (const { item, texto } of itens) {
        item.hidden = recusando || orientacaoSemTermo || destinoExterno || foraDaCategoria
          || Boolean(consulta.trim() && !correspondeAoElenco(texto, termos))
          || (filtrandoOfertas && !nomesDasOfertas.has(texto));
        if (!item.hidden) visiveisNaLista += 1;
      }
      visiveis += visiveisNaLista;
      if (!grupo) continue;

      const estavaOculto = grupo.hidden;
      grupo.hidden = visiveisNaLista === 0;
      if (filtroMudou && !filtroAnterior) lista.abertoSemFiltro = grupo.open;
      if (!filtroAtual && filtroMudou) grupo.open = lista.abertoSemFiltro;
      if (filtroAtual && !grupo.hidden && (filtroMudou || estavaOculto)) grupo.open = true;
    }
    secao.hidden = visiveis === 0;
    total += visiveis;
  }
  if (filtroAtual && filtroMudou) {
    const familia = diretorio.querySelector(".care-tecnicas-grupo:not([hidden])");
    if (familia) familia.closest(".familias-indice").open = true;
  }
  filtroAnterior = filtroAtual;
  const fichaOracular = fichaOracularDaConsulta(consulta, fichasOraculares);
  const relacionados = recusando ? [{ label: "Conversar com a Recepção", href: "recepcao.html#fale-conosco" }]
    : consulta.trim() ? [...(fichaOracular ? [{ label: `Conhecer ${fichaOracular.nome}`, href: fichaOracular.href }] : []), ...caminhosDaConsulta(consulta), ...filterSectionResources(SECTION_RESOURCES.atendimentos.resources, consulta)]
      .filter((caminho, indice, caminhos) => caminhos.findIndex((outro) => outro.href === caminho.href) === indice).slice(0, 4)
    : [];
  if (orientacaoSemTermo && !caminhosDaConsulta(consulta).length) relacionados.splice(0, relacionados.length, { label: "Conversar com a Recepção", href: "recepcao.html#fale-conosco" });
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
  status.textContent = totalPerguntas && !total ? "Há perguntas que podem ajudar com sua busca."
    : recusando ? "A busca não interpreta preferências de exclusão. Converse com a Recepção para encontrar um caminho adequado."
    : orientacaoSemTermo && caminhosDaConsulta(consulta).length === 0 ? "Digite o nome de uma prática ou percorra o elenco completo ao limpar a pesquisa. Se preferir, converse com a Recepção."
    : orientacaoSemTermo || destinoExterno ? "Explore o caminho indicado. O elenco completo permanece disponível ao limpar a pesquisa."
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
  especialidades?.atualizar(ofertas, Boolean(consulta.trim() || filtrandoOfertas));
}

busca.hidden = false;
const aplicarConsulta = conectarConsultas({ abertura, campo, atualizar });
const buscaDaAbertura = abertura?.querySelector("[data-resource-hero-search]");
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
  categoria.value = modo.value = profissional.value = "";
  aplicarConsulta("", "diretorio");
  campo.focus();
});
if (campo.value) abertura?.dispatchEvent(new CustomEvent("resource-hero:set-query", { detail: { query: campo.value } }));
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
