const formulario = document.querySelector("[data-acolhimento-form]");
const motivo = formulario.querySelector("#acolhimento-motivo");
const formato = formulario.querySelector("#acolhimento-formato");
const revisao = formulario.querySelector("[data-acolhimento-revisao]");
const mensagem = revisao.querySelector("[data-acolhimento-mensagem]");
const destino = revisao.querySelector("[data-acolhimento-whatsapp]");
const canal = new URL(destino.href);

formulario.addEventListener("submit", evento => {
  evento.preventDefault();
  const texto = ["Olá! Gostaria de conversar com a Recepção do Instituto Potala.", motivo.value, formato.value]
    .filter(Boolean).join(" ");
  mensagem.textContent = texto;
  canal.searchParams.set("text", texto);
  destino.href = canal.href;
  revisao.hidden = false;
  revisao.querySelector("h4").focus();
});

formulario.addEventListener("change", () => {
  revisao.hidden = true;
  mensagem.textContent = "";
});

formulario.hidden = false;
