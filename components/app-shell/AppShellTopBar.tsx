"use client";

import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { GitDeliveryStatus } from "@/lib/git-delivery-logic";
import type { SessionInfo } from "@/lib/types";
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
import { scopedSubagentsForSession } from "@/lib/subagent-scope";
import {
  subagentDetailStatusForSession,
  summarizeSubagentStatuses,
  unifiedSubagentStatusToDetailStatus,
  type SubagentDetailStatus,
} from "@/lib/subagent-status-indicator";
import { PHONE_SCREEN_WORK_TAB_ID, SUBAGENTS_WORK_TAB_ID, SWARM_WORK_TAB_ID } from "@/lib/live-work-tabs";
import { TopbarLiveWorkIndicators } from "./TopbarLiveWorkIndicators";
import { getEngineCapabilities } from "@/lib/execution-engine-capabilities";
import {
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
    debugSnapshotReaderRef,
    handleBranchLeafChange,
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
    openPhoneWorkTab,
    swarmWorkTabOpen,
    subagentsWorkTabOpen,
    phoneWorkTabOpen,
    phoneBridgeAvailable,
    phoneActive,
    closeWorkTab,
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

  const scopedSubagentSessions = useMemo(() => {
    const sessions: SessionInfo[] = Array.isArray(sessionsWithSelection) ? sessionsWithSelection : [];
    const byId = new Map<string, SessionInfo>(sessions.map((session) => [session.id, session]));
    return scopedSubagentsForSession(activeSessionFamily, selectedSession?.id ?? null, byId);
  }, [activeSessionFamily, selectedSession?.id, sessionsWithSelection]);

  const subagentIndicator = useMemo(() => {
    const detailStatuses: SubagentDetailStatus[] = [];
    for (const session of scopedSubagentSessions) {
      const status = subagentDetailStatusForSession(session, runningSessionIds);
      if (status) detailStatuses.push(status);
    }
    // Codex/ACP subagents are loaded per selected parent session; include them
    // only when the active engine owns that scoped subagent list.
    if (selectedSession && (activeExecutionEngine === "codex" || activeExecutionEngine === "acp")) {
      const items = Array.isArray(tasksSnapshot?.allItems) ? tasksSnapshot.allItems : [];
      for (const item of items as Array<{ kind?: string; status?: string }>) {
        if (item.kind === "codex_subagent" || item.kind === "acp_subagent") {
          detailStatuses.push(unifiedSubagentStatusToDetailStatus(item.status));
        }
      }
    }
    return summarizeSubagentStatuses(detailStatuses);
  }, [activeExecutionEngine, runningSessionIds, scopedSubagentSessions, selectedSession, tasksSnapshot]);

  const liveSubagentState = subagentIndicator?.state ?? "completed";
  const liveSubagentCount = subagentIndicator?.count ?? 0;

  const swarmCurrent = Boolean(swarmWorkTabOpen && rightPanelOpen && activeFileTabId === SWARM_WORK_TAB_ID);
  const subagentsCurrent = Boolean(subagentsWorkTabOpen && rightPanelOpen && activeFileTabId === SUBAGENTS_WORK_TAB_ID);
  const phoneCurrent = Boolean(phoneWorkTabOpen && rightPanelOpen && activeFileTabId === PHONE_SCREEN_WORK_TAB_ID);
  const handleToggleSwarmWorkTab = () => {
    if (swarmCurrent) {
      closeWorkTab?.("swarm");
    } else if (typeof openSwarmWorkTab === "function") {
      openSwarmWorkTab(null);
    } else {
      openSwarmPanel?.(null);
    }
  };
  const handleToggleSubagentsWorkTab = () => {
    if (subagentsCurrent) {
      closeWorkTab?.("subagents");
    } else if (typeof openSubagentsWorkTab === "function") {
      openSubagentsWorkTab();
    } else {
      openCodexSubagentsPanel?.(null);
    }
  };
  const phoneButton = phoneBridgeAvailable ? (
    <button
      type="button"
      data-topbar-phone-screen="true"
      aria-pressed={phoneCurrent}
      aria-label={locale?.toLowerCase().startsWith("en") ? "Phone live screen" : "手机实时画面"}
      title={locale?.toLowerCase().startsWith("en") ? "Phone live screen" : "手机实时画面"}
      className={isMobile ? undefined : "ow-topbar-btn"}
      onClick={() => {
        if (phoneCurrent) {
          closeWorkTab?.("phone");
        } else {
          openPhoneWorkTab?.();
        }
      }}
      style={{
        position: "relative",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: isMobile ? TOP_BAR_ICON_BUTTON_SIZE : 28,
        height: isMobile ? TOP_BAR_ICON_BUTTON_SIZE : 28,
        padding: 0,
        border: "none",
        borderRadius: isMobile ? 0 : 8,
        background: phoneCurrent ? "color-mix(in srgb, var(--accent) 14%, transparent)" : "transparent",
        color: phoneCurrent ? "var(--accent)" : "var(--text-muted)",
        cursor: "pointer",
        flexShrink: 0,
        transition: "color 0.14s, background-color 0.14s",
      }}
    >
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="6" y="2" width="12" height="20" rx="2.5" />
        <line x1="12" y1="18" x2="12.01" y2="18" />
      </svg>
      {phoneActive && (
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 4,
            right: 4,
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: "#10b981",
          }}
        />
      )}
    </button>
  ) : null;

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
                subagentState={liveSubagentState}
                subagentSummary={subagentIndicator}
                locale={locale}
                swarmCurrent={swarmCurrent}
                subagentsCurrent={subagentsCurrent}
                onOpenSwarm={handleToggleSwarmWorkTab}
                onOpenSubagents={handleToggleSubagentsWorkTab}
              />
              {phoneButton}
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
                subagentState={liveSubagentState}
                subagentSummary={subagentIndicator}
                locale={locale}
                swarmCurrent={swarmCurrent}
                subagentsCurrent={subagentsCurrent}
                onOpenSwarm={handleToggleSwarmWorkTab}
                onOpenSubagents={handleToggleSubagentsWorkTab}
              />
              {phoneButton}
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
                    const tokenRows = sessionStats.tokenUsageAvailable===false ? [["Token", "待同步"]] : [
                       [translate("session.input"), formatCompactTokens(sessionStats.tokens.input)],
                       [translate("session.output"), formatCompactTokens(sessionStats.tokens.output)],
                       ...(sessionStats.tokens.cacheRead > 0 ? [[translate("session.cacheRead"), formatCompactTokens(sessionStats.tokens.cacheRead)]] : []),
                       ...(sessionStats.tokens.cacheWrite > 0 ? [[translate("session.cacheWrite"), formatCompactTokens(sessionStats.tokens.cacheWrite)]] : []),
                       [translate("session.total"), formatCompactTokens(sessionStats.tokens.total)],
                    ];
                    const ctx = (selectedSession?.id && sessionStats.sessionId === selectedSession.id ? sessionStats.contextUsage : undefined) ?? contextUsage;
                    const contextUsageUnavailableReason = selectedSession?.id && sessionStats.sessionId === selectedSession.id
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
                    const tokenSectionRows = [...tokenRows, ...extraTokenRows];
                    return (
                      <div style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 12,
                        fontSize: 12,
                        lineHeight: 1.5,
                        fontFamily: "var(--font-mono)",
                      }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text)", marginBottom: 6 }}>{translate("session.tokens")}</div>
                          <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", columnGap: 12, rowGap: 4 }}>
                            {tokenSectionRows.map(([label, value]) => (
                              <div key={label} style={{ display: "contents" }}>
                                <div style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{label}</div>
                                <div style={{ color: "var(--text-muted)", minWidth: 0, overflowWrap: "anywhere", wordBreak: "break-word", textAlign: "right", whiteSpace: "normal" }}>{value}</div>
                              </div>
                            ))}
                          </div>
                        </div>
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
