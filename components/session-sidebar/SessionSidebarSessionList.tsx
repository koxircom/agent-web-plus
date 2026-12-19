import dynamic from "next/dynamic";
import { useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction, type UIEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { RecentSection, SidebarListMode } from "@/lib/session-recent-sort";
import { saveRecentCollapsed } from "@/lib/session-recent-sort";
import {
  deriveWorkingShelfRows,
  loadWorkingShelfExpanded,
  saveWorkingShelfExpanded,
} from "@/lib/t3code-working-shelf";
import type { SessionInfo } from "@/lib/types";
import type { groupWorkgroupSidebarFamilies } from "@/lib/workgroup-sidebar";
import { EXPLORER_PANE_MIN_HEIGHT, SESSION_PANE_MIN_HEIGHT, type ProjectSelection } from "./SessionSidebarPrimitives";

const SessionSearch = dynamic(
  () => import("../SessionSearch").then((mod) => mod.SessionSearch),
  { ssr: false },
);
const CodexReconcileAction = dynamic(
  () => import("@/components/CodexReconcileAction").then((mod) => mod.CodexReconcileAction),
  { ssr: false },
);
const CodexRestoreAction = dynamic(
  () => import("@/components/CodexRestoreAction").then((mod) => mod.CodexRestoreAction),
  { ssr: false },
);

type Family = ReturnType<typeof groupWorkgroupSidebarFamilies>[number];

export interface SessionItemRenderParams {
  key: string;
  session: SessionInfo;
  depth?: number;
  showProjectName?: boolean;
  isSelected: boolean;
  isRunning: boolean;
  waitingInfo?: { status: "waiting" | "handoff"; ownerNode: string; ownerTitle: string; addon: string };
  isUnread: boolean;
  hasChildren?: boolean;
  collapsed?: boolean;
  onClick: () => void;
  onPrefetch: (immediate: boolean) => void;
  onToggleCollapse?: () => void;
}

export interface SessionSidebarSessionListProps {
  sessionPaneRef: RefObject<HTMLDivElement | null>;
  listScrollRef: RefObject<HTMLDivElement | null>;
  explorerVisible: boolean;
  explorerOpen: boolean;
  selectedCwdProp?: string | null;
  selectedCwd: string | null;
  error: string | null;
  allSessions: SessionInfo[];
  initialRestoreError: string | null;
  initialSessionId?: string | null;
  executionEngine: "pi" | "codex" | "acp";
  connectionId?: string | null;
  selectedProject: ProjectSelection | null;
  pinActionError: string | null;
  setPinActionError: Dispatch<SetStateAction<string | null>>;
  handleListScroll: (e: UIEvent<HTMLDivElement>) => void;
  loading: boolean;
  listMode: SidebarListMode;
  recentDateGroups: Array<{ section: RecentSection; families: Family[] }>;
  sessionFamilies: Family[];
  workingFamilies: Family[];
  recentCollapsed: Set<RecentSection>;
  setRecentCollapsed: Dispatch<SetStateAction<Set<RecentSection>>>;
  collapsedWorkgroups: Set<string>;
  setCollapsedWorkgroups: Dispatch<SetStateAction<Set<string>>>;
  selectedSessionId: string | null;
  runningSessionIds: Set<string>;
  waitingSessions: Record<string, { status: "waiting" | "handoff"; ownerNode: string; ownerTitle: string; addon: string }>;
  unreadSessionIds: Set<string>;
  itemTops: number[];
  sectionLayout: { pinnedCount: number; pinnedHeaderHeight: number; recentsTop: number | null; recentsHeaderHeight: number };
  virtualIndices: number[];
  sessionSearchOpen: boolean;
  sessionSearchQuery: string;
  setFocusedSessionId: Dispatch<SetStateAction<string | null>>;
  handleSelectSessionFromList: (s: SessionInfo, entryId?: string, blockIndex?: number) => void;
  handlePrefetchSession: (session: SessionInfo, immediate: boolean) => void;
  handleUnavailableSearchSession: (sessionId: string) => void;
  renderSessionItem: (params: SessionItemRenderParams) => ReactNode;
  sessionPaneResizerIsResizing: boolean;
  sessionPaneSeparatorProps: Record<string, unknown>;
}

export function SessionSidebarSessionList(props: SessionSidebarSessionListProps) {
  const { t } = useI18n();
  const {
    sessionPaneRef,
    listScrollRef,
    explorerVisible,
    explorerOpen,
    selectedCwdProp,
    selectedCwd,
    error,
    allSessions,
    initialRestoreError,
    initialSessionId,
    executionEngine,
    connectionId,
    selectedProject,
    pinActionError,
    setPinActionError,
    handleListScroll,
    loading,
    listMode,
    recentDateGroups,
    sessionFamilies,
    workingFamilies,
    recentCollapsed,
    setRecentCollapsed,
    collapsedWorkgroups,
    setCollapsedWorkgroups,
    selectedSessionId,
    runningSessionIds,
    waitingSessions,
    unreadSessionIds,
    itemTops,
    sectionLayout,
    virtualIndices,
    sessionSearchOpen,
    sessionSearchQuery,
    setFocusedSessionId,
    handleSelectSessionFromList,
    handlePrefetchSession,
    handleUnavailableSearchSession,
    renderSessionItem,
    sessionPaneResizerIsResizing,
    sessionPaneSeparatorProps,
  } = props;

  const [workingShelfExpanded, setWorkingShelfExpanded] = useState<boolean>(() =>
    loadWorkingShelfExpanded(),
  );
  const toggleWorkingShelf = () => {
    setWorkingShelfExpanded((prev) => {
      const next = !prev;
      saveWorkingShelfExpanded(next);
      return next;
    });
  };
  const visibleWorkingFamilies = listMode === "projects"
    ? deriveWorkingShelfRows({
        workingFamilies,
        workingShelfExpanded,
        selectedSessionId,
      })
    : [];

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
        display: "flex",
        flexDirection: "column",
      }}
    >
      {loading && (
        <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: 12 }}>
          {t("sidebar.loading")}
        </div>
      )}
      {!loading && !error && (listMode === "recent" ? recentDateGroups.length === 0 : sessionFamilies.length === 0 && workingFamilies.length === 0) && (
        <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: 12 }}>
          {t("sidebar.noSessions")}
        </div>
      )}
      {listMode === "recent" && recentDateGroups.length > 0 && (
        <div data-pi-recent-list-root="true">
          {recentDateGroups.map(({ section, families }) => {
            const isCollapsed = recentCollapsed.has(section);
            const labelKey = section === "today" ? "sidebar.recentToday"
              : section === "yesterday" ? "sidebar.recentYesterday"
              : section === "week" ? "sidebar.recentWeek"
              : "sidebar.recentEarlier";
            return (
              <div key={section} data-pi-recent-section={section}>
                <button
                  type="button"
                  onClick={() => {
                    setRecentCollapsed((prev) => {
                      const next = new Set(prev);
                      if (next.has(section)) next.delete(section);
                      else next.add(section);
                      saveRecentCollapsed([...next]);
                      return next;
                    });
                  }}
                  aria-expanded={!isCollapsed}
                  className="flex w-full items-center justify-between border-0 bg-transparent px-3.5 py-1.5 text-left text-[11px] font-semibold uppercase tracking-wide text-text-muted hover:text-text cursor-pointer"
                >
                  <span>{t(labelKey)} ({families.length})</span>
                  <span>{isCollapsed ? "▸" : "▾"}</span>
                </button>
                {!isCollapsed && families.map((family) => {
                  const familySessions = [family.root, ...family.subagents];
                  const collapsed = collapsedWorkgroups.has(family.root.id);
                  const hiddenMembers = collapsed ? family.allWorkgroupChildren.flatMap((c) => [c.root, ...c.subagents]) : [];
                  const displaySession = family.latestModified === family.root.modified
                    ? family.root
                    : { ...family.root, modified: family.latestModified };
                  return (
                    <div key={family.root.id} onFocus={() => setFocusedSessionId(family.root.id)} onBlur={() => setFocusedSessionId(null)}>
                      {renderSessionItem({
                        key: family.root.id,
                        session: displaySession,
                        showProjectName: true,
                        isSelected: [...familySessions, ...hiddenMembers].some((s) => s.id === selectedSessionId),
                        isRunning: [...familySessions, ...hiddenMembers].some((s) => runningSessionIds.has(s.id)),
                        waitingInfo: waitingSessions[displaySession.id] || [...familySessions, ...hiddenMembers].map((s) => waitingSessions[s.id]).find(Boolean),
                        isUnread: [...familySessions, ...hiddenMembers].some((s) => unreadSessionIds.has(s.id)),
                        onClick: () => handleSelectSessionFromList(family.root),
                        onPrefetch: (immediate) => handlePrefetchSession(family.root, immediate),
                        hasChildren: family.hasWorkgroupChildren,
                        collapsed,
                        onToggleCollapse: () => setCollapsedWorkgroups((previous) => {
                          const next = new Set(previous);
                          if (next.has(family.root.id)) next.delete(family.root.id); else next.add(family.root.id);
                          return next;
                        }),
                      })}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
      {listMode === "projects" && sessionFamilies.length > 0 && (
        <div
          data-pi-native-session-list-root="true"
          style={{
            position: "relative",
            height: itemTops[itemTops.length - 1],
            flex: "0 0 auto",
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
            const hiddenMembers = collapsed ? family.allWorkgroupChildren.flatMap((child) => [child.root, ...child.subagents]) : [];
            const displaySession = family.latestModified === family.root.modified
              ? family.root
              : { ...family.root, modified: family.latestModified };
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
                {renderSessionItem({
                  key: family.root.id,
                  session: displaySession,
                  isSelected: [...familySessions, ...hiddenMembers].some((session) => session.id === selectedSessionId),
                  isRunning: [...familySessions, ...hiddenMembers].some((session) => runningSessionIds.has(session.id)),
                  waitingInfo: waitingSessions[displaySession.id] || [...familySessions, ...hiddenMembers].map((s) => waitingSessions[s.id]).find(Boolean),
                  isUnread: [...familySessions, ...hiddenMembers].some((session) => unreadSessionIds.has(session.id)),
                  onClick: () => handleSelectSessionFromList(family.root),
                  onPrefetch: (immediate) => handlePrefetchSession(family.root, immediate),
                  hasChildren: family.hasWorkgroupChildren,
                  collapsed,
                  onToggleCollapse: () => setCollapsedWorkgroups((previous) => {
                    const next = new Set(previous);
                    if (next.has(family.root.id)) next.delete(family.root.id); else next.add(family.root.id);
                    return next;
                  }),
                })}
                {family.visibleWorkgroupChildren.length > 0 && (
                  <div data-pi-workgroup-children={family.root.id}>
                    {family.visibleWorkgroupChildren.map((child) => {
                      const childSessions = [child.root, ...child.subagents];
                      const childDisplay = child.latestModified === child.root.modified ? child.root : { ...child.root, modified: child.latestModified };
                      return renderSessionItem({
                        key: child.root.id,
                        session: childDisplay,
                        depth: 1,
                        isSelected: childSessions.some((session) => session.id === selectedSessionId),
                        isRunning: childSessions.some((session) => runningSessionIds.has(session.id)),
                        waitingInfo: waitingSessions[childDisplay.id] || childSessions.map((session) => waitingSessions[session.id]).find(Boolean),
                        isUnread: childSessions.some((session) => unreadSessionIds.has(session.id)),
                        onClick: () => handleSelectSessionFromList(child.root),
                        onPrefetch: (immediate) => handlePrefetchSession(child.root, immediate),
                      });
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {listMode === "projects" && workingFamilies.length > 0 && (
        <section
          data-testid="sidebar-working-header"
          data-awp-working-shelf="true"
          data-expanded={workingShelfExpanded ? "true" : "false"}
          aria-label="Working"
          className="awp-working-shelf"
          style={{ marginTop: "auto", flex: "0 0 auto" }}
        >
          <button
            type="button"
            data-testid="sidebar-working-shelf-toggle"
            aria-expanded={workingShelfExpanded}
            onClick={toggleWorkingShelf}
            className="awp-working-shelf-toggle"
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="awp-working-shelf-chevron"
              style={{
                transform: workingShelfExpanded ? "rotate(90deg)" : "rotate(0deg)",
              }}
            >
              <path d="M6 3.5L10.5 8L6 12.5" />
            </svg>
            <span className="awp-working-shelf-dot" aria-hidden="true" />
            <span className="awp-working-shelf-label">Working</span>
            <span className="awp-working-shelf-count">{workingFamilies.length}</span>
          </button>
          {visibleWorkingFamilies.length > 0 && (
            <div className="awp-working-shelf-rows" data-testid="sidebar-working-shelf-rows">
              {visibleWorkingFamilies.map((family) => {
                const familySessions = [family.root, ...family.subagents];
                const displaySession = family.latestModified === family.root.modified
                  ? family.root
                  : { ...family.root, modified: family.latestModified };
                return (
                  <div
                    key={family.root.id}
                    onFocus={() => setFocusedSessionId(family.root.id)}
                    onBlur={() => setFocusedSessionId(null)}
                  >
                    {renderSessionItem({
                      key: family.root.id,
                      session: displaySession,
                      isSelected: familySessions.some((session) => session.id === selectedSessionId),
                      isRunning: familySessions.some((session) => runningSessionIds.has(session.id)),
                      waitingInfo: waitingSessions[displaySession.id] || familySessions.map((s) => waitingSessions[s.id]).find(Boolean),
                      isUnread: familySessions.some((session) => unreadSessionIds.has(session.id)),
                      onClick: () => handleSelectSessionFromList(family.root),
                      onPrefetch: (immediate) => handlePrefetchSession(family.root, immediate),
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );

  return (
    <>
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
        {error && (
          <div role="status" data-pi-catalog-stale="true" title={error} style={{ padding: "12px 14px", color: "#f87171", fontSize: 12 }}>
            {t(allSessions.length ? "sidebar.catalogStale" : "sidebar.catalogReadFailed")}
          </div>
        )}
        {initialRestoreError && (
          <div role="alert" data-pi-session-restore-error="true" style={{ padding: "12px 14px", color: "#f87171", fontSize: 12, overflowWrap: "anywhere" }}>
            {initialRestoreError}
            {initialSessionId && executionEngine === "codex" && (
              <>
                <CodexReconcileAction key={initialSessionId} id={initialSessionId} />
                <CodexRestoreAction key={"restore:" + initialSessionId} id={initialSessionId} />
              </>
            )}
          </div>
        )}
        {pinActionError && (
          <div role="alert" data-pi-native-pin-error="true" style={{ padding: "8px 14px", color: "#f87171", fontSize: 12, display: "flex", gap: 8, alignItems: "start" }}>
            <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{pinActionError}</span>
            <button type="button" aria-label="关闭置顶提示" onClick={() => setPinActionError(null)} style={{ border: 0, background: "transparent", color: "inherit", cursor: "pointer", flexShrink: 0 }}>×</button>
          </div>
        )}
        {sessionSearchOpen && sessionSearchQuery.trim() ? (
          <SessionSearch
            executionEngine={executionEngine}
            connectionId={connectionId}
            currentProjectKey={selectedProject?.key ?? null}
            open={sessionSearchOpen}
            query={sessionSearchQuery}
            sessions={allSessions}
            selectedSessionId={selectedSessionId}
            onSelectSession={handleSelectSessionFromList}
            onUnavailableSession={handleUnavailableSearchSession}
          >
            {sessionListContent}
          </SessionSearch>
        ) : sessionListContent}
      </div>

      {explorerVisible && explorerOpen && (selectedCwdProp || selectedCwd) && (
        <div
          className={`sidebar-section-resize-handle${sessionPaneResizerIsResizing ? " is-resizing" : ""}`}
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
          {...sessionPaneSeparatorProps}
        />
      )}
    </>
  );
}
