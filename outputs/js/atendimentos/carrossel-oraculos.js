const ANGULO = 24 * Math.PI / 180;
const CARTOES_LATERAIS = 3;
const modulo = (valor, tamanho) => ((valor % tamanho) + tamanho) % tamanho;
const limitar = (valor, min, max) => Math.max(min, Math.min(max, valor));

// A geometria do cilindro segue a referência do Circular Carousel, em CSS 3D.
export function montarCarrossel(raiz, abrirFicha, aoSelecionar) {
  const palco = raiz.querySelector("[data-care-carousel-stage]");
  const titulo = raiz.querySelector("[data-care-carousel-title]");
  const contador = raiz.querySelector("[data-care-carousel-position]");
  const abrir = raiz.querySelector("[data-care-carousel-open]");
  const rotacao = raiz.querySelector("[data-care-carousel-play]");
  const navegacao = [...raiz.querySelectorAll("[data-care-carousel-step]")];
  const anuncio = raiz.querySelector("[data-care-carousel-status]");
  const movimentoReduzido = matchMedia("(prefers-reduced-motion: reduce)");
  const cartoesAtivos = new Set();
  let itens = [];
  let atual;
  let posicaoAnunciada = "";
  let posicao = 0;
  let largura = 220;
  let raio = 590;
  let transicao;
  let arrasto;
  let ignorarCliqueAte = 0;
  let quadro = 0;
  let ultimoQuadro = 0;
  let emExibicao = false;
  let pausado = true;
  let sobreCarrossel = false;
  let comFoco = false;
  let comFichaAberta = false;

  function cartaoDe(item) {
    if (!item.cartao) {
      const cartao = document.createElement("div");
      const imagem = document.createElement("img");
      cartao.className = "care-orbit__card";
      cartao.setAttribute("aria-hidden", "true");
      imagem.src = item.imagem;
      imagem.alt = "";
      imagem.draggable = false;
      imagem.decoding = "async";
      cartao.append(imagem);
      item.cartao = cartao;
    }
    return item.cartao;
  }

  function pintar() {
    if (!itens.length) return;
    const centro = Math.round(posicao);
    const indice = modulo(centro, itens.length);
    if (atual !== itens[indice]) {
      atual = itens[indice];
      aoSelecionar?.(atual);
      titulo.textContent = atual.nome;
      abrir.setAttribute("aria-label", `Ver detalhes de ${atual.nome}`);
    }
    const numeracao = `${indice + 1} / ${itens.length}`;
    if (posicaoAnunciada !== numeracao) {
      posicaoAnunciada = numeracao;
      contador.textContent = numeracao;
    }

    const visiveis = new Set();
    const limite = Math.min(CARTOES_LATERAIS * 2 + 1, itens.length);
    const inicio = centro - Math.floor((limite - 1) / 2);
    for (let i = inicio; i < inicio + limite; i += 1) {
      const cartao = cartaoDe(itens[modulo(i, itens.length)]);
      const angulo = (i - posicao) * ANGULO;
      const distancia = Math.abs(i - posicao);
      const x = Math.sin(angulo) * raio;
      const z = (Math.cos(angulo) - 1) * raio;
      cartao.dataset.posicao = i;
      cartao.style.transform = `translate3d(${x.toFixed(2)}px, 0, ${z.toFixed(2)}px) rotateY(${angulo.toFixed(4)}rad) rotateZ(-5deg) scaleX(var(--care-orbit-stretch, 1))`;
      cartao.style.zIndex = Math.round(60 - distancia * 10);
      cartao.style.setProperty("--care-orbit-shade", Math.min(0.58, distancia * 0.19));
      cartao.style.opacity = limitar((3.45 - distancia) / 0.75, 0, 1);
      if (!cartoesAtivos.has(cartao)) {
        palco.append(cartao);
        cartoesAtivos.add(cartao);
      }
      visiveis.add(cartao);
    }
    for (const cartao of cartoesAtivos) {
      if (visiveis.has(cartao)) continue;
      cartao.remove();
      cartoesAtivos.delete(cartao);
    }
  }

  function girando() {
    return !movimentoReduzido.matches && !pausado && !sobreCarrossel && !comFoco && !comFichaAberta && !arrasto;
  }

  function animar(instante) {
    quadro = 0;
    if (transicao) {
      const progresso = limitar((instante - transicao.inicio) / 420, 0, 1);
      posicao = transicao.de + (transicao.ate - transicao.de) * (1 - (1 - progresso) ** 3);
      if (progresso === 1) transicao = undefined;
    } else if (ultimoQuadro && girando()) {
      posicao += (Math.min(instante - ultimoQuadro, 40) * 0.014) / (largura + 25);
    }
    ultimoQuadro = instante;
    pintar();
    agendarQuadro();
  }

  function agendarQuadro() {
    if (!emExibicao || document.hidden || itens.length < 2 || (!transicao && !girando())) {
      cancelAnimationFrame(quadro);
      quadro = ultimoQuadro = 0;
      return;
    }
    if (!quadro) quadro = requestAnimationFrame(animar);
  }

  function mover(ate) {
    if (itens.length < 2) return;
    if (movimentoReduzido.matches || !emExibicao) {
      transicao = undefined;
      posicao = ate;
      pintar();
    } else {
      transicao = { de: posicao, ate, inicio: performance.now() };
    }
    const indice = modulo(ate, itens.length);
    anuncio.textContent = `${itens[indice].nome}, ${indice + 1} de ${itens.length}`;
    agendarQuadro();
  }

  function avancar(passo) {
    mover((transicao?.ate ?? Math.round(posicao)) + passo);
  }

  function selecionar(centro = transicao?.ate ?? Math.round(posicao)) {
    const item = itens[modulo(centro, itens.length)];
    if (!item) return;
    transicao = undefined;
    posicao = centro;
    pintar();
    abrirFicha(item, abrir, item.cartao);
  }

  function atualizarRotacao() {
    const rotacaoDesligada = pausado || movimentoReduzido.matches;
    rotacao.dataset.pausado = String(rotacaoDesligada);
    rotacao.hidden = movimentoReduzido.matches;
    const rotulo = rotacaoDesligada ? "Retomar rotação" : "Pausar rotação";
    rotacao.setAttribute("aria-label", rotulo);
    rotacao.title = rotulo;
    agendarQuadro();
  }

  function medir() {
    if (!palco.clientWidth) return;
    largura = limitar(palco.clientWidth * 0.45, 108, 220);
    raio = (largura + 25) / (2 * Math.sin(ANGULO / 2));
    palco.style.setProperty("--care-orbit-card", `${largura}px`);
    pintar();
  }

  new ResizeObserver(medir).observe(palco);
  new IntersectionObserver((entradas) => {
    const entrada = entradas.at(-1);
    emExibicao = entrada.isIntersecting;
    if (emExibicao) raiz.classList.add("care-orbit--visible");
    agendarQuadro();
  }, { threshold: 0.15 }).observe(palco);

  for (const botao of navegacao) botao.addEventListener("click", () => avancar(Number(botao.dataset.careCarouselStep)));
  abrir.addEventListener("click", () => selecionar());
  rotacao.addEventListener("click", () => {
    pausado = !pausado;
    atualizarRotacao();
  });
  movimentoReduzido.addEventListener("change", () => {
    if (movimentoReduzido.matches && itens.length > 1) mover(transicao?.ate ?? Math.round(posicao));
    atualizarRotacao();
  });
  document.addEventListener("visibilitychange", agendarQuadro);
  raiz.addEventListener("pointerenter", (evento) => {
    sobreCarrossel = evento.pointerType === "mouse";
    agendarQuadro();
  });
  raiz.addEventListener("pointerleave", () => { sobreCarrossel = false; agendarQuadro(); });
  raiz.addEventListener("focusin", () => { comFoco = true; agendarQuadro(); });
  raiz.addEventListener("focusout", (evento) => {
    comFoco = raiz.contains(evento.relatedTarget);
    agendarQuadro();
  });
  raiz.addEventListener("keydown", (evento) => {
    if (evento.key !== "ArrowLeft" && evento.key !== "ArrowRight") return;
    evento.preventDefault();
    avancar(evento.key === "ArrowRight" ? 1 : -1);
  });

  palco.addEventListener("pointerdown", (evento) => {
    if (!evento.isPrimary || evento.button !== 0 || itens.length < 2) return;
    transicao = undefined;
    arrasto = { id: evento.pointerId, x: evento.clientX, anterior: evento.clientX, instante: evento.timeStamp, posicao, velocidade: 0, moveu: false };
    agendarQuadro();
  });
  palco.addEventListener("pointermove", (evento) => {
    if (!movimentoReduzido.matches && evento.pointerType === "mouse") {
      const limites = palco.getBoundingClientRect();
      const x = (evento.clientX - limites.left) / limites.width - .5;
      const y = (evento.clientY - limites.top) / limites.height - .5;
      palco.style.setProperty("--care-orbit-perspective", `${50 - x * 5.4}% ${50 - y * 3.6}%`);
    }
    if (arrasto?.id !== evento.pointerId) return;
    const deslocamento = evento.clientX - arrasto.x;
    if (!arrasto.moveu && Math.abs(deslocamento) < 6) return;
    if (!arrasto.moveu) palco.setPointerCapture(evento.pointerId);
    arrasto.moveu = true;
    const dt = Math.max(evento.timeStamp - arrasto.instante, 1);
    arrasto.velocidade = limitar((arrasto.anterior - evento.clientX) / dt, -2, 2);
    arrasto.anterior = evento.clientX;
    arrasto.instante = evento.timeStamp;
    posicao = arrasto.posicao - deslocamento / (largura + 25);
    if (!movimentoReduzido.matches) {
      const esticar = 1 + Math.min(1, Math.abs(arrasto.velocidade) / 0.42) * 0.06;
      palco.style.setProperty("--care-orbit-stretch", esticar);
    }
    palco.classList.add("care-orbit__stage--dragging");
    pintar();
  });

  function encerrarArrasto(evento) {
    if (arrasto?.id !== evento.pointerId) return;
    const { moveu, velocidade, instante } = arrasto;
    arrasto = undefined;
    palco.classList.remove("care-orbit__stage--dragging");
    palco.style.removeProperty("--care-orbit-stretch");
    if (!moveu) { agendarQuadro(); return; }
    ignorarCliqueAte = performance.now() + 350;
    const impulso = evento.type === "pointerup" && evento.timeStamp - instante < 110 ? velocidade * 100 / (largura + 25) : 0;
    mover(Math.round(posicao + impulso));
  }

  window.addEventListener("pointerup", encerrarArrasto);
  palco.addEventListener("pointerleave", () => palco.style.removeProperty("--care-orbit-perspective"));
  palco.addEventListener("pointercancel", encerrarArrasto);
  palco.addEventListener("lostpointercapture", encerrarArrasto);
  palco.addEventListener("click", (evento) => {
    const cartao = evento.target.closest(".care-orbit__card");
    if (!cartao || performance.now() < ignorarCliqueAte) return;
    const destino = Number(cartao.dataset.posicao);
    if (destino === Math.round(posicao)) selecionar(destino);
    else mover(destino);
  });

  return {
    focar(id) {
      const indice = itens.findIndex(item => item.id === id);
      if (indice < 0) return;
      transicao = undefined;
      posicao = indice;
      pintar();
    },
    atualizar(visiveis) {
      if (visiveis.length === itens.length && visiveis.every((item, i) => item === itens[i])) return;
      const indiceAtual = visiveis.indexOf(atual);
      itens = visiveis;
      transicao = undefined;
      posicao = Math.max(0, indiceAtual);
      anuncio.textContent = "";
      raiz.hidden = itens.length === 0;
      raiz.classList.toggle("care-orbit--single", itens.length === 1);
      for (const botao of navegacao) botao.disabled = itens.length < 2;
      if (itens.length) medir();
      atualizarRotacao();
    },
    aoAbrirFicha(aberta) {
      comFichaAberta = aberta;
      agendarQuadro();
    },
  };
}
