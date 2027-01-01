"use client";

import { matchesClientPromptAttempt } from "@/lib/codex-persisted-delivery";
import { reconcileObservedPromptSubmission } from "@/lib/prompt-observer-reconciliation";
import { takeMemoryComposerRecovery } from "@/lib/agent-client";
import { beginConnectionAttempt } from "@/lib/connection-diagnostics-client";
import type { DebugClientLease, DebugStreamCloseReason } from "@/lib/debug-types";
import { trackEventSource } from "@/lib/page-debug";
import { createMultiplexedAgentEventSource } from "@/lib/client-event-mux";

import { resolveExecutionEngine } from "@/lib/execution-engine-context";
import { isAcpTranscriptDelivered } from "./use-agent-session/acpDeliveryMatcher";
import { acceptTaskTiming, observeTaskStart, type NativeTaskClock } from "@/lib/native-task-clock";
import { initializeNativeComposerModeStore, parseComposerModeStatus } from "@/lib/native-composer-mode-store";
import type { ContextUsage } from "@/lib/pi-types";
import { formatPostCompactionContextReason } from "@/lib/post-compaction-context";
import type {SessionUsageSnapshot} from "@/lib/session-usage";
import { createPricingRateResolver, useUsagePricingRates } from "@/lib/client-usage-pricing";
import { useState, useCallback, useRef, useEffect, useEffectEvent, useLayoutEffect, useMemo, useReducer } from "react";
import {
  AgentMessage,
  SessionInfo,
  SessionTreeNode,
  ToolResultMessage,
  UserMessage,
} from "@/lib/types";
import { completeActiveToolResult } from "@/lib/tool-public-status";
import { normalizeToolCalls } from "@/lib/normalize";
import { withTranscriptNotices, type TranscriptNotice } from "@/lib/transcript-notices";
import {
  isPromptRejectedError,
  AgentCommandError,
  readPromptReceipt,
  isPromptSubmissionDispatching,
  isStreamingPromptDispatchingForSession,
  sendAgentCommand,
} from "@/lib/agent-client";
import { discardPromptSubmissionsForSession, getPendingPromptSubmissions, confirmPromptRecoveryStored, markPromptSubmissionsRecalled, reconcilePromptSubmission, mergeServerPromptSubmissions, releasePromptSubmission, recordObservedPiUserEntry, type PendingPromptSubmission, type PromptSubmissionPreviewIdentity } from "@/lib/prompt-submissions";
import {
  clearSessionViewCache,
  deleteSessionViewSnapshot,
  deleteSessionWireBaseline,
  getSessionViewSnapshot,
  getSessionWireBaseline,
  peekSessionViewSnapshot,
  setSessionViewSnapshot,
  setSessionWireBaseline,
} from "@/lib/session-view-cache";
import {
  buildSessionSyncUrl,
  bumpSessionEpoch,
  getSessionEpoch,
  isEpochFresh,
  isSessionMemoryCacheEnabled,
  invalidatesSessionHistory,
  reconcileSyncResponse,
  preserveLoadedHistoryPrefix,
  viewMatchesBaseline,
} from "@/lib/session-sync-client";

import { waitForInFlightSessionPrefetch } from "@/lib/session-view-prefetch";
import { claimCodexDiskReloadNotice, CODEX_DISK_RELOAD_NOTICE_EVENT, isSessionResidentFresh, markSessionResidentFresh, takePendingCodexDiskReloadNotices, cancelBackgroundSessionPreload, type CodexDiskReloadNotice } from "@/lib/session-preload";
import { clampModelThinkingLevel } from "@/lib/model-thinking-level";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { THINKING_PERSISTENCE_KEY, parsePersistedThinkingLevel, thinkingRestoreDecision } from "@/lib/thinking-persistence";
import { setNewSessionModelPreference } from "@/lib/new-session-model-preference";
import { readSessionWireDisk } from "@/lib/session-sync-storage";
import { createSessionLoadDeadline, SESSION_LOAD_TIMEOUT_ERROR, SESSION_LOAD_CHANGING_ERROR } from "@/lib/session-load-deadline";
import { clearDraft, rekeyDraft, restoreDraftSubmission, type ChatDraftFile, type ComposerFileRecovery } from "@/lib/draft-store";
import { CONFIGURED_TOOL_PRESET, getPresetFromToolNames, type ToolPreset } from "@/lib/tool-presets";
import type { SessionStatsInfo } from "@/lib/pi-types";
import type { SessionFileStats } from "@/lib/session-stats";
import { bindUserMessageIdentity, bindUserHistoryIdentities, bindLiveAssistantMessage, preserveLiveAssistantMessages, reconcileDeliveredUserEntry, reconcileUserReceipt, preservePendingUserMessage, preserveLiveUserMessages, type OptimisticUserMessage, type LiveAssistantRunIdentity } from "@/lib/prompt-recovery";
import { waitForPromptPreparation } from "@/lib/prompt-preparation";
import { AgentEventConnection } from "@/lib/agent-event-connection";
import { isNestedToolExecutionEvent, isSystemMessageEvent } from "@/lib/agent-event-wire";
import { isHiddenCustomMessage, markLatestAssistantRetryAttempt } from "@/lib/message-display";
import { getToolExecutionProgress } from "@/lib/tool-execution-progress";
import { CODEMODE_TOOL_NAME, getCodemodeProgress } from "@/lib/codemode-view";
import { bareMcpOpensSettings } from "@/lib/mcp-command";
import type { SettingsSection } from "@/lib/settings-navigation";
import {
  INITIAL_STREAMING_STATE,
  streamReducer,
  type ClientAssistantMessageEvent,
} from "@/lib/streaming-message";
import {
  getEnhancementWindow,
  registerSessionReloadAliases,
} from "@/lib/enhancement-chat-bridge";
import { recallSessionQueue, restoreRecalledPrompts, type RecalledPromptRestoration } from "@/lib/queue-recall-client";
import { pendingSessionInfo } from "@/lib/session-catalog-client";
import { isNativeNotificationEnabled } from "@/lib/native-notifications";

import {
  NATIVE_STATE_HEADERS,
  normalizeQueuedMessages,
  filterConsumedQueueRequests,
  assistantRunIdentityFor,
  asConcreteThinkingLevel,
  isAbortError,
  PROMPT_SETTLE_INITIAL_DELAY_MS,
  PROMPT_SETTLE_POLL_MS,
  PROMPT_SETTLE_MAX_MS,
  EVENT_STREAM_IDLE_GRACE_MS,
  EVENT_STREAM_READY_TIMEOUT_MS,
  EVENT_STREAM_RECONNECT_DELAY_MS,
  delay,
  getResidentSessionData,
  type SessionData,
  type QueuedMessages,
  type NoticeType,
  type NoticeItem,
  type AgentPhase,
  type CompactResultInfo,
  type SlashCommandInfo,
  type BuiltinSlashCommandResult,
  type UseAgentSessionOptions,
  type ThinkingLevelOption,
  type ChatInputHandle,
  type AttachedImage,
  type ConcreteThinkingLevel,
  type SelectedModel,
  type AgentEvent,
  type AgentStateResponse,
  type CodexServiceTier,
  type EngineModeOption,
  type LastAssistantTextResponse,
} from "./use-agent-session/session-types-and-utils";
import { processAgentSessionEvent } from "./use-agent-session/processAgentEvent";
import { runBuiltinSlashCommand } from "./use-agent-session/runBuiltinSlashCommand";
import { runSessionSendAction } from "./use-agent-session/runSessionSend";
import { useNoticeQueueController } from "./use-agent-session/useNoticeQueueController";
import { useSessionScrollController } from "./use-agent-session/useSessionScrollController";
import { useExtensionUiController } from "./use-agent-session/useExtensionUiController";
import { useSessionSlashCommands } from "./use-agent-session/useSessionSlashCommands";
import { useSessionDebugSnapshot } from "./use-agent-session/useSessionDebugSnapshot";
import { useSessionTreeActions } from "./use-agent-session/useSessionTreeActions";
import { useIdleMessageReader } from "./use-agent-session/useIdleMessageReader";
import { computeSessionStats, persistResidentSessionView, useSessionCacheInvalidation } from "./use-agent-session/session-stats-and-cache";
import { useAgentLeaseAndVisibility } from "./use-agent-session/useAgentLeaseAndVisibility";
import { useSessionReconciliation } from "./use-agent-session/useSessionReconciliation";
import { DEFAULT_ACP_MODE_OPTIONS, DEFAULT_CODEX_MODE_OPTIONS } from "@/components/EngineModeSelector";
import { handleConfirmPendingSubmissionError, settleNonUnknownPendingReceipt, usePendingSubmissionRecovery } from "./use-agent-session/usePendingSubmissionRecovery";
import { useSessionModelsAndTools } from "./use-agent-session/useSessionModelsAndTools";
import { useNewSessionCreator } from "./use-agent-session/useNewSessionCreator";
import type { StagedEditProposal } from "@/lib/staged-edit-store";

export {
  isAbortError,
  type SessionData,
  type QueuedMessages,
  type NoticeType,
  type NoticeItem,
  type AgentPhase,
  type CompactResultInfo,
  type SlashCommandInfo,
  type BuiltinSlashCommandResult,
  type UseAgentSessionOptions,
  type ThinkingLevelOption,
  type ChatInputHandle,
  type AttachedImage,
  type EngineModeOption,
  type CodexServiceTier,
};

function isSessionDeletedFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { status?: unknown; code?: unknown };
  return record.status === 410 || record.code === "session_deleted";
}

export function useAgentSession(opts: UseAgentSessionOptions & { onSessionDeleted?: (sessionId: string) => void; onPendingSessionRejected?: (sessionId: string) => void }) {
  const {
    session, newSessionCwd, newSessionDraftKey, onAgentEnd, onAttentionNeeded, onSessionCreated, onSessionSubmissionChange, onSessionDeleted, onPendingSessionRejected, onSessionForked,
    modelsRefreshKey, onBranchDataChange, onDebugSnapshotReaderChange, onSessionStatsPanelOpen,
    onOpenSettings,
  } = opts;
  const onSessionDeletedRef = useRef(onSessionDeleted);
  onSessionDeletedRef.current = onSessionDeleted;
  const onPendingSessionRejectedRef = useRef(onPendingSessionRejected);
  onPendingSessionRejectedRef.current = onPendingSessionRejected;
  const executionEngine = resolveExecutionEngine(opts.executionEngine, "pi", session?.id);
  const connectionId = opts.connectionId;

  const isNew = session === null && newSessionCwd !== null;
  const isPendingLocalOnly = Boolean(session?.submissionPending && !session.path);

  const [data, setData] = useState<SessionData | null>(() => (session && !isPendingLocalOnly ? getResidentSessionData(session.id) : null));
  const [loading, setLoading] = useState(!isNew && !isPendingLocalOnly && !data);
  const [error, setError] = useState<string | null>(isPendingLocalOnly ? "Session not found" : null);
  const [historyPageNotice, setHistoryPageNotice] = useState<{sessionId:string; generation:number; leafId:string|null; before:string|null; message:string} | null>(null);
  const [historySyncing, setHistorySyncing] = useState(false);
  const historySyncOwnerRef = useRef<object | null>(null);
  const [activeLeafId, setActiveLeafId] = useState<string | null>(data?.leafId ?? null);
  const [messages, setMessages] = useState<AgentMessage[]>(data?.context.messages ?? []);
  const [activeToolResults, setActiveToolResults] = useState<Map<string, ToolResultMessage>>(new Map());
  const [entryIds, setEntryIds] = useState<string[]>(data?.context.entryIds ?? []);
  const [historyCursor, setHistoryCursor] = useState<string | null>(data?.context.oldestEntryId ?? null);
  const [hasEarlierMessages, setHasEarlierMessages] = useState(data?.context.hasMore ?? false);
  const [streamState, dispatch] = useReducer(streamReducer, INITIAL_STREAMING_STATE);
  const [agentRunning, setAgentRunning] = useState(false);
  const [nativeTaskClock, setNativeTaskClock] = useState<NativeTaskClock | null>(null);
  const nativeTaskClockRef = useRef<NativeTaskClock | null>(null);
  const [bashRunning, setBashRunning] = useState(false);
  const [pendingBash, setPendingBash] = useState<{ command: string; excludeFromContext: boolean } | null>(null);
  const [retryInfo, setRetryInfo] = useState<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>(null);
  const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null);
  const [contextUsageUnavailable, setContextUsageUnavailable] = useState<{
    sessionId: string;
    engine: "pi" | "codex" | "acp";
    reason: string;
  } | null>(null);
  const [forkingEntryId, setForkingEntryId] = useState<string | null>(null);
  const [agentPhase, setAgentPhase] = useState<AgentPhase>(null);
  const [stopRequested, setStopRequested] = useState(false);
  const stopRequestedRef = useRef(false);
  const preparationRef = useRef<AbortController | null>(null);
  const stopInFlightRef = useRef<Promise<void> | null>(null);
  const forkInFlightRef = useRef(false);
  useEffect(() => { stopRequestedRef.current = false; setStopRequested(false); }, [session?.id]);
  useEffect(() => {
    if (!agentRunning && !bashRunning) { stopRequestedRef.current = false; setStopRequested(false); }
  }, [agentRunning, bashRunning]);
  const [sessionStatsOverride, setSessionStatsOverride] = useState<SessionStatsInfo | null>(null);
  const pricingRates = useUsagePricingRates();
  const [queuedMessages, setQueuedMessagesState] = useState<QueuedMessages>(() =>
    session && isSessionMemoryCacheEnabled()
      ? normalizeQueuedMessages(getSessionViewSnapshot(session.id, false)?.queuePreview)
      : { steering: [], followUp: [] });
  const queuedMessagesRef = useRef(queuedMessages);
  const consumedPromptQueueRequestsRef = useRef<{ sessionId: string | null; ids: Set<string> }>({ sessionId: session?.id ?? null, ids: new Set() });
  const [queueSyncStatus, setQueueSyncStatus] = useState<"loading" | "ready" | "error">(session?.id.startsWith("codex:") ? "loading" : "ready");
  const eventConnectionRef = useRef<AgentEventConnection | null>(null);
  const leaseDebugRef = useRef<Pick<DebugClientLease, "renewStartedAt" | "inFlightSince" | "requests" | "unanswered" | "errors" | "last">>({
    renewStartedAt: null, inFlightSince: null, requests: 0, unanswered: 0, errors: 0, last: null,
  });
  const isCompactingRef = useRef(false);
  const eventStreamGraceDueAtRef = useRef<number | null>(null);
  const eventStreamGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const eventStreamGraceGenerationRef = useRef(0);
  const eventStreamGraceActiveRef = useRef(false);
  const sessionIdRef = useRef<string | null>(session?.id ?? null);
  // One live owner writes queue state and its non-authoritative resident preview.
  const setQueuedMessages = useCallback((value: QueuedMessages) => {
    const normalized = normalizeQueuedMessages(value);
    const sid = sessionIdRef.current;
    const consumed = consumedPromptQueueRequestsRef.current;
    // Codex native queue allows repeated client request IDs. A user receipt
    // cannot identify which independently queued native item was consumed.
    const next = sid && !sid.startsWith("codex:") && consumed.sessionId === sid
      ? filterConsumedQueueRequests(normalized, consumed.ids)
      : normalized;
    setQueueSyncStatus("ready");
    const previous = queuedMessagesRef.current;
    if (next.steering.length === previous.steering.length && next.followUp.length === previous.followUp.length
      && next.steering.every((text, i) => text === previous.steering[i])
      && next.followUp.every((text, i) => text === previous.followUp[i])
      && JSON.stringify(next.deliveryStates) === JSON.stringify(previous.deliveryStates)
      && JSON.stringify(next.requestIds) === JSON.stringify(previous.requestIds)
      && JSON.stringify(next.queueTokens) === JSON.stringify(previous.queueTokens)) return;
    queuedMessagesRef.current = next;
    setQueuedMessagesState(next);
    const resident = sid && isSessionMemoryCacheEnabled() ? getSessionViewSnapshot(sid, false) : null;
    if (resident) setSessionViewSnapshot({ ...resident, queuePreview: next });
  }, []);
  const rememberConsumedQueueRequest = useCallback((sid: string, requestId: string) => {
    let consumed = consumedPromptQueueRequestsRef.current;
    if (consumed.sessionId !== sid) {
      consumed = { sessionId: sid, ids: new Set<string>() };
      consumedPromptQueueRequestsRef.current = consumed;
    }
    if (consumed.ids.has(requestId)) return;
    consumed.ids.add(requestId);
    while (consumed.ids.size > 512) consumed.ids.delete(consumed.ids.values().next().value!);
    setQueuedMessages(queuedMessagesRef.current);
  }, [setQueuedMessages]);
  const currentPromptSessionId = session?.id ?? sessionIdRef.current ?? undefined;
  const sessionPropIdRef = useRef<string | null>(session?.id ?? null);
  // False while the session carries no tool selection of its own, so its loadout
  // follows settings.json defaultTools and the picker must say so rather than
  // labelling it with whichever preset the resolved tools happen to match.
  const sessionToolsPinnedRef = useRef(false);
  const agentRunningRef = useRef(false);
  // Lifecycle events outrank state snapshots already in flight.
  const agentStateRevisionRef = useRef(0);
  const sdkAgentActiveRef = useRef(false);
  const rpcPromptPendingRef = useRef(false);
  const notifiedPromptRunIdRef = useRef(-1);
  const bashRunningRef = useRef(false);
  const bashRecoveryIdRef = useRef(0);
  const waitForBashSettlementRef = useRef<((sid: string) => Promise<void>) | null>(null);
  const handleAgentEventRef = useRef<((event: AgentEvent) => void) | null>(null);
  const executeBashRef = useRef<(command: string, excludeFromContext: boolean) => Promise<void> | undefined>(undefined);
  const ensuringNewSessionRef = useRef<Promise<string | null> | null>(null);
  const creationRequestIdRef = useRef<string | null>(null);
  const newSessionPromotedRef = useRef(false);
  const promptRunIdRef = useRef(0);
  const assistantRunIdentityRef = useRef<LiveAssistantRunIdentity | null>(null);
  const optimisticUserMessageRef = useRef<OptimisticUserMessage | null>(null);
  const draftKeyAliasesRef = useRef(new Map<string, string>());
  const sessionHookMountedRef = useRef(true);
  // In-flight session reads, keyed by session id (or force:<id> for fresh reads).
  const loadFlightsRef = useRef(new Map<string, Promise<unknown>>());
  const loadFlightSignalsRef = useRef(new WeakMap<Promise<unknown>, AbortSignal>());
  const latestLoadRequestRef = useRef<object | null>(null);
  const historyRecoveryTimerRef = useRef<{ id: ReturnType<typeof setTimeout>; sid: string } | null>(null);
  const historyRecoveryPendingDirtySidRef = useRef<string | null>(null);
  // Latest settled view state, readable from the unmount cleanup without
  // re-subscribing it. Assigned every render like sessionPropIdRef below.
  const dataRef = useRef<SessionData | null>(null);
  const messagesRef = useRef<AgentMessage[]>([]);
  const entryIdsRef = useRef<string[]>([]);
  const activeLeafIdRef = useRef<string | null>(null);
  const historyCursorRef = useRef<string | null>(null);
  const hasEarlierMessagesRef = useRef(false);
  const pageHiddenRef = useRef(false);
  const historyNoticeViewRef = useRef({sid: session?.id ?? null, leaf: activeLeafId, generation: 0});
  if (historyNoticeViewRef.current.sid !== (session?.id ?? null) || historyNoticeViewRef.current.leaf !== activeLeafId) {
    historyNoticeViewRef.current = {sid: session?.id ?? null, leaf: activeLeafId, generation: historyNoticeViewRef.current.generation + 1};
  }

  sessionPropIdRef.current = session?.id ?? null;
  dataRef.current = data;
  messagesRef.current = messages;
  entryIdsRef.current = entryIds;
  activeLeafIdRef.current = activeLeafId;
  historyCursorRef.current = historyCursor;
  hasEarlierMessagesRef.current = hasEarlierMessages;

  if (!eventConnectionRef.current) {
    eventConnectionRef.current = new AgentEventConnection({
      createSource: (sid) => trackEventSource("agent", createMultiplexedAgentEventSource(sid), sid),
      onEvent: (event, sid) => {
        if (sessionIdRef.current === sid) handleAgentEventRef.current?.(event as AgentEvent);
      },
      shouldMaintain: (sid) => (
        sessionHookMountedRef.current
        && sessionIdRef.current === sid
        && !pageHiddenRef.current
        && (typeof document === "undefined" || document.visibilityState !== "hidden")
        && (
          agentRunningRef.current
          || eventStreamGraceActiveRef.current
          || sessionPropIdRef.current === sid
        )
      ),
      readinessTimeoutMs: EVENT_STREAM_READY_TIMEOUT_MS,
      reconnectDelayMs: EVENT_STREAM_RECONNECT_DELAY_MS,
      heartbeatTimeoutMs: 75_000,
      onUnexpectedError: (error) => {
        console.error("Failed to maintain the agent event stream:", error);
      },
    });
  }

  const loadSessionBridgeRef = useRef<(sid: string, showLoading?: boolean, includeState?: boolean) => Promise<unknown>>(async () => null);
  const clearSlashCommandsBridgeRef = useRef<() => void>(() => {});
  const cancelEventStreamGraceBridgeRef = useRef<() => void>(() => {});
  const closeEventsBridgeRef = useCallback((reason?: DebugStreamCloseReason) => {
    eventConnectionRef.current?.close(reason);
  }, []);
  const maintainEventsConnectedBridgeRef = useCallback((sid: string) => {
    eventConnectionRef.current?.maintain(sid);
  }, []);

  const {
    noticeState,
    dispatchNotice,
    addNotice,
    dismissNotice,
    setPausedNoticeId,
  } = useNoticeQueueController();

  const {
    promptAnchorActive,
    setPromptAnchorActive,
    promptScrollRevision,
    setPromptScrollRevision,
    showScrollToBottom,
    scrollContainerRef,
    lastUserMsgRef,
    pendingScrollToUserRef,
    initialScrollDoneRef,
    isNearBottomRef,
    previousScrollTopRef,
    liveFollowFrameRef,
    scrollToBottom,
    scrollToMessage,
    scrollUserMsgToTop,
  } = useSessionScrollController({
    deferInitialScroll: opts.deferInitialScroll,
    agentRunning,
    agentRunningRef,
    messagesLength: messages.length,
    loading,
    hasError: Boolean(error),
  });

  const {
    extensionDialogs,
    setExtensionDialogs,
    extensionCustomUis,
    setExtensionCustomUis,
    setWebCardFallbacks,
    webCardsRevision,
    setWebCardsRevision,
    extensionStatuses,
    setExtensionStatuses,
    extensionWidgets,
    setExtensionWidgets,
    extensionUiCountRef,
    extensionUiRevisionRef,
    extensionDialog,
    waitingExtensionDialogCount,
    extensionCustomUi,
    waitingExtensionCustomUiCount,
    hiddenExtensionCount,
    restoreHiddenExtensionUi,
    closeExtensionUi,
    respondToExtensionUi,
    sendExtensionCustomInput,
    checkPendingExtensionUi,
    handleExtensionUiRequest,
    webCardWaits,
    answerWebCard,
    fallBackWebCard,
  } = useExtensionUiController({
    sessionId: session?.id ?? null,
    sessionIdRef,
    addNotice,
    onAttentionNeeded,
    chatInputRef: opts.chatInputRef,
  });

  const defaultModesForEngine = useMemo<EngineModeOption[]>(() => {
    if (executionEngine === "acp") return [...DEFAULT_ACP_MODE_OPTIONS];
    if (executionEngine === "codex" && (!session?.id || session.id.startsWith("codex:native:"))) {
      return [...DEFAULT_CODEX_MODE_OPTIONS];
    }
    return [];
  }, [executionEngine, session?.id]);
  const [engineModeId, setEngineModeId] = useState<string>("default");
  const [availableEngineModes, setAvailableEngineModes] = useState<EngineModeOption[]>(defaultModesForEngine);
  const [serviceTier, setServiceTier] = useState<CodexServiceTier>("default");
  const engineModeIdRef = useRef<string>("default");
  engineModeIdRef.current = engineModeId;
  const serviceTierRef = useRef<CodexServiceTier>("default");
  serviceTierRef.current = serviceTier;

  useEffect(() => {
    setEngineModeId("default");
    engineModeIdRef.current = "default";
    setAvailableEngineModes(defaultModesForEngine);
    setServiceTier("default");
    serviceTierRef.current = "default";
  }, [executionEngine, session?.id, defaultModesForEngine]);

  const [pendingStagedEdits, setPendingStagedEdits] = useState<StagedEditProposal[]>([]);
  const resolveStagedEditLocally = useCallback((id: string) => {
    setPendingStagedEdits((prev) => prev.filter((item) => item.id !== id));
  }, []);

  useEffect(() => {
    const sid = session?.id;
    setPendingStagedEdits([]);
    if (!sid) return;
    const ctrl = new AbortController();
    fetch(`/api/staged-edits?sessionId=${encodeURIComponent(sid)}`, { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { proposals?: StagedEditProposal[] } | null) => {
        if (!ctrl.signal.aborted && Array.isArray(data?.proposals)) {
          setPendingStagedEdits(data.proposals);
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [session?.id]);

  const cancelEventStreamGrace = useCallback(() => {
    cancelEventStreamGraceBridgeRef.current();
  }, []);

  const {
    modelCatalogScope,
    modelNames,
    modelList,
    modelError,
    modelsLoading,
    thinkingPersistenceEnabled,
    lastThinkingRestoreRef,
    modelScopeWarnings,
    modelThinkingLevels,
    modelThinkingLevelMaps,
    newSessionModel,
    setNewSessionModel,
    newSessionDefaultModel,
    setNewSessionDefaultModel,
    displayModelSnapshotRef,
    pendingNewSessionSettingsPromiseRef,
    toolPreset,
    setToolPresetState,
    newSessionThinkingLevel,
    setNewSessionThinkingLevel,
    newSessionDefaultThinkingLevel,
    setNewSessionDefaultThinkingLevel,
    currentThinkingOverride,
    setCurrentThinkingOverride,
    liveThinkingLevel,
    setLiveThinkingLevel,
    settingsEventRevisionRef,
    currentModelOverride,
    setCurrentModelOverride,
    currentModelOverrideRef,
    liveModel,
    setLiveModel,
    pendingModel,
    setPendingModel,
    modelSwitching,
    isCompacting,
    setIsCompacting,
    autoCompactionEnabled,
    setAutoCompactionEnabled,
    compactError,
    setCompactError,
    compactResult,
    setCompactResult,
    newSessionModelOverrideRef,
    modelCatalogReadyRef,
    modelCatalogScopeRef,
    thinkingLevelOverrideRef,
    thinkingLevelPinsRef,
    defaultThinkingLevelRef,
    modelSwitchPendingRef,
    thinkingScope,
    thinkingNativeReady,
    thinkingNativeReadyRef,
    thinkingRequestRef,
    loadTools,
    updateNewCodexSettings,
    handleModelChange,
    handleCompact,
    loadModels,
    handleToolPresetChange: handleToolPresetChangeInner,
  } = useSessionModelsAndTools({
    executionEngine,
    connectionId,
    isNew,
    newSessionCwd,
    newSessionDraftKey,
    sessionId: session?.id ?? null,
    sessionCwd: session?.cwd ?? null,
    modelsRefreshKey,
    initialModelNames: opts.initialModelNames,
    externalSetToolPreset: opts.setToolPreset,
    sessionIdRef,
    sessionPropIdRef,
    sessionHookMountedRef,
    sessionToolsPinnedRef,
    ensuringNewSessionRef,
    assistantRunIdentityRef,
    agentStateRevisionRef,
    extensionStatuses,
    setExtensionDialogs,
    setExtensionCustomUis,
    setWebCardFallbacks,
    setExtensionStatuses,
    setExtensionWidgets,
    addNotice,
    loadSessionRef: loadSessionBridgeRef,
    cancelEventStreamGrace,
    closeEvents: closeEventsBridgeRef,
    maintainEventsConnected: maintainEventsConnectedBridgeRef,
    clearSlashCommandsRef: clearSlashCommandsBridgeRef,
  });
  isCompactingRef.current = isCompacting;

  const activeModelOverride = (currentModelOverride && currentModelOverride.sid === (session?.id ?? sessionIdRef.current))
    ? { provider: currentModelOverride.provider, modelId: currentModelOverride.modelId }
    : null;
  const currentModel = activeModelOverride ?? liveModel ?? data?.context.model ?? pendingModel ?? null;
  const displayModel = isNew
    ? (newSessionModel ?? newSessionDefaultModel)
    : currentModel ?? (data?.context.messages.length === 0 ? newSessionDefaultModel : null);
  const contextThinkingLevel = asConcreteThinkingLevel(
    data?.context.thinkingLevel && data.context.thinkingLevel !== "off"
      ? data.context.thinkingLevel
      : null,
  );
  const currentThinkingLevel = currentThinkingOverride ?? liveThinkingLevel ?? contextThinkingLevel;
  const requestedDisplayThinkingLevel = isNew
    ? (newSessionThinkingLevel ?? newSessionDefaultThinkingLevel)
    : currentThinkingLevel ?? (data?.context.messages.length === 0 ? newSessionDefaultThinkingLevel : null);
  const displayThinkingLevel = clampModelThinkingLevel(requestedDisplayThinkingLevel, displayModel
    ? modelThinkingLevels[`${displayModel.provider}:${displayModel.modelId}`] : null);
  displayModelSnapshotRef.current = {
    model: displayModel,
    thinkingLevel: displayThinkingLevel,
  };
  const composerDraftKey = session?.id ?? newSessionDraftKey ?? undefined;

  const recordNativeTaskTiming = useCallback((sid: string, timing: unknown, confirmedRunning = false) => {
    if (sessionIdRef.current !== sid || (sessionPropIdRef.current && sessionPropIdRef.current !== sid)) return;
    const next = acceptTaskTiming(nativeTaskClockRef.current, sid, timing, { confirmedRunning });
    if (next !== nativeTaskClockRef.current) {
      nativeTaskClockRef.current = next;
      setNativeTaskClock(next);
    }
  }, []);
  const observeNativeTaskStart = useCallback((sid: string, taskId?: string) => {
    if (sessionIdRef.current !== sid || (sessionPropIdRef.current && sessionPropIdRef.current !== sid)) return;
    const next = observeTaskStart(nativeTaskClockRef.current, sid, Date.now(), taskId);
    if (next !== nativeTaskClockRef.current) {
      nativeTaskClockRef.current = next;
      setNativeTaskClock(next);
    }
  }, []);

  const syncLiveModel = useCallback((state?: AgentStateResponse, stateSid?: string) => {
    const sid = stateSid ?? sessionIdRef.current;
    if (typeof state?.modeId === "string" && state.modeId.trim()) {
      const nextMode = state.modeId.trim();
      setEngineModeId(nextMode);
      engineModeIdRef.current = nextMode;
    }
    if (Array.isArray(state?.availableModes) && state.availableModes.length > 0) {
      setAvailableEngineModes(state.availableModes);
    }
    if (state?.serviceTier === "fast" || state?.serviceTier === "default") {
      setServiceTier(state.serviceTier);
      serviceTierRef.current = state.serviceTier;
    }
    if (executionEngine !== "codex") {
      setLiveModel(state?.model
        ? { provider: state.model.provider, modelId: state.model.id }
        : null);
      if (state?.thinkingLevel !== undefined) {
        setLiveThinkingLevel(asConcreteThinkingLevel(state.thinkingLevel));
      }
      return;
    }

    if (state?.model) {
      const override = currentModelOverrideRef.current;
      const isCurrentSessionPending = override && override.sid === sid && modelSwitchPendingRef.current;
      if (isCurrentSessionPending) {
        // 当前会话已有模型写入请求在途（尚未回执），旧 read 绝不覆盖 liveModel，更不能提前清空 override
      } else {
        setLiveModel({ provider: state.model.provider, modelId: state.model.id });
        if (override && override.sid === sid && !modelSwitchPendingRef.current) {
          // 写已结束或回执已完成，权威读取到达后清除 override，允许后续外部更改正常可见
          setCurrentModelOverride(null);
        }
      }
    } else {
      setLiveModel(null);
    }
    if (state?.thinkingLevel !== undefined) {
      setLiveThinkingLevel(asConcreteThinkingLevel(state.thinkingLevel));
    }
  }, [executionEngine]);

  const resolveComposerDraftKey = useCallback((key: string | undefined) => {
    if (!key) return undefined;
    let resolved = key;
    const visited = new Set<string>();
    while (!visited.has(resolved)) {
      visited.add(resolved);
      const next = draftKeyAliasesRef.current.get(resolved);
      if (!next) break;
      resolved = next;
    }
    return resolved;
  }, []);

  const restoreSubmission = useCallback((
    text: string,
    images: Array<{ data: string; mimeType: string }> | undefined,
    targetDraftKey: string | undefined,
    files?: ChatDraftFile[],
  ) => {
    const draftImages = images?.map(({ data, mimeType }) => ({ data, mimeType }));
    const destinationDraftKey = resolveComposerDraftKey(targetDraftKey);
    if (
      !sessionHookMountedRef.current
      && !newSessionPromotedRef.current
      && targetDraftKey === newSessionDraftKey
    ) return;
    const input = opts.chatInputRef?.current;
    if (input) {
      input.restoreSubmission(text, draftImages, destinationDraftKey, files);
    } else if (destinationDraftKey) {
      restoreDraftSubmission(destinationDraftKey, text, draftImages, files);
    }
  }, [newSessionDraftKey, opts.chatInputRef, resolveComposerDraftKey]);

  const sessionStats = useMemo(() => computeSessionStats({
    sessionId: sessionIdRef.current ?? session?.id ?? "",
    sessionName: session?.name,
    executionEngine,
    data,
    messages,
    sessionStatsOverride,
    contextUsage,
    contextUsageUnavailable,
    resolveRate: createPricingRateResolver(pricingRates),
  }), [messages, sessionStatsOverride, contextUsage, contextUsageUnavailable, executionEngine, data, session?.id, session?.name, pricingRates]);

  const loadSession = useCallback(async (sid: string, showLoading = false, includeState = false, options?: { force?: boolean; streamRetry?: boolean; streamRetryCount?: number; abortRetry?: boolean; signal?: AbortSignal; resident?: boolean; skipHistoryIfFresh?: boolean }): Promise<unknown> => {
    if (sessionIdRef.current === sid && (showLoading || options?.force)) {
      historyNoticeViewRef.current.generation += 1;
      setHistoryPageNotice(null);
    }
    const syncOwner = {};
    const tracksCurrentView = sessionHookMountedRef.current && sessionIdRef.current === sid;
    if (tracksCurrentView) historySyncOwnerRef.current = syncOwner;
    const ownsSyncPresentation = () => tracksCurrentView && sessionHookMountedRef.current
      && sessionIdRef.current === sid && historySyncOwnerRef.current === syncOwner;
    if (ownsSyncPresentation()) setHistorySyncing(true);
    try {
    if (historyRecoveryTimerRef.current && historyRecoveryTimerRef.current.sid === sid && sessionIdRef.current === sid) {
      clearTimeout(historyRecoveryTimerRef.current.id);
      historyRecoveryTimerRef.current = null;
    }
    // Linear Codex ancestors and the moving tail share this existing read owner.
    // Commit an older page before a fresh tail can replace its boundary.
    if (sid.startsWith("codex:")) await loadFlightsRef.current.get(`history-page:${sid}`);
    if (options?.signal?.aborted) return null;
    // Single-flight: concurrent reads for the same session (mount + SSE settle +
    // reconcile) share one request unless the caller forces a fresh read.
    const syncEnabled = isSessionMemoryCacheEnabled();
    // Every new request supersedes earlier reads; only same-epoch reads may share a flight.
    // Foreground selection must not queue behind a speculative background read.
    // Cancel only its history GET; model runs, submissions and explicit reloads are untouched.
    if (options?.resident && syncEnabled) cancelBackgroundSessionPreload(sid);
    if (options?.resident && (!sessionHookMountedRef.current || sessionIdRef.current !== sid)) return null;
    const reuseResident = Boolean(options?.resident && !options.force && syncEnabled && isSessionResidentFresh(sid) && getSessionWireBaseline(sid, false)?.data && !getSessionViewSnapshot(sid, false)?.livePreview);
    const previousEpoch = getSessionEpoch(sid);
    const inflight = !options?.force ? loadFlightsRef.current.get(`${sid}:${previousEpoch}:${syncEnabled}:${includeState}`) : undefined;
    if (inflight && !loadFlightSignalsRef.current.get(inflight)?.aborted) return await inflight;
    const requestEpoch = bumpSessionEpoch(sid);
    const readOwner = {};
    latestLoadRequestRef.current = readOwner;
    const ownsCurrentView = () => sessionHookMountedRef.current && sessionIdRef.current === sid
      && latestLoadRequestRef.current === readOwner && isSessionMemoryCacheEnabled() === syncEnabled;
    const flightKey = `${sid}:${requestEpoch}:${syncEnabled}:${includeState}`;
    const isCurrentRead = (readSignal?: AbortSignal) => !options?.signal?.aborted && !readSignal?.aborted
      && sessionHookMountedRef.current && sessionIdRef.current === sid
      && isEpochFresh(sid, requestEpoch) && isSessionMemoryCacheEnabled() === syncEnabled;
    const cachedWire = syncEnabled ? getSessionWireBaseline(sid) : null;
    let wireBaseline = cachedWire?.data ? cachedWire : null;
    let baseRevision = wireBaseline?.revision ?? null;
  const flight = (async (): Promise<unknown> => {
    let messagesLoaded = false;
    let willRetryAbort = false;
    let readDiagnostic: ReturnType<typeof beginConnectionAttempt> | undefined;
    let readStatus: number | undefined;
    const deadline = createSessionLoadDeadline(options?.signal);
    const isActiveHistoryRead = () => {
      deadline.signal.throwIfAborted();
      return isCurrentRead(deadline.signal);
    };
    try {
      const skipHistory = Boolean(options?.skipHistoryIfFresh && dataRef.current?.sessionId === sid);
      if (skipHistory) {
        const cachedData = dataRef.current;
        if (cachedData) {
          if (cachedData.usage !== undefined) setContextUsage(cachedData.usage.contextUsage);
          sessionToolsPinnedRef.current = cachedData.toolNames !== undefined;
          setToolPresetState(cachedData.toolNames !== undefined ? getPresetFromToolNames(cachedData.toolNames) : CONFIGURED_TOOL_PRESET);
          if (syncEnabled && cachedData.snapshotRevision && cachedData.treeFormat === "summary") {
            if (!getSessionWireBaseline(sid, false)) {
              setSessionWireBaseline({
                sessionId: sid,
                revision: cachedData.snapshotRevision,
                messages: cachedData.context.messages,
                entryIds: cachedData.context.entryIds,
                data: cachedData,
              }, false);
            }
            markSessionResidentFresh(sid);
          }
        }
        messagesLoaded = true;
        if (ownsSyncPresentation()) setHistorySyncing(false);
        setLoading(false);
      } else {
      if (showLoading) setLoading(true);
      if (syncEnabled && !wireBaseline) {
        const restored = await deadline.waitFor(readSessionWireDisk(sid));
        if (!isActiveHistoryRead()) return null;
        if (restored?.data) {
          wireBaseline = restored; baseRevision = restored.revision;
          setSessionWireBaseline(restored, false);
          // Reload/tab restoration: display confirmed disk history before network negotiation.
          if (!dataRef.current) {
            const preview = restored.data;
            dataRef.current = preview; messagesRef.current = preview.context.messages; entryIdsRef.current = preview.context.entryIds;
            setData(preview); setMessages(preview.context.messages); setEntryIds(preview.context.entryIds);
            setActiveLeafId(preview.leafId); setHistoryCursor(preview.context.oldestEntryId);
            setHasEarlierMessages(preview.context.hasMore); setLoading(false);
          }
        }
      }
      let reconciled: ReturnType<typeof reconcileSyncResponse> | undefined;
      // One bounded repair for a changed snapshot or invalid baseline; keep cached history visible.
      // Resident cache paints immediately, but only a server response certifies freshness.
      // Other devices can commit a turn without changing this tab's known catalog.
      for (let attempt = 0; !reconciled && attempt < 2; attempt++) {
        if (!isActiveHistoryRead()) return null;
        const url = buildSessionSyncUrl({ sessionId: sid, baseRevision, force: options?.force || Boolean(options?.resident && !reuseResident), syncEnabled, treeFormat: "summary" });
        // A newer epoch may request the same URL while an older read is still
        // pending. Bypass the browser cache so it cannot queue behind that read.
        readDiagnostic = beginConnectionAttempt({ operation: "session_read", url, sessionId: sid, engine: sid.startsWith("codex:") ? "codex" : sid.startsWith("acp:") ? "acp" : "pi" });
        const cancelResponseBody = (response: Response | null | undefined) => {
          try {
            if (response && !response.bodyUsed && typeof response.body?.cancel === "function") {
              void response.body.cancel().catch(() => {});
            }
          } catch {}
        };
        const res = await deadline.waitFor(fetch(url, { cache: "no-store", headers: readDiagnostic.headers, signal: deadline.signal }));
        readStatus = res.status;
        if (!isActiveHistoryRead()) {
          cancelResponseBody(res);
          return null;
        }
        // A selected session with displayed history can briefly look absent
        // during a handoff. Retry only its read, never the submitted prompt.
        const prior = dataRef.current;
        const hasCurrentHistory = prior?.sessionId === sid && prior.context.messages.length > 0;
        if (res.status === 410) {
          cancelResponseBody(res);
          readDiagnostic.fail(null, { status: res.status });
          deleteSessionViewSnapshot(sid);
          discardPromptSubmissionsForSession(sid);
          setData(null); setActiveLeafId(null); setMessages([]); setEntryIds([]);
          dataRef.current = null; messagesRef.current = []; entryIdsRef.current = [];
          setHistoryCursor(null); setHasEarlierMessages(false);
          setError("Session deleted");
          onSessionDeletedRef.current?.(sid);
          return null;
        }
        if (res.status === 404 || res.status === 401 || res.status === 403) {
          cancelResponseBody(res);
          readDiagnostic.fail(null, { status: res.status });
          if (res.status === 404 && attempt === 0 && hasCurrentHistory) {
            baseRevision = null;
            continue;
          }
          if (res.status === 404) deleteSessionViewSnapshot(sid);
          else clearSessionViewCache();
          setData(null); setActiveLeafId(null); setMessages([]); setEntryIds([]);
          dataRef.current = null; messagesRef.current = []; entryIdsRef.current = [];
          setHistoryCursor(null); setHasEarlierMessages(false);
          setError(res.status === 404 ? "Session not found" : "Session authorization required");
          return null;
        }
        // The server explicitly rejects a snapshot changed during its read.
        // Retry within this same owner instead of surfacing an expected write race.
        if (res.status === 409 && attempt === 0) {
          cancelResponseBody(res);
          continue;
        }
        if (!res.ok) {
          let detail: string | undefined;
          const reader = res.body?.getReader();
          try {
            if (reader) {
              const decoder = new TextDecoder();
              let text = "", bytes = 0, done = false;
              while (!done && bytes < 8192) {
                const chunk = await deadline.waitFor(reader.read());
                done = chunk.done;
                if (chunk.value) { bytes += chunk.value.byteLength; if (bytes <= 8192) text += decoder.decode(chunk.value, { stream: true }); }
              }
              if (done && bytes <= 8192) {
                const body = JSON.parse(text + decoder.decode());
                if (typeof body?.error === "string" && body.error.trim() && body.error.length <= 240) detail = body.error.trim();
              }
            }
          } catch (error) {
            if (deadline.signal.aborted) throw error;
          } finally {
            if (reader) void reader.cancel().catch(() => {});
          }
          if (!isActiveHistoryRead()) return null;
          throw new Error(detail || `HTTP ${res.status}`);
        }
        const payload = await deadline.waitFor(res.json());
        if (!isActiveHistoryRead()) return null;
        reconciled = reconcileSyncResponse({ sessionId: sid, status: res.status, payload, wireBaseline,
          currentMessages: messagesRef.current, currentEntryIds: entryIdsRef.current });
        if (attempt === 0 && hasCurrentHistory
          && (reconciled.action === "delta" || reconciled.action === "reset" || reconciled.action === "legacy")
          && reconciled.data.context.messages.length === 0) {
          // Do not cache an empty candidate or paint it before a second read.
          // If that read also confirms empty, allow legitimate empty branches.
          readDiagnostic.fail(null, { status: res.status });
          baseRevision = null;
          reconciled = undefined;
          continue;
        }
        if (reconciled.action !== "invalid_delta") break;
        if (attempt === 1) throw new Error(`Session sync rejected: ${reconciled.reason}`);
        deleteSessionWireBaseline(sid); wireBaseline = null; baseRevision = null; reconciled = undefined;
      }
      if (!isActiveHistoryRead()) return null;
      let d: SessionData;
      if (reconciled?.action === "unchanged" && wireBaseline?.data) {
        const exact = wireBaseline.data;
        // Restore metadata/tool presets from the exact wire baseline, not an invented empty object.
        d = viewMatchesBaseline(wireBaseline, messagesRef.current, entryIdsRef.current)
          ? { ...exact, context: { ...exact.context, messages: messagesRef.current, entryIds: entryIdsRef.current,
              oldestEntryId: historyCursorRef.current, hasMore: hasEarlierMessagesRef.current } }
          : exact;
      } else if (reconciled?.action === "delta" || reconciled?.action === "reset" || reconciled?.action === "legacy") {
        d = reconciled.data;
        if (syncEnabled && reconciled.newWireBaseline) setSessionWireBaseline(reconciled.newWireBaseline);
        else deleteSessionViewSnapshot(sid, { preserveHistoryPages: true }); // Drop an uncertified tail, not independently validated ancestor pages.
      } else {
        throw new Error(reconciled?.action === "error" ? reconciled.message : "Invalid session sync response");
      }
      if (d.usage !== undefined) setContextUsage(d.usage.contextUsage);
      // Reconcile the exact server window first, then retain certified loaded
      // ancestors in the view. Display-only prompt and assistant handovers stay
      // outside the wire baseline until their exact history entry arrives.
      // An active Codex read has no idle cache revision, but its exact native
      // window can still retain matching display ancestors. It never becomes
      // a certified wire/cache baseline.
      const priorWindow = dataRef.current;
      const historyBase = wireBaseline ?? (sid.startsWith("codex:") && priorWindow?.sessionId === sid
        ? { sessionId: sid, messages: priorWindow.context.messages, entryIds: priorWindow.context.entryIds }
        : null);
      d = preserveLoadedHistoryPrefix(d, historyBase, {
        messages: messagesRef.current, entryIds: entryIdsRef.current,
        oldestEntryId: historyCursorRef.current, hasMore: hasEarlierMessagesRef.current,
      }, Boolean(sid.startsWith("codex:") && historyCursorRef.current && d.context.oldestEntryId
        && historyCursorRef.current.split(".")[0] === d.context.oldestEntryId.split(".")[0]));
      // A history read during preparation may predate the submitted prompt.
      // Keep its local echo visible without adding it to a certified baseline.
      const promptEntryIds = sid.startsWith("codex:")
        ? Object.fromEntries(Object.entries(d.promptEntryIds ?? {}).filter(([requestId]) => {
          const attempt = d.promptEntryAttempts?.[requestId];
          return matchesClientPromptAttempt(sid, requestId, attempt, getPendingPromptSubmissions(), optimisticUserMessageRef.current);
        }))
        : d.promptEntryIds;
      bindUserHistoryIdentities(d.context.messages, d.context.entryIds, promptEntryIds);
      const liveAssistantRun = assistantRunIdentityRef.current;
      const ownsLiveAssistantRun = liveAssistantRun && liveAssistantRun.sessionId === sid
        && liveAssistantRun.leafId === activeLeafIdRef.current
        && liveAssistantRun.leafId === d.leafId
        && liveAssistantRun.runId === promptRunIdRef.current
        ? liveAssistantRun : null;
      const historyWindowContext = { hasMore: Boolean(d.context.hasMore), tree: d.tree, promptEntryIds };
      const liveMessages = preserveLiveUserMessages(d.context.messages, messagesRef.current, sid, historyWindowContext);
      const withLiveAssistant = preserveLiveAssistantMessages(liveMessages, messagesRef.current, d.context.entryIds, ownsLiveAssistantRun, historyWindowContext);
      const displayMessages = preservePendingUserMessage(withLiveAssistant, d.context.entryIds, sid, optimisticUserMessageRef.current, historyWindowContext);
      if (!isActiveHistoryRead()) return null;
      dataRef.current = d; messagesRef.current = displayMessages; entryIdsRef.current = d.context.entryIds;
      setData(d); setActiveLeafId(d.leafId); setMessages(displayMessages); setEntryIds(d.context.entryIds);
      setHistoryCursor(d.context.oldestEntryId ?? null); setHasEarlierMessages(Boolean(d.context.hasMore));
      // Apply even on unchanged: a remounted view must restore the session's tool preset.
      sessionToolsPinnedRef.current = d.toolNames !== undefined;
      setToolPresetState(d.toolNames !== undefined ? getPresetFromToolNames(d.toolNames) : CONFIGURED_TOOL_PRESET);
      const activeOverride = currentModelOverrideRef.current;
      if (activeOverride && activeOverride.sid === sid) {
        const canonicalMatches = d.context.model && d.context.model.provider === activeOverride.provider && d.context.model.modelId === activeOverride.modelId;
        if (canonicalMatches && !modelSwitchPendingRef.current) {
          setCurrentModelOverride(null);
        }
      } else {
        setCurrentModelOverride((current) => modelSwitchPendingRef.current ? current : null);
      }
      setCurrentThinkingOverride(null); setError(null); historyNoticeViewRef.current.generation += 1; setHistoryPageNotice(null);
      if (!isActiveHistoryRead()) return null;
      if (syncEnabled && d.treeFormat === "summary") {
        setSessionViewSnapshot({ sessionId: sid, queuePreview: queuedMessagesRef.current, revision: d.snapshotRevision ?? null, livePreview: !d.snapshotRevision, ...(!d.snapshotRevision ? { data: d } : {}), messages: d.context.messages,
          entryIds: d.context.entryIds, leafId: d.leafId, oldestEntryId: d.context.oldestEntryId,
          hasMore: d.context.hasMore, summaryTree: d.tree, thinkingLevel: d.context.thinkingLevel,
          model: d.context.model, stats: d.stats, navigationTotalTurns: d.navigationTotalTurns, totalActiveMs: d.totalActiveMs, loadedEntryIds: d.context.entryIds });
      }

      if (syncEnabled && d.snapshotRevision) markSessionResidentFresh(sid);

      if (d.wrapperRebuilt) {
        eventConnectionRef.current?.close();
        eventConnectionRef.current?.maintain(sid);
      }
      if (!includeState && d.context.thinkingLevel) {
        setLiveThinkingLevel(asConcreteThinkingLevel(d.context.thinkingLevel));
      }

      if (!isActiveHistoryRead()) return null;
      readDiagnostic?.success();
      messagesLoaded = true;
      if (ownsSyncPresentation()) setHistorySyncing(false);
      if (historyRecoveryTimerRef.current && historyRecoveryTimerRef.current.sid === sid) {
        clearTimeout(historyRecoveryTimerRef.current.id);
        historyRecoveryTimerRef.current = null;
      }
      if (historyRecoveryPendingDirtySidRef.current === sid) {
        historyRecoveryPendingDirtySidRef.current = null;
      }
      // A silent replacement owns settlement of an earlier visible load too.
      setLoading(false);
      }
      if (!includeState) return null;

      // A slow but valid history read must not consume the state query's whole
      // budget. These are distinct read-only operations and neither aborts the agent.
      deadline.dispose();
      const stateDeadline = createSessionLoadDeadline(options?.signal);
      try {
        const startedIdle = !agentRunningRef.current;
        const stateRunId = promptRunIdRef.current;
        const stateRevision = agentStateRevisionRef.current;
        const composerStore = typeof window === "undefined" ? null : initializeNativeComposerModeStore(window);
        const composerRead = composerStore?.beginRead(sid);
        const stateRes = await stateDeadline.waitFor(fetch(`/api/sessions/${encodeURIComponent(sid)}/state`, { signal: stateDeadline.signal, cache: "no-store", headers: NATIVE_STATE_HEADERS }));
        if (stateDeadline.signal.aborted) {
          if (!stateRes.bodyUsed && typeof stateRes.body?.cancel === "function") void stateRes.body.cancel().catch(() => {});
          stateDeadline.signal.throwIfAborted();
        }
        if (!stateRes.ok) {
          if (!stateRes.bodyUsed && typeof stateRes.body?.cancel === "function") void stateRes.body.cancel().catch(() => {});
          throw new Error(`HTTP ${stateRes.status}`);
        }
        const agentState = await stateDeadline.waitFor(stateRes.json()) as { running: boolean; runtimeAlive?: boolean; state?: AgentStateResponse };
        stateDeadline.signal.throwIfAborted();
        if (!isCurrentRead(stateDeadline.signal) || promptRunIdRef.current !== stateRunId) return null;
        const modelStateFresh = agentStateRevisionRef.current === stateRevision;

        const liveState = agentState.state;
        const serverRunActive = Boolean(
          modelStateFresh
          && agentState.running
          && (liveState?.isStreaming || liveState?.isPromptRunning || liveState?.isRetrying),
        );
        if (serverRunActive) {
          recordNativeTaskTiming(sid, liveState?.taskTiming, true);
          if (nativeTaskClockRef.current?.sessionId !== sid || !nativeTaskClockRef.current.active) observeNativeTaskStart(sid);
          if (startedIdle && !agentRunningRef.current && !stopRequestedRef.current) {
            eventStreamGraceGenerationRef.current += 1;
            eventStreamGraceActiveRef.current = false;
            if (eventStreamGraceTimerRef.current) {
              clearTimeout(eventStreamGraceTimerRef.current);
              eventStreamGraceTimerRef.current = null;
            }
            sdkAgentActiveRef.current = Boolean(liveState?.isStreaming);
            rpcPromptPendingRef.current = Boolean(liveState?.isPromptRunning);
            agentRunningRef.current = true;
            assistantRunIdentityRef.current = assistantRunIdentityFor(sid, dataRef.current, activeLeafIdRef.current, promptRunIdRef.current);
            setAgentRunning(true);
            setAgentPhase(liveState?.isStreaming ? { kind: "waiting_model" } : { kind: "running_command" });
            dispatch({ type: "resume" });
            eventConnectionRef.current?.maintain(sid);
          }
        }
        if (modelStateFresh && liveState?.isBashRunning && !bashRunningRef.current && !stopRequestedRef.current) {
          bashRunningRef.current = true;
          setBashRunning(true);
          void waitForBashSettlementRef.current?.(sid);
        }
        if (modelStateFresh) syncLiveModel(liveState, sid);
        if (liveState) {
          const persistedCtx = executionEngine !== "codex" ? dataRef.current?.usage?.contextUsage ?? null : null;
          const hasPersistedCtx = Boolean(persistedCtx && (persistedCtx.tokens != null || persistedCtx.postCompaction));
          let effectiveCtx = liveState.contextUsage;
          if (liveState.contextUsage !== undefined) {
            const liveCtx = liveState.contextUsage ?? null;
            if (liveCtx?.tokens != null || liveCtx?.postCompaction || !hasPersistedCtx) {
              effectiveCtx = liveCtx;
              setContextUsage(liveCtx);
            } else {
              effectiveCtx = persistedCtx;
              setContextUsage(persistedCtx);
            }
          } else if (executionEngine !== "codex") {
            if (hasPersistedCtx) {
              effectiveCtx = persistedCtx;
              setContextUsage(persistedCtx);
            } else {
              effectiveCtx = null;
              setContextUsage(null);
            }
          }
          if (executionEngine !== "codex") {
            const resolvedTokens = effectiveCtx?.tokens ?? null;
            setContextUsageUnavailable(resolvedTokens == null
              ? {
                  sessionId: sid,
                  engine: executionEngine,
                  reason: executionEngine === "acp"
                    ? "Antigravity 运行态暂未提供上下文窗口占用。"
                    : effectiveCtx?.postCompaction
                      ? formatPostCompactionContextReason(effectiveCtx.compactedFromTokens)
                      : effectiveCtx
                        ? "运行态没有可用的最近模型用量记录，当前占用 Token 数未知。"
                        : "Pi 运行态未提供上下文占用或上限，当前无法确定。",
                }
              : null);
          }
          if (modelStateFresh) {
            if (liveState.extensionStatuses !== undefined) {
              if (composerRead) composerStore?.commitRead(composerRead, parseComposerModeStatus(liveState.extensionStatuses));
              setExtensionStatuses(liveState.extensionStatuses ?? []);
            }
            if (liveState.extensionWidgets !== undefined) setExtensionWidgets(liveState.extensionWidgets ?? []);
            if (liveState.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(liveState.queuedMessages));
            if (liveState.autoCompactionEnabled !== undefined) setAutoCompactionEnabled(liveState.autoCompactionEnabled ?? true);
          }
        } else if (!agentState.running) {
          if (modelStateFresh) setQueuedMessages({ steering: [], followUp: [] });
          if (executionEngine !== "codex" && agentState.runtimeAlive === false) {
            const persistedCtx = dataRef.current?.usage?.contextUsage ?? null;
            if (persistedCtx && (persistedCtx.tokens != null || persistedCtx.postCompaction)) {
              setContextUsage(persistedCtx);
              setContextUsageUnavailable(null);
            } else {
              setContextUsage(null);
              setContextUsageUnavailable({
                sessionId: sid,
                engine: executionEngine,
                reason: executionEngine === "acp"
                  ? "Antigravity 会话未运行，暂无法获取实时上下文占用。"
                  : "历史会话没有保存当时的上下文占用；累计 Token 是全会话总量，不能还原当时占用。下一次模型调用后才能显示实时值。",
              });
            }
          }
        }
        return modelStateFresh ? agentState : null;
      } catch (e) {
        if (isCurrentRead(stateDeadline.signal) && !stateDeadline.callerAborted()) setQueueSyncStatus(current => current === "ready" ? current : "error");
        if (!stateDeadline.callerAborted()) {
          const persistedCtx = executionEngine !== "codex" ? dataRef.current?.usage?.contextUsage ?? null : null;
          const hasPersistedCtx = Boolean(persistedCtx && (persistedCtx.tokens != null || persistedCtx.postCompaction));
          if (executionEngine !== "codex" && isCurrentRead(stateDeadline.signal) && !hasPersistedCtx) {
            setContextUsageUnavailable({
              sessionId: sid,
              engine: executionEngine,
              reason: executionEngine === "acp"
                ? "未能读取 Antigravity 运行态，当前上下文占用未知。"
                : "未能读取 Pi 运行态，当前上下文占用未知。",
            });
          }
          console.error("Failed to load agent state:", e);
        }
        return null;
      } finally {
        stateDeadline.dispose();
      }
    } catch (e) {
      readDiagnostic?.fail(e, { status: readStatus, cancelled: deadline.callerAborted() || !isCurrentRead() });
      if (deadline.timedOut()) {
        if (isCurrentRead()) setError(SESSION_LOAD_TIMEOUT_ERROR);
        return "error";
      }
      // An explicit cancellation is not a network failure or a retry request,
      // including when its abort reason is not named AbortError.
      if (deadline.callerAborted()) return null;
      if (isAbortError(e)) {
        const isExplicitCallerAbort = Boolean(options?.signal?.aborted);
        const canRetry = ownsCurrentView() && !options?.abortRetry && !isExplicitCallerAbort;
        if (canRetry) {
          willRetryAbort = true;
          queueMicrotask(() => {
            if (ownsCurrentView()) {
              void loadSession(sid, showLoading && !dataRef.current, includeState, {
                ...options,
                force: true,
                abortRetry: true,
              });
            }
          });
        }
        return null;
      }
      if (isCurrentRead()) setError(String(e));
      return "error";
    } finally {
      deadline.dispose();
      if (ownsCurrentView() && !messagesLoaded) {
        if (willRetryAbort) {
          if (dataRef.current) setLoading(false);
        } else if (!deadline.callerAborted() && !isEpochFresh(sid, requestEpoch) && !options?.streamRetry) {
          queueMicrotask(() => {
            if (ownsCurrentView()) void loadSession(sid, true, includeState, { force: true, streamRetry: true });
          });
        } else if (!deadline.callerAborted() && !isEpochFresh(sid, requestEpoch)) {
          const retryCount = options?.streamRetryCount ?? 0;
          const MAX_TIMER_RETRIES = 3;
          if (retryCount < MAX_TIMER_RETRIES) {
            if (dataRef.current) setLoading(false);
            if (historyRecoveryTimerRef.current && historyRecoveryTimerRef.current.sid === sid) {
              clearTimeout(historyRecoveryTimerRef.current.id);
            }
            const delayMs = Math.min(1000 * (retryCount + 1), 3000);
            const timerId = setTimeout(() => {
              historyRecoveryTimerRef.current = null;
              if (ownsCurrentView()) {
                void loadSession(sid, !dataRef.current, includeState, { force: true, streamRetry: true, streamRetryCount: retryCount + 1 });
              }
            }, delayMs);
            historyRecoveryTimerRef.current = { id: timerId, sid };
          } else {
            setLoading(false);
            historyRecoveryPendingDirtySidRef.current = sid;
            if (historyRecoveryTimerRef.current && historyRecoveryTimerRef.current.sid === sid) {
              clearTimeout(historyRecoveryTimerRef.current.id);
              historyRecoveryTimerRef.current = null;
            }
            // The next running reconcile or settlement can still repair this
            // dirty read. If no cached transcript exists, expose a retry rather
            // than leaving an unbounded loading screen when events stop.
            if (!dataRef.current) setError(SESSION_LOAD_CHANGING_ERROR);
          }
        } else {
          setLoading(false);
        }
      }
    }
    })();
    if (options?.signal) loadFlightSignalsRef.current.set(flight, options.signal);
    loadFlightsRef.current.set(flightKey, flight);
    flight.finally(() => {
      if (loadFlightsRef.current.get(flightKey) === flight) loadFlightsRef.current.delete(flightKey);
    });
    return await flight;
    } finally {
      if (ownsSyncPresentation()) setHistorySyncing(false);
    }
  }, [executionEngine, observeNativeTaskStart, recordNativeTaskTiming, setToolPresetState, syncLiveModel]);

  loadSessionBridgeRef.current = loadSession;

  const promoteNewSession = useCallback((messageCount = 0, firstMessage = "(no messages)") => {
    const sid = sessionIdRef.current;
    if (!isNew || !newSessionCwd || !sid || newSessionPromotedRef.current) return;
    newSessionPromotedRef.current = true;
    const provisionalDraftKey = newSessionDraftKey;
    if (!provisionalDraftKey) return;
    if (provisionalDraftKey !== sid) {
      draftKeyAliasesRef.current.set(provisionalDraftKey, sid);
      const input = opts.chatInputRef?.current;
      if (sessionHookMountedRef.current && input) input.rekeyDraft(provisionalDraftKey, sid);
      else rekeyDraft(provisionalDraftKey, sid);
    }
    onSessionCreated?.({
      id: sid,
      path: "",
      cwd: newSessionCwd,
      name: undefined,
      created: new Date().toISOString(),
      modified: new Date().toISOString(),
      messageCount,
      firstMessage,
      transient: true,
    }, provisionalDraftKey);
  }, [isNew, newSessionCwd, newSessionDraftKey, onSessionCreated, opts.chatInputRef]);

  const { ensureNewSession } = useNewSessionCreator({
    isNew,
    newSessionCwd,
    toolPreset,
    executionEngine,
    connectionId,
    sessionIdRef,
    ensuringNewSessionRef,
    creationRequestIdRef,
    modelCatalogReadyRef,
    newSessionModelOverrideRef,
    thinkingLevelOverrideRef,
    engineModeIdRef,
    serviceTierRef,
    displayModelSnapshotRef,
    sessionToolsPinnedRef,
    assistantRunIdentityRef,
    setPendingModel,
    setNewSessionDefaultModel,
    setLiveThinkingLevel,
    setNewSessionThinkingLevel,
    setNewSessionDefaultThinkingLevel,
  });

  const {
    slashCommands,
    slashCommandsLoading,
    clearSlashCommands,
    loadSlashCommands,
    requestArgumentCompletions,
    slashCommandsForMcp,
  } = useSessionSlashCommands({
    sessionIdRef,
    ensureNewSession,
  });

  clearSlashCommandsBridgeRef.current = clearSlashCommands;
  const prevNewSessionCwdRef = useRef<string | null>(newSessionCwd);
  useEffect(() => {
    const previousCwd = prevNewSessionCwdRef.current;
    prevNewSessionCwdRef.current = newSessionCwd;
    if (
      isNew
      && previousCwd !== null
      && newSessionCwd !== null
      && previousCwd !== newSessionCwd
      && sessionIdRef.current
      && !newSessionPromotedRef.current
      && !ensuringNewSessionRef.current
      && !rpcPromptPendingRef.current
      && !agentRunning
      && messages.length === 0
    ) {
      sessionIdRef.current = null;
      creationRequestIdRef.current = null;
      clearSlashCommandsBridgeRef.current();
    }
  }, [agentRunning, isNew, messages.length, newSessionCwd]);
  cancelEventStreamGraceBridgeRef.current = useCallback(() => {
    eventStreamGraceGenerationRef.current += 1;
    eventStreamGraceActiveRef.current = false;
    if (eventStreamGraceTimerRef.current) {
      clearTimeout(eventStreamGraceTimerRef.current);
      eventStreamGraceTimerRef.current = null;
    }
  }, []);
  const closeEvents = closeEventsBridgeRef;
  const maintainEventsConnected = maintainEventsConnectedBridgeRef;

  const restoreRejectedIdentity = useCallback(async (row: PendingPromptSubmission) => {
    if (row.sessionId !== sessionIdRef.current) return false;
    const identity = { server: window.location.origin, session: row.sessionId, request: row.requestId, operation: "rejected-to-draft-v1" };
    if(row.composerRecoveryMemoryOnly){
      const recovery=opts.chatInputRef?.current ? takeMemoryComposerRecovery(row.sessionId,row.requestId) : null;
      if(recovery)opts.chatInputRef?.current?.restoreSubmission(recovery.text,row.images,row.sessionId,recovery.files);
      addNotice({type:"warning",message:"临时文件仅在本页内存中恢复，原始提交仍保留；刷新后请先核对附件，勿重复发送。"});
      return false;
    }
    const draft = { value: row.composerRecovery?.text ?? row.message, images: row.images ?? [], ...(row.composerRecovery ? {files:row.composerRecovery.files}:{}) };
    const input = opts.chatInputRef?.current;
    const ok = input ? await input.restoreIdentified(row.sessionId, identity, draft) : false;
    if (!ok) addNotice({ type: "warning", message: "草稿恢复尚未确认；原始消息仍保留，请勿重复发送。" });
    return ok;
  }, [opts.chatInputRef, addNotice]);




  useEffect(() => {
    const deliver = (notice: CodexDiskReloadNotice) => {
      if (!claimCodexDiskReloadNotice(notice.id)) return;
      addNotice({ id: notice.id, message: notice.message, type: notice.type });
    };
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!detail || typeof detail !== "object" || Array.isArray(detail)) return;
      const notice = detail as Partial<CodexDiskReloadNotice>;
      if (typeof notice.id !== "string" || typeof notice.sessionId !== "string" || typeof notice.batchId !== "string"
        || typeof notice.message !== "string" || !["已排队", "已完成", "部分完成", "失败"].includes(notice.status ?? "")
        || !["info", "warning", "error"].includes(notice.type ?? "")) return;
      deliver(notice as CodexDiskReloadNotice);
    };
    window.addEventListener(CODEX_DISK_RELOAD_NOTICE_EVENT, receive);
    for (const notice of takePendingCodexDiskReloadNotices()) deliver(notice);
    return () => window.removeEventListener(CODEX_DISK_RELOAD_NOTICE_EVENT, receive);
  }, [addNotice]);

  const sseConnectedOnceRef = useRef<string | null>(null);
  const finishPromptWithoutStreamRef = useRef<(sid?: string | null, runId?: number) => Promise<void>>(async () => {});
  const {
    refreshPromptInbox,
    settleUiStage,
    notifyPromptStage,
    scheduleEventStreamClose,
    waitForBashSettlement,
    reconcileAgentState,
    settleAfterRuntimeCheck,
  } = useSessionReconciliation({
    sessionId: session?.id ?? null,
    sessionPending: isPendingLocalOnly,
    sessionPath: session?.path,
    sessionModified: session?.modified,
    sessionRefreshKey: opts.sessionRefreshKey,
    sessionRunning: opts.sessionRunning,
    agentRunning,
    sessionIdRef,
    sessionPropIdRef,
    sessionHookMountedRef,
    agentRunningRef,
    bashRunningRef,
    stopRequestedRef,
    preparationRef,
    sdkAgentActiveRef,
    rpcPromptPendingRef,
    promptRunIdRef,
    notifiedPromptRunIdRef,
    agentStateRevisionRef,
    settingsEventRevisionRef,
    bashRecoveryIdRef,
    dataRef,
    activeLeafIdRef,
    assistantRunIdentityRef,
    nativeTaskClockRef,
    eventConnectionRef,
    eventStreamGraceActiveRef,
    eventStreamGraceTimerRef,
    eventStreamGraceGenerationRef,
    setAgentRunning,
    setNativeTaskClock,
    setAgentPhase,
    setRetryInfo,
    setActiveToolResults,
    dispatch,
    setIsCompacting,
    setAutoCompactionEnabled,
    setQueuedMessages,
    setContextUsage,
    setExtensionStatuses,
    setExtensionWidgets,
    setBashRunning,
    setPendingBash,
    cancelEventStreamGrace,
    closeEvents,
    loadSession,
    syncLiveModel,
    recordNativeTaskTiming,
    observeNativeTaskStart,
    finishPromptWithoutStreamRef,
    onAgentEnd,
  });

  const reconcileRunningAgent = useEffectEvent(() => {
    if (isPendingLocalOnly) return;
    const sid = sessionIdRef.current;
    if (sid) {
      void reconcileAgentState(sid);
      if (!dataRef.current) void loadSession(sid);
      else if (historyRecoveryPendingDirtySidRef.current === sid) {
        historyRecoveryPendingDirtySidRef.current = null;
        void loadSession(sid);
      }
    }
  });

  useAgentLeaseAndVisibility({
    sessionId: session?.id ?? null,
    sessionPending: isPendingLocalOnly,
    dataSessionId: data?.sessionId ?? null,
    agentRunning,
    sessionIdRef,
    sessionPropIdRef,
    dataRef,
    sessionHookMountedRef,
    pageHiddenRef,
    eventConnectionRef,
    leaseDebugRef,
    maintainEventsConnected,
    closeEvents,
    reconcileRunningAgent,
  });

  const finishPromptWithoutStream = useCallback(async (sid: string | null = sessionIdRef.current, runId = promptRunIdRef.current) => {
    // Bail out before loadSession too: a stale finish for a previous run
    // must not overwrite the messages of the run currently streaming.
    if (!sessionHookMountedRef.current || promptRunIdRef.current !== runId || (sid && sessionIdRef.current !== sid)) return;

    const promptWasPending = rpcPromptPendingRef.current;
    const agentWasActive = sdkAgentActiveRef.current;
    rpcPromptPendingRef.current = false;
    sdkAgentActiveRef.current = false;
    const wasRunning = settleUiStage();
    if (promptWasPending || agentWasActive || wasRunning) {
      notifyPromptStage(runId);
    }
    if (sid) {
      // Force a post-settlement read so we never reuse an in-flight snapshot
      // captured before the final reply landed on disk.
      void loadSession(sid, false, false, { force: true });
      scheduleEventStreamClose(sid);
    }
  }, [loadSession, notifyPromptStage, scheduleEventStreamClose, settleUiStage]);

  const waitForPromptSettlement = useCallback(async (sid: string, runId = promptRunIdRef.current) => {
    await delay(PROMPT_SETTLE_INITIAL_DELAY_MS);
    const startedAt = Date.now();

    while (sessionHookMountedRef.current && agentRunningRef.current && Date.now() - startedAt < PROMPT_SETTLE_MAX_MS) {
      if (!sessionHookMountedRef.current || promptRunIdRef.current !== runId || sessionIdRef.current !== sid) return;
      try {
        const revision = agentStateRevisionRef.current;
        const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`, { cache: "no-store", headers: NATIVE_STATE_HEADERS });
        if (res.ok) {
          const data = await res.json() as { running?: boolean; runtimeAlive?: boolean; state?: AgentStateResponse };
          if (!sessionHookMountedRef.current || promptRunIdRef.current !== runId || sessionIdRef.current !== sid) return;
          if (agentStateRevisionRef.current !== revision) {
            await delay(PROMPT_SETTLE_POLL_MS);
            continue;
          }
          const state = data.state;
          syncLiveModel(state);
          if (!data.running || !state || (!state.isStreaming && !state.isPromptRunning && !state.isCompacting)) {
            if (!stopRequestedRef.current && isStreamingPromptDispatchingForSession(sid)) { await delay(PROMPT_SETTLE_POLL_MS); continue; }
            await finishPromptWithoutStream(sid, runId);
            return;
          }
        }
      } catch {
        // SSE remains the primary completion path.
      }
      await delay(PROMPT_SETTLE_POLL_MS);
    }
  }, [finishPromptWithoutStream, syncLiveModel]);
  finishPromptWithoutStreamRef.current = finishPromptWithoutStream;

  useEffect(() => {
    agentRunningRef.current = agentRunning;
  }, [agentRunning]);

  const {
    appendedLeafRef,
    idleReadAfterBashRef,
    idleMessageReadsRef,
  } = useIdleMessageReader({
    sessionHookMountedRef,
    sessionIdRef,
    agentRunningRef,
    bashRunningRef,
    entryIdsRef,
    messagesRef,
    activeLeafIdRef,
    loadFlightsRef,
    setEntryIds,
    setMessages,
    loadSession,
  });

  const handleAgentEvent = useCallback((event: AgentEvent) => {
    if (event.type === "staged_edit_pending") {
      const proposal = (event as { proposal?: StagedEditProposal }).proposal;
      if (proposal?.id) {
        setPendingStagedEdits((prev) => (prev.some((p) => p.id === proposal.id) ? prev : [...prev, proposal]));
      }
      return;
    }
    if (event.type === "staged_edit_resolved") {
      const resolvedId = (event as { id?: string }).id;
      if (resolvedId) {
        setPendingStagedEdits((prev) => prev.filter((p) => p.id !== resolvedId));
      }
      return;
    }
    if (event.type === "ttsr_rule_triggered") {
      const ruleName = String((event as { ruleName?: string }).ruleName ?? (event as { ruleId?: string }).ruleId ?? "TTSR");
      addNotice({ type: "warning", message: `TTSR 规则已拦截并注入纠偏：${ruleName}` });
      return;
    }
    if (event.type === "resilience_notice") {
      const msg = String((event as { message?: string }).message ?? "");
      if (msg) addNotice({ type: "info", message: msg });
      return;
    }
    if (event.type === "watchdog_advice") {
      const advice = (event as { advice?: { severity?: string; summary?: string } }).advice;
      if (advice?.summary && advice.severity === "blocker") {
        addNotice({
          type: "warning",
          message: `Watchdog (${advice.severity}): ${advice.summary}`,
        });
      }
      return;
    }
    processAgentSessionEvent(event, {
      sessionIdRef,
      nativeTaskClockRef,
      executionEngine,
      optimisticUserMessageRef,
      extensionUiRevisionRef,
      agentStateRevisionRef,
      rememberConsumedQueueRequest,
      sessionPropIdRef,
      displayModelSnapshotRef,
      lastThinkingRestoreRef,
      settingsEventRevisionRef,
      setLiveModel,
      currentModelOverrideRef,
      modelSwitchPendingRef,
      setCurrentModelOverride,
      setLiveThinkingLevel,
      setEngineModeId,
      setAvailableEngineModes,
      setServiceTier,
      loadSession,
      setContextUsage,
      setData,
      refreshPromptInbox,
      sseConnectedOnceRef,
      dispatch,
      setWebCardsRevision,
      setExtensionDialogs,
      setExtensionCustomUis,
      cancelEventStreamGrace,
      sdkAgentActiveRef,
      rpcPromptPendingRef,
      agentRunningRef,
      dataRef,
      activeLeafIdRef,
      promptRunIdRef,
      assistantRunIdentityRef,
      setAgentRunning,
      setAgentPhase,
      reconcileAgentState,
      settleAfterRuntimeCheck,
      setRetryInfo,
      stopRequestedRef,
      setIsCompacting,
      settleUiStage,
      scheduleEventStreamClose,
      notifyPromptStage,
      notifiedPromptRunIdRef,
      addNotice,
      pendingScrollToUserRef,
      isNearBottomRef,
      liveFollowFrameRef,
      scrollContainerRef,
      previousScrollTopRef,
      scrollToBottom,
      idleMessageReadsRef,
      setQueuedMessages,
      setPromptAnchorActive,
      setPromptScrollRevision,
      messagesRef,
      setMessages,
      setActiveToolResults,
      dispatchNotice,
      setCompactError,
      setCompactResult,
      handleExtensionUiRequest,
      observeNativeTaskStart,
      recordNativeTaskTiming,
      syncLiveModel,
    });
  }, [addNotice, cancelEventStreamGrace, executionEngine, handleExtensionUiRequest, loadSession, notifyPromptStage, observeNativeTaskStart, reconcileAgentState, recordNativeTaskTiming, rememberConsumedQueueRequest, scheduleEventStreamClose, scrollToBottom, settleAfterRuntimeCheck, settleUiStage, syncLiveModel]);
  handleAgentEventRef.current = handleAgentEvent;

  const {
    loadContext,
    handleFork: forkSessionTree,
    handleNavigate,
    handleLeafChange,
  } = useSessionTreeActions({
    sessionIdRef,
    sessionPropIdRef,
    activeLeafIdRef,
    historyCursorRef,
    hasEarlierMessagesRef,
    sessionHookMountedRef,
    loadFlightsRef,
    historyNoticeViewRef,
    dataRef,
    messagesRef,
    entryIdsRef,
    bashRunningRef,
    agentRunningRef,
    forkInFlightRef,
    assistantRunIdentityRef,
    isCompacting,
    setHistoryPageNotice,
    setHistoryCursor,
    setHasEarlierMessages,
    setData,
    setMessages,
    setEntryIds,
    setForkingEntryId,
    setActiveLeafId,
    loadSession,
    addNotice,
    onSessionForked,
  });

  const handleSend = useCallback(async (message: string, images?: AttachedImage[], recovery?: ComposerFileRecovery) => {
    return runSessionSendAction(message, images, recovery, {
      restoreSubmission,
      composerDraftKey,
      agentRunningRef,
      bashRunningRef,
      executeBashRef,
      isNew,
      newSessionDraftKey,
      newSessionCwd,
      onSessionSubmissionChange,
      onPendingSessionRejected: (sid) => onPendingSessionRejectedRef.current?.(sid),
      sessionIdRef,
      promptRunIdRef,
      cancelEventStreamGrace,
      rpcPromptPendingRef,
      optimisticUserMessageRef,
      entryIdsRef,
      setMessages,
      assistantRunIdentityRef,
      dataRef,
      activeLeafIdRef,
      setAgentRunning,
      setAgentPhase,
      dispatch,
      pendingScrollToUserRef,
      setPromptAnchorActive,
      setPromptScrollRevision,
      preparationRef,
      stopRequestedRef,
      setStopRequested,
      stopInFlightRef,
      addNotice,
      newSessionModelOverrideRef,
      ensuringNewSessionRef,
      ensureNewSession,
      executionEngine,
      pendingNewSessionSettingsPromiseRef,
      setPendingModel,
      maintainEventsConnected,
      chatInputRef: opts.chatInputRef,
      promoteNewSession,
      reconcileAgentState,
      session,
      waitForPromptSettlement,
      sessionHookMountedRef,
      newSessionPromotedRef,
      resolveComposerDraftKey,
      loadSession,
      closeEvents,
      restoreRejectedIdentity,
    });
  }, [isNew, newSessionCwd, newSessionDraftKey, newSessionModel, session, executionEngine, ensureNewSession, maintainEventsConnected, promoteNewSession, waitForPromptSettlement, addNotice, cancelEventStreamGrace, closeEvents, composerDraftKey, reconcileAgentState, restoreSubmission, restoreRejectedIdentity, onSessionSubmissionChange, loadSession, opts.chatInputRef, resolveComposerDraftKey]);

  const executeBash = useCallback(async (command: string, excludeFromContext: boolean) => {
    if (agentRunningRef.current || bashRunningRef.current) return;
    const inputText = `${excludeFromContext ? "!!" : "!"}${command}`;
    bashRunningRef.current = true;
    setPendingBash({ command, excludeFromContext });
    setBashRunning(true);
    stopRequestedRef.current = false;
    setStopRequested(false);
    const preparation = new AbortController();
    preparationRef.current = preparation;
    try {
      const sid = sessionIdRef.current ?? session?.id ?? await waitForPromptPreparation(ensureNewSession(), preparation.signal);
      if (preparation.signal.aborted) throw new DOMException("Preparation cancelled", "AbortError");
      preparationRef.current = null;
      if (!sid) throw new Error("Unable to create a session for the shell command");
      bumpSessionEpoch(sid);
      await sendAgentCommand(sid, {
        type: "bash",
        command,
        excludeFromContext,
      });
      await loadSession(sid);
      promoteNewSession(1, inputText);
    } catch (e) {
      if (!preparation.signal.aborted) {
        console.error("Failed to execute shell command:", e);
        addNotice({ type: "error", message: e instanceof Error ? e.message : String(e), error: e });
      }
      restoreSubmission(inputText, undefined, composerDraftKey);
    } finally {
      if (preparationRef.current === preparation) preparationRef.current = null;
      bashRunningRef.current = false;
      setPendingBash(null);
      setBashRunning(false);
      if (typeof idleReadAfterBashRef !== "undefined") {
        const idleRead = idleReadAfterBashRef.current;
        idleReadAfterBashRef.current = null;
        if (idleRead && typeof idleMessageReadsRef !== "undefined") idleMessageReadsRef.current?.(idleRead);
      }
    }
  }, [addNotice, composerDraftKey, ensureNewSession, loadSession, promoteNewSession, restoreSubmission, session]);
  executeBashRef.current = executeBash;

  const handleAbort = useCallback(async () => {
    if (preparationRef.current) {
      stopRequestedRef.current = true;
      setStopRequested(true);
      preparationRef.current.abort();
      return;
    }
    if (stopInFlightRef.current) return stopInFlightRef.current;
    const sid = sessionIdRef.current;
    if (!sid) return;
    stopRequestedRef.current = true;
    setStopRequested(true);
    const operation = (async () => {
      try {
        await sendAgentCommand(sid, { type: bashRunningRef.current ? "abort_bash" : "abort" });
      } catch (e) {
        stopRequestedRef.current = false;
        setStopRequested(false);
        if (!isAbortError(e)) {
          console.error("Failed to abort:", e);
          addNotice({ type: "error", message: "停止请求未确认，请重试。" });
        }
      }
    })();
    stopInFlightRef.current = operation;
    try { await operation; }
    finally { if (stopInFlightRef.current === operation) stopInFlightRef.current = null; }
  }, [addNotice]);

  const handleFork = useCallback(async (entryId: string) => {
    await forkSessionTree(entryId);
  }, [forkSessionTree]);

  const handleEngineModeChange = useCallback(async (modeId: string) => {
    const trimmed = modeId.trim();
    if (!trimmed) return;
    const prev = engineModeIdRef.current;
    setEngineModeId(trimmed);
    engineModeIdRef.current = trimmed;
    const sid = sessionIdRef.current ?? (ensuringNewSessionRef.current ? await ensuringNewSessionRef.current.catch(() => null) : null);
    if (!sid) return;
    try {
      const res = await sendAgentCommand<{ modeId?: string; availableModes?: EngineModeOption[] }>(sid, {
        type: "set_mode",
        modeId: trimmed,
      });
      if (sessionIdRef.current === sid) {
        if (typeof res?.modeId === "string" && res.modeId.trim()) {
          setEngineModeId(res.modeId.trim());
          engineModeIdRef.current = res.modeId.trim();
        }
        if (Array.isArray(res?.availableModes) && res.availableModes.length > 0) {
          setAvailableEngineModes(res.availableModes);
        }
      }
    } catch (e) {
      if (sessionIdRef.current === sid) {
        setEngineModeId(prev);
        engineModeIdRef.current = prev;
      }
      addNotice({ type: "error", message: `切换模式失败：${e instanceof Error ? e.message : String(e)}` });
    }
  }, [addNotice]);

  const handleServiceTierChange = useCallback(async (tier: CodexServiceTier) => {
    const prev = serviceTierRef.current;
    setServiceTier(tier);
    serviceTierRef.current = tier;
    const sid = sessionIdRef.current ?? (ensuringNewSessionRef.current ? await ensuringNewSessionRef.current.catch(() => null) : null);
    if (!sid) return;
    try {
      const res = await sendAgentCommand<{ serviceTier?: CodexServiceTier }>(sid, {
        type: "set_service_tier",
        serviceTier: tier,
      });
      if (sessionIdRef.current === sid && (res?.serviceTier === "fast" || res?.serviceTier === "default")) {
        setServiceTier(res.serviceTier);
        serviceTierRef.current = res.serviceTier;
      }
    } catch (e) {
      if (sessionIdRef.current === sid) {
        setServiceTier(prev);
        serviceTierRef.current = prev;
      }
      addNotice({ type: "error", message: `切换极速模式失败：${e instanceof Error ? e.message : String(e)}` });
    }
  }, [addNotice]);

  const handleBuiltinSlashCommand = useCallback(async (text: string): Promise<BuiltinSlashCommandResult> => {
    return runBuiltinSlashCommand(text, {
      executionEngine,
      sessionIdRef,
      addNotice,
      ensureNewSession,
      isCompacting,
      setIsCompacting,
      setCompactError,
      setCompactResult,
      loadSession,
      promoteNewSession,
      setAutoCompactionEnabled,
      loadTools,
      loadSlashCommands,
      loadModels,
      setSessionStatsOverride,
      onSessionStatsPanelOpen,
      onOpenSettings,
      slashCommandsForMcp,
      agentRunningRef,
      bashRunningRef,
      appendedLeafRef,
      activeLeafId,
      entryIdsRef,
      onSessionForked,
      onEngineModeChange: handleEngineModeChange,
      onServiceTierChange: handleServiceTierChange,
      currentServiceTier: serviceTier,
    });
  }, [activeLeafId, addNotice, ensureNewSession, executionEngine, handleEngineModeChange, handleServiceTierChange, isCompacting, loadModels, loadSession, loadSlashCommands, loadTools, promoteNewSession, onOpenSettings, onSessionForked, onSessionStatsPanelOpen, serviceTier, slashCommandsForMcp]);

  // Let AgentSession.prompt decide atomically whether to queue against the
  // current run or start a new turn if it settled while the request was in
  // flight. Direct steer/followUp calls can strand a message in an idle queue.
  const sendStreamingPrompt = useCallback(async (
    message: string,
    behavior: "steer" | "followUp",
    images?: AttachedImage[],
    onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void,
    recovery?: ComposerFileRecovery,
  ) => {
    const sid = sessionIdRef.current;
    const restore = () => recovery
      ? restoreSubmission(recovery.text, images, composerDraftKey, recovery.files)
      : restoreSubmission(message, images, composerDraftKey);
    if (!sid) {
      if (!onRegistered) restore();
      addNotice({ type: "error", message: "当前没有可接收队列消息的会话" });
      return false;
    }
    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    let registered = false;
    let registeredRequestId: string | undefined;
    try {
      maintainEventsConnected(sid);
      // A notification connection is never a prerequisite for durable admission.
      await sendAgentCommand(sid, {
        type: "prompt",
        message,
        streamingBehavior: behavior,
        ...(piImages?.length ? { images: piImages } : {}),
      }, {
        composerRecovery: recovery,
        onPromptIdentified: (identity) => onRegistered?.({ ...identity, draftKey: composerDraftKey, durable: false }),
        onPromptRegistered: (identity) => { registered = true; registeredRequestId = identity.requestId; onRegistered?.({ ...identity, draftKey: composerDraftKey, durable: true }); },
      });
      return true;
    } catch (e) {
      const isPreDispatchStop = Boolean((e as { preDispatchStop?: boolean })?.preDispatchStop);
      if (!isPreDispatchStop) console.error("Failed to submit streaming prompt:", e);
      // A transport failure after dispatch is ambiguous: the server may have
      // accepted the queued prompt before the response was lost. Restoring in
      // that case would invite a duplicate turn.
      if (e instanceof AgentCommandError && e.code === "prompt_cancelled_unstored" && registeredRequestId
          && getPendingPromptSubmissions().some(row => row.sessionId === sid && row.requestId === registeredRequestId)) {
        restoreSubmission(recovery?.text ?? message, images, sid, recovery?.files);
      }
      if (isPromptRejectedError(e) && (registered || !onRegistered)) {
        const row = registeredRequestId ? getPendingPromptSubmissions().find(r => r.sessionId === sid && r.requestId === registeredRequestId) : undefined;
        if (row) { if (await restoreRejectedIdentity(row)) releasePromptSubmission(row.requestId, row.sessionId, row.clientAttemptId); }
        else if (!registeredRequestId) restore();
      }
      addNotice({
        type: isPreDispatchStop ? "info" : "error",
        message: isPreDispatchStop ? "已停止，排队消息已退回输入框" : (e instanceof Error ? e.message : String(e)),
      });
      return false;
    } finally {
      // If the old run settled and admission failed or completed without an
      // event, reconcile against the authoritative runtime rather than leaving
      // the waiting phase on screen indefinitely.
      if (sessionIdRef.current === sid && agentRunningRef.current && !sdkAgentActiveRef.current
          && !isStreamingPromptDispatchingForSession(sid)) void reconcileAgentState(sid);
    }
  }, [addNotice, composerDraftKey, restoreSubmission, restoreRejectedIdentity, maintainEventsConnected, reconcileAgentState]);

  // Queue editing and receipt recovery share the tab-local native owner,
  // including late replies across A -> B -> A. No hook-local competing claim.
  const handleRestoreRecall = useCallback((payload: RecalledPromptRestoration) =>
    restoreRecalledPrompts(payload, restoreSubmission), [restoreSubmission]);
  const confirmUncertainSubmissionRef = useRef<(row: PendingPromptSubmission) => Promise<unknown>>(async () => {});
  const dispatchConfirmUncertainSubmission = useCallback((row: PendingPromptSubmission) => confirmUncertainSubmissionRef.current(row), []);
  const dispatchSessionDeleted = useCallback((sid: string) => onSessionDeletedRef.current?.(sid), []);
  const {
    mountTimeRef,
    unconfirmedSubmissions,
    queueRetainedSubmissions,
    recoverableSubmissions,
    observePersistedDelivery,
    markInitialCheckSettled,
    markCancelledObserved,
  } = usePendingSubmissionRecovery({
    currentPromptSessionId,
    sessionIdRef,
    sessionHookMountedRef,
    confirmUncertainSubmission: dispatchConfirmUncertainSubmission,
    onSessionDeleted: dispatchSessionDeleted,
  });

  const confirmPendingSubmission = useCallback(async (row: PendingPromptSubmission, recoverRecall = true, manualCheck = false) => {
    try {
      const receipt = await readPromptReceipt(row.sessionId, row.requestId);
      const current = getPendingPromptSubmissions().find((item) => item.sessionId === row.sessionId && item.requestId === row.requestId);
      if (!current) return;
      const handled = await settleNonUnknownPendingReceipt({
        row,
        current,
        receipt,
        recoverRecall,
        manualCheck,
        sessionIdRef,
        sessionHookMountedRef,
        mountTimeMs: mountTimeRef.current,
        isNew,
        isPendingLocalOnly,
        newSessionDraftKey,
        onPendingSessionRejected: (sid) => onPendingSessionRejectedRef.current?.(sid),
        observePersistedDelivery,
        onCancelledObserved: markCancelledObserved,
        restoreRejectedIdentity,
        handleRestoreRecall,
        maintainEventsConnected,
        promoteNewSession,
        loadSession,
        reconcileAgentState,
        onSessionSubmissionChange,
        addNotice,
      });
      if (handled) return;
      const isAcpDeliveredInCurrentView = (target: PendingPromptSubmission): boolean => {
        if (sessionIdRef.current !== target.sessionId || agentRunningRef.current) {
          return false;
        }
        return isAcpTranscriptDelivered(messagesRef.current, target, { allowStaleAgeFallback: true });
      };
      if (receipt.status === "unknown") {
        if (isAcpDeliveredInCurrentView(row)) {
          releasePromptSubmission(row.requestId, row.sessionId, row.clientAttemptId);
          return;
        }
        // Absence of a receipt does not establish non-delivery. Preserve the
        // original and surface uncertainty; never dispatch it automatically.
        reconcilePromptSubmission(row.requestId, receipt, row.sessionId);
        if (manualCheck) addNotice({ type: "warning", message: "服务器暂时没有可确认的回执；原文仍保留，本次未重新发送。请检查连接后重试。" });
      } else if (["accepted", "pending", "unconfirmed"].includes(receipt.status)) {
        if (isAcpDeliveredInCurrentView(row)) {
          releasePromptSubmission(row.requestId, row.sessionId, row.clientAttemptId);
          return;
        }
        reconcilePromptSubmission(row.requestId, receipt, row.sessionId);
        if (manualCheck) addNotice({ type: "info", message: "服务器仍将这条消息标记为待确认；原文已保留，本次未重新发送。" });
      }
    } catch (error) {
      if (isSessionDeletedFailure(error)) {
        deleteSessionViewSnapshot(row.sessionId);
        discardPromptSubmissionsForSession(row.sessionId);
        if (sessionIdRef.current === row.sessionId) {
          setError("Session deleted");
        }
        onSessionDeletedRef.current?.(row.sessionId);
        return;
      }
      await handleConfirmPendingSubmissionError({
        error,
        row,
        manualCheck,
        sessionIdRef,
        restoreRejectedIdentity,
        onSessionDeleted: (sid) => onSessionDeletedRef.current?.(sid),
        isPendingLocalOnly,
        onPendingSessionRejected: (sid) => onPendingSessionRejectedRef.current?.(sid),
        addNotice,
      });
    } finally {
      markInitialCheckSettled(row.sessionId, row.requestId);
    }
  }, [addNotice, handleRestoreRecall, loadSession, maintainEventsConnected, markCancelledObserved, markInitialCheckSettled, promoteNewSession, reconcileAgentState, restoreRejectedIdentity, isNew, isPendingLocalOnly, newSessionDraftKey, onSessionSubmissionChange, observePersistedDelivery]);
  const confirmSavedPromptSubmission = useCallback((row: PendingPromptSubmission) =>
    confirmPendingSubmission(row, row.sessionId === currentPromptSessionId, true),
  [confirmPendingSubmission, currentPromptSessionId]);

  useEffect(() => {
    if (!currentPromptSessionId?.startsWith("acp:") || agentRunning || messages.length === 0 || unconfirmedSubmissions.length === 0) {
      return;
    }
    for (const row of unconfirmedSubmissions) {
      if (row.sessionId !== currentPromptSessionId) continue;
      if (row.status !== "accepted" && row.status !== "sending" && row.status !== "unconfirmed") continue;
      if (isAcpTranscriptDelivered(messages, row)) {
        releasePromptSubmission(row.requestId, row.sessionId, row.clientAttemptId);
      }
    }
  }, [currentPromptSessionId, agentRunning, messages, unconfirmedSubmissions]);

  // Metadata/UI callbacks may change each render. Keep the existing recovery
  // clock stable while using the latest owner when a receipt check runs.
  const confirmUncertainSubmission = useEffectEvent((row: PendingPromptSubmission) => confirmPendingSubmission(row, true));
  confirmUncertainSubmissionRef.current = confirmUncertainSubmission;

  const handleSteer = useCallback(async (message: string, images?: AttachedImage[], onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void, recovery?: ComposerFileRecovery) => {
    return await sendStreamingPrompt(message, "steer", images, onRegistered, recovery);
  }, [sendStreamingPrompt]);

  const handlePromptWithStreamingBehavior = useCallback(async (
    message: string,
    behavior: "steer" | "followUp",
    images?: AttachedImage[],
    onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void,
    recovery?: ComposerFileRecovery,
  ) => {
    return await sendStreamingPrompt(message, behavior, images, onRegistered, recovery);
  }, [sendStreamingPrompt]);

  const handleFollowUp = useCallback(async (message: string, images?: AttachedImage[], onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void, recovery?: ComposerFileRecovery) => {
    return await sendStreamingPrompt(message, "followUp", images, onRegistered, recovery);
  }, [sendStreamingPrompt]);

  const handleAbortCompaction = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "abort_compaction" });
    } catch (e) {
      console.error("Failed to abort compaction:", e);
    }
  }, []);

  const handleRecallQueue = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    const targetDraftKey = composerDraftKey ?? sid;
    await recallSessionQueue({
      sessionId: sid,
      targetDraftKey,
      sendCommand: sendAgentCommand,
      restoreSubmission,
      restoreRecall: handleRestoreRecall,
      isSameSession: (originSid) => sessionHookMountedRef.current && sessionIdRef.current === originSid,
      clearQueuedMessagesUi: () => setQueuedMessages({ steering: [], followUp: [] }),
      onError: (message, e) => {
        console.error("Failed to recall queued messages:", e);
        addNotice({ type: "error", message, error: e });
      },
    });
  }, [addNotice, composerDraftKey, handleRestoreRecall, restoreSubmission]);


  const handleThinkingLevelChange = useCallback(async (requested: ThinkingLevelOption, options?: { silent?: boolean }) => {
    const silent = options?.silent === true;
    const requestScope = thinkingScope;
    const requestGeneration = ++thinkingRequestRef.current.generation;
    const isCurrentRequest = () => sessionHookMountedRef.current
      && thinkingRequestRef.current.scope === requestScope
      && thinkingRequestRef.current.generation === requestGeneration;
    if(requested!=="auto" && executionEngine==="codex" && !isNew && !thinkingNativeReadyRef.current){
      if (!silent) addNotice({type:"warning",message:"思考深度尚未应用：正在等待此会话的原生实时快照。请在 Codex 桌面打开此会话并等待连接；输入内容不会重发。"});
      return;
    }
    const level = requested === "auto" ? "auto" : clampModelThinkingLevel(requested, displayModel
      ? modelThinkingLevels[`${displayModel.provider}:${displayModel.modelId}`] : null)!;
    if (level === "auto") {
      thinkingLevelOverrideRef.current = null;
      setNewSessionThinkingLevel(null);
      setCurrentThinkingOverride(null);
      if (isNew && displayModel) setNewSessionModelPreference(executionEngine, { ...displayModel, thinkingLevel: null });
      return;
    }
    if (isNew) {
      thinkingLevelOverrideRef.current = level;
      setNewSessionThinkingLevel(level);
      if (displayModel) setNewSessionModelPreference(executionEngine, { ...displayModel, thinkingLevel: level });
      if (executionEngine === "codex") {
        try {
          const result = await updateNewCodexSettings({ type: "set_thinking_level", level }) as { thinkingLevel?: string } | null;
          if (result && isCurrentRequest()) {
            setLiveThinkingLevel(asConcreteThinkingLevel(result.thinkingLevel) ?? level);
          }
        } catch (e) {
          if (!isCurrentRequest()) return;
          if (silent) console.warn("Failed to restore thinking level:", e);
          else {
            console.error("Failed to set thinking level:", e);
            addNotice({ type: "error", message: `设置思考深度未确认，输入已保留：${e instanceof Error ? e.message : String(e)}`, error: e });
          }
        }
        return;
      }
    } else {
      setCurrentThinkingOverride(level);
    }
    const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
    if (!sid || !isCurrentRequest()) return;
    const settingsEventRevision = settingsEventRevisionRef.current;
    try {
      const result = await sendAgentCommand<{ thinkingLevel?: string }>(sid, { type: "set_thinking_level", level });
      if (isCurrentRequest() && sessionIdRef.current === sid) {
        if (settingsEventRevisionRef.current === settingsEventRevision) {
          setLiveThinkingLevel(asConcreteThinkingLevel(result?.thinkingLevel) ?? level);
        }
        setCurrentThinkingOverride(null);
      }
    } catch (e) {
      if (!isCurrentRequest() || sessionIdRef.current !== sid) return;
      setCurrentThinkingOverride(null);
      if (silent) console.warn("Failed to restore thinking level:", e);
      else {
        console.error("Failed to set thinking level:", e);
        addNotice({ type: "error", message: `设置思考深度失败：${e instanceof Error ? e.message : String(e)}` });
      }
    }
  }, [addNotice, displayModel, executionEngine, isNew, modelThinkingLevels, thinkingScope, updateNewCodexSettings]);

  const thinkingModelKey = displayModel ? `${displayModel.provider}:${displayModel.modelId}` : null;

  // Only a genuine user selection writes the preference, including reselecting
  // the active level. Automatic restoration does not change stored preference.
  const recordThinkingLevelChoice = useCallback((level: ThinkingLevelOption) => {
    if (!thinkingPersistenceEnabled || typeof window === "undefined") return;
    try { window.localStorage.setItem(THINKING_PERSISTENCE_KEY, level); } catch { return; }
    lastThinkingRestoreRef.current = thinkingNativeReady && thinkingScope && thinkingModelKey
      ? JSON.stringify([thinkingScope, thinkingModelKey, level]) : null;
  }, [thinkingNativeReady, thinkingPersistenceEnabled, thinkingScope, thinkingModelKey]);

  useEffect(() => {
    let preferred = null;
    try { preferred = parsePersistedThinkingLevel(window.localStorage.getItem(THINKING_PERSISTENCE_KEY)); } catch { /* storage unavailable */ }
    const ownsSession = isNew || Boolean(session?.id && sessionIdRef.current === session.id && data?.sessionId === session.id);
    const decision = thinkingRestoreDecision({
      enabled: thinkingPersistenceEnabled,
      ready: thinkingNativeReady && sessionHookMountedRef.current && ownsSession && modelCatalogReadyRef.current && modelCatalogScopeRef.current === modelCatalogScope && !modelsLoading && !modelSwitching,
      scope: thinkingScope, model: thinkingModelKey, preferred,
      current: isNew && newSessionThinkingLevel === null ? "auto" : displayThinkingLevel,
      supported: thinkingModelKey ? modelThinkingLevels[thinkingModelKey] ?? null : null,
      lastAttempt: lastThinkingRestoreRef.current,
    });
    if (!decision) return;
    lastThinkingRestoreRef.current = decision.key;
    if (decision.level) void handleThinkingLevelChange(decision.level, { silent: true });
  }, [thinkingNativeReady, thinkingPersistenceEnabled, thinkingScope, thinkingModelKey, session?.id,
    data?.sessionId, isNew, newSessionThinkingLevel, modelCatalogScope, modelsLoading, modelSwitching, modelThinkingLevels, displayThinkingLevel, handleThinkingLevelChange]);

  const handleToolPresetChange = useCallback(
    (preset: ToolPreset) => handleToolPresetChangeInner(preset, syncLiveModel),
    [handleToolPresetChangeInner, syncLiveModel],
  );

  useSessionCacheInvalidation({ sessionIdRef, dataRef, messagesRef, loadSession });

  const saveResidentView = useCallback(() => {
    persistResidentSessionView({
      sessionIdRef,
      dataRef,
      agentRunningRef,
      messagesRef,
      entryIdsRef,
      queuedMessagesRef,
      activeLeafIdRef,
      historyCursorRef,
      hasEarlierMessagesRef,
    });
  }, []);

  useLayoutEffect(() => {
    saveResidentView();
    // The snapshot uses the current refs; these fields identify a settled view change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, messages, entryIds, agentRunning]);

  // Load session on mount
  useEffect(() => {
    const mountRead = new AbortController();
    sessionHookMountedRef.current = true;
    if (historyRecoveryTimerRef.current && historyRecoveryTimerRef.current.sid !== session?.id) {
      clearTimeout(historyRecoveryTimerRef.current.id);
      historyRecoveryTimerRef.current = null;
    }
    if (historyRecoveryPendingDirtySidRef.current !== session?.id) {
      historyRecoveryPendingDirtySidRef.current = null;
    }
    if (session && isPendingLocalOnly) {
      sessionIdRef.current = session.id;
      setError("Session not found");
      setLoading(false);
    } else if (session) {
      sessionIdRef.current = session.id;
      // Paint a resident view immediately; list revisions and native events
      // invalidate it. Mounting a chat never forces wrapper reconstruction.
      // Settled history and the last queue preview paint immediately. Streaming
      // and run state are never restored; the live queue remains authoritative.
      // The initial render already owns a resident snapshot. Only fill a cache
      // that arrived between render and this effect; never blank a visible view.
      let mountedPrefetchFresh = false;
      const paintResidentPreview = (preview: SessionData | null): boolean => {
        if (!preview) return false;
        dataRef.current = preview; messagesRef.current = preview.context.messages; entryIdsRef.current = preview.context.entryIds;
        historyCursorRef.current = preview.context.oldestEntryId; hasEarlierMessagesRef.current = preview.context.hasMore;
        setData(preview); setActiveLeafId(preview.leafId);
        setMessages(preview.context.messages); setEntryIds(preview.context.entryIds);
        setHistoryCursor(preview.context.oldestEntryId); setHasEarlierMessages(preview.context.hasMore);
        setError(null); setLoading(false);
        return true;
      };
      const startMountLoad = (skipHistoryIfFresh: boolean) => {
        if (mountRead.signal.aborted || !sessionHookMountedRef.current || sessionIdRef.current !== session.id) return;
        const cached = Boolean(dataRef.current);
        loadSession(session.id, !cached, true, { resident: true, skipHistoryIfFresh, signal: mountRead.signal }).then((loadedAgentState) => {
        if (mountRead.signal.aborted || !sessionHookMountedRef.current || sessionIdRef.current !== session.id) return;
        const agentState = loadedAgentState as { running: boolean; state?: AgentStateResponse } | null;
        if (agentState?.running) {
          loadTools(session.id);
          if (agentState.state?.isStreaming || agentState.state?.isPromptRunning) {
            sdkAgentActiveRef.current = Boolean(agentState.state.isStreaming);
            rpcPromptPendingRef.current = Boolean(agentState.state.isPromptRunning);
            agentRunningRef.current = true;
            setAgentRunning(true);
            setAgentPhase(agentState.state.isStreaming ? { kind: "waiting_model" } : { kind: "running_command" });
            dispatch({ type: "resume" });
            if (!agentState.state.isStreaming && agentState.state.isPromptRunning) {
              void waitForPromptSettlement(session.id, promptRunIdRef.current);
            }
          }
          if (agentState.state?.isBashRunning) {
            bashRunningRef.current = true;
            setBashRunning(true);
            void waitForBashSettlement(session.id);
          }
        } else if (agentState?.running === false && agentRunningRef.current && !rpcPromptPendingRef.current) {
          // The mount snapshot may predate a local completion; confirm again
          // through the run-guarded reconciliation path before clearing it.
          void reconcileAgentState(session.id);
        }
        if (agentState?.state) {
          if (agentState.state.isCompacting !== undefined) setIsCompacting(agentState.state.isCompacting);
          if (agentState.state.contextUsage !== undefined) setContextUsage(agentState.state.contextUsage ?? null);
          if (agentState.state.extensionWidgets !== undefined) setExtensionWidgets(agentState.state.extensionWidgets ?? []);
        }
      });
      };
      sseConnectedOnceRef.current = null;
      const initialPreview = !dataRef.current ? getResidentSessionData(session.id) : null;
      if (paintResidentPreview(initialPreview) || dataRef.current) {
        const snap = peekSessionViewSnapshot(session.id);
        const isJustPrefetched = Boolean(
          (initialPreview || dataRef.current?.sessionId === session.id)
          && snap
          && !snap.livePreview
          && Date.now() - snap.savedAt < 3000
          && !opts.sessionRunning,
        );
        startMountLoad(isJustPrefetched);
      } else {
        void (async () => {
          const waited = await waitForInFlightSessionPrefetch(session.id, 1500, mountRead.signal);
          if (mountRead.signal.aborted || !sessionHookMountedRef.current || sessionIdRef.current !== session.id) return;
          if (waited && !dataRef.current) {
            mountedPrefetchFresh = paintResidentPreview(getResidentSessionData(session.id));
          }
          startMountLoad(Boolean(mountedPrefetchFresh && !opts.sessionRunning));
        })();
      }
    }
    return () => {
      mountRead.abort();
      sessionHookMountedRef.current = false;
      if (historyRecoveryTimerRef.current !== null) {
        clearTimeout(historyRecoveryTimerRef.current.id);
        historyRecoveryTimerRef.current = null;
      }
      historyRecoveryPendingDirtySidRef.current = null;
      const abandonedDraftKey = isNew ? newSessionDraftKey : null;
      if (abandonedDraftKey) {
        queueMicrotask(() => {
          if (!sessionHookMountedRef.current && !newSessionPromotedRef.current && !rpcPromptPendingRef.current) {
            clearDraft(abandonedDraftKey, { explicitClear: false });
          }
        });
      }
      saveResidentView();
      if (liveFollowFrameRef.current !== null) {
        cancelAnimationFrame(liveFollowFrameRef.current);
        liveFollowFrameRef.current = null;
      }
      bashRecoveryIdRef.current += 1;
      cancelEventStreamGrace();
      closeEvents();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useSessionDebugSnapshot({
    eventConnectionRef,
    sessionIdRef,
    sessionPropIdRef,
    sessionHookMountedRef,
    pageHiddenRef,
    agentRunningRef,
    bashRunningRef,
    isCompactingRef,
    extensionUiCountRef,
    eventStreamGraceActiveRef,
    eventStreamGraceDueAtRef,
    leaseDebugRef,
    onDebugSnapshotReaderChange,
  });

  const branchSwitchLocked = agentRunning || bashRunning || isCompacting;
  useEffect(() => {
    if (!onBranchDataChange) return;
    onBranchDataChange(data?.tree ?? [], activeLeafId, handleLeafChange, branchSwitchLocked);
  }, [data?.tree, activeLeafId, handleLeafChange, branchSwitchLocked, onBranchDataChange]);

  const loadSessionRef = useRef(loadSession);
  loadSessionRef.current = loadSession;
  useLayoutEffect(() => {
    return registerSessionReloadAliases(getEnhancementWindow(), {
      getSessionId: () => sessionIdRef.current ?? sessionPropIdRef.current ?? null,
      getSessionData: () => {
        const current = dataRef.current;
        if (!current || current.sessionId !== sessionIdRef.current
          || (sessionPropIdRef.current !== null && sessionPropIdRef.current !== current.sessionId)
          || messagesRef.current.length !== entryIdsRef.current.length) return null;
        return { ...current, context: { ...current.context,
          messages: messagesRef.current, entryIds: entryIdsRef.current,
          oldestEntryId: historyCursorRef.current, hasMore: hasEarlierMessagesRef.current,
        } };
      },
      isActive: () => (
        sessionHookMountedRef.current
        && Boolean(
          sessionIdRef.current
          && (sessionPropIdRef.current === null || sessionPropIdRef.current === sessionIdRef.current),
        )
      ),
      reloadSession: (sid, showLoading = false, includeState = true, options) => (
        loadSessionRef.current(sid, showLoading, includeState, options)
      ),
    });
  }, [session?.id]);

  useLayoutEffect(() => {
    // Enhancement metrics consume the native settled history. No second fetch,
    // message store or event stream is created by this notification.
    if (data?.sessionId && data.sessionId === sessionIdRef.current) {
      window.dispatchEvent(new CustomEvent("pi-native-session-data-change", { detail: { sessionId: data.sessionId } }));
    }
  }, [data, messages, entryIds]);

  useEffect(() => {
    setSessionStatsOverride(null);
  }, [messages.length, contextUsage?.tokens, contextUsage?.percent, contextUsage?.contextWindow]);

  // Native error UI reuses the existing read-only loader; no second session/cache state machine.
  const retryLoadSession = useCallback(() => {
    const sid = session?.id ?? sessionIdRef.current;
    if (sid) {
      setError(null);
      void loadSession(sid, true, true, { force: true });
    }
  }, [session?.id, loadSession]);

  const thinkingLevel: ThinkingLevelOption = displayThinkingLevel ?? "auto";
  return {
    navigationTotalTurns: typeof data?.navigationTotalTurns === "number"
      ? data.navigationTotalTurns + Math.max(0,
          messages.filter(m => m.role === "user").length - data.context.messages.filter(m => m.role === "user").length)
      : sessionStats?.userMessages ?? 0,
    // State
    data, loading, historySyncing, error, historyPageNotice: historyPageNotice?.sessionId === sessionIdRef.current && historyPageNotice.generation === historyNoticeViewRef.current.generation && historyPageNotice.leafId === activeLeafId && historyPageNotice.before === historyCursor ? historyPageNotice.message : null, activeLeafId, messages, activeToolResults, entryIds, historyCursor, hasEarlierMessages, streamState,
    agentRunning, nativeTaskTiming: agentRunning && nativeTaskClock?.sessionId === (session?.id ?? sessionIdRef.current) ? nativeTaskClock.active : null,
    modelNames, modelList, modelError, modelsLoading, modelScopeWarnings, modelThinkingLevels, modelThinkingLevelMaps, newSessionModel, toolPreset, thinkingLevel,
    engineModeId, availableEngineModes, serviceTier,
    retryInfo, contextUsage, forkingEntryId,
    isCompacting, compactError, compactResult, currentModel, displayModel, modelSwitching, sessionStats, autoCompactionEnabled,
    slashCommands, slashCommandsLoading, queuedMessages, queueSyncStatus, unconfirmedSubmissions, queueRetainedSubmissions,
    recoverableSubmissions, currentPromptSessionId, confirmSavedPromptSubmission,
    notices: noticeState.visible, extensionDialogs, extensionCustomUis, extensionDialog, waitingExtensionDialogCount, extensionCustomUi, waitingExtensionCustomUiCount, hiddenExtensionCount, restoreHiddenExtensionUi, closeExtensionUi, extensionStatuses, extensionWidgets, respondToExtensionUi, sendExtensionCustomInput, checkPendingExtensionUi,
    webCardWaits, webCardsRevision, answerWebCard, fallBackWebCard,
    pendingStagedEdits, resolveStagedEditLocally,
    isAutoModelSelection: isNew && newSessionModel === null,
    isAutoThinkingSelection: isNew && newSessionThinkingLevel === null,
    agentPhase: stopRequested && (agentRunning || bashRunning) ? { kind: "stopping" } as AgentPhase : agentPhase,
    isNew,
    promptAnchorActive, promptScrollRevision,
    showScrollToBottom,
    // Refs
    sessionIdRef, scrollContainerRef,
    lastUserMsgRef, pendingScrollToUserRef, initialScrollDoneRef,
    // Actions
    handleSend, handleAbort, handleFork, handleNavigate, handleModelChange,
    handleCompact, handleSteer, handleFollowUp, handlePromptWithStreamingBehavior, handleAbortCompaction,
    handleRecallQueue, handleRestoreRecall,
    handleBuiltinSlashCommand,
    setNoticePaused: setPausedNoticeId, dismissNotice,
    handleToolPresetChange, handleThinkingLevelChange, handleEngineModeChange, handleServiceTierChange, recordThinkingLevelChoice, loadTools, loadSlashCommands, requestArgumentCompletions, setActiveLeafId, setData, setMessages, loadContext,
    scrollToBottom, scrollUserMsgToTop, scrollToMessage,
    retryLoadSession,
    dispatch, setAgentRunning, setForkingEntryId,
    bashRunning, pendingBash,
    // Subscriptions
    handleAgentEventRef,
  };
}
