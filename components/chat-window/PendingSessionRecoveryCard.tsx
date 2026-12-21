"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatRelativeTime } from "@/lib/i18n/format";
import { isBase64ImageWithinLimits } from "@/lib/image-attachments";
import {
  getPendingPromptSubmissions,
  getServerPendingPromptSubmissions,
  subscribePendingPromptSubmissions,
  waitForPromptSubmissionRestore,
  type PendingPromptSubmission,
} from "@/lib/prompt-submissions";
import type { SessionInfo } from "@/lib/types";
import { PendingDiscardButton } from "../PendingDiscardButton";

function copyTextFallback(text: string): boolean {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => {});
    return true;
  }
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  textarea.remove();
  return copied;
}

export function PendingSessionRecoveryCard({
  session,
  error,
  isSubmitting = false,
  onCheckSubmission,
  onDiscardSession,
  onReturnToNewSession,
  onRetry,
}: {
  session: SessionInfo;
  error: string;
  isSubmitting?: boolean;
  onCheckSubmission: (row: PendingPromptSubmission) => Promise<void>;
  onDiscardSession: () => void;
  onReturnToNewSession?: () => void;
  onRetry: () => void;
}) {
  const { locale } = useI18n();
  const allPending = useSyncExternalStore(
    subscribePendingPromptSubmissions,
    getPendingPromptSubmissions,
    getServerPendingPromptSubmissions,
  );
  const items = useMemo(
    () => allPending
      .filter((row) => row.sessionId === session.id)
      .sort((a, b) => a.createdAt - b.createdAt),
    [allPending, session.id],
  );
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [restoreSettled, setRestoreSettled] = useState(false);
  const autoReturnRef = useRef(false);

  useEffect(() => {
    let active = true;
    void waitForPromptSubmissionRestore().then(() => {
      if (active) setRestoreSettled(true);
    });
    return () => { active = false; };
  }, []);

  const isOrphanedNotFound = Boolean(
    error === "Session not found"
    && session.submissionPending
    && !session.path
    && items.length === 0
    && !isSubmitting,
  );

  useEffect(() => {
    if (!restoreSettled || !isOrphanedNotFound || !onReturnToNewSession || autoReturnRef.current) return;
    autoReturnRef.current = true;
    onReturnToNewSession();
  }, [isOrphanedNotFound, onReturnToNewSession, restoreSettled]);

  const badgeLabel = error === "Session not found"
    ? (items.length === 0 ? "会话未生成" : "未生成服务端会话")
    : "会话暂未就绪";
  const createdLabel = session.modified ? formatRelativeTime(session.modified, locale) : "";

  if (error === "Session deleted") return null;

  const handleCopy = (key: string, text: string) => {
    if (!copyTextFallback(text)) return;
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
    }, 1800);
  };

  return (
    <div
      key="pending-session-recovery-center"
      data-pi-pending-session-recovery="true"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col items-center overflow-y-auto p-5"
    >
      <div
        style={{
          width: "min(520px, 100%)",
          margin: "auto 0",
          flexShrink: 0,
          border: "1px solid var(--ow-border-strong, var(--border))",
          borderRadius: 16,
          background: "var(--ow-card-bg, var(--bg-panel))",
          padding: "16px 18px",
          display: "flex",
          flexDirection: "column",
          gap: 12,
          color: "var(--text)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span style={{ fontSize: 14, fontWeight: 600 }}>待核实的提交</span>
            <span
              style={{
                fontSize: 11,
                padding: "2px 8px",
                borderRadius: 999,
                border: "1px solid var(--ow-border-strong, var(--border))",
                background: "var(--ow-card-subtle, var(--bg))",
                color: "var(--text-muted)",
              }}
            >
              {badgeLabel}
            </span>
          </div>
          {createdLabel && (
            <span style={{ fontSize: 11, color: "var(--text-dim)" }}>{createdLabel}</span>
          )}
        </div>

        {items.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {items.map((row) => {
              const rowChecking = checkingId === row.requestId;
              const isCopied = copiedKey === row.requestId;
              return (
                <div
                  key={row.requestId}
                  data-pi-pending-recovery-item={row.requestId}
                  style={{
                    border: "1px solid var(--ow-border-strong, var(--border))",
                    borderRadius: 8,
                    padding: "10px 12px",
                    background: "var(--ow-card-subtle, var(--bg))",
                  }}
                >
                  <details open={items.length === 1}>
                    <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-muted)", userSelect: "none" }}>
                      已保留原文
                    </summary>
                    <div
                      style={{
                        marginTop: 8,
                        maxHeight: 180,
                        overflowY: "auto",
                        whiteSpace: "pre-wrap",
                        overflowWrap: "anywhere",
                        fontSize: 13,
                        lineHeight: 1.5,
                        userSelect: "text",
                      }}
                    >
                      {row.message}
                    </div>
                    {!!row.images?.length && (
                      <div style={{ marginTop: 8, display: "flex", gap: 10, flexWrap: "wrap", fontSize: 12 }}>
                        {row.images.map((image, index) => {
                          if (!isBase64ImageWithinLimits(image)) return null;
                          const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" } as Record<string, string>)[image.mimeType.toLowerCase()] ?? "bin";
                          return (
                            <a
                              key={index}
                              download={`保留图片-${index + 1}.${ext}`}
                              href={`data:application/octet-stream;base64,${image.data}`}
                              style={{ color: "var(--accent)", textDecoration: "underline" }}
                            >
                              下载图片 {index + 1}
                            </a>
                          );
                        })}
                      </div>
                    )}
                  </details>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
                    <button
                      type="button"
                      onClick={() => handleCopy(row.requestId, row.message)}
                      style={{
                        padding: "4px 10px",
                        borderRadius: 6,
                        border: "1px solid var(--ow-border-strong, var(--border))",
                        background: "var(--ow-card-subtle, transparent)",
                        color: "var(--text-muted)",
                        fontSize: 12,
                        cursor: "pointer",
                      }}
                    >
                      {isCopied ? "已复制" : "复制原文"}
                    </button>
                    <button
                      type="button"
                      disabled={rowChecking}
                      onClick={async () => {
                        if (rowChecking) return;
                        setCheckingId(row.requestId);
                        try {
                          await onCheckSubmission(row);
                        } finally {
                          setCheckingId((cur) => (cur === row.requestId ? null : cur));
                        }
                      }}
                      style={{
                        padding: "4px 10px",
                        borderRadius: 6,
                        border: "1px solid var(--ow-border-strong, var(--border))",
                        background: "var(--ow-card-subtle, transparent)",
                        color: "var(--text-muted)",
                        fontSize: 12,
                        cursor: rowChecking ? "default" : "pointer",
                        opacity: rowChecking ? 0.55 : 1,
                      }}
                    >
                      {rowChecking ? "核对中…" : "核对状态"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : session.firstMessage ? (
          <div
            style={{
              border: "1px solid var(--ow-border-strong, var(--border))",
              borderRadius: 8,
              padding: "10px 12px",
              background: "var(--ow-card-subtle, var(--bg))",
              fontSize: 13,
              lineHeight: 1.5,
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              userSelect: "text",
            }}
          >
            {session.firstMessage}
          </div>
        ) : null}

        <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={error === "Session not found" && items.length === 0 ? (onReturnToNewSession ?? onDiscardSession) : onRetry}
            style={{
              minHeight: 28,
              padding: "4px 11px",
              borderRadius: 6,
              border: "1px solid var(--ow-border-strong, var(--border))",
              background: "var(--ow-hover, var(--bg-hover))",
              color: "var(--text)",
              fontSize: 12,
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            {error === "Session not found" && items.length === 0 ? "回到新会话" : "重试加载"}
          </button>
          <PendingDiscardButton
            variant="text"
            idleLabel="移除记录"
            confirmLabel="确认移除"
            ariaLabel="移除这条待核实的提交记录"
            confirmAriaLabel="确认移除这条待核实的提交记录"
            onConfirm={onDiscardSession}
          />
        </div>
      </div>
    </div>
  );
}
