/*
 * MURAL DE LUZ: a pessoa deixa o primeiro nome e uma intenção. A equipe lê cada
 * mensagem ANTES de ela aparecer (situação "pending" até a administração aprovar).
 *
 * Aprimoramento progressivo: se a tabela ainda não existe no banco, se a origem é
 * desconhecida (Preview) ou se qualquer leitura falha, o bloco NÃO é montado e a
 * página fica como era. A confirmação só aparece depois que o banco aceitou.
 * Todo texto entra por textContent.
 */
import { classificarOrigem } from "../supabase/ambiente.js";

export const LIMITE_NOME = 40;
export const LIMITE_INTENCAO = 280;
export const MINIMO_INTENCAO = 3;

export function validarMensagem({ nome, intencao } = {}) {
  const n = String(nome ?? "").trim();
  const i = String(intencao ?? "").trim();
  const erros = {};
  if (!n) erros.nome = "Diga seu primeiro nome.";
  else if (n.length > LIMITE_NOME) erros.nome = `O nome pode ter até ${LIMITE_NOME} letras.`;
  if (i.length < MINIMO_INTENCAO) erros.intencao = "Escreva sua intenção.";
  else if (i.length > LIMITE_INTENCAO) erros.intencao = `A intenção pode ter até ${LIMITE_INTENCAO} letras.`;
  return erros;
}

export async function lerMural(rest) {
  const linhas = await rest.ler("mural_messages", {
    select: "id,author_name,intention,created_at",
    status: "eq.approved",
    order: "created_at.desc",
    limit: "30",
  });
  return (Array.isArray(linhas) ? linhas : [])
    .map((l) => ({ id: String(l.id), nome: String(l.author_name || "").slice(0, LIMITE_NOME), intencao: String(l.intention || "").slice(0, LIMITE_INTENCAO) }))
    .filter((l) => l.nome && l.intencao);
}

export async function enviarMensagem({ nome, intencao }, { rest } = {}) {
  const erros = validarMensagem({ nome, intencao });
  const primeiro = Object.values(erros)[0];
  if (primeiro) throw Object.assign(new Error(primeiro), { erros });
  await rest.inserir("mural_messages", { author_name: String(nome).trim(), intention: String(intencao).trim() });
}

const el = (doc, tag, classe, texto) => {
  const n = doc.createElement(tag);
  if (classe) n.className = classe;
  if (texto != null && texto !== "") n.textContent = texto;
  return n;
};

export function montarMural(doc, { mensagens = [], rest } = {}) {
  const secao = el(doc, "section", "mural-luz");
  secao.setAttribute("aria-labelledby", "mural-luz-titulo");
  secao.setAttribute("data-mural-de-luz", "");

  const cabeca = el(doc, "div", "mural-luz__cabeca");
  cabeca.appendChild(el(doc, "p", "mural-luz__kicker", "Mural de Luz"));
  const h2 = el(doc, "h2", "mural-luz__titulo", "Deixe um nome. Deixe uma intenção.");
  h2.id = "mural-luz-titulo";
  cabeca.appendChild(h2);
  cabeca.appendChild(el(doc, "p", "mural-luz__texto", "A equipe do Instituto lê cada mensagem antes de ela aparecer aqui."));
  secao.appendChild(cabeca);

  const lista = el(doc, "ul", "mural-luz__lista");
  lista.setAttribute("aria-label", "Intenções no mural");
  const desenhar = (itens) => {
    lista.replaceChildren();
    if (!itens.length) {
      const vazio = el(doc, "li", "mural-luz__vazio", "O mural ainda está vazio. Que a primeira luz seja a sua.");
      lista.appendChild(vazio);
      return;
    }
    for (const m of itens) {
      const li = el(doc, "li", "mural-luz__item");
      li.appendChild(el(doc, "p", "mural-luz__intencao", m.intencao));
      li.appendChild(el(doc, "p", "mural-luz__autor", m.nome));
      lista.appendChild(li);
    }
  };
  desenhar(mensagens);
  secao.appendChild(lista);

  const form = el(doc, "form", "mural-luz__form");
  form.setAttribute("novalidate", "");
  const rNome = el(doc, "label", "mural-luz__rotulo", "Seu primeiro nome");
  rNome.setAttribute("for", "mural-luz-nome");
  const nome = el(doc, "input", "mural-luz__campo");
  Object.assign(nome, { id: "mural-luz-nome", name: "nome", type: "text", maxLength: LIMITE_NOME, required: true, autocomplete: "given-name" });
  const rInt = el(doc, "label", "mural-luz__rotulo", "Sua intenção");
  rInt.setAttribute("for", "mural-luz-intencao");
  const intencao = el(doc, "textarea", "mural-luz__campo mural-luz__campo--texto");
  Object.assign(intencao, { id: "mural-luz-intencao", name: "intencao", maxLength: LIMITE_INTENCAO, required: true, rows: 4 });
  const botao = el(doc, "button", "mural-luz__botao", "Deixar minha intenção");
  botao.type = "submit";
  const nota = el(doc, "p", "mural-luz__nota", "Use só o primeiro nome e não escreva telefone, endereço ou links. Não há cobrança.");
  const status = el(doc, "p", "mural-luz__status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  form.append(rNome, nome, rInt, intencao, botao, nota, status);
  secao.appendChild(form);

  let enviando = false;
  form.addEventListener("submit", async (evento) => {
    evento.preventDefault();
    if (enviando) return;
    const erros = validarMensagem({ nome: nome.value, intencao: intencao.value });
    if (erros.nome || erros.intencao) {
      status.textContent = erros.nome || erros.intencao;
      (erros.nome ? nome : intencao).focus();
      return;
    }
    enviando = true;
    botao.disabled = true;
    status.textContent = "Enviando…";
    try {
      await enviarMensagem({ nome: nome.value, intencao: intencao.value }, { rest });
      form.reset();
      status.textContent = "Recebemos sua intenção. A equipe vai ler antes de ela aparecer no mural.";
    } catch {
      status.textContent = "Não foi possível enviar agora. Tente de novo em instantes.";
    } finally {
      enviando = false;
      botao.disabled = false;
    }
  });
  return secao;
}

/* Lê o mural e, só se a leitura der certo, insere o bloco antes do elemento indicado. Qualquer falha deixa a página como era. */
export async function iniciarMural(doc, { antesDe, rest } = {}) {
  try {
    const alvo = doc.querySelector(antesDe);
    if (!alvo || doc.querySelector("[data-mural-de-luz]")) return null;
    let cliente = rest;
    if (!cliente) {
      if (classificarOrigem(globalThis.location?.origin || "") === "desconhecido") return null;
      cliente = (await import("../supabase/rest.js")).criarRestPublico();
    }
    const mensagens = await lerMural(cliente);
    if (doc.querySelector("[data-mural-de-luz]")) return null;
    const secao = montarMural(doc, { mensagens, rest: cliente });
    alvo.parentNode.insertBefore(secao, alvo);
    return secao;
  } catch {
    return null;
  }
}
