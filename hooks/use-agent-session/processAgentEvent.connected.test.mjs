import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": fileURLToPath(new URL("../..", import.meta.url)) },
});
const { processAgentSessionEvent } = await jiti.import("./processAgentEvent.ts");
const agentClient = await jiti.import("../../lib/agent-client.ts");

function makeCtx(overrides = {}) {
  const ref = (current) => ({ current });
  const reconciles = [];
  const loads = [];
  const noop = () => {};
  const ctx = {
    sessionIdRef: ref("sess-1"),
    nativeTaskClockRef: ref(null),
    executionEngine: "pi",
    optimisticUserMessageRef: ref(null),
    extensionUiRevisionRef: ref(0),
    agentStateRevisionRef: ref(0),
    rememberConsumedQueueRequest: noop,
    sessionPropIdRef: ref("sess-1"),
    displayModelSnapshotRef: ref({ model: null, thinkingLevel: null }),
    lastThinkingRestoreRef: ref(null),
    settingsEventRevisionRef: ref(0),
    setLiveModel: noop,
    currentModelOverrideRef: ref(null),
    modelSwitchPendingRef: ref(false),
    setCurrentModelOverride: noop,
    setLiveThinkingLevel: noop,
    loadSession: async (...args) => { loads.push(args); },
    setContextUsage: noop,
    setData: noop,
    refreshPromptInbox: async () => {},
    sseConnectedOnceRef: ref("sess-1"),
    dispatch: noop,
    setWebCardsRevision: noop,
    setExtensionDialogs: noop,
    setExtensionCustomUis: noop,
    cancelEventStreamGrace: noop,
    sdkAgentActiveRef: ref(true),
    rpcPromptPendingRef: ref(true),
    agentRunningRef: ref(true),
    dataRef: ref(null),
    activeLeafIdRef: ref(null),
    promptRunIdRef: ref(1),
    assistantRunIdentityRef: ref(null),
    setAgentRunning: noop,
    setAgentPhase: noop,
    reconcileAgentState: async (sid) => { reconciles.push(sid); },
    setRetryInfo: noop,
    stopRequestedRef: ref(false),
    setIsCompacting: noop,
    settleUiStage: () => true,
    scheduleEventStreamClose: noop,
    notifyPromptStage: noop,
    notifiedPromptRunIdRef: ref(0),
    addNotice: noop,
    pendingScrollToUserRef: ref(false),
    isNearBottomRef: ref(true),
    liveFollowFrameRef: ref(null),
    scrollContainerRef: ref(null),
    previousScrollTopRef: ref(0),
    scrollToBottom: noop,
    idleMessageReadsRef: ref(null),
    setQueuedMessages: noop,
    setPromptAnchorActive: noop,
    setPromptScrollRevision: noop,
    messagesRef: ref([]),
    setMessages: noop,
    setActiveToolResults: noop,
    dispatchNotice: noop,
    setCompactError: noop,
    setCompactResult: noop,
    handleExtensionUiRequest: noop,
    observeNativeTaskStart: noop,
    recordNativeTaskTiming: noop,
    syncLiveModel: noop,
    ...overrides,
  };
  return { ctx, reconciles, loads };
}

test("post-gap idle connected event reconciles even while rpcPromptPendingRef is still true after POST acceptance", () => {
  const { ctx, reconciles } = makeCtx();
  processAgentSessionEvent({ type: "connected", isStreaming: false, isRunning: false }, ctx);
  assert.deepEqual(reconciles, ["sess-1"]);
});

test("idle connected event reconciles when rpcPromptPendingRef is false too", () => {
  const { ctx, reconciles } = makeCtx({ rpcPromptPendingRef: { current: false } });
  processAgentSessionEvent({ type: "connected", isStreaming: false, isRunning: false }, ctx);
  assert.deepEqual(reconciles, ["sess-1"]);
});

test("idle connected event loads history when neither agentRunning nor rpcPromptPending is active", () => {
  const { ctx, reconciles, loads } = makeCtx({
    agentRunningRef: { current: false },
    rpcPromptPendingRef: { current: false },
  });
  processAgentSessionEvent({ type: "connected", isStreaming: false, isRunning: false }, ctx);
  assert.deepEqual(reconciles, []);
  assert.equal(loads.length, 1);
  assert.equal(loads[0][0], "sess-1");
  assert.equal(typeof agentClient.isStreamingPromptDispatchingForSession, "function");
});
