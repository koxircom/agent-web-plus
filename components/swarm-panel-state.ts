/**
 * Pure state, DTO normalization, DAG validation, @mention parsing, and
 * multiplexed event subscription (with polling fallback) for the native AWP
 * `/swarm` collaboration panel.
 *
 * Self-contained frontend DTOs 100% aligned with `lib/swarm-types.ts` and
 * `/api/swarm` + `/api/swarm/[id]` + `/api/events/multiplex?channels=swarm:<id>`.
 * Pure browser/isomorphic module (zero Node-only dependencies, never opens
 * standalone EventSource connections).
 */

import {
  getSharedClientEventMux,
  type ClientEventMux,
  type MuxChannelError,
  type MuxConnectionStatus,
} from "@/lib/client-event-mux";
import type { Translate } from "@/lib/i18n/types";
import {
  SWARM_BUILTIN_CHAINS,
  SWARM_BUILTIN_ROLE_PRESETS,
  renderChainTaskTemplate,
  type SwarmChainTemplate,
  type SwarmRolePreset,
} from "@/lib/swarm-presets";
import {
  SWARM_API_BASE,
  SWARM_MAX_CONCURRENCY,
  SWARM_MIN_CONCURRENCY,
  clampConcurrency,
  normalizeSwarmListResponse,
  toEpochMs,
  type SwarmBoardStatus,
  type SwarmBoardSummary,
  type SwarmExecutionBackend,
  type SwarmIsolationMode,
  type SwarmPlanMode,
  type SwarmWorkerExecutionEngine,
} from "@/lib/swarm-list-lite";

export {
  SWARM_API_BASE,
  SWARM_MAX_CONCURRENCY,
  SWARM_MIN_CONCURRENCY,
  clampConcurrency,
  normalizeSwarmListResponse,
  toEpochMs,
  type SwarmBoardStatus,
  type SwarmBoardSummary,
  type SwarmExecutionBackend,
  type SwarmIsolationMode,
  type SwarmPlanMode,
  type SwarmWorkerExecutionEngine,
};

export const SWARM_CHANNEL_PREFIX = "swarm:";
export const DEFAULT_SWARM_POLL_INTERVAL_MS = 3_000;
export const DEFAULT_SWARM_FALLBACK_AFTER_ERRORS = 2;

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
  ok?: true;
  swarmId?: string;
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

export interface SwarmWorkerArtifact {
  baseSha?: string;
  headSha: string;
  changedFiles: string[];
  commitCount: number;
  worktreeBranch?: string;
  capturedAt: string;
}

export type SwarmUpstreamFailurePolicy = "skip" | "continue";

export type SwarmGateStatus =
  | "idle"
  | "running"
  | "repairing"
  | "passed"
  | "failed"
  | "skipped";

export interface SwarmGateResult {
  status: SwarmGateStatus;
  passed: boolean;
  command?: string;
  expect?: string;
  exitCode?: number | null;
  attempt?: number;
  timedOut?: boolean;
  summary?: string;
  errorSummary?: string;
  outputExcerpt?: string;
  repaired?: boolean;
  checkedAt?: string | number;
  durationMs?: number;
}

export interface SwarmPendingDecision {
  question: string;
  options?: string[];
  requestedAt: string;
  resolvedAt?: string;
  answer?: string;
  resolvedBy?: string;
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
  gateRepairs: number;
  maxGateRepairs?: number;
  gateRepairing?: boolean;
  gateResult?: SwarmGateResult | null;
  artifact?: SwarmWorkerArtifact | null;
  verificationState?: SwarmVerificationState;
  verificationEvidence?: SwarmVerificationEvidence;
  verifiedArtifactShas?: Record<string, string>;
  subagentSessionId?: string;
  executionEngine?: SwarmWorkerExecutionEngine;
  codexConnectionId?: string;
  executionBackend?: SwarmExecutionBackend;
  durableConversationId?: number;
  durableSessionId?: string;
  spawnedByWorkerId?: string;
  rolePreset?: string;
  profile?: string;
  model?: string;
  pendingDecision?: SwarmPendingDecision | null;
  summary?: string;
  error?: string;
  merged?: boolean;
  mergedAt?: string | number | null;
  cleanedUp?: boolean;
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    cost: number | null;
    steps?: number;
  } | null;
  startedAt?: string | number | null;
  completedAt?: string | number | null;
  updatedAt?: string | number | null;
}

export type SwarmMessageKind =
  | "brief"
  | "update"
  | "done"
  | "gate"
  | "steer"
  | "system";

export interface SwarmMessage {
  seq: number;
  from: string;
  mentions: string[];
  text: string;
  createdAt: string | number;
  kind: SwarmMessageKind;
  workerId?: string;
}

export interface SwarmWorktreeDiffFile {
  path: string;
  status?: string;
  additions: number;
  deletions: number;
  binary?: boolean;
}

export interface SwarmWorktreeDiffSummary {
  workerId: string;
  workerName: string;
  branch?: string;
  baseBranch?: string;
  isolation?: SwarmIsolationMode;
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
  error?: string;
}

export interface SwarmBoard {
  id: string;
  title: string;
  goal: string;
  parentSessionId?: string | null;
  workspaceLabel?: string;
  isGitRepo: boolean;
  baseBranch?: string;
  status: SwarmBoardStatus;
  planMode?: SwarmPlanMode;
  planSummary?: string;
  interruptedAt?: string;
  interruptedReason?: string;
  resumedAt?: string;
  resumeCount?: number;
  autoResume?: boolean;
  autoResumeCount?: number;
  maxConcurrency: number;
  defaultIsolation: SwarmIsolationMode;
  executionEngine?: SwarmWorkerExecutionEngine;
  executionBackend?: SwarmExecutionBackend;
  maxTotalCostUsd?: number;
  maxTotalTokens?: number;
  roleModels?: SwarmRoleModels;
  resolvedConflicts?: Record<string, SwarmResolvedConflictRecord>;
  createdAt: string | number;
  updatedAt: string | number;
  completedAt?: string | number | null;
  lastSeq: number;
  workers: SwarmWorker[];
  messages: SwarmMessage[];
  diffSummaries: SwarmWorktreeDiffSummary[];
  lastCheckpointRef?: string | null;
  usageSummary?: SwarmAggregatedUsage | null;
}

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

export interface SwarmAggregatedDiffWorkerRef {
  workerId: string;
  workerName: string;
  status?: string;
  additions: number;
  deletions: number;
  binary?: boolean;
  merged: boolean;
  canMerge: boolean;
}

export interface SwarmAggregatedDiffFile {
  path: string;
  totalAdditions: number;
  totalDeletions: number;
  binary: boolean;
  potentialConflict: boolean;
  workers: SwarmAggregatedDiffWorkerRef[];
}

export type SwarmTransportMode = "multiplex" | "polling" | "closed";
export type SwarmSyncIndicator = "idle" | "live" | "connecting" | "polling" | "offline";

export interface SwarmMentionSegment {
  type: "text" | "mention";
  text: string;
  target?: string;
  isAll?: boolean;
  isKnownWorker?: boolean;
}

export interface SwarmCreateWorkerDraft {
  name: string;
  role: string;
  rolePreset?: string;
  profile?: string;
  model?: string;
  task: string;
  needsText: string;
  isolation: SwarmIsolationMode;
  onUpstreamFailure: SwarmUpstreamFailurePolicy;
  gateCommand: string;
  executionEngine?: SwarmWorkerExecutionEngine;
}

export interface SwarmCreateDraft {
  title: string;
  goal: string;
  chain?: string;
  autoPlan: boolean;
  maxConcurrency: number;
  isolation: SwarmIsolationMode;
  executionEngine?: SwarmWorkerExecutionEngine;
  autoResume?: boolean;
  executionBackend?: SwarmExecutionBackend;
  roleModels?: SwarmRoleModels;
  workers: SwarmCreateWorkerDraft[];
}

export interface SwarmCreatePayloadWorker {
  name: string;
  role: string;
  rolePreset?: string;
  profile?: string;
  model?: string;
  task: string;
  needs: string[];
  isolation: SwarmIsolationMode;
  onUpstreamFailure: SwarmUpstreamFailurePolicy;
  gateCommand?: string;
  executionEngine?: SwarmWorkerExecutionEngine;
}

export interface SwarmCreatePayload {
  title?: string;
  goal: string;
  parentSessionId?: string;
  cwd?: string;
  maxConcurrency: number;
  isolation: SwarmIsolationMode;
  executionEngine?: SwarmWorkerExecutionEngine;
  autoResume?: boolean;
  executionBackend?: SwarmExecutionBackend;
  roleModels?: SwarmRoleModels;
  chain?: string;
  autoPlan?: boolean;
  autoStart: boolean;
  workers?: SwarmCreatePayloadWorker[];
}

export interface SwarmValidationError {
  code:
    | "goal_required"
    | "workers_required"
    | "worker_name_required"
    | "duplicate_name"
    | "unknown_need"
    | "cycle";
  index?: number;
  name?: string;
  need?: string;
}

export interface SwarmBoardStats {
  total: number;
  waiting: number;
  working: number;
  workingOnly: number;
  waitingDecision: number;
  done: number;
  blocked: number;
  failed: number;
  aborted: number;
  skipped: number;
  outcomePassed: number;
  outcomeUnverified: number;
  outcomeFailed: number;
  verificationStale: number;
  totalFiles: number;
  totalInsertions: number;
  totalDeletions: number;
  mergeableCount: number;
  unmergedArtifactCount: number;
  hasWorktrees: boolean;
  isActive: boolean;
}

export type SwarmTone = "accent" | "ok" | "warning" | "error" | "muted";

const VALID_WORKER_STATUSES = new Set<SwarmWorkerStatus>([
  "waiting",
  "working",
  "waiting_decision",
  "done",
  "blocked",
  "failed",
  "aborted",
  "skipped",
]);

const VALID_WORKER_OUTCOMES = new Set<SwarmWorkerOutcome>([
  "pending",
  "unverified",
  "passed",
  "failed",
  "blocked",
  "skipped",
]);

const VALID_VERIFICATION_STATES = new Set<SwarmVerificationState>([
  "pending",
  "unverified",
  "verified",
  "stale",
  "failed",
]);

const VALID_VERIFICATION_EVIDENCE = new Set<SwarmVerificationEvidence>([
  "objective_gate",
  "model_review",
  "none",
]);

const VALID_MESSAGE_KINDS = new Set<SwarmMessageKind>([
  "brief",
  "update",
  "done",
  "gate",
  "steer",
  "system",
]);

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

const VALID_GATE_STATUSES = new Set<SwarmGateStatus>([
  "idle",
  "running",
  "repairing",
  "passed",
  "failed",
  "skipped",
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

export function swarmMuxChannel(swarmId: string): string {
  return `${SWARM_CHANNEL_PREFIX}${swarmId.trim()}`;
}

export function extractMentionsFromText(text: string): string[] {
  const segments = parseMessageMentionSegments(text);
  const unique = new Set<string>();
  for (const seg of segments) {
    if (seg.type === "mention" && seg.target) {
      unique.add(seg.target);
    }
  }
  return [...unique];
}

/**
 * Splits a board message into plain text and `@mention` segments.
 * Ignores email-like patterns (e.g. `user@example.com`) by requiring `@` to sit
 * at the start of the text or after whitespace / punctuation / CJK characters.
 */
export function parseMessageMentionSegments(
  text: string,
  knownWorkers?: readonly string[],
): SwarmMentionSegment[] {
  if (!text) return [];
  const knownSet = new Set((knownWorkers ?? []).map((name) => name.trim().toLowerCase()).filter(Boolean));
  const pattern = /(^|[\s([{"'（【「，。！？：；、])@([A-Za-z0-9][A-Za-z0-9._-]{0,63})/g;
  const segments: SwarmMentionSegment[] = [];
  let cursor = 0;

  for (const match of text.matchAll(pattern)) {
    const matchIndex = match.index ?? 0;
    const prefix = match[1] ?? "";
    const target = match[2] ?? "";
    const atIndex = matchIndex + prefix.length;
    if (atIndex > cursor) {
      segments.push({ type: "text", text: text.slice(cursor, atIndex) });
    }
    const mentionText = `@${target}`;
    const lower = target.toLowerCase();
    segments.push({
      type: "mention",
      text: mentionText,
      target,
      isAll: lower === "all",
      isKnownWorker: lower === "all" || knownSet.has(lower),
    });
    cursor = atIndex + mentionText.length;
  }

  if (cursor < text.length) {
    segments.push({ type: "text", text: text.slice(cursor) });
  }
  return segments;
}

export function composeTargetedMessage(target: string, rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return "";
  const cleanTarget = target.trim().replace(/^@+/, "");
  if (!cleanTarget) return trimmed;
  const existingMentions = extractMentionsFromText(trimmed).map((item) => item.toLowerCase());
  if (existingMentions.includes(cleanTarget.toLowerCase())) {
    return trimmed;
  }
  return `@${cleanTarget} ${trimmed}`;
}

export function normalizeGateResult(raw: unknown): SwarmGateResult | null {
  if (!isRecord(raw)) return null;
  const rawStatus = asString(raw.status).toLowerCase() as SwarmGateStatus;
  const passed =
    typeof raw.passed === "boolean"
      ? raw.passed
      : typeof raw.ok === "boolean"
        ? raw.ok
        : rawStatus === "passed";
  let status: SwarmGateStatus;
  if (VALID_GATE_STATUSES.has(rawStatus)) {
    status = rawStatus;
  } else if (raw.repairing === true) {
    status = "repairing";
  } else if (passed) {
    status = "passed";
  } else if (raw.skipped === true) {
    status = "skipped";
  } else {
    status = "failed";
  }
  const exitCode =
    typeof raw.exitCode === "number" && Number.isFinite(raw.exitCode)
      ? raw.exitCode
      : null;
  const errorSummary = asString(raw.errorSummary) || undefined;
  const summary =
    errorSummary ||
    asString(raw.summary) ||
    asString(raw.message) ||
    asString(raw.error) ||
    undefined;
  const outputExcerpt =
    asString(raw.outputExcerpt) ||
    asString(raw.output) ||
    asString(raw.stderr) ||
    undefined;
  return {
    status,
    passed,
    ...(asString(raw.command) ? { command: asString(raw.command) } : {}),
    ...(asString(raw.expect) ? { expect: asString(raw.expect) } : {}),
    exitCode,
    ...(typeof raw.attempt === "number" && Number.isFinite(raw.attempt) ? { attempt: raw.attempt } : {}),
    ...(typeof raw.timedOut === "boolean" ? { timedOut: raw.timedOut } : {}),
    ...(summary ? { summary } : {}),
    ...(errorSummary ? { errorSummary } : {}),
    ...(outputExcerpt ? { outputExcerpt } : {}),
    ...(typeof raw.repaired === "boolean" ? { repaired: raw.repaired } : {}),
    ...(raw.checkedAt !== undefined
      ? { checkedAt: asTimestamp(raw.checkedAt) }
      : raw.ranAt !== undefined
        ? { checkedAt: asTimestamp(raw.ranAt) }
        : {}),
    ...(typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs) ? { durationMs: raw.durationMs } : {}),
  };
}

export function normalizeSwarmWorker(raw: unknown, index = 0): SwarmWorker | null {
  if (!isRecord(raw)) return null;
  const name = asString(raw.name).trim() || asString(raw.id).trim() || `worker-${index + 1}`;
  const id = asString(raw.id).trim() || name;
  const role = asString(raw.role).trim() || name;
  const task = asString(raw.task || raw.prompt).trim();

  const rawStatus = asString(raw.status, "waiting").toLowerCase();
  const status: SwarmWorkerStatus = VALID_WORKER_STATUSES.has(rawStatus as SwarmWorkerStatus)
    ? (rawStatus as SwarmWorkerStatus)
    : rawStatus === "running"
      ? "working"
      : rawStatus === "completed"
        ? "done"
        : rawStatus === "pending"
          ? "waiting"
          : "waiting";

  const rawOutcome = asString(raw.outcome, "pending").toLowerCase();
  const outcome: SwarmWorkerOutcome = VALID_WORKER_OUTCOMES.has(rawOutcome as SwarmWorkerOutcome)
    ? (rawOutcome as SwarmWorkerOutcome)
    : rawOutcome === "done" || rawOutcome === "ok"
      ? "passed"
      : status === "skipped"
        ? "skipped"
        : status === "failed"
          ? "failed"
          : status === "blocked"
            ? "blocked"
            : "pending";

  const needs = Array.isArray(raw.needs)
    ? raw.needs.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((s) => s.trim())
    : [];

  const onUpstreamFailure: SwarmUpstreamFailurePolicy =
    raw.onUpstreamFailure === "continue" ? "continue" : "skip";

  const isolation: SwarmIsolationMode =
    raw.isolation === "shared" ? "shared" : "worktree";
  const effectiveIsolation: SwarmIsolationMode | undefined =
    raw.effectiveIsolation === "shared"
      ? "shared"
      : raw.effectiveIsolation === "worktree"
        ? "worktree"
        : undefined;

  const gateResult = normalizeGateResult(raw.gateResult ?? raw.gate);
  const gateCommand = asString(raw.gateCommand).trim() || gateResult?.command || undefined;
  const gateExpect = asString(raw.gateExpect).trim() || gateResult?.expect || undefined;
  const gateRepairs = asNonNegativeInt(raw.gateRepairs, 0);
  const gateRepairing =
    raw.gateRepairing === true ||
    asString(raw.gateStatus).toLowerCase() === "repairing" ||
    gateResult?.status === "repairing";

  const rawVerificationState = asString(raw.verificationState).toLowerCase() as SwarmVerificationState;
  const verificationState = VALID_VERIFICATION_STATES.has(rawVerificationState)
    ? rawVerificationState
    : undefined;

  const rawEvidence = asString(raw.verificationEvidence).toLowerCase() as SwarmVerificationEvidence;
  const verificationEvidence = VALID_VERIFICATION_EVIDENCE.has(rawEvidence)
    ? rawEvidence
    : undefined;

  let artifact: SwarmWorkerArtifact | undefined;
  if (isRecord(raw.artifact) && asString(raw.artifact.headSha).trim()) {
    artifact = {
      ...(asString(raw.artifact.baseSha).trim() ? { baseSha: asString(raw.artifact.baseSha).trim() } : {}),
      headSha: asString(raw.artifact.headSha).trim(),
      changedFiles: Array.isArray(raw.artifact.changedFiles)
        ? raw.artifact.changedFiles.filter((f): f is string => typeof f === "string" && f.trim().length > 0)
        : [],
      commitCount: asNonNegativeInt(raw.artifact.commitCount, 0),
      ...(asString(raw.artifact.worktreeBranch).trim()
        ? { worktreeBranch: asString(raw.artifact.worktreeBranch).trim() }
        : {}),
      capturedAt: asString(raw.artifact.capturedAt),
    };
  }

  let verifiedArtifactShas: Record<string, string> | undefined;
  if (isRecord(raw.verifiedArtifactShas)) {
    const cleanShas: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.verifiedArtifactShas)) {
      if (typeof v === "string" && k.trim() && v.trim()) {
        cleanShas[k.trim()] = v.trim();
      }
    }
    if (Object.keys(cleanShas).length > 0) {
      verifiedArtifactShas = cleanShas;
    }
  }

  return {
    id,
    name,
    role,
    task,
    status,
    outcome,
    needs,
    onUpstreamFailure,
    isolation,
    ...(effectiveIsolation ? { effectiveIsolation } : {}),
    ...(asString(raw.worktreeBranch || raw.branch)
      ? { worktreeBranch: asString(raw.worktreeBranch || raw.branch) }
      : {}),
    ...(gateCommand ? { gateCommand } : {}),
    ...(gateExpect ? { gateExpect } : {}),
    gateRepairs,
    ...(typeof raw.maxGateRepairs === "number" && Number.isFinite(raw.maxGateRepairs)
      ? { maxGateRepairs: raw.maxGateRepairs }
      : {}),
    ...(gateRepairing ? { gateRepairing: true } : {}),
    gateResult,
    ...(artifact ? { artifact } : {}),
    ...(verificationState ? { verificationState } : {}),
    ...(verificationEvidence ? { verificationEvidence } : {}),
    ...(verifiedArtifactShas ? { verifiedArtifactShas } : {}),
    ...(asString(raw.subagentSessionId) ? { subagentSessionId: asString(raw.subagentSessionId) } : {}),
    ...(raw.executionEngine === "codex" || raw.executionEngine === "acp" || raw.executionEngine === "pi"
      ? { executionEngine: raw.executionEngine }
      : {}),
    ...(asString(raw.codexConnectionId).trim() ? { codexConnectionId: asString(raw.codexConnectionId).trim() } : {}),
    ...(raw.executionBackend === "durable" || raw.executionBackend === "subagent"
      ? { executionBackend: raw.executionBackend }
      : {}),
    ...(typeof raw.durableConversationId === "number" && Number.isFinite(raw.durableConversationId)
      ? { durableConversationId: Math.floor(raw.durableConversationId) }
      : {}),
    ...(asString(raw.durableSessionId) ? { durableSessionId: asString(raw.durableSessionId) } : {}),
    ...(asString(raw.spawnedByWorkerId) ? { spawnedByWorkerId: asString(raw.spawnedByWorkerId) } : {}),
    ...(asString(raw.rolePreset) ? { rolePreset: asString(raw.rolePreset) } : {}),
    ...(asString(raw.profile) ? { profile: asString(raw.profile) } : {}),
    ...(asString(raw.model).trim() ? { model: asString(raw.model).trim() } : {}),
    ...(isRecord(raw.pendingDecision) && asString(raw.pendingDecision.question).trim()
      ? {
          pendingDecision: {
            question: asString(raw.pendingDecision.question).trim(),
            ...(Array.isArray(raw.pendingDecision.options)
              ? {
                  options: raw.pendingDecision.options
                    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
                    .map((s) => s.trim()),
                }
              : {}),
            requestedAt: asString(raw.pendingDecision.requestedAt),
            ...(asString(raw.pendingDecision.resolvedAt) ? { resolvedAt: asString(raw.pendingDecision.resolvedAt) } : {}),
            ...(asString(raw.pendingDecision.answer) ? { answer: asString(raw.pendingDecision.answer) } : {}),
            ...(asString(raw.pendingDecision.resolvedBy) ? { resolvedBy: asString(raw.pendingDecision.resolvedBy) } : {}),
          },
        }
      : {}),
    ...(asString(raw.summary) ? { summary: asString(raw.summary) } : {}),
    ...(asString(raw.error) ? { error: asString(raw.error) } : {}),
    ...(typeof raw.merged === "boolean" ? { merged: raw.merged } : {}),
    ...(raw.mergedAt !== undefined ? { mergedAt: asTimestamp(raw.mergedAt) || null } : {}),
    ...(typeof raw.cleanedUp === "boolean" ? { cleanedUp: raw.cleanedUp } : {}),
    ...(isRecord(raw.usage) && typeof raw.usage.totalTokens === "number" ? {
      usage: {
        input: asNonNegativeInt(raw.usage.input),
        output: asNonNegativeInt(raw.usage.output),
        cacheRead: asNonNegativeInt(raw.usage.cacheRead),
        cacheWrite: asNonNegativeInt(raw.usage.cacheWrite),
        totalTokens: asNonNegativeInt(raw.usage.totalTokens),
        cost: typeof raw.usage.cost === "number" && Number.isFinite(raw.usage.cost) ? raw.usage.cost : null,
        ...(typeof raw.usage.steps === "number" ? { steps: asNonNegativeInt(raw.usage.steps) } : {}),
      },
    } : {}),
    ...(raw.startedAt !== undefined ? { startedAt: asTimestamp(raw.startedAt) || null } : {}),
    ...(raw.completedAt !== undefined
      ? { completedAt: asTimestamp(raw.completedAt) || null }
      : raw.finishedAt !== undefined
        ? { completedAt: asTimestamp(raw.finishedAt) || null }
        : {}),
    ...(raw.updatedAt !== undefined ? { updatedAt: asTimestamp(raw.updatedAt) || null } : {}),
  };
}

export function deriveWorkerVerificationState(worker: SwarmWorker): SwarmVerificationState {
  if (
    worker.verificationState === "verified"
    && worker.verifiedArtifactShas
    && worker.artifact?.headSha
    && worker.verifiedArtifactShas[worker.id]
    && worker.verifiedArtifactShas[worker.id] !== worker.artifact.headSha
  ) {
    return "stale";
  }
  if (worker.verificationState) {
    return worker.verificationState;
  }
  if (worker.outcome === "passed") return "verified";
  if (worker.outcome === "unverified") return "unverified";
  if (worker.outcome === "failed") return "failed";
  return "pending";
}

export type SwarmUiLocale = "zh-CN" | "zh-TW" | "en";

export function detectSwarmUiLocale(t: Translate): SwarmUiLocale {
  const passedText = t("swarm.outcome.passed");
  if (passedText === "驗收通過") return "zh-TW";
  if (passedText === "Passed") return "en";
  return "zh-CN";
}

export function workerVerificationLabel(
  state: SwarmVerificationState,
  locale: SwarmUiLocale = "zh-CN",
): string {
  if (locale === "zh-TW") {
    switch (state) {
      case "verified":
        return "已客觀驗證";
      case "unverified":
        return "未設定門禁（待驗證）";
      case "stale":
        return "驗證已過期";
      case "failed":
        return "客觀驗證失敗";
      case "pending":
      default:
        return "待驗證";
    }
  }
  if (locale === "en") {
    switch (state) {
      case "verified":
        return "Verified";
      case "unverified":
        return "Unverified (no gate)";
      case "stale":
        return "Verification stale";
      case "failed":
        return "Verification failed";
      case "pending":
      default:
        return "Pending verification";
    }
  }
  switch (state) {
    case "verified":
      return "已客观验证";
    case "unverified":
      return "未配置门禁（待验证）";
    case "stale":
      return "验证已过期";
    case "failed":
      return "客观验证失败";
    case "pending":
    default:
      return "待验证";
  }
}

export function workerOutcomeLabel(
  outcome: SwarmWorkerOutcome,
  locale: SwarmUiLocale,
  t: Translate,
): string {
  if (outcome === "unverified") {
    if (locale === "zh-TW") return "未設定門禁（待驗證）";
    if (locale === "en") return "Unverified";
    return "未配置门禁（待验证）";
  }
  return t(`swarm.outcome.${outcome}`);
}

export function deriveWorkerGateDisplayState(worker: SwarmWorker): SwarmGateStatus {
  if (worker.gateRepairing) return "repairing";
  if (worker.gateResult) {
    return worker.gateResult.status;
  }
  if (!worker.gateCommand) return "idle";
  if (worker.status === "skipped" || worker.status === "aborted") return "skipped";
  return "idle";
}

export function normalizeSwarmMessage(raw: unknown): SwarmMessage | null {
  if (!isRecord(raw)) return null;
  const text = asString(raw.text);
  const seq = asNonNegativeInt(raw.seq, 0);
  const from = asString(raw.from || raw.agent || raw.sender, "system").trim() || "system";
  const rawKind = asString(raw.kind, "update").toLowerCase();
  const kind: SwarmMessageKind = VALID_MESSAGE_KINDS.has(rawKind as SwarmMessageKind)
    ? (rawKind as SwarmMessageKind)
    : "update";
  const explicitMentions = Array.isArray(raw.mentions)
    ? raw.mentions
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((s) => s.trim().replace(/^@+/, ""))
    : [];
  const mentions = explicitMentions.length > 0 ? explicitMentions : extractMentionsFromText(text);
  const createdAt = asTimestamp(raw.createdAt ?? raw.timestamp ?? raw.time, "");
  return {
    seq,
    from,
    mentions,
    text,
    createdAt,
    kind,
    ...(asString(raw.workerId) ? { workerId: asString(raw.workerId) } : {}),
  };
}

export function normalizeSwarmDiffSummary(raw: unknown, index = 0): SwarmWorktreeDiffSummary | null {
  if (!isRecord(raw)) return null;
  const workerName = asString(raw.workerName || raw.name || raw.workerId, `worker-${index + 1}`);
  const workerId = asString(raw.workerId || raw.id || workerName);
  const branch = asString(raw.branch || raw.worktreeBranch) || undefined;
  const baseBranch = asString(raw.baseBranch) || undefined;
  const rawFiles = Array.isArray(raw.files)
    ? raw.files
    : Array.isArray(raw.changedFiles)
      ? raw.changedFiles
      : [];
  const files: SwarmWorktreeDiffFile[] = [];
  for (const item of rawFiles) {
    if (typeof item === "string" && item.trim()) {
      files.push({ path: item.trim(), additions: 0, deletions: 0 });
    } else if (isRecord(item) && asString(item.path).trim()) {
      files.push({
        path: asString(item.path).trim(),
        ...(asString(item.status) ? { status: asString(item.status) } : {}),
        additions: asNonNegativeInt(item.additions ?? item.insertions ?? item.added, 0),
        deletions: asNonNegativeInt(item.deletions ?? item.removed, 0),
        ...(typeof item.binary === "boolean" ? { binary: item.binary } : {}),
      });
    }
  }
  const insertions = asNonNegativeInt(
    raw.insertions ?? raw.additions ?? raw.added,
    files.reduce((sum, file) => sum + file.additions, 0),
  );
  const deletions = asNonNegativeInt(
    raw.deletions ?? raw.removed,
    files.reduce((sum, file) => sum + file.deletions, 0),
  );
  const filesChanged = asNonNegativeInt(raw.filesChanged ?? raw.fileCount, files.length);
  const isolation: SwarmIsolationMode | undefined =
    raw.isolation === "shared" ? "shared" : raw.isolation === "worktree" ? "worktree" : undefined;
  const hasChanges =
    typeof raw.hasChanges === "boolean"
      ? raw.hasChanges
      : filesChanged > 0 || insertions > 0 || deletions > 0;
  const merged = raw.merged === true;
  const cleanedUp = raw.cleanedUp === true;
  const canMerge =
    typeof raw.canMerge === "boolean"
      ? raw.canMerge
      : hasChanges && !merged && !cleanedUp;

  return {
    workerId,
    workerName,
    ...(branch ? { branch } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(isolation ? { isolation } : {}),
    hasChanges,
    filesChanged,
    insertions,
    deletions,
    files,
    ...(asString(raw.diffStatText || raw.diffPreview || raw.patchPreview || raw.diff)
      ? { diffStatText: asString(raw.diffStatText || raw.diffPreview || raw.patchPreview || raw.diff) }
      : {}),
    merged,
    cleanedUp,
    canMerge,
    ...(asString(raw.reason) ? { reason: asString(raw.reason) } : {}),
    ...(asString(raw.error) ? { error: asString(raw.error) } : {}),
  };
}

export function normalizeSwarmBoard(raw: unknown): SwarmBoard | null {
  if (!isRecord(raw)) return null;
  const inner = isRecord(raw.swarm)
    ? raw.swarm
    : isRecord(raw.board)
      ? raw.board
      : raw;
  const id = asString(inner.id).trim();
  if (!id) return null;

  const goal = asString(inner.goal || inner.prompt || inner.description).trim();
  const title = asString(inner.title || inner.name).trim() || goal.slice(0, 48) || id;
  const rawStatus = asString(inner.status, "idle").toLowerCase();
  const status: SwarmBoardStatus = VALID_BOARD_STATUSES.has(rawStatus as SwarmBoardStatus)
    ? (rawStatus as SwarmBoardStatus)
    : "idle";

  const workersRaw = Array.isArray(inner.workers) ? inner.workers : [];
  const workers = workersRaw
    .map((item, idx) => normalizeSwarmWorker(item, idx))
    .filter((item): item is SwarmWorker => item !== null);

  const messagesRaw = Array.isArray(inner.messages) ? inner.messages : [];
  const messages = mergeSwarmMessages(
    [],
    messagesRaw
      .map((item) => normalizeSwarmMessage(item))
      .filter((item): item is SwarmMessage => item !== null),
  );

  const diffsRaw =
    (Array.isArray(raw.diffs) && raw.diffs) ||
    (Array.isArray(raw.diffSummaries) && raw.diffSummaries) ||
    (Array.isArray(inner.diffs) && inner.diffs) ||
    (Array.isArray(inner.diffSummaries) && inner.diffSummaries) ||
    [];
  const diffSummaries = diffsRaw
    .map((item, idx) => normalizeSwarmDiffSummary(item, idx))
    .filter((item): item is SwarmWorktreeDiffSummary => item !== null);

  const maxConcurrency = clampConcurrency(
    typeof inner.maxConcurrency === "number"
      ? inner.maxConcurrency
      : typeof inner.concurrency === "number"
        ? inner.concurrency
        : workers.length || 2,
  );
  const defaultIsolation: SwarmIsolationMode =
    inner.defaultIsolation === "shared" || inner.isolation === "shared"
      ? "shared"
      : "worktree";
  const lastSeq = asNonNegativeInt(
    inner.lastSeq,
    messages.reduce((max, msg) => Math.max(max, msg.seq), 0),
  );

  return {
    id,
    title,
    goal,
    ...(inner.parentSessionId !== undefined
      ? { parentSessionId: asString(inner.parentSessionId) || null }
      : inner.sessionId !== undefined
        ? { parentSessionId: asString(inner.sessionId) || null }
        : {}),
    ...(asString(inner.workspaceLabel) ? { workspaceLabel: asString(inner.workspaceLabel) } : {}),
    isGitRepo: typeof inner.isGitRepo === "boolean" ? inner.isGitRepo : true,
    ...(asString(inner.baseBranch) ? { baseBranch: asString(inner.baseBranch) } : {}),
    status,
    ...(inner.planMode === "auto" || inner.planMode === "chain" || inner.planMode === "manual"
      ? { planMode: inner.planMode }
      : {}),
    ...(asString(inner.planSummary) ? { planSummary: asString(inner.planSummary) } : {}),
    ...(asString(inner.interruptedAt) ? { interruptedAt: asString(inner.interruptedAt) } : {}),
    ...(asString(inner.interruptedReason) ? { interruptedReason: asString(inner.interruptedReason) } : {}),
    ...(asString(inner.resumedAt) ? { resumedAt: asString(inner.resumedAt) } : {}),
    ...(typeof inner.resumeCount === "number" && Number.isFinite(inner.resumeCount)
      ? { resumeCount: Math.max(0, Math.floor(inner.resumeCount)) }
      : {}),
    ...(typeof inner.autoResume === "boolean" ? { autoResume: inner.autoResume } : {}),
    ...(typeof inner.autoResumeCount === "number" && Number.isFinite(inner.autoResumeCount)
      ? { autoResumeCount: Math.max(0, Math.floor(inner.autoResumeCount)) }
      : {}),
    maxConcurrency,
    defaultIsolation,
    ...(inner.executionEngine === "codex" || inner.executionEngine === "acp" || inner.executionEngine === "pi"
      ? { executionEngine: inner.executionEngine }
      : {}),
    ...(inner.executionBackend === "durable" || inner.executionBackend === "subagent"
      ? { executionBackend: inner.executionBackend }
      : {}),
    ...(typeof inner.maxTotalCostUsd === "number" && Number.isFinite(inner.maxTotalCostUsd) && inner.maxTotalCostUsd > 0 ? { maxTotalCostUsd: inner.maxTotalCostUsd } : {}),
    ...(typeof inner.maxTotalTokens === "number" && Number.isFinite(inner.maxTotalTokens) && inner.maxTotalTokens > 0 ? { maxTotalTokens: Math.floor(inner.maxTotalTokens) } : {}),
    ...(() => {
      if (!isRecord(inner.roleModels)) return {};
      const rm: SwarmRoleModels = {};
      for (const k of SWARM_ROLE_MODEL_KEYS) {
        const v = asString(inner.roleModels[k]).trim();
        if (v) rm[k] = v;
      }
      return Object.keys(rm).length > 0 ? { roleModels: rm } : {};
    })(),
    ...(() => {
      if (!isRecord(inner.resolvedConflicts)) return {};
      const out: Record<string, SwarmResolvedConflictRecord> = {};
      for (const [k, rawRec] of Object.entries(inner.resolvedConflicts)) {
        if (!isRecord(rawRec)) continue;
        const strategy = asString(rawRec.strategy);
        if (strategy !== "pick_worker" && strategy !== "keep_current" && strategy !== "manual") continue;
        out[k] = {
          filePath: asString(rawRec.filePath).trim() || k,
          strategy,
          ...(asString(rawRec.workerId).trim() ? { workerId: asString(rawRec.workerId).trim() } : {}),
          ...(asString(rawRec.workerName).trim() ? { workerName: asString(rawRec.workerName).trim() } : {}),
          ...(asString(rawRec.checkpointRef).trim() ? { checkpointRef: asString(rawRec.checkpointRef).trim() } : {}),
          resolvedAt: asString(rawRec.resolvedAt),
          resolvedBy: asString(rawRec.resolvedBy),
        };
      }
      return Object.keys(out).length > 0 ? { resolvedConflicts: out } : {};
    })(),
    createdAt: asTimestamp(inner.createdAt, ""),
    updatedAt: asTimestamp(inner.updatedAt ?? inner.createdAt, ""),
    ...(inner.completedAt !== undefined
      ? { completedAt: asTimestamp(inner.completedAt) || null }
      : inner.finishedAt !== undefined
        ? { completedAt: asTimestamp(inner.finishedAt) || null }
        : {}),
    lastSeq,
    workers,
    messages,
    diffSummaries,
    ...(inner.lastCheckpointRef !== undefined
      ? { lastCheckpointRef: asString(inner.lastCheckpointRef) || null }
      : raw.checkpointRef !== undefined
        ? { lastCheckpointRef: asString(raw.checkpointRef) || null }
        : {}),
  };
}

export function summarizeSwarmBoard(board: SwarmBoard): SwarmBoardSummary {
  const stats = computeSwarmStats(board);
  return {
    id: board.id,
    title: board.title,
    goal: board.goal,
    ...(board.parentSessionId !== undefined ? { parentSessionId: board.parentSessionId } : {}),
    ...(board.workspaceLabel ? { workspaceLabel: board.workspaceLabel } : {}),
    isGitRepo: board.isGitRepo,
    ...(board.baseBranch ? { baseBranch: board.baseBranch } : {}),
    status: board.status,
    ...(board.planMode ? { planMode: board.planMode } : {}),
    ...(board.interruptedAt ? { interruptedAt: board.interruptedAt } : {}),
    ...(board.interruptedReason ? { interruptedReason: board.interruptedReason } : {}),
    ...(board.resumedAt ? { resumedAt: board.resumedAt } : {}),
    ...(typeof board.resumeCount === "number" ? { resumeCount: board.resumeCount } : {}),
    maxConcurrency: board.maxConcurrency,
    defaultIsolation: board.defaultIsolation,
    ...(board.executionBackend ? { executionBackend: board.executionBackend } : {}),
    workerCount: stats.total,
    activeWorkers: stats.working,
    waitingDecisionWorkers: stats.waitingDecision,
    workingWorkers: stats.workingOnly,
    unmergedWorkers: Math.max(stats.mergeableCount, stats.unmergedArtifactCount),
    unverifiedWorkers: stats.outcomeUnverified + stats.verificationStale,
    completedWorkers: stats.done,
    failedWorkers: stats.failed + stats.outcomeFailed,
    messageCount: board.messages.length,
    lastSeq: board.lastSeq,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
    ...(board.completedAt !== undefined ? { completedAt: board.completedAt } : {}),
  };
}

/**
 * Deduplicates swarm messages by `#seq` (falling back to composite key when `seq === 0`)
 * and returns them strictly sorted in ascending `#seq` order.
 */
export function mergeSwarmMessages(
  existing: readonly SwarmMessage[],
  incoming: readonly SwarmMessage[],
): SwarmMessage[] {
  const bySeq = new Map<number, SwarmMessage>();
  const unsequenced = new Map<string, SwarmMessage>();

  const insert = (msg: SwarmMessage) => {
    if (msg.seq > 0) {
      bySeq.set(msg.seq, msg);
    } else {
      const key = `${msg.from}\u0000${msg.kind}\u0000${msg.createdAt}\u0000${msg.text}`;
      unsequenced.set(key, msg);
    }
  };

  for (const msg of existing) insert(msg);
  for (const msg of incoming) insert(msg);

  const sequenced = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  const rest = [...unsequenced.values()].sort(
    (a, b) => toEpochMs(a.createdAt) - toEpochMs(b.createdAt),
  );
  return [...sequenced, ...rest];
}

const WORKER_STATUS_RANK: Record<SwarmWorkerStatus, number> = {
  waiting_decision: 0,
  working: 1,
  blocked: 2,
  failed: 3,
  waiting: 4,
  done: 5,
  skipped: 6,
  aborted: 7,
};

/**
 * Deterministic Fleet card ordering:
 * active (`working` / gate repairing) -> needs attention (`blocked`, `failed`, or gate-failed `done`)
 * -> queued (`waiting`, fewer unsatisfied dependencies first) -> passed `done` -> `skipped` -> `aborted`.
 */
export function sortSwarmWorkers(workers: readonly SwarmWorker[]): SwarmWorker[] {
  const byName = new Map<string, SwarmWorker>();
  for (const worker of workers) {
    byName.set(worker.name, worker);
    byName.set(worker.id, worker);
  }

  const unsatisfiedNeedsCount = (worker: SwarmWorker): number => {
    let count = 0;
    for (const dep of worker.needs) {
      const upstream = byName.get(dep);
      if (!upstream || (upstream.status !== "done" && upstream.outcome !== "passed" && upstream.outcome !== "unverified")) {
        count += 1;
      }
    }
    return count;
  };

  const effectiveRank = (worker: SwarmWorker): number => {
    if (worker.gateRepairing || worker.gateResult?.status === "repairing") return WORKER_STATUS_RANK.working;
    if (worker.status === "done" && worker.outcome === "failed") return WORKER_STATUS_RANK.failed;
    if (worker.status === "done" && worker.outcome === "blocked") return WORKER_STATUS_RANK.blocked;
    if (deriveWorkerVerificationState(worker) === "stale") return WORKER_STATUS_RANK.blocked;
    return WORKER_STATUS_RANK[worker.status] ?? 9;
  };

  return workers
    .map((worker, index) => ({ worker, index }))
    .sort((a, b) => {
      const rankDiff = effectiveRank(a.worker) - effectiveRank(b.worker);
      if (rankDiff !== 0) return rankDiff;
      if (a.worker.status === "waiting" && b.worker.status === "waiting") {
        const needsDiff = unsatisfiedNeedsCount(a.worker) - unsatisfiedNeedsCount(b.worker);
        if (needsDiff !== 0) return needsDiff;
      }
      return a.index - b.index;
    })
    .map((item) => item.worker);
}

/**
 * Merges a live `SwarmBoardEvent` received over `/api/events/multiplex?channels=swarm:<id>`
 * into the active `SwarmBoard` state immutably.
 */
function applyBoardReplacementEvent(
  current: SwarmBoard | null,
  payload: Record<string, unknown>,
): SwarmBoard | null {
  const nextBoard = normalizeSwarmBoard(payload);
  if (!nextBoard) return current;
  const hasExplicitDiffs =
    Array.isArray(payload.diffs) ||
    Array.isArray(payload.diffSummaries) ||
    (isRecord(payload.board) && (Array.isArray(payload.board.diffs) || Array.isArray(payload.board.diffSummaries))) ||
    (isRecord(payload.swarm) && (Array.isArray(payload.swarm.diffs) || Array.isArray(payload.swarm.diffSummaries)));
  const mergedMessages =
    current && current.id === nextBoard.id
      ? mergeSwarmMessages(current.messages, nextBoard.messages)
      : nextBoard.messages;
  return {
    ...nextBoard,
    messages: mergedMessages,
    lastSeq: Math.max(
      nextBoard.lastSeq,
      mergedMessages.reduce((max, m) => Math.max(max, m.seq), 0),
    ),
    diffSummaries:
      hasExplicitDiffs || !current || current.id !== nextBoard.id
        ? nextBoard.diffSummaries
        : current.diffSummaries,
  };
}

export function applySwarmRealtimeEvent(
  current: SwarmBoard | null,
  payload: unknown,
): SwarmBoard | null {
  if (!isRecord(payload)) return current;

  const eventType = asString(payload.type || payload.event).toLowerCase();

  if (eventType === "board_deleted") {
    const targetId = asString(payload.swarmId || payload.boardId).trim();
    if (!current || !targetId || targetId === current.id) {
      return null;
    }
    return current;
  }

  // Full board snapshot / board replacement (preserve diffSummaries when delta event omits diffs)
  if (
    eventType === "board_snapshot" ||
    eventType === "snapshot" ||
    eventType === "board_updated" ||
    eventType === "board" ||
    (!eventType && typeof payload.id === "string" && Array.isArray(payload.workers))
  ) {
    return applyBoardReplacementEvent(current, payload);
  }

  if (!current) {
    if (isRecord(payload.board) || isRecord(payload.swarm)) {
      return normalizeSwarmBoard(payload);
    }
    return null;
  }

  const targetId = asString(payload.swarmId || payload.boardId).trim();
  if (targetId && targetId !== current.id) {
    return current;
  }

  if (
    eventType === "message_posted" ||
    eventType === "message" ||
    eventType === "board_message"
  ) {
    const msg = normalizeSwarmMessage(payload.message ?? payload.data ?? payload);
    if (!msg) return current;
    const messages = mergeSwarmMessages(current.messages, [msg]);
    return {
      ...current,
      updatedAt: msg.createdAt || asTimestamp(payload.timestamp, current.updatedAt),
      lastSeq: Math.max(current.lastSeq, msg.seq),
      messages,
    };
  }

  if (
    eventType === "worker_updated" ||
    eventType === "worker" ||
    eventType === "worker_status" ||
    eventType === "gate_updated" ||
    eventType === "worker_steered"
  ) {
    if (isRecord(payload.board) && !isRecord(payload.worker)) {
      return applyBoardReplacementEvent(current, payload);
    }
    const workerRaw = isRecord(payload.worker) ? payload.worker : payload;
    const updated = normalizeSwarmWorker(workerRaw);
    if (!updated) return current;
    let found = false;
    const nextWorkers = current.workers.map((item) => {
      if (item.id === updated.id || item.name === updated.name) {
        found = true;
        return {
          ...item,
          ...updated,
          gateResult: updated.gateResult ?? item.gateResult,
        };
      }
      return item;
    });
    if (!found) nextWorkers.push(updated);
    const nextStatus = asString(payload.boardStatus).toLowerCase() as SwarmBoardStatus;
    return {
      ...current,
      status: VALID_BOARD_STATUSES.has(nextStatus) ? nextStatus : current.status,
      updatedAt: asTimestamp(payload.updatedAt ?? payload.timestamp, current.updatedAt),
      workers: nextWorkers,
    };
  }

  if (eventType === "task_updated" && isRecord(payload.board)) {
    return applyBoardReplacementEvent(current, payload);
  }

  if (
    eventType === "diffs_updated" ||
    eventType === "diff_updated" ||
    eventType === "merge_completed" ||
    eventType === "cleanup_completed"
  ) {
    if (isRecord(payload.board) || isRecord(payload.swarm)) {
      return applyBoardReplacementEvent(current, payload);
    }
    const diffsRaw =
      (Array.isArray(payload.diffs) && payload.diffs) ||
      (Array.isArray(payload.diffSummaries) && payload.diffSummaries) ||
      null;
    const nextDiffs = diffsRaw
      ? diffsRaw
          .map((item, idx) => normalizeSwarmDiffSummary(item, idx))
          .filter((item): item is SwarmWorktreeDiffSummary => item !== null)
      : current.diffSummaries;
    const checkpointRef = asString(payload.checkpointRef || payload.lastCheckpointRef) || current.lastCheckpointRef;
    return {
      ...current,
      diffSummaries: nextDiffs,
      lastCheckpointRef: checkpointRef ?? null,
      updatedAt: asTimestamp(payload.updatedAt ?? payload.timestamp, current.updatedAt),
    };
  }

  if (eventType === "status" || eventType === "board_status" || eventType === "stopped") {
    const rawStatus = asString(payload.status, eventType === "stopped" ? "aborted" : "").toLowerCase();
    const nextStatus: SwarmBoardStatus = VALID_BOARD_STATUSES.has(rawStatus as SwarmBoardStatus)
      ? (rawStatus as SwarmBoardStatus)
      : current.status;
    return {
      ...current,
      status: nextStatus,
      updatedAt: asTimestamp(payload.updatedAt ?? payload.timestamp, current.updatedAt),
    };
  }

  return current;
}

export function computeSwarmStats(board: SwarmBoard): SwarmBoardStats {
  let waiting = 0;
  let working = 0;
  let workingOnly = 0;
  let waitingDecision = 0;
  let done = 0;
  let blocked = 0;
  let failed = 0;
  let aborted = 0;
  let skipped = 0;
  let outcomePassed = 0;
  let outcomeUnverified = 0;
  let outcomeFailed = 0;
  let verificationStale = 0;
  let unmergedArtifactCount = 0;
  let hasWorktrees = false;

  for (const w of board.workers) {
    if (w.status === "waiting") waiting += 1;
    else if (w.status === "working" || w.status === "waiting_decision") {
      working += 1;
      if (w.status === "waiting_decision") waitingDecision += 1;
      else workingOnly += 1;
    }
    else if (w.status === "done") done += 1;
    else if (w.status === "blocked") blocked += 1;
    else if (w.status === "failed") failed += 1;
    else if (w.status === "aborted") aborted += 1;
    else if (w.status === "skipped") skipped += 1;

    const vState = deriveWorkerVerificationState(w);
    if (w.outcome === "passed" && vState !== "stale") outcomePassed += 1;
    if (w.outcome === "unverified") outcomeUnverified += 1;
    if (w.outcome === "failed") outcomeFailed += 1;
    if (vState === "stale") verificationStale += 1;
    const hasArtifactChanges = Boolean(
      w.artifact && (w.artifact.changedFiles.length > 0 || w.artifact.commitCount > 0),
    );
    if (
      !w.merged
      && !w.cleanedUp
      && w.status === "done"
      && (w.outcome === "passed" || w.outcome === "unverified" || w.outcome === "pending")
      && hasArtifactChanges
    ) {
      unmergedArtifactCount += 1;
    }
    if (w.effectiveIsolation === "worktree" || w.isolation === "worktree" || Boolean(w.worktreeBranch)) {
      hasWorktrees = true;
    }
  }

  let totalFiles = 0;
  let totalInsertions = 0;
  let totalDeletions = 0;
  let mergeableCount = 0;

  for (const diff of board.diffSummaries) {
    totalFiles += diff.filesChanged;
    totalInsertions += diff.insertions;
    totalDeletions += diff.deletions;
    if (diff.canMerge && !diff.merged && !diff.cleanedUp) {
      mergeableCount += 1;
    }
    if (diff.branch || diff.isolation === "worktree") {
      hasWorktrees = true;
    }
  }

  const isActive =
    board.status === "running" ||
    board.status === "planning" ||
    board.status === "pending" ||
    working > 0;

  return {
    total: board.workers.length,
    waiting,
    working,
    workingOnly,
    waitingDecision,
    done,
    blocked,
    failed,
    aborted,
    skipped,
    outcomePassed,
    outcomeUnverified,
    outcomeFailed,
    verificationStale,
    totalFiles,
    totalInsertions,
    totalDeletions,
    mergeableCount,
    unmergedArtifactCount,
    hasWorktrees,
    isActive,
  };
}

export function workerStatusTone(status: SwarmWorkerStatus): SwarmTone {
  switch (status) {
    case "working":
      return "accent";
    case "waiting_decision":
      return "warning";
    case "done":
      return "ok";
    case "blocked":
      return "warning";
    case "failed":
      return "error";
    case "aborted":
    case "skipped":
    case "waiting":
    default:
      return "muted";
  }
}

export function workerOutcomeTone(outcome: SwarmWorkerOutcome): SwarmTone {
  switch (outcome) {
    case "passed":
      return "ok";
    case "failed":
      return "error";
    case "unverified":
    case "blocked":
      return "warning";
    case "skipped":
    case "pending":
    default:
      return "muted";
  }
}

export function verificationStateTone(state: SwarmVerificationState): SwarmTone {
  switch (state) {
    case "verified":
      return "ok";
    case "failed":
      return "error";
    case "unverified":
    case "stale":
      return "warning";
    case "pending":
    default:
      return "muted";
  }
}

export function gateStatusTone(status: SwarmGateStatus): SwarmTone {
  switch (status) {
    case "passed":
      return "ok";
    case "repairing":
    case "running":
      return "warning";
    case "failed":
      return "error";
    case "skipped":
    case "idle":
    default:
      return "muted";
  }
}

export function boardStatusTone(status: SwarmBoardStatus): SwarmTone {
  switch (status) {
    case "planning":
    case "running":
      return "accent";
    case "done":
    case "completed":
      return "ok";
    case "interrupted":
    case "partial":
    case "partial_failed":
    case "aborted":
    case "stopped":
      return "warning";
    case "failed":
      return "error";
    case "idle":
    case "pending":
    default:
      return "muted";
  }
}

export function canResumeSwarmBoard(board: Pick<SwarmBoard, "status"> | null | undefined): boolean {
  if (!board) return false;
  return (
    board.status === "interrupted" ||
    board.status === "partial" ||
    board.status === "partial_failed" ||
    board.status === "failed" ||
    board.status === "aborted" ||
    board.status === "stopped"
  );
}

export type SwarmStrategyPresetId = "research" | "pipeline" | "parallel";

export interface SwarmStrategyPreset {
  id: SwarmStrategyPresetId;
  chainId: string;
  defaultIsolation: SwarmIsolationMode;
}

export const SWARM_STRATEGY_PRESETS: readonly SwarmStrategyPreset[] = [
  { id: "research", chainId: "audit", defaultIsolation: "shared" },
  { id: "pipeline", chainId: "feature", defaultIsolation: "worktree" },
  { id: "parallel", chainId: "parallel-fix", defaultIsolation: "worktree" },
];

export function inferDraftStrategyId(draft: Pick<SwarmCreateDraft, "chain">): SwarmStrategyPresetId | "custom" {
  const key = draft.chain?.trim().toLowerCase();
  if (key === "audit") return "research";
  if (key === "feature") return "pipeline";
  if (key === "parallel-fix") return "parallel";
  return "custom";
}

export function applyDraftIsolationToggle(
  draft: SwarmCreateDraft,
  useWorktree: boolean,
  roles: readonly SwarmRolePreset[] = SWARM_BUILTIN_ROLE_PRESETS,
): SwarmCreateDraft {
  const nextIsolation: SwarmIsolationMode = useWorktree ? "worktree" : "shared";
  const nextWorkers = draft.workers.map((worker) => {
    const preset = worker.rolePreset
      ? roles.find((r) => r.id === worker.rolePreset || r.name === worker.rolePreset)
      : undefined;
    if (!useWorktree) {
      return { ...worker, isolation: "shared" as SwarmIsolationMode };
    }
    if (preset?.readOnly) {
      return { ...worker, isolation: "shared" as SwarmIsolationMode };
    }
    return { ...worker, isolation: "worktree" as SwarmIsolationMode };
  });
  return {
    ...draft,
    isolation: nextIsolation,
    workers: nextWorkers,
  };
}

export function applyStrategyPresetToDraft(
  draft: SwarmCreateDraft,
  strategyId: SwarmStrategyPresetId,
  chains: readonly SwarmChainTemplate[] = SWARM_BUILTIN_CHAINS,
  roles: readonly SwarmRolePreset[] = SWARM_BUILTIN_ROLE_PRESETS,
): SwarmCreateDraft {
  const preset = SWARM_STRATEGY_PRESETS.find((item) => item.id === strategyId);
  if (!preset) return draft;
  const chained = applyChainTemplateToDraft(draft, preset.chainId, chains, roles);
  return applyDraftIsolationToggle(chained, preset.defaultIsolation === "worktree", roles);
}

export function createDefaultSwarmDraft(
  t: Translate,
  options?: { executionEngine?: SwarmWorkerExecutionEngine },
): SwarmCreateDraft {
  return {
    title: "",
    goal: "",
    autoPlan: true,
    maxConcurrency: 2,
    isolation: "worktree",
    executionEngine: options?.executionEngine ?? "pi",
    autoResume: true,
    executionBackend: "subagent",
    workers: [
      {
        name: "worker-1",
        role: t("swarm.create.defaultRoleImpl"),
        task: "",
        needsText: "",
        isolation: "worktree",
        onUpstreamFailure: "skip",
        gateCommand: "",
      },
      {
        name: "verifier",
        role: t("swarm.create.defaultRoleVerify"),
        task: "",
        needsText: "worker-1",
        isolation: "shared",
        onUpstreamFailure: "skip",
        gateCommand: "",
      },
    ],
  };
}

export function parseNeedsList(needsText: string): string[] {
  return [
    ...new Set(
      needsText
        .split(/[,，\s]+/)
        .map((item) => item.trim().replace(/^@+/, ""))
        .filter(Boolean),
    ),
  ];
}

/**
 * Detects cycles in a worker DAG using Kahn's topological sort algorithm.
 */
export function hasWorkerDependencyCycle(
  workers: readonly Pick<SwarmCreatePayloadWorker, "name" | "needs">[],
): boolean {
  const names = new Set(workers.map((w) => w.name));
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const w of workers) {
    inDegree.set(w.name, 0);
    dependents.set(w.name, []);
  }

  for (const w of workers) {
    for (const dep of w.needs) {
      if (!names.has(dep)) continue;
      if (dep === w.name) return true;
      inDegree.set(w.name, (inDegree.get(w.name) ?? 0) + 1);
      dependents.get(dep)!.push(w.name);
    }
  }

  const queue: string[] = [];
  for (const [name, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(name);
  }

  let visited = 0;
  while (queue.length > 0) {
    const current = queue.shift()!;
    visited += 1;
    for (const next of dependents.get(current) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  return visited !== workers.length;
}

export function validateCreateSwarmDraft(draft: SwarmCreateDraft): SwarmValidationError | null {
  if (!draft.goal.trim()) {
    return { code: "goal_required" };
  }
  if (draft.workers.length === 0) {
    return { code: "workers_required" };
  }

  const seen = new Set<string>();
  const normalizedWorkers: SwarmCreatePayloadWorker[] = [];

  for (let i = 0; i < draft.workers.length; i += 1) {
    const w = draft.workers[i];
    const name = w.name.trim().replace(/^@+/, "");
    if (!name) {
      return { code: "worker_name_required", index: i + 1 };
    }
    if (seen.has(name)) {
      return { code: "duplicate_name", name };
    }
    seen.add(name);
    normalizedWorkers.push({
      name,
      role: w.role.trim() || name,
      task: w.task.trim() || draft.goal.trim(),
      needs: parseNeedsList(w.needsText),
      isolation: w.isolation,
      onUpstreamFailure: w.onUpstreamFailure,
      ...(w.gateCommand.trim() ? { gateCommand: w.gateCommand.trim() } : {}),
    });
  }

  for (const w of normalizedWorkers) {
    for (const need of w.needs) {
      if (!seen.has(need)) {
        return { code: "unknown_need", name: w.name, need };
      }
    }
  }

  if (hasWorkerDependencyCycle(normalizedWorkers)) {
    return { code: "cycle" };
  }

  return null;
}

export function applyChainTemplateToDraft(
  draft: SwarmCreateDraft,
  chainId: string,
  chains: readonly SwarmChainTemplate[] = SWARM_BUILTIN_CHAINS,
  roles: readonly SwarmRolePreset[] = SWARM_BUILTIN_ROLE_PRESETS,
): SwarmCreateDraft {
  if (!chainId) {
    return { ...draft, chain: undefined };
  }
  const template = chains.find((c) => c.id === chainId || c.name === chainId);
  if (!template) {
    return { ...draft, chain: chainId };
  }
  const goalText = draft.goal.trim();
  const workers: SwarmCreateWorkerDraft[] = template.steps.map((step) => {
    const roleMeta = roles.find((r) => r.id === step.rolePreset || r.name === step.rolePreset);
    return {
      name: step.name,
      role: step.role || roleMeta?.role || step.name,
      rolePreset: step.rolePreset,
      ...(step.profile ? { profile: step.profile } : roleMeta?.profile ? { profile: roleMeta.profile } : {}),
      task: goalText ? renderChainTaskTemplate(step.taskTemplate, goalText) : step.taskTemplate,
      needsText: (step.needs ?? []).join(", "),
      isolation: step.isolation ?? roleMeta?.isolation ?? "worktree",
      onUpstreamFailure: step.onUpstreamFailure ?? "skip",
      gateCommand: step.gateCommand ?? "",
    };
  });
  return {
    ...draft,
    chain: template.id,
    maxConcurrency: clampConcurrency(Math.max(draft.maxConcurrency, Math.min(3, workers.length))),
    workers,
  };
}

export function applyRolePresetToWorkerDraft(
  worker: SwarmCreateWorkerDraft,
  rolePresetId: string,
  roles: readonly SwarmRolePreset[] = SWARM_BUILTIN_ROLE_PRESETS,
): SwarmCreateWorkerDraft {
  if (!rolePresetId) {
    const { rolePreset: _rp, profile: _pr, ...rest } = worker;
    return rest;
  }
  const preset = roles.find((r) => r.id === rolePresetId || r.name === rolePresetId);
  if (!preset) return { ...worker, rolePreset: rolePresetId };
  return {
    ...worker,
    rolePreset: preset.id,
    ...(preset.profile ? { profile: preset.profile } : {}),
    role: preset.role || worker.role,
    isolation: preset.isolation,
  };
}

export function normalizeSwarmPresetsPayload(raw: unknown): {
  roles: SwarmRolePreset[];
  chains: SwarmChainTemplate[];
} {
  const rec = isRecord(raw) && isRecord(raw.presets) ? raw.presets : null;
  const roles = rec && Array.isArray(rec.roles) && rec.roles.length > 0
    ? (rec.roles as SwarmRolePreset[])
    : [...SWARM_BUILTIN_ROLE_PRESETS];
  const chains = rec && Array.isArray(rec.chains) && rec.chains.length > 0
    ? (rec.chains as SwarmChainTemplate[])
    : [...SWARM_BUILTIN_CHAINS];
  return { roles, chains };
}

export function applyPlannedDagToDraft(
  draft: SwarmCreateDraft,
  planRaw: unknown,
  roles: readonly SwarmRolePreset[] = SWARM_BUILTIN_ROLE_PRESETS,
): SwarmCreateDraft {
  const rec = isRecord(planRaw) ? planRaw : null;
  const rawWorkers = rec && Array.isArray(rec.workers) ? rec.workers : [];
  if (rawWorkers.length === 0) return draft;

  const workers: SwarmCreateWorkerDraft[] = rawWorkers
    .filter(isRecord)
    .map((w, idx) => {
      const name = asString(w.name || w.id).trim() || `worker-${idx + 1}`;
      const rolePreset = asString(w.rolePreset).trim() || undefined;
      const roleMeta = rolePreset
        ? roles.find((r) => r.id === rolePreset || r.name === rolePreset)
        : undefined;
      const isolation: SwarmIsolationMode =
        w.isolation === "shared" || w.isolation === "worktree"
          ? w.isolation
          : roleMeta?.isolation ?? draft.isolation;
      const needs = Array.isArray(w.needs)
        ? w.needs.filter((n): n is string => typeof n === "string" && n.trim().length > 0).map((n) => n.trim())
        : [];
      return {
        name,
        role: asString(w.role).trim() || roleMeta?.role || name,
        ...(rolePreset ? { rolePreset } : {}),
        ...(asString(w.profile).trim() ? { profile: asString(w.profile).trim() } : {}),
        ...(asString(w.model).trim() ? { model: asString(w.model).trim() } : {}),
        task: asString(w.task).trim() || draft.goal.trim(),
        needsText: needs.join(", "),
        isolation,
        onUpstreamFailure: w.onUpstreamFailure === "continue" ? "continue" : "skip",
        gateCommand: asString(w.gateCommand).trim(),
      };
    });

  if (workers.length === 0) return draft;
  return {
    ...draft,
    chain: undefined,
    maxConcurrency: clampConcurrency(Math.max(draft.maxConcurrency, Math.min(4, workers.length))),
    workers,
  };
}

export function buildCreateSwarmPayload(
  draft: SwarmCreateDraft,
  context?: { sessionId?: string | null; cwd?: string | null; omitWorkersForAutoPlan?: boolean },
): SwarmCreatePayload {
  const goal = draft.goal.trim();
  const title = draft.title.trim();
  const workers: SwarmCreatePayloadWorker[] = draft.workers.map((w) => {
    const name = w.name.trim().replace(/^@+/, "");
    const rawTask = w.task.trim();
    const resolvedTask = rawTask
      ? (rawTask.includes("{goal}") ? renderChainTaskTemplate(rawTask, goal) : rawTask)
      : goal;
    return {
      name,
      role: w.role.trim() || name,
      ...(w.rolePreset?.trim() ? { rolePreset: w.rolePreset.trim() } : {}),
      ...(w.profile?.trim() ? { profile: w.profile.trim() } : {}),
      ...(w.model?.trim() ? { model: w.model.trim() } : {}),
      task: resolvedTask,
      needs: parseNeedsList(w.needsText),
      isolation: w.isolation,
      onUpstreamFailure: w.onUpstreamFailure,
      ...(w.executionEngine ? { executionEngine: w.executionEngine } : {}),
      ...(w.gateCommand.trim() ? { gateCommand: w.gateCommand.trim() } : {}),
    };
  });

  const omitWorkers = Boolean(context?.omitWorkersForAutoPlan && draft.autoPlan && !draft.chain?.trim());

  return {
    ...(title ? { title } : {}),
    goal,
    maxConcurrency: clampConcurrency(draft.maxConcurrency),
    isolation: draft.isolation,
    ...(draft.executionEngine ? { executionEngine: draft.executionEngine } : {}),
    ...(typeof draft.autoResume === "boolean" ? { autoResume: draft.autoResume } : {}),
    ...(draft.executionBackend ? { executionBackend: draft.executionBackend } : {}),
    ...(() => {
      if (!draft.roleModels) return {};
      const cleaned: SwarmRoleModels = {};
      for (const k of SWARM_ROLE_MODEL_KEYS) {
        const v = draft.roleModels[k]?.trim();
        if (v) cleaned[k] = v;
      }
      return Object.keys(cleaned).length > 0 ? { roleModels: cleaned } : {};
    })(),
    ...(draft.chain?.trim() ? { chain: draft.chain.trim() } : {}),
    autoPlan: draft.autoPlan,
    autoStart: true,
    ...(context?.sessionId ? { parentSessionId: context.sessionId } : {}),
    ...(context?.cwd ? { cwd: context.cwd } : {}),
    ...(omitWorkers ? {} : { workers }),
  };
}

export function formatSwarmValidationError(err: SwarmValidationError, t: Translate): string {
  switch (err.code) {
    case "goal_required":
      return t("swarm.create.errGoalRequired");
    case "workers_required":
      return t("swarm.create.errWorkersRequired");
    case "worker_name_required":
      return t("swarm.create.errWorkerNameRequired", { index: err.index ?? 1 });
    case "duplicate_name":
      return t("swarm.create.errDuplicateName", { name: err.name ?? "" });
    case "unknown_need":
      return t("swarm.create.errUnknownNeed", { name: err.name ?? "", need: err.need ?? "" });
    case "cycle":
      return t("swarm.create.errCycle");
  }
}

export function formatSwarmRelativeTime(
  timestamp: string | number | null | undefined,
  nowMs: number,
  t: Translate,
): string {
  const ms = toEpochMs(timestamp);
  if (ms <= 0) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 10) return t("swarm.time.justNow");
  if (diffSec < 60) return t("swarm.time.secondsAgo", { count: diffSec });
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t("swarm.time.minutesAgo", { count: diffMin });
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return t("swarm.time.hoursAgo", { count: diffHours });
  try {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return "";
  }
}

// ── Multiplexed Swarm Channel Subscription + Polling Fallback ──

export interface SwarmChannelSubscriptionOptions {
  swarmId: string;
  mux?: Pick<ClientEventMux, "subscribe">;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  fallbackAfterErrors?: number;
  isVisible?: () => boolean;
  onEvent: (payload: unknown) => void;
  onSnapshot: (board: SwarmBoard) => void;
  onTransportChange?: (mode: SwarmTransportMode, indicator: SwarmSyncIndicator) => void;
  onError?: (message: string) => void;
}

export interface SwarmChannelSubscriptionHandle {
  unsubscribe: () => void;
  getTransportMode: () => SwarmTransportMode;
  resyncNow: () => Promise<SwarmBoard | null>;
}

function muxStatusToIndicator(
  mode: SwarmTransportMode,
  muxStatus: MuxConnectionStatus,
  pollingFailed = false,
): SwarmSyncIndicator {
  if (mode === "closed") return "offline";
  if (mode === "polling") return pollingFailed ? "offline" : "polling";
  if (muxStatus === "connected" || muxStatus === "follower") return "live";
  if (muxStatus === "connecting" || muxStatus === "reconnecting" || muxStatus === "idle") return "connecting";
  return "offline";
}

/**
 * Subscribes to `swarm:<id>` via the shared `/api/events/multiplex` client
 * multiplexer — NEVER creates a standalone `EventSource`.
 * Automatically resyncs via `GET /api/swarm/<id>` on sequence gaps and falls
 * back to bounded polling when the multiplex channel errors or is unavailable.
 */
export function subscribeSwarmBoardChannel(
  options: SwarmChannelSubscriptionOptions,
): SwarmChannelSubscriptionHandle {
  const swarmId = options.swarmId.trim();
  const channel = swarmMuxChannel(swarmId);
  const pollIntervalMs = Math.max(250, options.pollIntervalMs ?? DEFAULT_SWARM_POLL_INTERVAL_MS);
  const fallbackThreshold = Math.max(1, options.fallbackAfterErrors ?? DEFAULT_SWARM_FALLBACK_AFTER_ERRORS);
  const fetchFn = options.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
  const isVisible =
    options.isVisible ??
    (() => (typeof document === "undefined" ? true : document.visibilityState === "visible"));

  let mode: SwarmTransportMode = "multiplex";
  let muxStatus: MuxConnectionStatus = "connecting";
  let pollingFailed = false;
  let consecutiveMuxErrors = 0;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let inFlightAbort: AbortController | null = null;
  let unsubMux: (() => void) | null = null;

  const emitTransport = () => {
    options.onTransportChange?.(mode, muxStatusToIndicator(mode, muxStatus, pollingFailed));
  };

  const stopPolling = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const isClosed = (): boolean => mode === "closed";

  const resyncNow = async (): Promise<SwarmBoard | null> => {
    if (isClosed() || !fetchFn || !swarmId) return null;
    if (inFlightAbort) return null;
    const controller = new AbortController();
    inFlightAbort = controller;
    try {
      const res = await fetchFn(`${SWARM_API_BASE}/${encodeURIComponent(swarmId)}`, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (isClosed() || controller.signal.aborted) return null;
      if (!res.ok) {
        if (mode === "polling" && !pollingFailed) {
          pollingFailed = true;
          emitTransport();
        }
        options.onError?.(`HTTP ${res.status}`);
        return null;
      }
      const json = await res.json();
      if (isClosed()) return null;
      if (pollingFailed) {
        pollingFailed = false;
        emitTransport();
      }
      const board = normalizeSwarmBoard(json);
      if (board) {
        options.onSnapshot(board);
      }
      return board;
    } catch (err) {
      if (!isClosed() && !controller.signal.aborted) {
        if (mode === "polling" && !pollingFailed) {
          pollingFailed = true;
          emitTransport();
        }
        options.onError?.(err instanceof Error ? err.message : String(err));
      }
      return null;
    } finally {
      if (inFlightAbort === controller) {
        inFlightAbort = null;
      }
    }
  };

  const startPollingFallback = () => {
    if (mode === "closed" || mode === "polling") return;
    mode = "polling";
    pollingFailed = false;
    emitTransport();
    void resyncNow();
    stopPolling();
    pollTimer = setInterval(() => {
      if (mode !== "polling") return;
      if (!isVisible()) return;
      void resyncNow();
    }, pollIntervalMs);
  };

  emitTransport();

  try {
    const mux = options.mux ?? getSharedClientEventMux();
    unsubMux = mux.subscribe(channel, {
      onEvent(event) {
        if (mode === "closed") return;
        consecutiveMuxErrors = 0;
        pollingFailed = false;
        if (mode === "polling") {
          stopPolling();
          mode = "multiplex";
          muxStatus = "connected";
          emitTransport();
        } else if (muxStatus !== "connected" && muxStatus !== "follower") {
          muxStatus = "connected";
          emitTransport();
        }
        options.onEvent(event.data);
      },
      onGap() {
        if (mode === "closed") return;
        void resyncNow();
      },
      onStatusChange(status) {
        if (mode === "closed") return;
        muxStatus = status;
        if (status === "connected" || status === "follower") {
          consecutiveMuxErrors = 0;
          pollingFailed = false;
          if (mode === "polling") {
            stopPolling();
            mode = "multiplex";
          }
        }
        emitTransport();
      },
      onError(err: MuxChannelError) {
        if (mode === "closed") return;
        consecutiveMuxErrors += 1;
        const hardUnsupported =
          err.status === 400 || err.status === 404 || err.status === 501;
        if (hardUnsupported || consecutiveMuxErrors >= fallbackThreshold) {
          startPollingFallback();
          return;
        }
        options.onError?.(err.message);
      },
    });
  } catch {
    startPollingFallback();
  }

  return {
    unsubscribe: () => {
      if (mode === "closed") return;
      mode = "closed";
      stopPolling();
      if (inFlightAbort) {
        inFlightAbort.abort();
        inFlightAbort = null;
      }
      if (unsubMux) {
        try {
          unsubMux();
        } catch {}
        unsubMux = null;
      }
      emitTransport();
    },
    getTransportMode: () => mode,
    resyncNow,
  };
}


export function normalizeSwarmUsageSummary(raw: unknown): SwarmAggregatedUsage | null {
  if (!isRecord(raw)) return null;
  const src = isRecord(raw.usageSummary) ? raw.usageSummary : raw;
  if (typeof src.totalTokens !== "number") return null;
  const byWorker: Record<string, SwarmWorkerUsageSummary> = {};
  if (isRecord(src.byWorker)) {
    for (const [k, v] of Object.entries(src.byWorker)) {
      if (!isRecord(v) || typeof v.totalTokens !== "number") continue;
      byWorker[k] = {
        input: asNonNegativeInt(v.input),
        output: asNonNegativeInt(v.output),
        cacheRead: asNonNegativeInt(v.cacheRead),
        cacheWrite: asNonNegativeInt(v.cacheWrite),
        totalTokens: asNonNegativeInt(v.totalTokens),
        cost: typeof v.cost === "number" && Number.isFinite(v.cost) ? v.cost : null,
        ...(typeof v.steps === "number" ? { steps: asNonNegativeInt(v.steps) } : {}),
      };
    }
  }
  return {
    totalInput: asNonNegativeInt(src.totalInput),
    totalOutput: asNonNegativeInt(src.totalOutput),
    totalCacheRead: asNonNegativeInt(src.totalCacheRead),
    totalCacheWrite: asNonNegativeInt(src.totalCacheWrite),
    totalTokens: asNonNegativeInt(src.totalTokens),
    totalCost: typeof src.totalCost === "number" && Number.isFinite(src.totalCost) ? src.totalCost : null,
    workerCountWithUsage: asNonNegativeInt(src.workerCountWithUsage, Object.keys(byWorker).length),
    byWorker,
  };
}

/**
 * Aggregates file-level diffs across all worktree workers and flags files
 * touched by 2+ workers as potential merge conflicts.
 */
export function aggregateSwarmWorktreeDiffs(
  diffs: readonly SwarmWorktreeDiffSummary[],
): SwarmAggregatedDiffFile[] {
  const byPath = new Map<string, SwarmAggregatedDiffFile>();
  for (const diff of diffs) {
    if (!Array.isArray(diff.files)) continue;
    for (const file of diff.files) {
      if (!file.path) continue;
      let entry = byPath.get(file.path);
      if (!entry) {
        entry = {
          path: file.path,
          totalAdditions: 0,
          totalDeletions: 0,
          binary: Boolean(file.binary),
          potentialConflict: false,
          workers: [],
        };
        byPath.set(file.path, entry);
      }
      entry.totalAdditions += Math.max(0, file.additions || 0);
      entry.totalDeletions += Math.max(0, file.deletions || 0);
      if (file.binary) entry.binary = true;
      entry.workers.push({
        workerId: diff.workerId,
        workerName: diff.workerName,
        ...(file.status ? { status: file.status } : {}),
        additions: Math.max(0, file.additions || 0),
        deletions: Math.max(0, file.deletions || 0),
        ...(file.binary ? { binary: true } : {}),
        merged: diff.merged,
        canMerge: diff.canMerge,
      });
      entry.potentialConflict = entry.workers.length >= 2;
    }
  }
  return [...byPath.values()].sort((a, b) => {
    if (a.potentialConflict !== b.potentialConflict) return a.potentialConflict ? -1 : 1;
    return a.path.localeCompare(b.path);
  });
}
