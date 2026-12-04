import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { selectWhenSessionViewReady, prefetchSessionView, prefetchSessionViewOnHover } from "@/lib/session-view-prefetch";
import { SESSION_ROW_RENAME_EVENT } from "@/lib/session-row-context-menu";
import { useI18n } from "@/hooks/useI18n";
import { saveListMode, type SidebarListMode } from "@/lib/session-recent-sort";
import type { SessionInfo } from "@/lib/types";

export function useSessionItemRename(options: {
  session: SessionInfo;
  title: string;
  onRenamed?: () => void;
  rowRef: MutableRefObject<HTMLDivElement | null>;
}) {
  const { session, title, onRenamed, rowRef } = options;
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const renameActiveRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renaming) {
      const id = requestAnimationFrame(() => inputRef.current?.select());
      return () => cancelAnimationFrame(id);
    }
  }, [renaming]);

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

  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const rename = (event: Event) => {
      if (startRename()) event.preventDefault();
    };
    row.addEventListener(SESSION_ROW_RENAME_EVENT, rename);
    return () => row.removeEventListener(SESSION_ROW_RENAME_EVENT, rename);
  }, [rowRef, startRename]);

  const cancelRename = useCallback(() => {
    renameActiveRef.current = false;
    setRenaming(false);
  }, []);

  const commitRename = useCallback(async () => {
    if (!renameActiveRef.current) return;
    renameActiveRef.current = false;
    const name = renameValue.trim();
    setRenaming(false);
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

  return {
    renaming,
    renameValue,
    setRenameValue,
    inputRef,
    startRename,
    cancelRename,
    commitRename,
  };
}

export function SessionItemRenameInput({
  inputRef,
  renameValue,
  setRenameValue,
  title,
  cancelRename,
  commitRename,
}: {
  inputRef: MutableRefObject<HTMLInputElement | null>;
  renameValue: string;
  setRenameValue: (v: string) => void;
  title: string;
  cancelRename: () => void;
  commitRename: () => Promise<void>;
}) {
  return (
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
  );
}

export function SidebarNewSessionButton({
  newSessionCwd,
  onClick,
}: {
  newSessionCwd: string | null;
  onClick: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      aria-label={t("sidebar.new")}
      onClick={onClick}
      disabled={!newSessionCwd}
      style={{
        display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
        background: "var(--bg-hover)",
        border: "1px solid var(--border)",
        color: newSessionCwd ? "var(--text-muted)" : "var(--text-dim)",
        cursor: newSessionCwd ? "pointer" : "not-allowed",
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
      title={newSessionCwd ? t("sidebar.newSessionTitle", { path: newSessionCwd }) : t("sidebar.selectProject")}
      onMouseEnter={(e) => {
        if (!newSessionCwd) return;
        e.currentTarget.style.background = "var(--bg-selected)";
        e.currentTarget.style.color = "var(--accent)";
        e.currentTarget.style.borderColor = "rgba(37,99,235,0.35)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = "var(--bg-hover)";
        e.currentTarget.style.color = newSessionCwd ? "var(--text-muted)" : "var(--text-dim)";
        e.currentTarget.style.borderColor = "var(--border)";
      }}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
        <line x1="6" y1="1" x2="6" y2="11" />
        <line x1="1" y1="6" x2="11" y2="6" />
      </svg>
    </button>
  );
}

export function SidebarSearchToggleButton({
  open,
  shortcutEnabled,
  onToggle,
}: {
  open: boolean;
  shortcutEnabled: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const label = `${t("sidebar.toggleSessionSearch")}${shortcutEnabled ? " (Ctrl+F)" : ""}`;
  return (
    <button
      type="button"
      onClick={onToggle}
      title={label}
      aria-label={label}
      aria-expanded={open}
      aria-controls="session-search-input"
      data-pi-native-session-search-shortcut="true"
      className={`flex h-[32px] w-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] border border-border hover:bg-bg-selected focus-visible:outline-2 focus-visible:outline-accent ${open ? "bg-bg-selected text-accent" : "bg-bg-hover text-text-muted"}`}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
      </svg>
    </button>
  );
}

export function SidebarListModeToggleButton({
  listMode,
  onChangeMode,
}: {
  listMode: SidebarListMode;
  onChangeMode: (next: SidebarListMode) => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-pi-list-mode-toggle="true"
      onClick={() => {
        const next: SidebarListMode = listMode === "recent" ? "projects" : "recent";
        onChangeMode(next);
        saveListMode(next);
      }}
      title={t("sidebar.listRecent")}
      aria-label={t("sidebar.listRecent")}
      aria-pressed={listMode === "recent"}
      className={`flex h-[32px] w-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] border border-border hover:bg-bg-selected focus-visible:outline-2 focus-visible:outline-accent ${listMode === "recent" ? "bg-bg-selected text-accent" : "bg-bg-hover text-text-muted"}`}
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 15.5 14" />
      </svg>
    </button>
  );
}

export function SessionItemTagPills({
  tags,
  roleTagId,
}: {
  tags: Array<{ id: string; name: string; color?: string | null }>;
  roleTagId?: string;
}) {
  return (
    <>
      {tags.slice(0, 2).map((tag) => {
        const color = tag.color || "#9ca3af";
        return (
          <span
            key={tag.id}
            className="pi-enh-session-tag-pill"
            data-pi-native-workgroup-role={tag.id === roleTagId ? "true" : undefined}
            title={tag.name}
            style={{ color, background: `color-mix(in srgb, ${color} 16%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 35%, transparent)` }}
          >
            <span className="pi-enh-tag-dot" style={{ background: color }} />
            <span className="pi-enh-tag-name">{tag.name}</span>
          </span>
        );
      })}
      {tags.length > 2 && (
        <span
          className="pi-enh-session-tag-pill pi-enh-session-tag-more"
          style={{ color: "#9ca3af", background: "rgba(156,163,175,0.16)", border: "1px solid rgba(156,163,175,0.35)" }}
          title={`全部标签：${tags.map((tag) => tag.name).join("、")}`}
        >
          +{tags.length - 2}
        </span>
      )}
    </>
  );
}

export function SessionItemOdooAddonsPills({
  addons,
}: {
  addons: Array<{ technical: string; status?: string; tone?: string; isLatest?: boolean }>;
}) {
  return (
    <>
      {addons.map((addon) => {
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
    </>
  );
}

export function SessionItemWaitingBadge({
  waitingInfo,
}: {
  waitingInfo: { status: "waiting" | "handoff"; ownerNode: string; ownerTitle: string; addon: string };
}) {
  return (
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
  );
}

export function useSessionSidebarNavigation(options: {
  isCodexEngine: boolean;
  executionEngine: "pi" | "codex";
  newSessionCwd: string | null;
  selectedCwdProp?: string | null;
  recentProjects: Array<{ root: string }>;
  homeDir: string;
  restoredRef: MutableRefObject<boolean>;
  selectedGenerationRef: MutableRefObject<number>;
  selectedCatalogCandidateRef: MutableRefObject<SessionInfo | null>;
  selectedSessionIdRef: MutableRefObject<string | null>;
  setInitialRestoreError: Dispatch<SetStateAction<string | null>>;
  setAllSessions: Dispatch<SetStateAction<SessionInfo[]>>;
  setSelectedCwd: Dispatch<SetStateAction<string | null>>;
  loadSessions: (showLoading?: boolean, force?: boolean, summary?: boolean) => Promise<void>;
  onSelectSession: (session: SessionInfo, isRestore?: boolean, entryId?: string, blockIndex?: number) => void;
  onNewSession?: (sessionId: string, cwd: string, engine: "pi" | "codex") => void;
}) {
  const {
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
    onSelectSession,
    onNewSession,
  } = options;

  const handleSelectSessionFromList = useCallback((s: SessionInfo, entryId?: string, blockIndex?: number) => {
    if (s.submissionPending) return;
    const select = () => {
      restoredRef.current = true;
      selectedGenerationRef.current += 1;
      selectedCatalogCandidateRef.current = s;
      setInitialRestoreError(null);
      setAllSessions((current) => current.some((session) => session.id === s.id) ? current : [s, ...current]);
      if (s.cwd) setSelectedCwd(s.cwd);
      onSelectSession(s, false, entryId, blockIndex);
    };
    if (isCodexEngine || s.id === selectedSessionIdRef.current) select();
    else selectWhenSessionViewReady(s.id, select);
  }, [isCodexEngine, onSelectSession, restoredRef, selectedCatalogCandidateRef, selectedGenerationRef, selectedSessionIdRef, setAllSessions, setInitialRestoreError, setSelectedCwd]);

  const handlePrefetchSession = useCallback((session: SessionInfo, immediate: boolean) => {
    if (isCodexEngine || session.submissionPending || session.id === selectedSessionIdRef.current) return;
    if (immediate) void prefetchSessionView(session.id);
    else prefetchSessionViewOnHover(session.id);
  }, [isCodexEngine, selectedSessionIdRef]);

  const handleUnavailableSearchSession = useCallback((sessionId: string) => {
    if (selectedCatalogCandidateRef.current?.id === sessionId) selectedCatalogCandidateRef.current = null;
    setAllSessions((current) => current.filter((session) => session.id !== sessionId));
    void loadSessions(false, true);
  }, [loadSessions, selectedCatalogCandidateRef, setAllSessions]);

  const lastNewSessionTapRef = useRef(0);
  const handleNewSession = useCallback(() => {
    const now = Date.now();
    if (now - lastNewSessionTapRef.current < 350) return false;
    lastNewSessionTapRef.current = now;
    const effectiveCwd = newSessionCwd ?? selectedCwdProp ?? recentProjects[0]?.root ?? (isCodexEngine ? null : homeDir || null);
    if (!effectiveCwd) return false;
    restoredRef.current = true;
    selectedGenerationRef.current += 1;
    selectedCatalogCandidateRef.current = null;
    setInitialRestoreError(null);
    setSelectedCwd(effectiveCwd);
    onNewSession?.("", effectiveCwd, executionEngine);
    return true;
  }, [executionEngine, homeDir, isCodexEngine, newSessionCwd, onNewSession, recentProjects, restoredRef, selectedCatalogCandidateRef, selectedCwdProp, selectedGenerationRef, setInitialRestoreError, setSelectedCwd]);

  return {
    handleSelectSessionFromList,
    handlePrefetchSession,
    handleUnavailableSearchSession,
    handleNewSession,
  };
}

export function SessionItemWorktreeBranch({ cwd, branch }: { cwd: string; branch: string }) {
  return (
    <span title={`Worktree: ${cwd}`} style={{ display: "flex", alignItems: "center", gap: 3, color: "var(--accent)", minWidth: 0, overflow: "hidden" }}>
      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
        <line x1="6" y1="3" x2="6" y2="15" />
        <circle cx="18" cy="6" r="3" />
        <circle cx="6" cy="18" r="3" />
        <path d="M18 9a9 9 0 0 1-9 9" />
      </svg>
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{branch}</span>
    </span>
  );
}
