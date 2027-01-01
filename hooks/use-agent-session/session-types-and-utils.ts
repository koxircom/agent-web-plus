import type { RefObject } from "react";
import type { SessionStatsInfo } from "@/lib/pi-types";
import type { RecalledPromptRestoration } from "@/lib/queue-recall-client";
import type { PendingPromptSubmission, PromptSubmissionPreviewIdentity } from "@/lib/prompt-submissions";
import type { LiveAssistantRunIdentity } from "@/lib/prompt-recovery";
import type { ComposerFileRecovery } from "@/lib/draft-store";
import type { ToolEntry, ToolPreset } from "@/lib/tool-presets";
import type { SettingsSection } from "@/lib/settings-navigation";
import { getSessionViewSnapshot, getSessionWireBaseline } from "@/lib/session-view-cache";
import { isSessionMemoryCacheEnabled, viewMatchesBaseline } from "@/lib/session-sync-client";
import { admitNativeNotification, isNativeNotificationEnabled } from "@/lib/native-notifications";
import type { NoticeRecovery } from "@/lib/notice-recovery";
import { peekPageId } from "@/lib/page-debug";
import type { DebugClientSession } from "@/lib/debug-types";
import type { ChatDraftFile } from "@/lib/draft-store";
import type { SessionFileStats } from "@/lib/session-stats";
import type { SessionUsageSnapshot } from "@/lib/session-usage";
import type { NativeTurnDuration } from "@/lib/native-turn-duration";
import type { NativeTurnUsageValue } from "@/lib/native-turn-usage";
import type { ModelSpeedMetric } from "@/lib/native-model-speed";
import type {
  AgentMessage,
  BlockingExtensionUiRequest,
  ExtensionStatusItem,
  ExtensionUiRequest,
  ExtensionWidgetItem,
  SessionInfo,
  SessionTreeNode,
  UserMessage,
} from "@/lib/types";

export const NATIVE_STATE_HEADERS = { "X-Pi-Native-State": "1" };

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
    turnUsages?: Record<string, NativeTurnUsageValue>;
    turnDurations?: Record<string, NativeTurnDuration>;
    turnSpeeds?: Record<string, ModelSpeedMetric>;
  };
  /** Cumulative usage over ALL session-file entries (incl. compacted history). */
  stats?: SessionFileStats;
  /** Full input count, independent of the cold-loaded body window. */
  navigationTotalTurns?: number;
  usage?: SessionUsageSnapshot;
  /** True when GET ?force=1 dropped a stale live wrapper and rebuilt from disk. */
  wrapperRebuilt?: boolean;
}

export interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

export interface CompactCommandResult {
  tokensBefore?: number;
  estimatedTokensAfter?: number;
}

export interface LastAssistantTextResponse {
  text?: string;
}

export interface EngineModeOption {
  id: string;
  name: string;
  description?: string;
}

export type CodexServiceTier = "default" | "fast";

export type AgentStateResponse = {
  model?: { provider: string; id: string };
  contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null; postCompaction?: boolean; compactedFromTokens?: number | null; isEstimate?: boolean } | null;
  systemPrompt?: string;
  thinkingLevel?: string;
  modeId?: string;
  availableModes?: EngineModeOption[];
  serviceTier?: CodexServiceTier;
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

export function normalizeQueuedMessages(q?: Partial<QueuedMessages> | null): QueuedMessages {
  const tokens = q?.queueTokens;
  const validTokens = tokens && Array.isArray(tokens.steering) && Array.isArray(tokens.followUp)
    && tokens.steering.every(value => value === null || typeof value === "string")
    && tokens.followUp.every(value => value === null || typeof value === "string");
  return { steering: q?.steering ?? [], followUp: q?.followUp ?? [],
    ...(q?.deliveryStates ? { deliveryStates: q.deliveryStates } : {}),
    ...(q?.requestIds ? { requestIds: q.requestIds } : {}),
    ...(validTokens ? { queueTokens: tokens } : {}) };
}

export function filterConsumedQueueRequests(q: QueuedMessages, consumedRequestIds: ReadonlySet<string>): QueuedMessages {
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

export function assistantRunIdentityFor(sessionId: string | null, data: SessionData | null, leafId: string | null, runId: number): LiveAssistantRunIdentity | null {
  return sessionId ? { sessionId, leafId: data?.sessionId === sessionId ? leafId : null, runId } : null;
}

export type ExtensionUiDialogRequest = Extract<ExtensionUiRequest, { method: "select" | "confirm" | "input" | "editor" }>;
export type ExtensionUiCustomRequest = Extract<ExtensionUiRequest, { method: "custom" }>;
export type NoticeType = "info" | "success" | "warning" | "error";

export type NoticeItem = {
  id: string;
  message: string;
  type: NoticeType;
  recovery?: NoticeRecovery;
  exiting?: boolean;
  count?: number;
};

export type NoticeState = {
  visible: NoticeItem[];
  pending: NoticeItem[];
};

export type NoticeAction =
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
  executionEngine?: "pi" | "codex" | "acp";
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
  initialModelNames?: Record<string, string>;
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
export type ConcreteThinkingLevel = Exclude<ThinkingLevelOption, "auto">;

export function asConcreteThinkingLevel(value?: string | null): ConcreteThinkingLevel | null {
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

export const PROMPT_SETTLE_INITIAL_DELAY_MS = 800;
export const PROMPT_SETTLE_POLL_MS = 600;
export const PROMPT_SETTLE_MAX_MS = 20_000;
// A terminal event must not leave the UI in "running" while a slow state read
// is still in flight; the lightweight runtime snapshot is bounded so a stalled
// status endpoint falls back to the full state check instead of hanging.
export const RUNTIME_IDLE_CHECK_TIMEOUT_MS = 3_000;
export const EVENT_STREAM_IDLE_GRACE_MS = 30_000;
export const AGENT_STATE_RECONCILE_MS = 2_500; // 优化为 2.5 秒，实现手机端与电脑端秒级队列同步
export const BASH_STATE_RECONCILE_MS = 1_000;
export const EVENT_STREAM_READY_TIMEOUT_MS = 60_000;
export const EVENT_STREAM_RECONNECT_DELAY_MS = 1_000;
export const SESSION_LEASE_RENEW_INTERVAL_MS = 30_000;
// Retry temporary model-list failures without requiring a page refresh.
export const MODELS_RETRY_DELAYS_MS = [2_000, 5_000, 10_000];
export const MAX_NOTICES = 3;
export const NOTICE_VISIBLE_MS = 5000;
export const WARNING_NOTICE_VISIBLE_MS = 8000;
export const ACTION_NOTICE_VISIBLE_MS = 15000;
export const NOTICE_EXIT_ANIMATION_MS = 180;
export function createClientUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
export function createNoticeId(): string {
  return createClientUuid();
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function markOldestNoticeExiting(notices: NoticeItem[]): NoticeItem[] {
  const index = notices.findIndex((notice) => !notice.exiting);
  if (index === -1) return notices;
  return notices.map((notice, i) => (
    i === index ? { ...notice, exiting: true } : notice
  ));
}

export function fillPendingNotices(visible: NoticeItem[], pending: NoticeItem[]): NoticeState {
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

function noticeSeverityRank(type: NoticeType): number {
  switch (type) {
    case "error": return 3;
    case "warning": return 2;
    case "info": return 1;
    case "success": return 0;
  }
}

function mergeNoticeItems(existing: NoticeItem, incoming: NoticeItem): NoticeItem {
  const nextType = noticeSeverityRank(incoming.type) > noticeSeverityRank(existing.type)
    ? incoming.type
    : existing.type;
  return {
    ...existing,
    type: nextType,
    recovery: existing.recovery ?? incoming.recovery,
    count: (existing.count ?? 1) + (incoming.count ?? 1),
  };
}

export function noticeReducer(state: NoticeState, action: NoticeAction): NoticeState {
  switch (action.type) {
    case "add": {
      const normalized = action.notice.message.trim();
      const visibleDupIndex = state.visible.findIndex(
        (notice) => !notice.exiting && notice.message.trim() === normalized,
      );
      if (visibleDupIndex !== -1) {
        return {
          ...state,
          visible: state.visible.map((notice, index) => (
            index === visibleDupIndex ? mergeNoticeItems(notice, action.notice) : notice
          )),
        };
      }
      const pendingDupIndex = state.pending.findIndex(
        (notice) => notice.message.trim() === normalized,
      );
      if (pendingDupIndex !== -1) {
        return {
          ...state,
          pending: state.pending.map((notice, index) => (
            index === pendingDupIndex ? mergeNoticeItems(notice, action.notice) : notice
          )),
        };
      }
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

export function readCompactResult(result: unknown, reason: string): CompactResultInfo | null {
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

export type SelectedModel = { provider: string; modelId: string };
export type ModelEntry = { id: string; name: string; provider: string };
export type ModelsResponse = {
  models: Record<string, string>;
  modelList?: ModelEntry[];
  defaultModel?: SelectedModel | null;
  defaultThinkingLevel?: string | null;
  thinkingLevels?: Record<string, string[]>;
  thinkingLevelMaps?: Record<string, Record<string, string | null>>;
  thinkingLevelPins?: Record<string, string>;
  modelError?: string;
  modelScopeWarnings?: string[];
  authRequired?: boolean;
  authReason?: string;
};

export type SlashCommandsResponse = {
  commands?: SlashCommandInfo[];
};

export function getResidentSessionData(sessionId: string): SessionData | null {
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
            ...(exact?.context?.turnUsages ? { turnUsages: exact.context.turnUsages } : {}),
            ...(exact?.context?.turnDurations ? { turnDurations: exact.context.turnDurations } : {}),
            ...(exact?.context?.turnSpeeds ? { turnSpeeds: exact.context.turnSpeeds } : {}),
          },
          stats: cached.stats as SessionData["stats"],
          navigationTotalTurns: cached.navigationTotalTurns,
        };
  return preview;
}

