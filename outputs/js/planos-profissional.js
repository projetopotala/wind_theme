/*
 * Cadastro público do profissional.
 *
 * O pedido vai para public.site_interests (kind cadastro-profissional).
 * Não cria perfil e não publica: a equipe confirma antes.
 */
import { CADASTRO_PROFISSIONAL_ATIVO } from "./shared/cadastro-profissional-ativo.js";
import { enviarInteresse } from "./shared/participacao.js";

const ESTADOS = new Set(["AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG", "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO"]);

const LIMITE = Object.freeze({
  nome: 80, email: 120, whatsapp: 40, cidade: 80, estado: 2,
  contato: 400, especialidades: 600, sobre: 1200,
});

const texto = (valor, max) => String(valor ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const emailValido = (valor) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valor);

export function montarCadastro(dados = {}) {
  const nome = texto(dados.nome, LIMITE.nome);
  if (nome.length < 2) throw new TypeError("Informe o nome.");
  const email = texto(dados.email, LIMITE.email).toLowerCase();
  if (!emailValido(email)) throw new TypeError("Informe um e-mail válido.");
  const whatsapp = texto(dados.whatsapp, LIMITE.whatsapp);
  if (whatsapp.replace(/\D/g, "").length < 10) throw new TypeError("Informe um WhatsApp com DDD.");
  const cidade = texto(dados.cidade, LIMITE.cidade);
  if (cidade.length < 2) throw new TypeError("Informe a cidade.");
  const estado = texto(dados.estado, LIMITE.estado).toUpperCase();
  if (!ESTADOS.has(estado)) throw new TypeError("Escolha o estado.");
  const especialidades = texto(dados.especialidades, LIMITE.especialidades);
  if (especialidades.length < 2) throw new TypeError("Conte suas especialidades.");
  const sobre = texto(dados.sobre, LIMITE.sobre);
  if (sobre.length < 20) throw new TypeError("Fale um pouco sobre você, em pelo menos uma frase.");

  const details = { nome, email, whatsapp, cidade, estado, especialidades, sobre };
  const contato = texto(dados.contato, LIMITE.contato);
  if (contato) details.contato = contato;

  if (JSON.stringify(details).length > 3500) throw new TypeError("O cadastro ficou longo demais. Encurte o texto sobre você.");
  return {
    kind: "cadastro-profissional",
    subject: `Cadastro · ${nome}`.slice(0, 160),
    details,
  };
}

export function iniciarCadastro(doc = document) {
  if (!CADASTRO_PROFISSIONAL_ATIVO) return null; // cadastro desativado: nada e ligado nem enviado
  const form = doc.querySelector?.("[data-cadastro-profissional]");
  if (!form || form.dataset.ligado) return null;
  form.dataset.ligado = "1";
  const status = form.querySelector("[data-cadastro-status]");
  const botao = form.querySelector("[type=submit]");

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
      if (status) status.textContent = "Pedido enviado. A equipe confirma o contato e o que entra no diretório antes de publicar.";
    } catch (error) {
      if (status) status.textContent = error?.message || "Não foi possível enviar agora.";
    } finally {
      if (botao) botao.disabled = false;
    }
  });

  return form;
}

if (globalThis.document?.querySelector?.("[data-cadastro-profissional]")) iniciarCadastro(globalThis.document);
