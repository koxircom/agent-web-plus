"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createJiti } = require("jiti");

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { createProjectStatusModel, createErrorTokenStore } = jiti(
  path.join(__dirname, "../../lib/native-project-status-engine.ts")
);

function model() {
  return createProjectStatusModel();
}
function payload({ revision = 1, running = [], executions = null, pending = [] } = {}) {
  return {
    runningSessionIds: running,
    statusSnapshot: { version: 1, epoch: "e", revision, executions: executions || running.map((id) => ({ sessionId: id, state: "running" })) },
    interactionState: { version: 1, sessions: pending },
  };
}
const session = (id) => ({ id, cwd: "/work", name: id });

test("stored runtime facts never resurrect before an authoritative response", () => {
  const m = model();
  m.setCatalog([session("ghost")]);
  assert.equal(m.entry("ghost").status, "unknown");
  assert.equal(m.summary("/work").running, 0);
  assert.equal(m.health().state, "connecting");
});

test("contradictory running IDs and ledger snapshots fail closed rather than invent idle", () => {
  const m = model();
  m.setCatalog([session("one")]);
  assert.equal(m.apply(payload({ running: ["one"], executions: [{ sessionId: "one", state: "idle" }] }), 10).accepted, false);
  assert.equal(m.health().state, "unavailable");
  assert.equal(m.entry("one").status, "unknown");
});

test("only current pending requests count as waiting; closure removes old cache attention", () => {
  const m = model();
  m.setCatalog([session("stale")]);
  assert.equal(m.apply(payload({ revision: 2, pending: [{ sessionId: "stale", pendingRequests: [] }] }), 20).accepted, true);
  assert.equal(m.entry("stale").status, "idle");
  assert.equal(m.summary("/work").attention, 0);
  assert.equal(m.apply(payload({ revision: 3, running: ["stale"], pending: [{ sessionId: "stale", pendingRequests: [{ id: "r1", method: "confirm" }] }] }), 30).accepted, true);
  assert.equal(m.entry("stale").status, "attention");
  assert.equal(m.summary("/work").attention, 1);
});

test("catalog deletion removes interrupted and running ghosts from every project count", () => {
  const m = model();
  m.setCatalog([session("gone")]);
  m.apply(payload({ executions: [{ sessionId: "gone", state: "failed", runId: "r1" }] }), 10);
  assert.equal(m.summary("/work").interrupted, 1);
  m.setCatalog([]);
  assert.equal(m.summary("/work").interrupted, 0);
});

test("out of order snapshots cannot resurrect a closed request", () => {
  const m = model();
  m.setCatalog([session("one")]);
  m.apply(payload({ revision: 2, pending: [{ sessionId: "one", pendingRequests: [] }] }), 20);
  assert.equal(m.apply(payload({ revision: 1, pending: [{ sessionId: "one", pendingRequests: [{ id: "old", method: "confirm" }] }] }), 21).accepted, false);
  assert.equal(m.entry("one").status, "idle");
});

test("unavailable status does not revive cached running or assert idle", () => {
  const m = model();
  m.setCatalog([session("one")]);
  m.unavailable("unavailable");
  assert.equal(m.entry("one").status, "unknown");
  assert.equal(m.summary("/work").running, 0);
});

test("switching Codex to Pi and back accepts the unchanged Codex stream without losing running state", () => {
  const m = model();
  m.setCatalog([session("codex:one"), session("pi-one")]);
  const codex = payload({ revision: 7, running: ["codex:one"] });
  codex.statusSnapshot.epoch = "codex-runtime";
  const pi = payload({ revision: 2, running: ["pi-one"] });
  pi.statusSnapshot.epoch = "pi-runtime";
  assert(m.apply(codex, 100, "codex").accepted);
  assert(m.apply(pi, 200, "pi").accepted);
  assert(m.apply(codex, 300, "codex").accepted, "returning to a live engine is not a retired server epoch");
  assert.equal(m.entry("codex:one").status, "running");
  assert.equal(m.entry("pi-one").status, "unknown");
  assert.equal(m.health().at, 300);
  assert(m.apply(pi, 400, "pi").accepted);
  assert.equal(m.entry("pi-one").status, "running");
});

test("engine switching preserves each stream's revision and retired epoch protections", () => {
  const m = model();
  const snapshot = (epoch, revision) => {
    const p = payload({ revision });
    p.statusSnapshot.epoch = epoch;
    return p;
  };
  assert(m.apply(snapshot("codex-a", 5), 1, "codex").accepted);
  assert(m.apply(snapshot("codex-b", 1), 2, "codex").accepted);
  assert(m.apply(snapshot("pi-a", 1), 3, "pi").accepted);
  assert.equal(m.apply(snapshot("codex-a", 99), 4, "codex").accepted, false);
  assert.equal(m.apply(snapshot("codex-b", 0), 5, "codex").accepted, false);
  assert(m.apply(snapshot("codex-b", 1), 6, "codex").accepted);
});

test("failure notification acknowledges one run without deleting its failure", () => {
  const m = model();
  m.setCatalog([session("a"), session("b")]);
  const p = payload({ executions: [{ sessionId: "a", state: "failed", runId: "r-a" }, { sessionId: "b", state: "failed", runId: "r-b" }] });
  m.apply(p, 100);
  assert.equal(m.entry("a").unseenError, true);
  assert.equal(m.summary("/work").interrupted, 2);
  const token = m.acknowledge("a");
  assert(token);
  assert.equal(m.entry("a").status, "interrupted");
  assert.equal(m.entry("a").unseenError, false);
  assert.equal(m.summary("/work").interrupted, 1);
  m.apply(p, 101);
  assert.equal(m.entry("a").unseenError, false);
  assert.equal(m.acknowledge("a"), null);
  const restored = model();
  restored.setCatalog([session("a"), session("b")]);
  restored.setAcknowledged([token]);
  restored.apply(p, 102);
  assert.equal(restored.entry("a").unseenError, false);
  assert.equal(restored.summary("/work").interrupted, 1);
  p.statusSnapshot.executions[0].runId = "r-a-2";
  restored.apply(p, 103);
  assert.equal(restored.entry("a").unseenError, true);
  assert.equal(restored.summary("/work").interrupted, 2);
});

test("unavailable, unknown identity and other-engine states cannot be acknowledged", () => {
  const m = model();
  m.setCatalog([session("a"), session("codex:a")]);
  m.apply(payload({ executions: [{ sessionId: "a", state: "failed", runId: "r" }] }), 100);
  assert.equal(m.acknowledge("missing"), null);
  assert.equal(m.acknowledge("codex:a"), null);
  m.apply(payload({ executions: [{ sessionId: "a", state: "failed", runId: "" }] }), 1);
  assert.equal(m.acknowledge("a"), null);
  assert.equal(m.entry("a").unseenError, true);
  m.apply(payload({ revision: 2, executions: [{ sessionId: "a", state: "failed", runId: "r" }] }), 2);
  m.unavailable("unavailable");
  assert.equal(m.acknowledge("a"), null);
});

test("completion unread and running state are independent of failed-run acknowledgement", () => {
  const m = model();
  m.setCatalog([session("a"), session("b")]);
  m.apply(payload({ running: ["b"], executions: [{ sessionId: "a", state: "ended", runId: "c" }, { sessionId: "b", state: "running", runId: "r" }] }), 1);
  assert.equal(m.acknowledge("a"), null);
  assert.equal(m.entry("a").unread, true);
  assert.equal(m.entry("b").status, "running");
  assert.equal(m.entry("a").unseenError, false);
  assert.equal(m.entry("b").unseenError, false);
});

test("acknowledgement storage failure keeps current-page seen token across snapshot reload", () => {
  const m = model();
  m.setCatalog([session("a")]);
  m.apply(payload({ executions: [{ sessionId: "a", state: "failed", runId: "r" }] }), 1);
  const store = createErrorTokenStore({
    model: m,
    isDisposed: () => false,
    isEnabled: () => true,
    storage: { getItem: () => null, setItem: () => { throw Error("quota"); } },
    onSync: () => {},
  });
  store.acknowledgeSessionError("a");
  m.setAcknowledged(store.readErrorTokens());
  assert.equal(m.entry("a").unseenError, false);
  assert.equal(m.entry("a").execution, "failed");
});

test("only the displayed failed run acknowledges; restore and batch selection do not consume it", () => {
  const sidebar = fs.readFileSync(path.join(__dirname, "../../components/SessionSidebar.tsx"), "utf8");
  const sidebarHelpers = fs.readFileSync(path.join(__dirname, "../../components/session-sidebar/SessionSidebarItemHelpers.tsx"), "utf8");
  const selected = sidebarHelpers.slice(sidebarHelpers.indexOf("const handleSelectSessionFromList"), sidebarHelpers.indexOf("const handleUnavailableSearchSession"));
  assert.match(selected, /onSelectSession\(s, false, entryId, blockIndex\)/);
  assert.doesNotMatch(selected, /acknowledgeEnhancementSessionError/);
  const guard = sidebar.slice(sidebar.indexOf("function displayedErrorRunId"), sidebar.indexOf("function SessionItem"));
  assert.match(guard, /status\?\.status !== "interrupted"/);
  assert.match(guard, /status\.unseenError !== true/);
  assert.match(guard, /typeof status\.runId !== "string"/);
  assert.match(guard, /!status\.runId\.trim\(\)/);
  const row = sidebar.slice(sidebar.indexOf("const selectRow ="), sidebar.indexOf("const rowStatus ="));
  assert.match(row, /onClick\(\)/);
  assert.match(row, /getEnhancementSessionStatus\(displayedSessionId\)/);
  assert.match(row, /displayedErrorRunId\(displayedSessionId, current\) === displayedRunId/);
  assert.match(row, /acknowledgeEnhancementSessionError\(displayedSessionId\)/);
  assert.equal((sidebar.match(/acknowledgeEnhancementSessionError\(displayedSessionId\)/g) || []).length, 1);
  assert.match(sidebar, /else selectRow\(\)/);
});

test("Codex snapshot accepts per-session unknown states for unloaded threads without rejecting live status", () => {
  const m = model();
  m.setCatalog([session("codex:run"), session("codex:idle"), session("codex:hist")]);
  const res = m.apply(payload({
    running: ["codex:run"],
    executions: [
      { sessionId: "codex:run", state: "running", runId: "" },
      { sessionId: "codex:idle", state: "idle", runId: "" },
      { sessionId: "codex:hist", state: "unknown", runId: "" },
    ],
  }), 100, "codex");
  assert.equal(res.accepted, true);
  assert.equal(m.health().state, "live");
  assert.equal(m.entry("codex:run").status, "running");
  assert.equal(m.entry("codex:idle").status, "idle");
  assert.equal(m.entry("codex:hist").status, "unknown");
  assert.equal(m.entry("codex:hist").execution, "unknown");
  assert.equal(m.entry("codex:hist").syncState, "live");
  m.unavailable("unavailable");
  assert.equal(m.entry("codex:hist").syncState, "unavailable");
});
