import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

export const FS_CHECKPOINT_REF_ROOT = "fs/awp/checkpoints";
export const DEFAULT_SNAPSHOT_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_SNAPSHOT_MAX_FILES = 5_000;
export const DEFAULT_SNAPSHOT_MAX_TOTAL_BYTES = 128 * 1024 * 1024;
export const DEFAULT_SNAPSHOT_MAX_CHECKPOINTS = 30;
export const DEFAULT_SNAPSHOT_TIMEOUT_MS = 10_000;

export const DEFAULT_SNAPSHOT_IGNORED_NAMES = new Set<string>([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  "out",
  ".cache",
  ".turbo",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  ".DS_Store",
]);

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SAFE_LEAF_RE = /^(\d{6,})-([A-Za-z0-9][A-Za-z0-9_-]{0,63})$/;
const SAFE_ENTRY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const MAX_REF_LENGTH = 256;
const MAX_SUMMARY_LENGTH = 160;
const SECRET_TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|sk-(?:proj-)?[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._~+/-]{12,})\b/gi;
const SENSITIVE_PATH_RE = /(?:file:\/\/\/?|(?<![\w.-]))(?:\/(?:Users|home|root|tmp|private|volume\d+|workspace|var|etc|opt|mnt|srv|usr|app|data)\/[^\s"'`<>|]+|[A-Za-z]:[\\/][^\s"'`<>|]+)/g;

export type WorkspaceSnapshotKind = "auto" | "pre-rollback" | "manual";

export interface WorkspaceSnapshotEntry {
  id: string;
  ref: string;
  turnId: string;
  createdAt: string;
  summary: string;
  changedFilesCount: number;
  leafEntryId?: string;
  userEntryId?: string;
}

export interface WorkspaceSnapshotManifestFile {
  path: string;
  kind: "file" | "symlink";
  sha256?: string;
  size: number;
  mode: number;
  mtimeMs?: number;
  linkTarget?: string;
}

export interface WorkspaceSnapshotManifest {
  version: 1;
  id: string;
  ref: string;
  seq: number;
  sessionId: string;
  turnId: string;
  kind: WorkspaceSnapshotKind;
  createdAt: string;
  summary: string;
  changedFilesCount: number;
  totalFiles: number;
  totalBytes: number;
  skippedFilesCount?: number;
  skippedPaths?: string[];
  leafEntryId?: string;
  userEntryId?: string;
  files: WorkspaceSnapshotManifestFile[];
}

export interface WorkspaceSnapshotFsDeps {
  readFile?: typeof readFile;
  writeFile?: typeof writeFile;
  unlink?: typeof unlink;
  rm?: typeof rm;
  rename?: typeof rename;
  chmod?: typeof chmod;
  symlink?: typeof symlink;
}

export interface CaptureWorkspaceSnapshotOptions {
  cwd: string;
  sessionId: string;
  turnId?: string | null;
  summary?: string | null;
  leafEntryId?: string | null;
  userEntryId?: string | null;
  kind?: WorkspaceSnapshotKind;
  timeoutMs?: number;
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxCheckpoints?: number;
  env?: NodeJS.ProcessEnv;
  agentDir?: string;
  signal?: AbortSignal;
  preserveRefs?: readonly string[];
  requiredPaths?: ReadonlySet<string>;
  failOnRequiredReadError?: boolean;
  deps?: WorkspaceSnapshotFsDeps;
}

export type CaptureWorkspaceSnapshotSkipReason =
  | "invalid-input"
  | "workspace-not-found"
  | "workspace-too-large"
  | "timeout"
  | "aborted"
  | "snapshot-error";

export type CaptureWorkspaceSnapshotResult =
  | {
      captured: true;
      skipped: false;
      checkpoint: WorkspaceSnapshotEntry;
      prunedRefs: string[];
      skippedOversizedFiles: string[];
    }
  | {
      captured: false;
      skipped: true;
      reason: CaptureWorkspaceSnapshotSkipReason;
    };

export interface ListWorkspaceSnapshotsOptions {
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface RestoreWorkspaceSnapshotOptions {
  timeoutMs?: number;
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxCheckpoints?: number;
  preRollbackLeafEntryId?: string | null;
  preRollbackUserEntryId?: string | null;
  env?: NodeJS.ProcessEnv;
  deps?: WorkspaceSnapshotFsDeps;
}

export interface RestoreWorkspaceSnapshotResult {
  ok: true;
  restoredRef: string;
  preRollbackRef: string;
  restoredFilesCount: number;
  removedFilesCount: number;
  preRollbackLeafEntryId?: string;
  preRollbackUserEntryId?: string;
}

export type WorkspaceSnapshotErrorCode =
  | "invalid-input"
  | "invalid-ref"
  | "workspace-not-found"
  | "checkpoint-not-found"
  | "workspace-too-large"
  | "timeout"
  | "snapshot-error";

export type WorkspaceSnapshotErrorExtendedCode =
  | WorkspaceSnapshotErrorCode
  | "unbacked-affected-files";

export class WorkspaceSnapshotError extends Error {
  readonly code: WorkspaceSnapshotErrorCode | (string & {});
  readonly statusCode: number;
  readonly preRollbackRef?: string;

  constructor(
    code: WorkspaceSnapshotErrorExtendedCode,
    statusCode: number,
    message: string,
    preRollbackRef?: string,
  ) {
    super(message);
    this.name = "WorkspaceSnapshotError";
    this.code = code;
    this.statusCode = statusCode;
    if (preRollbackRef) {
      this.preRollbackRef = preRollbackRef;
    }
  }
}

class SnapshotTimeoutError extends Error {
  constructor() {
    super("Workspace snapshot operation timed out");
    this.name = "SnapshotTimeoutError";
  }
}

class SnapshotAbortedError extends Error {
  constructor() {
    super("Workspace snapshot operation aborted");
    this.name = "SnapshotAbortedError";
  }
}

declare global {
  var __awpWorkspaceSnapshotLocks: Map<string, Promise<void>> | undefined;
}

function getWorkspaceLockMap(): Map<string, Promise<void>> {
  if (!globalThis.__awpWorkspaceSnapshotLocks) {
    globalThis.__awpWorkspaceSnapshotLocks = new Map();
  }
  return globalThis.__awpWorkspaceSnapshotLocks;
}

async function withWorkspaceLock<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
  const locks = getWorkspaceLockMap();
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

function resolveSnapshotAgentDir(env: NodeJS.ProcessEnv = process.env, explicitAgentDir?: string): string {
  const explicit = explicitAgentDir?.trim();
  if (explicit) return path.resolve(explicit);
  const override = env.PI_CODING_AGENT_DIR?.trim() || env.PI_AGENT_DIR?.trim();
  if (override) return path.resolve(override);
  const procOverride = process.env.PI_CODING_AGENT_DIR?.trim() || process.env.PI_AGENT_DIR?.trim();
  if (procOverride) return path.resolve(procOverride);
  return getAgentDir();
}

function buildExcludedAgentSubdirs(agentDir: string): string[] {
  const candidates = [
    path.join(agentDir, "state"),
    path.join(agentDir, "sessions"),
    path.join(agentDir, "durable"),
  ];
  const roots = new Set<string>();
  for (const c of candidates) {
    const resolved = path.resolve(c);
    roots.add(resolved);
    try {
      roots.add(realpathSync(resolved));
    } catch {
      // Directory may not exist yet; resolved path still prevents self-capture.
    }
  }
  return [...roots];
}

function resolvePositiveInt(
  override: number | undefined,
  envValue: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof override === "number" && Number.isFinite(override) && override >= 1) {
    return Math.min(max, Math.max(1, Math.floor(override)));
  }
  const parsed = Number(envValue?.trim());
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function sanitizeSnapshotSessionId(sessionId: string): string {
  const trimmed = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!trimmed) {
    throw new WorkspaceSnapshotError("invalid-input", 400, "会话标识无效");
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

function sanitizeSnapshotEntryId(entryId?: string | null): string | undefined {
  if (typeof entryId !== "string") return undefined;
  const trimmed = entryId.trim();
  if (!trimmed || trimmed.length > 128) return undefined;
  if (/[\u0000-\u001f\u007f\s/\\]/.test(trimmed) || trimmed.includes("..")) {
    return undefined;
  }
  return SAFE_ENTRY_ID_RE.test(trimmed) ? trimmed : undefined;
}

function sanitizeSnapshotTurnId(turnId?: string | null): string {
  const trimmed = typeof turnId === "string" ? turnId.trim() : "";
  if (!trimmed) return "turn";
  const cleaned = trimmed
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!cleaned) return "turn";
  return /^[A-Za-z0-9]/.test(cleaned) ? cleaned : `t-${cleaned}`.slice(0, 64);
}

function sanitizeSnapshotSummary(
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

export function workspaceSnapshotRefPrefixForSession(sessionId: string): string {
  return `${FS_CHECKPOINT_REF_ROOT}/${sanitizeSnapshotSessionId(sessionId)}/`;
}

export function validateWorkspaceSnapshotRefForSession(
  sessionId: string,
  ref: string,
):
  | { valid: true; ref: string; id: string; seq: number; turnId: string }
  | { valid: false; reason: string } {
  if (typeof ref !== "string" || !ref || ref.length > MAX_REF_LENGTH) {
    return { valid: false, reason: "empty-or-too-long" };
  }
  if (
    /[\u0000-\u001f\u007f\s~^:?*[\]\\]/.test(ref)
    || ref.includes("..")
    || ref.includes("@{")
    || ref.endsWith(".lock")
  ) {
    return { valid: false, reason: "unsafe-ref-chars" };
  }
  let prefix: string;
  try {
    prefix = workspaceSnapshotRefPrefixForSession(sessionId);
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
  };
}

function isWithinRoot(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function isEqualOrWithinRoot(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function resolveSafeWorkspacePath(workspaceRoot: string, relPosixPath: string): string {
  if (!relPosixPath || relPosixPath.includes("\0") || relPosixPath.includes("\\") || path.isAbsolute(relPosixPath)) {
    throw new WorkspaceSnapshotError("snapshot-error", 500, "快照路径校验失败");
  }
  const segments = relPosixPath.split("/");
  if (
    segments.some(
      (seg) =>
        seg === ""
        || seg === "."
        || seg === ".."
        || DEFAULT_SNAPSHOT_IGNORED_NAMES.has(seg),
    )
  ) {
    throw new WorkspaceSnapshotError("snapshot-error", 500, "快照路径校验失败");
  }
  const fullPath = path.resolve(workspaceRoot, ...segments);
  if (!isWithinRoot(workspaceRoot, fullPath)) {
    throw new WorkspaceSnapshotError("snapshot-error", 500, "快照路径校验失败");
  }
  return fullPath;
}

async function resolveNearestRealParent(targetPath: string): Promise<string | null> {
  let probe = targetPath;
  while (true) {
    try {
      return await realpath(probe);
    } catch {
      const parent = path.dirname(probe);
      if (parent === probe) return null;
      probe = parent;
    }
  }
}

async function isSymlinkTargetInsideRoot(
  realWorkspaceRoot: string,
  linkFullPath: string,
  linkTarget: string,
): Promise<boolean> {
  if (!linkTarget || linkTarget.includes("\0")) return false;
  const resolvedTarget = path.isAbsolute(linkTarget)
    ? path.resolve(linkTarget)
    : path.resolve(path.dirname(linkFullPath), linkTarget);
  if (!isEqualOrWithinRoot(realWorkspaceRoot, resolvedTarget)) {
    return false;
  }
  try {
    const realTarget = await realpath(linkFullPath);
    return isEqualOrWithinRoot(realWorkspaceRoot, realTarget);
  } catch {
    // Dangling symlink: check nearest existing ancestor of resolvedTarget
    const nearestReal = await resolveNearestRealParent(resolvedTarget);
    if (!nearestReal) return false;
    return isEqualOrWithinRoot(realWorkspaceRoot, nearestReal);
  }
}

function assertBudget(deadline: number, signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new SnapshotAbortedError();
  }
  if (Date.now() > deadline) {
    throw new SnapshotTimeoutError();
  }
}

function getSessionSnapshotDirs(agentDir: string, safeSessionId: string): {
  sessionDir: string;
  blobsDir: string;
  manifestsDir: string;
} {
  const sessionDir = path.join(agentDir, "state", "checkpoints", safeSessionId);
  return {
    sessionDir,
    blobsDir: path.join(sessionDir, "blobs"),
    manifestsDir: path.join(sessionDir, "manifests"),
  };
}

async function resolveExistingWorkspaceRoot(cwd: string): Promise<string | null> {
  const trimmed = typeof cwd === "string" ? cwd.trim() : "";
  if (!trimmed) return null;
  try {
    const info = await stat(trimmed);
    if (!info.isDirectory()) return null;
    return realpathSync(trimmed);
  } catch {
    return null;
  }
}

interface ScannedWorkspaceFile {
  path: string;
  fullPath: string;
  kind: "file" | "symlink";
  size: number;
  mode: number;
  mtimeMs?: number;
  linkTarget?: string;
}

interface WorkspaceScanResult {
  tooLarge: boolean;
  files: ScannedWorkspaceFile[];
  totalBytes: number;
  skippedOversizedFiles: string[];
}

async function scanWorkspace(
  realWorkspaceRoot: string,
  options: {
    maxFiles: number;
    maxFileBytes: number;
    maxTotalBytes: number;
    deadline: number;
    signal?: AbortSignal;
    excludedRoots?: readonly string[];
    requiredPaths?: ReadonlySet<string>;
    failOnRequiredReadError?: boolean;
  },
): Promise<WorkspaceScanResult> {
  const files: ScannedWorkspaceFile[] = [];
  const skippedOversizedFiles: string[] = [];
  let totalBytes = 0;
  const excludedRoots = options.excludedRoots ?? [];

  async function walkDir(absDir: string, relPrefix: string): Promise<boolean> {
    assertBudget(options.deadline, options.signal);
    const entries = await readdir(absDir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of entries) {
      assertBudget(options.deadline, options.signal);
      const name = entry.name;
      if (!name || name === "." || name === ".." || DEFAULT_SNAPSHOT_IGNORED_NAMES.has(name)) {
        continue;
      }

      const fullPath = path.join(absDir, name);
      if (excludedRoots.some((ex) => isEqualOrWithinRoot(ex, fullPath))) {
        continue;
      }
      const relPosix = relPrefix ? `${relPrefix}/${name}` : name;
      const isRequired = Boolean(options.requiredPaths?.has(relPosix));
      let entryStat: Awaited<ReturnType<typeof lstat>>;
      try {
        entryStat = await lstat(fullPath);
      } catch (error) {
        if (options.failOnRequiredReadError && isRequired) {
          throw new WorkspaceSnapshotError("unbacked-affected-files", 409, `受影响文件状态读取失败，已中止操作：${relPosix}`);
        }
        throw error;
      }

      if (entryStat.isSymbolicLink()) {
        let target: string;
        try {
          target = await readlink(fullPath);
        } catch (error) {
          if (options.failOnRequiredReadError && isRequired) {
            throw new WorkspaceSnapshotError("unbacked-affected-files", 409, `受影响软链读取失败，已中止操作：${relPosix}`);
          }
          throw error;
        }
        const safe = await isSymlinkTargetInsideRoot(realWorkspaceRoot, fullPath, target);
        if (!safe) {
          continue;
        }
        if (files.length + 1 > options.maxFiles) {
          return false;
        }
        files.push({
          path: relPosix,
          fullPath,
          kind: "symlink",
          size: 0,
          mode: entryStat.mode & 0o777,
          linkTarget: target,
        });
        continue;
      }

      if (entryStat.isDirectory()) {
        const ok = await walkDir(fullPath, relPosix);
        if (!ok) return false;
        continue;
      }

      if (!entryStat.isFile()) {
        continue;
      }

      if (!isRequired && entryStat.size > options.maxFileBytes) {
        skippedOversizedFiles.push(relPosix);
        continue;
      }

      if (files.length + 1 > options.maxFiles || totalBytes + entryStat.size > options.maxTotalBytes) {
        return false;
      }

      totalBytes += entryStat.size;
      files.push({
        path: relPosix,
        fullPath,
        kind: "file",
        size: entryStat.size,
        mode: entryStat.mode & 0o777,
        mtimeMs: Number.isFinite(entryStat.mtimeMs) ? entryStat.mtimeMs : undefined,
      });
    }
    return true;
  }

  const withinLimits = await walkDir(realWorkspaceRoot, "");
  if (!withinLimits) {
    return {
      tooLarge: true,
      files: [],
      totalBytes,
      skippedOversizedFiles,
    };
  }

  return {
    tooLarge: false,
    files,
    totalBytes,
    skippedOversizedFiles,
  };
}

async function atomicWriteFile(destPath: string, data: string | Buffer): Promise<void> {
  const dir = path.dirname(destPath);
  const tmpPath = path.join(dir, `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    await writeFile(tmpPath, data);
    await rename(tmpPath, destPath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

async function readManifestRecords(
  manifestsDir: string,
  sessionId: string,
  redactPaths: readonly string[],
): Promise<Array<{ manifest: WorkspaceSnapshotManifest; seq: number; fileName: string }>> {
  let names: string[];
  try {
    names = await readdir(manifestsDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  const records: Array<{ manifest: WorkspaceSnapshotManifest; seq: number; fileName: string }> = [];
  for (const fileName of names) {
    if (!fileName.endsWith(".json") || fileName.startsWith(".")) continue;
    const fullPath = path.join(manifestsDir, fileName);
    try {
      const raw = await readFile(fullPath, "utf8");
      const parsed = JSON.parse(raw) as WorkspaceSnapshotManifest;
      if (!parsed || parsed.version !== 1 || typeof parsed.ref !== "string") continue;
      const validation = validateWorkspaceSnapshotRefForSession(sessionId, parsed.ref);
      if (!validation.valid) continue;
      if (validation.id !== parsed.id || `${validation.id}.json` !== fileName) continue;

      const normalized: WorkspaceSnapshotManifest = {
        ...parsed,
        turnId: sanitizeSnapshotTurnId(parsed.turnId || validation.turnId),
        summary: sanitizeSnapshotSummary(parsed.summary, "自动快照", redactPaths),
        changedFilesCount:
          typeof parsed.changedFilesCount === "number" && Number.isInteger(parsed.changedFilesCount) && parsed.changedFilesCount >= 0
            ? parsed.changedFilesCount
            : 0,
        leafEntryId: sanitizeSnapshotEntryId(parsed.leafEntryId),
        userEntryId: sanitizeSnapshotEntryId(parsed.userEntryId),
        files: Array.isArray(parsed.files) ? parsed.files : [],
      };
      records.push({ manifest: normalized, seq: validation.seq, fileName });
    } catch {
      // Ignore corrupted or partial manifest entries
    }
  }

  records.sort((a, b) => b.seq - a.seq);
  return records;
}

function countManifestChanges(
  previousFiles: readonly WorkspaceSnapshotManifestFile[] | null,
  currentFiles: readonly WorkspaceSnapshotManifestFile[],
): number {
  if (!previousFiles) {
    return currentFiles.length;
  }
  const prevMap = new Map<string, WorkspaceSnapshotManifestFile>();
  for (const file of previousFiles) {
    prevMap.set(file.path, file);
  }
  let changed = 0;
  const seen = new Set<string>();
  for (const file of currentFiles) {
    seen.add(file.path);
    const prev = prevMap.get(file.path);
    if (!prev) {
      changed += 1;
      continue;
    }
    if (
      prev.kind !== file.kind
      || prev.sha256 !== file.sha256
      || prev.linkTarget !== file.linkTarget
      || (prev.mode & 0o111) !== (file.mode & 0o111)
    ) {
      changed += 1;
    }
  }
  for (const prev of previousFiles) {
    if (!seen.has(prev.path)) {
      changed += 1;
    }
  }
  return changed;
}

async function cleanupUnreferencedBlobs(
  blobsDir: string,
  manifestsDir: string,
  sessionId: string,
  redactPaths: readonly string[],
): Promise<void> {
  const remaining = await readManifestRecords(manifestsDir, sessionId, redactPaths);
  const referenced = new Set<string>();
  for (const record of remaining) {
    for (const file of record.manifest.files) {
      if (file.kind === "file" && file.sha256 && SHA256_HEX_RE.test(file.sha256)) {
        referenced.add(file.sha256);
      }
    }
  }
  let blobNames: string[];
  try {
    blobNames = await readdir(blobsDir);
  } catch {
    return;
  }
  for (const name of blobNames) {
    if (name.startsWith(".")) continue;
    if (!referenced.has(name)) {
      await unlink(path.join(blobsDir, name)).catch(() => {});
    }
  }
}

async function captureWorkspaceSnapshotLocked(params: {
  realWorkspaceRoot: string;
  agentDir: string;
  sessionId: string;
  turnId?: string | null;
  summary?: string | null;
  leafEntryId?: string | null;
  userEntryId?: string | null;
  kind: WorkspaceSnapshotKind;
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxCheckpoints: number;
  deadline: number;
  signal?: AbortSignal;
  preserveRefs?: readonly string[];
  requiredPaths?: ReadonlySet<string>;
  failOnRequiredReadError?: boolean;
  deps?: WorkspaceSnapshotFsDeps;
}): Promise<
  | {
      captured: true;
      checkpoint: WorkspaceSnapshotEntry;
      prunedRefs: string[];
      skippedOversizedFiles: string[];
      manifest: WorkspaceSnapshotManifest;
    }
  | { captured: false; reason: "workspace-too-large" }
> {
  const { realWorkspaceRoot, agentDir, sessionId, deadline, signal } = params;
  assertBudget(deadline, signal);
  const safeSessionId = sanitizeSnapshotSessionId(sessionId);
  const excludedRoots = buildExcludedAgentSubdirs(agentDir);

  const scan = await scanWorkspace(realWorkspaceRoot, {
    maxFiles: params.maxFiles,
    maxFileBytes: params.maxFileBytes,
    maxTotalBytes: params.maxTotalBytes,
    deadline,
    signal,
    excludedRoots,
    requiredPaths: params.requiredPaths,
    failOnRequiredReadError: params.failOnRequiredReadError,
  });
  if (scan.tooLarge) {
    return { captured: false, reason: "workspace-too-large" };
  }

  assertBudget(deadline, signal);
  const { blobsDir, manifestsDir } = getSessionSnapshotDirs(agentDir, safeSessionId);
  await mkdir(blobsDir, { recursive: true });
  await mkdir(manifestsDir, { recursive: true });
  assertBudget(deadline, signal);

  const existing = await readManifestRecords(manifestsDir, sessionId, [realWorkspaceRoot, agentDir]);
  const maxSeq = existing.reduce((highest, item) => Math.max(highest, item.seq), 0);
  const previousFiles = existing[0]?.manifest.files ?? null;
  const prevFileMap = new Map<string, WorkspaceSnapshotManifestFile>();
  if (previousFiles) {
    for (const prev of previousFiles) {
      prevFileMap.set(prev.path, prev);
    }
  }

  let knownBlobs: Set<string>;
  try {
    knownBlobs = new Set(await readdir(blobsDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      knownBlobs = new Set();
    } else {
      throw error;
    }
  }

  const manifestFiles: WorkspaceSnapshotManifestFile[] = [];
  for (const item of scan.files) {
    assertBudget(deadline, signal);
    if (item.kind === "symlink") {
      manifestFiles.push({
        path: item.path,
        kind: "symlink",
        size: 0,
        mode: item.mode,
        linkTarget: item.linkTarget,
      });
      continue;
    }

    const prev = prevFileMap.get(item.path);
    const canReuseBlob = Boolean(
      prev
      && prev.kind === "file"
      && prev.size === item.size
      && typeof prev.mtimeMs === "number"
      && typeof item.mtimeMs === "number"
      && prev.mtimeMs === item.mtimeMs
      && typeof prev.sha256 === "string"
      && SHA256_HEX_RE.test(prev.sha256)
      && knownBlobs.has(prev.sha256),
    );
    if (canReuseBlob) {
      manifestFiles.push({
        path: item.path,
        kind: "file",
        sha256: prev!.sha256!,
        size: item.size,
        mode: item.mode,
        mtimeMs: item.mtimeMs,
      });
      continue;
    }

    const fsReadFile = params.deps?.readFile ?? readFile;
    let content: Buffer;
    try {
      content = await fsReadFile(item.fullPath);
    } catch (error) {
      if (params.failOnRequiredReadError && params.requiredPaths?.has(item.path)) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new WorkspaceSnapshotError(
          "unbacked-affected-files",
          409,
          `受影响文件读取失败，已中止操作（${item.path}：${reason}）`,
        );
      }
      throw error;
    }
    const sha256 = createHash("sha256").update(content).digest("hex");
    if (!knownBlobs.has(sha256)) {
      const blobPath = path.join(blobsDir, sha256);
      try {
        await lstat(blobPath);
      } catch {
        await atomicWriteFile(blobPath, content);
      }
      knownBlobs.add(sha256);
    }

    manifestFiles.push({
      path: item.path,
      kind: "file",
      sha256,
      size: content.length,
      mode: item.mode,
      ...(typeof item.mtimeMs === "number" ? { mtimeMs: item.mtimeMs } : {}),
    });
  }

  const nextSeq = maxSeq + 1;
  const seqStr = String(nextSeq).padStart(6, "0");
  const safeTurnId = sanitizeSnapshotTurnId(params.turnId);
  const id = `${seqStr}-${safeTurnId}`;
  const ref = `${FS_CHECKPOINT_REF_ROOT}/${safeSessionId}/${id}`;
  const createdAt = new Date().toISOString();
  const fallbackSummary = params.kind === "pre-rollback" ? "回滚前自动备份" : "自动快照";
  const cleanSummary = sanitizeSnapshotSummary(params.summary, fallbackSummary, [realWorkspaceRoot, agentDir]);
  const cleanLeafEntryId = sanitizeSnapshotEntryId(params.leafEntryId);
  const cleanUserEntryId = sanitizeSnapshotEntryId(params.userEntryId);
  const changedFilesCount = countManifestChanges(previousFiles, manifestFiles);

  const manifest: WorkspaceSnapshotManifest = {
    version: 1,
    id,
    ref,
    seq: nextSeq,
    sessionId: safeSessionId,
    turnId: safeTurnId,
    kind: params.kind,
    createdAt,
    summary: cleanSummary,
    changedFilesCount,
    totalFiles: manifestFiles.length,
    totalBytes: scan.totalBytes,
    ...(scan.skippedOversizedFiles.length > 0
      ? {
          skippedFilesCount: scan.skippedOversizedFiles.length,
          skippedPaths: scan.skippedOversizedFiles,
        }
      : {}),
    ...(cleanLeafEntryId ? { leafEntryId: cleanLeafEntryId } : {}),
    ...(cleanUserEntryId ? { userEntryId: cleanUserEntryId } : {}),
    files: manifestFiles,
  };

  await atomicWriteFile(path.join(manifestsDir, `${id}.json`), JSON.stringify(manifest, null, 2));

  const checkpoint: WorkspaceSnapshotEntry = {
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
  const allByAge = [...existing.map((r) => ({ ref: r.manifest.ref, id: r.manifest.id, seq: r.seq })), { ref, id, seq: nextSeq }]
    .sort((a, b) => a.seq - b.seq);
  const prunedRefs: string[] = [];
  let remainingCount = allByAge.length;

  for (const candidate of allByAge) {
    if (remainingCount <= params.maxCheckpoints) break;
    if (preserveSet.has(candidate.ref)) continue;
    await unlink(path.join(manifestsDir, `${candidate.id}.json`)).catch(() => {});
    prunedRefs.push(candidate.ref);
    remainingCount -= 1;
  }

  if (prunedRefs.length > 0) {
    await cleanupUnreferencedBlobs(blobsDir, manifestsDir, sessionId, [realWorkspaceRoot, agentDir]);
  }

  return {
    captured: true,
    checkpoint,
    prunedRefs,
    skippedOversizedFiles: scan.skippedOversizedFiles,
    manifest,
  };
}

export async function captureWorkspaceSnapshot(
  options: CaptureWorkspaceSnapshotOptions,
): Promise<CaptureWorkspaceSnapshotResult> {
  if (
    !options
    || typeof options.cwd !== "string"
    || !options.cwd.trim()
    || typeof options.sessionId !== "string"
    || !options.sessionId.trim()
  ) {
    return { captured: false, skipped: true, reason: "invalid-input" };
  }

  const baseEnv = options.env ?? process.env;
  const timeoutMs = resolvePositiveInt(options.timeoutMs, baseEnv.PI_WEB_CHECKPOINT_TIMEOUT_MS, DEFAULT_SNAPSHOT_TIMEOUT_MS, 500, 120_000);
  if (options.signal?.aborted) {
    return { captured: false, skipped: true, reason: "aborted" };
  }
  const agentDir = resolveSnapshotAgentDir(baseEnv, options.agentDir);
  const maxFiles = resolvePositiveInt(options.maxFiles, baseEnv.PI_WEB_CHECKPOINT_MAX_FILES, DEFAULT_SNAPSHOT_MAX_FILES, 1, 100_000);
  const maxFileBytes = resolvePositiveInt(options.maxFileBytes, undefined, DEFAULT_SNAPSHOT_MAX_FILE_BYTES, 1, 100 * 1024 * 1024);
  const maxTotalBytes = resolvePositiveInt(options.maxTotalBytes, undefined, DEFAULT_SNAPSHOT_MAX_TOTAL_BYTES, 1, 1024 * 1024 * 1024);
  const maxCheckpoints = resolvePositiveInt(options.maxCheckpoints, baseEnv.PI_WEB_CHECKPOINT_MAX_PER_SESSION, DEFAULT_SNAPSHOT_MAX_CHECKPOINTS, 1, 500);
  const deadline = Date.now() + timeoutMs;

  try {
    assertBudget(deadline, options.signal);
    const realWorkspaceRoot = await resolveExistingWorkspaceRoot(options.cwd);
    if (!realWorkspaceRoot) {
      return { captured: false, skipped: true, reason: "workspace-not-found" };
    }

    return await withWorkspaceLock(`${agentDir}::${realWorkspaceRoot}`, async () => {
      assertBudget(deadline, options.signal);
      const result = await captureWorkspaceSnapshotLocked({
        realWorkspaceRoot,
        agentDir,
        sessionId: options.sessionId,
        turnId: options.turnId,
        summary: options.summary,
        leafEntryId: options.leafEntryId,
        userEntryId: options.userEntryId,
        kind: options.kind ?? "auto",
        maxFiles,
        maxFileBytes,
        maxTotalBytes,
        maxCheckpoints,
        deadline,
        signal: options.signal,
        preserveRefs: options.preserveRefs,
        requiredPaths: options.requiredPaths,
        failOnRequiredReadError: options.failOnRequiredReadError,
        deps: options.deps,
      });
      if (!result.captured) {
        return { captured: false, skipped: true, reason: result.reason };
      }
      return {
        captured: true,
        skipped: false,
        checkpoint: result.checkpoint,
        prunedRefs: result.prunedRefs,
        skippedOversizedFiles: result.skippedOversizedFiles,
      };
    });
  } catch (error) {
    if (options.failOnRequiredReadError && error instanceof WorkspaceSnapshotError && error.code === "unbacked-affected-files") {
      throw error;
    }
    if (error instanceof SnapshotAbortedError || options.signal?.aborted) {
      return { captured: false, skipped: true, reason: "aborted" };
    }
    if (error instanceof SnapshotTimeoutError) {
      return { captured: false, skipped: true, reason: "timeout" };
    }
    return { captured: false, skipped: true, reason: "snapshot-error" };
  }
}

export async function listWorkspaceSnapshots(
  cwd: string,
  sessionId: string,
  options: ListWorkspaceSnapshotsOptions = {},
): Promise<WorkspaceSnapshotEntry[]> {
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    throw new WorkspaceSnapshotError("invalid-input", 400, "会话标识无效");
  }
  const baseEnv = options.env ?? process.env;
  const timeoutMs = resolvePositiveInt(options.timeoutMs, baseEnv.PI_WEB_CHECKPOINT_TIMEOUT_MS, DEFAULT_SNAPSHOT_TIMEOUT_MS, 500, 120_000);
  const deadline = Date.now() + timeoutMs;

  try {
    assertBudget(deadline);
    const realWorkspaceRoot = await resolveExistingWorkspaceRoot(cwd);
    const agentDir = resolveSnapshotAgentDir(baseEnv);
    const safeSessionId = sanitizeSnapshotSessionId(sessionId);
    const { manifestsDir } = getSessionSnapshotDirs(agentDir, safeSessionId);
    const records = await readManifestRecords(
      manifestsDir,
      sessionId,
      realWorkspaceRoot ? [realWorkspaceRoot, agentDir] : [agentDir],
    );
    return records.map(({ manifest }) => ({
      id: manifest.id,
      ref: manifest.ref,
      turnId: manifest.turnId,
      createdAt: manifest.createdAt,
      summary: manifest.summary,
      changedFilesCount: manifest.changedFilesCount,
      ...(manifest.leafEntryId ? { leafEntryId: manifest.leafEntryId } : {}),
      ...(manifest.userEntryId ? { userEntryId: manifest.userEntryId } : {}),
    }));
  } catch (error) {
    if (error instanceof WorkspaceSnapshotError) throw error;
    if (error instanceof SnapshotTimeoutError) {
      throw new WorkspaceSnapshotError("timeout", 504, "读取目录快照列表超时");
    }
    throw new WorkspaceSnapshotError("snapshot-error", 500, "读取目录快照列表失败");
  }
}

async function pruneEmptyParentDirs(workspaceRoot: string, removedFilePath: string): Promise<void> {
  let current = path.dirname(removedFilePath);
  while (current !== workspaceRoot) {
    if (!isWithinRoot(workspaceRoot, current)) break;
    const base = path.basename(current);
    if (DEFAULT_SNAPSHOT_IGNORED_NAMES.has(base)) break;
    try {
      await rmdir(current);
    } catch {
      break;
    }
    current = path.dirname(current);
  }
}

async function ensureSafeParentDirs(realWorkspaceRoot: string, targetFilePath: string): Promise<void> {
  const rel = path.relative(realWorkspaceRoot, path.dirname(targetFilePath));
  if (!rel) return;
  const segments = rel.split(path.sep).filter(Boolean);
  let cursor = realWorkspaceRoot;
  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    try {
      const info = await lstat(cursor);
      if (info.isSymbolicLink()) {
        const real = await realpath(cursor).catch(() => null);
        if (!real || !isWithinRoot(realWorkspaceRoot, real)) {
          await unlink(cursor);
          await mkdir(cursor);
        }
      } else if (!info.isDirectory()) {
        await unlink(cursor);
        await mkdir(cursor);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        await mkdir(cursor);
      } else {
        throw error;
      }
    }
  }
}

function collectAncestorPrefixes(relPosixPath: string, out: Set<string>): void {
  const parts = relPosixPath.split("/");
  for (let i = 1; i < parts.length; i += 1) {
    out.add(parts.slice(0, i).join("/"));
  }
}

function hasAnyPrefixInMap(relPosixPath: string, targetMap: ReadonlyMap<string, WorkspaceSnapshotManifestFile>): boolean {
  const parts = relPosixPath.split("/");
  for (let i = 1; i < parts.length; i += 1) {
    if (targetMap.has(parts.slice(0, i).join("/"))) {
      return true;
    }
  }
  return false;
}

async function restoreManifestToWorkspaceLocked(params: {
  realWorkspaceRoot: string;
  blobsDir: string;
  manifest: WorkspaceSnapshotManifest;
  targetMap: ReadonlyMap<string, WorkspaceSnapshotManifestFile>;
  preservedSkippedPaths: ReadonlySet<string>;
  excludedRoots: readonly string[];
  maxFiles: number;
  deadline: number;
  deps?: WorkspaceSnapshotFsDeps;
}): Promise<{ restoredFilesCount: number; removedFilesCount: number }> {
  const {
    realWorkspaceRoot,
    blobsDir,
    manifest,
    targetMap,
    preservedSkippedPaths,
    excludedRoots,
    maxFiles,
    deadline,
    deps,
  } = params;
  const fsReadFile = deps?.readFile ?? readFile;
  const fsWriteFile = deps?.writeFile ?? writeFile;
  const fsUnlink = deps?.unlink ?? unlink;
  const fsRm = deps?.rm ?? rm;
  const fsRename = deps?.rename ?? rename;
  const fsChmod = deps?.chmod ?? chmod;
  const fsSymlink = deps?.symlink ?? symlink;

  const currentScan = await scanWorkspace(realWorkspaceRoot, {
    maxFiles: Math.max(maxFiles, 100_000),
    maxFileBytes: Number.MAX_SAFE_INTEGER,
    maxTotalBytes: Number.MAX_SAFE_INTEGER,
    deadline,
    excludedRoots,
  });

  let removedFilesCount = 0;
  for (const currentItem of currentScan.files) {
    assertBudget(deadline);
    if (targetMap.has(currentItem.path) || preservedSkippedPaths.has(currentItem.path)) {
      continue;
    }
    const safeFull = resolveSafeWorkspacePath(realWorkspaceRoot, currentItem.path);
    try {
      const st = await lstat(safeFull);
      if (st.isDirectory() && !st.isSymbolicLink()) continue;
      await fsUnlink(safeFull);
      removedFilesCount += 1;
      await pruneEmptyParentDirs(realWorkspaceRoot, safeFull);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw error;
      }
    }
  }

  let restoredFilesCount = 0;
  for (const entry of manifest.files) {
    assertBudget(deadline);
    const safeFull = resolveSafeWorkspacePath(realWorkspaceRoot, entry.path);
    await ensureSafeParentDirs(realWorkspaceRoot, safeFull);

    try {
      const existingStat = await lstat(safeFull);
      if (existingStat.isDirectory() && !existingStat.isSymbolicLink()) {
        await fsRm(safeFull, { recursive: true, force: true });
      } else if (existingStat.isSymbolicLink() || entry.kind === "symlink") {
        await fsUnlink(safeFull);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw error;
      }
    }

    if (entry.kind === "symlink") {
      const linkTarget = entry.linkTarget ?? "";
      const safeLink = await isSymlinkTargetInsideRoot(realWorkspaceRoot, safeFull, linkTarget);
      if (!safeLink) {
        continue;
      }
      await fsSymlink(linkTarget, safeFull);
      restoredFilesCount += 1;
      continue;
    }

    const blobContent = await fsReadFile(path.join(blobsDir, entry.sha256!));
    const tmpTarget = path.join(
      path.dirname(safeFull),
      `.awp-restore-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    try {
      await fsWriteFile(tmpTarget, blobContent);
      await fsChmod(tmpTarget, entry.mode & 0o777);
      await fsRename(tmpTarget, safeFull);
    } catch (error) {
      await fsUnlink(tmpTarget).catch(() => {});
      throw error;
    }
    restoredFilesCount += 1;
  }

  return { restoredFilesCount, removedFilesCount };
}

export async function restoreWorkspaceSnapshot(
  cwd: string,
  sessionId: string,
  ref: string,
  options: RestoreWorkspaceSnapshotOptions = {},
): Promise<RestoreWorkspaceSnapshotResult> {
  if (typeof cwd !== "string" || !cwd.trim() || typeof sessionId !== "string" || !sessionId.trim()) {
    throw new WorkspaceSnapshotError("invalid-input", 400, "会话或工作区参数无效");
  }
  const validation = validateWorkspaceSnapshotRefForSession(sessionId, ref);
  if (!validation.valid) {
    throw new WorkspaceSnapshotError("invalid-ref", 400, "快照引用无效或不属于当前会话");
  }

  const baseEnv = options.env ?? process.env;
  const timeoutMs = resolvePositiveInt(options.timeoutMs, baseEnv.PI_WEB_CHECKPOINT_TIMEOUT_MS, DEFAULT_SNAPSHOT_TIMEOUT_MS, 500, 120_000);
  const maxFiles = resolvePositiveInt(options.maxFiles, baseEnv.PI_WEB_CHECKPOINT_MAX_FILES, DEFAULT_SNAPSHOT_MAX_FILES, 1, 100_000);
  const maxFileBytes = resolvePositiveInt(options.maxFileBytes, undefined, DEFAULT_SNAPSHOT_MAX_FILE_BYTES, 1, 100 * 1024 * 1024);
  const maxTotalBytes = resolvePositiveInt(options.maxTotalBytes, undefined, DEFAULT_SNAPSHOT_MAX_TOTAL_BYTES, 1, 1024 * 1024 * 1024);
  const maxCheckpoints = resolvePositiveInt(options.maxCheckpoints, baseEnv.PI_WEB_CHECKPOINT_MAX_PER_SESSION, DEFAULT_SNAPSHOT_MAX_CHECKPOINTS, 1, 500);
  const deadline = Date.now() + timeoutMs;

  try {
    const realWorkspaceRoot = await resolveExistingWorkspaceRoot(cwd);
    if (!realWorkspaceRoot) {
      throw new WorkspaceSnapshotError("workspace-not-found", 404, "工作区目录不存在");
    }
    const agentDir = resolveSnapshotAgentDir(baseEnv);
    const safeSessionId = sanitizeSnapshotSessionId(sessionId);

    return await withWorkspaceLock(`${agentDir}::${realWorkspaceRoot}`, async () => {
      assertBudget(deadline);
      const { blobsDir, manifestsDir } = getSessionSnapshotDirs(agentDir, safeSessionId);
      const manifestPath = path.join(manifestsDir, `${validation.id}.json`);

      let manifestRaw: string;
      try {
        manifestRaw = await readFile(manifestPath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
          throw new WorkspaceSnapshotError("checkpoint-not-found", 404, "未找到指定的快照");
        }
        throw error;
      }

      let manifest: WorkspaceSnapshotManifest;
      try {
        manifest = JSON.parse(manifestRaw) as WorkspaceSnapshotManifest;
      } catch {
        throw new WorkspaceSnapshotError("checkpoint-not-found", 404, "快照清单已损坏");
      }

      if (!manifest || manifest.version !== 1 || manifest.ref !== validation.ref || !Array.isArray(manifest.files)) {
        throw new WorkspaceSnapshotError("checkpoint-not-found", 404, "快照清单无效");
      }

      // Validate all manifest paths and verify all blobs exist before mutating the workspace
      for (const entry of manifest.files) {
        resolveSafeWorkspacePath(realWorkspaceRoot, entry.path);
        if (entry.kind === "file") {
          if (!entry.sha256 || !SHA256_HEX_RE.test(entry.sha256)) {
            throw new WorkspaceSnapshotError("snapshot-error", 500, "快照数据校验失败");
          }
          const blobPath = path.join(blobsDir, entry.sha256);
          try {
            const blobStat = await lstat(blobPath);
            if (!blobStat.isFile()) {
              throw new WorkspaceSnapshotError("snapshot-error", 500, "快照内容块缺失");
            }
          } catch (error) {
            if (error instanceof WorkspaceSnapshotError) throw error;
            throw new WorkspaceSnapshotError("snapshot-error", 500, "快照内容块缺失");
          }
        }
      }

      const targetMap = new Map<string, WorkspaceSnapshotManifestFile>();
      const targetAncestorPrefixes = new Set<string>();
      for (const entry of manifest.files) {
        targetMap.set(entry.path, entry);
        collectAncestorPrefixes(entry.path, targetAncestorPrefixes);
      }
      const preservedSkippedPaths = new Set<string>(manifest.skippedPaths ?? []);

      // Pre-scan current workspace BEFORE preBackup to determine exact affectedPaths
      const excludedRoots = buildExcludedAgentSubdirs(agentDir);
      const currentScanPre = await scanWorkspace(realWorkspaceRoot, {
        maxFiles: Math.max(maxFiles, 100_000),
        maxFileBytes: Number.MAX_SAFE_INTEGER,
        maxTotalBytes: Number.MAX_SAFE_INTEGER,
        deadline,
        excludedRoots,
      });

      const affectedPaths = new Set<string>();
      const affectedDiskKinds = new Map<string, "file" | "symlink">();
      for (const currentItem of currentScanPre.files) {
        const willBeOverwrittenOrTyped = targetMap.has(currentItem.path);
        const willBeDeleted = !willBeOverwrittenOrTyped && !preservedSkippedPaths.has(currentItem.path);
        const willBeUnlinkedAsParent = targetAncestorPrefixes.has(currentItem.path);
        const willBeRemovedWithDir = hasAnyPrefixInMap(currentItem.path, targetMap);
        if (willBeOverwrittenOrTyped || willBeDeleted || willBeUnlinkedAsParent || willBeRemovedWithDir) {
          affectedPaths.add(currentItem.path);
          affectedDiskKinds.set(currentItem.path, currentItem.kind);
        }
      }

      const preBackup = await captureWorkspaceSnapshotLocked({
        realWorkspaceRoot,
        agentDir,
        sessionId,
        turnId: "pre-rollback",
        summary: "回滚前自动备份",
        leafEntryId: options.preRollbackLeafEntryId,
        userEntryId: options.preRollbackUserEntryId,
        kind: "pre-rollback",
        maxFiles,
        maxFileBytes,
        maxTotalBytes,
        maxCheckpoints,
        deadline,
        preserveRefs: [validation.ref],
        requiredPaths: affectedPaths,
        failOnRequiredReadError: true,
        deps: options.deps,
      });
      if (!preBackup.captured) {
        throw new WorkspaceSnapshotError("workspace-too-large", 409, "工作区文件数或总大小超过安全限制，已中止回滚");
      }

      // Strictly verify EVERY affected path present on disk is backed up in preBackup manifest & blobsDir
      const preManifestMap = new Map<string, WorkspaceSnapshotManifestFile>();
      for (const entry of preBackup.manifest.files) {
        preManifestMap.set(entry.path, entry);
      }
      const unbackedPaths: string[] = [];
      for (const [reqPath, expectedKind] of affectedDiskKinds.entries()) {
        const backed = preManifestMap.get(reqPath);
        if (!backed || backed.kind !== expectedKind) {
          unbackedPaths.push(reqPath);
          continue;
        }
        if (expectedKind === "file") {
          if (!backed.sha256 || !SHA256_HEX_RE.test(backed.sha256)) {
            unbackedPaths.push(reqPath);
            continue;
          }
          const blobPath = path.join(blobsDir, backed.sha256);
          try {
            const st = await lstat(blobPath);
            if (!st.isFile()) {
              unbackedPaths.push(reqPath);
            }
          } catch {
            unbackedPaths.push(reqPath);
          }
        }
      }
      if (unbackedPaths.length > 0) {
        throw new WorkspaceSnapshotError(
          "unbacked-affected-files",
          409,
          `存在未完整备份的受影响文件（${unbackedPaths.slice(0, 5).join("、")}），已中止回滚且未修改工作区`,
        );
      }

      try {
        const { restoredFilesCount, removedFilesCount } = await restoreManifestToWorkspaceLocked({
          realWorkspaceRoot,
          blobsDir,
          manifest,
          targetMap,
          preservedSkippedPaths,
          excludedRoots,
          maxFiles,
          deadline,
          deps: options.deps,
        });

        return {
          ok: true,
          restoredRef: validation.ref,
          preRollbackRef: preBackup.checkpoint.ref,
          restoredFilesCount,
          removedFilesCount,
          ...(preBackup.checkpoint.leafEntryId ? { preRollbackLeafEntryId: preBackup.checkpoint.leafEntryId } : {}),
          ...(preBackup.checkpoint.userEntryId ? { preRollbackUserEntryId: preBackup.checkpoint.userEntryId } : {}),
        };
      } catch (mutationError) {
        let compensated = false;
        let compErrorMsg = "";
        try {
          const compTargetMap = new Map<string, WorkspaceSnapshotManifestFile>();
          for (const entry of preBackup.manifest.files) {
            compTargetMap.set(entry.path, entry);
          }
          const compPreserved = new Set<string>(preBackup.manifest.skippedPaths ?? []);
          await restoreManifestToWorkspaceLocked({
            realWorkspaceRoot,
            blobsDir,
            manifest: preBackup.manifest,
            targetMap: compTargetMap,
            preservedSkippedPaths: compPreserved,
            excludedRoots,
            maxFiles,
            deadline: Date.now() + Math.max(timeoutMs, 5_000),
          });
          compensated = true;
        } catch (compError) {
          compErrorMsg = compError instanceof Error ? compError.message : String(compError);
        }

        const preRef = preBackup.checkpoint.ref;
        const isTimeout = mutationError instanceof SnapshotTimeoutError;
        const causeMsg = mutationError instanceof Error ? mutationError.message : String(mutationError);
        const message = compensated
          ? `快照回滚中途失败（${causeMsg}），已自动尝试从回滚前备份恢复；保留备份引用：${preRef}`
          : `快照回滚中途失败（${causeMsg}），自动补偿恢复失败（${compErrorMsg || "未知错误"}）；请使用备份引用恢复：${preRef}`;
        throw new WorkspaceSnapshotError(
          isTimeout ? "timeout" : "snapshot-error",
          isTimeout ? 504 : 500,
          message,
          preRef,
        );
      }
    });
  } catch (error) {
    if (error instanceof WorkspaceSnapshotError) throw error;
    if (error instanceof SnapshotTimeoutError) {
      throw new WorkspaceSnapshotError("timeout", 504, "快照回滚超时，请稍后重试");
    }
    throw new WorkspaceSnapshotError("snapshot-error", 500, "快照回滚失败");
  }
}
