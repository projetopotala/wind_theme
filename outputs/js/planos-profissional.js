/*
 * Cadastro público do profissional, com o plano escolhido.
 *
 * O pedido vai para public.site_interests (kind cadastro-profissional).
 * Não cria perfil, não publica e não cobra: a equipe confirma antes.
 */
import { CADASTRO_PROFISSIONAL_ATIVO } from "./shared/cadastro-profissional-ativo.js";
import { enviarInteresse } from "./shared/participacao.js";

export const PLANOS = Object.freeze([
  Object.freeze({
    id: "base",
    nome: "Diretório Base",
    grupos: Object.freeze(["base"]),
    precoNota: "Gratuito. Comissão ou split somente se atender.",
  }),
  Object.freeze({
    id: "vitrine",
    nome: "Plano Vitrine",
    grupos: Object.freeze(["vitrine"]),
    precoNota: "Faixa de referência: R$ 49 a R$ 79 por mês. O valor fechado volta com a equipe.",
  }),
  Object.freeze({
    id: "destaque",
    nome: "Destaque Total",
    grupos: Object.freeze(["vitrine", "destaque"]),
    precoNota: "Faixa de referência: R$ 129 a R$ 190 por mês. O valor fechado volta com a equipe.",
  }),
]);

const MODALIDADES = Object.freeze({
  presencial: "Presencial",
  online: "Online",
  "presencial-online": "Presencial e online",
});

const EXIBICAO = Object.freeze({
  nome: "Nome completo",
  inicial: "Nome e inicial",
});

const LIMITE = Object.freeze({
  nome: 80, email: 120, telefone: 40, cidade: 80, tecnica: 120,
  minibio: 400, terapias: 240, registro: 80, artigos: 240, produtos: 160,
});

const texto = (valor, max) => String(valor ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const emailValido = (valor) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valor);

export function montarCadastro(dados = {}) {
  const plano = PLANOS.find((item) => item.id === dados.plano);
  if (!plano) throw new TypeError("Escolha um plano.");
  const nome = texto(dados.nome, LIMITE.nome);
  if (nome.length < 2) throw new TypeError("Informe o nome.");
  const email = texto(dados.email, LIMITE.email).toLowerCase();
  if (!emailValido(email)) throw new TypeError("Informe um e-mail válido.");
  const tecnica = texto(dados.tecnica, LIMITE.tecnica);
  if (tecnica.length < 2) throw new TypeError("Informe a técnica principal.");
  const modalidade = MODALIDADES[dados.modalidade];
  if (!modalidade) throw new TypeError("Escolha a modalidade.");

  const details = { plano: plano.nome, nome, email, tecnica, modalidade };
  const telefone = texto(dados.telefone, LIMITE.telefone);
  const cidade = texto(dados.cidade, LIMITE.cidade);
  if (telefone) details.telefone = telefone;
  if (cidade) details.cidade = cidade;

  if (plano.id === "base") {
    const exibicao = EXIBICAO[dados.exibicao];
    if (!exibicao) throw new TypeError("Escolha como o nome aparece na lista.");
    details.exibicao = exibicao;
  } else {
    const minibio = texto(dados.minibio, LIMITE.minibio);
    if (minibio.length < 20) throw new TypeError("Escreva uma minibio de pelo menos uma frase.");
    const terapias = texto(dados.terapias, LIMITE.terapias);
    if (terapias.length < 2) throw new TypeError("Liste as terapias que você aplica.");
    details.minibio = minibio;
    details.terapias = terapias;
    const registro = texto(dados.registro, LIMITE.registro);
    if (registro) details.registro = registro;
  }

  if (plano.id === "destaque") {
    const artigos = texto(dados.artigos, LIMITE.artigos);
    if (artigos) details.artigos = artigos;
    if (dados.video === "sim" || dados.video === true) details.video = "Sim";
    const produtos = texto(dados.produtos, LIMITE.produtos);
    if (produtos) details.produtos = produtos;
  }

  if (JSON.stringify(details).length > 3500) throw new TypeError("O cadastro ficou longo demais. Encurte a minibio ou a lista de terapias.");
  return {
    kind: "cadastro-profissional",
    subject: `${plano.nome} · ${nome}`.slice(0, 160),
    details,
  };
}

function aplicarPlano(form) {
  const id = new FormData(form).get("plano") || "";
  const plano = PLANOS.find((item) => item.id === id);
  const grupos = plano?.grupos || [];
  form.querySelectorAll("[data-plano-campos]").forEach((bloco) => {
    const visivel = grupos.includes(bloco.dataset.planoCampos);
    bloco.hidden = !visivel;
    bloco.querySelectorAll("input, textarea, select").forEach((campo) => { campo.disabled = !visivel; });
  });
  const resumo = form.querySelector("[data-plano-resumo]");
  if (resumo) resumo.textContent = plano ? `${plano.nome}. ${plano.precoNota}` : "Escolha um plano para continuar.";
}

export function iniciarCadastro(doc = document) {
  if (!CADASTRO_PROFISSIONAL_ATIVO) return null; // cadastro desativado: nada e ligado nem enviado
  const form = doc.querySelector?.("[data-cadastro-profissional]");
  if (!form || form.dataset.ligado) return null;
  form.dataset.ligado = "1";
  const status = form.querySelector("[data-cadastro-status]");
  const botao = form.querySelector("[type=submit]");

  form.addEventListener("change", (evento) => {
    if (evento.target?.name !== "plano") return;
    aplicarPlano(form);
    const reduzir = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    form.querySelector(".cad-form")?.scrollIntoView({ behavior: reduzir ? "auto" : "smooth", block: "start" });
  });

  form.addEventListener("submit", async (evento) => {
    evento.preventDefault();
    if (!CADASTRO_PROFISSIONAL_ATIVO) return;
    if (!form.reportValidity()) return;
    if (botao) botao.disabled = true;
    if (status) status.textContent = "Enviando…";
    try {
      const interesse = montarCadastro(Object.fromEntries(new FormData(form)));
      await enviarInteresse(interesse);
      form.reset();
      aplicarPlano(form);
      if (status) status.textContent = "Pedido enviado. A equipe confirma o plano e o que entra no diretório antes de publicar. Nada foi cobrado.";
    } catch (error) {
      if (status) status.textContent = error?.message || "Não foi possível enviar agora.";
    } finally {
      if (botao) botao.disabled = false;
    }
  });

  aplicarPlano(form);
  return form;
}

if (globalThis.document?.querySelector?.("[data-cadastro-profissional]")) iniciarCadastro(globalThis.document);
