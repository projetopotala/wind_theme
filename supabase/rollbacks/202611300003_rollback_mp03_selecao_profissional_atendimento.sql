-- Rollback MP-03: remove a funcao de leitura. Nenhum dado, preco, horario, pedido ou politica e tocado.
-- O Meu Potala volta ao comportamento anterior sozinho (a tela trata a funcao ausente como "sem seletor").
-- O registro da migration no historico so sai com `supabase migration repair`, que exige ordem do Owner.
drop function if exists public.list_appointment_selection();
