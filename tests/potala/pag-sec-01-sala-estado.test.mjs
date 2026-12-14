import { test } from "node:test";
import assert from "node:assert/strict";
import { visaoDoContexto } from "../../outputs/js/sala/estado-sala.js";

test("PAG-SEC-01: estado payment_required nao entra na sala e explica o motivo; estado desconhecido segue negado", () => {
  const v = visaoDoContexto({ state: "payment_required", role: "client", reason: "no_payment" });
  assert.equal(v.podeEntrar, false);
  assert.equal(v.estado, "payment_required");
  assert.match(v.titulo, /pagamento/i);
  assert.equal(visaoDoContexto({ state: "inventado" }).podeEntrar, false);
  assert.equal(visaoDoContexto({ state: "open" }).podeEntrar, true);
});
