const capitulos = document.querySelectorAll("details[data-capitulo-leitura]");
let fonte;

function carregarFonte() {
  fonte ??= fetch("atendimentos-leituras.html").then(async resposta => {
    if (!resposta.ok) throw new Error("Leituras indisponíveis");
    return new DOMParser().parseFromString(await resposta.text(), "text/html");
  }).catch(erro => {
    fonte = undefined;
    throw erro;
  });
  return fonte;
}

export async function abrirCapitulo(capitulo) {
  if ((capitulo.matches("details") && !capitulo.open) || capitulo.hasAttribute("data-carregado")) return;
  const conteudo = capitulo.querySelector("[data-conteudo-leitura]");
  if (conteudo.hasAttribute("aria-busy")) return;
  conteudo.setAttribute("aria-busy", "true");
  try {
    const pagina = await carregarFonte();
    const secao = pagina.getElementById(capitulo.dataset.capituloLeitura);
    const partes = secao?.querySelectorAll(":scope > p:not(.leituras-rotulo), :scope > .leituras-ensaio, :scope > .leituras-fontes");
    if (!partes?.length) throw new Error("Capítulo indisponível");
    conteudo.replaceChildren(...Array.from(partes, parte => document.importNode(parte, true)));
    capitulo.setAttribute("data-carregado", "");
  } catch {
    const aviso = document.createElement("p");
    aviso.setAttribute("role", "status");
    aviso.textContent = "Esta leitura não pôde ser carregada aqui.";
    const link = document.createElement("a");
    link.href = `atendimentos-leituras.html#${capitulo.dataset.capituloLeitura}`;
    link.textContent = "Abrir a leitura em página própria ↗";
    conteudo.replaceChildren(aviso, link);
  } finally {
    conteudo.removeAttribute("aria-busy");
  }
}

for (const capitulo of capitulos) {
  capitulo.addEventListener("toggle", () => abrirCapitulo(capitulo));
  abrirCapitulo(capitulo);
}
