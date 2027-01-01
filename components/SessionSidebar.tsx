"use client";
import {
  HIDDEN_STATUS_FRESHNESS_MS,
  VISIBLE_STATUS_FRESHNESS_MS,
} from "../lib/status-freshness";
import {
  SESSION_LIST_ITEM_HEIGHT,
  SESSION_TAG_ROW_EXTRA,
  getSessionListIndices,
  ToolbarIconButton,
  sessionListUrl,
  EMPTY_LOCAL_SESSIONS,
  LAST_CUSTOM_CWD_STORAGE_KEY,
  RUNNING_SESSIONS_POLL_MS,
  BACKGROUND_STATUS_POLL_MS,
  SESSION_DETAILS_HYDRATION_DELAY_MS,
  loadLastCustomCwd,
  saveLastCustomCwd,
  loadUnreadSessionIds,
  saveUnreadSessionIds,
  displayCwd,
  PathLabel,
  RunningSessionIndicator,
  UnreadSessionIndicator,
  AttentionSessionIndicator,
  InterruptedSessionIndicator,
  UnknownSessionIndicator,
  ProjectStatusDot,
  isMobileSessionRenameDisabled,
  type SessionRowMenuAnchor,
  type WorktreeEntry,
  type WorktreeState,
  type SessionSidebarProps,
  type ValidatedProject,
} from "./session-sidebar/SessionSidebarPrimitives";
export { getSessionListIndices };
import { getRecentProjects, type RecentProject } from "@/lib/project-groups";
import { SessionSidebarWorktreeSwitcher } from "./session-sidebar/SessionSidebarWorktreeSwitcher";
import { SessionSidebarExplorerSection } from "./session-sidebar/SessionSidebarExplorerSection";
import { useSessionSidebarHiddenProjects } from "./session-sidebar/useSessionSidebarHiddenProjects";
import { useSessionSidebarSearchState } from "./session-sidebar/useSessionSidebarSearchState";
import { useSessionSidebarFileManager } from "./session-sidebar/useSessionSidebarFileManager";
import { useSessionSidebarPinAndRead } from "./session-sidebar/useSessionSidebarPinAndRead";
import { useSessionSidebarWorktreeActions } from "./session-sidebar/useSessionSidebarWorktreeActions";
import { useSessionSidebarCatalogEffects } from "./session-sidebar/useSessionSidebarCatalogEffects";
import { useSessionSidebarProjects } from "./session-sidebar/useSessionSidebarProjects";
import { useSessionSidebarListLayout } from "./session-sidebar/useSessionSidebarListLayout";
import { SessionSidebarProjectDropdown } from "./session-sidebar/SessionSidebarProjectDropdown";
import { SessionSidebarSessionList } from "./session-sidebar/SessionSidebarSessionList";
import {
  SessionItemRenameInput,
  SessionItemWorktreeBranch,
  SessionItemTagPills,
  SidebarListModeToggleButton,
  SidebarNewSessionButton,
  SidebarSearchToggleButton,
  SessionItemWaitingBadge,
  buildOdooAddonTooltip,
  buildOdooAddonAriaLabel,
  odooAddonToneClass,
  resolveOdooAddonReleaseState,
  OdooAddonPopoverPortal,
  toggleOdooAddonPopover,
  useSessionItemRename,
  useSessionSidebarNavigation,
} from "./session-sidebar/SessionSidebarItemHelpers";
import dynamic from "next/dynamic";
import {
  restoreNativeUnread,
  acknowledgeExplicitRead,
  updateUnreadIds,
  recordUnreadCompletions,
  clearOptimisticRead,
  reconcileServerUnreadWithOptimisticReads,
  shouldClearOptimisticReadOnCatalogAdvance,
  type OptimisticReadGuardMap,
} from "@/lib/session-read-actions";
import { recordSessionManualUnread } from "@/lib/native-sidebar-watermarks";

import { beginConnectionAttempt } from "@/lib/connection-diagnostics-client";
import { noteRunningPoll } from "@/lib/page-debug";

import { useSessionBatchTouch } from "@/hooks/useSessionBatchTouch";
import { useTouchContextMenu, type TouchMenuOrigin } from "@/hooks/useTouchContextMenu";

import { mergeLocalSessions } from "@/lib/session-catalog-client";
import { reconcileOmittedCodexSession } from "@/lib/codex-session-membership";

import { memo, useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef, useId, type CSSProperties } from "react";
import type { SessionInfo } from "@/lib/types";
import { cancelHoverPrefetch } from "@/lib/session-view-prefetch";
import { getWorkgroupRoleTag, mergeWorkgroupRoleTag, groupWorkgroupSidebarFamilies } from "@/lib/workgroup-sidebar";
import type { WorkgroupRecord } from "@/lib/enhancement-state-store.cjs";
import { loadExplorerOpen, saveExplorerOpen } from "@/lib/file-explorer-state";
import { SESSION_ROW_RENAME_EVENT } from "@/lib/session-row-context-menu";
const SessionRowMenu = dynamic(
  () => import("./SessionRowMenu").then((mod) => mod.SessionRowMenu),
  { ssr: false },
);

const NativeQuoteAnnotations = dynamic(
  () => import("./NativeQuoteAnnotations").then((mod) => mod.NativeQuoteAnnotations),
  { ssr: false },
);
const NativeSessionTagsPopover = dynamic(
  () => import("./NativeSessionTagsPopover").then((mod) => mod.NativeSessionTagsPopover),
  { ssr: false },
);
const SessionHandoffModal = dynamic(
  () => import("./SessionHandoffModal").then((mod) => mod.SessionHandoffModal),
  { ssr: false },
);
const SessionShareModal = dynamic(
  () => import("./SharedSessionView").then((mod) => mod.SessionShareModal),
  { ssr: false },
);
import { setDraft } from "@/lib/draft-store";
import {
  prefetchDirectoryBrowse,
  prefetchSessionHandoffPreview,
} from "@/lib/modal-data-prefetch";
import { selectSessionBatch, sessionMenuCall, SESSION_OPTIMISTIC_DELETE_EVENT, useSessionBatchState } from "@/lib/session-row-menu-actions";
import { skillExpansionToCommand } from "@/lib/slash-display";
import { missingCwdFromBody } from "@/lib/missing-cwd";
import { isWindowsDrivePath } from "@/lib/cwd-os";
import { newSessionCwdOf } from "@/lib/new-session-context";
import { getProjectActivity, type CodexProject } from "@/lib/project-groups";
import { workspaceKeyOf } from "@/lib/workspace-memory";
import { formatCompactRelativeTime } from "@/lib/i18n/format";
import { projectNameOf } from "@/lib/session-tree";
import {
  loadListMode,
  loadRecentCollapsed,
  noteRunStarts,
  type RecentSection,
  type SidebarListMode,
} from "@/lib/session-recent-sort";
import {
  isEnhancementPluginEnabled,
} from "@/lib/enhancement-preferences-store";
import {
  createSidebarShortcutsFallbackHandler,
  registerOpenSettingsHandler,
} from "@/lib/settings-navigation";
import {
  getSessionItemHeightNative,
  getSessionOdooAddonsNative,
  getSessionTagsForRow,
  registerSidebarBridgeHandle,
} from "@/lib/sidebar-decorations-store";
import {
  acknowledgeSessionError,
  getProjectActivity as getEnhancementProjectActivity,
  getSessionStatus,
  useProjectStatus,
} from "@/hooks/useProjectStatus";
import { useSidebarDecorations } from "@/hooks/useSidebarDecorations";
import { createContext, useContext } from "react";
import { useI18n } from "@/hooks/useI18n";
import { SESSION_DRAG_MIME, sessionDragData } from "@/lib/session-drag";
const InsertSessionReferenceContext = createContext<((session: SessionInfo) => void) | null>(null);
import { useEnhancementPreference } from "@/hooks/useEnhancementPreference";
import { useWebUserCapabilities } from "@/hooks/useWebUserCapabilities";
import { useScrollbarVisibility } from "@/hooks/useScrollbarVisibility";
import { DismissButton } from "./DismissButton";
import type { FileExplorerHandle } from "./FileExplorer";

const DirectoryPicker = dynamic(
  () => import("./DirectoryPicker").then((mod) => mod.DirectoryPicker),
  { ssr: false },
);

const SessionSearchTagFilter = dynamic(
  () => import("./SessionSearch").then((mod) => mod.SessionSearchTagFilter),
  { ssr: false },
);
import { ExecutionEngineSwitcher } from "./ExecutionEngineSwitcher";
import { PendingDiscardButton } from "./PendingDiscardButton";

// Base row height; decorations extend it through the shared layout owner.
declare global {
  interface Window {
    piDesktop?: {
      selectDirectory: () => Promise<string | null>;
    };
  }
}

export const SessionSidebar = memo(function SessionSidebar({ bootstrap, explorerVisible = false, executionEngine = "pi", connectionId, serverPlatform: serverPlatformProp = null, codexProjects = [], codexProjectCatalogGeneration = null, codexProjectCatalogStatus = "idle", codexEnabled = false, acpEnabled: acpEnabledProp = true, onExecutionEngineChange, initialCwd, selectedSessionId, onSelectSession, onInsertSessionReference, onNewSession, initialSessionId, skipInitialProjectSelection, onInitialRestoreDone, refreshKey, onSessionDeleted, selectedCwd: selectedCwdProp, onCwdChange, onOpenFile, onFileEntryMoved, onFileEntryDeleted, onOpenTerminal, explorerRefreshKey, onExplorerRefresh, onAtMention, onAtMentions, onFocusComposer, onBackgroundTaskDone, onRunningSessionIdsChange, onSessionsChange, onProjectsChange, onDiscardPendingSession, onCloseSidebar, startNewSessionRef, localSessions = EMPTY_LOCAL_SESSIONS }: SessionSidebarProps) {
  const webUserCaps = useWebUserCapabilities();
  const compactSessionItems = useEnhancementPreference("session-item-compact");
  const workspaceHoverEnabled = useEnhancementPreference("workspace-picker-hover");
  const isBridgeCodexEngine = executionEngine === "codex" && Boolean(connectionId && connectionId !== "native");
  const isCodexEngine = isBridgeCodexEngine;
  const isAcpEngine = executionEngine === "acp" || (executionEngine === "codex" && !isBridgeCodexEngine);
  const { t } = useI18n();
  const batch = useSessionBatchState();
  const [batchModeError, setBatchModeError] = useState<string | null>(null);
  // First client render must use the server snapshot clock; subsequent renders
  // resume local relative times after hydration.
  const bootstrapEngine = bootstrap?.executionEngineBoot?.defaultEngine ?? executionEngine;
  const catalogBootstrap = bootstrap && bootstrapEngine === executionEngine ? bootstrap : undefined;
  const [initialRenderTime, setInitialRenderTime] = useState<Date | undefined>(() => bootstrap ? new Date(bootstrap.renderedAt) : undefined);
  useEffect(() => { setInitialRenderTime(undefined); }, []);
  useEffect(() => {
    void import("@/lib/native-session-decorations").then((m) => m.installNativeDecorationsBridge()).catch(() => {});
  }, []);
  const [serverSessions, setAllSessions] = useState<SessionInfo[]>(() => catalogBootstrap?.sessions ?? []);
  const [localWorkspaceProjects, setLocalWorkspaceProjects] = useState<RecentProject[]>(() =>
    bootstrap?.sessions && bootstrap.executionEngineBoot?.defaultEngine !== "codex" && bootstrap.executionEngineBoot?.defaultEngine !== "acp"
      ? getRecentProjects(bootstrap.sessions)
      : [],
  );
  useEffect(() => {
    if (executionEngine === "pi" && serverSessions.length > 0) {
      setLocalWorkspaceProjects(getRecentProjects(serverSessions));
    }
  }, [executionEngine, serverSessions]);
  useEffect(() => {
    if (!isAcpEngine) return;
    let active = true;
    const controller = new AbortController();
    void fetch("/api/sessions?summary=1&engine=pi", { cache: "no-store", signal: controller.signal })
      .then(async (res) => (res.ok ? res.json() : null))
      .then((data: { sessions?: SessionInfo[] } | null) => {
        if (!active || !Array.isArray(data?.sessions)) return;
        setLocalWorkspaceProjects(getRecentProjects(data.sessions));
      })
      .catch(() => {});
    return () => {
      active = false;
      controller.abort();
    };
  }, [isAcpEngine]);
  // Tags, pins and visibility belong to this sidebar. Refreshing decorations
  // must not masquerade as new server metadata and redraw the active chat.
  const [decorationRevision, setDecorationRevision] = useState(0);
  const [workgroups, setWorkgroups] = useState<Record<string, WorkgroupRecord>>(() => bootstrap?.decorations?.state?.workgroups ?? {});
  const [verifiedDecorations, setVerifiedDecorations] = useState(bootstrap?.decorations?.state);
  const initialPinArchive = useMemo(
    () => (bootstrap ? { pinnedSessionIds: bootstrap.pinnedSessionIds, archivedSessionIds: bootstrap.archivedSessionIds } : null),
    [bootstrap],
  );
  const { revision: storeDecorationRevision } = useSidebarDecorations({
    initialDecorations: verifiedDecorations,
    initialPinArchive,
  });
  const effectiveDecorationRevision = decorationRevision + storeDecorationRevision;
  useProjectStatus();
  const workgroupRevisionRef = useRef(bootstrap?.decorations?.revision ?? 0);
  const [collapsedWorkgroups, setCollapsedWorkgroups] = useState<Set<string>>(() => new Set());
  const lastDurableSyncAtRef = useRef<number>(bootstrap?.decorations ? Date.now() : 0);
  const lastDurableRefreshKeyRef = useRef<number>(refreshKey);
  const durableDirtyRef = useRef<boolean>(false);
  const [durableSyncTick, setDurableSyncTick] = useState(0);
  const rerenderRafRef = useRef<number | null>(null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onDurableMutated = () => {
      durableDirtyRef.current = true;
      setDurableSyncTick((v) => v + 1);
    };
    window.addEventListener("pi-enh-durable-state-mutated", onDurableMutated);
    return () => window.removeEventListener("pi-enh-durable-state-mutated", onDurableMutated);
  }, []);
  // The server journal is authoritative; this is only a revision-fenced view
  // snapshot. Errors preserve the last known relationship rather than guessing.
  useEffect(() => {
    const refreshChanged = refreshKey !== lastDurableRefreshKeyRef.current;
    if (decorationRevision === 0 && !refreshChanged && !durableDirtyRef.current && bootstrap?.decorations) return;
    if (
      !refreshChanged
      && !durableDirtyRef.current
      && verifiedDecorations
      && Date.now() - lastDurableSyncAtRef.current < 5000
    ) {
      return;
    }
    lastDurableRefreshKeyRef.current = refreshKey;
    const controller = new AbortController();
    void fetch("/api/enhancement-state", { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const data = await response.json();
      if (controller.signal.aborted || !data?.ok || typeof data.revision !== "number" || data.revision < workgroupRevisionRef.current ||
          !data.state || typeof data.state !== "object" || Array.isArray(data.state)) return;
      const next = data.state.workgroups;
      if (next !== undefined && (!next || typeof next !== "object" || Array.isArray(next))) return;
      workgroupRevisionRef.current = data.revision;
      lastDurableSyncAtRef.current = Date.now();
      durableDirtyRef.current = false;
      setWorkgroups(next ?? {});
      setVerifiedDecorations(data.state);
    }).catch(() => { /* Preserve the previous verified view. */ });
    return () => controller.abort();
  }, [decorationRevision, refreshKey, durableSyncTick]);
  const [optimisticDeletingIds, setOptimisticDeletingIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOptimisticDelete = (event: Event) => {
      const detail = (event as CustomEvent<{ ids?: unknown; pending?: unknown }>).detail;
      const ids = Array.isArray(detail?.ids) ? detail.ids.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
      if (ids.length === 0) return;
      const pending = Boolean(detail?.pending);
      setOptimisticDeletingIds((prev) => {
        const next = new Set(prev);
        let changed = false;
        for (const sid of ids) {
          if (pending) {
            if (!next.has(sid)) { next.add(sid); changed = true; }
          } else if (next.delete(sid)) {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };
    window.addEventListener(SESSION_OPTIMISTIC_DELETE_EVENT, onOptimisticDelete);
    return () => window.removeEventListener(SESSION_OPTIMISTIC_DELETE_EVENT, onOptimisticDelete);
  }, []);
  const allSessions = useMemo(() => {
    const merged = mergeLocalSessions(serverSessions, localSessions);
    if (optimisticDeletingIds.size === 0) return merged;
    return merged.filter((session) => {
      if (optimisticDeletingIds.has(session.id)) return false;
      const relation = session.relation;
      if ((relation?.kind === "subagent" || relation?.kind === "swarm_worker")
        && typeof relation.parentSessionId === "string"
        && optimisticDeletingIds.has(relation.parentSessionId)) return false;
      if (session.parentSessionId && optimisticDeletingIds.has(session.parentSessionId)) return false;
      return true;
    });
  }, [serverSessions, localSessions, optimisticDeletingIds]);
  const archiveMetaById = useMemo(() => new Map(allSessions.filter(session => !session.transient && !session.submissionPending).map(session => [session.id, {
    id: session.id,
    name: (session.name?.trim() || session.firstMessage?.trim() || session.id.slice(0, 12)).slice(0, 120),
    cwd: session.cwd || "",
  }] as const)), [allSessions]);
  const nativePinStateById = useMemo(() => new Map<string, boolean | null>(allSessions.map((session) => [
    session.id,
    session.nativeMetadata?.pinningSupported === true && typeof session.pinned === "boolean" ? session.pinned : null,
  ] as const)), [allSessions]);
  // Tracked in a ref only: the version is compared against the polled value to
  // decide whether the list needs reloading, and no render reads it.
  const sessionListVersionRef = useRef<number | null>(catalogBootstrap?.sessionListVersion ?? null);
  const sessionLoadIdRef = useRef(0);
  const sessionListLoadingRef = useRef(false);
  // The catalog may omit an explicitly opened session. Keep only the current
  // candidate; the gateway must confirm native membership on every omission.
  const selectedCatalogCandidateRef = useRef<SessionInfo | null>(null);
  const selectedSessionIdRef = useRef(selectedSessionId);
  selectedSessionIdRef.current = selectedSessionId;
  const selectedIdentityRef = useRef(selectedSessionId);
  const selectedGenerationRef = useRef(0);
  if (selectedIdentityRef.current !== selectedSessionId) {
    selectedIdentityRef.current = selectedSessionId;
    selectedGenerationRef.current += 1;
  }
  const selectedSourceRef = useRef({ executionEngine, connectionId });
  selectedSourceRef.current = { executionEngine, connectionId };

  const [loading, setLoading] = useState(!catalogBootstrap || catalogBootstrap.sessions.length === 0);
  const [error, setError] = useState<string | null>(null);
  const [acpEnabled, setAcpEnabled] = useState(acpEnabledProp);
  useEffect(() => { setAcpEnabled(acpEnabledProp); }, [acpEnabledProp]);
  const catalogRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const catalogRetryNeededRef = useRef(false);
  const catalogConsecutiveFailuresRef = useRef(0);

  useEffect(() => {
    let active = true;
    fetch("/api/execution-engines/acp", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { settings?: { enabled?: boolean } } | null) => {
        if (active && typeof data?.settings?.enabled === "boolean") {
          setAcpEnabled(data.settings.enabled);
        }
      })
      .catch(() => {});
    const onUpdated = (event: Event) => {
      const enabled = (event as CustomEvent<{ enabled?: unknown }>).detail?.enabled;
      if (typeof enabled === "boolean") setAcpEnabled(enabled);
    };
    window.addEventListener("awp:acp-settings-updated", onUpdated);
    return () => {
      active = false;
      window.removeEventListener("awp:acp-settings-updated", onUpdated);
    };
  }, []);
  const [initialRestoreError, setInitialRestoreError] = useState<string | null>(null);
  const [selectedCwd, setSelectedCwd] = useState<string | null>(() => {
    const sessions = catalogBootstrap?.sessions ?? [];
    const requested = selectedCwdProp ?? initialCwd;
    return sessions.find((session) => session.id === initialSessionId)?.cwd
      ?? (requested && (!isBridgeCodexEngine || sessions.some((session) => session.cwd === requested)) ? requested : null);
  });
  const initialShellHomeDir = !isBridgeCodexEngine ? (bootstrap?.shellBoot?.homeDir ?? "") : "";
  const [homeDir, setHomeDir] = useState<string>(initialShellHomeDir);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const {
    hiddenProjects,
    hiddenProjectsError,
    hiddenBusy,
    showHiddenProjects,
    setShowHiddenProjects,
    hiddenScope,
    refreshHiddenProjects,
    changeProjectVisibility,
  } = useSessionSidebarHiddenProjects({
    executionEngine,
    connectionId,
    dropdownOpen,
    initialHiddenProjects: bootstrap?.shellBoot?.hiddenProjects ?? null,
  });

  const [projectFilter, setProjectFilter] = useState("");
  const [wtFilter, setWtFilter] = useState("");
  const [customPathOpen, setCustomPathOpen] = useState(false);
  const [customPathValue, setCustomPathValue] = useState(() => loadLastCustomCwd(executionEngine));
  useEffect(() => {
    setCustomPathValue(loadLastCustomCwd(executionEngine));
    setCustomPathError(null);
  }, [executionEngine]);
  const serverPlatform = serverPlatformProp ?? bootstrap?.shellBoot?.openInExplorer?.platform ?? null;
  useEffect(() => {
    // Windows drives are valid cwds for a local Windows server (Pi standalone).
    // Only strip stale cross-OS drive paths when the server runs on POSIX.
    if (executionEngine !== "pi" || serverPlatform === "win32") return;
    if (selectedCwd && isWindowsDrivePath(selectedCwd)) setSelectedCwd(null);
  }, [executionEngine, selectedCwd, serverPlatform]);
  const [customPathError, setCustomPathError] = useState<string | null>(null);
  const [customPathValidating, setCustomPathValidating] = useState(false);
  const [validatedProject, setValidatedProject] = useState<ValidatedProject | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  // Worktree switcher state
  const [worktreeState, setWorktreeState] = useState<WorktreeState | null>(null);
  const [missingCwd, setMissingCwd] = useState<string | null>(null);
  const [wtDropdownOpen, setWtDropdownOpen] = useState(false);
  const [wtNewOpen, setWtNewOpen] = useState(false);
  const [wtNewBranch, setWtNewBranch] = useState("");
  const [wtError, setWtError] = useState<string | null>(null);
  const [wtBusy, setWtBusy] = useState(false);
  const [listMode, setListMode] = useState<SidebarListMode>("projects");
  const [recentCollapsed, setRecentCollapsed] = useState<Set<RecentSection>>(() => new Set());
  const runStartsRef = useRef(new Map<string, number>());
  const [wtConfirmRemove, setWtConfirmRemove] = useState<string | null>(null);
  const wtDropdownRef = useRef<HTMLDivElement>(null);
  const wtNewInputRef = useRef<HTMLInputElement>(null);
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [explorerKey, setExplorerKey] = useState(0);
  // The incoming value is a baseline; only later changes request a refresh.
  const previousExplorerRefreshKeyRef = useRef(explorerRefreshKey);
  const [explorerUploadBusy, setExplorerUploadBusy] = useState(false);
  const [fileSearchOpen, setFileSearchOpen] = useState(false);
  const {
    sessionSearchOpen,
    setSessionSearchOpen,
    sessionSearchShortcutEnabled,
    sessionSearchQuery,
    setSessionSearchQuery,
    hasActiveSearchTagFilter,
    sessionSearchInputRef,
    sessionSearchActive,
  } = useSessionSidebarSearchState({ onFocusComposer, setWtDropdownOpen });
  const [changesCount, setChangesCount] = useState(0);
  const [changesCollapsed, setChangesCollapsed] = useState(true);
  const [explorerRefreshDone, setExplorerRefreshDone] = useState(false);
  const {
    fileManager,
    fileManagerError,
    setFileManagerError,
    openInFileManager,
    fileManagerLabel,
    fileManagerRevealLabel,
    revealInFileManager,
    fileManagerUnavailable,
    fileManagerErrorMessage,
  } = useSessionSidebarFileManager({
    selectedCwd,
    selectedCwdProp,
    initialFileManager: (bootstrap?.shellBoot?.openInExplorer as unknown as import("./session-sidebar/SessionSidebarPrimitives").FileManagerAvailability | undefined) ?? null,
  });
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set(bootstrap?.runningSessionIds ?? []));
  const [waitingSessions, setWaitingSessions] = useState<Record<string, { status: "waiting" | "handoff"; ownerNode: string; ownerTitle: string; addon: string }>>({});
  const [unreadSessionIds, setUnreadSessionIds] = useState<Set<string>>(() => new Set());
  const [unreadHydrated, setUnreadHydrated] = useState(false);
  useEffect(() => {
    const restored = loadUnreadSessionIds(executionEngine);
    sidebarBridgeStateRef.current.unreadSessionIds = restored;
    sidebarBridgeStateRef.current.unreadHydrated = true;
    setUnreadSessionIds(restored);
    setUnreadHydrated(true);
  }, [executionEngine]);
  const previousRunningSessionIdsRef = useRef<Set<string>>(new Set());
  const currentSuppressedCompletionSessionIdsRef = useRef<Set<string>>(new Set());
  const previousSuppressedCompletionSessionIdsRef = useRef<Set<string>>(new Set());
  // Once polling has delivered a snapshot it is the source of truth for
  // running state; late /api/sessions responses must not overwrite it.
  const runningPollAuthoritativeRef = useRef(false);
  const [runningStatusHealthy, setRunningStatusHealthy] = useState(false);
  const completedReceiptIdsRef = useRef(new Map<string, string | undefined>());
  const inFlightCodexReadSyncRef = useRef<Set<string>>(new Set());
  const optimisticReadGuardRef = useRef<OptimisticReadGuardMap>(new Map());
  const lastCatalogObservedAtRef = useRef<number>(0);
  const detailsHydrationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const explorerRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileExplorerRef = useRef<FileExplorerHandle>(null);
  const explorerScrollRef = useRef<HTMLDivElement>(null);

  const [focusedSessionId, setFocusedSessionId] = useState<string | null>(null);
  const [handoffModalState, setHandoffModalState] = useState<{ sessionId: string; title?: string; initialFocus?: string } | null>(null);
  const [shareModalState, setShareModalState] = useState<{ sessionId: string; title?: string } | null>(null);
  useEffect(() => {
    const onOpenHandoff = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: unknown; title?: unknown; initialFocus?: unknown }>).detail;
      const sid = typeof detail?.sessionId === "string" && detail.sessionId.trim()
        ? detail.sessionId.trim()
        : selectedSessionIdRef.current;
      if (!sid || sid.startsWith("codex:") || sid.startsWith("acp:")) return;
      setHandoffModalState({
        sessionId: sid,
        title: typeof detail?.title === "string" ? detail.title : undefined,
        initialFocus: typeof detail?.initialFocus === "string" ? detail.initialFocus : "",
      });
    };
    const onOpenShare = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: unknown; title?: unknown }>).detail;
      const sid = typeof detail?.sessionId === "string" && detail.sessionId.trim()
        ? detail.sessionId.trim()
        : selectedSessionIdRef.current;
      if (!sid || sid.startsWith("codex:")) return;
      setShareModalState({
        sessionId: sid,
        title: typeof detail?.title === "string" ? detail.title : undefined,
      });
    };
    window.addEventListener("pi-web:open-handoff-modal", onOpenHandoff);
    window.addEventListener("pi-web:open-share-modal", onOpenShare);
    return () => {
      window.removeEventListener("pi-web:open-handoff-modal", onOpenHandoff);
      window.removeEventListener("pi-web:open-share-modal", onOpenShare);
    };
  }, []);
  const [openMenuSessionId, setOpenMenuSessionId] = useState<string | null>(null);
  const [openMenuAnchor, setOpenMenuAnchor] = useState<SessionRowMenuAnchor | null>(null);
  const [retainedBatchMenuSessionId, setRetainedBatchMenuSessionId] = useState<string | null>(null);
  const previousSelectedSessionIdForMenuRef = useRef(selectedSessionId);
  useLayoutEffect(() => {
    if (previousSelectedSessionIdForMenuRef.current === selectedSessionId) return;
    previousSelectedSessionIdForMenuRef.current = selectedSessionId;
    if (retainedBatchMenuSessionId && retainedBatchMenuSessionId === openMenuSessionId) return;
    setOpenMenuSessionId(null);
    setOpenMenuAnchor(null);
    setRetainedBatchMenuSessionId(null);
  }, [openMenuSessionId, retainedBatchMenuSessionId, selectedSessionId]);
  const updateOpenMenuSession = useCallback((sessionId: string, open: boolean, anchor?: SessionRowMenuAnchor) => {
    if (open && retainedBatchMenuSessionId) return;
    setOpenMenuSessionId(current => open ? sessionId : current === sessionId ? null : current);
    setOpenMenuAnchor(current => open ? anchor ?? current : current?.sessionId === sessionId ? null : current);
    if (open) setRetainedBatchMenuSessionId(null);
  }, [retainedBatchMenuSessionId]);
  const retainBatchMenuOwner = useCallback((sessionId: string) => {
    setRetainedBatchMenuSessionId(sessionId);
  }, []);
  const closeBatchMenu = useCallback((sessionId: string) => {
    setRetainedBatchMenuSessionId(current => current === sessionId ? null : current);
    updateOpenMenuSession(sessionId, false);
  }, [updateOpenMenuSession]);
  const clearCatalogRetryTimer = useCallback(() => {
    if (catalogRetryTimerRef.current) {
      clearTimeout(catalogRetryTimerRef.current);
      catalogRetryTimerRef.current = null;
    }
  }, []);

  const loadSessions = useCallback(async (showLoading = false, force = false, summary = false) => {
    const loadId = ++sessionLoadIdRef.current;
    const fetchStartedAt = Date.now();
    sessionListLoadingRef.current = true;
    try {
      if (showLoading) setLoading(true);
      const res = await fetch(sessionListUrl(summary, force, executionEngine, connectionId), {
        cache: "no-store",
      });
      if (loadId !== sessionLoadIdRef.current || selectedSourceRef.current.executionEngine !== executionEngine
          || selectedSourceRef.current.connectionId !== connectionId) {
        if (!res.bodyUsed && typeof res.body?.cancel === "function") void res.body.cancel().catch(() => {});
        return;
      }
      if (!res.ok) {
        if (!res.bodyUsed && typeof res.body?.cancel === "function") void res.body.cancel().catch(() => {});
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json() as {
        sessions: SessionInfo[];
        sessionListVersion: number;
        runningSessionIds?: string[];
        completionNotificationSuppressedSessionIds?: string[];
        collaborationWaitingSessions?: Record<string, { status: "waiting" | "handoff"; ownerNode: string; ownerTitle: string; addon: string }>;
        collaborationAuthorityAvailable?: boolean;
      };
      if (loadId !== sessionLoadIdRef.current || selectedSourceRef.current.executionEngine !== executionEngine
          || selectedSourceRef.current.connectionId !== connectionId) return;
      if (data.collaborationAuthorityAvailable === false) {
        if (data.collaborationWaitingSessions) {
          setWaitingSessions(data.collaborationWaitingSessions);
        }
      } else if (data.collaborationWaitingSessions) {
        setWaitingSessions(data.collaborationWaitingSessions);
      }
      let membershipNotice: string | null = null;
      let catalogSessions = data.sessions;
      const candidate = selectedCatalogCandidateRef.current;
      const generation = selectedGenerationRef.current;
      const isCandidateCurrent = () => selectedCatalogCandidateRef.current === candidate
        && selectedGenerationRef.current === generation
        && selectedSourceRef.current.executionEngine === executionEngine
        && selectedSourceRef.current.connectionId === connectionId
        && (selectedIdentityRef.current === candidate?.id
          || (!selectedIdentityRef.current && new URLSearchParams(window.location.search).get("session") === candidate?.id));
      if (executionEngine === "codex" && candidate && isCandidateCurrent() && !catalogSessions.some(row => row.id === candidate.id)) {
        const result = await reconcileOmittedCodexSession(catalogSessions, candidate, async (id) => {
          const response = await fetch(`/api/sessions/${encodeURIComponent(id)}/membership`, {
            cache: "no-store", signal: AbortSignal.timeout(5_000),
          });
          if (!response.ok) {
            if (!response.bodyUsed && typeof response.body?.cancel === "function") void response.body.cancel().catch(() => {});
            throw new Error("membership unavailable");
          }
          return response.json();
        });
        if (loadId !== sessionLoadIdRef.current || selectedSourceRef.current.executionEngine !== executionEngine
            || selectedSourceRef.current.connectionId !== connectionId) return;
        // A user selection or source change wins over the delayed authority read.
        if (isCandidateCurrent()) {
          catalogSessions = result.sessions;
          // Keep the selected identity as a candidate even while absent. An
          // external unarchive can make it active again before it reappears in
          // a truncated catalogue; only a fresh authority read may restore it.
          if (result.status === "unknown") membershipNotice = "已打开会话的列表状态暂时无法核对，请稍后刷新。";
        }
      }
      const previousObservedAt = typeof lastCatalogObservedAtRef !== "undefined" ? lastCatalogObservedAtRef.current : 0;
      const previousSessions = Array.isArray(sidebarBridgeStateRef.current.allSessions)
        ? sidebarBridgeStateRef.current.allSessions
        : [];
      const previousSessionsById = new Map(
        previousSessions.map((session) => [session.id, session]),
      );
      if (
        typeof optimisticReadGuardRef !== "undefined"
        && optimisticReadGuardRef.current.size > 0
        && typeof shouldClearOptimisticReadOnCatalogAdvance === "function"
        && typeof clearOptimisticRead === "function"
      ) {
        const advancedSessionIds: string[] = [];
        for (const session of catalogSessions) {
          const guard = optimisticReadGuardRef.current.get(session.id);
          if (!guard) continue;
          const prev = previousSessionsById.get(session.id);
          const shouldClear = shouldClearOptimisticReadOnCatalogAdvance({
            guard,
            fetchStartedAt,
            inFlightSync: typeof inFlightCodexReadSyncRef !== "undefined" && inFlightCodexReadSyncRef.current.has(session.id),
            previousObservedAt,
            prevMsgCount: typeof prev?.messageCount === "number" ? prev.messageCount : null,
            nextMsgCount: typeof session.messageCount === "number" ? session.messageCount : null,
            prevUpdatedAt: Date.parse(prev?.nativeUpdatedAt ?? prev?.modified ?? ""),
            nextUpdatedAt: Date.parse(session.nativeUpdatedAt ?? session.modified ?? ""),
          });
          if (shouldClear) advancedSessionIds.push(session.id);
        }
        if (advancedSessionIds.length > 0) {
          clearOptimisticRead(optimisticReadGuardRef.current, advancedSessionIds);
        }
      }
      if (typeof lastCatalogObservedAtRef !== "undefined") {
        lastCatalogObservedAtRef.current = Math.max(lastCatalogObservedAtRef.current, fetchStartedAt);
      }
      const hasNativeUnreadField = executionEngine === "codex" && catalogSessions.some((session) => typeof session.unread === "boolean");
      const nextNativeCatalogUnread = hasNativeUnreadField
        ? reconcileServerUnreadWithOptimisticReads(
            catalogSessions
              .filter((session) => session.relation?.kind !== "subagent" && session.relation?.kind !== "swarm_worker" && session.unread === true)
              .map((session) => session.id),
            optimisticReadGuardRef.current,
            {
              inFlightReadIds: inFlightCodexReadSyncRef.current,
              snapshotStartedAt: fetchStartedAt,
            },
          )
        : null;
      if (nextNativeCatalogUnread) {
        catalogSessions = catalogSessions.map((session) =>
          session.unread === true && !nextNativeCatalogUnread.has(session.id)
            ? { ...session, unread: false }
            : session,
        );
      }
      sessionListVersionRef.current = data.sessionListVersion;
      // Status effects can run before React commits this catalogue. Publish to
      // the existing bridge ref now so an already listed running chat is not
      // mistaken for a missing chat and fetched a second time.
      sidebarBridgeStateRef.current.allSessions = catalogSessions;
      setAllSessions(catalogSessions);
      if (typeof window !== "undefined") {
        const win = window as unknown as { __PI_WEB_TAB_STATUS_CONTEXT__?: Record<string, unknown> };
        const previous = win.__PI_WEB_TAB_STATUS_CONTEXT__;
        if (previous && previous.engine === executionEngine) {
          // Do NOT renew observedAt: catalog hydration is not a fresh server heartbeat.
          const detail = {
            ...previous,
            catalog: catalogSessions.filter((session) => !session.submissionPending),
          };
          win.__PI_WEB_TAB_STATUS_CONTEXT__ = detail;
          window.dispatchEvent(new CustomEvent("pi-web-project-status", { detail }));
        }
      }
      // Treat the fetched running set as an initial fallback only. Once the
      // lightweight poll is live, a slow session-list fetch cannot overwrite it.
      if (!runningPollAuthoritativeRef.current) {
        currentSuppressedCompletionSessionIdsRef.current = new Set(
          data.completionNotificationSuppressedSessionIds ?? [],
        );
        setRunningSessionIds(new Set(data.runningSessionIds ?? []));
      }
      // Drop markers for deleted sessions and for subagents, whose completion
      // is intentionally silent even if an older client marked them unread.
      const unreadEligibleIds = new Set(
        catalogSessions
          .filter((session) => session.relation?.kind !== "subagent" && session.relation?.kind !== "swarm_worker")
          .map((session) => session.id),
      );
      if (nextNativeCatalogUnread) {
        const nextUnread = nextNativeCatalogUnread;
        sidebarBridgeStateRef.current.unreadSessionIds = nextUnread;
        if (sidebarBridgeStateRef.current.unreadHydrated) {
          saveUnreadSessionIds(nextUnread, executionEngine);
        }
        setUnreadSessionIds((prev) => (prev.size === nextUnread.size && [...prev].every((id) => nextUnread.has(id)) ? prev : nextUnread));
      } else {
        setUnreadSessionIds((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set([...prev].filter((id) => unreadEligibleIds.has(id)));
          return next.size === prev.size ? prev : next;
        });
      }
      catalogConsecutiveFailuresRef.current = 0;
      catalogRetryNeededRef.current = false;
      clearCatalogRetryTimer();
      setError(membershipNotice);
    } catch (e) {
      if (loadId === sessionLoadIdRef.current) {
        catalogConsecutiveFailuresRef.current += 1;
        catalogRetryNeededRef.current = true;
        const hasLoadedRows = sidebarBridgeStateRef.current.allSessions.length > 0;
        const attempt = catalogConsecutiveFailuresRef.current;
        if (hasLoadedRows) {
          // Retain cached list silently without showing a noisy red banner;
          // background retries will recover as soon as the server responds.
          setError(null);
        } else if (attempt >= 3) {
          setError(String(e));
        }
        clearCatalogRetryTimer();
        const delayMs = hasLoadedRows
          ? Math.min(1500 * Math.pow(2, Math.min(attempt - 1, 3)), 15000)
          : (attempt === 1 ? 800 : attempt === 2 ? 2000 : 8000);
        const targetEngine = executionEngine;
        const targetConnection = connectionId;
        catalogRetryTimerRef.current = setTimeout(() => {
          catalogRetryTimerRef.current = null;
          if (!isMountedRef.current || selectedSourceRef.current.executionEngine !== targetEngine || selectedSourceRef.current.connectionId !== targetConnection) {
            return;
          }
          if (!sessionListLoadingRef.current) {
            void sidebarBridgeStateRef.current.loadSessions(false, false);
          }
        }, delayMs);
      }
    } finally {
      if (loadId === sessionLoadIdRef.current) {
        sessionListLoadingRef.current = false;
        setLoading(false);
      }
    }
  }, [executionEngine, connectionId, clearCatalogRetryTimer]);

  const isMountedRef = useRef(true);
  const mountGenerationRef = useRef(0);
  useEffect(() => {
    isMountedRef.current = true;
    mountGenerationRef.current += 1;
    return () => {
      isMountedRef.current = false;
      mountGenerationRef.current += 1;
      clearCatalogRetryTimer();
    };
  }, [executionEngine, clearCatalogRetryTimer]);

  const codexTabSelectionRef = useRef<{ cwd: string | null; key: string | null }>({ cwd: null, key: null });
  const piTabSelectionRef = useRef<{ cwd: string | null; projectRoot: string | null; key: string | null }>({ cwd: null, projectRoot: null, key: null });
  const sidebarBridgeStateRef = useRef({
    loadSessions,
    allSessions,
    onSessionDeleted,
    unreadSessionIds,
    unreadHydrated,
    executionEngine,
    sessionFamilies: [] as ReturnType<typeof import("@/lib/workgroup-sidebar").groupWorkgroupSidebarFamilies>,
  });
  sidebarBridgeStateRef.current = {
    loadSessions,
    allSessions,
    onSessionDeleted,
    unreadSessionIds,
    unreadHydrated,
    executionEngine,
    sessionFamilies: sidebarBridgeStateRef.current?.sessionFamilies ?? [],
  };

  const {
    pinActionError,
    setPinActionError,
    inFlightPinSessionIds,
    toggleNativeSessionPin,
    markSessionsRead,
  } = useSessionSidebarPinAndRead({
    executionEngine,
    selectedSessionId,
    runningSessionIds,
    unreadSessionIds,
    unreadHydrated,
    setUnreadSessionIds,
    setAllSessions,
    loadSessions,
    isMountedRef,
    mountGenerationRef,
    sidebarBridgeStateRef,
    inFlightCodexReadSyncRef,
    optimisticReadGuardRef,
  });

  useEffect(() => {
    const win = window as unknown as { __PI_WEB_TAB_STATUS_CONTEXT__?: Record<string, unknown> };
    const previous = win.__PI_WEB_TAB_STATUS_CONTEXT__;
    if (!previous || previous.engine !== executionEngine) return;
    // Do NOT renew observedAt: a local read is not a fresh server heartbeat.
    const detail = { ...previous, unreadSessionIds: [...unreadSessionIds], unreadKnown: unreadHydrated };
    win.__PI_WEB_TAB_STATUS_CONTEXT__ = detail;
    window.dispatchEvent(new CustomEvent("pi-web-project-status", { detail }));
  }, [unreadSessionIds, unreadHydrated, executionEngine]);

  useEffect(() => {
    const unregister = registerSidebarBridgeHandle({
      refreshSessions: (showLoading = false, force = false) =>
        sidebarBridgeStateRef.current.loadSessions(showLoading, force),
      getRawSessions: () => sidebarBridgeStateRef.current.allSessions.filter((session) => !session.submissionPending),
      getSessionGroups: () => sidebarBridgeStateRef.current.sessionFamilies || [],
      getExecutionEngine: () => sidebarBridgeStateRef.current.executionEngine,
      rerenderSessions: () => {
        if (typeof requestAnimationFrame !== "function") {
          setDecorationRevision((revision) => revision + 1);
          return;
        }
        if (rerenderRafRef.current !== null) return;
        rerenderRafRef.current = requestAnimationFrame(() => {
          rerenderRafRef.current = null;
          setDecorationRevision((revision) => revision + 1);
        });
      },
      notifySessionDeleted: (sessionId: string) => {
        if (sessionId) {
          setAllSessions((prev) => prev.filter((session) => session.id !== sessionId && !((session.relation?.kind === "subagent" || session.relation?.kind === "swarm_worker") && session.relation.parentSessionId === sessionId)));
          setOptimisticDeletingIds((prev) => {
            if (!prev.has(sessionId)) return prev;
            const next = new Set(prev);
            next.delete(sessionId);
            return next;
          });
        }
        sidebarBridgeStateRef.current.onSessionDeleted?.(sessionId);
      },
      isUnreadReady: () => sidebarBridgeStateRef.current.unreadHydrated,
      setUnreadSession: (sessionId: string, isUnread: boolean, explicit = false) => {
        if (!sessionId || !sidebarBridgeStateRef.current.unreadHydrated) return;
        const shouldBeUnread = Boolean(isUnread);
        if (!shouldBeUnread) { markSessionsRead([sessionId], explicit); return; }
        recordUnreadCompletions([sessionId]);
        clearOptimisticRead(optimisticReadGuardRef.current, [sessionId]);
        recordSessionManualUnread(sessionId);
        const next = new Set(sidebarBridgeStateRef.current.unreadSessionIds);
        if (shouldBeUnread) next.add(sessionId);
        else next.delete(sessionId);
        // Keep synchronous bridge reads aligned with the queued React update.
        sidebarBridgeStateRef.current.unreadSessionIds = next;
        saveUnreadSessionIds(next, sidebarBridgeStateRef.current.executionEngine, { ids: [sessionId], unread: true });
        setUnreadSessionIds((prev) => {
          if (prev.has(sessionId) === shouldBeUnread) return prev;
          const updated = new Set(prev);
          if (shouldBeUnread) updated.add(sessionId);
          else updated.delete(sessionId);
          return updated;
        });
      },
      isSessionUnread: (sessionId: string) =>
        Boolean(sessionId && sidebarBridgeStateRef.current.unreadSessionIds.has(sessionId)),
      toggleNativeSessionPin: (sessionId: string) => toggleNativeSessionPin(sessionId),
    });
    return () => {
      if (rerenderRafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rerenderRafRef.current);
        rerenderRafRef.current = null;
      }
      unregister();
    };
  }, []);

  const initialLoadDone = useRef(false);
  useEffect(() => {
    const isFirst = !initialLoadDone.current;
    initialLoadDone.current = true;
    let active = true;

    if (isFirst) {
      // Header/stat metadata is enough to select the URL session and paint the
      // sidebar. Hydrate exact counts, names, and first messages once the
      // selected chat has had a chance to start loading.
      const hasUsableBootstrap = Boolean(catalogBootstrap && catalogBootstrap.sessions.length > 0);
      const needsDetailsHydration = !hasUsableBootstrap || catalogBootstrap!.sessions.some((session) => session.detailsPending === true);
      const initialRead = hasUsableBootstrap ? Promise.resolve() : loadSessions(true, false, true);
      void initialRead.then(() => {
        if (!active || executionEngine === "codex" || !needsDetailsHydration) return;
        detailsHydrationTimerRef.current = setTimeout(() => {
          detailsHydrationTimerRef.current = null;
          if (active) void loadSessions(false, true);
        }, SESSION_DETAILS_HYDRATION_DELAY_MS);
      });
    } else {
      void loadSessions(false, true);
    }

    return () => {
      active = false;
      if (detailsHydrationTimerRef.current) {
        clearTimeout(detailsHydrationTimerRef.current);
        detailsHydrationTimerRef.current = null;
      }
    };
  }, [loadSessions, refreshKey]);

  // Browser storage is unavailable during server rendering. Restore the panel
  // preference after hydration so a collapsed explorer stays collapsed on reload.
  useEffect(() => {
    setExplorerOpen(loadExplorerOpen());
  }, []);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const clearTimer = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };

    let refreshQueued = false;
    let expiryTimer: ReturnType<typeof setTimeout> | null = null;
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(`pi-web-native-status-v1:${executionEngine}:${connectionId && connectionId !== "legacy" ? connectionId : "legacy"}`) : null;
    let lastStamp: { epoch: string; revision: number } | null = null;
    let authoritativeEpoch: string | null = null;
    const retiredEpochs = new Set<string>();
    const publish = (payload: unknown = null, catalog?: SessionInfo[]) => {
      const win = window as unknown as Record<string, unknown>;
      const detail = {
        payload,
        catalog: catalog ?? sidebarBridgeStateRef.current.allSessions.filter(session => !session.submissionPending),
        engine: executionEngine,
        unreadSessionIds: [...sidebarBridgeStateRef.current.unreadSessionIds],
        unreadKnown: sidebarBridgeStateRef.current.unreadHydrated,
        observedAt: performance.now(),
        ...(executionEngine === "codex"
          ? { codexSelection: codexTabSelectionRef.current }
          : { piSelection: piTabSelectionRef.current }),
      };
      win.__PI_WEB_PROJECT_STATUS_SNAPSHOT__ = payload;
      win.__PI_WEB_TAB_STATUS_CONTEXT__ = detail;
      window.dispatchEvent(new CustomEvent("pi-web-project-status", { detail }));
    };
    const invalidateSnapshot = () => {
      // Missing task data is unknown, never a completion receipt.
      setRunningSessionIds(prev => prev.size ? new Set() : prev);
      completedReceiptIdsRef.current = new Map();
      publish();
    };
    const unavailable = () => {
      setRunningStatusHealthy(false);
      invalidateSnapshot();
    };
    const clearExpiry = () => {
      if (expiryTimer) clearTimeout(expiryTimer);
      expiryTimer = null;
    };
    const armExpiry = () => {
      clearExpiry();
      // A hidden tab cannot keep proving the last status. Expire the shared
      // snapshot rather than silently retaining running/idle indefinitely.
      const freshnessMs = document.visibilityState === "visible" ? VISIBLE_STATUS_FRESHNESS_MS : HIDDEN_STATUS_FRESHNESS_MS;
      if (!stopped) expiryTimer = setTimeout(() => {
        if (document.visibilityState === "visible") unavailable();
        else invalidateSnapshot(); // A suspended native picker is not a transport failure.
      }, freshnessMs);
    };
    const accept = (data: { runningSessionIds: string[]; nativeUnreadSessionIds?: string[]; completionNotificationSuppressedSessionIds?: string[];
      statusSnapshot?: { epoch: string; revision: number; executions: { state: string; sessionId: string; terminalEntryId?: string }[] };
      collaborationWaitingSessions?: Record<string, { status: "waiting" | "handoff"; ownerNode: string; ownerTitle: string; addon: string }>;
      collaborationAuthorityAvailable?: boolean;
    }, fromHttp = false, catalog?: SessionInfo[], snapshotStartedAt?: number) => {
      if (stopped || !Array.isArray(data.runningSessionIds) || data.runningSessionIds.some(id => typeof id !== "string")) return false;
      const stamp = data.statusSnapshot;
      if (stamp) {
        if (retiredEpochs.has(stamp.epoch)) return false;
        if (fromHttp) {
          if (authoritativeEpoch === stamp.epoch && lastStamp && stamp.revision < lastStamp.revision) return false;
          if (authoritativeEpoch && authoritativeEpoch !== stamp.epoch) retiredEpochs.add(authoritativeEpoch);
          authoritativeEpoch = stamp.epoch;
          lastStamp = { epoch: stamp.epoch, revision: stamp.revision };
        } else {
          // 广播不可 retire 当前服务端 epoch；异于权威 epoch 的广播直接拒绝，同 epoch 低 revision 拒绝
          if (authoritativeEpoch && stamp.epoch !== authoritativeEpoch) return false;
          if (lastStamp?.epoch === stamp.epoch && stamp.revision < lastStamp.revision) return false;
          lastStamp = { epoch: stamp.epoch, revision: stamp.revision };
        }
      } else if (!fromHttp && authoritativeEpoch) {
        // 既有权威下无 stamp 广播也不得覆写原生运行态
        return false;
      }
      runningPollAuthoritativeRef.current = true;
      currentSuppressedCompletionSessionIdsRef.current = new Set(data.completionNotificationSuppressedSessionIds ?? []);
      completedReceiptIdsRef.current = new Map<string, string | undefined>((stamp?.executions ?? [])
        .filter(item => item.state === "ended").map(item => [item.sessionId, item.terminalEntryId]));
      const nextIds = new Set<string>(data.runningSessionIds);
      setRunningSessionIds(prev => prev.size === nextIds.size && [...prev].every(id => nextIds.has(id)) ? prev : nextIds);
      if (executionEngine === "codex" && Array.isArray(data.nativeUnreadSessionIds)) {
        const nextNativeUnread = reconcileServerUnreadWithOptimisticReads(
          data.nativeUnreadSessionIds,
          optimisticReadGuardRef.current,
          {
            inFlightReadIds: inFlightCodexReadSyncRef.current,
            snapshotStartedAt,
          },
        );
        sidebarBridgeStateRef.current.unreadSessionIds = nextNativeUnread;
        if (sidebarBridgeStateRef.current.unreadHydrated) {
          saveUnreadSessionIds(nextNativeUnread, executionEngine);
        }
        setUnreadSessionIds((prev) => (prev.size === nextNativeUnread.size && [...prev].every((id) => nextNativeUnread.has(id)) ? prev : nextNativeUnread));
      }
      const nextWaiting: Record<string, { status: "waiting" | "handoff"; ownerNode: string; ownerTitle: string; addon: string }> | null =
        data.collaborationAuthorityAvailable === false
          ? (data.collaborationWaitingSessions && typeof data.collaborationWaitingSessions === "object"
              ? data.collaborationWaitingSessions
              : null)
          : (data.collaborationWaitingSessions && typeof data.collaborationWaitingSessions === "object"
              ? data.collaborationWaitingSessions
              : {});
      if (nextWaiting !== null) {
        setWaitingSessions((prev) => {
          const prevKeys = Object.keys(prev);
          const nextKeys = Object.keys(nextWaiting);
          if (prevKeys.length !== nextKeys.length) return nextWaiting;
          for (const k of nextKeys) {
            const a = prev[k];
            const b = nextWaiting[k];
            if (!a || !b || a.status !== b.status || a.ownerNode !== b.ownerNode || a.ownerTitle !== b.ownerTitle || a.addon !== b.addon) {
              return nextWaiting;
            }
          }
          return prev;
        });
      }
      consecutivePollFailures = 0;
      authPollRejected = false;
      setRunningStatusHealthy(true);
      publish(data, catalog);
      armExpiry();
      if (fromHttp) channel?.postMessage({ payload: data, at: Date.now(), startedAt: snapshotStartedAt ?? Date.now(), catalog: sidebarBridgeStateRef.current.allSessions.filter(session => !session.submissionPending) });
      return true;
    };
    let consecutivePollFailures = 0;
    let authPollRejected = false;
    if (channel) channel.onmessage = event => {
      const broadcastMaxAge = document.visibilityState === "visible" ? VISIBLE_STATUS_FRESHNESS_MS : HIDDEN_STATUS_FRESHNESS_MS;
      if (event.data?.payload && Date.now() - event.data.at < broadcastMaxAge && accept(event.data.payload, false, event.data.catalog, event.data.startedAt ?? event.data.at)) {
        // A fresh sibling snapshot makes another background request unnecessary.
        if (document.visibilityState !== "visible") schedule();
      }
    };
    const schedule = () => {
      clearTimer();
      if (stopped) return;
      const baseDelay = document.visibilityState === "visible" ? RUNNING_SESSIONS_POLL_MS : BACKGROUND_STATUS_POLL_MS;
      const backoffStep = authPollRejected ? Math.max(1, consecutivePollFailures) : Math.max(0, consecutivePollFailures - 1);
      const delayMs = backoffStep > 0 ? Math.min(30000, baseDelay * (2 ** Math.min(backoffStep, 4))) : baseDelay;
      timer = setTimeout(() => void poll(), delayMs);
    };
    const poll = async () => {
      if (stopped) return;
      if (controller) { refreshQueued = true; return; }
      const current = new AbortController();
      controller = current;
      const runningUrl = `/api/agent/running?engine=${executionEngine}${connectionId && connectionId !== "legacy" ? `&connectionId=${encodeURIComponent(connectionId)}` : ""}`;
      // Codex status may include several sequential, independently bounded
      // bridge reads. Do not abort their shared catalog at the old 8s UI
      // freshness deadline; armExpiry still marks stale status unavailable.
      const timeoutMs = executionEngine === "codex" ? 30000 : 8000;
      const diagnostic = beginConnectionAttempt({ operation: "status_poll", url: runningUrl, engine: executionEngine, timeoutMs });
      const startedAt = performance.now();
      const pollStartedAt = Date.now();
      let answeredAt: number | null = null;
      let outcome: "ok" | "error" | "aborted" = "error";
      let responseStatus: number | undefined;
      let timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; current.abort(); }, timeoutMs);
      try {
        const res = await fetch(runningUrl, { cache: "no-store", signal: current.signal, headers: diagnostic.headers });
        responseStatus = res.status;
        if (!res.ok) {
          if (!res.bodyUsed && typeof res.body?.cancel === "function") void res.body.cancel().catch(() => {});
          if (res.status === 401 || res.status === 403) {
            authPollRejected = true;
            unavailable();
          }
          throw new Error(`Task status HTTP ${res.status}`);
        }
        const data = await res.json();
        answeredAt = Date.now();
        outcome = "ok";
        if (!Array.isArray(data.runningSessionIds) || data.runningSessionIds.some((id: unknown) => typeof id !== "string")) throw new SyntaxError("Invalid running status");
        if (stopped || controller !== current || current.signal.aborted) return;
        // A long request can finish after the freshness window has elapsed.
        // Its catalog may warm the next poll, but it cannot make stale task
        // facts authoritative again.
        if (executionEngine === "codex" && performance.now() - startedAt >= VISIBLE_STATUS_FRESHNESS_MS) {
          unavailable();
          diagnostic.fail(new Error("Status snapshot expired"), { status: responseStatus });
          return;
        }
        if (accept(data, true, undefined, pollStartedAt)) diagnostic.success();
        else diagnostic.fail(new SyntaxError("Status snapshot rejected"), { status: responseStatus });
        if ((catalogRetryNeededRef.current || data.sessionListVersion !== sessionListVersionRef.current) && !sessionListLoadingRef.current) {
          void loadSessions();
        }
      } catch (error) {
        const aborted = stopped || controller !== current || current.signal.reason === "tab-hidden";
        if (aborted && !timedOut) outcome = "aborted";
        if (!aborted) consecutivePollFailures += 1;
        diagnostic.fail(error, { status: responseStatus, timedOut, cancelled: aborted });
        // Keep the last verified snapshot until the freshness deadline: one
        // slow/aborted poll (server busy, network blip) must not blank every
        // session into unknown. The expiry timer still downgrades a sustained
        // outage to unavailable.
      } finally {
        noteRunningPoll(pollStartedAt, outcome, responseStatus ?? null, answeredAt);
        clearTimeout(timeout);
        if (controller === current) controller = null;
        if (refreshQueued && !stopped) { refreshQueued = false; clearTimer(); void poll(); }
        else schedule();
      }
    };
    let boundaryRevalidateTimer: ReturnType<typeof setTimeout> | null = null;
    const revalidateForeground = () => {
      if (stopped || document.visibilityState !== "visible") return;
      if (boundaryRevalidateTimer) clearTimeout(boundaryRevalidateTimer);
      boundaryRevalidateTimer = setTimeout(() => {
        boundaryRevalidateTimer = null;
        if (!stopped && document.visibilityState === "visible") {
          void loadSessions(false, true);
        }
      }, 50);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        consecutivePollFailures = 0;
        authPollRejected = false;
        clearTimer();
        armExpiry();
        void poll();
        if (catalogRetryNeededRef.current && !sessionListLoadingRef.current) {
          void loadSessions(false, false);
        }
        if (executionEngine === "codex") {
          revalidateForeground();
        }
      } else {
        clearTimer();
        if (boundaryRevalidateTimer) {
          clearTimeout(boundaryRevalidateTimer);
          boundaryRevalidateTimer = null;
        }
        controller?.abort("tab-hidden");
        schedule();
      }
    };
    const onPageShow = () => {
      if (document.visibilityState === "visible") {
        clearTimer();
        armExpiry();
        void poll();
        if (executionEngine === "codex") {
          revalidateForeground();
        }
      }
    };
    const win = window as unknown as Record<string, unknown>;
    win.__PI_WEB_REFRESH_PROJECT_STATUS__ = poll;
    window.dispatchEvent(new Event("pi-web-project-status-owner"));
    void poll();
    const onOnline = () => {
      clearTimer();
      armExpiry();
      void poll();
      if (catalogRetryNeededRef.current && !sessionListLoadingRef.current) {
        void loadSessions(false, false);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", onOnline);
    return () => {
      stopped = true;
      clearTimer();
      controller?.abort();
      if (expiryTimer) clearTimeout(expiryTimer);
      if (boundaryRevalidateTimer) clearTimeout(boundaryRevalidateTimer);
      channel?.close();
      if (win.__PI_WEB_REFRESH_PROJECT_STATUS__ === poll) {
        publish();
        delete win.__PI_WEB_REFRESH_PROJECT_STATUS__;
        delete win.__PI_WEB_PROJECT_STATUS_SNAPSHOT__;
        delete win.__PI_WEB_TAB_STATUS_CONTEXT__;
      }
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", onOnline);
    };
  }, [loadSessions, executionEngine, connectionId]);

  useSessionSidebarCatalogEffects({
    allSessions,
    serverSessions,
    runningSessionIds,
    unreadSessionIds,
    selectedSessionId,
    executionEngine,
    connectionId,
    runningStatusHealthy,
    explorerRefreshKey,
    previousExplorerRefreshKeyRef,
    previousRunningSessionIdsRef,
    previousSuppressedCompletionSessionIdsRef,
    currentSuppressedCompletionSessionIdsRef,
    completedReceiptIdsRef,
    sessionListLoadingRef,
    sidebarBridgeStateRef,
    optimisticReadGuardRef,
    setUnreadSessionIds,
    setExplorerKey,
    initialHomeDir: initialShellHomeDir,
    setHomeDir,
    loadSessions,
    onRunningSessionIdsChange,
    onSessionsChange,
    onBackgroundTaskDone,
  });

  const restoredRef = useRef(false);

  const {
    registeredCodexProjects,
    codexProjectsByKey,
    recentProjects,
    projectFor,
  } = useSessionSidebarProjects({
    isCodexEngine,
    isAcpEngine,
    localWorkspaceProjects,
    codexProjects,
    codexProjectCatalogStatus,
    allSessions,
    hiddenProjects,
    hiddenScope,
    selectedSessionId,
    selectedCwd,
    selectedCwdProp,
    setSelectedCwd,
    validatedProject,
    worktreeState,
    onCwdChange,
  });

  // Load worktrees for the current effective cwd
  const [wtRefreshKey, setWtRefreshKey] = useState(0);
  useLayoutEffect(() => {
    if (!selectedCwd || !webUserCaps.loaded || !webUserCaps.permissions.allowGit) {
      setWorktreeState(null);
      setMissingCwd(null);
      return;
    }
    let cancelled = false;
    fetch(`/api/worktrees?cwd=${encodeURIComponent(selectedCwd)}&engine=${executionEngine}${connectionId && connectionId !== "legacy" && connectionId !== "native" ? `&connectionId=${encodeURIComponent(connectionId)}` : ""}`)
      .then((r) => r.json())
      .then((d: { projectRoot?: string; projectKey?: string; codexWorkspaceKey?: string; isGit?: boolean; isTopLevel?: boolean; currentWorktreePath?: string | null; worktrees?: WorktreeEntry[]; error?: string }) => {
        if (cancelled) return;
        setMissingCwd(missingCwdFromBody(d) === selectedCwd ? selectedCwd : null);
        if (d.error || !d.projectRoot) {
          setWorktreeState(null);
          return;
        }
        setWorktreeState({
          forCwd: selectedCwd,
          projectRoot: d.projectRoot,
          projectKey: d.projectKey ?? d.projectRoot,
          codexWorkspaceKey: d.codexWorkspaceKey,
          isGit: d.isGit ?? false,
          isTopLevel: d.isTopLevel ?? false,
          currentWorktreePath: d.currentWorktreePath ?? null,
          worktrees: d.worktrees ?? [],
        });
      })
      .catch(() => {
        if (!cancelled) {
          setWorktreeState(null);
        }
      });
    return () => { cancelled = true; };
  }, [executionEngine, connectionId, selectedCwd, wtRefreshKey, refreshKey, webUserCaps.loaded, webUserCaps.permissions.allowGit]);

  // Auto-select cwd and restore session from URL on first load
  useEffect(() => {
    if ((allSessions.length === 0 && !(isCodexEngine && registeredCodexProjects.length > 0) && !(isAcpEngine && recentProjects.length > 0)) || skipInitialProjectSelection) return;

    // The directory can already be visible from the server snapshot. URL
    // session restoration must still run once after hydration.
    if (initialSessionId && !restoredRef.current) {
      const target = allSessions.find((s) => s.id === initialSessionId);
      if (target) {
        restoredRef.current = true;
        setInitialRestoreError(null);
        selectedCatalogCandidateRef.current = target;
        setSelectedCwd(target.cwd);
        onSelectSession(target, true);
        return;
      }
      // The first catalogue can be partial. Keep the explicit identity alive
      // until its engine-specific metadata lookup confirms the session.
      return;
    }
    if (selectedCwd === null) {
      if (!hiddenProjects) return;
      if (recentProjects.length > 0) setSelectedCwd(recentProjects[0].root);
    }
  }, [allSessions, selectedCwd, initialSessionId, skipInitialProjectSelection, executionEngine, isCodexEngine, isAcpEngine, registeredCodexProjects, onSelectSession, onInitialRestoreDone, hiddenProjects, hiddenScope, recentProjects]);

  const restoreExplicitSessionByLookup = useCallback(async (
    targetSessionId: string,
    signal: AbortSignal,
    stillOwnsRestore: () => boolean,
  ) => {
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(targetSessionId)}?lookup=1&restore=1`, {
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (response.status === 410) {
        if (!stillOwnsRestore()) return;
        restoredRef.current = true;
        setInitialRestoreError(null);
        onSessionDeleted?.(targetSessionId);
        onInitialRestoreDone?.();
        return;
      }
      if (!response.ok) throw new Error(response.status === 404 ? "会话不存在或已归档，请检查会话链接。" : "会话恢复失败，请刷新后重试。");
      const data = await response.json() as { info?: SessionInfo };
      if (!data.info || data.info.id !== targetSessionId || typeof data.info.cwd !== "string" || !data.info.cwd) {
        throw new Error("会话信息不完整，请刷新后重试。");
      }
      if (!stillOwnsRestore()) return;
      restoredRef.current = true;
      setInitialRestoreError(null);
      const info = data.info;
      selectedCatalogCandidateRef.current = info;
      setAllSessions((current) => current.some((session) => session.id === info.id) ? current : [info, ...current]);
      setSelectedCwd(info.cwd);
      onSelectSession(info, true);
    } catch (error) {
      if (!stillOwnsRestore()) return;
      // A failed read is not restoration. Keep the explicit source and URL
      // owned by this request; a later catalogue result or refresh can recover.
      const message = error instanceof Error && ["会话不存在或已归档，请检查会话链接。", "会话信息不完整，请刷新后重试。"].includes(error.message)
        ? error.message : "会话恢复失败，请刷新后重试。";
      setInitialRestoreError(message);
    }
  }, [onInitialRestoreDone, onSelectSession, onSessionDeleted]);

  // Restore an explicit Pi URL or per-tab session when the first catalogue is
  // incomplete. A missing row is not evidence that the session is gone.
  useEffect(() => {
    if (skipInitialProjectSelection || executionEngine !== "pi" || !initialSessionId || initialSessionId.startsWith("codex:") || initialSessionId.startsWith("acp:") || restoredRef.current || selectedSessionId) return;
    const controller = new AbortController();
    const initialSearch = window.location.search;
    const stillOwnsRestore = () => !controller.signal.aborted && !restoredRef.current && !selectedSessionId
      && window.location.search === initialSearch;
    void restoreExplicitSessionByLookup(initialSessionId, controller.signal, stillOwnsRestore);
    return () => controller.abort();
  }, [executionEngine, initialSessionId, restoreExplicitSessionByLookup, selectedSessionId, skipInitialProjectSelection]);

  // Restore an explicit Codex or ACP link without waiting for the full catalogue.
  // The server validates both the immutable source and the returned metadata.
  useEffect(() => {
    const matchesCodex = executionEngine === "codex" && initialSessionId?.startsWith("codex:");
    const matchesAcp = executionEngine === "acp" && initialSessionId?.startsWith("acp:");
    if (skipInitialProjectSelection || (!matchesCodex && !matchesAcp) || !initialSessionId || restoredRef.current || selectedSessionId) return;
    const controller = new AbortController();
    const stillOwnsRestore = () => !controller.signal.aborted && !restoredRef.current
      && new URLSearchParams(window.location.search).get("session") === initialSessionId;
    void restoreExplicitSessionByLookup(initialSessionId, controller.signal, stillOwnsRestore);
    return () => controller.abort();
  }, [executionEngine, initialSessionId, restoreExplicitSessionByLookup, selectedSessionId, skipInitialProjectSelection]);

  // Prefer an exact UI selection while a refetch is in flight. Once the
  // response catches up, the server-resolved path handles Windows case and
  // separator differences without teaching the browser OS path semantics.
  const currentWorktree = worktreeState
    ? worktreeState.worktrees.find((worktree) => worktree.path === selectedCwd)
      ?? (worktreeState.forCwd === selectedCwd && worktreeState.currentWorktreePath
        ? worktreeState.worktrees.find((worktree) => worktree.path === worktreeState.currentWorktreePath)
        : undefined)
      ?? worktreeState.worktrees.find((worktree) => worktree.isMain)
    : undefined;
  const currentWorktreePath = currentWorktree?.path ?? null;

  const commitCustomPath = useCallback(async (candidate?: string) => {
    const path = (candidate ?? customPathValue).trim();
    if (!path || customPathValidating) return;

    setCustomPathValidating(true);
    setCustomPathError(null);
    try {
      const res = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: path, engine: executionEngine, ...(connectionId && connectionId !== "legacy" && connectionId !== "native" ? { connectionId } : {}) }),
      });
      const data = await res.json().catch(() => ({})) as {
        cwd?: string;
        projectRoot?: string;
        projectKey?: string;
        codexWorkspaceKey?: string;
        error?: string;
      };
      if (!res.ok || data.error || !data.cwd || !data.projectRoot || !data.projectKey) {
        setCustomPathError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      setValidatedProject({
        cwd: data.cwd,
        root: data.projectRoot,
        key: data.projectKey,
        ...(data.codexWorkspaceKey ? { codexWorkspaceKey: data.codexWorkspaceKey } : {}),
      });
      saveLastCustomCwd(data.cwd, executionEngine);
      setCustomPathValue(data.cwd);
      setSelectedCwd(data.cwd);
      setCustomPathOpen(false);
      setDropdownOpen(false);
      onFocusComposer?.();
    } catch (e) {
      setCustomPathError(e instanceof Error ? e.message : String(e));
    } finally {
      setCustomPathValidating(false);
    }
  }, [customPathValue, customPathValidating, executionEngine, connectionId, onFocusComposer]);

  useEffect(() => {
    if (!dropdownOpen) return;
    void import("./DirectoryPicker").catch(() => {});
    void prefetchDirectoryBrowse(customPathValue || selectedCwd || undefined, executionEngine, connectionId);
  }, [dropdownOpen, customPathValue, selectedCwd, executionEngine, connectionId]);

  useEffect(() => {
    if (!openMenuSessionId) return;
    void import("./SessionHandoffModal").catch(() => {});
    void import("./NativeSessionTagsPopover").catch(() => {});
    void import("./SharedSessionView").catch(() => {});
    void prefetchSessionHandoffPreview(openMenuSessionId);
  }, [openMenuSessionId]);

  const handleCustomPathClick = useCallback(() => {
    setCustomPathOpen(true);
    setCustomPathError(null);
    setDropdownOpen(false);
  }, []);
  const {
    handleDefaultCwd,
    handleCreateWorktree,
    handleRemoveWorktree,
  } = useSessionSidebarWorktreeActions({
    executionEngine,
    connectionId,
    isCodexEngine,
    worktreeState,
    setWorktreeState,
    currentWorktreePath,
    wtNewBranch,
    setWtNewBranch,
    setWtNewOpen,
    wtBusy,
    setWtBusy,
    setWtError,
    setWtConfirmRemove,
    setWtDropdownOpen,
    setWtRefreshKey,
    setSelectedCwd,
    setCustomPathOpen,
    setCustomPathError,
    setDropdownOpen,
    setProjectFilter,
    setWtFilter,
    dropdownRef,
    wtDropdownRef,
  });

  // Clicking a session moves the effective cwd to that session's worktree.
  // Done on the click path (not via the selectedCwd prop sync) so it also
  // works when the prop value won't change — e.g. re-clicking the already
  // open session after manually switching worktrees.
  const selectedProject = useMemo(() => projectFor(selectedCwd), [projectFor, selectedCwd]);
  const newSessionCwd = newSessionCwdOf(selectedCwd, missingCwd, selectedProject?.root);
  const handleImmediateSelectRead = useCallback((session: SessionInfo) => {
    const ids = new Set<string>([session.id]);
    const family = sidebarBridgeStateRef.current.sessionFamilies.find((item) => item.root.id === session.id);
    if (family) {
      for (const sub of family.subagents) ids.add(sub.id);
    }
    // Cross-project Recents rows may not belong to the active project's sessionFamilies;
    // scan all loaded sessions for subagents linked to this parent session too.
    for (const candidate of sidebarBridgeStateRef.current.allSessions) {
      if (
        (candidate.relation?.kind === "subagent" || candidate.relation?.kind === "swarm_worker")
        && candidate.relation.parentSessionId === session.id
      ) {
        ids.add(candidate.id);
      }
    }
    markSessionsRead([...ids], true);
  }, [markSessionsRead]);

  const {
    handleSelectSessionFromList,
    handlePrefetchSession,
    handleUnavailableSearchSession,
    handleNewSession,
  } = useSessionSidebarNavigation({
    isCodexEngine,
    executionEngine,
    newSessionCwd,
    selectedCwdProp,
    recentProjects,
    homeDir,
    restoredRef,
    selectedGenerationRef,
    selectedCatalogCandidateRef,
    selectedSessionIdRef,
    setInitialRestoreError,
    setAllSessions,
    setSelectedCwd,
    loadSessions,
    onImmediateMarkRead: handleImmediateSelectRead,
    onSelectSession,
    onNewSession,
    onFocusComposer,
  });



  const hiddenInScope = useMemo(() => (hiddenProjects ?? []).filter(project => project.engine === hiddenScope.engine && project.connectionId === hiddenScope.connectionId), [hiddenProjects, hiddenScope]);
  const lastEmittedProjectsSigRef = useRef("");
  useEffect(() => {
    if (!onProjectsChange) return;
    const mapped = recentProjects.map((project) => ({
      cwd: project.root,
      label: project.name && project.name !== (project.root.split(/[\\/]/).filter(Boolean).pop() || project.root)
        ? `${project.name} (${project.root})`
        : project.root,
      projectRoot: project.root,
      projectKey: project.key ?? null,
    }));
    const sig = mapped.map((p) => `${p.cwd}|${p.label}|${p.projectKey ?? ""}`).join("\n");
    if (sig === lastEmittedProjectsSigRef.current) return;
    lastEmittedProjectsSigRef.current = sig;
    onProjectsChange(mapped);
  }, [recentProjects, onProjectsChange]);

  const showProjectFilter = recentProjects.length > 8;
  const visibleProjects = useMemo(() => {
    const query = projectFilter.trim().toLowerCase();
    return query
      ? recentProjects.filter((project) => project.root.toLowerCase().includes(query) || project.name?.toLowerCase().includes(query))
      : recentProjects;
  }, [projectFilter, recentProjects]);
  codexTabSelectionRef.current = { cwd: selectedCwd, key: isCodexEngine ? selectedProject?.key ?? null : null };
  piTabSelectionRef.current = {
    cwd: selectedCwd,
    projectRoot: !isCodexEngine ? selectedProject?.root ?? null : null,
    key: !isCodexEngine ? selectedProject?.key ?? null : null,
  };
  useEffect(() => {
    const win = window as unknown as { __PI_WEB_TAB_STATUS_CONTEXT__?: Record<string, unknown> };
    const previous = win.__PI_WEB_TAB_STATUS_CONTEXT__;
    if (isCodexEngine) {
      if (!previous || previous.engine !== "codex") return;
      // Reuse the sidebar's registered-project identity for the favicon. A
      // worktree cwd and its registered project can have different paths.
      const detail = { ...previous, codexSelection: { cwd: selectedCwd, key: selectedProject?.key ?? null } };
      win.__PI_WEB_TAB_STATUS_CONTEXT__ = detail;
      window.dispatchEvent(new CustomEvent("pi-web-project-status", { detail }));
      return;
    }
    if (!previous || previous.engine !== executionEngine) return;
    const detail = {
      ...previous,
      piSelection: {
        cwd: selectedCwd,
        projectRoot: selectedProject?.root ?? null,
        key: selectedProject?.key ?? null,
      },
    };
    win.__PI_WEB_TAB_STATUS_CONTEXT__ = detail;
    window.dispatchEvent(new CustomEvent("pi-web-project-status", { detail }));
  }, [isCodexEngine, executionEngine, selectedCwd, selectedProject?.root, selectedProject?.key]);

  // Per-project activity counts (running / unread) for the workspace selector.
  // Uses the same stable server key as the project list and filtering.
  const projectActivity = useMemo(
    () => getProjectActivity(allSessions, runningSessionIds, unreadSessionIds, isCodexEngine
      ? { engine: "codex", allowedProjectKeys: new Set(codexProjectsByKey.keys()) }
      : { engine: "pi" }),
    [allSessions, runningSessionIds, unreadSessionIds, isCodexEngine, codexProjectsByKey],
  );

  // Any activity in a project other than the one currently selected — shown as
  // a dot on the (collapsed) selector button so it is visible without opening
  // the dropdown.
  const hasOtherWorkspaceActivity = useMemo(
    () => [...projectActivity.entries()].some(
      ([key, { running, unread }]) => key !== selectedProject?.key && (running > 0 || unread > 0),
    ),
    [projectActivity, selectedProject],
  );

  // Older Codex decoration state may still be indexed by cwd-derived keys.
  // Use exact bridge-key native activity for Codex; keep Pi's existing owner.
  const currentProjectStatus = isCodexEngine ? null : getEnhancementProjectActivity(selectedProject?.key ?? null);
  const otherProjectStatus = isCodexEngine ? null : getEnhancementProjectActivity(selectedProject?.key ?? null, true);
  const currentNativeActivity = selectedProject ? projectActivity.get(selectedProject.key) : undefined;
  const hasCurrentWorkspaceActivity = Boolean(currentNativeActivity && (currentNativeActivity.running > 0 || currentNativeActivity.unread > 0));
  const selectorStatus = currentProjectStatus?.status ? currentProjectStatus : otherProjectStatus?.status ? otherProjectStatus : currentProjectStatus;
  const selectorStatusLabel = currentProjectStatus
    ? `当前工作区：${currentProjectStatus.label || "无运行或待回复任务"}；其他工作区：${otherProjectStatus?.label || "无运行或待回复任务"}`
    : t("sidebar.newActivity");

  const showWorktreeSwitcher = Boolean(
    !isCodexEngine
    && worktreeState?.isGit
    && worktreeState.isTopLevel
    && selectedCwd
    && selectedProject?.key === worktreeState.projectKey
  );
  useEffect(() => {
    setListMode(loadListMode());
    setRecentCollapsed(new Set(loadRecentCollapsed()));
  }, []);

  useEffect(() => {
    if (isCodexEngine) setWtDropdownOpen(false);
  }, [isCodexEngine]);

  const initialDecorations = verifiedDecorations;
  const {
    listScrollRef,
    sessionPaneRef,
    explorerSectionRef,
    sessionPaneResizer,
    handleListScroll,
    filteredSessions,
    recentDateGroups,
    sessionFamilies,
    sectionLayout,
    itemTops,
    virtualIndices,
    orderedBatchSessionIds,
    handleBatchSelect,
    handleCodexUnreadSync,
  } = useSessionSidebarListLayout({
    allSessions,
    recentProjects,
    selectedProject,
    selectedCwd,
    isCodexEngine,
    codexProjectCatalogStatus,
    selectedSessionId,
    listMode,
    runningSessionIds,
    runStartsRef,
    workgroups,
    collapsedWorkgroups,
    verifiedDecorations,
    initialDecorations,
    initialPinArchive,
    initialRenderTime,
    decorationRevision: effectiveDecorationRevision,
    openMenuSessionId,
    focusedSessionId,
    executionEngine,
    connectionId,
    sessionSearchActive,
    explorerVisible,
    explorerOpen,
    selectedCwdProp,
    setAllSessions,
    setUnreadSessionIds,
    sidebarBridgeStateRef,
    optimisticReadGuardRef,
    retainedBatchMenuSessionId,
    setOpenMenuSessionId,
    setOpenMenuAnchor,
  });

  useSessionBatchTouch(listScrollRef, batch, executionEngine + ":" + (connectionId || "") + ":" + (selectedCwd || ""));
  useScrollbarVisibility(listScrollRef);
  useEffect(() => {
    const scrollEl = listScrollRef.current;
    const pickerEl = dropdownRef.current;
    if (!scrollEl || !pickerEl) return;
    const syncSidebarScrollbarWidth = () => {
      const width = Math.max(0, scrollEl.offsetWidth - scrollEl.clientWidth);
      pickerEl.style.setProperty("--pi-sidebar-scrollbar-width", `${width}px`);
    };
    syncSidebarScrollbarWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncSidebarScrollbarWidth);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [listScrollRef]);
  useScrollbarVisibility(explorerScrollRef, explorerVisible && explorerOpen && Boolean(selectedCwdProp || selectedCwd));

  useEffect(() => {
    if (!batch.active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (batch.busy || retainedBatchMenuSessionId !== null || openMenuSessionId) return;
      const target = event.target as HTMLElement | null;
      if (target?.matches?.("input, textarea, select, [contenteditable='true']")) return;
      if (document.querySelector('[role="dialog"], [role="menu"], [data-pi-native-session-menu="true"]')) return;
      event.preventDefault();
      setBatchModeError(null);
      try { sessionMenuCall("SET_SESSION_BATCH_MODE", false); }
      catch (error) { setBatchModeError(error instanceof Error ? error.message : "无法退出多选"); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [batch.active, batch.busy, retainedBatchMenuSessionId, openMenuSessionId]);

  useEffect(() => {
    const shortcutsHost = sessionPaneResizer.panelRef.current?.nextElementSibling as HTMLElement | null;
    if (!shortcutsHost) return;
    shortcutsHost.setAttribute("data-pi-enh-shortcuts-host", "true");
    return registerOpenSettingsHandler(
      createSidebarShortcutsFallbackHandler(shortcutsHost),
      { fallback: true },
    );
  }, [sessionPaneResizer.panelRef]);

  return (
    <InsertSessionReferenceContext.Provider value={onInsertSessionReference ?? null}>
    <div
      ref={sessionPaneResizer.panelRef}
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        overflow: "hidden",
        "--sidebar-session-pane-height": `${sessionPaneResizer.width}px`,
      } as CSSProperties}
    >
      {customPathOpen && (
        <DirectoryPicker
          executionEngine={executionEngine}
          connectionId={connectionId}
          initialPath={customPathValue}
          busy={customPathValidating}
          error={customPathError}
          onCancel={() => {
            setCustomPathOpen(false);
            setCustomPathError(null);
          }}
          onSelect={(path) => void commitCustomPath(path)}
        />
      )}
      {/* Header */}
      <div
        className="pi-native-sidebar-header"
        style={{
          borderBottom: "none",
          flexShrink: 0,
        }}
      >
        <div className="pi-native-sidebar-header-toolbar">
          <ExecutionEngineSwitcher engine={executionEngine} connected={runningStatusHealthy} codexEnabled={codexEnabled} acpEnabled={acpEnabled} initialServerVersion={bootstrap?.shellBoot?.runtimeVersion ?? null} onChange={onExecutionEngineChange} onAfterSelect={onFocusComposer} actions={
          <div className="pi-native-sidebar-header-actions">
            <SidebarNewSessionButton newSessionCwd={newSessionCwd} onClick={handleNewSession} />
            <SidebarSearchToggleButton
              open={sessionSearchOpen}
              shortcutEnabled={sessionSearchShortcutEnabled}
              onToggle={() => {
                setSessionSearchOpen((open) => !open);
                setWtDropdownOpen(false);
              }}
            />
            <SidebarListModeToggleButton listMode={listMode} onChangeMode={setListMode} />
            {onCloseSidebar && (
              <button
                type="button"
                onClick={onCloseSidebar}
                className="ow-sidebar-action-btn"
                data-sidebar-mobile-close="true"
                title={t("sidebar.hide")}
                aria-label={t("sidebar.hide")}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <line x1="9" y1="3" x2="9" y2="21" />
                  <polyline points="15 15 12 12 15 9" />
                </svg>
              </button>
            )}
          </div>} />
        </div>
        {batchModeError && <div role="alert" style={{ padding: "5px 10px", color: "#f87171", fontSize: 11, overflowWrap: "anywhere" }}>{batchModeError}</div>}

        {/* CWD picker */}
        <div ref={dropdownRef} className="pi-native-workspace-picker" data-pi-native-workspace-picker="true" data-pi-workspace-hover={workspaceHoverEnabled ? "true" : undefined}>
          <button data-pi-native-project-status="true" data-pi-enh-current-project={selectedProject?.key || ""}
            onClick={() => setDropdownOpen((v) => !v)}
            title={selectedProject?.root ?? selectedCwd ?? ""}
            data-current-cwd={selectedCwd ?? selectedCwdProp ?? ""}
            aria-expanded={dropdownOpen}
            className="ow-cwd-trigger"
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              gap: 7,
              minWidth: 0,
              padding: "7px 10px",
              background: selectedCwd ? "var(--ow-card-bg, var(--bg-hover))" : "var(--ow-hover, var(--bg-hover))",
              border: "1px solid var(--ow-border, var(--border))",
              borderRadius: 10,
              cursor: "pointer",
              fontSize: 12.5,
              color: "var(--text)",
              textAlign: "left",
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: "var(--text-muted)" }} aria-hidden="true">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
            </svg>
            {selectedCwd ? (
              <PathLabel
                text={selectedProject?.name ?? displayCwd(selectedProject?.root ?? selectedCwd, homeDir)}
                style={{
                  flex: 1,
                  fontFamily: "var(--font-sans)",
                  fontSize: 12.5,
                  fontWeight: 500,
                  color: "var(--text)",
                }}
              />
            ) : (
              <span
                style={{
                  flex: 1,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontFamily: "var(--font-sans)",
                  fontSize: 12.5,
                  fontWeight: 450,
                  color: "var(--text-dim)",
                }}
              >
                 {initialSessionId && !restoredRef.current ? "" : t("sidebar.selectProject")}
              </span>
            )}
            {selectorStatus?.status ? (
              <ProjectStatusDot activity={selectorStatus} label={selectorStatusLabel} />
            ) : !currentProjectStatus && (hasOtherWorkspaceActivity || (isCodexEngine && hasCurrentWorkspaceActivity)) ? (
              <span data-pi-native-project-status-dot="activity" title={t("sidebar.newActivity")} aria-label={t("sidebar.newActivity")}
                style={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, marginLeft: 4, background: "var(--accent)" }} />
            ) : null}
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, color: "var(--text-dim)", transform: dropdownOpen ? "rotate(180deg)" : "none", transition: "transform 160ms ease" }}>
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>

          <SessionSidebarProjectDropdown
            dropdownOpen={dropdownOpen}
            showProjectFilter={showProjectFilter}
            projectFilter={projectFilter}
            setProjectFilter={setProjectFilter}
            setDropdownOpen={setDropdownOpen}
            isCodexEngine={isCodexEngine}
            codexProjectCatalogStatus={codexProjectCatalogStatus}
            recentProjects={recentProjects}
            visibleProjects={visibleProjects}
            selectedProject={selectedProject}
            homeDir={homeDir}
            setSelectedCwd={setSelectedCwd}
            setCustomPathOpen={setCustomPathOpen}
            setCustomPathError={setCustomPathError}
            projectActivity={projectActivity}
            hiddenProjectsError={hiddenProjectsError}
            refreshHiddenProjects={refreshHiddenProjects}
            hiddenBusy={hiddenBusy}
            hiddenScope={hiddenScope}
            changeProjectVisibility={changeProjectVisibility}
            hiddenInScope={hiddenInScope}
            showHiddenProjects={showHiddenProjects}
            setShowHiddenProjects={setShowHiddenProjects}
            codexProjectsByKey={codexProjectsByKey}
            customPathOpen={customPathOpen}
            handleDefaultCwd={handleDefaultCwd}
            handleCustomPathClick={handleCustomPathClick}
            onFocusComposer={onFocusComposer}
          />
        </div>

        {sessionSearchOpen && (
          <input
            id="session-search-input"
            ref={sessionSearchInputRef}
            type="search"
            autoFocus
            value={sessionSearchQuery}
            maxLength={200}
            aria-label={t("sidebar.searchSessions")}
            placeholder={t("sidebar.searchSessions")}
            onChange={(event) => setSessionSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                if (sessionSearchQuery) {
                  setSessionSearchQuery("");
                } else {
                  setSessionSearchOpen(false);
                }
              }
            }}
            className="mt-[6px] block min-h-[29px] w-full min-w-0 rounded-[7px] border border-border bg-bg px-[10px] text-xs text-text focus:border-text focus:outline-none"
          />
        )}

        <div data-pi-native-tag-filter-host="true">
          {(sessionSearchOpen || hasActiveSearchTagFilter) && <SessionSearchTagFilter open={sessionSearchOpen} />}
        </div>

        {batch.active && (
          <div className="ow-batch-toolbar" data-pi-native-batch-bar="true" role="region" aria-label="会话多选操作栏">
            <span className="ow-batch-toolbar-count" title="按住 Shift 点击可连续多选，右键执行批量操作">
              已选 {batch.ids.length} 项
            </span>
            <div className="ow-batch-toolbar-actions">
              <button
                type="button"
                className="ow-batch-bar-btn"
                disabled={batch.busy || orderedBatchSessionIds.length === 0}
                onClick={() => {
                  setBatchModeError(null);
                  const allSelected = orderedBatchSessionIds.length > 0 && batch.ids.length >= orderedBatchSessionIds.length;
                  try { sessionMenuCall("TOGGLE_SELECT_ALL_BATCH", !allSelected); }
                  catch (error) { setBatchModeError(error instanceof Error ? error.message : "批量选择状态不可用"); }
                }}
              >
                {orderedBatchSessionIds.length > 0 && batch.ids.length >= orderedBatchSessionIds.length ? "取消全选" : "全选"}
              </button>
              <button
                type="button"
                className="ow-batch-bar-btn is-exit"
                disabled={retainedBatchMenuSessionId !== null}
                aria-label="退出多选"
                title="退出多选 (Esc)"
                onClick={() => {
                  setBatchModeError(null);
                  try { sessionMenuCall("SET_SESSION_BATCH_MODE", false); }
                  catch (error) { setBatchModeError(error instanceof Error ? error.message : "无法退出多选"); }
                }}
              >
                退出
              </button>
            </div>
          </div>
        )}

        {/* Worktree switcher — shown only for git projects at a checkout top
            level (repo subdirs keep their own project identity, so switching
            from them would jump projects). Rendered whenever the selected cwd
            belongs to the loaded project (not just when forCwd matches), so
            switching between worktrees of one project keeps the row mounted
            instead of flickering while data refetches: all worktrees of a
            project share the same list anyway. */}
        <SessionSidebarWorktreeSwitcher
          sessionSearchOpen={sessionSearchOpen}
          showWorktreeSwitcher={showWorktreeSwitcher}
          worktreeState={worktreeState}
          wtDropdownRef={wtDropdownRef}
          wtDropdownOpen={wtDropdownOpen}
          setWtDropdownOpen={setWtDropdownOpen}
          currentWorktree={currentWorktree ?? null}
          currentWorktreePath={currentWorktreePath}
          homeDir={homeDir}
          wtFilter={wtFilter}
          setWtFilter={setWtFilter}
          wtConfirmRemove={wtConfirmRemove}
          setWtConfirmRemove={setWtConfirmRemove}
          wtBusy={wtBusy}
          handleRemoveWorktree={handleRemoveWorktree}
          setSelectedCwd={setSelectedCwd}
          setWtError={setWtError}
          isCodexEngine={isCodexEngine}
          wtNewOpen={wtNewOpen}
          setWtNewOpen={setWtNewOpen}
          wtNewInputRef={wtNewInputRef}
          wtNewBranch={wtNewBranch}
          setWtNewBranch={setWtNewBranch}
          handleCreateWorktree={handleCreateWorktree}
          wtError={wtError}
          onFocusComposer={onFocusComposer}
        />
      </div>

      <SessionSidebarSessionList
        sessionPaneRef={sessionPaneRef}
        listScrollRef={listScrollRef}
        explorerVisible={explorerVisible}
        explorerOpen={explorerOpen}
        selectedCwdProp={selectedCwdProp}
        selectedCwd={selectedCwd}
        error={error}
        allSessions={allSessions}
        initialRestoreError={initialRestoreError}
        initialSessionId={initialSessionId}
        executionEngine={executionEngine}
        connectionId={connectionId}
        selectedProject={selectedProject}
        pinActionError={pinActionError}
        setPinActionError={setPinActionError}
        handleListScroll={handleListScroll}
        loading={loading}
        listMode={listMode}
        recentDateGroups={recentDateGroups}
        sessionFamilies={sessionFamilies}
        recentCollapsed={recentCollapsed}
        setRecentCollapsed={setRecentCollapsed}
        collapsedWorkgroups={collapsedWorkgroups}
        setCollapsedWorkgroups={setCollapsedWorkgroups}
        selectedSessionId={selectedSessionId}
        runningSessionIds={runningSessionIds}
        waitingSessions={waitingSessions}
        unreadSessionIds={unreadSessionIds}
        itemTops={itemTops}
        sectionLayout={sectionLayout}
        virtualIndices={virtualIndices}
        sessionSearchOpen={sessionSearchOpen}
        sessionSearchQuery={sessionSearchQuery}
        setFocusedSessionId={setFocusedSessionId}
        handleSelectSessionFromList={handleSelectSessionFromList}
        handlePrefetchSession={handlePrefetchSession}
        handleUnavailableSearchSession={handleUnavailableSearchSession}
        sessionPaneResizerIsResizing={sessionPaneResizer.isResizing}
        sessionPaneSeparatorProps={sessionPaneResizer.separatorProps as unknown as Record<string, unknown>}
        renderSessionItem={({ key, ...itemProps }) => (
            <SessionItem
            key={key}
            {...itemProps}
            initialRenderTime={initialRenderTime}
            initialDecorations={initialDecorations}
            executionEngine={executionEngine}
            compactSessionItems={compactSessionItems}
            nativePinStateById={nativePinStateById}
            archiveMetaById={archiveMetaById}
            onPrefetchCancel={cancelHoverPrefetch}
            onRenamed={loadSessions}
            onTogglePin={toggleNativeSessionPin}
            onBatchSelect={handleBatchSelect}
            onCodexUnreadSync={handleCodexUnreadSync}
            isPinBusy={inFlightPinSessionIds.has(itemProps.session.id)}
            openMenuSessionId={openMenuSessionId}
            onMenuSessionChange={updateOpenMenuSession}
            onDiscardPendingSession={onDiscardPendingSession}
          />
        )}
      />

      <SessionSidebarExplorerSection
        explorerVisible={explorerVisible}
        selectedCwdProp={selectedCwdProp}
        selectedCwd={selectedCwd}
        explorerSectionRef={explorerSectionRef}
        explorerOpen={explorerOpen}
        setExplorerOpen={setExplorerOpen}
        openInFileManager={openInFileManager}
        fileManagerUnavailable={fileManagerUnavailable}
        isCodexEngine={isCodexEngine}
        fileManager={fileManager}
        fileManagerLabel={fileManagerLabel}
        fileManagerRevealLabel={fileManagerRevealLabel}
        onOpenTerminal={onOpenTerminal}
        changesCount={changesCount}
        changesCollapsed={changesCollapsed}
        setChangesCollapsed={setChangesCollapsed}
        fileSearchOpen={fileSearchOpen}
        setFileSearchOpen={setFileSearchOpen}
        fileExplorerRef={fileExplorerRef}
        explorerUploadBusy={explorerUploadBusy}
        onExplorerRefresh={onExplorerRefresh}
        setExplorerKey={setExplorerKey}
        setExplorerRefreshDone={setExplorerRefreshDone}
        explorerRefreshTimerRef={explorerRefreshTimerRef}
        explorerRefreshDone={explorerRefreshDone}
        fileManagerErrorMessage={fileManagerErrorMessage}
        setFileManagerError={setFileManagerError}
        explorerScrollRef={explorerScrollRef}
        selectedSessionId={selectedSessionId}
        executionEngine={executionEngine}
        connectionId={connectionId}
        onOpenFile={onOpenFile}
        onFileEntryMoved={onFileEntryMoved}
        onFileEntryDeleted={onFileEntryDeleted}
        revealInFileManager={revealInFileManager}
        explorerKey={explorerKey}
        onAtMention={onAtMention}
        onAtMentions={onAtMentions}
        setExplorerUploadBusy={setExplorerUploadBusy}
        setChangesCount={setChangesCount}
      />
      <NativeQuoteAnnotations sessionId={selectedSessionId} />
      <NativeSessionTagsPopover />
      {openMenuAnchor && openMenuSessionId === openMenuAnchor.sessionId && (
        <SessionRowMenu
          key={openMenuAnchor.sessionId}
          id={openMenuAnchor.sessionId}
          title={openMenuAnchor.title}
          x={openMenuAnchor.x}
          y={openMenuAnchor.y}
          openingPointerId={openMenuAnchor.openingPointerId}
          executionEngine={openMenuAnchor.executionEngine}
          pinned={openMenuAnchor.pinned}
          unread={unreadSessionIds.has(openMenuAnchor.sessionId)}
          nativePinStateById={nativePinStateById}
          archiveMetaById={archiveMetaById}
          onClose={() => closeBatchMenu(openMenuAnchor.sessionId)}
          onRename={() => {
            if (openMenuAnchor.executionEngine !== "codex") {
              const row = document.querySelector<HTMLElement>(`[data-pi-enh-session-id="${CSS.escape(openMenuAnchor.sessionId)}"]`);
              row?.dispatchEvent(new CustomEvent(SESSION_ROW_RENAME_EVENT, { cancelable: true }));
            }
          }}
          onRefresh={() => void loadSessions(false, true)}
          onTogglePin={toggleNativeSessionPin}
          onInsertIntoChat={onInsertSessionReference && openMenuAnchor.executionEngine !== "codex"
            ? (() => {
                const target = allSessions.find((session) => session.id === openMenuAnchor.sessionId);
                if (target && !target.transient) onInsertSessionReference(target);
              })
            : undefined}
          onHandoff={openMenuAnchor.executionEngine === "pi" && !openMenuAnchor.sessionId.startsWith("acp:")
            ? () => setHandoffModalState({ sessionId: openMenuAnchor.sessionId, title: openMenuAnchor.title })
            : undefined}
          onShare={openMenuAnchor.executionEngine !== "codex"
            ? () => setShareModalState({ sessionId: openMenuAnchor.sessionId, title: openMenuAnchor.title })
            : undefined}
          onArchiveStarted={retainBatchMenuOwner}
          onCodexUnreadSync={handleCodexUnreadSync}
        />
      )}
      {handoffModalState && (
        <SessionHandoffModal
          open
          sessionId={handoffModalState.sessionId}
          sessionTitle={handoffModalState.title}
          initialFocus={handoffModalState.initialFocus}
          onClose={() => setHandoffModalState(null)}
          onCreated={(result) => {
            setDraft(result.sessionId, { value: result.handoffPrompt, images: [] });
            setHandoffModalState(null);
            const nowIso = new Date().toISOString();
            const createdSession: SessionInfo = {
              path: "",
              id: result.sessionId,
              cwd: result.cwd,
              name: result.title,
              created: nowIso,
              modified: nowIso,
              messageCount: 0,
              firstMessage: "(no messages)",
              transient: false,
            };
            void loadSessions(false, true);
            onSelectSession(createdSession);
          }}
        />
      )}
      {shareModalState && (
        <SessionShareModal
          open
          sessionId={shareModalState.sessionId}
          sessionTitle={shareModalState.title}
          onClose={() => setShareModalState(null)}
        />
      )}
      <OdooAddonPopoverPortal />
    </div>
    </InsertSessionReferenceContext.Provider>
  );
});

function displayedErrorRunId(sessionId: string, status: ReturnType<typeof getSessionStatus>): string | null {
  if (status?.status !== "interrupted" || status.unseenError !== true || !("id" in status) || status.id !== sessionId
      || !("runId" in status) || typeof status.runId !== "string" || !status.runId.trim()) return null;
  return status.runId;
}

const SessionItem = memo(function SessionItem({
  compactSessionItems,
  initialRenderTime,
  initialDecorations,
  executionEngine,
  session,
  isSelected,
  isRunning,
  waitingInfo,
  isUnread,
  onClick,
  onPrefetch,
  onPrefetchCancel,
  onRenamed,
  onTogglePin,
  onBatchSelect,
  onCodexUnreadSync,
  nativePinStateById,
  archiveMetaById,
  isPinBusy = false,
  openMenuSessionId = null,
  onMenuSessionChange,
  onDiscardPendingSession,
  depth = 0,
  showProjectName = false,
  hasChildren = false,
  collapsed = false,
  onToggleCollapse,
}: {
  compactSessionItems: boolean;
  initialRenderTime?: Date;
  initialDecorations?: import("@/lib/enhancement-state-store.cjs").EnhancementDurableState;
  executionEngine: "pi" | "codex" | "acp";
  session: SessionInfo;
  isSelected: boolean;
  isRunning?: boolean;
  waitingInfo?: { status: "waiting" | "handoff"; ownerNode: string; ownerTitle: string; addon: string };
  isUnread?: boolean;
  onClick: () => void;
  onPrefetch?: (immediate: boolean) => void;
  onPrefetchCancel?: () => void;
  onRenamed?: () => void;
  onTogglePin?: (sessionId: string) => Promise<boolean>;
  onBatchSelect?: (sessionId: string, selected: boolean, range: boolean) => void;
  onCodexUnreadSync?: (ids: string[], unread: boolean) => void;
  nativePinStateById: ReadonlyMap<string, boolean | null>;
  archiveMetaById: ReadonlyMap<string, { id: string; name: string; cwd: string }>;
  isPinBusy?: boolean;
  openMenuSessionId?: string | null;
  onMenuSessionChange?: (sessionId: string, open: boolean, anchor?: SessionRowMenuAnchor) => void;
  onDiscardPendingSession?: (session: SessionInfo) => void;
  depth?: number;
  showProjectName?: boolean;
  hasChildren?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const isUnselectablePending = Boolean(session.submissionPending && session.id.startsWith("new:"));
  const { locale, t } = useI18n();
  const batchTitleId = useId();
  const checkboxShiftRef = useRef(false);
  const lastPointerTypeRef = useRef<string>("");
  const [allowNativeDrag, setAllowNativeDrag] = useState(false);
  useEffect(() => {
    setAllowNativeDrag(!isMobileSessionRenameDisabled());
  }, []);
  const rowRef = useRef<HTMLDivElement>(null);
  const displayFirstMessage = skillExpansionToCommand(session.firstMessage) ?? session.firstMessage;
  const title = session.name || displayFirstMessage.slice(0, 50) || session.id.slice(0, 12);
  const {
    renaming,
    renameValue,
    setRenameValue,
    renameSaving,
    renameError,
    inputRef,
    startRename,
    cancelRename,
    commitRename,
  } = useSessionItemRename({ session, title, onRenamed, rowRef });

  const onInsertSessionReference = useContext(InsertSessionReferenceContext);
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number; openingPointerId?: number } | null>(null);
  const batch = useSessionBatchState();
  const closeRowMenu = useCallback(() => {
    setMenuPoint(null);
    onMenuSessionChange?.(session.id, false);
  }, [onMenuSessionChange, session.id]);
  useEffect(() => { setMenuPoint(null); }, [session.id]);
  useEffect(() => {
    if (menuPoint && openMenuSessionId !== session.id) setMenuPoint(null);
  }, [menuPoint, openMenuSessionId, session.id]);
  const openContextMenu = useCallback((clientX: number, clientY: number, origin?: TouchMenuOrigin) => {
    if (session.transient || session.submissionPending) return false;
    window.getSelection?.()?.removeAllRanges?.();
    setMenuPoint({ x: clientX, y: clientY, openingPointerId: origin?.pointerId });
    onMenuSessionChange?.(session.id, true, {
      sessionId: session.id, title, x: clientX, y: clientY, openingPointerId: origin?.pointerId,
      executionEngine, pinned: session.pinned,
    });
    return true;
  }, [executionEngine, onMenuSessionChange, session.id, session.pinned, session.transient, session.submissionPending, title]);

  const rowDraggable = allowNativeDrag
    && !session.transient
    && !session.submissionPending
    && !renaming
    && !batch.active
    && executionEngine !== "codex"
    && !menuPoint
    && openMenuSessionId !== session.id;

  const contextMenu = useTouchContextMenu(openContextMenu, !renaming && !session.submissionPending && !session.transient);
  const handleContextMenu = contextMenu.onContextMenu;

  const displayedSessionId = session.id;
  const taskStatus = getSessionStatus(displayedSessionId);
  const displayedRunId = displayedErrorRunId(displayedSessionId, taskStatus);
  const selectRow = () => {
    onClick();
    if (session.submissionPending || displayedRunId === null) return;
    // Selection may change the model. Check the displayed failure immediately before the synchronous acknowledgement.
    const current = getSessionStatus(displayedSessionId);
    if (displayedErrorRunId(displayedSessionId, current) === displayedRunId) {
      acknowledgeSessionError(displayedSessionId);
    }
  };
  const rowStatus = (taskStatus?.status === "completed" && !taskStatus.unread) || (executionEngine === "codex" && taskStatus?.status === "unknown" && taskStatus?.execution === "unknown" && taskStatus?.syncState === "live") ? undefined : taskStatus?.status;
  const roleTag = getWorkgroupRoleTag(session.id, initialDecorations);
  const rawTags = getSessionTagsForRow(session.id, initialDecorations);
  // Roles use the established lower tag row, including cold/disabled browser caches.
  const tags = mergeWorkgroupRoleTag(rawTags, roleTag);
  const showTags = !renaming && tags.length > 0;
  const odooAddons = getSessionOdooAddonsNative(session.id);
  const showOdooAddons = !renaming && odooAddons.length > 0;

  // One React owner for title, metadata and badges; the layout owner supplies the full height.
  return (
    <div
      ref={rowRef}
      data-pi-enh-editing={renaming ? "true" : undefined}
      data-pi-enh-session-id={session.id}
      data-pi-enh-session-title={title}
      data-pi-enh-session-title-id={batchTitleId}
      data-execution-engine={executionEngine}
      data-pi-native-session-tags="true"
      data-pi-native-session-odoo-addons="true"
      data-pi-native-project-status="true"
      data-pi-waiting={waitingInfo ? waitingInfo.status : undefined}
      data-pi-unseen-error={taskStatus?.unseenError === true ? "true" : undefined}
      data-pi-running={isRunning || rowStatus === "running" ? "true" : undefined}
      data-pi-title-highlight={isRunning || rowStatus === "running" || (rowStatus === "completed" && taskStatus?.unread === true) ? "true" : undefined}
      data-pi-enh-project-status={rowStatus && rowStatus !== "idle" ? rowStatus : undefined}
      data-pi-enh-completed-unread={rowStatus === "completed" ? String(taskStatus?.unread) : undefined}
      data-pi-enh-has-tags={showTags ? "true" : undefined}
      data-pi-enh-has-odoo-addons={showOdooAddons ? "true" : undefined}
      className={`pi-enh-session-row-host pi-native-session-row${rowStatus === "attention" ? " pi-enh-session-needs-attention" : ""}${isSelected ? " is-selected" : ""}${batch.active && batch.ids.includes(session.id) ? " is-batch-selected" : ""}`}
      data-pi-native-session-menu-owner="true"
      data-pi-native-session-compact={compactSessionItems ? "true" : "false"}
      data-pi-submission-pending={session.submissionPending ? "true" : undefined}
      aria-current={isSelected ? "page" : undefined}
      aria-label={title}
      tabIndex={renaming || isUnselectablePending ? -1 : 0}
      aria-disabled={isUnselectablePending || undefined}
      onMouseDown={event => {
        if (event.shiftKey) event.preventDefault();
        if (
          event.detail >= 2
          && isEnhancementPluginEnabled("session-dblclick-rename")
          && !isMobileSessionRenameDisabled(event.nativeEvent as unknown as { sourceCapabilities?: { firesTouchEvents?: boolean }; pointerType?: string })
        ) {
          const target = event.target as HTMLElement | null;
          if (!target?.closest?.("button, a, input, select, textarea, [role='button']")) {
            event.preventDefault();
          }
        }
      }}
      onDoubleClick={event => {
        if (renaming || session.transient || session.submissionPending) return;
        if (!isEnhancementPluginEnabled("session-dblclick-rename")) return;
        if (isMobileSessionRenameDisabled(event.nativeEvent as unknown as { sourceCapabilities?: { firesTouchEvents?: boolean }; pointerType?: string })) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest?.("button, a, input, select, textarea, [role='button']")) return;
        event.preventDefault();
        event.stopPropagation();
        window.getSelection()?.removeAllRanges();
        startRename();
      }}
      onClick={event => {
        if (renaming || isUnselectablePending) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest?.("button, .pi-enh-odoo-addon-pill")) return;
        if (!session.submissionPending && !batch.busy && (batch.active || event.ctrlKey || event.metaKey || event.shiftKey)) {
          event.preventDefault();
          if (event.shiftKey) window.getSelection()?.removeAllRanges();
          const trigger = onBatchSelect ?? selectSessionBatch;
          trigger(session.id, !batch.ids.includes(session.id), event.shiftKey);
        } else selectRow();
      }}
      onKeyDown={event => {
        if ((event.target as HTMLElement).matches("input, button")) return;
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          const rect = event.currentTarget.getBoundingClientRect();
          if (openContextMenu(rect.left + 16, rect.top + 16)) { event.preventDefault(); event.stopPropagation(); }
        } else if (event.key === "Escape" && batch.active) {
          event.preventDefault(); sessionMenuCall("SET_SESSION_BATCH_MODE", false);
        } else if (event.key === "Enter" || event.key === " ") {
          if (isUnselectablePending) return;
          event.preventDefault();
          if (batch.active && !batch.busy && !session.submissionPending) (onBatchSelect ?? selectSessionBatch)(session.id, !batch.ids.includes(session.id), event.shiftKey);
          else selectRow();
        }
      }}
      onPointerEnter={event => {
        if (event.pointerType !== "touch") onPrefetch?.(false);
        if (batch.active && !batch.busy && event.pointerType === "mouse" && event.buttons === 1 && !batch.ids.includes(session.id)) {
          (onBatchSelect ?? selectSessionBatch)(session.id, true, false);
        }
      }}
      onPointerLeave={() => {
        onPrefetchCancel?.();
      }}
      {...contextMenu}
      onPointerDown={(event) => {
        lastPointerTypeRef.current = event.pointerType;
        contextMenu.onPointerDown(event);
        onPrefetch?.(true);
      }}
      draggable={rowDraggable}
      onDragStart={(event) => {
        if (
          !rowDraggable
          || lastPointerTypeRef.current === "touch"
          || lastPointerTypeRef.current === "pen"
          || isMobileSessionRenameDisabled()
        ) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        const dt = event.dataTransfer;
        if (!dt) return;
        dt.effectAllowed = "copy";
        dt.setData(SESSION_DRAG_MIME, sessionDragData({
          id: session.id,
          title,
          cwd: session.cwd,
          modified: session.modified,
        }));
        dt.setData("text/plain", title);
      }}
      onContextMenu={renaming ? undefined : handleContextMenu}
      style={{
        height: getSessionItemHeightNative(session.id, SESSION_LIST_ITEM_HEIGHT + (tags.length ? SESSION_TAG_ROW_EXTRA : 0)),
        display: "flex",
        alignItems: "center",
        paddingLeft: depth > 0 ? depth * 12 + 14 : 14,
        paddingRight: 10,
        cursor: renaming || isUnselectablePending ? "default" : "pointer",

        gap: 6,
        overflow: "hidden",
      }}
    >
      {renaming ? (
        <SessionItemRenameInput
          inputRef={inputRef}
          renameValue={renameValue}
          setRenameValue={setRenameValue}
          renameSaving={renameSaving}
          renameError={renameError}
          title={title}
          cancelRename={cancelRename}
          commitRename={commitRename}
        />
      ) : (
        /* ── Normal view ── */
        <>
          {batch.active && !session.submissionPending && <input type="checkbox" className="pi-native-session-batch-checkbox"
            aria-label={`选择会话 ${title}`} checked={batch.ids.includes(session.id)} disabled={batch.busy}
            onMouseDown={event => { if (event.shiftKey) event.preventDefault(); }}
            onClick={event => { event.stopPropagation(); checkboxShiftRef.current = event.shiftKey; }}
            onKeyDown={event => { if (event.key === " ") checkboxShiftRef.current = event.shiftKey; }}
            onChange={event => {
              const isShift = checkboxShiftRef.current || Boolean((event.nativeEvent as MouseEvent | undefined)?.shiftKey);
              checkboxShiftRef.current = false;
              (onBatchSelect ?? selectSessionBatch)(session.id, event.target.checked, isShift);
            }} />}
          {/* Independent work sessions are nested visually, not represented as SDK subagents. */}
          {depth > 0 && (
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="var(--text-dim)" strokeWidth="1.4" aria-hidden="true" style={{ flexShrink: 0 }}>
              <path d="M2 1v7a2 2 0 0 0 2 2h7" />
            </svg>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              className="pi-native-session-title pi-enh-session-title"
              style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, fontSize: 12.5, lineHeight: "20px" }}
              title={session.submissionPending && displayFirstMessage && displayFirstMessage !== title ? `${title} · ${displayFirstMessage}` : title}
            >
              <span
                id={batchTitleId}
                className="pi-native-session-title-text"
                style={{ flex: "1 1 0%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}
              >
                {title}
              </span>
              {session.submissionPending && !isUnselectablePending && !batch.active && onDiscardPendingSession && (
                <PendingDiscardButton
                  variant="icon"
                  ariaLabel={`移除 ${title}`}
                  confirmAriaLabel={`确认移除 ${title}`}
                  title="移除这条待核实记录"
                  className="pi-pending-session-remove-btn"
                  onConfirm={() => onDiscardPendingSession(session)}
                />
              )}
              {session.titleNaming?.status === "failed" && (
                <span role="status" aria-label="自动命名失败" data-pi-native-title-naming="failed"
                  title={session.titleNaming.message}
                  style={{ flexShrink: 0, whiteSpace: "nowrap", fontSize: 10, color: "#f87171" }}>
                  自动命名失败
                </span>
              )}
              {waitingInfo ? (
                <SessionItemWaitingBadge waitingInfo={waitingInfo} />
              ) : null}
              {showProjectName && session.cwd && (
                <span className="pi-native-session-meta truncate max-w-[68px]" style={{ flexShrink: 0, fontSize: 10, opacity: 0.72 }} title={session.cwd}>
                  {projectNameOf(session.cwd)}
                </span>
              )}
              {executionEngine !== "codex" && session.isWorktree && session.branch && <SessionItemWorktreeBranch cwd={session.cwd} branch={session.branch} />}
              {hasChildren && (
                <button type="button" data-pi-workgroup-toggle="true" aria-expanded={!collapsed}
                  aria-label={collapsed ? "展开被控会话" : "收起被控会话"} title={collapsed ? "展开被控会话" : "收起被控会话"}
                  onClick={event => { event.stopPropagation(); onToggleCollapse?.(); }}
                  onKeyDown={event => event.stopPropagation()}
                  style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 20, height: 20,
                    padding: 0, flexShrink: 0, background: "none", border: "none", color: "var(--text-dim)", cursor: "pointer" }}>
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8"
                    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
                    style={{ transform: collapsed ? "rotate(-90deg)" : "none", transition: "transform 0.15s" }}>
                    <polyline points="2 3.5 5 6.5 8 3.5" />
                  </svg>
                </button>
              )}
              {(isRunning || rowStatus === "running") ? (
                <RunningSessionIndicator relativeTime={formatCompactRelativeTime(session.nativeUpdatedAt ?? session.modified, initialRenderTime)} />
              ) : rowStatus === "unknown" ? (
                <UnknownSessionIndicator relativeTime={formatCompactRelativeTime(session.nativeUpdatedAt ?? session.modified, initialRenderTime)} />
              ) : rowStatus === "attention" ? (
                <AttentionSessionIndicator relativeTime={formatCompactRelativeTime(session.nativeUpdatedAt ?? session.modified, initialRenderTime)} />
              ) : rowStatus === "interrupted" ? (
                <InterruptedSessionIndicator relativeTime={formatCompactRelativeTime(session.nativeUpdatedAt ?? session.modified, initialRenderTime)} />
              ) : isUnread && !waitingInfo ? (
                <UnreadSessionIndicator relativeTime={formatCompactRelativeTime(session.nativeUpdatedAt ?? session.modified, initialRenderTime)} />
              ) : (
                <span
                  className="pi-native-session-time pi-native-session-meta"
                  title={session.nativeUpdatedAt ?? session.modified}
                  style={{ flexShrink: 0, marginLeft: 8, fontSize: 11.5, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}
                >
                  {formatCompactRelativeTime(session.nativeUpdatedAt ?? session.modified, initialRenderTime)}
                </span>
              )}
            </div>
            {showTags && (
              <div className="pi-enh-session-tags-row">
                <SessionItemTagPills tags={tags} roleTagId={roleTag?.id} />
              </div>
            )}
            {showOdooAddons && (
              <div className="pi-enh-session-odoo-addons">
                {odooAddons.map((addon) => {
                  const isLatest = Boolean(addon.isLatest);
                  const toneClass = odooAddonToneClass(addon);
                  const tooltip = buildOdooAddonTooltip(addon);
                  const ariaLabel = buildOdooAddonAriaLabel(addon);
                  const releaseState = resolveOdooAddonReleaseState(addon);
                  const handleAddonToggle = (anchorEl: HTMLElement) => {
                    toggleOdooAddonPopover({
                      key: `${session.id}::${addon.technical}`,
                      technical: addon.technical,
                      tooltip,
                      toneClass,
                      releaseState,
                      anchorEl,
                    });
                  };
                  return (
                    <div className="pi-enh-odoo-addon-row" key={addon.technical}>
                      <span
                        className={`pi-enh-odoo-addon-pill${toneClass}`}
                        data-pi-enh-latest={isLatest ? "true" : "false"}
                        data-pi-enh-release-state={releaseState}
                        title={tooltip}
                        aria-label={ariaLabel}
                        aria-expanded="false"
                        role="button"
                        tabIndex={0}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          handleAddonToggle(e.currentTarget);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.stopPropagation();
                            e.preventDefault();
                            handleAddonToggle(e.currentTarget);
                          }
                        }}
                      >
                        <span className="pi-enh-odoo-addon-dot" aria-hidden="true" />
                        <span className="pi-enh-odoo-addon-name">{addon.technical}</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

        </>
      )}
    </div>
  );
});
