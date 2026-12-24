import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { clearOptimisticRead, hasViewedPiTerminalEntry, recordUnreadCompletions, type OptimisticReadGuardMap } from "@/lib/session-read-actions";
import { saveUnreadSessionIds } from "./SessionSidebarPrimitives";
import { registerSessionPreloadBridge, updateSessionPreloadCatalog } from "@/lib/session-preload";
import type { SessionInfo } from "@/lib/types";
import type { SidebarBridgeMutableState } from "./useSessionSidebarPinAndRead";

export function useSessionSidebarCatalogEffects(options: {
  allSessions: SessionInfo[];
  serverSessions: SessionInfo[];
  runningSessionIds: Set<string>;
  unreadSessionIds: Set<string>;
  selectedSessionId: string | null;
  executionEngine: "pi" | "codex" | "acp";
  connectionId?: string | null;
  runningStatusHealthy: boolean;
  explorerRefreshKey?: number;
  previousExplorerRefreshKeyRef: MutableRefObject<number | undefined>;
  previousRunningSessionIdsRef: MutableRefObject<Set<string>>;
  previousSuppressedCompletionSessionIdsRef: MutableRefObject<Set<string>>;
  currentSuppressedCompletionSessionIdsRef: MutableRefObject<Set<string>>;
  completedReceiptIdsRef: MutableRefObject<Map<string, string | undefined>>;
  sessionListLoadingRef: MutableRefObject<boolean>;
  sidebarBridgeStateRef: MutableRefObject<SidebarBridgeMutableState>;
  optimisticReadGuardRef?: MutableRefObject<OptimisticReadGuardMap>;
  setUnreadSessionIds: Dispatch<SetStateAction<Set<string>>>;
  setExplorerKey: Dispatch<SetStateAction<number>>;
  initialHomeDir?: string;
  setHomeDir: Dispatch<SetStateAction<string>>;
  loadSessions: (showLoading?: boolean, force?: boolean, summary?: boolean) => Promise<void>;
  onRunningSessionIdsChange?: (ids: Set<string>) => void;
  onSessionsChange?: (sessions: SessionInfo[]) => void;
  onBackgroundTaskDone?: () => void;
}) {
  const {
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
    initialHomeDir,
    setHomeDir,
    loadSessions,
    onRunningSessionIdsChange,
    onSessionsChange,
    onBackgroundTaskDone,
  } = options;

  useEffect(() => registerSessionPreloadBridge(), []);
  useEffect(() => {
    updateSessionPreloadCatalog(allSessions.filter((session) => !session.submissionPending), runningSessionIds, unreadSessionIds, selectedSessionId ?? null);
  }, [allSessions, runningSessionIds, unreadSessionIds, selectedSessionId]);

  useEffect(() => {
    onRunningSessionIdsChange?.(runningSessionIds);
  }, [onRunningSessionIdsChange, runningSessionIds]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent("pi-web-session-catalog", { detail: { sessions: allSessions.filter((session) => !session.submissionPending) } }));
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
        .filter((session) => session.relation?.kind === "subagent" || session.relation?.kind === "swarm_worker")
        .map((session) => session.id),
    );
    const completedWithNotifications = completedInBackground.filter(
      (id) => completedReceiptIdsRef.current.has(id) && !previousSuppressedCompletionSessionIdsRef.current.has(id) && !knownSubagentIds.has(id),
    );
    const newlyRunning = [...runningSessionIds].filter((id) => !previous.has(id));
    if (runningSessionIds.size > 0 && optimisticReadGuardRef?.current) {
      clearOptimisticRead(optimisticReadGuardRef.current, [...runningSessionIds]);
    }

    if (completedWithNotifications.length > 0) {
      const unreadCompletions = executionEngine !== "codex" ? completedWithNotifications.filter((id) =>
        !hasViewedPiTerminalEntry(id, completedReceiptIdsRef.current.get(id))) : completedWithNotifications;
      recordUnreadCompletions(unreadCompletions);
      if (unreadCompletions.length > 0) {
        if (optimisticReadGuardRef?.current) {
          clearOptimisticRead(optimisticReadGuardRef.current, unreadCompletions);
        }
        setUnreadSessionIds((prev) => {
          const next = new Set(prev);
          unreadCompletions.forEach((id) => next.add(id));
          sidebarBridgeStateRef.current.unreadSessionIds = next;
          saveUnreadSessionIds(next, executionEngine, { ids: unreadCompletions, unread: true });
          return next;
        });
      }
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
  }, [
    runningStatusHealthy,
    runningSessionIds,
    selectedSessionId,
    allSessions,
    loadSessions,
    onBackgroundTaskDone,
    executionEngine,
    completedReceiptIdsRef,
    currentSuppressedCompletionSessionIdsRef,
    previousRunningSessionIdsRef,
    previousSuppressedCompletionSessionIdsRef,
    sessionListLoadingRef,
    setUnreadSessionIds,
    sidebarBridgeStateRef,
    optimisticReadGuardRef,
  ]);

  useEffect(() => {
    const previousKey = previousExplorerRefreshKeyRef.current;
    previousExplorerRefreshKeyRef.current = explorerRefreshKey;
    if (previousKey !== undefined && explorerRefreshKey !== undefined && previousKey !== explorerRefreshKey) {
      setExplorerKey((k) => k + 1);
    }
  }, [explorerRefreshKey, previousExplorerRefreshKeyRef, setExplorerKey]);

  useEffect(() => {
    if (executionEngine === "pi" && (!connectionId || connectionId === "legacy") && initialHomeDir) {
      return;
    }
    fetch(`/api/home?engine=${executionEngine}${connectionId && connectionId !== "legacy" ? `&connectionId=${encodeURIComponent(connectionId)}` : ""}`)
      .then((r) => r.json())
      .then((d: { home?: string }) => {
        if (d.home) setHomeDir(d.home);
      })
      .catch(() => {});
  }, [executionEngine, connectionId, initialHomeDir, setHomeDir]);
}
