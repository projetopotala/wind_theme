import { iniciarBento } from "./bento.js";

/* Monta a grade "bento" da abertura de Técnicas, oráculos e astrologias a partir dos
   elementos que já existem no HTML (título, parágrafo, caminhos e leituras publicadas).
   Sem JavaScript, ou em caso de erro, a página continua exatamente como estava. */

const el = (tag, classe, texto) => {
  const n = document.createElement(tag);
  if (classe) n.className = classe;
  if (texto) n.textContent = texto;
  return n;
};

const decorar = (cartao) => {
  cartao.prepend(el("span", "care-bento__luz"));
  cartao.append(el("span", "care-bento__aro"), el("span", "care-bento__borda"));
};

const celula = (slot, cartao) => {
  decorar(cartao);
  const c = el("div", "care-bento__cell");
  c.dataset.slot = slot;
  c.append(cartao);
  return c;
};

const conteudo = (...filhos) => {
  const c = el("div", "care-bento__conteudo");
  c.append(...filhos);
  return c;
};

const cartaoLink = (a, kicker) => {
  const texto = a.textContent.trim();
  a.classList.add("care-bento__card");
  a.dataset.tipo = "link";
  const seta = el("span", "care-bento__seta", "↗");
  seta.setAttribute("aria-hidden", "true");
  const k = el("span", "care-bento__kicker", kicker);
  const topo = el("span", "care-bento__topo");
  topo.append(k, seta);
  a.replaceChildren(conteudo(topo, el("span", "care-bento__titulo", texto)));
  return a;
};

const maiuscula = (s) => s.charAt(0).toLocaleUpperCase("pt-BR") + s.slice(1);

function montar() {
  const diretorio = document.querySelector("[data-care-directory]");
  const intro = diretorio?.querySelector(".care-diretorio-intro");
  const nav = diretorio?.querySelector(".care-diretorio-entradas");
  const aside = diretorio?.querySelector(".care-descoberta-publicada");
  const titulo = intro?.querySelector("h2");
  const paragrafo = intro?.querySelector("p");
  const tituloAside = aside?.querySelector("h3");
  const textoAside = aside?.querySelector("p");
  const caminhos = nav ? Array.from(nav.querySelectorAll("a")) : [];
  const leituras = aside ? Array.from(aside.querySelectorAll("li")) : [];
  if (!titulo || !paragrafo || !tituloAside || !textoAside || caminhos.length !== 4 || leituras.length !== 2) return;
  if (!leituras.every((li) => li.querySelector("a"))) return;

  const cartaoIntro = el("div", "care-bento__card");
  cartaoIntro.dataset.tipo = "intro";
  cartaoIntro.append(conteudo(titulo, paragrafo));

  const cartaoNota = el("div", "care-bento__card");
  cartaoNota.dataset.tipo = "nota";
  cartaoNota.append(conteudo(tituloAside, textoAside));

  const celulas = [celula("intro", cartaoIntro)];
  caminhos.forEach((a, i) => celulas.push(celula("caminho", cartaoLink(a, String(i + 1).padStart(2, "0")))));
  celulas.push(celula("nota", cartaoNota));
  leituras.forEach((li, i) => {
    const link = li.querySelector("a");
    const resto = li.textContent.replace(link.textContent, "").replace(/^[\s,]+|[\s.]+$/g, "");
    celulas.push(celula(i === 0 ? "leitura" : "nucleo", cartaoLink(link, resto ? maiuscula(resto) : "Leitura")));
  });

  const raiz = el("div", "care-bento");
  raiz.setAttribute("role", "group");
  raiz.setAttribute("aria-label", "Caminhos de descoberta");
  raiz.append(...celulas);

  intro.before(raiz);
  intro.remove();
  nav.remove();
  aside.remove();
  iniciarBento(raiz, { raioLuz: 300 });
}

try {
  montar();
} catch {
  /* Mantém o HTML original. */
}
