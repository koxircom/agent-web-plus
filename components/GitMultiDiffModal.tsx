"use client";

import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listenForStackedDialogEscape } from "@/lib/stacked-dialog";
import { GitDeliveryPanel } from "./GitDeliveryPanel";
import {
  buildMultiDiffReviewPrompt,
  type GitDiffBundleFile,
  type GitDiffBundleResult,
  type GitDiffBundleScope,
} from "@/lib/git-delivery-logic";

export interface GitMultiDiffModalProps {
  open: boolean;
  cwd: string;
  refreshToken: number;
  onClose: () => void;
  onDeliveryComplete: () => void;
  onReviewWithAi?: (prompt: string) => void;
  initialBundle?: GitDiffBundleResult | null;
}

const STATUS_META: Record<string, { badge: string; color: string }> = {
  added: { badge: "A", color: "#4ade80" },
  untracked: { badge: "??", color: "#4ade80" },
  modified: { badge: "M", color: "#fbbf24" },
  deleted: { badge: "D", color: "#f87171" },
  renamed: { badge: "R", color: "var(--accent)" },
};

function renderUnifiedDiffLines(file: GitDiffBundleFile) {
  if (!file.diff) {
    return (
      <div style={{ padding: "10px 12px", color: "var(--text-dim)", fontSize: 12 }}>
        {file.binary ? "二进制文件已修改，无文本差异预览。" : "无文本行变更（仅文件模式或空变更）。"}
      </div>
    );
  }
  const lines = file.diff.split("\n");
  return (
    <pre
      style={{
        margin: 0,
        padding: "8px 0",
        overflowX: "auto",
        fontSize: 12,
        lineHeight: 1.5,
        fontFamily: "var(--font-mono)",
        background: "var(--bg)",
      }}
    >
      {lines.map((line, idx) => {
        const isMeta =
          line.startsWith("diff --git") ||
          line.startsWith("index ") ||
          line.startsWith("--- ") ||
          line.startsWith("+++ ") ||
          line.startsWith("new file");
        const isHunk = line.startsWith("@@");
        const isAdd = !isMeta && line.startsWith("+");
        const isDel = !isMeta && line.startsWith("-");
        return (
          <div
            key={idx}
            style={{
              padding: "0 12px",
              whiteSpace: "pre",
              background: isAdd
                ? "rgba(34, 197, 94, 0.10)"
                : isDel
                  ? "rgba(239, 68, 68, 0.10)"
                  : isHunk
                    ? "color-mix(in srgb, var(--accent) 10%, transparent)"
                    : "transparent",
              color: isAdd
                ? "#4ade80"
                : isDel
                  ? "#f87171"
                  : isHunk
                    ? "var(--accent)"
                    : isMeta
                      ? "var(--text-dim)"
                      : "var(--text)",
            }}
          >
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

class GitMultiDiffErrorBoundary extends Component<
  { onClose: () => void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("GitMultiDiffModal render error:", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="多文件代码 Diff 审阅与交付"
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 1050,
          background: "rgba(0, 0, 0, 0.55)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 16,
        }}
      >
        <div
          role="alert"
          style={{
            padding: "16px 20px",
            borderRadius: 16,
            border: "1px solid var(--border)",
            background: "var(--bg-panel)",
            color: "var(--text)",
            fontSize: 12,
            display: "flex",
            alignItems: "center",
            gap: 12,
          }}
        >
          <span>多文件 Diff 视图渲染失败，请重试。</span>
          <button
            type="button"
            onClick={() => {
              this.setState({ failed: false });
              this.props.onClose();
            }}
            style={{
              height: 26,
              padding: "0 10px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg-hover)",
              color: "var(--text)",
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            关闭
          </button>
        </div>
      </div>
    );
  }
}

export function GitMultiDiffModal(props: GitMultiDiffModalProps) {
  if (!props.open) return null;
  return (
    <GitMultiDiffErrorBoundary onClose={props.onClose}>
      <GitMultiDiffModalInner {...props} />
    </GitMultiDiffErrorBoundary>
  );
}

function GitMultiDiffModalInner({
  open,
  cwd,
  refreshToken,
  onClose,
  onDeliveryComplete,
  onReviewWithAi,
  initialBundle = null,
}: GitMultiDiffModalProps) {
  const [scope, setScope] = useState<GitDiffBundleScope>(initialBundle?.scope ?? "working");
  const [bundle, setBundle] = useState<GitDiffBundleResult | null>(initialBundle);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState("");
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>({});
  const abortRef = useRef<AbortController | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const loadBundle = useCallback(async (targetScope: GitDiffBundleScope, allowAutoBranchFallback = false) => {
    if (!cwd) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ cwd, scope: targetScope });
      const res = await fetch(`/api/git/diff-bundle?${params.toString()}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as { bundle?: GitDiffBundleResult; error?: string };
      if (!res.ok) {
        throw new Error(data.error || `加载多文件 Diff 失败 (${res.status})`);
      }
      if (data.bundle) {
        // When opening with a clean working tree on a branch ahead of main, switch smoothly to branch review.
        if (
          allowAutoBranchFallback &&
          targetScope === "working" &&
          data.bundle.totalFiles === 0 &&
          data.bundle.aheadOfDefaultCount > 0 &&
          data.bundle.baseRef
        ) {
          setScope("branch");
          void loadBundle("branch", false);
          return;
        }
        setBundle(data.bundle);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "加载 Diff 失败");
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [cwd]);

  useEffect(() => {
    if (!open || !cwd) return;
    if (initialBundle) return;
    void loadBundle(scope, true);
    return () => abortRef.current?.abort();
  }, [open, cwd, refreshToken, scope, loadBundle, initialBundle]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    return listenForStackedDialogEscape(document, () => onCloseRef.current());
  }, [open]);

  const filteredFiles = useMemo(() => {
    const files = bundle?.files ?? [];
    const q = filterText.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.filePath.toLowerCase().includes(q));
  }, [bundle?.files, filterText]);

  const gitFilesShim = useMemo(
    () =>
      (bundle?.files ?? []).map((f) => ({
        filePath: f.filePath,
        status: (f.status === "untracked" ? "untracked" : f.status === "added" ? "added" : f.status === "deleted" ? "deleted" : f.status === "renamed" ? "renamed" : "modified") as "modified" | "added" | "deleted" | "untracked" | "renamed",
        code: (f.status === "untracked" ? "U" : f.status === "added" ? "A" : f.status === "deleted" ? "D" : f.status === "renamed" ? "R" : "M") as "R" | "C" | "A" | "D" | "M" | "U",
        indexStatus: " ",
        worktreeStatus: "M",
      })),
    [bundle?.files],
  );

  if (!open) return null;

  const allCollapsed = filteredFiles.length > 0 && filteredFiles.every((f) => collapsedFiles[f.filePath]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="多文件代码 Diff 审阅与交付"
      data-git-multi-diff-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1050,
        background: "rgba(0, 0, 0, 0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
    >
      <div
        style={{
          width: "min(1120px, 100%)",
          height: "min(88vh, 860px)",
          borderRadius: 16,
          border: "1px solid var(--border)",
          background: "var(--bg-panel)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxShadow: "0 20px 60px rgba(0, 0, 0, 0.45)",
        }}
      >
        {/* Modal Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
            padding: "10px 14px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
          }}
        >
          <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>
            代码审阅 · 多文件 Diff
          </span>
          {bundle?.branch && (
            <span
              style={{
                padding: "2px 7px",
                borderRadius: 4,
                background: "var(--bg-hover)",
                color: "var(--text)",
                fontSize: 11,
                fontFamily: "var(--font-mono)",
              }}
            >
              {bundle.branch}
            </span>
          )}

          <div style={{ display: "inline-flex", border: "1px solid var(--border)", borderRadius: 6, overflow: "hidden" }}>
            <button
              type="button"
              data-diff-scope="working"
              onClick={() => setScope("working")}
              style={{
                padding: "4px 10px",
                fontSize: 11,
                fontWeight: scope === "working" ? 600 : 400,
                border: "none",
                background: scope === "working" ? "var(--bg-selected)" : "transparent",
                color: scope === "working" ? "var(--text)" : "var(--text-dim)",
                cursor: "pointer",
              }}
            >
              工作区变更
            </button>
            <button
              type="button"
              data-diff-scope="branch"
              disabled={!bundle?.baseRef}
              onClick={() => setScope("branch")}
              title={bundle?.baseRef ? `查看相对 ${bundle.baseRef} 的全部改动` : "当前暂无对比基线分支"}
              style={{
                padding: "4px 10px",
                fontSize: 11,
                fontWeight: scope === "branch" ? 600 : 400,
                border: "none",
                borderLeft: "1px solid var(--border)",
                background: scope === "branch" ? "var(--bg-selected)" : "transparent",
                color: !bundle?.baseRef ? "var(--text-dim)" : scope === "branch" ? "var(--text)" : "var(--text-dim)",
                cursor: bundle?.baseRef ? "pointer" : "not-allowed",
                opacity: bundle?.baseRef ? 1 : 0.5,
              }}
            >
              分支全量改动{bundle?.baseRef ? ` (${bundle.baseRef})` : ""}
            </button>
          </div>

          {bundle && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontFamily: "var(--font-mono)" }}>
              <span style={{ color: "var(--text-dim)" }}>{bundle.totalFiles} 文件</span>
              <span style={{ color: "#4ade80" }}>+{bundle.totalAdditions}</span>
              <span style={{ color: "#f87171" }}>-{bundle.totalDeletions}</span>
              {bundle.truncated && (
                <span style={{ color: "#fbbf24", fontSize: 11 }}>(部分超长内容已截断)</span>
              )}
            </div>
          )}

          <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 8 }}>
            <input
              type="search"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="筛选文件路径..."
              style={{
                width: 170,
                height: 26,
                padding: "0 8px",
                borderRadius: 5,
                border: "1px solid var(--border)",
                background: "var(--bg)",
                color: "var(--text)",
                fontSize: 12,
              }}
            />
            {filteredFiles.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const nextState: Record<string, boolean> = {};
                  if (!allCollapsed) {
                    for (const f of filteredFiles) nextState[f.filePath] = true;
                  }
                  setCollapsedFiles(nextState);
                }}
                style={{
                  height: 26,
                  padding: "0 8px",
                  borderRadius: 5,
                  border: "1px solid var(--border)",
                  background: "transparent",
                  color: "var(--text-dim)",
                  fontSize: 11,
                  cursor: "pointer",
                }}
              >
                {allCollapsed ? "全部展开" : "全部折叠"}
              </button>
            )}
            {onReviewWithAi && bundle && bundle.files.length > 0 && (
              <button
                type="button"
                data-diff-ai-review="true"
                onClick={() => {
                  onReviewWithAi(buildMultiDiffReviewPrompt(bundle));
                  onClose();
                }}
                style={{
                  height: 26,
                  padding: "0 10px",
                  borderRadius: 5,
                  border: "none",
                  background: "var(--accent)",
                  color: "var(--accent-contrast)",
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                让 AI 审阅变更
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭多文件 Diff 审阅弹窗"
              style={{
                width: 26,
                height: 26,
                borderRadius: 5,
                border: "1px solid var(--border)",
                background: "transparent",
                color: "var(--text-dim)",
                cursor: "pointer",
                fontSize: 14,
              }}
            >
              ×
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
          {/* File Outline */}
          {filteredFiles.length > 0 && (
            <aside
              style={{
                width: 240,
                flexShrink: 0,
                borderRight: "1px solid var(--border)",
                overflowY: "auto",
                padding: "6px 0",
                background: "var(--bg)",
              }}
            >
              {filteredFiles.map((file) => {
                const meta = STATUS_META[file.status] ?? STATUS_META.modified;
                return (
                  <button
                    key={file.filePath}
                    type="button"
                    onClick={() => {
                      setCollapsedFiles((prev) => ({ ...prev, [file.filePath]: false }));
                      cardRefs.current[file.filePath]?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                    title={file.filePath}
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "6px 10px",
                      border: "none",
                      background: "transparent",
                      color: "var(--text)",
                      textAlign: "left",
                      cursor: "pointer",
                      fontSize: 11,
                    }}
                  >
                    <span
                      style={{
                        width: 18,
                        flexShrink: 0,
                        fontFamily: "var(--font-mono)",
                        fontWeight: 700,
                        color: meta.color,
                      }}
                    >
                      {meta.badge}
                    </span>
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        fontFamily: "var(--font-mono)",
                      }}
                    >
                      {file.filePath}
                    </span>
                    <span style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 10 }}>
                      +{file.additions}/-{file.deletions}
                    </span>
                  </button>
                );
              })}
            </aside>
          )}

          {/* Stacked Diff Stream */}
          <div style={{ flex: 1, minWidth: 0, overflowY: "auto", padding: "12px 14px", display: "flex", flexDirection: "column", gap: 12 }}>
            {loading && (
              <div style={{ color: "var(--text-dim)", fontSize: 12, padding: 16 }}>正在加载多文件 Diff...</div>
            )}
            {error && (
              <div role="alert" style={{ color: "#f87171", fontSize: 12, padding: 12, background: "rgba(239,68,68,0.1)", borderRadius: 6 }}>
                {error}
              </div>
            )}
            {!loading && !error && filteredFiles.length === 0 && (
              <div style={{ color: "var(--text-dim)", fontSize: 12, padding: 24, textAlign: "center" }}>
                当前范围下没有代码差异。
              </div>
            )}
            {!loading && !error && filteredFiles.map((file) => {
              const collapsed = Boolean(collapsedFiles[file.filePath]);
              const meta = STATUS_META[file.status] ?? STATUS_META.modified;
              return (
                <div
                  key={file.filePath}
                  ref={(el) => {
                    cardRefs.current[file.filePath] = el;
                  }}
                  data-diff-file-card={file.filePath}
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: 6,
                    overflow: "hidden",
                    background: "var(--bg)",
                  }}
                >
                  <div
                    onClick={() => setCollapsedFiles((prev) => ({ ...prev, [file.filePath]: !prev[file.filePath] }))}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "7px 10px",
                      background: "var(--bg-panel)",
                      borderBottom: collapsed ? "none" : "1px solid var(--border)",
                      cursor: "pointer",
                      userSelect: "none",
                      fontSize: 12,
                    }}
                  >
                    <span style={{ color: "var(--text-dim)", width: 12 }}>{collapsed ? "▸" : "▾"}</span>
                    <span style={{ fontFamily: "var(--font-mono)", fontWeight: 700, color: meta.color }}>
                      {meta.badge}
                    </span>
                    <span style={{ fontFamily: "var(--font-mono)", color: "var(--text)", fontWeight: 600, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {file.filePath}
                    </span>
                    {file.truncated && (
                      <span style={{ fontSize: 10, color: "#fbbf24" }}>(已截断)</span>
                    )}
                    <span style={{ marginLeft: "auto", fontFamily: "var(--font-mono)", fontSize: 11, color: "#4ade80" }}>
                      +{file.additions}
                    </span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "#f87171" }}>
                      -{file.deletions}
                    </span>
                  </div>
                  {!collapsed && renderUnifiedDiffLines(file)}
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer Git Commit / Push / PR Bar */}
        {cwd && (
          <div style={{ borderTop: "1px solid var(--border)", padding: "4px 8px", background: "var(--bg)" }}>
            <GitDeliveryPanel
              cwd={cwd}
              gitFiles={gitFilesShim}
              refreshToken={refreshToken}
              onDeliveryComplete={() => {
                onDeliveryComplete();
                void loadBundle(scope, false);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
