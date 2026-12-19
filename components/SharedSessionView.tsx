"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { I18nProvider } from "@/hooks/useI18n";
import { useTheme } from "@/hooks/useTheme";
import { copyText } from "@/lib/clipboard";
import type { SharedSessionSnapshot, SharedSessionSummary, ShareExpiryOption } from "@/lib/session-share-store";
import { openStackedDialog } from "@/lib/stacked-dialog";
import { CodeBlock } from "./CodeBlock";
import { MarkdownRenderer } from "./MarkdownRenderer";
import styles from "./SharedSessionView.module.css";

function formatTimestamp(input: string | number | undefined): string {
  if (!input) return "";
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return String(input);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatExpiryLabel(expiresIn: ShareExpiryOption, expiresAt: string | null): string {
  if (expiresIn === "never" || !expiresAt) return "长期有效";
  return `有效期至 ${formatTimestamp(expiresAt)}`;
}

type SharedRenderItem =
  | { kind: "message"; msg: SharedSessionSnapshot["messages"][number] }
  | { kind: "processGroup"; id: string; steps: SharedSessionSnapshot["messages"]; toolCount: number };

function groupSharedMessages(messages: SharedSessionSnapshot["messages"]): SharedRenderItem[] {
  const items: SharedRenderItem[] = [];
  let processBuffer: SharedSessionSnapshot["messages"] = [];

  const flushProcess = () => {
    if (processBuffer.length === 0) return;
    if (processBuffer.length === 1) {
      items.push({ kind: "message", msg: processBuffer[0] });
    } else {
      const toolCount = processBuffer.reduce((sum, step) => sum + (step.toolCalls?.length ?? 0), 0);
      items.push({
        kind: "processGroup",
        id: `proc:${processBuffer[0].id}`,
        steps: processBuffer,
        toolCount,
      });
    }
    processBuffer = [];
  };

  for (const msg of messages) {
    const isSilentProcessAssistant = msg.role === "assistant" && !msg.text.trim() && (Boolean(msg.thinking) || Boolean(msg.toolCalls?.length));
    if (isSilentProcessAssistant) {
      processBuffer.push(msg);
      continue;
    }
    flushProcess();
    items.push({ kind: "message", msg });
  }
  flushProcess();
  return items;
}

function SharedSessionInner({ snapshot }: { snapshot: SharedSessionSnapshot }) {
  const { isDark, setThemePreference } = useTheme();
  const [copiedLink, setCopiedLink] = useState(false);

  const handleCopyCurrentLink = async () => {
    try {
      await copyText(window.location.href);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Ignore copy rejection.
    }
  };

  const renderFence = useCallback((lang: string, code: string, isStreaming?: boolean) => (
    <CodeBlock code={code} lang={lang} isStreaming={isStreaming} />
  ), []);

  return (
    <div className={styles.page} data-shared-session-view="true">
      <header className={styles.topbar}>
        <div className={styles.topbarInner}>
          <div className={styles.brandGroup}>
            <span className={styles.brandMark} aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3a9 9 0 1 0 9 9" />
                <path d="M15 3h6v6" />
                <path d="M10 14 21 3" />
              </svg>
            </span>
            <div className={styles.titleMeta}>
              <h1 className={styles.title}>{snapshot.title}</h1>
              <div className={styles.badges}>
                <span className={styles.badge} data-share-readonly-badge="true">
                  只读快照 · {formatTimestamp(snapshot.createdAt)}
                </span>
                <span
                  className={`${styles.badge} ${styles.badgeSanitized}`}
                  data-share-sanitized-badge="true"
                  title={snapshot.redactedCount > 0 ? `已清洗 ${snapshot.redactedCount} 处潜在敏感凭据` : "已完成敏感字段脱敏检查"}
                >
                  已脱敏{snapshot.redactedCount > 0 ? ` (${snapshot.redactedCount})` : ""}
                </span>
                <span className={styles.badge}>
                  {formatExpiryLabel(snapshot.expiresIn, snapshot.expiresAt)}
                </span>
                {snapshot.model?.modelId && (
                  <span className={styles.badge}>
                    {snapshot.model.modelId}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className={styles.topbarActions}>
            <button
              type="button"
              className={styles.actionBtn}
              onClick={(e) => setThemePreference(isDark ? "light" : "dark", { x: e.clientX, y: e.clientY })}
              aria-label={isDark ? "切换到浅色主题" : "切换到深色主题"}
            >
              {isDark ? "浅色" : "深色"}
            </button>
            <button
              type="button"
              className={styles.actionBtn}
              onClick={() => void handleCopyCurrentLink()}
            >
              {copiedLink ? "已复制链接" : "复制链接"}
            </button>
          </div>
        </div>
      </header>

      <main className={styles.main}>
        {snapshot.messages.length === 0 ? (
          <div className={`${styles.messageCard} ${styles.assistantCard}`}>
            此快照暂无可展示的对话消息。
          </div>
        ) : (
          groupSharedMessages(snapshot.messages).map((item) => {
            if (item.kind === "processGroup") {
              return (
                <details key={item.id} className={styles.processGroup}>
                  <summary className={styles.processGroupSummary}>
                    <span>
                      执行过程 · {item.steps.length} 步
                      {item.toolCount > 0 ? ` · 工具调用摘要（${item.toolCount} 项）` : ""}
                    </span>
                    <span style={{ fontSize: 11, color: "var(--text-dim)" }}>展开查看</span>
                  </summary>
                  <div className={styles.processStepsList}>
                    {item.steps.map((step, idx) => (
                      <div key={step.id} className={styles.processStepBlock}>
                        <div className={styles.messageHeader} style={{ marginBottom: 2 }}>
                          <span className={styles.roleTag}>步骤 {idx + 1}{step.model ? ` · ${step.model}` : ""}</span>
                          {step.timestamp ? <span>{formatTimestamp(step.timestamp)}</span> : null}
                        </div>
                        {step.thinking && (
                          <details className={styles.collapsible} style={{ marginBottom: 4 }}>
                            <summary className={styles.collapsibleSummary}>思考过程</summary>
                            <div className={styles.collapsibleBody}>{step.thinking}</div>
                          </details>
                        )}
                        {step.toolCalls && step.toolCalls.length > 0 && (
                          <details className={styles.collapsible} style={{ marginBottom: 0 }}>
                            <summary className={styles.collapsibleSummary}>工具调用摘要（{step.toolCalls.length} 项）</summary>
                            <div className={styles.toolList}>
                              {step.toolCalls.map((tc) => (
                                <div key={tc.id} className={styles.toolItem}>
                                  <div className={styles.toolHeader}>
                                    <span>{tc.name}</span>
                                    {tc.isError && <span className={styles.toolError}>失败</span>}
                                  </div>
                                  {tc.inputSummary && <pre className={styles.toolPre}>{tc.inputSummary}</pre>}
                                  {tc.outputSummary && <pre className={styles.toolPre}>{tc.outputSummary}</pre>}
                                </div>
                              ))}
                            </div>
                          </details>
                        )}
                      </div>
                    ))}
                  </div>
                </details>
              );
            }
            const msg = item.msg;
            if (msg.role === "user") {
              return (
                <article key={msg.id} className={`${styles.messageCard} ${styles.userCard}`}>
                  <div className={styles.messageHeader}>
                    <span className={styles.roleTag}>用户</span>
                    {msg.timestamp ? <span>{formatTimestamp(msg.timestamp)}</span> : null}
                  </div>
                  <div className={styles.prose}>
                    <MarkdownRenderer renderFence={renderFence} sessionId={null}>
                      {msg.text}
                    </MarkdownRenderer>
                  </div>
                </article>
              );
            }

            if (msg.role === "bashExecution" && msg.bash) {
              return (
                <article key={msg.id} className={`${styles.messageCard} ${styles.bashCard}`}>
                  <div className={styles.messageHeader}>
                    <span className={styles.roleTag}>命令执行</span>
                    {typeof msg.bash.exitCode === "number" ? <span>退出码 {msg.bash.exitCode}</span> : null}
                  </div>
                  <pre className={styles.toolPre}>$ {msg.bash.command}</pre>
                  {msg.bash.output && (
                    <details className={styles.collapsible} style={{ marginTop: 8, marginBottom: 0 }}>
                      <summary className={styles.collapsibleSummary}>查看输出</summary>
                      <pre className={styles.toolPre}>{msg.bash.output}</pre>
                    </details>
                  )}
                </article>
              );
            }

            return (
              <article key={msg.id} className={`${styles.messageCard} ${styles.assistantCard}`}>
                <div className={styles.messageHeader}>
                  <span className={styles.roleTag}>助手{msg.model ? ` · ${msg.model}` : ""}</span>
                  {msg.timestamp ? <span>{formatTimestamp(msg.timestamp)}</span> : null}
                </div>

                {msg.thinking && (
                  <details className={styles.collapsible}>
                    <summary className={styles.collapsibleSummary}>思考过程</summary>
                    <div className={styles.collapsibleBody}>{msg.thinking}</div>
                  </details>
                )}

                {msg.toolCalls && msg.toolCalls.length > 0 && (
                  <details className={styles.collapsible}>
                    <summary className={styles.collapsibleSummary}>
                      工具调用摘要（{msg.toolCalls.length} 项）
                    </summary>
                    <div className={styles.toolList}>
                      {msg.toolCalls.map((tc) => (
                        <div key={tc.id} className={styles.toolItem}>
                          <div className={styles.toolHeader}>
                            <span>{tc.name}</span>
                            {tc.isError && <span className={styles.toolError}>失败</span>}
                          </div>
                          {tc.inputSummary && <pre className={styles.toolPre}>{tc.inputSummary}</pre>}
                          {tc.outputSummary && <pre className={styles.toolPre}>{tc.outputSummary}</pre>}
                        </div>
                      ))}
                    </div>
                  </details>
                )}

                {msg.text && (
                  <div className={styles.prose}>
                    <MarkdownRenderer renderFence={renderFence} sessionId={null}>
                      {msg.text}
                    </MarkdownRenderer>
                  </div>
                )}
              </article>
            );
          })
        )}
      </main>

      <footer className={styles.footer}>
        此页面为只读脱敏会话快照，不包含任何写操作或服务端凭据。
      </footer>
    </div>
  );
}

export function SharedSessionView({ snapshot }: { snapshot: SharedSessionSnapshot }) {
  return (
    <I18nProvider>
      <SharedSessionInner snapshot={snapshot} />
    </I18nProvider>
  );
}

export interface SessionShareModalProps {
  open: boolean;
  sessionId: string | null;
  sessionTitle?: string;
  onClose: () => void;
}

const EXPIRY_OPTIONS: Array<{ id: ShareExpiryOption; label: string }> = [
  { id: "24h", label: "24 小时" },
  { id: "7d", label: "7 天" },
  { id: "never", label: "永久" },
];

export function SessionShareModal({
  open,
  sessionId,
  sessionTitle,
  onClose,
}: SessionShareModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [expiresIn, setExpiresIn] = useState<ShareExpiryOption>("7d");
  const [shares, setShares] = useState<SharedSessionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revokingToken, setRevokingToken] = useState<string | null>(null);
  const [confirmRevokeToken, setConfirmRevokeToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadShares = useCallback(async (sid: string, signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/share?sessionId=${encodeURIComponent(sid)}`, {
        cache: "no-store",
        signal,
      });
      const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; shares?: SharedSessionSummary[] };
      if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (!signal?.aborted) setShares(Array.isArray(data.shares) ? data.shares : []);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "加载分享列表失败");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !sessionId) return;
    setConfirmRevokeToken(null);
    setCopiedToken(null);
    const controller = new AbortController();
    void loadShares(sessionId, controller.signal);
    return () => controller.abort();
  }, [open, sessionId, loadShares]);

  useEffect(() => {
    if (!confirmRevokeToken) return;
    const timer = setTimeout(() => setConfirmRevokeToken(null), 4500);
    return () => clearTimeout(timer);
  }, [confirmRevokeToken]);

  useEffect(() => {
    if (!open) return;
    return openStackedDialog(document, dialogRef.current, () => {
      if (!creating && !revokingToken) onClose();
    });
  }, [open, creating, revokingToken, onClose]);

  if (!open || !sessionId || typeof document === "undefined") return null;

  const buildShareUrl = (token: string) => `${window.location.origin}/share/${encodeURIComponent(token)}`;

  const handleCopyToken = async (token: string) => {
    try {
      await copyText(buildShareUrl(token));
      setCopiedToken(token);
      setTimeout(() => setCopiedToken((cur) => (cur === token ? null : cur)), 1800);
    } catch {
      setError("复制失败，请手动复制链接");
    }
  };

  const handleCreate = async () => {
    if (creating || !sessionId) return;
    setCreating(true);
    setError(null);
    setConfirmRevokeToken(null);
    try {
      const res = await fetch("/api/share", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ sessionId, expiresIn, ...(sessionTitle ? { title: sessionTitle } : {}) }),
      });
      const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; share?: SharedSessionSummary };
      if (!res.ok || !data.ok || !data.share) {
        throw new Error(data.error || `生成分享链接失败 (HTTP ${res.status})`);
      }
      setShares((prev) => [data.share!, ...prev.filter((s) => s.token !== data.share!.token)]);
      try {
        await copyText(buildShareUrl(data.share.token));
        setCopiedToken(data.share.token);
        setTimeout(() => setCopiedToken((cur) => (cur === data.share!.token ? null : cur)), 1800);
      } catch {
        // Ignore auto-copy failure; link is visible in list.
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成分享链接失败");
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (token: string) => {
    if (confirmRevokeToken !== token) {
      setConfirmRevokeToken(token);
      return;
    }
    if (revokingToken) return;
    setRevokingToken(token);
    setConfirmRevokeToken(null);
    setError(null);
    try {
      const res = await fetch(`/api/share/${encodeURIComponent(token)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error || `撤销失败 (HTTP ${res.status})`);
      setShares((prev) => prev.filter((item) => item.token !== token));
    } catch (err) {
      setError(err instanceof Error ? err.message : "撤销失败");
    } finally {
      setRevokingToken(null);
    }
  };

  return createPortal(
    <div
      className={styles.modalBackdrop}
      onClick={() => {
        if (!creating && !revokingToken) onClose();
      }}
      data-share-modal="true"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="session-share-title"
        tabIndex={-1}
        className={styles.modalDialog}
        onClick={(e) => {
          e.stopPropagation();
          if (confirmRevokeToken && !(e.target as HTMLElement).closest("[data-revoke-btn]")) {
            setConfirmRevokeToken(null);
          }
        }}
      >
        <div className={styles.modalHeader}>
          <h2 id="session-share-title" className={styles.modalTitle}>
            分享只读链接{sessionTitle ? ` · ${sessionTitle}` : ""}
          </h2>
          <button
            type="button"
            className={styles.smallBtn}
            onClick={() => {
              if (!creating && !revokingToken) onClose();
            }}
            aria-label="关闭"
          >
            关闭
          </button>
        </div>

        <div className={styles.modalBody}>
          <div className={styles.createRow}>
            <div className={styles.segmented} role="group" aria-label="链接有效期">
              {EXPIRY_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`${styles.segBtn} ${expiresIn === opt.id ? styles.segBtnActive : ""}`}
                  onClick={() => setExpiresIn(opt.id)}
                  disabled={creating}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={() => void handleCreate()}
              disabled={creating}
              data-share-create-btn="true"
            >
              {creating ? "生成中…" : "生成只读链接"}
            </button>
          </div>

          {error && (
            <div role="alert" style={{ color: "#dc2626", fontSize: 12 }}>
              {error}
            </div>
          )}

          {loading ? (
            <div className={styles.emptyShares}>正在加载已创建的分享链接…</div>
          ) : shares.length === 0 ? (
            <div className={styles.emptyShares}>
              暂无有效只读分享链接。生成后将自动清洗 API Key、Token、Cookie 等敏感信息。
            </div>
          ) : (
            <div className={styles.shareList}>
              {shares.map((share) => {
                const url = buildShareUrl(share.token);
                const confirming = confirmRevokeToken === share.token;
                const revoking = revokingToken === share.token;
                return (
                  <div key={share.token} className={styles.shareItem} data-share-token={share.token}>
                    <div className={styles.shareUrlRow}>
                      <input
                        type="text"
                        readOnly
                        value={url}
                        aria-label="只读分享链接"
                        className={styles.shareUrlInput}
                        onFocus={(e) => e.currentTarget.select()}
                      />
                      <button
                        type="button"
                        className={styles.smallBtn}
                        onClick={() => void handleCopyToken(share.token)}
                        data-share-copy-btn="true"
                      >
                        {copiedToken === share.token ? "已复制" : "复制"}
                      </button>
                      <button
                        type="button"
                        className={styles.smallBtn}
                        onClick={() => window.open(url, "_blank", "noopener,noreferrer")}
                      >
                        打开
                      </button>
                    </div>
                    <div className={styles.shareMetaRow}>
                      <span>
                        {formatExpiryLabel(share.expiresIn, share.expiresAt)}
                        {share.redactedCount > 0 ? ` · 已脱敏 ${share.redactedCount} 处` : " · 已脱敏"}
                      </span>
                      <div className={styles.shareActions}>
                        <button
                          type="button"
                          data-revoke-btn="true"
                          disabled={revoking}
                          className={`${styles.smallBtn} ${confirming ? styles.revokeBtnConfirming : styles.revokeBtn}`}
                          onClick={() => void handleRevoke(share.token)}
                        >
                          {revoking ? "撤销中…" : confirming ? "确认撤销" : "撤销"}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
