/*
 * A AGENDA VIVA NA PÁGINA "PROGRAMAÇÃO" — o bloco "Acontece agora no Potala".
 *
 * Aprimoramento progressivo, como os efeitos de Atendimentos: o HTML da página
 * continua inteiro (o índice das 16 modalidades, a introdução, o fecho) e este
 * módulo apenas ACRESCENTA uma seção antes do índice. Se o banco estiver fora do
 * ar, a origem for desconhecida (uma Preview) ou qualquer coisa falhar, a página
 * fica exatamente como era — nada é escondido nem trocado.
 *
 * Todo texto entra no DOM por textContent. Os dados são só os que o Owner marcou
 * para divulgação (list_public_courses): nenhum dado de aluno passa por aqui.
 *
 * A inscrição NÃO acontece aqui: cada encontro leva à página de Cursos, onde a
 * inscrição já tem seu fluxo, sua conta e seus avisos.
 */
import { classificarOrigem } from "../supabase/ambiente.js";
import {
  FUSO, JANELAS, ROTULO_DA_JANELA, agruparPorJanela, diaPorExtenso, faixaDeHorario, filtrar, haModalidadesMistas, janelaInicial,
  opcoesDeTipo, partesDoDia, prepararEncontros, proximoEncontro,
} from "./agenda-viva.js";

const el = (doc, tag, classe, texto) => {
  const n = doc.createElement(tag);
  if (classe) n.className = classe;
  if (texto != null && texto !== "") n.textContent = texto;
  return n;
};

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const FILTROS_PADRAO = Object.freeze({ tipo: "todos", modalidade: "todas", soComVagas: false });

function pastilha(doc, rotulo, ativa, aoClicar, extra = "") {
  const b = el(doc, "button", `agenda-viva__pastilha ${extra}`.trim(), rotulo);
  b.type = "button";
  b.setAttribute("aria-pressed", String(!!ativa));
  b.addEventListener("click", aoClicar);
  return b;
}

function grupoDeControle(doc, rotulo, idRotulo) {
  const g = el(doc, "div", "agenda-viva__grupo");
  g.appendChild(Object.assign(el(doc, "p", "agenda-viva__rotulo", rotulo), { id: idRotulo }));
  const opcoes = el(doc, "div", "agenda-viva__opcoes");
  opcoes.setAttribute("role", "group");
  opcoes.setAttribute("aria-labelledby", idRotulo);
  g.appendChild(opcoes);
  return { g, opcoes };
}

export function cartaoDoEncontro(doc, e, { agora = new Date(), fuso = FUSO, hrefTurma = "cursos.html" } = {}) {
  const li = el(doc, "li", "agenda-viva__item");
  li.setAttribute("data-encontro", e.id);

  const dia = partesDoDia(e.inicio, fuso);
  const data = el(doc, "time", "agenda-viva__data");
  data.setAttribute("datetime", e.inicio);
  data.appendChild(el(doc, "span", "agenda-viva__data-semana", dia.semana));
  data.appendChild(el(doc, "strong", "agenda-viva__data-dia", dia.dia));
  data.appendChild(el(doc, "span", "agenda-viva__data-mes", dia.mes));
  li.appendChild(data);

  const corpo = el(doc, "div", "agenda-viva__corpo");
  corpo.appendChild(el(doc, "p", "agenda-viva__meta", `${e.tipo} · ${e.modalidade}`));
  corpo.appendChild(el(doc, "h3", "agenda-viva__titulo", e.titulo));
  corpo.appendChild(el(doc, "p", "agenda-viva__quando", `${diaPorExtenso(e.inicio, agora, fuso)} · ${faixaDeHorario(e, fuso)}`));
  const detalhes = [e.professor && `Conduzido por ${e.professor}`, e.disponibilidade, e.valor].filter(Boolean);
  if (detalhes.length) corpo.appendChild(el(doc, "p", e.esgotado ? "agenda-viva__detalhe agenda-viva__detalhe--lotada" : "agenda-viva__detalhe", detalhes.join(" · ")));
  li.appendChild(corpo);

  const acao = el(doc, "a", "agenda-viva__acao", e.esgotado ? "Ver a turma" : "Ver turma e inscrição");
  acao.setAttribute("href", hrefTurma);
  li.appendChild(acao);
  return li;
}

/*
 * Monta a seção e devolve { secao, atualizar(encontros), mostrar(estado, texto, acao) }.
 * `estado` da lista: "carregando" | "erro" | "pronto".
 */
export function criarAgenda(doc, { agora = () => new Date(), fuso = FUSO, hrefTurma = "cursos.html", exemplo = false } = {}) {
  const secao = el(doc, "section", "agenda-viva");
  secao.id = "agenda";
  secao.setAttribute("data-agenda-viva", "");
  secao.setAttribute("aria-labelledby", "agenda-viva-titulo");

  const cabeca = el(doc, "header", "agenda-viva__cabeca");
  const titulos = el(doc, "div");
  titulos.appendChild(el(doc, "p", "guided-kicker", "Acontece agora no Potala"));
  const h2 = el(doc, "h2", "agenda-viva__h2", "O que está marcado para os próximos dias.");
  h2.id = "agenda-viva-titulo";
  titulos.appendChild(h2);
  cabeca.appendChild(titulos);
  cabeca.appendChild(el(doc, "p", "agenda-viva__lead", "Turmas, oficinas, palestras e encontros com data. As atividades que acontecem toda semana estão logo abaixo, organizadas por categoria."));
  secao.appendChild(cabeca);

  if (exemplo) secao.appendChild(el(doc, "p", "agenda-viva__exemplo", "Dados de exemplo, só neste computador. No site publicado aparecem apenas as turmas que o Instituto marcou para divulgação."));

  const controles = el(doc, "div", "agenda-viva__controles");
  secao.appendChild(controles);
  const estado = el(doc, "p", "agenda-viva__estado");
  estado.setAttribute("role", "status");
  estado.setAttribute("aria-live", "polite");
  secao.appendChild(estado);
  const lista = el(doc, "ol", "agenda-viva__lista");
  lista.setAttribute("aria-label", "Encontros marcados");
  secao.appendChild(lista);
  const aviso = el(doc, "div", "agenda-viva__aviso");
  aviso.hidden = true;
  secao.appendChild(aviso);

  let encontros = [];
  let janela = "hoje";
  let filtros = { ...FILTROS_PADRAO };
  let escolhaDoUsuario = false;

  const limpar = (n) => { while (n.firstChild) n.removeChild(n.firstChild); };
  const filtrosAtivos = () => filtros.tipo !== "todos" || filtros.modalidade !== "todas" || filtros.soComVagas;

  function mostrarAviso(texto, ...acoes) {
    limpar(aviso);
    aviso.hidden = !texto;
    if (!texto) return;
    aviso.appendChild(el(doc, "p", "", texto));
    acoes.filter(Boolean).forEach((a) => aviso.appendChild(a));
  }

  const botaoDeAviso = (rotulo, aoClicar) => {
    const b = el(doc, "button", "agenda-viva__pastilha agenda-viva__pastilha--acao", rotulo);
    b.type = "button";
    b.addEventListener("click", aoClicar);
    return b;
  };
  const linkDeAviso = (rotulo, href) => {
    const a = el(doc, "a", "agenda-viva__acao agenda-viva__acao--solta", rotulo);
    a.setAttribute("href", href);
    return a;
  };

  function desenharControles(grupos) {
    limpar(controles);

    const quando = grupoDeControle(doc, "Quando", "agenda-viva-quando");
    for (const j of JANELAS) {
      quando.opcoes.appendChild(pastilha(doc, `${ROTULO_DA_JANELA[j]} · ${grupos[j].length}`, janela === j, () => { janela = j; escolhaDoUsuario = true; desenhar(); }));
    }
    controles.appendChild(quando.g);

    const tipos = opcoesDeTipo(encontros);
    if (tipos.length > 1) {
      const t = grupoDeControle(doc, "Tipo", "agenda-viva-tipo");
      t.opcoes.appendChild(pastilha(doc, "Todos", filtros.tipo === "todos", () => { filtros.tipo = "todos"; desenhar(); }));
      tipos.forEach((o) => t.opcoes.appendChild(pastilha(doc, o.rotulo, filtros.tipo === o.id, () => { filtros.tipo = o.id; desenhar(); })));
      controles.appendChild(t.g);
    }

    if (haModalidadesMistas(encontros)) {
      const m = grupoDeControle(doc, "Modalidade", "agenda-viva-modalidade");
      [["todas", "Todas"], ["presencial", "Presencial"], ["online", "Online"]].forEach(([id, rotulo]) => {
        m.opcoes.appendChild(pastilha(doc, rotulo, filtros.modalidade === id, () => { filtros.modalidade = id; desenhar(); }));
      });
      controles.appendChild(m.g);
    }

    if (encontros.some((e) => e.esgotado)) {
      const rotulo = el(doc, "label", "agenda-viva__vagas");
      const caixa = doc.createElement("input");
      caixa.type = "checkbox";
      caixa.checked = filtros.soComVagas;
      caixa.addEventListener("change", () => { filtros.soComVagas = caixa.checked; desenhar(); });
      rotulo.appendChild(caixa);
      rotulo.appendChild(el(doc, "span", "", "Só com vagas"));
      controles.appendChild(rotulo);
    }

    if (filtrosAtivos()) {
      controles.appendChild(botaoDeAviso("Limpar filtros", () => { filtros = { ...FILTROS_PADRAO }; desenhar(); }));
    }
  }

  function desenhar() {
    secao.removeAttribute("aria-busy");
    const agoraData = agora();
    const grupos = agruparPorJanela(filtrar(encontros, filtros), agoraData, fuso);
    if (!escolhaDoUsuario) janela = janelaInicial(grupos);
    desenharControles(grupos);

    limpar(lista);
    const itens = grupos[janela];
    itens.forEach((e) => lista.appendChild(cartaoDoEncontro(doc, e, { agora: agoraData, fuso, hrefTurma })));

    if (itens.length) {
      estado.textContent = plural(itens.length, "encontro", "encontros") + (janela === "hoje" ? " hoje." : janela === "semana" ? " nesta semana." : " mais adiante.");
      mostrarAviso("");
      return;
    }

    estado.textContent = "";
    const seguinte = proximoEncontro(grupos);
    if (!encontros.length) {
      mostrarAviso("Ainda não há turmas ou encontros com data marcada para divulgar aqui. Quando o Instituto abrir novas turmas, elas aparecem nesta agenda.",
        linkDeAviso("Ver os cursos", hrefTurma), linkDeAviso("Falar com a Recepção", "recepcao.html"));
    } else if (filtrosAtivos() && !seguinte) {
      mostrarAviso("Nenhum encontro corresponde a esses filtros.", botaoDeAviso("Limpar filtros", () => { filtros = { ...FILTROS_PADRAO }; desenhar(); }));
    } else if (seguinte) {
      const quando = diaPorExtenso(seguinte.encontro.inicio, agoraData, fuso);
      const onde = janela === "hoje" ? "Nada marcado para hoje." : janela === "semana" ? "Nada marcado para esta semana." : "Nada marcado para mais adiante.";
      mostrarAviso(`${onde} O próximo encontro é ${quando.toLowerCase()}: ${seguinte.encontro.titulo}.`,
        botaoDeAviso(`Ver ${ROTULO_DA_JANELA[seguinte.janela].toLowerCase()}`, () => { janela = seguinte.janela; escolhaDoUsuario = true; desenhar(); }));
    } else {
      mostrarAviso("Nenhum encontro marcado por enquanto.", linkDeAviso("Ver os cursos", hrefTurma));
    }
  }

  return {
    secao,
    atualizar(novos) { encontros = Array.isArray(novos) ? novos : []; escolhaDoUsuario = false; desenhar(); },
    carregando() {
      secao.setAttribute("aria-busy", "true");
      limpar(controles); limpar(lista);
      estado.textContent = "";
      mostrarAviso("Carregando a agenda…");
    },
    falhou(aoTentar) {
      secao.removeAttribute("aria-busy");
      limpar(controles); limpar(lista);
      estado.textContent = "";
      mostrarAviso("Não foi possível carregar a agenda agora. As categorias abaixo continuam disponíveis.", botaoDeAviso("Tentar de novo", aoTentar));
    },
  };
}

/* Insere a agenda antes do índice por categoria e a alimenta. `buscar` devolve as linhas do banco. */
export async function iniciarAgendaViva({ doc = globalThis.document, buscar, agora = () => new Date(), fuso = FUSO, exemplo = false } = {}) {
  if (!doc || typeof buscar !== "function") return null;
  const ancora = doc.querySelector("[data-categorias]");
  if (!ancora || doc.querySelector("[data-agenda-viva]")) return null;

  const agenda = criarAgenda(doc, { agora, fuso, exemplo });
  ancora.parentNode.insertBefore(agenda.secao, ancora);

  const carregar = async () => {
    agenda.carregando();
    try {
      agenda.atualizar(prepararEncontros(await buscar(), fuso));
    } catch {
      agenda.falhou(carregar);
    }
  };
  await carregar();
  return agenda;
}

async function iniciarAutomatico() {
  const origem = classificarOrigem(globalThis.location?.origin || "");
  if (origem === "desconhecido") return; // Preview sem banco autorizado: a página fica como está.
  const exemplo = origem === "local" && new URLSearchParams(globalThis.location.search).has("exemplo");
  const buscar = exemplo
    ? async () => (await import("./agenda-viva-exemplo.js")).linhasDeExemplo(new Date())
    : async () => {
      const [{ SUPABASE_CONFIG }, { criarRestPublico }] = await Promise.all([import("../supabase/config.js"), import("../supabase/rest.js")]);
      return criarRestPublico({ config: SUPABASE_CONFIG }).rpc("list_public_courses", {});
    };
  await iniciarAgendaViva({ buscar, exemplo });
}

if (typeof document !== "undefined" && document.querySelector("[data-categorias]")) {
  iniciarAutomatico().catch(() => {});
}
