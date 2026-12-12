"use client";

import React, { useContext, useEffect, useState } from "react";
import {
  TOP_BAR_ICON_BUTTON_SIZE,
} from "./app-shell-helpers";
import { ToolSafetyModeMenu } from "../ToolSafetyModeMenu";
import { useIsNarrowMobile } from "@/hooks/useIsMobile";
import { useWebUserCapabilities } from "@/hooks/useWebUserCapabilities";
import { OpenSessionContext } from "../open-session-context";
import { BranchNavigator, SettingsShortcuts } from "./AppShellDynamicPanels";
import { SessionUsageSummary } from "../SessionUsageSummary";
import type { TerminalTab } from "../terminal-tab-state";
import type { TopbarOverflowMenuItem } from "./TopbarOverflowMenu";
import type { TopbarOverflowItemId } from "./topbar-overflow";

interface ToolbarHandoffSourceMeta {
  handoffFromSessionId: string;
  handoffFromTitle: string;
}

const HANDOFF_SOURCE_STORAGE_PREFIX = "pi-web:handoff-source:";
const HANDOFF_SOURCE_EVENT = "pi-web:handoff-source-updated";

function readToolbarHandoffMeta(sessionId: string): ToolbarHandoffSourceMeta | null {
  if (typeof window === "undefined" || !sessionId) return null;
  try {
    const raw = window.sessionStorage.getItem(`${HANDOFF_SOURCE_STORAGE_PREFIX}${sessionId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ToolbarHandoffSourceMeta>;
    if (typeof parsed?.handoffFromSessionId === "string" && parsed.handoffFromSessionId) {
      return {
        handoffFromSessionId: parsed.handoffFromSessionId,
        handoffFromTitle: typeof parsed.handoffFromTitle === "string" && parsed.handoffFromTitle
          ? parsed.handoffFromTitle
          : parsed.handoffFromSessionId,
      };
    }
  } catch {
    // Ignore storage read errors.
  }
  return null;
}

function HandoffToolbarCluster({
  sessionId,
  sessionTitle,
  transient,
  mobile,
}: {
  sessionId?: string;
  sessionTitle?: string;
  transient?: boolean;
  mobile: boolean;
}) {
  const openSessionInApp = useContext(OpenSessionContext);
  const [sourceMeta, setSourceMeta] = useState<ToolbarHandoffSourceMeta | null>(() => (
    sessionId ? readToolbarHandoffMeta(sessionId) : null
  ));

  useEffect(() => {
    if (!sessionId || transient || sessionId.startsWith("codex:")) {
      setSourceMeta(null);
      return;
    }
    const cached = readToolbarHandoffMeta(sessionId);
    setSourceMeta(cached);
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: unknown; meta?: ToolbarHandoffSourceMeta }>).detail;
      if (detail?.sessionId === sessionId && detail.meta?.handoffFromSessionId) {
        setSourceMeta(detail.meta);
      }
    };
    window.addEventListener(HANDOFF_SOURCE_EVENT, onUpdated);

    const controller = new AbortController();
    if (!cached) {
      void fetch(`/api/sessions/${encodeURIComponent(sessionId)}/handoff?meta=1`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) return;
          const data = await res.json().catch(() => ({})) as { sourceMetadata?: ToolbarHandoffSourceMeta | null };
          const meta = data.sourceMetadata;
          if (!controller.signal.aborted && meta?.handoffFromSessionId) {
            setSourceMeta(meta);
            try {
              window.sessionStorage.setItem(`${HANDOFF_SOURCE_STORAGE_PREFIX}${sessionId}`, JSON.stringify(meta));
            } catch {
              // Ignore private mode storage errors.
            }
          }
        })
        .catch(() => {});
    }

    return () => {
      controller.abort();
      window.removeEventListener(HANDOFF_SOURCE_EVENT, onUpdated);
    };
  }, [sessionId, transient]);

  if (!sessionId || transient || sessionId.startsWith("codex:")) return null;

  const shortSource = sourceMeta?.handoffFromTitle
    ? (sourceMeta.handoffFromTitle.length > 14 ? `${sourceMeta.handoffFromTitle.slice(0, 14)}…` : sourceMeta.handoffFromTitle)
    : "";

  return (
    <>
      {sourceMeta && (
        <button
          type="button"
          data-handoff-source-link="true"
          className={mobile ? undefined : "ow-topbar-btn"}
          title={`返回来源会话：${sourceMeta.handoffFromTitle}`}
          aria-label={`返回来源会话：${sourceMeta.handoffFromTitle}`}
          onClick={() => openSessionInApp?.(sourceMeta.handoffFromSessionId)}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            height: mobile ? "100%" : 24,
            padding: mobile ? "0 6px" : "0 8px",
            borderRadius: mobile ? 0 : 999,
            border: mobile ? "none" : "1px solid var(--ow-border, var(--border))",
            ...(mobile ? { borderRight: "1px solid var(--ow-border, var(--border))" } : {}),
            background: "var(--bg-subtle)",
            color: "var(--text-muted)",
            fontSize: 11,
            cursor: "pointer",
            flexShrink: 0,
            whiteSpace: "nowrap",
          }}
        >
          <span aria-hidden="true">↩</span>
          {!mobile && <span>{shortSource}</span>}
        </button>
      )}
      {!mobile && (
        <>
          <button
            type="button"
            data-handoff-trigger="true"
            className="ow-topbar-btn"
            title="交接新会话 (/handoff)"
            aria-label="交接新会话"
            onClick={() => {
              window.dispatchEvent(new CustomEvent("pi-web:open-handoff-modal", {
                detail: { sessionId, title: sessionTitle },
              }));
            }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: 26,
              height: 26,
              padding: 0,
              borderRadius: 7,
              border: "none",
              background: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 3h6v6" />
              <path d="M10 14 21 3" />
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
            </svg>
          </button>
          <button
            type="button"
            data-share-trigger="true"
            className="ow-topbar-btn"
            title="分享只读链接 (/share)"
            aria-label="分享只读链接"
            onClick={() => {
              window.dispatchEvent(new CustomEvent("pi-web:open-share-modal", {
                detail: { sessionId, title: sessionTitle },
              }));
            }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: 26,
              height: 26,
              padding: 0,
              borderRadius: 7,
              border: "none",
              background: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
              <polyline points="16 6 12 2 8 6" />
              <line x1="12" y1="2" x2="12" y2="15" />
            </svg>
          </button>
        </>
      )}
    </>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useAppShellToolbarRenderers(ctx: any) {
  const isNarrowMobile = useIsNarrowMobile();
  const webUserCaps = useWebUserCapabilities();
  const {
    activeCwd,
    activeExecutionEngine,
    activeFileTabId,
    activeSessionFamily,
    activeSwarmCount,
    activeTopPanel,
    autoNameStatus,
    branchActiveLeafId,
    branchSwitchLocked,
    branchTree,
    chatConnectionId,
    checkpointModal,
    contextUsage,
    debugButtonRef,
    handleAutoName,
    handleBranchLeafChange,
    handleSelectToolSafetyMode,
    handleOpenTerminal,
    handleRightPanelToggle,
    hasSubagentSessions,
    locale,
    mobileToolbarMoreOpen,
    openCheckpointModal,
    openProjectTrustDialog,
    piExecutionReady,
    projectTrust,
    rightPanelOpen,
    selectedSession,
    sessionHasBranches,
    sessionStats,
    setActiveTopPanel,
    setCheckpointModal,
    setMobileToolbarMoreOpen,
    setRightPanelOpen,
    setSwarmInitialId,
    setSwarmPanelOpen,
    showChat,
    swarmPanelOpen,
    tasksSnapshot,
    terminalTabs,
    toggleTopPanel,
    toolSafetyMode,
    toolSafetyUpdating,
    topBarRef,
    translate
  } = ctx;

  const renderProjectTrustWarning = (mobileBanner: boolean) => {
    if (!piExecutionReady || !showChat || !projectTrust?.requiresTrust || projectTrust.trusted) return null;
    return (
      <button
        type="button"
        onClick={openProjectTrustDialog}
        title={translate("trust.resourcesNotLoaded")}
        aria-label={translate("trust.resourcesNotLoaded")}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: mobileBanner ? "flex-start" : "center",
          gap: 6,
          width: mobileBanner ? "100%" : undefined,
          minHeight: mobileBanner ? 32 : undefined,
          height: mobileBanner ? undefined : "100%",
          padding: mobileBanner ? "6px 12px" : "0 12px",
          background: mobileBanner ? "color-mix(in srgb, #d97706 8%, var(--bg-panel))" : "none",
          border: "none",
          borderRight: mobileBanner ? "none" : "1px solid var(--border)",
          borderBottom: mobileBanner ? "1px solid var(--border)" : "none",
          color: "#d97706",
          cursor: "pointer",
          flexShrink: 0,
          fontSize: 11,
          lineHeight: 1.35,
          textAlign: "left",
        }}
        data-mobile-trust-banner={mobileBanner ? "true" : undefined}
      >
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
          style={{ flexShrink: 0 }}
        >
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
          <path d="M12 8v4" />
          <path d="M12 16h.01" />
        </svg>
        <span>{translate("trust.resourcesNotLoaded")}</span>
      </button>
    );
  };

  const getTitleActionMeta = () => {
    // 上下文压缩后当前消息可能不再包含 user 消息，需同时参考会话文件的消息总数。
    const hasMessages = Boolean(
      selectedSession
      && ((sessionStats?.userMessages ?? 0) > 0 || selectedSession.messageCount > 0),
    );
    const unsupportedCodexAutoName = selectedSession?.id.startsWith("codex:") === true;
    const disabled = !selectedSession || selectedSession.transient || !hasMessages || autoNameStatus.kind === "naming" || unsupportedCodexAutoName;
    const isSuccess = autoNameStatus.kind === "success";
    const isError = autoNameStatus.kind === "error";
    const label = autoNameStatus.kind === "naming"
      ? translate("title.generating")
      : isSuccess
        ? translate("title.updated")
        : isError
          ? translate("title.failed")
          : translate("title.generate");
    const title = !selectedSession || selectedSession.transient
      ? translate("title.unsaved")
      : !hasMessages
        ? translate("title.noMessages")
        : unsupportedCodexAutoName
          ? "Codex 会话暂不支持自动命名"
          : isError
            ? autoNameStatus.message
            : translate("title.generateSession");
    return { disabled, isSuccess, isError, label, title };
  };

  const renderTitleIcon = () => {
    const { isSuccess } = getTitleActionMeta();
    if (autoNameStatus.kind === "naming") {
      return (
        <svg className="animate-spin" width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" opacity="0.25" />
          <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    }
    if (isSuccess) {
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      );
    }
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m15 4 5 5L7 22l-5-5Z" />
        <path d="m14 5 5 5" />
        <path d="M6 4V2M5 3H3M19 19v3M17.5 20.5h3" />
      </svg>
    );
  };

  const renderTitleActionButton = (mobile: boolean) => {
    if (!mobile && !showChat) return null;
    const { disabled, isSuccess, isError, label, title } = getTitleActionMeta();
    return (
      <button
        type="button"
        onClick={() => {
          void handleAutoName();
          if (mobile && isNarrowMobile) setMobileToolbarMoreOpen(true);
        }}
        disabled={disabled}
        title={title}
        aria-label={label}
        className={mobile ? undefined : "ow-topbar-btn"}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: mobile ? "100%" : 28, padding: mobile ? 0 : "0 10px",
          background: "none", border: "none",
          borderRadius: mobile ? 0 : 8,
          ...(mobile ? { borderRight: "1px solid var(--ow-border, var(--border))" } : {}),
          color: isError ? "#dc2626" : isSuccess ? "var(--text)" : disabled ? "var(--text-dim)" : "var(--text-muted)",
          cursor: disabled ? "not-allowed" : "pointer",
          opacity: disabled && autoNameStatus.kind !== "naming" ? 0.45 : 1,
          flexShrink: 0, fontSize: 11.5, whiteSpace: "nowrap",
          transition: "color 0.14s, background-color 0.14s, opacity 0.14s",
        }}
        data-mobile-toolbar-action={mobile ? "name" : undefined}
      >
        {renderTitleIcon()}
        {!mobile && <span>{label}</span>}
      </button>
    );
  };

  const tasksBadgeCount = typeof tasksSnapshot?.badgeCount === "number"
    ? tasksSnapshot.badgeCount
    : activeSwarmCount;
  const tasksWaitingCount = tasksSnapshot?.counts?.waitingDecision ?? 0;
  const tasksReviewCount = tasksSnapshot?.counts?.needsReview ?? 0;
  const tasksRunningCount = tasksSnapshot?.counts?.running ?? 0;

  const renderTasksButton = (mobile: boolean) => {
    const open = activeTopPanel === "tasks"
      || activeTopPanel === "agents"
      || activeTopPanel === "codex-subagents"
      || activeTopPanel === "swarm";
    const fullLabel = locale === "zh-TW" ? "任務與協作" : locale.startsWith("zh") ? "任务与协作" : "Tasks & Collab";
    const shortLabel = locale === "zh-TW" ? "任務" : locale.startsWith("zh") ? "任务" : "Tasks";
    const showLabel = !mobile && (open || tasksBadgeCount > 0);
    const badgeColor = tasksWaitingCount > 0
      ? "#d97706"
      : tasksRunningCount > 0
        ? "var(--accent)"
        : tasksReviewCount > 0
          ? "#16a34a"
          : "var(--text)";
    const badgeBg = tasksWaitingCount > 0
      ? "color-mix(in srgb, #f59e0b 16%, var(--bg-panel))"
      : tasksRunningCount > 0
        ? "color-mix(in srgb, var(--accent) 14%, var(--bg-panel))"
        : tasksReviewCount > 0
          ? "color-mix(in srgb, #22c55e 14%, var(--bg-panel))"
          : "var(--ow-selected, var(--bg-selected))";
    return (
      <button
        type="button"
        data-topbar-panel-trigger="tasks"
        data-tasks-idle={tasksBadgeCount === 0 && !open ? "true" : "false"}
        data-mobile-toolbar-action={mobile ? "tasks" : undefined}
        onClick={(event) => toggleTopPanel("tasks", false, event.currentTarget)}
        title={fullLabel}
        aria-label={tasksBadgeCount > 0 ? `${fullLabel} (${tasksBadgeCount})` : fullLabel}
        aria-pressed={open}
        className={mobile ? undefined : `ow-topbar-btn${open ? " is-active" : ""}`}
        style={{
          position: "relative",
          marginLeft: 0,
          display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: mobile ? "100%" : 28,
          padding: mobile ? 0 : showLabel ? "0 9px" : "0 7px",
          background: open ? "var(--ow-selected, var(--bg-selected))" : "none",
          border: "none",
          borderRadius: mobile ? 0 : 8,
          ...(mobile ? { borderRight: "1px solid var(--ow-border, var(--border))" } : {}),
          color: open ? "var(--text)" : tasksBadgeCount > 0 ? badgeColor : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, fontSize: 11.5, whiteSpace: "nowrap",
          transition: "color 0.14s, background-color 0.14s",
        }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="5" r="2.5" /><circle cx="5" cy="18" r="2.5" /><circle cx="19" cy="18" r="2.5" />
          <path d="M10.7 7.1 6.3 15.8M13.3 7.1l4.4 8.7M7.5 18h9" />
        </svg>
        {showLabel && <span>{shortLabel}</span>}
        {tasksBadgeCount > 0 && (
          <span
            data-topbar-tasks-badge="true"
            aria-hidden="true"
            style={{
              minWidth: 16, height: 15, padding: "0 5px", display: "grid", placeItems: "center",
              borderRadius: 999,
              background: badgeBg,
              border: `1px solid ${tasksWaitingCount > 0 || tasksReviewCount > 0 ? badgeColor : "var(--ow-border, transparent)"}`,
              color: badgeColor,
              fontSize: 10, fontWeight: 600, lineHeight: 1, fontVariantNumeric: "tabular-nums",
              ...(mobile ? { position: "absolute", top: 2, right: 2, minWidth: 13, height: 13, padding: "0 3px", fontSize: 9 } : {}),
            }}
          >
            {tasksBadgeCount}
          </span>
        )}
      </button>
    );
  };

  const renderBranchesButton = (mobile: boolean) => {
    if ((!mobile && !showChat) || !piExecutionReady || !sessionHasBranches) return null;
    if (mobile) {
      return (
        <button
          type="button"
          data-topbar-panel-trigger="branches"
          onClick={(event) => toggleTopPanel("branches", false, event.currentTarget)}
          title={translate("i18n.branches")}
          aria-label={translate("i18n.branches")}
          aria-pressed={activeTopPanel === "branches"}
          style={{
            display: "flex", alignItems: "center", justifyContent: "center",
            width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
            background: activeTopPanel === "branches" ? "var(--bg-selected)" : "none",
            border: "none",
            borderTop: activeTopPanel === "branches" ? "2px solid var(--accent)" : "2px solid transparent",
            borderRight: "1px solid var(--border)",
            color: activeTopPanel === "branches" ? "var(--text)" : "var(--text-muted)",
            cursor: "pointer", flexShrink: 0,
          }}
          data-mobile-toolbar-action="branches"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: branchTree.length > 0 ? "var(--accent)" : "var(--text-dim)" }} aria-hidden="true">
            <line x1="6" y1="3" x2="6" y2="15" />
            <circle cx="18" cy="6" r="3" />
            <circle cx="6" cy="18" r="3" />
            <path d="M18 9a9 9 0 0 1-9 9" />
          </svg>
        </button>
      );
    }
    return (
      <BranchNavigator
        mode="trigger"
        tree={branchTree}
        activeLeafId={branchActiveLeafId}
        onLeafChange={handleBranchLeafChange}
        locked={branchSwitchLocked}
        inline
        containerRef={topBarRef}
        open={activeTopPanel === "branches"}
        onToggle={(anchorEl) => toggleTopPanel("branches", false, anchorEl)}
        hasSession
      />
    );
  };

  const renderChatToolbarActions = (mobile: boolean) => {
    if (!mobile && !showChat) return null;
    return (
      <div style={{ display: "flex", alignItems: "center", gap: mobile ? 0 : 2, height: "100%" }}>
        {renderTitleActionButton(mobile)}
        {renderBranchesButton(mobile)}
      </div>
    );
  };

  const renderSessionStatsButton = (mobile: boolean) => {
    if (!showChat || activeExecutionEngine === "codex") return null;
    const summaryEl = <SessionUsageSummary mobile={mobile} covered={false} pushRight={false}
      active={activeTopPanel === "session"} locale={locale} onClick={(event) => toggleTopPanel("session", false, event?.currentTarget ?? null)}
      usage={{contextUsage,tokens:sessionStats?.tokenUsageAvailable===false?null:sessionStats?.tokens??null}}
      contextUsageUnavailableReason={sessionStats?.sessionId === selectedSession?.id ? sessionStats?.contextUsageUnavailableReason : undefined}
      cost={sessionStats?.cost??0}/>;
    if (mobile) {
      return (
        <>
          <HandoffToolbarCluster
            sessionId={selectedSession?.id}
            sessionTitle={selectedSession?.name || selectedSession?.firstMessage}
            transient={selectedSession?.transient}
            mobile
          />
          {summaryEl}
        </>
      );
    }
    return (
      <div style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
        <HandoffToolbarCluster
          sessionId={selectedSession?.id}
          sessionTitle={selectedSession?.name || selectedSession?.firstMessage}
          transient={selectedSession?.transient}
          mobile={false}
        />
        {summaryEl}
      </div>
    );
  };

  const renderTerminalButton = (mobile: boolean) => {
    if (!piExecutionReady || !activeCwd || (webUserCaps.loaded && !webUserCaps.permissions.allowTerminal)) return null;
    const activeTerminalTab = rightPanelOpen
      ? terminalTabs.find((tab: TerminalTab) => tab.id === activeFileTabId && tab.cwd === activeCwd)
      : undefined;
    const open = Boolean(activeTerminalTab);
    const fullLabel = translate("terminal.open");
    const shortLabel = translate("terminal.title");
    return (
      <button
        type="button"
        onClick={() => {
          setActiveTopPanel(null);
          if (mobile) setMobileToolbarMoreOpen(false);
          if (open) {
            setRightPanelOpen(false);
          } else {
            handleOpenTerminal(activeCwd);
          }
        }}
        title={fullLabel}
        aria-label={fullLabel}
        aria-pressed={open}
        data-terminal-trigger="true"
        data-mobile-toolbar-action={mobile ? "terminal" : undefined}
        className={mobile ? undefined : `ow-topbar-btn${open ? " is-active" : ""}`}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: mobile ? "100%" : 28, padding: mobile ? 0 : "0 9px",
          background: open ? "var(--ow-selected, var(--bg-selected))" : "none",
          border: "none",
          borderRadius: mobile ? 0 : 8,
          ...(mobile ? { borderRight: "1px solid var(--ow-border, var(--border))" } : {}),
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, fontSize: 11.5, whiteSpace: "nowrap",
          transition: "color 0.14s, background-color 0.14s",
        }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="4 17 10 11 4 5" />
          <line x1="12" y1="19" x2="20" y2="19" />
        </svg>
        {!mobile && <span>{shortLabel}</span>}
      </button>
    );
  };

  const renderCheckpointButton = (mobile: boolean) => {
    if (!showChat || activeExecutionEngine === "codex") return null;
    const open = activeTopPanel === "checkpoints";
    const fullLabel = locale === "zh-TW" ? "程式碼快照回滾" : locale.startsWith("zh") ? "代码快照回滚" : "Code Checkpoint Rollback";
    const shortLabel = locale === "zh-TW" ? "快照" : locale.startsWith("zh") ? "快照" : "Checkpoints";
    return (
      <button
        type="button"
        data-topbar-panel-trigger="checkpoints"
        onClick={(event) => openCheckpointModal(null, event.currentTarget)}
        title={fullLabel}
        aria-label={fullLabel}
        aria-pressed={open}
        data-checkpoint-trigger="true"
        data-mobile-toolbar-action={mobile ? "checkpoints" : undefined}
        className={mobile ? undefined : `ow-topbar-btn${open ? " is-active" : ""}`}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: mobile ? "100%" : 28, padding: mobile ? 0 : "0 9px",
          background: open ? "var(--ow-selected, var(--bg-selected))" : "none",
          border: "none",
          borderRadius: mobile ? 0 : 8,
          ...(mobile ? { borderRight: "1px solid var(--ow-border, var(--border))" } : {}),
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, fontSize: 11.5, whiteSpace: "nowrap",
          transition: "color 0.14s, background-color 0.14s",
        }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" />
        </svg>
        {!mobile && <span>{shortLabel}</span>}
      </button>
    );
  };

  const renderSafetyModeButton = (mobile: boolean) => {
    if (!piExecutionReady) return null;
    return (
      <ToolSafetyModeMenu
        renderMode="trigger"
        mode={toolSafetyMode}
        updating={toolSafetyUpdating}
        mobile={mobile}
        canManage={!webUserCaps.loaded || webUserCaps.canManage}
        open={activeTopPanel === "safety"}
        onOpenChange={(_next, anchorEl) => {
          toggleTopPanel("safety", false, anchorEl);
        }}
        onSelect={(mode) => {
          void handleSelectToolSafetyMode(mode);
        }}
      />
    );
  };

  const renderDebugButton = (mobile: boolean) => {
    if (!showChat) return null;
    const open = activeTopPanel === "debug";
    return (
      <button
        ref={debugButtonRef}
        type="button"
        data-topbar-panel-trigger="debug"
        onClick={(event) => toggleTopPanel("debug", mobile, event.currentTarget)}
        title={translate("debug.title")}
        aria-label={translate("debug.title")}
        aria-pressed={open}
        data-mobile-toolbar-action={mobile ? "debug" : undefined}
        className={mobile ? undefined : `ow-topbar-btn${open ? " is-active" : ""}`}
        style={{
          marginLeft: 0,
          display: "flex", alignItems: "center", justifyContent: "center",
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : 28, height: mobile ? "100%" : 28, padding: 0,
          background: open ? "var(--ow-selected, var(--bg-selected))" : "none",
          border: "none",
          borderRadius: mobile ? 0 : 8,
          ...(mobile ? { borderRight: "1px solid var(--ow-border, var(--border))" } : {}),
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0,
          transition: "color 0.14s, background-color 0.14s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)"; }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 7a4 4 0 0 1 8 0v2H8V7Z" />
          <path d="M6 12h12v3a6 6 0 0 1-12 0v-3Z" />
          <path d="M12 12v9" />
          <path d="M19 8l-3 2" /><path d="M5 8l3 2" />
          <path d="M20 13h-2" /><path d="M4 13h2" />
          <path d="M19 18l-2-1.5" /><path d="M5 18l2-1.5" />
          <path d="m14 2-1.5 2" /><path d="m10 2 1.5 2" />
        </svg>
      </button>
    );
  };

  const renderMainFileToggle = (mobile: boolean) => {
    return (
      <button
        type="button"
        onClick={handleRightPanelToggle}
        className={mobile ? undefined : `desktop-file-panel-toggle ow-topbar-btn${rightPanelOpen ? " is-active" : ""}`}
        aria-controls="file-panel"
        aria-expanded={rightPanelOpen}
        title={rightPanelOpen ? translate("files.hidePanel") : translate("files.showPanel")}
        aria-label={rightPanelOpen ? translate("files.hidePanel") : translate("files.showPanel")}
        data-mobile-toolbar-file={mobile ? "true" : undefined}
        style={{
          marginLeft: 0,
          display: mobile ? "flex" : "var(--desktop-file-toggle-display, flex)", alignItems: "center", justifyContent: "center",
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : 28, height: mobile ? "100%" : 28, padding: 0,
          background: rightPanelOpen ? "var(--ow-selected, var(--bg-selected))" : "none",
          border: "none", borderRadius: mobile ? 0 : 8,
          ...(mobile ? { borderLeft: "1px solid var(--ow-border, var(--border))" } : {}),
          color: rightPanelOpen ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, transition: "color 0.14s, background-color 0.14s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = rightPanelOpen ? "var(--text)" : "var(--text-muted)"; }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="15" y1="3" x2="15" y2="21" />
        </svg>
      </button>
    );
  };


  const buildOverflowItems = (opts: {
    ids: TopbarOverflowItemId[];
    isMobile: boolean;
    includeNavigation?: boolean;
    mobileNavigationOpen?: boolean;
    onToggleNavigation?: () => void;
    anchorEl: HTMLElement | null;
    gitBranch?: string | null;
    gitChangedCount?: number;
    onCloseOverflow: () => void;
  }): TopbarOverflowMenuItem[] => {
    const items: TopbarOverflowMenuItem[] = [];
    const {
      ids,
      isMobile: mobileMenu,
      includeNavigation = false,
      mobileNavigationOpen = false,
      onToggleNavigation,
      anchorEl,
      gitBranch,
      gitChangedCount = 0,
      onCloseOverflow,
    } = opts;
    const safetyLabels: Record<string, string> = locale === "en"
      ? { read_only: "Read-only", confirm_destructive: "Ask", auto: "Full" }
      : locale === "zh-TW"
        ? { read_only: "只讀模式", confirm_destructive: "幫我批准", auto: "完全訪問權限" }
        : { read_only: "只读模式", confirm_destructive: "帮我批准", auto: "完全访问权限" };
    const ctxPercent = contextUsage?.percent ?? sessionStats?.contextUsage?.percent;

    if (includeNavigation && selectedSession && onToggleNavigation) {
      items.push({
        id: "navigation",
        label: locale === "en" ? "Navigation" : locale === "zh-TW" ? "會話導航" : "会话导航",
        section: "actions",
        active: mobileNavigationOpen,
        dataAttributes: { "data-mobile-toolbar-navigation": "true" },
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 5h16M4 12h10M4 19h7" /><circle cx="18" cy="12" r="3" /><circle cx="15" cy="19" r="2" />
          </svg>
        ),
        onSelect: () => {
          onCloseOverflow();
          onToggleNavigation();
        },
      });
    }
    if (mobileMenu && selectedSession) {
      items.push({
        id: "session-find",
        label: locale === "en" ? "Find in conversation" : locale === "zh-TW" ? "搜尋當前會話" : "搜索当前会话",
        section: "actions",
        dataAttributes: { "data-mobile-toolbar-session-find": "true" },
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
          </svg>
        ),
        onSelect: () => {
          onCloseOverflow();
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("awp:open-session-find"));
          }
        },
      });
      if (activeExecutionEngine !== "codex" && !selectedSession.transient) {
        items.push({
          id: "handoff" as TopbarOverflowItemId,
          label: locale === "en" ? "Hand off session" : "交接新会话",
          section: "actions",
          dataAttributes: { "data-mobile-toolbar-handoff": "true" },
          icon: (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 3h6v6" /><path d="M10 14 21 3" /><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
            </svg>
          ),
          onSelect: () => {
            onCloseOverflow();
            if (typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("pi-web:open-handoff-modal", {
                detail: { sessionId: selectedSession.id, title: selectedSession.name || selectedSession.firstMessage },
              }));
            }
          },
        });
        items.push({
          id: "share" as TopbarOverflowItemId,
          label: locale === "en" ? "Share read-only link" : "分享只读链接",
          section: "actions",
          dataAttributes: { "data-mobile-toolbar-share": "true" },
          icon: (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" /><polyline points="16 6 12 2 8 6" /><line x1="12" y1="2" x2="12" y2="15" />
            </svg>
          ),
          onSelect: () => {
            onCloseOverflow();
            if (typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("pi-web:open-share-modal", {
                detail: { sessionId: selectedSession.id, title: selectedSession.name || selectedSession.firstMessage },
              }));
            }
          },
        });
      }
    }

    for (const id of ids) {
      if (id === "trust") {
        if (!piExecutionReady || !showChat || !projectTrust?.requiresTrust || projectTrust.trusted) continue;
        items.push({
          id: "trust",
          label: translate("trust.resourcesNotLoaded"),
          section: "actions",
          warning: true,
          icon: (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" /><path d="M12 8v4" /><path d="M12 16h.01" />
            </svg>
          ),
          onSelect: () => {
            onCloseOverflow();
            openProjectTrustDialog();
          },
        });
      } else if (id === "title") {
        if (!showChat && !mobileMenu) continue;
        const { disabled, isSuccess, label, title } = getTitleActionMeta();
        items.push({
          id: "title",
          label,
          title,
          section: "actions",
          disabled,
          active: isSuccess,
          dataAttributes: { "data-mobile-toolbar-action": mobileMenu ? "name" : undefined },
          icon: renderTitleIcon(),
          onSelect: () => {
            onCloseOverflow();
            void handleAutoName();
          },
        });
      } else if (id === "terminal") {
        if (!piExecutionReady || !activeCwd || (webUserCaps.loaded && !webUserCaps.permissions.allowTerminal)) continue;
        const activeTerminalTab = rightPanelOpen
          ? terminalTabs.find((tab: TerminalTab) => tab.id === activeFileTabId && tab.cwd === activeCwd)
          : undefined;
        const open = Boolean(activeTerminalTab);
        items.push({
          id: "terminal",
          label: translate("terminal.title"),
          title: translate("terminal.open"),
          section: "actions",
          active: open,
          dataAttributes: {
            "data-terminal-trigger": "true",
            "data-mobile-toolbar-action": mobileMenu ? "terminal" : undefined,
          },
          icon: (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" />
            </svg>
          ),
          onSelect: () => {
            onCloseOverflow();
            setActiveTopPanel(null);
            if (open) setRightPanelOpen(false);
            else handleOpenTerminal(activeCwd);
          },
        });
      } else if (id === "tasks") {
        const shortLabel = locale === "zh-TW" ? "任務與協作" : locale.startsWith("zh") ? "任务与协作" : "Tasks & Collab";
        items.push({
          id: "tasks",
          label: shortLabel,
          title: shortLabel,
          section: "panels",
          opensPanel: true,
          active: activeTopPanel === "tasks" || activeTopPanel === "agents" || activeTopPanel === "codex-subagents" || activeTopPanel === "swarm",
          badge: tasksBadgeCount > 0 ? String(tasksBadgeCount) : null,
          dataAttributes: {
            "data-topbar-panel-trigger": "tasks",
            "data-mobile-toolbar-action": mobileMenu ? "tasks" : undefined,
          },
          icon: (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="5" r="2.5" /><circle cx="5" cy="18" r="2.5" /><circle cx="19" cy="18" r="2.5" />
              <path d="M10.7 7.1 6.3 15.8M13.3 7.1l4.4 8.7M7.5 18h9" />
            </svg>
          ),
          onSelect: () => {
            onCloseOverflow();
            setSwarmInitialId(null);
            toggleTopPanel("tasks", false, anchorEl);
          },
        });
      } else if (id === "branches") {
        if ((!mobileMenu && !showChat) || !piExecutionReady || !sessionHasBranches) continue;
        items.push({
          id: "branches",
          label: translate("i18n.branches"),
          section: "panels",
          opensPanel: true,
          active: activeTopPanel === "branches",
          dataAttributes: {
            "data-topbar-panel-trigger": "branches",
            "data-mobile-toolbar-action": mobileMenu ? "branches" : undefined,
          },
          icon: (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="6" y1="3" x2="6" y2="15" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" />
            </svg>
          ),
          onSelect: () => {
            onCloseOverflow();
            toggleTopPanel("branches", false, anchorEl);
          },
        });
      } else if (id === "checkpoints") {
        if (!showChat || activeExecutionEngine === "codex") continue;
        const shortLabel = locale === "zh-TW" ? "快照" : locale.startsWith("zh") ? "快照" : "Checkpoints";
        const fullLabel = locale === "zh-TW" ? "程式碼快照回滾" : locale.startsWith("zh") ? "代码快照回滚" : "Code Checkpoint Rollback";
        items.push({
          id: "checkpoints",
          label: shortLabel,
          title: fullLabel,
          section: "panels",
          opensPanel: true,
          active: activeTopPanel === "checkpoints",
          dataAttributes: {
            "data-topbar-panel-trigger": "checkpoints",
            "data-checkpoint-trigger": "true",
            "data-mobile-toolbar-action": mobileMenu ? "checkpoints" : undefined,
          },
          icon: (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" />
            </svg>
          ),
          onSelect: () => {
            onCloseOverflow();
            openCheckpointModal(null, anchorEl);
          },
        });
      } else if (id === "git") {
        if (!activeCwd || chatConnectionId) continue;
        items.push({
          id: "git",
          label: locale === "en" ? "Git Delivery" : "Git 交付",
          section: "panels",
          opensPanel: true,
          active: activeTopPanel === "git",
          badge: gitBranch ? (gitChangedCount > 0 ? `${gitBranch} · ${gitChangedCount}` : gitBranch) : null,
          dataAttributes: { "data-topbar-panel-trigger": "git" },
          icon: (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" /><line x1="3" y1="12" x2="9" y2="12" /><line x1="15" y1="12" x2="21" y2="12" />
            </svg>
          ),
          onSelect: () => {
            onCloseOverflow();
            toggleTopPanel("git", false, anchorEl);
          },
        });
      } else if (id === "safety") {
        if (!piExecutionReady) continue;
        items.push({
          id: "safety",
          label: locale === "en" ? "Tool Safety" : "安全权限",
          section: "panels",
          opensPanel: true,
          active: activeTopPanel === "safety",
          badge: safetyLabels[toolSafetyMode] ?? null,
          dataAttributes: {
            "data-topbar-panel-trigger": "safety",
            "data-mobile-toolbar-action": mobileMenu ? "safety-mode" : undefined,
          },
          icon: (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
            </svg>
          ),
          onSelect: () => {
            onCloseOverflow();
            toggleTopPanel("safety", false, anchorEl);
          },
        });
      } else if (id === "debug") {
        if (!showChat) continue;
        items.push({
          id: "debug",
          label: translate("debug.title"),
          section: "panels",
          opensPanel: true,
          active: activeTopPanel === "debug",
          dataAttributes: {
            "data-topbar-panel-trigger": "debug",
            "data-mobile-toolbar-action": mobileMenu ? "debug" : undefined,
          },
          icon: (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8 7a4 4 0 0 1 8 0v2H8V7Z" />
              <path d="M6 12h12v3a6 6 0 0 1-12 0v-3Z" />
              <path d="M12 12v9" />
              <path d="M19 8l-3 2" /><path d="M5 8l3 2" />
            </svg>
          ),
          onSelect: () => {
            onCloseOverflow();
            toggleTopPanel("debug", false, anchorEl);
          },
        });
      } else if (id === "session") {
        if (!showChat || activeExecutionEngine === "codex") continue;
        items.push({
          id: "session",
          label: translate("session.infoSection"),
          section: "panels",
          opensPanel: true,
          active: activeTopPanel === "session",
          badge: typeof ctxPercent === "number" ? `${ctxPercent.toFixed(0)}%` : null,
          dataAttributes: { "data-topbar-panel-trigger": "session" },
          icon: (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" /><path d="M12 10v6" /><path d="M12 7h.01" />
            </svg>
          ),
          onSelect: () => {
            onCloseOverflow();
            toggleTopPanel("session", false, anchorEl);
          },
        });
      }
    }

    return items;
  };

  return {
    renderProjectTrustWarning,
    renderChatToolbarActions,
    renderTitleActionButton,
    renderTasksButton,
    renderBranchesButton,
    renderSessionStatsButton,
    renderTerminalButton,
    renderCheckpointButton,
    renderSafetyModeButton,
    renderDebugButton,
    renderMainFileToggle,
    buildOverflowItems,
  };
}
