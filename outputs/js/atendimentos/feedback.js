import { enviarInteresse } from "../shared/participacao.js";

const form = document.querySelector("[data-care-feedback]");
const grupo = form.querySelector("fieldset");
const status = form.querySelector("[data-care-feedback-status]");
const respostas = { yes: "Sim", partial: "Em parte", no: "Ainda não" };

form.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  if (grupo.disabled) return;
  const dados = new FormData(form);
  const resposta = dados.get("resposta");
  if (!Object.hasOwn(respostas, resposta)) return;
  grupo.disabled = true;
  status.textContent = "Enviando…";
  try {
    await enviarInteresse({
      kind: "retorno-recepcao",
      page: "/atendimentos.html",
      subject: "Atendimentos — " + respostas[resposta],
      details: { answer: resposta, suggestion: String(dados.get("sugestao") || "").trim().slice(0, 500) },
    });
    status.textContent = "Obrigado. Seu retorno foi enviado à equipe.";
  } catch {
    grupo.disabled = false;
    status.textContent = "Não foi possível enviar agora. Tente novamente ou fale com a Recepção.";
  }
});
