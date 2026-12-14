// Contraste reforçado: quando a pessoa liga a opção no Rodapé Vivo, cada texto cuja cor
// fica fraca sobre o fundo é escurecido (ou clareado, em fundo escuro) só o bastante para
// chegar ao contraste mínimo, mantendo o tom. Nada é gravado, enviado ou consultado:
// só o estilo em linha dos elementos muda, e tudo volta ao que era ao desligar.
//
// Limites assumidos: texto sobre foto ou gradiente não é medido (não há como saber a cor
// do fundo); textos decorativos (aria-hidden) e os já quase invisíveis de propósito ficam
// como estão.

export const CONTRASTE_NORMAL = 7;
export const CONTRASTE_GRANDE = 4.5;
const ATRIBUTO = "data-rv-cor";
const IGNORAR = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "PATH", "CANVAS", "IFRAME", "TEXTAREA", "INPUT", "SELECT", "OPTION"]);

export function lerCor(texto) {
  const m = /^rgba?\(([^)]+)\)$/.exec(String(texto || "").trim());
  if (!m) return null;
  const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (p.length < 3 || p.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
  return { r: p[0], g: p[1], b: p[2], a: p.length > 3 && Number.isFinite(p[3]) ? p[3] : 1 };
}

export function luminancia({ r, g, b }) {
  const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function sobrepor(frente, fundo, alfa = frente.a ?? 1) {
  return {
    r: frente.r * alfa + fundo.r * (1 - alfa),
    g: frente.g * alfa + fundo.g * (1 - alfa),
    b: frente.b * alfa + fundo.b * (1 - alfa),
    a: 1,
  };
}

export function razao(a, b) {
  const l1 = luminancia(a);
  const l2 = luminancia(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function minimoPara({ tamanhoPx, peso }) {
  const grande = tamanhoPx >= 24 || (tamanhoPx >= 18.66 && peso >= 700);
  return grande ? CONTRASTE_GRANDE : CONTRASTE_NORMAL;
}

/**
 * Cor mais próxima da original (mesmo tom) que atinge o contraste mínimo sobre o fundo.
 * Devolve null se já atinge, e a própria cor extrema (preto ou branco) se nem ela alcança.
 * `opacidade` é a opacidade acumulada do elemento: ela entra na conta.
 */
export function corAjustada(frente, fundo, minimo, opacidade = 1) {
  const alfa = (frente.a ?? 1) * opacidade;
  const efetiva = (c) => sobrepor(c, fundo, alfa);
  if (razao(efetiva(frente), fundo) >= minimo) return null;
  const alvo = luminancia(fundo) > 0.18 ? { r: 0, g: 0, b: 0 } : { r: 255, g: 255, b: 255 };
  const misturar = (t) => ({
    r: frente.r + (alvo.r - frente.r) * t,
    g: frente.g + (alvo.g - frente.g) * t,
    b: frente.b + (alvo.b - frente.b) * t,
    a: 1,
  });
  if (razao(efetiva(misturar(1)), fundo) < minimo) return { r: alvo.r, g: alvo.g, b: alvo.b };
  let baixo = 0;
  let alto = 1;
  for (let i = 0; i < 22; i += 1) {
    const meio = (baixo + alto) / 2;
    if (razao(efetiva(misturar(meio)), fundo) >= minimo) alto = meio; else baixo = meio;
  }
  const c = misturar(alto);
  return { r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b) };
}

function fundoDe(el, janela) {
  const pilha = [];
  let opaco = false;
  let solto = false; // fixo, sticky ou absoluto: o que há atrás dele muda conforme a página
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const cs = janela.getComputedStyle(n);
    if (cs.backgroundImage && cs.backgroundImage !== "none") return null;
    if (cs.position === "fixed" || cs.position === "sticky" || cs.position === "absolute") solto = true;
    const c = lerCor(cs.backgroundColor);
    if (c && c.a > 0) { pilha.push(c); if (c.a >= 1) { opaco = true; break; } }
  }
  if (!opaco && solto) return null;
  let base = { r: 255, g: 255, b: 255, a: 1 };
  for (let i = pilha.length - 1; i >= 0; i -= 1) base = sobrepor(pilha[i], base);
  return base;
}

function opacidadeDe(el, janela) {
  let o = 1;
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const v = parseFloat(janela.getComputedStyle(n).opacity);
    if (Number.isFinite(v)) o *= v;
  }
  return o;
}

function temTextoProprio(el) {
  for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim().length > 1) return true;
  return false;
}

export function reforcarContraste(doc) {
  const janela = doc?.defaultView;
  if (!janela || !doc.body) return 0;
  // Parte sempre das cores originais: o fundo pode ter mudado (menu que escurece ao rolar,
  // cartão que abre). Tudo acontece no mesmo instante, sem piscar na tela.
  restaurarContraste(doc);
  let ajustados = 0;
  for (const el of doc.body.querySelectorAll("*")) {
    if (IGNORAR.has(el.tagName.toUpperCase()) || !temTextoProprio(el)) continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    const cs = janela.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const frente = lerCor(cs.color);
    const fundo = fundoDe(el, janela);
    if (!frente || !fundo) continue;
    const opacidade = opacidadeDe(el, janela);
    if (opacidade < 0.05) continue;
    const atual = razao(sobrepor(frente, fundo, frente.a * opacidade), fundo);
    if (atual < 1.2) continue; // quase invisível de propósito (marca-d'água, desenho)
    const minimo = minimoPara({ tamanhoPx: parseFloat(cs.fontSize), peso: parseInt(cs.fontWeight, 10) || 400 });
    const nova = corAjustada(frente, fundo, minimo, opacidade);
    if (!nova) continue;
    const anterior = `${el.style.getPropertyValue("color")}|${el.style.getPropertyPriority("color")}`;
    el.setAttribute(ATRIBUTO, anterior);
    el.style.setProperty("color", `rgb(${nova.r}, ${nova.g}, ${nova.b})`, "important");
    ajustados += 1;
  }
  return ajustados;
}

export function restaurarContraste(doc) {
  let n = 0;
  for (const el of doc.querySelectorAll(`[${ATRIBUTO}]`)) {
    const [valor, prioridade] = (el.getAttribute(ATRIBUTO) || "|").split("|");
    if (valor) el.style.setProperty("color", valor, prioridade || ""); else el.style.removeProperty("color");
    el.removeAttribute(ATRIBUTO);
    n += 1;
  }
  return n;
}

let observador = null;
let agendado = null;
let ouvintes = null;

export function ativarContraste(doc) {
  const janela = doc?.defaultView;
  if (!janela) return;
  const rodar = () => { agendado = null; try { reforcarContraste(doc); } catch { /* a página segue como está */ } };
  const agendar = () => { if (agendado == null) agendado = janela.setTimeout(rodar, 250); };
  rodar();
  janela.setTimeout(rodar, 1200); // conteúdo que chega depois (listas, cartões)
  if (!ouvintes) {
    ouvintes = [["scroll", { passive: true }], ["transitionend", true], ["animationend", true]];
    for (const [tipo, opcao] of ouvintes) janela.addEventListener(tipo, agendar, opcao);
    ouvintes.agendar = agendar;
  }
  if (!observador && janela.MutationObserver) {
    observador = new janela.MutationObserver(agendar);
    observador.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", "open"] });
  }
}

export function desativarContraste(doc) {
  if (observador) { observador.disconnect(); observador = null; }
  const janela = doc?.defaultView;
  if (agendado != null && janela) { janela.clearTimeout(agendado); agendado = null; }
  if (ouvintes && janela) {
    for (const [tipo, opcao] of ouvintes) janela.removeEventListener(tipo, ouvintes.agendar, opcao);
    ouvintes = null;
  }
  try { restaurarContraste(doc); } catch { /* nada a desfazer */ }
}
