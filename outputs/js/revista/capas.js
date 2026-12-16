import { scroll } from "../../vendor/motion-scroll-15.0.2.js";

const capas = document.querySelector("[data-capas]");
const palco = capas.querySelector("[data-capas-palco]");
const janela = capas.querySelector("[data-capas-janela]");
const trilho = capas.querySelector("[data-capas-trilho]");
const animacao = matchMedia("(prefers-reduced-motion: no-preference) and (min-height: 430px)");
let cancelar;
let distancia;

function ajustar() {
  cancelar?.();
  cancelar = undefined;
  capas.toggleAttribute("data-capas-animadas", animacao.matches);
  distancia = trilho.scrollWidth - janela.clientWidth;
  if (!animacao.matches || distancia < 1) {
    capas.removeAttribute("data-capas-animadas");
    trilho.style.removeProperty("transform");
    return;
  }
  const altura = palco.offsetHeight;
  capas.style.setProperty("--capas-altura-total", `${altura + distancia}px`);
  cancelar = scroll(progresso => {
    trilho.style.transform = `translate3d(${-distancia * progresso}px, 0, 0)`;
  }, {target: capas, offset: ["start start", `end ${altura}px`]});
}

const observar = new ResizeObserver(ajustar);
observar.observe(janela);
animacao.addEventListener("change", ajustar);

trilho.addEventListener("focusin", evento => {
  if (!cancelar) return;
  const limite = janela.getBoundingClientRect();
  const alvo = evento.target.getBoundingClientRect();
  if (alvo.left >= limite.left && alvo.right <= limite.right) return;
  const posicao = Math.max(0, Math.min(distancia, evento.target.offsetLeft - (limite.width - alvo.width) / 2));
  window.scrollTo({top: capas.getBoundingClientRect().top + window.scrollY + posicao, behavior:"instant"});
});
