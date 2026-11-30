import { realpathSync } from "node:fs";
import path from "node:path";

export type WorkspaceWriterKind = "session" | "durable" | "swarm_worker" | "custom";

export interface RegisterWorkspaceWriterInput {
  writerId: string;
  cwd: string;
  kind?: WorkspaceWriterKind;
  label?: string;
  sessionId?: string;
  swarmId?: string;
  workerId?: string;
}

export interface WorkspaceWriterRegistration {
  writerId: string;
  kind: WorkspaceWriterKind;
  cwd: string;
  canonicalRoot: string;
  label?: string;
  sessionId?: string;
  swarmId?: string;
  workerId?: string;
  registeredAt: string;
}

export interface AcquireWorkspaceRollbackLockOptions {
  cwd: string;
  requesterSessionId?: string;
  excludeWriterIds?: readonly string[];
  extraWriters?: readonly WorkspaceWriterRegistration[];
}

export interface WorkspaceRollbackLockHandle {
  canonicalRoot: string;
  release: () => void;
}

interface WorkspaceActivityRegistry {
  writersByRoot: Map<string, Map<string, WorkspaceWriterRegistration>>;
  rollbackQueues: Map<string, Promise<void>>;
}

const WORKSPACE_ACTIVITY_SYMBOL = Symbol.for("pi-web:workspace-activity-v1");

function getRegistry(): WorkspaceActivityRegistry {
  const g = globalThis as Record<symbol, WorkspaceActivityRegistry | undefined>;
  if (!g[WORKSPACE_ACTIVITY_SYMBOL]) {
    g[WORKSPACE_ACTIVITY_SYMBOL] = {
      writersByRoot: new Map(),
      rollbackQueues: new Map(),
    };
  }
  return g[WORKSPACE_ACTIVITY_SYMBOL]!;
}

/**
 * Canonicalize a workspace root path using `realpathSync` so symlinks and
 * relative path variants resolve to the exact same filesystem identity.
 */
export function canonicalizeWorkspaceRoot(cwd: string): string {
  const trimmed = typeof cwd === "string" ? cwd.trim() : "";
  if (!trimmed) return "";
  const resolved = path.resolve(trimmed);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export class WorkspaceActivityConflictError extends Error {
  readonly code = "workspace-busy" as const;
  readonly statusCode = 409;
  readonly canonicalRoot: string;
  readonly activeWriters: WorkspaceWriterRegistration[];

  constructor(canonicalRoot: string, activeWriters: WorkspaceWriterRegistration[], message?: string) {
    const labels = activeWriters
      .slice(0, 3)
      .map((w) => w.label?.trim() || w.writerId)
      .join("、");
    const suffix = activeWriters.length > 3 ? ` 等 ${activeWriters.length} 个任务` : "";
    const defaultMessage = `工作区当前存在其他活跃写入任务（${labels}${suffix}），为防止并发写入损坏文件，已阻止回滚（绝不强制中断他人任务）`;
    super(message || defaultMessage);
    this.name = "WorkspaceActivityConflictError";
    this.canonicalRoot = canonicalRoot;
    this.activeWriters = activeWriters;
  }
}

export function registerWorkspaceWriter(input: RegisterWorkspaceWriterInput): WorkspaceWriterRegistration {
  const writerId = typeof input.writerId === "string" ? input.writerId.trim() : "";
  const canonicalRoot = canonicalizeWorkspaceRoot(input.cwd);
  if (!writerId || !canonicalRoot) {
    throw new Error("registerWorkspaceWriter requires non-empty writerId and cwd");
  }

  const registry = getRegistry();
  let rootMap = registry.writersByRoot.get(canonicalRoot);
  if (!rootMap) {
    rootMap = new Map();
    registry.writersByRoot.set(canonicalRoot, rootMap);
  }

  const entry: WorkspaceWriterRegistration = {
    writerId,
    kind: input.kind ?? "custom",
    cwd: input.cwd,
    canonicalRoot,
    ...(input.label?.trim() ? { label: input.label.trim() } : {}),
    ...(input.sessionId?.trim() ? { sessionId: input.sessionId.trim() } : {}),
    ...(input.swarmId?.trim() ? { swarmId: input.swarmId.trim() } : {}),
    ...(input.workerId?.trim() ? { workerId: input.workerId.trim() } : {}),
    registeredAt: new Date().toISOString(),
  };

  rootMap.set(writerId, entry);
  return entry;
}

export function unregisterWorkspaceWriter(writerId: string, cwd?: string): boolean {
  const cleanId = typeof writerId === "string" ? writerId.trim() : "";
  if (!cleanId) return false;

  const registry = getRegistry();
  if (typeof cwd === "string" && cwd.trim()) {
    const canonicalRoot = canonicalizeWorkspaceRoot(cwd);
    const rootMap = registry.writersByRoot.get(canonicalRoot);
    if (!rootMap) return false;
    const deleted = rootMap.delete(cleanId);
    if (rootMap.size === 0) {
      registry.writersByRoot.delete(canonicalRoot);
    }
    return deleted;
  }

  let anyDeleted = false;
  for (const [rootKey, rootMap] of registry.writersByRoot.entries()) {
    if (rootMap.delete(cleanId)) {
      anyDeleted = true;
      if (rootMap.size === 0) {
        registry.writersByRoot.delete(rootKey);
      }
    }
  }
  return anyDeleted;
}

export function listActiveWorkspaceWriters(cwd?: string): WorkspaceWriterRegistration[] {
  const registry = getRegistry();
  if (typeof cwd === "string" && cwd.trim()) {
    const canonicalRoot = canonicalizeWorkspaceRoot(cwd);
    const rootMap = registry.writersByRoot.get(canonicalRoot);
    return rootMap ? [...rootMap.values()] : [];
  }
  const all: WorkspaceWriterRegistration[] = [];
  for (const rootMap of registry.writersByRoot.values()) {
    all.push(...rootMap.values());
  }
  return all;
}

function collectBlockingWriters(
  canonicalRoot: string,
  options: AcquireWorkspaceRollbackLockOptions,
): WorkspaceWriterRegistration[] {
  const excludeIds = new Set<string>(options.excludeWriterIds ?? []);
  const byWriterId = new Map<string, WorkspaceWriterRegistration>();

  for (const active of listActiveWorkspaceWriters(canonicalRoot)) {
    if (excludeIds.has(active.writerId)) continue;
    if (options.requesterSessionId && active.writerId === options.requesterSessionId) continue;
    byWriterId.set(active.writerId, active);
  }

  for (const extra of options.extraWriters ?? []) {
    const extraRoot = canonicalizeWorkspaceRoot(extra.canonicalRoot || extra.cwd);
    if (extraRoot !== canonicalRoot) continue;
    if (excludeIds.has(extra.writerId)) continue;
    if (options.requesterSessionId && extra.writerId === options.requesterSessionId) continue;
    if (!byWriterId.has(extra.writerId)) {
      byWriterId.set(extra.writerId, {
        ...extra,
        canonicalRoot: extraRoot,
      });
    }
  }

  return [...byWriterId.values()];
}

/**
 * Acquire a per-canonical-workspace-root rollback lock.
 * - Different canonical roots (e.g. separate workspaces or git worktrees) never block each other.
 * - If another active writer is present on the same canonical root, rejects immediately with HTTP 409
 *   (`WorkspaceActivityConflictError`) without killing or breaking the other writer's lock.
 */
export async function acquireWorkspaceRollbackLock(
  options: AcquireWorkspaceRollbackLockOptions,
): Promise<WorkspaceRollbackLockHandle> {
  const canonicalRoot = canonicalizeWorkspaceRoot(options.cwd);
  if (!canonicalRoot) {
    throw new Error("acquireWorkspaceRollbackLock requires a non-empty cwd");
  }

  const registry = getRegistry();
  const previous = registry.rollbackQueues.get(canonicalRoot) ?? Promise.resolve();
  let releaseMutex!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseMutex = resolve;
  });
  const tail = previous.then(
    () => current,
    () => current,
  );
  registry.rollbackQueues.set(canonicalRoot, tail);

  await previous.catch(() => {});

  const release = () => {
    releaseMutex();
    if (registry.rollbackQueues.get(canonicalRoot) === tail) {
      registry.rollbackQueues.delete(canonicalRoot);
    }
  };

  try {
    const blockingWriters = collectBlockingWriters(canonicalRoot, options);
    if (blockingWriters.length > 0) {
      release();
      throw new WorkspaceActivityConflictError(canonicalRoot, blockingWriters);
    }
    return { canonicalRoot, release };
  } catch (error) {
    if (!(error instanceof WorkspaceActivityConflictError)) {
      release();
    }
    throw error;
  }
}

export async function withWorkspaceRollbackLock<T>(
  options: AcquireWorkspaceRollbackLockOptions,
  fn: (handle: WorkspaceRollbackLockHandle) => Promise<T>,
): Promise<T> {
  const handle = await acquireWorkspaceRollbackLock(options);
  try {
    return await fn(handle);
  } finally {
    handle.release();
  }
}

export function clearWorkspaceActivityForTest(): void {
  const registry = getRegistry();
  registry.writersByRoot.clear();
  registry.rollbackQueues.clear();
}
