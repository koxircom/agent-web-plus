/**
 * Lightweight swarm board list normalizer for initial chat shell paths.
 * Keeps `client-event-mux`, `swarm-presets`, and full board DAG helpers out of
 * the first-screen bundle.
 */

export const SWARM_API_BASE = "/api/swarm";
export const SWARM_MIN_CONCURRENCY = 1;
export const SWARM_MAX_CONCURRENCY = 6;

export type SwarmIsolationMode = "worktree" | "shared";
export type SwarmExecutionBackend = "subagent" | "durable";
export type SwarmWorkerExecutionEngine = "pi" | "codex" | "acp";

export type SwarmBoardStatus =
  | "idle"
  | "pending"
  | "planning"
  | "running"
  | "interrupted"
  | "done"
  | "completed"
  | "partial"
  | "partial_failed"
  | "failed"
  | "aborted"
  | "stopped";

export type SwarmPlanMode = "auto" | "chain" | "manual";

export interface SwarmBoardSummary {
  id: string;
  title: string;
  goal: string;
  parentSessionId?: string | null;
  workspaceLabel?: string;
  isGitRepo: boolean;
  baseBranch?: string;
  status: SwarmBoardStatus;
  planMode?: SwarmPlanMode;
  interruptedAt?: string;
  interruptedReason?: string;
  resumedAt?: string;
  resumeCount?: number;
  maxConcurrency: number;
  defaultIsolation: SwarmIsolationMode;
  executionEngine?: SwarmWorkerExecutionEngine;
  executionBackend?: SwarmExecutionBackend;
  autoResume?: boolean;
  autoResumeCount?: number;
  workerCount: number;
  activeWorkers: number;
  waitingDecisionWorkers?: number;
  workingWorkers?: number;
  unmergedWorkers?: number;
  unverifiedWorkers?: number;
  completedWorkers: number;
  failedWorkers: number;
  messageCount: number;
  lastSeq: number;
  createdAt: string | number;
  updatedAt: string | number;
  completedAt?: string | number | null;
}

const VALID_BOARD_STATUSES = new Set<SwarmBoardStatus>([
  "idle",
  "pending",
  "planning",
  "running",
  "interrupted",
  "done",
  "completed",
  "partial",
  "partial_failed",
  "failed",
  "aborted",
  "stopped",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return fallback;
}

function asTimestamp(value: unknown, fallback: string | number = ""): string | number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) return value;
  return fallback;
}

export function clampConcurrency(value: number): number {
  if (!Number.isFinite(value)) return 2;
  return Math.max(SWARM_MIN_CONCURRENCY, Math.min(SWARM_MAX_CONCURRENCY, Math.round(value)));
}

export function toEpochMs(value: string | number | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num)) return num < 1_000_000_000_000 ? num * 1000 : num;
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function summarizeWorkersAndMessages(item: Record<string, unknown>) {
  const workersRaw = Array.isArray(item.workers) ? item.workers : null;
  let workerCount = 0;
  let activeWorkers = 0;
  let waitingDecisionWorkers = 0;
  let workingWorkers = 0;
  let unmergedWorkers = 0;
  let unverifiedWorkers = 0;
  let completedWorkers = 0;
  let failedWorkers = 0;

  if (workersRaw) {
    for (const worker of workersRaw) {
      if (!isRecord(worker)) continue;
      workerCount += 1;
      const rawStatus = asString(worker.status, "waiting").toLowerCase();
      const rawOutcome = asString(worker.outcome, "pending").toLowerCase();
      const rawVerificationState = asString(worker.verificationState).toLowerCase();
      if (rawStatus === "working" || rawStatus === "waiting_decision") activeWorkers += 1;
      else if (rawStatus === "done") completedWorkers += 1;
      else if (rawStatus === "failed") failedWorkers += 1;
      if (rawStatus === "waiting_decision") waitingDecisionWorkers += 1;
      if (rawStatus === "working") workingWorkers += 1;
      if (rawOutcome === "unverified" || rawVerificationState === "stale") unverifiedWorkers += 1;
      const artifact = isRecord(worker.artifact) ? worker.artifact : null;
      const hasArtifactChanges = Boolean(
        artifact && (
          (Array.isArray(artifact.changedFiles) && artifact.changedFiles.length > 0)
          || asNonNegativeInt(artifact.commitCount, 0) > 0
        ),
      );
      if (
        worker.merged !== true
        && worker.cleanedUp !== true
        && rawStatus === "done"
        && (rawOutcome === "passed" || rawOutcome === "unverified" || rawOutcome === "pending")
        && hasArtifactChanges
      ) {
        unmergedWorkers += 1;
      }
      if (rawOutcome === "failed") failedWorkers += 1;
    }
  }

  const messagesRaw = Array.isArray(item.messages) ? item.messages : null;
  let messageCount = 0;
  let maxMessageSeq = 0;
  if (messagesRaw) {
    for (let i = 0; i < messagesRaw.length; i += 1) {
      const msg = messagesRaw[i];
      if (!isRecord(msg)) continue;
      messageCount += 1;
      const seq = asNonNegativeInt(msg.seq, i + 1);
      if (seq > maxMessageSeq) maxMessageSeq = seq;
    }
  }

  return {
    workerCount: workersRaw ? workerCount : asNonNegativeInt(item.workerCount, 0),
    activeWorkers: workersRaw ? activeWorkers : asNonNegativeInt(item.activeWorkers ?? item.workingCount, 0),
    waitingDecisionWorkers: workersRaw
      ? waitingDecisionWorkers
      : (typeof item.waitingDecisionWorkers === "number" ? asNonNegativeInt(item.waitingDecisionWorkers, 0) : undefined),
    workingWorkers: workersRaw
      ? workingWorkers
      : (typeof item.workingWorkers === "number" ? asNonNegativeInt(item.workingWorkers, 0) : undefined),
    unmergedWorkers: workersRaw
      ? unmergedWorkers
      : (typeof item.unmergedWorkers === "number" ? asNonNegativeInt(item.unmergedWorkers, 0) : undefined),
    unverifiedWorkers: workersRaw
      ? unverifiedWorkers
      : (typeof item.unverifiedWorkers === "number" ? asNonNegativeInt(item.unverifiedWorkers, 0) : undefined),
    completedWorkers: workersRaw ? completedWorkers : asNonNegativeInt(item.completedWorkers ?? item.doneCount, 0),
    failedWorkers: workersRaw ? failedWorkers : asNonNegativeInt(item.failedWorkers ?? item.failedCount, 0),
    messageCount: messagesRaw ? messageCount : asNonNegativeInt(item.messageCount, 0),
    lastSeq: asNonNegativeInt(item.lastSeq, maxMessageSeq),
  };
}

export function normalizeSwarmBoardSummary(rawItem: unknown): SwarmBoardSummary | null {
  if (!isRecord(rawItem)) return null;
  const item = isRecord(rawItem.swarm)
    ? rawItem.swarm
    : isRecord(rawItem.board)
      ? rawItem.board
      : rawItem;
  const id = asString(item.id).trim();
  if (!id) return null;

  const goal = asString(item.goal || item.prompt || item.description).trim();
  const title = asString(item.title || item.name).trim() || goal.slice(0, 48) || id;
  const rawStatus = asString(item.status, "idle").toLowerCase();
  const status: SwarmBoardStatus = VALID_BOARD_STATUSES.has(rawStatus as SwarmBoardStatus)
    ? (rawStatus as SwarmBoardStatus)
    : "idle";
  const counts = summarizeWorkersAndMessages(item);
  const parentSessionId = item.parentSessionId !== undefined
    ? (asString(item.parentSessionId) || null)
    : item.sessionId !== undefined
      ? (asString(item.sessionId) || null)
      : undefined;
  const completedAt = item.completedAt !== undefined
    ? (asTimestamp(item.completedAt) || null)
    : item.finishedAt !== undefined
      ? (asTimestamp(item.finishedAt) || null)
      : undefined;

  return {
    id,
    title,
    goal,
    ...(parentSessionId !== undefined ? { parentSessionId } : {}),
    ...(asString(item.workspaceLabel) ? { workspaceLabel: asString(item.workspaceLabel) } : {}),
    isGitRepo: typeof item.isGitRepo === "boolean" ? item.isGitRepo : true,
    ...(asString(item.baseBranch) ? { baseBranch: asString(item.baseBranch) } : {}),
    status,
    ...(item.planMode === "auto" || item.planMode === "chain" || item.planMode === "manual"
      ? { planMode: item.planMode }
      : {}),
    ...(asString(item.interruptedAt) ? { interruptedAt: asString(item.interruptedAt) } : {}),
    ...(asString(item.interruptedReason) ? { interruptedReason: asString(item.interruptedReason) } : {}),
    ...(asString(item.resumedAt) ? { resumedAt: asString(item.resumedAt) } : {}),
    ...(typeof item.resumeCount === "number" && Number.isFinite(item.resumeCount)
      ? { resumeCount: Math.max(0, Math.floor(item.resumeCount)) }
      : {}),
    maxConcurrency: clampConcurrency(
      typeof item.maxConcurrency === "number"
        ? item.maxConcurrency
        : typeof item.concurrency === "number"
          ? item.concurrency
          : (Array.isArray(item.workers) ? item.workers.length : 0) || 2,
    ),
    defaultIsolation:
      item.defaultIsolation === "shared" || item.isolation === "shared"
        ? "shared"
        : "worktree",
    ...(item.executionBackend === "durable" || item.executionBackend === "subagent"
      ? { executionBackend: item.executionBackend }
      : {}),
    workerCount: counts.workerCount,
    activeWorkers: counts.activeWorkers,
    ...(counts.waitingDecisionWorkers !== undefined ? { waitingDecisionWorkers: counts.waitingDecisionWorkers } : {}),
    ...(counts.workingWorkers !== undefined ? { workingWorkers: counts.workingWorkers } : {}),
    ...(counts.unmergedWorkers !== undefined ? { unmergedWorkers: counts.unmergedWorkers } : {}),
    ...(counts.unverifiedWorkers !== undefined ? { unverifiedWorkers: counts.unverifiedWorkers } : {}),
    completedWorkers: counts.completedWorkers,
    failedWorkers: counts.failedWorkers,
    messageCount: counts.messageCount,
    lastSeq: counts.lastSeq,
    createdAt: asTimestamp(item.createdAt, ""),
    updatedAt: asTimestamp(item.updatedAt ?? item.createdAt, ""),
    ...(completedAt !== undefined ? { completedAt } : {}),
  };
}

export function normalizeSwarmListResponse(raw: unknown): SwarmBoardSummary[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.swarms)
      ? raw.swarms
      : isRecord(raw) && Array.isArray(raw.boards)
        ? raw.boards
        : isRecord(raw) && Array.isArray(raw.items)
          ? raw.items
          : [];

  const summaries: SwarmBoardSummary[] = [];
  for (const rawItem of list) {
    const summary = normalizeSwarmBoardSummary(rawItem);
    if (summary) summaries.push(summary);
  }

  return summaries.sort((a, b) => toEpochMs(b.updatedAt) - toEpochMs(a.updatedAt));
}

export function isSwarmBoardOwnedBySession(
  board: Pick<SwarmBoardSummary, "parentSessionId"> | null | undefined,
  scopeSessionId: string | null | undefined,
): boolean {
  const scope = typeof scopeSessionId === "string" ? scopeSessionId.trim() : "";
  if (!scope || !board) return false;
  const parent = typeof board.parentSessionId === "string" ? board.parentSessionId.trim() : "";
  return Boolean(parent && parent === scope);
}

export function filterSwarmBoardsForSession(
  boards: readonly SwarmBoardSummary[],
  scopeSessionId: string | null | undefined,
): SwarmBoardSummary[] {
  const scope = typeof scopeSessionId === "string" ? scopeSessionId.trim() : "";
  if (!scope) return [];
  return boards.filter((board) => isSwarmBoardOwnedBySession(board, scope));
}
