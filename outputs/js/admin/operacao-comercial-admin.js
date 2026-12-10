/*
 * FIN-PROD-12B | Secao "Operacao comercial" da Central Financeira.
 * Experiencia simples: um estado, um resumo dos requisitos verificados NO SERVIDOR, um botao para ativar e um para
 * bloquear novas cobrancas em emergencia. Controles avancados ficam recolhidos. Esta tela so chama RPCs do Owner;
 * nenhuma escrita direta, nenhum segredo, nenhuma chave de servico.
 */
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const e = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const REAL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const reais = (c) => (Number.isInteger(c) && c >= 0 ? REAL.format(c / 100) : "—");
const quando = (valor) => {
  const d = valor ? new Date(valor) : null;
  return d && !Number.isNaN(d.valueOf()) ? new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(d) : "—";
};

export const MOTIVO_PADRAO = "Abertura comercial do Instituto";
export const ESTADOS_COMERCIAIS = Object.freeze({
  fechado: { rotulo: "Fechado", texto: "Nenhuma cobrança nova é criada. Pagamentos já existentes continuam sendo acompanhados." },
  piloto: { rotulo: "Piloto exclusivo", texto: "Somente o pedido autorizado individualmente pode gerar cobrança." },
  comercial: { rotulo: "Operação comercial", texto: "Clientes pedem, o Pix aparece, o pagamento é confirmado e a sala abre, sem sua autorização individual." },
  parcial: { rotulo: "Configuração parcial", texto: "Há cobrança aberta, mas falta confirmação automática ou reconciliador. Revise antes de seguir." },
});
export const ROTULOS_DE_REQUISITO = Object.freeze({
  ofertas_com_pix: "Pelo menos um serviço com Pix, preço ativo e pré-pagamento",
  politicas_coerentes: "Serviços com Pix ligado têm serviço e preço ativos",
  reconciliador_agendado: "Reconciliador financeiro agendado",
  reconciliador_ativo: "Reconciliador financeiro ativo",
  segredo_reconciliador: "Segredo do reconciliador no cofre",
  asaas_homologado: "Autenticação Asaas homologada",
  webhook_homologado: "Entrega do webhook homologada",
  reconciliador_homologado: "Execução do reconciliador homologada",
  sem_revisao_critica_aberta: "Nenhuma revisão financeira crítica aberta",
  reconciliacao_sem_desistencia: "Nenhuma conferência desistida",
  sem_piloto_vigente: "Sem autorização de piloto vigente",
  quarentenas_ativas: "Pagamentos em quarentena (continuam protegidos)",
});
export const ROTULOS_DE_CHAVE = Object.freeze({ charges_enabled: "Cobranças", pilot_only: "Modo piloto", auto_confirm: "Confirmação automática", reconcile_cron: "Reconciliador", provider_api: "Autenticação Asaas", webhook_delivery: "Entrega do webhook", reconciler_execution: "Execução do reconciliador" });

/** Traduz o erro do servidor em texto claro, sem expor detalhes internos. */
export function mensagemComercial(erro) {
  const code = erro?.code;
  if (code === "42501") return "Somente o Owner ativo altera a operação comercial.";
  if (code === "22023") return "Informe o motivo da mudança (10 a 300 caracteres).";
  if (code === "P0002") return "O reconciliador financeiro não está agendado neste ambiente.";
  if (code === "PT409") {
    const m = /\[([^\]]*)\]/.exec(String(erro?.message || ""));
    if (m) {
      const chaves = m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
      if (chaves.length) return `Ainda há requisitos pendentes: ${chaves.map((k) => ROTULOS_DE_REQUISITO[k] || k).join("; ")}.`;
    }
    if (/cenario mudou/i.test(String(erro?.message || ""))) return "O cenário mudou desde que você abriu a tela. Atualize e confira de novo.";
    return "A configuração mudou ou há requisitos pendentes. Atualize e confira de novo.";
  }
  return "Não foi possível concluir agora. Nada foi alterado além do que a tela mostra; atualize e confira.";
}

export function renderizarOperacaoComercial(c, { ocupado = false, erro = "", instalado = true } = {}) {
  const cab = `<header><h4 id="oc-titulo">Operação comercial</h4>
    <p class="op-muted">Ative o Pix para os serviços e o Instituto opera sozinho. Cada mudança fica registrada no histórico.</p></header>`;
  if (!instalado) return `<section class="pg-config oc" aria-labelledby="oc-titulo" data-oc-instalado="false">${cab}<p class="op-muted" role="status">A operação comercial integrada ainda não foi instalada neste ambiente.</p></section>`;
  if (erro) return `<section class="pg-config oc" aria-labelledby="oc-titulo">${cab}<p class="pg-erro" role="alert">${e(erro)}</p>
    <p class="op-muted">Se houver dúvida sobre o estado das cobranças, bloqueie novas cobranças agora. Esta ação não cancela pagamentos existentes.</p>
    <button type="button" class="op-button op-button-danger" data-oc-pausar ${ocupado ? "disabled" : ""}>Bloquear novas cobranças agora</button></section>`;
  if (!c || typeof c !== "object") return `<section class="pg-config oc" aria-labelledby="oc-titulo">${cab}<p class="op-muted" role="status">Carregando…</p></section>`;
  const est = ESTADOS_COMERCIAIS[c.estado] || ESTADOS_COMERCIAIS.fechado;
  const k = c.chaves || {};
  const cron = k.reconciliador || {};
  const itens = Array.isArray(c.preflight?.itens) ? c.preflight.itens : [];
  const pronto = c.preflight?.ready === true;
  const pendencias = itens.filter((i) => !i.ok && i.bloqueante);
  const configuracaoParcial = c.estado === "parcial";
  const resumoRequisitos = pronto
    ? "Requisitos operacionais atendidos"
    : pendencias.length
      ? `${pendencias.length} requisito(s) operacional(is) pendente(s)`
      : "Não foi possível confirmar todos os requisitos operacionais";
  const lista = itens.map((i) => {
    const marca = i.ok ? "ok" : i.bloqueante ? "pendente" : "aviso";
    const simbolo = i.ok ? "✓" : i.bloqueante ? "✗" : "!";
    return `<li data-oc-req="${e(i.chave)}" data-oc-req-estado="${marca}"><span aria-hidden="true">${simbolo}</span> <strong>${e(ROTULOS_DE_REQUISITO[i.chave] || i.chave)}</strong> <span class="op-muted">${e(i.detalhe)}</span></li>`;
  }).join("");
  const ofertas = Array.isArray(c.ofertas_com_pix) ? c.ofertas_com_pix : [];
  const servicos = ofertas.length
    ? `<ul class="pg-chips">${ofertas.map((o) => `<li><span>${e(o.title || o.offering_id)}</span> <strong>${e(reais(o.amount_cents))}</strong></li>`).join("")}</ul>`
    : `<p class="op-muted">Nenhum serviço com Pix ativo. Habilite o Pix em cada serviço, na lista de preços abaixo.</p>`;
  const ligado = k.cobrancas_ligadas === true;
  const acao = ligado
    ? `<button type="button" class="op-button op-button-danger" data-oc-pausar ${ocupado ? "disabled" : ""}>Bloquear novas cobranças agora</button>
       <p class="op-muted">Fecha somente a criação de novas cobranças. Nada é cancelado ou liberado; recebimentos, webhooks, confirmações e a auditoria continuam.</p>`
    : `<label class="pg-campo">Motivo (fica no histórico)<input type="text" data-oc-motivo value="${e(MOTIVO_PADRAO)}" maxlength="300" ${ocupado ? "disabled" : ""}></label>
       <button type="button" class="op-button" data-oc-ativar ${ocupado || !pronto ? "disabled" : ""}>Ativar operação comercial</button>
       ${pronto ? "" : `<p class="op-muted" data-oc-bloqueado>Resolva os requisitos marcados com ✗ para ativar.</p>`}`;
  const candidatos = Number(c.candidatos_reconciliador) || 0;
  const revisao = c.revisao_reconciliador || {};
  const candidatosDetalhe = Array.isArray(revisao.itens) ? revisao.itens : [];
  const avancado = `<details class="oc-avancado"><summary>Controles avançados (diagnóstico e contenção)</summary>
    <p class="op-muted">Use só para diagnóstico. A ativação integrada acima já cuida da ordem segura.</p>
    <label class="pg-campo">Motivo<input type="text" data-oc-motivo-avancado maxlength="300" placeholder="Explique a mudança (10 a 300 caracteres)" ${ocupado ? "disabled" : ""}></label>
    <p>Confirmação automática: <strong>${k.confirmacao_automatica ? "ligada" : "desligada"}</strong>
      <button type="button" class="op-button" data-oc-auto="${k.confirmacao_automatica ? "false" : "true"}" ${ocupado ? "disabled" : ""}>${k.confirmacao_automatica ? "Desligar" : "Ligar"}</button></p>
    <p>Reconciliador: <strong>${cron.existe ? (cron.ativo ? "ativo" : "pausado") : "não agendado"}</strong> · ${e(candidatos)} cobrança(s) vencida(s) a conferir no Asaas
      <button type="button" class="op-button" data-oc-cron="${cron.ativo ? "false" : "true"}" data-oc-candidatos="${e(candidatos)}" data-oc-revisao="${e(revisao.revisao || "")}" ${ocupado || !cron.existe || !revisao.revisao ? "disabled" : ""}>${cron.ativo ? "Pausar" : "Ligar"}</button></p>
    <details><summary>Revisar cobranças candidatas</summary><ul>${candidatosDetalhe.map((p) => `<li>Pedido ${e(p.request_id)} · pagamento ${e(p.payment_id)} · ${e(p.status)} · ${e(reais(p.amount_cents))}</li>`).join("") || "<li>Nenhuma cobrança candidata.</li>"}</ul></details>
    <p class="op-muted">Homologação externa: registre somente referências de evidência, nunca tokens ou dados do pagador.</p>
    <label class="pg-campo">Referência da evidência<input type="text" data-oc-evidencia maxlength="300" placeholder="Ex.: execução supervisionada em 09/12" ${ocupado ? "disabled" : ""}></label>
    <div><button type="button" class="op-button" data-oc-verificar="provider_api" ${ocupado ? "disabled" : ""}>Registrar teste Asaas</button>
    <button type="button" class="op-button" data-oc-verificar="webhook_delivery" ${ocupado ? "disabled" : ""}>Registrar entrega do webhook</button>
    <button type="button" class="op-button" data-oc-verificar="reconciler_execution" ${ocupado ? "disabled" : ""}>Registrar execução supervisionada</button></div>
    <p class="op-muted">Ligar o reconciliador só depois da chamada manual autenticada. Ele sempre confirma o estado no Asaas antes de agir; pagamentos em quarentena nunca são cancelados por ele.</p></details>`;
  const hist = Array.isArray(c.historico) ? c.historico : [];
  const historico = hist.length
    ? `<ol class="oc-historico">${hist.map((h) => `<li><time>${e(quando(h.quando))}</time><div><strong>${e(ROTULOS_DE_CHAVE[h.chave] || h.chave)}</strong>: ${h.acao === "homologacao" ? "homologada" : `${h.de === null ? "—" : h.de ? "ligado" : "desligado"} → <strong>${h.para ? "ligado" : "desligado"}</strong>`}</div>${h.motivo ? `<p>${e(h.motivo)}</p>` : ""}<small class="op-muted">${e(h.origem === "owner_rpc" ? "Central" : "SQL direto")}${h.autor ? ` · responsável ${e(h.autor)}` : ""}</small></li>`).join("")}</ol>`
    : `<p class="op-muted">Nenhuma mudança registrada ainda.</p>`;
  const externas = Array.isArray(c.dependencias_externas?.itens) ? c.dependencias_externas.itens : [];
  return `<section class="pg-config oc" aria-labelledby="oc-titulo" data-oc-estado="${e(c.estado)}">${cab}
    <p class="oc-estado" data-oc-badge="${e(c.estado)}"><strong>${e(est.rotulo)}</strong> · ${e(est.texto)}</p>
    <p class="op-muted">${e(c.cobrancas_abertas ?? 0)} cobrança(s) aguardando pagamento · ${e(c.quarentenas_ativas ?? 0)} em quarentena · ${e(c.saude_reconciliacao?.revisoes_abertas ?? 0)} revisão(ões) aberta(s) · último evento do Asaas: ${e(quando(c.ultimo_evento_em))}</p>
    <h5>Serviços com Pix</h5>${servicos}
    <p class="oc-resumo" role="status" data-oc-resumo="${pronto ? "ok" : "pendente"}">${e(resumoRequisitos)}</p>
    ${pendencias.length || configuracaoParcial ? `<div class="pg-erro oc-alertas" role="alert"><strong>Pendências críticas:</strong><ul>${configuracaoParcial ? "<li>Configuração comercial parcial. Confira confirmação automática e reconciliador.</li>" : ""}${pendencias.map((i) => `<li>${e(ROTULOS_DE_REQUISITO[i.chave] || i.chave)}: ${e(i.detalhe)}</li>`).join("")}</ul></div>` : ""}
    <div class="oc-acao">${acao}</div>${avancado}
    <details class="oc-detalhes"><summary>Diagnóstico e segurança</summary><ul class="oc-requisitos">${lista}</ul>
      ${externas.length ? `<p class="op-muted" data-oc-externas>Fora do banco (confira no roteiro de publicação): ${externas.map(e).join("; ")}.</p>` : ""}</details>
    <details class="oc-detalhes"><summary>Histórico de mudanças</summary>${historico}</details></section>`;
}
