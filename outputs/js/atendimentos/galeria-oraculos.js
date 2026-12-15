import { aproximar, revelarElemento } from "./movimento.js";

export function montarGaleriaOraculos(raiz, carregarResumos, aoEscolher) {
  const buscar = (chave) => raiz.querySelector(`[data-oracle-${chave}]`);
  const leitura = buscar("reading");
  const amostras = [...raiz.querySelectorAll("[data-oracle-sample]")];
  const segunda = buscar("second");
  const imagem = buscar("image");
  const familia = buscar("family");
  const nome = buscar("name");
  const resumo = buscar("summary");
  const abrir = buscar("open");
  const comparar = buscar("compare");
  const comparacao = document.getElementById(comparar.getAttribute("aria-controls"));
  const erro = buscar("error");
  const repetir = buscar("retry");
  const quadro = buscar("pair");
  const retorno = document.querySelector("[data-margem-leitura]");
  const tabela = document.createElement("table");
  tabela.setAttribute("aria-label", "Comparação entre as duas leituras");
  quadro.append(tabela);
  let itens = new Map();
  let resumosProntos = false;
  let carregando = false;

  function mostrarComparacao() {
    if (comparacao.hidden) return;
    const par = [itens.get(leitura.value), itens.get(segunda.value)];
    if (par.some(item => !item)) return;
    const head = document.createElement("thead");
    const cabecalho = head.insertRow();
    for (const item of par) {
      const th = document.createElement("th");
      th.scope = "col";
      const foto = document.createElement("img");
      foto.src = item.imagem;
      foto.alt = "";
      foto.width = foto.height = 64;
      th.append(foto, item.nome);
      cabecalho.append(th);
    }
    const corpo = document.createElement("tbody");
    const campos = [
      ["Instrumento e tradição", item => item.resumo || item.categoria],
      ["Como acontece a leitura", item => item.experiencia],
    ];
    for (const [titulo, obter] of campos) {
      const rotulo = document.createElement("th");
      rotulo.colSpan = 2;
      rotulo.textContent = titulo;
      corpo.insertRow().append(rotulo);
      const linha = corpo.insertRow();
      for (const item of par) linha.insertCell().textContent = obter(item);
    }
    const acoes = corpo.insertRow();
    for (const item of par) {
      const link = document.createElement("a");
      link.href = item.href;
      link.textContent = "Consultar agendamento";
      link.setAttribute("aria-label", "Consultar agendamento de " + item.nome);
      acoes.insertCell().append(link);
    }
    tabela.replaceChildren(head, corpo);
  }

  function mostrarLeitura() {
    const item = itens.get(leitura.value);
    if (!item) return;
    retorno.querySelector("strong").textContent = item.nome;
    retorno.querySelector("img").src = item.imagem;
    retorno.hidden = false;
    if (imagem.getAttribute("src") !== item.imagem) imagem.src = item.imagem;
    imagem.alt = "Imagem do acervo do Instituto para " + item.nome;
    familia.textContent = item.categoria;
    nome.textContent = item.nome;
    for (const botao of amostras) {
      botao.hidden = !itens.has(botao.dataset.oracleSample);
      botao.setAttribute("aria-pressed", String(botao.dataset.oracleSample === item.id));
    }
    resumo.textContent = item.resumo || item.experiencia;
    abrir.href = item.href;
    for (const opcao of segunda.options) opcao.disabled = opcao.value === item.id;
    if (segunda.value === item.id) segunda.value = [...segunda.options].find((opcao) => !opcao.disabled)?.value || "";
    mostrarComparacao();
  }

  async function ler() {
    if (resumosProntos || carregando) return;
    carregando = true;
    repetir.disabled = true;
    try {
      await carregarResumos();
      resumosProntos = true;
      erro.hidden = repetir.hidden = true;
      mostrarLeitura();
    } catch {
      erro.hidden = repetir.hidden = false;
    } finally {
      carregando = false;
      repetir.disabled = false;
    }
  }

  function mudarComparacao(aberta) {
    comparacao.hidden = !aberta;
    comparar.setAttribute("aria-expanded", String(aberta));
    comparar.textContent = aberta ? "Recolher comparação" : "Comparar leituras";
    mostrarComparacao();
  }

  comparar.addEventListener("click", () => {
    mudarComparacao(comparacao.hidden);
    if (!comparacao.hidden) {
      const fotos = tabela.querySelectorAll("thead img");
      segunda.focus({preventScroll:true});
      comparacao.scrollIntoView({block:"nearest", behavior:"instant"});
      if (!aproximar(imagem, fotos[0])) revelarElemento(fotos[0], 8);
      aproximar(fotos[0], fotos[1]);
    }
  });
  for (const botao of amostras) {
    botao.addEventListener("click", () => {
      leitura.value = botao.dataset.oracleSample;
      mostrarLeitura();
      aoEscolher(leitura.value);
    });
  }
  leitura.addEventListener("change", () => { mostrarLeitura(); aoEscolher(leitura.value); });
  segunda.addEventListener("change", () => {
    mostrarComparacao();
    revelarElemento(tabela.querySelector("thead th:last-child img"));
  });
  repetir.addEventListener("click", ler);
  const observador = new IntersectionObserver((entradas) => {
    if (!entradas.some((entrada) => entrada.isIntersecting)) return;
    observador.disconnect();
    ler();
  }, { rootMargin: "300px" });
  observador.observe(raiz);

  function povoar(seletor, visiveis) {
    const anterior = seletor.value || (seletor === segunda ? "i-ching" : "buzios");
    seletor.replaceChildren(...visiveis.map((item) => new Option(item.nome, item.id)));
    if (itens.has(anterior)) seletor.value = anterior;
  }

  return {
    get selecionada() { return leitura.value; },
    selecionar(id) {
      if (!itens.has(id) || leitura.value === id) return;
      leitura.value = id;
      mostrarLeitura();
    },
    atualizar(visiveis) {
      raiz.hidden = visiveis.length === 0;
      retorno.hidden = raiz.hidden;
      if (visiveis.length === itens.size && visiveis.every((item) => itens.has(item.id))) return;
      itens = new Map(visiveis.map((item) => [item.id, item]));
      povoar(leitura, visiveis);
      povoar(segunda, visiveis);
      comparar.hidden = visiveis.length < 2;
      if (comparar.hidden) mudarComparacao(false);
      mostrarLeitura();
    }
  };
}

