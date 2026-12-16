import { revelarElemento } from "./movimento.js";
const espiral = document.querySelector("[data-care-spiral]");
const palco = espiral.querySelector("[data-care-spiral-stage]");
const controleRotacao = espiral.querySelector("[data-care-spiral-play]");
const anuncio = espiral.querySelector("[data-care-spiral-status]");
const lista = espiral.parentElement.querySelector(".care-tecnicas-grupos");
const movimentoReduzido = matchMedia("(prefers-reduced-motion: reduce)");
const ciclar = (valor, total) => ((valor % total) + total) % total;
const limitar = (valor, minimo, maximo) => Math.min(maximo, Math.max(minimo, valor));
const categorias = Array.from(lista.querySelectorAll(".care-tecnicas-grupo"), (grupo, indice) => {
  const resumo = grupo.querySelector("summary");
  const titulo = resumo.querySelector("span");
  const imagem = resumo.querySelector("img").cloneNode();
  const cartao = document.createElement("button");
  cartao.type = "button";
  cartao.className = "care-spiral__card";
  cartao.setAttribute("aria-controls", grupo.id);
  cartao.setAttribute("aria-expanded", String(grupo.open));
  imagem.draggable = false;
  cartao.append(imagem, titulo.cloneNode(true));
  palco.append(cartao);

  cartao.addEventListener("click", () => {
    centralizar(indice);
    lista.closest(".familias-indice").open = true;
    grupo.open = true;
    resumo.focus({ preventScroll: true });
    resumo.scrollIntoView({ block: "nearest", behavior: "instant" });
  });
  resumo.addEventListener("click", () => centralizar(indice));
  grupo.addEventListener("toggle", () => cartao.setAttribute("aria-expanded", String(grupo.open)));
  return { grupo, cartao, nome: titulo.textContent };
});

let posicao = 0;
let destino = 0;
let raio = 0;
let passo = 0;
let quadro = 0;
let ultimoInstante = 0;
let arrasto;
let suprimirClique = false;
let noQuadro = false;
let pausado = false;
let sobPonteiro = false;

const foco = document.querySelector("[data-family-focus]");
const imagemFamilia = foco.querySelector("[data-family-image]");
const tituloFamilia = foco.querySelector("[data-family-title]");
const exemplos = foco.querySelector("[data-family-examples]");
const ligacoesFamilia = foco.querySelector("[data-family-links]");
const pontes = {
  "categoria-massagens": [["atividades.html", "Aulas e práticas corporais"], ["especialistas.html", "Profissionais"]],
  "categoria-movimento": [["atividades.html", "Aulas de movimento"], ["especialistas.html", "Profissionais"]],
  "categoria-escuta": [["especialistas.html", "Quem escuta no Instituto"], ["recepcao.html#fale-conosco", "Falar com a Recepção"]],
  "categoria-medicina-chinesa": [["especialistas.html", "Profissionais"], ["blog.html", "Textos do Instituto"]],
  "categoria-florais": [["especialistas.html", "Profissionais"], ["recepcao.html#fale-conosco", "Perguntar à Recepção"]],
  "categoria-reiki": [["especialistas.html", "Profissionais"], ["atividades.html", "Práticas e atividades"]],
  "categoria-radiestesia": [["#lista-oraculos", "Território dos oráculos"], ["especialistas.html", "Profissionais"]],
  "categoria-espirituais": [["recepcao.html#fale-conosco", "Orientação da Recepção"], ["especialistas.html", "Profissionais"]],
  "categoria-leituras": [["#lista-oraculos", "Oráculos"], ["#astrologias", "Astrologias"]],
};
let familiaEmFoco = -1;
foco.querySelector("button").addEventListener("click", () => categorias[familiaEmFoco].cartao.click());
function pintar() {
  const total = categorias.length;
  const central = ciclar(Math.round(posicao), total);
  if (familiaEmFoco !== central) {
    familiaEmFoco = central;
    const {grupo, nome} = categorias[central];
    tituloFamilia.textContent = nome;
    const arte = grupo.querySelector("summary img")?.getAttribute("src");
    const anterior = foco.querySelector("[data-family-prev]");
    if (arte && imagemFamilia.getAttribute("src") && imagemFamilia.getAttribute("src") !== arte) {
      anterior.src = imagemFamilia.currentSrc || imagemFamilia.src;
      anterior.hidden = false;
      imagemFamilia.src = arte;
    } else if (arte && imagemFamilia.getAttribute("src") !== arte) {
      imagemFamilia.src = arte;
    }
    const nova = document.querySelector("[data-cena-nova]");
    const base = document.querySelector("[data-cena-base]");
    if (arte && nova && nova.getAttribute("src") !== arte) {
      if (base && nova.getAttribute("src")) base.src = nova.currentSrc || nova.src;
      nova.style.opacity = "0";
      nova.src = arte;
      requestAnimationFrame(() => { nova.style.opacity = "1"; });
    }
    exemplos.textContent = [...grupo.querySelectorAll("li")].slice(0, 3)
      .map(item => (item.querySelector(".care-elenco-detalhe") || item).textContent.trim()).join(" · ");
    const ponte = pontes[grupo.id] || pontes["categoria-escuta"];
    document.dispatchEvent(new CustomEvent("cine-contexto", { detail: { texto: nome, href: ponte[0][0], rotulo: ponte[0][1] } }));
    ligacoesFamilia.replaceChildren(...ponte.map(([href, texto]) => {
      const link = document.createElement("a");
      link.href = href;
      link.textContent = texto;
      return link;
    }));
    if (!movimentoReduzido.matches) {
      foco.classList.add("cine-trocando");
      setTimeout(() => foco.classList.remove("cine-trocando"), 420);
    }
    revelarElemento(tituloFamilia, 10);
    revelarElemento(exemplos, 6);
  }
  // Hélice contínua, com projeção 3D feita pela perspectiva do palco.
  categorias.forEach(({ cartao }, indice) => {
    const distancia = ciclar(indice - posicao + total / 2, total) - total / 2;
    const angulo = distancia * Math.PI / 3.25;
    const x = Math.sin(angulo) * raio;
    const y = distancia * passo;
    const z = (Math.cos(angulo) - 1) * raio;
    const opacidade = limitar((3 - Math.abs(distancia)) / 1.55, 0, 1);
    cartao.style.transform = `translate(-50%, -50%) translate3d(${x}px, ${y}px, ${z}px) rotate(-7deg)`;
    cartao.style.opacity = opacidade;
    cartao.style.visibility = opacidade > 0.18 ? "visible" : "hidden";
    cartao.style.zIndex = Math.round(100 - Math.abs(distancia) * 20);
    cartao.tabIndex = indice === central ? 0 : -1;
  });
}

function rotacaoAtiva() {
  return !pausado && !movimentoReduzido.matches && !sobPonteiro && !arrasto
    && !espiral.contains(document.activeElement) && !foco.contains(document.activeElement) && !foco.matches(":hover");
}

function agendar() {
  const emMovimento = Math.abs(destino - posicao) > .002;
  if (espiral.hidden || !noQuadro || document.hidden || (!emMovimento && !rotacaoAtiva())) {
    cancelAnimationFrame(quadro);
    quadro = ultimoInstante = 0;
    return;
  }
  if (!quadro) quadro = requestAnimationFrame(animar);
}

function animar(instante) {
  quadro = 0;
  const intervalo = Math.min(instante - (ultimoInstante || instante), 48);
  ultimoInstante = instante;
  if (rotacaoAtiva()) destino += intervalo / 5700;
  const diferenca = destino - posicao;
  posicao = Math.abs(diferenca) <= .005 ? destino : posicao + diferenca * (1 - Math.exp(-intervalo / 80));
  pintar();
  agendar();
}

function mover(ate) {
  destino = ate;
  if (movimentoReduzido.matches || !noQuadro) {
    posicao = destino;
    pintar();
  }
  agendar();
}

function centralizar(indice) {
  const total = categorias.length;
  const maisProximo = Math.round(posicao);
  const deslocamento = ciclar(indice - maisProximo + Math.floor(total / 2), total) - Math.floor(total / 2);
  mover(maisProximo + deslocamento);
}

document.addEventListener("praca:familia", evento => {
  const indice = categorias.findIndex(({grupo}) => grupo.id === evento.detail);
  if (indice < 0) return;
  pausado = true;
  centralizar(indice);
  atualizarControle();
});

function anunciarDestino() {
  const indice = ciclar(Math.round(destino), categorias.length);
  anuncio.textContent = categorias[indice].nome;
}

for (const botao of espiral.querySelectorAll("[data-care-spiral-step]")) {
  botao.addEventListener("click", () => {
    mover(Math.round(destino) + Number(botao.dataset.careSpiralStep));
    anunciarDestino();
  });
}

function atualizarControle() {
  controleRotacao.hidden = movimentoReduzido.matches;
  controleRotacao.dataset.pausado = String(pausado);
  const rotulo = pausado ? "Retomar rotação" : "Pausar rotação";
  controleRotacao.setAttribute("aria-label", rotulo);
  controleRotacao.title = rotulo;
  if (movimentoReduzido.matches) mover(Math.round(destino));
  agendar();
}

controleRotacao.addEventListener("click", () => {
  pausado = !pausado;
  atualizarControle();
});
movimentoReduzido.addEventListener("change", atualizarControle);
document.addEventListener("visibilitychange", agendar);
for (const evento of ["focusin","focusout","pointerenter","pointerleave"]) foco.addEventListener(evento, () => queueMicrotask(agendar));
espiral.addEventListener("focusin", agendar);
espiral.addEventListener("focusout", () => queueMicrotask(agendar));
espiral.addEventListener("pointerenter", (evento) => {
  sobPonteiro = evento.pointerType === "mouse";
  agendar();
});
espiral.addEventListener("pointerleave", () => {
  sobPonteiro = false;
  agendar();
});

palco.addEventListener("pointerdown", (evento) => {
  if (!evento.isPrimary || evento.button !== 0) return;
  suprimirClique = false;
  arrasto = { ponteiro: evento.pointerId, x: evento.clientX, y: evento.clientY, inicio: posicao };
  mover(posicao);
});
palco.addEventListener("pointermove", (evento) => {
  if (arrasto?.ponteiro !== evento.pointerId) return;
  const dx = evento.clientX - arrasto.x;
  const dy = evento.clientY - arrasto.y;
  if (!arrasto.eixo) {
    const vertical = evento.pointerType !== "touch" && Math.abs(dy) > Math.abs(dx);
    if (Math.abs(vertical ? dy : dx) < 7) return;
    arrasto.eixo = vertical ? "y" : "x";
    palco.setPointerCapture(evento.pointerId);
    palco.classList.add("care-spiral__stage--dragging");
  }
  const deslocamento = arrasto.eixo === "y" ? dy : dx;
  const alvo = arrasto.inicio - deslocamento / Math.max(passo, 48);
  mover(movimentoReduzido.matches ? Math.round(alvo) : alvo);
});

function encerrarArrasto(evento) {
  if (arrasto?.ponteiro !== evento.pointerId) return;
  suprimirClique = Boolean(arrasto.eixo);
  arrasto = undefined;
  palco.classList.remove("care-spiral__stage--dragging");
  if (suprimirClique) {
    mover(Math.round(destino));
    anunciarDestino();
  }
  agendar();
}

palco.addEventListener("pointercancel", encerrarArrasto);
palco.addEventListener("lostpointercapture", (evento) => {
  if (evento.target === palco) encerrarArrasto(evento);
});
window.addEventListener("pointerup", encerrarArrasto);
palco.addEventListener("click", (evento) => {
  if (!suprimirClique || !evento.detail) return;
  evento.stopPropagation();
  suprimirClique = false;
}, true);

function sincronizarFiltros() {
  espiral.hidden = categorias.some(({ grupo }) => grupo.hidden);
  foco.hidden = espiral.hidden;
  agendar();
}

new MutationObserver(sincronizarFiltros).observe(lista, {
  subtree: true,
  attributes: true,
  attributeFilter: ["hidden"],
});
new ResizeObserver(([{ contentRect }]) => {
  raio = Math.min(contentRect.width * .32, 186);
  passo = Math.min(contentRect.height * .22, 99);
  pintar();
}).observe(palco);
new IntersectionObserver(([entrada]) => {
  noQuadro = entrada.isIntersecting;
  agendar();
}).observe(palco);

sincronizarFiltros();
atualizarControle();
pintar();
