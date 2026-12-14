/* "Avise-me" na página Programação: acrescenta o bloco antes do fecho. Sem este script, a página fica como era. */
import { inserirAviseMe } from "../shared/avise-me.js";

inserirAviseMe(document, {
  antesDe: ".guided-closing",
  origem: "avise-programacao",
  kicker: "Avise-me",
  titulo: "Quer saber quando houver novidade?",
  texto: "Deixe seu e-mail e a equipe do Instituto avisa quando abrirem novas turmas, oficinas e encontros.",
});
