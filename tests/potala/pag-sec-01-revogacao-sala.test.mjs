// PAG-SEC-01 (ajustes finais): revogacao real no provedor, mensagens de interface e contrato do rollback.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createSweepHandler } from "../../supabase/functions/sweep-appointment-rooms/handler.ts";
import { TTL_TOKEN_SEGUNDOS } from "../../supabase/functions/_shared/livekit-revoke.ts";
import { visaoDoContexto } from "../../outputs/js/sala/estado-sala.js";
import { traduzirErroDaConfirmacao } from "../../outputs/js/admin/appointment-reservations.js";
import { envPadrao, modeloLiveKit } from "./d4-livekit-modelo.mjs";

const SALA = "potala-0123456789abcdef0123456789abcdef";
const requisicao = () => new Request("https://f.invalid/x", { method: "POST" });

function varredor({ lk, fila, marcadas }) {
  return createSweepHandler({
    env: envPadrao(), autorizado: () => true, lk,
    pendentes: async () => fila, marcar: async (id) => { marcadas.push(id); },
  });
}

test("o provedor nao revoga JWT: a revogacao real remove o participante e apaga a sala, e o token antigo so vale por TTL curto", async () => {
  assert.ok(TTL_TOKEN_SEGUNDOS <= 90, "token de entrada com validade curta");
  const { m, lk } = modeloLiveKit();
  m.salas.set(SALA, { max: 2, conectados: new Map([["cliente-1", true]]) });
  const marcadas = [];
  const r = await varredor({ m, lk, fila: [{ session_id: "s1", room_name: SALA, user_ids: ["cliente-1"] }], marcadas })(requisicao());
  assert.deepEqual(await r.json(), { processadas: 1, revogadas: 1, pendentes: 0 });
  assert.equal(m.salas.has(SALA), false, "sala apagada: quem estava dentro foi desconectado");
  assert.deepEqual(m.chamadas.map((c) => c[0]), ["removeParticipant", "deleteRoom", "findRoom"]);
  assert.deepEqual(marcadas, ["s1"]);
});

test("token emitido antes da mudanca financeira pode recriar a sala; a proxima passada a apaga de novo enquanto a sessao seguir na fila", async () => {
  const { m, lk } = modeloLiveKit(); const marcadas = [];
  const fila = [{ session_id: "s1", room_name: SALA, user_ids: ["cliente-1"] }];
  const passada = () => varredor({ m, lk, fila, marcadas })(requisicao());
  assert.equal((await passada()).status, 200);
  m.salas.set(SALA, { max: 2, conectados: new Map([["cliente-1", true]]) });      // reentrada com token ainda valido (modelo: auto-create)
  const r2 = await passada();
  assert.equal(m.salas.has(SALA), false, "segunda passada apaga a sala recriada");
  assert.equal((await r2.json()).revogadas, 1);
});

test("falha do provedor nao e tratada como revogada: a sessao nao e marcada e fica pendente", async () => {
  const { m, lk } = modeloLiveKit(); m.down = true; const marcadas = [];
  const r = await varredor({ m, lk, fila: [{ session_id: "s1", room_name: SALA, user_ids: ["cliente-1"] }], marcadas })(requisicao());
  assert.deepEqual(await r.json(), { processadas: 1, revogadas: 0, pendentes: 1 });
  assert.deepEqual(marcadas, []);
});

test("interface: cliente ve mensagem clara quando os pagamentos ainda nao estao ativos; os demais motivos mantem a mensagem padrao", () => {
  const off = visaoDoContexto({ state: "payment_required", role: "client", reason: "charges_disabled" });
  assert.equal(off.podeEntrar, false);
  assert.match(off.titulo, /Pagamento ainda não disponível/);
  assert.match(off.texto, /pagamentos ainda não estão ativos/);
  assert.doesNotMatch(JSON.stringify(off), /charges_disabled|asaas|pix|erro|SQL/i, "sem detalhe interno");
  const pend = visaoDoContexto({ state: "payment_required", role: "client", reason: "pending" });
  assert.match(pend.titulo, /Sala liberada após o pagamento/);
});

test("interface: administrador recebe mensagem propria para charges_disabled e continua com a mensagem padrao para os outros motivos", () => {
  const adm = traduzirErroDaConfirmacao({ code: "PT402", hint: "charges_disabled", message: "Este atendimento exige pagamento recebido antes da confirmacao (charges_disabled)." });
  assert.equal(adm.code, "APPOINTMENT_CHARGES_DISABLED");
  assert.match(adm.message, /pagamentos ainda não estão ativos/);
  assert.doesNotMatch(adm.message, /\(charges_disabled\)/, "a mensagem do banco nao e repassada");
  const outro = traduzirErroDaConfirmacao({ code: "PT402", hint: "pending", message: "x" });
  assert.equal(outro.code, "APPOINTMENT_PAYMENT_REQUIRED");
  assert.equal(traduzirErroDaConfirmacao({ code: "PT402" }).code, "APPOINTMENT_PAYMENT_REQUIRED");
});

test("contrato da migration e do rollback: varredor atualizado, mark_* intocado, rollback devolve a definicao anterior", () => {
  const mig = readFileSync(new URL("../../supabase/migrations/202612020001_pag_sec01_prepagamento_salas.sql", import.meta.url), "utf8");
  const rol = readFileSync(new URL("../../supabase/rollbacks/202612020001_rollback_pag_sec01_prepagamento_salas.sql", import.meta.url), "utf8");
  assert.match(mig, /create function public\.pay_room_payment_blocked/);
  assert.match(mig, /or public\.pay_room_payment_blocked\(r\.id\)\)/);
  assert.doesNotMatch(mig, /CREATE OR REPLACE FUNCTION public\.mark_appointment_room_revoked/i, "mark_* nao e alterada");
  assert.match(mig, /'charges_disabled'/);
  assert.match(rol, /appointment_rooms_pending_revocation/);
  const restaurada = rol.slice(rol.indexOf("appointment_rooms_pending_revocation(p_limit"));
  assert.doesNotMatch(restaurada.slice(0, restaurada.indexOf("$function$;")), /pay_room_payment_blocked/, "definicao restaurada nao depende da funcao nova");
  assert.ok(rol.indexOf("appointment_rooms_pending_revocation(p_limit") < rol.indexOf("drop function if exists public.pay_room_payment_blocked"), "restaura antes de remover a funcao nova");
  assert.ok(rol.indexOf("drop function if exists public.pay_room_payment_blocked") < rol.indexOf("drop function if exists public.pay_prepayment_gate"));
  assert.doesNotMatch(mig, /(update|insert\s+into|delete\s+from)\s+public\./i, "nenhuma escrita de dados");
});
