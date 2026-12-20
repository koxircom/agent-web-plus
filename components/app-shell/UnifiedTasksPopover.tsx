"use client";

import React, { useMemo, useState } from "react";
import type { UnifiedTaskItem, UnifiedTaskKind, UnifiedTaskStatus, UnifiedTasksSnapshot } from "@/lib/unified-tasks";

const DEFAULT_HISTORY_LIMIT = 5;

function formatRelativeTime(timestampMs: number, locale: string): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return "";
  const elapsedSeconds = Math.round((timestampMs - Date.now()) / 1000);
  const absSeconds = Math.abs(elapsedSeconds);
  if (absSeconds < 10) return locale === "en" ? "just now" : "刚刚";
  try {
    const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    if (absSeconds < 60) return formatter.format(elapsedSeconds, "second");
    const elapsedMinutes = Math.round(elapsedSeconds / 60);
    if (Math.abs(elapsedMinutes) < 60) return formatter.format(elapsedMinutes, "minute");
    const elapsedHours = Math.round(elapsedMinutes / 60);
    if (Math.abs(elapsedHours) < 24) return formatter.format(elapsedHours, "hour");
    return formatter.format(Math.round(elapsedHours / 24), "day");
  } catch {
    return "";
  }
}

function kindLabel(kind: UnifiedTaskKind, locale: string): string {
  if (locale === "en") {
    if (kind === "pi_subagent") return "Subtask";
    if (kind === "codex_subagent") return "Codex";
    if (kind === "acp_subagent") return "Antigravity";
    return "Swarm";
  }
  if (locale === "zh-TW") {
    if (kind === "pi_subagent") return "子任務";
    if (kind === "codex_subagent") return "Codex";
    if (kind === "acp_subagent") return "Antigravity";
    return "分支協作";
  }
  if (kind === "pi_subagent") return "子任务";
  if (kind === "codex_subagent") return "Codex";
  if (kind === "acp_subagent") return "Antigravity";
  return "分支协作";
}

function statusLabel(status: UnifiedTaskStatus, locale: string): string {
  if (locale === "en") {
    switch (status) {
      case "waiting_decision": return "Needs decision";
      case "running": return "Running";
      case "needs_review": return "Review ready";
      case "queued": return "Queued";
      case "completed": return "Completed";
      case "failed": return "Failed";
      case "aborted": return "Interrupted";
    }
  }
  if (locale === "zh-TW") {
    switch (status) {
      case "waiting_decision": return "待拍板";
      case "running": return "執行中";
      case "needs_review": return "待審閱合入";
      case "queued": return "排隊中";
      case "completed": return "已完成";
      case "failed": return "失敗";
      case "aborted": return "已中斷";
    }
  }
  switch (status) {
    case "waiting_decision": return "待你拍板";
    case "running": return "运行中";
    case "needs_review": return "待审阅合入";
    case "queued": return "排队中";
    case "completed": return "已完成";
    case "failed": return "失败";
    case "aborted": return "已中断";
  }
}

function statusToneColor(status: UnifiedTaskStatus): string {
  switch (status) {
    case "waiting_decision": return "#f59e0b";
    case "running": return "var(--accent)";
    case "needs_review": return "#22c55e";
    case "completed": return "#16a34a";
    case "failed": return "#ef4444";
    case "aborted": return "#d97706";
    case "queued": return "var(--text-dim)";
  }
}

function StatusGlyph({ status }: { status: UnifiedTaskStatus }) {
  const color = statusToneColor(status);
  if (status === "running") {
    return (
      <svg className="animate-spin" width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color }}>
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.2" opacity="0.25" />
        <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    );
  }
  if (status === "waiting_decision") {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color }}>
        <path d="M12 9v4" /><path d="M12 17h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      </svg>
    );
  }
  if (status === "needs_review") {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color }}>
        <circle cx="12" cy="12" r="9" /><path d="M12 8v4l2.5 2.5" />
      </svg>
    );
  }
  if (status === "completed") {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color }}>
        <circle cx="12" cy="12" r="9" /><path d="m8.5 12.5 2.5 2.5 4.5-5" />
      </svg>
    );
  }
  if (status === "failed") {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true" style={{ color }}>
        <circle cx="12" cy="12" r="9" /><path d="m9 9 6 6M15 9l-6 6" />
      </svg>
    );
  }
  if (status === "aborted") {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true" style={{ color }}>
        <circle cx="12" cy="12" r="9" /><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" style={{ color }}>
      <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 1.5" />
    </svg>
  );
}

export interface UnifiedTasksPopoverProps {
  snapshot: UnifiedTasksSnapshot;
  locale: string;
  loading?: boolean;
  selectedSessionId?: string | null;
  isSubagentView?: boolean;
  parentSessionTitle?: string | null;
  hasCodexSession?: boolean;
  hasAcpSession?: boolean;
  hasSwarmBoards?: boolean;
  onReturnToParent?: () => void;
  onOpenPiSession: (sessionId: string) => void;
  onOpenCodexSubagent: (agentId?: string | null) => void;
  onOpenSwarm: (swarmId?: string | null) => void;
  onCreateSwarm: () => void;
  onRefresh?: () => void;
  onClose: () => void;
}

export function UnifiedTasksPopover({
  snapshot,
  locale,
  loading = false,
  selectedSessionId = null,
  isSubagentView = false,
  parentSessionTitle = null,
  hasCodexSession = false,
  hasAcpSession = false,
  hasSwarmBoards = false,
  onReturnToParent,
  onOpenPiSession,
  onOpenCodexSubagent,
  onOpenSwarm,
  onCreateSwarm,
  onRefresh,
  onClose,
}: UnifiedTasksPopoverProps) {
  const [showAllHistory, setShowAllHistory] = useState(false);

  const visibleHistory = useMemo(
    () => (showAllHistory ? snapshot.historyItems : snapshot.historyItems.slice(0, DEFAULT_HISTORY_LIMIT)),
    [showAllHistory, snapshot.historyItems],
  );

  const titleText = locale === "en" ? "Tasks & Collab" : locale === "zh-TW" ? "任務與協作" : "任务与协作";
  const createBtnText = locale === "en" ? "+ New Swarm" : locale === "zh-TW" ? "+ 發起並行協作" : "+ 发起并行协作";
  const activeHeading = locale === "en" ? "Active & Pending" : locale === "zh-TW" ? "進行中 / 待處理" : "进行中 / 待处理";
  const historyHeading = locale === "en" ? "Recent History" : locale === "zh-TW" ? "已完成歷史" : "已完成历史";
  const emptyTitle = locale === "en" ? "No active background tasks" : locale === "zh-TW" ? "目前無進行中或待處理任務" : "当前无进行中或待处理任务";
  const emptyHint = locale === "en"
    ? "Subtasks spawned in chat appear here, or launch a parallel swarm."
    : locale === "zh-TW"
      ? "對話中自動派生的子任務會出現在此處，也可點擊右上角發起並行協作。"
      : "对话中自动派生的子任务会出现在此处，也可点击右上角发起并行协作。";

  const handleOpenItem = (item: UnifiedTaskItem) => {
    if (item.kind === "pi_subagent" && item.sessionId) {
      onOpenPiSession(item.sessionId);
      onClose();
      return;
    }
    if (item.kind === "codex_subagent" || item.kind === "acp_subagent") {
      onOpenCodexSubagent(item.codexAgentId ?? null);
      return;
    }
    if ((item.kind === "swarm_board" || item.kind === "swarm_worker") && item.swarmId) {
      onOpenSwarm(item.swarmId);
    }
  };

  const renderTaskRow = (item: UnifiedTaskItem, compact = false) => {
    const isSelected = Boolean(selectedSessionId && item.sessionId === selectedSessionId);
    const relTime = formatRelativeTime(item.timestampMs, locale);
    const toneColor = statusToneColor(item.status);
    const kLabel = kindLabel(item.kind, locale);
    const sLabel = statusLabel(item.status, locale);
    return (
      <button
        key={item.id}
        type="button"
        data-unified-task-id={item.id}
        data-unified-task-kind={item.kind}
        data-unified-task-status={item.status}
        onClick={() => handleOpenItem(item)}
        className={`ag-unified-task-row${isSelected ? " is-selected" : ""}${item.status === "waiting_decision" ? " is-urgent" : ""}${compact ? " is-compact" : ""}`}
      >
        <span className="ag-unified-task-glyph">
          <StatusGlyph status={item.status} />
        </span>
        <span className="ag-unified-task-main">
          <span className="ag-unified-task-line1">
            <span className="ag-unified-task-kind">{kLabel}</span>
            <span className="ag-unified-task-title" title={item.title}>{item.title}</span>
            {item.archived && (
              <span className="ag-unified-task-chip">{locale === "en" ? "Archived" : "已归档"}</span>
            )}
            {item.canResume && (
              <span className="ag-unified-task-chip is-warn">{locale === "en" ? "Resumable" : "可续跑"}</span>
            )}
          </span>
          {!compact && (item.subtitle || item.recentAction) && (
            <span className="ag-unified-task-line2" title={item.recentAction || item.subtitle}>
              {item.subtitle}
              {item.recentAction ? ` · ${item.recentAction}` : ""}
            </span>
          )}
        </span>
        <span className="ag-unified-task-meta">
          <span className="ag-unified-task-status" style={{ color: toneColor }}>
            {sLabel}
          </span>
          {relTime && <span className="ag-unified-task-time">{relTime}</span>}
        </span>
        <svg className="ag-unified-task-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>
    );
  };

  return (
    <div
      role="dialog"
      aria-label={titleText}
      data-unified-tasks-popover="true"
      className="ag-unified-tasks-popover"
    >
      <div className="ag-topbar-popover-header">
        <div className="ag-topbar-popover-title">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color: snapshot.badgeCount > 0 ? "var(--accent)" : "var(--text-muted)", flexShrink: 0 }}>
            <rect x="4" y="6" width="16" height="12" rx="2.5" />
            <path d="M9 11h.01M15 11h.01M9.5 15h5M12 6V3M10 3h4" />
          </svg>
          <span>{titleText}</span>
          {snapshot.badgeCount > 0 && (
            <span className="ag-unified-tasks-count-pill" data-unified-tasks-badge-count={snapshot.badgeCount}>
              {snapshot.badgeCount}
            </span>
          )}
        </div>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className="ag-unified-tasks-launch-btn"
            data-swarm-action="launch-create"
            data-swarm-trigger="true"
            onClick={onCreateSwarm}
          >
            {createBtnText}
          </button>
          <button
            type="button"
            className="ag-topbar-popover-close"
            onClick={onClose}
            aria-label={locale === "en" ? "Close" : "关闭"}
            title={locale === "en" ? "Close" : "关闭"}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      {isSubagentView && onReturnToParent && (
        <button
          type="button"
          className="ag-unified-tasks-return-bar"
          data-unified-tasks-return="true"
          onClick={() => {
            onReturnToParent();
            onClose();
          }}
        >
          <span>← {locale === "en" ? "Return to main chat" : "返回主对话"}</span>
          {parentSessionTitle && <span className="ag-unified-tasks-return-title">{parentSessionTitle}</span>}
        </button>
      )}

      <div className="ag-unified-tasks-body">
        <div className="ag-unified-tasks-section" data-unified-tasks-section="active">
          <div className="ag-unified-tasks-section-head">
            <span>{`${activeHeading} (${snapshot.activeItems.length})`}</span>
            {onRefresh && (
              <button
                type="button"
                className="ag-unified-tasks-link-btn"
                onClick={onRefresh}
                disabled={loading}
              >
                {loading ? (locale === "en" ? "Syncing…" : "刷新中…") : (locale === "en" ? "Refresh" : "刷新")}
              </button>
            )}
          </div>
          {snapshot.activeItems.length === 0 ? (
            <div className="ag-unified-tasks-empty">
              <div className="ag-unified-tasks-empty-title">{emptyTitle}</div>
              <div className="ag-unified-tasks-empty-hint">{emptyHint}</div>
            </div>
          ) : (
            <div className="ag-unified-tasks-list">
              {snapshot.activeItems.map((item) => renderTaskRow(item, false))}
            </div>
          )}
        </div>

        {snapshot.historyItems.length > 0 && (
          <div className="ag-unified-tasks-section" data-unified-tasks-section="history">
            <div className="ag-unified-tasks-section-head">
              <span>
                {showAllHistory || snapshot.historyItems.length <= DEFAULT_HISTORY_LIMIT
                  ? `${historyHeading} (${snapshot.historyItems.length})`
                  : `${historyHeading}（${locale === "en" ? `Latest ${DEFAULT_HISTORY_LIMIT}` : `最近 ${DEFAULT_HISTORY_LIMIT} 条`} / ${snapshot.historyItems.length}）`}
              </span>
              {snapshot.historyItems.length > DEFAULT_HISTORY_LIMIT && (
                <button
                  type="button"
                  className="ag-unified-tasks-link-btn"
                  data-unified-tasks-toggle-history="true"
                  onClick={() => setShowAllHistory((v) => !v)}
                >
                  {showAllHistory
                    ? (locale === "en" ? "Collapse" : "收起")
                    : (locale === "en" ? "Show all" : "展开全部")}
                </button>
              )}
            </div>
            <div className="ag-unified-tasks-list">
              {visibleHistory.map((item) => renderTaskRow(item, true))}
            </div>
          </div>
        )}
      </div>

      {(hasSwarmBoards || hasCodexSession || hasAcpSession) && (
        <div className="ag-unified-tasks-footer">
          {hasSwarmBoards && (
            <button
              type="button"
              className="ag-unified-tasks-footer-btn"
              data-unified-tasks-open-swarm="true"
              onClick={() => onOpenSwarm(null)}
            >
              {locale === "en" ? "Open Swarm Board" : "打开协作看板"}
            </button>
          )}
          {(hasCodexSession || hasAcpSession) && (
            <button
              type="button"
              className="ag-unified-tasks-footer-btn"
              data-unified-tasks-open-codex="true"
              onClick={() => onOpenCodexSubagent(null)}
            >
              {hasAcpSession
                ? (locale === "en" ? "Antigravity Subagent Tree" : "Antigravity 子任务树")
                : (locale === "en" ? "Codex Subagent Tree" : "Codex 子任务树")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
