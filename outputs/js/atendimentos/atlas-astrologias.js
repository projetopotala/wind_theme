const TEMAS = {
  relacoes: ["Astrologia Relacional", "Que padrões se repetem nas minhas relações?"],
  carreira: ["Astrologia Vocacional", "Que interesses e modos de trabalhar quero explorar na próxima etapa?"],
  cidade: ["Astrocartografia", "O que quero considerar ao comparar dois lugares para morar?"],
};

export function montarGuiaAstrologias(raiz, astrologias, abrirFicha) {
  const guia = raiz?.querySelector("[data-atlas-astro]");
  if (!guia) return null;
  const lista = raiz.querySelector("#atlas-astrologias-lista");
  const alternar = raiz.querySelector("[data-atlas-astro-toggle]");
  const escolhas = [...guia.querySelectorAll("[data-atlas-astro-choice]")];
  const titulo = guia.querySelector("[data-atlas-astro-title]");
  const texto = guia.querySelector("[data-atlas-astro-text]");
  const pergunta = guia.querySelector("[data-atlas-astro-question]");
  const imagem = guia.querySelector("[data-atlas-astro-image]");
  const verCeu = guia.querySelector("[data-atlas-astro-sky]");
  const verFicha = guia.querySelector("[data-atlas-astro-details]");
  const ceu = { titulo: titulo.textContent, texto: texto.textContent, imagem: imagem.getAttribute("src") };
  let selecionada;
  let listaAberta = false;

  for (const escolha of escolhas) {
    const tema = TEMAS[escolha.dataset.atlasAstroChoice];
    const modalidade = tema ? astrologias.get(tema[0]) : undefined;
    if (tema && !modalidade) { escolha.hidden = true; continue; }
    escolha.addEventListener("click", () => {
      selecionada = modalidade;
      for (const outra of escolhas) outra.setAttribute("aria-pressed", String(outra === escolha));
      titulo.textContent = modalidade?.nome || ceu.titulo;
      texto.textContent = modalidade?.resumo || ceu.texto;
      imagem.src = modalidade?.imagem || ceu.imagem;
      pergunta.textContent = tema ? `“${tema[1]}”` : "";
      pergunta.hidden = !tema;
      verCeu.hidden = Boolean(tema);
      verFicha.hidden = !tema;
    });
  }
  verFicha.addEventListener("click", () => { if (selecionada) abrirFicha(selecionada, verFicha); });
  guia.hidden = false;
  alternar.hidden = false;
  function mostrarLista(aberta) {
    lista.hidden = !aberta;
    alternar.setAttribute("aria-expanded", String(aberta));
    alternar.textContent = aberta ? "Recolher abordagens ↑" : "Ver todas as abordagens ↓";
  }
  alternar.addEventListener("click", () => {
    listaAberta = !listaAberta;
    mostrarLista(listaAberta);
  });
  mostrarLista(false);

  return (filtrado) => {
    raiz.classList.toggle("atlas-astro--filtrado", filtrado);
    guia.hidden = filtrado;
    alternar.hidden = filtrado;
    mostrarLista(filtrado || listaAberta);
  };
}
