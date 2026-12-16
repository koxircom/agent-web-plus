import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  isSessionIngested,
  classifySessionDeleteReceiptImpl,
  executeSessionDeleteImpl,
} = await jiti.import("./session-actions.ts");

test("isSessionIngested validates empty and seal fields conservatively", () => {
  assert.equal(isSessionIngested("", { leafId: "a" }), false);
  assert.equal(isSessionIngested("s1", null), false);
});

test("single delete receipt accepts deletedSessionIds and forwards cascaded IDs to applyConfirmedSessionDelete", async () => {
  const origin = "https://offline.invalid";
  const target = `${origin}/api/sessions/parent-1`;
  const response = {
    status: 200,
    ok: true,
    url: target,
    redirected: false,
    headers: { get: () => "application/json" },
    clone: () => ({
      json: async () => ({ ok: true, deletedSessionIds: ["parent-1", "child-1"] }),
    }),
  };
  const outcome = await classifySessionDeleteReceiptImpl("parent-1", target, response);
  assert.equal(outcome.state, "confirmed");
  assert.deepEqual(outcome.deletedSessionIds, ["parent-1", "child-1"]);

  const applied = [];
  const execResult = await executeSessionDeleteImpl(
    null,
    "parent-1",
    "/api/sessions/parent-1",
    { method: "DELETE" },
    async () => response,
    {
      activeSingleSessionDeletes: new Set(),
      ensureSessionIngestedBeforeDelete: async () => {},
      applyConfirmedSessionDelete: (id, deletedIds) => applied.push({ id, deletedIds }),
      win: { location: { origin } },
    },
  );
  assert.equal(execResult.state, "confirmed");
  assert.deepEqual(applied, [{ id: "parent-1", deletedIds: ["parent-1", "child-1"] }]);
});
