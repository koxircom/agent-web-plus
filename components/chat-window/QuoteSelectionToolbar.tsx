"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ChatInput, type ChatInputHandle } from "../ChatInput";
import { useI18n } from "@/hooks/useI18n";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-preferences-store";
import { isMobileEnvironment } from "@/lib/native-composer-enhancements";
import { buildQuotedSelection } from "@/lib/quoted-selection";

export interface QuotedSelectionState {
  text: string;
  top: number;
  left: number;
  quickQuote: boolean;
  nativeQuote: boolean;
  sourceEntryId?: string;
}

export interface MessageSelectionSnapshot {
  text: string;
  range: Range;
  rect: DOMRect;
  sourceEntryId?: string;
}

/**
 * Ctrl+L quotes the current message selection. It is handled in-page on capture
 * so the browser default (focus address bar) is prevented where the host allows
 * page shortcuts; no visible shortcut hint is rendered on the toolbar.
 */
export function isQuoteSelectionShortcut(event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "keyCode">): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  return event.key?.toLowerCase() === "l" || event.code === "KeyL";
}

export function readMessageSelection(root: HTMLDivElement | null): MessageSelectionSnapshot | null {
  if (!root) return null;
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!selection || selection.isCollapsed || !range || !root.contains(range.commonAncestorContainer)) return null;
  const selectedElement = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
    ? range.commonAncestorContainer as Element
    : range.commonAncestorContainer.parentElement;
  if (selectedElement?.closest("input, textarea, [contenteditable='true'], .pi-enh-annotation-editor, .pi-enh-annotation-list")) return null;
  const text = selection.toString().trim();
  const rect = range.getBoundingClientRect();
  if (!text || (!rect.width && !rect.height)) return null;
  const ancestor = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
    ? range.commonAncestorContainer as Element
    : range.commonAncestorContainer.parentElement;
  const start = range.startContainer.nodeType === Node.ELEMENT_NODE
    ? range.startContainer as Element
    : range.startContainer.parentElement;
  const end = range.endContainer.nodeType === Node.ELEMENT_NODE
    ? range.endContainer as Element
    : range.endContainer.parentElement;
  const sourceEntryId = [ancestor, start, end]
    .map((element) => element?.closest<HTMLElement>("[data-message-role=\"assistant\"]")?.dataset.entryId)
    .find((entryId): entryId is string => Boolean(entryId));
  return { text, range: range.cloneRange(), rect, sourceEntryId };
}

export function useChatWindowMobileBlankTap({
  sessionId,
  newSessionDraftKey,
  isMobile,
  mobileNavigationOpen,
  onMobileNavigationOpenChange,
}: {
  sessionId?: string | null;
  newSessionDraftKey: string | null;
  isMobile: boolean;
  mobileNavigationOpen: boolean;
  onMobileNavigationOpenChange?: (open: boolean) => void;
}) {
  const closeMobileNavigation = useCallback(() => onMobileNavigationOpenChange?.(false), [onMobileNavigationOpenChange]);
  const blankTapRef = useRef<{ pointerId: number; x: number; y: number; at: number } | null>(null);
  const previousBlankTapRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const multiTouchContaminatedRef = useRef(false);
  const resetBlankTap = useCallback(() => {
    blankTapRef.current = null;
    previousBlankTapRef.current = null;
  }, []);
  useEffect(resetBlankTap, [sessionId, newSessionDraftKey, isMobile, resetBlankTap]);

  // Track multi-touch contact contamination throughout contact lifecycle.
  // Invariant: If >1 touches are detected anywhere on the surface, mark contaminated
  // and abort recognition until all contacts release (e.touches.length === 0).
  useEffect(() => {
    if (!isMobile) return;
    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        multiTouchContaminatedRef.current = true;
        resetBlankTap();
      }
    };
    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length === 0) {
        if (multiTouchContaminatedRef.current) {
          multiTouchContaminatedRef.current = false;
          resetBlankTap();
        }
      }
    };
    const handleTouchCancel = (e: TouchEvent) => {
      resetBlankTap();
      if (e.touches.length === 0) {
        multiTouchContaminatedRef.current = false;
      } else {
        multiTouchContaminatedRef.current = true;
      }
    };
    window.addEventListener("touchstart", handleTouchStart, { capture: true, passive: true });
    window.addEventListener("touchend", handleTouchEnd, { capture: true, passive: true });
    window.addEventListener("touchcancel", handleTouchCancel, { capture: true, passive: true });
    return () => {
      window.removeEventListener("touchstart", handleTouchStart, { capture: true });
      window.removeEventListener("touchend", handleTouchEnd, { capture: true });
      window.removeEventListener("touchcancel", handleTouchCancel, { capture: true });
    };
  }, [isMobile, resetBlankTap]);

  const isBlankNavigationTarget = (event: ReactPointerEvent<HTMLDivElement>) => {
    // Chromium may adjust touch targets toward nearby text/controls. Test the
    // physical point, so whitespace is distinguished from content itself.
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (!(target instanceof HTMLElement) || window.getSelection()?.toString().trim()) return false;
    return target.matches("[data-pi-native-scroll-owner], [data-chat-navigation-blank], [data-pi-native-message-column], [data-scroll-anchor]");
  };
  const handleBlankPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isMobile || mobileNavigationOpen || event.pointerType !== "touch" || !event.isPrimary || multiTouchContaminatedRef.current || !isBlankNavigationTarget(event)) {
      resetBlankTap();
      return;
    }
    blankTapRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp };
  };
  const handleBlankPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = blankTapRef.current;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) resetBlankTap();
  };
  const handleBlankPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = blankTapRef.current;
    blankTapRef.current = null;
    if (!start || start.pointerId !== event.pointerId || !event.isPrimary || multiTouchContaminatedRef.current || event.timeStamp - start.at > 300 || !isBlankNavigationTarget(event)
      || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) {
      previousBlankTapRef.current = null;
      return;
    }
    const previous = previousBlankTapRef.current;
    if (previous && event.timeStamp - previous.at <= 300 && Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= 24) {
      previousBlankTapRef.current = null;
      onMobileNavigationOpenChange?.(true);
    } else previousBlankTapRef.current = { x: event.clientX, y: event.clientY, at: event.timeStamp };
  };

  return {
    closeMobileNavigation,
    resetBlankTap,
    handleBlankPointerDown,
    handleBlankPointerMove,
    handleBlankPointerUp,
  };
}

export function useChatWindowQuoteAndSelection({
  sessionId,
  sessionIdRef,
  executionEngine,
  isCodexSession,
  quoteSelectionEnabled,
  bashRunning,
  isMobile,
  chatInputRef,
  messageContentRef,
  scrollContainerRef,
  unlockAudio,
  onAskInNewChat,
}: {
  sessionId?: string | null;
  unlockAudio?: () => void;
  sessionIdRef: RefObject<string | null>;
  executionEngine: "pi" | "codex" | "acp";
  isCodexSession: boolean;
  quoteSelectionEnabled: boolean;
  bashRunning: boolean;
  isMobile: boolean;
  chatInputRef?: RefObject<ChatInputHandle | null>;
  messageContentRef: RefObject<HTMLDivElement | null>;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  onAskInNewChat?: (prompt: string, sourceSessionId: string, sourceEntryId: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [quotedSelection, setQuotedSelection] = useState<{
    text: string;
    top: number;
    left: number;
    quickQuote: boolean;
    nativeQuote: boolean;
    sourceEntryId?: string;
  } | null>(null);
  const quotedRangeRef = useRef<Range | null>(null);
  const [quoteInputOpen, setQuoteInputOpen] = useState(false);
  const [quoteSubmitting, setQuoteSubmitting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const quotePopoverRef = useRef<HTMLDivElement | null>(null);
  const quoteChatInputRef = useRef<ChatInputHandle | null>(null);
  const quickQuoteToolbar = Boolean(quotedSelection?.quickQuote && !quoteInputOpen);
  const closeQuotedSelection = useCallback(() => {
    quotedRangeRef.current = null;
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pi-web:native-selection-change", { detail: null }));
    }
    setQuotedSelection(null);
    setQuoteInputOpen(false);
    setQuoteError(null);
  }, []);

  const closeQuotedSelectionRef = useRef(closeQuotedSelection);
  closeQuotedSelectionRef.current = closeQuotedSelection;
  useEffect(() => {
    const bridgeWindow = window as Window & {
      __PI_WEB_CLOSE_NATIVE_QUOTE_SELECTION__?: () => boolean;
    };
    const closeFromEnhancement = () => {
      if (!quotedRangeRef.current) return false;
      closeQuotedSelectionRef.current();
      return true;
    };
    bridgeWindow.__PI_WEB_CLOSE_NATIVE_QUOTE_SELECTION__ = closeFromEnhancement;
    return () => {
      if (bridgeWindow.__PI_WEB_CLOSE_NATIVE_QUOTE_SELECTION__ === closeFromEnhancement) {
        delete bridgeWindow.__PI_WEB_CLOSE_NATIVE_QUOTE_SELECTION__;
      }
    };
  }, []);

  useEffect(() => {
    void import("@/lib/native-user-message-reconcile")
      .then((m) => {
        m.installNativeUserReconcileBridge((id) => isEnhancementPluginEnabled(id));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!quoteSelectionEnabled) closeQuotedSelection();
  }, [quoteSelectionEnabled, closeQuotedSelection]);

  const captureQuotedSelection = useCallback(() => {
    if (quoteInputOpen) return;
    const clearSelection = () => {
      if (quotedRangeRef.current) closeQuotedSelection();
    };
    const quickQuote = isEnhancementPluginEnabled("quick-quote");
    if (!quickQuote && !quoteSelectionEnabled) {
      clearSelection();
      return;
    }
    const snapshot = readMessageSelection(messageContentRef.current);
    if (!snapshot) {
      clearSelection();
      return;
    }
    const { text, range: clonedRange, rect, sourceEntryId } = snapshot;
    quotedRangeRef.current = clonedRange;
    const detail = { text, range: clonedRange, rect, sourceEntryId };
    window.dispatchEvent(new CustomEvent("pi-web:native-selection-change", { detail }));
    setQuotedSelection({
      text,
      top: rect.top,
      left: rect.left + rect.width / 2,
      quickQuote,
      nativeQuote: quoteSelectionEnabled,
      sourceEntryId,
    });
  }, [quoteSelectionEnabled, quoteInputOpen, closeQuotedSelection]);

  useEffect(() => {
    // Do not measure or publish intermediate ranges while a pointer is held.
    // Coalesce completion events into one frame in this single selection owner.
    let activePointer: number | null = null;
    let selectionFrame: number | null = null;
    let selectionTimer: ReturnType<typeof setTimeout> | null = null;
    let isTouching = false;
    const isTouchEnv = window.matchMedia?.("(any-pointer: coarse)").matches || isMobile;
    const cancelSelectionFrame = () => {
      if (selectionFrame !== null) cancelAnimationFrame(selectionFrame);
      if (selectionTimer !== null) clearTimeout(selectionTimer);
      selectionFrame = null;
      selectionTimer = null;
    };
    const scheduleSelection = () => {
      // 触屏环境下：如果用户手指正按在屏幕上拖动手柄（isTouching === true），
      // 严禁触发任何 React 状态更新或 DOM 变动，确保 DOM 树绝对静止，
      // 彻底消除 Android Chrome 在手柄移动期间因 DOM 重绘将起始点（Anchor）向上跳选的缺陷。
      if (isTouchEnv) {
        if (isTouching || quoteInputOpen) return;
        cancelSelectionFrame();
        selectionTimer = setTimeout(() => {
          selectionTimer = null;
          if (!isTouching) captureQuotedSelection();
        }, 300);
        return;
      }
      if (activePointer !== null || quoteInputOpen) return;
      if (selectionFrame !== null) return;
      selectionFrame = requestAnimationFrame(() => {
        selectionFrame = null;
        captureQuotedSelection();
      });
    };
    const onTouchStart = (event: TouchEvent) => {
      if (event.target instanceof Node && quotePopoverRef.current?.contains(event.target)) return;
      isTouching = true;
      cancelSelectionFrame();
      // 手指触碰屏幕时平稳收起旧工具条，避免拖拽手柄期间悬挂遮挡或引发 DOM 变动
      if (!quoteInputOpen && quotedRangeRef.current) {
        closeQuotedSelection();
      }
    };
    const onTouchMove = () => {
      isTouching = true;
      cancelSelectionFrame();
    };
    const onTouchEnd = () => {
      isTouching = false;
      if (!quoteInputOpen) {
        cancelSelectionFrame();
        selectionTimer = setTimeout(() => {
          selectionTimer = null;
          if (!isTouching) captureQuotedSelection();
        }, 250);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0 || quoteInputOpen) return;
      // Preserve the selected range when operating the toolbar itself.
      if (event.target instanceof Node && quotePopoverRef.current?.contains(event.target)) return;
      activePointer = event.pointerId;
      cancelSelectionFrame();
    };
    const onPointerUp = (event: PointerEvent) => {
      if (activePointer !== null && event.pointerId !== activePointer) return;
      if (event.target instanceof Node && quotePopoverRef.current?.contains(event.target)) return;
      activePointer = null;
      scheduleSelection();
    };
    const cancelSelectionGesture = (event: Event) => {
      activePointer = null;
      cancelSelectionFrame();
      if (!quoteInputOpen && quotedRangeRef.current) closeQuotedSelection();
      if (event.type === "pointercancel" && isTouchEnv && !isTouching) scheduleSelection();
    };
    const onContextMenu = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("input, textarea, [contenteditable='true'], .pi-enh-annotation-editor, .pi-enh-annotation-list, .pi-enh-menu")) return;
      if (!quoteSelectionEnabled && !isEnhancementPluginEnabled("quick-quote")) return;
      const root = messageContentRef.current;
      const insideMessages = Boolean(root && event.target instanceof Node && root.contains(event.target));
      if (!insideMessages) return;
      const selection = window.getSelection();
      const hasSelection = Boolean(selection && !selection.isCollapsed && selection.toString().trim());
      if (!isTouchEnv && !hasSelection) return;
      // 仅在触屏或消息区有有效选区时屏蔽浏览器自带的原生选择工具条与 Touch to Search，保留桌面端普通右键菜单及其他区域右键
      event.preventDefault();
      if (hasSelection && !isTouching) scheduleSelection();
    };
    document.addEventListener("selectionchange", scheduleSelection);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("pointercancel", cancelSelectionGesture);
    document.addEventListener("contextmenu", onContextMenu, true);
    if (isTouchEnv) {
      document.addEventListener("touchstart", onTouchStart, { passive: true });
      document.addEventListener("touchmove", onTouchMove, { passive: true });
      document.addEventListener("touchend", onTouchEnd, { passive: true });
      document.addEventListener("touchcancel", onTouchEnd, { passive: true });
    }
    window.addEventListener("blur", cancelSelectionGesture);
    return () => {
      cancelSelectionFrame();
      document.removeEventListener("selectionchange", scheduleSelection);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointercancel", cancelSelectionGesture);
      document.removeEventListener("contextmenu", onContextMenu, true);
      if (isTouchEnv) {
        document.removeEventListener("touchstart", onTouchStart);
        document.removeEventListener("touchmove", onTouchMove);
        document.removeEventListener("touchend", onTouchEnd);
        document.removeEventListener("touchcancel", onTouchEnd);
      }
      window.removeEventListener("blur", cancelSelectionGesture);
    };
  }, [captureQuotedSelection, closeQuotedSelection, isMobile, quoteInputOpen, quoteSelectionEnabled]);

  useEffect(() => {
    if (!quoteInputOpen || !quotedSelection) return;
    quoteChatInputRef.current?.insertIfEmpty(buildQuotedSelection(
      quotedSelection.text,
      t("chat.quoteIntro"),
      t("chat.quoteQuestion"),
    ));
  }, [quoteInputOpen, quotedSelection, t]);

  useLayoutEffect(() => {
    const popover = quotePopoverRef.current;
    if (!popover || !quotedSelection) return;
    const viewport = window.visualViewport;
    const mobile = isMobileEnvironment() || isMobile;
    const range = quotedRangeRef.current;
    const position = () => {
      const rect = popover.getBoundingClientRect();
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportLeft = viewport?.offsetLeft ?? 0;
      const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);
      const viewportRight = viewportLeft + (viewport?.width ?? window.innerWidth);
      const anchor = range?.startContainer.isConnected ? range.getBoundingClientRect() : null;
      const selectionTop = anchor?.top ?? quotedSelection.top;
      const selectionBottom = anchor?.bottom ?? quotedSelection.top;
      const selectionLeft = anchor ? anchor.left + anchor.width / 2 : quotedSelection.left;
      let top: number;
      if (quoteInputOpen) {
        top = Math.max(viewportTop + 8, Math.min(quotedSelection.top, viewportBottom - rect.height - 8));
      } else if (mobile) {
        const composer = document.querySelector<HTMLElement>("textarea.chat-input-textarea");
        const maxBottom = Math.min(viewportBottom - 20, composer?.getBoundingClientRect().top ?? viewportBottom);
        // Leave room for Android's native drag handles below the range. The
        // previous 10px gap placed this toolbar directly on the lower handle.
        const handleClearance = 40;
        top = selectionBottom + handleClearance;
        if (top + rect.height > maxBottom) {
          const aboveNativeMenu = selectionTop - rect.height - 48;
          top = aboveNativeMenu >= viewportTop + 10 ? aboveNativeMenu
            : Math.max(viewportTop + 10, maxBottom - rect.height);
        }
      } else {
        top = selectionTop - rect.height - 8;
        if (top < viewportTop + 10) top = selectionBottom + 8;
      }
      const chatBounds = messageContentRef.current?.getBoundingClientRect();
      const margin = mobile ? 8 : 10;
      const minLeft = Math.max(viewportLeft + margin, (chatBounds?.left ?? viewportLeft) + margin);
      const maxLeft = Math.max(minLeft, Math.min(viewportRight - rect.width - margin, (chatBounds?.right ?? viewportRight) - rect.width - margin));
      const desiredLeft = quoteInputOpen ? quotedSelection.left - rect.width / 2 : selectionLeft - rect.width / 2;
      const left = Math.max(minLeft, Math.min(maxLeft, desiredLeft));
      popover.style.top = `${Math.round(Math.max(viewportTop + 8, Math.min(viewportBottom - rect.height - 8, top)))}px`;
      popover.style.left = `${Math.round(left)}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(popover);
    window.addEventListener("resize", position);
    viewport?.addEventListener("resize", position);
    viewport?.addEventListener("scroll", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      viewport?.removeEventListener("resize", position);
      viewport?.removeEventListener("scroll", position);
    };
  }, [quotedSelection, quoteInputOpen, quoteError, isMobile]);

  useEffect(() => {
    if (!quotedSelection) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (!quoteSubmitting) closeQuotedSelection();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [quotedSelection, quoteInputOpen, quoteSubmitting, closeQuotedSelection]);

  const askSelectionHere = useCallback(() => {
    if (!quotedSelection) return;
    chatInputRef?.current?.insertText(buildQuotedSelection(
      quotedSelection.text,
      t("chat.quoteIntro"),
      t("chat.quoteQuestion"),
    ));
    window.getSelection()?.removeAllRanges();
    closeQuotedSelection();
  }, [chatInputRef, quotedSelection, closeQuotedSelection, t]);

  const runQuickQuoteAction = useCallback((action: "copy" | "quote") => {
    if (!quotedSelection) return;
    const range = quotedRangeRef.current;
    const rect = range?.startContainer.isConnected ? range.getBoundingClientRect() : null;
    window.dispatchEvent(new CustomEvent("pi-web:native-selection-action", {
      detail: { action, text: quotedSelection.text, range, rect },
    }));
    closeQuotedSelection();
  }, [quotedSelection, closeQuotedSelection]);

  const quoteSelectionFromKeyboard = useCallback((event: KeyboardEvent) => {
    if (!isQuoteSelectionShortcut(event) || quoteInputOpen) return false;
    const quickQuote = isEnhancementPluginEnabled("quick-quote");
    if (!quickQuote && !quoteSelectionEnabled) return false;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.("input, textarea, [contenteditable='true'], .pi-enh-annotation-editor, .pi-enh-annotation-list, dialog[open], .settings-dialog-backdrop, .pi-enh-modal-backdrop")) return false;
    if (document.querySelector('dialog[open], .settings-dialog-backdrop, .pi-enh-modal-backdrop')) return false;
    const snapshot = readMessageSelection(messageContentRef.current);
    if (!snapshot) return false;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    if (quickQuote) {
      window.dispatchEvent(new CustomEvent("pi-web:native-selection-action", {
        detail: { action: "quote", text: snapshot.text, range: snapshot.range, rect: snapshot.rect },
      }));
      closeQuotedSelection();
    } else {
      chatInputRef?.current?.insertText(buildQuotedSelection(
        snapshot.text,
        t("chat.quoteIntro"),
        t("chat.quoteQuestion"),
      ));
      window.getSelection()?.removeAllRanges();
      closeQuotedSelection();
    }
    return true;
  }, [chatInputRef, closeQuotedSelection, messageContentRef, quoteInputOpen, quoteSelectionEnabled, t]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      quoteSelectionFromKeyboard(event);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [quoteSelectionFromKeyboard]);

  const askSelectionInNewChat = useCallback(async (prompt: string) => {
    const sourceSessionId = sessionIdRef.current ?? sessionId;
    if (quoteSubmitting || !prompt.trim() || !quotedSelection?.sourceEntryId || !sourceSessionId || !onAskInNewChat || isCodexSession || executionEngine === "acp" || sourceSessionId.startsWith("acp:")) return;
    setQuoteSubmitting(true);
    setQuoteError(null);
    unlockAudio?.();
    try {
      await onAskInNewChat(
        prompt,
        sourceSessionId,
        quotedSelection.sourceEntryId,
      );
      closeQuotedSelection();
    } catch (error) {
      quoteChatInputRef.current?.restoreSubmission(prompt);
      setQuoteError(error instanceof Error ? error.message : String(error));
    } finally {
      setQuoteSubmitting(false);
    }
  }, [onAskInNewChat, quotedSelection, quoteSubmitting, sessionId, sessionIdRef, closeQuotedSelection, unlockAudio, isCodexSession, executionEngine]);


  return {
    quotedSelection,
    quoteInputOpen,
    setQuoteInputOpen,
    quoteSubmitting,
    quoteError,
    quotePopoverRef,
    quoteChatInputRef,
    quickQuoteToolbar,
    closeQuotedSelection,
    askSelectionHere,
    runQuickQuoteAction,
    askSelectionInNewChat,
  };
}

export function QuoteSelectionToolbar({
  quotedSelection,
  quoteInputOpen,
  quoteSubmitting,
  quoteError,
  quotePopoverRef,
  quoteChatInputRef,
  quickQuoteToolbar,
  bashRunning,
  isCodexSession,
  isAcpSession = false,
  hasAskInNewChat,
  onSetQuoteInputOpen,
  onCloseQuotedSelection,
  onAskSelectionHere,
  onRunQuickQuoteAction,
  onAskSelectionInNewChat,
}: {
  quotedSelection: QuotedSelectionState | null;
  quoteInputOpen: boolean;
  quoteSubmitting: boolean;
  quoteError: string | null;
  quotePopoverRef: RefObject<HTMLDivElement | null>;
  quoteChatInputRef: RefObject<ChatInputHandle | null>;
  quickQuoteToolbar: boolean;
  bashRunning: boolean;
  isCodexSession: boolean;
  isAcpSession?: boolean;
  hasAskInNewChat: boolean;
  onSetQuoteInputOpen: (open: boolean) => void;
  onCloseQuotedSelection: () => void;
  onAskSelectionHere: () => void;
  onRunQuickQuoteAction: (action: "copy" | "quote") => void;
  onAskSelectionInNewChat: (prompt: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const onAskInNewChat = hasAskInNewChat;
  const setQuoteInputOpen = onSetQuoteInputOpen;
  const closeQuotedSelection = onCloseQuotedSelection;
  const askSelectionHere = onAskSelectionHere;
  const runQuickQuoteAction = onRunQuickQuoteAction;
  const askSelectionInNewChat = onAskSelectionInNewChat;
  if (!quotedSelection || (!quotedSelection.nativeQuote && !quotedSelection.quickQuote)) {
    return null;
  }
  return createPortal(
        <div
          ref={quotePopoverRef}
          className="pi-enh-quote-bar"
          data-pi-native-selection-toolbar="true"
          role={quoteInputOpen ? "dialog" : "toolbar"}
          aria-label={t(quoteInputOpen ? "chat.newQuoteChat" : "chat.askSelection")}
          style={{
            position: "fixed",
            top: quotedSelection.top,
            left: quotedSelection.left,
            zIndex: 260,
            ...(quickQuoteToolbar ? {
              maxWidth: "calc(100vw - 16px)",
              maxHeight: "calc(var(--app-viewport-height, 100dvh) - 16px)",
              overflowY: "auto" as const,
            } : {
              display: "flex",
              flexWrap: "wrap" as const,
              gap: 3,
              width: quoteInputOpen ? "min(420px, calc(100vw - 16px))" : undefined,
              maxWidth: "calc(100vw - 16px)",
              maxHeight: "calc(var(--app-viewport-height, 100dvh) - 16px)",
              overflowY: "auto" as const,
              padding: quoteInputOpen ? 12 : 3,
              border: "1px solid var(--border)",
              borderRadius: 6,
              background: "var(--bg)",
              boxShadow: "0 2px 10px rgba(0,0,0,0.12)",
            }),
          }}
        >
          {quoteInputOpen ? (
            <fieldset
              disabled={quoteSubmitting}
              aria-busy={quoteSubmitting}
              style={{ width: "100%", minWidth: 0, margin: 0, padding: 0, border: "none", display: "flex", flexDirection: "column", gap: 10 }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 12, fontWeight: 600 }}>{t("chat.askInNewChat")}</span>
                <button type="button" className="file-viewer-icon-button" title={t("i18n.close")} aria-label={t("i18n.close")} disabled={quoteSubmitting} onClick={closeQuotedSelection} style={{ border: "none" }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
                </button>
              </div>
              <ChatInput
                ref={quoteChatInputRef}
                compact
                onSend={askSelectionInNewChat}
                onAbort={closeQuotedSelection}
                isStreaming={false}
              />
              {quoteError && <div role="alert" style={{ color: "#dc2626", fontSize: 12, overflowWrap: "anywhere" }}>{quoteError}</div>}
            </fieldset>
          ) : <>
            {quotedSelection.quickQuote && (
              <>
                <button
                  type="button"
                  className="pi-enh-quote-copy-btn"
                  title="复制选中文本到剪贴板"
                  aria-label="复制选中文本"
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => runQuickQuoteAction("copy")}
                >复制</button>
                <div className="pi-enh-quote-divider" />
                <button
                  type="button"
                  className="pi-enh-quote-btn"
                  title="打开引用注释编辑框"
                  aria-label="添加引用注释"
                  aria-keyshortcuts="Control+L"
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => runQuickQuoteAction("quote")}
                >引用</button>
              </>
            )}
            {quotedSelection.quickQuote && quotedSelection.nativeQuote && <div className="pi-enh-quote-divider" />}
            {quotedSelection.nativeQuote && (
              <button
                type="button"
                className="file-viewer-icon-button pi-enh-quote-btn"
                title={t("chat.askInCurrent")}
                aria-label={t("chat.askInCurrent")}
                onPointerDown={(event) => event.preventDefault()}
                onClick={askSelectionHere}
                style={{ width: "auto", height: 35, flex: "0 0 auto", gap: 5, padding: "0 10px", border: "none", fontSize: 12, fontWeight: 500 }}
              >
                <span aria-hidden="true" style={{ fontSize: 15 }}>@</span>
                <span>{t("chat.askInCurrent")}</span>
              </button>
            )}
            {quotedSelection.nativeQuote && onAskInNewChat && !isCodexSession && !isAcpSession && quotedSelection.sourceEntryId && !bashRunning && (
              <button
                type="button"
                className="file-viewer-icon-button pi-enh-quote-btn"
                title={t("chat.askInNewChat")}
                aria-label={t("chat.askInNewChat")}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => { setQuoteInputOpen(true); window.getSelection()?.removeAllRanges(); }}
                style={{ width: "auto", height: 35, flex: "0 0 auto", gap: 5, padding: "0 10px", border: "none", fontSize: 12, fontWeight: 500 }}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 3v12M18 9a9 9 0 0 1-9 9" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" />
                </svg>
                <span>{t("chat.askInNewChat")}</span>
              </button>
            )}
          </>}
        </div>,
    document.body,
  );
}
