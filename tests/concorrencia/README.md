# Testes de concorrência real (HOM-E2E-01 §5.3)

PGlite abre **uma** conexão, então os testes do portal validam contratos e invariantes, mas não
provam concorrência: `pag-ux-04-reserva-prepagamento-banco.test.mjs` declara isso no próprio nome
do cenário ("serializado: PGlite tem uma conexao so; a protecao real e FOR UPDATE + indice unico
parcial").

`rodar.ps1` sobe um cluster PostgreSQL descartável (sem Docker), aplica **todas** as migrations
reais e dispara duas sessões `psql` independentes sobre o mesmo horário, para provar a proteção.

    powershell -NoProfile -ExecutionPolicy Bypass -File tests/concorrencia/rodar.ps1

Requer PostgreSQL instalado localmente (`-Pg` aponta a pasta `bin`). Dados sintéticos, sem rede,
sem Asaas, sem dado real. O cluster é apagado ao final.

## Estado nesta entrega: BLOCKED

O roteiro não pôde ser **executado** nesta sessão. O ambiente de automação encadeia
`cmd → powershell → processo nativo`, e o PowerShell de longa duração fica preso ao herdar os
descritores do servidor filho ou ao aguardar `stdin` do `psql`. O cluster sobe e as migrations
começam a ser aplicadas, mas a execução não conclui de forma confiável aqui. Por isso o cenário
**A03 real** está classificado como **BLOCKED**, não como PASS.

### O que já está comprovado sem ele

A invariante tem **duas** proteções independentes no servidor, verificadas por leitura de
`submit_appointment_slot_request` (migration `202611300002`):

1. `select * into slot from public.appointment_slots where id = p_slot_id for update;` — a
   segunda sessão bloqueia na linha do horário até a primeira confirmar, e então relê o estado e
   recusa com `PT409 'Horário não está mais disponível.'`
2. `appointment_slots.held_by_request_id uuid unique` (migration `202610290004`) — restrição
   física; `exception when unique_violation` devolve o mesmo `PT409`.

O cenário serializado equivalente já é coberto por
`pag-ux-04-reserva-prepagamento-banco.test.mjs` ("dois clientes pelo mesmo horario"), que declara
no próprio nome a limitação do PGlite.

Executar este roteiro em uma máquina local fecha a lacuna.
