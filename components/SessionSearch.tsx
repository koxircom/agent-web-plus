"use client";

import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  getEnhancementSearchResultDataProps,
  getSessionSearchCatalogScope,
  getSearchTagFilterState,
  getSearchArchiveSnapshot,
  setSearchTagFilter,
  type SearchTagFilterState,
  type EnhancementSearchResultFields,
} from "@/lib/enhancement-sidebar-bridge";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { formatRelativeTime } from "@/lib/i18n/format";
import type { SessionInfo } from "@/lib/types";
import { reconcileSessionSearchResults } from "@/lib/session-search-order";
import { classifyNativeSearchResults } from "@/lib/native-search-classification";
import type { SessionSearchResponse, SessionSearchResult } from "@/lib/session-search";

const SESSION_TAG_FILTER_EVENT = "pi:session-tag-filter-change";

function sameSearchTagFilterState(left: SearchTagFilterState, right: SearchTagFilterState): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Enhancement storage remains the only owner; native components consume its evented snapshot. */
export function useSearchTagFilterState(): SearchTagFilterState {
  const [filterState, setFilterState] = useState<SearchTagFilterState>(() => ({ enabled: false, activeTagId: "all", tags: [], mappings: {} }));
  useEffect(() => {
    const sync = () => {
      const next = getSearchTagFilterState();
      setFilterState((current) => sameSearchTagFilterState(current, next) ? current : next);
    };
    window.addEventListener(SESSION_TAG_FILTER_EVENT, sync);
    sync();
    return () => window.removeEventListener(SESSION_TAG_FILTER_EVENT, sync);
  }, []);
  return filterState;
}

export function SessionSearchTagFilter({ open }: { open: boolean }) {
  const filterState = useSearchTagFilterState();
  if (!filterState.enabled || filterState.tags.length === 0 || (!open && filterState.activeTagId === "all")) return null;

  return <div className="pi-enh-session-tag-filter-bar" role="group" aria-label="按标签筛选会话">
    <button type="button" className={`pi-enh-tag-filter-pill${filterState.activeTagId === "all" ? " is-active" : ""}`}
      data-tag-filter-id="all" aria-pressed={filterState.activeTagId === "all"} onClick={() => setSearchTagFilter("all")}>全部</button>
    {filterState.tags.map((tag) => {
      const active = filterState.activeTagId === tag.id;
      const style = {
        "--pi-tag-accent": tag.color,
        "--filter-pill-bg": tag.bg,
        "--filter-pill-border": tag.border,
        "--filter-pill-color": tag.color,
      } as CSSProperties;
      return <button key={tag.id} type="button" className={`pi-enh-tag-filter-pill${active ? " is-active" : ""}`}
        data-tag-filter-id={tag.id} aria-pressed={active} title={tag.name} style={style}
        onClick={() => setSearchTagFilter(tag.id)}>
        <span className="pi-enh-tag-dot" aria-hidden="true" />
        <span>{tag.name}</span>
      </button>;
    })}
  </div>;
}

function getSearchTagFilterIdentity(filterState: SearchTagFilterState): string {
  const selectedSessionIds = filterState.enabled && filterState.activeTagId !== "all"
    ? Object.entries(filterState.mappings)
      .filter(([, tagIds]) => tagIds.includes(filterState.activeTagId))
      .map(([sessionId]) => sessionId)
      .sort()
    : [];
  return JSON.stringify([filterState.enabled, filterState.activeTagId, selectedSessionIds]);
}

function formatSearchBytes(value: number): string {
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(0)} MiB`;
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KiB`;
  return `${value} B`;
}

function searchMatches(text: string, query: string): RegExpMatchArray[] {
  const words = query.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const pattern = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return Array.from(text.matchAll(new RegExp(pattern, "gi")));
}

function renderSearchMatches(text: string, matches: RegExpMatchArray[], firstIndex: number, focused: number | null): ReactNode {
  if (!matches.length) return text;
  let offset = 0;
  const parts: ReactNode[] = [];
  for (const [index, match] of matches.entries()) {
    const start = match.index ?? 0;
    parts.push(text.slice(offset, start));
    parts.push(<mark key={start} className={`pi-enh-search-highlight${focused === firstIndex + index ? " is-focused-mark" : ""}`}>{match[0]}</mark>);
    offset = start + match[0].length;
  }
  parts.push(text.slice(offset));
  return parts;
}

type SearchResultItem = SessionSearchResult & EnhancementSearchResultFields;

function SearchResultRow({ item, query, selected, collapsed, opening, displayedModified, locale, onSelect }: {
  item: SearchResultItem;
  query: string;
  selected: boolean;
  collapsed: boolean;
  opening: boolean;
  displayedModified: string | null;
  locale: Parameters<typeof formatRelativeTime>[1];
  onSelect: () => void;
}) {
  const { session, before, match, after } = item;
  const title = session.name || session.firstMessage || session.id.slice(0, 12);
  const snippet = `${before ?? ""}${match ?? ""}${after ?? ""}`;
  const titleMatches = searchMatches(title, query);
  const snippetMatches = searchMatches(snippet, query);
  const count = titleMatches.length + snippetMatches.length;
  const [focused, setFocused] = useState<number | null>(null);
  const [hovered, setHovered] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreMessage, setRestoreMessage] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const restoreInFlight = useRef(false);
  const row = useRef<HTMLDivElement>(null);

  useEffect(() => { setFocused(null); }, [query, session.id]);
  useEffect(() => {
    setRestored(false);
    setRestoreMessage(null);
  }, [item.isArchived, session.id]);
  useEffect(() => {
    if (focused === null || focused >= count) return;
    row.current?.querySelectorAll("mark.pi-enh-search-highlight")[focused]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [focused, count]);

  const navigate = (direction: number) => {
    if (count <= 1) return;
    setFocused((previous) => ((previous !== null && previous < count ? previous : 0) + direction + count) % count);
  };

  async function restore() {
    if (restoreInFlight.current || restored) return;
    restoreInFlight.current = true;
    setRestoring(true);
    setRestoreMessage(null);
    try {
      const bridge = (window as Window & { __PI_ENH_RESTORE_SEARCH_RESULT__?: (id: string) => Promise<{ ok?: boolean; error?: string }> }).__PI_ENH_RESTORE_SEARCH_RESULT__;
      if (typeof bridge !== "function") throw new Error("归档服务暂不可用");
      const result = await bridge(session.id);
      if (!result?.ok) {
        setRestoreMessage(result?.error || "还原未确认；本地操作意图已保留");
      } else {
        setRestored(true);
        setRestoreMessage("已确认还原会话");
      }
    } catch {
      setRestoreMessage("还原结果待确认；本地操作意图已保留");
    } finally {
      restoreInFlight.current = false;
      setRestoring(false);
    }
  }

  useEffect(() => {
    if (!hovered || collapsed || count <= 1) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || row.current?.contains(target) || target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      event.stopPropagation();
      navigate(event.key === "ArrowDown" ? 1 : -1);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [hovered, collapsed, count]);

  return <div ref={row} data-pi-native-search-row="true" className={`border-b border-border ${collapsed ? "is-search-collapsed" : ""}`}
    onMouseEnter={() => setHovered(true)} onMouseLeave={() => { setHovered(false); setFocused(null); }}
    onKeyDown={(event) => {
      if (count <= 1 || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
      event.preventDefault();
      event.stopPropagation();
      navigate(event.key === "ArrowDown" ? 1 : -1);
    }}>
    <button type="button" {...getEnhancementSearchResultDataProps(item)} data-pi-native-search-result="true"
      onClick={onSelect} disabled={opening} aria-current={selected ? "true" : undefined}
      className={`${item.isArchived ? "pi-enh-search-archived-item " : ""}block w-full cursor-pointer px-3 py-2 text-left hover:bg-bg-hover focus-visible:outline-2 focus-visible:outline-accent ${selected ? "bg-bg-selected" : ""}`}>
      <span className="flex min-w-0 items-baseline gap-2">
        <span data-pi-native-search-title="true" className="min-w-0 truncate text-xs font-medium text-text">{renderSearchMatches(title, titleMatches, 0, focused)}{item.isArchived && <span className="pi-enh-search-archived-badge">已归档</span>}</span>
        {displayedModified && <span className="shrink-0 whitespace-nowrap text-[10px] text-text-dim">{formatRelativeTime(displayedModified, locale)}</span>}
      </span>
      <span className="mt-1 flex min-w-0 gap-2 text-[10px] text-text-dim">
        <span className="min-w-0 flex-1 truncate" title={session.cwd}>{session.cwd}</span>
      </span>
      <span className="mt-1 block text-xs leading-relaxed wrap-anywhere text-text-muted">
        {snippetMatches.length ? renderSearchMatches(snippet, snippetMatches, titleMatches.length, focused) : <>{before}<mark className="rounded-sm bg-accent/20 text-text">{match}</mark>{after}</>}
      </span>
    </button>
    {(item.isArchived || count > 1) && <div className="pi-native-search-actions">
      {item.isArchived && <button type="button" className="pi-native-search-restore" title="一键还原至活跃会话"
        disabled={restoring || restored} onClick={() => void restore()}>{restoring ? "还原中…" : "还原"}</button>}
      {count > 1 && <span className="pi-enh-search-snippet-nav" title="使用键盘 ↑/↓ 键或点击切换定位匹配片段">
      <button type="button" className="pi-enh-snip-btn" title="上一处 (↑)" aria-label="上一处匹配" onClick={() => navigate(-1)}>▲</button>
      <span className="pi-enh-snip-counter" aria-live="polite">{(focused !== null && focused < count ? focused : 0) + 1}/{count}</span>
      <button type="button" className="pi-enh-snip-btn" title="下一处 (↓)" aria-label="下一处匹配" onClick={() => navigate(1)}>▼</button>
    </span>}</div>}
    {restoreMessage && <div role="status" className="px-3 pb-1 text-xs text-text-muted">{restoreMessage}</div>}
  </div>;
}

export function SessionSearch({ executionEngine = "pi", connectionId, open, query, children, sessions, selectedSessionId, currentProjectKey = null, onSelectSession, onUnavailableSession }: {
  executionEngine?: "pi" | "codex";
  connectionId?: string | null;
  open: boolean;
  query: string;
  children: ReactNode;
  sessions: readonly SessionInfo[];
  selectedSessionId: string | null;
  currentProjectKey?: string | null;
  onSelectSession: (session: SessionInfo, entryId?: string, blockIndex?: number) => void;
  onUnavailableSession?: (sessionId: string) => void;
}) {
  const { t, locale } = useI18n();
  const filterState = useSearchTagFilterState();
  const tagFilterScope = getSearchTagFilterIdentity(filterState);
  const [state, setState] = useState<{ query: string; source?: string; scope?: string; tagFilterScope?: string; response?: SessionSearchResponse; failed?: boolean }>({ query: "" });
  const [selectionMessage, setSelectionMessage] = useState<"unavailable" | "failed" | null>(null);
  const [openingSessionId, setOpeningSessionId] = useState<string | null>(null);
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(() => new Set());
  const [archivedCollapsed, setArchivedCollapsed] = useState(false);
  const [, refreshPreferences] = useState(0);
  const selectionSerial = useRef(0);
  const lookupController = useRef<AbortController | null>(null);
  const catalog = useMemo(() => new Map(sessions.filter((session) => !session.transient && !session.submissionPending)
    .map((session) => [session.id, session])), [sessions]);
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const scope = getSessionSearchCatalogScope(sessions);
  const source = JSON.stringify([executionEngine, connectionId && connectionId !== "legacy" ? connectionId : null]);
  const search = query.trim();
  const response = state.query === search && state.source === source && state.scope === scope && state.tagFilterScope === tagFilterScope ? state.response : undefined;
  const failed = state.query === search && state.source === source && state.scope === scope && state.tagFilterScope === tagFilterScope && state.failed;

  useEffect(() => {
    const update = () => refreshPreferences((value) => value + 1);
    window.addEventListener("pi:session-search-preferences-change", update);
    window.addEventListener("pi-enh:archive-state-changed", update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener("pi:session-search-preferences-change", update);
      window.removeEventListener("pi-enh:archive-state-changed", update);
      window.removeEventListener("storage", update);
    };
  }, []);

  useEffect(() => {
    if (open && search) return;
    setCollapsedProjects(new Set());
    setArchivedCollapsed(false);
  }, [open, search]);

  // Revalidate membership/title changes, without restarting on every agent tick.
  useEffect(() => {
    if (!open || !search) return;
    const controller = new AbortController();
    setState({ query: search, source, scope, tagFilterScope });
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: search, engine: executionEngine });
        if (connectionId && connectionId !== "legacy") params.set("connectionId", connectionId);
        const res = await fetch(`/api/sessions/search?${params}`, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as SessionSearchResponse;
        if (!controller.signal.aborted) setState({ query: search, source, scope, tagFilterScope, response: data });
      } catch {
        if (!controller.signal.aborted) setState({ query: search, source, scope, tagFilterScope, failed: true });
      }
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, search, scope, source, executionEngine, connectionId, tagFilterScope]);

  useEffect(() => {
    setOpeningSessionId(null);
    return () => {
      selectionSerial.current++;
      lookupController.current?.abort();
    };
  }, [open, search, scope, executionEngine, connectionId, tagFilterScope]);

  async function selectResult(session: SessionInfo, entryId?: string, blockIndex?: number) {
    lookupController.current?.abort();
    const controller = new AbortController();
    lookupController.current = controller;
    const serial = ++selectionSerial.current;
    setSelectionMessage(null);
    setOpeningSessionId(session.id);
    try {
      const result = await fetch(`/api/sessions/${encodeURIComponent(session.id)}?lookup=1`, {
        cache: "no-store", signal: controller.signal,
      });
      if (controller.signal.aborted || serial !== selectionSerial.current) return;
      if (result.status === 404) {
        setSelectionMessage("unavailable");
        setState((current) => current.response ? { ...current, response: {
          ...current.response, results: current.response.results.filter((item) => item.session.id !== session.id),
        } } : current);
        onUnavailableSession?.(session.id);
        return;
      }
      if (!result.ok) throw new Error(`HTTP ${result.status}`);
      const identity = await result.json() as { sessionId?: string; exists?: boolean };
      if (controller.signal.aborted || serial !== selectionSerial.current) return;
      if (identity.sessionId !== session.id || identity.exists !== true) throw new Error("Invalid session lookup");
      const current = catalogRef.current.get(session.id);
      // A fresh search result may arrive before the sidebar catalog refreshes.
      // The no-store identity lookup above is the authority before opening it.
      onSelectSession(current ?? session, entryId, blockIndex);
    } catch {
      if (!controller.signal.aborted && serial === selectionSerial.current) setSelectionMessage("failed");
    } finally {
      if (serial === selectionSerial.current) setOpeningSessionId(null);
    }
  }

  const foldingEnabled = isEnhancementPluginEnabled("session-search-project-folding");
  const archiveSnapshot = getSearchArchiveSnapshot();
  const reconciledResults = reconcileSessionSearchResults(response?.results ?? [], catalog, { preferCatalogIfNotOlder: true });
  const filteredResults = filterState.enabled && filterState.activeTagId !== "all"
    ? reconciledResults.filter(({ session }) => filterState.mappings[session.id]?.includes(filterState.activeTagId))
    : reconciledResults;
  const results = classifyNativeSearchResults(filteredResults, {
    engine: executionEngine, currentProjectKey, foldingEnabled, archivedIds: new Set(archiveSnapshot.ids),
    archiveKnown: !archiveSnapshot.enabled || (archiveSnapshot.ready && !archiveSnapshot.blocked),
  });
  const projectCounts = new Map<string, number>();
  let archivedCount = 0;
  let currentCount = 0;
  for (const item of results) {
    if (item.searchGroup === "archived") archivedCount++;
    else if (item.searchGroup === "other" && item.searchProjectKey) {
      projectCounts.set(item.searchProjectKey, (projectCounts.get(item.searchProjectKey) ?? 0) + 1);
    } else currentCount++;
  }
  const firstProjectIds = new Set<string>();
  const isMultiKeywordSearch = search.split(/\s+/).filter(Boolean).length > 1;
  const partialDetails: string[] = [];
  if (response?.truncated) {
    const coverage = response.coverage;
    const limits = coverage?.limits;
    const reasons = new Set(coverage?.reasons ?? []);
    if (typeof coverage?.scannedSessions === "number" && typeof coverage.candidateSessions === "number") {
      partialDetails.push(t("sidebar.sessionSearchPartialProgress", {
        scanned: coverage.scannedSessions,
        candidates: coverage.candidateSessions,
      }));
    }
    if (reasons.has("total_bytes_limit") && typeof limits?.maxTotalBytes === "number") {
      partialDetails.push(t("sidebar.sessionSearchPartialTotalBytes", {
        read: formatSearchBytes(coverage?.bytesRead ?? 0),
        limit: formatSearchBytes(limits.maxTotalBytes),
      }));
    }
    if (reasons.has("file_bytes_limit") && typeof limits?.maxFileBytes === "number") {
      partialDetails.push(t("sidebar.sessionSearchPartialFileBytes", {
        count: coverage?.fileByteLimitHits ?? 0,
        limit: formatSearchBytes(limits.maxFileBytes),
      }));
    }
    if (reasons.has("time_limit") && typeof limits?.timeBudgetMs === "number") {
      partialDetails.push(t("sidebar.sessionSearchPartialTime", { limit: Math.ceil(limits.timeBudgetMs / 1000) }));
    }
    if (reasons.has("file_count_limit") && typeof limits?.maxFiles === "number") {
      partialDetails.push(t("sidebar.sessionSearchPartialFiles", { limit: limits.maxFiles }));
    }
    if (reasons.has("result_count_limit") && typeof limits?.maxResults === "number") {
      partialDetails.push(t("sidebar.sessionSearchPartialResults", { limit: limits.maxResults }));
    }
    if (reasons.has("read_error") && typeof coverage?.readErrors === "number") {
      partialDetails.push(t("sidebar.sessionSearchPartialReadErrors", { count: coverage.readErrors }));
    }
    if (reasons.has("history_or_source_incomplete") || reasons.size === 0) {
      partialDetails.push(t("sidebar.sessionSearchPartialUnknown"));
    }
    if (reasons.has("search_interrupted")) {
      partialDetails.push(t("sidebar.sessionSearchPartialInterrupted"));
    }
  }

  return !open || !search ? children : (
    <div className="pi-enh-search-results-container min-h-20 flex-1 overflow-y-auto" aria-busy={!response && !failed}>
      <div role="status" className="px-3 py-2 text-xs text-text-muted">
        {failed ? t("sidebar.sessionSearchFailed") : !response ? t("sidebar.sessionSearching")
          : results.length === 0 ? t("sidebar.sessionSearchEmpty")
          : t("sidebar.sessionSearchCount", { count: results.length })}
      </div>
      {isMultiKeywordSearch && <div role="note" className="px-3 pb-2 text-xs text-text-muted">{t("sidebar.sessionSearchMultiKeywordHint")}</div>}
      {selectionMessage && <div role="status" className="px-3 pb-2 text-xs text-text-muted">
        {t(selectionMessage === "unavailable" ? "sidebar.sessionSearchUnavailable" : "sidebar.sessionSearchOpenFailed")}
      </div>}
      {response?.truncated && (
        <div role="status" className="space-y-0.5 px-3 pb-2 text-xs text-text-muted">
          <div>{t("sidebar.sessionSearchPartialSummary", { count: results.length })}</div>
          {partialDetails.map((detail, index) => <div key={index}>{detail}</div>)}
        </div>
      )}
      {foldingEnabled && currentCount === 0 && (projectCounts.size > 0 || archivedCount > 0) && (
        <div className="pi-enh-search-empty-current-hint">当前项目无匹配对话，已为您匹配其他项目会话：</div>
      )}
      {foldingEnabled && archivedCount > 0 && (
        <button type="button" className={`pi-enh-search-group-toggle ${archivedCollapsed ? "is-collapsed" : "is-expanded"}`}
          data-toggle-group="archived" aria-expanded={!archivedCollapsed} title="点击展开/收起已归档的匹配会话"
          onClick={() => setArchivedCollapsed((value) => !value)}>
          <span className="pi-enh-search-group-arrow" aria-hidden="true">▶</span>
          <span className="pi-enh-search-group-icon" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 8v13H3V8M1 3h22v5H1zM10 12h4" /></svg></span>
          <span className="pi-enh-search-group-title">已归档会话</span>
          <span className="pi-enh-search-group-count">{archivedCount} 个匹配</span>
        </button>
      )}
      {results.map((item) => {
        const { session, entryId, blockIndex } = item;
        const projectKey = item.searchGroup === "other" ? item.searchProjectKey : undefined;
        const firstProject = Boolean(foldingEnabled && projectKey && !firstProjectIds.has(projectKey));
        if (firstProject && projectKey) firstProjectIds.add(projectKey);
        const collapsed = foldingEnabled && (item.searchGroup === "archived" ? archivedCollapsed : Boolean(projectKey && collapsedProjects.has(projectKey)));
        const displayedModified = item.searchTimestamp === undefined
          ? (Number.isFinite(Date.parse(session.modified)) ? session.modified : null)
          : typeof item.searchTimestamp === "number" && Number.isFinite(item.searchTimestamp)
            ? new Date(item.searchTimestamp).toISOString() : null;
        return (
        <Fragment key={session.id}>
        {firstProject && projectKey && <button type="button"
          className={`pi-enh-search-group-toggle ${collapsedProjects.has(projectKey) ? "is-collapsed" : "is-expanded"}`}
          data-toggle-group="project" data-project-key={projectKey} aria-expanded={!collapsedProjects.has(projectKey)}
          title={`点击展开/收起 ${item.searchProjectTitle || projectKey} 项目的匹配会话`}
          onClick={() => setCollapsedProjects((previous) => {
            const next = new Set(previous);
            if (next.has(projectKey)) next.delete(projectKey); else next.add(projectKey);
            return next;
          })}>
          <span className="pi-enh-search-group-arrow" aria-hidden="true">▶</span>
          <span className="pi-enh-search-group-icon" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg></span>
          <span className="pi-enh-search-group-title" title={item.searchProjectTitle || projectKey}>{item.searchProjectTitle || projectKey}</span>
          <span className="pi-enh-search-group-count">{projectCounts.get(projectKey)} 个匹配</span>
        </button>}
        <SearchResultRow item={item} query={search} selected={session.id === selectedSessionId} collapsed={collapsed}
          opening={openingSessionId === session.id} displayedModified={displayedModified} locale={locale}
          onSelect={() => void selectResult(session, entryId, blockIndex)} />
        </Fragment>
        );
      })}
    </div>
  );
}
