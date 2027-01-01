import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { matchesClientPromptAttempt } from "@/lib/codex-persisted-delivery";
import { reconcileObservedPromptSubmission } from "@/lib/prompt-observer-reconciliation";
import { getPendingPromptSubmissions, recordObservedPiUserEntry } from "@/lib/prompt-submissions";
import { bumpSessionEpoch, invalidatesSessionHistory } from "@/lib/session-sync-client";
import { THINKING_PERSISTENCE_KEY, parsePersistedThinkingLevel } from "@/lib/thinking-persistence";
import { bindLiveAssistantMessage, bindUserMessageIdentity, reconcileDeliveredUserEntry, reconcileUserReceipt, type LiveAssistantRunIdentity, type OptimisticUserMessage } from "@/lib/prompt-recovery";
import { isNestedToolExecutionEvent, isSystemMessageEvent } from "@/lib/agent-event-wire";
import { isHiddenCustomMessage, markLatestAssistantRetryAttempt } from "@/lib/message-display";
import { withTranscriptNotices, type TranscriptNotice } from "@/lib/transcript-notices";
import { getToolExecutionProgress } from "@/lib/tool-execution-progress";
import { CODEMODE_TOOL_NAME, getCodemodeProgress } from "@/lib/codemode-view";
import { completeActiveToolResult } from "@/lib/tool-public-status";
import { normalizeToolCalls } from "@/lib/normalize";
import { retainExtensionUiRequests, removeExtensionUiRequest } from "@/lib/extension-ui-queue";
import { isStreamingPromptDispatchingForSession } from "@/lib/agent-client";
import { requestProjectStatusRefresh, resolveAskUserToolResult } from "@/lib/project-status-store";
import { wakeArchivedSessionOnPrompt } from "@/lib/sidebar-decorations-store";
import { emitPhoneToolActive, extractPhoneTouchHint, isPhoneToolName } from "@/lib/phone-screen-events";
import type { NativeTaskClock } from "@/lib/native-task-clock";
import type { SessionUsageSnapshot } from "@/lib/session-usage";
import type { ClientAssistantMessageEvent, streamReducer } from "@/lib/streaming-message";
import type {
  AgentMessage,
  ExtensionUiRequest,
  ToolResultMessage,
} from "@/lib/types";
import {
  asConcreteThinkingLevel,
  assistantRunIdentityFor,
  normalizeQueuedMessages,
  readCompactResult,
  type AgentPhase,
  type CodexServiceTier,
  type CompactResultInfo,
  type ConcreteThinkingLevel,
  type EngineModeOption,
  type ExtensionUiCustomRequest,
  type ExtensionUiDialogRequest,
  type NoticeAction,
  type NoticeType,
  type QueuedMessages,
  type AgentStateResponse,
  type SelectedModel,
  type SessionData,
} from "./session-types-and-utils";

export interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

export interface AgentEventHandlerContext {
  sessionIdRef: MutableRefObject<string | null>;
  nativeTaskClockRef: MutableRefObject<NativeTaskClock | null>;
  executionEngine: "pi" | "codex" | "acp";
  optimisticUserMessageRef: MutableRefObject<OptimisticUserMessage | null>;
  extensionUiRevisionRef: MutableRefObject<number>;
  agentStateRevisionRef: MutableRefObject<number>;
  rememberConsumedQueueRequest: (sid: string, requestId: string) => void;
  sessionPropIdRef: MutableRefObject<string | null>;
  displayModelSnapshotRef: MutableRefObject<{ model: SelectedModel | null; thinkingLevel: ConcreteThinkingLevel | null }>;
  lastThinkingRestoreRef: MutableRefObject<string | null>;
  settingsEventRevisionRef: MutableRefObject<number>;
  setLiveModel: Dispatch<SetStateAction<SelectedModel | null>>;
  currentModelOverrideRef: MutableRefObject<{ sid: string; provider: string; modelId: string } | null>;
  modelSwitchPendingRef: MutableRefObject<boolean>;
  setCurrentModelOverride: Dispatch<SetStateAction<{ sid: string; provider: string; modelId: string } | null>>;
  setLiveThinkingLevel: Dispatch<SetStateAction<ConcreteThinkingLevel | null>>;
  setEngineModeId?: Dispatch<SetStateAction<string>>;
  setAvailableEngineModes?: Dispatch<SetStateAction<EngineModeOption[]>>;
  setServiceTier?: Dispatch<SetStateAction<CodexServiceTier>>;
  loadSession: (sid: string, showLoading?: boolean, includeState?: boolean, options?: { force?: boolean; quiet?: boolean }) => Promise<unknown>;
  setContextUsage: Dispatch<SetStateAction<{ percent: number | null; contextWindow: number; tokens: number | null; postCompaction?: boolean; compactedFromTokens?: number | null; isEstimate?: boolean } | null>>;
  setData: Dispatch<SetStateAction<SessionData | null>>;
  refreshPromptInbox: (sid: string) => Promise<void>;
  sseConnectedOnceRef?: MutableRefObject<string | null>;
  dispatch: Dispatch<Parameters<typeof streamReducer>[1]>;
  setWebCardsRevision: Dispatch<SetStateAction<number>>;
  setExtensionDialogs: Dispatch<SetStateAction<ExtensionUiDialogRequest[]>>;
  setExtensionCustomUis: Dispatch<SetStateAction<ExtensionUiCustomRequest[]>>;
  cancelEventStreamGrace: () => void;
  sdkAgentActiveRef: MutableRefObject<boolean>;
  rpcPromptPendingRef: MutableRefObject<boolean>;
  agentRunningRef: MutableRefObject<boolean>;
  dataRef: MutableRefObject<SessionData | null>;
  activeLeafIdRef: MutableRefObject<string | null>;
  promptRunIdRef: MutableRefObject<number>;
  assistantRunIdentityRef: MutableRefObject<LiveAssistantRunIdentity | null>;
  setAgentRunning: Dispatch<SetStateAction<boolean>>;
  setAgentPhase: Dispatch<SetStateAction<AgentPhase | null>>;
  reconcileAgentState: (sid: string) => Promise<void>;
  /** Terminal-event settlement that verifies the runtime without waiting on a slow state read. */
  settleAfterRuntimeCheck?: (sid: string, runId: number) => Promise<void>;
  setRetryInfo: Dispatch<SetStateAction<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>>;
  stopRequestedRef: MutableRefObject<boolean>;
  setIsCompacting: Dispatch<SetStateAction<boolean>>;
  settleUiStage: () => boolean;
  scheduleEventStreamClose: (sid: string) => void;
  notifyPromptStage: (runId: number) => void;
  notifiedPromptRunIdRef: MutableRefObject<number>;
  addNotice: (notice: { id?: string; message: string; type?: NoticeType; recovery?: "session"; error?: unknown }) => void;
  pendingScrollToUserRef: MutableRefObject<boolean>;
  isNearBottomRef: MutableRefObject<boolean>;
  liveFollowFrameRef: MutableRefObject<number | null>;
  scrollContainerRef: MutableRefObject<HTMLDivElement | null>;
  previousScrollTopRef: MutableRefObject<number>;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  idleMessageReadsRef: MutableRefObject<((sid: string) => void) | null>;
  setQueuedMessages: (next: QueuedMessages) => void;
  setPromptAnchorActive: Dispatch<SetStateAction<boolean>>;
  setPromptScrollRevision: Dispatch<SetStateAction<number>>;
  messagesRef: MutableRefObject<AgentMessage[]>;
  setMessages: Dispatch<SetStateAction<AgentMessage[]>>;
  setActiveToolResults: Dispatch<SetStateAction<Map<string, ToolResultMessage>>>;
  dispatchNotice: Dispatch<NoticeAction>;
  setCompactError: Dispatch<SetStateAction<string | null>>;
  setCompactResult: Dispatch<SetStateAction<CompactResultInfo | null>>;
  handleExtensionUiRequest: (request: ExtensionUiRequest) => void;
  observeNativeTaskStart: (sid: string, taskId?: string) => void;
  recordNativeTaskTiming: (sid: string, timing: unknown) => void;
  syncLiveModel: (state?: AgentStateResponse, stateSid?: string) => void;
}

const streamingFirstTokenByMessagesRef = new WeakMap<object, number>();

export function processAgentSessionEvent(event: AgentEvent, ctx: AgentEventHandlerContext): void {
    if (!event || typeof (event as { type?: unknown }).type !== "string") return;
    if (typeof window !== "undefined") {
        const errorCandidates: unknown[] = [];
        if (event.errorMessage !== undefined) errorCandidates.push(event.errorMessage);
        if (event.error !== undefined) errorCandidates.push(event.error);
        const eventMessage = event.message as { errorMessage?: unknown } | undefined;
        if (eventMessage && typeof eventMessage === "object" && eventMessage.errorMessage !== undefined) {
            errorCandidates.push(eventMessage.errorMessage);
        }
        if (errorCandidates.length > 0) {
            const errorText = errorCandidates.map((value) => {
                if (typeof value === "string") return value;
                try { return JSON.stringify(value ?? ""); } catch { return String(value ?? ""); }
            }).join(" ");
            if (/\b429\b|rate[_\s-]?limit|upstream rate limit exceeded|too many requests/i.test(errorText)) {
                const currentModel = ctx.displayModelSnapshotRef?.current?.model;
                const currentOverride = ctx.currentModelOverrideRef?.current;
                const provider = currentModel?.provider ?? currentOverride?.provider ?? null;
                const modelId = currentModel?.modelId ?? currentOverride?.modelId ?? null;
                try {
                    window.dispatchEvent(new CustomEvent("awp:model-quota-429", { detail: { provider, modelId } }));
                } catch {}
            }
        }
    }
    const eventSessionId = ctx.sessionIdRef.current;
    const beforeClock = ctx.nativeTaskClockRef.current;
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
      ctx.recordNativeTaskTiming(eventSessionId, event.taskTiming);
      if (isCodexEvent && event.type === "agent_start" && hasValidTiming
          && ctx.nativeTaskClockRef.current?.active?.taskId !== timing?.taskId) return;
      if (identifiedStart && !hasValidTiming) {
        ctx.observeNativeTaskStart(eventSessionId, identifiedStart);
        if (ctx.nativeTaskClockRef.current?.active?.taskId !== identifiedStart) return;
      } else if ((event.type === "connected" && event.isStreaming === true)
          || (event.type === "agent_start" && (beforeClock?.sessionId !== eventSessionId || !beforeClock.lastSettled))) {
        if (ctx.nativeTaskClockRef.current?.sessionId !== eventSessionId || !ctx.nativeTaskClockRef.current.active) ctx.observeNativeTaskStart(eventSessionId);
      }
    }
    if (eventSessionId && typeof window !== "undefined") {
      try {
        if (event.type === "agent_start") {
          void wakeArchivedSessionOnPrompt(eventSessionId);
          requestProjectStatusRefresh(false);
        } else if (event.type === "tool_execution_end" && event.toolName === "ask_user" && typeof event.toolCallId === "string" && event.toolCallId) {
          resolveAskUserToolResult(eventSessionId, event.toolCallId);
          requestProjectStatusRefresh(false);
        } else if (
          (event.type === "extension_ui_request"
            && (["select", "confirm", "input", "editor", "custom"].includes(String(event.method || "")) || event.closed === true))
          || event.type === "extension_ui_response"
          || event.type === "extension_ui_closed"
          || event.type === "agent_settled"
          || event.type === "prompt_done"
        ) {
          requestProjectStatusRefresh(event.type === "extension_ui_request" && event.closed === true);
        }
      } catch {
        // Enhancement state must not interrupt native event handling.
      }
    }
    const promptReceipt = event.type === "prompt_delivery"
      ? event.receipt as { status?: string; entryId?: string; clientAttemptId?: string } | undefined : undefined;
    const eventSid = ctx.sessionIdRef.current;
    const eventAttempt = event.type === "prompt_delivery" ? promptReceipt?.clientAttemptId : event.clientAttemptId;
    const codexEvent = ctx.executionEngine === "codex" || Boolean(eventSid?.startsWith("codex:"));
    const matchingEventAttempt = !codexEvent || Boolean(eventSid && typeof event.requestId === "string"
      && matchesClientPromptAttempt(eventSid, event.requestId, eventAttempt, getPendingPromptSubmissions(), ctx.optimisticUserMessageRef.current));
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
      ctx.extensionUiRevisionRef.current += 1;
    }
    if ((event.type === "message_start" && eventMessage?.role === "user")
      || ["connected", "agent_start", "agent_end", "agent_settled", "prompt_done", "queue_update"].includes(event.type)
      || (event.type === "message_end" && event.queuedMessages !== undefined)
      || ((committedRequestId !== null || deliveredQueueRequestId !== null) && ctx.sessionIdRef.current !== null)) {
      ctx.agentStateRevisionRef.current += 1;
    }
    const sid = ctx.sessionIdRef.current;
    if (sid && committedRequestId) {
      ctx.rememberConsumedQueueRequest(sid, committedRequestId);
    } else if (sid && deliveredQueueRequestId) {
      ctx.rememberConsumedQueueRequest(sid, deliveredQueueRequestId);
    }
    if (ctx.sessionIdRef.current && invalidatesSessionHistory(event.type)) {
      bumpSessionEpoch(ctx.sessionIdRef.current);
    }
    switch (event.type) {
      case "session_settings": {
        if ((ctx.executionEngine !== "codex" && ctx.executionEngine !== "acp") || !ctx.sessionIdRef.current || event.sessionId !== ctx.sessionIdRef.current) break;
        const model = event.model as { provider?: unknown; id?: unknown } | null;
        const expectedProvider = ctx.executionEngine === "acp" ? "antigravity-acp" : "codex";
        const validModel = model?.provider === expectedProvider && typeof model.id === "string" && model.id.trim();
        const level = typeof event.thinkingLevel === "string" ? asConcreteThinkingLevel(event.thinkingLevel) : null;
        const nextModeId = typeof event.modeId === "string" && event.modeId.trim() ? event.modeId.trim() : null;
        const nextModes = Array.isArray(event.availableModes)
          ? (event.availableModes as EngineModeOption[]).filter((m) => m && typeof m.id === "string" && m.id.trim())
          : null;
        const nextTier: CodexServiceTier | null = event.serviceTier === "fast"
          ? "fast"
          : (event.serviceTier === "default" ? "default" : null);
        if (!validModel && !level && !nextModeId && !(nextModes && nextModes.length > 0) && !nextTier) break;
        // A native snapshot owns an existing Codex session. Mark the browser
        // preference as considered for this model so observing another client
        // never writes the saved preference back over the native setting.
        if (ctx.sessionPropIdRef.current === event.sessionId && typeof window !== "undefined") {
          try {
            const preferred = parsePersistedThinkingLevel(window.localStorage.getItem(THINKING_PERSISTENCE_KEY));
            const snapshotModel = validModel ? { provider: expectedProvider, modelId: model!.id as string } : ctx.displayModelSnapshotRef.current.model;
            if (preferred && snapshotModel) ctx.lastThinkingRestoreRef.current = JSON.stringify([
              `session:${event.sessionId}`, `${snapshotModel.provider}:${snapshotModel.modelId}`, preferred,
            ]);
          } catch { /* Storage is optional. */ }
        }
        ctx.settingsEventRevisionRef.current += 1;
        ctx.agentStateRevisionRef.current += 1;
        if (validModel) {
          ctx.setLiveModel({ provider: expectedProvider, modelId: model!.id as string });
          const override = ctx.currentModelOverrideRef.current;
          if (override && override.sid === event.sessionId && !ctx.modelSwitchPendingRef.current) ctx.setCurrentModelOverride(null);
        }
        if (level) ctx.setLiveThinkingLevel(level);
        if (nextModeId) ctx.setEngineModeId?.(nextModeId);
        if (nextModes && nextModes.length > 0) ctx.setAvailableEngineModes?.(nextModes);
        if (nextTier) ctx.setServiceTier?.(nextTier);
        break;
      }
      case "session_history_changed": {
        // Read after this barrier, not a shared flight begun before the final
        // reply was committed. The existing loader owns stale-response guards.
        const sid = ctx.sessionIdRef.current;
        if (sid) void ctx.loadSession(sid, false, false, { force: true });
        break;
      }
      case "session_usage": {
        if (event.sessionId !== ctx.sessionIdRef.current) break;
        const usage=event.usage as SessionUsageSnapshot;
        if (!usage || typeof usage !== "object") break;
        ctx.setContextUsage(usage.contextUsage??null);
        ctx.setData(previous=>previous && previous.sessionId===event.sessionId?{...previous,usage}:previous);
        break;
      }
      case "connected": {
        const sid = ctx.sessionIdRef.current;
        const isInitialConnect = Boolean(sid && ctx.sseConnectedOnceRef && ctx.sseConnectedOnceRef.current !== sid);
        if (sid && ctx.sseConnectedOnceRef) ctx.sseConnectedOnceRef.current = sid;
        if (sid && !isInitialConnect) void ctx.refreshPromptInbox(sid);
        ctx.dispatch({ type: "end" });
        if (!isInitialConnect) ctx.setWebCardsRevision((revision) => revision + 1);
        if (Array.isArray(event.pendingExtensionUiIds)) {
          // The server replays what it still holds right after this event.
          const pending = new Set(event.pendingExtensionUiIds as string[]);
          ctx.setExtensionDialogs((queue) => retainExtensionUiRequests(queue, pending));
          ctx.setExtensionCustomUis((queue) => retainExtensionUiRequests(queue, pending));
        }
        if (event.isStreaming === true || event.isRunning === true) {
          ctx.cancelEventStreamGrace();
          const streamingActive = event.isStreaming === true;
          ctx.sdkAgentActiveRef.current = streamingActive;
          if (event.isPromptRunning === true) ctx.rpcPromptPendingRef.current = true;
          ctx.agentRunningRef.current = true;
          ctx.assistantRunIdentityRef.current = assistantRunIdentityFor(ctx.sessionIdRef.current, ctx.dataRef.current, ctx.activeLeafIdRef.current, ctx.promptRunIdRef.current);
          ctx.setAgentRunning(true);
          ctx.setAgentPhase(streamingActive ? { kind: "waiting_model" } : { kind: "running_command" });
          // The stream snapshot only replays the current message. Completed
          // turns missed while disconnected still belong to native history.
          const sid = ctx.sessionIdRef.current;
          if (sid) {
            void ctx.loadSession(sid);
            void ctx.reconcileAgentState(sid);
          }
        } else if (ctx.agentRunningRef.current && (!ctx.rpcPromptPendingRef.current || (sid && !isStreamingPromptDispatchingForSession(sid)))) {
          // A connected snapshot can reveal that the server is already idle.
          // Keep only a prompt whose POST is still awaiting acceptance alive;
          // once accepted, a post-gap idle handshake must reconcile so a missed
          // prompt_done event still refreshes the completed result automatically.
          if (sid) void ctx.reconcileAgentState(sid);
        } else if (!ctx.agentRunningRef.current && !ctx.rpcPromptPendingRef.current) {
          // Reconnect does not replay turns completed while the tab was away.
          // An idle handshake must validate history even when local state never
          // observed agent_start. Share the existing native loader/flight.
          const sid = ctx.sessionIdRef.current;
          if (sid) void ctx.loadSession(sid, false, true);
        }
        break;
      }
      case "turn_speed_metrics": {
        const metrics = event.metrics as Record<string, unknown> | null | undefined;
        ctx.dispatch({ type: "turn_speed_metrics", metrics: metrics && typeof metrics === "object" ? metrics : null });
        break;
      }
      case "agent_start":
        ctx.cancelEventStreamGrace();
        if (!ctx.rpcPromptPendingRef.current) {
          ctx.promptRunIdRef.current += 1;
        }
        ctx.assistantRunIdentityRef.current = assistantRunIdentityFor(ctx.sessionIdRef.current, ctx.dataRef.current, ctx.activeLeafIdRef.current, ctx.promptRunIdRef.current);
        ctx.sdkAgentActiveRef.current = true;
        ctx.agentRunningRef.current = true;
        ctx.setAgentRunning(true);
        ctx.setAgentPhase({ kind: "waiting_model" });
        ctx.dispatch({ type: "start" });
        break;
      case "agent_end":
        // One logical prompt can emit multiple agent_end events before retrying,
        // compacting, or continuing messages queued by extension handlers.
        // Keep the stream open until prompt_done/agent_settled and the idle grace.
        if (!ctx.agentRunningRef.current) break;
        ctx.setAgentPhase(null);
        ctx.setRetryInfo(null);
        ctx.dispatch({ type: "end" });
        if (ctx.sessionIdRef.current) {
          void ctx.loadSession(ctx.sessionIdRef.current);
          void ctx.reconcileAgentState(ctx.sessionIdRef.current);
        }
        break;
      case "agent_settled": {
        const agentWasActive = ctx.sdkAgentActiveRef.current;
        ctx.sdkAgentActiveRef.current = false;
        if (!agentWasActive) {
          const sid = ctx.sessionIdRef.current;
          if (sid) void ctx.loadSession(sid);
          break;
        }
        // SDK settlement ends this run. The POST promise may still be unwinding;
        // it is not model activity and must not keep Stop / waiting visible.

        const sid = ctx.sessionIdRef.current;
        if (sid && !ctx.stopRequestedRef.current && isStreamingPromptDispatchingForSession(sid)) {
          // The old run ended while this tab is still admitting the next input.
          // Keep the activity surface stable without claiming model execution.
          ctx.setAgentPhase({ kind: "waiting_followup" });
          ctx.setIsCompacting(false);
          void ctx.loadSession(sid);
          break;
        }
        // Pi terminal callbacks carry no task identity. A delayed callback
        // must not settle a follow-up already accepted by the same SDK run.
        if (sid && ctx.executionEngine === "pi" && ctx.agentRunningRef.current) {
          if (ctx.settleAfterRuntimeCheck) void ctx.settleAfterRuntimeCheck(sid, ctx.promptRunIdRef.current);
          else void ctx.reconcileAgentState(sid);
          break;
        }
        const wasRunning = ctx.settleUiStage();
        ctx.setIsCompacting(false);
        if (sid) {
          void ctx.loadSession(sid);
          ctx.scheduleEventStreamClose(sid);
        }
        if (wasRunning) {
          ctx.notifyPromptStage(ctx.promptRunIdRef.current);
        }
        break;
      }
      case "prompt_done":
        {
          const runId = ctx.promptRunIdRef.current;
          const promptWasPending = ctx.rpcPromptPendingRef.current;
          ctx.rpcPromptPendingRef.current = false;
          const continuationSid = ctx.sessionIdRef.current;
          if (continuationSid && ctx.agentRunningRef.current && !ctx.stopRequestedRef.current && !ctx.sdkAgentActiveRef.current && isStreamingPromptDispatchingForSession(continuationSid)) {
            ctx.setAgentPhase({ kind: "waiting_followup" });
            void ctx.loadSession(continuationSid);
            break;
          }
          if (!promptWasPending && ctx.notifiedPromptRunIdRef.current === runId) {
            const sid = ctx.sessionIdRef.current;
            if (sid) void ctx.loadSession(sid);
            break;
          }

          const sid = ctx.sessionIdRef.current;
          if (sid) void ctx.loadSession(sid);
          // An extension-injected agent may already have started before the
          // command's prompt_done. Keep that active stage visible and let its
          // agent_settled event perform the next completion transition.
          if (!ctx.sdkAgentActiveRef.current) {
            if (sid && ctx.executionEngine === "pi" && ctx.agentRunningRef.current) {
              if (ctx.settleAfterRuntimeCheck) void ctx.settleAfterRuntimeCheck(sid, ctx.promptRunIdRef.current);
              else void ctx.reconcileAgentState(sid);
            } else {
              ctx.settleUiStage();
              ctx.notifyPromptStage(runId);
              if (sid) ctx.scheduleEventStreamClose(sid);
            }
          } else if (sid) {
            // prompt_done can survive a lost agent_settled event. Verify the
            // runtime so its stale SDK flag cannot leave Stop visible; a real
            // extension continuation still reports busy and stays active.
            void ctx.reconcileAgentState(sid);
          }
        }
        break;
      case "prompt_error":
        ctx.addNotice({ type: "error", message: (event.errorMessage as string | undefined) ?? "操作未完成，请查看处理方式。" });
        break;
      case "extension_error":
        ctx.addNotice({
          type: "error",
          message: (event.error as string | undefined) ?? "扩展操作未完成，请查看处理方式。",
        });
        break;
      case "message_start":
      case "message_update": {
        // Ignore streaming events arriving after this run already finished
        // (e.g. SSE data buffered while the tab was frozen, flushed after
        // reconcile) — they would resurrect a ghost streaming bubble.
        if (!ctx.agentRunningRef.current) break;
        // Transcript system messages (prompt and tool loadout) are filtered
        // server-side; keep them out of the chat should one arrive.
        if (isSystemMessageEvent(event)) break;
        if (event.type === "message_start") {
          const msg = event.message as AgentMessage | undefined;
          if (msg?.role === "user") break;
          if (msg?.role === "assistant") {
            streamingFirstTokenByMessagesRef.delete(ctx.messagesRef);
            ctx.dispatch({ type: "snapshot", message: msg });
            if (msg.content.length > 0) ctx.setAgentPhase(null);
          } else if (msg) {
            ctx.setAgentPhase(null);
          }
        } else {
          const delta = event.assistantMessageEvent as ClientAssistantMessageEvent | undefined;
          if (delta) {
            if (
              !streamingFirstTokenByMessagesRef.has(ctx.messagesRef)
              && (delta.type === "text_delta" || delta.type === "thinking_delta" || delta.type === "toolcall_delta")
              && Boolean(delta.delta)
            ) {
              streamingFirstTokenByMessagesRef.set(ctx.messagesRef, Date.now());
            }
            ctx.dispatch({ type: "delta", event: delta });
            if (delta.type !== "toolcall_start" && delta.type !== "toolcall_delta") {
              ctx.setAgentPhase(null);
            }
          }
        }
        // Live-follow the streaming output only when the user is already near
        // the bottom of the message list. If they scrolled up, leave them there.
        if (!ctx.pendingScrollToUserRef.current && ctx.isNearBottomRef.current && ctx.liveFollowFrameRef.current === null) {
          // Defer the scroll so React has time to update the DOM with the new
          // streaming content; otherwise scrollIntoView may target stale layout.
          ctx.liveFollowFrameRef.current = requestAnimationFrame(() => {
            ctx.liveFollowFrameRef.current = null;
            const container = ctx.scrollContainerRef.current;
            if (container && container.scrollTop < ctx.previousScrollTopRef.current) {
              ctx.isNearBottomRef.current = false;
              ctx.previousScrollTopRef.current = container.scrollTop;
              return;
            }
            if (ctx.isNearBottomRef.current) ctx.scrollToBottom("auto");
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
        if (!ctx.agentRunningRef.current && completed?.role !== "user") {
          const sid = ctx.sessionIdRef.current;
          if (completed?.role === "custom") {
            const hidden = typeof isHiddenCustomMessage === "function"
              ? isHiddenCustomMessage(completed)
              : completed.display === false;
            if (!hidden && sid) {
              if (!sid.startsWith("codex:") && typeof ctx.idleMessageReadsRef !== "undefined" && ctx.idleMessageReadsRef.current) {
                ctx.idleMessageReadsRef.current(sid);
              } else {
                void ctx.loadSession(sid);
              }
            }
            break;
          }
          if (sid) void ctx.loadSession(sid);
          break;
        }
        if (isSystemMessageEvent(event)) break;
        if (completed && completed.role === "user") {
          // The bubble and authoritative queue snapshot share the same React
          // update batch; do not infer consumption from text (duplicates/images).
          if (event.queuedMessages !== undefined) {
            ctx.setQueuedMessages(normalizeQueuedMessages(event.queuedMessages as QueuedMessages));
          }
          // Delivered steering/follow-up messages surface here as user
          // messages. The run's initial prompt also emits one, but handleSend
          // already appended it optimistically. Consume only the still-adjacent
          // optimistic bubble; later same-text queue deliveries must render.
          const delivered = normalizeToolCalls(completed);
          const requestId = matchingEventAttempt && typeof event.requestId === "string" ? event.requestId : undefined;
          bindUserMessageIdentity(delivered, { requestId, sessionId: ctx.sessionIdRef.current ?? undefined, awaitingHistory: true, entryId: typeof event.entryId === "string" ? event.entryId : undefined });
          if (!codexEvent && eventSid && requestId && typeof event.entryId === "string") {
            void recordObservedPiUserEntry(eventSid, requestId, event.entryId, delivered).catch(() => { /* Keep the original when observation cannot be saved. */ });
          }
          const pending = ctx.optimisticUserMessageRef.current;
          const ownsEcho = pending && (!codexEvent || matchingEventAttempt) && (pending.requestId ? pending.requestId === requestId : !requestId);
          if (ownsEcho) ctx.optimisticUserMessageRef.current = null;
          if (!ownsEcho && (typeof ctx.isNearBottomRef === "undefined" || ctx.isNearBottomRef.current)) {
            // Steering/follow-up delivery is a new user turn too. The initial
            // prompt already acquired its scroll intent in handleSend, and a
            // detached reader stays at their current reading position.
            ctx.pendingScrollToUserRef.current = true;
            ctx.setPromptAnchorActive(true);
            ctx.setPromptScrollRevision((revision) => revision + 1);
          }
          ctx.setMessages((prev) => reconcileDeliveredUserEntry(prev, delivered, ownsEcho ? pending : null));
        } else if (completed) {
          const notices = Array.isArray(event.transcriptNotices) ? event.transcriptNotices as TranscriptNotice[] : undefined;
          let delivered = typeof withTranscriptNotices === "function" ? withTranscriptNotices(normalizeToolCalls(completed), notices) : normalizeToolCalls(completed);
          if (delivered.role === "assistant") {
            const firstTokenAt = streamingFirstTokenByMessagesRef.get(ctx.messagesRef);
            streamingFirstTokenByMessagesRef.delete(ctx.messagesRef);
            const startedAt = typeof delivered.timestamp === "number" && Number.isFinite(delivered.timestamp) ? delivered.timestamp : 0;
            const completedAt = delivered.completedAt === undefined ? Date.now() : Number(delivered.completedAt);
            const patch: Partial<typeof delivered> = {};
            if (delivered.completedAt === undefined && (startedAt <= 0 || completedAt >= startedAt)) {
              patch.completedAt = completedAt;
            }
            if (
              delivered.firstTokenAt === undefined
              && typeof firstTokenAt === "number"
              && firstTokenAt > startedAt
              && (!Number.isFinite(completedAt) || completedAt <= 0 || firstTokenAt <= completedAt)
            ) {
              patch.firstTokenAt = firstTokenAt;
            }
            if (Object.keys(patch).length > 0) {
              delivered = { ...delivered, ...patch };
            }
          }
          const run = ctx.assistantRunIdentityRef.current;
          if (delivered.role === "assistant" && typeof event.entryId === "string"
            && run && run.sessionId === ctx.sessionIdRef.current && run.runId === ctx.promptRunIdRef.current
            && run.leafId === ctx.activeLeafIdRef.current) {
            bindLiveAssistantMessage(delivered, { ...run, entryId: event.entryId });
          }
          if (!ctx.messagesRef.current.includes(delivered)) ctx.messagesRef.current = [...ctx.messagesRef.current, delivered];
          ctx.setMessages((prev) => prev.includes(delivered) ? prev : [...prev, delivered]);
          if (completed.role === "toolResult") {
            ctx.setActiveToolResults((prev) => {
              if (!prev.has(completed.toolCallId)) return prev;
              const next = new Map(prev);
              next.delete(completed.toolCallId);
              return next;
            });
          }
        }
        ctx.dispatch({ type: "end" });
        // A terminal answer is already available. Only real tool/start events
        // can announce the next phase; message completion is not a new request.
        if (ctx.agentRunningRef.current) ctx.setAgentPhase(completed?.role === "assistant" ? null : { kind: "waiting_model" });
        break;
      }
      case "tool_execution_start": {
        // A call a tool made itself (a codemode script's) belongs to its
        // parent's card; listed here it would show as a top-level running tool,
        // and a call cut off by its script can end after the parent did.
        if (isNestedToolExecutionEvent(event)) break;
        const id = event.toolCallId as string;
        const name = event.toolName as string;
        if (isPhoneToolName(name)) {
          const rawArgs = (event as { args?: Record<string, unknown> }).args;
          emitPhoneToolActive({
            sessionId: ctx.sessionIdRef.current ?? null,
            toolName: name,
            touchHint: extractPhoneTouchHint(name, rawArgs),
            timestamp: Date.now(),
          });
        }
        ctx.setAgentPhase((prev) => {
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
          ctx.setActiveToolResults((prev) => {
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
        ctx.setAgentPhase((prev) => {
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
        ctx.setActiveToolResults((prev) => {
          const next = new Map(prev);
          next.set(id, completeActiveToolResult(prev.get(id), {
            toolCallId: id,
            toolName: event.toolName as string | undefined,
            isError: event.isError as boolean | undefined,
          }));
          return next;
        });
        ctx.setAgentPhase((prev) => {
          if (prev?.kind !== "running_tools") return prev;
          const tools = prev.tools.filter((t) => t.id !== id);
          if (tools.length === 0) return { kind: "waiting_model" };
          return { kind: "running_tools", tools };
        });
        break;
      }
      case "prompt_inbox_changed": {
        const sid = ctx.sessionIdRef.current;
        if (sid) void ctx.refreshPromptInbox(sid);
        break;
      }
      case "prompt_delivery": {
        const sid = ctx.sessionIdRef.current;
        const requestId = event.requestId;
        if (!sid || typeof requestId !== "string" || !matchingEventAttempt) break;
        const receipt = event.receipt as { status?: string; entryId?: string; clientAttemptId?: string } | undefined;
        if (receipt?.status === "committed" && typeof receipt.entryId === "string") {
          const entryId = receipt.entryId;
          ctx.setMessages((prev) => reconcileUserReceipt(prev, requestId, entryId));
        }
        if (typeof receipt?.status === "string") reconcileObservedPromptSubmission(requestId, { status: receipt.status, clientAttemptId: receipt.clientAttemptId }, sid);
        break;
      }
      case "queue_update":
        ctx.setQueuedMessages({
          steering: [...((event.steering as string[] | undefined) ?? [])],
          followUp: [...((event.followUp as string[] | undefined) ?? [])],
          ...(Array.isArray(event.deliveryStates) ? { deliveryStates: event.deliveryStates as QueuedMessages["deliveryStates"] } : {}),
          ...(event.requestIds ? { requestIds: event.requestIds as QueuedMessages["requestIds"] } : {}),
          ...(event.queueTokens ? { queueTokens: event.queueTokens as QueuedMessages["queueTokens"] } : {}),
        });
        break;
      case "auto_retry_start":
        ctx.setMessages((prev) => markLatestAssistantRetryAttempt(prev));
        ctx.setRetryInfo({ attempt: event.attempt as number, maxAttempts: event.maxAttempts as number, errorMessage: event.errorMessage as string | undefined });
        break;
      case "auto_retry_end":
        ctx.setRetryInfo(null);
        break;
      case "auto_compaction_start":
      case "compaction_start":
        if (event.background === true) break;
        ctx.setIsCompacting(true);
        ctx.setCompactError(null);
        ctx.setCompactResult(null);
        break;
      case "auto_compaction_end":
      case "compaction_end":
        if (event.background === true) {
          if (!event.errorMessage && !event.aborted && ctx.sessionIdRef.current) {
            ctx.loadSession(ctx.sessionIdRef.current);
          }
          break;
        }
        ctx.setIsCompacting(false);
        if (event.errorMessage) {
          ctx.setCompactError(event.errorMessage as string);
          ctx.setCompactResult(null);
        } else if (!event.aborted) {
          ctx.setCompactResult(readCompactResult(event.result, (event.reason as string | undefined) ?? "auto"));
          if (ctx.sessionIdRef.current) ctx.loadSession(ctx.sessionIdRef.current);
        }
        break;
      case "extension_ui_request":
        ctx.handleExtensionUiRequest(event as ExtensionUiRequest);
        break;
      case "extension_ui_closed":
        ctx.dispatchNotice({ type: "remove", id: event.id as string });
        ctx.setExtensionDialogs((queue) => removeExtensionUiRequest(queue, event.id as string));
        ctx.setExtensionCustomUis((queue) => removeExtensionUiRequest(queue, event.id as string));
        break;
    }
}
