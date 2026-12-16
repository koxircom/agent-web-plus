import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { sendAgentCommand } from "@/lib/agent-client";
import { beginConnectionAttempt } from "@/lib/connection-diagnostics-client";
import { prepareNativeHistoryCommit } from "@/lib/enhancement-chat-bridge";
import { NATIVE_HISTORY_HEADER, selectUnloadedHistoryPage } from "@/lib/history-page-merge";
import { fetchHistoryPageContext, HistoryPageHttpError } from "@/lib/session-history-page-client";
import { bumpSessionEpoch, isSessionMemoryCacheEnabled } from "@/lib/session-sync-client";
import type { NoticeRecovery } from "@/lib/notice-recovery";
import type { LiveAssistantRunIdentity } from "@/lib/prompt-recovery";
import type { AgentMessage } from "@/lib/types";
import { createClientUuid, type NoticeType, type SessionData } from "./session-types-and-utils";

export interface SessionTreeActionsOptions {
  sessionIdRef: MutableRefObject<string | null>;
  sessionPropIdRef: MutableRefObject<string | null>;
  activeLeafIdRef: MutableRefObject<string | null>;
  historyCursorRef: MutableRefObject<string | null>;
  hasEarlierMessagesRef: MutableRefObject<boolean>;
  sessionHookMountedRef: MutableRefObject<boolean>;
  loadFlightsRef: MutableRefObject<Map<string, Promise<unknown>>>;
  historyNoticeViewRef: MutableRefObject<{ sid: string | null; leaf: string | null; generation: number }>;
  dataRef: MutableRefObject<SessionData | null>;
  messagesRef: MutableRefObject<AgentMessage[]>;
  entryIdsRef: MutableRefObject<string[]>;
  bashRunningRef: MutableRefObject<boolean>;
  agentRunningRef: MutableRefObject<boolean>;
  forkInFlightRef: MutableRefObject<boolean>;
  assistantRunIdentityRef: MutableRefObject<LiveAssistantRunIdentity | null>;
  isCompacting: boolean;
  setHistoryPageNotice: Dispatch<SetStateAction<{ sessionId: string; generation: number; leafId: string | null; before: string | null; message: string } | null>>;
  setHistoryCursor: Dispatch<SetStateAction<string | null>>;
  setHasEarlierMessages: Dispatch<SetStateAction<boolean>>;
  setData: Dispatch<SetStateAction<SessionData | null>>;
  setMessages: Dispatch<SetStateAction<AgentMessage[]>>;
  setEntryIds: Dispatch<SetStateAction<string[]>>;
  setForkingEntryId: Dispatch<SetStateAction<string | null>>;
  setActiveLeafId: Dispatch<SetStateAction<string | null>>;
  loadSession: (sid: string) => Promise<unknown>;
  addNotice: (notice: { id?: string; message: string; type?: NoticeType; recovery?: NoticeRecovery; error?: unknown }) => void;
  onSessionForked?: (newSessionId: string) => void;
}

export function useSessionTreeActions(options: SessionTreeActionsOptions) {
  const {
    sessionIdRef,
    sessionPropIdRef,
    activeLeafIdRef,
    historyCursorRef,
    hasEarlierMessagesRef,
    sessionHookMountedRef,
    loadFlightsRef,
    historyNoticeViewRef,
    messagesRef,
    entryIdsRef,
    bashRunningRef,
    agentRunningRef,
    forkInFlightRef,
    assistantRunIdentityRef,
    isCompacting,
    setHistoryPageNotice,
    setHistoryCursor,
    setHasEarlierMessages,
    setData,
    setMessages,
    setEntryIds,
    setForkingEntryId,
    setActiveLeafId,
    loadSession,
    addNotice,
    onSessionForked,
  } = options;

  const loadContext = useCallback(async (sid: string, leafId: string | null, before?: string | null, contextOptions?: { tail?: number; signal?: AbortSignal }) => {
    const pageKey = before && sid.startsWith("codex:") ? `history-page:${sid}` : null;
    const precedingTailReads = pageKey
      ? [...loadFlightsRef.current.entries()].filter(([key]) => key.startsWith(`${sid}:`)).map(([, flight]) => flight)
      : [];
    const flight = (async () => {
      const viewGeneration = historyNoticeViewRef.current.generation;
      const isOwner = () => (
        viewGeneration === historyNoticeViewRef.current.generation
        && sessionIdRef.current === sid
        && (sessionPropIdRef.current === null || sessionPropIdRef.current === sid)
        && (before ? activeLeafIdRef.current === leafId : true)
        && !contextOptions?.signal?.aborted
        && sessionHookMountedRef.current
      );
      const isCurrent = () => isOwner() && (!before || historyCursorRef.current === before);
      let contextDiagnostic: ReturnType<typeof beginConnectionAttempt> | undefined;
      let contextStatus: number | undefined;
      try {
        await Promise.allSettled(precedingTailReads);
        if (!isCurrent()) return;

        let contextData: { context: SessionData["context"] } | null = null;
        if (before && isSessionMemoryCacheEnabled()) {
          const pageResult = await fetchHistoryPageContext({
            sessionId: sid,
            leafId,
            before,
            tail: contextOptions?.tail,
            deferThinking: true,
            deferMedia: true,
            signal: contextOptions?.signal,
            isCurrent,
          });
          if (!pageResult) return;
          contextData = { context: pageResult.context as SessionData["context"] };
        } else {
          const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1" });
          if (leafId) params.set("leafId", leafId);
          if (before) params.set("before", before);
          if (contextOptions?.tail) params.set("tail", String(contextOptions.tail));
          const url = `/api/sessions/${encodeURIComponent(sid)}/context?${params}`;
          contextDiagnostic = beginConnectionAttempt({ operation: "history_read", url, sessionId: sid, engine: sid.startsWith("codex:") ? "codex" : sid.startsWith("acp:") ? "acp" : "pi" });
          const res = await fetch(url, { signal: contextOptions?.signal, headers: { ...contextDiagnostic.headers, ...(before ? { [NATIVE_HISTORY_HEADER]: "1" } : {}) } });
          contextStatus = res.status;
          if (!res.ok) throw new HistoryPageHttpError(res.status);
          contextData = await res.json() as { context: SessionData["context"] };
        }

        if (!contextData || !isCurrent()) return;
        const d = contextData;
        const acceptedPage = before ? selectUnloadedHistoryPage(d.context, entryIdsRef.current, before) : d.context;
        if (!isCurrent()) return;
        if (before) prepareNativeHistoryCommit();
        setHistoryPageNotice(null);
        contextDiagnostic?.success();
        historyCursorRef.current = d.context.oldestEntryId ?? null;
        hasEarlierMessagesRef.current = Boolean(d.context.hasMore);
        setHistoryCursor(d.context.oldestEntryId);
        setHasEarlierMessages(d.context.hasMore);
        setData((prev) => {
          if (!prev || prev.sessionId !== sid || !isOwner()) return prev;
          const page = before ? selectUnloadedHistoryPage(d.context, prev.context.entryIds ?? [], before) : d.context;
          const context = before ? {
            ...prev.context,
            messages: [...page.messages, ...prev.context.messages],
            entryIds: [...page.entryIds, ...prev.context.entryIds],
            oldestEntryId: d.context.oldestEntryId,
            hasMore: d.context.hasMore,
          } : page;
          return { ...prev, context };
        });
        if (before) {
          messagesRef.current = [...acceptedPage.messages, ...messagesRef.current];
          entryIdsRef.current = [...acceptedPage.entryIds, ...entryIdsRef.current];
          setMessages((prev) => isOwner() ? [...acceptedPage.messages, ...prev] : prev);
          setEntryIds((prev) => isOwner() ? [...acceptedPage.entryIds, ...prev] : prev);
        } else {
          messagesRef.current = d.context.messages;
          entryIdsRef.current = d.context.entryIds ?? [];
          setMessages(d.context.messages);
          setEntryIds(d.context.entryIds ?? []);
        }
        return acceptedPage;
      } catch (e) {
        contextDiagnostic?.fail(e, { status: contextStatus, cancelled: Boolean(contextOptions?.signal?.aborted) || sessionIdRef.current !== sid });
        if (isCurrent()) {
          if (e instanceof HistoryPageHttpError && (e.statusCode === 400 || e.statusCode === 409)) {
            setHistoryPageNotice({
              sessionId: sid,
              generation: viewGeneration,
              leafId,
              before: before ?? null,
              message: "历史记录暂时无法继续加载，当前已显示内容未被清除。请重新打开会话后再试。",
            });
          }
          console.error("Failed to load context:", e);
        }
      }
    })();
    if (pageKey) loadFlightsRef.current.set(pageKey, flight);
    try { return await flight; }
    finally {
      if (pageKey && loadFlightsRef.current.get(pageKey) === flight) loadFlightsRef.current.delete(pageKey);
    }
  }, [
    activeLeafIdRef,
    entryIdsRef,
    hasEarlierMessagesRef,
    historyCursorRef,
    historyNoticeViewRef,
    loadFlightsRef,
    messagesRef,
    sessionHookMountedRef,
    sessionIdRef,
    sessionPropIdRef,
    setData,
    setEntryIds,
    setHasEarlierMessages,
    setHistoryCursor,
    setHistoryPageNotice,
    setMessages,
  ]);

  const handleFork = useCallback(async (entryId: string) => {
    if (bashRunningRef.current || forkInFlightRef.current) return;
    const sid = sessionIdRef.current;
    if (!sid) return;
    forkInFlightRef.current = true;
    setForkingEntryId(entryId);
    const clientRequestId = createClientUuid();
    try {
      const result = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string }>(sid, {
        type: "fork",
        entryId,
        requestId: clientRequestId,
      });
      const { cancelled, newSessionId } = result ?? {};
      if (!cancelled && newSessionId) {
        if (sessionIdRef.current === sid) {
          onSessionForked?.(newSessionId);
        }
      }
    } catch (e) {
      console.error("Fork failed:", e);
      addNotice({ type: "error", message: e instanceof Error ? e.message : String(e), error: e });
    } finally {
      forkInFlightRef.current = false;
      setForkingEntryId(null);
    }
  }, [addNotice, bashRunningRef, forkInFlightRef, onSessionForked, sessionIdRef, setForkingEntryId]);

  const handleNavigate = useCallback(async (entryId: string): Promise<boolean> => {
    if (bashRunningRef.current) return false;
    const sid = sessionIdRef.current;
    if (!sid) return false;
    assistantRunIdentityRef.current = null;
    bumpSessionEpoch(sid);
    try {
      const result = await sendAgentCommand<{ cancelled?: boolean }>(sid, {
        type: "navigate_tree",
        targetId: entryId,
      });
      if (result?.cancelled || sessionIdRef.current !== sid) return false;
      await loadSession(sid);
      return sessionIdRef.current === sid;
    } catch (e) {
      console.error("Failed to navigate:", e);
      return false;
    }
  }, [assistantRunIdentityRef, bashRunningRef, loadSession, sessionIdRef]);

  const handleLeafChange = useCallback(async (leafId: string | null) => {
    if (bashRunningRef.current || agentRunningRef.current || isCompacting) return;
    assistantRunIdentityRef.current = null;
    const sid = sessionIdRef.current;
    if (!sid) {
      setActiveLeafId(leafId);
      return;
    }
    if (historyNoticeViewRef.current.sid !== sessionPropIdRef.current || historyNoticeViewRef.current.leaf !== leafId) {
      historyNoticeViewRef.current = {
        sid: sessionPropIdRef.current,
        leaf: leafId,
        generation: historyNoticeViewRef.current.generation + 1,
      };
    }
    activeLeafIdRef.current = leafId;
    setActiveLeafId(leafId);
    bumpSessionEpoch(sid);
    await loadContext(sid, leafId);
    if (leafId) {
      sendAgentCommand(sid, { type: "navigate_tree", targetId: leafId }).catch(() => {});
    }
  }, [activeLeafIdRef, agentRunningRef, assistantRunIdentityRef, bashRunningRef, historyNoticeViewRef, isCompacting, loadContext, sessionIdRef, sessionPropIdRef, setActiveLeafId]);

  return {
    loadContext,
    handleFork,
    handleNavigate,
    handleLeafChange,
  };
}
