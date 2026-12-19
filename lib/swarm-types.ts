/**
 * Shared contract types & constants for AWP native `/swarm` orchestration,
 * atomic board persistence, multiplex SSE events, and REST APIs.
 *
 * Pure isomorphic module (zero Node.js / FS imports) so both backend modules
 * and frontend panels can align against the exact same DTO contract.
 */

export const SWARM_BOARD_VERSION = 1 as const;
export const SWARM_MIN_CONCURRENCY = 1;
export const SWARM_MAX_CONCURRENCY = 6;
export const SWARM_DEFAULT_CONCURRENCY = 3;
export const SWARM_MAX_WORKERS = 12;
export const SWARM_MAX_GATE_REPAIRS = 1;
export const SWARM_DEFAULT_MAX_AUTO_RESUMES = 3;
export type SwarmWorkerExecutionEngine = "pi" | "codex" | "acp";
export const SWARM_DEFAULT_GATE_TIMEOUT_MS = 60_000;
export const SWARM_MAX_GATE_TIMEOUT_MS = 10 * 60_000;
export const SWARM_DEFAULT_WORKER_TIMEOUT_MS = 15 * 60_000;
export const SWARM_CHANNEL_PREFIX = "swarm:" as const;

export type SwarmBoardStatus =
  | "idle"
  | "planning"
  | "running"
  | "interrupted"
  | "completed"
  | "partial"
  | "failed"
  | "aborted";

export type SwarmPlanMode = "auto" | "chain" | "manual";

export const SWARM_ROLE_MODEL_KEYS = [
  "planner",
  "worker",
  "verifier",
  "researcher",
  "scout",
] as const;

export type SwarmRoleModelKey = (typeof SWARM_ROLE_MODEL_KEYS)[number];
export type SwarmRoleModels = Partial<Record<SwarmRoleModelKey, string>>;

export type SwarmConflictResolutionStrategy = "pick_worker" | "keep_current" | "manual";

export interface SwarmResolvedConflictRecord {
  filePath: string;
  strategy: SwarmConflictResolutionStrategy;
  workerId?: string;
  workerName?: string;
  checkpointRef?: string;
  resolvedAt: string;
  resolvedBy: string;
}

export interface SwarmConflictSideSnapshot {
  exists: boolean;
  binary: boolean;
  content: string;
  truncated: boolean;
  byteSize: number;
}

export interface SwarmConflictWorkerVersion extends SwarmConflictSideSnapshot {
  workerId: string;
  workerName: string;
  role: string;
  status: SwarmWorkerStatus;
  worktreeBranch?: string;
  headSha?: string;
  patch?: string;
  patchTruncated?: boolean;
}

export interface SwarmWorktreeConflictDetail {
  ok: true;
  swarmId: string;
  filePath: string;
  baseRef?: string;
  base: SwarmConflictSideSnapshot;
  current: SwarmConflictSideSnapshot;
  workers: SwarmConflictWorkerVersion[];
  mergedPreview?: string;
  mergedHasConflictMarkers?: boolean;
  alreadyResolved?: SwarmResolvedConflictRecord;
}

export type SwarmWorkerStatus =
  | "waiting"
  | "working"
  | "waiting_decision"
  | "done"
  | "blocked"
  | "failed"
  | "aborted"
  | "skipped";

export type SwarmWorkerOutcome =
  | "pending"
  | "unverified"
  | "passed"
  | "failed"
  | "blocked"
  | "skipped";

export type SwarmVerificationState =
  | "pending"
  | "unverified"
  | "verified"
  | "stale"
  | "failed";

export type SwarmVerificationEvidence =
  | "objective_gate"
  | "model_review"
  | "none";

export interface SwarmWorkerUsageSummary {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: number | null;
  steps?: number;
}

export interface SwarmAggregatedUsage {
  totalInput: number;
  totalOutput: number;
  totalCacheRead: number;
  totalCacheWrite: number;
  totalTokens: number;
  totalCost: number | null;
  workerCountWithUsage: number;
  byWorker: Record<string, SwarmWorkerUsageSummary>;
}

export interface SwarmWorktreePatchResponse {
  ok: true;
  workerId: string;
  workerName: string;
  filePath?: string;
  patch: string;
  truncated: boolean;
}

export interface SwarmWorkerArtifact {
  baseSha?: string;
  headSha: string;
  changedFiles: string[];
  commitCount: number;
  worktreeBranch?: string;
  capturedAt: string;
}

export type SwarmTaskCardStatus =
  | "pending"
  | "claimed"
  | "running"
  | "waiting_decision"
  | "done"
  | "blocked"
  | "failed"
  | "skipped"
  | "aborted";

export type SwarmUpstreamFailurePolicy = "skip" | "continue";

export type SwarmIsolationMode = "worktree" | "shared";

export type SwarmExecutionBackend = "subagent" | "durable";

export type SwarmMessageKind =
  | "brief"
  | "update"
  | "done"
  | "gate"
  | "steer"
  | "system";

export type SwarmGateStatus =
  | "idle"
  | "running"
  | "passed"
  | "repairing"
  | "failed"
  | "skipped";

export interface SwarmPendingDecision {
  question: string;
  options?: string[];
  requestedAt: string;
  resolvedAt?: string;
  answer?: string;
  resolvedBy?: string;
}

export interface SwarmGateResult {
  status: SwarmGateStatus;
  command: string;
  expect?: string;
  exitCode: number | null;
  passed: boolean;
  attempt: number;
  timedOut?: boolean;
  outputExcerpt?: string;
  errorSummary?: string;
  checkedAt: string;
  durationMs?: number;
}

export interface SwarmWorker {
  id: string;
  name: string;
  role: string;
  task: string;
  status: SwarmWorkerStatus;
  outcome: SwarmWorkerOutcome;
  needs: string[];
  onUpstreamFailure: SwarmUpstreamFailurePolicy;
  isolation: SwarmIsolationMode;
  effectiveIsolation?: SwarmIsolationMode;
  worktreeBranch?: string;
  gateCommand?: string;
  gateExpect?: string;
  gateTimeoutMs?: number;
  gateRepairs: number;
  maxGateRepairs?: number;
  gateResult?: SwarmGateResult;
  artifact?: SwarmWorkerArtifact;
  verificationState?: SwarmVerificationState;
  verificationEvidence?: SwarmVerificationEvidence;
  verifiedArtifactShas?: Record<string, string>;
  subagentSessionId?: string;
  executionEngine?: SwarmWorkerExecutionEngine;
  codexConnectionId?: string;
  executionBackend?: SwarmExecutionBackend;
  durableConversationId?: number;
  durableSessionId?: string;
  activeDurableRequestId?: string;
  spawnedByWorkerId?: string;
  rolePreset?: string;
  profile?: string;
  model?: string;
  outputSchema?: Record<string, unknown>;
  structuredOutput?: unknown;
  pendingDecision?: SwarmPendingDecision;
  summary?: string;
  error?: string;
  merged?: boolean;
  mergedAt?: string;
  cleanedUp?: boolean;
  startedAt?: string;
  completedAt?: string;
  usage?: SwarmWorkerUsageSummary;
  updatedAt: string;
}

export interface SwarmTaskCard {
  id: string;
  workerId: string;
  title: string;
  description?: string;
  status: SwarmTaskCardStatus;
  needs: string[];
  assignee?: string;
  summary?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SwarmMessage {
  seq: number;
  from: string;
  mentions: string[];
  text: string;
  createdAt: string;
  kind: SwarmMessageKind;
  workerId?: string;
}

export interface SwarmWorktreeDiffFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed" | "copied" | "untracked" | "changed";
  additions: number;
  deletions: number;
  binary?: boolean;
}

export interface SwarmWorktreeDiffSummary {
  workerId: string;
  workerName: string;
  branch: string | null;
  baseBranch: string | null;
  isolation: SwarmIsolationMode;
  hasChanges: boolean;
  filesChanged: number;
  insertions: number;
  deletions: number;
  files: SwarmWorktreeDiffFile[];
  diffStatText?: string;
  merged: boolean;
  cleanedUp: boolean;
  canMerge: boolean;
  reason?: string;
}

export interface SwarmMergeRecord {
  workerId: string;
  workerName: string;
  branch: string;
  checkpointRef?: string;
  mergedAt: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
  cleanedUp: boolean;
}

export interface SwarmBoard {
  version: typeof SWARM_BOARD_VERSION;
  id: string;
  title: string;
  goal: string;
  parentSessionId?: string;
  workspaceLabel?: string;
  isGitRepo: boolean;
  baseBranch?: string | null;
  status: SwarmBoardStatus;
  planMode?: SwarmPlanMode;
  planSummary?: string;
  interruptedAt?: string;
  interruptedReason?: string;
  resumedAt?: string;
  resumeCount?: number;
  autoResume?: boolean;
  autoResumeCount?: number;
  maxAutoResumes?: number;
  maxConcurrency: number;
  defaultIsolation: SwarmIsolationMode;
  executionEngine?: SwarmWorkerExecutionEngine;
  codexConnectionId?: string;
  executionBackend?: SwarmExecutionBackend;
  maxTotalCostUsd?: number;
  maxTotalTokens?: number;
  workers: SwarmWorker[];
  tasks: SwarmTaskCard[];
  messages: SwarmMessage[];
  lastSeq: number;
  roleModels?: SwarmRoleModels;
  merges: SwarmMergeRecord[];
  resolvedConflicts?: Record<string, SwarmResolvedConflictRecord>;
  lastCheckpointRef?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface SwarmBoardSummary {
  id: string;
  title: string;
  goal: string;
  parentSessionId?: string;
  workspaceLabel?: string;
  isGitRepo: boolean;
  baseBranch?: string | null;
  status: SwarmBoardStatus;
  planMode?: SwarmPlanMode;
  planSummary?: string;
  interruptedAt?: string;
  interruptedReason?: string;
  resumedAt?: string;
  resumeCount?: number;
  autoResume?: boolean;
  autoResumeCount?: number;
  maxAutoResumes?: number;
  maxConcurrency: number;
  defaultIsolation: SwarmIsolationMode;
  executionEngine?: SwarmWorkerExecutionEngine;
  codexConnectionId?: string;
  executionBackend?: SwarmExecutionBackend;
  maxTotalCostUsd?: number;
  maxTotalTokens?: number;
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
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export type SwarmBoardEventType =
  | "board_snapshot"
  | "board_updated"
  | "worker_updated"
  | "task_updated"
  | "message_posted"
  | "board_deleted";

export interface SwarmBoardEvent {
  type: SwarmBoardEventType;
  swarmId: string;
  seq: number;
  timestamp: string;
  board?: SwarmBoard;
  worker?: SwarmWorker;
  task?: SwarmTaskCard;
  message?: SwarmMessage;
}

export interface CreateSwarmWorkerInput {
  id?: string;
  name: string;
  role?: string;
  rolePreset?: string;
  task: string;
  needs?: string[];
  onUpstreamFailure?: SwarmUpstreamFailurePolicy;
  isolation?: SwarmIsolationMode;
  gateCommand?: string;
  gateExpect?: string;
  gateTimeoutMs?: number;
  maxGateRepairs?: number;
  profile?: string;
  model?: string;
  executionEngine?: SwarmWorkerExecutionEngine;
  codexConnectionId?: string;
  executionBackend?: SwarmExecutionBackend;
  spawnedByWorkerId?: string;
  outputSchema?: Record<string, unknown>;
}

export interface CreateSwarmRequest {
  title?: string;
  goal: string;
  parentSessionId?: string;
  cwd?: string;
  maxConcurrency?: number;
  isolation?: SwarmIsolationMode;
  executionEngine?: SwarmWorkerExecutionEngine;
  codexConnectionId?: string;
  executionBackend?: SwarmExecutionBackend;
  autoResume?: boolean;
  maxAutoResumes?: number;
  maxTotalCostUsd?: number;
  maxTotalTokens?: number;
  roleModels?: SwarmRoleModels;
  chain?: string;
  workers?: CreateSwarmWorkerInput[];
  autoPlan?: boolean;
  autoStart?: boolean;
}

export type SwarmBoardActionRequest =
  | {
      action: "post_message";
      text: string;
      from?: string;
      kind?: SwarmMessageKind;
      workerId?: string;
    }
  | {
      action: "steer";
      worker?: string;
      workerId?: string;
      instruction?: string;
      message?: string;
      text?: string;
      from?: string;
    }
  | {
      action: "stop";
      reason?: string;
    }
  | {
      action: "merge";
      workerId?: string;
      worker?: string;
      cleanup?: boolean;
    }
  | {
      action: "cleanup";
      workerId?: string;
      worker?: string;
      force?: boolean;
      deleteBoard?: boolean;
    }
  | {
      action: "resolve_decision";
      worker?: string;
      workerId?: string;
      answer: string;
      resolvedBy?: string;
    }
  | {
      action: "start";
    }
  | {
      action: "resume";
    }
  | {
      action: "resolve_conflict";
      filePath: string;
      strategy: SwarmConflictResolutionStrategy;
      workerId?: string;
      worker?: string;
      content?: string;
      resolvedBy?: string;
    }
  | {
      action: "rerun_worker";
      worker?: string;
      workerId?: string;
      instruction?: string;
      model?: string;
      cascadeDownstream?: boolean;
      requestedBy?: string;
    }
  | {
      action: "rollback_checkpoint";
      checkpointRef?: string;
      requestedBy?: string;
    };

export interface SwarmRollbackActionResponse {
  ok: true;
  restoredRef: string;
  preRollbackCheckpointRef?: string;
  restoredFilesCount: number;
  swarm: SwarmBoard;
}

export interface SwarmListResponse {
  swarms: SwarmBoardSummary[];
  activeCount: number;
}

export interface SwarmCreateResponse {
  ok: true;
  swarm: SwarmBoard;
  started: boolean;
}

export interface SwarmDetailResponse {
  swarm: SwarmBoard;
  diffs: SwarmWorktreeDiffSummary[];
}

export interface SwarmMergeActionResponse {
  ok: true;
  checkpointRef?: string;
  merges: SwarmMergeRecord[];
  skipped: Array<{ workerId: string; reason: string }>;
  swarm: SwarmBoard;
  diffs: SwarmWorktreeDiffSummary[];
}

export interface SwarmCleanupActionResponse {
  ok: true;
  cleanedWorkers: string[];
  errors: Array<{ workerId: string; error: string }>;
  deletedBoard: boolean;
  swarm?: SwarmBoard;
}

export function clampSwarmConcurrency(value: unknown, fallback = SWARM_DEFAULT_CONCURRENCY): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(SWARM_MIN_CONCURRENCY, Math.min(SWARM_MAX_CONCURRENCY, Math.floor(value)));
}

export function isTerminalWorkerStatus(status: SwarmWorkerStatus): boolean {
  return (
    status === "done"
    || status === "blocked"
    || status === "failed"
    || status === "aborted"
    || status === "skipped"
  );
}

export function isTerminalBoardStatus(status: SwarmBoardStatus): boolean {
  return (
    status === "completed"
    || status === "partial"
    || status === "failed"
    || status === "aborted"
  );
}
