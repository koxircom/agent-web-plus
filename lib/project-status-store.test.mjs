import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const {
  createProjectStatusModel,
  getPendingAskUserRequests,
  createErrorTokenStore,
  createProjectStatusController,
} = await jiti.import("./project-status-store.ts");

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

test("createProjectStatusController consumes native status snapshots using __PI_WEB_TAB_STATUS_CONTEXT__ engine", () => {
  let stateChanges = 0;
  const listeners = new Map();
  const win = {
    __PI_WEB_TAB_STATUS_CONTEXT__: {
      engine: "pi",
      observedAt: performance.now(),
      catalog: [{ id: "s1", cwd: "/repo/a", projectKey: "/repo/a", name: "Task A" }],
      payload: {
        runningSessionIds: ["s1"],
        statusSnapshot: { version: 1, epoch: "ep-1", revision: 1, executions: [{ sessionId: "s1", state: "running" }] },
        interactionState: { version: 1, sessions: [] },
      },
    },
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const ctrl = createProjectStatusController({
    window: win,
    document: { hidden: false },
    localStorage: null,
    BroadcastChannel: null,
    isPluginEnabled: () => true,
    isNotificationEnabled: () => false,
    isLoginPage: () => false,
    isLiveRunning: () => false,
    getActiveSessionCleanId: () => "s1",
    readSessionReadWatermarks: () => ({}),
    readUnreadSessionIds: () => new Set(),
    recordNotificationEvent: () => true,
    showToast: () => {},
    onStateChange: () => { stateChanges += 1; },
  });
  ctrl.setProjectStatusMonitoring(true);
  assert.equal(ctrl.isProjectStatusHealthy(), true);
  assert.equal(ctrl.getEffectiveProjectStatusEntry("s1").status, "running");
  assert.deepEqual(ctrl.getProjectActivity("/repo/a"), {
    attention: 0,
    interrupted: 0,
    running: 1,
    status: "running",
    label: "运行中",
  });
  assert.ok(stateChanges >= 1);
  ctrl.dispose();
});

test("createProjectStatusController accepts live Antigravity (acp) snapshots and reports idle projects without unknown fallback", () => {
  const win = {
    __PI_ENH_GET_EXECUTION_ENGINE__: () => "acp",
    __PI_WEB_TAB_STATUS_CONTEXT__: {
      engine: "acp",
      observedAt: performance.now(),
      catalog: [{ id: "acp:sess-1", cwd: "/workspace/work", projectKey: "/workspace/work", name: "ACP Task" }],
      payload: {
        runningSessionIds: ["acp:sess-1"],
        statusSnapshot: { version: 1, epoch: "acp-ep-1", revision: 1, executions: [{ sessionId: "acp:sess-1", state: "running" }] },
        interactionState: { version: 1, sessions: [] },
      },
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const ctrl = createProjectStatusController({
    window: win,
    document: { hidden: false },
    localStorage: null,
    BroadcastChannel: null,
    isPluginEnabled: () => true,
    isNotificationEnabled: () => false,
    isLoginPage: () => false,
    isLiveRunning: () => false,
    getActiveSessionCleanId: () => "acp:sess-1",
    readSessionReadWatermarks: () => ({}),
    readUnreadSessionIds: () => new Set(),
    recordNotificationEvent: () => true,
    showToast: () => {},
    onStateChange: () => {},
  });
  ctrl.setProjectStatusMonitoring(true);
  assert.equal(ctrl.isProjectStatusHealthy(), true);
  assert.equal(ctrl.getEffectiveProjectStatusEntry("acp:sess-1").status, "running");
  assert.deepEqual(ctrl.getProjectActivity("/workspace/work"), {
    attention: 0,
    interrupted: 0,
    running: 1,
    status: "running",
    label: "运行中",
  });
  assert.deepEqual(ctrl.getProjectActivity("/workspace/odoo"), {
    attention: 0,
    interrupted: 0,
    running: 0,
    status: null,
    label: "",
  });
  ctrl.dispose();
});
