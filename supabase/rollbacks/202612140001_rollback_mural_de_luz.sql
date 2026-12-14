-- Desfaz 202612140001_mural_de_luz.sql. Apaga as intenções guardadas: exporte antes, se quiser guardá-las.
begin;
drop table if exists public.mural_messages;
commit;
