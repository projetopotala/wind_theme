# HOM-PROD-07 | Elegibilidade de pagamento recebido e proteção do cancelamento por expiração

**Status: PR Draft. Migration NÃO aplicada em produção. Nada publicado.** Depende de aprovação do Owner (política comercial abaixo) e de autorização expressa para aplicar a migration e publicar a Edge Function.

## 1. Problema

Duas falhas independentes, ambas só aparecem quando o Asaas reconhece um Pix **depois** do vencimento da reserva (`hold_expires_at`):

1. **Regra de elegibilidade (banco).** Em `pay_apply_webhook_event`, o recebimento só era `elegivel` se `pay.hold_expires_at >= now()`. Como `now()` é o instante de **processamento**, um webhook atrasado, ou um Pix pago a tempo mas reconhecido tarde, virava `pagamento_tardio` e abria revisão `pago_sem_atendimento`, mesmo com o horário ainda reservado ao mesmo cliente. O cliente pagou e não era atendido pela regra.
2. **Passo B do reconciliador (Edge Function).** Para reserva vencida e não paga, cancelava a cobrança no Asaas sem reconsultá-la. Um Pix pago e ainda não reconhecido seria cancelado.

Nada disso foi provado como causa do pagamento real do piloto estar `PENDING` no Asaas (ver HOM-PROD-06B): lá a cobrança simplesmente ainda não foi reconhecida pelo Asaas. Esta mudança evita que, quando for reconhecida, o cliente seja punido.

## 2. Regra nova (proposta, a aprovar)

Um pagamento `RECEIVED` é **elegível** quando, no instante do processamento, **todas** valem (função `pay_evaluate_eligibility`):

- o pagamento existe, não está em revisão financeira e valor, referência externa e meio (Pix) já foram validados pela máquina de estados (divergência vira `divergente`, nunca elegível);
- a solicitação existe e está em `recebida`, `em_contato` ou `encerrada` (não cancelada);
- o horário existe, está `held` ou `booked`, **pertence ao mesmo pedido** (`held_by_request_id`), é da mesma oferta (pedido, horário e pagamento) e do mesmo profissional quando o pedido tem profissional definido;
- o atendimento ainda pode ocorrer (`ends_at > agora`);
- não há estorno, contestação ou revisão.

A base fica gravada: `no_prazo` (horário confirmado ou dentro de `hold_expires_at`) ou `apos_prazo_reserva_mantida` (processado depois do prazo, mas o horário continua do mesmo cliente). Nesse segundo caso abre-se a revisão informativa `pago_apos_prazo_reserva_mantida` para o Owner.

**Política comercial a aprovar:** honrar o pagamento recebido após o prazo quando o horário ainda é do mesmo cliente, com auditoria. Se o Owner preferir prazo-limite máximo de tolerância, é um parâmetro a acrescentar em `pay_evaluate_eligibility`.

**Nunca:** reservar de novo horário liberado; tirar horário de outro cliente; confirmar atendimento cancelado ou passado. Nesses casos o resultado segue `pagamento_tardio` com revisão financeira.

### Quatro instantes distintos

| Instante | Onde fica | Observação |
|---|---|---|
| Pagamento efetivo (banco) | não registrado | O Asaas só informa datas sem hora (`paymentDate`, `confirmedDate`, `creditDate`). Nada é inventado. |
| Evento do Asaas | `provider_event_at` | `dateCreated` do webhook, interpretado em `America/Sao_Paulo`; nulo se ausente ou inválido (reconciliador não envia). |
| Processamento | `eligibility_decided_at` | `now()` no momento da decisão. |
| Expiração da reserva | `hold_expires_at` | Já existente. |

## 3. Reavaliação oficial (pagamento já `recebido` + `pagamento_tardio` pela regra antiga)

`pay_reevaluate_eligibility(pagamento, ator, justificativa)` (service_role) e `admin_pay_reevaluate_eligibility(pagamento, justificativa)` (somente Owner ativo).

- Só age em `status='recebido'` e `reservation_outcome='pagamento_tardio'`; qualquer outro estado devolve `nao_aplicavel` com o motivo.
- Justificativa obrigatória (até 200 caracteres).
- Reaplica o mesmo avaliador. Se o horário não é mais do mesmo pedido, devolve `mantido` e **não muda nada**, nem reserva de novo.
- Se elegível: marca `elegivel` com base `reavaliado_reserva_mantida`, grava linha de auditoria já resolvida `reavaliacao_elegibilidade` (ator, instantes, justificativa) e resolve a revisão `pago_sem_atendimento` aberta.
- Não cria evento, não apaga evento, não altera status financeiro, não contorna idempotência. Idempotente (segunda chamada: `nao_aplicavel/ja_elegivel`).

**Pagamento do piloto:** se o Asaas reportar `RECEIVED` **antes** da migration ser aplicada, a regra antiga o marcará `pagamento_tardio`; depois da aprovação aplica-se a migration e o Owner executa a reavaliação com justificativa. Se a migration for aplicada **antes** do evento, ele já nasce `elegivel`.

## 4. Proteção do passo B do reconciliador

Arquivos: `supabase/functions/reconcile-appointment-payments/handler.ts` e `index.ts` (sem migration adicional; as duas RPCs já aceitam `p_now`).

1. **Carência de 15 min** (`CARENCIA_EXPIRACAO_MS`): só trata reserva vencida há mais que isso.
2. **Consulta prévia obrigatória** da cobrança real antes de qualquer cancelamento.
3. **Inconclusivo** (timeout, 5xx, 404, status desconhecido): não cancela, não libera, abre revisão `falha_cancelamento_hold` (etapa `consulta_previa`). Ausência não é prova.
4. **Identidade, valor e referência** divergentes: não cancela, revisão `divergencia_financeira`.
5. **Dinheiro, análise, estorno, contestação** (recebido, confirmado, em análise, estorno, contestação): aplica o estado real pela mesma função do webhook e **para**. Nunca cancela nem libera.
6. **Só `PENDING`/`OVERDUE` não removida** pode ser cancelada.
7. **Pós-cancelamento:** reconsulta; se não aparece removida, aplica o estado real, abre revisão e não libera.
8. **Já removida no Asaas:** alinha o banco (`PAYMENT_DELETED`) sem chamar DELETE.
9. Só `GET` e `DELETE` ao Asaas, nunca `POST/PUT/PATCH`. O cron continua desligado.

**Concorrência.** Uma consulta não elimina a janela entre GET e DELETE. O que a fecha: (a) o Asaas recusa excluir cobrança paga (tratado: reconsulta, aplica estado real, revisão, não libera); (b) o banco serializa o webhook com a liberação (trava a linha do pedido) e `RECEIVED` após cancelamento vira `divergente` + revisão `divergencia_financeira`, nunca é ignorado em silêncio; (c) a liberação do horário é recusada enquanto houver outra cobrança aberta ou pagamento recebido.

## 5. Testes

- `tests/potala/pay-hom-prod07-elegibilidade-banco.test.mjs` (26): no prazo; webhook atrasado; reserva vencida há horas; booked; horário liberado; horário de terceiro; atendimento cancelado; horário passado; oferta e profissional divergentes; valor, referência e meio divergentes; estorno e contestação; duplicado; reprocessamento; fora de ordem; confirmado antes de recebido; cancelamento versus pagamento; reavaliação (promove, mantém, restrições, idempotência); privilégios e Owner; RLS; parser de horário; escopo da migration; rollback executado de verdade.
- `tests/potala/pay02-reconciliador.test.mjs`: 2 testes ajustados (modelam a consulta prévia) e 12 novos para o passo B.
- `tests/potala/pay01-pagamentos-banco.test.mjs`: 1 teste que codificava a regra defeituosa foi atualizado.
- Mutações verificadas: remover checagem de terceiro, de horário passado, o handler original, a barreira PENDING/OVERDUE e a conferência de identidade, cada uma derruba testes.
- Suíte completa do portal: 3222 testes, 3221 passam. A única falha (`blog-b1-conteudo`, benchmark de desempenho do PGlite) é **pré-existente**: falha igual na `main` pura (15/16) e não toca pagamentos.

## 6. Migration, backup e rollback

Migration: `supabase/migrations/202612070003_hom_prod07_elegibilidade_pagamento_recebido.sql` (uma transação).
Rollback: `supabase/rollbacks/202612070003_rollback_hom_prod07_elegibilidade_pagamento_recebido.sql`.

O que a migration faz: 3 colunas de auditoria em `appointment_payments`; amplia o CHECK de tipos do log; cria `pay_parse_provider_time`, `pay_evaluate_eligibility`, `pay_reevaluate_eligibility`, `admin_pay_reevaluate_eligibility`; `CREATE OR REPLACE pay_apply_webhook_event` (mesma assinatura e ACL, só a decisão do `recebido` muda). Não toca preço, travas (`charges_enabled`, `pilot_only`), cron, política nem dados financeiros existentes.

**Antes de aplicar (somente com autorização):**
1. Backup das definições atuais (`pg_get_functiondef` de `pay_apply_webhook_event` e do CHECK `pay_reconciliation_log_kind_check`) e cópia das linhas de `appointment_payments`/`pay_reconciliation_log` do piloto, sem segredos, em pasta local fora do repositório.
2. Confirmar `charges_enabled=false`, `pilot_only=true`, cron financeiro inativo.
3. Aplicar em uma transação, sem `db push`, sem `migration repair`, sem Docker.
4. Conferir: funções criadas, ACL (somente service_role; `admin_pay_reevaluate_eligibility` para authenticated com checagem de Owner), definição de `pay_apply_webhook_event`.

**Rollback:** recusa-se a rodar se existirem linhas de auditoria `pago_apos_prazo_reserva_mantida` ou `reavaliacao_elegibilidade` (evita perder trilha); restaura o texto original de `pay_apply_webhook_event` (PAY-01), remove as 4 funções e restaura o CHECK anterior. As 3 colunas ficam (inofensivas, preservam auditoria).

## 7. Riscos remanescentes

- Política de honrar pagamento fora do prazo é decisão comercial do Owner.
- Hora do evento do Asaas é interpretada como horário de Brasília (evidência empírica, não documentada); só é usada como informação de auditoria, nunca para decidir elegibilidade.
- A Edge Function do reconciliador precisa ser publicada separadamente (`functions deploy --use-api`) e só com autorização; o cron segue desligado.
- A janela GET→DELETE não zera por completo; está coberta pelas camadas da seção 4.
- Origem do dinheiro do Pix do piloto continua desconhecida (Asaas reporta `PENDING`). Depende do comprovante bancário do Owner.

## 8. Confirmação automática após pagamento (somente avaliação, NÃO implementada)

Situação atual (lida das migrations; a definição em produção não foi reconferida nesta etapa): `confirm_appointment_request_reservation_core` exige `auth.uid()` de administrador do portal (`is_portal_admin()`), versão esperada do pedido, chave de idempotência e o payload da agenda (profissional, sala, horário). O gatilho `appointment_requests_pay_guard_confirm` impede confirmar sem pagamento quando a oferta exige pré-pagamento (`pay_prepayment_gate` só libera `recebido` + `elegivel`). A sala online só abre depois da confirmação.

Opções:
- **A. Manter confirmação humana** (recomendada agora): a elegibilidade apenas destrava a confirmação pelo Owner/profissional. Menor risco; acrescentar apenas visibilidade "pago, aguardando confirmação".
- **B. Confirmação automática por função de serviço:** exige refatorar o `_core` para aceitar um ator de sistema com auditoria própria (hoje falha com `42501` sem usuário). Toca agenda, vínculo de cliente e sala; risco alto; só com aprovação específica.
- **C. Semiautomática:** webhook cria aviso/pendência ao Owner e a confirmação é um clique. Intermediária.

Só deve existir confirmação automática se: pagamento `recebido`+`elegivel`, horário ainda do mesmo pedido, futuro, pedido não cancelado, sem estorno/contestação/revisão; nunca para horário passado ou cancelado.
