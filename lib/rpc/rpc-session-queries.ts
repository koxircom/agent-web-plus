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
import { executeSwarmSlashCommand, isSwarmCommandText } from "../swarm-command";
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
import { reconcileSubagentStatus } from "../subagent-session-snapshot";
import { readSwarmWorkerMeta, swarmWorkerRelation } from "../swarm-worker-meta";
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
import { cancelUsageLimitRecovery, recordUsageLimitFailure, recordUsageLimitRunSucceeded } from "../usage-limit-recovery";
import { cancelIdleCompactionSession, forgetIdleCompactionSession, noteIdleCompactionActivity, type IdleCompactionSessionHandle } from "../idle-compaction";

import {
  SESSION_IDLE_TIMEOUT_MS,
} from "./rpc-types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RpcWrapperLike = any;

function getRegistry(): Map<string, RpcWrapperLike> {
  if (!(globalThis.__piSessions instanceof Map)) {
    globalThis.__piSessions = new Map();
  }
  return globalThis.__piSessions;
}

function readSessionLifecycles(): Map<string, DebugSessionLifecycle> | undefined {
  return globalThis.__piSessionLifecycles instanceof Map ? globalThis.__piSessionLifecycles : undefined;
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
    const firstUserMessageText = firstUserMessage ? runtimeMessageText(firstUserMessage) : "";
    const swarmWorker = subagent ? null : readSwarmWorkerMeta(entries as unknown as SessionEntry[], {
      firstUserMessage: firstUserMessageText,
      hasParentSession: Boolean(header?.parentSession),
    });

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
      ...(swarmWorker
        ? {
            ...(swarmWorker.parentSessionId ? { parentSessionId: swarmWorker.parentSessionId } : {}),
            relation: swarmWorkerRelation(swarmWorker),
          }
        : subagent ? {
        parentSessionId: subagent.parentSessionId,
        relation: {
          kind: "subagent" as const,
          parentSessionId: subagent.parentSessionId,
          profile: subagent.profile,
          description: subagent.description,
          status: session.isRunning() ? "running" as const : reconcileSubagentStatus(subagent.status, globalThis.__piSubagentRuns?.get(header?.id ?? session.sessionId)?.run?.status),
        },
      } : {}),
      transient: !persisted,
    });
  }
  return sessions;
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
  // runningSessionIds must come from the same sample as statusSnapshot;
  // re-sampling in the route can disagree on a run boundary and the client
  // rejects the whole snapshot as unavailable.
  return { ...status, completionReview, runningSessionIds: runningIds };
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
    const isFgRunning = typeof (session as { isForegroundRunning?: () => boolean }).isForegroundRunning === "function"
      ? (session as { isForegroundRunning: () => boolean }).isForegroundRunning()
      : session.isRunning();
    if (isFgRunning) ids.add(session.sessionId || sessionId);
  }
  return [...ids];
}

export function getCompletionNotificationSuppressedRpcSessionIds(): string[] {
  const ids = new Set<string>();
  for (const [sessionId, session] of getRegistry()) {
    const isFgRunning = typeof (session as { isForegroundRunning?: () => boolean }).isForegroundRunning === "function"
      ? (session as { isForegroundRunning: () => boolean }).isForegroundRunning()
      : session.isRunning();
    if (isFgRunning && session.hasSuppressedCompletionNotifications()) {
      ids.add(session.sessionId || sessionId);
    }
  }
  return [...ids];
}

export interface RpcSessionDebugEntry {
  snapshot: DebugWrapperSnapshot;
  sessionFile: string | null;
  readMcp(): DebugMcpHost | null;
}

type MaybeStaleWrapper = Partial<Pick<RpcWrapperLike, "isAlive" | "isRunning" | "getDebugSnapshot" | "getMcpDebugSnapshot">>;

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
