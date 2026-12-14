/*
 * AVISE-ME: a pessoa deixa o e-mail e a equipe do Instituto avisa quando
 * houver novidade. Vai para a mesma lista do blog (public.newsletter_subscriptions,
 * pela função subscribe_newsletter), que só a administração lê. Não cria tabela
 * nem migration.
 *
 * Aprimoramento progressivo: a página continua inteira sem este módulo. Todo
 * texto entra por textContent. A confirmação só aparece depois que o banco
 * aceitou o pedido. Repetir um e-mail responde igual a um e-mail novo (a função
 * do banco cuida disso), então ninguém descobre quem já está na lista.
 */
import { classificarOrigem } from "../supabase/ambiente.js";

export const ORIGEM_PADRAO = "avise-programacao";
const FORMATO_EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function emailValido(valor) {
  const e = String(valor || "").trim();
  return e.length > 0 && e.length <= 254 && FORMATO_EMAIL.test(e);
}

export function origemValida(origem) {
  return /^[a-z0-9][a-z0-9-]{0,39}$/.test(String(origem || ""));
}

export async function enviarAviseMe(email, origem = ORIGEM_PADRAO, { rest } = {}) {
  if (!emailValido(email)) throw new Error("Informe um e-mail válido.");
  if (!origemValida(origem)) throw new TypeError("Origem do aviso inválida.");
  if (!rest && classificarOrigem(globalThis.location?.origin || "") === "desconhecido") throw new Error("Envio indisponível nesta Preview.");
  const cliente = rest || (await import("../supabase/rest.js")).criarRestPublico();
  await cliente.rpc("subscribe_newsletter", { p_email: String(email).trim(), p_source: origem });
}

const el = (doc, tag, classe, texto) => {
  const n = doc.createElement(tag);
  if (classe) n.className = classe;
  if (texto != null && texto !== "") n.textContent = texto;
  return n;
};

export function montarAviseMe(doc, { origem = ORIGEM_PADRAO, kicker, titulo, texto, rest } = {}) {
  const secao = el(doc, "section", "avise-me");
  secao.setAttribute("aria-labelledby", "avise-me-titulo");
  secao.setAttribute("data-avise-me", "");

  const cabeca = el(doc, "div", "avise-me__cabeca");
  cabeca.appendChild(el(doc, "p", "avise-me__kicker", kicker));
  const h2 = el(doc, "h2", "avise-me__titulo", titulo);
  h2.id = "avise-me-titulo";
  cabeca.appendChild(h2);
  cabeca.appendChild(el(doc, "p", "avise-me__texto", texto));
  secao.appendChild(cabeca);

  const form = el(doc, "form", "avise-me__form");
  form.setAttribute("novalidate", "");
  const rotulo = el(doc, "label", "avise-me__rotulo", "Seu e-mail");
  rotulo.setAttribute("for", "avise-me-email");
  const campo = el(doc, "input", "avise-me__campo");
  campo.id = "avise-me-email";
  campo.type = "email";
  campo.name = "email";
  campo.autocomplete = "email";
  campo.maxLength = 254;
  campo.required = true;
  campo.placeholder = "nome@exemplo.com";
  const botao = el(doc, "button", "avise-me__botao", "Quero ser avisado");
  botao.type = "submit";
  const nota = el(doc, "p", "avise-me__nota", "Seu e-mail fica só com a equipe do Instituto e serve apenas para esses avisos. Não há cobrança.");
  const status = el(doc, "p", "avise-me__status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  form.append(rotulo, campo, botao, nota, status);
  secao.appendChild(form);

  let enviando = false;
  form.addEventListener("submit", async (evento) => {
    evento.preventDefault();
    if (enviando) return;
    if (!emailValido(campo.value)) {
      status.textContent = "Informe um e-mail válido.";
      campo.setAttribute("aria-invalid", "true");
      campo.focus();
      return;
    }
    campo.removeAttribute("aria-invalid");
    enviando = true;
    botao.disabled = true;
    status.textContent = "Enviando…";
    try {
      await enviarAviseMe(campo.value, origem, { rest });
      form.reset();
      status.textContent = "Pronto. Vamos avisar você quando houver novidade.";
    } catch (erro) {
      status.textContent = erro?.message === "Informe um e-mail válido." ? erro.message : "Não foi possível registrar agora. Tente de novo em instantes.";
    } finally {
      enviando = false;
      botao.disabled = false;
    }
  });
  return secao;
}

/* Insere o bloco antes de um elemento da página. Se faltar o ponto de encaixe ou algo falhar, a página fica como era. */
export function inserirAviseMe(doc, { antesDe, ...opcoes } = {}) {
  try {
    const alvo = doc.querySelector(antesDe);
    if (!alvo || doc.querySelector("[data-avise-me]")) return null;
    const secao = montarAviseMe(doc, opcoes);
    alvo.parentNode.insertBefore(secao, alvo);
    return secao;
  } catch {
    return null;
  }
}
