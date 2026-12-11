// Inspiração do dia: troca, a cada dia do calendário, o texto que os botões
// "Frase do dia", "Reflexão", "Afirmação" e "Gratidão" mostram. O HTML segue
// como está (com os textos fixos de antes); este módulo só atualiza o atributo
// data-response de cada botão e, se ele estiver selecionado, o texto exibido.
// Sem rede, sem banco e sem armazenamento. Se algo falhar, a página fica
// exatamente como era.
import { AFIRMACOES, FRASES, GRATIDOES, REFLEXOES } from "./reflexoes-do-dia.js";

const MS_POR_DIA = 86400000;

// Rótulo do botão -> prefixo mostrado, lista e deslocamento. Os deslocamentos
// diferentes evitam que os quatro textos avancem sempre "em fila".
export const CATEGORIAS = [
  { rotulo: "Frase do dia", prefixo: "Frase do dia", lista: FRASES, deslocamento: 0 },
  { rotulo: "Reflexão", prefixo: "Reflexão do dia", lista: REFLEXOES, deslocamento: 7 },
  { rotulo: "Afirmação", prefixo: "Afirmação positiva", lista: AFIRMACOES, deslocamento: 13 },
  { rotulo: "Gratidão", prefixo: "Prática de gratidão", lista: GRATIDOES, deslocamento: 19 },
];

// Dia do calendário no fuso de quem está lendo (não em UTC), contado desde 1970.
export function numeroDoDia(data = new Date()) {
  return Math.floor(Date.UTC(data.getFullYear(), data.getMonth(), data.getDate()) / MS_POR_DIA);
}

export function indiceDoDia(data, tamanho, deslocamento = 0) {
  if (!Number.isInteger(tamanho) || tamanho <= 0) return 0;
  return (((numeroDoDia(data) + deslocamento) % tamanho) + tamanho) % tamanho;
}

export function textoDoDia(categoria, data = new Date()) {
  const base = categoria.lista[indiceDoDia(data, categoria.lista.length, categoria.deslocamento)];
  if (!base) return "";
  return `${categoria.prefixo}: ${base.charAt(0).toLowerCase()}${base.slice(1)}`;
}

export function montarInspiracaoDoDia({ doc = globalThis.document, data = new Date() } = {}) {
  if (!doc) return 0;
  const grupo = doc.querySelector(".inspiration-daily-menu")?.closest("[data-guided-group]");
  if (!grupo) return 0;
  const resposta = grupo.querySelector("[data-guided-response]");
  let atualizados = 0;
  for (const botao of grupo.querySelectorAll("[data-guided-choice]")) {
    const categoria = CATEGORIAS.find((c) => c.rotulo === botao.textContent.trim());
    if (!categoria) continue;
    const texto = textoDoDia(categoria, data);
    if (!texto) continue;
    botao.dataset.response = texto;
    if (resposta && botao.classList.contains("is-selected")) resposta.textContent = texto;
    atualizados += 1;
  }
  return atualizados;
}

try {
  montarInspiracaoDoDia();
} catch (erro) {
  console.warn("Inspiração do dia indisponível.", erro);
}
