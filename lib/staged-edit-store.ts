import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { getGlobalSingleton } from "./global-registry.ts";

export const MAX_RESOLVED_STAGED_PROPOSALS = 256;
export const RESOLVED_STAGED_PROPOSAL_TTL_MS = 30 * 60 * 1000;

export type StagedEditStatus = "pending" | "accepted" | "rejected" | "conflict";

export interface StagedEditFileChange {
  path: string;
  displayPath: string;
  originalHash: string | null;
  beforeContent: string;
  afterContent: string;
  unifiedDiff: string;
  isNew: boolean;
  isDelete: boolean;
}

export interface StagedEditProposal {
  id: string;
  sessionId: string;
  cwd: string;
  toolName: string;
  summary: string;
  files: StagedEditFileChange[];
  status: StagedEditStatus;
  reason?: string;
  createdAt: number;
  resolvedAt?: number;
}

export interface StagedEditResolution {
  status: Exclude<StagedEditStatus, "pending">;
  proposal: StagedEditProposal;
  error?: string;
}

interface PendingWaiter {
  resolve: (res: StagedEditResolution) => void;
}

interface StagedEditRuntimeState {
  proposals: Map<string, StagedEditProposal>;
  waiters: Map<string, PendingWaiter>;
  acceptInFlight: Map<string, Promise<StagedEditResolution>>;
}

const STAGED_STATE_KEY = Symbol.for("pi-web.stagedEditStore.v1");

function getStoreState(): StagedEditRuntimeState {
  const state = getGlobalSingleton<StagedEditRuntimeState>(STAGED_STATE_KEY, () => ({
    proposals: new Map(),
    waiters: new Map(),
    acceptInFlight: new Map(),
  }));
  if (!state.acceptInFlight) {
    state.acceptInFlight = new Map();
  }
  return state;
}

export function pruneResolvedStagedEdits(
  now = Date.now(),
  maxResolved = MAX_RESOLVED_STAGED_PROPOSALS,
  ttlMs = RESOLVED_STAGED_PROPOSAL_TTL_MS,
): number {
  const state = getStoreState();
  let removed = 0;
  const resolvedEntries: Array<{ id: string; resolvedAt: number }> = [];

  for (const [id, proposal] of state.proposals) {
    if (proposal.status === "pending") continue;
    const resolvedAt = proposal.resolvedAt ?? proposal.createdAt;
    if (now - resolvedAt >= ttlMs) {
      state.proposals.delete(id);
      removed += 1;
    } else {
      resolvedEntries.push({ id, resolvedAt });
    }
  }

  if (resolvedEntries.length > maxResolved) {
    resolvedEntries.sort((a, b) => a.resolvedAt - b.resolvedAt);
    const excess = resolvedEntries.length - maxResolved;
    for (let i = 0; i < excess; i += 1) {
      state.proposals.delete(resolvedEntries[i]!.id);
      removed += 1;
    }
  }
  return removed;
}

export function resetStagedEditStoreForTests(): void {
  const state = getStoreState();
  state.proposals.clear();
  state.waiters.clear();
  state.acceptInFlight.clear();
}

export function hashFileContent(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function buildCompactUnifiedDiff(displayPath: string, before: string, after: string): string {
  const beforeLines = before === "" ? [] : before.replace(/\r\n/g, "\n").split("\n");
  const afterLines = after === "" ? [] : after.replace(/\r\n/g, "\n").split("\n");

  let prefix = 0;
  while (prefix < beforeLines.length && prefix < afterLines.length && beforeLines[prefix] === afterLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix
    && suffix < afterLines.length - prefix
    && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const contextStart = Math.max(0, prefix - 2);
  const beforeEnd = beforeLines.length - suffix;
  const afterEnd = afterLines.length - suffix;
  const contextAfterEnd = Math.min(afterLines.length, afterEnd + 2);

  const lines: string[] = [`--- a/${displayPath}`, `+++ b/${displayPath}`];
  const oldCount = Math.max(0, beforeEnd - contextStart + Math.min(2, suffix));
  const newCount = Math.max(0, afterEnd - contextStart + Math.min(2, suffix));
  lines.push(`@@ -${contextStart + 1},${oldCount} +${contextStart + 1},${newCount} @@`);

  for (let i = contextStart; i < prefix; i += 1) {
    lines.push(` ${beforeLines[i]!}`);
  }
  for (let i = prefix; i < beforeEnd; i += 1) {
    lines.push(`-${beforeLines[i]!}`);
  }
  for (let i = prefix; i < afterEnd; i += 1) {
    lines.push(`+${afterLines[i]!}`);
  }
  for (let i = afterEnd; i < contextAfterEnd; i += 1) {
    lines.push(` ${afterLines[i]!}`);
  }
  return lines.join("\n");
}

export function createStagedEditProposal(input: {
  sessionId: string;
  cwd: string;
  toolName: string;
  summary: string;
  files: StagedEditFileChange[];
}): StagedEditProposal {
  const proposal: StagedEditProposal = {
    id: randomUUID(),
    sessionId: input.sessionId,
    cwd: input.cwd,
    toolName: input.toolName,
    summary: input.summary,
    files: input.files,
    status: "pending",
    createdAt: Date.now(),
  };
  const state = getStoreState();
  pruneResolvedStagedEdits();
  state.proposals.set(proposal.id, proposal);
  return proposal;
}

export function listPendingStagedEdits(sessionId?: string): StagedEditProposal[] {
  const all = [...getStoreState().proposals.values()];
  return all.filter((p) => p.status === "pending" && (!sessionId || p.sessionId === sessionId));
}

export function getStagedEditProposal(id: string): StagedEditProposal | undefined {
  return getStoreState().proposals.get(id);
}

export function waitForStagedEditDecision(
  id: string,
  signal?: AbortSignal,
): Promise<StagedEditResolution> {
  const state = getStoreState();
  const existing = state.proposals.get(id);
  if (existing && existing.status !== "pending") {
    return Promise.resolve({ status: existing.status, proposal: existing });
  }
  return new Promise<StagedEditResolution>((resolve) => {
    const onAbort = () => {
      state.waiters.delete(id);
      const current = state.proposals.get(id);
      if (current && current.status === "pending") {
        current.status = "rejected";
        current.reason = "已取消执行";
        current.resolvedAt = Date.now();
      }
      resolve({
        status: "rejected",
        proposal: current!,
        error: "已取消执行",
      });
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    state.waiters.set(id, {
      resolve: (res) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(res);
      },
    });
  });
}

function settleWaiter(id: string, resolution: StagedEditResolution): void {
  const state = getStoreState();
  const waiter = state.waiters.get(id);
  if (waiter) {
    state.waiters.delete(id);
    waiter.resolve(resolution);
  }
  pruneResolvedStagedEdits();
}

export async function acceptStagedEdit(id: string): Promise<StagedEditResolution> {
  const state = getStoreState();
  const existingFlight = state.acceptInFlight.get(id);
  if (existingFlight) {
    return await existingFlight;
  }
  const proposal = state.proposals.get(id);
  if (!proposal) {
    throw new Error("未找到对应的暂存变更单");
  }
  if (proposal.status !== "pending") {
    return { status: proposal.status, proposal };
  }

  const run = (async (): Promise<StagedEditResolution> => {
    // Optimistic lock verification across all files before any disk write.
    for (const file of proposal.files) {
      let currentContent: string | null = null;
      try {
        currentContent = await readFile(file.path, "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
      }
      // Re-check status after every await so concurrent reject/abort never writes to disk.
      if (proposal.status !== "pending") {
        return { status: proposal.status, proposal };
      }
      const currentHash = currentContent === null ? null : hashFileContent(currentContent);
      if (currentHash !== file.originalHash) {
        proposal.status = "conflict";
        proposal.reason = `文件 ${file.displayPath} 在暂存期间已被外部修改`;
        proposal.resolvedAt = Date.now();
        const res: StagedEditResolution = {
          status: "conflict",
          proposal,
          error: proposal.reason,
        };
        settleWaiter(id, res);
        return res;
      }
    }

    if (proposal.status !== "pending") {
      return { status: proposal.status, proposal };
    }

    // If an active tool_call hook is awaiting this decision, let the native tool execute
    // the verified disk mutation itself once allowed (avoids double-applying `edit`/`hashline_edit`).
    const hasActiveWaiter = state.waiters.has(id);
    if (!hasActiveWaiter) {
      // Apply all files atomically after hash checks pass.
      for (const file of proposal.files) {
        if (proposal.status !== "pending") {
          return { status: proposal.status, proposal };
        }
        if (file.isDelete) {
          try {
            await unlink(file.path);
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
          }
        } else {
          await mkdir(path.dirname(file.path), { recursive: true });
          await writeFile(file.path, file.afterContent, "utf8");
        }
      }
    }

    if (proposal.status !== "pending") {
      return { status: proposal.status, proposal };
    }

    proposal.status = "accepted";
    proposal.resolvedAt = Date.now();
    const res: StagedEditResolution = { status: "accepted", proposal };
    settleWaiter(id, res);
    return res;
  })();

  state.acceptInFlight.set(id, run);
  try {
    return await run;
  } finally {
    if (state.acceptInFlight.get(id) === run) {
      state.acceptInFlight.delete(id);
    }
  }
}

export function rejectStagedEdit(id: string, reason = "用户已拒绝本次暂存变更"): StagedEditResolution {
  const state = getStoreState();
  const proposal = state.proposals.get(id);
  if (!proposal) {
    throw new Error("未找到对应的暂存变更单");
  }
  if (proposal.status !== "pending") {
    return { status: proposal.status, proposal };
  }
  proposal.status = "rejected";
  proposal.reason = reason;
  proposal.resolvedAt = Date.now();
  const res: StagedEditResolution = { status: "rejected", proposal, error: reason };
  settleWaiter(id, res);
  return res;
}
