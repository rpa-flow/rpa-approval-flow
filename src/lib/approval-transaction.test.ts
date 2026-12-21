import test from "node:test";
import assert from "node:assert/strict";
import { withApprovalDiagnostics } from "./approval-response.ts";
import { submitApproval } from "./approval-request.ts";

test("P2028 mantém a referência, orienta verificar o histórico e não reenvia", async t => {
  const log = t.mock.method(console, "error", () => {});
  const response = await withApprovalDiagnostics("etapa", async () => {
    throw Object.assign(new Error("conteúdo privado"), { code: "P2028" });
  });
  assert.equal(response.status, 503);
  const data = await response.clone().json();
  assert.equal(data.reason, "TRANSACAO_NAO_CONFIRMADA");
  assert.match(data.reference, /^[a-f0-9]{12}$/);
  assert.equal(log.mock.calls[0].arguments[1].reference, data.reference);
  assert.doesNotMatch(JSON.stringify(data), /privado|P2028/);
  const request = t.mock.method(globalThis, "fetch", async () => response);
  await assert.rejects(submitApproval("/teste", { method: "POST" }, "painel"),
    new RegExp("histórico.*pendente.*" + data.reference));
  assert.equal(request.mock.callCount(), 1);
});

test("outros erros continuam genéricos e não são classificados como P2028", async t => {
  t.mock.method(console, "error", () => {});
  const response = await withApprovalDiagnostics("etapa", async () => {
    throw Object.assign(new Error("conteúdo privado"), { code: "P2002" });
  });
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /privado|P2002|TRANSACAO_NAO_CONFIRMADA/);
});
