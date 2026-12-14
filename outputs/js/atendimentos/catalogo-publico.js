import { normalizeResourceQuery } from "../home/section-resources.js";

export function filtrarOfertas(ofertas, busca, modalidade, profissional = "") {
  const termos = normalizeResourceQuery(busca).match(/[\p{L}\p{N}]+/gu) || [];
  return ofertas.filter((oferta) => {
    const texto = normalizeResourceQuery([oferta.service, oferta.summary, oferta.modality, ...oferta.professionals].join(" "));
    return (!modalidade || oferta.modality === modalidade) && (!profissional || oferta.professionals.includes(profissional)) && termos.every((termo) => texto.includes(termo));
  });
}

export function encontrarOfertasExatas(ofertas, nome) {
  const procurado = normalizeResourceQuery(nome);
  return ofertas.filter((oferta) => normalizeResourceQuery(oferta.service) === procurado);
}

export async function buscarOfertasPublicas() {
  const { criarRestPublico } = await import("../supabase/rest.js");
  const ofertas = await criarRestPublico().rpc("list_public_appointment_offerings");
  if (!Array.isArray(ofertas)) throw new TypeError("Catálogo inválido");
  return ofertas;
}

export function renderizarOfertas(raiz, resultados, estado) {
  const status = raiz.querySelector("[data-care-catalog-status]");
  const lista = raiz.querySelector("[data-care-catalog-list]");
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
  const mensagens = {
    carregando: "Buscando ofertas publicadas…",
    indisponivel: "O catálogo de ofertas está indisponível. Consulte o Meu Potala ou a Recepção.",
    vazio: "Ainda não há ofertas divulgadas nesta página. Consulte o Meu Potala ou a Recepção.",
  };
  status.textContent = mensagens[estado] || (resultados.length
    ? resultados.length === 1 ? "1 oferta encontrada." : resultados.length + " ofertas encontradas."
    : "Nenhuma oferta publicada corresponde à busca. A Recepção pode ajudar você.");
}
