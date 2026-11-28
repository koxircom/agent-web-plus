import { markObservedPromptTerminal, reconcilePromptSubmission } from "@/lib/prompt-submissions";

/** Observation is not permission to destroy the retained original.
 * Neither a receipt authority label nor capacity ownership proof grants deletion.
 * Explicit cancellation and persisted-draft recall keep their separate paths.
 */
export function reconcileObservedPromptSubmission(
  requestId: string,
  receipt: { status: string; inFlight?: boolean; clientAttemptId?: string },
  sessionId: string,
): void {
  if (receipt.status === "committed" || receipt.status === "cancelled" || receipt.status === "handoff") {
    markObservedPromptTerminal(requestId, sessionId, receipt.clientAttemptId);
    return;
  }
  reconcilePromptSubmission(requestId, receipt, sessionId);
}
