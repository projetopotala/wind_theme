const percurso = document.querySelector(".percurso");
const janela = percurso?.querySelector(".percurso__janela");
const inicio = document.querySelector("#inicio");
const seda = document.getElementById("cine-seda");
const fio = document.getElementById("cine-fio");
let frente = null;
let frenteSeda = null;
const reduzir = matchMedia("(prefers-reduced-motion: reduce)");
const estreito = matchMedia("(max-width: 767px)");
function quieto() {
  return reduzir.matches || document.documentElement.classList.contains("rv-sem-movimento");
}
function qualidade() {
  if (quieto()) return "reduced";
  if (navigator.connection?.saveData || estreito.matches) return "low";
  return "high";
}
function marcarQualidade() {
  document.documentElement.dataset.cine = qualidade();
}
const pausa = percurso?.querySelector(".praca-pausa");
let quadro = 0;

const placas = new Map([...document.querySelectorAll("[data-cena]")].map((el) => [el.dataset.cena, el]));
const ambientes = [
  ["tecnicas", document.getElementById("tecnicas")],
  ["oraculos", document.getElementById("lista-oraculos")],
  ["ceu", document.getElementById("astrologias")],
].filter(([, el]) => el);

function cruzarCenas() {
  const linha = scrollY + innerHeight * .42;
  const topos = ambientes.map(([, el]) => el.getBoundingClientRect().top + scrollY);
  let indice = -1;
  for (let i = 0; i < topos.length; i++) if (linha >= topos[i] - innerHeight * .15) indice = i;
  for (const placa of placas.values()) placa.style.opacity = "0";
  if (indice < 0) return;
  const proximo = Math.min(indice + 1, ambientes.length - 1);
  const trecho = Math.max(1, topos[proximo] - topos[indice]);
  const t = indice === proximo ? 0 : (linha - topos[indice]) / trecho;
  const mistura = proximo === indice ? 0 : quieto() ? (t > .82 ? 1 : 0) : Math.min(1, Math.max(0, (t - .68) / .32));
  const entrada = Math.min(1, Math.max(0, (linha - (topos[indice] - innerHeight * .2)) / (innerHeight * .22)));
  placas.get(ambientes[indice][0]).style.opacity = entrada.toFixed(3);
  if (mistura > 0) placas.get(ambientes[proximo][0]).style.opacity = mistura.toFixed(3);
}

const capitulos = ["inicio", "caminhos", "tecnicas", "lista-oraculos", "astrologias", "acesso", "primeiro-passo"]
  .map((id) => document.getElementById(id)).filter(Boolean);
let aguaFora = false;

function cenaLocal() {
  for (const el of capitulos) {
    const caixa = el.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (innerHeight * .82 - caixa.top) / Math.max(1, el.offsetHeight * .7)));
    el.style.setProperty("--montagem", t.toFixed(3));
    el.style.setProperty("--cena", t.toFixed(3));
  }
}

function modoFita() {
  const ceu = Number(placas.get("ceu")?.style.opacity || 0);
  const oraculo = Number(placas.get("oraculos")?.style.opacity || 0);
  if (ceu > .55) return "orbita";
  if (oraculo > .55) return "torcao";
  return "onda";
}

function aguaConformeCena() {
  const agua = janela?.querySelector("video");
  if (!agua) return;
  const fora = Number(placas.get("tecnicas")?.style.opacity || 0) > .45
    || Number(placas.get("oraculos")?.style.opacity || 0) > .45
    || Number(placas.get("ceu")?.style.opacity || 0) > .45;
  if (fora === aguaFora) return;
  aguaFora = fora;
  if (fora || quieto() || pausa?.getAttribute("aria-pressed") === "true") agua.pause();
  else agua.play?.().catch(() => {});
}

function desenhar(agora) {
  if (!seda || !janela || !inicio) return;
  cruzarCenas();
  cenaLocal();
  const alcance = Math.max(1, percurso.offsetHeight - innerHeight);
  const progresso = Math.min(1, Math.max(0, scrollY / alcance));
  const area = inicio.getBoundingClientRect();
  const dentro = Math.min(1, Math.max(0, -area.top / Math.max(1, area.height)));
  const passou = area.bottom < 0 ? Math.min(1, -area.bottom / innerHeight) : 0;
  const porta = quieto() || !(passou > 0 && passou < .72) ? 0 : Math.sin(Math.min(1, passou / .72) * Math.PI);
  janela.style.setProperty("--hero-zoom", (1 + dentro * .1 * (1 - Math.min(1, passou))).toFixed(3));
  janela.style.setProperty("--porta", porta.toFixed(3));
  const indice = Math.min(3, Math.max(0, Math.round(progresso * 3)));
  janela.style.setProperty("--fita", (indice / 3).toFixed(3));
  busca?.classList.remove("cine-busca--compacta");
  aguaConformeCena();
  const vivo = !quieto() && document.documentElement.dataset.cine === "high" && pausa?.getAttribute("aria-pressed") !== "true";
  const fase = vivo ? agora / 1850 + progresso * 7 : progresso * 4;
  const amplitude = vivo ? 16 + indice * 3 : 0;
  const modo = modoFita();
  const traco = tracar(modo, fase, amplitude);
  seda.setAttribute("d", traco.corpo);
  fio.setAttribute("d", traco.fio);
  if (frenteSeda) {
    frenteSeda.setAttribute("d", traco.corpo);
    const passagem = Math.max(porta, Number(placas.get("oraculos")?.style.opacity || 0) * .35, Number(placas.get("ceu")?.style.opacity || 0) * .45);
    frente.style.opacity = quieto() ? "0" : passagem.toFixed(3);
  }
  pintarVolume(fase, amplitude, modo, vivo);
}

function pintarVolume(fase, amplitude, modo, vivo) {
  const tela = document.querySelector(".cine-fita-tela");
  if (!(tela instanceof HTMLCanvasElement)) return;
  const alta = vivo && document.documentElement.dataset.cine === "high";
  tela.hidden = !alta;
  if (!alta) return;
  const caixa = tela.getBoundingClientRect();
  const dpr = Math.min(1.5, devicePixelRatio || 1);
  const w = Math.max(1, Math.round(caixa.width * dpr));
  const h = Math.max(1, Math.round(caixa.height * dpr));
  if (tela.width !== w || tela.height !== h) {
    tela.width = w;
    tela.height = h;
  }
  const ctx = tela.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);
  const n = 96;
  const pontos = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const y = modo === "orbita"
      ? h * (0.78 - Math.sin(u * Math.PI) * (0.5 + amplitude / 80))
      : h * (0.42 + (modo === "torcao" ? 0.16 : 0.1) * Math.sin(u * Math.PI * 3 + fase));
    const torcao = Math.sin(u * (modo === "torcao" ? 6 : 2.2) + fase);
    pontos.push({ x: u * w, y, largura: h * (0.07 + 0.11 * (0.5 + 0.5 * torcao)) });
  }
  ctx.beginPath();
  pontos.forEach((p, i) => i ? ctx.lineTo(p.x, p.y - p.largura) : ctx.moveTo(p.x, p.y - p.largura));
  for (let i = pontos.length - 1; i >= 0; i--) ctx.lineTo(pontos[i].x, pontos[i].y + pontos[i].largura * 0.72);
  ctx.closePath();
  const gradiente = ctx.createLinearGradient(0, 0, w, 0);
  gradiente.addColorStop(0, "#76501f");
  gradiente.addColorStop(0.42, "#f9e4b0");
  gradiente.addColorStop(0.58, "#a87b35");
  gradiente.addColorStop(1, "#513210");
  ctx.fillStyle = gradiente;
  ctx.globalAlpha = 0.88;
  ctx.fill();
  ctx.globalAlpha = 0.45;
  ctx.strokeStyle = "#fff6dd";
  ctx.lineWidth = Math.max(1, dpr);
  ctx.beginPath();
  pontos.forEach((p, i) => i ? ctx.lineTo(p.x, p.y - p.largura * 0.35) : ctx.moveTo(p.x, p.y - p.largura * 0.35));
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function tracar(modo, fase, amplitude) {
  if (modo === "orbita") {
    let corpo = "M-30 118";
    let fio = "M-30 112";
    for (let x = 0; x <= 1000; x += 20) {
      const u = x / 1000;
      const arco = Math.sin(u * Math.PI) * (78 + amplitude * .4);
      corpo += `L${x} ${120 - arco + Math.sin(u * 10 + fase) * 3}`;
      fio += `L${x} ${114 - arco}`;
    }
    for (let x = 1000; x >= 0; x -= 20) {
      const u = x / 1000;
      corpo += `L${x} ${132 - Math.sin(u * Math.PI) * 58}`;
    }
    return { corpo: `${corpo}Z`, fio };
  }
  const base = modo === "torcao" ? 64 : 78;
  const corpoLargura = modo === "torcao" ? 22 : 14;
  let corpo = `M0 ${onda(0, fase, amplitude, base)}`;
  let fio = `M0 ${onda(0, fase, amplitude, base) + 3}`;
  for (let x = 24; x <= 1000; x += 24) {
    corpo += `L${x} ${onda(x, fase, amplitude, base)}`;
    fio += `L${x} ${onda(x, fase, amplitude, base) + 3}`;
  }
  for (let x = 1000; x >= 0; x -= 24) {
    const extra = modo === "torcao" ? 10 * Math.sin(x / 90 + fase) : 0;
    corpo += `L${x} ${onda(x, fase + .8, amplitude * .55, base) + corpoLargura + extra}`;
  }
  return { corpo: `${corpo}Z`, fio };
}

function onda(x, fase, amplitude, base = 70) {
  return base + amplitude * Math.sin(x / 150 + fase) + (amplitude ? 8 : 0) * Math.sin(x / 63 - fase * .6);
}

function ciclo(agora) {
  desenhar(agora);
  quadro = document.documentElement.dataset.cine === "high" && pausa?.getAttribute("aria-pressed") !== "true" && !document.hidden
    ? requestAnimationFrame(ciclo)
    : 0;
}

function pedir() {
  if (!quadro) quadro = requestAnimationFrame(ciclo);
}

const busca = document.querySelector("[data-cine-busca]");
busca?.addEventListener("submit", (evento) => {
  evento.preventDefault();
  const termo = busca.querySelector("input").value;
  const repertorio = document.querySelector("#repertorio");
  const campo = document.querySelector("#care-directory-query");
  if (repertorio) repertorio.open = true;
  if (!(campo instanceof HTMLInputElement)) {
    location.hash = "explorar-atendimentos";
    return;
  }
  campo.value = String(termo || "");
  campo.dispatchEvent(new Event("input", { bubbles: true }));
  campo.scrollIntoView({ block: "center" });
  campo.focus({ preventScroll: true });
});

const gaveta = document.getElementById("cine-gaveta");
const blocoFiltros = document.querySelector(".care-filtros-avancados > div");
const casaFiltros = blocoFiltros?.parentElement;
let retornoFiltro = null;
document.querySelector("[data-cine-filtrar]")?.addEventListener("click", () => {
  if (!gaveta || !blocoFiltros) return;
  retornoFiltro = document.activeElement;
  gaveta.querySelector("[data-cine-gaveta-corpo]").append(blocoFiltros);
  gaveta.showModal();
});
function devolverFiltros() {
  if (blocoFiltros && casaFiltros) casaFiltros.append(blocoFiltros);
  if (retornoFiltro instanceof HTMLElement) retornoFiltro.focus();
}
gaveta?.addEventListener("close", devolverFiltros);
gaveta?.querySelector("[data-cine-fechar]")?.addEventListener("click", () => gaveta.close());
gaveta?.querySelector("[data-cine-aplicar]")?.addEventListener("click", () => gaveta.close());
gaveta?.querySelector("[data-cine-limpar]")?.addEventListener("click", () => {
  document.querySelector("[data-care-reset]")?.click();
});
document.addEventListener("keydown", (evento) => {
  if (evento.key === "Escape" && gaveta?.open) gaveta.close();
});

document.querySelectorAll("[data-praca-passo]").forEach((botao) => {
  botao.addEventListener("click", () => {
    const links = [...document.querySelectorAll("#caminhos .atlas-intent__tabs a")];
    const atual = Math.max(0, links.findIndex((item) => item.getAttribute("aria-selected") === "true"));
    const alvo = links[(atual + Number(botao.dataset.pracaPasso) + links.length) % links.length];
    alvo?.click();
    alvo?.scrollIntoView({ inline: "center", block: "nearest" });
  });
});

document.querySelectorAll("[data-oracle-passo]").forEach((botao) => {
  botao.addEventListener("click", () => {
    const leitura = document.querySelector("[data-oracle-reading]");
    if (!(leitura instanceof HTMLSelectElement) || leitura.options.length < 2) return;
    const salto = Number(botao.dataset.oraclePasso);
    leitura.selectedIndex = (leitura.selectedIndex + salto + leitura.options.length) % leitura.options.length;
    leitura.dispatchEvent(new Event("change", { bubbles: true }));
  });
});

function publicarContexto(detail) {
  const caixa = document.querySelector("[data-cine-ligacao]");
  const texto = caixa?.querySelector("[data-cine-ligacao-texto]");
  const link = caixa?.querySelector("[data-cine-ligacao-link]");
  if (!caixa || !texto || !(link instanceof HTMLAnchorElement) || !detail?.href) return;
  texto.textContent = detail.texto || "";
  link.href = detail.href;
  link.textContent = detail.rotulo || "Continuar";
  caixa.hidden = false;
}
document.addEventListener("cine-contexto", (evento) => publicarContexto(evento.detail));

const contextosAstro = {
  ceu: ["#ceu-de-agora", "Abrir o Céu de Agora"],
  relacoes: ["#caminho-escuta", "Caminho da escuta"],
  carreira: ["#caminho-carreira", "Caminho da carreira"],
  cidade: ["recepcao.html#fale-conosco", "Perguntar à Recepção"],
};
document.querySelectorAll("[data-atlas-astro-choice]").forEach((botao) => {
  botao.addEventListener("click", () => {
    const par = contextosAstro[botao.dataset.atlasAstroChoice];
    if (par) publicarContexto({ texto: botao.textContent.trim(), href: par[0], rotulo: par[1] });
  });
});

const leque = document.querySelector("[data-cine-leque]");
function oraculosDoAcervo() {
  return [...document.querySelectorAll("#care-oracle-list a")].map((link) => ({
    id: (link.hash || "").replace("#", ""),
    nome: link.textContent.trim(),
  })).filter((item) => item.id && item.nome);
}
function pintarLeque() {
  if (!leque) return;
  const itens = oraculosDoAcervo();
  if (!itens.length) return;
  const leitura = document.querySelector("[data-oracle-reading]");
  const atual = leitura instanceof HTMLSelectElement ? leitura.value : itens[0].id;
  let centro = Math.max(0, itens.findIndex((item) => item.id === atual));
  if (centro < 0) centro = 0;
  const janelaItens = [];
  for (let deslocamento = -4; deslocamento <= 4; deslocamento += 1) {
    janelaItens.push(itens[(centro + deslocamento + itens.length) % itens.length]);
  }
  leque.replaceChildren(...janelaItens.map((item, indice) => {
    const botao = document.createElement("button");
    botao.type = "button";
    botao.textContent = item.nome;
    botao.dataset.id = item.id;
    botao.style.backgroundImage = `linear-gradient(180deg, transparent 18%, #100e0cd6 76%), url("media/oraculos-reais/${item.id}.webp")`;
    botao.style.backgroundSize = "cover";
    botao.style.backgroundPosition = "center";
    botao.setAttribute("aria-pressed", String(item.id === atual));
    const giro = (indice - 4) * 7;
    botao.style.setProperty("--giro", `${giro}deg`);
    botao.style.setProperty("--sobe", `${Math.abs(indice - 4) * 10}px`);
    return botao;
  }));
}
leque?.addEventListener("click", (evento) => {
  const botao = evento.target.closest("button");
  const leitura = document.querySelector("[data-oracle-reading]");
  if (!botao || !(leitura instanceof HTMLSelectElement)) return;
  if (![...leitura.options].some((opcao) => opcao.value === botao.dataset.id)) return;
  leitura.value = botao.dataset.id;
  leitura.dispatchEvent(new Event("change", { bubbles: true }));
  publicarContexto({ texto: botao.textContent.trim(), href: `oraculos.html#${botao.dataset.id}`, rotulo: "Abrir a ficha" });
  pintarLeque();
});
const leituraInicial = document.querySelector("[data-oracle-reading]");
leituraInicial?.addEventListener("change", pintarLeque);
if (leituraInicial) new MutationObserver(pintarLeque).observe(leituraInicial, { childList: true });
pintarLeque();

if (percurso && seda) {
  frente = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  frente.setAttribute("class", "cine-fita cine-fita--frente");
  frente.setAttribute("viewBox", "0 0 1000 130");
  frente.setAttribute("preserveAspectRatio", "none");
  frente.setAttribute("aria-hidden", "true");
  frenteSeda = document.createElementNS("http://www.w3.org/2000/svg", "path");
  frenteSeda.setAttribute("fill", "url(#cine-ouro)");
  frente.append(frenteSeda);
  document.body.append(frente);
  marcarQualidade();
  new MutationObserver(marcarQualidade).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  estreito.addEventListener("change", marcarQualidade);
  janela.addEventListener("pointermove", (evento) => {
    if (evento.pointerType !== "mouse" || document.documentElement.dataset.cine !== "high" || quieto()) return;
    janela.style.setProperty("--px", ((evento.clientX / innerWidth - .5) * 8).toFixed(1) + "px");
    janela.style.setProperty("--py", ((evento.clientY / innerHeight - .5) * 8).toFixed(1) + "px");
  });
  window.addEventListener("scroll", () => pedir(), { passive: true });
  window.addEventListener("resize", () => pedir());
  document.addEventListener("visibilitychange", () => { if (!document.hidden) quadro = requestAnimationFrame(ciclo); });
  reduzir.addEventListener("change", () => { cancelAnimationFrame(quadro); quadro = requestAnimationFrame(ciclo); });
  pausa?.addEventListener("click", () => {
    cancelAnimationFrame(quadro);
    quadro = requestAnimationFrame(ciclo);
  });
  quadro = requestAnimationFrame(ciclo);
}
