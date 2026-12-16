const SVG = "http://www.w3.org/2000/svg";
const SIGNOS = "aries taurus gemini cancer leo virgo libra scorpio sagittarius capricorn aquarius pisces".split(" ");
const CORES = { green: "#78dbc7", copper: "#ee9b7d", gold: "#f5d18c" };
const ajustes = {
  MARGIN: 39, SYMBOL_SCALE: 1.15, COLLISION_RADIUS: 11, SHOW_DIGNITIES_TEXT: false,
  COLOR_BACKGROUND: "#132139", POINTS_COLOR: "#fff0ca", SIGNS_COLOR: "#f5d9a1",
  LINE_COLOR: "#b2b3a388", CIRCLE_COLOR: "#c1a074a8", CUSPS_FONT_COLOR: "#a3b2ca",
  COLORS_SIGNS: Array.from({ length: 12 }, (_, i) => ["#613b44", "#344940", "#2c5067", "#403a61"][i % 4]),
};

function svg(tag, atributos) {
  const el = document.createElementNS(SVG, tag);
  for (const [nome, valor] of Object.entries(atributos)) el.setAttribute(nome, valor);
  return el;
}

function chave(id) {
  return { node: "NNode", southNode: "SNode" }[id] || id;
}

function desenharEixos(radix, mapa, alvo) {
  // No diagrama, a cúspide I fica à esquerda. ASC e MC conservam suas próprias longitudes.
  alvo.querySelector('[id$="-axis"]')?.remove();
  const eixo = svg("g", { class: "observatorio-eixos", "aria-hidden": "true" });
  for (const [grau, nome] of [[mapa.asc, "ASC"], [mapa.mc, "MC"], [mapa.asc + 180, "DSC"], [mapa.mc + 180, "IC"]]) {
    const a = (radix.settings.SHIFT_IN_DEGREES - grau - radix.shift) * Math.PI / 180;
    const ponto = r => [radix.cx + r * Math.cos(a), radix.cy + r * Math.sin(a)];
    const [x1, y1] = ponto(radix.radius - 5);
    const [x2, y2] = ponto(radix.radius + 12);
    const [x, y] = ponto(radix.radius + 24);
    const texto = svg("text", { x, y, "text-anchor": "middle", "dominant-baseline": "middle" });
    texto.textContent = nome;
    eixo.append(svg("line", { x1, y1, x2, y2 }), texto);
  }
  radix.universe.append(eixo);
}

function montarAstroChart(alvo, selecionar, formatar) {
  const Chart = globalThis.astrochart?.Chart;
  if (!Chart) throw new Error("AstroChart indisponível.");
  const reduzir = matchMedia("(prefers-reduced-motion: reduce)");
  let anterior;

  function realcar(destaque) {
    for (const item of alvo.querySelectorAll("[data-mapa-corpo]")) {
      item.setAttribute("aria-pressed", String(item.dataset.mapaCorpo === destaque));
    }
    for (const linha of alvo.querySelectorAll("[data-point][data-toPoint]")) {
      const relacionado = linha.dataset.point === chave(destaque) || linha.getAttribute("data-toPoint") === chave(destaque);
      linha.classList.toggle("relacionado", Boolean(destaque && relacionado));
      linha.classList.toggle("atenuado", Boolean(destaque && !relacionado));
    }
  }

  alvo.addEventListener("click", evento => {
    const alvoCorpo = evento.target.closest("[data-mapa-corpo]");
    if (alvoCorpo) selecionar(alvoCorpo.dataset.mapaCorpo);
  });
  alvo.addEventListener("keydown", evento => {
    const alvoCorpo = evento.target.closest("[data-mapa-corpo]");
    if (alvoCorpo && (evento.key === "Enter" || evento.key === " ")) {
      evento.preventDefault();
      selecionar(alvoCorpo.dataset.mapaCorpo);
    }
  });
  return (mapa, destaque, mover) => {
    if (anterior === mapa) {
      realcar(destaque);
      return;
    }
    const corpoEmFoco = document.activeElement?.dataset.mapaCorpo;
    anterior = mapa;
    alvo.replaceChildren();
    const porNome = new Map(mapa.planetas.map(planeta => [chave(planeta.id), planeta]));
    const planetas = Object.fromEntries([...porNome].map(([nome, p]) => [nome, [p.grau, p.retrogrado ? -1 : 1]]));
    const chart = new Chart(alvo.id, 500, 500, ajustes);
    const radix = chart.radix({ planets: planetas, cusps: mapa.casas });
    radix.aspects(mapa.aspectos.map(({ origem, destino, nome, detalhe, cor }) => ({
      point: { name: chave(origem.id), position: origem.grau },
      toPoint: { name: chave(destino.id), position: destino.grau },
      aspect: { name: nome, degree: Math.abs(origem.grau - destino.grau), color: CORES[cor] || "#e9b783", orbit: 0 },
      precision: detalhe,
    })));
    const arte = chart.paper.DOMElement;
    arte.setAttribute("viewBox", "0 0 500 500");
    arte.setAttribute("role", "group");
    arte.setAttribute("aria-label", "Roda zodiacal interativa");
    desenharEixos(radix, mapa, alvo);
    const controles = svg("g", { class: "observatorio-pontos" });
    for (const marca of radix.locatedPoints) {
      const planeta = porNome.get(marca.name);
      if (!planeta) continue;
      const area = svg("g", {
        role: "button", tabindex: "0", "data-mapa-corpo": planeta.id,
        "aria-label": `${planeta.nome}, ${formatar(planeta.grau)}${planeta.retrogrado ? ", retrógrado" : ""}`,
      });
      const titulo = svg("title", {});
      titulo.textContent = area.getAttribute("aria-label");
      area.append(titulo, svg("circle", { cx: marca.x, cy: marca.y, r: 15 }));
      controles.append(area);
    }
    arte.append(controles);
    realcar(destaque);
    if (corpoEmFoco) [...controles.children].find(el => el.dataset.mapaCorpo === corpoEmFoco)?.focus({ preventScroll: true });
    if (mover && !reduzir.matches) {
      arte.animate([{ opacity: .53, transform: "scale(.982)" }, { opacity: 1, transform: "scale(1)" }], { duration: 380, easing: "cubic-bezier(.18,.7,.24,1)" });
    }
  };
}

function posicaoVedica(graha, grau, retrogrado = false) {
  return { graha, rashi: SIGNOS[Math.floor(grau / 30)], longitude: grau, degreeInRashi: grau % 30, isRetrograde: retrogrado };
}

export function montarObservatorio(figura, montarMapa, selecionar, formatar) {
  const roda = figura.querySelector("[data-sky-wheel]");
  const raizChart = figura.querySelector("[data-sky-astrochart]");
  const canvas = figura.querySelector("canvas");
  const kundli = figura.querySelector("roxy-vedic-kundli");
  const formas = figura.querySelector("[data-sky-forms]");
  const alternativa = figura.querySelector("[data-sky-form]");
  const ampliar = figura.querySelector("[data-sky-zoom]");
  const dialogo = figura.querySelector("[data-sky-dialog]");
  const suporte = figura.querySelector("[data-sky-surface]");
  const desenharCanvas = montarMapa(canvas, selecionar);
  let desenharRoda;
  let mapa;
  let destaque;
  let vedica = false;
  let formatoVedico = true;
  let roxy;
  let ultimoKundli;

  function mostrar(movimento) {
    if (!mapa) return;
    const usaKundli = vedica && formatoVedico && Boolean(customElements.get("roxy-vedic-kundli"));
    kundli.hidden = !usaKundli;
    roda.hidden = usaKundli;
    formas.hidden = !vedica || !customElements.get("roxy-vedic-kundli");
    alternativa.textContent = usaKundli ? "Ver roda zodiacal" : "Ver carta védica";
    alternativa.setAttribute("aria-pressed", String(!usaKundli));
    ampliar.hidden = usaKundli || dialogo.open;
    if (usaKundli) {
      if (ultimoKundli === mapa) return;
      ultimoKundli = mapa;
      const meta = { Lagna: posicaoVedica("Lagna", mapa.asc) };
      for (const p of mapa.planetas) {
        const nome = { node: "Rahu", southNode: "Ketu" }[p.id] || p.id;
        meta[nome] = posicaoVedica(nome, p.grau, p.retrogrado);
      }
      kundli.data = { meta };
    } else if (desenharRoda) desenharRoda(mapa, destaque, movimento);
    else desenharCanvas(mapa, destaque, movimento);
  }

  import("../../vendor/astrochart-3.0.2.js").then(() => {
    desenharRoda = montarAstroChart(raizChart, selecionar, formatar);
    mostrar(false);
    raizChart.hidden = false;
    canvas.hidden = true;
  }).catch(erro => {
    desenharRoda = undefined;
    raizChart.hidden = true;
    canvas.hidden = false;
    mostrar(false);
    console.warn("Roda AstroChart indisponível.", erro);
  });
  alternativa.addEventListener("click", () => { formatoVedico = !formatoVedico; mostrar(true); });
  ampliar.addEventListener("click", () => {
    dialogo.querySelector("[data-sky-dialog-content]").append(roda);
    dialogo.showModal();
  });
  dialogo.querySelector("[data-sky-close]").addEventListener("click", () => dialogo.close());
  dialogo.addEventListener("close", () => {
    suporte.prepend(roda);
    mostrar(false);
    if (!ampliar.hidden) ampliar.focus();
  });

  return (proximoMapa, proximoDestaque, mover, linha) => {
    mapa = proximoMapa;
    destaque = proximoDestaque;
    const novaVedica = linha === "vedica";
    if (novaVedica !== vedica && dialogo.open) dialogo.close();
    if (novaVedica && !vedica) formatoVedico = true;
    vedica = novaVedica;
    if (vedica) {
      roxy ??= Promise.all([
        import("../../vendor/roxy-vedic-kundli-1.15.0.js"),
        import("../../vendor/roxy-pt-1.15.0.js"),
      ]).then(() => mostrar(true)).catch(erro => {
        console.warn("Carta védica interativa indisponível.", erro);
        roxy = undefined;
      });
    }
    mostrar(mover);
  };
}
