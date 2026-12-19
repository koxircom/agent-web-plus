import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  createTerminalReconcileState,
  createCrossDeviceSyncState,
  parseAuthoritativeTerminalInfo,
  evaluateTerminalSessionStatus,
  recordSessionTurnMessageEnd,
  clearTerminalReconcileTimers,
  handleCrossDeviceChannelMessage,
} = await jiti.import("./native-terminal-reconcile.ts");

test("parseAuthoritativeTerminalInfo extracts assistant text and entry positions", () => {
  const info = parseAuthoritativeTerminalInfo(
    {
      leafId: "e2",
      context: {
        entryIds: ["e1", "e2"],
        messages: [
          { role: "user", content: "hello" },
          { role: "assistant", content: [{ type: "text", text: "world response" }] },
        ],
      },
    },
    () => true,
  );
  assert.equal(info.lastServerEntryId, "e2");
  assert.equal(info.lastAssistantId, "e2");
  assert.equal(info.lastAssistantText, "world response");
  assert.equal(info.isComplete, true);
});

test("evaluateTerminalSessionStatus detects server_strictly_newer vs settled vs pending expected signature", () => {
  const domOld = {
    entryCount: 1,
    entryIds: new Set(["e1"]),
    lastEntryId: "e1",
    lastAssistantEntryId: null,
    lastAssistantTextSnippet: "",
    fullAssistantText: "",
  };
  const serverNew = {
    messageCount: 2,
    messages: [
      { role: "user" },
      { id: "m2", role: "assistant", content: [{ type: "text", text: "final answer text" }] },
    ],
    entryIds: ["e1", "e2"],
    lastServerEntryId: "e2",
    lastAssistantId: "e2",
    lastAssistantText: "final answer text",
    leafId: "e2",
    isComplete: true,
  };
  assert.equal(evaluateTerminalSessionStatus(domOld, serverNew).action, "reconcile");

  const domSame = {
    entryCount: 2,
    entryIds: new Set(["e1", "e2"]),
    lastEntryId: "e2",
    lastAssistantEntryId: "e2",
    lastAssistantTextSnippet: "final answer text",
    fullAssistantText: "final answer text",
  };
  assert.equal(evaluateTerminalSessionStatus(domSame, serverNew).action, "settled");
  assert.equal(
    evaluateTerminalSessionStatus(domSame, serverNew, {
      hasPendingAgentEnd: true,
      expectedSignature: { expectedMessageId: "m-next", expectedSnippet: "next turn text", stopReason: "stop", timestamp: 1 },
    }).action,
    "retry",
  );
  assert.equal(
    evaluateTerminalSessionStatus(domSame, serverNew, {
      hasPendingAgentEnd: true,
      expectedSignature: { expectedMessageId: "m2", expectedSnippet: "final answer text", stopReason: "stop", timestamp: 1 },
    }).action,
    "settled",
  );
});

test("recordSessionTurnMessageEnd and clearTerminalReconcileTimers manage turn state cleanly", () => {
  const state = createTerminalReconcileState();
  recordSessionTurnMessageEnd(
    "s1",
    { message: { id: "m10", role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] } },
    state,
  );
  assert.equal(state.sessionExpectedTurnSignatures.get("s1")?.expectedMessageId, "m10");
  clearTerminalReconcileTimers("s1", state);
  assert.equal(state.sessionExpectedTurnSignatures.has("s1"), false);
});

test("handleCrossDeviceChannelMessage updates pinned IDs and triggers remote session reload check", () => {
  const syncState = createCrossDeviceSyncState();
  let refreshed = 0;
  let unreadReconciled = 0;
  let pinnedSaved = [];
  let syncChecked = null;
  const deps = {
    getChannel: () => null,
    setChannel: () => {},
    isPluginEnabled: () => true,
    writeStoredSessionIds: (_k, set) => { pinnedSaved = Array.from(set); },
    pinnedStorageKey: "pins",
    setLocalPinnedRevision: () => {},
    requestSessionListRefresh: () => { refreshed++; },
    reconcileUnreadSessions: () => { unreadReconciled++; },
    getLocalArchivedRevision: () => 1,
    setLocalArchivedRevision: () => {},
    getRecentlyRestoredArchivedIds: () => new Set(),
    writeStoredArchivedEntries: () => {},
    renderArchivedPanel: () => {},
    nativeUnreadPolicy: true,
    markSessionNeedsIncrementalSync: () => {},
    getActiveSessionId: () => "s-active",
    getCurrentSessionId: () => "s-active",
    isChatSessionRunning: () => false,
    scheduleTerminalSyncCheck: (id, opts) => { syncChecked = { id, opts }; },
    getKnownSessionsMap: () => new Map(),
    getKnownSessionTitles: () => new Map(),
    computeSessionTitle: () => "title",
  };

  handleCrossDeviceChannelMessage(
    { type: "pinned_sessions_updated", pinnedIds: ["a", "b"], revision: 5 },
    syncState,
    deps,
  );
  assert.deepEqual(pinnedSaved, ["a", "b"]);
  assert.equal(refreshed, 1);
  assert.equal(unreadReconciled, 1);

  handleCrossDeviceChannelMessage(
    { type: "session_updated", sessionId: "s-active", source: "tab2" },
    syncState,
    deps,
  );
  assert.equal(syncChecked?.id, "s-active");
  assert.equal(syncChecked?.opts?.reason, "remote_update");
});
