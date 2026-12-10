const visual = document.querySelector(".care-hero-visual");

if (visual) {
  const video = visual.querySelector("video[data-src]");
  const controle = visual.querySelector(".care-hero-video-control");
  const movimentoReduzido = window.matchMedia("(prefers-reduced-motion: reduce)");
  const conexao = navigator.connection;
  let cenaVisivel = typeof IntersectionObserver !== "function";
  let pausaManual = false;

  function atualizarReproducao() {
    const economizarDados = conexao?.saveData || ["slow-2g", "2g"].includes(conexao?.effectiveType);
    if (movimentoReduzido.matches || economizarDados || video.error) {
      controle.hidden = true;
      video.pause();
      return;
    }

    if (!cenaVisivel || document.hidden || pausaManual) {
      video.pause();
      return;
    }

    controle.hidden = false;
    if (!video.hasAttribute("src")) video.src = video.dataset.src;
    // Quando a reprodução automática é bloqueada, o botão permite iniciar o vídeo.
    video.play().catch(() => {});
  }

  controle.addEventListener("click", () => {
    pausaManual = !video.paused;
    atualizarReproducao();
  });
  video.addEventListener("play", () => { controle.textContent = "Pausar vídeo"; });
  video.addEventListener("pause", () => { controle.textContent = "Reproduzir vídeo"; });
  video.addEventListener("error", atualizarReproducao);
  document.addEventListener("visibilitychange", atualizarReproducao);
  movimentoReduzido.addEventListener("change", atualizarReproducao);
  conexao?.addEventListener("change", atualizarReproducao);

  if (cenaVisivel) {
    atualizarReproducao();
  } else {
    new IntersectionObserver(([entrada]) => {
      cenaVisivel = entrada.isIntersecting;
      atualizarReproducao();
    }).observe(visual);
  }
}
