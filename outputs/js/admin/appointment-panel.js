import { APPOINTMENT_ADMIN_ENABLED, APPOINTMENT_RESERVATIONS_ENABLED } from "../appointments/config.js";
import { getAdminAccess } from "./admin-auth.js";
import { loadAppointmentRequests, updateAppointmentRequestStatus, STATES } from "./appointment-requests.js";
import { confirmAppointmentReservation } from "./appointment-reservations.js";
import { createAppointmentSlot } from "./appointment-slots.js";
import { esc } from "./operations/comum.js";
import { caminhoDaSala } from "../sala/estado-sala.js";
import { renderAtendimentos, readSlotForm, syncSlotForm, computeEnd, slotErrorMessage, DURATIONS } from "./atendimentos-view.js";

const LABELS = { recebida: "Recebida", em_contato: "Em contato", encerrada: "Encerrada", cancelada: "Cancelada" };
/* Pedido com reserva e a consulta confirmada; "Encerrada" sozinho parecia pedido fechado sem consulta. */
const labelOf = row => (row.reservation_schedule_id && row.status === "encerrada" ? "Confirmada" : (LABELS[row.status] || row.status));
const PERIODS = { manha: "Manhã", tarde: "Tarde", noite: "Noite" };
const accessDenied = error => [error?.code, error?.status].some(value => ["401", "403", "42501", "PGRST301"].includes(String(value)));

const SAO_PAULO = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function localDateTime(value) {
  const instant = new Date(value);
  if (!Number.isFinite(instant.valueOf())) return "";
  const parts = Object.fromEntries(SAO_PAULO.formatToParts(instant).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function suggestedTime(row, now = new Date(), rolarParaAProximaHora = true) {
  const slot = row.appointment_slot;
  if (row.appointment_slot_id && slot?.id === row.appointment_slot_id && slot.held_by_request_id === row.id) {
    const start = localDateTime(slot.starts_at);
    const end = localDateTime(slot.ends_at);
    if (start && end) return { start, end, fromSlot: true };
  }
  const hour = { manha: "09:00", tarde: "14:00", noite: "18:00" }[row.preferred_period] || "09:00";
  let start = `${row.preferred_date}T${hour}`;
  /* Pedido para hoje: a sugestão nunca fica no passado; vai para a próxima hora cheia (o banco recusa horário passado). */
  if (rolarParaAProximaHora && new Date(`${start}:00-03:00`).valueOf() <= now.valueOf() && localDateTime(now).slice(0, 10) === row.preferred_date) {
    const proxima = new Date(Math.ceil((now.valueOf() + 60000) / 3600000) * 3600000);
    start = localDateTime(proxima);
  }
  const end = new Date(`${start}:00-03:00`);
  end.setHours(end.getHours() + 1);
  const localEnd = new Date(end.valueOf() - 3 * 3600000).toISOString().slice(0, 16);
  return { start, end: localEnd, fromSlot: false };
}

const option = (item, label, selected = false) => `<option value="${esc(item.id)}" ${selected ? "selected" : ""}>${esc(item[label] || item.title || item.display_name || item.name || item.id)}</option>`;

export function reservationForm(row, operational = {}, { simple = false, agora = new Date() } = {}) {
  if (row.reservation_schedule_id) return roomLink(row) + `<p class="mp-status">Reserva vinculada à agenda.</p>`;
  const rooms = (operational.rooms || []).filter(item => item.status === "available" && item.capacity);
  const offerings = (operational.activity_offerings || []).filter(item => item.active !== false);
  const professionals = (operational.profiles || []).filter(item => item.active !== false && item.roles?.includes("professional"));
  const clients = (operational.profiles || []).filter(item => item.active !== false && item.roles?.includes("client"));
  /* Pedido de conta logada com servico e sem profissional: o Owner escolhe quem atende. O banco confere o
   * vinculo do profissional com a oferta e liga o cliente pela conta (sem escolher "cliente operacional"). */
  const escolherProfissional = Boolean(row.requester_user_id && row.offering_id && !row.professional_profile_id);
  const legacy = !escolherProfissional && (!row.offering_id || !row.professional_profile_id);
  const oferta = offerings.find(item => item.id === row.offering_id);
  const vinculados = new Set((operational.offering_professionals || [])
    .filter(link => link.offering_id === row.offering_id && link.active !== false).map(link => link.professional_id));
  const daOferta = professionals.filter(item => oferta?.professional_id ? item.id === oferta.professional_id : vinculados.has(item.id));
  /* O formulário mostra o horário pedido como ele é; se já passou, o Owner vê e escolhe outro (nunca é trocado em silêncio). */
  const time = suggestedTime(row, agora, false);
  if (simple && !legacy) {
    /* Formulário compacto: profissional, data, início, duração, sala (presencial) e observações. A confirmação é a mesma RPC.
     * Pedido que escolheu um horário publicado também é editável: o Owner pode reagendar (o horário publicado é liberado).
     * Início já passado (preferência vencida ou slot antigo) nunca vira valor padrão e nunca é trocado em silêncio: a data sugerida é hoje e o início fica vazio para o Owner escolher. */
    const passou = new Date(`${time.start}:00-03:00`).valueOf() <= agora.valueOf();
    /* A próxima hora cheia como padrão virava 00:00 do dia seguinte na virada do dia, e o Owner confirmava sem perceber.
     * Horário vencido: data de hoje e início vazio (obrigatório); a duração segue a do pedido ou do horário publicado. */
    const dia = passou ? localDateTime(agora).slice(0, 10) : time.start.slice(0, 10);
    const hora = passou ? "" : time.start.slice(11, 16);
    const minutos = Math.round((Date.parse(`${time.end}:00-03:00`) - Date.parse(`${time.start}:00-03:00`)) / 60000);
    const duracao = DURATIONS.includes(minutos) ? minutos : 60;
    const dmy = (iso) => iso.slice(0, 10).split("-").reverse().join("/");
    const avisoSlot = time.fromSlot ? `<p class="appointment-reservation-wide op-muted" data-reservation-aviso-slot>O cliente escolheu o horário publicado de ${esc(dmy(time.start))}, ${esc(time.start.slice(11))} às ${esc(time.end.slice(11))}${passou ? " (já passou)" : ""}. Você pode manter ou escolher outro: ao mudar, o horário publicado é liberado.</p>` : "";
    const avisoPassou = passou ? `<p class="appointment-reservation-wide" data-reservation-aviso-passou role="status">O horário pedido já passou. Escolha a data e o horário do atendimento (horário de Brasília).</p>` : "";
    const fixo = professionals.find(item => item.id === row.professional_profile_id)?.display_name || row.professional_profile_id || "";
    const sala = row.modality === "presencial" ? `<label>Sala<select data-reservation-room required><option value="">Escolha uma sala</option>${rooms.map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join("")}</select></label>` : "";
    return `<fieldset data-appointment-reservation class="atend-agendar-form"><legend>Agendar atendimento</legend>
      <p class="appointment-reservation-wide op-muted">${esc(row.service)} · ${row.modality === "online" ? "Online (a sala privada é criada automaticamente)" : "Presencial"}</p>${avisoSlot}${avisoPassou}
      ${escolherProfissional ? `<p class="appointment-reservation-wide op-muted">Escolha quem vai atender e o horário.</p>
      <label>Profissional responsável<select data-reservation-professional required>${daOferta.length === 1 ? "" : '<option value="">Escolha o profissional</option>'}${daOferta.map(item => option(item, "display_name", daOferta.length === 1)).join("")}</select></label>
      ${daOferta.length ? "" : `<p class="appointment-reservation-wide op-muted" data-reservation-sem-profissional>Nenhum profissional está ligado a este serviço. Ligue um profissional ao serviço em Operação antes de confirmar.</p>`}` : `<p class="appointment-reservation-wide">Profissional responsável: <strong>${esc(fixo)}</strong> <span class="op-muted">(definido pelo serviço)</span></p>`}
      <label>Data<input data-reservation-date type="date" min="${esc(localDateTime(agora).slice(0, 10))}" value="${esc(dia)}" required></label>
      <label>Início<input data-reservation-start type="time" value="${esc(hora)}" required></label>
      <label>Duração<select data-reservation-duration>${DURATIONS.map(min => `<option value="${min}" ${min === duracao ? "selected" : ""}>${min} minutos</option>`).join("")}</select></label>${sala}
      <label class="appointment-reservation-wide">Observações (opcional)<textarea data-reservation-notes maxlength="1000"></textarea></label>
      <button type="button" data-appointment-confirm="${esc(row.id)}">Confirmar agendamento</button>
    </fieldset>`;
  }
  const room = row.modality === "presencial" ? `<label>Sala<select data-reservation-room required><option value="">Escolha uma sala</option>${rooms.map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join("")}</select></label>` : "";
  return `<fieldset data-appointment-reservation><legend>Confirmar na agenda</legend>
    ${escolherProfissional ? `<p class="appointment-reservation-wide op-muted">O cliente pediu o serviço sem profissional definido. Escolha quem vai atender e o horário.</p>
    <label>Profissional<select data-reservation-professional required><option value="">Escolha o profissional</option>${daOferta.map(item => option(item, "display_name")).join("")}</select></label>
    ${daOferta.length ? "" : `<p class="appointment-reservation-wide op-muted" data-reservation-sem-profissional>Nenhum profissional está ligado a este serviço. Ligue um profissional ao serviço em Operação antes de confirmar.</p>`}` : ""}
    ${legacy ? `<p class="appointment-reservation-wide op-muted">Solicitação pública anterior: selecione explicitamente os cadastros operacionais. O sistema não associa pelo nome do serviço.</p>
    <label>Oferta<select data-reservation-offering required><option value="">Escolha a oferta</option>${offerings.map(item => option(item, "title", item.id === row.offering_id)).join("")}</select></label>
    <label>Profissional<select data-reservation-professional required><option value="">Escolha o profissional</option>${professionals.map(item => option(item, "display_name", item.id === row.professional_profile_id)).join("")}</select></label>
    <label>Cliente operacional<select data-reservation-client required><option value="">Escolha o cliente</option>${clients.map(item => option(item, "display_name")).join("")}</select></label>` : ""}
    <label>Início<input data-reservation-start type="datetime-local" value="${esc(time.start)}" ${time.fromSlot && !simple ? "readonly" : ""} required></label>
    <label>Fim<input data-reservation-end type="datetime-local" value="${esc(time.end)}" ${time.fromSlot && !simple ? "readonly" : ""} required></label>${room}
    <label class="appointment-reservation-wide">Observações<textarea data-reservation-notes maxlength="1000"></textarea></label>
    ${simple && !legacy ? "" : `<label class="appointment-reservation-wide"><input data-reservation-confirm type="checkbox" required> Revisei horário, profissional, modalidade${row.modality === "presencial" ? " e sala" : ""} e confirmo esta reserva.</label>`}
    <button type="button" data-appointment-confirm="${esc(row.id)}">${simple ? "Confirmar atendimento" : "Confirmar reserva"}</button>
  </fieldset>`;
}

// Acesso à sala para o profissional da reserva. O banco confere quem entra.
export function roomLink(row) {
  if (row.modality !== "online" || !row.reservation_schedule_id || row.status !== "encerrada") return "";
  try { return `<p><a class="mp-botao" href="${esc(caminhoDaSala(row.id))}">Abrir sala do atendimento</a></p>`; }
  catch { return ""; }
}

export function renderAppointmentPanel({ rows, phase, message, busy, drafts, operationalState = {}, reservationsEnabled = false }) {
  const controls = !["disabled", "forbidden"].includes(phase);
  const offerings = (operationalState.activity_offerings || []).filter(item => item.active !== false);
  const professionals = (operationalState.profiles || []).filter(item => item.active !== false && item.published === true && item.roles?.includes("professional"));
  const rooms = (operationalState.rooms || []).filter(item => item.status === "available" && item.capacity);
  const slotForm = controls && reservationsEnabled ? `<fieldset data-appointment-slot><legend>Novo horário público</legend>
    <label>Oferta<select data-slot-offering required><option value="">Escolha</option>${offerings.map(item => option(item,"title")).join("")}</select></label>
    <label>Profissional<select data-slot-professional required><option value="">Escolha</option>${professionals.map(item => option(item,"display_name")).join("")}</select></label>
    <label>Sala presencial<select data-slot-room><option value="">Sem sala (online)</option>${rooms.map(item => option(item,"name")).join("")}</select></label>
    <label>Início<input data-slot-start type="datetime-local" required></label><label>Fim<input data-slot-end type="datetime-local" required></label>
    <button type="button" data-appointment-slot-create ${busy ? "disabled" : ""}>Disponibilizar horário</button></fieldset>` : "";
  return `<section class="op-card" id="appointment-triage" style="min-width:0;overflow-wrap:anywhere" aria-label="Solicitações de atendimento" aria-busy="${busy}"><h3>Recebido pelo site — Atendimentos</h3>
    <p class="op-muted">Solicitações não são reservas. Nenhum horário é confirmado por esta triagem.</p>
    <p role="status" aria-live="polite" tabindex="-1" data-appointment-feedback>${esc(message)}</p>
    ${controls ? `<button type="button" data-appointment-reload ${busy ? "disabled" : ""}>Recarregar solicitações</button>${slotForm}` : ""}
    ${rows.map(row => `<article class="op-card" data-appointment-row="${esc(row.id)}"><h4>${esc(row.service)}</h4>
      <dl><dt>Solicitante</dt><dd>${esc(row.requester_name)}</dd><dt>Modalidade</dt><dd>${esc(row.modality === "online" ? "Online" : row.modality === "presencial" ? "Presencial" : row.modality)}</dd>
      <dt>Preferências (sem reserva)</dt><dd>${esc(String(row.preferred_date).split("-").reverse().join("/"))} · ${esc(PERIODS[row.preferred_period] || row.preferred_period)}</dd>
      <dt>Contato (${esc(row.contact_type === "email" ? "e-mail" : "telefone")})</dt><dd style="overflow-wrap:anywhere">${esc(row.contact)}</dd>
      <dt>Solicitada em</dt><dd>${esc(new Date(row.created_at).toLocaleString("pt-BR"))}</dd><dt>Estado atual</dt><dd>${esc(labelOf(row))}</dd></dl>
      <label>Estado de acompanhamento<select data-appointment-state="${esc(row.id)}" ${busy ? "disabled" : ""}>${STATES.map(state => `<option value="${state}" ${state === (drafts[row.id] || row.status) ? "selected" : ""}>${LABELS[state]}</option>`).join("")}</select></label>
      <button type="button" data-appointment-save="${esc(row.id)}" ${busy ? "disabled" : ""}>Salvar estado</button>
      ${controls && !busy && reservationsEnabled ? reservationForm(row, operationalState) : ""}</article>`).join("")}</section>`;
}

// Defesa de interface e sessão; a autorização efetiva continua nas políticas RLS.
export function createAppointmentPanel({ root, client, enabled = APPOINTMENT_ADMIN_ENABLED, access = getAdminAccess,
  reservationsEnabled = APPOINTMENT_RESERVATIONS_ENABLED, getOperationalState = () => null, refreshOperational = null, selector = "[data-appointment-admin]", view = "legacy",
  confirmReservation = confirmAppointmentReservation, createSlot = createAppointmentSlot, id = () => globalThis.crypto.randomUUID() } = {}) {
  let epoch = 0;
  const state = { slotDraft: {}, abertas: {}, agendando: null, rows: [], drafts: {}, phase: enabled === true ? "idle" : "disabled", busy: false,
    message: enabled === true ? "Carregue as solicitações de atendimento." : "Acompanhamento de atendimentos temporariamente indisponível. Aguardando homologação." };
  /* O painel e redesenhado a cada acao (inclusive ao confirmar). O que o Owner digitou no formulario Agendar volta ao lugar
     enquanto a confirmacao nao termina com sucesso. */
  const CAMPOS_DO_FORMULARIO = ["[data-reservation-professional]", "[data-reservation-date]", "[data-reservation-start]", "[data-reservation-end]",
    "[data-reservation-duration]", "[data-reservation-room]", "[data-reservation-notes]"];
  function restaurarRascunho(target) {
    const id = state.agendando;
    const rascunho = id && state.rascunhos?.[id];
    if (!rascunho) return;
    const artigo = typeof target.querySelectorAll === "function"
      ? [...target.querySelectorAll("[data-appointment-row]")].find(item => item.getAttribute("data-appointment-row") === id) : null;
    if (!artigo) return;
    for (const seletor of CAMPOS_DO_FORMULARIO) {
      const campo = artigo.querySelector(seletor);
      if (campo && rascunho[seletor] !== undefined) campo.value = rascunho[seletor];
    }
  }
  function render(focus = false) {
    const target = root.querySelector(selector);
    if (!target) return;
    if (view === "atendimentos") {
      target.innerHTML = renderAtendimentos({ ...state, agora: new Date(), operationalState: getOperationalState() || {}, reservationsEnabled,
        helpers: { reservationForm, suggestedTime, roomLink } });
      restaurarRascunho(target);
      syncSlotForm(target.querySelector("[data-atendimentos-slot]"));
    } else {
      target.innerHTML = renderAppointmentPanel({ ...state, operationalState: getOperationalState() || {}, reservationsEnabled });
    }
    if (focus) target.querySelector("[data-appointment-feedback]")?.focus();
  }
  function clear() {
    epoch++;
    Object.assign(state, { rows: [], drafts: {}, reservationKeys: {}, agendando: null, busy: false, phase: enabled === true ? "forbidden" : "disabled", message: enabled === true ? "Acesso administrativo necessário." : "Acompanhamento de atendimentos temporariamente indisponível. Aguardando homologação." });
    render();
  }
  /*
   * Cada falha pede uma acao diferente de quem opera: recarregar, revisar o
   * cadastro, entrar de novo ou escolher outro horario. Mandar "recarregue"
   * para tudo faz o administrador repetir uma tentativa que vai falhar igual.
   * Nada vindo do banco e repassado: so estas frases aparecem na tela.
   */
  const MENSAGENS_DE_FALHA = Object.freeze({
    APPOINTMENT_CONFLICT: "A solicitação mudou ou não está acessível. Recarregue e revise antes de salvar novamente.",
    APPOINTMENT_CLIENT_LINK: "O solicitante ainda não possui um vínculo operacional válido. Revise o cadastro da pessoa antes de confirmar.",
    APPOINTMENT_FORBIDDEN: "Seu acesso não permite confirmar reservas.",
    APPOINTMENT_SESSION: "Sua sessão expirou. Entre novamente para continuar.",
    APPOINTMENT_MISSING: "Esta solicitação não está mais acessível. Recarregue a lista.",
    APPOINTMENT_UNAVAILABLE: "A sala escolhida não está disponível neste horário. Escolha outra sala ou horário.",
    APPOINTMENT_LINK_LOCKED: "O vínculo desta reserva não pode ser alterado.",
    APPOINTMENT_NOT_READY: "A operação do Instituto ainda não está inicializada.",
    APPOINTMENT_INVALID: "Revise os dados da reserva: algum campo não confere com a solicitação.",
    APPOINTMENT_FAILED: "Não foi possível confirmar a reserva. Nada foi gravado; tente novamente em instantes.",
    APPOINTMENT_OVERLAP: "Conflito de agenda: o profissional (ou a sala) já tem outro horário nesse período. Escolha outro horário.",
    APPOINTMENT_PAYMENT_REQUIRED: "Este atendimento exige pagamento recebido antes da confirmação. Aguarde a compensação e confira a situação financeira na Central.",
    APPOINTMENT_CHARGES_DISABLED: "Este atendimento exige pagamento antecipado, mas as cobranças estão bloqueadas. A reserva não foi confirmada.",
  });
  /* Qualquer falha descarta as linhas em memoria, entao o fallback precisa
     mandar recarregar: sem isso o painel fica vazio sem dizer o que fazer. */
  const mensagemDaFalha = (error) => MENSAGENS_DE_FALHA[error?.code]
    || "Não foi possível concluir a operação. Recarregue as solicitações antes de tentar novamente.";

  async function execute(work, pending) {
    if (enabled !== true || state.busy) return;
    const ticket = ++epoch;
    state.busy = true; state.message = pending; render();
    try {
      const permission = await access(client);
      if (ticket !== epoch) return;
      if (permission.state !== "authorized") { clear(); return; }
      state.phase = "ready";
      await work(ticket);
    } catch (error) {
      if (ticket !== epoch) return;
      if (accessDenied(error)) { clear(); return; }
      /* Conflito de agenda: nada foi gravado; mantém a lista e o formulário aberto para escolher outro horário. */
      if (error?.code === "APPOINTMENT_OVERLAP") { state.message = mensagemDaFalha(error); return; }
      // Não expor corpos HTTP/SQL nem conservar dados possivelmente obsoletos.
      state.rows = []; state.drafts = {}; state.phase = "error";
      state.message = mensagemDaFalha(error);
    } finally {
      if (ticket === epoch) { state.busy = false; render(true); }
    }
  }
  function reload() {
    return execute(async ticket => {
      const rows = await loadAppointmentRequests(client);
      if (ticket !== epoch) return;
      state.rows = rows; state.drafts = {};
      state.message = rows.length ? `Exibindo ${rows.length} solicitações mais recentes (limite de 100).` : "Nenhuma solicitação de atendimento recebida.";
    }, "Carregando solicitações…");
  }
  function save(id, status) {
    if (!STATES.includes(status)) return;
    const row = state.rows.find(item => item.id === id);
    if (!row) return;
    return execute(async ticket => {
      const updated = await updateAppointmentRequestStatus(client, id, status, row.updated_at);
      if (ticket !== epoch) return;
      state.rows = state.rows.map(item => item.id === id ? updated : item);
      delete state.drafts[id];
      state.message = "Estado de acompanhamento atualizado. Nenhuma reserva foi criada ou confirmada.";
    }, "Salvando estado…");
  }
  function confirm(id, fields) {
    if (!reservationsEnabled) return;
    const row = state.rows.find(item => item.id === id);
    if (!row || row.reservation_schedule_id) return;
    const expectedTime = suggestedTime(row);
    /* Central de Atendimentos: o Owner pode reagendar um pedido que escolheu horário publicado (o banco libera o slot). */
    const reagendar = view === "atendimentos";
    if (!reagendar && row.appointment_slot_id && (!expectedTime.fromSlot || fields.start !== expectedTime.start || fields.end !== expectedTime.end)) {
      state.message = "O horário deve corresponder exatamente ao slot solicitado. Recarregue antes de confirmar.";
      render(true);
      return;
    }
    state.reservationKeys ||= {};
    state.reservationKeys[id] ||= idFactory();
    return execute(async ticket => {
      try {
        await confirmReservation(client, {
          requestId: id,
          expectedUpdatedAt: row.updated_at,
          idempotencyKey: state.reservationKeys[id],
          startsAt: fields.start,
          endsAt: fields.end,
          roomId: fields.room,
          notes: fields.notes,
          offeringId: fields.offering,
          professionalProfileId: fields.professional,
          clientProfileId: fields.client,
          slotStartsAt: !reagendar && expectedTime.fromSlot ? expectedTime.start : "",
          slotEndsAt: !reagendar && expectedTime.fromSlot ? expectedTime.end : "",
        });
      } catch (error) {
        /* Falha da confirmacao: nada foi gravado. A lista, o pedido pendente e o que foi digitado permanecem; so a mensagem
           aparece. Sessao/permissao seguem o caminho de sempre (limpa o painel). */
        if (accessDenied(error)) throw error;
        if (ticket !== epoch) return;
        state.message = error?.code ? mensagemDaFalha(error) : "Não foi possível confirmar a reserva. Nada foi gravado; revise os dados e tente novamente.";
        if (error?.code === "APPOINTMENT_CONFLICT" || error?.code === "APPOINTMENT_MISSING") {
          /* A solicitacao mudou: atualiza a lista em vez de deixar o Owner com dados velhos (ou sem lista). */
          try { const atual = await loadAppointmentRequests(client); if (ticket === epoch) state.rows = atual; } catch { /* mantem a lista atual */ }
        }
        return;
      }
      if (ticket !== epoch) return;
      delete state.reservationKeys[id];
      if (state.rascunhos) delete state.rascunhos[id];
      const rows = await loadAppointmentRequests(client);
      if (ticket !== epoch) return;
      state.rows = rows; state.drafts = {};
      state.agendando = null;
      /* A mensagem mostra o horário que foi de fato enviado (data e hora de Brasília), para qualquer divergência aparecer na hora. */
      const quando = `${String(fields.start).slice(8, 10)}/${String(fields.start).slice(5, 7)}/${String(fields.start).slice(0, 4)} às ${String(fields.start).slice(11, 16)} – ${String(fields.end).slice(11, 16)}`;
      state.message = `Agendamento confirmado para ${quando} (horário de Brasília). A consulta já está na agenda do cliente e do profissional; a sala online abre 15 minutos antes.`;
      /* A RPC cria o item da agenda no servidor: sem recarregar o estado operacional, a Central e a Agenda não o enxergam. */
      if (typeof refreshOperational === "function") {
        try { await refreshOperational(); } catch { state.message += " Não foi possível atualizar a Agenda agora; recarregue a página para ver o horário nela."; }
        if (ticket !== epoch) return;
      }
    }, "Confirmando reserva…");
  }
  function click(event) {
    if (view !== "atendimentos" && event.target.closest?.("[data-atendimentos-admin]")) return;
    const reloadButton = event.target.closest?.("[data-appointment-reload]");
    const saveButton = event.target.closest?.("[data-appointment-save]");
    const confirmButton = event.target.closest?.("[data-appointment-confirm]");
    const slotButton = event.target.closest?.("[data-appointment-slot-create]");
    if (reloadButton && root.contains(reloadButton)) return reload();
    const agendar = event.target.closest?.("[data-atendimentos-agendar]");
    if (agendar && root.contains(agendar)) {
      const alvo = agendar.dataset.atendimentosAgendar;
      state.agendando = state.agendando === alvo ? null : alvo;
      return render();
    }
    if (slotButton && root.contains(slotButton)) {
      if (view === "atendimentos") return createSlotFromForm(slotButton.closest("[data-atendimentos-slot]"));
      const form = slotButton.closest("[data-appointment-slot]");
      return execute(async () => {
        await createSlot(client, { offeringId: form.querySelector("[data-slot-offering]")?.value,
          professionalProfileId: form.querySelector("[data-slot-professional]")?.value,
          startsAt: form.querySelector("[data-slot-start]")?.value, endsAt: form.querySelector("[data-slot-end]")?.value,
          roomId: form.querySelector("[data-slot-room]")?.value || "" });
        state.message = "Horário disponibilizado para solicitação no Meu Potala.";
      }, "Disponibilizando horário…");
    }
    if (saveButton && root.contains(saveButton)) {
      const id = saveButton.dataset.appointmentSave;
      return save(id, state.drafts[id] || state.rows.find(row => row.id === id)?.status);
    }
    if (confirmButton && root.contains(confirmButton)) {
      const article = confirmButton.closest("[data-appointment-row]");
      const box = article?.querySelector("[data-reservation-confirm]");
      if (view !== "atendimentos" ? !box?.checked : box && !box.checked) { state.message = "Confirme que revisou os dados da reserva."; render(true); return; }
      /* O que foi digitado é guardado antes de qualquer validação: erro de horário não apaga o formulário. */
      state.rascunhos ||= {};
      state.rascunhos[confirmButton.dataset.appointmentConfirm] = Object.fromEntries(CAMPOS_DO_FORMULARIO
        .map(seletor => [seletor, article.querySelector(seletor)?.value]).filter(([, valor]) => valor !== undefined));
      let start = article.querySelector("[data-reservation-start]")?.value;
      let end = article.querySelector("[data-reservation-end]")?.value;
      const dia = article.querySelector("[data-reservation-date]")?.value;
      if (dia !== undefined) {
        /* Formulário compacto: data + início + duração. Horário passado nunca chega ao banco. */
        if (!start) { state.message = "Escolha o horário de início do atendimento."; render(true); return; }
        end = computeEnd(dia, start, article.querySelector("[data-reservation-duration]")?.value);
        start = `${dia}T${start}`;
        if (!end) { state.message = "Informe data, início e duração."; render(true); return; }
        if (new Date(`${start}:00-03:00`).valueOf() <= Date.now()) { state.message = "Escolha um horário futuro."; render(true); return; }
      }
      return confirm(confirmButton.dataset.appointmentConfirm, {
        start,
        end,
        room: article.querySelector("[data-reservation-room]")?.value || "",
        notes: article.querySelector("[data-reservation-notes]")?.value || "",
        offering: article.querySelector("[data-reservation-offering]")?.value || "",
        professional: article.querySelector("[data-reservation-professional]")?.value || "",
        client: article.querySelector("[data-reservation-client]")?.value || "",
      });
    }
  }
  function createSlotFromForm(form) {
    const draft = readSlotForm(form);
    state.slotDraft = draft;
    const endsAt = computeEnd(draft.date, draft.time, draft.duration);
    const operational = getOperationalState() || {};
    if (!draft.professional || !draft.offering || !draft.date || !draft.time || !endsAt) {
      state.message = "Preencha profissional, serviço, data e horário para disponibilizar.";
      render(true); return;
    }
    const offering = (operational.activity_offerings || []).find(item => item.id === draft.offering);
    if (offering && offering.mode !== "online" && !draft.room) {
      state.message = "Este serviço é presencial: escolha a sala.";
      render(true); return;
    }
    const professional = (operational.profiles || []).find(item => item.id === draft.professional);
    return execute(async () => {
      try {
        await createSlot(client, { offeringId: draft.offering, professionalProfileId: draft.professional,
          startsAt: `${draft.date}T${draft.time}`, endsAt, roomId: offering && offering.mode === "online" ? "" : draft.room });
      } catch (error) {
        if (accessDenied(error) && String(error?.code) !== "42501") throw error;
        state.message = slotErrorMessage(error);
        return;
      }
      const dmy = draft.date.split("-").reverse().join("/");
      state.slotDraft = { ...draft, time: "" };
      state.message = `Horário disponibilizado: ${professional?.display_name || "profissional"} · ${offering?.title || "serviço"} · ${dmy} ${draft.time}–${endsAt.slice(11, 16)}. Já pode ser solicitado no Meu Potala.`;
    }, "Disponibilizando horário…");
  }
  function change(event) {
    if (view !== "atendimentos" && event.target.closest?.("[data-atendimentos-admin]")) return;
    const slotForm = event.target.closest?.("[data-atendimentos-slot]");
    if (slotForm && view === "atendimentos") { state.slotDraft = readSlotForm(slotForm); syncSlotForm(slotForm); return; }
    const id = event.target.dataset?.appointmentState;
    if (!state.busy && state.rows.some(row => row.id === id) && STATES.includes(event.target.value)) state.drafts[id] = event.target.value;
  }
  /* Lembra quais seções o Owner abriu: o painel é redesenhado a cada ação. */
  const alternar = (event) => { const chave = event.target?.dataset?.atendSecao; if (chave) state.abertas[chave] = event.target.open === true; };
  root.addEventListener("click", click); root.addEventListener("change", change); root.addEventListener("toggle", alternar, true);
  const idFactory = id;
  return { render, reload, save, confirm, clear, destroy() { clear(); root.removeEventListener("click", click); root.removeEventListener("change", change); root.removeEventListener("toggle", alternar, true); } };
}
