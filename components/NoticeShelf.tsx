"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { NoticeItem } from "@/hooks/useAgentSession";
import { classifyNotice } from "@/lib/notice-classifier";
import { isInlineStatusBarNotice } from "@/lib/composer-status-bar";
import { noticeRecoveryHelp } from "@/lib/notice-recovery";
import { copyText } from "@/lib/clipboard";

const compactActionStyle: CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 6,
  padding: "3px 8px",
  background: "var(--bg)",
  color: "var(--text)",
  cursor: "pointer",
  font: "inherit",
  fontSize: 12,
  lineHeight: 1.4,
};

const iconButtonStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: 26,
  height: 26,
  flexShrink: 0,
  borderRadius: 6,
  border: "none",
  background: "transparent",
  color: "var(--text-dim, var(--text-muted))",
  cursor: "pointer",
  padding: 0,
};

function NoticeCopyButton({ message }: { message: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (status === "idle") return;
    const timer = window.setTimeout(() => setStatus("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);
  return (
    <button
      type="button"
      data-pi-native-notice-copy="true"
      data-pi-notice-copy="true"
      aria-label="复制内容"
      title={status === "copied" ? "已复制" : status === "failed" ? "复制失败" : "复制内容"}
      onClick={() => void copyText(message).then(() => setStatus("copied"), () => setStatus("failed"))}
      style={{
        ...iconButtonStyle,
        color: status === "copied" ? "#10b981" : status === "failed" ? "#ef4444" : iconButtonStyle.color,
      }}
    >
      {status === "copied" ? (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ) : (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      )}
    </button>
  );
}

function NoticeRecoveryActions({ notice, sessionId, onRefresh, onOpenConnectionSettings }: {
  notice: NoticeItem;
  sessionId?: string;
  onRefresh?: () => void;
  onOpenConnectionSettings?: () => void;
}) {
  const [copyStatus, setCopyStatus] = useState("");
  const [copyFallback, setCopyFallback] = useState("");
  const copyProblem = async () => {
    // Excludes URL credentials, private query parameters and the chat transcript.
    const link = sessionId ? `${window.location.origin}/?session=${encodeURIComponent(sessionId)}` : "尚未创建会话";
    const text = `会话：${link}\n提示：${notice.message}\n处理方式：${noticeRecoveryHelp(notice.recovery)}`;
    try {
      await copyText(text);
      setCopyStatus("已复制，请先检查并删除私人内容后再分享");
      setCopyFallback("");
    } catch {
      setCopyStatus("浏览器未允许复制，请长按或选中下方内容手动复制");
      setCopyFallback(text);
    }
  };
  const hasQuickAction =
    (notice.recovery === "connection" && Boolean(onOpenConnectionSettings))
    || (notice.recovery === "session" && Boolean(onRefresh));

  return (
    <div style={{ marginTop: 6, whiteSpace: "normal" }}>
      {hasQuickAction && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 4 }}>
          {notice.recovery === "connection" && onOpenConnectionSettings && (
            <button type="button" style={compactActionStyle} onClick={onOpenConnectionSettings}>打开连接设置</button>
          )}
          {notice.recovery === "session" && onRefresh && (
            <button type="button" style={compactActionStyle} onClick={onRefresh}>刷新会话状态</button>
          )}
        </div>
      )}
      <details>
        <summary style={{ cursor: "pointer", color: "var(--text-dim, var(--text-muted))", fontSize: 12, userSelect: "none" }}>
          查看处理方式
        </summary>
        <p style={{ margin: "6px 0", fontSize: 12, lineHeight: 1.45, whiteSpace: "pre-line", color: "var(--text-muted)" }}>
          {noticeRecoveryHelp(notice.recovery)}
        </p>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <button type="button" style={compactActionStyle} onClick={() => void copyProblem()}>复制问题信息</button>
          <a href="https://github.com/koxircom/agent-web-plus/issues" target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)", fontSize: 12 }}>
            打开问题反馈
          </a>
        </div>
        {copyStatus && <div role="status" style={{ marginTop: 6, fontSize: 12 }}>{copyStatus}</div>}
        {copyFallback && (
          <textarea
            aria-label="待手动复制的问题信息"
            readOnly
            value={copyFallback}
            onFocus={event => event.currentTarget.select()}
            style={{ width: "100%", minHeight: 80, marginTop: 6, fontSize: 12, background: "var(--bg)", color: "var(--text)" }}
          />
        )}
      </details>
    </div>
  );
}

const NOTICE_MAX_HEIGHT_PX = 220;
const NOTICE_TEXT_MAX_HEIGHT_PX = NOTICE_MAX_HEIGHT_PX - 18;

export function NoticeShelf({ notices, floating = false, onPauseChange, onDismiss, onRefresh, onOpenConnectionSettings, sessionId, inlineStatusBarHandled = false }: {
  notices: NoticeItem[];
  floating?: boolean;
  onPauseChange?: (id: string | null) => void;
  onDismiss: (id: string) => void;
  onRefresh?: () => void;
  onOpenConnectionSettings?: () => void;
  sessionId?: string;
  inlineStatusBarHandled?: boolean;
}) {
  const loggedInternalIdsRef = useRef<Set<string>>(new Set());
  const classifiedNotices = notices.map((notice) => ({
    notice,
    classification: classifyNotice(notice),
  }));
  const suppressedNotices = classifiedNotices.filter((entry) => entry.classification.suppressShelf);
  const visibleNotices = classifiedNotices.filter((entry) => (
    !entry.classification.suppressShelf
    && (!inlineStatusBarHandled || !isInlineStatusBarNotice(entry.notice, entry.classification))
  ));

  useEffect(() => {
    if (suppressedNotices.length === 0) return;
    for (const { notice, classification } of suppressedNotices) {
      if (loggedInternalIdsRef.current.has(notice.id)) continue;
      loggedInternalIdsRef.current.add(notice.id);
      if (loggedInternalIdsRef.current.size > 200) {
        const oldest = loggedInternalIdsRef.current.values().next().value;
        if (oldest) loggedInternalIdsRef.current.delete(oldest);
      }
      console.debug(`[NoticeShelf:${classification.reason}]`, notice.message);
    }
  }, [suppressedNotices]);

  if (visibleNotices.length === 0) return null;
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-end",
        marginBottom: floating ? 0 : 8,
      }}
    >
      {visibleNotices.map(({ notice, classification }, index) => {
        const color = classification.effectiveType === "error"
          ? "#ef4444"
          : classification.effectiveType === "warning"
            ? "#d97706"
            : classification.effectiveType === "success"
              ? "#10b981"
              : "var(--accent)";
        const showRecovery = !classification.suppressRecoveryWall && Boolean(notice.recovery || classification.effectiveType === "error");
        return (
          <div
            key={notice.id}
            className="notice-shelf-item"
            data-pi-native-notice="true"
            data-pi-notice-tier={classification.tier}
            onMouseEnter={() => onPauseChange?.(notice.id)}
            onMouseLeave={(event) => {
              if (!event.currentTarget.contains(document.activeElement)) onPauseChange?.(null);
            }}
            onFocus={() => onPauseChange?.(notice.id)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null) && !event.currentTarget.matches(":hover")) onPauseChange?.(null);
            }}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
              minHeight: 40,
              height: "auto",
              maxHeight: NOTICE_MAX_HEIGHT_PX,
              pointerEvents: "auto",
              marginBottom: index === visibleNotices.length - 1 ? 0 : 6,
              overflow: "hidden",
              borderRadius: 11,
              border: `1px solid color-mix(in srgb, ${color} 28%, var(--border))`,
              background: "var(--bg)",
              color: "var(--text)",
              width: "fit-content",
              maxWidth: "min(100%, 480px)",
              boxShadow: floating
                ? "0 2px 6px rgba(0,0,0,0.12), 0 8px 22px -12px rgba(0,0,0,0.35)"
                : "0 1px 3px rgba(0,0,0,0.08)",
              fontSize: 13,
              lineHeight: 1.45,
              transformOrigin: "top right",
              animation: notice.exiting
                ? "notice-shelf-out 0.18s ease-in forwards"
                : "notice-shelf-in 0.18s ease-out backwards",
              padding: "8px 10px 8px 12px",
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: color,
                flexShrink: 0,
                marginTop: 6,
              }}
            />
            <div
              tabIndex={0}
              style={{
                flex: "1 1 auto",
                minWidth: 0,
                maxWidth: "100%",
                maxHeight: NOTICE_TEXT_MAX_HEIGHT_PX,
                overflowY: "auto",
                scrollbarWidth: "thin",
                whiteSpace: "pre-line",
                wordBreak: "break-word",
              }}
            >
              <div style={{ whiteSpace: "pre-line" }}>
                <span>{notice.message}</span>
                {(notice.count ?? 1) > 1 && (
                  <span
                    data-pi-notice-count={String(notice.count)}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      marginLeft: 6,
                      padding: "0 5px",
                      borderRadius: 999,
                      background: "color-mix(in srgb, var(--text) 10%, transparent)",
                      color: "var(--text-dim, var(--text-muted))",
                      fontSize: 11,
                      lineHeight: "16px",
                      verticalAlign: "middle",
                    }}
                  >
                    ×{notice.count}
                  </span>
                )}
              </div>
              {showRecovery && (
                <NoticeRecoveryActions
                  notice={notice}
                  sessionId={sessionId}
                  onRefresh={onRefresh}
                  onOpenConnectionSettings={onOpenConnectionSettings}
                />
              )}
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 2, flexShrink: 0, marginTop: -2 }}>
              <NoticeCopyButton message={notice.message} />
              <button
                type="button"
                aria-label="关闭提示"
                title="关闭提示"
                onClick={() => onDismiss(notice.id)}
                style={iconButtonStyle}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
