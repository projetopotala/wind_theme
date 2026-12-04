import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pedidosDeInscricao } from "../../outputs/js/conta/spa/vistas/cursos.js";
import { renderizarCursosPix } from "../../outputs/js/admin/pagamentos-pix-admin.js";

const migration = readFileSync(new URL("../../supabase/migrations/202612060001_course_pix_payments.sql", import.meta.url), "utf8");
const edge = readFileSync(new URL("../../supabase/functions/create-course-payment/index.ts", import.meta.url), "utf8");
const webhook = readFileSync(new URL("../../supabase/functions/asaas-appointment-webhook/index.ts", import.meta.url), "utf8");

test("curso Pix nasce fechado e exige politica explicita da oferta", () => {
  assert.match(migration, /enabled boolean not null default false/);
  assert.match(migration, /public\.pay_charges_enabled\(\)/);
  assert.match(migration, /if not public\.course_pix_allowed\(r\.offering_id\)/);
  assert.match(migration, /create function public\.admin_set_course_pix_policy/);
  assert.doesNotMatch(migration.split("create function public.admin_set_course_pix_policy")[0], /insert into public\.course_pix_policies/i);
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

test("curso Pix respeita PAY-13 e usa o contrato de resumo do handler compartilhado", () => {
  assert.match(migration, /not public\.pay_pilot_only\(\)/);
  assert.match(migration, /'service_title'/);
  assert.match(migration, /course_pix_one_provider_per_request/);
});

test("Pix vencido nao mostra QR ou Copia e Cola nem oferece nova cobranca", () => {
  const html = pedidosDeInscricao([{ id: "11111111-1111-4111-8111-111111111111", status: "aguardando_pagamento", course_title: "Curso",
    price_cents: 19900, pix_enabled: true, pix: { status: "aguardando_pagamento", pix_copy_paste: "000201TESTE", pix_expires_at: "2020-01-01T00:00:00Z" } }]);
  assert.match(html, /Prazo encerrado/);
  assert.doesNotMatch(html, /QR Code Pix da inscrição|Pix Copia e Cola|Pagar com Pix/);
});

test("QR ausente pode ser recuperado sem pedir nova cobranca ou cancelar inscricao", () => {
  const html = pedidosDeInscricao([{ id: "11111111-1111-4111-8111-111111111111", status: "aguardando_pagamento",
    course_title: "Curso", price_cents: 19900, pix_enabled: false,
    pix: { status: "aguardando_pagamento", pix_copy_paste: null } }]);
  assert.match(html, /Recuperar Pix existente/);
  assert.doesNotMatch(html, /Pagar com Pix|Cancelar inscrição/);
});

test("Central mostra historico real de cursos sem abrir a trava global", () => {
  const html = renderizarCursosPix({ policies: [{ offering_id: "turma-1", title: "Curso", price_cents: 19900, published: true, enabled: false }],
    payments: [{ id: "pay-1", course: "Curso", student: "Aluno", amount_cents: 19900, status: "recebido", provider_payment_id: "pay_1", enrollment_outcome: "matriculada" }] });
  assert.match(html, /Pix dos cursos/);
  assert.match(html, /R\$\s*199,00/);
  assert.match(html, /pay_1|Habilitar Pix nesta turma/);
  assert.doesNotMatch(html, /charges_enabled=true|Ativar pagamentos globais/);
});
