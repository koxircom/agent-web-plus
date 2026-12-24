import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { lstat, mkdtemp, rm, rmdir, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  FS_CHECKPOINT_REF_ROOT,
  WorkspaceSnapshotError,
  captureWorkspaceSnapshot,
  listWorkspaceSnapshots,
  restoreWorkspaceSnapshot,
  validateWorkspaceSnapshotRefForSession,
} from "./workspace-snapshot";

export { FS_CHECKPOINT_REF_ROOT };
export const CHECKPOINT_REF_ROOT = "refs/awp/checkpoints";
export type CheckpointStorageKind = "git" | "filesystem";
export const DEFAULT_MAX_CHECKPOINTS_PER_SESSION = 30;
export const DEFAULT_CHECKPOINT_TIMEOUT_MS = 10_000;
export const DEFAULT_CHECKPOINT_MAX_FILES = 50_000;

const MAX_GIT_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_REF_LENGTH = 256;
const MAX_SUMMARY_LENGTH = 160;
const GIT_IDENTITY_NAME = "AWP Checkpoint";
const GIT_IDENTITY_EMAIL = "awp-checkpoint@local.invalid";

const INHERITED_GIT_ENV_KEYS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_SUPER_PREFIX",
  "GIT_PREFIX",
] as const;

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SAFE_LEAF_RE = /^(\d{6,})-([A-Za-z0-9][A-Za-z0-9_-]{0,63})$/;
const SAFE_ENTRY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SECRET_TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|sk-(?:proj-)?[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._~+/-]{12,})\b/gi;
const SENSITIVE_PATH_RE = /(?:file:\/\/\/?|(?<![\w.-]))(?:\/(?:Users|home|root|tmp|private|volume\d+|workspace|var|etc|opt|mnt|srv|usr|app|data)\/[^\s"'`<>|]+|[A-Za-z]:[\\/][^\s"'`<>|]+)/g;

export type CheckpointKind = "auto" | "pre-rollback" | "manual";

export interface SessionCheckpointEntry {
  id: string;
  ref: string;
  turnId: string;
  createdAt: string;
  summary: string;
  changedFilesCount: number;
  leafEntryId?: string;
  userEntryId?: string;
}

export interface CaptureCheckpointOptions {
  cwd: string;
  sessionId: string;
  turnId?: string | null;
  summary?: string | null;
  leafEntryId?: string | null;
  userEntryId?: string | null;
  kind?: CheckpointKind;
  timeoutMs?: number;
  maxFiles?: number;
  maxCheckpoints?: number;
  env?: NodeJS.ProcessEnv;
  agentDir?: string;
  signal?: AbortSignal;
}

export type CaptureCheckpointSkipReason =
  | "disabled"
  | "invalid-input"
  | "not-a-git-repo"
  | "repo-too-large"
  | "timeout"
  | "aborted"
  | "git-error";

export type CaptureCheckpointResult =
  | {
      captured: true;
      skipped: false;
      checkpoint: SessionCheckpointEntry;
      prunedRefs: string[];
    }
  | {
      captured: false;
      skipped: true;
      reason: CaptureCheckpointSkipReason;
    };

export interface ListCheckpointsOptions {
  timeoutMs?: number;
  maxFiles?: number;
  env?: NodeJS.ProcessEnv;
}

export interface ListCheckpointsResult {
  isGitRepo: boolean;
  storageKind: CheckpointStorageKind;
  checkpoints: SessionCheckpointEntry[];
  skipReason?: CaptureCheckpointSkipReason;
}

export interface RestoreCheckpointOptions {
  timeoutMs?: number;
  maxFiles?: number;
  maxCheckpoints?: number;
  preRollbackLeafEntryId?: string | null;
  preRollbackUserEntryId?: string | null;
  env?: NodeJS.ProcessEnv;
}

export interface RestoreCheckpointResult {
  ok: true;
  restoredRef: string;
  preRollbackRef: string;
  restoredFilesCount: number;
  removedFilesCount: number;
  preRollbackLeafEntryId?: string;
  preRollbackUserEntryId?: string;
}

export type CheckpointErrorCode =
  | "invalid-input"
  | "invalid-ref"
  | "not-a-git-repo"
  | "checkpoint-not-found"
  | "repo-too-large"
  | "timeout"
  | "git-error";

export class CheckpointError extends Error {
  readonly code: CheckpointErrorCode;
  readonly statusCode: number;

  constructor(code: CheckpointErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "CheckpointError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

class GitTimeoutError extends Error {
  constructor() {
    super("Git checkpoint operation timed out");
    this.name = "GitTimeoutError";
  }
}

class GitAbortedError extends Error {
  constructor() {
    super("Git checkpoint operation aborted");
    this.name = "GitAbortedError";
  }
}

class GitCommandError extends Error {
  readonly exitCode: number | null;
  readonly stderr: string;

  constructor(command: string, exitCode: number | null, stderr: string) {
    super(`git ${command} failed with exit code ${exitCode ?? "unknown"}`);
    this.name = "GitCommandError";
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

declare global {
  var __awpGitCheckpointRepoLocks: Map<string, Promise<void>> | undefined;
  var __awpGitCheckpointLastSkips: Map<string, { reason: CaptureCheckpointSkipReason; updatedAt: number }> | undefined;
}

function getRepoLockMap(): Map<string, Promise<void>> {
  if (!globalThis.__awpGitCheckpointRepoLocks) {
    globalThis.__awpGitCheckpointRepoLocks = new Map();
  }
  return globalThis.__awpGitCheckpointRepoLocks;
}

function getSkipReasonMap(): Map<string, { reason: CaptureCheckpointSkipReason; updatedAt: number }> {
  if (!globalThis.__awpGitCheckpointLastSkips) {
    globalThis.__awpGitCheckpointLastSkips = new Map();
  }
  return globalThis.__awpGitCheckpointLastSkips;
}

function recordCheckpointSkip(lockKey: string, sessionId: string, reason: CaptureCheckpointSkipReason): void {
  if (reason === "aborted" || reason === "invalid-input") return;
  const map = getSkipReasonMap();
  const entry = { reason, updatedAt: Date.now() };
  map.set(`${lockKey}::${sessionId}`, entry);
  map.set(lockKey, entry);
  if (map.size > 400) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
}

function clearCheckpointSkip(lockKey: string, sessionId: string): void {
  const map = getSkipReasonMap();
  map.delete(`${lockKey}::${sessionId}`);
  map.delete(lockKey);
}

function getLastCheckpointSkip(lockKey: string, sessionId: string): CaptureCheckpointSkipReason | undefined {
  const map = getSkipReasonMap();
  return map.get(`${lockKey}::${sessionId}`)?.reason ?? map.get(lockKey)?.reason;
}

async function withRepoLock<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
  const locks = getRepoLockMap();
  const previous = locks.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(
    () => current,
    () => current,
  );
  locks.set(lockKey, tail);
  await previous.catch(() => {});
  try {
    return await task();
  } finally {
    release();
    if (locks.get(lockKey) === tail) {
      locks.delete(lockKey);
    }
  }
}

export function isAutoCheckpointEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.PI_WEB_AUTO_CHECKPOINT?.trim().toLowerCase();
  if (!raw) return true;
  return raw !== "0" && raw !== "false" && raw !== "off" && raw !== "no";
}

function resolvePositiveIntFromEnv(
  envValue: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number(envValue?.trim());
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function resolveTimeoutMs(override: number | undefined, env: NodeJS.ProcessEnv): number {
  if (typeof override === "number" && Number.isFinite(override) && override >= 1) {
    return Math.floor(override);
  }
  return resolvePositiveIntFromEnv(
    env.PI_WEB_CHECKPOINT_TIMEOUT_MS,
    DEFAULT_CHECKPOINT_TIMEOUT_MS,
    500,
    120_000,
  );
}

function resolveMaxFiles(override: number | undefined, env: NodeJS.ProcessEnv): number {
  if (typeof override === "number" && Number.isFinite(override) && override >= 1) {
    return Math.floor(override);
  }
  return resolvePositiveIntFromEnv(
    env.PI_WEB_CHECKPOINT_MAX_FILES,
    DEFAULT_CHECKPOINT_MAX_FILES,
    100,
    1_000_000,
  );
}

function resolveMaxCheckpoints(override: number | undefined, env: NodeJS.ProcessEnv): number {
  if (typeof override === "number" && Number.isFinite(override) && override >= 1) {
    return Math.floor(override);
  }
  return resolvePositiveIntFromEnv(
    env.PI_WEB_CHECKPOINT_MAX_PER_SESSION,
    DEFAULT_MAX_CHECKPOINTS_PER_SESSION,
    1,
    500,
  );
}

export function sanitizeCheckpointSessionId(sessionId: string): string {
  const trimmed = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!trimmed) {
    throw new CheckpointError("invalid-input", 400, "会话标识无效");
  }
  if (SAFE_SESSION_ID_RE.test(trimmed) && !trimmed.endsWith(".lock")) {
    return trimmed;
  }
  const digest = createHash("sha256").update(trimmed).digest("hex").slice(0, 16);
  const rawPrefix = trimmed
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const prefix = rawPrefix && /^[A-Za-z0-9]/.test(rawPrefix) ? rawPrefix : "session";
  return `${prefix}-${digest}`;
}

export function sanitizeCheckpointEntryId(entryId?: string | null): string | undefined {
  if (typeof entryId !== "string") return undefined;
  const trimmed = entryId.trim();
  if (!trimmed || trimmed.length > 128) return undefined;
  if (/[\u0000-\u001f\u007f\s/\\]/.test(trimmed) || trimmed.includes("..")) {
    return undefined;
  }
  return SAFE_ENTRY_ID_RE.test(trimmed) ? trimmed : undefined;
}

export function sanitizeCheckpointTurnId(turnId?: string | null): string {
  const trimmed = typeof turnId === "string" ? turnId.trim() : "";
  if (!trimmed) return "turn";
  const cleaned = trimmed
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!cleaned) return "turn";
  return /^[A-Za-z0-9]/.test(cleaned) ? cleaned : `t-${cleaned}`.slice(0, 64);
}

export function checkpointRefPrefixForSession(sessionId: string): string {
  return `${CHECKPOINT_REF_ROOT}/${sanitizeCheckpointSessionId(sessionId)}/`;
}

export function validateCheckpointRefForSession(
  sessionId: string,
  ref: string,
):
  | { valid: true; ref: string; id: string; seq: number; turnId: string; storageKind: CheckpointStorageKind }
  | { valid: false; reason: string } {
  if (typeof ref !== "string" || !ref || ref.length > MAX_REF_LENGTH) {
    return { valid: false, reason: "empty-or-too-long" };
  }
  if (ref.startsWith(`${FS_CHECKPOINT_REF_ROOT}/`)) {
    const fsValidation = validateWorkspaceSnapshotRefForSession(sessionId, ref);
    if (!fsValidation.valid) return fsValidation;
    return { ...fsValidation, storageKind: "filesystem" };
  }
  if (/[\u0000-\u001f\u007f\s~^:?*[\]\\]/.test(ref) || ref.includes("..") || ref.includes("@{") || ref.endsWith(".lock")) {
    return { valid: false, reason: "unsafe-ref-chars" };
  }
  let prefix: string;
  try {
    prefix = checkpointRefPrefixForSession(sessionId);
  } catch {
    return { valid: false, reason: "invalid-session-id" };
  }
  if (!ref.startsWith(prefix)) {
    return { valid: false, reason: "namespace-mismatch" };
  }
  const leaf = ref.slice(prefix.length);
  if (leaf.includes("/")) {
    return { valid: false, reason: "nested-ref-not-allowed" };
  }
  const match = SAFE_LEAF_RE.exec(leaf);
  if (!match) {
    return { valid: false, reason: "invalid-leaf-format" };
  }
  const seq = Number(match[1]);
  if (!Number.isSafeInteger(seq) || seq < 1) {
    return { valid: false, reason: "invalid-sequence" };
  }
  return {
    valid: true,
    ref,
    id: leaf,
    seq,
    turnId: match[2],
    storageKind: "git",
  };
}

export function sanitizeCheckpointSummary(
  summary?: string | null,
  fallback = "自动快照",
  redactPaths: readonly string[] = [],
): string {
  const raw = typeof summary === "string" ? summary : "";
  let cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ");
  for (const candidate of redactPaths) {
    const trimmed = candidate?.trim();
    if (!trimmed || trimmed.length < 2) continue;
    cleaned = cleaned.split(trimmed).join("[path]");
    const slashVariant = trimmed.replace(/\\/g, "/");
    if (slashVariant !== trimmed) {
      cleaned = cleaned.split(slashVariant).join("[path]");
    }
  }
  const normalized = cleaned
    .replace(SECRET_TOKEN_RE, "[redacted]")
    .replace(SENSITIVE_PATH_RE, "[path]")
    .trim();
  if (!normalized) return fallback;
  return normalized.length > MAX_SUMMARY_LENGTH
    ? `${normalized.slice(0, MAX_SUMMARY_LENGTH - 1)}…`
    : normalized;
}

function buildCleanGitEnv(
  baseEnv: NodeJS.ProcessEnv,
  extraEnv?: Record<string, string>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of INHERITED_GIT_ENV_KEYS) {
    delete env[key];
  }
  env.LC_ALL = "C";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      env[key] = value;
    }
  }
  return env;
}

function remainingBudgetMs(deadline: number): number {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new GitTimeoutError();
  }
  return remaining;
}

interface RunGitOptions {
  deadline: number;
  baseEnv: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  extraEnv?: Record<string, string>;
  stdin?: string;
  allowNonZeroExit?: boolean;
  maxOutputBytes?: number;
}

interface RunGitResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

async function runGit(
  cwd: string,
  args: string[],
  options: RunGitOptions,
): Promise<RunGitResult> {
  if (options.signal?.aborted) {
    throw new GitAbortedError();
  }
  const timeoutMs = remainingBudgetMs(options.deadline);
  const maxOutputBytes = options.maxOutputBytes ?? MAX_GIT_OUTPUT_BYTES;
  const fullArgs = ["-C", cwd, "-c", "core.fsmonitor=false", "-c", "core.quotepath=false", ...args];

  return await new Promise<RunGitResult>((resolvePromise, rejectPromise) => {
    const child = spawn("git", fullArgs, {
      env: buildCleanGitEnv(options.baseEnv, options.extraEnv),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let overflowed = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const onSignalAbort = () => {
      aborted = true;
      terminateChild();
    };

    const cleanupTimers = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onSignalAbort);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    };

    const terminateChild = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore already-exited process.
      }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // Ignore already-exited process.
          }
        }, 500);
        killTimer.unref?.();
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminateChild();
    }, timeoutMs);
    timer.unref?.();
    if (options.signal) {
      if (options.signal.aborted) {
        onSignalAbort();
      } else {
        options.signal.addEventListener("abort", onSignalAbort, { once: true });
      }
    }

    child.stdin.on("error", () => {});
    if (options.stdin !== undefined) {
      child.stdin.end(options.stdin, "utf8");
    } else {
      child.stdin.end();
    }

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxOutputBytes) {
        overflowed = true;
        terminateChild();
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= 256 * 1024) {
        stderrChunks.push(chunk);
      }
    });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      rejectPromise(error);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      if (aborted || options.signal?.aborted) {
        rejectPromise(new GitAbortedError());
        return;
      }
      if (timedOut) {
        rejectPromise(new GitTimeoutError());
        return;
      }
      if (overflowed) {
        rejectPromise(new GitCommandError(args[0] ?? "command", code, "output exceeded limit"));
        return;
      }
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (code !== 0 && !options.allowNonZeroExit) {
        rejectPromise(new GitCommandError(args[0] ?? "command", code, stderr));
        return;
      }
      resolvePromise({ exitCode: code, stdout, stderr });
    });
  });
}

async function checkRepoFilesWithinLimit(
  repoRoot: string,
  maxFiles: number,
  deadline: number,
  baseEnv: NodeJS.ProcessEnv,
): Promise<{ ok: true; fileCount: number } | { ok: false; fileCount: number }> {
  const timeoutMs = remainingBudgetMs(deadline);
  const fullArgs = [
    "-C",
    repoRoot,
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.quotepath=false",
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
  ];

  return await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("git", fullArgs, {
      env: buildCleanGitEnv(baseEnv),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let fileCount = 0;
    let settled = false;
    let timedOut = false;
    let exceeded = false;
    let stderr = "";
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupTimers = () => {
      clearTimeout(timer);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    };

    const terminateChild = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore already-exited process.
      }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // Ignore already-exited process.
          }
        }, 500);
        killTimer.unref?.();
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminateChild();
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on("data", (chunk: Buffer) => {
      if (exceeded || timedOut) return;
      for (let i = 0; i < chunk.length; i += 1) {
        if (chunk[i] === 0) {
          fileCount += 1;
          if (fileCount > maxFiles) {
            exceeded = true;
            terminateChild();
            return;
          }
        }
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString("utf8");
    });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      rejectPromise(error);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      if (timedOut) {
        rejectPromise(new GitTimeoutError());
        return;
      }
      if (exceeded) {
        resolvePromise({ ok: false, fileCount });
        return;
      }
      if (code !== 0) {
        rejectPromise(new GitCommandError("ls-files", code, stderr));
        return;
      }
      resolvePromise({ ok: true, fileCount });
    });
  });
}

function canonicalLockKey(repoRoot: string): string {
  try {
    return realpathSync(repoRoot);
  } catch {
    return path.resolve(repoRoot);
  }
}

async function resolveGitRepositoryRoot(
  cwd: string,
  deadline: number,
  baseEnv: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<{ repoRoot: string; lockKey: string } | null> {
  const trimmed = typeof cwd === "string" ? cwd.trim() : "";
  if (!trimmed) return null;
  try {
    const info = await stat(trimmed);
    if (!info.isDirectory()) return null;
  } catch {
    return null;
  }

  const result = await runGit(
    trimmed,
    ["rev-parse", "--show-toplevel", "--is-inside-work-tree"],
    { deadline, baseEnv, signal, allowNonZeroExit: true },
  );
  if (result.exitCode !== 0) return null;
  const lines = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2 || lines[1] !== "true" || !lines[0]) return null;
  const repoRoot = lines[0];
  return { repoRoot, lockKey: canonicalLockKey(repoRoot) };
}

interface ParsedRefRecord extends SessionCheckpointEntry {
  seq: number;
}

function parseTrailers(body: string): Map<string, string> {
  const trailers = new Map<string, string>();
  for (const rawLine of body.split(/\r?\n/)) {
    const idx = rawLine.indexOf(":");
    if (idx <= 0) continue;
    const key = rawLine.slice(0, idx).trim();
    const value = rawLine.slice(idx + 1).trim();
    if (key.startsWith("AWP-")) {
      trailers.set(key, value);
    }
  }
  return trailers;
}

async function listSessionCheckpointsInRepo(
  repoRoot: string,
  sessionId: string,
  deadline: number,
  baseEnv: NodeJS.ProcessEnv,
): Promise<ParsedRefRecord[]> {
  const prefix = checkpointRefPrefixForSession(sessionId);
  const result = await runGit(
    repoRoot,
    [
      "for-each-ref",
      "--format=%(refname)%00%(committerdate:iso-strict)%00%(subject)%00%(body)%1e",
      prefix,
    ],
    { deadline, baseEnv },
  );

  const records: ParsedRefRecord[] = [];
  for (const rawRecord of result.stdout.split("\x1e")) {
    const trimmed = rawRecord.replace(/^\r?\n+|\r?\n+$/g, "");
    if (!trimmed) continue;
    const parts = trimmed.split("\0");
    if (parts.length < 4) continue;
    const [refname, committerDate, subject, body] = parts;
    const validation = validateCheckpointRefForSession(sessionId, refname);
    if (!validation.valid) continue;

    const trailers = parseTrailers(body);
    const turnId = sanitizeCheckpointTurnId(trailers.get("AWP-Turn-Id") ?? validation.turnId);
    const createdAt = trailers.get("AWP-Created-At") || committerDate || new Date(0).toISOString();
    const rawCount = Number(trailers.get("AWP-Changed-Files"));
    const changedFilesCount = Number.isInteger(rawCount) && rawCount >= 0 ? rawCount : 0;
    const summary = sanitizeCheckpointSummary(subject, "自动快照", [repoRoot]);
    const leafEntryId = sanitizeCheckpointEntryId(trailers.get("AWP-Leaf-Entry-Id"));
    const userEntryId = sanitizeCheckpointEntryId(trailers.get("AWP-User-Entry-Id"));

    records.push({
      id: validation.id,
      ref: validation.ref,
      turnId,
      createdAt,
      summary,
      changedFilesCount,
      ...(leafEntryId ? { leafEntryId } : {}),
      ...(userEntryId ? { userEntryId } : {}),
      seq: validation.seq,
    });
  }

  records.sort((a, b) => b.seq - a.seq);
  return records;
}

function countNulSeparatedEntries(output: string): number {
  let count = 0;
  for (let i = 0; i < output.length; i += 1) {
    if (output.charCodeAt(i) === 0) count += 1;
  }
  return count;
}

function formatCommitMessage(input: {
  summary: string;
  id: string;
  safeSessionId: string;
  turnId: string;
  kind: CheckpointKind;
  createdAt: string;
  changedFilesCount: number;
  leafEntryId?: string;
  userEntryId?: string;
}): string {
  const lines = [
    input.summary,
    "",
    "AWP-Checkpoint-Version: 1",
    `AWP-Checkpoint-Id: ${input.id}`,
    `AWP-Session-Id: ${input.safeSessionId}`,
    `AWP-Turn-Id: ${input.turnId}`,
    `AWP-Kind: ${input.kind}`,
    `AWP-Created-At: ${input.createdAt}`,
    `AWP-Changed-Files: ${input.changedFilesCount}`,
  ];
  if (input.leafEntryId) {
    lines.push(`AWP-Leaf-Entry-Id: ${input.leafEntryId}`);
  }
  if (input.userEntryId) {
    lines.push(`AWP-User-Entry-Id: ${input.userEntryId}`);
  }
  return lines.join("\n");
}

interface CaptureLockedParams {
  repoRoot: string;
  sessionId: string;
  turnId?: string | null;
  summary?: string | null;
  leafEntryId?: string | null;
  userEntryId?: string | null;
  kind: CheckpointKind;
  maxFiles: number;
  maxCheckpoints: number;
  deadline: number;
  baseEnv: NodeJS.ProcessEnv;
  preserveRefs?: readonly string[];
}

interface CaptureLockedOutcome {
  checkpoint: SessionCheckpointEntry;
  treeOid: string;
  commitOid: string;
  prunedRefs: string[];
}

async function captureCheckpointLocked(params: CaptureLockedParams): Promise<
  | { captured: true; outcome: CaptureLockedOutcome }
  | { captured: false; reason: "repo-too-large" }
> {
  const { repoRoot, sessionId, deadline, baseEnv } = params;
  const sizeCheck = await checkRepoFilesWithinLimit(repoRoot, params.maxFiles, deadline, baseEnv);
  if (!sizeCheck.ok) {
    return { captured: false, reason: "repo-too-large" };
  }

  const safeSessionId = sanitizeCheckpointSessionId(sessionId);
  const existing = await listSessionCheckpointsInRepo(repoRoot, sessionId, deadline, baseEnv);
  const maxSeq = existing.reduce((highest, item) => Math.max(highest, item.seq), 0);
  const previousRef = existing[0]?.ref ?? null;

  const headCheck = await runGit(
    repoRoot,
    ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
    { deadline, baseEnv, allowNonZeroExit: true },
  );
  const headCommit = headCheck.exitCode === 0 ? headCheck.stdout.trim() || null : null;

  const tempDir = await mkdtemp(path.join(tmpdir(), "awp-git-cp-"));
  const tempIndexPath = path.join(tempDir, "index");
  const indexEnv = { GIT_INDEX_FILE: tempIndexPath };
  let treeOid = "";
  try {
    if (headCommit) {
      await runGit(repoRoot, ["read-tree", headCommit], {
        deadline,
        baseEnv,
        extraEnv: indexEnv,
      });
    }
    await runGit(repoRoot, ["add", "-A", "--", "."], {
      deadline,
      baseEnv,
      extraEnv: indexEnv,
    });
    const writeTree = await runGit(repoRoot, ["write-tree"], {
      deadline,
      baseEnv,
      extraEnv: indexEnv,
    });
    treeOid = writeTree.stdout.trim();
    if (!treeOid) {
      throw new GitCommandError("write-tree", 0, "empty tree oid");
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }

  let changedFilesCount = 0;
  const baseTreeTarget = previousRef
    ? `${previousRef}^{tree}`
    : headCommit
      ? `${headCommit}^{tree}`
      : null;

  if (baseTreeTarget) {
    const diff = await runGit(
      repoRoot,
      ["diff-tree", "-r", "-z", "--no-renames", "--name-only", baseTreeTarget, treeOid],
      { deadline, baseEnv },
    );
    changedFilesCount = countNulSeparatedEntries(diff.stdout);
  } else {
    const listed = await runGit(
      repoRoot,
      ["ls-tree", "-r", "-z", "--name-only", treeOid],
      { deadline, baseEnv },
    );
    changedFilesCount = countNulSeparatedEntries(listed.stdout);
  }

  const nextSeq = maxSeq + 1;
  const seqStr = String(nextSeq).padStart(6, "0");
  const safeTurnId = sanitizeCheckpointTurnId(params.turnId);
  const id = `${seqStr}-${safeTurnId}`;
  const ref = `${CHECKPOINT_REF_ROOT}/${safeSessionId}/${id}`;
  const createdAt = new Date().toISOString();
  const fallbackSummary = params.kind === "pre-rollback" ? "回滚前自动备份" : "自动快照";
  const cleanSummary = sanitizeCheckpointSummary(params.summary, fallbackSummary, [repoRoot]);
  const cleanLeafEntryId = sanitizeCheckpointEntryId(params.leafEntryId);
  const cleanUserEntryId = sanitizeCheckpointEntryId(params.userEntryId);

  const commitMessage = formatCommitMessage({
    summary: cleanSummary,
    id,
    safeSessionId,
    turnId: safeTurnId,
    kind: params.kind,
    createdAt,
    changedFilesCount,
    ...(cleanLeafEntryId ? { leafEntryId: cleanLeafEntryId } : {}),
    ...(cleanUserEntryId ? { userEntryId: cleanUserEntryId } : {}),
  });

  const commitArgs = ["-c", "commit.gpgsign=false", "commit-tree", treeOid];
  if (headCommit) {
    commitArgs.push("-p", headCommit);
  }
  commitArgs.push("-m", commitMessage);

  const commitResult = await runGit(repoRoot, commitArgs, {
    deadline,
    baseEnv,
    extraEnv: {
      GIT_AUTHOR_NAME: GIT_IDENTITY_NAME,
      GIT_AUTHOR_EMAIL: GIT_IDENTITY_EMAIL,
      GIT_COMMITTER_NAME: GIT_IDENTITY_NAME,
      GIT_COMMITTER_EMAIL: GIT_IDENTITY_EMAIL,
      GIT_AUTHOR_DATE: createdAt,
      GIT_COMMITTER_DATE: createdAt,
    },
  });
  const commitOid = commitResult.stdout.trim();
  if (!commitOid) {
    throw new GitCommandError("commit-tree", 0, "empty commit oid");
  }

  await runGit(repoRoot, ["update-ref", ref, commitOid], {
    deadline,
    baseEnv,
  });

  const checkpoint: SessionCheckpointEntry = {
    id,
    ref,
    turnId: safeTurnId,
    createdAt,
    summary: cleanSummary,
    changedFilesCount,
    ...(cleanLeafEntryId ? { leafEntryId: cleanLeafEntryId } : {}),
    ...(cleanUserEntryId ? { userEntryId: cleanUserEntryId } : {}),
  };

  const preserveSet = new Set<string>([ref, ...(params.preserveRefs ?? [])]);
  const allByAge = [...existing, { ...checkpoint, seq: nextSeq }].sort((a, b) => a.seq - b.seq);
  const prunedRefs: string[] = [];
  let remainingCount = allByAge.length;

  for (const candidate of allByAge) {
    if (remainingCount <= params.maxCheckpoints) break;
    if (preserveSet.has(candidate.ref)) continue;
    await runGit(repoRoot, ["update-ref", "-d", candidate.ref], {
      deadline,
      baseEnv,
      allowNonZeroExit: true,
    });
    prunedRefs.push(candidate.ref);
    remainingCount -= 1;
  }

  return {
    captured: true,
    outcome: {
      checkpoint,
      treeOid,
      commitOid,
      prunedRefs,
    },
  };
}

function mapWorkspaceSnapshotError(error: WorkspaceSnapshotError): CheckpointError {
  const codeMap: Record<WorkspaceSnapshotError["code"], CheckpointErrorCode> = {
    "invalid-input": "invalid-input",
    "invalid-ref": "invalid-ref",
    "workspace-not-found": "not-a-git-repo",
    "checkpoint-not-found": "checkpoint-not-found",
    "workspace-too-large": "repo-too-large",
    "timeout": "timeout",
    "snapshot-error": "git-error",
  };
  return new CheckpointError(codeMap[error.code] ?? "git-error", error.statusCode, error.message);
}

export async function captureSessionCheckpoint(
  options: CaptureCheckpointOptions,
): Promise<CaptureCheckpointResult> {
  if (options?.signal?.aborted) {
    return { captured: false, skipped: true, reason: "aborted" };
  }
  const baseEnv = options?.env ?? process.env;
  const resolvedAgentDir =
    options?.agentDir?.trim()
    || baseEnv.PI_CODING_AGENT_DIR?.trim()
    || baseEnv.PI_AGENT_DIR?.trim()
    || process.env.PI_CODING_AGENT_DIR?.trim()
    || process.env.PI_AGENT_DIR?.trim()
    || undefined;
  if (
    !options
    || typeof options.cwd !== "string"
    || !options.cwd.trim()
    || typeof options.sessionId !== "string"
    || !options.sessionId.trim()
  ) {
    return { captured: false, skipped: true, reason: "invalid-input" };
  }
  const cwdLockKey = canonicalLockKey(options.cwd);
  if (!isAutoCheckpointEnabled(baseEnv) && options.kind !== "manual" && options.kind !== "pre-rollback") {
    recordCheckpointSkip(cwdLockKey, options.sessionId, "disabled");
    return { captured: false, skipped: true, reason: "disabled" };
  }

  const timeoutMs = resolveTimeoutMs(options.timeoutMs, baseEnv);
  const maxFiles = resolveMaxFiles(options.maxFiles, baseEnv);
  const maxCheckpoints = resolveMaxCheckpoints(options.maxCheckpoints, baseEnv);
  const deadline = Date.now() + timeoutMs;
  let activeLockKey = cwdLockKey;

  try {
    const resolved = await resolveGitRepositoryRoot(options.cwd, deadline, baseEnv, options.signal);
    if (options.signal?.aborted) {
      return { captured: false, skipped: true, reason: "aborted" };
    }
    if (!resolved) {
      const remainingMs = Math.max(1, deadline - Date.now());
      const fsResult = await captureWorkspaceSnapshot({
        cwd: options.cwd,
        sessionId: options.sessionId,
        turnId: options.turnId,
        summary: options.summary,
        leafEntryId: options.leafEntryId,
        userEntryId: options.userEntryId,
        kind: options.kind ?? "auto",
        timeoutMs: remainingMs,
        ...(options.maxFiles !== undefined ? { maxFiles: options.maxFiles } : {}),
        maxCheckpoints,
        env: baseEnv,
        ...(resolvedAgentDir ? { agentDir: resolvedAgentDir } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (!fsResult.captured) {
        const reasonMap: Record<string, CaptureCheckpointSkipReason> = {
          "invalid-input": "invalid-input",
          "workspace-not-found": "not-a-git-repo",
          "workspace-too-large": "repo-too-large",
          "timeout": "timeout",
          "aborted": "aborted",
          "snapshot-error": "git-error",
        };
        const reason = reasonMap[fsResult.reason] ?? "git-error";
        recordCheckpointSkip(activeLockKey, options.sessionId, reason);
        return { captured: false, skipped: true, reason };
      }
      clearCheckpointSkip(activeLockKey, options.sessionId);
      return {
        captured: true,
        skipped: false,
        checkpoint: fsResult.checkpoint,
        prunedRefs: fsResult.prunedRefs,
      };
    }

    activeLockKey = resolved.lockKey;
    return await withRepoLock(resolved.lockKey, async () => {
      const result = await captureCheckpointLocked({
        repoRoot: resolved.repoRoot,
        sessionId: options.sessionId,
        turnId: options.turnId,
        summary: options.summary,
        leafEntryId: options.leafEntryId,
        userEntryId: options.userEntryId,
        kind: options.kind ?? "auto",
        maxFiles,
        maxCheckpoints,
        deadline,
        baseEnv,
      });
      if (!result.captured) {
        recordCheckpointSkip(resolved.lockKey, options.sessionId, result.reason);
        return { captured: false, skipped: true, reason: result.reason };
      }
      clearCheckpointSkip(resolved.lockKey, options.sessionId);
      return {
        captured: true,
        skipped: false,
        checkpoint: result.outcome.checkpoint,
        prunedRefs: result.outcome.prunedRefs,
      };
    });
  } catch (error) {
    if (error instanceof GitAbortedError || options.signal?.aborted) {
      return { captured: false, skipped: true, reason: "aborted" };
    }
    const reason: CaptureCheckpointSkipReason = error instanceof GitTimeoutError ? "timeout" : "git-error";
    recordCheckpointSkip(activeLockKey, options.sessionId, reason);
    return { captured: false, skipped: true, reason };
  }
}

/**
 * Side-effect-free, non-throwing entry point designed for background turn-end
 * capture in AgentSessionWrapper. Never blocks or throws into the agent loop.
 */
export async function captureSessionCheckpointBestEffort(
  options: CaptureCheckpointOptions,
): Promise<CaptureCheckpointResult> {
  try {
    return await captureSessionCheckpoint({ ...options, kind: options.kind ?? "auto" });
  } catch {
    return { captured: false, skipped: true, reason: "git-error" };
  }
}

export async function listSessionCheckpoints(
  cwd: string,
  sessionId: string,
  options: ListCheckpointsOptions = {},
): Promise<ListCheckpointsResult> {
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    throw new CheckpointError("invalid-input", 400, "会话标识无效");
  }
  const baseEnv = options.env ?? process.env;
  const timeoutMs = resolveTimeoutMs(options.timeoutMs, baseEnv);
  const maxFiles = resolveMaxFiles(options.maxFiles, baseEnv);
  const deadline = Date.now() + timeoutMs;

  try {
    const resolved = await resolveGitRepositoryRoot(cwd, deadline, baseEnv);
    if (!resolved) {
      const remainingMs = Math.max(1, deadline - Date.now());
      const fsCheckpoints = await listWorkspaceSnapshots(cwd, sessionId, {
        timeoutMs: remainingMs,
        env: baseEnv,
      });
      let skipReason: CaptureCheckpointSkipReason | undefined;
      if (fsCheckpoints.length === 0) {
        const last = getLastCheckpointSkip(canonicalLockKey(cwd), sessionId);
        if (last && last !== "not-a-git-repo") skipReason = last;
      }
      return {
        isGitRepo: false,
        storageKind: "filesystem",
        checkpoints: fsCheckpoints,
        ...(skipReason ? { skipReason } : {}),
      };
    }
    const records = await listSessionCheckpointsInRepo(
      resolved.repoRoot,
      sessionId,
      deadline,
      baseEnv,
    );
    let skipReason: CaptureCheckpointSkipReason | undefined;
    if (records.length === 0) {
      if (!isAutoCheckpointEnabled(baseEnv)) {
        skipReason = "disabled";
      } else {
        const cached = getLastCheckpointSkip(resolved.lockKey, sessionId);
        if (cached) {
          skipReason = cached;
        } else {
          const sizeCheck = await checkRepoFilesWithinLimit(resolved.repoRoot, maxFiles, deadline, baseEnv);
          if (!sizeCheck.ok) skipReason = "repo-too-large";
        }
      }
    }
    return {
      isGitRepo: true,
      storageKind: "git",
      checkpoints: records.map(({ id, ref, turnId, createdAt, summary, changedFilesCount, leafEntryId, userEntryId }) => ({
        id,
        ref,
        turnId,
        createdAt,
        summary,
        changedFilesCount,
        ...(leafEntryId ? { leafEntryId } : {}),
        ...(userEntryId ? { userEntryId } : {}),
      })),
      ...(skipReason ? { skipReason } : {}),
    };
  } catch (error) {
    if (error instanceof CheckpointError) throw error;
    if (error instanceof WorkspaceSnapshotError) throw mapWorkspaceSnapshotError(error);
    if (error instanceof GitTimeoutError) {
      throw new CheckpointError("timeout", 504, "读取快照列表超时");
    }
    throw new CheckpointError("git-error", 500, "读取快照列表失败");
  }
}

function resolveSafeWorktreePath(repoRoot: string, gitRelPath: string): string {
  if (!gitRelPath || gitRelPath.includes("\0") || path.isAbsolute(gitRelPath)) {
    throw new CheckpointError("git-error", 500, "快照路径校验失败");
  }
  const segments = gitRelPath.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === ".." || seg === ".git")) {
    throw new CheckpointError("git-error", 500, "快照路径校验失败");
  }
  const resolvedRoot = path.resolve(repoRoot);
  const fullPath = path.resolve(resolvedRoot, ...segments);
  const relativePath = path.relative(resolvedRoot, fullPath);
  if (
    !relativePath
    || relativePath === ".."
    || relativePath.startsWith(`..${path.sep}`)
    || path.isAbsolute(relativePath)
  ) {
    throw new CheckpointError("git-error", 500, "快照路径校验失败");
  }
  return fullPath;
}

async function pruneEmptyParentDirs(repoRoot: string, removedFilePath: string): Promise<void> {
  const resolvedRoot = path.resolve(repoRoot);
  let current = path.dirname(removedFilePath);
  while (current !== resolvedRoot) {
    const relativePath = path.relative(resolvedRoot, current);
    if (!relativePath || relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
      break;
    }
    if (path.basename(current) === ".git") break;
    try {
      await rmdir(current);
    } catch {
      break;
    }
    current = path.dirname(current);
  }
}

function parseDiffTreeNameStatusZ(output: string): Array<{ status: string; path: string }> {
  const tokens = output.split("\0");
  const changes: Array<{ status: string; path: string }> = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const status = tokens[i];
    const relPath = tokens[i + 1];
    if (!status || !relPath) continue;
    changes.push({ status, path: relPath });
  }
  return changes;
}

export async function restoreSessionCheckpoint(
  cwd: string,
  sessionId: string,
  ref: string,
  options: RestoreCheckpointOptions = {},
): Promise<RestoreCheckpointResult> {
  if (typeof cwd !== "string" || !cwd.trim() || typeof sessionId !== "string" || !sessionId.trim()) {
    throw new CheckpointError("invalid-input", 400, "会话或工作区参数无效");
  }
  const validation = validateCheckpointRefForSession(sessionId, ref);
  if (!validation.valid) {
    throw new CheckpointError("invalid-ref", 400, "快照引用无效或不属于当前会话");
  }

  const baseEnv = options.env ?? process.env;
  const timeoutMs = resolveTimeoutMs(options.timeoutMs, baseEnv);
  const maxFiles = resolveMaxFiles(options.maxFiles, baseEnv);
  const maxCheckpoints = resolveMaxCheckpoints(options.maxCheckpoints, baseEnv);
  const deadline = Date.now() + timeoutMs;

  try {
    const resolved = await resolveGitRepositoryRoot(cwd, deadline, baseEnv);
    if (validation.storageKind === "filesystem") {
      if (resolved) {
        throw new CheckpointError("invalid-ref", 400, "当前工作区为 Git 仓库，请使用 Git 快照引用");
      }
      const remainingMs = Math.max(1, deadline - Date.now());
      return await restoreWorkspaceSnapshot(cwd, sessionId, validation.ref, {
        timeoutMs: remainingMs,
        ...(options.maxFiles !== undefined ? { maxFiles: options.maxFiles } : {}),
        maxCheckpoints,
        preRollbackLeafEntryId: options.preRollbackLeafEntryId,
        preRollbackUserEntryId: options.preRollbackUserEntryId,
        env: baseEnv,
      });
    }
    if (!resolved) {
      throw new CheckpointError("not-a-git-repo", 409, "当前工作区不是 Git 仓库");
    }

    return await withRepoLock(resolved.lockKey, async () => {
      const targetCheck = await runGit(
        resolved.repoRoot,
        ["rev-parse", "--verify", "--quiet", `${validation.ref}^{tree}`],
        { deadline, baseEnv, allowNonZeroExit: true },
      );
      const targetTreeOid = targetCheck.exitCode === 0 ? targetCheck.stdout.trim() : "";
      if (!targetTreeOid) {
        throw new CheckpointError("checkpoint-not-found", 404, "未找到指定的快照");
      }

      const preBackup = await captureCheckpointLocked({
        repoRoot: resolved.repoRoot,
        sessionId,
        turnId: "pre-rollback",
        summary: "回滚前自动备份",
        leafEntryId: options.preRollbackLeafEntryId,
        userEntryId: options.preRollbackUserEntryId,
        kind: "pre-rollback",
        maxFiles,
        maxCheckpoints,
        deadline,
        baseEnv,
        preserveRefs: [validation.ref],
      });
      if (!preBackup.captured) {
        throw new CheckpointError("repo-too-large", 409, "仓库文件数超过安全限制，已中止回滚");
      }

      const currentTreeOid = preBackup.outcome.treeOid;
      const preRollbackRef = preBackup.outcome.checkpoint.ref;

      const diffResult = await runGit(
        resolved.repoRoot,
        ["diff-tree", "-r", "-z", "--no-renames", "--name-status", currentTreeOid, targetTreeOid],
        { deadline, baseEnv },
      );
      const changes = parseDiffTreeNameStatusZ(diffResult.stdout);

      const pathsToRemove: string[] = [];
      const pathsToRestore: string[] = [];
      let removedFilesCount = 0;

      for (const change of changes) {
        const statusCode = change.status[0];
        if (statusCode === "D") {
          pathsToRemove.push(change.path);
          removedFilesCount += 1;
        } else if (statusCode === "T") {
          pathsToRemove.push(change.path);
          pathsToRestore.push(change.path);
        } else {
          pathsToRestore.push(change.path);
        }
      }

      for (const relPath of pathsToRemove) {
        const fullPath = resolveSafeWorktreePath(resolved.repoRoot, relPath);
        try {
          const entryStat = await lstat(fullPath);
          if (entryStat.isDirectory() && !entryStat.isSymbolicLink()) {
            continue;
          }
          await unlink(fullPath);
          await pruneEmptyParentDirs(resolved.repoRoot, fullPath);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException)?.code;
          if (code !== "ENOENT") {
            throw error;
          }
        }
      }

      if (pathsToRestore.length > 0) {
        for (const relPath of pathsToRestore) {
          resolveSafeWorktreePath(resolved.repoRoot, relPath);
        }
        const tempDir = await mkdtemp(path.join(tmpdir(), "awp-git-restore-"));
        const tempIndexPath = path.join(tempDir, "index");
        const indexEnv = { GIT_INDEX_FILE: tempIndexPath };
        try {
          await runGit(resolved.repoRoot, ["read-tree", targetTreeOid], {
            deadline,
            baseEnv,
            extraEnv: indexEnv,
          });
          await runGit(resolved.repoRoot, ["checkout-index", "-f", "-z", "--stdin"], {
            deadline,
            baseEnv,
            extraEnv: indexEnv,
            stdin: `${pathsToRestore.join("\0")}\0`,
          });
        } finally {
          await rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
      }

      return {
        ok: true,
        restoredRef: validation.ref,
        preRollbackRef,
        restoredFilesCount: pathsToRestore.length,
        removedFilesCount,
        ...(preBackup.outcome.checkpoint.leafEntryId ? { preRollbackLeafEntryId: preBackup.outcome.checkpoint.leafEntryId } : {}),
        ...(preBackup.outcome.checkpoint.userEntryId ? { preRollbackUserEntryId: preBackup.outcome.checkpoint.userEntryId } : {}),
      };
    });
  } catch (error) {
    if (error instanceof CheckpointError) throw error;
    if (error instanceof WorkspaceSnapshotError) throw mapWorkspaceSnapshotError(error);
    if (error instanceof GitTimeoutError) {
      throw new CheckpointError("timeout", 504, "快照回滚超时，请稍后重试");
    }
    throw new CheckpointError("git-error", 500, "快照回滚失败");
  }
}
