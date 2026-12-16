import { contextoPorFamilia, grupos, tecnicas, lerOraculos } from "./acervo.js";
import { mudarVenezianas, revelarNoLugar, semMovimento } from "./passagens.js";
import { montarFamilias } from "./familias.js";
import { montarRotacao } from "./rotacao.js";
import { montarIndiceOraculos } from "./indice-oraculos.js";

const q = (seletor, raiz = document) => raiz.querySelector(seletor);

function foto(item) {
  const el = document.createElement("img");
  el.src = item.imagem;
  el.alt = "";
  el.width = el.height = 200;
  el.decoding = "async";
  return el;
}

export function montarCirculos(abrir) {
  const secao = q("#tecnicas");
  const painel = q("#familias-tecnicas",secao);
  const tituloFamilia = q("[data-familia-ativa]",secao);
  const familias = new Map([...grupos].map(([nome,id]) => [
    id,{ id,nome,lista:tecnicas.filter(item => item.categoria === nome) },
  ]));
  const mapa = q("[data-orbit]",secao);
  const palco = q("[data-orbit-stage]",secao);
  const anterior = q('[data-passo="-1"]',secao);
  const proxima = q('[data-passo="1"]',secao);
  const pausar = q("[data-orbit-pause]",secao);
  const resumo = q("[data-tech-preview-summary]",secao);
  const contexto = q("#p2-contexto-familia",secao);
  const mobile = matchMedia("(max-width: 660px)");
  const destacarFamilia = montarFamilias(painel,[...familias.values()]);
  let familiaAtiva = familias.values().next().value;
  let pagina = 0;
  let escolhida;

  function atualizarFamilia() {
    tituloFamilia.textContent = familiaAtiva.nome;
    contexto.textContent = contextoPorFamilia[familiaAtiva.nome];
    destacarFamilia(familiaAtiva.id);
  }

  function selecionar(item) {
    if (escolhida === item) return;
    escolhida = item;
    q("[data-tech-preview-title]", secao).textContent = item.nome;
    resumo.textContent = item.resumo;
    q("[data-tech-preview-img]", secao).src = item.imagem;
    for (const el of mapa.children) el.toggleAttribute("data-destaque", el.dataset.id === item.id);
  }

  function desenhar(efeito) {
    const { nome, lista } = familiaAtiva;
    const porPagina = mobile.matches ? 6 : 9;
    const paginas = Math.max(1, Math.ceil(lista.length / porPagina));
    pagina = Math.min(pagina,paginas-1);
    q("[data-pagina]", secao).textContent = `${pagina+1} / ${paginas}`;
    q("[data-orbit-status]", secao).textContent = `${nome}, ${lista.length} técnicas. Página ${pagina+1} de ${paginas}.`;
    anterior.disabled = pagina === 0;
    proxima.disabled = pagina >= paginas-1;
    const visiveis = lista.slice(pagina * porPagina,(pagina+1) * porPagina);
    const internos = visiveis.length >= 5 ? visiveis.length - Math.min(5,visiveis.length-2) : 0;
    mapa.replaceChildren(...visiveis.map((item,i) => {
      const interno = i < internos;
      const total = interno ? internos : visiveis.length - internos;
      const indice = interno ? i : i - internos;
      const el = document.createElement("button");
      el.type = "button";
      el.className = "p2-satellite";
      el.dataset.id = item.id;
      el.toggleAttribute("data-interno", interno);
      el.style.setProperty("--i", `${indice*360/total - (interno ? 85 : 108)}deg`);
      el.title = item.nome;
      el.setAttribute("aria-label", `Abrir ficha de ${item.nome}`);
      el.append(foto(item));
      el.addEventListener("focus", () => selecionar(item));
      el.addEventListener("pointerenter", () => selecionar(item));
      el.addEventListener("click", () => abrir(item,el));
      return el;
    }));
    const manter = visiveis.includes(escolhida) ? escolhida : visiveis[0];
    escolhida = undefined;
    if (manter) selecionar(manter);
    if (efeito && !semMovimento()) {
      const anel = palco.querySelector(".p2-tracks");
      anel.animate([{ opacity:.1, transform:"scale(.93)" },{opacity:1,transform:"none"}],{duration:550,easing:"ease-out"});
    }
  }

  proxima.addEventListener("click", () => { pagina++; desenhar(true); if (proxima.disabled) anterior.focus(); });
  anterior.addEventListener("click", () => { pagina--; desenhar(true); if (anterior.disabled) proxima.focus(); });
  pausar.addEventListener("click", () => {
    const ativo = palco.toggleAttribute("data-pausada");
    pausar.setAttribute("aria-pressed", String(ativo));
    pausar.textContent = ativo ? "Retomar órbitas" : "Pausar órbitas";
  });
  q("[data-tech-preview-open]", secao).addEventListener("click", evento => { if (escolhida) abrir(escolhida,evento.currentTarget); });
  mobile.addEventListener("change", () => desenhar(false));
  atualizarFamilia();
  desenhar(false);
  return (id,animar) => {
    const grupo = familias.get(id);
    if (!grupo || grupo === familiaAtiva) return;
    familiaAtiva = grupo;
    pagina = 0;
    atualizarFamilia();
    if (animar && !semMovimento()) {
      mudarVenezianas(palco, () => {
        if (familiaAtiva === grupo) desenhar(true);
      });
    } else desenhar(false);
  };
}

export function montarOraculos(abrir) {
  const secao = q("#oraculos");
  const acervo = montarIndiceOraculos(q("[data-oracle-index]",secao), abrir);
  const mesa = q("[data-oracle-board]",secao);
  const lista = q("[data-oracle-select]",secao);
  const segundo = q("[data-oracle-second]",secao);
  const imagem = q("[data-oracle-cards]",secao);
  const pausa = q("[data-oracle-pause]",secao);
  const titulo = q("[data-oracle-title]",secao);
  const texto = q("[data-oracle-text]",secao);
  const botaoComparar = q("[data-oracle-compare]",secao);
  const detalhe = q("[data-oracle-detail]",secao);
  const comparar = q("#p2-oracle-comparison",secao);
  let itens = [];
  let indice = 0;
  let carregando;
  detalhe.disabled = botaoComparar.disabled = true;

  function montarPar(animar) {
    if (comparar.hidden) return;
    const primeiro = itens[indice];
    const outro = itens.find(item => item.id === segundo.value && item !== primeiro) || itens.find(item => item !== primeiro);
    if (!outro) return;
    for (const opcao of segundo.options) opcao.disabled = opcao.value === primeiro.id;
    segundo.value = outro.id;
    const par = q("[data-oracle-pair]",comparar);
    par.replaceChildren(...[primeiro,outro].map(item => {
      const artigo = document.createElement("article");
      const nome = document.createElement("h4");
      const descricao = document.createElement("p");
      nome.textContent = item.nome;
      descricao.textContent = item.resumo;
      const imagemPar = foto(item);
      const tituloExperiencia = document.createElement("h5");
      const experiencia = document.createElement("p");
      tituloExperiencia.textContent = "Como acontece a leitura";
      experiencia.textContent = item.experiencia;
      artigo.append(imagemPar,nome,descricao,tituloExperiencia,experiencia);
      return artigo;
    }));
    if (animar && !semMovimento()) par.animate([{opacity:.15,transform:"translateY(6px)"},{opacity:1,transform:"none"}],{duration:400});
  }

  function pintar(animar = false, passo = 0) {
    const item = itens[indice];
    if (!item) return;
    titulo.textContent = item.nome;
    texto.textContent = item.resumo;
    lista.value = item.id;
    imagem.replaceChildren(...[-2,-1,0,1,2].map(posicao => {
      const ativo = itens[(indice + posicao + itens.length) % itens.length];
      const botao = document.createElement("button");
      botao.type = "button";
      botao.style.setProperty("--pos",posicao);
      botao.setAttribute("aria-label", posicao ? `Destacar ${ativo.nome}` : `Abrir ficha de ${ativo.nome}`);
      if (!posicao) botao.setAttribute("aria-current","true");
      botao.append(foto(ativo));
      botao.addEventListener("click", evento => {
        if (!posicao) abrir(ativo,botao);
        else {
          indice = itens.indexOf(ativo);
          pintar(true, Math.sign(posicao));
          if (evento.detail === 0) imagem.querySelector('[aria-current="true"]')?.focus({preventScroll:true});
          reagendarRotacao();
        }
      });
      return botao;
    }));
    montarPar(false);
    if (animar && !semMovimento()) {
      revelarNoLugar(texto);
      const [primeiro, segundo] = imagem.children;
      const distancia = passo * (segundo.offsetLeft - primeiro.offsetLeft);
      for (const [i, cartao] of [...imagem.children].entries()) {
        const entrando = !passo || (passo > 0 ? i === imagem.children.length - 1 : i === 0);
        cartao.animate([
          { opacity: entrando ? 0 : .84, translate: `${distancia || (2 - i) * 9}px` },
          { opacity: 1, translate: "0px" },
        ], { duration: 520, easing: "cubic-bezier(.2,.75,.25,1)" });
      }
    }
  }
  function girar(passo) {
    if (!itens.length) return;
    indice = (indice + passo + itens.length) % itens.length;
    pintar(true, passo);
  }

  const reagendarRotacao = montarRotacao({
    raiz: mesa, palco: imagem, pausa,
    disponivel: () => itens.length > 1 && comparar.hidden,
    avancar: () => girar(1),
  });

  lista.addEventListener("change", () => {
    indice = itens.findIndex(item => item.id === lista.value);
    pintar(true);
    reagendarRotacao();
  });
  segundo.addEventListener("change", () => montarPar(true));
  for (const el of secao.querySelectorAll("[data-oracle-step]")) el.addEventListener("click", () => {
    girar(Number(el.dataset.oracleStep));
    reagendarRotacao();
  });
  detalhe.addEventListener("click", () => abrir(itens[indice],detalhe));
  botaoComparar.addEventListener("click", () => {
    comparar.hidden = !comparar.hidden;
    botaoComparar.setAttribute("aria-expanded",String(!comparar.hidden));
    montarPar(true);
    reagendarRotacao();
  });
  return () => {
    if (carregando) return carregando;
    titulo.textContent = "Carregando o acervo…";
    carregando = lerOraculos().then(dados => {
      itens = dados;
      if (!itens.length) throw new Error("Sem leituras");
      for (const item of itens) {
        lista.add(new Option(item.nome,item.id));
        segundo.add(new Option(item.nome,item.id));
      }
      detalhe.disabled = botaoComparar.disabled = false;
      pausa.hidden = itens.length < 2;
      pintar();
      acervo.carregar(itens);
      reagendarRotacao();
    }).catch(() => {
      titulo.textContent = "Acervo temporariamente indisponível";
      texto.textContent = "Você pode usar o link abaixo para abrir o acervo em texto.";
      acervo.indisponivel();
      carregando = undefined;
    });
    return carregando;
  };
}
