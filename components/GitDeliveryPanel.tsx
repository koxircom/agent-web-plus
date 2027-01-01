"use client";

import { Component, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useWebUserCapabilities } from "@/hooks/useWebUserCapabilities";
import type { GitFileStatus } from "@/lib/git-types";
import { prefetchGitDiffBundle } from "@/lib/modal-data-prefetch";
import { preloadGitMultiDiffModal } from "./app-shell/AppShellDynamicPanels";
import {
  resolveGitQuickAction,
  type GitDeliveryAction,
  type GitDeliveryActionResult,
  type GitDeliveryStatus,
  type SplitCommitPlan,
} from "@/lib/git-delivery-logic";

export interface GitDeliveryPanelProps {
  cwd: string;
  gitFiles: GitFileStatus[];
  refreshToken: number;
  onDeliveryComplete: () => void;
  variant?: "sidebar" | "topbar";
  changedCount?: number;
  onOpenDiffReview?: () => void;
  initialStatus?: GitDeliveryStatus | null;
  initialDrawerOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean, anchorEl?: HTMLElement | null) => void;
  topBarBottom?: number | null;
  hideTrigger?: boolean;
  externalAnchorEl?: HTMLElement | null;
  onStatusChange?: (status: GitDeliveryStatus | null) => void;
}

class GitDeliveryErrorBoundary extends Component<
  { variant?: "sidebar" | "topbar"; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("GitDeliveryPanel render error:", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        style={{
          padding: this.props.variant === "topbar" ? "2px 8px" : "6px 8px",
          borderRadius: 6,
          border: "1px solid var(--border)",
          background: "var(--bg-panel)",
          color: "#f87171",
          fontSize: 11,
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        <span>Git 交付面板渲染异常</span>
        <button
          type="button"
          onClick={() => this.setState({ failed: false })}
          style={{
            height: 20,
            padding: "0 6px",
            borderRadius: 4,
            border: "1px solid var(--border)",
            background: "transparent",
            color: "var(--text)",
            fontSize: 11,
            cursor: "pointer",
          }}
        >
          重试
        </button>
      </div>
    );
  }
}

export function GitDeliveryPanel(props: GitDeliveryPanelProps) {
  return (
    <GitDeliveryErrorBoundary variant={props.variant}>
      <GitDeliveryPanelInner {...props} />
    </GitDeliveryErrorBoundary>
  );
}

function GitDeliveryPanelInner({
  cwd,
  gitFiles,
  refreshToken,
  onDeliveryComplete,
  variant = "sidebar",
  changedCount,
  onOpenDiffReview,
  initialStatus = null,
  initialDrawerOpen = false,
  open: openProp,
  onOpenChange,
  topBarBottom = null,
  hideTrigger = false,
  externalAnchorEl = null,
  onStatusChange,
}: GitDeliveryPanelProps) {
  const webUserCaps = useWebUserCapabilities();
  const [status, setStatus] = useState<GitDeliveryStatus | null>(initialStatus);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [internalDrawerOpen, setInternalDrawerOpen] = useState(initialDrawerOpen);
  const controlled = variant === "topbar" && openProp !== undefined;
  const drawerOpen = controlled ? openProp : internalDrawerOpen;
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [topbarMenuRect, setTopbarMenuRect] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const setDrawerOpen = useCallback((next: boolean, anchorEl?: HTMLElement | null) => {
    if (!controlled) setInternalDrawerOpen(next);
    onOpenChange?.(next, anchorEl ?? containerRef.current);
  }, [controlled, onOpenChange]);
  const [commitMessage, setCommitMessage] = useState("");
  const [prTitle, setPrTitle] = useState("");
  const [prBody, setPrBody] = useState("");
  const [stageAll, setStageAll] = useState(true);
  const [createFeatureBranch, setCreateFeatureBranch] = useState(false);
  const [featureBranchHint, setFeatureBranchHint] = useState("");
  const [draftPr, setDraftPr] = useState(false);
  const [splitPlan, setSplitPlan] = useState<SplitCommitPlan | null>(null);
  const [busyAction, setBusyAction] = useState<GitDeliveryAction | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; text: string; url?: string | null } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!drawerOpen || !onOpenDiffReview || !cwd) return;
    void preloadGitMultiDiffModal().catch(() => {});
    void prefetchGitDiffBundle(cwd, "working");
  }, [cwd, drawerOpen, onOpenDiffReview]);

  const loadDeliveryStatus = useCallback(async () => {
    if (!cwd) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoadingStatus(true);
    try {
      const params = new URLSearchParams({ cwd });
      const res = await fetch(`/api/git/deliver?${params.toString()}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusError(body.error || `Git 状态读取失败 (${res.status})`);
        return;
      }
      const data = (await res.json()) as { status?: GitDeliveryStatus };
      setStatusError(null);
      if (data.status) {
        setStatus(data.status);
        if (!data.status.isDefaultBranch) {
          setCreateFeatureBranch(false);
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setStatusError(err instanceof Error ? err.message : "Git 状态读取失败");
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoadingStatus(false);
      }
    }
  }, [cwd]);

  const initialBootRef = useRef(true);
  useEffect(() => {
    if (!webUserCaps.loaded || !webUserCaps.permissions.allowGit) return;
    if (drawerOpen || !initialBootRef.current) {
      initialBootRef.current = false;
      void loadDeliveryStatus();
      return () => abortRef.current?.abort();
    }
    const timer = window.setTimeout(() => {
      initialBootRef.current = false;
      void loadDeliveryStatus();
    }, 1200);
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [loadDeliveryStatus, refreshToken, gitFiles.length, drawerOpen, webUserCaps.loaded, webUserCaps.permissions.allowGit]);

  useEffect(() => {
    onStatusChange?.(status);
  }, [status, onStatusChange]);

  const prevCwdRef = useRef(cwd);
  useEffect(() => {
    if (prevCwdRef.current === cwd) return;
    prevCwdRef.current = cwd;
    setFeedback(null);
    setStatusError(null);
    setCommitMessage("");
    setPrTitle("");
    setPrBody("");
    setFeatureBranchHint("");
    setDrawerOpen(false);
  }, [cwd, setDrawerOpen]);

  useLayoutEffect(() => {
    if (variant !== "topbar" || !drawerOpen || typeof window === "undefined") {
      setTopbarMenuRect(null);
      return;
    }
    const update = () => {
      const anchor = containerRef.current ?? externalAnchorEl;
      const width = Math.min(360, Math.max(240, window.innerWidth - 16));
      if (!anchor || !anchor.isConnected) {
        const left = Math.max(8, window.innerWidth - width - 8);
        const top = Math.max(8, Math.round(typeof topBarBottom === "number" ? topBarBottom + 6 : 46));
        const maxHeight = Math.max(200, window.innerHeight - top - 12);
        setTopbarMenuRect({ top, left, width, maxHeight });
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const left = Math.max(8, Math.min(Math.round(rect.right - width), window.innerWidth - width - 8));
      const desiredTop = typeof topBarBottom === "number" ? topBarBottom + 6 : rect.bottom + 6;
      const top = Math.max(8, Math.round(desiredTop));
      const maxHeight = Math.max(200, window.innerHeight - top - 12);
      setTopbarMenuRect({ top, left, width, maxHeight });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [variant, drawerOpen, topBarBottom, externalAnchorEl]);

  // Dismiss uncontrolled topbar popover cleanly on Escape or outside click
  useEffect(() => {
    if (variant !== "topbar" || !drawerOpen || controlled) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (containerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setDrawerOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDrawerOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [drawerOpen, variant, controlled, setDrawerOpen]);

  const quickAction = useMemo(
    () => resolveGitQuickAction(status, busyAction !== null),
    [status, busyAction],
  );

  const runAction = useCallback(async (action: GitDeliveryAction) => {
    if (!cwd || busyAction) return;
    setBusyAction(action);
    setFeedback(null);
    try {
      const payload: Record<string, unknown> = {
        cwd,
        action,
      };
      if (status?.branch) payload.expectedBranch = status.branch;
      if (commitMessage.trim()) payload.commitMessage = commitMessage.trim();
      if (prTitle.trim()) payload.prTitle = prTitle.trim();
      if (prBody.trim()) payload.prBody = prBody.trim();
      if (action === "commit" || action === "commit_push" || action === "commit_push_pr") {
        payload.stageAll = stageAll;
      }
      if (status?.isDefaultBranch && createFeatureBranch) {
        payload.createFeatureBranch = true;
        if (featureBranchHint.trim()) payload.featureBranchHint = featureBranchHint.trim();
      }
      if ((action === "create_pr" || action === "commit_push_pr") && draftPr) {
        payload.draft = true;
      }
      if (action === "split_commit" && splitPlan) {
        payload.splitPlan = splitPlan;
      }

      const res = await fetch("/api/git/deliver", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<GitDeliveryActionResult> & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Git 操作失败 (${res.status})`);
      }

      if (data.status) setStatus(data.status);

      if (action === "suggest" && data.suggestion) {
        setCommitMessage(data.suggestion.commitMessage);
        if (!prTitle.trim()) setPrTitle(data.suggestion.prTitle);
        if (!prBody.trim()) setPrBody(data.suggestion.prBody);
        if (status?.isDefaultBranch && !featureBranchHint.trim()) {
          setFeatureBranchHint(data.suggestion.suggestedBranch);
        }
        setDrawerOpen(true);
        setFeedback({ kind: "success", text: "已根据改动生成提交说明与 PR 模板" });
        return;
      }

      if (action === "suggest_split" && data.splitPlan) {
        setSplitPlan(data.splitPlan);
        setDrawerOpen(true);
        setFeedback({ kind: "success", text: data.summaryText || "已生成智能拆单计划" });
        return;
      }

      if (data.commit?.status === "created") {
        setCommitMessage("");
        setSplitPlan(null);
      }
      setFeedback({
        kind: "success",
        text: data.summaryText || "已完成 Git 操作",
        url: data.pr?.url ?? data.status?.pr?.url ?? null,
      });
      onDeliveryComplete();
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "Git 交付执行失败",
      });
    } finally {
      setBusyAction(null);
    }
  }, [
    busyAction,
    commitMessage,
    createFeatureBranch,
    cwd,
    draftPr,
    featureBranchHint,
    onDeliveryComplete,
    prBody,
    prTitle,
    splitPlan,
    stageAll,
    status?.branch,
    status?.isDefaultBranch,
  ]);

  const effectiveChangedCount = changedCount ?? gitFiles.length;
  const hasChanges = Boolean(status?.hasWorkingTreeChanges) || effectiveChangedCount > 0;

  const handlePrimaryClick = useCallback(() => {
    if (!status || busyAction) return;
    if (quickAction.kind === "open_pr" && status.pr?.url) {
      window.open(status.pr.url, "_blank", "noopener,noreferrer");
      return;
    }
    if (quickAction.kind === "pull") {
      void runAction("pull");
      return;
    }
    if (quickAction.kind === "run_action" && quickAction.action) {
      const needsCommit =
        quickAction.action === "commit" ||
        quickAction.action === "commit_push" ||
        quickAction.action === "commit_push_pr";
      if (needsCommit && !drawerOpen && !commitMessage.trim()) {
        setDrawerOpen(true);
        void runAction("suggest");
        return;
      }
      void runAction(quickAction.action);
    }
  }, [busyAction, commitMessage, drawerOpen, quickAction, runAction, status]);

  if (webUserCaps.loaded && !webUserCaps.permissions.allowGit) return null;
  if (!status) {
    if (!statusError || (variant === "topbar" && hideTrigger)) return null;
    return (
      <div
        role="alert"
        data-git-delivery-error="true"
        style={{
          margin: variant === "topbar" ? 0 : "4px 6px 6px",
          padding: variant === "topbar" ? "2px 8px" : "6px 8px",
          borderRadius: 6,
          border: "1px solid var(--border)",
          background: "var(--bg-panel)",
          color: "#f87171",
          fontSize: 11,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{statusError}</span>
        <button
          type="button"
          disabled={loadingStatus}
          onClick={() => void loadDeliveryStatus()}
          style={{
            height: 20,
            padding: "0 6px",
            borderRadius: 4,
            border: "1px solid var(--border)",
            background: "transparent",
            color: "var(--text)",
            fontSize: 11,
            cursor: loadingStatus ? "wait" : "pointer",
            flexShrink: 0,
          }}
        >
          {loadingStatus ? "加载中…" : "重试"}
        </button>
      </div>
    );
  }
  if (!status.isGitRepository) return null;

  const shouldShowBar = variant === "topbar"
    ? true
    : (
        hasChanges ||
        status.aheadCount > 0 ||
        status.behindCount > 0 ||
        status.aheadOfDefaultCount > 0 ||
        Boolean(status.pr) ||
        drawerOpen
      );
  if (!shouldShowBar) return null;

  const canReviewDiff = Boolean(onOpenDiffReview) && (hasChanges || status.aheadOfDefaultCount > 0 || status.aheadCount > 0);

  const rawDrawerNode = drawerOpen && (
    <div
      ref={variant === "topbar" ? popoverRef : undefined}
      data-git-delivery-drawer="true"
      data-ag-topbar-popover={variant === "topbar" ? "true" : undefined}
      className={variant === "topbar" ? "pi-native-menu-motion ag-topbar-popover" : undefined}
      style={
        variant === "topbar"
          ? {
              position: "fixed",
              top: topbarMenuRect?.top ?? 46,
              left: topbarMenuRect?.left ?? 8,
              width: topbarMenuRect?.width ?? 360,
              maxHeight: topbarMenuRect?.maxHeight ?? "calc(100dvh - 58px)",
              overflowY: "auto",
              padding: "12px 14px",
              zIndex: 650,
              display: "flex",
              flexDirection: "column",
              gap: 8,
              fontSize: 11,
            }
          : {
              display: "flex",
              flexDirection: "column",
              gap: 6,
              paddingTop: 4,
              borderTop: "1px solid var(--border)",
            }
      }
    >
      {variant === "topbar" && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span style={{ fontWeight: 600, color: "var(--text)" }}>
            Git 交付闭环 · <code style={{ fontFamily: "var(--font-mono)" }}>{status.branch ?? "Detached HEAD"}</code>
          </span>
          {onOpenDiffReview && (
            <button
              type="button"
              onClick={() => {
                setDrawerOpen(false);
                onOpenDiffReview();
              }}
              style={{
                height: 20,
                padding: "0 7px",
                borderRadius: 4,
                border: "1px solid var(--border)",
                background: "transparent",
                color: "var(--accent)",
                fontSize: 11,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              多文件 Diff 审阅
            </button>
          )}
          <button
            type="button"
            className="ag-topbar-popover-close"
            style={{ width: 22, height: 22 }}
            onClick={() => setDrawerOpen(false)}
            aria-label="关闭"
            title="关闭"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" />
            </svg>
          </button>
        </div>
      )}

      {hasChanges && (
        <>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <span style={{ color: "var(--text-dim)" }}>提交说明（支持首行标题 + 空行正文）</span>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                data-git-suggest-split="true"
                disabled={busyAction !== null}
                onClick={() => void runAction("suggest_split")}
                style={{
                  height: 20,
                  padding: "0 6px",
                  borderRadius: 4,
                  border: "1px solid var(--border)",
                  background: "transparent",
                  color: "var(--text)",
                  fontSize: 11,
                  cursor: busyAction ? "wait" : "pointer",
                }}
              >
                {busyAction === "suggest_split" ? "拆单中…" : "智能拆单"}
              </button>
              <button
                type="button"
                data-git-generate-message="true"
                disabled={busyAction !== null}
                onClick={() => void runAction("suggest")}
                style={{
                  height: 20,
                  padding: "0 6px",
                  borderRadius: 4,
                  border: "1px solid var(--border)",
                  background: "transparent",
                  color: "var(--accent)",
                  fontSize: 11,
                  cursor: busyAction ? "wait" : "pointer",
                }}
              >
                {busyAction === "suggest" ? "生成中…" : "生成摘要"}
              </button>
            </div>
          </div>
          {splitPlan && splitPlan.commits.length > 0 && (
            <div
              data-git-split-preview="true"
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 4,
                padding: "6px 8px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg)",
                fontSize: 11,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                <strong>拓扑原子拆单 ({splitPlan.commits.length} 组)</strong>
                <button
                  type="button"
                  onClick={() => setSplitPlan(null)}
                  style={{ background: "transparent", border: "none", color: "var(--text-dim)", cursor: "pointer", fontSize: 11 }}
                >
                  收起
                </button>
              </div>
              {splitPlan.order.map((idx, step) => {
                const group = splitPlan.commits[idx];
                if (!group) return null;
                return (
                  <div key={group.index} style={{ display: "flex", flexDirection: "column", gap: 2, paddingTop: 2, borderTop: step > 0 ? "1px solid var(--border)" : undefined }}>
                    <span>#{step + 1} {group.title} · <code>{group.message}</code></span>
                    <span style={{ color: "var(--text-dim)", fontSize: 10 }}>
                      {group.changes.map((c) => c.path).join(", ")}
                    </span>
                  </div>
                );
              })}
              <button
                type="button"
                data-git-action-split-commit="true"
                disabled={busyAction !== null}
                onClick={() => void runAction("split_commit")}
                style={{
                  marginTop: 2,
                  height: 22,
                  padding: "0 8px",
                  borderRadius: 4,
                  border: "1px solid var(--accent)",
                  background: "var(--accent)",
                  color: "var(--accent-contrast)",
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: busyAction ? "wait" : "pointer",
                }}
              >
                {busyAction === "split_commit" ? "按序提交中…" : `确认按序提交 ${splitPlan.commits.length} 组`}
              </button>
            </div>
          )}
          <textarea
            data-git-commit-message="true"
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            rows={3}
            placeholder="feat: 描述本次代码改动..."
            style={{
              width: "100%",
              resize: "vertical",
              padding: "5px 7px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: "var(--bg)",
              color: "var(--text)",
              fontSize: 11,
              fontFamily: "var(--font-mono)",
              lineHeight: 1.4,
            }}
          />
          <label style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--text-dim)", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={stageAll}
              onChange={(e) => setStageAll(e.target.checked)}
            />
            <span>提交全部工作区改动（含未跟踪新文件）</span>
          </label>
        </>
      )}

      {status.isDefaultBranch && hasChanges && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--text-dim)", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={createFeatureBranch}
              onChange={(e) => setCreateFeatureBranch(e.target.checked)}
            />
            <span>从 {status.defaultBranch ?? "main"} 自动新建特性分支后再提交</span>
          </label>
          {createFeatureBranch && (
            <input
              type="text"
              value={featureBranchHint}
              onChange={(e) => setFeatureBranchHint(e.target.value)}
              placeholder="分支后缀或主题关键词（可选，如 fix-git-flow）"
              style={{
                width: "100%",
                height: 24,
                padding: "0 7px",
                borderRadius: 4,
                border: "1px solid var(--border)",
                background: "var(--bg)",
                color: "var(--text)",
                fontSize: 11,
                fontFamily: "var(--font-mono)",
              }}
            />
          )}
        </div>
      )}

      {status.ghAvailable && (!status.isDefaultBranch || createFeatureBranch) && status.pr?.state !== "open" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <input
            type="text"
            data-git-pr-title="true"
            value={prTitle}
            onChange={(e) => setPrTitle(e.target.value)}
            placeholder="PR 标题（留空则沿用提交标题）"
            style={{
              width: "100%",
              height: 24,
              padding: "0 7px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: "var(--bg)",
              color: "var(--text)",
              fontSize: 11,
            }}
          />
          <label style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--text-dim)", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={draftPr}
              onChange={(e) => setDraftPr(e.target.checked)}
            />
            <span>创建为 Draft PR</span>
          </label>
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
        {hasChanges && (
          <button
            type="button"
            data-git-action-commit="true"
            disabled={busyAction !== null}
            onClick={() => void runAction("commit")}
            style={{
              height: 22,
              padding: "0 8px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: "var(--bg)",
              color: "var(--text)",
              fontSize: 11,
              cursor: busyAction ? "wait" : "pointer",
            }}
          >
            仅提交
          </button>
        )}
        {hasChanges && status.hasRemote && status.behindCount === 0 && (
          <button
            type="button"
            data-git-action-commit-push="true"
            disabled={busyAction !== null}
            onClick={() => void runAction("commit_push")}
            style={{
              height: 22,
              padding: "0 8px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: "var(--bg-hover)",
              color: "var(--text)",
              fontSize: 11,
              cursor: busyAction ? "wait" : "pointer",
            }}
          >
            提交并推送
          </button>
        )}
        {!hasChanges && status.aheadCount > 0 && status.hasRemote && status.behindCount === 0 && (
          <button
            type="button"
            data-git-action-push="true"
            disabled={busyAction !== null}
            onClick={() => void runAction("push")}
            style={{
              height: 22,
              padding: "0 8px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: "var(--bg-hover)",
              color: "var(--text)",
              fontSize: 11,
              cursor: busyAction ? "wait" : "pointer",
            }}
          >
            推送到远端
          </button>
        )}
        {status.ghAvailable && status.pr?.state !== "open" && (!status.isDefaultBranch || createFeatureBranch) && (
          <button
            type="button"
            data-git-action-pr="true"
            disabled={busyAction !== null || (!hasChanges && status.aheadOfDefaultCount <= 0 && status.aheadCount <= 0)}
            onClick={() => void runAction(hasChanges ? "commit_push_pr" : "create_pr")}
            style={{
              height: 22,
              padding: "0 8px",
              borderRadius: 4,
              border: "1px solid var(--accent)",
              background: "var(--accent)",
              color: "var(--accent-contrast)",
              fontSize: 11,
              fontWeight: 600,
              cursor: busyAction ? "wait" : "pointer",
            }}
          >
            {hasChanges ? "提交、推送并创建 PR" : "推送并创建 PR"}
          </button>
        )}
        {status.behindCount > 0 && (
          <button
            type="button"
            data-git-action-pull="true"
            disabled={busyAction !== null}
            onClick={() => void runAction("pull")}
            style={{
              height: 22,
              padding: "0 8px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: "transparent",
              color: "#fbbf24",
              fontSize: 11,
              cursor: busyAction ? "wait" : "pointer",
            }}
          >
            拉取更新 (↓{status.behindCount})
          </button>
        )}
      </div>
      {status.ghHint && !status.ghAvailable && (
        <div style={{ color: "var(--text-dim)", fontSize: 10 }}>{status.ghHint}</div>
      )}
      {variant === "topbar" && feedback && (
        <div
          role={feedback.kind === "error" ? "alert" : "status"}
          style={{
            padding: "4px 6px",
            borderRadius: 4,
            background: feedback.kind === "error" ? "rgba(239, 68, 68, 0.12)" : "rgba(34, 197, 94, 0.12)",
            color: feedback.kind === "error" ? "#f87171" : "#4ade80",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
            wordBreak: "break-word",
          }}
        >
          <span>{feedback.text}</span>
          {feedback.url && (
            <a
              href={feedback.url}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "var(--accent)", fontWeight: 600, whiteSpace: "nowrap" }}
            >
              打开 PR
            </a>
          )}
        </div>
      )}
    </div>
  );

  const drawerNode = variant === "topbar" && rawDrawerNode && typeof document !== "undefined"
    ? createPortal(rawDrawerNode, document.body)
    : rawDrawerNode;

  if (variant === "topbar" && hideTrigger) {
    return <>{drawerNode}</>;
  }

  if (variant === "topbar") {
    const showQuickAction = hasChanges || status.aheadCount > 0 || status.behindCount > 0 || Boolean(status.pr);
    return (
      <div
        ref={containerRef}
        data-git-delivery-panel="true"
        data-git-topbar-capsule="true"
        style={{
          position: "relative",
          display: "inline-flex",
          alignItems: "center",
          gap: 5,
          height: 28,
          padding: "0 8px",
          borderRadius: 8,
          fontSize: 11.5,
          flexShrink: 0,
        }}
      >
        <span
          title={status.upstreamRef ? `上游分支：${status.upstreamRef}` : "当前 Git 分支"}
          style={{
            display: "inline-flex",
            alignItems: "center",
            maxWidth: 96,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            padding: "2px 6px",
            borderRadius: 4,
            background: "var(--bg-hover)",
            color: status.branch ? "var(--text)" : "#f59e0b",
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            fontWeight: 500,
          }}
        >
          {status.branch ?? "Detached HEAD"}
        </span>

        {status.aheadCount > 0 && (
          <span title={`领先远端 ${status.aheadCount} 个提交`} style={{ color: "#4ade80", fontFamily: "var(--font-mono)", fontWeight: 600 }}>
            ↑{status.aheadCount}
          </span>
        )}
        {status.behindCount > 0 && (
          <span title={`落后远端 ${status.behindCount} 个提交`} style={{ color: "#fbbf24", fontFamily: "var(--font-mono)", fontWeight: 600 }}>
            ↓{status.behindCount}
          </span>
        )}
        {status.pr && (
          <a
            href={status.pr.url}
            target="_blank"
            rel="noopener noreferrer"
            title={status.pr.title}
            data-git-pr-link="true"
            style={{
              color: status.pr.state === "merged" ? "#c084fc" : status.pr.state === "closed" ? "var(--text-dim)" : "var(--accent)",
              textDecoration: "none",
              fontWeight: 600,
              whiteSpace: "nowrap",
            }}
          >
            PR #{status.pr.number}
          </a>
        )}

        {onOpenDiffReview && (
          <button
            type="button"
            data-git-review-diff-btn="true"
            disabled={!canReviewDiff}
            onClick={onOpenDiffReview}
            title={canReviewDiff ? "打开多文件 Diff 审阅视图" : "当前分支无待审阅改动"}
            style={{
              height: 22,
              padding: "0 7px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: "transparent",
              color: canReviewDiff ? "var(--text)" : "var(--text-dim)",
              fontSize: 11,
              fontWeight: 500,
              cursor: canReviewDiff ? "pointer" : "default",
              opacity: canReviewDiff ? 1 : 0.55,
              whiteSpace: "nowrap",
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
            }}
          >
            <span>Diff</span>
            {hasChanges && (
              <span style={{
                minWidth: 14,
                height: 14,
                padding: "0 3px",
                borderRadius: 7,
                background: "var(--bg-selected)",
                color: "var(--accent)",
                fontSize: 10,
                lineHeight: "14px",
                textAlign: "center",
                fontWeight: 700,
              }}>
                {effectiveChangedCount > 0 ? effectiveChangedCount : "*"}
              </span>
            )}
          </button>
        )}

        {showQuickAction && (
          <button
            type="button"
            data-git-quick-action="true"
            disabled={quickAction.disabled || loadingStatus || busyAction !== null}
            title={quickAction.hint ?? quickAction.label}
            onClick={handlePrimaryClick}
            style={{
              height: 22,
              padding: "0 8px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: quickAction.disabled ? "transparent" : "var(--accent)",
              color: quickAction.disabled ? "var(--text-dim)" : "var(--accent-contrast)",
              fontSize: 11,
              fontWeight: 600,
              cursor: quickAction.disabled ? "default" : "pointer",
              whiteSpace: "nowrap",
              opacity: quickAction.disabled ? 0.65 : 1,
            }}
          >
            {busyAction && busyAction !== "suggest" ? "处理中…" : quickAction.label}
          </button>
        )}

        <button
          type="button"
          data-git-delivery-toggle="true"
          data-topbar-panel-trigger="git"
          aria-expanded={drawerOpen}
          aria-label={drawerOpen ? "收起提交与 PR 面板" : "展开提交与 PR 面板"}
          title={drawerOpen ? "收起面板" : "展开提交说明与 PR 选项"}
          onClick={(event) => {
            const next = !drawerOpen;
            setDrawerOpen(next, event.currentTarget);
            if (next && !commitMessage.trim() && hasChanges) {
              void runAction("suggest");
            }
          }}
          style={{
            width: 22,
            height: 22,
            borderRadius: 4,
            border: "1px solid var(--border)",
            background: drawerOpen ? "var(--bg-hover)" : "transparent",
            color: "var(--text-muted)",
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {drawerOpen ? "▾" : "▸"}
        </button>

        {drawerNode}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-git-delivery-panel="true"
      style={{
        margin: "4px 6px 6px",
        padding: "6px 8px",
        borderRadius: 6,
        border: "1px solid var(--border)",
        background: "var(--bg-panel)",
        display: "flex",
        flexDirection: "column",
        gap: 6,
        fontSize: 11,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flexWrap: "wrap" }}>
        <span
          title={status.upstreamRef ? `上游分支：${status.upstreamRef}` : "当前分支"}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            maxWidth: 130,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            padding: "1px 6px",
            borderRadius: 4,
            background: "var(--bg-hover)",
            color: status.branch ? "var(--text)" : "#f59e0b",
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            fontWeight: 500,
          }}
        >
          {status.branch ?? "Detached HEAD"}
        </span>

        {status.aheadCount > 0 && (
          <span
            title={`领先远端 ${status.aheadCount} 个提交`}
            style={{ color: "#4ade80", fontFamily: "var(--font-mono)", fontWeight: 600 }}
          >
            ↑{status.aheadCount}
          </span>
        )}
        {status.behindCount > 0 && (
          <span
            title={`落后远端 ${status.behindCount} 个提交`}
            style={{ color: "#fbbf24", fontFamily: "var(--font-mono)", fontWeight: 600 }}
          >
            ↓{status.behindCount}
          </span>
        )}
        {status.pr && (
          <a
            href={status.pr.url}
            target="_blank"
            rel="noopener noreferrer"
            title={status.pr.title}
            data-git-pr-link="true"
            style={{
              color: status.pr.state === "merged" ? "#c084fc" : status.pr.state === "closed" ? "var(--text-dim)" : "var(--accent)",
              textDecoration: "none",
              fontWeight: 600,
              whiteSpace: "nowrap",
            }}
          >
            PR #{status.pr.number}
          </a>
        )}

        <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 4 }}>
          {onOpenDiffReview && (
            <button
              type="button"
              data-git-review-diff-btn="true"
              onClick={onOpenDiffReview}
              title="打开多文件聚合 Diff 审阅视图"
              style={{
                height: 22,
                padding: "0 7px",
                borderRadius: 4,
                border: "1px solid var(--border)",
                background: "transparent",
                color: "var(--text)",
                fontSize: 11,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Diff 审阅
            </button>
          )}
          <button
            type="button"
            data-git-quick-action="true"
            disabled={quickAction.disabled || loadingStatus || busyAction !== null}
            title={quickAction.hint ?? quickAction.label}
            onClick={handlePrimaryClick}
            style={{
              height: 22,
              padding: "0 8px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: quickAction.disabled ? "transparent" : "var(--accent)",
              color: quickAction.disabled ? "var(--text-dim)" : "var(--accent-contrast)",
              fontSize: 11,
              fontWeight: 600,
              cursor: quickAction.disabled ? "default" : "pointer",
              whiteSpace: "nowrap",
              opacity: quickAction.disabled ? 0.65 : 1,
            }}
          >
            {busyAction && busyAction !== "suggest" ? "处理中…" : quickAction.label}
          </button>

          <button
            type="button"
            data-git-delivery-toggle="true"
            aria-expanded={drawerOpen}
            aria-label={drawerOpen ? "收起提交与 PR 面板" : "展开提交与 PR 面板"}
            title={drawerOpen ? "收起面板" : "展开提交说明与 PR 选项"}
            onClick={() => {
              const next = !drawerOpen;
              setDrawerOpen(next);
              if (next && !commitMessage.trim() && hasChanges) {
                void runAction("suggest");
              }
            }}
            style={{
              width: 22,
              height: 22,
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: drawerOpen ? "var(--bg-hover)" : "transparent",
              color: "var(--text-dim)",
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {drawerOpen ? "▾" : "▸"}
          </button>
        </div>
      </div>

      {drawerNode}

      {statusError && (
        <div
          role="alert"
          style={{
            padding: "4px 6px",
            borderRadius: 4,
            background: "rgba(239, 68, 68, 0.12)",
            color: "#f87171",
            wordBreak: "break-word",
          }}
        >
          {statusError}
        </div>
      )}

      {feedback && (
        <div
          role={feedback.kind === "error" ? "alert" : "status"}
          style={{
            padding: "4px 6px",
            borderRadius: 4,
            background: feedback.kind === "error" ? "rgba(239, 68, 68, 0.12)" : "rgba(34, 197, 94, 0.12)",
            color: feedback.kind === "error" ? "#f87171" : "#4ade80",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
            wordBreak: "break-word",
          }}
        >
          <span>{feedback.text}</span>
          {feedback.url && (
            <a
              href={feedback.url}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "var(--accent)", fontWeight: 600, whiteSpace: "nowrap" }}
            >
              打开 PR
            </a>
          )}
        </div>
      )}
    </div>
  );
}
