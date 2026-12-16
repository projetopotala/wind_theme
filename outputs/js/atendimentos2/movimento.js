import { iniciarBordaEletrica } from "../atendimentos/electric-border.js";

export function montarAbertura(cena, semMovimento) {
  const original = cena.querySelector("img");
  const modelo = cena.querySelector("template");
  let emVista = false;
  let solicitouQuadros = false;

  async function carregarQuadros() {
    const fragmento = modelo.content.cloneNode(true);
    const quadros = [...fragmento.children];
    cena.append(fragmento);

    try {
      await Promise.all(quadros.map(quadro => quadro.querySelector("img").decode()));
      cena.setAttribute("data-quadros-prontos", "");
    } catch {
      for (const quadro of quadros) quadro.remove();
    }
  }

  function atualizar() {
    const ativo = emVista && !document.hidden && !semMovimento();
    cena.toggleAttribute("data-em-vista", ativo);
    if (ativo && !solicitouQuadros && original.complete && original.naturalWidth) {
      solicitouQuadros = true;
      carregarQuadros();
    }
  }

  new IntersectionObserver(([entrada]) => {
    emVista = entrada.intersectionRatio > 0;
    atualizar();
  }).observe(cena.parentElement);
  original.addEventListener("load", atualizar);
  document.addEventListener("visibilitychange", atualizar);
  return atualizar;
}

export function montarMenuDeAgua(moldura) {
  const canvas = moldura.querySelector("canvas");
  let efeito;

  return ativo => {
    if (efeito) {
      efeito.atualizar({ active: ativo });
    } else if (ativo) {
      efeito = iniciarBordaEletrica(moldura, canvas, {
        color: "#76acbe",
        glowColor: "#679eac",
        speed: .3,
        chaos: 0,
        spread: .36,
        strands: 2,
        thickness: .85,
        glow: .35,
        intensity: .34,
        arcs: 0,
        flicker: 0,
        borderRadius: 16,
        intro: false,
        interactive: false,
      });
    }
  };
}
