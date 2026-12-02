/**
 * Foco do título da abertura.
 *
 * O mesmo TrueFocus em colchetes: as palavras de "Bem-vindo ao Potala."
 * alternam em sequência, e o quadro acompanha a palavra ativa. O tamanho e a
 * fonte continuam os do título; só o quadro e o desfoque entram por cima.
 */
const CANTOS = ["top-left", "top-right", "bottom-left", "bottom-right"];
const FOLGA = 10;
const SUAVE = "cubic-bezier(0.65, 0, 0.35, 1)";

const montarFoco = (titulo, opcoes) => {
  if (titulo.dataset.focoPronto === "true") return;
  titulo.dataset.focoPronto = "true";

  const frase = (opcoes.sentence || titulo.textContent || "").trim();
  const palavras = frase.split(opcoes.separator || " ").filter((palavra) => palavra.trim() !== "");
  if (!palavras.length) return;

  const reduzir = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const duracao = reduzir ? 0 : opcoes.animationDuration ?? 0.5;
  const desfoque = reduzir ? 0 : opcoes.blurAmount ?? 5;
  const escala = opcoes.focusScale ?? 1;
  const canto = opcoes.cornerSize ?? 16;
  const opacidade = opcoes.unfocusedOpacity ?? 1;

  titulo.classList.add("focus-container");
  titulo.style.setProperty("--border-color", opcoes.borderColor || "#5227FF");
  titulo.style.setProperty("--corner-size", `${canto}px`);
  titulo.style.setProperty("--border-width", `${opcoes.borderWidth ?? 3}px`);
  titulo.replaceChildren();

  const nos = palavras.map((palavra) => {
    const span = document.createElement("span");
    span.className = "focus-word";
    span.textContent = palavra;
    return span;
  });
  nos.forEach((span, indice) => {
    if (indice) titulo.append(" ");
    titulo.append(span);
  });

  const quadro = document.createElement("span");
  quadro.className = "focus-frame";
  quadro.setAttribute("aria-hidden", "true");
  const cantos = CANTOS.map((nome) => {
    const el = document.createElement("span");
    el.className = `corner ${nome}`;
    quadro.append(el);
    return el;
  });
  titulo.append(quadro);

  let ativo = 0;
  let temporizador = 0;

  const caixa = (alvo) => {
    const base = titulo.getBoundingClientRect();
    const palavra = alvo.getBoundingClientRect();
    const largura = palavra.width * escala;
    const altura = palavra.height * escala;
    return {
      x: palavra.left - base.left - (largura - palavra.width) / 2,
      y: palavra.top - base.top - (altura - palavra.height) / 2,
      width: largura,
      height: altura,
    };
  };

  const posicionar = () => {
    const palavra = nos[ativo];
    if (!palavra) return;
    const moldura = caixa(palavra);
    const pontos = {
      "top-left": { x: moldura.x - FOLGA, y: moldura.y - FOLGA },
      "top-right": { x: moldura.x + moldura.width + FOLGA - canto, y: moldura.y - FOLGA },
      "bottom-left": { x: moldura.x - FOLGA, y: moldura.y + moldura.height + FOLGA - canto },
      "bottom-right": {
        x: moldura.x + moldura.width + FOLGA - canto,
        y: moldura.y + moldura.height + FOLGA - canto,
      },
    };
    cantos.forEach((el, indice) => {
      const ponto = pontos[CANTOS[indice]];
      el.style.transform = `translate(${ponto.x}px, ${ponto.y}px)`;
      el.style.opacity = "1";
    });
  };

  const aplicar = () => {
    nos.forEach((span, indice) => {
      const ligada = indice === ativo;
      span.classList.toggle("active", ligada && !opcoes.manualMode);
      span.style.filter = `blur(${ligada ? 0 : desfoque}px)`;
      span.style.opacity = ligada ? "1" : String(opacidade);
    });
    posicionar();
  };

  const avancar = () => {
    if (palavras.length < 2) return;
    if (opcoes.order === "random") {
      const salto = Math.floor(Math.random() * (palavras.length - 1));
      ativo = salto >= ativo ? salto + 1 : salto;
    } else {
      ativo = (ativo + 1) % palavras.length;
    }
    aplicar();
  };

  const transicao = `transform ${duracao}s ${SUAVE}, opacity ${duracao}s ${SUAVE}`;
  cantos.forEach((el) => {
    el.style.transition = transicao;
  });
  nos.forEach((span) => {
    span.style.transition = `filter ${duracao}s ease, opacity ${duracao}s ease`;
  });

  const observar = new ResizeObserver(() => posicionar());
  observar.observe(titulo);
  nos.forEach((span) => observar.observe(span));

  const iniciar = () => {
    if (reduzir || opcoes.manualMode || palavras.length < 2 || temporizador) return;
    const pausa = (duracao + (opcoes.pauseBetweenAnimations ?? 1)) * 1000;
    temporizador = window.setInterval(avancar, pausa);
  };
  const parar = () => {
    window.clearInterval(temporizador);
    temporizador = 0;
  };

  const visibilidade = new IntersectionObserver(([entrada]) => {
    if (entrada.isIntersecting && !document.hidden) iniciar();
    else parar();
  });
  visibilidade.observe(titulo);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) parar();
    else if (titulo.getBoundingClientRect().bottom > 0 && titulo.getBoundingClientRect().top < window.innerHeight) iniciar();
  });

  aplicar();
  document.fonts?.ready.then(() => posicionar());
};

const titulo = document.querySelector(".journey-prologue #chapters-title");
if (titulo) {
  montarFoco(titulo, {
    sentence: "Bem-vindo ao Potala.",
    manualMode: false,
    focusStyle: "brackets",
    easing: "smooth",
    order: "sequential",
    blurAmount: 5,
    focusScale: 1,
    unfocusedOpacity: 1,
    borderColor: "#5227FF",
    cornerSize: 16,
    borderWidth: 3,
    animationDuration: 0.5,
    pauseBetweenAnimations: 1,
    highlightColor: "#5227FF",
  });
}
