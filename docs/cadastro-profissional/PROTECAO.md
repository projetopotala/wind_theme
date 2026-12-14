# Proteção do cadastro público de profissionais

Estado: **oculto** (`CADASTRO_PROFISSIONAL_ATIVO = false`). O lançamento público não foi autorizado pelo Owner e a migration `202612010002` não foi aplicada.

## Controles
1. Interruptor `outputs/js/shared/cadastro-profissional-ativo.js` (false) e recusa do envio em `participacao.js`.
2. `tests/potala/cadastro-profissional-desativado.test.mjs` e `cadastro-profissional-protecao-regressao.test.mjs`: falham se o interruptor mudar, se o formulário ou o convite voltarem, se qualquer HTML/JSON/menu/índice anunciar o cadastro, se uma rota do Vercel apontar para ele ou se o envio sair.
3. `.github/CODEOWNERS`: o Owner precisa revisar mudanças nesses arquivos (vale como bloqueio só com a proteção da main abaixo).
4. `.github/workflows/guarda-cadastro-profissional.yml`: roda os testes de proteção em PR e também em push direto na main, para que um commit direto fique vermelho.

## Como lançar no futuro (só com autorização do Owner)
Aplicar a migration 202612010002; restaurar a página a partir de `docs/cadastro-profissional/cadastro-profissional.ativo.html`; religar o interruptor; atualizar os dois testes na mesma PR, com revisão do Owner.

## Recomendação de proteção da branch main (não aplicada; requer autorização)
Em 02/12/2026 a main não tinha proteção nem rulesets (API devolve 404/lista vazia); o CI (`ci.yml`) só roda em pull request, por isso o commit 12d6cbf entrou direto sem nenhuma verificação.
Regras sugeridas (ruleset ou branch protection):
- Exigir pull request antes do merge (mínimo 1 aprovação; exigir revisão de CODEOWNERS).
- Exigir status checks verdes: `validar` (CI) e `Cadastro profissional permanece oculto`; exigir branch atualizada.
- Bloquear push direto e force-push; bloquear exclusão da main.
- Exigir resolução de conversas; opcional: commits assinados e inclusão de administradores nas regras.
