const FUSO = "America/Sao_Paulo";
const HORA = 3_600_000;
const HORARIO = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, dateStyle: "long", timeStyle: "short" });
const CAMPO = new Intl.DateTimeFormat("en-CA", {
  timeZone: FUSO, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
const VISOES = { planetas: "Planetas", aspectos: "Aspectos", casas: "Casas" };

export function dataCivil(data) {
  const partes = Object.fromEntries(CAMPO.formatToParts(data).map(({ type, value }) => [type, value]));
  return `${partes.year}-${partes.month}-${partes.day}T${partes.hour}:${partes.minute}`;
}

export function instanteLocal(civil) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(civil)) return null;
  const parede = Date.parse(`${civil}:00Z`);
  if (!Number.isFinite(parede)) return null;
  let instante = parede;
  for (let tentativa = 0; tentativa < 3; tentativa += 1) {
    const local = dataCivil(new Date(instante));
    if (local === civil) return new Date(instante);
    instante += parede - Date.parse(`${local}:00Z`);
  }
  return null;
}

function dentroDoPeriodo(data) {
  const ano = Number(dataCivil(data).slice(0, 4));
  return ano >= 2000 && ano <= 2099;
}

function iniciar(raiz, { LOCAIS, calcularCeu, aplicarLeitura, formatarLongitude }, montarMapa) {
  const buscar = (chave) => raiz.querySelector(`[data-sky-${chave}]`);
  const cidade = buscar("city");
  const linha = buscar("reading");
  const campo = buscar("date");
  const horario = buscar("timestamp");
  const painel = buscar("data");
  const animar = buscar("play");
  const status = buscar("status");
  const visoes = [...raiz.querySelectorAll("[data-sky-view]")];
  const passos = [...raiz.querySelectorAll("[data-sky-step]")];
  const desenhar = montarMapa(buscar("chart"), selecionarCorpo);
  let instante;
  let ceu;
  let mapa;
  let timer = 0;
  let modo = "agora";
  let visao = "planetas";
  let destaque;
  let noQuadro = false;

  function selecionarCorpo(id) {
    destaque = destaque === id ? undefined : id;
    desenhar(mapa, destaque);
    if (visao === "planetas") {
      for (const botao of painel.querySelectorAll("[data-sky-body]")) {
        botao.setAttribute("aria-pressed", String(botao.dataset.skyBody === destaque));
      }
    }
  }

  function montarLista() {
    const corpoEmFoco = document.activeElement?.dataset.skyBody;
    const lista = document.createElement("ul");
    if (visao === "planetas") {
      for (const planeta of mapa.planetas) {
        const item = document.createElement("li");
        const botao = document.createElement("button");
        const glifo = document.createElement("span");
        const nome = document.createElement("strong");
        const posicao = document.createElement("span");
        glifo.className = "care-sky__glyph";
        glifo.setAttribute("aria-hidden", "true");
        glifo.textContent = planeta.glifo;
        nome.textContent = planeta.nome;
        posicao.textContent = formatarLongitude(planeta.grau) + (planeta.retrogrado ? " · retrógrado" : "");
        botao.type = "button";
        botao.dataset.skyBody = planeta.id;
        botao.setAttribute("aria-pressed", String(destaque === planeta.id));
        botao.append(glifo, nome, posicao);
        item.append(botao);
        lista.append(item);
      }
    } else {
      const linhas = visao === "casas"
        ? mapa.casas.map((grau, indice) => [`Casa ${indice + 1}`, formatarLongitude(grau)])
        : mapa.aspectos.map(({ origem, destino, nome, detalhe }) => [
          `${origem.nome} ${nome === "Drishti" ? "→" : "·"} ${destino.nome}`, `${nome} · ${detalhe}`,
        ]);
      for (const [rotulo, valor] of linhas) {
        const item = document.createElement("li");
        const nome = document.createElement("strong");
        const detalhe = document.createElement("span");
        nome.textContent = rotulo;
        detalhe.textContent = valor;
        item.append(nome, detalhe);
        lista.append(item);
      }
    }
    painel.setAttribute("aria-label", VISOES[visao]);
    if (!lista.childElementCount) {
      const vazio = document.createElement("p");
      vazio.textContent = "Nenhum aspecto nos critérios desta leitura para o instante escolhido.";
      painel.replaceChildren(vazio);
      return;
    }
    painel.replaceChildren(lista);
    if (corpoEmFoco) {
      [...painel.querySelectorAll("button")].find((botao) => botao.dataset.skyBody === corpoEmFoco)?.focus({ preventScroll: true });
    }
  }

  function renderizarLeitura() {
    mapa = aplicarLeitura(ceu, linha.value);
    if (!mapa.planetas.some(({ id }) => id === destaque)) destaque = undefined;
    buscar("method").textContent = mapa.metodo;
    buscar("reading-title").textContent = mapa.titulo;
    buscar("reading-text").textContent = mapa.texto;
    buscar("moon").textContent = `${ceu.fase} em ${mapa.signoLunar} · ${Math.round(ceu.iluminacao * 100)}% iluminada`;
    const retrogrados = mapa.planetas.filter(({ retrogrado }) => retrogrado).map(({ nome }) => nome);
    buscar("retrogrades").textContent = retrogrados.length ? `Retrógrados · ${retrogrados.join(", ")}` : "Sem planetas retrógrados nesta leitura";
    buscar("angles").textContent = `ASC ${formatarLongitude(mapa.asc)} · MC ${formatarLongitude(mapa.mc)}`;
    desenhar(mapa, destaque);
    montarLista();
  }

  function mostrar(data) {
    instante = data;
    ceu = calcularCeu(data, LOCAIS[cidade.value]);
    horario.dateTime = data.toISOString();
    horario.textContent = HORARIO.format(data);
    if (document.activeElement !== campo) campo.value = dataCivil(data);
    for (const passo of passos) passo.disabled = !dentroDoPeriodo(new Date(+data + HORA * Number(passo.dataset.skyStep)));
    renderizarLeitura();
  }

  function atualizarModo(novoModo) {
    modo = novoModo;
    status.dataset.skyStatus = modo;
    buscar("mode").textContent = modo === "agora" ? "Ao vivo" : modo === "animacao" ? "Simulação · 1 h por segundo" : "Céu em outro horário";
    animar.setAttribute("aria-pressed", String(modo === "animacao"));
    animar.textContent = modo === "animacao" ? "Pausar" : "Animar";
  }

  function agendar() {
    clearTimeout(timer);
    if (modo === "consulta" || document.hidden || !noQuadro) return;
    const atraso = modo === "agora" ? 60_000 - Date.now() % 60_000 + 25 : 1_000;
    timer = setTimeout(() => {
      if (modo === "agora") mostrar(new Date());
      else {
        const proximo = new Date(+instante + HORA);
        if (dentroDoPeriodo(proximo)) mostrar(proximo);
        else atualizarModo("consulta");
      }
      agendar();
    }, atraso);
  }

  function mudarHorario(data, novoModo) {
    atualizarModo(novoModo);
    mostrar(data);
    agendar();
  }

  cidade.addEventListener("change", () => mostrar(modo === "agora" ? new Date() : instante));
  linha.addEventListener("change", () => { painel.scrollTop = 0; renderizarLeitura(); });
  painel.addEventListener("click", (evento) => {
    const botao = evento.target.closest("[data-sky-body]");
    if (botao) selecionarCorpo(botao.dataset.skyBody);
  });
  for (const botao of visoes) {
    botao.addEventListener("click", () => {
      visao = botao.dataset.skyView;
      for (const outro of visoes) outro.setAttribute("aria-pressed", String(outro === botao));
      painel.scrollTop = 0;
      montarLista();
    });
  }
  for (const passo of passos) {
    passo.addEventListener("click", () => mudarHorario(new Date(+instante + HORA * Number(passo.dataset.skyStep)), "consulta"));
  }
  campo.addEventListener("change", () => {
    const data = instanteLocal(campo.value);
    if (data && dentroDoPeriodo(data)) mudarHorario(data, "consulta");
    else {
      campo.setCustomValidity("Escolha uma data válida entre 2000 e 2099 no horário de Brasília.");
      campo.reportValidity();
    }
  });
  campo.addEventListener("input", () => campo.setCustomValidity(""));
  campo.addEventListener("blur", () => {
    campo.setCustomValidity("");
    campo.value = dataCivil(instante);
  });
  buscar("now").addEventListener("click", () => mudarHorario(new Date(), "agora"));
  animar.addEventListener("click", () => {
    atualizarModo(modo === "animacao" ? "consulta" : "animacao");
    agendar();
  });
  new IntersectionObserver((entradas) => {
    noQuadro = entradas.at(-1).isIntersecting;
    if (noQuadro && modo === "agora") mostrar(new Date());
    agendar();
  }).observe(raiz);
  document.addEventListener("visibilitychange", () => {
    if (noQuadro && !document.hidden && modo === "agora") mostrar(new Date());
    agendar();
  });

  mostrar(new Date());
  raiz.hidden = false;
}

const raiz = globalThis.document?.querySelector("[data-live-sky]");
if (raiz) {
  const aproximacao = new IntersectionObserver((entradas) => {
    if (!entradas.some(({ isIntersecting }) => isIntersecting)) return;
    aproximacao.disconnect();
    Promise.all([import("./ceu-calculo.js"), import("./ceu-mapa.js")])
      .then(([calculos, { montarMapa }]) => iniciar(raiz, calculos, montarMapa))
      .catch((erro) => console.warn("Céu de agora indisponível.", erro));
  }, { rootMargin: "500px" });
  aproximacao.observe(raiz.closest("#astrologias"));
}
