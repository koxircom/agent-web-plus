/** A native queue admission is not evidence that a user message was persisted. */
export function hasExactPersistedUserEvidence(value: unknown, expectedId: string): boolean {
  if (!value || typeof value !== "object" || !expectedId) return false;
  const receipt = value as Record<string, unknown>;
  return receipt.id === expectedId && receipt.persistedUserConfirmed === true;
}

/** Presentation identity remains scoped to its exact session and request. */
export function deliveryObservationKey(sessionId: string, requestId: string): string {
  return JSON.stringify([sessionId, requestId]);
}

/** Bind display echoes to the current outbox owner or the still-visible local
 * optimistic message after that exact owner's durable handoff completed. */
export function matchesClientPromptAttempt(
  sessionId: string, requestId: string, attempt: unknown,
  rows: ReadonlyArray<{ sessionId: string; requestId: string; clientAttemptId?: string }>,
  optimistic?: { sessionId: string | null; requestId?: string; clientAttemptId?: string } | null,
): boolean {
  if (typeof attempt !== "string" || !/^[0-9a-f]{32}$/.test(attempt)) return false;
  const row = rows.find(item => item.sessionId === sessionId && item.requestId === requestId);
  if (row) return row.clientAttemptId === attempt;
  return optimistic?.sessionId === sessionId && optimistic.requestId === requestId && optimistic.clientAttemptId === attempt;
}

type RetainedOriginal = {
  sessionId: string; requestId: string; clientAttemptId?: string; message: string; createdAt: number; status?: string;
  images?: unknown; streamingBehavior?: unknown; toolNames?: unknown;
  composerRecovery?: unknown; composerRecoveryMemoryOnly?: unknown; sessionRecovery?: unknown;
};
/** A later writer cannot borrow proof for a different locally retained payload. */
export function sameRetainedOriginal(a: RetainedOriginal | undefined, b: RetainedOriginal, allowRecalled = false): boolean {
  if (!a || (!allowRecalled && b.status === "recalled") || b.status === "staged" || a.sessionId !== b.sessionId || a.requestId !== b.requestId
      || a.clientAttemptId !== b.clientAttemptId || a.message !== b.message || a.createdAt !== b.createdAt) return false;
  if (b.sessionId.startsWith("codex:") && b.clientAttemptId !== undefined
      && (!/^[0-9a-f]{32}$/.test(b.clientAttemptId) || !/^[0-9a-f]{32}$/.test(a.clientAttemptId ?? ""))) return false;
  return JSON.stringify([a.images ?? [], a.streamingBehavior ?? null, a.toolNames ?? [], a.composerRecovery ?? null, a.composerRecoveryMemoryOnly ?? false, a.sessionRecovery ?? null])
    === JSON.stringify([b.images ?? [], b.streamingBehavior ?? null, b.toolNames ?? [], b.composerRecovery ?? null, b.composerRecoveryMemoryOnly ?? false, b.sessionRecovery ?? null]);
}
