import type { AgentMessage } from "../../lib/types.ts";

export interface AcpPendingSubmissionLike {
  sessionId: string;
  message: string;
  images?: ReadonlyArray<unknown>;
  createdAt: number;
}

const TIMESTAMP_TOLERANCE_MS = 5_000;
const STALE_FALLBACK_AGE_MS = 60_000;

/**
 * Locates the most recent user message in a loaded ACP transcript that matches
 * a pending submission's normalized text and image count within the timestamp
 * window. Pure helper extracted from `hooks/useAgentSession.ts` to eliminate
 * duplicated inline matching loops.
 */
export function findDeliveredAcpUserIndex(
  messages: readonly AgentMessage[],
  target: AcpPendingSubmissionLike,
): number {
  const expectedText = target.message.replace(/\s+/g, " ").trim();
  const expectedImages = target.images?.length ?? 0;
  if (!expectedText && expectedImages === 0) return -1;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || msg.role !== "user") continue;
    if (
      typeof msg.timestamp === "number"
      && Number.isFinite(msg.timestamp)
      && msg.timestamp > 0
      && msg.timestamp < target.createdAt - TIMESTAMP_TOLERANCE_MS
    ) {
      break;
    }
    const body = typeof msg.content === "string"
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content
            .filter(
              (block): block is { type: "text"; text: string } =>
                Boolean(block) && block.type === "text" && typeof (block as { text?: unknown }).text === "string",
            )
            .map((block) => block.text)
            .join(" ")
        : "";
    const imageCount = Array.isArray(msg.content)
      ? msg.content.filter((block) => Boolean(block) && block.type === "image").length
      : 0;
    if (imageCount !== expectedImages) continue;
    if (body.replace(/\s+/g, " ").trim() === expectedText) {
      return i;
    }
  }
  return -1;
}

/**
 * Checks whether a pending ACP submission has already been delivered in the
 * currently loaded transcript (followed by an assistant turn, or optionally
 * matched after the stale age window when checking unknown/unconfirmed receipts).
 */
export function isAcpTranscriptDelivered(
  messages: readonly AgentMessage[],
  target: AcpPendingSubmissionLike,
  options: { allowStaleAgeFallback?: boolean; now?: number } = {},
): boolean {
  if (!target.sessionId.startsWith("acp:")) return false;
  const userIdx = findDeliveredAcpUserIndex(messages, target);
  if (userIdx < 0) return false;
  for (let i = userIdx + 1; i < messages.length; i += 1) {
    if (messages[i]?.role === "assistant") return true;
  }
  if (options.allowStaleAgeFallback) {
    const now = options.now ?? Date.now();
    return now - target.createdAt > STALE_FALLBACK_AGE_MS;
  }
  return false;
}
