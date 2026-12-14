import { STATUS_DE_ATENDIMENTO } from "../../modelos.js";
import { e, falhaDeCarregamento, leituraFalhou, papelProfissional, secao, vazio } from "./comum.js";
import { aulasDoProfessor as secaoAulasDoProfessor } from "./aulas-do-professor.js";
import { ambienteDeDemonstracao, pixDemonstrativoCompacto } from "../../pagamentos/pix-demonstracao.js";
import { caminhoDaSala } from "../../../sala/estado-sala.js";
import { jornadaDeAtendimento, renderizarJornada } from "../jornada-pedido.js";
import { estadoDeLiberacao } from "../../pagamentos/liberacao.js";
import { linhaDoVinculo, precoOficialDoVinculo } from "../vinculo-pedido.js";
import { PROXIMOS_PASSOS_COM_HORARIO, PROXIMOS_PASSOS_SEM_HORARIO, ROTULO_REVISAR, VALOR_NAO_DEFINIDO } from "../revisao-solicitacao.js";
import { painelPix, painelPixInformativo } from "../../pagamentos/painel-pix.js";
import { SEM_NOME, TEXTO_SERVICO_INDISPONIVEL, catalogoDeServicos, duracaoLegivel, estadoDaSelecao, horarioInicialDaOferta, montarSelecao, ofertasParaPedidoSemHorario, precoLegivel, quandoLegivel } from "../selecao-atendimento.js";

/*
 * O link existe só para consulta online confirmada e futura. Ele não prova
 * acesso: a página da sala pergunta ao banco quem é a pessoa e se a janela abriu.
 */
export function ligacaoDaSala(pedido, tipo, agora = new Date()) {
  if (tipo !== "confirmada" || pedido?.modalidade !== "online" || !pedido.id) return "";
  try { caminhoDaSala(pedido.id); } catch { return ""; }
  if (pedido.salaCliente === "payment_required") return '<p class="mp-atendimento-sala mp-aviso">O servidor ainda exige pagamento para liberar esta sala. Fale com a equipe.</p>';
  if (pedido.salaCliente === "expired" || pedido.salaCliente === "closed") return '<p class="mp-atendimento-sala mp-nota">Esta sala não está mais aberta.</p>';
  if (pedido.salaCliente !== "open" && pedido.salaCliente !== "too_early") return '<p class="mp-atendimento-sala mp-nota">A disponibilidade da sala não pôde ser confirmada agora. Atualize a página.</p>';
  const inicio = new Date(pedido.inicio || "");
  const referencia = agora instanceof Date ? agora : new Date(agora);
  /* Espelho da janela do banco, só para a tela: antes de abrir diz quando abre; o acesso real é decidido na sala. */
  if (Number.isFinite(inicio.valueOf()) && referencia.valueOf() < inicio.valueOf() - 15 * 60 * 1000) {
    const abre = new Date(inicio.valueOf() - 15 * 60 * 1000);
    return `<p class="mp-atendimento-sala"><span class="mp-nota">A sala abre ${e(quandoAbre(abre, referencia))}, 15 minutos antes do horário. Atualize a página nesse horário.</span></p>`;
  }
  if (pedido.salaCliente !== "open") return '<p class="mp-atendimento-sala mp-nota">A sala ainda não foi liberada pelo servidor. Atualize a página no horário do atendimento.</p>';
  try {
    return `<p class="mp-atendimento-sala"><a class="mp-botao" href="${e(caminhoDaSala(pedido.id))}">Entrar na sala</a> <span class="mp-nota">A sala abre 15 minutos antes do horário.</span></p>`;
  } catch { return ""; }
}

const diaSP = (data) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(data);
function quandoAbre(abre, agora) {
  const hora = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(abre);
  const dias = Math.round((Date.parse(`${diaSP(abre)}T00:00:00Z`) - Date.parse(`${diaSP(agora)}T00:00:00Z`)) / 86400000);
  if (dias === 0) return `hoje às ${hora}`;
  if (dias === 1) return `amanhã às ${hora}`;
  return `em ${new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" }).format(abre)} às ${hora}`;
}

const TOLERANCIA_DA_SALA_MS = 30 * 60 * 1000;
const PERIODOS = Object.freeze({ manha: "Manhã", tarde: "Tarde", noite: "Noite" });
const MODALIDADES = Object.freeze({ presencial: "Presencial", online: "Online" });

function dataLegivel(valor) {
  const data = /^\d{4}-\d{2}-\d{2}$/.test(valor || "") ? new Date(`${valor}T12:00:00`) : null;
  return data && !Number.isNaN(data.valueOf())
    ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "long" }).format(data)
    : "Data a combinar";
}

function horarioLegivel(valor) {
  const data = valor ? new Date(valor) : null;
  return data && !Number.isNaN(data.valueOf())
    ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "full", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(data)
    : "Horário a confirmar";
}

/* PAY-02: painel Pix so aparece com a chave ligada (pix.ativo) e so em pedidos aguardando; desligado, nada muda. */
function painelDoPedido(pedido, tipo, pix) {
  const opcao = pix?.opcoes?.[pedido.id] || null;
  const pagamento = pix?.porPedido?.[pedido.id] ?? null;
  const estadoOficial = pedido.vinculo?.payment_state;
  const cobrancaExistente = Boolean(pagamento?.status) || Boolean(estadoOficial && estadoOficial !== "nenhum");
  if (tipo === "confirmada" && cobrancaExistente) {
    const centavos = pedido.vinculo?.charged_amount_cents > 0 ? pedido.vinculo.charged_amount_cents : pagamento?.amount_cents;
    const valor = Number.isInteger(centavos) && centavos > 0
      ? new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(centavos / 100) : null;
    return `<div class="mp-pagamento-informativo" data-pagamento-confirmado><p><strong>${valor ? `Valor da cobrança: ${e(valor)}` : "Cobrança vinculada a esta consulta."}</strong></p><p class="mp-nota">Consulte a situação financeira no acompanhamento acima.</p></div>`;
  }
  if (tipo === "confirmada" && opcao?.amount_cents > 0) {
    const valor = new Intl.NumberFormat("pt-BR", { style: "currency", currency: opcao.currency || "BRL" }).format(opcao.amount_cents / 100);
    return `<div class="mp-pagamento-informativo" data-pagamento-confirmado><p><strong>Preço atual da oferta: ${e(valor)}</strong></p><p class="mp-nota">Informação de referência. Esta consulta já foi confirmada e nenhuma cobrança retroativa será criada.</p></div>`;
  }
  if (tipo !== "pedido" || !["recebida", "em_contato"].includes(pedido.status)) return "";
  const criacaoIndisponivel = ["pagamento_indisponivel", "horario_indisponivel"].includes(pedido.vinculo?.stage);
  const autorizado = pix?.ativo === true || pix?.pedidosAutorizados?.includes(pedido.id) || pagamento;
  /* PAY-05: modo informativo (valor e situacao, sem acao de pagar). So com a chave informativa ligada e a de pagamento desligada. */
  if (pix?.informativo === true && pix?.ativo !== true) {
    return painelPixInformativo({ pedido: { id: pedido.id, servico: pedido.servico }, pagamento: pix.porPedido?.[pedido.id] ?? null, leituraFalhou: pix.leituraFalhou === true });
  }
  if (!autorizado || (criacaoIndisponivel && !pagamento)) return "";
  return painelPix({
    pedido: { id: pedido.id, servico: pedido.servico, horario: pedido.inicio ? horarioLegivel(pedido.inicio) : "" },
    pagamento,
    resultado: pix.resultados?.[pedido.id],
    permitirCriacao: !criacaoIndisponivel,
  });
}

/* PAG-UX-01 PR 1: linha do tempo so de apresentacao, com os dados que a tela ja tem (sem consulta nova). Pedidos cancelados e anteriores ficam sem ela. */
function jornadaDoPedido(pedido, tipo, pix) {
  if (tipo !== "pedido" && tipo !== "confirmada") return "";
  const opcao = pix?.opcoes?.[pedido.id] ?? null;
  const pagamento = pix?.porPedido?.[pedido.id] ?? null;
  const pagamentoVisivel = pix?.ativo === true || pix?.informativo === true || Boolean(pix?.pedidosAutorizados?.includes(pedido.id)) || Boolean(pagamento) || Boolean(opcao);
  return renderizarJornada(jornadaDeAtendimento({ pedido, pagamento, opcao, pagamentoVisivel, liberacao: estadoDeLiberacao(pedido.liberacao) }));
}

/*
 * PAG-UX-03: o pedido devolvido pelo banco nao traz o offering_id, entao a demonstracao NAO e vinculada a uma cobranca
 * nem a oferta exata: usa o valor oficial do catalogo quando servico + modalidade apontam para um unico valor.
 * Ambiguo (duas ofertas com valores diferentes) ou sem valor: nao mostra nada. Sem painel real de Pix e so em pedidos aguardando.
 */
export const AVISO_VINCULO_DEMO = "Valor de referência do serviço; esta prévia ainda não está ligada a uma cobrança.";

export function precoDoPedidoPeloCatalogo(catalogo = []) {
  return (pedido) => {
    const valores = new Set(catalogo.filter((i) => i.servico === pedido?.servico && i.modalidade === pedido?.modalidade && i.valor).map((i) => i.valor));
    const mesmos = catalogo.filter((i) => i.servico === pedido?.servico && i.modalidade === pedido?.modalidade);
    return valores.size === 1 && mesmos.every((i) => i.valor) ? [...valores][0] : "";
  };
}

function pixDemonstrativoDoPedido(pedido, tipo, painelReal, precoDe) {
  if (painelReal || tipo !== "pedido" || !["recebida", "em_contato"].includes(pedido.status) || typeof precoDe !== "function") return "";
  /* Com contexto oficial nunca se infere preco pelo catalogo; so existe previa quando ainda nao ha cobranca real. */
  if (pedido.vinculo && pedido.vinculo.payment_state && pedido.vinculo.payment_state !== "nenhum") return "";
  const valor = pedido.vinculo ? precoOficialDoVinculo(pedido) : precoDe(pedido);
  return valor ? pixDemonstrativoCompacto({ servico: pedido.servico, valor, vinculo: AVISO_VINCULO_DEMO }) : "";
}

function listaDePedidos(atendimentos, vazioTexto = "Você ainda não fez uma solicitação de atendimento.", tipo = "pedido", agora = new Date(), pix = null, precoDe = null) {
  if (!atendimentos.length) return vazio({ texto: vazioTexto });
  return `<ol class="mp-atendimentos-lista">${atendimentos.map((pedido) => `<li class="mp-atendimento">
    <div>
      <p class="mp-status" data-status="${e(pedido.status)}">${e(tipo === "confirmada" ? "Confirmada" : STATUS_DE_ATENDIMENTO[pedido.status])}</p>
      <h3>${e(pedido.servico)}</h3>
      <p class="mp-cartao-detalhe">${e(MODALIDADES[pedido.modalidade])} · ${e(pedido.inicio ? horarioLegivel(pedido.inicio) : `${dataLegivel(pedido.dataPreferida)} · ${PERIODOS[pedido.periodoPreferido]}`)}</p>
    </div>
    ${ligacaoDaSala(pedido, tipo, agora)}
    <p class="mp-atendimento-nota">${tipo === "confirmada"
      ? "Consulta confirmada. Os detalhes também estão disponíveis na sua Agenda."
      : tipo === "anterior"
        ? "O horário confirmado já passou. Este registro não informa, sozinho, se o atendimento foi realizado."
        : pedido.status === "recebida"
      ? "A equipe recebeu seu pedido. Ele ainda não é uma consulta confirmada."
      : pedido.status === "em_contato"
        ? "A equipe está combinando os detalhes com você."
        : pedido.status === "encerrada"
          ? "Este pedido foi encerrado. Consulte sua Agenda para compromissos confirmados."
          : "Este pedido foi cancelado."}</p>
    ${tipo === "pedido" ? linhaDoVinculo(pedido) : ""}
    ${jornadaDoPedido(pedido, tipo, pix)}
    ${(() => { const real = painelDoPedido(pedido, tipo, pix); return real || pixDemonstrativoDoPedido(pedido, tipo, real, precoDe); })()}
  </li>`).join("")}</ol>`;
}

/*
 * Agenda de quem atende. O estado vem do banco (appointment_room_context); o link
 * da sala só aparece com a janela aberta — fora dela a tela diz quando abre. Mesmo
 * com o link, quem decide o acesso é a sala, que pergunta de novo ao banco.
 */
const ESTADOS_DA_CONSULTA = Object.freeze({
  open: "Sala aberta",
  too_early: "Confirmada",
  expired: "Horário encerrado",
  closed: "Sala encerrada",
  cancelled: "Cancelada",
  not_confirmed: "Aguardando confirmação",
  /* PAG-SEC-01: consulta confirmada cujo pré-pagamento ainda não vale. Fica fora de PROXIMAS de propósito: o banco devolve este
     estado antes de olhar o horário, então ele não diz se a consulta é futura. Sem o rótulo cairia em "Consulta". */
  payment_required: "Aguardando pagamento",
});

function horaLegivel(valor) {
  const data = valor ? new Date(valor) : null;
  return data && !Number.isNaN(data.valueOf())
    ? new Intl.DateTimeFormat("pt-BR", { timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(data)
    : "";
}

export function acessoDaConsultaProfissional(consulta) {
  if (consulta?.estado === "open" && consulta.modalidade === "online" && consulta.id) {
    try {
      return `<p class="mp-atendimento-sala"><a class="mp-botao" href="${e(caminhoDaSala(consulta.id))}">Entrar na sala</a> <span class="mp-nota">A sala fica aberta até ${e(horaLegivel(consulta.fecha))}.</span></p>`;
    } catch { return ""; }
  }
  if (consulta?.estado === "too_early" && consulta.modalidade === "online") {
    return `<p class="mp-nota">A sala abre às ${e(horaLegivel(consulta.abre))}, 15 minutos antes do horário.</p>`;
  }
  return "";
}

const PROXIMAS = new Set(["open", "too_early"]);

function agendaDeQuemAtende(consultas) {
  const porInicio = (a, b) => String(a.inicio || "").localeCompare(String(b.inicio || ""));
  const proximas = consultas.filter((item) => PROXIMAS.has(item.estado)).sort(porInicio);
  const anteriores = consultas.filter((item) => !PROXIMAS.has(item.estado)).sort((a, b) => porInicio(b, a)).slice(0, 10);
  const lista = (itens, vazioTexto) => (!itens.length ? vazio({ texto: vazioTexto }) : `<ol class="mp-atendimentos-lista">${itens.map((consulta) => `<li class="mp-atendimento" data-consulta-profissional="${e(consulta.id)}">
    <div>
      <p class="mp-status" data-status="${e(consulta.estado)}">${e(ESTADOS_DA_CONSULTA[consulta.estado] || "Consulta")}</p>
      <h3>${e(consulta.servico)}</h3>
      <p class="mp-cartao-detalhe">${e(MODALIDADES[consulta.modalidade] || "")} · ${e(horarioLegivel(consulta.inicio))}${consulta.cliente ? ` · ${e(consulta.cliente)}` : ""}</p>
    </div>
    ${acessoDaConsultaProfissional(consulta)}
  </li>`).join("")}</ol>`);
  return `${secao({
    id: "mp-agenda-profissional", classe: "mp-secao-profissional", kicker: "Como profissional", titulo: "Sua agenda de atendimentos",
    corpo: lista(proximas, "Nenhuma consulta futura atribuída a você."),
  })}${anteriores.length ? secao({
    id: "mp-agenda-profissional-anteriores", classe: "mp-secao-discreta mp-secao-profissional", kicker: "Histórico", titulo: "Consultas anteriores",
    corpo: lista(anteriores, ""),
  }) : ""}`;
}

/*
 * O catálogo público manda o serviço escolhido em `?atendimento=<offering_id>`.
 * Aqui isso só pré-seleciona o horário mais próximo daquele serviço: a lista
 * continua inteira, para que ninguém fique preso a uma escolha feita antes, e
 * o envio segue pelo mesmo caminho de sempre. Nenhuma regra é duplicada.
 */
export function escolhaDoEndereco(parametros) {
  const pedido = parametros?.get?.("atendimento");
  return typeof pedido === "string" && pedido.trim() ? pedido.trim() : null;
}

export function horarioSugerido(horarios, ofertaEscolhida) {
  if (!ofertaEscolhida) return null;
  const candidatos = horarios.filter((item) => item.offering_id === ofertaEscolhida);
  if (!candidatos.length) return null;
  return candidatos.reduce((cedo, item) => (
    String(item.starts_at) < String(cedo.starts_at) ? item : cedo
  ));
}

function formularioHorario(opcoes, horarios, ofertaEscolhida = null, selecao = null) {
  const modelo = montarSelecao({ opcoes, horarios, selecao });
  const ofertas = modelo.ofertas.filter((item) => item.comHorarios);
  if (!ofertas.length) return "";
  const escolhida = ofertaEscolhida ? ofertas.find((item) => item.id === ofertaEscolhida) || null : null;
  const opcaoDoEndereco = ofertaEscolhida ? opcoes.find((item) => item.id === ofertaEscolhida) || null : null;
  const inicialHorario = horarioInicialDaOferta(escolhida);
  const inicial = estadoDaSelecao(ofertas, {
    ofertaId: escolhida?.id || "",
    profissionalId: inicialHorario ? escolhida.profissionais[0].id : "",
    horarioId: inicialHorario?.id || "",
  });
  const aviso = !opcaoDoEndereco ? ""
    : escolhida && inicialHorario
      ? `<p class="mp-nota" data-atendimento-escolhido="${e(ofertaEscolhida)}">Você veio de <strong>${e(escolhida.servico)}</strong>${escolhida.profissionais[0].nome ? `, com ${e(escolhida.profissionais[0].nome)}` : ""}. Deixamos o horário mais próximo selecionado — você pode trocar por outro da lista.</p>`
      : escolhida
        ? `<p class="mp-nota" data-atendimento-escolhido="${e(ofertaEscolhida)}">Você veio de <strong>${e(escolhida.servico)}</strong>. Escolha o profissional que prefere e, depois, o horário.</p>`
        : `<p class="mp-aviso" role="status" data-atendimento-escolhido="${e(ofertaEscolhida)}">Não há horário aberto para <strong>${e(opcaoDoEndereco.service)}</strong> agora. Escolha outro atendimento da lista ou volte mais tarde.</p>`;
  const nomeDe = (profissional) => profissional.nome || SEM_NOME;
  const grupos = ofertas.map((oferta) => {
    const ativo = inicial.oferta?.id === oferta.id;
    return `<div class="mp-profissionais" data-profissionais-de="${e(oferta.id)}" role="radiogroup" aria-label="Profissionais de ${e(oferta.servico)}"${ativo ? "" : " hidden"}>
        ${oferta.profissionais.map((profissional) => {
    const abertos = profissional.horarios.length;
    const marcado = ativo && inicial.profissional?.id === profissional.id;
    return `<label class="mp-profissional-opcao"><input type="radio" name="profissionalId" value="${e(profissional.id)}"${marcado ? " checked" : ""}${!ativo || !abertos ? " disabled" : ""}${abertos ? "" : " data-sem-horarios=\"1\""}>
          <span><strong>${e(nomeDe(profissional))}</strong> <small>${abertos ? `${abertos} ${abertos === 1 ? "horário aberto" : "horários abertos"}` : "Sem horários abertos agora"}</small></span></label>`;
  }).join("")}
      </div>`;
  }).join("");
  const opcoesDeHorario = ofertas.flatMap((oferta) => oferta.profissionais.flatMap((profissional) => profissional.horarios.map((horario) => {
    const visivel = inicial.profissional?.id === profissional.id && inicial.oferta?.id === oferta.id;
    const duracao = duracaoLegivel(horario.inicio, horario.fim);
    return `<option value="${e(horario.id)}" data-oferta="${e(oferta.id)}" data-profissional="${e(profissional.id)}"${inicial.horario?.id === horario.id ? " selected" : ""}${visivel ? "" : " hidden disabled"}>${e(quandoLegivel(horario.inicio))}${duracao ? ` · ${e(duracao)}` : ""}</option>`;
  })));
  const resumo = inicial.resumo;
  const linha = (rotulo, chave) => `<div><dt>${rotulo}</dt><dd data-resumo="${chave}">${resumo ? e(resumo[chave]) : ""}</dd></div>`;
  return `<form class="mp-form mp-atendimento-form" data-form="atendimento" data-selecao="${e(JSON.stringify(ofertas))}" novalidate>
    ${aviso.replace("<p ", "<p data-oculta-na-revisao ")}
    <fieldset class="mp-passo" data-passo="atendimento" data-oculta-na-revisao>
      <legend><span class="mp-passo-numero">1</span> Atendimento</legend>
      <select name="ofertaId" data-selecao-campo="oferta" aria-label="Atendimento" required>
        <option value=""${inicial.oferta ? "" : " selected"}>Escolha o atendimento</option>
        ${ofertas.map((oferta) => `<option value="${e(oferta.id)}"${inicial.oferta?.id === oferta.id ? " selected" : ""}>${e(oferta.servico)} · ${oferta.modalidade === "online" ? "Online" : "Presencial"}${oferta.preco ? ` · ${e(precoLegivel(oferta.preco.centavos))}` : ""}</option>`).join("")}
      </select>
    </fieldset>
    <fieldset class="mp-passo" data-passo="profissional" data-oculta-na-revisao${inicial.oferta ? "" : " hidden"}>
      <legend><span class="mp-passo-numero">2</span> Profissional</legend>
      ${grupos}
    </fieldset>
    <fieldset class="mp-passo" data-passo="horario" data-oculta-na-revisao${inicial.profissional ? "" : " hidden"}>
      <legend><span class="mp-passo-numero">3</span> Horário</legend>
      <select name="horarioId" data-selecao-campo="horario" aria-label="Horário disponível" required>
        <option value=""${inicial.horario ? "" : " selected"}>Escolha um horário disponível</option>
        ${opcoesDeHorario.join("")}
      </select>
    </fieldset>
    <h3 class="mp-revisao-titulo" data-revisao data-revisao-titulo tabindex="-1" hidden>Revise antes de confirmar</h3>
    <div class="mp-resumo-selecao" data-selecao-resumo aria-live="polite"${resumo ? "" : " hidden"}>
      <p class="mp-kicker">Resumo do pedido</p>
      <dl>${linha("Atendimento", "servico")}${linha("Profissional", "profissional")}${linha("Quando", "quando")}${linha("Duração", "duracao")}${linha("Modalidade", "modalidade")}${linha("Valor", "preco")}</dl>
    </div>
    <p class="mp-nota" data-revisao hidden>${e(PROXIMOS_PASSOS_COM_HORARIO)}</p>
    <p class="mp-nota" data-oculta-na-revisao>Ao confirmar, o horário fica reservado para você. A consulta só entra na Agenda depois da confirmação. Se o atendimento tiver pagamento por Pix, o Pix com o valor oficial é preparado logo após a confirmação.</p>
    <p class="mp-form-status" data-form-status role="alert"></p>
    <div class="mp-revisao-acoes">
      <button class="mp-botao mp-botao-secundario" type="button" data-revisao-voltar hidden>Voltar</button>
      <button class="mp-botao" type="submit">${ROTULO_REVISAR}</button>
    </div>
  </form>`;
}

/*
 * Pedido sem horario: o cliente escolhe o servico publicado e diz uma preferencia de dia e periodo.
 * Usa submit_authenticated_appointment_request (identidade da sessao, RLS e limite no banco).
 * Nao reserva nada: a equipe escolhe profissional e horario e so entao a consulta e confirmada.
 */
export function hojeISO(agora = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(agora);
}

/* Fim de cada período (hora cheia, America/Sao_Paulo): hoje só vale o período que ainda não terminou. */
const FIM_DO_PERIODO = Object.freeze({ manha: 12, tarde: 18, noite: 24 });
export function periodoEncerrado(dia, periodo, agora = new Date()) {
  if (dia !== hojeISO(agora) || !FIM_DO_PERIODO[periodo]) return false;
  const hora = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", hourCycle: "h23" }).format(agora));
  const minutos = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", minute: "2-digit" }).format(agora));
  return hora + minutos / 60 >= FIM_DO_PERIODO[periodo];
}

export function amanhaISO(agora = new Date()) {
  const d = new Date(agora.valueOf() + 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);
}

function formularioSemHorario(opcoes, temHorarios, ofertaEscolhida, agora, semProfissionais = false, catalogo = []) {
  const valorDe = (id) => catalogo.find((c) => c.id === id)?.valor || "";
  if (!opcoes.length && semProfissionais) return `<p class="mp-aviso" role="status" data-sem-profissionais>No momento nenhum atendimento tem profissional habilitado. Novos pedidos ficam indisponíveis até a equipe habilitar um profissional.</p>`;
  if (!opcoes.length) return `<p class="mp-aviso" role="status">Ainda não há serviços de atendimento publicados pelo Instituto.</p>`;
  const minimo = hojeISO(agora);
  const livres = Object.keys(PERIODOS).filter((periodo) => !periodoEncerrado(minimo, periodo, agora));
  const diaInicial = livres.length ? minimo : amanhaISO(agora);
  const titulo = temHorarios ? "Prefere outro dia? Peça sem escolher horário" : "Peça seu atendimento";
  const nota = temHorarios
    ? "Se nenhum horário acima servir, diga sua preferência. A equipe responde com profissional e horário."
    : "Não há horários abertos agora, mas você pode pedir mesmo assim. A equipe responde com profissional e horário.";
  return `<form class="mp-form mp-atendimento-form" data-form="atendimento-sem-horario" novalidate>
    <p class="mp-kicker" data-oculta-na-revisao>${e(titulo)}</p>
    <h3 class="mp-revisao-titulo" data-revisao data-revisao-titulo tabindex="-1" hidden>Revise antes de confirmar</h3>
    <p class="mp-nota" data-oculta-na-revisao>${e(nota)}</p>
    <label data-oculta-na-revisao>Serviço
      <select name="ofertaId" required>
        <option value="">Escolha o serviço</option>
        ${opcoes.map((item) => `<option value="${e(item.id)}" data-modalidade="${item.modality === "online" ? "online" : "presencial"}" data-servico="${e(item.service)}" data-valor="${e(valorDe(item.id) || VALOR_NAO_DEFINIDO)}"${item.id === ofertaEscolhida ? " selected" : ""}>${e(item.service)} · ${item.modality === "online" ? "Online" : "Presencial"}${valorDe(item.id) ? ` · ${e(valorDe(item.id))}` : ""}</option>`).join("")}
      </select>
    </label>
    <label data-oculta-na-revisao>Dia de preferência
      <input type="date" name="dataPreferida" min="${e(minimo)}" value="${e(diaInicial)}" required>
    </label>
    <label data-oculta-na-revisao>Período de preferência
      <select name="periodoPreferido" required>
        ${Object.entries(PERIODOS).map(([valor, nome]) => `<option value="${valor}"${diaInicial === minimo && periodoEncerrado(minimo, valor, agora) ? " disabled" : ""}>${nome}</option>`).join("")}
      </select>
    </label>
    <div class="mp-resumo-selecao" data-revisao hidden aria-live="polite">
      <p class="mp-kicker">Resumo do pedido</p>
      <dl data-revisao-linhas></dl>
    </div>
    <p class="mp-nota" data-revisao hidden>${e(PROXIMOS_PASSOS_SEM_HORARIO)}</p>
    <p class="mp-nota" data-oculta-na-revisao>Isto é uma solicitação, não uma consulta marcada. Ela aparece abaixo em "Aguardando confirmação".</p>
    <p class="mp-form-status" data-form-status role="alert"></p>
    <div class="mp-revisao-acoes">
      <button class="mp-botao mp-botao-secundario" type="button" data-revisao-voltar hidden>Voltar</button>
      <button class="mp-botao" type="submit">${ROTULO_REVISAR}</button>
    </div>
  </form>`;
}

/*
 * Selecao de profissionais que NAO carregou (sessao expirada, autorizacao recusada, rede): nunca cai no modo legado.
 * Sem saber quem pode atender, nao oferecemos horario nem pedido; o servidor continua sendo a ultima palavra.
 * "Modo legado" so existe quando a funcao nova nao esta publicada no banco (a leitura devolve null sem erro).
 */
export const TEXTO_SELECAO_INDISPONIVEL = "Não conseguimos confirmar agora quais profissionais podem atender. Por segurança, não mostramos horários nem pedidos até conseguir. Nada foi enviado.";

function formulario(opcoes, horarios, ofertaEscolhida = null, agora = new Date(), selecao = null, selecaoFalhou = false) {
  if (selecaoFalhou) return `<div data-selecao-indisponivel>${falhaDeCarregamento({ texto: TEXTO_SELECAO_INDISPONIVEL })}</div>`;
  const comHorario = formularioHorario(opcoes, horarios, ofertaEscolhida, selecao);
  const pedidosLivres = ofertasParaPedidoSemHorario(opcoes, selecao);
  const catalogo = catalogoDeServicos(opcoes, selecao);
  return `${quadroDeServicos(catalogo, ofertaEscolhida)}${comHorario}${formularioSemHorario(pedidosLivres, Boolean(comHorario), ofertaEscolhida, agora, opcoes.length > 0 && !pedidosLivres.length, catalogo)}`;
}

/*
 * FIN-UX-01: servicos e valores oficiais, visiveis mesmo sem horarios abertos. So leitura do servidor.
 * Servico sem profissional elegivel aparece como indisponivel (sem campo, sem botao e fora dos selects de pedido).
 * "Valor ainda nao definido" nunca significa gratuito.
 */
/*
 * PAG-UX-03: "Escolha seu atendimento". Uma linha por oferta (offering_id), nunca agrupando ofertas da mesma modalidade.
 * Tres grupos, todos vindos do banco: A) disponivel com valor, B) disponivel com valor ainda nao definido (continua
 * solicitavel, sem cobranca), C) indisponivel (sem acao de contratar). Preco ausente nao e indisponibilidade; zero nao e gratis.
 * Escolher so prepara o formulario existente (escolherAtendimento): nada e enviado nem gravado aqui.
 */
export const TITULO_CATALOGO = "Escolha seu atendimento";
export const SUBTITULO_CATALOGO = "Conheça os atendimentos disponíveis, escolha o profissional e confira os valores antes de solicitar.";
export const ROTULO_ESCOLHER = "Escolher atendimento";
export const ROTULO_SOLICITAR_INFORMACOES = "Solicitar informações";
export const ROTULO_INDISPONIVEL = "Indisponível no momento";
const PROFISSIONAL_NEUTRO = "Profissional definido pela equipe";

function quemAtende(item) {
  if (!item.profissionais.length) return item.totalProfissionais > 1 ? `${item.totalProfissionais} profissionais habilitados` : PROFISSIONAL_NEUTRO;
  return `Com ${item.profissionais.join(", ").replace(/, ([^,]*)$/, " e $1")}`;
}

function ofertaDoCatalogo(item, ofertaEscolhida) {
  const modalidade = item.modalidade === "online" ? "Online" : "Presencial";
  const estado = !item.disponivel ? "indisponivel" : item.valor ? "com-valor" : "sem-valor";
  const descricao = `${item.servico}, ${modalidade}${item.disponivel ? `, ${quemAtende(item)}` : ""}, ${item.valorTexto}`;
  const acao = !item.disponivel
    ? `<p class="mp-oferta-indisponivel" data-servico-indisponivel>${e(ROTULO_INDISPONIVEL)}. <small>${e(TEXTO_SERVICO_INDISPONIVEL)}</small></p>`
    : `<button class="mp-botao${item.valor ? "" : " mp-botao-secundario"}" type="button" data-acao="escolher-atendimento" data-id="${e(item.id)}" aria-label="${e(`${item.valor ? ROTULO_ESCOLHER : ROTULO_SOLICITAR_INFORMACOES}: ${descricao}`)}">${item.valor ? ROTULO_ESCOLHER : ROTULO_SOLICITAR_INFORMACOES}</button>`;
  return `<li class="mp-oferta" data-servico-id="${e(item.id)}" data-servico-disponivel="${item.disponivel ? "1" : "0"}" data-servico-valor="${item.valor ? "definido" : "indefinido"}" data-oferta-estado="${estado}"${item.id === ofertaEscolhida ? ' aria-current="true"' : ""}>
      <p class="mp-oferta-nome"><strong>${e(item.servico)}</strong> <span class="mp-oferta-modalidade">${modalidade}</span></p>
      ${item.disponivel ? `<p class="mp-oferta-profissional" data-oferta-profissional>${e(quemAtende(item))}</p>` : ""}
      <p class="mp-oferta-preco" data-oferta-preco${item.valor ? "" : " data-indefinido"}>${item.valor ? `<span class="mp-oferta-preco-rotulo">Valor</span> ${e(item.valor)}` : e(item.valorTexto)}</p>
      <div class="mp-oferta-acao">${acao}</div>
    </li>`;
}

function quadroDeServicos(catalogo, ofertaEscolhida = null) {
  if (!catalogo.length) return "";
  const grupos = [
    ["disponiveis", "Disponíveis para solicitar", catalogo.filter((i) => i.disponivel && i.valor), true],
    ["valor-a-definir", "Disponíveis, com valor ainda não definido", catalogo.filter((i) => i.disponivel && !i.valor), true],
    ["indisponiveis", "Indisponíveis no momento", catalogo.filter((i) => !i.disponivel), false],
  ].filter(([, , itens]) => itens.length);
  const corpo = grupos.map(([id, titulo, itens, aberto]) => {
    const lista = `<ul class="mp-lista-ofertas">${itens.map((item) => ofertaDoCatalogo(item, ofertaEscolhida)).join("")}</ul>`;
    return aberto
      ? `<div class="mp-ofertas-grupo" data-ofertas-grupo="${id}"><h4 class="mp-ofertas-titulo">${titulo} <span class="mp-recolhido-total">${itens.length}</span></h4>${lista}</div>`
      : `<details class="mp-recolhido mp-ofertas-grupo" data-ofertas-grupo="${id}"><summary>${titulo} <span class="mp-recolhido-total">${itens.length}</span></summary>${lista}</details>`;
  }).join("");
  return `<section class="mp-servicos-valores mp-catalogo" data-servicos-valores aria-labelledby="mp-catalogo-titulo">
    <h3 class="mp-catalogo-titulo" id="mp-catalogo-titulo">${TITULO_CATALOGO}</h3>
    <p class="mp-nota">${SUBTITULO_CATALOGO}</p>
    ${corpo}
    <p class="mp-nota">O valor é o oficial do Instituto. A cobrança por Pix só é criada depois que você confirma a solicitação de um horário.</p>
  </section>`;
}

export { papelProfissional };

export function mostraInterfaceDeCliente(contexto = {}) {
  return !papelProfissional(contexto) || (Array.isArray(contexto.atendimentos) && contexto.atendimentos.length > 0);
}

/* Mesma regra de "confirmada e ainda não terminou" usada na lista: fim + 30 min quando online. */
export function consultaAindaVale(pedido, agora = new Date()) {
  const referencia = agora instanceof Date ? agora : new Date(agora);
  const fim = new Date(pedido?.fim || pedido?.inicio || "");
  if (!Number.isFinite(fim.valueOf())) return false;
  const limite = fim.valueOf() + (pedido.modalidade === "online" ? TOLERANCIA_DA_SALA_MS : 0);
  return limite > referencia.valueOf();
}

export function separarAtendimentos(atendimentos = [], agora = new Date()) {
  const lista = Array.isArray(atendimentos) ? atendimentos : [];
  const futura = (pedido) => consultaAindaVale(pedido, agora);
  return {
    pendentes: lista.filter((pedido) => ["recebida", "em_contato"].includes(pedido.status)),
    confirmados: lista.filter((pedido) => pedido.status === "encerrada" && pedido.reservaId && futura(pedido))
      .sort((a, b) => String(a.inicio || "").localeCompare(String(b.inicio || ""))),
    anteriores: lista.filter((pedido) => pedido.status === "encerrada" && (!pedido.reservaId || !futura(pedido))),
    cancelados: lista.filter((pedido) => pedido.status === "cancelada"),
  };
}

const vista = {
  renderizar({ atendimentos = [], opcoesAtendimento = [], horariosAtendimento = [], selecaoAtendimento = null, agendaProfissional = [], perfisProfissionais = [], aulasDoProfessor = [], atendimentoDisponivel = false, parametros = null, agora = new Date(), falhas = [], pagamentosPix = null, estado = null }) {
    /*
     * Profissional é quem o banco reconhece: vínculo ativo com perfil profissional
     * ativo (perfisProfissionais) ou consultas atribuídas. Com zero consultas a
     * agenda aparece vazia. A parte de cliente só aparece se houver pedidos próprios.
     */
    const consultasProfissionais = Array.isArray(agendaProfissional) ? agendaProfissional : [];
    const aulasMinistradas = Array.isArray(aulasDoProfessor) ? aulasDoProfessor : [];
    if (papelProfissional({ agendaProfissional, perfisProfissionais, aulasDoProfessor })) {
      /* Agenda que não carregou não é "nenhuma consulta": mostra a falha no lugar da lista. */
      const agendaFalhou = !consultasProfissionais.length && leituraFalhou(falhas, "agendaProfissional");
      const agendaPropria = `${secaoAulasDoProfessor(aulasMinistradas, agora)}${agendaFalhou
        ? secao({ id: "mp-agenda-profissional", kicker: "Sua agenda de atendimentos", titulo: "Consultas", corpo: falhaDeCarregamento({ texto: "Não conseguimos carregar a sua agenda de atendimentos agora." }) })
        : agendaDeQuemAtende(consultasProfissionais)}`;
      if (!atendimentos.length) return agendaPropria;
      /* Os dois papéis, separados por um marco visível: o trabalho em cima, o que é seu embaixo. */
      const marco = "<p class=\"mp-papel\"><span>Como cliente</span> Os atendimentos que você pediu para você</p>";
      return `${agendaPropria}${marco}${vista.renderizar({ atendimentos, opcoesAtendimento, horariosAtendimento, selecaoAtendimento, atendimentoDisponivel, parametros, agora, falhas, pagamentosPix, estado })}`;
    }
    /* Sem ler os pedidos não dá para dizer que não há nenhum (nem liberar um novo, que depende deles). */
    if (!atendimentos.length && leituraFalhou(falhas, "atendimentos")) {
      return secao({ id: "mp-atendimentos-falha", kicker: "Atendimentos", titulo: "Seus atendimentos", corpo: falhaDeCarregamento({ texto: "Não conseguimos carregar os seus atendimentos agora." }) });
    }
    const referencia = agora instanceof Date ? agora : new Date(agora);
    const { pendentes, confirmados, anteriores, cancelados } = separarAtendimentos(atendimentos, referencia);
    const resumo = `<nav class="mp-atendimentos-resumo" aria-label="Resumo dos atendimentos">
      <a href="#mp-atendimentos-pendentes"><strong>${pendentes.length}</strong><span>Aguardando a equipe</span></a>
      <a href="#mp-atendimentos-confirmados"><strong>${confirmados.length}</strong><span>Confirmados</span></a>
      <a href="#mp-atendimentos-historico"><strong>${anteriores.length}</strong><span>Horários anteriores</span></a>
      <a href="#mp-atendimentos-cancelados"><strong>${cancelados.length}</strong><span>Cancelados</span></a>
    </nav>`;
    /* O que está vivo (confirmado, aguardando) fica à vista; o que passou, recolhido. */
    const confirmadas = secao({
      id: "mp-atendimentos-confirmados", classe: "mp-secao-destaque", kicker: "Próximos atendimentos", titulo: "Consultas confirmadas",
      corpo: listaDePedidos(confirmados, "Quando uma consulta futura for confirmada, ela aparecerá aqui e na sua Agenda.", "confirmada", referencia, pagamentosPix),
    });
    const aguardando = secao({
      id: "mp-atendimentos-pendentes", kicker: "Em análise pela equipe", titulo: "Aguardando confirmação",
      corpo: listaDePedidos(pendentes, "Nenhuma solicitação aguarda retorno da equipe.", "pedido", referencia, pagamentosPix, ambienteDeDemonstracao(estado) ? precoDoPedidoPeloCatalogo(catalogoDeServicos(opcoesAtendimento, selecaoAtendimento)) : null),
    });
    const passados = anteriores.length + cancelados.length;
    const historico = `<details class="mp-recolhido"${passados ? "" : " data-vazio"}>
      <summary>Histórico e cancelamentos <span class="mp-recolhido-total">${passados}</span></summary>
      ${secao({
    id: "mp-atendimentos-historico", classe: "mp-secao-discreta", kicker: "Histórico", titulo: "Horários confirmados anteriores",
    corpo: listaDePedidos(anteriores, "Nenhum horário confirmado anterior.", "anterior", referencia, pagamentosPix),
  })}${secao({
    id: "mp-atendimentos-cancelados", classe: "mp-secao-discreta", kicker: "Cancelamentos", titulo: "Solicitações canceladas",
    corpo: listaDePedidos(cancelados, "Nenhuma solicitação cancelada."),
  })}
    </details>`;
    const temAlgoVivo = confirmados.length + pendentes.length > 0;
    /* Quem nunca pediu nada não precisa de quatro zeros: recebe um convite e o caminho para pedir. */
    const semHistorico = !temAlgoVivo && !passados;
    const boasVindas = (comBotao) => `<div class="mp-vazio mp-vazio-acolhedor" data-sem-atendimentos>
      <span class="mp-vazio-icone" aria-hidden="true"></span>
      <div class="mp-vazio-texto">
        <h2 class="mp-vazio-titulo">Você ainda não pediu nenhum atendimento</h2>
        <p>${comBotao ? "Quando quiser, é só pedir: a equipe responde por aqui e a consulta confirmada aparece também na sua Agenda." : "Quando os pedidos forem liberados, a equipe responderá por aqui e a consulta confirmada aparecerá também na sua Agenda."}</p>
        ${comBotao ? "<a class=\"mp-botao\" href=\"#mp-atendimentos-novo\">Solicitar atendimento</a>" : ""}
      </div>
    </div>`;
    const vivos = confirmados.length ? `${confirmadas}${aguardando}` : `${aguardando}${confirmadas}`;
    if (!atendimentoDisponivel) {
      const aviso = "<p class=\"mp-aviso\" role=\"status\">Novas solicitações continuam desativadas enquanto o fluxo completo é preparado.</p>";
      return semHistorico ? `${boasVindas(false)}${aviso}` : `${resumo}${aviso}${vivos}${historico}`;
    }
    const corpo = formulario(opcoesAtendimento, horariosAtendimento, escolhaDoEndereco(parametros), referencia, selecaoAtendimento, leituraFalhou(falhas, "selecaoAtendimento"));
    const novo = secao({ id: "mp-atendimentos-novo", classe: "mp-atendimentos-acao", kicker: temAlgoVivo ? "Outro atendimento" : "Começar aqui", titulo: "Solicitar um atendimento", corpo });
    /* Quem já tem consulta ou pedido vê isso primeiro; o atalho leva direto ao formulário. */
    const atalho = temAlgoVivo
      ? "<p class=\"mp-atalho\"><a class=\"mp-botao\" href=\"#mp-atendimentos-novo\">Solicitar outro atendimento</a></p>"
      : "";
    if (semHistorico) return `${boasVindas(true)}${novo}`;
    return temAlgoVivo
      ? `${resumo}${atalho}${vivos}${novo}${historico}`
      : `${resumo}${novo}${vivos}${historico}`;
  },
};

export default vista;
