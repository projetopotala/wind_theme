import { ligarMargemAoMapa, revelarElemento } from "./movimento.js";

const percurso = document.querySelector(".percurso");
const janela = percurso.querySelector(".percurso__janela");
const paisagem = janela.querySelector("img");
const movimentoReduzido = matchMedia("(prefers-reduced-motion: reduce)");
const pontos = [
  [document.querySelector("#inicio"), 0],
  [document.querySelector("#caminhos"), .18],
  [document.querySelector("#tecnicas"), .36],
  [document.querySelector("#lista-oraculos"), .59],
  [document.querySelector("#ceu-de-agora"), 1],
];
const agua = janela.querySelector("video");
const pausa = percurso.querySelector(".praca-pausa");
let pausado = false;
let proximo = false;
function atualizarAgua() {
  const suspenso = movimentoReduzido.matches || navigator.connection?.saveData;
  pausa.hidden = Boolean(suspenso);
  if (!proximo || pausado || suspenso || document.hidden) {
    agua.pause();
    return;
  }
  if (!agua.hasAttribute("src")) agua.src = agua.dataset.src;
  agua.play().catch(() => {});
}
agua.addEventListener("playing", () => agua.toggleAttribute("data-pronto", true));
pausa.addEventListener("click", () => {
  pausado = !pausado;
  pausa.setAttribute("aria-pressed", String(pausado));
  pausa.textContent = pausado ? "Retomar paisagem" : "Pausar paisagem";
  percurso.classList.toggle("paisagem-pausada", pausado);
  atualizarAgua();
});
new IntersectionObserver(([entrada]) => {
  proximo = entrada.isIntersecting;
  atualizarAgua();
}).observe(janela);
document.addEventListener("visibilitychange", atualizarAgua);
movimentoReduzido.addEventListener("change", atualizarAgua);
let quadro = 0;
let visivel = true;
let marcas = [];
let distancia = 0;

const previa = janela.querySelector(".praca-previa");
if (movimentoReduzido.matches || (location.hash && location.hash !== "#inicio")) previa.remove();
else previa.addEventListener("animationend", () => previa.remove(), { once: true });

function pintar() {
  quadro = 0;
  if (!visivel || movimentoReduzido.matches || !marcas.length) return;
  const y = scrollY + janela.clientHeight * .12;
  let posicao = marcas[0].posicao;
  for (let i = 1; i < marcas.length; i++) {
    const a = marcas[i - 1], b = marcas[i];
    const t = Math.min(1, Math.max(0, (y - a.y) / Math.max(1, b.y - a.y)));
    posicao = a.posicao + (b.posicao - a.posicao) * t;
    if (t < 1) break;
  }
  janela.style.setProperty("--camera-y", (-distancia * posicao).toFixed(1) + "px");
}
function atualizar() {
  if (!quadro && visivel && !movimentoReduzido.matches) quadro = requestAnimationFrame(pintar);
}
function medir() {
  distancia = Math.max(0, paisagem.clientHeight - janela.clientHeight);
  marcas = pontos.filter(([alvo]) => alvo.getClientRects().length)
    .map(([alvo, posicao]) => ({y: alvo.getBoundingClientRect().top + scrollY, posicao}));
  atualizar();
}
new ResizeObserver(medir).observe(percurso);
new IntersectionObserver(([entrada]) => {
  visivel = entrada.isIntersecting;
  janela.toggleAttribute("data-fora", !visivel);
  if (visivel) medir();
}).observe(percurso);
window.addEventListener("scroll", atualizar, {passive:true});
window.addEventListener("resize", medir);
movimentoReduzido.addEventListener("change", medir);
medir();

const repertorio = document.querySelector("#repertorio");
function revelar(hash) {
  if (hash === "#explorar-atendimentos") repertorio.open = true;
  const alvo = document.getElementById(hash.slice(1));
  for (let detalhe = alvo?.closest("details"); detalhe; detalhe = detalhe.parentElement?.closest("details")) detalhe.open = true;
}
document.addEventListener("click", evento => {
  const link = evento.target.closest("a");
  if (!link || evento.ctrlKey || evento.metaKey || evento.shiftKey || evento.altKey) return;
  if (link.hasAttribute("data-atlas-find") || link.hasAttribute("data-atlas-query")) repertorio.open = true;
  if (link.pathname === location.pathname && link.hash) revelar(link.hash);
}, true);
if (location.search) repertorio.open = true;
revelar(location.hash);
window.addEventListener("hashchange", () => revelar(location.hash));

// A entrada acontece enquanto o conteúdo já está legível e aceita foco.
const entradas = new IntersectionObserver(registros => {
  for (const registro of registros) {
    if (!registro.isIntersecting) continue;
    entradas.unobserve(registro.target);
    revelarElemento(registro.target, 18);
  }
}, {threshold:.08});
document.querySelectorAll(".atlas-section-head,.care-diretorio-grade > section > h3,.margem-oraculos,.oracle-gallery__spread,.care-sky__head,.atlas-welcome__copy,.atlas-access article,.atlas-booking__intro,.atlas-closing").forEach(alvo => entradas.observe(alvo));


ligarMargemAoMapa(document.getElementById("astrologias"));
