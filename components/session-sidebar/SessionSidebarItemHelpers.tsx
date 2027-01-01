import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { SELECT_WAIT_MS, selectWhenSessionViewReady, prefetchSessionView, prefetchSessionViewOnHover } from "@/lib/session-view-prefetch";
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
  const [renameSaving, setRenameSaving] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const renameActiveRef = useRef(false);
  const renameSavingRef = useRef(false);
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
    renameSavingRef.current = false;
    setRenameSaving(false);
    setRenameError(null);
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
    renameSavingRef.current = false;
    setRenameSaving(false);
    setRenameError(null);
    setRenaming(false);
  }, []);

  const commitRename = useCallback(async () => {
    if (!renameActiveRef.current || renameSavingRef.current) return;
    const name = renameValue.trim();
    if (!name) {
      cancelRename();
      return;
    }
    if (renameValue === title || name === (session.name ?? "")) {
      cancelRename();
      return;
    }
    renameSavingRef.current = true;
    setRenameSaving(true);
    setRenameError(null);
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error || "重命名未保存");
      }
      renameActiveRef.current = false;
      setRenameError(null);
      setRenaming(false);
      onRenamed?.();
    } catch (error) {
      renameActiveRef.current = true;
      setRenameError(error instanceof Error ? error.message : "重命名未保存");
      requestAnimationFrame(() => inputRef.current?.focus());
    } finally {
      renameSavingRef.current = false;
      setRenameSaving(false);
    }
  }, [cancelRename, renameValue, session.id, session.name, onRenamed, title]);

  const handleRenameValueChange = useCallback((value: string) => {
    setRenameValue(value);
    setRenameError(null);
  }, []);

  return {
    renaming,
    renameValue,
    setRenameValue: handleRenameValueChange,
    renameSaving,
    renameError,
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
  renameSaving = false,
  renameError = null,
  title,
  cancelRename,
  commitRename,
}: {
  inputRef: MutableRefObject<HTMLInputElement | null>;
  renameValue: string;
  setRenameValue: (v: string) => void;
  renameSaving?: boolean;
  renameError?: string | null;
  title: string;
  cancelRename: () => void;
  commitRename: () => Promise<void>;
}) {
  return (
    <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
      <input
        ref={inputRef}
        value={renameValue}
        readOnly={renameSaving}
        aria-invalid={renameError ? true : undefined}
        onChange={(e) => setRenameValue(e.target.value)}
        onBlur={() => {
          if (renameSaving || renameError) return;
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
          width: "100%",
          fontSize: 12,
          padding: renameError ? "2px 8px" : "5px 8px",
          border: `1px solid ${renameError ? "#ef4444" : "var(--accent)"}`,
          borderRadius: 5,
          outline: "none",
          background: "var(--bg)",
          color: "var(--text)",
          height: renameError ? 24 : 30,
          opacity: renameSaving ? 0.72 : 1,
        }}
      />
      {renameError && (
        <div
          role="alert"
          title={renameError}
          style={{
            fontSize: 10,
            lineHeight: 1.2,
            color: "#ef4444",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {renameError}
        </div>
      )}
    </div>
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
      className="ow-sidebar-action-btn"
      title={newSessionCwd ? t("sidebar.newSessionTitle", { path: newSessionCwd }) : t("sidebar.selectProject")}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
        <line x1="6" y1="1" x2="6" y2="11" />
        <line x1="1" y1="6" x2="11" y2="6" />
      </svg>
    </button>
  );
}

export function SidebarNewAcpButton({
  newSessionCwd,
  busy = false,
  onClick,
}: {
  newSessionCwd: string | null;
  busy?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label="新建 Antigravity ACP 会话"
      onClick={onClick}
      disabled={!newSessionCwd || busy}
      className="ow-sidebar-action-btn"
      title={newSessionCwd ? `在 ${newSessionCwd} 新建 Antigravity ACP 会话` : "请先选择项目目录"}
      style={{ width: "auto", padding: "0 6px", fontSize: 10, fontWeight: 700, letterSpacing: "0.02em" }}
    >
      {busy ? "…" : "ACP"}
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
  const label = `${t("sidebar.toggleSessionSearch")}${shortcutEnabled ? " (Ctrl+Shift+F)" : ""}`;
  return (
    <button
      type="button"
      onClick={onToggle}
      title={label}
      aria-label={label}
      aria-expanded={open}
      aria-controls="session-search-input"
      data-pi-native-session-search-shortcut="true"
      className={`ow-sidebar-action-btn${open ? " is-active" : ""}`}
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
  const { t, locale } = useI18n();
  const isEn = locale === "en";
  const isTw = locale === "zh-TW";
  const activeLabel = listMode === "recent"
    ? (isEn
        ? `${t("sidebar.listRecent")} (click to group by project)`
        : isTw
          ? `${t("sidebar.listRecent")}（點擊切換依專案分組）`
          : `${t("sidebar.listRecent")}（点击切换按项目分组）`)
    : (isEn
        ? `${t("sidebar.listProjects")} (click to sort by date)`
        : isTw
          ? `${t("sidebar.listProjects")}（點擊切換依時間排序）`
          : `${t("sidebar.listProjects")}（点击切换按时间排序）`);
  return (
    <button
      type="button"
      data-pi-list-mode-toggle="true"
      data-list-mode={listMode}
      onClick={() => {
        const next: SidebarListMode = listMode === "recent" ? "projects" : "recent";
        onChangeMode(next);
        saveListMode(next);
      }}
      title={activeLabel}
      aria-label={activeLabel}
      aria-pressed={listMode === "recent"}
      className={`ow-sidebar-action-btn${listMode === "recent" ? " is-active" : ""}`}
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
        const color = tag.color?.trim() || "#9ca3af";
        return (
          <span
            key={tag.id}
            className="pi-enh-session-tag-pill"
            data-pi-native-workgroup-role={tag.id === roleTagId ? "true" : undefined}
            title={tag.name}
            style={{ "--pi-tag-accent": color } as CSSProperties}
          >
            <span className="pi-enh-tag-dot" aria-hidden="true" />
            <span className="pi-enh-tag-name">{tag.name}</span>
          </span>
        );
      })}
      {tags.length > 2 && (
        <span
          className="pi-enh-session-tag-pill pi-enh-session-tag-more"
          style={{ "--pi-tag-accent": "#a1a1aa" } as CSSProperties}
          title={`全部标签：${tags.map((tag) => tag.name).join("、")}`}
        >
          +{tags.length - 2}
        </span>
      )}
    </>
  );
}

const ODOO_ADDON_ENGINE_LABELS: Record<string, string> = {
  pi: "Pi",
  codex: "Codex",
  antigravity: "Antigravity",
  acp: "Antigravity",
  agy: "Antigravity",
};

export function formatOdooAddonSourceTime(value?: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function resolveOdooAddonReleaseState(addon: {
  releaseState?: string;
  isLatest?: boolean;
}): "latest" | "test-pending" | "stale" | "unknown" {
  const raw = addon.releaseState;
  if (raw === "latest" || raw === "test-pending" || raw === "stale" || raw === "unknown") return raw;
  return addon.isLatest ? "latest" : "stale";
}

export function odooAddonToneClass(addon: { tone?: string; isLatest?: boolean }): string {
  const tone = addon.tone || (addon.isLatest ? "latest" : "default");
  if (tone === "latest") return " is-latest";
  if (tone === "test-pending") return " is-test-pending";
  if (tone === "compat") return " is-compat";
  if (tone === "warning") return " is-warning";
  return "";
}

export function buildOdooAddonTooltip(addon: {
  technical: string;
  status?: string;
  version?: string;
  latestVersion?: string;
  testVersion?: string;
  isLatest?: boolean;
  releaseState?: string;
  latestSource?: { sessionId?: string; updatedAt?: string; version?: string; engine?: string; sessionTitle?: string };
}): string {
  const state = resolveOdooAddonReleaseState(addon);
  const parts: string[] = [addon.technical];
  if (addon.status) parts.push(addon.status);
  if (state === "latest") {
    if (addon.version) parts.push(`会话版本 ${addon.version}`);
  }
  if (addon.latestVersion) parts.push(`正式版 ${addon.latestVersion}`);
  if (addon.testVersion) parts.push(`测试版 ${addon.testVersion}`);
  if (state === "test-pending") parts.push("测试版已更新，正式版未发布");
  else if (state === "stale") parts.push("历史版本");
  else if (state === "unknown") parts.push("版本未知");
  const source = addon.latestSource;
  const engineRaw = source?.engine ? String(source.engine).trim() : "";
  const engine = engineRaw ? (ODOO_ADDON_ENGINE_LABELS[engineRaw.toLowerCase()] || engineRaw) : "";
  const title = source?.sessionTitle
    ? String(source.sessionTitle).trim()
    : (source?.sessionId ? `会话 ${String(source.sessionId).slice(0, 8)}` : "");
  const sourceLabel = [engine, title ? `「${title}」` : ""].filter(Boolean).join(" ");
  if (state === "latest") {
    if (sourceLabel) parts.push(`来源 ${sourceLabel}`);
  } else if (state === "test-pending") {
    if (sourceLabel) parts.push(`由 ${sourceLabel} 更新`);
  } else if (sourceLabel) {
    parts.push(`由 ${sourceLabel} 更新`);
  }
  const when = formatOdooAddonSourceTime(source?.updatedAt);
  if (when) parts.push(when);
  else if (state !== "latest" && !addon.latestVersion && !addon.testVersion) parts.push("历史更新会话");
  return parts.join(" · ");
}

export function buildOdooAddonAriaLabel(addon: {
  technical: string;
  latestVersion?: string;
  testVersion?: string;
  isLatest?: boolean;
  releaseState?: string;
  latestSource?: { engine?: string; sessionTitle?: string };
}): string {
  const release = resolveOdooAddonReleaseState(addon);
  const state = release === "latest" ? "最新版本" : (release === "test-pending" ? "测试版已更新，正式版未发布" : (release === "unknown" ? "版本未知" : "历史版本"));
  const prod = addon.latestVersion ? ` · 正式版 ${addon.latestVersion}` : "";
  const test = addon.testVersion ? ` · 测试版 ${addon.testVersion}` : "";
  const source = addon.latestSource?.sessionTitle ? ` · ${addon.latestSource.sessionTitle}` : "";
  return `${addon.technical}（${state}${prod}${test}${source}）`;
}

export interface OdooAddonPopoverState {
  key: string;
  technical: string;
  tooltip: string;
  toneClass: string;
  releaseState: string;
  anchorEl: HTMLElement;
}

let activeOdooAddonPopover: OdooAddonPopoverState | null = null;
const odooAddonPopoverListeners = new Set<() => void>();

function notifyOdooAddonPopoverListeners() {
  for (const listener of odooAddonPopoverListeners) {
    listener();
  }
}

export function closeOdooAddonPopover() {
  if (!activeOdooAddonPopover) return;
  const prevAnchor = activeOdooAddonPopover.anchorEl;
  delete prevAnchor.dataset.piEnhPopoverOpen;
  prevAnchor.setAttribute("aria-expanded", "false");
  activeOdooAddonPopover = null;
  notifyOdooAddonPopoverListeners();
}

export function toggleOdooAddonPopover(next: OdooAddonPopoverState) {
  if (activeOdooAddonPopover && activeOdooAddonPopover.key === next.key) {
    closeOdooAddonPopover();
    return;
  }
  if (activeOdooAddonPopover) {
    const prevAnchor = activeOdooAddonPopover.anchorEl;
    delete prevAnchor.dataset.piEnhPopoverOpen;
    prevAnchor.setAttribute("aria-expanded", "false");
  }
  next.anchorEl.dataset.piEnhPopoverOpen = "true";
  next.anchorEl.setAttribute("aria-expanded", "true");
  activeOdooAddonPopover = next;
  notifyOdooAddonPopoverListeners();
}

export function OdooAddonPopoverPortal() {
  const [popover, setPopover] = useState<OdooAddonPopoverState | null>(activeOdooAddonPopover);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number; ready: boolean }>({
    top: -9999,
    left: -9999,
    ready: false,
  });

  useEffect(() => {
    const sync = () => setPopover(activeOdooAddonPopover);
    odooAddonPopoverListeners.add(sync);
    return () => {
      odooAddonPopoverListeners.delete(sync);
    };
  }, []);

  useLayoutEffect(() => {
    if (!popover || !popoverRef.current) return;
    if (!popover.anchorEl.isConnected) {
      closeOdooAddonPopover();
      return;
    }
    const anchorRect = popover.anchorEl.getBoundingClientRect();
    const popRect = popoverRef.current.getBoundingClientRect();
    const margin = 10;
    const gap = 6;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const maxLeft = Math.max(margin, vw - popRect.width - margin);
    const left = Math.min(Math.max(margin, anchorRect.left), maxLeft);
    const belowTop = anchorRect.bottom + gap;
    const aboveTop = anchorRect.top - popRect.height - gap;
    let top = belowTop;
    if (belowTop + popRect.height > vh - margin && aboveTop >= margin) {
      top = aboveTop;
    } else if (belowTop + popRect.height > vh - margin) {
      top = Math.max(margin, vh - popRect.height - margin);
    }
    setPosition({ top: Math.round(top), left: Math.round(left), ready: true });
  }, [popover]);

  useEffect(() => {
    if (!popover) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (popover.anchorEl.contains(target)) return;
      closeOdooAddonPopover();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeOdooAddonPopover();
      }
    };
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && popoverRef.current?.contains(target)) return;
      closeOdooAddonPopover();
    };
    const onResize = () => closeOdooAddonPopover();

    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [popover]);

  if (!popover || typeof document === "undefined") return null;

  const prefix = `${popover.technical} · `;
  const detailText = popover.tooltip.startsWith(prefix)
    ? popover.tooltip.slice(prefix.length)
    : (popover.tooltip === popover.technical ? "" : popover.tooltip);

  return createPortal(
    <div
      ref={popoverRef}
      role="tooltip"
      className={`pi-enh-odoo-addon-popover${popover.toneClass}`}
      data-pi-enh-release-state={popover.releaseState}
      data-pi-enh-addon-technical={popover.technical}
      style={{
        position: "fixed",
        top: position.top,
        left: position.left,
        visibility: position.ready ? "visible" : "hidden",
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="pi-enh-odoo-addon-popover-header">
        <span className="pi-enh-odoo-addon-dot" aria-hidden="true" />
        <span className="pi-enh-odoo-addon-popover-title">{popover.technical}</span>
      </div>
      {detailText && (
        <div className="pi-enh-odoo-addon-popover-detail">{detailText}</div>
      )}
    </div>,
    document.body,
  );
}

export function SessionItemOdooAddonsPills({
  addons,
  sessionId,
}: {
  addons: Array<{ technical: string; status?: string; tone?: string; isLatest?: boolean; releaseState?: string }>;
  sessionId?: string;
}) {
  return (
    <>
      {addons.map((addon) => {
        const isLatest = Boolean(addon.isLatest);
        const toneClass = odooAddonToneClass(addon);
        const tooltip = buildOdooAddonTooltip(addon);
        const ariaLabel = buildOdooAddonAriaLabel(addon);
        const releaseState = resolveOdooAddonReleaseState(addon);
        const handleToggle = (anchorEl: HTMLElement) => {
          toggleOdooAddonPopover({
            key: `${sessionId ?? "row"}::${addon.technical}`,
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
              onPointerDown={(event) => {
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.stopPropagation();
                event.preventDefault();
                handleToggle(event.currentTarget);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.stopPropagation();
                  event.preventDefault();
                  handleToggle(event.currentTarget);
                }
              }}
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
  executionEngine: "pi" | "codex" | "acp";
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
  onImmediateMarkRead?: (session: SessionInfo) => void;
  onSelectSession: (session: SessionInfo, isRestore?: boolean, entryId?: string, blockIndex?: number) => void;
  onNewSession?: (sessionId: string, cwd: string, engine: "pi" | "codex" | "acp") => void;
  onFocusComposer?: () => void;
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
    onImmediateMarkRead,
    onSelectSession,
    onNewSession,
    onFocusComposer,
  } = options;

  const handleSelectSessionFromList = useCallback((s: SessionInfo, entryId?: string, blockIndex?: number) => {
    if (s.submissionPending && s.id.startsWith("new:")) return;
    // Optimistically clear unread dot on click before prefetch/view sync completes.
    onImmediateMarkRead?.(s);
    const select = () => {
      restoredRef.current = true;
      selectedGenerationRef.current += 1;
      selectedCatalogCandidateRef.current = s;
      setInitialRestoreError(null);
      setAllSessions((current) => current.some((session) => session.id === s.id) ? current : [s, ...current]);
      if (s.cwd) setSelectedCwd(s.cwd);
      onSelectSession(s, false, entryId, blockIndex);
    };
    if (isCodexEngine || s.submissionPending || s.id === selectedSessionIdRef.current) select();
    else selectWhenSessionViewReady(s.id, select, SELECT_WAIT_MS, Date.parse(s.modified));
  }, [isCodexEngine, onImmediateMarkRead, onSelectSession, restoredRef, selectedCatalogCandidateRef, selectedGenerationRef, selectedSessionIdRef, setAllSessions, setInitialRestoreError, setSelectedCwd]);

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
    if (now - lastNewSessionTapRef.current < 350) {
      onFocusComposer?.();
      return false;
    }
    lastNewSessionTapRef.current = now;
    const effectiveCwd = newSessionCwd ?? selectedCwdProp ?? recentProjects[0]?.root ?? (isCodexEngine ? null : homeDir || null);
    if (!effectiveCwd) return false;
    restoredRef.current = true;
    selectedGenerationRef.current += 1;
    selectedCatalogCandidateRef.current = null;
    setInitialRestoreError(null);
    setSelectedCwd(effectiveCwd);
    onNewSession?.("", effectiveCwd, executionEngine);
    onFocusComposer?.();
    return true;
  }, [executionEngine, homeDir, isCodexEngine, newSessionCwd, onFocusComposer, onNewSession, recentProjects, restoredRef, selectedCatalogCandidateRef, selectedCwdProp, selectedGenerationRef, setInitialRestoreError, setSelectedCwd]);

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
