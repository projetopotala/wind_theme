import { animate, scroll } from "../../vendor/motion-scroll-15.0.2.js";

export function movimentoAtivo() {
  return !matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const revelacoes = new WeakMap();

export function revelarElemento(alvo, deslocamento = 12) {
  if (!alvo?.getClientRects().length || !movimentoAtivo()) return;
  revelacoes.get(alvo)?.cancel();
  revelacoes.set(alvo, animate(alvo, { opacity: [.5, 1], transform: [`translateY(${deslocamento}px)`, "none"] },
    {duration: .32, ease: "easeOut"}));
}

// Transporta uma superfície a partir da mesma posição que a pessoa acabou de tocar.
export function aproximar(origem, alvo, retornar = false) {
  if (!origem || !alvo || !movimentoAtivo()) return;
  const de = origem.getBoundingClientRect();
  const ate = alvo.getBoundingClientRect();
  if (!de.width || !ate.width || de.bottom < 0 || de.top > innerHeight) return;
  const escala = Math.min(de.width / ate.width, de.height / ate.height);
  const dx = de.left + de.width / 2 - ate.left - ate.width / 2;
  const dy = de.top + de.height / 2 - ate.top - ate.height / 2;
  const posicao = `translate(${dx}px,${dy}px) scale(${escala})`;
  return animate(alvo, {
    transform: retornar ? ["none", posicao] : [posicao, "none"],
    opacity: retornar ? [1, .35] : [.6, 1],
  }, {duration: retornar ? .24 : .44, ease: [.2, .72, .22, 1]});
}

export function ligarMargemAoMapa(secao) {
  const entrada = secao.querySelector(".care-astro-abertura");
  const carta = entrada.querySelector(".margem-leitura");
  const arco = secao.querySelector(".margem-arco");
  const mapa = secao.querySelector("[data-sky-chart]");
  const preferencia = matchMedia("(prefers-reduced-motion: reduce)");
  let desligar;
  let quadro;

  function montar() {
    quadro = 0;
    desligar?.();
    desligar = undefined;
    arco.hidden = true;
    if (preferencia.matches || !mapa.clientWidth || !carta.offsetWidth) return;
    const base = secao.getBoundingClientRect();
    const destino = mapa.getBoundingClientRect();
    const origem = carta.getBoundingClientRect();
    const inicioX = origem.left + origem.width / 2 - base.left;
    const inicioY = origem.top + origem.height / 2 - base.top;
    const fimX = destino.left + destino.width / 2 - base.left;
    const fimY = destino.top + destino.height / 2 - base.top;
    const diametro = destino.width * .876;
    const escala = Math.min(1, origem.width / diametro);
    arco.style.width = diametro + "px";
    arco.style.left = fimX - diametro / 2 + "px";
    arco.style.top = fimY - diametro / 2 + "px";
    arco.hidden = false;
    const animacao = animate(arco, {
      transform: [`translate(${inicioX - fimX}px,${inicioY - fimY}px) rotate(-40deg) scale(${escala})`, "none", "none"],
      opacity: [.15, .88, 0],
    }, {duration: 1, times: [0,.87,1], ease: "linear", autoplay:false});
    const cancelar = scroll(animacao, {target:secao, offset:[`${inicioY}px 85%`, `${fimY}px 48%`], trackContentSize:true});
    desligar = () => { animacao.cancel(); cancelar(); };
  }
  function medir() {
    if (!quadro) quadro = requestAnimationFrame(montar);
  }
  const tamanho = new ResizeObserver(medir);
  for (const elemento of [entrada, mapa, carta, secao]) tamanho.observe(elemento);
  preferencia.addEventListener("change", medir);
  window.addEventListener("resize", medir);
  medir();
}

