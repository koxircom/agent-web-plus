import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import { AgentCommandError, isPromptRejectedError, sendAgentCommand } from "@/lib/agent-client";
import { confirmPromptRecoveryStored, getPendingPromptSubmissions, releasePromptSubmission, type PendingPromptSubmission } from "@/lib/prompt-submissions";
import { waitForPromptPreparation } from "@/lib/prompt-preparation";
import { bindUserMessageIdentity, type LiveAssistantRunIdentity, type OptimisticUserMessage } from "@/lib/prompt-recovery";
import { migrateIdentifiedDraft, restoreDraftSubmission, type ComposerFileRecovery } from "@/lib/draft-store";
import { pendingSessionInfo } from "@/lib/session-catalog-client";
import { bumpSessionEpoch } from "@/lib/session-sync-client";
import type { streamReducer } from "@/lib/streaming-message";
import type { AgentMessage, SessionInfo } from "@/lib/types";
import { isSwarmCommandText } from "@/lib/swarm-command";
import {
  assistantRunIdentityFor,
  type AgentPhase,
  type AttachedImage,
  type ChatInputHandle,
  type NoticeType,
  type SelectedModel,
  type SessionData,
} from "./session-types-and-utils";

export interface SessionSendContext {
  restoreSubmission: (text: string, images?: AttachedImage[], targetKey?: string, files?: ComposerFileRecovery["files"]) => void;
  composerDraftKey: string | undefined;
  agentRunningRef: MutableRefObject<boolean>;
  bashRunningRef: MutableRefObject<boolean>;
  executeBashRef: { current: ((cmd: string, excluded: boolean) => Promise<void> | undefined) | null | undefined };
  isNew: boolean;
  newSessionDraftKey: string | null;
  newSessionCwd: string | null;
  onSessionSubmissionChange?: (draftKey: string, session: SessionInfo | null) => void;
  onPendingSessionRejected?: (sessionId: string) => void;
  sessionIdRef: MutableRefObject<string | null>;
  promptRunIdRef: MutableRefObject<number>;
  cancelEventStreamGrace: () => void;
  rpcPromptPendingRef: MutableRefObject<boolean>;
  optimisticUserMessageRef: MutableRefObject<OptimisticUserMessage | null>;
  entryIdsRef: MutableRefObject<string[]>;
  setMessages: Dispatch<SetStateAction<AgentMessage[]>>;
  assistantRunIdentityRef: MutableRefObject<LiveAssistantRunIdentity | null>;
  dataRef: MutableRefObject<SessionData | null>;
  activeLeafIdRef: MutableRefObject<string | null>;
  setAgentRunning: Dispatch<SetStateAction<boolean>>;
  setAgentPhase: Dispatch<SetStateAction<AgentPhase | null>>;
  dispatch: Dispatch<Parameters<typeof streamReducer>[1]>;
  pendingScrollToUserRef: MutableRefObject<boolean>;
  setPromptAnchorActive: Dispatch<SetStateAction<boolean>>;
  setPromptScrollRevision: Dispatch<SetStateAction<number>>;
  preparationRef: MutableRefObject<AbortController | null>;
  stopRequestedRef: MutableRefObject<boolean>;
  setStopRequested: Dispatch<SetStateAction<boolean>>;
  stopInFlightRef: MutableRefObject<Promise<unknown> | null>;
  addNotice: (notice: { id?: string; message: string; type?: NoticeType; recovery?: "session"; error?: unknown }) => void;
  newSessionModelOverrideRef: MutableRefObject<SelectedModel | null>;
  ensuringNewSessionRef: MutableRefObject<Promise<string | null> | null>;
  ensureNewSession: () => Promise<string | null>;
  executionEngine: "pi" | "codex" | "acp";
  pendingNewSessionSettingsPromiseRef: MutableRefObject<Promise<unknown> | null>;
  setPendingModel: Dispatch<SetStateAction<SelectedModel | null>>;
  maintainEventsConnected: (sid: string) => void;
  chatInputRef: RefObject<ChatInputHandle | null> | undefined;
  promoteNewSession: (phase?: number, initialText?: string) => void;
  reconcileAgentState: (sid: string) => Promise<void>;
  session: SessionInfo | null;
  waitForPromptSettlement: (sid: string, runId: number) => Promise<void>;
  sessionHookMountedRef: MutableRefObject<boolean>;
  newSessionPromotedRef: MutableRefObject<boolean>;
  resolveComposerDraftKey: (key: string | undefined) => string | undefined;
  loadSession: (sid: string, showLoading?: boolean, includeState?: boolean) => Promise<unknown>;
  closeEvents: () => void;
  restoreRejectedIdentity: (row: PendingPromptSubmission) => Promise<boolean>;
}

export async function runSessionSendAction(
  message: string,
  images: AttachedImage[] | undefined,
  recovery: ComposerFileRecovery | undefined,
  ctx: SessionSendContext,
): Promise<void> {
    const trimmedMessage = message.trim();
    if (!trimmedMessage && !images?.length) return;
    const restoreOriginal = () => recovery
      ? ctx.restoreSubmission(recovery.text, images, ctx.composerDraftKey, recovery.files)
      : ctx.restoreSubmission(message, images, ctx.composerDraftKey);
    if (ctx.agentRunningRef.current || ctx.bashRunningRef.current) {
      restoreOriginal();
      return;
    }
    const isSlashCommandPrompt = !images?.length && (trimmedMessage.startsWith("/") || isSwarmCommandText(trimmedMessage));

    const isBashCommand = !images?.length && trimmedMessage.startsWith("!");
    if (isBashCommand) {
      const isExcluded = trimmedMessage.startsWith("!!");
      const bashCmd = (isExcluded ? trimmedMessage.slice(2) : trimmedMessage.slice(1)).trim();
      if (!bashCmd) {
        restoreOriginal();
        return;
      }
      await ctx.executeBashRef.current?.(bashCmd, isExcluded);
      return;
    }

    const sourceDraftKey = ctx.isNew ? ctx.newSessionDraftKey : null;
    if (sourceDraftKey && ctx.newSessionCwd) {
      ctx.onSessionSubmissionChange?.(sourceDraftKey, pendingSessionInfo(sourceDraftKey, ctx.newSessionCwd, sourceDraftKey, message));
    }
    if (ctx.sessionIdRef.current) bumpSessionEpoch(ctx.sessionIdRef.current);
    const promptRunId = ctx.promptRunIdRef.current + 1;
    ctx.cancelEventStreamGrace();
    ctx.rpcPromptPendingRef.current = true;

    const imageBlocks = images?.map((img) => ({ type: "image" as const, source: { type: "base64" as const, media_type: img.mimeType, data: img.data } }));
    const userMsg: AgentMessage = {
      role: "user",
      content: imageBlocks?.length
        ? [...(message.trim() ? [{ type: "text" as const, text: message }] : []), ...imageBlocks]
        : message,
      timestamp: Date.now(),
    };
    ctx.optimisticUserMessageRef.current = { sessionId: ctx.sessionIdRef.current, message: userMsg, precedingEntryIds: ctx.entryIdsRef.current };
    let registeredRequestId: string | undefined;
    const onPromptRegistered = ({ requestId, clientAttemptId }: { requestId: string; clientAttemptId?: string }) => {
      registeredRequestId = requestId;
      const pending = ctx.optimisticUserMessageRef.current;
      if (pending?.message === userMsg) {
        pending.requestId = requestId;
        pending.clientAttemptId = clientAttemptId;
        bindUserMessageIdentity(userMsg, { requestId });
      }
    };
    ctx.setMessages((prev) => [...prev, userMsg]);
    ctx.promptRunIdRef.current = promptRunId;
    ctx.assistantRunIdentityRef.current = assistantRunIdentityFor(ctx.sessionIdRef.current, ctx.dataRef.current, ctx.activeLeafIdRef.current, promptRunId);
    ctx.agentRunningRef.current = true;
    ctx.setAgentRunning(true);
    ctx.setAgentPhase(isSlashCommandPrompt ? { kind: "running_command" } : { kind: "waiting_model" });
    ctx.dispatch({ type: "start" });
    ctx.pendingScrollToUserRef.current = true;
    ctx.setPromptAnchorActive(true);
    ctx.setPromptScrollRevision((revision) => revision + 1);

    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    let sentSessionId: string | null = null;
    let promptRequestStarted = false;
    let migrationFailedBeforeDispatch = false;
    const preparation = new AbortController();
    ctx.preparationRef.current = preparation;
    ctx.stopRequestedRef.current = false;
    ctx.setStopRequested(false);
    const prepare = <T,>(operation: Promise<T>) => waitForPromptPreparation(operation, preparation.signal);
    const onPriorAdmission = (status: string) => {
      // A staging readback can reveal an earlier admission for this exact ID.
      // It is no longer safe to treat the request as definitely unsent.
      ctx.preparationRef.current = null;
      promptRequestStarted = true;
      if (preparation.signal.aborted && sentSessionId && !ctx.stopInFlightRef.current
          && ["pending", "accepted", "unconfirmed", "unknown", "committed"].includes(status)) {
        const operation = sendAgentCommand<void>(sentSessionId, { type: "abort" }).catch((error) => {
          ctx.stopRequestedRef.current = false;
          ctx.setStopRequested(false);
          ctx.addNotice({ type: "error", message: "停止请求未确认，请重试。", error });
        });
        ctx.stopInFlightRef.current = operation;
        void operation.finally(() => { if (ctx.stopInFlightRef.current === operation) ctx.stopInFlightRef.current = null; });
      }
    };

    try {
      if (ctx.isNew && ctx.newSessionCwd) {
        const selectedModel = ctx.newSessionModelOverrideRef.current;
        const existingSid = ctx.sessionIdRef.current ?? await prepare(ctx.ensuringNewSessionRef.current ?? Promise.resolve(null));
        const sid = existingSid ?? await prepare(ctx.ensureNewSession());

        if (!sid) throw new Error("Unable to create a session for the prompt");
        sentSessionId = sid;
        ctx.assistantRunIdentityRef.current = assistantRunIdentityFor(sid, ctx.dataRef.current, ctx.activeLeafIdRef.current, promptRunId);
        if (ctx.optimisticUserMessageRef.current?.message === userMsg) ctx.optimisticUserMessageRef.current.sessionId = sid;
        if (sourceDraftKey) ctx.onSessionSubmissionChange?.(sourceDraftKey, pendingSessionInfo(sourceDraftKey, ctx.newSessionCwd, sid, message));

        if (ctx.executionEngine === "codex") {
          let settings;
          do {
            settings = ctx.pendingNewSessionSettingsPromiseRef.current;
            if (settings) await prepare(settings);
          } while (settings !== ctx.pendingNewSessionSettingsPromiseRef.current);
        }

        if (selectedModel && ctx.executionEngine !== "codex") {
          ctx.setPendingModel(selectedModel);
          if (existingSid) {
            await prepare(sendAgentCommand(sid, { type: "set_model", provider: selectedModel.provider, modelId: selectedModel.modelId }));
          }
        }
        if (ctx.sessionHookMountedRef.current) ctx.maintainEventsConnected(sid);
        bumpSessionEpoch(sid);
        const result = await sendAgentCommand<{ stopped?: boolean } | null>(sid, {
          type: "prompt",
          message,
          ...(piImages?.length ? { images: piImages } : {}),
        }, { sessionRecovery:{cwd:ctx.newSessionCwd,executionEngine:ctx.executionEngine}, composerRecovery: recovery, onPromptRegistered, onPriorAdmission, beforeDispatch: async () => {
          preparation.signal.throwIfAborted();
          const input = ctx.chatInputRef?.current;
          let migrated = false;
          if (sourceDraftKey) {
            if (ctx.sessionHookMountedRef.current && input) {
              migrated = await input.migrateDraft(sourceDraftKey, sid);
            } else if (!ctx.sessionHookMountedRef.current) {
              // The user already navigated away (e.g. clicked + New Session)
              // while this new session was initializing. Migrate the detached
              // draft directly in storage so the prompt still dispatches.
              migrated = Boolean(await migrateIdentifiedDraft(sourceDraftKey, sid));
            }
          }
          if (!migrated) {
            migrationFailedBeforeDispatch = true;
            throw new Error("会话草稿迁移尚未确认；原始提交已保留，未发送。请勿重复发送。");
          }
          // The move is atomic but cannot be cancelled halfway through. Wait
          // for it to settle, then fence a Stop before admitting the prompt.
          preparation.signal.throwIfAborted();
          // Durable outbox and atomic draft ownership precede navigation and POST.
          ctx.promoteNewSession(0, message);
        }, onDispatch: () => {
          preparation.signal.throwIfAborted();
          ctx.preparationRef.current = null;
          promptRequestStarted = true;
        } });
        ctx.promoteNewSession(1, message);
        if (result?.stopped) await ctx.reconcileAgentState(sid);
      } else if (ctx.session) {
        sentSessionId = ctx.session.id;
        ctx.assistantRunIdentityRef.current = assistantRunIdentityFor(ctx.session.id, ctx.dataRef.current, ctx.activeLeafIdRef.current, promptRunId);
        ctx.maintainEventsConnected(ctx.session.id);
        bumpSessionEpoch(ctx.session.id);
        const result = await sendAgentCommand<{ stopped?: boolean } | null>(ctx.session.id, {
          type: "prompt",
          message,
          ...(piImages?.length ? { images: piImages } : {}),
        }, { composerRecovery: recovery, onPromptRegistered, onPriorAdmission, onDispatch: () => {
          preparation.signal.throwIfAborted();
          ctx.preparationRef.current = null;
          promptRequestStarted = true;
        } });
        if (result?.stopped) await ctx.reconcileAgentState(ctx.session.id);
      } else {
        throw new Error("No active session for the prompt");
      }
      if (isSlashCommandPrompt && sentSessionId) {
        void ctx.waitForPromptSettlement(sentSessionId, promptRunId);
      }
    } catch (e) {
      const cancelledBeforeDispatch = preparation.signal.aborted && !promptRequestStarted;
      const isPreDispatchStop = Boolean((e as { preDispatchStop?: boolean })?.preDispatchStop);
      if (!cancelledBeforeDispatch && !isPreDispatchStop) console.error("Failed to send message:", e);
      if (e instanceof AgentCommandError && e.code === "prompt_cancelled_unstored") {
        const retained = registeredRequestId && sentSessionId && getPendingPromptSubmissions().some(row => row.sessionId === sentSessionId && row.requestId === registeredRequestId);
        if (retained) {
          const target = (promptRequestStarted ? sentSessionId : sourceDraftKey) ?? ctx.composerDraftKey ?? undefined;
          if (!ctx.sessionHookMountedRef.current && !ctx.newSessionPromotedRef.current && target === ctx.newSessionDraftKey && target) {
            restoreDraftSubmission(ctx.resolveComposerDraftKey(target) ?? target, recovery?.text ?? message, images, recovery?.files);
          } else {
            ctx.restoreSubmission(recovery?.text ?? message, images, target, recovery?.files);
          }
        }
        ctx.rpcPromptPendingRef.current = false;
        ctx.setMessages((prev) => prev.filter((item) => item !== userMsg));
        if (ctx.optimisticUserMessageRef.current?.message === userMsg) ctx.optimisticUserMessageRef.current = null;
        ctx.addNotice({ type: "warning", message: e.message });
        if (sentSessionId) void ctx.reconcileAgentState(sentSessionId);
        return;
      }
      if (e instanceof AgentCommandError && e.code === "prompt_recalled") {
        ctx.rpcPromptPendingRef.current = false;
        ctx.setMessages((prev) => prev.filter((item) => item !== userMsg));
        if (ctx.optimisticUserMessageRef.current?.message === userMsg) ctx.optimisticUserMessageRef.current = null;
        ctx.addNotice({ type: "info", message: e.message });
        if (sentSessionId) void ctx.reconcileAgentState(sentSessionId);
        return;
      }
      const definitivelyRejected = !promptRequestStarted || isPromptRejectedError(e);
      // A transport/proxy failure after dispatch is ambiguous: the server may
      // have accepted the prompt before the response was lost. Keep SSE alive
      // until server state confirms the run is idle.
      if (!definitivelyRejected && sentSessionId) {
        // Unknown delivery must stay visible, not look like a successful send
        // followed by silence. Keep the original and reconcile read-only.
        ctx.addNotice({ type: "warning", message: "发送结果待确认，原消息已保留，未重复发送。请查看待确认消息。", error: e });
        void ctx.waitForPromptSettlement(sentSessionId, promptRunId);
        return;
      }
      if (cancelledBeforeDispatch) {
        if (registeredRequestId) {
          // The client already retained this exact original. Do not create a
          // second server submission or release it while draft ownership settles.
          ctx.rpcPromptPendingRef.current = false;
          ctx.agentRunningRef.current = false;
          ctx.setAgentRunning(false);
          ctx.stopRequestedRef.current = false;
          ctx.setStopRequested(false);
          ctx.setAgentPhase(null);
          ctx.dispatch({ type: "end" });
          if (ctx.isNew) ctx.promoteNewSession(0, message);
          const retained = sentSessionId && getPendingPromptSubmissions().find(row => row.sessionId === sentSessionId && row.requestId === registeredRequestId);
          const confirmed = retained && sentSessionId && (retained.status === "staged" || await confirmPromptRecoveryStored(sentSessionId, registeredRequestId));
          if (!confirmed) {
            ctx.addNotice({ type: "warning", message: "已停止发送，原文状态尚未确认；请先核对，勿重复发送。" });
          } else if (retained.composerRecoveryMemoryOnly || (retained.status === "staged" && retained.composerRecovery)) {
            ctx.addNotice({ type: "warning", message: "已停止发送，原文已保留；附件卡片仅在当前页面，关闭或刷新前请先核对。" });
          } else {
            ctx.addNotice({ type: "info", message: "已停止发送，原文已保留；请在已保留消息中核对。" });
          }
          ctx.closeEvents();
          return;
        }
        if (isPromptRejectedError(e)) {
          // Neither local retention nor server staging was confirmed. The
          // prompt was not dispatched, so restore the submitted input instead
          // of claiming a backup or creating a second server-side original.
          if (sourceDraftKey) ctx.onSessionSubmissionChange?.(sourceDraftKey, null);
          ctx.setMessages((prev) => prev.filter((item) => item !== userMsg));
          ctx.optimisticUserMessageRef.current = null;
          restoreOriginal();
          ctx.rpcPromptPendingRef.current = false;
          ctx.agentRunningRef.current = false;
          ctx.setAgentRunning(false);
          ctx.stopRequestedRef.current = false;
          ctx.setStopRequested(false);
          ctx.setAgentPhase(null);
          ctx.dispatch({ type: "end" });
          ctx.addNotice({ type: "warning", message: "已停止发送，内容已退回输入框；备份未确认。" });
          ctx.closeEvents();
          return;
        }
        // Stop cancels execution, not the submitted message. Finish only session
        // creation and retain it natively; never reconnect or replay the prompt.
        try {
          const sid = sentSessionId ?? ctx.sessionIdRef.current ?? await ctx.ensuringNewSessionRef.current;
          if (!sid) throw new Error("尚未建立会话，消息已退回输入框。");
          const retainRequestId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function"
              ? (() => {
                  const b = crypto.getRandomValues(new Uint8Array(16));
                  b[6] = (b[6] & 0x0f) | 0x40;
                  b[8] = (b[8] & 0x3f) | 0x80;
                  const h = Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
                  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
                })()
              : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
          await sendAgentCommand(sid, {
            type: "retain_stopped_prompt", requestId: retainRequestId, message,
            ...(piImages?.length ? { images: piImages } : {}),
          });
          if (ctx.optimisticUserMessageRef.current?.message === userMsg) ctx.optimisticUserMessageRef.current = null;
          ctx.rpcPromptPendingRef.current = false;
          ctx.agentRunningRef.current = false;
          ctx.setAgentRunning(false);
          ctx.stopRequestedRef.current = false;
          ctx.setStopRequested(false);
          ctx.setAgentPhase(null);
          ctx.dispatch({ type: "end" });
          if (ctx.isNew) ctx.promoteNewSession(1, message);
          await ctx.loadSession(sid);
          ctx.closeEvents();
          return;
        } catch (saveError) {
          ctx.addNotice({ type: "error", message: `停止后保存消息失败，内容已退回输入框：${saveError instanceof Error ? saveError.message : String(saveError)}` });
        }
      }
      if (ctx.preparationRef.current === preparation) ctx.preparationRef.current = null;
      if (sourceDraftKey) ctx.onSessionSubmissionChange?.(sourceDraftKey, null);
      ctx.rpcPromptPendingRef.current = false;
      ctx.setMessages((prev) => {
        const optimisticIndex = prev.lastIndexOf(userMsg);
        return optimisticIndex === -1
          ? prev
          : [...prev.slice(0, optimisticIndex), ...prev.slice(optimisticIndex + 1)];
      });
      const retainedOriginal = registeredRequestId && sentSessionId
        ? getPendingPromptSubmissions().find(row => row.requestId === registeredRequestId && row.sessionId === sentSessionId) : undefined;
      if (migrationFailedBeforeDispatch && !promptRequestStarted && !cancelledBeforeDispatch) {
        if (retainedOriginal && retainedOriginal.status !== "staged") {
          restoreOriginal();
          releasePromptSubmission(retainedOriginal.requestId, retainedOriginal.sessionId, retainedOriginal.clientAttemptId);
          ctx.addNotice({ type: "warning", message: "新建会话初始化未完成，内容已退回输入框，请重试发送。" });
        } else {
          if (!retainedOriginal) restoreOriginal();
          ctx.addNotice({ type: "warning", message: "会话草稿迁移尚未确认；原始提交已保留，未发送。请勿重复发送。" });
        }
      } else {
        if (isPreDispatchStop) {
          ctx.addNotice({ type: "info", message: "已停止发送，内容已退回输入框" });
        } else if (!cancelledBeforeDispatch) {
          ctx.addNotice({ type: "error", message: e instanceof Error ? e.message : String(e), error: e });
        }
        let restoredAndReleased = false;
        if (retainedOriginal) {
          if (await ctx.restoreRejectedIdentity(retainedOriginal)) {
            releasePromptSubmission(retainedOriginal.requestId, retainedOriginal.sessionId, retainedOriginal.clientAttemptId);
            restoredAndReleased = true;
          }
        } else if (!registeredRequestId) {
          restoreOriginal();
          restoredAndReleased = true;
        } else ctx.addNotice({ type: "warning", message: "原始提交状态尚未核实，未重复恢复或发送。" });
        if (
          restoredAndReleased
          && ctx.isNew
          && sentSessionId
          && !cancelledBeforeDispatch
          && isPromptRejectedError(e)
          && !getPendingPromptSubmissions().some((item) => item.sessionId === sentSessionId)
        ) {
          ctx.optimisticUserMessageRef.current = null;
          ctx.agentRunningRef.current = false;
          ctx.closeEvents();
          ctx.setAgentRunning(false);
          ctx.setAgentPhase(null);
          ctx.dispatch({ type: "end" });
          ctx.onPendingSessionRejected?.(sentSessionId);
          return;
        }
      }
      ctx.optimisticUserMessageRef.current = null;
      if (isPreDispatchStop) {
        ctx.agentRunningRef.current = false;
        ctx.setAgentRunning(false);
        ctx.stopRequestedRef.current = false;
        ctx.setStopRequested(false);
        ctx.setAgentPhase(null);
        ctx.dispatch({ type: "end" });
        if (sentSessionId) {
          void ctx.reconcileAgentState(sentSessionId);
        } else {
          ctx.closeEvents();
        }
        return;
      }
      // Rejection only describes this submission. Another tab or an event we
      // missed may still have a real run active for the same session, so keep
      // its SSE connection until server state says the wrapper is idle.
      if (sentSessionId && !cancelledBeforeDispatch && (promptRequestStarted || !ctx.isNew)) {
        void ctx.reconcileAgentState(sentSessionId);
        return;
      }
      ctx.agentRunningRef.current = false;
      ctx.closeEvents();
      ctx.setAgentRunning(false);
      ctx.setAgentPhase(null);
      ctx.dispatch({ type: "end" });
    } finally {
      if (ctx.preparationRef.current === preparation) ctx.preparationRef.current = null;
    }
}
