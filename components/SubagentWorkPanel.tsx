"use client";

import { useMemo } from "react";
import { SubagentStatusGlyph } from "./SubagentStatusGlyph";
import { reconcileSubagentStatus } from "@/lib/subagent-session-snapshot";
import { subagentStatusToIndicatorState } from "@/lib/subagent-status-indicator";
import type { SessionInfo, SubagentSessionStatus } from "@/lib/types";

export interface SubagentWorkPanelProps {
  subagents: SessionInfo[];
  runningSessionIds: ReadonlySet<string>;
  selectedSessionId?: string | null;
  onOpenSession?: (sessionId: string) => void;
  embedded?: boolean;
  locale?: string;
}

function statusColor(status: SubagentSessionStatus): string {
  if (status === "running" || status === "starting") return "var(--accent)";
  if (status === "completed") return "#16a34a";
  if (status === "failed") return "#dc2626";
  if (status === "aborted") return "#d97706";
  return "var(--text-dim)";
}

function statusLabel(status: SubagentSessionStatus, en: boolean): string {
  if (status === "running") return en ? "Running" : "运行中";
  if (status === "starting") return en ? "Starting" : "启动中";
  if (status === "queued") return en ? "Queued" : "排队中";
  if (status === "completed") return en ? "Completed" : "已完成";
  if (status === "failed") return en ? "Failed" : "失败";
  if (status === "aborted") return en ? "Interrupted" : "已中断";
  return en ? "Interrupted" : "已中断";
}

function isActiveStatus(status: SubagentSessionStatus): boolean {
  return status === "running" || status === "starting" || status === "queued";
}

function relativeTime(value: string, locale: string): string {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return "";
  const elapsedSeconds = Math.round((timestamp - Date.now()) / 1000);
  try {
    const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    if (Math.abs(elapsedSeconds) < 60) return formatter.format(elapsedSeconds, "second");
    const minutes = Math.round(elapsedSeconds / 60);
    if (Math.abs(minutes) < 60) return formatter.format(minutes, "minute");
    const hours = Math.round(minutes / 60);
    if (Math.abs(hours) < 24) return formatter.format(hours, "hour");
    return formatter.format(Math.round(hours / 24), "day");
  } catch {
    return "";
  }
}

export function SubagentWorkPanel({
  subagents,
  runningSessionIds,
  selectedSessionId = null,
  onOpenSession,
  embedded = false,
  locale = "zh-CN",
}: SubagentWorkPanelProps) {
  const en = locale.toLowerCase().startsWith("en");
  const resolved = useMemo(() => subagents.map((session) => {
    const relation = session.relation?.kind === "subagent" ? session.relation : null;
    if (!relation) return null;
    const running = runningSessionIds.has(session.id);
    const reported = relation.status ?? "completed";
    const status: SubagentSessionStatus = running
      ? "running"
      : (reported === "queued" || reported === "starting")
        ? reported
        : reconcileSubagentStatus(reported, null);
    return {
      session,
      status,
      title: (relation.description || session.name || session.firstMessage || session.id.slice(0, 12)).trim(),
      profile: relation.profile || (en ? "Subagent" : "子代理"),
    };
  }).filter((item): item is NonNullable<typeof item> => Boolean(item)), [en, runningSessionIds, subagents]);

  const sorted = useMemo(() => [...resolved].sort((a, b) => {
    const aActive = isActiveStatus(a.status);
    const bActive = isActiveStatus(b.status);
    if (aActive !== bActive) return aActive ? -1 : 1;
    return b.session.modified.localeCompare(a.session.modified);
  }), [resolved]);

  const activeCount = sorted.filter((item) => isActiveStatus(item.status)).length;
  const bodyStyle = embedded
    ? { display: "flex", flexDirection: "column" as const, width: "100%", height: "100%", minHeight: 0, background: "var(--bg)", color: "var(--text)" }
    : { display: "flex", flexDirection: "column" as const, width: "100%", height: "100%", minHeight: 0, background: "var(--bg-panel)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" };

  return (
    <div data-subagent-work-panel="true" style={bodyStyle}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "10px 12px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-panel)",
          flexShrink: 0,
        }}
      >
        <span
          style={{
            display: "grid",
            placeItems: "center",
            color: activeCount > 0 ? "var(--accent)" : "var(--text-muted)",
            flexShrink: 0,
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" />
          </svg>
        </span>
        <strong style={{ fontSize: 13, fontWeight: 600 }}>{en ? "Subagent Work" : "子代理工作"}</strong>
        <span style={{ fontSize: 11, color: "var(--text-dim)" }}>
          {activeCount > 0
            ? (en ? `${activeCount} active · ${sorted.length} total` : `${activeCount} 个进行中 · 共 ${sorted.length} 个`)
            : (en ? `${sorted.length} total` : `共 ${sorted.length} 个`)}
        </span>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "4px 0 12px" }}>
        <div
          data-subagent-work-hint="true"
          style={{ padding: "8px 12px 2px", fontSize: 11, lineHeight: 1.5, color: "var(--text-dim)" }}
        >
          {en ? "Select a subagent to open it as a normal chat." : "点击子代理后，以正常会话查看消息、执行摘要与输入框。"}
        </div>
        {sorted.length === 0 && (
          <div style={{ padding: "26px 16px", textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
            {en ? "No subagent sessions for this conversation." : "当前会话没有关联的子代理。"}
          </div>
        )}
        {sorted.map((item) => {
          const { session, status, title, profile } = item;
          const time = relativeTime(session.modified, locale);
          const isSelected = selectedSessionId === session.id;
          const label = `${title} · ${profile} · ${statusLabel(status, en)}${isSelected ? (en ? " · current chat" : " · 当前会话") : ""}`;
          return (
            <section
              key={session.id}
              data-subagent-work-card={session.id}
              data-subagent-status={status}
              data-subagent-selected={isSelected ? "true" : "false"}
              style={{
                margin: "8px 10px 0",
                border: `1px solid ${isSelected ? "color-mix(in srgb, var(--accent) 55%, var(--border))" : "var(--border)"}`,
                borderRadius: 10,
                background: "var(--bg-panel)",
                overflow: "hidden",
              }}
            >
              <button
                type="button"
                data-subagent-work-open="true"
                data-subagent-open-session="true"
                aria-label={en ? `Open ${label} as a normal chat` : `以正常会话查看 ${label}`}
                title={en ? "Open as a normal chat" : "以正常会话查看"}
                disabled={!onOpenSession}
                onClick={() => onOpenSession?.(session.id)}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "9px 10px",
                  background: isSelected ? "var(--bg-hover)" : "transparent",
                  border: "none",
                  color: "inherit",
                  textAlign: "left",
                  cursor: onOpenSession ? "pointer" : "default",
                  opacity: onOpenSession ? 1 : 0.7,
                }}
              >
                <span style={{ display: "grid", placeItems: "center", flexShrink: 0 }}>
                  <span className={`ag-live-work-btn is-${subagentStatusToIndicatorState(status)}`} style={{ height: 22, padding: "0 6px", gap: 4, cursor: "inherit" }}>
                    <SubagentStatusGlyph
                      state={subagentStatusToIndicatorState(status)}
                      variant="dot"
                      size={6}
                      decorative={false}
                      title={`${title} · ${statusLabel(status, en)}`}
                    />
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 8V4H8" />
                      <rect width="16" height="12" x="4" y="8" rx="2" />
                      <path d="M2 14h2" />
                      <path d="M20 14h2" />
                      <path d="M15 13v2" />
                      <path d="M9 13v2" />
                    </svg>
                  </span>
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: 12, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={title}>
                    {title}
                  </span>
                  <span style={{ display: "block", marginTop: 2, fontSize: 11, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {profile} · <span style={{ color: statusColor(status) }}>{statusLabel(status, en)}</span>{time ? ` · ${time}` : ""}
                  </span>
                </span>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    flexShrink: 0,
                    fontSize: 10.5,
                    color: isSelected ? "var(--accent)" : "var(--text-dim)",
                    whiteSpace: "nowrap",
                  }}
                >
                  {isSelected ? (en ? "Current" : "当前会话") : (en ? "Open chat" : "查看会话")}
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m9 6 6 6-6 6" />
                  </svg>
                </span>
              </button>
            </section>
          );
        })}
      </div>
    </div>
  );
}
