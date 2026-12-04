"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { focusIfLost } from "@/lib/stacked-dialog";
import { startPageVisibilityTracking } from "@/lib/page-debug";
import type { DebugClientSession } from "@/lib/debug-types";
import { EXPLORER_VISIBLE_STORAGE_KEY, loadExplorerVisible, saveExplorerVisible } from "@/lib/file-explorer-state";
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

export function useAppShellLayoutAndPanels(params: {
  initialSidebarCollapsed: boolean;
  isMobile: boolean;
  isNarrowMobile: boolean;
  selectedSession: SessionInfo | null;
  newSessionDraftId: string;
  hasSubagentSessions: boolean;
  setSettingsSection: React.Dispatch<React.SetStateAction<SettingsSection | null>>;
  translate: (key: string) => string;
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
  const [contextUsage, setContextUsage] = useState<{ percent: number | null; contextWindow: number; tokens: number | null } | null>(null);
  const handleContextUsageChange = useCallback((usage: { percent: number | null; contextWindow: number; tokens: number | null } | null) => {
    setContextUsage(usage);
  }, []);

  // Single active panel — only one dropdown open at a time
  const [activeTopPanel, setActiveTopPanel] = useState<"agents" | "branches" | "session" | "codex-subagents" | "debug" | null>(null);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [swarmPanelOpen, setSwarmPanelOpen] = useState(false);
  const [swarmInitialId, setSwarmInitialId] = useState<string | null>(null);
  const [activeSwarmCount, setActiveSwarmCount] = useState(0);
  const openSwarmPanel = useCallback((swarmId?: string | null) => {
    setActiveTopPanel(null);
    setCheckpointModal({ open: false, targetTurnId: null });
    setMobileToolbarMoreOpen(false);
    setSwarmInitialId(swarmId ?? null);
    setSwarmPanelOpen(true);
  }, []);
  const [checkpointModal, setCheckpointModal] = useState<{ open: boolean; targetTurnId: string | null }>({
    open: false,
    targetTurnId: null,
  });
  const openCheckpointModal = useCallback((targetTurnId?: string | null) => {
    setActiveTopPanel(null);
    setSwarmPanelOpen(false);
    setMobileToolbarMoreOpen(false);
    setCheckpointModal({ open: true, targetTurnId: targetTurnId ?? null });
  }, []);
  const [topPanelPos, setTopPanelPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const debugButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeDebugPanel = useCallback((restoreFocus: boolean) => {
    setActiveTopPanel((panel) => panel === "debug" ? null : panel);
    if (restoreFocus) requestAnimationFrame(() => focusIfLost(document, debugButtonRef.current));
  }, []);

  useEffect(() => {
    if (!sessionHasBranches) {
      setActiveTopPanel((panel) => panel === "branches" ? null : panel);
    }
  }, [sessionHasBranches]);

  useEffect(() => {
    if (!hasSubagentSessions) {
      setActiveTopPanel((panel) => panel === "agents" ? null : panel);
    }
  }, [hasSubagentSessions]);

  useEffect(() => {
    if (rightPanelFullWidth) setActiveTopPanel(null);
  }, [rightPanelFullWidth]);

  const toggleTopPanel = useCallback((
    panel: "agents" | "branches" | "session" | "codex-subagents" | "debug",
    keepMobileToolbarOpen = false,
  ) => {
    if (isMobile) setSidebarOpen(false);
    setActiveTopPanel((cur) => cur === panel ? null : panel);
    if (isMobile && isNarrowMobile && keepMobileToolbarOpen) setMobileToolbarMoreOpen(true);
  }, [isMobile, isNarrowMobile]);

  const openSessionStatsPanel = useCallback(() => {
    if (isMobile) setSidebarOpen(false);
    setMobileToolbarMoreOpen(false);
    setActiveTopPanel("session");
  }, [isMobile]);

  // The composer opens Settings too: a bare /mcp opens Settings › MCP (useAgentSession).
  const openSettingsSection = useCallback((section: SettingsSection) => {
    setSettingsSection(section);
  }, []);

  const handleSidebarToggle = useCallback(() => {
    if (isMobile) {
      setActiveTopPanel(null);
      setMobileToolbarMoreOpen(false);
    }
    setSidebarOpen((open) => !open);
  }, [isMobile]);

  const handleExpandSidebar = useCallback(() => {
    setSidebarOpen(true);
  }, []);

  const handleMobileToolbarMoreToggle = useCallback(() => {
    setSidebarOpen(false);
    setActiveTopPanel(null);
    setMobileToolbarMoreOpen((open) => !open);
  }, []);

  const handleRightPanelToggle = useCallback(() => {
    if (!rightPanelOpen && !filePanelActivation.consume()) return;
    if (isMobile) {
      setSidebarOpen(false);
      setActiveTopPanel(null);
      setMobileToolbarMoreOpen(false);
      if (!rightPanelOpen) setMobileNavigationOpen(false);
    }
    setRightPanelOpen((open) => !open);
  }, [filePanelActivation, isMobile, rightPanelOpen]);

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
      const toolbar = mobileToolbarRef.current;
      if (toolbar && event.composedPath().includes(toolbar)) return;
      setMobileToolbarMoreOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMobileToolbarMoreOpen(false);
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [mobileToolbarMoreOpen]);

  useEffect(() => {
    setMobileToolbarMoreOpen(false);
  }, [isMobile, isNarrowMobile, selectedSession?.id, newSessionDraftId]);

  useEffect(() => {
    setMobileNavigationOpen(false);
  }, [isMobile, selectedSession?.id, newSessionDraftId]);


  useEffect(() => {
    if (!activeTopPanel || !topBarRef.current) return;
    const update = () => {
      const topBarRect = topBarRef.current!.getBoundingClientRect();
      if (activeTopPanel === "agents") {
        setTopPanelPos({
          top: topBarRect.bottom,
          left: topBarRect.left,
          width: Math.min(AGENT_PANEL_WIDTH, topBarRect.width),
        });
        return;
      }
      if (activeTopPanel === "codex-subagents") {
        setTopPanelPos({
          top: topBarRect.bottom,
          left: isMobile ? topBarRect.left : Math.max(topBarRect.left, Math.min(topBarRect.left, window.innerWidth - 760)),
          width: isMobile ? topBarRect.width : Math.min(760, topBarRect.width),
        });
        return;
      }
      setTopPanelPos({ top: topBarRect.bottom, left: topBarRect.left, width: topBarRect.width });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(topBarRef.current);
    return () => ro.disconnect();
  }, [activeTopPanel, isMobile]);

  const shortcutsHostRef = useRef<HTMLDivElement>(null);
  const resolveSettingsReturnFocus = useCallback((opener: Element) => resolveSettingsShortcutFocus(shortcutsHostRef.current, opener), []);

  return {
    filePanelActivation,
    explorerVisible,
    handleExplorerVisibilityChange,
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
    accountModalOpen,
    setAccountModalOpen,
    swarmPanelOpen,
    setSwarmPanelOpen,
    swarmInitialId,
    setSwarmInitialId,
    activeSwarmCount,
    setActiveSwarmCount,
    openSwarmPanel,
    checkpointModal,
    setCheckpointModal,
    openCheckpointModal,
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
