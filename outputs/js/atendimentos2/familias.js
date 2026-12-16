import { semMovimento } from "./passagens.js";
import { montarRotacao } from "./rotacao.js";

export function montarFamilias(raiz,familias) {
  const galeria = raiz.querySelector("[data-familias]");
  const controles = raiz.querySelector("[data-controles-familias]");
  const posicao = raiz.querySelector("[data-posicao-familias]");
  const anuncio = raiz.querySelector("[data-anuncio-familias]");
  const pausa = raiz.querySelector("[data-pausa-familias]");
  const modos = [...raiz.querySelectorAll("[data-modo-familias]")];
  const total = familias.length;
  let centro = 0;
  let modo = galeria.dataset.modo;
  let arrasto;
  let suprimirCliqueAte = 0;

  const links = familias.map(({id,nome,lista}) => {
    const link = document.createElement("a");
    link.className = "p2-family";
    link.href = "#" + id;
    const imagem = document.createElement("img");
    imagem.src = `media/tecnicas/${id.slice("categoria-".length)}.webp`;
    imagem.alt = "";
    imagem.width = 400;
    imagem.height = 224;
    imagem.draggable = false;
    imagem.decoding = "async";
    const legenda = document.createElement("span");
    legenda.className = "p2-family__text";
    const titulo = document.createElement("span");
    titulo.className = "p2-family__name";
    titulo.textContent = nome;
    const quantidade = document.createElement("small");
    quantidade.textContent = lista.length === 1 ? "1 técnica" : `${lista.length} técnicas`;
    legenda.append(titulo,quantidade);
    const seta = document.createElement("span");
    seta.className = "p2-family__arrow";
    seta.setAttribute("aria-hidden","true");
    seta.textContent = "↘";
    link.append(imagem,legenda,seta);
    return link;
  });
  galeria.replaceChildren(...links);

  function pintarCilindro() {
    const metade = Math.floor(total / 2);
    links.forEach((link,indice) => {
      const volta = (indice - centro + total + metade) % total - metade;
      const angulo = 2 * Math.PI * volta / total;
      const fora = modo === "cilindro" && Math.abs(volta) > 2;
      link.style.setProperty("--familia-x",Math.sin(angulo));
      link.style.setProperty("--familia-z",Math.cos(angulo) - 1);
      link.style.setProperty("--familia-angulo",`${angulo}rad`);
      link.style.setProperty("--familia-camada",total - Math.abs(volta));
      link.toggleAttribute("data-frente",modo === "cilindro" && volta === 0);
      link.toggleAttribute("data-fora",fora);
      if (fora) {
        link.setAttribute("aria-hidden","true");
        link.tabIndex = -1;
      } else {
        link.removeAttribute("aria-hidden");
        link.removeAttribute("tabindex");
      }
    });
    if (modo === "cilindro") posicao.textContent = `${familias[centro].nome} · ${centro + 1} de ${total}`;
  }

  function girar(passo, { focar = false, manual = true } = {}) {
    centro = (centro + passo + total) % total;
    pintarCilindro();
    if (focar) links[centro].focus({preventScroll:true});
    if (manual) {
      anuncio.textContent = posicao.textContent;
      reagendarRotacao();
    }
  }

  const reagendarRotacao = montarRotacao({
    raiz, palco: galeria, pausa,
    disponivel: () => modo === "cilindro" && total > 1 && !arrasto?.ativo,
    avancar: () => girar(1, { manual: false }),
  });

  for (const botao of modos) {
    botao.addEventListener("click", () => {
      modo = botao.dataset.modoFamilias;
      suprimirCliqueAte = 0;
      galeria.dataset.modo = modo;
      controles.hidden = modo !== "cilindro";
      for (const outro of modos) outro.setAttribute("aria-pressed",String(outro === botao));
      pintarCilindro();
      reagendarRotacao();
    });
  }
  for (const botao of controles.querySelectorAll("[data-girar-familias]")) {
    botao.addEventListener("click", () => girar(Number(botao.dataset.girarFamilias)));
  }
  galeria.addEventListener("keydown", evento => {
    if (modo !== "cilindro" || !["ArrowLeft","ArrowRight"].includes(evento.key)) return;
    evento.preventDefault();
    girar(evento.key === "ArrowLeft" ? -1 : 1, { focar: true });
  });

  galeria.addEventListener("pointerdown", evento => {
    if (modo !== "cilindro" || !evento.isPrimary || evento.button !== 0) return;
    suprimirCliqueAte = 0;
    arrasto = { id:evento.pointerId, inicio:evento.clientX, ativo:false };
  });
  galeria.addEventListener("pointermove", evento => {
    if (arrasto?.id !== evento.pointerId) return;
    const distancia = evento.clientX - arrasto.inicio;
    if (!arrasto.ativo) {
      if (Math.abs(distancia) < 12) return;
      arrasto.ativo = true;
      galeria.setPointerCapture(evento.pointerId);
      galeria.setAttribute("data-arrastando","");
      reagendarRotacao();
    }
    if (!semMovimento()) galeria.style.setProperty("--familia-arrasto",`${distancia * .46}px`);
  });
  function finalizarArrasto(evento) {
    if (arrasto?.id !== evento.pointerId) return;
    const { ativo,inicio } = arrasto;
    arrasto = undefined;
    galeria.removeAttribute("data-arrastando");
    galeria.style.removeProperty("--familia-arrasto");
    reagendarRotacao();
    if (!ativo || evento.type !== "pointerup") return;
    const distancia = evento.clientX - inicio;
    suprimirCliqueAte = performance.now() + 280;
    if (Math.abs(distancia) >= 32) girar(distancia < 0 ? 1 : -1);
  }
  galeria.addEventListener("pointerup",finalizarArrasto);
  galeria.addEventListener("pointercancel",finalizarArrasto);
  galeria.addEventListener("lostpointercapture",evento => {
    if (evento.target === galeria) finalizarArrasto(evento);
  });
  galeria.addEventListener("dragstart", evento => {
    if (modo === "cilindro") evento.preventDefault();
  });
  galeria.addEventListener("click", evento => {
    if (modo === "cilindro" && evento.detail && performance.now() < suprimirCliqueAte) evento.preventDefault();
  },true);

  return id => {
    const atual = familias.findIndex(familia => familia.id === id);
    links.forEach((link,indice) => {
      if (indice === atual) link.setAttribute("aria-current","true");
      else link.removeAttribute("aria-current");
    });
    if (atual >= 0) centro = atual;
    pintarCilindro();
    reagendarRotacao();
  };
}
