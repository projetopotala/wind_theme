-- Reversao da 202612070002 (HOM-PROD-03). A funcao e somente leitura e nada depende dela no banco:
-- remover devolve o estado anterior (PostgREST volta a responder 404 ao catalogo publico de atendimentos,
-- e o front degrada sem erro visivel). Nao toca dados, preco, politica, PAY-*, charges_enabled, cron ou segredos.
begin;
drop function if exists public.list_public_appointment_offerings();
commit;
