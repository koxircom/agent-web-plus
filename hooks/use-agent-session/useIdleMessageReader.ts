import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { createIdleMessageReads, entriesAfter } from "@/lib/idle-message-read";
import { isSessionMemoryCacheEnabled } from "@/lib/session-sync-client";
import { getSessionViewSnapshot, setSessionViewSnapshot } from "@/lib/session-view-cache";
import type { AgentMessage } from "@/lib/types";
import type { SessionData } from "./session-types-and-utils";

export interface IdleMessageReaderOptions {
  sessionHookMountedRef: MutableRefObject<boolean>;
  sessionIdRef: MutableRefObject<string | null>;
  agentRunningRef: MutableRefObject<boolean>;
  bashRunningRef: MutableRefObject<boolean>;
  entryIdsRef: MutableRefObject<string[]>;
  messagesRef: MutableRefObject<AgentMessage[]>;
  activeLeafIdRef: MutableRefObject<string | null>;
  loadFlightsRef: MutableRefObject<Map<string, Promise<unknown>>>;
  setEntryIds: Dispatch<SetStateAction<string[]>>;
  setMessages: Dispatch<SetStateAction<AgentMessage[]>>;
  loadSession: (sid: string) => Promise<unknown>;
}

export function useIdleMessageReader(options: IdleMessageReaderOptions) {
  const {
    sessionHookMountedRef,
    sessionIdRef,
    agentRunningRef,
    bashRunningRef,
    entryIdsRef,
    messagesRef,
    activeLeafIdRef,
    loadFlightsRef,
    setEntryIds,
    setMessages,
    loadSession,
  } = options;

  const idleMessageReadWanted = useCallback((sid: string) => (
    sessionHookMountedRef.current
    && sessionIdRef.current === sid
    && !agentRunningRef.current
    && !sid.startsWith("codex:")
  ), [agentRunningRef, sessionHookMountedRef, sessionIdRef]);

  const appendedLeafRef = useRef<{ base: string | null; lastEntryId: string; leafId: string } | null>(null);
  const idleReadAfterBashRef = useRef<string | null>(null);

  const readIdleMessages = useCallback(async (sid: string) => {
    const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1", tail: "1" });
    const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/context?${params}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { context, leafId } = await res.json() as { context: SessionData["context"]; leafId?: string | null };
    if (!idleMessageReadWanted(sid)) return;
    const anchor = entryIdsRef.current.at(-1);
    const anchorMessage = messagesRef.current.at(-1);
    const added = anchor !== undefined && messagesRef.current.length === entryIdsRef.current.length
      ? entriesAfter(anchor, { messages: context.messages, entryIds: context.entryIds ?? [] })
      : null;
    if (!added) {
      await loadSession(sid);
      return;
    }
    if (added.entryIds.length === 0) return;
    if (bashRunningRef.current && added.messages.some((message) => message.role === "bashExecution")) {
      idleReadAfterBashRef.current = sid;
      return;
    }
    const nextEntryIds = [...entryIdsRef.current, ...added.entryIds];
    const nextMessages = [...messagesRef.current, ...added.messages];
    entryIdsRef.current = nextEntryIds;
    messagesRef.current = nextMessages;
    setEntryIds((prev) => (prev.at(-1) === anchor ? [...prev, ...added.entryIds] : prev));
    setMessages((prev) => (prev.at(-1) === anchorMessage ? [...prev, ...added.messages] : prev));
    const resolvedLeafId = leafId ?? added.entryIds.at(-1) ?? null;
    if (resolvedLeafId) {
      appendedLeafRef.current = { base: activeLeafIdRef.current, lastEntryId: added.entryIds.at(-1)!, leafId: resolvedLeafId };
    }
    if (isSessionMemoryCacheEnabled()) {
      const snapshot = getSessionViewSnapshot(sid, false);
      if (snapshot) {
        setSessionViewSnapshot({
          ...snapshot,
          messages: nextMessages,
          entryIds: nextEntryIds,
          loadedEntryIds: [...snapshot.loadedEntryIds, ...added.entryIds],
        });
      }
    }
  }, [activeLeafIdRef, bashRunningRef, entryIdsRef, idleMessageReadWanted, loadSession, messagesRef, setEntryIds, setMessages]);

  const readIdleMessagesRef = useRef(readIdleMessages);
  readIdleMessagesRef.current = readIdleMessages;
  const idleMessageReadsRef = useRef<((sid: string) => void) | null>(null);
  idleMessageReadsRef.current ??= createIdleMessageReads({
    pendingReads: (sid) => Array.from(loadFlightsRef.current.entries())
      .filter(([key]) => key === sid || key === `force:${sid}` || key.startsWith(`${sid}:`) || key === `history-page:${sid}`)
      .map(([, flight]) => flight),
    read: (sid) => readIdleMessagesRef.current(sid),
    wanted: idleMessageReadWanted,
    onError: (error) => console.error("Failed to read a message sent while idle:", error),
  });

  return {
    appendedLeafRef,
    idleReadAfterBashRef,
    idleMessageReadsRef,
  };
}
