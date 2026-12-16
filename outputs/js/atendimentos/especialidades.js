import { editorialDaTecnica } from "./tecnicas-editorial.js";
import { aproximar } from "./movimento.js";
import { encontrarOfertasExatas } from "./catalogo-publico.js";
import { montarGaleriaOraculos } from "./galeria-oraculos.js";
import { montarGuiaAstrologias } from "./atlas-astrologias.js";
import { ASTROLOGIAS, EXPERIENCIAS_ORACULARES, FONTES, TECNICAS } from "./conteudo-especialidades.js";

// Fotografias do acervo público de Astrologias do Instituto, na ordem do elenco editorial.
const IMAGENS_ASTROLOGIAS = [
  "01-astrocartografia.jpg", "02-cabalistica.jpg", "03-chinesa-da-yun.jpg",
  "04-relacional.jpg", "05-vocacional.jpg", "06-vedica.png",
  "07-chinesa-ming-shu.jpg", "08-cigana.jpg", "09-investimento.jpg",
  "10-eletiva.jpg", "11-esoterica.jpg", "12-humanista.jpg",
  "13-medica.jpg", "14-preditiva.jpg", "15-transpessoal.jpg",
  "16-arquetipica.jpg", "17-carmica.jpg", "18-chinesa-ming-gua.jpg",
  "19-chinesa-zi-ping.jpg", "20-classica.jpg", "21-draconiana.jpg",
  "22-empresarial.jpg", "23-horaria.jpg", "24-infantil.jpg",
  "25-moderna.jpg", "26-pre-natal.jpg", "27-tradicional.jpg"
];

const FICHAS_ORACULARES = new URL("../../oraculos.html", import.meta.url);
const ORIENTACAO = "Leve ao encontro a pergunta que deseja explorar e confirme com o profissional como a sessão é conduzida.";
const FICHAS_INSTITUCIONAIS = {
  "baralho-cigano": "https://www.institutopotala.com/baralhocigano",
  "Astrologia Moderna": "https://www.institutopotala.com/astrologiamoderna",
  "Leitura do Desenho Humano": "https://www.institutopotala.com/leituradodesenhohumano",
  "Leitura do Kin Maia": "https://www.institutopotala.com/leituradokinmaia",
  "Massagem Terapêutica": "https://www.institutopotala.com/massagemterapeutica",
};

function montarIluminacao(visual) {
  const cartao = visual.querySelector(".care-specialty__card");
  const movimentoReduzido = matchMedia("(prefers-reduced-motion: reduce)");
  const propriedades = ["--holo-x", "--holo-y", "--holo-angle", "--holo-rx", "--holo-ry"];
  const repousar = () => propriedades.forEach((propriedade) => cartao.style.removeProperty(propriedade));

  visual.addEventListener("pointermove", (evento) => {
    if (movimentoReduzido.matches || evento.pointerType === "touch") return;
    const limites = visual.getBoundingClientRect();
    const x = (evento.clientX - limites.left) / limites.width;
    const y = (evento.clientY - limites.top) / limites.height;
    // A luz e o foil acompanham a inclinação do cartão, como na referência Holo Card.
    const valores = [`${x * 100}%`, `${y * 100}%`, `${105 + x * 65}deg`, `${(0.5 - y) * 18}deg`, `${(x - 0.5) * 22}deg`];
    propriedades.forEach((propriedade, i) => cartao.style.setProperty(propriedade, valores[i]));
  });
  visual.addEventListener("pointerleave", repousar);
  movimentoReduzido.addEventListener("change", repousar);
  return repousar;
}

function lerResumosOraculares() {
  return fetch(FICHAS_ORACULARES).then(async (resposta) => {
    if (!resposta.ok) throw new Error("Fichas indisponíveis");
    const pagina = new DOMParser().parseFromString(await resposta.text(), "text/html");
    return new Map([...pagina.querySelectorAll("[data-oraculo]")].map((ficha) => {
      const secao = ficha.closest("[data-oraculo-grupo]");
      const grupo = pagina.getElementById(secao?.getAttribute("aria-labelledby"));
      return [ficha.id, { resumo: ficha.querySelector("h3 + p")?.textContent.trim(), categoria: grupo?.textContent.trim() }];
    }));
  });
}

export function montarEspecialidades(diretorio, secoes) {
  const ficha = document.querySelector("[data-care-specialty]");
  if (typeof ficha?.showModal !== "function") return null;

  const titulo = ficha.querySelector("h2");
  const categoria = ficha.querySelector("[data-specialty-category]");
  const resumo = ficha.querySelector("[data-specialty-summary]");
  const experiencia = ficha.querySelector("[data-specialty-experience]");
  const fonte = ficha.querySelector("[data-specialty-source]");
  const agendamento = ficha.querySelector("[data-specialty-booking]");
  const editorial = ficha.querySelector("[data-specialty-editorial]");
  const leituras = editorial.querySelector("[data-specialty-leituras]");
  const tecnicas = new Map();
  const rotasTecnicas = new Map();
  const fechar = ficha.querySelector(".care-specialty__close");
  const visual = ficha.querySelector(".care-specialty__holo");
  const imagem = visual.querySelector("img");
  const repousarIluminacao = montarIluminacao(visual);
  const secaoOraculos = secoes.find(({ id }) => id === "lista-oraculos");
  const lista = secaoOraculos.secao.querySelector(".care-elenco-lista");
  const alternarLista = secaoOraculos.secao.querySelector("[data-oracle-index-toggle]");
  const oraculosPorLink = new Map();
  let ofertas = [];
  let itemAberto;
  let origem;
  let resumosOraculares;
  let chaveAgendamento;
  let listaExpandida = false;

  const oraculos = secaoOraculos.itens.map(({ item }) => {
    const link = item.querySelector("a");
    const href = link.getAttribute("href");
    const id = link.hash.slice(1);
    const entrada = {
      id, href,
      item,
      nome: link.textContent.trim(),
      categoria: "Oráculos",
      imagem: `media/oraculos-reais/${id}.webp`,
      experiencia: EXPERIENCIAS_ORACULARES[id] || ORIENTACAO,
      fonte: FICHAS_INSTITUCIONAIS[id] || FONTES.oraculos,
      oraculo: true,
    };
    oraculosPorLink.set(href, entrada);
    return entrada;
  });
  function carregarResumos() {
    resumosOraculares ??= lerResumosOraculares().then((fichas) => {
      for (const entrada of oraculos) {
        const detalhe = fichas.get(entrada.id);
        if (detalhe?.resumo) entrada.resumo = detalhe.resumo;
        if (detalhe?.categoria) entrada.categoria = detalhe.categoria;
      }
    }).catch((erro) => {
      resumosOraculares = undefined;
      throw erro;
    });
    return resumosOraculares;
  }
  let carrossel;
  const galeria = montarGaleriaOraculos(secaoOraculos.secao.querySelector("[data-oracle-gallery]"), carregarResumos, id => carrossel?.focar(id));

  const vistaCarrossel = secaoOraculos.secao.querySelector(".oracle-carousel-view");
  let oraculosVisiveis = [];
  async function montarVista() {
    if (!vistaCarrossel.open || vistaCarrossel.hidden) return;
    const modulo = await import("./carrossel-oraculos.js").catch(() => null);
    if (!modulo || !vistaCarrossel.open) return;
    const selecionada = galeria.selecionada;
    carrossel ??= modulo.montarCarrossel(vistaCarrossel.querySelector("[data-care-carousel]"), abrirFicha, item => galeria.selecionar(item.id));
    carrossel.atualizar(oraculosVisiveis);
    carrossel.focar(selecionada);
  }
  vistaCarrossel.addEventListener("toggle", montarVista);
  const nasProximidades = new IntersectionObserver(entradas => {
    if (entradas.some(e => e.isIntersecting)) {
      montarVista();
      nasProximidades.disconnect();
    }
  }, { rootMargin: "350px" });
  nasProximidades.observe(secaoOraculos.secao);

  function montarAgendamento() {
    const correspondentes = encontrarOfertasExatas(ofertas, itemAberto.nome);
    const chave = JSON.stringify([itemAberto.nome, ...correspondentes.map(({ id }) => id)]);
    if (chaveAgendamento === chave) return;
    chaveAgendamento = chave;
    const tinhaFoco = agendamento.contains(document.activeElement);
    const nota = document.createElement("p");

    if (correspondentes.length) {
      nota.textContent = "Escolha uma oferta para solicitar o atendimento pelo Meu Potala.";
      agendamento.replaceChildren(nota, ...correspondentes.map((oferta) => {
        const link = document.createElement("a");
        const formato = document.createElement("small");
        link.href = "/meu-potala/atendimentos?" + new URLSearchParams({ atendimento: oferta.id });
        link.textContent = "Agendar atendimento";
        formato.textContent = [oferta.modality === "online" ? "Online" : "Presencial", ...oferta.professionals].join(" · ");
        link.append(formato);
        return link;
      }));
    } else {
      nota.textContent = "A Recepção pode confirmar profissionais, formatos e horários para esta especialidade.";
      const link = document.createElement("a");
      const mensagem = new URLSearchParams({ text: `Olá! Gostaria de consultar o agendamento de ${itemAberto.nome} no Instituto Potala.` });
      link.href = `https://wa.me/5519997766131?${mensagem}`;
      link.textContent = "Pedir agendamento à Recepção";
      agendamento.replaceChildren(nota, link);
    }
    if (tinhaFoco) agendamento.querySelector("a").focus({ preventScroll: true });
  }

  function preencherEditorial(item) {
    resumo.textContent = item.resumo || "";
    editorial.hidden = !item.tecnica || !item.leituras.length;
    leituras.replaceChildren();
    if (!item.tecnica) return;
    const texto = item.resumo || "";
    const trecho = texto.match(/^\s*(?:\S+\s+){3,6}\S+[^\p{L}]?/u)?.[0];
    if (trecho) {
      const destaque = document.createElement("mark");
      destaque.textContent = trecho;
      resumo.replaceChildren(destaque, texto.slice(trecho.length));
    }
    for (const [href, rotulo] of item.leituras) {
      const li = document.createElement("li");
      const link = document.createElement("a");
      link.href = href;
      link.textContent = rotulo;
      li.append(link);
      leituras.append(li);
    }
  }

  let seguindoLeitura = false;
  let entradaDaFicha;
  let superficieDeOrigem;
  let saidaDaFicha;
  function abrirFicha(item, acionador, carta) {
    entradaDaFicha?.cancel();
    superficieDeOrigem = carta || acionador?.querySelector("img") ||
      (acionador?.matches("[data-oracle-open]") && diretorio.querySelector("[data-oracle-image]"));
    itemAberto = item;
    origem = acionador;
    chaveAgendamento = undefined;
    repousarIluminacao();
    titulo.textContent = item.nome;
    categoria.textContent = item.categoria;
    imagem.src = item.imagem;
    imagem.classList.toggle("care-specialty__illustration", item.imagem.endsWith(".svg"));
    resumo.hidden = !item.resumo;
    preencherEditorial(item);
    ficha.toggleAttribute("data-ficha-tecnica", Boolean(item.tecnica));
    experiencia.textContent = item.experiencia;
    fonte.href = item.fonte;
    montarAgendamento();
    if (!ficha.open) ficha.showModal();
    ficha.scrollTop = 0;
    if (superficieDeOrigem) entradaDaFicha = aproximar(superficieDeOrigem, ficha);
    carrossel?.aoAbrirFicha(true);
    if (item.oraculo && !item.resumo) {
      carregarResumos().then(() => {
        if (itemAberto !== item || !ficha.open) return;
        categoria.textContent = item.categoria;
        resumo.textContent = item.resumo || "";
        resumo.hidden = !item.resumo;
      }).catch(() => { /* A orientação e o caminho de agendamento seguem disponíveis. */ });
    }
  }

  const astrologias = new Map();
  for (const { id, itens } of secoes) {
    if (id === "lista-oraculos") continue;
    for (const [indice, { item }] of itens.entries()) {
      const nome = item.textContent.trim();
      const entrada = { item, nome, fonte: FICHAS_INSTITUCIONAIS[nome] || FONTES[id] };
      if (id === "tecnicas") {
        const tecnica = TECNICAS.get(nome);
        const familia = item.closest(".care-tecnicas-grupo")?.id;
        const apresentacao = editorialDaTecnica(nome, familia);
        entrada.imagem = apresentacao.imagem;
        entrada.leituras = apresentacao.leituras;
        entrada.tecnica = true;
        const slug = nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
          .replace(/[^a-z0-9]+/g, "-").replace(/-$/, "");
        entrada.rota = "#ficha-tecnica-" + slug;
        entrada.categoria = tecnica?.categoria || "Técnicas";
        entrada.resumo = tecnica?.resumo;
        entrada.experiencia = tecnica?.experiencia || ORIENTACAO;
      } else {
        entrada.imagem = `media/astrologias/${IMAGENS_ASTROLOGIAS[indice]}`;
        entrada.categoria = "Astrologias";
        [entrada.resumo, entrada.experiencia] = ASTROLOGIAS[nome] || ["", ORIENTACAO];
        astrologias.set(nome, entrada);
      }
      const botao = document.createElement("button");
      botao.type = "button";
      botao.className = "care-elenco-detalhe";
      if (id === "astrologias") {
        const imagem = document.createElement("img");
        imagem.src = entrada.imagem;
        imagem.alt = "";
        imagem.width = 76;
        imagem.height = 60;
        imagem.loading = "lazy";
        botao.append(imagem);
        const rotulo = document.createElement("span");
        rotulo.textContent = nome;
        botao.append(rotulo);
      } else {
        botao.textContent = nome;
      }
      if (entrada.tecnica) {
        entrada.acionador = botao;
        tecnicas.set(nome, entrada);
        rotasTecnicas.set(entrada.rota, entrada);
      }
      botao.addEventListener("click", () => entrada.tecnica ? abrirTecnica(entrada, botao) : abrirFicha(entrada, botao));
      item.replaceChildren(botao);
    }
  }
  function abrirTecnica(item, acionador, superficie) {
    if (location.hash !== item.rota) history.pushState({...history.state, potalaFicha:true}, "", item.rota);
    abrirFicha(item, acionador, superficie);
  }

  function sincronizarFicha() {
    const item = rotasTecnicas.get(location.hash);
    if (item && item !== itemAberto) {
      const territorio = document.getElementById("tecnicas");
      const botao = territorio.querySelector("[data-circulos-abrir]");
      territorio.scrollIntoView({block:"start", behavior:"instant"});
      abrirFicha(item, botao?.getClientRects().length ? botao : item.acionador);
    } else if (!item && itemAberto?.tecnica && ficha.open) {
      ficha.close();
    }
  }
  document.addEventListener("potala:abrir-tecnica", ({detail}) => {
    const item = tecnicas.get(detail.nome);
    if (item) abrirTecnica(item, detail.acionador, detail.superficie);
  });
  editorial.addEventListener("click", evento => {
    const link = evento.target.closest("a");
    if (!link || evento.ctrlKey || evento.metaKey || evento.shiftKey || evento.altKey) return;
    if (link.pathname === location.pathname && link.hash) {
      seguindoLeitura = true;
      ficha.close();
    }
  });
  window.addEventListener("popstate", sincronizarFicha);
  window.addEventListener("hashchange", sincronizarFicha);
  if (rotasTecnicas.has(location.hash)) requestAnimationFrame(sincronizarFicha);

  document.addEventListener("click", evento => {
    const link = evento.target.closest("a[data-abrir-escola]");
    if (!link || evento.defaultPrevented || evento.ctrlKey || evento.metaKey || evento.altKey || evento.shiftKey) return;
    const item = astrologias.get(link.dataset.abrirEscola);
    if (item) {
      evento.preventDefault();
      abrirFicha(item, link);
    }
  });

  const atualizarGuia = montarGuiaAstrologias(diretorio.querySelector("#astrologias"), astrologias, abrirFicha);

  const secaoAstro = diretorio.querySelector("#astrologias");
  const vistaRoda = secaoAstro.querySelector(".astro-wheel-view");
  let roda;
  vistaRoda.addEventListener("toggle", async () => {
    if (!vistaRoda.open) return;
    const modulo = await import("./roda-astrologias.js").catch(() => null);
    if (!modulo || !vistaRoda.open) return;
    roda ??= modulo.montarRodaAstrologias(secaoAstro, [...astrologias.values()], abrirFicha);
    roda.atualizar();
  });

  diretorio.addEventListener("click", (evento) => {
    if (evento.defaultPrevented || evento.button !== 0 || evento.metaKey || evento.ctrlKey || evento.shiftKey || evento.altKey) return;
    const link = evento.target.closest("a[href]");
    const oraculo = oraculosPorLink.get(link?.getAttribute("href"));
    if (!oraculo) return;
    evento.preventDefault();
    abrirFicha(oraculo, link);
  });

  function recolher() {
    if (saidaDaFicha) return;
    entradaDaFicha?.cancel();
    saidaDaFicha = aproximar(superficieDeOrigem, ficha, true);
    if (saidaDaFicha) saidaDaFicha.then(() => { if (ficha.open) ficha.close(); });
    else ficha.close();
  }
  fechar.addEventListener("click", recolher);
  ficha.addEventListener("cancel", evento => { evento.preventDefault(); recolher(); });
  ficha.addEventListener("click", evento => { if (evento.target === ficha) recolher(); });
  ficha.addEventListener("close", () => {
    if (ficha.open) return;
    entradaDaFicha?.cancel();
    entradaDaFicha = undefined;
    saidaDaFicha?.cancel();
    saidaDaFicha = superficieDeOrigem = undefined;
    ficha.style.removeProperty("transform");
    ficha.style.removeProperty("opacity");
    const rotaAnterior = itemAberto?.rota;
    const acionador = origem;
    const devolverFoco = () => {
      if (ficha.open) return;
      const alvo = acionador?.isConnected ? acionador : rotaAnterior && diretorio.querySelector("[data-circulos-abrir]");
      alvo?.focus({ preventScroll: true });
    };
    if (!seguindoLeitura && rotaAnterior && location.hash === rotaAnterior) {
      if (history.state?.potalaFicha) {
        window.addEventListener("popstate", () => requestAnimationFrame(devolverFoco), { once: true });
        history.back();
      } else {
        history.replaceState(history.state, "", "#tecnicas");
        devolverFoco();
      }
    } else if (!seguindoLeitura) devolverFoco();
    seguindoLeitura = false;
    itemAberto = undefined;
    carrossel?.aoAbrirFicha(false);
    origem = undefined;
  });

  alternarLista.hidden = false;
  lista.hidden = true;
  alternarLista.addEventListener("click", () => {
    listaExpandida = !listaExpandida;
    lista.hidden = !listaExpandida;
    alternarLista.setAttribute("aria-expanded", String(listaExpandida));
    alternarLista.textContent = listaExpandida ? "Recolher lista de oráculos" : "Ver todos os oráculos";
  });

  return {
    atualizar(ofertasPublicadas, filtrado = false) {
      ofertas = ofertasPublicadas;
      const visiveis = oraculos.filter(({ item }) => !item.hidden);
      lista.hidden = !listaExpandida || !visiveis.length;
      galeria.atualizar(visiveis);
      oraculosVisiveis = visiveis;
      vistaCarrossel.hidden = !visiveis.length;
      if (vistaCarrossel.open) carrossel?.atualizar(visiveis);
      vistaRoda.hidden = filtrado;
      if (vistaRoda.open) roda?.atualizar();
      atualizarGuia?.(filtrado);
      if (itemAberto && ficha.open) montarAgendamento();
    },
  };
}
