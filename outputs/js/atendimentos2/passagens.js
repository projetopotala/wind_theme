import { animate } from "../../vendor/motion-scroll-15.0.2.js";
import { criarFundoCeleste } from "../atendimentos/fundo-celeste.js";
import { criarAguaDaPraca } from "./agua-da-praca.js";

const contraste = {
  caminhos: ["recorte", "#624b65", [255,216,177], -.43],
  acesso: ["venezianas", "#385d53", [198,232,191], .5],
  "primeiro-passo": ["fade", "#624750", [255,215,171], -.2],
  inicio: ["mistura", "#623e67", [255,203,160], .7],
  tecnicas: ["iris-click", "#734873", [255,192,177], -1],
  oraculos: ["portas", "#7a493d", [255,190,137], .85],
  astrologias: ["iris", "#404f86", [199,212,255], -.6],
  leituras: ["escalonada", "#65405d", [230,181,202], .42],
  "leitura-prevencao": ["recorte", "#655242", [234,209,162], -.45],
  "leitura-dores-humanas": ["fade", "#624756", [227,188,188], .41],
  "leitura-caminhos-de-cuidado": ["escalonada", "#51614a", [213,229,178], -.5],
  autoconhecimento: ["iris", "#644d70", [222,198,241], -.6],
  especiais: ["obturador", "#68483b", [255,202,153], .45],
  "banco-vivo": ["fade", "#694952", [254,204,196], .51],
  "referencias-do-repertorio": ["recorte", "#435e52", [200,233,188], -.5],
  recepcao: ["obturador", "#684458", [255,211,185], -.43],
  atendimento: ["varredura", "#355b60", [177,235,230], .55],
};
const reduzir = matchMedia("(prefers-reduced-motion: reduce)");
const completo = "inset(0% 0% 0% 0%)";
const diagonal = "polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%)";
const palco = document.querySelector("[data-transition]");
const plano = palco.querySelector("[data-transition-cover]");
const campo = criarFundoCeleste(palco.querySelector("canvas"), { transicao: true });
const ambiente = criarFundoCeleste(document.querySelector("[data-cosmos]"));
const aguaDaPraca = criarAguaDaPraca(document.querySelector("[data-praca-agua]"));
let primeira = true;
let temaAtual = "inicio";
let rolando = false;
let quadro;
let pedido;

export function semMovimento() {
  return reduzir.matches || document.body.hasAttribute("data-pausado") || Boolean(navigator.connection?.saveData);
}

export function atualizarCenario(id = temaAtual) {
  temaAtual = id;
  const [, , cor, direcao] = contraste[id];
  const movimento = !semMovimento() && !document.hidden;
  const praca = id === "caminhos";
  if (!praca) ambiente.configurar({ orbita: id === "inicio" ? .72 : 0, cor, direcao, rolagem: scrollY / innerHeight });
  ambiente.ativo(movimento && !praca);
  aguaDaPraca(movimento && praca);
}
window.addEventListener("scroll", () => {
  if (!quadro) quadro = requestAnimationFrame(() => { quadro = undefined; atualizarCenario(); });
}, { passive: true });
window.addEventListener("resize", () => atualizarCenario());
document.addEventListener("visibilitychange", () => atualizarCenario());
reduzir.addEventListener("change", () => atualizarCenario());

function retangulo(topo, direita, base, esquerda) {
  return `inset(${topo}% ${direita}% ${base}% ${esquerda}%)`;
}

function faixas(total, horizontal, padrao) {
  return Array.from({ length: total }, (_, i) => {
    const a = i * 100 / total;
    const b = (i + 1) * 100 / total;
    const aberta = horizontal ? retangulo(a, 0, 100-b, 0) : retangulo(0,100-b,0,a);
    if (padrao === "escalonada") return [retangulo(a,0,100-b,100), aberta, retangulo(a,100,100-b,0), i * .031];
    if (padrao === "obturador") {
      const borda = (a + b) / 2;
      const fechada = retangulo(0,100-borda,0,borda);
      return [fechada, aberta, fechada, i * .025];
    }
    if (padrao === "venezianas") return [retangulo(0,100-a,0,a), aberta, retangulo(0,100-b,0,b), i * .026];
    return i ? [retangulo(0,0,0,100), aberta, retangulo(0,0,0,100)]
      : [retangulo(0,100,0,0), aberta, retangulo(0,100,0,0)];
  });
}

function cortes(nome, ponto) {
  const origem = `${ponto?.x ?? 50}% ${ponto?.y ?? 51}%`;
  switch (nome) {
    case "fade": return [[completo, completo, completo]];
    case "iris-click": return [[`circle(0% at ${origem})`, `circle(160% at ${origem})`, `circle(0% at ${origem})`]];
    case "iris": return [["circle(0% at 50% 50%)", "circle(130% at 50% 50%)", "circle(0% at 50% 50%)"]];
    case "portas": return faixas(2, false, nome);
    case "escalonada": return faixas(6, true, nome);
    case "obturador": return faixas(7, false, nome);
    case "venezianas": return faixas(8, false, nome);
    case "varredura": return [["inset(100% 0% 0% 0%)", completo, "inset(0% 0% 100% 0%)"]];
    case "recorte": return [["polygon(100% 0%, 135% 0%, 100% 100%, 100% 100%)", diagonal, "polygon(0% 0%, 0% 0%, 0% 100%, -35% 100%)"]];
    case "pixels":
      return Array.from({ length: 20 }, (_, i) => {
        const y = Math.floor(i / 5) * 25, x = (i % 5) * 20;
        const ponto = retangulo(y + 12.5, 90-x, 87.5-y, x+10);
        return [ponto, retangulo(y,80-x,75-y,x), ponto, (i * 7 % 17) * .012];
      });
    default: return [["polygon(100% 0%, 130% 0%, 100% 100%, 100% 100%)", diagonal, "circle(0% at 51% 48%)", 0, "circle(140% at 51% 48%)"]];
  }
}

async function cruzar({ id, ponto, atualizar, efeito }) {
  if (semMovimento()) { atualizar(); return; }
  const [escolhido, fundo, cor, direcao] = contraste[id];
  const nome = efeito || escolhido;
  const orbital = primeira;
  primeira = false;
  const mascara = cortes(nome, ponto);
  const placas = mascara.map(() => {
    const el = document.createElement("div");
    el.style.gridArea = "1 / 1";
    return el;
  });
  plano.replaceChildren(...placas);
  palco.style.setProperty("--passagem", fundo);
  palco.dataset.transicao = nome;
  palco.dataset.fundo = orbital ? "orbita" : "estrelas";
  campo.configurar({ orbita: orbital ? 1 : 0, cor, direcao });
  const tempo = orbital ? .44 : .28;
  placas.forEach((el,i) => {
    el.style.clipPath = mascara[i][0];
    el.style.opacity = "0";
  });
  palco.querySelector("canvas").style.opacity = "0";
  palco.hidden = false;
  campo.ativo(true);
  let mostrou = false;
  try {
    await Promise.all([
      animate(palco.querySelector("canvas"), { opacity: [0,1] }, { duration: tempo + .08 }),
      ...placas.map((el,i) => animate(el, { clipPath: [mascara[i][0],mascara[i][1]], opacity: [.25,1] }, { duration: tempo, delay: mascara[i][3] || 0, ease:"easeInOut" })),
    ]);
    atualizar();
    mostrou = true;
    await Promise.all([
      animate(palco.querySelector("canvas"), {opacity:[1,0]}, {duration:orbital ? .66 : .5}),
      ...placas.map((el,i) => animate(el, { clipPath: [mascara[i][4] || mascara[i][1],mascara[i][2]], opacity:[1,0] }, { duration: orbital ? .56 : .44, delay: (mascara[i][3] || 0) * .6, ease:"easeOut" })),
    ]);
  } finally {
    if (!mostrou) atualizar();
    palco.hidden = true;
    plano.replaceChildren();
    campo.ativo(false);
  }
}

export async function passar(transicao) {
  pedido = transicao;
  if (rolando) return;
  rolando = true;
  try {
    while (pedido) {
      const atual = pedido;
      pedido = undefined;
      await cruzar(atual);
    }
  } finally {
    rolando = false;
  }
}

export function revelarNoLugar(elemento, efeito = "recorte") {
  if (semMovimento()) return;
  const [inicio, aberto] = cortes(efeito)[0];
  return animate(elemento,{ clipPath:[inicio,aberto], opacity:[.45,1] },{duration:.42,ease:"easeOut"});
}


export function mudarVenezianas(alvo, atualizar) {
  if (semMovimento()) { atualizar(); return; }
  const capa = document.createElement("div");
  capa.className = "p2-venezianas";
  capa.setAttribute("aria-hidden","true");
  const cortes = faixas(8, false, "venezianas");
  const lamelas = cortes.map(() => document.createElement("i"));
  capa.append(...lamelas);
  alvo.append(capa);
  let mostrou = false;
  Promise.all(lamelas.map((el,i) => animate(el, {clipPath: cortes[i].slice(0,2), opacity:[0,1]}, {duration:.2,delay:cortes[i][3],ease:"easeOut"})))
    .then(() => {
      atualizar();
      mostrou = true;
      return Promise.all(lamelas.map((el,i) => animate(el,{clipPath:cortes[i].slice(1,3),opacity:[1,0]}, {duration:.3,delay:cortes[i][3],ease:"easeInOut"})));
    }).finally(() => {
      capa.remove();
      if (!mostrou) atualizar();
    }).catch(() => {});
}
