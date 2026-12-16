import { semMovimento } from "./passagens.js";

const intervalo = 4000;

export function montarRotacao({ raiz, palco, pausa, disponivel, avancar }) {
  const reduzir = matchMedia("(prefers-reduced-motion: reduce)");
  let temporizador;
  let visivel = false;
  let pausado = false;

  function podeGirar() {
    const foco = document.activeElement;
    const emUso = raiz.contains(foco) && foco !== pausa
      && foco.matches("select, :focus-visible");
    return visivel && !palco.closest("[hidden]") && !document.hidden && !semMovimento()
      && !pausado && !emUso
      && !document.querySelector("dialog[open]") && disponivel();
  }

  function reagendar() {
    clearTimeout(temporizador);
    if (!podeGirar()) return;
    temporizador = setTimeout(() => {
      if (podeGirar()) avancar();
      reagendar();
    }, intervalo);
  }

  const observador = new IntersectionObserver(([entrada]) => {
    visivel = entrada.intersectionRatio >= .35;
    reagendar();
  }, { threshold: .35 });
  observador.observe(palco);

  const observarPausa = new MutationObserver(reagendar);
  observarPausa.observe(document.body, { attributeFilter: ["data-pausado"] });
  for (const dialogo of document.querySelectorAll("dialog")) {
    observarPausa.observe(dialogo, { attributeFilter: ["open"] });
  }

  palco.addEventListener("pointermove", evento => {
    if (evento.pointerType !== "touch" && (evento.movementX || evento.movementY)) reagendar();
  });
  raiz.addEventListener("focusin", reagendar);
  raiz.addEventListener("focusout", () => queueMicrotask(reagendar));
  document.addEventListener("visibilitychange", reagendar);
  reduzir.addEventListener("change", reagendar);
  navigator.connection?.addEventListener("change", reagendar);
  pausa.addEventListener("click", () => {
    pausado = !pausado;
    pausa.textContent = pausado ? "Retomar rotação" : "Pausar rotação";
    reagendar();
  });

  return reagendar;
}
