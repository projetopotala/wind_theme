/* Mural de Luz na página Atendimentos: entra antes do rodapé só se o banco responder. Sem isso, a página fica como era. */
import { iniciarMural } from "../shared/mural-de-luz.js";

void iniciarMural(document, { antesDe: ".p2-footer, .care-footer" });
