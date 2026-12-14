/* Bento — porte para JavaScript puro do motor do MagicBento (React Bits):
   luz que segue o mouse, borda luminosa, onda no clique, mola de pressão e entrada
   escalonada. Sem React; os cartões são montados por descoberta-bento.js. */

export function iniciarBento(raiz, opcoes = {}) {
  const o = { raioLuz: 300, brilhoBorda: true, luz: true, efeitoClique: true, entrada: true, ...opcoes };
  const reduzido = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const movimento = !reduzido;
  const tocarEntrada = movimento && o.entrada;
  const celulas = Array.from(raiz.querySelectorAll(".care-bento__cell"));
  const cartoes = celulas.map((celula) => celula.querySelector(".care-bento__card"));
  raiz.style.setProperty("--cb-spot-size", `${Math.max(40, o.raioLuz)}px`);
  raiz.style.setProperty("--cb-border-size", `${Math.round(Math.max(40, o.raioLuz) * 0.75)}px`);
  if (movimento) raiz.dataset.movimento = "";
  if (tocarEntrada) raiz.dataset.entrada = "";

  const ponteiro = { x: -1e5, y: -1e5, dentro: false, baixo: -1 };
  const luz = { x: -1e5, y: -1e5, perto: 0, pronta: false };
  const estados = cartoes.map(() => ({ quente: 0, pressao: 1, vpressao: 0, ativo: false, escrito: {} }));
  const onda = { x: 0, y: 0, t: -1, duracao: 1.1, alcance: 800 };
  let rects = [];
  let limites = null;
  let sujo = true;
  let raf = 0;
  let ultimo = 0;
  let visivel = true;
  let entrou = !tocarEntrada;
  let tAssentar = 0;
  let tEntrada = 0;

  const escrever = (el, estado, nome, valor) => {
    if (estado.escrito[nome] === valor) return;
    estado.escrito[nome] = valor;
    el.style.setProperty(nome, valor);
  };

  const medir = () => {
    sujo = false;
    limites = raiz.getBoundingClientRect();
    rects = cartoes.map((c) => (c ? c.parentElement.getBoundingClientRect() : null));
  };

  const iniciarOnda = (x, y, duracao) => {
    if (!movimento || !limites) return;
    onda.x = x;
    onda.y = y;
    onda.t = 0;
    onda.duracao = duracao;
    onda.alcance =
      Math.max(
        Math.hypot(x - limites.left, y - limites.top),
        Math.hypot(x - limites.right, y - limites.top),
        Math.hypot(x - limites.left, y - limites.bottom),
        Math.hypot(x - limites.right, y - limites.bottom)
      ) + 140;
  };

  const quadro = (agora) => {
    raf = 0;
    const dt = Math.min(0.05, (agora - ultimo) / 1000 || 0);
    ultimo = agora;
    if (sujo) medir();
    let ocupado = false;

    const margem = o.raioLuz * 0.5;
    const perto =
      ponteiro.dentro &&
      limites &&
      ponteiro.x > limites.left - margem &&
      ponteiro.x < limites.right + margem &&
      ponteiro.y > limites.top - margem &&
      ponteiro.y < limites.bottom + margem
        ? 1
        : 0;
    if (!luz.pronta && perto) {
      luz.x = ponteiro.x;
      luz.y = ponteiro.y;
      luz.pronta = true;
    }
    const segue = 1 - Math.exp(-dt / 0.05);
    luz.x += (ponteiro.x - luz.x) * segue;
    luz.y += (ponteiro.y - luz.y) * segue;
    luz.perto += (perto - luz.perto) * (1 - Math.exp(-dt / (perto > luz.perto ? 0.12 : 0.4)));
    if (Math.abs(perto - luz.perto) < 0.002) luz.perto = perto;
    else ocupado = true;
    if (Math.abs(ponteiro.x - luz.x) + Math.abs(ponteiro.y - luz.y) > 0.3) ocupado = true;

    let raioOnda = 0;
    let alfaOnda = 0;
    if (onda.t >= 0) {
      onda.t += dt;
      const progresso = Math.min(1, onda.t / onda.duracao);
      raioOnda = onda.alcance * (1 - Math.pow(1 - progresso, 2.2));
      alfaOnda = Math.pow(1 - progresso, 1.3);
      if (progresso >= 1) {
        onda.t = -1;
        alfaOnda = 0;
      } else ocupado = true;
    }

    cartoes.forEach((cartao, i) => {
      const rect = rects[i];
      if (!cartao || !rect) return;
      const estado = estados[i];
      const lx = luz.x - rect.left;
      const ly = luz.y - rect.top;
      const px = ponteiro.x - rect.left;
      const py = ponteiro.y - rect.top;
      const dentro = ponteiro.dentro && entrou && px >= 0 && py >= 0 && px <= rect.width && py <= rect.height;
      if (dentro !== estado.ativo) {
        estado.ativo = dentro;
        if (dentro) cartao.dataset.ativo = "";
        else delete cartao.dataset.ativo;
      }
      const alvoQuente = dentro && o.luz ? 1 : 0;
      estado.quente += (alvoQuente - estado.quente) * (1 - Math.exp(-dt / (alvoQuente > estado.quente ? 0.14 : 0.32)));
      if (Math.abs(alvoQuente - estado.quente) < 0.002) estado.quente = alvoQuente;
      else ocupado = true;

      const alvoPressao = ponteiro.baixo === i && o.efeitoClique && movimento ? 0.985 : 1;
      const passos = Math.max(1, Math.ceil(dt / (1 / 240)));
      const h = dt / passos;
      for (let p = 0; p < passos; p++) {
        estado.vpressao += (420 * (alvoPressao - estado.pressao) - 28 * estado.vpressao) * h;
        estado.pressao += estado.vpressao * h;
      }
      if (Math.abs(alvoPressao - estado.pressao) < 0.0002 && Math.abs(estado.vpressao) < 0.001) {
        estado.pressao = alvoPressao;
        estado.vpressao = 0;
      } else ocupado = true;

      escrever(cartao, estado, "--cb-x", `${lx.toFixed(1)}px`);
      escrever(cartao, estado, "--cb-y", `${ly.toFixed(1)}px`);
      escrever(cartao, estado, "--cb-near", (o.brilhoBorda ? luz.perto : 0).toFixed(3));
      escrever(cartao, estado, "--cb-hot", estado.quente.toFixed(3));
      escrever(cartao, estado, "--cb-press", estado.pressao.toFixed(4));
      escrever(cartao, estado, "--cb-wx", `${(onda.x - rect.left).toFixed(1)}px`);
      escrever(cartao, estado, "--cb-wy", `${(onda.y - rect.top).toFixed(1)}px`);
      escrever(cartao, estado, "--cb-wr", `${raioOnda.toFixed(1)}px`);
      escrever(cartao, estado, "--cb-wa", alfaOnda.toFixed(3));
    });

    if (ocupado && visivel) raf = requestAnimationFrame(quadro);
  };

  const acordar = () => {
    if (raf || !visivel) return;
    ultimo = performance.now();
    raf = requestAnimationFrame(quadro);
  };

  const indiceDe = (alvo) => {
    if (!(alvo instanceof Element)) return -1;
    const cartao = alvo.closest(".care-bento__card");
    return cartao instanceof HTMLElement ? cartoes.indexOf(cartao) : -1;
  };

  const aoMover = (e) => {
    ponteiro.x = e.clientX;
    ponteiro.y = e.clientY;
    ponteiro.dentro = true;
    acordar();
  };
  const aoSair = (e) => {
    if (e.relatedTarget) return;
    ponteiro.dentro = false;
    ponteiro.baixo = -1;
    acordar();
  };
  const aoPressionar = (e) => {
    ponteiro.x = e.clientX;
    ponteiro.y = e.clientY;
    ponteiro.dentro = true;
    ponteiro.baixo = indiceDe(e.target);
    acordar();
  };
  const aoSoltar = () => {
    if (ponteiro.baixo < 0) return;
    ponteiro.baixo = -1;
    acordar();
  };
  const aoClicar = (e) => {
    const i = indiceDe(e.target);
    const cartao = cartoes[i];
    if (!cartao || !o.efeitoClique) return;
    if (sujo) medir();
    if (e.detail === 0) {
      const r = cartao.getBoundingClientRect();
      iniciarOnda(r.left + r.width / 2, r.top + r.height / 2, 1.1);
    } else iniciarOnda(e.clientX, e.clientY, 1.1);
    acordar();
  };
  const aoRolar = () => {
    sujo = true;
    acordar();
  };

  const observadorTamanho = new ResizeObserver(() => {
    sujo = true;
    acordar();
  });
  observadorTamanho.observe(raiz);

  const entrar = () => {
    entrou = true;
    celulas.forEach((celula, i) => {
      celula.style.setProperty("--cb-delay", `${i * 80}ms`);
      celula.dataset.state = "in";
    });
    if (sujo) medir();
    tEntrada = window.setTimeout(() => {
      if (limites) iniciarOnda(limites.left, limites.top, 1.7);
      acordar();
    }, 260);
    tAssentar = window.setTimeout(() => celulas.forEach((c) => c.style.setProperty("--cb-delay", "0ms")), celulas.length * 80 + 2600);
    acordar();
  };

  let portao = null;
  if (tocarEntrada && typeof IntersectionObserver !== "undefined") {
    portao = new IntersectionObserver(
      (entradas, observador) => {
        if (!entradas.some((e) => e.isIntersecting)) return;
        observador.disconnect();
        entrar();
      },
      { threshold: 0.15 }
    );
    portao.observe(raiz);
  } else {
    celulas.forEach((celula) => {
      celula.style.setProperty("--cb-delay", "0ms");
      celula.dataset.state = "in";
    });
  }

  const observadorVisivel = new IntersectionObserver((entradas) => {
    visivel = entradas.some((e) => e.isIntersecting);
    if (visivel) {
      sujo = true;
      acordar();
    }
  });
  observadorVisivel.observe(raiz);

  window.addEventListener("pointermove", aoMover, { passive: true });
  window.addEventListener("pointerdown", aoPressionar, { passive: true });
  window.addEventListener("pointerup", aoSoltar, { passive: true });
  window.addEventListener("pointercancel", aoSoltar, { passive: true });
  window.addEventListener("scroll", aoRolar, { passive: true, capture: true });
  window.addEventListener("resize", aoRolar, { passive: true });
  document.addEventListener("pointerout", aoSair);
  raiz.addEventListener("click", aoClicar);

  return () => {
    cancelAnimationFrame(raf);
    window.clearTimeout(tAssentar);
    window.clearTimeout(tEntrada);
    portao?.disconnect();
    observadorVisivel.disconnect();
    observadorTamanho.disconnect();
    window.removeEventListener("pointermove", aoMover);
    window.removeEventListener("pointerdown", aoPressionar);
    window.removeEventListener("pointerup", aoSoltar);
    window.removeEventListener("pointercancel", aoSoltar);
    window.removeEventListener("scroll", aoRolar, { capture: true });
    window.removeEventListener("resize", aoRolar);
    document.removeEventListener("pointerout", aoSair);
    raiz.removeEventListener("click", aoClicar);
  };
}
