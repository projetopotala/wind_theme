import { lerArtigosPublicados } from "../blog/artigos-publicados.js";
import { normalizeResourceQuery } from "../home/section-resources.js";

const PAGINAS_DE_CUIDADO = new Set(["atendimentos.html", "oraculos.html", "recepcao.html"]);
const CATEGORIAS_DE_CUIDADO = new Set(["terapias", "oraculos", "praticas"]);

function familia(post) {
  const texto = normalizeResourceQuery([post.title, post.category, ...(post.tags || [])].join(" "));
  return /\boracul|\btaro|\btarot|\brunas|\bbuzios/.test(texto) ? "oraculos" : "cuidado";
}

function pertinente(post) {
  return CATEGORIAS_DE_CUIDADO.has(normalizeResourceQuery(post.category))
    || (post.relatedPortal || []).some(({ href }) => {
      try {
        const url = new URL(href, "https://potala.invalid/");
        return url.origin === "https://potala.invalid" && PAGINAS_DE_CUIDADO.has(url.pathname.slice(1));
      } catch { return false; }
    });
}

export function selecionarLeituras(posts, agora = Date.now(), limite = 3) {
  if (!Array.isArray(posts)) return [];
  const vistos = new Set();
  const familias = new Set();
  return posts.filter((post) => {
    const publicadoEm = Date.parse(post.publishedAt || "");
    return post.status === "published" && post.slug && post.title && pertinente(post)
      && (!Number.isFinite(publicadoEm) || publicadoEm <= agora);
  }).sort((a, b) => String(b.publishedAt || "").localeCompare(String(a.publishedAt || "")))
    .filter((post) => {
      if (vistos.has(post.slug)) return false;
      vistos.add(post.slug);
      const grupo = familia(post);
      if (grupo === "oraculos" && familias.has(grupo)) return false;
      familias.add(grupo);
      return true;
    }).slice(0, limite);
}

export async function iniciarDescoberta(raiz = document.querySelector("[data-care-discovery]"), ler = lerArtigosPublicados) {
  if (!raiz) return [];
  const lista = raiz.querySelector("[data-care-discovery-list]");
  const fallback = raiz.querySelector("[data-care-discovery-fallback]");
  const publicados = await ler().catch(() => null);
  const escolhidos = selecionarLeituras(publicados);
  lista.replaceChildren(...escolhidos.map((post) => {
    const item = raiz.ownerDocument.createElement("li");
    const link = raiz.ownerDocument.createElement("a");
    link.href = "artigo.html?" + new URLSearchParams({ post: post.slug });
    link.textContent = post.title;
    item.append(link);
    return item;
  }));
  lista.hidden = escolhidos.length === 0;
  fallback.hidden = escolhidos.length > 0;
  return escolhidos;
}

if (typeof document !== "undefined") void iniciarDescoberta();
