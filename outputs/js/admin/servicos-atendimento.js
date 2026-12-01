/*
 * "Serviços de atendimento": o Owner cadastra, edita, ativa e desativa serviços direto na Central, sem SQL.
 *
 * Não cria estrutura paralela. Usa o modelo que o banco já lê:
 *   - activity_definitions (kind "appointment"): nome, descrição e duração padrão (duration_minutes);
 *   - activity_offerings: UMA oferta por modalidade (o cliente vê "Serviço — Online/Presencial"; "ambas" = duas ofertas);
 *     `active` é o que decide se aparece para o cliente (list_appointment_offerings). professional_id só existe
 *     quando o serviço exige um profissional fixo;
 *   - offering_professionals: profissionais habilitados, entre os quais o Owner escolhe ao agendar.
 * Grava com os MESMOS comandos oficiais da operação (definition.save, offering.save, offering_professional.save), pelo
 * mesmo motor do "Novo curso" (simularPlano antes, executarPlano depois). Quem pode gravar é decidido no banco (op_apply:
 * só administração do portal) e cada gravação gera auditoria. Nada é excluído: desativar só oculta, os históricos ficam.
 * Serviço novo nasce INATIVO e só é ativado no último passo, depois do vínculo com profissionais.
 */
import { normalizarNome } from "./cadastro-profissional.js";
import { DURATIONS } from "./atendimentos-view.js";
import { executarPlano, simularPlano } from "./organizar-curso.js";

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const e = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const MODOS = { online: "Online", presencial: "Presencial" };

export const definicoesDeAtendimento = (s) => (s?.activity_definitions || []).filter((d) => d.kind === "appointment");
export const profissionaisAtivos = (s) => (s?.profiles || []).filter((p) => p.active !== false && Array.isArray(p.roles) && p.roles.includes("professional"));
const ofertasDe = (s, definicaoId) => (s?.activity_offerings || []).filter((o) => o.definition_id === definicaoId);

/* Resumo de cada serviço para a lista. Oferta sem o campo `active` conta como ativa (é assim que o banco lê). */
export function servicosDeAtendimento(s) {
  return definicoesDeAtendimento(s).map((d) => {
    const ofertas = ofertasDe(s, d.id);
    const ativas = ofertas.filter((o) => o.active !== false);
    const ids = new Set(ofertas.map((o) => o.id));
    const vinculos = (s?.offering_professionals || []).filter((l) => ids.has(l.offering_id) && l.active !== false);
    const profissionais = [...new Set([...vinculos.map((l) => l.professional_id), ...ofertas.map((o) => o.professional_id).filter(Boolean)])];
    return {
      id: d.id, nome: d.title || "", descricao: d.summary || "", duracao: Number(d.duration_minutes) || 0,
      ofertas, ativo: ativas.length > 0, modalidades: [...new Set((ativas.length ? ativas : ofertas.filter((o) => o.active === false)).map((o) => o.mode || "presencial"))], profissionais,
    };
  });
}

export function novoFormulario() {
  return { servicoId: "", nome: "", nomeOriginal: "", descricao: "", modalidade: "online", duracao: 60, profissionais: [], fixo: false, status: "ativo" };
}

export function dadosDoServico(s, servicoId) {
  const r = servicosDeAtendimento(s).find((x) => x.id === servicoId);
  if (!r) return novoFormulario();
  const base = r.ofertas.filter((o) => o.active !== false);
  const modos = new Set((base.length ? base : r.ofertas).map((o) => o.mode || "presencial"));
  return {
    servicoId: r.id, nome: r.nome, nomeOriginal: r.nome, descricao: r.descricao, duracao: r.duracao || 60,
    modalidade: modos.size > 1 ? "ambas" : (modos.has("online") ? "online" : (modos.has("presencial") ? "presencial" : "online")),
    profissionais: r.profissionais, fixo: r.ofertas.some((o) => Boolean(o.professional_id)), status: r.ativo ? "ativo" : "inativo",
  };
}

export function validarServico(dados, s) {
  const erros = [];
  const nome = String(dados.nome || "").trim();
  if (!nome) erros.push("Informe o nome do serviço.");
  if (nome.length > 100) erros.push("O nome do serviço deve ter até 100 caracteres.");
  const renomeado = !dados.servicoId || normalizarNome(nome) !== normalizarNome(dados.nomeOriginal || "");
  if (nome && renomeado && definicoesDeAtendimento(s).some((d) => d.id !== dados.servicoId && normalizarNome(d.title) === normalizarNome(nome))) {
    erros.push("Já existe um serviço de atendimento com este nome. Edite o existente ou escolha outro nome.");
  }
  if (String(dados.descricao || "").length > 600) erros.push("A descrição deve ter até 600 caracteres.");
  if (!["online", "presencial", "ambas"].includes(dados.modalidade)) erros.push("Escolha a modalidade: online, presencial ou ambas.");
  const duracao = Number(dados.duracao);
  if (!Number.isInteger(duracao) || duracao < 15 || duracao > 480) erros.push("Informe a duração padrão em minutos (de 15 a 480).");
  if (!["ativo", "inativo"].includes(dados.status)) erros.push("Escolha se o serviço fica ativo ou inativo.");
  const habilitados = new Set(profissionaisAtivos(s).map((p) => p.id));
  const escolhidos = [...new Set(dados.profissionais || [])];
  if (escolhidos.some((id) => !habilitados.has(id))) erros.push("Só profissionais ativos podem ser habilitados.");
  if (dados.status === "ativo" && !escolhidos.length) erros.push("Para deixar o serviço ativo, habilite pelo menos um profissional. Sem profissional, o cliente pediria um serviço que ninguém pode atender.");
  if (dados.fixo && escolhidos.length !== 1) erros.push("Serviço com profissional fixo precisa de exatamente um profissional escolhido.");
  /* A chave do preco e o offering_id (ou a modalidade, quando ainda nao ha oferta): o erro diz de QUAL oferta se trata. */
  for (const [chave, digitado] of Object.entries(dados.precos || {})) {
    const r = validarPrecoDigitado(digitado);
    if (!r.erro) continue;
    const oferta = ofertasDe(s, dados.servicoId).find((o) => o.id === chave);
    erros.push(`Preço ${oferta ? identificarOferta(s, oferta).texto : (MODOS[chave] ? MODOS[chave].toLowerCase() : chave)}: ${r.erro}`);
  }
  return erros;
}

/*
 * Plano de gravação (mesma forma do "Novo curso"): definição, ofertas (inativas), vínculos e, por último, a ativação.
 * Serviço existente mantém ids; modalidade que sai da lista e profissional que sai da lista são DESATIVADOS, nunca apagados.
 */
export function montarPlanoServico(dados, s) {
  const passos = [];
  const existente = definicoesDeAtendimento(s).find((d) => d.id === dados.servicoId) || null;
  const titulo = String(dados.nome).trim();
  const ativar = dados.status === "ativo";
  const modos = dados.modalidade === "ambas" ? ["online", "presencial"] : [dados.modalidade];
  const escolhidos = [...new Set(dados.profissionais || [])];
  const defRef = existente ? existente.id : { ref: "servico" };
  passos.push({
    chave: "servico", tipo: "definition.save", define: "servico",
    payload: { ...(existente ? { id: existente.id } : {}), title: titulo, kind: "appointment", summary: String(dados.descricao || "").trim().slice(0, 600), duration_minutes: Number(dados.duracao) },
    descricao: `${existente ? "Atualizar" : "Cadastrar"} o serviço "${titulo}"`,
  });
  const antigas = existente ? ofertasDe(s, existente.id) : [];
  const ofertaIds = {};
  for (const modo of modos) {
    const ex = antigas.find((o) => (o.mode || "presencial") === modo) || null;
    ofertaIds[modo] = ex ? ex.id : { ref: `oferta:${modo}` };
    passos.push({
      chave: `oferta:${modo}`, tipo: "offering.save", define: `oferta:${modo}`,
      payload: {
        ...(ex ? { id: ex.id } : {}), title: titulo, definition_id: defRef, mode: modo, capacity: ex?.capacity || 1,
        professional_id: dados.fixo ? escolhidos[0] : null,
        /* Nova oferta nasce inativa e só liga no fim; oferta já ativa continua ativa só se o serviço continuar ativo. */
        active: ex ? (ativar && ex.active !== false) : false,
      },
      descricao: `${ex ? "Atualizar" : "Criar"} a oferta ${MODOS[modo].toLowerCase()} de "${titulo}"`,
    });
  }
  for (const ex of antigas) {
    if (modos.includes(ex.mode || "presencial") || ex.active === false) continue;
    passos.push({ chave: `desativar:${ex.id}`, tipo: "offering.save", payload: { id: ex.id, active: false }, descricao: `Retirar a oferta ${MODOS[ex.mode || "presencial"].toLowerCase()} (histórico preservado)` });
  }
  const vinculos = s?.offering_professionals || [];
  for (const modo of modos) {
    const ofertaId = ofertaIds[modo];
    const doBanco = typeof ofertaId === "string" ? vinculos.filter((l) => l.offering_id === ofertaId) : [];
    for (const pid of escolhidos) {
      const l = doBanco.find((x) => x.professional_id === pid);
      if (l && l.active !== false) continue;
      passos.push({ chave: `vinculo:${modo}:${pid}`, tipo: "offering_professional.save", payload: { ...(l ? { id: l.id } : {}), offering_id: ofertaId, professional_id: pid, active: true }, descricao: `Habilitar o profissional na oferta ${MODOS[modo].toLowerCase()}` });
    }
    for (const l of doBanco) {
      if (l.active === false || escolhidos.includes(l.professional_id)) continue;
      passos.push({ chave: `retirar:${l.id}`, tipo: "offering_professional.save", payload: { id: l.id, offering_id: l.offering_id, professional_id: l.professional_id, active: false }, descricao: "Retirar a habilitação de um profissional (histórico preservado)" });
    }
  }
  /* MP-02: abrir uma oferta LEGADA (profissional fixo) a varios profissionais exige, no banco, ao menos um vinculo valido
     ao fim da operacao. Cada passo e uma operacao propria; por isso os vinculos dessa oferta sao gravados ANTES de
     esvaziar o profissional fixo. Nenhuma outra ordem muda. */
  for (const modo of modos) {
    const ex = antigas.find((o) => (o.mode || "presencial") === modo);
    if (!ex?.professional_id || dados.fixo) continue;
    const doModo = passos.filter((p) => p.chave.startsWith(`vinculo:${modo}:`));
    if (!doModo.length) continue;
    const resto = passos.filter((p) => !doModo.includes(p));
    resto.splice(resto.findIndex((p) => p.chave === `oferta:${modo}`), 0, ...doModo);
    passos.splice(0, passos.length, ...resto);
  }
  if (ativar) {
    for (const modo of modos) {
      const ex = antigas.find((o) => (o.mode || "presencial") === modo);
      if (ex && ex.active !== false) continue;
      passos.push({ chave: `ativar:${modo}`, tipo: "offering.save", payload: { id: ofertaIds[modo], active: true }, descricao: `Disponibilizar a oferta ${MODOS[modo].toLowerCase()} para o cliente` });
    }
  }
  return passos;
}

/* MP-02: ofertas LEGADAS (profissional fixo) que este salvamento abre a varios profissionais. Cada uma e convertida por UMA
   operacao atomica no banco (convert_appointment_offering_to_multi), ANTES do plano de passos. A lista enviada sempre inclui o
   profissional fixo atual (o banco exige, para preserva-lo); se o Owner o tirou da selecao, o plano seguinte o retira
   (vinculo desativado, historico preservado). Nada e convertido sem o Owner salvar. */
export function conversoesPendentes(dados, s) {
  if (dados.fixo) return [];
  const escolhidos = [...new Set(dados.profissionais || [])];
  if (!escolhidos.length || !dados.servicoId) return [];
  const modos = dados.modalidade === "ambas" ? ["online", "presencial"] : [dados.modalidade];
  const saida = [];
  for (const o of ofertasDe(s, dados.servicoId)) {
    if (!o.professional_id || !modos.includes(o.mode || "presencial")) continue;
    saida.push({ ofertaId: o.id, modo: o.mode || "presencial", profissionais: [...new Set([o.professional_id, ...escolhidos])] });
  }
  return saida;
}

/* Ativar/desativar sem tocar no resto. Ativar exige pelo menos um profissional habilitado. */
export function montarPlanoAlternar(s, servicoId, ativo) {
  const r = servicosDeAtendimento(s).find((x) => x.id === servicoId);
  if (!r) return { erro: "Serviço não encontrado. Recarregue a Central.", passos: [] };
  if (!r.ofertas.length) return { erro: "Este serviço não tem oferta. Edite o serviço e salve para criá-la.", passos: [] };
  if (ativo) {
    const validos = new Set(profissionaisAtivos(s).map((p) => p.id));
    if (!r.profissionais.some((id) => validos.has(id))) return { erro: "Habilite pelo menos um profissional ativo antes de ativar o serviço.", passos: [] };
  }
  const passos = r.ofertas.filter((o) => (o.active !== false) !== ativo)
    .map((o) => ({ chave: `${ativo ? "ativar" : "desativar"}:${o.id}`, tipo: "offering.save", payload: { id: o.id, active: ativo }, descricao: `${ativo ? "Ativar" : "Desativar"} a oferta ${MODOS[o.mode || "presencial"].toLowerCase()}` }));
  return { erro: "", passos };
}

/* Valor de referência: converte o texto livre da oferta em centavos só para COMPARAR com o preço financeiro. Nunca grava nada. */
export function centavosDoTexto(texto) {
  const t = String(texto ?? "").replace(/\s/g, "").replace(/R\$/gi, "");
  if (!/^\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?$|^\d+(?:[.,]\d{1,2})?$/.test(t)) return null;
  const n = Number(t.includes(",") ? t.replaceAll(".", "").replace(",", ".") : t);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}
export const formatarReais = (centavos) => `R$ ${(Number(centavos) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.replace(/\u00a0/g, " ");

/*
 * Preço financeiro (Central Financeira) é a referência prioritária; `price_text` da oferta é só texto informativo.
 * `precos` vem de admin_list_appointment_service_prices (somente Owner). Sem a lista, nada é exibido.
 * Nada é corrigido automaticamente: a divergência só é apontada.
 */
export function precosDoServico(r, precos, s = null) {
  if (!Array.isArray(precos)) return [];
  return r.ofertas.map((o) => {
    const p = precos.find((x) => x.offering_id === o.id);
    const centavos = p && p.price_active ? Number(p.amount_cents) : null;
    const texto = String(o.price_text || "").trim();
    const textoCentavos = texto ? centavosDoTexto(texto) : null;
    return { ofertaId: o.id, rotulo: s ? identificarOferta(s, o).texto : "", modo: o.mode || "presencial", ativa: o.active !== false, centavos, texto, divergente: centavos != null && textoCentavos != null && textoCentavos !== centavos };
  });
}

/*
 * FIN-UX-01: preco oficial editavel no proprio formulario do servico. Contrato do servidor (admin_set_appointment_service_price):
 *   - so Owner (42501); valor inteiro em centavos, > 0 e <= 99.999.999. NAO existe preco zero: atendimento sem valor definido
 *     nunca significa gratuito (o cliente ve "Valor ainda nao definido");
 *   - um preco por OFERTA (uma por modalidade); a oferta precisa estar ATIVA e ter ao menos um profissional elegivel
 *     (MP-02: o fixo, na oferta legada; algum vinculado, na multiprofissional). Migration 202612010001 estende a RPC a
 *     ofertas multiprofissionais; antes dela ser aplicada o servidor recusa e a mensagem de falha parcial aparece;
 *   - cada chamada e atomica e auditada, mas o salvamento do servico e o do preco sao operacoes separadas: se o preco falhar,
 *     o servico JA ficou salvo e a mensagem diz isso. Campo em branco nao altera nada.
 */
export const PRECO_MAXIMO_CENTAVOS = 99999999;
export function validarPrecoDigitado(texto) {
  const t = String(texto ?? "").trim();
  if (!t) return { vazio: true, centavos: null, erro: "" };
  const c = centavosDoTexto(t);
  if (c == null) return { vazio: false, centavos: null, erro: "Valor inválido. Use o formato 150,00." };
  if (c <= 0) return { vazio: false, centavos: null, erro: "O preço não pode ser zero. Para não definir valor, deixe o campo em branco: o cliente verá \"Valor ainda não definido\"." };
  if (c > PRECO_MAXIMO_CENTAVOS) return { vazio: false, centavos: null, erro: "O valor máximo é R$ 999.999,99." };
  return { vazio: false, centavos: c, erro: "" };
}

/*
 * HOTFIX FIN-UX-01: um servico pode ter VARIAS ofertas ativas na mesma modalidade (ex.: duas ofertas legadas Online).
 * O preco e por OFERTA, entao ha UM campo por oferta ativa, identificado por modalidade, profissional(is) e codigo da
 * oferta; a chave do campo e o proprio offering_id (nunca a modalidade nem a posicao na tela). So uma modalidade SEM oferta
 * ativa (servico novo ou modalidade acrescentada agora) usa a modalidade como chave: a oferta so existe depois de gravar
 * e, se ainda assim houver mais de uma, o preco NAO e gravado (ver resolverOfertaDoPreco).
 */
export const codigoDaOferta = (id) => String(id || "").slice(0, 8);
export function identificarOferta(s, oferta) {
  const v = vinculosDaOferta(s, oferta);
  const quem = v.autorizados.length ? v.autorizados.join(", ") : "sem profissional autorizado";
  return { quem, codigo: codigoDaOferta(oferta.id), texto: `${MODOS[v.modo] || v.modo} · ${quem} · oferta #${codigoDaOferta(oferta.id)}` };
}

export function camposDePreco(dados, s, precos, podeSalvar = true) {
  const modos = dados.modalidade === "ambas" ? ["online", "presencial"] : (MODOS[dados.modalidade] ? [dados.modalidade] : []);
  const ofertas = dados.servicoId ? ofertasDe(s, dados.servicoId) : [];
  const campos = [];
  for (const modo of modos) {
    const ativas = ofertas.filter((o) => (o.mode || "presencial") === modo && o.active !== false);
    for (const oferta of (ativas.length ? ativas : [null])) {
      const linha = oferta && Array.isArray(precos) ? precos.find((p) => p.offering_id === oferta.id) : null;
      const centavos = linha && linha.price_active && Number(linha.amount_cents) > 0 ? Number(linha.amount_cents) : null;
      const texto = String(oferta?.price_text || "").trim();
      const textoCentavos = texto ? centavosDoTexto(texto) : null;
      let bloqueio = "";
      if (!podeSalvar || !Array.isArray(precos)) bloqueio = "O preço oficial só pode ser lido e salvo pelo Owner. Nada é alterado aqui.";
      else if (dados.status !== "ativo") bloqueio = "Ative o serviço para definir o preço: o servidor só aceita preço em oferta ativa.";
      const id = oferta ? identificarOferta(s, oferta) : null;
      campos.push({
        chave: oferta ? oferta.id : modo, modo, ofertaId: oferta?.id || "", quem: id?.quem || "", codigo: id?.codigo || "", rotulo: id?.texto || "",
        multiplas: ativas.length > 1, totalNaModalidade: ativas.length, centavos, texto,
        divergente: centavos != null && textoCentavos != null && textoCentavos !== centavos, bloqueio,
      });
    }
  }
  return campos;
}

/*
 * Apos o servico salvo, descobre QUAL oferta recebe cada preco digitado. Chave = offering_id: a oferta precisa ainda
 * pertencer a este servico e estar ativa (senao nada e gravado). Chave = modalidade (modalidade sem oferta no formulario):
 * so serve se existir exatamente UMA oferta ativa; zero ou mais de uma NAO grava, para nunca adivinhar a oferta.
 */
export function resolverOfertaDoPreco(s, dados, chave) {
  const id = dados.servicoId || definicoesDeAtendimento(s).find((d) => normalizarNome(d.title) === normalizarNome(dados.nome))?.id || "";
  if (!id) return { oferta: null, erro: "serviço não encontrado" };
  const doServico = ofertasDe(s, id);
  if (Object.hasOwn(MODOS, chave)) {
    const ativas = doServico.filter((o) => (o.mode || "presencial") === chave && o.active !== false);
    if (ativas.length === 1) return { oferta: ativas[0], erro: "" };
    return { oferta: null, erro: ativas.length ? "há mais de uma oferta ativa nesta modalidade; abra o serviço de novo e escolha a oferta pelo código" : "oferta ativa não encontrada" };
  }
  const oferta = doServico.find((o) => o.id === chave) || null;
  if (!oferta) return { oferta: null, erro: "a oferta não pertence mais a este serviço" };
  if (oferta.active === false) return { oferta: null, erro: "a oferta está inativa" };
  return { oferta, erro: "" };
}

/* Mantida por compatibilidade: so devolve a oferta quando ela e unica (nunca a "primeira" de varias). */
export function ofertaParaPreco(s, dados, modo) {
  return resolverOfertaDoPreco(s, dados, modo).oferta;
}

function renderizarCamposDePreco(d, s, precos, podeSalvar) {
  const campos = camposDePreco(d, s, precos, podeSalvar);
  if (!campos.length) return "";
  const linha = (c) => {
    const atual = c.centavos != null ? `Preço financeiro atual: <strong>${e(formatarReais(c.centavos))}</strong>` : "Preço financeiro: <strong>não definido</strong> (o cliente verá \"Valor ainda não definido\"; isso não significa gratuito)";
    const texto = c.texto ? `<small class="${c.divergente ? "serv-aviso" : "op-muted"}" role="note"${c.divergente ? " data-serv-divergencia" : ""}>Texto antigo da oferta: "${e(c.texto)}". ${c.divergente ? "Difere do preço financeiro; o texto é só informativo e não é alterado." : "Só informativo."}</small>` : "";
    /* Com varias ofertas na modalidade (ou oferta ja existente) o rotulo diz QUAL oferta recebe o valor: profissional(is) e codigo. */
    const titulo = c.ofertaId ? `Preço oficial — ${e(c.rotulo)}` : `Preço oficial (${e(MODOS[c.modo])})`;
    if (c.bloqueio) return `<div class="serv-preco-campo" data-serv-preco-bloqueado="${e(c.modo)}"><span>${titulo} — ${atual}</span><small class="op-muted">${e(c.bloqueio)}</small>${texto}</div>`;
    return `<label class="serv-preco-campo" data-serv-preco-campo-rotulo="${e(c.modo)}"${c.ofertaId ? ` data-serv-preco-oferta="${e(c.ofertaId)}"` : ""}>${titulo} em R$
      <input name="preco:${e(c.chave)}" data-serv-preco-campo="${e(c.chave)}" inputmode="decimal" autocomplete="off" placeholder="${c.centavos != null ? "" : "ex.: 150,00"}" value="${c.centavos != null ? e((c.centavos / 100).toFixed(2).replace(".", ",")) : ""}">
      <small class="op-muted">${atual}. Em branco não altera. Não existe preço zero. Para retirar o valor, use Financeiro &gt; Preço do atendimento.</small>${texto}</label>`;
  };
  /* O aviso so faz sentido quando ha campo editavel (servico inativo ou sem Owner: so leitura, ja identificada). */
  const editaveis = campos.filter((c) => c.multiplas && !c.bloqueio);
  const multiplas = [...new Set(editaveis.map((c) => c.modo))];
  const aviso = multiplas.map((m) => {
    const n = editaveis.find((c) => c.modo === m).totalNaModalidade;
    return `<small class="serv-aviso" role="note" data-serv-ofertas-multiplas="${e(m)}">Este serviço tem ${n} ofertas ativas em ${e(MODOS[m])}. Cada uma tem preço próprio: confira o profissional e o código da oferta antes de digitar. Nada é unificado ou desativado automaticamente.</small>`;
  }).join("");
  return `<fieldset class="serv-precos-form" data-serv-precos-form><legend>Preço oficial</legend>${aviso}${campos.map(linha).join("")}
    <small class="op-muted">Salvar o preço não habilita Pix nem cria cobrança.</small></fieldset>`;
}

const rotuloModalidades = (r) => (r.modalidades.length ? r.modalidades.map((m) => MODOS[m] || m).join(" e ") : "—");

function renderizarPrecos(r, precos, s = null) {
  const itens = precosDoServico(r, precos, s).filter((p) => p.ativa || p.centavos != null || p.texto);
  if (!itens.length) return "";
  /* Varias ofertas na mesma modalidade: cada linha diz de qual oferta e o valor (profissional e codigo). */
  const repetidas = new Set(itens.filter((p, _, todos) => todos.filter((x) => x.modo === p.modo).length > 1).map((p) => p.modo));
  const linha = (p) => {
    const preco = p.centavos != null
      ? `<strong>${e(formatarReais(p.centavos))}</strong> <span class="op-muted">Central Financeira; é o valor usado nas cobranças</span>`
      : `<strong>não definido</strong> <span class="op-muted">defina em Financeiro antes de qualquer cobrança</span>`;
    const texto = p.texto
      ? `<li class="${p.divergente ? "serv-aviso" : "op-muted"}" role="note"${p.divergente ? " data-serv-divergencia" : ""}>Texto de valor da oferta: "${e(p.texto)}". ${p.divergente ? "Difere do preço financeiro. O texto é só informativo e não gera cobrança; nada foi alterado automaticamente." : "Só informativo; não gera cobrança."}</li>`
      : "";
    const quem = repetidas.has(p.modo) && p.rotulo ? e(p.rotulo) : e(MODOS[p.modo] || p.modo);
    return `<li data-serv-preco${p.ofertaId ? ` data-serv-preco-oferta="${e(p.ofertaId)}"` : ""}>Preço financeiro (${quem}): ${preco}</li>${texto}`;
  };
  return `<ul class="serv-precos">${itens.map(linha).join("")}</ul>`;
}

/*
 * MP-02: por oferta, qual modelo vale e quem esta autorizado. Oferta com `professional_id` e LEGADA: so esse
 * profissional atua e vinculos extras nao ampliam. Oferta sem `professional_id` e multiprofissional: so quem tem vinculo
 * ativo. Retirados (vinculo inativo) aparecem separados; o historico nao some.
 */
export function vinculosDaOferta(s, oferta) {
  const nome = (id) => (s?.profiles || []).find((p) => p.id === id)?.display_name || "Profissional não encontrado";
  const vinculos = (s?.offering_professionals || []).filter((l) => l.offering_id === oferta.id);
  const modelo = oferta.professional_id ? "fixo" : "multi";
  return {
    modo: oferta.mode || "presencial", ativa: oferta.active !== false, modelo,
    autorizados: modelo === "fixo" ? [nome(oferta.professional_id)] : vinculos.filter((l) => l.active !== false).map((l) => nome(l.professional_id)),
    retirados: vinculos.filter((l) => l.active === false).map((l) => nome(l.professional_id)),
    ignorados: modelo === "fixo" ? vinculos.filter((l) => l.active !== false && l.professional_id !== oferta.professional_id).map((l) => nome(l.professional_id)) : [],
  };
}

function renderizarVinculos(r, s) {
  if (!r.ofertas.length) return "";
  const linha = (o) => {
    const v = vinculosDaOferta(s, o);
    const quem = v.modelo === "fixo"
      ? `Profissional fixo (modelo legado): ${e(v.autorizados.join(", "))}${v.ignorados.length ? ` · vínculos extras sem efeito: ${e(v.ignorados.join(", "))}` : ""}`
      : (v.autorizados.length ? `Vários profissionais: ${e(v.autorizados.join(", "))}` : "Nenhum profissional autorizado: ninguém pode receber horários ou pedidos");
    return `<li data-serv-vinculos data-serv-modelo="${v.modelo}">${e(MODOS[v.modo] || v.modo)}${v.ativa ? "" : " (inativa)"} · ${quem}${v.retirados.length ? ` · retirados: ${e(v.retirados.join(", "))}` : ""}</li>`;
  };
  return `<ul class="serv-vinculos op-muted">${r.ofertas.map(linha).join("")}</ul>`;
}

function renderizarLinha(r, s, ocupado, precos) {
  const nomes = r.profissionais.map((id) => (s?.profiles || []).find((p) => p.id === id)?.display_name).filter(Boolean);
  return `<article class="serv-item" data-serv-id="${e(r.id)}" data-serv-ativo="${r.ativo}">
    <div class="serv-item-topo"><strong>${e(r.nome)}</strong> <span class="op-badge is-${r.ativo ? "available" : "unavailable"}">${r.ativo ? "Ativo" : "Inativo"}</span></div>
    <p class="op-muted">${e(rotuloModalidades(r))}${r.duracao ? ` · ${r.duracao} min` : ""} · ${nomes.length ? `Profissionais: ${e(nomes.join(", "))}` : "Nenhum profissional habilitado"}</p>
    ${r.descricao ? `<p>${e(r.descricao)}</p>` : ""}
    ${renderizarVinculos(r, s)}
    ${renderizarPrecos(r, precos, s)}
    <div class="op-actions">
      <button type="button" class="op-button" data-serv-editar="${e(r.id)}" ${ocupado ? "disabled" : ""}>Editar</button>
      <button type="button" class="op-button" data-serv-alternar="${e(r.id)}" data-ativo="${r.ativo ? "false" : "true"}" ${ocupado ? "disabled" : ""}>${r.ativo ? "Desativar" : "Ativar"}</button>
    </div></article>`;
}

function renderizarFormulario(d, s, erros, ocupado, precos = null, podeSalvarPreco = false) {
  const pros = profissionaisAtivos(s);
  const duracoes = [...new Set([...DURATIONS, Number(d.duracao)].filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  return `<form class="serv-form" data-serv-form novalidate>
    <h3>${d.servicoId ? "Editar serviço" : "Novo serviço"}</h3>
    ${erros.length ? `<ul class="serv-erros" role="alert">${erros.map((x) => `<li>${e(x)}</li>`).join("")}</ul>` : ""}
    <label>Nome do serviço<input name="nome" maxlength="100" value="${e(d.nome)}" required></label>
    <label>Descrição<textarea name="descricao" maxlength="600" rows="3">${e(d.descricao)}</textarea></label>
    <label>Modalidade<select name="modalidade">${[["online", "Online"], ["presencial", "Presencial"], ["ambas", "Online e presencial"]].map(([v, t]) => `<option value="${v}" ${d.modalidade === v ? "selected" : ""}>${t}</option>`).join("")}</select></label>
    <label>Duração padrão<select name="duracao">${duracoes.map((n) => `<option value="${n}" ${Number(d.duracao) === n ? "selected" : ""}>${n} minutos</option>`).join("")}</select></label>
    <fieldset><legend>Profissionais habilitados</legend>
      ${pros.length ? pros.map((p) => `<label class="serv-check"><input type="checkbox" name="profissional" value="${e(p.id)}" ${(d.profissionais || []).includes(p.id) ? "checked" : ""}> ${e(p.display_name)}</label>`).join("") : `<p class="op-muted">Nenhum profissional ativo cadastrado. Cadastre em Profissionais antes de ativar o serviço.</p>`}
      <label class="serv-check"><input type="checkbox" name="fixo" ${d.fixo ? "checked" : ""}> Profissional fixo: o pedido já nasce com ele (marque só com um profissional escolhido). Sem isso, o Owner escolhe, entre os habilitados, ao agendar.</label>
    </fieldset>
    <label>Situação<select name="status"><option value="ativo" ${d.status === "ativo" ? "selected" : ""}>Ativo: aparece para o cliente</option><option value="inativo" ${d.status === "inativo" ? "selected" : ""}>Inativo: oculto, histórico preservado</option></select></label>
    ${renderizarCamposDePreco(d, s, precos, podeSalvarPreco)}
    <div class="op-actions"><button type="button" class="op-button is-primary" data-serv-salvar ${ocupado ? "disabled" : ""}>${ocupado ? "Salvando…" : "Salvar serviço"}</button><button type="button" class="op-button" data-serv-cancelar ${ocupado ? "disabled" : ""}>Cancelar</button></div>
  </form>`;
}

export function renderizarServicos(s, { aberto = false, formulario = null, erros = [], mensagem = "", ocupado = false, precos = null, podeSalvarPreco = false } = {}) {
  const lista = servicosDeAtendimento(s);
  return `<details class="atend-secao" id="atend-servicos" data-servicos-secao${aberto || formulario ? " open" : ""}>
    <summary><span class="atend-secao-titulo">Serviços de atendimento</span><span class="atend-secao-conta">${lista.length}</span></summary>
    <div class="serv-corpo">
      <p class="op-muted">Cadastre o que o cliente pode pedir. Só serviços ativos aparecem para o cliente; desativar não apaga consultas nem histórico.</p>
      <div class="op-actions"><button type="button" class="op-button is-primary" data-serv-novo ${ocupado ? "disabled" : ""}>Novo serviço</button></div>
      <p class="serv-mensagem" data-serv-mensagem role="status" aria-live="polite" tabindex="-1">${e(mensagem)}</p>
      ${formulario ? renderizarFormulario(formulario, s, erros, ocupado, precos, podeSalvarPreco) : ""}
      <div class="serv-lista">${lista.length ? lista.map((r) => renderizarLinha(r, s, ocupado, precos)).join("") : `<p class="op-muted">Nenhum serviço de atendimento cadastrado ainda.</p>`}</div>
    </div></details>`;
}

export function createServicosAtendimento({ root, operations, onSalvo = () => {}, carregarPrecos = null, salvarPreco = null, converterOferta = null, confirmar = (texto) => (typeof globalThis.confirm === "function" ? globalThis.confirm(texto) : true) } = {}) {
  if (!root || !operations) return null;
  const estado = { aberto: false, formulario: null, erros: [], mensagem: "", ocupado: false, precos: null };
  const s = () => operations.snapshot || {};
  const desenhar = () => { root.innerHTML = renderizarServicos(s(), { ...estado, podeSalvarPreco: typeof salvarPreco === "function" }); };
  /* Preço financeiro é só leitura e opcional: se a leitura falhar (ex.: conta que não é Owner), a lista segue sem os valores. */
  async function atualizarPrecos() {
    if (typeof carregarPrecos !== "function") return;
    try { const dados = await carregarPrecos(); estado.precos = Array.isArray(dados) ? dados : null; } catch { estado.precos = null; }
    if (!estado.formulario) desenhar();
  }
  /* Falha de uma ativação/desativação (sem formulário aberto) também precisa aparecer para o Owner. */
  const falhar = (texto) => { if (estado.formulario) { estado.erros = [texto]; estado.mensagem = ""; } else { estado.erros = []; estado.mensagem = texto; } desenhar(); };

  function ler(form) {
    const f = form.elements;
    const v = (n) => (f[n] ? String(f[n].value ?? "") : "");
    return {
      ...(estado.formulario || novoFormulario()), nome: v("nome"), descricao: v("descricao"), modalidade: v("modalidade"), duracao: Number(v("duracao")),
      profissionais: [...form.querySelectorAll("input[name='profissional']:checked")].map((i) => i.value), fixo: Boolean(f.fixo?.checked), status: v("status"),
      /* So campos de preco editaveis (os bloqueados nem existem no formulario). */
      precos: Object.fromEntries([...form.querySelectorAll("input[data-serv-preco-campo]")].filter((i) => i?.dataset?.servPrecoCampo).map((i) => [i.dataset.servPrecoCampo, String(i.value ?? "")])),
    };
  }

  /*
   * Preco oficial, DEPOIS do servico salvo (as ofertas novas so tem id depois de gravar). Uma chamada por modalidade com valor
   * digitado e diferente do atual; cada chamada e atomica no servidor. Falha de preco nunca desfaz o servico: a mensagem diz
   * exatamente o que foi salvo e o que nao foi. Nada e chamado sem valor digitado, sem Owner ou com valor invalido.
   */
  async function aplicarPrecos(dados, sucesso) {
    const pendentes = [];
    for (const [chave, digitado] of Object.entries(dados.precos || {})) {
      const r = validarPrecoDigitado(digitado);
      if (r.vazio || r.erro || r.centavos == null) continue;
      pendentes.push({ chave, centavos: r.centavos });
    }
    if (!pendentes.length || typeof salvarPreco !== "function") return;
    const salvos = []; const falhas = []; const iguais = [];
    for (const p of pendentes) {
      /* A chave e o offering_id mostrado no formulario; a oferta e revalidada no estado atual antes de qualquer gravacao. */
      const { oferta, erro } = resolverOfertaDoPreco(s(), dados, p.chave);
      const modoDaChave = Object.hasOwn(MODOS, p.chave) ? p.chave : (oferta?.mode || "presencial");
      const rotulo = oferta ? identificarOferta(s(), oferta).texto : (MODOS[modoDaChave] || modoDaChave);
      if (!oferta) { falhas.push(`${rotulo}: ${erro}`); continue; }
      const atual = (Array.isArray(estado.precos) ? estado.precos : []).find((x) => x.offering_id === oferta.id);
      if (atual && atual.price_active && Number(atual.amount_cents) === p.centavos) { iguais.push(rotulo); continue; }
      try { await salvarPreco(oferta.id, p.centavos); salvos.push(`${rotulo} ${formatarReais(p.centavos)}`); }
      catch (causa) { falhas.push(`${rotulo}: ${String(causa?.message || "falha de conexão")}`); }
    }
    /* Falha parcial: mostra o que REALMENTE ficou no banco (ofertas e precos), nao o que o formulario esperava. */
    if (falhas.length) { try { await operations.refresh?.(); } catch { /* a mensagem orienta a conferir a lista */ } }
    await atualizarPrecos();
    const partes = [sucesso];
    if (salvos.length) partes.push(`Preço oficial salvo (${salvos.join("; ")}).`);
    if (iguais.length) partes.push(`Preço ${iguais.join(", ")} já era esse valor.`);
    if (falhas.length) partes.push(`ATENÇÃO: o serviço foi salvo, mas o preço NÃO foi salvo (${falhas.join("; ")}). Abra o serviço em Editar e tente de novo.`);
    estado.mensagem = partes.join(" ");
    desenhar();
  }

  async function gravar(passos, sucesso, convertidas = []) {
    const sim = simularPlano(s(), passos);
    if (!sim.ok) { falhar(sim.erro); return false; }
    estado.ocupado = true; estado.erros = []; estado.mensagem = "Salvando…"; desenhar();
    let r;
    try { r = await executarPlano({ operations, passos }); } catch (causa) { r = { ok: false, falha: { motivo: String(causa?.message || "falha de conexão") } }; }
    estado.ocupado = false;
    if (!r.ok) {
      const motivo = r.falha?.motivo || "falha de conexão";
      /* Mostra o que REALMENTE ficou no banco (inclusive a conversao ja concluida), nao o estado local otimista. */
      try { await operations.refresh?.(); } catch { /* a mensagem abaixo orienta a recarregar */ }
      const salvas = convertidas.length ? `A conversão para vários profissionais JÁ FOI SALVA (operação única e completa: ${convertidas.join(", ")}). Os demais ajustes deste salvamento NÃO foram concluídos. ` : "";
      falhar(/Owner/.test(motivo) && !convertidas.length ? motivo : `${salvas}Não foi possível salvar: ${motivo}. O que já foi gravado fica inativo (não aparece para o cliente); confira a lista, que já mostra o estado real, e salve de novo — repetir não duplica nada.`);
      return false;
    }
    try { await operations.refresh?.(); } catch { /* o estado local já reflete os comandos gravados */ }
    estado.formulario = null; estado.erros = []; estado.mensagem = sucesso;
    desenhar(); onSalvo();
    return true;
  }

  async function click(evento) {
    const alvo = (seletor) => evento.target?.closest?.(seletor);
    if (estado.ocupado) return;
    if (alvo("[data-serv-novo]")) { estado.formulario = novoFormulario(); estado.erros = []; estado.mensagem = ""; estado.aberto = true; desenhar(); return; }
    const editar = alvo("[data-serv-editar]");
    if (editar) { estado.formulario = dadosDoServico(s(), editar.dataset.servEditar); estado.erros = []; estado.mensagem = ""; estado.aberto = true; desenhar(); return; }
    if (alvo("[data-serv-cancelar]")) { estado.formulario = null; estado.erros = []; desenhar(); return; }
    const alternar = alvo("[data-serv-alternar]");
    if (alternar) {
      const ativo = alternar.dataset.ativo === "true";
      const plano = montarPlanoAlternar(s(), alternar.dataset.servAlternar, ativo);
      if (plano.erro) { estado.mensagem = plano.erro; desenhar(); return; }
      const nome = servicosDeAtendimento(s()).find((x) => x.id === alternar.dataset.servAlternar)?.nome || "Serviço";
      const aviso = ativo
        ? `Ativar "${nome}"? Ele volta a aparecer para o cliente. Isso não habilita o Pix.`
        : `Desativar "${nome}"? Novos horários e novos pedidos ficam bloqueados e nenhuma nova cobrança será criada. Horários futuros ainda livres ficam ocultos e voltam se você reativar. Consultas confirmadas, pedidos já feitos, pagamentos e histórico são preservados.`;
      if (!confirmar(aviso)) return;
      await gravar(plano.passos, ativo ? `"${nome}" ativado: já aparece para o cliente.` : `"${nome}" desativado: não aparece mais para o cliente. Consultas e histórico foram preservados.`);
      return;
    }
    if (alvo("[data-serv-salvar]")) {
      const form = alvo("[data-serv-form]") || root.querySelector?.("[data-serv-form]");
      if (!form) return;
      const dados = ler(form);
      const erros = validarServico(dados, s());
      estado.formulario = dados;
      if (erros.length) { estado.erros = erros; estado.mensagem = ""; desenhar(); return; }
      const ativo = dados.status === "ativo";
      const conversoes = conversoesPendentes(dados, s());
      const convertidas = [];
      if (conversoes.length) {
        /* Sem a operacao atomica nao ha conversao em passos separados: a Central recusa em vez de converter parcialmente. */
        if (typeof converterOferta !== "function") { falhar("A conversão para vários profissionais não está disponível nesta tela. Nada foi alterado."); return; }
        estado.ocupado = true; estado.erros = []; estado.mensagem = "Convertendo a oferta para vários profissionais…"; desenhar();
        try {
          for (const c of conversoes) { await converterOferta(c.ofertaId, c.profissionais); convertidas.push(`${MODOS[c.modo].toLowerCase()}`); }
        } catch (causa) {
          estado.ocupado = false;
          try { await operations.refresh?.(); } catch { /* o estado exibido pode estar desatualizado; a mensagem orienta */ }
          const feitas = convertidas.length ? ` A conversão da oferta ${convertidas.join(", ")} já foi concluída.` : "";
          falhar(`Não foi possível converter a oferta para vários profissionais: ${String(causa?.message || "falha de conexão")}.${feitas} Cada conversão é uma operação única: ou fica completa, ou nada muda nessa oferta. Nenhum outro ajuste foi feito; confira e tente de novo.`);
          return;
        }
        try { await operations.refresh?.(); } catch (causa) {
          estado.ocupado = false;
          falhar(`A conversão foi salva, mas a Central não conseguiu recarregar o estado (${String(causa?.message || "falha de conexão")}). Recarregue a página antes de salvar de novo; os demais ajustes NÃO foram feitos.`);
          return;
        }
        estado.ocupado = false;
      }
      const salvou = await gravar(montarPlanoServico(dados, s()), `Serviço "${String(dados.nome).trim()}" salvo${ativo ? ": já aparece para o cliente." : " como inativo: o cliente não o vê."}`, convertidas);
      if (salvou) await aplicarPrecos(dados, estado.mensagem);
    }
  }
  const alternarAberto = (evento) => { if (evento.target?.matches?.("[data-servicos-secao]")) estado.aberto = evento.target.open === true; };
  root.addEventListener("click", click);
  root.addEventListener("toggle", alternarAberto, true);
  desenhar();
  void atualizarPrecos();
  return { render: desenhar, abrirNovo() { estado.formulario = novoFormulario(); estado.aberto = true; desenhar(); }, destroy() { root.removeEventListener("click", click); root.removeEventListener("toggle", alternarAberto, true); } };
}
