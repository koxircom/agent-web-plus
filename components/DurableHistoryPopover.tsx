"use client";

import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";

export interface DurablePopoverRunSummary {
  runId: string;
  sessionId: string;
  turnId: string | null;
  mode: "durable" | "standard";
  status: string;
  startedAt: number;
  updatedAt: number;
  completedAt?: number;
  stopReason?: string;
  cancelReason?: string;
  promptSummary?: string;
  checkpointRef?: string;
  restartChainCount: number;
  inFlightToolCount: number;
}

export interface DurablePopoverTaskNode {
  id: number;
  kind: string;
  sessionId: string | null;
  conversationId: number;
  status: string;
  phase?: string;
  abortRequested: boolean;
  blocked?: string;
  until?: number;
}

export interface DurablePopoverSnapshot {
  running: boolean;
  healthy: boolean;
  transport?: string;
  storage?: string;
  summary?: string;
  reason?: string;
  tasks: DurablePopoverTaskNode[];
  activeTasks: number;
  recentRuns: DurablePopoverRunSummary[];
  globalRecentRuns: DurablePopoverRunSummary[];
}

export interface DurableHistoryPopoverProps {
  sessionId: string | null;
  loading: boolean;
  reloading: boolean;
  actionBusyKey: string | null;
  feedback: string | null;
  data: DurablePopoverSnapshot | null;
  onRefresh: () => void;
  onReloadCapabilities: () => void;
  onRunAction: (
    action: "abort" | "resume" | "retry" | "dismiss",
    target: { sessionId?: string; runId?: string; taskId?: number },
  ) => void;
}

function formatRunStatusLabel(status: string, t: (k: string, vars?: Record<string, string | number>) => string): string {
  switch (status) {
    case "active":
    case "running":
      return t("chat.durableStatusRunning");
    case "pending":
    case "waiting":
    case "sleeping":
      return t("chat.durableStatusQueued");
    case "completed":
      return t("chat.durableStatusCompleted");
    case "interrupted":
      return t("chat.durableStatusInterrupted");
    case "resumed":
      return t("chat.durableStatusResumed");
    case "failed":
    case "circuit_open":
      return t("chat.durableStatusFailed");
    case "aborted":
    case "cancelled":
    case "dismissed":
      return t("chat.durableStatusCancelled");
    default:
      return status;
  }
}

function runStatusToneClass(status: string): string {
  if (status === "active" || status === "running") return " is-running";
  if (status === "completed" || status === "resumed") return " is-ok";
  if (status === "failed" || status === "interrupted" || status === "circuit_open") return " is-warn";
  return "";
}

function formatCompactTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "";
  }
}

export function DurableHistoryPopoverBody({
  sessionId,
  loading,
  reloading,
  actionBusyKey,
  feedback,
  data,
  onRefresh,
  onReloadCapabilities,
  onRunAction,
}: DurableHistoryPopoverProps) {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<"status" | "history">("status");
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const tasks = data?.tasks ?? [];
  const activeOrQueuedTasks = tasks.filter(
    (task) => !sessionId || task.sessionId === null || task.sessionId === sessionId,
  );
  const runs = (data?.recentRuns?.length ? data.recentRuns : data?.globalRecentRuns) ?? [];
  const showingGlobalFallback = Boolean(sessionId && data && data.recentRuns.length === 0 && data.globalRecentRuns.length > 0);

  return (
    <div className="chat-composer-durable-popover-inner" data-pi-durable-history-body="true">
      <div className="chat-composer-durable-tabs" role="tablist" aria-label={t("chat.durablePopoverTitle")}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "status"}
          data-pi-durable-tab="status"
          className={`chat-composer-durable-tab${activeTab === "status" ? " is-active" : ""}`}
          onClick={() => setActiveTab("status")}
        >
          {t("chat.durableTabStatus")}
          {activeOrQueuedTasks.length > 0 ? ` (${activeOrQueuedTasks.length})` : ""}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "history"}
          data-pi-durable-tab="history"
          className={`chat-composer-durable-tab${activeTab === "history" ? " is-active" : ""}`}
          onClick={() => setActiveTab("history")}
        >
          {t("chat.durableTabHistory")}
          {runs.length > 0 ? ` (${runs.length})` : ""}
        </button>
      </div>

      {activeTab === "status" ? (
        <div className="chat-composer-durable-section" data-pi-durable-panel="status">
          {!loading && data && (
            <div className="chat-composer-durable-popover-meta">
              {data.transport && data.storage && (
                <div>{data.transport} · {data.storage}</div>
              )}
              {data.summary && <div>{data.summary}</div>}
              {data.reason && !data.healthy && (
                <div className="is-warn">{data.reason}</div>
              )}
            </div>
          )}

          <div className="chat-composer-durable-queue-head">
            <span>{t("chat.durableQueueTitle")}</span>
            <span>{activeOrQueuedTasks.length}</span>
          </div>

          {activeOrQueuedTasks.length === 0 ? (
            <div className="chat-composer-durable-empty">{t("chat.durableQueueEmpty")}</div>
          ) : (
            <ul className="chat-composer-durable-list" data-pi-durable-queue-list="true">
              {activeOrQueuedTasks.slice(0, 8).map((task) => {
                const busy = actionBusyKey === `task:${task.id}`;
                return (
                  <li key={task.id} className="chat-composer-durable-row" data-pi-durable-task-id={task.id}>
                    <div className="chat-composer-durable-row-main">
                      <span className="chat-composer-durable-row-id">#{task.id}</span>
                      <span className={`chat-composer-durable-pill${runStatusToneClass(task.status)}`}>
                        {formatRunStatusLabel(task.status, t)}
                      </span>
                      {task.phase && <span className="chat-composer-durable-row-meta">{task.phase}</span>}
                      {task.blocked && <span className="chat-composer-durable-row-warn">{task.blocked}</span>}
                    </div>
                    <button
                      type="button"
                      className="chat-composer-durable-mini-btn is-danger"
                      disabled={busy || task.abortRequested}
                      data-pi-durable-abort-task={task.id}
                      onClick={() => onRunAction("abort", { taskId: task.id, sessionId: task.sessionId ?? sessionId ?? undefined })}
                    >
                      {busy ? "…" : t("chat.durableActionAbort")}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : (
        <div className="chat-composer-durable-section" data-pi-durable-panel="history">
          {showingGlobalFallback && (
            <div className="chat-composer-durable-row-meta">{t("chat.durableHistoryGlobalHint")}</div>
          )}
          {runs.length === 0 ? (
            <div className="chat-composer-durable-empty" data-pi-durable-history-empty="true">
              {t("chat.durableHistoryEmpty")}
            </div>
          ) : (
            <ul className="chat-composer-durable-list" data-pi-durable-history-list="true">
              {runs.map((run) => {
                const expanded = expandedRunId === run.runId;
                const isActive = run.status === "active";
                const isInterrupted = run.status === "interrupted" || run.status === "circuit_open";
                const isRetryable =
                  run.status === "failed" ||
                  run.status === "cancelled" ||
                  run.status === "aborted";
                const busy = Boolean(actionBusyKey && actionBusyKey.endsWith(`:${run.runId}`));

                return (
                  <li key={run.runId} className="chat-composer-durable-history-item" data-pi-durable-run-id={run.runId}>
                    <button
                      type="button"
                      className="chat-composer-durable-history-trigger"
                      aria-expanded={expanded}
                      onClick={() => setExpandedRunId((prev) => (prev === run.runId ? null : run.runId))}
                    >
                      <span className={`chat-composer-durable-pill${runStatusToneClass(run.status)}`}>
                        {formatRunStatusLabel(run.status, t)}
                      </span>
                      <span className="chat-composer-durable-history-summary">
                        {run.promptSummary || run.runId.slice(0, 12)}
                      </span>
                      <span className="chat-composer-durable-row-meta">{formatCompactTime(run.updatedAt)}</span>
                    </button>

                    {expanded && (
                      <div className="chat-composer-durable-history-details" data-pi-durable-run-details={run.runId}>
                        <div className="chat-composer-durable-row-meta">
                          {run.mode} · {t("chat.durableInFlightTools", { count: run.inFlightToolCount })} ·{" "}
                          {t("chat.durableRestartChain", { count: run.restartChainCount })}
                        </div>
                        {(run.stopReason || run.cancelReason) && (
                          <div className="chat-composer-durable-row-warn">
                            {run.cancelReason || run.stopReason}
                          </div>
                        )}
                        <div className="chat-composer-durable-history-actions">
                          {isActive && (
                            <button
                              type="button"
                              className="chat-composer-durable-mini-btn is-danger"
                              disabled={busy}
                              data-pi-durable-run-abort={run.runId}
                              onClick={() => onRunAction("abort", { sessionId: run.sessionId, runId: run.runId })}
                            >
                              {t("chat.durableActionAbort")}
                            </button>
                          )}
                          {isInterrupted && (
                            <>
                              <button
                                type="button"
                                className="chat-composer-durable-mini-btn is-primary"
                                disabled={busy}
                                data-pi-durable-run-resume={run.runId}
                                onClick={() => onRunAction("resume", { sessionId: run.sessionId, runId: run.runId })}
                              >
                                {t("chat.durableActionResume")}
                              </button>
                              <button
                                type="button"
                                className="chat-composer-durable-mini-btn"
                                disabled={busy}
                                data-pi-durable-run-dismiss={run.runId}
                                onClick={() => onRunAction("dismiss", { sessionId: run.sessionId, runId: run.runId })}
                              >
                                {t("chat.durableActionDismiss")}
                              </button>
                            </>
                          )}
                          {isRetryable && run.promptSummary && (
                            <button
                              type="button"
                              className="chat-composer-durable-mini-btn is-primary"
                              disabled={busy}
                              data-pi-durable-run-retry={run.runId}
                              onClick={() => onRunAction("retry", { sessionId: run.sessionId, runId: run.runId })}
                            >
                              {t("chat.durableActionRetry")}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {feedback && (
        <div className="chat-composer-durable-popover-feedback" data-pi-durable-feedback="true">
          {feedback}
        </div>
      )}

      <div className="chat-composer-durable-popover-actions">
        <button
          type="button"
          className="chat-composer-durable-reload-btn"
          data-pi-durable-refresh-btn="true"
          disabled={loading}
          onClick={onRefresh}
        >
          {loading ? t("chat.durableLoadingShort") : t("chat.durableRefresh")}
        </button>
        <button
          type="button"
          className="chat-composer-durable-reload-btn"
          data-pi-durable-reload-btn="true"
          disabled={reloading}
          onClick={onReloadCapabilities}
        >
          {reloading ? t("chat.durableReloading") : t("chat.durableReload")}
        </button>
      </div>
    </div>
  );
}

export default DurableHistoryPopoverBody;
