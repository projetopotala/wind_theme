import "./aviso-local-layout.js";
import { createLandscapeVideo, videoVale } from "../home/landscape-video.js";

const intencoes = [...document.querySelectorAll(".care-intencoes details")];
for (const atual of intencoes) {
  atual.addEventListener("toggle", () => {
    if (atual.open) for (const outra of intencoes) if (outra !== atual) outra.open = false;
  });
}

const percurso = document.querySelector("[data-care-percurso]");
const cena = percurso?.querySelector("[data-care-percurso-cena]");

if (cena) {
  const movimentoReduzido = matchMedia("(prefers-reduced-motion: reduce)");
  const conexao = navigator.connection;
  let visivel = typeof IntersectionObserver !== "function";
  let quadro = 0;
  let progresso = 0;
  let filme;

  function atualizarCena() {
    quadro = 0;
    if (!visivel || movimentoReduzido.matches) return;

    const { top, height } = percurso.getBoundingClientRect();
    if (top >= innerHeight || top + height <= 0) return;

    progresso = Math.min(1, Math.max(0, -top / Math.max(1, height - innerHeight)));
    cena.style.setProperty("--care-percurso-progresso", progresso.toFixed(4));

    if (!videoVale({ largura: innerWidth, larguraMinima: 0, conexao })) return;
    filme ??= createLandscapeVideo(cena, { larguraMinima: 0, lerProgresso: () => progresso });
    filme.setProgress(progresso);
  }

  function agendarCena() {
    if (visivel && !quadro) quadro = requestAnimationFrame(atualizarCena);
  }

  window.addEventListener("scroll", agendarCena, { passive: true });
  window.addEventListener("resize", agendarCena);
  movimentoReduzido.addEventListener("change", agendarCena);
  conexao?.addEventListener("change", agendarCena);

  if (visivel) agendarCena();
  else {
    new IntersectionObserver(([entrada]) => {
      visivel = entrada.isIntersecting;
      agendarCena();
    }).observe(percurso);
  }
  if (typeof ResizeObserver === "function") new ResizeObserver(agendarCena).observe(percurso);
}
