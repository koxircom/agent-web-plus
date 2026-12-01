"use client";
import dynamic from "next/dynamic";
import { restoreNativeUnread, persistNativeUnread, nativeUnreadLedgerKey, recordNativeUnreadDelta, diffNativeUnreadLedger, acknowledgeExplicitRead, updateUnreadIds, recordUnreadCompletions, isCurrentUnreadGeneration, hasViewedPiTerminalEntry } from "@/lib/session-read-actions";
import {
  persistReadWatermarksToServer,
  recordSessionManualUnread,
  recordSessionReadWatermark,
  registerNativeWatermarksBridge,
  syncManifestReadWatermarks,
} from "@/lib/native-sidebar-watermarks";

import { beginConnectionAttempt } from "@/lib/connection-diagnostics-client";
import { noteRunningPoll } from "@/lib/page-debug";

import { useSessionBatchTouch } from "@/hooks/useSessionBatchTouch";
import { useTouchContextMenu, type TouchMenuOrigin } from "@/hooks/useTouchContextMenu";

import { mergeLocalSessions } from "@/lib/session-catalog-client";
import { reconcileOmittedCodexSession } from "@/lib/codex-session-membership";

import { registerSessionPreloadBridge, updateSessionPreloadCatalog } from "@/lib/session-preload";

import { useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef, useId, type CSSProperties, type ReactNode } from "react";
import type { SessionInfo } from "@/lib/types";
import { listSessionFamilies } from "@/lib/session-family";
import { getWorkgroupRoleTag, mergeWorkgroupRoleTag, groupWorkgroupSidebarFamilies } from "@/lib/workgroup-sidebar";
import type { WorkgroupRecord } from "@/lib/enhancement-state-store.cjs";
import { loadExplorerOpen, saveExplorerOpen } from "@/lib/file-explorer-state";
import { SESSION_ROW_RENAME_EVENT } from "@/lib/session-row-context-menu";
const SessionRowMenu = dynamic(
  () => import("./SessionRowMenu").then((mod) => mod.SessionRowMenu),
  { ssr: false },
);
const CodexRestoreAction = dynamic(
  () => import("@/components/CodexRestoreAction").then((mod) => mod.CodexRestoreAction),
  { ssr: false },
);
const CodexReconcileAction = dynamic(
  () => import("@/components/CodexReconcileAction").then((mod) => mod.CodexReconcileAction),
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
import { SessionModelLabel } from "./SessionModelLabel";
import { selectSessionBatch, sessionMenuCall, useSessionBatchState } from "@/lib/session-row-menu-actions";
import { skillExpansionToCommand } from "@/lib/slash-display";
import { codexWorkspaceKeyOf, getProjectActivity, getRecentProjects, sessionsForProject, type CodexProject } from "@/lib/project-groups";
import { filterHiddenProjects, projectScope, type HiddenProject } from "@/lib/hidden-projects";
import { workspaceKeyOf } from "@/lib/workspace-memory";
import { formatRelativeTime } from "@/lib/i18n/format";
import {
  createSidebarShortcutsFallbackHandler,
  getEnhancementProjectActivity,
  getEnhancementSessionStatus,
  acknowledgeEnhancementSessionError,
  type EnhancementProjectActivity,
  getEnhancementSessionItemHeight,
  getEnhancementSessionTags,
  getEnhancementSessionSectionLayout,
  hasEnhancementSessionLayout,
  getEnhancementSessionItemTop,
  getEnhancementSessionOdooAddons,
  isEnhancementPluginEnabled,
  processEnhancementSessionGroups,
  registerEnhancementOpenSettings,
  registerEnhancementSidebarBridge,
} from "@/lib/enhancement-sidebar-bridge";
import { isEnhancementPluginEnabled as isEnhancementChatPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { isEnhancementPluginFastActive } from "@/lib/enhancement-settings.generated";
import { useI18n } from "@/hooks/useI18n";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { useEnhancementPreference } from "@/hooks/useEnhancementPreference";
import { useScrollbarVisibility } from "@/hooks/useScrollbarVisibility";
import { DismissButton } from "./DismissButton";
import type { FileExplorerHandle } from "./FileExplorer";

const DirectoryPicker = dynamic(
  () => import("./DirectoryPicker").then((mod) => mod.DirectoryPicker),
  { ssr: false },
);
const FileExplorer = dynamic(
  () => import("./FileExplorer").then((mod) => mod.FileExplorer),
  { ssr: false },
);
const SessionSearch = dynamic(
  () => import("./SessionSearch").then((mod) => mod.SessionSearch),
  { ssr: false },
);
const SessionSearchTagFilter = dynamic(
  () => import("./SessionSearch").then((mod) => mod.SessionSearchTagFilter),
  { ssr: false },
);
import { ExecutionEngineSwitcher } from "./ExecutionEngineSwitcher";

// Base row height; decorations extend it through the shared layout owner.
const SESSION_LIST_ITEM_HEIGHT = 54;
const SESSION_SEARCH_PREFERENCES_EVENT = "pi:session-search-preferences-change";
const ENHANCEMENT_SETTINGS_STORAGE_KEY = "pi-enh-settings-v1";
const SESSION_SEARCH_SHORTCUT_STORAGE_KEY = "pi-enh-plugin-session-search-shortcut";

interface FileManagerAvailability {
  supported: boolean;
  reason: string | null;
  platform: string;
}

type SessionRowMenuAnchor = {
  sessionId: string;
  title: string;
  x: number;
  y: number;
  openingPointerId?: number;
  executionEngine: "pi" | "codex";
  pinned?: boolean;
};

// Server error codes with a translation; any other code is shown verbatim.
const FILE_MANAGER_ERROR_KEYS: Record<string, string> = {
  remote: "sidebar.openInExplorerRemoteOnly",
  "unsupported-platform": "sidebar.openInExplorerUnsupported",
};

export function getSessionListIndices(count: number, scrollTop: number, viewportHeight: number, focusedIndex = -1, itemTops?: readonly number[], retainedIndices: readonly number[] = []): number[] {
  const overscan = 8;
  let firstVisible = Math.floor(scrollTop / SESSION_LIST_ITEM_HEIGHT);
  let visibleCount = Math.ceil((viewportHeight || 600) / SESSION_LIST_ITEM_HEIGHT) + overscan * 2;
  if (itemTops && itemTops.length === count + 1 && count > 0) {
    const bound = (value: number, upper: boolean) => {
      let low = 0, high = itemTops.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (itemTops[mid] < value || (upper && itemTops[mid] === value)) low = mid + 1;
        else high = mid;
      }
      return low;
    };
    firstVisible = Math.max(0, Math.min(count - 1, bound(scrollTop, true) - 1));
    const lastVisible = Math.max(firstVisible + 1, Math.min(count, bound(scrollTop + (viewportHeight || 600), false)));
    visibleCount = lastVisible - firstVisible + overscan * 2;
  }
  const start = Math.max(0, Math.min(firstVisible - overscan, count - visibleCount));
  const end = Math.min(count, start + visibleCount);
  const indices = new Set(Array.from({ length: end - start }, (_, offset) => start + offset));
  // Keep focused and state-owning rows mounted outside the viewport window.
  for (const index of [focusedIndex, ...retainedIndices]) {
    if (index >= 0 && index < count) indices.add(index);
  }
  return [...indices].sort((a, b) => a - b);
}

declare global {
  interface Window {
    piDesktop?: {
      selectDirectory: () => Promise<string | null>;
    };
  }
}

function ToolbarIconButton({
  onClick,
  title,
  disabled,
  skipHover,
  color,
  background = "none",
  marginRight,
  ariaPressed,
  children,
}: {
  onClick: () => void;
  title: string;
  disabled?: boolean;
  skipHover?: boolean;
  color: string;
  background?: string;
  marginRight?: number;
  ariaPressed?: boolean;
  children: ReactNode;
}) {
  const enter = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (disabled || skipHover) return;
    e.currentTarget.style.color = "var(--text-muted)";
    e.currentTarget.style.background = "var(--bg-hover)";
  };
  const leave = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (disabled || skipHover) return;
    e.currentTarget.style.color = color;
    e.currentTarget.style.background = background;
  };
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={ariaPressed}
      style={{
        position: "relative",
        display: "flex", alignItems: "center", justifyContent: "center",
        width: 26, height: 26, padding: 0, marginRight,
        background,
        border: "none",
        color,
        cursor: disabled ? "default" : "pointer",
        borderRadius: 5,
        flexShrink: 0,
        opacity: disabled ? 0.6 : 1,
        transition: "color 0.3s, background 0.3s",
      }}
      onMouseEnter={enter}
      onMouseLeave={leave}
    >
      {children}
    </button>
  );
}

function sessionListUrl(summary: boolean, force: boolean, engine: "pi" | "codex", connectionId?: string | null): string {
  const base = summary ? `/api/sessions?engine=${engine}&summary=1`
    : force ? `/api/sessions?engine=${engine}&force=1` : `/api/sessions?engine=${engine}`;
  return connectionId && connectionId !== "legacy" ? `${base}&connectionId=${encodeURIComponent(connectionId)}` : base;
}

const EMPTY_LOCAL_SESSIONS: SessionInfo[] = [];

import type { SidebarBootstrap } from "@/lib/sidebar-bootstrap";

interface Props {
  explorerVisible?: boolean;
  bootstrap?: SidebarBootstrap;
  executionEngine?: "pi" | "codex";
  connectionId?: string | null;
  codexProjects?: readonly CodexProject[];
  codexProjectCatalogGeneration?: number | null;
  codexProjectCatalogStatus?: "idle" | "loading" | "ready" | "failed";
  codexEnabled?: boolean;
  onExecutionEngineChange?: (engine: "pi" | "codex") => Promise<void>;
  initialCwd?: string | null;
  localSessions?: SessionInfo[];
  selectedSessionId: string | null;
  onSelectSession: (session: SessionInfo, isRestore?: boolean, entryId?: string, blockIndex?: number) => void;
  onNewSession?: (sessionId: string, cwd: string, engine: "pi" | "codex") => void;
  initialSessionId?: string | null;
  skipInitialProjectSelection?: boolean;
  onInitialRestoreDone?: () => void;
  refreshKey?: number;
  onSessionDeleted?: (sessionId: string) => void;
  selectedCwd?: string | null;
  onCwdChange?: (
    cwd: string | null,
    projectRoot?: string | null,
    projectKey?: string | null,
  ) => void;
  onOpenFile?: (filePath: string, fileName: string, options?: { sourceSessionId?: string | null; modeHint?: "diff" }) => void;
  onOpenTerminal?: (cwd: string) => void;
  explorerRefreshKey?: number;
  onExplorerRefresh?: () => void;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onAtMentions?: (relativePaths: string[]) => void;
  onFocusComposer?: () => void;
  /** Fired when a session that is not currently selected finishes running.
   *  Lets the app play a cross-workspace completion tone. */
  onBackgroundTaskDone?: () => void;
  onRunningSessionIdsChange?: (ids: Set<string>) => void;
  onSessionsChange?: (sessions: SessionInfo[]) => void;
}

interface WorktreeEntry {
  path: string;
  branch: string | null;
  isMain: boolean;
}

interface WorktreeState {
  /** The cwd this data was fetched for — guards against stale responses */
  forCwd: string;
  projectRoot: string;
  /** Stable server-computed identity; never derive OS path semantics here. */
  projectKey: string;
  /** Exact registered Codex workspace key, if the bridge can provide it. */
  codexWorkspaceKey?: string;
  isGit: boolean;
  /** False when forCwd is a repo subdirectory — the switcher is hidden there
   *  because subdir sessions keep their own project identity */
  isTopLevel: boolean;
  /** Canonical path of the checkout containing forCwd, resolved server-side. */
  currentWorktreePath: string | null;
  worktrees: WorktreeEntry[];
}

interface ProjectSelection {
  root: string;
  key: string;
  name?: string;
}

interface ValidatedProject {
  cwd: string;
  root: string;
  key: string;
  codexWorkspaceKey?: string;
}

const UNREAD_SESSIONS_STORAGE_KEY = "pi-web:unread-session-ids";
const LAST_CUSTOM_CWD_STORAGE_KEY = "pi-web:last-custom-cwd";
const RUNNING_SESSIONS_POLL_MS = 2500;
const BACKGROUND_STATUS_POLL_MS = 8000;
const SESSION_DETAILS_HYDRATION_DELAY_MS = 750;
const SESSION_PANE_DEFAULT_HEIGHT = 320;
const SESSION_PANE_MIN_HEIGHT = 80;
const EXPLORER_PANE_MIN_HEIGHT = 120;
const SESSION_PANE_MAX_HEIGHT = 1600;

function loadLastCustomCwd(engine: "pi" | "codex"): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(`${LAST_CUSTOM_CWD_STORAGE_KEY}:${engine}`)
      ?? (engine === "pi" ? window.localStorage.getItem(LAST_CUSTOM_CWD_STORAGE_KEY) : null) ?? "";
  } catch {
    return "";
  }
}

function saveLastCustomCwd(cwd: string, engine: "pi" | "codex"): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${LAST_CUSTOM_CWD_STORAGE_KEY}:${engine}`, cwd);
  } catch {
    // Persistence is best-effort.
  }
}

function loadUnreadSessionIds(engine: string): Set<string> {
  if (typeof window === "undefined") return new Set();
  try { return restoreNativeUnread(window.localStorage, window.sessionStorage, UNREAD_SESSIONS_STORAGE_KEY, engine); } catch { return new Set(); }
}
function saveUnreadSessionIds(
  ids: Set<string>,
  engine: string,
  delta?: { ids: readonly string[]; unread: boolean },
): void {
  if (typeof window === "undefined") return;
  try { persistNativeUnread(window.sessionStorage, engine, ids); } catch { /* Storage unavailable: in-memory only. */ }
  if (delta && delta.ids.length > 0) {
    try { recordNativeUnreadDelta(window.localStorage, UNREAD_SESSIONS_STORAGE_KEY, engine, delta.ids, delta.unread); } catch { /* Storage unavailable. */ }
  }
}

/** Substitute the home dir prefix with ~ (no path truncation — see PathLabel) */
function displayCwd(cwd: string, homeDir?: string): string {
  return (homeDir && cwd.startsWith(homeDir)) ? "~" + cwd.slice(homeDir.length) : cwd;
}

/**
 * Path label that ellipsizes on the LEFT, keeping the (most relevant) trailing
 * segments visible: "…orkspace/pi-web". Shows as much of the path as fits
 * instead of a fixed number of segments. The rtl container moves the ellipsis
 * to the left edge; the inner plaintext bidi isolation keeps the path itself
 * rendered strictly left-to-right (no punctuation reordering).
 */
function PathLabel({ text, style }: { text: string; style?: CSSProperties }) {
  return (
    <span
      style={{
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        display: "block",
        minWidth: 0,
        lineHeight: 1.35,
        direction: "rtl",
        textAlign: "left",
        ...style,
      }}
    >
      <span style={{ unicodeBidi: "plaintext" }}>{text}</span>
    </span>
  );
}

const DROPDOWN_ANIMATION_MS = 200;

function AnimatedDropdown({ open, children, style }: { open: boolean; children: ReactNode; style: CSSProperties }) {
  const [mounted, setMounted] = useState(open);

  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout> | undefined;

    if (open) {
      setMounted(true);
    } else {
      timeout = setTimeout(() => setMounted(false), DROPDOWN_ANIMATION_MS);
    }

    return () => {
      if (timeout) clearTimeout(timeout);
    };
  }, [open]);

  if (!mounted) return null;

  return (
    <div
      className="pi-native-menu-motion"
      data-menu-motion-state={open ? "open" : "closed"}
      inert={!open}
      aria-hidden={!open}
      style={{
        ...style,
        pointerEvents: open ? "auto" : "none",
      }}
    >
      {children}
    </div>
  );
}



export function SessionSidebar({ bootstrap, explorerVisible = false, executionEngine = "pi", connectionId, codexProjects = [], codexProjectCatalogGeneration = null, codexProjectCatalogStatus = "idle", codexEnabled = false, onExecutionEngineChange, initialCwd, selectedSessionId, onSelectSession, onNewSession, initialSessionId, skipInitialProjectSelection, onInitialRestoreDone, refreshKey, onSessionDeleted, selectedCwd: selectedCwdProp, onCwdChange, onOpenFile, onOpenTerminal, explorerRefreshKey, onExplorerRefresh, onAtMention, onAtMentions, onFocusComposer, onBackgroundTaskDone, onRunningSessionIdsChange, onSessionsChange, localSessions = EMPTY_LOCAL_SESSIONS }: Props) {
  const compactSessionItems = useEnhancementPreference("session-item-compact");
  const workspaceHoverEnabled = useEnhancementPreference("workspace-picker-hover");
  const isCodexEngine = executionEngine === "codex";
  const { t } = useI18n();
  const batch = useSessionBatchState();
  const [batchModeError, setBatchModeError] = useState<string | null>(null);
  // First client render must use the server snapshot clock; subsequent renders
  // resume local relative times after hydration.
  const [initialRenderTime, setInitialRenderTime] = useState<Date | undefined>(() => bootstrap ? new Date(bootstrap.renderedAt) : undefined);
  useEffect(() => { setInitialRenderTime(undefined); }, []);
  useEffect(() => {
    void import("@/lib/native-session-decorations").then((m) => m.installNativeDecorationsBridge()).catch(() => {});
  }, []);
  const [serverSessions, setAllSessions] = useState<SessionInfo[]>(() => bootstrap?.sessions ?? []);
  // Tags, pins and visibility belong to this sidebar. Refreshing decorations
  // must not masquerade as new server metadata and redraw the active chat.
  const [decorationRevision, setDecorationRevision] = useState(0);
  const [workgroups, setWorkgroups] = useState<Record<string, WorkgroupRecord>>(() => bootstrap?.decorations?.state?.workgroups ?? {});
  const [verifiedDecorations, setVerifiedDecorations] = useState(bootstrap?.decorations?.state);
  const workgroupRevisionRef = useRef(bootstrap?.decorations?.revision ?? 0);
  const [collapsedWorkgroups, setCollapsedWorkgroups] = useState<Set<string>>(() => new Set());
  // The server journal is authoritative; this is only a revision-fenced view
  // snapshot. Errors preserve the last known relationship rather than guessing.
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/enhancement-state", { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const data = await response.json();
      if (controller.signal.aborted || !data?.ok || typeof data.revision !== "number" || data.revision < workgroupRevisionRef.current ||
          !data.state || typeof data.state !== "object" || Array.isArray(data.state)) return;
      const next = data.state.workgroups;
      if (next !== undefined && (!next || typeof next !== "object" || Array.isArray(next))) return;
      workgroupRevisionRef.current = data.revision;
      setWorkgroups(next ?? {});
      setVerifiedDecorations(data.state);
    }).catch(() => { /* Preserve the previous verified view. */ });
    return () => controller.abort();
  }, [decorationRevision, refreshKey]);
  const allSessions = useMemo(() => mergeLocalSessions(serverSessions, localSessions), [serverSessions, localSessions]);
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
  const sessionListVersionRef = useRef<number | null>(bootstrap?.sessionListVersion ?? null);
  const sessionLoadIdRef = useRef(0);
  const sessionListLoadingRef = useRef(false);
  // The catalog may omit an explicitly opened session. Keep only the current
  // candidate; the gateway must confirm native membership on every omission.
  const selectedCatalogCandidateRef = useRef<SessionInfo | null>(null);
  const selectedIdentityRef = useRef(selectedSessionId);
  const selectedGenerationRef = useRef(0);
  if (selectedIdentityRef.current !== selectedSessionId) {
    selectedIdentityRef.current = selectedSessionId;
    selectedGenerationRef.current += 1;
  }
  const selectedSourceRef = useRef({ executionEngine, connectionId });
  selectedSourceRef.current = { executionEngine, connectionId };

  const [loading, setLoading] = useState(!bootstrap);
  const [error, setError] = useState<string | null>(null);
  const [initialRestoreError, setInitialRestoreError] = useState<string | null>(null);
  const [selectedCwd, setSelectedCwd] = useState<string | null>(() => {
    const sessions = bootstrap?.sessions ?? [];
    const requested = selectedCwdProp ?? initialCwd;
    return sessions.find((session) => session.id === initialSessionId)?.cwd
      ?? (requested && sessions.some((session) => session.cwd === requested) ? requested : null);
  });
  const [homeDir, setHomeDir] = useState<string>("");
  const [hiddenProjects, setHiddenProjects] = useState<HiddenProject[] | null>(null);
  const [hiddenProjectsError, setHiddenProjectsError] = useState(false);
  const [hiddenBusy, setHiddenBusy] = useState(false);
  const [showHiddenProjects, setShowHiddenProjects] = useState(false);
  const hiddenRequestRef = useRef(0);
  const hiddenMutationRef = useRef(false);
  const hiddenScope = useMemo(() => projectScope(executionEngine, connectionId), [executionEngine, connectionId]);
  const refreshHiddenProjects = useCallback(async () => {
    if (hiddenMutationRef.current) return;
    const request = ++hiddenRequestRef.current;
    try {
      const response = await fetch("/api/hidden-projects", {cache: "no-store"});
      if (!response.ok) throw new Error("hidden projects unavailable");
      const data = await response.json();
      if (!Array.isArray(data.projects)) throw new Error("invalid hidden projects");
      if (request === hiddenRequestRef.current) { setHiddenProjects(data.projects); setHiddenProjectsError(false); }
    } catch {
      if (request === hiddenRequestRef.current) {
        // A broken preference must not make every workspace inaccessible.
        // Keep any last known state; on initial load fall back to the normal list.
        setHiddenProjects(current => current ?? []);
        setHiddenProjectsError(true);
      }
    }
  }, []);
  useEffect(() => { void refreshHiddenProjects(); return () => { hiddenRequestRef.current++; }; }, [refreshHiddenProjects]);
  const changeProjectVisibility = useCallback(async (project: HiddenProject, hidden: boolean) => {
    if (hiddenMutationRef.current) return;
    hiddenMutationRef.current = true;
    setHiddenBusy(true);
    const request = ++hiddenRequestRef.current;
    let failed = false;
    try {
      const response = await fetch("/api/hidden-projects", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({project, hidden})});
      if (!response.ok) throw new Error("hidden project update failed");
      const data = await response.json();
      if (!Array.isArray(data.projects)) throw new Error("invalid hidden projects");
      if (request === hiddenRequestRef.current) { setHiddenProjects(data.projects); setHiddenProjectsError(false); }
    } catch {
      failed = true;
    } finally {
      hiddenMutationRef.current = false;
      setHiddenBusy(false);
      if (failed) {
        await refreshHiddenProjects();
        setHiddenProjectsError(true);
      }
    }
  }, [refreshHiddenProjects]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  useEffect(() => { if (dropdownOpen) void refreshHiddenProjects(); }, [dropdownOpen, refreshHiddenProjects]);
  const [projectFilter, setProjectFilter] = useState("");
  const [wtFilter, setWtFilter] = useState("");
  const [customPathOpen, setCustomPathOpen] = useState(false);
  const [customPathValue, setCustomPathValue] = useState(() => loadLastCustomCwd(executionEngine));
  const [customPathError, setCustomPathError] = useState<string | null>(null);
  const [customPathValidating, setCustomPathValidating] = useState(false);
  const [validatedProject, setValidatedProject] = useState<ValidatedProject | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  // Worktree switcher state
  const [worktreeState, setWorktreeState] = useState<WorktreeState | null>(null);
  const [wtDropdownOpen, setWtDropdownOpen] = useState(false);
  const [wtNewOpen, setWtNewOpen] = useState(false);
  const [wtNewBranch, setWtNewBranch] = useState("");
  const [wtError, setWtError] = useState<string | null>(null);
  const [wtBusy, setWtBusy] = useState(false);
  const [wtConfirmRemove, setWtConfirmRemove] = useState<string | null>(null);
  const wtDropdownRef = useRef<HTMLDivElement>(null);
  const wtNewInputRef = useRef<HTMLInputElement>(null);
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [explorerKey, setExplorerKey] = useState(0);
  // The incoming value is a baseline; only later changes request a refresh.
  const previousExplorerRefreshKeyRef = useRef(explorerRefreshKey);
  const [explorerUploadBusy, setExplorerUploadBusy] = useState(false);
  const [fileSearchOpen, setFileSearchOpen] = useState(false);
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const [sessionSearchShortcutEnabled, setSessionSearchShortcutEnabled] = useState(true);
  const [sessionSearchQuery, setSessionSearchQuery] = useState("");
  const [hasActiveSearchTagFilter, setHasActiveSearchTagFilter] = useState(false);
  useEffect(() => {
    if (sessionSearchOpen) {
      void import("./SessionSearch");
    }
  }, [sessionSearchOpen]);
  useEffect(() => {
    const syncTagFilter = () => {
      try {
        const win = window as unknown as { __PI_ENH_GET_SEARCH_TAG_FILTER_STATE__?: () => { enabled?: boolean; activeTagId?: string } };
        const state = win.__PI_ENH_GET_SEARCH_TAG_FILTER_STATE__?.();
        setHasActiveSearchTagFilter(Boolean(state?.enabled && state?.activeTagId && state.activeTagId !== "all"));
      } catch {
        setHasActiveSearchTagFilter(false);
      }
    };
    window.addEventListener("pi:session-tag-filter-change", syncTagFilter);
    return () => window.removeEventListener("pi:session-tag-filter-change", syncTagFilter);
  }, []);
  const sessionSearchInputRef = useRef<HTMLInputElement>(null);
  const selectSearchOnOpenRef = useRef(false);
  const sessionSearchActive = sessionSearchOpen && Boolean(sessionSearchQuery.trim());
  useEffect(() => {
    const syncFromPreferences = () => setSessionSearchShortcutEnabled(isEnhancementChatPluginEnabled("session-search-shortcut"));
    const syncFromStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== ENHANCEMENT_SETTINGS_STORAGE_KEY && event.key !== SESSION_SEARCH_SHORTCUT_STORAGE_KEY) return;
      setSessionSearchShortcutEnabled(isEnhancementPluginFastActive("session-search-shortcut"));
    };

    syncFromPreferences();
    window.addEventListener(SESSION_SEARCH_PREFERENCES_EVENT, syncFromPreferences);
    window.addEventListener("storage", syncFromStorage);
    return () => {
      window.removeEventListener(SESSION_SEARCH_PREFERENCES_EVENT, syncFromPreferences);
      window.removeEventListener("storage", syncFromStorage);
    };
  }, []);
  useLayoutEffect(() => {
    if (!sessionSearchOpen || !selectSearchOnOpenRef.current) return;
    selectSearchOnOpenRef.current = false;
    sessionSearchInputRef.current?.focus();
    sessionSearchInputRef.current?.select();
  }, [sessionSearchOpen]);
  useEffect(() => {
    if (!sessionSearchShortcutEnabled) return;
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      if (!isEnhancementChatPluginEnabled("session-search-shortcut")) return;
      if (event.isComposing || event.keyCode === 229 || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "f" && event.code !== "KeyF" && event.keyCode !== 70) return;
      if (document.querySelector('.settings-dialog-backdrop, [role="dialog"]')) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (sessionSearchOpen) {
        setSessionSearchOpen(false);
        onFocusComposer?.();
      } else {
        selectSearchOnOpenRef.current = true;
        setSessionSearchOpen(true);
      }
      setWtDropdownOpen(false);
    };
    document.addEventListener("keydown", handleShortcut, true);
    return () => document.removeEventListener("keydown", handleShortcut, true);
  }, [onFocusComposer, sessionSearchOpen, sessionSearchShortcutEnabled]);
  const [changesCount, setChangesCount] = useState(0);
  const [changesCollapsed, setChangesCollapsed] = useState(true);
  const [explorerRefreshDone, setExplorerRefreshDone] = useState(false);
  const [fileManager, setFileManager] = useState<FileManagerAvailability | null>(null);
  const [fileManagerError, setFileManagerError] = useState<string | null>(null);
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set(bootstrap?.runningSessionIds ?? []));
  const [waitingSessions, setWaitingSessions] = useState<Record<string, { status: "waiting" | "handoff"; ownerNode: string; ownerTitle: string; addon: string }>>({});
  const [unreadSessionIds, setUnreadSessionIds] = useState<Set<string>>(() => new Set());
  const [unreadHydrated, setUnreadHydrated] = useState(false);
  useEffect(() => {
    setUnreadSessionIds(loadUnreadSessionIds(executionEngine));
    setUnreadHydrated(true);
  }, []);
  const previousRunningSessionIdsRef = useRef<Set<string>>(new Set());
  const currentSuppressedCompletionSessionIdsRef = useRef<Set<string>>(new Set());
  const previousSuppressedCompletionSessionIdsRef = useRef<Set<string>>(new Set());
  // Once polling has delivered a snapshot it is the source of truth for
  // running state; late /api/sessions responses must not overwrite it.
  const runningPollAuthoritativeRef = useRef(false);
  const [runningStatusHealthy, setRunningStatusHealthy] = useState(false);
  const completedReceiptIdsRef = useRef(new Map<string, string | undefined>());
  const detailsHydrationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const explorerRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileExplorerRef = useRef<FileExplorerHandle>(null);

  // Virtualized session list: only the visible window of rows is mounted.
  const listScrollRef = useRef<HTMLDivElement>(null);
  useSessionBatchTouch(listScrollRef, batch, executionEngine + ":" + (connectionId || "") + ":" + (selectedCwd || ""));
  const explorerScrollRef = useRef<HTMLDivElement>(null);
  useScrollbarVisibility(listScrollRef);
  useScrollbarVisibility(explorerScrollRef, explorerVisible && explorerOpen && Boolean(selectedCwdProp || selectedCwd));
  const sessionPaneRef = useRef<HTMLDivElement>(null);
  const explorerSectionRef = useRef<HTMLDivElement>(null);
  const sessionPaneHeightRef = useRef(SESSION_PANE_DEFAULT_HEIGHT);
  const getDefaultSessionPaneHeight = useCallback(() => {
    if (!explorerOpen) return SESSION_PANE_DEFAULT_HEIGHT;
    const paneHeight = sessionPaneRef.current?.getBoundingClientRect().height;
    const explorerHeight = explorerSectionRef.current?.getBoundingClientRect().height;
    return paneHeight && explorerHeight
      ? Math.round((paneHeight + explorerHeight) / 2)
      : SESSION_PANE_DEFAULT_HEIGHT;
  }, [explorerOpen]);
  const getMaxSessionPaneHeight = useCallback(() => {
    if (!explorerOpen || !(selectedCwdProp || selectedCwd)) return SESSION_PANE_MAX_HEIGHT;
    const paneHeight = sessionPaneRef.current?.getBoundingClientRect().height ?? SESSION_PANE_DEFAULT_HEIGHT;
    const explorerHeight = explorerSectionRef.current?.getBoundingClientRect().height ?? EXPLORER_PANE_MIN_HEIGHT;
    return Math.max(
      SESSION_PANE_MIN_HEIGHT,
      paneHeight + explorerHeight - EXPLORER_PANE_MIN_HEIGHT,
    );
  }, [explorerOpen, selectedCwd, selectedCwdProp]);
  const sessionPaneResizer = useResizablePanel({
    ariaLabel: t("layout.resizeSidebarSections"),
    axis: "vertical",
    cssVariable: "--sidebar-session-pane-height",
    defaultWidth: SESSION_PANE_DEFAULT_HEIGHT,
    getDefaultWidth: getDefaultSessionPaneHeight,
    getMaxWidth: getMaxSessionPaneHeight,
    growthDirection: "down",
    maxWidth: SESSION_PANE_MAX_HEIGHT,
    minWidth: SESSION_PANE_MIN_HEIGHT,
    storageKey: "pi-web:sidebar-session-pane-height",
    widthRef: sessionPaneHeightRef,
  });
  const [listViewportH, setListViewportH] = useState(0);
  const [listScrollTop, setListScrollTop] = useState(0);
  const [focusedSessionId, setFocusedSessionId] = useState<string | null>(null);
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
  const listScrollRafRef = useRef<number | null>(null);
  const listScrollTopRef = useRef(0);
  const renderedListScrollTopRef = useRef(0);
  const handleListScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    listScrollTopRef.current = e.currentTarget.scrollTop;
    if (listScrollRafRef.current != null) return;
    listScrollRafRef.current = requestAnimationFrame(() => {
      listScrollRafRef.current = null;
      const nextTop = Math.floor(listScrollTopRef.current / SESSION_LIST_ITEM_HEIGHT) * SESSION_LIST_ITEM_HEIGHT;
      if (renderedListScrollTopRef.current === nextTop) return;
      renderedListScrollTopRef.current = nextTop;
      setListScrollTop(nextTop);
    });
  }, []);
  useLayoutEffect(() => {
    const el = listScrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) setListViewportH(entry.contentRect.height);
    });
    ro.observe(el);
    setListViewportH(el.clientHeight);
    listScrollTopRef.current = el.scrollTop;
    renderedListScrollTopRef.current = Math.floor(el.scrollTop / SESSION_LIST_ITEM_HEIGHT) * SESSION_LIST_ITEM_HEIGHT;
    setListScrollTop(renderedListScrollTopRef.current);
    return () => ro.disconnect();
  }, [sessionSearchActive]);

  const loadSessions = useCallback(async (showLoading = false, force = false, summary = false) => {
    const loadId = ++sessionLoadIdRef.current;
    sessionListLoadingRef.current = true;
    try {
      if (showLoading) setLoading(true);
      const res = await fetch(sessionListUrl(summary, force, executionEngine, connectionId), {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
          if (!response.ok) throw new Error("membership unavailable");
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
      sessionListVersionRef.current = data.sessionListVersion;
      // Status effects can run before React commits this catalogue. Publish to
      // the existing bridge ref now so an already listed running chat is not
      // mistaken for a missing chat and fetched a second time.
      sidebarBridgeStateRef.current.allSessions = catalogSessions;
      setAllSessions(catalogSessions);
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
          .filter((session) => session.relation?.kind !== "subagent")
          .map((session) => session.id),
      );
      const hasNativeUnreadField = executionEngine === "codex" && catalogSessions.some((session) => typeof session.unread === "boolean");
      if (hasNativeUnreadField) {
        const nextUnread = new Set(
          catalogSessions
            .filter((session) => session.relation?.kind !== "subagent" && session.unread === true)
            .map((session) => session.id),
        );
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
      setError(membershipNotice);
    } catch (e) {
      if (loadId === sessionLoadIdRef.current) setError(String(e));
    } finally {
      if (loadId === sessionLoadIdRef.current) {
        sessionListLoadingRef.current = false;
        setLoading(false);
      }
    }
  }, [executionEngine, connectionId]);

  const isMountedRef = useRef(true);
  const mountGenerationRef = useRef(0);
  useEffect(() => {
    isMountedRef.current = true;
    mountGenerationRef.current += 1;
    return () => {
      isMountedRef.current = false;
      mountGenerationRef.current += 1;
    };
  }, [executionEngine]);

  const [pinActionError, setPinActionError] = useState<string | null>(null);
  const [inFlightPinSessionIds, setInFlightPinSessionIds] = useState<ReadonlySet<string>>(new Set());
  const inFlightPinsRef = useRef<Map<string, Promise<boolean>>>(new Map());
  useEffect(() => { setPinActionError(null); }, [executionEngine]);

  const toggleNativeSessionPin = useCallback(async (sessionId: string): Promise<boolean> => {
    if (typeof sessionId !== "string" || !sessionId) {
      throw new Error("会话 ID 无效");
    }
    const inFlight = inFlightPinsRef.current.get(sessionId);
    if (inFlight) return inFlight;

    const currentGeneration = mountGenerationRef.current;
    const currentEngine = sidebarBridgeStateRef.current.executionEngine;
    setPinActionError(null);

    const promise = (async () => {
      const all = sidebarBridgeStateRef.current.allSessions;
      const target = all.find((s) => s.id === sessionId);
      if (!target) throw new Error("会话不存在");
      if (currentEngine !== "codex" || !isMountedRef.current ||
          !sessionId.startsWith("codex:") || target.nativeMetadata?.pinningSupported !== true ||
          typeof target.pinned !== "boolean") {
        throw new Error("该会话不支持原生置顶操作");
      }
      const targetAction = target.pinned ? "unpin" : "pin";
      const targetPinned = targetAction === "pin";

      let res: Response;
      try {
        res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: targetAction }),
        });
      } catch (err) {
        // 未知/网络错误之后只读 force 重取，不自动写重试
        if (
          isMountedRef.current &&
          mountGenerationRef.current === currentGeneration &&
          sidebarBridgeStateRef.current.executionEngine === currentEngine
        ) {
          void loadSessions(false, true);
        }
        throw err;
      }

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        // HTTP 错误之后只读 force 重取，不自动写重试
        if (
          isMountedRef.current &&
          mountGenerationRef.current === currentGeneration &&
          sidebarBridgeStateRef.current.executionEngine === currentEngine
        ) {
          void loadSessions(false, true);
        }
        throw new Error(data?.error || `置顶操作失败 (HTTP ${res.status})`);
      }
      const data = await res.json().catch(() => ({}));
      if (
        data?.ok !== true ||
        !data.session ||
        data.session.id !== sessionId ||
        typeof data.session.pinned !== "boolean" ||
        data.session.pinned !== targetPinned
      ) {
        // 未知/坏 ACK 之后只读 force 重取，不说‘会话已保留’或自动写重试
        if (
          isMountedRef.current &&
          mountGenerationRef.current === currentGeneration &&
          sidebarBridgeStateRef.current.executionEngine === currentEngine
        ) {
          void loadSessions(false, true);
        }
        throw new Error(data?.error || "置顶操作未获得原生确认");
      }
      const nextPinned = data.session.pinned;
      if (
        isMountedRef.current &&
        mountGenerationRef.current === currentGeneration &&
        sidebarBridgeStateRef.current.executionEngine === currentEngine
      ) {
        setAllSessions((prev) =>
          prev.map((s) => (s.id === sessionId ? { ...s, pinned: nextPinned } : s))
        );
        sidebarBridgeStateRef.current.allSessions = sidebarBridgeStateRef.current.allSessions.map((s) =>
          s.id === sessionId ? { ...s, pinned: nextPinned } : s
        );
        void loadSessions(false, true);
      }
      return nextPinned;
    })();

    inFlightPinsRef.current.set(sessionId, promise);
    setInFlightPinSessionIds((prev) => new Set(prev).add(sessionId));

    try {
      return await promise;
    } catch (error) {
      if (isMountedRef.current && mountGenerationRef.current === currentGeneration) {
        setPinActionError(error instanceof Error ? error.message : String(error));
      }
      throw error;
    } finally {
      if (inFlightPinsRef.current.get(sessionId) === promise) {
        inFlightPinsRef.current.delete(sessionId);
        // Busy follows the exact mutation promise across a reused A→Pi→A view.
        // Metadata/error ACKs remain fenced by their original view generation.
        if (isMountedRef.current) {
          setInFlightPinSessionIds((prev) => {
            const next = new Set(prev);
            next.delete(sessionId);
            return next;
          });
        }
      }
    }
  }, [loadSessions]);

  const codexTabSelectionRef = useRef<{ cwd: string | null; key: string | null }>({ cwd: null, key: null });
  const sidebarBridgeStateRef = useRef({
    loadSessions,
    allSessions,
    onSessionDeleted,
    unreadSessionIds,
    unreadHydrated,
    executionEngine,
    sessionFamilies: [] as unknown[],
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

  const inFlightCodexReadSyncRef = useRef<Set<string>>(new Set());
  const syncCodexReadToNative = useCallback((ids: readonly string[]) => {
    for (const sessionId of ids) {
      if (!sessionId.startsWith("codex:") || inFlightCodexReadSyncRef.current.has(sessionId)) continue;
      inFlightCodexReadSyncRef.current.add(sessionId);
      void fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "read" }),
      }).catch(() => {}).finally(() => {
        inFlightCodexReadSyncRef.current.delete(sessionId);
      });
    }
  }, []);

  const markSessionsRead = useCallback((ids: readonly string[], explicit = false) => {
    if (!sidebarBridgeStateRef.current.unreadHydrated) return;
    const frozenIds = [...new Set(ids)];
    const engine = sidebarBridgeStateRef.current.executionEngine;
    if (explicit && sidebarBridgeStateRef.current.unreadHydrated) {
      const envelope = (window as unknown as { __PI_WEB_TAB_STATUS_CONTEXT__?: unknown }).__PI_WEB_TAB_STATUS_CONTEXT__;
      for (const id of frozenIds) void acknowledgeExplicitRead(envelope, engine, id, performance.now());
    }
    const hadLocalUnread = frozenIds.some(id => sidebarBridgeStateRef.current.unreadSessionIds.has(id));
    const hasNativeUnread = engine === "codex" && (hadLocalUnread || frozenIds.some(id =>
      sidebarBridgeStateRef.current.allSessions.some(session => session.id === id && session.unread === true)));
    if (hasNativeUnread) {
      syncCodexReadToNative(frozenIds);
    }
    let watermarkUpdated = false;
    for (const id of frozenIds) {
      const sessionMeta = sidebarBridgeStateRef.current.allSessions.find((session) => session.id === id);
      if (recordSessionReadWatermark(id, sessionMeta ? { id, messageCount: sessionMeta.messageCount } : { id }, { hasLoadedSession: Boolean(sessionMeta) })) {
        watermarkUpdated = true;
      }
    }
    if (watermarkUpdated) {
      void persistReadWatermarksToServer();
    }
    if (!hadLocalUnread) {
      recordNativeUnreadDelta(window.localStorage, UNREAD_SESSIONS_STORAGE_KEY, engine, frozenIds, false, { onlyIfTracked: true });
      return;
    }
    sidebarBridgeStateRef.current.unreadSessionIds = updateUnreadIds(sidebarBridgeStateRef.current.unreadSessionIds, frozenIds, false);
    saveUnreadSessionIds(sidebarBridgeStateRef.current.unreadSessionIds, engine, { ids: frozenIds, unread: false });
    setUnreadSessionIds(prev => updateUnreadIds(prev, frozenIds, false));
  }, [syncCodexReadToNative]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const ledgerKey = nativeUnreadLedgerKey(executionEngine);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== ledgerKey || !sidebarBridgeStateRef.current.unreadHydrated) return;
      const { newlyRead, newlyUnread } = diffNativeUnreadLedger(event.oldValue, event.newValue);
      if (!newlyRead.length && !newlyUnread.length) return;
      if (newlyUnread.length > 0) recordUnreadCompletions(newlyUnread);
      let next = updateUnreadIds(sidebarBridgeStateRef.current.unreadSessionIds, newlyRead, false);
      next = updateUnreadIds(next, newlyUnread, true);
      sidebarBridgeStateRef.current.unreadSessionIds = next;
      try { persistNativeUnread(window.sessionStorage, executionEngine, next); } catch { /* Storage unavailable. */ }
      setUnreadSessionIds((prev) => {
        let updated = updateUnreadIds(prev, newlyRead, false);
        updated = updateUnreadIds(updated, newlyUnread, true);
        return updated.size === prev.size && [...updated].every(id => prev.has(id)) ? prev : updated;
      });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [executionEngine]);

  useEffect(() => {
    const viewed = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; engine?: string; generation?: number }>).detail;
      if (detail?.engine === executionEngine && detail.sessionId === selectedSessionId && isCurrentUnreadGeneration(detail.sessionId, detail.generation) && document.visibilityState === "visible") {
        markSessionsRead([detail.sessionId]);
      }
    };
    window.addEventListener("pi-web-session-content-viewed", viewed);
    return () => window.removeEventListener("pi-web-session-content-viewed", viewed);
  }, [executionEngine, selectedSessionId, markSessionsRead]);

  useEffect(() => registerNativeWatermarksBridge(), []);

  useEffect(() => {
    if (!unreadHydrated) return;
    window.dispatchEvent(new Event("pi-web-unread-hydrated"));
    if (isEnhancementPluginEnabled("session-pin-archive")) {
      void syncManifestReadWatermarks();
    }
  }, [unreadHydrated]);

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
    return registerEnhancementSidebarBridge({
      refreshSessions: (showLoading = false, force = false) =>
        sidebarBridgeStateRef.current.loadSessions(showLoading, force),
      getRawSessions: () => sidebarBridgeStateRef.current.allSessions.filter((session) => !session.submissionPending),
      getSessionGroups: () => sidebarBridgeStateRef.current.sessionFamilies || [],
      getExecutionEngine: () => sidebarBridgeStateRef.current.executionEngine,
      rerenderSessions: () => {
        setDecorationRevision((revision) => revision + 1);
      },
      notifySessionDeleted: (sessionId: string) => {
        sidebarBridgeStateRef.current.onSessionDeleted?.(sessionId);
      },
      isUnreadReady: () => sidebarBridgeStateRef.current.unreadHydrated,
      setUnreadSession: (sessionId: string, isUnread: boolean, explicit = false) => {
        if (!sessionId || !sidebarBridgeStateRef.current.unreadHydrated) return;
        const shouldBeUnread = Boolean(isUnread);
        if (!shouldBeUnread) { markSessionsRead([sessionId], explicit); return; }
        recordUnreadCompletions([sessionId]);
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
      const initialRead = bootstrap ? Promise.resolve() : loadSessions(true, false, true);
      void initialRead.then(() => {
        if (!active || executionEngine === "codex") return;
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

  // Only the server can raise a file-manager window, and only when the browser
  // runs on that same machine. Ask it once so the button can pick the right
  // label (Explorer / Finder / generic) and disable itself when unavailable.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/open-in-explorer")
      .then((res) => res.ok ? res.json() as Promise<FileManagerAvailability> : null)
      .then((data) => { if (!cancelled && data) setFileManager(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // A failure belongs to the project it happened on.
  useEffect(() => {
    setFileManagerError(null);
  }, [selectedCwd, selectedCwdProp]);

  const openInFileManager = useCallback(async () => {
    const dir = selectedCwd ?? selectedCwdProp;
    if (!dir) return;
    try {
      const res = await fetch("/api/open-in-explorer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: dir }),
      });
      if (res.ok) {
        setFileManagerError(null);
        return;
      }
      const data = await res.json().catch(() => ({})) as { error?: string };
      setFileManagerError(data.error ?? `HTTP ${res.status}`);
    } catch (error) {
      setFileManagerError(error instanceof Error ? error.message : String(error));
    }
  }, [selectedCwd, selectedCwdProp]);

  const fileManagerLabel = t(
    fileManager?.platform === "darwin"
      ? "sidebar.openInFinder"
      : fileManager?.platform === "win32"
        ? "sidebar.openInExplorer"
        : "sidebar.openInFileManager",
  );
  const fileManagerUnavailable = fileManager?.supported === false;
  const fileManagerErrorMessage = fileManagerError
    ? t(FILE_MANAGER_ERROR_KEYS[fileManagerError] ?? fileManagerError)
    : null;

  // Persist unread markers so they survive a browser refresh before the user
  // has actually opened the completed session.
  useEffect(() => {
    if (unreadHydrated) saveUnreadSessionIds(unreadSessionIds, executionEngine);
  }, [unreadHydrated, unreadSessionIds]);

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
        ...(executionEngine === "codex" ? { codexSelection: codexTabSelectionRef.current } : {}),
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
      if (!stopped) expiryTimer = setTimeout(() => {
        if (document.visibilityState === "visible") unavailable();
        else invalidateSnapshot(); // A suspended native picker is not a transport failure.
      }, 12000);
    };
    const accept = (data: { runningSessionIds: string[]; nativeUnreadSessionIds?: string[]; completionNotificationSuppressedSessionIds?: string[];
      statusSnapshot?: { epoch: string; revision: number; executions: { state: string; sessionId: string; terminalEntryId?: string }[] };
      collaborationWaitingSessions?: Record<string, { status: "waiting" | "handoff"; ownerNode: string; ownerTitle: string; addon: string }>;
      collaborationAuthorityAvailable?: boolean;
    }, fromHttp = false, catalog?: SessionInfo[]) => {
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
        const nextNativeUnread = new Set(
          data.nativeUnreadSessionIds.filter((id): id is string => typeof id === "string" && !inFlightCodexReadSyncRef.current.has(id))
        );
        sidebarBridgeStateRef.current.unreadSessionIds = nextNativeUnread;
        if (sidebarBridgeStateRef.current.unreadHydrated) {
          saveUnreadSessionIds(nextNativeUnread, executionEngine);
        }
        setUnreadSessionIds((prev) => (prev.size === nextNativeUnread.size && [...prev].every((id) => nextNativeUnread.has(id)) ? prev : nextNativeUnread));
      }
      if (data.collaborationAuthorityAvailable === false) {
        // 权威断线不能把 waiting{} 清成空闲，保留已知等待/unknown 橙色，绝不拖垮 native running 状态
        if (data.collaborationWaitingSessions && typeof data.collaborationWaitingSessions === "object") {
          setWaitingSessions(data.collaborationWaitingSessions);
        }
      } else if (data.collaborationWaitingSessions && typeof data.collaborationWaitingSessions === "object") {
        setWaitingSessions(data.collaborationWaitingSessions);
      } else {
        setWaitingSessions({});
      }
      setRunningStatusHealthy(true);
      publish(data, catalog);
      armExpiry();
      if (fromHttp) channel?.postMessage({ payload: data, at: Date.now(), catalog: sidebarBridgeStateRef.current.allSessions.filter(session => !session.submissionPending) });
      return true;
    };
    if (channel) channel.onmessage = event => {
      if (event.data?.payload && Date.now() - event.data.at < 12000 && accept(event.data.payload, false, event.data.catalog)) {
        // A fresh sibling snapshot makes another background request unnecessary.
        if (document.visibilityState !== "visible") schedule();
      }
    };
    const schedule = () => {
      clearTimer();
      if (!stopped) timer = setTimeout(() => void poll(), document.visibilityState === "visible" ? RUNNING_SESSIONS_POLL_MS : BACKGROUND_STATUS_POLL_MS);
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
          if (res.status === 401 || res.status === 403) unavailable();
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
        if (executionEngine === "codex" && performance.now() - startedAt >= 12000) {
          unavailable();
          diagnostic.fail(new Error("Status snapshot expired"), { status: responseStatus });
          return;
        }
        if (accept(data, true)) diagnostic.success();
        else diagnostic.fail(new SyntaxError("Status snapshot rejected"), { status: responseStatus });
        if (data.sessionListVersion !== sessionListVersionRef.current && !sessionListLoadingRef.current) void loadSessions();
      } catch (error) {
        const aborted = stopped || controller !== current || current.signal.reason === "tab-hidden";
        if (aborted && !timedOut) outcome = "aborted";
        diagnostic.fail(error, { status: responseStatus, timedOut, cancelled: aborted });
        if (!stopped && controller === current && current.signal.reason !== "tab-hidden") {
          // Discard stale task indicators immediately, but let the existing
          // visible freshness deadline distinguish one failed read from outage.
          invalidateSnapshot();
        }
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
        clearTimer();
        armExpiry();
        void poll();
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
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pageshow", onPageShow);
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
    };
  }, [loadSessions, executionEngine, connectionId]);

  useEffect(() => registerSessionPreloadBridge(), []);
  useEffect(() => {
    updateSessionPreloadCatalog(allSessions.filter((session) => !session.submissionPending), runningSessionIds, unreadSessionIds, selectedSessionId ?? null);
  }, [allSessions, runningSessionIds, unreadSessionIds, selectedSessionId]);

  useEffect(() => {
    onRunningSessionIdsChange?.(runningSessionIds);
  }, [onRunningSessionIdsChange, runningSessionIds]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent("pi-web-session-catalog", { detail: { sessions: allSessions.filter(session => !session.submissionPending) } }));
  }, [allSessions]);

  useEffect(() => {
    onSessionsChange?.(serverSessions);
  }, [serverSessions, onSessionsChange]);

  useEffect(() => {
    if (!runningStatusHealthy) {
      previousRunningSessionIdsRef.current = new Set();
      return;
    }
    const previous = previousRunningSessionIdsRef.current;
    const completedInBackground = [...previous].filter((id) => !runningSessionIds.has(id));
    const knownSubagentIds = new Set(
      allSessions
        .filter((session) => session.relation?.kind === "subagent")
        .map((session) => session.id),
    );
    const completedWithNotifications = completedInBackground.filter(
      (id) => completedReceiptIdsRef.current.has(id) && !previousSuppressedCompletionSessionIdsRef.current.has(id) && !knownSubagentIds.has(id),
    );
    const newlyRunning = [...runningSessionIds].filter((id) => !previous.has(id));

    if (completedWithNotifications.length > 0) {
      const unreadCompletions = executionEngine === "pi" ? completedWithNotifications.filter(id =>
        !hasViewedPiTerminalEntry(id, completedReceiptIdsRef.current.get(id))) : completedWithNotifications;
      recordUnreadCompletions(unreadCompletions);
      if (unreadCompletions.length > 0) setUnreadSessionIds((prev) => {
        const next = new Set(prev);
        // Starting a new run must not erase an older unread result.
        unreadCompletions.forEach((id) => next.add(id));
        saveUnreadSessionIds(next, executionEngine, { ids: unreadCompletions, unread: true });
        return next;
      });
    }
    const hasUnlistedRunningSession = newlyRunning.some(
      (id) => !sidebarBridgeStateRef.current.allSessions.some((session) => session.id === id),
    );
    if ((completedInBackground.length > 0 || hasUnlistedRunningSession) && !sessionListLoadingRef.current) {
      loadSessions(false, true);
    }
    if (completedWithNotifications.length > 0) {
      onBackgroundTaskDone?.();
    }

    previousRunningSessionIdsRef.current = runningSessionIds;
    previousSuppressedCompletionSessionIdsRef.current = new Set(
      [...runningSessionIds].filter(
        (id) => currentSuppressedCompletionSessionIdsRef.current.has(id) || knownSubagentIds.has(id),
      ),
    );
  }, [runningStatusHealthy, runningSessionIds, selectedSessionId, allSessions, loadSessions, onBackgroundTaskDone, executionEngine]);

  // Read state is cleared only after the ChatWindow reports rendered content.

  useEffect(() => {
    const previousKey = previousExplorerRefreshKeyRef.current;
    previousExplorerRefreshKeyRef.current = explorerRefreshKey;
    if (
      previousKey !== undefined &&
      explorerRefreshKey !== undefined &&
      previousKey !== explorerRefreshKey
    ) {
      setExplorerKey((k) => k + 1);
    }
  }, [explorerRefreshKey]);

  useEffect(() => {
    fetch(`/api/home?engine=${executionEngine}${connectionId && connectionId !== "legacy" ? `&connectionId=${encodeURIComponent(connectionId)}` : ""}`).then((r) => r.json()).then((d: { home?: string }) => {
      if (d.home) setHomeDir(d.home);
    }).catch(() => {});
  }, [executionEngine, connectionId]);

  const restoredRef = useRef(false);

  const registeredCodexProjects = useMemo(() => (
    isCodexEngine && codexProjectCatalogStatus === "ready"
      ? codexProjects
      : []
  ), [isCodexEngine, codexProjectCatalogGeneration, codexProjectCatalogStatus, codexProjects, connectionId]);
  const codexProjectsByKey = useMemo(() => new Map(registeredCodexProjects.map((project) => [project.key, project])), [registeredCodexProjects]);
  const recentProjects = useMemo(() => hiddenProjects
    ? filterHiddenProjects(isCodexEngine ? registeredCodexProjects : getRecentProjects(allSessions), hiddenProjects, hiddenScope)
    : [], [isCodexEngine, registeredCodexProjects, allSessions, hiddenProjects, hiddenScope]);
  const projectSelection = useCallback((root: string, key: string, name?: string): ProjectSelection => ({
    root,
    key,
    name,
  }), []);

  /** Resolve both display root and stable identity from server-provided data. */
  const projectFor = useCallback((cwd: string | null): ProjectSelection | null => {
    if (!cwd) return null;
    if (isCodexEngine) {
      if (codexProjectCatalogStatus !== "ready") return null;
      const selectedSession = selectedSessionId
        ? allSessions.find((session) => session.id === selectedSessionId && session.cwd === cwd)
        : undefined;
      const sessionForCwd = selectedSession ?? allSessions.find((session) => session.cwd === cwd);
      if (sessionForCwd) {
        const key = codexWorkspaceKeyOf(sessionForCwd);
        const project = key ? codexProjectsByKey.get(key) : undefined;
        return project ? projectSelection(project.root, project.key, project.name) : null;
      }
      if (validatedProject?.cwd === cwd && validatedProject.codexWorkspaceKey) {
        const project = codexProjectsByKey.get(validatedProject.codexWorkspaceKey);
        return project ? projectSelection(project.root, project.key, project.name) : null;
      }
      if (worktreeState && (worktreeState.forCwd === cwd || worktreeState.worktrees.some((w) => w.path === cwd))) {
        const project = worktreeState.codexWorkspaceKey
          ? codexProjectsByKey.get(worktreeState.codexWorkspaceKey) : undefined;
        return project ? projectSelection(project.root, project.key, project.name) : null;
      }
      if (validatedProject?.cwd === cwd) {
        const exactRoot = registeredCodexProjects.find((entry) => entry.cwd === cwd);
        return exactRoot ? projectSelection(exactRoot.root, exactRoot.key, exactRoot.name) : null;
      }
      const project = registeredCodexProjects.find((entry) => entry.cwd === cwd);
      return project ? projectSelection(project.root, project.key, project.name) : null;
    }
    // /api/cwd/validate resolves identity before a custom path becomes active,
    // preventing one render with a raw path key from looking like a switch.
    if (validatedProject?.cwd === cwd) {
      return projectSelection(validatedProject.root, validatedProject.key);
    }
    if (worktreeState && worktreeState.forCwd === cwd) {
      return projectSelection(worktreeState.projectRoot, worktreeState.projectKey);
    }
    // Any path in the loaded worktree list belongs to that project — covers
    // worktrees without sessions, so switching to them keeps the row mounted.
    if (worktreeState?.worktrees.some((w) => w.path === cwd)) {
      return projectSelection(worktreeState.projectRoot, worktreeState.projectKey);
    }
    const match = allSessions.find((session) => (
      session.cwd === cwd || (session.projectRoot ?? session.cwd) === cwd
    ));
    return match
      ? projectSelection(match.projectRoot ?? match.cwd, workspaceKeyOf(match))
      : projectSelection(cwd, cwd);
  }, [isCodexEngine, codexProjectCatalogStatus, selectedSessionId, allSessions, codexProjectsByKey, registeredCodexProjects, validatedProject, worktreeState, projectSelection]);

  // A worktree/session refresh can hydrate the stable key without changing
  // cwd, so notify when either changes. The parent treats same-cwd key changes
  // as identity hydration rather than a workspace switch.
  const lastNotifiedProjectRef = useRef<{ cwd: string | null; key: string | null } | null>(null);
  useEffect(() => {
    const project = projectFor(selectedCwd);
    const previous = lastNotifiedProjectRef.current;
    if (previous?.cwd === selectedCwd && previous.key === (project?.key ?? null)) return;
    lastNotifiedProjectRef.current = { cwd: selectedCwd, key: project?.key ?? null };
    onCwdChange?.(
      selectedCwd,
      project?.root ?? null,
      project?.key ?? null,
    );
  }, [selectedCwd, onCwdChange, projectFor]);

  // Sync the worktree switcher to the selected session's cwd. Sessions of all
  // worktrees in a project share one list, so clicking a session from another
  // worktree should move the effective cwd there. Only fires when the prop
  // value changes, so a manual switcher change is not snapped back.
  const lastSyncedCwdPropRef = useRef<string | null>(null);
  useEffect(() => {
    if (selectedCwdProp && selectedCwdProp !== lastSyncedCwdPropRef.current) {
      lastSyncedCwdPropRef.current = selectedCwdProp;
      setSelectedCwd(selectedCwdProp);
    }
  }, [selectedCwdProp]);

  // Load worktrees for the current effective cwd
  const [wtRefreshKey, setWtRefreshKey] = useState(0);
  useLayoutEffect(() => {
    if (!selectedCwd) {
      setWorktreeState(null);
      return;
    }
    let cancelled = false;
    fetch(`/api/worktrees?cwd=${encodeURIComponent(selectedCwd)}&engine=${executionEngine}${connectionId && connectionId !== "legacy" ? `&connectionId=${encodeURIComponent(connectionId)}` : ""}`)
      .then((r) => r.json())
      .then((d: { projectRoot?: string; projectKey?: string; codexWorkspaceKey?: string; isGit?: boolean; isTopLevel?: boolean; currentWorktreePath?: string | null; worktrees?: WorktreeEntry[]; error?: string }) => {
        if (cancelled) return;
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
  }, [executionEngine, connectionId, selectedCwd, wtRefreshKey, refreshKey]);

  // Auto-select cwd and restore session from URL on first load
  useEffect(() => {
    if ((allSessions.length === 0 && !(isCodexEngine && registeredCodexProjects.length > 0)) || skipInitialProjectSelection) return;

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
  }, [allSessions, selectedCwd, initialSessionId, skipInitialProjectSelection, executionEngine, isCodexEngine, registeredCodexProjects, onSelectSession, onInitialRestoreDone, hiddenProjects, hiddenScope, recentProjects]);

  // Restore an explicit Pi URL or per-tab session when the first catalogue is
  // incomplete. A missing row is not evidence that the session is gone.
  useEffect(() => {
    if (skipInitialProjectSelection || executionEngine !== "pi" || !initialSessionId || initialSessionId.startsWith("codex:") || restoredRef.current || selectedSessionId) return;
    const controller = new AbortController();
    const initialSearch = window.location.search;
    const stillOwnsRestore = () => !controller.signal.aborted && !restoredRef.current && !selectedSessionId
      && window.location.search === initialSearch;
    void (async () => {
      try {
        const response = await fetch(`/api/sessions/${encodeURIComponent(initialSessionId)}?lookup=1&restore=1`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        });
        if (!response.ok) throw new Error(response.status === 404 ? "会话不存在或已归档，请检查会话链接。" : "会话恢复失败，请刷新后重试。");
        const data = await response.json() as { info?: SessionInfo };
        if (!data.info || data.info.id !== initialSessionId || typeof data.info.cwd !== "string" || !data.info.cwd) {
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
        const message = error instanceof Error && ["会话不存在或已归档，请检查会话链接。", "会话信息不完整，请刷新后重试。"].includes(error.message)
          ? error.message : "会话恢复失败，请刷新后重试。";
        setInitialRestoreError(message);
      }
    })();
    return () => controller.abort();
  }, [executionEngine, initialSessionId, onSelectSession, selectedSessionId, skipInitialProjectSelection]);

  // Restore an explicit Codex link without waiting for the full catalogue.
  // The server validates both the immutable source and the returned metadata.
  useEffect(() => {
    if (skipInitialProjectSelection || executionEngine !== "codex" || !initialSessionId?.startsWith("codex:") || restoredRef.current || selectedSessionId) return;
    const controller = new AbortController();
    const stillOwnsRestore = () => !controller.signal.aborted && !restoredRef.current
      && new URLSearchParams(window.location.search).get("session") === initialSessionId;
    void (async () => {
      try {
        const response = await fetch(`/api/sessions/${encodeURIComponent(initialSessionId)}?lookup=1&restore=1`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        });
        if (!response.ok) throw new Error(response.status === 404 ? "会话不存在或已归档，请检查会话链接。" : "会话恢复失败，请刷新后重试。");
        const data = await response.json() as { info?: SessionInfo };
        if (!data.info || data.info.id !== initialSessionId || typeof data.info.cwd !== "string" || !data.info.cwd) {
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
    })();
    return () => controller.abort();
  }, [executionEngine, initialSessionId, onInitialRestoreDone, onSelectSession, selectedSessionId, skipInitialProjectSelection]);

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
        body: JSON.stringify({ cwd: path, engine: executionEngine, ...(connectionId && connectionId !== "legacy" ? { connectionId } : {}) }),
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
    } catch (e) {
      setCustomPathError(e instanceof Error ? e.message : String(e));
    } finally {
      setCustomPathValidating(false);
    }
  }, [customPathValue, customPathValidating, executionEngine, connectionId]);

  const handleCustomPathClick = useCallback(() => {
    setCustomPathOpen(true);
    setCustomPathError(null);
    setDropdownOpen(false);
  }, []);
  const handleDefaultCwd = useCallback(async () => {
    try {
      const res = await fetch(`/api/default-cwd?engine=${executionEngine}${connectionId && connectionId !== "legacy" ? `&connectionId=${encodeURIComponent(connectionId)}` : ""}`, { method: "POST" });
      const data = await res.json() as { cwd?: string; error?: string };
      if (data.cwd) {
        setSelectedCwd(data.cwd);
        setCustomPathOpen(false);
        setCustomPathError(null);
        setDropdownOpen(false);
      }
    } catch {
      // ignore
    }
  }, [executionEngine, connectionId]);

  const handleCreateWorktree = useCallback(async () => {
    const branch = wtNewBranch.trim();
    if (!branch || wtBusy || !worktreeState) return;
    setWtBusy(true);
    setWtError(null);
    try {
      const res = await fetch("/api/worktrees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: worktreeState.projectRoot, branch, engine: executionEngine, ...(connectionId && connectionId !== "legacy" ? { connectionId } : {}) }),
      });
      const data = await res.json().catch(() => ({})) as { path?: string; error?: string };
      if (!res.ok || data.error || !data.path) {
        setWtError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      setWtNewOpen(false);
      setWtNewBranch("");
      setWtDropdownOpen(false);
      // Optimistically register the new worktree so projectFor() resolves
      // it to the main repo before the refetch lands (keeps AppShell from
      // treating the new cwd as a different project).
      setWorktreeState((prev) => prev ? {
        ...prev,
        forCwd: data.path!,
        currentWorktreePath: data.path!,
        worktrees: [...prev.worktrees, { path: data.path!, branch, isMain: false }],
      } : prev);
      setSelectedCwd(data.path);
      setWtRefreshKey((k) => k + 1);
    } catch (e) {
      setWtError(e instanceof Error ? e.message : String(e));
    } finally {
      setWtBusy(false);
    }
  }, [wtNewBranch, wtBusy, worktreeState, executionEngine, connectionId]);

  const handleRemoveWorktree = useCallback(async (path: string, force: boolean) => {
    if (!worktreeState || wtBusy) return;
    if (isCodexEngine) {
      setWtError("Codex 执行端不支持通过网页删除工作树，请在 WSL 终端中管理");
      return;
    }
    setWtBusy(true);
    setWtError(null);
    try {
      const res = await fetch("/api/worktrees", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: worktreeState.projectRoot, path, force, engine: executionEngine, ...(connectionId && connectionId !== "legacy" ? { connectionId } : {}) }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string; dirty?: boolean };
      if (!res.ok) {
        if (data.dirty && !force) {
          // Dirty worktree — ask the user to confirm a force removal
          setWtConfirmRemove(path);
          return;
        }
        setWtError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      setWtConfirmRemove(null);
      if (currentWorktreePath === path) setSelectedCwd(worktreeState.projectRoot);
      setWtRefreshKey((k) => k + 1);
    } catch (e) {
      setWtError(e instanceof Error ? e.message : String(e));
    } finally {
      setWtBusy(false);
    }
  }, [worktreeState, wtBusy, currentWorktreePath, executionEngine, connectionId, isCodexEngine]);

  // Close dropdowns on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
        setProjectFilter("");
      }
      if (wtDropdownRef.current && !wtDropdownRef.current.contains(e.target as Node)) {
        setWtDropdownOpen(false);
        setWtNewOpen(false);
        setWtNewBranch("");
        setWtError(null);
        setWtConfirmRemove(null);
        setWtFilter("");
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // Clicking a session moves the effective cwd to that session's worktree.
  // Done on the click path (not via the selectedCwd prop sync) so it also
  // works when the prop value won't change — e.g. re-clicking the already
  // open session after manually switching worktrees.
  const handleSelectSessionFromList = useCallback((s: SessionInfo, entryId?: string, blockIndex?: number) => {
    if (s.submissionPending) return;
    restoredRef.current = true;
    selectedGenerationRef.current += 1;
    selectedCatalogCandidateRef.current = s;
    setInitialRestoreError(null);
    setAllSessions((current) => current.some((session) => session.id === s.id) ? current : [s, ...current]);
    if (s.cwd) setSelectedCwd(s.cwd);
    onSelectSession(s, false, entryId, blockIndex);
  }, [onSelectSession]);

  const handleUnavailableSearchSession = useCallback((sessionId: string) => {
    if (selectedCatalogCandidateRef.current?.id === sessionId) selectedCatalogCandidateRef.current = null;
    setAllSessions((current) => current.filter((session) => session.id !== sessionId));
    void loadSessions(false, true);
  }, [loadSessions]);

  const lastNewSessionTapRef = useRef(0);
  const handleNewSession = useCallback(() => {
    const now = Date.now();
    if (now - lastNewSessionTapRef.current < 350) return;
    lastNewSessionTapRef.current = now;
    const effectiveCwd = selectedCwd ?? selectedCwdProp ?? recentProjects[0]?.root ?? (isCodexEngine ? null : homeDir || null);
    if (!effectiveCwd) return;
    restoredRef.current = true;
    selectedGenerationRef.current += 1;
    selectedCatalogCandidateRef.current = null;
    setInitialRestoreError(null);
    // Generate a temporary UUID client-side — no backend call needed.
    // Pi will be spawned lazily when the user sends the first message.
    const tempId = typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    onNewSession?.(tempId, effectiveCwd, executionEngine);
  }, [selectedCwd, selectedCwdProp, recentProjects, onNewSession, executionEngine, isCodexEngine]);

  const hiddenInScope = useMemo(() => (hiddenProjects ?? []).filter(project => project.engine === hiddenScope.engine && project.connectionId === hiddenScope.connectionId), [hiddenProjects, hiddenScope]);
  const showProjectFilter = recentProjects.length > 8;
  const visibleProjects = useMemo(() => {
    const query = projectFilter.trim().toLowerCase();
    return query
      ? recentProjects.filter((project) => project.root.toLowerCase().includes(query) || project.name?.toLowerCase().includes(query))
      : recentProjects;
  }, [projectFilter, recentProjects]);

  // Sessions of every worktree in the selected project are shown together
  const selectedProject = useMemo(() => projectFor(selectedCwd), [projectFor, selectedCwd]);
  codexTabSelectionRef.current = { cwd: selectedCwd, key: isCodexEngine ? selectedProject?.key ?? null : null };
  useEffect(() => {
    if (!isCodexEngine) return;
    const win = window as unknown as { __PI_WEB_TAB_STATUS_CONTEXT__?: Record<string, unknown> };
    const previous = win.__PI_WEB_TAB_STATUS_CONTEXT__;
    if (!previous || previous.engine !== "codex") return;
    // Reuse the sidebar's registered-project identity for the favicon. A
    // worktree cwd and its registered project can have different paths.
    const detail = { ...previous, codexSelection: { cwd: selectedCwd, key: selectedProject?.key ?? null } };
    win.__PI_WEB_TAB_STATUS_CONTEXT__ = detail;
    window.dispatchEvent(new CustomEvent("pi-web-project-status", { detail }));
  }, [isCodexEngine, selectedCwd, selectedProject?.key]);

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
    ? `当前工作区：${currentProjectStatus.label}；其他工作区：${otherProjectStatus?.label || "无运行或待回复任务"}`
    : t("sidebar.newActivity");

  const filteredSessions = useMemo(
    () => {
      if (!selectedProject) return isCodexEngine
        ? allSessions.filter((session) => (
          (session.submissionPending && session.cwd === selectedCwd)
          || (codexProjectCatalogStatus === "ready" && selectedSessionId !== null && session.id === selectedSessionId)
        ))
        : allSessions;
      const projectIds = new Set(sessionsForProject(allSessions, selectedProject.key, isCodexEngine ? selectedCwd : null, isCodexEngine ? "codex" : "pi").map((session) => session.id));
      return allSessions.filter((session) => projectIds.has(session.id)
        || (session.submissionPending && session.cwd === selectedCwd));
    },
    [allSessions, selectedProject, selectedCwd, isCodexEngine, codexProjectCatalogStatus, selectedSessionId],
  );
  const showWorktreeSwitcher = Boolean(
    !isCodexEngine
    && worktreeState?.isGit
    && worktreeState.isTopLevel
    && selectedCwd
    && selectedProject?.key === worktreeState.projectKey
  );
  useEffect(() => {
    if (isCodexEngine) setWtDropdownOpen(false);
  }, [isCodexEngine]);

  const sessionFamilies = useMemo(() => {
    // Filter/sort the individual roots first, then group only those still
    // visible. A missing parent must never make a matching child disappear.
    const sorted = processEnhancementSessionGroups(listSessionFamilies(filteredSessions));
    const grouped = groupWorkgroupSidebarFamilies(sorted, workgroups, collapsedWorkgroups).map(family => {
      // Publish display geometry with the existing group snapshot, not browser tag caches.
      const decorate = <T extends { root: typeof family.root }>(row: T) => ({
        ...row, root: { ...row.root, nativeTagRow: mergeWorkgroupRoleTag(
          getEnhancementSessionTags(row.root.id, verifiedDecorations),
          getWorkgroupRoleTag(row.root.id, verifiedDecorations),
        ).length > 0 },
      });
      return { ...decorate(family), visibleWorkgroupChildren: family.visibleWorkgroupChildren.map(decorate) };
    });
    // Refresh the existing section-layout owner's authoritative group snapshot.
    return processEnhancementSessionGroups(grouped);
  }, [filteredSessions, decorationRevision, workgroups, collapsedWorkgroups, verifiedDecorations]);
  const orderedBatchSessionIds = useMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const family of sessionFamilies) {
      if (family.root.id && !seen.has(family.root.id)) {
        seen.add(family.root.id);
        ordered.push(family.root.id);
      }
      for (const child of family.visibleWorkgroupChildren) {
        if (child.root.id && !seen.has(child.root.id)) {
          seen.add(child.root.id);
          ordered.push(child.root.id);
        }
      }
    }
    return ordered;
  }, [sessionFamilies]);
  const handleBatchSelect = useCallback((sessionId: string, selected: boolean, range: boolean) => {
    selectSessionBatch(sessionId, selected, range, orderedBatchSessionIds);
  }, [orderedBatchSessionIds]);
  const handleCodexUnreadSync = useCallback((ids: string[], unread: boolean) => {
    const idSet = new Set(ids);
    const next = updateUnreadIds(sidebarBridgeStateRef.current.unreadSessionIds, ids, unread);
    sidebarBridgeStateRef.current.unreadSessionIds = next;
    if (sidebarBridgeStateRef.current.unreadHydrated) {
      saveUnreadSessionIds(next, "codex", { ids, unread });
    }
    setUnreadSessionIds(next);
    setAllSessions((prev) => prev.map((session) => (idSet.has(session.id) ? { ...session, unread } : session)));
  }, []);
  sidebarBridgeStateRef.current.sessionFamilies = sessionFamilies;
  useEffect(() => {
    const win = window as unknown as { __PI_ENH_GET_ORDERED_BATCH_SESSION_IDS__?: () => string[] };
    win.__PI_ENH_GET_ORDERED_BATCH_SESSION_IDS__ = () => orderedBatchSessionIds;
    return () => {
      delete win.__PI_ENH_GET_ORDERED_BATCH_SESSION_IDS__;
    };
  }, [orderedBatchSessionIds]);
  useEffect(() => {
    if (!openMenuSessionId) return;
    const rowIsVisible = sessionFamilies.some(family => family.root.id === openMenuSessionId
      || family.visibleWorkgroupChildren.some(child => child.root.id === openMenuSessionId));
    if (!rowIsVisible && retainedBatchMenuSessionId !== openMenuSessionId) {
      setOpenMenuSessionId(null);
      setOpenMenuAnchor(null);
    }
  }, [openMenuSessionId, retainedBatchMenuSessionId, sessionFamilies]);

  const initialDecorations = verifiedDecorations;
  const enhancedLayout = hasEnhancementSessionLayout();
  const sectionLayout = getEnhancementSessionSectionLayout(sessionFamilies);
  // Share exact prefix coordinates with both positioning and virtualization.
  // Recompute when decorations change, not on every scroll frame.
  const itemTops = useMemo(() => {
    if (enhancedLayout) return Array.from({ length: sessionFamilies.length + 1 }, (_, index) =>
      getEnhancementSessionItemTop(index, sessionFamilies, SESSION_LIST_ITEM_HEIGHT));
    const tops = [0];
    const rowHeight = (id: string) => SESSION_LIST_ITEM_HEIGHT + (mergeWorkgroupRoleTag(getEnhancementSessionTags(id, initialDecorations), getWorkgroupRoleTag(id, initialDecorations)).length ? 18 : 0);
    for (const family of sessionFamilies) tops.push(tops[tops.length - 1] + rowHeight(family.root.id)
      + family.visibleWorkgroupChildren.reduce((sum, child) => sum + rowHeight(child.root.id), 0));
    return tops;
  }, [enhancedLayout, sessionFamilies, initialDecorations, decorationRevision]);
  const openMenuFamilyIndex = openMenuSessionId ? sessionFamilies.findIndex(family => family.root.id === openMenuSessionId
    || family.visibleWorkgroupChildren.some(child => child.root.id === openMenuSessionId)) : -1;
  const virtualIndices = useMemo(() => getSessionListIndices(
    sessionFamilies.length,
    listScrollTop,
    listViewportH,
    sessionFamilies.findIndex((family) => family.root.id === focusedSessionId),
    itemTops,
    openMenuFamilyIndex >= 0 ? [openMenuFamilyIndex] : [],
  ), [focusedSessionId, openMenuFamilyIndex, listScrollTop, listViewportH, sessionFamilies, itemTops]);

  const anchorScope = JSON.stringify([executionEngine, connectionId, selectedCwd, selectedProject?.key]);
  const listAnchor = useRef<{
    el: HTMLDivElement; scope: string; ids: string[]; tops: typeof itemTops;
    top: number; applied: number; pending: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    const el = listScrollRef.current;
    if (!el || sessionSearchActive) {
      listAnchor.current = null;
      return;
    }
    const ids = sessionFamilies.map(family => family.root.id);
    const remember = () => {
      listAnchor.current = { el, scope: anchorScope, ids, tops: itemTops,
        top: el.scrollTop, applied: el.scrollTop, pending: false };
    };
    const old = listAnchor.current;
    const maxTop = el.scrollHeight - el.clientHeight;
    let retain = false;
    if (old?.el === el && old.scope === anchorScope && old.top > 0
        && el.scrollTop === Math.min(old.applied, maxTop)
        && (old.pending || ids.length !== old.ids.length || ids.some((id, i) => id !== old.ids[i]))) {
      const indices = new Map(ids.map((id, i) => [id, i]));
      const surviving = old.ids.flatMap((id, i) => {
        const index = indices.get(id);
        return index === undefined ? [] : [{ oldIndex: i, index }];
      });
      if (!ids.length) {
        retain = true;
      } else if (surviving.length && surviving.every((row, i) => !i || row.index > surviving[i - 1].index)) {
        const first = old.tops.findIndex((_, i) => old.tops[i + 1] > old.top);
        if (first >= 0) {
          // Prefer the first visible family, then its next survivor, then its predecessor.
          const row = surviving.find(row => row.oldIndex >= first) ?? surviving[surviving.length - 1];
          const inset = Math.min(old.top - old.tops[first], itemTops[row.index + 1] - itemTops[row.index] - 1);
          const target = itemTops[row.index] + inset;
          const bounded = Math.max(0, Math.min(target, maxTop));
          if (el.scrollTop !== bounded) el.scrollTop = bounded;
          listScrollTopRef.current = el.scrollTop;
          const windowTop = Math.floor(el.scrollTop / SESSION_LIST_ITEM_HEIGHT) * SESSION_LIST_ITEM_HEIGHT;
          if (renderedListScrollTopRef.current !== windowTop) {
            renderedListScrollTopRef.current = windowTop;
            setListScrollTop(windowTop);
          }
          retain = row.oldIndex !== first || target !== bounded;
        }
      }
    }
    if (retain && old) {
      // Keep the original anchor across an absence or clamp until it returns or the user scrolls.
      old.applied = el.scrollTop;
      old.pending = true;
    } else remember();
    const onScroll = () => {
      if (el.scrollTop !== listAnchor.current?.applied) remember();
    };
    el.addEventListener("scroll", onScroll);
    return () => el.removeEventListener("scroll", onScroll);
  }, [anchorScope, sessionFamilies, itemTops, sessionSearchActive]);

  useEffect(() => {
    const shortcutsHost = sessionPaneResizer.panelRef.current?.nextElementSibling as HTMLElement | null;
    if (!shortcutsHost) return;
    shortcutsHost.setAttribute("data-pi-enh-shortcuts-host", "true");
    return registerEnhancementOpenSettings(
      createSidebarShortcutsFallbackHandler(shortcutsHost),
      { fallback: true },
    );
  }, [sessionPaneResizer.panelRef]);

  return (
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
        style={{
          padding: "12px 10px 10px",
          borderBottom: "1px solid var(--border)",
          flexShrink: 0,
        }}
      >
        <div className="pi-native-sidebar-header-toolbar">
          <ExecutionEngineSwitcher engine={executionEngine} connected={runningStatusHealthy} codexEnabled={codexEnabled} onChange={onExecutionEngineChange} actions={
          <div className="pi-native-sidebar-header-actions">
            <button
              type="button"
              aria-label={t("sidebar.new")}
              onClick={handleNewSession}
              disabled={!selectedCwd}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
                background: "var(--bg-hover)",
                border: "1px solid var(--border)",
                color: selectedCwd ? "var(--text-muted)" : "var(--text-dim)",
                cursor: selectedCwd ? "pointer" : "not-allowed",
                height: 32,
                width: 32,
                padding: 0,
                borderRadius: 7,
                fontSize: 12,
                fontWeight: 500,
                letterSpacing: "-0.01em",
                flexShrink: 0,
                transition: "background 0.12s, color 0.12s, border-color 0.12s",
              }}
             title={selectedCwd ? t("sidebar.newSessionTitle", { path: selectedCwd }) : t("sidebar.selectProject")}
              onMouseEnter={(e) => {
                if (!selectedCwd) return;
                e.currentTarget.style.background = "var(--bg-selected)";
                e.currentTarget.style.color = "var(--accent)";
                e.currentTarget.style.borderColor = "rgba(37,99,235,0.35)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "var(--bg-hover)";
                e.currentTarget.style.color = selectedCwd ? "var(--text-muted)" : "var(--text-dim)";
                e.currentTarget.style.borderColor = "var(--border)";
              }}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <line x1="6" y1="1" x2="6" y2="11" />
                <line x1="1" y1="6" x2="11" y2="6" />
              </svg>
            </button>
            {(
              <button
                type="button"
                onClick={() => {
                  setSessionSearchOpen((open) => !open);
                  setWtDropdownOpen(false);
                }}
                title={`${t("sidebar.toggleSessionSearch")}${sessionSearchShortcutEnabled ? " (Ctrl+F)" : ""}`}
                aria-label={`${t("sidebar.toggleSessionSearch")}${sessionSearchShortcutEnabled ? " (Ctrl+F)" : ""}`}
                aria-expanded={sessionSearchOpen}
                aria-controls="session-search-input"
                data-pi-native-session-search-shortcut="true"
                className={`flex h-[32px] w-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] border border-border hover:bg-bg-selected focus-visible:outline-2 focus-visible:outline-accent ${sessionSearchOpen ? "bg-bg-selected text-accent" : "bg-bg-hover text-text-muted"}`}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setBatchModeError(null);
                try { sessionMenuCall("SET_SESSION_BATCH_MODE", !batch.active); }
                catch (error) { setBatchModeError(error instanceof Error ? error.message : "批量选择状态不可用"); }
              }}
              disabled={batch.busy || retainedBatchMenuSessionId !== null}
              title={batch.active ? "退出批量选择" : "批量选择会话"}
              aria-label={batch.active ? "退出批量选择" : "批量选择会话"}
              aria-pressed={batch.active}
              className={`flex h-[32px] w-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] border border-border hover:bg-bg-selected focus-visible:outline-2 focus-visible:outline-accent ${batch.active ? "bg-bg-selected text-accent" : "bg-bg-hover text-text-muted"}`}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="7" height="7" rx="1" /><path d="m4.5 6.5 1.5 1.5 3-3" />
                <path d="M14 5h7M14 12h7M14 19h7" /><rect x="3" y="15" width="7" height="7" rx="1" />
              </svg>
            </button>
          </div>} />
        </div>
        {batchModeError && <div role="alert" style={{ padding: "5px 10px", color: "#f87171", fontSize: 11, overflowWrap: "anywhere" }}>{batchModeError}</div>}

        {/* CWD picker */}
        <div ref={dropdownRef} data-pi-native-workspace-picker="true" data-pi-workspace-hover={workspaceHoverEnabled ? "true" : undefined} style={{ position: "relative" }}>
          <button data-pi-native-project-status="true" data-pi-enh-current-project={selectedProject?.key || ""}
            onClick={() => setDropdownOpen((v) => !v)}
            title={selectedProject?.root ?? selectedCwd ?? ""}
            data-current-cwd={selectedCwd ?? selectedCwdProp ?? ""}
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              minWidth: 0,
              padding: "6px 10px",
              background: selectedCwd ? "var(--bg-hover)" : "rgba(37,99,235,0.06)",
              border: selectedCwd ? "1px solid var(--border)" : "1px solid rgba(37,99,235,0.4)",
              borderRadius: 7,
              cursor: "pointer",
              fontSize: 12,
              color: "var(--text)",
              textAlign: "left",
              transition: "border-color 0.15s, background 0.15s",
            }}
          >
            {selectedCwd ? (
              <PathLabel
                text={selectedProject?.name ?? displayCwd(selectedProject?.root ?? selectedCwd, homeDir)}
                style={{
                  flex: 1,
                  fontFamily: "var(--font-mono)",
                  fontSize: 11,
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
                  fontFamily: "var(--font-mono)",
                  fontSize: 11,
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
                style={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, marginLeft: 6, background: "var(--accent)" }} />
            ) : null}
          </button>

          <AnimatedDropdown
            open={dropdownOpen}
            style={{
              position: "absolute",
              top: "calc(100% + 4px)",
              left: 0,
              right: 0,
              zIndex: 100,
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              boxShadow: "0 6px 20px rgba(0,0,0,0.10)",
              overflow: "hidden",
            }}
          >
              {showProjectFilter && (
                <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>
                  <input
                    value={projectFilter}
                    onChange={(e) => setProjectFilter(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        setProjectFilter("");
                        setDropdownOpen(false);
                      }
                    }}
                     placeholder={t("sidebar.filterProjects")}
                    autoFocus
                    style={{
                      width: "100%",
                      fontSize: 11,
                      fontFamily: "var(--font-mono)",
                      padding: "5px 8px",
                      border: "1px solid var(--border)",
                      borderRadius: 5,
                      outline: "none",
                      background: "var(--bg)",
                      color: "var(--text)",
                      boxSizing: "border-box",
                    }}
                  />
                </div>
              )}
              {isCodexEngine && codexProjectCatalogStatus === "loading" && (
                <div role="status" style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-dim)" }}>正在加载当前连接登记的项目…</div>
              )}
              {isCodexEngine && codexProjectCatalogStatus === "failed" && (
                <div role="alert" style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-muted)" }}>无法读取当前连接登记的项目，请检查执行端连接。</div>
              )}
              {isCodexEngine && codexProjectCatalogStatus === "ready" && recentProjects.length === 0 && (
                <div role="status" style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-dim)" }}>当前连接没有可显示的登记项目。</div>
              )}
              <div style={{ maxHeight: "min(50vh, 380px)", overflowY: "auto" }}>
                {visibleProjects.map((project) => (
                  <div key={project.key} style={{display: "flex", alignItems: "center", borderBottom: "1px solid var(--border)"}}>
                  <button
                    data-pi-native-project-status="true"
                    onClick={() => {
                      setSelectedCwd(project.root);
                      setProjectFilter("");
                      setCustomPathOpen(false);
                      setCustomPathError(null);
                      setDropdownOpen(false);
                    }}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 7,
                      width: "100%",
                      padding: "8px 10px",
                      background: "var(--bg)",
                      border: "none",
                      borderBottom: "none",
                      minWidth: 0,
                      color: project.key === selectedProject?.key ? "var(--text)" : "var(--text-muted)",
                      cursor: "pointer",
                      textAlign: "left",
                      fontSize: 11,
                      fontFamily: "var(--font-mono)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={project.root}
                  >
                    {project.key === selectedProject?.key && (
                      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                        <polyline points="1.5 5 4 7.5 8.5 2.5" />
                      </svg>
                    )}
                    {project.key !== selectedProject?.key && <span style={{ width: 10, flexShrink: 0 }} />}
                    <PathLabel text={project.name ?? displayCwd(project.root, homeDir)} style={{ flex: 1 }} />
                    {getEnhancementProjectActivity(project.key)
                      ? <ProjectStatusBadges activity={getEnhancementProjectActivity(project.key)!} />
                      : showProjectActivity(projectActivity.get(project.key), t)}
                  </button>
                  <button type="button" disabled={hiddenBusy} aria-label={`${t("sidebar.hideProject")}: ${project.root}`}
                    onClick={() => void changeProjectVisibility({...hiddenScope, ...project}, true)}
                    style={{flexShrink: 0, padding: "8px", border: 0, background: "none", color: "var(--text-muted)", cursor: "pointer"}}>{t("sidebar.hideProject")}</button>
                  </div>
                ))}
                {hiddenInScope.length > 0 && <>
                  <button type="button" onClick={() => setShowHiddenProjects(open => !open)} style={{width: "100%", padding: "8px 10px", textAlign: "left", border: 0, background: "none", color: "var(--text-muted)", cursor: "pointer"}}>{t("sidebar.hiddenProjects")} ({hiddenInScope.length})</button>
                  {showHiddenProjects && hiddenInScope.map(project => <div key={project.key} style={{display: "flex", alignItems: "center", paddingLeft: 10, borderBottom: "1px solid var(--border)"}}>
                    <PathLabel text={codexProjectsByKey.get(project.key)?.name ?? displayCwd(project.root, homeDir)} style={{flex: 1, minWidth: 0, color: "var(--text-muted)"}} />
                    <button type="button" disabled={hiddenBusy} aria-label={`${t("sidebar.restoreProject")}: ${project.root}`} onClick={() => void changeProjectVisibility(project, false)} style={{padding: 8, border: 0, background: "none", color: "var(--text-muted)", cursor: "pointer"}}>{t("sidebar.restoreProject")}</button>
                  </div>)}
                </>}
                {hiddenProjectsError && <div role="alert" style={{padding: 8, color: "var(--text-muted)"}}>{t("sidebar.hiddenProjectsError")} <button type="button" onClick={() => void refreshHiddenProjects()}>{t("sidebar.retryHiddenProjects")}</button></div>}
                {visibleProjects.length === 0 && projectFilter.trim() && (
                   <div style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-dim)" }}>{t("sidebar.noMatchingProjects")}</div>
                )}
              </div>

              {/* Default cwd shortcut */}
              {!customPathOpen && (
                <button
                  onClick={(e) => { e.stopPropagation(); handleDefaultCwd(); }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 7,
                    width: "100%",
                    padding: "8px 10px",
                    background: "none",
                    border: "none",
                    borderTop: visibleProjects.length > 0 ? "1px solid var(--border)" : "none",
                    color: "var(--text-muted)",
                    cursor: "pointer",
                    textAlign: "left",
                    fontSize: 11,
                  }}
                >
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                    <path d="M1 3A1 1 0 0 1 2 2H4L5 3.5H8.5a.5.5 0 0 1 .5.5v4a.5.5 0 0 1-.5.5h-7A.5.5 0 0 1 1 8V3Z" />
                  </svg>
                   <span>{t("sidebar.useDefaultDirectory")}</span>
                </button>
              )}

              {/* Custom path directory picker */}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleCustomPathClick();
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 7,
                  width: "100%",
                  padding: "8px 10px",
                  background: "none",
                  border: "none",
                  color: "var(--text-muted)",
                  cursor: "pointer",
                  textAlign: "left",
                  fontSize: 11,
                }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" style={{ flexShrink: 0 }}>
                  <line x1="5" y1="1" x2="5" y2="9" />
                  <line x1="1" y1="5" x2="9" y2="5" />
                </svg>
                <span>{t("sidebar.customPath")}</span>
              </button>
          </AnimatedDropdown>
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
            className="mt-[6px] block h-[29px] w-full min-w-0 rounded-[7px] border border-border bg-bg px-[10px] text-xs text-text focus:border-text focus:outline-none"
          />
        )}

        <div data-pi-native-tag-filter-host="true">
          {(sessionSearchOpen || hasActiveSearchTagFilter) && <SessionSearchTagFilter open={sessionSearchOpen} />}
        </div>

        {/* Worktree switcher — shown only for git projects at a checkout top
            level (repo subdirs keep their own project identity, so switching
            from them would jump projects). Rendered whenever the selected cwd
            belongs to the loaded project (not just when forCwd matches), so
            switching between worktrees of one project keeps the row mounted
            instead of flickering while data refetches: all worktrees of a
            project share the same list anyway. */}
        {!sessionSearchOpen && showWorktreeSwitcher && (() => {
          if (!worktreeState) return null;
          const showWtFilter = worktreeState.worktrees.length >= 8;
          const visibleWorktrees = showWtFilter && wtFilter.trim()
            ? worktreeState.worktrees.filter((w) =>
                (w.branch ?? displayCwd(w.path, homeDir)).toLowerCase().includes(wtFilter.trim().toLowerCase()))
            : worktreeState.worktrees;
          return (
            <div ref={wtDropdownRef} style={{ position: "relative", marginTop: 6 }}>
              <button
                onClick={() => setWtDropdownOpen((v) => !v)}
                 title={currentWorktree ? t("sidebar.switchWorktreeTitle", { path: currentWorktree.path }) : t("sidebar.switchWorktree")}
                style={{
                  width: "100%",
                  height: 29,
                  boxSizing: "border-box",
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "0 10px",
                  background: "var(--bg-hover)",
                  border: "1px solid var(--border)",
                  borderRadius: 7,
                  cursor: "pointer",
                  fontSize: 11,
                  lineHeight: 1.35,
                  color: "var(--text-muted)",
                  textAlign: "left",
                }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: currentWorktree && !currentWorktree.isMain ? "var(--accent)" : "var(--text-dim)" }}>
                  <line x1="6" y1="3" x2="6" y2="15" />
                  <circle cx="18" cy="6" r="3" />
                  <circle cx="6" cy="18" r="3" />
                  <path d="M18 9a9 9 0 0 1-9 9" />
                </svg>
                <PathLabel
                  text={currentWorktree ? (currentWorktree.branch ?? displayCwd(currentWorktree.path, homeDir)) : "…"}
                  style={{ flex: 1, fontFamily: "var(--font-mono)", color: "var(--text)" }}
                />
                {currentWorktree?.isMain && (
                   <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 10 }}>{t("sidebar.main")}</span>
                )}
                {worktreeState.worktrees.length > 1 && (
                  <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 10 }}>
                    {worktreeState.worktrees.length}
                  </span>
                )}
                <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                  <polyline points="2 3.5 5 6.5 8 3.5" />
                </svg>
              </button>

              <AnimatedDropdown
                open={wtDropdownOpen}
                style={{
                  position: "absolute",
                  top: "calc(100% + 4px)",
                  left: 0,
                  right: 0,
                  zIndex: 100,
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  boxShadow: "0 6px 20px rgba(0,0,0,0.10)",
                  overflow: "hidden",
                }}
              >
                  {showWtFilter && (
                    <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>
                      <input
                        value={wtFilter}
                        onChange={(e) => setWtFilter(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setWtFilter("");
                            setWtDropdownOpen(false);
                          }
                        }}
                        placeholder={t("sidebar.filterWorktrees")}
                        autoFocus
                        style={{
                          width: "100%",
                          fontSize: 11,
                          fontFamily: "var(--font-mono)",
                          padding: "5px 8px",
                          border: "1px solid var(--border)",
                          borderRadius: 5,
                          outline: "none",
                          background: "var(--bg)",
                          color: "var(--text)",
                          boxSizing: "border-box",
                        }}
                      />
                    </div>
                  )}
                  <div style={{ maxHeight: "min(40vh, 300px)", overflowY: "auto" }}>
                    {visibleWorktrees.map((wt) => {
                      const isCurrent = wt.path === currentWorktreePath;
                      if (wtConfirmRemove === wt.path) {
                        return (
                          <div key={wt.path} style={{ display: "flex", alignItems: "center", gap: 6, padding: "7px 10px", borderBottom: "1px solid var(--border)", background: "rgba(239,68,68,0.06)" }}>
                            <span style={{ flex: 1, fontSize: 11, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {t("sidebar.forceRemoveCheckout")}
                            </span>
                            <button
                              onClick={() => void handleRemoveWorktree(wt.path, true)}
                              disabled={wtBusy}
                              style={{ padding: "3px 9px", background: "#ef4444", border: "none", borderRadius: 5, color: "#fff", fontSize: 11, fontWeight: 600, cursor: "pointer", flexShrink: 0 }}
                            >
                              {t("sidebar.force")}
                            </button>
                            <button
                              onClick={() => setWtConfirmRemove(null)}
                              style={{ padding: "3px 9px", background: "var(--bg-hover)", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text-muted)", fontSize: 11, cursor: "pointer", flexShrink: 0 }}
                            >
                              {t("sidebar.cancel")}
                            </button>
                          </div>
                        );
                      }
                      return (
                        <div
                          key={wt.path}
                          className="wt-row"
                          style={{ display: "flex", alignItems: "center", borderBottom: "1px solid var(--border)" }}
                        >
                          <button
                            onClick={() => {
                              setSelectedCwd(wt.path);
                              setWtDropdownOpen(false);
                              setWtError(null);
                              setWtFilter("");
                            }}
                            title={wt.path}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              display: "flex",
                              alignItems: "center",
                              gap: 7,
                              padding: "8px 10px",
                              background: "var(--bg)",
                              border: "none",
                              color: isCurrent ? "var(--text)" : "var(--text-muted)",
                              cursor: "pointer",
                              textAlign: "left",
                              fontSize: 11,
                              fontFamily: "var(--font-mono)",
                            }}
                          >
                            {isCurrent ? (
                              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                                <polyline points="1.5 5 4 7.5 8.5 2.5" />
                              </svg>
                            ) : (
                              <span style={{ width: 10, flexShrink: 0 }} />
                            )}
                            <PathLabel text={wt.branch ?? displayCwd(wt.path, homeDir)} style={{ flex: 1 }} />
                            {wt.isMain && <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 10 }}>{t("sidebar.main")}</span>}
                          </button>
                          {!wt.isMain && !isCodexEngine && (
                            <button
                              onClick={() => void handleRemoveWorktree(wt.path, false)}
                              disabled={wtBusy}
                               title={t("sidebar.removeWorktreeTitle", { path: wt.path })}
                              style={{
                                display: "flex", alignItems: "center", justifyContent: "center",
                                width: 34, height: 28, padding: 0, marginRight: 4,
                                background: "none", border: "none",
                                color: "var(--text-dim)", cursor: "pointer",
                                borderRadius: 5, flexShrink: 0,
                                transition: "color 0.12s, background 0.12s",
                              }}
                              onMouseEnter={(e) => { e.currentTarget.style.color = "#ef4444"; e.currentTarget.style.background = "rgba(239,68,68,0.08)"; }}
                              onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "none"; }}
                            >
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="3 6 5 6 21 6" />
                                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                                <path d="M10 11v6M14 11v6" />
                                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                              </svg>
                            </button>
                          )}
                        </div>
                      );
                    })}
                    {showWtFilter && visibleWorktrees.length === 0 && wtFilter.trim() && (
                      <div style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-dim)" }}>{t("sidebar.noMatchingWorktrees")}</div>
                    )}
                  </div>

                  {!wtNewOpen ? (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setWtNewOpen(true);
                        setWtError(null);
                        setTimeout(() => wtNewInputRef.current?.focus(), 0);
                      }}
                      title={t("sidebar.createWorktreeTitle")}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 7,
                        width: "100%",
                        padding: "8px 10px",
                        background: "none",
                        border: "none",
                        color: "var(--text-muted)",
                        cursor: "pointer",
                        textAlign: "left",
                        fontSize: 11,
                      }}
                    >
                      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" style={{ flexShrink: 0 }}>
                        <line x1="5" y1="1" x2="5" y2="9" />
                        <line x1="1" y1="5" x2="9" y2="5" />
                      </svg>
                       <span>{t("sidebar.newWorktree")}</span>
                    </button>
                  ) : (
                    <div style={{ padding: "6px 8px" }}>
                      <input
                        ref={wtNewInputRef}
                        value={wtNewBranch}
                        onChange={(e) => {
                          setWtNewBranch(e.target.value);
                          setWtError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleCreateWorktree();
                          }
                          if (e.key === "Escape") {
                            setWtNewOpen(false);
                            setWtNewBranch("");
                            setWtError(null);
                          }
                        }}
                         placeholder={t("sidebar.branchName")}
                        style={{
                          width: "100%",
                          fontSize: 11,
                          fontFamily: "var(--font-mono)",
                          padding: "5px 8px",
                          border: "1px solid var(--accent)",
                          borderRadius: 5,
                          outline: "none",
                          background: "var(--bg)",
                          color: "var(--text)",
                          boxSizing: "border-box",
                        }}
                      />
                      <div style={{ display: "flex", gap: 5, marginTop: 5 }}>
                        <button
                          onClick={() => void handleCreateWorktree()}
                          disabled={wtBusy || !wtNewBranch.trim()}
                          style={{
                            flex: 1,
                            padding: "4px 0",
                            background: "var(--accent)",
                            border: "none",
                            borderRadius: 5,
                            color: "var(--accent-contrast)",
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: wtBusy || !wtNewBranch.trim() ? "not-allowed" : "pointer",
                            opacity: wtBusy || !wtNewBranch.trim() ? 0.65 : 1,
                          }}
                        >
                           {wtBusy ? t("sidebar.creating") : t("sidebar.create")}
                        </button>
                        <button
                          onClick={() => { setWtNewOpen(false); setWtNewBranch(""); setWtError(null); }}
                          style={{
                            flex: 1,
                            padding: "4px 0",
                            background: "var(--bg-hover)",
                            border: "1px solid var(--border)",
                            borderRadius: 5,
                            color: "var(--text-muted)",
                            fontSize: 11,
                            cursor: "pointer",
                          }}
                        >
                           {t("sidebar.cancel")}
                        </button>
                      </div>
                    </div>
                  )}
                  {wtError && (
                    <div style={{
                      padding: "5px 10px 8px",
                      color: "#dc2626",
                      fontSize: 11,
                      lineHeight: 1.35,
                      overflowWrap: "anywhere",
                    }}>
                      {wtError}
                    </div>
                  )}
              </AnimatedDropdown>
            </div>
          );
        })()}
      </div>

      {/* Session list */}
      <div
        ref={sessionPaneRef}
        style={{
          display: "flex",
          flexDirection: "column",
          flex: explorerVisible && explorerOpen && (selectedCwdProp || selectedCwd)
            ? "0 1 var(--sidebar-session-pane-height, 320px)"
            : "1 1 auto",
          minHeight: SESSION_PANE_MIN_HEIGHT,
          overflow: "hidden",
        }}
      >
        {error && <div role="status" data-pi-catalog-stale="true" title={error} style={{ padding: "12px 14px", color: "#f87171", fontSize: 12 }}>
          {t(allSessions.length ? "sidebar.catalogStale" : "sidebar.catalogReadFailed")}
        </div>}
        {initialRestoreError && <div role="alert" data-pi-session-restore-error="true" style={{ padding: "12px 14px", color: "#f87171", fontSize: 12, overflowWrap: "anywhere" }}>
          {initialRestoreError}
          {initialSessionId && executionEngine === "codex" && <><CodexReconcileAction key={initialSessionId} id={initialSessionId} /><CodexRestoreAction key={"restore:"+initialSessionId} id={initialSessionId} /></>}
        </div>}
        {pinActionError && <div role="alert" data-pi-native-pin-error="true" style={{ padding: "8px 14px", color: "#f87171", fontSize: 12, display: "flex", gap: 8, alignItems: "start" }}>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{pinActionError}</span>
          <button type="button" aria-label="关闭置顶提示" onClick={() => setPinActionError(null)} style={{ border: 0, background: "transparent", color: "inherit", cursor: "pointer", flexShrink: 0 }}>×</button>
        </div>}
        {(() => {
          const sessionListContent = (
        <div
          ref={listScrollRef}
          data-pi-native-session-scroll="true"
          onScroll={handleListScroll}
          className="scrollbar-subtle"
          style={{
            flex: "1 1 auto",
            minHeight: 0,
            overflowY: "auto",
            padding: "0",
          }}
        >
        {loading && (
          <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: 12 }}>
            {t("sidebar.loading")}
          </div>
        )}
        {!loading && !error && sessionFamilies.length === 0 && (
          <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: 12 }}>
            {t("sidebar.noSessions")}
          </div>
        )}
        {sessionFamilies.length > 0 && (
          <div
            data-pi-native-session-list-root="true"
            style={{
              position: "relative",
              height: itemTops[itemTops.length - 1],
            }}
          >
            {sectionLayout.pinnedCount > 0 && (
              <div
                className="pi-enh-session-section-header pi-enh-session-section-pinned"
                data-pi-enh-section="pinned"
                style={{
                  position: "absolute", top: 0, left: 0, right: 0,
                  height: sectionLayout.pinnedHeaderHeight,
                  display: "flex", alignItems: "center",
                  paddingLeft: 14, paddingRight: 8,
                }}
              >
                Pinned
              </div>
            )}
            {sectionLayout.recentsTop !== null && (
              <div
                className="pi-enh-session-section-header pi-enh-session-section-recents"
                data-pi-enh-section="recents"
                style={{
                  position: "absolute", top: sectionLayout.recentsTop, left: 0, right: 0,
                  height: sectionLayout.recentsHeaderHeight,
                  display: "flex", alignItems: "flex-end",
                  paddingLeft: 14, paddingRight: 8, paddingBottom: 5,
                }}
              >
                Recents
              </div>
            )}
            {virtualIndices.map((index) => {
              const family = sessionFamilies[index];
              const familySessions = [family.root, ...family.subagents];
              const collapsed = collapsedWorkgroups.has(family.root.id);
              const hiddenMembers = collapsed ? family.allWorkgroupChildren.flatMap(child => [child.root, ...child.subagents]) : [];
              const displaySession = family.latestModified === family.root.modified
                ? family.root
                : { ...family.root, modified: family.latestModified };
              // Bubble blur after the input's save handler before unpinning the row.
              return (
                <div
                  key={family.root.id}
                  onFocus={() => setFocusedSessionId(family.root.id)}
                  onBlur={() => setFocusedSessionId(null)}
                  style={{
                    position: "absolute",
                    top: itemTops[index],
                    left: 0,
                    right: 0,
                  }}
                >
                  <SessionItem
                    initialRenderTime={initialRenderTime}
                    initialDecorations={initialDecorations}
                    executionEngine={executionEngine}
                    compactSessionItems={compactSessionItems}
                    nativePinStateById={nativePinStateById} archiveMetaById={archiveMetaById}
                    session={displaySession}
                    isSelected={[...familySessions, ...hiddenMembers].some((session) => session.id === selectedSessionId)}
                    isRunning={[...familySessions, ...hiddenMembers].some((session) => runningSessionIds.has(session.id))}
                    waitingInfo={waitingSessions[displaySession.id] || [...familySessions, ...hiddenMembers].map((s) => waitingSessions[s.id]).find(Boolean)}
                    isUnread={[...familySessions, ...hiddenMembers].some((session) => unreadSessionIds.has(session.id))}
                    onClick={() => handleSelectSessionFromList(family.root)}
                    onRenamed={loadSessions}
                    onTogglePin={toggleNativeSessionPin}
                    onBatchSelect={handleBatchSelect}
                    onCodexUnreadSync={handleCodexUnreadSync}
                    isPinBusy={inFlightPinSessionIds.has(displaySession.id)}
                    openMenuSessionId={openMenuSessionId}
                    onMenuSessionChange={updateOpenMenuSession}
                    hasChildren={family.hasWorkgroupChildren}
                    collapsed={collapsed}
                    onToggleCollapse={() => setCollapsedWorkgroups(previous => {
                      const next = new Set(previous);
                      if (next.has(family.root.id)) next.delete(family.root.id); else next.add(family.root.id);
                      return next;
                    })}
                  />
                  {family.visibleWorkgroupChildren.length > 0 && (
                    <div data-pi-workgroup-children={family.root.id}>
                      {family.visibleWorkgroupChildren.map(child => {
                        const childSessions = [child.root, ...child.subagents];
                        const childDisplay = child.latestModified === child.root.modified ? child.root : { ...child.root, modified: child.latestModified };
                        return <SessionItem key={child.root.id} initialRenderTime={initialRenderTime} initialDecorations={initialDecorations}
                          executionEngine={executionEngine} compactSessionItems={compactSessionItems} nativePinStateById={nativePinStateById} archiveMetaById={archiveMetaById} session={childDisplay} depth={1}
                          isSelected={childSessions.some(session => session.id === selectedSessionId)}
                          isRunning={childSessions.some(session => runningSessionIds.has(session.id))}
                          waitingInfo={waitingSessions[childDisplay.id] || childSessions.map(session => waitingSessions[session.id]).find(Boolean)}
                          isUnread={childSessions.some(session => unreadSessionIds.has(session.id))}
                          onClick={() => handleSelectSessionFromList(child.root)} onRenamed={loadSessions}
                          onTogglePin={toggleNativeSessionPin} onBatchSelect={handleBatchSelect} onCodexUnreadSync={handleCodexUnreadSync} isPinBusy={inFlightPinSessionIds.has(childDisplay.id)}
                          openMenuSessionId={openMenuSessionId} onMenuSessionChange={updateOpenMenuSession} />;
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        </div>
          );
          return sessionSearchOpen && sessionSearchQuery.trim() ? (
            <SessionSearch executionEngine={executionEngine} connectionId={connectionId} currentProjectKey={selectedProject?.key ?? null} open={sessionSearchOpen} query={sessionSearchQuery} sessions={allSessions} selectedSessionId={selectedSessionId} onSelectSession={handleSelectSessionFromList} onUnavailableSession={handleUnavailableSearchSession}>
              {sessionListContent}
            </SessionSearch>
          ) : sessionListContent;
        })()}
      </div>

      {explorerVisible && explorerOpen && (selectedCwdProp || selectedCwd) && (
        <div
          className={`sidebar-section-resize-handle${sessionPaneResizer.isResizing ? " is-resizing" : ""}`}
          data-resize-handle="sidebar-sections"
          title={`${t("layout.resizeSidebarSections")}: ${t("layout.resizeHeightHint")}`}
          style={{
            position: "relative",
            zIndex: 20,
            width: "100%",
            height: 12,
            margin: "-6px 0",
            flex: "0 0 12px",
            cursor: "row-resize",
            touchAction: "none",
          }}
          {...sessionPaneResizer.separatorProps}
        />
      )}

      {/* File Explorer section */}
      {explorerVisible && (selectedCwdProp || selectedCwd) && (
        <div
          ref={explorerSectionRef}
          style={{
            borderTop: "1px solid var(--border)",
            display: "flex",
            flexDirection: "column",
            flex: explorerOpen ? "1 1 0" : "0 0 auto",
            minHeight: explorerOpen ? EXPLORER_PANE_MIN_HEIGHT : 0,
            overflow: "hidden",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", flexShrink: 0 }}>
            <button
              onClick={() => setExplorerOpen((open) => {
                const next = !open;
                saveExplorerOpen(next);
                return next;
              })}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                flex: 1,
                padding: "6px 10px",
                background: "none",
                border: "none",
                color: "var(--text-muted)",
                cursor: "pointer",
                fontSize: 11,
                fontWeight: 600,
                letterSpacing: "0.05em",
                textTransform: "uppercase",
                textAlign: "left",
              }}
            >
              <svg
                width="9" height="9" viewBox="0 0 10 10" fill="none"
                stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
                style={{ transform: explorerOpen ? "rotate(90deg)" : "none", transition: "transform 0.15s", flexShrink: 0 }}
              >
                <polyline points="3 2 7 5 3 8" />
              </svg>
              {t("files.explorer")}
            </button>
            <ToolbarIconButton
              onClick={() => { void openInFileManager(); }}
              disabled={fileManagerUnavailable || isCodexEngine}
              title={isCodexEngine ? t("sidebar.openInExplorerRemoteOnly") : fileManagerUnavailable
                ? t(fileManager?.reason === "remote" ? "sidebar.openInExplorerRemoteOnly" : "sidebar.openInExplorerUnsupported")
                : fileManagerLabel}
              color="var(--text-dim)"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 8a2 2 0 0 1 2-2h3.4l1.9 1.9H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
              </svg>
            </ToolbarIconButton>
            {onOpenTerminal && (
              <ToolbarIconButton
                onClick={() => onOpenTerminal(selectedCwd ?? selectedCwdProp!)}
                title={t("terminal.open")}
                color="var(--text-dim)"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" />
                </svg>
              </ToolbarIconButton>
            )}
            {explorerOpen && changesCount > 0 && (
              <ToolbarIconButton
                onClick={() => setChangesCollapsed((v) => !v)}
                title={t("sidebar.changedFiles", { count: changesCount })}
                ariaPressed={!changesCollapsed}
                color={changesCollapsed ? "var(--text-dim)" : "var(--accent)"}
                background={changesCollapsed ? "none" : "var(--bg-selected)"}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M3 12h6" />
                  <path d="M15 12h6" />
                </svg>
              </ToolbarIconButton>
            )}
            {explorerOpen && (
              <ToolbarIconButton
                onClick={() => {
                  setFileSearchOpen((open) => !open);
                }}
                title={t("sidebar.searchFiles")}
                ariaPressed={fileSearchOpen}
                color={fileSearchOpen ? "var(--accent)" : "var(--text-dim)"}
                background={fileSearchOpen ? "var(--bg-selected)" : "none"}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
                </svg>
              </ToolbarIconButton>
            )}
            {explorerOpen && (
              <ToolbarIconButton
                onClick={() => fileExplorerRef.current?.openUploadPicker()}
                disabled={explorerUploadBusy}
                title={t("sidebar.uploadFilesTitle")}
                color="var(--text-dim)"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <path d="m17 8-5-5-5 5" />
                  <path d="M12 3v12" />
                </svg>
              </ToolbarIconButton>
            )}
            <ToolbarIconButton
              onClick={() => {
                if (onExplorerRefresh) onExplorerRefresh();
                else setExplorerKey((k) => k + 1);
                setExplorerRefreshDone(true);
                if (explorerRefreshTimerRef.current) clearTimeout(explorerRefreshTimerRef.current);
                explorerRefreshTimerRef.current = setTimeout(() => setExplorerRefreshDone(false), 2000);
              }}
              title={t("sidebar.refreshExplorer")}
              skipHover={explorerRefreshDone}
              color={explorerRefreshDone ? "#4ade80" : "var(--text-dim)"}
              background={explorerRefreshDone ? "rgba(74,222,128,0.18)" : "none"}
              marginRight={6}
            >
              {explorerRefreshDone ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#4ade80" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                </svg>
              )}
            </ToolbarIconButton>
          </div>
          {fileManagerErrorMessage && (
            <div role="alert" style={{ display: "flex", alignItems: "flex-start", gap: 6, padding: "0 10px 6px", fontSize: 10, lineHeight: 1.35, color: "#f87171" }}>
              <span style={{ minWidth: 0, flex: 1, overflowWrap: "anywhere" }}>{fileManagerErrorMessage}</span>
              <DismissButton onClick={() => setFileManagerError(null)} title={t("files.dismissError")} />
            </div>
          )}
          {explorerOpen && (
            <div ref={explorerScrollRef} className="scrollbar-subtle" style={{ flex: 1, overflowY: "auto", overflowX: "hidden" }}>
              <FileExplorer
                ref={fileExplorerRef}
                cwd={selectedCwd ?? selectedCwdProp!}
                sessionId={selectedSessionId}
                executionEngine={executionEngine}
                connectionId={connectionId}
                onOpenFile={onOpenFile ?? (() => {})}
                refreshKey={explorerKey}
                onAtMention={onAtMention}
                onAtMentions={onAtMentions}
                onUploadBusyChange={setExplorerUploadBusy}
                changesCollapsed={changesCollapsed}
                onChangesCountChange={setChangesCount}
                fileSearchOpen={fileSearchOpen}
                onFileSearchOpenChange={setFileSearchOpen}
              />
            </div>
          )}
        </div>
      )}
      <NativeQuoteAnnotations sessionId={selectedSessionId} />
      <NativeSessionTagsPopover />
      {openMenuAnchor && openMenuAnchor.executionEngine === "codex" && openMenuSessionId === openMenuAnchor.sessionId
        && (batch.active || retainedBatchMenuSessionId === openMenuAnchor.sessionId) && (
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
          onRename={() => {}}
          onRefresh={() => void loadSessions(false, true)}
          onTogglePin={toggleNativeSessionPin}
          onArchiveStarted={retainBatchMenuOwner}
          onCodexUnreadSync={handleCodexUnreadSync}
        />
      )}
    </div>
  );
}

function RunningSessionIndicator() {
  const { t } = useI18n();
  return (
    <span
      className="pi-running-session-indicator"
      title={t("sidebar.agentRunning")}
      aria-label={t("sidebar.agentRunning")}
    >
      <svg
        className="pi-running-session-spinner"
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M 14.33 20.69 A 9 9 0 0 1 5.11 17.79"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeOpacity="0.15"
        />
        <path
          d="M 5.11 17.79 A 9 9 0 0 1 4.63 6.84"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeOpacity="0.38"
        />
        <path
          d="M 4.63 6.84 A 9 9 0 0 1 15.08 3.54"
          stroke="currentColor"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeOpacity="0.68"
        />
        <path
          d="M 15.08 3.54 A 9 9 0 0 1 21 12"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeOpacity="0.95"
        />
        <circle
          cx="21"
          cy="12"
          r="2.2"
          fill="currentColor"
          className="pi-running-session-halo"
        />
        <circle
          cx="21"
          cy="12"
          r="1.8"
          fill="currentColor"
          className="pi-running-session-head"
        />
      </svg>
    </span>
  );
}

function UnreadSessionIndicator() {
  const { t } = useI18n();
  return (
    <span
      title={t("sidebar.newActivity")}
      aria-label={t("sidebar.newSessionActivity")}
      style={{
        width: 14,
        height: 14,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        color: "#0891b2",
      }}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" style={{ display: "block" }}>
        <circle cx="7" cy="7" r="2.5" fill="currentColor" />
        {/* Unread is a persistent state, not ongoing work. Animating SVG radius
            invalidates the whole document's layout every frame while idle. */}
        <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.4" opacity="0.32" />
      </svg>
    </span>
  );
}

/**
 * Compact per-project activity badges for the workspace selector dropdown items:
 * a spinning running icon + count and an unread dot + count. Renders nothing
 * when the project has no activity. Counts share the accent / unread colors of
 * the per-session indicators so the two stay visually consistent.
 */
function ProjectStatusDot({ activity, label = activity.label }: { activity: EnhancementProjectActivity; label?: string }) {
  const color = { attention: "#f59e0b", interrupted: "#f87171", running: "#60a5fa", unknown: "#a1a1aa" }[activity.status || "unknown"];
  return <span data-pi-native-project-status-dot={activity.status || undefined} title={label} aria-label={label}
    style={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, marginLeft: 6, background: color }} />;
}
function ProjectStatusBadges({ activity }: { activity: EnhancementProjectActivity }) {
  if (!activity.status) return null;
  return <span title={activity.label} aria-label={activity.label} style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 10, marginLeft: 6 }}>
    <ProjectStatusDot activity={activity} />{activity.label}
  </span>;
}

function showProjectActivity(
  activity: { running: number; unread: number } | undefined,
  t: (key: string) => string,
): ReactNode {
  if (!activity || (activity.running === 0 && activity.unread === 0)) return null;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0, marginLeft: 6 }}>
      {activity.running > 0 && (
        <span
          title={t("sidebar.agentRunning")}
          aria-label={`${t("sidebar.agentRunning")} (${activity.running})`}
          style={{ display: "inline-flex", alignItems: "center", gap: 3, color: "var(--accent)", fontSize: 10, fontFamily: "var(--font-mono)" }}
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ display: "block" }}>
            <g>
              <path d="M21 12a9 9 0 1 1-3.8-7.4" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
              <animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite" />
            </g>
          </svg>
          {activity.running}
        </span>
      )}
      {activity.unread > 0 && (
        <span
          title={t("sidebar.newSessionActivity")}
          aria-label={`${t("sidebar.newSessionActivity")} (${activity.unread})`}
          style={{ display: "inline-flex", alignItems: "center", gap: 3, color: "#0891b2", fontSize: 10, fontFamily: "var(--font-mono)" }}
        >
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "currentColor", display: "inline-block" }} />
          {activity.unread}
        </span>
      )}
    </span>
  );
}

function isMobileSessionRenameDisabled(event?: {
  sourceCapabilities?: { firesTouchEvents?: boolean };
  pointerType?: string;
}): boolean {
  if (event?.sourceCapabilities?.firesTouchEvents || event?.pointerType === "touch" || event?.pointerType === "pen") return true;
  if (typeof navigator === "undefined" || typeof window === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/Android|iPhone|iPad|iPod/i.test(ua)) return true;
  if ((/Macintosh/i.test(ua) || navigator.platform === "MacIntel") && navigator.maxTouchPoints > 1) return true;
  return typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse) and (hover: none)").matches;
}

function displayedErrorRunId(sessionId: string, status: ReturnType<typeof getEnhancementSessionStatus>): string | null {
  if (status?.status !== "interrupted" || status.unseenError !== true || !("id" in status) || status.id !== sessionId
      || !("runId" in status) || typeof status.runId !== "string" || !status.runId.trim()) return null;
  return status.runId;
}

function SessionItem({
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
  onRenamed,
  onTogglePin,
  onBatchSelect,
  onCodexUnreadSync,
  nativePinStateById,
  archiveMetaById,
  isPinBusy = false,
  openMenuSessionId = null,
  onMenuSessionChange,
  depth = 0,
  hasChildren = false,
  collapsed = false,
  onToggleCollapse,
}: {
  compactSessionItems: boolean;
  initialRenderTime?: Date;
  initialDecorations?: import("@/lib/enhancement-state-store.cjs").EnhancementDurableState;
  executionEngine: "pi" | "codex";
  session: SessionInfo;
  isSelected: boolean;
  isRunning?: boolean;
  waitingInfo?: { status: "waiting" | "handoff"; ownerNode: string; ownerTitle: string; addon: string };
  isUnread?: boolean;
  onClick: () => void;
  onRenamed?: () => void;
  onTogglePin?: (sessionId: string) => Promise<boolean>;
  onBatchSelect?: (sessionId: string, selected: boolean, range: boolean) => void;
  onCodexUnreadSync?: (ids: string[], unread: boolean) => void;
  nativePinStateById: ReadonlyMap<string, boolean | null>;
  archiveMetaById: ReadonlyMap<string, { id: string; name: string; cwd: string }>;
  isPinBusy?: boolean;
  openMenuSessionId?: string | null;
  onMenuSessionChange?: (sessionId: string, open: boolean, anchor?: SessionRowMenuAnchor) => void;
  depth?: number;
  hasChildren?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const { locale, t } = useI18n();
  const batchTitleId = useId();
  const checkboxShiftRef = useRef(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const rowRef = useRef<HTMLDivElement>(null);
  const renameActiveRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Select only after React has mounted the input.
  useEffect(() => {
    if (renaming) {
      const id = requestAnimationFrame(() => inputRef.current?.select());
      return () => cancelAnimationFrame(id);
    }
  }, [renaming]);

  // A stored first message may be an SDK-expanded <skill> block; collapse it
  // back to the compact /skill:name args command the user typed before using
  // it as the auto-name fallback, mirroring MessageView's rendering.
  const displayFirstMessage = skillExpansionToCommand(session.firstMessage) ?? session.firstMessage;
  const title = session.name || displayFirstMessage.slice(0, 50) || session.id.slice(0, 12);

  const startRename = useCallback(() => {
    if (session.transient || session.submissionPending) return false;
    if (renameActiveRef.current) {
      inputRef.current?.focus();
      inputRef.current?.select();
      return true;
    }
    renameActiveRef.current = true;
    setRenameValue(title);
    setRenaming(true);
    return true;
  }, [session.transient, session.submissionPending, title]);

  // The menu requests an action; React alone owns the editor and its lifecycle.
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const rename = (event: Event) => {
      if (startRename()) event.preventDefault();
    };
    row.addEventListener(SESSION_ROW_RENAME_EVENT, rename);
    return () => row.removeEventListener(SESSION_ROW_RENAME_EVENT, rename);
  }, [startRename]);

  const cancelRename = useCallback(() => {
    renameActiveRef.current = false;
    setRenaming(false);
  }, []);

  const commitRename = useCallback(async () => {
    if (!renameActiveRef.current) return;
    renameActiveRef.current = false;
    const name = renameValue.trim();
    setRenaming(false);
    // No-op when unchanged: the fallback title (first message / id) isn't a
    // real stored name, so don't persist it as one. (The rename input seeds
    // from the same collapsed displayFirstMessage, so an untouched rename of
    // a skill-invoked session stays a no-op instead of persisting raw XML.)
    if (renameValue === title || name === (session.name ?? "")) return;
    if (!name) return;
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!response.ok) throw new Error((await response.json()).error || "重命名未保存");
      onRenamed?.();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "重命名未保存");
    }
  }, [renameValue, session.id, session.name, onRenamed, title]);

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
    setMenuPoint({ x: clientX, y: clientY, openingPointerId: origin?.pointerId });
    onMenuSessionChange?.(session.id, true, {
      sessionId: session.id, title, x: clientX, y: clientY, openingPointerId: origin?.pointerId,
      executionEngine, pinned: session.pinned,
    });
    return true;
  }, [executionEngine, onMenuSessionChange, session.id, session.pinned, session.transient, session.submissionPending, title]);

  const contextMenu = useTouchContextMenu(openContextMenu, !renaming && !session.submissionPending && !session.transient);
  const handleContextMenu = contextMenu.onContextMenu;

  const displayedSessionId = session.id;
  const taskStatus = getEnhancementSessionStatus(displayedSessionId);
  const displayedRunId = displayedErrorRunId(displayedSessionId, taskStatus);
  const selectRow = () => {
    onClick();
    if (session.submissionPending || displayedRunId === null) return;
    // Selection may change the model. Check the displayed failure immediately before the synchronous acknowledgement.
    const current = getEnhancementSessionStatus(displayedSessionId);
    if (displayedErrorRunId(displayedSessionId, current) === displayedRunId) {
      acknowledgeEnhancementSessionError(displayedSessionId);
    }
  };
  const rowStatus = (taskStatus?.status === "completed" && !taskStatus.unread) || (executionEngine === "codex" && taskStatus?.status === "unknown" && taskStatus?.execution === "unknown" && taskStatus?.syncState === "live") ? undefined : taskStatus?.status;
  const roleTag = getWorkgroupRoleTag(session.id, initialDecorations);
  const rawTags = getEnhancementSessionTags(session.id, initialDecorations);
  // Roles use the established lower tag row, including cold/disabled browser caches.
  const tags = mergeWorkgroupRoleTag(rawTags, roleTag);
  const showTags = !renaming && tags.length > 0;
  const odooAddons = getEnhancementSessionOdooAddons(session.id);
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
      data-pi-title-highlight={isRunning || rowStatus === "running" || (rowStatus === "completed" && taskStatus?.unread === true) ? "true" : undefined}
      data-pi-enh-project-status={rowStatus && rowStatus !== "idle" ? rowStatus : undefined}
      data-pi-enh-completed-unread={rowStatus === "completed" ? String(taskStatus?.unread) : undefined}
      data-pi-enh-has-tags={showTags ? "true" : undefined}
      data-pi-enh-has-odoo-addons={showOdooAddons ? "true" : undefined}
      className={`pi-enh-session-row-host pi-native-session-row${rowStatus === "attention" ? " pi-enh-session-needs-attention" : ""}${isSelected ? " is-selected" : ""}${batch.active && batch.ids.includes(session.id) ? " is-batch-selected" : ""}`}
      data-pi-native-session-menu-owner="true"
      data-pi-native-session-compact={compactSessionItems ? "true" : "false"}
      aria-current={isSelected ? "page" : undefined}
      aria-label={title}
      tabIndex={renaming || session.submissionPending ? -1 : 0}
      aria-disabled={session.submissionPending || undefined}
      onMouseDown={event => {
        if (batch.active && event.shiftKey) event.preventDefault();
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
        if (renaming || session.submissionPending || batch.busy) return;
        if (batch.active || event.ctrlKey || event.metaKey || event.shiftKey) {
          event.preventDefault();
          const trigger = onBatchSelect ?? selectSessionBatch;
          trigger(session.id, !batch.ids.includes(session.id), event.shiftKey);
        } else selectRow();
      }}
      onKeyDown={event => {
        if ((event.target as HTMLElement).matches("input")) return;
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          const rect = event.currentTarget.getBoundingClientRect();
          if (openContextMenu(rect.left + 16, rect.top + 16)) { event.preventDefault(); event.stopPropagation(); }
        } else if (event.key === "Escape" && batch.active) {
          event.preventDefault(); sessionMenuCall("SET_SESSION_BATCH_MODE", false);
        } else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (batch.active) (onBatchSelect ?? selectSessionBatch)(session.id, !batch.ids.includes(session.id), event.shiftKey);
          else selectRow();
        }
      }}
      onPointerEnter={event => {
        if (batch.active && !batch.busy && event.pointerType === "mouse" && event.buttons === 1 && !batch.ids.includes(session.id)) {
          (onBatchSelect ?? selectSessionBatch)(session.id, true, false);
        }
      }}
      {...contextMenu}
      onContextMenu={renaming ? undefined : handleContextMenu}
      style={{
        height: getEnhancementSessionItemHeight(session.id, SESSION_LIST_ITEM_HEIGHT + (tags.length ? 18 : 0)),
        display: "flex",
        alignItems: "center",
        paddingLeft: depth > 0 ? depth * 12 + 14 : 14,
        paddingRight: 10,
        cursor: renaming || session.submissionPending ? "default" : "pointer",

        gap: 6,
        overflow: "hidden",
      }}
    >
      {renaming ? (
        /* ── Rename: input fills the same row ── */
        <input
          ref={inputRef}
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onBlur={() => {
            if (!renameValue.trim()) {
              cancelRename();
              return;
            }
            void commitRename();
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z") && !e.shiftKey) {
              if (renameValue !== title) {
                e.preventDefault();
                e.stopPropagation();
                setRenameValue(title);
                requestAnimationFrame(() => inputRef.current?.select());
              }
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              if (!renameValue.trim()) {
                cancelRename();
                return;
              }
              void commitRename();
            }
            if (e.key === "Escape") { e.preventDefault(); cancelRename(); }
          }}
          autoFocus
          style={{
            flex: 1,
            fontSize: 12,
            padding: "5px 8px",
            border: "1px solid var(--accent)",
            borderRadius: 5,
            outline: "none",
            background: "var(--bg)",
            color: "var(--text)",
            height: 30,
          }}
        />
      ) : (
        /* ── Normal view ── */
        <>
          {batch.active && <input type="checkbox" className="pi-native-session-batch-checkbox"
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
              style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0, fontSize: 12, lineHeight: 1.4 }}
              title={title}
            >
              <span id={batchTitleId} style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, wordBreak: "break-all", overflowWrap: "anywhere" }}>
                {title}
              </span>
              {session.titleNaming?.status === "failed" && (
                <span role="status" aria-label="自动命名失败" data-pi-native-title-naming="failed"
                  title={session.titleNaming.message}
                  style={{ flexShrink: 0, whiteSpace: "nowrap", fontSize: 10, color: "#f87171" }}>
                  自动命名失败
                </span>
              )}
              {hasChildren && (
                <button type="button" data-pi-workgroup-toggle="true" aria-expanded={!collapsed}
                  aria-label={collapsed ? "展开被控会话" : "收起被控会话"} title={collapsed ? "展开被控会话" : "收起被控会话"}
                  onClick={event => { event.stopPropagation(); onToggleCollapse?.(); }}
                  onKeyDown={event => event.stopPropagation()}
                  style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 22, height: 20,
                    padding: 0, flexShrink: 0, background: "none", border: "none", color: "var(--text-dim)", cursor: "pointer" }}>
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8"
                    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
                    style={{ transform: collapsed ? "rotate(-90deg)" : "none", transition: "transform 0.15s" }}>
                    <polyline points="2 3.5 5 6.5 8 3.5" />
                  </svg>
                </button>
              )}
            </div>
            <div className="pi-native-session-meta pi-enh-session-meta" style={{ marginTop: 2, display: "flex", alignItems: "center", gap: 8, fontSize: 11, minWidth: 0 }}>
              {waitingInfo ? (
                <span
                  className="pi-native-waiting-badge"
                  data-pi-waiting-status={waitingInfo.status}
                  title={`${waitingInfo.ownerNode ? waitingInfo.ownerNode + " " : ""}${waitingInfo.ownerTitle ? "「" + waitingInfo.ownerTitle + "」 " : ""}持有 ${waitingInfo.addon}`}
                  style={{
                    color: "#f97316",
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 3,
                    flexShrink: 1,
                    minWidth: 0,
                    overflow: "hidden",
                    whiteSpace: "nowrap",
                    textOverflow: "ellipsis",
                  }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      background: "#f97316",
                      display: "inline-block",
                      flexShrink: 0,
                    }}
                  />
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      minWidth: 0,
                    }}
                  >
                    {waitingInfo.status === "handoff"
                      ? `准备继续 · ${waitingInfo.addon}`
                      : `等待 ${waitingInfo.ownerNode || "群晖30141"} · ${waitingInfo.addon}`}
                  </span>
                </span>
              ) : rowStatus === "unknown" ? (
                <span title="服务端任务状态暂不可确认">状态待确认</span>
              ) : rowStatus === "attention" ? (
                <span title="等待你的回复" style={{ color: "#f59e0b" }}>待回复</span>
              ) : (isRunning || rowStatus === "running") ? (
                <RunningSessionIndicator />
              ) : rowStatus === "interrupted" ? (
                <span title="本轮任务异常停止，点击会话查看具体错误" style={{ color: "#f87171", fontWeight: 600 }}>异常停止</span>
              ) : isUnread ? (
                <UnreadSessionIndicator />
              ) : (
                <span title={session.nativeUpdatedAt ?? session.modified}>{formatRelativeTime(session.nativeUpdatedAt ?? session.modified, locale, initialRenderTime)}</span>
              )}
              <span className="pi-enh-session-msg-count" title={session.detailsPending ? undefined : t("sidebar.messagesCount", { count: session.messageCount })}>
                {session.detailsPending ? "…" : t("sidebar.messagesCount", { count: session.messageCount })}
              </span>
              {!session.submissionPending && <SessionModelLabel sessionId={session.id} />}
              {executionEngine !== "codex" && session.isWorktree && session.branch && (
                <span
                  title={`Worktree: ${session.cwd}`}
                  style={{ display: "flex", alignItems: "center", gap: 3, color: "var(--accent)", minWidth: 0, overflow: "hidden" }}
                >
                  <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                    <line x1="6" y1="3" x2="6" y2="15" />
                    <circle cx="18" cy="6" r="3" />
                    <circle cx="6" cy="18" r="3" />
                    <path d="M18 9a9 9 0 0 1-9 9" />
                  </svg>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{session.branch}</span>
                </span>
              )}
            </div>
            {showTags && (
              <div className="pi-enh-session-tags-row">
                {tags.slice(0, 2).map((tag) => {
                  const color = tag.color || "#9ca3af";
                  return <span key={tag.id} className="pi-enh-session-tag-pill" data-pi-native-workgroup-role={tag.id === roleTag?.id ? "true" : undefined} title={tag.name}
                    style={{ color, background: `color-mix(in srgb, ${color} 16%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 35%, transparent)` }}>
                    <span className="pi-enh-tag-dot" style={{ background: color }} />
                    <span className="pi-enh-tag-name">{tag.name}</span>
                  </span>;
                })}
                {tags.length > 2 && <span className="pi-enh-session-tag-pill pi-enh-session-tag-more"
                  style={{ color: "#9ca3af", background: "rgba(156,163,175,0.16)", border: "1px solid rgba(156,163,175,0.35)" }}
                  title={`全部标签：${tags.map((tag) => tag.name).join("、")}`}>+{tags.length - 2}</span>}
              </div>
            )}
            {showOdooAddons && (
              <div className="pi-enh-session-odoo-addons">
                {odooAddons.map((addon) => {
                  const isLatest = Boolean(addon.isLatest);
                  const status = addon.status || "";
                  const tone = addon.tone || (isLatest ? "latest" : "default");
                  const toneClass = tone === "latest" ? " is-latest" : (tone === "compat" ? " is-compat" : (tone === "warning" ? " is-warning" : ""));
                  const baseTooltip = status ? `${addon.technical} · ${status}` : addon.technical;
                  const tooltip = isLatest ? `${baseTooltip} · 最新实际更新会话` : `${baseTooltip} · 历史更新会话`;
                  const ariaLabel = isLatest ? `${addon.technical}（最新实际更新会话）` : `${addon.technical}（历史更新会话）`;
                  return (
                    <div className="pi-enh-odoo-addon-row" key={addon.technical}>
                      <span
                        className={`pi-enh-odoo-addon-pill${toneClass}`}
                        data-pi-enh-latest={isLatest ? "true" : "false"}
                        title={tooltip}
                        aria-label={ariaLabel}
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

          {menuPoint && openMenuSessionId === session.id && (!batch.active || executionEngine !== "codex") && <SessionRowMenu key={session.id} id={session.id} title={title}
            x={menuPoint.x} y={menuPoint.y} openingPointerId={menuPoint.openingPointerId} executionEngine={executionEngine} pinned={session.pinned} unread={isUnread}
            nativePinStateById={nativePinStateById} archiveMetaById={archiveMetaById} onClose={closeRowMenu} onRename={startRename} onRefresh={() => onRenamed?.()} onTogglePin={onTogglePin} onCodexUnreadSync={onCodexUnreadSync} />}


        </>
      )}
    </div>
  );
}
