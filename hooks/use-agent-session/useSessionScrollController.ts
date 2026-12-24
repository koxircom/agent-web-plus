import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import {
  CHAT_SCROLL_REATTACH_TOLERANCE,
  CHAT_SCROLL_TAIL_TOLERANCE,
  getLiveFollowAttached,
  shouldShowScrollToLatest,
} from "@/lib/chat-lazy-load";

export interface SessionScrollControllerOptions {
  deferInitialScroll?: boolean;
  agentRunning: boolean;
  agentRunningRef: MutableRefObject<boolean>;
  messagesLength: number;
  loading: boolean;
  hasError: boolean;
}

export function useSessionScrollController(options: SessionScrollControllerOptions) {
  const { deferInitialScroll, agentRunning, agentRunningRef, messagesLength, loading, hasError } = options;
  const [promptAnchorActive, setPromptAnchorActive] = useState(false);
  const [promptScrollRevision, setPromptScrollRevision] = useState(0);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  const initialScrollDoneRef = useRef(Boolean(deferInitialScroll));
  const lastUserMsgRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollToUserRef = useRef(false);
  const isNearBottomRef = useRef(true);
  const previousScrollTopRef = useRef(0);
  const boundScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const liveFollowFrameRef = useRef<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const cancelLiveFollowFrame = useCallback(() => {
    if (liveFollowFrameRef.current !== null) {
      cancelAnimationFrame(liveFollowFrameRef.current);
      liveFollowFrameRef.current = null;
    }
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const container = scrollContainerRef.current;
    if (!container) return;
    // Scroll the chat container itself instead of scrolling a sentinel element
    // into view: that propagates to every scrollable ancestor, and on mobile
    // the keyboard-shifted document layer visibly jumps the whole app while
    // streaming content follows the tail.
    container.scrollTo({ top: container.scrollHeight, behavior });
    previousScrollTopRef.current = container.scrollTop;
  }, []);

  const scrollToMessage = useCallback((element: HTMLElement, viewportOffset = 16) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (liveFollowFrameRef.current !== null) {
      cancelAnimationFrame(liveFollowFrameRef.current);
      liveFollowFrameRef.current = null;
    }
    initialScrollDoneRef.current = true;
    pendingScrollToUserRef.current = false;
    isNearBottomRef.current = false;
    setPromptAnchorActive(false);
    container.scrollTo({
      top: element.getBoundingClientRect().top
        - container.getBoundingClientRect().top
        + container.scrollTop
        - viewportOffset,
      behavior: "instant",
    });
    previousScrollTopRef.current = container.scrollTop;
  }, []);

  const scrollUserMsgToTop = useCallback(() => {
    const container = scrollContainerRef.current;
    const el = lastUserMsgRef.current;
    if (!container || !el) return;
    const elAbsTop = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const targetTop = Math.min(Math.max(0, elAbsTop - 16), maxScrollTop);

    if (liveFollowFrameRef.current !== null) {
      cancelAnimationFrame(liveFollowFrameRef.current);
      liveFollowFrameRef.current = null;
    }
    isNearBottomRef.current = true;
    previousScrollTopRef.current = targetTop;
    container.scrollTo({ top: targetTop, behavior: "auto" });
  }, []);

  const handleScrollPositionChange = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const { scrollTop, clientHeight, scrollHeight } = container;
    const syncMarker = container.dataset.piSyncScrollTop;
    if (syncMarker !== undefined) {
      delete container.dataset.piSyncScrollTop;
      const synced = Number(syncMarker);
      if (Number.isFinite(synced) && Math.abs(scrollTop - synced) <= 2) {
        previousScrollTopRef.current = scrollTop;
        const shouldShow = shouldShowScrollToLatest(scrollTop, clientHeight, scrollHeight);
        setShowScrollToBottom((previous) => (previous === shouldShow ? previous : shouldShow));
        return;
      }
    }
    const isAgentRunning = agentRunningRef.current;
    const wasAttached = isNearBottomRef.current;
    const isAttached = getLiveFollowAttached(
      wasAttached,
      previousScrollTopRef.current,
      scrollTop,
      clientHeight,
      scrollHeight,
      isAgentRunning ? CHAT_SCROLL_REATTACH_TOLERANCE : CHAT_SCROLL_TAIL_TOLERANCE,
    );
    isNearBottomRef.current = isAttached;
    previousScrollTopRef.current = scrollTop;
    const shouldShow = shouldShowScrollToLatest(scrollTop, clientHeight, scrollHeight);
    setShowScrollToBottom((previous) => (previous === shouldShow ? previous : shouldShow));
    if (!wasAttached && isAttached && isAgentRunning) {
      scrollToBottom("auto");
    } else if (!isAttached && liveFollowFrameRef.current !== null) {
      cancelAnimationFrame(liveFollowFrameRef.current);
      liveFollowFrameRef.current = null;
    }
  }, [agentRunningRef, scrollToBottom]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (boundScrollContainerRef.current === container && container.scrollTop < previousScrollTopRef.current) {
      isNearBottomRef.current = false;
      if (liveFollowFrameRef.current !== null) {
        cancelAnimationFrame(liveFollowFrameRef.current);
        liveFollowFrameRef.current = null;
      }
    }
    boundScrollContainerRef.current = container;
    previousScrollTopRef.current = container.scrollTop;
    container.addEventListener("scroll", handleScrollPositionChange, { passive: true });
    const detachForUserUpwardGesture = () => {
      isNearBottomRef.current = false;
      if (liveFollowFrameRef.current !== null) {
        cancelAnimationFrame(liveFollowFrameRef.current);
        liveFollowFrameRef.current = null;
      }
    };
    let lastTouchY: number | null = null;
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) detachForUserUpwardGesture();
    };
    const onTouchStart = (event: TouchEvent) => {
      lastTouchY = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (typeof y === "number" && lastTouchY !== null && y > lastTouchY + 2) {
        detachForUserUpwardGesture();
      }
      if (typeof y === "number") lastTouchY = y;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "PageUp" || event.key === "ArrowUp" || event.key === "Home") {
        detachForUserUpwardGesture();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.clientX >= container.getBoundingClientRect().left + container.clientWidth) {
        detachForUserUpwardGesture();
      }
    };
    container.addEventListener("wheel", onWheel, { passive: true });
    container.addEventListener("touchstart", onTouchStart, { passive: true });
    container.addEventListener("touchmove", onTouchMove, { passive: true });
    container.addEventListener("keydown", onKeyDown);
    container.addEventListener("pointerdown", onPointerDown, { passive: true });
    return () => {
      container.removeEventListener("scroll", handleScrollPositionChange);
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("touchstart", onTouchStart);
      container.removeEventListener("touchmove", onTouchMove);
      container.removeEventListener("keydown", onKeyDown);
      container.removeEventListener("pointerdown", onPointerDown);
    };
  }, [messagesLength, loading, hasError, agentRunning, handleScrollPositionChange]);

  useEffect(() => {
    if (!agentRunning) setPromptAnchorActive(false);
  }, [agentRunning]);

  useLayoutEffect(() => {
    if (deferInitialScroll) return;
    if (messagesLength > 0) {
      if (pendingScrollToUserRef.current) {
        pendingScrollToUserRef.current = false;
        initialScrollDoneRef.current = true;
        scrollToBottom("auto");
      } else if (!initialScrollDoneRef.current) {
        initialScrollDoneRef.current = true;
        scrollToBottom("instant");
      } else if (!agentRunningRef.current && isNearBottomRef.current) {
        scrollToBottom("auto");
      }
    }
  }, [messagesLength, agentRunning, scrollToBottom, scrollUserMsgToTop, deferInitialScroll, agentRunningRef]);

  return {
    promptAnchorActive,
    setPromptAnchorActive,
    promptScrollRevision,
    setPromptScrollRevision,
    showScrollToBottom,
    scrollContainerRef,
    lastUserMsgRef,
    pendingScrollToUserRef,
    initialScrollDoneRef,
    isNearBottomRef,
    previousScrollTopRef,
    liveFollowFrameRef,
    scrollToBottom,
    scrollToMessage,
    scrollUserMsgToTop,
    cancelLiveFollowFrame,
  };
}
