import { enviarInteresse } from "../shared/participacao.js";

const respostas = { yes: "Sim", partial: "Em parte", no: "Ainda não" };

export async function enviarRetorno({ resposta, sugestao, grupo, status, pagina = "/atendimentos.html", enviar = enviarInteresse }) {
  if (grupo.disabled || !Object.hasOwn(respostas, resposta)) return;
  grupo.disabled = true;
  status.textContent = "Enviando…";
  try {
    await enviar({
      kind: "retorno-recepcao",
      page: pagina,
      subject: "Atendimentos — " + respostas[resposta],
      details: { answer: resposta, suggestion: String(sugestao || "").trim().slice(0, 500) },
    });
    status.textContent = "Obrigado. Seu retorno foi enviado à equipe.";
  } catch {
    grupo.disabled = false;
    status.textContent = "Não foi possível enviar agora. Tente novamente ou fale com a Recepção.";
  }
}

const form = typeof document !== "undefined" ? document.querySelector("[data-care-feedback]") : null;
form?.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  const grupo = form.querySelector("fieldset");
  if (grupo.disabled) return;
  const dados = new FormData(form);
  await enviarRetorno({ resposta: dados.get("resposta"), sugestao: dados.get("sugestao"), grupo, pagina: form.dataset.careFeedback || undefined, status: form.querySelector("[data-care-feedback-status]") });
});
