import { reconcileSubagentStatus } from "./subagent-session-snapshot";
import type { CodexSubagentItem } from "./execution-engines/codex-subagents";
import type { SwarmBoardSummary } from "./swarm-list-lite";
import type { SessionInfo, SubagentSessionStatus } from "./types";

export type UnifiedTaskKind = "pi_subagent" | "codex_subagent" | "acp_subagent" | "swarm_board" | "swarm_worker";

export type UnifiedTaskStatus =
  | "running"
  | "waiting_decision"
  | "queued"
  | "needs_review"
  | "completed"
  | "failed"
  | "aborted";

export interface UnifiedTaskItem {
  id: string;
  kind: UnifiedTaskKind;
  status: UnifiedTaskStatus;
  title: string;
  subtitle: string;
  recentAction?: string;
  roleOrProfile?: string;
  timestampMs: number;
  sessionId?: string;
  codexAgentId?: string;
  swarmId?: string;
  archived?: boolean;
  needsVerification?: boolean;
  hasUnmergedWorktree?: boolean;
  canResume?: boolean;
  progressText?: string;
  rawStatus?: string;
}

export interface UnifiedTasksCounts {
  running: number;
  waitingDecision: number;
  needsReview: number;
  queued: number;
  completed: number;
  failed: number;
  aborted: number;
}

export interface UnifiedTasksSnapshot {
  allItems: UnifiedTaskItem[];
  activeItems: UnifiedTaskItem[];
  historyItems: UnifiedTaskItem[];
  badgeCount: number;
  counts: UnifiedTasksCounts;
}

const ACTIVE_STATUS_ORDER: Readonly<Record<UnifiedTaskStatus, number>> = {
  waiting_decision: 0,
  running: 1,
  needs_review: 2,
  queued: 3,
  completed: 4,
  failed: 5,
  aborted: 6,
};

function parseTimestampMs(value: string | number | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num)) return num < 1_000_000_000_000 ? num * 1000 : num;
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function normalizePiStatus(reconciled: SubagentSessionStatus): UnifiedTaskStatus {
  if (reconciled === "starting" || reconciled === "running") return "running";
  if (reconciled === "queued") return "queued";
  if (reconciled === "completed") return "completed";
  if (reconciled === "failed") return "failed";
  return "aborted";
}

export function mapPiSubagentToUnifiedTask(
  session: SessionInfo,
  runningSessionIds: ReadonlySet<string>,
  locale = "zh-CN",
): UnifiedTaskItem | null {
  if (session.relation?.kind !== "subagent") return null;
  const isLiveRunning = runningSessionIds.has(session.id);
  const reconciled = reconcileSubagentStatus(
    session.relation.status,
    isLiveRunning ? "running" : null,
  );
  const status = normalizePiStatus(reconciled);
  const title = (session.relation.description || session.name || session.firstMessage || session.id.slice(0, 12)).trim();
  const roleOrProfile = session.relation.profile || (locale === "en" ? "Subagent" : "子任务");
  const subtitle =
    status === "aborted"
      ? (locale === "en" ? `${roleOrProfile} · Interrupted` : `${roleOrProfile} · 已中断`)
      : roleOrProfile;
  return {
    id: `pi:${session.id}`,
    kind: "pi_subagent",
    status,
    title,
    subtitle,
    roleOrProfile,
    timestampMs: parseTimestampMs(session.modified || session.created),
    sessionId: session.id,
    rawStatus: reconciled,
  };
}

export function mapCodexSubagentToUnifiedTask(
  agent: CodexSubagentItem,
  options: { parentActive?: boolean; locale?: string; engine?: "codex" | "acp" } = {},
): UnifiedTaskItem {
  const locale = options.locale ?? "zh-CN";
  const parentActive = Boolean(options.parentActive);
  const engine = options.engine === "acp" ? "acp" : "codex";
  let status: UnifiedTaskStatus;
  if (agent.status === "inProgress" || agent.status === "running") {
    status = !parentActive || agent.archived ? "aborted" : "running";
  } else if (agent.status === "completed" || agent.status === "done") {
    status = "completed";
  } else if (agent.status === "failed" || agent.status === "error") {
    status = "failed";
  } else {
    // Normalize interrupted / aborted / unknown -> aborted (no raw English "unknown")
    status = "aborted";
  }

  const title = (agent.title || agent.nickname || agent.id).trim();
  const defaultRoleLabel = engine === "acp" ? "Antigravity" : "Codex";
  const rolePart = agent.nickname && agent.role
    ? `${agent.nickname} (${agent.role})`
    : agent.nickname || agent.role || defaultRoleLabel;
  const statusHint =
    status === "aborted"
      ? (locale === "en" ? "Interrupted" : "已中断")
      : agent.archived
        ? (locale === "en" ? "Archived" : "已归档")
        : "";
  const subtitle = statusHint ? `${rolePart} · ${statusHint}` : rolePart;

  return {
    id: `${engine}:${agent.id}`,
    kind: engine === "acp" ? "acp_subagent" : "codex_subagent",
    status,
    title,
    subtitle,
    roleOrProfile: rolePart,
    timestampMs: parseTimestampMs(agent.updated),
    codexAgentId: agent.id,
    archived: Boolean(agent.archived),
    rawStatus: agent.status,
  };
}

export function mapSwarmBoardToUnifiedTask(
  board: SwarmBoardSummary,
  locale = "zh-CN",
): UnifiedTaskItem {
  const waitingDecision = board.waitingDecisionWorkers ?? 0;
  const unmerged = board.unmergedWorkers ?? 0;
  const unverified = board.unverifiedWorkers ?? 0;
  const total = board.workerCount;
  const done = board.completedWorkers;

  let status: UnifiedTaskStatus;
  if (waitingDecision > 0) {
    status = "waiting_decision";
  } else if (board.status === "planning" || board.status === "running") {
    status = "running";
  } else if (unmerged > 0 && (board.status === "completed" || board.status === "done" || board.status === "partial")) {
    status = "needs_review";
  } else if (board.status === "completed" || board.status === "done" || board.status === "partial") {
    status = "completed";
  } else if (board.status === "failed" || board.status === "partial_failed") {
    status = "failed";
  } else if (board.status === "idle" || board.status === "pending") {
    status = "queued";
  } else {
    status = "aborted";
  }

  const canResume =
    board.status === "interrupted" ||
    board.status === "partial" ||
    board.status === "partial_failed" ||
    board.status === "failed" ||
    board.status === "aborted" ||
    board.status === "stopped";

  const progressText = total > 0
    ? (locale === "en" ? `${done}/${total} done` : `${done}/${total} 完成`)
    : undefined;

  let subtitle: string;
  if (status === "waiting_decision") {
    subtitle = locale === "en"
      ? `${waitingDecision} decision(s) waiting for your approval`
      : `有 ${waitingDecision} 项待你拍板确认`;
  } else if (status === "needs_review") {
    subtitle = locale === "en"
      ? `${unmerged} branch(es) ready to review & merge`
      : `待审阅合入 · ${unmerged} 个独立分支改动已就绪`;
  } else if (status === "running") {
    const workingCount = board.workingWorkers ?? board.activeWorkers;
    subtitle = locale === "en"
      ? `${workingCount} active · ${progressText ?? "Running"}`
      : `并行执行中（${workingCount} 活跃${progressText ? ` · ${progressText}` : ""}）`;
  } else if (status === "aborted" && canResume) {
    subtitle = locale === "en"
      ? "Interrupted · Resumable"
      : (board.interruptedReason || "已中断 · 支持一键断点续跑");
  } else {
    subtitle = board.goal || (progressText ?? board.status);
  }

  return {
    id: `swarm:${board.id}`,
    kind: "swarm_board",
    status,
    title: board.title || board.goal || board.id,
    subtitle,
    recentAction: unverified > 0
      ? (locale === "en" ? "Unverified / stale verification" : "待核验或代码变更后建议重验")
      : undefined,
    roleOrProfile: locale === "en" ? "Swarm" : "分支协作",
    timestampMs: parseTimestampMs(board.updatedAt || board.createdAt),
    swarmId: board.id,
    needsVerification: unverified > 0,
    hasUnmergedWorktree: unmerged > 0,
    canResume,
    progressText,
    rawStatus: board.status,
  };
}

export function isUnifiedTaskActiveStatus(status: UnifiedTaskStatus): boolean {
  return (
    status === "waiting_decision" ||
    status === "running" ||
    status === "needs_review" ||
    status === "queued"
  );
}

/**
 * Topbar badge counts strictly tasks that are actively running, waiting for
 * human decision, or waiting for branch diff review/merge. Historical terminal
 * tasks never inflate the badge count.
 */
export function computeUnifiedTasksBadgeCount(items: readonly UnifiedTaskItem[]): number {
  let count = 0;
  for (const item of items) {
    if (
      item.status === "running" ||
      item.status === "waiting_decision" ||
      item.status === "needs_review"
    ) {
      count += 1;
    }
  }
  return count;
}

export function partitionUnifiedTasks(items: readonly UnifiedTaskItem[]): UnifiedTasksSnapshot {
  const activeItems: UnifiedTaskItem[] = [];
  const historyItems: UnifiedTaskItem[] = [];
  const counts: UnifiedTasksCounts = {
    running: 0,
    waitingDecision: 0,
    needsReview: 0,
    queued: 0,
    completed: 0,
    failed: 0,
    aborted: 0,
  };

  for (const item of items) {
    if (item.status === "running") counts.running += 1;
    else if (item.status === "waiting_decision") counts.waitingDecision += 1;
    else if (item.status === "needs_review") counts.needsReview += 1;
    else if (item.status === "queued") counts.queued += 1;
    else if (item.status === "completed") counts.completed += 1;
    else if (item.status === "failed") counts.failed += 1;
    else counts.aborted += 1;

    if (isUnifiedTaskActiveStatus(item.status)) {
      activeItems.push(item);
    } else {
      historyItems.push(item);
    }
  }

  activeItems.sort((a, b) => {
    const rankDiff = ACTIVE_STATUS_ORDER[a.status] - ACTIVE_STATUS_ORDER[b.status];
    if (rankDiff !== 0) return rankDiff;
    return b.timestampMs - a.timestampMs;
  });

  historyItems.sort((a, b) => b.timestampMs - a.timestampMs);

  const badgeCount = counts.running + counts.waitingDecision + counts.needsReview;
  return {
    allItems: [...activeItems, ...historyItems],
    activeItems,
    historyItems,
    badgeCount,
    counts,
  };
}

export function buildUnifiedTasksSnapshot(params: {
  piSubagents?: readonly SessionInfo[];
  runningSessionIds?: ReadonlySet<string>;
  codexSubagents?: readonly CodexSubagentItem[];
  codexParentActive?: boolean;
  codexSubagentEngine?: "codex" | "acp";
  swarmBoards?: readonly SwarmBoardSummary[];
  locale?: string;
}): UnifiedTasksSnapshot {
  const locale = params.locale ?? "zh-CN";
  const runningSet = params.runningSessionIds ?? new Set<string>();
  const items: UnifiedTaskItem[] = [];

  for (const sub of params.piSubagents ?? []) {
    const mapped = mapPiSubagentToUnifiedTask(sub, runningSet, locale);
    if (mapped) items.push(mapped);
  }
  for (const agent of params.codexSubagents ?? []) {
    items.push(mapCodexSubagentToUnifiedTask(agent, {
      parentActive: params.codexParentActive,
      locale,
      engine: params.codexSubagentEngine,
    }));
  }
  for (const board of params.swarmBoards ?? []) {
    items.push(mapSwarmBoardToUnifiedTask(board, locale));
  }

  return partitionUnifiedTasks(items);
}
