import { revelarElemento } from "./movimento.js";
const atlas = document.querySelector(".atlas");

function montarCaminhos(raiz) {
  const menu = raiz.querySelector("[data-atlas-tablist]");
  const links = [...menu.querySelectorAll("a")];
  const paineis = links.map((link) => document.getElementById(link.hash.slice(1)));
  if (paineis.some((painel) => !painel)) return;
  menu.setAttribute("role", "tablist");
  menu.setAttribute("aria-orientation", "vertical");

  function selecionar(indice, animar = true) {
    links.forEach((link, i) => {
      const ativo = indice === i;
      link.setAttribute("aria-selected", String(ativo));
      link.tabIndex = ativo ? 0 : -1;
      paineis[i].hidden = !ativo;
    });
    if (animar) {
      const painel = paineis[indice];
      revelarElemento(painel.querySelector("img"), 22);
      revelarElemento(painel.querySelector(".atlas-scene__copy"), 9);
      const familia = painel.querySelector("[data-atlas-details]")?.hash;
      if (familia) raiz.dispatchEvent(new CustomEvent("praca:familia", {bubbles:true, detail:familia.slice(1)}));
    }
  }

  links.forEach((link, indice) => {
    link.id = `atlas-caminho-${indice + 1}`;
    link.setAttribute("role", "tab");
    link.setAttribute("aria-controls", paineis[indice].id);
    paineis[indice].setAttribute("role", "tabpanel");
    paineis[indice].setAttribute("aria-labelledby", link.id);
    link.addEventListener("click", (evento) => {
      if (evento.ctrlKey || evento.metaKey || evento.shiftKey || evento.altKey) return;
      evento.preventDefault();
      selecionar(indice);
    });
    link.addEventListener("keydown", (evento) => {
      let destino = indice;
      switch (evento.key) {
        case "ArrowLeft": case "ArrowUp": destino = (indice - 1 + links.length) % links.length; break;
        case "ArrowRight": case "ArrowDown": destino = (indice + 1) % links.length; break;
        case "Home": destino = 0; break;
        case "End": destino = links.length - 1; break;
        case " ": break;
        default: return;
      }
      evento.preventDefault();
      selecionar(destino);
      links[destino].focus();
    });
  });

  function abrirAncora() {
    const destino = paineis.findIndex((painel) => `#${painel.id}` === location.hash);
    if (destino >= 0) selecionar(destino, false);
  }
  selecionar(0, false);
  abrirAncora();
  window.addEventListener("hashchange", abrirAncora);
}

function montarCena(raiz) {
  const video = raiz.querySelector("video");
  const botao = raiz.querySelector("[data-atlas-play]");
  const rotulo = botao.querySelector("[data-atlas-play-label]");
  const icone = botao.firstElementChild;
  botao.hidden = false;
  botao.addEventListener("click", async () => {
    if (!video.paused) { video.pause(); return; }
    if (!video.hasAttribute("src")) video.src = video.dataset.src;
    try {
      await video.play();
    } catch {
      rotulo.textContent = "Tentar reproduzir cena";
    }
  });
  for (const evento of ["play", "pause", "ended"]) {
    video.addEventListener(evento, () => {
      icone.textContent = video.paused ? "▶" : "Ⅱ";
      rotulo.textContent = video.paused ? "Reproduzir cena" : "Pausar cena";
    });
  }
  new IntersectionObserver((entradas) => {
    if (!entradas.at(-1).isIntersecting) video.pause();
  }).observe(raiz);
  document.addEventListener("visibilitychange", () => { if (document.hidden) video.pause(); });
}

function acompanharNavegacao(nav) {
  const progresso = atlas.querySelector("[data-atlas-progress]");
  const capitulos = [...nav.querySelectorAll("a")].map((link) => [link, document.getElementById(link.hash.slice(1))]);
  let agendado = false;
  let anterior;
  function pintar() {
    agendado = false;
    const maximo = document.documentElement.scrollHeight - innerHeight;
    progresso.style.transform = `scaleX(${maximo > 0 ? Math.max(0, Math.min(1, scrollY / maximo)) : 0})`;
    const linha = nav.getBoundingClientRect().bottom + Math.min(220, innerHeight * .3);
    const ativo = capitulos.filter(([, capitulo]) => capitulo && !capitulo.hidden)
      .map(([link, capitulo]) => ({link, y: capitulo.getBoundingClientRect().top}))
      .filter(({y}) => y <= linha).sort((a,b) => b.y - a.y)[0]?.link;
    if (ativo !== anterior) {
      anterior?.removeAttribute("aria-current");
      ativo?.setAttribute("aria-current", "location");
      anterior = ativo;
    }
  }
  function agendar() {
    if (!agendado) {
      agendado = true;
      requestAnimationFrame(pintar);
    }
  }
  window.addEventListener("scroll", agendar, { passive: true });
  window.addEventListener("resize", agendar);
  new ResizeObserver(agendar).observe(atlas);
  agendar();
}

function montarAtalhos() {
  const campo = document.querySelector("#care-directory-query");
  const limpar = document.querySelector("[data-care-reset]");
  function scrollComFoco(alvo) {
    alvo.scrollIntoView({ block: "start" });
    alvo.focus({ preventScroll: true });
  }
  atlas.addEventListener("click", (evento) => {
    if (evento.defaultPrevented || evento.button !== 0 || evento.metaKey || evento.ctrlKey || evento.altKey || evento.shiftKey) return;
    const link = evento.target.closest("a");
    if (!link) return;
    const destino = link.hash && document.getElementById(link.hash.slice(1));
    if (destino?.closest(".care-diretorio-grade > section[hidden]") ||
        (destino?.id === "ceu-de-agora" && destino.closest(".atlas-astro--filtrado"))) limpar?.click();
    if (link.hasAttribute("data-atlas-details") && destino instanceof HTMLDetailsElement) {
      if (destino.hidden || destino.closest("section")?.hidden) limpar?.click();
      destino.open = true;
    }
    const consulta = link.dataset.atlasQuery;
    if ((!consulta && !link.hasAttribute("data-atlas-find")) || !campo || campo.closest("[hidden]")) return;
    evento.preventDefault();
    if (consulta) {
      limpar?.click();
      campo.value = consulta;
      campo.dispatchEvent(new Event("input", { bubbles: true }));
      history.replaceState(history.state, "", link.href);
    }
    scrollComFoco(campo);
  });
}

if (atlas) {
  montarCaminhos(atlas.querySelector("[data-atlas-tabs]"));
  montarCena(atlas.querySelector("[data-atlas-film]"));
  acompanharNavegacao(atlas.querySelector("[data-atlas-nav]"));
  montarAtalhos();
}
