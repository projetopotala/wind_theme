import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pedidosDeInscricao } from "../../outputs/js/conta/spa/vistas/cursos.js";

const migration = readFileSync(new URL("../../supabase/migrations/202612010001_course_pix_payments.sql", import.meta.url), "utf8");
const edge = readFileSync(new URL("../../supabase/functions/create-course-payment/index.ts", import.meta.url), "utf8");
const webhook = readFileSync(new URL("../../supabase/functions/asaas-appointment-webhook/index.ts", import.meta.url), "utf8");

test("curso Pix nasce fechado e exige politica explicita da oferta", () => {
  assert.match(migration, /enabled boolean not null default false/);
  assert.match(migration, /public\.pay_charges_enabled\(\)/);
  assert.match(migration, /if not public\.course_pix_allowed\(r\.offering_id\)/);
  assert.doesNotMatch(migration, /insert into public\.course_pix_policies/i);
});

test("snapshot, idempotencia, referencia e isolamento sao impostos no banco", () => {
  assert.match(migration, /idempotency_key uuid not null unique/);
  assert.match(migration, /'course:'\|\|novo::text/);
  assert.match(migration, /r\.price_cents/);
  assert.match(migration, /user_id=\(select auth\.uid\(\)\)/);
  assert.match(migration, /course_pix_one_open/);
});

test("Edge reutiliza cliente Asaas seguro e nunca recebe valor do navegador", () => {
  assert.match(edge, /criarCriarPagamentoHandler/);
  assert.match(edge, /course_pix_prepare/);
  assert.doesNotMatch(edge, /amount|price_cents|valorCentavos/);
});

test("webhook roteia somente referencias course para o contrato de cursos", () => {
  assert.match(webhook, /startsWith\("course:"\)/);
  assert.match(webhook, /course_pix_apply_event/);
  assert.match(migration, /provider_event_id text not null unique/);
});

test("Meu Potala mostra QR persistido e nao inventa Pix sem payload", () => {
  const base = { id: "11111111-1111-4111-8111-111111111111", status: "aguardando_pagamento", course_title: "Curso", price_cents: 19900, mode: "online", pix_enabled: true };
  assert.match(pedidosDeInscricao([base]), /Pagar com Pix/);
  assert.doesNotMatch(pedidosDeInscricao([base]), /QR Code/);
  const comPix = pedidosDeInscricao([{ ...base, pix: { status: "aguardando_pagamento", pix_copy_paste: "000201TESTE" } }]);
  assert.match(comPix, /Pix Copia e Cola/);
  assert.doesNotMatch(comPix, /Pagar com Pix/);
});
