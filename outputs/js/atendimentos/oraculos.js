const filtro = document.querySelector("[data-oraculo-busca]");
const campo = filtro.querySelector("input");
const status = filtro.querySelector("[data-oraculo-status]");
const grupos = [...document.querySelectorAll("[data-oraculo-grupo]")].map((grupo) => ({
  grupo,
  itens: [...grupo.querySelectorAll("[data-oraculo]")],
}));
const normalizar = (texto) => texto.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");

function atualizar() {
  const palavras = normalizar(campo.value).match(/[\p{L}\p{N}]+/gu) || [];
  let encontrados = 0;
  for (const { grupo, itens } of grupos) {
    let visiveis = 0;
    for (const item of itens) {
      const texto = normalizar(item.textContent);
      item.hidden = !palavras.every((palavra) => texto.includes(palavra));
      if (!item.hidden) visiveis += 1;
    }
    grupo.hidden = visiveis === 0;
    encontrados += visiveis;
  }
  status.textContent = encontrados === 0 ? "Nenhum oráculo encontrado."
    : encontrados === 1 ? "1 oráculo encontrado." : encontrados + " oráculos encontrados.";
}

filtro.hidden = false;
campo.addEventListener("input", atualizar);
atualizar();
