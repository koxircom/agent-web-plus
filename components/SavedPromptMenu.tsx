"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { needsPromptRecovery, type PendingPromptSubmission } from "@/lib/prompt-submissions";
import { isBase64ImageWithinLimits } from "@/lib/image-attachments";
import { PendingDiscardButton } from "./PendingDiscardButton";

const buttonStyle: CSSProperties = {
  display: "inline-flex", alignItems: "center", justifyContent: "center",
  width: 28, height: 28, padding: 0, flexShrink: 0,
  border: 0, borderRadius: 8, background: "transparent", color: "var(--text-muted)", cursor: "pointer",
};

function SavedPrompt({ submission, currentSessionId, onConfirm, onDiscard }: {
  submission: PendingPromptSubmission;
  currentSessionId?: string;
  onConfirm: (submission: PendingPromptSubmission) => Promise<void>;
  onDiscard?: (submission: PendingPromptSubmission) => void;
}) {
  const { t } = useI18n();
  const [checking, setChecking] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const isCurrentSession = submission.sessionId === currentSessionId;
  return (
    <article data-pi-saved-prompt={submission.requestId} data-pi-saved-prompt-session-id={submission.sessionId} style={{ padding: "12px 0", borderTop: "1px solid var(--border)" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span>{submission.terminalObserved ? "已观察到终态，原文仍待核对" : submission.status === "staged" ? "已备份，尚未发送" : t(submission.status === "recalled" ? "chat.recalledTitle" : submission.status === "unconfirmed" ? "chat.pendingSaveFailedTitle" : "chat.pendingTitle")}</span>
        <span data-pi-saved-prompt-session={isCurrentSession ? "current" : "other"} title={submission.sessionId} style={{ minWidth: 0, overflowWrap: "anywhere", color: "var(--text-muted)" }}>
          {isCurrentSession ? "当前会话" : `其他会话 · ${submission.sessionId}`}
        </span>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <button type="button" disabled={checking} className="rounded-md border border-border px-2 py-1 text-text-muted hover:bg-bg-hover disabled:opacity-50"
            onClick={async () => {
              if (checking) return;
              setChecking(true);
              try { await onConfirm(submission); }
              finally { setChecking(false); }
            }}>
            {checking ? "正在核对…" : isCurrentSession
              ? submission.status === "staged" ? "恢复未发送消息" : t(submission.status === "recalled" ? (submission.recallRestored ? "chat.recalledConfirm" : "chat.recalledRestore") : "chat.pendingCheck")
              : "核对状态"}
          </button>
          {onDiscard && (
            <PendingDiscardButton
              variant="text"
              idleLabel="移除"
              confirmLabel="确认移除"
              ariaLabel="移除这条已保留消息"
              confirmAriaLabel="确认移除这条已保留消息"
              disabled={checking}
              onConfirm={() => onDiscard(submission)}
            />
          )}
        </div>
      </div>
      {!isCurrentSession && <p style={{ margin: "8px 0 0", color: "var(--text-muted)", overflowWrap: "anywhere" }}>这是其他会话的消息。核对不会重新发送；如确认未发送，请切回该会话后恢复。</p>}
      <details open={showOriginal} style={{ marginTop: 8 }} onToggle={(event) => setShowOriginal(event.currentTarget.open)}>
        <summary style={{ cursor: "pointer", color: "var(--text-muted)" }}>原文</summary>
        <div style={{ marginTop: 8, whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text" }}>{submission.message}</div>
        {!!submission.images?.length && <p>{t("chat.pendingImages", { count: submission.images.length })}</p>}
        {!!submission.composerRecovery?.files.length && <div style={{ marginTop: 8 }}>
          <p>文件记录（仅名称和状态，无法由此确认文件本体已保存）：</p>
          <ul>{submission.composerRecovery.files.map(file => <li key={file.id} style={{ overflowWrap: "anywhere" }}>{file.name} · {file.status}</li>)}</ul>
        </div>}
        {submission.composerRecoveryMemoryOnly && <p>部分附件资料仅在发送前的页面内存中，刷新后无法从此副本恢复。</p>}
        {showOriginal && submission.images?.map((image, index) => {
          if (!isBase64ImageWithinLimits(image)) return null;
          const extension = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" } as Record<string, string>)[image.mimeType.toLowerCase()] ?? "bin";
          return <a key={index} download={`保留图片-${index + 1}.${extension}`} href={`data:application/octet-stream;base64,${image.data}`} style={{ display: "inline-block", marginRight: 12 }}>下载图片 {index + 1}</a>;
        })}
      </details>
    </article>
  );
}

/** Receipts own delivery, not presentation. Backups never mount a chat alert or
 * replay a prompt. The original is available only after opening this menu. */
export function SavedPromptMenu({ submissions, currentSessionId, onConfirm, onDiscard }: {
  submissions: PendingPromptSubmission[];
  currentSessionId?: string;
  onConfirm: (submission: PendingPromptSubmission) => Promise<void>;
  onDiscard?: (submission: PendingPromptSubmission) => void;
}) {
  const rows = submissions.filter(needsPromptRecovery);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<{ left: number; bottom: number; maxHeight: number } | null>(null);
  const close = (returnFocus = false) => {
    setAnchor(null);
    if (returnFocus) triggerRef.current?.focus({ preventScroll: true });
  };
  const open = anchor !== null && rows.length > 0;
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!panelRef.current?.contains(event.target as Node) && !triggerRef.current?.contains(event.target as Node)) setAnchor(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setAnchor(null);
      triggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  useEffect(() => { if (!rows.length) setAnchor(null); }, [rows.length]);
  if (!rows.length) return null;
  return (
    <>
      <button ref={triggerRef} type="button" aria-label="已保留消息" title="已保留消息" aria-haspopup="dialog" aria-expanded={open}
        style={buttonStyle} onClick={() => {
          if (open) { close(true); return; }
          const rect = triggerRef.current!.getBoundingClientRect();
          const width = Math.min(420, window.innerWidth - 24);
          setAnchor({ left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)), bottom: window.innerHeight - rect.top + 8, maxHeight: Math.max(100, rect.top - 20) });
        }}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2" />
        </svg>
      </button>
      {open && createPortal(
        <div ref={panelRef} role="dialog" aria-label="已保留消息" onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); close(true); } }}
          style={{ position: "fixed", zIndex: 160, left: anchor.left, bottom: anchor.bottom, width: "min(420px, calc(100vw - 24px))", maxHeight: `min(60dvh, ${anchor.maxHeight}px)`, overflowY: "auto", overscrollBehavior: "contain", boxSizing: "border-box", padding: "10px 14px", border: "1px solid var(--border)", borderRadius: 13, background: "var(--bg-panel)", color: "var(--text)", boxShadow: "0 8px 24px rgba(0,0,0,0.18)", fontSize: 13 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingBottom: 8 }}>
            <span>已保留消息</span>
            <button ref={closeRef} type="button" aria-label="关闭已保留消息" style={buttonStyle} onClick={() => close(true)}>×</button>
          </div>
          {rows.map(row => <SavedPrompt key={`${row.sessionId}:${row.requestId}`} submission={row} currentSessionId={currentSessionId} onConfirm={onConfirm} onDiscard={onDiscard} />)}
        </div>, document.body,
      )}
    </>
  );
}
