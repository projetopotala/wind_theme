import { animate } from "../../vendor/motion-scroll-15.0.2.js";
import { criarFundoCeleste } from "./fundo-celeste.js";

const atlas = document.querySelector("main.atlas");
const reduzir = matchMedia("(prefers-reduced-motion: reduce)");
const inteira = "inset(0% 0% 0% 0%)";
const pagina = ["página", "inset(0% 100% 0% 0%)", "inset(0% 0% 0% 100%)", "#282016", [246,204,153], .8];
const rotas = {
  "#inicio": ["cortina", "inset(0% 0% 100% 0%)", "inset(100% 0% 0% 0%)", "#14261b", [236,192,127], 1],
  "#caminhos": ["diagonal", "polygon(0 0, 0 0, 0 100%, 0 100%)", "polygon(125% 0, 125% 0, 100% 100%, 100% 100%)", "#13271e", [226,205,144], -.7],
  "#leituras-de-cuidado": pagina,
  "#orientacao": ["dissolver", inteira, inteira, "#182920", [228,212,176], -.2],
  "#explorar-atendimentos": ["janela", "inset(28% 25% 28% 25% round 3%)", "inset(28% 25% 28% 25% round 3%)", "#12231d", [176,224,209], .4],
  "#tecnicas": ["horizontal", "inset(0% 0% 0% 100%)", "inset(0% 100% 0% 0%)", "#12251e", [247,210,141], -.85],
  "#lista-oraculos": ["lâmina", "inset(100% 0% 0% 0%)", "inset(0% 0% 100% 0%)", "#30211a", [249,163,112], .75],
  "#astrologias": ["íris", "circle(0% at 65% 49%)", "circle(0% at 38% 50%)", "#111c30", [171,205,252], -.3],
  "#ceu-de-agora": ["íris", "circle(0% at 65% 49%)", "circle(0% at 38% 50%)", "#111c30", [171,205,252], -.3],
  "#catalogo": ["cortina", "inset(0% 0% 100% 0%)", "inset(100% 0% 0% 0%)", "#25281b", [241,212,155], .15],
};
const camada = document.createElement("div");
camada.className = "atd-passagem";
camada.hidden = true;
camada.setAttribute("aria-hidden", "true");
const tela = document.createElement("canvas");
camada.append(tela);
document.body.append(camada);
const fundoDaPassagem = criarFundoCeleste(tela, { transicao: true });
const capitulos = Object.keys(rotas).map(hash => [hash, document.getElementById(hash.slice(1))]).filter(([, el]) => el);
const fundoDaPagina = criarFundoCeleste(document.querySelector("[data-fundo-celeste]"));
const percurso = atlas.querySelector(".percurso");
const pausa = percurso.querySelector(".praca-pausa");
const preferencia = () => reduzir.matches || navigator.connection?.saveData || pausa.getAttribute("aria-pressed") === "true";
let quadro;
let noPercurso = true;
let primeira = true;
let pendente;
let executando = false;

function mudar(secao, hash, registrar, focar = true) {
  const limpeza = document.querySelector("[data-care-reset]");
  if (secao.hidden || (hash === "#ceu-de-agora" && secao.closest(".atlas-astro--filtrado"))) limpeza?.click();
  const busca = hash === "#explorar-atendimentos" ? document.getElementById("care-directory-query") : null;
  if (busca) document.getElementById("repertorio").open = true;
  if (registrar && location.hash !== hash) history.pushState({ ...history.state, potalaFicha: false }, "", hash);
  atlas.dataset.capituloAtivo = hash.slice(1);
  if (secao.matches("[data-capitulo-leitura]")) secao.open = true;
  const destino = busca || secao;
  destino.scrollIntoView({ block: "start", behavior: "instant" });
  if (!focar) return;
  const titulo = busca || (hash === "#ceu-de-agora" && document.querySelector("#ceu-de-agora-titulo")?.getClientRects().length
    ? document.querySelector("#ceu-de-agora-titulo")
    : secao.querySelector("h1,h2,h3,h4,summary") ?? secao);
  if (!titulo.hasAttribute("tabindex") && !busca) titulo.tabIndex = -1;
  titulo.focus({ preventScroll: true });
}

async function transicao({ hash, secao, registrar = true }) {
  if (preferencia()) {
    mudar(secao, hash, registrar);
    return;
  }
  const [nome, entrada, saida, fundo, cor, direcao] = rotas[hash] || (hash.startsWith("#categoria-") ? rotas["#tecnicas"] : pagina);
  const centro = nome === "íris" ? "circle(145% at 65% 49%)" : nome === "diagonal"
    ? "polygon(0 0, 126% 0, 100% 100%, 0 100%)"
    : nome === "janela" ? "inset(0% 0% 0% 0% round 0%)" : inteira;
  camada.hidden = false;
  camada.dataset.transicao = nome;
  camada.dataset.fundo = primeira ? "orbita" : "estrelas";
  camada.style.backgroundColor = fundo;
  fundoDaPassagem.configurar({ orbita: primeira ? 1 : 0, cor, direcao });
  fundoDaPassagem.ativo(true);
  const duracao = primeira ? [.46, .65] : [.34, .5];
  primeira = false;
  try {
    await animate(camada, { clipPath:[entrada, centro], opacity:[.3, 1] }, {duration:duracao[0], ease:"easeInOut"});
    mudar(secao, hash, registrar);
    await animate(camada, { clipPath:[centro, saida], opacity:[1, 0] }, {duration:duracao[1], ease:"easeOut"});
  } catch {
    mudar(secao, hash, registrar);
  } finally {
    fundoDaPassagem.ativo(false);
    camada.hidden = true;
  }
}

async function navegar(pedido) {
  pendente = pedido;
  if (executando) return;
  executando = true;
  while (pendente) {
    const atual = pendente;
    pendente = undefined;
    await transicao(atual);
  }
  executando = false;
}

document.addEventListener("click", evento => {
  if (evento.defaultPrevented || evento.button !== 0 || evento.metaKey || evento.ctrlKey || evento.shiftKey || evento.altKey) return;
  const link = evento.target.closest("a[href]");
  if (!link || !atlas.contains(link) || link.target || link.hasAttribute("download")
      || link.origin !== location.origin || link.pathname !== location.pathname
      || link.search !== location.search || link.hasAttribute("data-atlas-query")) return;
  const hash = link.hash;
  const secao = document.getElementById(hash.slice(1));
  if (!secao || (!Object.hasOwn(rotas, hash) && !secao.matches("[data-capitulo-leitura],.care-tecnicas-grupo"))) return;
  evento.preventDefault();
  navegar({hash, secao});
}, true);

function refletirRota() {
  const leitura = document.getElementById(location.hash.slice(1));
  if (leitura?.matches("[data-capitulo-leitura]")) leitura.open = true;
  if (!location.hash || Object.hasOwn(rotas, location.hash)) atlas.dataset.capituloAtivo = location.hash.slice(1) || "inicio";
}
function pintarAmbiente() {
  quadro = undefined;
  const linha = innerHeight * .32;
  const visiveis = capitulos
    .filter(([, el]) => el.getClientRects().length)
    .map(([hash, el]) => ({ hash, y: el.getBoundingClientRect().top }))
    .sort((a, b) => a.y - b.y);
  const atual = visiveis.findLast(({ y }) => y <= linha) || visiveis[0];
  if (!atual) return;
  const proximo = visiveis[visiveis.indexOf(atual) + 1];
  const fracao = proximo ? Math.max(0, 1 - (proximo.y - linha) / (innerHeight * .64)) : 0;
  const plano = hash => ({ cor: rotas[hash][4], direcao: rotas[hash][5], orbita: hash === "#inicio" || hash === "#caminhos" ? 1 : 0 });
  const origem = plano(atual.hash);
  const destino = proximo ? plano(proximo.hash) : origem;
  const entre = (de, para) => de + (para - de) * fracao;
  fundoDaPagina.configurar({
    cor: origem.cor.map((componente, i) => Math.round(entre(componente, destino.cor[i]))),
    direcao: entre(origem.direcao, destino.direcao),
    orbita: entre(origem.orbita, destino.orbita),
    rolagem: scrollY / Math.max(1, innerHeight),
  });
  percurso.dataset.ambiente = origem.orbita ? "orbita" : "estrelas";
  percurso.dataset.territorio = atual.hash.slice(1);
  fundoDaPagina.ativo(noPercurso && !document.hidden && !preferencia());
}

function atualizarAmbiente() {
  quadro ??= requestAnimationFrame(pintarAmbiente);
}
new IntersectionObserver(([entrada]) => {
  noPercurso = entrada.isIntersecting;
  atualizarAmbiente();
}).observe(percurso);
new ResizeObserver(atualizarAmbiente).observe(percurso);
window.addEventListener("scroll", atualizarAmbiente, { passive: true });
window.addEventListener("resize", atualizarAmbiente);
document.addEventListener("visibilitychange", atualizarAmbiente);
reduzir.addEventListener("change", atualizarAmbiente);
pausa.addEventListener("click", atualizarAmbiente);

let fichaTecnicaAberta = false;
const fichaTecnica = atlas.querySelector(".care-specialty") || document.querySelector(".care-specialty");
new MutationObserver(() => {
  if (fichaTecnica.open && fichaTecnica.hasAttribute("data-ficha-tecnica")) fichaTecnicaAberta = true;
  else if (fichaTecnicaAberta) setTimeout(() => { fichaTecnicaAberta = fichaTecnica.open && fichaTecnica.hasAttribute("data-ficha-tecnica"); }, 120);
}).observe(fichaTecnica, { attributes: true, attributeFilter: ["open"] });
window.addEventListener("hashchange", () => {
  refletirRota();
  atualizarAmbiente();
});
window.addEventListener("popstate", () => {
  const hash = location.hash || "#inicio";
  const secao = document.getElementById(hash.slice(1));
  if (secao && Object.hasOwn(rotas, hash) && !fichaTecnicaAberta) {
    navegar({ hash, secao, registrar: false });
  }
  refletirRota();
  atualizarAmbiente();
});
refletirRota();
if (location.hash && Object.hasOwn(rotas, location.hash) && performance.getEntriesByType("navigation")[0]?.type !== "back_forward") {
  const hashInicial = location.hash;
  // Aguarda fontes e o salto nativo para corrigir restauração de rolagem de uma visita anterior.
  document.fonts.ready.then(() => requestAnimationFrame(() => {
    if (location.hash === hashInicial && !executando) mudar(document.getElementById(hashInicial.slice(1)), hashInicial, false, false);
  }));
}
atualizarAmbiente();
