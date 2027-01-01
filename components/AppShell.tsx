"use client";

import { useBrowserTabTitle } from "@/hooks/useBrowserTabTitle";
import { isUsableSessionPreview } from "./session-catalog-helpers";
import { hydrateBrowserTabTitleSnapshot } from "@/hooks/useBrowserTabTitle";
import { useTabFavicon } from "@/hooks/useTabFavicon";
import { shouldShowBrowserNotification } from "@/lib/browser-notifications";
import { formatBrowserTabTitle } from "@/lib/browser-tab-appearance";
import { useExclusiveMediaPlayback } from "@/hooks/useExclusiveMediaPlayback";
import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import { getNativeSidebarSwipeStartLimit, useMobileHorizontalSwipe } from "@/hooks/useMobileHorizontalSwipe";
import { getEnhancementPluginSetting, isEnhancementPluginEnabled } from "@/lib/enhancement-preferences-store";
import { useRouter, useSearchParams } from "next/navigation";
import { useGlobalKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { CHAT_SCROLL_STORAGE_KEY, MAX_SAVED_CHAT_POSITIONS, readChatScrollPositions, serializeChatScrollPositions, type ChatScrollPosition } from "@/lib/chat-scroll-position";
import { useTheme } from "@/hooks/useTheme";
import { WebUserCapabilitiesProvider } from "@/hooks/useWebUserCapabilities";
import {
  getSettingsSection,
  setAccountModalOpen,
  setSettingsSection,
} from "@/lib/modal-open-controllers";
import { BRAND_NAME } from "@/lib/branding";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile, useIsNarrowMobile } from "@/hooks/useIsMobile";
import { useViewportHeight } from "@/hooks/useViewportHeight";
import { useAudio } from "@/hooks/useAudio";
import { noteSessionNavigation } from "@/lib/session-view-prefetch";
import { preloadFileViewer } from "@/lib/file-viewer-preload";
import { scheduleIdleUsageLedgerPrefetch } from "@/lib/usage-ledger-client-cache";
import { sendAgentCommand } from "@/lib/agent-client";
import { discardPromptSubmission, discardPromptSubmissionsForSession, getPendingPromptSubmissions, type PendingPromptSubmission } from "@/lib/prompt-submissions";
import { getFileName } from "@/lib/file-paths";
import { resolveExecutionEngine } from "@/lib/execution-engine-context";
import { replaceSessionUrl, newSessionUrl } from "@/lib/session-navigation";
import { getInitialNavigation, withTabOpen, navigationEngine, withoutCwdParameter } from "@/lib/initial-navigation";
import { clearTabOpenNewSession, clearTabOpenSession, getTabOpen, setTabOpenNewSession, setTabOpenSession } from "@/lib/tab-session";
import { OpenSessionContext } from "./open-session-context";
import { clearDraft, getDraft, rekeyDraft } from "@/lib/draft-store";
import { deleteSessionViewSnapshot } from "@/lib/session-view-cache";
import { hydrateInitialEnhancementState } from "@/lib/sidebar-decorations-store";
import { clearLastOpen, setLastOpenSession, workspaceKeyOf } from "@/lib/workspace-memory";
import { getRecentProjects } from "@/lib/project-groups";
import type { SessionInfo } from "@/lib/types";
import type { SettingsSection } from "@/lib/settings-navigation";
import type { SidebarBootstrap, WebUserBootSnapshot } from "@/lib/sidebar-bootstrap";
import type { ChatInputHandle } from "./ChatInput";
import {
  buildNewSessionDraftKey,
  codexSessionConnectionId,
  connectionQuery,
  engineOfNewSessionDraftKey,
  parkedNewSessionDraftKey,
} from "./app-shell/app-shell-helpers";
import { TerminalPanel, DurableStatusBanner, SwarmPanel, CodexSubagentsPanel, SubagentWorkPanel, PhoneScreenPanel } from "./app-shell/AppShellDynamicPanels";
import { useAppShellToolbarRenderers } from "./app-shell/AppShellToolbar";
import { AppShellStyles } from "./app-shell/AppShellStyles";
import { AppShellSidebar } from "./app-shell/AppShellSidebar";
import { AppShellTopBar } from "./app-shell/AppShellTopBar";
import { AppShellChatWindowArea } from "./app-shell/AppShellChatWindowArea";
import { AppShellModals } from "./app-shell/AppShellModals";
import { AppShellRightPanelTabs } from "./app-shell/AppShellRightPanelTabs";
import { useAppShellLayoutAndPanels } from "./app-shell/useAppShellLayoutAndPanels";
import { useUnifiedTasksSync } from "./app-shell/useUnifiedTasksSync";
import { useAppShellSessionLists, deriveAppShellCatalogScope } from "./app-shell/useAppShellSessionLists";
import { useAppShellExecutionEngine } from "./app-shell/useAppShellExecutionEngine";
import { useAppShellFileAndTrustOps } from "./app-shell/useAppShellFileAndTrustOps";
import {
  PHONE_SCREEN_WORK_TAB_ID,
  SUBAGENTS_WORK_TAB_ID,
  SWARM_WORK_TAB_ID,
  workPanelKindOfTab,
  type WorkPanelKind,
} from "@/lib/live-work-tabs";
import { isPhoneOperatorSubagent } from "@/lib/phone-screen-events";
import { useEnhancementPreference } from "@/hooks/useEnhancementPreference";
import { scopedSubagentsForSession } from "@/lib/subagent-scope";

function FileViewerLoading() {
  return <div role="status" style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)", fontSize: 12 }}>正在加载文件预览…</div>;
}

// Non-first-screen panels, dialogs, and drawers are split out of the initial page chunk.
const FileViewer = dynamic(() => preloadFileViewer().then((module) => module.FileViewer), {
  ssr: false,
  loading: FileViewerLoading,
});

function forgetRequestedCwd(cwd: string, router: ReturnType<typeof useRouter>): void {
  clearTabOpenNewSession(cwd);
  const search = window.location.search.replace(/^\?/, "");
  const next = withoutCwdParameter(search);
  if (next !== search) router.replace(`${window.location.pathname}${next ? `?${next}` : ""}`, { scroll: false });
}

export function AppShell({ bootstrap, initialWebUser }: { bootstrap?: SidebarBootstrap; initialWebUser?: WebUserBootSnapshot } = {}) {
  const bootHydratedRef = useRef(false);
  if (!bootHydratedRef.current && typeof window !== "undefined") {
    bootHydratedRef.current = true;
    if (bootstrap?.decorations) {
      hydrateInitialEnhancementState(bootstrap.decorations);
    }
    if (bootstrap?.shellBoot?.browserTitle) {
      hydrateBrowserTabTitleSnapshot(bootstrap.shellBoot.browserTitle);
    }
  }
  useExclusiveMediaPlayback();
  useEffect(() => scheduleIdleUsageLedgerPrefetch(), []);
  const router = useRouter();
  const searchParams = useSearchParams();
  const sidebarNewSessionRef = useRef<(() => boolean) | null>(null);
  const initialConnectionHintRef = useRef(searchParams.get("connectionId"));
  const [initialNavigation, setInitialNavigation] = useState(() => getInitialNavigation(searchParams));
  const initialNavigationRef = useRef(initialNavigation);
  initialNavigationRef.current = initialNavigation;
  useTheme();
  const { locale, t: translate } = useI18n();
  const isMobile = useIsMobile();
  const isNarrowMobile = useIsNarrowMobile();
  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;
  useViewportHeight();

  const { soundEnabled, onSoundToggle, playDoneSound, unlockAudio, soundEnabledRef } = useAudio();
  const handleBackgroundTaskDone = useCallback(() => {
    if (soundEnabledRef.current) playDoneSound();
  }, [playDoneSound, soundEnabledRef]);

  const [selectedSession, setSelectedSession] = useState<SessionInfo | null>(null);
  const [newSessionCwd, setNewSessionCwd] = useState<string | null>(null);
  const [newSessionDraftId, setNewSessionDraftId] = useState("initial");
  const activeNewSessionDraftKeyRef = useRef<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [sessionKey, setSessionKey] = useState(0);
  const [sessionRefreshKey, setSessionRefreshKey] = useState(0);
  const [durableRefreshKey, setDurableRefreshKey] = useState(0);
  const [explorerRefreshKey, setExplorerRefreshKey] = useState(0);
  const [modelsRefreshKey, setModelsRefreshKey] = useState(0);

  const initialSessionId = initialNavigation.sessionId;
  const initialSessionIdRef = useRef(initialSessionId);
  initialSessionIdRef.current = initialSessionId;
  const [activeCwd, setActiveCwd] = useState<string | null>(null);
  const activeCwdRef = useRef<string | null>(null);
  activeCwdRef.current = activeCwd;
  const selectedSessionCwdRef = useRef<string | null>(null);
  selectedSessionCwdRef.current = selectedSession?.cwd ?? null;
  const selectedSessionIdRef = useRef<string | null>(null);
  selectedSessionIdRef.current = selectedSession?.id ?? null;
  const newSessionCwdRef = useRef<string | null>(null);
  newSessionCwdRef.current = newSessionCwd;
  const activeProjectKeyRef = useRef<string | null>(null);
  const [initialSessionRestored, setInitialSessionRestored] = useState<boolean>(() => !initialSessionId);

  // Target cwd whose sidebar sync must not remount the resident chat. A boolean
  // flag leaked whenever the sidebar de-duplicated the matching notify, which
  // swallowed the user's next real project switch; keeping the target cwd makes
  // the suppression self-expiring for any different cwd.
  const suppressCwdBumpRef = useRef<string | null>(initialNavigation.requestedCwd);
  const workspaceRestoreTokenRef = useRef(0);
  const navigationIntentRef = useRef(0);
  const navigationIntentAtRender = navigationIntentRef.current;
  const advanceNavigationIntent = useCallback(() => {
    navigationIntentRef.current += 1;
    return navigationIntentRef.current;
  }, []);
  useLayoutEffect(() => () => {
    advanceNavigationIntent();
    workspaceRestoreTokenRef.current += 1;
  }, [advanceNavigationIntent]);
  const invalidateWorkspaceRestore = useCallback(() => {
    workspaceRestoreTokenRef.current += 1;
  }, []);

  const [sessionScrollPositions] = useState(() => {
    try { return readChatScrollPositions(typeof window === "undefined" ? null : sessionStorage.getItem(CHAT_SCROLL_STORAGE_KEY)); }
    catch { return new Map<string, ChatScrollPosition>(); }
  });
  const sessionScrollPositionsRef = useRef(sessionScrollPositions);
  const handleSessionScrollPositionChange = useCallback((sessionId: string, position: ChatScrollPosition) => {
    const positions = sessionScrollPositionsRef.current;
    positions.delete(sessionId);
    positions.set(sessionId, position);
    if (positions.size > MAX_SAVED_CHAT_POSITIONS) positions.delete(positions.keys().next().value!);
    try { sessionStorage.setItem(CHAT_SCROLL_STORAGE_KEY, serializeChatScrollPositions(positions)); }
    catch { /* Position remains available in memory when storage is unavailable. */ }
  }, []);

  const selectSessionBridgeRef = useRef<(session: SessionInfo, isRestore?: boolean, entryId?: string, blockIndex?: number) => void>(() => {});
  const newSessionBridgeRef = useRef<(sessionId: string, requestedCwd: string, requestedEngine?: "pi" | "codex" | "acp") => void>(() => {});
  const hydrateSessionBridgeRef = useRef<(sessionId: string, intent?: number, providedSession?: SessionInfo) => void>(() => {});
  const handleSessionDeletedRef = useRef<(sessionId: string) => void>(() => {});
  const hasSubagentSessionsRef = useRef(false);
  const openLiveWorkPanelRef = useRef<((kind: WorkPanelKind, options?: { swarmId?: string | null; openCreate?: boolean; agentId?: string | null }) => void) | null>(null);
  const autoNameTimerBridgeRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSessionIdBridgeRef = useRef<string | null>(selectedSession?.id ?? null);
  activeSessionIdBridgeRef.current = selectedSession?.id ?? null;

  const layout = useAppShellLayoutAndPanels({
    initialSidebarCollapsed: initialNavigation.sidebarCollapsed,
    isMobile,
    isNarrowMobile,
    selectedSession,
    newSessionDraftId,
    hasSubagentSessions: hasSubagentSessionsRef.current,
    setSettingsSection,
    translate,
    openLiveWorkPanelRef,
  });
  const {
    filePanelActivation, explorerVisible, handleExplorerVisibilityChange,
    topbarGitVisible, handleTopbarGitVisibilityChange,
    quoteSelectionEnabled, handleQuoteSelectionChange, shellRef, sidebarOpen, setSidebarOpen,
    rightPanelOpen, setRightPanelOpen, rightPanelFullWidth, mobileToolbarMoreOpen,
    setMobileToolbarMoreOpen, mobileNavigationOpen, setMobileNavigationOpen, mobileSidebarReady,
    sidebarResizer, rightPanelResizer, pendingQuotePrompt, setPendingQuotePrompt, topBarRef,
    mobileToolbarRef, overflowTriggerRef, overflowMenuRef, overflowMenuRect, branchTree, setBranchTree, branchActiveLeafId, setBranchActiveLeafId,
    branchSwitchLocked, setBranchSwitchLocked, branchLeafChangeFnRef, sessionHasBranches,
    handleBranchDataChange, handleBranchLeafChange, sessionStats, setSessionStats,
    autoNameStatus, setAutoNameStatus, autoNameTimerRef, activeSessionIdRef,
    handleSessionStatsChange, debugSnapshotReaderRef,
    handleDebugSnapshotReaderChange, contextUsage, handleContextUsageChange, activeTopPanel,
    setActiveTopPanel, swarmPanelOpen, setSwarmPanelOpen, swarmInitialId, setSwarmInitialId,
    swarmInitialCreate, setSwarmInitialCreate, codexInitialAgentId, setCodexInitialAgentId,
    activeSwarmCount, setActiveSwarmCount, openSwarmPanel, openCodexSubagentsPanel, checkpointModal, setCheckpointModal,
    openCheckpointModal, setCheckpointBusy, topPanelPos, debugButtonRef, closeDebugPanel, toggleTopPanel,
    openSessionStatsPanel, openSettingsSection, handleSidebarToggle, handleExpandSidebar,
    handleMobileToolbarMoreToggle, handleRightPanelExpandToggle, handleMobileNavigationOpenChange,
    shortcutsHostRef, resolveSettingsReturnFocus,
  } = layout;
  autoNameTimerBridgeRef.current = autoNameTimerRef.current;

  const lists = useAppShellSessionLists({
    locale,
    selectedSession,
    setSelectedSession,
    setInitialSessionRestored,
    selectSessionRef: selectSessionBridgeRef,
    setRefreshKey,
    setActiveTopPanel,
    setSessionStats,
    autoNameStatus,
    setAutoNameStatus,
    autoNameTimerRef,
    activeSessionIdRef,
    translate,
  });
  const {
    sessionCatalog, localSessions, handleSessionSubmissionChange, clearLocalSessionSubmissionsForSession, handleSessionsChange,
    sessionsWithSelection, activeSessionFamily, hasSubagentSessions, runningSessionIds,
    handleRunningSessionIdsChange, searchTarget, setSearchTarget, handleSearchTargetHandled,
    deliverSessionNotification, handleAttentionNeeded, handleAutoName,
  } = lists;
  hasSubagentSessionsRef.current = hasSubagentSessions;

  const chatInputRef = useRef<ChatInputHandle | null>(null);
  const engineOps = useAppShellExecutionEngine({
    bootstrap,
    router,
    initialNavigation,
    initialNavigationRef,
    initialSessionId,
    initialSessionIdRef,
    initialConnectionHintRef,
    selectedSession,
    selectedSessionIdRef,
    selectedSessionCwdRef,
    newSessionCwdRef,
    activeCwd,
    activeCwdRef,
    navigationIntentRef,

    sessionCatalog,
    activeNewSessionDraftKeyRef,
    chatInputRef,
    suppressCwdBumpRef,
    advanceNavigationIntent,
    invalidateWorkspaceRestore,
    newSessionRef: newSessionBridgeRef,
    forgetRequestedCwd,
    setSelectedSession,
    setNewSessionCwd,
    setNewSessionDraftId,
    setActiveCwd,
    setSessionKey,
    setSearchTarget,
    setBranchTree,
    setBranchActiveLeafId,
    setBranchSwitchLocked,
    setInitialSessionRestored,
    setActiveTopPanel,
    setRefreshKey,
    setInitialNavigation,
  });
  const {
    initialCwdStatus, initialCwdError, handleRetryInitialCwd, handleStartNewSessionFromStaleCwd,
    executionEngine, setExecutionEngine, executionEngineReady, codexNativeMode, codexEnabled, acpEnabled,
    selectedCodexConnectionId, selectedCodexConnectionIdRef, connectionRestoreError,
    activeExecutionEngine, piExecutionReady, executionEngineRef, codexProjectCatalog,
    initialCwdEngineRef, switchExecutionEngine,
  } = engineOps;
  useTabFavicon(executionEngineReady ? activeExecutionEngine : navigationEngine(initialNavigation) ?? activeExecutionEngine, activeCwd, selectedSession?.id ?? null);

  const effectiveNewSessionCwd = newSessionCwd ?? (selectedSession === null && activeCwd ? activeCwd : null);
  const newSessionDraftKey = selectedSession === null && effectiveNewSessionCwd
    ? buildNewSessionDraftKey(newSessionDraftId, activeExecutionEngine)
    : null;
  useLayoutEffect(() => {
    activeNewSessionDraftKeyRef.current = newSessionDraftKey;
  }, [newSessionDraftKey]);
  const showChat = !connectionRestoreError && (selectedSession !== null || effectiveNewSessionCwd !== null);
  const showPlaceholder = initialSessionRestored && !showChat;

  const handleFocusComposer = useCallback(() => { chatInputRef.current?.focusEditable(); }, []);
  const focusComposerNextFrame = useCallback(() => {
    requestAnimationFrame(() => { chatInputRef.current?.focusEditable(); });
  }, []);
  const handleInsertSessionReference = useCallback((session: SessionInfo) => {
    chatInputRef.current?.addSessionReference({
      id: session.id,
      title: session.name || session.firstMessage || session.id,
      cwd: session.cwd,
      modified: session.modified,
    });
    if (isMobile) setSidebarOpen(false);
  }, [isMobile, setSidebarOpen]);

  const hasSubagentWorkScope = Boolean(
    activeSessionFamily?.subagents.length
    || (selectedSession && (activeExecutionEngine === "codex" || activeExecutionEngine === "acp")),
  );
  const fileOps = useAppShellFileAndTrustOps({
    isMobile,
    locale,
    piExecutionReady,
    initialSafetyPolicyMode: bootstrap?.shellBoot?.safetyPolicyMode,
    activeExecutionEngine,
    hasSubagentWorkScope,
    selectedCodexConnectionId,
    selectedSession,
    selectedSessionIdRef,
    activeCwd,
    activeCwdRef,
    newSessionCwdRef,
    effectiveNewSessionCwd,
    activeProjectKeyRef,
    activeNewSessionDraftKeyRef,
    sidebarOpen,
    rightPanelOpen,
    explorerRefreshKey,
    filePanelActivation,
    chatInputRef,
    setRightPanelOpen,
    setSidebarOpen,
    setMobileNavigationOpen,
    setActiveTopPanel,
    setMobileToolbarMoreOpen,
    setExplorerRefreshKey,
    setModelsRefreshKey,
    setSessionKey,
    setRefreshKey,
    setNewSessionCwd,
    setSelectedSession,
    setSettingsSection,
    advanceNavigationIntent,
    invalidateWorkspaceRestore,
    hydrateSelectedSessionRef: hydrateSessionBridgeRef,
  });
  const {
    projectTrustCwd, projectTrust, setProjectTrust, projectTrustDialogOpen,
    setProjectTrustDialogOpen, projectTrustBusy, projectTrustError,
    fileTabs, setFileTabs, activeFileTabId, setActiveFileTabId, setKeptFileTabIds,
    mountedFileTabs, terminalTabs, setTerminalTabs, panelTabs, setPanelTabOrder,
    activeFileTab, activeDiffFiles, handleFileViewerStateChange, handleAtMention,
    handleAtMentions, handleFileLineMention, handleFileEntryMoved, handleFileEntryDeleted,
    handleOpenLinkedFile, handleOpenTerminal, handleTerminalClosed, handleCloseFileTab,
    openSwarmWorkTab, openSubagentsWorkTab, openPhoneWorkTab, closeWorkTab,
    swarmWorkTabOpen, swarmWorkTabInitialId, swarmWorkTabInitialCreate, swarmWorkTabCreateSeq,
    subagentsWorkTabOpen, phoneWorkTabOpen, workTabIds,
    ensureActiveSessionForSwarm, handleTrustProject, openProjectTrustDialog,
    handleProjectTrustChanged, toolSafetyMode, toolSafetyUpdating, handleSelectToolSafetyMode, handleCycleToolSafetyMode,
  } = fileOps;

  const [phoneBridgeAvailable, setPhoneBridgeAvailable] = useState(false);
  const sidebarPhoneShortcutEnabled = useEnhancementPreference("sidebar-phone-screen-shortcut");
  const [phoneControlsOpen, setPhoneControlsOpen] = useState(false);
  const [phoneScreenStatus, setPhoneScreenStatus] = useState<{
    connState: "connecting" | "live" | "paused" | "error";
    fps: number;
    appLabel: string;
  }>({ connState: "connecting", fps: 0, appLabel: "" });
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const saved = window.localStorage.getItem("awp-phone-controls-open");
      if (saved === "1" || saved === "true") {
        setPhoneControlsOpen(true);
      }
    } catch {
      // Ignore storage access errors in private/restricted browsers
    }
  }, []);
  const handlePhoneControlsOpenChange = useCallback((next: boolean) => {
    setPhoneControlsOpen(next);
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem("awp-phone-controls-open", next ? "1" : "0");
    } catch {
      // Ignore storage access errors in private/restricted browsers
    }
  }, []);
  const handleTogglePhoneControls = useCallback(() => {
    setPhoneControlsOpen((prev) => {
      const next = !prev;
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem("awp-phone-controls-open", next ? "1" : "0");
        } catch {
          // Ignore storage access errors in private/restricted browsers
        }
      }
      return next;
    });
  }, []);
  const probePhoneBridge = useCallback(async () => {
    try {
      const res = await fetch("/api/phone-screen/status", { cache: "no-store" });
      if (!res.ok) return false;
      const data = (await res.json()) as { available?: boolean };
      const ok = Boolean(data.available);
      setPhoneBridgeAvailable(ok);
      return ok;
    } catch {
      return false;
    }
  }, []);

  // Probe unconditionally so users can open and control the phone screen even without an active session
  useEffect(() => {
    void probePhoneBridge();
  }, [probePhoneBridge]);

  const openLiveWorkPanel = useCallback((kind: WorkPanelKind, options?: { swarmId?: string | null; openCreate?: boolean; agentId?: string | null }) => {
    if (kind === "swarm") {
      openSwarmWorkTab(options?.swarmId ?? null, { openCreate: Boolean(options?.openCreate) });
    } else if (kind === "phone") {
      openPhoneWorkTab();
    } else {
      openSubagentsWorkTab();
    }
  }, [openPhoneWorkTab, openSubagentsWorkTab, openSwarmWorkTab]);
  openLiveWorkPanelRef.current = openLiveWorkPanel;

  const handleRightPanelToggle = useCallback(() => {
    if (!rightPanelOpen && !filePanelActivation.consume()) return;
    if (isMobile) {
      setSidebarOpen(false);
      setActiveTopPanel(null);
      setMobileToolbarMoreOpen(false);
      if (!rightPanelOpen) setMobileNavigationOpen(false);
    }
    setRightPanelOpen((open) => !open);
  }, [filePanelActivation, isMobile, rightPanelOpen, setActiveTopPanel, setMobileNavigationOpen, setMobileToolbarMoreOpen, setRightPanelOpen, setSidebarOpen]);

  const getDrawerSwipeThreshold = useCallback(() => {
    const value = getEnhancementPluginSetting("mobile-swipe-drawer", "swipeDistance");
    return typeof value === "number" && value > 0 ? value : 30;
  }, []);
  useMobileHorizontalSwipe({
    containerRef: rightPanelResizer.panelRef,
    direction: "right",
    allowOnButtons: true,
    allowWideTouch: true,
    threshold: 60,
    dominantRatio: 1.5,
    getThreshold: () => Math.max(60, getDrawerSwipeThreshold()),
    shouldStart: (event) => {
      if (!rightPanelOpen || !isEnhancementPluginEnabled("mobile-swipe-drawer")) return false;
      if (event.touches.length !== 1) return false;
      const panelEl = rightPanelResizer.panelRef.current;
      const touch = event.touches[0];
      const target = event.target as HTMLElement | null;
      if (!panelEl || !touch || !target) return false;
      if (target.closest("[data-pi-image-zoomed='true'], [data-testid='readonly-gallery-stage']")) return false;
      const panelRect = panelEl.getBoundingClientRect();
      const isLeftEdge = touch.clientX - panelRect.left <= 32;
      const headerEl = target.closest("[data-file-panel-header]");
      const isHeaderChrome = Boolean(headerEl) && !target.closest("button, a, input, textarea, select");
      if (!isLeftEdge && !isHeaderChrome) return false;
      if (!isHeaderChrome && target.closest("[data-pi-inline-image-has-siblings='true'], [data-pi-inline-image-nav]")) return false;
      let cur: Element | null = target;
      while (cur && cur !== panelEl) {
        if (cur instanceof HTMLElement && cur.scrollWidth > cur.clientWidth + 2) {
          try {
            const ox = window.getComputedStyle(cur).overflowX;
            if (ox === "auto" || ox === "scroll" || ox === "overlay" || cur.matches("[role='tablist'], .tab-bar")) {
              return false;
            }
          } catch {}
        }
        cur = cur.parentElement;
      }
      return true;
    },
    onSwipe: () => setRightPanelOpen(false),
  });
  useMobileHorizontalSwipe({
    containerRef: shellRef,
    direction: sidebarOpen ? "left" : "right",
    allowOnButtons: true,
    allowWideTouch: true,
    threshold: 30,
    getThreshold: getDrawerSwipeThreshold,
    shouldStart: (event) => !getSettingsSection() && !rightPanelOpen && !mobileNavigationOpen && isEnhancementPluginEnabled("mobile-swipe-drawer")
      && (sidebarOpen || event.touches[0].clientX <= getNativeSidebarSwipeStartLimit(window.innerWidth)),
    onSwipe: () => setSidebarOpen((open) => !open),
  });

  // sessionStorage is empty during SSR. Applying the tab's remembered session
  // in the useState initializer made the first client tree differ from the
  // server HTML (sidebar "select project" vs ""). Restore after mount instead.
  useLayoutEffect(() => {
    const navigationEntry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const isReload = navigationEntry?.type === "reload";
    const next = withTabOpen(initialNavigation, getTabOpen(), { isReload });
    // Record an explicitly opened composer before its asynchronous cwd check,
    // so a subsequent reload does not resurrect the previous tab session.
    if (!isReload && initialNavigation.requestedCwd && !initialNavigation.sessionId) {
      setTabOpenNewSession(initialNavigation.requestedCwd, undefined, next.engine);
    }
    if (next === initialNavigation) return;
    setInitialNavigation(next);
    if (next.sessionId) setInitialSessionRestored(false);
  }, [initialNavigation]);

  // Warm the split file viewer chunk shortly after the shell mounts so a later
  // local-file link click on a busy session does not wait for module download
  // and parse. A short timer starts even when the main thread never goes idle.
  useEffect(() => {
    let cancelled = false;
    const warm = () => { if (!cancelled) void preloadFileViewer().catch(() => {}); };
    const timer = window.setTimeout(warm, 150);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, []);

  // Persist every active-session transition, including new and forked sessions
  // that bypass the sidebar selection handler. Transient sessions do not yet
  // carry projectKey, so use the active project identity until hydration.
  // The workspace memory is shared by every tab; the tab memory keeps this
  // tab's own session so a reload does not follow another tab's last pick.
  // New session is a selection too: remember the composer cwd so reload stays
  // on that UI instead of resurrecting the previous chat.
  useEffect(() => {
    if (selectedSession) {
      const projectKey = selectedSession.projectKey
        ?? activeProjectKeyRef.current
        ?? workspaceKeyOf(selectedSession);
      setLastOpenSession(projectKey, selectedSession.id);
      setTabOpenSession(selectedSession.id);
      return;
    }
    if (newSessionCwd && executionEngineReady) setTabOpenNewSession(newSessionCwd, undefined, executionEngine);
  }, [executionEngine, executionEngineReady, newSessionCwd, selectedSession]);


  const handleSelectNewSessionProjectCwd = useCallback((
    cwd: string | null,
    projectRoot?: string | null,
    projectKey?: string | null,
  ) => {
    if (!cwd) return;
    if (selectedSessionIdRef.current || selectedSession !== null) return;
    invalidateWorkspaceRestore();
    advanceNavigationIntent();
    const nextProject = projectKey ?? projectRoot ?? cwd;
    activeProjectKeyRef.current = nextProject;
    activeCwdRef.current = cwd;
    newSessionCwdRef.current = cwd;
    setActiveCwd(cwd);
    setNewSessionCwd(cwd);
    const engine = executionEngineRef.current;
    replaceSessionUrl(
      newSessionUrl(cwd, engine)
      + (engine === "codex" ? connectionQuery(selectedCodexConnectionIdRef.current) : ""),
    );
    focusComposerNextFrame();
  }, [advanceNavigationIntent, focusComposerNextFrame, invalidateWorkspaceRestore, selectedSession]);

  const handleCwdChange = useCallback((
    cwd: string | null,
    projectRoot?: string | null,
    projectKey?: string | null,
  ) => {
    invalidateWorkspaceRestore();
    const currentFreshCwd = (typeof newSessionCwdRef !== "undefined" ? newSessionCwdRef.current : null)
      ?? newSessionCwd
      ?? (typeof activeCwdRef !== "undefined" ? activeCwdRef.current : null)
      ?? activeCwd;
    setActiveCwd(cwd);
    // Skip if cwd is null (initial mount).
    if (!cwd) return;
    const normalizeCwdKey = (value: string) => {
      const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
      return /^[a-z]:/i.test(normalized) ? normalized.toLowerCase() : normalized;
    };
    const newProject = projectKey ?? projectRoot ?? cwd;
    const currentProject = activeProjectKeyRef.current
      ?? (selectedSession ? workspaceKeyOf(selectedSession) : null);

    // Keep the project identity in sync during the initial URL restore without
    // remounting the just-created or restored chat. Only the matching cwd that
    // was armed gets suppressed (ignoring trailing slashes / separator style);
    // any other cwd clears the stale target and proceeds.
    const suppressedCwd = suppressCwdBumpRef.current;
    if (suppressedCwd !== null) {
      suppressCwdBumpRef.current = null;
      if (normalizeCwdKey(cwd) === normalizeCwdKey(suppressedCwd)) return;
    }
    activeProjectKeyRef.current = newProject;
    // When the sidebar syncs selectedCwd to the session the user just selected
    // (e.g. clicking a Codex worktree row or cross-project search result where
    // projectKey formats differ), never tear down that selected session.
    if (selectedSession !== null && selectedSession.cwd === cwd) {
      return;
    }
    // The server may hydrate a normalized key after a custom cwd is already
    // active. Updating identity for the exact same cwd is not a user switch.
    if (currentFreshCwd === cwd && currentProject !== newProject) return;
    // Existing sessions stay open when the worktree selector moves within the
    // same project. A fresh composer must remount when its effective cwd moves,
    // otherwise its already-created runtime would keep sending to the old cwd.
    const sameCodexWorkspace = Boolean(
      selectedSession?.codexWorkspaceKey && selectedSession.codexWorkspaceKey === newProject,
    );
    if (
      (currentProject === newProject || sameCodexWorkspace)
      && (selectedSession !== null || currentFreshCwd === cwd)
    ) {
      return;
    }
    advanceNavigationIntent();
    // Close any session that belongs to a different project — it no longer
    // matches the selected project directory.
    const previousDraftKey = activeNewSessionDraftKeyRef.current;
    const activeEngine = executionEngineRef.current;
    const parkFn = typeof parkedNewSessionDraftKey === "function"
      ? parkedNewSessionDraftKey
      : ((c: string) => `parked-new:${c}`);
    const buildDraftKey = typeof buildNewSessionDraftKey === "function"
      ? buildNewSessionDraftKey
      : ((id: string, eng: "pi" | "codex" | "acp") => `new:engine:${eng}:${id || "initial"}`);
    const prevEngine = (typeof engineOfNewSessionDraftKey === "function"
      ? engineOfNewSessionDraftKey(previousDraftKey)
      : null) ?? activeEngine;
    if (previousDraftKey && currentFreshCwd) {
      rekeyDraft(previousDraftKey, parkFn(currentFreshCwd, prevEngine));
    }
    const draftId = typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const draftKey = buildDraftKey(draftId, activeEngine);
    rekeyDraft(parkFn(cwd, activeEngine), draftKey);
    setNewSessionDraftId(draftId);
    activeNewSessionDraftKeyRef.current = draftKey;
    setSelectedSession(null);
    setNewSessionCwd(cwd);
    setSessionKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    setBranchSwitchLocked(false);
    setActiveTopPanel((panel) => panel === "debug" ? panel : null);
    replaceSessionUrl(newSessionUrl(cwd, executionEngineRef.current) + (executionEngineRef.current === "codex" ? connectionQuery(selectedCodexConnectionIdRef.current) : ""));
    if (currentProject !== newProject) {
      // File tabs are keyed by absolute path, so tabs opened in the previous
      // project must not linger. Same-project worktree switches keep them.
      setFileTabs([]);
      setKeptFileTabIds([]);
      if (!activeFileTabId || activeFileTabId.startsWith("file:")) {
        setActiveFileTabId(null);
        setRightPanelOpen(false);
      }
      // Switching projects always lands on the new-session composer for the
      // target project; never auto-open that project's previously remembered
      // session, which used to jump the user out of the fresh composer.
    }
  }, [activeCwd, activeFileTabId, advanceNavigationIntent, invalidateWorkspaceRestore, newSessionCwd, selectedSession]);

  const handleSelectSession = useCallback((session: SessionInfo, isRestore = false, entryId?: string, blockIndex?: number) => {
    noteSessionNavigation();
    const previousEngine = executionEngineRef.current;
    const engine = resolveExecutionEngine(undefined, previousEngine, session.id);
    executionEngineRef.current = engine;
    setExecutionEngine(engine);
    advanceNavigationIntent();
    setSearchTarget(entryId ? { sessionId: session.id, entryId, blockIndex } : null);
    invalidateWorkspaceRestore();
    const activeDraftKey = activeNewSessionDraftKeyRef.current;
    const activeDraftCwd = newSessionCwd ?? (selectedSession === null ? activeCwd : null);
    const parkFn = typeof parkedNewSessionDraftKey === "function"
      ? parkedNewSessionDraftKey
      : ((c: string) => `parked-new:${c}`);
    const draftEngine = (typeof engineOfNewSessionDraftKey === "function"
      ? engineOfNewSessionDraftKey(activeDraftKey)
      : null) ?? previousEngine;
    if (activeDraftKey && activeDraftCwd) {
      rekeyDraft(activeDraftKey, parkFn(activeDraftCwd, draftEngine));
    }
    activeNewSessionDraftKeyRef.current = null;
    // Adopt an explicitly selected session before the sidebar reports its cwd.
    const projectKey = workspaceKeyOf(session);
    if (activeProjectKeyRef.current !== projectKey) {
      setFileTabs([]);
      setKeptFileTabIds([]);
      if (!activeFileTabId || activeFileTabId.startsWith("file:")) {
        setActiveFileTabId(null);
        setRightPanelOpen(false);
      }
      setActiveTopPanel((panel) => panel === "debug" ? panel : null);
    }
    activeProjectKeyRef.current = projectKey;
    // Re-clicking the already-open session must not remount the chat and
    // re-run the positioning cycle. Revalidate history in its current owner.
    // Only skip remounting when the effective
    // cwd context already matches — otherwise a pending cwd move still needs
    // the full re-select flow.
    if (!isRestore && selectedSession) {
      const sameProject =
        workspaceKeyOf(selectedSession) === workspaceKeyOf(session);
      if (selectedSession.id === session.id && sameProject) {
        // A resident session can outlive an address-bar change to a cwd link.
        // Keep the current tab's deep link aligned even when the chat does not remount.
        replaceSessionUrl(`?session=${encodeURIComponent(session.id)}`);
        setSessionRefreshKey((key) => key + 1);
        if (isMobile) setSidebarOpen(false);
        if (!entryId) focusComposerNextFrame();
        return;
      }
    }
    setNewSessionCwd(null);
    setSelectedSession(session);
    setSessionKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    setBranchSwitchLocked(false);
    branchLeafChangeFnRef.current = null;
    setInitialSessionRestored(true);
    // On mobile, collapse the overlay drawer so the chat is revealed after pick.
    if (isMobile && !isRestore) setSidebarOpen(false);
    if (isRestore) {
      // Suppress the redundant sessionKey bump that would come from the
      // onCwdChange effect firing after setSelectedCwd in the sidebar
      suppressCwdBumpRef.current = session.cwd ?? null;
    }
    // Session selection is client state; updating its shareable URL must
    // preserve the shell and resident chat rather than navigate the RSC tree.
    if (!isRestore || new URLSearchParams(window.location.search).get("session") !== session.id) {
      replaceSessionUrl(`?session=${encodeURIComponent(session.id)}`);
    }
    if (!isRestore && !entryId) {
      focusComposerNextFrame();
    }
  }, [activeCwd, activeFileTabId, advanceNavigationIntent, focusComposerNextFrame, invalidateWorkspaceRestore, isMobile, newSessionCwd, selectedSession]);

  const handleNewSession = useCallback((sessionId: string, requestedCwd: string, requestedEngine?: "pi" | "codex" | "acp") => {
    noteSessionNavigation();
    // The sidebar owns the selected cwd. Codex validates its workspace on the
    // server before creating a runtime; pending startup metadata must not turn
    // a visible project's New action into a no-op or redirect it elsewhere.
    const cwd = requestedCwd;
    if (!cwd) return;
    const previousDraftKey = activeNewSessionDraftKeyRef.current;
    const previousEngine = executionEngineRef.current;
    const engine = requestedEngine ?? resolveExecutionEngine(undefined, previousEngine, selectedSessionIdRef.current);
    executionEngineRef.current = engine;
    setExecutionEngine(engine);
    advanceNavigationIntent();
    invalidateWorkspaceRestore();
    const parkFn = typeof parkedNewSessionDraftKey === "function"
      ? parkedNewSessionDraftKey
      : ((c: string) => `parked-new:${c}`);
    const buildDraftKey = typeof buildNewSessionDraftKey === "function"
      ? buildNewSessionDraftKey
      : ((id: string, eng: "pi" | "codex" | "acp") => `new:engine:${eng}:${id || "initial"}`);
    if (previousDraftKey) {
      const prevEngine = (typeof engineOfNewSessionDraftKey === "function"
        ? engineOfNewSessionDraftKey(previousDraftKey)
        : null) ?? previousEngine;
      rekeyDraft(previousDraftKey, parkFn(cwd, prevEngine));
    }
    const normalizedDraftId = sessionId && sessionId.trim()
      ? sessionId.trim()
      : (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
    const draftKey = buildDraftKey(normalizedDraftId, engine);
    rekeyDraft(parkFn(cwd, engine), draftKey);
    activeNewSessionDraftKeyRef.current = draftKey;
    setNewSessionDraftId(normalizedDraftId);
    setSelectedSession(null);
    setNewSessionCwd(cwd);
    setSessionKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    setBranchSwitchLocked(false);
    setActiveTopPanel((panel) => panel === "debug" ? panel : null);
    if (isMobileRef.current) setSidebarOpen(false);
    replaceSessionUrl(newSessionUrl(cwd, engine) + (engine === "codex" ? connectionQuery(selectedCodexConnectionIdRef.current) : ""));
    focusComposerNextFrame();
  }, [advanceNavigationIntent, focusComposerNextFrame, invalidateWorkspaceRestore]);


  // Global keyboard shortcuts (handles Esc, Ctrl+Alt+N etc.)
  useGlobalKeyboardShortcuts({
    onNewSession: (cwd: string) => {
      if (!sidebarNewSessionRef.current?.()) handleNewSession(`kb-${Date.now()}`, cwd);
    },
    activeCwd,
  });

  // Client-built transient SessionInfo (new session / fork) may lack the
  // server-computed projectKey, which the same-project check in
  // handleCwdChange relies on. Prefer metadata already in memory; otherwise
  // hydrate this session without refetching the full sidebar catalogue.
  const hydrateSelectedSession = useCallback((
    sessionId: string,
    intent = navigationIntentRef.current,
    providedSession?: SessionInfo,
  ) => {
    const apply = (full: SessionInfo) => {
      if (intent !== navigationIntentRef.current) return;
      setSelectedSession((prev) => {
        if (prev?.id !== sessionId) return prev;
        const preserveFirstMessage =
          !isUsableSessionPreview(full.firstMessage)
          && isUsableSessionPreview(prev.firstMessage);
        return {
          ...prev,
          ...full,
          firstMessage: preserveFirstMessage ? prev.firstMessage : full.firstMessage,
          transient: full.transient ?? false,
        };
      });
    };

    if (providedSession?.submissionPending && !providedSession.path) return;

    const catalogued = sessionCatalog.find((session) => session.id === sessionId);
    if (catalogued && (catalogued.submissionPending && !catalogued.path)) return;
    if (catalogued && !catalogued.detailsPending && !catalogued.transient) {
      apply(catalogued);
      return;
    }
    if (providedSession?.projectKey && !providedSession.detailsPending && !providedSession.transient) {
      apply(providedSession);
      return;
    }

    // A single-session read supplies server-computed project metadata without
    // repeating the full sidebar catalogue request for this same transition.
    void fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json().catch(() => ({})) as { info?: SessionInfo; code?: string };
        if (response.status === 410 || data.code === "session_deleted") {
          handleSessionDeletedRef.current(sessionId);
          return;
        }
        if (!response.ok || !data.info) return;
        apply(data.info);
      })
      .catch(() => {});
  }, [sessionCatalog]);

  const handleOpenSession = useCallback(async (sessionId: string) => {
    const intent = advanceNavigationIntent();
    // Prefer the catalogue the sidebar already delivered: selecting from it
    // avoids a full detail round trip just to obtain the SessionInfo.
    const catalogued = sessionCatalog.find((s) => s.id === sessionId);
    if (catalogued && !catalogued.transient) {
      if (intent !== navigationIntentRef.current) return;
      handleSelectSession(catalogued);
      return;
    }
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({})) as { info?: SessionInfo; error?: string; code?: string };
      if (response.status === 410 || data.code === "session_deleted") {
        handleSessionDeletedRef.current(sessionId);
        return;
      }
      if (!response.ok || !data.info) throw new Error(data.error ?? `HTTP ${response.status}`);
      if (intent !== navigationIntentRef.current) return;
      handleSelectSession(data.info);
    } catch (error) {
      if (intent !== navigationIntentRef.current) return;
      console.error("[agent-web] failed to open session:", error instanceof Error ? error.message : error);
    }
  }, [advanceNavigationIntent, handleSelectSession, sessionCatalog]);

  // Called by ChatWindow when a new session gets its real id from pi
  const handleSessionCreated = useCallback((session: SessionInfo, sourceDraftKey: string) => {
    handleSessionSubmissionChange(sourceDraftKey, { ...session, name: session.name ?? (isUsableSessionPreview(session.firstMessage) ? undefined : "新会话") });
    if (activeNewSessionDraftKeyRef.current !== sourceDraftKey) {
      setRefreshKey((k) => k + 1);
      return;
    }
    const intent = advanceNavigationIntent();
    const projectKey = session.projectKey ?? activeProjectKeyRef.current ?? undefined;
    const sessionWithProject = projectKey ? { ...session, projectKey } : session;
    setRefreshKey((k) => k + 1);
    invalidateWorkspaceRestore();
    activeNewSessionDraftKeyRef.current = null;
    setNewSessionCwd(null);
    setSelectedSession(sessionWithProject);
    hydrateSelectedSession(session.id, intent, sessionWithProject);
    replaceSessionUrl(`?session=${encodeURIComponent(session.id)}`);
  }, [advanceNavigationIntent, invalidateWorkspaceRestore, hydrateSelectedSession, handleSessionSubmissionChange]);

  const handleAgentEnd = useCallback(() => {
    setRefreshKey((k) => k + 1);
    setExplorerRefreshKey((k) => k + 1);
    setDurableRefreshKey((k) => k + 1);
    if (selectedSession) hydrateSelectedSession(selectedSession.id);

    if (selectedSession?.relation?.kind === "subagent") return;
    if (!shouldShowBrowserNotification()) return;
    const targetSession = selectedSession;
    deliverSessionNotification({
      targetSession,
      title: targetSession?.name ?? translate("i18n.sessionComplete"),
      body: translate("i18n.taskFinished"),
      tag: targetSession ? `pi-session-complete:${targetSession.id}` : "pi-session-complete",
    });
  }, [deliverSessionNotification, hydrateSelectedSession, selectedSession, translate]);

  const handleExplorerRefresh = useCallback(() => {
    setExplorerRefreshKey((k) => k + 1);
  }, []);

  const handleSessionForked = useCallback((newSessionId: string) => {
    if (navigationIntentAtRender !== navigationIntentRef.current) {
      setRefreshKey((k) => k + 1);
      return;
    }
    const intent = advanceNavigationIntent();
    invalidateWorkspaceRestore();
    activeNewSessionDraftKeyRef.current = null;
    setRefreshKey((k) => k + 1);
    setSessionKey((k) => k + 1);
    setNewSessionCwd(null);
    const forkedSession = {
      ...(selectedSession ?? { path: "", cwd: "", created: "", modified: "", messageCount: 0, firstMessage: "" }),
      id: newSessionId,
      transient: false,
    };
    setSelectedSession(forkedSession);
    hydrateSelectedSession(newSessionId, intent, forkedSession);
    replaceSessionUrl(`?session=${encodeURIComponent(newSessionId)}`);
  }, [advanceNavigationIntent, hydrateSelectedSession, invalidateWorkspaceRestore, navigationIntentAtRender, selectedSession]);

  const handleAskInNewChat = useCallback(async (
    prompt: string,
    sourceSessionId: string,
    sourceEntryId: string,
  ) => {
    const intent = navigationIntentAtRender;
    const result = await sendAgentCommand<{ newSessionId?: string }>(sourceSessionId, {
      type: "fork_branch",
      entryId: sourceEntryId,
    });
    if (!result?.newSessionId) throw new Error(translate("chat.quoteForkFailed"));
    if (intent !== navigationIntentRef.current) {
      setRefreshKey((k) => k + 1);
      return;
    }
    setPendingQuotePrompt({ sessionId: result.newSessionId, text: prompt });
    handleSessionForked(result.newSessionId);
  }, [handleSessionForked, navigationIntentAtRender, translate]);

  const handleInitialRestoreDone = useCallback(() => {
    setInitialSessionRestored(true);
  }, []);

  const clearDeletedWorkspaceMemory = useCallback((sessionId: string, selected: SessionInfo | null) => {
    if (!sessionId) return;
    if (selected?.id === sessionId) {
      clearLastOpen(workspaceKeyOf(selected));
      if (selected.cwd) clearLastOpen(selected.cwd);
    }
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const raw = window.localStorage.getItem("pi-web:last-open-by-workspace");
        if (raw) {
          const parsed = JSON.parse(raw) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            for (const [workspaceKey, rememberedId] of Object.entries(parsed as Record<string, unknown>)) {
              if (rememberedId === sessionId) clearLastOpen(workspaceKey);
            }
          }
        }
      }
    } catch {
      // Storage unavailable — best-effort cleanup.
    }
  }, []);

  const cleanupDeletedSessionLocalArtifacts = useCallback((sessionId: string, selected: SessionInfo | null) => {
    if (!sessionId) return;
    discardPromptSubmissionsForSession(sessionId);
    clearLocalSessionSubmissionsForSession(sessionId);
    clearDraft(sessionId);
    deleteSessionViewSnapshot(sessionId);
    clearTabOpenSession(sessionId);
    clearDeletedWorkspaceMemory(sessionId, selected);
  }, [clearDeletedWorkspaceMemory, clearLocalSessionSubmissionsForSession]);

  const replaceClearedSessionUrl = useCallback((sessionId: string, cwd?: string | null) => {
    if (sessionId.startsWith("codex:")) {
      const deletedConnectionId = codexSessionConnectionId(sessionId);
      const destination = cwd ? newSessionUrl(cwd, "codex") : "?engine=codex";
      replaceSessionUrl(destination + connectionQuery(deletedConnectionId));
    } else if (sessionId.startsWith("acp:")) {
      replaceSessionUrl(cwd ? newSessionUrl(cwd, "acp") : "?engine=acp");
    } else {
      replaceSessionUrl(cwd ? `?cwd=${encodeURIComponent(cwd)}` : (typeof window !== "undefined" ? window.location.pathname : "/"));
    }
  }, []);

  const handleSessionDeleted = useCallback((sessionId: string) => {
    invalidateWorkspaceRestore();
    setRefreshKey((k) => k + 1);
    cleanupDeletedSessionLocalArtifacts(sessionId, selectedSession);
    if (selectedSession?.id === sessionId) {
      const cwd = selectedSession.cwd;
      const deletedEngine = resolveExecutionEngine(undefined, executionEngineRef.current, sessionId);
      const draftId = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      const draftKey = cwd ? buildNewSessionDraftKey(draftId, deletedEngine) : null;
      if (draftKey && cwd) {
        rekeyDraft(parkedNewSessionDraftKey(cwd, deletedEngine), draftKey);
      }
      setNewSessionDraftId(draftId);
      activeNewSessionDraftKeyRef.current = draftKey;
      setSelectedSession(null);
      setNewSessionCwd(cwd ?? null);
      setSessionKey((k) => k + 1);
      setBranchTree([]);
      setBranchActiveLeafId(null);
      setBranchSwitchLocked(false);
      setActiveTopPanel((panel) => panel === "debug" ? panel : null);
      replaceClearedSessionUrl(sessionId, cwd);
    } else if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("session") === sessionId) {
      const fallbackCwd = new URLSearchParams(window.location.search).get("cwd");
      replaceClearedSessionUrl(sessionId, fallbackCwd);
    }
  }, [cleanupDeletedSessionLocalArtifacts, invalidateWorkspaceRestore, replaceClearedSessionUrl, selectedSession]);
  handleSessionDeletedRef.current = handleSessionDeleted;

  const handlePendingSessionRejected = useCallback((sessionId: string) => {
    if (!sessionId) return;
    invalidateWorkspaceRestore();
    setRefreshKey((k) => k + 1);
    discardPromptSubmissionsForSession(sessionId);
    clearLocalSessionSubmissionsForSession(sessionId);
    deleteSessionViewSnapshot(sessionId);
    clearTabOpenSession(sessionId);
    clearDeletedWorkspaceMemory(sessionId, selectedSession);
    if (selectedSession?.id === sessionId) {
      const cwd = selectedSession.cwd;
      const rejectedEngine = resolveExecutionEngine(undefined, executionEngineRef.current, sessionId);
      const draftId = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      const draftKey = cwd ? buildNewSessionDraftKey(draftId, rejectedEngine) : null;
      if (draftKey && cwd) {
        const currentDraft = getDraft(sessionId);
        if (currentDraft && (currentDraft.value || currentDraft.images?.length || currentDraft.files?.length || currentDraft.references?.length)) {
          rekeyDraft(sessionId, draftKey, currentDraft);
        } else {
          rekeyDraft(parkedNewSessionDraftKey(cwd, rejectedEngine), draftKey);
        }
      }
      clearDraft(sessionId);
      setNewSessionDraftId(draftId);
      activeNewSessionDraftKeyRef.current = draftKey;
      setSelectedSession(null);
      setNewSessionCwd(cwd ?? null);
      setSessionKey((k) => k + 1);
      setBranchTree([]);
      setBranchActiveLeafId(null);
      setBranchSwitchLocked(false);
      setActiveTopPanel((panel) => panel === "debug" ? panel : null);
      replaceClearedSessionUrl(sessionId, cwd);
    } else if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("session") === sessionId) {
      const fallbackCwd = new URLSearchParams(window.location.search).get("cwd");
      replaceClearedSessionUrl(sessionId, fallbackCwd);
    }
  }, [clearDeletedWorkspaceMemory, clearLocalSessionSubmissionsForSession, invalidateWorkspaceRestore, replaceClearedSessionUrl, selectedSession]);

  const handleDiscardPendingSession = useCallback((sessionOrId: SessionInfo | string) => {
    const sessionId = typeof sessionOrId === "string" ? sessionOrId : sessionOrId.id;
    if (!sessionId) return;
    cleanupDeletedSessionLocalArtifacts(sessionId, selectedSession);
    if (selectedSession?.id === sessionId) {
      handleSessionDeleted(sessionId);
    }
  }, [cleanupDeletedSessionLocalArtifacts, handleSessionDeleted, selectedSession]);

  const handleDiscardSavedPrompt = useCallback((submission: PendingPromptSubmission) => {
    discardPromptSubmission(submission.requestId, submission.sessionId);
    if (!getPendingPromptSubmissions().some((row) => row.sessionId === submission.sessionId)) {
      clearLocalSessionSubmissionsForSession(submission.sessionId);
      if (selectedSession?.id === submission.sessionId && (selectedSession.submissionPending || selectedSession.transient)) {
        handleSessionDeleted(submission.sessionId);
      }
    }
  }, [clearLocalSessionSubmissionsForSession, handleSessionDeleted, selectedSession]);

  const handleOpenFile = fileOps.handleOpenFile;
  selectSessionBridgeRef.current = handleSelectSession;
  newSessionBridgeRef.current = handleNewSession;
  hydrateSessionBridgeRef.current = hydrateSelectedSession;

  const { customTitle: customBrowserTabTitle, appearance: browserTabAppearance } = useBrowserTabTitle();
  const activeCwdName = activeCwd ? getFileName(activeCwd) || activeCwd : null;
  const windowTitle = activeCwdName ? `${activeCwdName} - ${BRAND_NAME}` : BRAND_NAME;
  const extensionWindowTitleRef = useRef<{ projectCwd: string | null; title: string } | null>(null);

  useEffect(() => {
    if (extensionWindowTitleRef.current?.projectCwd !== activeCwd) {
      extensionWindowTitleRef.current = null;
    }
    const syncWindowTitle = (event?: Event) => {
      const requestedTitle = (event as CustomEvent<{ title?: unknown }> | undefined)?.detail?.title;
      if (typeof requestedTitle === "string") {
        extensionWindowTitleRef.current = { projectCwd: activeCwd, title: requestedTitle };
      }
      if (browserTabAppearance) {
        const title = formatBrowserTabTitle(browserTabAppearance, { project: activeCwdName || "", agent: activeExecutionEngine === "codex" ? "Codex" : activeExecutionEngine === "acp" ? "Antigravity" : "Pi Agent", text: customBrowserTabTitle, app: BRAND_NAME });
        if (document.title !== title) document.title = title;
        return;
      }
      if (customBrowserTabTitle) {
        if (document.title !== customBrowserTabTitle) document.title = customBrowserTabTitle;
        return;
      }
      const requestedBase = extensionWindowTitleRef.current?.projectCwd === activeCwd
        ? extensionWindowTitleRef.current.title
        : windowTitle;
      if (document.title !== requestedBase) document.title = requestedBase;
    };

    syncWindowTitle();
    window.addEventListener("pi-enh-title-change", syncWindowTitle);
    return () => {
      window.removeEventListener("pi-enh-title-change", syncWindowTitle);
    };
  }, [activeCwd, windowTitle, customBrowserTabTitle, browserTabAppearance, activeCwdName, activeExecutionEngine]);

  useEffect(() => {
    const onOpenSession = (event: Event) => {
      const sessionId = (event as CustomEvent<{ sessionId?: unknown }> | undefined)?.detail?.sessionId;
      if (typeof sessionId !== "string" || !sessionId.trim()) return;
      void handleOpenSession(sessionId.trim());
    };
    const onSessionReload = (event: Event) => {
      const sessionId = (event as CustomEvent<{ sessionId?: unknown }> | undefined)?.detail?.sessionId;
      if (typeof sessionId !== "string" || !sessionId.trim()) return;
      const trimmedId = sessionId.trim();
      if (selectedSessionIdRef.current === trimmedId) {
        setRefreshKey((k) => k + 1);
        setSessionRefreshKey((k) => k + 1);
        hydrateSelectedSession(trimmedId);
        return;
      }
      void handleOpenSession(trimmedId);
    };
    window.addEventListener("pi-enh-open-session", onOpenSession);
    window.addEventListener("pi-enh:session-reload", onSessionReload);
    return () => {
      window.removeEventListener("pi-enh-open-session", onOpenSession);
      window.removeEventListener("pi-enh:session-reload", onSessionReload);
    };
  }, [handleOpenSession, hydrateSelectedSession, selectedSessionIdRef]);

  const {
    catalogEngine,
    catalogConnectionId,
    chatConnectionId,
    scopedLocalSessions,
    scopedCodexProjectCatalog,
    sidebarCodexProjects,
  } = deriveAppShellCatalogScope({
    selectedSession,
    activeExecutionEngine,
    executionEngine,
    executionEngineReady,
    initialSessionId,
    initialSessionRestored,
    codexNativeMode,
    selectedCodexConnectionId,
    localSessions,
    codexProjectCatalog,
  });

  const unifiedTasksSync = useUnifiedTasksSync({
    selectedSession,
    activeSessionFamily,
    activeExecutionEngine,
    runningSessionIds,
    activeTopPanel,
    locale,
  });

  useEffect(() => {
    const activeCount =
      unifiedTasksSync.snapshot.counts.running + unifiedTasksSync.snapshot.counts.waitingDecision;
    setActiveSwarmCount(activeCount);
  }, [
    setActiveSwarmCount,
    unifiedTasksSync.snapshot.counts.running,
    unifiedTasksSync.snapshot.counts.waitingDecision,
  ]);

  const parentSessionForSubagent = useMemo(() => {
    if (selectedSession?.relation?.kind !== "subagent" || !selectedSession.relation.parentSessionId) {
      return null;
    }
    const parentId = selectedSession.relation.parentSessionId;
    if (activeSessionFamily?.root.id === parentId) {
      return {
        id: parentId,
        title: activeSessionFamily.root.name || activeSessionFamily.root.firstMessage || parentId,
      };
    }
    const found = sessionsWithSelection.find((s) => s.id === parentId);
    return {
      id: parentId,
      title: found ? (found.name || found.firstMessage || parentId) : "主对话",
    };
  }, [selectedSession, activeSessionFamily, sessionsWithSelection]);

  const handleReturnToParentSession = useCallback((parentId: string) => {
    const target = activeSessionFamily?.root.id === parentId
      ? activeSessionFamily.root
      : sessionsWithSelection.find((s) => s.id === parentId);
    if (target) {
      handleSelectSession(target);
      return;
    }
    void handleOpenSession(parentId);
  }, [activeSessionFamily, handleOpenSession, handleSelectSession, sessionsWithSelection]);

  const {
    renderProjectTrustWarning, renderChatToolbarActions, renderTitleActionButton,
    renderTasksButton, renderBranchesButton, renderSessionStatsButton,
    renderTerminalButton, renderCheckpointButton,
    renderSafetyModeButton, renderDebugButton, renderMainFileToggle, buildOverflowItems,
  } = useAppShellToolbarRenderers({ activeCwd, activeExecutionEngine, chatConnectionId, activeFileTabId, activeSessionFamily, activeSwarmCount, activeTopPanel, autoNameStatus, branchActiveLeafId, branchSwitchLocked, branchTree, checkpointModal, contextUsage, debugButtonRef, handleAutoName, handleBranchLeafChange, handleSelectToolSafetyMode, handleCycleToolSafetyMode, handleOpenTerminal, handleRightPanelToggle, hasSubagentSessions, locale, mobileToolbarMoreOpen, openCheckpointModal, openProjectTrustDialog, piExecutionReady, projectTrust, rightPanelOpen, selectedSession, sessionHasBranches, sessionStats, setActiveTopPanel, setCheckpointModal, setMobileToolbarMoreOpen, setRightPanelOpen, setSwarmInitialId, setSwarmPanelOpen, showChat, swarmPanelOpen, tasksSnapshot: unifiedTasksSync.snapshot, terminalTabs, toggleTopPanel, toolSafetyMode, toolSafetyUpdating, topBarRef, translate });
  const [gitDiffModalOpen, setGitDiffModalOpen] = useState(false);
  const [artifactCanvas, setArtifactCanvas] = useState<import("@/lib/artifact-preview").ArtifactCanvasPayload | null>(null);
  useEffect(() => {
    const onOpenArtifact = (event: Event) => {
      const detail = (event as CustomEvent<import("@/lib/artifact-preview").ArtifactCanvasPayload>).detail;
      if (detail?.code) setArtifactCanvas(detail);
    };
    window.addEventListener("pi:open-artifact-canvas", onOpenArtifact);
    return () => window.removeEventListener("pi:open-artifact-canvas", onOpenArtifact);
  }, []);
  const openGitDiffModal = useCallback(() => setGitDiffModalOpen(true), []);
  useEffect(() => {
    const onOpenDiffModal = () => setGitDiffModalOpen(true);
    window.addEventListener("pi:open-git-diff-modal", onOpenDiffModal);
    return () => window.removeEventListener("pi:open-git-diff-modal", onOpenDiffModal);
  }, []);
  const handleReviewDiffWithAi = useCallback((prompt: string) => {
    const targetSessionId = selectedSession?.id;
    if (!targetSessionId) {
      chatInputRef.current?.insertText(prompt);
      return;
    }
    void sendAgentCommand(targetSessionId, {
      type: "prompt",
      message: prompt,
      ...(runningSessionIds.has(targetSessionId) ? { streamingBehavior: "followUp" } : {}),
    });
  }, [selectedSession?.id, sendAgentCommand, runningSessionIds, chatInputRef]);

  const [sidebarProjects, setSidebarProjects] = useState<Array<{ cwd: string; label: string; projectRoot?: string | null; projectKey?: string | null }>>([]);
  const handleProjectsChange = useCallback((projects: Array<{ cwd: string; label: string; projectRoot?: string | null; projectKey?: string | null }>) => {
    setSidebarProjects(projects);
  }, []);

  const openSessionInApp = useCallback((sessionId: string) => {
    void handleOpenSession(sessionId);
    return true;
  }, [handleOpenSession]);

  const sidebarCtx = useMemo(() => ({
    bootstrap, catalogConnectionId, catalogEngine, codexEnabled, acpEnabled, connectionRestoreError,
    executionEngine, executionEngineReady, explorerRefreshKey, explorerVisible,
    handleAtMention, handleAtMentions, handleBackgroundTaskDone, handleCwdChange,
    handleDiscardPendingSession, handleExplorerRefresh, handleFocusComposer,
    handleInsertSessionReference, handleInitialRestoreDone, handleNewSession,
    handleOpenFile, handleFileEntryMoved, handleFileEntryDeleted, handleOpenTerminal,
    handleRunningSessionIdsChange, handleSelectSession, handleSessionDeleted,
    handleProjectsChange, handleSessionsChange, initialCwdEngineRef, initialNavigation, initialSessionId,
    localSessions, mobileSidebarReady, newSessionCwd, piExecutionReady, projectTrustCwd,
    refreshKey, rightPanelFullWidth, scopedCodexProjectCatalog, scopedLocalSessions,
    selectedSession, setAccountModalOpen, setSettingsSection, setSidebarOpen,
    shortcutsHostRef, sidebarCodexProjects, sidebarNewSessionRef, sidebarOpen,
    sidebarResizer, switchExecutionEngine, translate,
    phoneBridgeAvailable, phoneWorkTabOpen, activeFileTabId, rightPanelOpen,
    sidebarPhoneShortcutEnabled, openPhoneWorkTab, closeWorkTab, locale,
  }), [
    bootstrap, catalogConnectionId, catalogEngine, codexEnabled, acpEnabled, connectionRestoreError,
    executionEngine, executionEngineReady, explorerRefreshKey, explorerVisible,
    handleAtMention, handleAtMentions, handleBackgroundTaskDone, handleCwdChange,
    handleDiscardPendingSession, handleExplorerRefresh, handleFocusComposer,
    handleInsertSessionReference, handleInitialRestoreDone, handleNewSession,
    handleOpenFile, handleFileEntryMoved, handleFileEntryDeleted, handleOpenTerminal,
    handleRunningSessionIdsChange, handleSelectSession, handleSessionDeleted,
    handleProjectsChange, handleSessionsChange, initialCwdEngineRef, initialNavigation, initialSessionId,
    localSessions, mobileSidebarReady, newSessionCwd, piExecutionReady, projectTrustCwd,
    refreshKey, rightPanelFullWidth, scopedCodexProjectCatalog, scopedLocalSessions,
    selectedSession, setSidebarOpen, shortcutsHostRef, sidebarCodexProjects,
    sidebarNewSessionRef, sidebarOpen, sidebarResizer, switchExecutionEngine, translate,
    phoneBridgeAvailable, phoneWorkTabOpen, activeFileTabId, rightPanelOpen,
    sidebarPhoneShortcutEnabled, openPhoneWorkTab, closeWorkTab, locale,
  ]);

  const sessionsById = useMemo(
    () => new Map(sessionsWithSelection.map((session) => [session.id, session])),
    [sessionsWithSelection],
  );
  const workPanelSubagents = useMemo(
    () => scopedSubagentsForSession(activeSessionFamily, selectedSession?.id ?? null, sessionsById),
    [activeSessionFamily, selectedSession?.id, sessionsById],
  );

  const activeWorkPanelKind = workPanelKindOfTab(activeFileTabId);
  const activeCodexSubagentCount = (unifiedTasksSync.snapshot.activeItems || []).filter((item) =>
    (item.kind === "codex_subagent" || item.kind === "acp_subagent") && item.status === "running").length;
  const showCodexSubagentPanel = Boolean(
    selectedSession
    && (activeExecutionEngine === "codex" || activeExecutionEngine === "acp")
    && (activeCodexSubagentCount > 0 || workPanelSubagents.length === 0),
  );

  // The subagent work panel is only valid while the selected session is
  // associated with scoped subagents (or owns a Codex/ACP subagent list).
  useEffect(() => {
    if (!subagentsWorkTabOpen) return;
    if (showCodexSubagentPanel) return;
    if (workPanelSubagents.length > 0) return;
    closeWorkTab("subagents");
  }, [closeWorkTab, showCodexSubagentPanel, subagentsWorkTabOpen, workPanelSubagents.length]);

  const activePhoneSubagent = useMemo(() => {
    for (const sub of workPanelSubagents) {
      if (isPhoneOperatorSubagent(sub) && runningSessionIds.has(sub.id)) {
        return sub;
      }
    }
    return null;
  }, [runningSessionIds, workPanelSubagents]);
  // Phone screen drawer is strictly manual-open only (never auto-pops on session open or tool/subagent activity).

  const topBarCtx = useMemo(() => ({
    activeCwd, activeExecutionEngine, activeSessionFamily, activeSwarmCount, chatConnectionId,
    checkpointModal, codexInitialAgentId, ensureActiveSessionForSwarm, explorerRefreshKey,
    handleExplorerRefresh, handleOpenSession, hydrateSelectedSession, openCodexSubagentsPanel,
    openGitDiffModal, openSwarmPanel, parentSession: parentSessionForSubagent,
    openSwarmWorkTab, openSubagentsWorkTab, openPhoneWorkTab, swarmWorkTabOpen, subagentsWorkTabOpen, phoneWorkTabOpen,
    phoneBridgeAvailable, phoneActive: Boolean(activePhoneSubagent),
    activeFileTabId, closeWorkTab,
    refreshTasksNow: unifiedTasksSync.refreshNow, setActiveSwarmCount, setCheckpointBusy,
    setCheckpointModal, setCodexInitialAgentId, setExplorerRefreshKey, setRefreshKey,
    setSessionRefreshKey, setSwarmBoardsFromPanel: unifiedTasksSync.setSwarmBoardsFromPanel,
    setSwarmInitialCreate, setSwarmInitialId, swarmBoardsCount: unifiedTasksSync.swarmBoards.length,
    swarmInitialCreate, swarmInitialId, tasksLoading: unifiedTasksSync.loading,
    tasksSnapshot: unifiedTasksSync.snapshot, activeTopPanel, branchActiveLeafId,
    branchSwitchLocked, branchTree, closeDebugPanel, contextUsage,
    debugSnapshotReaderRef, handleBranchLeafChange,
    handleMobileNavigationOpenChange, handleMobileToolbarMoreToggle, handleSelectSession,
    handleSidebarToggle, locale, mobileNavigationOpen, mobileToolbarMoreOpen, mobileToolbarRef,
    overflowMenuRect, overflowMenuRef, overflowTriggerRef, piExecutionReady, projectTrust,
    renderBranchesButton, renderChatToolbarActions, renderCheckpointButton, renderDebugButton,
    renderMainFileToggle, renderProjectTrustWarning, renderSafetyModeButton, renderSessionStatsButton,
    renderTasksButton, renderTerminalButton, renderTitleActionButton, buildOverflowItems,
    rightPanelOpen,
    runningSessionIds, selectedSession, sessionHasBranches, sessionStats, sessionsWithSelection,
    setActiveTopPanel, setMobileToolbarMoreOpen, showChat, sidebarOpen, toggleTopPanel,
    toolSafetyMode, toolSafetyUpdating, handleSelectToolSafetyMode, topBarRef, topPanelPos,
    topbarGitVisible, translate,
  }), [
    activeCwd, activeExecutionEngine, activeSessionFamily, activeSwarmCount, chatConnectionId,
    checkpointModal, codexInitialAgentId, ensureActiveSessionForSwarm, explorerRefreshKey,
    handleExplorerRefresh, handleOpenSession, hydrateSelectedSession, openCodexSubagentsPanel,
    openGitDiffModal, openSwarmPanel, parentSessionForSubagent, openSwarmWorkTab, openSubagentsWorkTab, openPhoneWorkTab,
    swarmWorkTabOpen, subagentsWorkTabOpen, phoneWorkTabOpen, phoneBridgeAvailable, activePhoneSubagent, activeFileTabId, closeWorkTab, unifiedTasksSync.refreshNow,
    setActiveSwarmCount, setCheckpointBusy, setCheckpointModal, setCodexInitialAgentId,
    setExplorerRefreshKey, setRefreshKey, setSessionRefreshKey,
    unifiedTasksSync.setSwarmBoardsFromPanel, setSwarmInitialCreate, setSwarmInitialId,
    unifiedTasksSync.swarmBoards.length, swarmInitialCreate, swarmInitialId,
    unifiedTasksSync.loading, unifiedTasksSync.snapshot, activeTopPanel, branchActiveLeafId,
    branchSwitchLocked, branchTree, closeDebugPanel, contextUsage,
    debugSnapshotReaderRef, handleBranchLeafChange,
    handleMobileNavigationOpenChange, handleMobileToolbarMoreToggle, handleSelectSession,
    handleSidebarToggle, locale, mobileNavigationOpen, mobileToolbarMoreOpen, mobileToolbarRef,
    overflowMenuRect, overflowMenuRef, overflowTriggerRef, piExecutionReady, projectTrust,
    renderBranchesButton, renderChatToolbarActions, renderCheckpointButton, renderDebugButton,
    renderMainFileToggle, renderProjectTrustWarning, renderSafetyModeButton, renderSessionStatsButton,
    renderTasksButton, renderTerminalButton, renderTitleActionButton, buildOverflowItems,
    rightPanelOpen,
    runningSessionIds, selectedSession, sessionHasBranches, sessionStats, sessionsWithSelection,
    setActiveTopPanel, setMobileToolbarMoreOpen, showChat, sidebarOpen, toggleTopPanel,
    toolSafetyMode, toolSafetyUpdating, handleSelectToolSafetyMode, topBarRef, topPanelPos,
    topbarGitVisible, translate,
  ]);

  const chatProjectOptions = useMemo(() => {
    const out: Array<{ cwd: string; label: string; projectRoot?: string | null; projectKey?: string | null }> = [];
    const seen = new Set<string>();
    for (const p of sidebarProjects) {
      if (!p?.cwd || seen.has(p.cwd)) continue;
      seen.add(p.cwd);
      out.push(p);
    }
    if (out.length === 0) {
      if (activeExecutionEngine === "codex") {
        for (const p of sidebarCodexProjects) {
          if (!p?.cwd || seen.has(p.cwd)) continue;
          seen.add(p.cwd);
          out.push({
            cwd: p.cwd,
            label: p.name && p.name !== getFileName(p.cwd) ? `${p.name} (${p.cwd})` : p.cwd,
            projectRoot: p.cwd,
            projectKey: p.key ?? null,
          });
        }
      } else {
        const fallbackSessions = localSessions.length > 0 ? localSessions : (bootstrap?.sessions ?? []);
        for (const p of getRecentProjects(fallbackSessions)) {
          if (!p?.root || seen.has(p.root)) continue;
          seen.add(p.root);
          out.push({
            cwd: p.root,
            label: p.root,
            projectRoot: p.root,
            projectKey: p.key,
          });
        }
      }
    }
    return out;
  }, [sidebarProjects, activeExecutionEngine, sidebarCodexProjects, localSessions, bootstrap?.sessions]);

  const initialModelNames = bootstrap?.shellBoot?.initialModelNames;
  const chatWindowCtx = useMemo(() => ({
    acpEnabled, activeCwd, activeExecutionEngine, chatConnectionId, chatInputRef, chatProjectOptions, codexEnabled, effectiveNewSessionCwd,
    executionEngine, executionEngineReady, handleAgentEnd, handleAskInNewChat,
    handleAttentionNeeded, handleBranchDataChange, handleContextUsageChange,
    handleDebugSnapshotReaderChange, handleDiscardPendingSession, handleDiscardSavedPrompt, handlePendingSessionRejected,
    handleCwdChange, handleSelectNewSessionProjectCwd, handleExpandSidebar, handleMobileNavigationOpenChange, handleOpenLinkedFile,
    handleOpenSession, handleRetryInitialCwd, handleReturnToParentSession,
    handleSearchTargetHandled, handleStartNewSessionFromStaleCwd, handleSessionCreated,
    handleSessionForked, handleSessionScrollPositionChange, handleSessionStatsChange,
    handleSessionSubmissionChange, initialCwdError, initialCwdStatus,
    initialModelNames, initialNavigation, locale, mobileNavigationOpen,
    modelsRefreshKey, newSessionCwd, newSessionDraftKey, onSoundToggle, openCheckpointModal,
    openSessionStatsPanel, openSettingsSection, openSwarmPanel, parentSessionForSubagent,
    pendingQuotePrompt, piExecutionReady, playDoneSound, quoteSelectionEnabled, runningSessionIds,
    searchTarget, selectedSession, sessionKey, sessionRefreshKey, sessionScrollPositionsRef,
    setPendingQuotePrompt, showChat, showPlaceholder, sidebarOpen, soundEnabled, switchExecutionEngine, translate, unlockAudio,
  }), [
    acpEnabled, activeCwd, activeExecutionEngine, chatConnectionId, chatInputRef, chatProjectOptions, codexEnabled, effectiveNewSessionCwd,
    executionEngine, executionEngineReady, handleAgentEnd, handleAskInNewChat,
    handleAttentionNeeded, handleBranchDataChange, handleContextUsageChange,
    handleDebugSnapshotReaderChange, handleDiscardPendingSession, handleDiscardSavedPrompt, handlePendingSessionRejected,
    handleCwdChange, handleSelectNewSessionProjectCwd, handleExpandSidebar, handleMobileNavigationOpenChange, handleOpenLinkedFile,
    handleOpenSession, handleRetryInitialCwd, handleReturnToParentSession,
    handleSearchTargetHandled, handleStartNewSessionFromStaleCwd, handleSessionCreated,
    handleSessionForked, handleSessionScrollPositionChange, handleSessionStatsChange,
    handleSessionSubmissionChange, initialCwdError, initialCwdStatus,
    initialModelNames, initialNavigation, locale, mobileNavigationOpen,
    modelsRefreshKey, newSessionCwd, newSessionDraftKey, onSoundToggle, openCheckpointModal,
    openSessionStatsPanel, openSettingsSection, openSwarmPanel, parentSessionForSubagent,
    pendingQuotePrompt, piExecutionReady, playDoneSound, quoteSelectionEnabled, runningSessionIds,
    searchTarget, selectedSession, sessionKey, sessionRefreshKey, sessionScrollPositionsRef,
    setPendingQuotePrompt, showChat, showPlaceholder, sidebarOpen, soundEnabled, switchExecutionEngine, translate, unlockAudio,
  ]);

  // Touch right-swipe-to-close for the right-side file viewer panel / drawer.
  useEffect(() => {
    const panelEl = rightPanelResizer.panelRef.current;
    if (!panelEl || !rightPanelOpen || rightPanelFullWidth) return;

    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let dragging = false;
    let cancelled = false;
    let lastDx = 0;
    let snapBackTimer: ReturnType<typeof setTimeout> | null = null;

    const clearInlineStyles = () => {
      panelEl.style.transform = "";
      panelEl.style.transition = "";
    };

    const snapBack = () => {
      panelEl.style.transition = "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)";
      panelEl.style.transform = "translate3d(0, 0, 0)";
      if (snapBackTimer) clearTimeout(snapBackTimer);
      snapBackTimer = setTimeout(() => {
        snapBackTimer = null;
        clearInlineStyles();
      }, 240);
    };

    const hasHorizontallyScrollableAncestor = (target: Element | null): boolean => {
      let node: Element | null = target;
      while (node && node !== panelEl) {
        const tag = node.tagName.toLowerCase();
        if (tag === "pre" || tag === "code" || node.classList.contains("overflow-x-auto")) {
          if (node.scrollWidth > node.clientWidth + 1) return true;
        }
        if (node.scrollWidth > node.clientWidth + 1 && node.scrollLeft > 0) {
          return true;
        }
        node = node.parentElement;
      }
      return false;
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [data-no-drawer-swipe]")) return;
      const sel = typeof window !== "undefined" ? window.getSelection?.() : null;
      if (sel && sel.toString().length > 0) return;

      const panelRect = panelEl.getBoundingClientRect();
      const fromLeftEdge = touch.clientX - panelRect.left < 36;
      const fromEmptyState = Boolean(target?.closest("[data-file-panel-empty]"));
      const fromHeader = Boolean(target?.closest("[data-file-panel-header], .file-viewer-toolbar"));

      if (!fromLeftEdge && !fromEmptyState && !fromHeader && hasHorizontallyScrollableAncestor(target)) {
        return;
      }

      if (snapBackTimer) {
        clearTimeout(snapBackTimer);
        snapBackTimer = null;
      }
      startX = touch.clientX;
      startY = touch.clientY;
      startTime = Date.now();
      dragging = false;
      cancelled = false;
      lastDx = 0;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (cancelled || !startTime || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (!dragging) {
        if (dx > 10 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          dragging = true;
          panelEl.style.transition = "none";
        } else if (Math.abs(dy) > 10 || dx < -10) {
          cancelled = true;
          return;
        } else {
          return;
        }
      }

      const clampedDx = Math.max(0, dx);
      lastDx = clampedDx;
      panelEl.style.transform = `translate3d(${clampedDx}px, 0, 0)`;
      if (event.cancelable) event.preventDefault();
    };

    const onTouchEnd = () => {
      if (!startTime) return;
      const elapsed = Math.max(1, Date.now() - startTime);
      const wasDragging = dragging;
      const dx = lastDx;
      startTime = 0;
      dragging = false;
      cancelled = false;
      lastDx = 0;

      if (!wasDragging) return;
      const panelWidth = panelEl.getBoundingClientRect().width || 320;
      const velocity = dx / elapsed;
      const shouldClose = dx > Math.min(96, panelWidth * 0.28) || (velocity > 0.45 && dx > 40);

      if (shouldClose) {
        clearInlineStyles();
        setRightPanelOpen(false);
      } else {
        snapBack();
      }
    };

    const onTouchCancel = () => {
      if (!startTime) return;
      const wasDragging = dragging;
      startTime = 0;
      dragging = false;
      cancelled = false;
      lastDx = 0;
      if (wasDragging) snapBack();
    };

    panelEl.addEventListener("touchstart", onTouchStart, { passive: true });
    panelEl.addEventListener("touchmove", onTouchMove, { passive: false });
    panelEl.addEventListener("touchend", onTouchEnd, { passive: true });
    panelEl.addEventListener("touchcancel", onTouchCancel, { passive: true });

    return () => {
      if (snapBackTimer) clearTimeout(snapBackTimer);
      clearInlineStyles();
      panelEl.removeEventListener("touchstart", onTouchStart);
      panelEl.removeEventListener("touchmove", onTouchMove);
      panelEl.removeEventListener("touchend", onTouchEnd);
      panelEl.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [rightPanelFullWidth, rightPanelOpen, rightPanelResizer.panelRef, setRightPanelOpen]);

  return (
    <WebUserCapabilitiesProvider initialWebUser={initialWebUser ?? bootstrap?.webUserBoot}>
    <OpenSessionContext.Provider value={openSessionInApp}>
    <AppShellStyles />
    <div ref={shellRef} className="ag-app-shell" {...filePanelActivation.props} style={{
      display: "flex",
      width: "100%",
      height: "var(--app-viewport-height, 100dvh)",
      paddingLeft: "env(safe-area-inset-left)",
      paddingRight: "env(safe-area-inset-right)",
      overflow: "hidden",
      background: "var(--ag-shell-bg, var(--bg-panel))",
    }}>
      <AppShellSidebar ctx={sidebarCtx} />
      {/* Center: chat */}
      <div className="ag-center-column" inert={rightPanelFullWidth || (isMobile && rightPanelOpen)} style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minWidth: 0, isolation: "isolate", position: "relative", zIndex: 0 }}>
        {/* Top bar with sidebar toggle */}
        <div ref={topBarRef} style={{ flexShrink: 0, background: "var(--ow-topbar-bg, transparent)" }}>
        <AppShellTopBar ctx={topBarCtx} />
        {isMobile && renderProjectTrustWarning(true)}
        {piExecutionReady && showChat && selectedSession && !(selectedSession.submissionPending && !selectedSession.path) && (
          <DurableStatusBanner
            sessionId={selectedSession.id}
            refreshKey={sessionRefreshKey + durableRefreshKey}
            onOpenCheckpoints={openCheckpointModal}
            onActionComplete={() => setDurableRefreshKey((k) => k + 1)}
          />
        )}
        </div>

        <AppShellChatWindowArea ctx={chatWindowCtx} />
      </div>

      <div
        aria-hidden="true"
        className={`right-panel-overlay-backdrop${rightPanelOpen ? " is-open" : ""}`}
        onClick={() => setRightPanelOpen(false)}
      />
      {rightPanelOpen && (
        <div
          {...rightPanelResizer.separatorProps}
          inert={rightPanelFullWidth}
          aria-controls="file-panel"
          className={`panel-resize-handle right-panel-resize-handle${rightPanelResizer.isResizing ? " is-resizing" : ""}`}
          data-resize-handle="right-panel"
          title={`${translate("layout.resizeFilePanel")}: ${translate("layout.resizeHint")}`}
        />
      )}

      {/* Right panel: file viewer — always mounted, width animated via CSS */}
      <div
        ref={rightPanelResizer.panelRef}
        id="file-panel"
        inert={!rightPanelOpen}
        aria-hidden={!rightPanelOpen}
        onDoubleClick={(event) => {
          const target = event.target as Element;
          if (target.closest("[data-file-panel-header], .file-viewer-toolbar") && !target.closest("button, a, input, textarea, select, [role='tab']")) setRightPanelOpen(false);
        }}
        className={`right-panel-container ag-right-panel${rightPanelOpen ? " right-panel-open" : " right-panel-closed"}${rightPanelFullWidth ? " right-panel-full-width" : ""}${rightPanelResizer.isResizing ? " right-panel-resizing" : ""}`}
        style={{
          "--right-panel-width": `${rightPanelResizer.width}px`,
          display: "flex",
          flexDirection: "column",
          borderLeft: "1px solid var(--border)",
          background: "var(--ag-canvas-bg, var(--bg))",
        } as React.CSSProperties}
      >
        <AppShellRightPanelTabs ctx={{ piExecutionReady, terminalTabs, fileTabs, panelTabs, setPanelTabOrder, rightPanelOpen, activeCwd, activeExecutionEngine, selectedSession, activeFileTabId, setActiveFileTabId, handleCloseFileTab, setRightPanelOpen, setFileTabs, setTerminalTabs, rightPanelFullWidth, handleRightPanelExpandToggle, translate, setSessionKey, locale, isPhoneTabActive: activeFileTabId === PHONE_SCREEN_WORK_TAB_ID, phoneControlsOpen, onTogglePhoneControls: handleTogglePhoneControls, phoneScreenStatus }} />
        {/* Keep up to 3 recent file viewers mounted (hidden when inactive) so switching
            tabs is instant and preserves iframe state; inactive tabs disable file watches. */}
        <div style={{ flex: 1, minHeight: 0, overflow: "hidden", paddingBottom: "env(safe-area-inset-bottom)" }}>
          {mountedFileTabs.map((tab) => {
            const isActive = tab.id === activeFileTabId;
            const activeAndOpen = rightPanelOpen && isActive;
            const tabRevision = tab.viewerRevision ?? 0;
            return (
              <div
                key={`${tab.id}:${tabRevision}`}
                hidden={!isActive}
                style={{ width: "100%", height: "100%" }}
              >
                <FileViewer
                  filePath={tab.filePath!}
                  cwd={tab.cwd ?? activeCwd ?? undefined}
                  sourceSessionId={tab.sourceSessionId}
                  executionEngine={tab.executionEngine}
                  connectionId={tab.connectionId}
                  gitRefreshKey={explorerRefreshKey}
                  diffFiles={activeDiffFiles}
                  onSelectDiffFile={(nextPath) => {
                    handleOpenFile(nextPath, getFileName(nextPath), {
                      modeHint: "diff",
                      sourceSessionId: tab.sourceSessionId,
                      executionEngine: tab.executionEngine,
                      connectionId: tab.connectionId,
                      cwd: tab.cwd ?? activeCwd ?? undefined,
                    });
                  }}
                  initialDisplayMode={tab.initialDisplayMode}
                  initialPage={tab.page}
                  initialLines={tab.lines}
                  initialState={tab.viewerState}
                  active={activeAndOpen}
                  watchEnabled={rightPanelOpen}
                  onStateChange={(viewerState) => handleFileViewerStateChange(
                    tab.id,
                    tabRevision,
                    viewerState,
                  )}
                  onMentionLines={activeAndOpen ? handleFileLineMention : undefined}
                  onAtMention={handleAtMention}
                  onInsertReviewPrompt={(prompt) => {
                    chatInputRef.current?.insertText(prompt);
                    if (isMobile) { setRightPanelOpen(false); setSidebarOpen(false); }
                  }}
                  onSendReviewPrompt={async (prompt) => {
                    const targetSessionId = tab.sourceSessionId ?? selectedSession?.id;
                    if (!targetSessionId) {
                      chatInputRef.current?.insertText(prompt);
                      return;
                    }
                    await sendAgentCommand(targetSessionId, {
                      type: "prompt",
                      message: prompt,
                      ...(runningSessionIds.has(targetSessionId) ? { streamingBehavior: "followUp" } : {}),
                    });
                    if (isMobile) { setRightPanelOpen(false); setSidebarOpen(false); }
                  }}
                  onGitChanged={handleExplorerRefresh}
                  onOpenFile={(filePath, page) => handleOpenFile(
                    filePath,
                    getFileName(filePath),
                    {
                      sourceSessionId: tab.sourceSessionId,
                      executionEngine: tab.executionEngine,
                      connectionId: tab.connectionId,
                      cwd: tab.cwd,
                      page,
                    },
                  )}
                />
              </div>
            );
          })}
          {activeFileTabId === SWARM_WORK_TAB_ID && (
            <div data-right-work-panel="swarm" style={{ width: "100%", height: "100%", minHeight: 0, display: "flex" }}>
              <SwarmPanel
                open={rightPanelOpen}
                mode="inline"
                sessionId={selectedSession?.id ?? null}
                cwd={activeCwd ?? null}
                initialSwarmId={swarmWorkTabInitialId}
                initialCreate={swarmWorkTabInitialCreate}
                initialCreateSeq={swarmWorkTabCreateSeq}
                defaultExecutionEngine={activeExecutionEngine}
                onBoardsChange={unifiedTasksSync.setSwarmBoardsFromPanel}
                onActiveCountChange={setActiveSwarmCount}
                onEnsureSession={ensureActiveSessionForSwarm}
                onOpenWorkerSession={handleOpenSession ? (sessionId: string) => {
                  if (isMobile) setRightPanelOpen(false);
                  void handleOpenSession(sessionId);
                } : undefined}
                onOpenGitDiffReview={activeCwd ? () => openGitDiffModal() : undefined}
                onClose={() => closeWorkTab("swarm")}
              />
            </div>
          )}
          {activeFileTabId === PHONE_SCREEN_WORK_TAB_ID && (
            <div data-right-work-panel="phone" style={{ width: "100%", height: "100%", minHeight: 0, display: "flex" }}>
              <PhoneScreenPanel
                active={Boolean(rightPanelOpen && activeFileTabId === PHONE_SCREEN_WORK_TAB_ID)}
                locale={locale}
                controlsOpen={phoneControlsOpen}
                onControlsOpenChange={handlePhoneControlsOpenChange}
                onStatusChange={setPhoneScreenStatus}
                hideInlineToggle
              />
            </div>
          )}
          {activeFileTabId === SUBAGENTS_WORK_TAB_ID && (
            <div data-right-work-panel="subagents" style={{ width: "100%", height: "100%", minHeight: 0, display: "flex", flexDirection: "column" }}>
              {showCodexSubagentPanel && selectedSession ? (
                <CodexSubagentsPanel
                  embedded
                  sessionId={selectedSession.id}
                  sessionTitle={selectedSession.name || selectedSession.id}
                  isMobile={isMobile}
                  initialAgentId={codexInitialAgentId ?? null}
                  parentRunning={Boolean(runningSessionIds.has(selectedSession.id))}
                  onClose={() => closeWorkTab("subagents")}
                />
              ) : (
                <SubagentWorkPanel
                  embedded
                  subagents={workPanelSubagents}
                  runningSessionIds={runningSessionIds}
                  selectedSessionId={selectedSession?.id ?? null}
                  locale={locale}
                  onOpenSession={handleSelectSession ? (sessionId: string) => {
                    if (!workPanelSubagents.some((item) => item.id === sessionId)) return;
                    const target = sessionsWithSelection.find((item) => item.id === sessionId);
                    if (target) handleSelectSession(target);
                    else void handleOpenSession(sessionId);
                    if (isMobile) setRightPanelOpen(false);
                  } : undefined}
                />
              )}
            </div>
          )}
          {!activeFileTab?.filePath && !activeWorkPanelKind && ((!piExecutionReady && activeExecutionEngine !== "acp") || !terminalTabs.some((tab) => tab.id === activeFileTabId)) ? (
            <div data-file-panel-empty="true" style={{ height: "100%", display: "flex", flexDirection: "column", gap: 12, alignItems: "center", justifyContent: "center", color: "var(--text-dim)", fontSize: 12, padding: "0 20px", textAlign: "center" }}>
              <span>{translate("files.noneOpen")}</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
                {(piExecutionReady || activeExecutionEngine === "acp") && activeCwd && (
                  <button
                    type="button"
                    data-file-panel-open-terminal="true"
                    onClick={() => handleOpenTerminal(activeCwd)}
                    style={{ padding: "5px 11px", borderRadius: 7, border: "1px solid var(--ow-border, var(--border))", background: "var(--ow-card-bg, var(--bg-hover))", color: "var(--text-muted)", fontSize: 11.5, cursor: "pointer" }}
                  >
                    {locale?.toLowerCase().startsWith("en") ? "Open Terminal" : "打开工作区终端"}
                  </button>
                )}
                {!sidebarOpen && (
                  <button
                    type="button"
                    data-file-panel-open-sidebar="true"
                    onClick={() => {
                      if (isMobile) setRightPanelOpen(false);
                      setSidebarOpen(true);
                    }}
                    style={{ padding: "5px 11px", borderRadius: 7, border: "1px solid var(--ow-border, var(--border))", background: "transparent", color: "var(--text-muted)", fontSize: 11.5, cursor: "pointer" }}
                  >
                    {translate("sidebar.show")}
                  </button>
                )}
              </div>
            </div>
          ) : null}
          {(piExecutionReady || activeExecutionEngine === "acp") && terminalTabs.map((tab) => (
            <div key={tab.id} hidden={tab.id !== activeFileTabId} style={{ width: "100%", height: "100%" }}>
              <TerminalPanel
                tab={tab}
                active={rightPanelOpen && tab.id === activeFileTabId}
                onRestart={() => setTerminalTabs((tabs) => tabs.map((item) => item.id === tab.id ? { ...item, closing: "restart" } : item))}
                onClosed={() => handleTerminalClosed(tab)}
                onCloseError={() => setTerminalTabs((tabs) => tabs.map((item) => item.id === tab.id ? { ...item, closing: undefined } : item))}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
    <AppShellModals ctx={{ activeCwd, artifactCanvas, setArtifactCanvas, explorerRefreshKey, gitDiffModalOpen, handleExplorerRefresh, handleReviewDiffWithAi, setGitDiffModalOpen, activeExecutionEngine, checkpointModal, ensureActiveSessionForSwarm, explorerVisible, handleExplorerVisibilityChange, topbarGitVisible, handleTopbarGitVisibilityChange, handleOpenSession, handleProjectTrustChanged, handleQuoteSelectionChange, handleTrustProject, hydrateSelectedSession, openProjectTrustDialog, piExecutionReady, projectTrust, projectTrustBusy, projectTrustCwd, projectTrustDialogOpen, projectTrustError, quoteSelectionEnabled, resolveSettingsReturnFocus, runningSessionIds, selectedSession, setActiveSwarmCount, setCheckpointModal, setExplorerRefreshKey, setModelsRefreshKey, setProjectTrust, setProjectTrustDialogOpen, setRefreshKey, setSessionKey, setSessionRefreshKey, setSwarmInitialId, setSwarmPanelOpen, swarmInitialId, swarmPanelOpen }} />
    </OpenSessionContext.Provider>
    </WebUserCapabilitiesProvider>
  );
}
