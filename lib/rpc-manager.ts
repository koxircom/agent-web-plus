import { createHash } from 'node:crypto';
import { maintenanceHold, localMemoryActivitySummary } from "./maintenance-hold";
import { windowsComposerFactory, preferWindowsComposerRuntime } from "./windows-composer-runtime";
import { linuxComposerFactory, preferLinuxComposerRuntime } from "./linux-composer-runtime";
import { createTaskTiming, type TaskTiming } from "./task-timing";
import { createLearningRecallExtension, reviewCompletedLearning } from "./learning-runtime";
import { captureSessionCheckpointBestEffort } from "./git-checkpoint";
import { getDurableRunJournal, type DurableRunMode } from "./durable-run-journal";
import { createJournalCommandAdapter, enrichDurableDispatchWithSidecar, executeDurableSlashCommand, isDurableCommandText, submitSidecarTaskGuarded, type GuardedSidecarSubmitOutcome } from "./durable-command";
import { collectUnseededEntries, DurableEventBridge, readLatestDurableSync, type DurableBridgeSessionManagerLike } from "./durable-event-bridge";
import { getDurableWorkerClient, type DurableConversationStateResponse } from "./durable-worker-client";
import { executeSwarmSlashCommand, isSwarmCommandText } from "./swarm-command";
import { buildDefaultWorkersForGoal, getSwarmOrchestrator } from "./swarm-orchestrator";
import { getBuiltinChainTemplate } from "./swarm-presets";
import { collectStartupIssues, limitStartupNotices } from "./startup-issues";
import { rememberProviderModels } from "./deferred-provider-models";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { clampModelThinkingLevel, type ModelThinkingLevel } from "./model-thinking-level";
import { getPromptReceipt, getUncommittedPromptSubmissions, validPromptRequestId, markPromptDeliveryUnconfirmed, commitPromptDelivery, persistPromptRecoveryBackup, withPromptQueueTransaction } from "./prompt-delivery";
import { ProjectStatusLedger } from "./project-status-ledger";
import {
  getPiCompletionReviewSnapshot,
  markPiCompletionsViewed as markPiReviewRunIdsViewed,
  recordPiRunStarted,
  recordPiRunSettled,
  type PiSettledRunState,
} from "./pi-completion-review-store";
import { createProgressCommentaryExtension } from "./progress-commentary";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { createAgentSessionFromServices, createAgentSessionServices, getAgentDir, initTheme, SessionManager, SettingsManager, Theme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager as TuiKeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { randomUUID } from "crypto";
import { closeSync, existsSync, fstatSync, fsyncSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from "fs";
import { dirname, resolve } from "path";
import { validateAgentImages } from "./image-attachments";
import { invalidateModelsCache } from "./models-cache";
import { resolveVisibleModels, selectInitialModelScope } from "./model-scope";
import {
  createProjectCommandBashExtension,
  createProjectCommandBashOperations,
  createProjectCommandPowerShellExtension,
  preferUserShellExtensions,
} from "./project-command-env";
import { cacheSessionPath, getLatestModelChange, invalidateSessionListCache, invalidateSessionManagerCache, readLatestSessionEntryId, resolveSessionPath } from "./session-reader";
import { computeSessionStats, FORK_PROVENANCE_TYPE, prepareForkProvenance } from "./session-stats";
import { getProjectTrustStatus, projectTrustReloadOptions } from "./project-trust";
import { persistExplicitStartupPreferences } from "./startup-preferences";
import { notifySessionComplete } from "./web-push";
import { hasActiveSessionLivenessProvider } from "./session-liveness";
import type { DebugMcpHost, DebugSessionLifecycle, DebugWrapperSnapshot } from "./debug-types";
import { cancelSessionWakeups } from "./lock-handoff-dispatcher";
import { cancelCollaborationWakeups } from "./collaboration-runtime";
import { createCollaborationExtension } from "./collaboration-extension";
import { createWorkgroupReportExtension, setRegisteredWorkgroupReportPaused } from "./workgroup-report-extension";
import { createWorkgroupDispatchExtension } from "./workgroup-dispatch-extension";
import { cancelOdooLanWakeups } from "./odoo-lan-runtime";
import { createOdooLanExtension } from "./odoo-lan-extension";
import { resolveOdooLanClient, projectOdooWaitingSessions, type OdooWaitingSessionInfo } from "./odoo-lan-service";
import type { SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import type { AgentSessionLike, ExtensionUiContextLike, ToolInfo } from "./pi-types";
import type {
  ExtensionUiRequest,
  ExtensionUiResponse,
  ExtensionWidgetItem,
  SessionEntry,
  SessionInfo,
  SessionMessageEntry,
} from "./types";
import { createHeadlessCustomUiTui, DEFAULT_CUSTOM_UI_COLUMNS, type HeadlessCustomUiTui } from "./custom-ui-terminal";
import {
  createSubagentExtension,
  preferPiWebSubagentExtension,
} from "./subagent-extension";
import {
  listSubagentProfiles,
  readSubagentRun,
  readSubagentSessionResources,
  SUBAGENT_CONTROL_TOOL_NAMES,
} from "./subagents";
import { createSubagentController } from "./subagent-runtime";
import { isBuiltInSubagentsEnabled } from "./subagent-settings";
import { resolveShellTools } from "./powershell-settings";
import { CHAT_ONLY_RESOURCE_LOADER_OPTIONS, contextFilesSystemPrompt } from "./chat-only";
import { createExactSystemPromptExtension } from "./exact-system-prompt";
import { createPiWebBuiltinExtensions } from "./builtin-extensions";
import type { McpHost } from "./mcp-host";
import { mcpPromptPreparation, type McpCommandCandidate } from "./mcp-command";
import { createReadOnlyMcpPolicyExtension } from "./mcp-read-only-policy";
import { createToolSafetyPolicyExtension } from "./tool-safety-policy";
import { registerWorkspaceWriter, unregisterWorkspaceWriter } from "./workspace-activity";
import { isNestedToolExecutionEvent } from "./agent-event-wire";
import { collectLiveAssistantNotices, readNoticeSettings, shownNotices, withSessionPrices } from "./transcript-notices-server";
import {
  appendClearedSessionToolSelection,
  appendSessionToolSelection,
  readSessionToolSelection,
  validateSessionToolSelection,
} from "./session-tool-selection";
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
} from "./queue-actions";

import { findAskUserQuestion } from "./ask-user";
import { cancelUsageLimitRecovery, recordUsageLimitFailure, recordUsageLimitRunSucceeded } from "./usage-limit-recovery";
import { cancelIdleCompactionSession, forgetIdleCompactionSession, noteIdleCompactionActivity, type IdleCompactionSessionHandle } from "./idle-compaction";

// ============================================================================
// Types
// ============================================================================

export interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

type NextTurnSettings = { model?: { provider: string; id: string }; thinkingLevel?: string };

type EventListener = (event: AgentEvent) => void;
type AgentRunCompleteListener = (sessionId: string) => void;

type PendingUiResponse = {
  resolve: (response: ExtensionUiResponse) => void;
  cancel: () => void;
};

type CustomUiComponent = {
  render: (width: number) => string[];
  handleInput?: (data: string) => void;
  dispose?: () => void;
  invalidate?: () => void;
};

type ExtensionWidgetComponent = {
  render: (width: number) => unknown;
  dispose?: () => void;
};

type ExtensionWidgetFactory = (tui: HeadlessCustomUiTui, theme: Theme) => unknown;

type ActiveExtensionWidget = {
  key: string;
  component: ExtensionWidgetComponent;
  placement: "aboveEditor" | "belowEditor";
  generation: number;
  clearEmitted: boolean;
  rendered: boolean;
};

type ActiveCustomUi = {
  component: CustomUiComponent;
  width: number;
  resolve: (value: unknown) => void;
  settled: boolean;
  askUser?: import("./types").AskUserQuestion;
  inputBatch?: boolean;
};

type ExtensionUiRequestBody = Record<string, unknown> & {
  method: ExtensionUiRequest["method"];
  timeout?: number;
  expiresAt?: number;
};

type ExtensionCommandContextActionsLike = {
  waitForIdle: () => Promise<void>;
  newSession: () => Promise<{ cancelled: boolean }>;
  fork: () => Promise<{ cancelled: boolean }>;
  navigateTree: (targetId: string, options?: { summarize?: boolean }) => Promise<{ cancelled: boolean }>;
  switchSession: () => Promise<{ cancelled: boolean }>;
  reload: () => Promise<void>;
};

type AgentSessionWrapperOptions = {
  exactSystemPrompt?: () => string;
  chatOnly?: boolean;
  onAgentRunComplete?: AgentRunCompleteListener;
  suppressCompletionNotifications?: boolean;
  /** Connects the session's MCP servers before a prompt starts a run, and lets go of them when it closes (lib/mcp-host.ts). */
  mcpHost?: Pick<McpHost, "prepareForPrompt" | "dispose"> & Partial<Pick<McpHost, "debugSnapshot">>;
};

export const MCP_WAIT_STOPPED_MESSAGE = "Stopped while MCP servers were connecting; the message was not sent.";

const IDLE_RESET_EVENT_TYPES = new Set([
  "agent_end",
  "agent_settled",
  "auto_compaction_end",
  "compaction_end",
]);

const DEFAULT_SESSION_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Resolves the PI_WEB_IDLE_TIMEOUT_MS environment variable into a session idle
 * timeout in milliseconds. An unset/blank value returns the 10-minute default,
 * `0` disables idle shutdown, and positive values up to Node's timer limit
 * (2147483647 ms) are used as-is. Invalid or out-of-range values fall back to
 * the default with a console warning.
 * @param rawValue Value to parse; defaults to the environment variable.
 */
export function resolveSessionIdleTimeoutMs(
  rawValue: string | undefined = process.env.PI_WEB_IDLE_TIMEOUT_MS,
): number {
  if (rawValue !== undefined && rawValue.trim() !== "") {
    const parsed = Number(rawValue);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 2_147_483_647) return parsed;
    console.warn(`[pi-web] invalid PI_WEB_IDLE_TIMEOUT_MS "${rawValue}", falling back to 10 minutes`);
  }
  return DEFAULT_SESSION_IDLE_TIMEOUT_MS;
}

export const SESSION_IDLE_TIMEOUT_MS = resolveSessionIdleTimeoutMs();

const DEFAULT_SESSION_SHUTDOWN_DEADLINE_MS = 5_000;

/**
 * Resolves the PI_WEB_SHUTDOWN_DEADLINE_MS environment variable into the time
 * extensions get to handle `session_shutdown` before the wrapper disposes the
 * SDK session anyway. An unset/blank value returns the 5-second default, and
 * positive values up to Node's timer limit (2147483647 ms) are used as-is.
 * `0`, invalid and out-of-range values fall back to the default with a console
 * warning: shutdown always has a deadline.
 * @param rawValue Value to parse; defaults to the environment variable.
 */
export function resolveSessionShutdownDeadlineMs(
  rawValue: string | undefined = process.env.PI_WEB_SHUTDOWN_DEADLINE_MS,
): number {
  if (rawValue !== undefined && rawValue.trim() !== "") {
    const parsed = Number(rawValue);
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 2_147_483_647) return parsed;
    console.warn(`[pi-web] invalid PI_WEB_SHUTDOWN_DEADLINE_MS "${rawValue}", falling back to 5 seconds`);
  }
  return DEFAULT_SESSION_SHUTDOWN_DEADLINE_MS;
}

const SESSION_SHUTDOWN_DEADLINE_MS = resolveSessionShutdownDeadlineMs();

const SESSION_REPLACEMENT_COMMAND_TYPES = new Set(["fork", "clone"]);
// pi writes a session file at the first user message, so a session with no
// conversation on disk has nothing to copy from yet.
const UNSAVED_SESSION_FORK_ERROR =
  "This session has not been saved yet. Send a message before forking it.";
const COMMANDS_ALLOWED_DURING_CLOSING = new Set([
  "get_state", "get_session_stats", "get_last_assistant_text", "get_tools", "get_commands",
]);
const COMMANDS_ALLOWED_DURING_SESSION_REPLACEMENT = new Set([
  "get_state",
  "get_session_stats",
  "get_last_assistant_text",
  "get_tools",
  "get_commands",
  "extension_ui_response",
  "extension_ui_input",
]);

export interface RpcSessionStartOptions {
  toolNames?: string[];
  initialModel?: { provider: string; modelId: string };
  allowInitialModelFallback?: boolean;
  thinkingLevel?: ThinkingLevel;
  /** Internal coordinator only: a durable, pre-reserved identity for a new worker. */
  newSessionId?: string;
}

const CODING_TOOL_NAMES = ["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"];
const THINKING_LEVEL_NAMES = new Set<ThinkingLevel>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

// Extensions require a complete Theme, while the web UI applies its own styling.
class PlainTextTheme extends Theme {
  constructor() {
    super(
      { muted: "", text: "", thinkingXhigh: "", searchMatchText: "" } as ConstructorParameters<typeof Theme>[0],
      { selectedBg: "" } as ConstructorParameters<typeof Theme>[1],
      "truecolor",
    );
  }

  override fg(...[, text]: Parameters<Theme["fg"]>): string { return text; }
  override bg(...[, text]: Parameters<Theme["bg"]>): string { return text; }
  override bold(text: string): string { return text; }
  override italic(text: string): string { return text; }
  override underline(text: string): string { return text; }
  override inverse(text: string): string { return text; }
  override strikethrough(text: string): string { return text; }
  override getFgAnsi(): string { return ""; }
  override getBgAnsi(): string { return ""; }
  override getThinkingBorderColor(): (text: string) => string {
    return (text) => text;
  }
  override getBashModeBorderColor(): (text: string) => string { return (text) => text; }
}

const PLAIN_TEXT_THEME = new PlainTextTheme();
const CUSTOM_UI_KEYBINDINGS = new TuiKeybindingsManager(TUI_KEYBINDINGS);

// Tools that belong to the session, not to a branch of it: the ones that reach other tools,
// and pi-web's subagent tools, which the built-in subagent setting switches on for the whole
// session. Navigation keeps them although the target branch was recorded without them.
const SESSION_TOOL_NAMES = new Set<string>(["codemode", "tool_search", ...SUBAGENT_CONTROL_TOOL_NAMES]);

/**
 * The active tools for a coding tool selection. The selection replaces only the coding
 * tools: every other tool named in `carry` that is still registered and not withdrawn stays
 * active, so a tool an extension, `tool_search`, or `defaultTools` activated survives, and a
 * tool one switched off stays off. Nothing else is added: pi itself activates the extension
 * tools it registers (all of them when it builds or reloads a session, then each new one), so
 * `carry` already holds them. An empty selection is Chat only.
 */
export function resolveActiveToolNames(
  session: AgentSessionLike,
  requested: readonly string[],
  carry: readonly string[],
): string[] {
  if (requested.length === 0) return [];

  const codingToolNames = new Set(CODING_TOOL_NAMES);
  const registered = new Map(session.getAllTools().map((tool) => [tool.name, tool]));
  const shellPath = session.settingsManager.getShellPath();
  const selectedToolNames = resolveShellTools(
    requested.filter((name) => codingToolNames.has(name)),
    session.settingsManager.getDefaultTools(),
    { shellPath },
  );
  const carriedToolNames = carry.filter((name) => {
    const tool = registered.get(name);
    return tool !== undefined && !codingToolNames.has(name) && tool.exposure !== "hidden";
  });

  return [...new Set([...selectedToolNames, ...carriedToolNames])];
}

// ============================================================================
// AgentSessionWrapper
// Wraps AgentSession with the same interface the rest of the app expects
// ============================================================================

export const CHECKPOINT_REWIND_CUSTOM_TYPE = "awp-checkpoint-rewind" as const;
export type RpcSession = AgentSessionWrapper;

export class AgentSessionWrapper {
  // A Set, not an array: an SSE stream unsubscribes from inside emit() when it
  // closes on session_shutdown, and splicing an array mid-iteration made the
  // next stream miss that same event.
  private listeners = new Set<EventListener>();
  private deferredEvents: Array<() => void> | null = null;
  private deferredUserObjects = new Map<object, { ambiguous: boolean }>();
  private activeToolEvents = new Map<string, AgentEvent>();
  private pendingUiResponses = new Map<string, PendingUiResponse>();
  private pendingUiRequests = new Map<string, AgentEvent>();
  private activeCustomUis = new Map<string, ActiveCustomUi>();
  private extensionUiAbortController = new AbortController();
  private extensionStatuses = new Map<string, string>();
  private extensionWidgets = new Map<string, ExtensionWidgetItem>();
  private activeExtensionWidgets = new Map<string, ActiveExtensionWidget>();
  private extensionWidgetGenerations = new Map<string, number>();
  private extensionWidgetsResetting = false;
  private pendingPromptCount = 0;
  private pendingNativePrompts = new Set<Promise<void>>();
  private pendingDeliveryCommits = new Set<Promise<void>>();
  private deliveryCommitsSealed = false;
  private promptStopEpoch = 0;
  private activeMutatingCommands = 0;
  private sessionReplacement: "fork" | "clone" | null = null;
  private agentRunNeedsCompletion = false;
  private activePiRunId: string | null = null;
  private activePiRunStartedAt: number | null = null;
  private activePiRunInitialTail: string | null | undefined;
  private activePiRunEnded = false;
  private activePiRunSettled = false;
  private activePiRunStopReason: string | null = null;
  private pendingDurableMode: DurableRunMode = "standard";
  private activeWorkspaceWriterId: string | null = null;
  private durableBridge: DurableEventBridge | null = null;
  private durableRunActive = false;
  private readonly activeSidecarRequestIds = new Set<string>();
  private readonly pendingPiRunSettlements = new Map<string, { startedAt: number; state: PiSettledRunState; stopReason?: string }>();
  private promptAdmissionTail: Promise<void> = Promise.resolve();
  private promptAdmissionOwners = 0;
  private extensionsBound = false;
  private extensionBindingPromise: Promise<void> | null = null;
  private extensionBindingError: unknown = null;
  private readonly exactSystemPrompt?: () => string;
  private readonly chatOnly: boolean;
  private readonly onAgentRunComplete?: AgentRunCompleteListener;
  private readonly suppressCompletionNotifications: boolean;
  private readonly mcpHost?: Pick<McpHost, "prepareForPrompt" | "dispose"> & Partial<Pick<McpHost, "debugSnapshot">>;
  private mcpHostDisposed = false;
  // The MCP wait of the prompt being admitted; Stop ends it.
  private mcpPromptWait: { controller: AbortController; done: Promise<void> } | null = null;
  // Owns Stop cleanup until the MCP wait and SDK abort have both settled.
  private abortCleanupPromise: Promise<void> | null = null;
  // Stop pauses queue execution, including submissions still in transit. Only
  // an explicit ordinary prompt resumes it; queued intents keep SDK ownership.
  private queuePausedByStop = false;
  private unsubscribe: (() => void) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private onDestroyCallback: (() => void) | null = null;
  private shutdownPromise: Promise<void> | null = null;
  private sessionShutdownEmitted = false;
  private forceShutdownOnIdle = false;
  private _alive = true;
  private readonly checkpointAbortController = new AbortController();
  private readonly pendingCheckpoints = new Set<Promise<unknown>>();
  private readonly pendingCheckpointTimers = new Set<ReturnType<typeof setTimeout>>();
  private resolveDisposed: () => void = () => {};
  private readonly disposed = new Promise<void>((resolve) => { this.resolveDisposed = resolve; });
  // Set when shutdown() starts. The SDK session stays usable until destroy(),
  // but lookups must treat the wrapper as gone from this point on.
  private closing = false;
  private readonly createdAt = Date.now();
  private startedAt: number | null = null;
  private closingAt: number | null = null;
  private idleDeadlineAt: number | null = null;
  private idleLastResetAt: number | null = null;
  private lastEventType: string | null = null;
  private lastEventAt: number | null = null;
  private lastCommandType: string | null = null;
  private lastCommandAt: number | null = null;
  private lastActivityAt: number = Date.now();
  private backgroundCompacting = false;

  private nextTurnSettings: NextTurnSettings = {};
  private nextTurnUserEntryId: string | null = null;

  constructor(
    public readonly inner: AgentSessionLike,
    options: AgentSessionWrapperOptions = {},
  ) {
    this.exactSystemPrompt = options.exactSystemPrompt;
    this.chatOnly = options.chatOnly ?? false;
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

  private saveNextTurnSettings(settings: NextTurnSettings): void {
    this.nextTurnSettings = settings;
    this.nextTurnUserEntryId = this.latestUserEntryId();
    this.inner.sessionManager.appendCustomEntry("next-turn-settings", { version: 1, afterUserEntryId: this.nextTurnUserEntryId, ...settings });
    invalidateSessionListCache();
  }

  private async applyNextTurnSettings(): Promise<void> {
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

  private setThinkingLevel(level: string): void {
    this.inner.setThinkingLevel(level);
    if (level === "xhigh" && (this.inner.model as { compat?: { thinkingFormat?: string } } | null)?.compat?.thinkingFormat === "deepseek" && this.inner.agent?.state) {
      this.inner.agent.state.thinkingLevel = "xhigh";
    }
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
              console.error("[pi-web] durable completion listener failed:", error instanceof Error ? error.message : error);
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

  private commitLocalSlashExchange(
    userText: string,
    replyText: string,
    requestId?: string,
    options?: { persistInTranscript?: boolean },
  ): void {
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
      content: userText,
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

  private async dispatchGuardedActiveSidecarTurn(params: {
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

  private abortBackgroundCompaction(): void {
    if (!this.backgroundCompacting) return;
    try { this.inner.abortCompaction?.(); } catch { /* ignore */ }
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
        try {
          await compactFn.call(this.inner);
        } finally {
          this.backgroundCompacting = false;
          invalidateSessionListCache();
        }
      },
      abortCompaction: () => {
        this.abortBackgroundCompaction();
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

  private startedPromptRequestId: string | null = null;
  private promptReceiptMessages = new WeakMap<object, string>();
  // Presentation identity survives active-queue retirement for this exact SDK
  // message object. Weak keys do not retain old messages; no text/hash matching.
  private deliveredPromptIdentities = new WeakMap<object, { requestId: string; fingerprint: string }>();
  // References to accepted SDK queue objects bridge dequeue -> public user
  // delivery. They never enqueue, execute, or replay a task independently.
  private queuedDeliveries = new Map<object, "steering" | "followUp">();
  private queueUpdateScheduled = false;
  private mutatingPromptQueue = false;
  private currentTaskTiming: TaskTiming | null = null;

  getCurrentTaskTiming(): TaskTiming | null {
    if (!this.isRunning()) return null;
    return this.currentTaskTiming ? { ...this.currentTaskTiming } : null;
  }

  private clientQueuedMessages(): { steering: string[]; followUp: string[]; requestIds?: { steering: (string | null)[]; followUp: (string | null)[] } } {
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

  private publishQueueUpdate(): void {
    this.emit({ type: "queue_update", ...this.clientQueuedMessages() });
  }
  private activePromptRequestIds = new Set<string>();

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

  private failPromptDelivery(requestId: string, error: unknown): void {
    // Once this wrapper is retired, even an uncertainty write is stale-owner
    // activity. Leave the durable original untouched for the current owner.
    if (!this._alive || this.deliveryCommitsSealed) return;
    console.error("[pi-web] prompt persistence remains unconfirmed:", error instanceof Error ? error.message : String(error));
    try { markPromptDeliveryUnconfirmed(this.sessionId, requestId); }
    catch (saveError) { console.error("[pi-web] could not persist failed receipt:", saveError instanceof Error ? saveError.message : String(saveError)); }
    if (this._alive) this.emit({ type: "prompt_delivery", requestId, receipt: { status: "unconfirmed" } });
  }

  private confirmPromptDelivery(requestId: string, evidence: Parameters<typeof commitPromptDelivery>[2]): void {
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

  private async withQueueAdmission<T>(operation: () => T): Promise<T> {
    const release = await this.acquirePromptAdmission();
    try { return operation(); }
    finally { release(); }
  }

  private mutatePromptQueue<T extends object>(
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
  private queueHandoffCandidates() {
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
  private parkQueuedForHandoff(token: unknown, expectedRequestId: unknown) {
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
          console.error("[pi-web] Pi run start receipt is unavailable:", error instanceof Error ? error.message : error);
        }
        this.activePiRunEnded = false;
        this.activePiRunSettled = false;
        this.activePiRunStopReason = null;
        getProjectStatusLedger().begin(this.sessionId, this.activePiRunId);
        const durableMode = this.pendingDurableMode;
        this.pendingDurableMode = "standard";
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
          getDurableRunJournal().completeRun(this.sessionId, {
            runId: this.activePiRunId ?? undefined,
            stopReason,
          });
        } catch { /* Durable run journal bookkeeping must never disrupt agent_end. */ }
        if (stopReason === "error" && last?.errorMessage) {
          try {
            recordUsageLimitFailure({
              sessionId: this.sessionId,
              sessionFile: this.sessionFile || null,
              runId: this.activePiRunId ?? `agent-end-${agentEndNow}`,
              error: last.errorMessage,
              runCompletedAt: agentEndNow,
            });
          } catch { /* Usage-limit recovery bookkeeping must never disrupt agent_end. */ }
        } else if (stopReason === "stop") {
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
      console.warn("[pi-web] transcript notices failed:", error instanceof Error ? error.message : error);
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
        console.error("[pi-web] Pi run settlement remains unknown:", error instanceof Error ? error.message : error);
      }
    }
  }

  private async notifyAgentRunCompleteIfIdle(): Promise<void> {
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
    this.currentTaskTiming = null;
    void this.flushPendingPiRunSettlements();
    if (this.suppressCompletionNotifications) return;
    if (!this.chatOnly) {
      try { reviewCompletedLearning(this.inner as unknown as AgentSession, this.cwd, this.latestUserEntryId() ?? "unknown"); }
      catch (error) { console.warn("[pi-web] 后台复盘未启动:", error instanceof Error ? error.message : "存储不可用"); }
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
      console.error("[pi-web] completion listener failed:", error instanceof Error ? error.message : error);
    }
  }

  beginExtensionBinding(): void {
    void this.ensureExtensionsBound().catch((err) => {
      console.error("[pi-web] failed to dispatch session_start to extensions:", err instanceof Error ? err.message : err);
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
          mode?: "rpc";
          commandContextActions?: ExtensionCommandContextActionsLike;
          shutdownHandler?: () => void;
          onError?: (error: { extensionPath: string; event: string; error: string }) => void;
        }) => Promise<void>;
        await bindExtensions.call(this.inner, {
          uiContext,
          mode: "rpc",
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
        this.inner.extensionRunner.setUIContext?.(uiContext, "rpc");
      }
      this.extensionsBound = true;
      console.log(`[pi-web] session_start dispatched to extensions for session ${this.inner.sessionId}`);
    })().catch((err) => {
      this.extensionBindingError = err;
      throw err;
    });

    return this.extensionBindingPromise;
  }

  private async waitForExtensionsBound(): Promise<void> {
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
  private extensionCommandCandidates(): McpCommandCandidate[] {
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

  private shouldWaitForExtensions(type: string): boolean {
    return type === "set_composer_mode"
      || type === "composer_goal_action"
      || type === "prompt"
      || type === "steer"
      || type === "follow_up"
      || type === "get_commands"
      || type === "get_state";
  }

  private async withFinalIdleReset<T>(operation: () => Promise<T>): Promise<T> {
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
  private async navigateTreeKeepingToolSelection(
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
          catch (error) { console.error("[pi-web] deferred event failed:", error instanceof Error ? error.message : error); }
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

  private emit(event: AgentEvent): void {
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
          `[pi-web] failed to deliver ${event.type} event:`,
          error instanceof Error ? error.message : error,
        );
      }
    }
  }

  private async acquirePromptAdmission(): Promise<() => void> {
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

  private resetIdleTimer(): void {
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
        console.error("[pi-web] failed to shut down idle session:", error instanceof Error ? error.message : error);
      });
    }, SESSION_IDLE_TIMEOUT_MS);
  }

  private persistBashOnlySession(): void {
    const manager = this.inner.sessionManager;
    const sessionFile = manager.getSessionFile();
    if (!sessionFile || existsSync(sessionFile)) return;

    const header = manager.getHeader();
    if (!header) return;

    const content = [header, ...manager.getEntries()]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n";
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

  /** Keep a stopped submission in the native transcript without starting a model. */
  private retainStoppedPrompt(command: Record<string, unknown>): { stopped: true; entryId: string } {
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
              `[pi-web] failed to deliver ${event.type} event:`,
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
    for (const event of this.pendingUiRequests.values()) listener(event);
    for (const event of this.activeToolEvents.values()) listener(event);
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

  private async withSessionReplacement<T>(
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

  private isSessionRunningForReplacement(): boolean {
    return this.inner.isBashRunning
      || this.inner.isStreaming
      || this.inner.isCompacting
      || this.pendingPromptCount > 0;
  }

  private async shutdownAfterSessionReplacement(replacement: "fork" | "clone"): Promise<void> {
    try {
      await this.shutdown();
    } catch (error) {
      console.error(
        `[pi-web] ${replacement} succeeded, but source session shutdown failed:`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  async send(command: Record<string, unknown>): Promise<unknown> {
    const type = command.type as string;
    if ((this.closing || !this._alive) && !COMMANDS_ALLOWED_DURING_CLOSING.has(type)) {
      throw new Error("Session owner is closing; command was not executed");
    }
    const allowedDuringReplacement = COMMANDS_ALLOWED_DURING_SESSION_REPLACEMENT.has(type);
    if (this.sessionReplacement && !allowedDuringReplacement) {
      throw new Error("Session is being copied to a new session");
    }
    if (SESSION_REPLACEMENT_COMMAND_TYPES.has(type) && this.activeMutatingCommands > 0) {
      throw new Error(`Cannot ${type} while another session command is running`);
    }

    const tracksMutation = !allowedDuringReplacement;
    if (tracksMutation) this.activeMutatingCommands += 1;

    if (type !== "get_state") {
      const commandNow = Date.now();
      this.lastCommandType = typeof type === "string" ? type : null;
      this.lastCommandAt = commandNow;
      this.lastActivityAt = commandNow;
      if (
        type === "prompt"
        || type === "steer"
        || type === "follow_up"
        || type === "bash"
        || type === "compact"
        || type === "fork"
        || type === "fork_branch"
        || type === "clone"
        || type === "navigate_tree"
      ) {
        try {
          noteIdleCompactionActivity(this.sessionId, () => this.abortBackgroundCompaction());
        } catch { /* ignore */ }
      }
    }
    try {
      // Status reconciliation must not postpone forced cleanup after Stop.
      if (type !== "get_state") this.resetIdleTimer();
      if (this.shouldWaitForExtensions(type)) await this.waitForExtensionsBound();
      if ((this.closing || !this._alive) && !COMMANDS_ALLOWED_DURING_CLOSING.has(type)) {
        throw new Error("Session owner is closing; command was not executed");
      }
      if (this.sessionReplacement && !allowedDuringReplacement) {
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
        const releaseAdmission = await this.acquirePromptAdmission();
        try {
          const runner = this.inner.extensionRunner;
          const registered = runner.getCommand?.("composer-mode");
          if (!registered || !runner.createCommandContext) {
            throw new Error("该会话未加载模式扩展，请在空闲时重新加载扩展。");
          }
          // Invoke the existing extension's public command API. This is a
          // configuration change, so it never enters prompt/MCP/model preflight.
          await registered.handler(mode, runner.createCommandContext());
          const text = this.extensionStatuses.get("composer-modes");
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
        const runner = this.inner.extensionRunner;
        const registered = runner?.getCommand?.("composer-goal");
        if (!registered || !runner?.createCommandContext) {
          throw new Error("该会话未加载目标控制扩展，请在空闲时重新加载扩展。");
        }

        const rawStatus = this.extensionStatuses.get("composer-modes");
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
          const text = this.extensionStatuses.get("composer-modes");
          let cleared: { version?: number; mode?: string; goal?: string; pendingMode?: string } | null = null;
          try { cleared = typeof text === "string" ? JSON.parse(text) : (typeof text === "object" ? text : null); } catch { /* fail closed */ }
          if (cleared?.version !== 1 || cleared.mode !== "normal" || cleared.goal || cleared.pendingMode) {
            throw new Error("目标清除未由扩展状态确认，请刷新后检查，不会自动重发。");
          }
          return { extensionStatuses: [{ key: "composer-modes", text: typeof text === "string" ? text : JSON.stringify(text) }] };
        }

        await registered.handler(action, runner.createCommandContext());

        const text = this.extensionStatuses.get("composer-modes");
        let ackStatus: { version?: number; mode?: string; activeMode?: string; goal?: string; paused?: boolean; goalStatus?: string } | null = null;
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

        if (action === "pause" && ackStatus.paused !== true && ackStatus.goalStatus !== "paused") {
          throw new Error("暂停未生效，请检查会话状态。");
        }
        if (action === "resume" && (ackStatus.paused === true || ackStatus.goalStatus === "paused")) {
          throw new Error("恢复未生效，请稍后重试。");
        }

        return { extensionStatuses: [{ key: "composer-modes", text: typeof text === "string" ? text : JSON.stringify(text) }] };
      }

      case "retain_stopped_prompt": {
        if (typeof command.requestId !== "string" || !/^[a-zA-Z0-9-]{16,80}$/.test(command.requestId)) {
          throw new Error("已停止消息的标识无效。");
        }
        const releaseAdmission = await this.acquirePromptAdmission();
        try {
          if (this.isRunning()) throw new Error("会话仍在运行，无法保存已停止的消息，请稍后重试。");
          return this.retainStoppedPrompt(command);
        } finally { releaseAdmission(); }
      }

      case "prompt": {
        if (command.internalAutoResume !== true) {
          try { cancelUsageLimitRecovery(this.sessionId, "user_message"); } catch { /* ignore */ }
        }
        // Serialize only admission. Once the preceding prompt has either
        // passed or failed preflight, the SDK can atomically decide whether
        // this submission starts a run or joins its streaming queue.
        const releaseAdmission = await this.acquirePromptAdmission();
        try {
          // During agent_settled the SDK is no longer streaming, but prompt()
          // defers input and returns before preflight. Finish that native run
          // before admitting another prompt so its early return cannot become
          // a false queue acknowledgement. Streaming admission stays immediate.
          if (!this.inner.isStreaming && this.pendingNativePrompts.size) {
            await Promise.allSettled([...this.pendingNativePrompts]);
            if (!this.isAlive()) throw new Error("Session closed before prompt admission");
          }
          if (this.inner.isBashRunning) {
            throw new Error("Cannot send a prompt while a shell command is running");
          }
          if (!this.isRunning()) await this.applyNextTurnSettings();
          if (this.extensionUiAbortController.signal.aborted) {
            this.extensionUiAbortController = new AbortController();
          }
          const promptImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
          const streamingBehavior = command.streamingBehavior as "steer" | "followUp" | undefined;
          let promptText = typeof command.message === "string" ? command.message : "";
          if (isDurableCommandText(promptText)) {
            const durableCtx = this.getDurableDispatchContext();
            const baseDispatch = executeDurableSlashCommand(
              this.sessionId,
              promptText,
              createJournalCommandAdapter(getDurableRunJournal()),
              { requestId: typeof command.requestId === "string" ? command.requestId : undefined },
            );
            const durableDispatch = baseDispatch.handled
              ? await enrichDurableDispatchWithSidecar(
                  this.sessionId,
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
                this.commitLocalSlashExchange(promptText, durableDispatch.text, requestId, {
                  persistInTranscript: true,
                });
                this.emit({
                  type: "extension_ui_request",
                  id: randomUUID(),
                  method: "notify",
                  notifyType: durableDispatch.ok ? "info" : "warning",
                  message: durableDispatch.text,
                } as ExtensionUiRequest as AgentEvent);
                this.emit({ type: "prompt_done" });
                return { handled: true, durable: durableDispatch };
              }
              if (durableDispatch.action === "pending_confirmation") {
                const requestId = typeof command.requestId === "string" && command.requestId.trim()
                  ? command.requestId.trim()
                  : undefined;
                if (requestId) {
                  this.failPromptDelivery(requestId, new Error(durableDispatch.notice));
                }
                this.emit({
                  type: "extension_ui_request",
                  id: randomUUID(),
                  method: "notify",
                  notifyType: "warning",
                  message: durableDispatch.notice,
                } as ExtensionUiRequest as AgentEvent);
                this.emit({ type: "prompt_done" });
                return { handled: true, durable: durableDispatch };
              }
              this.emit({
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
                this.pendingDurableMode = "standard";
                await this.attachDurableSidecarRun({
                  conversationId: durableDispatch.sidecarSubmission?.conversationId,
                  baselineEntryId: durableDispatch.sidecarSubmission?.baselineEntryId,
                  prompt: durableDispatch.promptMessage,
                  images: promptImages,
                  requestId: typeof command.requestId === "string" ? command.requestId : undefined,
                  sidecarRequestId: durableDispatch.sidecarSubmission?.requestId,
                });
                return { handled: true, durable: durableDispatch };
              }
              this.pendingDurableMode = "durable";
              promptText = durableDispatch.action === "start_durable_run"
                ? durableDispatch.promptMessage
                : durableDispatch.continuePrompt;
              command = { ...command, message: promptText };
            }
          }
          if (isSwarmCommandText(promptText)) {
            const orchestrator = getSwarmOrchestrator();
            const isBareSwarm = promptText.trim() === "/swarm";
            const swarmDispatch = await executeSwarmSlashCommand(
              { sessionId: this.sessionId, cwd: this.cwd },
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
              this.commitLocalSlashExchange(promptText, swarmDispatch.text, requestId, {
                persistInTranscript: !isBareSwarm,
              });
              this.emit({
                type: "extension_ui_request",
                id: randomUUID(),
                method: "notify",
                notifyType: swarmDispatch.ok ? "info" : "warning",
                message: swarmDispatch.text,
              } as ExtensionUiRequest as AgentEvent);
              if (isBareSwarm || ((swarmDispatch.subcommand === "start" || swarmDispatch.subcommand === "resume") && swarmDispatch.ok)) {
                const swarmId = swarmDispatch.swarm?.id
                  ?? orchestrator.store.listBoards({ parentSessionId: this.sessionId })[0]?.id
                  ?? null;
                this.emit({
                  type: "swarm_panel_open",
                  swarmId,
                });
              }
              this.emit({ type: "prompt_done" });
              return { handled: true, swarm: swarmDispatch };
            }
          }
          if (this.durableRunActive && streamingBehavior) {
            const reqId = typeof command.requestId === "string" ? command.requestId : undefined;
            const outcome = await this.dispatchGuardedActiveSidecarTurn({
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
              this.emit({ type: "prompt_done" });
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
          const isExtensionCommand = promptText.startsWith("/") && this.extensionCommandCandidates().some(
            candidate => candidate.name === promptText.slice(1).split(" ")[0],
          );
          const requestId = typeof command.requestId === "string" ? command.requestId : null;
          const stopEpoch = this.promptStopEpoch;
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
              this.agentRunNeedsCompletion = true;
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
            if (this.startedPromptRequestId === command.requestId) this.startedPromptRequestId = null;
            if (promptSettled) return;
            promptSettled = true;
            if (requestId) this.activePromptRequestIds.delete(requestId);
            this.pendingPromptCount = Math.max(0, this.pendingPromptCount - 1);
            this.resetIdleTimer();
            void this.notifyAgentRunCompleteIfIdle();
          };

          this.pendingPromptCount += 1;
          if (requestId) this.activePromptRequestIds.add(requestId);
          // A prompt that may start a run first connects the session's MCP servers and
          // waits for the ones still connecting. The SDK runs before_agent_start before a
          // run has an abort signal, so Stop is honoured here: it ends the wait, and the
          // message is retained in the transcript without a model call. pi runs an
          // extension command before anything else and starts no run for it: another
          // extension's command skips this, and the built-in `/mcp`, which acts on the
          // registered servers, registers them without waiting (`mcpPromptPreparation()`).
          const mcpPreparation = this.mcpHost && !this.inner.isStreaming && !(streamingBehavior && this.queuePausedByStop && !isExtensionCommand)
            ? mcpPromptPreparation(typeof command.message === "string" ? command.message : "", this.extensionCommandCandidates())
            : "none";
          if (this.mcpHost && mcpPreparation !== "none") {
            const controller = new AbortController();
            const waited = this.mcpHost.prepareForPrompt(controller.signal, { wait: mcpPreparation === "wait" })
              .catch((error: unknown) => {
                console.error("[pi-web] MCP servers could not be prepared:", error instanceof Error ? error.message : error);
              });
            const wait = { controller, done: waited.then(() => undefined, () => undefined) };
            this.mcpPromptWait = wait;
            try {
              await waited;
              if (controller.signal.aborted && !streamingBehavior) {
                try { return this.retainStoppedPrompt(command); }
                finally { finishPrompt(); }
              }
            } finally {
              if (this.mcpPromptWait === wait) this.mcpPromptWait = null;
            }
          }
          // Reuse the SDK queue objects already owned by queue-actions. A queue
          // edit/reorder keeps object identity; ambiguous additions stay unconfirmed.
          const queues = this.inner.agent as unknown as { steeringQueue?: { messages: object[] }; followUpQueue?: { messages: object[] } };
          const queueBefore = new Set([...(queues.steeringQueue?.messages ?? []), ...(queues.followUpQueue?.messages ?? [])]);
          const onPreflightResult = (disposition: "handled" | "queued" | "started") => {
            if (disposition === "started" && stopEpoch !== this.promptStopEpoch) {
              // The SDK has entered its run lifecycle here. Throwing would skip
              // its cleanup and leave isStreaming stuck. Use its native abort;
              // the admitted user message is delivered and persisted normally.
              void this.inner.abort().catch(error => console.error("[pi-web] preflight Stop failed:", error));
            }
            else if (disposition === "started" && !streamingBehavior) {
              this.queuePausedByStop = false;
              // Only the existing fresh-prompt resume path clears a Stop fence;
              // queued follow-ups and extension notifications do not.
              try { setRegisteredWorkgroupReportPaused(this.sessionId, false); }
              catch { console.error("[pi-web] workgroup report resume is unconfirmed; reports remain paused"); }
            }
            promptDisposition = disposition;
            if (requestId) {
              if (disposition === "started") this.startedPromptRequestId = requestId;
              else if (disposition === "queued") {
                const added = [...(queues.steeringQueue?.messages ?? []), ...(queues.followUpQueue?.messages ?? [])].filter(message => !queueBefore.has(message));
                if (added.length === 1) {
                  this.promptReceiptMessages.set(added[0], requestId);
                  this.queuedDeliveries.set(added[0], queues.steeringQueue?.messages.includes(added[0]) ? "steering" : "followUp");
                  // The SDK's earlier queue_update precedes this identity binding.
                  // Publish the identified snapshot before acknowledging admission.
                  this.publishQueueUpdate();
                } else {
                  // Acceptance without one exact SDK object is not an owned
                  // queue. Retain the original but never certify or replay it.
                  // Do not throw here: the SDK still owns lifecycle cleanup.
                  queueIdentityUncertain = Object.assign(new Error("Queued prompt identity could not be uniquely verified"), { deliveryUncertain: true as const });
                  this.failPromptDelivery(requestId, queueIdentityUncertain);
                }
              } else {
                // Extension commands can intentionally produce no user bubble.
                // Their original input is already in the durable inbox.
                this.confirmPromptDelivery(requestId, { handled: true });
              }
            }
            acceptPreflight();
          };
          let prompt: Promise<void>;
          try {
            if (streamingBehavior && this.queuePausedByStop && !this.inner.isStreaming && !isExtensionCommand) {
              // Stop may arrive before this queued HTTP request. Keep its exact
              // text/images in the SDK queue instead of starting a fresh run.
              const enqueue = streamingBehavior === "steer"
                ? this.inner.steer(command.message as string, promptImages?.length ? promptImages : undefined, { source: "rpc" })
                : this.inner.followUp(command.message as string, promptImages?.length ? promptImages : undefined, { source: "rpc" });
              prompt = enqueue.then(disposition => { onPreflightResult(disposition); });
            } else {
              prompt = this.inner.prompt(command.message as string, {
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

          this.pendingNativePrompts.add(prompt);
          void prompt.then(() => {
            this.pendingNativePrompts.delete(prompt);
            // Compatibility fallback if a future SDK resolves without invoking
            // the internal callback. This waits for the run, but never acks early.
            acceptPreflight();
            finishPrompt();
            // A steering/follow-up request can race with settlement and start
            // its own run. Only an actual queue acceptance belongs to the old
            // run; started/handled requests still need wrapper completion.
            if (promptDisposition !== "queued") this.emit({ type: "prompt_done" });
          }, (error) => {
            this.pendingNativePrompts.delete(prompt);
            rejectPreflight(error);
            finishPrompt();
            invalidateSessionListCache();
            // A preflight rejection is returned by the POST itself. Only an
            // unexpected failure after acceptance needs the asynchronous event.
            if (preflightAccepted) {
              try {
                recordUsageLimitFailure({
                  sessionId: this.sessionId,
                  sessionFile: this.sessionFile || null,
                  runId: this.activePiRunId ?? requestId ?? `prompt-err-${Date.now()}`,
                  error,
                  runCompletedAt: Date.now(),
                });
              } catch { /* ignore */ }
              this.emit({
                type: "prompt_error",
                errorMessage: error instanceof Error ? error.message : String(error),
              });
              if (promptDisposition !== "queued") this.emit({ type: "prompt_done" });
            }
          }).catch((error) => {
            console.error(
              "[pi-web] prompt completion handler failed:",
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
        this.queuePausedByStop = true;
        this.promptStopEpoch += 1;
        if (this.abortCleanupPromise) return { accepted: true };

        let resolveAbortCleanup!: () => void;
        const abortCleanupOwner = new Promise<void>((resolve) => {
          resolveAbortCleanup = resolve;
        });
        this.abortCleanupPromise = abortCleanupOwner;

        // Stop cancels deferred lock work, but never releases a lock while a tool is still writing.
        const wasDurableActive = this.durableRunActive;
        let sidecarAbort: Promise<unknown> = Promise.resolve();
        try {
          cancelSessionWakeups(this.sessionId);
          cancelCollaborationWakeups(this.sessionId);
          cancelOdooLanWakeups(this.sessionId);
          cancelUsageLimitRecovery(this.sessionId, "user_stop");
          cancelIdleCompactionSession(this.sessionId);
          getDurableRunJournal().markUserStopRequested(this.sessionId, {
            runId: this.activePiRunId ?? undefined,
            reason: "user_stop",
          });
          sidecarAbort = getDurableWorkerClient().abort({ sessionId: this.sessionId }).catch(() => {});
        } catch (error) {
          console.error("[pi-web] failed to cancel deferred lock work on Stop:", error instanceof Error ? error.message : error);
        }
        try { setRegisteredWorkgroupReportPaused(this.sessionId, true); }
        catch { console.error("[pi-web] workgroup report Stop fence persistence is unconfirmed"); }
        this.forceShutdownOnIdle = true;
        this.currentTaskTiming = null;
        // Stop must unwind extension commands that have not started the agent yet.
        try {
          this.extensionUiAbortController.abort(new DOMException("Extension UI cancelled by Stop", "AbortError"));
        } catch (error) {
          console.error("[pi-web] failed to cancel extension UI on Stop:", error instanceof Error ? error.message : error);
        }
        // A prompt still waiting for MCP servers is withdrawn before it starts a run.
        const mcpWait = this.mcpPromptWait;
        if (mcpWait) {
          try {
            mcpWait.controller.abort();
          } catch (error) {
            console.error("[pi-web] failed to cancel MCP prompt wait on Stop:", error instanceof Error ? error.message : error);
          }
        }
        let sdkAbort: Promise<void>;
        try {
          // AgentSession.abort() signals the active run synchronously, then waits for idle.
          sdkAbort = this.inner.abort();
        } catch (error) {
          sdkAbort = Promise.reject(error);
        }
        void Promise.allSettled([mcpWait?.done ?? Promise.resolve(), sdkAbort, sidecarAbort])
          .then(([mcpResult, abortResult]) => {
            if (wasDurableActive && this.durableRunActive) {
              if (this.durableBridge?.isRunActive()) {
                this.durableBridge.forceSettleOnStreamClose(true);
              } else {
                this.durableRunActive = false;
                this.emit({ type: "agent_end", messages: [], willRetry: false });
                this.emit({ type: "agent_settled", aborted: true });
                this.emit({ type: "prompt_done" });
              }
            }
            if (mcpResult.status === "rejected") {
              console.error("[pi-web] MCP prompt wait cleanup failed after Stop:", mcpResult.reason instanceof Error ? mcpResult.reason.message : mcpResult.reason);
            }
            if (abortResult.status === "rejected") {
              console.error("[pi-web] SDK abort cleanup failed after Stop:", abortResult.reason instanceof Error ? abortResult.reason.message : abortResult.reason);
              this.emit({ type: "extension_ui_request", id: randomUUID(), method: "notify", notifyType: "error", message: "停止请求未能完成，请重试；后台任务尚未确认结束。" } as ExtensionUiRequest as AgentEvent);
            }
          })
          .catch((error) => {
            console.error("[pi-web] Stop cleanup failed:", error instanceof Error ? error.message : error);
          })
          .finally(() => {
            try {
              if (!this.isRunning()) this.forceShutdownOnIdle = false;
              this.resetIdleTimer();
            } catch (error) {
              console.error("[pi-web] failed to reset session idle timer after Stop:", error instanceof Error ? error.message : error);
            } finally {
              if (this.abortCleanupPromise === abortCleanupOwner) this.abortCleanupPromise = null;
              resolveAbortCleanup();
            }
          });
        return { accepted: true };
      }

      case "get_state": {
        const model = this.inner.model;
        const contextUsage = this.inner.getContextUsage();
        const queuedMessages = this.clientQueuedMessages();
        return {
          sessionId: this.inner.sessionId,
          sessionFile: this.inner.sessionFile ?? "",
          isStreaming: this.inner.isStreaming || this.durableRunActive,
          isPromptRunning: this.pendingPromptCount > 0 || this.durableRunActive,
          isBashRunning: this.inner.isBashRunning,
          isCompacting: this.inner.isCompacting,
          isRetrying: (this.inner as unknown as { isRetrying?: boolean }).isRetrying === true,
          taskTiming: this.getCurrentTaskTiming(),
          autoCompactionEnabled: this.inner.autoCompactionEnabled,
          autoRetryEnabled: this.inner.autoRetryEnabled,
          model: this.nextTurnSettings.model ?? (model ? { id: model.id, provider: model.provider } : undefined),
          activeModel: model ? { id: model.id, provider: model.provider } : undefined,
          nextTurnSettings: this.nextTurnSettings,
          messageCount: 0,
          pendingMessageCount: queuedMessages.steering.length + queuedMessages.followUp.length,
          queuedMessages,
          contextUsage: contextUsage
            ? { percent: contextUsage.percent, contextWindow: contextUsage.contextWindow, tokens: contextUsage.tokens }
            : null,
          // An exact prompt is projected onto each run by the inline extension;
          // the SDK state only shows Pi's structured sections.
          systemPrompt: this.exactSystemPrompt?.() ?? this.inner.agent.state?.systemPrompt ?? "",
          thinkingLevel: this.nextTurnSettings.thinkingLevel ?? this.inner.agent.state?.thinkingLevel ?? "off",
          extensionStatuses: this.getExtensionStatuses(),
          extensionWidgets: this.getExtensionWidgets(),
        };
      }

      case "set_model": {
        const { provider, modelId } = command as { provider: string; modelId: string };
        let model = this.inner.modelRuntime.getModel(provider, modelId);
        if (!model) {
          await this.inner.modelRuntime.refresh({ allowNetwork: false });
          model = this.inner.modelRuntime.getModel(provider, modelId);
        }
        if (!model) throw new Error(`模型不存在：${provider}/${modelId}`);
        if (this.isRunning()) {
          if (this.inner.modelRuntime.checkAuth && !await this.inner.modelRuntime.checkAuth(provider)) {
            throw new Error("所选模型认证失败，请检查该模型的认证配置。");
          }
          const requestedThinking = this.nextTurnSettings.thinkingLevel
            ?? this.inner.settingsManager?.getModelThinkingLevel(model.provider, model.id)
            ?? this.inner.settingsManager?.getDefaultThinkingLevel()
            ?? this.inner.agent.state?.thinkingLevel ?? "off";
          const thinkingLevel = clampModelThinkingLevel(requestedThinking as ModelThinkingLevel,
            getSupportedThinkingLevels(model as Parameters<typeof getSupportedThinkingLevels>[0]))!;
          this.saveNextTurnSettings({ ...this.nextTurnSettings, model: { id: model.id, provider: model.provider }, thinkingLevel });
        } else {
          await this.inner.setModel(model);
          if (this.nextTurnSettings.model) this.saveNextTurnSettings({ ...this.nextTurnSettings, model: undefined });
        }
        invalidateModelsCache();
        invalidateSessionListCache();
        return { id: model.id, provider: model.provider, thinkingLevel: this.nextTurnSettings.thinkingLevel ?? this.inner.agent.state?.thinkingLevel ?? "off" };
      }

      case "fork": {
        if (this.inner.isBashRunning) {
          throw new Error("Cannot fork while a shell command is running");
        }
        // Forking copies finished entries from disk into a new file and never
        // touches this AgentSession, so a running source keeps its run. Only an
        // idle source is shut down, because the browser moves to the child.
        const keepSource = this.isSessionRunningForReplacement();
        return this.withSessionReplacement("fork", async () => {
          const entryId = command.entryId as string;
          const sessionManager = this.inner.sessionManager;
          const currentSessionFile = this.inner.sessionFile;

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
          cacheSessionPath(newSessionId, newSessionFile);
          invalidateSessionListCache();
          if (!keepSource) await this.shutdownAfterSessionReplacement("fork");
          return { cancelled: false, newSessionId };
        });
      }

      case "fork_branch": {
        if (this.inner.isBashRunning) {
          throw new Error("Cannot fork while a shell command is running");
        }
        const entryId = command.entryId as string;
        const sessionManager = this.inner.sessionManager;
        const currentSessionFile = this.inner.sessionFile;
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
        cacheSessionPath(newSessionId, forkedPath);
        invalidateSessionListCache();
        return { cancelled: false, newSessionId };
      }

      case "clone": {
        if (this.isSessionRunningForReplacement()) {
          throw new Error("Cannot clone while the session is running");
        }
        const sessionManager = this.inner.sessionManager;
        const currentSessionFile = this.inner.sessionFile;
        const leafId = typeof command.leafId === "string" ? command.leafId : sessionManager.getLeafId();
        const branchHasAssistant = leafId && sessionManager.getBranch(leafId).some(
          (entry) => entry.type === "message" && entry.message.role === "assistant",
        );

        if (!sessionManager.isPersisted() || !leafId || !branchHasAssistant) return { cancelled: true };
        if (!currentSessionFile || !existsSync(currentSessionFile)) return { cancelled: true };

        return this.withSessionReplacement("clone", async () => {
          const sessionDir = sessionManager.getSessionDir();
          const sourceManager = SessionManager.open(currentSessionFile, sessionDir);
          const clonedPath = sourceManager.createBranchedSession(leafId);
          if (!clonedPath || !existsSync(clonedPath)) throw new Error("Failed to clone current session branch");

          const newSessionId = SessionManager.open(clonedPath, sessionDir).getSessionId();
          cacheSessionPath(newSessionId, clonedPath);
          invalidateSessionListCache();
          await this.shutdownAfterSessionReplacement("clone");
          return { cancelled: false, newSessionId };
        });
      }

      case "navigate_tree": {
        if (this.inner.isBashRunning) {
          throw new Error("Cannot navigate while a shell command is running");
        }
        return this.navigateTreeKeepingToolSelection(command.targetId as string, {});
      }

      case "set_thinking_level": {
        const level = command.level as string;
        if (!["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(level)) {
          throw new Error("思考深度参数无效，请重新选择。");
        }
        if (this.isRunning()) {
          const selected = this.nextTurnSettings.model ?? this.inner.model;
          const model = selected && this.inner.modelRuntime.getModel(selected.provider, selected.id);
          const thinkingLevel = clampModelThinkingLevel(level as ModelThinkingLevel, model
            ? getSupportedThinkingLevels(model as Parameters<typeof getSupportedThinkingLevels>[0]) : null)!;
          this.saveNextTurnSettings({ ...this.nextTurnSettings, thinkingLevel });
        }
        else {
          this.setThinkingLevel(level);
          if (this.nextTurnSettings.thinkingLevel !== undefined) this.saveNextTurnSettings({ ...this.nextTurnSettings, thinkingLevel: undefined });
        }
        invalidateSessionListCache();
        return { thinkingLevel: this.nextTurnSettings.thinkingLevel ?? this.inner.agent.state?.thinkingLevel ?? "off" };
      }

      case "compact": {
        try {
          return await this.withFinalIdleReset(() =>
            this.inner.compact(command.customInstructions as string | undefined)
          );
        } finally {
          invalidateSessionListCache();
        }
      }

      case "set_session_name": {
        const name = (command.name as string | undefined)?.trim();
        if (!name) throw new Error("Session name cannot be empty");
        this.inner.setSessionName(name);
        invalidateSessionListCache();
        return null;
      }

      case "get_session_stats": {
        const rawStats = this.inner.getSessionStats();
        const entries = this.inner.sessionManager.getEntries() as SessionEntry[];
        const computed = computeSessionStats(entries);
        return {
          ...rawStats,
          ...computed,
          sessionId: rawStats?.sessionId ?? this.sessionId,
          sessionFile: rawStats?.sessionFile ?? this.sessionFile,
          sessionName: this.inner.sessionManager.getSessionName(),
        };
      }

      case "get_last_assistant_text": {
        return { text: this.inner.getLastAssistantText() ?? "" };
      }

      case "set_auto_compaction": {
        this.inner.setAutoCompactionEnabled(command.enabled as boolean);
        return null;
      }

      case "get_queue_actions": {
        return snapshot(this.inner);
      }

      case "get_queued_message": {
        return getQueuedMessage(this.inner, command.token as string);
      }

      case "get_queue_handoff_candidates": {
        return this.queueHandoffCandidates();
      }

      case "recall_queued_for_handoff": {
        return this.withQueueAdmission(() => this.parkQueuedForHandoff(command.token, command.expectedRequestId));
      }

      case "promote_queued_message": {
        return promote(this.inner, command.token as string);
      }

      case "recall_queued_message": {
        return this.withQueueAdmission(() => this.mutatePromptQueue(() => recall(this.inner, command.token as string), true));
      }

      case "delete_queued_message": {
        return this.withQueueAdmission(() => this.mutatePromptQueue(() => deleteQueued(this.inner, command.token as string)));
      }

      case "recall_all_queued_messages": {
        return this.withQueueAdmission(() => this.mutatePromptQueue(() => recallAll(this.inner, command.tokens as string[]), true));
      }

      case "reorder_queued_message": {
        return reorderQueued(this.inner, command.tokens, command.token, command.targetToken);
      }

      case "clear_queue": {
        // Full clear only: pi has no single-item dequeue, and clear+requeue
        // races against the agent loop pulling messages mid-flight.
        return this.withQueueAdmission(() => this.mutatePromptQueue(() => this.inner.clearQueue()));
      }

      case "steer": {
        try { cancelUsageLimitRecovery(this.sessionId, "user_message"); } catch { /* ignore */ }
        const steerImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
        if (this.durableRunActive) {
          const outcome = await this.dispatchGuardedActiveSidecarTurn({
            promptText: String(command.message ?? ""),
            images: steerImages,
            requestId: typeof command.requestId === "string" ? command.requestId : undefined,
            whenBusy: "steer",
          });
          if (outcome.kind !== "not_sent") {
            return null;
          }
        }
        await this.inner.steer(command.message as string, steerImages?.length ? steerImages : undefined);
        return null;
      }

      case "follow_up": {
        try { cancelUsageLimitRecovery(this.sessionId, "user_message"); } catch { /* ignore */ }
        const followImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
        if (this.durableRunActive) {
          const outcome = await this.dispatchGuardedActiveSidecarTurn({
            promptText: String(command.message ?? ""),
            images: followImages,
            requestId: typeof command.requestId === "string" ? command.requestId : undefined,
            whenBusy: "followUp",
          });
          if (outcome.kind !== "not_sent") {
            return null;
          }
        }
        await this.inner.followUp(command.message as string, followImages?.length ? followImages : undefined);
        return null;
      }

      case "get_tools": {
        // A hidden tool is withdrawn: pi ignores it when setting the active tools.
        const all: ToolInfo[] = this.inner.getAllTools().filter((t) => t.exposure !== "hidden");
        const active = new Set<string>(this.inner.getActiveToolNames());
        // The definition's description is not always what the model gets: `prepareLoadout`
        // hooks rewrite the declared ones (codemode lists its nested tools and the MCP types).
        const declared = new Map((this.inner.agent.state?.tools ?? []).map((t) => [t.name, t.description]));
        // Active and callable, but requests leave the declaration out: codemode's "only" mode
        // does this to active `direct` tools. The set is private to pi 0.99's AgentSession.
        const hiddenDeclarations: unknown = Reflect.get(this.inner, "_hiddenDeclarations");
        const hidden = hiddenDeclarations instanceof Set ? hiddenDeclarations : new Set<unknown>();
        return all.map((t) => ({
          ...t,
          description: declared.get(t.name) ?? t.description,
          active: active.has(t.name),
          declarationHidden: hidden.has(t.name),
        }));
      }

      case "get_commands": {
        const commands: SlashCommandInfo[] = [];
        for (const registered of this.inner.extensionRunner.getRegisteredCommands()) {
          commands.push({
            name: registered.invocationName,
            description: registered.description,
            source: "extension",
            sourceInfo: registered.sourceInfo,
          });
        }
        for (const template of this.inner.promptTemplates) {
          commands.push({
            name: template.name,
            description: template.description,
            source: "prompt",
            sourceInfo: template.sourceInfo,
          });
        }
        for (const skill of this.inner.resourceLoader.getSkills().skills) {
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
        this.setActiveToolSelection(toolNames);
        return null;
      }

      case "reload": {
        if (this.extensionUiAbortController.signal.aborted) {
          this.extensionUiAbortController = new AbortController();
        }
        const activeToolNames = this.inner.getActiveToolNames();
        await this.waitForExtensionsBound();
        this.extensionStatuses.clear();
        this.resetExtensionWidgetsForReload();
        this.syncProjectTrust();
        await this.inner.reload();
        // pi rebuilds from the tools active before, then extensions adjust them as they start
        // again; carry that result so a tool one switched off during reload stays off.
        this.setActiveToolSelection(activeToolNames);
        if (typeof this.inner.bindExtensions !== "function") {
          this.inner.extensionRunner.setUIContext?.(this.createExtensionUiContext(), "rpc");
        }
        invalidateModelsCache();
        return { success: true };
      }

      case "abort_compaction": {
        this.inner.abortCompaction();
        return null;
      }

      case "extension_ui_response": {
        this.resolveExtensionUiResponse(command as ExtensionUiResponse);
        const id = (command as ExtensionUiResponse).id;
        const pending = this.pendingUiRequests.get(id);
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
          const custom = this.activeCustomUis.get(id);
          if (!custom) throw new Error("Extension request is no longer pending");
          custom.inputBatch = true;
          try {
            for (const item of data) {
              if (!this.activeCustomUis.has(id)) break;
              this.handleExtensionUiInput(id, item, false);
            }
          } finally {
            custom.inputBatch = false;
            if (this.activeCustomUis.has(id)) this.emitCustomUiRender(id, custom);
          }
        } else {
          if (!this.activeCustomUis.has(id)) throw new Error("Extension request is no longer pending");
          this.handleExtensionUiInput(id, data as string);
        }
        const pending = this.pendingUiRequests.get(id);
        if (pending) {
          return { id, status: "pending" as const, request: pending as unknown as ExtensionUiRequest };
        }
        return { id, status: "closed" as const };
      }

      case "set_auto_retry": {
        this.inner.setAutoRetryEnabled(command.enabled as boolean);
        return null;
      }

      case "bash": {
        if (this.pendingPromptCount > 0 || this.inner.isStreaming || this.inner.isCompacting || this.inner.isBashRunning) {
          throw new Error("Cannot run a shell command while the session is busy");
        }
        const execution = this.inner.executeBash(
          command.command as string,
          undefined,
          {
            excludeFromContext: command.excludeFromContext as boolean | undefined,
            operations: createProjectCommandBashOperations({
              shellPath: this.inner.settingsManager.getShellPath(),
            }),
          },
        );
        try {
          const result = await execution;
          this.persistBashOnlySession();
          return result;
        } finally {
          this.resetIdleTimer();
          invalidateSessionListCache();
        }
      }

      case "abort_bash": {
        this.forceShutdownOnIdle = true;
        this.inner.abortBash();
        return null;
      }

        default:
          throw new Error(`Unsupported command: ${type}`);
      }
    } finally {
      if (tracksMutation) this.activeMutatingCommands = Math.max(0, this.activeMutatingCommands - 1);
    }
  }

  /**
   * Once, as closing starts and before extensions hear session_shutdown: the
   * MCP host's own handler runs after every other extension's, and one that
   * never returns would leave its records behind (lib/mcp-host.ts).
   */
  private disposeMcpHost(): void {
    if (this.mcpHostDisposed) return;
    this.mcpHostDisposed = true;
    try {
      this.mcpHost?.dispose();
    } catch (error) {
      console.error("[pi-web] MCP host dispose failed:", error instanceof Error ? error.message : error);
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
    this.disposeMcpHost();
    // Tell attached SSE listeners to drop this instance so the browser
    // EventSource errors and reconnects instead of staying OPEN on a dead wrapper.
    this.emit({ type: "session_shutdown" });
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleDeadlineAt = null;
    if (this.inner.isBashRunning) this.inner.abortBash();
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
          "[pi-web] session_shutdown before dispose failed:",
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
            "[pi-web] extension binding failed before session shutdown:",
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
          console.error("[pi-web] queue preservation before shutdown remains unconfirmed");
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
          `[pi-web] extensions did not finish session_shutdown for session ${this.sessionId} within ${SESSION_SHUTDOWN_DEADLINE_MS} ms; disposing it anyway`,
        );
        return false;
      }
      return true;
    } finally {
      clearTimeout(deadlineTimer);
    }
  }

  private resolveExtensionUiResponse(response: ExtensionUiResponse): void {
    const pending = this.pendingUiResponses.get(response.id);
    if (!pending) return;
    pending.resolve(response);
  }

  private getExtensionStatuses(): Array<{ key: string; text: string }> {
    return Array.from(this.extensionStatuses, ([key, text]) => ({ key, text }));
  }

  private getExtensionWidgets(): ExtensionWidgetItem[] {
    return Array.from(this.extensionWidgets.values());
  }

  private nextExtensionWidgetGeneration(key: string): number {
    const generation = (this.extensionWidgetGenerations.get(key) ?? 0) + 1;
    this.extensionWidgetGenerations.set(key, generation);
    return generation;
  }

  private disposeExtensionWidgetComponent(component: unknown): void {
    if (!component || (typeof component !== "object" && typeof component !== "function")) return;
    const dispose = (component as { dispose?: unknown }).dispose;
    if (typeof dispose !== "function") return;
    try {
      dispose.call(component);
    } catch {
      // Ignore dispose errors from extension widgets.
    }
  }

  private emitExtensionWidgetClear(key: string): void {
    this.emit({
      type: "extension_ui_request",
      id: randomUUID(),
      method: "setWidget",
      widgetKey: key,
      widgetLines: undefined,
      widgetPlacement: undefined,
    } as ExtensionUiRequest as AgentEvent);
  }

  private clearExtensionWidget(key: string, emitClear = true): number {
    const generation = this.nextExtensionWidgetGeneration(key);

    const active = this.activeExtensionWidgets.get(key);
    this.activeExtensionWidgets.delete(key);
    this.extensionWidgets.delete(key);
    if (active) this.disposeExtensionWidgetComponent(active.component);
    if (this.extensionWidgetGenerations.get(key) !== generation) return generation;
    if (emitClear) this.emitExtensionWidgetClear(key);
    return generation;
  }

  private clearExtensionWidgets(emitClear: boolean): void {
    const keys = new Set([
      ...this.extensionWidgets.keys(),
      ...this.activeExtensionWidgets.keys(),
    ]);
    for (const key of keys) this.clearExtensionWidget(key, emitClear);
  }

  private resetExtensionWidgetsForReload(): void {
    this.extensionWidgetsResetting = true;
    try {
      const factoryKeys = [...this.activeExtensionWidgets.keys()];
      for (const key of factoryKeys) this.clearExtensionWidget(key);
      // Keep the existing array-widget reload behavior: snapshots are reset and
      // the next extension session_start repopulates them.
      this.extensionWidgets.clear();
    } finally {
      this.extensionWidgetsResetting = false;
    }
  }

  private emitExtensionWidgetError(key: string, error: unknown): void {
    this.emit({
      type: "extension_error",
      extensionPath: `extension-widget:${key}`,
      event: "setWidget",
      error: error instanceof Error ? error.message : String(error),
    });
  }

  private failExtensionWidget(
    key: string,
    generation: number,
    error: unknown,
    clearEmitted: boolean,
    component?: unknown,
  ): void {
    if (this.extensionWidgetGenerations.get(key) !== generation) {
      this.disposeExtensionWidgetComponent(component);
      return;
    }

    const active = this.activeExtensionWidgets.get(key);
    let shouldEmitClear = !clearEmitted;
    if (active?.generation === generation) {
      shouldEmitClear = active.rendered || !active.clearEmitted;
      this.activeExtensionWidgets.delete(key);
      this.disposeExtensionWidgetComponent(active.component);
    } else {
      this.disposeExtensionWidgetComponent(component);
    }
    if (this.extensionWidgetGenerations.get(key) !== generation) {
      this.emitExtensionWidgetError(key, error);
      return;
    }
    this.extensionWidgets.delete(key);
    if (shouldEmitClear) this.emitExtensionWidgetClear(key);
    this.emitExtensionWidgetError(key, error);
  }

  private renderExtensionWidget(active: ActiveExtensionWidget): void {
    if (
      this.activeExtensionWidgets.get(active.key) !== active
      || this.extensionWidgetGenerations.get(active.key) !== active.generation
    ) return;

    let lines: unknown;
    try {
      lines = active.component.render(DEFAULT_CUSTOM_UI_COLUMNS);
    } catch (error) {
      this.failExtensionWidget(active.key, active.generation, error, active.clearEmitted);
      return;
    }
    if (!Array.isArray(lines) || !lines.every((line) => typeof line === "string")) {
      this.failExtensionWidget(
        active.key,
        active.generation,
        new Error("Extension widget render must return string[]"),
        active.clearEmitted,
      );
      return;
    }
    if (
      this.activeExtensionWidgets.get(active.key) !== active
      || this.extensionWidgetGenerations.get(active.key) !== active.generation
    ) return;

    const widgetLines = lines as string[];
    this.extensionWidgets.set(active.key, {
      key: active.key,
      lines: widgetLines,
      placement: active.placement,
    });
    active.rendered = true;
    this.emit({
      type: "extension_ui_request",
      id: randomUUID(),
      method: "setWidget",
      widgetKey: active.key,
      widgetLines,
      widgetPlacement: active.placement,
    } as ExtensionUiRequest as AgentEvent);
  }

  private setExtensionWidgetFactory(
    key: string,
    factory: ExtensionWidgetFactory,
    options?: { placement?: "aboveEditor" | "belowEditor" },
  ): void {
    const hadPrevious = this.extensionWidgets.has(key) || this.activeExtensionWidgets.has(key);
    const generation = this.clearExtensionWidget(key, hadPrevious);
    if (this.extensionWidgetGenerations.get(key) !== generation) return;
    const tui = createHeadlessCustomUiTui(() => {
      const active = this.activeExtensionWidgets.get(key);
      if (active?.generation === generation) this.renderExtensionWidget(active);
    }, DEFAULT_CUSTOM_UI_COLUMNS);

    let component: unknown;
    try {
      component = factory(tui, PLAIN_TEXT_THEME);
    } catch (error) {
      this.failExtensionWidget(key, generation, error, hadPrevious);
      return;
    }
    if (this.extensionWidgetGenerations.get(key) !== generation) {
      this.disposeExtensionWidgetComponent(component);
      return;
    }
    if (
      !component
      || (typeof component !== "object" && typeof component !== "function")
      || typeof (component as { render?: unknown }).render !== "function"
    ) {
      this.failExtensionWidget(
        key,
        generation,
        new Error("Extension widget factory must return a component with render(width)"),
        hadPrevious,
        component,
      );
      return;
    }

    const active: ActiveExtensionWidget = {
      key,
      component: component as ExtensionWidgetComponent,
      placement: options?.placement ?? "aboveEditor",
      generation,
      clearEmitted: hadPrevious,
      rendered: false,
    };
    this.activeExtensionWidgets.set(key, active);
    this.renderExtensionWidget(active);
  }

  private getCustomUiWidth(options: unknown): number {
    if (!options || typeof options !== "object") return DEFAULT_CUSTOM_UI_COLUMNS;
    const overlayOptions = (options as { overlayOptions?: unknown }).overlayOptions;
    const resolved = typeof overlayOptions === "function" ? overlayOptions() : overlayOptions;
    if (!resolved || typeof resolved !== "object") return DEFAULT_CUSTOM_UI_COLUMNS;
    const width = (resolved as { width?: unknown }).width;
    return typeof width === "number" && Number.isFinite(width)
      ? Math.max(40, Math.min(140, Math.round(width)))
      : 92;
  }

  private emitCustomUiRender(id: string, custom: ActiveCustomUi): void {
    if (custom.inputBatch) return;
    let lines: string[];
    try {
      lines = custom.component.render(custom.width);
    } catch (error) {
      lines = [`Extension custom UI render failed: ${error instanceof Error ? error.message : String(error)}`];
    }
    if (!custom.askUser) custom.askUser = findAskUserQuestion(lines, this.inner.agent.state?.messages,
      ["1", "true", "yes", "on"].includes(String(process.env.PI_ASK_USER_ALLOW_COMMENT).toLowerCase()));
    const event = {
      type: "extension_ui_request",
      id,
      method: "custom",
      lines,
      ...(custom.askUser ? { askUser: custom.askUser } : {}),
    } as ExtensionUiRequest as AgentEvent;
    this.pendingUiRequests.set(id, event);
    this.emit(event);
  }

  private closeCustomUi(id: string, value: unknown): void {
    const custom = this.activeCustomUis.get(id);
    if (!custom || custom.settled) return;
    custom.settled = true;
    this.activeCustomUis.delete(id);
    this.pendingUiRequests.delete(id);
    try {
      custom.component.dispose?.();
    } catch {
      // Ignore dispose errors from extension UI components.
    }
    this.emit({
      type: "extension_ui_request",
      id,
      method: "custom",
      lines: [],
      closed: true,
    } as ExtensionUiRequest as AgentEvent);
    custom.resolve(value);
  }

  private handleExtensionUiInput(id: string, data: string, render = true): void {
    const custom = this.activeCustomUis.get(id);
    if (!custom || typeof data !== "string") return;
    try {
      custom.component.handleInput?.(data);
      if (render && this.activeCustomUis.has(id)) this.emitCustomUiRender(id, custom);
    } catch (error) {
      this.closeCustomUi(id, undefined);
      this.emit({
        type: "extension_error",
        extensionPath: `custom-ui:${id}`,
        event: "custom_ui_input",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private requestExtensionCustomUi<T>(
    factory: unknown,
    options?: unknown,
  ): Promise<T> {
    if (typeof factory !== "function") return Promise.resolve(undefined as T);

    const stopSignal = this.extensionUiAbortController.signal;
    if (stopSignal.aborted) return Promise.reject(stopSignal.reason);

    const id = randomUUID();
    const width = this.getCustomUiWidth(options);

    return new Promise<T>((resolve, reject) => {
      let completed = false;
      const tui = createHeadlessCustomUiTui(
        () => {
          const custom = this.activeCustomUis.get(id);
          if (custom) this.emitCustomUiRender(id, custom);
        },
        width,
      );
      const finish = (value: T) => {
        if (completed) return;
        completed = true;
        stopSignal.removeEventListener("abort", onStop);
        if (stopSignal.aborted) reject(stopSignal.reason);
        else resolve(value);
      };
      const done = (value: T) => {
        if (this.activeCustomUis.has(id)) {
          this.closeCustomUi(id, value);
        } else {
          finish(value);
        }
      };
      const onStop = () => done(undefined as T);
      stopSignal.addEventListener("abort", onStop, { once: true });

      Promise.resolve()
        .then(() => completed ? undefined : factory(tui, PLAIN_TEXT_THEME, CUSTOM_UI_KEYBINDINGS, done))
        .then((component) => {
          if (completed) {
            try {
              (component as CustomUiComponent | undefined)?.dispose?.();
            } catch {
              // Ignore dispose errors from a component completed before mounting.
            }
            return;
          }
          if (!component || typeof component !== "object" || typeof (component as CustomUiComponent).render !== "function") {
            finish(undefined as T);
            return;
          }
          const custom: ActiveCustomUi = {
            component: component as CustomUiComponent,
            width,
            resolve: (value) => finish(value as T),
            settled: false,
          };
          this.activeCustomUis.set(id, custom);
          this.emitCustomUiRender(id, custom);
        })
        .catch((error) => {
          if (completed) return;
          this.emit({
            type: "extension_error",
            extensionPath: `custom-ui:${id}`,
            event: "custom_ui",
            error: error instanceof Error ? error.message : String(error),
          });
          finish(undefined as T);
        });
    });
  }

  private requestExtensionUi<T>(
    request: ExtensionUiRequestBody,
    defaultValue: T,
    parseResponse: (response: ExtensionUiResponse) => T,
    timeout?: number,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) return Promise.resolve(defaultValue);
    const stopSignal = this.extensionUiAbortController.signal;
    if (stopSignal.aborted) return Promise.reject(stopSignal.reason);
    const abortSignal = signal ? AbortSignal.any([signal, stopSignal]) : stopSignal;

    const id = randomUUID();
    const fullRequest = {
      type: "extension_ui_request",
      id,
      ...request,
      ...(timeout ? { timeout, expiresAt: Date.now() + timeout } : {}),
    };

    return new Promise((resolve, reject) => {
      let settled = false;
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timeoutId) clearTimeout(timeoutId);
        abortSignal.removeEventListener("abort", onAbort);
        this.pendingUiRequests.delete(id);
        this.pendingUiResponses.delete(id);
        this.emit({ type: "extension_ui_closed", id });
      };
      const settle = (value: T) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (stopSignal.aborted) reject(stopSignal.reason);
        else resolve(value);
      };
      const onAbort = () => settle(defaultValue);

      if (timeout) timeoutId = setTimeout(() => settle(defaultValue), timeout);
      abortSignal.addEventListener("abort", onAbort, { once: true });

      this.pendingUiRequests.set(id, fullRequest as AgentEvent);
      this.pendingUiResponses.set(id, {
        resolve: (response) => settle(parseResponse(response)),
        cancel: () => settle(defaultValue),
      });
      this.emit(fullRequest as AgentEvent);
    });
  }

  private createExtensionUiContext(): ExtensionUiContextLike {
    return {
      select: (title, options, opts) => this.requestExtensionUi(
        { method: "select", title, options, ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
        undefined,
        (response) => "value" in response ? response.value : undefined,
        opts?.timeout,
        opts?.signal,
      ),
      confirm: (title, message, opts) => this.requestExtensionUi(
        { method: "confirm", title, message, ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
        false,
        (response) => "confirmed" in response ? response.confirmed : false,
        opts?.timeout,
        opts?.signal,
      ),
      input: (title, placeholder, opts) => this.requestExtensionUi(
        { method: "input", title, ...(placeholder !== undefined ? { placeholder } : {}), ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
        undefined,
        (response) => "value" in response ? response.value : undefined,
        opts?.timeout,
        opts?.signal,
      ),
      editor: (title, prefill, opts) => this.requestExtensionUi(
        { method: "editor", title, ...(prefill !== undefined ? { prefill } : {}), ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
        undefined,
        (response) => "value" in response ? response.value : undefined,
        opts?.timeout,
        opts?.signal,
      ),
      notify: (message, type) => {
        // Routine Pi-Droid startup metadata belongs in its status, not a toast.
        // Match only the known info banner; warnings and errors still reach users.
        if (type === "info" && /^Pi-Droid ready — \d+ tools registered, (?:no app adaptors|\d+ app adaptor\(s\): [^\r\n]+)$/.test(message)) return;
        // Compatibility for older Pi Mail producers: optional discovery only.
        if (type === "warning" && message === "Pi Mail presence could not start; peer discovery may be unavailable.") {
          console.warn("[pi-web] optional mail discovery unavailable:", message);
          return;
        }
        this.emit({
          type: "extension_ui_request",
          id: randomUUID(),
          method: "notify",
          message,
          notifyType: type,
        } as ExtensionUiRequest as AgentEvent);
      },
      onTerminalInput: () => () => {},
      setStatus: (key, text) => {
        if (text === undefined) this.extensionStatuses.delete(key);
        else this.extensionStatuses.set(key, text);
        this.emit({
          type: "extension_ui_request",
          id: randomUUID(),
          method: "setStatus",
          statusKey: key,
          statusText: text,
        } as ExtensionUiRequest as AgentEvent);
      },
      setWorkingMessage: () => {},
      setWorkingVisible: () => {},
      setWorkingIndicator: () => {},
      setHiddenThinkingLabel: () => {},
      setWidget: (key, content, options) => {
        if (!this._alive || this.extensionWidgetsResetting) return;
        if (typeof content === "function") {
          this.setExtensionWidgetFactory(
            key,
            content as unknown as ExtensionWidgetFactory,
            options,
          );
          return;
        }
        if (content !== undefined && !Array.isArray(content)) return;
        if (content === undefined) {
          this.clearExtensionWidget(key);
          return;
        }
        const generation = this.activeExtensionWidgets.has(key)
          ? this.clearExtensionWidget(key)
          : this.nextExtensionWidgetGeneration(key);
        if (this.extensionWidgetGenerations.get(key) !== generation) return;
        this.extensionWidgets.set(key, {
          key,
          lines: content,
          placement: options?.placement ?? "aboveEditor",
        });
        this.emit({
          type: "extension_ui_request",
          id: randomUUID(),
          method: "setWidget",
          widgetKey: key,
          widgetLines: content,
          widgetPlacement: options?.placement,
        } as ExtensionUiRequest as AgentEvent);
      },
      setFooter: () => {},
      setHeader: () => {},
      setTitle: (title) => {
        this.emit({
          type: "extension_ui_request",
          id: randomUUID(),
          method: "setTitle",
          title,
        } as ExtensionUiRequest as AgentEvent);
      },
      custom: <T = unknown>(factory: unknown, options?: unknown) => this.requestExtensionCustomUi<T>(factory, options),
      pasteToEditor: (text) => {
        this.emit({
          type: "extension_ui_request",
          id: randomUUID(),
          method: "set_editor_text",
          text,
        } as ExtensionUiRequest as AgentEvent);
      },
      setEditorText: (text) => {
        this.emit({
          type: "extension_ui_request",
          id: randomUUID(),
          method: "set_editor_text",
          text,
        } as ExtensionUiRequest as AgentEvent);
      },
      getEditorText: () => "",
      addAutocompleteProvider: () => {},
      setEditorComponent: () => {},
      getEditorComponent: () => undefined,
      get theme() { return PLAIN_TEXT_THEME; },
      getAllThemes: () => [],
      getTheme: () => undefined,
      setTheme: () => ({ success: false, error: "Theme switching is not supported in Agent Web Plus extension UI yet" }),
      getToolsExpanded: () => false,
      setToolsExpanded: () => {},
    };
  }

  private createExtensionCommandContextActions(): ExtensionCommandContextActionsLike {
    return {
      waitForIdle: async () => {
        const agent = this.inner.agent as { waitForIdle?: () => Promise<void> };
        await agent.waitForIdle?.();
      },
      newSession: async () => ({ cancelled: true }),
      fork: async () => ({ cancelled: true }),
      navigateTree: (targetId, options) =>
        this.navigateTreeKeepingToolSelection(targetId, { summarize: options?.summarize }),
      switchSession: async () => ({ cancelled: true }),
      reload: async () => {
        this.extensionStatuses.clear();
        this.resetExtensionWidgetsForReload();
        this.syncProjectTrust();
        await this.inner.reload({
          beforeSessionStart: () => {
            this.inner.extensionRunner.setUIContext?.(this.createExtensionUiContext(), "rpc");
          },
        });
      },
    };
  }

  private syncProjectTrust(): void {
    const status = getProjectTrustStatus(this.cwd, getAgentDir());
    this.inner.settingsManager.setProjectTrusted(status.trusted);
  }
}

// ============================================================================
// Session registry
// ============================================================================

type SessionLifecycleEntry = DebugSessionLifecycle;

declare global {
  var __piSessions: Map<string, AgentSessionWrapper> | undefined;
  var __piProjectStatusLedger: ProjectStatusLedger | undefined;
  var __piStartLocks: Map<string, Promise<{ session: AgentSessionWrapper; realSessionId: string }>> | undefined;
  var __piStartRegisteredIds: Map<string, string> | undefined;
  var __piSessionLifecycles: Map<string, SessionLifecycleEntry> | undefined;
  var __piSessionOwnerDeliveryHandoffs: Map<string, Promise<void>> | undefined;
  var __piStartingSessionCwds: Map<string, number> | undefined;
}

const SESSION_LIFECYCLE_CAP = 500;

function readSessionLifecycles(): Map<string, SessionLifecycleEntry> | undefined {
  return globalThis.__piSessionLifecycles instanceof Map ? globalThis.__piSessionLifecycles : undefined;
}

function noteSessionStart(sessionId: string): void {
  try {
    if (!(globalThis.__piSessionLifecycles instanceof Map)) globalThis.__piSessionLifecycles = new Map();
    const map = globalThis.__piSessionLifecycles;
    const now = Date.now();
    const existing = map.get(sessionId);
    if (existing) {
      map.delete(sessionId);
      existing.starts += 1;
      existing.lastStartedAt = now;
      map.set(sessionId, existing);
    } else {
      if (map.size >= SESSION_LIFECYCLE_CAP) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      map.set(sessionId, { starts: 1, firstStartedAt: now, lastStartedAt: now, lastClosedAt: null });
    }
  } catch {
    // Lifecycle bookkeeping never fails session startup.
  }
}

function noteSessionClose(sessionId: string): void {
  try {
    const existing = readSessionLifecycles()?.get(sessionId);
    if (existing) existing.lastClosedAt = Date.now();
  } catch {
    // Lifecycle bookkeeping never fails teardown.
  }
}

function recordStartRegisteredId(startKey: string, realSessionId: string): void {
  try {
    if (startKey === realSessionId) return;
    if (!(globalThis.__piStartRegisteredIds instanceof Map)) globalThis.__piStartRegisteredIds = new Map();
    globalThis.__piStartRegisteredIds.set(startKey, realSessionId);
  } catch {
    // Bookkeeping only.
  }
}

function forgetStartRegisteredId(startKey: string): void {
  try {
    if (globalThis.__piStartRegisteredIds instanceof Map) globalThis.__piStartRegisteredIds.delete(startKey);
  } catch {
    // Bookkeeping only.
  }
}

function getSessionOwnerDeliveryHandoffs(): Map<string, Promise<void>> {
  if (!globalThis.__piSessionOwnerDeliveryHandoffs) globalThis.__piSessionOwnerDeliveryHandoffs = new Map();
  return globalThis.__piSessionOwnerDeliveryHandoffs;
}

function retainSessionOwnerForDeliveryCommits(sessionId: string, wait: Promise<void>): void {
  const handoffs = getSessionOwnerDeliveryHandoffs();
  const previous = handoffs.get(sessionId);
  const barrier = previous ? Promise.all([previous, wait]).then(() => undefined) : wait;
  handoffs.set(sessionId, barrier);
  void barrier.then(() => {
    if (handoffs.get(sessionId) === barrier) handoffs.delete(sessionId);
  }, () => {
    if (handoffs.get(sessionId) === barrier) handoffs.delete(sessionId);
  });
}

function getRegistry(): Map<string, AgentSessionWrapper> {
  if (!globalThis.__piSessions) {
    globalThis.__piSessions = new Map();
    const destroy = () => globalThis.__piSessions?.forEach((session) => session.destroy());
    const shutdown = () => {
      const sessions = Array.from(globalThis.__piSessions?.values() ?? []);
      void Promise.allSettled(sessions.map((session) => session.shutdown()));
    };
    // Node cannot await work from an exit handler; direct destruction starts
    // extension cleanup synchronously as a final best effort.
    process.once("exit", destroy);
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }
  return globalThis.__piSessions;
}

function registerRpcWrapper(wrapper: AgentSessionWrapper): void {
  const registry = getRegistry();
  const sessionId = wrapper.sessionId;
  if (wrapper.sessionFile) cacheSessionPath(sessionId, wrapper.sessionFile);
  // A closing wrapper reports itself dead while extensions shut down, so the
  // next request registers a replacement under the same id. Finishing later,
  // the closing wrapper must not unregister that replacement.
  wrapper.onDestroy(() => {
    noteSessionClose(sessionId);
    if (registry.get(sessionId) === wrapper) registry.delete(sessionId);
  });
  // A wrapper registered before a hot reload still unregisters by id alone.
  const previous = registry.get(sessionId);
  if (previous && previous !== wrapper && typeof previous.onDestroy === "function") {
    previous.onDestroy(() => {});
  }
  registry.set(sessionId, wrapper);
  noteSessionStart(sessionId);
  wrapper.start();
  if (!wrapper.isChatOnly()) wrapper.beginExtensionBinding();
}

const SUBAGENT_CONTROLLER = createSubagentController({
  getSession: (sessionId) => getRegistry().get(sessionId),
  registerSession: (inner, options) => {
    const wrapper = new AgentSessionWrapper(inner, {
      ...(options?.exactSystemPrompt !== undefined
        ? { exactSystemPrompt: () => options.exactSystemPrompt! }
        : {}),
      chatOnly: options?.chatOnly,
      suppressCompletionNotifications: true,
    });
    registerRpcWrapper(wrapper);
  },
  reopenSession: async (sessionId, sessionFile) =>
    (await startRpcSession(sessionId, sessionFile, undefined)).session,
  resolveSessionPath,
  invalidateSessionList: invalidateSessionListCache,
  isBuiltInSubagentsEnabled,
});

export function getSubagentRun(sessionId: string) {
  return SUBAGENT_CONTROLLER.get(sessionId);
}

export function steerSubagent(sessionId: string, message: string) {
  return SUBAGENT_CONTROLLER.steer(sessionId, message);
}

export function abortSubagent(sessionId: string) {
  return SUBAGENT_CONTROLLER.abort(sessionId);
}

function getLocks(): Map<string, Promise<{ session: AgentSessionWrapper; realSessionId: string }>> {
  if (!globalThis.__piStartLocks) globalThis.__piStartLocks = new Map();
  return globalThis.__piStartLocks;
}

const CLOSING_SESSION_WAIT_MARGIN_MS = 1_000;
const closingSessionWaits = new WeakMap<AgentSessionWrapper, { done: boolean; promise: Promise<void> }>();

/**
 * The wait for a wrapper of `sessionId` that is shutting down, or null when there is none
 * left to wait for. Until it is disposed the closing wrapper still owns the session: an
 * extension's session_shutdown may append to the file, which a replacement opened earlier
 * would branch away from, and dispose() releases provider resources (a Codex websocket) by
 * session id, which the replacement shares. The wait is bounded so a shutdown stuck in
 * extension binding cannot keep the session from starting again. One wait per closing
 * wrapper: its bound runs from the first caller and later callers share it, so a
 * shutdown still binding extensions can be overtaken.
 */
function closingRpcSessionWait(sessionId: string): Promise<void> | null {
  const closing = getRegistry().get(sessionId);
  const handoff = getSessionOwnerDeliveryHandoffs().get(sessionId);
  if (!closing || closing.isAlive()) return handoff ?? null;
  // A wrapper retained across hot reload may predate the receipt fence. Keep
  // its established lifecycle path; only wrappers with the native fence can
  // extend replacement waiting through receipt commits.
  if (typeof closing.waitUntilDisposed !== "function") return handoff ?? null;
  let wait = closingSessionWaits.get(closing);
  if (!wait) {
    const entry = { done: false, promise: Promise.resolve() };
    entry.promise = closing.waitUntilDisposed(SESSION_SHUTDOWN_DEADLINE_MS + CLOSING_SESSION_WAIT_MARGIN_MS)
      .then((disposed) => {
        if (!disposed) {
          console.warn(`[pi-web] session ${sessionId} is still shutting down; sealing receipts before replacement`);
          closing.sealDeliveryCommits?.();
        }
        return closing.waitForDeliveryCommits?.();
      })
      .then(() => getSessionOwnerDeliveryHandoffs().get(sessionId))
      .finally(() => { entry.done = true; });
    closingSessionWaits.set(closing, entry);
    wait = entry;
  }
  return wait.done ? null : wait.promise;
}

function normalizeRpcCwd(cwd: string): string {
  const resolvedCwd = resolve(cwd);
  try {
    return realpathSync(resolvedCwd);
  } catch {
    return resolvedCwd;
  }
}

function getStartingSessionCwds(): Map<string, number> {
  if (!globalThis.__piStartingSessionCwds) globalThis.__piStartingSessionCwds = new Map();
  return globalThis.__piStartingSessionCwds;
}

function trackStartingSession(cwd: string): () => void {
  const startingCwds = getStartingSessionCwds();
  const key = normalizeRpcCwd(cwd);
  startingCwds.set(key, (startingCwds.get(key) ?? 0) + 1);
  return () => {
    const remaining = (startingCwds.get(key) ?? 1) - 1;
    if (remaining > 0) startingCwds.set(key, remaining);
    else startingCwds.delete(key);
  };
}

/** Applies updated global steeringMode & followUpMode to live sessions. */
export async function applyQueueModesToLiveSessions(): Promise<void> {
  await Promise.all(Array.from(getRegistry().values(), async (wrapper) => {
    if (!wrapper.isAlive()) return;
    const { settingsManager, agent } = wrapper.inner;
    try {
      await settingsManager.reload();
      agent.steeringMode = settingsManager.getSteeringMode();
      agent.followUpMode = settingsManager.getFollowUpMode();
    } catch {
      // Unreadable settings keep this session's current modes until reload.
    }
  }));
}

export function getRpcSession(sessionId: string): AgentSessionWrapper | undefined {
  return getRegistry().get(sessionId);
}

export interface SetRpcSessionToolsResult {
  session: AgentSessionWrapper;
  sessionId: string;
  recreated: boolean;
}

/**
 * Persist a normal session's tool selection and rebuild when resource policy changes.
 * An undefined requestedToolNames returns the session to pi's configured defaults:
 * the pin is retracted and the session is rebuilt, because the loadout that
 * settings.json defaultTools resolves to is only known once pi builds the session.
 */
export async function setRpcSessionTools(
  sessionId: string,
  sessionFile: string | undefined,
  requestedToolNames: unknown,
): Promise<SetRpcSessionToolsResult> {
  const toolNames = requestedToolNames === undefined
    ? undefined
    : validateSessionToolSelection(requestedToolNames);
  const existing = getRpcSession(sessionId);

  if (!existing?.isAlive()) {
    if (!sessionFile) throw new Error("Session not found");
    // A wrapper still closing, or a start already under way, owns the file: wait for it and
    // apply the selection to whatever it left, or a start that opened the file first would
    // come up without the selection while this call reported success.
    const pending = closingRpcSessionWait(sessionId) ?? getLocks().get(sessionId);
    if (pending) {
      await pending.catch(() => undefined);
      return setRpcSessionTools(sessionId, sessionFile, requestedToolNames);
    }
    const manager = SessionManager.open(sessionFile, undefined);
    if (readSubagentSessionResources(manager.getEntries() as unknown as SessionEntry[])) {
      throw new Error("Subagent tool selection is fixed by its profile");
    }
    if (toolNames === undefined) appendClearedSessionToolSelection(manager);
    else appendSessionToolSelection(manager, toolNames);
    invalidateSessionListCache();
    const started = await startRpcSession(sessionId, sessionFile, undefined);
    return { session: started.session, sessionId: started.realSessionId, recreated: false };
  }

  if (existing.isRunning()) throw new Error("Cannot change tools while the session is running");
  if (readSubagentSessionResources(existing.inner.sessionManager.getEntries() as unknown as SessionEntry[])) {
    throw new Error("Subagent tool selection is fixed by its profile");
  }

  const hasCurrentResourcePolicy = typeof existing.isChatOnly === "function"
    && typeof existing.setActiveToolSelection === "function";
  const crossesChatOnlyBoundary = toolNames === undefined
    || !hasCurrentResourcePolicy
    || existing.isChatOnly() !== (toolNames.length === 0);
  if (toolNames === undefined) appendClearedSessionToolSelection(existing.inner.sessionManager);
  else appendSessionToolSelection(existing.inner.sessionManager, toolNames);
  invalidateSessionListCache();

  if (toolNames !== undefined && !crossesChatOnlyBoundary) {
    existing.setActiveToolSelection(toolNames);
    return { session: existing, sessionId, recreated: false };
  }

  const persistedFile = existing.sessionFile && existsSync(existing.sessionFile)
    ? existing.sessionFile
    : undefined;
  const sessionCwd = existing.cwd;
  const model = existing.inner.model;
  const currentThinkingLevel = existing.inner.agent.state?.thinkingLevel;
  await existing.shutdown();

  if (persistedFile) {
    const started = await startRpcSession(sessionId, persistedFile, undefined);
    return { session: started.session, sessionId: started.realSessionId, recreated: true };
  }

  const started = await startRpcSession(`__recreate__${randomUUID()}`, "", sessionCwd, {
    ...(toolNames !== undefined ? { toolNames } : {}),
    ...(model ? { initialModel: { provider: model.provider, modelId: model.id } } : {}),
    allowInitialModelFallback: true,
    ...(currentThinkingLevel && THINKING_LEVEL_NAMES.has(currentThinkingLevel as ThinkingLevel)
      ? { thinkingLevel: currentThinkingLevel as ThinkingLevel }
      : {}),
  });
  return { session: started.session, sessionId: started.realSessionId, recreated: true };
}

function runtimeMessageText(entry: SessionMessageEntry): string {
  if (entry.message.role === "bashExecution") return "";
  const content = entry.message.content;
  if (typeof content === "string") return content;
  return content
    .map((block) => block.type === "text" ? block.text : "")
    .filter(Boolean)
    .join(" ");
}

function runtimeMessageActivityMs(entry: SessionMessageEntry): number | undefined {
  if (entry.message.role !== "user" && entry.message.role !== "assistant") return undefined;
  if (typeof entry.message.timestamp === "number") return entry.message.timestamp;
  const timestamp = new Date(entry.timestamp).getTime();
  return Number.isNaN(timestamp) ? undefined : timestamp;
}

/**
 * Return live sessions that should be visible in the session list. Pi delays
 * the first JSONL flush until an assistant message exists, so an accepted new
 * prompt must temporarily be described from its in-memory SessionManager.
 */
export function getRpcSessionInfos(options: { includeTransient?: boolean } = {}): SessionInfo[] {
  const sessions: SessionInfo[] = [];
  for (const session of getRegistry().values()) {
    if (typeof session.isAlive !== "function" || !session.isAlive()) continue;

    const manager = session.inner?.sessionManager;
    if (!manager) continue;
    const header = manager.getHeader();
    const entries = manager.getEntries() as unknown as Array<
      { type: string; timestamp: string } | SessionMessageEntry
    >;
    const messages = entries.filter((entry): entry is SessionMessageEntry => entry.type === "message");
    const firstUserMessage = messages.find((entry) => entry.message.role === "user");
    const sessionFile = manager.getSessionFile() ?? session.sessionFile;
    const persisted = Boolean(sessionFile && existsSync(sessionFile));
    const subagent = readSubagentRun(entries as unknown as SessionEntry[], header?.id ?? session.sessionId, sessionFile ?? "");

    // An ensure_session call creates an idle, empty runtime while the composer
    // loads commands. Do not leak it into history before a prompt is accepted.
    if (!persisted && !options.includeTransient && (!session.isRunning() || !firstUserMessage)) continue;

    const created = header?.timestamp
      ?? entries[0]?.timestamp
      ?? new Date().toISOString();
    const headerTimestamp = new Date(created).getTime();
    let lastActivityMs = Number.isNaN(headerTimestamp) ? Date.now() : headerTimestamp;
    for (const message of messages) {
      const activityMs = runtimeMessageActivityMs(message);
      if (activityMs !== undefined) lastActivityMs = Math.max(lastActivityMs, activityMs);
    }

    sessions.push({
      path: sessionFile ?? "",
      id: header?.id ?? session.sessionId,
      cwd: header?.cwd ?? session.cwd,
      name: manager.getSessionName(),
      created,
      modified: new Date(lastActivityMs).toISOString(),
      messageCount: messages.length,
      firstMessage: firstUserMessage ? runtimeMessageText(firstUserMessage) || "(no messages)" : "(no messages)",
      ...(subagent ? {
        parentSessionId: subagent.parentSessionId,
        relation: {
          kind: "subagent" as const,
          parentSessionId: subagent.parentSessionId,
          profile: subagent.profile,
          description: subagent.description,
          status: session.isRunning() ? "running" as const : subagent.status,
        },
      } : {}),
      transient: !persisted,
    });
  }
  return sessions;
}

export function hasBusyRpcSessionForCwd(cwd: string): boolean {
  const targetCwd = normalizeRpcCwd(cwd);
  if (getStartingSessionCwds().has(targetCwd)) return true;
  return Array.from(getRegistry().values()).some(
    (session) => normalizeRpcCwd(session.cwd) === targetCwd && session.isRunning(),
  );
}

export async function destroyRpcSessionsForCwd(cwd: string): Promise<number> {
  const targetCwd = normalizeRpcCwd(cwd);
  const sessions = Array.from(getRegistry().values()).filter(
    (session) => normalizeRpcCwd(session.cwd) === targetCwd,
  );
  await Promise.all(sessions.map((session) => session.shutdown()));
  return sessions.length;
}

function getProjectStatusLedger(): ProjectStatusLedger {
  return globalThis.__piProjectStatusLedger ??= new ProjectStatusLedger();
}
export function forgetRpcProjectStatus(sessionId: string): void {
  try {
    cancelCollaborationWakeups(sessionId);
    cancelOdooLanWakeups(sessionId);
    cancelUsageLimitRecovery(sessionId, "session_forgotten");
    forgetIdleCompactionSession(sessionId);
  } catch {}
  getProjectStatusLedger().forget(sessionId);
}
export function getRpcProjectStatusSnapshot() {
  const runningIds = getRunningRpcSessionIds();
  const completionReview = getPiCompletionReviewSnapshot(getProjectStatusLedger().knownRunning(runningIds));
  const status = getProjectStatusLedger().snapshot(runningIds, [...getRegistry().values()]
    .filter(session => session.isAlive())
    .map(session => ({ sessionId: session.sessionId, pendingRequests: session.getPendingProjectRequests() })), completionReview);
  return { ...status, completionReview };
}

export async function markPiCompletionsViewed(sessionId: string, runIds: string[]) {
  return markPiReviewRunIdsViewed(sessionId, runIds);
}

let lastKnownWaitingSessions: Record<string, OdooWaitingSessionInfo> = {};

export async function getRpcWaitingSessionsSnapshot(): Promise<{
  sessions: Record<string, OdooWaitingSessionInfo>;
  authorityAvailable: boolean;
}> {
  if (maintenanceHold()) return { sessions: lastKnownWaitingSessions, authorityAvailable: false };
  try {
    const client = await resolveOdooLanClient();
    if (client && client.isConfigured()) {
      let snapshot = client.getCachedSnapshot();
      if (!snapshot) {
        try {
          snapshot = await Promise.race([
            client.status(),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error("Timeout")), 1500),
            ),
          ]);
        } catch {}
      }
      if (snapshot && !snapshot.resources.some(resource=>resource.status==='unknown')) {
        const projected = projectOdooWaitingSessions(snapshot, client.instanceId);
        lastKnownWaitingSessions = projected;
        return {
          sessions: projected,
          authorityAvailable: true,
        };
      }
      // 权威断线或快照未就绪：保留已知等待映射，标记 authorityAvailable: false，绝不清空成空闲
      return {
        sessions: lastKnownWaitingSessions,
        authorityAvailable: false,
      };
    }
  } catch {
    // 捕获配置或网络异常，返回已知等待并标记不可用，绝不拖垮 native running 状态
    return {
      sessions: lastKnownWaitingSessions,
      authorityAvailable: false,
    };
  }
  return {
    sessions: {},
    authorityAvailable: true,
  };
}

export function getRunningRpcSessionIds(): string[] {
  const ids = new Set<string>();
  for (const [sessionId, session] of getRegistry()) {
    if (session.isRunning()) ids.add(session.sessionId || sessionId);
  }
  return [...ids];
}

export function getCompletionNotificationSuppressedRpcSessionIds(): string[] {
  const ids = new Set<string>();
  for (const [sessionId, session] of getRegistry()) {
    if (session.isRunning() && session.hasSuppressedCompletionNotifications()) {
      ids.add(session.sessionId || sessionId);
    }
  }
  return [...ids];
}

/**
 * Get or create an AgentSession for the given session.
 * For new sessions (sessionFile === ""), pi generates its own id.
 * New sessions resolve enabledModels before construction so the initial model,
 * thinking pin, and SDK scopedModels share one settings snapshot.
 * Pass options.toolNames to pre-configure active tools (empty = all disabled).
 */
export async function startRpcSession(
  sessionId: string,
  sessionFile: string,
  cwd: string | undefined,
  options: RpcSessionStartOptions = {},
): Promise<{ session: AgentSessionWrapper; realSessionId: string }> {
  const { initialModel, allowInitialModelFallback, thinkingLevel, newSessionId } = options;
  if (newSessionId !== undefined && (sessionFile || sessionId !== newSessionId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(newSessionId))) {
    throw new Error("Invalid reserved worker session identity");
  }
  const requestedToolNames = options.toolNames === undefined
    ? undefined
    : validateSessionToolSelection(options.toolNames);
  const registry = getRegistry();
  const locks = getLocks();

  const existing = registry.get(sessionId);
  if (existing?.isAlive()) {
    if (newSessionId) throw new Error("Reserved worker identity is already active");
    return { session: existing, realSessionId: sessionId };
  }

  const inflight = locks.get(sessionId);
  if (inflight) {
    if (newSessionId) throw new Error("Reserved worker identity is already starting");
    return inflight;
  }

  const closingWait = closingRpcSessionWait(sessionId);
  if (closingWait) {
    // Concurrent starts share this lock, then the one start that follows it.
    const waiting: Promise<{ session: AgentSessionWrapper; realSessionId: string }> = closingWait.then(() => {
      if (locks.get(sessionId) === waiting) locks.delete(sessionId);
      return startRpcSession(sessionId, sessionFile, cwd, options);
    });
    locks.set(sessionId, waiting);
    return waiting;
  }

  let sessionManager: SessionManager;
  if (sessionFile) {
    sessionManager = SessionManager.open(sessionFile, undefined);
  } else {
    if (!cwd) throw new Error("cwd is required for a new session");
    sessionManager = SessionManager.create(cwd, undefined, newSessionId ? { id: newSessionId } : undefined);
  }
  const sessionCwd = sessionManager.getCwd();
  const subagentResources = sessionFile
    ? readSubagentSessionResources(
        sessionManager.getEntries() as unknown as SessionEntry[],
      )
    : null;
  const persistedToolNames = subagentResources
    ? undefined
    : readSessionToolSelection(sessionManager.getEntries() as unknown as SessionEntry[]);
  const selectedToolNames = subagentResources?.tools ?? persistedToolNames ?? requestedToolNames;
  if (!subagentResources && persistedToolNames === undefined && requestedToolNames !== undefined) {
    appendSessionToolSelection(sessionManager, requestedToolNames);
  }
  const subagentLoadsResources = Boolean(
    subagentResources?.loadExtensions || subagentResources?.loadSkills,
  );
  const chatOnly = selectedToolNames?.length === 0 && !subagentLoadsResources;
  const finishStartingSession = trackStartingSession(sessionCwd);
  const starting = (async () => {
    // Some extensions access the SDK's global theme even outside the terminal UI.
    if (!chatOnly) initTheme();
    const agentDir = getAgentDir();

    // Determine which tools to pass based on requested toolNames.
    // Since v0.68.0, session creation expects string[] tool names instead of Tool[] instances.
    let toolsOption: string[] | undefined = subagentResources?.tools;
    if (!subagentResources && selectedToolNames !== undefined) {
      // toolNames === [] -> "all off" (an empty allow-list disables every tool).
      // Otherwise DO NOT pass a builtin-only allow-list: passing CODING_TOOL_NAMES
      // set allowedToolNames to coding builtins only, which filtered every
      // extension/package-provided tool (e.g. subagents, web access) out of the
      // tool registry — so they were unavailable in Agent Web Plus sessions even though the
      // `pi` CLI keeps them. Leaving the allow-list unset lets the SDK register all
      // tools (and activate extension tools); we narrow the ACTIVE set below.
      toolsOption = selectedToolNames.length === 0 ? [] : undefined;
    }

    // Build services first so extension-registered providers are available
    // before the SDK restores the saved model from the session file.
    // Gate untrusted project extensions so opening a repository does not run
    // its .pi/extensions code automatically (see lib/project-trust.ts, #236).
    const trustReloadOptions = subagentResources
      ? subagentLoadsResources
        ? projectTrustReloadOptions(sessionCwd, agentDir)
        : undefined
      : chatOnly
        ? undefined
        : projectTrustReloadOptions(sessionCwd, agentDir);
    const settingsManager = SettingsManager.create(sessionCwd, agentDir);
    // Chat-only sessions and subagents that replace Pi's prompt send an exact
    // system prompt. The prompt is resolved at prompt time through this inline
    // extension: it may read the session's context files, which exist only
    // after the session is created, so the getter is filled in below.
    const exactSystemPromptRef: { current?: () => string } = {};
    const exactSystemPromptExtension = createExactSystemPromptExtension(() => exactSystemPromptRef.current?.());
    const usesExactSystemPrompt = chatOnly || subagentResources?.exactSystemPrompt !== undefined;
    // codemode, tool-search, and mcp, as the pi CLI loads them, and the host that decides
    // which MCP servers the session connects (ADR 0006).
    const builtins = subagentResources || chatOnly
      ? undefined
      : await createPiWebBuiltinExtensions({ agentDir });
    const services = await createAgentSessionServices({
      cwd: sessionCwd,
      agentDir,
      settingsManager,
      resourceLoaderOptions: subagentResources
        ? {
            noExtensions: !subagentResources.loadExtensions,
            noSkills: !subagentResources.loadSkills,
            noPromptTemplates: true,
            noThemes: true,
            noContextFiles: true,
            ...(chatOnly
              ? {
                  systemPrompt: " ",
                  systemPromptOverride: () => undefined,
                }
              : {}),
            appendSystemPrompt: subagentResources.appendSystemPrompt,
            extensionFactories: [
              ...(!chatOnly
                ? [
                    createProjectCommandBashExtension({
                      cwd: sessionCwd,
                      settings: settingsManager,
                    }),
                    ...(process.platform === "win32"
                      ? [
                          createProjectCommandPowerShellExtension({
                            cwd: sessionCwd,
                            settings: settingsManager,
                          }),
                        ]
                      : []),
                  ]
                : []),
              ...(usesExactSystemPrompt ? [exactSystemPromptExtension] : []),
            ],
            ...(!chatOnly ? { extensionsOverride: (base) => preferUserShellExtensions(base) } : {}),
          }
        : chatOnly
          ? { ...CHAT_ONLY_RESOURCE_LOADER_OPTIONS, extensionFactories: [exactSystemPromptExtension] }
        : {
            extensionFactories: [
              ...windowsComposerFactory(),
              ...linuxComposerFactory(),
              createProgressCommentaryExtension(),
              createLearningRecallExtension(sessionCwd),
              ...(builtins?.extensions ?? []),
              createReadOnlyMcpPolicyExtension(),
              createToolSafetyPolicyExtension(),
              createCollaborationExtension({ agentDir }),
              createWorkgroupReportExtension({ agentDir }),
              createWorkgroupDispatchExtension({ agentDir }),
              createOdooLanExtension({ agentDir }),
              createProjectCommandBashExtension({
                cwd: sessionCwd,
                settings: settingsManager,
              }),
              ...(process.platform === "win32"
                ? [
                    createProjectCommandPowerShellExtension({
                      cwd: sessionCwd,
                      settings: settingsManager,
                    }),
                  ]
                : []),
              createSubagentExtension(
                SUBAGENT_CONTROLLER.extensionRuntime,
                () => listSubagentProfiles(sessionCwd),
                isBuiltInSubagentsEnabled,
              ),
            ],
            extensionsOverride: (base) => preferLinuxComposerRuntime(preferWindowsComposerRuntime(preferUserShellExtensions(preferPiWebSubagentExtension(base)), agentDir), agentDir),
          },
      ...(trustReloadOptions ? { resourceLoaderReloadOptions: trustReloadOptions } : {}),
    });
    try {
      const startupIssues = collectStartupIssues({
        diagnostics: services.diagnostics,
        modelsJsonError: services.modelRuntime.getError(),
        extensions: services.resourceLoader?.getExtensions?.(),
      });
      for (const issue of limitStartupNotices(startupIssues)) {
        console.warn(`[pi-web] startup ${issue.type}: ${issue.message}`);
      }
    } catch { /* Startup issue logging must never block session startup. */ }
    void rememberProviderModels(services.modelRuntime).catch(() => {});
    const scope = await resolveVisibleModels(
      services.modelRuntime,
      services.settingsManager.getEnabledModels(),
    );
    const effectiveInitialModel = initialModel && (
      !allowInitialModelFallback
      || scope.visible.some((model) => model.provider === initialModel.provider && model.id === initialModel.modelId)
    )
      ? initialModel
      : undefined;
    const defaultProvider = services.settingsManager.getDefaultProvider();
    const defaultModelId = services.settingsManager.getDefaultModel();
    const branch = sessionManager.getBranch();
    // System messages carry the prompt and tool loadout, not a conversation.
    const hasExistingMessages = branch.some((entry) => entry.type === "message" && entry.message.role !== "system");
    const savedModel = hasExistingMessages
      ? getLatestModelChange(branch as unknown as SessionEntry[])
      : null;
    const restoredModel = savedModel
      ? services.modelRuntime.getModel(savedModel.provider, savedModel.modelId)
      : undefined;
    const initial = hasExistingMessages ? null : selectInitialModelScope(scope, {
        ...(effectiveInitialModel ? { requestedModel: effectiveInitialModel } : {}),
        ...(defaultProvider && defaultModelId
          ? { defaultModel: { provider: defaultProvider, modelId: defaultModelId } }
          : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
      });
    const startupModel = restoredModel && services.modelRuntime.hasConfiguredAuth(restoredModel.provider)
      ? restoredModel
      : initial?.model;
    const { session: inner } = await createAgentSessionFromServices({
      services,
      sessionManager,
      ...(startupModel ? { model: startupModel } : {}),
      ...(initial?.thinkingLevel ? { thinkingLevel: initial.thinkingLevel } : {}),
      ...(scope.scopedModels.length > 0 ? { scopedModels: [...scope.scopedModels] } : {}),
      ...(toolsOption !== undefined ? { tools: toolsOption } : {}),
      ...(subagentResources ? { excludeTools: [...SUBAGENT_CONTROL_TOOL_NAMES] } : {}),
    });

    const persistedPreferences = await persistExplicitStartupPreferences(
      services.settingsManager,
      {
        ...(effectiveInitialModel ? { model: effectiveInitialModel } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
      },
      {
        ...(inner.model
          ? { model: { provider: inner.model.provider, modelId: inner.model.id } }
          : {}),
        thinkingLevel: inner.thinkingLevel,
        supportsThinking: inner.supportsThinking(),
      },
    );
    if (persistedPreferences.modelDefaultChanged) invalidateModelsCache();

    // If specific tool names were requested (non-empty), set the active tools to the
    // requested builtin coding tools PLUS all extension/package tools, so installed
    // extensions stay usable in Agent Web Plus just like in the `pi` CLI.
    if (!subagentResources && !chatOnly) {
      const initialToolNames = inner.getActiveToolNames();
      inner.setActiveToolsByName(
        resolveActiveToolNames(inner, selectedToolNames ?? initialToolNames, initialToolNames),
      );
    }

    const exactSystemPrompt = subagentResources?.exactSystemPrompt !== undefined
      ? () => subagentResources.exactSystemPrompt!
      : chatOnly
        ? subagentResources
          ? () => subagentResources.appendSystemPrompt[0] ?? ""
          : () => contextFilesSystemPrompt(inner.resourceLoader.getAgentsFiles().agentsFiles)
        : undefined;
    exactSystemPromptRef.current = exactSystemPrompt;
    const wrapper = new AgentSessionWrapper(inner, {
      exactSystemPrompt,
      chatOnly,
      onAgentRunComplete: (completedSessionId) => {
        void notifySessionComplete(completedSessionId).catch((error) => {
          console.error("[pi-web] failed to send completion push:", error instanceof Error ? error.message : error);
        });
      },
      suppressCompletionNotifications: Boolean(subagentResources),
      ...(builtins?.mcpHost ? { mcpHost: builtins.mcpHost } : {}),
    });
    const realSessionId = inner.sessionId as string;
    recordStartRegisteredId(sessionId, realSessionId);
    registerRpcWrapper(wrapper);
    try {
      if (!subagentResources && !realSessionId.startsWith("__recreate__")) {
        await wrapper.reconcileDurableStateOnStartup().catch(() => {});
        if (!wrapper.isRunning()) {
          const interrupted = getDurableRunJournal().detectInterruptedRuns({ sessionId: realSessionId })[0];
          if (interrupted?.canAutoContinue) {
            const resumed = getDurableRunJournal().consumeContinuation(realSessionId);
            if (resumed.ok) {
              void wrapper.send({ type: "prompt", message: resumed.continuePrompt, internalAutoResume: true }).catch(() => {});
            }
          }
        }
      }
    } catch { /* Durable interrupted-run check must never block session startup. */ }

    return { session: wrapper, realSessionId };
  })().finally(() => {
    forgetStartRegisteredId(sessionId);
    locks.delete(sessionId);
    finishStartingSession();
  });

  locks.set(sessionId, starting);
  return starting;
}

export interface RpcSessionDebugEntry {
  snapshot: DebugWrapperSnapshot;
  sessionFile: string | null;
  readMcp(): DebugMcpHost | null;
}

type MaybeStaleWrapper = Partial<Pick<AgentSessionWrapper, "isAlive" | "isRunning" | "getDebugSnapshot" | "getMcpDebugSnapshot">>;

function staleWrapperSnapshot(sessionId: string, wrapper: MaybeStaleWrapper): DebugWrapperSnapshot {
  let alive = false;
  let running = false;
  try { alive = typeof wrapper.isAlive === "function" && wrapper.isAlive() === true; } catch { /* closing */ }
  try { running = typeof wrapper.isRunning === "function" && wrapper.isRunning() === true; } catch { /* idle */ }
  return {
    sessionId,
    state: alive ? "alive" : "closing",
    stale: true,
    subagent: false,
    chatOnly: false,
    createdAt: null,
    startedAt: null,
    closingAt: null,
    extensions: "none",
    run: {
      running,
      streaming: false,
      promptRunning: false,
      pendingPrompts: 0,
      bashRunning: false,
      compacting: false,
      retrying: false,
      queuedMessages: 0,
      waitingForMcp: false,
      runningTools: 0,
      mutatingCommands: 0,
      replacement: null,
    },
    idle: { timeoutMs: SESSION_IDLE_TIMEOUT_MS, nextCheckAt: null, lastResetAt: null, forcedByStop: false },
    awaitingInput: false,
    pendingUiRequests: 0,
    customUis: 0,
    eventListeners: 0,
    lastEvent: null,
    lastCommand: null,
  };
}

export function getRpcSessionDebugSnapshots(): RpcSessionDebugEntry[] {
  const registry = globalThis.__piSessions;
  if (!(registry instanceof Map)) return [];
  const entries: RpcSessionDebugEntry[] = [];
  for (const [key, session] of registry) {
    const wrapper = session as MaybeStaleWrapper & { readonly sessionFile?: unknown };
    let snapshot: DebugWrapperSnapshot;
    try {
      snapshot = typeof wrapper.getDebugSnapshot === "function"
        ? wrapper.getDebugSnapshot()
        : staleWrapperSnapshot(key, wrapper);
    } catch {
      snapshot = staleWrapperSnapshot(key, wrapper);
    }
    if (!snapshot.sessionId) snapshot = { ...snapshot, sessionId: key };
    let sessionFile: string | null = null;
    try { sessionFile = typeof wrapper.sessionFile === "string" && wrapper.sessionFile ? wrapper.sessionFile : null; } catch { /* ignore */ }
    entries.push({
      snapshot,
      sessionFile,
      readMcp: () => typeof wrapper.getMcpDebugSnapshot === "function" ? wrapper.getMcpDebugSnapshot() : null,
    });
  }
  return entries;
}

export function getRpcSessionLifecycle(sessionId: string): DebugSessionLifecycle | null {
  const lifecycle = readSessionLifecycles()?.get(sessionId);
  if (!lifecycle || typeof lifecycle.starts !== "number") return null;
  return {
    starts: lifecycle.starts,
    firstStartedAt: lifecycle.firstStartedAt,
    lastStartedAt: lifecycle.lastStartedAt,
    lastClosedAt: lifecycle.lastClosedAt ?? null,
  };
}

export function getRpcStartingSessionIds(): string[] {
  const locks = globalThis.__piStartLocks;
  if (!(locks instanceof Map)) return [];
  const sessions = globalThis.__piSessions;
  const registered = globalThis.__piStartRegisteredIds;
  const ids: string[] = [];
  for (const key of locks.keys()) {
    const registeredId = registered instanceof Map ? registered.get(key) : undefined;
    const id = typeof registeredId === "string" && registeredId ? registeredId : key;
    const wrapper = sessions instanceof Map ? sessions.get(id) as MaybeStaleWrapper | undefined : undefined;
    let alive = false;
    try { alive = typeof wrapper?.isAlive === "function" && wrapper.isAlive() === true; } catch { /* starting */ }
    if (!alive) ids.push(key);
  }
  return ids;
}

/** Local in-memory metadata only. Never queries authority, resumes tasks or asserts idleness. */
export function getLocalMemoryMaintenanceSnapshot() {
 return localMemoryActivitySummary([...getRegistry().values()].map(session=>({
  running:session.isRunning(), alive:session.isAlive(), pending:session.getPendingProjectRequests().length
 })));
}
