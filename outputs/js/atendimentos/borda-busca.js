/* Borda elétrica no bloco de busca e filtros de #explorar-atendimentos.
   Melhoria progressiva: o bloco original é apenas movido para dentro de uma moldura;
   se algo falhar, ele volta ao lugar e a página fica como estava. */
import { iniciarBordaEletrica } from "./electric-border.js";

function montar() {
  const busca = document.querySelector("#explorar-atendimentos [data-care-directory-search]");
  if (!busca || busca.closest(".care-busca-eletrica")) return;

  const moldura = document.createElement("div");
  moldura.className = "electric-border care-busca-eletrica";
  const canvas = document.createElement("canvas");
  canvas.className = "electric-border__canvas";
  canvas.setAttribute("aria-hidden", "true");

  const sincronizar = () => { moldura.hidden = busca.hidden; };
  busca.before(moldura);
  moldura.append(busca, canvas);
  sincronizar();

  let efeito = null;
  const observador = new MutationObserver(sincronizar);
  observador.observe(busca, { attributes: true, attributeFilter: ["hidden"] });

  try {
    efeito = iniciarBordaEletrica(moldura, canvas, {
      color: "#24473c",
      glowColor: "#2f6b57",
      speed: 1,
      chaos: 0.5,
      spread: 0.6,
      strands: 3,
      thickness: 1.5,
      borderRadius: 24,
      theme: "light"
    });
  } catch (erro) {
    observador.disconnect();
    efeito?.destruir();
    moldura.before(busca);
    moldura.remove();
    console.warn("Borda elétrica indisponível; mantendo o bloco de busca original.", erro);
  }
}

try {
  montar();
} catch (erro) {
  console.warn("Borda elétrica indisponível.", erro);
}
