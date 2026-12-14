// Rodapé Vivo das páginas internas: contato, mapa, dúvidas e sugestões, acessibilidade.
//
// Aprimoramento progressivo: o rodapé que cada página já tem não é alterado.
// Este módulo acrescenta uma faixa logo depois dele. Nada aqui consulta ou grava
// no banco; as únicas gravações são a preferência de leitura, no navegador da
// própria pessoa. Qualquer falha deixa a página exatamente como estava.

import { ativarContraste, desativarContraste } from "./contraste-reforcado.js";
import { emailValido, enviarAviseMe } from "./avise-me.js";

export const CONTATO = Object.freeze({
  email: "contato@institutopotala.com",
  whatsapp: "5519997766131",
  telefone: "(19) 3834-6147",
  telefoneLink: "tel:+551938346147",
  endereco: "Rua 24 de Maio, 748, Centro, Indaiatuba, SP",
});

export const CHAVE_PREFERENCIAS = "potala:leitura";
export const RODAPES_CONHECIDOS = [
  ".guided-footer", ".photo-footer", ".editorial-footer", ".com-footer",
  ".care-footer", ".reception-footer", ".about-footer", ".cad-rodape",
].join(",");

const PADRAO = Object.freeze({ texto: 0, links: false, movimento: false, contraste: false });

export function normalizarPreferencias(bruto) {
  const p = bruto && typeof bruto === "object" ? bruto : {};
  const texto = Number.isInteger(p.texto) && p.texto >= 0 && p.texto <= 2 ? p.texto : 0;
  return { texto, links: p.links === true, movimento: p.movimento === true, contraste: p.contraste === true };
}

export function classesDasPreferencias(prefs) {
  const p = normalizarPreferencias(prefs);
  const classes = [];
  if (p.texto > 0) classes.push(`rv-texto-${p.texto}`);
  if (p.links) classes.push("rv-links");
  if (p.movimento) classes.push("rv-sem-movimento");
  if (p.contraste) classes.push("rv-contraste");
  return classes;
}

export function linkDoWhatsapp(texto) {
  return `https://wa.me/${CONTATO.whatsapp}?text=${encodeURIComponent(texto)}`;
}

export function linkDoEmail(assunto) {
  return `mailto:${CONTATO.email}?subject=${encodeURIComponent(assunto)}`;
}

export function linkDoMapa() {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(CONTATO.endereco)}`;
}

function lerPreferencias(storage) {
  try {
    return normalizarPreferencias(JSON.parse(storage.getItem(CHAVE_PREFERENCIAS) || "null"));
  } catch {
    return { ...PADRAO };
  }
}

function gravarPreferencias(storage, prefs) {
  try {
    storage.setItem(CHAVE_PREFERENCIAS, JSON.stringify(normalizarPreferencias(prefs)));
  } catch {
    /* sem armazenamento: a preferência vale só até fechar a página */
  }
}

const TODAS = ["rv-texto-1", "rv-texto-2", "rv-links", "rv-sem-movimento", "rv-contraste"];

export function aplicarPreferencias(doc, prefs) {
  const raiz = doc.documentElement;
  raiz.classList.remove(...TODAS);
  raiz.classList.add(...classesDasPreferencias(prefs));
}

// O ajuste de cor por texto precisa de um documento de verdade (janela e estilos calculados).
function aplicarContraste(doc, ligado) {
  if (!doc?.defaultView || !doc.body) return;
  if (ligado) ativarContraste(doc); else desativarContraste(doc);
}

function carregarCss(doc) {
  if (doc.querySelector("link[data-rodape-vivo-css]")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL("../../css/rodape-vivo.css", import.meta.url).href;
  link.setAttribute("data-rodape-vivo-css", "");
  doc.head.appendChild(link);
}

function el(doc, tag, { classe, texto, attrs } = {}) {
  const n = doc.createElement(tag);
  if (classe) n.className = classe;
  if (texto != null) n.textContent = texto;
  for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
  return n;
}

function ancora(doc, texto, href, { externo = false } = {}) {
  const a = el(doc, "a", { texto, attrs: { href } });
  if (externo) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
  return a;
}

function colunaContato(doc) {
  const c = el(doc, "section", { classe: "rodape-vivo__col", attrs: { "aria-labelledby": "rv-contato" } });
  c.append(el(doc, "h2", { texto: "Fale com o Instituto", attrs: { id: "rv-contato" } }));
  const ul = el(doc, "ul");
  for (const [texto, href] of [
    [CONTATO.email, linkDoEmail("Contato pelo site")],
    ["WhatsApp", linkDoWhatsapp("Olá! Gostaria de falar com o Instituto Potala.")],
    [CONTATO.telefone, CONTATO.telefoneLink],
  ]) {
    const li = el(doc, "li");
    li.append(ancora(doc, texto, href, { externo: href.startsWith("https:") }));
    ul.append(li);
  }
  c.append(ul);
  c.append(el(doc, "address", { texto: `${CONTATO.endereco}. ` }));
  c.querySelector("address").append(ancora(doc, "Ver no mapa", linkDoMapa(), { externo: true }));
  return c;
}

function colunaDuvidas(doc) {
  const c = el(doc, "section", { classe: "rodape-vivo__col", attrs: { "aria-labelledby": "rv-duvidas" } });
  c.append(el(doc, "h2", { texto: "Dúvidas e sugestões", attrs: { id: "rv-duvidas" } }));
  c.append(el(doc, "p", { texto: "Conte o que faltou, o que ficou confuso ou o que poderia melhorar. A mensagem só é enviada por você, pelo seu e-mail ou WhatsApp." }));
  const ul = el(doc, "ul");
  for (const [texto, href, externo] of [
    ["Enviar por e-mail", linkDoEmail("Dúvida ou sugestão sobre o site"), false],
    ["Enviar pelo WhatsApp", linkDoWhatsapp("Olá! Tenho uma dúvida ou sugestão sobre o site do Instituto Potala."), true],
    ["Para empresas e equipes", "para-empresas.html", false],
  ]) {
    const li = el(doc, "li");
    li.append(ancora(doc, texto, href, { externo }));
    ul.append(li);
  }
  c.append(ul);
  return c;
}

function colunaAcessibilidade(doc, storage) {
  let prefs = lerPreferencias(storage);
  const c = el(doc, "section", { classe: "rodape-vivo__col", attrs: { "aria-labelledby": "rv-acessibilidade" } });
  c.append(el(doc, "h2", { texto: "Acessibilidade", attrs: { id: "rv-acessibilidade" } }));
  c.append(el(doc, "p", { texto: "Ajuste a leitura deste navegador. A escolha fica guardada só aqui." }));

  const grupo = el(doc, "div", { classe: "rodape-vivo__tamanhos", attrs: { role: "group", "aria-label": "Tamanho do texto" } });
  const tamanhos = [["A", "Texto padrão"], ["A+", "Texto maior"], ["A++", "Texto bem maior"]].map(([rotulo, nome], i) => {
    const b = el(doc, "button", { texto: rotulo, attrs: { type: "button", "aria-label": nome, "data-rv-texto": String(i) } });
    grupo.append(b);
    return b;
  });
  c.append(grupo);

  const opcoes = {};
  for (const [chave, rotulo] of [["contraste", "Contraste reforçado"], ["links", "Sublinhar os links"], ["movimento", "Reduzir animações"]]) {
    const label = el(doc, "label", { classe: "rodape-vivo__opcao" });
    const input = el(doc, "input", { attrs: { type: "checkbox", "data-rv-opcao": chave } });
    label.append(input, el(doc, "span", { texto: rotulo }));
    c.append(label);
    opcoes[chave] = input;
  }
  const restaurar = el(doc, "button", { classe: "rodape-vivo__restaurar", texto: "Restaurar o padrão", attrs: { type: "button" } });
  c.append(restaurar);

  const sincronizar = () => {
    tamanhos.forEach((b, i) => b.setAttribute("aria-pressed", String(prefs.texto === i)));
    opcoes.contraste.checked = prefs.contraste;
    opcoes.links.checked = prefs.links;
    opcoes.movimento.checked = prefs.movimento;
    aplicarPreferencias(doc, prefs);
    aplicarContraste(doc, prefs.contraste);
  };
  const mudar = (novo) => { prefs = normalizarPreferencias({ ...prefs, ...novo }); gravarPreferencias(storage, prefs); sincronizar(); };

  tamanhos.forEach((b, i) => b.addEventListener("click", () => mudar({ texto: i })));
  opcoes.contraste.addEventListener("change", () => mudar({ contraste: opcoes.contraste.checked }));
  opcoes.links.addEventListener("change", () => mudar({ links: opcoes.links.checked }));
  opcoes.movimento.addEventListener("change", () => mudar({ movimento: opcoes.movimento.checked }));
  restaurar.addEventListener("click", () => mudar({ ...PADRAO }));
  sincronizar();
  return c;
}

// "Quero voltar para…": atalhos para as portas principais, só links comuns.
// Fora daqui, de propósito: cadastro profissional (oculto) e Marketplace (é outro site).
export const DESTINOS_VOLTAR = Object.freeze([
  Object.freeze({ texto: "Travessia (início)", href: "travessia.html" }),
  Object.freeze({ texto: "Atendimentos", href: "atendimentos.html" }),
  Object.freeze({ texto: "Cursos", href: "cursos.html" }),
  Object.freeze({ texto: "Programação", href: "programacao.html" }),
  Object.freeze({ texto: "Atividades", href: "atividades.html" }),
  Object.freeze({ texto: "Arte e Cultura", href: "cultura.html" }),
  Object.freeze({ texto: "Blog", href: "blog.html" }),
  Object.freeze({ texto: "Revista", href: "revista.html" }),
]);

export function destinosVoltar(pagina = "") {
  const atual = String(pagina || "").split("?")[0].split("#")[0].split("/").pop();
  return DESTINOS_VOLTAR.filter((d) => d.href !== atual);
}

export function montarVoltar(doc, { pagina = "" } = {}) {
  const c = el(doc, "nav", { classe: "rodape-vivo__voltar", attrs: { "aria-labelledby": "rv-voltar" } });
  c.append(el(doc, "h2", { texto: "Quero voltar para…", attrs: { id: "rv-voltar" } }));
  const ul = el(doc, "ul");
  for (const d of destinosVoltar(pagina)) {
    const li = el(doc, "li");
    li.append(ancora(doc, d.texto, d.href));
    ul.append(li);
  }
  c.append(ul);
  return c;
}

export const ORIGEM_NOVIDADES = "avise-rodape";
const MSG_EMAIL_INVALIDO = "Informe um e-mail válido.";

// Linha "Quero receber novidades": o e-mail vai para a mesma lista do blog e do Avise-me
// (a gravação em si fica em avise-me.js; aqui só há a tela). A confirmação só aparece
// depois que o pedido foi aceito.
export function montarNovidades(doc, { rest } = {}) {
  const c = el(doc, "section", { classe: "rodape-vivo__novidades", attrs: { "aria-labelledby": "rv-novidades" } });
  c.append(el(doc, "h2", { texto: "Quero receber novidades", attrs: { id: "rv-novidades" } }));
  c.append(el(doc, "p", { texto: "Deixe seu e-mail e a equipe do Instituto avisa quando houver novas turmas, oficinas e encontros." }));

  const form = el(doc, "form", { classe: "rodape-vivo__form", attrs: { novalidate: "" } });
  const rotulo = el(doc, "label", { texto: "Seu e-mail", attrs: { for: "rv-novidades-email" } });
  const campo = el(doc, "input", {
    attrs: { id: "rv-novidades-email", type: "email", name: "email", autocomplete: "email", maxlength: "254", required: "", placeholder: "nome@exemplo.com" },
  });
  const botao = el(doc, "button", { texto: "Quero receber", attrs: { type: "submit" } });
  const status = el(doc, "p", { classe: "rodape-vivo__status", attrs: { role: "status", "aria-live": "polite" } });
  form.append(rotulo, campo, botao, status);
  c.append(form);
  c.append(el(doc, "p", { classe: "rodape-vivo__nota", texto: "Seu e-mail fica só com a equipe do Instituto e serve apenas para esses avisos. Não há cobrança." }));

  let enviando = false;
  form.addEventListener("submit", async (evento) => {
    evento.preventDefault();
    if (enviando) return;
    if (!emailValido(campo.value)) {
      status.textContent = MSG_EMAIL_INVALIDO;
      campo.setAttribute("aria-invalid", "true");
      campo.focus();
      return;
    }
    campo.removeAttribute("aria-invalid");
    enviando = true;
    botao.disabled = true;
    status.textContent = "Enviando…";
    try {
      await enviarAviseMe(campo.value, ORIGEM_NOVIDADES, { rest });
      form.reset();
      status.textContent = "Pronto. Vamos avisar você quando houver novidade.";
    } catch (erro) {
      status.textContent = erro?.message === MSG_EMAIL_INVALIDO ? erro.message : "Não foi possível registrar agora. Tente de novo em instantes.";
    } finally {
      enviando = false;
      botao.disabled = false;
    }
  });
  return c;
}

export function montarRodapeVivo({ doc = document, storage = globalThis.localStorage } = {}) {
  const salvas = lerPreferencias(storage || { getItem: () => null });
  aplicarPreferencias(doc, salvas);
  if (salvas.contraste) aplicarContraste(doc, true);
  if (doc.querySelector(".rodape-vivo")) return null;
  const rodape = doc.querySelector(RODAPES_CONHECIDOS);
  if (!rodape) return null;
  carregarCss(doc);
  const faixa = el(doc, "aside", { classe: "rodape-vivo", attrs: { "aria-label": "Contato e acessibilidade" } });
  const grade = el(doc, "div", { classe: "rodape-vivo__grade" });
  const armazenamento = storage || { getItem: () => null, setItem: () => {} };
  grade.append(colunaContato(doc), colunaDuvidas(doc), colunaAcessibilidade(doc, armazenamento), montarVoltar(doc, { pagina: doc.location?.pathname }), montarNovidades(doc));
  faixa.append(grade);
  rodape.after(faixa);
  return faixa;
}
