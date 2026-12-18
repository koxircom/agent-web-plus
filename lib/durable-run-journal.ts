import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { writePrivateFileAtomicSync } from "./atomic-file.ts";
import { notifyDurableRunTerminal } from "./feishu-webhook-notifier.ts";

/**
 * Atomic cross-restart run journal & guarded continuation policy for AWP.
 *
 * Combines:
 * - T3 Code `RestartContinuation.ts` loop-breaker semantics (max 3 auto-continuations
 *   within a 5-minute sliding window, stop/cancel/awaiting-input fences, and explicit
 *   anti-duplicate-execution `CONTINUE_PROMPT` instructions).
 * - `@earendil-works/pi-durable` replay-safety semantics (distinguishing `safe` vs
 *   `unsafe` / side-effecting in-flight tools and unconditionally forbidding blind
 *   replay of tools with external side effects).
 */

export const DURABLE_RUN_JOURNAL_VERSION = 1 as const;
export const MAX_RESTART_CONTINUATION_CHAIN = 3;
export const CONTINUATION_LOOP_WINDOW_MS = 5 * 60 * 1_000;
const MAX_JOURNAL_RUNS = 200;
const MAX_SUBMISSION_OWNERSHIP = 500;
const MAX_PROMPT_SUMMARY_CHARS = 240;
const MAX_TOOL_SUMMARY_CHARS = 160;

export const BASE_CONTINUE_PROMPT =
  "Continue where you left off. Your previous turn was interrupted by a process restart, so a command or other action it started may already have completed or may still be running. Before you repeat any action with side effects (file writes, shell commands, git or network mutations, or external tool calls), confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.";

export type DurableRunMode = "durable" | "standard";
export type ToolReplaySafety = "safe" | "unsafe" | "unknown";

export type DurableRunStatus =
  | "active"
  | "completed"
  | "aborted"
  | "failed"
  | "interrupted"
  | "resumed"
  | "cancelled"
  | "dismissed"
  | "circuit_open";

export interface InFlightToolEntry {
  toolCallId: string;
  toolName: string;
  startedAt: number;
  replaySafety: ToolReplaySafety;
  summary?: string;
}

export interface DurableRunRecord {
  runId: string;
  sessionId: string;
  turnId: string | null;
  mode: DurableRunMode;
  status: DurableRunStatus;
  startedAt: number;
  updatedAt: number;
  completedAt?: number;
  stopReason?: string;
  promptSummary?: string;
  checkpointRef?: string;
  inFlightTools: InFlightToolEntry[];
  restartChainCount: number;
  restartWindowStartedAt: number | null;
  continuationTimestamps: number[];
  ownerInstanceId: string;
  awaitingUserInput?: boolean;
  userStopRequested?: boolean;
  lastContinuationId?: string;
  cancelReason?: string;
  cancelledAt?: number;
  dismissedAt?: number;
}

interface SessionRestartChain {
  restartChainCount: number;
  windowStartedAt: number | null;
  timestamps: number[];
  updatedAt: number;
}

export type SubmissionOwnershipBackend = "pi-durable-worker" | "journal-rpc";
export type SubmissionOwnershipState =
  | "pending_confirm"
  | "accepted"
  | "completed"
  | "failed"
  | "not_sent";

export interface SubmissionOwnershipRecord {
  requestId: string;
  sessionId: string;
  fingerprint: string;
  backend: SubmissionOwnershipBackend;
  state: SubmissionOwnershipState;
  conversationId?: number;
  submissionId?: number;
  createdAt: number;
  updatedAt: number;
}

export interface RecordSubmissionAttemptInput {
  requestId: string;
  sessionId: string;
  fingerprint: string;
  backend?: SubmissionOwnershipBackend;
  state?: SubmissionOwnershipState;
  conversationId?: number;
  submissionId?: number;
  now?: number;
}

export interface UpdateSubmissionOwnershipPatch {
  state?: SubmissionOwnershipState;
  backend?: SubmissionOwnershipBackend;
  conversationId?: number;
  submissionId?: number;
  now?: number;
}

interface PersistedDurableRunJournal {
  version: typeof DURABLE_RUN_JOURNAL_VERSION;
  updatedAt: number;
  runs: Record<string, DurableRunRecord>;
  sessionChains: Record<string, SessionRestartChain>;
  submissionOwnership: Record<string, SubmissionOwnershipRecord>;
}

export interface ContinuationSafetyReport {
  hasSideEffectTools: boolean;
  unsafeInFlightTools: InFlightToolEntry[];
  safeInFlightTools: InFlightToolEntry[];
  /** Blind replay of interrupted side-effect tools is unconditionally forbidden. */
  allowBlindToolReplay: false;
}

export type InterruptedRunAction =
  | "auto_continue"
  | "manual_review"
  | "circuit_open"
  | "blocked_user_stop"
  | "blocked_awaiting_input"
  | "cancelled"
  | "dismissed";

export interface InterruptedRunCandidate {
  record: DurableRunRecord;
  action: InterruptedRunAction;
  canAutoContinue: boolean;
  canManualResume: boolean;
  nextRestartChainCount: number;
  remainingAutoContinues: number;
  safety: ContinuationSafetyReport;
  continuePrompt: string;
  reason: string;
}

export interface DurableSessionStatus {
  sessionId: string;
  activeRun: DurableRunRecord | null;
  interrupted: InterruptedRunCandidate | null;
  latestRun: DurableRunRecord | null;
  recentContinuationCount: number;
  maxRestartChain: number;
  windowMs: number;
  circuitOpen: boolean;
}

export interface BeginDurableRunInput {
  runId: string;
  sessionId: string;
  turnId?: string | null;
  mode?: DurableRunMode;
  startedAt?: number;
  promptSummary?: string;
  checkpointRef?: string;
}

export interface RecordToolStartInput {
  toolCallId: string;
  toolName: string;
  replaySafety?: ToolReplaySafety;
  summary?: string;
  startedAt?: number;
  runId?: string;
}

export interface CompleteDurableRunOptions {
  runId?: string;
  stopReason?: string;
  checkpointRef?: string;
  completedAt?: number;
  sessionTitle?: string;
  /** True when the session still has queued follow-up/steering turns waiting; defers Feishu notice until drained. */
  deferNotification?: boolean;
}

export interface DetectInterruptedRunsOptions {
  sessionId?: string;
  now?: number;
  /** Include active runs owned by the current process instance (useful for diagnostics/tests). */
  includeCurrentInstance?: boolean;
  /** Include standard (non-durable) runs in interrupted detection (default: false; implied true when autoContinueStandardRuns is enabled). */
  includeStandardRuns?: boolean;
  /** Allow auto-continuing standard runs that have no unsafe in-flight tools (default: false). */
  autoContinueStandardRuns?: boolean;
  /** Require manual confirmation even in durable mode when unsafe tools were in flight (default: false). */
  requireManualReviewOnUnsafeTools?: boolean;
}

export interface ConsumeContinuationOptions {
  manual?: boolean;
  note?: string;
  now?: number;
  includeCurrentInstance?: boolean;
  includeStandardRuns?: boolean;
  autoContinueStandardRuns?: boolean;
  requireManualReviewOnUnsafeTools?: boolean;
}

export type ConsumeContinuationResult =
  | {
      ok: true;
      candidate: InterruptedRunCandidate;
      continuePrompt: string;
      continuationId: string;
      restartChainCount: number;
      record: DurableRunRecord;
    }
  | {
      ok: false;
      reason: string;
      candidate: InterruptedRunCandidate | null;
    };

export interface CancelOrDismissOptions {
  runId?: string;
  reason?: string;
  now?: number;
}

export interface DurableRunJournalOptions {
  journalFile?: string;
  instanceId?: string;
  maxRestartChain?: number;
  windowMs?: number;
  nowFn?: () => number;
  disableFeishuNotifications?: boolean;
}

export interface DurableRunJournal {
  readonly journalFile: string;
  readonly instanceId: string;
  beginRun(input: BeginDurableRunInput): DurableRunRecord;
  recordToolStart(sessionId: string, tool: RecordToolStartInput): DurableRunRecord | null;
  recordToolEnd(sessionId: string, toolCallId: string, options?: { runId?: string; now?: number }): DurableRunRecord | null;
  markAwaitingUserInput(sessionId: string, awaiting: boolean, options?: { runId?: string; now?: number }): DurableRunRecord | null;
  markUserStopRequested(sessionId: string, options?: CancelOrDismissOptions): DurableRunRecord | null;
  completeRun(sessionId: string, options?: CompleteDurableRunOptions): DurableRunRecord | null;
  detectInterruptedRuns(options?: DetectInterruptedRunsOptions): InterruptedRunCandidate[];
  inspectSession(sessionId: string, options?: Omit<DetectInterruptedRunsOptions, "sessionId">): DurableSessionStatus;
  consumeContinuation(sessionId: string, options?: ConsumeContinuationOptions): ConsumeContinuationResult;
  cancelRun(sessionId: string, options?: CancelOrDismissOptions): DurableRunRecord | null;
  dismissInterruptedRun(sessionId: string, options?: CancelOrDismissOptions): DurableRunRecord | null;
  listRuns(options?: { sessionId?: string; activeOnly?: boolean }): DurableRunRecord[];
  recordSubmissionAttempt(input: RecordSubmissionAttemptInput): SubmissionOwnershipRecord;
  getSubmissionOwnership(requestId: string): SubmissionOwnershipRecord | null;
  findPendingOwnershipByFingerprint(sessionId: string, fingerprint: string): SubmissionOwnershipRecord | null;
  updateSubmissionOwnership(requestId: string, patch: UpdateSubmissionOwnershipPatch): SubmissionOwnershipRecord | null;
}

const READ_ONLY_SAFE_TOOLS = new Set([
  "read",
  "read_file",
  "view",
  "view_file",
  "ls",
  "list",
  "list_dir",
  "find",
  "find_files",
  "glob",
  "grep",
  "grep_search",
  "rg",
  "search",
  "stat",
  "git_status",
  "git_diff",
  "git_log",
  "inspect",
]);

const SIDE_EFFECT_TOOL_RE =
  /(?:^|[_.:-])(?:bash|sh|shell|powershell|pwsh|exec|run|write|edit|patch|delete|remove|rm|mv|rename|mkdir|create|update|commit|push|merge|deploy|restart|kill|stop|send|post|put|upload|install|subagent|spawn|mcp)(?:$|[_.:-])/i;

function getAgentDirSafe(): string {
  return process.env.PI_CODING_AGENT_DIR
    || process.env.PI_AGENT_DIR
    || join(homedir(), ".pi", "agent");
}

function truncateText(text: string | undefined, maxLen: number): string | undefined {
  if (typeof text !== "string") return undefined;
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1)}…`;
}

/**
 * Fail-closed tool replay safety classification aligned with Pi Durable's
 * `replay: "safe" | "unsafe"` contract.
 */
export function classifyToolReplaySafety(
  toolName: string,
  explicit?: ToolReplaySafety,
): ToolReplaySafety {
  if (explicit === "safe" || explicit === "unsafe" || explicit === "unknown") {
    return explicit;
  }
  const normalized = toolName.trim().toLowerCase();
  if (!normalized) return "unknown";
  if (READ_ONLY_SAFE_TOOLS.has(normalized)) return "safe";
  if (SIDE_EFFECT_TOOL_RE.test(normalized)) return "unsafe";
  return "unknown";
}

/**
 * Only tools explicitly classified as `safe` (pure read-only) may ever be
 * re-executed without prior state verification. Side-effecting (`unsafe`) and
 * unclassified (`unknown`) tools are never blindly replayed.
 */
export function isToolSafeToReplay(tool: Pick<InFlightToolEntry, "toolName" | "replaySafety">): boolean {
  return classifyToolReplaySafety(tool.toolName, tool.replaySafety) === "safe";
}

export function partitionInFlightTools(
  tools: readonly InFlightToolEntry[],
): ContinuationSafetyReport {
  const safeInFlightTools: InFlightToolEntry[] = [];
  const unsafeInFlightTools: InFlightToolEntry[] = [];
  for (const tool of tools) {
    if (isToolSafeToReplay(tool)) {
      safeInFlightTools.push({ ...tool });
    } else {
      unsafeInFlightTools.push({ ...tool });
    }
  }
  return {
    hasSideEffectTools: unsafeInFlightTools.length > 0,
    unsafeInFlightTools,
    safeInFlightTools,
    allowBlindToolReplay: false,
  };
}

export function buildContinuePrompt(
  record: Pick<DurableRunRecord, "runId" | "turnId" | "mode" | "promptSummary" | "checkpointRef" | "restartChainCount">,
  safety: ContinuationSafetyReport,
  options: { note?: string; nextChainCount?: number; maxRestartChain?: number } = {},
): string {
  const lines: string[] = [BASE_CONTINUE_PROMPT];
  const metaParts: string[] = [
    `runId=${record.runId}`,
    `mode=${record.mode}`,
  ];
  if (record.turnId) metaParts.push(`turnId=${record.turnId}`);
  if (record.checkpointRef) metaParts.push(`checkpoint=${record.checkpointRef}`);
  if (typeof options.nextChainCount === "number" && typeof options.maxRestartChain === "number") {
    metaParts.push(`restartAttempt=${options.nextChainCount}/${options.maxRestartChain}`);
  }
  lines.push("", `[Restart Recovery Context: ${metaParts.join(", ")}]`);

  if (record.promptSummary) {
    lines.push(`Original task summary: ${record.promptSummary}`);
  }

  if (safety.unsafeInFlightTools.length > 0) {
    lines.push(
      "",
      "[INTERRUPTED SIDE-EFFECT TOOLS — DO NOT BLINDLY RE-EXECUTE]",
      "The following non-idempotent or side-effecting tool calls were still in flight when the process stopped. Inspect workspace/process state before taking further action:",
    );
    for (const tool of safety.unsafeInFlightTools) {
      const detail = tool.summary ? ` (${tool.summary})` : "";
      lines.push(`- ${tool.toolName} [callId=${tool.toolCallId}, replay=${tool.replaySafety}]${detail}`);
    }
  }

  const trimmedNote = truncateText(options.note, 400);
  if (trimmedNote) {
    lines.push("", `Operator note: ${trimmedNote}`);
  }

  return lines.join("\n");
}

function emptyJournal(now: number): PersistedDurableRunJournal {
  return {
    version: DURABLE_RUN_JOURNAL_VERSION,
    updatedAt: now,
    runs: {},
    sessionChains: {},
    submissionOwnership: {},
  };
}

const VALID_OWNERSHIP_STATES = new Set<SubmissionOwnershipState>([
  "pending_confirm",
  "accepted",
  "completed",
  "failed",
  "not_sent",
]);

function cloneSubmissionOwnership(rec: SubmissionOwnershipRecord): SubmissionOwnershipRecord {
  return { ...rec };
}

function normalizeSubmissionOwnership(raw: unknown): SubmissionOwnershipRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.requestId !== "string"
    || !obj.requestId.trim()
    || typeof obj.sessionId !== "string"
    || !obj.sessionId.trim()
    || typeof obj.fingerprint !== "string"
    || !obj.fingerprint
  ) {
    return null;
  }
  const backend: SubmissionOwnershipBackend =
    obj.backend === "journal-rpc" ? "journal-rpc" : "pi-durable-worker";
  const state: SubmissionOwnershipState =
    typeof obj.state === "string" && VALID_OWNERSHIP_STATES.has(obj.state as SubmissionOwnershipState)
      ? (obj.state as SubmissionOwnershipState)
      : "pending_confirm";
  const createdAt =
    typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : 0;
  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : createdAt;
  return {
    requestId: obj.requestId.trim(),
    sessionId: obj.sessionId.trim(),
    fingerprint: obj.fingerprint,
    backend,
    state,
    ...(typeof obj.conversationId === "number" && Number.isInteger(obj.conversationId)
      ? { conversationId: obj.conversationId }
      : {}),
    ...(typeof obj.submissionId === "number" && Number.isInteger(obj.submissionId)
      ? { submissionId: obj.submissionId }
      : {}),
    createdAt,
    updatedAt,
  };
}

function cloneRecord(record: DurableRunRecord): DurableRunRecord {
  return {
    ...record,
    inFlightTools: record.inFlightTools.map((tool) => ({ ...tool })),
    continuationTimestamps: [...record.continuationTimestamps],
  };
}

function normalizeRecord(raw: unknown): DurableRunRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.runId !== "string" || !obj.runId || typeof obj.sessionId !== "string" || !obj.sessionId) {
    return null;
  }
  const mode: DurableRunMode = obj.mode === "durable" ? "durable" : "standard";
  const startedAt = typeof obj.startedAt === "number" && Number.isFinite(obj.startedAt) ? obj.startedAt : 0;
  const updatedAt = typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : startedAt;
  const rawTools = Array.isArray(obj.inFlightTools) ? obj.inFlightTools : [];
  const inFlightTools: InFlightToolEntry[] = [];
  for (const item of rawTools) {
    if (!item || typeof item !== "object") continue;
    const t = item as Record<string, unknown>;
    if (typeof t.toolCallId !== "string" || typeof t.toolName !== "string") continue;
    const explicitSafety =
      t.replaySafety === "safe" || t.replaySafety === "unsafe" || t.replaySafety === "unknown"
        ? t.replaySafety
        : undefined;
    inFlightTools.push({
      toolCallId: t.toolCallId,
      toolName: t.toolName,
      startedAt: typeof t.startedAt === "number" && Number.isFinite(t.startedAt) ? t.startedAt : startedAt,
      replaySafety: classifyToolReplaySafety(t.toolName, explicitSafety),
      ...(typeof t.summary === "string" ? { summary: t.summary } : {}),
    });
  }
  const continuationTimestamps = Array.isArray(obj.continuationTimestamps)
    ? obj.continuationTimestamps.filter((ts): ts is number => typeof ts === "number" && Number.isFinite(ts))
    : [];
  const statusValues = new Set<DurableRunStatus>([
    "active",
    "completed",
    "aborted",
    "failed",
    "interrupted",
    "resumed",
    "cancelled",
    "dismissed",
    "circuit_open",
  ]);
  const status: DurableRunStatus =
    typeof obj.status === "string" && statusValues.has(obj.status as DurableRunStatus)
      ? (obj.status as DurableRunStatus)
      : "interrupted";

  return {
    runId: obj.runId,
    sessionId: obj.sessionId,
    turnId: typeof obj.turnId === "string" ? obj.turnId : null,
    mode,
    status,
    startedAt,
    updatedAt,
    ...(typeof obj.completedAt === "number" && Number.isFinite(obj.completedAt) ? { completedAt: obj.completedAt } : {}),
    ...(typeof obj.stopReason === "string" ? { stopReason: obj.stopReason } : {}),
    ...(typeof obj.promptSummary === "string" ? { promptSummary: obj.promptSummary } : {}),
    ...(typeof obj.checkpointRef === "string" ? { checkpointRef: obj.checkpointRef } : {}),
    inFlightTools,
    restartChainCount:
      typeof obj.restartChainCount === "number" && Number.isFinite(obj.restartChainCount) && obj.restartChainCount >= 0
        ? Math.floor(obj.restartChainCount)
        : 0,
    restartWindowStartedAt:
      typeof obj.restartWindowStartedAt === "number" && Number.isFinite(obj.restartWindowStartedAt)
        ? obj.restartWindowStartedAt
        : null,
    continuationTimestamps,
    ownerInstanceId: typeof obj.ownerInstanceId === "string" ? obj.ownerInstanceId : "unknown",
    ...(obj.awaitingUserInput === true ? { awaitingUserInput: true } : {}),
    ...(obj.userStopRequested === true ? { userStopRequested: true } : {}),
    ...(typeof obj.lastContinuationId === "string" ? { lastContinuationId: obj.lastContinuationId } : {}),
    ...(typeof obj.cancelReason === "string" ? { cancelReason: obj.cancelReason } : {}),
    ...(typeof obj.cancelledAt === "number" && Number.isFinite(obj.cancelledAt) ? { cancelledAt: obj.cancelledAt } : {}),
    ...(typeof obj.dismissedAt === "number" && Number.isFinite(obj.dismissedAt) ? { dismissedAt: obj.dismissedAt } : {}),
  };
}

function readJournalFile(journalFile: string, now: number): PersistedDurableRunJournal {
  if (!existsSync(journalFile)) return emptyJournal(now);
  try {
    const raw = readFileSync(journalFile, "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedDurableRunJournal>;
    if (!parsed || typeof parsed !== "object" || parsed.version !== DURABLE_RUN_JOURNAL_VERSION) {
      return emptyJournal(now);
    }
    const runs: Record<string, DurableRunRecord> = {};
    if (parsed.runs && typeof parsed.runs === "object") {
      for (const [key, value] of Object.entries(parsed.runs)) {
        const normalized = normalizeRecord(value);
        if (normalized) runs[key] = normalized;
      }
    }
    const sessionChains: Record<string, SessionRestartChain> = {};
    if (parsed.sessionChains && typeof parsed.sessionChains === "object") {
      for (const [sid, chain] of Object.entries(parsed.sessionChains)) {
        if (!chain || typeof chain !== "object") continue;
        const c = chain as Partial<SessionRestartChain>;
        const timestamps = Array.isArray(c.timestamps)
          ? c.timestamps.filter((ts): ts is number => typeof ts === "number" && Number.isFinite(ts))
          : [];
        sessionChains[sid] = {
          restartChainCount:
            typeof c.restartChainCount === "number" && Number.isFinite(c.restartChainCount) && c.restartChainCount >= 0
              ? Math.floor(c.restartChainCount)
              : timestamps.length,
          windowStartedAt:
            typeof c.windowStartedAt === "number" && Number.isFinite(c.windowStartedAt)
              ? c.windowStartedAt
              : (timestamps[0] ?? null),
          timestamps,
          updatedAt: typeof c.updatedAt === "number" && Number.isFinite(c.updatedAt) ? c.updatedAt : now,
        };
      }
    }
    const submissionOwnership: Record<string, SubmissionOwnershipRecord> = {};
    if (parsed.submissionOwnership && typeof parsed.submissionOwnership === "object") {
      for (const [reqId, value] of Object.entries(parsed.submissionOwnership)) {
        const normalized = normalizeSubmissionOwnership(value);
        if (normalized) submissionOwnership[normalized.requestId || reqId] = normalized;
      }
    }
    return {
      version: DURABLE_RUN_JOURNAL_VERSION,
      updatedAt: typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : now,
      runs,
      sessionChains,
      submissionOwnership,
    };
  } catch {
    return emptyJournal(now);
  }
}

function trimJournal(store: PersistedDurableRunJournal): void {
  const entries = Object.entries(store.runs);
  if (entries.length > MAX_JOURNAL_RUNS) {
    entries.sort(([, a], [, b]) => {
      const aLive = a.status === "active" || a.status === "interrupted" || a.status === "circuit_open" ? 1 : 0;
      const bLive = b.status === "active" || b.status === "interrupted" || b.status === "circuit_open" ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      return b.updatedAt - a.updatedAt;
    });
    store.runs = Object.fromEntries(entries.slice(0, MAX_JOURNAL_RUNS));
  }
  const ownershipEntries = Object.entries(store.submissionOwnership);
  if (ownershipEntries.length > MAX_SUBMISSION_OWNERSHIP) {
    ownershipEntries.sort(([, a], [, b]) => {
      const aPending = a.state === "pending_confirm" || a.state === "accepted" ? 1 : 0;
      const bPending = b.state === "pending_confirm" || b.state === "accepted" ? 1 : 0;
      if (aPending !== bPending) return bPending - aPending;
      return b.updatedAt - a.updatedAt;
    });
    store.submissionOwnership = Object.fromEntries(ownershipEntries.slice(0, MAX_SUBMISSION_OWNERSHIP));
  }
}

function writeJournalFile(journalFile: string, store: PersistedDurableRunJournal, now: number): void {
  store.updatedAt = now;
  trimJournal(store);
  mkdirSync(dirname(journalFile), { recursive: true });
  writePrivateFileAtomicSync(journalFile, JSON.stringify(store, null, 2) + "\n");
}

function pruneWindowTimestamps(timestamps: readonly number[], now: number, windowMs: number): number[] {
  const cutoff = now - windowMs;
  return timestamps.filter((ts) => ts >= cutoff && ts <= now + 60_000).sort((a, b) => a - b);
}

function getEffectiveChainTimestamps(
  store: PersistedDurableRunJournal,
  record: DurableRunRecord,
  now: number,
  windowMs: number,
): number[] {
  const chainTs = store.sessionChains[record.sessionId]?.timestamps ?? [];
  const merged = new Set<number>([...record.continuationTimestamps, ...chainTs]);
  return pruneWindowTimestamps([...merged], now, windowMs);
}

function isInterruptedStatus(status: DurableRunStatus): boolean {
  return status === "active" || status === "interrupted" || status === "circuit_open";
}

function findTargetRun(
  store: PersistedDurableRunJournal,
  sessionId: string,
  runId?: string,
  preferStatuses?: readonly DurableRunStatus[],
): DurableRunRecord | null {
  if (runId) {
    const exact = store.runs[runId];
    return exact && exact.sessionId === sessionId ? exact : null;
  }
  const matching = Object.values(store.runs)
    .filter((run) => run.sessionId === sessionId)
    .sort((a, b) => b.updatedAt - a.updatedAt || b.startedAt - a.startedAt);
  if (matching.length === 0) return null;
  if (preferStatuses && preferStatuses.length > 0) {
    const preferred = matching.find((run) => preferStatuses.includes(run.status));
    if (preferred) return preferred;
  }
  return matching[0];
}

export function createDurableRunJournal(
  options: DurableRunJournalOptions = {},
): DurableRunJournal {
  const journalFile = resolve(
    options.journalFile || join(getAgentDirSafe(), "state", "durable-run-journal.json"),
  );
  const instanceId = options.instanceId || `awp-${process.pid}-${randomUUID().slice(0, 8)}`;
  const maxRestartChain = Math.max(1, Math.floor(options.maxRestartChain ?? MAX_RESTART_CONTINUATION_CHAIN));
  const windowMs = Math.max(1_000, Math.floor(options.windowMs ?? CONTINUATION_LOOP_WINDOW_MS));
  const nowFn = options.nowFn ?? (() => Date.now());
  const feishuNotificationsDisabled = options.disableFeishuNotifications ?? Boolean(options.journalFile);
  const pendingNoticeBatchBySession = new Map<string, { startedAt: number; taskCount: number; failedCount: number }>();

  function assessCandidate(
    store: PersistedDurableRunJournal,
    record: DurableRunRecord,
    now: number,
    detectOptions: DetectInterruptedRunsOptions,
  ): InterruptedRunCandidate {
    const safety = partitionInFlightTools(record.inFlightTools);
    const recentTimestamps = getEffectiveChainTimestamps(store, record, now, windowMs);
    const currentChainCount = recentTimestamps.length;
    const nextRestartChainCount = currentChainCount + 1;
    const remainingAutoContinues = Math.max(0, maxRestartChain - currentChainCount);
    const continuePrompt = buildContinuePrompt(record, safety, {
      nextChainCount: nextRestartChainCount,
      maxRestartChain,
    });

    if (record.status === "cancelled") {
      return {
        record: cloneRecord(record),
        action: "cancelled",
        canAutoContinue: false,
        canManualResume: false,
        nextRestartChainCount,
        remainingAutoContinues,
        safety,
        continuePrompt,
        reason: "中断任务已被人工取消，不再续跑。",
      };
    }

    if (record.status === "dismissed") {
      return {
        record: cloneRecord(record),
        action: "dismissed",
        canAutoContinue: false,
        canManualResume: false,
        nextRestartChainCount,
        remainingAutoContinues,
        safety,
        continuePrompt,
        reason: "中断任务已被忽略，不再续跑。",
      };
    }

    if (record.userStopRequested) {
      return {
        record: cloneRecord(record),
        action: "blocked_user_stop",
        canAutoContinue: false,
        canManualResume: false,
        nextRestartChainCount,
        remainingAutoContinues,
        safety,
        continuePrompt,
        reason: "重启前已收到人工停止请求，阻止自动续跑。",
      };
    }

    if (record.awaitingUserInput) {
      return {
        record: cloneRecord(record),
        action: "blocked_awaiting_input",
        canAutoContinue: false,
        canManualResume: true,
        nextRestartChainCount,
        remainingAutoContinues,
        safety,
        continuePrompt,
        reason: "中断前正在等待人工输入或审批，请人工确认后使用 /durable resume。",
      };
    }

    if (currentChainCount >= maxRestartChain) {
      return {
        record: cloneRecord(record),
        action: "circuit_open",
        canAutoContinue: false,
        canManualResume: true,
        nextRestartChainCount,
        remainingAutoContinues: 0,
        safety,
        continuePrompt,
        reason: `5 分钟内已自动续跑 ${currentChainCount}/${maxRestartChain} 次，触发熔断保护；请排查后使用 /durable resume 手动续跑或 /durable cancel 取消。`,
      };
    }

    if (record.mode === "standard") {
      if (safety.hasSideEffectTools || !detectOptions.autoContinueStandardRuns) {
        const reason = safety.hasSideEffectTools
          ? `检测到中断的标准任务包含 ${safety.unsafeInFlightTools.length} 个有副作用未结算工具，禁止自动盲目重放，需人工确认。`
          : "检测到中断的标准任务，可使用 /durable resume 手动续跑或 /durable cancel 忽略。";
        return {
          record: cloneRecord(record),
          action: "manual_review",
          canAutoContinue: false,
          canManualResume: true,
          nextRestartChainCount,
          remainingAutoContinues,
          safety,
          continuePrompt,
          reason,
        };
      }
    }

    if (safety.hasSideEffectTools && detectOptions.requireManualReviewOnUnsafeTools) {
      return {
        record: cloneRecord(record),
        action: "manual_review",
        canAutoContinue: false,
        canManualResume: true,
        nextRestartChainCount,
        remainingAutoContinues,
        safety,
        continuePrompt,
        reason: `持久化任务中断时存在 ${safety.unsafeInFlightTools.length} 个有副作用工具未收尾，按策略等待人工确认。`,
      };
    }

    const reason = safety.hasSideEffectTools
      ? `持久化任务因重启中断（含 ${safety.unsafeInFlightTools.length} 个未结算副作用工具），将携带防重复执行提示自动续跑（第 ${nextRestartChainCount}/${maxRestartChain} 次），严禁盲目重放工具。`
      : `持久化任务因重启中断，可自动续跑（第 ${nextRestartChainCount}/${maxRestartChain} 次）。`;

    return {
      record: cloneRecord(record),
      action: "auto_continue",
      canAutoContinue: true,
      canManualResume: true,
      nextRestartChainCount,
      remainingAutoContinues,
      safety,
      continuePrompt,
      reason,
    };
  }

  function supersedePriorSessionRuns(
    store: PersistedDurableRunJournal,
    sessionId: string,
    currentRunId: string,
    reason: string,
    now: number,
    maxStartedAt?: number,
  ): void {
    for (const other of Object.values(store.runs)) {
      if (other.sessionId !== sessionId || other.runId === currentRunId) continue;
      if (!isInterruptedStatus(other.status)) continue;
      if (
        maxStartedAt !== undefined
        && other.ownerInstanceId === instanceId
        && other.status === "active"
        && other.startedAt > maxStartedAt
      ) {
        continue;
      }
      other.status = "dismissed";
      other.dismissedAt = now;
      other.updatedAt = now;
      other.cancelReason = reason;
    }
  }

  function beginRun(input: BeginDurableRunInput): DurableRunRecord {
    const now = input.startedAt ?? nowFn();
    const store = readJournalFile(journalFile, now);
    const existingChain = store.sessionChains[input.sessionId];
    const recentTimestamps = existingChain
      ? pruneWindowTimestamps(existingChain.timestamps, now, windowMs)
      : [];

    // Starting a fresh turn in this session supersedes any older un-resumed
    // active/interrupted/circuit_open run so stale banners cannot haunt later turns.
    supersedePriorSessionRuns(store, input.sessionId, input.runId, "superseded_by_new_run", now);

    const record: DurableRunRecord = {
      runId: input.runId,
      sessionId: input.sessionId,
      turnId: input.turnId ?? null,
      mode: input.mode ?? "standard",
      status: "active",
      startedAt: now,
      updatedAt: now,
      ...(input.promptSummary ? { promptSummary: truncateText(input.promptSummary, MAX_PROMPT_SUMMARY_CHARS) } : {}),
      ...(input.checkpointRef ? { checkpointRef: input.checkpointRef } : {}),
      inFlightTools: [],
      restartChainCount: recentTimestamps.length,
      restartWindowStartedAt: recentTimestamps[0] ?? null,
      continuationTimestamps: recentTimestamps,
      ownerInstanceId: instanceId,
    };

    store.runs[record.runId] = record;
    writeJournalFile(journalFile, store, now);
    return cloneRecord(record);
  }

  function recordToolStart(sessionId: string, tool: RecordToolStartInput): DurableRunRecord | null {
    const now = tool.startedAt ?? nowFn();
    const store = readJournalFile(journalFile, now);
    const target = findTargetRun(store, sessionId, tool.runId, ["active"]);
    if (!target || target.status !== "active") return null;

    const entry: InFlightToolEntry = {
      toolCallId: tool.toolCallId,
      toolName: tool.toolName,
      startedAt: now,
      replaySafety: classifyToolReplaySafety(tool.toolName, tool.replaySafety),
      ...(tool.summary ? { summary: truncateText(tool.summary, MAX_TOOL_SUMMARY_CHARS) } : {}),
    };
    const existingIndex = target.inFlightTools.findIndex((item) => item.toolCallId === tool.toolCallId);
    if (existingIndex >= 0) {
      target.inFlightTools[existingIndex] = entry;
    } else {
      target.inFlightTools.push(entry);
    }
    target.updatedAt = now;
    writeJournalFile(journalFile, store, now);
    return cloneRecord(target);
  }

  function recordToolEnd(
    sessionId: string,
    toolCallId: string,
    options: { runId?: string; now?: number } = {},
  ): DurableRunRecord | null {
    const now = options.now ?? nowFn();
    const store = readJournalFile(journalFile, now);
    const target = findTargetRun(store, sessionId, options.runId, ["active"]);
    if (!target) return null;

    const before = target.inFlightTools.length;
    target.inFlightTools = target.inFlightTools.filter(
      (item) => item.toolCallId !== toolCallId && !item.toolCallId.startsWith(`${toolCallId}/`),
    );
    if (target.inFlightTools.length === before) return cloneRecord(target);
    target.updatedAt = now;
    writeJournalFile(journalFile, store, now);
    return cloneRecord(target);
  }

  function markAwaitingUserInput(
    sessionId: string,
    awaiting: boolean,
    options: { runId?: string; now?: number } = {},
  ): DurableRunRecord | null {
    const now = options.now ?? nowFn();
    const store = readJournalFile(journalFile, now);
    const target = findTargetRun(store, sessionId, options.runId, ["active", "interrupted"]);
    if (!target) return null;
    target.awaitingUserInput = awaiting || undefined;
    target.updatedAt = now;
    writeJournalFile(journalFile, store, now);
    return cloneRecord(target);
  }

  function markUserStopRequested(
    sessionId: string,
    options: CancelOrDismissOptions = {},
  ): DurableRunRecord | null {
    const now = options.now ?? nowFn();
    const store = readJournalFile(journalFile, now);
    const target = findTargetRun(store, sessionId, options.runId, ["active", "interrupted", "circuit_open"]);
    if (!target) return null;
    target.userStopRequested = true;
    target.cancelReason = truncateText(options.reason, 200) ?? "user_stop";
    target.updatedAt = now;
    pendingNoticeBatchBySession.delete(sessionId);
    writeJournalFile(journalFile, store, now);
    return cloneRecord(target);
  }

  function completeRun(
    sessionId: string,
    options: CompleteDurableRunOptions = {},
  ): DurableRunRecord | null {
    const now = options.completedAt ?? nowFn();
    const store = readJournalFile(journalFile, now);
    const target = findTargetRun(store, sessionId, options.runId, ["active"]);
    if (!target) return null;

    const stopReason = options.stopReason ?? "stop";
    target.status =
      stopReason === "aborted"
        ? "aborted"
        : stopReason === "error"
          ? "failed"
          : "completed";
    target.stopReason = stopReason;
    target.completedAt = now;
    target.updatedAt = now;
    target.inFlightTools = [];
    target.awaitingUserInput = undefined;
    if (options.checkpointRef) target.checkpointRef = options.checkpointRef;

    if (target.status === "completed") {
      // Only a cleanly completed turn clears any previous restart continuation streak.
      delete store.sessionChains[sessionId];
    }
    // Any settled turn (completed, aborted, or failed) supersedes older orphaned
    // active/interrupted runs in the same session.
    supersedePriorSessionRuns(
      store,
      sessionId,
      target.runId,
      `superseded_by_${target.status}_run`,
      now,
      target.startedAt,
    );

    writeJournalFile(journalFile, store, now);
    if (target.status === "aborted") {
      pendingNoticeBatchBySession.delete(sessionId);
    } else if (!feishuNotificationsDisabled && target.mode === "durable" && (target.status === "completed" || target.status === "failed")) {
      const prevBatch = pendingNoticeBatchBySession.get(sessionId);
      const batchStartedAt = prevBatch ? Math.min(prevBatch.startedAt, target.startedAt) : target.startedAt;
      const batchTaskCount = (prevBatch?.taskCount ?? 0) + 1;
      const batchFailedCount = (prevBatch?.failedCount ?? 0) + (target.status === "failed" ? 1 : 0);
      if (options.deferNotification) {
        pendingNoticeBatchBySession.set(sessionId, {
          startedAt: batchStartedAt,
          taskCount: batchTaskCount,
          failedCount: batchFailedCount,
        });
      } else {
        pendingNoticeBatchBySession.delete(sessionId);
        notifyDurableRunTerminal({
          runId: target.runId,
          sessionId: target.sessionId,
          source: "pi-durable",
          sessionTitle: options.sessionTitle,
          status: batchFailedCount > 0 ? "failed" : "completed",
          durationMs: Math.max(0, (target.completedAt ?? now) - batchStartedAt),
          stopReason: target.stopReason,
          queuedTaskCount: batchTaskCount,
        });
      }
    }
    return cloneRecord(target);
  }

  function detectInterruptedRuns(
    detectOptions: DetectInterruptedRunsOptions = {},
  ): InterruptedRunCandidate[] {
    const now = detectOptions.now ?? nowFn();
    const allowStandard = detectOptions.includeStandardRuns === true || detectOptions.autoContinueStandardRuns === true;
    const store = readJournalFile(journalFile, now);
    const latestBySession = new Map<string, DurableRunRecord>();
    const latestProgressBarrierBySession = new Map<string, { ts: number; runId: string }>();

    for (const run of Object.values(store.runs)) {
      if (detectOptions.sessionId && run.sessionId !== detectOptions.sessionId) continue;
      const isSupersedingRun =
        run.status === "completed"
        || run.status === "failed"
        || run.status === "aborted"
        || run.status === "cancelled"
        || run.status === "dismissed"
        || run.status === "resumed"
        || (run.status === "active" && run.ownerInstanceId === instanceId);
      if (isSupersedingRun) {
        const settledAt = Math.max(run.completedAt ?? 0, run.updatedAt, run.startedAt);
        const prevBarrier = latestProgressBarrierBySession.get(run.sessionId);
        if (!prevBarrier || settledAt > prevBarrier.ts) {
          latestProgressBarrierBySession.set(run.sessionId, { ts: settledAt, runId: run.runId });
        }
      }
    }

    for (const run of Object.values(store.runs)) {
      if (detectOptions.sessionId && run.sessionId !== detectOptions.sessionId) continue;
      if (!isInterruptedStatus(run.status)) continue;
      if (!allowStandard && run.mode !== "durable") continue;
      const barrier = latestProgressBarrierBySession.get(run.sessionId);
      if (barrier && barrier.runId !== run.runId && run.updatedAt < barrier.ts) {
        continue;
      }
      if (!detectOptions.includeCurrentInstance && run.status === "active" && run.ownerInstanceId === instanceId) {
        continue;
      }
      const prev = latestBySession.get(run.sessionId);
      if (!prev || run.updatedAt > prev.updatedAt || (run.updatedAt === prev.updatedAt && run.startedAt > prev.startedAt)) {
        latestBySession.set(run.sessionId, run);
      }
    }

    const candidates: InterruptedRunCandidate[] = [];
    for (const run of latestBySession.values()) {
      candidates.push(assessCandidate(store, run, now, detectOptions));
    }
    candidates.sort((a, b) => b.record.updatedAt - a.record.updatedAt);
    return candidates;
  }

  function inspectSession(
    sessionId: string,
    inspectOptions: Omit<DetectInterruptedRunsOptions, "sessionId"> = {},
  ): DurableSessionStatus {
    const now = inspectOptions.now ?? nowFn();
    const store = readJournalFile(journalFile, now);
    const sessionRuns = Object.values(store.runs)
      .filter((run) => run.sessionId === sessionId)
      .sort((a, b) => b.updatedAt - a.updatedAt || b.startedAt - a.startedAt);
    const activeRun =
      sessionRuns.find((run) => run.status === "active" && run.ownerInstanceId === instanceId) ?? null;
    const interrupted = detectInterruptedRuns({ ...inspectOptions, sessionId })[0] ?? null;
    const chain = store.sessionChains[sessionId];
    const recentTimestamps = chain ? pruneWindowTimestamps(chain.timestamps, now, windowMs) : [];

    return {
      sessionId,
      activeRun: activeRun ? cloneRecord(activeRun) : null,
      interrupted,
      latestRun: sessionRuns[0] ? cloneRecord(sessionRuns[0]) : null,
      recentContinuationCount: recentTimestamps.length,
      maxRestartChain,
      windowMs,
      circuitOpen: recentTimestamps.length >= maxRestartChain,
    };
  }

  function consumeContinuation(
    sessionId: string,
    consumeOptions: ConsumeContinuationOptions = {},
  ): ConsumeContinuationResult {
    const now = consumeOptions.now ?? nowFn();
    const manual = consumeOptions.manual === true;
    const store = readJournalFile(journalFile, now);
    const target = findTargetRun(store, sessionId, undefined, ["active", "interrupted", "circuit_open"]);

    if (!target || !isInterruptedStatus(target.status)) {
      return {
        ok: false,
        reason: "当前会话没有待恢复的中断任务。",
        candidate: null,
      };
    }

    const allowStandard = consumeOptions.includeStandardRuns === true || consumeOptions.autoContinueStandardRuns === true;
    if (!allowStandard && target.mode !== "durable") {
      return {
        ok: false,
        reason: "当前会话仅存在普通对话记录，没有开启持久化的待恢复长任务。",
        candidate: null,
      };
    }

    if (!consumeOptions.includeCurrentInstance && target.status === "active" && target.ownerInstanceId === instanceId) {
      return {
        ok: false,
        reason: "当前会话任务仍在运行中，无需续跑。",
        candidate: null,
      };
    }

    const candidate = assessCandidate(store, target, now, {
      sessionId,
      now,
      includeCurrentInstance: consumeOptions.includeCurrentInstance,
      autoContinueStandardRuns: consumeOptions.autoContinueStandardRuns,
      requireManualReviewOnUnsafeTools: consumeOptions.requireManualReviewOnUnsafeTools,
    });

    if (!manual && !candidate.canAutoContinue) {
      if (candidate.action === "circuit_open" && target.status !== "circuit_open") {
        target.status = "circuit_open";
        target.updatedAt = now;
        writeJournalFile(journalFile, store, now);
      }
      return {
        ok: false,
        reason: candidate.reason,
        candidate,
      };
    }

    if (manual && !candidate.canManualResume) {
      return {
        ok: false,
        reason: candidate.reason,
        candidate,
      };
    }

    const existingTimestamps = manual
      ? []
      : getEffectiveChainTimestamps(store, target, now, windowMs);
    const updatedTimestamps = [...existingTimestamps, now];
    const nextChainCount = updatedTimestamps.length;
    const continuationId = `continue:${target.runId}:${nextChainCount}`;
    const continuePrompt = buildContinuePrompt(target, candidate.safety, {
      note: consumeOptions.note,
      nextChainCount,
      maxRestartChain,
    });

    target.status = "resumed";
    target.updatedAt = now;
    target.restartChainCount = nextChainCount;
    target.restartWindowStartedAt = updatedTimestamps[0] ?? now;
    target.continuationTimestamps = updatedTimestamps;
    target.lastContinuationId = continuationId;

    store.sessionChains[sessionId] = {
      restartChainCount: nextChainCount,
      windowStartedAt: updatedTimestamps[0] ?? now,
      timestamps: updatedTimestamps,
      updatedAt: now,
    };

    writeJournalFile(journalFile, store, now);

    return {
      ok: true,
      candidate: {
        ...candidate,
        continuePrompt,
        nextRestartChainCount: nextChainCount,
        remainingAutoContinues: Math.max(0, maxRestartChain - nextChainCount),
      },
      continuePrompt,
      continuationId,
      restartChainCount: nextChainCount,
      record: cloneRecord(target),
    };
  }

  function cancelRun(
    sessionId: string,
    cancelOptions: CancelOrDismissOptions = {},
  ): DurableRunRecord | null {
    const now = cancelOptions.now ?? nowFn();
    const store = readJournalFile(journalFile, now);
    const target = findTargetRun(store, sessionId, cancelOptions.runId, ["active", "interrupted", "circuit_open"]);
    if (!target || !isInterruptedStatus(target.status)) return null;

    target.status = "cancelled";
    target.userStopRequested = true;
    target.cancelledAt = now;
    target.updatedAt = now;
    target.cancelReason = truncateText(cancelOptions.reason, 200) ?? "manual_cancel";
    delete store.sessionChains[sessionId];

    writeJournalFile(journalFile, store, now);
    return cloneRecord(target);
  }

  function dismissInterruptedRun(
    sessionId: string,
    dismissOptions: CancelOrDismissOptions = {},
  ): DurableRunRecord | null {
    const now = dismissOptions.now ?? nowFn();
    const store = readJournalFile(journalFile, now);
    const target = findTargetRun(store, sessionId, dismissOptions.runId, ["active", "interrupted", "circuit_open"]);
    if (!target || !isInterruptedStatus(target.status)) return null;

    target.status = "dismissed";
    target.dismissedAt = now;
    target.updatedAt = now;
    target.cancelReason = truncateText(dismissOptions.reason, 200) ?? "manual_dismiss";
    delete store.sessionChains[sessionId];

    writeJournalFile(journalFile, store, now);
    return cloneRecord(target);
  }

  function listRuns(listOptions: { sessionId?: string; activeOnly?: boolean } = {}): DurableRunRecord[] {
    const store = readJournalFile(journalFile, nowFn());
    return Object.values(store.runs)
      .filter((run) => {
        if (listOptions.sessionId && run.sessionId !== listOptions.sessionId) return false;
        if (listOptions.activeOnly && !isInterruptedStatus(run.status)) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt || b.startedAt - a.startedAt)
      .map(cloneRecord);
  }

  function recordSubmissionAttempt(
    input: RecordSubmissionAttemptInput,
  ): SubmissionOwnershipRecord {
    const now = input.now ?? nowFn();
    const requestId = input.requestId.trim();
    const sessionId = input.sessionId.trim();
    const store = readJournalFile(journalFile, now);
    const existing = store.submissionOwnership[requestId];
    const record: SubmissionOwnershipRecord = {
      requestId,
      sessionId,
      fingerprint: input.fingerprint,
      backend: input.backend ?? existing?.backend ?? "pi-durable-worker",
      state: input.state ?? existing?.state ?? "pending_confirm",
      ...(typeof input.conversationId === "number"
        ? { conversationId: input.conversationId }
        : typeof existing?.conversationId === "number"
          ? { conversationId: existing.conversationId }
          : {}),
      ...(typeof input.submissionId === "number"
        ? { submissionId: input.submissionId }
        : typeof existing?.submissionId === "number"
          ? { submissionId: existing.submissionId }
          : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    store.submissionOwnership[requestId] = record;
    writeJournalFile(journalFile, store, now);
    return cloneSubmissionOwnership(record);
  }

  function getSubmissionOwnership(requestId: string): SubmissionOwnershipRecord | null {
    const trimmed = requestId.trim();
    if (!trimmed) return null;
    const store = readJournalFile(journalFile, nowFn());
    const found = store.submissionOwnership[trimmed];
    return found ? cloneSubmissionOwnership(found) : null;
  }

  function findPendingOwnershipByFingerprint(
    sessionId: string,
    fingerprint: string,
  ): SubmissionOwnershipRecord | null {
    const trimmedSession = sessionId.trim();
    if (!trimmedSession || !fingerprint) return null;
    const store = readJournalFile(journalFile, nowFn());
    const matches = Object.values(store.submissionOwnership)
      .filter(
        (rec) =>
          rec.sessionId === trimmedSession
          && rec.fingerprint === fingerprint
          && (rec.state === "pending_confirm" || rec.state === "accepted"),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
    return matches[0] ? cloneSubmissionOwnership(matches[0]) : null;
  }

  function updateSubmissionOwnership(
    requestId: string,
    patch: UpdateSubmissionOwnershipPatch,
  ): SubmissionOwnershipRecord | null {
    const trimmed = requestId.trim();
    if (!trimmed) return null;
    const now = patch.now ?? nowFn();
    const store = readJournalFile(journalFile, now);
    const existing = store.submissionOwnership[trimmed];
    if (!existing) return null;
    if (patch.state !== undefined) existing.state = patch.state;
    if (patch.backend !== undefined) existing.backend = patch.backend;
    if (typeof patch.conversationId === "number") existing.conversationId = patch.conversationId;
    if (typeof patch.submissionId === "number") existing.submissionId = patch.submissionId;
    existing.updatedAt = now;
    writeJournalFile(journalFile, store, now);
    return cloneSubmissionOwnership(existing);
  }

  return {
    journalFile,
    instanceId,
    beginRun,
    recordToolStart,
    recordToolEnd,
    markAwaitingUserInput,
    markUserStopRequested,
    completeRun,
    detectInterruptedRuns,
    inspectSession,
    consumeContinuation,
    cancelRun,
    dismissInterruptedRun,
    listRuns,
    recordSubmissionAttempt,
    getSubmissionOwnership,
    findPendingOwnershipByFingerprint,
    updateSubmissionOwnership,
  };
}

declare global {
  var __piDurableRunJournal: DurableRunJournal | undefined;
}

export function getDurableRunJournal(options?: DurableRunJournalOptions): DurableRunJournal {
  if (options && (options.journalFile || options.instanceId || options.nowFn || options.maxRestartChain || options.windowMs)) {
    return createDurableRunJournal(options);
  }
  if (!globalThis.__piDurableRunJournal) {
    globalThis.__piDurableRunJournal = createDurableRunJournal();
  }
  return globalThis.__piDurableRunJournal;
}

export function resetDurableRunJournalForTests(): void {
  globalThis.__piDurableRunJournal = undefined;
}
