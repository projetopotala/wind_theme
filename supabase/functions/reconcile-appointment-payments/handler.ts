// PAY-02: reconciliador de pagamentos de atendimentos. Roda por agendamento (a cada poucos minutos), NUNCA pelo navegador.
//
// Garantias de projeto:
//   * NUNCA cria cobranca. Nenhum caminho deste arquivo chama criarCobrancaPix.
//   * NUNCA cancela uma cobranca interna por "nao encontrei no Asaas": ausencia nao e prova de que nao foi criada
//     (consistencia eventual, timeout do GET). O caso vira pendencia de revisao manual do Owner e segue BLOQUEANDO.
//   * Cobranca existente so e cancelada no Asaas quando a reserva expirou sem pagamento, e o horario so e liberado
//     depois que o Asaas confirma o cancelamento (ou que o banco ja tem a cobranca como cancelada).
//   * Eventos perdidos sao recuperados pelo status real da cobranca, passando pela MESMA funcao do webhook
//     (pay_apply_webhook_event), com id de evento deterministico "recon:<cobranca>:<status>" (idempotente).
// Autenticacao: segredo proprio em `x-reconcile-token` (PAYMENTS_RECONCILE_TOKEN), diferente da API Key e do token do webhook.

import { lerConfigAsaas } from "../_shared/pagamentos/config.ts";
import { AsaasErro, criarClienteAsaas, type CobrancaAsaas, type FetchLike } from "../_shared/pagamentos/asaas-client.ts";
import { STATUS_ASAAS_PARA_ESTADO, type EstadoPagamento } from "../_shared/pagamentos/estados.ts";

export type LinhaConferir = { payment_id: string; provider_payment_id: string | null; external_reference: string; status: string; amount_cents: number; pix_ready: boolean; motivo: "sem_id" | "sem_qr" | "conferir" };
export type Expirado = { payment_id: string; request_id: string; status: string; provider_payment_id: string | null; amount_cents: number; external_reference: string };
export type EventoRecon = { eventId: string; evento: string; provedorId: string; referenciaExterna: string | null; valorCentavos: number; statusAsaas: string; billingType?: string | null };
export type TipoRevisao =
  | "sem_id_no_provedor" | "multiplas_no_provedor" | "orfa_no_provedor" | "divergencia_financeira" | "hold_expirado_sem_id" | "falha_cancelamento_hold" | "liberacao_bloqueada";

export type ReconciliadorDeps = {
  env(nome: string): string | undefined;
  fetch: FetchLike;
  agora(): Date;
  listarConferir(idadeMinMinutos: number): Promise<LinhaConferir[]>;
  // HOM-PROD-07: `ate` = agora - carencia. So vence para limpeza quem expirou ANTES desse instante.
  listarExpirados(ate?: Date): Promise<Expirado[]>;
  registrarId(pagamentoId: string, asaasId: string, qr: { copiaECola: string; expiraEm: string } | null): Promise<{ error?: unknown }>;
  aplicarEvento(e: EventoRecon): Promise<{ resultado?: string; error?: unknown }>;
  // HOM-PROD-07C: deve LANCAR quando o banco devolve erro (o cliente Supabase nao lanca sozinho). Devolve true quando a
  // revisao foi gravada e false quando ja existia uma aberta (pay_log_review nao duplica). Mocks antigos devolvem void.
  abrirRevisao(pagamentoId: string | null, asaasId: string | null, tipo: TipoRevisao, detalhe: Record<string, unknown>): Promise<boolean | void>;
  liberarReserva(pagamentoId: string, ate?: Date): Promise<string>;
  // FIN-PROD-10D (FALHA FECHADA): autorizacao positiva do banco IMEDIATAMENTE antes do cancelamento externo; o banco grava o
  // marcador de cancelamento em andamento na mesma transacao. So o texto 'liberado' deixa cancelar. 'em_quarentena_financeira',
  // 'cancelamento_em_andamento', qualquer outro valor, erro, funcao ausente ou DEPENDENCIA AUSENTE: nada e cancelado.
  guardarCancelamento(pagamentoId: string, tentativa: string, corte?: Date): Promise<string>;
  // Resolve o marcador depois da chamada externa: 'concluido' (provedor mostrou a cobranca removida), 'recusado' (DELETE
  // recusado e a cobranca segue viva) ou 'inconclusivo' (estado real desconhecido: a reserva e mantida).
  // FIN-PROD-11A: atinge SO o marcador desta tentativa; false (tentativa ja substituida/resolvida) NAO e sucesso.
  concluirCancelamento(pagamentoId: string, tentativa: string, resultado: "concluido" | "recusado" | "inconclusivo"): Promise<boolean>;
  desconhecidas(itens: Array<{ id: string; ref: string | null }>): Promise<Array<{ id: string; ref: string | null }>>;
  log?(linha: Record<string, unknown>): void;
  // PAY-12. Opcionais de proposito: com um banco SEM a migration 202612040001 (ou sem estas dependencias ligadas)
  // o reconciliador roda exatamente como antes. 'ausente' = a RPC nao existe no banco; 'ocupado' = outra execucao.
  execucaoId?(): string;
  // Prazo do lease em segundos (30 a 1800). So existe para teste; em producao vale o padrao.
  leaseTtlSegundos?(): number;
  adquirirLease?(holder: string, ttlSegundos: number): Promise<ResultadoLease>;
  // HOM-PROD-07C: ambas devem LANCAR quando o banco devolve erro; encerrarLease tambem lanca se quem chamou nao era mais o dono.
  encerrarLease?(holder: string): Promise<void>;
  registrarTentativa?(pagamentoId: string, ok: boolean, motivo: string | null): Promise<void>;
  // Reservas que exigem pre-pagamento e NUNCA tiveram cobranca (PAG-UX-04). Quem tem cobranca segue pela etapa B,
  // que cancela no Asaas antes de liberar. Roda na mesma execucao e sob o mesmo lease, para as duas varreduras
  // nunca disputarem o mesmo horario.
  varrerReservasSemCobranca?(): Promise<number>;
  // Cursos usam o mesmo cliente Asaas, token e lease, sem qualquer cancelamento externo automatico.
  listarCursosConferir?(idadeMinMinutos: number): Promise<LinhaConferir[]>;
  registrarCursoId?(pagamentoId: string, asaasId: string, qr: { copiaECola: string; expiraEm: string } | null): Promise<{ error?: unknown }>;
  aplicarCursoEvento?(e: EventoRecon): Promise<{ resultado?: string; error?: unknown }>;
  anotarCurso?(pagamentoId: string, ok: boolean, motivo: string | null): Promise<void>;
  // HOM-PROD-08: recuperacao idempotente da liberacao automatica. NAO consulta o Asaas e NAO muda dinheiro: so chama as
  // RPCs do banco (que ja conferem tudo de novo) para pagamentos JA recebidos e elegiveis. Com a chave de confirmacao
  // automatica desligada o banco devolve lista vazia / 'desligado' e nada e gravado. Roda somente com o lease em maos.
  listarAutoConfirmar?(limite: number): Promise<string[]>;
  autoConfirmar?(pagamentoId: string): Promise<ResultadoAutoConfirmacao>;
  listarMatriculasPendentes?(limite: number): Promise<string[]>;
  retentarMatricula?(pagamentoId: string): Promise<ResultadoMatricula>;
};

// HOM-PROD-08: resultados fechados. rpc.ts so devolve um destes valores (qualquer outro e erro, nunca "sucesso").
export type ResultadoAutoConfirmacao = "confirmado" | "ja_confirmado" | "aguardando_pagamento" | "bloqueado" | "tentar_novamente" | "desligado" | "inexistente";
export type ResultadoMatricula = "matriculada" | "ja_matriculada" | "tentar_novamente" | "revisao" | "pagamento_tardio" | "nao_aplicavel" | "inexistente";
// HOM-PROD-08: resposta do lease tipada para a validacao nativa do Edge (sem uniao implicita nos `.catch`).
export type ResultadoLease = { ok: boolean; ocupado?: boolean; ausente?: boolean; erro?: boolean };

const MAX_POR_EXECUCAO = 50;
const MAX_RECUPERACAO = 20;
// HOM-PROD-07: o vencimento da reserva nao prova que o Pix nao foi pago (o Asaas pode demorar a reconhecer e o webhook
// pode atrasar). O passo B so age em reservas vencidas ha mais que esta carencia; antes disso, o proprio webhook e a
// conferencia (passo A) tem tempo de trazer o pagamento. Nao e a protecao principal (essa e a reconsulta antes de cancelar).
export const CARENCIA_EXPIRACAO_MS = 15 * 60_000;
const PAGINAS_ORFAS = 5;
const PREFIXO_REFERENCIA = "appointment:";
// PAY-12: prazo do lease e margem para renovar antes de expirar. Dentro da margem, a execucao tenta renovar; se nao
// conseguir, para por aqui em vez de seguir trabalhando sem dono (outra execucao ja pode ter assumido a rodada).
const LEASE_TTL_S = 240;
const LEASE_MARGEM_MS = 60_000;

// estado interno -> evento equivalente do Asaas (o mesmo que o webhook aplicaria).
const EVENTO_DO_ESTADO: Partial<Record<EstadoPagamento, string>> = {
  aguardando_pagamento: "PAYMENT_CREATED", em_processamento: "PAYMENT_AUTHORIZED", confirmado: "PAYMENT_CONFIRMED", recebido: "PAYMENT_RECEIVED",
  vencido: "PAYMENT_OVERDUE", estornado: "PAYMENT_REFUNDED", em_contestacao: "PAYMENT_CHARGEBACK_REQUESTED",
};

function iguais(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
// HOM-PROD-07B: confere a resposta REAL do provedor contra o que o banco gravou. Devolve o primeiro campo divergente (ou null).
// Nenhum valor local e usado para "completar" o que o provedor disse: o que o provedor informou e o que segue adiante.
// exigirMeio: em acao destrutiva (cancelar), a ausencia do meio de pagamento na resposta tambem e inconclusiva.
export type EsperadoCobranca = { id: string; valorCentavos: number; referenciaExterna: string };
export function divergenciaDaCobranca(c: CobrancaAsaas, e: EsperadoCobranca, exigirMeio = false): string | null {
  if (c.id !== e.id) return "identidade";
  if (c.valorCentavos !== e.valorCentavos) return "valor";
  if (c.referenciaExterna !== e.referenciaExterna) return "referencia_externa";
  if (c.billingType === undefined) return exigirMeio ? "meio_de_pagamento_ausente" : null;
  return c.billingType === "PIX" ? null : "meio_de_pagamento";
}
const responder = (status: number, corpo: Record<string, unknown>) => Response.json(corpo, { status, headers: { "Cache-Control": "no-store" } });

export function criarReconciliadorHandler(deps: ReconciliadorDeps) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return responder(405, { message: "Método não permitido." });
    const config = lerConfigAsaas(deps.env);
    const segredo = deps.env("PAYMENTS_RECONCILE_TOKEN") ?? "";
    // Falha fechada: sem integracao ativa ou sem segredo proprio valido, nada roda.
    if (!config.ativo || segredo.length < 32 || /\s/.test(segredo) || segredo === config.apiKey || segredo === config.webhookToken) {
      return responder(503, { message: "Indisponível." });
    }
    const recebido = request.headers.get("x-reconcile-token") ?? "";
    if (!iguais(recebido, segredo)) return responder(401, { message: "Não autorizado." });

    // PAY-12: identificador unico desta execucao. Nenhuma outra o reutiliza, entao o lease sempre tem dono conhecido.
    const execucaoId = (deps.execucaoId?.() ?? crypto.randomUUID()).slice(0, 120);
    const ttlS = Math.min(1800, Math.max(30, Math.trunc(deps.leaseTtlSegundos?.() ?? LEASE_TTL_S)));
    let leaseAte = 0, comLease = false, leasePerdido = false;
    if (deps.adquirirLease) {
      const r = await deps.adquirirLease(execucaoId, ttlS).catch((): ResultadoLease => ({ ok: false, erro: true }));
      if (r.ausente) {
        // HOM-PROD-08 (pendencia da 07D): FALHA FECHADA. Sem a RPC de lease nao ha como provar que esta execucao e a unica
        // dona da rodada, entao NADA e processado (nem conferencia, nem evento, nem liberacao, nem confirmacao automatica).
        deps.log?.({ evento: "recon_sem_lease", motivo: "rpc_ausente", execucaoId });
        return responder(200, { ok: true, ambiente: config.ambiente, pulado: "lease_ausente" });
      } else if (!r.ok) {
        // Outra execucao esta na rodada (ou a RPC falhou): nao processa nada. Nao e erro, e a protecao funcionando.
        deps.log?.({ evento: "recon_pulado", motivo: r.ocupado ? "lease_ocupado" : "lease_indisponivel", execucaoId });
        return responder(200, { ok: true, ambiente: config.ambiente, pulado: r.ocupado ? "lease_ocupado" : "lease_indisponivel" });
      } else {
        comLease = true; leaseAte = Date.now() + ttlS * 1000;
      }
    }
    // Perto de expirar, renova. Se a renovacao falhar, o lease ja e de outro: esta execucao PARA, em vez de seguir
    // trabalhando sem dono. Tambem e a checagem de "ainda sou eu" antes de cada item.
    const aindaDono = async (): Promise<boolean> => {
      if (!comLease || leasePerdido) return !leasePerdido;
      if (Date.now() < leaseAte - LEASE_MARGEM_MS) return true;
      const r = await deps.adquirirLease!(execucaoId, ttlS).catch((): ResultadoLease => ({ ok: false, erro: true }));
      if (r.ok) { leaseAte = Date.now() + ttlS * 1000; return true; }
      leasePerdido = true;
      deps.log?.({ evento: "recon_lease_perdido", execucaoId });
      return false;
    };

    const asaas = criarClienteAsaas({ baseUrl: config.baseUrl, apiKey: config.apiKey, fetch: deps.fetch, log: deps.log, permitirProducao: config.ambiente === "production" });
    const n = { asaas_autenticado: false, vinculadas: 0, qr_recuperados: 0, eventos_aplicados: 0, cursos_conferidos: 0, cursos_com_falha: 0, revisoes_abertas: 0, revisoes_ja_abertas: 0, canceladas_no_asaas: 0, cancelamentos_evitados: 0, protegidos_quarentena: 0, cancelamento_inconclusivo: 0, reservas_liberadas: 0, erros: 0, orfas: 0, tentativas_registradas: 0, auto_confirmadas: 0, auto_aguardando: 0, auto_bloqueadas: 0, auto_para_tentar_de_novo: 0, matriculas_recuperadas: 0, matriculas_para_tentar_de_novo: 0, matriculas_em_revisao: 0, interrompido: null as string | null, reservas_sem_cobranca_liberadas: null as number | null };
    // Sucesso = o item chegou a um desfecho automatico nesta rodada. Resposta inconclusiva do Asaas, erro de RPC e
    // item mandado para revisao contam como FALHA: entram no backoff e, no teto de 24 h, viram revisao propria.
    const anotar = async (pagamentoId: string, ok: boolean, motivo: string | null) => {
      if (!deps.registrarTentativa) return;
      // HOM-PROD-08B: caminho residual (erro depois de consulta externa, divergencia, falha de RPC): nenhuma tentativa e
      // gravada por quem ja perdeu o lease. A checagem fica AQUI, e nao so nos chamadores, para nao depender de cada ramo.
      if (!(await seguirComoDono())) return;
      // HOM-PROD-07C: so conta a tentativa que o banco CONFIRMOU gravar. Falha (a RPC devolve error) nao e contada como
      // registro; o log leva apenas o id interno do pagamento e um codigo fixo, nunca a resposta do banco nem dados pessoais.
      await deps.registrarTentativa(pagamentoId, ok, motivo).then(() => { n.tentativas_registradas++; }).catch(() => {
        n.erros++;
        deps.log?.({ evento: "recon_tentativa_nao_registrada", pagamentoId });
      });
    };
    // HOM-PROD-07C: so conta revisao que o banco CONFIRMOU gravar. 'false' = ja havia uma aberta (nao e gravacao nova);
    // erro de banco conta como erro e nunca como revisao registrada. Nada do detalhe vai para o log.
    const revisar = async (pagId: string | null, asaasId: string | null, tipo: TipoRevisao, detalhe: Record<string, unknown>) => {
      // HOM-PROD-08B: revisao tambem so e aberta por quem ainda e o dono da rodada (ver anotar).
      if (!(await seguirComoDono())) return;
      await deps.abrirRevisao(pagId, asaasId, tipo, detalhe)
        .then((nova) => { if (nova === false) n.revisoes_ja_abertas++; else n.revisoes_abertas++; })
        .catch(() => { n.erros++; deps.log?.({ evento: "recon_revisao_nao_registrada", tipo, pagamentoId: pagId }); });
    };
    // HOM-PROD-07C: depois de qualquer consulta externa, e ANTES de gravar, revisar ou liberar, confirma que esta execucao
    // ainda e a dona da rodada. Se perdeu, marca a interrupcao e o chamador PARA (a rodada atual do outro dono conclui).
    const seguirComoDono = async (): Promise<boolean> => {
      if (await aindaDono()) return true;
      n.interrompido = "lease_perdido";
      return false;
    };
    // HOM-PROD-07B: referencia externa, valor e meio de pagamento enviados ao banco sao os que o PROVEDOR informou. O banco
    // os confere contra o que gravou (divergencia vira 'divergente' + revisao); valores locais nunca encobrem o provedor.
    const aplicar = async (c: CobrancaAsaas, evento: string) => {
      // HOM-PROD-08B: evento financeiro derivado de consulta externa so e aplicado por quem ainda e o dono da rodada.
      if (!(await seguirComoDono())) return null;
      const r = await deps.aplicarEvento({ eventId: `recon:${c.id}:${c.removida ? "DELETED" : c.status}`.slice(0, 120), evento, provedorId: c.id, referenciaExterna: c.referenciaExterna, valorCentavos: c.valorCentavos, statusAsaas: c.status, billingType: c.billingType ?? null }).catch(() => ({ error: true, resultado: undefined }));
      if (r.error) { n.erros++; return null; }
      if (r.resultado && r.resultado !== "duplicado" && r.resultado !== "sem_mudanca") n.eventos_aplicados++;
      return r.resultado ?? null;
    };

    // A) Cobrancas sem id, sem QR ou paradas: recupera pelo identificador externo; nunca cria.
    const linhas = (await deps.listarConferir(10).catch(() => { n.erros++; return [] as LinhaConferir[]; })).slice(0, MAX_POR_EXECUCAO);
    for (const l of linhas) {
      if (!(await aindaDono())) { n.interrompido = "lease_perdido"; break; }
      try {
        if (l.motivo === "sem_id") {
          const achadas = await asaas.listarCobrancasPorReferencia(l.external_reference);
          if (!(await seguirComoDono())) break; // HOM-PROD-07C: a consulta pode ter demorado; so grava quem ainda e dono
          if (achadas.length === 0) { await revisar(l.payment_id, null, "sem_id_no_provedor", { acao: "nenhuma_cobranca_encontrada_nao_cancelar" }); await anotar(l.payment_id, false, "sem_id_no_provedor"); continue; }
          if (achadas.length > 1) { await revisar(l.payment_id, null, "multiplas_no_provedor", { quantidade: achadas.length }); await anotar(l.payment_id, false, "multiplas_no_provedor"); continue; }
          const c = achadas[0];
          const dvAchada = divergenciaDaCobranca(c, { id: c.id, valorCentavos: l.amount_cents, referenciaExterna: l.external_reference });
          if (dvAchada) { await revisar(l.payment_id, c.id, "divergencia_financeira", { campo: dvAchada, acao: "nada_vinculado" }); await anotar(l.payment_id, false, "divergencia_financeira"); continue; }
          const reg = await deps.registrarId(l.payment_id, c.id, null);
          if (reg.error) { n.erros++; await anotar(l.payment_id, false, "registro_falhou"); continue; }
          n.vinculadas++;
          l.provider_payment_id = c.id; l.pix_ready = false; l.motivo = "sem_qr";
        }
        if (l.motivo === "sem_qr" && l.provider_payment_id) {
          const qr = await asaas.obterPixQrCode(l.provider_payment_id);
          if (!(await seguirComoDono())) break; // HOM-PROD-07C: recuperacao de QR so e gravada por quem ainda e dono
          const reg = await deps.registrarId(l.payment_id, l.provider_payment_id, { copiaECola: qr.copiaECola, expiraEm: qr.expiraEm });
          if (reg.error) { n.erros++; await anotar(l.payment_id, false, "registro_qr_falhou"); } else { n.qr_recuperados++; await anotar(l.payment_id, true, null); }
          continue;
        }
        if (l.motivo === "conferir" && l.provider_payment_id) {
          const c = await asaas.obterCobranca(l.provider_payment_id);
          if (!(await seguirComoDono())) break; // HOM-PROD-07C: nenhum evento do passo A e aplicado sem ainda ser o dono
          const dvConferir = divergenciaDaCobranca(c, { id: l.provider_payment_id, valorCentavos: l.amount_cents, referenciaExterna: l.external_reference });
          if (dvConferir) {
            // A evidencia do provedor nao confere com o banco (identidade, valor, referencia ou meio): nada e aplicado,
            // o item vai para revisao e conta como FALHA (backoff), nunca como sucesso.
            await revisar(l.payment_id, c.id, "divergencia_financeira", { campo: dvConferir, status_asaas: c.status, acao: "nada_aplicado" });
            await anotar(l.payment_id, false, "divergencia_financeira");
            continue;
          }
          if (c.removida) { if (l.status !== "cancelado") { const r = await aplicar(c, "PAYMENT_DELETED"); await anotar(l.payment_id, r !== null, r === null ? "aplicar_falhou" : null); } continue; }
          if (c.status === "REFUND_REQUESTED" || c.status === "REFUND_IN_PROGRESS") { const r = await aplicar(c, "PAYMENT_REFUND_IN_PROGRESS"); await anotar(l.payment_id, r !== null, r === null ? "aplicar_falhou" : null); continue; }
          const estado = STATUS_ASAAS_PARA_ESTADO[c.status];
          // Status que nao sabemos traduzir e INCONCLUSIVO: nunca conta como sucesso financeiro.
          if (!estado) { deps.log?.({ evento: "recon_status_desconhecido", status: c.status }); await anotar(l.payment_id, false, "status_desconhecido"); continue; }
          const evento = EVENTO_DO_ESTADO[estado];
          if (estado !== l.status && evento) { const r = await aplicar(c, evento); await anotar(l.payment_id, r !== null, r === null ? "aplicar_falhou" : null); }
          else await anotar(l.payment_id, true, null); // conferido e ja em dia: desfecho conclusivo
        }
      } catch (e) {
        // Timeout e 5xx do Asaas sao inconclusivos: falha para o backoff, nunca sucesso.
        n.erros++;
        await anotar(l.payment_id, false, e instanceof AsaasErro ? e.tipo : "erro");
        deps.log?.({ evento: "recon_item_falhou", pagamentoId: l.payment_id, tipo: e instanceof AsaasErro ? e.tipo : "erro" });
      }
    }

    // Cursos: somente GET por referencia/id, recuperacao do QR e aplicacao do mesmo evento do webhook.
    // Uma falha inconclusiva nunca provoca novo POST, cancelamento ou matricula local por suposicao.
    if (!n.interrompido && deps.listarCursosConferir && deps.registrarCursoId && deps.aplicarCursoEvento) {
      const cursos = (await deps.listarCursosConferir(10).catch(() => { n.erros++; return [] as LinhaConferir[]; })).slice(0, MAX_POR_EXECUCAO);
      // HOM-PROD-08 (pendencia da 07D): os fluxos de cursos seguem a MESMA regra do passo A. Depois de qualquer consulta
      // externa e ANTES de gravar (registrar id/QR, aplicar evento, anotar tentativa), confirma que o lease ainda e nosso;
      // se perdeu, para sem nenhuma escrita (a rodada do novo dono conclui, de forma idempotente).
      for (const c of cursos) {
        if (!(await seguirComoDono())) break;
        let motivo: string | null = null;
        try {
          if (c.motivo === "sem_id") {
            const achadas = await asaas.listarCobrancasPorReferencia(c.external_reference);
            if (!(await seguirComoDono())) break;
            if (achadas.length !== 1) { motivo = achadas.length ? "multiplas_no_provedor" : "sem_id_no_provedor"; }
            else {
              const a = achadas[0];
              if (a.valorCentavos !== c.amount_cents || a.referenciaExterna !== c.external_reference || a.billingType !== "PIX") motivo = "divergencia_financeira";
              else {
                const reg = await deps.registrarCursoId(c.payment_id, a.id, null);
                if (reg.error) motivo = "registro_falhou";
                else { c.provider_payment_id = a.id; c.motivo = "sem_qr"; n.vinculadas++; }
              }
            }
          }
          if (!motivo && c.motivo === "sem_qr" && c.provider_payment_id) {
            const qr = await asaas.obterPixQrCode(c.provider_payment_id);
            if (!(await seguirComoDono())) break;
            const reg = await deps.registrarCursoId(c.payment_id, c.provider_payment_id, { copiaECola: qr.copiaECola, expiraEm: qr.expiraEm });
            if (reg.error) motivo = "registro_qr_falhou"; else n.qr_recuperados++;
          } else if (!motivo && c.motivo === "conferir" && c.provider_payment_id) {
            const a = await asaas.obterCobranca(c.provider_payment_id);
            if (!(await seguirComoDono())) break;
            if (a.id !== c.provider_payment_id || a.valorCentavos !== c.amount_cents || a.referenciaExterna !== c.external_reference || a.billingType !== "PIX") motivo = "divergencia_financeira";
            else {
              const estado = STATUS_ASAAS_PARA_ESTADO[a.status];
              const evento = estado ? EVENTO_DO_ESTADO[estado] : undefined;
              if (evento && estado !== c.status) {
                const r = await deps.aplicarCursoEvento({ eventId: `recon:course:${a.id}:${a.status}`.slice(0, 120), evento, provedorId: a.id, referenciaExterna: a.referenciaExterna, valorCentavos: a.valorCentavos, statusAsaas: a.status });
                if (r.error) motivo = "evento_falhou"; else n.eventos_aplicados++;
              }
            }
          }
        } catch (e) { motivo = e instanceof AsaasErro ? e.tipo : "erro"; }
        // Sem lease, nem a anotacao de tentativa e gravada.
        if (!(await seguirComoDono())) break;
        if (motivo) { n.cursos_com_falha++; n.erros++; }
        else n.cursos_conferidos++;
        if (deps.anotarCurso) await deps.anotarCurso(c.payment_id, !motivo, motivo).catch(() => { n.erros++; });
      }
    }

    // HOM-PROD-08: recuperacao idempotente da liberacao automatica (atendimentos) e da matricula automatica (cursos).
    // Regras: (1) so roda COM lease em maos e enquanto ele for nosso (nunca em modo "sem lease"); (2) nao fala com o Asaas
    // e nao altera dinheiro: cada RPC revalida tudo no banco; (3) com a chave desligada o banco devolve lista vazia ou
    // 'desligado' e nada e gravado; (4) resultado desconhecido nunca vira sucesso (rpc.ts lanca); (5) falha de um item nao
    // derruba os demais nem a execucao.
    if (comLease && !n.interrompido && deps.listarAutoConfirmar && deps.autoConfirmar) {
      const ids = (await deps.listarAutoConfirmar(MAX_RECUPERACAO).catch(() => { n.erros++; return [] as string[]; })).slice(0, MAX_RECUPERACAO);
      for (const id of ids) {
        if (!(await seguirComoDono())) break;
        try {
          const r = await deps.autoConfirmar(id);
          if (r === "confirmado" || r === "ja_confirmado") n.auto_confirmadas++;
          else if (r === "aguardando_pagamento") n.auto_aguardando++;
          else if (r === "bloqueado") n.auto_bloqueadas++;
          else if (r === "tentar_novamente") n.auto_para_tentar_de_novo++;
        } catch { n.erros++; deps.log?.({ evento: "recon_auto_confirmacao_falhou", pagamentoId: id }); }
      }
    }
    if (comLease && !n.interrompido && deps.listarMatriculasPendentes && deps.retentarMatricula) {
      const ids = (await deps.listarMatriculasPendentes(MAX_RECUPERACAO).catch(() => { n.erros++; return [] as string[]; })).slice(0, MAX_RECUPERACAO);
      for (const id of ids) {
        if (!(await seguirComoDono())) break;
        try {
          const r = await deps.retentarMatricula(id);
          if (r === "matriculada" || r === "ja_matriculada") n.matriculas_recuperadas++;
          else if (r === "tentar_novamente") n.matriculas_para_tentar_de_novo++;
          else if (r === "revisao" || r === "pagamento_tardio") n.matriculas_em_revisao++;
        } catch { n.erros++; deps.log?.({ evento: "recon_matricula_falhou", pagamentoId: id }); }
      }
    }

    // B) Reservas vencidas e nao pagas (HOM-PROD-07: protecao contra cancelamento indevido).
    // O vencimento da reserva NAO prova que o Pix nao foi pago. Regras, em ordem, para cada cobranca ainda viva:
    //   1. so entra quem venceu ha mais que a carencia (CARENCIA_EXPIRACAO_MS);
    //   2. a cobranca REAL e consultada de novo imediatamente antes de cancelar;
    //   3. resposta inconclusiva (timeout, 5xx, 404, status desconhecido) ou divergente de identidade/valor/referencia:
    //      NADA e cancelado nem liberado, o item vira revisao do Owner (ausencia nao e prova);
    //   4. status de dinheiro (recebido, confirmado, em analise, estorno, contestacao) aplica o estado REAL pela mesma
    //      funcao do webhook e PARA: nunca cancela, nunca libera;
    //   5. so PENDING/OVERDUE e nao removida pode ser cancelada;
    //   6. depois do cancelamento a cobranca e consultada de novo; se nao aparece removida, aplica o estado real e para;
    //   7. o horario so e liberado quando o banco ja a tem como cancelada (a liberacao ainda recusa se houver outra cobranca
    //      aberta ou pagamento recebido). Uma consulta nao elimina a janela entre GET e DELETE: o que fecha a janela e o
    //      Asaas recusar excluir cobranca paga (tratado abaixo) e o banco tratar RECEIVED apos cancelamento como divergencia.
    const ate = new Date(deps.agora().getTime() - CARENCIA_EXPIRACAO_MS);
    const expirados = n.interrompido ? [] : (await deps.listarExpirados(ate).catch(() => { n.erros++; return [] as Expirado[]; })).slice(0, MAX_POR_EXECUCAO);
    for (const x of expirados) {
      if (!(await aindaDono())) { n.interrompido = "lease_perdido"; break; }
      try {
        if (x.status !== "cancelado") {
          if (!x.provider_payment_id) { await revisar(x.payment_id, null, "hold_expirado_sem_id", { acao: "horario_mantido_ate_revisao" }); continue; }
          const idCobranca = x.provider_payment_id;
          const esperado: EsperadoCobranca = { id: idCobranca, valorCentavos: x.amount_cents, referenciaExterna: x.external_reference };
          // Aplica o estado real (se traduzivel e diferente do banco) pela mesma funcao do webhook. Nunca cancela nem libera.
          // HOM-PROD-07C: QUALQUER resposta aplicada aqui precisa ter sido validada antes (identidade, referencia, valor e meio
          // via divergenciaDaCobranca) por quem chama; cobranca removida nunca vira evento de status (so PAYMENT_DELETED, nos
          // caminhos proprios), e status que nao sabemos traduzir nao e aplicado.
          const aplicarReal = async (c: CobrancaAsaas) => {
            if (c.removida) return null;
            if (c.status === "REFUND_REQUESTED" || c.status === "REFUND_IN_PROGRESS") return await aplicar(c, "PAYMENT_REFUND_IN_PROGRESS");
            const estado = STATUS_ASAAS_PARA_ESTADO[c.status];
            const evento = estado ? EVENTO_DO_ESTADO[estado] : undefined;
            if (evento && estado !== x.status) return await aplicar(c, evento);
            return null;
          };

          // 2) consulta previa da cobranca real
          let antes: CobrancaAsaas;
          try { antes = await asaas.obterCobranca(idCobranca); }
          catch (e) {
            if (!(await seguirComoDono())) break;
            n.cancelamentos_evitados++;
            await revisar(x.payment_id, idCobranca, "falha_cancelamento_hold", { etapa: "consulta_previa", tipo: e instanceof AsaasErro ? e.tipo : "erro", acao: "nada_cancelado_nem_liberado" });
            continue;
          }
          // HOM-PROD-07C: a consulta pode ter demorado; so segue (aplica, revisa, cancela) quem ainda e dono da rodada
          if (!(await seguirComoDono())) break;
          // 3) identidade, valor, referencia e meio de pagamento da resposta REAL precisam bater com o banco
          const dvAntes = divergenciaDaCobranca(antes, esperado, true);
          if (dvAntes) {
            n.cancelamentos_evitados++;
            await revisar(x.payment_id, idCobranca, "divergencia_financeira", { etapa: "consulta_previa", campo: dvAntes, acao: "nada_cancelado_nem_liberado" });
            continue;
          }

          if (antes.removida) {
            // Ja removida no Asaas (por exemplo, por outra via): so alinha o banco; o fluxo segue para a liberacao.
            if ((await aplicar(antes, "PAYMENT_DELETED")) === null) { n.cancelamentos_evitados++; continue; }
          } else {
            // 4) qualquer coisa que nao seja PENDING/OVERDUE e dinheiro, analise, estorno, contestacao ou desconhecido.
            if (antes.status !== "PENDING" && antes.status !== "OVERDUE") {
              n.cancelamentos_evitados++;
              await aplicarReal(antes);
              if (!STATUS_ASAAS_PARA_ESTADO[antes.status] && antes.status !== "REFUND_REQUESTED" && antes.status !== "REFUND_IN_PROGRESS") {
                await revisar(x.payment_id, idCobranca, "falha_cancelamento_hold", { etapa: "consulta_previa", motivo: "status_desconhecido", acao: "nada_cancelado_nem_liberado" });
              }
              continue;
            }
            // Acao externa irreversivel: so segue se esta execucao ainda e a dona da rodada (renova o lease perto de expirar).
            if (!(await aindaDono())) { n.interrompido = "lease_perdido"; break; }
            // 4b) FIN-PROD-10C: ultima verificacao no banco, sob trava da linha do pagamento, logo antes do DELETE externo. Uma
            // quarentena aberta (ou pagamento mantido) depois da listagem ou durante a consulta ao Asaas e respeitada aqui.
            // FALHA FECHADA (10D): dependencia ausente, erro ou resposta inconclusiva = nenhum DELETE.
            // FIN-PROD-11A: `ate` (agora - carencia) e SO o corte de elegibilidade. O marcador nasce e vence pelo relogio do banco; cada
            // tentativa tem id proprio e so ela e finalizada.
            const tentativa = crypto.randomUUID();
            const guarda = typeof deps.guardarCancelamento === "function"
              ? await deps.guardarCancelamento(x.payment_id, tentativa, ate).catch(() => "erro")
              : "erro";
            if (guarda !== "liberado") {
              n.cancelamentos_evitados++;
              if (guarda === "em_quarentena_financeira") n.protegidos_quarentena++;
              else if (guarda === "erro") n.erros++;
              continue;
            }
            // Marcador de cancelamento em andamento gravado: dai em diante TODA saida resolve o marcador (finalizar). Se esta
            // execucao morrer antes, o marcador expira e vale como 'inconclusivo' (reserva mantida, quarentena com aviso).
            // Devolve true so quando o banco confirmou ter resolvido ESTE marcador. false/erro = erro contado e, no caso de
            // "concluido", nada e aplicado nem liberado (a proxima rodada ou o webhook concluem de forma idempotente).
            const finalizar = async (resultado: "concluido" | "recusado" | "inconclusivo"): Promise<boolean> => {
              try { if (await deps.concluirCancelamento(x.payment_id, tentativa, resultado) === true) return true; }
              catch { /* contado abaixo */ }
              n.erros++; return false;
            };
            // Revalida o lease DEPOIS de gravar o marcador e ANTES do DELETE. Se perdeu, nada foi enviado: o marcador vira "recusado"
            // (certeza de que nao houve DELETE) e a rodada para.
            if (!(await seguirComoDono())) { await finalizar("recusado"); break; }
            // 5) cancelamento
            try {
              await asaas.cancelarCobranca(idCobranca);
              n.canceladas_no_asaas++;
            } catch (e) {
              // Exclusao recusada: a cobranca pode ter sido paga entre a consulta e o DELETE. Confere o status real; NUNCA libera.
              // HOM-PROD-07C: essa nova resposta tem a MESMA exigencia da consulta previa. Antes de aplicar qualquer evento ela
              // precisa (1) chegar enquanto esta execucao ainda e a dona da rodada, (2) ser conclusiva e (3) bater por inteiro
              // com o banco: identidade, referencia externa, valor, meio de pagamento (obrigatorio na resposta), status
              // traduzivel e estado de remocao. Inconclusiva, divergente ou removida: NADA e aplicado, a reserva e mantida
              // e a revisao e registrada (a remocao e concluida, de forma idempotente, pela proxima rodada ou pelo webhook).
              const c = await asaas.obterCobranca(idCobranca).catch(() => null);
              if (!(await seguirComoDono())) { await finalizar("inconclusivo"); break; }
              n.cancelamentos_evitados++;
              const tipoErro = e instanceof AsaasErro ? e.tipo : "erro";
              if (!c) {
                await finalizar("inconclusivo");
                await revisar(x.payment_id, idCobranca, "falha_cancelamento_hold", { etapa: "cancelamento", tipo: tipoErro, status_asaas: null, reconsulta: "inconclusiva", acao: "nada_aplicado_nem_liberado" });
                continue;
              }
              const dvRecusa = divergenciaDaCobranca(c, esperado, true);
              if (dvRecusa) {
                await finalizar("inconclusivo");
                await revisar(x.payment_id, idCobranca, "divergencia_financeira", { etapa: "cancelamento_recusado", campo: dvRecusa, acao: "nada_aplicado_nem_liberado" });
                continue;
              }
              // Resposta conclusiva e coerente: removida = concluido; viva = o DELETE foi recusado e nada foi cancelado.
              const resolvido = await finalizar(c.removida ? "concluido" : "recusado");
              const traduzivel = c.status === "REFUND_REQUESTED" || c.status === "REFUND_IN_PROGRESS" || Boolean(STATUS_ASAAS_PARA_ESTADO[c.status]);
              if (resolvido && !c.removida && traduzivel) await aplicarReal(c);
              await revisar(x.payment_id, idCobranca, "falha_cancelamento_hold", { etapa: "cancelamento", tipo: tipoErro, status_asaas: c.status, removida: c.removida === true, acao: c.removida ? "nada_aplicado_nem_liberado_proxima_rodada_conclui" : traduzivel ? "estado_real_aplicado_nada_liberado" : "nada_aplicado_nem_liberado" });
              continue;
            }
            // 6) confirmacao pos-cancelamento. HTTP 200 do DELETE NAO e prova suficiente do estado financeiro: o horario so
            // e liberado com a RESPOSTA REAL do provedor mostrando a MESMA cobranca removida. Nunca se fabrica resposta.
            const depois = await asaas.obterCobranca(idCobranca).catch(() => null);
            // HOM-PROD-07C: a resposta chegou depois de tempo de rede; antes de gravar, revisar ou liberar, confirma que o lease segue nosso.
            if (!(await seguirComoDono())) { await finalizar("inconclusivo"); break; }
            if (!depois) {
              await finalizar("inconclusivo");
              // DELETE aceito, mas a consulta posterior falhou: nao presume remocao, nao aplica, nao libera. O banco segue
              // como estava; a proxima rodada (ou o webhook PAYMENT_DELETED do Asaas) conclui de forma idempotente.
              n.cancelamento_inconclusivo++;
              await revisar(x.payment_id, idCobranca, "falha_cancelamento_hold", { etapa: "pos_cancelamento", motivo: "consulta_posterior_inconclusiva", delete_aceito: true, acao: "horario_mantido_ate_confirmacao_do_provedor" });
              continue;
            }
            const dvDepois = divergenciaDaCobranca(depois, esperado, true);
            if (dvDepois) {
              n.cancelamentos_evitados++;
              await finalizar("inconclusivo");
              await revisar(x.payment_id, idCobranca, "divergencia_financeira", { etapa: "pos_cancelamento", campo: dvDepois, acao: "nada_aplicado_nem_liberado" });
              continue;
            }
            if (!depois.removida) {
              await finalizar("inconclusivo");
              await aplicarReal(depois);
              await revisar(x.payment_id, idCobranca, "falha_cancelamento_hold", { etapa: "pos_cancelamento", motivo: "nao_aparece_removida", status_asaas: depois.status });
              continue;
            }
            // Provedor mostrou a MESMA cobranca removida: o marcador e concluido ANTES de aplicar e liberar.
            if (!(await finalizar("concluido"))) { n.cancelamentos_evitados++; continue; }
            if ((await aplicar(depois, "PAYMENT_DELETED")) === null) { n.cancelamentos_evitados++; continue; }
          }
        }
        // 7) liberacao (a funcao do banco ainda recusa se houver outra cobranca aberta ou pagamento recebido)
        // HOM-PROD-07C: tambem a liberacao de reserva ja cancelada (sem consulta externa) so acontece sob o lease desta execucao.
        if (!(await seguirComoDono())) break;
        const r = await deps.liberarReserva(x.payment_id, ate);
        if (r === "liberada") n.reservas_liberadas++;
        else if (r === "outra_cobranca_aberta" || r === "solicitacao_ja_tratada" || r === "cancelamento_em_andamento") deps.log?.({ evento: "recon_liberacao_nao_necessaria", motivo: r });
        else await revisar(x.payment_id, x.provider_payment_id, "liberacao_bloqueada", { motivo: r });
      } catch { n.erros++; }
    }

    // C) Cobrancas orfas: existem no Asaas com a nossa referencia e o banco nao as conhece. So registra; nao mexe.
    if (!n.interrompido) try {
      const desde = new Date(deps.agora().getTime() - 2 * 24 * 3600 * 1000).toISOString().slice(0, 10);
      let offset = 0; const vistas: Array<{ id: string; ref: string | null }> = [];
      for (let p = 0; p < PAGINAS_ORFAS; p++) {
        const pagina = await asaas.listarCobrancasDesde(desde, offset);
        // Esta flag só existe depois de uma resposta 200 autenticada e estruturalmente
        // válida do Asaas. `erros: 0`, sozinho, não comprova conectividade.
        n.asaas_autenticado = true;
        vistas.push(...pagina.itens.filter((i) => i.ref?.startsWith(PREFIXO_REFERENCIA)));
        if (!pagina.temMais) break;
        offset += 100;
      }
      // HOM-PROD-07C: depois das consultas paginadas, so registra revisao quem ainda e dono da rodada.
      if (vistas.length > 0 && await seguirComoDono()) {
        for (const o of await deps.desconhecidas(vistas)) { n.orfas++; await revisar(null, o.id, "orfa_no_provedor", { referencia_conhecida: Boolean(o.ref) }); }
      }
    } catch { n.erros++; }

    // D) Reservas sem NENHUMA cobranca, vencido o prazo de retencao. A propria funcao e inerte com as cobrancas
    // globais desligadas e ignora pedido com qualquer cobranca, em_contato, legado e politica alterada depois.
    if (deps.varrerReservasSemCobranca && !n.interrompido && await aindaDono()) {
      await deps.varrerReservasSemCobranca()
        .then((q) => { n.reservas_sem_cobranca_liberadas = q; })
        .catch(() => { n.erros++; });
    }

    // Solta o lease ao final, inclusive quando a execucao parou no meio. Se ja e de outro, pay_reconcile_end recusa
    // sozinho (so o dono solta), entao nunca liberamos a rodada alheia. Falhar aqui nao derruba a resposta: o lease
    // expira pelo prazo.
    if (comLease && !leasePerdido && deps.encerrarLease) {
      await deps.encerrarLease(execucaoId).catch(() => { deps.log?.({ evento: "recon_lease_nao_solto", execucaoId }); });
    }
    return responder(200, { ok: true, ambiente: config.ambiente, execucao: execucaoId, com_lease: comLease, ...n });
  };
}
