import type { TopPanelKind } from "./topbar-popover-geometry";
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCachedWebUserCapabilities, resolveWebUserCapabilities } from "@/lib/web-user-client";
import { registerOpenSettingsHandler, type SettingsSection } from "@/lib/settings-navigation";
import { THINKING_PERSISTENCE_KEY, parsePersistedThinkingLevel } from "@/lib/thinking-persistence";
import { resolveExecutionEngine } from "@/lib/execution-engine-context";
import { replaceSessionUrl } from "@/lib/session-navigation";
import { isTouchCapableFilePanelEnvironment, hasNativeTextSelection } from "@/hooks/useFilePanelActivation";
import { isAudioPath, isVideoPath } from "@/lib/file-types";
import { getFileName, normalizeFilePathSlashes } from "@/lib/file-paths";
import type { FileLinkTarget } from "@/lib/file-links";
import { buildAtMentionText, buildFileAtMentionsText, buildFileLineMentionText } from "@/lib/file-fuzzy";
import { dropDeletedFileTabs, openFileTab, retargetFileTabId, retargetFileTabs, saveFileViewerState, updateKeptFileTabIds } from "../file-tab-state";
import { orderPanelTabs } from "@/lib/panel-tab-order";
import {
  isWorkPanelTabId,
  nextActiveTabAfterClose,
  PHONE_SCREEN_WORK_TAB_ID,
  SUBAGENTS_WORK_TAB_ID,
  SWARM_WORK_TAB_ID,
  workPanelKindOfTab,
  type WorkPanelKind,
} from "@/lib/live-work-tabs";
import type { Tab } from "../TabBar";
import { newTerminalTab, restoreTerminalTabs, TERMINAL_TABS_KEY, type TerminalTab } from "../terminal-tab-state";
import type { FileViewerState } from "@/lib/file-viewer-state";
import type { ChatInputHandle } from "../ChatInput";
import type { ProjectTrustFailure } from "../ProjectTrustDialog";
import type { McpErrorResponse, ProjectTrustStatus } from "@/lib/api-types";
import type { SessionInfo } from "@/lib/types";
import { codexSessionConnectionId, TOOL_SAFETY_ORDER, type ToolSafetyMode } from "./app-shell-helpers";

export function useAppShellFileAndTrustOps(params: {
  isMobile: boolean;
  locale: string;
  piExecutionReady: boolean;
  initialSafetyPolicyMode?: ToolSafetyMode;
  activeExecutionEngine: "pi" | "codex" | "acp";
  /** False for unrelated sessions with no associated subagents: prevents opening/preserving the subagent work tab. */
  hasSubagentWorkScope?: boolean;
  selectedCodexConnectionId: string | null;
  selectedSession: SessionInfo | null;
  selectedSessionIdRef: React.MutableRefObject<string | null>;
  activeCwd: string | null;
  activeCwdRef: React.MutableRefObject<string | null>;
  newSessionCwdRef: React.MutableRefObject<string | null>;
  effectiveNewSessionCwd: string | null;
  activeProjectKeyRef: React.MutableRefObject<string | null>;
  activeNewSessionDraftKeyRef: React.MutableRefObject<string | null>;
  sidebarOpen: boolean;
  rightPanelOpen: boolean;
  explorerRefreshKey: number;
  filePanelActivation: { consume: () => boolean };
  chatInputRef: React.MutableRefObject<ChatInputHandle | null>;
  setRightPanelOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setMobileNavigationOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setActiveTopPanel: React.Dispatch<React.SetStateAction<TopPanelKind | null>>;
  setMobileToolbarMoreOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setExplorerRefreshKey: React.Dispatch<React.SetStateAction<number>>;
  setModelsRefreshKey: React.Dispatch<React.SetStateAction<number>>;
  setSessionKey: React.Dispatch<React.SetStateAction<number>>;
  setRefreshKey: React.Dispatch<React.SetStateAction<number>>;
  setNewSessionCwd: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedSession: React.Dispatch<React.SetStateAction<SessionInfo | null>>;
  setSettingsSection: React.Dispatch<React.SetStateAction<SettingsSection | null>>;
  advanceNavigationIntent: () => number;
  invalidateWorkspaceRestore: () => void;
  hydrateSelectedSessionRef: React.MutableRefObject<(sessionId: string, intent?: number, providedSession?: SessionInfo) => void>;
  onPhoneWorkTabClosed?: () => void;
}) {
  const {
    isMobile,
    locale,
    piExecutionReady,
    initialSafetyPolicyMode,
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
    hydrateSelectedSessionRef,
    onPhoneWorkTabClosed,
  } = params;

  const projectTrustCwd = selectedSession?.cwd ?? effectiveNewSessionCwd;
  const [projectTrust, setProjectTrust] = useState<ProjectTrustStatus | null>(null);
  const [projectTrustDialogOpen, setProjectTrustDialogOpen] = useState(false);
  const [projectTrustBusy, setProjectTrustBusy] = useState(false);
  const [projectTrustError, setProjectTrustError] = useState<ProjectTrustFailure | null>(null);

  const [fileTabs, setFileTabs] = useState<Tab[]>([]);
  const [activeFileTabId, setActiveFileTabId] = useState<string | null>(null);
  const [keptFileTabIds, setKeptFileTabIds] = useState<string[]>([]);
  const effectiveKeptFileTabIds = useMemo(
    () => updateKeptFileTabIds(
      keptFileTabIds,
      fileTabs.filter((tab) => tab.id === activeFileTabId
        || !tab.filePath
        || (!isAudioPath(tab.filePath) && !isVideoPath(tab.filePath))),
      activeFileTabId,
    ),
    [activeFileTabId, fileTabs, keptFileTabIds],
  );
  useEffect(() => {
    if (effectiveKeptFileTabIds !== keptFileTabIds) {
      setKeptFileTabIds(effectiveKeptFileTabIds);
    }
  }, [effectiveKeptFileTabIds, keptFileTabIds]);
  const mountedFileTabs = useMemo(() => {
    const keptSet = new Set(effectiveKeptFileTabIds);
    return fileTabs.filter((tab) => Boolean(tab.filePath) && keptSet.has(tab.id));
  }, [effectiveKeptFileTabIds, fileTabs]);
  const [terminalTabs, setTerminalTabs] = useState<TerminalTab[]>([]);
  const [terminalsRestored, setTerminalsRestored] = useState(false);
  const [swarmWorkTabOpen, setSwarmWorkTabOpen] = useState(false);
  const [swarmWorkTabInitialId, setSwarmWorkTabInitialId] = useState<string | null>(null);
  const [swarmWorkTabInitialCreate, setSwarmWorkTabInitialCreate] = useState(false);
  const [swarmWorkTabCreateSeq, setSwarmWorkTabCreateSeq] = useState(0);
  const [subagentsWorkTabOpen, setSubagentsWorkTabOpen] = useState(false);
  const [phoneWorkTabOpen, setPhoneWorkTabOpen] = useState(false);
  const workTabIds = useMemo(() => [
    ...(swarmWorkTabOpen ? [SWARM_WORK_TAB_ID] : []),
    ...(subagentsWorkTabOpen ? [SUBAGENTS_WORK_TAB_ID] : []),
    ...(phoneWorkTabOpen ? [PHONE_SCREEN_WORK_TAB_ID] : []),
  ], [swarmWorkTabOpen, subagentsWorkTabOpen, phoneWorkTabOpen]);

  // Scope right-side file viewer panel tabs & open state per sessionId so switching
  // sessions never leaks Session A's stale open files into Session B.
  const currentPanelScopeKey = selectedSession?.id ?? "__new_session__";
  const prevPanelScopeKeyRef = useRef<string>(currentPanelScopeKey);
  const sessionFilePanelMapRef = useRef<Record<string, {
    fileTabs: Tab[];
    activeFileTabId: string | null;
    keptFileTabIds: string[];
    rightPanelOpen: boolean;
  }>>({});
  const latestFilePanelStateRef = useRef({
    fileTabs,
    activeFileTabId,
    keptFileTabIds,
    rightPanelOpen,
  });
  latestFilePanelStateRef.current = { fileTabs, activeFileTabId, keptFileTabIds, rightPanelOpen };

  useEffect(() => {
    const prevKey = prevPanelScopeKeyRef.current;
    if (prevKey === currentPanelScopeKey) return;
    const prevActiveId = latestFilePanelStateRef.current.activeFileTabId;
    // 手机投屏严格手动：切换会话时不保留、不复用、不自动重开手机面板。
    if (phoneWorkTabOpen || prevActiveId === PHONE_SCREEN_WORK_TAB_ID) {
      setPhoneWorkTabOpen(false);
    }
    const preserveWorkTab = isWorkPanelTabId(prevActiveId)
      && ((prevActiveId === SWARM_WORK_TAB_ID && swarmWorkTabOpen)
        || (prevActiveId === SUBAGENTS_WORK_TAB_ID && subagentsWorkTabOpen && hasSubagentWorkScope !== false));
    sessionFilePanelMapRef.current[prevKey] = {
      fileTabs: latestFilePanelStateRef.current.fileTabs,
      activeFileTabId: isWorkPanelTabId(prevActiveId) ? null : prevActiveId,
      keptFileTabIds: latestFilePanelStateRef.current.keptFileTabIds,
      rightPanelOpen: latestFilePanelStateRef.current.rightPanelOpen,
    };
    prevPanelScopeKeyRef.current = currentPanelScopeKey;
    const saved = sessionFilePanelMapRef.current[currentPanelScopeKey];
    if (saved) {
      setFileTabs(saved.fileTabs);
      setKeptFileTabIds(saved.keptFileTabIds);
      if (preserveWorkTab) {
        setActiveFileTabId(prevActiveId);
        setRightPanelOpen(true);
      } else {
        const savedActive = saved.activeFileTabId === PHONE_SCREEN_WORK_TAB_ID ? null : saved.activeFileTabId;
        setActiveFileTabId(savedActive);
        setRightPanelOpen(Boolean(saved.rightPanelOpen && savedActive));
      }
    } else {
      setFileTabs([]);
      setKeptFileTabIds([]);
      if (preserveWorkTab) {
        setActiveFileTabId(prevActiveId);
        setRightPanelOpen(true);
      } else {
        setActiveFileTabId(null);
        setRightPanelOpen(false);
      }
    }
  }, [currentPanelScopeKey, hasSubagentWorkScope, phoneWorkTabOpen, setRightPanelOpen, swarmWorkTabOpen, subagentsWorkTabOpen]);

  // 隐藏右侧面板即收起手机工作标签，避免残留 open 状态在下次切换会话时自动重开。
  useEffect(() => {
    if (rightPanelOpen || !phoneWorkTabOpen) return;
    setPhoneWorkTabOpen(false);
    setActiveFileTabId((cur) => (cur === PHONE_SCREEN_WORK_TAB_ID ? null : cur));
  }, [rightPanelOpen, phoneWorkTabOpen]);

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
        activeId: isWorkPanelTabId(activeFileTabId) ? null : activeFileTabId,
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

  const [panelTabOrder, setPanelTabOrder] = useState<string[]>([]);
  const zhLabel = locale.toLowerCase().startsWith("zh");
  const workPanelTabs: Tab[] = useMemo(() => [
    ...(swarmWorkTabOpen
      ? [{ id: SWARM_WORK_TAB_ID, label: zhLabel ? "协作看板" : "Swarm", filePath: "", kind: "swarm" as const }]
      : []),
    ...(subagentsWorkTabOpen
      ? [{ id: SUBAGENTS_WORK_TAB_ID, label: zhLabel ? "子代理" : "Subagents", filePath: "", kind: "subagents" as const }]
      : []),
    ...(phoneWorkTabOpen
      ? [{ id: PHONE_SCREEN_WORK_TAB_ID, label: zhLabel ? "手机" : "Phone", filePath: "", kind: "phone" as const }]
      : []),
  ], [swarmWorkTabOpen, subagentsWorkTabOpen, phoneWorkTabOpen, zhLabel]);
  const panelTabs: Tab[] = orderPanelTabs([...fileTabs, ...((piExecutionReady || activeExecutionEngine === "acp") ? terminalTabs.map((tab) => ({
    id: tab.id,
    label: getFileName(tab.cwd) || tab.cwd,
    filePath: tab.cwd,
    kind: "terminal" as const,
    closing: Boolean(tab.closing),
  })) : []), ...workPanelTabs], panelTabOrder);
  const panelTabIds = panelTabs.map((tab) => tab.id).join("\n");
  useEffect(() => {
    const open = new Set(panelTabIds.split("\n"));
    setPanelTabOrder((order) => order.every((id) => open.has(id)) ? order : order.filter((id) => open.has(id)));
  }, [panelTabIds]);

  const handleOpenFile = useCallback((
    rawFilePath: string,
    fileName: string,
    options?: {
      sourceSessionId?: string | null;
      modeHint?: "diff";
      page?: number | FileLinkTarget;
      executionEngine?: "pi" | "codex" | "acp";
      connectionId?: string | null;
      cwd?: string;
    },
  ) => {
    if (!filePanelActivation.consume()) return false;
    // Changed files open with backslashes on Windows while the tree and links use forward slashes (#1881).
    const filePath = normalizeFilePathSlashes(rawFilePath);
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

  // The explorer moved, renamed or deleted an entry: open tabs follow it or close (#1838).
  const handleFileEntryMoved = useCallback((from: string, to: string) => {
    setFileTabs((prev) => retargetFileTabs(prev, from, to));
    setKeptFileTabIds((ids) => ids.map((id) => retargetFileTabId(id, from, to)));
    setActiveFileTabId((id) => (id ? retargetFileTabId(id, from, to) : id));
    setPanelTabOrder((order) => order.map((id) => retargetFileTabId(id, from, to)));
  }, []);

  const handleFileEntryDeleted = useCallback((deleted: string) => {
    const remaining = dropDeletedFileTabs(fileTabs, deleted);
    if (remaining !== fileTabs) {
      setFileTabs(remaining);
      setKeptFileTabIds((ids) => ids.filter((id) => remaining.some((tab) => tab.id === id)));
      setActiveFileTabId((id) => {
        if (!id || remaining.some((tab) => tab.id === id) || !id.startsWith("file:")) return id;
        return remaining.at(-1)?.id ?? terminalTabs.at(-1)?.id ?? workTabIds.at(-1) ?? null;
      });
      if (remaining.length === 0 && terminalTabs.length === 0 && workTabIds.length === 0) setRightPanelOpen(false);
    }
  }, [fileTabs, terminalTabs, workTabIds]);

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
    if ((!piExecutionReady && activeExecutionEngine !== "acp") || !filePanelActivation.consume()) return;
    const existing = terminalTabs.find((tab) => tab.cwd === cwd);
    const tab = existing ?? newTerminalTab(cwd);
    if (!existing) setTerminalTabs((tabs) => [...tabs, tab]);
    setActiveFileTabId(tab.id);
    setRightPanelOpen(true);
    if (isMobile) {
      setSidebarOpen(false); setMobileNavigationOpen(false);
      setActiveTopPanel(null); setMobileToolbarMoreOpen(false);
    }
  }, [activeExecutionEngine, filePanelActivation, piExecutionReady, terminalTabs, isMobile]);

  const handleTerminalClosed = (tab: TerminalTab) => {
    const replacement = tab.closing === "restart" ? newTerminalTab(tab.cwd) : null;
    const remaining = terminalTabs.filter((item) => item.id !== tab.id);
    setTerminalTabs((tabs) => tabs.flatMap((item) => item.id !== tab.id ? [item] : replacement ? [replacement] : []));
    setActiveFileTabId((current) => current !== tab.id ? current : replacement?.id ?? remaining.at(-1)?.id ?? fileTabs.at(-1)?.id ?? workTabIds.at(-1) ?? null);
    if (!replacement && !remaining.length && !fileTabs.length && workTabIds.length === 0) setRightPanelOpen(false);
  };

  const openSwarmWorkTab = useCallback((swarmId?: string | null, options?: { openCreate?: boolean }) => {
    setSwarmWorkTabInitialId(swarmId ?? null);
    if (options?.openCreate) {
      setSwarmWorkTabInitialCreate(true);
      setSwarmWorkTabCreateSeq((seq) => seq + 1);
    } else {
      setSwarmWorkTabInitialCreate(false);
    }
    setSwarmWorkTabOpen(true);
    setActiveFileTabId(SWARM_WORK_TAB_ID);
    setRightPanelOpen(true);
    setActiveTopPanel(null);
    setMobileToolbarMoreOpen(false);
    if (isMobile) {
      setSidebarOpen(false);
      setMobileNavigationOpen(false);
    }
  }, [isMobile, setActiveTopPanel, setMobileNavigationOpen, setMobileToolbarMoreOpen, setRightPanelOpen, setSidebarOpen]);

  const openSubagentsWorkTab = useCallback(() => {
    if (hasSubagentWorkScope === false) return;
    setSubagentsWorkTabOpen(true);
    setActiveFileTabId(SUBAGENTS_WORK_TAB_ID);
    setRightPanelOpen(true);
    setActiveTopPanel(null);
    setMobileToolbarMoreOpen(false);
    if (isMobile) {
      setSidebarOpen(false);
      setMobileNavigationOpen(false);
    }
  }, [hasSubagentWorkScope, isMobile, setActiveTopPanel, setMobileNavigationOpen, setMobileToolbarMoreOpen, setRightPanelOpen, setSidebarOpen]);

  const openPhoneWorkTab = useCallback(() => {
    setPhoneWorkTabOpen(true);
    setActiveFileTabId(PHONE_SCREEN_WORK_TAB_ID);
    setRightPanelOpen(true);
    setActiveTopPanel(null);
    setMobileToolbarMoreOpen(false);
    if (isMobile) {
      setSidebarOpen(false);
      setMobileNavigationOpen(false);
    }
  }, [isMobile, setActiveTopPanel, setMobileNavigationOpen, setMobileToolbarMoreOpen, setRightPanelOpen, setSidebarOpen]);

  const closeWorkTab = useCallback((kind: WorkPanelKind) => {
    const closingId = kind === "swarm"
      ? SWARM_WORK_TAB_ID
      : kind === "phone"
        ? PHONE_SCREEN_WORK_TAB_ID
        : SUBAGENTS_WORK_TAB_ID;
    if (kind === "swarm") {
      setSwarmWorkTabOpen(false);
      setSwarmWorkTabInitialId(null);
      setSwarmWorkTabInitialCreate(false);
    } else if (kind === "phone") {
      setPhoneWorkTabOpen(false);
      onPhoneWorkTabClosed?.();
    } else {
      setSubagentsWorkTabOpen(false);
    }
    const visibleTerminalIds = (activeExecutionEngine === "codex" ? [] : terminalTabs).map((tab) => tab.id);
    const fileTabIds = fileTabs.map((tab) => tab.id);
    const remainingWorkIds = workTabIds.filter((id) => id !== closingId);
    if (remainingWorkIds.length === 0 && fileTabIds.length === 0 && visibleTerminalIds.length === 0) {
      setRightPanelOpen(false);
    }
    setActiveFileTabId((cur) => {
      if (cur !== closingId) return cur;
      return nextActiveTabAfterClose({ closingId, fileTabIds, terminalTabIds: visibleTerminalIds, workTabIds: workTabIds });
    });
  }, [activeExecutionEngine, fileTabs, terminalTabs, workTabIds, setRightPanelOpen]);

  const handleCloseFileTab = useCallback((tabId: string) => {
    if (terminalTabs.some((tab) => tab.id === tabId)) {
      setTerminalTabs((tabs) => tabs.map((tab) => tab.id === tabId && !tab.closing ? { ...tab, closing: "close" } : tab));
      return;
    }
    if (isWorkPanelTabId(tabId)) {
      const kind = workPanelKindOfTab(tabId);
      if (kind) closeWorkTab(kind);
      return;
    }
    const visibleTerminalTabs = activeExecutionEngine === "codex" ? [] : terminalTabs;
    setFileTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId);
      if (next.length === 0 && visibleTerminalTabs.length === 0 && workTabIds.length === 0) setRightPanelOpen(false);
      return next;
    });
    setActiveFileTabId((cur) => {
      if (cur !== tabId) return cur;
      const remaining = fileTabs.filter((t) => t.id !== tabId);
      return remaining.at(-1)?.id ?? visibleTerminalTabs.at(-1)?.id ?? workTabIds.at(-1) ?? null;
    });
  }, [activeExecutionEngine, closeWorkTab, fileTabs, terminalTabs, workTabIds, setRightPanelOpen]);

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
        hydrateSelectedSessionRef.current(realId, intent, createdSession);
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
  }, [activeCwd, advanceNavigationIntent, effectiveNewSessionCwd, hydrateSelectedSessionRef, invalidateWorkspaceRestore, selectedSession?.id]);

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

  const activeFileTab = fileTabs.find((tab) => tab.id === activeFileTabId) ?? null;
  const [toolSafetyMode, setToolSafetyMode] = useState<ToolSafetyMode>(initialSafetyPolicyMode ?? "auto");
  const [toolSafetyUpdating, setToolSafetyUpdating] = useState(false);
  const [gitDiffFilesByCwd, setGitDiffFilesByCwd] = useState<Record<string, string[]>>({});

  useEffect(() => {
    if (!piExecutionReady || initialSafetyPolicyMode !== undefined) return;
    let cancelled = false;
    void resolveWebUserCapabilities().then((caps) => {
      if (cancelled || !caps.canManage) return;
      return fetch("/api/tools/safety-policy")
        .then((res) => (res.ok ? res.json() as Promise<{ mode?: unknown }> : null))
        .then((data) => {
          if (cancelled || !data) return;
          if (data.mode === "auto" || data.mode === "confirm_destructive" || data.mode === "read_only") {
            setToolSafetyMode(data.mode);
          }
        })
        .catch(() => {});
    });
    return () => { cancelled = true; };
  }, [piExecutionReady]);

  const handleSelectToolSafetyMode = useCallback(async (nextMode: ToolSafetyMode) => {
    if (toolSafetyUpdating) return;
    const caps = getCachedWebUserCapabilities();
    if (caps.loaded && !caps.canManage) return;
    requestAnimationFrame(() => {
      chatInputRef.current?.focusEditable();
      requestAnimationFrame(() => { chatInputRef.current?.focusEditable(); });
    });
    if (nextMode === toolSafetyMode) return;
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

  const handleCycleToolSafetyMode = useCallback(async () => {
    const currentIndex = TOOL_SAFETY_ORDER.indexOf(toolSafetyMode);
    const nextMode = TOOL_SAFETY_ORDER[(currentIndex + 1) % TOOL_SAFETY_ORDER.length]!;
    await handleSelectToolSafetyMode(nextMode);
  }, [handleSelectToolSafetyMode, toolSafetyMode]);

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

  const gitDiffRefreshKeyRef = useRef<Record<string, number>>({});
  useEffect(() => {
    if (!rightPanelOpen || !activeDiffTabCwd || !activeTabIsDiff) return;
    const caps = getCachedWebUserCapabilities();
    if (caps.loaded && !caps.permissions.allowGit) return;
    if (
      gitDiffFilesByCwd[activeDiffTabCwd] !== undefined
      && gitDiffRefreshKeyRef.current[activeDiffTabCwd] === explorerRefreshKey
    ) {
      return;
    }
    gitDiffRefreshKeyRef.current[activeDiffTabCwd] = explorerRefreshKey;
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

  useEffect(() => {
    return registerOpenSettingsHandler((section) => {
      setSettingsSection((section || "general") as SettingsSection);
    });
  }, [setSettingsSection]);

  return {
    projectTrustCwd,
    projectTrust,
    setProjectTrust,
    projectTrustDialogOpen,
    setProjectTrustDialogOpen,
    projectTrustBusy,
    projectTrustError,
    fileTabs,
    setFileTabs,
    activeFileTabId,
    setActiveFileTabId,
    setKeptFileTabIds,
    mountedFileTabs,
    terminalTabs,
    setTerminalTabs,
    panelTabs,
    setPanelTabOrder,
    activeFileTab,
    activeDiffFiles,
    handleFileViewerStateChange,
    handleAtMention,
    handleAtMentions,
    handleFileLineMention,
    handleOpenFile,
    handleFileEntryMoved,
    handleFileEntryDeleted,
    handleOpenLinkedFile,
    handleOpenTerminal,
    handleTerminalClosed,
    handleCloseFileTab,
    openSwarmWorkTab,
    openSubagentsWorkTab,
    openPhoneWorkTab,
    closeWorkTab,
    swarmWorkTabOpen,
    swarmWorkTabInitialId,
    swarmWorkTabInitialCreate,
    swarmWorkTabCreateSeq,
    subagentsWorkTabOpen,
    phoneWorkTabOpen,
    workTabIds,
    ensureActiveSessionForSwarm,
    handleTrustProject,
    openProjectTrustDialog,
    handleProjectTrustChanged,
    toolSafetyMode,
    toolSafetyUpdating,
    handleSelectToolSafetyMode,
    handleCycleToolSafetyMode,
  };
}
