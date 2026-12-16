import { montarEscolas, montarPraca } from "./secoes.js";
import { abrirCapitulo } from "../atendimentos/leituras.js";
import { montarIndiceTironi } from "./indices-tironi.js";
import { montarPerguntas } from "../atendimentos/perguntas.js";
import { caminhosDaConsulta, recusaConsulta, termosDoElenco } from "../atendimentos/consulta-elenco.js";
import { astrologias, grupos, lerOraculos, normalizar, tecnicas } from "./acervo.js";
import { montarCirculos, montarOraculos } from "./galerias.js";
import { atualizarCenario, passar, revelarNoLugar, semMovimento } from "./passagens.js";
import { pontuarBloco } from "../home/home-busca.js";
import { buscarInstituto } from "../ux02-institutional-search.js";
import { montarAbertura, montarMenuDeAgua } from "./movimento.js";
import { buscarOfertasPublicas, encontrarOfertasExatas, filtrarOfertas, renderizarOfertas } from "../atendimentos/catalogo-publico.js";

const q = (seletor, raiz = document) => raiz.querySelector(seletor);
const parametros = new URLSearchParams(location.search);
const modoEditor = parametros.has("editor-site");
const ancorasBusca = new Set(["explorar-atendimentos", "cine-busca", "cine-gaveta"]);
const areasRelacionadas = new Set(["atividades", "cursos", "programacao", "profissionais", "blog", "arte-cultura"]);
const categoriasTecnicas = new Set(grupos.values());
const secoes = new Map([...document.querySelectorAll("[data-view]")].map(el => [el.id,el]));
const atalhos = new Map([
  ["orientacao", "recepcao"], ["lista-oraculos", "oraculos"], ["leituras-de-cuidado", "leituras"],
  ["catalogo", "atendimento"], ["saude", "leitura-prevencao"], ["vivemos", "leitura-dores-humanas"],
  ["investigar", "leitura-caminhos-de-cuidado"], ["praca", "caminhos"], ["antes", "recepcao"],
  ["agendar", "atendimento"], ["encerramento", "primeiro-passo"],
  ["explorar-atendimentos", "inicio"], ["repertorio", "referencias-do-repertorio"],
  ["cine-busca", "inicio"], ["cine-gaveta", "inicio"],
]);
const ficha = q("[data-ficha]");
const busca = q("[data-directory]");
const buscaCampo = q("[data-query]",busca);
const buscarPerguntas = montarPerguntas();
let ofertas = [];
let estadoOfertas = "carregando";
let pedindoOfertas;
let itemAberto;
let origemFicha;
let origemBusca;
let tipoBusca = "";
let capitulo;
let consultaBusca = 0;
let indiceInstitucional;
let versaoRota = 0;
let moduloSky;

function construirLink(href,texto,classe) {
  const link = document.createElement("a");
  link.href = href;
  link.textContent = texto;
  if (classe) link.className = classe;
  return link;
}

function atualizarOfertaNaFicha() {
  if (!itemAberto) return;
  const correspondentes = encontrarOfertasExatas(ofertas,itemAberto.nome);
  const rotulo = `Olá! Gostaria de consultar o agendamento de ${itemAberto.nome} no Instituto Potala.`;
  const recepcao = "https://wa.me/5519997766131?" + new URLSearchParams({text:rotulo});
  const botoes = correspondentes.length
    ? correspondentes.map(oferta => construirLink("/meu-potala/atendimentos?" + new URLSearchParams({atendimento:oferta.id}), "Agendar · " + (oferta.modality === "online" ? "online" : "presencial"),"p2-primary"))
    : [construirLink(recepcao,"Pedir agendamento à Recepção ↗","p2-primary")];
  const agenda = q("[data-ficha-agenda]",ficha);
  const focado = agenda.contains(document.activeElement);
  agenda.replaceChildren(...botoes);
  if (focado) botoes[0].focus({preventScroll:true});
}

const catalogo = q("[data-care-catalog]");
const filtroOferta = q("[data-oferta-busca]");
const modalidade = q("[data-oferta-modalidade]");
const profissional = q("[data-oferta-profissional]");
function pintarOfertas() {
  renderizarOfertas(catalogo,filtrarOfertas(ofertas,filtroOferta.value,modalidade.value,profissional.value),estadoOfertas);
}
function obterOfertas() {
  pedindoOfertas ??= buscarOfertasPublicas().then(dados => {
    ofertas = dados;
    estadoOfertas = ofertas.length ? "" : "vazio";
    const nomes = [...new Set(ofertas.flatMap(oferta => oferta.professionals))]
      .sort((a,b) => a.localeCompare(b,"pt-BR"));
    profissional.replaceChildren(new Option("Todos", ""), ...nomes.map(nome => new Option(nome,nome)));
  }).catch(() => {
    estadoOfertas = "indisponivel";
    pedindoOfertas = undefined;
  }).finally(() => {
    pintarOfertas();
    atualizarOfertaNaFicha();
  });
  return pedindoOfertas;
}

function abrirFicha(item, acionador, registrar = true) {
  if (!item) return;
  if (busca.open) busca.close("ficha");
  origemFicha = acionador;
  if (registrar && location.hash !== `#ficha/${item.tipo}/${item.id}`) {
    history.pushState({p2Ficha:true, p2Capitulo:capitulo}, "", `#ficha/${item.tipo}/${item.id}`);
  }
  itemAberto = item;
  const { contexto } = item;
  ficha.toggleAttribute("data-ficha-oracular", Boolean(contexto));
  q("#p2-ficha-titulo",ficha).textContent = item.nome;
  q("[data-ficha-categoria]",ficha).textContent = item.categoria;
  q("[data-ficha-imagem]",ficha).src = item.imagem;
  q("[data-ficha-experiencia]",ficha).textContent = item.experiencia;
  q("[data-ficha-fonte]",ficha).href = item.fonte;
  const resumo = q("[data-ficha-resumo]",ficha);
  const texto = item.resumo || "";
  const limite = texto.match(/^(?:\S+\s+){2,6}\S+/u)?.[0] || texto;
  const marca = document.createElement("mark");
  marca.textContent = limite;
  resumo.replaceChildren(marca,texto.slice(limite.length));
  // O elemento novo toca o Blur Highlight mesmo quando a ficha anterior ainda está aberta.
  resumo.replaceWith(resumo.cloneNode(true));
  q("[data-ficha-contexto]",ficha).hidden = !contexto?.historia;
  const passos = q("[data-ficha-passos]",ficha);
  passos.hidden = !contexto;
  if (contexto) {
    q("[data-ficha-contexto-titulo]",ficha).textContent = contexto.rotulo;
    q("[data-ficha-historia]",ficha).textContent = contexto.historia || "";
    passos.replaceChildren(...contexto.passos.map(texto => {
      const passo = document.createElement("li");
      passo.textContent = texto;
      return passo;
    }));
  }
  const container = q("[data-ficha-leituras]",ficha);
  const leituras = [...item.leituras,...(contexto?.fontes || [])];
  container.hidden = !leituras.length;
  q("[data-ficha-leituras-titulo]",container).textContent = contexto ? "Referências e leituras" : "Para ler antes da sessão";
  q("ul",container).replaceChildren(...leituras.map(([href,titulo]) => {
    const li = document.createElement("li");
    li.append(construirLink(href,titulo));
    return li;
  }));
  atualizarOfertaNaFicha();
  if (!ficha.open) ficha.showModal();
  ficha.scrollTop = 0;
  obterOfertas();
}

function fecharFichaPorRota() {
  if (ficha.open) ficha.close("rota");
}
q("[data-fechar]",ficha).addEventListener("click", () => ficha.close());
ficha.addEventListener("close", () => {
  if (ficha.open) return;
  itemAberto = undefined;
  const voltarFoco = () => {
    if (origemFicha?.isConnected && !origemFicha.closest("[hidden]")) origemFicha.focus({preventScroll:true});
    else q(`[data-view]:not([hidden]) :is(h1,h2)`)?.focus({preventScroll:true});
    origemFicha = undefined;
  };
  if (ficha.returnValue !== "rota" && location.hash.startsWith("#ficha/")) {
    if (history.state?.p2Ficha) {
      window.addEventListener("popstate", () => requestAnimationFrame(voltarFoco),{once:true});
      history.back();
    } else {
      history.replaceState(null,"",`#${capitulo}`);
      voltarFoco();
    }
  } else if (ficha.returnValue !== "rota") voltarFoco();
  ficha.returnValue = "";
});
const visual = q("[data-ficha-visual]",ficha);
visual.addEventListener("pointermove",evento => {
  if (semMovimento() || evento.pointerType === "touch") return;
  const b = visual.getBoundingClientRect();
  visual.style.setProperty("--luz-x",`${100*(evento.clientX-b.left)/b.width}%`);
  visual.style.setProperty("--luz-y",`${100*(evento.clientY-b.top)/b.height}%`);
  visual.style.setProperty("--luz","1");
  visual.style.setProperty("--inclina-x",`${(.5-(evento.clientY-b.top)/b.height)*9}deg`);
  visual.style.setProperty("--inclina-y",`${((evento.clientX-b.left)/b.width-.5)*12}deg`);
});
visual.addEventListener("pointerleave",() => {
  for (const propriedade of ["--luz","--inclina-x","--inclina-y"]) visual.style.removeProperty(propriedade);
});

function resultadoBusca(item) {
  const li = document.createElement("li");
  const btn = document.createElement("button");
  const img = document.createElement("img");
  const nome = document.createElement("strong");
  const familia = document.createElement("small");
  btn.type = "button";
  img.alt = "";
  img.width = img.height = 36;
  img.loading = "lazy";
  img.src = item.imagem;
  nome.textContent = item.nome;
  familia.textContent = item.categoria;
  btn.append(img,nome,familia);
  btn.addEventListener("click",() => abrirFicha(item,origemBusca));
  li.append(btn);
  return li;
}

async function buscarRepertorio() {
  const vez = ++consultaBusca;
  const consulta = buscaCampo.value.trim();
  const exclusao = recusaConsulta(consulta);
  const termos = termosDoElenco(consulta);
  const totalPerguntas = buscarPerguntas(exclusao ? "" : consulta);
  const orientacoes = exclusao
    ? [{ label: "Conversar com a Recepção", href: "#recepcao" }]
    : caminhosDaConsulta(consulta);
  const caminhos = q("[data-query-links]", busca);
  caminhos.replaceChildren(...orientacoes.map(({label,href}) => {
    const item = document.createElement("li");
    const destino = new URL(href,location.href);
    const modo = destino.searchParams.get("modalidade");
    const link = construirLink(modo ? "#atendimento" : href.replace("atendimentos.html#orientacao","#recepcao"),label);
    if (modo) link.dataset.modalidade = modo;
    item.append(link);
    return item;
  }));
  if (termos.length && !exclusao && !tipoBusca) {
    indiceInstitucional ??= fetch(new URL("../home/busca-indice.json", import.meta.url))
      .then(resposta => resposta.ok ? resposta.json() : {})
      .catch(() => ({}));
    indiceInstitucional.then(indice => {
      if (vez !== consultaBusca) return;
      const principais = new Set([...caminhos.querySelectorAll("a")].map(link => link.pathname));
      const adicionais = buscarInstituto(termos.join(" "), indice, 8)
        .filter(item => areasRelacionadas.has(item.id)
          && pontuarBloco(item, termos, indice) >= 3
          && !principais.has(new URL(item.href, location.href).pathname))
        .slice(0, 3);
      for (const { href, title } of adicionais) {
        const item = document.createElement("li");
        item.append(construirLink(href, title));
        caminhos.append(item);
      }
    });
  }
  const incluirOraculos = tipoBusca !== "tecnicas" && tipoBusca !== "astrologias";
  const resultados = q("[data-resultados]",busca);
  let oraculos = [];
  let aviso = "";
  if (incluirOraculos) {
    aviso = " Oráculos temporariamente indisponíveis.";
    oraculos = await lerOraculos().then(itens => { aviso = ""; return itens; }).catch(() => []);
  }
  if (vez !== consultaBusca) return;
  const entradas = [...tecnicas,...astrologias,...oraculos].filter(item => {
    const dados = normalizar(`${item.nome} ${item.categoria} ${item.resumo}`);
    return !exclusao && (!consulta || termos.length > 0)
      && (!tipoBusca || item.tipo === tipoBusca) && termos.every(termo => dados.includes(termo));
  }).sort((a,b) => a.nome.localeCompare(b.nome,"pt-BR"));
  resultados.replaceChildren(...entradas.map(resultadoBusca));
  resultados.scrollTop = 0;
  const status = q("[data-directory-status]",busca);
  status.textContent = (!entradas.length && totalPerguntas ? "Veja as perguntas relacionadas." : entradas.length ? `${entradas.length} ${entradas.length === 1 ? "resultado" : "resultados"}`: "Nenhuma especialidade encontrada.") + aviso;
}
function filtrarRepertorio(tipo) {
  tipoBusca = tipo || "";
  for (const filtro of busca.querySelectorAll("[data-tipo]")) filtro.setAttribute("aria-pressed",String(filtro.dataset.tipo === tipoBusca));
  buscarRepertorio();
}
function abrirBusca(btn, consulta = btn?.dataset.consulta || "") {
  if (busca.open) return;
  origemBusca = btn;
  busca.returnValue = "";
  buscaCampo.value = consulta;
  busca.showModal();
  filtrarRepertorio(btn?.dataset.repertorio);
  revelarNoLugar(q(".p2-directory-inner",busca),"recorte");
}
q("[data-fechar]",busca).addEventListener("click",() => busca.close());
busca.addEventListener("close", () => {
  if (busca.returnValue !== "ficha" && busca.returnValue !== "rota") origemBusca?.focus({preventScroll:true});
  if (busca.returnValue !== "rota" && ancorasBusca.has(location.hash.slice(1))) history.replaceState(null,"",`#${capitulo}`);
});
buscaCampo.addEventListener("input", buscarRepertorio);
busca.addEventListener("click", evento => {
  const filtro = evento.target.closest("[data-tipo]");
  if (filtro) filtrarRepertorio(filtro.dataset.tipo);
});
for (const btn of document.querySelectorAll("[data-repertorio]")) btn.addEventListener("click", () => passar({id:capitulo, efeito:"pixels", atualizar:() => abrirBusca(btn)}).catch(() => abrirBusca(btn)));

const selecionarFamilia = montarCirculos(abrirFicha);
const selecionarIntencao = montarPraca();
montarEscolas(abrirFicha);
const hidratarOraculos = montarOraculos(abrirFicha);

function selecionarCapitulo(id, focar) {
  const secao = secoes.get(id);
  if (!secao) return;
  const mudou = capitulo !== id;
  if (mudou && capitulo === "recepcao") q(".p2-reception-film video").pause();
  capitulo = id;
  document.body.dataset.tema = id;
  for (const el of secoes.values()) el.hidden = !modoEditor && el !== secao;
  for (const link of document.querySelectorAll(".p2-header a[href^='#']")) {
    if (link.hash === "#" + id) link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  }
  atualizarCenario(id);
  if (mudou) {
    window.scrollTo({top:0,behavior:"instant"});
    document.title = id === "inicio" ? "Atendimentos · Instituto Potala" : `${secao.getAttribute("aria-labelledby") === "astrologias-titulo" ? "Céu de Agora" : secao.querySelector("h2").textContent.replace(/[.?]$/,"")} · Instituto Potala`;
  }
  if (secao.hasAttribute("data-capitulo-leitura")) abrirCapitulo(secao);
  if (secao.hasAttribute("data-indice-tironi")) montarIndiceTironi(secao);
  if (id === "oraculos") hidratarOraculos();
  if (id === "astrologias") moduloSky ??= import("../atendimentos/ceu-de-agora.js");
  if (id === "atendimento") { pintarOfertas(); obterOfertas(); }
  const titulo = secao.querySelector("h1,h2");
  titulo.tabIndex = -1;
  if (focar) titulo.focus({preventScroll:true});
}

async function aplicarRota(animar = false, ponto, registrar = "", acionador) {
  const hash = (registrar || location.hash).slice(1) || "inicio";
  const versao = ++versaoRota;
  if (hash.startsWith("ficha/")) {
    const [,tipo,id] = hash.split("/");
    const grupo = tipo === "tecnicas" ? tecnicas : tipo === "astrologias" ? astrologias
      : tipo === "oraculos" ? await lerOraculos().catch(() => []) : [];
    if (versao !== versaoRota) return;
    const item = grupo.find(entrada => entrada.id === id);
    const origem = registrar ? capitulo : history.state?.p2Capitulo;
    const base = secoes.has(origem) ? origem : (secoes.has(tipo) ? tipo : "inicio");
    selecionarCapitulo(base,false);
    if (item) abrirFicha(item, acionador, Boolean(registrar));
    else if (!registrar) history.replaceState(null,"",`#${base}`);
    return;
  }
  if (ancorasBusca.has(hash)) {
    fecharFichaPorRota();
    if (registrar && location.hash !== registrar) history.pushState({p2Capitulo:capitulo},"",registrar);
    if (parametros.has("modalidade") && modalidade.value) selecionarCapitulo("atendimento",false);
    else {
      selecionarCapitulo(capitulo || "inicio",false);
      abrirBusca(q(".p2-search"),parametros.get("busca") || "");
    }
    return;
  }
  const categoria = categoriasTecnicas.has(hash);
  const letra = /^tecnicas-([a-z])$/.exec(hash)?.[1];
  const alvo = letra ? q("#repertorio-por-letra")
    : categoria ? q("#orbita-tecnicas-titulo") : document.getElementById(hash);
  const id = capituloDaAncora(hash) || "inicio";
  fecharFichaPorRota();
  if (busca.open) busca.close("rota");
  const atualizar = () => {
    if (registrar && location.hash !== registrar) history.pushState({p2Capitulo:id},"",registrar);
    selecionarCapitulo(id,animar && !alvo?.closest("[data-praca]"));
    if (id === "caminhos") selecionarIntencao(hash);
    if (categoria) selecionarFamilia(hash,animar && Boolean(registrar));
    if (letra) montarIndiceTironi(secoes.get(id), letra);
    if (hash === "tecnicas") window.scrollTo({top:0,behavior:"instant"});
    if (!alvo || alvo === secoes.get(id) || alvo.closest("[data-praca]")) return;
    if (alvo.hidden && alvo.hasAttribute("data-faq")) {
      const filtroPerguntas = q("[data-faq-busca]");
      filtroPerguntas.value = "";
      q("[data-faq-tema]").value = "";
      filtroPerguntas.dispatchEvent(new Event("input"));
    }
    for (let painel = alvo.closest("details"); painel; painel = painel.parentElement.closest("details")) painel.open = true;
    const rotulo = alvo.matches("details") ? alvo.querySelector("summary") : alvo;
    const rolagemSuave = id === "tecnicas" && Boolean(registrar) && !semMovimento();
    const trecho = categoria ? q("#orbita-tecnicas") : rotulo;
    trecho.scrollIntoView({block:"start",behavior:rolagemSuave ? "smooth" : "instant"});
    if (animar) {
      if (!rotulo.matches("summary")) rotulo.tabIndex = -1;
      rotulo.focus({preventScroll:true});
    }
  };
  if (animar && id !== capitulo) {
    await passar({id,ponto,atualizar}).catch(() => atualizar());
  } else atualizar();
}

function capituloDaAncora(id) {
  return atalhos.get(id) || document.getElementById(id)?.closest("[data-view]")?.id
    || (categoriasTecnicas.has(id) ? "tecnicas" : undefined)
    || (/^tecnicas-[a-z]$/.test(id) ? "referencias-do-repertorio" : undefined);
}

document.addEventListener("click", evento => {
  if (evento.defaultPrevented || evento.button !== 0 || evento.metaKey || evento.ctrlKey || evento.shiftKey || evento.altKey) return;
  const link = evento.target.closest("a[href]");
  if (!link) return;
  if (link.hasAttribute("data-abrir-escola")) {
    const item = astrologias.find(({nome}) => nome === link.dataset.abrirEscola);
    if (item) { evento.preventDefault(); abrirFicha(item,link); }
    return;
  }
  if (link.target || link.pathname !== location.pathname || link.origin !== location.origin) return;
  if (!link.hash.startsWith("#ficha/") && !capituloDaAncora(link.hash.slice(1))) return;
  evento.preventDefault();
  if (link.dataset.modalidade) modalidade.value = link.dataset.modalidade;
  const ponto = evento.detail ? { x: evento.clientX * 100 / innerWidth, y: evento.clientY * 100 / innerHeight } : undefined;
  aplicarRota(true,ponto,link.hash,link);
});
window.addEventListener("popstate", () => aplicarRota(true));
filtroOferta.addEventListener("input",pintarOfertas);
modalidade.addEventListener("change",pintarOfertas);
profissional.addEventListener("change",pintarOfertas);
const modalidadeInicial = parametros.get("modalidade");
if (location.hash === "#catalogo") filtroOferta.value = parametros.get("busca") || "";
if (modoEditor) document.body.setAttribute("data-pausado","");
if (modalidadeInicial === "online" || modalidadeInicial === "presencial") modalidade.value = modalidadeInicial;
const atualizarAbertura = montarAbertura(q("[data-abertura]"), semMovimento);
const atualizarMenuDeAgua = montarMenuDeAgua(q("[data-menu-agua]"));
function atualizarMovimentoDecorativo() {
  atualizarAbertura();
  atualizarMenuDeAgua(!semMovimento());
}
matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", atualizarMovimentoDecorativo);
navigator.connection?.addEventListener("change", atualizarMovimentoDecorativo);
q("[data-pausa-global]").addEventListener("click", evento => {
  const pausado = document.body.toggleAttribute("data-pausado");
  evento.currentTarget.setAttribute("aria-pressed",String(pausado));
  evento.currentTarget.textContent = pausado ? "Retomar movimento" : "Pausar movimento";
  atualizarCenario();
  atualizarMovimentoDecorativo();
});
aplicarRota();
q("#repertorio-em-texto").hidden = true;
atualizarMovimentoDecorativo();
