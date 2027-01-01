"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  invalidateSessionHandoffCache,
  readCachedSessionHandoffPreview,
  writeCachedSessionHandoffPreview,
} from "@/lib/modal-data-prefetch";
import { openStackedDialog } from "@/lib/stacked-dialog";
import styles from "./SessionHandoffModal.module.css";

export interface HandoffSourceMeta {
  handoffFromSessionId: string;
  handoffFromTitle: string;
  focus?: string;
}

interface HandoffPreviewSummary {
  sourceSessionId: string;
  sourceTitle: string;
  cwd: string;
  originalGoal: string;
  completedItems: string[];
  keyFilePaths: string[];
  pendingTodos: string[];
  latestConclusion: string;
  messageCount: number;
  model: { provider?: string; modelId?: string } | null;
}

export interface SessionHandoffCreatedResult {
  sessionId: string;
  title: string;
  handoffPrompt: string;
  sourceSessionId: string;
  handoffFromSessionId: string;
  handoffFromTitle: string;
  cwd: string;
  autoSend: boolean;
}

export interface SessionHandoffModalProps {
  open: boolean;
  sessionId: string | null;
  sessionTitle?: string;
  initialFocus?: string;
  onClose: () => void;
  onCreated: (result: SessionHandoffCreatedResult) => void;
}

const HANDOFF_SOURCE_STORAGE_PREFIX = "pi-web:handoff-source:";
export const HANDOFF_SOURCE_EVENT = "pi-web:handoff-source-updated";
export const HANDOFF_AUTOSEND_STORAGE_PREFIX = "pi-web:handoff-autosend:";

const handoffSourceMemory = new Map<string, HandoffSourceMeta>();
const MAX_HANDOFF_SOURCE_MEMORY = 128;

function setBoundedHandoffMemory(sessionId: string, meta: HandoffSourceMeta): void {
  if (handoffSourceMemory.has(sessionId)) handoffSourceMemory.delete(sessionId);
  handoffSourceMemory.set(sessionId, meta);
  while (handoffSourceMemory.size > MAX_HANDOFF_SOURCE_MEMORY) {
    const oldest = handoffSourceMemory.keys().next().value;
    if (oldest === undefined) break;
    handoffSourceMemory.delete(oldest);
  }
}

export function recordHandoffSourceMeta(sessionId: string, meta: HandoffSourceMeta): void {
  if (!sessionId || !meta.handoffFromSessionId) return;
  setBoundedHandoffMemory(sessionId, meta);
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(`${HANDOFF_SOURCE_STORAGE_PREFIX}${sessionId}`, JSON.stringify(meta));
    } catch {
      // Ignore private storage failures.
    }
    window.dispatchEvent(new CustomEvent(HANDOFF_SOURCE_EVENT, { detail: { sessionId, meta } }));
  }
}

export function readCachedHandoffSourceMeta(sessionId: string): HandoffSourceMeta | null {
  if (!sessionId) return null;
  const mem = handoffSourceMemory.get(sessionId);
  if (mem) return mem;
  if (typeof window !== "undefined") {
    try {
      const raw = window.sessionStorage.getItem(`${HANDOFF_SOURCE_STORAGE_PREFIX}${sessionId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<HandoffSourceMeta>;
        if (parsed && typeof parsed.handoffFromSessionId === "string" && parsed.handoffFromSessionId) {
          const normalized: HandoffSourceMeta = {
            handoffFromSessionId: parsed.handoffFromSessionId,
            handoffFromTitle: typeof parsed.handoffFromTitle === "string" && parsed.handoffFromTitle
              ? parsed.handoffFromTitle
              : parsed.handoffFromSessionId,
            ...(typeof parsed.focus === "string" ? { focus: parsed.focus } : {}),
          };
          setBoundedHandoffMemory(sessionId, normalized);
          return normalized;
        }
      }
    } catch {
      // Ignore parse/storage errors.
    }
  }
  return null;
}

export function SessionHandoffModal({
  open,
  sessionId,
  sessionTitle,
  initialFocus = "",
  onClose,
  onCreated,
}: SessionHandoffModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const focusInputRef = useRef<HTMLInputElement>(null);
  const [initialHandoffSeed] = useState(() =>
    sessionId ? readCachedSessionHandoffPreview<HandoffPreviewSummary>(sessionId, initialFocus) : null,
  );
  const [focus, setFocus] = useState(initialFocus);
  const [autoSend, setAutoSend] = useState(false);
  const [loading, setLoading] = useState(() => Boolean(open && sessionId && !initialHandoffSeed));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<HandoffPreviewSummary | null>(() => initialHandoffSeed?.preview ?? null);
  const [handoffPrompt, setHandoffPrompt] = useState(() => initialHandoffSeed?.handoffPrompt ?? "");
  // 用户在预览里删掉的噪声条目（以文本为键），仅影响交接包，不改源会话。
  const [removedCompleted, setRemovedCompleted] = useState<string[]>([]);
  const [removedTodos, setRemovedTodos] = useState<string[]>([]);
  const [removedFiles, setRemovedFiles] = useState<string[]>([]);

  const keptCompleted = (preview?.completedItems ?? []).filter((item) => !removedCompleted.includes(item));
  const keptTodos = (preview?.pendingTodos ?? []).filter((item) => !removedTodos.includes(item));
  const keptFiles = (preview?.keyFilePaths ?? []).filter((item) => !removedFiles.includes(item));

  useEffect(() => {
    if (!open) return;
    setFocus(initialFocus);
    setAutoSend(false);
    setError(null);
    setRemovedCompleted([]);
    setRemovedTodos([]);
    setRemovedFiles([]);
  }, [open, sessionId, initialFocus]);

  useEffect(() => {
    if (!open || !sessionId) return;
    const controller = new AbortController();
    const cached = readCachedSessionHandoffPreview<HandoffPreviewSummary>(sessionId, initialFocus);
    if (cached) {
      setPreview(cached.preview);
      setHandoffPrompt(cached.handoffPrompt);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);
    const qs = initialFocus.trim() ? `?focus=${encodeURIComponent(initialFocus.trim())}` : "";
    void fetch(`/api/sessions/${encodeURIComponent(sessionId)}/handoff${qs}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({})) as {
          ok?: boolean;
          error?: string;
          preview?: HandoffPreviewSummary;
          handoffPrompt?: string;
        };
        if (!res.ok || !data.ok || !data.preview) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        writeCachedSessionHandoffPreview(sessionId, initialFocus, {
          preview: data.preview,
          handoffPrompt: data.handoffPrompt || "",
        });
        if (!controller.signal.aborted) {
          setPreview(data.preview);
          setHandoffPrompt(data.handoffPrompt || "");
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "加载交接预览失败");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [open, sessionId, initialFocus]);

  useEffect(() => {
    if (!open) return;
    const cleanup = openStackedDialog(document, dialogRef.current, () => {
      if (!submitting) onClose();
    });
    requestAnimationFrame(() => focusInputRef.current?.focus({ preventScroll: true }));
    return cleanup;
  }, [open, submitting, onClose]);

  if (!open || !sessionId || typeof document === "undefined") return null;

  const handleSubmit = async () => {
    if (submitting || !sessionId) return;
    invalidateSessionHandoffCache(sessionId);
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/handoff`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          ...(focus.trim() ? { focus: focus.trim() } : {}),
          ...((removedCompleted.length || removedTodos.length || removedFiles.length)
            ? {
                overrides: {
                  ...(removedCompleted.length ? { completedItems: keptCompleted } : {}),
                  ...(removedTodos.length ? { pendingTodos: keptTodos } : {}),
                  ...(removedFiles.length ? { keyFilePaths: keptFiles } : {}),
                },
              }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({})) as {
        ok?: boolean;
        error?: string;
        sessionId?: string;
        title?: string;
        handoffPrompt?: string;
        sourceSessionId?: string;
        handoffFromSessionId?: string;
        handoffFromTitle?: string;
        cwd?: string;
      };
      if (!res.ok || !data.ok || !data.sessionId || !data.handoffPrompt) {
        throw new Error(data.error || `创建交接会话失败 (HTTP ${res.status})`);
      }

      const meta: HandoffSourceMeta = {
        handoffFromSessionId: data.handoffFromSessionId || sessionId,
        handoffFromTitle: data.handoffFromTitle || preview?.sourceTitle || sessionTitle || sessionId,
        ...(focus.trim() ? { focus: focus.trim() } : {}),
      };
      recordHandoffSourceMeta(data.sessionId, meta);
      if (autoSend) {
        try {
          window.sessionStorage.setItem(`${HANDOFF_AUTOSEND_STORAGE_PREFIX}${data.sessionId}`, "1");
        } catch {
          // Ignore storage unavailability.
        }
      }

      onCreated({
        sessionId: data.sessionId,
        title: data.title || `交接：${meta.handoffFromTitle}`,
        handoffPrompt: data.handoffPrompt,
        sourceSessionId: data.sourceSessionId || sessionId,
        handoffFromSessionId: meta.handoffFromSessionId,
        handoffFromTitle: meta.handoffFromTitle,
        cwd: data.cwd || preview?.cwd || "",
        autoSend,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建交接会话失败");
    } finally {
      setSubmitting(false);
    }
  };

  const displaySourceTitle = preview?.sourceTitle || sessionTitle || sessionId;

  return createPortal(
    <div
      className={styles.backdrop}
      onClick={() => {
        if (!submitting) onClose();
      }}
      data-handoff-modal="true"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="session-handoff-title"
        tabIndex={-1}
        className={styles.dialog}
        onClick={(e) => e.stopPropagation()}
      >
        <div className={styles.header}>
          <div className={styles.titleWrap}>
            <span className={styles.titleIcon} aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M15 3h6v6" />
                <path d="M10 14 21 3" />
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
              </svg>
            </span>
            <h2 id="session-handoff-title" className={styles.title}>交接新会话</h2>
            <span className={styles.sourceTag} title={displaySourceTitle}>
              来源：{displaySourceTitle}
            </span>
          </div>
          <button
            type="button"
            className={styles.closeBtn}
            onClick={() => {
              if (!submitting) onClose();
            }}
            aria-label="关闭"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className={styles.body}>
          <div>
            <label htmlFor="handoff-focus-input" className={styles.fieldLabel}>
              新聚焦方向（可选）
            </label>
            <input
              id="handoff-focus-input"
              ref={focusInputRef}
              type="text"
              className={styles.focusInput}
              value={focus}
              onChange={(e) => setFocus(e.target.value)}
              placeholder="例如：仅修复测试报错并验证移动端布局"
              disabled={submitting}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
            />
          </div>

          {error && (
            <div role="alert" className={styles.errorBox}>
              {error}
            </div>
          )}

          {loading ? (
            <div className={styles.loadingState}>正在提炼会话交接上下文…</div>
          ) : preview ? (
            <>
              <div className={styles.previewCard}>
                <div>
                  <div className={styles.sectionTitle}>原始目标</div>
                  <div className={styles.sectionText}>{preview.originalGoal}</div>
                </div>
                {keptCompleted.length > 0 && (
                  <div>
                    <div className={styles.sectionTitle}>
                      已完成 ({keptCompleted.length})
                      <span className={styles.hint}>可逐条删除不相关的记录</span>
                    </div>
                    <ul className={styles.bulletList}>
                      {keptCompleted.map((item, idx) => (
                        <li key={`${idx}-${item}`} className={styles.bulletItem}>
                          <span className={styles.bulletText}>{item}</span>
                          <button
                            type="button"
                            className={styles.removeBtn}
                            aria-label={`删除已完成条目：${item}`}
                            title="从交接包中移除"
                            disabled={submitting}
                            onClick={() => setRemovedCompleted((prev) => (prev.includes(item) ? prev : [...prev, item]))}
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {keptFiles.length > 0 && (
                  <div>
                    <div className={styles.sectionTitle}>关键文件 ({keptFiles.length})</div>
                    <div className={styles.chipList}>
                      {keptFiles.map((filePath) => (
                        <span key={filePath} className={styles.fileChip} title={filePath}>
                          {filePath}
                          <button
                            type="button"
                            className={styles.chipRemoveBtn}
                            aria-label={`删除关键文件：${filePath}`}
                            disabled={submitting}
                            onClick={() => setRemovedFiles((prev) => (prev.includes(filePath) ? prev : [...prev, filePath]))}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {keptTodos.length > 0 && (
                  <div>
                    <div className={styles.sectionTitle}>未完成待办 ({keptTodos.length})</div>
                    <ul className={styles.bulletList}>
                      {keptTodos.map((todo, idx) => (
                        <li key={`${idx}-${todo}`} className={styles.bulletItem}>
                          <span className={styles.bulletText}>{todo}</span>
                          <button
                            type="button"
                            className={styles.removeBtn}
                            aria-label={`删除待办条目：${todo}`}
                            title="从交接包中移除"
                            disabled={submitting}
                            onClick={() => setRemovedTodos((prev) => (prev.includes(todo) ? prev : [...prev, todo]))}
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {handoffPrompt && (
                <details className={styles.detailsBlock}>
                  <summary className={styles.detailsSummary}>查看完整交接提示词预览</summary>
                  <pre className={styles.promptPre}>{handoffPrompt}</pre>
                </details>
              )}
            </>
          ) : null}
        </div>

        <div className={styles.footer}>
          <label className={styles.checkboxLabel}>
            <input
              type="checkbox"
              checked={autoSend}
              onChange={(e) => setAutoSend(e.target.checked)}
              disabled={submitting}
            />
            <span>跳转后立即发送</span>
          </label>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.cancelBtn}
              onClick={onClose}
              disabled={submitting}
            >
              取消
            </button>
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={() => void handleSubmit()}
              disabled={submitting || loading}
              data-handoff-confirm="true"
            >
              {submitting ? "创建中…" : "创建并跳转新会话"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
