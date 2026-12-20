"use client";

import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { GitDeliveryStatus } from "@/lib/git-delivery-logic";
import { DebugPanelBoundary } from "../DebugPanelBoundary";
import { SessionUsageSummary } from "../SessionUsageSummary";
import { GitDeliveryPanel } from "../GitDeliveryPanel";
import { ToolSafetyModeMenu } from "../ToolSafetyModeMenu";
import { TopbarOverflowButton, TopbarOverflowMenu } from "./TopbarOverflowMenu";
import type { TopbarOverflowItemId } from "./topbar-overflow";
import { useWebUserCapabilities } from "@/hooks/useWebUserCapabilities";
import { useIsMobile } from "@/hooks/useIsMobile";
import { formatCompactTokens } from "@/lib/format-tokens";
import { formatPostCompactionEstimateNote } from "@/lib/post-compaction-context";
import { reconcileSubagentStatus } from "@/lib/subagent-session-snapshot";
import { SUBAGENTS_WORK_TAB_ID, SWARM_WORK_TAB_ID } from "@/lib/live-work-tabs";
import { TopbarLiveWorkIndicators } from "./TopbarLiveWorkIndicators";
import { getEngineCapabilities } from "@/lib/execution-engine-capabilities";
import {
  type SessionCopyField,
  AGENT_PANEL_WIDTH,
  TOP_BAR_ICON_BUTTON_SIZE,
  hasSessionBranches,
} from "./app-shell-helpers";
import {
  AgentSessionPanel,
  BranchNavigator,
  CheckpointRollbackModal,
  DebugPanel,
  UnifiedTasksPopover,
} from "./AppShellDynamicPanels";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const AppShellTopBar = memo(function AppShellTopBar({ ctx }: { ctx: any }) {
  const isMobile = useIsMobile();
  const webUserCaps = useWebUserCapabilities();
  const {
    activeCwd,
    activeExecutionEngine,
    chatConnectionId,
    checkpointModal,
    ensureActiveSessionForSwarm,
    explorerRefreshKey,
    handleExplorerRefresh,
    handleOpenSession,
    hydrateSelectedSession,
    openGitDiffModal,
    setActiveSwarmCount,
    setCheckpointBusy,
    setCheckpointModal,
    setExplorerRefreshKey,
    setRefreshKey,
    setSessionRefreshKey,
    setSwarmInitialId,
    swarmInitialId,
    activeSessionFamily,
    activeSwarmCount,
    activeTopPanel,
    branchActiveLeafId,
    branchSwitchLocked,
    branchTree,
    closeDebugPanel,
    codexInitialAgentId,
    contextUsage,
    copiedSessionField,
    debugSnapshotReaderRef,
    handleBranchLeafChange,
    handleCopySessionField,
    handleMobileNavigationOpenChange,
    handleMobileToolbarMoreToggle,
    handleSelectSession,
    handleSelectToolSafetyMode,
    handleSidebarToggle,
    locale,
    mobileNavigationOpen,
    mobileToolbarMoreOpen,
    mobileToolbarRef,
    openCodexSubagentsPanel,
    openSwarmPanel,
    openSwarmWorkTab,
    openSubagentsWorkTab,
    swarmWorkTabOpen,
    subagentsWorkTabOpen,
    activeFileTabId,
    overflowMenuRect,
    overflowMenuRef,
    overflowTriggerRef,
    parentSession,
    piExecutionReady,
    projectTrust,
    refreshTasksNow,
    renderBranchesButton,
    renderChatToolbarActions,
    renderCheckpointButton,
    renderDebugButton,
    renderMainFileToggle,
    renderProjectTrustWarning,
    renderSafetyModeButton,
    renderSessionStatsButton,
    renderTasksButton,
    renderTerminalButton,
    renderTitleActionButton,
    buildOverflowItems,
    rightPanelOpen,
    runningSessionIds,
    selectedSession,
    sessionHasBranches,
    sessionStats,
    sessionsWithSelection,
    setActiveTopPanel,
    setMobileToolbarMoreOpen,
    setSwarmBoardsFromPanel,
    setSwarmInitialCreate,
    showChat,
    sidebarOpen,
    swarmBoardsCount,
    swarmInitialCreate,
    tasksLoading,
    tasksSnapshot,
    toggleTopPanel,
    toolSafetyMode,
    toolSafetyUpdating,
    topBarRef,
    topPanelPos,
    topbarGitVisible = false,
    translate
  } = ctx;

  const fallbackBarRef = useRef<HTMLDivElement | null>(null);
  const leftFixedRef = useRef<HTMLDivElement | null>(null);
  const rightToggleRef = useRef<HTMLDivElement | null>(null);
  const localOverflowTriggerRef = useRef<HTMLButtonElement | null>(null);
  const localOverflowMenuRef = useRef<HTMLDivElement | null>(null);
  const resolvedOverflowTriggerRef = overflowTriggerRef ?? localOverflowTriggerRef;
  const resolvedOverflowMenuRef = overflowMenuRef ?? localOverflowMenuRef;
  const [lastGitStatus, setLastGitStatus] = useState<GitDeliveryStatus | null>(null);
  const prevGitCwdRef = useRef(activeCwd);
  if (prevGitCwdRef.current !== activeCwd) {
    prevGitCwdRef.current = activeCwd;
    if (lastGitStatus !== null) setLastGitStatus(null);
  }
  const [gitSummary, setGitSummary] = useState<{ branch: string | null; changedCount: number } | null>(null);

  const handleGitStatusChange = useCallback((next: GitDeliveryStatus | null) => {
    if (next) {
      setLastGitStatus(next);
    }
    setGitSummary((prev) => {
      if (!next || !next.isGitRepository) return null;
      const changedCount = (next.stagedCount ?? 0) + (next.unstagedCount ?? 0) + (next.untrackedCount ?? 0);
      if (prev && prev.branch === next.branch && prev.changedCount === changedCount) return prev;
      return { branch: next.branch, changedCount };
    });
  }, []);

  const engineCaps = getEngineCapabilities(selectedSession?.id ?? activeExecutionEngine, activeExecutionEngine);
  const canRenderTrust = Boolean(piExecutionReady && showChat && projectTrust?.requiresTrust && !projectTrust.trusted);
  const canRenderBranches = Boolean(showChat && piExecutionReady && engineCaps.supportsBranches && sessionHasBranches);
  const canRenderTerminal = Boolean((piExecutionReady || engineCaps.supportsTerminal) && engineCaps.supportsTerminal && activeCwd && (!webUserCaps.loaded || webUserCaps.permissions.allowTerminal));
  const canRenderSessionStats = Boolean(showChat && engineCaps.supportsSessionStats);
  const canRenderCheckpoints = Boolean(showChat && piExecutionReady && engineCaps.supportsCheckpoints);
  const canRenderGit = Boolean(topbarGitVisible && activeCwd && !chatConnectionId);
  const canRenderHandoff = Boolean(selectedSession && piExecutionReady && engineCaps.supportsHandoff && !selectedSession.transient);
  const canRenderShare = Boolean(selectedSession && engineCaps.supportsShare && (piExecutionReady || engineCaps.engine === "acp") && !selectedSession.transient);

  useEffect(() => {
    if (!canRenderGit) {
      setGitSummary(null);
      if (activeTopPanel === "git") setActiveTopPanel(null);
    }
  }, [canRenderGit, activeTopPanel, setActiveTopPanel]);

  const tasksBadgeCount = typeof tasksSnapshot?.badgeCount === "number"
    ? tasksSnapshot.badgeCount
    : activeSwarmCount;

  const liveSwarmCount = useMemo(() => {
    const items = Array.isArray(tasksSnapshot?.activeItems) ? tasksSnapshot.activeItems : [];
    return items.filter((item: { kind?: string; status?: string }) =>
      item.kind === "swarm_board"
      && (item.status === "running" || item.status === "waiting_decision" || item.status === "needs_review")).length;
  }, [tasksSnapshot]);

  const liveSubagentCount = useMemo(() => {
    const ids = new Set<string>();
    for (const session of Array.isArray(sessionsWithSelection) ? sessionsWithSelection : []) {
      if (session.relation?.kind !== "subagent") continue;
      const running = Boolean(runningSessionIds?.has?.(session.id));
      const status = reconcileSubagentStatus(session.relation.status, running ? "running" : null);
      const reportedActive = session.relation.status === "queued" || session.relation.status === "starting";
      if (running || status === "running" || status === "starting" || status === "queued" || reportedActive) {
        ids.add(`pi:${session.id}`);
      }
    }
    const items = Array.isArray(tasksSnapshot?.activeItems) ? tasksSnapshot.activeItems : [];
    (items as Array<{ id?: string; kind?: string; status?: string }>).forEach((item, index) => {
      if ((item.kind === "codex_subagent" || item.kind === "acp_subagent") && item.status === "running") {
        ids.add(item.id || `${item.kind}:active-${index}`);
      }
    });
    return ids.size;
  }, [runningSessionIds, sessionsWithSelection, tasksSnapshot]);

  const swarmCurrent = Boolean(swarmWorkTabOpen && rightPanelOpen && activeFileTabId === SWARM_WORK_TAB_ID);
  const subagentsCurrent = Boolean(subagentsWorkTabOpen && rightPanelOpen && activeFileTabId === SUBAGENTS_WORK_TAB_ID);

  const closeOverflow = useCallback(() => {
    setMobileToolbarMoreOpen?.(false);
  }, [setMobileToolbarMoreOpen]);

  const mobileCandidateIds: TopbarOverflowItemId[] = [
    ...(canRenderTrust ? ["trust" as const] : []),
    "title",
    ...(canRenderTerminal ? ["terminal" as const] : []),
    ...(canRenderBranches ? ["branches" as const] : []),
    ...(tasksBadgeCount > 0 ? [] : ["tasks" as const]),
    ...(canRenderCheckpoints ? ["checkpoints" as const] : []),
    ...(canRenderGit ? ["git" as const] : []),
    ...(piExecutionReady ? ["safety" as const] : []),
    ...(showChat ? ["debug" as const] : []),
    ...(canRenderHandoff ? ["handoff" as const] : []),
    ...(canRenderShare ? ["share" as const] : []),
    ...(canRenderSessionStats ? ["session" as const] : []),
  ];

  // Desktop ⋮ menu holds the secondary action/panel controls right beside the file panel toggle.
  const desktopMenuIds: TopbarOverflowItemId[] = [
    ...(showChat ? ["title" as const] : []),
    "tasks",
    ...(canRenderCheckpoints ? ["checkpoints" as const] : []),
    ...(canRenderTerminal ? ["terminal" as const] : []),
    ...(showChat ? ["debug" as const] : []),
    ...(canRenderHandoff ? ["handoff" as const] : []),
    ...(canRenderShare ? ["share" as const] : []),
  ];

  const overflowItems = typeof buildOverflowItems === "function"
    ? buildOverflowItems({
        ids: isMobile ? mobileCandidateIds : desktopMenuIds,
        isMobile,
        includeNavigation: isMobile,
        mobileNavigationOpen,
        onToggleNavigation: () => handleMobileNavigationOpenChange(!mobileNavigationOpen),
        anchorEl: resolvedOverflowTriggerRef.current,
        gitBranch: gitSummary?.branch ?? null,
        gitChangedCount: gitSummary?.changedCount ?? 0,
        onCloseOverflow: closeOverflow,
      })
    : [];
  return (
    <>
        <div ref={fallbackBarRef} className="ag-topbar-bar" style={{ display: "flex", alignItems: "center", gap: isMobile ? 0 : 2, paddingInline: isMobile ? 0 : 10, position: "relative", minWidth: 0, overflow: "hidden", borderBottom: isMobile ? "1px solid var(--ow-border, var(--border))" : "none", height: isMobile ? "calc(36px + env(safe-area-inset-top))" : "calc(40px + env(safe-area-inset-top))", paddingTop: "env(safe-area-inset-top)" }}>
          <div ref={leftFixedRef} style={{ display: "inline-flex", alignItems: "center", flexShrink: 0, height: isMobile ? "100%" : undefined }}>
            <button
              onClick={handleSidebarToggle}
              title={sidebarOpen ? translate("sidebar.hide") : translate("sidebar.show")}
              aria-label={sidebarOpen ? translate("sidebar.hide") : translate("sidebar.show")}
              className={isMobile ? undefined : "ow-topbar-btn"}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center",
                width: isMobile ? TOP_BAR_ICON_BUTTON_SIZE : 28,
                height: isMobile ? TOP_BAR_ICON_BUTTON_SIZE : 28,
                padding: 0,
                background: "none",
                border: "none",
                borderRadius: isMobile ? 0 : 8,
                ...(isMobile ? { borderRight: "1px solid var(--ow-border, var(--border))" } : {}),
                color: "var(--text-muted)", cursor: "pointer", flexShrink: 0,
                transition: "color 0.14s, background-color 0.14s",
              }}
            >
              {sidebarOpen ? (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="9" y1="3" x2="9" y2="21" />
                </svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" />
                </svg>
              )}
            </button>
          </div>

          {isMobile ? (
            <div
              ref={mobileToolbarRef}
              data-mobile-toolbar="true"
              style={{
                position: "relative",
                display: "flex",
                alignItems: "stretch",
                flex: 1,
                minWidth: 0,
                height: "100%",
              }}
            >
              {renderSessionStatsButton(true)}
              <TopbarLiveWorkIndicators
                mobile
                swarmCount={liveSwarmCount}
                subagentCount={liveSubagentCount}
                locale={locale}
                swarmCurrent={swarmCurrent}
                subagentsCurrent={subagentsCurrent}
                onOpenSwarm={() => {
                  if (typeof openSwarmWorkTab === "function") openSwarmWorkTab(null);
                  else openSwarmPanel?.(null);
                }}
                onOpenSubagents={() => {
                  if (typeof openSubagentsWorkTab === "function") openSubagentsWorkTab();
                  else openCodexSubagentsPanel?.(null);
                }}
              />
              {tasksBadgeCount > 0 && typeof renderTasksButton === "function" && renderTasksButton(true)}
              <TopbarOverflowButton
                buttonRef={resolvedOverflowTriggerRef}
                open={Boolean(mobileToolbarMoreOpen)}
                mobile
                title={mobileToolbarMoreOpen ? translate("chat.close") : translate("chat.moreControls")}
                ariaControls="mobile-toolbar-actions"
                onClick={handleMobileToolbarMoreToggle}
              />
              {renderMainFileToggle(true)}
            </div>
          ) : (
            <>
              {renderProjectTrustWarning(false)}
              {typeof renderTitleActionButton === "function"
                ? (
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 2, minWidth: 0, flex: "0 4 auto", overflow: "hidden" }}>
                    {renderTitleActionButton(false)}
                    {renderBranchesButton(false)}
                  </div>
                )
                : renderChatToolbarActions(false)}
              <div style={{ flex: "1 1 0", minWidth: 4 }} />
              {canRenderGit && (
                <div
                  key="git"
                  data-topbar-slot="git"
                  style={{ display: "inline-flex", alignItems: "center", flexShrink: 0 }}
                >
                  <GitDeliveryPanel
                    variant="topbar"
                    cwd={activeCwd}
                    gitFiles={[]}
                    initialStatus={lastGitStatus}
                    refreshToken={explorerRefreshKey}
                    open={activeTopPanel === "git"}
                    topBarBottom={topBarRef?.current ? topBarRef.current.getBoundingClientRect().bottom : null}
                    onStatusChange={handleGitStatusChange}
                    onOpenChange={(next, anchorEl) => {
                      if (next) {
                        toggleTopPanel("git", false, anchorEl);
                      } else {
                        setActiveTopPanel((cur: unknown) => cur === "git" ? null : cur);
                      }
                    }}
                    onDeliveryComplete={handleExplorerRefresh}
                    onOpenDiffReview={openGitDiffModal}
                  />
                </div>
              )}
              <TopbarLiveWorkIndicators
                swarmCount={liveSwarmCount}
                subagentCount={liveSubagentCount}
                locale={locale}
                swarmCurrent={swarmCurrent}
                subagentsCurrent={subagentsCurrent}
                onOpenSwarm={() => {
                  if (typeof openSwarmWorkTab === "function") openSwarmWorkTab(null);
                  else openSwarmPanel?.(null);
                }}
                onOpenSubagents={() => {
                  if (typeof openSubagentsWorkTab === "function") openSubagentsWorkTab();
                  else openCodexSubagentsPanel?.(null);
                }}
              />
              {renderSafetyModeButton(false)}
              {renderSessionStatsButton(false)}
              {overflowItems.length > 0 && (
                <TopbarOverflowButton
                  buttonRef={resolvedOverflowTriggerRef}
                  open={Boolean(mobileToolbarMoreOpen)}
                  hasIndicator={tasksBadgeCount > 0 || activeTopPanel === "tasks" || activeTopPanel === "checkpoints" || activeTopPanel === "debug"}
                  title={mobileToolbarMoreOpen ? translate("chat.close") : translate("chat.moreControls")}
                  ariaControls="ag-topbar-overflow-menu"
                  onClick={handleMobileToolbarMoreToggle}
                />
              )}
              {!rightPanelOpen && (
                <div ref={rightToggleRef} style={{ display: "inline-flex", alignItems: "center", flexShrink: 0 }}>
                  {renderMainFileToggle(false)}
                </div>
              )}
            </>
          )}
          {isMobile && canRenderGit && (
            <GitDeliveryPanel
              variant="topbar"
              hideTrigger
              externalAnchorEl={resolvedOverflowTriggerRef.current}
              cwd={activeCwd}
              gitFiles={[]}
              initialStatus={lastGitStatus}
              refreshToken={explorerRefreshKey}
              open={activeTopPanel === "git"}
              topBarBottom={topBarRef?.current ? topBarRef.current.getBoundingClientRect().bottom : null}
              onStatusChange={handleGitStatusChange}
              onOpenChange={(next, anchorEl) => {
                if (next) {
                  toggleTopPanel("git", false, anchorEl);
                } else {
                  setActiveTopPanel((cur: unknown) => cur === "git" ? null : cur);
                }
              }}
              onDeliveryComplete={handleExplorerRefresh}
              onOpenDiffReview={openGitDiffModal}
            />
          )}
          <TopbarOverflowMenu
            open={Boolean(mobileToolbarMoreOpen)}
            rect={overflowMenuRect}
            items={overflowItems}
            menuId={isMobile ? "mobile-toolbar-actions" : "ag-topbar-overflow-menu"}
            mobile={isMobile}
            ariaLabel={translate("chat.moreControls")}
            menuRef={resolvedOverflowMenuRef}
          />
          {/* Top panel dropdown — shared unified Antigravity popover, strictly one active at a time */}
          {activeTopPanel && activeTopPanel !== "git" && topPanelPos && (() => {
            const unifiedPopover = (
            <div
              data-ag-topbar-popover="true"
              data-ag-topbar-panel={activeTopPanel}
              className="pi-native-menu-motion ag-topbar-popover"
              style={{
                position: "fixed",
                top: topPanelPos.top,
                left: topPanelPos.left,
                width: topPanelPos.width,
                maxHeight: topPanelPos.maxHeight,
                zIndex: 650,
              }}
            >
              {activeTopPanel === "tasks" && tasksSnapshot && (
                <UnifiedTasksPopover
                  snapshot={tasksSnapshot}
                  locale={locale}
                  loading={Boolean(tasksLoading)}
                  selectedSessionId={selectedSession?.id ?? null}
                  isSubagentView={Boolean(selectedSession?.relation?.kind === "subagent")}
                  parentSessionTitle={parentSession?.title ?? null}
                  hasCodexSession={Boolean(selectedSession && activeExecutionEngine === "codex")}
                  hasAcpSession={Boolean(selectedSession && activeExecutionEngine === "acp")}
                  hasSwarmBoards={Boolean((swarmBoardsCount ?? 0) > 0 || activeSwarmCount > 0)}
                  onReturnToParent={parentSession ? () => {
                    setActiveTopPanel(null);
                    const target = Array.isArray(sessionsWithSelection)
                      ? sessionsWithSelection.find((s: { id: string }) => s.id === parentSession.id)
                      : null;
                    if (target && typeof handleSelectSession === "function") handleSelectSession(target);
                    else if (typeof handleOpenSession === "function") void handleOpenSession(parentSession.id);
                  } : undefined}
                  onOpenPiSession={(sessionId: string) => {
                    setActiveTopPanel(null);
                    const target = Array.isArray(sessionsWithSelection)
                      ? sessionsWithSelection.find((s: { id: string }) => s.id === sessionId)
                      : null;
                    if (target && typeof handleSelectSession === "function") handleSelectSession(target);
                    else if (typeof handleOpenSession === "function") void handleOpenSession(sessionId);
                  }}
                  onOpenCodexSubagent={(agentId?: string | null) => {
                    if (typeof openCodexSubagentsPanel === "function") {
                      openCodexSubagentsPanel(agentId ?? null);
                    } else {
                      setActiveTopPanel("codex-subagents");
                    }
                  }}
                  onOpenSwarm={(swarmId?: string | null) => {
                    if (typeof openSwarmPanel === "function") {
                      openSwarmPanel(swarmId ?? null);
                    } else {
                      setSwarmInitialId(swarmId ?? null);
                      setSwarmInitialCreate?.(false);
                      setActiveTopPanel("swarm");
                    }
                  }}
                  onCreateSwarm={() => {
                    if (typeof openSwarmPanel === "function") {
                      openSwarmPanel(null, undefined, { openCreate: true });
                    } else {
                      setSwarmInitialId(null);
                      setSwarmInitialCreate?.(true);
                      setActiveTopPanel("swarm");
                    }
                  }}
                  onRefresh={() => {
                    void refreshTasksNow?.();
                  }}
                  onClose={() => setActiveTopPanel(null)}
                />
              )}
              {activeTopPanel === "agents" && activeSessionFamily && selectedSession && (
                <AgentSessionPanel
                  embedded
                  rootSession={activeSessionFamily.root}
                  subagents={activeSessionFamily.subagents}
                  selectedSessionId={selectedSession.id}
                  runningSessionIds={runningSessionIds}
                  onSelectSession={handleSelectSession}
                  onClose={() => setActiveTopPanel(null)}
                />
              )}
              {activeTopPanel === "safety" && piExecutionReady && (
                <ToolSafetyModeMenu
                  renderMode="panel"
                  mode={toolSafetyMode}
                  updating={toolSafetyUpdating}
                  canManage={!webUserCaps.loaded || webUserCaps.canManage}
                  onClose={() => setActiveTopPanel(null)}
                  onSelect={(mode) => {
                    void handleSelectToolSafetyMode(mode);
                  }}
                />
              )}
              {activeTopPanel === "branches" && piExecutionReady && sessionHasBranches && (
                <BranchNavigator
                  mode="panel"
                  tree={branchTree}
                  activeLeafId={branchActiveLeafId}
                  onLeafChange={handleBranchLeafChange}
                  locked={branchSwitchLocked}
                  hasSession={showChat}
                  onClose={() => setActiveTopPanel(null)}
                />
              )}
              {activeTopPanel === "checkpoints" && (
                <CheckpointRollbackModal
                  open
                  presentation="topbar"
                  sessionId={selectedSession?.id ?? null}
                  targetTurnId={checkpointModal.targetTurnId}
                  isSessionRunning={Boolean(selectedSession && runningSessionIds.has(selectedSession.id))}
                  onBusyChange={setCheckpointBusy}
                  onClose={() => setCheckpointModal({ open: false, targetTurnId: null })}
                  onRestored={(info: { conversationRewound?: boolean }) => {
                    setExplorerRefreshKey((k: number) => k + 1);
                    if (info.conversationRewound && selectedSession) {
                      setRefreshKey((k: number) => k + 1);
                      setSessionRefreshKey((k: number) => k + 1);
                      hydrateSelectedSession(selectedSession.id);
                    }
                  }}
                />
              )}
              {activeTopPanel === "debug" && (
                <DebugPanelBoundary fallback={translate("debug.failed")}>
                  <DebugPanel
                    embedded
                    readerRef={debugSnapshotReaderRef}
                    selectedSessionId={selectedSession?.id ?? null}
                    sessions={sessionsWithSelection}
                    onClose={closeDebugPanel}
                  />
                </DebugPanelBoundary>
              )}
              {activeTopPanel === "session" && activeExecutionEngine !== "codex" && (
                <div className="session-info-popover" style={{ display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" }}>
                  <div className="ag-topbar-popover-header">
                    <div className="ag-topbar-popover-title">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color: "var(--text-muted)", flexShrink: 0 }}>
                        <circle cx="12" cy="12" r="9" /><path d="M12 10v6" /><path d="M12 7h.01" />
                      </svg>
                      <span>{translate("session.infoSection")}</span>
                    </div>
                    <button
                      type="button"
                      className="ag-topbar-popover-close"
                      onClick={() => setActiveTopPanel(null)}
                      aria-label={translate("chat.close")}
                      title={translate("chat.close")}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" />
                      </svg>
                    </button>
                  </div>
                  <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 16px" }}>
                  {sessionStats ? (() => {
                    const formatDuration = (ms: number) => {
                      if (ms <= 0) return "0s";
                      const totalSec = Math.floor(ms / 1000);
                      const h = Math.floor(totalSec / 3600);
                      const m = Math.floor((totalSec % 3600) / 60);
                      const s = totalSec % 60;
                      if (h > 0) return `${h}h ${m}m`;
                      if (m > 0) return `${m}m ${s}s`;
                      return `${s}s`;
                    };
                    const totalActiveMs = sessionStats.totalActiveMs ?? 0;
                    const ws = selectedSession;
                    const sessionRows = [
                       ...(sessionStats.sessionName ? [{ label: translate("session.name"), value: sessionStats.sessionName, copyField: null }] : []),
                       { label: translate("session.file"), value: sessionStats.sessionFile ?? translate("session.inMemory"), copyField: "file" as const },
                       { label: translate("session.id"), value: sessionStats.sessionId, copyField: "id" as const },
                       ...(totalActiveMs > 0 ? [{ label: translate("session.totalActive"), value: formatDuration(totalActiveMs), copyField: null }] : []),
                    ];
                    const projectRows = [
                      ...(ws ? [{ label: translate("session.projectDir"), value: ws.projectRoot ?? ws.cwd, copyField: "projectDir" as const }] : []),
                      ...(ws?.branch ? [{ label: translate("session.gitBranch"), value: ws.branch, copyField: "gitBranch" as const }] : []),
                      ...(ws?.isWorktree ? [{ label: translate("session.gitWorktree"), value: ws.cwd, copyField: "gitWorktree" as const }] : []),
                    ];
                    const messageRows = [
                       [translate("session.user"), sessionStats.userMessages.toLocaleString(locale)],
                       [translate("session.assistant"), sessionStats.assistantMessages.toLocaleString(locale)],
                       [translate("session.toolCalls"), sessionStats.toolCalls.toLocaleString(locale)],
                       [translate("session.toolResults"), sessionStats.toolResults.toLocaleString(locale)],
                       [translate("session.total"), sessionStats.totalMessages.toLocaleString(locale)],
                    ];
                    const tokenRows = sessionStats.tokenUsageAvailable===false ? [["Token", "待同步"]] : [
                       [translate("session.input"), formatCompactTokens(sessionStats.tokens.input)],
                       [translate("session.output"), formatCompactTokens(sessionStats.tokens.output)],
                       ...(sessionStats.tokens.cacheRead > 0 ? [[translate("session.cacheRead"), formatCompactTokens(sessionStats.tokens.cacheRead)]] : []),
                       ...(sessionStats.tokens.cacheWrite > 0 ? [[translate("session.cacheWrite"), formatCompactTokens(sessionStats.tokens.cacheWrite)]] : []),
                       [translate("session.total"), formatCompactTokens(sessionStats.tokens.total)],
                    ];
                    const ctx = contextUsage ?? sessionStats.contextUsage;
                    const contextUsageUnavailableReason = sessionStats.sessionId === selectedSession?.id
                      ? sessionStats.contextUsageUnavailableReason : undefined;
                    const contextSummary = ctx?.contextWindow
                      ? ctx.tokens !== null
                        ? ctx.postCompaction && ctx.isEstimate
                          ? `~${formatCompactTokens(ctx.tokens)} / ${formatCompactTokens(ctx.contextWindow)}（${ctx.percent !== null ? `${ctx.percent.toFixed(1)}%，` : ""}${formatPostCompactionEstimateNote(ctx.compactedFromTokens)}）`
                          : `${formatCompactTokens(ctx.tokens)} / ${formatCompactTokens(ctx.contextWindow)}${ctx.percent !== null ? ` (${ctx.percent.toFixed(1)}%)` : ""}`
                        : `${ctx.postCompaction ? "已压缩" : "占用未知"} / ${formatCompactTokens(ctx.contextWindow)}${contextUsageUnavailableReason ? `（${contextUsageUnavailableReason}）` : ""}`
                      : contextUsageUnavailableReason;
                    const extraTokenRows = [
                       ...(sessionStats.cost > 0 ? [[translate("session.cost"), `$${sessionStats.cost.toFixed(4)}`]] : []),
                       ...(contextSummary ? [[translate("session.context"), contextSummary]] : []),
                       // Cache hit rate = cache reads / (input + cache writes + cache reads) — the denominator covers all input-class tokens.
                       ...(sessionStats.tokens.cacheRead + sessionStats.tokens.cacheWrite > 0 && sessionStats.tokens.cacheRead + sessionStats.tokens.cacheWrite + sessionStats.tokens.input > 0
                         ? [[translate("session.cacheHitRate"), `${(sessionStats.tokens.cacheRead / (sessionStats.tokens.cacheRead + sessionStats.tokens.cacheWrite + sessionStats.tokens.input) * 100).toFixed(1)}%`]]
                         : []),
                    ];
                    const section = (
                      title: string,
                      sectionRows: string[][],
                      valueAlign: "left" | "right" = "left",
                      compact = false,
                    ) => (
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text)", marginBottom: 6 }}>{title}</div>
                          <div style={{
                            display: "grid",
                            gridTemplateColumns: compact ? "max-content max-content" : "auto minmax(0, 1fr)",
                            columnGap: compact ? 14 : 12,
                            rowGap: 4,
                            justifyContent: compact ? "start" : undefined,
                          }}>
                            {sectionRows.map(([label, value]) => (
                              <div key={`${title}:${label}`} style={{ display: "contents" }}>
                                <div style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{label}</div>
                                <div style={{
                                  color: "var(--text-muted)",
                                  minWidth: 0,
                                  overflowWrap: compact ? "normal" : "anywhere",
                                  textAlign: valueAlign,
                                  whiteSpace: valueAlign === "right" ? "nowrap" : "normal",
                                }}>{value}</div>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    const copyTitleKey: Record<SessionCopyField, string> = {
                      file: "session.copyFile",
                      id: "session.copyId",
                      projectDir: "session.copyProjectDir",
                      gitBranch: "session.copyGitBranch",
                      gitWorktree: "session.copyGitWorktree",
                    };
                    const copyButton = (field: SessionCopyField, value: string) => {
                      const copied = copiedSessionField === field;
                      return (
                        <button
                          type="button"
                          title={copied ? translate("session.copied") : translate(copyTitleKey[field])}
                          onClick={() => handleCopySessionField(field, value)}
                          style={{
                            alignSelf: "start",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            width: 22,
                            height: 22,
                            marginTop: -2,
                            color: copied ? "var(--accent)" : "var(--text-dim)",
                            background: "transparent",
                            border: "1px solid var(--border)",
                            borderRadius: 4,
                            cursor: "pointer",
                            flex: "0 0 auto",
                            transition: "color 0.12s, border-color 0.12s, background 0.12s",
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.color = "var(--accent)";
                            e.currentTarget.style.borderColor = "var(--accent)";
                            e.currentTarget.style.background = "var(--bg-hover)";
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.color = copied ? "var(--accent)" : "var(--text-dim)";
                            e.currentTarget.style.borderColor = "var(--border)";
                            e.currentTarget.style.background = "transparent";
                          }}
                        >
                          {copied ? (
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <polyline points="20 6 9 17 4 12" />
                            </svg>
                          ) : (
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                            </svg>
                          )}
                        </button>
                      );
                    };
                    const sessionInfoSection = (
                      <div style={{ minWidth: 0 }}>
                         <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text)", marginBottom: 6 }}>{translate("session.infoSection")}</div>
                        <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr) auto", columnGap: 12, rowGap: 8, alignItems: "start" }}>
                          {sessionRows.map((row) => (
                            <div key={`session-info:${row.label}`} style={{ display: "contents" }}>
                              <div style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{row.label}</div>
                              <div style={{
                                color: "var(--text-muted)",
                                minWidth: 0,
                                overflowWrap: "anywhere",
                                wordBreak: "break-word",
                                whiteSpace: "normal",
                              }}>{row.value}</div>
                              <div>{row.copyField ? copyButton(row.copyField, row.value) : null}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                    const projectInfoSection = projectRows.length > 0 ? (
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text)", marginBottom: 6 }}>{translate("session.projectSection")}</div>
                        <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr) auto", columnGap: 12, rowGap: 8, alignItems: "start" }}>
                          {projectRows.map((row) => (
                            <div key={`project-info:${row.label}`} style={{ display: "contents" }}>
                              <div style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{row.label}</div>
                              <div style={{
                                color: "var(--text-muted)",
                                minWidth: 0,
                                overflowWrap: "anywhere",
                                wordBreak: "break-word",
                                whiteSpace: "normal",
                              }}>{row.value}</div>
                              <div>{row.copyField ? copyButton(row.copyField, row.value) : null}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null;

                    return (
                      <div style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 12,
                        fontSize: 12,
                        lineHeight: 1.5,
                        fontFamily: "var(--font-mono)",
                      }}>
                        {section(translate("session.tokens"), [...tokenRows, ...extraTokenRows], "right", !isMobile)}
                        <details
                          className="session-info-more"
                          style={{
                            borderTop: "1px solid var(--border)",
                            paddingTop: 8,
                            minWidth: 0,
                          }}
                        >
                          <summary style={{
                            cursor: "pointer",
                            fontSize: 11,
                            color: "var(--text-dim)",
                            userSelect: "none",
                          }}>
                            更多信息
                          </summary>
                          <div style={{
                            display: "grid",
                            gridTemplateColumns: isMobile
                              ? "1fr"
                              : "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
                            gap: isMobile ? 14 : 20,
                            marginTop: 10,
                          }}>
                            <div style={{ display: "flex", flexDirection: "column", gap: isMobile ? 14 : 18 }}>
                              {sessionInfoSection}
                              {projectInfoSection}
                            </div>
                            {section(sessionStats.messageCountsScope==="loaded"?"消息统计（已加载部分）":translate("session.messages"), messageRows)}
                          </div>
                        </details>
                      </div>
                    );
                  })() : (
                    <div style={{ fontSize: 12, color: "var(--text-muted)", fontStyle: "italic" }}>
                       {translate("session.load")}
                    </div>
                  )}
                  </div>
                </div>
              )}
            </div>
            );
            return typeof document !== "undefined" ? createPortal(unifiedPopover, document.body) : unifiedPopover;
          })()}

        </div>
    </>
  );
});
