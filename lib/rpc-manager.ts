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
import { createThinkingLeakSanitizerExtension } from "./thinking-leak-sanitizer";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { createAgentSessionFromServices, createAgentSessionServices, createEventBus, getAgentDir, initTheme, SessionManager, SettingsManager, Theme } from "@earendil-works/pi-coding-agent";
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
import {
  persistExplicitStartupPreferences,
  shouldPersistGlobalStartupPreferences,
} from "./startup-preferences";
import { buildUserSessionPromptAppendix } from "./web-user-prompt-context";
import { isSkillAllowedByPermissions } from "./web-permissions";
import { resolveEffectiveUserPermissionsForUser, type ResolvedWebUser } from "./web-users";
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
import { rememberWebCards, resolveWebCards, WebPluginHost, type WebCard } from "./web-plugins";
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
import { withYieldingExtensionServices } from "./extension-cache-warmer";
import type { McpHost } from "./mcp-host";
import { mcpPromptPreparation, type McpCommandCandidate } from "./mcp-command";
import { createReadOnlyMcpPolicyExtension } from "./mcp-read-only-policy";
import { createToolSafetyPolicyExtension } from "./tool-safety-policy";
import { createMagicKeywordExtension } from "./magic-keywords";
import { createResilienceExtension } from "./resilience-extension";
import { createTtsrExtension } from "./ttsr-extension";
import { createHashlineEditExtension } from "./hashline-edit-extension";
import { createStagedEditExtension } from "./staged-edit-extension";
import { createVirtualUriExtension } from "./virtual-uri-extension";
import { createWatchdogExtension } from "./watchdog-extension";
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
} from "./rpc/rpc-types";
import { executeRpcCommand } from "./rpc/rpc-command-handler";
import { createRpcExtensionUi } from "./rpc/rpc-extension-ui";
import { AgentSessionWrapper } from "./rpc-manager/AgentSessionWrapper";
import {
  readSessionLifecycles,
  noteSessionStart,
  noteSessionClose,
  recordStartRegisteredId,
  forgetStartRegisteredId,
  getSessionOwnerDeliveryHandoffs,
  getProjectStatusLedger,
} from "./rpc-manager/session-lifecycle-state";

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
  if (wrapper.sessionFile) {
    cacheSessionPath(sessionId, wrapper.sessionFile);
    // A history read can refill the preview while async startup is in progress.
    invalidateSessionManagerCache(wrapper.sessionFile);
  }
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
          console.warn(`[agent-web] session ${sessionId} is still shutting down; sealing receipts before replacement`);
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

/**
 * The session's wrapper while it is alive, for reads that should come from its in-memory
 * `SessionManager` rather than the file. A closing wrapper is left out: its replacement may
 * already be reading the file.
 */
export function getLiveRpcSession(sessionId: string): AgentSessionWrapper | undefined {
  const rpc = getRpcSession(sessionId);
  return rpc?.isAlive() ? rpc : undefined;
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

export async function setRpcSessionTools(
  sessionId: string,
  sessionFile: string | undefined,
  requestedToolNames: unknown,
  options?: { webUser?: ResolvedWebUser | null },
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
      return setRpcSessionTools(sessionId, sessionFile, requestedToolNames, options);
    }
    const manager = SessionManager.open(sessionFile, undefined);
    if (readSubagentSessionResources(manager.getEntries() as unknown as SessionEntry[])) {
      throw new Error("Subagent tool selection is fixed by its profile");
    }
    if (toolNames === undefined) appendClearedSessionToolSelection(manager);
    else appendSessionToolSelection(manager, toolNames);
    invalidateSessionListCache();
    const started = await startRpcSession(sessionId, sessionFile, undefined, options?.webUser ? { webUser: options.webUser } : undefined);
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
    const started = await startRpcSession(sessionId, persistedFile, undefined, options?.webUser ? { webUser: options.webUser } : undefined);
    return { session: started.session, sessionId: started.realSessionId, recreated: true };
  }

  const started = await startRpcSession(`__recreate__${randomUUID()}`, "", sessionCwd, {
    ...(toolNames !== undefined ? { toolNames } : {}),
    ...(model ? { initialModel: { provider: model.provider, modelId: model.id } } : {}),
    allowInitialModelFallback: true,
    ...(currentThinkingLevel && THINKING_LEVEL_NAMES.has(currentThinkingLevel as ThinkingLevel)
      ? { thinkingLevel: currentThinkingLevel as ThinkingLevel }
      : {}),
    ...(options?.webUser ? { webUser: options.webUser } : {}),
  });
  return { session: started.session, sessionId: started.realSessionId, recreated: true };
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
  const { initialModel, allowInitialModelFallback, thinkingLevel, newSessionId, webUser } = options;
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
    // Release the read-only preview before parsing a separate writable copy.
    // Existing readers keep their snapshot until they finish.
    invalidateSessionManagerCache(sessionFile);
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
    const wrapperRef: { current?: AgentSessionWrapper } = {};
    const resolveWrapperSessionId = () => wrapperRef.current?.sessionId ?? sessionId;
    // codemode, tool-search, and mcp, as the pi CLI loads them, and the host that decides
    // which MCP servers the session connects (ADR 0006).
    const builtins = subagentResources || chatOnly
      ? undefined
      : await createPiWebBuiltinExtensions({ agentDir });
    const effectiveUserPerms = webUser ? resolveEffectiveUserPermissionsForUser(webUser) : null;
    const userPromptAppendix = !subagentResources && webUser && effectiveUserPerms
      ? buildUserSessionPromptAppendix(webUser, effectiveUserPerms, { agentDir })
      : "";
    const memberSkillsOverride =
      !subagentResources && webUser?.role === "member" && effectiveUserPerms && !effectiveUserPerms.allSkills
        ? ((base: { skills: Array<{ name: string } & Record<string, unknown>>; diagnostics: unknown[] }) => ({
            skills: base.skills.filter((skill) => isSkillAllowedByPermissions(skill.name, effectiveUserPerms)),
            diagnostics: base.diagnostics,
          }))
        : undefined;
    const eventBus = createEventBus();
    const webPlugins = new WebPluginHost(eventBus);
    const services = await withYieldingExtensionServices(
      sessionCwd,
      agentDir,
      { skip: chatOnly || Boolean(subagentResources && !subagentLoadsResources) },
      () => createAgentSessionServices({
      cwd: sessionCwd,
      agentDir,
      settingsManager,
      resourceLoaderOptions: subagentResources
        ? {
            eventBus,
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
              createThinkingLeakSanitizerExtension(),
            ],
            ...(!chatOnly ? { extensionsOverride: (base) => preferUserShellExtensions(base) } : {}),
          }
        : chatOnly
          ? { ...CHAT_ONLY_RESOURCE_LOADER_OPTIONS, eventBus, extensionFactories: [exactSystemPromptExtension, createThinkingLeakSanitizerExtension()] }
        : {
            eventBus,
            extensionFactories: [
              ...windowsComposerFactory(),
              ...linuxComposerFactory(),
              createProgressCommentaryExtension(),
              createThinkingLeakSanitizerExtension(),
              createLearningRecallExtension(sessionCwd),
              ...(builtins?.extensions ?? []),
              createReadOnlyMcpPolicyExtension(),
              createToolSafetyPolicyExtension(),
              createCollaborationExtension({ agentDir }),
              createWorkgroupReportExtension({ agentDir }),
              createWorkgroupDispatchExtension({ agentDir }),
              createOdooLanExtension({ agentDir }),
              createMagicKeywordExtension(resolveWrapperSessionId),
              createResilienceExtension({ agentDir, sessionId: resolveWrapperSessionId }),
              createTtsrExtension({
                agentDir,
                sessionId: resolveWrapperSessionId,
                onInterrupt: (payload) => wrapperRef.current?.handleTtsrInterrupt(payload),
              }),
              createHashlineEditExtension({ agentDir, cwd: sessionCwd }),
              createStagedEditExtension({
                agentDir,
                sessionId: resolveWrapperSessionId,
                cwd: sessionCwd,
                onStagedProposal: (proposal) => wrapperRef.current?.emitNoticeEvent({ type: "staged_edit_pending", proposal } as AgentEvent),
                onStagedResolved: (proposal) => wrapperRef.current?.emitNoticeEvent({ type: "staged_edit_resolved", id: proposal.id, proposal } as AgentEvent),
              }),
              createVirtualUriExtension({ agentDir, cwd: sessionCwd }),
              createWatchdogExtension({
                agentDir,
                sessionId: resolveWrapperSessionId,
                cwd: sessionCwd,
                onAdvice: (advice) => wrapperRef.current?.emitNoticeEvent({ type: "watchdog_advice", advice } as AgentEvent),
              }),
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
            ...(userPromptAppendix
              ? {
                  appendSystemPromptOverride: (base: string[]) =>
                    base.includes(userPromptAppendix) ? base : [...base, userPromptAppendix],
                }
              : {}),
            ...(memberSkillsOverride ? { skillsOverride: memberSkillsOverride as never } : {}),
            extensionsOverride: (base) => preferLinuxComposerRuntime(preferWindowsComposerRuntime(preferUserShellExtensions(preferPiWebSubagentExtension(base)), agentDir), agentDir),
          },
      ...(trustReloadOptions ? { resourceLoaderReloadOptions: trustReloadOptions } : {}),
    }),
    );
    try {
      const startupIssues = collectStartupIssues({
        diagnostics: services.diagnostics,
        modelsJsonError: services.modelRuntime.getError(),
        extensions: services.resourceLoader?.getExtensions?.(),
      });
      for (const issue of limitStartupNotices(startupIssues)) {
        console.warn(`[agent-web] startup ${issue.type}: ${issue.message}`);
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

    const allowGlobalSettingsPersist = shouldPersistGlobalStartupPreferences(webUser);
    if (allowGlobalSettingsPersist) {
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
    }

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
          : () => {
              const ctxPrompt = contextFilesSystemPrompt(inner.resourceLoader.getAgentsFiles().agentsFiles);
              return userPromptAppendix
                ? (ctxPrompt ? `${ctxPrompt}\n\n${userPromptAppendix}` : userPromptAppendix)
                : ctxPrompt;
            }
        : undefined;
    exactSystemPromptRef.current = exactSystemPrompt;
    const wrapper = new AgentSessionWrapper(inner, {
      webPlugins,
      rememberWebCards: !chatOnly && !subagentResources,
      exactSystemPrompt,
      chatOnly,
      onAgentRunComplete: (completedSessionId) => {
        void notifySessionComplete(completedSessionId).catch((error) => {
          console.error("[agent-web] failed to send completion push:", error instanceof Error ? error.message : error);
        });
      },
      suppressCompletionNotifications: Boolean(subagentResources),
      ...(builtins?.mcpHost ? { mcpHost: builtins.mcpHost } : {}),
      ...(webUser ? { webUser } : {}),
    });
    wrapperRef.current = wrapper;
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


export { AgentSessionWrapper };
export type RpcSession = AgentSessionWrapper;

export {
  CHECKPOINT_REWIND_CUSTOM_TYPE,
  MCP_WAIT_STOPPED_MESSAGE,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_SHUTDOWN_DEADLINE_MS,
  resolveSessionIdleTimeoutMs,
  resolveSessionShutdownDeadlineMs,
  resolveActiveToolNames,
  type AgentEvent,
  type RpcSessionStartOptions,
} from "./rpc/rpc-types";

export {
  getRpcSessionInfos,
  forgetRpcProjectStatus,
  getRpcProjectStatusSnapshot,
  markPiCompletionsViewed,
  getRpcWaitingSessionsSnapshot,
  getRunningRpcSessionIds,
  getCompletionNotificationSuppressedRpcSessionIds,
  getRpcSessionDebugSnapshots,
  getRpcSessionLifecycle,
  getRpcStartingSessionIds,
  getLocalMemoryMaintenanceSnapshot,
  type RpcSessionDebugEntry,
} from "./rpc/rpc-session-queries";

