import { reconcileSubagentStatus } from "./subagent-session-snapshot";
import type { SessionInfo, SubagentSessionStatus } from "./types";

/**
 * Four visual color buckets supported by the topbar subagent status glyph.
 * Persisted/runtime subagent statuses are normalized into these four visual buckets.
 */
export type SubagentIndicatorState = "running" | "paused" | "failed" | "completed";

/**
 * Granular semantic statuses preserved for unified topbar tooltip and right-drawer wording.
 */
export type SubagentDetailStatus =
  | "running"
  | "failed"
  | "interrupted"
  | "waiting"
  | "paused"
  | "completed";

export interface SubagentPillBucket {
  state: SubagentIndicatorState;
  count: number;
}

export interface SubagentIndicatorSummary {
  state: SubagentIndicatorState;
  count: number;
  counts: Record<SubagentIndicatorState, number>;
  detailCounts: Record<SubagentDetailStatus, number>;
  allCompleted: boolean;
  buckets: SubagentPillBucket[];
}

export interface SubagentPillModel {
  total: number;
  primaryState: SubagentIndicatorState;
  allCompleted: boolean;
  buckets: SubagentPillBucket[];
  counts: Record<SubagentIndicatorState, number>;
  detailCounts: Record<SubagentDetailStatus, number>;
  tooltip: string;
}

export const SUBAGENT_INDICATOR_STATES: readonly SubagentIndicatorState[] = [
  "running",
  "paused",
  "failed",
  "completed",
];

// Attention priority: running (blue) > failed (red) > interrupted/paused/waiting (amber) > completed (green).
export const SUBAGENT_PILL_BUCKET_PRIORITY: readonly SubagentIndicatorState[] = [
  "running",
  "failed",
  "paused",
  "completed",
];

export const SUBAGENT_DETAIL_STATUS_PRIORITY: readonly SubagentDetailStatus[] = [
  "running",
  "failed",
  "interrupted",
  "waiting",
  "paused",
  "completed",
];

function emptyIndicatorCounts(): Record<SubagentIndicatorState, number> {
  return { running: 0, paused: 0, failed: 0, completed: 0 };
}

function emptyDetailCounts(): Record<SubagentDetailStatus, number> {
  return { running: 0, failed: 0, interrupted: 0, waiting: 0, paused: 0, completed: 0 };
}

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
    case "waiting":
    case "paused":
    case "waiting_decision":
    case "needs_review":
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
    case "interrupted":
    case "paused":
      return "paused";
    case "failed":
      return "failed";
    case "completed":
    default:
      return "completed";
  }
}

export function subagentStatusToDetailStatus(
  status: SubagentSessionStatus | SubagentDetailStatus | string | null | undefined,
): SubagentDetailStatus {
  switch (status) {
    case "running":
    case "starting":
      return "running";
    case "failed":
      return "failed";
    case "aborted":
    case "interrupted":
      return "interrupted";
    case "queued":
    case "waiting":
    case "waiting_decision":
    case "needs_review":
      return "waiting";
    case "paused":
      return "paused";
    case "completed":
    default:
      return "completed";
  }
}

export function unifiedSubagentStatusToDetailStatus(status: string | null | undefined): SubagentDetailStatus {
  switch (status) {
    case "running":
    case "starting":
      return "running";
    case "queued":
      return "waiting";
    case "failed":
      return "failed";
    case "aborted":
    case "interrupted":
      return "interrupted";
    case "waiting_decision":
    case "needs_review":
    case "waiting":
      return "waiting";
    case "paused":
      return "paused";
    case "completed":
    default:
      return "completed";
  }
}

export function detailStatusToIndicatorState(status: SubagentDetailStatus): SubagentIndicatorState {
  switch (status) {
    case "running":
      return "running";
    case "failed":
      return "failed";
    case "interrupted":
    case "waiting":
    case "paused":
      return "paused";
    case "completed":
    default:
      return "completed";
  }
}

/**
 * Unified human-readable status label shared by the topbar tooltip and right-hand subagent drawer.
 */
export function formatSubagentStatusLabel(
  status: SubagentSessionStatus | SubagentDetailStatus | string | null | undefined,
  locale = "zh-CN",
): string {
  const en = locale.toLowerCase().startsWith("en");
  const zhTw = locale === "zh-TW";
  switch (status) {
    case "running":
      return en ? "Running" : zhTw ? "運行中" : "运行中";
    case "starting":
      return en ? "Starting" : zhTw ? "啟動中" : "启动中";
    case "failed":
      return en ? "Failed" : zhTw ? "已失敗" : "已失败";
    case "aborted":
    case "interrupted":
      return en ? "Interrupted" : zhTw ? "已中斷" : "已中断";
    case "queued":
    case "waiting":
    case "waiting_decision":
    case "needs_review":
      return en ? "Waiting" : zhTw ? "等待中" : "等待中";
    case "paused":
      return en ? "Paused" : zhTw ? "已暫停" : "已暂停";
    case "completed":
    default:
      return en ? "Completed" : zhTw ? "已完成" : "已完成";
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

export function subagentDetailStatusForSession(
  session: SessionInfo,
  runningSessionIds?: ReadonlySet<string>,
): SubagentDetailStatus | null {
  if (session.relation?.kind !== "subagent") return null;
  const running = Boolean(runningSessionIds?.has?.(session.id));
  const reported = session.relation.status ?? "completed";
  const reconciled = running
    ? "running"
    : (reported === "queued" || reported === "starting")
      ? reported
      : reconcileSubagentStatus(reported, null);
  return subagentStatusToDetailStatus(reconciled);
}

function finalizeSummary(
  counts: Record<SubagentIndicatorState, number>,
  detailCounts: Record<SubagentDetailStatus, number>,
  total: number,
): SubagentIndicatorSummary {
  const state = SUBAGENT_PILL_BUCKET_PRIORITY.find((candidate) => counts[candidate] > 0) ?? "completed";
  const allCompleted =
    total > 0 &&
    counts.running === 0 &&
    counts.failed === 0 &&
    counts.paused === 0 &&
    counts.completed === total;
  const buckets: SubagentPillBucket[] = allCompleted
    ? []
    : SUBAGENT_PILL_BUCKET_PRIORITY
        .filter((candidate) => counts[candidate] > 0)
        .map((candidate) => ({ state: candidate, count: counts[candidate] }));
  return { state, count: total, counts, detailCounts, allCompleted, buckets };
}

export function summarizeSubagentStatuses(
  statuses: readonly (SubagentDetailStatus | SubagentSessionStatus | string)[],
): SubagentIndicatorSummary | null {
  if (statuses.length === 0) return null;
  const counts = emptyIndicatorCounts();
  const detailCounts = emptyDetailCounts();
  for (const raw of statuses) {
    const detail = subagentStatusToDetailStatus(raw);
    detailCounts[detail] += 1;
    counts[detailStatusToIndicatorState(detail)] += 1;
  }
  return finalizeSummary(counts, detailCounts, statuses.length);
}

export function summarizeSubagentIndicatorStates(
  states: readonly SubagentIndicatorState[],
): SubagentIndicatorSummary | null {
  if (states.length === 0) return null;
  const counts = emptyIndicatorCounts();
  const detailCounts = emptyDetailCounts();
  for (const state of states) {
    if (state in counts) {
      counts[state] += 1;
      const detail: SubagentDetailStatus = state === "paused" ? "paused" : state;
      detailCounts[detail] += 1;
    }
  }
  return finalizeSummary(counts, detailCounts, states.length);
}

export function formatSubagentPillTooltip(
  detailCounts: Readonly<Record<SubagentDetailStatus, number>>,
  total: number,
  locale = "zh-CN",
): string {
  const en = locale.toLowerCase().startsWith("en");
  const zhTw = locale === "zh-TW";
  const parts: string[] = [];
  for (const status of SUBAGENT_DETAIL_STATUS_PRIORITY) {
    const count = detailCounts[status] ?? 0;
    if (count <= 0) continue;
    const label = formatSubagentStatusLabel(status, locale);
    parts.push(en ? `${count} ${label.toLowerCase()}` : `${label} ${count}`);
  }
  if (en) {
    return parts.length > 0 ? `Subagents (${total}): ${parts.join(" · ")}` : `Subagents (${total})`;
  }
  if (zhTw) {
    return parts.length > 0 ? `子代理共 ${total} 個：${parts.join(" · ")}` : `子代理共 ${total} 個`;
  }
  return parts.length > 0 ? `子代理共 ${total} 个：${parts.join(" · ")}` : `子代理共 ${total} 个`;
}

export function buildSubagentPillModel(params: {
  summary?: SubagentIndicatorSummary | null;
  detailStatuses?: readonly (SubagentDetailStatus | SubagentSessionStatus | string)[];
  count?: number;
  state?: SubagentIndicatorState;
  locale?: string;
}): SubagentPillModel | null {
  const { summary, detailStatuses, count = 0, state = "running", locale = "zh-CN" } = params;
  let resolved: SubagentIndicatorSummary | null = summary ?? null;
  if (!resolved && detailStatuses && detailStatuses.length > 0) {
    resolved = summarizeSubagentStatuses(detailStatuses);
  }
  if (!resolved) {
    if (count <= 0) return null;
    const counts = emptyIndicatorCounts();
    counts[state] = count;
    const detailCounts = emptyDetailCounts();
    const fallbackDetail: SubagentDetailStatus = state === "paused" ? "interrupted" : state;
    detailCounts[fallbackDetail] = count;
    resolved = finalizeSummary(counts, detailCounts, count);
  }
  if (resolved.count <= 0) return null;
  return {
    total: resolved.count,
    primaryState: resolved.state,
    allCompleted: resolved.allCompleted,
    buckets: resolved.buckets,
    counts: resolved.counts,
    detailCounts: resolved.detailCounts,
    tooltip: formatSubagentPillTooltip(resolved.detailCounts, resolved.count, locale),
  };
}
