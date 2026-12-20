"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { focusIfLost, listenForPanelEscape } from "@/lib/stacked-dialog";
import { computeTopbarPopoverRect, type TopPanelKind, type TopbarPopoverRect } from "./topbar-popover-geometry";
import { computeTopbarOverflowMenuRect, type TopbarOverflowMenuRect } from "./topbar-overflow";
import { startPageVisibilityTracking } from "@/lib/page-debug";
import type { DebugClientSession } from "@/lib/debug-types";
import { EXPLORER_VISIBLE_STORAGE_KEY, loadExplorerVisible, saveExplorerVisible } from "@/lib/file-explorer-state";
import { TOPBAR_GIT_VISIBLE_STORAGE_KEY, loadTopbarGitVisible, saveTopbarGitVisible } from "@/lib/topbar-git-state";
import { hasNativeTextSelection, isTouchCapableFilePanelEnvironment, useFilePanelActivation } from "@/hooks/useFilePanelActivation";
import { readSessionFilePanelState, saveSessionFilePanelState } from "@/lib/file-panel-state";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { copyText } from "@/lib/clipboard";
import {
  getDefaultRightPanelWidth,
  getRightPanelMaxWidth,
  getSidebarMaxWidth,
  RIGHT_PANEL_FALLBACK_WIDTH,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from "@/lib/panel-layout";
import type { SessionInfo, SessionTreeNode } from "@/lib/types";
import type { SessionStatsInfo } from "@/lib/pi-types";
import {
  hasSessionBranches,
  resolveSettingsShortcutFocus,
  type SessionCopyField,
  type AutoNameStatus,
  AGENT_PANEL_WIDTH,
} from "./app-shell-helpers";
import type { SettingsSection } from "@/lib/settings-navigation";
import type { WorkPanelKind } from "@/lib/live-work-tabs";

export function useAppShellLayoutAndPanels(params: {
  initialSidebarCollapsed: boolean;
  isMobile: boolean;
  isNarrowMobile: boolean;
  selectedSession: SessionInfo | null;
  newSessionDraftId: string;
  hasSubagentSessions: boolean;
  setSettingsSection: React.Dispatch<React.SetStateAction<SettingsSection | null>>;
  translate: (key: string) => string;
  openLiveWorkPanelRef?: React.MutableRefObject<((kind: WorkPanelKind, options?: { swarmId?: string | null; openCreate?: boolean; agentId?: string | null }) => void) | null>;
}) {
  const {
    initialSidebarCollapsed,
    isMobile,
    isNarrowMobile,
    selectedSession,
    newSessionDraftId,
    hasSubagentSessions,
    setSettingsSection,
    translate,
    openLiveWorkPanelRef,
  } = params;

  const filePanelActivation = useFilePanelActivation();
  const [explorerVisible, setExplorerVisible] = useState(false);
  useEffect(() => {
    setExplorerVisible(loadExplorerVisible());
    const onStorage = (event: StorageEvent) => {
      if (event.key === EXPLORER_VISIBLE_STORAGE_KEY || event.key === null) setExplorerVisible(loadExplorerVisible());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const handleExplorerVisibilityChange = useCallback((visible: boolean) => {
    setExplorerVisible(visible);
    saveExplorerVisible(visible);
  }, []);

  const [topbarGitVisible, setTopbarGitVisible] = useState(false);
  useEffect(() => {
    setTopbarGitVisible(loadTopbarGitVisible());
    const onStorage = (event: StorageEvent) => {
      if (event.key === TOPBAR_GIT_VISIBLE_STORAGE_KEY || event.key === null) setTopbarGitVisible(loadTopbarGitVisible());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const handleTopbarGitVisibilityChange = useCallback((visible: boolean) => {
    setTopbarGitVisible(visible);
    saveTopbarGitVisible(visible);
  }, []);

  const [quoteSelectionEnabled, setQuoteSelectionEnabled] = useState(false);
  useEffect(() => {
    try {
      setQuoteSelectionEnabled(localStorage.getItem("pi-quote-selection-enabled") === "true");
    } catch {
      // Browser storage is best-effort.
    }
  }, []);
  const handleQuoteSelectionChange = useCallback((enabled: boolean) => {
    setQuoteSelectionEnabled(enabled);
    try {
      localStorage.setItem("pi-quote-selection-enabled", String(enabled));
    } catch {
      // Keep the current page usable when storage is unavailable.
    }
  }, []);

  const shellRef = useRef<HTMLDivElement>(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => !initialSidebarCollapsed);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const panelSessionRef = useRef<string | null>(null);
  const sessionPanelBinding = isEnhancementPluginEnabled("session-panel-binding");
  useLayoutEffect(() => {
    const id = selectedSession?.id;
    if (!id || !sessionPanelBinding) { panelSessionRef.current = null; return; }
    let storage: Storage;
    try { storage = window.localStorage; } catch { return; }
    if (panelSessionRef.current !== id) {
      panelSessionRef.current = id;
      // Restore only on an actual session transition, before paint. A touch
      // surface never opens an old panel merely because a session was visited.
      const open = !isTouchCapableFilePanelEnvironment() && !hasNativeTextSelection()
        && readSessionFilePanelState(storage, id);
      if (open !== rightPanelOpen) setRightPanelOpen(open);
      return;
    }
    saveSessionFilePanelState(storage, id, rightPanelOpen);
  }, [rightPanelOpen, selectedSession?.id, sessionPanelBinding]);

  const [rightPanelExpanded, setRightPanelExpanded] = useState(false);
  const rightPanelFullWidth = rightPanelOpen && rightPanelExpanded && !isMobile;
  useEffect(() => {
    if (!rightPanelOpen || isMobile) setRightPanelExpanded(false);
  }, [rightPanelOpen, isMobile]);
  const [mobileToolbarMoreOpen, setMobileToolbarMoreOpen] = useState(false);
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [mobileSidebarReady, setMobileSidebarReady] = useState(false);
  const sidebarWidthRef = useRef(SIDEBAR_DEFAULT_WIDTH);
  const rightPanelWidthRef = useRef(RIGHT_PANEL_FALLBACK_WIDTH);
  const getResponsiveRightPanelWidth = useCallback(
    () => typeof window === "undefined"
      ? RIGHT_PANEL_FALLBACK_WIDTH
      : getDefaultRightPanelWidth(window.innerWidth),
    [],
  );
  const getResponsiveSidebarMaxWidth = useCallback(
    () => typeof window === "undefined"
      ? SIDEBAR_MAX_WIDTH
      : getSidebarMaxWidth({
        viewportWidth: window.innerWidth,
        rightPanelOpen,
        rightPanelWidth: rightPanelWidthRef.current,
      }),
    [rightPanelOpen],
  );
  const getResponsiveRightPanelMaxWidth = useCallback(
    () => typeof window === "undefined"
      ? RIGHT_PANEL_MAX_WIDTH
      : getRightPanelMaxWidth({
        viewportWidth: window.innerWidth,
        sidebarOpen,
        sidebarWidth: sidebarWidthRef.current,
      }),
    [sidebarOpen],
  );
  const sidebarResizer = useResizablePanel({
    ariaLabel: translate("layout.resizeSidebar"),
    cssVariable: "--sidebar-width",
    defaultWidth: SIDEBAR_DEFAULT_WIDTH,
    getMaxWidth: getResponsiveSidebarMaxWidth,
    growthDirection: "right",
    maxWidth: SIDEBAR_MAX_WIDTH,
    minWidth: SIDEBAR_MIN_WIDTH,
    storageKey: "pi-sidebar-width",
    widthRef: sidebarWidthRef,
  });
  const rightPanelResizer = useResizablePanel({
    ariaLabel: translate("layout.resizeFilePanel"),
    cssVariable: "--right-panel-width",
    defaultWidth: RIGHT_PANEL_FALLBACK_WIDTH,
    getDefaultWidth: getResponsiveRightPanelWidth,
    getMaxWidth: getResponsiveRightPanelMaxWidth,
    growthDirection: "left",
    maxWidth: RIGHT_PANEL_MAX_WIDTH,
    minWidth: RIGHT_PANEL_MIN_WIDTH,
    storageKey: "pi-right-panel-width",
    widthRef: rightPanelWidthRef,
  });
  const reclampSidebarWidth = sidebarResizer.reclampWidth;
  const reclampRightPanelWidth = rightPanelResizer.reclampWidth;
  useEffect(() => {
    if (isMobile) setSidebarOpen(false);
  }, [isMobile]);
  useEffect(() => {
    setMobileSidebarReady(true);
  }, []);
  useEffect(() => {
    if (!rightPanelOpen) return;
    reclampSidebarWidth();
    reclampRightPanelWidth();
  }, [reclampRightPanelWidth, reclampSidebarWidth, rightPanelOpen]);

  const [pendingQuotePrompt, setPendingQuotePrompt] = useState<{ sessionId: string; text: string } | null>(null);
  const topBarRef = useRef<HTMLDivElement>(null);
  const mobileToolbarRef = useRef<HTMLDivElement>(null);

  // Branch navigator state — populated by ChatWindow via onBranchDataChange
  const [branchTree, setBranchTree] = useState<SessionTreeNode[]>([]);
  const [branchActiveLeafId, setBranchActiveLeafId] = useState<string | null>(null);
  const [branchSwitchLocked, setBranchSwitchLocked] = useState(false);
  const branchLeafChangeFnRef = useRef<((leafId: string | null) => void) | null>(null);
  const sessionHasBranches = hasSessionBranches(branchTree);

  const handleBranchDataChange = useCallback((tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void, locked: boolean) => {
    setBranchTree(tree);
    setBranchActiveLeafId(activeLeafId);
    setBranchSwitchLocked(locked);
    branchLeafChangeFnRef.current = onLeafChange;
  }, []);

  const handleBranchLeafChange = useCallback((leafId: string | null) => {
    branchLeafChangeFnRef.current?.(leafId);
  }, []);

  // Session stats (tokens + cost) — populated by ChatWindow, displayed in top bar
  const [sessionStats, setSessionStats] = useState<SessionStatsInfo | null>(null);
  const [autoNameStatus, setAutoNameStatus] = useState<AutoNameStatus>({ kind: "idle" });
  const autoNameTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSessionIdRef = useRef<string | null>(selectedSession?.id ?? null);
  activeSessionIdRef.current = selectedSession?.id ?? null;
  const handleSessionStatsChange = useCallback((stats: SessionStatsInfo | null) => {
    setSessionStats(stats);
  }, []);
  const [copiedSessionField, setCopiedSessionField] = useState<SessionCopyField | null>(null);
  const sessionCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleCopySessionField = useCallback((field: SessionCopyField, value: string) => {
    void copyText(value).then(() => {
      if (sessionCopyTimerRef.current) clearTimeout(sessionCopyTimerRef.current);
      setCopiedSessionField(field);
      sessionCopyTimerRef.current = setTimeout(() => setCopiedSessionField(null), 1400);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (sessionCopyTimerRef.current) clearTimeout(sessionCopyTimerRef.current);
      if (autoNameTimerRef.current) clearTimeout(autoNameTimerRef.current);
    };
  }, []);

  const debugSnapshotReaderRef = useRef<(() => DebugClientSession) | null>(null);
  const handleDebugSnapshotReaderChange = useCallback((reader: (() => DebugClientSession) | null) => {
    debugSnapshotReaderRef.current = reader;
  }, []);
  useEffect(() => {
    startPageVisibilityTracking();
  }, []);

  // Context usage — populated by ChatWindow, displayed in top bar
  const [contextUsage, setContextUsage] = useState<{ percent: number | null; contextWindow: number; tokens: number | null; postCompaction?: boolean; compactedFromTokens?: number | null; isEstimate?: boolean } | null>(null);
  const handleContextUsageChange = useCallback((usage: { percent: number | null; contextWindow: number; tokens: number | null; postCompaction?: boolean; compactedFromTokens?: number | null; isEstimate?: boolean } | null) => {
    setContextUsage(usage);
  }, []);

  // Single active topbar overlay — strictly mutually exclusive across every topbar menu/panel
  const [activeTopPanel, setActiveTopPanelState] = useState<TopPanelKind | null>(null);
  const [swarmInitialId, setSwarmInitialId] = useState<string | null>(null);
  const [swarmInitialCreate, setSwarmInitialCreate] = useState(false);
  const [codexInitialAgentId, setCodexInitialAgentId] = useState<string | null>(null);
  const [activeSwarmCount, setActiveSwarmCount] = useState(0);
  const [checkpointTargetTurnId, setCheckpointTargetTurnId] = useState<string | null>(null);
  const [topPanelPos, setTopPanelPos] = useState<TopbarPopoverRect | null>(null);
  const [overflowMenuRect, setOverflowMenuRect] = useState<TopbarOverflowMenuRect | null>(null);
  const topPanelAnchorRef = useRef<HTMLElement | null>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement | null>(null);
  const overflowMenuRef = useRef<HTMLDivElement | null>(null);
  const checkpointBusyRef = useRef(false);
  const debugButtonRef = useRef<HTMLButtonElement | null>(null);

  const setActiveTopPanel = useCallback<React.Dispatch<React.SetStateAction<TopPanelKind | null>>>((nextOrUpdater) => {
    setActiveTopPanelState((cur) => {
      const next = typeof nextOrUpdater === "function" ? nextOrUpdater(cur) : nextOrUpdater;
      if (next === null) {
        if (cur === "checkpoints" && checkpointBusyRef.current) return cur;
        topPanelAnchorRef.current = null;
      }
      return next;
    });
  }, []);

  const swarmPanelOpen = activeTopPanel === "swarm";
  const setSwarmPanelOpen = useCallback<React.Dispatch<React.SetStateAction<boolean>>>((nextOrUpdater) => {
    const prevOpen = activeTopPanel === "swarm";
    const nextOpen = typeof nextOrUpdater === "function" ? nextOrUpdater(prevOpen) : nextOrUpdater;
    if (nextOpen) {
      if (isMobile) setSidebarOpen(false);
      setMobileToolbarMoreOpen(false);
      openLiveWorkPanelRef?.current?.("swarm", {});
    } else if (prevOpen) {
      setActiveTopPanel(null);
    }
  }, [activeTopPanel, isMobile, openLiveWorkPanelRef, setActiveTopPanel, setMobileToolbarMoreOpen, setSidebarOpen]);

  const openSwarmPanel = useCallback((
    swarmId?: string | null,
    anchorEl?: HTMLElement | null,
    options?: { openCreate?: boolean },
  ) => {
    if (anchorEl !== undefined) {
      topPanelAnchorRef.current = anchorEl ?? null;
    }
    if (isMobile) setSidebarOpen(false);
    setMobileToolbarMoreOpen(false);
    setSwarmInitialId(swarmId ?? null);
    setSwarmInitialCreate(Boolean(options?.openCreate));
    openLiveWorkPanelRef?.current?.("swarm", {
      swarmId: swarmId ?? null,
      openCreate: Boolean(options?.openCreate),
    });
  }, [isMobile, openLiveWorkPanelRef, setMobileToolbarMoreOpen, setSidebarOpen]);

  const openCodexSubagentsPanel = useCallback((
    agentId?: string | null,
    anchorEl?: HTMLElement | null,
  ) => {
    if (anchorEl !== undefined) {
      topPanelAnchorRef.current = anchorEl ?? null;
    }
    if (isMobile) setSidebarOpen(false);
    setMobileToolbarMoreOpen(false);
    setCodexInitialAgentId(agentId ?? null);
    openLiveWorkPanelRef?.current?.("subagents", { agentId: agentId ?? null });
  }, [isMobile, openLiveWorkPanelRef, setMobileToolbarMoreOpen, setSidebarOpen]);

  useEffect(() => {
    if (activeTopPanel !== "swarm") setSwarmInitialCreate(false);
    if (activeTopPanel !== "codex-subagents") setCodexInitialAgentId(null);
  }, [activeTopPanel]);

  const checkpointModal = {
    open: activeTopPanel === "checkpoints",
    targetTurnId: checkpointTargetTurnId,
  };

  const setCheckpointModal = useCallback<React.Dispatch<React.SetStateAction<{ open: boolean; targetTurnId: string | null }>>>((nextOrUpdater) => {
    setActiveTopPanel((cur) => {
      const prev = { open: cur === "checkpoints", targetTurnId: checkpointTargetTurnId };
      const next = typeof nextOrUpdater === "function" ? nextOrUpdater(prev) : nextOrUpdater;
      if (next.open) {
        setCheckpointTargetTurnId(next.targetTurnId ?? null);
        if (isMobile) setSidebarOpen(false);
        setMobileToolbarMoreOpen(false);
        return "checkpoints";
      }
      if (cur === "checkpoints") {
        if (checkpointBusyRef.current) return cur;
        setCheckpointTargetTurnId(null);
        return null;
      }
      return cur;
    });
  }, [checkpointTargetTurnId, isMobile, setActiveTopPanel]);

  const openCheckpointModal = useCallback((targetTurnId?: string | null, anchorEl?: HTMLElement | null) => {
    if (isMobile) setSidebarOpen(false);
    setMobileToolbarMoreOpen(false);
    setCheckpointTargetTurnId(targetTurnId ?? null);
    setActiveTopPanelState((cur) => {
      if (anchorEl && cur === "checkpoints" && !targetTurnId) {
        if (checkpointBusyRef.current) return cur;
        topPanelAnchorRef.current = null;
        return null;
      }
      topPanelAnchorRef.current = anchorEl ?? null;
      return "checkpoints";
    });
  }, [isMobile]);

  const setCheckpointBusy = useCallback((busy: boolean) => {
    checkpointBusyRef.current = busy;
  }, []);

  const closeDebugPanel = useCallback((restoreFocus: boolean) => {
    setActiveTopPanel((panel) => panel === "debug" ? null : panel);
    if (restoreFocus) requestAnimationFrame(() => focusIfLost(document, debugButtonRef.current));
  }, [setActiveTopPanel]);

  useEffect(() => {
    if (!sessionHasBranches) {
      setActiveTopPanel((panel) => panel === "branches" ? null : panel);
    }
  }, [sessionHasBranches, setActiveTopPanel]);

  useEffect(() => {
    if (!hasSubagentSessions) {
      setActiveTopPanel((panel) => panel === "agents" ? null : panel);
    }
  }, [hasSubagentSessions, setActiveTopPanel]);

  useEffect(() => {
    if (rightPanelFullWidth) setActiveTopPanel(null);
  }, [rightPanelFullWidth, setActiveTopPanel]);

  const toggleTopPanel = useCallback((
    panel: TopPanelKind,
    _keepMobileToolbarOpen = false,
    anchorEl?: HTMLElement | null,
  ) => {
    if (isMobile) setSidebarOpen(false);
    setMobileToolbarMoreOpen(false);
    setActiveTopPanelState((cur) => {
      if (cur === panel) {
        if (panel === "checkpoints" && checkpointBusyRef.current) return cur;
        topPanelAnchorRef.current = null;
        return null;
      }
      topPanelAnchorRef.current = anchorEl ?? null;
      return panel;
    });
  }, [isMobile]);

  const openSessionStatsPanel = useCallback((anchorEl?: HTMLElement | null) => {
    topPanelAnchorRef.current = anchorEl ?? null;
    if (isMobile) setSidebarOpen(false);
    setMobileToolbarMoreOpen(false);
    setActiveTopPanel("session");
  }, [isMobile, setActiveTopPanel]);

  // Unified outside-click & Escape dismiss for active topbar popover
  useEffect(() => {
    if (!activeTopPanel) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (activeTopPanel === "checkpoints" && checkpointBusyRef.current) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest?.('[data-ag-topbar-popover="true"]')) return;
      if (target.closest?.('[data-topbar-panel-trigger]')) return;
      if (target.closest?.('.settings-dialog-backdrop, .settings-dialog-surface, [role="dialog"][aria-modal="true"]')) return;
      setActiveTopPanel(null);
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    const shouldHandleEscapeHere =
      activeTopPanel !== "debug"
      && activeTopPanel !== "swarm"
      && activeTopPanel !== "checkpoints";
    const stopEscape = shouldHandleEscapeHere
      ? listenForPanelEscape(document, () => {
          const anchor = topPanelAnchorRef.current;
          setActiveTopPanel(null);
          if (anchor && anchor.isConnected) {
            requestAnimationFrame(() => anchor.focus({ preventScroll: true }));
          }
        })
      : () => {};

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      stopEscape();
    };
  }, [activeTopPanel, setActiveTopPanel]);

  // The composer opens Settings too: a bare /mcp opens Settings › MCP (useAgentSession).
  const openSettingsSection = useCallback((section: SettingsSection) => {
    setSettingsSection(section);
  }, []);

  const handleSidebarToggle = useCallback(() => {
    if (isMobile) {
      setActiveTopPanel(null);
    }
    setMobileToolbarMoreOpen(false);
    setSidebarOpen((open) => !open);
  }, [isMobile, setActiveTopPanel]);

  const handleExpandSidebar = useCallback(() => {
    setSidebarOpen(true);
  }, []);

  const handleMobileToolbarMoreToggle = useCallback(() => {
    setActiveTopPanel(null);
    setMobileToolbarMoreOpen((open) => !open);
  }, []);

  const handleRightPanelToggle = useCallback(() => {
    if (!rightPanelOpen && !filePanelActivation.consume()) return;
    setMobileToolbarMoreOpen(false);
    if (isMobile) {
      setSidebarOpen(false);
      setActiveTopPanel(null);
      if (!rightPanelOpen) setMobileNavigationOpen(false);
    }
    setRightPanelOpen((open) => !open);
  }, [filePanelActivation, isMobile, rightPanelOpen, setActiveTopPanel]);

  useEffect(() => {
    if (!rightPanelOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("[aria-modal='true'], [data-pi-native-session-menu='true']")) return;
      event.preventDefault();
      setRightPanelOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [rightPanelOpen]);

  const handleMobileNavigationOpenChange = useCallback((open: boolean) => {
    const shouldOpen = isMobile && open && Boolean(selectedSession);
    if (shouldOpen) {
      setRightPanelOpen(false);
      setSidebarOpen(false);
      setActiveTopPanel(null);
    }
    setMobileToolbarMoreOpen(false);
    setMobileNavigationOpen(shouldOpen);
  }, [isMobile, selectedSession]);

  const handleRightPanelExpandToggle = useCallback(() => {
    setActiveTopPanel(null);
    setRightPanelExpanded((expanded) => !expanded);
  }, []);

  useEffect(() => {
    if (!mobileToolbarMoreOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (overflowMenuRef.current && target && overflowMenuRef.current.contains(target)) return;
      if (overflowTriggerRef.current && target && overflowTriggerRef.current.contains(target)) return;
      if (target?.closest?.('[data-topbar-overflow-trigger="true"], [data-topbar-overflow-menu="true"]')) return;
      setMobileToolbarMoreOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMobileToolbarMoreOpen(false);
      requestAnimationFrame(() => overflowTriggerRef.current?.focus({ preventScroll: true }));
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [mobileToolbarMoreOpen]);

  useLayoutEffect(() => {
    if (!mobileToolbarMoreOpen || !topBarRef.current) {
      setOverflowMenuRect(null);
      return;
    }
    const update = () => {
      if (!topBarRef.current) return;
      const topBarRect = topBarRef.current.getBoundingClientRect();
      const trigger = overflowTriggerRef.current;
      const anchorRect = trigger && trigger.isConnected ? trigger.getBoundingClientRect() : null;
      setOverflowMenuRect(
        computeTopbarOverflowMenuRect({
          topBarRect,
          anchorRect,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        }),
      );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(topBarRef.current);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [mobileToolbarMoreOpen, isMobile]);

  useEffect(() => {
    setMobileToolbarMoreOpen(false);
  }, [isMobile, isNarrowMobile, selectedSession?.id, newSessionDraftId]);

  useEffect(() => {
    setMobileNavigationOpen(false);
  }, [isMobile, selectedSession?.id, newSessionDraftId]);


  useLayoutEffect(() => {
    if (!activeTopPanel || !topBarRef.current) {
      setTopPanelPos(null);
      return;
    }
    const update = () => {
      if (!topBarRef.current) return;
      const topBarRect = topBarRef.current.getBoundingClientRect();
      const anchor = topPanelAnchorRef.current;
      const anchorRect = anchor && anchor.isConnected ? anchor.getBoundingClientRect() : null;
      setTopPanelPos(
        computeTopbarPopoverRect({
          kind: activeTopPanel,
          topBarRect,
          anchorRect,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          isMobile,
        }),
      );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(topBarRef.current);
    const barEl = topBarRef.current.querySelector<HTMLElement>(".ag-topbar-bar");
    barEl?.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      barEl?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [activeTopPanel, isMobile]);

  const shortcutsHostRef = useRef<HTMLDivElement>(null);
  const resolveSettingsReturnFocus = useCallback((opener: Element) => resolveSettingsShortcutFocus(shortcutsHostRef.current, opener), []);

  return {
    filePanelActivation,
    explorerVisible,
    handleExplorerVisibilityChange,
    topbarGitVisible,
    handleTopbarGitVisibilityChange,
    quoteSelectionEnabled,
    handleQuoteSelectionChange,
    shellRef,
    sidebarOpen,
    setSidebarOpen,
    rightPanelOpen,
    setRightPanelOpen,
    rightPanelFullWidth,
    mobileToolbarMoreOpen,
    setMobileToolbarMoreOpen,
    mobileNavigationOpen,
    setMobileNavigationOpen,
    mobileSidebarReady,
    sidebarResizer,
    rightPanelResizer,
    pendingQuotePrompt,
    setPendingQuotePrompt,
    topBarRef,
    mobileToolbarRef,
    overflowTriggerRef,
    overflowMenuRef,
    overflowMenuRect,
    branchTree,
    setBranchTree,
    branchActiveLeafId,
    setBranchActiveLeafId,
    branchSwitchLocked,
    setBranchSwitchLocked,
    branchLeafChangeFnRef,
    sessionHasBranches,
    handleBranchDataChange,
    handleBranchLeafChange,
    sessionStats,
    setSessionStats,
    autoNameStatus,
    setAutoNameStatus,
    autoNameTimerRef,
    activeSessionIdRef,
    handleSessionStatsChange,
    copiedSessionField,
    handleCopySessionField,
    debugSnapshotReaderRef,
    handleDebugSnapshotReaderChange,
    contextUsage,
    handleContextUsageChange,
    activeTopPanel,
    setActiveTopPanel,
    swarmPanelOpen,
    setSwarmPanelOpen,
    swarmInitialId,
    setSwarmInitialId,
    swarmInitialCreate,
    setSwarmInitialCreate,
    codexInitialAgentId,
    setCodexInitialAgentId,
    activeSwarmCount,
    setActiveSwarmCount,
    openSwarmPanel,
    openCodexSubagentsPanel,
    checkpointModal,
    setCheckpointModal,
    openCheckpointModal,
    setCheckpointBusy,
    topPanelPos,
    debugButtonRef,
    closeDebugPanel,
    toggleTopPanel,
    openSessionStatsPanel,
    openSettingsSection,
    handleSidebarToggle,
    handleExpandSidebar,
    handleMobileToolbarMoreToggle,
    handleRightPanelExpandToggle,
    handleMobileNavigationOpenChange,
    shortcutsHostRef,
    resolveSettingsReturnFocus,
  };
}
