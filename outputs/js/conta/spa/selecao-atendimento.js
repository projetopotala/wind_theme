/*
 * MP-03: escolha de atendimento -> profissional -> horario -> resumo, no Meu Potala.
 *
 * Este modulo NAO decide quem pode atender: so organiza o que o banco ja autorizou.
 *   - profissionais elegiveis e preco oficial: list_appointment_selection (autorizacao MP-02 e appointment_service_prices);
 *   - horarios: list_available_appointment_slots (ja filtrados pela mesma autorizacao);
 *   - o envio continua por submit_appointment_slot_request, que revalida tudo no servidor.
 * Aqui nao ha preco inventado, foto, biografia nem especialidade: o perfil operacional nao tem esses campos.
 * Sem a funcao nova no banco (selecao === null), nenhum nome e atribuido por palpite: so aparece o nome que a oferta
 * ja informa quando existe exatamente UM profissional com horarios.
 */

const FUSO = "America/Sao_Paulo";

export const SEM_NOME = "Profissional do Instituto";
const SEM_ID = "sem-id";
export const TEXTO_PRECO_INDEFINIDO = "Valor ainda não definido para este atendimento. Nenhuma cobrança é criada agora.";
export const TEXTO_PRECO_NA_EQUIPE = "O valor será informado pela equipe. Nenhuma cobrança é criada agora.";

const texto = (valor) => (typeof valor === "string" ? valor.trim() : "");

export function precoLegivel(centavos) {
  if (!Number.isInteger(centavos) || centavos <= 0) return "";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(centavos / 100);
}

export function quandoLegivel(valor) {
  const data = valor ? new Date(valor) : null;
  return data && !Number.isNaN(data.valueOf())
    ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "full", timeStyle: "short", timeZone: FUSO }).format(data)
    : "Horário a confirmar";
}

export function duracaoLegivel(inicio, fim) {
  const a = new Date(inicio || "").valueOf();
  const b = new Date(fim || "").valueOf();
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return "";
  const minutos = Math.round((b - a) / 60000);
  return minutos < 60 ? `${minutos} min` : `${Math.floor(minutos / 60)} h${minutos % 60 ? ` ${minutos % 60} min` : ""}`;
}

/*
 * opcoes: list_appointment_offerings; horarios: list_available_appointment_slots;
 * selecao: list_appointment_selection (array) ou null quando a funcao ainda nao existe no banco.
 * Devolve so ofertas que o servidor reconhece, com profissionais e horarios ja agrupados e sem duplicidade.
 */
export function montarSelecao({ opcoes = [], horarios = [], selecao = null } = {}) {
  const disponivel = Array.isArray(selecao);
  const dadosDaOferta = new Map();
  if (disponivel) {
    for (const item of selecao) if (item && typeof item.offering_id === "string") dadosDaOferta.set(item.offering_id, item);
  }
  const porOferta = new Map();
  const vistos = new Set();
  for (const horario of Array.isArray(horarios) ? horarios : []) {
    if (!horario || typeof horario.id !== "string" || !horario.id || vistos.has(horario.id)) continue;
    if (typeof horario.offering_id !== "string") continue;
    /* O banco sempre informa o profissional do horario. Sem esse dado (formato antigo), so o modo anterior o aceita, sob um id neutro. */
    const dono = typeof horario.professional_profile_id === "string" && horario.professional_profile_id ? horario.professional_profile_id : (disponivel ? "" : SEM_ID);
    if (!dono) continue;
    vistos.add(horario.id);
    if (!porOferta.has(horario.offering_id)) porOferta.set(horario.offering_id, new Map());
    const porProfissional = porOferta.get(horario.offering_id);
    if (!porProfissional.has(dono)) porProfissional.set(dono, []);
    porProfissional.get(dono).push({ id: horario.id, inicio: horario.starts_at, fim: horario.ends_at });
  }
  const ordem = (a, b) => String(a.inicio).localeCompare(String(b.inicio));
  const ofertas = [];
  const jaListadas = new Set();
  for (const opcao of Array.isArray(opcoes) ? opcoes : []) {
    if (!opcao || typeof opcao.id !== "string" || jaListadas.has(opcao.id)) continue;
    if (disponivel && !dadosDaOferta.has(opcao.id)) continue; /* o servidor nao reconhece a oferta como ativa de atendimento */
    jaListadas.add(opcao.id);
    const dados = dadosDaOferta.get(opcao.id) || null;
    const slots = porOferta.get(opcao.id) || new Map();
    let profissionais;
    if (disponivel) {
      const vistosProf = new Set();
      profissionais = (Array.isArray(dados.professionals) ? dados.professionals : [])
        .filter((p) => p && typeof p.id === "string" && p.id && texto(p.name) && !vistosProf.has(p.id) && vistosProf.add(p.id))
        .map((p) => ({ id: p.id, nome: texto(p.name), horarios: (slots.get(p.id) || []).slice().sort(ordem) }));
    } else {
      const ids = [...slots.keys()];
      profissionais = ids.map((id) => ({
        id,
        nome: ids.length === 1 ? texto(opcao.professional) : "",
        horarios: slots.get(id).slice().sort(ordem),
      }));
    }
    const centavos = dados && Number.isInteger(dados.price_cents) && dados.price_cents > 0 ? dados.price_cents : null;
    ofertas.push({
      id: opcao.id,
      servico: texto(opcao.service) || "Atendimento",
      modalidade: opcao.modality === "online" ? "online" : "presencial",
      preco: centavos ? { centavos, moeda: "BRL" } : null,
      precoConhecido: disponivel,
      profissionais,
      comHorarios: profissionais.some((p) => p.horarios.length > 0),
    });
  }
  return { disponivel, ofertas };
}

export function resumoDaSelecao(oferta, profissional, horario) {
  if (!oferta || !profissional || !horario) return null;
  const valor = oferta.preco ? precoLegivel(oferta.preco.centavos) : "";
  return {
    servico: oferta.servico,
    profissional: profissional.nome || SEM_NOME,
    quando: quandoLegivel(horario.inicio),
    duracao: duracaoLegivel(horario.inicio, horario.fim),
    modalidade: oferta.modalidade === "online" ? "Online" : "Presencial",
    preco: valor || (oferta.precoConhecido ? TEXTO_PRECO_INDEFINIDO : TEXTO_PRECO_NA_EQUIPE),
    comPreco: Boolean(valor),
  };
}

/*
 * Estado coerente da escolha. Regras:
 *   - o profissional so vale se for da oferta escolhida e tiver horarios;
 *   - com UM unico profissional na oferta ele e o escolhido (comportamento simples de sempre);
 *   - com varios, a escolha e sempre explicita: nunca ha troca silenciosa de profissional;
 *   - o horario so vale se for do profissional escolhido; ao trocar de oferta ou profissional, ele e descartado.
 */
export function estadoDaSelecao(ofertas, escolha = {}) {
  const lista = Array.isArray(ofertas) ? ofertas : [];
  const oferta = lista.find((o) => o.id === escolha.ofertaId && o.comHorarios) || null;
  const profissionais = oferta ? oferta.profissionais : [];
  let profissional = profissionais.find((p) => p.id === escolha.profissionalId && p.horarios.length > 0) || null;
  if (oferta && !profissional && profissionais.length === 1 && profissionais[0].horarios.length > 0) profissional = profissionais[0];
  const horario = profissional ? (profissional.horarios.find((h) => h.id === escolha.horarioId) || null) : null;
  return {
    oferta,
    profissional,
    horario,
    resumo: resumoDaSelecao(oferta, profissional, horario),
    pronto: Boolean(oferta && profissional && horario),
  };
}

/* Horario mais proximo (so quando a oferta tem um unico profissional com horarios; com varios, o cliente escolhe). */
export function horarioInicialDaOferta(oferta) {
  if (!oferta || oferta.profissionais.length !== 1) return null;
  const [unico] = oferta.profissionais;
  return unico.horarios[0] || null;
}

/* O banco decide; a tela so remove da lista o que o servidor diz que nao tem nenhum profissional elegivel. */
export function ofertasParaPedidoSemHorario(opcoes, selecao) {
  const lista = Array.isArray(opcoes) ? opcoes : [];
  if (!Array.isArray(selecao)) return lista;
  const elegiveis = new Set(selecao
    .filter((item) => item && typeof item.offering_id === "string" && Array.isArray(item.professionals) && item.professionals.length > 0)
    .map((item) => item.offering_id));
  return lista.filter((opcao) => elegiveis.has(opcao.id));
}

/*
 * FIN-UX-01: valor oficial e disponibilidade de cada servico, visiveis MESMO sem horarios abertos.
 * Tudo vem da leitura do servidor (list_appointment_selection); nada e inventado aqui.
 *   - valor definido  -> mostra o valor oficial;
 *   - sem valor       -> "Valor ainda nao definido": NUNCA significa gratuito (atendimento nao tem preco zero);
 *   - sem profissional elegivel -> servico listado como indisponivel e fora de qualquer lista de pedido.
 * Com a leitura ausente (modo legado, funcao nao publicada) nao ha catalogo: nada de valor e mostrado.
 */
export const TEXTO_VALOR_NAO_DEFINIDO = "Valor ainda não definido";
export const TEXTO_SERVICO_INDISPONIVEL = "Indisponível no momento: ainda não há profissional habilitado para este serviço. Novos pedidos ficam bloqueados até a equipe habilitar um profissional.";

export function catalogoDeServicos(opcoes, selecao) {
  if (!Array.isArray(selecao)) return [];
  const dados = new Map();
  for (const item of selecao) if (item && typeof item.offering_id === "string") dados.set(item.offering_id, item);
  const vistas = new Set();
  const saida = [];
  for (const opcao of Array.isArray(opcoes) ? opcoes : []) {
    if (!opcao || typeof opcao.id !== "string" || vistas.has(opcao.id) || !dados.has(opcao.id)) continue;
    vistas.add(opcao.id);
    const item = dados.get(opcao.id);
    const valor = Number.isInteger(item.price_cents) && item.price_cents > 0 ? precoLegivel(item.price_cents) : "";
    const profissionais = Array.isArray(item.professionals) ? item.professionals.filter((p) => p && typeof p.id === "string" && p.id) : [];
    saida.push({
      id: opcao.id,
      servico: texto(opcao.service) || "Atendimento",
      modalidade: opcao.modality === "online" ? "online" : "presencial",
      valor,
      valorTexto: valor || TEXTO_VALOR_NAO_DEFINIDO,
      disponivel: profissionais.length > 0,
      /* PAG-UX-03: so nomes que o banco devolveu; sem nome, a tela usa texto neutro (nunca inventa quem atende). */
      profissionais: profissionais.map((p) => texto(p.name)).filter(Boolean),
      totalProfissionais: profissionais.length,
    });
  }
  return saida;
}

/*
 * Aplica o estado ao formulario (so apresentacao): mostra a lista de profissionais da oferta escolhida, mostra so os
 * horarios do profissional escolhido e escreve o resumo. Campos escondidos ficam desabilitados e nao seguem no envio.
 */
export function aplicarSelecaoNoFormulario(form) {
  let ofertas;
  try { ofertas = JSON.parse(form.dataset.selecao || "[]"); } catch { return null; }
  const campo = (nome) => form.querySelector(`[data-selecao-campo="${nome}"]`);
  const selectOferta = campo("oferta");
  const selectHorario = campo("horario");
  const escolhido = form.querySelector("[name='profissionalId']:checked");
  const estado = estadoDaSelecao(ofertas, {
    ofertaId: selectOferta?.value || "",
    profissionalId: escolhido?.value || "",
    horarioId: selectHorario?.value || "",
  });
  for (const grupo of form.querySelectorAll("[data-profissionais-de]")) {
    const ativo = Boolean(estado.oferta) && grupo.dataset.profissionaisDe === estado.oferta.id;
    grupo.hidden = !ativo;
    for (const radio of grupo.querySelectorAll("input")) {
      radio.disabled = !ativo || radio.dataset.semHorarios === "1";
      radio.checked = ativo && estado.profissional ? radio.value === estado.profissional.id : false;
    }
  }
  const passoProfissional = form.querySelector("[data-passo='profissional']");
  if (passoProfissional) passoProfissional.hidden = !estado.oferta;
  const passoHorario = form.querySelector("[data-passo='horario']");
  if (passoHorario) passoHorario.hidden = !estado.profissional;
  if (selectHorario) {
    for (const opcao of selectHorario.querySelectorAll("option[data-oferta]")) {
      const vale = Boolean(estado.profissional) && opcao.dataset.oferta === estado.oferta.id && opcao.dataset.profissional === estado.profissional.id;
      opcao.hidden = !vale;
      opcao.disabled = !vale;
    }
    if (!estado.horario) selectHorario.value = "";
  }
  const caixa = form.querySelector("[data-selecao-resumo]");
  if (caixa) {
    const linhas = caixa.querySelectorAll("[data-resumo]");
    const resumo = estado.resumo;
    caixa.hidden = !resumo;
    for (const linha of linhas) {
      const valor = resumo ? resumo[linha.dataset.resumo] : "";
      linha.textContent = typeof valor === "string" ? valor : "";
    }
  }
  return estado;
}

/*
 * PAG-UX-03: "Escolher atendimento" no catalogo so PREPARA o formulario que ja existe (oferta escolhida, resumo e
 * passos seguintes). Nao envia, nao grava e nao abre a revisao: a pessoa ainda revisa e confirma pelo fluxo da PR #140.
 * A oferta e identificada por offering_id; com horarios abertos usa o formulario com horario, senao o pedido sem horario.
 */
export function escolherAtendimento(palco, botao) {
  const id = botao?.dataset?.id || "";
  if (!id || !palco) return false;
  const doc = palco.ownerDocument;
  const comHorario = palco.querySelector("[data-form='atendimento']");
  const seletorHorario = comHorario?.querySelector("[data-selecao-campo='oferta']");
  const temNoHorario = seletorHorario && [...seletorHorario.options].some((o) => o.value === id);
  const semHorario = palco.querySelector("[data-form='atendimento-sem-horario']");
  const seletorSemHorario = semHorario?.querySelector("select[name='ofertaId']");
  const temSemHorario = seletorSemHorario && [...seletorSemHorario.options].some((o) => o.value === id);
  const [form, seletor] = temNoHorario ? [comHorario, seletorHorario] : temSemHorario ? [semHorario, seletorSemHorario] : [null, null];
  if (!form) return false;
  seletor.value = id;
  const Evento = doc.defaultView?.Event || globalThis.Event;
  seletor.dispatchEvent(new Evento("change", { bubbles: true }));
  for (const item of palco.querySelectorAll("[data-servico-id]")) {
    if (item.dataset.servicoId === id) item.setAttribute("aria-current", "true");
    else item.removeAttribute("aria-current");
  }
  form.scrollIntoView?.({ block: "start", behavior: "smooth" });
  seletor.focus?.({ preventScroll: true });
  return true;
}
