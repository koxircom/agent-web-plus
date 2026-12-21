import { reconcileSubagentStatus } from "./subagent-session-snapshot";
import type { SessionInfo, SubagentSessionStatus } from "./types";

/**
 * Four visual states supported by the topbar subagent status glyph.
 * Persisted/runtime subagent statuses are normalized into these four buckets.
 */
export type SubagentIndicatorState = "running" | "paused" | "failed" | "completed";

export interface SubagentIndicatorSummary {
  state: SubagentIndicatorState;
  count: number;
  counts: Record<SubagentIndicatorState, number>;
}

export const SUBAGENT_INDICATOR_STATES: readonly SubagentIndicatorState[] = [
  "running",
  "paused",
  "failed",
  "completed",
];

// Active work wins over attention states, then paused, then completed history.
const STATE_PRIORITY: readonly SubagentIndicatorState[] = [
  "running",
  "failed",
  "paused",
  "completed",
];

export function subagentStatusToIndicatorState(
  status: SubagentSessionStatus | string | null | undefined,
): SubagentIndicatorState {
  switch (status) {
    case "running":
    case "starting":
      return "running";
    case "queued":
    case "aborted":
    case "interrupted":
      return "paused";
    case "failed":
      return "failed";
    case "completed":
    default:
      return "completed";
  }
}

export function unifiedSubagentStatusToIndicatorState(status: string | null | undefined): SubagentIndicatorState {
  switch (status) {
    case "running":
    case "starting":
    case "queued":
      return "running";
    case "waiting_decision":
    case "needs_review":
    case "aborted":
      return "paused";
    case "failed":
      return "failed";
    case "completed":
    default:
      return "completed";
  }
}

export function subagentIndicatorStateForSession(
  session: SessionInfo,
  runningSessionIds?: ReadonlySet<string>,
): SubagentIndicatorState | null {
  if (session.relation?.kind !== "subagent") return null;
  const running = Boolean(runningSessionIds?.has?.(session.id));
  const reconciled = reconcileSubagentStatus(session.relation.status, running ? "running" : null);
  return subagentStatusToIndicatorState(reconciled);
}

export function summarizeSubagentIndicatorStates(
  states: readonly SubagentIndicatorState[],
): SubagentIndicatorSummary | null {
  if (states.length === 0) return null;
  const counts: Record<SubagentIndicatorState, number> = {
    running: 0,
    paused: 0,
    failed: 0,
    completed: 0,
  };
  for (const state of states) {
    if (state in counts) counts[state] += 1;
  }
  const state = STATE_PRIORITY.find((candidate) => counts[candidate] > 0) ?? "completed";
  return { state, count: states.length, counts };
}
