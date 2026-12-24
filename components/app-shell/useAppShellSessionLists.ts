import type { TopPanelKind } from "./topbar-popover-geometry";
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { waitForPromptSubmissionRestore, getPendingPromptSubmissions, subscribePendingPromptSubmissions } from "@/lib/prompt-submissions";
import {
  claimExtensionAttentionNotification,
  shouldShowBrowserNotification,
  showBrowserNotification,
} from "@/lib/browser-notifications";
import { setupPushSubscription } from "@/lib/push-client";
import { getSessionFamily } from "@/lib/session-family";
import { classifySessionEngine } from "@/lib/execution-engine-capabilities";
import type { BlockingExtensionUiRequest, SessionInfo } from "@/lib/types";
import type { SessionStatsInfo } from "@/lib/pi-types";
import { isUsableSessionPreview, mergeCatalogRow } from "../session-catalog-helpers";
import { codexProjectCatalogMatchesConnection, type CodexProject } from "@/lib/project-groups";
import { codexSessionConnectionId, type AutoNameStatus, type CodexProjectCatalogState } from "./app-shell-helpers";

export function useAppShellSessionLists(params: {
  locale: string;
  selectedSession: SessionInfo | null;
  setSelectedSession: React.Dispatch<React.SetStateAction<SessionInfo | null>>;
  setInitialSessionRestored: React.Dispatch<React.SetStateAction<boolean>>;
  selectSessionRef: React.MutableRefObject<(session: SessionInfo, isRestore?: boolean, entryId?: string, blockIndex?: number) => void>;
  setRefreshKey: React.Dispatch<React.SetStateAction<number>>;
  setActiveTopPanel: React.Dispatch<React.SetStateAction<TopPanelKind | null>>;
  setSessionStats: React.Dispatch<React.SetStateAction<SessionStatsInfo | null>>;
  autoNameStatus: AutoNameStatus;
  setAutoNameStatus: React.Dispatch<React.SetStateAction<AutoNameStatus>>;
  autoNameTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  activeSessionIdRef: React.MutableRefObject<string | null>;
  translate: (key: string) => string;
}) {
  const {
    locale,
    selectedSession,
    setSelectedSession,
    setInitialSessionRestored,
    selectSessionRef,
    setRefreshKey,
    setActiveTopPanel,
    setSessionStats,
    autoNameStatus,
    setAutoNameStatus,
    autoNameTimerRef,
    activeSessionIdRef,
    translate,
  } = params;

  const notifiedAttentionRequestIdsRef = useRef(new Set<string>());
  const [sessionCatalog, setSessionCatalog] = useState<SessionInfo[]>([]);
  const sessionCatalogRef = useRef<SessionInfo[]>(sessionCatalog);
  sessionCatalogRef.current = sessionCatalog;
  const deletedSessionIdsRef = useRef<Set<string>>(new Set());
  const [localSessionSubmissions, setLocalSessionSubmissions] = useState<Record<string, SessionInfo>>({});
  const localSessions = useMemo(() => [...new Map(Object.values(localSessionSubmissions).map(row => [row.id, row])).values()], [localSessionSubmissions]);
  const handleSessionSubmissionChange = useCallback((key: string, session: SessionInfo | null) => {
    if (session?.id) deletedSessionIdsRef.current.delete(session.id);
    setLocalSessionSubmissions((current) => {
      if (!session && !current[key]) return current;
      const next = { ...current };
      if (session) next[key] = session;
      else delete next[key];
      return next;
    });
  }, []);
  const clearLocalSessionSubmissionsForSession = useCallback((sessionId: string) => {
    if (sessionId) deletedSessionIdsRef.current.add(sessionId);
    setLocalSessionSubmissions((current) => {
      const entries = Object.entries(current).filter(
        ([key, local]) => key !== `retained:${sessionId}` && local.id !== sessionId,
      );
      return entries.length === Object.keys(current).length ? current : Object.fromEntries(entries);
    });
  }, []);
  const handleSessionsChange = useCallback((sessions: SessionInfo[]) => {
    setSessionCatalog(sessions);
    sessionCatalogRef.current = sessions;
    for (const session of sessions) {
      if (!session.transient && (session.messageCount > 0 || isUsableSessionPreview(session.firstMessage))) {
        deletedSessionIdsRef.current.delete(session.id);
      }
    }
    setLocalSessionSubmissions((current) => {
      const remaining = Object.entries(current).filter(([key, local]) => {
        const serverMatch = sessions.find((session) => session.id === local.id && !session.transient);
        if (!serverMatch) return true;
        const hasServerHistory = serverMatch.messageCount > 0 || isUsableSessionPreview(serverMatch.firstMessage);
        if (key.startsWith("retained:") && hasServerHistory) return false;
        return Boolean(local.submissionPending) && !hasServerHistory;
      });
      return remaining.length === Object.keys(current).length ? current : Object.fromEntries(remaining);
    });
    // The sidebar hydrates metadata after the selected session has already
    // mounted. Merge that update into the active session without changing the
    // ChatWindow key or restarting its history load.
    setSelectedSession((current) => {
      if (!current) return current;
      const refreshed = sessions.find((session) => session.id === current.id);
      return refreshed ? mergeCatalogRow(current, refreshed) : current;
    });
  }, [setSelectedSession]);
  const sessionsWithSelection = useMemo(() => {
    if (!selectedSession) return sessionCatalog;
    return [
      ...sessionCatalog.filter((session) => session.id !== selectedSession.id),
      selectedSession,
    ];
  }, [selectedSession, sessionCatalog]);
  const activeSessionFamily = useMemo(
    () => getSessionFamily(sessionsWithSelection, selectedSession?.id),
    [selectedSession?.id, sessionsWithSelection],
  );
  const hasSubagentSessions = Boolean(activeSessionFamily?.subagents.length);
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set());
  const handleRunningSessionIdsChange = useCallback((ids: Set<string>) => {
    setRunningSessionIds((previous) => {
      if (previous.size === ids.size && [...ids].every((id) => previous.has(id))) return previous;
      return ids;
    });
  }, []);
  const [searchTarget, setSearchTarget] = useState<{ sessionId: string; entryId: string; blockIndex?: number } | null>(null);
  const handleSearchTargetHandled = useCallback((target: { sessionId: string; entryId: string }) => {
    setSearchTarget((current) => current === target ? null : current);
  }, []);

  useEffect(() => {
    let disposed=false;
    const restore=()=>{
      if(disposed)return;
      const catalog = sessionCatalogRef.current;
      const rows=getPendingPromptSubmissions().filter((row) => {
        if (!Number.isFinite(new Date(row.createdAt).getTime())) return false;
        const sessionEngine = classifySessionEngine(row.sessionId);
        if (!row.sessionRecovery || row.sessionRecovery.executionEngine !== sessionEngine) return false;
        if (row.terminalObserved === true || (row.status as string) === "committed") return false;
        if (deletedSessionIdsRef.current.has(row.sessionId)) return false;
        const serverMatch = catalog.find((session) => session.id === row.sessionId && !session.transient);
        if (serverMatch && (serverMatch.messageCount > 0 || isUsableSessionPreview(serverMatch.firstMessage))) return false;
        return true;
      });
      const local:Record<string,SessionInfo>={};
      for (const row of rows) {
        const meta = row.sessionRecovery!;
        const previewTitle = row.message.replace(/\s+/g, " ").trim().slice(0, 160);
        local["retained:" + row.sessionId] = {
          id: row.sessionId,
          path: "",
          cwd: meta.cwd,
          name: previewTitle ? undefined : "新会话",
          created: new Date(row.createdAt).toISOString(),
          modified: new Date(row.createdAt).toISOString(),
          messageCount: 0,
          firstMessage: previewTitle,
          transient: true,
          submissionPending: true,
        };
      }
      setLocalSessionSubmissions(current=>({...Object.fromEntries(Object.entries(current).filter(([key])=>!key.startsWith("retained:"))),...local}));
      const requested=new URLSearchParams(window.location.search).get("session");
      const recovered=requested?local["retained:"+requested]:null;
      if(recovered){setSelectedSession(current=>current??recovered);setInitialSessionRestored(true);}
    };
    const unsubscribe=subscribePendingPromptSubmissions(restore);
    void waitForPromptSubmissionRestore().then(restore);
    return()=>{disposed=true;unsubscribe();};
  }, []);

  const deliverSessionNotification = useCallback(({
    targetSession,
    title,
    body,
    tag,
  }: {
    targetSession: SessionInfo | null;
    title: string;
    body: string;
    tag?: string;
  }) => {
    if (!("Notification" in window)) return;

    const fire = () => {
      const sessionUrl = targetSession ? `/?session=${encodeURIComponent(targetSession.id)}` : "/";
      void showBrowserNotification({
        title,
        body,
        sessionUrl,
        tag,
        onClick: () => {
          window.focus();
          if (targetSession) selectSessionRef.current(targetSession);
        },
      });
    };

    if (Notification.permission === "granted") {
      fire();
      void setupPushSubscription(locale);
    } else if (Notification.permission === "default") {
      void Notification.requestPermission().then((p) => {
        if (p === "granted") {
          fire();
          void setupPushSubscription(locale);
        }
      });
    }
  }, [selectSessionRef, locale]);

  const handleAttentionNeeded = useCallback((request: BlockingExtensionUiRequest) => {
    if (selectedSession?.relation?.kind === "subagent") return;
    if (!shouldShowBrowserNotification()) return;
    if (!claimExtensionAttentionNotification(request, notifiedAttentionRequestIdsRef.current)) return;

    deliverSessionNotification({
      targetSession: selectedSession,
      title: translate("i18n.attentionNeeded"),
      body: request.method === "custom"
        ? translate("i18n.extensionInputNeeded")
        : request.title,
      tag: `pi-extension-ui:${request.id}`,
    });
  }, [deliverSessionNotification, selectedSession, translate]);

  const handleAutoName = useCallback(async () => {
    const sessionId = selectedSession?.id;
    if (!sessionId || autoNameStatus.kind === "naming") return;
    if (autoNameTimerRef.current) clearTimeout(autoNameTimerRef.current);
    setActiveTopPanel(null);
    setAutoNameStatus({ kind: "naming" });

    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/auto-name`, {
        method: "POST",
      });
      const body = (await response.json().catch(() => ({}))) as { title?: string; error?: string };
      if (!response.ok || !body.title) {
        throw new Error(body.error || `HTTP ${response.status}`);
      }

      const title = body.title.trim();
      setRefreshKey((key) => key + 1);
      if (activeSessionIdRef.current !== sessionId) return;
      setSelectedSession((current) => current?.id === sessionId ? { ...current, name: title } : current);
      setSessionStats((current) => current?.sessionId === sessionId ? { ...current, sessionName: title } : current);
      setAutoNameStatus({ kind: "success" });
      autoNameTimerRef.current = setTimeout(() => setAutoNameStatus({ kind: "idle" }), 1800);
    } catch (error) {
      if (activeSessionIdRef.current !== sessionId) return;
      const message = error instanceof Error ? error.message : String(error);
      setAutoNameStatus({ kind: "error", message });
      autoNameTimerRef.current = setTimeout(() => setAutoNameStatus({ kind: "idle" }), 5000);
    }
  }, [autoNameStatus.kind, selectedSession?.id]);

  useEffect(() => {
    if (autoNameTimerRef.current) clearTimeout(autoNameTimerRef.current);
    setAutoNameStatus({ kind: "idle" });
  }, [selectedSession?.id]);

  return {
    notifiedAttentionRequestIdsRef,
    sessionCatalog,
    localSessions,
    handleSessionSubmissionChange,
    clearLocalSessionSubmissionsForSession,
    handleSessionsChange,
    sessionsWithSelection,
    activeSessionFamily,
    hasSubagentSessions,
    runningSessionIds,
    handleRunningSessionIdsChange,
    searchTarget,
    setSearchTarget,
    handleSearchTargetHandled,
    deliverSessionNotification,
    handleAttentionNeeded,
    handleAutoName,
  };
}

export function deriveAppShellCatalogScope(params: {
  selectedSession: SessionInfo | null;
  activeExecutionEngine: "pi" | "codex" | "acp";
  executionEngine: "pi" | "codex" | "acp";
  executionEngineReady: boolean;
  initialSessionId: string | null;
  initialSessionRestored: boolean;
  codexNativeMode?: boolean;
  selectedCodexConnectionId: string | null;
  localSessions: SessionInfo[];
  codexProjectCatalog: CodexProjectCatalogState;
}): {
  catalogEngine: "pi" | "codex" | "acp";
  catalogConnectionId: string | null;
  chatConnectionId: string | null;
  scopedLocalSessions: SessionInfo[];
  scopedCodexProjectCatalog: CodexProjectCatalogState | null;
  sidebarCodexProjects: CodexProject[];
} {
  const {
    selectedSession,
    activeExecutionEngine,
    executionEngine,
    executionEngineReady,
    initialSessionId,
    initialSessionRestored,
    codexNativeMode = false,
    selectedCodexConnectionId,
    localSessions,
    codexProjectCatalog,
  } = params;
  const catalogEngine = selectedSession ? activeExecutionEngine
    : initialSessionId && !initialSessionRestored ? classifySessionEngine(initialSessionId)
    : executionEngine;
  const catalogConnectionId = catalogEngine === "codex"
    ? (codexSessionConnectionId(selectedSession?.id)
      ?? codexSessionConnectionId(!initialSessionRestored ? initialSessionId : null)
      ?? selectedCodexConnectionId
      ?? (codexNativeMode ? "native" : "legacy"))
    : null;
  const chatConnectionId = activeExecutionEngine === "codex"
    ? (codexSessionConnectionId(selectedSession?.id)
      ?? codexSessionConnectionId(!initialSessionRestored ? initialSessionId : null)
      ?? selectedCodexConnectionId)
    : null;
  const engineLocalSessions = executionEngineReady
    ? localSessions.filter((session) => classifySessionEngine(session.id) === catalogEngine)
    : [];
  const scopedLocalSessions = catalogEngine === "codex"
    ? engineLocalSessions.filter((session) => codexSessionConnectionId(session.id) === catalogConnectionId)
    : engineLocalSessions;
  const scopedCodexProjectCatalog = catalogEngine === "codex"
    && codexProjectCatalogMatchesConnection(codexProjectCatalog, catalogConnectionId)
    ? codexProjectCatalog : null;
  const sidebarCodexProjects = scopedCodexProjectCatalog?.status === "ready"
    ? scopedCodexProjectCatalog.projects : [];
  return {
    catalogEngine,
    catalogConnectionId,
    chatConnectionId,
    scopedLocalSessions,
    scopedCodexProjectCatalog,
    sidebarCodexProjects,
  };
}
