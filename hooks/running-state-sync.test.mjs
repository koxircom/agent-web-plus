import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("./useAgentSession.ts", import.meta.url), "utf8");
const file = ts.createSourceFile("hook.ts", source, ts.ScriptTarget.Latest, true);

function evaluate(node) {
  const js = ts.transpileModule(`(${node.getText(file)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText.trim().replace(/;$/, "");
  return new Function("scope", `with (scope) { return ${js}; }`);
}

function callback(name) {
  let found;
  function visit(n) {
    if (ts.isVariableDeclaration(n) && n.name.getText(file) === name) {
      found = n.initializer.arguments[0];
    }
    ts.forEachChild(n, visit);
  }
  visit(file);
  assert.ok(found, name);
  return evaluate(found);
}

function createHarness() {
  const ref = (current) => ({ current });
  let resolve;
  const response = new Promise((r) => {
    resolve = r;
  });
  const ui = { running: false, phase: null, notifications: 0, maintained: [], loads: [] };
  const noop = () => {};
  const scope = {
    executionEngine: "pi",
    sessionHookMountedRef: ref(true),
    stopRequestedRef: ref(false),
    assistantRunIdentityRef: ref(null),
    dataRef: ref(null),
    activeLeafIdRef: ref(null),
    messagesRef: ref([]),
    assistantRunIdentityFor: () => ({ sessionId: "s", runId: 1, leafId: null }),
    bindLiveAssistantMessage: noop,
    agentRunningRef: ref(false),
    sdkAgentActiveRef: ref(false),
    rpcPromptPendingRef: ref(false),
    promptRunIdRef: ref(1),
    agentStateRevisionRef: ref(0),
    notifiedPromptRunIdRef: ref(0),
    sessionIdRef: ref("s"),
    optimisticUserMessageRef: ref(null),
    preparationRef: ref(null),
    nativeTaskClockRef: ref(null),
    eventConnectionRef: { current: { maintain: (sid) => ui.maintained.push(sid) } },
    getPendingPromptSubmissions: () => [],
    isStreamingPromptDispatchingForSession: () => false,
    invalidatesSessionHistory: () => false,
    bumpSessionEpoch: noop,
    cancelEventStreamGrace: noop,
    refreshPromptInbox: noop,
    observeNativeTaskStart: noop,
    recordNativeTaskTiming: noop,
    setAgentRunning: (v) => {
      ui.running = v;
    },
    setAgentPhase: (v) => {
      ui.phase = typeof v === "function" ? v(ui.phase) : v;
    },
    setRetryInfo: noop,
    setActiveToolResults: noop,
    dispatch: noop,
    setIsCompacting: noop,
    setAutoCompactionEnabled: noop,
    setQueuedMessages: noop,
    normalizeQueuedMessages: (x) => x,
    syncLiveModel: noop,
    reconcileSelectedHistory: noop,
    loadSession: (...args) => ui.loads.push(args),
    scheduleEventStreamClose: noop,
    fetch: () => response,
    setMessages: noop,
    normalizeToolCalls: (x) => x,
    isSystemMessageEvent: () => false,
    setContextUsage: noop,
    setSystemPrompt: noop,
    setExtensionStatuses: noop,
    setExtensionWidgets: noop,
    NATIVE_STATE_HEADERS: {},
    notifyPromptStage: (id) => {
      if (scope.notifiedPromptRunIdRef.current !== id) {
        scope.notifiedPromptRunIdRef.current = id;
        ui.notifications += 1;
      }
    },
    settleUiStage: () => {
      const was = scope.agentRunningRef.current;
      scope.agentRunningRef.current = false;
      ui.running = false;
      ui.phase = null;
      return was;
    },
  };
  for (const name of ["finishPromptWithoutStream", "handleAgentEvent", "reconcileAgentState", "reconcileIdleRunningState"]) {
    scope[name] = callback(name)(scope);
  }
  return { scope, ui, resolve };
}

test("connected event with isRunning=true and isStreaming=false promotes idle tab into running state", () => {
  const h = createHarness();
  h.scope.handleAgentEvent({ type: "connected", isStreaming: false, isRunning: true });
  assert.equal(h.ui.running, true);
  assert.equal(h.scope.sdkAgentActiveRef.current, false);
  assert.equal(h.scope.rpcPromptPendingRef.current, true);
  assert.equal(h.ui.phase?.kind, "running_command");
});

test("reconcileIdleRunningState promotes idle tab when runtime reports retrying or running", async () => {
  const h = createHarness();
  const pending = h.scope.reconcileIdleRunningState("s");
  h.resolve({
    ok: true,
    json: async () => ({
      running: true,
      runtimeAlive: true,
      state: { isStreaming: false, isPromptRunning: true, isRetrying: true },
    }),
  });
  await pending;
  assert.equal(h.ui.running, true);
  assert.equal(h.ui.phase?.kind, "running_command");
  assert.deepEqual(h.ui.maintained, ["s"]);
  assert.deepEqual(h.ui.loads, [["s", false, false, { force: true }]]);
});

test("reconcileIdleRunningState drops stale results when agentStateRevisionRef or promptRunIdRef changes", async () => {
  const h = createHarness();
  const pending = h.scope.reconcileIdleRunningState("s");
  h.scope.agentStateRevisionRef.current += 1;
  h.resolve({
    ok: true,
    json: async () => ({
      running: true,
      state: { isStreaming: true, isPromptRunning: true },
    }),
  });
  await pending;
  assert.equal(h.ui.running, false);
  assert.deepEqual(h.ui.maintained, []);
});

