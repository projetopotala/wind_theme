import { normalizeResourceQuery } from "../home/section-resources.js";

export function filtrarOfertas(ofertas, busca, modalidade) {
  const termos = normalizeResourceQuery(busca).match(/[\p{L}\p{N}]+/gu) || [];
  return ofertas.filter((oferta) => {
    const texto = normalizeResourceQuery([oferta.service, oferta.summary, ...oferta.professionals].join(" "));
    return (!modalidade || oferta.modality === modalidade) && termos.every((termo) => texto.includes(termo));
  });
}

export async function iniciarCatalogo(raiz, buscar) {
  const status = raiz.querySelector("[data-care-catalog-status]");
  const lista = raiz.querySelector("[data-care-catalog-list]");
  const busca = raiz.querySelector("[data-care-query]");
  const modo = raiz.querySelector("[data-care-mode]");
  busca.value = new URLSearchParams(raiz.ownerDocument.location.search).get("busca") || "";
  status.textContent = "Buscando ofertas publicadas…";
  let ofertas;
  try {
    ofertas = await buscar();
    if (!Array.isArray(ofertas)) throw new TypeError("Catálogo inválido");
  } catch {
    status.textContent = "O catálogo está indisponível agora. Consulte o Meu Potala ou a Recepção.";
    return;
  }
  if (!ofertas.length) {
    status.textContent = "Ainda não há ofertas divulgadas nesta página. Consulte o Meu Potala ou a Recepção.";
    return;
  }

  const atualizar = () => {
    const resultados = filtrarOfertas(ofertas, busca.value, modo.value);
    const doc = raiz.ownerDocument;
    lista.replaceChildren(...resultados.map((oferta) => {
      const item = doc.createElement("li");
      const titulo = doc.createElement("h3");
      const detalhes = doc.createElement("p");
      const link = doc.createElement("a");
      titulo.textContent = oferta.service;
      detalhes.textContent = [oferta.modality === "online" ? "Online" : "Presencial", ...oferta.professionals].join(" · ");
      link.href = "/meu-potala/atendimentos?" + new URLSearchParams({ atendimento: oferta.id });
      link.textContent = "Solicitar atendimento";
      link.setAttribute("aria-label", "Solicitar atendimento de " + oferta.service);
      item.append(titulo, detalhes);
      if (oferta.summary) {
        const resumo = doc.createElement("p");
        resumo.textContent = oferta.summary;
        item.append(resumo);
      }
      item.append(link);
      return item;
    }));
    status.textContent = resultados.length
      ? resultados.length === 1 ? "1 oferta encontrada." : resultados.length + " ofertas encontradas."
      : "Nenhuma oferta publicada corresponde à busca. A Recepção pode ajudar você.";
  };

  raiz.querySelector("[data-care-catalog-filters]").hidden = false;
  busca.addEventListener("input", atualizar);
  modo.addEventListener("change", atualizar);
  atualizar();
}

const raiz = globalThis.document?.querySelector("[data-care-catalog]");
if (raiz) iniciarCatalogo(raiz, async () => {
  const { criarRestPublico } = await import("../supabase/rest.js");
  return criarRestPublico().rpc("list_public_appointment_offerings");
});
