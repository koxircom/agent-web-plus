import type { PendingPromptSubmission } from "./prompt-submissions";
const isClientAttemptId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);

/** Read-only check: binds a retained original to both its receipt and native user item. */
export async function verifyPersistedPromptOriginal(row: PendingPromptSubmission): Promise<boolean> {
  if (row.sessionId.startsWith("codex:") && row.clientAttemptId !== undefined && !isClientAttemptId(row.clientAttemptId)) return false;
  const response = await fetch(`/api/agent/${encodeURIComponent(row.sessionId)}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ type: "verify_delivered_original", requestId: row.requestId, original: {
      message: row.message, ...(row.images ? { images: row.images } : {}),
      ...(row.clientAttemptId ? { clientAttemptId: row.clientAttemptId } : {}),
      ...(row.streamingBehavior ? { streamingBehavior: row.streamingBehavior } : {}),
      ...(row.toolNames ? { toolNames: row.toolNames } : {}),
    } }),
  });
  if (!response.ok) return false;
  return (await response.json()).verified === true;
}
