"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { CodexProject } from "@/lib/project-groups";
import type { SidebarBootstrap } from "@/lib/sidebar-bootstrap";
import type { SessionInfo } from "@/lib/types";
import { restoreNativeUnread, persistNativeUnread, recordNativeUnreadDelta } from "@/lib/session-read-actions";
import { type EnhancementProjectActivity } from "@/lib/project-status-store";
import { useI18n } from "@/hooks/useI18n";

export const SESSION_LIST_ITEM_HEIGHT = 32;
export const SESSION_TAG_ROW_EXTRA = 21;
export const SESSION_SEARCH_PREFERENCES_EVENT = "pi:session-search-preferences-change";
export const ENHANCEMENT_SETTINGS_STORAGE_KEY = "pi-enh-settings-v1";
export const SESSION_SEARCH_SHORTCUT_STORAGE_KEY = "pi-enh-plugin-session-search-shortcut";

export interface FileManagerAvailability {
  supported: boolean;
  reason: string | null;
  platform: string;
}

export type SessionRowMenuAnchor = {
  sessionId: string;
  title: string;
  x: number;
  y: number;
  openingPointerId?: number;
  executionEngine: "pi" | "codex" | "acp";
  pinned?: boolean;
};

// Server error codes with a translation; any other code is shown verbatim.
export const FILE_MANAGER_ERROR_KEYS: Record<string, string> = {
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

export function ToolbarIconButton({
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
        width: 28, height: 28, padding: 0, marginRight,
        background,
        border: "none",
        color,
        cursor: disabled ? "default" : "pointer",
        borderRadius: 8,
        flexShrink: 0,
        opacity: disabled ? 0.6 : 1,
        transition: "color 130ms ease, background-color 130ms ease, transform 100ms ease",
      }}
      onMouseEnter={enter}
      onMouseLeave={leave}
    >
      {children}
    </button>
  );
}

export function sessionListUrl(summary: boolean, force: boolean, engine: "pi" | "codex" | "acp", connectionId?: string | null): string {
  const base = summary ? `/api/sessions?engine=${engine}&summary=1`
    : force ? `/api/sessions?engine=${engine}&force=1` : `/api/sessions?engine=${engine}`;
  return connectionId && connectionId !== "legacy" ? `${base}&connectionId=${encodeURIComponent(connectionId)}` : base;
}

export const EMPTY_LOCAL_SESSIONS: SessionInfo[] = [];


export interface WorktreeEntry {
  path: string;
  branch: string | null;
  isMain: boolean;
}

export interface WorktreeState {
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

export interface ProjectSelection {
  root: string;
  key: string;
  name?: string;
}

export interface ValidatedProject {
  cwd: string;
  root: string;
  key: string;
  codexWorkspaceKey?: string;
}

export const UNREAD_SESSIONS_STORAGE_KEY = "pi-web:unread-session-ids";
export const LAST_CUSTOM_CWD_STORAGE_KEY = "pi-web:last-custom-cwd";
export const RUNNING_SESSIONS_POLL_MS = 2500;
export const BACKGROUND_STATUS_POLL_MS = 8000;
export const SESSION_DETAILS_HYDRATION_DELAY_MS = 750;
export const SESSION_PANE_DEFAULT_HEIGHT = 320;
export const SESSION_PANE_MIN_HEIGHT = 80;
export const EXPLORER_PANE_MIN_HEIGHT = 120;
export const SESSION_PANE_MAX_HEIGHT = 1600;

export function loadLastCustomCwd(engine: "pi" | "codex" | "acp"): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(`${LAST_CUSTOM_CWD_STORAGE_KEY}:${engine}`)
      ?? (engine === "pi" ? window.localStorage.getItem(LAST_CUSTOM_CWD_STORAGE_KEY) : null) ?? "";
  } catch {
    return "";
  }
}

export function saveLastCustomCwd(cwd: string, engine: "pi" | "codex" | "acp"): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${LAST_CUSTOM_CWD_STORAGE_KEY}:${engine}`, cwd);
  } catch {
    // Persistence is best-effort.
  }
}

export function loadUnreadSessionIds(engine: string): Set<string> {
  if (typeof window === "undefined") return new Set();
  try { return restoreNativeUnread(window.localStorage, window.sessionStorage, UNREAD_SESSIONS_STORAGE_KEY, engine); } catch { return new Set(); }
}
export function saveUnreadSessionIds(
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
export function displayCwd(cwd: string, homeDir?: string): string {
  return (homeDir && cwd.startsWith(homeDir)) ? "~" + cwd.slice(homeDir.length) : cwd;
}

/**
 * Path label that ellipsizes on the LEFT, keeping the (most relevant) trailing
 * segments visible: "…orkspace/pi-web". Shows as much of the path as fits
 * instead of a fixed number of segments. The rtl container moves the ellipsis
 * to the left edge; the inner plaintext bidi isolation keeps the path itself
 * rendered strictly left-to-right (no punctuation reordering).
 */
export function PathLabel({ text, style }: { text: string; style?: CSSProperties }) {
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

export const DROPDOWN_ANIMATION_MS = 200;


export function AnimatedDropdown({ open, children, style }: { open: boolean; children: ReactNode; style: CSSProperties }) {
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


function formatIndicatorTooltip(label: string, relativeTime?: string) {
  return relativeTime ? `${label} · ${relativeTime}` : label;
}

export function RunningSessionIndicator({ relativeTime }: { relativeTime?: string } = {}) {
  const { t } = useI18n();
  const label = t("sidebar.agentRunning");
  return (
    <span
      className="pi-running-session-indicator pi-session-trailing-slot"
      data-pi-session-status="running"
      title={formatIndicatorTooltip(label, relativeTime)}
      aria-label={label}
    >
      <svg
        className="pi-running-session-dots"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="currentColor"
        aria-hidden="true"
      >
        <circle cx="5" cy="5" r="1.85" className="pi-running-dot pi-running-dot-1" />
        <circle cx="11" cy="5" r="1.85" className="pi-running-dot pi-running-dot-2" />
        <circle cx="11" cy="11" r="1.85" className="pi-running-dot pi-running-dot-3" />
        <circle cx="5" cy="11" r="1.85" className="pi-running-dot pi-running-dot-4" />
      </svg>
    </span>
  );
}

export function UnreadSessionIndicator({ relativeTime }: { relativeTime?: string } = {}) {
  const { t } = useI18n();
  return (
    <span
      className="pi-unread-session-indicator pi-session-trailing-slot"
      data-pi-session-status="unread"
      title={formatIndicatorTooltip(t("sidebar.newActivity"), relativeTime)}
      aria-label={t("sidebar.newSessionActivity")}
    >
      <span className="pi-unread-session-dot" aria-hidden="true" />
    </span>
  );
}

export function AttentionSessionIndicator({ relativeTime }: { relativeTime?: string } = {}) {
  return (
    <span
      className="pi-native-session-status pi-attention-session-indicator pi-session-trailing-slot"
      data-pi-session-status="attention"
      title={formatIndicatorTooltip("等待你的回复", relativeTime)}
      aria-label="待回复"
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.4" />
        <path
          d="M6.25 6.35a1.85 1.85 0 0 1 3.55.72c0 1.25-1.8 1.48-1.8 2.68"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="8" cy="11.65" r="0.85" fill="currentColor" />
      </svg>
    </span>
  );
}

export function InterruptedSessionIndicator({ relativeTime }: { relativeTime?: string } = {}) {
  return (
    <span
      className="pi-native-session-status pi-interrupted-session-indicator pi-session-trailing-slot"
      data-pi-session-status="interrupted"
      title={formatIndicatorTooltip("本轮任务异常停止，点击会话查看具体错误", relativeTime)}
      aria-label="异常停止"
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.4" />
        <path
          d="M8 4.7v4.15"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
        />
        <circle cx="8" cy="11.35" r="0.85" fill="currentColor" />
      </svg>
    </span>
  );
}

export function UnknownSessionIndicator({ relativeTime }: { relativeTime?: string } = {}) {
  return (
    <span
      className="pi-native-session-status pi-unknown-session-indicator pi-session-trailing-slot"
      data-pi-session-status="unknown"
      title={formatIndicatorTooltip("服务端任务状态暂不可确认", relativeTime)}
      aria-label="状态待确认"
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="6.1" stroke="currentColor" strokeWidth="1.35" strokeDasharray="2.4 2.1" />
        <path
          d="M5.75 8h4.5"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinecap="round"
        />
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
export function ProjectStatusDot({ activity, label = activity.label }: { activity: EnhancementProjectActivity; label?: string }) {
  const color = { attention: "#f59e0b", interrupted: "#f87171", running: "var(--accent)", unknown: "#a1a1aa" }[activity.status || "unknown"];
  return <span data-pi-native-project-status-dot={activity.status || undefined} title={label} aria-label={label}
    style={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, marginLeft: 6, background: color }} />;
}
export function ProjectStatusBadges({ activity }: { activity: EnhancementProjectActivity }) {
  if (!activity.status) return null;
  return <span title={activity.label} aria-label={activity.label} style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 10, marginLeft: 6 }}>
    <ProjectStatusDot activity={activity} />{activity.label}
  </span>;
}

export function showProjectActivity(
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
          style={{ display: "inline-flex", alignItems: "center", gap: 3, color: "var(--accent)", fontSize: 10.5, fontFamily: "var(--font-sans)", fontVariantNumeric: "tabular-nums" }}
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
          style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "#3b82f6", fontSize: 10.5, fontFamily: "var(--font-sans)", fontVariantNumeric: "tabular-nums" }}
        >
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "currentColor", display: "inline-block" }} />
          {activity.unread}
        </span>
      )}
    </span>
  );
}

export function isMobileSessionRenameDisabled(event?: {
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


export interface SessionSidebarProps {
  explorerVisible?: boolean;
  bootstrap?: SidebarBootstrap;
  executionEngine?: "pi" | "codex" | "acp";
  connectionId?: string | null;
  /** Local server OS platform (process.platform), used to guard cross-OS cwd values. */
  serverPlatform?: string | null;
  codexProjects?: readonly CodexProject[];
  codexProjectCatalogGeneration?: number | null;
  codexProjectCatalogStatus?: "idle" | "loading" | "ready" | "failed";
  codexEnabled?: boolean;
  acpEnabled?: boolean;
  onExecutionEngineChange?: (engine: "pi" | "codex" | "acp") => Promise<void>;
  initialCwd?: string | null;
  localSessions?: SessionInfo[];
  selectedSessionId: string | null;
  onSelectSession: (session: SessionInfo, isRestore?: boolean, entryId?: string, blockIndex?: number) => void;
  onInsertSessionReference?: (session: SessionInfo) => void;
  onNewSession?: (sessionId: string, cwd: string, engine: "pi" | "codex" | "acp") => void;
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
  onFileEntryMoved?: (from: string, to: string) => void;
  onFileEntryDeleted?: (deleted: string) => void;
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
  onProjectsChange?: (projects: Array<{ cwd: string; label: string; projectRoot?: string | null; projectKey?: string | null }>) => void;
  onDiscardPendingSession?: (session: SessionInfo) => void;
  onCloseSidebar?: () => void;
  startNewSessionRef?: { current: (() => boolean) | null };
}
