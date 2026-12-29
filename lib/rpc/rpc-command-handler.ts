import { createHash } from 'node:crypto';
import { maintenanceHold, localMemoryActivitySummary } from "../maintenance-hold";
import { windowsComposerFactory, preferWindowsComposerRuntime } from "../windows-composer-runtime";
import { linuxComposerFactory, preferLinuxComposerRuntime } from "../linux-composer-runtime";
import { createTaskTiming, type TaskTiming } from "../task-timing";
import { createLearningRecallExtension, reviewCompletedLearning } from "../learning-runtime";
import { captureSessionCheckpointBestEffort } from "../git-checkpoint";
import { getDurableRunJournal, type DurableRunMode } from "../durable-run-journal";
import { createJournalCommandAdapter, enrichDurableDispatchWithSidecar, executeDurableSlashCommand, isDurableCommandText, submitSidecarTaskGuarded, type GuardedSidecarSubmitOutcome } from "../durable-command";
import { collectUnseededEntries, DurableEventBridge, readLatestDurableSync, type DurableBridgeSessionManagerLike } from "../durable-event-bridge";
import { getDurableWorkerClient, type DurableConversationStateResponse } from "../durable-worker-client";
import { executeSwarmSlashCommand, isBareSwarmCommandText, isSwarmCommandText } from "../swarm-command";
import { buildDefaultWorkersForGoal, getSwarmOrchestrator } from "../swarm-orchestrator";
import { getBuiltinChainTemplate } from "../swarm-presets";
import { collectStartupIssues, limitStartupNotices } from "../startup-issues";
import { rememberProviderModels } from "../deferred-provider-models";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { clampModelThinkingLevel, type ModelThinkingLevel } from "../model-thinking-level";
import { getPromptReceipt, getUncommittedPromptSubmissions, validPromptRequestId, markPromptDeliveryUnconfirmed, commitPromptDelivery, persistPromptRecoveryBackup, withPromptQueueTransaction } from "../prompt-delivery";
import { ProjectStatusLedger } from "../project-status-ledger";
import {
  getPiCompletionReviewSnapshot,
  markPiCompletionsViewed as markPiReviewRunIdsViewed,
  recordPiRunStarted,
  recordPiRunSettled,
  type PiSettledRunState,
} from "../pi-completion-review-store";
import { createProgressCommentaryExtension } from "../progress-commentary";
import { stripInlineThinkingText } from "../inline-thinking";
import { resolvePostCompactionContextUsage } from "../post-compaction-context";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { createAgentSessionFromServices, createAgentSessionServices, getAgentDir, initTheme, SessionManager, SettingsManager, Theme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager as TuiKeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { randomUUID } from "crypto";
import { closeSync, existsSync, fstatSync, fsyncSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from "fs";
import { dirname, resolve } from "path";
import { validateAgentImages } from "../image-attachments";
import { invalidateModelsCache } from "../models-cache";
import { resolveVisibleModels, selectInitialModelScope } from "../model-scope";
import {
  createProjectCommandBashExtension,
  createProjectCommandBashOperations,
  createProjectCommandPowerShellExtension,
  preferUserShellExtensions,
} from "../project-command-env";
import { cacheSessionPath, getLatestModelChange, invalidateSessionListCache, invalidateSessionManagerCache, openSessionManager, readLatestSessionEntryId, resolveSessionPath } from "../session-reader";
import { expandSessionReferences, resolveSessionReferenceForSend } from "../session-reference";
import { computeSessionStats, FORK_PROVENANCE_TYPE, prepareForkProvenance } from "../session-stats";
import { getProjectTrustStatus, projectTrustReloadOptions } from "../project-trust";
import { persistExplicitStartupPreferences } from "../startup-preferences";
import { notifySessionComplete } from "../web-push";
import { canUserAccessSession } from "../web-session-access";
import { getSessionOwner, recordSessionOwner } from "../web-session-owners";
import { resolveEffectiveUserPermissionsForUser } from "../web-users";
import { hasActiveSessionLivenessProvider } from "../session-liveness";
import type { DebugMcpHost, DebugSessionLifecycle, DebugWrapperSnapshot } from "../debug-types";
import { cancelSessionWakeups } from "../lock-handoff-dispatcher";
import { cancelCollaborationWakeups } from "../collaboration-runtime";
import { createCollaborationExtension } from "../collaboration-extension";
import { createWorkgroupReportExtension, setRegisteredWorkgroupReportPaused } from "../workgroup-report-extension";
import { createWorkgroupDispatchExtension } from "../workgroup-dispatch-extension";
import { cancelOdooLanWakeups } from "../odoo-lan-runtime";
import { createOdooLanExtension } from "../odoo-lan-extension";
import { resolveOdooLanClient, projectOdooWaitingSessions, type OdooWaitingSessionInfo } from "../odoo-lan-service";
import type { SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import type { AgentSessionLike, ExtensionUiContextLike, ToolInfo } from "../pi-types";
import type {
  ExtensionUiRequest,
  ExtensionUiResponse,
  ExtensionWidgetItem,
  SessionEntry,
  SessionInfo,
  SessionMessageEntry,
} from "../types";
import { createHeadlessCustomUiTui, DEFAULT_CUSTOM_UI_COLUMNS, type HeadlessCustomUiTui } from "../custom-ui-terminal";
import {
  createSubagentExtension,
  preferPiWebSubagentExtension,
} from "../subagent-extension";
import {
  listSubagentProfiles,
  readSubagentRun,
  readSubagentSessionResources,
  SUBAGENT_CONTROL_TOOL_NAMES,
} from "../subagents";
import { createSubagentController } from "../subagent-runtime";
import { isBuiltInSubagentsEnabled } from "../subagent-settings";
import { resolveShellTools } from "../powershell-settings";
import { CHAT_ONLY_RESOURCE_LOADER_OPTIONS, contextFilesSystemPrompt } from "../chat-only";
import { createExactSystemPromptExtension } from "../exact-system-prompt";
import { createPiWebBuiltinExtensions } from "../builtin-extensions";
import type { McpHost } from "../mcp-host";
import { mcpPromptPreparation, type McpCommandCandidate } from "../mcp-command";
import { createReadOnlyMcpPolicyExtension } from "../mcp-read-only-policy";
import { createToolSafetyPolicyExtension } from "../tool-safety-policy";
import { registerWorkspaceWriter, unregisterWorkspaceWriter } from "../workspace-activity";
import { isNestedToolExecutionEvent } from "../agent-event-wire";
import { collectLiveAssistantNotices, readNoticeSettings, shownNotices, withSessionPrices } from "../transcript-notices-server";
import {
  appendClearedSessionToolSelection,
  appendSessionToolSelection,
  readSessionToolSelection,
  validateSessionToolSelection,
} from "../session-tool-selection";
import {
  deleteQueued,
  extractMessageText,
  getQueuedMessage,
  getQueuedMessageIdentity,
  promote,
  recall,
  recallAll,
  reconcileDeliveredImageOnlyMessage,
  reorderQueued,
  snapshot,
  type PromoteQueuedMessageResult,
} from "../queue-actions";

import { findAskUserQuestion } from "../ask-user";
import { readOmpFeaturesConfig } from "../omp-features-config";
import { resolveMagicKeywordTurnPlan, setPendingMagicKeywordNotice } from "../magic-keywords";
import { checkFallbackRevertTarget } from "../retry-fallback-chains";
import { cancelUsageLimitRecovery, recordUsageLimitFailureWithFallback, recordUsageLimitRunSucceeded } from "../usage-limit-recovery";
import { cancelIdleCompactionSession, forgetIdleCompactionSession, noteIdleCompactionActivity, type IdleCompactionSessionHandle } from "../idle-compaction";

import {
  EXTENSION_MODE,
  SESSION_REPLACEMENT_COMMAND_TYPES,
  UNSAVED_SESSION_FORK_ERROR,
  COMMANDS_ALLOWED_DURING_CLOSING,
  COMMANDS_ALLOWED_DURING_SESSION_REPLACEMENT,
  READ_ONLY_ACTIVITY_EXEMPT_COMMANDS,
  THINKING_LEVEL_NAMES,
  CHECKPOINT_REWIND_CUSTOM_TYPE,
  MCP_WAIT_STOPPED_MESSAGE,
  type AgentEvent,
  type NextTurnSettings,
  type ExtensionUiRequestBody,
} from "./rpc-types";

import type { RpcCommandHost } from "./rpc-command-host";
export type { RpcCommandHost };

interface DrainableQueueLike {
  messages?: object[];
  drain?: () => unknown[];
  hasItems?: () => boolean;
}

interface InnerRetryAwareSessionLike {
  _lastAssistantMessage?: { stopReason?: unknown } | null;
  isRetrying?: boolean;
  retryAttempt?: number;
  subscribe?: (listener: (event: Record<string, unknown>) => void) => void;
  agent?: {
    state?: { messages?: Array<{ role?: unknown; stopReason?: unknown }> };
    followUpQueue?: DrainableQueueLike;
    steeringQueue?: DrainableQueueLike;
    hasQueuedMessages?: () => boolean;
  };
}

interface QueueRetryErrorGuardState {
  retrying: boolean;
  lastAssistantErrored: boolean;
  subscribed: boolean;
}

const queueRetryGuardStates = new WeakMap<object, QueueRetryErrorGuardState>();
const wrappedFollowUpQueues = new WeakSet<object>();
const wrappedSteeringQueues = new WeakSet<object>();
const wrappedAgents = new WeakSet<object>();

function readLastAssistantStopReason(inner: InnerRetryAwareSessionLike): string | null {
  const lastAssistant = inner?._lastAssistantMessage;
  if (lastAssistant && typeof lastAssistant === "object" && typeof lastAssistant.stopReason === "string") {
    return lastAssistant.stopReason;
  }
  const messages = inner?.agent?.state?.messages;
  if (Array.isArray(messages)) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      if (msg && typeof msg === "object" && msg.role === "assistant" && typeof msg.stopReason === "string") {
        return msg.stopReason;
      }
    }
  }
  return null;
}

export function ensureQueueRetryErrorGuard(host: RpcCommandHost): QueueRetryErrorGuardState | null {
  const inner = host?.inner as unknown as InnerRetryAwareSessionLike | undefined;
  if (!inner || typeof inner !== "object") return null;
  let state = queueRetryGuardStates.get(inner);
  if (!state) {
    const initialStopReason = readLastAssistantStopReason(inner);
    state = {
      retrying: inner.isRetrying === true || (typeof inner.retryAttempt === "number" && inner.retryAttempt > 0),
      lastAssistantErrored: initialStopReason === "error",
      subscribed: false,
    };
    queueRetryGuardStates.set(inner, state);
  }

  if (!state.subscribed && typeof inner.subscribe === "function") {
    state.subscribed = true;
    inner.subscribe((event: Record<string, unknown>) => {
      if (!event || typeof event !== "object") return;
      if (event.type === "auto_retry_start") {
        state!.retrying = true;
        return;
      }
      if (event.type === "auto_retry_end") {
        state!.retrying = false;
        return;
      }
      if (event.type === "message_end") {
        const msg = event.message as { role?: string; stopReason?: string } | undefined;
        if (msg?.role === "assistant") {
          if (msg.stopReason === "error") {
            state!.lastAssistantErrored = true;
          } else if (msg.stopReason && msg.stopReason !== "aborted") {
            state!.lastAssistantErrored = false;
          }
        }
        return;
      }
      if (event.type === "agent_end") {
        const messages = Array.isArray(event.messages)
          ? (event.messages as Array<{ role?: string; stopReason?: string }>)
          : [];
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const msg = messages[i];
          if (msg?.role === "assistant") {
            if (msg.stopReason === "error") {
              state!.lastAssistantErrored = true;
            } else if (msg.stopReason && msg.stopReason !== "aborted") {
              state!.lastAssistantErrored = false;
            }
            break;
          }
        }
        if (event.willRetry === true) {
          state!.retrying = true;
        }
      }
    });
  }

  const agent = inner.agent;
  if (!agent || typeof agent !== "object") return state;

  const isRetryingNow = () =>
    state!.retrying || inner.isRetrying === true || (typeof inner.retryAttempt === "number" && inner.retryAttempt > 0);
  const isFollowUpBlocked = () =>
    Boolean(host.queuePausedByStop || isRetryingNow() || state!.lastAssistantErrored);
  const isPostErrorSettleBlocked = () =>
    Boolean(host.queuePausedByStop || (state!.lastAssistantErrored && !isRetryingNow()));

  const followUpQueue = agent.followUpQueue;
  if (followUpQueue && typeof followUpQueue === "object" && typeof followUpQueue.drain === "function" && !wrappedFollowUpQueues.has(followUpQueue)) {
    wrappedFollowUpQueues.add(followUpQueue);
    const origDrain = followUpQueue.drain.bind(followUpQueue);
    followUpQueue.drain = () => {
      if (isFollowUpBlocked()) return [];
      return origDrain();
    };
  }

  const steeringQueue = agent.steeringQueue;
  if (steeringQueue && typeof steeringQueue === "object" && typeof steeringQueue.drain === "function" && !wrappedSteeringQueues.has(steeringQueue)) {
    wrappedSteeringQueues.add(steeringQueue);
    const origSteeringDrain = steeringQueue.drain.bind(steeringQueue);
    steeringQueue.drain = () => {
      if (isPostErrorSettleBlocked()) return [];
      return origSteeringDrain();
    };
  }

  if (typeof agent.hasQueuedMessages === "function" && !wrappedAgents.has(agent)) {
    wrappedAgents.add(agent);
    const origHasQueuedMessages = agent.hasQueuedMessages.bind(agent);
    agent.hasQueuedMessages = () => {
      const hasSteering = typeof steeringQueue?.hasItems === "function" ? steeringQueue.hasItems() : false;
      const hasFollowUp = typeof followUpQueue?.hasItems === "function" ? followUpQueue.hasItems() : false;
      if (!steeringQueue && !followUpQueue) {
        return isFollowUpBlocked() ? false : origHasQueuedMessages();
      }
      return (!isPostErrorSettleBlocked() && hasSteering) || (!isFollowUpBlocked() && hasFollowUp);
    };
  }

  return state;
}

async function waitForBackgroundCompactionExit(host: RpcCommandHost): Promise<void> {
  if (typeof host.abortBackgroundCompaction === "function") {
    await host.abortBackgroundCompaction();
  }
  if (host.closing || !host._alive) {
    throw new Error("Session owner is closing; command was not executed");
  }
}

export async function executeRpcCommand(
  host: RpcCommandHost,
  command: Record<string, unknown>,
): Promise<unknown> {
  const type = command.type as string;
  if ((host.closing || !host._alive) && !COMMANDS_ALLOWED_DURING_CLOSING.has(type)) {
    throw Object.assign(new Error("Session owner is closing; command was not executed"), { code: "session_owner_closing" });
  }
  const allowedDuringReplacement = COMMANDS_ALLOWED_DURING_SESSION_REPLACEMENT.has(type);
  if (host.sessionReplacement && !allowedDuringReplacement) {
    throw new Error("Session is being copied to a new session");
  }
  if (SESSION_REPLACEMENT_COMMAND_TYPES.has(type) && host.activeMutatingCommands > 0) {
    throw new Error(`Cannot ${type} while another session command is running`);
  }

  const tracksMutation = !allowedDuringReplacement;
  if (tracksMutation) host.activeMutatingCommands += 1;

  if (type !== "get_state") {
    const commandNow = Date.now();
    host.lastCommandType = typeof type === "string" ? type : null;
    host.lastCommandAt = commandNow;
    if (!READ_ONLY_ACTIVITY_EXEMPT_COMMANDS.has(type)) {
      host.lastActivityAt = commandNow;
      try {
        noteIdleCompactionActivity(host.sessionId, () => {
          void host.abortBackgroundCompaction?.();
        });
      } catch { /* ignore */ }
    }
  }
  try {
    // Status reconciliation must not postpone forced cleanup after Stop.
    if (type !== "get_state") host.resetIdleTimer();
    if (host.shouldWaitForExtensions(type)) await host.waitForExtensionsBound();
    if ((host.closing || !host._alive) && !COMMANDS_ALLOWED_DURING_CLOSING.has(type)) {
      throw Object.assign(new Error("Session owner is closing; command was not executed"), { code: "session_owner_closing" });
    }
    if (host.sessionReplacement && !allowedDuringReplacement) {
      throw new Error("Session is being copied to a new session");
    }

    if (type === "prompt" || type === "retain_stopped_prompt" || type === "steer" || type === "follow_up") {
      const imageError = validateAgentImages(command.images);
      if (imageError) throw new Error(imageError);
    }

    switch (type) {
    case "set_composer_mode": {
      const mode = command.mode;
      if (mode !== "normal" && mode !== "plan" && mode !== "goal") {
        throw new Error("模式参数无效，只支持普通、计划和目标模式。");
      }
      const releaseAdmission = await host.acquirePromptAdmission();
      try {
        const runner = host.inner.extensionRunner;
        const registered = runner.getCommand?.("composer-mode");
        if (!registered || !runner.createCommandContext) {
          throw new Error("该会话未加载模式扩展，请在空闲时重新加载扩展。");
        }
        // Invoke the existing extension's public command API. This is a
        // configuration change, so it never enters prompt/MCP/model preflight.
        await registered.handler(mode, runner.createCommandContext());
        const text = host.extensionStatuses.get("composer-modes");
        let status: { version?: number; mode?: string } | null = null;
        try { status = typeof text === "string" ? JSON.parse(text) : null; } catch { /* fail closed below */ }
        if (status?.version !== 1 || status.mode !== mode) {
          throw new Error("模式扩展未确认切换，请稍后重试。");
        }
        return { extensionStatuses: [{ key: "composer-modes", text }] };
      } finally { releaseAdmission(); }
    }

    case "composer_goal_action": {
      const action = command.action;
      if (action !== "pause" && action !== "resume" && action !== "delete" && action !== "clear") {
        throw new Error("目标操作参数无效，只支持 pause、resume 与 delete。");
      }
      const runner = host.inner.extensionRunner;
      const registered = runner?.getCommand?.("composer-goal");
      if (!registered || !runner?.createCommandContext) {
        throw new Error("该会话未加载目标控制扩展，请在空闲时重新加载扩展。");
      }

      const rawStatus = host.extensionStatuses.get("composer-modes");
      let currentStatus: { version?: number; mode?: string; activeMode?: string; goal?: string; goalIdentity?: any } | null = null;
      try {
        currentStatus = typeof rawStatus === "string" ? JSON.parse(rawStatus) : (typeof rawStatus === "object" ? rawStatus : null);
      } catch { /* fail closed below */ }

      if (!currentStatus || currentStatus.version !== 1 || (currentStatus.activeMode ?? currentStatus.mode) !== "goal" || !currentStatus.goal) {
        throw new Error("当前会话未处于目标模式或目标未设定。");
      }

      if (
        !command.expected ||
        typeof command.expected !== "object" ||
        typeof (command.expected as any).objective !== "string" ||
        !(command.expected as any).objective.trim()
      ) {
        throw new Error("必须提供严格的目标预期参数 { objective: string }。");
      }

      const expectedObjective = (command.expected as any).objective.trim();
      const currentObjective = String(currentStatus.goal).trim();
      if (expectedObjective !== currentObjective) {
        throw new Error("目标状态已改变，操作未确认。");
      }

      // 无 prompt/MCP/preflight/bashadmission 锁等待，直通调用扩展命令
      if (action === "delete" || action === "clear") {
        await registered.handler("delete", runner.createCommandContext());
        const text = host.extensionStatuses.get("composer-modes");
        let cleared: { version?: number; mode?: string; goal?: string; pendingMode?: string } | null = null;
        try { cleared = typeof text === "string" ? JSON.parse(text) : (typeof text === "object" ? text : null); } catch { /* fail closed */ }
        if (cleared?.version !== 1 || cleared.mode !== "normal" || cleared.goal || cleared.pendingMode) {
          throw new Error("目标清除未由扩展状态确认，请刷新后检查，不会自动重发。");
        }
        return { extensionStatuses: [{ key: "composer-modes", text: typeof text === "string" ? text : JSON.stringify(text) }] };
      }

      await registered.handler(action, runner.createCommandContext());

      const text = host.extensionStatuses.get("composer-modes");
      let ackStatus: { version?: number; mode?: string; activeMode?: string; goal?: string; paused?: boolean; pausePending?: boolean; goalStatus?: string } | null = null;
      try {
        ackStatus = typeof text === "string" ? JSON.parse(text) : (typeof text === "object" ? text : null);
      } catch { /* fail closed below */ }

      if (ackStatus?.version !== 1 || (ackStatus.activeMode ?? ackStatus.mode) !== "goal") {
        throw new Error("目标控制扩展未确认操作，请稍后重试。");
      }

      const ackObjective = typeof ackStatus.goal === "string" ? ackStatus.goal.trim() : "";
      if (!ackObjective || ackObjective !== expectedObjective) {
        throw new Error("目标状态已改变，操作未确认。");
      }

      if (
        action === "pause" &&
        ackStatus.paused !== true &&
        ackStatus.goalStatus !== "paused" &&
        ackStatus.pausePending !== true &&
        ackStatus.goalStatus !== "pending"
      ) {
        throw new Error("暂停未生效，请检查会话状态。");
      }
      if (
        action === "resume" &&
        (ackStatus.paused === true ||
          ackStatus.goalStatus === "paused" ||
          ackStatus.pausePending === true ||
          ackStatus.goalStatus === "pending")
      ) {
        throw new Error("恢复未生效，请稍后重试。");
      }

      return { extensionStatuses: [{ key: "composer-modes", text: typeof text === "string" ? text : JSON.stringify(text) }] };
    }

    case "retain_stopped_prompt": {
      if (typeof command.requestId !== "string" || !/^[a-zA-Z0-9-]{16,80}$/.test(command.requestId)) {
        throw new Error("已停止消息的标识无效。");
      }
      const releaseAdmission = await host.acquirePromptAdmission();
      try {
        if (host.isRunning()) throw new Error("会话仍在运行，无法保存已停止的消息，请稍后重试。");
        return host.retainStoppedPrompt(command);
      } finally { releaseAdmission(); }
    }

    case "prompt": {
      const retryErrorGuard = ensureQueueRetryErrorGuard(host);
      if (command.internalAutoResume !== true) {
        try { cancelUsageLimitRecovery(host.sessionId, "user_message"); } catch { /* ignore */ }
      }
      // Serialize only admission. Once the preceding prompt has either
      // passed or failed preflight, the SDK can atomically decide whether
      // this submission starts a run or joins its streaming queue.
      const releaseAdmission = await host.acquirePromptAdmission();
      try {
        await waitForBackgroundCompactionExit(host);
        // During agent_settled the SDK is no longer streaming, but prompt()
        // defers input and returns before preflight. Finish that native run
        // before admitting another prompt so its early return cannot become
        // a false queue acknowledgement. Streaming admission stays immediate.
        if (!host.inner.isStreaming && host.pendingNativePrompts.size) {
          await Promise.allSettled([...host.pendingNativePrompts]);
          if (!host.isAlive()) throw new Error("Session closed before prompt admission");
        }
        if (host.inner.isBashRunning) {
          throw new Error("Cannot send a prompt while a shell command is running");
        }
        if (!host.isRunning()) await host.applyNextTurnSettings();
        if (host.extensionUiAbortController.signal.aborted) {
          host.extensionUiAbortController = new AbortController();
        }
        const promptImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
        const streamingBehavior = command.streamingBehavior as "steer" | "followUp" | undefined;
        if (retryErrorGuard && !streamingBehavior && command.internalAutoResume !== true) {
          retryErrorGuard.lastAssistantErrored = false;
          retryErrorGuard.retrying = false;
        }
        let promptText = typeof command.message === "string" ? command.message : "";
        if (isDurableCommandText(promptText)) {
          if (host.webUser?.role === "member") {
            throw new Error("仅管理员可使用 /durable 持久化后台任务");
          }
          const durableCtx = host.getDurableDispatchContext();
          const baseDispatch = executeDurableSlashCommand(
            host.sessionId,
            promptText,
            createJournalCommandAdapter(getDurableRunJournal()),
            { requestId: typeof command.requestId === "string" ? command.requestId : undefined },
          );
          const durableDispatch = baseDispatch.handled
            ? await enrichDurableDispatchWithSidecar(
                host.sessionId,
                baseDispatch,
                getDurableWorkerClient(),
                {
                  cwd: durableCtx.cwd,
                  verbose: /\s(?:--verbose|-v)\b/.test(promptText),
                  whenBusy: streamingBehavior ?? "followUp",
                  model: durableCtx.model,
                  thinkingLevel: durableCtx.thinkingLevel,
                  instructions: durableCtx.instructions,
                  seedEntries: durableCtx.seedEntries,
                  seedWatermarkId: durableCtx.seedWatermarkId,
                  ownershipStore: getDurableRunJournal(),
                },
              )
            : baseDispatch;
          if (durableDispatch.handled) {
            if (durableDispatch.action === "respond") {
              const requestId = typeof command.requestId === "string" && command.requestId.trim()
                ? command.requestId.trim()
                : undefined;
              host.commitLocalSlashExchange(promptText, durableDispatch.text, requestId, {
                persistInTranscript: true,
                ...(promptImages && promptImages.length ? { images: promptImages } : {}),
              });
              host.emit({
                type: "extension_ui_request",
                id: randomUUID(),
                method: "notify",
                notifyType: durableDispatch.ok ? "info" : "warning",
                message: durableDispatch.text,
              } as ExtensionUiRequest as AgentEvent);
              host.emit({ type: "prompt_done" });
              return { handled: true, durable: durableDispatch };
            }
            if (durableDispatch.action === "pending_confirmation") {
              const requestId = typeof command.requestId === "string" && command.requestId.trim()
                ? command.requestId.trim()
                : undefined;
              if (requestId) {
                host.failPromptDelivery(requestId, new Error(durableDispatch.notice));
              }
              host.emit({
                type: "extension_ui_request",
                id: randomUUID(),
                method: "notify",
                notifyType: "warning",
                message: durableDispatch.notice,
              } as ExtensionUiRequest as AgentEvent);
              host.emit({ type: "prompt_done" });
              return { handled: true, durable: durableDispatch };
            }
            host.emit({
              type: "extension_ui_request",
              id: randomUUID(),
              method: "notify",
              notifyType: "info",
              message: durableDispatch.notice,
            } as ExtensionUiRequest as AgentEvent);
            if (
              durableDispatch.action === "start_durable_run"
              && durableDispatch.effectiveBackend === "pi-durable-worker"
              && !durableDispatch.fallbackUsed
            ) {
              host.pendingDurableMode = "standard";
              await host.attachDurableSidecarRun({
                conversationId: durableDispatch.sidecarSubmission?.conversationId,
                baselineEntryId: durableDispatch.sidecarSubmission?.baselineEntryId,
                prompt: durableDispatch.promptMessage,
                images: promptImages,
                requestId: typeof command.requestId === "string" ? command.requestId : undefined,
                sidecarRequestId: durableDispatch.sidecarSubmission?.requestId,
              });
              return { handled: true, durable: durableDispatch };
            }
            host.pendingDurableMode = "durable";
            promptText = durableDispatch.action === "start_durable_run"
              ? durableDispatch.promptMessage
              : durableDispatch.continuePrompt;
            command = { ...command, message: promptText };
          }
        }
        if (isSwarmCommandText(promptText)) {
          if (host.webUser?.role === "member") {
            throw new Error("仅管理员可使用 /swarm 协同编排命令");
          }
          const orchestrator = getSwarmOrchestrator();
          const isBareSwarm = isBareSwarmCommandText(promptText);
          const swarmDispatch = await executeSwarmSlashCommand(
            { sessionId: host.sessionId, cwd: host.cwd },
            promptText,
            {
              async startSwarm(params) {
                const chain = params.chain?.trim() ? params.chain.trim() : undefined;
                const shouldAutoPlan =
                  params.autoPlan === true
                  || (
                    params.autoPlan !== false
                    && !chain
                    && !params.workers?.length
                    && !params.gateCommand
                    && !params.gateExpect
                  );
                const useBuiltWorkers =
                  !shouldAutoPlan
                  && (
                    !chain
                    || Boolean(params.workers?.length)
                    || Boolean(params.gateCommand)
                    || Boolean(params.gateExpect)
                    || Boolean(getBuiltinChainTemplate(chain))
                  );
                const workers = useBuiltWorkers
                  ? buildDefaultWorkersForGoal(params.goal, {
                      isolation: params.isolation,
                      chain,
                      gateCommand: params.gateCommand,
                      gateExpect: params.gateExpect,
                      workerNames: params.workers,
                    })
                  : undefined;
                const { swarm } = await orchestrator.createSwarm({
                  goal: params.goal,
                  parentSessionId: params.sessionId,
                  cwd: params.cwd,
                  maxConcurrency: params.maxConcurrency,
                  isolation: params.isolation,
                  ...(params.executionBackend ? { executionBackend: params.executionBackend } : {}),
                  autoPlan: shouldAutoPlan,
                  ...(chain ? { chain } : {}),
                  ...(workers ? { workers } : {}),
                  autoStart: true,
                });
                return swarm;
              },
              async getStatus(params) {
                const boards = orchestrator.store.listBoards({ parentSessionId: params.sessionId });
                const targetId = params.swarmId ?? boards[0]?.id;
                const board = targetId ? orchestrator.store.getBoard(targetId) : null;
                return { board, boards };
              },
              async stopSwarm(params) {
                const boards = orchestrator.store.listBoards({ parentSessionId: params.sessionId });
                const targetId =
                  params.swarmId
                  ?? boards.find((b) => b.status === "running")?.id
                  ?? boards[0]?.id;
                if (!targetId) return { board: null, stoppedWorkers: [] };
                const res = await orchestrator.stopSwarm(targetId, params.reason);
                return { board: res.swarm, stoppedWorkers: res.stoppedWorkers };
              },
              async resumeSwarm(params) {
                const boards = orchestrator.store.listBoards({ parentSessionId: params.sessionId });
                const targetId =
                  params.swarmId
                  ?? boards.find((b) =>
                    b.status === "interrupted"
                    || b.status === "partial"
                    || b.status === "failed"
                    || b.status === "aborted"
                  )?.id
                  ?? boards[0]?.id;
                if (!targetId) return { board: null };
                const board = await orchestrator.resumeSwarm(targetId);
                return { board };
              },
              async steerWorker(params) {
                const boards = orchestrator.store.listBoards({ parentSessionId: params.sessionId });
                const targetId =
                  params.swarmId
                  ?? boards.find((b) => b.status === "running")?.id
                  ?? boards[0]?.id;
                if (!targetId) throw new Error("当前会话暂无可纠偏的 Swarm 协作看板");
                const res = await orchestrator.steerWorker(targetId, params.worker, params.instruction, "user");
                return {
                  board: res.swarm,
                  worker: res.worker,
                  message: res.message,
                  deliveredToRuntime: res.deliveredToRuntime,
                };
              },
            },
          );
          if (swarmDispatch.handled) {
            const requestId = typeof command.requestId === "string" && command.requestId.trim()
              ? command.requestId.trim()
              : undefined;
            host.commitLocalSlashExchange(promptText, swarmDispatch.text, requestId, {
              persistInTranscript: !isBareSwarm,
              ...(promptImages && promptImages.length ? { images: promptImages } : {}),
            });
            host.emit({
              type: "extension_ui_request",
              id: randomUUID(),
              method: "notify",
              notifyType: swarmDispatch.ok ? "info" : "warning",
              message: swarmDispatch.text,
            } as ExtensionUiRequest as AgentEvent);
            if (isBareSwarm || ((swarmDispatch.subcommand === "start" || swarmDispatch.subcommand === "resume") && swarmDispatch.ok)) {
              const swarmId = swarmDispatch.swarm?.id
                ?? orchestrator.store.listBoards({ parentSessionId: host.sessionId })[0]?.id
                ?? null;
              host.emit({
                type: "swarm_panel_open",
                swarmId,
              });
            }
            host.emit({ type: "prompt_done" });
            return { handled: true, swarm: swarmDispatch };
          }
        }
        if (host.durableRunActive && streamingBehavior) {
          const reqId = typeof command.requestId === "string" ? command.requestId : undefined;
          const outcome = await host.dispatchGuardedActiveSidecarTurn({
            promptText,
            images: promptImages,
            requestId: reqId,
            whenBusy: streamingBehavior,
          });
          if (outcome.kind === "accepted") {
            return {
              handled: true,
              durable: {
                handled: true,
                effectiveBackend: "pi-durable-worker",
                fallbackUsed: false,
                deliveryState: "accepted",
                sidecarSubmission: outcome,
              },
            };
          }
          if (outcome.kind === "pending_confirmation" || outcome.kind === "rejected") {
            host.emit({ type: "prompt_done" });
            return {
              handled: true,
              durable: {
                handled: true,
                action: outcome.kind === "pending_confirmation" ? "pending_confirmation" : "respond",
                effectiveBackend: "pi-durable-worker",
                fallbackUsed: false,
                deliveryState: outcome.kind === "pending_confirmation" ? "unknown" : "rejected",
                requestId: outcome.requestId,
                reason: outcome.reason,
              },
            };
          }
        }
        promptText = await expandSessionReferences(
          promptText,
          (id, maxChars) => resolveSessionReferenceForSend(
            id,
            {
              openSessionManager,
              resolveSessionPath: async (refId) => {
                if (host.webUser?.role === "member" && !(await canUserAccessSession(refId, host.webUser))) {
                  return null;
                }
                const filePath = await resolveSessionPath(refId);
                return filePath && existsSync(filePath) ? filePath : null;
              },
              modifiedAt: async (filePath) => statSync(filePath).mtime.toISOString(),
            },
            maxChars,
          ),
        );
        command = { ...command, message: promptText };
        const isExtensionCommand = promptText.startsWith("/") && host.extensionCommandCandidates().some(
          (candidate: McpCommandCandidate) => candidate.name === promptText.slice(1).split(" ")[0],
        );
        if (!command.internalAutoResume && !isExtensionCommand) {
          host.resetTurnResilienceCounters?.();
          try {
            const revertTarget = checkFallbackRevertTarget(host.sessionId);
            if (revertTarget) {
              const targetModel = host.inner.modelRuntime?.getModel?.(revertTarget.provider, revertTarget.id);
              if (targetModel && host.inner.modelRuntime?.hasConfiguredAuth?.(targetModel.provider)) {
                await host.inner.setModel(targetModel);
                if (revertTarget.thinkingLevel && revertTarget.thinkingLevel !== "auto") {
                  host.setThinkingLevel?.(revertTarget.thinkingLevel);
                }
              }
            }
          } catch { /* Fallback revert is best-effort only. */ }

          try {
            const mkConfig = readOmpFeaturesConfig().magicKeywords;
            const currentModel = host.inner.model;
            const supportedThinking = currentModel
              ? getSupportedThinkingLevels(currentModel as Parameters<typeof getSupportedThinkingLevels>[0])
              : [];
            const currentThinking = String(host.inner.thinkingLevel ?? host.inner.agent?.state?.thinkingLevel ?? "off");
            const mkPlan = resolveMagicKeywordTurnPlan({
              text: promptText,
              config: mkConfig,
              supportedThinkingLevels: supportedThinking,
              currentThinkingLevel: currentThinking,
              hasSubagents: true,
            });
            if (mkPlan.targetThinkingLevel) {
              host.applyOneTurnThinkingOverride?.(mkPlan.targetThinkingLevel);
            }
            if (mkPlan.promptBlock) {
              setPendingMagicKeywordNotice(host.sessionId, mkPlan.promptBlock);
            }
          } catch { /* Magic keyword parsing must never block prompt delivery. */ }
        }
        const requestId = typeof command.requestId === "string" ? command.requestId : null;
        const stopEpoch = host.promptStopEpoch;
        let preflightAccepted = false;
        let queueIdentityUncertain: (Error & { deliveryUncertain: true }) | null = null;
        let promptDisposition: "handled" | "queued" | "started" | undefined;
        let preflightSettled = false;
        let promptSettled = false;
        let acceptPreflight!: () => void;
        let rejectPreflight!: (error: unknown) => void;
        const preflight = new Promise<void>((resolve, reject) => {
          acceptPreflight = () => {
            preflightAccepted = true;
            host.agentRunNeedsCompletion = true;
            if (preflightSettled) return;
            preflightSettled = true;
            resolve();
          };
          rejectPreflight = (error) => {
            if (preflightSettled) return;
            preflightSettled = true;
            reject(error);
          };
        });
        const finishPrompt = () => {
          if (host.startedPromptRequestId === command.requestId) host.startedPromptRequestId = null;
          if (promptSettled) return;
          promptSettled = true;
          if (requestId) host.activePromptRequestIds.delete(requestId);
          host.pendingPromptCount = Math.max(0, host.pendingPromptCount - 1);
          host.resetIdleTimer();
          void host.notifyAgentRunCompleteIfIdle();
        };

        host.pendingPromptCount += 1;
        if (requestId) host.activePromptRequestIds.add(requestId);
        // A prompt that may start a run first connects the session's MCP servers and
        // waits for the ones still connecting. The SDK runs before_agent_start before a
        // run has an abort signal, so Stop is honoured here: it ends the wait, and the
        // message is retained in the transcript without a model call. pi runs an
        // extension command before anything else and starts no run for it: another
        // extension's command skips this, and the built-in `/mcp`, which acts on the
        // registered servers, registers them without waiting (`mcpPromptPreparation()`).
        const mcpPreparation = host.mcpHost && !host.inner.isStreaming && !(streamingBehavior && host.queuePausedByStop && !isExtensionCommand)
          ? mcpPromptPreparation(promptText, host.extensionCommandCandidates())
          : "none";
        if (host.mcpHost && mcpPreparation !== "none") {
          const controller = new AbortController();
          const waited = host.mcpHost.prepareForPrompt(controller.signal, { wait: mcpPreparation === "wait" })
            .catch((error: unknown) => {
              console.error("[agent-web] MCP servers could not be prepared:", error instanceof Error ? error.message : error);
            });
          const wait = { controller, done: waited.then(() => undefined, () => undefined) };
          host.mcpPromptWait = wait;
          try {
            await waited;
            if (controller.signal.aborted && !streamingBehavior) {
              try { return host.retainStoppedPrompt(command); }
              finally { finishPrompt(); }
            }
          } finally {
            if (host.mcpPromptWait === wait) host.mcpPromptWait = null;
          }
        }
        // Reuse the SDK queue objects already owned by queue-actions. A queue
        // edit/reorder keeps object identity; ambiguous additions stay unconfirmed.
        const queues = host.inner.agent as unknown as { steeringQueue?: { messages: object[] }; followUpQueue?: { messages: object[] } };
        const queueBefore = new Set([...(queues.steeringQueue?.messages ?? []), ...(queues.followUpQueue?.messages ?? [])]);
        const onPreflightResult = (disposition: "handled" | "queued" | "started") => {
          if (disposition === "started" && stopEpoch !== host.promptStopEpoch) {
            // The SDK has entered its run lifecycle here. Throwing would skip
            // its cleanup and leave isStreaming stuck. Use its native abort;
            // the admitted user message is delivered and persisted normally.
            void host.inner.abort().catch((error: unknown) => console.error("[agent-web] preflight Stop failed:", error));
          }
          else if (disposition === "started" && !streamingBehavior && command.internalAutoResume !== true) {
            host.queuePausedByStop = false;
            // Only the existing fresh-prompt resume path clears a Stop fence;
            // queued follow-ups and extension notifications do not.
            try { setRegisteredWorkgroupReportPaused(host.sessionId, false); }
            catch { console.error("[agent-web] workgroup report resume is unconfirmed; reports remain paused"); }
          }
          promptDisposition = disposition;
          if (requestId) {
            if (disposition === "started") host.startedPromptRequestId = requestId;
            else if (disposition === "queued") {
              const added = [...(queues.steeringQueue?.messages ?? []), ...(queues.followUpQueue?.messages ?? [])].filter(message => !queueBefore.has(message));
              if (added.length === 1) {
                host.promptReceiptMessages.set(added[0], requestId);
                host.queuedDeliveries.set(added[0], queues.steeringQueue?.messages.includes(added[0]) ? "steering" : "followUp");
                // The SDK's earlier queue_update precedes this identity binding.
                // Publish the identified snapshot before acknowledging admission.
                host.publishQueueUpdate();
              } else {
                // Acceptance without one exact SDK object is not an owned
                // queue. Retain the original but never certify or replay it.
                // Do not throw here: the SDK still owns lifecycle cleanup.
                queueIdentityUncertain = Object.assign(new Error("Queued prompt identity could not be uniquely verified"), { deliveryUncertain: true as const });
                host.failPromptDelivery(requestId, queueIdentityUncertain);
              }
            } else {
              // Extension commands can intentionally produce no user bubble.
              // Their original input is already in the durable inbox.
              host.confirmPromptDelivery(requestId, { handled: true });
            }
          }
          acceptPreflight();
        };
        let prompt: Promise<void>;
        try {
          if (streamingBehavior && host.queuePausedByStop && !host.inner.isStreaming && !isExtensionCommand) {
            // Stop may arrive before this queued HTTP request. Keep its exact
            // text/images in the SDK queue instead of starting a fresh run.
            const enqueue = streamingBehavior === "steer"
              ? host.inner.steer(promptText, promptImages?.length ? promptImages : undefined, { source: "rpc" })
              : host.inner.followUp(promptText, promptImages?.length ? promptImages : undefined, { source: "rpc" });
            prompt = enqueue.then((disposition: unknown) => { onPreflightResult(disposition as never); });
          } else {
            prompt = host.inner.prompt(promptText, {
              ...(promptImages?.length ? { images: promptImages } : {}),
              ...(streamingBehavior ? { streamingBehavior } : {}),
              source: "rpc",
              // Match pi's RPC contract: acknowledge only after synchronous prompt
              // validation and extension preflight have accepted the submission.
              // Every disposition (handled, queued, started) is an acceptance; a
              // rejected prompt never calls this and rejects `prompt` instead.
              preflightResult: onPreflightResult,
            });
          }
        } catch (error) {
          finishPrompt();
          throw error;
        }

        host.pendingNativePrompts.add(prompt);
        void prompt.then(() => {
          host.pendingNativePrompts.delete(prompt);
          // Compatibility fallback if a future SDK resolves without invoking
          // the internal callback. This waits for the run, but never acks early.
          acceptPreflight();
          finishPrompt();
          // A steering/follow-up request can race with settlement and start
          // its own run. Only an actual queue acceptance belongs to the old
          // run; started/handled requests still need wrapper completion.
          if (promptDisposition !== "queued") host.emit({ type: "prompt_done" });
        }, (error) => {
          host.pendingNativePrompts.delete(prompt);
          rejectPreflight(error);
          finishPrompt();
          invalidateSessionListCache();
          // A preflight rejection is returned by the POST itself. Only an
          // unexpected failure after acceptance needs the asynchronous event.
          if (preflightAccepted) {
            void recordUsageLimitFailureWithFallback({
              sessionId: host.sessionId,
              sessionFile: host.sessionFile || null,
              runId: host.activePiRunId ?? requestId ?? `prompt-err-${Date.now()}`,
              error,
              runCompletedAt: Date.now(),
              provider: host.inner.model?.provider ?? null,
              modelId: host.inner.model?.id ?? null,
            }).catch(() => {});
            host.emit({
              type: "prompt_error",
              errorMessage: error instanceof Error ? error.message : String(error),
            });
            if (promptDisposition !== "queued") host.emit({ type: "prompt_done" });
          }
        }).catch((error) => {
          console.error(
            "[agent-web] prompt completion handler failed:",
            error instanceof Error ? error.message : error,
          );
        });

        await preflight;
        // Surface uncertainty outside the SDK callback so its lifecycle can
        // settle, but the durable dispatcher must never promote to accepted
        // if the earlier uncertainty write was temporarily lock-blocked.
        if (queueIdentityUncertain) throw queueIdentityUncertain;
        return null;
      } finally {
        releaseAdmission();
      }
    }

    case "abort": {
      host.queuePausedByStop = true;
      host.promptStopEpoch += 1;
      if (host.abortCleanupPromise) return { accepted: true };

      let resolveAbortCleanup!: () => void;
      const abortCleanupOwner = new Promise<void>((resolve) => {
        resolveAbortCleanup = resolve;
      });
      host.abortCleanupPromise = abortCleanupOwner;

      // Stop cancels deferred lock work, but never releases a lock while a tool is still writing.
      const wasDurableActive = host.durableRunActive;
      let sidecarAbort: Promise<unknown> = Promise.resolve();
      try {
        cancelSessionWakeups(host.sessionId);
        cancelCollaborationWakeups(host.sessionId);
        cancelOdooLanWakeups(host.sessionId);
        cancelUsageLimitRecovery(host.sessionId, "user_stop");
        cancelIdleCompactionSession(host.sessionId);
        getDurableRunJournal().markUserStopRequested(host.sessionId, {
          runId: host.activePiRunId ?? undefined,
          reason: "user_stop",
        });
        sidecarAbort = getDurableWorkerClient().abort({ sessionId: host.sessionId }).catch(() => {});
      } catch (error) {
        console.error("[agent-web] failed to cancel deferred lock work on Stop:", error instanceof Error ? error.message : error);
      }
      try { setRegisteredWorkgroupReportPaused(host.sessionId, true); }
      catch { console.error("[agent-web] workgroup report Stop fence persistence is unconfirmed"); }
      host.forceShutdownOnIdle = true;
      host.currentTaskTiming = null;
      // Stop must unwind extension commands that have not started the agent yet.
      try {
        host.extensionUiAbortController.abort(new DOMException("Extension UI cancelled by Stop", "AbortError"));
      } catch (error) {
        console.error("[agent-web] failed to cancel extension UI on Stop:", error instanceof Error ? error.message : error);
      }
      // A prompt still waiting for MCP servers is withdrawn before it starts a run.
      const mcpWait = host.mcpPromptWait;
      if (mcpWait) {
        try {
          mcpWait.controller.abort();
        } catch (error) {
          console.error("[agent-web] failed to cancel MCP prompt wait on Stop:", error instanceof Error ? error.message : error);
        }
      }
      let sdkAbort: Promise<void>;
      try {
        // AgentSession.abort() signals the active run synchronously, then waits for idle.
        sdkAbort = host.inner.abort();
      } catch (error) {
        sdkAbort = Promise.reject(error);
      }
      void Promise.allSettled([mcpWait?.done ?? Promise.resolve(), sdkAbort, sidecarAbort])
        .then(([mcpResult, abortResult]) => {
          if (wasDurableActive && host.durableRunActive) {
            if (host.durableBridge?.isRunActive()) {
              host.durableBridge.forceSettleOnStreamClose(true);
            } else {
              host.durableRunActive = false;
              host.emit({ type: "agent_end", messages: [], willRetry: false });
              host.emit({ type: "agent_settled", aborted: true });
              host.emit({ type: "prompt_done" });
            }
          }
          if (mcpResult.status === "rejected") {
            console.error("[agent-web] MCP prompt wait cleanup failed after Stop:", mcpResult.reason instanceof Error ? mcpResult.reason.message : mcpResult.reason);
          }
          if (abortResult.status === "rejected") {
            console.error("[agent-web] SDK abort cleanup failed after Stop:", abortResult.reason instanceof Error ? abortResult.reason.message : abortResult.reason);
            host.emit({ type: "extension_ui_request", id: randomUUID(), method: "notify", notifyType: "error", message: "停止请求未能完成，请重试；后台任务尚未确认结束。" } as ExtensionUiRequest as AgentEvent);
          }
        })
        .catch((error) => {
          console.error("[agent-web] Stop cleanup failed:", error instanceof Error ? error.message : error);
        })
        .finally(() => {
          try {
            if (!host.isRunning()) host.forceShutdownOnIdle = false;
            host.resetIdleTimer();
          } catch (error) {
            console.error("[agent-web] failed to reset session idle timer after Stop:", error instanceof Error ? error.message : error);
          } finally {
            if (host.abortCleanupPromise === abortCleanupOwner) host.abortCleanupPromise = null;
            resolveAbortCleanup();
          }
        });
      return { accepted: true };
    }

    case "get_state": {
      const model = host.inner.model;
      const contextUsage = host.inner.getContextUsage();
      const queuedMessages = host.clientQueuedMessages();
      return {
        sessionId: host.inner.sessionId,
        sessionFile: host.inner.sessionFile ?? "",
        isStreaming: host.inner.isStreaming || host.durableRunActive,
        isPromptRunning: host.pendingPromptCount > 0 || host.durableRunActive,
        isBashRunning: host.inner.isBashRunning,
        isCompacting: Boolean(host.inner.isCompacting) && !host.backgroundCompacting,
        isRetrying: (host.inner as unknown as { isRetrying?: boolean }).isRetrying === true,
        taskTiming: host.getCurrentTaskTiming(),
        autoCompactionEnabled: host.inner.autoCompactionEnabled,
        autoRetryEnabled: host.inner.autoRetryEnabled,
        model: host.nextTurnSettings.model ?? (model ? { id: model.id, provider: model.provider } : undefined),
        activeModel: model ? { id: model.id, provider: model.provider } : undefined,
        nextTurnSettings: host.nextTurnSettings,
        messageCount: 0,
        pendingMessageCount: queuedMessages.steering.length + queuedMessages.followUp.length,
        queuedMessages,
        contextUsage: contextUsage
          ? contextUsage.tokens == null
            ? resolvePostCompactionContextUsage(
                {
                  percent: contextUsage.percent,
                  contextWindow: contextUsage.contextWindow,
                  tokens: contextUsage.tokens,
                },
                host.inner.sessionManager?.getBranch?.() ?? [],
              )
            : {
                percent: contextUsage.percent,
                contextWindow: contextUsage.contextWindow,
                tokens: contextUsage.tokens,
              }
          : null,
        // An exact prompt is projected onto each run by the inline extension;
        // the SDK state only shows Pi's structured sections.
        systemPrompt: host.exactSystemPrompt?.() ?? host.inner.agent.state?.systemPrompt ?? "",
        thinkingLevel: host.nextTurnSettings.thinkingLevel ?? host.inner.agent.state?.thinkingLevel ?? "off",
        extensionStatuses: host.getExtensionStatuses(),
        extensionWidgets: host.getExtensionWidgets(),
      };
    }

    case "set_model": {
      const { provider, modelId } = command as { provider: string; modelId: string };
      let model = host.inner.modelRuntime.getModel(provider, modelId);
      if (!model) {
        await host.inner.modelRuntime.refresh({ allowNetwork: false });
        model = host.inner.modelRuntime.getModel(provider, modelId);
      }
      if (!model) throw new Error(`模型不存在：${provider}/${modelId}`);
      if (host.isRunning()) {
        if (host.inner.modelRuntime.checkAuth && !await host.inner.modelRuntime.checkAuth(provider)) {
          throw new Error("所选模型认证失败，请检查该模型的认证配置。");
        }
        const requestedThinking = host.nextTurnSettings.thinkingLevel
          ?? host.inner.settingsManager?.getModelThinkingLevel(model.provider, model.id)
          ?? host.inner.settingsManager?.getDefaultThinkingLevel()
          ?? host.inner.agent.state?.thinkingLevel ?? "off";
        const thinkingLevel = clampModelThinkingLevel(requestedThinking as ModelThinkingLevel,
          getSupportedThinkingLevels(model as Parameters<typeof getSupportedThinkingLevels>[0]))!;
        host.saveNextTurnSettings({ ...host.nextTurnSettings, model: { id: model.id, provider: model.provider }, thinkingLevel });
      } else {
        await host.inner.setModel(model);
        if (host.nextTurnSettings.model) host.saveNextTurnSettings({ ...host.nextTurnSettings, model: undefined });
      }
      invalidateModelsCache();
      invalidateSessionListCache();
      return { id: model.id, provider: model.provider, thinkingLevel: host.nextTurnSettings.thinkingLevel ?? host.inner.agent.state?.thinkingLevel ?? "off" };
    }

    case "fork": {
      await waitForBackgroundCompactionExit(host);
      if (host.inner.isBashRunning) {
        throw new Error("Cannot fork while a shell command is running");
      }
      // Forking copies finished entries from disk into a new file and never
      // touches this AgentSession, so a running source keeps its run. Only an
      // idle source is shut down, because the browser moves to the child.
      const keepSource = host.isSessionRunningForReplacement();
      return host.withSessionReplacement("fork", async () => {
        const entryId = command.entryId as string;
        const sessionManager = host.inner.sessionManager;
        const currentSessionFile = host.inner.sessionFile;

        if (!sessionManager.isPersisted()) return { cancelled: true };
        if (!currentSessionFile) throw new Error("Persisted session is missing a session file");

        const entry = sessionManager.getEntry(entryId);
        if (!entry) throw new Error("Invalid entry ID for forking");

        const sessionDir = sessionManager.getSessionDir();
        let newSessionFile: string;
        let forkedManager: SessionManager;

        if (!entry.parentId) {
          // Fork before the first message: create an empty session linked to this one
          forkedManager = SessionManager.create(sessionManager.getCwd(), sessionDir, {
            parentSession: currentSessionFile,
          });
          newSessionFile = forkedManager.getSessionFile() as string;
        } else {
          // Fork after some history: copy path up to (but not including) the fork point
          if (!existsSync(currentSessionFile)) throw new Error(UNSAVED_SESSION_FORK_ERROR);
          forkedManager = SessionManager.open(currentSessionFile, sessionDir);
          const forkedPath = forkedManager.createBranchedSession(entry.parentId);
          if (!forkedPath) throw new Error("Failed to create forked session");
          newSessionFile = forkedPath;
        }

        if (!existsSync(newSessionFile)) {
          const header = forkedManager.getHeader();
          if (!header) throw new Error("Forked session is missing a session header");
          const content = [header, ...forkedManager.getEntries()]
            .map((forkedEntry) => JSON.stringify(forkedEntry))
            .join("\n") + "\n";
          writeFileSync(newSessionFile, content, { encoding: "utf8", flag: "wx" });
        }

        const newSessionId = forkedManager.getSessionId();
        if (entry.parentId && existsSync(newSessionFile)) {
          const branchTargetManager = SessionManager.open(newSessionFile, sessionDir);
          const branchEntries = branchTargetManager.getEntries();
          if (branchEntries.length > 0) {
            const inheritedEntryIds = branchEntries
              .filter((e) => e.type !== "custom" || (e as { customType?: string }).customType !== FORK_PROVENANCE_TYPE)
              .map((e) => e.id)
              .filter((id): id is string => typeof id === "string" && Boolean(id));
            if (inheritedEntryIds.length > 0) {
              const provenanceData = prepareForkProvenance(
                sessionManager.getEntries(),
                sessionManager.getSessionId(),
                currentSessionFile,
                entry.parentId,
                inheritedEntryIds,
              );
              branchTargetManager.appendCustomEntry(FORK_PROVENANCE_TYPE, provenanceData);

              // 重新读取并验证 marker 确实持久化落盘
              const verifyManager = SessionManager.open(newSessionFile, sessionDir);
              const verifyEntries = verifyManager.getEntries();
              const verified = verifyEntries.some(
                (e) =>
                  e.type === "custom" &&
                  (e as { customType?: string }).customType === FORK_PROVENANCE_TYPE &&
                  Boolean((e as { data?: { inheritedEntryIds?: string[] } }).data?.inheritedEntryIds?.length),
              );
              if (!verified) {
                throw new Error(`Failed to verify fork provenance persistence in ${newSessionFile}`);
              }
            }
          }
        }
        const forkOwner = host.webUser?.username ?? getSessionOwner(host.sessionId);
        if (forkOwner) recordSessionOwner(newSessionId, forkOwner);
        cacheSessionPath(newSessionId, newSessionFile);
        invalidateSessionListCache();
        if (!keepSource) await host.shutdownAfterSessionReplacement("fork");
        return { cancelled: false, newSessionId };
      });
    }

    case "fork_branch": {
      if (host.inner.isBashRunning) {
        throw new Error("Cannot fork while a shell command is running");
      }
      const entryId = command.entryId as string;
      const sessionManager = host.inner.sessionManager;
      const currentSessionFile = host.inner.sessionFile;
      if (!sessionManager.isPersisted()) return { cancelled: true };
      if (!currentSessionFile) throw new Error("Persisted session is missing a session file");
      if (!sessionManager.getEntry(entryId)) throw new Error("Invalid entry ID for forking");
      if (!existsSync(currentSessionFile)) throw new Error(UNSAVED_SESSION_FORK_ERROR);

      const sourceEntries = sessionManager.getEntries();
      const parentSessionId = sessionManager.getSessionId();
      const sessionDir = sessionManager.getSessionDir();
      const sourceManager = SessionManager.open(currentSessionFile, sessionDir);
      const forkedPath = sourceManager.createBranchedSession(entryId);
      if (!forkedPath) throw new Error("Failed to create forked session");

      if (existsSync(forkedPath)) {
        const branchTargetManager = SessionManager.open(forkedPath, sessionDir);
        const branchEntries = branchTargetManager.getEntries();
        if (branchEntries.length > 0) {
          const inheritedEntryIds = branchEntries
            .filter((e) => e.type !== "custom" || (e as { customType?: string }).customType !== FORK_PROVENANCE_TYPE)
            .map((e) => e.id)
            .filter((id): id is string => typeof id === "string" && Boolean(id));
          if (inheritedEntryIds.length > 0) {
            const provenanceData = prepareForkProvenance(
              sourceEntries,
              parentSessionId,
              currentSessionFile,
              entryId,
              inheritedEntryIds,
            );
            branchTargetManager.appendCustomEntry(FORK_PROVENANCE_TYPE, provenanceData);

            // 重新读取并验证 marker 确实持久化落盘
            const verifyManager = SessionManager.open(forkedPath, sessionDir);
            const verifyEntries = verifyManager.getEntries();
            const verified = verifyEntries.some(
              (e) =>
                e.type === "custom" &&
                (e as { customType?: string }).customType === FORK_PROVENANCE_TYPE &&
                Boolean((e as { data?: { inheritedEntryIds?: string[] } }).data?.inheritedEntryIds?.length),
            );
            if (!verified) {
              throw new Error(`Failed to verify fork_branch provenance persistence in ${forkedPath}`);
            }
          }
        }
      }

      const newSessionId = SessionManager.open(forkedPath, sessionDir).getSessionId();
      const branchOwner = host.webUser?.username ?? getSessionOwner(host.sessionId);
      if (branchOwner) recordSessionOwner(newSessionId, branchOwner);
      cacheSessionPath(newSessionId, forkedPath);
      invalidateSessionListCache();
      return { cancelled: false, newSessionId };
    }

    case "clone": {
      await waitForBackgroundCompactionExit(host);
      if (host.isSessionRunningForReplacement()) {
        throw new Error("Cannot clone while the session is running");
      }
      const sessionManager = host.inner.sessionManager;
      const currentSessionFile = host.inner.sessionFile;
      const leafId = typeof command.leafId === "string" ? command.leafId : sessionManager.getLeafId();
      const branchHasAssistant = leafId && sessionManager.getBranch(leafId).some(
        (entry) => entry.type === "message" && entry.message.role === "assistant",
      );

      if (!sessionManager.isPersisted() || !leafId || !branchHasAssistant) return { cancelled: true };
      if (!currentSessionFile || !existsSync(currentSessionFile)) return { cancelled: true };

      return host.withSessionReplacement("clone", async () => {
        const sessionDir = sessionManager.getSessionDir();
        const sourceManager = SessionManager.open(currentSessionFile, sessionDir);
        const clonedPath = sourceManager.createBranchedSession(leafId);
        if (!clonedPath || !existsSync(clonedPath)) throw new Error("Failed to clone current session branch");

        const newSessionId = SessionManager.open(clonedPath, sessionDir).getSessionId();
        const cloneOwner = host.webUser?.username ?? getSessionOwner(host.sessionId);
        if (cloneOwner) recordSessionOwner(newSessionId, cloneOwner);
        cacheSessionPath(newSessionId, clonedPath);
        invalidateSessionListCache();
        await host.shutdownAfterSessionReplacement("clone");
        return { cancelled: false, newSessionId };
      });
    }

    case "navigate_tree": {
      if (host.inner.isBashRunning) {
        throw new Error("Cannot navigate while a shell command is running");
      }
      return host.navigateTreeKeepingToolSelection(command.targetId as string, {});
    }

    case "set_thinking_level": {
      const level = command.level as string;
      if (!["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(level)) {
        throw new Error("思考深度参数无效，请重新选择。");
      }
      if (host.isRunning()) {
        const selected = host.nextTurnSettings.model ?? host.inner.model;
        const model = selected && host.inner.modelRuntime.getModel(selected.provider, selected.id);
        const thinkingLevel = clampModelThinkingLevel(level as ModelThinkingLevel, model
          ? getSupportedThinkingLevels(model as Parameters<typeof getSupportedThinkingLevels>[0]) : null)!;
        host.saveNextTurnSettings({ ...host.nextTurnSettings, thinkingLevel });
      }
      else {
        host.setThinkingLevel(level);
        if (host.nextTurnSettings.thinkingLevel !== undefined) host.saveNextTurnSettings({ ...host.nextTurnSettings, thinkingLevel: undefined });
      }
      invalidateSessionListCache();
      return { thinkingLevel: host.nextTurnSettings.thinkingLevel ?? host.inner.agent.state?.thinkingLevel ?? "off" };
    }

    case "compact": {
      await waitForBackgroundCompactionExit(host);
      try {
        return await host.withFinalIdleReset(() =>
          host.inner.compact(command.customInstructions as string | undefined)
        );
      } finally {
        invalidateSessionListCache();
      }
    }

    case "set_session_name": {
      const name = (command.name as string | undefined)?.trim();
      if (!name) throw new Error("Session name cannot be empty");
      host.inner.setSessionName(name);
      invalidateSessionListCache();
      return null;
    }

    case "get_session_stats": {
      const rawStats = host.inner.getSessionStats();
      const entries = host.inner.sessionManager.getEntries() as SessionEntry[];
      const computed = computeSessionStats(entries);
      return {
        ...rawStats,
        ...computed,
        sessionId: rawStats?.sessionId ?? host.sessionId,
        sessionFile: rawStats?.sessionFile ?? host.sessionFile,
        sessionName: host.inner.sessionManager.getSessionName(),
      };
    }

    case "get_last_assistant_text": {
      return { text: stripInlineThinkingText(host.inner.getLastAssistantText() ?? "") };
    }

    case "set_auto_compaction": {
      host.inner.setAutoCompactionEnabled(command.enabled as boolean);
      return null;
    }

    case "get_queue_actions": {
      return snapshot(host.inner);
    }

    case "get_queued_message": {
      return getQueuedMessage(host.inner, command.token as string);
    }

    case "get_queue_handoff_candidates": {
      return host.queueHandoffCandidates();
    }

    case "recall_queued_for_handoff": {
      return host.withQueueAdmission(() => host.parkQueuedForHandoff(command.token, command.expectedRequestId));
    }

    case "promote_queued_message": {
      ensureQueueRetryErrorGuard(host);
      const token = command.token as string;
      if (host.durableRunActive) {
        let info: ReturnType<typeof getQueuedMessage> | null = null;
        try {
          info = getQueuedMessage(host.inner, token);
        } catch {
          info = null;
        }
        if (info && info.kind === "followUp") {
          let queuedIdentity: ReturnType<typeof getQueuedMessageIdentity> | null = null;
          let queuedRequestId: string | undefined;
          try {
            queuedIdentity = getQueuedMessageIdentity(host.inner, token);
            queuedRequestId = queuedIdentity ? host.promptReceiptMessages.get(queuedIdentity) : undefined;
          } catch { /* stale queue token */ }
          const outcome = await host.dispatchGuardedActiveSidecarTurn({
            promptText: String(info.text ?? ""),
            images: info.images?.length
              ? info.images.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }))
              : undefined,
            ...(queuedRequestId ? { requestId: queuedRequestId } : {}),
            whenBusy: "steer",
          });
          if (outcome.kind !== "not_sent") {
            try {
              if (host.consumePromotedQueuedMessage) host.consumePromotedQueuedMessage(token, queuedRequestId);
              else deleteQueued(host.inner, token);
            } catch { /* already drained */ }
            const snap = snapshot(host.inner);
            return {
              version: 2,
              queuedMessages: {
                steering: snap.steering.map((item) => item.text),
                followUp: snap.followUp.map((item) => item.text),
              },
            };
          }
        }
      }
      if (!host.inner.isStreaming) {
        // An idle session with residual queued messages (for example after a
        // legacy pause abort) cannot "steer" a running turn. Promote the item
        // and explicitly start one turn so the SDK drains the queue instead of
        // rejecting the user's request with "session is not streaming".
        const releaseAdmission = await host.acquirePromptAdmission();
        try {
          if (host.inner.isStreaming) return promote(host.inner, token);
          if (host.inner.isCompacting) {
            throw new Error("Cannot promote queued message: session is currently compacting");
          }
          if (host.inner.isBashRunning) {
            throw new Error("Cannot promote queued message: a shell command is running");
          }
          const queued = getQueuedMessage(host.inner, token);
          let result: PromoteQueuedMessageResult;
          if (queued.kind === "followUp") {
            result = promote(host.inner, token, { allowIdle: true });
          } else {
            const snap = snapshot(host.inner);
            result = {
              version: 2,
              queuedMessages: {
                steering: snap.steering.map((item) => item.text),
                followUp: snap.followUp.map((item) => item.text),
              },
            };
          }
          const retryErrorGuard = ensureQueueRetryErrorGuard(host);
          if (retryErrorGuard) {
            retryErrorGuard.lastAssistantErrored = false;
            retryErrorGuard.retrying = false;
          }
          host.queuePausedByStop = false;
          try { cancelUsageLimitRecovery(host.sessionId, "user_message"); } catch { /* ignore */ }
          const start = host.inner.sendCustomMessage({
            customType: "pi-web-queued-dispatch",
            content: "[队列引导] 用户已将排队消息转为立即执行，请处理随后的用户消息。",
            display: false,
            details: { reason: "promote_queued_message", token },
          }, { triggerTurn: true });
          void Promise.resolve(start).catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            console.error("[agent-web] idle queued message dispatch failed:", message);
            try {
              host.emit({
                type: "extension_ui_request",
                id: randomUUID(),
                method: "notify",
                notifyType: "error",
                message: `排队任务启动失败：${message}`,
              } as ExtensionUiRequest as AgentEvent);
            } catch { /* ignore */ }
          });
          return result;
        } finally {
          releaseAdmission();
        }
      }
      return promote(host.inner, token);
    }

    case "recall_queued_message": {
      return host.withQueueAdmission(() => host.mutatePromptQueue(() => recall(host.inner, command.token as string), true));
    }

    case "recall_pending_prompt": {
      return host.recallPendingPrompt(command.requestId as string);
    }

    case "delete_queued_message": {
      return host.withQueueAdmission(() => host.mutatePromptQueue(() => deleteQueued(host.inner, command.token as string)));
    }

    case "recall_all_queued_messages": {
      return host.withQueueAdmission(() => host.mutatePromptQueue(() => recallAll(host.inner, command.tokens as string[]), true));
    }

    case "reorder_queued_message": {
      return reorderQueued(host.inner, command.tokens, command.token, command.targetToken);
    }

    case "clear_queue": {
      // Full clear only: pi has no single-item dequeue, and clear+requeue
      // races against the agent loop pulling messages mid-flight.
      return host.withQueueAdmission(() => host.mutatePromptQueue(() => host.inner.clearQueue()));
    }

    case "steer": {
      ensureQueueRetryErrorGuard(host);
      try { cancelUsageLimitRecovery(host.sessionId, "user_message"); } catch { /* ignore */ }
      const steerImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
      if (host.durableRunActive) {
        const outcome = await host.dispatchGuardedActiveSidecarTurn({
          promptText: String(command.message ?? ""),
          images: steerImages,
          requestId: typeof command.requestId === "string" ? command.requestId : undefined,
          whenBusy: "steer",
        });
        if (outcome.kind !== "not_sent") {
          return null;
        }
      }
      await host.inner.steer(command.message as string, steerImages?.length ? steerImages : undefined);
      return null;
    }

    case "follow_up": {
      ensureQueueRetryErrorGuard(host);
      try { cancelUsageLimitRecovery(host.sessionId, "user_message"); } catch { /* ignore */ }
      const followImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
      if (host.durableRunActive) {
        const outcome = await host.dispatchGuardedActiveSidecarTurn({
          promptText: String(command.message ?? ""),
          images: followImages,
          requestId: typeof command.requestId === "string" ? command.requestId : undefined,
          whenBusy: "followUp",
        });
        if (outcome.kind !== "not_sent") {
          return null;
        }
      }
      await host.inner.followUp(command.message as string, followImages?.length ? followImages : undefined);
      return null;
    }

    case "get_tools": {
      // A hidden tool is withdrawn: pi ignores it when setting the active tools.
      const all: ToolInfo[] = host.inner.getAllTools().filter((t: ToolInfo) => t.exposure !== "hidden");
      const active = new Set<string>(host.inner.getActiveToolNames());
      // The definition's description is not always what the model gets: `prepareLoadout`
      // hooks rewrite the declared ones (codemode lists its nested tools and the MCP types).
      const declared = new Map((host.inner.agent.state?.tools ?? []).map((t: { name: string; description?: string }) => [t.name, t.description]));
      // Active and callable, but requests leave the declaration out: codemode's "only" mode
      // does this to active `direct` tools. The set is private to pi 0.99's AgentSession.
      const hiddenDeclarations: unknown = Reflect.get(host.inner, "_hiddenDeclarations");
      const hidden = hiddenDeclarations instanceof Set ? hiddenDeclarations : new Set<unknown>();
      return all.map((t) => ({
        ...t,
        description: declared.get(t.name) ?? t.description,
        active: active.has(t.name),
        declarationHidden: hidden.has(t.name),
      }));
    }

    case "get_argument_completions": {
      const name = command.name;
      const prefix = command.prefix;
      if (typeof name !== "string" || typeof prefix !== "string") {
        throw new Error("name and prefix must be strings");
      }
      const registered = host.inner.extensionRunner.getCommand?.(name) as
        | { getArgumentCompletions?: (prefix: string) => unknown }
        | undefined;
      const getCompletions = registered?.getArgumentCompletions;
      return getCompletions ? await getCompletions(prefix) : null;
    }

    case "get_commands": {
      const commands: SlashCommandInfo[] = [];
      for (const registered of host.inner.extensionRunner.getRegisteredCommands()) {
        commands.push({
          name: registered.invocationName,
          description: registered.description,
          source: "extension",
          sourceInfo: registered.sourceInfo,
        });
      }
      for (const template of host.inner.promptTemplates) {
        commands.push({
          name: template.name,
          description: template.description,
          source: "prompt",
          sourceInfo: template.sourceInfo,
        });
      }
      for (const skill of host.inner.resourceLoader.getSkills().skills) {
        commands.push({
          name: `skill:${skill.name}`,
          description: skill.description,
          source: "skill",
          sourceInfo: skill.sourceInfo,
        });
      }
      return { commands };
    }

    case "set_tools": {
      const toolNames = command.toolNames as string[];
      host.setActiveToolSelection(toolNames);
      return null;
    }

    case "reload": {
      if (host.extensionUiAbortController.signal.aborted) {
        host.extensionUiAbortController = new AbortController();
      }
      const activeToolNames = host.inner.getActiveToolNames();
      await host.waitForExtensionsBound();
      host.extensionStatuses.clear();
      host.resetExtensionWidgetsForReload();
      host.syncProjectTrust();
      await host.inner.reload();
      // pi rebuilds from the tools active before, then extensions adjust them as they start
      // again; carry that result so a tool one switched off during reload stays off.
      host.setActiveToolSelection(activeToolNames);
      host.rememberCwdWebCards?.();
      if (typeof host.inner.bindExtensions !== "function") {
        host.inner.extensionRunner.setUIContext?.(host.createExtensionUiContext(), EXTENSION_MODE);
      }
      invalidateModelsCache();
      return { success: true };
    }

    case "abort_compaction": {
      host.inner.abortCompaction();
      return null;
    }

    case "extension_ui_response": {
      host.resolveExtensionUiResponse(command as ExtensionUiResponse);
      const id = (command as ExtensionUiResponse).id;
      const pending = host.pendingUiRequests.get(id);
      if (pending) {
        return { id, status: "pending" as const, request: pending as unknown as ExtensionUiRequest };
      }
      return { id, status: "closed" as const };
    }

    case "extension_ui_input": {
      const id = command.id as string;
      const data = command.data;
      if (Array.isArray(data)) {
        if (data.length === 0 || data.length > 256 || data.some(item => typeof item !== "string" || item.length > 65536)) {
          throw new Error("Invalid extension input batch");
        }
        // Process in order in one request. Stop at close; never replay a
        // selection through both React and synthetic keyboard events.
        const custom = host.activeCustomUis.get(id);
        if (!custom) throw new Error("Extension request is no longer pending");
        custom.inputBatch = true;
        try {
          for (const item of data) {
            if (!host.activeCustomUis.has(id)) break;
            host.handleExtensionUiInput(id, item, false);
          }
        } finally {
          custom.inputBatch = false;
          if (host.activeCustomUis.has(id)) host.emitCustomUiRender(id, custom);
        }
      } else {
        if (!host.activeCustomUis.has(id)) throw new Error("Extension request is no longer pending");
        host.handleExtensionUiInput(id, data as string);
      }
      const pending = host.pendingUiRequests.get(id);
      if (pending) {
        return { id, status: "pending" as const, request: pending as unknown as ExtensionUiRequest };
      }
      return { id, status: "closed" as const };
    }

    case "custom_ui_result": {
      host.settleClaimedCustomUi(command.id, command.value);
      return null;
    }

    case "set_auto_retry": {
      host.inner.setAutoRetryEnabled(command.enabled as boolean);
      return null;
    }

    case "bash": {
      if (host.webUser?.role === "member") {
        const effective = resolveEffectiveUserPermissionsForUser(host.webUser);
        if (!effective.permissions.allowTerminal || !effective.permissions.allowWriteTools) {
          throw new Error("当前账号无权直接执行终端命令");
        }
      }
      await waitForBackgroundCompactionExit(host);
      if (host.pendingPromptCount > 0 || host.inner.isStreaming || host.inner.isCompacting || host.inner.isBashRunning) {
        throw new Error("Cannot run a shell command while the session is busy");
      }
      const execution = host.inner.executeBash(
        command.command as string,
        undefined,
        {
          excludeFromContext: command.excludeFromContext as boolean | undefined,
          operations: createProjectCommandBashOperations({
            shellPath: host.inner.settingsManager.getShellPath(),
          }),
        },
      );
      try {
        const result = await execution;
        host.persistBashOnlySession();
        return result;
      } finally {
        host.resetIdleTimer();
        invalidateSessionListCache();
      }
    }

    case "abort_bash": {
      if (host.webUser?.role === "member") {
        const effective = resolveEffectiveUserPermissionsForUser(host.webUser);
        if (!effective.permissions.allowTerminal || !effective.permissions.allowWriteTools) {
          throw new Error("当前账号无权直接操作终端命令");
        }
      }
      host.forceShutdownOnIdle = true;
      host.inner.abortBash();
      return null;
    }

      default:
        throw new Error(`Unsupported command: ${type}`);
    }
  } finally {
    if (tracksMutation) host.activeMutatingCommands = Math.max(0, host.activeMutatingCommands - 1);
  }
}
