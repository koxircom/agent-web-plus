"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ChatScrollPosition } from "@/lib/chat-scroll-position";
import { findChatScrollAnchor } from "@/lib/chat-scroll-position";
import {
  captureScrollDistance,
  getNextVisibleCount,
  getPromptAnchorSpacerHeight,
  isScrollAtTail,
  restoreScrollTop,
  VISIBLE_PAGE_SIZE,
} from "@/lib/chat-lazy-load";
import { getHistoryLoadAction } from "@/lib/chat-history-pagination";
import {
  applyClampedScrollCompensation,
  computeAsyncResizeScrollDelta,
  computeScrollAnchorDelta,
  recordMeasuredHeight,
  selectVisibleScrollAnchor,
  shouldUpdateVirtualViewport,
  type RowResizeSample,
  type VirtualViewport,
  type VisibleAnchorCandidate,
} from "@/lib/chat-virtual-window";
import {
  buildEnhancementHistoryState,
  createEarlierHistoryLoader,
  getEnhancementWindow,
  isEnhancementPluginEnabled,
  registerHistoryViewportBridges,
} from "@/lib/enhancement-chat-bridge";
import { recordViewedPiTerminalEntry, renderedReadContentKey } from "@/lib/session-read-actions";
import { useMobileHorizontalSwipe } from "@/hooks/useMobileHorizontalSwipe";
import type { AgentMessage, SessionInfo } from "@/lib/types";
import type { QuotedSelectionState } from "./QuoteSelectionToolbar";

export type HistoryLoadStatus = "idle" | "loading" | "error";
export type HistoryLoadOperation = { id: number; sessionId: string | null; leafId: string | null; settled: boolean };

export const CHAT_MINIMAP_WIDTH = 36;
export const CHAT_MINIMAP_RESTING_GUTTER = 32;

export interface ChatWindowScrollAndHistoryParams {
  session: SessionInfo | null;
  sessionIdRef: RefObject<string | null>;
  isCodexSession: boolean;
  data: { sessionId?: string | null; context: { entryIds: string[]; messages: AgentMessage[] } } | null;
  loading: boolean;
  historySyncing: boolean;
  error: string | null;
  messages: AgentMessage[];
  entryIds: string[];
  renderedContentKey: string;
  historyCursor: string | null;
  hasEarlierMessages: boolean;
  activeLeafId: string | null;
  navigationTotalTurns: number | null;
  sessionBusy: boolean;
  agentRunning: boolean;
  isStreaming: boolean;
  promptAnchorActive: boolean;
  promptScrollRevision: number;
  streamingMessage: AgentMessage | null | undefined;
  isMobile: boolean;
  mobileNavigationOpen: boolean;
  onMobileNavigationOpenChange?: (open: boolean) => void;
  searchTarget?: { sessionId: string; entryId: string; blockIndex?: number } | null;
  onSearchTargetHandled?: (target: { sessionId: string; entryId: string }) => void;
  pendingScrollRestore: Extract<ChatScrollPosition, { atBottom: false }> | null;
  setPendingScrollRestore: (pos: Extract<ChatScrollPosition, { atBottom: false }> | null) => void;
  revealedScrollRestore: Extract<ChatScrollPosition, { atBottom: false }> | null;
  setRevealedScrollRestore: (pos: Extract<ChatScrollPosition, { atBottom: false }> | null) => void;
  restoreAnchorReady: boolean;
  setRestoreAnchorReady: (ready: boolean) => void;
  onScrollPositionChange?: (sessionId: string, position: ChatScrollPosition) => void;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  lastUserMsgRef: RefObject<HTMLDivElement | null>;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  scrollToMessage: (element: HTMLElement, viewportOffset?: number) => void;
  scrollUserMsgToTop: () => void;
  loadContext: (
    sessionId: string,
    leafId: string | null,
    before?: string | null,
    options?: { tail?: number; signal?: AbortSignal },
  ) => Promise<{ messages: AgentMessage[]; entryIds: string[]; oldestEntryId: string | null; hasMore: boolean } | null | undefined>;
  quotedSelection: QuotedSelectionState | null;
  isNew: boolean;
}

export function useChatWindowScrollAndHistory(params: ChatWindowScrollAndHistoryParams) {
  const {
    session,
    sessionIdRef,
    isCodexSession,
    data,
    loading,
    historySyncing,
    error,
    messages,
    entryIds,
    renderedContentKey,
    historyCursor,
    hasEarlierMessages,
    activeLeafId,
    navigationTotalTurns,
    sessionBusy,
    agentRunning,
    isStreaming,
    promptAnchorActive,
    promptScrollRevision,
    streamingMessage,
    isMobile,
    mobileNavigationOpen,
    onMobileNavigationOpenChange,
    searchTarget,
    onSearchTargetHandled,
    pendingScrollRestore,
    setPendingScrollRestore,
    revealedScrollRestore,
    setRevealedScrollRestore,
    restoreAnchorReady,
    setRestoreAnchorReady,
    onScrollPositionChange,
    scrollContainerRef,
    lastUserMsgRef,
    scrollToBottom,
    scrollToMessage,
    scrollUserMsgToTop,
    loadContext,
    quotedSelection,
    isNew,
  } = params;
  const [visibleCount, setVisibleCount] = useState(VISIBLE_PAGE_SIZE);
  const sentinelRef = useRef<HTMLButtonElement>(null);
  const [sentinelNode, setSentinelNode] = useState<HTMLButtonElement | null>(null);
  const setSentinelElement = useCallback((node: HTMLButtonElement | null) => {
    sentinelRef.current = node;
    setSentinelNode(node);
  }, []);
  const visibleStartIndexRef = useRef(0);
  const visibleStartKeyRef = useRef<string | null>(null);
  const restoredVisibleCountRef = useRef(visibleCount);
  const visibleCountRef = useRef(visibleCount);
  visibleCountRef.current = visibleCount;
  useEffect(() => {
    window.dispatchEvent(new Event("pi-native-chat-messages-changed"));
  }, [session?.id, messages.length, messages[0], messages[messages.length - 1], entryIds[0], entryIds[entryIds.length - 1], visibleCount]);
  const pendingHistoryVisibleCountRef = useRef<number | null>(null);
  const messageContentRef = useRef<HTMLDivElement | null>(null);
  const persistedTailId = data?.context.entryIds.at(-1);
  const visibleTailId = entryIds.at(-1);
  const persistedTailKey = useMemo(() => data && data.sessionId === session?.id && !isCodexSession
    ? renderedReadContentKey(data.sessionId ?? "", data.context.entryIds, data.context.messages) : null,
    [data, isCodexSession, session?.id]);
  const provenPiTailId = !isCodexSession && messages.at(-1)?.role === "assistant" &&
    visibleTailId && visibleTailId === persistedTailId && renderedContentKey === persistedTailKey
    ? visibleTailId : null;
  useLayoutEffect(() => {
    const id = session?.id, entryId = provenPiTailId;
    const viewport = scrollContainerRef.current, content = messageContentRef.current;
    if (!id || !entryId || !viewport || !content || loading || historySyncing || error ||
      mobileNavigationOpen || pendingScrollRestore) return;
    let frame = 0;
    const observe = () => {
      frame = 0;
      if (document.visibilityState !== "visible" || scrollContainerRef.current !== viewport || messageContentRef.current !== content) return;
      const row = content.querySelector<HTMLElement>(
        `[data-message-role="assistant"][data-entry-id="${CSS.escape(entryId)}"]`);
      if (!row?.getClientRects().length) return;
      const bounds = viewport.getBoundingClientRect(), answer = row.getBoundingClientRect();
      const top = Math.max(0, bounds.top), bottom = Math.min(window.innerHeight, bounds.bottom);
      if (bottom > top && answer.height > 0 && answer.bottom > top && answer.bottom <= bottom + 1) {
        recordViewedPiTerminalEntry(id, entryId);
      }
    };
    const sync = () => { if (!frame) frame = requestAnimationFrame(observe); };
    viewport.addEventListener("scroll", sync, { passive: true });
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("resize", sync);
    sync();
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("scroll", sync);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("resize", sync);
    };
  }, [session?.id, provenPiTailId, renderedContentKey, loading, historySyncing,
    error, mobileNavigationOpen, pendingScrollRestore, scrollContainerRef]);
  const prevScrollDistanceRef = useRef<number | null>(null);
  const [showHistorySync, setShowHistorySync] = useState(false);
  useEffect(() => {
    if (!historySyncing) { setShowHistorySync(false); return; }
    // Keep fast validations quiet, but make every slower cached read visible.
    const timer = setTimeout(() => setShowHistorySync(true), 120);
    return () => clearTimeout(timer);
  }, [historySyncing]);

  const loadingOlderRef = useRef(false);
  const currentHistorySessionId = session?.id ?? sessionIdRef.current ?? null;
  const currentHistoryScopeRef = useRef({
    sessionId: currentHistorySessionId,
    leafId: activeLeafId,
  });
  currentHistoryScopeRef.current = {
    sessionId: currentHistorySessionId,
    leafId: activeLeafId,
  };
  const historyLoadScopeRef = useRef(currentHistoryScopeRef.current);
  const historyLoadSequenceRef = useRef(0);
  const activeHistoryLoadRef = useRef<HistoryLoadOperation | null>(null);
  const [historyLoadPresentation, setHistoryLoadPresentation] = useState<{
    sessionId: string | null;
    leafId: string | null;
    status: HistoryLoadStatus;
  }>(() => ({ ...currentHistoryScopeRef.current, status: "idle" }));
  const beginHistoryLoad = useCallback((sessionId: string | null, leafId: string | null, status: HistoryLoadStatus) => {
    const operation: HistoryLoadOperation = { id: ++historyLoadSequenceRef.current, sessionId, leafId, settled: status !== "loading" };
    activeHistoryLoadRef.current = operation;
    loadingOlderRef.current = true;
    setHistoryLoadPresentation({ sessionId, leafId, status });
    return operation;
  }, []);
  const isCurrentHistoryLoad = useCallback((operation: HistoryLoadOperation) => {
    const active = activeHistoryLoadRef.current;
    const current = currentHistoryScopeRef.current;
    return active?.id === operation.id
      && active.sessionId === operation.sessionId
      && active.leafId === operation.leafId
      && current.sessionId === operation.sessionId
      && current.leafId === operation.leafId;
  }, []);
  const setHistoryLoadOutcome = useCallback((operation: HistoryLoadOperation, status: Exclude<HistoryLoadStatus, "loading">) => {
    if (!isCurrentHistoryLoad(operation)) return false;
    operation.settled = true;
    setHistoryLoadPresentation({ sessionId: operation.sessionId, leafId: operation.leafId, status });
    return true;
  }, [isCurrentHistoryLoad]);
  const clearHistoryLoadGuard = useCallback((operation: HistoryLoadOperation) => {
    // Restoring the viewport must not retire an in-flight request token.
    // Its outcome still owns the loading presentation until it settles.
    if (!operation.settled || activeHistoryLoadRef.current?.id !== operation.id) return;
    activeHistoryLoadRef.current = null;
    loadingOlderRef.current = false;
  }, []);
  const historyLoadStatus = historyLoadPresentation.sessionId === currentHistoryScopeRef.current.sessionId
    && historyLoadPresentation.leafId === currentHistoryScopeRef.current.leafId
    ? historyLoadPresentation.status
    : "idle";
  useLayoutEffect(() => {
    const current = currentHistoryScopeRef.current;
    const previous = historyLoadScopeRef.current;
    if (previous.sessionId === current.sessionId && previous.leafId === current.leafId) return;
    historyLoadScopeRef.current = { ...current };
    historyLoadSequenceRef.current += 1;
    activeHistoryLoadRef.current = null;
    loadingOlderRef.current = false;
    prevScrollDistanceRef.current = null;
    pendingHistoryVisibleCountRef.current = null;
    setHistoryLoadPresentation({ ...current, status: "idle" });
  }, [activeLeafId, currentHistorySessionId]);
  const restoreStartedRef = useRef(false);
  const pendingScrollRestoreRef = useRef(pendingScrollRestore);
  pendingScrollRestoreRef.current = pendingScrollRestore;
  const [pendingSearchScroll, setPendingSearchScroll] = useState<ChatWindowScrollAndHistoryParams["searchTarget"]>(null);
  const searchMessage = messages[entryIds.indexOf(pendingSearchScroll?.entryId ?? "")];
  const searchBlock = searchMessage?.role === "assistant"
    ? (pendingSearchScroll?.blockIndex === undefined
      ? searchMessage.content.find((block) => block.type === "text")
      : searchMessage.content[pendingSearchScroll.blockIndex])
    : undefined;
  const searchHistoryRef = useRef({ entryIds, historyCursor, hasEarlierMessages });
  searchHistoryRef.current = { entryIds, historyCursor, hasEarlierMessages };

  useLayoutEffect(() => {
    const sessionId = session?.id;
    const container = scrollContainerRef.current;
    const content = messageContentRef.current;
    if (!sessionId || !onScrollPositionChange || !container || !content) return;
    const capturePosition = () => {
      if (pendingScrollRestoreRef.current) return;
      if (isScrollAtTail(container.scrollTop, container.clientHeight, container.scrollHeight)) {
        onScrollPositionChange(sessionId, { atBottom: true });
        return;
      }
      const viewportTop = container.getBoundingClientRect().top;
      const candidates = Array.from(content.children).flatMap((element) => {
        if (!(element instanceof HTMLElement) || !element.dataset.entryId) return [];
        const rect = element.getBoundingClientRect();
        return [{ entryId: element.dataset.entryId, anchorKey: element.dataset.scrollAnchor, top: rect.top, bottom: rect.bottom }];
      });
      const anchor = findChatScrollAnchor(candidates, viewportTop);
      if (!anchor) return;
      onScrollPositionChange(sessionId, {
        atBottom: false,
        ...anchor,
        oldestEntryId: searchHistoryRef.current.historyCursor,
      });
    };
    const cancelRestore = () => setPendingScrollRestore(null);
    window.addEventListener("pagehide", capturePosition);
    window.addEventListener("beforeunload", capturePosition);
    window.addEventListener("pi-chat-save-scroll-position", capturePosition);
    window.addEventListener("pi-chat-cancel-scroll-restore", cancelRestore);
    return () => {
      capturePosition();
      window.removeEventListener("pagehide", capturePosition);
      window.removeEventListener("beforeunload", capturePosition);
      window.removeEventListener("pi-chat-save-scroll-position", capturePosition);
      window.removeEventListener("pi-chat-cancel-scroll-restore", cancelRestore);
    };
  }, [loading, onScrollPositionChange, scrollContainerRef, session?.id]);

  useEffect(() => {
    if (searchTarget) setPendingScrollRestore(null);
  }, [searchTarget]);

  useEffect(() => {
    const position = pendingScrollRestore;
    if (!position) return;
    const timer = window.setTimeout(() => {
      scrollToBottom("instant");
      setRevealedScrollRestore(position);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [pendingScrollRestore, scrollToBottom]);

  useEffect(() => {
    if (!pendingScrollRestore || revealedScrollRestore !== pendingScrollRestore) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const cancelRestore = () => setPendingScrollRestore(null);
    container.addEventListener("wheel", cancelRestore, { passive: true });
    container.addEventListener("touchstart", cancelRestore, { passive: true });
    container.addEventListener("pointerdown", cancelRestore, { passive: true });
    return () => {
      container.removeEventListener("wheel", cancelRestore);
      container.removeEventListener("touchstart", cancelRestore);
      container.removeEventListener("pointerdown", cancelRestore);
    };
  }, [pendingScrollRestore, revealedScrollRestore, scrollContainerRef]);

  useEffect(() => {
    const position = pendingScrollRestore;
    const sessionId = session?.id;
    if (!position || !sessionId || loading || searchTarget || restoreStartedRef.current) return;
    restoreStartedRef.current = true;
    const controller = new AbortController();

    const locate = async () => {
      const initialHistory = searchHistoryRef.current;
      if (initialHistory.entryIds.includes(position.anchorEntryId)) {
        setRestoreAnchorReady(true);
        return;
      }

      const operation = beginHistoryLoad(sessionId, activeLeafId, "loading");
      let outcome: Exclude<HistoryLoadStatus, "loading"> = "idle";
      let before = initialHistory.historyCursor;
      let hasMore = initialHistory.hasEarlierMessages;
      try {
        while (hasMore && before && !controller.signal.aborted) {
          const context = await loadContext(sessionId, activeLeafId, before, { signal: controller.signal });
          if (controller.signal.aborted || !isCurrentHistoryLoad(operation)) return;
          if (!context) {
            outcome = "error";
            scrollToBottom("instant");
            setPendingScrollRestore(null);
            return;
          }
          setVisibleCount((current) => current + Math.max(VISIBLE_PAGE_SIZE, context.messages.length * 2));
          if (context.entryIds.includes(position.anchorEntryId)) {
            setRestoreAnchorReady(true);
            return;
          }
          if (context.oldestEntryId === position.oldestEntryId) break;
          before = context.oldestEntryId;
          hasMore = context.hasMore;
        }
        if (!controller.signal.aborted) {
          scrollToBottom("instant");
          setPendingScrollRestore(null);
        }
      } catch {
        if (isCurrentHistoryLoad(operation)) {
          outcome = "error";
          scrollToBottom("instant");
          setPendingScrollRestore(null);
        }
      } finally {
        if (isCurrentHistoryLoad(operation)) {
          setHistoryLoadOutcome(operation, outcome);
          clearHistoryLoadGuard(operation);
        }
      }
    };

    void locate();
    return () => {
      controller.abort();
      // A branch change cancels restoration and must reveal the new context.
      setPendingScrollRestore(null);
    };
  }, [activeLeafId, beginHistoryLoad, clearHistoryLoadGuard, isCurrentHistoryLoad, loadContext, loading, pendingScrollRestore, scrollToBottom, searchTarget, session?.id, setHistoryLoadOutcome]);

  useLayoutEffect(() => {
    const position = pendingScrollRestore;
    const content = messageContentRef.current;
    if (!position || !content || searchTarget) return;
    const element = Array.from(content.children).find((candidate) => (
      candidate instanceof HTMLElement && (position.anchorKey
        ? candidate.dataset.scrollAnchor === position.anchorKey
        : candidate.dataset.entryId === position.anchorEntryId)
    ));
    if (element instanceof HTMLElement) {
      scrollToMessage(element, position.anchorOffset);
      setVisibleCount((current) => Math.max(current, restoredVisibleCountRef.current));
      setPendingScrollRestore(null);
      return;
    }
    if (restoreAnchorReady) {
      scrollToBottom("instant");
      setPendingScrollRestore(null);
    }
  }, [entryIds, pendingScrollRestore, restoreAnchorReady, scrollToBottom, scrollToMessage, searchTarget, visibleCount]);

  useEffect(() => {
    if (!searchTarget || loading) return;
    const controller = new AbortController();
    const locate = async () => {
      const history = searchHistoryRef.current;
      let found = history.entryIds.includes(searchTarget.entryId);
      if (!found && !sessionBusy && history.hasEarlierMessages && history.historyCursor && !loadingOlderRef.current
        && searchTarget.sessionId === currentHistoryScopeRef.current.sessionId) {
        const operation = beginHistoryLoad(searchTarget.sessionId, activeLeafId, "loading");
        let outcome: Exclude<HistoryLoadStatus, "loading"> = "idle";
        const container = scrollContainerRef.current;
        if (container) prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
        // ponytail: one extra page of 200 entries; deeper or other-branch hits just open the session.
        try {
          const context = await loadContext(searchTarget.sessionId, activeLeafId, history.historyCursor, { tail: 200, signal: controller.signal });
          if (controller.signal.aborted || !isCurrentHistoryLoad(operation)) return;
          if (!context) outcome = "error";
          found = Boolean(context?.entryIds.includes(searchTarget.entryId));
        } catch {
          if (isCurrentHistoryLoad(operation)) outcome = "error";
        } finally {
          if (isCurrentHistoryLoad(operation)) {
            setHistoryLoadOutcome(operation, outcome);
            clearHistoryLoadGuard(operation);
          }
        }
      }
      if (controller.signal.aborted) return;
      if (found) {
        prevScrollDistanceRef.current = null;
        setVisibleCount((current) => Math.max(current, (searchHistoryRef.current.entryIds.length + 200) * 2));
        setPendingSearchScroll(searchTarget);
      } else {
        onSearchTargetHandled?.(searchTarget);
      }
    };
    void locate();
    return () => controller.abort();
  }, [searchTarget, loading, activeLeafId, sessionBusy, loadContext, onSearchTargetHandled, scrollContainerRef, beginHistoryLoad, isCurrentHistoryLoad, setHistoryLoadOutcome, clearHistoryLoadGuard]);

  useLayoutEffect(() => {
    if (!pendingSearchScroll || pendingSearchScroll !== searchTarget) return;
    const selector = `[data-entry-id="${CSS.escape(pendingSearchScroll.entryId)}"]`;
    const container = scrollContainerRef.current;
    const element = (searchMessage?.role === "user"
      ? container?.querySelector<HTMLElement>(selector)
      : container?.querySelector<HTMLElement>(`${selector} [data-search-target]`) ?? container?.querySelector<HTMLElement>(selector)) ?? null;
    if (element) {
      scrollToMessage(element);
      element.animate([
        { backgroundColor: "var(--bg-selected)" },
        { backgroundColor: "transparent" },
      ], { duration: 2500 });
    }
    setPendingSearchScroll(null);
    onSearchTargetHandled?.(pendingSearchScroll);
  }, [pendingSearchScroll, searchTarget, searchMessage, scrollContainerRef, scrollToMessage, onSearchTargetHandled]);

  const revealNextVisiblePage = useCallback(() => {
    const nextVisibleCount = getNextVisibleCount(visibleCountRef.current);
    pendingHistoryVisibleCountRef.current = nextVisibleCount;
    setVisibleCount((current) => Math.max(current, nextVisibleCount));
  }, []);

  const loadOlderHistory = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || loadingOlderRef.current) return;

    const action = getHistoryLoadAction(visibleStartIndexRef.current, hasEarlierMessages);
    if (action === "reveal-local") {
      beginHistoryLoad(currentHistoryScopeRef.current.sessionId, activeLeafId, "idle");
      prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
      revealNextVisiblePage();
      return;
    }
    if (action !== "load-remote") {
      if (!hasEarlierMessages) return;
      return;
    }

    const oldestId = historyCursor;
    if (!oldestId) return;
    const sid = session?.id ?? sessionIdRef.current;
    if (!sid) return;
    const operation = beginHistoryLoad(sid, activeLeafId, "loading");
    prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
    void loadContext(sid, activeLeafId, oldestId)
      .then((context) => {
        if (!isCurrentHistoryLoad(operation)) return;
        if (context) {
          // The server page is measured in source messages, while the render
          // window is measured in nodes. Reveal one render page at a time.
          revealNextVisiblePage();
          setHistoryLoadOutcome(operation, "idle");
        } else {
          prevScrollDistanceRef.current = null;
          pendingHistoryVisibleCountRef.current = null;
          setHistoryLoadOutcome(operation, "error");
        }
      })
      .catch(() => {
        if (!isCurrentHistoryLoad(operation)) return;
        // A failed page request must not leave the sentinel permanently blocked.
        prevScrollDistanceRef.current = null;
        pendingHistoryVisibleCountRef.current = null;
        setHistoryLoadOutcome(operation, "error");
      })
      .finally(() => {
        if (!isCurrentHistoryLoad(operation)) return;
        // Keep the guard until the layout effect has restored the anchor after
        // the requested render page is mounted.
        if (prevScrollDistanceRef.current == null) clearHistoryLoadGuard(operation);
      });
  }, [activeLeafId, beginHistoryLoad, clearHistoryLoadGuard, hasEarlierMessages, historyCursor, isCurrentHistoryLoad, loadContext, revealNextVisiblePage, scrollContainerRef, session?.id, sessionIdRef, setHistoryLoadOutcome]);

  // IntersectionObserver on the sentinel div at the top of the message list.
  // The callback ref/state pair also registers a sentinel that appears after
  // the first effect ran (for example when grouping changes the render count).
  useEffect(() => {
    const sentinel = sentinelNode;
    const container = scrollContainerRef.current;
    if (!sentinel || !container) return;
    // 首屏布局会短暂暴露顶部 sentinel；仅在用户操作后自动加载。
    let interacted = false;
    let intersects = false;
    const onHistoryGesture = () => {
      interacted = true;
      if (intersects) void loadOlderHistory();
    };
    container.addEventListener("wheel", onHistoryGesture, { passive: true });
    container.addEventListener("touchmove", onHistoryGesture, { passive: true });
    container.addEventListener("keydown", onHistoryGesture);
    const observer = new IntersectionObserver(
      (entries) => {
        intersects = !!entries[0]?.isIntersecting;
        if (!intersects || !interacted) return;
        void loadOlderHistory();
      },
      { root: container, threshold: 0 }
    );
    observer.observe(sentinel);
    return () => {
      observer.disconnect();
      container.removeEventListener("wheel", onHistoryGesture);
      container.removeEventListener("touchmove", onHistoryGesture);
      container.removeEventListener("keydown", onHistoryGesture);
    };
  }, [loadOlderHistory, scrollContainerRef, sentinelNode]);

  // visibleCount is a render-node budget, not a source-message count. Keep
  // older pages clipped and reveal them one page at a time.

  // Restore the viewport after either a local render page or a prepended
  // server page becomes visible. Wait for the requested render page so a
  // source-message update cannot consume the anchor before the page expands.
  const historyPromptRevisionRef = useRef(promptScrollRevision);
  useLayoutEffect(() => {
    if (historyPromptRevisionRef.current !== promptScrollRevision) {
      historyPromptRevisionRef.current = promptScrollRevision;
      // A new user turn takes precedence over a previous reading position.
      // Leave an in-flight page guarded until its own request settles.
      prevScrollDistanceRef.current = null;
    }
    const pendingVisibleCount = pendingHistoryVisibleCountRef.current;
    if (prevScrollDistanceRef.current == null) {
      if (pendingVisibleCount !== null && visibleCount >= pendingVisibleCount) {
        pendingHistoryVisibleCountRef.current = null;
        const operation = activeHistoryLoadRef.current;
        if (operation) clearHistoryLoadGuard(operation);
      }
      return;
    }
    if (pendingVisibleCount !== null && visibleCount < pendingVisibleCount) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    container.scrollTop = restoreScrollTop(container.scrollHeight, prevScrollDistanceRef.current);
    prevScrollDistanceRef.current = null;
    pendingHistoryVisibleCountRef.current = null;
    const operation = activeHistoryLoadRef.current;
    if (operation) clearHistoryLoadGuard(operation);
  }, [clearHistoryLoadGuard, messages, messages.length, promptScrollRevision, scrollContainerRef, visibleCount]);

  const revealHistoryForMinimap = useCallback(() => {
    setVisibleCount((current) => Math.max(current, messages.length * 2));
  }, [messages.length]);

  const historyBridgeRef = useRef({
    sessionId: session?.id ?? sessionIdRef.current ?? null,
    totalTurns: navigationTotalTurns,
    hasEarlierMessages,
    entryIds,
    oldestEntryId: historyCursor,
    activeLeafId,
    messagesLength: messages.length,
    loadContext,
  });
  historyBridgeRef.current = {
    sessionId: session?.id ?? sessionIdRef.current ?? null,
    totalTurns: navigationTotalTurns,
    hasEarlierMessages,
    entryIds,
    oldestEntryId: historyCursor,
    activeLeafId,
    messagesLength: messages.length,
    loadContext,
  };

  useLayoutEffect(() => {
    const win = getEnhancementWindow();
    let bridgeOperation: HistoryLoadOperation | null = null;
    let bridgeLoadFailed = false;
    const loadEarlier = createEarlierHistoryLoader({
      isLoading: () => loadingOlderRef.current,
      setLoading: (next) => {
        if (next) {
          const scope = currentHistoryScopeRef.current;
          bridgeOperation = beginHistoryLoad(scope.sessionId, scope.leafId, "loading");
          bridgeLoadFailed = false;
          return;
        }
        const operation = bridgeOperation;
        bridgeOperation = null;
        if (!operation) return;
        if (isCurrentHistoryLoad(operation)) {
          setHistoryLoadOutcome(operation, bridgeLoadFailed ? "error" : "idle");
          clearHistoryLoadGuard(operation);
        }
        bridgeLoadFailed = false;
      },
      hasEarlierMessages: () => historyBridgeRef.current.hasEarlierMessages,
      getOldestEntryId: () => historyBridgeRef.current.oldestEntryId,
      getSessionId: () => session?.id ?? sessionIdRef.current ?? historyBridgeRef.current.sessionId,
      getActiveLeafId: () => historyBridgeRef.current.activeLeafId,
      captureScrollAnchor: () => {
        const container = scrollContainerRef.current;
        if (container) {
          prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
        }
      },
      clearScrollAnchor: () => {
        if (bridgeOperation && !isCurrentHistoryLoad(bridgeOperation)) return;
        prevScrollDistanceRef.current = null;
        pendingHistoryVisibleCountRef.current = null;
      },
      loadContext: async (sid, leafId, before, options) => {
        try {
          const context = await historyBridgeRef.current.loadContext(sid, leafId, before, options);
          if (!context && bridgeOperation && bridgeOperation.sessionId === sid && bridgeOperation.leafId === leafId
            && isCurrentHistoryLoad(bridgeOperation)) {
            bridgeLoadFailed = true;
          }
          return context;
        } catch (error) {
          if (bridgeOperation && bridgeOperation.sessionId === sid && bridgeOperation.leafId === leafId
            && isCurrentHistoryLoad(bridgeOperation)) {
            bridgeLoadFailed = true;
          }
          throw error;
        }
      },
      onContextLoaded: (context) => {
        if (context.messages.length > 0) {
          setVisibleCount((current) => Math.max(
            current,
            (historyBridgeRef.current.messagesLength + context.messages.length) * 2,
          ));
        }
      },
    });
    return registerHistoryViewportBridges(win, {
      getHistoryState: () => buildEnhancementHistoryState({
        sessionId: session?.id ?? sessionIdRef.current ?? historyBridgeRef.current.sessionId,
        totalTurns: historyBridgeRef.current.totalTurns,
        hasEarlierMessages: historyBridgeRef.current.hasEarlierMessages,
        entryIds: historyBridgeRef.current.entryIds,
        oldestEntryId: historyBridgeRef.current.oldestEntryId,
      }),
      loadEarlier,
      prepareHistoryCommit: () => {
        const container = scrollContainerRef.current;
        if (container && isEnhancementPluginEnabled("history-scroll-stability", win)) {
          prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
        }
      },
    });
  }, [beginHistoryLoad, clearHistoryLoadGuard, isCurrentHistoryLoad, scrollContainerRef, session?.id, sessionIdRef, setHistoryLoadOutcome]);

  const isEmptyNew = isNew && messages.length === 0 && !isStreaming && !sessionBusy;
  const isScrollAvailable = !isEmptyNew && (!loading || messages.length > 0) && !(error && messages.length === 0);
  const [mountFallbackAnnotations, setMountFallbackAnnotations] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const win = window as Window & { __PI_ENH_ANNOTATIONS__?: unknown };
    const hasExternalOwner = Boolean(win.__PI_ENH_ANNOTATIONS__ || document.getElementById("session-sidebar"));
    if (!hasExternalOwner && (!isEmptyNew || Boolean(quotedSelection))) {
      setMountFallbackAnnotations(true);
    }
  }, [isEmptyNew, quotedSelection]);
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const measuredSessionIdRef = useRef<string | null>(session?.id ?? null);
  if (measuredSessionIdRef.current !== (session?.id ?? null)) {
    measuredSessionIdRef.current = session?.id ?? null;
    measuredHeightsRef.current.clear();
  }
  const [virtualViewport, setVirtualViewport] = useState<VirtualViewport>({
    scrollTop: 0,
    clientHeight: 800,
    contentOffsetTop: 0,
    initialized: false,
  });
  const virtualViewportRef = useRef<VirtualViewport>(virtualViewport);
  virtualViewportRef.current = virtualViewport;
  const virtualActiveRef = useRef(false);
  const virtualAnchorRef = useRef<{ key: string; offsetFromViewportTop: number; scrollTopAtCapture: number } | null>(null);
  const minimapNavUntilRef = useRef(0);
  const selectionPinnedKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    measuredHeightsRef.current.clear();
    virtualAnchorRef.current = null;
    minimapNavUntilRef.current = 0;
    selectionPinnedKeysRef.current.clear();
    const initial: VirtualViewport = { scrollTop: 0, clientHeight: 800, contentOffsetTop: 0, initialized: false };
    virtualViewportRef.current = initial;
    setVirtualViewport(initial);
  }, [session?.id]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !isScrollAvailable) return;
    let frame: number | null = null;
    const readContentOffsetTop = () => {
      const content = messageContentRef.current;
      if (!content) return 0;
      const firstRow = content.querySelector<HTMLElement>("[data-virtual-key], [data-virtual-spacer]");
      if (!firstRow) return 0;
      return Math.max(0, firstRow.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop);
    };
    const capturePinnedSelectionKeys = () => {
      const next = new Set<string>();
      const content = messageContentRef.current;
      const selection = typeof window !== "undefined" ? window.getSelection() : null;
      if (content && selection && !selection.isCollapsed) {
        for (const node of [selection.anchorNode, selection.focusNode]) {
          const el = node instanceof Element ? node : node?.parentElement;
          const row = el?.closest<HTMLElement>("[data-virtual-key]");
          if (row && content.contains(row) && row.dataset.virtualKey) {
            next.add(row.dataset.virtualKey);
          }
        }
      }
      selectionPinnedKeysRef.current = next;
    };
    const captureVisibleAnchor = () => {
      const content = messageContentRef.current;
      if (
        !content
        || !virtualActiveRef.current
        || prevScrollDistanceRef.current !== null
        || pendingScrollRestoreRef.current
        || Date.now() < minimapNavUntilRef.current
        || isScrollAtTail(container.scrollTop, container.clientHeight, container.scrollHeight)
      ) {
        virtualAnchorRef.current = null;
        return;
      }
      const containerTop = container.getBoundingClientRect().top;
      const candidates: VisibleAnchorCandidate[] = [];
      for (const child of Array.from(content.children)) {
        if (!(child instanceof HTMLElement)) continue;
        const key = child.dataset.virtualKey;
        if (!key) continue;
        const rect = child.getBoundingClientRect();
        candidates.push({
          key,
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
          isPlaceholder: child.dataset.virtualPlaceholder === "true",
        });
      }
      virtualAnchorRef.current = selectVisibleScrollAnchor(candidates, containerTop, container.scrollTop);
    };
    const syncViewport = () => {
      frame = null;
      if (scrollContainerRef.current !== container) return;
      capturePinnedSelectionKeys();
      const next: VirtualViewport = {
        scrollTop: container.scrollTop,
        clientHeight: container.clientHeight || 800,
        contentOffsetTop: readContentOffsetTop(),
        initialized: true,
      };
      const prev = virtualViewportRef.current;
      if (!shouldUpdateVirtualViewport(prev, next, undefined, container.scrollHeight)) return;
      captureVisibleAnchor();
      virtualViewportRef.current = next;
      setVirtualViewport(next);
    };
    const scheduleSync = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(syncViewport);
    };
    const onMinimapNav = () => {
      minimapNavUntilRef.current = Date.now() + 800;
      virtualAnchorRef.current = null;
    };
    const clearMinimapNav = () => {
      minimapNavUntilRef.current = 0;
    };
    container.addEventListener("scroll", scheduleSync, { passive: true });
    container.addEventListener("pi:minimap-navigation", onMinimapNav);
    container.addEventListener("wheel", clearMinimapNav, { passive: true });
    container.addEventListener("pointerdown", clearMinimapNav, { passive: true });
    container.addEventListener("touchstart", clearMinimapNav, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleSync);
    ro?.observe(container);
    if (container.clientHeight > 0) scheduleSync();
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      container.removeEventListener("scroll", scheduleSync);
      container.removeEventListener("pi:minimap-navigation", onMinimapNav);
      container.removeEventListener("wheel", clearMinimapNav);
      container.removeEventListener("pointerdown", clearMinimapNav);
      container.removeEventListener("touchstart", clearMinimapNav);
      ro?.disconnect();
    };
  }, [isScrollAvailable, scrollContainerRef, session?.id]);

  const persistentRowObserverRef = useRef<ResizeObserver | null>(null);
  const observedRowElementsRef = useRef<Set<HTMLElement>>(new Set());
  const rowResizeStateRef = useRef({
    container: null as HTMLElement | null,
    suspended: false,
  });
  rowResizeStateRef.current = {
    container: scrollContainerRef.current,
    suspended:
      prevScrollDistanceRef.current !== null
      || Boolean(pendingScrollRestore)
      || Boolean(pendingSearchScroll)
      || Date.now() < minimapNavUntilRef.current,
  };

  useEffect(() => () => {
    persistentRowObserverRef.current?.disconnect();
    persistentRowObserverRef.current = null;
    observedRowElementsRef.current.clear();
  }, [session?.id]);

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    const content = messageContentRef.current;
    if (!container || !content) return;

    const cache = measuredHeightsRef.current;
    const activeElements = new Set<HTMLElement>();
    for (const child of Array.from(content.children)) {
      if (!(child instanceof HTMLElement)) continue;
      const key = child.dataset.virtualKey;
      if (!key || child.dataset.virtualPlaceholder === "true") continue;
      activeElements.add(child);
      if (!cache.has(key)) {
        const height = child.getBoundingClientRect().height;
        if (height > 0) recordMeasuredHeight(cache, key, height);
      }
    }

    const anchor = virtualAnchorRef.current;
    virtualAnchorRef.current = null;
    if (
      anchor
      && virtualActiveRef.current
      && prevScrollDistanceRef.current === null
      && !pendingScrollRestore
      && !pendingSearchScroll
      && Date.now() >= minimapNavUntilRef.current
      && Math.abs(container.scrollTop - anchor.scrollTopAtCapture) < 2
    ) {
      const escapedKey = typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(anchor.key)
        : anchor.key.replace(/"/g, '\"');
      const el = content.querySelector<HTMLElement>(`[data-virtual-key="${escapedKey}"]:not([data-virtual-placeholder="true"])`);
      if (el) {
        const nextOffset = el.getBoundingClientRect().top - container.getBoundingClientRect().top;
        const delta = computeScrollAnchorDelta(anchor.offsetFromViewportTop, nextOffset);
        if (delta !== 0) {
          const nextTop = Math.max(0, container.scrollTop + delta);
          container.dataset.piSyncScrollTop = String(Math.round(nextTop));
          container.scrollTop = nextTop;
        }
      }
    }

    if (typeof ResizeObserver === "undefined") return;
    if (!persistentRowObserverRef.current) {
      persistentRowObserverRef.current = new ResizeObserver((entries) => {
        const state = rowResizeStateRef.current;
        const activeContainer = state.container;
        if (!activeContainer || scrollContainerRef.current !== activeContainer) return;
        const samples: RowResizeSample[] = [];
        let totalRawDelta = 0;
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const key = el.dataset.virtualKey;
          if (!key || el.dataset.virtualPlaceholder === "true") continue;
          const rect = el.getBoundingClientRect();
          const height = rect.height;
          if (height <= 0) continue;
          const prevHeight = cache.get(key);
          const nextHeight = Math.max(16, Math.round(height));
          if (prevHeight !== undefined && prevHeight !== nextHeight) {
            totalRawDelta += nextHeight - prevHeight;
          }
          samples.push({
            key,
            prevHeight,
            nextHeight,
            rectTop: rect.top,
            rectBottom: rect.bottom,
          });
          recordMeasuredHeight(cache, key, height);
        }
        if (samples.length === 0) return;
        const preResizeScrollHeight = Math.max(activeContainer.clientHeight, activeContainer.scrollHeight - totalRawDelta);
        const wasAtTail = isScrollAtTail(activeContainer.scrollTop, activeContainer.clientHeight, preResizeScrollHeight);
        const delta = computeAsyncResizeScrollDelta(samples, {
          viewportTop: activeContainer.getBoundingClientRect().top,
          scrollTop: activeContainer.scrollTop,
          atTail: wasAtTail,
          suspended:
            state.suspended
            || prevScrollDistanceRef.current !== null
            || Date.now() < minimapNavUntilRef.current,
        });
        if (delta !== 0) {
          const maxScrollTop = Math.max(0, activeContainer.scrollHeight - activeContainer.clientHeight);
          const nextScrollTop = applyClampedScrollCompensation(activeContainer.scrollTop, delta, maxScrollTop);
          if (Math.abs(nextScrollTop - activeContainer.scrollTop) >= 0.5) {
            activeContainer.dataset.piSyncScrollTop = String(Math.round(nextScrollTop));
            activeContainer.scrollTop = nextScrollTop;
            virtualViewportRef.current = {
              ...virtualViewportRef.current,
              scrollTop: nextScrollTop,
            };
          }
        }
      });
    }
    const rowObserver = persistentRowObserverRef.current;
    const observed = observedRowElementsRef.current;
    for (const prevEl of observed) {
      if (!activeElements.has(prevEl) || !prevEl.isConnected) {
        rowObserver.unobserve(prevEl);
        observed.delete(prevEl);
      }
    }
    for (const el of activeElements) {
      if (!observed.has(el)) {
        observed.add(el);
        rowObserver.observe(el);
      }
    }
  }, [messages.length, pendingScrollRestore, pendingSearchScroll, scrollContainerRef, virtualViewport, visibleCount]);

  // 原生实现手机竖屏聊天左滑打开会话导航（不限边缘，正文可滑；enabled严格映射渲染分支，有缓存不解绑）
  const swipeEnabled = isMobile && !mobileNavigationOpen && isScrollAvailable;
  useMobileHorizontalSwipe({
    containerRef: scrollContainerRef,
    direction: "left",
    enabled: swipeEnabled,
    threshold: 40,
    dominantRatio: 1.3,
    allowOnButtons: false,
    shouldStart: () => {
      // 互斥原则：当右侧文件面板打开、或者左侧会话列表打开时，绝对禁止左滑打开会话导航！
      if (typeof document !== "undefined") {
        const filePanel = document.getElementById("file-panel");
        if (filePanel && (filePanel.classList.contains("right-panel-open") || (filePanel.getBoundingClientRect().width > 0 && filePanel.getBoundingClientRect().right > 0))) {
          return false;
        }
        const sidebar = document.getElementById("session-sidebar");
        if (sidebar && sidebar.classList.contains("sidebar-open")) {
          return false;
        }
      }
      return true;
    },
    onSwipe: () => {
      onMobileNavigationOpenChange?.(true);
    },
  });
  const promptAnchorSpacerRef = useRef<HTMLDivElement | null>(null);
  const promptAnchorSpacerHeightRef = useRef(0);
  const promptAnchorMeasureFrameRef = useRef<number | null>(null);
  const promptAnchorAdjustmentDoneRef = useRef(false);
  const promptAnchorRevisionRef = useRef(-1);
  const promptAnchorUpdateRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const spacer = promptAnchorSpacerRef.current;
    if (!agentRunning || !promptAnchorActive) {
      promptAnchorUpdateRef.current = null;
      promptAnchorSpacerHeightRef.current = 0;
      promptAnchorAdjustmentDoneRef.current = false;
      promptAnchorRevisionRef.current = -1;
      if (spacer) spacer.style.height = "";
      return;
    }

    const container = scrollContainerRef.current;
    const messageContent = messageContentRef.current;
    const userMessage = lastUserMsgRef.current;
    if (!container || !messageContent || !userMessage || !spacer) return;
    if (promptAnchorRevisionRef.current !== promptScrollRevision) {
      promptAnchorRevisionRef.current = promptScrollRevision;
      promptAnchorAdjustmentDoneRef.current = false;
    }

    let disposed = false;
    const updatePromptAnchorSpacer = () => {
      if (
        disposed
        || scrollContainerRef.current !== container
        || messageContentRef.current !== messageContent
        || lastUserMsgRef.current !== userMessage
        || promptAnchorSpacerRef.current !== spacer
      ) return;

      const containerTop = container.getBoundingClientRect().top;
      const userMessageTop = userMessage.getBoundingClientRect().top
        - containerTop
        + container.scrollTop;
      const targetTop = Math.max(0, userMessageTop - 16);
      const contentEnd = spacer.getBoundingClientRect().top
        - containerTop
        + container.scrollTop;
      const nextPromptAnchorSpacerHeight = getPromptAnchorSpacerHeight(
        targetTop,
        contentEnd,
        container.clientHeight,
      );

      const isInitialMeasurement = !promptAnchorAdjustmentDoneRef.current;
      if (isInitialMeasurement) promptAnchorAdjustmentDoneRef.current = true;
      if (nextPromptAnchorSpacerHeight !== promptAnchorSpacerHeightRef.current) {
        promptAnchorSpacerHeightRef.current = nextPromptAnchorSpacerHeight;
        spacer.style.height = nextPromptAnchorSpacerHeight > 0
          ? `${nextPromptAnchorSpacerHeight}px`
          : "";
      }
      // Each user turn needs an alignment even when its required spacer
      // happens to equal the previous turn's height.
      if (isInitialMeasurement) scrollUserMsgToTop();
    };

    promptAnchorUpdateRef.current = updatePromptAnchorSpacer;
    const schedulePromptAnchorMeasure = () => {
      if (disposed || promptAnchorMeasureFrameRef.current !== null) return;
      promptAnchorMeasureFrameRef.current = requestAnimationFrame(() => {
        promptAnchorMeasureFrameRef.current = null;
        updatePromptAnchorSpacer();
      });
    };

    updatePromptAnchorSpacer();
    const observer = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(schedulePromptAnchorMeasure);
    observer?.observe(container);
    observer?.observe(messageContent);
    observer?.observe(userMessage);
    return () => {
      disposed = true;
      if (promptAnchorUpdateRef.current === updatePromptAnchorSpacer) {
        promptAnchorUpdateRef.current = null;
      }
      observer?.disconnect();
      if (promptAnchorMeasureFrameRef.current !== null) {
        cancelAnimationFrame(promptAnchorMeasureFrameRef.current);
        promptAnchorMeasureFrameRef.current = null;
      }
    };
  }, [
    agentRunning,
    isStreaming,
    lastUserMsgRef,
    messages.length,
    promptAnchorActive,
    promptScrollRevision,
    scrollContainerRef,
    scrollUserMsgToTop,
  ]);

  useLayoutEffect(() => {
    promptAnchorUpdateRef.current?.();
  }, [streamingMessage]);

  return {
    visibleCount,
    setVisibleCount,
    setSentinelElement,
    visibleStartIndexRef,
    visibleStartKeyRef,
    restoredVisibleCountRef,
    messageContentRef,
    historyLoadStatus,
    showHistorySync,
    pendingSearchScroll,
    searchMessage,
    searchBlock,
    revealNextVisiblePage,
    loadOlderHistory,
    revealHistoryForMinimap,
    isEmptyNew,
    isScrollAvailable,
    mountFallbackAnnotations,
    measuredHeightsRef,
    virtualViewport,
    virtualActiveRef,
    minimapNavUntilRef,
    selectionPinnedKeysRef,
    promptAnchorSpacerRef,
  };
}
