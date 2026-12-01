"use client";
import { waitForPromptSubmissionRestore, getPendingPromptSubmissions, subscribePendingPromptSubmissions } from "@/lib/prompt-submissions";

import { useTabFavicon } from "@/hooks/useTabFavicon";
import { useExclusiveMediaPlayback } from "@/hooks/useExclusiveMediaPlayback";
import { formatBrowserTabTitle } from "@/lib/browser-tab-appearance";
import { useBrowserTabTitle } from "@/hooks/useBrowserTabTitle";
import {SessionUsageSummary} from "./SessionUsageSummary";
import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import { getNativeSidebarSwipeStartLimit, useMobileHorizontalSwipe } from "@/hooks/useMobileHorizontalSwipe";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { useSearchParams } from "next/navigation";
import { useGlobalKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { SessionSidebar } from "./SessionSidebar";
import { ChatWindow } from "./ChatWindow";
import { CHAT_SCROLL_STORAGE_KEY, MAX_SAVED_CHAT_POSITIONS, readChatScrollPositions, serializeChatScrollPositions, type ChatScrollPosition } from "@/lib/chat-scroll-position";
import type { Tab } from "./TabBar";
import { movePanelTab, orderPanelTabs } from "@/lib/panel-tab-order";
import type { FileLinkTarget } from "@/lib/file-links";
import { openFileTab, saveFileViewerState } from "./file-tab-state";
import { EXPLORER_VISIBLE_STORAGE_KEY, loadExplorerVisible, saveExplorerVisible } from "@/lib/file-explorer-state";
import type { ProjectTrustFailure } from "./ProjectTrustDialog";
import { DebugPanelBoundary } from "./DebugPanelBoundary";
import { focusIfLost } from "@/lib/stacked-dialog";
import { startPageVisibilityTracking } from "@/lib/page-debug";
import type { DebugClientSession } from "@/lib/debug-types";
import { newTerminalTab, restoreTerminalTabs, TERMINAL_TABS_KEY, type TerminalTab } from "./terminal-tab-state";
import { useTheme } from "@/hooks/useTheme";
import { BRAND_NAME } from "@/lib/branding";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile, useIsNarrowMobile } from "@/hooks/useIsMobile";
import { useViewportHeight } from "@/hooks/useViewportHeight";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { hasNativeTextSelection, isTouchCapableFilePanelEnvironment, useFilePanelActivation } from "@/hooks/useFilePanelActivation";
import { readSessionFilePanelState, saveSessionFilePanelState } from "@/lib/file-panel-state";
import { useAudio } from "@/hooks/useAudio";
import { copyText } from "@/lib/clipboard";
import { sendAgentCommand } from "@/lib/agent-client";
import { getFileName } from "@/lib/file-paths";
import { buildAtMentionText, buildFileAtMentionsText, buildFileLineMentionText } from "@/lib/file-fuzzy";
import {
  claimExtensionAttentionNotification,
  shouldShowBrowserNotification,
  showBrowserNotification,
} from "@/lib/browser-notifications";
import { setupPushSubscription } from "@/lib/push-client";
import { resolveExecutionEngine } from "@/lib/execution-engine-context";
import { decodeCodexSessionId } from "@/lib/codex-connection-session-id";
import { replaceSessionUrl, newSessionUrl } from "@/lib/session-navigation";
import { getInitialNavigation, withTabOpen, navigationEngine } from "@/lib/initial-navigation";
import { clearTabOpenSession, getTabOpen, setTabOpenNewSession, setTabOpenSession } from "@/lib/tab-session";
import { mergeCatalogRow } from "./session-catalog-helpers";
import { rekeyDraft } from "@/lib/draft-store";
import {
  clearLastOpen,
  getLastOpenSession,
  setLastOpenSession,
  workspaceKeyOf,
} from "@/lib/workspace-memory";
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
import type { BlockingExtensionUiRequest, SessionInfo, SessionTreeNode } from "@/lib/types";
import type { McpErrorResponse, ProjectTrustStatus } from "@/lib/api-types";
import type { ChatInputHandle } from "./ChatInput";
import type { SessionStatsInfo } from "@/lib/pi-types";
import type { FileViewerState } from "@/lib/file-viewer-state";

type ToolSafetyMode = "auto" | "confirm_destructive" | "read_only";
const TOOL_SAFETY_ORDER: readonly ToolSafetyMode[] = ["auto", "confirm_destructive", "read_only"];
const TOOL_SAFETY_LABELS: Record<ToolSafetyMode, string> = {
  auto: "安全: 标准",
  confirm_destructive: "安全: 高危审批",
  read_only: "安全: 只读",
};
import { getSessionFamily } from "@/lib/session-family";
import {
  codexProjectCatalogMatchesConnection,
  getCodexRegisteredProjects,
  isCurrentCodexProjectCatalogGeneration,
  type CodexProject,
  type CodexProjectCatalogSnapshot,
} from "@/lib/project-groups";
import { registerEnhancementOpenSettings } from "@/lib/enhancement-sidebar-bridge";
import { THINKING_PERSISTENCE_KEY, parsePersistedThinkingLevel } from "@/lib/thinking-persistence";
import { type SettingsSection } from "@/lib/settings-navigation";

function TerminalPanelLoading() {
  const { t } = useI18n();
  return <div role="status" className="terminal-panel" style={{ alignItems: "center", justifyContent: "center" }}>{t("terminal.connecting")}</div>;
}

// Terminal and xterm are only needed after opening or restoring a terminal tab.
const TerminalPanel = dynamic(() => import("./TerminalPanel").then((module) => module.TerminalPanel), {
  ssr: false,
  loading: TerminalPanelLoading,
});

const DebugPanel = dynamic(() => import("./DebugPanel").then((module) => module.DebugPanel), {
  ssr: false,
});

function FileViewerLoading() {
  return <div role="status" style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)", fontSize: 12 }}>正在加载文件预览…</div>;
}

// Non-first-screen panels, dialogs, and drawers are split out of the initial page chunk.
const FileViewer = dynamic(() => import("./FileViewer").then((module) => module.FileViewer), {
  ssr: false,
  loading: FileViewerLoading,
});

const TabBar = dynamic(() => import("./TabBar").then((module) => module.TabBar), {
  ssr: false,
});

const SettingsPanel = dynamic(() => import("./SettingsPanel").then((module) => module.SettingsPanel), {
  ssr: false,
});

const SettingsShortcuts = dynamic(() => import("./SettingsShortcuts").then((module) => module.SettingsShortcuts), {
  ssr: false,
  loading: () => <div aria-hidden="true" style={{ height: 28, width: "100%" }} />,
});

const ProjectTrustDialog = dynamic(() => import("./ProjectTrustDialog").then((module) => module.ProjectTrustDialog), {
  ssr: false,
});

const BranchNavigator = dynamic(() => import("./BranchNavigator").then((module) => module.BranchNavigator), {
  ssr: false,
});

const AgentSessionPanel = dynamic(() => import("./AgentSessionPanel").then((module) => module.AgentSessionPanel), {
  ssr: false,
});

const CodexSubagentsPanel = dynamic(() => import("./CodexSubagentsPanel").then((module) => module.CodexSubagentsPanel), {
  ssr: false,
});

const SwarmPanel = dynamic(() => import("./SwarmPanel").then((module) => module.SwarmPanel), {
  ssr: false,
});

const CheckpointRollbackModal = dynamic(
  () => import("./CheckpointRollbackModal").then((module) => module.CheckpointRollbackModal),
  { ssr: false },
);

const DurableStatusBanner = dynamic(
  () => import("./DurableStatusBanner").then((module) => module.DurableStatusBanner),
  { ssr: false },
);

function hasSessionBranches(nodes: SessionTreeNode[]): boolean {
  if (nodes.length > 1) return true;
  const stack: SessionTreeNode[] = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.children.length > 1) return true;
    for (const child of node.children) stack.push(child);
  }
  return false;
}

function resolveSettingsShortcutFocus(host: HTMLElement | null, opener: Element): Element | null {
  const id = opener.getAttribute("data-shortcut-id");
  if (!id) return opener;
  const buttons = Array.from(host?.querySelectorAll<HTMLButtonElement>("button[data-shortcut-id]:not(:disabled)") ?? []);
  return buttons.find((button) => button.dataset.shortcutId === id) ?? buttons[0] ?? null;
}

type SessionCopyField = "file" | "id" | "projectDir" | "gitBranch" | "gitWorktree";

function codexSessionConnectionId(sessionId?: string | null): string | null {
  if (!sessionId?.startsWith("codex:")) return null;
  try { return decodeCodexSessionId(sessionId).connectionId; } catch { return null; }
}

type CodexProjectCatalogState = CodexProjectCatalogSnapshot & {
  projects: CodexProject[];
};

function resolveStartupCodexConnection(
  sessionId: string | null,
  queryConnection: string | null,
  selectedConnection: string | null,
  connections: Array<{ id?: unknown; enabled?: unknown }>,
): { connectionId: string | null; error: string | null } {
  const encoded = codexSessionConnectionId(sessionId);
  const query = queryConnection?.trim() || null;
  if (sessionId?.startsWith("codex:") && !encoded) return {connectionId:null,error:"Invalid session connection; link preserved."};
  if (encoded && query && encoded !== query) return {connectionId:null,error:"Session and URL connection disagree; link preserved."};
  const explicit = encoded ?? query;
  if (explicit && explicit !== "legacy" && !connections.some(c => c.id === explicit && c.enabled === true)) {
    return {connectionId:null,error:"Requested connection is unavailable; no default connection selected."};
  }
  return {connectionId:explicit ?? selectedConnection,error:null};
}

function connectionQuery(connectionId?: string | null): string {
  return connectionId && connectionId !== "legacy" ? `&connectionId=${encodeURIComponent(connectionId)}` : "";
}
type AutoNameStatus =
  | { kind: "idle" }
  | { kind: "naming" }
  | { kind: "success" }
  | { kind: "error"; message: string };

const TOP_BAR_ICON_BUTTON_SIZE = 36;
const AGENT_PANEL_WIDTH = 420;

function parkedNewSessionDraftKey(cwd: string): string {
  return `parked-new:${cwd}`;
}

import type { SidebarBootstrap } from "@/lib/sidebar-bootstrap";

export function AppShell({ bootstrap }: { bootstrap?: SidebarBootstrap } = {}) {
  useExclusiveMediaPlayback();
  const searchParams = useSearchParams();
  const initialConnectionHintRef = useRef(searchParams.get("connectionId"));
  const [initialNavigation, setInitialNavigation] = useState(() => getInitialNavigation(searchParams));
  const initialNavigationRef = useRef(initialNavigation);
  initialNavigationRef.current = initialNavigation;
  // Keep the system-theme subscription mounted for the lifetime of the app.
  useTheme();
  const { locale, t: translate } = useI18n();
  const isMobile = useIsMobile();
  const isNarrowMobile = useIsNarrowMobile();
  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;
  useViewportHeight();

  // Once the user has granted notification permission, register a Web Push
  // subscription so the server can notify backgrounded PWAs (notably iOS,
  // which suspends page JS and never receives the SSE completion event).
  useEffect(() => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    if (Notification.permission !== "granted") return;
    void setupPushSubscription(locale);
  }, [locale]);
  // Audio ownership lives here (not in ChatWindow) so the completion tone can
  // also fire for tasks finishing in a non-active workspace whose ChatWindow
  // is not mounted. ChatWindow receives the audio callbacks as props.
  const { soundEnabled, onSoundToggle, playDoneSound, unlockAudio, soundEnabledRef } = useAudio();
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
  const notifiedAttentionRequestIdsRef = useRef(new Set<string>());
  const handleBackgroundTaskDone = useCallback(() => {
    if (soundEnabledRef.current) playDoneSound();
  }, [playDoneSound, soundEnabledRef]);
  const [selectedSession, setSelectedSession] = useState<SessionInfo | null>(null);
  const [sessionCatalog, setSessionCatalog] = useState<SessionInfo[]>([]);
  const [localSessionSubmissions, setLocalSessionSubmissions] = useState<Record<string, SessionInfo>>({});
  const localSessions = useMemo(() => [...new Map(Object.values(localSessionSubmissions).map(row => [row.id, row])).values()], [localSessionSubmissions]);
  const handleSessionSubmissionChange = useCallback((key: string, session: SessionInfo | null) => {
    setLocalSessionSubmissions((current) => {
      if (!session && !current[key]) return current;
      const next = { ...current };
      if (session) next[key] = session;
      else delete next[key];
      return next;
    });
  }, []);
  const handleSessionsChange = useCallback((sessions: SessionInfo[]) => {
    setSessionCatalog(sessions);
    setLocalSessionSubmissions((current) => {
      const remaining = Object.entries(current).filter(([, local]) =>
        local.submissionPending || !sessions.some((session) => session.id === local.id && !session.transient),
      );
      return remaining.length === Object.keys(current).length ? current : Object.fromEntries(remaining);
    });
    // The sidebar hydrates metadata after the selected session has already
    // mounted. Merge that update into the active session without changing the
    // ChatWindow key or restarting its history load.
    setSelectedSession((current) => {
      if (!current) return current;
      const refreshed = sessions.find((session) => session.id === current.id);
      return refreshed ? mergeCatalogRow(current, refreshed) : current;
    });
  }, []);
  const sessionsWithSelection = useMemo(() => {
    if (!selectedSession) return sessionCatalog;
    return [
      ...sessionCatalog.filter((session) => session.id !== selectedSession.id),
      selectedSession,
    ];
  }, [selectedSession, sessionCatalog]);
  const activeSessionFamily = useMemo(
    () => getSessionFamily(sessionsWithSelection, selectedSession?.id),
    [selectedSession?.id, sessionsWithSelection],
  );
  const hasSubagentSessions = Boolean(activeSessionFamily?.subagents.length);
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set());
  const handleRunningSessionIdsChange = useCallback((ids: Set<string>) => {
    setRunningSessionIds((previous) => {
      if (previous.size === ids.size && [...ids].every((id) => previous.has(id))) return previous;
      return ids;
    });
  }, []);
  // The temporary id distinguishes consecutive fresh composers in one cwd.
  const [newSessionCwd, setNewSessionCwd] = useState<string | null>(null);
  const [newSessionDraftId, setNewSessionDraftId] = useState("initial");
  const activeNewSessionDraftKeyRef = useRef<string | null>(null);
  const [initialCwdStatus, setInitialCwdStatus] = useState<"idle" | "validating" | "ready" | "error">(
    () => initialNavigation.requestedCwd ? "validating" : "idle",
  );
  const [initialCwdError, setInitialCwdError] = useState<string | null>(null);
  const [initialCwdRetryGeneration, setInitialCwdRetryGeneration] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [sessionKey, setSessionKey] = useState(0);
  const [sessionRefreshKey, setSessionRefreshKey] = useState(0);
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
  const [searchTarget, setSearchTarget] = useState<{ sessionId: string; entryId: string; blockIndex?: number } | null>(null);
  const handleSearchTargetHandled = useCallback((target: { sessionId: string; entryId: string }) => {
    setSearchTarget((current) => current === target ? null : current);
  }, []);
  const [explorerRefreshKey, setExplorerRefreshKey] = useState(0);
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
  const [modelsRefreshKey, setModelsRefreshKey] = useState(0);
  const [projectTrust, setProjectTrust] = useState<ProjectTrustStatus | null>(null);
  const [projectTrustDialogOpen, setProjectTrustDialogOpen] = useState(false);
  const [projectTrustBusy, setProjectTrustBusy] = useState(false);
  const [projectTrustError, setProjectTrustError] = useState<ProjectTrustFailure | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => !initialNavigation.sidebarCollapsed);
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
  const getDrawerSwipeThreshold = useCallback(() => {
    const value = (window as unknown as { __PI_ENH_GET_PLUGIN_SETTING__?: (id: string, key: string) => unknown }).__PI_ENH_GET_PLUGIN_SETTING__?.("mobile-swipe-drawer", "swipeDistance");
    return typeof value === "number" && value > 0 ? value : 30;
  }, []);
  useMobileHorizontalSwipe({
    containerRef: rightPanelResizer.panelRef,
    direction: "either",
    allowWideTouch: true,
    threshold: 30,
    getThreshold: getDrawerSwipeThreshold,
    shouldStart: () => rightPanelOpen && isEnhancementPluginEnabled("mobile-swipe-drawer"),
    onSwipe: () => setRightPanelOpen(false),
  });
  const reclampSidebarWidth = sidebarResizer.reclampWidth;
  const reclampRightPanelWidth = rightPanelResizer.reclampWidth;
  // On mobile the sidebar is an overlay drawer; hide it by default so the chat
  // is visible on load. Runs once the breakpoint resolves after hydration.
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
  useMobileHorizontalSwipe({
    containerRef: shellRef,
    direction: sidebarOpen ? "left" : "right",
    allowOnButtons: true,
    allowWideTouch: true,
    threshold: 30,
    getThreshold: getDrawerSwipeThreshold,
    shouldStart: (event) => !settingsSection && !rightPanelOpen && !mobileNavigationOpen && isEnhancementPluginEnabled("mobile-swipe-drawer")
      && (sidebarOpen || event.touches[0].clientX <= getNativeSidebarSwipeStartLimit(window.innerWidth)),
    onSwipe: () => setSidebarOpen((open) => !open),
  });
  const chatInputRef = useRef<ChatInputHandle | null>(null);
  const handleFocusComposer = useCallback(() => { chatInputRef.current?.focusEditable(); }, []);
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

  // Files unmount when inactive; workspace terminals stay mounted until closed.
  const [fileTabs, setFileTabs] = useState<Tab[]>([]);
  const [activeFileTabId, setActiveFileTabId] = useState<string | null>(null);
  const [terminalTabs, setTerminalTabs] = useState<TerminalTab[]>([]);
  const [terminalsRestored, setTerminalsRestored] = useState(false);

  useEffect(() => {
    try {
      const saved = restoreTerminalTabs(window.sessionStorage.getItem(TERMINAL_TABS_KEY));
      setTerminalTabs(saved.tabs);
      if (saved.activeId) {
        setActiveFileTabId(saved.activeId);
        setRightPanelOpen(saved.open && !isTouchCapableFilePanelEnvironment() && !hasNativeTextSelection());
      }
    } catch { /* storage is optional */ }
    setTerminalsRestored(true);
  }, []);

  useEffect(() => {
    if (!terminalsRestored) return;
    try {
      window.sessionStorage.setItem(TERMINAL_TABS_KEY, JSON.stringify({
        tabs: terminalTabs.map(({ id, cwd }) => ({ id, cwd })),
        activeId: activeFileTabId,
        open: rightPanelOpen,
      }));
    } catch { /* storage is optional */ }
  }, [terminalTabs, activeFileTabId, rightPanelOpen, terminalsRestored]);

  const handleFileViewerStateChange = useCallback((
    tabId: string,
    viewerRevision: number,
    viewerState: FileViewerState,
  ) => {
    setFileTabs((prev) => saveFileViewerState(prev, tabId, viewerRevision, viewerState));
  }, []);

  // Same @mention format as the chat input's @ autocomplete, so the agent's
  // read tool resolves it the same way (it strips the @ prefix).
  const handleAtMention = useCallback((relativePath: string, isDir: boolean) => {
    chatInputRef.current?.insertText(buildAtMentionText(relativePath, isDir));
    if (isMobile) { setRightPanelOpen(false); setSidebarOpen(false); }
  }, [isMobile]);

  const handleAtMentions = useCallback((relativePaths: string[]) => {
    const mentions = buildFileAtMentionsText(relativePaths);
    if (mentions) chatInputRef.current?.insertText(mentions);
    if (isMobile) { setRightPanelOpen(false); setSidebarOpen(false); }
  }, [isMobile]);

  const handleFileLineMention = useCallback((relativePath: string, startLine: number, endLine: number) => {
    chatInputRef.current?.insertText(buildFileLineMentionText(relativePath, startLine, endLine));
    if (isMobile) { setRightPanelOpen(false); setSidebarOpen(false); }
  }, [isMobile]);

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
  const [executionEngine, setExecutionEngine] = useState<"pi" | "codex">("pi");
  const [executionEngineReady, setExecutionEngineReady] = useState(false);
  const [codexEnabled, setCodexEnabled] = useState(false);
  const [selectedCodexConnectionId, setSelectedCodexConnectionId] = useState<string | null>(null);
  const [connectionRestoreError, setConnectionRestoreError] = useState<string | null>(null);
  const selectedCodexConnectionIdRef = useRef<string | null>(null);
  const activeExecutionEngine = selectedSession ? (selectedSession.id.startsWith("codex:") ? "codex" : "pi") : executionEngine;
  useTabFavicon(executionEngineReady ? activeExecutionEngine : navigationEngine(initialNavigation) ?? activeExecutionEngine, activeCwd, selectedSession?.id ?? null);
  const piExecutionReady = executionEngineReady && activeExecutionEngine === "pi";
  const [panelTabOrder, setPanelTabOrder] = useState<string[]>([]);
  const panelTabs: Tab[] = orderPanelTabs([...fileTabs, ...(piExecutionReady ? terminalTabs.map((tab) => ({
    id: tab.id,
    label: getFileName(tab.cwd) || tab.cwd,
    filePath: tab.cwd,
    kind: "terminal" as const,
    closing: Boolean(tab.closing),
  })) : [])], panelTabOrder);
  const panelTabIds = panelTabs.map((tab) => tab.id).join("\n");
  useEffect(() => {
    const open = new Set(panelTabIds.split("\n"));
    setPanelTabOrder((order) => order.every((id) => open.has(id)) ? order : order.filter((id) => open.has(id)));
  }, [panelTabIds]);
  const executionEngineRef = useRef<"pi" | "codex">("pi");
  const codexCwdRef = useRef<string | null>(null);
  const codexProjectsRef = useRef<string[]>([]);
  const [codexProjectCatalog, setCodexProjectCatalog] = useState<CodexProjectCatalogState>({
    connectionId: null,
    generation: 0,
    status: "idle",
    projects: [],
  });
  const codexProjectCatalogGenerationRef = useRef(0);
  const initialCwdEngineRef = useRef<"pi" | "codex" | null>(null);
  const lastPiCwdRef = useRef<string | null>(null);
  useEffect(() => {
    if (activeExecutionEngine === "codex" && activeCwd && codexProjectsRef.current.includes(activeCwd)) codexCwdRef.current = activeCwd;
  }, [activeExecutionEngine, activeCwd]);
  const executionEngineSwitchRef = useRef(0);
  const executionEngineInitControllerRef = useRef<AbortController | null>(null);
  const beginCodexProjectCatalog = useCallback((connectionId: string | null) => {
    const generation = ++codexProjectCatalogGenerationRef.current;
    codexProjectsRef.current = [];
    setCodexProjectCatalog({ connectionId, generation, status: "loading", projects: [] });
    return generation;
  }, []);
  const finishCodexProjectCatalog = useCallback((
    connectionId: string | null,
    generation: number,
    succeeded: boolean,
    entries: readonly unknown[] = [],
  ) => {
    if (!isCurrentCodexProjectCatalogGeneration(generation, codexProjectCatalogGenerationRef.current)) return false;
    const projects = succeeded ? getCodexRegisteredProjects(entries) : [];
    codexProjectsRef.current = projects.map((project) => project.cwd);
    setCodexProjectCatalog({ connectionId, generation, status: succeeded ? "ready" : "failed", projects });
    return true;
  }, []);
  useEffect(() => {
    if (executionEngineRef.current === "pi" && activeCwd && !selectedSessionIdRef.current?.startsWith("codex:")) {
      lastPiCwdRef.current = activeCwd;
    }
  }, [activeCwd, selectedSession?.id]);
  useEffect(() => {
    if (
      executionEngineRef.current === "codex"
      && selectedSession?.id
      && !selectedSession.id.startsWith("codex:")
      && selectedSession.cwd
    ) {
      lastPiCwdRef.current = selectedSession.cwd;
    }
  }, [selectedSession?.cwd, selectedSession?.id]);
  const activeProjectKeyRef = useRef<string | null>(null);
  // True once the initial ?session= URL param has been resolved (or confirmed absent)
  const [initialSessionRestored, setInitialSessionRestored] = useState<boolean>(() => !initialSessionId);
  useEffect(() => {
    let disposed=false;
    const restore=()=>{
      if(disposed)return;
      const rows=getPendingPromptSubmissions().filter(row=>Number.isFinite(new Date(row.createdAt).getTime()) && row.sessionRecovery && row.sessionRecovery.executionEngine===(row.sessionId.startsWith("codex:")?"codex":"pi"));
      const local:Record<string,SessionInfo>={};
      for(const row of rows){const meta=row.sessionRecovery!;local["retained:"+row.sessionId]={id:row.sessionId,path:"",cwd:meta.cwd,name:"待核实的提交",created:new Date(row.createdAt).toISOString(),modified:new Date(row.createdAt).toISOString(),messageCount:0,firstMessage:row.message.slice(0,160),transient:true,submissionPending:true};}
      setLocalSessionSubmissions(current=>({...Object.fromEntries(Object.entries(current).filter(([key])=>!key.startsWith("retained:"))),...local}));
      const requested=new URLSearchParams(window.location.search).get("session");
      const recovered=requested?local["retained:"+requested]:null;
      if(recovered){setSelectedSession(current=>current??recovered);setInitialSessionRestored(true);}
    };
    const unsubscribe=subscribePendingPromptSubmissions(restore);
    void waitForPromptSubmissionRestore().then(restore);
    return()=>{disposed=true;unsubscribe();};
  }, []);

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
  // Arm this before child effects run: SessionSidebar reports its initial cwd
  // before the async validator resolves, and that notification must not restore
  // the workspace's previous session over an explicit ?cwd= new-chat URL.
  const suppressCwdBumpRef = useRef(initialNavigation.requestedCwd !== null);
  // Guards the async workspace restore so a slow response from an earlier
  // switch cannot resurrect a session into a project the user already left.
  const workspaceRestoreTokenRef = useRef(0);
  // Only the latest explicit navigation may apply async open/hydration results.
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

  const handleRetryInitialCwd = useCallback(() => {
    if (initialCwdStatus !== "error") return;
    const requestedCwd = initialNavigation.requestedCwd;
    if (!requestedCwd || !executionEngineReady) return;
    if (selectedSessionIdRef.current || selectedSession) return;
    if (newSessionCwdRef.current !== null && newSessionCwdRef.current !== requestedCwd) return;
    const engine = executionEngineRef.current;
    if (initialCwdEngineRef.current !== engine) return;

    setInitialCwdRetryGeneration((prev) => prev + 1);
  }, [executionEngineReady, initialCwdStatus, initialNavigation.requestedCwd, selectedSession]);

  useEffect(() => {
    if (initialCwdStatus !== "error") return;
    const retryOnResume = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      handleRetryInitialCwd();
    };
    window.addEventListener("online", retryOnResume);
    document.addEventListener("visibilitychange", retryOnResume);
    return () => {
      window.removeEventListener("online", retryOnResume);
      document.removeEventListener("visibilitychange", retryOnResume);
    };
  }, [handleRetryInitialCwd, initialCwdStatus]);

  useEffect(() => {
    const requestedCwd = initialNavigation.requestedCwd;
    if (!requestedCwd || !executionEngineReady) return;
    if (selectedSessionIdRef.current || selectedSession) return;
    if (newSessionCwdRef.current !== null && newSessionCwdRef.current !== requestedCwd) return;
    // A late validation must not replace a newer project, Agent or session.
    const intent = navigationIntentRef.current;
    const engine = executionEngineRef.current;
    if (initialCwdEngineRef.current !== engine) return;

    const controller = new AbortController();
    setInitialCwdStatus("validating");
    setInitialCwdError(null);

    void fetch("/api/cwd/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: requestedCwd, engine, ...(engine === "codex" && selectedCodexConnectionId && selectedCodexConnectionId !== "legacy" ? { connectionId: selectedCodexConnectionId } : {}) }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({})) as { cwd?: string; error?: string };
        if (!response.ok || !data.cwd) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }

        if (
          controller.signal.aborted
          || navigationIntentRef.current !== intent
          || executionEngineRef.current !== engine
          || initialNavigation.requestedCwd !== requestedCwd
          || selectedSessionIdRef.current !== null
          || selectedSession !== null
        ) {
          return;
        }

        // The sidebar will notify us when it adopts this cwd. Avoid remounting
        // the just-created empty chat during that initial synchronization.
        suppressCwdBumpRef.current = true;
        const draftId = `initial:${requestedCwd}`;
        setNewSessionDraftId(draftId);
        activeNewSessionDraftKeyRef.current = `new:${draftId}:${data.cwd}`;
        setNewSessionCwd(data.cwd);
        setInitialCwdStatus("ready");
        replaceSessionUrl(newSessionUrl(data.cwd, engine) + (engine === "codex" ? connectionQuery(selectedCodexConnectionIdRef.current) : ""));
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted
          || navigationIntentRef.current !== intent
          || executionEngineRef.current !== engine
          || initialNavigation.requestedCwd !== requestedCwd
          || selectedSessionIdRef.current !== null
          || selectedSession !== null
        ) {
          return;
        }
        setInitialCwdError(error instanceof Error ? error.message : String(error));
        setInitialCwdStatus("error");
      });

    return () => controller.abort();
  }, [executionEngineReady, initialCwdRetryGeneration, initialNavigation, selectedSession, selectedCodexConnectionId]);

  // Restore the workspace's last open session after switching to it. Called
  // from handleCwdChange once the outgoing context has been reset. The session
  // is looked up against the live list so a deleted or drifted session falls
  // back to the default welcome page instead of erroring.
  const restoreWorkspaceContext = useCallback((projectKey: string, cwd: string) => {
    const token = ++workspaceRestoreTokenRef.current;
    const lastOpenSessionId = getLastOpenSession(projectKey);
    if (!lastOpenSessionId) return;
    const adopt = (d: { sessions: SessionInfo[] } | null) => {
      if (token !== workspaceRestoreTokenRef.current) return; // stale switch
      const s = d?.sessions.find((x) => x.id === lastOpenSessionId);
      if (!s) {
        // The list loaded but the remembered session is gone — forget it.
        // When the list itself failed (d === null) keep the memory so a
        // later switch retries the restore.
        if (d) clearLastOpen(projectKey);
        return;
      }
      if (workspaceKeyOf(s) !== projectKey) {
        // Defensive: the remembered session drifted out of this workspace.
        clearLastOpen(projectKey);
        return;
      }
      // Keep the temporary composer's draft in its cwd, even when the
      // remembered session belongs to another worktree of this project.
      const activeDraftKey = activeNewSessionDraftKeyRef.current;
      if (activeDraftKey) {
        rekeyDraft(activeDraftKey, parkedNewSessionDraftKey(cwd));
      }
      activeNewSessionDraftKeyRef.current = null;
      // Selecting the session must remount the chat with the session
      // present: useAgentSession loads content in a mount-only effect, so
      // the null-session welcome mount from the switch would never load
      // the restored session's messages.
      setSelectedSession(s);
      setSessionKey((k) => k + 1);
      if (new URLSearchParams(window.location.search).get("session") !== s.id) {
        replaceSessionUrl(`?session=${encodeURIComponent(s.id)}`);
      }
    };
    // Fast path: the sidebar already delivered the catalogue — restore
    // without waiting on a fresh /api/sessions round trip.
    const engine = executionEngineRef.current;
    const requestedSessionSource = initialSessionId ? codexSessionConnectionId(initialSessionId) : null;
    const catalogConnectionId = requestedSessionSource ?? selectedCodexConnectionId ?? "legacy";
    const engineSessions = sessionCatalog.filter(session => (session.id.startsWith("codex:") ? "codex" : "pi") === engine
      && (engine !== "codex" || codexSessionConnectionId(session.id) === catalogConnectionId));
    if (engineSessions.length > 0) {
      adopt({ sessions: engineSessions });
      return;
    }
    void fetch(`/api/sessions?engine=${engine}${engine === "codex" ? connectionQuery(catalogConnectionId) : ""}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ sessions: SessionInfo[] }>) : null))
      .then(adopt)
      .catch(() => {
        // Network hiccup: keep the remembered session for a later retry.
      });
  }, [sessionCatalog, selectedCodexConnectionId, initialSessionId]);

  const handleCwdChange = useCallback((
    cwd: string | null,
    projectRoot?: string | null,
    projectKey?: string | null,
  ) => {
    invalidateWorkspaceRestore();
    const currentFreshCwd = newSessionCwd ?? activeCwd;
    setActiveCwd(cwd);
    // Skip if cwd is null (initial mount).
    if (!cwd) return;
    const newProject = projectKey ?? projectRoot ?? cwd;
    const currentProject = activeProjectKeyRef.current
      ?? (selectedSession ? workspaceKeyOf(selectedSession) : null);
    activeProjectKeyRef.current = newProject;

    // Keep the project identity in sync during the initial URL restore without
    // remounting the just-created or restored chat.
    if (suppressCwdBumpRef.current) {
      suppressCwdBumpRef.current = false;
      return;
    }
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
    if (previousDraftKey && currentFreshCwd) {
      rekeyDraft(previousDraftKey, parkedNewSessionDraftKey(currentFreshCwd));
    }
    const draftId = typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const draftKey = `new:${draftId}:${cwd}`;
    rekeyDraft(parkedNewSessionDraftKey(cwd), draftKey);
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
      if (!activeFileTabId || activeFileTabId.startsWith("file:")) {
        setActiveFileTabId(null);
        setRightPanelOpen(false);
      }
      // Restore the workspace we switched to: its last open session, or keep
      // the default welcome page when none is remembered.
      restoreWorkspaceContext(newProject, cwd);
    }
  }, [activeCwd, activeFileTabId, advanceNavigationIntent, invalidateWorkspaceRestore, newSessionCwd, selectedSession, restoreWorkspaceContext]);

  const handleSelectSession = useCallback((session: SessionInfo, isRestore = false, entryId?: string, blockIndex?: number) => {
    const engine = resolveExecutionEngine(undefined, executionEngineRef.current, session.id);
    executionEngineRef.current = engine;
    setExecutionEngine(engine);
    advanceNavigationIntent();
    setSearchTarget(entryId ? { sessionId: session.id, entryId, blockIndex } : null);
    invalidateWorkspaceRestore();
    const activeDraftKey = activeNewSessionDraftKeyRef.current;
    const activeDraftCwd = newSessionCwd ?? (selectedSession === null ? activeCwd : null);
    if (activeDraftKey && activeDraftCwd) {
      rekeyDraft(activeDraftKey, parkedNewSessionDraftKey(activeDraftCwd));
    }
    activeNewSessionDraftKeyRef.current = null;
    // Adopt an explicitly selected session before the sidebar reports its cwd.
    const projectKey = workspaceKeyOf(session);
    if (activeProjectKeyRef.current !== projectKey) {
      setFileTabs([]);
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
      suppressCwdBumpRef.current = true;
    }
    // Session selection is client state; updating its shareable URL must
    // preserve the shell and resident chat rather than navigate the RSC tree.
    if (!isRestore || new URLSearchParams(window.location.search).get("session") !== session.id) {
      replaceSessionUrl(`?session=${encodeURIComponent(session.id)}`);
    }
  }, [activeCwd, activeFileTabId, advanceNavigationIntent, invalidateWorkspaceRestore, isMobile, newSessionCwd, selectedSession]);

  const handleNewSession = useCallback((sessionId: string, requestedCwd: string, requestedEngine?: "pi" | "codex") => {
    // The sidebar owns the selected cwd. Codex validates its workspace on the
    // server before creating a runtime; pending startup metadata must not turn
    // a visible project's New action into a no-op or redirect it elsewhere.
    const cwd = requestedCwd;
    if (!cwd) return;
    const engine = requestedEngine ?? resolveExecutionEngine(undefined, executionEngineRef.current, selectedSessionIdRef.current);
    executionEngineRef.current = engine;
    setExecutionEngine(engine);
    advanceNavigationIntent();
    invalidateWorkspaceRestore();
    const draftKey = `new:${sessionId}:${cwd}`;
    rekeyDraft(parkedNewSessionDraftKey(cwd), draftKey);
    activeNewSessionDraftKeyRef.current = draftKey;
    setNewSessionDraftId(sessionId);
    setSelectedSession(null);
    setNewSessionCwd(cwd);
    setSessionKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    setBranchSwitchLocked(false);
    setActiveTopPanel((panel) => panel === "debug" ? panel : null);
    if (isMobileRef.current) setSidebarOpen(false);
    replaceSessionUrl(newSessionUrl(cwd, engine) + (engine === "codex" ? connectionQuery(selectedCodexConnectionIdRef.current) : ""));
  }, [advanceNavigationIntent, invalidateWorkspaceRestore]);

  const applyExecutionEngine = useCallback((
    engine: "pi" | "codex",
    codexCwd: string | null,
    resetSession: boolean,
    capturePiCwd = true,
  ) => {
    const previousEngine = executionEngineRef.current;
    if (previousEngine === "pi" && engine === "codex" && capturePiCwd && !selectedSessionIdRef.current?.startsWith("codex:")) {
      lastPiCwdRef.current = activeCwdRef.current
        ?? selectedSessionCwdRef.current
        ?? newSessionCwdRef.current
        ?? lastPiCwdRef.current;
    }

    executionEngineRef.current = engine;
    setExecutionEngine(engine);
    setExecutionEngineReady(true);
    const effectiveCodexCwd = codexProjectsRef.current.includes(activeCwdRef.current || "")
      ? activeCwdRef.current : codexCwd;
    if (engine === "codex") codexCwdRef.current = effectiveCodexCwd;
    const cwd = engine === "codex"
      ? effectiveCodexCwd
      : previousEngine === "codex"
        ? lastPiCwdRef.current
        : activeCwdRef.current ?? selectedSessionCwdRef.current ?? newSessionCwdRef.current;
    if (engine === "pi" && cwd) lastPiCwdRef.current = cwd;
    if (!resetSession) return;

    if (cwd) {
      const draftId = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      handleNewSession(draftId, cwd, engine);
    } else {
      advanceNavigationIntent();
      invalidateWorkspaceRestore();
      activeNewSessionDraftKeyRef.current = null;
      setSelectedSession(null);
      setNewSessionCwd(null);
      setActiveCwd(null);
      setSessionKey((key) => key + 1);
      setSearchTarget(null);
      setBranchTree([]);
      setBranchActiveLeafId(null);
      setBranchSwitchLocked(false);
      setInitialSessionRestored(true);
      setActiveTopPanel(null);
      replaceSessionUrl(`?engine=${engine}` + (engine === "codex" ? connectionQuery(selectedCodexConnectionIdRef.current) : ""));
    }
    setRefreshKey((key) => key + 1);
  }, [advanceNavigationIntent, handleNewSession, invalidateWorkspaceRestore]);

  useEffect(() => {
    const handleExecutionEngineChange = (event: Event) => {
      const detail = (event as CustomEvent<{ engine?: unknown; cwd?: unknown; projects?: unknown[]; codexEnabled?: boolean; connectionId?: unknown }>).detail;
      const engine = detail?.engine;
      if (engine !== "pi" && engine !== "codex") return;
      if (typeof detail.connectionId === "string" || detail.connectionId === null) {
        selectedCodexConnectionIdRef.current = detail.connectionId;
        setSelectedCodexConnectionId(detail.connectionId);
      }
      if (typeof detail.codexEnabled === "boolean") setCodexEnabled(detail.codexEnabled);
      if (engine === "codex") {
        const connectionId = typeof detail.connectionId === "string" || detail.connectionId === null
          ? detail.connectionId : selectedCodexConnectionIdRef.current;
        const catalogGeneration = beginCodexProjectCatalog(connectionId);
        finishCodexProjectCatalog(connectionId, catalogGeneration, Array.isArray(detail.projects), detail.projects ?? []);
      }
      executionEngineInitControllerRef.current?.abort();
      executionEngineInitControllerRef.current = null;
      executionEngineSwitchRef.current += 1;
      const cwd = engine === "codex" && typeof detail?.cwd === "string" && detail.cwd
        ? detail.cwd
        : null;
      applyExecutionEngine(engine, cwd, true);
    };

    window.addEventListener("pi-web:execution-engine-changed", handleExecutionEngineChange);
    return () => window.removeEventListener("pi-web:execution-engine-changed", handleExecutionEngineChange);
  }, [applyExecutionEngine, beginCodexProjectCatalog, finishCodexProjectCatalog]);

  useEffect(() => {
    const handleConnectionChange = (event: Event) => {
      const detail = (event as CustomEvent<{ connectionId?: unknown; legacyEnabled?: unknown }>).detail;
      const nextId = typeof detail?.connectionId === "string" ? detail.connectionId : null;
      selectedCodexConnectionIdRef.current = nextId;
      setSelectedCodexConnectionId(nextId);
      setCodexEnabled(nextId && nextId !== "legacy" ? true : detail?.legacyEnabled === true);
      const shouldSwitchActiveCodex = executionEngineRef.current === "codex";

      executionEngineInitControllerRef.current?.abort();
      const controller = new AbortController();
      executionEngineInitControllerRef.current = controller;
      const generation = ++executionEngineSwitchRef.current;
      const catalogGeneration = beginCodexProjectCatalog(nextId);
      window.dispatchEvent(new CustomEvent("pi-web:codex-connection-status", {
        detail: { connectionId: nextId, state: "checking" },
      }));
      void fetch("/api/execution-engines/check?catalog=0" + connectionQuery(nextId), {
        method: "POST", cache: "no-store", signal: controller.signal,
      }).then(async (response) => {
        const result = await response.json().catch(() => null) as { connected?: unknown; projects?: unknown[]; error?: unknown } | null;
        if (controller.signal.aborted || generation !== executionEngineSwitchRef.current) return;
        const sourceProjects = response.ok && result?.connected === true && Array.isArray(result.projects) ? result.projects : [];
        const projects = getCodexRegisteredProjects(sourceProjects);
        const catalogReady = response.ok && result?.connected === true && Array.isArray(result.projects);
        finishCodexProjectCatalog(nextId, catalogGeneration, catalogReady, sourceProjects);
        const cwd = projects.some((project) => project.cwd === (activeCwdRef.current || ""))
          ? activeCwdRef.current : projects[0]?.cwd ?? null;
        const connected = catalogReady && Boolean(cwd);
        window.dispatchEvent(new CustomEvent("pi-web:codex-connection-status", {
          detail: {
            connectionId: nextId,
            state: connected ? "connected" : "failed",
            error: connected ? undefined : typeof result?.error === "string" ? result.error : "执行端未提供可用工作区",
          },
        }));
        if (shouldSwitchActiveCodex) applyExecutionEngine("codex", connected ? cwd : null, true, false);
      }).catch((error: unknown) => {
        if (controller.signal.aborted || generation !== executionEngineSwitchRef.current) return;
        finishCodexProjectCatalog(nextId, catalogGeneration, false);
        window.dispatchEvent(new CustomEvent("pi-web:codex-connection-status", {
          detail: { connectionId: nextId, state: "failed", error: error instanceof Error ? error.message : "连接检测失败" },
        }));
        if (shouldSwitchActiveCodex) applyExecutionEngine("codex", null, true, false);
      });
    };
    window.addEventListener("pi-web:codex-connection-changed", handleConnectionChange);
    return () => window.removeEventListener("pi-web:codex-connection-changed", handleConnectionChange);
  }, [applyExecutionEngine, beginCodexProjectCatalog, finishCodexProjectCatalog]);

  useEffect(() => {
    const controller = new AbortController();
    const generation = ++executionEngineSwitchRef.current;
    const navigationIntent = navigationIntentRef.current;
    executionEngineInitControllerRef.current = controller;
    let savedEngine: "pi" | "codex" | null = null;
    let codexCatalogGeneration: number | null = null;
    let codexCatalogConnectionId: string | null = null;
    const shouldResetForStartup = () => (
      !initialSessionIdRef.current && !initialNavigationRef.current.requestedCwd && navigationIntentRef.current === navigationIntent
    );

    void (async () => {
      try {
        const response = await fetch("/api/execution-engines", { cache: "no-store", signal: controller.signal });
        const settings = await response.json() as { defaultEngine?: unknown; codex?: { enabled?: unknown } };
        if (!response.ok || (settings.defaultEngine !== "pi" && settings.defaultEngine !== "codex")) return;
        const navigation = withTabOpen(initialNavigationRef.current, getTabOpen());
        savedEngine = navigationEngine(navigation) ?? (initialConnectionHintRef.current ? "codex" : settings.defaultEngine);
        const connectionsResponse = await fetch("/api/execution-engines/connections", { cache: "no-store", signal: controller.signal });
        const connectionsData = await connectionsResponse.json().catch(() => null) as { registry?: { selectedConnectionId?: unknown; connections?: Array<{ id?: unknown; enabled?: unknown }> } } | null;
        const selectedId = connectionsData?.registry?.selectedConnectionId;
        if (!connectionsResponse.ok || (selectedId !== null && typeof selectedId !== "string") || !Array.isArray(connectionsData?.registry?.connections)) {
          if (savedEngine === "pi") {
            setCodexEnabled(settings.codex?.enabled === true);
            applyExecutionEngine("pi", null, false);
            return;
          }
          throw new Error("无法确认 Codex 连接选择");
        }
        const resolvedConnection = savedEngine === "codex"
          ? resolveStartupCodexConnection(navigation.sessionId, initialConnectionHintRef.current, typeof selectedId === "string" ? selectedId : null, connectionsData.registry.connections)
          : {connectionId:typeof selectedId === "string" ? selectedId : null,error:null};
        if (controller.signal.aborted || generation !== executionEngineSwitchRef.current) return;
        if (resolvedConnection.error) {
          setConnectionRestoreError(resolvedConnection.error);
          setExecutionEngineReady(false);
          return;
        }
        setConnectionRestoreError(null);
        const selectedConnectionId = resolvedConnection.connectionId;
        selectedCodexConnectionIdRef.current = selectedConnectionId;
        setSelectedCodexConnectionId(selectedConnectionId);
        if (savedEngine === "codex") {
          codexCatalogConnectionId = selectedConnectionId;
          codexCatalogGeneration = beginCodexProjectCatalog(selectedConnectionId);
        }
        const selectedConnectionEnabled = connectionsData.registry.connections.some((connection) => connection.id === selectedConnectionId && connection.enabled === true);
        const codexAvailable = settings.codex?.enabled === true || selectedConnectionEnabled;
        setCodexEnabled(codexAvailable);
        if (controller.signal.aborted || generation !== executionEngineSwitchRef.current) return;

        // Migrate a legacy cwd-only link only when its default host rejects
        // the directory and the other configured host positively validates it.
        // Identical paths on both hosts keep the default; paths alone are not
        // engine identities. New links and matching tab memory skip this probe.
        if (navigation.requestedCwd && !navigationEngine(navigation) && codexAvailable) {
          const validateHost = (engine: "pi" | "codex") => fetch("/api/cwd/validate", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd: navigation.requestedCwd, engine, ...(engine === "codex" && selectedConnectionId && selectedConnectionId !== "legacy" ? { connectionId: selectedConnectionId } : {}) }), signal: controller.signal,
          });
          const preferred = await validateHost(savedEngine).catch(() => null);
          if (preferred?.status === 400) {
            const other = savedEngine === "pi" ? "codex" : "pi";
            if ((await validateHost(other).catch(() => null))?.ok) savedEngine = other;
          }
          if (controller.signal.aborted || generation !== executionEngineSwitchRef.current) return;
        }
        initialCwdEngineRef.current ??= savedEngine;

        // A Pi default never probes the optional Bridge.
        if (savedEngine === "pi") {
          applyExecutionEngine("pi", null, false);
          return;
        }

        // Confirm the engine before probing so the sidebar drops any bootstrap
        // or local catalogue rows belonging to the other engine immediately.
        applyExecutionEngine("codex", null, false, false);
        if (!codexAvailable) {
          if (codexCatalogGeneration !== null) finishCodexProjectCatalog(codexCatalogConnectionId, codexCatalogGeneration, false);
          applyExecutionEngine("codex", null, shouldResetForStartup(), false);
          return;
        }

        const checkResponse = await fetch("/api/execution-engines/check?catalog=0" + connectionQuery(selectedConnectionId), {
          method: "POST",
          cache: "no-store",
          signal: controller.signal,
        });
        const result = await checkResponse.json() as {
          connected?: unknown;
          projects?: unknown[];
        };
        if (controller.signal.aborted || generation !== executionEngineSwitchRef.current) return;
        const projects = getCodexRegisteredProjects(result.projects ?? []);
        const catalogReady = checkResponse.ok && result.connected === true && Array.isArray(result.projects);
        if (codexCatalogGeneration !== null) {
          finishCodexProjectCatalog(codexCatalogConnectionId, codexCatalogGeneration, catalogReady, result.projects ?? []);
        }
        const firstProjectCwd = projects.some((project) => project.cwd === (initialNavigation.requestedCwd || ""))
          ? initialNavigation.requestedCwd : projects[0]?.cwd;
        const cwd = checkResponse.ok && result.connected === true
          && typeof firstProjectCwd === "string" && firstProjectCwd
          ? firstProjectCwd
          : null;
        // Preserve an explicitly requested/restored session and any navigation
        // the user made while the saved engine and remote project were loading.
        applyExecutionEngine("codex", cwd, shouldResetForStartup());
      } catch {
        // Keep Codex as the default after a failed Bridge check, and never fall
        // back to a Pi/local cwd for a Codex draft.
        if (!controller.signal.aborted && generation === executionEngineSwitchRef.current && savedEngine === "codex") {
          if (codexCatalogGeneration !== null) finishCodexProjectCatalog(codexCatalogConnectionId, codexCatalogGeneration, false);
          applyExecutionEngine("codex", null, shouldResetForStartup(), false);
        }
      }
    })();

    return () => {
      controller.abort();
      if (executionEngineInitControllerRef.current === controller) executionEngineInitControllerRef.current = null;
      if (generation === executionEngineSwitchRef.current) executionEngineSwitchRef.current += 1;
    };
  }, [applyExecutionEngine, beginCodexProjectCatalog, finishCodexProjectCatalog]);

  const switchExecutionEngine = useCallback(async (engine: "pi" | "codex") => {
    // Keep the existing draft/navigation until configuration has been saved.
    const generation = ++executionEngineSwitchRef.current;
    executionEngineInitControllerRef.current?.abort();
    const response = await fetch("/api/execution-engines", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultEngine: engine }),
    });
    const saved = await response.json();
    if (!response.ok) throw new Error(saved.error || "切换 Agent 失败");
    if (generation !== executionEngineSwitchRef.current) return;
    setCodexEnabled(saved.codex?.enabled === true || Boolean(selectedCodexConnectionIdRef.current && selectedCodexConnectionIdRef.current !== "legacy"));
    let cwd: string | null = null;
    if (engine === "codex") {
      const connectionId = selectedCodexConnectionIdRef.current;
      const catalogGeneration = beginCodexProjectCatalog(connectionId);
      try {
        const check = await fetch("/api/execution-engines/check?catalog=0" + connectionQuery(connectionId), { method: "POST", cache: "no-store" });
        const result = await check.json() as { connected?: unknown; projects?: unknown[] };
        if (generation !== executionEngineSwitchRef.current) return;
        const projects = getCodexRegisteredProjects(result.projects ?? []);
        const catalogReady = check.ok && result.connected === true && Array.isArray(result.projects);
        finishCodexProjectCatalog(connectionId, catalogGeneration, catalogReady, result.projects ?? []);
        cwd = projects.some((project) => project.cwd === (codexCwdRef.current || ""))
          ? codexCwdRef.current : projects[0]?.cwd ?? null;
      } catch (error) {
        if (generation === executionEngineSwitchRef.current) finishCodexProjectCatalog(connectionId, catalogGeneration, false);
        throw error;
      }
    }
    if (generation !== executionEngineSwitchRef.current) return;
    applyExecutionEngine(engine, cwd, true);
  }, [applyExecutionEngine, beginCodexProjectCatalog, finishCodexProjectCatalog]);

  // Global keyboard shortcuts (handles Esc, Ctrl+Alt+N etc.)
  useGlobalKeyboardShortcuts({
    onNewSession: (cwd: string) => handleNewSession(`kb-${Date.now()}`, cwd),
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
      setSelectedSession((prev) => (
        prev?.id === sessionId
          ? { ...prev, ...full, transient: full.transient ?? false }
          : prev
      ));
    };

    const catalogued = sessionCatalog.find((session) => session.id === sessionId);
    if (catalogued && !catalogued.detailsPending) {
      apply(catalogued);
      return;
    }
    if (providedSession?.projectKey && !providedSession.detailsPending) {
      apply(providedSession);
      return;
    }

    // A single-session read supplies server-computed project metadata without
    // repeating the full sidebar catalogue request for this same transition.
    void fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json() as { info?: SessionInfo };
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
      const data = await response.json() as { info?: SessionInfo; error?: string };
      if (!response.ok || !data.info) throw new Error(data.error ?? `HTTP ${response.status}`);
      if (intent !== navigationIntentRef.current) return;
      handleSelectSession(data.info);
    } catch (error) {
      if (intent !== navigationIntentRef.current) return;
      console.error("[pi-web] failed to open session:", error instanceof Error ? error.message : error);
    }
  }, [advanceNavigationIntent, handleSelectSession, sessionCatalog]);

  // Called by ChatWindow when a new session gets its real id from pi
  const handleSessionCreated = useCallback((session: SessionInfo, sourceDraftKey: string) => {
    handleSessionSubmissionChange(sourceDraftKey, { ...session, name: session.name ?? (session.firstMessage ? undefined : "新会话") });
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

  const deliverSessionNotification = useCallback(({
    targetSession,
    title,
    body,
    tag,
  }: {
    targetSession: SessionInfo | null;
    title: string;
    body: string;
    tag?: string;
  }) => {
    if (!("Notification" in window)) return;

    const fire = () => {
      const sessionUrl = targetSession ? `/?session=${encodeURIComponent(targetSession.id)}` : "/";
      void showBrowserNotification({
        title,
        body,
        sessionUrl,
        tag,
        onClick: () => {
          window.focus();
          if (targetSession) handleSelectSession(targetSession);
        },
      });
    };

    if (Notification.permission === "granted") {
      fire();
      void setupPushSubscription(locale);
    } else if (Notification.permission === "default") {
      void Notification.requestPermission().then((p) => {
        if (p === "granted") {
          fire();
          void setupPushSubscription(locale);
        }
      });
    }
  }, [handleSelectSession, locale]);

  const handleAgentEnd = useCallback(() => {
    setRefreshKey((k) => k + 1);
    setExplorerRefreshKey((k) => k + 1);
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

  const handleAttentionNeeded = useCallback((request: BlockingExtensionUiRequest) => {
    if (selectedSession?.relation?.kind === "subagent") return;
    if (!shouldShowBrowserNotification()) return;
    if (!claimExtensionAttentionNotification(request, notifiedAttentionRequestIdsRef.current)) return;

    deliverSessionNotification({
      targetSession: selectedSession,
      title: translate("i18n.attentionNeeded"),
      body: request.method === "custom"
        ? translate("i18n.extensionInputNeeded")
        : request.title,
      tag: `pi-extension-ui:${request.id}`,
    });
  }, [deliverSessionNotification, selectedSession, translate]);

  const handleAutoName = useCallback(async () => {
    const sessionId = selectedSession?.id;
    if (!sessionId || autoNameStatus.kind === "naming") return;
    if (autoNameTimerRef.current) clearTimeout(autoNameTimerRef.current);
    setActiveTopPanel(null);
    setAutoNameStatus({ kind: "naming" });

    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/auto-name`, {
        method: "POST",
      });
      const body = (await response.json().catch(() => ({}))) as { title?: string; error?: string };
      if (!response.ok || !body.title) {
        throw new Error(body.error || `HTTP ${response.status}`);
      }

      const title = body.title.trim();
      setRefreshKey((key) => key + 1);
      if (activeSessionIdRef.current !== sessionId) return;
      setSelectedSession((current) => current?.id === sessionId ? { ...current, name: title } : current);
      setSessionStats((current) => current?.sessionId === sessionId ? { ...current, sessionName: title } : current);
      setAutoNameStatus({ kind: "success" });
      autoNameTimerRef.current = setTimeout(() => setAutoNameStatus({ kind: "idle" }), 1800);
    } catch (error) {
      if (activeSessionIdRef.current !== sessionId) return;
      const message = error instanceof Error ? error.message : String(error);
      setAutoNameStatus({ kind: "error", message });
      autoNameTimerRef.current = setTimeout(() => setAutoNameStatus({ kind: "idle" }), 5000);
    }
  }, [autoNameStatus.kind, selectedSession?.id]);

  useEffect(() => {
    if (autoNameTimerRef.current) clearTimeout(autoNameTimerRef.current);
    setAutoNameStatus({ kind: "idle" });
  }, [selectedSession?.id]);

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

  const handleSessionDeleted = useCallback((sessionId: string) => {
    invalidateWorkspaceRestore();
    setRefreshKey((k) => k + 1);
    if (selectedSession?.id === sessionId) {
      clearTabOpenSession(sessionId);
      const cwd = selectedSession.cwd;
      const draftId = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      setNewSessionDraftId(draftId);
      activeNewSessionDraftKeyRef.current = cwd ? `new:${draftId}:${cwd}` : null;
      setSelectedSession(null);
      setNewSessionCwd(cwd ?? null);
      setSessionKey((k) => k + 1);
      setBranchTree([]);
      setBranchActiveLeafId(null);
      setBranchSwitchLocked(false);
      setActiveTopPanel((panel) => panel === "debug" ? panel : null);
      if (sessionId.startsWith("codex:")) {
        const deletedConnectionId = codexSessionConnectionId(sessionId);
        const destination = cwd ? newSessionUrl(cwd, "codex") : "?engine=codex";
        replaceSessionUrl(destination + connectionQuery(deletedConnectionId));
      } else {
        replaceSessionUrl(cwd ? `?cwd=${encodeURIComponent(cwd)}` : (typeof window !== "undefined" ? window.location.pathname : "/"));
      }
    }
  }, [invalidateWorkspaceRestore, selectedSession]);

  const handleOpenFile = useCallback((
    filePath: string,
    fileName: string,
    options?: {
      sourceSessionId?: string | null;
      modeHint?: "diff";
      page?: number | FileLinkTarget;
      executionEngine?: "pi" | "codex";
      connectionId?: string | null;
      cwd?: string;
    },
  ) => {
    if (!filePanelActivation.consume()) return false;
    const sourceSessionId = options?.sourceSessionId;
    const connectionId = options?.connectionId;
    const modeHint = options?.modeHint;
    const targetObj = typeof options?.page === "object" && options.page !== null ? options.page : undefined;
    const page = typeof options?.page === "number" ? options.page : targetObj?.page;
    const lines = targetObj?.lines;
    const engine = resolveExecutionEngine(
      options?.executionEngine,
      activeExecutionEngine,
      sourceSessionId,
    );
    const cwd = options?.cwd ?? activeCwd ?? undefined;
    const sourceKey = connectionId && connectionId !== "legacy" ? connectionId : sourceSessionId ?? "legacy";
    const tabId = `file:${engine}:${sourceKey}:${filePath}`;
    setFileTabs((prev) => openFileTab(prev, {
      fileName,
      filePath,
      modeHint,
      page,
      lines,
      sourceSessionId,
      executionEngine: engine,
      connectionId,
      cwd,
      tabId,
    }));
    setActiveFileTabId(tabId);
    setRightPanelOpen(true);
    if (isMobile) {
      setSidebarOpen(false); setMobileNavigationOpen(false);
      setActiveTopPanel(null); setMobileToolbarMoreOpen(false);
    }
    return true;
  }, [activeCwd, activeExecutionEngine, filePanelActivation, isMobile]);

  useEffect(() => {
    const target = window as unknown as { __PI_WEB_NATIVE_PANELS__?: unknown };
    const bridge = {
      isOpen: () => rightPanelOpen,
      close: () => { setRightPanelOpen(false); return true; },
      openFile: (...[filePath, fileName, options]: Parameters<typeof handleOpenFile>) => handleOpenFile(filePath, fileName, { sourceSessionId: selectedSession?.id ?? null, ...options }),
      authorizeFileAction: filePanelActivation.consume,
      isSidebarOpen: () => sidebarOpen,
      closeSidebar: () => { setSidebarOpen(false); return true; },
    };
    target.__PI_WEB_NATIVE_PANELS__ = bridge;
    return () => { if (target.__PI_WEB_NATIVE_PANELS__ === bridge) delete target.__PI_WEB_NATIVE_PANELS__; };
  }, [filePanelActivation, handleOpenFile, rightPanelOpen, selectedSession?.id, sidebarOpen]);

  const handleOpenLinkedFile = useCallback((filePath: string, page?: number | FileLinkTarget) => {
    handleOpenFile(filePath, getFileName(filePath), {
      sourceSessionId: selectedSession?.id ?? null,
      executionEngine: activeExecutionEngine,
      connectionId: selectedSession?.id ? codexSessionConnectionId(selectedSession.id) : selectedCodexConnectionId,
      cwd: activeCwd ?? undefined,
      page,
    });
  }, [activeCwd, activeExecutionEngine, handleOpenFile, selectedCodexConnectionId, selectedSession?.id]);

  const handleOpenTerminal = useCallback((cwd: string) => {
    if (!piExecutionReady || !filePanelActivation.consume()) return;
    const existing = terminalTabs.find((tab) => tab.cwd === cwd);
    const tab = existing ?? newTerminalTab(cwd);
    if (!existing) setTerminalTabs((tabs) => [...tabs, tab]);
    setActiveFileTabId(tab.id);
    setRightPanelOpen(true);
    if (isMobile) {
      setSidebarOpen(false); setMobileNavigationOpen(false);
      setActiveTopPanel(null); setMobileToolbarMoreOpen(false);
    }
  }, [filePanelActivation, piExecutionReady, terminalTabs, isMobile]);

  const handleTerminalClosed = (tab: TerminalTab) => {
    const replacement = tab.closing === "restart" ? newTerminalTab(tab.cwd) : null;
    const remaining = terminalTabs.filter((item) => item.id !== tab.id);
    setTerminalTabs((tabs) => tabs.flatMap((item) => item.id !== tab.id ? [item] : replacement ? [replacement] : []));
    setActiveFileTabId((current) => current !== tab.id ? current : replacement?.id ?? remaining.at(-1)?.id ?? fileTabs.at(-1)?.id ?? null);
    if (!replacement && !remaining.length && !fileTabs.length) setRightPanelOpen(false);
  };

  const handleCloseFileTab = useCallback((tabId: string) => {
    if (terminalTabs.some((tab) => tab.id === tabId)) {
      setTerminalTabs((tabs) => tabs.map((tab) => tab.id === tabId && !tab.closing ? { ...tab, closing: "close" } : tab));
      return;
    }
    setFileTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId);
      if (next.length === 0 && terminalTabs.length === 0) setRightPanelOpen(false);
      return next;
    });
    setActiveFileTabId((cur) => {
      if (cur !== tabId) return cur;
      const remaining = fileTabs.filter((t) => t.id !== tabId);
      return remaining.at(-1)?.id ?? terminalTabs.at(-1)?.id ?? null;
    });
  }, [fileTabs, terminalTabs]);

  // Show chat area if a session is selected, or if we have a cwd to start a new session in
  const effectiveNewSessionCwd = newSessionCwd ?? (selectedSession === null && activeCwd ? activeCwd : null);
  const newSessionDraftKey = selectedSession === null && effectiveNewSessionCwd
    ? `new:${newSessionDraftId}:${effectiveNewSessionCwd}`
    : null;
  useLayoutEffect(() => {
    activeNewSessionDraftKeyRef.current = newSessionDraftKey;
  }, [newSessionDraftKey]);
  const showChat = !connectionRestoreError && (selectedSession !== null || effectiveNewSessionCwd !== null);
  const projectTrustCwd = selectedSession?.cwd ?? effectiveNewSessionCwd;
  const ensureSwarmSessionPromiseRef = useRef<Promise<string | null> | null>(null);
  const ensureActiveSessionForSwarm = useCallback(async (): Promise<string | null> => {
    const existingId = selectedSessionIdRef.current ?? selectedSession?.id ?? null;
    if (existingId) return existingId;
    if (ensureSwarmSessionPromiseRef.current) return ensureSwarmSessionPromiseRef.current;

    const targetCwd = activeCwdRef.current ?? newSessionCwdRef.current ?? effectiveNewSessionCwd ?? activeCwd;
    if (!targetCwd) return null;

    let task!: Promise<string | null>;
    task = (async (): Promise<string | null> => {
      try {
        let preferredModel: { provider: string; modelId: string; thinkingLevel?: string | null } | null = null;
        let preferredThinking: string | undefined;
        try {
          if (typeof window !== "undefined") {
            const rawModelPref = window.localStorage.getItem("pi-new-session-model-pi-v1");
            if (rawModelPref) {
              const parsed = JSON.parse(rawModelPref) as { provider?: unknown; modelId?: unknown; thinkingLevel?: unknown } | null;
              if (parsed && typeof parsed.provider === "string" && parsed.provider.trim() && typeof parsed.modelId === "string" && parsed.modelId.trim()) {
                preferredModel = {
                  provider: parsed.provider.trim(),
                  modelId: parsed.modelId.trim(),
                  thinkingLevel: typeof parsed.thinkingLevel === "string" ? parsed.thinkingLevel : null,
                };
              }
            }
            const persistedThinking = parsePersistedThinkingLevel(window.localStorage.getItem(THINKING_PERSISTENCE_KEY));
            const candidateThinking =
              persistedThinking && persistedThinking !== "auto"
                ? persistedThinking
                : preferredModel?.thinkingLevel ?? undefined;
            if (candidateThinking && ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(candidateThinking)) {
              preferredThinking = candidateThinking;
            }
          }
        } catch {
          // Storage can be unavailable in restricted browser contexts.
        }

        const response = await fetch("/api/agent/new", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cwd: targetCwd,
            engine: "pi",
            type: "ensure_session",
            persist: true,
            sessionName: "多代理协作会话",
            ...(preferredModel ? { provider: preferredModel.provider, modelId: preferredModel.modelId } : {}),
            ...(preferredThinking ? { thinkingLevel: preferredThinking } : {}),
          }),
        });
        if (!response.ok) {
          const body = await response.json().catch(() => null) as { error?: unknown } | null;
          throw new Error(typeof body?.error === "string" && body.error.trim() ? body.error.trim() : `HTTP ${response.status}`);
        }
        const data = await response.json() as { sessionId?: unknown; sessionFile?: unknown };
        const realId = typeof data.sessionId === "string" && data.sessionId.trim() ? data.sessionId.trim() : null;
        if (!realId) return null;
        const sessionFile = typeof data.sessionFile === "string" ? data.sessionFile : "";

        const intent = advanceNavigationIntent();
        const projectKey = activeProjectKeyRef.current ?? undefined;
        const nowIso = new Date().toISOString();
        const createdSession: SessionInfo = {
          id: realId,
          path: sessionFile,
          cwd: targetCwd,
          name: "多代理协作会话",
          created: nowIso,
          modified: nowIso,
          messageCount: 0,
          firstMessage: "",
          transient: false,
          ...(projectKey ? { projectKey } : {}),
        };
        selectedSessionIdRef.current = realId;
        activeNewSessionDraftKeyRef.current = null;
        invalidateWorkspaceRestore();
        setRefreshKey((k) => k + 1);
        setNewSessionCwd(null);
        setSelectedSession(createdSession);
        setSessionKey((k) => k + 1);
        hydrateSelectedSession(realId, intent, createdSession);
        replaceSessionUrl(`?session=${encodeURIComponent(realId)}`);
        return realId;
      } finally {
        if (ensureSwarmSessionPromiseRef.current === task) {
          ensureSwarmSessionPromiseRef.current = null;
        }
      }
    })();
    ensureSwarmSessionPromiseRef.current = task;
    return task;
  }, [activeCwd, advanceNavigationIntent, effectiveNewSessionCwd, hydrateSelectedSession, invalidateWorkspaceRestore, selectedSession?.id]);
  // While restoring initial session from URL, don't show the placeholder
  const showPlaceholder = initialSessionRestored && !showChat;

  useEffect(() => {
    setProjectTrust(null);
    setProjectTrustDialogOpen(false);
    setProjectTrustError(null);
    if (!piExecutionReady || !projectTrustCwd) return;

    const controller = new AbortController();
    // The answer also lists the project's MCP servers (`mcpFile`, `mcpServers`), unused here: the
    // trust dialog fetches the listing again when it opens, since the file can change in between.
    fetch(`/api/project-trust?cwd=${encodeURIComponent(projectTrustCwd)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json() as ProjectTrustStatus & { error?: string };
        if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
        setProjectTrust(data);
      })
      .catch((error) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        console.error("Failed to load project trust:", error);
      });
    return () => controller.abort();
  }, [piExecutionReady, projectTrustCwd]);

  const handleTrustProject = useCallback(async () => {
    if (!piExecutionReady || !projectTrustCwd || projectTrustBusy) return;
    setProjectTrustBusy(true);
    setProjectTrustError(null);
    try {
      const response = await fetch("/api/project-trust", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: projectTrustCwd }),
      });
      const data = await response.json() as ProjectTrustStatus & Partial<McpErrorResponse>;
      if (!response.ok || data.error) {
        // The dialog translates the reason; the English error is only its diagnostic.
        setProjectTrustError({ error: data.error ?? `HTTP ${response.status}`, ...(data.reason ? { reason: data.reason } : {}) });
        return;
      }
      setProjectTrust(data);
      setProjectTrustDialogOpen(false);
      setModelsRefreshKey((key) => key + 1);
      setSessionKey((key) => key + 1);
    } catch (error) {
      setProjectTrustError({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      setProjectTrustBusy(false);
    }
  }, [piExecutionReady, projectTrustBusy, projectTrustCwd]);

  // The restricted-mode banner and Settings › MCP's trust notice open the same dialog.
  const openProjectTrustDialog = useCallback(() => {
    if (!piExecutionReady) return;
    setProjectTrustError(null);
    setProjectTrustDialogOpen(true);
  }, [piExecutionReady]);

  // Settings › MCP added a project server: `.pi/mcp.json` alone makes a folder require trust, and a
  // fresh folder was trusted in the same step. Every mounted section reloads in place on the new
  // status (projectTrustReloadKey); nothing was rebuilt, so the chat needs no new session key.
  const handleProjectTrustChanged = useCallback((cwd: string, status: ProjectTrustStatus) => {
    if (cwd === projectTrustCwd) setProjectTrust(status);
  }, [projectTrustCwd]);

  const { customTitle: customBrowserTabTitle, appearance: browserTabAppearance } = useBrowserTabTitle();
  const activeFileTab = fileTabs.find((tab) => tab.id === activeFileTabId) ?? null;
  const [toolSafetyMode, setToolSafetyMode] = useState<ToolSafetyMode>("auto");
  const [toolSafetyUpdating, setToolSafetyUpdating] = useState(false);
  const [gitDiffFilesByCwd, setGitDiffFilesByCwd] = useState<Record<string, string[]>>({});

  useEffect(() => {
    if (!piExecutionReady) return;
    let cancelled = false;
    fetch("/api/tools/safety-policy")
      .then((res) => (res.ok ? res.json() as Promise<{ mode?: unknown }> : null))
      .then((data) => {
        if (cancelled || !data) return;
        if (data.mode === "auto" || data.mode === "confirm_destructive" || data.mode === "read_only") {
          setToolSafetyMode(data.mode);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [piExecutionReady]);

  const handleCycleToolSafetyMode = useCallback(async () => {
    if (toolSafetyUpdating) return;
    const currentIndex = TOOL_SAFETY_ORDER.indexOf(toolSafetyMode);
    const nextMode = TOOL_SAFETY_ORDER[(currentIndex + 1) % TOOL_SAFETY_ORDER.length]!;
    const prevMode = toolSafetyMode;
    setToolSafetyMode(nextMode);
    setToolSafetyUpdating(true);
    try {
      const res = await fetch("/api/tools/safety-policy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: nextMode }),
      });
      if (!res.ok) {
        setToolSafetyMode(prevMode);
        return;
      }
      const data = await res.json() as { mode?: unknown };
      if (data.mode === "auto" || data.mode === "confirm_destructive" || data.mode === "read_only") {
        setToolSafetyMode(data.mode);
      }
    } catch {
      setToolSafetyMode(prevMode);
    } finally {
      setToolSafetyUpdating(false);
    }
  }, [toolSafetyMode, toolSafetyUpdating]);

  useEffect(() => {
    const onGitStatusFiles = (event: Event) => {
      const detail = (event as CustomEvent<{ cwd?: unknown; files?: unknown }>).detail;
      if (typeof detail?.cwd !== "string" || !Array.isArray(detail.files)) return;
      const files = detail.files.filter((item): item is string => typeof item === "string");
      setGitDiffFilesByCwd((prev) => ({ ...prev, [detail.cwd as string]: files }));
    };
    const onGitChangedEvent = () => {
      setExplorerRefreshKey((k) => k + 1);
    };
    const onReviewAllChangesEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ prompt?: unknown }>).detail;
      if (typeof detail?.prompt !== "string" || !detail.prompt) return;
      chatInputRef.current?.insertText(detail.prompt);
      chatInputRef.current?.focusEditable();
      if (isMobile) {
        setRightPanelOpen(false);
        setSidebarOpen(false);
      }
    };
    window.addEventListener("pi-web:git-status-files", onGitStatusFiles);
    window.addEventListener("pi-web:git-changed", onGitChangedEvent);
    window.addEventListener("pi-web:review-all-changes", onReviewAllChangesEvent);
    return () => {
      window.removeEventListener("pi-web:git-status-files", onGitStatusFiles);
      window.removeEventListener("pi-web:git-changed", onGitChangedEvent);
      window.removeEventListener("pi-web:review-all-changes", onReviewAllChangesEvent);
    };
  }, [isMobile]);

  const activeDiffTabCwd = activeFileTab?.cwd ?? activeCwd ?? null;
  const activeDiffFiles = activeDiffTabCwd ? gitDiffFilesByCwd[activeDiffTabCwd] : undefined;
  const activeTabIsDiff =
    activeFileTab?.viewerState?.displayMode === "diff" || activeFileTab?.initialDisplayMode === "diff";

  useEffect(() => {
    if (!rightPanelOpen || !activeDiffTabCwd || !activeTabIsDiff) return;
    if (gitDiffFilesByCwd[activeDiffTabCwd] !== undefined) return;
    let cancelled = false;
    const params = new URLSearchParams({ cwd: activeDiffTabCwd });
    if (activeFileTab?.sourceSessionId) params.set("sessionId", activeFileTab.sourceSessionId);
    if (activeFileTab?.executionEngine) params.set("engine", activeFileTab.executionEngine);
    if (activeFileTab?.connectionId && activeFileTab.connectionId !== "legacy") {
      params.set("connectionId", activeFileTab.connectionId);
    }
    fetch(`/api/git/status?${params.toString()}`)
      .then((res) => (res.ok ? res.json() as Promise<{ isGitRepository?: boolean; files?: Array<{ filePath?: string }> }> : null))
      .then((status) => {
        if (cancelled || !status) return;
        const files = status.isGitRepository && Array.isArray(status.files)
          ? status.files.map((item) => item.filePath).filter((item): item is string => typeof item === "string")
          : [];
        setGitDiffFilesByCwd((prev) => ({ ...prev, [activeDiffTabCwd]: files }));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [
    activeDiffTabCwd,
    activeFileTab?.connectionId,
    activeFileTab?.executionEngine,
    activeFileTab?.sourceSessionId,
    activeTabIsDiff,
    explorerRefreshKey,
    gitDiffFilesByCwd,
    rightPanelOpen,
  ]);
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
        const title = formatBrowserTabTitle(browserTabAppearance, { project: activeCwdName || "", agent: activeExecutionEngine === "codex" ? "Codex" : "Pi Agent", text: customBrowserTabTitle, app: BRAND_NAME });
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
    return registerEnhancementOpenSettings((section) => {
      setSettingsSection((section || "general") as SettingsSection);
    });
  }, []);

  useEffect(() => {
    void Promise.all([
      import("@/lib/native-session-sync-helpers"),
      import("@/lib/native-terminal-reconcile"),
      import("@/lib/native-settings-panels-engine"),
      import("@/lib/native-sidebar-metadata-engine"),
      import("@/lib/native-archive-state-engine"),
      import("@/lib/native-history-order-engine"),
      import("@/lib/native-session-cache-engine"),
    ])
      .then(([syncHelpers, terminalReconcile, settingsPanelsEngine, sidebarMetadataEngine, archiveStateEngine, historyOrderEngine, sessionCacheEngine]) => {
        syncHelpers.installNativeSessionSyncHelpers();
        terminalReconcile.installNativeTerminalReconcileBridge();
        settingsPanelsEngine.installNativeSettingsPanelsEngine();
        sidebarMetadataEngine.installNativeSidebarMetadataEngine();
        archiveStateEngine.installNativeArchiveStateEngine();
        historyOrderEngine.installNativeHistoryOrderEngine();
        sessionCacheEngine.installNativeSessionCacheEngine();
        window.dispatchEvent(new Event("pi-enh-terminal-reconcile-ready"));
      })
      .catch(() => {});
  }, []);

  const shortcutsHostRef = useRef<HTMLDivElement>(null);
  const resolveSettingsReturnFocus = useCallback((opener: Element) => resolveSettingsShortcutFocus(shortcutsHostRef.current, opener), []);
  // An explicit link keeps its engine even when the default for new chats changed.
  const catalogEngine = selectedSession ? activeExecutionEngine
    : initialSessionId && !initialSessionRestored ? (initialSessionId.startsWith("codex:") ? "codex" : "pi")
    : executionEngine;
  const catalogConnectionId = catalogEngine === "codex"
    ? (codexSessionConnectionId(selectedSession?.id)
      ?? codexSessionConnectionId(!initialSessionRestored ? initialSessionId : null)
      ?? selectedCodexConnectionId
      ?? "legacy")
    : null;
  const chatConnectionId = activeExecutionEngine === "codex"
    ? (codexSessionConnectionId(selectedSession?.id)
      ?? codexSessionConnectionId(!initialSessionRestored ? initialSessionId : null)
      ?? selectedCodexConnectionId)
    : null;
  const engineLocalSessions = executionEngineReady
    ? localSessions.filter((session) => (
      catalogEngine === "codex" ? session.id.startsWith("codex:") : !session.id.startsWith("codex:")
    ))
    : [];
  const scopedLocalSessions = catalogEngine === "codex"
    ? engineLocalSessions.filter((session) => codexSessionConnectionId(session.id) === catalogConnectionId)
    : engineLocalSessions;
  const scopedCodexProjectCatalog = catalogEngine === "codex"
    && codexProjectCatalogMatchesConnection(codexProjectCatalog, catalogConnectionId)
    ? codexProjectCatalog : null;
  const sidebarCodexProjects = scopedCodexProjectCatalog?.status === "ready"
    ? scopedCodexProjectCatalog.projects : [];

  const sidebarContent = (
    <>
      {connectionRestoreError && <div role="alert" className="p-3 text-sm text-red-600">{connectionRestoreError}</div>}
      {executionEngineReady && <SessionSidebar
        key={`${catalogEngine}:${catalogConnectionId ?? ""}`}
        explorerVisible={explorerVisible}
        executionEngine={catalogEngine}
        connectionId={catalogConnectionId}
        codexProjects={sidebarCodexProjects}
        codexProjectCatalogGeneration={scopedCodexProjectCatalog?.generation ?? null}
        codexProjectCatalogStatus={scopedCodexProjectCatalog?.status && scopedCodexProjectCatalog.status !== "idle"
          ? scopedCodexProjectCatalog.status : "loading"}
        codexEnabled={codexEnabled}
        onExecutionEngineChange={switchExecutionEngine}
        initialCwd={initialCwdEngineRef.current === catalogEngine ? initialNavigation.requestedCwd : null}
        selectedSessionId={selectedSession?.id ?? null}
        onSelectSession={handleSelectSession}
        onNewSession={handleNewSession}
        initialSessionId={initialSessionId}
        skipInitialProjectSelection={initialCwdEngineRef.current === catalogEngine && initialNavigation.requestedCwd !== null}
        onInitialRestoreDone={handleInitialRestoreDone}
        refreshKey={refreshKey}
        onSessionDeleted={piExecutionReady ? handleSessionDeleted : undefined}
        selectedCwd={selectedSession?.cwd ?? newSessionCwd ?? null}
        onCwdChange={handleCwdChange}
        onOpenFile={handleOpenFile}
        onOpenTerminal={piExecutionReady ? handleOpenTerminal : undefined}
        explorerRefreshKey={explorerRefreshKey}
        onExplorerRefresh={handleExplorerRefresh}
        onAtMention={handleAtMention}
        onAtMentions={handleAtMentions}
        onFocusComposer={handleFocusComposer}
        onBackgroundTaskDone={handleBackgroundTaskDone}
        onRunningSessionIdsChange={handleRunningSessionIdsChange}
        onSessionsChange={handleSessionsChange}
        localSessions={scopedLocalSessions}
      />}
      <div ref={shortcutsHostRef} data-pi-enh-shortcuts-host="true" style={{ padding: "8px", flexShrink: 0, display: "flex", justifyContent: "space-between", gap: 4 }}>
        <SettingsShortcuts cwd={piExecutionReady ? projectTrustCwd : null} onOpen={setSettingsSection} />
      </div>
    </>
  );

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

  const renderChatToolbarActions = (mobile: boolean) => {
    if (!mobile && !showChat) return null;
    return (
      <div style={{ display: "flex", alignItems: "stretch", height: "100%" }}>
        {(() => {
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
              style={{
                display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
                height: "100%", padding: mobile ? 0 : "0 12px",
                background: "none", border: "none",
                borderTop: "2px solid transparent",
                borderRight: "1px solid var(--border)",
                color: isError ? "#dc2626" : isSuccess ? "var(--accent)" : disabled ? "var(--text-dim)" : "var(--text-muted)",
                cursor: disabled ? "not-allowed" : "pointer",
                opacity: disabled && autoNameStatus.kind !== "naming" ? 0.45 : 1,
                flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
                transition: "color 0.1s, background 0.1s, opacity 0.1s",
              }}
              onMouseEnter={(event) => {
                if (disabled) return;
                event.currentTarget.style.color = isError ? "#dc2626" : "var(--text)";
                event.currentTarget.style.background = "var(--bg-hover)";
              }}
              onMouseLeave={(event) => {
                event.currentTarget.style.color = isError ? "#dc2626" : isSuccess ? "var(--accent)" : disabled ? "var(--text-dim)" : "var(--text-muted)";
                event.currentTarget.style.background = "none";
              }}
              data-mobile-toolbar-action={mobile ? "name" : undefined}
            >
              {autoNameStatus.kind === "naming" ? (
                <svg className="animate-spin" width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" opacity="0.25" />
                  <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
              ) : isSuccess ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m15 4 5 5L7 22l-5-5Z" />
                  <path d="m14 5 5 5" />
                  <path d="M6 4V2M5 3H3M19 19v3M17.5 20.5h3" />
                </svg>
              )}
              {!mobile && <span>{label}</span>}
            </button>
          );
        })()}
        {hasSubagentSessions && (
          <button
            type="button"
            onClick={() => toggleTopPanel("agents", mobile)}
            title={translate("agentSwitcher.title")}
            aria-label={translate("agentSwitcher.title")}
            aria-pressed={activeTopPanel === "agents"}
            style={{
              position: "relative",
              display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
              width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
              height: "100%", padding: mobile ? 0 : "0 12px",
              background: activeTopPanel === "agents" ? "var(--bg-selected)" : "none",
              border: "none",
              borderTop: activeTopPanel === "agents" ? "2px solid var(--accent)" : "2px solid transparent",
              borderRight: "1px solid var(--border)",
              color: activeTopPanel === "agents" ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer", flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
              transition: "color 0.1s, background 0.1s",
            }}
            data-mobile-toolbar-action={mobile ? "agents" : undefined}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" />
            </svg>
            {!mobile && <span>{translate("agentSwitcher.title")}</span>}
            <span
              aria-hidden="true"
              style={{
                minWidth: 15, height: 15, padding: "0 4px", display: "grid", placeItems: "center",
                borderRadius: 7, background: "var(--bg-selected)", color: "var(--accent)",
                fontSize: 10, lineHeight: 1, fontVariantNumeric: "tabular-nums",
                ...(mobile ? { position: "absolute", top: 2, right: 2, minWidth: 13, height: 13, padding: "0 3px", fontSize: 9 } : {}),
              }}
            >
              {activeSessionFamily!.subagents.length}
            </span>
          </button>
        )}
        {Boolean(selectedSession && activeExecutionEngine === "codex") && (
          <button
            type="button"
            onClick={() => toggleTopPanel("codex-subagents", mobile)}
            title="Codex 子智能体"
            aria-label="Codex 子智能体"
            aria-pressed={activeTopPanel === "codex-subagents"}
            style={{
              position: "relative",
              display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
              width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
              height: "100%", padding: mobile ? 0 : "0 12px",
              background: activeTopPanel === "codex-subagents" ? "var(--bg-selected)" : "none",
              border: "none",
              borderTop: activeTopPanel === "codex-subagents" ? "2px solid var(--accent)" : "2px solid transparent",
              borderRight: "1px solid var(--border)",
              color: activeTopPanel === "codex-subagents" ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer", flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
              transition: "color 0.1s, background 0.1s",
            }}
            data-mobile-toolbar-action={mobile ? "codex-subagents" : undefined}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" />
            </svg>
            {!mobile && <span>子Agent</span>}
          </button>
        )}
        {piExecutionReady && sessionHasBranches && (mobile ? (
          <button
            type="button"
            onClick={() => toggleTopPanel("branches", true)}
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
        ) : (
          <BranchNavigator
            tree={branchTree}
            activeLeafId={branchActiveLeafId}
            onLeafChange={handleBranchLeafChange}
            locked={branchSwitchLocked}
            inline
            containerRef={topBarRef}
            open={activeTopPanel === "branches"}
            onToggle={() => toggleTopPanel("branches")}
            hasSession
          />
        ))}
      </div>
    );
  };

  const renderSessionStatsButton = (mobile: boolean) => {
    if (!showChat || activeExecutionEngine === "codex") return null;
    return <SessionUsageSummary mobile={mobile} covered={mobile && mobileToolbarMoreOpen} pushRight={false}
      active={activeTopPanel === "session"} locale={locale} onClick={() => toggleTopPanel("session")}
      usage={{contextUsage,tokens:sessionStats?.tokenUsageAvailable===false?null:sessionStats?.tokens??null}}
      contextUsageUnavailableReason={sessionStats?.sessionId === selectedSession?.id ? sessionStats?.contextUsageUnavailableReason : undefined}
      cost={sessionStats?.cost??0}/>;
  };

  const renderSwarmButton = (mobile: boolean) => {
    const open = swarmPanelOpen;
    const fullLabel = locale === "zh-TW" ? "多代理協作" : locale.startsWith("zh") ? "多代理协作" : "Swarm";
    const shortLabel = locale === "zh-TW" ? "協作" : locale.startsWith("zh") ? "协作" : "Swarm";
    return (
      <button
        type="button"
        onClick={() => {
          setActiveTopPanel(null);
          setCheckpointModal({ open: false, targetTurnId: null });
          if (mobile) setMobileToolbarMoreOpen(false);
          setSwarmInitialId(null);
          setSwarmPanelOpen((prev) => !prev);
        }}
        title={fullLabel}
        aria-label={fullLabel}
        aria-pressed={open}
        data-swarm-trigger="true"
        data-mobile-toolbar-action={mobile ? "swarm" : undefined}
        style={{
          position: "relative",
          marginLeft: mobile ? 0 : "auto",
          display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: "100%", padding: mobile ? 0 : "0 10px",
          background: open ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
          ...(mobile ? { borderRight: "1px solid var(--border)" } : { borderLeft: "1px solid var(--border)" }),
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
          transition: "color 0.1s, background 0.1s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)"; }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="5" r="2.5" /><circle cx="5" cy="18" r="2.5" /><circle cx="19" cy="18" r="2.5" />
          <path d="M10.7 7.1 6.3 15.8M13.3 7.1l4.4 8.7M7.5 18h9" />
        </svg>
        {!mobile && <span>{shortLabel}</span>}
        {activeSwarmCount > 0 && (
          <span
            aria-hidden="true"
            style={{
              minWidth: 15, height: 15, padding: "0 4px", display: "grid", placeItems: "center",
              borderRadius: 7, background: "var(--bg-selected)", color: "var(--accent)",
              fontSize: 10, lineHeight: 1, fontVariantNumeric: "tabular-nums",
              ...(mobile ? { position: "absolute", top: 2, right: 2, minWidth: 13, height: 13, padding: "0 3px", fontSize: 9 } : {}),
            }}
          >
            {activeSwarmCount}
          </span>
        )}
      </button>
    );
  };

  const renderTerminalButton = (mobile: boolean) => {
    if (!piExecutionReady || !activeCwd) return null;
    const activeTerminalTab = rightPanelOpen
      ? terminalTabs.find((tab) => tab.id === activeFileTabId && tab.cwd === activeCwd)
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
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: "100%", padding: mobile ? 0 : "0 10px",
          background: open ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
          ...(mobile ? { borderRight: "1px solid var(--border)" } : { borderLeft: "1px solid var(--border)" }),
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
          transition: "color 0.1s, background 0.1s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)"; }}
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
    const open = checkpointModal.open;
    const fullLabel = locale === "zh-TW" ? "程式碼快照回滾" : locale.startsWith("zh") ? "代码快照回滚" : "Code Checkpoint Rollback";
    const shortLabel = locale === "zh-TW" ? "快照" : locale.startsWith("zh") ? "快照" : "Checkpoints";
    return (
      <button
        type="button"
        onClick={() => openCheckpointModal(null)}
        title={fullLabel}
        aria-label={fullLabel}
        aria-pressed={open}
        data-checkpoint-trigger="true"
        data-mobile-toolbar-action={mobile ? "checkpoints" : undefined}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: "100%", padding: mobile ? 0 : "0 10px",
          background: open ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
          ...(mobile ? { borderRight: "1px solid var(--border)" } : { borderLeft: "1px solid var(--border)" }),
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
          transition: "color 0.1s, background 0.1s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)"; }}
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
    const label = TOOL_SAFETY_LABELS[toolSafetyMode];
    const active = toolSafetyMode !== "auto";
    const accentColor = toolSafetyMode === "read_only"
      ? "#60a5fa"
      : toolSafetyMode === "confirm_destructive"
        ? "#d6a84b"
        : "var(--text-muted)";
    return (
      <button
        type="button"
        onClick={() => { void handleCycleToolSafetyMode(); }}
        disabled={toolSafetyUpdating}
        title={`${label}（点击切换标准 / 高危审批 / 只读；实时拦截仅覆盖 Pi / Durable / Swarm 子任务，Codex 使用独立原生沙箱）`}
        aria-label={label}
        data-safety-mode-trigger="true"
        data-safety-mode={toolSafetyMode}
        data-mobile-toolbar-action={mobile ? "safety-mode" : undefined}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: "100%", padding: mobile ? 0 : "0 10px",
          background: active ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: active ? `2px solid ${accentColor}` : "2px solid transparent",
          ...(mobile ? { borderRight: "1px solid var(--border)" } : { borderLeft: "1px solid var(--border)" }),
          color: accentColor,
          cursor: toolSafetyUpdating ? "wait" : "pointer",
          flexShrink: 0, fontSize: 11, fontWeight: active ? 600 : 400, whiteSpace: "nowrap",
          transition: "color 0.1s, background 0.1s",
        }}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
        </svg>
        {!mobile && <span>{label}</span>}
      </button>
    );
  };

  const renderDebugButton = (mobile: boolean) => {
    if (!showChat) return null;
    const open = activeTopPanel === "debug";
    return (
      <button
        ref={debugButtonRef}
        type="button"
        onClick={() => toggleTopPanel("debug", mobile)}
        title={translate("debug.title")}
        aria-label={translate("debug.title")}
        aria-pressed={open}
        data-mobile-toolbar-action={mobile ? "debug" : undefined}
        style={{
          marginLeft: 0,
          display: "flex", alignItems: "center", justifyContent: "center",
          width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
          background: open ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
          ...(mobile ? { borderRight: "1px solid var(--border)" } : { borderLeft: "1px solid var(--border)" }),
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0,
          transition: "color 0.1s, background 0.1s",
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
        className={mobile ? undefined : "desktop-file-panel-toggle"}
        aria-controls="file-panel"
        aria-expanded={rightPanelOpen}
        title={rightPanelOpen ? translate("files.hidePanel") : translate("files.showPanel")}
        aria-label={rightPanelOpen ? translate("files.hidePanel") : translate("files.showPanel")}
        data-mobile-toolbar-file={mobile ? "true" : undefined}
        style={{
          marginLeft: 0,
          display: mobile ? "flex" : "var(--desktop-file-toggle-display, flex)", alignItems: "center", justifyContent: "center",
          width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
          background: rightPanelOpen ? "var(--bg-selected)" : "none",
          border: "none", borderLeft: "1px solid var(--border)",
          color: rightPanelOpen ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, transition: "color 0.12s, background 0.12s",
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

  return (
    <>
    <style>{`
      @keyframes session-info-pop {
        0% {
          opacity: 0;
          transform: translateY(-24px);
          filter: blur(6px);
          box-shadow: 0 2px 8px rgba(0,0,0,0);
        }
        55% {
          opacity: 1;
          transform: translateY(0);
          filter: blur(0);
          background: color-mix(in srgb, var(--accent) 8%, var(--bg-panel));
          box-shadow: 0 18px 44px rgba(37,99,235,0.16);
        }
        100% {
          opacity: 1;
          transform: translateY(0);
          filter: blur(0);
          background: var(--bg-panel);
          box-shadow: 0 10px 28px rgba(0,0,0,0.10);
        }
      }
      @keyframes session-info-light-wash {
        0% {
          opacity: 0;
          transform: translateX(-110%) skewX(-16deg);
        }
        24% {
          opacity: 0.42;
        }
        100% {
          opacity: 0;
          transform: translateX(115%) skewX(-16deg);
        }
      }
      .session-info-popover {
        position: relative;
        overflow: hidden;
        transform-origin: top right;
        animation: session-info-pop 360ms ease-out both;
        will-change: transform, opacity, filter, background, box-shadow;
      }
      .session-info-popover::after {
        content: "";
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        width: 44%;
        pointer-events: none;
        background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--accent) 24%, transparent), transparent);
        animation: session-info-light-wash 620ms ease-out both;
      }
      @media (prefers-reduced-motion: reduce) {
        .session-info-popover,
        .session-info-popover::after {
          animation: none;
        }
      }
      @media (max-width: 640px) {
        .sidebar-overlay-backdrop.sidebar-mobile-pending {
          opacity: 0 !important;
          pointer-events: none !important;
        }
        .sidebar-container.sidebar-mobile-pending.sidebar-open {
          transform: translateX(calc(-100% - env(safe-area-inset-left)));
          box-shadow: none;
        }
      }
    `}</style>
    <div ref={shellRef} {...filePanelActivation.props} style={{
      display: "flex",
      width: "100%",
      height: "var(--app-viewport-height, 100dvh)",
      paddingLeft: "env(safe-area-inset-left)",
      paddingRight: "env(safe-area-inset-right)",
      overflow: "hidden",
      background: "var(--bg)",
    }}>
      {/* Mobile overlay backdrop */}
      <div
        className={`sidebar-overlay-backdrop${mobileSidebarReady ? "" : " sidebar-mobile-pending"}`}
        onClick={() => setSidebarOpen(false)}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 199,
          background: "rgba(0,0,0,0.4)",
          opacity: sidebarOpen ? 1 : 0,
          pointerEvents: sidebarOpen ? "auto" : "none",
          transition: "opacity 0.25s ease",
        }}
      />

      {/* Left sidebar */}
      <div
        ref={sidebarResizer.panelRef}
        id="session-sidebar"
        data-pi-native-sidebar-gestures="true"
        inert={rightPanelFullWidth}
        className={`sidebar-container${sidebarOpen ? " sidebar-open" : " sidebar-closed"}${mobileSidebarReady ? "" : " sidebar-mobile-pending"}${sidebarResizer.isResizing ? " sidebar-resizing" : ""}`}
        style={{
          "--sidebar-width": `${sidebarResizer.width}px`,
          background: "var(--bg-panel)",
          borderRight: "1px solid var(--border)",
          display: "flex",
          flexDirection: "column",
          flexShrink: 0,
          paddingTop: "env(safe-area-inset-top)",
          paddingBottom: "env(safe-area-inset-bottom)",
          zIndex: 200,
        } as React.CSSProperties}
      >
        {sidebarContent}
        {sidebarOpen && <div {...sidebarResizer.separatorProps}
          className="panel-resize-handle sidebar-mobile-resize-handle"
          data-resize-handle="sidebar-mobile" aria-controls="session-sidebar"
          title={translate("layout.resizeSidebar")} />}
      </div>
      {sidebarOpen && (
        <div
          {...sidebarResizer.separatorProps}
          inert={rightPanelFullWidth}
          aria-controls="session-sidebar"
          className={`panel-resize-handle sidebar-resize-handle${sidebarResizer.isResizing ? " is-resizing" : ""}`}
          data-resize-handle="sidebar"
          title={`${translate("layout.resizeSidebar")}: ${translate("layout.resizeHint")}`}
        />
      )}

      {/* Center: chat */}
      <div inert={rightPanelFullWidth || (isMobile && rightPanelOpen)} style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minWidth: 0, isolation: "isolate", position: "relative", zIndex: 0 }}>
        {/* Top bar with sidebar toggle */}
        <div ref={topBarRef} style={{ flexShrink: 0, background: "var(--bg-panel)" }}>
        <div style={{ display: "flex", alignItems: "center", position: "relative", borderBottom: "1px solid var(--border)", height: "calc(36px + env(safe-area-inset-top))", paddingTop: "env(safe-area-inset-top)" }}>
          <button
            onClick={handleSidebarToggle}
             title={sidebarOpen ? translate("sidebar.hide") : translate("sidebar.show")}
             aria-label={sidebarOpen ? translate("sidebar.hide") : translate("sidebar.show")}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
              background: "none", border: "none", borderRight: "1px solid var(--border)",
              color: "var(--text-muted)", cursor: "pointer", flexShrink: 0, transition: "color 0.12s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; }}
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
          
          {isMobile && (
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
              <button
                type="button"
                onClick={handleMobileToolbarMoreToggle}
                title={mobileToolbarMoreOpen ? translate("chat.close") : translate("chat.moreControls")}
                aria-label={mobileToolbarMoreOpen ? translate("chat.close") : translate("chat.moreControls")}
                aria-controls="mobile-toolbar-actions"
                aria-expanded={mobileToolbarMoreOpen}
                data-mobile-toolbar-more="true"
                style={{
                  position: "relative",
                  zIndex: mobileToolbarMoreOpen ? 21 : undefined,
                  display: "flex", alignItems: "center", justifyContent: "center",
                  width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
                  background: mobileToolbarMoreOpen ? "var(--bg-selected)" : "none",
                  border: "none", borderRight: "1px solid var(--border)",
                  color: mobileToolbarMoreOpen ? "var(--text)" : "var(--text-muted)",
                  cursor: "pointer", flexShrink: 0, transition: "color 0.12s, background 0.12s",
                }}
              >
                {mobileToolbarMoreOpen ? (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <line x1="5" y1="5" x2="19" y2="19" /><line x1="19" y1="5" x2="5" y2="19" />
                  </svg>
                ) : (
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="19" cy="12" r="1.5" />
                  </svg>
                )}
              </button>
              {renderSessionStatsButton(true)}
              {mobileToolbarMoreOpen && (
                <div
                  id="mobile-toolbar-actions"
                  role="toolbar"
                  aria-label={translate("chat.moreControls")}
                  data-mobile-toolbar-actions="true"
                  style={{
                    position: "absolute",
                    top: 0,
                    right: 0,
                    bottom: 0,
                    left: TOP_BAR_ICON_BUTTON_SIZE,
                    zIndex: 20,
                    display: "flex",
                    alignItems: "stretch",
                    minWidth: 0,
                    overflowX: "auto",
                    overflowY: "hidden",
                    scrollbarWidth: "none",
                    background: "color-mix(in srgb, var(--bg-panel) 94%, var(--bg))",
                    boxShadow: "4px 0 18px rgba(0,0,0,0.12)",
                    backdropFilter: "blur(10px)",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => handleMobileNavigationOpenChange(!mobileNavigationOpen)}
                    disabled={!selectedSession}
                    title="会话导航"
                    aria-label="会话导航"
                    aria-pressed={mobileNavigationOpen}
                    data-mobile-toolbar-navigation="true"
                    style={{
                      display: "flex", alignItems: "center", justifyContent: "center",
                      width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
                      background: mobileNavigationOpen ? "var(--bg-selected)" : "none",
                      border: "none", borderRight: "1px solid var(--border)",
                      color: !selectedSession ? "var(--text-dim)" : mobileNavigationOpen ? "var(--text)" : "var(--text-muted)",
                      cursor: selectedSession ? "pointer" : "not-allowed",
                      opacity: selectedSession ? 1 : 0.45,
                      flexShrink: 0,
                    }}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M4 5h16M4 12h10M4 19h7" /><circle cx="18" cy="12" r="3" /><circle cx="15" cy="19" r="2" />
                    </svg>
                  </button>
                  {renderChatToolbarActions(true)}
                  {renderSwarmButton(true)}
                  {renderCheckpointButton(true)}
                  {renderTerminalButton(true)}
                  {renderSafetyModeButton(true)}
                  {renderDebugButton(true)}
                  {renderMainFileToggle(true)}
                </div>
              )}
            </div>
          )}
          {!isMobile && (
            <>
              {renderProjectTrustWarning(false)}
              {renderChatToolbarActions(false)}
              {renderSwarmButton(false)}
              {renderCheckpointButton(false)}
              {renderTerminalButton(false)}
              {renderSafetyModeButton(false)}
              {renderDebugButton(false)}
              {renderSessionStatsButton(false)}
            </>
          )}
          {!isMobile && renderMainFileToggle(false)}
          {isMobile && piExecutionReady && sessionHasBranches && (
            <BranchNavigator
              tree={branchTree}
              activeLeafId={branchActiveLeafId}
              onLeafChange={handleBranchLeafChange}
              locked={branchSwitchLocked}
              inline
              compact
              containerRef={topBarRef}
              open={activeTopPanel === "branches"}
              onToggle={() => toggleTopPanel("branches")}
              hasSession={showChat}
              hideInlineButton
            />
          )}
          {/* Top panel dropdown — shared, only one active at a time */}
          {activeTopPanel && topPanelPos && (
            <div style={{
              position: "fixed",
              top: topPanelPos.top,
              left: topPanelPos.left,
              width: topPanelPos.width,
              maxHeight: `calc(100dvh - ${topPanelPos.top}px)`,
              overflowY: "auto",
              zIndex: 500,
            }}>
              {activeTopPanel === "agents" && activeSessionFamily && selectedSession && (
                <AgentSessionPanel
                  rootSession={activeSessionFamily.root}
                  subagents={activeSessionFamily.subagents}
                  selectedSessionId={selectedSession.id}
                  runningSessionIds={runningSessionIds}
                  onSelectSession={handleSelectSession}
                />
              )}
              {activeTopPanel === "codex-subagents" && selectedSession && (
                <CodexSubagentsPanel
                  sessionId={selectedSession.id}
                  sessionTitle={selectedSession.name || selectedSession.id}
                  isMobile={isMobile}
                  onClose={() => setActiveTopPanel(null)}
                />
              )}
              {activeTopPanel === "debug" && (
                <DebugPanelBoundary fallback={translate("debug.failed")}>
                  <DebugPanel
                    readerRef={debugSnapshotReaderRef}
                    selectedSessionId={selectedSession?.id ?? null}
                    sessions={sessionsWithSelection}
                    onClose={closeDebugPanel}
                  />
                </DebugPanelBoundary>
              )}
              {activeTopPanel === "session" && activeExecutionEngine !== "codex" && (
                <div className="session-info-popover" style={{
                  background: "var(--bg-panel)",
                  borderBottom: "1px solid var(--border)",
                  boxShadow: "0 10px 28px rgba(0,0,0,0.10)",
                  padding: "12px 16px",
                }}>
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
                       [translate("session.input"), sessionStats.tokens.input.toLocaleString(locale)],
                       [translate("session.output"), sessionStats.tokens.output.toLocaleString(locale)],
                       ...(sessionStats.tokens.cacheRead > 0 ? [[translate("session.cacheRead"), sessionStats.tokens.cacheRead.toLocaleString(locale)]] : []),
                       ...(sessionStats.tokens.cacheWrite > 0 ? [[translate("session.cacheWrite"), sessionStats.tokens.cacheWrite.toLocaleString(locale)]] : []),
                       [translate("session.total"), sessionStats.tokens.total.toLocaleString(locale)],
                    ];
                    const ctx = contextUsage ?? sessionStats.contextUsage;
                    const contextUsageUnavailableReason = sessionStats.sessionId === selectedSession?.id
                      ? sessionStats.contextUsageUnavailableReason : undefined;
                    const formatCompact = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(0)}k` : String(n);
                    const contextSummary = ctx?.contextWindow
                      ? ctx.tokens !== null
                        ? `${ctx.percent !== null ? `${ctx.percent.toFixed(1)}%` : "?"} / ${formatCompact(ctx.contextWindow)}`
                        : `占用未知 / ${formatCompact(ctx.contextWindow)}${contextUsageUnavailableReason ? `（${contextUsageUnavailableReason}）` : ""}`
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
                        display: "grid",
                        gridTemplateColumns: isMobile
                          ? "1fr"
                          : "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
                        gap: isMobile ? 16 : 24,
                        fontSize: 12,
                        lineHeight: 1.5,
                        fontFamily: "var(--font-mono)",
                      }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: isMobile ? 16 : 20 }}>
                          {sessionInfoSection}
                          {projectInfoSection}
                        </div>
                         {section(sessionStats.messageCountsScope==="loaded"?"消息统计（已加载部分）":translate("session.messages"), messageRows)}
                         {section(translate("session.tokens"), [...tokenRows, ...extraTokenRows], "right", true)}
                      </div>
                    );
                  })() : (
                    <div style={{ fontSize: 12, color: "var(--text-muted)", fontStyle: "italic" }}>
                       {translate("session.load")}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

        </div>
        {isMobile && renderProjectTrustWarning(true)}
        {piExecutionReady && showChat && selectedSession && (
          <DurableStatusBanner
            sessionId={selectedSession.id}
            refreshKey={sessionRefreshKey}
            onOpenCheckpoints={openCheckpointModal}
          />
        )}
        </div>

        {/* Chat content */}
        <div style={{ flex: 1, overflow: "hidden", position: "relative" }}>
          {showChat ? (
            <ChatWindow
              key={sessionKey}
              sessionRefreshKey={sessionRefreshKey}
              session={selectedSession}
              sidebarCollapsed={!sidebarOpen}
              onExpandSidebar={handleExpandSidebar}
              executionEngine={executionEngineReady ? activeExecutionEngine : "codex"}
              connectionId={chatConnectionId}
              mobileNavigationOpen={mobileNavigationOpen}
              onMobileNavigationOpenChange={handleMobileNavigationOpenChange}
              searchTarget={searchTarget?.sessionId === selectedSession?.id ? searchTarget : null}
              onSearchTargetHandled={handleSearchTargetHandled}
              initialScrollPosition={selectedSession ? sessionScrollPositionsRef.current.get(selectedSession.id) ?? null : null}
              onScrollPositionChange={handleSessionScrollPositionChange}
              sessionRunning={Boolean(selectedSession && runningSessionIds.has(selectedSession.id))}
              newSessionCwd={effectiveNewSessionCwd}
              newSessionDraftKey={newSessionDraftKey}
              onAgentEnd={handleAgentEnd}
              onAttentionNeeded={handleAttentionNeeded}
              onSessionCreated={handleSessionCreated}
              onSessionSubmissionChange={handleSessionSubmissionChange}
              onSessionForked={handleSessionForked}
              modelsRefreshKey={modelsRefreshKey}
              chatInputRef={chatInputRef}
              onBranchDataChange={piExecutionReady ? handleBranchDataChange : undefined}
              onDebugSnapshotReaderChange={handleDebugSnapshotReaderChange}
              onSessionStatsChange={handleSessionStatsChange}
              onSessionStatsPanelOpen={openSessionStatsPanel}
              onOpenSettings={openSettingsSection}
              onContextUsageChange={handleContextUsageChange}
              onOpenFile={handleOpenLinkedFile}
              onOpenSession={handleOpenSession}
              onOpenCheckpoints={piExecutionReady ? openCheckpointModal : undefined}
              onOpenSwarm={openSwarmPanel}
              onAskInNewChat={handleAskInNewChat}
              quoteSelectionEnabled={quoteSelectionEnabled}
              initialPrompt={pendingQuotePrompt?.sessionId === selectedSession?.id ? pendingQuotePrompt?.text : undefined}
              onInitialPromptConsumed={() => setPendingQuotePrompt(null)}
              soundEnabled={soundEnabled}
              onSoundToggle={onSoundToggle}
              playDoneSound={playDoneSound}
              unlockAudio={unlockAudio}
            />
          ) : initialCwdStatus === "validating" ? (
            <div
              role="status"
              style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, color: "var(--text-muted)", textAlign: "center" }}
            >
               <div style={{ fontSize: 14, color: "var(--text)" }}>{translate("workspace.opening")}</div>
              <div style={{ maxWidth: "min(720px, 100%)", overflowWrap: "anywhere", fontFamily: "var(--font-mono)", fontSize: 12 }}>
                {initialNavigation.requestedCwd}
              </div>
            </div>
          ) : initialCwdStatus === "error" ? (
            <div
              role="alert"
              style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, color: "var(--text-muted)", textAlign: "center" }}
            >
               <div style={{ fontSize: 14, color: "#dc2626" }}>{translate("workspace.unable")}</div>
              <div style={{ maxWidth: "min(720px, 100%)", overflowWrap: "anywhere", fontFamily: "var(--font-mono)", fontSize: 12 }}>
                {initialNavigation.requestedCwd}
              </div>
              <div style={{ maxWidth: 720, fontSize: 12 }}>{initialCwdError}</div>
              <button
                type="button"
                onClick={handleRetryInitialCwd}
                style={{
                  marginTop: 8,
                  padding: "6px 16px",
                  borderRadius: 6,
                  border: "1px solid var(--border)",
                  background: "var(--bg-panel)",
                  color: "var(--text)",
                  cursor: "pointer",
                  fontSize: 13,
                  fontWeight: 500,
                  transition: "background 0.15s, border-color 0.15s",
                }}
              >
                {locale === "zh-TW" ? "重試" : locale.startsWith("zh") ? "重试" : "Retry"}
              </button>
            </div>
          ) : showPlaceholder ? (
            activeCwd ? (
              <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 15 }}>
                 {translate("workspace.selectSession")}
              </div>
            ) : (
              <div style={{ position: "absolute", top: 12, left: 12, display: "flex", alignItems: "flex-start", gap: 8, userSelect: "none", pointerEvents: "none" }}>
                <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.7, flexShrink: 0 }}>
                  <line x1="20" y1="12" x2="4" y2="12" /><polyline points="10 6 4 12 10 18" />
                </svg>
                <div>
                   <div style={{ fontSize: 18, fontWeight: 600, color: "var(--text)", marginBottom: 8 }}>{translate("workspace.getStarted")}</div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.8 }}>
                     <span style={{ color: "var(--text-dim)", marginRight: 6 }}>1.</span>{translate("workspace.selectProject")}<br />
                     <span style={{ color: "var(--text-dim)", marginRight: 6 }}>2.</span>{translate("workspace.addModels")}
                  </div>
                </div>
              </div>
            )
          ) : null}
        </div>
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
        className={`right-panel-container${rightPanelOpen ? " right-panel-open" : " right-panel-closed"}${rightPanelFullWidth ? " right-panel-full-width" : ""}${rightPanelResizer.isResizing ? " right-panel-resizing" : ""}`}
        style={{
          "--right-panel-width": `${rightPanelResizer.width}px`,
          display: "flex",
          flexDirection: "column",
          borderLeft: "1px solid var(--border)",
          background: "var(--bg)",
        } as React.CSSProperties}
      >
        {/* Right panel tab bar */}
        <div data-file-panel-header style={{
          display: "flex",
          alignItems: "center",
          flexShrink: 0,
          height: "calc(36px + env(safe-area-inset-top))",
          paddingTop: "env(safe-area-inset-top)",
          background: "var(--bg-panel)",
          borderBottom: "1px solid var(--border)",
        }}>
          <div style={{ flex: 1, overflow: "hidden" }}>
            <TabBar
              tabs={panelTabs}
              activeTabId={activeFileTabId ?? ""}
              onSelectTab={setActiveFileTabId}
              onCloseTab={handleCloseFileTab}
              onReorderTab={(source, target, after) => setPanelTabOrder(movePanelTab(panelTabs.map((tab) => tab.id), source, target, after))}
            />
          </div>
          
          <button
            type="button"
            className="file-panel-expand-button"
            onClick={handleRightPanelExpandToggle}
            aria-controls="file-panel"
            aria-pressed={rightPanelFullWidth}
            title={translate(rightPanelFullWidth ? "files.restorePanelWidth" : "files.expandPanel")}
            aria-label={translate(rightPanelFullWidth ? "files.restorePanelWidth" : "files.expandPanel")}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={rightPanelFullWidth
                ? "M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"
                : "M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"} />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => setRightPanelOpen(false)}
            aria-controls="file-panel"
            aria-expanded={rightPanelOpen}
            title={translate("files.hidePanel")}
            aria-label={translate("files.hidePanel")}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
              background: "var(--bg-selected)", border: "none", borderLeft: "1px solid var(--border)",
              color: "var(--text)", cursor: "pointer", flexShrink: 0, transition: "color 0.12s",
            }}
            onMouseEnter={(event) => { event.currentTarget.style.color = "var(--accent)"; }}
            onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text)"; }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="15" y1="3" x2="15" y2="21" />
            </svg>
          </button>
        </div>

        {/* Only the active viewer is mounted. Lightweight per-tab state is restored on activation. */}
        <div style={{ flex: 1, minHeight: 0, overflow: "hidden", paddingBottom: "env(safe-area-inset-bottom)" }}>
          {activeFileTab?.filePath ? (
            <FileViewer
              key={`${activeFileTab.id}:${activeFileTab.viewerRevision ?? 0}`}
              filePath={activeFileTab.filePath}
              cwd={activeFileTab.cwd ?? activeCwd ?? undefined}
              sourceSessionId={activeFileTab.sourceSessionId}
              executionEngine={activeFileTab.executionEngine}
              connectionId={activeFileTab.connectionId}
              gitRefreshKey={explorerRefreshKey}
              diffFiles={activeDiffFiles}
              onSelectDiffFile={(nextPath) => {
                handleOpenFile(nextPath, getFileName(nextPath), {
                  modeHint: "diff",
                  sourceSessionId: activeFileTab.sourceSessionId,
                  executionEngine: activeFileTab.executionEngine,
                  connectionId: activeFileTab.connectionId,
                  cwd: activeFileTab.cwd ?? activeCwd ?? undefined,
                });
              }}
              initialDisplayMode={activeFileTab.initialDisplayMode}
              initialPage={activeFileTab.page}
              initialLines={activeFileTab.lines}
              initialState={activeFileTab.viewerState}
              watchEnabled={rightPanelOpen}
              onStateChange={(viewerState) => handleFileViewerStateChange(
                activeFileTab.id,
                activeFileTab.viewerRevision ?? 0,
                viewerState,
              )}
              onMentionLines={rightPanelOpen ? handleFileLineMention : undefined}
              onAtMention={handleAtMention}
              onInsertReviewPrompt={(prompt) => {
                chatInputRef.current?.insertText(prompt);
                if (isMobile) { setRightPanelOpen(false); setSidebarOpen(false); }
              }}
              onSendReviewPrompt={async (prompt) => {
                const targetSessionId = activeFileTab.sourceSessionId ?? selectedSession?.id;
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
                  sourceSessionId: activeFileTab.sourceSessionId,
                  executionEngine: activeFileTab.executionEngine,
                  connectionId: activeFileTab.connectionId,
                  cwd: activeFileTab.cwd,
                  page,
                },
              )}
            />
          ) : !piExecutionReady || !terminalTabs.some((tab) => tab.id === activeFileTabId) ? (
            <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)", fontSize: 12 }}>
               {translate("files.noneOpen")}
            </div>
          ) : null}
          {piExecutionReady && terminalTabs.map((tab) => (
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
    {settingsSection && (
      <SettingsPanel
        resolveReturnFocus={resolveSettingsReturnFocus}
        cwd={piExecutionReady ? projectTrustCwd : null}
        sessionId={piExecutionReady ? selectedSession?.id ?? null : null}
        browserTabContext={{ cwd: activeCwd, engine: activeExecutionEngine }}
        initialSection={settingsSection}
        explorerVisible={explorerVisible}
        onExplorerVisibilityChange={handleExplorerVisibilityChange}
        quoteSelectionEnabled={quoteSelectionEnabled}
        onQuoteSelectionChange={handleQuoteSelectionChange}
        onClose={() => {
          setSettingsSection(null);
          setModelsRefreshKey((key) => key + 1);
        }}
        onSessionReloaded={() => setSessionKey((key) => key + 1)}
        projectTrust={piExecutionReady ? projectTrust : null}
        onOpenTrustDialog={piExecutionReady ? openProjectTrustDialog : undefined}
        onProjectTrustChanged={piExecutionReady ? handleProjectTrustChanged : undefined}
      />
    )}
    {/* After Settings, so it opens above it (z-index 1100 over 1000) when Settings › MCP asks for it. */}
    {piExecutionReady && projectTrustDialogOpen && projectTrustCwd && (
      <ProjectTrustDialog
        cwd={projectTrustCwd}
        busy={projectTrustBusy}
        error={projectTrustError}
        onCancel={() => {
          if (!projectTrustBusy) setProjectTrustDialogOpen(false);
        }}
        onConfirm={() => void handleTrustProject()}
        onStatus={setProjectTrust}
      />
    )}
    {swarmPanelOpen && (
      <SwarmPanel
        open={swarmPanelOpen}
        sessionId={selectedSession?.id ?? null}
        cwd={activeCwd ?? null}
        initialSwarmId={swarmInitialId}
        onClose={() => {
          setSwarmPanelOpen(false);
          setSwarmInitialId(null);
        }}
        onActiveCountChange={setActiveSwarmCount}
        onEnsureSession={ensureActiveSessionForSwarm}
      />
    )}
    {checkpointModal.open && (
      <CheckpointRollbackModal
        open={checkpointModal.open}
        sessionId={selectedSession?.id ?? null}
        targetTurnId={checkpointModal.targetTurnId}
        isSessionRunning={Boolean(selectedSession && runningSessionIds.has(selectedSession.id))}
        onClose={() => setCheckpointModal({ open: false, targetTurnId: null })}
        onRestored={(info) => {
          setExplorerRefreshKey((k) => k + 1);
          if (info.conversationRewound && selectedSession) {
            setRefreshKey((k) => k + 1);
            setSessionRefreshKey((k) => k + 1);
            hydrateSelectedSession(selectedSession.id);
          }
        }}
      />
    )}
    </>
  );
}
