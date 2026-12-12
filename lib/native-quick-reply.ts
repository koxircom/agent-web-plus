import { isEnhancementPluginFastActive } from "./enhancement-settings.generated";
import {
  DEFAULT_QUICK_ACTIONS_CONFIG,
  extractNormalText,
  matchConservativeQuickReplyFromText,
  normalizeQuickAction,
  type QuickActionsConfig,
} from "./native-composer-enhancements";
import { getNativeAnnotationCount } from "./native-quote-annotations-store";

/** The quick action is a snapshot of one assistant reply in one session. */
export type NativeQuickReply = Readonly<{
  id: string;
  label: string;
  message: string;
  mode: "send" | "fill";
  sessionId: string;
  assistantEntryId: string;
  revision: number;
}>;

const QUICK_ACTIONS_TOOL_NAME = "select_quick_action";

const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
export function parseNativeQuickReply(value: unknown): NativeQuickReply | null {
  if (!value || typeof value !== "object") return null;
  const action = value as Record<string, unknown>;
  if (!nonempty(action.id) || !nonempty(action.label) || !nonempty(action.message)
      || !nonempty(action.sessionId) || !nonempty(action.assistantEntryId)
      || !Number.isSafeInteger(action.revision) || Number(action.revision) < 0
      || (action.mode !== "send" && action.mode !== "fill")) return null;
  return { id: action.id, label: action.label, message: action.message, mode: action.mode,
    sessionId: action.sessionId, assistantEntryId: action.assistantEntryId, revision: Number(action.revision) };
}

export function sameNativeQuickReply(a: NativeQuickReply | null, b: NativeQuickReply | null): boolean {
  return Boolean(a && b && a.id === b.id && a.label === b.label && a.message === b.message && a.mode === b.mode
    && a.sessionId === b.sessionId && a.assistantEntryId === b.assistantEntryId && a.revision === b.revision);
}

/** A later user entry or an assistant without a persisted ID invalidates older actions. */
export function latestQuickReplyEntryId(messages: readonly { role?: unknown }[], entryIds: readonly unknown[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return null;
    if (messages[index]?.role === "assistant") return nonempty(entryIds[index]) ? entryIds[index] as string : null;
  }
  return null;
}

export type NativeQuickReplyContext = Readonly<{
  sessionId: string | null | undefined;
  assistantEntryId: string | null | undefined;
  isStreaming: boolean;
  hasText: boolean;
  hasAttachments: boolean;
  hasAnnotations: boolean;
  suppressed: boolean;
}>;

/** Recheck the live snapshot immediately before acting on a rendered action. */
export function validNativeQuickReply(
  displayed: NativeQuickReply | null,
  current: NativeQuickReply | null,
  context: NativeQuickReplyContext,
): boolean {
  return Boolean(displayed && sameNativeQuickReply(displayed, current)
    && displayed.sessionId === context.sessionId && displayed.assistantEntryId === context.assistantEntryId
    && !context.isStreaming && !context.hasText && !context.hasAttachments && !context.hasAnnotations && !context.suppressed);
}

export interface QuickActionSelection {
  schemaVersion: 1;
  revision: number;
  action: {
    id: string;
    label: string;
    message: string;
    mode: "send" | "fill";
  };
  reason: string;
  assistantEntryId: string;
  source?: string;
}

let activeQuickActionSelection: QuickActionSelection | null = null;
let activeQuickActionSessionId: string | null = null;
let lastScannedEntryId: string | null = null;
let lastContextScanAt = 0;
let inFlightSelectionRequest: Promise<QuickActionSelection | null> | null = null;
let rescanQueued = false;

function dispatchComposerSubmissionStateChange(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new Event("pi-enh-composer-submission-state-change"));
  } catch {
    // Ignore dispatch errors in restricted contexts.
  }
}

export function parseQuickActionTurnMessages(
  messages: readonly Record<string, unknown>[],
  entryIds: readonly unknown[] = [],
  config: QuickActionsConfig = DEFAULT_QUICK_ACTIONS_CONFIG,
  sessionId: string | null = null,
): QuickActionSelection | null {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  const lastUserIdx = messages.findLastIndex((m) => m?.role === "user");
  const lastAssistantIdx = messages.findLastIndex((m) => m?.role === "assistant");
  if (lastAssistantIdx === -1 || lastAssistantIdx < lastUserIdx) return null;
  let turnStart = 0;
  for (let i = lastUserIdx; i >= 0; i--) {
    if (messages[i]?.role === "user") turnStart = i;
    else if (messages[i]?.role === "assistant") break;
  }
  const rawEntryId = entryIds[lastAssistantIdx] ?? messages[lastAssistantIdx]?.id;
  const turnAssistantEntryId = typeof rawEntryId === "string" && rawEntryId ? rawEntryId : null;
  if (!turnAssistantEntryId) return null;

  const toolCalls = new Map<string, Record<string, unknown>>();
  for (let i = turnStart; i < messages.length; i++) {
    const msg = messages[i];
    if (msg?.role !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const block of msg.content as Record<string, unknown>[]) {
      if (block?.type === "toolCall" && (block.name || block.toolName) === QUICK_ACTIONS_TOOL_NAME && typeof block.id === "string") {
        toolCalls.set(block.id, block);
      }
    }
  }
  for (let i = messages.length - 1; i >= turnStart; i--) {
    const msg = messages[i];
    if (msg?.role !== "toolResult" || (msg.toolName || msg.name) !== QUICK_ACTIONS_TOOL_NAME) continue;
    const nested = msg.message && typeof msg.message === "object" ? (msg.message as Record<string, unknown>).details : undefined;
    const details = (msg.details && typeof msg.details === "object" ? msg.details : nested) as Record<string, unknown> | undefined;
    if (msg.isError || !details || details.ok !== true) continue;
    const action = normalizeQuickAction(details.action);
    if (!action || (typeof msg.toolCallId === "string" && !toolCalls.has(msg.toolCallId))) continue;
    const revision = Number.isSafeInteger(details.revision) ? Number(details.revision) : (config.revision || 1);
    return {
      schemaVersion: 1,
      revision,
      action: { id: action.id, label: action.label, message: action.message, mode: action.mode },
      reason: String(details.reason || ""),
      assistantEntryId: turnAssistantEntryId,
    };
  }
  const lastMsg = messages[lastAssistantIdx];
  if (config?.enabled && lastMsg && !["error", "aborted", "toolUse"].includes(String(lastMsg.stopReason || ""))) {
    const fallback = matchConservativeQuickReplyFromText(extractNormalText(lastMsg.content), config, { awaitingUserReply: true });
    if (fallback) {
      return {
        schemaVersion: 1,
        revision: config.revision || 1,
        action: { id: fallback.id, label: fallback.label, message: fallback.message, mode: fallback.mode },
        reason: "Conservative fallback match",
        assistantEntryId: turnAssistantEntryId,
        source: "fallback-text",
      };
    }
  }
  void sessionId;
  return null;
}

export function getQuickActionState(): {
  syncStatus: string;
  configSource: string;
  selection: QuickActionSelection | null;
  architecture: string;
  sessionId: string | null;
} {
  return {
    syncStatus: "synced",
    configSource: "default",
    selection: activeQuickActionSelection,
    architecture: "post-turn-v2",
    sessionId: activeQuickActionSessionId,
  };
}

export function setQuickActionSelectionForTest(
  selection: QuickActionSelection | null,
  sessionId: string | null = null,
): void {
  activeQuickActionSelection = selection;
  activeQuickActionSessionId = sessionId;
  lastScannedEntryId = selection?.assistantEntryId ?? null;
  dispatchComposerSubmissionStateChange();
}

export function getActiveQuickReplySnapshot(options?: {
  sessionId?: string | null;
  assistantEntryId?: string | null;
  isBusy?: boolean;
}): NativeQuickReply | null {
  if (!isEnhancementPluginFastActive("quick-action-buttons") || options?.isBusy) return null;
  if (!activeQuickActionSelection || !activeQuickActionSessionId) return null;
  const sessionId = options?.sessionId ?? activeQuickActionSessionId;
  if (!sessionId || activeQuickActionSessionId !== sessionId) return null;
  if (options?.assistantEntryId && activeQuickActionSelection.assistantEntryId !== options.assistantEntryId) {
    return null;
  }
  const action = activeQuickActionSelection.action;
  if (!action?.id || !action.label || !action.message) return null;
  return parseNativeQuickReply({
    id: action.id,
    label: action.label,
    message: action.message,
    mode: action.mode,
    sessionId,
    assistantEntryId: activeQuickActionSelection.assistantEntryId,
    revision: activeQuickActionSelection.revision,
  });
}

export async function refreshQuickActionSelection(options: {
  sessionId: string | null | undefined;
  assistantEntryId?: string | null;
  isBusy?: boolean;
  force?: boolean;
  fetchFn?: typeof fetch;
}): Promise<QuickActionSelection | null> {
  if (!isEnhancementPluginFastActive("quick-action-buttons")) {
    if (activeQuickActionSelection) {
      activeQuickActionSelection = null;
      dispatchComposerSubmissionStateChange();
    }
    return null;
  }
  const sessionId = options.sessionId ?? null;
  if (!sessionId || options.isBusy) return null;

  if (activeQuickActionSessionId !== sessionId) {
    activeQuickActionSessionId = sessionId;
    activeQuickActionSelection = null;
    lastScannedEntryId = null;
  }

  const latestEntryId = options.assistantEntryId ?? null;
  const hasNewAssistantEntry = Boolean(latestEntryId && latestEntryId !== lastScannedEntryId);
  const now = Date.now();
  if (inFlightSelectionRequest) {
    if (options.force || hasNewAssistantEntry) rescanQueued = true;
    return inFlightSelectionRequest;
  }
  if (!options.force && !hasNewAssistantEntry && now - lastContextScanAt < 1200) {
    return activeQuickActionSelection;
  }

  const fetchImpl = options.fetchFn ?? (typeof fetch === "function" ? fetch : null);
  if (!fetchImpl) return activeQuickActionSelection;

  lastContextScanAt = now;
  const scanEntryId = latestEntryId;
  inFlightSelectionRequest = (async () => {
    try {
      const response = await fetchImpl(
        `/api/sessions/${encodeURIComponent(sessionId)}/context?deferThinking=1&deferMedia=1&tail=24`,
        { cache: "no-store" },
      );
      if (!response?.ok) return null;
      const payload = await response.json();
      if (!isEnhancementPluginFastActive("quick-action-buttons")) return null;
      const messages = Array.isArray(payload?.context?.messages) ? payload.context.messages : [];
      const entryIds = Array.isArray(payload?.context?.entryIds) ? payload.context.entryIds : [];
      const nextSelection = parseQuickActionTurnMessages(messages, entryIds, DEFAULT_QUICK_ACTIONS_CONFIG, sessionId);
      activeQuickActionSelection = nextSelection;
      activeQuickActionSessionId = sessionId;
      lastScannedEntryId = nextSelection?.assistantEntryId || scanEntryId;
      dispatchComposerSubmissionStateChange();
      return activeQuickActionSelection;
    } catch {
      return null;
    } finally {
      inFlightSelectionRequest = null;
      if (rescanQueued) {
        rescanQueued = false;
        void refreshQuickActionSelection({ ...options, force: true });
      }
    }
  })();
  return inFlightSelectionRequest;
}

export function getNativeComposerSubmissionState(options: {
  sessionId?: string | null;
  assistantEntryId?: string | null;
  isBusy?: boolean;
  hasText: boolean;
  hasAttachments: boolean;
  hasAnnotations?: boolean;
}) {
  const annotationsCount = getNativeAnnotationCount();
  const hasAnnotations = Boolean(
    isEnhancementPluginFastActive("quick-quote") && (options.hasAnnotations ?? annotationsCount > 0),
  );
  const quickReply = !options.hasText && !options.hasAttachments && !hasAnnotations
    ? getActiveQuickReplySnapshot({
      sessionId: options.sessionId,
      assistantEntryId: options.assistantEntryId,
      isBusy: options.isBusy,
    })
    : null;
  return {
    hasAnnotations,
    hasAttachments: false,
    hasQuickReply: Boolean(quickReply),
    quickReply,
    emptyContinueEnabled: isEnhancementPluginFastActive("empty-send-continue"),
  };
}
