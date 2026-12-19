import {
  certifyDeliveredPromptCapacity,
  getPendingPromptSubmissions,
  markObservedPromptTerminal,
  reconcilePromptSubmission,
  releasePromptSubmission,
  verifyCommittedSubmissionOriginal,
} from "@/lib/prompt-submissions";

const inFlightCommittedVerifications = new Map<string, Promise<void>>();

function verifyAndReleaseCommittedSubmission(
  requestId: string,
  sessionId: string,
  clientAttemptId?: string,
): void {
  if (!sessionId || !requestId || sessionId.startsWith("codex:")) return;
  const row = getPendingPromptSubmissions().find(
    (item) => item.sessionId === sessionId && item.requestId === requestId,
  );
  if (!row || row.status === "staged" || row.status === "recalled") return;
  const key = JSON.stringify([sessionId, requestId]);
  if (inFlightCommittedVerifications.has(key)) return;
  const task = certifyDeliveredPromptCapacity(row)
    .then(async ({ verified }) => {
      const confirmed = verified || await verifyCommittedSubmissionOriginal(row);
      if (!confirmed) return;
      const latest = getPendingPromptSubmissions().find(
        (item) => item.sessionId === sessionId && item.requestId === requestId,
      );
      if (!latest || latest.status === "staged" || latest.status === "recalled") return;
      releasePromptSubmission(requestId, sessionId, clientAttemptId ?? latest.clientAttemptId);
    })
    .catch(() => {
      // Offline or verification unavailable: keep terminalObserved retained for retry.
    })
    .finally(() => {
      if (inFlightCommittedVerifications.get(key) === task) {
        inFlightCommittedVerifications.delete(key);
      }
    });
  inFlightCommittedVerifications.set(key, task);
}

/** Observation is not permission to destroy the retained original.
 * Neither a receipt authority label nor capacity ownership proof grants deletion.
 * Once server persistence of the original is verified, the backup can be released.
 */
export function reconcileObservedPromptSubmission(
  requestId: string,
  receipt: { status: string; inFlight?: boolean; clientAttemptId?: string },
  sessionId: string,
): void {
  if (receipt.status === "committed" || receipt.status === "cancelled" || receipt.status === "handoff") {
    markObservedPromptTerminal(requestId, sessionId, receipt.clientAttemptId);
    if (receipt.status === "committed") {
      verifyAndReleaseCommittedSubmission(requestId, sessionId, receipt.clientAttemptId);
    }
    return;
  }
  reconcilePromptSubmission(requestId, receipt, sessionId);
}
