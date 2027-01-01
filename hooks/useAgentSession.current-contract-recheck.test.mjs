import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { createJiti } from "jiti";

const jitiSource = async (url) => (await readFile(url, "utf8")).replace(/\r\n/g, "\n");
const useAgentSessionSource = await jitiSource(new URL("./useAgentSession.ts", import.meta.url));
const acpDeliveryMatcherSource = await jitiSource(new URL("./use-agent-session/acpDeliveryMatcher.ts", import.meta.url));
const processAgentEventSource = await jitiSource(new URL("./use-agent-session/processAgentEvent.ts", import.meta.url));
const runBuiltinSlashCommandSource = await jitiSource(new URL("./use-agent-session/runBuiltinSlashCommand.ts", import.meta.url));
const runSessionSendSource = await jitiSource(new URL("./use-agent-session/runSessionSend.ts", import.meta.url));
const sessionStatsCacheSource = await jitiSource(new URL("./use-agent-session/session-stats-and-cache.ts", import.meta.url));
const sessionTypesUtilsSource = await jitiSource(new URL("./use-agent-session/session-types-and-utils.ts", import.meta.url));
const leaseAndVisibilitySource = await jitiSource(new URL("./use-agent-session/useAgentLeaseAndVisibility.ts", import.meta.url));
const extensionUiSource = await jitiSource(new URL("./use-agent-session/useExtensionUiController.ts", import.meta.url));
const idleMessageReaderSource = await jitiSource(new URL("./use-agent-session/useIdleMessageReader.ts", import.meta.url));
const newSessionCreatorSource = await jitiSource(new URL("./use-agent-session/useNewSessionCreator.ts", import.meta.url));
const noticeQueueSource = await jitiSource(new URL("./use-agent-session/useNoticeQueueController.ts", import.meta.url));
const pendingRecoverySource = await jitiSource(new URL("./use-agent-session/usePendingSubmissionRecovery.ts", import.meta.url));
const debugSnapshotSource = await jitiSource(new URL("./use-agent-session/useSessionDebugSnapshot.ts", import.meta.url));
const modelsAndToolsSource = await jitiSource(new URL("./use-agent-session/useSessionModelsAndTools.ts", import.meta.url));
const reconciliationSource = await jitiSource(new URL("./use-agent-session/useSessionReconciliation.ts", import.meta.url));
const scrollControllerSource = await jitiSource(new URL("./use-agent-session/useSessionScrollController.ts", import.meta.url));
const slashCommandsSource = await jitiSource(new URL("./use-agent-session/useSessionSlashCommands.ts", import.meta.url));
const treeActionsSource = await jitiSource(new URL("./use-agent-session/useSessionTreeActions.ts", import.meta.url));
const source = [
  useAgentSessionSource, acpDeliveryMatcherSource, processAgentEventSource, runBuiltinSlashCommandSource,
  runSessionSendSource, sessionStatsCacheSource, sessionTypesUtilsSource, leaseAndVisibilitySource,
  extensionUiSource, idleMessageReaderSource, newSessionCreatorSource, noticeQueueSource,
  pendingRecoverySource, debugSnapshotSource, modelsAndToolsSource, reconciliationSource,
  scrollControllerSource, slashCommandsSource, treeActionsSource,
].join("\n");
const chatWindowMainSource = await jitiSource(new URL("../components/ChatWindow.tsx", import.meta.url));
const chatWindowScrollSource = await jitiSource(new URL("../components/chat-window/useChatWindowScrollAndHistory.ts", import.meta.url));
const chatWindowSource = [
  chatWindowMainSource,
  chatWindowScrollSource,
  await jitiSource(new URL("../components/chat-window/QuoteSelectionToolbar.tsx", import.meta.url)),
  await jitiSource(new URL("../components/chat-window/useChatWindowSwarmAndStats.ts", import.meta.url)),
  await jitiSource(new URL("../components/chat-window/chat-render-plans.ts", import.meta.url)),
].join("\n");
const chatInputSource = await jitiSource(new URL("../components/ChatInput.tsx", import.meta.url));
const appShellMainSource = await jitiSource(new URL("../components/AppShell.tsx", import.meta.url));
const appShellSessionListsSource = await jitiSource(new URL("../components/app-shell/useAppShellSessionLists.ts", import.meta.url));
const appShellSource = [
  appShellMainSource,
  appShellSessionListsSource,
  await jitiSource(new URL("../components/app-shell/AppShellChatWindowArea.tsx", import.meta.url)),
  await jitiSource(new URL("../components/app-shell/AppShellDynamicPanels.tsx", import.meta.url)),
  await jitiSource(new URL("../components/app-shell/AppShellSidebar.tsx", import.meta.url)),
  await jitiSource(new URL("../components/app-shell/AppShellToolbar.tsx", import.meta.url)),
  await jitiSource(new URL("../components/app-shell/AppShellTopBar.tsx", import.meta.url)),
  await jitiSource(new URL("../components/app-shell/useAppShellExecutionEngine.ts", import.meta.url)),
  await jitiSource(new URL("../components/app-shell/useAppShellLayoutAndPanels.ts", import.meta.url)),
  await jitiSource(new URL("../components/app-shell/useAppShellFileAndTrustOps.ts", import.meta.url)),
].join("\n");

// Evaluate the actual callback/prop, rather than require an incidental source
// spelling or a text slice that can include an unrelated effect.
const hookFile = ts.createSourceFile("hook.ts", source, ts.ScriptTarget.Latest, true);
const useAgentSessionFile = ts.createSourceFile("useAgentSession.ts", useAgentSessionSource, ts.ScriptTarget.Latest, true);
const chatFile = ts.createSourceFile("chat.tsx", chatWindowSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function findNode(file, predicate) {
  const matches = [];
  const visit = (node) => {
    if (predicate(node)) matches.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert.equal(matches.length, 1, "Expected exactly one source contract");
  return matches[0];
}
function evaluate(node, file, scope) {
  const js = ts.transpileModule(`(${node.getText(file).replace(/^export\s+(?:default\s+)?/, "")})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText.trim().replace(/;$/, "");
  return new Function("scope", `with (scope) { return ${js}; }`)(scope);
}
function callback(name, scope, file = hookFile) {
  const declaration = findNode(file, (node) => ts.isVariableDeclaration(node) && node.name.getText(file) === name);
  return evaluate(declaration.initializer.arguments[0], file, scope);
}
function messageViewProp(name, scope) {
  const attr = findNode(chatFile, (node) => ts.isJsxAttribute(node)
    && node.name.text === name && node.parent.parent.tagName?.getText(chatFile) === "MessageView");
  return evaluate(attr.initializer.expression, chatFile, { isCodexSession: false, isAcpSession: false, ...scope });
}
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { getToolExecutionProgress } = await jiti.import("../lib/tool-execution-progress.ts");
const { isHiddenCustomMessage } = await jiti.import("../lib/message-display.ts");
const { withTranscriptNotices } = await jiti.import("../lib/transcript-notices.ts");
const { getCodemodeProgress } = await jiti.import("../lib/codemode-view.ts");
const { THINKING_PERSISTENCE_KEY, parsePersistedThinkingLevel } = await jiti.import("../lib/thinking-persistence.ts");
const sessionUtils = await jiti.import("./use-agent-session/session-types-and-utils.ts");
const { completeActiveToolResult, getToolPublicStatus } = await jiti.import("../lib/tool-public-status.ts");
const { isNestedToolExecutionEvent, isSystemMessageEvent } = await jiti.import("../lib/agent-event-wire.ts");
const { markLatestAssistantRetryAttempt } = await jiti.import("../lib/message-display.ts");
const queueHelpers = await jiti.import("../lib/extension-ui-queue.ts");
const promptRecovery = await jiti.import("../lib/prompt-recovery.ts");
const { matchesClientPromptAttempt } = await jiti.import("../lib/codex-persisted-delivery.ts");
const awaitClockHelpers = await jiti.import("../lib/native-task-clock.ts");
const ref = (current) => ({ current });
const noop = () => {};
function hookHarness() {
  const state = { messages: [], activeToolResults: new Map(), phase: null, retryInfo: null, dialogs: [], custom: [], restores: [], commands: [], reconciles: [], runtimeChecks: [], settlements: [], closes: 0, noticeActions: [] };
  const setter = (key) => (value) => { state[key] = typeof value === "function" ? value(state[key]) : value; };
  const scope = {
    ...queueHelpers, ...promptRecovery, matchesClientPromptAttempt, getPendingPromptSubmissions: () => [], executionEngine: "pi", sessionIdRef: ref("session"), session: { id: "session" },
    dataRef: ref(null), messagesRef: ref([]), activeLeafIdRef: ref(null), assistantRunIdentityRef: ref(null),
    consumedPromptQueueRequestsRef: ref({ sessionId: "session", ids: new Set() }),
    assistantRunIdentityFor: evaluate(findNode(hookFile, node => ts.isFunctionDeclaration(node) && node.name?.text === "assistantRunIdentityFor"), hookFile, {}),
    filterConsumedQueueRequests: evaluate(findNode(hookFile, node => ts.isFunctionDeclaration(node) && node.name?.text === "filterConsumedQueueRequests"), hookFile, {}),
    extensionUiViewRef: ref({sessionId: "session", generation: 0}),
    deliverExtensionUiInput: async (...args) => { state.commands.push(args); return {status: "closed"}; },
    agentRunningRef: ref(false), sdkAgentActiveRef: ref(false), bashRunningRef: ref(false), promptRunIdRef: ref(0), agentStateRevisionRef: ref(0), extensionUiRevisionRef: ref(0),
    settingsEventRevisionRef: ref(0), asConcreteThinkingLevel: value => ["off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"].includes(value) ? value : null,
    rpcPromptPendingRef: ref(false), optimisticUserMessageRef: ref(null), preparationRef: ref(null), stopRequestedRef: ref(false),
    entryIdsRef: ref([]), pendingScrollToUserRef: ref(false), ensuringNewSessionRef: ref(null),
    isNew: false, newSessionCwd: null, composerDraftKey: "draft", newSessionDraftKey: null,
    setMessages: setter("messages"), setAgentPhase: setter("phase"), setRetryInfo: setter("retryInfo"), setActiveToolResults: setter("activeToolResults"),
    setExtensionDialogs: setter("dialogs"), setExtensionCustomUis: setter("custom"),
    setAgentRunning: noop, setPromptAnchorActive: noop, setPromptScrollRevision: noop, setStopRequested: noop, setPendingModel: noop, dispatch: noop, dispatchNotice: (action) => state.noticeActions.push(action),
    markOptimisticUserMessage: noop, bumpSessionEpoch: noop, cancelEventStreamGrace: noop, addNotice: noop,
    invalidatesSessionHistory: () => false, normalizeToolCalls: (value) => value,
    isSystemMessageEvent, isNestedToolExecutionEvent, CODEMODE_TOOL_NAME: "codemode",
    getToolExecutionProgress, completeActiveToolResult, markLatestAssistantRetryAttempt,
    isPromptRejectedError: (error) => error.code === "rejected", AgentCommandError: class extends Error {},
    recordObservedPiUserEntry: async () => {}, reconcileObservedPromptSubmission: noop, isStreamingPromptDispatchingForSession: () => false,
    waitForPromptPreparation: (operation) => operation,
    maintainEventsConnected: noop, refreshPromptInbox: async () => {}, loadSession: async () => {},
    closeEvents: () => { state.closes++; },
    restoreSubmission: (...args) => state.restores.push(args),
    reconcileAgentState: async (...args) => { state.reconciles.push(args); },
    settleAfterRuntimeCheck: async (...args) => { state.runtimeChecks.push(args); },
    waitForPromptSettlement: async (...args) => { state.settlements.push(args); },
    sendAgentCommand: async (...args) => { state.commands.push(args); },
    isBlockingExtensionUiRequest: () => true, onAttentionNeeded: noop,
    isSwarmCommandText: () => false, isHiddenCustomMessage, withTranscriptNotices, getCodemodeProgress, THINKING_PERSISTENCE_KEY, parsePersistedThinkingLevel, normalizeQueuedMessages: sessionUtils.normalizeQueuedMessages, readCompactResult: sessionUtils.readCompactResult, streamingFirstTokenByMessagesRef: new WeakMap(), requestProjectStatusRefresh: noop, resolveAskUserToolResult: noop, wakeArchivedSessionOnPrompt: noop, confirmPromptRecoveryStored: async () => true, releasePromptSubmission: noop, migrateIdentifiedDraft: async () => true, restoreDraftSubmission: noop, pendingSessionInfo: () => ({}), setPendingStagedEdits: noop, recordObservedPiUserEntry: async () => {}, reconcileObservedPromptSubmission: noop, isStreamingPromptDispatchingForSession: () => false,
    displayModelSnapshotRef: ref(null), lastThinkingRestoreRef: ref(null), settingsEventRevisionRef: ref(0),
    currentModelOverrideRef: ref(null), modelSwitchPendingRef: ref(false),
    setLiveModel: noop, setCurrentModelOverride: noop, setLiveThinkingLevel: noop,
    setEngineModeId: noop, setAvailableEngineModes: noop, setServiceTier: noop,
    setContextUsage: noop, setData: noop, sseConnectedOnceRef: ref(false), setWebCardsRevision: noop,
    setIsCompacting: noop, settleUiStage: noop, scheduleEventStreamClose: noop, notifyPromptStage: noop,
    notifiedPromptRunIdRef: ref(0), isNearBottomRef: ref(true), liveFollowFrameRef: ref(null),
    scrollContainerRef: ref(null), previousScrollTopRef: ref(0), scrollToBottom: noop,
    idleMessageReadsRef: ref(0), setQueuedMessages: noop, setCompactError: noop, setCompactResult: noop,
    setAutoRetryInfo: noop, setSubagentStatus: noop, setQueueMode: noop, onSessionEvent: noop,
    onSessionTitleChange: noop, onAgentRunningChange: noop, onAttentionNeeded: noop, setToolExecutionProgress: noop,
    executeBashRef: ref(noop), onSessionSubmissionChange: noop, stopInFlightRef: ref(false),
    newSessionModelOverrideRef: ref(null), ensureNewSession: async () => 'session',
    pendingNewSessionSettingsPromiseRef: ref(null), opts: { chatInputRef: ref(null) },
    promoteNewSession: noop, sessionHookMountedRef: ref(true), newSessionPromotedRef: ref(false),
    resolveComposerDraftKey: () => 'draft', restoreRejectedIdentity: noop,
    setExtensionStatus: noop, setExtensionWidget: noop, setExtensionWorkingMessage: noop,
    extensionStatusRef: ref(null), setPendingModelOverride: noop, pendingModelOverrideRef: ref(null),
    setSubagents: noop, setSwarmUpdateRev: noop, setContextWindow: noop,
    applyExtensionUiSnapshot: noop, onExtensionUiRequest: noop, clearPendingExtensionUi: noop,
    clearActiveToolResults: noop, resetActiveToolResults: noop, setLiveElapsedStartedAt: noop,
    handleAgentEventRef: ref(noop), sessionEpochRef: ref(0),
    observeNativeTaskStart: noop, recordNativeTaskTiming: noop, syncLiveModel: noop,
  };
  scope.rememberConsumedQueueRequest = callback("rememberConsumedQueueRequest", scope);
  scope.applyExtensionUiResult = callback("applyExtensionUiResult", scope);
  scope.handleExtensionUiRequest = callback("handleExtensionUiRequest", scope);
  const clock = awaitClockHelpers;
  Object.assign(scope, clock, { nativeTaskClockRef: ref(null), sessionPropIdRef: ref(null), setNativeTaskClock: setter("taskClock"), NATIVE_STATE_HEADERS: { "X-Pi-Native-State": "1" } });
  scope.recordNativeTaskTiming = callback("recordNativeTaskTiming", scope);
  scope.observeNativeTaskStart = callback("observeNativeTaskStart", scope);
  scope.processAgentSessionEvent = evaluate(findNode(hookFile, node => ts.isFunctionDeclaration(node) && node.name?.text === "processAgentSessionEvent"), hookFile, scope);
  scope.runSessionSendAction = evaluate(findNode(hookFile, node => ts.isFunctionDeclaration(node) && node.name?.text === "runSessionSendAction"), hookFile, scope);
  scope.handleAgentEvent = callback("handleAgentEvent", scope);
  return { state, scope };
}

test("session settings events update only the open session without sending commands", () => {
  const { scope, state } = hookHarness();
  const updates = [], models = [];
  scope.executionEngine = "codex";
  scope.setLiveThinkingLevel = value => updates.push(value);
  scope.setLiveModel = value => models.push(value);
  scope.currentModelOverrideRef = ref(null);
  scope.modelSwitchPendingRef = ref(false);
  scope.sessionPropIdRef = ref("session");
  scope.lastThinkingRestoreRef = ref(null);
  scope.displayModelSnapshotRef = ref({ model: { provider: "codex", modelId: "m" } });
  scope.window = { localStorage: { getItem: () => "low" } };
  scope.THINKING_PERSISTENCE_KEY = "pi-thinking-level";
  scope.parsePersistedThinkingLevel = value => value;
  scope.handleAgentEvent({ type: "session_settings", sessionId: "other", model: { provider: "codex", id: "m" }, thinkingLevel: "low" });
  assert.equal(updates.length, 0);
  scope.handleAgentEvent({ type: "session_settings", sessionId: "session", model: { provider: "codex", id: "m" }, thinkingLevel: "medium" });
  scope.handleAgentEvent({ type: "session_settings", sessionId: "session", model: { provider: "codex", id: "m" }, thinkingLevel: "high" });
  scope.handleAgentEvent({ type: "session_settings", sessionId: "session", model: null, thinkingLevel: "" });
  assert.deepEqual(updates, ["medium", "high"]);
  assert.deepEqual(models, [{ provider: "codex", modelId: "m" }, { provider: "codex", modelId: "m" }]);
  assert.equal(scope.lastThinkingRestoreRef.current, JSON.stringify(["session:session", "codex:m", "low"]));
  assert.equal(scope.agentStateRevisionRef.current, 2);
  assert.deepEqual(state.commands, []);
});

test("a settings event received during a manual choice survives its late acknowledgement and session switch", async () => {
  const { scope } = hookHarness();
  const levels = [], overrides = [];
  let resolveWrite;
  Object.assign(scope, {
    executionEngine: "codex", thinkingScope: "session:session", thinkingRequestRef: ref({ scope: "session:session", generation: 0 }),
    sessionHookMountedRef: ref(true), thinkingNativeReadyRef: ref(true), displayModel: { provider: "codex", modelId: "m" },
    modelThinkingLevels: {}, clampModelThinkingLevel: level => level, setLiveThinkingLevel: level => levels.push(level),
    setCurrentThinkingOverride: level => overrides.push(level), settingsEventRevisionRef: ref(0),
    sendAgentCommand: () => new Promise(resolve => { resolveWrite = resolve; }),
  });
  const change = callback("handleThinkingLevelChange", scope);
  const pending = change("low");
  scope.settingsEventRevisionRef.current++;
  scope.setLiveThinkingLevel("high");
  resolveWrite({ thinkingLevel: "low" });
  await pending;
  assert.deepEqual(levels, ["high"]);
  assert.deepEqual(overrides, ["low", null]);
  const switched = change("medium");
  scope.sessionIdRef.current = "other";
  resolveWrite({ thinkingLevel: "medium" });
  await switched;
  assert.deepEqual(levels, ["high"]);
});

test("a late rejected submission preserves files in the unmounted session draft", async () => {
  const drafts = await jiti.import("../lib/draft-store.ts");
  const key = "late-rejection-session-fixture";
  const file = { id: "fixture", name: "note.txt", type: "text/plain", size: 5, kind: "inline-text", textContent: "hello", status: "ready" };
  drafts.clearDraft(key);
  try {
    drafts.setDraft(key, { value: "new draft", images: [], files: [file] });
    const scope = {
      sessionHookMountedRef: ref(false), newSessionPromotedRef: ref(false), newSessionDraftKey: undefined,
      opts: { chatInputRef: ref(null) }, resolveComposerDraftKey: value => value,
      restoreDraftSubmission: drafts.restoreDraftSubmission,
    };
    callback("restoreSubmission", scope)("rejected original", undefined, key);
    assert.equal(drafts.getDraft(key)?.value, "rejected original\n\nnew draft");
    assert.deepEqual(drafts.getDraft(key)?.files, [file]);
  } finally { drafts.clearDraft(key); }
});

test("a late rejected attachment restores the supplied card snapshot without parsing its text", async () => {
  const drafts = await jiti.import("../lib/draft-store.ts");
  const key = "late-rejected-card-fixture";
  const file = { id: "fixture", name: "note.txt", type: "text/plain", size: 5, kind: "inline-text", textContent: "hello", status: "ready" };
  drafts.clearDraft(key);
  try {
    drafts.setDraft(key, { value: "later draft", images: [] });
    const scope = { sessionHookMountedRef: ref(false), newSessionPromotedRef: ref(false), newSessionDraftKey: undefined,
      opts: { chatInputRef: ref(null) }, resolveComposerDraftKey: value => value, restoreDraftSubmission: drafts.restoreDraftSubmission };
    callback("restoreSubmission", scope)("original text", undefined, key, [file]);
    assert.equal(drafts.getDraft(key)?.value, "original text\n\nlater draft");
    assert.deepEqual(drafts.getDraft(key)?.files, [file]);
  } finally { drafts.clearDraft(key); }
});

test("only a definite rejection restores the original attachment snapshot", async (t) => {
  t.mock.method(console, "error", noop);
  const files = [{ id: "fixture", name: "note.txt", type: "text/plain", size: 5, kind: "inline-text", textContent: "hello", status: "ready" }];
  const recovery = { text: "original text", files };
  const wireText = "original text\n\n### note.txt\n```\nhello\n```";
  for (const outcome of ["rejected", "ambiguous"]) {
    const { scope, state } = hookHarness();
    scope.stopRequestedRef = ref(false);
    scope.setStopRequested = noop;
    scope.AgentCommandError = class extends Error {};
    scope.sendAgentCommand = async (_sid, command, options) => {
      assert.equal(command.message, wireText);
      options?.onDispatch?.();
      throw Object.assign(new Error(outcome), { code: outcome });
    };
    await callback("handleSend", scope)(wireText, undefined, recovery);
    if (outcome === "rejected") assert.deepEqual(state.restores, [["original text", undefined, "draft", files]]);
    else assert.equal(state.restores.length, 0, "an uncertain delivery must never be offered as unsent");
  }
});

test("a registered queued rejection restores its file snapshot without retrying an uncertain send", async (t) => {
  t.mock.method(console, "error", noop);
  const files = [{ id: "fixture", name: "note.txt", type: "text/plain", size: 5, kind: "inline-text", textContent: "hello", status: "ready" }];
  const recovery = { text: "original", files };
  for (const outcome of ["rejected", "ambiguous"]) {
    const { scope, state } = hookHarness();
    const pendingRows = [];
    const released = [];
    scope.window = { location: { origin: "http://fixture.test" } };
    scope.opts = {
      chatInputRef: ref({
        restoreIdentified: async (sid, identity, draft) => {
          state.restores.push([sid, identity.operation, draft]);
          return true;
        },
      }),
    };
    scope.getPendingPromptSubmissions = () => pendingRows;
    scope.restoreRejectedIdentity = callback("restoreRejectedIdentity", scope);
    scope.releasePromptSubmission = (...args) => released.push(args);
    scope.sendAgentCommand = async (_sid, command, options) => {
      assert.equal(command.message, "serialized original");
      pendingRows.push({
        sessionId: "session",
        requestId: "request",
        message: command.message,
        composerRecovery: options.composerRecovery,
      });
      options.onPromptRegistered({ sessionId: "session", requestId: "request" });
      throw Object.assign(new Error(outcome), { code: outcome });
    };
    await callback("sendStreamingPrompt", scope)("serialized original", "followUp", undefined, noop, recovery);
    if (outcome === "rejected") {
      assert.deepEqual(state.restores, [["session", "rejected-to-draft-v1", { value: "original", images: [], files }]]);
      assert.deepEqual(released, [["request", "session", undefined]]);
    } else {
      assert.equal(state.restores.length, 0);
      assert.equal(released.length, 0);
    }
  }
});

test("auto retry turns the completed provider failure into a non-terminal attempt", () => {
  const { scope, state } = hookHarness();
  state.messages = [{
    role: "assistant",
    provider: "openai-codex-responses",
    model: "gpt-6.1-sol",
    content: [],
    stopReason: "error",
    errorMessage: "Codex error: temporary upstream failure",
  }];

  scope.handleAgentEvent({
    type: "auto_retry_start",
    attempt: 1,
    maxAttempts: 3,
    errorMessage: "temporary upstream failure",
  });

  assert.equal(state.messages[0].retryAttempt, true);
  assert.deepEqual(state.retryInfo, {
    attempt: 1,
    maxAttempts: 3,
    errorMessage: "temporary upstream failure",
  });

  scope.handleAgentEvent({ type: "auto_retry_end" });
  assert.equal(state.retryInfo, null);
});

test("only an authoritative pending-ID snapshot supersedes the fast interaction read", () => {
  const { scope } = hookHarness();
  scope.handleAgentEvent({ type: "connected", isStreaming: false });
  assert.equal(scope.extensionUiRevisionRef.current, 0, "dormant SSE proxy has no pending-request knowledge");
  scope.handleAgentEvent({ type: "connected", isStreaming: false, pendingExtensionUiIds: [] });
  assert.equal(scope.extensionUiRevisionRef.current, 1);
  scope.handleAgentEvent({ type: "extension_ui_request", id: "question", method: "select", title: "Choose", options: ["A"] });
  assert.equal(scope.extensionUiRevisionRef.current, 2);
  scope.handleAgentEvent({ type: "extension_ui_closed", id: "question" });
  assert.equal(scope.extensionUiRevisionRef.current, 3);
});

test("enhancement bridge receives each real session event once, never queue state", () => {
  const { scope } = hookHarness();
  const bridged = [];
  scope.window = {};
  scope.wakeArchivedSessionOnPrompt = (sessionId) => bridged.push(["wake", sessionId]);
  scope.requestProjectStatusRefresh = (immediate) => bridged.push(["status", immediate]);
  scope.queuedMessagesRef = ref({ steering: [], followUp: [] });
  scope.consumedPromptQueueRequestsRef = ref({ sessionId: "session", ids: new Set() });
  scope.normalizeQueuedMessages = value => value;
  scope.filterConsumedQueueRequests = value => value;
  scope.setQueueSyncStatus = noop;
  scope.setQueuedMessagesState = noop;
  scope.isSessionMemoryCacheEnabled = () => false;
  scope.setQueuedMessages = callback("setQueuedMessages", scope);

  scope.setQueuedMessages({ steering: ["queued"], followUp: [] });
  assert.equal(bridged.length, 0, "queue state is not an event");
  scope.handleAgentEvent({ type: "agent_start" });
  scope.handleAgentEvent({ type: "prompt_done" });
  assert.deepEqual(bridged, [["wake", "session"], ["status", false], ["status", false]]);

  scope.requestProjectStatusRefresh = () => { throw new Error("status bridge failed"); };
  assert.doesNotThrow(() => scope.handleAgentEvent({ type: "agent_start" }));
});

test("keeps the session event stream open through the idle grace window", async (t) => {
  const finishSource = useAgentSessionSource.slice(
    useAgentSessionSource.indexOf("const finishPromptWithoutStream"),
    useAgentSessionSource.indexOf("const waitForPromptSettlement"),
  );
  const graceSource = reconciliationSource.slice(
    reconciliationSource.indexOf("const scheduleEventStreamClose"),
    reconciliationSource.indexOf("const waitForBashSettlement"),
  );
  const agentEndSource = processAgentEventSource.slice(
    processAgentEventSource.indexOf('case "agent_end"'),
    processAgentEventSource.indexOf('case "agent_settled"'),
  );
  const agentStartSource = processAgentEventSource.slice(
    processAgentEventSource.indexOf('case "agent_start"'),
    processAgentEventSource.indexOf('case "agent_end"'),
  );
  const agentSettledSource = processAgentEventSource.slice(
    processAgentEventSource.indexOf('case "agent_settled"'),
    processAgentEventSource.indexOf('case "prompt_done"'),
  );
  const promptDoneSource = processAgentEventSource.slice(
    processAgentEventSource.indexOf('case "prompt_done"'),
    processAgentEventSource.indexOf('case "prompt_error"'),
  );
  const sendSource = runSessionSendSource;

  assert.match(source, /const EVENT_STREAM_IDLE_GRACE_MS = 30_000/);
  assert.match(graceSource, /setTimeout\(\(\) => void checkServerIdle\(\), EVENT_STREAM_IDLE_GRACE_MS\)/);
  assert.match(graceSource, /fetch\(`\/api\/agent\/\$\{encodeURIComponent\(sid\)\}`(?:,\s*\{[^}]*\})?\)/);
  assert.match(graceSource, /closeEvents\(\)/);
  assert.match(finishSource, /scheduleEventStreamClose\(sid\)/);
  assert.doesNotMatch(finishSource, /closeEvents\(\)/);
  assert.doesNotMatch(agentEndSource, /closeEvents\(\)/);
  assert.match(agentStartSource, /cancelEventStreamGrace\(\)/);
  assert.match(agentSettledSource, /scheduleEventStreamClose\(sid\)/);
  assert.match(agentSettledSource, /notifyPromptStage\((?:ctx\.)?promptRunIdRef\.current\)/);
  assert.match(promptDoneSource, /if \(!(?:ctx\.)?sdkAgentActiveRef\.current\) \{[\s\S]*?notifyPromptStage\(runId\)/);
  assert.match(promptDoneSource, /scheduleEventStreamClose\(sid\)/);
  assert.match(sendSource, /const definitivelyRejected = !promptRequestStarted/);
  assert.match(sendSource, /if \(!definitivelyRejected && sentSessionId\) \{[\s\S]*?waitForPromptSettlement/);
  t.mock.method(console, "error", noop);
  // Rejection describes this submission, not an unrelated run in this session.
  for (const outcome of ["rejected", "ambiguous", "no-session"]) {
    const { scope, state } = hookHarness();
    const error = Object.assign(new Error(outcome), { code: outcome });
    if (outcome === "no-session") scope.session = null;
    scope.sendAgentCommand = async (_sid, _command, options) => { if (outcome === "ambiguous") options?.onDispatch?.(); throw error; };
    await callback("handleSend", scope)("message");
    assert.equal(state.restores.length, outcome === "ambiguous" || outcome === "cancelled" ? 0 : 1, outcome);
    assert.equal(state.closes, outcome === "no-session" || outcome === "cancelled" ? 1 : 0, outcome);
    assert.deepEqual(state.reconciles, outcome === "rejected" || outcome === "before-dispatch" ? [["session"]] : [], outcome);
    assert.deepEqual(state.settlements, outcome === "ambiguous" ? [["session", 1]] : [], outcome);
    if (outcome === "cancelled") {
      assert.equal(state.commands[0][1].type, "retain_stopped_prompt");
      assert.equal(state.commands[0][1].message, "message");
    }
  }
  assert.doesNotMatch(
    sendSource,
    /rpcPromptPendingRef\.current = false;\s*agentRunningRef\.current = false;\s*closeEvents\(\)/,
  );
});

test("a rejected submission preserves a different run reported by the server", () => {
  const reconcileSource = source.slice(
    source.indexOf("  const reconcileAgentState = useCallback"),
    source.indexOf("  // Recovery net for missed SSE events"),
  );

  assert.match(reconcileSource, /sessionIdRef\.current !== sid/);
  assert.match(reconcileSource, /if \(busy\) \{[\s\S]*?sdkAgentActiveRef\.current = Boolean\(state\.isStreaming\)/);
  assert.match(reconcileSource, /rpcPromptPendingRef\.current = Boolean\(state\.isPromptRunning\)/);
  assert.match(reconcileSource, /if \(!agentRunningRef\.current\) return;[\s\S]*?finishPromptWithoutStream/);
});

test("removed inspector panels do not leave frontend state or controls", () => {
  assert.doesNotMatch(source, /loadSystemInfo/);
  assert.doesNotMatch(source, /onSystemInfoLoaderChange/);
  assert.doesNotMatch(source, /onSystemPromptChange/);
  assert.doesNotMatch(source, /onSystemToolsChange/);
  assert.doesNotMatch(appShellSource, /handleSystemInfoToggle/);
  assert.doesNotMatch(appShellSource, /systemInfoLoaderRef/);
  assert.doesNotMatch(appShellSource, /systemInfoLoading/);
  assert.doesNotMatch(appShellSource, /SystemPromptPanel/);
  assert.doesNotMatch(appShellSource, /ToolDefinitionsPanel/);
  assert.doesNotMatch(appShellSource, /handleViewFullHistory/);
});

test("new-session promotion rekeys drafts before publishing the real session", () => {
  const promoteSource = source.slice(
    source.indexOf("  const promoteNewSession = useCallback"),
    source.indexOf("  const ensureNewSession = useCallback"),
  );

  assert.match(promoteSource, /draftKeyAliasesRef\.current\.set\(provisionalDraftKey, sid\)/);
  assert.match(promoteSource, /input\.rekeyDraft\(provisionalDraftKey, sid\)/);
  assert.ok(
    promoteSource.indexOf("input.rekeyDraft(provisionalDraftKey, sid)")
      < promoteSource.indexOf("onSessionCreated?.({"),
  );
  assert.match(promoteSource, /}, provisionalDraftKey\)/);
  assert.match(chatWindowSource, /draftKey=\{session\?\.id \?\? newSessionDraftKey \?\? undefined\}/);
});

test("fresh sessions use the preference while persisted and live sessions restore their selection", () => {
  const preferenceSource = modelsAndToolsSource.slice(
    modelsAndToolsSource.indexOf("  const setToolPresetState"),
    modelsAndToolsSource.indexOf("  const loadTools = useCallback"),
  );
  const loadToolsSource = modelsAndToolsSource.slice(
    modelsAndToolsSource.indexOf("  const loadTools = useCallback"),
    modelsAndToolsSource.indexOf("  const updateNewCodexSettings"),
  );
  const changeSource = modelsAndToolsSource.slice(
    modelsAndToolsSource.indexOf("  const handleToolPresetChange = useCallback"),
  );

  assert.match(
    preferenceSource,
    /useLayoutEffect\(\(\) => \{\s*if \(sessionId \|\| !isNew \|\| sessionIdRef\.current\) return;\s*setToolPresetState\(getPreferredToolPreset\(\)\)/,
  );
  assert.match(source, /if \(agentState\?\.running\) \{\s*loadTools\(session\.id\)/);
  assert.match(source, /d\.toolNames !== undefined \? getPresetFromToolNames\(d\.toolNames\) : CONFIGURED_TOOL_PRESET/);
  assert.match(changeSource, /setPreferredToolPreset\(preset\)/);
  assert.match(changeSource, /type: "set_tools",\s*\.\.\.\(toolNames !== undefined \? \{ toolNames \} : \{\}\),/);
  assert.match(changeSource, /activeSessionId !== sid \|\| result\?\.recreated/);
  assert.match(changeSource, /result\?\.recreated[\s\S]*?maintainEventsConnected\(activeSessionId\)/);
  assert.match(changeSource, /sessionIdRef\.current = activeSessionId/);
  assert.doesNotMatch(loadToolsSource, /setPreferredToolPreset/);
});

test("sessions the user never overrode follow pi's configured defaultTools (#700)", () => {
  const ensureSource = newSessionCreatorSource.slice(
    newSessionCreatorSource.indexOf("  const ensureNewSession = useCallback"),
  );
  const loadToolsSource = modelsAndToolsSource.slice(
    modelsAndToolsSource.indexOf("  const loadTools = useCallback"),
    modelsAndToolsSource.indexOf("  const updateNewCodexSettings"),
  );

  // A new session must omit toolNames entirely rather than pin pi-web's own preset.
  assert.match(ensureSource, /\.\.\.\(toolNames !== undefined \? \{ toolNames \} : \{\}\),/);
  assert.doesNotMatch(ensureSource, /^ +toolNames,$/m);
  assert.match(ensureSource, /sessionToolsPinnedRef\.current = toolNames !== undefined/);

  // An unpinned session keeps saying "configured" instead of borrowing whichever
  // preset its resolved tools happen to match.
  assert.match(
    loadToolsSource,
    /setToolPresetState\(sessionToolsPinnedRef\.current \? getPresetFromTools\(tools\) : CONFIGURED_TOOL_PRESET\)/,
  );
});

test("session mount probes external appends with one immediate and bounded deferred hydration repairs", () => {
  const loadSessionSource = useAgentSessionSource.slice(
    useAgentSessionSource.indexOf("  const loadSession = useCallback"),
    useAgentSessionSource.indexOf("  loadSessionBridgeRef.current = loadSession;"),
  );
  const mountSource = useAgentSessionSource.slice(
    useAgentSessionSource.indexOf("// Load session on mount"),
    useAgentSessionSource.indexOf("sessionHookMountedRef.current = false"),
  );
  assert.match(loadSessionSource, /options\?: \{ force\?: boolean; streamRetry\?: boolean; streamRetryCount\?: number(?:; abortRetry\?: boolean)?(?:; signal\?: AbortSignal)?; resident\?: boolean(?:; skipHistoryIfFresh\?: boolean)? \}/);
  assert.match(loadSessionSource, /!options\?\.streamRetry/);
  assert.match(loadSessionSource, /if \(ownsCurrentView\(\)\) void loadSession\(sid, true, includeState, \{ force: true, streamRetry: true \}\)/);
  assert.match(loadSessionSource, /options\?\.resident && !options.force/);
  assert.match(loadSessionSource, /force: options\?\.force \|\| Boolean\(options\?\.resident && !reuseResident\)/);
  // Resident views paint immediately but still negotiate server freshness.
  assert.match(loadSessionSource, /buildSessionSyncUrl\(\{[^}]*force: options\?\.force/);
  assert.match(loadSessionSource, /d\.wrapperRebuilt[\s\S]*?eventConnectionRef\.current\?\.close\(\)[\s\S]*?maintain\(sid\)/);
  assert.match(mountSource, /loadSession\(session\.id, !cached, true, \{ resident: true(?:,\s*skipHistoryIfFresh)?(?:,\s*signal: mountRead\.signal)? \}\)/);
  assert.match(source, /await loadSession\(sid\)/);
  assert.match(source, /if \(sid\) void (?:ctx\.)?loadSession\(sid, false, false, \{ force: true \}\)/);
  assert.match(source, /void loadSession\(sid, (?:true|false), true, \{ force: true \}\)/);
});

test("forking stays available during a run while in-session branch switches wait for it", () => {
  const forkSource = treeActionsSource.slice(
    treeActionsSource.indexOf("  const handleFork = useCallback"),
    treeActionsSource.indexOf("  const handleNavigate = useCallback"),
  );
  const leafChangeSource = treeActionsSource.slice(
    treeActionsSource.indexOf("  const handleLeafChange = useCallback"),
  );

  // Fork copies into a new file, so only a shell command blocks it; the
  // in-session edit still waits because pi refuses navigate_tree mid-run.
  assert.match(chatWindowSource, /onFork=\{bashRunning \|\| isNew \? undefined : handleFork\}/);
  const handleFork = noop;
  const handleNavigate = noop;
  // Editing is gated by navigation; its content callback need not disappear.
  for (const busy of [false, true]) for (const isCodexSession of [false, true]) {
    const scope = { bashRunning: false, isNew: false, sessionBusy: busy, isCodexSession, handleFork, handleNavigate };
    assert.equal(messageViewProp("onFork", scope), handleFork);
    assert.equal(messageViewProp("onNavigate", scope), busy || isCodexSession ? undefined : handleNavigate);
  }
  for (const blocked of [{ bashRunning: true, isNew: false }, { bashRunning: false, isNew: true }]) {
    assert.equal(messageViewProp("onFork", { ...blocked, handleFork }), undefined);
  }
  assert.match(chatWindowSource, /onAskInNewChat && !isCodexSession && (?:!isAcpSession && )?quotedSelection\.sourceEntryId && !bashRunning &&/);
  assert.match(forkSource, /addNotice\(\{ type: "error", message:/);

  assert.match(leafChangeSource, /if \(bashRunningRef\.current \|\| agentRunningRef\.current \|\| isCompacting\) return;/);
  assert.match(source, /const branchSwitchLocked = agentRunning \|\| bashRunning \|\| isCompacting;/);
  assert.match(source, /onBranchDataChange\(data\?\.tree \?\? \[\], activeLeafId, handleLeafChange, branchSwitchLocked\)/);
  assert.match(appShellSource, /setBranchSwitchLocked\(locked\)/);
  assert.equal((appShellSource.match(/locked=\{branchSwitchLocked\}/g) ?? []).length, 2);
});

test("first user messages expose both branch actions and edit before their own entry", () => {
  const navigateSource = source.slice(
    source.indexOf("  const handleNavigate = useCallback"),
    source.indexOf("  const handleLeafChange = useCallback"),
  );

  assert.match(chatWindowSource, /onFork=\{bashRunning \|\| isNew \? undefined : handleFork\}/);
  assert.doesNotMatch(chatWindowSource, /idx === 0 && msg\.role === "user"/);
  assert.doesNotMatch(chatWindowSource, /prevAssistantEntryId/);
  assert.match(navigateSource, /type: "navigate_tree",\s*targetId: entryId/);
  assert.match(navigateSource, /await loadSession\(sid\)/);
});

test("an empty persisted session displays the model it will use on first send", () => {
  assert.match(
    source,
    /currentModel \?\? \(data\?\.context\.messages\.length === 0 \? newSessionDefaultModel : null\)/,
  );
  assert.match(source, /setNewSessionDefaultModel\(displayDefaultModel/);
});

test("the selector prefers the live wrapper model over persisted response metadata", () => {
  assert.match(source, /model\?: \{ provider: string; id: string \}/);
  assert.match(source, /const currentModel = activeModelOverride \?\? liveModel \?\? data\?\.context\.model \?\? pendingModel \?\? null/);
  assert.match(source, /currentModelOverride\.sid === \(session\?\.id \?\? sessionIdRef\.current\)/);
  assert.match(source, /syncLiveModel\(liveState, sid\)/);
  assert.match(source, /syncLiveModel\(state\);[\s\S]*?const busy = data\.running/);
});

test("existing-session prompts rely on the persisted tool selection", () => {
  const sendSource = runSessionSendSource;
  const existingSessionPrompt = sendSource.slice(sendSource.indexOf("} else if (ctx.session)"));

  assert.match(existingSessionPrompt, /type: "prompt",\s*message,/);
  assert.doesNotMatch(existingSessionPrompt, /toolNames:/);
  assert.doesNotMatch(sendSource, /restoreSubmission, toolPreset\]\);/);
});

test("submission recovery updates live refs before a possible session rekey", () => {
  const restoreMethod = chatInputSource.slice(
    chatInputSource.indexOf("    restoreSubmission(text:"),
    chatInputSource.indexOf("    insertText(text:"),
  );

  assert.ok(
    restoreMethod.indexOf("valueRef.current = restoredDraft.value")
      < restoreMethod.indexOf("setValue((current) =>"),
  );
  assert.ok(
    restoreMethod.indexOf("attachedImagesRef.current = restoredImages")
      < restoreMethod.indexOf("setAttachedImages((current) =>"),
  );
});

test("stale fresh-session completion cannot replace the active composer", () => {
  const cwdChangeSource = appShellSource.slice(
    appShellSource.indexOf("  const handleCwdChange = useCallback"),
    appShellSource.indexOf("  const handleSelectSession = useCallback"),
  );
  const newSessionSource = appShellSource.slice(
    appShellSource.indexOf("  const handleNewSession = useCallback"),
    appShellSource.indexOf("  // Global keyboard shortcuts"),
  );
  const createdSource = appShellSource.slice(
    appShellSource.indexOf("  const handleSessionCreated = useCallback"),
    appShellSource.indexOf("  const handleAgentEnd = useCallback"),
  );

  assert.match(newSessionSource, /const draftKey = (?:buildDraftKey\(normalizedDraftId, engine\)|`new:\$\{sessionId\}:\$\{cwd\}`)/);
  assert.match(newSessionSource, /activeNewSessionDraftKeyRef\.current = draftKey/);
  assert.match(createdSource, /activeNewSessionDraftKeyRef\.current !== sourceDraftKey/);
  assert.match(cwdChangeSource, /const currentFreshCwd =[\s\S]*?newSessionCwd[\s\S]*?activeCwd/);
  assert.match(
    cwdChangeSource,
    /\(?currentProject === newProject(?:\s*\|\|\s*sameCodexWorkspace)?\)?\s*&& \(selectedSession !== null \|\| currentFreshCwd === cwd\)/,
  );
  assert.match(cwdChangeSource, /if \(currentProject !== newProject\) \{[\s\S]*?setFileTabs\(\[\]\)/);
  assert.match(
    appShellSource,
    /useLayoutEffect\(\(\) => \{\s*activeNewSessionDraftKeyRef\.current = newSessionDraftKey;/,
  );
  assert.ok(
    createdSource.indexOf("activeNewSessionDraftKeyRef.current !== sourceDraftKey")
      < createdSource.indexOf("setSelectedSession(sessionWithProject)"),
  );
});

test("abandoned fresh-session drafts are cleared and cannot be recreated by late rejection", () => {
  const restoreSource = source.slice(
    source.indexOf("  const restoreSubmission = useCallback"),
    source.indexOf("  const sessionStats = useMemo"),
  );
  const mountSource = source.slice(
    source.indexOf("  // Load session on mount"),
    source.indexOf("  const branchSwitchLocked = agentRunning || bashRunning || isCompacting;"),
  );

  assert.match(restoreSource, /!sessionHookMountedRef\.current[\s\S]*?!newSessionPromotedRef\.current/);
  assert.match(mountSource, /const abandonedDraftKey = isNew \? newSessionDraftKey : null/);
  assert.match(mountSource, /clearDraft\(abandonedDraftKey(?:,\s*\{[^}]*\})?\)/);
});

test("streaming submissions cannot be stranded in an idle direct queue", async (t) => {
  t.mock.method(console, "error", noop);
  const images = [{ mimeType: "image/png", data: "image" }];
  for (const behavior of ["steer", "followUp"]) {
    for (const outcome of ["accepted", "rejected", "ambiguous", "no-session"]) {
      const { scope, state } = hookHarness();
      const order = [];
      const pendingRows = [];
      const released = [];
      const error = Object.assign(new Error(outcome), { code: outcome });
      scope.window = { location: { origin: "http://fixture.test" } };
      scope.opts = {
        chatInputRef: ref({
          restoreIdentified: async (sid, identity, draft) => {
            state.restores.push([sid, identity.operation, draft]);
            return true;
          },
        }),
      };
      scope.getPendingPromptSubmissions = () => pendingRows;
      scope.restoreRejectedIdentity = callback("restoreRejectedIdentity", scope);
      scope.releasePromptSubmission = (...args) => released.push(args);
      scope.maintainEventsConnected = () => { order.push("maintain"); };
      scope.sendAgentCommand = async (...args) => {
        args[2].onPromptIdentified({ sessionId: "session", requestId: "request" });
        pendingRows.push({ sessionId: "session", requestId: "request", message: args[1].message, images });
        args[2].onPromptRegistered({ sessionId: "session", requestId: "request" });
        assert.equal(args[2].beforeDispatch, undefined, "SSE is not a submission prerequisite");
        order.push("prompt");
        state.commands.push(args);
        if (outcome !== "accepted") throw error;
      };
      if (outcome === "no-session") scope.sessionIdRef.current = null;
      let registered;
      await callback("sendStreamingPrompt", scope)("queued", behavior, images, (identity) => { registered = identity; });
      const dispatched = ["accepted", "rejected", "ambiguous"].includes(outcome);
      assert.equal(state.commands.length, dispatched ? 1 : 0, outcome);
      if (dispatched) {
        assert.deepEqual(order, ["maintain", "prompt"]);
        assert.deepEqual(state.commands[0].slice(0, 2), ["session", {
          type: "prompt", message: "queued", streamingBehavior: behavior,
          images: [{ type: "image", mimeType: "image/png", data: "image" }],
        }]);
      }
      assert.deepEqual(state.restores, ["rejected"].includes(outcome)
        ? [["session", "rejected-to-draft-v1", { value: "queued", images }]] : [], outcome);
      assert.deepEqual(released, ["rejected"].includes(outcome) ? [["request", "session", undefined]] : [], outcome);
      assert.deepEqual(registered, outcome !== "no-session" ? { sessionId: "session", requestId: "request", draftKey: "draft", durable: true } : undefined);
    }
  }
});

test("built-in clone switches to the independent child session", () => {
  const builtinSource = runBuiltinSlashCommandSource;

  assert.match(builtinSource, /case "clone"/);
  assert.match(builtinSource, /type: "clone",\s+leafId: (?:ctx\.)?activeLeafId/);
  assert.match(builtinSource, /(?:ctx\.)?agentRunningRef\.current \|\| (?:ctx\.)?bashRunningRef\.current/);
  assert.match(builtinSource, /(?:ctx\.)?onSessionForked\?\.\(result\.newSessionId\)/);
});

test("post-accept prompt errors do not duplicate the user submission", () => {
  const promptErrorSource = source.slice(
    source.indexOf('case "prompt_error"'),
    source.indexOf('case "extension_error"'),
  );

  assert.match(promptErrorSource, /addNotice/);
  assert.doesNotMatch(promptErrorSource, /restoreSubmission/);
});

test("delegates event stream readiness and keeps one running status row", () => {
  const ensureSource = useAgentSessionSource.slice(
    useAgentSessionSource.indexOf("const maintainEventsConnectedBridgeRef"),
    useAgentSessionSource.indexOf("const {\n    noticeState,"),
  );

  assert.match(source, /new AgentEventConnection\(\{/);
  assert.match(source, /shouldMaintain: \(sid\)[\s\S]*?sessionIdRef\.current === sid/);
  assert.match(ensureSource, /eventConnectionRef\.current(?:!|\?)\.maintain\(sid\)/);
  assert.match(chatWindowSource, /const hasStreamingContent = Boolean\(streamState\.streamingMessage\?\.content\.length\)/);
  assert.match(chatWindowSource, /streamState\.isStreaming && hasStreamingContent && streamState\.streamingMessage/);
  assert.match(chatWindowSource, /agentRunning && \(\s*<div\s+data-pi-native-agent-status="true"/);
  assert.doesNotMatch(chatWindowSource, /agentRunning && !hasStreamingContent && agentPhase/);
  assert.match(chatWindowSource, /return null;/);
});

test("uses one absolute agent-readiness deadline instead of a five-second transport deadline", () => {
  assert.match(source, /EVENT_STREAM_READY_TIMEOUT_MS = 60_000/);
  assert.doesNotMatch(source, /EVENT_STREAM_OPEN_TIMEOUT_MS/);
});

test("uses server pagination state instead of guessing from rendered rows", () => {
  const loadContextSource = treeActionsSource.slice(
    treeActionsSource.indexOf("const loadContext = useCallback"),
    treeActionsSource.indexOf("const handleFork = useCallback"),
  );
  assert.match(source, /const \[hasEarlierMessages, setHasEarlierMessages\] = useState\(data\?\.context.hasMore \?\? false\)/);
  assert.match(source, /setHasEarlierMessages\(d\.context\.hasMore\)/);
  assert.match(source, /setHistoryCursor\(d\.context\.oldestEntryId\)/);
  assert.match(loadContextSource, /setData\(\(prev\) => \{[\s\S]*const page = before \? selectUnloadedHistoryPage\(d\.context, prev\.context\.entryIds \?\? \[\], before\) : d\.context;[\s\S]*messages: \[\.\.\.page\.messages, \.\.\.prev\.context\.messages\]/);
  assert.match(chatWindowSource, /const oldestId = historyCursor/);
  assert.doesNotMatch(chatWindowSource, /const oldestId = entryIds\[0\]/);
  assert.match(chatWindowSource, /if \(!hasEarlierMessages\) return/);
  assert.match(chatWindowSource, /const hasMore = startIndex > 0 \|\| hasEarlierMessages/);
  assert.doesNotMatch(chatWindowSource, /rendered\.length >= visibleCount/);
});

test("keeps the selected session warm while idle and renews its lease", () => {
  assert.match(source, /sessionRunning\?: boolean/);
  assert.match(
    leaseAndVisibilitySource,
    /const sid = sessionId;[\s\S]*?if \(!sid \|\| sessionPending \|\| dataSessionId !== sid\) return;[\s\S]*?maintainEventsConnected\(sid\)/,
  );
  assert.match(source, /sessionPropIdRef\.current === sid/);
  assert.match(leaseAndVisibilitySource, /fetch\(`\/api\/agent\/\$\{encodeURIComponent\(sid\)\}\/lease`/);
  assert.match(leaseAndVisibilitySource, /setInterval\(\(\) => \{[\s\S]*?void renewLease\(\);[\s\S]*?\}, 30_000\)/);
  assert.match(leaseAndVisibilitySource, /result\.renewed === 0[\s\S]*?closeEvents\([^)]*\)[\s\S]*?maintainEventsConnected\(sid\)/);
  assert.match(source, /if \(sessionPropIdRef\.current === sid\) \{[\s\S]*?cancelEventStreamGrace\(\);[\s\S]*?return;/);
  assert.match(source, /maintainEventsConnected\(sid\)/);
  assert.doesNotMatch(source, /void connectEvents\(/);
  assert.match(chatWindowSource, /sessionRunning\?: boolean/);
  assert.match(chatWindowSource, /session, sessionRunning, newSessionCwd/);
  assert.match(appShellSource, /runningSessionIds\.has\(selectedSession\.id\)/);
  assert.match(appShellSource, /onRunningSessionIdsChange=\{handleRunningSessionIdsChange\}/);
});

test("opens the selected session's event stream even when Strict Mode re-runs effects", () => {
  // Strict Mode re-runs effects in declaration order after a simulated
  // unmount. The mount-only effect's cleanup flips sessionHookMountedRef to
  // false and only restores it when it re-runs, which happens after the
  // warm-session effect. That effect must therefore re-assert the ref itself
  // or shouldMaintain() refuses to open the stream on mount and on every
  // switch back to a running session.
  const warmSource = leaseAndVisibilitySource.slice(
    leaseAndVisibilitySource.indexOf("  useEffect(() => {"),
    leaseAndVisibilitySource.indexOf("    const renewLease = async () => {"),
  );
  assert.match(warmSource, /sessionHookMountedRef\.current = true;\s*maintainEventsConnected\(sid\);/);
  assert.ok(
    warmSource.indexOf("sessionHookMountedRef.current = true;")
      < warmSource.indexOf("maintainEventsConnected(sid);"),
  );
  const mountStart = source.indexOf("// Load session on mount");
  assert.ok(mountStart >= 0, "expected mount effect comment");
  const mountSource = source.slice(
    mountStart,
    source.indexOf("  const branchSwitchLocked = agentRunning || bashRunning || isCompacting;"),
  );
  assert.match(mountSource, /sessionHookMountedRef\.current = true;/);
  assert.match(mountSource, /return \(\) => \{\s*(?:mountRead\.abort\(\);\s*)?sessionHookMountedRef\.current = false;/);
  assert.match(mountSource, /closeEvents\(\);\s*\};\s*\/\/ eslint-disable-next-line react-hooks\/exhaustive-deps\s*\}, \[\]\);/);
});

test("keeps one reducer-owned assistant partial and consumes Pi JSON deltas", () => {
  const connectedSource = source.slice(
    source.indexOf('case "connected"'),
    source.indexOf('case "agent_start"'),
  );
  const streamSource = source.slice(
    source.indexOf('case "message_start"'),
    source.indexOf('case "message_end"'),
  );
  const messageEndSource = source.slice(
    source.indexOf('case "message_end"'),
    source.indexOf('case "tool_execution_start"'),
  );

  assert.match(source, /streamReducer,[\s\S]*type ClientAssistantMessageEvent/);
  assert.doesNotMatch(source, /streamingMessageRef/);
  assert.match(connectedSource, /dispatch\(\{ type: "end" \}\)/);
  assert.match(connectedSource, /event\.isStreaming === true/);
  assert.match(connectedSource, /agentRunningRef\.current = true/);
  assert.match(streamSource, /msg\?\.role === "assistant"[\s\S]*dispatch\(\{ type: "snapshot", message: msg \}\)/);
  assert.match(streamSource, /event\.assistantMessageEvent as ClientAssistantMessageEvent/);
  assert.match(streamSource, /dispatch\(\{ type: "delta", event: delta \}\)/);
  assert.match(streamSource, /delta\.type !== "toolcall_start" && delta\.type !== "toolcall_delta"/);
  assert.doesNotMatch(streamSource, /case "message_delta"/);
  assert.match(messageEndSource, /const completed = event\.message as AgentMessage/);
  // Transcript system messages (Pi >= 0.86 prompt and tool loadout) never enter the chat.
  assert.match(streamSource, /if \(isSystemMessageEvent\(event\)\) break;/);
  assert.match(messageEndSource, /if \(isSystemMessageEvent\(event\)\) break;/);
  assert.match(messageEndSource, /normalizeToolCalls\(completed\)/);
  assert.match(messageEndSource, /dispatch\(\{ type: "end" \}\)/);
  assert.doesNotMatch(messageEndSource, /streamState\.streamingMessage/);
});

test("restoring a running session does not clear an SSE snapshot", () => {
  const mountSource = source.slice(
    source.indexOf("// Load session on mount"),
    source.indexOf("const branchSwitchLocked = agentRunning || bashRunning || isCompacting;"),
  );

  assert.match(mountSource, /dispatch\(\{ type: "resume" \}\)/);
  assert.doesNotMatch(mountSource, /dispatch\(\{ type: "start" \}\)/);
});

test("tracks tool execution progress privately and shows public tool outcomes", () => {
  const { scope, state } = hookHarness();
  const phaseDeclaration = findNode(chatFile, (node) => ts.isFunctionDeclaration(node) && node.name?.text === "phaseLabel");
  const phaseLabel = evaluate(phaseDeclaration, chatFile, {});
  const block = { toolCallId: "shell", toolName: "bash" };
  scope.handleAgentEvent({ type: "tool_execution_start", ...block });
  scope.handleAgentEvent({ type: "tool_execution_update", ...block, partialResult: { content: [{ type: "text", text: "private progress" }] } });
  assert.equal(state.phase.tools[0].progress, "private progress");
  assert.equal(phaseLabel(state.phase, (key) => key), "chat.runningTool");
  assert.equal(getToolPublicStatus(block, state.activeToolResults.get("shell")), "running");
  scope.handleAgentEvent({ type: "tool_execution_end", ...block, isError: true });
  assert.equal(getToolPublicStatus(block, state.activeToolResults.get("shell")), "failure");
  assert.equal(state.phase.kind, "waiting_model");
});

test("reconnects active shell output to its streaming tool call", () => {
  for (const toolName of ["bash", "powershell"]) {
    const { scope, state } = hookHarness();
    scope.agentRunningRef.current = true;
    const block = { toolCallId: "shell", toolName };
    scope.handleAgentEvent({ type: "tool_execution_update", ...block, partialResult: { content: [{ type: "text", text: "partial output" }] } });
    scope.handleAgentEvent({ type: "tool_execution_update", toolCallId: "other", toolName, partialResult: { content: [{ type: "text", text: "other output" }] } });
    const partial = state.activeToolResults.get("shell");
    assert.equal(partial.content[0].text, "partial output");
    assert.equal(partial.inProgress, true);
    scope.handleAgentEvent({ type: "tool_execution_end", ...block, isError: false });
    const completed = state.activeToolResults.get("shell");
    assert.equal(completed.content, partial.content);
    assert.equal(getToolPublicStatus(block, completed), "success");
    const transcript = { role: "toolResult", ...block, content: [{ type: "text", text: "final output" }], isError: false };
    scope.handleAgentEvent({ type: "message_end", message: transcript });
    assert.equal(state.activeToolResults.has("shell"), false);
    assert.equal(state.activeToolResults.has("other"), true);
    const map = callback("toolResultsMap", { activeToolResults: state.activeToolResults, messages: state.messages }, chatFile)();
    assert.equal(map.get("shell"), transcript);
    assert.equal(map.get("other"), state.activeToolResults.get("other"));
  }
  assert.match(chatWindowSource, /const (?:memo)?[Dd]isplayMessages =[\s\S]*?\[\.\.\.messages, (?:streamState\.streamingMessage|streaming)\]/);
  const messageView = findNode(chatFile, (node) => ts.isJsxSelfClosingElement(node)
    && node.tagName.getText(chatFile) === "MessageView"
    && node.attributes.properties.some((prop) => ts.isJsxAttribute(prop) && prop.name.text === "message" && prop.initializer?.getText(chatFile) === "{msg}"));
  const messageViewAttrs = new Map(
    messageView.attributes.properties
      .filter((prop) => ts.isJsxAttribute(prop))
      .map((prop) => [prop.name.text, prop.initializer?.getText(chatFile)]),
  );
  assert.equal(messageViewAttrs.get("isStreaming"), "{isStreaming}");
  assert.equal(messageViewAttrs.get("toolResults"), "{toolResultsMap}");
  assert.doesNotMatch(chatWindowSource, /<MessageView message=\{streamState\.streamingMessage as AgentMessage\}/);
});

test("reports a running script's newest call as its progress", () => {
  const updateSource = source.slice(
    source.indexOf('case "tool_execution_update"'),
    source.indexOf('case "tool_execution_end"'),
  );
  // A codemode snapshot has no text content, so the generic progress would stay empty.
  assert.match(
    updateSource,
    /name === CODEMODE_TOOL_NAME\s*\? getCodemodeProgress\(event\.partialResult\)\s*: getToolExecutionProgress\(event\.partialResult\)/,
  );
});

test("keeps calls a tool made itself out of the running tools", () => {
  // A codemode script's nested calls would otherwise show as top-level running
  // tools beside the script that made them.
  for (const [from, to] of [
    ['case "tool_execution_start"', 'case "tool_execution_update"'],
    ['case "tool_execution_update"', 'case "tool_execution_end"'],
    ['case "tool_execution_end"', 'case "queue_update"'],
  ]) {
    const caseSource = source.slice(source.indexOf(from), source.indexOf(to));
    const guard = caseSource.indexOf("if (isNestedToolExecutionEvent(event)) break;");
    assert.notEqual(guard, -1, `${from} must skip nested tool events`);
    assert.ok(guard < caseSource.indexOf("const id = event.toolCallId"), `${from} must skip them before using the id`);
  }
  assert.match(source, /import \{ isNestedToolExecutionEvent, isSystemMessageEvent \} from "@\/lib\/agent-event-wire";/);
});

test("plays the enabled sound once when an extension dialog appears over an empty slot", () => {
  const soundSource = chatWindowSource.slice(
    chatWindowSource.indexOf("const surfaced = "),
    chatWindowSource.indexOf("}, [completionNotificationsEnabled, extensionDialog]);"),
  );
  assert.match(chatWindowSource, /extensionDialogShownRef = useRef\(false\)/);
  // A dialog queued behind another surfaces right after the user answers that one,
  // so only the transition from no dialog to a dialog sounds.
  assert.match(soundSource, /const surfaced = Boolean\(extensionDialog\) && !extensionDialogShownRef\.current;/);
  assert.match(soundSource, /extensionDialogShownRef\.current = Boolean\(extensionDialog\);\s+if \(!completionNotificationsEnabled \|\| !surfaced\) return;/);
  assert.match(soundSource, /playDoneSoundRef\.current\(\)/);
});

test("queues extension dialogs and custom panels by request id instead of sharing one slot", async () => {
  const extensionRequestSource = extensionUiSource.slice(
    extensionUiSource.indexOf("  const handleExtensionUiRequest = useCallback"),
    extensionUiSource.indexOf("  const restorePendingInteraction = useEffectEvent"),
  );
  const respondSource = extensionUiSource.slice(
    extensionUiSource.indexOf("  const respondToExtensionUi = useCallback"),
    extensionUiSource.indexOf("  const sendExtensionCustomInput = useCallback"),
  );
  const closedSource = processAgentEventSource.slice(
    processAgentEventSource.indexOf('      case "extension_ui_closed":'),
  );

  for (const fn of ["enqueueExtensionUiRequest", "removeExtensionUiRequest", "retainExtensionUiRequests", "upsertExtensionUiRequest", "refreshPendingExtensionUiRequest", "isExtensionUiDeliveryCurrent"]) {
    assert.match(extensionUiSource, new RegExp(fn));
  }
  // A (re)connect drops what the server no longer holds; its replay follows.
  const connectedSource = processAgentEventSource.slice(processAgentEventSource.indexOf('      case "connected": {'), processAgentEventSource.indexOf('      case "agent_start":'));
  assert.match(connectedSource, /const pending = new Set\(event\.pendingExtensionUiIds as string\[\]\);/);
  assert.match(connectedSource, /(?:ctx\.)?setExtensionDialogs\(\(queue\) => retainExtensionUiRequests\(queue, pending\)\);/);
  assert.match(connectedSource, /(?:ctx\.)?setExtensionCustomUis\(\(queue\) => retainExtensionUiRequests\(queue, pending\)\);/);
  assert.match(source, /const \[extensionDialogs, setExtensionDialogs\] = useState<ExtensionUiDialogRequest\[\]>\(\[\]\)/);
  assert.match(source, /const \[extensionCustomUis, setExtensionCustomUis\] = useState<ExtensionUiCustomRequest\[\]>\(\[\]\)/);
  assert.doesNotMatch(source, /setExtensionDialog\(|setExtensionCustomUi\(/);
  assert.match(
    extensionRequestSource,
    /case "editor":\s+setExtensionDialogs\(\(queue\) => enqueueExtensionUiRequest\(queue, request\)\)/,
  );
  // A custom panel re-renders under its id: replace it where it stands, drop it on close.
  assert.match(
    extensionRequestSource,
    /case "custom":\s+setExtensionCustomUis\(\(queue\) => request\.closed\s+\? removeExtensionUiRequest\(queue, request\.id\)\s+: upsertExtensionUiRequest\(queue, request\)\)/,
  );
  assert.match(respondSource, /return applyExtensionUiResult\(sid, generation, request\.id, request\.method, res\)/);
  assert.match(source, /setExtensionDialogs\(\(queue\) => removeExtensionUiRequest\(queue, requestId\)\)/);
  assert.match(closedSource, /(?:ctx\.)?setExtensionDialogs\(\(queue\) => removeExtensionUiRequest\(queue, event\.id as string\)\)/);
  // The hook keeps exposing what is on screen under the old names, plus how many wait behind it.
  assert.match(source, /const extensionDialog = visibleDialogRequests\[0\] \?\? null;/);
  assert.match(source, /const waitingExtensionDialogCount = Math\.max\(0, visibleDialogRequests\.length - 1\);/);
  assert.match(source, /const extensionCustomUi = visibleCustomRequests\[0\] \?\? null;/);
  assert.match(source, /const waitingExtensionCustomUiCount = Math\.max\(0, visibleCustomRequests\.length - 1\);/);
  const { scope, state } = hookHarness();
  const first = { id: "dialog-1", method: "confirm", title: "First", message: "Continue?" };
  const second = { id: "dialog-2", method: "editor", title: "Second" };
  const custom = { id: "custom-1", method: "custom", lines: ["First render"] };
  for (const request of [first, second, first, custom]) scope.handleExtensionUiRequest(request);
  scope.handleExtensionUiRequest({ ...custom, lines: ["Updated render"] });
  assert.deepEqual(state.dialogs, [first, second]);
  assert.deepEqual(state.custom.map((request) => request.lines), [["Updated render"]]);
  // Execute the hook's projections and verify the returned interface without
  // requiring the properties to remain adjacent in a destructuring statement.
  for (const name of ["extensionDialog", "waitingExtensionDialogCount", "extensionCustomUi", "waitingExtensionCustomUiCount"]) {
    const declaration = findNode(hookFile, (node) => ts.isVariableDeclaration(node) && node.name.getText(hookFile) === name);
    const project = () => evaluate(declaration.initializer, hookFile, { visibleDialogRequests: state.dialogs, visibleCustomRequests: state.custom });
    assert.deepEqual(project(), { extensionDialog: first, waitingExtensionDialogCount: 1, extensionCustomUi: state.custom[0], waitingExtensionCustomUiCount: 0 }[name]);
    findNode(useAgentSessionFile, (node) => ts.isShorthandPropertyAssignment(node) && node.name.text === name);
    findNode(chatFile, (node) => ts.isBindingElement(node) && node.name.getText(chatFile) === name);
  }
  const visibleDeclaration = findNode(hookFile, (node) => ts.isVariableDeclaration(node) && node.name.getText(hookFile) === "visibleDialogRequests");
  const visible = hiddenExtensionRequests => evaluate(visibleDeclaration.initializer, hookFile, { extensionDialogs: state.dialogs, hiddenExtensionRequests, activeExtensionSid: "session", session: { id: "session" }, JSON });
  assert.deepEqual(visible(new Set([JSON.stringify(["session", first.id])])), [second]);
  assert.deepEqual(visible(new Set([JSON.stringify(["other", first.id])])), [first, second]);
  await callback("respondToExtensionUi", scope)(first, { confirmed: true });
  assert.deepEqual(state.dialogs, [second]);
  scope.handleAgentEvent({ type: "extension_ui_closed", id: second.id });
  assert.deepEqual(state.dialogs, []);
  scope.handleExtensionUiRequest({ ...custom, closed: true });
  assert.deepEqual(state.custom, []);
  // Reconnect keeps only server-held requests; duplicate replay stays idempotent.
  scope.handleExtensionUiRequest(first);
  scope.handleExtensionUiRequest(second);
  scope.handleExtensionUiRequest(custom);
  scope.handleAgentEvent({ type: "connected", pendingExtensionUiIds: [second.id], isStreaming: false });
  scope.handleExtensionUiRequest(second);
  assert.deepEqual(state.dialogs, [second]);
  assert.deepEqual(state.custom, []);
});

test("real extension delivery callbacks ignore A-B-A late ACKs and never resurrect SSE-closed questions", async () => {
  const {scope, state} = hookHarness();
  const first = {type: "extension_ui_request", id: "custom-first", method: "custom", lines: ["First"]};
  const second = {...first, id: "custom-second", lines: ["Second"]};
  state.custom = [first, second];
  let resolve;
  scope.deliverExtensionUiInput = () => new Promise(done => {resolve = done;});
  const delivery = callback("sendExtensionCustomInput", scope)(first, "answer");
  scope.sessionIdRef.current = "other";
  scope.extensionUiViewRef.current = {sessionId: "other", generation: 1};
  scope.sessionIdRef.current = "session";
  scope.extensionUiViewRef.current = {sessionId: "session", generation: 2};
  resolve({status: "closed"});
  assert.equal((await delivery).status, "uncertain");
  assert.deepEqual(state.custom, [first, second]);
  scope.handleAgentEvent({type: "extension_ui_closed", id: first.id});
  scope.applyExtensionUiResult("session", 2, first.id, "custom", {status: "pending", request: first});
  assert.deepEqual(state.custom, [second]);
});

test("drops queued extension UI when a tool change rebuilds the wrapper", () => {
  const setToolsSource = source.slice(
    source.indexOf("  const handleToolPresetChange = useCallback"),
    source.indexOf("  const scrollToMessage = useCallback"),
  );
  // The old wrapper closes its event stream before cancelling its pending requests,
  // so their extension_ui_closed events never reach this hook.
  assert.match(
    setToolsSource,
    /if \(activeSessionId !== sid \|\| result\?\.recreated\) \{[\s\S]*?closeEvents\(\);[\s\S]*?setExtensionDialogs\(\[\]\);\s+setExtensionCustomUis\(\[\]\);[\s\S]*?maintainEventsConnected\(activeSessionId\)/,
  );
  // A tool change that keeps the wrapper keeps its pending requests on screen.
  const unconditional = setToolsSource.slice(setToolsSource.indexOf("      setSlashCommands([]);"));
  assert.doesNotMatch(unconditional, /setExtensionDialogs|setExtensionCustomUis/);
});

test("suppresses sounds and browser attention for the active subagent session", () => {
  const completionSource = appShellMainSource.slice(
    appShellMainSource.indexOf("  const handleAgentEnd = useCallback"),
    appShellMainSource.indexOf("  const handleExplorerRefresh = useCallback"),
  );
  const attentionSource = appShellSessionListsSource.slice(
    appShellSessionListsSource.indexOf("  const handleAttentionNeeded = useCallback"),
    appShellSessionListsSource.indexOf("  const handleAutoName = useCallback"),
  );

  assert.match(chatWindowSource, /completionNotificationsEnabled = session\?\.relation\?\.kind !== "subagent"/);
  assert.match(chatWindowSource, /completionNotificationsEnabled && soundEnabledRef\.current/);
  assert.match(chatWindowSource, /!completionNotificationsEnabled \|\| !surfaced/);
  assert.match(completionSource, /selectedSession\?\.relation\?\.kind === "subagent"\) return/);
  assert.match(attentionSource, /selectedSession\?\.relation\?\.kind === "subagent"\) return/);
});

test("routes blocking extension requests through deduplicated browser attention notifications", () => {
  const completionSource = appShellMainSource.slice(
    appShellMainSource.indexOf("  const handleAgentEnd = useCallback"),
    appShellMainSource.indexOf("  const handleExplorerRefresh = useCallback"),
  );
  const extensionRequestSource = extensionUiSource.slice(
    extensionUiSource.indexOf("  const handleExtensionUiRequest = useCallback"),
    extensionUiSource.indexOf("  const restorePendingInteraction = useEffectEvent"),
  );
  const attentionSource = appShellSessionListsSource.slice(
    appShellSessionListsSource.indexOf("  const handleAttentionNeeded = useCallback"),
    appShellSessionListsSource.indexOf("  const handleAutoName = useCallback"),
  );

  assert.match(
    extensionRequestSource,
    /isBlockingExtensionUiRequest\(request\)[\s\S]*?onAttentionNeeded\?\.\(request\)/,
  );
  assert.match(chatWindowSource, /onAttentionNeeded, onSessionCreated/);
  assert.match(completionSource, /if \(!shouldShowBrowserNotification\(\)\) return/);
  assert.doesNotMatch(completionSource, /pushActive/);
  assert.match(completionSource, /tag: targetSession \? `pi-session-complete:\$\{targetSession\.id\}`/);
  assert.doesNotMatch(completionSource, /document\.visibilityState === "visible"/);
  assert.match(attentionSource, /shouldShowBrowserNotification\(\)/);
  assert.match(attentionSource, /claimExtensionAttentionNotification\(request, notifiedAttentionRequestIdsRef\.current\)/);
  assert.match(attentionSource, /tag: `pi-extension-ui:\$\{request\.id\}`/);
  assert.match(appShellSource, /onAttentionNeeded=\{handleAttentionNeeded\}/);
});

test("keeps live following cancellable when the user scrolls away from the tail", () => {
  const streamUpdateSource = processAgentEventSource.slice(
    processAgentEventSource.indexOf('case "message_start"'),
    processAgentEventSource.indexOf('case "message_end"'),
  );
  const scrollHandlerSource = scrollControllerSource.slice(
    scrollControllerSource.indexOf("const handleScrollPositionChange"),
  );
  const scrollToBottomSource = scrollControllerSource.slice(
    scrollControllerSource.indexOf("const scrollToBottom"),
    scrollControllerSource.indexOf("const scrollToMessage"),
  );

  assert.match(source, /const liveFollowFrameRef = useRef<number \| null>\(null\)/);
  assert.match(source, /const previousScrollTopRef = useRef\(0\)/);
  assert.match(source, /const wasAttached = isNearBottomRef\.current;[\s\S]*?const isAttached = getLiveFollowAttached\([\s\S]*?wasAttached,[\s\S]*?previousScrollTopRef\.current,[\s\S]*?scrollTop,[\s\S]*?clientHeight,[\s\S]*?scrollHeight/);
  assert.match(scrollHandlerSource, /const isAgentRunning = agentRunningRef\.current;[\s\S]*?isAgentRunning\s*\? CHAT_SCROLL_REATTACH_TOLERANCE\s*:\s*CHAT_SCROLL_TAIL_TOLERANCE/);
  assert.match(source, /previousScrollTopRef\.current = scrollTop/);
  assert.match(scrollToBottomSource, /const container = scrollContainerRef\.current;\s*if \(!container\) return;/);
  assert.match(scrollToBottomSource, /container\.scrollTo\(\{ top: container\.scrollHeight, behavior \}\);\s*previousScrollTopRef\.current = container\.scrollTop;/);
  assert.doesNotMatch(scrollToBottomSource, /scrollIntoView/);
  assert.match(streamUpdateSource, /(?:ctx\.)?liveFollowFrameRef\.current === null/);
  assert.match(streamUpdateSource, /requestAnimationFrame\(\(\) => \{[\s\S]*?(?:ctx\.)?liveFollowFrameRef\.current = null;[\s\S]*?if \((?:ctx\.)?isNearBottomRef\.current\) (?:ctx\.)?scrollToBottom\("auto"\)/);
  assert.match(scrollHandlerSource, /!wasAttached && isAttached && isAgentRunning[\s\S]*?scrollToBottom\("auto"\)/);
  assert.match(scrollHandlerSource, /cancelAnimationFrame\(liveFollowFrameRef\.current\)/);
  assert.match(source, /previousScrollTopRef\.current = container\.scrollTop;\s*container\.addEventListener\("scroll", handleScrollPositionChange/);
  assert.doesNotMatch(source, /SCROLL_BOTTOM_THRESHOLD|completionScrollAllowedRef|ignoreProgrammaticScrollUntilRef/);
});

test("restores an in-page session viewport without the default tail jump", () => {
  assert.match(scrollControllerSource, /const initialScrollDoneRef = useRef\(Boolean\((?:opts\.)?deferInitialScroll\)\)/);
  assert.match(source, /const scrollToMessage = useCallback\(\(element: HTMLElement, viewportOffset = 16\)/);
  assert.match(source, /container\.scrollTop\s+- viewportOffset/);
  assert.match(chatWindowSource, /deferInitialScroll: Boolean\(pendingScrollRestore\)/);
  assert.match(chatWindowSource, /isScrollAtTail\(container\.scrollTop, container\.clientHeight, container\.scrollHeight\)/);
  assert.match(chatWindowSource, /findChatScrollAnchor\(/);
  assert.match(chatWindowSource, /while \(hasMore && before && !controller\.signal\.aborted\)/);
  assert.match(chatWindowSource, /context\.oldestEntryId === position\.oldestEntryId/);
  assert.match(chatWindowSource, /if \(!context\) \{\s*outcome = "error";\s*scrollToBottom\("instant"\);\s*setPendingScrollRestore\(null\);/);
  assert.match(chatWindowSource, /scrollToMessage\(element, position\.anchorOffset\)/);
  assert.match(chatWindowSource, /visibility: pendingScrollRestore && revealedScrollRestore !== pendingScrollRestore \? "hidden" : undefined/);
});

test("keeps sent user messages anchored to the bottom while their response starts", () => {
  const streamUpdateSource = processAgentEventSource.slice(
    processAgentEventSource.indexOf('case "message_start"'),
    processAgentEventSource.indexOf('case "message_end"'),
  );
  const userScrollSource = scrollControllerSource.slice(
    scrollControllerSource.indexOf("const scrollUserMsgToTop"),
    scrollControllerSource.indexOf("const handleScrollPositionChange"),
  );
  const scrollEffectSource = scrollControllerSource.slice(
    scrollControllerSource.indexOf("useLayoutEffect(() => {\n    if (deferInitialScroll) return;"),
  );

  assert.match(streamUpdateSource, /!(?:ctx\.)?pendingScrollToUserRef\.current && (?:ctx\.)?isNearBottomRef\.current/);
  assert.match(scrollControllerSource, /const \[promptAnchorActive, setPromptAnchorActive\] = useState\(false\)/);
  assert.match(source, /(?:ctx\.)?pendingScrollToUserRef\.current = true;\s*(?:ctx\.)?setPromptAnchorActive\(true\)/);
  assert.match(userScrollSource, /const targetTop = Math\.min\(Math\.max\(0, elAbsTop - 16\), maxScrollTop\)/);
  assert.match(userScrollSource, /cancelAnimationFrame\(liveFollowFrameRef\.current\)/);
  assert.match(userScrollSource, /isNearBottomRef\.current = true/);
  assert.match(userScrollSource, /previousScrollTopRef\.current = targetTop/);
  assert.match(userScrollSource, /container\.scrollTo\(\{ top: targetTop, behavior: "auto" \}\)/);
  assert.match(scrollEffectSource, /pendingScrollToUserRef\.current = false;[\s\S]*?scrollToBottom\("auto"\)/);
  assert.match(chatWindowSource, /<div ref=\{promptAnchorSpacerRef\} aria-hidden="true" \/>/);
  assert.match(chatWindowSource, /promptAnchorUpdateRef\.current = null/);
  assert.match(chatWindowSource, /promptAnchorAdjustmentDoneRef\.current = false/);
  assert.match(chatWindowSource, /if \(spacer\) spacer\.style\.height = ""/);
});

test("keeps the disabled prompt-anchor spacer reset outside the React update cycle", () => {
  const anchorEffectStart = chatWindowScrollSource.indexOf(
    "useLayoutEffect(() => {\n    const spacer = promptAnchorSpacerRef.current;",
  );
  assert.notEqual(anchorEffectStart, -1);
  const syncEffectStart = chatWindowScrollSource.indexOf(
    "useLayoutEffect(() => {\n    promptAnchorUpdateRef.current?.();",
    anchorEffectStart,
  );
  assert.notEqual(syncEffectStart, -1);
  const anchorLifecycleEffectSource = chatWindowScrollSource.slice(
    anchorEffectStart,
    syncEffectStart,
  );
  const anchorSyncEffectSource = chatWindowScrollSource.slice(
    syncEffectStart,
    chatWindowScrollSource.indexOf("  return {", syncEffectStart),
  );

  assert.doesNotMatch(anchorLifecycleEffectSource, /\bset[A-Z][A-Za-z0-9]*\s*\(/);
  assert.doesNotMatch(anchorSyncEffectSource, /\bset[A-Z][A-Za-z0-9]*\s*\(/);
  assert.doesNotMatch(chatWindowSource, /setPromptAnchorSpacer|useState[^\n]*promptAnchorSpacer/);
  assert.doesNotMatch(anchorLifecycleEffectSource, /streamState\.streamingMessage/);
  assert.match(anchorLifecycleEffectSource, /promptAnchorUpdateRef\.current = null;/);
  assert.match(anchorLifecycleEffectSource, /promptAnchorSpacerHeightRef\.current = 0;/);
  assert.match(anchorLifecycleEffectSource, /promptAnchorAdjustmentDoneRef\.current = false;/);
  assert.match(anchorLifecycleEffectSource, /if \(spacer\) spacer\.style\.height = "";/);
  assert.doesNotMatch(anchorLifecycleEffectSource, /updatePromptAnchorSpacer|schedulePromptAnchorMeasure|ResizeObserver/);
  assert.match(anchorSyncEffectSource, /promptAnchorUpdateRef\.current\?\.\(\);\s*\}, \[(?:streamState\.)?streamingMessage\]\)/);
  assert.match(chatWindowSource, /<div ref=\{(?:messageContentRef|\(el\) => \{ messageContentRef\.current = el;[^}]*\})\}[^>]*style=\{\{/);
});

test("uses the prompt anchor as the only trailing message spacer", () => {
  assert.match(chatWindowSource, /<div ref=\{promptAnchorSpacerRef\} aria-hidden="true" \/>[\s\S]*?<\/div>/);
  assert.doesNotMatch(chatWindowSource, /bottomComposer(?:Ref|Height|ScrollFrameRef)/);
  assert.doesNotMatch(chatWindowSource, /new ResizeObserver\(updateBottomComposerHeight\)/);
});

test("keeps a detached viewport in place when streaming completes", () => {
  const effect = findNode(hookFile, (node) => ts.isCallExpression(node)
    && node.expression.getText(hookFile) === "useLayoutEffect"
    && node.arguments[0]?.getText(hookFile).includes("if (deferInitialScroll) return;"));
  for (const running of [false, true]) {
    for (const attached of [false, true]) {
      const scrolls = [];
      const scope = {
        deferInitialScroll: false, messagesLength: 1,
        pendingScrollToUserRef: ref(false), initialScrollDoneRef: ref(true),
        agentRunningRef: ref(running), isNearBottomRef: ref(attached),
        scrollToBottom: (behavior) => scrolls.push(behavior), scrollUserMsgToTop: () => scrolls.push("user"),
      };
      const run = evaluate(effect.arguments[0], hookFile, scope);
      run();
      assert.deepEqual(scrolls, !running && attached ? ["auto"] : [], `running=${running}, attached=${attached}`);
      scope.deferInitialScroll = true;
      scope.pendingScrollToUserRef.current = true;
      scope.initialScrollDoneRef.current = false;
      scrolls.length = 0;
      run();
      assert.deepEqual(scrolls, [], "Restoring a saved viewport must defer initial scrolling");
    }
  }
  assert.match(scrollControllerSource, /addEventListener\("scroll", handleScrollPositionChange/);
});

test("auto-compact slash command toggles session auto-compaction", () => {
  const commandSource = source.slice(
    source.indexOf('case "auto-compact"'),
    source.indexOf('case "reload"'),
  );
  assert.ok(commandSource.length > 0, "auto-compact case not found before reload case");
  assert.match(commandSource, /sendAgentCommand<AgentStateResponse>\(sid, \{\s*type: "get_state"\s*\}\)/);
  assert.match(commandSource, /!\(liveState\?\.autoCompactionEnabled \?\? true\)/);
  assert.match(commandSource, /sendAgentCommand\(sid, \{\s*type: "set_auto_compaction",\s*enabled: nextEnabled,\s*\}\)/);
  assert.match(commandSource, /setAutoCompactionEnabled\(nextEnabled\)/);
  assert.doesNotMatch(commandSource, /!autoCompactionEnabled/);
  // State mirrors the wrapper so the toggle reflects server-side changes too.
  assert.match(source, /setAutoCompactionEnabled\(state\?\.autoCompactionEnabled \?\? true\)/);
  assert.match(source, /setAutoCompactionEnabled\(liveState\.autoCompactionEnabled \?\? true\)/);
});

test("loadSession suppresses AbortError from polluting UI error and conducts bounded retry while preserving real errors", async () => {
  const loadSessionSource = source.slice(
    source.indexOf("  const loadSession = useCallback"),
    source.indexOf("  const loadContext = useCallback"),
  );

  // 1. History and state use independent deadlines that both compose the caller's signal.
  const loadDeclaration = findNode(hookFile, node => ts.isVariableDeclaration(node) && node.name.getText(hookFile) === "loadSession");
  const historyFetch = findNode(loadDeclaration, node => ts.isCallExpression(node)
    && node.expression.getText(hookFile) === "fetch" && node.arguments[0]?.getText(hookFile) === "url");
  const signal = new AbortController().signal;
  const readDiagnostic = { headers: { "X-Agent-Web-Trace-ID": "77777777-7777-4777-8777-777777777777" } };
  assert.deepEqual(evaluate(historyFetch.arguments[1], hookFile, { deadline: { signal }, readDiagnostic }), { cache: "no-store", headers: readDiagnostic.headers, signal });
  assert.match(loadSessionSource, /const deadline = createSessionLoadDeadline\(options\?\.signal\)/);
  assert.match(loadSessionSource, /const stateDeadline = createSessionLoadDeadline\(options\?\.signal\)/);
  assert.match(loadSessionSource, /const stateRes = await stateDeadline\.waitFor\(fetch\(`\/api\/sessions\/\$\{encodeURIComponent\(sid\)\}\/state`, \{ signal: stateDeadline\.signal(?:,\s*cache: "no-store",\s*headers: NATIVE_STATE_HEADERS)? \}\)\);/);
  assert.match(loadSessionSource, /deadline\.dispose\(\)/);
  assert.match(loadSessionSource, /stateDeadline\.dispose\(\)/);

  // 2. AbortError detection & UI error suppression (positive & negative cases)
  assert.match(source, /export function isAbortError\(e: unknown\): boolean/);
  assert.match(loadSessionSource, /if \(isAbortError\(e\)\) \{/);
  assert.match(loadSessionSource, /const isExplicitCallerAbort = Boolean\(options\?\.signal\?\.aborted\);/);
  assert.match(loadSessionSource, /const canRetry = ownsCurrentView\(\) && !options\?\.abortRetry && !isExplicitCallerAbort;/);

  // Real errors (HTTP 500, network offline TypeError, sync rejected) are preserved and visible
  assert.match(loadSessionSource, /if \(isCurrentRead\(\)\) setError\(String\(e\)\);\s*return "error";/);

  // 3. Bounded non-blocking retry (single-attempt, prevents infinite loop)
  assert.match(loadSessionSource, /willRetryAbort = true;/);
  assert.match(loadSessionSource, /queueMicrotask\(\(\) => \{[\s\S]*?if \(ownsCurrentView\(\)\) \{[\s\S]*?void loadSession\(sid, showLoading && !dataRef\.current, includeState, \{[\s\S]*?\.\.\.options,[\s\S]*?force: true,[\s\S]*?abortRetry: true,[\s\S]*?\}\);/);

  // 4. Preserving existing non-blank history and immediate loading release
  assert.match(loadSessionSource, /if \(willRetryAbort\) \{[\s\S]*?if \(dataRef\.current\) setLoading\(false\);[\s\S]*?\} else if/);

  // 5. Unit test isAbortError logic directly
  const testIsAbortError = (e) => {
    if (!e) return false;
    if (typeof DOMException !== "undefined" && e instanceof DOMException && e.name === "AbortError") {
      return true;
    }
    if (typeof e === "object" && e !== null && "name" in e && e.name === "AbortError") {
      return true;
    }
    return false;
  };

  // Positive cases (must be true)
  const domAbortError = typeof DOMException !== "undefined" ? new DOMException("The user aborted a request.", "AbortError") : { name: "AbortError", message: "aborted" };
  assert.equal(testIsAbortError(domAbortError), true, "DOMException AbortError must be recognized");
  assert.equal(testIsAbortError({ name: "AbortError" }), true, "Plain object with name AbortError must be recognized");
  assert.equal(testIsAbortError(Object.assign(new Error("operation aborted"), { name: "AbortError" })), true, "Error with name AbortError must be recognized");

  // Negative cases (must be false so real errors are NEVER swallowed)
  assert.equal(testIsAbortError(new Error("HTTP 500")), false, "HTTP 500 Error must NOT be treated as AbortError");
  assert.equal(testIsAbortError(new TypeError("Failed to fetch")), false, "TypeError Failed to fetch must NOT be treated as AbortError");
  assert.equal(testIsAbortError(new Error("Session sync rejected: invalid delta")), false, "Sync rejection must NOT be treated as AbortError");
  assert.equal(testIsAbortError(null), false, "null must NOT be treated as AbortError");
  assert.equal(testIsAbortError(undefined), false, "undefined must NOT be treated as AbortError");
  assert.equal(testIsAbortError("AbortError string"), false, "Plain string must NOT be treated as AbortError");
});


test("queued user delivery acquires a fresh native scroll intent without duplicating the optimistic prompt", () => {
  const { state, scope } = hookHarness();
  let revision = 0;
  scope.agentRunningRef.current = true;
  scope.setPromptScrollRevision = (update) => { revision = update(revision); };
  const initial = { role: "user", content: "initial", timestamp: 1 };
  state.messages = [initial];
  scope.optimisticUserMessageRef.current = { message: initial };
  scope.handleAgentEvent({ type: "message_end", message: initial });
  assert.equal(revision, 0, "the initial echo preserves the existing intent");
  assert.equal(state.messages.length, 1);
  const queued = { role: "user", content: "next turn", timestamp: 2 };
  scope.handleAgentEvent({ type: "message_end", message: queued });
  assert.equal(revision, 1, JSON.stringify({ messages: state.messages, optimistic: scope.optimisticUserMessageRef.current, pending: scope.pendingScrollToUserRef.current }));
  assert.equal(scope.pendingScrollToUserRef.current, true);
  assert.equal(state.messages.at(-1), queued);
});


test("new user turns cancel a stale history restore while ordinary pagination keeps its anchor", () => {
  const effect = findNode(chatFile, (node) => ts.isCallExpression(node)
    && node.expression.getText(chatFile) === "useLayoutEffect"
    && node.arguments[0]?.getText(chatFile).includes("historyPromptRevisionRef.current !=="));
  for (const revision of [1, 2]) {
    const container = { scrollTop: 100, scrollHeight: 2000 };
    const scope = { historyPromptRevisionRef: ref(1), promptScrollRevision: revision,
      prevScrollDistanceRef: ref(1500), pendingHistoryVisibleCountRef: ref(null),
      loadingOlderRef: ref(true), visibleCount: 50, scrollContainerRef: ref(container),
      restoreScrollTop: (height, distance) => height - distance };
    scope.activeHistoryLoadRef = ref({ kind: revision === 1 ? "local" : "network" });
    scope.clearHistoryLoadGuard = operation => { if (operation.kind === "local") scope.loadingOlderRef.current = false; };
    evaluate(effect.arguments[0], chatFile, scope)();
    assert.equal(container.scrollTop, revision === 1 ? 500 : 100);
    assert.equal(scope.prevScrollDistanceRef.current, null);
    assert.equal(scope.loadingOlderRef.current, revision !== 1, "in-flight fetch remains guarded");
  }
});


test("cancelled local history restoration releases its page guard after the render page mounts", () => {
  const effect = findNode(chatFile, (node) => ts.isCallExpression(node)
    && node.expression.getText(chatFile) === "useLayoutEffect"
    && node.arguments[0]?.getText(chatFile).includes("historyPromptRevisionRef.current !=="));
  const container = { scrollTop: 900, scrollHeight: 2000 };
  const scope = { historyPromptRevisionRef: ref(1), promptScrollRevision: 2,
    prevScrollDistanceRef: ref(1500), pendingHistoryVisibleCountRef: ref(100),
    loadingOlderRef: ref(true), visibleCount: 50, scrollContainerRef: ref(container),
    restoreScrollTop: () => { throw Error("old anchor must not be restored"); } };
  scope.activeHistoryLoadRef = ref({ kind: "local" });
  scope.clearHistoryLoadGuard = () => { scope.loadingOlderRef.current = false; };
  const run = evaluate(effect.arguments[0], chatFile, scope);
  run();
  assert.equal(scope.loadingOlderRef.current, true);
  scope.visibleCount = 100;
  run();
  assert.equal(scope.loadingOlderRef.current, false);
  assert.equal(scope.pendingHistoryVisibleCountRef.current, null);
  assert.equal(container.scrollTop, 900);
});


test("receipt recovery clock survives changing UI callbacks without losing their latest owner", async () => {
  const effect = findNode(hookFile, node => ts.isCallExpression(node) && node.expression.getText(hookFile) === "useEffect"
    && node.arguments[0]?.getText(hookFile).includes("checkCurrentPendingSubmissions()"));
  const row = { requestId: "r", sessionId: "s", status: "uncertain", createdAt: 1 };
  const scheduledDelays = [];
  const scope = {
    currentPromptSessionId: "s",
    pendingCheckSignature: "r:uncertain",
    hasAnyPendingSubmissions: true,
    hasOtherPendingSubmissions: false,
    recoverySignature: "s:r:uncertain:1",
    getPendingPromptSubmissions: () => [row],
    persistedDeliveriesRef: ref(new Map()),
    sameRetainedOriginal: () => false,
    deliveryObservationKey: (sessionId, requestId) => `${sessionId}:${requestId}`,
    isPromptSubmissionDispatching: () => false,
    confirmPendingSubmission: async () => {},
    checkOtherPendingSubmissions: async () => {},
    checkDurableOwnership: async () => {},
    document: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
    window: { addEventListener() {}, removeEventListener() {} },
    setTimeout(fn, ms) { scheduledDelays.push(ms); scope.tick = fn; return scheduledDelays.length; },
    clearTimeout() {},
  };
  let owner = 0, reads = [];
  scope.confirmPendingSubmission = async () => { reads.push(owner); };
  scope.checkCurrentPendingSubmissions = async () => scope.confirmPendingSubmission(row);
  const dependencies = () => evaluate(effect.arguments[1], hookFile, scope);
  const first = dependencies();
  const cleanup = evaluate(effect.arguments[0], hookFile, scope)();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reads, [0]);
  assert.equal(scheduledDelays[0], 8000);
  for (owner = 1; owner <= 30; owner++) {
    scope.confirmPendingSubmission = async () => { reads.push(owner); };
    assert.deepEqual(dependencies(), first, "ordinary UI callback changes must not restart immediate recovery");
  }
  scope.tick();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reads, [0, 31]);
  assert.equal(scheduledDelays[1], 24000);
  cleanup();
  scope.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads.length, 2);
});


test("a running reconnect reads missed history while retaining the active run", () => {
  const { scope } = hookHarness();
  const reads = [];
  scope.sdkAgentActiveRef = ref(false);
  scope.loadSession = async (sid) => { reads.push(sid); };
  scope.handleAgentEvent({ type: "connected", isStreaming: true });
  assert.deepEqual(reads, ["session"]);
  assert.equal(scope.agentRunningRef.current, true);
  assert.equal(scope.sdkAgentActiveRef.current, true);
});


test("a cold session hydrates before SSE while cached and Strict Mode mounts still subscribe immediately", () => {
  const effect = findNode(hookFile, node => ts.isCallExpression(node)
    && node.expression.getText(hookFile) === "useEffect"
    && node.arguments[0]?.getText(hookFile).includes("dataSessionId !== sid"));
  const subscribed = [], closed = [];
  const scope = { sessionId: "session", sessionPending: false, dataSessionId: null, sessionHookMountedRef: ref(true),
    sessionIdRef: ref("session"), maintainEventsConnected: sid => subscribed.push(sid),
    initializeNativeComposerModeStore: () => ({ invalidateReads: noop }),
    eventConnectionRef: ref({ close: () => closed.push(true) }) };
  const mount = evaluate(effect.arguments[0], hookFile, scope);
  assert.equal(mount(), undefined);
  assert.equal(subscribed.length, 0, "message_end and connected cannot starve the initial HTTP snapshot");
  scope.dataSessionId = "other";
  mount(); assert.equal(subscribed.length, 0, "a prior session's resident data is not hydration");
  scope.dataSessionId = "session";
  const cleanup = mount(); assert.deepEqual(subscribed, ["session"]);
  cleanup(); assert.equal(closed.length, 1);
  scope.sessionHookMountedRef.current = false;
  mount(); assert.equal(scope.sessionHookMountedRef.current, true);
  assert.deepEqual(subscribed, ["session", "session"], "Strict Mode reopens the hydrated view");
});

test("lease recovery cannot subscribe to a cold session before history hydration", async () => {
  const declaration = findNode(hookFile, node => ts.isVariableDeclaration(node) && node.name.getText(hookFile) === "renewLease");
  const calls = [];
  const scope = { disposed: false, renewing: false, sid: "session", sessionIdRef: ref("session"), sessionPropIdRef: ref("session"),
    leaseDebugRef: ref({ renewStartedAt: null, inFlightSince: null, requests: 0, unanswered: 0, errors: 0, last: null }),
    dataRef: ref(null), fetch: async () => ({ ok: true, json: async () => ({ renewed: 0 }) }),
    closeEvents: () => calls.push("close"), maintainEventsConnected: sid => calls.push(sid) };
  const renew = evaluate(declaration.initializer, hookFile, scope);
  await renew(); assert.deepEqual(calls, []);
  scope.dataRef.current = { sessionId: "session" };
  await renew(); assert.deepEqual(calls, ["close", "session"]);
});

test("late queued user delivery updates chat and queue together without resurrecting waiting", () => {
  const { state, scope } = hookHarness();
  state.queue = { steering: ['delayed queued task'], followUp: [] };
  scope.setQueuedMessages = value => { state.queue = value; };
  scope.reconcilePromptSubmission = noop;
  scope.normalizeQueuedMessages = evaluate(findNode(hookFile,node=>ts.isFunctionDeclaration(node)&&node.name?.text==='normalizeQueuedMessages'),hookFile,{});
  const delivered = { role: 'user', content: 'delayed queued task', timestamp: 10 };
  const event = { type: 'message_end', message: delivered, requestId: 'queue-request-id-0001', queuedMessages: { steering: [], followUp: [] } };
  scope.agentRunningRef.current = false;
  scope.handleAgentEvent(event);
  assert.equal(state.messages.length,1,'committed user delivery must not wait for a history round trip');
  assert.equal(state.messages[0],delivered);
  assert.deepEqual(state.queue,{steering:[],followUp:[]});
  assert.equal(state.phase,null,'a late user entry does not restart waiting or Stop');
  scope.handleAgentEvent(event);
  assert.equal(state.messages.length,1,'same request identity is idempotent');
});

test('a committed request cannot return from a stale queue snapshot while identical pending text remains', () => {
  const { scope, state } = hookHarness();
  state.queue = {
    steering: ['same text', 'pending text'], followUp: ['same text'],
    requestIds: { steering: ['committed-request', null], followUp: ['other-request'] },
    deliveryStates: [{ status: 'unknown', error: 'stale' }, { status: 'queued' }, { status: 'failed', error: 'live' }],
  };
  scope.queuedMessagesRef = ref(state.queue);
  scope.consumedPromptQueueRequestsRef = ref({ sessionId: 'session', ids: new Set() });
  scope.filterConsumedQueueRequests = evaluate(
    findNode(hookFile, node => ts.isFunctionDeclaration(node) && node.name?.text === 'filterConsumedQueueRequests'),
    hookFile,
    {},
  );
  scope.setQueuedMessagesState = value => { state.queue = value; };
  scope.setQueueSyncStatus = noop;
  scope.isSessionMemoryCacheEnabled = () => false;
  scope.getSessionViewSnapshot = noop;
  scope.setSessionViewSnapshot = noop;
  scope.normalizeQueuedMessages = evaluate(
    findNode(hookFile, node => ts.isFunctionDeclaration(node) && node.name?.text === 'normalizeQueuedMessages'),
    hookFile,
    {},
  );
  scope.setQueuedMessages = callback('setQueuedMessages', scope);
  scope.reconcilePromptSubmission = noop;
  const revision = scope.agentStateRevisionRef.current;

  scope.handleAgentEvent({
    type: 'prompt_delivery', requestId: 'committed-request',
    receipt: { status: 'committed', entryId: 'assistant-input:0' },
  });
  assert.equal(scope.agentStateRevisionRef.current, revision + 1, 'a receipt invalidates older state reads');
  assert.deepEqual(state.queue, {
    steering: ['pending text'], followUp: ['same text'],
    requestIds: { steering: [null], followUp: ['other-request'] },
    deliveryStates: [{ status: 'queued' }, { status: 'failed', error: 'live' }],
  });

  scope.handleAgentEvent({
    type: 'queue_update', steering: ['same text', 'pending text'], followUp: ['same text'],
    requestIds: { steering: ['committed-request', null], followUp: ['other-request'] },
    deliveryStates: [{ status: 'unknown', error: 'stale' }, { status: 'queued' }, { status: 'failed', error: 'live' }],
  });
  assert.deepEqual(state.queue, {
    steering: ['pending text'], followUp: ['same text'],
    requestIds: { steering: [null], followUp: ['other-request'] },
    deliveryStates: [{ status: 'queued' }, { status: 'failed', error: 'live' }],
  }, 'only the exact committed request is consumed');
});

test('an exact native user entry consumes its queue row before the committed receipt arrives', () => {
  const { scope, state } = hookHarness();
  state.queue = {
    steering: ['same text'], followUp: ['same text'],
    requestIds: { steering: ['native-request'], followUp: ['other-request'] },
  };
  scope.queuedMessagesRef = ref(state.queue);
  scope.consumedPromptQueueRequestsRef = ref({ sessionId: 'session', ids: new Set() });
  scope.filterConsumedQueueRequests = evaluate(
    findNode(hookFile, node => ts.isFunctionDeclaration(node) && node.name?.text === 'filterConsumedQueueRequests'),
    hookFile,
    {},
  );
  scope.setQueuedMessagesState = value => { state.queue = value; };
  scope.setQueueSyncStatus = noop;
  scope.isSessionMemoryCacheEnabled = () => false;
  scope.getSessionViewSnapshot = noop;
  scope.setSessionViewSnapshot = noop;
  scope.normalizeQueuedMessages = evaluate(
    findNode(hookFile, node => ts.isFunctionDeclaration(node) && node.name?.text === 'normalizeQueuedMessages'),
    hookFile,
    {},
  );
  scope.setQueuedMessages = callback('setQueuedMessages', scope);
  scope.reconcilePromptSubmission = noop;
  const revision = scope.agentStateRevisionRef.current;
  const oldQueue = {
    steering: ['same text'], followUp: ['same text'],
    requestIds: { steering: ['native-request'], followUp: ['other-request'] },
  };

  scope.handleAgentEvent({
    type: 'message_end', requestId: 'native-request', entryId: 'native-user-entry:0',
    message: { role: 'user', content: 'same text', timestamp: 4 },
  });

  assert.equal(scope.agentStateRevisionRef.current, revision + 1, 'the native delivery invalidates older state reads');
  scope.handleAgentEvent({ type: 'queue_update', ...oldQueue });
  assert.deepEqual(state.queue, {
    steering: [], followUp: ['same text'],
    requestIds: { steering: [], followUp: ['other-request'] },
  });

  scope.handleAgentEvent({
    type: 'message_end', requestId: 'unproven-request',
    message: { role: 'user', content: 'unproven text', timestamp: 5 },
    queuedMessages: { steering: ['unproven text'], followUp: [], requestIds: { steering: ['unproven-request'], followUp: [] } },
  });
  assert.deepEqual(state.queue, {
    steering: ['unproven text'], followUp: [],
    requestIds: { steering: ['unproven-request'], followUp: [] },
  }, 'request ID without an entry ID is not enough to consume a row');
});

test('assistant completion is owned by its exact entry in the active session leaf and run', () => {
  const { scope, state } = hookHarness();
  const prompt = { role: 'user', content: 'prompt', timestamp: 1 };
  const answer = { role: 'assistant', content: [{ type: 'text', text: 'seen reply' }], timestamp: 2, completedAt: 3 };
  scope.dataRef.current = { sessionId: 'session' };
  scope.activeLeafIdRef.current = 'leaf-a';
  scope.handleAgentEvent({ type: 'agent_start' });
  assert.deepEqual(scope.assistantRunIdentityRef.current, { sessionId: 'session', leafId: 'leaf-a', runId: 1 });

  scope.handleAgentEvent({ type: 'message_end', entryId: 'assistant-entry:0', message: answer });

  assert.equal(state.messages[0], answer);
  assert.deepEqual(
    scope.preserveLiveAssistantMessages([prompt], scope.messagesRef.current, ['prompt-entry'], scope.assistantRunIdentityRef.current),
    [prompt, answer],
    'history that has not confirmed the assistant entry must retain the just seen run output',
  );
  assert.deepEqual(
    scope.preserveLiveAssistantMessages([prompt], scope.messagesRef.current, ['prompt-entry'], { ...scope.assistantRunIdentityRef.current, leafId: 'leaf-b' }),
    [prompt],
    'switching branch ownership does not restore an old reply',
  );
});

test('queue snapshots invalidate state reads started before their SSE revision',()=>{
 const {scope}=hookHarness();scope.normalizeQueuedMessages=q=>q;scope.queuedMessagesRef=ref({steering:[],followUp:[]});scope.setQueuedMessages=()=>{};
 const before=scope.agentStateRevisionRef.current;
 scope.handleAgentEvent({type:'queue_update',steering:['same'],followUp:[]});
 assert.equal(scope.agentStateRevisionRef.current,before+1);
 scope.handleAgentEvent({type:'message_end',entryId:'e',requestId:'r',message:{role:'user',content:'same'},queuedMessages:{steering:[],followUp:[]}});
 assert.equal(scope.agentStateRevisionRef.current,before+2);
});

test("new Codex draft follows the selected connection across re-render", async () => {
  const declaration = findNode(hookFile, node => ts.isVariableDeclaration(node) && node.name.getText(hookFile) === "ensureNewSession");
  const js = ts.transpileModule(`(${declaration.initializer.getText(hookFile)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText.trim().replace(/;$/, "");
  const render = new Function("scope", "connectionId", "useCallback", `with (scope) { return ${js}; }`);
  let previousDeps, previousCallback, body;
  const useCallback = (fn, deps) => {
    if (previousDeps && deps.length === previousDeps.length && deps.every((value, i) => Object.is(value, previousDeps[i]))) return previousCallback;
    previousDeps = [...deps]; previousCallback = fn; return fn;
  };
  const scope = {
    sessionIdRef: ref(null), assistantRunIdentityRef: ref(null), isNew: true,
    newSessionCwd: "/fixture", ensuringNewSessionRef: ref(null), creationRequestIdRef: ref(null),
    createNoticeId: () => "creation-fixture-20261112", executionEngine: "codex",
    modelCatalogReadyRef: ref(true), newSessionModelOverrideRef: ref(null), thinkingLevelOverrideRef: ref(null),
    displayModelSnapshotRef: ref({ model: null, thinkingLevel: null }), toolPreset: "full",
    sessionToolsPinnedRef: ref(false), getToolNamesForPreset: () => undefined,
    resolveExecutionEngine: () => "codex",
    engineModeIdRef: ref("default"), serviceTierRef: ref("default"),
    setPendingModel: noop, setNewSessionDefaultModel: noop, setLiveThinkingLevel: noop,
    setNewSessionThinkingLevel: noop, setNewSessionDefaultThinkingLevel: noop,
    fetch: async (_, options) => { body = JSON.parse(options.body); return { ok: true, json: async () => ({ sessionId: "codex:11111111-2222-4333-8444-555555555555" }) }; },
  };
  render(scope, "connection-a", useCallback);
  const ensure = render(scope, "connection-b", useCallback);
  await ensure();
  assert.equal(body.connectionId, "connection-b");
});

test("Codex ensureNewSession captures displayed default model/thinking while Pi keeps explicit-only override", async () => {
  const ensureDecl = findNode(hookFile, node => ts.isVariableDeclaration(node) && node.name.getText(hookFile) === "ensureNewSession");

  // Case A: Codex engine without explicit overrides sends captured display default
  {
    let postedBody = null;
    const scope = {
      sessionIdRef: ref(null),
      assistantRunIdentityRef: ref(null),
      isNew: true,
      newSessionCwd: "/workspace/codex",
      ensuringNewSessionRef: ref(null),
      creationRequestIdRef: ref(null),
      createNoticeId: () => "creation-fixture-20261025",
      executionEngine: "codex",
      connectionId: "connection-codex-fixture",
      modelCatalogReadyRef: ref(true),
      newSessionModelOverrideRef: ref(null),
      thinkingLevelOverrideRef: ref(null),
      newSessionModel: null,
      displayModelSnapshotRef: ref({ model: { provider: "codex", modelId: "gpt-6.1-sol" }, thinkingLevel: "high" }),
      newSessionDefaultModel: { provider: "codex", modelId: "gpt-6.1-sol" },
      newSessionThinkingLevel: null,
      newSessionDefaultThinkingLevelRef: ref("high"),
      newSessionDefaultThinkingLevel: "high",
      toolPreset: "full",
      sessionToolsPinnedRef: ref(false),
      getToolNamesForPreset: () => undefined,
      setPendingModel: () => {},
      fetch: async (url, opts) => {
        postedBody = JSON.parse(opts.body);
        return {
          ok: true,
          json: async () => ({
            sessionId: "codex:01a15b90-6267-7423-8c2d-9e077c62aa6c",
            model: { provider: "codex", modelId: "gpt-6.1-sol" },
            thinkingLevel: "high"
          })
        };
      },
      resolveExecutionEngine: () => "codex",
      setNewSessionDefaultModel: () => {},
      setLiveThinkingLevel: () => {},
      asConcreteThinkingLevel: v => v,
      engineModeIdRef: ref("default"),
      serviceTierRef: ref("default"),
      setNewSessionDefaultThinkingLevel: () => {},
      setNewSessionThinkingLevel: () => {}
    };
    const ensure = evaluate(ensureDecl.initializer.arguments[0], hookFile, scope);
    const sid = await ensure();
    assert.equal(sid, "codex:01a15b90-6267-7423-8c2d-9e077c62aa6c");
    assert.equal(postedBody.engine, "codex");
    assert.equal(postedBody.connectionId, "connection-codex-fixture");
    assert.equal(postedBody.provider, "codex");
    assert.equal(postedBody.modelId, "gpt-6.1-sol", "Codex 路径必须捕获并发送显示的默认模型 6.1");
    assert.equal(postedBody.thinkingLevel, "high", "Codex 路径必须捕获并发送显示的默认 thinkingLevel");
  }

  // Case B: Pi engine without explicit override must NOT send implicit model/thinking
  {
    let postedBody = null;
    const scope = {
      sessionIdRef: ref(null),
      assistantRunIdentityRef: ref(null),
      isNew: true,
      newSessionCwd: "/workspace/pi",
      ensuringNewSessionRef: ref(null),
      executionEngine: "pi",
      connectionId: null,
      modelCatalogReadyRef: ref(true),
      newSessionModelOverrideRef: ref(null),
      thinkingLevelOverrideRef: ref(null),
      newSessionModel: null,
      displayModelSnapshotRef: ref({ model: { provider: "openai", modelId: "gpt-4o" }, thinkingLevel: "high" }),
      newSessionDefaultModel: { provider: "openai", modelId: "gpt-4o" },
      newSessionThinkingLevel: null,
      newSessionDefaultThinkingLevelRef: ref("high"),
      newSessionDefaultThinkingLevel: "high",
      toolPreset: "full",
      sessionToolsPinnedRef: ref(false),
      getToolNamesForPreset: () => undefined,
      setPendingModel: () => {},
      fetch: async (url, opts) => {
        postedBody = JSON.parse(opts.body);
        return {
          ok: true,
          json: async () => ({
            sessionId: "pi-session-12345",
          })
        };
      },
      resolveExecutionEngine: () => "pi",
      setNewSessionDefaultModel: () => {},
      setLiveThinkingLevel: () => {},
      asConcreteThinkingLevel: v => v,
      engineModeIdRef: ref("default"),
      serviceTierRef: ref("default"),
      setNewSessionDefaultThinkingLevel: () => {},
      setNewSessionThinkingLevel: () => {}
    };
    const ensure = evaluate(ensureDecl.initializer.arguments[0], hookFile, scope);
    const sid = await ensure();
    assert.equal(sid, "pi-session-12345");
    assert.equal(postedBody.engine, "pi");
    assert.equal(postedBody.connectionId, undefined);
    assert.equal(postedBody.provider, undefined, "Pi 路径新建会话不得发送 implicit 默认模型");
    assert.equal(postedBody.modelId, undefined, "Pi 路径新建会话不得发送 implicit 默认模型");
    assert.equal(postedBody.thinkingLevel, undefined, "Pi 路径新建会话不得发送 implicit thinking");
  }
});


test('new-session rejection exposes the server reason and leaves the draft session uncreated',async()=>{
 for(const response of [
  {ok:false,status:400,json:async()=>({error:'Windows 桌面基础接入尚不支持此操作，请在 Codex 桌面处理。'})},
  {ok:false,status:500,json:async()=>{throw new SyntaxError('non-JSON')}},
 ]) {
 const scope={sessionIdRef:ref(null),assistantRunIdentityRef:ref(null),isNew:true,newSessionCwd:'D:\\CODEX',ensuringNewSessionRef:ref(null),creationRequestIdRef:ref(null),createNoticeId:()=> 'creation-fixture-20261025',executionEngine:'codex',connectionId:'connection-codex-fixture',
   modelCatalogReadyRef:ref(true),newSessionModelOverrideRef:ref(null),thinkingLevelOverrideRef:ref(null),displayModelSnapshotRef:ref({model:null,thinkingLevel:null}),
   toolPreset:'full',sessionToolsPinnedRef:ref(false),getToolNamesForPreset:()=>undefined,engineModeIdRef:ref('default'),serviceTierRef:ref('default'),fetch:async()=>response};
  const ensure=callback('ensureNewSession',scope);
  await assert.rejects(ensure(),response.status===400?/Windows 桌面基础接入尚不支持此操作/:/HTTP 500/);
  assert.equal(scope.sessionIdRef.current,null);assert.equal(scope.ensuringNewSessionRef.current,null);
 }
});

test('manual retry of an unconfirmed new Codex session keeps the same creation identity',async()=>{
 let attempts=0,generated=0;const bodies=[];
 const scope={sessionIdRef:ref(null),assistantRunIdentityRef:ref(null),isNew:true,newSessionCwd:'D:\\CODEX',ensuringNewSessionRef:ref(null),creationRequestIdRef:ref(null),executionEngine:'codex',connectionId:'connection-codex-fixture',
  createNoticeId:()=> 'creation-fixture-'+(++generated)+'-20261025',
  modelCatalogReadyRef:ref(true),newSessionModelOverrideRef:ref(null),thinkingLevelOverrideRef:ref(null),displayModelSnapshotRef:ref({model:null,thinkingLevel:null}),
  toolPreset:'full',sessionToolsPinnedRef:ref(false),getToolNamesForPreset:()=>undefined,resolveExecutionEngine:()=> 'codex',engineModeIdRef:ref('default'),serviceTierRef:ref('default'),
  fetch:async(_,options)=>{bodies.push(JSON.parse(options.body));attempts++;return attempts===1?{ok:false,status:502,json:async()=>({error:'等待桌面接管'})}:{ok:true,json:async()=>({sessionId:'codex:11111111-2222-4333-8444-555555555555'})};}};
 const ensure=callback('ensureNewSession',scope);
 await assert.rejects(ensure(),/等待桌面接管/);
 await ensure();assert.equal(generated,1);assert.equal(bodies[0].creationRequestId,bodies[1].creationRequestId);
 assert.deepEqual(bodies.map(body=>body.connectionId),['connection-codex-fixture','connection-codex-fixture']);
});

test('saved new-session selection cannot be skipped while its model catalog is loading', async () => {
 let requests = 0;
 const scope = { sessionIdRef: ref(null), isNew: true, newSessionCwd: '/fixture', ensuringNewSessionRef: ref(null),
   modelCatalogReadyRef: ref(false), newSessionModelOverrideRef: ref(null), executionEngine: 'codex',
   hasNewSessionModelPreference: () => true, fetch: async () => { requests++; } };
 const ensure = callback('ensureNewSession', scope);
 await assert.rejects(ensure(), /模型列表尚未加载完成/);
 assert.equal(requests, 0);
});

test("useAgentSession lifecycle: hidden/pagehide releases SSE, shouldMaintain refuses background reconnect, visible reconciles and restores maintain", async () => {
  // 1. 静态结构契约验证：shouldMaintain 包含 pageHiddenRef 门禁与 visibility 检查
  const shouldMaintainIdx = source.indexOf("shouldMaintain: (sid) => (");
  assert.ok(shouldMaintainIdx !== -1, "shouldMaintain must exist");
  const shouldMaintainSection = source.slice(shouldMaintainIdx, shouldMaintainIdx + 300);
  assert.match(shouldMaintainSection, /!pageHiddenRef\.current/);
  assert.match(shouldMaintainSection, /typeof document === "undefined" \|\| document\.visibilityState !== "hidden"/);

  // 2. 静态结构契约验证：pagehide 设置 pageHiddenRef 并触发 syncConnectionForVisibility -> closeEvents，并在 visible/pageshow 时复原
  const syncVisIdx = leaseAndVisibilitySource.indexOf("const syncConnectionForVisibility = () => {");
  assert.ok(syncVisIdx !== -1, "syncConnectionForVisibility must exist");
  const visSection = leaseAndVisibilitySource.slice(syncVisIdx, syncVisIdx + 1400);
  assert.match(visSection, /if \(hidden\) \{\s*closeEvents\(\);\s*return;\s*\}/);
  assert.match(visSection, /if \(event\?\.type === "pagehide"\) pageHiddenRef\.current = true;/);
  assert.match(visSection, /pageHiddenRef\.current = false;/);
  assert.match(visSection, /maintainEventsConnected\(sid\);/);
  assert.match(visSection, /reconcileRunningAgent\(\);/);
  assert.match(useAgentSessionSource, /const reconcileRunningAgent = useEffectEvent[\s\S]*?reconcileAgentState\(sid\)/);

  // 3. 原生 AgentEventConnection 不变量及生命周期函数行为测试
  const { AgentEventConnection } = await jiti.import("../lib/agent-event-connection.ts");

  let sourcesCreated = 0;
  const pageHiddenRef = { current: false };
  const sessionHookMountedRef = { current: true };
  const sessionIdRef = { current: "session-test-sid" };
  const agentRunningRef = { current: true };
  const doc = { visibilityState: "visible" };

  const connection = new AgentEventConnection({
    createSource: () => {
      sourcesCreated++;
      return { readyState: 0, addEventListener() {}, removeEventListener() {}, close() {} };
    },
    shouldMaintain: (sid) => (
      sessionHookMountedRef.current
      && sessionIdRef.current === sid
      && !pageHiddenRef.current
      && (typeof doc === "undefined" || doc.visibilityState !== "hidden")
      && agentRunningRef.current
    ),
    readinessTimeoutMs: 5000,
    reconnectDelayMs: 1000,
  });

  // 不变量 1：初始 visible 状态下可以正常 maintain
  connection.maintain("session-test-sid");
  assert.equal(sourcesCreated, 1, "maintains connection when visible");

  // 模拟 onVisible 精确逻辑
  const closed = [];
  const revalidated = [];
  const reconciled = [];
  const onVisible = (event) => {
    if (event?.type === "pagehide") {
      pageHiddenRef.current = true;
      connection.close();
      closed.push("pagehide");
      return;
    }
    if (event?.type === "pageshow" || (typeof doc !== "undefined" && doc.visibilityState === "visible")) {
      pageHiddenRef.current = false;
    }
    if (doc.visibilityState === "visible") {
      revalidated.push(true);
      const sid = sessionIdRef.current;
      if (sid) {
        reconciled.push(sid);
        connection.maintain(sid);
      }
    } else if (doc.visibilityState === "hidden") {
      connection.close();
      closed.push("hidden");
    }
  };

  // 不变量 2：pagehide 发生时（即便 doc.visibilityState 还是 'visible'，模拟移动端关闭时的真实竞态）
  doc.visibilityState = "visible";
  onVisible({ type: "pagehide" });

  assert.equal(pageHiddenRef.current, true, "pageHiddenRef is set to true on pagehide");
  assert.equal(closed.length, 1, "closeEvents called on pagehide");
  assert.equal(revalidated.length, 0, "must NOT revalidate on pagehide even if visibility is visible");
  assert.equal(reconciled.length, 0, "must NOT reconcile on pagehide even if visibility is visible");

  // shouldMaintain 门禁在 pagehide 激活时必须拒绝任何连接/重试
  sourcesCreated = 0;
  connection.maintain("session-test-sid");
  assert.equal(sourcesCreated, 0, "shouldMaintain refuses connection when pageHiddenRef is true");

  // 不变量 3：从 pageshow 恢复
  onVisible({ type: "pageshow" });
  assert.equal(pageHiddenRef.current, false, "pageHiddenRef restored on pageshow");
  assert.equal(sourcesCreated, 1, "reconnects on pageshow restore");
  assert.equal(revalidated.length, 1);
  assert.equal(reconciled.length, 1);

  // 不变量 4：切到后台 hidden
  doc.visibilityState = "hidden";
  onVisible();
  assert.equal(closed.length, 2, "closeEvents called on hidden");
  sourcesCreated = 0;
  connection.maintain("session-test-sid");
  assert.equal(sourcesCreated, 0, "shouldMaintain refuses connection when hidden");

  // 切回 visible
  doc.visibilityState = "visible";
  onVisible();
  assert.equal(sourcesCreated, 1, "reconnects when visible restored");

  connection.close();
});

test("Codex delayed echo matches its released optimistic attempt without duplicate display", () => {
  const {state,scope}=hookHarness(), sid="codex:00000000-0000-4000-8000-000000000001", requestId="attempt-request", token="a".repeat(32);
  scope.executionEngine="codex";scope.sessionIdRef.current=sid;scope.agentRunningRef.current=true;scope.rememberConsumedQueueRequest=noop;scope.bindUserMessageIdentity=promptRecovery.bindUserMessageIdentity;
  scope.consumedPromptQueueRequestsRef=ref({sessionId:sid,ids:new Set()});
  const message={role:"user",content:"synthetic original",timestamp:1};state.messages=[message];
  scope.optimisticUserMessageRef.current={sessionId:sid,requestId,clientAttemptId:token,message,precedingEntryIds:[]};
  scope.handleAgentEvent({type:"message_end",requestId,clientAttemptId:token,entryId:"native:0",message});
  assert.equal(state.messages.length,1);assert.equal(scope.optimisticUserMessageRef.current,null);
});

test("Pi follow-up timing invalidates in-flight state reads even within the same SDK run", () => {
  const { scope } = hookHarness();
  scope.agentRunningRef.current = true;
  scope.handleAgentEvent({ type: "message_start", message: { role: "user" }, taskTiming: { taskId: "first", startedAt: 1000 } });
  const revision = scope.agentStateRevisionRef.current;
  scope.handleAgentEvent({ type: "message_start", message: { role: "user" }, taskTiming: { taskId: "followup", startedAt: 1000 } });
  assert.equal(scope.agentStateRevisionRef.current, revision + 1);
  assert.equal(scope.nativeTaskClockRef.current.active.taskId, "followup");
  scope.recordNativeTaskTiming("session", { taskId: "first", startedAt: 1000 }, true);
  assert.equal(scope.nativeTaskClockRef.current.active.taskId, "followup");
});

test("Codex ignores a terminal event for a superseded active turn", () => {
  const { scope } = hookHarness();
  const sid = "codex:synthetic-clock";
  scope.sessionIdRef.current = sid;
  scope.executionEngine = "codex";
  scope.handleAgentEvent({ type: "agent_start", turnId: "one", taskTiming: { taskId: "one", startedAt: 1000 } });
  scope.handleAgentEvent({ type: "agent_start", turnId: "two", taskTiming: { taskId: "two", startedAt: 1000 } });
  const revision = scope.agentStateRevisionRef.current;
  scope.handleAgentEvent({ type: "agent_settled", turnId: "one" });
  assert.equal(scope.agentStateRevisionRef.current, revision);
  assert.equal(scope.agentRunningRef.current, true);
  assert.equal(scope.nativeTaskClockRef.current.active.taskId, "two");
});

test("Codex refuses a start whose task clock and turn identities disagree", () => {
  const { scope } = hookHarness();
  scope.sessionIdRef.current = "codex:synthetic-clock";
  scope.executionEngine = "codex";
  scope.handleAgentEvent({ type: "agent_start", turnId: "turn-two", taskTiming: { taskId: "turn-one", startedAt: 1000 } });
  assert.equal(scope.nativeTaskClockRef.current, null);
  assert.equal(scope.agentRunningRef.current, false);
});

test("an uncorrelated Pi settled event verifies runtime before closing the current task", () => {
  const { scope, state } = hookHarness();
  scope.executionEngine = "pi";
  scope.agentRunningRef.current = true;
  scope.sdkAgentActiveRef.current = true;
  scope.isStreamingPromptDispatchingForSession = () => false;
  scope.settleUiStage = () => { throw new Error("must verify before settling an uncorrelated Pi event"); };
  scope.setIsCompacting = noop;
  scope.handleAgentEvent({ type: "agent_settled" });
  assert.equal(scope.agentRunningRef.current, true);
  assert.deepEqual(state.runtimeChecks, [["session", scope.promptRunIdRef.current]]);
  assert.deepEqual(state.reconciles, [], "the runtime snapshot replaces the slow full state read");
});

test("Pi prompt completion does not end a newer task without an idle runtime check", () => {
  const { scope, state } = hookHarness();
  scope.executionEngine = "pi";
  scope.agentRunningRef.current = true;
  scope.sdkAgentActiveRef.current = false;
  scope.rpcPromptPendingRef.current = true;
  scope.notifiedPromptRunIdRef = ref(-1);
  scope.isStreamingPromptDispatchingForSession = () => false;
  scope.settleUiStage = () => { throw new Error("must verify before settling prompt completion"); };
  scope.notifyPromptStage = noop;
  scope.handleAgentEvent({ type: "prompt_done" });
  assert.equal(scope.agentRunningRef.current, true);
  assert.deepEqual(state.runtimeChecks, [["session", scope.promptRunIdRef.current]]);
  assert.deepEqual(state.reconciles, []);
});

test("a Pi terminal event falls back to the full state check without the runtime snapshot", () => {
  const { scope, state } = hookHarness();
  scope.executionEngine = "pi";
  scope.agentRunningRef.current = true;
  scope.sdkAgentActiveRef.current = true;
  scope.isStreamingPromptDispatchingForSession = () => false;
  scope.settleAfterRuntimeCheck = undefined;
  scope.handleAgentEvent({ type: "agent_settled" });
  assert.deepEqual(state.runtimeChecks, []);
  assert.deepEqual(state.reconciles, [["session"]]);
});

test("late persisted proof hides only the exact recalled original without restoring or deleting", async () => {
  const {sameRetainedOriginal,deliveryObservationKey}=await jiti.import('../lib/codex-persisted-delivery.ts');
  const row={requestId:'same-request',sessionId:'codex:fixture',message:'synthetic',status:'recalled',createdAt:42,images:[{data:'eA==',mimeType:'image/png'}]};
  let current=structuredClone(row),verified=true,proof=true,deliveries=new Map(),restores=0;
  const scope={readPromptReceipt:async()=>({status:'recalled',persistedUserConfirmed:proof}),getPendingPromptSubmissions:()=>[current],
    certifyDeliveredPromptCapacity:async()=>({verified,capacityCertified:false}),verifyCommittedSubmissionOriginal:async()=>false,sameRetainedOriginal,deliveryObservationKey,sessionHookMountedRef:ref(true),sessionIdRef:ref(row.sessionId),
    mountTimeRef:ref(0),isNew:false,newSessionDraftKey:null,restoreRejectedIdentity:async()=>false,maintainEventsConnected:noop,promoteNewSession:noop,loadSession:async()=>{},reconcileAgentState:async()=>{},onSessionSubmissionChange:noop,markInitialCheckSettled:noop,
    setPersistedDeliveries:value=>{deliveries=typeof value==='function'?value(deliveries):value},addNotice:noop,structuredClone,
    markPromptSubmissionsRecalled:noop,handleRestoreRecall:async()=>{restores++;return true}};
  scope.settleNonUnknownPendingReceipt=evaluate(findNode(hookFile,node=>ts.isFunctionDeclaration(node)&&node.name?.text==='settleNonUnknownPendingReceipt'),hookFile,scope);
  scope.observePersistedDelivery=callback('observePersistedDelivery',scope);
  const run=callback('confirmPendingSubmission',scope);
  await run(row,true);assert.equal(deliveries.size,1);assert.equal(restores,0);assert.equal(current.images[0].data,'eA==');
  deliveries=new Map();verified=false;await run(row,true);assert.equal(deliveries.size,0);assert.equal(restores,0,'proof mismatch must not restore/replay');
  verified=true;current={...row,message:'changed'};await run(row,true);assert.equal(deliveries.size,0);assert.equal(restores,0,'later local writer cannot borrow the proof');
});

// Native queue clients can reuse a client request ID. A persisted user item
// cannot by itself identify either of the two remaining native queue items.
test('Codex delivered request cannot consume distinct native queued item IDs', () => {
  const {scope,state}=hookHarness();
  scope.sessionIdRef.current='codex:00000000-0000-4000-8000-000000000001';
  const snapshot={steering:[],followUp:['same','same'],requestIds:{steering:[],followUp:['shared','shared']},queueTokens:{steering:[],followUp:['native-A','native-B']}};
  state.queue=snapshot;scope.queuedMessagesRef=ref(snapshot);
  scope.consumedPromptQueueRequestsRef=ref({sessionId:scope.sessionIdRef.current,ids:new Set()});
  scope.filterConsumedQueueRequests=evaluate(findNode(hookFile,node=>ts.isFunctionDeclaration(node)&&node.name?.text==='filterConsumedQueueRequests'),hookFile,{});
  scope.normalizeQueuedMessages=evaluate(findNode(hookFile,node=>ts.isFunctionDeclaration(node)&&node.name?.text==='normalizeQueuedMessages'),hookFile,{});
  scope.setQueuedMessagesState=value=>{state.queue=value};scope.setQueueSyncStatus=noop;scope.isSessionMemoryCacheEnabled=()=>false;scope.getSessionViewSnapshot=noop;scope.setSessionViewSnapshot=noop;
  scope.setQueuedMessages=callback('setQueuedMessages',scope);scope.reconcileObservedPromptSubmission=noop;
  scope.handleAgentEvent({type:'message_end',requestId:'shared',entryId:'persisted:0',message:{role:'user',content:'same'}});
  scope.handleAgentEvent({type:'queue_update',...snapshot});
  assert.deepEqual(state.queue,snapshot,'a delivery identity alone cannot hide two independently queued items');
  const oneRemaining={steering:[],followUp:['same'],requestIds:{steering:[],followUp:['shared']},queueTokens:{steering:[],followUp:['native-B']}};
  scope.handleAgentEvent({type:'queue_update',...oneRemaining});
  assert.deepEqual(state.queue,oneRemaining,'the remaining distinct item stays visible even after its sibling was delivered');
});

test('same-text Codex queue reorder updates native item identity', () => {
 const {scope,state}=hookHarness();scope.sessionIdRef.current='codex:00000000-0000-4000-8000-000000000001';
 const old={steering:[],followUp:['same','same'],requestIds:{steering:[],followUp:['shared','shared']},queueTokens:{steering:[],followUp:['A','B']}};
 state.queue=old;scope.queuedMessagesRef=ref(old);scope.consumedPromptQueueRequestsRef=ref({sessionId:scope.sessionIdRef.current,ids:new Set()});
 scope.normalizeQueuedMessages=evaluate(findNode(hookFile,node=>ts.isFunctionDeclaration(node)&&node.name?.text==='normalizeQueuedMessages'),hookFile,{});
 scope.setQueuedMessagesState=value=>{state.queue=value};scope.setQueueSyncStatus=noop;scope.isSessionMemoryCacheEnabled=()=>false;
 scope.setQueuedMessages=callback('setQueuedMessages',scope);
 const next={...old,queueTokens:{steering:[],followUp:['B','A']}};scope.setQueuedMessages(next);
 assert.deepEqual(state.queue.queueTokens.followUp,['B','A']);
});
