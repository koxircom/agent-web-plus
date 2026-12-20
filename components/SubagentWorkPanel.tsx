"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MarkdownBody } from "./MarkdownBody";
import { StatusIcon } from "./AgentSessionPanel";
import { reconcileSubagentStatus } from "@/lib/subagent-session-snapshot";
import type { SessionInfo, SubagentSessionStatus } from "@/lib/types";

export interface SubagentWorkPanelProps {
  subagents: SessionInfo[];
  runningSessionIds: ReadonlySet<string>;
  selectedSessionId?: string | null;
  onOpenSession?: (sessionId: string) => void;
  embedded?: boolean;
  locale?: string;
}

interface WorkMessage {
  role: "user" | "assistant" | "tool";
  text: string;
  tools?: string[];
}

interface SessionWorkDetail {
  loading: boolean;
  error: string | null;
  messages: WorkMessage[];
  updatedAt: number;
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

function textBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const record = block as { type?: unknown; text?: unknown };
      return record.type === "text" && typeof record.text === "string" ? record.text : "";
    })
    .filter(Boolean)
    .join("\n");
}

function extractWorkMessages(payload: unknown): WorkMessage[] {
  const context = (payload as { context?: { messages?: unknown } } | null)?.context;
  const rawMessages = Array.isArray(context?.messages) ? context.messages : [];
  const out: WorkMessage[] = [];
  for (const raw of rawMessages) {
    if (!raw || typeof raw !== "object") continue;
    const message = raw as { role?: unknown; content?: unknown };
    if (message.role === "user") {
      const text = textBlocks(message.content).trim();
      if (text) out.push({ role: "user", text: text.slice(0, 900) });
      continue;
    }
    if (message.role === "assistant") {
      const text = textBlocks(message.content).trim();
      const tools: string[] = [];
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          if (!block || typeof block !== "object") continue;
          const rec = block as { type?: unknown; name?: unknown };
          if (rec.type === "toolCall" && typeof rec.name === "string" && rec.name.trim()) tools.push(rec.name.trim());
        }
      }
      if (text || tools.length > 0) {
        out.push({ role: "assistant", text: text.slice(0, 1600), ...(tools.length ? { tools: [...new Set(tools)] } : {}) });
      }
      continue;
    }
    if (message.role === "toolResult" || message.role === "tool") {
      const text = textBlocks(message.content).trim();
      if (text) out.push({ role: "tool", text: text.slice(0, 240) });
    }
  }
  return out.slice(-12);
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
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [details, setDetails] = useState<Record<string, SessionWorkDetail>>({});
  const detailsRef = useRef(details);
  detailsRef.current = details;
  const abortRef = useRef<Map<string, AbortController>>(new Map());
  const autoExpandedRef = useRef(false);

  const resolved = useMemo(() => subagents.map((session) => {
    const relation = session.relation?.kind === "subagent" ? session.relation : null;
    const running = runningSessionIds.has(session.id);
    const reported = relation?.status ?? "completed";
    const status: SubagentSessionStatus = running
      ? "running"
      : (reported === "queued" || reported === "starting")
        ? reported
        : reconcileSubagentStatus(reported, null);
    return {
      session,
      relation,
      running,
      status,
      title: (relation?.description || session.name || session.firstMessage || session.id.slice(0, 12)).trim(),
      profile: relation?.profile || (en ? "Subagent" : "子代理"),
    };
  }), [en, runningSessionIds, subagents]);

  const sorted = useMemo(() => [...resolved].sort((a, b) => {
    const aActive = isActiveStatus(a.status);
    const bActive = isActiveStatus(b.status);
    if (aActive !== bActive) return aActive ? -1 : 1;
    return b.session.modified.localeCompare(a.session.modified);
  }), [resolved]);

  const loadDetail = useCallback(async (sessionId: string, silent = false) => {
    const previous = abortRef.current.get(sessionId);
    previous?.abort();
    const controller = new AbortController();
    abortRef.current.set(sessionId, controller);
    if (!silent) {
      setDetails((prev) => ({
        ...prev,
        [sessionId]: { loading: true, error: null, messages: prev[sessionId]?.messages ?? [], updatedAt: Date.now() },
      }));
    }
    try {
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(sessionId)}?tail=24&deferThinking=1&deferMedia=1&deferTools=1`,
        { cache: "no-store", signal: controller.signal },
      );
      if (!res.ok) throw new Error(res.status === 404 ? (en ? "Session not found" : "会话不存在") : (en ? "Failed to load work" : "读取工作情况失败"));
      const payload = await res.json();
      if (controller.signal.aborted) return;
      setDetails((prev) => ({
        ...prev,
        [sessionId]: { loading: false, error: null, messages: extractWorkMessages(payload), updatedAt: Date.now() },
      }));
    } catch (error) {
      if (controller.signal.aborted) return;
      setDetails((prev) => ({
        ...prev,
        [sessionId]: {
          loading: false,
          error: error instanceof Error ? error.message : (en ? "Failed to load work" : "读取工作情况失败"),
          messages: prev[sessionId]?.messages ?? [],
          updatedAt: Date.now(),
        },
      }));
    } finally {
      if (abortRef.current.get(sessionId) === controller) abortRef.current.delete(sessionId);
    }
  }, [en]);

  useEffect(() => {
    if (autoExpandedRef.current) return;
    const first = sorted.find((item) => isActiveStatus(item.status)) ?? sorted[0];
    if (!first) return;
    autoExpandedRef.current = true;
    setExpandedIds(new Set([first.session.id]));
    void loadDetail(first.session.id);
  }, [sorted, loadDetail]);

  useEffect(() => () => {
    for (const controller of abortRef.current.values()) controller.abort();
    abortRef.current.clear();
  }, []);

  const runningExpandedKey = useMemo(
    () => [...expandedIds].filter((id) => runningSessionIds.has(id)).sort().join(","),
    [expandedIds, runningSessionIds],
  );
  useEffect(() => {
    if (!runningExpandedKey) return;
    const ids = runningExpandedKey.split(",").filter(Boolean);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      for (const id of ids) void loadDetail(id, true);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [runningExpandedKey, loadDetail]);

  const toggleExpanded = useCallback((sessionId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(sessionId)) {
        next.delete(sessionId);
      } else {
        next.add(sessionId);
        if (!detailsRef.current[sessionId]) void loadDetail(sessionId);
      }
      return next;
    });
  }, [loadDetail]);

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
        {sorted.length === 0 && (
          <div style={{ padding: "26px 16px", textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
            {en ? "No subagent sessions for this view." : "当前没有子代理任务。"}
          </div>
        )}
        {sorted.map((item) => {
          const { session, status, title, profile } = item;
          const expanded = expandedIds.has(session.id);
          const detail = details[session.id];
          const time = relativeTime(session.modified, locale);
          const isSelected = selectedSessionId === session.id;
          return (
            <section
              key={session.id}
              data-subagent-work-card={session.id}
              data-subagent-status={status}
              data-subagent-expanded={expanded ? "true" : "false"}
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
                aria-expanded={expanded}
                data-subagent-work-toggle="true"
                onClick={() => toggleExpanded(session.id)}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "9px 10px",
                  background: expanded ? "var(--bg-hover)" : "transparent",
                  border: "none",
                  color: "inherit",
                  textAlign: "left",
                  cursor: "pointer",
                }}
              >
                <span style={{ display: "grid", placeItems: "center", color: statusColor(status), flexShrink: 0 }}>
                  <StatusIcon status={status} />
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: 12, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={title}>
                    {title}
                  </span>
                  <span style={{ display: "block", marginTop: 2, fontSize: 11, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {profile} · <span style={{ color: statusColor(status) }}>{statusLabel(status, en)}</span>{time ? ` · ${time}` : ""}
                  </span>
                </span>
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  style={{ color: "var(--text-dim)", transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.12s", flexShrink: 0 }}
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
              {expanded && (
                <div
                  data-subagent-work-detail="true"
                  style={{
                    borderTop: "1px solid var(--border)",
                    padding: "8px 10px 10px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 7,
                    maxHeight: 340,
                    overflowY: "auto",
                    background: "var(--bg)",
                  }}
                >
                  {detail?.error && (
                    <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: "#dc2626" }}>
                      <span>{detail.error}</span>
                      <button
                        type="button"
                        onClick={() => void loadDetail(session.id)}
                        style={{ padding: "2px 7px", borderRadius: 5, border: "1px solid var(--border)", background: "var(--bg-panel)", color: "var(--text)", fontSize: 11, cursor: "pointer" }}
                      >
                        {en ? "Retry" : "重试"}
                      </button>
                    </div>
                  )}
                  {detail?.loading && !detail.messages.length && (
                    <div style={{ color: "var(--text-dim)", fontSize: 11 }}>{en ? "Loading work details…" : "正在读取工作情况…"}</div>
                  )}
                  {!detail?.loading && !detail?.error && detail && detail.messages.length === 0 && (
                    <div style={{ color: "var(--text-dim)", fontSize: 11 }}>{en ? "No work entries yet." : "暂无工作记录。"}</div>
                  )}
                  {detail?.messages.map((message, index) => (
                    <div
                      key={`${session.id}:${index}`}
                      data-subagent-work-entry={message.role}
                      style={{
                        fontSize: 11.5,
                        lineHeight: 1.5,
                        padding: message.role === "user" ? "6px 8px" : message.role === "tool" ? "4px 8px" : "2px 0",
                        borderRadius: message.role === "user" ? 6 : 4,
                        borderLeft: message.role === "tool" ? "2px solid var(--accent)" : "none",
                        background: message.role === "user" || message.role === "tool" ? "var(--bg-panel)" : "transparent",
                        color: message.role === "tool" ? "var(--text-muted)" : "var(--text)",
                      }}
                    >
                      {message.role === "tool" ? (
                        <span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                          {message.text}
                        </span>
                      ) : message.role === "user" ? (
                        <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{message.text}</div>
                      ) : (
                        <>
                          {message.text && <MarkdownBody>{message.text}</MarkdownBody>}
                          {message.tools && message.tools.length > 0 && (
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: message.text ? 4 : 0 }}>
                              {message.tools.map((name) => (
                                <span
                                  key={name}
                                  style={{
                                    fontSize: 10,
                                    padding: "1px 5px",
                                    borderRadius: 4,
                                    background: "var(--bg-hover)",
                                    color: "var(--text-muted)",
                                    fontFamily: "var(--font-mono)",
                                  }}
                                >
                                  {name}
                                </span>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6, marginTop: 2 }}>
                    <button
                      type="button"
                      onClick={() => void loadDetail(session.id)}
                      style={{ padding: "3px 8px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-panel)", color: "var(--text-muted)", fontSize: 11, cursor: "pointer" }}
                    >
                      {en ? "Refresh" : "刷新"}
                    </button>
                    {onOpenSession && (
                      <button
                        type="button"
                        data-subagent-open-session="true"
                        onClick={() => onOpenSession(session.id)}
                        style={{ padding: "3px 8px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-panel)", color: "var(--accent)", fontSize: 11, cursor: "pointer" }}
                      >
                        {en ? "Open full chat" : "打开完整会话"}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
