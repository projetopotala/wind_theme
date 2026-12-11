// Para empresas: a página é estática. Este módulo só monta o cabeçalho
// do Portal, que as páginas de seção recebem pelo secoes.js. Se falhar,
// o conteúdo continua inteiro e navegável.
import { mountPortalHeader } from "../shared/portal-header.js";

try {
  mountPortalHeader({ current: "" });
} catch (erro) {
  console.warn("Cabeçalho do Portal indisponível em Para empresas.", erro);
}
