const ANGULO = 8 * Math.PI / 180;
const limitar = (valor, min, max) => Math.min(max, Math.max(min, valor));

export function montarRodaAstrologias(secao, entradas, abrirFicha) {
  const raiz = secao.querySelector("[data-care-astro-wheel]");
  const palco = raiz.querySelector("[data-astro-stage]");
  const titulo = raiz.querySelector("[data-astro-title]");
  const resumo = raiz.querySelector("[data-astro-summary]");
  const abrir = raiz.querySelector("[data-astro-open]");
  const contador = raiz.querySelector("[data-astro-position]");
  const anterior = raiz.querySelector('[data-astro-step="-1"]');
  const proxima = raiz.querySelector('[data-astro-step="1"]');
  const lista = secao.querySelector("#care-astro-list");
  const alternarLista = secao.querySelector("[data-astro-list]");
  const movimentoReduzido = matchMedia("(prefers-reduced-motion: reduce)");
  const opcoes = entradas.map((entrada, indice) => {
    const elemento = document.createElement("div");
    elemento.className = "care-astro-wheel__option";
    elemento.id = `care-astro-option-${indice + 1}`;
    elemento.setAttribute("role", "option");
    elemento.setAttribute("aria-selected", "false");
    elemento.textContent = entrada.nome;
    return { entrada, elemento };
  });
  let visiveis = [];
  let atual;
  let passo = 80;
  let posicao = 0;
  let destino = 0;
  let quadro = 0;
  let ultimoInstante = 0;
  let fimDaRolagem = 0;
  let arrasto;
  let suprimirClique = false;
  let listaAberta = false;

  // Afastamento, inclinação e desfoque seguem a distância ao centro da roda.
  function pintar() {
    const raio = passo / ANGULO;
    for (const [indice, { elemento }] of visiveis.entries()) {
      const deslocamento = indice - posicao;
      const distancia = Math.abs(deslocamento);
      const naCurva = distancia < 4.25;
      elemento.classList.toggle("care-astro-wheel__option--fora", !naCurva);
      if (!naCurva) continue;
      const angulo = deslocamento * ANGULO;
      const x = -raio * (1 - Math.cos(angulo)) * 1.35;
      const y = raio * Math.sin(angulo);
      elemento.style.transform = `translate(${x.toFixed(1)}px, calc(${y.toFixed(1)}px - 50%)) rotate(${angulo.toFixed(4)}rad)`;
      elemento.style.setProperty("--astro-opacity", Math.max(0, 1 - distancia * .24).toFixed(3));
      elemento.style.setProperty("--astro-blur", `${(distancia * .58).toFixed(2)}px`);
    }
  }

  function animar(instante) {
    const intervalo = Math.min(instante - ultimoInstante, 48);
    const diferenca = destino - posicao;
    ultimoInstante = instante;
    posicao = Math.abs(diferenca) < .008 ? destino : posicao + diferenca * (1 - Math.exp(-intervalo / 75));
    pintar();
    quadro = posicao === destino ? 0 : requestAnimationFrame(animar);
  }

  function apontar(indice, imediato = false) {
    if (!visiveis.length) return;
    destino = limitar(indice, 0, visiveis.length - 1);
    const selecionado = Math.round(destino);
    const opcao = visiveis[selecionado];
    if (atual !== opcao) {
      atual?.elemento.setAttribute("aria-selected", "false");
      atual = opcao;
      opcao.elemento.setAttribute("aria-selected", "true");
      palco.setAttribute("aria-activedescendant", opcao.elemento.id);
      titulo.textContent = opcao.entrada.nome;
      resumo.textContent = opcao.entrada.resumo || opcao.entrada.experiencia;
      abrir.setAttribute("aria-label", `Ver detalhes de ${opcao.entrada.nome}`);
    }
    const numeracao = `${selecionado + 1} / ${visiveis.length}`;
    if (contador.textContent !== numeracao) contador.textContent = numeracao;
    anterior.disabled = selecionado === 0;
    proxima.disabled = selecionado === visiveis.length - 1;

    if (imediato || movimentoReduzido.matches) {
      cancelAnimationFrame(quadro);
      quadro = 0;
      posicao = movimentoReduzido.matches ? selecionado : destino;
      pintar();
    } else if (!quadro && posicao !== destino) {
      ultimoInstante = performance.now();
      quadro = requestAnimationFrame(animar);
    }
  }

  function avancar(sentido) {
    apontar(Math.round(destino) + sentido);
  }

  function abrirAtual(acionador) {
    if (atual) abrirFicha(atual.entrada, acionador);
  }

  anterior.addEventListener("click", () => avancar(-1));
  proxima.addEventListener("click", () => avancar(1));
  abrir.addEventListener("click", () => abrirAtual(abrir));
  palco.addEventListener("keydown", (evento) => {
    switch (evento.key) {
      case "ArrowUp": case "ArrowLeft": avancar(-1); break;
      case "ArrowDown": case "ArrowRight": avancar(1); break;
      case "Home": apontar(0); break;
      case "End": apontar(visiveis.length - 1); break;
      case "Enter": case " ": abrirAtual(palco); break;
      default: return;
    }
    evento.preventDefault();
  });

  palco.addEventListener("wheel", (evento) => {
    if (evento.ctrlKey || Math.abs(evento.deltaX) > Math.abs(evento.deltaY)) return;
    const delta = evento.deltaY * (evento.deltaMode === 1 ? 24 : evento.deltaMode === 2 ? palco.clientHeight : 1);
    const proximoDestino = limitar(destino + limitar(delta / passo, -1, 1), 0, visiveis.length - 1);
    if (proximoDestino === destino || visiveis.length < 2) return;
    evento.preventDefault();
    apontar(proximoDestino);
    clearTimeout(fimDaRolagem);
    fimDaRolagem = setTimeout(() => apontar(Math.round(destino)), 140);
  }, { passive: false });

  palco.addEventListener("pointerdown", (evento) => {
    if (!evento.isPrimary || evento.button !== 0) return;
    suprimirClique = false;
    if (visiveis.length < 2) return;
    clearTimeout(fimDaRolagem);
    arrasto = { id: evento.pointerId, y: evento.clientY, inicio: destino, moveu: false };
  });
  palco.addEventListener("pointermove", (evento) => {
    if (arrasto?.id !== evento.pointerId) return;
    const deslocamento = arrasto.y - evento.clientY;
    if (!arrasto.moveu) {
      if (Math.abs(deslocamento) < 6) return;
      arrasto.moveu = true;
      palco.setPointerCapture(evento.pointerId);
      palco.classList.add("care-astro-wheel__stage--dragging");
    }
    apontar(arrasto.inicio + deslocamento / passo, true);
  });
  function encerrarArrasto(evento) {
    if (arrasto?.id !== evento.pointerId) return;
    suprimirClique = arrasto.moveu;
    arrasto = undefined;
    palco.classList.remove("care-astro-wheel__stage--dragging");
    if (suprimirClique) apontar(Math.round(destino));
  }
  window.addEventListener("pointerup", encerrarArrasto);
  palco.addEventListener("pointercancel", encerrarArrasto);
  palco.addEventListener("lostpointercapture", (evento) => {
    if (evento.target === palco) encerrarArrasto(evento);
  });
  palco.addEventListener("click", (evento) => {
    if (suprimirClique) return;
    const elemento = evento.target.closest('[role="option"]');
    const indice = visiveis.findIndex((opcao) => opcao.elemento === elemento);
    if (indice < 0) return;
    if (visiveis[indice] === atual) abrirAtual(palco);
    else apontar(indice);
  });

  new ResizeObserver(() => {
    passo = Number.parseFloat(getComputedStyle(palco).getPropertyValue("--astro-row")) || 80;
    pintar();
  }).observe(palco);
  movimentoReduzido.addEventListener("change", () => apontar(Math.round(destino), true));

  if (lista && alternarLista) {
    lista.hidden = true;
    alternarLista.hidden = false;
    alternarLista.addEventListener("click", () => {
      listaAberta = !listaAberta;
      lista.hidden = !listaAberta;
      alternarLista.setAttribute("aria-expanded", String(listaAberta));
      alternarLista.textContent = listaAberta ? "Recolher lista" : "Ver lista completa";
    });
  }

  return {
    atualizar() {
      const filtradas = opcoes.filter(({ entrada }) => !entrada.item.hidden);
      if (filtradas.length === visiveis.length && filtradas.every((opcao, i) => opcao === visiveis[i])) return;
      const indiceAtual = filtradas.indexOf(atual);
      clearTimeout(fimDaRolagem);
      cancelAnimationFrame(quadro);
      quadro = 0;
      visiveis = filtradas;
      raiz.hidden = visiveis.length === 0;
      raiz.classList.toggle("care-astro-wheel--single", visiveis.length === 1);
      if (lista && alternarLista) lista.hidden = !listaAberta || raiz.hidden;
      palco.replaceChildren(...visiveis.map(({ elemento }) => elemento));
      if (raiz.hidden) {
        atual?.elemento.setAttribute("aria-selected", "false");
        atual = undefined;
        palco.removeAttribute("aria-activedescendant");
        return;
      }
      const inicial = !atual && visiveis.length === opcoes.length ? Math.min(3, visiveis.length - 1) : 0;
      apontar(indiceAtual >= 0 ? indiceAtual : inicial, true);
    },
  };
}
