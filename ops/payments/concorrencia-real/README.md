# Concorrência real do banco financeiro (HOM-PROD-07B; ampliada no HOM-PROD-08 e HOM-PROD-08B)

Os testes de banco do repositório rodam em PGlite, que é **uma única conexão**: eles provam regras, mas **não provam
concorrência**. Este roteiro sobe um **Postgres de verdade** (pacote `embedded-postgres`, sem Docker), em `127.0.0.1`, aplica **todas**
as migrations de `supabase/migrations` e executa cenários com **várias conexões independentes**. Para cada cenário de "A segura
os locks, B tenta", o roteiro **prova o bloqueio** consultando `pg_stat_activity.wait_event_type = 'Lock'` antes de deixar A
confirmar; se B não bloquear, o cenário falha ("concorrência não exercitada").

Não conecta a nenhum banco existente, não usa credenciais e não é executado no CI.

## Como rodar

```powershell
# 1) instalar as duas dependências FORA do repositório (não entram no package.json da raiz)
mkdir C:\temp\pgreal; cd C:\temp\pgreal
npm init -y; npm i embedded-postgres pg
# 2) copiar este arquivo para lá e apontar para as migrations do repositório
copy <repo>\ops\payments\concorrencia-real\concorrencia-real.mjs .
node concorrencia-real.mjs <repo>\supabase\migrations
```

## Cenários (todos com transações em conexões distintas)

| # | Cenário | Prova |
|---|---------|-------|
| 1 | webhook RECEIVED × liberação da tentativa cancelada | liberação espera, horário não é solto, pagamento fica elegível |
| 2 | liberação × RECEIVED que chega durante | webhook espera e é honrado (horário segue do pedido) |
| 3 | cancelamento (DELETED) × RECEIVED | recebimento vira divergência com revisão aberta, nunca some |
| 4 | RECEIVED × DELETED | DELETED tardio vira divergente, horário mantido, confirmação bloqueada |
| 5 | reavaliação × estorno em andamento | estorno derruba para revisão; nunca elegível |
| 6 | estorno em andamento × reavaliação | reavaliação espera e não promove |
| 7 | troca de reserva (trava o pedido) × RECEIVED | recebimento vê horário de outro pedido ⇒ pagamento_tardio; terceiro intacto |
| 8 | RECEIVED × troca de reserva | troca espera; pagamento já nasceu elegível |
| 9 | mesmo evento por 8 conexões | 1 `aplicado`, 7 `duplicado`, 1 linha de evento |
| 10 | 12 execuções do reconciliador | exatamente 1 assume o lease; só o dono solta |
| 11 | estresse: 80 rodadas, 2–5 operações aleatórias concorrentes | sem deadlock (40P01) e invariantes: nunca elegível com estorno; nunca recebido sem horário do pedido |
| 12 | **HOM-PROD-08** 8 confirmações automáticas do mesmo pagamento | 1 `confirmado`, 7 `ja_confirmado`, 1 agenda, 1 auditoria, ator = sistema (nunca o Owner) |
| 13 | **HOM-PROD-08** webhook duplicado (8 conexões) + confirmação automática após cada um | 1 evento aplicado, 1 confirmação, 1 agenda |
| 14–15 | **HOM-PROD-08** confirmação automática × estorno em andamento (as duas ordens) | quem chega depois espera; estorno derruba a elegibilidade; confirmação depois do estorno é `bloqueado` e o horário fica preso ao pedido |
| 16 | **HOM-PROD-08** confirmação automática × chargeback | bloqueia; nada confirmado |
| 17–18 | **HOM-PROD-08** confirmação automática × confirmação manual do Owner (as duas ordens) | a segunda espera; 1 única agenda; o ator gravado é o de quem chegou primeiro; sem auditoria de confirmação automática que não ocorreu |
| 19 | **HOM-PROD-08** confirmação automática × cancelamento pelo cliente | cancelamento espera e é recusado; pedido encerrado com 1 agenda |
| 20 | **HOM-PROD-08** liberação da reserva vencida × confirmação automática | confirmação espera; reserva de pagamento recebido nunca é solta |
| 21 | **HOM-PROD-08** estresse: 60 rodadas com recebimento, estorno, chargeback, confirmação automática (x2), confirmação manual e cancelamento | sem deadlock; ≤ 1 agenda por pedido; pedido encerrado ⇒ 1 agenda e horário solto do pedido; nenhuma agenda sem evento de recebimento; nunca elegível com estorno/contestação |
| 22 | **HOM-PROD-08B** microssegundos: 8 confirmações simultâneas de horário sub-milissegundo (123456 µs e 1 µs) | horário reservado idêntico ao contratado (sem falso reagendamento); 1 agenda; item da agenda igual ao horário do cliente |
| 23 | **HOM-PROD-08B** intervalo entre tentativas: falha transitória + 8 repetições simultâneas (função direta e caminho do webhook) | dentro do recuo ninguém executa nem consome tentativa; vencido o recuo, exatamente 1 confirma, 1 agenda, 1 auditoria |
| 24 | **HOM-PROD-08B** limite de 5 tentativas: 8 chamadas simultâneas | todas `bloqueado`; UMA pendência do Owner; nenhuma agenda; horário preso ao pedido |
| 25 | **HOM-PROD-08B** desligar a chave (as duas ordens) | a execução em curso conclui antes de desligar (FOR SHARE); desligada, nada novo é gravado nem confirmado |
| 26-27 | **HOM-PROD-08B** cursos: estorno em andamento × recuperação da matrícula (as duas ordens) | estorno antes: a recuperação espera e NÃO matricula (revisão financeira); recuperação antes: matrícula concluída não é desfeita sozinha e não duplica |
| 28 | **HOM-PROD-08B** cursos: 8 recuperações simultâneas da matrícula pendente | exatamente 1 `matriculada`, 7 `ja_matriculada`, 1 matrícula operacional |

O cenário 17–18 achou, antes da publicação, um **deadlock real** (40P01) entre a confirmação automática (op_meta → cadastro do
cliente) e a manual do Owner (cadastro do cliente → op_meta). Corrigido na migration `202612070004`: a automática agora toma as
travas de cadastro do cliente **antes** de op_meta, na mesma ordem do wrapper da confirmação manual. O PGlite (conexão única) não
teria visto isso.

## O que **não** está coberto aqui (e como é tratado)

* **Perda de lease durante consulta externa** e **resposta do Asaas depois do lease**: dependem do HTTP do Asaas; estão nos testes do
  reconciliador (`tests/potala/pay02-reconciliador.test.mjs`) como **simulação em JavaScript** (rotulados "simulado"), não como
  concorrência real.
* Concorrência entre **cron real** e Edge Function publicada: só pode ser observada em produção, com o cron habilitado.
