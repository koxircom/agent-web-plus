import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import {
  getSessionItemTopNative as getEnhancementSessionItemTop,
  getSessionSectionLayoutNative as getEnhancementSessionSectionLayout,
  getSessionTagsForRow as getEnhancementSessionTags,
  hasSessionGroupProcessorNative as hasEnhancementSessionGroupProcessor,
  hasSessionLayoutNative as hasEnhancementSessionLayout,
  processSessionGroupsNative as processEnhancementSessionGroups,
  setOrderedBatchSessionIdsGetter,
} from "@/lib/sidebar-decorations-store";
import {
  applyBootstrapSessionPinArchive,
  computeBootstrapSessionLayout,
  type BootstrapPinArchiveState,
} from "@/lib/sidebar-bootstrap";
import { sessionsForProject } from "@/lib/project-groups";
import { useI18n } from "@/hooks/useI18n";
import { listSessionFamilies } from "@/lib/session-family";
import { noteRunStarts, sortAndGroupRecentFamilies, startOfLocalDay, type RecentSection, type SidebarListMode } from "@/lib/session-recent-sort";
import { createWorkingReturnTracker, partitionWorkingShelf, type WorkingShelfWaitingInfo } from "@/lib/t3code-working-shelf";
import { updateUnreadIds } from "@/lib/session-read-actions";
import { selectSessionBatch } from "@/lib/session-row-menu-actions";
import type { SessionInfo } from "@/lib/types";
import type { WorkgroupRecord } from "@/lib/enhancement-state-store.cjs";
import { getWorkgroupRoleTag, groupWorkgroupSidebarFamilies, mergeWorkgroupRoleTag } from "@/lib/workgroup-sidebar";
import {
  EXPLORER_PANE_MIN_HEIGHT,
  getSessionListIndices,
  SESSION_LIST_ITEM_HEIGHT,
  SESSION_PANE_DEFAULT_HEIGHT,
  SESSION_PANE_MAX_HEIGHT,
  SESSION_PANE_MIN_HEIGHT,
  saveUnreadSessionIds,
  type ProjectSelection,
  type SessionRowMenuAnchor,
} from "./SessionSidebarPrimitives";

const workingReturnTracker = createWorkingReturnTracker();

export function useSessionSidebarListLayout(options: {
  allSessions: SessionInfo[];
  recentProjects: Array<{ key: string; root: string }>;
  selectedProject: ProjectSelection | null;
  selectedCwd: string | null;
  isCodexEngine: boolean;
  codexProjectCatalogStatus: "idle" | "loading" | "ready" | "failed";
  selectedSessionId: string | null;
  listMode: SidebarListMode;
  runningSessionIds: Set<string>;
  waitingSessions: Record<string, WorkingShelfWaitingInfo>;
  runStartsRef: MutableRefObject<Map<string, number>>;
  workgroups: Record<string, WorkgroupRecord>;
  collapsedWorkgroups: Set<string>;
  verifiedDecorations: Parameters<typeof getEnhancementSessionTags>[1];
  initialDecorations: Parameters<typeof getEnhancementSessionTags>[1];
  initialPinArchive?: BootstrapPinArchiveState;
  initialRenderTime: Date | undefined;
  decorationRevision: number;
  openMenuSessionId: string | null;
  focusedSessionId: string | null;
  executionEngine: "pi" | "codex" | "acp";
  connectionId?: string | null;
  sessionSearchActive: boolean;
  explorerVisible: boolean;
  explorerOpen: boolean;
  selectedCwdProp?: string | null;
  setAllSessions: Dispatch<SetStateAction<SessionInfo[]>>;
  setUnreadSessionIds: Dispatch<SetStateAction<Set<string>>>;
  sidebarBridgeStateRef: MutableRefObject<{
    allSessions: SessionInfo[];
    unreadSessionIds: Set<string>;
    executionEngine: "pi" | "codex" | "acp";
    unreadHydrated: boolean;
    sessionFamilies: ReturnType<typeof groupWorkgroupSidebarFamilies>;
  }>;
  retainedBatchMenuSessionId: string | null;
  setOpenMenuSessionId: Dispatch<SetStateAction<string | null>>;
  setOpenMenuAnchor: Dispatch<SetStateAction<SessionRowMenuAnchor | null>>;
}) {
  const { t } = useI18n();
  const {
    allSessions,
    recentProjects,
    selectedProject,
    selectedCwd,
    isCodexEngine,
    codexProjectCatalogStatus,
    selectedSessionId,
    listMode,
    runningSessionIds,
    waitingSessions,
    runStartsRef,
    workgroups,
    collapsedWorkgroups,
    verifiedDecorations,
    initialDecorations,
    initialPinArchive,
    initialRenderTime,
    decorationRevision,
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
    retainedBatchMenuSessionId,
    setOpenMenuSessionId,
    setOpenMenuAnchor,
  } = options;

  const listScrollRef = useRef<HTMLDivElement>(null);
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
  sessionPaneHeightRef.current = sessionPaneResizer.width;

  const [listViewportH, setListViewportH] = useState(0);
  const [listScrollTop, setListScrollTop] = useState(0);
  const listScrollRafRef = useRef<number | null>(null);
  const listScrollTopRef = useRef(0);
  const renderedListScrollTopRef = useRef(0);

  const handleListScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    listScrollTopRef.current = e.currentTarget.scrollTop;
    if (listScrollRafRef.current !== null) return;
    listScrollRafRef.current = requestAnimationFrame(() => {
      listScrollRafRef.current = null;
      const top = Math.floor(listScrollTopRef.current / SESSION_LIST_ITEM_HEIGHT) * SESSION_LIST_ITEM_HEIGHT;
      if (renderedListScrollTopRef.current !== top) {
        renderedListScrollTopRef.current = top;
        setListScrollTop(top);
      }
    });
  }, []);

  useLayoutEffect(() => {
    const el = listScrollRef.current;
    if (!el) return;
    const measure = () => setListViewportH(el.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (listScrollRafRef.current !== null) cancelAnimationFrame(listScrollRafRef.current);
    };
  }, [explorerVisible, explorerOpen, selectedCwdProp, selectedCwd]);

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

  const recentCrossProjectSessions = useMemo(() => {
    if (listMode !== "recent") return [];
    const seen = new Set<string>();
    const out: SessionInfo[] = [];
    for (const proj of recentProjects) {
      for (const s of sessionsForProject(allSessions, proj.key, isCodexEngine ? proj.root : null, isCodexEngine ? "codex" : "pi")) {
        if (!seen.has(s.id)) {
          seen.add(s.id);
          out.push(s);
        }
      }
    }
    for (const s of allSessions) {
      if (s.submissionPending && !seen.has(s.id)) {
        seen.add(s.id);
        out.push(s);
      }
    }
    return out;
  }, [listMode, recentProjects, allSessions, isCodexEngine]);

  const recentDateGroups = useMemo(() => {
    if (listMode !== "recent") return [];
    const baseSorted = processEnhancementSessionGroups(listSessionFamilies(recentCrossProjectSessions));
    const sorted = hasEnhancementSessionGroupProcessor()
      ? baseSorted
      : applyBootstrapSessionPinArchive(baseSorted, initialPinArchive);
    const families = groupWorkgroupSidebarFamilies(sorted, workgroups, collapsedWorkgroups).map((family) => {
      const decorate = <T extends { root: typeof family.root }>(row: T) => ({
        ...row,
        root: {
          ...row.root,
          nativeTagRow: mergeWorkgroupRoleTag(
            getEnhancementSessionTags(row.root.id, verifiedDecorations),
            getWorkgroupRoleTag(row.root.id, verifiedDecorations),
          ).length > 0,
        },
      });
      return { ...decorate(family), visibleWorkgroupChildren: family.visibleWorkgroupChildren.map(decorate) };
    });
    noteRunStarts(runStartsRef.current, families, runningSessionIds);
    return sortAndGroupRecentFamilies(families, runStartsRef.current, startOfLocalDay(initialRenderTime instanceof Date ? initialRenderTime.getTime() : Date.now()));
  }, [listMode, recentCrossProjectSessions, workgroups, collapsedWorkgroups, verifiedDecorations, initialPinArchive, decorationRevision, runningSessionIds, initialRenderTime, runStartsRef]);

  const rawSessionFamilies = useMemo(() => {
    const baseSorted = processEnhancementSessionGroups(listSessionFamilies(filteredSessions));
    const sorted = hasEnhancementSessionGroupProcessor()
      ? baseSorted
      : applyBootstrapSessionPinArchive(baseSorted, initialPinArchive);
    return groupWorkgroupSidebarFamilies(sorted, workgroups, collapsedWorkgroups);
  }, [filteredSessions, workgroups, collapsedWorkgroups, initialPinArchive, decorationRevision]);

  const workingShelfVersion = useSyncExternalStore(
    workingReturnTracker.subscribe,
    workingReturnTracker.getSnapshot,
    () => 0,
  );
  const workingShelfEnabled = listMode === "projects";
  const { mainFamilies: sessionFamilies, workingFamilies } = useMemo(() => {
    const observation = workingReturnTracker.observe(
      workingShelfEnabled ? rawSessionFamilies : null,
      runningSessionIds,
      waitingSessions,
    );
    return partitionWorkingShelf({
      families: rawSessionFamilies,
      runningSessionIds,
      waitingSessions,
      workingShelfEnabled,
      isWorking: observation.isWorking,
      returnedAt: observation.returnedAt,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawSessionFamilies, runningSessionIds, waitingSessions, workingShelfEnabled, workingShelfVersion]);

  const orderedBatchSessionIds = useMemo(() => {
    if (listMode === "recent") {
      return recentDateGroups.flatMap((group) =>
        group.families.flatMap((family) => [
          family.root.id,
          ...family.visibleWorkgroupChildren.map((child) => child.root.id),
        ]));
    }
    return [
      ...sessionFamilies.flatMap((family) => [
        family.root.id,
        ...family.visibleWorkgroupChildren.map((child) => child.root.id),
      ]),
      ...workingFamilies.map((family) => family.root.id),
    ];
  }, [listMode, recentDateGroups, sessionFamilies, workingFamilies]);

  const handleBatchSelect = useCallback((sessionId: string, selected: boolean, range: boolean) => {
    selectSessionBatch(sessionId, selected, range, orderedBatchSessionIds, selectedSessionId);
  }, [orderedBatchSessionIds, selectedSessionId]);

  const handleCodexUnreadSync = useCallback((ids: string[], unread: boolean) => {
    const idSet = new Set(ids);
    const next = updateUnreadIds(sidebarBridgeStateRef.current.unreadSessionIds, ids, unread);
    sidebarBridgeStateRef.current.unreadSessionIds = next;
    if (sidebarBridgeStateRef.current.unreadHydrated) {
      saveUnreadSessionIds(next, "codex", { ids, unread });
    }
    setUnreadSessionIds(next);
    setAllSessions((prev) => prev.map((session) => (idSet.has(session.id) ? { ...session, unread } : session)));
  }, [setAllSessions, setUnreadSessionIds, sidebarBridgeStateRef]);

  sidebarBridgeStateRef.current.sessionFamilies = sessionFamilies;

  useEffect(() => setOrderedBatchSessionIdsGetter(() => orderedBatchSessionIds), [orderedBatchSessionIds]);

  useEffect(() => {
    if (!openMenuSessionId) return;
    const visibleFamilies = listMode === "recent"
      ? recentDateGroups.flatMap((group) => group.families)
      : [...sessionFamilies, ...workingFamilies];
    const rowIsVisible = visibleFamilies.some((family) => family.root.id === openMenuSessionId
      || family.visibleWorkgroupChildren.some((child) => child.root.id === openMenuSessionId));
    if (!rowIsVisible && retainedBatchMenuSessionId !== openMenuSessionId) {
      setOpenMenuSessionId(null);
      setOpenMenuAnchor(null);
    }
  }, [listMode, openMenuSessionId, recentDateGroups, retainedBatchMenuSessionId, sessionFamilies, workingFamilies, setOpenMenuSessionId, setOpenMenuAnchor]);

  const enhancedLayout = hasEnhancementSessionLayout();
  const bootstrapLayout = useMemo(() => {
    if (enhancedLayout) return null;
    const rowHeight = (id: string) => SESSION_LIST_ITEM_HEIGHT + (mergeWorkgroupRoleTag(getEnhancementSessionTags(id, initialDecorations), getWorkgroupRoleTag(id, initialDecorations)).length ? 18 : 0);
    return computeBootstrapSessionLayout(sessionFamilies, initialPinArchive, rowHeight);
  }, [enhancedLayout, sessionFamilies, initialPinArchive, initialDecorations, decorationRevision]);

  const sectionLayout = enhancedLayout
    ? getEnhancementSessionSectionLayout(sessionFamilies)
    : bootstrapLayout!.sectionLayout;

  const itemTops = useMemo(() => {
    if (enhancedLayout) return Array.from({ length: sessionFamilies.length + 1 }, (_, index) =>
      getEnhancementSessionItemTop(index, sessionFamilies, SESSION_LIST_ITEM_HEIGHT));
    return bootstrapLayout!.itemTops;
  }, [enhancedLayout, sessionFamilies, bootstrapLayout]);

  const openMenuFamilyIndex = openMenuSessionId
    ? (listMode === "recent" ? recentDateGroups.flatMap((group) => group.families) : sessionFamilies)
        .findIndex((family) => family.root.id === openMenuSessionId
          || family.visibleWorkgroupChildren.some((child) => child.root.id === openMenuSessionId))
    : -1;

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
    const ids = sessionFamilies.map((family) => family.root.id);
    const remember = () => {
      listAnchor.current = {
        el, scope: anchorScope, ids, tops: itemTops,
        top: el.scrollTop, applied: el.scrollTop, pending: false,
      };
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
          const row = surviving.find((row) => row.oldIndex >= first) ?? surviving[surviving.length - 1];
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
      old.applied = el.scrollTop;
      old.pending = true;
    } else remember();
    const onScroll = () => {
      if (el.scrollTop !== listAnchor.current?.applied) remember();
    };
    el.addEventListener("scroll", onScroll);
    return () => el.removeEventListener("scroll", onScroll);
  }, [anchorScope, sessionFamilies, itemTops, sessionSearchActive]);

  return {
    listScrollRef,
    sessionPaneRef,
    explorerSectionRef,
    sessionPaneResizer,
    handleListScroll,
    filteredSessions,
    recentDateGroups,
    sessionFamilies,
    workingFamilies,
    sectionLayout,
    itemTops,
    virtualIndices,
    orderedBatchSessionIds,
    handleBatchSelect,
    handleCodexUnreadSync,
  };
}
