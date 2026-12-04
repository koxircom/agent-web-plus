import test from "node:test";
import assert from "node:assert/strict";
import {
  createProjectStatusModel,
  getPendingAskUserRequests,
  createErrorTokenStore,
} from "./native-project-status-engine.ts";

test("createProjectStatusModel tracks executions and ask_user attention cleanly", () => {
  const m = createProjectStatusModel();
  m.setCatalog([{ id: "s1", cwd: "/work", name: "Session 1" }]);
  const res = m.apply({
    runningSessionIds: ["s1"],
    statusSnapshot: { version: 1, epoch: "e1", revision: 1, executions: [{ sessionId: "s1", state: "running" }] },
    interactionState: { version: 1, sessions: [{ sessionId: "s1", pendingRequests: [{ id: "q1", method: "select" }] }] },
  }, 100, "pi");
  assert.equal(res.accepted, true);
  assert.equal(m.entry("s1").status, "attention");
});

test("getPendingAskUserRequests detects unresolved ask_user tool calls", () => {
  const msgs = [{ role: "assistant", content: [{ type: "toolCall", name: "ask_user", id: "c1" }] }];
  assert.deepEqual(getPendingAskUserRequests(msgs), [{ id: "c1", method: "select" }]);
});

test("createErrorTokenStore retains in-memory ack tokens across storage write errors", () => {
  const m = createProjectStatusModel();
  m.setCatalog([{ id: "a", cwd: "/work" }]);
  m.apply({
    runningSessionIds: [],
    statusSnapshot: { version: 1, epoch: "e1", revision: 1, executions: [{ sessionId: "a", state: "failed", runId: "r1" }] },
    interactionState: { version: 1, sessions: [] },
  }, 100, "pi");
  const store = createErrorTokenStore({
    model: m,
    storage: { getItem: () => null, setItem: () => { throw new Error("quota"); } },
  });
  store.acknowledgeSessionError("a");
  m.setAcknowledged(store.readErrorTokens());
  assert.equal(m.entry("a").unseenError, false);
});
