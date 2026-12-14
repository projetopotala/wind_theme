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
- o atendimento ainda pode ocorrer: `ends_at > agora` e, **para horário ainda apenas reservado (`held`, não confirmado), também `starts_at > agora`**. Horário já `booked` (confirmado) pode seguir em andamento. Atendimento retroativo não é habilitado: horário reservado que já começou vira `pagamento_tardio` com motivo `horario_ja_iniciado`;
- não há estorno, contestação, **reembolso em andamento** (`PAYMENT_REFUND_IN_PROGRESS`) nem revisão aberta. A reavaliação nunca promove pagamento com estorno em andamento, e o evento de reembolso em andamento sobre `pagamento_tardio` mantém o desfecho em `revisao`.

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
3. **Inconclusivo** (timeout, 5xx, 404, status desconhecido): não cancela, não libera, abre revisão `falha_cancelamento_hold` (etapa `consulta_previa`). Ausência não é prova. O mesmo vale depois do DELETE: HTTP 200 sozinho **não** é prova de estado financeiro; se a reconsulta falhar ou ficar inconclusiva, o horário **não** é liberado e abre-se revisão (etapa `pos_cancelamento`, motivo `consulta_posterior_inconclusiva`).
4. **Identidade, valor e referência** divergentes: não cancela, revisão `divergencia_financeira`.
5. **Dinheiro, análise, estorno, contestação** (recebido, confirmado, em análise, estorno, contestação): aplica o estado real pela mesma função do webhook e **para**. Nunca cancela nem libera.
6. **Só `PENDING`/`OVERDUE` não removida** pode ser cancelada.
7. **Pós-cancelamento:** reconsulta; se não aparece removida, aplica o estado real, abre revisão e não libera.
8. **Já removida no Asaas:** alinha o banco (`PAYMENT_DELETED`) sem chamar DELETE.
9. Só `GET` e `DELETE` ao Asaas, nunca `POST/PUT/PATCH`. O cron continua desligado.
10. **Evidência do provedor preservada (passo A / `aplicar()`).** A referência da cobrança e o meio de pagamento enviados à máquina de estados são os **retornados pelo Asaas**; valores locais ou fixos não mascaram divergência. Divergência de valor no passo A deixa de ser contada como sucesso. Fluxos de cursos permanecem como estavam.

**Concorrência.** Uma consulta não elimina a janela entre GET e DELETE. O que a fecha: (a) o Asaas recusa excluir cobrança paga (tratado: reconsulta, aplica estado real, revisão, não libera); (b) o banco serializa o webhook com a liberação (trava a linha do pedido) e `RECEIVED` após cancelamento vira `divergente` + revisão `divergencia_financeira`, nunca é ignorado em silêncio; (c) a liberação do horário é recusada enquanto houver outra cobrança aberta ou pagamento recebido.

## 5. Testes

- `tests/potala/pay-hom-prod07-elegibilidade-banco.test.mjs` (**38**, eram 26; revisão final acrescentou RLS com valor diferente, limites de horário início/fim, reembolso em andamento × reavaliação, reaplicação após rollback): no prazo; webhook atrasado; reserva vencida há horas; booked; horário liberado; horário de terceiro; atendimento cancelado; horário passado; oferta e profissional divergentes; valor, referência e meio divergentes; estorno e contestação; duplicado; reprocessamento; fora de ordem; confirmado antes de recebido; cancelamento versus pagamento; reavaliação (promove, mantém, restrições, idempotência); privilégios e Owner; RLS; parser de horário; escopo da migration; rollback executado de verdade.
- `tests/potala/pay02-reconciliador.test.mjs` (**84** com o reconciliador de cursos; eram 64 na 07B): 2 testes ajustados (modelam a consulta prévia), 12 novos para o passo B, na 07B testes de reconsulta inconclusiva após DELETE (não libera), referência/meio do provedor no passo A e divergência de valor no passo A, e na 07C cerca de 20 testes novos (erros de RPC, validação completa da reconsulta após DELETE recusado, perda de lease em cada caminho residual). Três testes antigos foram atualizados pelas mudanças semânticas intencionais da 07C (seção 10).
- **Concorrência real** (`ops/payments/concorrencia-real/`, fora do CI, sem Docker): PostgreSQL embarcado, conexões e transações independentes, 11 cenários (webhook × cancelamento, webhook × liberação, reavaliação × estorno, troca de reserva × pagamento, entrega duplicada ×8, 12 leases simultâneos, 80 rodadas aleatórias sem deadlock). **Simulado apenas em JS (não é concorrência real):** perda de lease durante consulta externa e resposta do Asaas após expiração do lease. Cron × Edge publicada só é observável em produção.
- **Mutações contra o HEAD anterior (9f7c90d):** 8 testes de banco e 10 do reconciliador falham no código anterior e passam no novo.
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

- **Risco de tempo do piloto (novo):** o horário do piloto (07/12/2026 20:00–20:45 BRT) está apenas `held`. Pela regra de não habilitar atendimento retroativo, se o Asaas reconhecer o Pix **depois das 20:00 BRT** o pagamento **não** será elegível e irá para revisão financeira (não é perdido nem devolvido automaticamente; exige decisão do Owner).
- Reavaliação e reembolso em andamento nunca tornam elegível; eventos financeiros não são fabricados.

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


### 8.1 Proposta mínima para etapa futura independente (HOM-PROD-08, fora da PR #158)

Nada disto é implementado aqui. Premissas: reutilizar o núcleo existente (`confirm_appointment_request_reservation_core` e os gates `pay_payment_allows_confirmation` / `pay_prepayment_gate` + `pay_evaluate_eligibility`); **sem impersonar Owner**.

- **Condições (todas):** pagamento `recebido` + `elegivel` sem revisão; cobrança legítima (referência, valor e meio conferidos); horário ainda `held` pelo mesmo pedido e **futuro**; profissional definido e autorizado; oferta correta; pedido não cancelado; sem estorno, contestação ou divergência; condições operacionais do atendimento atendidas. Qualquer falha: não confirma, deixa o pedido para o Owner.
- **Ator de sistema restrito:** função `SECURITY DEFINER` exclusiva de `service_role` (sem acesso a `authenticated`/`anon`), que chama o núcleo com um ator de sistema registrado (ex.: `sistema:confirmacao-pagamento`), nunca com a identidade de um Owner. O núcleo precisa de um ramo explícito para esse ator (hoje exige `auth.uid()` de administrador) e esse é o único ponto sensível a revisar.
- **Idempotência:** chave determinística por pagamento (`auto-confirm:<payment_id>`), `FOR UPDATE` no pedido e na linha de pagamento, segunda execução devolve o resultado anterior sem efeito.
- **Auditoria:** linha própria no log (pedido, pagamento, ator de sistema, condições avaliadas, instante).
- **Atomicidade:** avaliação + confirmação na mesma transação; falha desfaz tudo.
- **Gatilho:** chamado depois de `pay_apply_webhook_event`/reconciliador aplicarem `recebido`+`elegivel`, nunca de dentro do webhook crítico (evita ampliar a janela de lock); com retry seguro pelo reconciliador.
- **Chave de desligamento:** parâmetro operacional desligado por padrão, independente de `charges_enabled`.

## 9. Encerramento do piloto (instruções ao Owner; NÃO executadas)

O fechamento do piloto é **independente do recibo pendente**: não depende de o Asaas reconhecer o Pix e **não altera** a cobrança já criada (que permanece com o valor contratado de R$ 5,00).

1. Financeiro → **Pagamentos Pix de teste** → pedido `5504ecd1` → **Revogar autorização** → confirmar.
2. Financeiro → **Preços dos atendimentos** → Tironi Tech → campo **Preço do atendimento (R$)** = `100,00` → **Salvar preço** → confirmar "Salvar R$ 100,00…".
3. Não tocar em **Habilitar Pix nesta oferta** nem nas travas globais (`charges_enabled`, `pilot_only`).

Aprovação do Owner necessária antes de qualquer um destes cliques.


## 10. Revisão final HOM-PROD-07C (ajustes localizados, publicação e contenção)

Mesma branch e mesma PR #158 (Draft). Nada aqui foi executado em produção: sem merge, sem migration, sem publicação da Edge Function.

### 10.1 Base

A `main` passou a ser `63f6f64` (PR #159, Atendimentos). Ela foi incorporada por merge (sem rebase e sem force push), preservando a entrega de Atendimentos. O diff da PR contra a nova `main` continua exclusivamente financeiro: migration, rollback, Edge Function do reconciliador, testes de pagamentos, `ops/payments/concorrencia-real` e este documento.

### 10.2 Ajustes de código

Arquivos: `supabase/functions/reconcile-appointment-payments/{handler.ts,index.ts,rpc.ts}` e `tests/potala/pay02-reconciliador.test.mjs`.

1. **Erros de RPC verificados.** O cliente Supabase devolve `{data, error}` sem lançar exceção. As chamadas ficaram em `rpc.ts` (`criarDepsSupabase`), que lê `error` em `pay_log_review`, `pay_reconcile_note_attempt` e `pay_reconcile_end`, lançando apenas códigos genéricos (`falha_revisao`, `falha_tentativa`, `falha_lease_fim`, `lease_nao_era_dono`), sem mensagem do banco, segredo ou dado pessoal. O handler só conta como feita a escrita confirmada; falha vira log `recon_revisao_nao_registrada` / `recon_tentativa_nao_registrada` e não incrementa contadores. `pay_log_review` devolvendo `false` significa "já existe revisão aberta do mesmo tipo" (contador `revisoes_ja_abertas`, sem duplicar).
2. **Reconsulta após DELETE recusado validada por completo.** Antes de `aplicarReal(c)` a resposta precisa bater em identidade, referência externa, valor, meio de pagamento, status e estado de remoção. Inconclusiva: revisão `falha_cancelamento_hold`. Divergente: revisão `divergencia_financeira` (etapa `cancelamento_recusado`). Removida: nenhum evento aplicado; a rodada seguinte conclui. Traduzível e íntegra: aplica o estado real. Em nenhum caso libera a reserva e nenhuma informação do provedor é inventada.
3. **Lease nos caminhos residuais.** O novo `seguirComoDono()` renova/verifica a posse e, ao perdê-la, marca `interrompido = "lease_perdido"` e para. Cobre: provedor já removido, DELETE recusado + reconsulta, resposta posterior não removida, aplicação de evento do passo A, recuperação de ID/QR, liberação de reserva já cancelada e revisão de órfãs. Uma execução que perdeu o lease não faz mais ação financeira. A arquitetura não foi reescrita.

Mutação: 7 mutantes aplicados ao código novo (M1 a M7: ignorar `error` das 3 RPCs, ignorar "não era dono", não validar a reconsulta, `seguirComoDono` sem conferir o lease, revisão já aberta contada como nova); 6 são derrubados pelos testes. **M3** (`encerrarLease` ignorando `error`) é um mutante **equivalente**: com erro, `data` vem nulo e a checagem seguinte (`data !== true`) lança do mesmo modo, apenas com outro código genérico.

### 10.3 Política comercial (decisão do Owner; recomendação técnica: aprovar)

Honrar pagamento legitimamente recebido depois do prazo original **somente se**: o horário futuro ainda estiver reservado ao mesmo cliente/pedido, o pedido não estiver cancelado, valor, referência e meio conferirem, e não houver estorno, contestação, reembolso em andamento ou divergência. **Nunca:** recuperar horário já liberado, tomar horário de terceiro, confirmar pedido cancelado, confirmar retroativamente ou liberar pagamento com estorno, contestação ou divergência. A publicação depende de autorização expressa do Owner.

### 10.4 Pix real do piloto (leitura, sem alteração)

Distinguir sempre: (a) **último status consultado diretamente no Asaas** = `PENDING`; (b) **estado interno** = `aguardando_pagamento`, 1 evento, sem `received_at`, sem evidência financeira nova, reserva `held` (07/12/2026 20:00–20:45 BRT). O reconciliador não é executado em produção. Risco de tempo: Pix reconhecido depois das 20:00 BRT para horário ainda `held` não é elegível e vai para revisão financeira.

### 10.5 Encerramento do piloto: independência do recibo pendente (verificada por leitura)

- **(A) Revogar a autorização individual do pedido `5504ecd1`** e **(B) restaurar o preço da Tironi Tech para R$ 100,00** só são consultados na **criação** de cobrança (`pay_insert_guard` é `BEFORE INSERT`). Webhook (`pay_apply_webhook_event`), reconciliador e reserva não leem autorização nem preço; a cobrança existente permanece em R$ 5,00.
- Cliques exatos: seção 9. A autorização do piloto também expira sozinha às 23:00Z (20:00 BRT). Manter `charges_enabled=false`, `pilot_only=true` e cron inativo. Nada é executado sem aprovação do Owner.

### 10.6 Procedimento de publicação controlada (preparado, NÃO executado)

Só com autorização final expressa. Interromper em qualquer falha e não improvisar.

1. **Main e HEAD:** confirmar que `main` ainda é a base esperada e que o HEAD da PR é o aprovado (`gh pr view 158 --json headRefOid,mergeStateStatus,isDraft`). Se a `main` andou, parar e reavaliar o escopo.
2. **CI obrigatório** verde no HEAD final.
3. **Guarda profissional** verde (e Vercel sem erro).
4. **Backup das definições instaladas** (somente leitura): `pg_get_functiondef` de `pay_apply_webhook_event` (e das funções que a migration substitui ou cria, se existirem), definição do CHECK `pay_reconciliation_log_kind_check`, ACL das funções. Pasta local fora do repositório.
5. **Backup controlado dos registros financeiros relevantes** (somente leitura): linhas de `appointment_payments`, `appointment_payment_events`, `pay_reconciliation_log`, pedido e horário do piloto. Sem segredos, sem código Pix completo, sem CPF.
6. **Checagem de travas:** `charges_enabled=false`, `pilot_only=true`, cron financeiro inativo, nenhum lease ativo, nenhuma transação longa nas tabelas financeiras, histórico remoto de migrations igual ao esperado com somente `202612070003` pendente.
7. **Merge controlado:** tirar do Draft e fazer merge commit, sem squash, com `--match-head-commit <HEAD>` (`gh pr ready 158` e `gh pr merge 158 --merge --match-head-commit <HEAD>`). A PR não altera o front; o deploy da Vercel acontece na `main`.
8. **Aplicar somente a migration `202612070003`**, em uma transação, com `supabase migration up --linked` em diretório isolado contendo o histórico remoto completo mais essa migration. Sem `db push`, sem `--include-all`, sem `migration repair`, sem Docker.
9. **Verificar funções e ACL:** funções novas existentes, `pay_apply_webhook_event` com a assinatura e a ACL anteriores (somente `service_role`), `admin_pay_reevaluate_eligibility` apenas para `authenticated` com checagem de Owner, CHECK de tipos ampliado, 3 colunas de auditoria presentes.
10. **Publicar exclusivamente a Edge Function `reconcile-appointment-payments`** (`functions deploy --use-api`, a partir do commit mesclado). Nenhuma outra função.
11. **Smoke não destrutivo:** chamadas sem token à função devem ser recusadas; `pay_evaluate_eligibility` do pagamento do piloto apenas dentro de `begin read only; ... rollback;` (resultado informativo); sem executar o reconciliador, sem webhook simulado, sem alterar status.
12. **Estado do piloto:** conferir que continuam iguais: cobrança de R$ 5,00, pagamento `aguardando_pagamento`, 1 evento, reserva `held`, `charges_enabled=false`, `pilot_only=true`, cron inativo.

A migration vai antes da Edge Function: o handler novo funciona com a função já instalada, e a função nova mantém a assinatura que a Edge antiga usa.

### 10.7 Contenção, se o rollback convencional não puder ser usado

O rollback SQL **recusa** rodar quando já existem linhas de auditoria da HOM-PROD-07 (`pago_apos_prazo_reserva_mantida`, `reavaliacao_elegibilidade`). **Não apagar auditoria financeira para permitir o rollback.** Procedimento, sempre com aprovação do Owner:

1. Manter `charges_enabled=false`, `pilot_only=true` e cron inativo; não executar o reconciliador.
2. **Edge Function:** republicar a versão anterior a partir do commit da `main` anterior à PR (a função anterior é compatível com o banco novo).
3. **Banco, correção para frente:** nova migration (versão própria, nunca `migration repair`) que restaura por `CREATE OR REPLACE` o texto anterior de `pay_apply_webhook_event` (backup do passo 4) e, se necessário, revoga `EXECUTE` de `admin_pay_reevaluate_eligibility`, **mantendo** as 3 colunas e a lista ampliada do CHECK para que as linhas de auditoria continuem válidas. Efeito conhecido: volta a regra antiga, que encaminha recebimento fora do prazo para `pagamento_tardio` (revisão financeira); dinheiro nunca é perdido.
4. Pagamentos já marcados `elegivel` continuam válidos; qualquer reclassificação é decisão individual do Owner.
5. Registrar o ocorrido em auditoria própria; não alterar status por SQL e não simular webhook.

### 10.8 Limites declarados

- Concorrência **real** (PostgreSQL embarcado, fora do CI) cobre o banco. A perda de lease durante chamada externa e a resposta do Asaas após a expiração do lease são **simuladas em JS**. Cron × Edge publicada só é observável em produção.
- Fluxos de cursos do reconciliador permanecem como estavam; as guardas de lease novas cobrem o fluxo de agendamentos.
- Hora do evento do Asaas é só auditoria, nunca decide elegibilidade.

### 10.9 Próxima etapa preservada

HOM-PROD-08 (confirmação automática após pagamento, seção 8.1) segue como proposta independente, **não implementada** nesta PR. Cron e cobranças gerais permanecem desligados.
