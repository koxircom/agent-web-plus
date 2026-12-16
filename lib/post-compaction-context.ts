import { formatCompactTokens } from "./format-tokens";

export interface PostCompactionContextInfo {
  postCompaction: true;
  compactedFromTokens: number | null;
}

interface BranchEntryLike {
  type?: unknown;
  tokensBefore?: unknown;
  message?: {
    role?: unknown;
    stopReason?: unknown;
    usage?: {
      totalTokens?: unknown;
      input?: unknown;
      output?: unknown;
      cacheRead?: unknown;
      cacheWrite?: unknown;
    } | null;
  } | null;
}

function hasPositiveAssistantUsage(entry: BranchEntryLike): boolean {
  if (entry.type !== "message" || !entry.message || entry.message.role !== "assistant") {
    return false;
  }
  const stopReason = entry.message.stopReason;
  if (stopReason === "aborted" || stopReason === "error") {
    return false;
  }
  const usage = entry.message.usage;
  if (!usage || typeof usage !== "object") {
    return false;
  }
  const total = typeof usage.totalTokens === "number" && Number.isFinite(usage.totalTokens) ? usage.totalTokens : 0;
  if (total > 0) return true;
  const parts =
    (typeof usage.input === "number" && Number.isFinite(usage.input) ? usage.input : 0)
    + (typeof usage.output === "number" && Number.isFinite(usage.output) ? usage.output : 0)
    + (typeof usage.cacheRead === "number" && Number.isFinite(usage.cacheRead) ? usage.cacheRead : 0)
    + (typeof usage.cacheWrite === "number" && Number.isFinite(usage.cacheWrite) ? usage.cacheWrite : 0);
  return parts > 0;
}

/**
 * Detects whether the active session branch has a compaction entry with no
 * subsequent valid assistant usage yet (which is why Pi SDK getContextUsage()
 * intentionally returns tokens: null until the next LLM call).
 */
export function detectPostCompactionContext(branch: ReadonlyArray<unknown>): PostCompactionContextInfo | null {
  if (!Array.isArray(branch) || branch.length === 0) return null;
  for (let i = branch.length - 1; i >= 0; i--) {
    const raw = branch[i];
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as BranchEntryLike;
    if (entry.type === "compaction") {
      const tokensBefore =
        typeof entry.tokensBefore === "number" && Number.isFinite(entry.tokensBefore) && entry.tokensBefore >= 0
          ? entry.tokensBefore
          : null;
      return {
        postCompaction: true,
        compactedFromTokens: tokensBefore,
      };
    }
    if (hasPositiveAssistantUsage(entry)) {
      return null;
    }
  }
  return null;
}

export function formatPostCompactionContextReason(compactedFromTokens?: number | null): string {
  if (typeof compactedFromTokens === "number" && Number.isFinite(compactedFromTokens) && compactedFromTokens > 0) {
    return `刚完成上下文压缩（压缩前 ${formatCompactTokens(compactedFromTokens)}），下一次模型调用后更新实时占用。`;
  }
  return "刚完成上下文压缩，下一次模型调用后更新实时占用。";
}
