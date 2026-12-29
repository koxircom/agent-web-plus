import { createHash } from 'node:crypto';
import { maintenanceHold, localMemoryActivitySummary } from "../maintenance-hold";
import { windowsComposerFactory, preferWindowsComposerRuntime } from "../windows-composer-runtime";
import { linuxComposerFactory, preferLinuxComposerRuntime } from "../linux-composer-runtime";
import { createTaskTiming, type TaskTiming } from "../task-timing";
import { createLearningRecallExtension, reviewCompletedLearning } from "../learning-runtime";
import { resolvePromptCacheExpiresAt } from "../native-turn-usage";
import { captureSessionCheckpointBestEffort } from "../git-checkpoint";
import { getDurableRunJournal, type DurableRunMode } from "../durable-run-journal";
import { createJournalCommandAdapter, enrichDurableDispatchWithSidecar, executeDurableSlashCommand, isDurableCommandText, submitSidecarTaskGuarded, type GuardedSidecarSubmitOutcome } from "../durable-command";
import { collectUnseededEntries, DurableEventBridge, readLatestDurableSync, type DurableBridgeSessionManagerLike } from "../durable-event-bridge";
import { getDurableWorkerClient, type DurableConversationStateResponse } from "../durable-worker-client";
import { executeSwarmSlashCommand, isSwarmCommandText } from "../swarm-command";
import { buildDefaultWorkersForGoal, getSwarmOrchestrator } from "../swarm-orchestrator";
import { getBuiltinChainTemplate } from "../swarm-presets";
import { collectStartupIssues, limitStartupNotices } from "../startup-issues";
import { rememberProviderModels } from "../deferred-provider-models";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { clampModelThinkingLevel, type ModelThinkingLevel } from "../model-thinking-level";
import { getPromptReceipt, getUncommittedPromptSubmissions, validPromptRequestId, markPromptDeliveryUnconfirmed, commitPromptDelivery, persistPromptRecoveryBackup, withPromptQueueTransaction, recallPromptDelivery } from "../prompt-delivery";
import { ProjectStatusLedger } from "../project-status-ledger";
import {
  getPiCompletionReviewSnapshot,
  markPiCompletionsViewed as markPiReviewRunIdsViewed,
  recordPiRunStarted,
  recordPiRunSettled,
  type PiSettledRunState,
} from "../pi-completion-review-store";
import { createProgressCommentaryExtension } from "../progress-commentary";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { createAgentSessionFromServices, createAgentSessionServices, createEventBus, getAgentDir, initTheme, SessionManager, SettingsManager, Theme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager as TuiKeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { randomUUID } from "crypto";
import { closeSync, existsSync, fstatSync, fsyncSync, openSync, readFileSync, realpathSync, statSync, mkdirSync, writeFileSync } from "fs";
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
import { cacheSessionPath, getLatestModelChange, invalidateSessionListCache, invalidateSessionManagerCache, readLatestSessionEntryId, resolveSessionPath } from "../session-reader";
import { computeSessionStats, FORK_PROVENANCE_TYPE, prepareForkProvenance } from "../session-stats";
import { getProjectTrustStatus, projectTrustReloadOptions } from "../project-trust";
import { persistExplicitStartupPreferences } from "../startup-preferences";
import { notifySessionComplete } from "../web-push";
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
import { rememberWebCards, resolveWebCards, WebPluginHost, type WebCard } from "../web-plugins";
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
} from "../queue-actions";

import { findAskUserQuestion } from "../ask-user";
import { getPinnedCredentialEntryId, markCredentialSuccess, rotateCredentialAfterFailure } from "../credential-pool";
import { selectFallbackForFailedSession } from "../retry-fallback-chains";
import type { TtsrInterruptPayload } from "../ttsr-extension";
import { cancelUsageLimitRecovery, recordUsageLimitFailureWithFallback, recordUsageLimitRunSucceeded } from "../usage-limit-recovery";
import { cancelIdleCompactionSession, forgetIdleCompactionSession, noteIdleCompactionActivity, type IdleCompactionSessionHandle } from "../idle-compaction";

import {
  EXTENSION_MODE,
  CHECKPOINT_REWIND_CUSTOM_TYPE,
  MCP_WAIT_STOPPED_MESSAGE,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_SHUTDOWN_DEADLINE_MS,
  resolveSessionIdleTimeoutMs,
  resolveSessionShutdownDeadlineMs,
  resolveActiveToolNames,
  IDLE_RESET_EVENT_TYPES,
  SESSION_REPLACEMENT_COMMAND_TYPES,
  UNSAVED_SESSION_FORK_ERROR,
  COMMANDS_ALLOWED_DURING_CLOSING,
  COMMANDS_ALLOWED_DURING_SESSION_REPLACEMENT,
  CODING_TOOL_NAMES,
  THINKING_LEVEL_NAMES,
  PLAIN_TEXT_THEME,
  CUSTOM_UI_KEYBINDINGS,
  SESSION_TOOL_NAMES,
  PlainTextTheme,
  type AgentEvent,
  type RpcSessionStartOptions,
  type NextTurnSettings,
  type EventListener,
  type AgentRunCompleteListener,
  type PendingUiResponse,
  type CustomUiComponent,
  type ExtensionWidgetComponent,
  type ExtensionWidgetFactory,
  type ActiveExtensionWidget,
  type ActiveCustomUi,
  type ExtensionUiRequestBody,
  type ExtensionCommandContextActionsLike,
  type AgentSessionWrapperOptions,
} from "../rpc/rpc-types";
import { executeRpcCommand } from "../rpc/rpc-command-handler";
import type { RpcCommandHost } from "../rpc/rpc-command-host";
import type { ResolvedWebUser } from "../web-users";
import { createRpcExtensionUi } from "../rpc/rpc-extension-ui";
import { getProjectStatusLedger, retainSessionOwnerForDeliveryCommits } from "./session-lifecycle-state";

export class AgentSessionWrapper implements RpcCommandHost {
  // A Set, not an array: an SSE stream unsubscribes from inside emit() when it
  // closes on session_shutdown, and splicing an array mid-iteration made the
  // next stream miss that same event.
  private listeners = new Set<EventListener>();
  private deferredEvents: Array<() => void> | null = null;
  private deferredUserObjects = new Map<object, { ambiguous: boolean }>();
  private activeToolEvents = new Map<string, AgentEvent>();
  private pendingUiResponses = new Map<string, PendingUiResponse>();
  /** @internal */ pendingUiRequests = new Map<string, AgentEvent>();
  /** @internal */ activeCustomUis = new Map<string, ActiveCustomUi>();
  private readonly webPlugins?: WebPluginHost;
  private readonly rememberWebCardsForCwd: boolean;
  claimingCustomUiId: string | null = null;
  claimedCustomUis = new Map<string, string>();
  /** @internal */ extensionUiAbortController = new AbortController();
  /** @internal */ extensionStatuses = new Map<string, string>();
  private extensionWidgets = new Map<string, ExtensionWidgetItem>();
  private activeExtensionWidgets = new Map<string, ActiveExtensionWidget>();
  private extensionWidgetGenerations = new Map<string, number>();
  private extensionWidgetsResetting = false;
  /** @internal */ pendingPromptCount = 0;
  /** @internal */ pendingNativePrompts = new Set<Promise<void>>();
  private pendingDeliveryCommits = new Set<Promise<void>>();
  private deliveryCommitsSealed = false;
  /** @internal */ promptStopEpoch = 0;
  /** @internal */ activeMutatingCommands = 0;
  /** @internal */ sessionReplacement: "fork" | "clone" | null = null;
  /** @internal */ agentRunNeedsCompletion = false;
  /** @internal */ activePiRunId: string | null = null;
  private activePiRunStartedAt: number | null = null;
  private activePiRunInitialTail: string | null | undefined;
  private activePiRunEnded = false;
  private activePiRunSettled = false;
  private activePiRunStopReason: string | null = null;
  private activePiRunMode: DurableRunMode = "standard";
  private activePiRunJournalCompleted = false;
  /** @internal */ pendingDurableMode: DurableRunMode = "standard";
  private activeWorkspaceWriterId: string | null = null;
  /** @internal */ durableBridge: DurableEventBridge | null = null;
  /** @internal */ durableRunActive = false;
  private readonly activeSidecarRequestIds = new Set<string>();
  private readonly pendingPiRunSettlements = new Map<string, { startedAt: number; state: PiSettledRunState; stopReason?: string }>();
  private promptAdmissionTail: Promise<void> = Promise.resolve();
  private promptAdmissionOwners = 0;
  private extensionsBound = false;
  private extensionBindingPromise: Promise<void> | null = null;
  private extensionBindingError: unknown = null;
  readonly exactSystemPrompt?: () => string;
  readonly webUser: ResolvedWebUser | null;
  private readonly chatOnly: boolean;
  private readonly onAgentRunComplete?: AgentRunCompleteListener;
  private readonly suppressCompletionNotifications: boolean;
  /** @internal */ readonly mcpHost?: Pick<McpHost, "prepareForPrompt" | "dispose"> & Partial<Pick<McpHost, "debugSnapshot">>;
  private mcpHostDisposed = false;
  // The MCP wait of the prompt being admitted; Stop ends it.
  /** @internal */ mcpPromptWait: { controller: AbortController; done: Promise<void> } | null = null;
  // Owns Stop cleanup until the MCP wait and SDK abort have both settled.
  /** @internal */ abortCleanupPromise: Promise<void> | null = null;
  // Stop pauses queue execution, including submissions still in transit. Only
  // an explicit ordinary prompt resumes it; queued intents keep SDK ownership.
  /** @internal */ queuePausedByStop = false;
  private unsubscribe: (() => void) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private onDestroyCallback: (() => void) | null = null;
  private shutdownPromise: Promise<void> | null = null;
  private sessionShutdownEmitted = false;
  /** @internal */ forceShutdownOnIdle = false;
  /** @internal */ _alive = true;
  private readonly checkpointAbortController = new AbortController();
  private readonly pendingCheckpoints = new Set<Promise<unknown>>();
  private readonly pendingCheckpointTimers = new Set<ReturnType<typeof setTimeout>>();
  private resolveDisposed: () => void = () => {};
  private readonly disposed = new Promise<void>((resolve) => { this.resolveDisposed = resolve; });
  // Set when shutdown() starts. The SDK session stays usable until destroy(),
  // but lookups must treat the wrapper as gone from this point on.
  /** @internal */ closing = false;
  private readonly createdAt = Date.now();
  private startedAt: number | null = null;
  private closingAt: number | null = null;
  private idleDeadlineAt: number | null = null;
  private idleLastResetAt: number | null = null;
  private lastEventType: string | null = null;
  private lastEventAt: number | null = null;
  /** @internal */ lastCommandType: string | null = null;
  /** @internal */ lastCommandAt: number | null = null;
  /** @internal */ lastActivityAt: number = Date.now();
  /** @internal */ backgroundCompacting = false;
  private backgroundCompactionSawEndEvent = false;
  private backgroundCompactionAborted = false;
  private backgroundCompactionPromise: Promise<unknown> | null = null;

  /** @internal */ nextTurnSettings: NextTurnSettings = {};
  private nextTurnUserEntryId: string | null = null;
  private pendingThinkingRestore: string | null = null;
  private pendingTtsrRetry: TtsrInterruptPayload | null = null;
  private turnPoolRotations = 0;
  private turnFallbackHops = 0;

  constructor(
    public readonly inner: AgentSessionLike,
    options: AgentSessionWrapperOptions = {},
  ) {
    this.exactSystemPrompt = options.exactSystemPrompt;
    this.webUser = options.webUser ?? null;
    this.chatOnly = options.chatOnly ?? false;
    this.webPlugins = options.webPlugins;
    this.rememberWebCardsForCwd = options.rememberWebCards === true;
    this.webPlugins?.onClaim((toolCallId) => this.claimCustomUiForWebCard(toolCallId));
    this.onAgentRunComplete = options.onAgentRunComplete;
    this.suppressCompletionNotifications = options.suppressCompletionNotifications ?? false;
    this.mcpHost = options.mcpHost;
    const saved = this.inner.sessionManager?.getBranch?.().findLast(
      entry => entry.type === "custom" && entry.customType === "next-turn-settings",
    );
    if (saved?.type === "custom") {
      const data = saved.data as NextTurnSettings & { version?: number; afterUserEntryId?: string | null };
      if (data?.version === 1) {
        this.nextTurnUserEntryId = data.afterUserEntryId ?? null;
        this.nextTurnSettings = {
          ...(data.model && typeof data.model.provider === "string" && typeof data.model.id === "string" ? { model: data.model } : {}),
          ...(typeof data.thinkingLevel === "string" ? { thinkingLevel: data.thinkingLevel } : {}),
        };
      }
    }
    // The SDK calls this public hook after queue delivery and before provider
    // projection. A tool continuation has the same last user message and keeps
    // the current run's settings; a new user message activates the saved choice.
    const prepareRequest = this.inner.agent?.prepareRequest;
    if (this.inner.agent) this.inner.agent.prepareRequest = async (request, signal) => {
      if ((this.nextTurnSettings.model || this.nextTurnSettings.thinkingLevel !== undefined)
        && this.latestUserEntryId() !== this.nextTurnUserEntryId) await this.applyNextTurnSettings();
      const update = await prepareRequest?.(request, signal);
      return update || undefined;
    };
  }

  private latestUserEntryId(): string | null {
    const entry = this.inner.sessionManager.getBranch().findLast(
      entry => entry.type === "message" && entry.message.role === "user",
    );
    return entry?.id ?? null;
  }

  /** @internal */ saveNextTurnSettings(settings: NextTurnSettings): void {
    this.nextTurnSettings = settings;
    this.nextTurnUserEntryId = this.latestUserEntryId();
    this.inner.sessionManager.appendCustomEntry("next-turn-settings", { version: 1, afterUserEntryId: this.nextTurnUserEntryId, ...settings });
    invalidateSessionListCache();
  }

  /** @internal */ async applyNextTurnSettings(): Promise<void> {
    const settings = this.nextTurnSettings;
    if (!settings.model && settings.thinkingLevel === undefined) return;
    if (settings.model) {
      const model = this.inner.modelRuntime.getModel(settings.model.provider, settings.model.id);
      if (!model) throw new Error("为下一轮选择的模型已不可用，请重新选择。");
      await this.inner.setModel(model);
    }
    if (settings.thinkingLevel !== undefined) this.setThinkingLevel(settings.thinkingLevel);
    if (this.nextTurnSettings === settings) this.saveNextTurnSettings({});
  }

  /** @internal */ setThinkingLevel(level: string): void {
    this.inner.setThinkingLevel(level);
    if (level === "xhigh" && (this.inner.model as { compat?: { thinkingFormat?: string } } | null)?.compat?.thinkingFormat === "deepseek" && this.inner.agent?.state) {
      this.inner.agent.state.thinkingLevel = "xhigh";
    }
  }

  resetTurnResilienceCounters(): void {
    this.turnPoolRotations = 0;
    this.turnFallbackHops = 0;
  }

  applyOneTurnThinkingOverride(nextLevel: string): void {
    const current = String((this.inner as { thinkingLevel?: string }).thinkingLevel ?? this.inner.agent?.state?.thinkingLevel ?? "off");
    if (this.pendingThinkingRestore === null && current !== nextLevel) {
      this.pendingThinkingRestore = current;
    }
    this.setThinkingLevel(nextLevel);
  }

  emitNoticeEvent(event: AgentEvent): void {
    this.emit(event);
  }

  handleTtsrInterrupt(payload: TtsrInterruptPayload): void {
    if (this.queuePausedByStop || this.abortCleanupPromise) return;
    this.pendingTtsrRetry = payload;
    void this.inner.abort().catch(() => {});
  }

  get sessionId(): string {
    return this.inner.sessionId;
  }

  get sessionFile(): string {
    return this.inner.sessionFile ?? "";
  }

  get cwd(): string {
    return this.inner.sessionManager?.getCwd?.() ?? "";
  }

  get streamingMessage() {
    return this.inner.agent.state?.streamingMessage;
  }

  get isStreaming(): boolean {
    return this.inner.isStreaming || this.durableRunActive;
  }

  /**
   * False from the moment shutdown() or destroy() begins, not only once the SDK
   * session is disposed: extensions may take up to the shutdown deadline to
   * handle session_shutdown, and a prompt routed here meanwhile would be lost.
   */
  isAlive(): boolean {
    return this._alive && !this.closing;
  }

  /** SDK bootstrap entries stay in memory until the first conversation message. */
  hasUnpersistedSession(): boolean {
    const file = this.inner.sessionManager.getSessionFile();
    if (!file || existsSync(file)) return false;
    return !this.inner.sessionManager.getEntries().some((entry) => entry.type === "message"
      && (entry.message.role === "user" || entry.message.role === "assistant"));
  }

  isRunning(): boolean {
    const retrying = (this.inner as unknown as { isRetrying?: boolean }).isRetrying === true;
    return this._alive && (this.pendingPromptCount > 0 || this.inner.isStreaming || this.inner.isCompacting || this.inner.isBashRunning || this.durableRunActive || retrying);
  }

  isBackgroundCompacting(): boolean {
    return this.backgroundCompacting;
  }

  isForegroundRunning(): boolean {
    const retrying = (this.inner as unknown as { isRetrying?: boolean }).isRetrying === true;
    const foregroundCompacting = Boolean(this.inner.isCompacting) && !this.backgroundCompacting;
    return this._alive && (this.pendingPromptCount > 0 || this.inner.isStreaming || foregroundCompacting || this.inner.isBashRunning || this.durableRunActive || retrying);
  }

  getContextUsage(): { tokens?: number | null; contextWindow?: number | null; percent?: number | null } | null {
    try {
      const fn = (this.inner as unknown as {
        getContextUsage?: () => { tokens?: number | null; contextWindow?: number | null; percent?: number | null } | null | undefined;
      })?.getContextUsage;
      return typeof fn === "function" ? (fn.call(this.inner) ?? null) : null;
    } catch {
      return null;
    }
  }

  isAutoCompactionEnabled(): boolean {
    try {
      return (this.inner as unknown as { autoCompactionEnabled?: boolean })?.autoCompactionEnabled !== false;
    } catch {
      return true;
    }
  }

  private getDurableModelAndThinking(): {
    model?: { provider: string; modelId: string };
    thinkingLevel?: string;
  } {
    const activeModel = this.nextTurnSettings.model
      ?? (this.inner.model ? { provider: this.inner.model.provider, id: this.inner.model.id } : undefined);
    const model = activeModel
      ? { provider: activeModel.provider, modelId: activeModel.id }
      : undefined;
    const thinkingLevel =
      this.nextTurnSettings.thinkingLevel
      ?? this.inner.agent.state?.thinkingLevel
      ?? undefined;
    return { model, thinkingLevel };
  }

  getDurableDispatchContext(): {
    cwd: string;
    model?: { provider: string; modelId: string };
    thinkingLevel?: string;
    instructions?: string;
    seedEntries: ReturnType<typeof collectUnseededEntries>["seedEntries"];
    seedWatermarkId?: string;
  } {
    const { model, thinkingLevel } = this.getDurableModelAndThinking();
    const instructions = this.exactSystemPrompt?.();
    const manager = this.inner.sessionManager as unknown as DurableBridgeSessionManagerLike | undefined;
    const { seedEntries, seedWatermarkId } = manager && typeof manager.getBranch === "function"
      ? collectUnseededEntries(manager)
      : { seedEntries: [] };
    return {
      cwd: this.cwd,
      ...(model ? { model } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
      ...(instructions ? { instructions } : {}),
      seedEntries,
      ...(seedWatermarkId ? { seedWatermarkId } : {}),
    };
  }

  private ensureDurableBridge(conversationId?: number): DurableEventBridge {
    if (!this.durableBridge) {
      const manager = this.inner.sessionManager as unknown as DurableBridgeSessionManagerLike;
      this.durableBridge = new DurableEventBridge({
        sessionId: this.sessionId,
        sessionManager: manager,
        emit: (event) => this.emit(event as AgentEvent),
        onAgentMessageAppended: (message) => {
          if (this.inner.agent?.state) {
            this.inner.agent.state.messages = [
              ...(this.inner.agent.state.messages ?? []),
              message as never,
            ];
          }
          if (this.inner.sessionFile) {
            cacheSessionPath(this.inner.sessionId, this.inner.sessionFile);
          }
          invalidateSessionListCache();
        },
        onActiveStateChange: (active) => {
          const wasRunning = this.durableRunActive;
          this.durableRunActive = active;
          this.resetIdleTimer();
          if (wasRunning && !active) {
            for (const reqId of this.activeSidecarRequestIds) {
              try {
                getDurableRunJournal().updateSubmissionOwnership(reqId, { state: "completed" });
              } catch {
                // Best-effort ownership settlement.
              }
            }
            this.activeSidecarRequestIds.clear();
          }
          if (wasRunning && !active && !this.suppressCompletionNotifications) {
            try {
              this.onAgentRunComplete?.(this.sessionId);
            } catch (error) {
              console.error("[agent-web] durable completion listener failed:", error instanceof Error ? error.message : error);
            }
          }
        },
        ...(conversationId && conversationId > 0 ? { conversationId } : {}),
      });
    } else if (conversationId && conversationId > 0 && this.durableBridge.getConversationId() !== conversationId) {
      this.durableBridge.setLastSeededEntryId(this.durableBridge.getLastSeededEntryId(), conversationId);
    }
    return this.durableBridge;
  }

  /** @internal */ commitLocalSlashExchange(
    userText: string,
    replyText: string,
    requestId?: string,
    options?: {
      persistInTranscript?: boolean;
      images?: Array<{ type: "image"; data: string; mimeType: string }>;
    },
  ): void {
    // Slash commands (/swarm, /durable, ...) bypass the normal prompt path, so
    // their attachments must be carried here or the user's images are dropped.
    const attachedImages = Array.isArray(options?.images) ? options.images : [];
    const persistInTranscript = options?.persistInTranscript !== false;
    const manager = this.inner.sessionManager as unknown as {
      appendMessage?: (message: unknown) => string;
    };
    if (!persistInTranscript || typeof manager?.appendMessage !== "function") {
      if (requestId) {
        this.confirmPromptDelivery(requestId, { handled: true });
      }
      return;
    }

    const now = Date.now();
    const userMessage = {
      role: "user" as const,
      content: attachedImages.length
        ? [{ type: "text" as const, text: userText }, ...attachedImages]
        : userText,
      timestamp: now,
    };
    const userEntryId = manager.appendMessage(userMessage);
    if (this.inner.agent?.state) {
      this.inner.agent.state.messages = [...(this.inner.agent.state.messages ?? []), userMessage];
    }
    this.emit({
      type: "message_start",
      message: userMessage,
    });
    const hasQueues =
      typeof (this.inner as { getSteeringMessages?: unknown }).getSteeringMessages === "function"
      && typeof (this.inner as { getFollowUpMessages?: unknown }).getFollowUpMessages === "function";
    this.emit({
      type: "message_end",
      message: userMessage,
      entryId: userEntryId,
      ...(requestId ? { requestId } : {}),
      ...(hasQueues ? { queuedMessages: this.clientQueuedMessages() } : {}),
    });

    const trimmedReply = typeof replyText === "string" ? replyText.trim() : "";
    if (trimmedReply) {
      const activeModel = this.inner.model as { api?: string; provider?: string; id?: string } | undefined;
      const assistantMessage = {
        role: "assistant" as const,
        content: [{ type: "text" as const, text: trimmedReply }],
        api: activeModel?.api ?? "openai-completions",
        provider: activeModel?.provider ?? "awp-command",
        model: activeModel?.id ?? "system-command",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop" as const,
        timestamp: now + 1,
      };
      const replyEntryId = manager.appendMessage(assistantMessage);
      if (this.inner.agent?.state) {
        this.inner.agent.state.messages = [...(this.inner.agent.state.messages ?? []), assistantMessage];
      }
      this.emit({
        type: "message_start",
        message: assistantMessage,
      });
      this.emit({
        type: "message_end",
        message: assistantMessage,
        entryId: replyEntryId,
      });
    }

    if (this.inner.sessionFile) {
      cacheSessionPath(this.inner.sessionId, this.inner.sessionFile);
    }
    invalidateSessionListCache();
    if (requestId) {
      this.confirmPromptDelivery(
        requestId,
        this.inner.sessionFile && existsSync(this.inner.sessionFile)
          ? { sessionFile: this.inner.sessionFile, entryId: userEntryId }
          : { handled: true },
      );
    }
  }

  private appendUserMessageForSidecar(
    promptText: string,
    images: Array<{ type: "image"; data: string; mimeType: string }> | undefined,
    requestId: string | undefined,
    conversationId?: number,
  ): string {
    const userMessage = {
      role: "user" as const,
      content: images?.length
        ? [...(promptText ? [{ type: "text" as const, text: promptText }] : []), ...images]
        : promptText,
      timestamp: Date.now(),
    };
    const manager = this.inner.sessionManager;
    const userEntryId = manager.appendMessage(userMessage);
    if (this.inner.agent?.state) {
      this.inner.agent.state.messages = [...(this.inner.agent.state.messages ?? []), userMessage];
    }
    if (this.inner.sessionFile) {
      cacheSessionPath(this.inner.sessionId, this.inner.sessionFile);
    }
    invalidateSessionListCache();
    if (requestId && this.inner.sessionFile) {
      this.confirmPromptDelivery(requestId, { sessionFile: this.inner.sessionFile, entryId: userEntryId });
    }
    const bridge = this.ensureDurableBridge(conversationId);
    bridge.setLastSeededEntryId(userEntryId, conversationId);
    this.emit({
      type: "message_start",
      message: userMessage,
      ...(this.currentTaskTiming ? { taskTiming: this.currentTaskTiming } : {}),
    });
    this.emit({
      type: "message_end",
      message: userMessage,
      entryId: userEntryId,
      ...(requestId ? { requestId } : {}),
      queuedMessages: this.clientQueuedMessages(),
    });
    return userEntryId;
  }

  async attachDurableSidecarRun(params: {
    conversationId?: number;
    baselineEntryId?: number;
    prompt?: string;
    images?: Array<{ type: "image"; data: string; mimeType: string }>;
    requestId?: string;
    sidecarRequestId?: string;
    skipUserAppend?: boolean;
  }): Promise<void> {
    const trackedReqId = params.sidecarRequestId ?? params.requestId;
    if (trackedReqId) {
      this.activeSidecarRequestIds.add(trackedReqId);
    }
    const bridge = this.ensureDurableBridge(params.conversationId);
    if (typeof params.baselineEntryId === "number" && params.baselineEntryId > 0) {
      bridge.advanceMirroredBaseline(params.baselineEntryId, params.conversationId);
    }
    if (!params.skipUserAppend && typeof params.prompt === "string" && params.prompt.trim()) {
      this.appendUserMessageForSidecar(
        params.prompt,
        params.images,
        params.requestId,
        params.conversationId,
      );
    }
    const wasActive = this.durableRunActive;
    this.durableRunActive = true;
    this.lastActivityAt = Date.now();
    this.resetIdleTimer();
    const client = getDurableWorkerClient();
    const attached = await bridge.attachStream(client);
    if (!attached) {
      const state = await client.getConversationState(
        this.sessionId,
        bridge.getLastMirroredEntryId(),
      );
      if (state) {
        bridge.applyView(state);
      } else if (!wasActive) {
        this.durableRunActive = false;
      }
    }
  }

  /** @internal */ async dispatchGuardedActiveSidecarTurn(params: {
    promptText: string;
    images?: Array<{ type: "image"; data: string; mimeType: string }>;
    requestId?: string;
    whenBusy: "steer" | "followUp";
  }): Promise<GuardedSidecarSubmitOutcome> {
    const durableCtx = this.getDurableDispatchContext();
    const outcome = await submitSidecarTaskGuarded({
      sessionId: this.sessionId,
      prompt: params.promptText,
      sidecar: getDurableWorkerClient(),
      ownershipStore: getDurableRunJournal(),
      requestedRequestId: params.requestId,
      fingerprintScope: params.whenBusy,
      cwd: durableCtx.cwd,
      whenBusy: params.whenBusy,
      model: durableCtx.model,
      thinkingLevel: durableCtx.thinkingLevel,
      instructions: durableCtx.instructions,
      seedEntries: durableCtx.seedEntries,
      seedWatermarkId: durableCtx.seedWatermarkId,
    });
    if (outcome.kind === "accepted") {
      await this.attachDurableSidecarRun({
        conversationId: outcome.conversationId,
        baselineEntryId: outcome.baselineEntryId,
        prompt: params.promptText,
        images: params.images,
        requestId: params.requestId,
        sidecarRequestId: outcome.requestId,
      });
    } else if (outcome.kind === "pending_confirmation" || outcome.kind === "rejected") {
      const message =
        outcome.kind === "pending_confirmation"
          ? `正在确认任务状态（请求 ${outcome.requestId}），已暂停本地回退以防止重复执行`
          : `Sidecar 拒绝了任务提交（${outcome.reason}），已阻止回退至本地执行。`;
      if (params.requestId) {
        this.failPromptDelivery(params.requestId, new Error(message));
      }
      this.emit({
        type: "extension_ui_request",
        id: randomUUID(),
        method: "notify",
        notifyType: "warning",
        message,
      } as ExtensionUiRequest as AgentEvent);
    }
    return outcome;
  }

  async reconcileDurableStateOnStartup(
    preloadedState?: DurableConversationStateResponse | null,
  ): Promise<void> {
    const manager = this.inner.sessionManager as unknown as DurableBridgeSessionManagerLike | undefined;
    const sync = manager && typeof manager.getBranch === "function"
      ? readLatestDurableSync(manager)
      : null;
    const client = getDurableWorkerClient();
    if (!client.isEnabled()) return;

    let state = preloadedState ?? null;
    if (!state) {
      if (sync) {
        const status = await client.ensureRunning();
        if (!status.running || !status.healthy) return;
      } else {
        const health = await client.probeHealth();
        if (!health) return;
      }
      state = await client.getConversationState(this.sessionId, sync?.lastMirroredEntryId ?? 0);
    }
    if (!state || !state.exists) return;

    const bridge = this.ensureDurableBridge(state.conversationId ?? undefined);
    bridge.reconcileBackfill(state);
    if (state.active) {
      this.durableRunActive = true;
      this.resetIdleTimer();
      await bridge.attachStream(client, { afterEntryId: state.latestEntryId });
    }
  }

  isAwaitingInput(): boolean {
    if (!this.isRunning()) return false;
    for (const request of this.pendingUiRequests.values()) {
      if (typeof request.method === "string" && ["select", "confirm", "input", "editor", "custom"].includes(request.method)) {
        return true;
      }
    }
    return false;
  }

  renewIdleTimer(): void {
    if (!this.isAlive()) return;
    this.resetIdleTimer();
  }

  getMcpDebugSnapshot(): DebugMcpHost | null {
    if (!this.mcpHost || typeof this.mcpHost.debugSnapshot !== "function") return null;
    return this.mcpHost.debugSnapshot();
  }

  async abortBackgroundCompaction(timeoutMs = 5000): Promise<void> {
    if (!this.backgroundCompacting && !this.backgroundCompactionPromise) return;
    if (this.backgroundCompacting) {
      this.backgroundCompactionAborted = true;
      try { this.inner.abortCompaction?.(); } catch { /* ignore */ }
    }
    const pending = this.backgroundCompactionPromise;
    if (!pending) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        pending.then(() => undefined, () => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(0, timeoutMs));
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  getIdleCompactionHandle(): IdleCompactionSessionHandle | null {
    if (!this._alive) return null;
    const getContextUsage = this.inner?.getContextUsage;
    const compactFn = this.inner?.compact;
    let hasPendingWork = false;
    try { hasPendingWork = this.ownsPendingPromptWork(); } catch { hasPendingWork = true; }
    let persisted = false;
    try {
      persisted = Boolean(this.sessionFile && existsSync(this.sessionFile))
        && Boolean(this.inner?.sessionManager) && !this.hasUnpersistedSession();
    } catch { persisted = false; }
    return {
      sessionId: this.sessionId,
      alive: this.isAlive(),
      running: this.isRunning(),
      awaitingInput: this.isAwaitingInput(),
      hasPendingWork,
      chatOnly: this.chatOnly,
      subagent: this.suppressCompletionNotifications,
      persisted,
      autoCompactionEnabled: this.inner.autoCompactionEnabled !== false,
      lastActivityAt: this.lastActivityAt,
      getContextUsage: () => {
        if (typeof getContextUsage !== "function") return null;
        try { return getContextUsage.call(this.inner) ?? null; } catch { return null; }
      },
      getPromptCacheExpiresAt: () => {
        try {
          const messages = this.inner?.agent?.state?.messages;
          if (Array.isArray(messages)) {
            for (let i = messages.length - 1; i >= 0; i -= 1) {
              const msg = messages[i] as { role?: unknown; timestamp?: unknown; usage?: unknown; model?: string | null; provider?: string | null } | undefined;
              if (msg?.role !== "assistant") continue;
              const expiresAt = resolvePromptCacheExpiresAt(msg);
              if (expiresAt !== null) return expiresAt;
            }
          }
          const entries = this.inner?.sessionManager?.getEntries?.();
          if (Array.isArray(entries)) {
            for (let i = entries.length - 1; i >= 0; i -= 1) {
              const entry = entries[i] as { type?: unknown; message?: { role?: unknown; timestamp?: unknown; usage?: unknown; model?: string | null; provider?: string | null } } | undefined;
              if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
              const expiresAt = resolvePromptCacheExpiresAt(entry.message);
              if (expiresAt !== null) return expiresAt;
            }
          }
        } catch {
          // Graceful degradation when cache TTL is unavailable.
        }
        return null;
      },
      isStillIdle: () => {
        try {
          return this.isAlive() && !this.isRunning() && !this.isAwaitingInput() && !this.ownsPendingPromptWork();
        } catch {
          return false;
        }
      },
      compact: async () => {
        if (typeof compactFn !== "function") return;
        this.backgroundCompacting = true;
        this.backgroundCompactionSawEndEvent = false;
        this.backgroundCompactionAborted = false;
        let compactionRun!: Promise<unknown>;
        compactionRun = (async () => {
          try {
            const result = await compactFn.call(this.inner);
            if (
              this._alive
              && !this.backgroundCompactionAborted
              && !this.backgroundCompactionSawEndEvent
            ) {
              this.emit({
                type: "compaction_end",
                background: true,
                reason: "idle",
                aborted: false,
                ...(result && typeof result === "object" ? { result } : {}),
              } as AgentEvent);
            }
            return result;
          } finally {
            this.backgroundCompacting = false;
            this.backgroundCompactionSawEndEvent = false;
            this.backgroundCompactionAborted = false;
            if (this.backgroundCompactionPromise === compactionRun) {
              this.backgroundCompactionPromise = null;
            }
            invalidateSessionListCache();
          }
        })();
        this.backgroundCompactionPromise = compactionRun;
        return await compactionRun;
      },
      abortCompaction: () => {
        void this.abortBackgroundCompaction();
      },
    };
  }

  getDebugSnapshot(): DebugWrapperSnapshot {
    const inner = this.inner;
    const idleDeadlineAt = this.idleDeadlineAt;
    return {
      sessionId: this.sessionId,
      state: this.isAlive() ? "alive" : "closing",
      stale: false,
      subagent: this.suppressCompletionNotifications,
      chatOnly: this.chatOnly,
      createdAt: this.createdAt,
      startedAt: this.startedAt,
      closingAt: this.closingAt,
      extensions: this.extensionBindingError !== null
        ? "failed"
        : this.extensionsBound
          ? "bound"
          : this.extensionBindingPromise ? "binding" : "none",
      run: {
        running: this.isRunning(),
        streaming: inner.isStreaming === true,
        promptRunning: this.pendingPromptCount > 0,
        pendingPrompts: Math.max(0, this.pendingPromptCount - 1),
        bashRunning: inner.isBashRunning === true,
        compacting: inner.isCompacting === true,
        retrying: (inner as unknown as { isRetrying?: boolean }).isRetrying === true,
        queuedMessages: typeof (inner as { pendingMessageCount?: unknown }).pendingMessageCount === "number"
          ? (inner as { pendingMessageCount: number }).pendingMessageCount
          : (typeof inner.getSteeringMessages === "function" ? inner.getSteeringMessages().length : 0)
            + (typeof inner.getFollowUpMessages === "function" ? inner.getFollowUpMessages().length : 0),
        waitingForMcp: this.mcpPromptWait !== null,
        runningTools: this.activeToolEvents.size,
        mutatingCommands: this.activeMutatingCommands,
        replacement: this.sessionReplacement,
      },
      idle: {
        timeoutMs: SESSION_IDLE_TIMEOUT_MS,
        nextCheckAt: idleDeadlineAt,
        lastResetAt: this.idleLastResetAt,
        forcedByStop: this.forceShutdownOnIdle && idleDeadlineAt !== null,
      },
      awaitingInput: this.isAwaitingInput(),
      pendingUiRequests: this.pendingUiRequests.size,
      customUis: this.activeCustomUis.size,
      eventListeners: this.listeners.size,
      lastEvent: this.lastEventType !== null && this.lastEventAt !== null
        ? { type: this.lastEventType, at: this.lastEventAt }
        : null,
      lastCommand: this.lastCommandType !== null && this.lastCommandAt !== null
        ? { type: this.lastCommandType, at: this.lastCommandAt }
        : null,
    };
  }

  /**
   * Drop this idle wrapper when the on-disk JSONL has an entry the in-memory
   * index never saw (another pi process appended). Rechecks isRunning() so a
   * prompt that started during the probe cannot be disposed.
   */
  private ownsPendingPromptWork(): boolean {
    // Idle model streaming is not an empty owner: accepted follow-ups can be
    // retained after Stop, and dequeued objects remain owned through fsync.
    // Never destroy these identities merely to refresh a stale history index.
    const queues = this.inner.agent as unknown as {
      steeringQueue?: { messages: object[] }; followUpQueue?: { messages: object[] };
    };
    return Boolean(this.closing || this.promptAdmissionOwners || this.activeMutatingCommands
      || this.startedPromptRequestId || this.activePromptRequestIds.size
      || this.pendingNativePrompts.size || this.pendingDeliveryCommits.size || this.queuedDeliveries.size || this.abortCleanupPromise
      || queues.steeringQueue?.messages.length || queues.followUpQueue?.messages.length
      || this.inner.getSteeringMessages().length || this.inner.getFollowUpMessages().length);
  }

  evictIfDiskAhead(): boolean {
    if (!this.isAlive() || this.isRunning() || this.ownsPendingPromptWork()) return false;
    const diskLatestId = readLatestSessionEntryId(this.sessionFile);
    if (!diskLatestId || this.inner.sessionManager.getEntry(diskLatestId)) return false;
    if (this.isRunning() || this.ownsPendingPromptWork()) return false;
    this.destroy();
    invalidateSessionListCache();
    return true;
  }

  getPendingProjectRequests(): { id: string; method: string }[] {
    return [...this.pendingUiRequests.values()].flatMap(request =>
      typeof request.id === "string" && typeof request.method === "string"
        && ["select", "confirm", "input", "editor", "custom"].includes(request.method)
        ? [{ id: request.id, method: request.method }] : []);
  }

  // Read the same live requests replayed to SSE subscribers, without waiting
  // for SDK state/history or starting an idle session.
  getPendingExtensionUiRequests(): AgentEvent[] {
    return [...this.pendingUiRequests.values()];
  }

  isChatOnly(): boolean {
    return this.chatOnly;
  }

  hasSuppressedCompletionNotifications(): boolean {
    return this.suppressCompletionNotifications;
  }

  /** @internal */ startedPromptRequestId: string | null = null;
  /** @internal */ promptReceiptMessages = new WeakMap<object, string>();
  // Presentation identity survives active-queue retirement for this exact SDK
  // message object. Weak keys do not retain old messages; no text/hash matching.
  private deliveredPromptIdentities = new WeakMap<object, { requestId: string; fingerprint: string }>();
  // References to accepted SDK queue objects bridge dequeue -> public user
  // delivery. They never enqueue, execute, or replay a task independently.
  /** @internal */ queuedDeliveries = new Map<object, "steering" | "followUp">();
  private queueUpdateScheduled = false;
  private mutatingPromptQueue = false;
  /** @internal */ currentTaskTiming: TaskTiming | null = null;

  getCurrentTaskTiming(): TaskTiming | null {
    if (!this.isRunning()) return null;
    return this.currentTaskTiming ? { ...this.currentTaskTiming } : null;
  }

  /** @internal */ clientQueuedMessages(): { steering: string[]; followUp: string[]; requestIds?: { steering: (string | null)[]; followUp: (string | null)[] } } {
    const queues = this.inner.agent as unknown as { steeringQueue?: { messages: object[] }; followUpQueue?: { messages: object[] } };
    if (!queues.steeringQueue || !queues.followUpQueue) return {
      steering: [...this.inner.getSteeringMessages()], followUp: [...this.inner.getFollowUpMessages()],
    };
    const raw = { steering: queues.steeringQueue.messages, followUp: queues.followUpQueue.messages };
    const active = new Set([...raw.steering, ...raw.followUp]);
    for (const kind of ["steering", "followUp"] as const) {
      for (const message of raw[kind]) if (this.queuedDeliveries.has(message)) {
        // Preserve the SDK's latest reorder/promotion when a batch is drained.
        this.queuedDeliveries.delete(message);
        this.queuedDeliveries.set(message, kind);
      }
    }
    const pending = { steering: [] as object[], followUp: [] as object[] };
    for (const [message, kind] of this.queuedDeliveries) if (!active.has(message)) pending[kind].push(message);
    return {
      steering: [...pending.steering, ...raw.steering].map(extractMessageText),
      followUp: [...pending.followUp, ...raw.followUp].map(extractMessageText),
      ...([...pending.steering, ...raw.steering, ...pending.followUp, ...raw.followUp].length ? { requestIds: {
        steering: [...pending.steering, ...raw.steering].map(message => this.promptReceiptMessages.get(message) ?? null),
        followUp: [...pending.followUp, ...raw.followUp].map(message => this.promptReceiptMessages.get(message) ?? null),
      } } : {}),
    };
  }

  /** @internal */ publishQueueUpdate(): void {
    this.emit({ type: "queue_update", ...this.clientQueuedMessages() });
  }
  /** @internal */ activePromptRequestIds = new Set<string>();

  isPromptRequestActive(requestId: string): boolean {
    if (!this.isAlive()) return false;
    if (this.activePromptRequestIds.has(requestId)) return true;
    for (const message of this.queuedDeliveries.keys()) {
      if (this.promptReceiptMessages.get(message) === requestId) return true;
    }
    const queues = this.inner.agent as unknown as { steeringQueue?: { messages: object[] }; followUpQueue?: { messages: object[] } };
    for (const queue of [queues.steeringQueue, queues.followUpQueue]) {
      for (const message of queue?.messages ?? []) if (this.promptReceiptMessages.get(message) === requestId) return true;
    }
    return false;
  }

  /** @internal */ failPromptDelivery(requestId: string, error: unknown): void {
    // Once this wrapper is retired, even an uncertainty write is stale-owner
    // activity. Leave the durable original untouched for the current owner.
    if (!this._alive || this.deliveryCommitsSealed) return;
    console.error("[agent-web] prompt persistence remains unconfirmed:", error instanceof Error ? error.message : String(error));
    try { markPromptDeliveryUnconfirmed(this.sessionId, requestId); }
    catch (saveError) { console.error("[agent-web] could not persist failed receipt:", saveError instanceof Error ? saveError.message : String(saveError)); }
    if (this._alive) this.emit({ type: "prompt_delivery", requestId, receipt: { status: "unconfirmed" } });
  }

  /** @internal */ confirmPromptDelivery(requestId: string, evidence: Parameters<typeof commitPromptDelivery>[2]): void {
    if (!this._alive || this.deliveryCommitsSealed) return;
    const commit = commitPromptDelivery(this.sessionId, requestId, evidence).then(() => {
      // Emit only the durable, request-scoped receipt, after fsync. Admission and
      // model completion are neither a persistence acknowledgement nor a replay.
      const receipt = getPromptReceipt(this.sessionId, requestId);
      if (receipt.status === "committed" && this._alive) this.emit({ type: "prompt_delivery", requestId, receipt });
    }).catch((error) => {
      this.failPromptDelivery(requestId, error);
    }).finally(() => { this.pendingDeliveryCommits.delete(commit); });
    this.pendingDeliveryCommits.add(commit);
  }

  /** New owners must not open the transcript while this owner's receipt fsync is pending. */
  async waitForDeliveryCommits(): Promise<void> {
    while (this.pendingDeliveryCommits.size) {
      await Promise.allSettled([...this.pendingDeliveryCommits]);
    }
  }

  /** Stop accepting receipt commits before an over-time shutdown is overtaken. */
  sealDeliveryCommits(): void {
    this.deliveryCommitsSealed = true;
  }

  /** @internal */ async withQueueAdmission<T>(operation: () => T): Promise<T> {
    const release = await this.acquirePromptAdmission();
    try { return operation(); }
    finally { release(); }
  }

  /** @internal */ mutatePromptQueue<T extends object>(
    action: () => T,
    recalling = false,
    handoff?: { requestId: string; message: string; images: Array<{ data: string; mimeType: string }> },
  ): T & { cancelledPromptRequestIds: string[]; recalledPromptRequestIds?: string[]; handoffPromptRequestIds?: string[] } {
    return withPromptQueueTransaction(this.sessionId, (tx) => {
      const queues = this.inner.agent as unknown as { steeringQueue: { messages: object[] }; followUpQueue: { messages: object[] } };
      const before = [...queues.steeringQueue.messages, ...queues.followUpQueue.messages];
      const queuedSnapshot = snapshot(this.inner);
      const queuedItems = [...queuedSnapshot.steering, ...queuedSnapshot.followUp];
      if (queuedItems.length !== before.length) throw new Error("Queue snapshot is inconsistent");
      for (const item of queuedItems) {
        const message = getQueuedMessageIdentity(this.inner, item.token);
        const queued = getQueuedMessage(this.inner, item.token);
        const requestId = this.promptReceiptMessages.get(message);
        if (!requestId) throw new Error("Queue request identity is unavailable");
        tx.assertMutable(requestId, { message: queued.text, images: queued.images });
      }
      let result: T;
      this.mutatingPromptQueue = true;
      try { result = action(); }
      finally { this.mutatingPromptQueue = false; }
      const remaining = new Set([...queues.steeringQueue.messages, ...queues.followUpQueue.messages]);
      const removedIds = before.filter(message => !remaining.has(message)).map(message => this.promptReceiptMessages.get(message));
      if (handoff && (removedIds.length !== 1 || removedIds[0] !== handoff.requestId)) {
        throw new Error("Handoff removed an unexpected queue object");
      }
      if (recalling || handoff) {
        if ("entries" in result && Array.isArray(result.entries)) {
          result = { ...result, entries: result.entries.map((entry, index) => ({ ...entry,
            ...(removedIds[index] ? { requestId: removedIds[index] } : {}),
          })) };
        } else if (removedIds.length === 1 && removedIds[0]) {
          result = { ...result, requestId: removedIds[0] };
        }
      }
      const cancelledPromptRequestIds: string[] = [];
      const recalledPromptRequestIds: string[] = [];
      const handoffPromptRequestIds: string[] = [];
      for (const message of before) {
        const requestId = this.promptReceiptMessages.get(message);
        if (!requestId || remaining.has(message)) continue;
        // These operations remove exact SDK queue objects synchronously. Do not
        // infer cancellation from matching text or from a later empty queue.
        if (handoff) {
          tx.handoff(requestId, { message: handoff.message, images: handoff.images });
          handoffPromptRequestIds.push(requestId);
        } else if (recalling) {
          if (!tx.recall(requestId)) throw new Error("Queue recall receipt could not be confirmed");
          recalledPromptRequestIds.push(requestId);
        } else {
          if (!tx.cancel(requestId)) throw new Error("Queue cancellation receipt could not be confirmed");
          cancelledPromptRequestIds.push(requestId);
        }
        this.promptReceiptMessages.delete(message);
        this.queuedDeliveries.delete(message);
      }
      this.publishQueueUpdate();
      return { ...result, cancelledPromptRequestIds, ...(recalling ? { recalledPromptRequestIds } : {}), ...(handoff ? { handoffPromptRequestIds } : {}) };
    });
  }

  /** Bind each ephemeral queue token to the exact request ID owned by this
   * wrapper. The snapshot and object lookups are synchronous, so an SDK queue
   * drain cannot interleave between them. Missing identities are not eligible. */
  /** @internal */ queueHandoffCandidates() {
    const snap = snapshot(this.inner);
    const attach = (item: typeof snap.followUp[number]) => ({
      ...item,
      requestId: this.promptReceiptMessages.get(getQueuedMessageIdentity(this.inner, item.token)) ?? null,
    });
    return { ...snap, steering: snap.steering.map(attach), followUp: snap.followUp.map(attach) };
  }

  /** Park one exact follow-up without invoking the user-facing recall/draft
   * handshake. The coordinator must first durably reserve the original payload;
   * this step is not a peer delivery or proof of business completion. */
  /** @internal */ parkQueuedForHandoff(token: unknown, expectedRequestId: unknown) {
    if (!validPromptRequestId(expectedRequestId)) throw new Error("A valid expected request ID is required");
    const message = getQueuedMessageIdentity(this.inner, token);
    if (this.promptReceiptMessages.get(message) !== expectedRequestId) throw new Error("Queue token and request ID do not match");
    const queued = getQueuedMessage(this.inner, token);
    if (queued.kind !== "followUp") throw new Error("Only follow-up messages may be handed off");
    if (getPromptReceipt(this.sessionId, expectedRequestId).status !== "accepted") throw new Error("Queue receipt is not safely accepted");
    const original = getUncommittedPromptSubmissions(this.sessionId).find((row) => row.requestId === expectedRequestId);
    const originalImages = original?.images ?? [];
    if (!original || original.message !== queued.text || originalImages.length !== queued.images.length ||
        originalImages.some((image, i) => image.data !== queued.images[i].data || image.mimeType !== queued.images[i].mimeType)) {
      throw new Error("Queued payload differs from the durable original");
    }
    try {
      const result = this.mutatePromptQueue(() => recall(this.inner, token), false, {
        requestId: expectedRequestId, message: queued.text, images: queued.images,
      });
      if (result.requestId !== expectedRequestId || result.handoffPromptRequestIds?.length !== 1 ||
          result.handoffPromptRequestIds[0] !== expectedRequestId || getPromptReceipt(this.sessionId, expectedRequestId).status !== "handoff") {
        throw new Error("Handoff receipt could not be confirmed");
      }
      return result;
    } catch (error) {
      // A failure can occur after the SDK object was removed but before its
      // receipt fsync. Never dispatch a peer from this result. Clearing only
      // the stale in-memory ownership lets the existing inbox recovery inspect
      // the original on the next read; if it is still queued leave it intact.
      const queues = this.inner.agent as unknown as { steeringQueue: { messages: object[] }; followUpQueue: { messages: object[] } };
      if (![...queues.steeringQueue.messages, ...queues.followUpQueue.messages].includes(message)) {
        this.promptReceiptMessages.delete(message);
        this.queuedDeliveries.delete(message);
        this.publishQueueUpdate();
      }
      throw error;
    }
  }

  start(): void {
    this.startedAt ??= Date.now();
    this.unsubscribe = this.inner.subscribe((event: AgentEvent) => {
      this.lastEventType = typeof event.type === "string" ? event.type : null;
      this.lastEventAt = Date.now();
      if (event.type === "queue_update") {
        // The SDK publishes additions before inserting the raw object and
        // removals before awaiting message_start extensions. Project after its
        // synchronous mutation, retaining dequeued objects until message_end.
        if (!this.mutatingPromptQueue && !this.queueUpdateScheduled) {
          this.queueUpdateScheduled = true;
          // SDK queue notifications precede the prompt's preflight identity
          // binding. Use the existing admission transaction, not a new queue,
          // so viewers never receive an unbound copy of the same submission.
          void this.promptAdmissionTail.then(() => {
            this.queueUpdateScheduled = false;
            if (this.isAlive()) this.publishQueueUpdate();
          });
        }
        return;
      }
      let deliveredRequestId: string | undefined;
      let deliveryToConfirm: string | undefined;
      if (event.type === "message_start") {
        reconcileDeliveredImageOnlyMessage(this.inner, event.message);
        const userMsg = event.message as object;
        const isUser = (event.message as { role?: string } | undefined)?.role === "user";
        if (isUser) {
          // SDK accepts caller-owned objects: a new start is a new lifecycle.
          this.deliveredPromptIdentities.delete(userMsg);
          const queueKind = this.queuedDeliveries.get(userMsg);
          if (this.startedPromptRequestId) {
            const reqId = this.startedPromptRequestId;
            this.promptReceiptMessages.set(userMsg, reqId);
            this.startedPromptRequestId = null;
            if (!this.currentTaskTiming || this.currentTaskTiming.requestId !== reqId) {
              this.currentTaskTiming = createTaskTiming(Date.now(), { taskId: reqId, requestId: reqId });
            }
          } else if (queueKind === "followUp") {
            const reqId = this.promptReceiptMessages.get(userMsg);
            const taskId = reqId || (userMsg as any).id || (typeof randomUUID === "function" ? randomUUID() : `task-${Date.now()}`);
            this.currentTaskTiming = createTaskTiming(Date.now(), { taskId, requestId: reqId ?? undefined });
          } else if (queueKind === "steering") {
            // steering 属于当前任务，绝对不重置 timing
          } else if (!this.currentTaskTiming) {
            const reqId = this.promptReceiptMessages.get(userMsg);
            const taskId = reqId || (userMsg as any).id || (typeof randomUUID === "function" ? randomUUID() : `task-${Date.now()}`);
            this.currentTaskTiming = createTaskTiming(Date.now(), { taskId, requestId: reqId ?? undefined });
          }
        }
      }
      if (event.type === "message_end" && event.message && typeof event.message === "object") {
        this.queuedDeliveries.delete(event.message);
        const requestId = this.promptReceiptMessages.get(event.message);
        let fingerprint: string | undefined;
        try { fingerprint = createHash("sha256").update(JSON.stringify(event.message)).digest("hex"); } catch { /* Unserializable identity is not reusable. */ }
        const priorDelivery = this.deliveredPromptIdentities.get(event.message);
        deliveredRequestId = requestId ?? (fingerprint && priorDelivery?.fingerprint === fingerprint ? priorDelivery.requestId : undefined);
        if (requestId) {
          deliveryToConfirm = requestId;
          if (fingerprint) this.deliveredPromptIdentities.set(event.message, { requestId, fingerprint });
          else this.deliveredPromptIdentities.delete(event.message);
          this.promptReceiptMessages.delete(event.message);
        }
      }
      if (event.type === "agent_start") {
        this.setWorkspaceWriting(true);
        this.lastActivityAt = Date.now();
        if (!this.agentRunNeedsCompletion || !this.activePiRunId) {
          this.agentRunNeedsCompletion = true;
          this.activePiRunId = randomUUID();
          this.activePiRunStartedAt = Date.now();
          try { this.activePiRunInitialTail = this.inner.sessionManager.getBranch().at(-1)?.id ?? null; }
          catch { this.activePiRunInitialTail = undefined; }
        }
        void this.flushPendingPiRunSettlements();
        try { recordPiRunStarted(this.sessionId, this.activePiRunId, this.activePiRunStartedAt ?? Date.now()); }
        catch (error) {
          console.error("[agent-web] Pi run start receipt is unavailable:", error instanceof Error ? error.message : error);
        }
        this.activePiRunEnded = false;
        this.activePiRunSettled = false;
        this.activePiRunStopReason = null;
        getProjectStatusLedger().begin(this.sessionId, this.activePiRunId);
        const durableMode = this.pendingDurableMode;
        this.pendingDurableMode = "standard";
        this.activePiRunMode = durableMode;
        this.activePiRunJournalCompleted = false;
        try {
          let durableTurnId: string | null = null;
          try { durableTurnId = this.latestUserEntryId() ?? null; } catch { durableTurnId = null; }
          getDurableRunJournal().beginRun({
            runId: this.activePiRunId!,
            sessionId: this.sessionId,
            turnId: durableTurnId,
            mode: durableMode,
            startedAt: this.activePiRunStartedAt ?? Date.now(),
          });
        } catch { /* Durable run journal bookkeeping must never disrupt agent_start. */ }
      }
      if (event.type === "agent_end") {
        this.setWorkspaceWriting(false);
        const agentEndNow = Date.now();
        this.lastActivityAt = agentEndNow;
        const messages = Array.isArray(event.messages) ? event.messages : this.inner.agent.state?.messages || [];
        const last = messages.at(-1) as { role?: string; stopReason?: string; errorMessage?: unknown } | undefined;
        const hasAssistantStopReason = last?.role === "assistant" && typeof last.stopReason === "string";
        const stopReason = hasAssistantStopReason ? last.stopReason! : "error";
        this.activePiRunEnded = Boolean(this.activePiRunId && hasAssistantStopReason);
        this.activePiRunStopReason = stopReason;
        // Only a real, persisted message entry may be compared to what a tab displayed.
        let terminalEntryId: string | undefined;
        if (this.activePiRunId && stopReason === "stop" && this.activePiRunInitialTail !== undefined && Array.isArray(event.messages)) {
          try {
            const lastEntry = this.inner.sessionManager.getBranch().at(-1);
            if (lastEntry?.type === "message" && lastEntry.id !== this.activePiRunInitialTail &&
              lastEntry.message === last) terminalEntryId = lastEntry.id;
          } catch { /* Missing entry proof must not affect completion delivery. */ }
        }
        getProjectStatusLedger().finish(this.sessionId, stopReason, this.suppressCompletionNotifications,
          this.activePiRunId ?? undefined, terminalEntryId);
        invalidateSessionListCache();
        // Every tool call of the run has finished; nothing is left to replay.
        this.activeToolEvents.clear();
        try {
          const queuedAfterEnd = this.clientQueuedMessages();
          const hasQueuedNext = queuedAfterEnd.steering.length > 0 || queuedAfterEnd.followUp.length > 0;
          const sessionTitle =
            typeof this.inner.sessionManager.getSessionName === "function"
              ? (this.inner.sessionManager.getSessionName() ?? undefined)
              : undefined;
          getDurableRunJournal().completeRun(this.sessionId, {
            runId: this.activePiRunId ?? undefined,
            stopReason,
            sessionTitle,
            deferNotification: hasQueuedNext,
          });
          this.activePiRunJournalCompleted = true;
        } catch { /* Durable run journal bookkeeping must never disrupt agent_end. */ }
        if (this.pendingThinkingRestore !== null) {
          const restoreLevel = this.pendingThinkingRestore;
          this.pendingThinkingRestore = null;
          try {
            this.setThinkingLevel(restoreLevel);
          } catch { /* ignore */ }
        }

        const pendingTtsr = this.pendingTtsrRetry;
        this.pendingTtsrRetry = null;
        if (pendingTtsr && !this.queuePausedByStop && !this.abortCleanupPromise) {
          this.emit({
            type: "resilience_notice",
            kind: "ttsr_interrupt",
            ruleId: pendingTtsr.ruleId,
            ruleName: pendingTtsr.ruleName,
          } as AgentEvent);
          this.emit({
            type: "ttsr_rule_triggered",
            ruleId: pendingTtsr.ruleId,
            ruleName: pendingTtsr.ruleName,
          } as AgentEvent);
          queueMicrotask(() => {
            if (this.queuePausedByStop || this.abortCleanupPromise || !this.isAlive()) return;
            void this.send({
              type: "prompt",
              message: pendingTtsr.reminderText,
              internalAutoResume: true,
            }).catch(() => {});
          });
        }

        if (stopReason === "error" && last?.errorMessage) {
          const errorText = String(last.errorMessage);
          const activeModel = this.inner.model as { provider?: string; id?: string } | undefined;
          let handledByResilience = false;

          if (!pendingTtsr && !this.queuePausedByStop && !this.abortCleanupPromise && activeModel?.provider && activeModel?.id) {
            if (this.turnPoolRotations < 3) {
              const rotated = rotateCredentialAfterFailure(activeModel.provider, this.sessionId, { error: errorText });
              if (rotated) {
                this.turnPoolRotations += 1;
                handledByResilience = true;
                this.emit({
                  type: "resilience_notice",
                  kind: "credential_rotated",
                  provider: activeModel.provider,
                  keyLabel: rotated.label || rotated.entryId,
                  message: `凭据池已自动轮转 Key（${activeModel.provider} -> ${rotated.label || rotated.entryId}）`,
                } as AgentEvent);
                queueMicrotask(() => {
                  if (this.queuePausedByStop || this.abortCleanupPromise || !this.isAlive()) return;
                  void this.send({
                    type: "prompt",
                    message: "Continue where you left off.",
                    internalAutoResume: true,
                  }).catch(() => {});
                });
              }
            }

            if (!handledByResilience && this.turnFallbackHops < 3) {
              const fallback = selectFallbackForFailedSession({
                sessionId: this.sessionId,
                currentProvider: activeModel.provider,
                currentModelId: activeModel.id,
                currentThinkingLevel: String((this.inner as { thinkingLevel?: string }).thinkingLevel ?? this.inner.agent?.state?.thinkingLevel ?? ""),
                errorText,
                modelLookup: {
                  find: (p, id) => this.inner.modelRuntime?.getModel?.(p, id),
                },
              });
              if (fallback) {
                const targetModel = this.inner.modelRuntime?.getModel?.(fallback.candidate.provider, fallback.candidate.id);
                if (targetModel) {
                  this.turnFallbackHops += 1;
                  handledByResilience = true;
                  const runIdSnapshot = this.activePiRunId ?? `agent-end-${agentEndNow}`;
                  void (async () => {
                    if (this.queuePausedByStop || this.abortCleanupPromise || !this.isAlive()) return;
                    if (this.inner.modelRuntime?.checkAuth && !(await this.inner.modelRuntime.checkAuth(targetModel.provider))) {
                      throw new Error(`Fallback provider ${targetModel.provider} has no configured auth`);
                    }
                    if (this.queuePausedByStop || this.abortCleanupPromise || !this.isAlive()) return;
                    await this.inner.setModel(targetModel);
                    if (fallback.candidate.thinkingLevel && fallback.candidate.thinkingLevel !== "auto") {
                      this.setThinkingLevel(fallback.candidate.thinkingLevel);
                    }
                    if (this.queuePausedByStop || this.abortCleanupPromise || !this.isAlive()) return;
                    this.emit({
                      type: "resilience_notice",
                      kind: "model_fallback",
                      from: `${activeModel.provider}/${activeModel.id}`,
                      to: `${fallback.candidate.provider}/${fallback.candidate.id}`,
                      message: `模型遇限，已自动降级切换为 ${fallback.candidate.provider}/${fallback.candidate.id}`,
                    } as AgentEvent);
                    await this.send({
                      type: "prompt",
                      message: "Continue where you left off.",
                      internalAutoResume: true,
                    });
                  })().catch(() => {
                    void recordUsageLimitFailureWithFallback({
                      sessionId: this.sessionId,
                      sessionFile: this.sessionFile || null,
                      runId: runIdSnapshot,
                      error: errorText,
                      runCompletedAt: agentEndNow,
                      provider: activeModel?.provider ?? null,
                      modelId: activeModel?.id ?? null,
                    }).catch(() => {});
                  });
                }
              }
            }
          }

          if (!handledByResilience && !pendingTtsr) {
            void recordUsageLimitFailureWithFallback({
              sessionId: this.sessionId,
              sessionFile: this.sessionFile || null,
              runId: this.activePiRunId ?? `agent-end-${agentEndNow}`,
              error: last.errorMessage,
              runCompletedAt: agentEndNow,
              provider: activeModel?.provider ?? null,
              modelId: activeModel?.id ?? null,
            }).catch(() => {});
          }
        } else if (stopReason === "stop") {
          this.turnPoolRotations = 0;
          this.turnFallbackHops = 0;
          const activeModel = this.inner.model as { provider?: string } | undefined;
          if (activeModel?.provider) {
            const pinnedId = getPinnedCredentialEntryId(activeModel.provider, this.sessionId);
            if (pinnedId) markCredentialSuccess(activeModel.provider, pinnedId);
          }
          try { recordUsageLimitRunSucceeded(this.sessionId); } catch { /* ignore */ }
        }
      }
      this.trackActiveToolEvent(event);
      if (IDLE_RESET_EVENT_TYPES.has(event.type)) this.resetIdleTimer();
      // Deliver the user bubble and current queue as one wire event. A consumer
      // need not wait for a DOM mirror or another state request to remove it.
      if (event.type === "message_start" && (event.message as { role?: string } | undefined)?.role === "user") {
        this.emit({ ...event, ...(this.currentTaskTiming ? { taskTiming: this.currentTaskTiming } : {}) } as AgentEvent);
      } else if (event.type === "message_end" && (event.message as { role?: string } | undefined)?.role === "user") {
        this.emitUserMessageEnd({ ...event, ...(deliveredRequestId ? { requestId: deliveredRequestId } : {}), queuedMessages: this.clientQueuedMessages() } as AgentEvent, deliveryToConfirm);
      } else if (this.backgroundCompacting && (event.type === "compaction_start" || event.type === "auto_compaction_start")) {
        // Silent background compaction: suppress start banner and UI lock events.
      } else if (this.backgroundCompacting && (event.type === "compaction_end" || event.type === "auto_compaction_end")) {
        this.backgroundCompactionSawEndEvent = true;
        this.emit({ ...event, background: true } as AgentEvent);
      } else {
        this.emit(event.type === "message_end" ? this.withTranscriptNotices(event) : event);
      }
      if (event.type === "agent_settled") {
        this.activePiRunSettled = true;
        void this.notifyAgentRunCompleteIfIdle();
      }
    });
    this.resetIdleTimer();
  }

  /**
   * Keep the latest start or update of each running tool call for onEvent() to
   * replay. Calls a tool makes itself (a codemode script's, which carry
   * `parentToolCallId`) are left out: a reconnecting client would show each as a
   * top-level tool, and the parent's own update already reports them. A nested
   * end can still arrive after its parent's, and is ignored like the rest.
   */
  private withTranscriptNotices(event: AgentEvent): AgentEvent {
    const message = event.message as { role?: unknown } | undefined;
    if (this.listeners.size === 0 || message?.role !== "assistant") return event;
    try {
      const manager = this.inner.sessionManager;
      const settings = readNoticeSettings(manager.getCwd());
      if (!settings.cacheMisses && !settings.reasoningDrops) return event;
      const entries = manager.getEntries() as unknown as SessionEntry[];
      const notices = shownNotices(collectLiveAssistantNotices(
        entries,
        manager.getBranch() as unknown as SessionEntry[],
        message,
        withSessionPrices(entries, this.inner.modelRuntime),
      ), settings);
      return notices.length > 0 ? { ...event, transcriptNotices: notices } : event;
    } catch (error) {
      console.warn("[agent-web] transcript notices failed:", error instanceof Error ? error.message : error);
      return event;
    }
  }

  private setWorkspaceWriting(active: boolean): void {
    if (!this.cwd) return;
    if (active) {
      if (this.activeWorkspaceWriterId) return;
      try {
        const reg = registerWorkspaceWriter({
          writerId: `session:${this.sessionId}`,
          cwd: this.cwd,
          kind: "session",
          sessionId: this.sessionId,
          label: `会话 ${this.sessionId.slice(0, 8)}`,
        });
        this.activeWorkspaceWriterId = reg.writerId;
      } catch {
        this.activeWorkspaceWriterId = null;
      }
      return;
    }
    if (this.activeWorkspaceWriterId) {
      try {
        unregisterWorkspaceWriter(this.activeWorkspaceWriterId, this.cwd);
      } catch {}
      this.activeWorkspaceWriterId = null;
    }
  }

  private trackActiveToolEvent(event: AgentEvent): void {
    const toolCallId = event.toolCallId;
    if (typeof toolCallId !== "string" || isNestedToolExecutionEvent(event)) return;
    if (event.type === "tool_execution_start" || event.type === "tool_execution_update") {
      this.activeToolEvents.set(toolCallId, event);
      if (event.type === "tool_execution_start") {
        const toolName = typeof (event as { toolName?: unknown }).toolName === "string"
          ? (event as { toolName?: string }).toolName!
          : "unknown";
        try {
          getDurableRunJournal().recordToolStart(this.sessionId, {
            toolCallId,
            toolName,
            runId: this.activePiRunId ?? undefined,
          });
        } catch { /* Durable run journal tool tracking must never disrupt events. */ }
      }
    } else if (event.type === "tool_execution_end") {
      this.activeToolEvents.delete(toolCallId);
      const nestedPrefix = `${toolCallId}/`;
      for (const id of this.activeToolEvents.keys()) {
        if (id.startsWith(nestedPrefix)) this.activeToolEvents.delete(id);
      }
      try {
        getDurableRunJournal().recordToolEnd(this.sessionId, toolCallId, {
          runId: this.activePiRunId ?? undefined,
        });
      } catch { /* Durable run journal tool tracking must never disrupt events. */ }
    }
  }

  private async flushPendingPiRunSettlements(): Promise<void> {
    for (const [runId, receipt] of this.pendingPiRunSettlements) {
      try {
        await recordPiRunSettled(this.sessionId, runId, receipt.startedAt, receipt.state, receipt.stopReason);
        this.pendingPiRunSettlements.delete(runId);
      } catch (error) {
        console.error("[agent-web] Pi run settlement remains unknown:", error instanceof Error ? error.message : error);
      }
    }
  }

  /** @internal */ async notifyAgentRunCompleteIfIdle(): Promise<void> {
    if (!this.agentRunNeedsCompletion || this.isRunning()) return;
    if (this.activePiRunId && !this.activePiRunSettled) return;
    const runId = this.activePiRunId;
    const runEnded = this.activePiRunEnded;
    const runSettled = this.activePiRunSettled;
    const stopReason = this.activePiRunStopReason;
    const startedAt = this.activePiRunStartedAt ?? Date.now();
    this.agentRunNeedsCompletion = false;
    // Keep the runId in this retry map until its terminal receipt is durable.
    if (runId) {
      const state: PiSettledRunState = !runEnded || !runSettled ? "unknown"
        : this.suppressCompletionNotifications ? "suppressed"
        : stopReason === "stop" ? "pending"
        : stopReason === "aborted" ? "stopped"
        : stopReason === "error" ? "failed" : "incomplete";
      this.pendingPiRunSettlements.set(runId, { startedAt, state, ...(stopReason ? { stopReason } : {}) });
    }
    this.activePiRunId = null;
    this.activePiRunStartedAt = null;
    this.activePiRunInitialTail = undefined;
    this.activePiRunEnded = false;
    this.activePiRunSettled = false;
    this.activePiRunStopReason = null;
    this.activePiRunMode = "standard";
    this.activePiRunJournalCompleted = false;
    this.currentTaskTiming = null;
    void this.flushPendingPiRunSettlements();
    if (this.suppressCompletionNotifications) return;
    if (!this.chatOnly) {
      try { reviewCompletedLearning(this.inner as unknown as AgentSession, this.cwd, this.latestUserEntryId() ?? "unknown"); }
      catch (error) { console.warn("[agent-web] 后台复盘未启动:", error instanceof Error ? error.message : "存储不可用"); }
      try {
        let userEntryId: string | undefined;
        try { userEntryId = this.latestUserEntryId() ?? undefined; } catch { userEntryId = undefined; }
        let leafEntryId: string | undefined;
        try { leafEntryId = this.inner.sessionManager.getLeafId() ?? undefined; } catch { leafEntryId = undefined; }
        const checkpointTurnId: string | undefined = runId ?? userEntryId;
        if (this._alive && !this.checkpointAbortController.signal.aborted) {
          const agentDirSnapshot =
            process.env.PI_CODING_AGENT_DIR?.trim()
            || process.env.PI_AGENT_DIR?.trim()
            || undefined;
          const summarySnapshot = stopReason === "aborted" ? "任务中断后自动快照" : "回合完成后自动快照";
          const timer = setTimeout(() => {
            this.pendingCheckpointTimers.delete(timer);
            if (!this._alive || this.checkpointAbortController.signal.aborted) return;
            const checkpointPromise = captureSessionCheckpointBestEffort({
              cwd: this.cwd,
              sessionId: this.sessionId,
              turnId: checkpointTurnId,
              leafEntryId,
              userEntryId,
              ...(agentDirSnapshot ? { agentDir: agentDirSnapshot } : {}),
              signal: this.checkpointAbortController.signal,
              summary: summarySnapshot,
            }).finally(() => {
              this.pendingCheckpoints.delete(checkpointPromise);
            });
            this.pendingCheckpoints.add(checkpointPromise);
          }, 120);
          timer.unref?.();
          this.pendingCheckpointTimers.add(timer);
        }
      } catch { /* 后台快照触发失败不得影响回合完成通知 */ }
    }
    try {
      this.onAgentRunComplete?.(this.sessionId);
    } catch (error) {
      console.error("[agent-web] completion listener failed:", error instanceof Error ? error.message : error);
    }
  }

  beginExtensionBinding(): void {
    void this.ensureExtensionsBound().catch((err) => {
      console.error("[agent-web] failed to dispatch session_start to extensions:", err instanceof Error ? err.message : err);
    });
  }

  async waitUntilReady(): Promise<void> {
    await this.waitForExtensionsBound();
  }

  private ensureExtensionsBound(): Promise<void> {
    if (this.extensionsBound) return Promise.resolve();
    if (this.extensionBindingPromise) return this.extensionBindingPromise;

    this.extensionBindingError = null;
    this.extensionBindingPromise = (async () => {
      if (!this._alive) return;
      const uiContext = this.createExtensionUiContext();
      if (typeof this.inner.bindExtensions === "function") {
        const bindExtensions = this.inner.bindExtensions as (bindings: {
          uiContext?: ExtensionUiContextLike;
          mode?: typeof EXTENSION_MODE;
          commandContextActions?: ExtensionCommandContextActionsLike;
          shutdownHandler?: () => void;
          onError?: (error: { extensionPath: string; event: string; error: string }) => void;
        }) => Promise<void>;
        await bindExtensions.call(this.inner, {
          uiContext,
          mode: EXTENSION_MODE,
          commandContextActions: this.createExtensionCommandContextActions(),
          shutdownHandler: () => this.emit({
            type: "extension_ui_request",
            id: randomUUID(),
            method: "notify",
            notifyType: "warning",
            message: "Extension requested shutdown, but shutdown is not supported in Agent Web Plus.",
          } as ExtensionUiRequest as AgentEvent),
          onError: (error) => this.emit({
            type: "extension_error",
            extensionPath: error.extensionPath,
            event: error.event,
            error: error.error,
          }),
        });
      } else {
        this.inner.extensionRunner.setUIContext?.(uiContext, EXTENSION_MODE);
      }
      this.extensionsBound = true;
      this.rememberCwdWebCards();
      console.log(`[agent-web] session_start dispatched to extensions for session ${this.inner.sessionId}`);
    })().catch((err) => {
      this.extensionBindingError = err;
      throw err;
    });

    return this.extensionBindingPromise;
  }

  /** @internal */ async waitForExtensionsBound(): Promise<void> {
    try {
      if (this.extensionBindingPromise) await this.extensionBindingPromise;
    } catch (err) {
      throw err instanceof Error ? err : new Error(String(err));
    }
    if (this.extensionBindingError) {
      throw this.extensionBindingError instanceof Error
        ? this.extensionBindingError
        : new Error(String(this.extensionBindingError));
    }
  }

  /** The session's extension commands as pi looks them up: by invocation name, with the extension's path. */
  /** @internal */ extensionCommandCandidates(): McpCommandCandidate[] {
    try {
      return this.inner.extensionRunner.getRegisteredCommands().map((command) => ({
        name: command.invocationName,
        sourceInfo: command.sourceInfo,
      }));
    } catch {
      // Unreadable: treat the prompt as one that may start a run, as before.
      return [];
    }
  }

  /** @internal */ shouldWaitForExtensions(type: string): boolean {
    return type === "set_composer_mode"
      || type === "composer_goal_action"
      || type === "prompt"
      || type === "steer"
      || type === "follow_up"
      || type === "get_commands"
      || type === "get_argument_completions"
      || type === "get_state";
  }

  /** @internal */ async withFinalIdleReset<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } finally {
      this.resetIdleTimer();
    }
  }

  /** Apply a coding tool selection; `carry` defaults to the tools active now. */
  setActiveToolSelection(toolNames: string[], carry: readonly string[] = this.inner.getActiveToolNames()): void {
    this.inner.setActiveToolsByName(resolveActiveToolNames(this.inner, toolNames, carry));
  }

  /**
   * pi restores the target branch's loadout from its transcript when it navigates the tree,
   * which can bring back coding tools the pinned preset leaves out and drop codemode, so a
   * normal session applies its selection again. Chat only declares no tools, and a
   * subagent's tools are fixed by its profile; both keep what pi restored.
   */
  /** @internal */ async navigateTreeKeepingToolSelection(
    targetId: string,
    options: { summarize?: boolean },
  ): Promise<{ cancelled: boolean }> {
    const activeBefore = this.inner.getActiveToolNames();
    const result = await this.inner.navigateTree(targetId, options);
    if (result.cancelled || this.chatOnly) return { cancelled: result.cancelled };

    const entries = this.inner.sessionManager.getEntries() as unknown as SessionEntry[];
    if (!readSubagentSessionResources(entries)) {
      const activeAfter = this.inner.getActiveToolNames();
      this.setActiveToolSelection(
        readSessionToolSelection(entries) ?? activeAfter,
        [...activeAfter, ...activeBefore.filter((name) => SESSION_TOOL_NAMES.has(name))],
      );
    }
    return { cancelled: false };
  }

  getCurrentLeafEntryId(): string | null {
    try {
      const leafId = this.inner?.sessionManager?.getLeafId?.() ?? null;
      if (!leafId) return null;
      const entry = this.inner?.sessionManager?.getEntry?.(leafId) as
        | { type?: string; customType?: string; parentId?: string | null; data?: { leafId?: unknown } }
        | undefined;
      if (entry?.type === "custom" && entry.customType === CHECKPOINT_REWIND_CUSTOM_TYPE) {
        if (entry.data && entry.data.leafId === null) return null;
        return typeof entry.data?.leafId === "string" && entry.data.leafId.trim()
          ? entry.data.leafId.trim()
          : (entry.parentId ?? null);
      }
      return leafId;
    } catch {
      return null;
    }
  }

  async rewindToEntryForRollback(
    targetEntryId: string,
  ): Promise<{ cancelled: boolean; leafEntryId: string | null }> {
    if (!this.isAlive()) {
      throw new Error("会话已关闭，无法回退对话树");
    }
    if (this.isRunning()) {
      throw new Error("会话正在运行中，无法回退对话树");
    }
    const normalizedTarget = typeof targetEntryId === "string" ? targetEntryId.trim() : "";
    if (!normalizedTarget) {
      throw new Error("目标对话节点 ID 无效");
    }
    const targetEntry = this.inner.sessionManager.getEntry(normalizedTarget);
    if (!targetEntry) {
      throw new Error(`未找到目标对话节点：${normalizedTarget}`);
    }

    const result = await this.navigateTreeKeepingToolSelection(normalizedTarget, {});
    if (result.cancelled) {
      return { cancelled: true, leafEntryId: this.getCurrentLeafEntryId() };
    }

    const sessionFile = this.sessionFile || this.inner.sessionManager.getSessionFile?.() || "";
    const currentLeafAfterNav = this.inner.sessionManager.getLeafId() ?? null;
    if (this.inner.sessionManager.isPersisted?.() && sessionFile) {
      const diskTailId = readLatestSessionEntryId(sessionFile) ?? null;
      if (diskTailId !== currentLeafAfterNav) {
        this.inner.sessionManager.appendCustomEntry(CHECKPOINT_REWIND_CUSTOM_TYPE, {
          version: 1,
          targetEntryId: normalizedTarget,
          leafId: currentLeafAfterNav,
          rewoundAt: new Date().toISOString(),
        });
      }
      cacheSessionPath(this.inner.sessionId, sessionFile);
      invalidateSessionManagerCache(sessionFile);
    }
    invalidateSessionListCache();
    this.lastActivityAt = Date.now();
    this.resetIdleTimer();
    return { cancelled: false, leafEntryId: this.getCurrentLeafEntryId() };
  }

  private emitUserMessageEnd(event: AgentEvent, requestId?: string): void {
    const message = event.message;
    const identity = { ambiguous: false };
    if (message && typeof message === "object") {
      const earlier = this.deferredUserObjects.get(message);
      if (earlier) earlier.ambiguous = identity.ambiguous = true;
      this.deferredUserObjects.set(message, identity);
    }
    let previousIds: Set<string> | undefined;
    try {
      previousIds = new Set(this.inner.sessionManager.getEntries()
        .filter(e => e.type === "message" && e.message === message).map(e => e.id));
    } catch { /* No exact identity proof; still deliver the event. */ }
    if (!this.deferredEvents) {
      this.deferredEvents = [];
      queueMicrotask(() => {
        const pending = this.deferredEvents!;
        while (pending.length) {
          try { pending.shift()!(); }
          catch (error) { console.error("[agent-web] deferred event failed:", error instanceof Error ? error.message : error); }
        }
        this.deferredEvents = null;
      });
    }
    this.deferredEvents.push(() => {
      let entryId: string | undefined;
      let sessionFile: string | undefined;
      let error: unknown;
      try {
        if (!previousIds || identity.ambiguous) throw new Error("User entry identity is ambiguous");
        const entries = this.inner.sessionManager.getEntries().filter(e => e.type === "message" && e.message === message && !previousIds.has(e.id));
        if (entries.length !== 1) throw new Error("User entry has no exact identity");
        entryId = entries[0].id;
        sessionFile = this.inner.sessionManager.getSessionFile();
      } catch (cause) { error = cause; }
      if (message && typeof message === "object" && this.deferredUserObjects.get(message) === identity) this.deferredUserObjects.delete(message);
      this.deliverEvent({ ...event, ...(entryId ? { entryId } : {}) } as AgentEvent);
      if (requestId) {
        if (entryId && sessionFile) this.confirmPromptDelivery(requestId, { sessionFile, entryId });
        else this.failPromptDelivery(requestId, error ?? new Error("User entry has no persisted identity"));
      }
    });
  }

  /** @internal */ emit(event: AgentEvent): void {
    if (this.deferredEvents) {
      this.deferredEvents.push(() => this.deliverEvent(event));
      return;
    }
    this.deliverEvent(event);
  }

  private deliverEvent(event: AgentEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        console.error(
          `[agent-web] failed to deliver ${event.type} event:`,
          error instanceof Error ? error.message : error,
        );
      }
    }
  }

  /** @internal */ async acquirePromptAdmission(): Promise<() => void> {
    this.promptAdmissionOwners += 1;
    const previous = this.promptAdmissionTail;
    let release!: () => void;
    this.promptAdmissionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.promptAdmissionOwners -= 1;
      release();
    };
  }

  /** @internal */ resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (!this._alive) {
      this.idleDeadlineAt = null;
      return;
    }
    // A resolved timeout of 0 disables idle shutdown entirely.
    if (SESSION_IDLE_TIMEOUT_MS === 0) {
      this.idleDeadlineAt = null;
      return;
    }
    if (!this.isRunning()) this.forceShutdownOnIdle = false;
    const now = Date.now();
    this.idleLastResetAt = now;
    this.idleDeadlineAt = now + SESSION_IDLE_TIMEOUT_MS;
    this.idleTimer = setTimeout(() => {
      if (!this.forceShutdownOnIdle && (this.isRunning() || hasActiveSessionLivenessProvider({
        sessionId: this.sessionId,
        sessionFile: this.sessionFile || undefined,
      }))) {
        this.resetIdleTimer();
        return;
      }
      void this.shutdown().catch((error) => {
        console.error("[agent-web] failed to shut down idle session:", error instanceof Error ? error.message : error);
      });
    }, SESSION_IDLE_TIMEOUT_MS);
  }

  /** @internal */ persistBashOnlySession(): void {
    const manager = this.inner.sessionManager;
    const sessionFile = manager.getSessionFile();
    if (!sessionFile || existsSync(sessionFile)) return;

    const header = manager.getHeader();
    if (!header) return;

    const content = [header, ...manager.getEntries()]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n";
    mkdirSync(dirname(sessionFile), { recursive: true });
    writeFileSync(sessionFile, content, { encoding: "utf8", flag: "wx" });

    // Pi delays the first flush until a user or assistant message exists.
    // A leading shell command is neither, so mark this SDK manager as
    // flushed after writing its own generated entries.
    (manager as unknown as { flushed: boolean }).flushed = true;
    cacheSessionPath(this.inner.sessionId, sessionFile);
  }

  /** Make a new empty Pi session discoverable before confirming a server-side prompt backup. */
  persistPromptRecoverySession(): void {
    this.persistBashOnlySession();
    const sessionFile = this.inner.sessionManager.getSessionFile();
    if (!sessionFile || !existsSync(sessionFile)) throw new Error("无法持久化待恢复会话。");
    if (process.platform === "win32") {
      // Windows cannot fsync directories through Node. Flush the native file
      // with a writable handle, then retain a transactionally committed snapshot
      // alongside the queued original. This does not auto-revive a lost/deleted
      // session, nor claim directory-entry power-loss guarantees.
      const fd = openSync(sessionFile, "r+");
      try {
        const before = fstatSync(fd);
        // Snapshot fallback is bounded: do not synchronously duplicate a huge
        // transcript in memory or silently truncate the recovery evidence.
        if (before.size > 16 * 1024 * 1024) {
          throw new Error("会话超过 16 MiB，无法创建完整恢复备份；原消息未重新发送，请保留输入内容。");
        }
        fsyncSync(fd);
        const content = readFileSync(fd, "utf8");
        const after = fstatSync(fd), named = statSync(sessionFile);
        if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
          || before.mtimeMs !== after.mtimeMs || after.dev !== named.dev || after.ino !== named.ino
          || after.size !== named.size || after.mtimeMs !== named.mtimeMs) {
          throw new Error("恢复会话在备份期间发生变化，未确认发送。");
        }
        persistPromptRecoveryBackup(this.sessionId, sessionFile, content);
      } finally { closeSync(fd); }
      invalidateSessionListCache();
      return;
    }
    for (const path of [sessionFile, dirname(sessionFile)]) {
      const fd = openSync(path, "r");
      try { fsyncSync(fd); } finally { closeSync(fd); }
    }
    invalidateSessionListCache();
  }

  /** @internal */ consumePromotedQueuedMessage(token: string, expectedRequestId?: string): void {
    const queues = this.inner.agent as unknown as {
      steeringQueue?: { messages: object[] };
      followUpQueue?: { messages: object[] };
    };
    if (!queues.steeringQueue || !queues.followUpQueue) return;
    const active = [...queues.steeringQueue.messages, ...queues.followUpQueue.messages];
    const message = getQueuedMessageIdentity(this.inner, token);
    if (!active.includes(message)) return;
    const requestId = this.promptReceiptMessages.get(message) ?? null;
    if (expectedRequestId && requestId !== expectedRequestId) {
      throw new Error("Queue request identity changed before promotion");
    }
    // The Sidecar already accepted this turn under the same request ID and
    // appended the user entry locally. Remove the stale SDK queue object
    // without cancelling/recalling the receipt that is being committed.
    deleteQueued(this.inner, token);
    this.promptReceiptMessages.delete(message);
    this.queuedDeliveries.delete(message);
    this.publishQueueUpdate();
  }

  /**
   * Undo a pending prompt by its exact durable request ID before it is loaded
   * into the running turn. Only this session's wrapper owns the lookup.
   * Native SDK queued items are recalled atomically; Sidecar submissions are
   * aborted only while still queued (abortSubmission refuses placed/settled).
   */
  /** @internal */ async recallPendingPrompt(requestId: string): Promise<{
    version: 2;
    recalled: boolean;
    status: "recalled" | "not_found" | "already_loaded" | "running" | "uncertain";
    requestId: string;
    reason?: string;
    token?: string;
    kind?: "steering" | "followUp";
    text?: string;
    images?: Array<{ data: string; mimeType: string }>;
    clientAttemptId?: string;
  }> {
    if (!validPromptRequestId(requestId)) throw new Error("Invalid prompt request ID");
    const releaseAdmission = await this.acquirePromptAdmission();
    try {
      const receipt = getPromptReceipt(this.sessionId, requestId);
      const original = getUncommittedPromptSubmissions(this.sessionId).find((row) => row.requestId === requestId);
      const payload = (text: string, kind: "steering" | "followUp", images?: Array<{ data: string; mimeType: string }>) => ({
        version: 2 as const,
        recalled: true,
        status: "recalled" as const,
        requestId,
        token: requestId,
        kind,
        text,
        images: images ?? [],
        ...(original?.clientAttemptId ? { clientAttemptId: original.clientAttemptId } : {}),
      });
      const originalPayload = () => {
        if (!original) return null;
        return payload(
          original.message,
          original.streamingBehavior === "steer" ? "steering" : "followUp",
          original.images ? original.images.map((img) => ({ data: img.data, mimeType: img.mimeType })) : [],
        );
      };

      // 1. Native SDK queue: remove the exact object and recall its receipt.
      const snap = snapshot(this.inner);
      let queuedToken: string | null = null;
      for (const item of [...snap.steering, ...snap.followUp]) {
        try {
          const identity = getQueuedMessageIdentity(this.inner, item.token);
          if (this.promptReceiptMessages.get(identity) === requestId) {
            queuedToken = item.token;
            break;
          }
        } catch { /* stale token */ }
      }
      if (queuedToken) {
        const result = this.mutatePromptQueue(() => recall(this.inner, queuedToken!), true);
        return payload(
          result.text,
          result.kind === "steering" ? "steering" : "followUp",
          result.images,
        );
      }

      // 2. Durable Sidecar queue: only "queued" can be aborted safely.
      // Terminal local receipts (committed/handoff) never require Sidecar confirmation,
      // and non-Durable Pi sessions must not be blocked when the optional Sidecar worker is offline.
      if (receipt.status === "committed" || receipt.status === "handoff") {
        return {
          version: 2, recalled: false, status: "already_loaded", requestId,
          reason: "消息已加载或完成，无法撤销",
        };
      }
      const manager = this.inner.sessionManager as unknown as DurableBridgeSessionManagerLike | undefined;
      const hasDurableSync = Boolean(
        manager && typeof manager.getBranch === "function" && readLatestDurableSync(manager),
      );
      const isDurableSubmissionOrSession =
        this.activeSidecarRequestIds.has(requestId)
        || this.durableRunActive
        || this.durableBridge !== null
        || this.activePiRunMode === "durable"
        || this.pendingDurableMode === "durable"
        || hasDurableSync;

      const sidecar = getDurableWorkerClient();
      if (sidecar.isEnabled()) {
        const submission = await sidecar.getSubmissionStatus(requestId, this.sessionId).catch(() => null);
        if (!submission || !submission.ok) {
          if (isDurableSubmissionOrSession) {
            return {
              version: 2,
              recalled: false,
              status: "uncertain",
              requestId,
              reason: "无法确认 Sidecar 排队状态，未执行撤销",
            };
          }
        } else if (submission.found) {
          if (submission.sessionId && submission.sessionId !== this.sessionId) {
            return { version: 2, recalled: false, status: "not_found", requestId, reason: "消息不属于当前会话" };
          }
          if (submission.status !== "queued") {
            return {
              version: 2, recalled: false, status: "running", requestId,
              reason: "消息已加载或开始运行，无法撤销",
            };
          }
          const pendingPayload = originalPayload();
          if (!pendingPayload) {
            return { version: 2, recalled: false, status: "uncertain", requestId, reason: "原文备份不可用，未执行撤销" };
          }
          const aborted = await sidecar.abort({
            sessionId: this.sessionId,
            submissionOnly: true,
            ...(typeof submission.submissionId === "number" ? { submissionId: submission.submissionId } : {}),
            ...(typeof submission.conversationId === "number" ? { conversationId: submission.conversationId } : {}),
          }).catch(() => null);
          if (!aborted?.ok) {
            return {
              version: 2, recalled: false, status: "uncertain", requestId,
              reason: "Sidecar 撤销结果未确认，原文仍保留",
            };
          }
          if (!aborted.aborted || (aborted.submissionResult && aborted.submissionResult !== "aborted")) {
            return {
              version: 2, recalled: false, status: "running", requestId,
              reason: "消息已加载或开始运行，无法撤销",
            };
          }
          try { recallPromptDelivery(this.sessionId, requestId); } catch {
            return { version: 2, recalled: false, status: "uncertain", requestId, reason: "任务已停止，但本地回执尚未确认" };
          }
          return pendingPayload;
        }
      }

      // 3. Already running/loading or terminal receipts are never recalled.
      if (this.isPromptRequestActive(requestId)) {
        return {
          version: 2, recalled: false, status: "running", requestId,
          reason: "消息已加载或开始运行，无法撤销",
        };
      }
      if (receipt.status === "recalled") {
        return originalPayload() ?? { version: 2, recalled: false, status: "not_found", requestId };
      }
      if (["pending", "accepted", "unconfirmed", "uncertain"].includes(receipt.status)) {
        const pendingPayload = originalPayload();
        if (!pendingPayload) {
          return { version: 2, recalled: false, status: "not_found", requestId };
        }
        try { recallPromptDelivery(this.sessionId, requestId); } catch (error) {
          return {
            version: 2, recalled: false, status: "uncertain", requestId,
            reason: error instanceof Error ? error.message : "本地回执尚未确认，未执行撤销",
          };
        }
        return pendingPayload;
      }
      return { version: 2, recalled: false, status: "not_found", requestId };
    } finally {
      releaseAdmission();
    }
  }

  /** Keep a stopped submission in the native transcript without starting a model. */
  /** @internal */ retainStoppedPrompt(command: Record<string, unknown>): { stopped: true; entryId: string } {
    if (this.inner.isStreaming || this.inner.isBashRunning || this.inner.isCompacting) {
      throw new Error("会话仍在运行，无法保存已停止的消息，请稍后重试。");
    }
    const manager = this.inner.sessionManager;
    const requestId = typeof command.requestId === "string" ? command.requestId : undefined;
    if (requestId) {
      const saved = manager.getEntries().find((entry) => entry.type === "custom"
        && entry.customType === "pi-web-stopped-prompt"
        && (entry.data as { requestId?: string } | undefined)?.requestId === requestId);
      if (saved?.type === "custom") return { stopped: true, entryId: (saved.data as { entryId: string }).entryId };
    }
    const text = typeof command.message === "string" ? command.message : "";
    const images = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
    if (!text.trim() && !images?.length) throw new Error("无法保存空消息。");
    const message = { role: "user" as const, content: [
      ...(text ? [{ type: "text" as const, text }] : []), ...(images ?? []),
    ], timestamp: Date.now() };
    const entryId = manager.appendMessage(message);
    // SDK 1.0.4 exposes a writable transcript; the file and live context agree.
    if (this.inner.agent.state) this.inner.agent.state.messages = [...(this.inner.agent.state.messages ?? []), message];
    if (requestId) manager.appendCustomEntry("pi-web-stopped-prompt", { requestId, entryId });
    if (requestId && this.inner.sessionFile) this.confirmPromptDelivery(requestId, { sessionFile: this.inner.sessionFile, entryId });
    if (this.inner.sessionFile) cacheSessionPath(this.inner.sessionId, this.inner.sessionFile);
    invalidateSessionListCache();
    this.emit({ type: "message_end", message, entryId, ...(requestId ? { requestId } : {}) });
    return { stopped: true, entryId };
  }

  onEvent(listener: EventListener): () => void {
    if (this.deferredEvents) {
      // The SDK's active state is already updated when an event is queued.
      // Register after earlier queued events and replay the state at this
      // subscription point, before events subsequently added to the queue.
      const replay = [...this.pendingUiRequests.values(), ...this.activeToolEvents.values()];
      let cancelled = false;
      this.deferredEvents.push(() => {
        if (cancelled) return;
        this.listeners.add(listener);
        for (const event of replay) {
          if (cancelled) break;
          try {
            listener(event);
          } catch (error) {
            console.error(
              `[agent-web] failed to deliver ${event.type} event:`,
              error instanceof Error ? error.message : error,
            );
          }
        }
      });
      return () => {
        cancelled = true;
        this.listeners.delete(listener);
      };
    }
    this.listeners.add(listener);
    for (const event of [...this.pendingUiRequests.values(), ...this.activeToolEvents.values()]) {
      try {
        listener(event);
      } catch (error) {
        console.error(
          `[agent-web] failed to deliver ${event.type} event:`,
          error instanceof Error ? error.message : error,
        );
      }
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  onDestroy(cb: () => void): void {
    this.onDestroyCallback = cb;
  }

  /**
   * Resolves `true` once the SDK session is disposed, or `false` after `timeoutMs`:
   * shutdown() waits for extension binding without a deadline.
   */
  waitUntilDisposed(timeoutMs: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
    });
    return Promise.race([this.disposed.then(() => true), timedOut]).finally(() => clearTimeout(timer));
  }

  /** @internal */ async withSessionReplacement<T>(
    replacement: "fork" | "clone",
    operation: () => Promise<T>,
  ): Promise<T> {
    if (this.sessionReplacement) throw new Error("Session is already being copied");
    this.sessionReplacement = replacement;
    try {
      return await operation();
    } finally {
      if (this._alive) this.sessionReplacement = null;
    }
  }

  /** @internal */ isSessionRunningForReplacement(): boolean {
    return this.inner.isBashRunning
      || this.inner.isStreaming
      || this.inner.isCompacting
      || this.pendingPromptCount > 0;
  }

  /** @internal */ async shutdownAfterSessionReplacement(replacement: "fork" | "clone"): Promise<void> {
    try {
      await this.shutdown();
    } catch (error) {
      console.error(
        `[agent-web] ${replacement} succeeded, but source session shutdown failed:`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  async send(command: Record<string, unknown>): Promise<unknown> {
    return executeRpcCommand(this, command);
  }

  private disposeMcpHost(): void {
    if (this.mcpHostDisposed) return;
    this.mcpHostDisposed = true;
    try {
      this.mcpHost?.dispose();
    } catch (error) {
      console.error("[agent-web] MCP host dispose failed:", error instanceof Error ? error.message : error);
    }
  }

  destroy(): void {
    if (!this._alive) return;
    this.deliveryCommitsSealed = true;
    this._alive = false;
    this.checkpointAbortController.abort();
    for (const t of this.pendingCheckpointTimers) clearTimeout(t);
    this.pendingCheckpointTimers.clear();
    this.closingAt ??= Date.now();
    if (this.pendingDeliveryCommits.size) {
      retainSessionOwnerForDeliveryCommits(this.sessionId, this.waitForDeliveryCommits());
    }
    this.startedPromptRequestId = null;
    this.currentTaskTiming = null;
    this.activePromptRequestIds.clear();
    this.promptReceiptMessages = new WeakMap();
    this.queuedDeliveries.clear();
    try { cancelIdleCompactionSession(this.sessionId); } catch { /* ignore */ }
    if (this.backgroundCompacting) {
      this.backgroundCompactionAborted = true;
      try { this.inner.abortCompaction?.(); } catch { /* ignore */ }
    }
    this.disposeMcpHost();
    // Tell attached SSE listeners to drop this instance so the browser
    // EventSource errors and reconnects instead of staying OPEN on a dead wrapper.
    this.emit({ type: "session_shutdown" });
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleDeadlineAt = null;
    if (this.inner.isBashRunning) this.inner.abortBash();
    if (this.activePiRunId && !this.activePiRunJournalCompleted && this.activePiRunMode !== "durable") {
      try {
        getDurableRunJournal().completeRun(this.sessionId, {
          runId: this.activePiRunId,
          stopReason: "aborted",
        });
        this.activePiRunJournalCompleted = true;
      } catch { /* ignore */ }
    }
    this.unsubscribe?.();
    this.durableBridge?.close();
    this.durableBridge = null;
    this.durableRunActive = false;
    for (const pending of this.pendingUiResponses.values()) pending.cancel();
    for (const id of Array.from(this.activeCustomUis.keys())) this.closeCustomUi(id, undefined);
    this.pendingUiResponses.clear();
    this.pendingUiRequests.clear();
    this.activeToolEvents.clear();
    this.setWorkspaceWriting(false);
    this.pendingNativePrompts.clear();
    this.clearExtensionWidgets(false);

    const finishDispose = () => {
      try {
        this.inner.dispose();
      } finally {
        this.onDestroyCallback?.();
        this.resolveDisposed();
      }
    };

    // Always emit session_shutdown before dispose, even when callers skip
    // shutdown() (process exit, direct destroy). Await when possible so
    // extension MCP children can reap before the runner is invalidated.
    if (this.sessionShutdownEmitted) {
      finishDispose();
      return;
    }

    this.sessionShutdownEmitted = true;
    const emit = this.inner.extensionRunner?.emit;
    if (typeof emit !== "function") {
      finishDispose();
      return;
    }

    void this.emitSessionShutdown(emit)
      .catch((error) => {
        console.error(
          "[agent-web] session_shutdown before dispose failed:",
          error instanceof Error ? error.message : error,
        );
      })
      .finally(finishDispose);
  }

  /** Withdraw only exact unconsumed objects from this closing owner.
   * Never infer ownership from a missing process, age, idle HTTP response or text.
   * Cross-process receipt validation and payload CAS remain in mutatePromptQueue.
   */
  private async preserveOwnedQueueBeforeShutdown(): Promise<void> {
    // Do not extend shutdown waiting for a stalled admission. No timeout is
    // evidence of ownership termination.
    if (this.promptAdmissionOwners !== 0) return;
    await this.withQueueAdmission(() => {
      if (!this.closing || !this._alive || this.isRunning()
        || this.activeMutatingCommands !== 0
        || this.promptAdmissionOwners !== 1
        || this.pendingNativePrompts.size || this.abortCleanupPromise) return;
      const snap = snapshot(this.inner);
      const tokens = [...snap.steering, ...snap.followUp].map(item => item.token);
      if (!tokens.length) return;
      // This synchronous transaction verifies every request identity and payload
      // before withdrawing anything, then persists recalled receipts. The browser
      // restores originals through its existing durable-draft acknowledgement.
      this.mutatePromptQueue(() => recallAll(this.inner, tokens), true);
    });
  }

  async shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    if (!this._alive) return;
    // Closing starts before the first await, so a request that arrives while
    // extensions shut down starts a fresh wrapper instead of prompting this one.
    this.closing = true;
    this.closingAt ??= Date.now();
    this.checkpointAbortController.abort();
    for (const t of this.pendingCheckpointTimers) clearTimeout(t);
    this.pendingCheckpointTimers.clear();

    this.shutdownPromise = (async () => {
      let extensionsSettled = false;
      let bindingSettled = false;
      try {
        try {
          await this.waitForExtensionsBound();
          bindingSettled = true;
        } catch (error) {
          console.error(
            "[agent-web] extension binding failed before session shutdown:",
            error instanceof Error ? error.message : error,
          );
        }
        // After binding, so the host's session_start has run and finds nothing to record later.
        this.disposeMcpHost();
        if (!this.sessionShutdownEmitted) {
          this.sessionShutdownEmitted = true;
          const emit = this.inner.extensionRunner?.emit;
          extensionsSettled = typeof emit === "function" ? await this.emitSessionShutdown(emit) : true;
        }
      } finally {
        try {
          if (bindingSettled && extensionsSettled) await this.preserveOwnedQueueBeforeShutdown();
        } catch {
          // Never log payload-bearing errors from persistence.
          console.error("[agent-web] queue preservation before shutdown remains unconfirmed");
        }
        if (this.pendingCheckpoints.size > 0) {
          await Promise.race([
            Promise.allSettled([...this.pendingCheckpoints]),
            new Promise((resolveWait) => setTimeout(resolveWait, 2000)),
          ]);
        }
        this.destroy();
      }
    })();
    return this.shutdownPromise;
  }

  /**
   * Gives extensions at most SESSION_SHUTDOWN_DEADLINE_MS to handle
   * session_shutdown, then returns so the SDK session is disposed and
   * unregistered anyway. Closing an MCP connection has no upper bound: it waits
   * for a token refresh in flight and for a stdio child whose daemonized
   * grandchild may never close stdout.
   */
  private async emitSessionShutdown(
    emit: NonNullable<AgentSessionLike["extensionRunner"]["emit"]>,
  ): Promise<boolean> {
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"timeout">((resolve) => {
      deadlineTimer = setTimeout(() => resolve("timeout"), SESSION_SHUTDOWN_DEADLINE_MS);
      // A quitting process must not wait for an extension's cleanup.
      deadlineTimer.unref?.();
    });
    // A synchronous throw becomes a rejection, and a rejection that arrives
    // after the deadline is still handled by the race below.
    const handled = (async () => {
      await emit.call(this.inner.extensionRunner, { type: "session_shutdown", reason: "quit" });
      return "handled" as const;
    })();
    try {
      if (await Promise.race([handled, deadline]) === "timeout") {
        console.warn(
          `[agent-web] extensions did not finish session_shutdown for session ${this.sessionId} within ${SESSION_SHUTDOWN_DEADLINE_MS} ms; disposing it anyway`,
        );
        return false;
      }
      return true;
    } finally {
      clearTimeout(deadlineTimer);
    }
  }

  private readonly extUi = createRpcExtensionUi(this);

  /** @internal */ resolveExtensionUiResponse(response: ExtensionUiResponse): void {
    this.extUi.resolveExtensionUiResponse(response);
  }

  /** @internal */ getExtensionStatuses(): Array<{ key: string; text: string }> {
    return this.extUi.getExtensionStatuses();
  }

  /** @internal */ getExtensionWidgets(): ExtensionWidgetItem[] {
    return this.extUi.getExtensionWidgets();
  }

  private clearExtensionWidget(key: string, emitClear = true): number {
    return this.extUi.clearExtensionWidget(key, emitClear);
  }

  private clearExtensionWidgets(emitClear = true): void {
    this.extUi.clearExtensionWidgets(emitClear);
  }

  /** @internal */ resetExtensionWidgetsForReload(): void {
    this.extUi.resetExtensionWidgetsForReload();
  }

  /** @internal */ emitCustomUiRender(id: string, active: ActiveCustomUi): void {
    this.extUi.emitCustomUiRender(id, active);
  }

  private closeCustomUi(id: string, value: unknown): void {
    this.extUi.closeCustomUi(id, value);
  }

  /** @internal */ handleExtensionUiInput(id: string, data: string, render = true): void {
    this.extUi.handleExtensionUiInput(id, data, render);
  }

  /** @internal */ createExtensionUiContext(): ExtensionUiContextLike {
    return this.extUi.createExtensionUiContext();
  }

  private createExtensionCommandContextActions(): ExtensionCommandContextActionsLike {
    return this.extUi.createExtensionCommandContextActions();
  }

  /**
   * The cards this session has (ADR 0008): its extensions' registrations for the tools pi
   * registered, each read from that tool's own folder.
   */
  getWebCards(): Map<string, WebCard> {
    if (!this.webPlugins) return new Map();
    return resolveWebCards(this.webPlugins.getRegistrations(), this.inner.getAllTools());
  }

  rememberCwdWebCards(): void {
    if (!this.rememberWebCardsForCwd || !this.isAlive()) return;
    try {
      rememberWebCards(this.cwd, this.getWebCards());
    } catch (error) {
      console.warn(`[agent-web] session ${this.sessionId}: could not list web cards:`, error instanceof Error ? error.message : error);
    }
  }

  /**
   * `pi-web/v1/claim-ui` from inside a custom factory: the request being opened is answered
   * by the card of the running call it names, if that call's tool has a card here. pi's bus
   * delivers synchronously, so the factory pi-web is calling right now is the one that sent it.
   */
  private claimCustomUiForWebCard(toolCallId: string): void {
    const id = this.claimingCustomUiId;
    if (!id) return;
    const active = this.activeToolEvents.get(toolCallId);
    const toolName = (active as { toolName?: unknown; start?: { toolName?: unknown } } | undefined)?.toolName
      ?? (active as { start?: { toolName?: unknown } } | undefined)?.start?.toolName;
    if (typeof toolName !== "string" || !this.getWebCards().has(toolName)) return;
    this.claimedCustomUis.set(id, toolCallId);
  }

  /** A card's `done(value)`: only a claimed request that is still open takes it. */
  settleClaimedCustomUi(id: unknown, value: unknown): void {
    if (typeof id !== "string" || !this.claimedCustomUis.has(id) || !this.activeCustomUis.has(id)) return;
    this.closeCustomUi(id, value);
  }
  /** @internal */ syncProjectTrust(): void {
    const status = getProjectTrustStatus(this.cwd, getAgentDir());
    this.inner.settingsManager.setProjectTrusted(status.trusted);
  }
}
