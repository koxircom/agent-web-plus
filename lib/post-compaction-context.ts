import { formatCompactTokens } from "./format-tokens";

export interface PostCompactionContextInfo {
  postCompaction: true;
  compactedFromTokens: number | null;
  estimatedTokensAfter?: number | null;
  isEstimate?: boolean;
}

export interface PostCompactionResolvedUsage extends PostCompactionContextInfo {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
}

interface ContentBlockLike {
  type?: unknown;
  text?: unknown;
  thinking?: unknown;
  rawInput?: unknown;
  arguments?: unknown;
  name?: unknown;
}

interface BranchEntryLike {
  id?: unknown;
  type?: unknown;
  summary?: unknown;
  firstKeptEntryId?: unknown;
  tokensBefore?: unknown;
  tokensAfter?: unknown;
  estimatedTokensAfter?: unknown;
  content?: unknown;
  message?: {
    role?: unknown;
    stopReason?: unknown;
    content?: unknown;
    usage?: {
      totalTokens?: unknown;
      input?: unknown;
      output?: unknown;
      cacheRead?: unknown;
      cacheWrite?: unknown;
    } | null;
  } | null;
}

// CJK chars ~1.5 chars/token; ASCII/other chars ~4 chars/token.
const CJK_PATTERN = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}\uac00-\ud7af]/u;
const COMPACTION_WRAPPER_OVERHEAD_TOKENS = 64;
const MESSAGE_OVERHEAD_TOKENS = 16;
const TOOL_OVERHEAD_TOKENS = 24;
const IMAGE_FALLBACK_TOKENS = 256;

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let rest = 0;
  for (const ch of text) {
    if (CJK_PATTERN.test(ch)) cjk++;
    else rest++;
  }
  return Math.ceil(cjk / 1.5 + rest / 4);
}

function estimateContentTokens(content: unknown): number {
  if (typeof content === "string") return estimateTextTokens(content);
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const raw of content) {
    if (typeof raw === "string") {
      total += estimateTextTokens(raw);
      continue;
    }
    if (!raw || typeof raw !== "object") continue;
    const block = raw as ContentBlockLike;
    if (block.type === "text" && typeof block.text === "string") {
      total += estimateTextTokens(block.text);
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      total += estimateTextTokens(block.thinking);
    } else if (block.type === "toolCall") {
      total += TOOL_OVERHEAD_TOKENS;
      if (typeof block.name === "string") total += estimateTextTokens(block.name);
      if (typeof block.rawInput === "string") {
        total += estimateTextTokens(block.rawInput);
      } else if (block.arguments !== undefined) {
        try {
          total += estimateTextTokens(JSON.stringify(block.arguments));
        } catch {
          // ignore non-serializable tool arguments
        }
      }
    } else if (block.type === "image") {
      total += IMAGE_FALLBACK_TOKENS;
    }
  }
  return total;
}

function estimateBranchEntryTokens(entry: BranchEntryLike): number {
  if (entry.type === "message" && entry.message) {
    const role = entry.message.role;
    const stopReason = entry.message.stopReason;
    if (role === "assistant" && (stopReason === "aborted" || stopReason === "error")) {
      return 0;
    }
    const overhead = role === "toolResult" || role === "tool" ? TOOL_OVERHEAD_TOKENS : MESSAGE_OVERHEAD_TOKENS;
    return overhead + estimateContentTokens(entry.message.content);
  }
  if (entry.type === "custom_message") {
    return MESSAGE_OVERHEAD_TOKENS + estimateContentTokens(entry.content);
  }
  if (entry.type === "branch_summary" && typeof entry.summary === "string") {
    return COMPACTION_WRAPPER_OVERHEAD_TOKENS + estimateTextTokens(entry.summary);
  }
  return 0;
}

function readFiniteNonNegativeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function estimatePostCompactionTokensFromBranch(
  branch: ReadonlyArray<unknown>,
  compactionIndex: number,
  compactionEntry: BranchEntryLike,
): { tokens: number; isEstimate: boolean } | null {
  const exactAfter = readFiniteNonNegativeNumber(compactionEntry.tokensAfter);
  if (exactAfter !== null) {
    return { tokens: Math.round(exactAfter), isEstimate: false };
  }
  const reportedEstimate = readFiniteNonNegativeNumber(compactionEntry.estimatedTokensAfter);
  if (reportedEstimate !== null) {
    return { tokens: Math.round(reportedEstimate), isEstimate: true };
  }

  let total = 0;
  let hasEvidence = false;

  if (typeof compactionEntry.summary === "string" && compactionEntry.summary.length > 0) {
    total += COMPACTION_WRAPPER_OVERHEAD_TOKENS + estimateTextTokens(compactionEntry.summary);
    hasEvidence = true;
  }

  const firstKeptId = typeof compactionEntry.firstKeptEntryId === "string" && compactionEntry.firstKeptEntryId.length > 0
    ? compactionEntry.firstKeptEntryId
    : null;
  if (firstKeptId && firstKeptId !== compactionEntry.id) {
    let keptStart = -1;
    for (let i = 0; i < compactionIndex; i++) {
      const candidate = branch[i];
      if (candidate && typeof candidate === "object" && (candidate as BranchEntryLike).id === firstKeptId) {
        keptStart = i;
        break;
      }
    }
    if (keptStart >= 0) {
      for (let i = keptStart; i < compactionIndex; i++) {
        const raw = branch[i];
        if (!raw || typeof raw !== "object") continue;
        const entryTokens = estimateBranchEntryTokens(raw as BranchEntryLike);
        if (entryTokens > 0) {
          total += entryTokens;
          hasEvidence = true;
        }
      }
    }
  }

  for (let i = compactionIndex + 1; i < branch.length; i++) {
    const raw = branch[i];
    if (!raw || typeof raw !== "object") continue;
    const entryTokens = estimateBranchEntryTokens(raw as BranchEntryLike);
    if (entryTokens > 0) {
      total += entryTokens;
      hasEvidence = true;
    }
  }

  if (!hasEvidence) return null;
  return { tokens: Math.round(total), isEstimate: true };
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
      const tokensBefore = readFiniteNonNegativeNumber(entry.tokensBefore);
      const after = estimatePostCompactionTokensFromBranch(branch, i, entry);
      if (after !== null) {
        return {
          postCompaction: true,
          compactedFromTokens: tokensBefore,
          estimatedTokensAfter: after.tokens,
          isEstimate: after.isEstimate,
        };
      }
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

export function resolvePostCompactionContextUsage(
  base: { percent: number | null; contextWindow: number; tokens: number | null },
  branch: ReadonlyArray<unknown>,
): { percent: number | null; contextWindow: number; tokens: number | null; postCompaction?: boolean; compactedFromTokens?: number | null; isEstimate?: boolean } {
  const info = detectPostCompactionContext(branch);
  if (!info) return base;
  const rawAfter = info.estimatedTokensAfter;
  if (typeof rawAfter === "number" && Number.isFinite(rawAfter) && rawAfter >= 0) {
    const maxWindow = typeof base.contextWindow === "number" && Number.isFinite(base.contextWindow) && base.contextWindow > 0
      ? base.contextWindow
      : 0;
    const clampedTokens = maxWindow > 0 ? Math.max(0, Math.min(maxWindow, Math.round(rawAfter))) : Math.round(rawAfter);
    const percent = maxWindow > 0 ? Math.max(0, Math.min(100, (clampedTokens / maxWindow) * 100)) : null;
    return {
      percent,
      contextWindow: base.contextWindow,
      tokens: clampedTokens,
      postCompaction: true,
      compactedFromTokens: info.compactedFromTokens,
      isEstimate: info.isEstimate !== false,
    };
  }
  return {
    percent: base.percent,
    contextWindow: base.contextWindow,
    tokens: base.tokens,
    postCompaction: true,
    compactedFromTokens: info.compactedFromTokens,
  };
}

export function formatPostCompactionEstimateNote(compactedFromTokens?: number | null): string {
  if (typeof compactedFromTokens === "number" && Number.isFinite(compactedFromTokens) && compactedFromTokens > 0) {
    return `刚压缩估算；压缩前 ${formatCompactTokens(compactedFromTokens)}，下次模型调用后更新精确值`;
  }
  return "刚压缩估算，下次模型调用后更新精确值";
}

export function formatPostCompactionContextReason(compactedFromTokens?: number | null): string {
  if (typeof compactedFromTokens === "number" && Number.isFinite(compactedFromTokens) && compactedFromTokens > 0) {
    return `刚完成上下文压缩（压缩前 ${formatCompactTokens(compactedFromTokens)}），下一次模型调用后更新实时占用。`;
  }
  return "刚完成上下文压缩，下一次模型调用后更新实时占用。";
}
