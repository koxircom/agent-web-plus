"use client";
import { deliveryObservationKey, sameRetainedOriginal, matchesClientPromptAttempt } from "@/lib/codex-persisted-delivery";
import { reconcileObservedPromptSubmission } from "@/lib/prompt-observer-reconciliation";
import { selectQueueRetainedSubmissions } from "@/lib/prompt-observation";
import { nativeThinkingSettingsReady } from "@/lib/native-thinking-readiness";
import { takeMemoryComposerRecovery } from "@/lib/agent-client";
import { beginConnectionAttempt } from "@/lib/connection-diagnostics-client";
import type { DebugClientLease, DebugClientSession, DebugEventConnectionSnapshot, DebugStreamCloseReason } from "@/lib/debug-types";
import { peekPageId, trackEventSource } from "@/lib/page-debug";
import { createMultiplexedAgentEventSource } from "@/lib/client-event-mux";
import { noticeRecoveryFromError, readNoticeRecovery, type NoticeRecovery } from "@/lib/notice-recovery";
import { resolveExecutionEngine } from "@/lib/execution-engine-context";
import { acceptTaskTiming, observeTaskStart, settleTaskTiming, type NativeTaskClock } from "@/lib/native-task-clock";
import { initializeNativeComposerModeStore, parseComposerModeStatus } from "@/lib/native-composer-mode-store";

import type {SessionUsageSnapshot} from "@/lib/session-usage";
import { useState, useCallback, useRef, useEffect, useEffectEvent, useLayoutEffect, useMemo, useReducer, useSyncExternalStore } from "react";
import {
  AgentMessage,
  BlockingExtensionUiRequest,
  ExtensionStatusItem,
  ExtensionUiCommandAck,
  ExtensionUiDeliveryResult,
  ExtensionUiRequest,
  ExtensionWidgetItem,
  SessionInfo,
  SessionTreeNode,
  ToolResultMessage,
  UserMessage,
} from "@/lib/types";
import { isBlockingExtensionUiRequest } from "@/lib/browser-notifications";
import { completeActiveToolResult } from "@/lib/tool-public-status";
import { normalizeToolCalls } from "@/lib/normalize";
import { withTranscriptNotices, type TranscriptNotice } from "@/lib/transcript-notices";
import {
  checkExtensionUiState,
  deliverExtensionUiInput,
  isPromptRejectedError,
  AgentCommandError,
  readPromptReceipt,
  isPromptSubmissionDispatching,
  isStreamingPromptDispatchingForSession,
  sendAgentCommand,
} from "@/lib/agent-client";
import { certifyDeliveredPromptCapacity, reconcileDurableHandoff, getPendingPromptSubmissions, confirmPromptRecoveryStored, markPromptSubmissionsRecalled, reconcilePromptSubmission, mergeServerPromptSubmissions, getServerPendingPromptSubmissions, subscribePendingPromptSubmissions, releasePromptSubmission, needsPromptRecovery, recordObservedPiUserEntry, type PendingPromptSubmission, type PromptSubmissionPreviewIdentity } from "@/lib/prompt-submissions";
import {
  clearSessionViewCache,
  deleteSessionViewSnapshot,
  deleteSessionWireBaseline,
  getSessionViewSnapshot,
  getSessionWireBaseline,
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
import { fetchHistoryPageContext, HistoryPageHttpError } from "@/lib/session-history-page-client";
import { NATIVE_HISTORY_HEADER, selectUnloadedHistoryPage } from "@/lib/history-page-merge";
import { claimCodexDiskReloadNotice, CODEX_DISK_RELOAD_NOTICE_EVENT, isSessionResidentFresh, markSessionResidentFresh, takePendingCodexDiskReloadNotices, cancelBackgroundSessionPreload, type CodexDiskReloadNotice } from "@/lib/session-preload";
import { clampModelThinkingLevel } from "@/lib/model-thinking-level";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { THINKING_PERSISTENCE_EVENT, THINKING_PERSISTENCE_KEY, parsePersistedThinkingLevel, thinkingRestoreDecision } from "@/lib/thinking-persistence";
import { getNewSessionModelPreference, hasNewSessionModelPreference, setNewSessionModelPreference } from "@/lib/new-session-model-preference";
import { readSessionWireDisk } from "@/lib/session-sync-storage";
import { createSessionLoadDeadline, SESSION_LOAD_TIMEOUT_ERROR, SESSION_LOAD_CHANGING_ERROR } from "@/lib/session-load-deadline";
import { clearDraft, rekeyDraft, restoreDraftSubmission, type ChatDraftFile, type ComposerFileRecovery } from "@/lib/draft-store";
import { getPreferredToolPreset, setPreferredToolPreset } from "@/lib/tool-preset-preference";
import { CONFIGURED_TOOL_PRESET, getPresetFromToolNames, getToolNamesForPreset, type ToolEntry, type ToolPreset } from "@/lib/tool-presets";
import type { SessionStatsInfo } from "@/lib/pi-types";
import { mergeSessionStats, type SessionFileStats } from "@/lib/session-stats";
import { bindUserMessageIdentity, bindUserHistoryIdentities, bindLiveAssistantMessage, preserveLiveAssistantMessages, reconcileDeliveredUserEntry, reconcileUserReceipt, preservePendingUserMessage, preserveLiveUserMessages, type OptimisticUserMessage, type LiveAssistantRunIdentity } from "@/lib/prompt-recovery";
import { waitForPromptPreparation } from "@/lib/prompt-preparation";
import { AgentEventConnection } from "@/lib/agent-event-connection";
import { isNestedToolExecutionEvent, isSystemMessageEvent } from "@/lib/agent-event-wire";
import { isHiddenCustomMessage, markLatestAssistantRetryAttempt } from "@/lib/message-display";
import { createIdleMessageReads, entriesAfter } from "@/lib/idle-message-read";
import { getToolExecutionProgress } from "@/lib/tool-execution-progress";
import { CODEMODE_TOOL_NAME, getCodemodeProgress } from "@/lib/codemode-view";
import { updateExtensionWidgets } from "@/lib/extension-widgets";
import { bareMcpOpensSettings } from "@/lib/mcp-command";
import type { SettingsSection } from "@/lib/settings-navigation";
import {
  enqueueExtensionUiRequest,
  removeExtensionUiRequest,
  retainExtensionUiRequests,
  upsertExtensionUiRequest,
  refreshPendingExtensionUiRequest,
  isExtensionUiDeliveryCurrent,
} from "@/lib/extension-ui-queue";
import {
  CHAT_SCROLL_REATTACH_TOLERANCE,
  CHAT_SCROLL_TAIL_TOLERANCE,
  getLiveFollowAttached,
  shouldShowScrollToLatest,
} from "@/lib/chat-lazy-load";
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
import { admitNativeNotification, isNativeNotificationEnabled, NATIVE_NOTIFICATION_POLICY_CHANGE_EVENT } from "@/lib/native-notifications";

const NATIVE_STATE_HEADERS = { "X-Pi-Native-State": "1" };

export interface SessionData {
  sessionId: string;
  promptEntryIds?: Record<string, string>;
  promptEntryAttempts?: Record<string, string>;
  observedPromptEntryIds?: Record<string, string>;
  filePath: string;
  totalActiveMs: number;
  tree: SessionTreeNode[];
  leafId: string | null;
  toolNames?: string[];
  /** Opaque freshness token for the session view cache (summary tree reads). */
  snapshotRevision?: string | null;
  /** "summary" when `tree` carries the body-free navigation format. */
  treeFormat?: "summary";
  context: {
    messages: AgentMessage[];
    entryIds: string[];
    oldestEntryId: string | null;
    hasMore: boolean;
    thinkingLevel: string;
    model: { provider: string; modelId: string } | null;
  };
  /** Cumulative usage over ALL session-file entries (incl. compacted history). */
  stats?: SessionFileStats;
  /** Full input count, independent of the cold-loaded body window. */
  navigationTotalTurns?: number;
  usage?: SessionUsageSnapshot;
  /** True when GET ?force=1 dropped a stale live wrapper and rebuilt from disk. */
  wrapperRebuilt?: boolean;
}

interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

interface CompactCommandResult {
  tokensBefore?: number;
  estimatedTokensAfter?: number;
}

interface LastAssistantTextResponse {
  text?: string;
}

type AgentStateResponse = {
  model?: { provider: string; id: string };
  contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null;
  systemPrompt?: string;
  thinkingLevel?: string;
  isStreaming?: boolean;
  isPromptRunning?: boolean;
  isBashRunning?: boolean;
  isCompacting?: boolean;
  isRetrying?: boolean;
  taskTiming?: unknown;
  autoCompactionEnabled?: boolean;
  extensionStatuses?: ExtensionStatusItem[];
  extensionWidgets?: ExtensionWidgetItem[];
  queuedMessages?: Partial<QueuedMessages> | null;
};

export interface QueuedMessages {
  steering: string[];
  followUp: string[];
  deliveryStates?: { status: string; error?: string }[];
  requestIds?: { steering: (string | null)[]; followUp: (string | null)[] };
  queueTokens?: { steering: (string | null)[]; followUp: (string | null)[] };
}

function normalizeQueuedMessages(q?: Partial<QueuedMessages> | null): QueuedMessages {
  const tokens = q?.queueTokens;
  const validTokens = tokens && Array.isArray(tokens.steering) && Array.isArray(tokens.followUp)
    && tokens.steering.every(value => value === null || typeof value === "string")
    && tokens.followUp.every(value => value === null || typeof value === "string");
  return { steering: q?.steering ?? [], followUp: q?.followUp ?? [],
    ...(q?.deliveryStates ? { deliveryStates: q.deliveryStates } : {}),
    ...(q?.requestIds ? { requestIds: q.requestIds } : {}),
    ...(validTokens ? { queueTokens: tokens } : {}) };
}

function filterConsumedQueueRequests(q: QueuedMessages, consumedRequestIds: ReadonlySet<string>): QueuedMessages {
  if (!consumedRequestIds.size || !q.requestIds) return q;
  const filterLane = (messages: string[], requestIds: Array<string | null> | undefined, offset: number) => {
    const kept = messages.flatMap((text, index) => {
      const requestId = requestIds?.[index] ?? null;
      return requestId && consumedRequestIds.has(requestId) ? [] : [{ text, requestId, index: offset + index }];
    });
    return { messages: kept.map(row => row.text), requestIds: kept.map(row => row.requestId), indices: kept.map(row => row.index) };
  };
  const steering = filterLane(q.steering, q.requestIds.steering, 0);
  const followUp = filterLane(q.followUp, q.requestIds.followUp, q.steering.length);
  const keptIndexes = new Set([...steering.indices, ...followUp.indices]);
  const deliveryStatesAligned = q.deliveryStates?.length === q.steering.length + q.followUp.length;
  return {
    steering: steering.messages,
    followUp: followUp.messages,
    requestIds: { steering: steering.requestIds, followUp: followUp.requestIds },
    ...(q.queueTokens ? { queueTokens: {
      steering: steering.indices.map(index => q.queueTokens!.steering[index] ?? null),
      followUp: followUp.indices.map(index => q.queueTokens!.followUp[index - q.steering.length] ?? null),
    } } : {}),
    ...(deliveryStatesAligned ? { deliveryStates: q.deliveryStates!.filter((_, index) => keptIndexes.has(index)) } : {}),
  };
}

function assistantRunIdentityFor(sessionId: string | null, data: SessionData | null, leafId: string | null, runId: number): LiveAssistantRunIdentity | null {
  return sessionId ? { sessionId, leafId: data?.sessionId === sessionId ? leafId : null, runId } : null;
}

type ExtensionUiDialogRequest = Extract<ExtensionUiRequest, { method: "select" | "confirm" | "input" | "editor" }>;
type ExtensionUiCustomRequest = Extract<ExtensionUiRequest, { method: "custom" }>;
export type NoticeType = "info" | "success" | "warning" | "error";

export type NoticeItem = {
  id: string;
  message: string;
  type: NoticeType;
  recovery?: NoticeRecovery;
  exiting?: boolean;
};

type NoticeState = {
  visible: NoticeItem[];
  pending: NoticeItem[];
};

type NoticeAction =
  | { type: "add"; notice: NoticeItem }
  | { type: "refilter" }
  | { type: "mark_oldest_exiting" }
  | { type: "remove"; id: string };

export type AgentPhase =
  | { kind: "stopping" }
  | { kind: "waiting_model" }
  | { kind: "waiting_followup" }
  | { kind: "running_command" }
  | { kind: "running_tools"; tools: { id: string; name: string; progress?: string }[] }
  | null;

export interface CompactResultInfo {
  reason: "manual" | "threshold" | "overflow" | "auto" | string;
  tokensBefore: number;
  estimatedTokensAfter: number;
}

export interface SlashCommandInfo {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill";
  sourceInfo?: {
    path: string;
    source: string;
    scope: "user" | "project" | "temporary";
    origin: "package" | "top-level";
    baseDir?: string;
  };
}

export type BuiltinSlashCommandResult =
  | { handled: false }
  | { handled: true; message?: string; error?: string; action?: "openSessionStats" | "openSettings" };

export interface UseAgentSessionOptions {
  executionEngine?: "pi" | "codex";
  connectionId?: string | null;
  session: SessionInfo | null;
  sessionRunning?: boolean;
  newSessionCwd: string | null;
  newSessionDraftKey: string | null;
  onAgentEnd?: () => void;
  onAttentionNeeded?: (request: BlockingExtensionUiRequest) => void;
  onSessionCreated?: (session: SessionInfo, sourceDraftKey: string) => void;
  onSessionSubmissionChange?: (sourceDraftKey: string, session: SessionInfo | null) => void;
  onSessionForked?: (newSessionId: string) => void;
  modelsRefreshKey?: number;
  /** Explicitly re-check the selected conversation without remounting its view. */
  sessionRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void, locked: boolean) => void;
  onDebugSnapshotReaderChange?: (reader: (() => DebugClientSession) | null) => void;
  onSessionStatsPanelOpen?: () => void;
  /** Opens Settings on a section; a bare `/mcp` the built-in MCP extension owns opens Settings › MCP. */
  onOpenSettings?: (section: SettingsSection) => void;
  setToolPreset?: (preset: ToolPreset) => void;
  deferInitialScroll?: boolean;
}

export { peekPageId };

export type ThinkingLevelOption = "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
type ConcreteThinkingLevel = Exclude<ThinkingLevelOption, "auto">;

function asConcreteThinkingLevel(value?: string | null): ConcreteThinkingLevel | null {
  if (!value || value === "auto") return null;
  return value as ConcreteThinkingLevel;
}

export function isAbortError(e: unknown): boolean {
  if (!e) return false;
  if (typeof DOMException !== "undefined" && e instanceof DOMException && e.name === "AbortError") {
    return true;
  }
  if (typeof e === "object" && e !== null && "name" in e && (e as { name: unknown }).name === "AbortError") {
    return true;
  }
  return false;
}

const PROMPT_SETTLE_INITIAL_DELAY_MS = 800;
const PROMPT_SETTLE_POLL_MS = 600;
const PROMPT_SETTLE_MAX_MS = 20_000;
const EVENT_STREAM_IDLE_GRACE_MS = 30_000;
const AGENT_STATE_RECONCILE_MS = 2_500; // 优化为 2.5 秒，实现手机端与电脑端秒级队列同步
const BASH_STATE_RECONCILE_MS = 1_000;
const EVENT_STREAM_READY_TIMEOUT_MS = 60_000;
const EVENT_STREAM_RECONNECT_DELAY_MS = 1_000;
const SESSION_LEASE_RENEW_INTERVAL_MS = 30_000;
// Retry temporary model-list failures without requiring a page refresh.
const MODELS_RETRY_DELAYS_MS = [2_000, 5_000, 10_000];
const MAX_NOTICES = 5;
const NOTICE_VISIBLE_MS = 5000;
const ACTION_NOTICE_VISIBLE_MS = 30000;
const NOTICE_EXIT_ANIMATION_MS = 180;
function createNoticeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function markOldestNoticeExiting(notices: NoticeItem[]): NoticeItem[] {
  const index = notices.findIndex((notice) => !notice.exiting);
  if (index === -1) return notices;
  return notices.map((notice, i) => (
    i === index ? { ...notice, exiting: true } : notice
  ));
}

function fillPendingNotices(visible: NoticeItem[], pending: NoticeItem[]): NoticeState {
  let nextVisible = visible;
  let nextPending = pending;
  while (nextPending.length > 0 && nextVisible.length < MAX_NOTICES) {
    const [next, ...rest] = nextPending;
    nextVisible = [...nextVisible, next];
    nextPending = rest;
  }
  if (nextPending.length > 0 && !nextVisible.some((notice) => notice.exiting)) {
    nextVisible = markOldestNoticeExiting(nextVisible);
  }
  return { visible: nextVisible, pending: nextPending };
}

function noticeReducer(state: NoticeState, action: NoticeAction): NoticeState {
  switch (action.type) {
    case "add": {
      if (state.visible.some((notice) => notice.exiting) || state.visible.length >= MAX_NOTICES) {
        return {
          visible: state.visible.some((notice) => notice.exiting)
            ? state.visible
            : markOldestNoticeExiting(state.visible),
          pending: [...state.pending, action.notice],
        };
      }
      return { ...state, visible: [...state.visible, action.notice] };
    }
    case "refilter": {
      const enabled = (notice: NoticeItem) => isNativeNotificationEnabled(notice.message, notice.type);
      return fillPendingNotices(state.visible.filter(enabled), state.pending.filter(enabled));
    }
    case "mark_oldest_exiting":
      return { ...state, visible: markOldestNoticeExiting(state.visible) };
    case "remove": {
      const visible = state.visible.filter((notice) => notice.id !== action.id);
      return fillPendingNotices(visible, state.pending);
    }
    default:
      return state;
  }
}

function readCompactResult(result: unknown, reason: string): CompactResultInfo | null {
  if (!result || typeof result !== "object") return null;
  const r = result as CompactCommandResult;
  if (typeof r.tokensBefore !== "number" || typeof r.estimatedTokensAfter !== "number") return null;
  return { reason, tokensBefore: r.tokensBefore, estimatedTokensAfter: r.estimatedTokensAfter };
}

export interface ChatInputHandle {
  insertText: (text: string) => void;
  insertIfEmpty: (content: string) => void;
  replaceMessage: (message: UserMessage) => void;
  prependText: (text: string) => void;
  addImages: (files: File[]) => void;
  rekeyDraft: (previousKey: string, nextKey: string) => void;
  migrateDraft: (previousKey: string, nextKey: string) => Promise<boolean>;
  restoreSubmission: (text: string, images?: Array<{ data: string; mimeType: string }>, targetDraftKey?: string, files?: ChatDraftFile[]) => void;
  restoreIdentified: (key: string, identity: import("@/lib/draft-recovery-transaction").RecoveryIdentity, draft: import("@/lib/draft-store").ChatDraft) => Promise<boolean>;
}

export interface AttachedImage {
  data: string;
  mimeType: string;
  previewUrl: string;
}

type SelectedModel = { provider: string; modelId: string };
type ModelEntry = { id: string; name: string; provider: string };
type ModelsResponse = {
  models: Record<string, string>;
  modelList?: ModelEntry[];
  defaultModel?: SelectedModel | null;
  defaultThinkingLevel?: string | null;
  thinkingLevels?: Record<string, string[]>;
  thinkingLevelMaps?: Record<string, Record<string, string | null>>;
  thinkingLevelPins?: Record<string, string>;
  modelError?: string;
  modelScopeWarnings?: string[];
};

type SlashCommandsResponse = {
  commands?: SlashCommandInfo[];
};

function getResidentSessionData(sessionId: string): SessionData | null {
  if (!isSessionMemoryCacheEnabled()) return null;
  const cached = getSessionViewSnapshot(sessionId);
  if (!cached) return null;
  const exact = cached.livePreview ? cached.data : getSessionWireBaseline(sessionId)?.data ?? cached.data;
        const preview: SessionData = {
          ...exact,
          sessionId: sessionId,
          filePath: exact?.filePath ?? "",
          snapshotRevision: cached.revision,
          treeFormat: "summary",
          totalActiveMs: cached.totalActiveMs ?? 0,
          tree: cached.summaryTree as SessionData["tree"],
          leafId: cached.leafId,
          context: {
            messages: cached.messages,
            entryIds: cached.entryIds,
            oldestEntryId: cached.oldestEntryId,
            hasMore: cached.hasMore,
            thinkingLevel: cached.thinkingLevel,
            model: cached.model,
          },
          stats: cached.stats as SessionData["stats"],
          navigationTotalTurns: cached.navigationTotalTurns,
        };
  return preview;
}

export function useAgentSession(opts: UseAgentSessionOptions) {
  const {
    session, newSessionCwd, newSessionDraftKey, onAgentEnd, onAttentionNeeded, onSessionCreated, onSessionSubmissionChange, onSessionForked,
    modelsRefreshKey, onBranchDataChange, onDebugSnapshotReaderChange, onSessionStatsPanelOpen,
    onOpenSettings,
  } = opts;
  const executionEngine = resolveExecutionEngine(opts.executionEngine, "pi", session?.id);
  const connectionId = opts.connectionId;

  const isNew = session === null && newSessionCwd !== null;
  const modelCatalogScope = JSON.stringify([executionEngine, connectionId ?? null, isNew, newSessionCwd, session?.cwd ?? null, session?.id ?? null]);

  const [data, setData] = useState<SessionData | null>(() => session ? getResidentSessionData(session.id) : null);
  const [loading, setLoading] = useState(!isNew && !data);
  const [error, setError] = useState<string | null>(null);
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
  const [modelNames, setModelNames] = useState<Record<string, string>>({});
  const [modelList, setModelList] = useState<ModelEntry[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [thinkingPersistenceEnabled, setThinkingPersistenceEnabled] = useState(false);
  const lastThinkingRestoreRef = useRef<string | null>(null);
  const [modelScopeWarnings, setModelScopeWarnings] = useState<string[]>([]);
  const [modelThinkingLevels, setModelThinkingLevels] = useState<Record<string, string[]>>({});
  const [modelThinkingLevelMaps, setModelThinkingLevelMaps] = useState<Record<string, Record<string, string | null>>>({});
  const [newSessionModel, setNewSessionModel] = useState<SelectedModel | null>(null);
  const [newSessionDefaultModel, setNewSessionDefaultModel] = useState<SelectedModel | null>(null);
  const displayModelSnapshotRef = useRef<{ model: SelectedModel | null; thinkingLevel: ConcreteThinkingLevel | null }>({ model: null, thinkingLevel: null });
  const pendingNewSessionSettingsPromiseRef = useRef<Promise<unknown> | null>(null);
  const [toolPreset, setToolPreset] = useState<ToolPreset>(CONFIGURED_TOOL_PRESET);
  const [newSessionThinkingLevel, setNewSessionThinkingLevel] = useState<ConcreteThinkingLevel | null>(null);
  const [newSessionDefaultThinkingLevel, setNewSessionDefaultThinkingLevel] = useState<ConcreteThinkingLevel | null>(null);
  const [currentThinkingOverride, setCurrentThinkingOverride] = useState<ConcreteThinkingLevel | null>(null);
  const [liveThinkingLevel, setLiveThinkingLevel] = useState<ConcreteThinkingLevel | null>(null);
  const settingsEventRevisionRef = useRef(0);
  const [retryInfo, setRetryInfo] = useState<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>(null);
  const [contextUsage, setContextUsage] = useState<{ percent: number | null; contextWindow: number; tokens: number | null } | null>(null);
  const [contextUsageUnavailable, setContextUsageUnavailable] = useState<{
    sessionId: string;
    engine: "pi" | "codex";
    reason: string;
  } | null>(null);
  const [forkingEntryId, setForkingEntryId] = useState<string | null>(null);
  const [currentModelOverride, setCurrentModelOverride] = useState<{ sid: string; provider: string; modelId: string } | null>(null);
  const currentModelOverrideRef = useRef(currentModelOverride);
  currentModelOverrideRef.current = currentModelOverride;
  const modelSwitchGenerationRef = useRef(0);
  const [liveModel, setLiveModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [pendingModel, setPendingModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [modelSwitching, setModelSwitching] = useState(false);
  const [isCompacting, setIsCompacting] = useState(false);
  const [autoCompactionEnabled, setAutoCompactionEnabled] = useState(true);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [compactResult, setCompactResult] = useState<CompactResultInfo | null>(null);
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
  const [promptAnchorActive, setPromptAnchorActive] = useState(false);
  const [promptScrollRevision, setPromptScrollRevision] = useState(0);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([]);
  const [slashCommandsLoading, setSlashCommandsLoading] = useState(false);
  const [noticeState, dispatchNotice] = useReducer(noticeReducer, { visible: [], pending: [] });
  const [sessionStatsOverride, setSessionStatsOverride] = useState<SessionStatsInfo | null>(null);
  const [extensionDialogs, setExtensionDialogs] = useState<ExtensionUiDialogRequest[]>([]);
  const [hiddenExtensionRequests, setHiddenExtensionRequests] = useState<Set<string>>(() => new Set());
  const [extensionCustomUis, setExtensionCustomUis] = useState<ExtensionUiCustomRequest[]>([]);
  const [extensionStatuses, setExtensionStatuses] = useState<ExtensionStatusItem[]>([]);
  const [extensionWidgets, setExtensionWidgets] = useState<ExtensionWidgetItem[]>([]);
  const [queuedMessages, setQueuedMessagesState] = useState<QueuedMessages>(() =>
    session && isSessionMemoryCacheEnabled()
      ? normalizeQueuedMessages(getSessionViewSnapshot(session.id, false)?.queuePreview)
      : { steering: [], followUp: [] });
  const queuedMessagesRef = useRef(queuedMessages);
  const consumedPromptQueueRequestsRef = useRef<{ sessionId: string | null; ids: Set<string> }>({ sessionId: session?.id ?? null, ids: new Set() });
  const [queueSyncStatus, setQueueSyncStatus] = useState<"loading" | "ready" | "error">(session?.id.startsWith("codex:") ? "loading" : "ready");
  const pendingSubmissions = useSyncExternalStore(subscribePendingPromptSubmissions, getPendingPromptSubmissions, getServerPendingPromptSubmissions);

  const eventConnectionRef = useRef<AgentEventConnection | null>(null);
  const leaseDebugRef = useRef<Pick<DebugClientLease, "renewStartedAt" | "inFlightSince" | "requests" | "unanswered" | "errors" | "last">>({
    renewStartedAt: null, inFlightSince: null, requests: 0, unanswered: 0, errors: 0, last: null,
  });
  const isCompactingRef = useRef(isCompacting);
  const extensionUiCountRef = useRef(0);
  const eventStreamGraceDueAtRef = useRef<number | null>(null);
  const eventStreamGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const eventStreamGraceGenerationRef = useRef(0);
  const eventStreamGraceActiveRef = useRef(false);
  const sessionIdRef = useRef<string | null>(session?.id ?? null);
  const extensionUiViewRef = useRef({ sessionId: session?.id ?? null, generation: 0 });
  if (extensionUiViewRef.current.sessionId !== (session?.id ?? null)) {
    extensionUiViewRef.current = { sessionId: session?.id ?? null, generation: extensionUiViewRef.current.generation + 1 };
  }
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
  // IndexedDB enumerates by primary key, not queue order. Use admission time
  // for recall/restoration regardless of whether disk or the server wins hydration.
  const currentPromptSessionId = session?.id ?? sessionIdRef.current ?? undefined;
  // Exact persisted-user evidence affects presentation only; never delete the
  // original backup or infer delivery from matching message text.
  const mountTimeRef = useRef(Date.now());
  const [persistedDeliveries, setPersistedDeliveries] = useState<Map<string, PendingPromptSubmission>>(() => new Map());
  const persistedDeliveriesRef = useRef(persistedDeliveries);
  persistedDeliveriesRef.current = persistedDeliveries;
  const [initialCheckSettledKeys, setInitialCheckSettledKeys] = useState<Set<string>>(() => new Set());
  const unconfirmedSubmissions = useMemo(() => pendingSubmissions
    .filter((row) => row.sessionId === currentPromptSessionId && !sameRetainedOriginal(persistedDeliveries.get(deliveryObservationKey(row.sessionId, row.requestId)), row, true))
    .sort((a, b) => a.createdAt - b.createdAt), [pendingSubmissions, currentPromptSessionId, persistedDeliveries]);
  const queueRetainedSubmissions = useMemo(
    () => selectQueueRetainedSubmissions(unconfirmedSubmissions, mountTimeRef.current, initialCheckSettledKeys, deliveryObservationKey),
    [unconfirmedSubmissions, initialCheckSettledKeys],
  );
  const recoverableSubmissions = useMemo(() => pendingSubmissions
    .filter((row) => needsPromptRecovery(row) && !sameRetainedOriginal(persistedDeliveries.get(deliveryObservationKey(row.sessionId, row.requestId)), row, true))
    .sort((a, b) => a.createdAt - b.createdAt), [pendingSubmissions, persistedDeliveries]);
  const sessionPropIdRef = useRef<string | null>(session?.id ?? null);
  // False while the session carries no tool selection of its own, so its loadout
  // follows settings.json defaultTools and the picker must say so rather than
  // labelling it with whichever preset the resolved tools happen to match.
  const sessionToolsPinnedRef = useRef(false);
  const agentRunningRef = useRef(false);
  // Lifecycle events outrank state snapshots already in flight.
  const agentStateRevisionRef = useRef(0);
  const extensionUiRevisionRef = useRef(0);
  const sdkAgentActiveRef = useRef(false);
  const rpcPromptPendingRef = useRef(false);
  const notifiedPromptRunIdRef = useRef(-1);
  const bashRunningRef = useRef(false);
  const bashRecoveryIdRef = useRef(0);
  const waitForBashSettlementRef = useRef<((sid: string) => Promise<void>) | null>(null);
  const handleAgentEventRef = useRef<((event: AgentEvent) => void) | null>(null);
  const initialScrollDoneRef = useRef(Boolean(opts.deferInitialScroll));
  const lastUserMsgRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollToUserRef = useRef(false);
  const isNearBottomRef = useRef(true);
  const previousScrollTopRef = useRef(0);
  const boundScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const liveFollowFrameRef = useRef<number | null>(null);
  const executeBashRef = useRef<(command: string, excludeFromContext: boolean) => Promise<void> | undefined>(undefined);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const ensuringNewSessionRef = useRef<Promise<string | null> | null>(null);
  const creationRequestIdRef = useRef<string | null>(null);
  const settingsAdmissionScope = session?.id ? `session:${session.id}` : JSON.stringify([
    "draft", executionEngine, connectionId ?? "legacy", newSessionDraftKey ?? newSessionCwd,
  ]);
  const settingsAdmissionRef = useRef({ scope: settingsAdmissionScope, previousScope: null as string | null, generation: 0 });
  if (settingsAdmissionRef.current.scope !== settingsAdmissionScope) {
    settingsAdmissionRef.current = { scope: settingsAdmissionScope,
      previousScope: settingsAdmissionRef.current.scope, generation: settingsAdmissionRef.current.generation + 1 };
  }

  // The command list as last loaded, and the get_commands request under way, if
  // any. A bare /mcp reads them to tell whose /mcp it is (handleBuiltinSlashCommand).
  // The generation moves on with every request and every clear, and only a request
  // still current writes its answer: one that set_tools outdated (or a newer request)
  // would otherwise put back the list of a session that is no longer there.
  const slashCommandsRef = useRef<SlashCommandInfo[]>([]);
  const slashCommandsLoadRef = useRef<Promise<SlashCommandInfo[] | null> | null>(null);
  const slashCommandsGenerationRef = useRef(0);
  const newSessionPromotedRef = useRef(false);
  const newSessionModelOverrideRef = useRef<SelectedModel | null>(null);
  const modelCatalogReadyRef = useRef(false);
  const modelCatalogScopeRef = useRef<string | null>(null);
  const thinkingLevelOverrideRef = useRef<ConcreteThinkingLevel | null>(null);
  const thinkingLevelPinsRef = useRef<Record<string, string>>({});
  const defaultThinkingLevelRef = useRef<ConcreteThinkingLevel | null>(null);
  const promptRunIdRef = useRef(0);
  const assistantRunIdentityRef = useRef<LiveAssistantRunIdentity | null>(null);
  const optimisticUserMessageRef = useRef<OptimisticUserMessage | null>(null);
  const modelSwitchPendingRef = useRef(false);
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
  isCompactingRef.current = isCompacting;
  extensionUiCountRef.current = extensionDialogs.length + extensionCustomUis.length;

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

  const setToolPresetState = opts.setToolPreset ?? setToolPreset;
  const existingSessionId = session?.id;

  useLayoutEffect(() => {
    if (!existingSessionId && (!isNew || sessionIdRef.current)) return;
    setToolPresetState(getPreferredToolPreset());
  }, [existingSessionId, isNew, setToolPresetState]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const container = scrollContainerRef.current;
    if (!container) return;
    // Scroll the chat container itself instead of scrolling a sentinel element
    // into view: that propagates to every scrollable ancestor, and on mobile
    // the keyboard-shifted document layer visibly jumps the whole app while
    // streaming content follows the tail.
    container.scrollTo({ top: container.scrollHeight, behavior });
    previousScrollTopRef.current = container.scrollTop;
  }, []);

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

  const sessionStats = useMemo(() => {
    const currentSessionId = session?.id ?? sessionIdRef.current;
    const contextUsageUnavailableReason = contextUsageUnavailable?.sessionId === currentSessionId
      && contextUsageUnavailable.engine === executionEngine
      ? contextUsageUnavailable.reason : undefined;
    const usageStats=data?.usage ? {tokens:data.usage.tokens??{input:0,output:0,cacheRead:0,cacheWrite:0,total:0},
      tokenUsageAvailable:data.usage.tokens!==null,messageCountsScope:"loaded" as const} : {};
    if (sessionStatsOverride) {
      return {
        ...sessionStatsOverride,
        ...usageStats,
        contextUsage:contextUsage??undefined,
        contextUsageUnavailableReason:contextUsage?.tokens != null ? undefined : contextUsageUnavailableReason,
        totalActiveMs: data?.totalActiveMs,
        ...(contextUsage ? { contextUsage } : {}),
      };
    }
    const fileStats = data?.stats;
    const stats = mergeSessionStats(fileStats, data?.context.messages ?? [], messages);
    if (stats.tokens.total === 0 && messages.length === 0 && !fileStats && !data?.usage) return null;
    return {
      sessionFile: data?.filePath || undefined,
      sessionId: sessionIdRef.current ?? session?.id ?? "",
      sessionName: session?.name,
      ...stats,
      ...usageStats,
      totalActiveMs: data?.totalActiveMs,
      contextUsageUnavailableReason:contextUsage?.tokens != null ? undefined : contextUsageUnavailableReason,
      ...(contextUsage ? { contextUsage } : {}),
    } satisfies SessionStatsInfo;
  }, [messages, sessionStatsOverride, contextUsage, contextUsageUnavailable, executionEngine, data?.context.messages, data?.filePath, data?.totalActiveMs, data?.stats, data?.usage, session?.id, session?.name]);

  const loadSession = useCallback(async (sid: string, showLoading = false, includeState = false, options?: { force?: boolean; streamRetry?: boolean; streamRetryCount?: number; abortRetry?: boolean; signal?: AbortSignal; resident?: boolean }): Promise<unknown> => {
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
    const inflight = !options?.force ? loadFlightsRef.current.get(`${sid}:${previousEpoch}:${syncEnabled}`) : undefined;
    if (inflight && !loadFlightSignalsRef.current.get(inflight)?.aborted) return await inflight;
    const requestEpoch = bumpSessionEpoch(sid);
    const readOwner = {};
    latestLoadRequestRef.current = readOwner;
    const ownsCurrentView = () => sessionHookMountedRef.current && sessionIdRef.current === sid
      && latestLoadRequestRef.current === readOwner && isSessionMemoryCacheEnabled() === syncEnabled;
    const flightKey = `${sid}:${requestEpoch}:${syncEnabled}`;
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
        readDiagnostic = beginConnectionAttempt({ operation: "session_read", url, sessionId: sid, engine: sid.startsWith("codex:") ? "codex" : "pi" });
        const res = await deadline.waitFor(fetch(url, { cache: "no-store", headers: readDiagnostic.headers, signal: deadline.signal }));
        readStatus = res.status;
        if (!isActiveHistoryRead()) return null;
        // A selected session with displayed history can briefly look absent
        // during a handoff. Retry only its read, never the submitted prompt.
        const prior = dataRef.current;
        const hasCurrentHistory = prior?.sessionId === sid && prior.context.messages.length > 0;
        if (res.status === 404 || res.status === 401 || res.status === 403) {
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
        if (res.status === 409 && attempt === 0) continue;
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
      const liveMessages = preserveLiveUserMessages(d.context.messages, messagesRef.current, sid);
      const withLiveAssistant = preserveLiveAssistantMessages(liveMessages, messagesRef.current, d.context.entryIds, ownsLiveAssistantRun);
      const displayMessages = preservePendingUserMessage(withLiveAssistant, d.context.entryIds, sid, optimisticUserMessageRef.current);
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
        stateDeadline.signal.throwIfAborted();
        if (!stateRes.ok) throw new Error(`HTTP ${stateRes.status}`);
        const agentState = await stateDeadline.waitFor(stateRes.json()) as { running: boolean; runtimeAlive?: boolean; state?: AgentStateResponse };
        stateDeadline.signal.throwIfAborted();
        if (!isCurrentRead(stateDeadline.signal) || promptRunIdRef.current !== stateRunId
          || agentStateRevisionRef.current !== stateRevision) return null;

        const liveState = agentState.state;
        const serverRunActive = Boolean(
          agentState.running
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
            rpcPromptPendingRef.current = Boolean(liveState?.isPromptRunning || liveState?.isRetrying || !liveState?.isStreaming);
            agentRunningRef.current = true;
            assistantRunIdentityRef.current = assistantRunIdentityFor(sid, dataRef.current, activeLeafIdRef.current, promptRunIdRef.current);
            setAgentRunning(true);
            setAgentPhase(liveState?.isStreaming ? { kind: "waiting_model" } : { kind: "running_command" });
            dispatch({ type: "resume" });
            eventConnectionRef.current?.maintain(sid);
          }
        }
        if (liveState?.isBashRunning && !bashRunningRef.current && !stopRequestedRef.current) {
          bashRunningRef.current = true;
          setBashRunning(true);
          void waitForBashSettlementRef.current?.(sid);
        }
        syncLiveModel(liveState, sid);
        if (liveState) {
          if (liveState.contextUsage !== undefined) {
            setContextUsage(liveState.contextUsage ?? null);
            if (executionEngine === "pi") {
              setContextUsageUnavailable(liveState.contextUsage?.tokens == null
                ? {
                    sessionId: sid,
                    engine: executionEngine,
                    reason: liveState.contextUsage
                      ? "运行态没有可用的最近模型用量记录，当前占用 Token 数未知。"
                      : "Pi 运行态未提供上下文占用或上限，当前无法确定。",
                  }
                : null);
            }
          }
          if (liveState.extensionStatuses !== undefined) {
            if (composerRead) composerStore?.commitRead(composerRead, parseComposerModeStatus(liveState.extensionStatuses));
            setExtensionStatuses(liveState.extensionStatuses ?? []);
          }
          if (liveState.extensionWidgets !== undefined) setExtensionWidgets(liveState.extensionWidgets ?? []);
          if (liveState.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(liveState.queuedMessages));
          if (liveState.autoCompactionEnabled !== undefined) setAutoCompactionEnabled(liveState.autoCompactionEnabled ?? true);
        } else if (!agentState.running) {
          setQueuedMessages({ steering: [], followUp: [] });
          if (executionEngine === "pi" && agentState.runtimeAlive === false) {
            setContextUsage(null);
            setContextUsageUnavailable({
              sessionId: sid,
              engine: executionEngine,
              reason: "历史会话没有保存当时的上下文占用；累计 Token 是全会话总量，不能还原当时占用。下一次模型调用后才能显示实时值。",
            });
          }
        }
        return agentState;
      } catch (e) {
        if (isCurrentRead(stateDeadline.signal) && !stateDeadline.callerAborted()) setQueueSyncStatus(current => current === "ready" ? current : "error");
        if (!stateDeadline.callerAborted()) {
          if (executionEngine === "pi" && isCurrentRead(stateDeadline.signal)) {
            setContextUsageUnavailable({
              sessionId: sid,
              engine: executionEngine,
              reason: "未能读取 Pi 运行态，当前上下文占用未知。",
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

  const loadContext = useCallback(async (sid: string, leafId: string | null, before?: string | null, options?: { tail?: number; signal?: AbortSignal }) => {
    const pageKey = before && sid.startsWith("codex:") ? `history-page:${sid}` : null;
    const precedingTailReads = pageKey ? [...loadFlightsRef.current.entries()]
      .filter(([key]) => key.startsWith(`${sid}:`)).map(([, flight]) => flight) : [];
    const flight = (async () => {
    const viewGeneration = historyNoticeViewRef.current.generation;
      const isOwner = () => (
        viewGeneration === historyNoticeViewRef.current.generation
        && sessionIdRef.current === sid
        && (sessionPropIdRef.current === null || sessionPropIdRef.current === sid)
        && (before ? activeLeafIdRef.current === leafId : true)
        && !options?.signal?.aborted
        && sessionHookMountedRef.current
      );
      const isCurrent = () => isOwner() && (!before || historyCursorRef.current === before);
    let contextDiagnostic: ReturnType<typeof beginConnectionAttempt> | undefined;
    let contextStatus: number | undefined;
    try {
      await Promise.allSettled(precedingTailReads);
      if (!isCurrent()) return;


      let contextData: { context: SessionData["context"] } | null = null;
      if (before && isSessionMemoryCacheEnabled()) {
        const pageResult = await fetchHistoryPageContext({
          sessionId: sid,
          leafId,
          before,
          tail: options?.tail,
          deferThinking: true,
          deferMedia: true,
          signal: options?.signal,
          isCurrent,
        });
        if (!pageResult) return;
        contextData = { context: pageResult.context as SessionData["context"] };
      } else {
        const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1" });
        if (leafId) params.set("leafId", leafId);
        // Page upward: ask the server for the `tail` ancestors preceding `before`,
        // then prepend them. Omitting `before` fetches the most-recent `tail`.
        if (before) params.set("before", before);
        if (options?.tail) params.set("tail", String(options.tail));
        const url = `/api/sessions/${encodeURIComponent(sid)}/context?${params}`;
        contextDiagnostic = beginConnectionAttempt({ operation: "history_read", url, sessionId: sid, engine: sid.startsWith("codex:") ? "codex" : "pi" });
        const res = await fetch(url, { signal: options?.signal, headers: { ...contextDiagnostic.headers, ...(before ? { [NATIVE_HISTORY_HEADER]: "1" } : {}) } });
        contextStatus = res.status;
        if (!res.ok) throw new HistoryPageHttpError(res.status);
        contextData = await res.json() as { context: SessionData["context"] };
      }

      if (
        !contextData
        || !isCurrent()
      ) return;
      const d = contextData;
      const acceptedPage = before ? selectUnloadedHistoryPage(d.context, entryIdsRef.current, before) : d.context;
      if (!isCurrent()) return;
      if (before) getEnhancementWindow()?.__PI_ENH_PREPARE_HISTORY_COMMIT__?.();
      setHistoryPageNotice(null);
      contextDiagnostic?.success();
      historyCursorRef.current = d.context.oldestEntryId ?? null;
      hasEarlierMessagesRef.current = Boolean(d.context.hasMore);
      setHistoryCursor(d.context.oldestEntryId);
      setHasEarlierMessages(d.context.hasMore);
      setData((prev) => {
        if (!prev || prev.sessionId !== sid || !isOwner()) return prev;
        const page = before ? selectUnloadedHistoryPage(d.context, prev.context.entryIds ?? [], before) : d.context;
        const context = before ? {
          ...prev.context,
          messages: [...page.messages, ...prev.context.messages],
          entryIds: [...page.entryIds, ...prev.context.entryIds],
          oldestEntryId: d.context.oldestEntryId,
          hasMore: d.context.hasMore,
        } : page;
        return { ...prev, context };
      });
      if (before) {
        // Only the accepted page owns these IDs; late responses have no side effects.
        messagesRef.current = [...acceptedPage.messages, ...messagesRef.current];
        entryIdsRef.current = [...acceptedPage.entryIds, ...entryIdsRef.current];
        setMessages((prev) => isOwner() ? [...acceptedPage.messages, ...prev] : prev);
        setEntryIds((prev) => isOwner() ? [...acceptedPage.entryIds, ...prev] : prev);
      } else {
        messagesRef.current = d.context.messages;
        entryIdsRef.current = d.context.entryIds ?? [];
        setMessages(d.context.messages);
        setEntryIds(d.context.entryIds ?? []);
      }
      return acceptedPage;
    } catch (e) {
      contextDiagnostic?.fail(e, { status: contextStatus, cancelled: Boolean(options?.signal?.aborted) || sessionIdRef.current !== sid });
      if (isCurrent()) {
        if (e instanceof HistoryPageHttpError && (e.statusCode === 400 || e.statusCode === 409)) {
          setHistoryPageNotice({sessionId:sid,generation:viewGeneration,leafId,before:before ?? null,message:"历史记录暂时无法继续加载，当前已显示内容未被清除。请重新打开会话后再试。"});
        }
        console.error("Failed to load context:", e);
      }
    }
    })();
    if (pageKey) loadFlightsRef.current.set(pageKey, flight);
    try { return await flight; }
    finally {
      if (pageKey && loadFlightsRef.current.get(pageKey) === flight) loadFlightsRef.current.delete(pageKey);
    }
  }, []);

  const loadTools = useCallback(async (sid: string) => {
    if (sid.startsWith("codex:")) return [];
    try {
      const tools = await sendAgentCommand<ToolEntry[]>(sid, { type: "get_tools" });
      if (!tools || !sessionHookMountedRef.current || sessionIdRef.current !== sid) return null;
      const { getPresetFromTools } = await import("@/lib/tool-presets");
      setToolPresetState(sessionToolsPinnedRef.current ? getPresetFromTools(tools) : CONFIGURED_TOOL_PRESET);
      return tools;
    } catch (e) {
      console.error("Failed to load tools:", e);
      return null;
    }
  }, [setToolPresetState]);

  const promoteNewSession = useCallback((messageCount = 0, firstMessage = "(no messages)") => {
    const sid = sessionIdRef.current;
    if (!isNew || !newSessionCwd || !sid || newSessionPromotedRef.current) return;
    newSessionPromotedRef.current = true;
    const provisionalDraftKey = newSessionDraftKey;
    if (!provisionalDraftKey) return;
    if (provisionalDraftKey !== sid) {
      draftKeyAliasesRef.current.set(provisionalDraftKey, sid);
      const input = opts.chatInputRef?.current;
      if (input) input.rekeyDraft(provisionalDraftKey, sid);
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

  const ensureNewSession = useCallback(async () => {
    if (sessionIdRef.current) return sessionIdRef.current;
    if (!isNew || !newSessionCwd) return sessionIdRef.current;
    if (ensuringNewSessionRef.current) return ensuringNewSessionRef.current;
    if (!modelCatalogReadyRef.current && !newSessionModelOverrideRef.current && hasNewSessionModelPreference(executionEngine)) {
      throw new Error("模型列表尚未加载完成，已保留输入，请稍后重试");
    }

    const promise = (async () => {
      // Only send explicit user overrides for Pi. For Codex, capture the currently displayed
      // default model/thinking when no explicit override was selected.
      const isCodex = executionEngine === "codex";
      if (isCodex) creationRequestIdRef.current ??= createNoticeId();
      const explicitModel = newSessionModelOverrideRef.current;
      const explicitThinkingLevel = thinkingLevelOverrideRef.current;
      const snapshot = displayModelSnapshotRef.current;

      const selectedModel = explicitModel ?? (isCodex ? snapshot.model : null);
      const selectedThinkingLevel = explicitThinkingLevel ?? (isCodex ? snapshot.thinkingLevel : null);

      if (selectedModel) setPendingModel(selectedModel);
      // Undefined means the user never overrode the loadout: omit the field entirely
      // so pi resolves settings.json defaultTools instead of being pinned to ours (#700).
      const toolNames = getToolNamesForPreset(toolPreset);
      sessionToolsPinnedRef.current = toolNames !== undefined;
      const res = await fetch("/api/agent/new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd: newSessionCwd,
          engine: executionEngine,
          ...(isCodex && connectionId && connectionId !== "legacy" ? { connectionId } : {}),
          type: "ensure_session",
          ...(isCodex ? { creationRequestId: creationRequestIdRef.current } : {}),
          ...(toolNames !== undefined ? { toolNames } : {}),
          ...(selectedModel ? { provider: selectedModel.provider, modelId: selectedModel.modelId } : {}),
          ...(selectedThinkingLevel
            ? { thinkingLevel: selectedThinkingLevel }
            : {}),
        }),
      });
      if (!res.ok) {
        const failure = await res.json().catch(() => null);
        throw new Error(typeof failure?.error === "string" && failure.error.trim() ? failure.error : `HTTP ${res.status}`);
      }
      const result = await res.json() as {
        sessionId: string;
        model?: SelectedModel | null;
        thinkingLevel?: ThinkingLevelOption;
      };
      const realId = result.sessionId;
      if (typeof realId !== "string" || !realId
        || resolveExecutionEngine(undefined, executionEngine, realId) !== executionEngine) {
        throw new Error("新会话返回的 Agent 不一致，已保留输入，请刷新后重试");
      }
      sessionIdRef.current = realId;
      assistantRunIdentityRef.current = null;
      if (result.model && newSessionModelOverrideRef.current === explicitModel) {
        setPendingModel(result.model);
        if (!explicitModel) {
          setNewSessionDefaultModel(result.model);
        }
      }
      if (
        result.thinkingLevel
        && thinkingLevelOverrideRef.current === explicitThinkingLevel
      ) {
        setLiveThinkingLevel(asConcreteThinkingLevel(result.thinkingLevel));
        if (explicitThinkingLevel) {
          const effective = asConcreteThinkingLevel(result.thinkingLevel);
          thinkingLevelOverrideRef.current = effective;
          setNewSessionThinkingLevel(effective);
        } else {
          const effective = asConcreteThinkingLevel(result.thinkingLevel);
          setNewSessionDefaultThinkingLevel(effective);
        }
      }
      return realId;
    })();

    ensuringNewSessionRef.current = promise;
    try {
      return await promise;
    } finally {
      ensuringNewSessionRef.current = null;
    }
  }, [isNew, newSessionCwd, toolPreset, executionEngine, connectionId]);

  // Only settings selected while a Codex draft is being created belong to this
  // admission barrier. Keep a rejection until the draft is remounted: a failed
  // native confirmation must never silently release the waiting first prompt.
  const updateNewCodexSettings = useCallback((command: Parameters<typeof sendAgentCommand>[1]) => {
    const capturedSid = sessionIdRef.current;
    const capturedCreation = ensuringNewSessionRef.current;
    if (!capturedSid && !capturedCreation) return Promise.resolve(null);
    const admission = { ...settingsAdmissionRef.current };
    const capturedCommand = structuredClone(command);
    const previous = pendingNewSessionSettingsPromiseRef.current ?? Promise.resolve();
    const next = previous.then(async () => {
      // Resolve only the creation admitted at enqueue time, never a later ref.
      const sid = capturedSid ?? await capturedCreation;
      const current = settingsAdmissionRef.current;
      const sameScope = current.generation === admission.generation && current.scope === admission.scope;
      const ownPromotion = Boolean(admission.scope.startsWith('["draft",') && sid
        && current.generation === admission.generation + 1
        && current.previousScope === admission.scope && current.scope === `session:${sid}`);
      if (!sid || !sessionHookMountedRef.current || (!sameScope && !ownPromotion)
        || sessionIdRef.current !== sid) {
        throw new Error("原设置所属会话已变更，未向其他会话发送设置");
      }
      return sendAgentCommand(sid, capturedCommand);
    });
    pendingNewSessionSettingsPromiseRef.current = next;
    return next;
  }, []);

  const replaceSlashCommands = useCallback((commands: SlashCommandInfo[]) => {
    slashCommandsRef.current = commands;
    setSlashCommands(commands);
  }, []);

  // The session's tools changed (set_tools may have rebuilt it as Chat only): forget the
  // list and the request under way, so the next reader asks the session as it is now.
  const clearSlashCommands = useCallback(() => {
    slashCommandsGenerationRef.current += 1;
    slashCommandsLoadRef.current = null;
    replaceSlashCommands([]);
  }, [replaceSlashCommands]);

  // Null when get_commands failed, which an empty list (a Chat-only session's) must not be mistaken for.
  const requestSlashCommands = useCallback((): Promise<SlashCommandInfo[] | null> => {
    const generation = ++slashCommandsGenerationRef.current;
    const current = () => slashCommandsGenerationRef.current === generation;
    const load = (async () => {
      const sid = sessionIdRef.current ?? await ensureNewSession();
      if (!sid) {
        if (current()) replaceSlashCommands([]);
        return [] as SlashCommandInfo[];
      }
      setSlashCommandsLoading(true);
      try {
        const data = await sendAgentCommand<SlashCommandsResponse>(sid, { type: "get_commands" });
        const commands = data?.commands ?? [];
        if (current()) replaceSlashCommands(commands);
        return commands;
      } catch (e) {
        console.error("Failed to load slash commands:", e);
        if (current()) replaceSlashCommands([]);
        return null;
      } finally {
        // A newer request under way keeps the palette's "Loading" until it answers.
        if (current() || !slashCommandsLoadRef.current) setSlashCommandsLoading(false);
      }
    })();
    slashCommandsLoadRef.current = load;
    const settle = () => {
      if (slashCommandsLoadRef.current === load) slashCommandsLoadRef.current = null;
    };
    load.then(settle, settle);
    return load;
  }, [ensureNewSession, replaceSlashCommands]);

  const loadSlashCommands = useCallback(async () => (await requestSlashCommands()) ?? [], [requestSlashCommands]);

  // The list a bare /mcp is decided by: the request under way (the palette starts
  // one as "/mcp" is typed, often still unanswered at Enter), else the list already
  // loaded, else a new request. Null when it cannot be read: guessing would either
  // swallow another extension's /mcp or send one Settings should have taken.
  const slashCommandsForMcp = useCallback(async (): Promise<SlashCommandInfo[] | null> => {
    const pending = slashCommandsLoadRef.current;
    const known = slashCommandsRef.current;
    if (!pending && known.length > 0) return known;
    const loaded = await (pending ?? requestSlashCommands()).catch(() => null);
    return loaded ?? (known.length > 0 ? known : null);
  }, [requestSlashCommands]);

  const cancelEventStreamGrace = useCallback(() => {
    eventStreamGraceGenerationRef.current += 1;
    eventStreamGraceActiveRef.current = false;
    if (eventStreamGraceTimerRef.current) {
      clearTimeout(eventStreamGraceTimerRef.current);
      eventStreamGraceTimerRef.current = null;
    }
  }, []);

  const closeEvents = useCallback((reason?: DebugStreamCloseReason) => {
    eventConnectionRef.current?.close(reason);
  }, []);

  const maintainEventsConnected = useCallback((sid: string) => {
    eventConnectionRef.current!.maintain(sid);
  }, []);

  // Keep the selected session warm even while its agent is idle. The SSE lease
  // is renewed separately below and expires if the browser disappears.
  // A cold view hydrates history before subscribing: completed-message events
  // must not repeatedly invalidate its first read. The connected handshake then
  // reconciles turns committed between that snapshot and the subscription.
  useEffect(() => {
    const sid = session?.id;
    if (!sid || data?.sessionId !== sid) return;
    // React Strict Mode re-runs every effect after a simulated unmount, in
    // declaration order. The mount-only effect below flips this ref to false
    // in its cleanup and only restores it when it re-runs *after* this one,
    // so without re-asserting it here shouldMaintain() refuses the connection
    // and the selected session never opens its event stream.
    sessionHookMountedRef.current = true;
    maintainEventsConnected(sid);
    return () => {
      if (typeof window !== "undefined") initializeNativeComposerModeStore(window).invalidateReads(sid);
      if (sessionIdRef.current === sid) eventConnectionRef.current?.close();
    };
  }, [maintainEventsConnected, session?.id, data?.sessionId]);

  useEffect(() => {
    const sid = session?.id;
    if (!sid) return;
    let disposed = false;
    let renewing = false;

    const renewLease = async () => {
      if (disposed || renewing) return;
      renewing = true;
      const lease = typeof leaseDebugRef !== "undefined" ? leaseDebugRef.current : null;
      const startedAt = Date.now();
      let httpStatus: number | null = null;
      let outcome: "reply" | "unanswered" | "error" = "error";
      let replySummary: DebugClientLease["last"] extends { reply: infer R } | null ? R : never = null;
      if (lease) {
        lease.inFlightSince = startedAt;
        lease.requests += 1;
      }
      try {
        const response = await fetch(`/api/agent/${encodeURIComponent(sid)}/lease`, {
          method: "POST",
          cache: "no-store",
        });
        httpStatus = response.status;
        if (!response.ok) return;
        const result = await response.json() as { renewed?: number; running?: boolean; awaitingInput?: boolean; subagentsActive?: boolean };
        outcome = "reply";
        replySummary = {
          running: result.running === true,
          awaitingInput: result.awaitingInput === true,
          subagentsActive: result.subagentsActive === true,
        };
        if (disposed) return;
        if (
          result.renewed === 0
          && dataRef.current?.sessionId === sid
          && sessionIdRef.current === sid
          && sessionPropIdRef.current === sid
        ) {
          closeEvents("rebuilt");
          maintainEventsConnected(sid);
        }
      } catch (err) {
        outcome = err instanceof TypeError ? "unanswered" : "error";
      } finally {
        if (lease) {
          const at = Date.now();
          lease.inFlightSince = null;
          if (outcome === "unanswered") lease.unanswered += 1;
          else if (outcome === "error") lease.errors += 1;
          lease.last = { at, durationMs: Math.max(0, at - startedAt), outcome, httpStatus, reply: replySummary };
        }
        renewing = false;
      }
    };

    leaseDebugRef.current.renewStartedAt = Date.now();
    const interval = setInterval(() => void renewLease(), SESSION_LEASE_RENEW_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void renewLease();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    window.addEventListener("pageshow", onVisible);
    return () => {
      disposed = true;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      window.removeEventListener("pageshow", onVisible);
    };
  }, [closeEvents, maintainEventsConnected, session?.id]);

  const addNotice = useCallback((notice: { id?: string; message: string; type?: NoticeType; recovery?: NoticeRecovery; error?: unknown }) => {
    const message = notice.message.trim();
    if (!message) return;
    const item = { id: notice.id ?? createNoticeId(), message, type: notice.type ?? "info", recovery: noticeRecoveryFromError(notice.error) ?? readNoticeRecovery(notice.recovery) };
    if (!admitNativeNotification(item)) return;
    dispatchNotice({ type: "add", notice: item });
  }, []);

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

  const dismissNotice = useCallback((id: string) => dispatchNotice({ type: "remove", id }), []);

  const applyExtensionUiResult = useCallback((
    targetSessionId: string,
    generation: number,
    requestId: string,
    method: string,
    res: ExtensionUiDeliveryResult,
  ): ExtensionUiDeliveryResult => {
    if (!isExtensionUiDeliveryCurrent({ sessionId: targetSessionId, generation }, { sessionId: sessionIdRef.current, generation: extensionUiViewRef.current.generation })) {
      return { status: "uncertain", message: "会话已切换" };
    }
    if (res.status === "closed") {
      if (method === "custom") {
        setExtensionCustomUis((queue) => removeExtensionUiRequest(queue, requestId));
      } else {
        setExtensionDialogs((queue) => removeExtensionUiRequest(queue, requestId));
      }
    } else if (res.status === "pending" && res.request) {
      if (res.request.method === "custom") {
        setExtensionCustomUis((queue) => refreshPendingExtensionUiRequest(queue, res.request as ExtensionUiCustomRequest));
      } else {
        setExtensionDialogs((queue) => refreshPendingExtensionUiRequest(queue, res.request as ExtensionUiDialogRequest));
      }
    }
    return res;
  }, []);

  const respondToExtensionUi = useCallback(async (
    request: ExtensionUiDialogRequest,
    response: { value: string } | { confirmed: boolean } | { cancelled: true },
  ): Promise<ExtensionUiDeliveryResult> => {
    const sid = sessionIdRef.current;
    if (!sid) return { status: "uncertain", message: "会话已关闭" };
    const generation = extensionUiViewRef.current.generation;
    const res = await deliverExtensionUiInput(sid, {
      type: "extension_ui_response",
      id: request.id,
      method: request.method,
      ...response,
    });
    return applyExtensionUiResult(sid, generation, request.id, request.method, res);
  }, [applyExtensionUiResult]);

  const sendExtensionCustomInput = useCallback(async (
    request: ExtensionUiCustomRequest,
    data: string | string[],
  ): Promise<ExtensionUiDeliveryResult> => {
    const sid = sessionIdRef.current;
    if (!sid) return { status: "uncertain", message: "会话已关闭" };
    const generation = extensionUiViewRef.current.generation;
    const res = await deliverExtensionUiInput(sid, {
      type: "extension_ui_input",
      id: request.id,
      method: "custom",
      data,
    });
    return applyExtensionUiResult(sid, generation, request.id, "custom", res);
  }, [applyExtensionUiResult]);

  const checkPendingExtensionUi = useCallback(async (requestId: string): Promise<ExtensionUiDeliveryResult> => {
    const sid = sessionIdRef.current;
    if (!sid) return { status: "uncertain", message: "会话已关闭" };
    const generation = extensionUiViewRef.current.generation;
    try {
      const pending = await checkExtensionUiState(sid);
      if (!isExtensionUiDeliveryCurrent({ sessionId: sid, generation }, { sessionId: sessionIdRef.current, generation: extensionUiViewRef.current.generation })) return { status: "uncertain", message: "会话已切换" };
      const stillPending = pending.find((r) => r.id === requestId);
      if (!stillPending) {
        setExtensionDialogs((queue) => removeExtensionUiRequest(queue, requestId));
        setExtensionCustomUis((queue) => removeExtensionUiRequest(queue, requestId));
        addNotice({ type: "info", message: "请求已结束/已刷新", recovery: "session" });
        return { status: "closed" };
      }
      if (stillPending.method === "custom") {
        setExtensionCustomUis((queue) => refreshPendingExtensionUiRequest(queue, stillPending as ExtensionUiCustomRequest));
      } else {
        setExtensionDialogs((queue) => refreshPendingExtensionUiRequest(queue, stillPending as ExtensionUiDialogRequest));
      }
      return { status: "pending", request: stillPending };
    } catch {
      return { status: "uncertain", message: "结果待确认，未重复发送" };
    }
  }, [addNotice]);

  const hideExtensionUi = useCallback((requestId: string) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    setHiddenExtensionRequests(previous => new Set(previous).add(JSON.stringify([sid, requestId])));
  }, []);

  const closeExtensionUi = useCallback(async (request: ExtensionUiDialogRequest | ExtensionUiCustomRequest) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    const generation = extensionUiViewRef.current.generation;
    if (request.method === "input" && request.allowDefer && resolveExecutionEngine(undefined, "pi", sid) === "codex") {
      try {
        const receipt = await sendAgentCommand<{ id?: string; status?: string }>(sid, { type: "extension_ui_dismiss", id: request.id });
        if (receipt?.id === request.id && receipt.status === "closed") {
          applyExtensionUiResult(sid, generation, request.id, request.method, { status: "closed" });
          return;
        }
      } catch { /* Confirm state without sending an answer or retrying a write. */ }
      const checked = await checkPendingExtensionUi(request.id);
      if (checked.status === "closed") return;
      if (!isExtensionUiDeliveryCurrent({ sessionId: sid, generation }, { sessionId: sessionIdRef.current, generation: extensionUiViewRef.current.generation })) return;
      addNotice({ type: "warning", message: "暂时隐藏，关闭结果尚未确认；请求可能仍待处理", recovery: "session" });
    }
    hideExtensionUi(request.id);
  }, [addNotice, applyExtensionUiResult, checkPendingExtensionUi, hideExtensionUi]);

  useEffect(() => {
    const onPolicyChange = () => dispatchNotice({ type: "refilter" });
    window.addEventListener(NATIVE_NOTIFICATION_POLICY_CHANGE_EVENT, onPolicyChange);
    return () => window.removeEventListener(NATIVE_NOTIFICATION_POLICY_CHANGE_EVENT, onPolicyChange);
  }, []);

  const handleExtensionUiRequest = useCallback((request: ExtensionUiRequest) => {
    if (isBlockingExtensionUiRequest(request)) onAttentionNeeded?.(request);

    switch (request.method) {
      case "select":
      case "confirm":
      case "input":
      case "editor":
        setExtensionDialogs((queue) => enqueueExtensionUiRequest(queue, request));
        break;
      case "notify": {
        addNotice({
          id: request.id,
          message: request.message,
          type: request.notifyType ?? "info",
          recovery: request.recovery,
        });
        break;
      }
      case "setStatus":
        if (request.statusKey === "composer-modes" && request.statusText && sessionIdRef.current && typeof window !== "undefined") {
          initializeNativeComposerModeStore(window).commitEvent(sessionIdRef.current,
            parseComposerModeStatus([{ key: "composer-modes", text: request.statusText }]));
        }
        setExtensionStatuses((prev) => {
          const rest = prev.filter((item) => item.key !== request.statusKey);
          return request.statusText !== undefined
            ? [...rest, { key: request.statusKey, text: request.statusText }]
            : rest;
        });
        break;
      case "setWidget":
        setExtensionWidgets((prev) => updateExtensionWidgets(
          prev,
          request.widgetKey,
          request.widgetLines,
          request.widgetPlacement,
        ));
        break;
      case "setTitle":
        if (request.title) {
          window.dispatchEvent(new CustomEvent("pi-enh-title-change", { detail: { title: request.title } }));
        }
        break;
      case "set_editor_text":
        opts.chatInputRef?.current?.insertText(request.text);
        break;
      case "custom":
        setExtensionCustomUis((queue) => request.closed
          ? removeExtensionUiRequest(queue, request.id)
          : upsertExtensionUiRequest(queue, request));
        break;
    }
  }, [addNotice, onAttentionNeeded, opts.chatInputRef]);

  const restorePendingInteraction = useEffectEvent((request: ExtensionUiRequest) => {
    handleExtensionUiRequest(request);
  });

  useEffect(() => {
    const sid = session?.id;
    if (!sid) return;
    const controller = new AbortController();
    const revision = extensionUiRevisionRef.current;
    // Pending questions must not wait for the event stream's connection/replay
    // or a large history. SSE remains authoritative once it has caught up.
    void (async () => {
      try {
        const response = await fetch(`/api/agent/${encodeURIComponent(sid)}?interactions=1`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
          cache: "no-store",
        });
        if (!response.ok) return;
        const snapshot = await response.json();
        if (controller.signal.aborted || sessionIdRef.current !== sid) return;
        if (Array.isArray(snapshot.uncommittedPrompts)) mergeServerPromptSubmissions(snapshot.uncommittedPrompts.filter((row: PendingPromptSubmission) => row?.sessionId === sid));
        if (extensionUiRevisionRef.current !== revision) return;
        if (!Array.isArray(snapshot.pendingExtensionUiRequests)) return;
        const pendingIds = new Set<string>(snapshot.pendingExtensionUiRequests.map((request: ExtensionUiRequest) => request.id));
        setExtensionDialogs(queue => retainExtensionUiRequests(queue, pendingIds));
        setExtensionCustomUis(queue => retainExtensionUiRequests(queue, pendingIds));
        for (const request of snapshot.pendingExtensionUiRequests as ExtensionUiRequest[]) {
          if (isBlockingExtensionUiRequest(request)) restorePendingInteraction(request);
        }
      } catch {
        // The normal event stream still restores requests if this read fails.
      }
    })();
    return () => controller.abort();
  }, [session?.id]);

  const inboxFlightRef = useRef<{ sid: string; dirty: boolean; promise: Promise<void> } | null>(null);
  const refreshPromptInbox = useEffectEvent((sid: string): Promise<void> => {
    const current = inboxFlightRef.current;
    if (current?.sid === sid) { current.dirty = true; return current.promise; }
    const flight = { sid, dirty: false, promise: Promise.resolve() };
    flight.promise = Promise.resolve().then(async () => {
      do {
        flight.dirty = false;
        const response = await fetch(`/api/agent/${encodeURIComponent(sid)}?inbox=1`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
        if (!response.ok) return;
        const snapshot = await response.json();
        if (sessionHookMountedRef.current && sessionIdRef.current === sid && Array.isArray(snapshot.uncommittedPrompts)) mergeServerPromptSubmissions(snapshot.uncommittedPrompts.filter((row: PendingPromptSubmission) => row?.sessionId === sid));
      } while (flight.dirty && sessionHookMountedRef.current && sessionIdRef.current === sid);
    }).catch(() => {}).finally(() => { if (inboxFlightRef.current === flight) inboxFlightRef.current = null; });
    inboxFlightRef.current = flight;
    return flight.promise;
  });
  useEffect(() => {
    const sid = session?.id;
    if (!sid) return;
    const refresh = () => { if (document.visibilityState === "visible") void refreshPromptInbox(sid); };
    refresh();
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.removeEventListener("online", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [session?.id]);

  const settleUiStage = useCallback(() => {
    const wasRunning = agentRunningRef.current;
    agentRunningRef.current = false;
    setAgentRunning(false);
    const sid = sessionIdRef.current;
    if (sid) {
      const next = settleTaskTiming(nativeTaskClockRef.current, sid);
      if (next !== nativeTaskClockRef.current) {
        nativeTaskClockRef.current = next;
        setNativeTaskClock(next);
      }
    }
    setAgentPhase(null);
    setRetryInfo(null);
    setActiveToolResults(new Map());
    dispatch({ type: "end" });
    return wasRunning;
  }, []);

  const notifyPromptStage = useCallback((runId: number) => {
    if (notifiedPromptRunIdRef.current === runId) return false;
    notifiedPromptRunIdRef.current = runId;
    onAgentEnd?.();
    return true;
  }, [onAgentEnd]);

  const scheduleEventStreamClose = useCallback((sid: string) => {
    if (sessionPropIdRef.current === sid) {
      cancelEventStreamGrace();
      return;
    }
    cancelEventStreamGrace();
    eventStreamGraceActiveRef.current = true;
    const generation = eventStreamGraceGenerationRef.current;

    const checkServerIdle = async () => {
      if (
        generation !== eventStreamGraceGenerationRef.current
        || sessionIdRef.current !== sid
        || !eventStreamGraceActiveRef.current
      ) return;

      try {
        const settingsRevision = settingsEventRevisionRef.current;
        const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`, { cache: "no-store", headers: NATIVE_STATE_HEADERS });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as { running?: boolean; runtimeAlive?: boolean; state?: AgentStateResponse };
        if (
          generation !== eventStreamGraceGenerationRef.current
          || sessionIdRef.current !== sid
          || !eventStreamGraceActiveRef.current
        ) return;

        const state = data.state;
        if (settingsEventRevisionRef.current === settingsRevision) syncLiveModel(state);
        const promptActive = Boolean(data.running && state && (state.isStreaming || state.isPromptRunning));
        if (promptActive) {
          eventStreamGraceActiveRef.current = false;
          eventStreamGraceTimerRef.current = null;
          sdkAgentActiveRef.current = Boolean(state?.isStreaming);
          rpcPromptPendingRef.current = Boolean(state?.isPromptRunning);
          agentRunningRef.current = true;
          setAgentRunning(true);
          setAgentPhase(state?.isStreaming ? { kind: "waiting_model" } : { kind: "running_command" });
          return;
        }

        if (data.running && state?.isCompacting) {
          setIsCompacting(true);
          eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), PROMPT_SETTLE_POLL_MS);
          return;
        }

        eventStreamGraceActiveRef.current = false;
        eventStreamGraceTimerRef.current = null;
        closeEvents();
      } catch {
        // Keep the stream alive while state cannot be verified.
        if (
          generation !== eventStreamGraceGenerationRef.current
          || sessionIdRef.current !== sid
          || !eventStreamGraceActiveRef.current
        ) return;
        eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), PROMPT_SETTLE_POLL_MS);
      }
    };

    eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), EVENT_STREAM_IDLE_GRACE_MS);
  }, [cancelEventStreamGrace, closeEvents, syncLiveModel]);

  const finishPromptWithoutStream = useCallback(async (sid: string | null = sessionIdRef.current, runId = promptRunIdRef.current) => {
    // Bail out before loadSession too: a stale finish for a previous run
    // must not overwrite the messages of the run currently streaming.
    if (promptRunIdRef.current !== runId || (sid && sessionIdRef.current !== sid)) return;

    const promptWasPending = rpcPromptPendingRef.current;
    const agentWasActive = sdkAgentActiveRef.current;
    rpcPromptPendingRef.current = false;
    sdkAgentActiveRef.current = false;
    const wasRunning = settleUiStage();
    if (promptWasPending || agentWasActive || wasRunning) {
      notifyPromptStage(runId);
    }
    if (sid) {
      // History refresh is best-effort background work. loadSession already
      // checks the session and epoch so a switch or newer prompt wins.
      void loadSession(sid);
      scheduleEventStreamClose(sid);
    }
  }, [loadSession, notifyPromptStage, scheduleEventStreamClose, settleUiStage]);

  const waitForPromptSettlement = useCallback(async (sid: string, runId = promptRunIdRef.current) => {
    await delay(PROMPT_SETTLE_INITIAL_DELAY_MS);
    const startedAt = Date.now();

    while (agentRunningRef.current && Date.now() - startedAt < PROMPT_SETTLE_MAX_MS) {
      if (promptRunIdRef.current !== runId || sessionIdRef.current !== sid) return;
      try {
        const revision = agentStateRevisionRef.current;
        const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`, { cache: "no-store", headers: NATIVE_STATE_HEADERS });
        if (res.ok) {
          const data = await res.json() as { running?: boolean; runtimeAlive?: boolean; state?: AgentStateResponse };
          if (promptRunIdRef.current !== runId || sessionIdRef.current !== sid) return;
          if (agentStateRevisionRef.current !== revision) continue;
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

  const waitForBashSettlement = useCallback(async (sid: string) => {
    const recoveryId = bashRecoveryIdRef.current + 1;
    bashRecoveryIdRef.current = recoveryId;

    while (
      bashRunningRef.current
      && bashRecoveryIdRef.current === recoveryId
      && sessionIdRef.current === sid
    ) {
      await delay(BASH_STATE_RECONCILE_MS);
      try {
        const settingsRevision = settingsEventRevisionRef.current;
        const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`, { cache: "no-store", headers: NATIVE_STATE_HEADERS });
        if (!res.ok) continue;
        const data = await res.json() as { state?: AgentStateResponse };
        if (sessionIdRef.current !== sid || bashRecoveryIdRef.current !== recoveryId) return;
        if (settingsEventRevisionRef.current === settingsRevision) syncLiveModel(data.state);
        if (data.state?.isBashRunning) continue;

        await loadSession(sid);
        if (bashRecoveryIdRef.current !== recoveryId || sessionIdRef.current !== sid) return;
        bashRunningRef.current = false;
        setBashRunning(false);
        setPendingBash(null);
        return;
      } catch {
        // Keep polling while the page is mounted; network recovery is transparent.
      }
    }
  }, [loadSession, syncLiveModel]);
  waitForBashSettlementRef.current = waitForBashSettlement;

  // Reconcile client streaming state with the server. When SSE events are
  // missed (network drop, mobile tab backgrounded, half-open connection),
  // agent_end never arrives and the UI stays in streaming state forever.
  // If the server reports idle while we still think it's running, finish
  // through the same settlement path used by non-streaming prompts.
  const reconcileAgentState = useCallback(async (sid: string) => {
    if (!agentRunningRef.current || sessionIdRef.current !== sid) return;
    const runId = promptRunIdRef.current;
    const revision = agentStateRevisionRef.current;
    const composerStore = typeof window === "undefined" ? null : initializeNativeComposerModeStore(window);
    const composerRead = composerStore?.beginRead(sid);
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`, { cache: "no-store", headers: NATIVE_STATE_HEADERS });
      if (!res.ok) return;
      const data = await res.json() as { running?: boolean; runtimeAlive?: boolean; state?: AgentStateResponse };
      // A slow response can straddle a run boundary (previous run finished
      // and the user already started the next one while this request was in
      // flight) — everything in it is stale, drop it.
      if (sessionIdRef.current !== sid || promptRunIdRef.current !== runId
          || agentStateRevisionRef.current !== revision) return;
      const state = data.state;
      syncLiveModel(state);
      // Mirror compaction state unconditionally: a missed compaction_end
      // would otherwise leave the "Stop compaction" UI stuck. No state
      // (wrapper destroyed) means nothing is compacting.
      setIsCompacting(state?.isCompacting ?? false);
      setAutoCompactionEnabled(state?.autoCompactionEnabled ?? true);
      if (state?.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(state.queuedMessages));
      else if (!data.running && data.runtimeAlive !== true) setQueuedMessages({ steering: [], followUp: [] });
      if (state) {
        if (state.contextUsage !== undefined) setContextUsage(state.contextUsage ?? null);
        if (state.extensionStatuses !== undefined) {
          if (composerRead) composerStore?.commitRead(composerRead, parseComposerModeStatus(state.extensionStatuses));
          setExtensionStatuses(state.extensionStatuses ?? []);
        }
        if (state.extensionWidgets !== undefined) setExtensionWidgets(state.extensionWidgets ?? []);
      }
      const busy = data.running && state
        && (state.isStreaming || state.isPromptRunning || state.isCompacting || state.isRetrying);
      if (busy) {
        recordNativeTaskTiming(sid, state.taskTiming, true);
        if (nativeTaskClockRef.current?.sessionId !== sid || !nativeTaskClockRef.current.active) observeNativeTaskStart(sid);
        sdkAgentActiveRef.current = Boolean(state.isStreaming);
        rpcPromptPendingRef.current = Boolean(state.isPromptRunning);
        if (state.isRetrying && !sdkAgentActiveRef.current && !rpcPromptPendingRef.current) {
          rpcPromptPendingRef.current = true;
        }
        if (state.isStreaming) setAgentPhase(current => current?.kind === "waiting_followup" ? { kind: "waiting_model" } : current);
        return;
      }
      if (!agentRunningRef.current) return;
      // An idle snapshot can belong to the previous turn while the user's
      // next prompt is still connecting or awaiting admission. The durable
      // submission receipt owns that uncertainty; do not end it optimistically.
      if (!stopRequestedRef.current && (preparationRef.current || isStreamingPromptDispatchingForSession(sid) || getPendingPromptSubmissions().some(
        (row) => row.sessionId === sid && row.status === "sending",
      ))) return;
      await finishPromptWithoutStream(sid, runId);
    } catch {
      // Network still down — the next poll / visibility / online tick retries.
    }
  }, [finishPromptWithoutStream, observeNativeTaskStart, recordNativeTaskTiming, syncLiveModel]);

  // Recovery net for missed SSE events: while the agent is running, verify
  // against the server periodically and whenever the tab returns to the
  // foreground or the network comes back.
  // Metadata refreshes change completion callbacks. They must not restart the
  // recovery clock, or a busy sidebar can postpone the first check forever.
  const reconcileRunningAgent = useEffectEvent(() => {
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
  const reconcileSelectedHistory = useEffectEvent(() => {
    const sid = sessionIdRef.current;
    if (!sid || !sessionHookMountedRef.current) return;
    if (agentRunningRef.current) {
      void reconcileAgentState(sid);
      if (historyRecoveryPendingDirtySidRef.current === sid) {
        historyRecoveryPendingDirtySidRef.current = null;
        void loadSession(sid);
      }
    } else {
      historyRecoveryPendingDirtySidRef.current = null;
      void loadSession(sid);
    }
  });
  // An explicit view/focus is a freshness barrier. It cannot share a read
  // started before the user's return, and it never remounts or clears the view.
  const revalidateSelectedHistory = useEffectEvent(() => {
    const sid = sessionIdRef.current;
    if (!sid || !sessionHookMountedRef.current) return;
    if (agentRunningRef.current) void reconcileAgentState(sid);
    void loadSession(sid, false, true, { force: true });
  });
  const previousSessionRefreshKeyRef = useRef(opts.sessionRefreshKey);
  useEffect(() => {
    if (previousSessionRefreshKeyRef.current === opts.sessionRefreshKey) return;
    previousSessionRefreshKeyRef.current = opts.sessionRefreshKey;
    revalidateSelectedHistory();
  }, [opts.sessionRefreshKey]);
  const reconcileIdleRunningState = useCallback(async (sid: string) => {
    if (agentRunningRef.current || sessionIdRef.current !== sid || stopRequestedRef.current) return;
    const runId = promptRunIdRef.current;
    const revision = agentStateRevisionRef.current;
    const composerStore = typeof window === "undefined" ? null : initializeNativeComposerModeStore(window);
    const composerRead = composerStore?.beginRead(sid);
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`, { cache: "no-store", headers: NATIVE_STATE_HEADERS });
      if (!res.ok) return;
      const data = await res.json() as { running?: boolean; runtimeAlive?: boolean; state?: AgentStateResponse };
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid || agentRunningRef.current
          || stopRequestedRef.current || promptRunIdRef.current !== runId
          || agentStateRevisionRef.current !== revision) return;
      const state = data.state;
      const active = Boolean(data.running && state
        && (state.isStreaming || state.isPromptRunning || state.isCompacting || state.isRetrying));
      if (!active || !state) return;
      syncLiveModel(state, sid);
      setIsCompacting(state.isCompacting ?? false);
      setAutoCompactionEnabled(state.autoCompactionEnabled ?? true);
      if (state.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(state.queuedMessages));
      if (state.contextUsage !== undefined) setContextUsage(state.contextUsage ?? null);
      if (state.extensionStatuses !== undefined) {
        if (composerRead) composerStore?.commitRead(composerRead, parseComposerModeStatus(state.extensionStatuses));
        setExtensionStatuses(state.extensionStatuses ?? []);
      }
      if (state.extensionWidgets !== undefined) setExtensionWidgets(state.extensionWidgets ?? []);
      recordNativeTaskTiming(sid, state.taskTiming, true);
      if (nativeTaskClockRef.current?.sessionId !== sid || !nativeTaskClockRef.current.active) observeNativeTaskStart(sid);
      cancelEventStreamGrace();
      sdkAgentActiveRef.current = Boolean(state.isStreaming);
      rpcPromptPendingRef.current = Boolean(state.isPromptRunning || state.isRetrying || !state.isStreaming);
      agentRunningRef.current = true;
      assistantRunIdentityRef.current = assistantRunIdentityFor(sid, dataRef.current, activeLeafIdRef.current, promptRunIdRef.current);
      setAgentRunning(true);
      setAgentPhase(state.isStreaming ? { kind: "waiting_model" } : { kind: "running_command" });
      dispatch({ type: "resume" });
      eventConnectionRef.current?.maintain(sid);
      void loadSession(sid, false, false, { force: true });
    } catch {
      // Transient polling failure; sidebar polling or visibility checks retry.
    }
  }, [cancelEventStreamGrace, loadSession, observeNativeTaskStart, recordNativeTaskTiming, syncLiveModel]);
  const previousSessionRunningRef = useRef(opts.sessionRunning);
  useEffect(() => {
    const wasRunning = previousSessionRunningRef.current;
    previousSessionRunningRef.current = opts.sessionRunning;
    // The sidebar's authoritative running snapshot is an early completion
    // signal, not permission to clear a newly submitted prompt. Confirm it
    // through the same run-guarded runtime read before settling the composer.
    if (wasRunning === true && opts.sessionRunning === false) reconcileSelectedHistory();
  }, [opts.sessionRunning]);
  useEffect(() => {
    const sid = session?.id;
    if (!sid || opts.sessionRunning !== true || agentRunning) return;
    void reconcileIdleRunningState(sid);
  }, [opts.sessionRunning, agentRunning, session?.id, reconcileIdleRunningState]);
  const catalogHistorySource = session ? `${session.id}:${session.path}:${session.modified}` : null;
  const previousCatalogHistorySourceRef = useRef(catalogHistorySource);
  const catalogHistoryDirtyRef = useRef(false);
  useEffect(() => {
    if (previousCatalogHistorySourceRef.current !== catalogHistorySource) {
      previousCatalogHistorySourceRef.current = catalogHistorySource;
      catalogHistoryDirtyRef.current = true;
      if (session?.id) bumpSessionEpoch(session.id);
    }
    // A list refresh can observe an entire turn that this tab never streamed.
    // Keep the live writer in charge, then reconcile the selected idle view.
    if (catalogHistoryDirtyRef.current && !agentRunning && !opts.sessionRunning && session?.id) {
      catalogHistoryDirtyRef.current = false;
      void loadSession(session.id);
    }
  }, [catalogHistorySource, agentRunning, opts.sessionRunning, session?.id, loadSession]);
  useEffect(() => {
    const onVisible = (event?: Event) => {
      if (event?.type === "pagehide") {
        pageHiddenRef.current = true;
        closeEvents();
        return;
      }
      if (event?.type === "pageshow" || (typeof document !== "undefined" && document.visibilityState === "visible")) {
        pageHiddenRef.current = false;
      }
      // Normal navigation is already owned by mount hydration. A bfcache restore
      // needs a new read even though React never remounted the conversation.
      if (event?.type === "pageshow" && !(event as PageTransitionEvent).persisted) return;
      if (document.visibilityState === "visible") {
        revalidateSelectedHistory();
        const sid = sessionIdRef.current;
        if (sid) {
          void reconcileAgentState(sid);
          void refreshPromptInbox(sid);
          maintainEventsConnected(sid);
        }
      } else if (document.visibilityState === "hidden") {
        closeEvents();
      }
    };
    const interval = agentRunning ? setInterval(reconcileRunningAgent, AGENT_STATE_RECONCILE_MS) : null;
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("pageshow", onVisible);
    window.addEventListener("pagehide", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      if (interval !== null) clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("pageshow", onVisible);
      window.removeEventListener("pagehide", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [agentRunning, closeEvents, maintainEventsConnected]);

  useEffect(() => {
    agentRunningRef.current = agentRunning;
  }, [agentRunning]);

  /**
   * A message an extension posted while idle: the branch's newest entries (a
   * tail read) appended after the loaded window, so the pages the reader loaded
   * above stay. A read that does not reach back to the window's last entry, or a
   * window holding messages no entry backs, takes the full read.
   */
  const idleMessageReadWanted = useCallback((sid: string) => (
    sessionHookMountedRef.current
    && sessionIdRef.current === sid
    && !agentRunningRef.current
    && !sid.startsWith("codex:")
  ), []);
  // The leaf an append moved the view to. activeLeafId stays the last full
  // read's, as the tree the navigator finds it in does; /clone copies this one
  // while the view still ends with that append and no read moved the leaf.
  const appendedLeafRef = useRef<{ base: string | null; lastEntryId: string; leafId: string } | null>(null);
  // A `!` command's record a tail read found before the command's own read.
  const idleReadAfterBashRef = useRef<string | null>(null);
  const readIdleMessages = useCallback(async (sid: string) => {
    // `tail` counts user and assistant entries: 1 reads from the newest of them to the leaf.
    const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1", tail: "1" });
    const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/context?${params}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { context, leafId } = await res.json() as { context: SessionData["context"]; leafId?: string | null };
    // A run started meanwhile shows its own messages, and its end reads them all.
    if (!idleMessageReadWanted(sid)) return;
    // The window as it is now: a read that landed meanwhile started after the
    // message, so nothing follows its last entry then.
    const anchor = entryIdsRef.current.at(-1);
    const anchorMessage = messagesRef.current.at(-1);
    const added = anchor !== undefined && messagesRef.current.length === entryIdsRef.current.length
      ? entriesAfter(anchor, { messages: context.messages, entryIds: context.entryIds ?? [] })
      : null;
    if (!added) {
      await loadSession(sid);
      return;
    }
    if (added.entryIds.length === 0) return;
    // A `!` command's record ahead of the command's own read would show beside its
    // pending card: that read shows it, and this one comes again after the command.
    if (bashRunningRef.current && added.messages.some((message) => message.role === "bashExecution")) {
      idleReadAfterBashRef.current = sid;
      return;
    }
    // The refs move with the state: a read landing before the render appends after these.
    const nextEntryIds = [...entryIdsRef.current, ...added.entryIds];
    const nextMessages = [...messagesRef.current, ...added.messages];
    entryIdsRef.current = nextEntryIds;
    messagesRef.current = nextMessages;
    setEntryIds((prev) => (prev.at(-1) === anchor ? [...prev, ...added.entryIds] : prev));
    setMessages((prev) => (prev.at(-1) === anchorMessage ? [...prev, ...added.messages] : prev));
    const resolvedLeafId = leafId ?? added.entryIds.at(-1) ?? null;
    if (resolvedLeafId) {
      appendedLeafRef.current = { base: activeLeafIdRef.current, lastEntryId: added.entryIds.at(-1)!, leafId: resolvedLeafId };
    }
    // Keep the resident snapshot covering them too so switching back shows them
    // immediately; its revision stays the old one so re-entry still syncs.
    if (isSessionMemoryCacheEnabled()) {
      const snapshot = getSessionViewSnapshot(sid, false);
      if (snapshot) {
        setSessionViewSnapshot({
          ...snapshot,
          messages: nextMessages,
          entryIds: nextEntryIds,
          loadedEntryIds: [...snapshot.loadedEntryIds, ...added.entryIds],
        });
      }
    }
  }, [idleMessageReadWanted, loadSession]);
  const readIdleMessagesRef = useRef(readIdleMessages);
  readIdleMessagesRef.current = readIdleMessages;
  const idleMessageReadsRef = useRef<((sid: string) => void) | null>(null);
  idleMessageReadsRef.current ??= createIdleMessageReads({
    pendingReads: (sid) => Array.from(loadFlightsRef.current.entries())
      .filter(([key]) => key === sid || key === `force:${sid}` || key.startsWith(`${sid}:`) || key === `history-page:${sid}`)
      .map(([, flight]) => flight),
    read: (sid) => readIdleMessagesRef.current(sid),
    wanted: idleMessageReadWanted,
    onError: (error) => console.error("Failed to read a message sent while idle:", error),
  });

  const handleAgentEvent = useCallback((event: AgentEvent) => {
    const eventSessionId = sessionIdRef.current;
    const beforeClock = nativeTaskClockRef.current;
    const isCodexEvent = Boolean(eventSessionId?.startsWith("codex:"));
    if (eventSessionId && isCodexEvent && ["agent_end", "agent_settled", "prompt_done"].includes(event.type)
        && typeof event.turnId === "string" && beforeClock?.sessionId === eventSessionId
        && beforeClock.active && !beforeClock.active.approximate && beforeClock.active.taskId !== event.turnId) return;
    const eventMessage = event.message as { role?: unknown } | undefined;
    if (eventSessionId && (event.type === "connected" || event.type === "agent_start"
        || (event.type === "message_start" && eventMessage?.role === "user"))) {
      const timing = event.taskTiming as { taskId?: unknown; startedAt?: unknown } | null | undefined;
      const hasValidTiming = typeof timing?.taskId === "string" && Boolean(timing.taskId.trim())
        && typeof timing.startedAt === "number" && Number.isFinite(timing.startedAt) && timing.startedAt > 0;
      const identifiedStart = isCodexEvent && event.type === "agent_start" && typeof event.turnId === "string" && event.turnId.trim()
        ? event.turnId : undefined;
      if (identifiedStart && hasValidTiming && timing?.taskId !== identifiedStart) return;
      recordNativeTaskTiming(eventSessionId, event.taskTiming);
      if (isCodexEvent && event.type === "agent_start" && hasValidTiming
          && nativeTaskClockRef.current?.active?.taskId !== timing?.taskId) return;
      if (identifiedStart && !hasValidTiming) {
        observeNativeTaskStart(eventSessionId, identifiedStart);
        if (nativeTaskClockRef.current?.active?.taskId !== identifiedStart) return;
      } else if ((event.type === "connected" && event.isStreaming === true)
          || (event.type === "agent_start" && (beforeClock?.sessionId !== eventSessionId || !beforeClock.lastSettled))) {
        if (nativeTaskClockRef.current?.sessionId !== eventSessionId || !nativeTaskClockRef.current.active) observeNativeTaskStart(eventSessionId);
      }
    }
    if (eventSessionId && typeof window !== "undefined") {
      const bridge = (window as Window & {
        __PI_ENH_HANDLE_SESSION_STREAM_EVENT__?: (sessionId: string, event: AgentEvent) => void;
      }).__PI_ENH_HANDLE_SESSION_STREAM_EVENT__;
      if (typeof bridge === "function") {
        try {
          bridge(eventSessionId, event);
        } catch {
          // Enhancement state must not interrupt native event handling.
        }
      }
    }
    const promptReceipt = event.type === "prompt_delivery"
      ? event.receipt as { status?: string; entryId?: string; clientAttemptId?: string } | undefined : undefined;
    const eventSid = sessionIdRef.current;
    const eventAttempt = event.type === "prompt_delivery" ? promptReceipt?.clientAttemptId : event.clientAttemptId;
    const codexEvent = executionEngine === "codex" || Boolean(eventSid?.startsWith("codex:"));
    const matchingEventAttempt = !codexEvent || Boolean(eventSid && typeof event.requestId === "string"
      && matchesClientPromptAttempt(eventSid, event.requestId, eventAttempt, getPendingPromptSubmissions(), optimisticUserMessageRef.current));
    const committedRequestId = matchingEventAttempt && promptReceipt?.status === "committed" && typeof promptReceipt.entryId === "string" && promptReceipt.entryId.length > 0
      && typeof event.requestId === "string" && event.requestId.length > 0
      ? event.requestId : null;
    const deliveredQueueRequestId = matchingEventAttempt && event.type === "message_end"
      && (event.message as AgentMessage | undefined)?.role === "user"
      && typeof event.requestId === "string" && event.requestId.length > 0
      && typeof event.entryId === "string" && event.entryId.length > 0
      ? event.requestId : null;
    if (event.type === "extension_ui_request" || event.type === "extension_ui_closed"
      || (event.type === "connected" && Array.isArray(event.pendingExtensionUiIds))) {
      extensionUiRevisionRef.current += 1;
    }
    if ((event.type === "message_start" && eventMessage?.role === "user")
      || ["connected", "agent_start", "agent_end", "agent_settled", "prompt_done", "queue_update"].includes(event.type)
      || (event.type === "message_end" && event.queuedMessages !== undefined)
      || ((committedRequestId !== null || deliveredQueueRequestId !== null) && sessionIdRef.current !== null)) {
      agentStateRevisionRef.current += 1;
    }
    const sid = sessionIdRef.current;
    if (sid && committedRequestId) {
      rememberConsumedQueueRequest(sid, committedRequestId);
    } else if (sid && deliveredQueueRequestId) {
      rememberConsumedQueueRequest(sid, deliveredQueueRequestId);
    }
    if (sessionIdRef.current && invalidatesSessionHistory(event.type)) {
      bumpSessionEpoch(sessionIdRef.current);
    }
    switch (event.type) {
      case "session_settings": {
        if (executionEngine !== "codex" || !sessionIdRef.current || event.sessionId !== sessionIdRef.current) break;
        const model = event.model as { provider?: unknown; id?: unknown } | null;
        const validModel = model?.provider === "codex" && typeof model.id === "string" && model.id.trim();
        const level = typeof event.thinkingLevel === "string" ? asConcreteThinkingLevel(event.thinkingLevel) : null;
        if (!validModel && !level) break;
        // A native snapshot owns an existing Codex session. Mark the browser
        // preference as considered for this model so observing another client
        // never writes the saved preference back over the native setting.
        if (sessionPropIdRef.current === event.sessionId && typeof window !== "undefined") {
          try {
            const preferred = parsePersistedThinkingLevel(window.localStorage.getItem(THINKING_PERSISTENCE_KEY));
            const snapshotModel = validModel ? { provider: "codex", modelId: model!.id as string } : displayModelSnapshotRef.current.model;
            if (preferred && snapshotModel) lastThinkingRestoreRef.current = JSON.stringify([
              `session:${event.sessionId}`, `${snapshotModel.provider}:${snapshotModel.modelId}`, preferred,
            ]);
          } catch { /* Storage is optional. */ }
        }
        settingsEventRevisionRef.current += 1;
        agentStateRevisionRef.current += 1;
        if (validModel) {
          setLiveModel({ provider: "codex", modelId: model!.id as string });
          const override = currentModelOverrideRef.current;
          if (override && override.sid === event.sessionId && !modelSwitchPendingRef.current) setCurrentModelOverride(null);
        }
        if (level) setLiveThinkingLevel(level);
        break;
      }
      case "session_history_changed": {
        // Read after this barrier, not a shared flight begun before the final
        // reply was committed. The existing loader owns stale-response guards.
        const sid = sessionIdRef.current;
        if (sid) void loadSession(sid, false, false, { force: true });
        break;
      }
      case "session_usage": {
        if (event.sessionId !== sessionIdRef.current) break;
        const usage=event.usage as SessionUsageSnapshot;
        if (!usage || typeof usage !== "object") break;
        setContextUsage(usage.contextUsage??null);
        setData(previous=>previous && previous.sessionId===event.sessionId?{...previous,usage}:previous);
        break;
      }
      case "connected": {
        if (sessionIdRef.current) void refreshPromptInbox(sessionIdRef.current);
        dispatch({ type: "end" });
        if (Array.isArray(event.pendingExtensionUiIds)) {
          // The server replays what it still holds right after this event.
          const pending = new Set(event.pendingExtensionUiIds as string[]);
          setExtensionDialogs((queue) => retainExtensionUiRequests(queue, pending));
          setExtensionCustomUis((queue) => retainExtensionUiRequests(queue, pending));
        }
        if (event.isStreaming === true || event.isRunning === true) {
          cancelEventStreamGrace();
          const streamingActive = event.isStreaming === true;
          sdkAgentActiveRef.current = streamingActive;
          if (!streamingActive) rpcPromptPendingRef.current = true;
          agentRunningRef.current = true;
          assistantRunIdentityRef.current = assistantRunIdentityFor(sessionIdRef.current, dataRef.current, activeLeafIdRef.current, promptRunIdRef.current);
          setAgentRunning(true);
          setAgentPhase(streamingActive ? { kind: "waiting_model" } : { kind: "running_command" });
          // The stream snapshot only replays the current message. Completed
          // turns missed while disconnected still belong to native history.
          const sid = sessionIdRef.current;
          if (sid) {
            void loadSession(sid);
            void reconcileAgentState(sid);
          }
        } else if (agentRunningRef.current && !rpcPromptPendingRef.current) {
          // A connected snapshot can reveal that the server is already idle.
          // Keep a prompt whose POST is still awaiting acceptance alive.
          const sid = sessionIdRef.current;
          if (sid) void reconcileAgentState(sid);
        } else if (!agentRunningRef.current && !rpcPromptPendingRef.current) {
          // Reconnect does not replay turns completed while the tab was away.
          // An idle handshake must validate history even when local state never
          // observed agent_start. Share the existing native loader/flight.
          const sid = sessionIdRef.current;
          if (sid) void loadSession(sid, false, true);
        }
        break;
      }
      case "agent_start":
        cancelEventStreamGrace();
        if (!rpcPromptPendingRef.current) {
          promptRunIdRef.current += 1;
        }
        assistantRunIdentityRef.current = assistantRunIdentityFor(sessionIdRef.current, dataRef.current, activeLeafIdRef.current, promptRunIdRef.current);
        sdkAgentActiveRef.current = true;
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase({ kind: "waiting_model" });
        dispatch({ type: "start" });
        break;
      case "agent_end":
        // One logical prompt can emit multiple agent_end events before retrying,
        // compacting, or continuing messages queued by extension handlers.
        // Keep the stream open until prompt_done/agent_settled and the idle grace.
        if (!agentRunningRef.current) break;
        setAgentPhase(null);
        setRetryInfo(null);
        dispatch({ type: "end" });
        if (sessionIdRef.current) {
          void loadSession(sessionIdRef.current);
          void reconcileAgentState(sessionIdRef.current);
        }
        break;
      case "agent_settled": {
        const agentWasActive = sdkAgentActiveRef.current;
        sdkAgentActiveRef.current = false;
        if (!agentWasActive) {
          const sid = sessionIdRef.current;
          if (sid) void loadSession(sid);
          break;
        }
        // SDK settlement ends this run. The POST promise may still be unwinding;
        // it is not model activity and must not keep Stop / waiting visible.

        const sid = sessionIdRef.current;
        if (sid && !stopRequestedRef.current && isStreamingPromptDispatchingForSession(sid)) {
          // The old run ended while this tab is still admitting the next input.
          // Keep the activity surface stable without claiming model execution.
          setAgentPhase({ kind: "waiting_followup" });
          setIsCompacting(false);
          void loadSession(sid);
          break;
        }
        // Pi terminal callbacks carry no task identity. A delayed callback
        // must not settle a follow-up already accepted by the same SDK run.
        if (sid && executionEngine === "pi" && agentRunningRef.current) {
          void reconcileAgentState(sid);
          break;
        }
        const wasRunning = settleUiStage();
        setIsCompacting(false);
        if (sid) {
          void loadSession(sid);
          scheduleEventStreamClose(sid);
        }
        if (wasRunning) {
          notifyPromptStage(promptRunIdRef.current);
        }
        break;
      }
      case "prompt_done":
        {
          const runId = promptRunIdRef.current;
          const promptWasPending = rpcPromptPendingRef.current;
          rpcPromptPendingRef.current = false;
          const continuationSid = sessionIdRef.current;
          if (continuationSid && agentRunningRef.current && !stopRequestedRef.current && !sdkAgentActiveRef.current && isStreamingPromptDispatchingForSession(continuationSid)) {
            setAgentPhase({ kind: "waiting_followup" });
            void loadSession(continuationSid);
            break;
          }
          if (!promptWasPending && notifiedPromptRunIdRef.current === runId) {
            const sid = sessionIdRef.current;
            if (sid) void loadSession(sid);
            break;
          }

          const sid = sessionIdRef.current;
          if (sid) void loadSession(sid);
          // An extension-injected agent may already have started before the
          // command's prompt_done. Keep that active stage visible and let its
          // agent_settled event perform the next completion transition.
          if (!sdkAgentActiveRef.current) {
            if (sid && executionEngine === "pi" && agentRunningRef.current) {
              void reconcileAgentState(sid);
            } else {
              settleUiStage();
              notifyPromptStage(runId);
              if (sid) scheduleEventStreamClose(sid);
            }
          } else if (sid) {
            // prompt_done can survive a lost agent_settled event. Verify the
            // runtime so its stale SDK flag cannot leave Stop visible; a real
            // extension continuation still reports busy and stays active.
            void reconcileAgentState(sid);
          }
        }
        break;
      case "prompt_error":
        addNotice({ type: "error", message: (event.errorMessage as string | undefined) ?? "操作未完成，请查看处理方式。" });
        break;
      case "extension_error":
        addNotice({
          type: "error",
          message: (event.error as string | undefined) ?? "扩展操作未完成，请查看处理方式。",
        });
        break;
      case "message_start":
      case "message_update": {
        // Ignore streaming events arriving after this run already finished
        // (e.g. SSE data buffered while the tab was frozen, flushed after
        // reconcile) — they would resurrect a ghost streaming bubble.
        if (!agentRunningRef.current) break;
        // Transcript system messages (prompt and tool loadout) are filtered
        // server-side; keep them out of the chat should one arrive.
        if (isSystemMessageEvent(event)) break;
        if (event.type === "message_start") {
          const msg = event.message as AgentMessage | undefined;
          if (msg?.role === "user") break;
          if (msg?.role === "assistant") {
            dispatch({ type: "snapshot", message: msg });
            if (msg.content.length > 0) setAgentPhase(null);
          } else if (msg) {
            setAgentPhase(null);
          }
        } else {
          const delta = event.assistantMessageEvent as ClientAssistantMessageEvent | undefined;
          if (delta) {
            dispatch({ type: "delta", event: delta });
            if (delta.type !== "toolcall_start" && delta.type !== "toolcall_delta") {
              setAgentPhase(null);
            }
          }
        }
        // Live-follow the streaming output only when the user is already near
        // the bottom of the message list. If they scrolled up, leave them there.
        if (!pendingScrollToUserRef.current && isNearBottomRef.current && liveFollowFrameRef.current === null) {
          // Defer the scroll so React has time to update the DOM with the new
          // streaming content; otherwise scrollIntoView may target stale layout.
          liveFollowFrameRef.current = requestAnimationFrame(() => {
            liveFollowFrameRef.current = null;
            const container = scrollContainerRef.current;
            if (container && container.scrollTop < previousScrollTopRef.current) {
              isNearBottomRef.current = false;
              previousScrollTopRef.current = container.scrollTop;
              return;
            }
            if (isNearBottomRef.current) scrollToBottom("auto");
          });
        }
        break;
      }
      case "message_end": {
        // A settled run can still receive delayed wire events. Reconcile late
        // model output from disk, while user delivery owns its atomic handoff.
        const completed = event.message as AgentMessage | undefined;
        // User delivery is durable input, independent of whether the run has
        // already settled. Apply it and its queue snapshot in this batch;
        // only late model output needs the history reconciliation guard.
        if (!agentRunningRef.current && completed?.role !== "user") {
          const sid = sessionIdRef.current;
          if (completed?.role === "custom") {
            const hidden = typeof isHiddenCustomMessage === "function"
              ? isHiddenCustomMessage(completed)
              : completed.display === false;
            if (!hidden && sid) {
              if (!sid.startsWith("codex:") && typeof idleMessageReadsRef !== "undefined" && idleMessageReadsRef.current) {
                idleMessageReadsRef.current(sid);
              } else {
                void loadSession(sid);
              }
            }
            break;
          }
          if (sid) void loadSession(sid);
          break;
        }
        if (isSystemMessageEvent(event)) break;
        if (completed && completed.role === "user") {
          // The bubble and authoritative queue snapshot share the same React
          // update batch; do not infer consumption from text (duplicates/images).
          if (event.queuedMessages !== undefined) {
            setQueuedMessages(normalizeQueuedMessages(event.queuedMessages as QueuedMessages));
          }
          // Delivered steering/follow-up messages surface here as user
          // messages. The run's initial prompt also emits one, but handleSend
          // already appended it optimistically. Consume only the still-adjacent
          // optimistic bubble; later same-text queue deliveries must render.
          const delivered = normalizeToolCalls(completed);
          const requestId = matchingEventAttempt && typeof event.requestId === "string" ? event.requestId : undefined;
          bindUserMessageIdentity(delivered, { requestId, sessionId: sessionIdRef.current ?? undefined, awaitingHistory: true, entryId: typeof event.entryId === "string" ? event.entryId : undefined });
          if (!codexEvent && eventSid && requestId && typeof event.entryId === "string") {
            void recordObservedPiUserEntry(eventSid, requestId, event.entryId, delivered).catch(() => { /* Keep the original when observation cannot be saved. */ });
          }
          const pending = optimisticUserMessageRef.current;
          const ownsEcho = pending && (!codexEvent || matchingEventAttempt) && (pending.requestId ? pending.requestId === requestId : !requestId);
          if (ownsEcho) optimisticUserMessageRef.current = null;
          if (!ownsEcho && (typeof isNearBottomRef === "undefined" || isNearBottomRef.current)) {
            // Steering/follow-up delivery is a new user turn too. The initial
            // prompt already acquired its scroll intent in handleSend, and a
            // detached reader stays at their current reading position.
            pendingScrollToUserRef.current = true;
            setPromptAnchorActive(true);
            setPromptScrollRevision((revision) => revision + 1);
          }
          setMessages((prev) => reconcileDeliveredUserEntry(prev, delivered, ownsEcho ? pending : null));
        } else if (completed) {
          const notices = Array.isArray(event.transcriptNotices) ? event.transcriptNotices as TranscriptNotice[] : undefined;
          const delivered = typeof withTranscriptNotices === "function" ? withTranscriptNotices(normalizeToolCalls(completed), notices) : normalizeToolCalls(completed);
          const run = assistantRunIdentityRef.current;
          if (delivered.role === "assistant" && typeof event.entryId === "string"
            && run && run.sessionId === sessionIdRef.current && run.runId === promptRunIdRef.current
            && run.leafId === activeLeafIdRef.current) {
            bindLiveAssistantMessage(delivered, { ...run, entryId: event.entryId });
          }
          if (!messagesRef.current.includes(delivered)) messagesRef.current = [...messagesRef.current, delivered];
          setMessages((prev) => prev.includes(delivered) ? prev : [...prev, delivered]);
          if (completed.role === "toolResult") {
            setActiveToolResults((prev) => {
              if (!prev.has(completed.toolCallId)) return prev;
              const next = new Map(prev);
              next.delete(completed.toolCallId);
              return next;
            });
          }
        }
        dispatch({ type: "end" });
        // A terminal answer is already available. Only real tool/start events
        // can announce the next phase; message completion is not a new request.
        if (agentRunningRef.current) setAgentPhase(completed?.role === "assistant" ? null : { kind: "waiting_model" });
        break;
      }
      case "tool_execution_start": {
        // A call a tool made itself (a codemode script's) belongs to its
        // parent's card; listed here it would show as a top-level running tool,
        // and a call cut off by its script can end after the parent did.
        if (isNestedToolExecutionEvent(event)) break;
        const id = event.toolCallId as string;
        const name = event.toolName as string;
        setAgentPhase((prev) => {
          const tools = prev?.kind === "running_tools" ? [...prev.tools] : [];
          if (!tools.some((t) => t.id === id)) tools.push({ id, name });
          return { kind: "running_tools", tools };
        });
        break;
      }
      case "tool_execution_update": {
        if (isNestedToolExecutionEvent(event)) break;
        const id = event.toolCallId as string;
        const name = event.toolName as string;
        const partialResult = event.partialResult as Partial<ToolResultMessage> | undefined;
        const content = partialResult?.content;
        // Live output for shells; for codemode, the calls its script has made so far.
        if ((name === "bash" || name === "powershell" || name === CODEMODE_TOOL_NAME) && Array.isArray(content)) {
          setActiveToolResults((prev) => {
            const next = new Map(prev);
            next.set(id, {
              role: "toolResult",
              toolCallId: id,
              toolName: name,
              content,
              isError: partialResult?.isError,
              details: partialResult?.details,
              inProgress: true,
            });
            return next;
          });
        }
        const progress = name === CODEMODE_TOOL_NAME
          ? getCodemodeProgress(event.partialResult)
          : getToolExecutionProgress(event.partialResult);
        setAgentPhase((prev) => {
          const tools = prev?.kind === "running_tools" ? [...prev.tools] : [];
          const existing = tools.find((tool) => tool.id === id);
          const updated = {
            id,
            name: name || existing?.name || "tool",
            progress: progress ?? existing?.progress,
          };
          return {
            kind: "running_tools",
            tools: [...tools.filter((tool) => tool.id !== id), updated],
          };
        });
        break;
      }
      case "tool_execution_end": {
        if (isNestedToolExecutionEvent(event)) break;
        const id = event.toolCallId as string;
        setActiveToolResults((prev) => {
          const next = new Map(prev);
          next.set(id, completeActiveToolResult(prev.get(id), {
            toolCallId: id,
            toolName: event.toolName as string | undefined,
            isError: event.isError as boolean | undefined,
          }));
          return next;
        });
        setAgentPhase((prev) => {
          if (prev?.kind !== "running_tools") return prev;
          const tools = prev.tools.filter((t) => t.id !== id);
          if (tools.length === 0) return { kind: "waiting_model" };
          return { kind: "running_tools", tools };
        });
        break;
      }
      case "prompt_inbox_changed": {
        const sid = sessionIdRef.current;
        if (sid) void refreshPromptInbox(sid);
        break;
      }
      case "prompt_delivery": {
        const sid = sessionIdRef.current;
        const requestId = event.requestId;
        if (!sid || typeof requestId !== "string" || !matchingEventAttempt) break;
        const receipt = event.receipt as { status?: string; entryId?: string; clientAttemptId?: string } | undefined;
        if (receipt?.status === "committed" && typeof receipt.entryId === "string") {
          const entryId = receipt.entryId;
          setMessages((prev) => reconcileUserReceipt(prev, requestId, entryId));
        }
        if (typeof receipt?.status === "string") reconcileObservedPromptSubmission(requestId, { status: receipt.status, clientAttemptId: receipt.clientAttemptId }, sid);
        break;
      }
      case "queue_update":
        setQueuedMessages({
          steering: [...((event.steering as string[] | undefined) ?? [])],
          followUp: [...((event.followUp as string[] | undefined) ?? [])],
          ...(Array.isArray(event.deliveryStates) ? { deliveryStates: event.deliveryStates as QueuedMessages["deliveryStates"] } : {}),
          ...(event.requestIds ? { requestIds: event.requestIds as QueuedMessages["requestIds"] } : {}),
          ...(event.queueTokens ? { queueTokens: event.queueTokens as QueuedMessages["queueTokens"] } : {}),
        });
        break;
      case "auto_retry_start":
        setMessages((prev) => markLatestAssistantRetryAttempt(prev));
        setRetryInfo({ attempt: event.attempt as number, maxAttempts: event.maxAttempts as number, errorMessage: event.errorMessage as string | undefined });
        break;
      case "auto_retry_end":
        setRetryInfo(null);
        break;
      case "auto_compaction_start":
      case "compaction_start":
        setIsCompacting(true);
        setCompactError(null);
        setCompactResult(null);
        break;
      case "auto_compaction_end":
      case "compaction_end":
        setIsCompacting(false);
        if (event.errorMessage) {
          setCompactError(event.errorMessage as string);
          setCompactResult(null);
        } else if (!event.aborted) {
          setCompactResult(readCompactResult(event.result, (event.reason as string | undefined) ?? "auto"));
          if (sessionIdRef.current) loadSession(sessionIdRef.current);
        }
        break;
      case "extension_ui_request":
        handleExtensionUiRequest(event as ExtensionUiRequest);
        break;
      case "extension_ui_closed":
        dispatchNotice({ type: "remove", id: event.id as string });
        setExtensionDialogs((queue) => removeExtensionUiRequest(queue, event.id as string));
        setExtensionCustomUis((queue) => removeExtensionUiRequest(queue, event.id as string));
        break;
    }
  }, [addNotice, cancelEventStreamGrace, executionEngine, handleExtensionUiRequest, loadSession, notifyPromptStage, observeNativeTaskStart, reconcileAgentState, recordNativeTaskTiming, rememberConsumedQueueRequest, scheduleEventStreamClose, scrollToBottom, settleUiStage, syncLiveModel]);
  handleAgentEventRef.current = handleAgentEvent;

  const handleSend = useCallback(async (message: string, images?: AttachedImage[], recovery?: ComposerFileRecovery) => {
    const trimmedMessage = message.trim();
    if (!trimmedMessage && !images?.length) return;
    const restoreOriginal = () => recovery
      ? restoreSubmission(recovery.text, images, composerDraftKey, recovery.files)
      : restoreSubmission(message, images, composerDraftKey);
    if (agentRunningRef.current || bashRunningRef.current) {
      restoreOriginal();
      return;
    }
    const isSlashCommandPrompt = !images?.length && trimmedMessage.startsWith("/");

    const isBashCommand = !images?.length && trimmedMessage.startsWith("!");
    if (isBashCommand) {
      const isExcluded = trimmedMessage.startsWith("!!");
      const bashCmd = (isExcluded ? trimmedMessage.slice(2) : trimmedMessage.slice(1)).trim();
      if (!bashCmd) {
        restoreOriginal();
        return;
      }
      await executeBashRef.current?.(bashCmd, isExcluded);
      return;
    }

    const sourceDraftKey = isNew ? newSessionDraftKey : null;
    if (sourceDraftKey && newSessionCwd) {
      onSessionSubmissionChange?.(sourceDraftKey, pendingSessionInfo(sourceDraftKey, newSessionCwd, sourceDraftKey, message));
    }
    if (sessionIdRef.current) bumpSessionEpoch(sessionIdRef.current);
    const promptRunId = promptRunIdRef.current + 1;
    cancelEventStreamGrace();
    rpcPromptPendingRef.current = true;

    const imageBlocks = images?.map((img) => ({ type: "image" as const, source: { type: "base64" as const, media_type: img.mimeType, data: img.data } }));
    const userMsg: AgentMessage = {
      role: "user",
      content: imageBlocks?.length
        ? [...(message.trim() ? [{ type: "text" as const, text: message }] : []), ...imageBlocks]
        : message,
      timestamp: Date.now(),
    };
    optimisticUserMessageRef.current = { sessionId: sessionIdRef.current, message: userMsg, precedingEntryIds: entryIdsRef.current };
    let registeredRequestId: string | undefined;
    const onPromptRegistered = ({ requestId, clientAttemptId }: { requestId: string; clientAttemptId?: string }) => {
      registeredRequestId = requestId;
      const pending = optimisticUserMessageRef.current;
      if (pending?.message === userMsg) {
        pending.requestId = requestId;
        pending.clientAttemptId = clientAttemptId;
        bindUserMessageIdentity(userMsg, { requestId });
      }
    };
    setMessages((prev) => [...prev, userMsg]);
    promptRunIdRef.current = promptRunId;
    assistantRunIdentityRef.current = assistantRunIdentityFor(sessionIdRef.current, dataRef.current, activeLeafIdRef.current, promptRunId);
    agentRunningRef.current = true;
    setAgentRunning(true);
    setAgentPhase(isSlashCommandPrompt ? { kind: "running_command" } : { kind: "waiting_model" });
    dispatch({ type: "start" });
    pendingScrollToUserRef.current = true;
    setPromptAnchorActive(true);
    setPromptScrollRevision((revision) => revision + 1);

    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    let sentSessionId: string | null = null;
    let promptRequestStarted = false;
    const preparation = new AbortController();
    preparationRef.current = preparation;
    stopRequestedRef.current = false;
    setStopRequested(false);
    const prepare = <T,>(operation: Promise<T>) => waitForPromptPreparation(operation, preparation.signal);
    const onPriorAdmission = (status: string) => {
      // A staging readback can reveal an earlier admission for this exact ID.
      // It is no longer safe to treat the request as definitely unsent.
      preparationRef.current = null;
      promptRequestStarted = true;
      if (preparation.signal.aborted && sentSessionId && !stopInFlightRef.current
          && ["pending", "accepted", "unconfirmed", "unknown", "committed"].includes(status)) {
        const operation = sendAgentCommand<void>(sentSessionId, { type: "abort" }).catch((error) => {
          stopRequestedRef.current = false;
          setStopRequested(false);
          addNotice({ type: "error", message: "停止请求未确认，请重试。", error });
        });
        stopInFlightRef.current = operation;
        void operation.finally(() => { if (stopInFlightRef.current === operation) stopInFlightRef.current = null; });
      }
    };

    try {
      if (isNew && newSessionCwd) {
        const selectedModel = newSessionModelOverrideRef.current;
        const existingSid = sessionIdRef.current ?? await prepare(ensuringNewSessionRef.current ?? Promise.resolve(null));
        const sid = existingSid ?? await prepare(ensureNewSession());

        if (!sid) throw new Error("Unable to create a session for the prompt");
        sentSessionId = sid;
        assistantRunIdentityRef.current = assistantRunIdentityFor(sid, dataRef.current, activeLeafIdRef.current, promptRunId);
        if (optimisticUserMessageRef.current?.message === userMsg) optimisticUserMessageRef.current.sessionId = sid;
        if (sourceDraftKey) onSessionSubmissionChange?.(sourceDraftKey, pendingSessionInfo(sourceDraftKey, newSessionCwd, sid, message));

        if (executionEngine === "codex") {
          let settings;
          do {
            settings = pendingNewSessionSettingsPromiseRef.current;
            if (settings) await prepare(settings);
          } while (settings !== pendingNewSessionSettingsPromiseRef.current);
        }

        if (selectedModel && executionEngine !== "codex") {
          setPendingModel(selectedModel);
          if (existingSid) {
            await prepare(sendAgentCommand(sid, { type: "set_model", provider: selectedModel.provider, modelId: selectedModel.modelId }));
          }
        }
        maintainEventsConnected(sid);
        bumpSessionEpoch(sid);
        const result = await sendAgentCommand<{ stopped?: boolean } | null>(sid, {
          type: "prompt",
          message,
          ...(piImages?.length ? { images: piImages } : {}),
        }, { sessionRecovery:{cwd:newSessionCwd,executionEngine}, composerRecovery: recovery, onPromptRegistered, onPriorAdmission, beforeDispatch: async () => {
          preparation.signal.throwIfAborted();
          const input = opts.chatInputRef?.current;
          if (!sourceDraftKey || !input || !await input.migrateDraft(sourceDraftKey, sid)) {
            addNotice({type:"warning",message:"会话草稿迁移尚未确认；原始提交已保留，未发送。请勿重复发送。"});throw new Error("会话草稿迁移尚未确认；原始提交已保留，未发送。请勿重复发送。");
          }
          // The move is atomic but cannot be cancelled halfway through. Wait
          // for it to settle, then fence a Stop before admitting the prompt.
          preparation.signal.throwIfAborted();
          // Durable outbox and atomic draft ownership precede navigation and POST.
          promoteNewSession(0, message);
        }, onDispatch: () => {
          preparation.signal.throwIfAborted();
          preparationRef.current = null;
          promptRequestStarted = true;
        } });
        promoteNewSession(1, message);
        if (result?.stopped) await reconcileAgentState(sid);
      } else if (session) {
        sentSessionId = session.id;
        assistantRunIdentityRef.current = assistantRunIdentityFor(session.id, dataRef.current, activeLeafIdRef.current, promptRunId);
        maintainEventsConnected(session.id);
        bumpSessionEpoch(session.id);
        const result = await sendAgentCommand<{ stopped?: boolean } | null>(session.id, {
          type: "prompt",
          message,
          ...(piImages?.length ? { images: piImages } : {}),
        }, { composerRecovery: recovery, onPromptRegistered, onPriorAdmission, onDispatch: () => {
          preparation.signal.throwIfAborted();
          preparationRef.current = null;
          promptRequestStarted = true;
        } });
        if (result?.stopped) await reconcileAgentState(session.id);
      } else {
        throw new Error("No active session for the prompt");
      }
      if (isSlashCommandPrompt && sentSessionId) {
        void waitForPromptSettlement(sentSessionId, promptRunId);
      }
    } catch (e) {
      const cancelledBeforeDispatch = preparation.signal.aborted && !promptRequestStarted;
      if (!cancelledBeforeDispatch) console.error("Failed to send message:", e);
      if (e instanceof AgentCommandError && e.code === "prompt_cancelled_unstored") {
        const retained = registeredRequestId && sentSessionId && getPendingPromptSubmissions().some(row => row.sessionId === sentSessionId && row.requestId === registeredRequestId);
        if (retained) {
          const target = (promptRequestStarted ? sentSessionId : sourceDraftKey) ?? composerDraftKey;
          if (!sessionHookMountedRef.current && !newSessionPromotedRef.current && target === newSessionDraftKey && target) {
            restoreDraftSubmission(resolveComposerDraftKey(target) ?? target, recovery?.text ?? message, images, recovery?.files);
          } else {
            restoreSubmission(recovery?.text ?? message, images, target, recovery?.files);
          }
        }
        rpcPromptPendingRef.current = false;
        setMessages((prev) => prev.filter((item) => item !== userMsg));
        if (optimisticUserMessageRef.current?.message === userMsg) optimisticUserMessageRef.current = null;
        addNotice({ type: "warning", message: e.message });
        if (sentSessionId) void reconcileAgentState(sentSessionId);
        return;
      }
      if (e instanceof AgentCommandError && e.code === "prompt_recalled") {
        rpcPromptPendingRef.current = false;
        setMessages((prev) => prev.filter((item) => item !== userMsg));
        if (optimisticUserMessageRef.current?.message === userMsg) optimisticUserMessageRef.current = null;
        addNotice({ type: "info", message: e.message });
        if (sentSessionId) void reconcileAgentState(sentSessionId);
        return;
      }
      const definitivelyRejected = !promptRequestStarted || isPromptRejectedError(e);
      // A transport/proxy failure after dispatch is ambiguous: the server may
      // have accepted the prompt before the response was lost. Keep SSE alive
      // until server state confirms the run is idle.
      if (!definitivelyRejected && sentSessionId) {
        // Unknown delivery must stay visible, not look like a successful send
        // followed by silence. Keep the original and reconcile read-only.
        addNotice({ type: "warning", message: "发送结果待确认，原消息已保留，未重复发送。请查看待确认消息。", error: e });
        void waitForPromptSettlement(sentSessionId, promptRunId);
        return;
      }
      if (cancelledBeforeDispatch) {
        if (registeredRequestId) {
          // The client already retained this exact original. Do not create a
          // second server submission or release it while draft ownership settles.
          rpcPromptPendingRef.current = false;
          agentRunningRef.current = false;
          setAgentRunning(false);
          stopRequestedRef.current = false;
          setStopRequested(false);
          setAgentPhase(null);
          dispatch({ type: "end" });
          if (isNew) promoteNewSession(0, message);
          const retained = sentSessionId && getPendingPromptSubmissions().find(row => row.sessionId === sentSessionId && row.requestId === registeredRequestId);
          const confirmed = retained && sentSessionId && (retained.status === "staged" || await confirmPromptRecoveryStored(sentSessionId, registeredRequestId));
          if (!confirmed) {
            addNotice({ type: "warning", message: "已停止发送，原文状态尚未确认；请先核对，勿重复发送。" });
          } else if (retained.composerRecoveryMemoryOnly || (retained.status === "staged" && retained.composerRecovery)) {
            addNotice({ type: "warning", message: "已停止发送，原文已保留；附件卡片仅在当前页面，关闭或刷新前请先核对。" });
          } else {
            addNotice({ type: "info", message: "已停止发送，原文已保留；请在已保留消息中核对。" });
          }
          closeEvents();
          return;
        }
        if (isPromptRejectedError(e)) {
          // Neither local retention nor server staging was confirmed. The
          // prompt was not dispatched, so restore the submitted input instead
          // of claiming a backup or creating a second server-side original.
          if (sourceDraftKey) onSessionSubmissionChange?.(sourceDraftKey, null);
          setMessages((prev) => prev.filter((item) => item !== userMsg));
          optimisticUserMessageRef.current = null;
          restoreOriginal();
          rpcPromptPendingRef.current = false;
          agentRunningRef.current = false;
          setAgentRunning(false);
          stopRequestedRef.current = false;
          setStopRequested(false);
          setAgentPhase(null);
          dispatch({ type: "end" });
          addNotice({ type: "warning", message: "已停止发送，内容已退回输入框；备份未确认。" });
          closeEvents();
          return;
        }
        // Stop cancels execution, not the submitted message. Finish only session
        // creation and retain it natively; never reconnect or replay the prompt.
        try {
          const sid = sentSessionId ?? sessionIdRef.current ?? await ensuringNewSessionRef.current;
          if (!sid) throw new Error("尚未建立会话，消息已退回输入框。");
          await sendAgentCommand(sid, {
            type: "retain_stopped_prompt", requestId: crypto.randomUUID(), message,
            ...(piImages?.length ? { images: piImages } : {}),
          });
          if (optimisticUserMessageRef.current?.message === userMsg) optimisticUserMessageRef.current = null;
          rpcPromptPendingRef.current = false;
          agentRunningRef.current = false;
          setAgentRunning(false);
          stopRequestedRef.current = false;
          setStopRequested(false);
          setAgentPhase(null);
          dispatch({ type: "end" });
          if (isNew) promoteNewSession(1, message);
          await loadSession(sid);
          closeEvents();
          return;
        } catch (saveError) {
          addNotice({ type: "error", message: `停止后保存消息失败，内容已退回输入框：${saveError instanceof Error ? saveError.message : String(saveError)}` });
        }
      }
      if (sourceDraftKey) onSessionSubmissionChange?.(sourceDraftKey, null);
      rpcPromptPendingRef.current = false;
      setMessages((prev) => {
        const optimisticIndex = prev.lastIndexOf(userMsg);
        return optimisticIndex === -1
          ? prev
          : [...prev.slice(0, optimisticIndex), ...prev.slice(optimisticIndex + 1)];
      });
      if (!cancelledBeforeDispatch) addNotice({ type: "error", message: e instanceof Error ? e.message : String(e), error: e });
      const retainedOriginal = registeredRequestId && sentSessionId
        ? getPendingPromptSubmissions().find(row => row.requestId === registeredRequestId && row.sessionId === sentSessionId) : undefined;
      if (retainedOriginal) {
        if (await restoreRejectedIdentity(retainedOriginal)) releasePromptSubmission(retainedOriginal.requestId, retainedOriginal.sessionId, retainedOriginal.clientAttemptId);
      } else if (!registeredRequestId) restoreOriginal();
      else addNotice({ type: "warning", message: "原始提交状态尚未核实，未重复恢复或发送。" });
      optimisticUserMessageRef.current = null;
      // Rejection only describes this submission. Another tab or an event we
      // missed may still have a real run active for the same session, so keep
      // its SSE connection until server state says the wrapper is idle.
      if (sentSessionId && !cancelledBeforeDispatch) {
        void reconcileAgentState(sentSessionId);
        return;
      }
      agentRunningRef.current = false;
      closeEvents();
      setAgentRunning(false);
      setAgentPhase(null);
      dispatch({ type: "end" });
    } finally {
      if (preparationRef.current === preparation) preparationRef.current = null;
    }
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
        console.error("Failed to abort:", e);
        addNotice({ type: "error", message: "停止请求未确认，请重试。" });
      }
    })();
    stopInFlightRef.current = operation;
    try { await operation; }
    finally { if (stopInFlightRef.current === operation) stopInFlightRef.current = null; }
  }, [addNotice]);

  const handleFork = useCallback(async (entryId: string) => {
    if (bashRunningRef.current || forkInFlightRef.current) return;
    const sid = sessionIdRef.current;
    if (!sid) return;
    forkInFlightRef.current = true;
    setForkingEntryId(entryId);
    const clientRequestId = crypto.randomUUID();
    try {
      const result = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string }>(sid, {
        type: "fork",
        entryId,
        requestId: clientRequestId,
      });
      const { cancelled, newSessionId } = result ?? {};
      if (!cancelled && newSessionId) {
        if (sessionIdRef.current === sid) {
          onSessionForked?.(newSessionId);
        }
      }
    } catch (e) {
      console.error("Fork failed:", e);
      addNotice({ type: "error", message: e instanceof Error ? e.message : String(e), error: e });
    } finally {
      forkInFlightRef.current = false;
      setForkingEntryId(null);
    }
  }, [addNotice, onSessionForked]);

  const handleNavigate = useCallback(async (entryId: string): Promise<boolean> => {
    if (bashRunningRef.current) return false;
    const sid = sessionIdRef.current;
    if (!sid) return false;
    assistantRunIdentityRef.current = null;
    bumpSessionEpoch(sid);
    try {
      const result = await sendAgentCommand<{ cancelled?: boolean }>(sid, {
        type: "navigate_tree",
        targetId: entryId,
      });
      if (result?.cancelled || sessionIdRef.current !== sid) return false;
      await loadSession(sid);
      return sessionIdRef.current === sid;
    } catch (e) {
      console.error("Failed to navigate:", e);
      return false;
    }
  }, [loadSession]);

  const handleLeafChange = useCallback(async (leafId: string | null) => {
    // pi refuses navigate_tree mid-run: it moves the one leaf the running agent
    // appends to. Switching only the view would render the live run under
    // another branch, so the switch waits for the run like the server does.
    if (bashRunningRef.current || agentRunningRef.current || isCompacting) return;
    assistantRunIdentityRef.current = null;
    setActiveLeafId(leafId);
    const sid = sessionIdRef.current;
    if (!sid) return;
    bumpSessionEpoch(sid);
    await loadContext(sid, leafId);
    if (leafId) {
      sendAgentCommand(sid, { type: "navigate_tree", targetId: leafId }).catch(() => {});
    }
  }, [isCompacting, loadContext]);

  const handleModelChange = useCallback(async (provider: string, modelId: string) => {
    if (isNew) {
      const selectedModel = { provider, modelId };
      newSessionModelOverrideRef.current = selectedModel;
      setNewSessionModel(selectedModel);
      setPendingModel(selectedModel);
      const supported = modelThinkingLevels[`${provider}:${modelId}`];
      if (thinkingLevelOverrideRef.current !== null) {
        const effective = clampModelThinkingLevel(thinkingLevelOverrideRef.current, supported);
        thinkingLevelOverrideRef.current = effective;
        setNewSessionThinkingLevel(effective);
      }
      if (thinkingLevelOverrideRef.current === null) {
        const pinned = thinkingLevelPinsRef.current[`${provider}/${modelId}`];
        const nextThinking = clampModelThinkingLevel(asConcreteThinkingLevel(pinned) ?? defaultThinkingLevelRef.current, supported);
        setNewSessionDefaultThinkingLevel(nextThinking);
      }
      const chosenThinking = thinkingLevelOverrideRef.current ?? clampModelThinkingLevel(
        asConcreteThinkingLevel(thinkingLevelPinsRef.current[`${provider}/${modelId}`]) ?? defaultThinkingLevelRef.current,
        supported,
      );
      setNewSessionModelPreference(executionEngine, { ...selectedModel, thinkingLevel: chosenThinking });
      try {
        if (executionEngine === "codex") {
          await updateNewCodexSettings({ type: "set_model", provider, modelId });
        } else {
          const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
          if (sid) await sendAgentCommand(sid, { type: "set_model", provider, modelId });
        }
      } catch (e) {
        console.error("Failed to set model:", e);
        addNotice({ type: "error", message: `切换模型未确认，输入已保留：${e instanceof Error ? e.message : String(e)}`, error: e });
      }
      return;
    }
    const sid = sessionIdRef.current;
    if (!sid || modelSwitchPendingRef.current) return;
    const target = { sid, provider, modelId };
    const previousOverride = currentModelOverrideRef.current;
    const switchGen = ++modelSwitchGenerationRef.current;
    const settingsEventRevision = settingsEventRevisionRef.current;
    if (executionEngine === "codex") agentStateRevisionRef.current++;
    modelSwitchPendingRef.current = true;
    setCurrentModelOverride(target);
    setModelSwitching(true);
    try {
      const selected = await sendAgentCommand<{ provider: string; id: string }>(sid, { type: "set_model", provider, modelId });
      if (executionEngine === "codex") agentStateRevisionRef.current++;
      if (sessionHookMountedRef.current && sessionIdRef.current === sid && switchGen >= modelSwitchGenerationRef.current
          && settingsEventRevisionRef.current === settingsEventRevision) {
        setLiveModel({ provider: selected.provider, modelId: selected.id });
      }
      // Pi persists model_change synchronously. Reload the canonical session so
      // the model, thinking level, and active leaf all advance together.
      modelSwitchPendingRef.current = false;
      await loadSession(sid);
      if (sessionHookMountedRef.current && sessionIdRef.current === sid && switchGen >= modelSwitchGenerationRef.current) {
        setCurrentModelOverride(null);
      }
    } catch (e) {
      console.error("Failed to set model:", e);
      if (executionEngine === "codex") agentStateRevisionRef.current++;
      modelSwitchPendingRef.current = false;
      if (sessionHookMountedRef.current && sessionIdRef.current === sid && switchGen >= modelSwitchGenerationRef.current) {
        setCurrentModelOverride(null);
      }
      addNotice({
        type: "error",
        message: `切换模型失败：${e instanceof Error ? e.message : String(e)}`,
        error: e,
      });
      // A failed response can still follow a server-side write (for example, a
      // dropped connection), so let the session file settle the displayed model.
      await loadSession(sid, false, true);
    } finally {
      if (switchGen >= modelSwitchGenerationRef.current) {
        modelSwitchPendingRef.current = false;
        setModelSwitching(false);
      }
    }
  }, [addNotice, currentModelOverride, executionEngine, isNew, loadSession, modelThinkingLevels, setNewSessionModel, updateNewCodexSettings]);

  const handleCompact = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid || isCompacting) return;
    if (sessionIdRef.current) bumpSessionEpoch(sessionIdRef.current);
    setIsCompacting(true);
    setCompactError(null);
    setCompactResult(null);
    try {
      const result = await sendAgentCommand<CompactCommandResult>(sid, { type: "compact" });
      setCompactResult(readCompactResult(result, "manual"));
      await loadSession(sid, true);
    } catch (e) {
      setCompactError(e instanceof Error ? e.message : String(e));
      setCompactResult(null);
    } finally {
      setIsCompacting(false);
    }
  }, [isCompacting, loadSession]);

  const loadModels = useCallback(async (signal?: AbortSignal) => {
    const modelCwd = newSessionCwd ?? session?.cwd ?? "";
    const modelQuery = new URLSearchParams(modelCwd ? { cwd: modelCwd } : {});
    modelQuery.set("engine", executionEngine);
    if (connectionId && connectionId !== "legacy") modelQuery.set("connectionId", connectionId);
    if (session?.id) modelQuery.set("sessionId", session.id);
    const modelsUrl = `/api/models?${modelQuery}`;
    let d: ModelsResponse;
    try {
      const timeoutSignal = AbortSignal.timeout(12_000);
      const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      const res = await fetch(modelsUrl, { signal: requestSignal });
      if (!res.ok) {
        let detail = "";
        try {
          const body: unknown = await res.json();
          if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
            detail = body.error;
          }
        } catch (e) {
          if (e instanceof DOMException && e.name === "AbortError") throw e;
          // Non-JSON error responses fall back to the HTTP status.
        }
        const nonRetryable = res.status === 400 || res.status === 403 || res.status === 404;
        throw Object.assign(new Error(detail || `暂时无法获取模型（HTTP ${res.status}），请稍后重试。`), { nonRetryable });
      }
      d = await res.json() as ModelsResponse;
      signal?.throwIfAborted();
      // Older servers returned an empty failure catalog with HTTP 200.
      // Do not erase usable models or treat that response as recovery.
      if (d.modelError && !(d.modelList?.length || Object.keys(d.models ?? {}).length)) {
        throw new Error(d.modelError);
      }
    } catch (e) {
      if (!signal && !(e instanceof DOMException && e.name === "AbortError")) {
        setModelError("暂时无法获取模型，请稍后重试。");
      }
      throw e;
    }
    setModelNames(d.models);
    setModelError(d.modelError ?? null);
    setModelScopeWarnings(d.modelScopeWarnings ?? []);
    setModelThinkingLevels(d.thinkingLevels ?? {});
    setModelThinkingLevelMaps(d.thinkingLevelMaps ?? {});
    const nextModelList = d.modelList ?? [];
    setModelList(nextModelList);
    const displayDefaultModel = d.defaultModel
      ? nextModelList.find((m) => m.id === d.defaultModel?.modelId && m.provider === d.defaultModel?.provider)
      : undefined;
    setNewSessionDefaultModel(displayDefaultModel
      ? { provider: displayDefaultModel.provider, modelId: displayDefaultModel.id }
      : null);
    thinkingLevelPinsRef.current = d.thinkingLevelPins ?? {};
    defaultThinkingLevelRef.current = asConcreteThinkingLevel(d.defaultThinkingLevel);
    if (isNew && !sessionIdRef.current) {
      const preferred = getNewSessionModelPreference(executionEngine, nextModelList, d.thinkingLevels ?? {});
      if (preferred && !newSessionModelOverrideRef.current) {
        const selected = { provider: preferred.provider, modelId: preferred.modelId };
        newSessionModelOverrideRef.current = selected;
        setNewSessionModel(selected);
        if (thinkingLevelOverrideRef.current === null && preferred.thinkingLevel !== null) {
          thinkingLevelOverrideRef.current = preferred.thinkingLevel;
          setNewSessionThinkingLevel(preferred.thinkingLevel);
        }
      }
      // The first listed model is not necessarily the runtime's automatic choice.
      // An `enabledModels` pattern may pin a thinking level (`anthropic/*:high`).
      // Like pi, apply it to the model a new session starts with.
      const initialModel = newSessionModelOverrideRef.current ?? (displayDefaultModel
        ? { provider: displayDefaultModel.provider, modelId: displayDefaultModel.id } : null);
      const pinned = initialModel && d.thinkingLevelPins?.[`${initialModel.provider}/${initialModel.modelId}`];
      if (thinkingLevelOverrideRef.current === null) {
        const nextDefaultThinking = asConcreteThinkingLevel(pinned) ?? defaultThinkingLevelRef.current;
        setNewSessionDefaultThinkingLevel(nextDefaultThinking);
      }
    }
    modelCatalogReadyRef.current = true;
    modelCatalogScopeRef.current = modelCatalogScope;
  }, [executionEngine, connectionId, isNew, newSessionCwd, session?.cwd, session?.id, modelCatalogScope]);

  const handleBuiltinSlashCommand = useCallback(async (text: string): Promise<BuiltinSlashCommandResult> => {
    if (!text.startsWith("/")) return { handled: false };
    const match = text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
    if (!match) return { handled: false };

    const [, commandName, rawArgs = ""] = match;
    const args = rawArgs.trim();
    // Retired Codex statistics must not create a session or request metadata.
    if (commandName === "session" && (executionEngine === "codex" || sessionIdRef.current?.startsWith("codex:"))) {
      const message = "Codex 统计已停用，请使用官方账号统计";
      addNotice({ type: "info", message });
      return { handled: true, message };
    }
    const sid = sessionIdRef.current ?? await ensureNewSession();
    const complete = (result: BuiltinSlashCommandResult): BuiltinSlashCommandResult => {
      if (!result.handled) return result;
      if (result.error) {
        addNotice({ type: "error", message: result.error });
      } else if (!result.action) {
        // A command that opens a panel says nothing: the panel is the answer.
        addNotice({ type: "success", message: result.message ?? "操作已完成" });
      }
      return result;
    };

    try {
      switch (commandName) {
        case "compact": {
          if (!sid || isCompacting) return complete({ handled: true, error: "No active session to compact" });
          setIsCompacting(true);
          setCompactError(null);
          setCompactResult(null);
          const result = await sendAgentCommand<CompactCommandResult>(sid, {
            type: "compact",
            ...(args ? { customInstructions: args } : {}),
          });
          setCompactResult(readCompactResult(result, "manual"));
          if (await loadSession(sid, true)) promoteNewSession();
          return complete({ handled: true, message: "Compacted context" });
        }

        case "auto-compact": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          // Read the live wrapper (this POST starts it if idle) so the toggle
          // follows settings.json, not the React default of `true`.
          const liveState = await sendAgentCommand<AgentStateResponse>(sid, { type: "get_state" });
          const nextEnabled = !(liveState?.autoCompactionEnabled ?? true);
          await sendAgentCommand(sid, {
            type: "set_auto_compaction",
            enabled: nextEnabled,
          });
          setAutoCompactionEnabled(nextEnabled);
          return complete({
            handled: true,
            message: nextEnabled
              ? "Auto-compaction enabled"
              : "Auto-compaction disabled",
          });
        }

        case "reload": {
          if (!sid) return complete({ handled: true, error: "No active session to reload" });
          await sendAgentCommand(sid, { type: "reload" });
          await Promise.all([
            loadSession(sid, false, true),
            loadTools(sid),
            loadSlashCommands(),
            loadModels(),
          ]);
          return complete({ handled: true, message: "Reloaded session resources" });
        }

        case "name": {
          if (!sid) return complete({ handled: true, error: "No active session to name" });
          if (!args) return complete({ handled: true, error: "Usage: /name <name>" });
          await sendAgentCommand(sid, { type: "set_session_name", name: args });
          if (await loadSession(sid)) promoteNewSession();
          return complete({ handled: true, message: `Session renamed to ${args}` });
        }

        case "session": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          const stats = await sendAgentCommand<SessionStatsInfo>(sid, { type: "get_session_stats" });
          if (stats) {
            setSessionStatsOverride(stats);
          }
          onSessionStatsPanelOpen?.();
          return complete({ handled: true, action: "openSessionStats" });
        }

        case "mcp": {
          // Only a bare /mcp, and only when pi's built-in MCP extension owns it or
          // nothing does (lib/mcp-command.ts): another extension's /mcp is sent as
          // before, and so is every subcommand, since `/mcp login`, `logout` and
          // `reconnect` act on this session's own connections. Returning before
          // onSend leaves no "/mcp" bubble and no sidebar row for a new chat; a
          // streaming run is not touched.
          if (args || !onOpenSettings) return { handled: false };
          const commands = await slashCommandsForMcp();
          if (!commands || !bareMcpOpensSettings(commands)) return { handled: false };
          onOpenSettings("mcp");
          return complete({ handled: true, action: "openSettings" });
        }

        case "copy": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          const data = await sendAgentCommand<LastAssistantTextResponse>(sid, { type: "get_last_assistant_text" });
          const textToCopy = data?.text ?? "";
          if (!textToCopy) return complete({ handled: true, error: "No assistant message to copy" });
          await navigator.clipboard.writeText(textToCopy);
          return complete({ handled: true, message: "Copied last assistant message" });
        }

        case "clone": {
          if (!sid) return complete({ handled: true, error: "No active session to clone" });
          if (agentRunningRef.current || bashRunningRef.current) {
            return complete({ handled: true, error: "Cannot clone while the session is running" });
          }
          const appended = typeof appendedLeafRef !== "undefined" ? appendedLeafRef.current : null;
          const appendedLeafId = appended && appended.base === activeLeafId && entryIdsRef.current.at(-1) === appended.lastEntryId
            ? appended.leafId
            : null;
          const result = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string }>(sid, {
            type: "clone",
            leafId: activeLeafId && appendedLeafId ? appendedLeafId : (appendedLeafId ?? activeLeafId),
          });
          if (result?.cancelled || !result?.newSessionId) {
            return complete({ handled: true, error: "Cannot clone an empty or unsaved session" });
          }
          const completed = complete({ handled: true, message: "Cloned current session branch" });
          onSessionForked?.(result.newSessionId);
          return completed;
        }

        default:
          return { handled: false };
      }
    } catch (e) {
      return complete({ handled: true, error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (commandName === "compact") setIsCompacting(false);
    }
  }, [activeLeafId, addNotice, ensureNewSession, executionEngine, isCompacting, loadModels, loadSession, loadSlashCommands, loadTools, promoteNewSession, onOpenSettings, onSessionForked, onSessionStatsPanelOpen, slashCommandsForMcp]);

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
      console.error("Failed to submit streaming prompt:", e);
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
        type: "error",
        message: e instanceof Error ? e.message : String(e),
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
  const observePersistedDelivery = useCallback(async (row: PendingPromptSubmission) => {
    // Verify delivery and the local backup before hiding the row, so a verified
    // backup cannot unnecessarily consume the next admission slot.
    const { verified } = await certifyDeliveredPromptCapacity(row);
    if (!verified) return false;
    const latest = getPendingPromptSubmissions().find((item) => item.sessionId === row.sessionId && item.requestId === row.requestId);
    if (!latest || !sameRetainedOriginal(latest, row, true) || !sessionHookMountedRef.current) return false;
    const key = deliveryObservationKey(row.sessionId, row.requestId);
    setPersistedDeliveries((previous) => {
      if (sameRetainedOriginal(previous.get(key), latest, true)) return previous;
      const next = new Map(previous);
      next.set(key, structuredClone(latest));
      if (next.size > 512) next.delete(next.keys().next().value!);
      return next;
    });
    return true;
  }, []);
  const confirmPendingSubmission = useCallback(async (row: PendingPromptSubmission, recoverRecall = true, manualCheck = false) => {
    try {
      const receipt = await readPromptReceipt(row.sessionId, row.requestId);
      const current = getPendingPromptSubmissions().find((item) => item.sessionId === row.sessionId && item.requestId === row.requestId);
      if (!current) return;
      // Pre-attempt backups can use the existing read-only original/content
      // proof. They never gain authority to mutate or replay a receipt.
      if (row.sessionId.startsWith("codex:") && row.clientAttemptId === undefined) {
        const verified = current.clientAttemptId === undefined && receipt.clientAttemptId === undefined
          && receipt.persistedUserConfirmed === true && await observePersistedDelivery(row);
        if (manualCheck) addNotice(verified
          ? { type: "info", message: "历史会话中匹配到相同原文，原件仍保留。" }
          : { type: "warning", message: "消息身份尚未确认；原文已保留，本次未重新发送。" });
        return;
      }
      if (row.sessionId.startsWith("codex:") && (!row.clientAttemptId || current.clientAttemptId !== row.clientAttemptId || receipt.clientAttemptId !== row.clientAttemptId)) {
        if (manualCheck) addNotice({ type: "warning", message: "消息身份尚未确认；原文已保留，本次未重新发送。" });
        return;
      }
      // Exact persisted native identity and the immutable original fingerprint
      // outrank an earlier failed/recall status for presentation only.
      if (row.sessionId.startsWith("codex:") && receipt.persistedUserConfirmed === true) {
        const verified = await observePersistedDelivery(row);
        if (manualCheck) addNotice(verified
          ? { type: "info", message: "已确认消息发送到会话。" }
          : { type: "warning", message: "消息身份仍需核对；原文已保留，本次未恢复或重新发送。" });
        return;
      }
      if (current.terminalObserved && !["committed", "cancelled", "handoff"].includes(receipt.status)) {
        if (manualCheck) addNotice({ type: "warning", message: "回执与先前观察不一致，原文和附件仍保留；请核对会话内容，本次未恢复或重新发送。" });
        return;
      }
      if (receipt.status === "staged") {
        // A saved-but-undispatched original is never replayed automatically.
        // Explicit recovery races safely with dispatch under the server lock.
        if (!manualCheck) return;
        const result = await sendAgentCommand<{ status: string }>(row.sessionId, { type: "recall_staged_prompt", requestId: row.requestId, ...(row.clientAttemptId ? { clientAttemptId: row.clientAttemptId } : {}) });
        if (result?.status === "recalled") {
          markPromptSubmissionsRecalled([row.requestId], false, row.sessionId, row.clientAttemptId ? [{ requestId: row.requestId, clientAttemptId: row.clientAttemptId }] : undefined);
          if (row.sessionId === sessionIdRef.current && recoverRecall) {
            const restored = await handleRestoreRecall({ sessionId: row.sessionId, targetDraftKey: row.sessionId,
              entries: [{ requestId: row.requestId, ...(row.clientAttemptId ? { clientAttemptId: row.clientAttemptId } : {}), text: row.message, images: row.images }] });
            if (!restored) addNotice({ type: "warning", message: "消息尚未发送，原文已保留；草稿恢复未确认，请稍后重试。" });
          } else addNotice({ type: "warning", message: "消息尚未发送，原文已保留；请切回对应会话恢复。" });
        } else {
          addNotice({ type: "warning", message: "消息状态已变化，原文仍保留；请再次核对，未重新发送。" });
        }
        return;
      }
      if (receipt.status === "committed") {
        // A receipt observation is not permission to delete the retained original.
        const verified = !row.sessionId.startsWith("codex:") && await observePersistedDelivery(row);
        reconcileObservedPromptSubmission(row.requestId, receipt, row.sessionId);
        if (manualCheck) addNotice({ type: "info", message: verified ? "已确认消息发送到会话，原件仍保留。" : "已观察到提交回执；原文和附件仍保留，请核对会话内容，本次未重新发送。" });
        const skipInitialReload = verified && !manualCheck && row.createdAt < mountTimeRef.current;
        if (!skipInitialReload && sessionHookMountedRef.current && sessionIdRef.current === row.sessionId) {
          maintainEventsConnected(row.sessionId);
          promoteNewSession(1, row.message);
          void loadSession(row.sessionId);
          void reconcileAgentState(row.sessionId);
        }
      } else if (receipt.status === "recalled") {
        if (current.status !== "recalled") markPromptSubmissionsRecalled([row.requestId], false, row.sessionId, row.clientAttemptId ? [{ requestId: row.requestId, clientAttemptId: row.clientAttemptId }] : undefined);
        // Automatic recovery restores the original, then acknowledges only a
        // persisted draft. Repeated receipt reads cannot duplicate the draft.
        if (recoverRecall && sessionIdRef.current === row.sessionId) {
          const restored = await handleRestoreRecall({ sessionId: row.sessionId, targetDraftKey: row.sessionId,
            entries: [{ requestId: row.requestId, ...(row.clientAttemptId ? { clientAttemptId: row.clientAttemptId } : {}), text: row.message, images: row.images }] });
          if (restored && receipt.reason === "runtime_exit" && sessionIdRef.current === row.sessionId) {
            addNotice({ type: "info", message: "运行进程已退出，排队消息原文和附件已恢复到本会话草稿，未重新发送。" });
          } else if (!restored && manualCheck) {
            addNotice({ type: "warning", message: "已确认消息已撤回，但草稿恢复尚未确认；原文仍保留，可稍后重试。" });
          }
        } else if (manualCheck) {
          addNotice({ type: "warning", message: "已确认这条消息已撤回。原文仍保留；请切回对应会话后再恢复，避免跨会话写入草稿。" });
        }
      } else if (receipt.status === "cancelled" || receipt.status === "handoff") {
        // Observe the terminal receipt without deleting, restoring or replaying.
        // Explicit cancellation and persisted-draft ACK retain their command paths.
        reconcileObservedPromptSubmission(row.requestId, receipt, row.sessionId);
        if (manualCheck) addNotice({ type: "info", message: "已读取取消或移交回执；原文副本仍保留待核，本次未恢复或重新发送。" });
      } else if (receipt.status === "unknown") {
        // Absence of a receipt does not establish non-delivery. Preserve the
        // original and surface uncertainty; never dispatch it automatically.
        reconcilePromptSubmission(row.requestId, receipt, row.sessionId);
        if (manualCheck) addNotice({ type: "warning", message: "服务器暂时没有可确认的回执；原文仍保留，本次未重新发送。请检查连接后重试。" });
      } else if (["accepted", "pending", "unconfirmed"].includes(receipt.status)) {
        reconcilePromptSubmission(row.requestId, receipt, row.sessionId);
        if (manualCheck) addNotice({ type: "info", message: "服务器仍将这条消息标记为待确认；原文已保留，本次未重新发送。" });
      } else if (receipt.status === "rejected") {
        if (row.sessionId !== sessionIdRef.current) {
          if (manualCheck) addNotice({ type: "warning", message: "已确认这条消息未发送。为避免跨会话恢复丢失草稿，原文仍保留；请切回对应会话后再恢复。" });
          return;
        }
        // Only the owning session may restore a rejected prompt into its draft.
        if (!await restoreRejectedIdentity(row)) return;
        releasePromptSubmission(row.requestId, row.sessionId, row.clientAttemptId);
        if (isNew && newSessionDraftKey && sessionIdRef.current === row.sessionId) onSessionSubmissionChange?.(newSessionDraftKey, null);
        if (sessionIdRef.current === row.sessionId) addNotice({ type: "error", message: `消息未发送，已退回输入框：${receipt.error ?? "请求被拒绝"}` });
      }
    } catch (error) {
      if (isPromptRejectedError(error) && !row.sessionId.startsWith("codex:")) {
        if (row.sessionId === sessionIdRef.current) {
          if (!await restoreRejectedIdentity(row)) return;
          releasePromptSubmission(row.requestId, row.sessionId, row.clientAttemptId);
          addNotice({ type: "error", message: `消息未被接收，已退回输入框：${error.message}` });
        } else if (manualCheck) {
          addNotice({ type: "warning", message: "暂时无法核对这条其他会话的消息；原文仍保留且未重新发送。请切回原会话处理。" });
        }
      } else if (manualCheck) {
        addNotice({ type: "warning", message: "暂时无法核对这条已保留消息；原文仍保留且未重新发送。请检查连接后重试。" });
      }
    } finally {
      if (sessionHookMountedRef.current) {
        const settledKey = deliveryObservationKey(row.sessionId, row.requestId);
        setInitialCheckSettledKeys((previous) => {
          if (previous.has(settledKey)) return previous;
          const next = new Set(previous);
          next.add(settledKey);
          while (next.size > 512) next.delete(next.values().next().value!);
          return next;
        });
      }
    }
  }, [addNotice, currentPromptSessionId, handleRestoreRecall, loadSession, maintainEventsConnected, promoteNewSession, reconcileAgentState, restoreSubmission, restoreRejectedIdentity, isNew, newSessionDraftKey, onSessionSubmissionChange, observePersistedDelivery]);
  const confirmSavedPromptSubmission = useCallback((row: PendingPromptSubmission) =>
    confirmPendingSubmission(row, row.sessionId === currentPromptSessionId, true),
  [confirmPendingSubmission, currentPromptSessionId]);

  // Metadata/UI callbacks may change each render. Keep the existing recovery
  // clock stable while using the latest owner when a receipt check runs.
  const confirmUncertainSubmission = useEffectEvent((row: PendingPromptSubmission) => confirmPendingSubmission(row, true));
  const pendingCheckSignature = useMemo(
    () => (currentPromptSessionId
      ? pendingSubmissions
        .filter((row) => row.sessionId === currentPromptSessionId)
        .map((row) => `${row.requestId}:${row.status}`)
        .sort()
        .join("|")
      : ""),
    [pendingSubmissions, currentPromptSessionId],
  );
  useEffect(() => {
    if (!currentPromptSessionId || !pendingCheckSignature) return;
    let active = true;
    let checking = false;
    const check = async () => {
      if (!active || checking) return;
      checking = true;
      // Check unconfirmed submissions newest-first in bounded parallel batches without restarting on each delivery.
      try {
        const rows = getPendingPromptSubmissions()
          .filter((row) => row.sessionId === currentPromptSessionId
            && !sameRetainedOriginal(persistedDeliveriesRef.current.get(deliveryObservationKey(row.sessionId, row.requestId)), row, true)
            && !isPromptSubmissionDispatching(row.requestId, row.sessionId))
          .sort((a, b) => b.createdAt - a.createdAt);
        for (let offset = 0; offset < rows.length; offset += 6) {
          if (!active) break;
          await Promise.all(rows.slice(offset, offset + 6).map((row) => confirmUncertainSubmission(row)));
        }
      }
      finally { checking = false; }
    };
    void check();
    const interval = setInterval(() => { if (document.visibilityState === "visible") void check(); }, 8000);
    const onOnline = () => { void check(); };
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => { active = false; clearInterval(interval); window.removeEventListener("online", onOnline); document.removeEventListener("visibilitychange", onVisible); };
  }, [currentPromptSessionId, pendingCheckSignature]);

  // Cross-session receipts must not delay the current session's ordered draft
  // recovery. This independent clock reads at most four receipts per pass.
  const otherReceiptCursorRef = useRef<string | null>(null);
  const hasOtherPendingSubmissions = pendingSubmissions.some((row) => row.sessionId !== currentPromptSessionId);
  const checkOtherPendingSubmissions = useEffectEvent(async () => {
    const rows = getPendingPromptSubmissions()
      .filter((row) => row.sessionId !== sessionIdRef.current
        && !sameRetainedOriginal(persistedDeliveries.get(deliveryObservationKey(row.sessionId, row.requestId)), row, true))
      .sort((a, b) => a.createdAt - b.createdAt);
    if (!rows.length) return;
    const key = (row: PendingPromptSubmission) => JSON.stringify([row.sessionId, row.requestId]);
    const previous = rows.findIndex((row) => key(row) === otherReceiptCursorRef.current);
    const start = previous < 0 ? 0 : (previous + 1) % rows.length;
    const batch = Array.from({ length: Math.min(4, rows.length) }, (_, offset) => rows[(start + offset) % rows.length]);
    otherReceiptCursorRef.current = key(batch[batch.length - 1]);
    await Promise.all(batch.map(async (row) => {
      if (isPromptSubmissionDispatching(row.requestId, row.sessionId)) return;
      try {
        const receipt = await readPromptReceipt(row.sessionId, row.requestId);
        // Exact native proof still requires the immutable original to match.
        // This only changes presentation; it never dispatches or restores.
        if ((row.sessionId.startsWith("codex:") && receipt.persistedUserConfirmed === true)
            || (!row.sessionId.startsWith("codex:") && receipt.status === "committed")) {
          if (!await observePersistedDelivery(row)) reconcileObservedPromptSubmission(row.requestId, receipt, row.sessionId);
        } else {
          reconcileObservedPromptSubmission(row.requestId, receipt, row.sessionId);
        }
      } catch { /* unknown/offline originals remain retained for the next pass */ }
    }));
  });
  useEffect(() => {
    if (!hasOtherPendingSubmissions) return;
    let active = true;
    let checking = false;
    const check = async () => {
      if (!active || checking) return;
      checking = true;
      try { await checkOtherPendingSubmissions(); }
      finally { checking = false; }
    };
    void check();
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    const interval = setInterval(onVisible, 8000);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", onVisible);
    return () => { active = false; clearInterval(interval); window.removeEventListener("online", check); document.removeEventListener("visibilitychange", onVisible); };
  }, [hasOtherPendingSubmissions]);

  // Independent bounded passive ownership checks. Never dispatch or restore drafts.
  const proofCursorRef=useRef(0);
  const checkDurableOwnership=useEffectEvent(async()=>{
    const rows=getPendingPromptSubmissions();if(!rows.length)return;
    const start=proofCursorRef.current%rows.length;
    const batch=Array.from({length:Math.min(4,rows.length)},(_,i)=>rows[(start+i)%rows.length]);
    proofCursorRef.current=(start+batch.length)%rows.length;
    await Promise.all(batch.map(r=>reconcileDurableHandoff(r.sessionId,r.requestId)));
  });
  useEffect(()=>{if(!pendingSubmissions.length)return;let active=true,busy=false;
    const check=async()=>{if(!active||busy)return;busy=true;try{await checkDurableOwnership()}finally{busy=false}};
    void check();const timer=setInterval(()=>{if(document.visibilityState==='visible')void check()},8000);
    return()=>{active=false;clearInterval(timer)};
  },[pendingSubmissions.length]);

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

  const thinkingScope = session?.id ? `session:${session.id}` : isNew
    ? JSON.stringify(["draft", executionEngine, connectionId ?? "legacy", newSessionDraftKey ?? newSessionCwd]) : null;
  // Invalidate both old-session callbacks and older choices within one session.
  const thinkingRequestRef = useRef({ scope: thinkingScope, generation: 0 });
  if (thinkingRequestRef.current.scope !== thinkingScope) {
    thinkingRequestRef.current = { scope: thinkingScope, generation: thinkingRequestRef.current.generation + 1 };
  }
  const thinkingNativeReady = executionEngine !== "codex" || isNew || nativeThinkingSettingsReady(extensionStatuses,session?.id);
  const thinkingNativeReadyRef=useRef(false);
  thinkingNativeReadyRef.current=thinkingNativeReady;
  const handleThinkingLevelChange = useCallback(async (requested: ThinkingLevelOption) => {
    const requestScope = thinkingScope;
    const requestGeneration = ++thinkingRequestRef.current.generation;
    const isCurrentRequest = () => sessionHookMountedRef.current
      && thinkingRequestRef.current.scope === requestScope
      && thinkingRequestRef.current.generation === requestGeneration;
    if(requested!=="auto" && executionEngine==="codex" && !isNew && !thinkingNativeReadyRef.current){
      addNotice({type:"warning",message:"思考深度尚未应用：正在等待此会话的原生实时快照。请在 Codex 桌面打开此会话并等待连接；输入内容不会重发。"});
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
          console.error("Failed to set thinking level:", e);
          addNotice({ type: "error", message: `设置思考深度未确认，输入已保留：${e instanceof Error ? e.message : String(e)}`, error: e });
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
      console.error("Failed to set thinking level:", e);
      setCurrentThinkingOverride(null);
      addNotice({ type: "error", message: `设置思考深度失败：${e instanceof Error ? e.message : String(e)}` });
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
    const sync = (event?: Event) => {
      const enabled = (event as CustomEvent<{ enabled?: unknown }> | undefined)?.detail?.enabled;
      lastThinkingRestoreRef.current = null;
      setThinkingPersistenceEnabled(typeof enabled === "boolean" ? enabled : isEnhancementPluginEnabled("thinking-persistence"));
    };
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === "pi-enh-settings-v1" || event.key === "pi-enh-plugin-thinking-persistence") sync();
    };
    window.addEventListener(THINKING_PERSISTENCE_EVENT, sync);
    window.addEventListener("storage", storage);
    sync();
    return () => { window.removeEventListener(THINKING_PERSISTENCE_EVENT, sync); window.removeEventListener("storage", storage); };
  }, []);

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
    if (decision.level) void handleThinkingLevelChange(decision.level);
  }, [thinkingNativeReady, thinkingPersistenceEnabled, thinkingScope, thinkingModelKey, session?.id,
    data?.sessionId, isNew, newSessionThinkingLevel, modelCatalogScope, modelsLoading, modelSwitching, modelThinkingLevels, displayThinkingLevel, handleThinkingLevelChange]);

  const handleToolPresetChange = useCallback(async (preset: ToolPreset) => {
    const toolNames = getToolNamesForPreset(preset);
    setPreferredToolPreset(preset);
    setToolPresetState(preset);
    const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
    if (!sid) {
      sessionToolsPinnedRef.current = toolNames !== undefined;
      return;
    }
    try {
      // Omitting toolNames retracts the session's pin so it follows the configured
      // defaults again; the server rebuilds the session to resolve them.
      const result = await sendAgentCommand<{ sessionId?: string; recreated?: boolean }>(sid, {
        type: "set_tools",
        ...(toolNames !== undefined ? { toolNames } : {}),
      });
      sessionToolsPinnedRef.current = toolNames !== undefined;
      const activeSessionId = result?.sessionId ?? sid;
      if (activeSessionId !== sid || result?.recreated) {
        cancelEventStreamGrace();
        closeEvents();
        // The old wrapper cancels its pending extension UI only after its stream has
        // closed, so those close events never arrive; drop the requests here instead
        // of leaving them queued in front of the new wrapper's.
        setExtensionDialogs([]);
        setExtensionCustomUis([]);
        sessionIdRef.current = activeSessionId;
        assistantRunIdentityRef.current = null;
        if (result?.recreated && sessionPropIdRef.current === activeSessionId) {
          maintainEventsConnected(activeSessionId);
        }
      }
      clearSlashCommands();
      setExtensionStatuses([]);
      setExtensionWidgets([]);
      const settingsRevision = settingsEventRevisionRef.current;
      const [state] = await Promise.all([
        sendAgentCommand<AgentStateResponse>(activeSessionId, { type: "get_state" }),
        loadTools(activeSessionId),
      ]);
      if (sessionHookMountedRef.current && sessionIdRef.current === activeSessionId && settingsEventRevisionRef.current === settingsRevision) {
        syncLiveModel(state);
      }
    } catch (e) {
      console.error("Failed to set tools:", e);
    }
  }, [cancelEventStreamGrace, clearSlashCommands, closeEvents, loadTools, maintainEventsConnected, setToolPresetState, syncLiveModel]);

  const scrollToMessage = useCallback((element: HTMLElement, viewportOffset = 16) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (liveFollowFrameRef.current !== null) {
      cancelAnimationFrame(liveFollowFrameRef.current);
      liveFollowFrameRef.current = null;
    }
    initialScrollDoneRef.current = true;
    pendingScrollToUserRef.current = false;
    isNearBottomRef.current = false;
    setPromptAnchorActive(false);
    container.scrollTo({
      top: element.getBoundingClientRect().top
        - container.getBoundingClientRect().top
        + container.scrollTop
        - viewportOffset,
      behavior: "instant",
    });
    previousScrollTopRef.current = container.scrollTop;
  }, []);

  const scrollUserMsgToTop = useCallback(() => {
    const container = scrollContainerRef.current;
    const el = lastUserMsgRef.current;
    if (!container || !el) return;
    const elAbsTop = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const targetTop = Math.min(Math.max(0, elAbsTop - 16), maxScrollTop);

    if (liveFollowFrameRef.current !== null) {
      cancelAnimationFrame(liveFollowFrameRef.current);
      liveFollowFrameRef.current = null;
    }
    isNearBottomRef.current = true;
    previousScrollTopRef.current = targetTop;
    container.scrollTo({ top: targetTop, behavior: "auto" });
  }, []);

  const handleScrollPositionChange = useCallback(() => {
    const container = scrollContainerRef.current;
    if (container) {
      const { scrollTop, clientHeight, scrollHeight } = container;
      const syncMarker = container.dataset.piSyncScrollTop;
      if (syncMarker !== undefined) {
        delete container.dataset.piSyncScrollTop;
        const synced = Number(syncMarker);
        if (Number.isFinite(synced) && Math.abs(scrollTop - synced) <= 2) {
          previousScrollTopRef.current = scrollTop;
          const shouldShow = shouldShowScrollToLatest(scrollTop, clientHeight, scrollHeight);
          setShowScrollToBottom((previous) => (previous === shouldShow ? previous : shouldShow));
          return;
        }
      }
      const isAgentRunning = agentRunningRef.current;
      const wasAttached = isNearBottomRef.current;
      const isAttached = getLiveFollowAttached(
        wasAttached,
        previousScrollTopRef.current,
        scrollTop,
        clientHeight,
        scrollHeight,
        isAgentRunning
          ? CHAT_SCROLL_REATTACH_TOLERANCE
          : CHAT_SCROLL_TAIL_TOLERANCE,
      );
      isNearBottomRef.current = isAttached;
      previousScrollTopRef.current = scrollTop;
      const shouldShow = shouldShowScrollToLatest(scrollTop, clientHeight, scrollHeight);
      setShowScrollToBottom((previous) => (previous === shouldShow ? previous : shouldShow));
      if (!wasAttached && isAttached && isAgentRunning) {
        scrollToBottom("auto");
      } else if (!isAttached && liveFollowFrameRef.current !== null) {
        cancelAnimationFrame(liveFollowFrameRef.current);
        liveFollowFrameRef.current = null;
      }
    }
  }, [scrollToBottom]);

  useEffect(() => {
    let cacheEnabled = isSessionMemoryCacheEnabled();
    const invalidate = (event: Event) => {
      if (event instanceof StorageEvent) {
        if (event.key !== null && event.key !== "pi-enh-settings-v1" && event.key !== "pi-enh-plugin-session-memory-cache") return;
        // Other tabs also save unrelated settings into the shared preference
        // object. Only a cache preference transition invalidates resident chats.
        const nextEnabled = isSessionMemoryCacheEnabled(window.localStorage);
        if (nextEnabled === cacheEnabled) return;
        cacheEnabled = nextEnabled;
      } else {
        cacheEnabled = isSessionMemoryCacheEnabled();
      }
      clearSessionViewCache();
      const sid = sessionIdRef.current;
      if (sid) {
        bumpSessionEpoch(sid);
        if (dataRef.current) dataRef.current = { ...dataRef.current, snapshotRevision: null };
        void loadSession(sid, messagesRef.current.length === 0, true);
      }
    };
    window.addEventListener("pi:session-cache-change", invalidate);
    window.addEventListener("storage", invalidate);
    return () => {
      window.removeEventListener("pi:session-cache-change", invalidate);
      window.removeEventListener("storage", invalidate);
    };
  }, [loadSession]);

  // Paging widens the resident view without altering the exact wire baseline.
  // Its suffix must still match the certified tail before it can be reused.
  function saveResidentView() {
      const sid = sessionIdRef.current;
      const currentData = dataRef.current;
      const syncEnabled = isSessionMemoryCacheEnabled();
      if (syncEnabled && !agentRunningRef.current && sid && currentData && currentData.sessionId === sid && currentData.snapshotRevision
        && messagesRef.current.length === entryIdsRef.current.length) {
        const existing = getSessionViewSnapshot(sid, false);
        const entryIds = entryIdsRef.current;
        if (existing?.messages === messagesRef.current && existing.entryIds === entryIds) return;
        const wire = getSessionWireBaseline(sid, false);
        const coverable = Boolean(wire && viewMatchesBaseline(wire, messagesRef.current, entryIds));
        if (coverable) {
          setSessionViewSnapshot({
            sessionId: sid,
            revision: currentData.snapshotRevision,
            queuePreview: queuedMessagesRef.current,
            messages: messagesRef.current,
            entryIds: entryIdsRef.current,
            leafId: activeLeafIdRef.current,
            oldestEntryId: historyCursorRef.current,
            hasMore: hasEarlierMessagesRef.current,
            summaryTree: currentData.tree,
            thinkingLevel: currentData.context.thinkingLevel,
            model: currentData.context.model,
            stats: currentData.stats,
            navigationTotalTurns: currentData.navigationTotalTurns,
            totalActiveMs: currentData.totalActiveMs,
            loadedEntryIds: entryIdsRef.current,
          });
        }
      }
  }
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
    if (session) {
      sessionIdRef.current = session.id;
      // Paint a resident view immediately; list revisions and native events
      // invalidate it. Mounting a chat never forces wrapper reconstruction.
      // Settled history and the last queue preview paint immediately. Streaming
      // and run state are never restored; the live queue remains authoritative.
      // The initial render already owns a resident snapshot. Only fill a cache
      // that arrived between render and this effect; never blank a visible view.
      const preview = !dataRef.current ? getResidentSessionData(session.id) : null;
      if (preview) {
        dataRef.current = preview; messagesRef.current = preview.context.messages; entryIdsRef.current = preview.context.entryIds;
        historyCursorRef.current = preview.context.oldestEntryId; hasEarlierMessagesRef.current = preview.context.hasMore;
        setData(preview); setActiveLeafId(preview.leafId);
        setMessages(preview.context.messages); setEntryIds(preview.context.entryIds);
        setHistoryCursor(preview.context.oldestEntryId); setHasEarlierMessages(preview.context.hasMore);
        setError(null); setLoading(false);
      }
      const cached = Boolean(dataRef.current);
      loadSession(session.id, !cached, true, { resident: true, signal: mountRead.signal }).then((loadedAgentState) => {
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
          if (!sessionHookMountedRef.current && !newSessionPromotedRef.current) {
            clearDraft(abandonedDraftKey);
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

  const readDebugSnapshot = useCallback((): DebugClientSession => {
    let connection: DebugEventConnectionSnapshot | null = null;
    try {
      connection = eventConnectionRef.current?.snapshot?.() ?? null;
    } catch {
      connection = null;
    }
    const sid = sessionIdRef.current;
    const lease = leaseDebugRef.current;
    return {
      pageId: peekPageId(),
      sessionId: sid,
      selectedSessionId: sessionPropIdRef.current,
      mounted: sessionHookMountedRef.current,
      wantsStream: Boolean(
        sessionHookMountedRef.current
        && sid
        && sessionIdRef.current === sid
        && !pageHiddenRef.current
        && (typeof document === "undefined" || document.visibilityState !== "hidden")
        && (agentRunningRef.current || eventStreamGraceActiveRef.current || sessionPropIdRef.current === sid),
      ),
      connection,
      released: { active: false, count: 0, lastAt: null },
      reattached: { count: 0, lastAt: null, lastReason: null },
      hiddenReleaseDueAt: null,
      hiddenGraceMs: 0,
      graceDueAt: eventStreamGraceDueAtRef.current,
      run: {
        agentRunning: agentRunningRef.current,
        bashRunning: bashRunningRef.current,
        compacting: isCompactingRef.current,
        dialogs: extensionUiCountRef.current,
      },
      lease: {
        renewIntervalMs: SESSION_LEASE_RENEW_INTERVAL_MS,
        renewStartedAt: lease.renewStartedAt,
        inFlightSince: lease.inFlightSince,
        requests: lease.requests,
        unanswered: lease.unanswered,
        errors: lease.errors,
        last: lease.last ? { ...lease.last, reply: lease.last.reply ? { ...lease.last.reply } : null } : null,
      },
    };
  }, []);

  useEffect(() => {
    onDebugSnapshotReaderChange?.(readDebugSnapshot);
    return () => onDebugSnapshotReaderChange?.(null);
  }, [readDebugSnapshot, onDebugSnapshotReaderChange]);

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
    const container = scrollContainerRef.current;
    if (!container) return;
    if (boundScrollContainerRef.current === container && container.scrollTop < previousScrollTopRef.current) {
      isNearBottomRef.current = false;
      if (liveFollowFrameRef.current !== null) {
        cancelAnimationFrame(liveFollowFrameRef.current);
        liveFollowFrameRef.current = null;
      }
    }
    boundScrollContainerRef.current = container;
    previousScrollTopRef.current = container.scrollTop;
    container.addEventListener("scroll", handleScrollPositionChange, { passive: true });
    const detachForUserUpwardGesture = () => {
      isNearBottomRef.current = false;
      if (liveFollowFrameRef.current !== null) {
        cancelAnimationFrame(liveFollowFrameRef.current);
        liveFollowFrameRef.current = null;
      }
    };
    let lastTouchY: number | null = null;
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) detachForUserUpwardGesture();
    };
    const onTouchStart = (event: TouchEvent) => {
      lastTouchY = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (typeof y === "number" && lastTouchY !== null && y > lastTouchY + 2) {
        detachForUserUpwardGesture();
      }
      if (typeof y === "number") lastTouchY = y;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "PageUp" || event.key === "ArrowUp" || event.key === "Home") {
        detachForUserUpwardGesture();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.clientX >= container.getBoundingClientRect().left + container.clientWidth) {
        detachForUserUpwardGesture();
      }
    };
    container.addEventListener("wheel", onWheel, { passive: true });
    container.addEventListener("touchstart", onTouchStart, { passive: true });
    container.addEventListener("touchmove", onTouchMove, { passive: true });
    container.addEventListener("keydown", onKeyDown);
    container.addEventListener("pointerdown", onPointerDown, { passive: true });
    return () => {
      container.removeEventListener("scroll", handleScrollPositionChange);
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("touchstart", onTouchStart);
      container.removeEventListener("touchmove", onTouchMove);
      container.removeEventListener("keydown", onKeyDown);
      container.removeEventListener("pointerdown", onPointerDown);
    };
  }, [messages.length, loading, Boolean(error), agentRunning, handleScrollPositionChange]);

  useEffect(() => {
    if (!agentRunning) setPromptAnchorActive(false);
  }, [agentRunning]);

  useLayoutEffect(() => {
    if (opts.deferInitialScroll) return;
    if (messages.length > 0) {
      if (pendingScrollToUserRef.current) {
        pendingScrollToUserRef.current = false;
        initialScrollDoneRef.current = true;
        scrollUserMsgToTop();
      } else if (!initialScrollDoneRef.current) {
        initialScrollDoneRef.current = true;
        scrollToBottom("instant");
      } else if (!agentRunningRef.current && isNearBottomRef.current) {
        scrollToBottom("auto");
      }
    }
  }, [messages.length, agentRunning, scrollToBottom, scrollUserMsgToTop, opts.deferInitialScroll]);

  // Keep transient failures out of the composer while bounded recovery runs.
  useEffect(() => {
    const controller = new AbortController();
    setModelsLoading(true);
    (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          await loadModels(controller.signal);
          setModelsLoading(false);
          return;
        } catch (e) {
          if (controller.signal.aborted) return;
          if (e instanceof DOMException && e.name === "AbortError") return;
          const nonRetryable = Boolean((e as { nonRetryable?: boolean } | null)?.nonRetryable);
          if (nonRetryable || attempt >= MODELS_RETRY_DELAYS_MS.length) {
            setModelError(nonRetryable ? "当前工作目录不可用或无权访问，暂时无法获取模型。" : "暂时无法获取模型，请稍后重试。");
            setModelsLoading(false);
            return;
          }
          await delay(MODELS_RETRY_DELAYS_MS[attempt]);
          if (controller.signal.aborted) return;
        }
      }
    })();
    return () => controller.abort();
  }, [loadModels, modelsRefreshKey]);

  // 网络恢复或切回前台时，自动重试加载模型并自动清除 modelError 红色警告
  useEffect(() => {
    if (!modelError) return;

    let disposed = false;
    let retrying = false;

    const retryLoadModels = async () => {
      if (disposed || retrying) return;
      retrying = true;
      try {
        await loadModels();
        if (!disposed) {
          setModelError(null);
        }
      } catch {
        // 网络尚未完全恢复，保留下次重试
      } finally {
        retrying = false;
      }
    };

    const handleOnline = () => { void retryLoadModels(); };
    window.addEventListener("online", handleOnline);

    const handleVisibility = () => {
      if (document.visibilityState === "visible") void retryLoadModels();
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", handleVisibility);

    // 错误未消除期间，每 4 秒自动静默探活重试一次，网络恢复后自动消除红框
    const interval = setInterval(retryLoadModels, 4000);

    return () => {
      disposed = true;
      clearInterval(interval);
      window.removeEventListener("online", handleOnline);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", handleVisibility);
    };
  }, [modelError, loadModels]);

  useEffect(() => {
    if (!compactResult) return;
    const t = setTimeout(() => setCompactResult(null), 6000);
    return () => clearTimeout(t);
  }, [compactResult]);

  // Pause notice expiry while hovered or focused.
  // The remainingMs/startedAt/oldestId refs implement a true pause-and-resume instead of resetting the 5s timer.
  const [pausedNoticeId, setPausedNoticeId] = useState<string | null>(null);
  const noticeRemainingMsRef = useRef(NOTICE_VISIBLE_MS);
  const noticeTimerStartedAtRef = useRef<number | null>(null);
  const noticeOldestIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (noticeState.visible.length === 0) {
      noticeOldestIdRef.current = null;
      return;
    }
    const exiting = noticeState.visible.find((notice) => notice.exiting);
    if (exiting) {
      const t = setTimeout(() => {
        dispatchNotice({ type: "remove", id: exiting.id });
      }, NOTICE_EXIT_ANIMATION_MS);
      return () => clearTimeout(t);
    }
    const oldest = noticeState.visible[0];
    if (!oldest) return;
    // Oldest visible notice changed; restart the countdown
    if (noticeOldestIdRef.current !== oldest.id) {
      noticeOldestIdRef.current = oldest.id;
      noticeRemainingMsRef.current = oldest.type === "error" || oldest.type === "warning" || oldest.recovery ? ACTION_NOTICE_VISIBLE_MS : NOTICE_VISIBLE_MS;
    }
    if (noticeState.visible.some((notice) => notice.id === pausedNoticeId)) return;
    noticeTimerStartedAtRef.current = Date.now();
    const t = setTimeout(() => {
      dispatchNotice({ type: "mark_oldest_exiting" });
    }, noticeRemainingMsRef.current);
    return () => {
      clearTimeout(t);
      // Accrue the elapsed time so the countdown resumes from the remaining time
      if (noticeTimerStartedAtRef.current !== null) {
        noticeRemainingMsRef.current = Math.max(
          0,
          noticeRemainingMsRef.current - (Date.now() - noticeTimerStartedAtRef.current),
        );
        noticeTimerStartedAtRef.current = null;
      }
    };
  }, [noticeState.visible, pausedNoticeId]);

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
  // The head of each queue is on screen; the rest wait behind it.
  const visibleDialogRequests = extensionDialogs.filter(request => !hiddenExtensionRequests.has(JSON.stringify([session?.id, request.id])));
  const visibleCustomRequests = extensionCustomUis.filter(request => !hiddenExtensionRequests.has(JSON.stringify([session?.id, request.id])));
  const extensionDialog = visibleDialogRequests[0] ?? null;
  const waitingExtensionDialogCount = Math.max(0, visibleDialogRequests.length - 1);
  const extensionCustomUi = visibleCustomRequests[0] ?? null;
  const waitingExtensionCustomUiCount = Math.max(0, visibleCustomRequests.length - 1);
  const hiddenExtensionCount = extensionDialogs.length + extensionCustomUis.length - visibleDialogRequests.length - visibleCustomRequests.length;
  const restoreHiddenExtensionUi = () => setHiddenExtensionRequests(previous => {
    const next = new Set(previous);
    for (const request of [...extensionDialogs, ...extensionCustomUis]) next.delete(JSON.stringify([session?.id, request.id]));
    return next;
  });

  return {
    navigationTotalTurns: typeof data?.navigationTotalTurns === "number"
      ? data.navigationTotalTurns + Math.max(0,
          messages.filter(m => m.role === "user").length - data.context.messages.filter(m => m.role === "user").length)
      : sessionStats?.userMessages ?? 0,
    // State
    data, loading, historySyncing, error, historyPageNotice: historyPageNotice?.sessionId === sessionIdRef.current && historyPageNotice.generation === historyNoticeViewRef.current.generation && historyPageNotice.leafId === activeLeafId && historyPageNotice.before === historyCursor ? historyPageNotice.message : null, activeLeafId, messages, activeToolResults, entryIds, historyCursor, hasEarlierMessages, streamState,
    agentRunning, nativeTaskTiming: agentRunning && nativeTaskClock?.sessionId === (session?.id ?? sessionIdRef.current) ? nativeTaskClock.active : null,
    modelNames, modelList, modelError, modelsLoading, modelScopeWarnings, modelThinkingLevels, modelThinkingLevelMaps, newSessionModel, toolPreset, thinkingLevel,
    retryInfo, contextUsage, forkingEntryId,
    isCompacting, compactError, compactResult, currentModel, displayModel, modelSwitching, sessionStats, autoCompactionEnabled,
    slashCommands, slashCommandsLoading, queuedMessages, queueSyncStatus, unconfirmedSubmissions, queueRetainedSubmissions,
    recoverableSubmissions, currentPromptSessionId, confirmSavedPromptSubmission,
    notices: noticeState.visible, extensionDialogs, extensionCustomUis, extensionDialog, waitingExtensionDialogCount, extensionCustomUi, waitingExtensionCustomUiCount, hiddenExtensionCount, restoreHiddenExtensionUi, closeExtensionUi, extensionStatuses, extensionWidgets, respondToExtensionUi, sendExtensionCustomInput, checkPendingExtensionUi,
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
    handleToolPresetChange, handleThinkingLevelChange, recordThinkingLevelChoice, loadTools, loadSlashCommands, setActiveLeafId, setData, setMessages, loadContext,
    scrollToBottom, scrollUserMsgToTop, scrollToMessage,
    retryLoadSession,
    dispatch, setAgentRunning, setForkingEntryId,
    bashRunning, pendingBash,
    // Subscriptions
    handleAgentEventRef,
  };
}
