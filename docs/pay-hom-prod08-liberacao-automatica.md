# HOM-PROD-08 — Liberação automática após pagamento

Estado: **Draft**. Nada aqui foi aplicado em produção: migration não aplicada, Edge Functions não publicadas, chave da
liberação automática **desligada**, cobranças gerais **bloqueadas** (`charges_enabled=false`, `pilot_only=true`), cron **inativo**.

## 1. O que muda para o cliente e para o Owner

O cliente paga o Pix de um atendimento ou curso e, quando **todas** as condições abaixo valem, recebe o acesso sozinho.
O Owner não confirma mais cada pagamento legítimo; só trata o que cai em revisão.

Pix **agendado** no banco **não é** pagamento recebido: o Asaas segue `PENDING`, nenhum evento de recebimento chega e nada é
liberado. O Meu Potala continua em "Aguardando pagamento" (com aviso de que o agendamento ainda não foi efetivado).

## 2. Arquitetura (tudo reaproveitado)

| Peça | Papel |
|------|-------|
| Webhook Asaas (`asaas-appointment-webhook`) | Aplica o evento (`pay_apply_webhook_event`) e, **só depois de aplicado e só para atendimento**, chama `pay_auto_confirm_by_provider`. Falha dessa chamada nunca derruba o webhook. |
| `pay_evaluate_eligibility` / `pay_prepayment_gate` | Mesmas regras financeiras da HOM-PROD-07: recebido + elegível, valor/referência, horário futuro, sem estorno/contestação. |
| `confirm_appointment_request_reservation` (wrapper) → `_core` | A mesma confirmação que o Owner usa. Nada de agenda/sala/vínculo foi reimplementado. |
| `pay_auto_confirm_reservation(payment_id)` | Confirmação automática atômica, idempotente e auditada. Só `service_role`. |
| `pay_auto_confirm_settings.enabled` | **Chave própria**, nasce `false`. Com ela desligada nenhuma confirmação automática acontece, em nenhum caminho. |
| `pay_auto_confirmations` | Estado por pagamento (`pendente`, `confirmado`, `ja_reservado`, `bloqueado`) e contagem de tentativas. |
| Reconciliador (`reconcile-appointment-payments`) | Passadas de recuperação idempotentes (confirmação automática e matrícula pendentes). Continua sem cron. |
| `my_appointment_release_state(request_id)` | Estado de liberação mostrado no Meu Potala. |

### Ator de sistema (não é o Owner)

A confirmação automática grava `reservation_confirmed_by = null` e auditoria própria
(`appointment.auto_confirm_after_payment`, ator "Confirmação automática (pagamento recebido)"). Não existe conta administrativa
nova nem se usa a identidade do Owner. O núcleo reconhece o ator de sistema por um marcador **por transação**
(`pay_auto_confirm_ctx(txid, request_id)`, escrito só pela função `security definer` e apagado ao final), inforjável por
`authenticated`/`anon` (sem `auth.uid()` e sem linha de marcador da transação corrente, a confirmação não passa).

## 3. Fluxo de atendimentos

1. Cliente reserva o horário (prende o slot) e gera o Pix (fluxo existente, piloto).
2. Webhook `PAYMENT_RECEIVED` → evento aplicado → pagamento `recebido` + `elegivel`.
3. Webhook chama `pay_auto_confirm_by_provider` → `pay_auto_confirm_reservation`:
   - exige pagamento recebido e elegível; mesmo cliente, oferta e profissional do pedido; horário ainda preso ao pedido, futuro;
   - sem estorno, contestação, divergência ou revisão aberta; valor positivo em BRL;
   - toma travas na ordem **pagamento → cadastro do cliente → op_meta → pedido → horário** (a mesma ordem da confirmação manual);
   - chama a confirmação existente; cria a agenda, atualiza sala/agenda, encerra o pedido e grava auditoria;
   - resultado: `confirmado` | `ja_confirmado` | `aguardando_pagamento` | `bloqueado` | `tentar_novamente` | `desligado` | `inexistente`.
4. Falha transitória (travas, serialização, tempo): até 5 tentativas com recuo; depois `bloqueado` e uma revisão do tipo
   `confirmacao_automatica_bloqueada` para o Owner. O reconciliador retoma as pendentes (`pay_auto_confirm_candidates`).
5. Sala online: continua só dentro da janela já existente (15 min antes do início até 30 min após o fim previsto).

Casos que **nunca** confirmam sozinhos: pagamento tardio, horário liberado/iniciado/de terceiro, estorno, contestação,
divergência, cliente ou oferta divergentes, pagamento ainda não recebido. Esses ficam para decisão do Owner (política HOM-PROD-07).

## 4. Fluxo de cursos

`course_pix_apply_event` já matriculava automaticamente; foi verificado e homologado de ponta a ponta com dados sintéticos
(pagamento recebido → matrícula → acesso). Acrescentado apenas o que faltava:

- se a matrícula automática falha, o pagamento não se perde: `enrollment_outcome = 'matricula_pendente'`;
- `course_pix_pending_enrollments(limite)` lista essas pendências e `course_pix_retry_enrollment(payment_id)` as retoma de forma
  idempotente (`matriculada`, `ja_matriculada`, `tentar_novamente`, `revisao`, `pagamento_tardio`, `nao_aplicavel`, `inexistente`);
- o reconciliador chama a retomada só com lease e sem escrever depois de perder o lease.

## 5. Meu Potala

Estados: Aguardando pagamento · Pagamento recebido · Processando confirmação · Atendimento confirmado · Matrícula confirmada ·
Acesso disponível · Pagamento em revisão. Pix agendado nunca aparece como recebido. Sem recibo nem pedido manual para o cliente.

## 6. Segurança e reconciliação

- Funções de serviço só para `service_role`; `anon`/`authenticated` sem `execute`.
- Reconciliador: lease obrigatório (**fail-closed**: sem a RPC de lease não roda), sem escrita após perda de lease nos fluxos de
  cursos, validação estrita do retorno de cada RPC (tipos, listas de UUID, resultados fechados), mensagens de erro do banco nunca
  propagadas.
- Webhook: a chamada de confirmação fica num único ponto, depois do evento aplicado, e não afeta o status HTTP devolvido ao Asaas.
- **Deadlock real encontrado e corrigido** no teste de concorrência com Postgres de verdade: confirmação automática
  (op_meta → cadastro do cliente) × confirmação manual (cadastro do cliente → op_meta). A automática passou a tomar as travas de
  cadastro antes de op_meta. Em 3 rodadas completas do harness: 0 deadlocks.

## 7. Testes

- PGlite (regras): `pay-hom-prod08-liberacao-automatica-banco` (23), `pay-hom-prod08-cursos-banco` (23), `pay-hom-prod08-reconciliador`,
  `pay-hom-prod08-meu-potala`, mais as suítes financeiras existentes (`pay-hom-prod07-*`, `pay12-*`, `course-pix-*`, `pay02-*`).
- Concorrência **real** (Postgres embutido, várias conexões, bloqueio provado em `pg_stat_activity`): ver
  `ops/payments/concorrencia-real/README.md` (cenários 12–21): confirmação × estorno, × chargeback, × confirmação manual, ×
  cancelamento, × liberação de reserva vencida, webhook duplicado e estresse. Fora do CI.
- Nenhum dado real nem produção foi usado.

## 8. Plano de publicação (não executado; exige autorização do Owner)

1. Revisar e aprovar o PR (merge **sem squash**, `--match-head-commit`).
2. Aplicar **somente** a migration `202612070004_hom_prod08_liberacao_automatica.sql` em produção, em diretório de trabalho isolado
   (`supabase migration up --linked --workdir <isolado>`). Nunca `db push`, `--include-all`, `migration repair` ou Docker.
3. Publicar as Edge Functions `asaas-appointment-webhook` e `reconcile-appointment-payments` (`--use-api --no-verify-jwt`).
   Com a chave desligada, o comportamento financeiro permanece o atual.
4. Conferir (somente leitura): chave `enabled = false`, `charges_enabled = false`, `pilot_only = true`, cron inativo.
5. Só depois de autorização expressa e de um pagamento **efetivamente recebido** no piloto: ligar a chave
   (`update public.pay_auto_confirm_settings set enabled = true`), acompanhar `pay_auto_confirmations` e as revisões abertas.
6. O cron do reconciliador continua desligado até decisão própria.

### Reversão

- Imediata e sem perda: `update public.pay_auto_confirm_settings set enabled = false` (nenhuma confirmação automática roda; as já
  feitas permanecem válidas e auditadas).
- Código: reverter o PR / republicar as versões anteriores das Edge Functions (a chamada de confirmação é opcional e tolerante).
- Banco: `supabase/rollbacks/202612070004_rollback_hom_prod08_liberacao_automatica.sql` (restaura wrapper, núcleo e
  `course_pix_apply_event` anteriores e remove as peças novas). **Recusa** (erro `55000`) enquanto houver qualquer item da fila
  de confirmação automática (pendente, com ou sem tentativa; confirmado; já reservado; bloqueado), trilha de tentativas, revisão
  `confirmacao_automatica_bloqueada` ou matrícula pendente — ver seção 11.

## 9. Pix real do piloto (R$ 5,00)

Leitura apenas: o Pix foi **agendado** (Asaas `PENDING`, sem `PAYMENT_RECEIVED`). Não é pagamento recebido, não foi gerada outra
cobrança e nada foi liberado. Pendências do Owner continuam: revogar a autorização do pedido de teste e ajustar o preço do
atendimento de teste (fora do escopo deste PR).

## 10. Checklist antes de ligar a chave

- [ ] Migration aplicada e Edge Functions publicadas com a chave ainda desligada
- [ ] Pagamento real efetivamente recebido no Asaas (não agendado) e elegível
- [ ] Preço do atendimento conferido pelo responsável no painel
- [ ] Nenhuma revisão `confirmacao_automatica_bloqueada` aberta
- [ ] Cron do reconciliador ainda inativo; cobranças gerais ainda bloqueadas

## 11. HOM-PROD-08B - Homologação final

Endurecimento feito antes de qualquer publicação (nada foi publicado, migration não aplicada, cron e cobranças gerais continuam
como estavam; a confirmação automática continua **nascendo desligada**).

**Atendimentos**
- Só o recebimento **comprovado** confirma (`PAYMENT_RECEIVED` aplicado ou duplicado); pagamento criado, agendado, confirmado,
  atualizado, inconclusivo ou baixa manual nunca confirmam.
- Intervalo de recuo entre tentativas, limite de 5 tentativas transitórias (depois, `bloqueado` com **uma** pendência do Owner) e
  replay de webhook que não consome tentativa nem contorna o recuo.
- Horário com microssegundos preservado exatamente (sem falso reagendamento); chave lida com `FOR SHARE` (desligar espera a
  execução em curso e, desligada, nada é gravado).
- Reconciliador: depois de perder o lease não grava tentativa, revisão nem evento, nem aplica nada.

**Cursos**
- Recuperação da matrícula nunca libera acesso durante revisão financeira (reembolso em andamento/negado, estorno, contestação,
  divergência — também fora de ordem), confere aluno, oferta e valor contratado, só declara sucesso depois de **provar** que a
  matrícula operacional existe (sem duplicata), preserva matrícula manual legítima do mesmo aluno e é idempotente.
- Matrícula já concluída não é desfeita sozinha por um reembolso em andamento (decisão do Owner, como nos atendimentos).

**Meu Potala**
- Estados por desfecho (matrícula pendente, pagamento tardio, estorno, contestação, revisão) e atualização do estado **sem
  recarregar a página** (a cada 20 s e ao voltar para a aba, no máximo 45 revisões, só enquanto há algo aguardando; não
  interrompe quem está digitando). Conferido em navegador real, mobile e desktop, com dados sintéticos.

**Reversão (guard do rollback)**
- O script de reversão recusa quando existe qualquer item da fila `pay_auto_confirmations` (inclusive `pendente` sem tentativa),
  qualquer tentativa registrada, revisão `confirmacao_automatica_bloqueada` ou matrícula pendente — assim nenhum item pendente nem
  trilha de tentativas se perde. Tratar antes: desligar a chave, concluir ou encerrar os itens, e só então reverter.
- Ciclo testado: aplica → reverte → reaplica → reverte, devolvendo o texto de produção (md5) e a chave desligada.

**Validação**
- PGlite: 3.404/3.405 testes da suíte `test:portal` (a única falha foi o teste de desempenho do Blog sob carga da suíte paralela;
  isolado, passa; não foi alterado).
- Concorrência real (Postgres embutido): 28/28 cenários em 7 rodadas seguidas, 0 deadlocks (novos: microssegundos, intervalo e
  limite de tentativas, desligar a chave nas duas ordens, estorno × recuperação de matrícula, recuperações simultâneas).
- Deno: `deno check` das Edge Functions alteradas com a versão e o comando registrados no relatório da homologação.

### Plano de publicação (não executado; exige autorização expressa do Owner)

Quatro controles distintos — **nenhum** deles é alterado pela publicação:
1. **Chave da confirmação automática de atendimentos** (`pay_auto_confirm_settings.enabled`): nasce `false`.
2. **Matrícula automática de cursos**: já existia em `course_pix_apply_event`; só ganha a recuperação idempotente e as travas
   financeiras; continua restrita pelas travas de cobrança.
3. **Travas de cobrança**: `charges_enabled = false`, `pilot_only = true`.
4. **Cron financeiro do reconciliador**: inativo.

Ordem: (1) backup em UTF-8 das definições instaladas das funções que serão substituídas e conferência read-only do md5 contra os
valores esperados (`confirm_appointment_request_reservation_core`, `confirm_appointment_request_reservation`,
`appointment_room_context`, `course_pix_apply_event`); divergência ⇒ parar; (2) aplicar somente a migration
`202612070004` em diretório isolado, sem `db push`/`--include-all`/`migration repair`/Docker; (3) publicar as duas Edge Functions
com a chave ainda desligada; (4) verificação read-only: `enabled = false`, `charges_enabled = false`, `pilot_only = true`, cron
inativo, nenhuma pendência nova; (5) ligar a chave só com nova autorização e depois de um pagamento **efetivamente recebido**.

Reversão: desligar a chave (imediata, sem perda) → republicar as versões anteriores das Edge Functions → se necessário e sem
itens pendentes, o script de rollback (guard acima).
