import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { homedir, hostname as osHostname } from "node:os";
import path from "node:path";
import { writePrivateFileAtomicSync } from "./atomic-file.ts";
import {
  SWARM_SAFE_ID_RE,
  SWARM_SAFE_WORKER_SLUG_RE,
  SWARM_SECRET_TOKEN_RE,
  SWARM_SENSITIVE_PATH_RE,
  withBoardLockSync,
} from "./swarm-board-lock.mjs";
import {
  SWARM_BOARD_VERSION,
  SWARM_DEFAULT_CONCURRENCY,
  SWARM_ROLE_MODEL_KEYS,
  SWARM_DEFAULT_GATE_TIMEOUT_MS,
  SWARM_MAX_GATE_REPAIRS,
  SWARM_MAX_GATE_TIMEOUT_MS,
  SWARM_MAX_WORKERS,
  clampSwarmConcurrency,
  type CreateSwarmWorkerInput,
  type SwarmBoard,
  type SwarmBoardEvent,
  type SwarmBoardStatus,
  type SwarmBoardSummary,
  type SwarmExecutionBackend,
  type SwarmGateResult,
  type SwarmIsolationMode,
  type SwarmMergeRecord,
  type SwarmMessage,
  type SwarmPendingDecision,
  type SwarmPlanMode,
  type SwarmMessageKind,
  type SwarmResolvedConflictRecord,
  type SwarmRoleModelKey,
  type SwarmRoleModels,
  type SwarmTaskCard,
  type SwarmTaskCardStatus,
  type SwarmUpstreamFailurePolicy,
  type SwarmVerificationEvidence,
  type SwarmVerificationState,
  type SwarmWorker,
  type SwarmWorkerExecutionEngine,
  type SwarmWorkerUsageSummary,
  type SwarmWorkerArtifact,
  type SwarmWorkerOutcome,
  type SwarmWorkerStatus,
} from "./swarm-types.ts";

export const SAFE_SWARM_ID_RE = SWARM_SAFE_ID_RE;
const SAFE_WORKER_SLUG_RE = SWARM_SAFE_WORKER_SLUG_RE;
const MAX_SWARM_MESSAGES = 500;
const MAX_MESSAGE_TEXT_CHARS = 8_000;
const MAX_SUMMARY_CHARS = 600;
const MAX_GOAL_CHARS = 4_000;
const MAX_TITLE_CHARS = 160;
const MAX_TASK_CHARS = 4_000;

const SECRET_TOKEN_RE = SWARM_SECRET_TOKEN_RE;
const SENSITIVE_PATH_RE = SWARM_SENSITIVE_PATH_RE;
const MENTION_RE = /(?<![A-Za-z0-9._%+-])@([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?![A-Za-z0-9_-])/g;

const SWARM_EVENT_BUS_SYMBOL = Symbol.for("pi-web:swarm-board-events-v1");
const SWARM_STORE_SYMBOL = Symbol.for("pi-web:swarm-board-store-v1");

export type SwarmStoreErrorCode =
  | "invalid-id"
  | "invalid-input"
  | "not-found"
  | "already-exists"
  | "invalid-transition"
  | "io-error";

export class SwarmStoreError extends Error {
  readonly code: SwarmStoreErrorCode;
  readonly statusCode: number;

  constructor(code: SwarmStoreErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "SwarmStoreError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface SwarmHttpErrorInfo {
  name: "SwarmOrchestratorError" | "SwarmStoreError";
  statusCode: number;
  message: string;
  code?: string;
}

/**
 * Extracts HTTP error metadata across Next.js webpack route chunks where
 * `globalThis` singletons may throw instances of Swarm errors from another chunk.
 */
export function getSwarmHttpErrorInfo(error: unknown): SwarmHttpErrorInfo | null {
  if (!error || typeof error !== "object") return null;
  const rec = error as { name?: unknown; statusCode?: unknown; message?: unknown; code?: unknown };
  const name =
    error instanceof SwarmStoreError
      ? "SwarmStoreError"
      : rec.name === "SwarmOrchestratorError" || rec.name === "SwarmStoreError"
        ? rec.name
        : null;
  if (!name) return null;
  if (
    typeof rec.statusCode !== "number" ||
    !Number.isInteger(rec.statusCode) ||
    rec.statusCode < 400 ||
    rec.statusCode >= 600 ||
    typeof rec.message !== "string"
  ) {
    return null;
  }
  return {
    name,
    statusCode: rec.statusCode,
    message: rec.message,
    ...(typeof rec.code === "string" ? { code: rec.code } : {}),
  };
}

export interface SwarmBoardOwnerLease {
  pid: number;
  instanceId: string;
  hostname?: string;
  startedAt: string;
  heartbeatAt: string;
}

export const SWARM_OWNER_HEARTBEAT_INTERVAL_MS = 20_000;
export const SWARM_OWNER_LEASE_TIMEOUT_MS = 90_000;

const SWARM_PROCESS_INSTANCE_SYMBOL = Symbol.for("pi-web:swarm-process-instance-id-v1");

export function getSwarmProcessInstanceId(): string {
  const g = globalThis as Record<symbol, string | undefined>;
  if (!g[SWARM_PROCESS_INSTANCE_SYMBOL]) {
    g[SWARM_PROCESS_INSTANCE_SYMBOL] = `${process.pid}-${randomUUID()}`;
  }
  return g[SWARM_PROCESS_INSTANCE_SYMBOL]!;
}

export function createSwarmBoardOwnerLease(nowMs = Date.now()): SwarmBoardOwnerLease {
  const iso = new Date(nowMs).toISOString();
  return {
    pid: process.pid,
    instanceId: getSwarmProcessInstanceId(),
    hostname: osHostname(),
    startedAt: iso,
    heartbeatAt: iso,
  };
}

export function isSwarmBoardOwnerAlive(
  owner: SwarmBoardOwnerLease | undefined | null,
  nowMs = Date.now(),
  leaseTimeoutMs = SWARM_OWNER_LEASE_TIMEOUT_MS,
): boolean {
  if (!owner || typeof owner !== "object") return false;
  if (!Number.isInteger(owner.pid) || owner.pid <= 0) return false;
  if (typeof owner.instanceId !== "string" || !owner.instanceId.trim()) return false;
  const heartbeatMs = Date.parse(owner.heartbeatAt);
  if (!Number.isFinite(heartbeatMs)) return false;
  if (nowMs - heartbeatMs >= leaseTimeoutMs) return false;
  if (owner.hostname && owner.hostname !== osHostname()) {
    return true;
  }
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code === "EPERM";
  }
}

export interface SwarmBoardRuntimeMetadata {
  cwd?: string;
  workerWorktreePaths: Record<string, string>;
  owner?: SwarmBoardOwnerLease;
}

export interface StoredSwarmBoardRecord {
  version: typeof SWARM_BOARD_VERSION;
  board: SwarmBoard;
  runtime: SwarmBoardRuntimeMetadata;
}

export interface SwarmBoardStoreOptions {
  /** Override `<agent-dir>/state/swarm-boards` directly for tests. */
  boardsDir?: string;
  /** Override `<agent-dir>` root for tests. */
  agentDir?: string;
  nowFn?: () => number;
}

export interface CreateSwarmBoardInput {
  id?: string;
  title?: string;
  goal: string;
  parentSessionId?: string;
  cwd?: string;
  isGitRepo?: boolean;
  baseBranch?: string | null;
  maxConcurrency?: number;
  defaultIsolation?: SwarmIsolationMode;
  executionEngine?: SwarmWorkerExecutionEngine;
  codexConnectionId?: string;
  executionBackend?: SwarmExecutionBackend;
  autoResume?: boolean;
  maxAutoResumes?: number;
  maxTotalCostUsd?: number;
  maxTotalTokens?: number;
  roleModels?: SwarmRoleModels;
  workers: CreateSwarmWorkerInput[];
  initialStatus?: SwarmBoardStatus;
  initialMessage?: string;
  planMode?: SwarmPlanMode;
  planSummary?: string;
}

export interface ReplaceBoardPlanInput {
  workers: CreateSwarmWorkerInput[];
  planMode?: SwarmPlanMode;
  planSummary?: string;
  roleModels?: SwarmRoleModels;
  status?: SwarmBoardStatus;
  isGitRepo?: boolean;
  baseBranch?: string | null;
  messageText?: string;
  messageKind?: SwarmMessageKind;
}

export interface UpdateWorkerPatch {
  status?: SwarmWorkerStatus;
  outcome?: SwarmWorkerOutcome;
  task?: string;
  model?: string | null;
  effectiveIsolation?: SwarmIsolationMode;
  worktreeBranch?: string;
  gateRepairs?: number;
  gateResult?: SwarmGateResult | null;
  artifact?: SwarmWorkerArtifact | null;
  verificationState?: SwarmVerificationState;
  verificationEvidence?: SwarmVerificationEvidence;
  verifiedArtifactShas?: Record<string, string> | null;
  subagentSessionId?: string | null;
  executionEngine?: SwarmWorkerExecutionEngine;
  codexConnectionId?: string | null;
  executionBackend?: SwarmExecutionBackend;
  durableConversationId?: number | null;
  durableSessionId?: string | null;
  activeDurableRequestId?: string | null;
  pendingDecision?: SwarmPendingDecision | null;
  summary?: string | null;
  error?: string | null;
  merged?: boolean;
  mergedAt?: string | null;
  cleanedUp?: boolean;
  startedAt?: string | null;
  completedAt?: string | null;
  usage?: SwarmWorkerUsageSummary | null;
  structuredOutput?: unknown;
}

export interface UpdateTaskPatch {
  status?: SwarmTaskCardStatus;
  assignee?: string;
  summary?: string;
}

export interface AppendMessageInput {
  from: string;
  text: string;
  kind?: SwarmMessageKind;
  workerId?: string;
  mentions?: string[];
}

export type SwarmBoardEventListener = (event: SwarmBoardEvent) => void;

interface SwarmEventBusRegistry {
  bySwarmId: Map<string, Set<SwarmBoardEventListener>>;
}

function getSwarmEventBus(): SwarmEventBusRegistry {
  const store = globalThis as Record<symbol, SwarmEventBusRegistry | undefined>;
  let bus = store[SWARM_EVENT_BUS_SYMBOL];
  if (!bus) {
    bus = { bySwarmId: new Map() };
    store[SWARM_EVENT_BUS_SYMBOL] = bus;
  }
  return bus;
}

/**
 * Subscribe to real-time updates for a specific swarm board (or `"*"` for all boards).
 * Shared via `globalThis` so Next.js `/api/events/multiplex?channels=swarm:<id>` receives
 * zero-latency updates without polling or extra SSE connections.
 */
export function subscribeSwarmBoardEvents(
  swarmId: string,
  listener: SwarmBoardEventListener,
): () => void {
  const key = swarmId === "*" ? "*" : validateSwarmId(swarmId);
  const bus = getSwarmEventBus();
  let set = bus.bySwarmId.get(key);
  if (!set) {
    set = new Set();
    bus.bySwarmId.set(key, set);
  }
  set.add(listener);

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const current = bus.bySwarmId.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      bus.bySwarmId.delete(key);
    }
  };
}

export function emitSwarmBoardEvent(event: SwarmBoardEvent): void {
  const bus = getSwarmEventBus();
  const specific = bus.bySwarmId.get(event.swarmId);
  const wildcard = bus.bySwarmId.get("*");
  if (specific) {
    for (const listener of [...specific]) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }
  if (wildcard) {
    for (const listener of [...wildcard]) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }
}

export function isValidSwarmId(id: string): boolean {
  return (
    typeof id === "string"
    && SAFE_SWARM_ID_RE.test(id)
    && id !== "."
    && id !== ".."
    && !id.includes("..")
  );
}

export function validateSwarmId(id: string): string {
  const trimmed = typeof id === "string" ? id.trim() : "";
  if (!isValidSwarmId(trimmed)) {
    throw new SwarmStoreError("invalid-id", 400, "Swarm 标识格式不正确");
  }
  return trimmed;
}

export function generateSwarmId(nowMs = Date.now()): string {
  const stamp = new Date(nowMs).toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const suffix = randomUUID().replace(/-/g, "").slice(0, 8);
  return `swarm-${stamp}-${suffix}`;
}

export function normalizeWorkerSlug(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (cleaned && SAFE_WORKER_SLUG_RE.test(cleaned)) {
    return cleaned;
  }
  return `worker-${fallbackIndex + 1}`;
}

export function sanitizeSwarmRoleModels(raw: unknown): SwarmRoleModels | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: SwarmRoleModels = {};
  for (const key of SWARM_ROLE_MODEL_KEYS) {
    const val = src[key];
    if (typeof val !== "string") continue;
    const cleaned = val.replace(/[\u0000-\u001f\u007f]+/g, "").trim().slice(0, 160);
    if (cleaned) {
      out[key] = cleaned;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function resolveRoleModelForWorker(
  spec: { model?: string; rolePreset?: string; profile?: string; name?: string },
  roleModels?: SwarmRoleModels,
): string | undefined {
  const explicit = typeof spec.model === "string" ? spec.model.trim() : "";
  if (explicit) return explicit;
  if (!roleModels) return undefined;
  const preset = (spec.rolePreset ?? spec.profile ?? spec.name ?? "").trim().toLowerCase();
  if (preset && (SWARM_ROLE_MODEL_KEYS as readonly string[]).includes(preset)) {
    const key = preset as SwarmRoleModelKey;
    if (roleModels[key]?.trim()) return roleModels[key]!.trim();
  }
  return roleModels.worker?.trim() || undefined;
}

export function sanitizeSwarmText(
  text: string | undefined | null,
  options: { maxChars?: number; redactPaths?: readonly string[]; preserveNewlines?: boolean } = {},
): string {
  if (typeof text !== "string") return "";
  const preserveNewlines = options.preserveNewlines ?? true;
  let cleaned = preserveNewlines
    ? text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ")
    : text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ");

  const paths = options.redactPaths ?? [];
  for (const candidate of paths) {
    const trimmed = candidate?.trim();
    if (!trimmed || trimmed.length < 2) continue;
    cleaned = cleaned.split(trimmed).join("[path]");
    const slashVariant = trimmed.replace(/\\/g, "/");
    if (slashVariant !== trimmed) {
      cleaned = cleaned.split(slashVariant).join("[path]");
    }
  }

  cleaned = cleaned
    .replace(SECRET_TOKEN_RE, "[redacted]")
    .replace(SENSITIVE_PATH_RE, "[path]")
    .trim();

  const maxChars = options.maxChars ?? MAX_MESSAGE_TEXT_CHARS;
  if (cleaned.length > maxChars) {
    return `${cleaned.slice(0, Math.max(1, maxChars - 1))}…`;
  }
  return cleaned;
}

export function parseSwarmMentions(
  text: string,
  knownWorkers: readonly Pick<SwarmWorker, "id" | "name">[] = [],
): string[] {
  if (typeof text !== "string" || !text.includes("@")) return [];
  const lookup = new Map<string, string>();
  for (const worker of knownWorkers) {
    lookup.set(worker.name.toLowerCase(), worker.name);
    lookup.set(worker.id.toLowerCase(), worker.name);
  }

  const found: string[] = [];
  const seen = new Set<string>();
  MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_RE.exec(text)) !== null) {
    const rawToken = match[1];
    if (!rawToken) continue;
    const lower = rawToken.toLowerCase();
    const canonical = lower === "all" ? "all" : (lookup.get(lower) ?? rawToken);
    const dedupeKey = canonical.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    found.push(canonical);
  }
  return found;
}

function resolveDefaultAgentDir(): string {
  const envDir = process.env.PI_CODING_AGENT_DIR || process.env.PI_AGENT_DIR;
  if (envDir && envDir.trim()) return path.resolve(envDir.trim());
  return path.resolve(path.join(homedir(), ".pi", "agent"));
}

export function resolveSwarmBoardsDir(options: SwarmBoardStoreOptions = {}): string {
  if (options.boardsDir) return path.resolve(options.boardsDir);
  const agentDir = options.agentDir ? path.resolve(options.agentDir) : resolveDefaultAgentDir();
  return path.join(agentDir, "state", "swarm-boards");
}

function collectRedactPaths(runtime: SwarmBoardRuntimeMetadata): string[] {
  const list: string[] = [];
  if (runtime.cwd) list.push(runtime.cwd);
  for (const wtPath of Object.values(runtime.workerWorktreePaths ?? {})) {
    if (wtPath) list.push(wtPath);
  }
  const agentDir = resolveDefaultAgentDir();
  if (agentDir) list.push(agentDir);
  return list;
}

function sanitizeGateResult(
  gateResult: SwarmGateResult | undefined,
  redactPaths: readonly string[],
): SwarmGateResult | undefined {
  if (!gateResult) return undefined;
  return {
    ...gateResult,
    command: sanitizeSwarmText(gateResult.command, { maxChars: 1024, redactPaths, preserveNewlines: false }),
    ...(gateResult.expect !== undefined ? { expect: gateResult.expect } : {}),
    ...(gateResult.outputExcerpt !== undefined
      ? { outputExcerpt: sanitizeSwarmText(gateResult.outputExcerpt, { maxChars: 1500, redactPaths }) }
      : {}),
    ...(gateResult.errorSummary !== undefined
      ? { errorSummary: sanitizeSwarmText(gateResult.errorSummary, { maxChars: 400, redactPaths, preserveNewlines: false }) }
      : {}),
  };
}

/**
 * Produce a sanitized public copy of a board safe for HTTP APIs and SSE streams.
 * Never exposes host `cwd`, `worktreePath`, `agentDir`, or secrets.
 */
function sanitizeWorkerArtifact(
  raw: SwarmWorkerArtifact,
  redactPaths: readonly string[],
): SwarmWorkerArtifact {
  return {
    ...(raw.baseSha ? { baseSha: String(raw.baseSha).trim() } : {}),
    headSha: String(raw.headSha).trim(),
    changedFiles: Array.isArray(raw.changedFiles)
      ? raw.changedFiles
          .map((f) => sanitizeSwarmText(String(f), { maxChars: 260, redactPaths, preserveNewlines: false }))
          .filter(Boolean)
      : [],
    commitCount: typeof raw.commitCount === "number" && Number.isFinite(raw.commitCount) && raw.commitCount >= 0
      ? Math.floor(raw.commitCount)
      : 0,
    ...(raw.worktreeBranch ? { worktreeBranch: String(raw.worktreeBranch).trim() } : {}),
    capturedAt: String(raw.capturedAt || new Date().toISOString()),
  };
}

function sanitizeVerifiedArtifactShas(raw: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw)) {
    const cleanKey = String(key).trim();
    const cleanVal = String(val).trim();
    if (cleanKey && cleanVal) {
      clean[cleanKey] = cleanVal;
    }
  }
  return clean;
}

export function toPublicSwarmBoard(record: StoredSwarmBoardRecord): SwarmBoard {
  const redactPaths = collectRedactPaths(record.runtime);
  const b = record.board;
  return {
    version: SWARM_BOARD_VERSION,
    id: b.id,
    title: sanitizeSwarmText(b.title, { maxChars: MAX_TITLE_CHARS, redactPaths, preserveNewlines: false }),
    goal: sanitizeSwarmText(b.goal, { maxChars: MAX_GOAL_CHARS, redactPaths }),
    ...(b.parentSessionId ? { parentSessionId: b.parentSessionId } : {}),
    ...(b.workspaceLabel ? { workspaceLabel: b.workspaceLabel } : {}),
    isGitRepo: Boolean(b.isGitRepo),
    baseBranch: b.baseBranch ?? null,
    status: b.status,
    ...(b.planMode ? { planMode: b.planMode } : {}),
    ...(b.planSummary !== undefined
      ? { planSummary: sanitizeSwarmText(b.planSummary, { maxChars: MAX_SUMMARY_CHARS, redactPaths, preserveNewlines: false }) }
      : {}),
    ...(b.interruptedAt ? { interruptedAt: b.interruptedAt } : {}),
    ...(b.interruptedReason !== undefined
      ? { interruptedReason: sanitizeSwarmText(b.interruptedReason, { maxChars: MAX_SUMMARY_CHARS, redactPaths, preserveNewlines: false }) }
      : {}),
    ...(b.resumedAt ? { resumedAt: b.resumedAt } : {}),
    ...(typeof b.resumeCount === "number" ? { resumeCount: b.resumeCount } : {}),
    ...(typeof b.autoResume === "boolean" ? { autoResume: b.autoResume } : {}),
    ...(typeof b.autoResumeCount === "number" ? { autoResumeCount: b.autoResumeCount } : {}),
    ...(typeof b.maxAutoResumes === "number" ? { maxAutoResumes: b.maxAutoResumes } : {}),
    maxConcurrency: clampSwarmConcurrency(b.maxConcurrency, SWARM_DEFAULT_CONCURRENCY),
    defaultIsolation: b.defaultIsolation === "shared" ? "shared" : "worktree",
    ...(b.executionEngine ? { executionEngine: b.executionEngine } : {}),
    ...(b.codexConnectionId ? { codexConnectionId: b.codexConnectionId } : {}),
    ...(b.executionBackend ? { executionBackend: b.executionBackend } : {}),
    ...(typeof b.maxTotalCostUsd === "number" && Number.isFinite(b.maxTotalCostUsd) && b.maxTotalCostUsd > 0 ? { maxTotalCostUsd: b.maxTotalCostUsd } : {}),
    ...(typeof b.maxTotalTokens === "number" && Number.isFinite(b.maxTotalTokens) && b.maxTotalTokens > 0 ? { maxTotalTokens: Math.floor(b.maxTotalTokens) } : {}),
    ...(b.roleModels ? { roleModels: { ...b.roleModels } } : {}),
    ...(b.resolvedConflicts ? { resolvedConflicts: { ...b.resolvedConflicts } } : {}),
    workers: b.workers.map((w) => ({
      ...w,
      needs: [...w.needs],
      task: sanitizeSwarmText(w.task, { maxChars: MAX_TASK_CHARS, redactPaths }),
      ...(w.summary !== undefined
        ? { summary: sanitizeSwarmText(w.summary, { maxChars: MAX_SUMMARY_CHARS, redactPaths }) }
        : {}),
      ...(w.error !== undefined
        ? { error: sanitizeSwarmText(w.error, { maxChars: MAX_SUMMARY_CHARS, redactPaths, preserveNewlines: false }) }
        : {}),
      ...(w.gateResult ? { gateResult: sanitizeGateResult(w.gateResult, redactPaths) } : {}),
      ...(w.artifact ? { artifact: sanitizeWorkerArtifact(w.artifact, redactPaths) } : {}),
      ...(w.verificationState ? { verificationState: w.verificationState } : {}),
      ...(w.verificationEvidence ? { verificationEvidence: w.verificationEvidence } : {}),
      ...(w.verifiedArtifactShas ? { verifiedArtifactShas: { ...w.verifiedArtifactShas } } : {}),
      ...(w.pendingDecision
        ? {
            pendingDecision: {
              question: sanitizeSwarmText(w.pendingDecision.question, { maxChars: 600, redactPaths }),
              ...(Array.isArray(w.pendingDecision.options)
                ? {
                    options: w.pendingDecision.options
                      .map((opt) => sanitizeSwarmText(String(opt), { maxChars: 160, redactPaths, preserveNewlines: false }))
                      .filter(Boolean),
                  }
                : {}),
              requestedAt: w.pendingDecision.requestedAt,
              ...(w.pendingDecision.resolvedAt ? { resolvedAt: w.pendingDecision.resolvedAt } : {}),
              ...(w.pendingDecision.answer !== undefined
                ? { answer: sanitizeSwarmText(w.pendingDecision.answer, { maxChars: 600, redactPaths }) }
                : {}),
              ...(w.pendingDecision.resolvedBy ? { resolvedBy: w.pendingDecision.resolvedBy } : {}),
            },
          }
        : {}),
    })),
    tasks: b.tasks.map((t) => ({
      ...t,
      needs: [...t.needs],
      title: sanitizeSwarmText(t.title, { maxChars: MAX_TITLE_CHARS, redactPaths, preserveNewlines: false }),
      ...(t.description !== undefined
        ? { description: sanitizeSwarmText(t.description, { maxChars: MAX_TASK_CHARS, redactPaths }) }
        : {}),
      ...(t.summary !== undefined
        ? { summary: sanitizeSwarmText(t.summary, { maxChars: MAX_SUMMARY_CHARS, redactPaths }) }
        : {}),
    })),
    messages: b.messages.map((m) => ({
      ...m,
      mentions: [...m.mentions],
      text: sanitizeSwarmText(m.text, { maxChars: MAX_MESSAGE_TEXT_CHARS, redactPaths }),
    })),
    lastSeq: b.lastSeq,
    merges: (b.merges ?? []).map((m) => ({ ...m })),
    ...(b.lastCheckpointRef ? { lastCheckpointRef: b.lastCheckpointRef } : {}),
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
    ...(b.completedAt ? { completedAt: b.completedAt } : {}),
  };
}

export function summarizeSwarmBoard(board: SwarmBoard): SwarmBoardSummary {
  let activeWorkers = 0;
  let waitingDecisionWorkers = 0;
  let workingWorkers = 0;
  let unmergedWorkers = 0;
  let unverifiedWorkers = 0;
  let completedWorkers = 0;
  let failedWorkers = 0;
  for (const w of board.workers) {
    if (w.status === "working" || w.status === "waiting" || w.status === "waiting_decision") activeWorkers += 1;
    if (w.status === "waiting_decision") waitingDecisionWorkers += 1;
    if (w.status === "working") workingWorkers += 1;
    if (w.status === "done" && (w.outcome === "passed" || w.outcome === "unverified")) completedWorkers += 1;
    if (w.outcome === "failed" || w.status === "failed" || w.status === "blocked") failedWorkers += 1;
    if (w.outcome === "unverified" || w.verificationState === "stale") unverifiedWorkers += 1;
    const hasArtifactChanges = Boolean(
      w.artifact && (w.artifact.changedFiles.length > 0 || w.artifact.commitCount > 0),
    );
    if (
      !w.merged
      && !w.cleanedUp
      && w.status === "done"
      && (w.outcome === "passed" || w.outcome === "unverified")
      && hasArtifactChanges
    ) {
      unmergedWorkers += 1;
    }
  }
  return {
    id: board.id,
    title: board.title,
    goal: board.goal,
    ...(board.parentSessionId ? { parentSessionId: board.parentSessionId } : {}),
    ...(board.workspaceLabel ? { workspaceLabel: board.workspaceLabel } : {}),
    isGitRepo: board.isGitRepo,
    baseBranch: board.baseBranch ?? null,
    status: board.status,
    ...(board.planMode ? { planMode: board.planMode } : {}),
    ...(board.interruptedAt ? { interruptedAt: board.interruptedAt } : {}),
    ...(board.interruptedReason ? { interruptedReason: board.interruptedReason } : {}),
    ...(board.resumedAt ? { resumedAt: board.resumedAt } : {}),
    ...(typeof board.resumeCount === "number" ? { resumeCount: board.resumeCount } : {}),
    ...(typeof board.autoResume === "boolean" ? { autoResume: board.autoResume } : {}),
    ...(typeof board.autoResumeCount === "number" ? { autoResumeCount: board.autoResumeCount } : {}),
    ...(typeof board.maxAutoResumes === "number" ? { maxAutoResumes: board.maxAutoResumes } : {}),
    maxConcurrency: board.maxConcurrency,
    defaultIsolation: board.defaultIsolation,
    ...(board.executionEngine ? { executionEngine: board.executionEngine } : {}),
    ...(board.codexConnectionId ? { codexConnectionId: board.codexConnectionId } : {}),
    ...(board.executionBackend ? { executionBackend: board.executionBackend } : {}),
    ...(typeof board.maxTotalCostUsd === "number" && board.maxTotalCostUsd > 0 ? { maxTotalCostUsd: board.maxTotalCostUsd } : {}),
    ...(typeof board.maxTotalTokens === "number" && board.maxTotalTokens > 0 ? { maxTotalTokens: board.maxTotalTokens } : {}),
    workerCount: board.workers.length,
    activeWorkers,
    waitingDecisionWorkers,
    workingWorkers,
    unmergedWorkers,
    unverifiedWorkers,
    completedWorkers,
    failedWorkers,
    messageCount: board.messages.length,
    lastSeq: board.lastSeq,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
    ...(board.completedAt ? { completedAt: board.completedAt } : {}),
  };
}

const ALLOWED_WORKER_TRANSITIONS: Record<SwarmWorkerStatus, ReadonlySet<SwarmWorkerStatus>> = {
  waiting: new Set(["waiting", "working", "skipped", "aborted", "blocked", "failed", "done"]),
  working: new Set(["working", "waiting_decision", "done", "blocked", "failed", "aborted"]),
  waiting_decision: new Set(["waiting_decision", "working", "done", "blocked", "failed", "aborted"]),
  blocked: new Set(["blocked", "working", "done", "failed", "aborted"]),
  done: new Set(["done"]),
  failed: new Set(["failed"]),
  aborted: new Set(["aborted"]),
  skipped: new Set(["skipped"]),
};

const ALLOWED_TASK_TRANSITIONS: Record<SwarmTaskCardStatus, ReadonlySet<SwarmTaskCardStatus>> = {
  pending: new Set(["pending", "claimed", "running", "skipped", "aborted", "blocked", "failed", "done"]),
  claimed: new Set(["claimed", "running", "done", "blocked", "failed", "aborted", "skipped"]),
  running: new Set(["running", "waiting_decision", "done", "blocked", "failed", "aborted"]),
  waiting_decision: new Set(["waiting_decision", "running", "done", "blocked", "failed", "aborted"]),
  blocked: new Set(["blocked", "running", "done", "failed", "aborted"]),
  done: new Set(["done"]),
  failed: new Set(["failed"]),
  skipped: new Set(["skipped"]),
  aborted: new Set(["aborted"]),
};

export interface SwarmBoardStore {
  getBoardsDir(): string;
  createBoard(input: CreateSwarmBoardInput): SwarmBoard;
  listBoards(filter?: { parentSessionId?: string }): SwarmBoardSummary[];
  getBoard(swarmId: string): SwarmBoard | null;
  getStoredRecord(swarmId: string): StoredSwarmBoardRecord | null;
  deleteBoard(swarmId: string): boolean;
  updateBoardStatus(
    swarmId: string,
    status: SwarmBoardStatus,
    extra?: { isGitRepo?: boolean; baseBranch?: string | null; completedAt?: string; lastCheckpointRef?: string },
  ): SwarmBoard;
  replaceBoardPlan(swarmId: string, input: ReplaceBoardPlanInput): SwarmBoard;
  markBoardInterrupted(swarmId: string, reason?: string): SwarmBoard;
  prepareBoardForResume(
    swarmId: string,
    options?: { nextStatus?: SwarmBoardStatus; messageText?: string; isAutoResume?: boolean },
  ): SwarmBoard;
  prepareWorkerRerun(
    swarmId: string,
    workerIdOrName: string,
    options?: {
      instruction?: string;
      model?: string;
      cascadeDownstream?: boolean;
      requestedBy?: string;
    },
  ): { board: SwarmBoard; worker: SwarmWorker; resetWorkerIds: string[]; staleWorkerIds: string[] };
  recordConflictResolution(
    swarmId: string,
    record: SwarmResolvedConflictRecord,
  ): SwarmBoard;
  updateBoardCheckpointRef(swarmId: string, checkpointRef: string): SwarmBoard;
  reloadBoardFromDisk(swarmId: string): SwarmBoard | null;
  addWorker(
    swarmId: string,
    input: CreateSwarmWorkerInput & {
      effectiveIsolation?: SwarmIsolationMode;
      worktreeBranch?: string;
    },
  ): { board: SwarmBoard; worker: SwarmWorker; task: SwarmTaskCard };
  updateWorker(
    swarmId: string,
    workerIdOrName: string,
    patch: UpdateWorkerPatch,
    options?: { forceTransition?: boolean },
  ): { board: SwarmBoard; worker: SwarmWorker };
  updateTask(
    swarmId: string,
    taskIdOrWorkerId: string,
    patch: UpdateTaskPatch,
    options?: { forceTransition?: boolean },
  ): { board: SwarmBoard; task: SwarmTaskCard };
  appendMessage(swarmId: string, input: AppendMessageInput): { board: SwarmBoard; message: SwarmMessage };
  recordMerge(swarmId: string, record: SwarmMergeRecord, checkpointRef?: string): SwarmBoard;
  setWorkerRuntimePath(swarmId: string, workerId: string, worktreePath: string): void;
  clearWorkerRuntimePath(swarmId: string, workerId: string): void;
  claimBoardOwner(swarmId: string, owner: SwarmBoardOwnerLease): { claimed: boolean; existingOwner?: SwarmBoardOwnerLease };
  touchBoardOwner(swarmId: string, instanceId: string): boolean;
  clearBoardOwner(swarmId: string, instanceId: string): boolean;
}

export function createSwarmBoardStore(options: SwarmBoardStoreOptions = {}): SwarmBoardStore {
  const nowFn = options.nowFn ?? (() => Date.now());
  const boardSummaryCache = new Map<string, {
    mtimeMs: number;
    size: number;
    parentSessionId: string | undefined;
    summary: SwarmBoardSummary;
  }>();

  function getBoardsDir(): string {
    return resolveSwarmBoardsDir(options);
  }

  function ensureBoardsDir(): string {
    const dir = getBoardsDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  function resolveBoardFilePath(swarmId: string): string {
    const safeId = validateSwarmId(swarmId);
    const dir = getBoardsDir();
    const filePath = path.resolve(dir, `${safeId}.json`);
    if (path.dirname(filePath) !== path.resolve(dir)) {
      throw new SwarmStoreError("invalid-id", 400, "非法的 Swarm 存储路径");
    }
    return filePath;
  }

  function readStoredRecord(swarmId: string): StoredSwarmBoardRecord | null {
    const filePath = resolveBoardFilePath(swarmId);
    if (!existsSync(filePath)) return null;
    try {
      const raw = readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw) as StoredSwarmBoardRecord | SwarmBoard;
      if (parsed && typeof parsed === "object" && "board" in parsed && parsed.board) {
        return {
          version: SWARM_BOARD_VERSION,
          board: parsed.board,
          runtime: {
            ...(parsed.runtime?.cwd ? { cwd: parsed.runtime.cwd } : {}),
            workerWorktreePaths: { ...(parsed.runtime?.workerWorktreePaths ?? {}) },
            ...(parsed.runtime?.owner && typeof parsed.runtime.owner === "object"
              ? { owner: { ...parsed.runtime.owner } }
              : {}),
          },
        };
      }
      if (parsed && typeof parsed === "object" && "id" in parsed && Array.isArray((parsed as SwarmBoard).workers)) {
        return {
          version: SWARM_BOARD_VERSION,
          board: parsed as SwarmBoard,
          runtime: { workerWorktreePaths: {} },
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  function requireStoredRecord(swarmId: string): StoredSwarmBoardRecord {
    const rec = readStoredRecord(swarmId);
    if (!rec) {
      throw new SwarmStoreError("not-found", 404, `未找到 Swarm 看板：${swarmId}`);
    }
    return rec;
  }

  function writeStoredRecord(record: StoredSwarmBoardRecord): void {
    ensureBoardsDir();
    const filePath = resolveBoardFilePath(record.board.id);
    writePrivateFileAtomicSync(filePath, `${JSON.stringify(record, null, 2)}\n`);
    try {
      const st = statSync(filePath);
      const publicBoard = toPublicSwarmBoard(record);
      boardSummaryCache.set(record.board.id, {
        mtimeMs: st.mtimeMs,
        size: st.size,
        parentSessionId: publicBoard.parentSessionId,
        summary: summarizeSwarmBoard(publicBoard),
      });
    } catch {
      boardSummaryCache.delete(record.board.id);
    }
  }

  function withLockedBoard<T>(swarmId: string, fn: () => T): T {
    const filePath = resolveBoardFilePath(swarmId);
    return withBoardLockSync(filePath, fn);
  }

  function findWorker(board: SwarmBoard, workerIdOrName: string): SwarmWorker | undefined {
    const key = workerIdOrName.trim().toLowerCase();
    return board.workers.find(
      (w) => w.id.toLowerCase() === key || w.name.toLowerCase() === key,
    );
  }

  function findTask(board: SwarmBoard, taskIdOrWorkerId: string): SwarmTaskCard | undefined {
    const key = taskIdOrWorkerId.trim().toLowerCase();
    return board.tasks.find(
      (t) =>
        t.id.toLowerCase() === key
        || t.workerId.toLowerCase() === key
        || (t.assignee?.toLowerCase() === key),
    );
  }

  function buildNormalizedWorkersAndTasks(params: {
    specs: readonly CreateSwarmWorkerInput[];
    goal: string;
    defaultIsolation: SwarmIsolationMode;
    defaultExecutionEngine?: SwarmWorkerExecutionEngine;
    defaultCodexConnectionId?: string;
    defaultExecutionBackend?: SwarmExecutionBackend;
    roleModels?: SwarmRoleModels;
    redactPaths: readonly string[];
    nowIso: string;
  }): { workers: SwarmWorker[]; tasks: SwarmTaskCard[] } {
    const usedIds = new Set<string>();
    const usedNames = new Set<string>();
    const rawWorkers: SwarmWorker[] = [];
    const aliasToId = new Map<string, string>();

    for (let i = 0; i < params.specs.length; i += 1) {
      const spec = params.specs[i];
      const rawName = typeof spec.name === "string" && spec.name.trim() ? spec.name.trim() : `worker-${i + 1}`;
      const baseSlug = normalizeWorkerSlug(spec.id?.trim() || rawName, i);
      let workerId = baseSlug;
      let suffix = 2;
      while (usedIds.has(workerId)) {
        workerId = `${baseSlug}-${suffix}`;
        suffix += 1;
      }
      usedIds.add(workerId);

      const lowerName = rawName.toLowerCase();
      if (usedNames.has(lowerName)) {
        throw new SwarmStoreError("invalid-input", 400, `Worker 名称重复：${rawName}`);
      }
      usedNames.add(lowerName);

      const taskText = typeof spec.task === "string" && spec.task.trim() ? spec.task.trim() : params.goal;
      const onUpstreamFailure: SwarmUpstreamFailurePolicy =
        spec.onUpstreamFailure === "continue" ? "continue" : "skip";
      const isolation: SwarmIsolationMode =
        spec.isolation === "shared" || spec.isolation === "worktree" ? spec.isolation : params.defaultIsolation;
      const gateCommand = typeof spec.gateCommand === "string" && spec.gateCommand.trim()
        ? spec.gateCommand.trim().slice(0, 1024)
        : undefined;
      const gateExpect = typeof spec.gateExpect === "string" && spec.gateExpect.trim()
        ? spec.gateExpect.trim().slice(0, 512)
        : undefined;
      const gateTimeoutMs =
        typeof spec.gateTimeoutMs === "number" && Number.isFinite(spec.gateTimeoutMs) && spec.gateTimeoutMs >= 500
          ? Math.min(SWARM_MAX_GATE_TIMEOUT_MS, Math.floor(spec.gateTimeoutMs))
          : gateCommand
            ? SWARM_DEFAULT_GATE_TIMEOUT_MS
            : undefined;
      const maxGateRepairs =
        typeof spec.maxGateRepairs === "number" && Number.isFinite(spec.maxGateRepairs)
          ? Math.max(0, Math.min(SWARM_MAX_GATE_REPAIRS, Math.floor(spec.maxGateRepairs)))
          : SWARM_MAX_GATE_REPAIRS;

      aliasToId.set(workerId.toLowerCase(), workerId);
      aliasToId.set(lowerName, workerId);
      if (spec.id?.trim()) aliasToId.set(spec.id.trim().toLowerCase(), workerId);

      rawWorkers.push({
        id: workerId,
        name: rawName,
        role: (spec.role?.trim() || rawName).slice(0, 80),
        task: sanitizeSwarmText(taskText, { maxChars: MAX_TASK_CHARS, redactPaths: params.redactPaths }),
        status: "waiting",
        outcome: "pending",
        needs: Array.isArray(spec.needs) ? spec.needs.map((n) => String(n).trim()).filter(Boolean) : [],
        onUpstreamFailure,
        isolation,
        ...(gateCommand ? { gateCommand } : {}),
        ...(gateExpect ? { gateExpect } : {}),
        ...(gateTimeoutMs ? { gateTimeoutMs } : {}),
        gateRepairs: 0,
        maxGateRepairs,
        ...(spec.executionEngine || params.defaultExecutionEngine
          ? { executionEngine: spec.executionEngine ?? params.defaultExecutionEngine }
          : {}),
        ...((spec.codexConnectionId?.trim() || params.defaultCodexConnectionId?.trim())
          ? { codexConnectionId: (spec.codexConnectionId ?? params.defaultCodexConnectionId)!.trim().slice(0, 128) }
          : {}),
        ...(spec.executionBackend || params.defaultExecutionBackend
          ? { executionBackend: spec.executionBackend ?? params.defaultExecutionBackend }
          : {}),
        ...(spec.spawnedByWorkerId?.trim() ? { spawnedByWorkerId: spec.spawnedByWorkerId.trim() } : {}),
        ...(spec.rolePreset?.trim() ? { rolePreset: spec.rolePreset.trim() } : {}),
        ...(spec.profile?.trim() ? { profile: spec.profile.trim() } : {}),
        ...(resolveRoleModelForWorker(spec, params.roleModels)
          ? { model: resolveRoleModelForWorker(spec, params.roleModels) }
          : {}),
        updatedAt: params.nowIso,
      });
    }

    for (const worker of rawWorkers) {
      const normalizedNeeds: string[] = [];
      const seenNeed = new Set<string>();
      for (const rawNeed of worker.needs) {
        const resolved = aliasToId.get(rawNeed.toLowerCase()) ?? rawNeed;
        if (!seenNeed.has(resolved)) {
          seenNeed.add(resolved);
          normalizedNeeds.push(resolved);
        }
      }
      worker.needs = normalizedNeeds;
    }

    const tasks: SwarmTaskCard[] = rawWorkers.map((w) => ({
      id: `task-${w.id}`,
      workerId: w.id,
      title: `${w.name}: ${w.role}`,
      description: w.task,
      status: "pending",
      needs: [...w.needs],
      assignee: w.name,
      createdAt: params.nowIso,
      updatedAt: params.nowIso,
    }));

    return { workers: rawWorkers, tasks };
  }

  function pushMessageToRecord(
    rec: StoredSwarmBoardRecord,
    input: AppendMessageInput,
    nowIso: string,
    redactPaths: readonly string[],
  ): SwarmMessage {
    const text = sanitizeSwarmText(input.text, { maxChars: MAX_MESSAGE_TEXT_CHARS, redactPaths });
    if (!text) {
      throw new SwarmStoreError("invalid-input", 400, "消息内容不能为空");
    }
    const from = (typeof input.from === "string" && input.from.trim() ? input.from.trim() : "user").slice(0, 64);
    const kind: SwarmMessageKind = input.kind ?? "update";
    const parsedMentions = parseSwarmMentions(text, rec.board.workers);
    const mergedMentions = [...new Set([...(input.mentions ?? []), ...parsedMentions])];
    const nextSeq = rec.board.lastSeq + 1;
    const message: SwarmMessage = {
      seq: nextSeq,
      from,
      mentions: mergedMentions,
      text,
      createdAt: nowIso,
      kind,
      ...(input.workerId ? { workerId: input.workerId } : {}),
    };
    rec.board.lastSeq = nextSeq;
    rec.board.messages.push(message);
    if (rec.board.messages.length > MAX_SWARM_MESSAGES) {
      rec.board.messages = rec.board.messages.slice(-MAX_SWARM_MESSAGES);
    }
    return message;
  }

  function createBoard(input: CreateSwarmBoardInput): SwarmBoard {
    const goal = typeof input.goal === "string" ? input.goal.trim() : "";
    if (!goal) {
      throw new SwarmStoreError("invalid-input", 400, "Swarm 目标描述不能为空");
    }
    const allowEmptyPlanning = input.initialStatus === "planning";
    if (!Array.isArray(input.workers) || (!allowEmptyPlanning && input.workers.length === 0)) {
      throw new SwarmStoreError("invalid-input", 400, "至少需要配置 1 个 Worker");
    }
    if (input.workers.length > SWARM_MAX_WORKERS) {
      throw new SwarmStoreError("invalid-input", 400, `单个 Swarm 最多支持 ${SWARM_MAX_WORKERS} 个 Worker`);
    }

    const nowMs = nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const id = input.id ? validateSwarmId(input.id) : generateSwarmId(nowMs);
    return withLockedBoard(id, () => {
    if (existsSync(resolveBoardFilePath(id))) {
      throw new SwarmStoreError("already-exists", 409, `Swarm 看板已存在：${id}`);
    }

    const defaultIsolation: SwarmIsolationMode = input.defaultIsolation === "shared" ? "shared" : "worktree";
    const maxConcurrency = clampSwarmConcurrency(input.maxConcurrency, SWARM_DEFAULT_CONCURRENCY);
    const runtime: SwarmBoardRuntimeMetadata = {
      ...(input.cwd?.trim() ? { cwd: path.resolve(input.cwd.trim()) } : {}),
      workerWorktreePaths: {},
    };
    const redactPaths = collectRedactPaths(runtime);

    const defaultExecutionEngine: SwarmWorkerExecutionEngine | undefined =
      input.executionEngine === "codex" || input.executionEngine === "acp" || input.executionEngine === "pi" ? input.executionEngine : undefined;
    const defaultCodexConnectionId =
      typeof input.codexConnectionId === "string" && input.codexConnectionId.trim()
        ? input.codexConnectionId.trim().slice(0, 128)
        : undefined;
    const defaultExecutionBackend: SwarmExecutionBackend | undefined =
      input.executionBackend === "durable"
        ? "durable"
        : input.executionBackend === "subagent"
          ? "subagent"
          : undefined;
    const autoResume = typeof input.autoResume === "boolean" ? input.autoResume : true;
    const maxAutoResumes =
      typeof input.maxAutoResumes === "number" && Number.isFinite(input.maxAutoResumes) && input.maxAutoResumes >= 1
        ? Math.min(10, Math.floor(input.maxAutoResumes))
        : undefined;
    const cleanRoleModels = sanitizeSwarmRoleModels(input.roleModels);
    const { workers: rawWorkers, tasks } = buildNormalizedWorkersAndTasks({
      specs: input.workers,
      goal,
      defaultIsolation,
      defaultExecutionEngine,
      defaultCodexConnectionId,
      defaultExecutionBackend,
      roleModels: cleanRoleModels,
      redactPaths,
      nowIso,
    });

    const title = sanitizeSwarmText(
      input.title?.trim() || goal.split(/\r?\n/, 1)[0] || "多 Agent 协作任务",
      { maxChars: MAX_TITLE_CHARS, redactPaths, preserveNewlines: false },
    );
    const workspaceLabel = runtime.cwd ? path.basename(runtime.cwd) || undefined : undefined;

    const initialText = sanitizeSwarmText(
      input.initialMessage?.trim()
        || (allowEmptyPlanning && rawWorkers.length === 0
          ? `正在只读侦察工作区并自动拆解协作 DAG：${title}`
          : `已创建协作看板（${rawWorkers.length} 个 Worker，最大并发 ${maxConcurrency}）：${title}`),
      { maxChars: MAX_MESSAGE_TEXT_CHARS, redactPaths },
    );

    const firstMessage: SwarmMessage = {
      seq: 1,
      from: "coordinator",
      mentions: parseSwarmMentions(initialText, rawWorkers),
      text: initialText,
      createdAt: nowIso,
      kind: "brief",
    };

    const board: SwarmBoard = {
      version: SWARM_BOARD_VERSION,
      id,
      title,
      goal: sanitizeSwarmText(goal, { maxChars: MAX_GOAL_CHARS, redactPaths }),
      ...(input.parentSessionId?.trim() ? { parentSessionId: input.parentSessionId.trim() } : {}),
      ...(workspaceLabel ? { workspaceLabel } : {}),
      isGitRepo: Boolean(input.isGitRepo),
      baseBranch: input.baseBranch ?? null,
      status: input.initialStatus ?? "idle",
      ...(input.planMode ? { planMode: input.planMode } : {}),
      ...(input.planSummary?.trim()
        ? { planSummary: sanitizeSwarmText(input.planSummary, { maxChars: MAX_SUMMARY_CHARS, redactPaths, preserveNewlines: false }) }
        : {}),
      autoResume,
      ...(maxAutoResumes !== undefined ? { maxAutoResumes } : {}),
      maxConcurrency,
      defaultIsolation,
      ...(defaultExecutionEngine ? { executionEngine: defaultExecutionEngine } : {}),
      ...(defaultCodexConnectionId ? { codexConnectionId: defaultCodexConnectionId } : {}),
      ...(defaultExecutionBackend ? { executionBackend: defaultExecutionBackend } : {}),
      ...(typeof input.maxTotalCostUsd === "number" && Number.isFinite(input.maxTotalCostUsd) && input.maxTotalCostUsd > 0 ? { maxTotalCostUsd: input.maxTotalCostUsd } : {}),
      ...(typeof input.maxTotalTokens === "number" && Number.isFinite(input.maxTotalTokens) && input.maxTotalTokens > 0 ? { maxTotalTokens: Math.floor(input.maxTotalTokens) } : {}),
      ...(cleanRoleModels ? { roleModels: cleanRoleModels } : {}),
      workers: rawWorkers,
      tasks,
      messages: [firstMessage],
      lastSeq: 1,
      merges: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const record: StoredSwarmBoardRecord = {
      version: SWARM_BOARD_VERSION,
      board,
      runtime,
    };
    writeStoredRecord(record);

    const publicBoard = toPublicSwarmBoard(record);
    emitSwarmBoardEvent({
      type: "board_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      board: publicBoard,
    });
    return publicBoard;
    });
  }

  function listBoards(filter?: { parentSessionId?: string }): SwarmBoardSummary[] {
    const dir = getBoardsDir();
    if (!existsSync(dir)) return [];
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return [];
    }

    const summaries: SwarmBoardSummary[] = [];
    const seenIds = new Set<string>();
    for (const entry of entries) {
      if (!entry.endsWith(".json") || entry.startsWith(".")) continue;
      const swarmId = entry.slice(0, -".json".length);
      if (!isValidSwarmId(swarmId)) continue;
      seenIds.add(swarmId);
      const filePath = path.resolve(dir, entry);
      let mtimeMs = -1;
      let size = -1;
      try {
        const st = statSync(filePath);
        mtimeMs = st.mtimeMs;
        size = st.size;
      } catch {
        boardSummaryCache.delete(swarmId);
        continue;
      }
      const cached = boardSummaryCache.get(swarmId);
      if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
        if (filter?.parentSessionId && cached.parentSessionId !== filter.parentSessionId) {
          continue;
        }
        summaries.push({ ...cached.summary });
        continue;
      }
      const rec = readStoredRecord(swarmId);
      if (!rec) {
        boardSummaryCache.delete(swarmId);
        continue;
      }
      const publicBoard = toPublicSwarmBoard(rec);
      const summary = summarizeSwarmBoard(publicBoard);
      boardSummaryCache.set(swarmId, {
        mtimeMs,
        size,
        parentSessionId: publicBoard.parentSessionId,
        summary,
      });
      if (filter?.parentSessionId && publicBoard.parentSessionId !== filter.parentSessionId) {
        continue;
      }
      summaries.push({ ...summary });
    }
    if (boardSummaryCache.size > seenIds.size) {
      for (const cachedId of boardSummaryCache.keys()) {
        if (!seenIds.has(cachedId)) boardSummaryCache.delete(cachedId);
      }
    }

    summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return summaries;
  }

  function getBoard(swarmId: string): SwarmBoard | null {
    const rec = readStoredRecord(swarmId);
    return rec ? toPublicSwarmBoard(rec) : null;
  }

  function getStoredRecord(swarmId: string): StoredSwarmBoardRecord | null {
    return readStoredRecord(swarmId);
  }

  function deleteBoard(swarmId: string): boolean {
    const safeId = validateSwarmId(swarmId);
    const filePath = resolveBoardFilePath(safeId);
    if (!existsSync(filePath)) return false;
    try {
      unlinkSync(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw new SwarmStoreError("io-error", 500, "删除 Swarm 看板失败");
    }
    boardSummaryCache.delete(safeId);
    emitSwarmBoardEvent({
      type: "board_deleted",
      swarmId: safeId,
      seq: 0,
      timestamp: new Date(nowFn()).toISOString(),
    });
    return true;
  }

  function updateBoardStatus(
    swarmId: string,
    status: SwarmBoardStatus,
    extra?: { isGitRepo?: boolean; baseBranch?: string | null; completedAt?: string; lastCheckpointRef?: string },
  ): SwarmBoard {
    const rec = requireStoredRecord(swarmId);
    const nowIso = new Date(nowFn()).toISOString();
    rec.board.status = status;
    if (extra?.isGitRepo !== undefined) rec.board.isGitRepo = extra.isGitRepo;
    if (extra?.baseBranch !== undefined) rec.board.baseBranch = extra.baseBranch;
    if (extra?.completedAt !== undefined) rec.board.completedAt = extra.completedAt;
    if (extra?.lastCheckpointRef !== undefined) rec.board.lastCheckpointRef = extra.lastCheckpointRef;
    rec.board.updatedAt = nowIso;
    writeStoredRecord(rec);

    const publicBoard = toPublicSwarmBoard(rec);
    emitSwarmBoardEvent({
      type: "board_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      board: publicBoard,
    });
    return publicBoard;
  }

  function addWorker(
    swarmId: string,
    input: CreateSwarmWorkerInput & {
      effectiveIsolation?: SwarmIsolationMode;
      worktreeBranch?: string;
    },
  ): { board: SwarmBoard; worker: SwarmWorker; task: SwarmTaskCard } {
    const rec = requireStoredRecord(swarmId);
    if (rec.board.workers.length >= SWARM_MAX_WORKERS) {
      throw new SwarmStoreError("invalid-input", 400, `单个 Swarm 最多支持 ${SWARM_MAX_WORKERS} 个 Worker`);
    }

    const rawName = typeof input.name === "string" ? input.name.trim() : "";
    if (!rawName) {
      throw new SwarmStoreError("invalid-input", 400, "Worker 名称不能为空");
    }

    const workerId = normalizeWorkerSlug(input.id?.trim() || rawName, rec.board.workers.length);
    const lowerId = workerId.toLowerCase();
    const lowerName = rawName.toLowerCase();
    const duplicate = rec.board.workers.find(
      (w) => w.id.toLowerCase() === lowerId || w.name.toLowerCase() === lowerName,
    );
    if (duplicate) {
      throw new SwarmStoreError("already-exists", 409, `Worker 标识或名称重复：${rawName}`);
    }

    const redactPaths = collectRedactPaths(rec.runtime);
    const nowIso = new Date(nowFn()).toISOString();
    const aliasToId = new Map<string, string>();
    for (const existing of rec.board.workers) {
      aliasToId.set(existing.id.toLowerCase(), existing.id);
      aliasToId.set(existing.name.toLowerCase(), existing.id);
    }

    const normalizedNeeds: string[] = [];
    const seenNeed = new Set<string>();
    for (const rawNeed of input.needs ?? []) {
      const trimmed = String(rawNeed).trim();
      if (!trimmed) continue;
      const resolved = aliasToId.get(trimmed.toLowerCase()) ?? trimmed;
      if (!seenNeed.has(resolved)) {
        seenNeed.add(resolved);
        normalizedNeeds.push(resolved);
      }
    }

    const taskText = typeof input.task === "string" && input.task.trim() ? input.task.trim() : rec.board.goal;
    const onUpstreamFailure: SwarmUpstreamFailurePolicy =
      input.onUpstreamFailure === "continue" ? "continue" : "skip";
    const isolation: SwarmIsolationMode =
      input.isolation === "shared" || input.isolation === "worktree"
        ? input.isolation
        : rec.board.defaultIsolation;
    const gateCommand = typeof input.gateCommand === "string" && input.gateCommand.trim()
      ? input.gateCommand.trim().slice(0, 1024)
      : undefined;
    const gateExpect = typeof input.gateExpect === "string" && input.gateExpect.trim()
      ? input.gateExpect.trim().slice(0, 512)
      : undefined;
    const gateTimeoutMs =
      typeof input.gateTimeoutMs === "number" && Number.isFinite(input.gateTimeoutMs) && input.gateTimeoutMs >= 500
        ? Math.min(SWARM_MAX_GATE_TIMEOUT_MS, Math.floor(input.gateTimeoutMs))
        : gateCommand
          ? SWARM_DEFAULT_GATE_TIMEOUT_MS
          : undefined;
    const maxGateRepairs =
      typeof input.maxGateRepairs === "number" && Number.isFinite(input.maxGateRepairs)
        ? Math.max(0, Math.min(SWARM_MAX_GATE_REPAIRS, Math.floor(input.maxGateRepairs)))
        : SWARM_MAX_GATE_REPAIRS;
    const executionEngine = input.executionEngine ?? rec.board.executionEngine;
    const codexConnectionId = input.codexConnectionId?.trim() || rec.board.codexConnectionId;
    const executionBackend = input.executionBackend ?? rec.board.executionBackend;

    const newWorker: SwarmWorker = {
      id: workerId,
      name: rawName,
      role: (input.role?.trim() || rawName).slice(0, 80),
      task: sanitizeSwarmText(taskText, { maxChars: MAX_TASK_CHARS, redactPaths }),
      status: "waiting",
      outcome: "pending",
      needs: normalizedNeeds,
      onUpstreamFailure,
      isolation,
      ...(input.effectiveIsolation ? { effectiveIsolation: input.effectiveIsolation } : {}),
      ...(input.worktreeBranch ? { worktreeBranch: input.worktreeBranch } : {}),
      ...(gateCommand ? { gateCommand } : {}),
      ...(gateExpect ? { gateExpect } : {}),
      ...(gateTimeoutMs ? { gateTimeoutMs } : {}),
      gateRepairs: 0,
      maxGateRepairs,
      ...(executionEngine ? { executionEngine } : {}),
      ...(codexConnectionId ? { codexConnectionId } : {}),
      ...(executionBackend ? { executionBackend } : {}),
      ...(input.spawnedByWorkerId?.trim() ? { spawnedByWorkerId: input.spawnedByWorkerId.trim() } : {}),
      ...(input.rolePreset?.trim() ? { rolePreset: input.rolePreset.trim() } : {}),
      ...(input.profile?.trim() ? { profile: input.profile.trim() } : {}),
      ...(input.model?.trim() ? { model: input.model.trim() } : {}),
      updatedAt: nowIso,
    };

    const newTask: SwarmTaskCard = {
      id: `task-${workerId}`,
      workerId,
      title: `${newWorker.name}: ${newWorker.role}`,
      description: newWorker.task,
      status: "pending",
      needs: [...normalizedNeeds],
      assignee: newWorker.name,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    rec.board.workers.push(newWorker);
    rec.board.tasks.push(newTask);
    rec.board.updatedAt = nowIso;

    writeStoredRecord(rec);
    const publicBoard = toPublicSwarmBoard(rec);
    const publicWorker = publicBoard.workers.find((w) => w.id === workerId)!;
    const publicTask = publicBoard.tasks.find((t) => t.id === newTask.id)!;

    emitSwarmBoardEvent({
      type: "worker_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      worker: publicWorker,
      board: publicBoard,
    });

    return { board: publicBoard, worker: publicWorker, task: publicTask };
  }

  function updateWorker(
    swarmId: string,
    workerIdOrName: string,
    patch: UpdateWorkerPatch,
    updateOptions?: { forceTransition?: boolean },
  ): { board: SwarmBoard; worker: SwarmWorker } {
    const rec = requireStoredRecord(swarmId);
    const worker = findWorker(rec.board, workerIdOrName);
    if (!worker) {
      throw new SwarmStoreError("not-found", 404, `未找到指定 Worker：${workerIdOrName}`);
    }

    if (patch.status !== undefined && !updateOptions?.forceTransition) {
      const allowed = ALLOWED_WORKER_TRANSITIONS[worker.status];
      if (!allowed?.has(patch.status)) {
        throw new SwarmStoreError(
          "invalid-transition",
          409,
          `不允许将 Worker(${worker.name}) 状态从 ${worker.status} 迁移到 ${patch.status}`,
        );
      }
    }

    const redactPaths = collectRedactPaths(rec.runtime);
    const nowIso = new Date(nowFn()).toISOString();

    if (patch.status !== undefined) worker.status = patch.status;
    if (patch.outcome !== undefined) worker.outcome = patch.outcome;
    if (patch.task !== undefined) {
      worker.task = sanitizeSwarmText(patch.task, { maxChars: MAX_TASK_CHARS, redactPaths });
    }
    if (patch.model !== undefined) {
      if (patch.model === null || !patch.model.trim()) {
        delete worker.model;
      } else {
        worker.model = patch.model.replace(/[\u0000-\u001f\u007f]+/g, "").trim().slice(0, 160);
      }
    }
    if (patch.effectiveIsolation !== undefined) worker.effectiveIsolation = patch.effectiveIsolation;
    if (patch.worktreeBranch !== undefined) worker.worktreeBranch = patch.worktreeBranch;
    if (patch.gateRepairs !== undefined) worker.gateRepairs = Math.max(0, Math.floor(patch.gateRepairs));
    if (patch.gateResult !== undefined) {
      if (patch.gateResult === null) {
        delete worker.gateResult;
      } else {
        worker.gateResult = sanitizeGateResult(patch.gateResult, redactPaths);
      }
    }
    if (patch.artifact !== undefined) {
      if (patch.artifact === null) {
        delete worker.artifact;
      } else {
        worker.artifact = sanitizeWorkerArtifact(patch.artifact, redactPaths);
        // Any previously verified worker bound to this worker's old headSha becomes stale immediately.
        for (const candidate of rec.board.workers) {
          const boundSha = candidate.verifiedArtifactShas?.[worker.id];
          if (boundSha && boundSha !== worker.artifact.headSha && candidate.verificationState === "verified") {
            candidate.verificationState = "stale";
            if (candidate.outcome === "passed") {
              candidate.outcome = "unverified";
            }
            candidate.updatedAt = nowIso;
          }
        }
      }
    }
    if (patch.verificationState !== undefined) worker.verificationState = patch.verificationState;
    if (patch.verificationEvidence !== undefined) worker.verificationEvidence = patch.verificationEvidence;
    if (patch.verifiedArtifactShas !== undefined) {
      if (patch.verifiedArtifactShas === null) {
        delete worker.verifiedArtifactShas;
      } else {
        worker.verifiedArtifactShas = sanitizeVerifiedArtifactShas(patch.verifiedArtifactShas);
      }
    }
    if (patch.subagentSessionId !== undefined) {
      if (patch.subagentSessionId === null) delete worker.subagentSessionId;
      else worker.subagentSessionId = patch.subagentSessionId;
    }
    if (patch.structuredOutput !== undefined) {
      if (patch.structuredOutput === null) delete worker.structuredOutput;
      else worker.structuredOutput = patch.structuredOutput;
    }
    if (patch.executionEngine !== undefined) worker.executionEngine = patch.executionEngine;
    if (patch.codexConnectionId !== undefined) {
      if (patch.codexConnectionId === null || !patch.codexConnectionId.trim()) delete worker.codexConnectionId;
      else worker.codexConnectionId = patch.codexConnectionId.trim().slice(0, 128);
    }
    if (patch.executionBackend !== undefined) worker.executionBackend = patch.executionBackend;
    if (patch.durableConversationId !== undefined) {
      if (patch.durableConversationId === null) delete worker.durableConversationId;
      else worker.durableConversationId = patch.durableConversationId;
    }
    if (patch.durableSessionId !== undefined) {
      if (patch.durableSessionId === null) delete worker.durableSessionId;
      else worker.durableSessionId = patch.durableSessionId;
    }
    if (patch.activeDurableRequestId !== undefined) {
      if (patch.activeDurableRequestId === null) delete (worker as { activeDurableRequestId?: string }).activeDurableRequestId;
      else (worker as { activeDurableRequestId?: string }).activeDurableRequestId = patch.activeDurableRequestId;
    }
    if (patch.pendingDecision !== undefined) {
      if (patch.pendingDecision === null) {
        delete worker.pendingDecision;
      } else {
        worker.pendingDecision = {
          question: sanitizeSwarmText(patch.pendingDecision.question, { maxChars: 600, redactPaths }),
          ...(Array.isArray(patch.pendingDecision.options)
            ? {
                options: patch.pendingDecision.options
                  .map((opt) => sanitizeSwarmText(String(opt), { maxChars: 160, redactPaths, preserveNewlines: false }))
                  .filter(Boolean),
              }
            : {}),
          requestedAt: patch.pendingDecision.requestedAt,
          ...(patch.pendingDecision.resolvedAt ? { resolvedAt: patch.pendingDecision.resolvedAt } : {}),
          ...(patch.pendingDecision.answer !== undefined
            ? { answer: sanitizeSwarmText(patch.pendingDecision.answer, { maxChars: 600, redactPaths }) }
            : {}),
          ...(patch.pendingDecision.resolvedBy ? { resolvedBy: patch.pendingDecision.resolvedBy } : {}),
        };
      }
    }
    if (patch.summary !== undefined) {
      if (patch.summary === null) delete worker.summary;
      else worker.summary = sanitizeSwarmText(patch.summary, { maxChars: MAX_SUMMARY_CHARS, redactPaths });
    }
    if (patch.error !== undefined) {
      if (patch.error === null) delete worker.error;
      else {
        worker.error = sanitizeSwarmText(patch.error, {
          maxChars: MAX_SUMMARY_CHARS,
          redactPaths,
          preserveNewlines: false,
        });
      }
    }
    if (patch.merged !== undefined) worker.merged = patch.merged;
    if (patch.mergedAt !== undefined) {
      if (patch.mergedAt === null) delete worker.mergedAt;
      else worker.mergedAt = patch.mergedAt;
    }
    if (patch.cleanedUp !== undefined) worker.cleanedUp = patch.cleanedUp;
    if (patch.startedAt !== undefined) {
      if (patch.startedAt === null) delete worker.startedAt;
      else worker.startedAt = patch.startedAt;
    }
    if (patch.completedAt !== undefined) {
      if (patch.completedAt === null) delete worker.completedAt;
      else worker.completedAt = patch.completedAt;
    }
    if (patch.usage !== undefined) {
      if (patch.usage === null) delete worker.usage;
      else worker.usage = { ...patch.usage };
    }
    worker.updatedAt = nowIso;
    rec.board.updatedAt = nowIso;

    writeStoredRecord(rec);
    const publicBoard = toPublicSwarmBoard(rec);
    const publicWorker = publicBoard.workers.find((w) => w.id === worker.id)!;

    emitSwarmBoardEvent({
      type: "worker_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      worker: publicWorker,
      board: publicBoard,
    });
    return { board: publicBoard, worker: publicWorker };
  }

  function updateTask(
    swarmId: string,
    taskIdOrWorkerId: string,
    patch: UpdateTaskPatch,
    updateOptions?: { forceTransition?: boolean },
  ): { board: SwarmBoard; task: SwarmTaskCard } {
    const rec = requireStoredRecord(swarmId);
    const task = findTask(rec.board, taskIdOrWorkerId);
    if (!task) {
      throw new SwarmStoreError("not-found", 404, `未找到指定任务卡：${taskIdOrWorkerId}`);
    }

    if (patch.status !== undefined && !updateOptions?.forceTransition) {
      const allowed = ALLOWED_TASK_TRANSITIONS[task.status];
      if (!allowed?.has(patch.status)) {
        throw new SwarmStoreError(
          "invalid-transition",
          409,
          `不允许将任务卡(${task.id}) 状态从 ${task.status} 迁移到 ${patch.status}`,
        );
      }
    }

    const redactPaths = collectRedactPaths(rec.runtime);
    const nowIso = new Date(nowFn()).toISOString();
    if (patch.status !== undefined) task.status = patch.status;
    if (patch.assignee !== undefined) task.assignee = patch.assignee;
    if (patch.summary !== undefined) {
      task.summary = sanitizeSwarmText(patch.summary, { maxChars: MAX_SUMMARY_CHARS, redactPaths });
    }
    task.updatedAt = nowIso;
    rec.board.updatedAt = nowIso;

    writeStoredRecord(rec);
    const publicBoard = toPublicSwarmBoard(rec);
    const publicTask = publicBoard.tasks.find((t) => t.id === task.id)!;

    emitSwarmBoardEvent({
      type: "task_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      task: publicTask,
      board: publicBoard,
    });
    return { board: publicBoard, task: publicTask };
  }

  function appendMessage(
    swarmId: string,
    input: AppendMessageInput,
  ): { board: SwarmBoard; message: SwarmMessage } {
    const rec = requireStoredRecord(swarmId);
    const redactPaths = collectRedactPaths(rec.runtime);
    const nowIso = new Date(nowFn()).toISOString();
    const message = pushMessageToRecord(rec, input, nowIso, redactPaths);
    rec.board.updatedAt = nowIso;

    writeStoredRecord(rec);
    const publicBoard = toPublicSwarmBoard(rec);
    const publicMessage = publicBoard.messages[publicBoard.messages.length - 1] ?? message;

    emitSwarmBoardEvent({
      type: "message_posted",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      message: publicMessage,
      board: publicBoard,
    });
    return { board: publicBoard, message: publicMessage };
  }

  function recordMerge(swarmId: string, mergeRecord: SwarmMergeRecord, checkpointRef?: string): SwarmBoard {
    const rec = requireStoredRecord(swarmId);
    const nowIso = new Date(nowFn()).toISOString();
    rec.board.merges = [...(rec.board.merges ?? []), { ...mergeRecord }];
    if (checkpointRef) {
      rec.board.lastCheckpointRef = checkpointRef;
    }
    rec.board.updatedAt = nowIso;
    writeStoredRecord(rec);

    const publicBoard = toPublicSwarmBoard(rec);
    emitSwarmBoardEvent({
      type: "board_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      board: publicBoard,
    });
    return publicBoard;
  }

  function setWorkerRuntimePath(swarmId: string, workerId: string, worktreePath: string): void {
    const rec = requireStoredRecord(swarmId);
    rec.runtime.workerWorktreePaths[workerId] = path.resolve(worktreePath);
    writeStoredRecord(rec);
  }

  function clearWorkerRuntimePath(swarmId: string, workerId: string): void {
    const rec = readStoredRecord(swarmId);
    if (!rec) return;
    if (workerId in rec.runtime.workerWorktreePaths) {
      delete rec.runtime.workerWorktreePaths[workerId];
      writeStoredRecord(rec);
    }
  }

  function replaceBoardPlan(swarmId: string, input: ReplaceBoardPlanInput): SwarmBoard {
    if (!Array.isArray(input.workers) || input.workers.length === 0) {
      throw new SwarmStoreError("invalid-input", 400, "规划结果至少需要包含 1 个 Worker");
    }
    if (input.workers.length > SWARM_MAX_WORKERS) {
      throw new SwarmStoreError("invalid-input", 400, `单个 Swarm 最多支持 ${SWARM_MAX_WORKERS} 个 Worker`);
    }

    const rec = requireStoredRecord(swarmId);
    const redactPaths = collectRedactPaths(rec.runtime);
    const nowIso = new Date(nowFn()).toISOString();
    const cleanRoleModels = input.roleModels !== undefined
      ? sanitizeSwarmRoleModels(input.roleModels)
      : rec.board.roleModels;
    const { workers, tasks } = buildNormalizedWorkersAndTasks({
      specs: input.workers,
      goal: rec.board.goal,
      defaultIsolation: rec.board.defaultIsolation,
      defaultExecutionEngine: rec.board.executionEngine,
      defaultCodexConnectionId: rec.board.codexConnectionId,
      defaultExecutionBackend: rec.board.executionBackend,
      roleModels: cleanRoleModels,
      redactPaths,
      nowIso,
    });

    if (cleanRoleModels) {
      rec.board.roleModels = cleanRoleModels;
    }
    rec.board.workers = workers;
    rec.board.tasks = tasks;
    if (input.planMode !== undefined) rec.board.planMode = input.planMode;
    if (input.planSummary !== undefined) {
      rec.board.planSummary = sanitizeSwarmText(input.planSummary, {
        maxChars: MAX_SUMMARY_CHARS,
        redactPaths,
        preserveNewlines: false,
      });
    }
    if (input.status !== undefined) rec.board.status = input.status;
    if (input.isGitRepo !== undefined) rec.board.isGitRepo = input.isGitRepo;
    if (input.baseBranch !== undefined) rec.board.baseBranch = input.baseBranch;
    if (input.messageText?.trim()) {
      pushMessageToRecord(
        rec,
        {
          from: "coordinator",
          kind: input.messageKind ?? "brief",
          text: input.messageText,
        },
        nowIso,
        redactPaths,
      );
    }
    rec.board.updatedAt = nowIso;

    writeStoredRecord(rec);
    const publicBoard = toPublicSwarmBoard(rec);
    emitSwarmBoardEvent({
      type: "board_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      board: publicBoard,
    });
    return publicBoard;
  }

  function markBoardInterrupted(swarmId: string, reason = "服务重启导致执行中断"): SwarmBoard {
    const rec = requireStoredRecord(swarmId);
    if (rec.board.status !== "running" && rec.board.status !== "planning") {
      return toPublicSwarmBoard(rec);
    }

    const redactPaths = collectRedactPaths(rec.runtime);
    const nowIso = new Date(nowFn()).toISOString();
    const cleanReason = sanitizeSwarmText(reason.trim() || "服务重启导致执行中断", {
      maxChars: MAX_SUMMARY_CHARS,
      redactPaths,
      preserveNewlines: false,
    });
    const workerTip = "服务重启导致执行中断，可点击「恢复执行」从断点续跑";
    const taskByWorkerId = new Map(rec.board.tasks.map((t) => [t.workerId, t]));

    for (const worker of rec.board.workers) {
      if (worker.status === "done") continue;
      if (worker.status === "working" || worker.status === "waiting_decision") {
        worker.status = "blocked";
        worker.outcome = "blocked";
        delete worker.pendingDecision;
        worker.error = workerTip;
        worker.updatedAt = nowIso;
        const task = taskByWorkerId.get(worker.id);
        if (task) {
          task.status = "blocked";
          task.summary = workerTip;
          task.updatedAt = nowIso;
        }
      }
    }

    rec.board.status = "interrupted";
    rec.board.interruptedAt = nowIso;
    rec.board.interruptedReason = cleanReason;
    rec.board.updatedAt = nowIso;

    pushMessageToRecord(
      rec,
      {
        from: "coordinator",
        kind: "system",
        text: `服务重启导致执行中断（${cleanReason}），已完成节点已保留，可点击「恢复执行」从断点续跑。`,
      },
      nowIso,
      redactPaths,
    );

    writeStoredRecord(rec);
    const publicBoard = toPublicSwarmBoard(rec);
    emitSwarmBoardEvent({
      type: "board_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      board: publicBoard,
    });
    return publicBoard;
  }

  function prepareBoardForResume(
    swarmId: string,
    resumeOptions: { nextStatus?: SwarmBoardStatus; messageText?: string; isAutoResume?: boolean } = {},
  ): SwarmBoard {
    const rec = requireStoredRecord(swarmId);
    if (rec.board.status === "running" || rec.board.status === "planning") {
      throw new SwarmStoreError("invalid-transition", 409, "Swarm 当前正在运行或规划中，无需恢复");
    }
    if (rec.board.status === "completed") {
      throw new SwarmStoreError("invalid-transition", 409, "Swarm 已全部完成，无需恢复执行");
    }
    if (rec.board.status === "idle") {
      throw new SwarmStoreError("invalid-transition", 409, "Swarm 尚未启动，请直接启动运行");
    }

    const redactPaths = collectRedactPaths(rec.runtime);
    const nowIso = new Date(nowFn()).toISOString();
    const taskByWorkerId = new Map(rec.board.tasks.map((t) => [t.workerId, t]));
    let preservedCount = 0;
    let resetCount = 0;

    for (const worker of rec.board.workers) {
      if (
        worker.status === "done"
        && (worker.outcome === "passed" || worker.outcome === "unverified")
        && worker.verificationState !== "stale"
      ) {
        preservedCount += 1;
        continue;
      }
      resetCount += 1;
      worker.status = "waiting";
      worker.outcome = "pending";
      worker.gateRepairs = 0;
      delete worker.gateResult;
      delete worker.pendingDecision;
      delete worker.error;
      delete worker.summary;
      delete worker.startedAt;
      delete worker.completedAt;
      delete worker.subagentSessionId;
      worker.updatedAt = nowIso;

      const task = taskByWorkerId.get(worker.id);
      if (task) {
        task.status = "pending";
        delete task.summary;
        task.updatedAt = nowIso;
      }
    }

    const nextCount = (rec.board.resumeCount ?? 0) + 1;
    const nextAutoCount = resumeOptions.isAutoResume ? (rec.board.autoResumeCount ?? 0) + 1 : rec.board.autoResumeCount;
    rec.board.status = resumeOptions.nextStatus ?? "running";
    rec.board.resumedAt = nowIso;
    rec.board.resumeCount = nextCount;
    if (typeof nextAutoCount === "number") {
      rec.board.autoResumeCount = nextAutoCount;
    }
    delete rec.board.completedAt;
    rec.board.updatedAt = nowIso;

    const defaultResumeMsg = resumeOptions.isAutoResume
      ? `服务重启后已自动从断点续跑（第 ${nextAutoCount} 次自动恢复，保留 ${preservedCount} 个已完成节点，待调度 ${resetCount} 个节点）。`
      : `已从断点恢复执行（第 ${nextCount} 次续跑，保留 ${preservedCount} 个已完成节点，待调度 ${resetCount} 个节点）。`;

    pushMessageToRecord(
      rec,
      {
        from: "coordinator",
        kind: "system",
        text: resumeOptions.messageText?.trim() || defaultResumeMsg,
      },
      nowIso,
      redactPaths,
    );

    writeStoredRecord(rec);
    const publicBoard = toPublicSwarmBoard(rec);
    emitSwarmBoardEvent({
      type: "board_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      board: publicBoard,
    });
    return publicBoard;
  }

  function prepareWorkerRerun(
    swarmId: string,
    workerIdOrName: string,
    rerunOptions: {
      instruction?: string;
      model?: string;
      cascadeDownstream?: boolean;
      requestedBy?: string;
    } = {},
  ): { board: SwarmBoard; worker: SwarmWorker; resetWorkerIds: string[]; staleWorkerIds: string[] } {
    const rec = requireStoredRecord(swarmId);
    if (rec.board.status === "planning") {
      throw new SwarmStoreError("invalid-transition", 409, "Swarm 正在规划 DAG 中，请稍后再局部重跑");
    }

    const target = findWorker(rec.board, workerIdOrName);
    if (!target) {
      throw new SwarmStoreError("not-found", 404, `未找到指定 Worker：${workerIdOrName}`);
    }
    if (target.status === "working" || target.status === "waiting_decision") {
      throw new SwarmStoreError(
        "invalid-transition",
        409,
        `Worker(${target.name}) 当前正在执行或等待决策（${target.status}），无法局部重跑`,
      );
    }

    const dependentsById = new Map<string, SwarmWorker[]>();
    for (const w of rec.board.workers) {
      for (const depId of w.needs) {
        const list = dependentsById.get(depId) ?? [];
        list.push(w);
        dependentsById.set(depId, list);
      }
    }

    const downstreamWorkers: SwarmWorker[] = [];
    const seenDownstream = new Set<string>();
    const queue = [...(dependentsById.get(target.id) ?? [])];
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (next.id === target.id || seenDownstream.has(next.id)) continue;
      seenDownstream.add(next.id);
      downstreamWorkers.push(next);
      for (const child of dependentsById.get(next.id) ?? []) {
        queue.push(child);
      }
    }

    const cascadeDownstream = rerunOptions.cascadeDownstream !== false;
    if (cascadeDownstream) {
      const busyChild = downstreamWorkers.find(
        (w) => w.status === "working" || w.status === "waiting_decision",
      );
      if (busyChild) {
        throw new SwarmStoreError(
          "invalid-transition",
          409,
          `下游节点 @${busyChild.name} 正在执行或等待决策，暂无法级联重跑`,
        );
      }
    }

    const redactPaths = collectRedactPaths(rec.runtime);
    const nowIso = new Date(nowFn()).toISOString();
    const taskByWorkerId = new Map(rec.board.tasks.map((t) => [t.workerId, t]));

    if (rerunOptions.model !== undefined) {
      const cleanedModel = rerunOptions.model.replace(/[\u0000-\u001f\u007f]+/g, "").trim().slice(0, 160);
      if (cleanedModel) {
        target.model = cleanedModel;
      } else {
        delete target.model;
      }
    }

    const extraInstruction = typeof rerunOptions.instruction === "string"
      ? sanitizeSwarmText(rerunOptions.instruction.trim(), { maxChars: 1500, redactPaths })
      : "";
    if (extraInstruction) {
      const marker = "[局部重跑补充指令]";
      const baseTask = target.task.split(marker)[0].trim();
      target.task = sanitizeSwarmText(
        `${baseTask}\n\n${marker}\n${extraInstruction}`,
        { maxChars: MAX_TASK_CHARS, redactPaths },
      );
    }

    const resetList = cascadeDownstream ? [target, ...downstreamWorkers] : [target];
    const resetWorkerIds: string[] = [];
    for (const w of resetList) {
      resetWorkerIds.push(w.id);
      w.status = "waiting";
      w.outcome = "pending";
      w.gateRepairs = 0;
      delete w.gateResult;
      delete w.pendingDecision;
      delete w.error;
      delete w.summary;
      delete w.startedAt;
      delete w.completedAt;
      delete w.subagentSessionId;
      delete w.durableSessionId;
      delete w.durableConversationId;
      delete (w as { activeDurableRequestId?: string }).activeDurableRequestId;
      delete w.artifact;
      delete w.verifiedArtifactShas;
      delete w.verificationState;
      delete w.verificationEvidence;
      w.merged = false;
      delete w.mergedAt;
      w.cleanedUp = false;
      w.updatedAt = nowIso;

      const t = taskByWorkerId.get(w.id);
      if (t) {
        t.status = "pending";
        delete t.summary;
        if (w.id === target.id) {
          t.description = w.task;
        }
        t.updatedAt = nowIso;
      }
    }

    // Any remaining workers binding their verifiedArtifactShas to reset workers become stale.
    const resetIdSet = new Set(resetWorkerIds);
    const staleWorkerIds: string[] = [];
    for (const w of rec.board.workers) {
      if (resetIdSet.has(w.id)) continue;
      const referencesReset =
        seenDownstream.has(w.id)
        || (w.verifiedArtifactShas && Object.keys(w.verifiedArtifactShas).some((k) => resetIdSet.has(k)));
      if (!referencesReset) continue;
      if (w.status === "done") {
        w.verificationState = "stale";
        if (w.outcome === "passed") {
          w.outcome = "unverified";
        }
        w.updatedAt = nowIso;
        staleWorkerIds.push(w.id);
      }
    }

    rec.board.status = "running";
    delete rec.board.completedAt;
    rec.board.updatedAt = nowIso;

    const actor = rerunOptions.requestedBy?.trim() || "user";
    const cascadeSuffix = cascadeDownstream && downstreamWorkers.length > 0
      ? `（级联重置下游 ${downstreamWorkers.map((w) => `@${w.name}`).join("、")}）`
      : staleWorkerIds.length > 0
        ? `（下游 ${staleWorkerIds.length} 个已验收节点已标记为过期 stale）`
        : "";
    pushMessageToRecord(
      rec,
      {
        from: actor,
        kind: "system",
        workerId: target.id,
        mentions: [target.name],
        text: `已发起对 @${target.name} 的局部重跑${target.model ? `（模型 ${target.model}）` : ""}${cascadeSuffix}${extraInstruction ? `：${extraInstruction}` : ""}。`,
      },
      nowIso,
      redactPaths,
    );

    writeStoredRecord(rec);
    const publicBoard = toPublicSwarmBoard(rec);
    const publicWorker = publicBoard.workers.find((w) => w.id === target.id)!;
    emitSwarmBoardEvent({
      type: "board_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      board: publicBoard,
    });
    return { board: publicBoard, worker: publicWorker, resetWorkerIds, staleWorkerIds };
  }

  function recordConflictResolution(
    swarmId: string,
    record: SwarmResolvedConflictRecord,
  ): SwarmBoard {
    const rec = requireStoredRecord(swarmId);
    const nowIso = new Date(nowFn()).toISOString();
    rec.board.resolvedConflicts = {
      ...(rec.board.resolvedConflicts ?? {}),
      [record.filePath]: { ...record },
    };
    if (record.checkpointRef) {
      rec.board.lastCheckpointRef = record.checkpointRef;
    }
    rec.board.updatedAt = nowIso;
    writeStoredRecord(rec);
    const publicBoard = toPublicSwarmBoard(rec);
    emitSwarmBoardEvent({
      type: "board_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      board: publicBoard,
    });
    return publicBoard;
  }

  function updateBoardCheckpointRef(swarmId: string, checkpointRef: string): SwarmBoard {
    const rec = requireStoredRecord(swarmId);
    const nowIso = new Date(nowFn()).toISOString();
    rec.board.lastCheckpointRef = checkpointRef;
    rec.board.updatedAt = nowIso;
    writeStoredRecord(rec);
    const publicBoard = toPublicSwarmBoard(rec);
    emitSwarmBoardEvent({
      type: "board_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: nowIso,
      board: publicBoard,
    });
    return publicBoard;
  }

  function reloadBoardFromDisk(swarmId: string): SwarmBoard | null {
    const rec = readStoredRecord(swarmId);
    if (!rec) return null;
    const publicBoard = toPublicSwarmBoard(rec);
    emitSwarmBoardEvent({
      type: "board_updated",
      swarmId: publicBoard.id,
      seq: publicBoard.lastSeq,
      timestamp: new Date(nowFn()).toISOString(),
      board: publicBoard,
    });
    return publicBoard;
  }

  return {
    getBoardsDir,
    createBoard,
    listBoards,
    getBoard,
    getStoredRecord,
    deleteBoard: (...args: Parameters<typeof deleteBoard>) => withLockedBoard(args[0], () => deleteBoard(...args)),
    updateBoardStatus: (...args: Parameters<typeof updateBoardStatus>) => withLockedBoard(args[0], () => updateBoardStatus(...args)),
    replaceBoardPlan: (...args: Parameters<typeof replaceBoardPlan>) => withLockedBoard(args[0], () => replaceBoardPlan(...args)),
    markBoardInterrupted: (...args: Parameters<typeof markBoardInterrupted>) => withLockedBoard(args[0], () => markBoardInterrupted(...args)),
    prepareBoardForResume: (...args: Parameters<typeof prepareBoardForResume>) => withLockedBoard(args[0], () => prepareBoardForResume(...args)),
    prepareWorkerRerun: (...args: Parameters<typeof prepareWorkerRerun>) => withLockedBoard(args[0], () => prepareWorkerRerun(...args)),
    recordConflictResolution: (...args: Parameters<typeof recordConflictResolution>) => withLockedBoard(args[0], () => recordConflictResolution(...args)),
    updateBoardCheckpointRef: (...args: Parameters<typeof updateBoardCheckpointRef>) => withLockedBoard(args[0], () => updateBoardCheckpointRef(...args)),
    reloadBoardFromDisk,
    addWorker: (...args: Parameters<typeof addWorker>) => withLockedBoard(args[0], () => addWorker(...args)),
    updateWorker: (...args: Parameters<typeof updateWorker>) => withLockedBoard(args[0], () => updateWorker(...args)),
    updateTask: (...args: Parameters<typeof updateTask>) => withLockedBoard(args[0], () => updateTask(...args)),
    appendMessage: (...args: Parameters<typeof appendMessage>) => withLockedBoard(args[0], () => appendMessage(...args)),
    recordMerge: (...args: Parameters<typeof recordMerge>) => withLockedBoard(args[0], () => recordMerge(...args)),
    setWorkerRuntimePath: (...args: Parameters<typeof setWorkerRuntimePath>) => withLockedBoard(args[0], () => setWorkerRuntimePath(...args)),
    clearWorkerRuntimePath: (...args: Parameters<typeof clearWorkerRuntimePath>) => withLockedBoard(args[0], () => clearWorkerRuntimePath(...args)),
    claimBoardOwner: (swarmId: string, owner: SwarmBoardOwnerLease) =>
      withLockedBoard(swarmId, () => {
        const rec = requireStoredRecord(swarmId);
        const existing = rec.runtime.owner;
        if (
          existing
          && existing.instanceId !== owner.instanceId
          && isSwarmBoardOwnerAlive(existing, nowFn())
        ) {
          return { claimed: false, existingOwner: existing };
        }
        rec.runtime.owner = { ...owner };
        writeStoredRecord(rec);
        return { claimed: true };
      }),
    touchBoardOwner: (swarmId: string, instanceId: string) =>
      withLockedBoard(swarmId, () => {
        const rec = readStoredRecord(swarmId);
        if (!rec || !rec.runtime.owner || rec.runtime.owner.instanceId !== instanceId) {
          return false;
        }
        rec.runtime.owner.heartbeatAt = new Date(nowFn()).toISOString();
        writeStoredRecord(rec);
        return true;
      }),
    clearBoardOwner: (swarmId: string, instanceId: string) =>
      withLockedBoard(swarmId, () => {
        const rec = readStoredRecord(swarmId);
        if (!rec || !rec.runtime.owner || rec.runtime.owner.instanceId !== instanceId) {
          return false;
        }
        delete rec.runtime.owner;
        writeStoredRecord(rec);
        return true;
      }),
  };
}

export function getSwarmBoardStore(): SwarmBoardStore {
  const store = globalThis as Record<symbol, SwarmBoardStore | undefined>;
  let instance = store[SWARM_STORE_SYMBOL];
  if (!instance) {
    instance = createSwarmBoardStore();
    store[SWARM_STORE_SYMBOL] = instance;
  }
  return instance;
}
