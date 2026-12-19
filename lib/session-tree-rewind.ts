import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  CheckpointError,
  listSessionCheckpoints,
  restoreSessionCheckpoint,
  sanitizeCheckpointEntryId,
  sanitizeCheckpointTurnId,
  validateCheckpointRefForSession,
  type ListCheckpointsOptions,
  type ListCheckpointsResult,
  type RestoreCheckpointOptions,
  type RestoreCheckpointResult,
  type SessionCheckpointEntry,
} from "./git-checkpoint";
import { getDurableWorkerClient } from "./durable-worker-client";
import { CHECKPOINT_REWIND_CUSTOM_TYPE, getRpcSession } from "./rpc-manager";
import {
  WorkspaceActivityConflictError,
  acquireWorkspaceRollbackLock,
  canonicalizeWorkspaceRoot,
  type WorkspaceWriterRegistration,
} from "./workspace-activity";
import {
  invalidateSessionListCache,
  invalidateSessionManagerCache,
  openSessionManager,
  readLatestSessionEntryId,
  resolveSessionPath,
} from "./session-reader";

export type CheckpointRollbackMode = "atomic" | "files_only";

export interface CheckpointAnchorTargetInput {
  leafEntryId?: string | null;
  userEntryId?: string | null;
  turnId?: string | null;
}

export interface CheckpointAnchorResolution {
  targetEntryId: string | null;
  currentLeafEntryId: string | null;
}

export interface RewindConversationOutcome {
  rewound: boolean;
  cancelled: boolean;
  leafEntryId: string | null;
}

export interface AtomicCheckpointRollbackDeps {
  getRpcSession: typeof getRpcSession;
  resolveSessionPath: typeof resolveSessionPath;
  openSessionManager: typeof openSessionManager;
  openMutableSessionManager: (filePath: string) => SessionManager;
  listSessionCheckpoints: (
    cwd: string,
    sessionId: string,
    options?: ListCheckpointsOptions,
  ) => Promise<ListCheckpointsResult>;
  restoreSessionCheckpoint: (
    cwd: string,
    sessionId: string,
    ref: string,
    options?: RestoreCheckpointOptions,
  ) => Promise<RestoreCheckpointResult>;
  rewindSessionConversationTree: (
    sessionId: string,
    targetEntryId: string,
  ) => Promise<RewindConversationOutcome>;
  resolveCheckpointConversationAnchor: (
    sessionId: string,
    checkpoint: CheckpointAnchorTargetInput | null | undefined,
  ) => Promise<CheckpointAnchorResolution>;
  readLatestUserEntryId: (sessionId: string) => Promise<string | null>;
  isSessionRunning: (sessionId: string) => Promise<boolean> | boolean;
  invalidateSessionManagerCache: typeof invalidateSessionManagerCache;
  invalidateSessionListCache: typeof invalidateSessionListCache;
  listExternalWorkspaceWriters: (cwd: string) => Promise<WorkspaceWriterRegistration[]> | WorkspaceWriterRegistration[];
  acquireWorkspaceRollbackLock: typeof acquireWorkspaceRollbackLock;
}

export interface ExecuteAtomicCheckpointRollbackOptions {
  sessionId: string;
  cwd: string;
  ref: string;
  mode?: CheckpointRollbackMode;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxFiles?: number;
  maxCheckpoints?: number;
  deps?: Partial<AtomicCheckpointRollbackDeps>;
}

export interface ExecuteAtomicCheckpointRollbackResult {
  ok: true;
  restoredRef: string;
  preRollbackRef: string;
  mode: CheckpointRollbackMode;
  conversationRewound: boolean;
  targetEntryId: string | null;
  previousLeafEntryId: string | null;
}

interface SessionEntryLike {
  id: string;
  type: string;
  parentId?: string | null;
  customType?: string;
  data?: { leafId?: unknown };
  message?: { role?: string };
}

interface SessionManagerLike {
  getLeafId(): string | null;
  getEntry(id: string): SessionEntryLike | undefined;
  getEntries(): SessionEntryLike[];
  getBranch?(fromId?: string): SessionEntryLike[];
  branch(branchFromId: string): void;
  appendCustomEntry(customType: string, data?: unknown): string;
}

function unwrapRewindMarkerLeafId(
  leafId: string | null,
  getEntry: (id: string) => SessionEntryLike | undefined,
): string | null {
  if (!leafId) return null;
  const entry = getEntry(leafId);
  if (entry?.type === "custom" && entry.customType === CHECKPOINT_REWIND_CUSTOM_TYPE) {
    if (entry.data && entry.data.leafId === null) return null;
    if (typeof entry.data?.leafId === "string" && entry.data.leafId.trim()) {
      return entry.data.leafId.trim();
    }
    return entry.parentId ?? null;
  }
  return leafId;
}

export function readEffectiveSessionLeafId(manager: Pick<SessionManagerLike, "getLeafId" | "getEntry">): string | null {
  try {
    const rawLeafId = manager.getLeafId();
    return unwrapRewindMarkerLeafId(rawLeafId, (id) => manager.getEntry(id));
  } catch {
    return null;
  }
}

async function readSessionEntriesAndLeaf(
  sessionId: string,
  deps: Pick<AtomicCheckpointRollbackDeps, "getRpcSession" | "resolveSessionPath" | "openSessionManager">,
): Promise<{
  entries: SessionEntryLike[];
  currentLeafEntryId: string | null;
  branchEntries: SessionEntryLike[];
} | null> {
  const rpc = deps.getRpcSession(sessionId);
  if (rpc?.isAlive()) {
    const sm = rpc.inner.sessionManager as unknown as SessionManagerLike;
    const entries = sm.getEntries();
    const currentLeafEntryId = typeof rpc.getCurrentLeafEntryId === "function"
      ? rpc.getCurrentLeafEntryId()
      : readEffectiveSessionLeafId(sm);
    const branchEntries = typeof sm.getBranch === "function"
      ? sm.getBranch(currentLeafEntryId ?? undefined)
      : entries;
    return { entries, currentLeafEntryId, branchEntries };
  }

  const filePath = await deps.resolveSessionPath(sessionId);
  if (!filePath) return null;

  const sm = deps.openSessionManager(filePath) as unknown as SessionManagerLike;
  const entries = sm.getEntries();
  const currentLeafEntryId = readEffectiveSessionLeafId(sm);
  const branchEntries = typeof sm.getBranch === "function"
    ? sm.getBranch(currentLeafEntryId ?? undefined)
    : entries;
  return { entries, currentLeafEntryId, branchEntries };
}

export async function resolveCheckpointConversationAnchor(
  sessionId: string,
  checkpoint: CheckpointAnchorTargetInput | null | undefined,
  partialDeps: Partial<AtomicCheckpointRollbackDeps> = {},
): Promise<CheckpointAnchorResolution> {
  const deps = {
    getRpcSession: partialDeps.getRpcSession ?? getRpcSession,
    resolveSessionPath: partialDeps.resolveSessionPath ?? resolveSessionPath,
    openSessionManager: partialDeps.openSessionManager ?? openSessionManager,
  };
  const sessionState = await readSessionEntriesAndLeaf(sessionId, deps);
  if (!sessionState) {
    return { targetEntryId: null, currentLeafEntryId: null };
  }

  const { entries, currentLeafEntryId } = sessionState;
  const entryIds = new Set<string>();
  const sanitizedTurnMap = new Map<string, string>();
  for (const entry of entries) {
    if (!entry || typeof entry.id !== "string" || !entry.id) continue;
    entryIds.add(entry.id);
    const sanitized = sanitizeCheckpointTurnId(entry.id);
    if (!sanitizedTurnMap.has(sanitized)) {
      sanitizedTurnMap.set(sanitized, entry.id);
    }
  }

  const leafCandidate = sanitizeCheckpointEntryId(checkpoint?.leafEntryId);
  if (leafCandidate && entryIds.has(leafCandidate)) {
    return { targetEntryId: leafCandidate, currentLeafEntryId };
  }

  const userCandidate = sanitizeCheckpointEntryId(checkpoint?.userEntryId);
  if (userCandidate && entryIds.has(userCandidate)) {
    return { targetEntryId: userCandidate, currentLeafEntryId };
  }

  const turnCandidateRaw = typeof checkpoint?.turnId === "string" ? checkpoint.turnId.trim() : "";
  if (turnCandidateRaw) {
    if (entryIds.has(turnCandidateRaw)) {
      return { targetEntryId: turnCandidateRaw, currentLeafEntryId };
    }
    const sanitizedTurn = sanitizeCheckpointTurnId(turnCandidateRaw);
    if (entryIds.has(sanitizedTurn)) {
      return { targetEntryId: sanitizedTurn, currentLeafEntryId };
    }
    const mappedBySanitized = sanitizedTurnMap.get(sanitizedTurn);
    if (mappedBySanitized) {
      return { targetEntryId: mappedBySanitized, currentLeafEntryId };
    }
  }

  return { targetEntryId: null, currentLeafEntryId };
}

async function readCurrentLatestUserEntryId(
  sessionId: string,
  deps: Pick<AtomicCheckpointRollbackDeps, "getRpcSession" | "resolveSessionPath" | "openSessionManager">,
): Promise<string | null> {
  const sessionState = await readSessionEntriesAndLeaf(sessionId, deps);
  if (!sessionState) return null;
  for (let i = sessionState.branchEntries.length - 1; i >= 0; i -= 1) {
    const entry = sessionState.branchEntries[i];
    if (entry?.type === "message" && entry.message?.role === "user") {
      return entry.id;
    }
  }
  return null;
}

export async function rewindSessionConversationTree(
  sessionId: string,
  targetEntryId: string,
  partialDeps: Partial<AtomicCheckpointRollbackDeps> = {},
): Promise<RewindConversationOutcome> {
  const deps = {
    getRpcSession: partialDeps.getRpcSession ?? getRpcSession,
    resolveSessionPath: partialDeps.resolveSessionPath ?? resolveSessionPath,
    openMutableSessionManager: partialDeps.openMutableSessionManager ?? ((filePath: string) => SessionManager.open(filePath, undefined)),
    invalidateSessionManagerCache: partialDeps.invalidateSessionManagerCache ?? invalidateSessionManagerCache,
    invalidateSessionListCache: partialDeps.invalidateSessionListCache ?? invalidateSessionListCache,
  };

  const normalizedTarget = sanitizeCheckpointEntryId(targetEntryId);
  if (!normalizedTarget) {
    throw new CheckpointError("invalid-input", 400, "目标对话节点 ID 无效");
  }

  const rpc = deps.getRpcSession(sessionId);
  if (rpc?.isAlive()) {
    if (rpc.isRunning()) {
      throw new CheckpointError("git-error", 409, "会话正在运行中，请先停止当前任务后再回滚快照");
    }
    const outcome = await rpc.rewindToEntryForRollback(normalizedTarget);
    if (outcome.cancelled) {
      return {
        rewound: false,
        cancelled: true,
        leafEntryId: outcome.leafEntryId ?? null,
      };
    }
    return {
      rewound: true,
      cancelled: false,
      leafEntryId: outcome.leafEntryId ?? null,
    };
  }

  const filePath = await deps.resolveSessionPath(sessionId);
  if (!filePath) {
    throw new CheckpointError("checkpoint-not-found", 404, "会话记录文件不存在，无法回退对话树");
  }

  const sm = deps.openMutableSessionManager(filePath) as unknown as SessionManagerLike;
  const targetEntry = sm.getEntry(normalizedTarget);
  if (!targetEntry) {
    throw new CheckpointError("checkpoint-not-found", 404, `未找到目标对话节点：${normalizedTarget}`);
  }

  sm.branch(normalizedTarget);
  const diskTailId = readLatestSessionEntryId(filePath) ?? null;
  if (diskTailId !== normalizedTarget) {
    sm.appendCustomEntry(CHECKPOINT_REWIND_CUSTOM_TYPE, {
      version: 1,
      targetEntryId: normalizedTarget,
      leafId: normalizedTarget,
      rewoundAt: new Date().toISOString(),
    });
  }

  deps.invalidateSessionManagerCache(filePath);
  deps.invalidateSessionListCache();

  return {
    rewound: true,
    cancelled: false,
    leafEntryId: normalizedTarget,
  };
}

function buildDeps(partial: Partial<AtomicCheckpointRollbackDeps> = {}): AtomicCheckpointRollbackDeps {
  const getRpc = partial.getRpcSession ?? getRpcSession;
  const resolvePath = partial.resolveSessionPath ?? resolveSessionPath;
  const openSm = partial.openSessionManager ?? openSessionManager;
  const openMutableSm = partial.openMutableSessionManager ?? ((filePath: string) => SessionManager.open(filePath, undefined));
  const invSmCache = partial.invalidateSessionManagerCache ?? invalidateSessionManagerCache;
  const invListCache = partial.invalidateSessionListCache ?? invalidateSessionListCache;

  const baseDeps: AtomicCheckpointRollbackDeps = {
    getRpcSession: getRpc,
    resolveSessionPath: resolvePath,
    openSessionManager: openSm,
    openMutableSessionManager: openMutableSm,
    listSessionCheckpoints: partial.listSessionCheckpoints ?? listSessionCheckpoints,
    restoreSessionCheckpoint: partial.restoreSessionCheckpoint ?? restoreSessionCheckpoint,
    rewindSessionConversationTree: partial.rewindSessionConversationTree ?? ((sid, targetId) =>
      rewindSessionConversationTree(sid, targetId, {
        getRpcSession: getRpc,
        resolveSessionPath: resolvePath,
        openMutableSessionManager: openMutableSm,
        invalidateSessionManagerCache: invSmCache,
        invalidateSessionListCache: invListCache,
      })),
    resolveCheckpointConversationAnchor: partial.resolveCheckpointConversationAnchor ?? ((sid, cp) =>
      resolveCheckpointConversationAnchor(sid, cp, {
        getRpcSession: getRpc,
        resolveSessionPath: resolvePath,
        openSessionManager: openSm,
      })),
    readLatestUserEntryId: partial.readLatestUserEntryId ?? ((sid) =>
      readCurrentLatestUserEntryId(sid, {
        getRpcSession: getRpc,
        resolveSessionPath: resolvePath,
        openSessionManager: openSm,
      })),
    isSessionRunning: partial.isSessionRunning ?? ((sid) => {
      const rpc = getRpc(sid);
      return Boolean(rpc?.isAlive() && rpc.isRunning());
    }),
    invalidateSessionManagerCache: invSmCache,
    invalidateSessionListCache: invListCache,
    listExternalWorkspaceWriters: partial.listExternalWorkspaceWriters ?? (async (cwd) => {
      try {
        const client = getDurableWorkerClient();
        if (!client.isEnabled()) return [];
        const graph = await client.getTaskGraph().catch(() => null);
        if (!graph) return [];
        const active: WorkspaceWriterRegistration[] = [];
        const seen = new Set<string>();
        const targetNorm = cwd.trim();
        for (const task of graph.tasks || []) {
          if (task.readOnly === true) continue;
          const tCwd = task.cwd;
          const sid = task.sessionId || "durable";
          if (!tCwd || (task.status !== "running" && task.status !== "pending")) continue;
          const key = `durable:${task.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          active.push({
            writerId: key,
            kind: "durable",
            cwd: tCwd,
            canonicalRoot: canonicalizeWorkspaceRoot(tCwd),
            sessionId: sid,
            label: `持久化任务 #${task.id}`,
            registeredAt: new Date().toISOString(),
          });
        }
        return active.filter((item) => item.cwd && targetNorm);
      } catch {
        return [];
      }
    }),
    acquireWorkspaceRollbackLock: partial.acquireWorkspaceRollbackLock ?? acquireWorkspaceRollbackLock,
  };
  return baseDeps;
}

export async function executeAtomicCheckpointRollback(
  options: ExecuteAtomicCheckpointRollbackOptions,
): Promise<ExecuteAtomicCheckpointRollbackResult> {
  if (
    !options
    || typeof options.sessionId !== "string"
    || !options.sessionId.trim()
    || typeof options.cwd !== "string"
    || !options.cwd.trim()
    || typeof options.ref !== "string"
    || !options.ref.trim()
  ) {
    throw new CheckpointError("invalid-input", 400, "回滚请求参数不完整");
  }

  const mode: CheckpointRollbackMode = options.mode ?? "atomic";
  if (mode !== "atomic" && mode !== "files_only") {
    throw new CheckpointError("invalid-input", 400, "不支持的回滚模式");
  }

  const validation = validateCheckpointRefForSession(options.sessionId, options.ref);
  if (!validation.valid) {
    throw new CheckpointError("invalid-ref", 400, "快照引用无效或不属于当前会话");
  }

  const deps = buildDeps(options.deps);
  if (await deps.isSessionRunning(options.sessionId)) {
    throw new CheckpointError("git-error", 409, "会话正在运行中，请先停止当前任务后再回滚快照");
  }

  let matchedCheckpoint: SessionCheckpointEntry | undefined;
  try {
    const listed = await deps.listSessionCheckpoints(options.cwd, options.sessionId, {
      env: options.env,
      timeoutMs: options.timeoutMs,
    });
    matchedCheckpoint = listed.checkpoints.find((item) => item.ref === validation.ref);
  } catch {
    matchedCheckpoint = undefined;
  }

  const anchor = await deps.resolveCheckpointConversationAnchor(
    options.sessionId,
    matchedCheckpoint ?? { turnId: validation.turnId },
  );
  const previousLeafEntryId = anchor.currentLeafEntryId;
  const targetEntryId = anchor.targetEntryId;
  const previousUserEntryId = await deps.readLatestUserEntryId(options.sessionId).catch(() => null);

  const extraWriters = await deps.listExternalWorkspaceWriters(options.cwd);
  let rollbackLock: Awaited<ReturnType<typeof acquireWorkspaceRollbackLock>>;
  try {
    rollbackLock = await deps.acquireWorkspaceRollbackLock({
      cwd: options.cwd,
      requesterSessionId: options.sessionId,
      extraWriters,
    });
  } catch (error) {
    if (error instanceof WorkspaceActivityConflictError) {
      throw new CheckpointError("git-error", error.statusCode, error.message);
    }
    throw error;
  }

  try {
    // Step 1: 回滚工作区文件（同时生成带 preRollbackLeafEntryId 的保护快照）
    const restored = await deps.restoreSessionCheckpoint(options.cwd, options.sessionId, validation.ref, {
      env: options.env,
      timeoutMs: options.timeoutMs,
      maxFiles: options.maxFiles,
      maxCheckpoints: options.maxCheckpoints,
      preRollbackLeafEntryId: previousLeafEntryId ?? undefined,
      preRollbackUserEntryId: previousUserEntryId ?? undefined,
    });

    // Step 2: 当 mode === "atomic" 且存在对话锚点时回退对话树；若失败/被取消则立即用 preRollbackRef 补偿恢复文件
    let conversationRewound = false;
    if (mode === "atomic" && targetEntryId && targetEntryId !== previousLeafEntryId) {
      let step2Cancelled = false;
      try {
        const rewindResult = await deps.rewindSessionConversationTree(options.sessionId, targetEntryId);
        if (rewindResult.cancelled) {
          step2Cancelled = true;
          throw new CheckpointError("git-error", 409, "对话树回退已被取消");
        }
        conversationRewound = Boolean(rewindResult.rewound);
      } catch (step2Error) {
        try {
          await deps.restoreSessionCheckpoint(options.cwd, options.sessionId, restored.preRollbackRef, {
            env: options.env,
            timeoutMs: options.timeoutMs,
            maxFiles: options.maxFiles,
            maxCheckpoints: options.maxCheckpoints,
          });
        } catch (compensationError) {
          const step2Message = step2Error instanceof Error ? step2Error.message : String(step2Error);
          const compMessage = compensationError instanceof Error ? compensationError.message : String(compensationError);
          throw new CheckpointError(
            "git-error",
            500,
            `回退对话上下文失败（${step2Message}），且自动恢复工作区文件也失败（${compMessage}），请检查保护快照 ${restored.preRollbackRef}`,
          );
        }

        if (step2Cancelled) {
          throw new CheckpointError(
            "git-error",
            409,
            "对话树回退已被取消，已自动恢复回滚前的工作区文件",
          );
        }
        const reason = step2Error instanceof Error ? step2Error.message : String(step2Error);
        const statusCode = step2Error instanceof CheckpointError ? step2Error.statusCode : 500;
        throw new CheckpointError(
          "git-error",
          statusCode,
          `回退对话上下文失败（${reason}），已自动恢复回滚前的工作区文件`,
        );
      }
    }

    return {
      ok: true,
      restoredRef: restored.restoredRef,
      preRollbackRef: restored.preRollbackRef,
      mode,
      conversationRewound,
      targetEntryId,
      previousLeafEntryId,
    };
  } finally {
    rollbackLock.release();
  }
}
