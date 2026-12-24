import type { ContextUsage } from "./pi-types";
import type { AgentMessage } from "./types";
import { detectPostCompactionContext, resolvePostCompactionContextUsage } from "./post-compaction-context";

interface ContextModelRef {
  provider?: string | null;
  modelId?: string | null;
}

interface AssistantUsageLike {
  input?: unknown;
  output?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  totalTokens?: unknown;
}

function finiteNonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** Mirrors the Pi SDK's calculateContextTokens: totalTokens or all four usage fields. */
export function resolveAssistantContextTokens(usage: unknown): number | null {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  const u = usage as AssistantUsageLike;
  const total = finiteNonNegative(u.totalTokens);
  if (total > 0) return Math.round(total);
  const parts = finiteNonNegative(u.input)
    + finiteNonNegative(u.output)
    + finiteNonNegative(u.cacheRead)
    + finiteNonNegative(u.cacheWrite);
  return parts > 0 ? Math.round(parts) : null;
}

function assistantModelRef(message: AgentMessage): ContextModelRef | null {
  if (message.role !== "assistant") return null;
  const provider = typeof (message as { provider?: unknown }).provider === "string"
    ? (message as { provider: string }).provider : null;
  const modelId = typeof (message as { model?: unknown }).model === "string"
    ? (message as { model: string }).model : null;
  return provider || modelId ? { provider, modelId } : null;
}

function isValidAssistantUsageMessage(message: AgentMessage): boolean {
  if (message.role !== "assistant") return false;
  const stopReason = (message as { stopReason?: unknown }).stopReason;
  if (stopReason === "aborted" || stopReason === "error") return false;
  return resolveAssistantContextTokens((message as { usage?: unknown }).usage) !== null;
}

function branchEntryFromMessage(message: AgentMessage, id: string): unknown {
  if (message.role === "custom" && (message as { customType?: unknown }).customType === "compaction") {
    const rawDetails = (message as { details?: unknown }).details;
    const details = rawDetails && typeof rawDetails === "object" && !Array.isArray(rawDetails)
      ? rawDetails as Record<string, unknown>
      : {};
    const content = (message as { content?: unknown }).content;
    const summary = typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.flatMap((block) => (
          block && typeof block === "object"
            && (block as { type?: unknown }).type === "text"
            && typeof (block as { text?: unknown }).text === "string"
            ? [(block as { text: string }).text]
            : []
        )).join("")
        : "";
    return {
      id,
      type: "compaction",
      summary,
      ...(typeof details.firstKeptEntryId === "string" ? { firstKeptEntryId: details.firstKeptEntryId } : {}),
      ...(typeof details.tokensBefore === "number" ? { tokensBefore: details.tokensBefore } : {}),
    };
  }
  return { id, type: "message", message };
}

/**
 * Derive a read-only Pi context snapshot from persisted/loaded history.
 * Uses only authoritative assistant usage (or the existing post-compaction
 * estimate); never invents a context window or a live value.
 */
export function derivePiContextUsageFromMessages(params: {
  messages: readonly AgentMessage[];
  entryIds?: readonly (string | null | undefined)[];
  fallbackModel?: ContextModelRef | null;
  resolveContextWindow: (model: ContextModelRef | null) => number | undefined;
}): ContextUsage | null {
  const { messages, entryIds, fallbackModel, resolveContextWindow } = params;
  if (!Array.isArray(messages) || messages.length === 0) return null;
  const branch = messages.map((message, index) => branchEntryFromMessage(
    message,
    entryIds?.[index] || `context-${index}`,
  ));
  const postCompaction = detectPostCompactionContext(branch);
  let lastValidAssistant: AgentMessage | null = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (isValidAssistantUsageMessage(messages[i])) {
      lastValidAssistant = messages[i];
      break;
    }
  }
  const lastAssistantModel = lastValidAssistant ? assistantModelRef(lastValidAssistant) : null;
  const modelCandidates = postCompaction
    ? [fallbackModel ?? null, lastAssistantModel]
    : [lastAssistantModel, fallbackModel ?? null];
  let contextWindow: number | undefined;
  for (const model of modelCandidates) {
    if (!model) continue;
    const resolved = resolveContextWindow(model);
    if (typeof resolved === "number" && Number.isFinite(resolved) && resolved > 0) {
      contextWindow = resolved;
      break;
    }
  }
  if (contextWindow === undefined) return null;
  if (postCompaction) {
    return resolvePostCompactionContextUsage(
      { percent: null, contextWindow, tokens: null },
      branch,
    );
  }
  if (!lastValidAssistant) return null;
  const tokens = resolveAssistantContextTokens((lastValidAssistant as { usage?: unknown }).usage);
  if (tokens === null) return null;
  const percent = Math.max(0, Math.min(100, (tokens / contextWindow) * 100));
  return { tokens, contextWindow, percent };
}
