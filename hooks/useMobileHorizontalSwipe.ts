"use client";

import { useEffect, useRef, type RefObject } from "react";

export interface UseMobileHorizontalSwipeOptions {
  containerRef: RefObject<HTMLElement | null>;
  direction: "left" | "right" | "either";
  enabled?: boolean;
  threshold?: number;
  dominantRatio?: number;
  allowOnButtons?: boolean;
  allowWideTouch?: boolean;
  shouldStart?: (event: TouchEvent) => boolean;
  getThreshold?: () => number;
  onSwipe: () => void;
}

export interface SwipeTargetCheckOptions {
  allowOnButtons?: boolean;
}

/** Check if device viewport is at or below mobile breakpoint (<= 640px) */
export function isMobileViewport(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia) {
    return window.matchMedia("(max-width: 640px)").matches;
  }
  return window.innerWidth <= 640;
}

/** Keep AppShell's gesture start region aligned with the original sidebar gesture. */
export function getNativeSidebarSwipeStartLimit(viewportWidth: number): number {
  return viewportWidth <= 640
    ? Math.max(280, viewportWidth * 0.85)
    : Math.min(580, viewportWidth * 0.75);
}

/** Check if target element is eligible for mobile swipe gestures */
export function isEligibleSwipeTarget(
  target: EventTarget | null,
  container: HTMLElement | null,
  options?: SwipeTargetCheckOptions
): boolean {
  const isHtmlTarget = target instanceof HTMLElement;
  const isSvgTarget = typeof SVGElement !== "undefined" && target instanceof SVGElement;
  if (!isHtmlTarget && !isSvgTarget) return false;

  // 1. Text selection active -> abort
  if (typeof window !== "undefined") {
    try {
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return false;
    } catch {}
  }

  // The gesture owner may itself be a dialog (the mobile navigator).
  // Nested/other dialogs still own their interactions.
  const dialog = target.closest("dialog, [role='dialog']");
  if (dialog && dialog !== container) return false;

  // 2. Input controls -> abort to preserve cursor/typing
  if (
    target.closest(
      "[role='separator'], [data-resize-handle], input, textarea, select, [contenteditable='true'], [data-pi-native-composer-host], .pi-enh-cursor-composer, .chat-input-container"
    )
  ) {
    return false;
  }

  // 3. Code blocks and tables -> abort to preserve code interaction
  if (target.closest("pre, code, table, .code-block, [data-code-block]")) {
    return false;
  }

  // 4. Buttons: abort by default in chat view, allow in navigation overlay
  if (!options?.allowOnButtons) {
    if (target.closest("button, [role='button']")) {
      return false;
    }
  }

  // 5. Elements with actual horizontal scroll capacity -> abort to preserve native horizontal scroll
  const docBody = typeof document !== "undefined" ? document.body : null;
  let cur: Element | null = target;
  while (cur && cur !== container && cur !== docBody) {
    if (cur instanceof HTMLElement && cur.scrollWidth > cur.clientWidth + 2) {
      try {
        const overflowX = window.getComputedStyle(cur).overflowX;
        if (overflowX === "auto" || overflowX === "scroll") {
          return false;
        }
      } catch {}
    }
    cur = cur.parentElement;
  }

  return true;
}

export interface SwipeEvalState {
  horizontalLocked: boolean;
  abandoned: boolean;
}

/**
 * Evaluate movement delta during touchmove.
 * Invariant: If vertical scroll is detected first, permanently abandon this gesture.
 */
export function evaluateSwipeMove(
  deltaX: number,
  deltaY: number,
  direction: "left" | "right" | "either",
  state: SwipeEvalState,
  options?: { dominantRatio?: number }
): SwipeEvalState {
  if (state.abandoned) {
    return { horizontalLocked: false, abandoned: true };
  }
  if (state.horizontalLocked) {
    return { horizontalLocked: true, abandoned: false };
  }

  const absX = Math.abs(deltaX);
  const absY = Math.abs(deltaY);
  const ratio = options?.dominantRatio ?? 1.3;

  // Vertical scroll detected first -> permanently abandon swipe
  if (absY >= 6 && absY > absX) {
    return { horizontalLocked: false, abandoned: true };
  }
  if (absY >= 8 && absY >= absX * 0.85) {
    return { horizontalLocked: false, abandoned: true };
  }

  // Check if horizontal movement matches target direction
  const directionMatches = direction === "either" ? deltaX !== 0 : direction === "left" ? deltaX < 0 : deltaX > 0;
  if (!directionMatches && absX >= 8) {
    return { horizontalLocked: false, abandoned: true };
  }

  // Horizontal movement dominates with at least 8px -> lock horizontal swipe
  if (directionMatches && absX >= 8 && absX >= absY * ratio) {
    return { horizontalLocked: true, abandoned: false };
  }

  return { horizontalLocked: false, abandoned: false };
}

/** Check if completed touch gesture satisfies all final swipe criteria */
export function isFinalSwipeValid(
  deltaX: number,
  deltaY: number,
  direction: "left" | "right" | "either",
  state: SwipeEvalState,
  options?: { threshold?: number; dominantRatio?: number }
): boolean {
  if (state.abandoned || !state.horizontalLocked) return false;

  const threshold = options?.threshold ?? 40;
  const ratio = options?.dominantRatio ?? 1.3;
  const absX = Math.abs(deltaX);
  const absY = Math.abs(deltaY);

  if (absX < threshold) return false;
  if (absX < absY * ratio) return false;

  return direction === "either" ? Math.abs(deltaX) >= threshold : direction === "left" ? deltaX <= -threshold : deltaX >= threshold;
}

/**
 * Reusable hook for mobile horizontal swipe gesture recognition (<= 640px).
 * - Binds native touchstart/move/end/cancel on the provided containerRef
 * - Invariant: touchmove has passive:false, calls preventDefault once horizontal locked
 * - Invariant: At least 40px distance, 1.3 horizontal-dominant ratio, vertical-first permanently abandons
 * - Invariant: Suppresses ghost clicks after a valid swipe without preventing legitimate clicks
 */
export function useMobileHorizontalSwipe({
  containerRef,
  direction,
  enabled = true,
  threshold = 40,
  dominantRatio = 1.3,
  allowOnButtons = false,
  allowWideTouch = false,
  shouldStart,
  getThreshold,
  onSwipe,
}: UseMobileHorizontalSwipeOptions) {
  const onSwipeRef = useRef(onSwipe);
  onSwipeRef.current = onSwipe;
  const shouldStartRef = useRef(shouldStart); shouldStartRef.current = shouldStart;
  const thresholdRef = useRef(getThreshold); thresholdRef.current = getThreshold;

  // 用时间戳抑制 click，替代 250ms timer（避免不必要的定时器泄漏）
  const suppressClickUntilRef = useRef(0);

  useEffect(() => {
    if (!enabled) return;

    const container = containerRef.current;
    if (!container) return;

    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let tracking = false;
    let activeTouchId: number | null = null;
    let contactContaminated = false;
    let state: SwipeEvalState = { horizontalLocked: false, abandoned: false };

    // Track multi-touch contact contamination throughout contact lifecycle.
    // Invariant: If >1 touches exist anywhere on the surface, mark contact contaminated
    // and abort swipe recognition until all contacts release (e.touches.length === 0).
    const handleGlobalTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        contactContaminated = true;
        if (tracking) {
          tracking = false;
          activeTouchId = null;
          state = { horizontalLocked: false, abandoned: true };
        }
      }
    };

    const handleGlobalTouchEnd = (e: TouchEvent) => {
      if (e.touches.length === 0) {
        if (contactContaminated) {
          contactContaminated = false;
        }
      }
    };

    const handleGlobalTouchCancel = (e: TouchEvent) => {
      if (tracking) {
        tracking = false;
        activeTouchId = null;
        state = { horizontalLocked: false, abandoned: true };
      }
      if (e.touches.length === 0) {
        contactContaminated = false;
      } else {
        contactContaminated = true;
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      // 正常随后 touchstart 立即恢复标志
      suppressClickUntilRef.current = 0;

      // Single-finger invariant: ignore multi-touch and contaminated contacts
      if (contactContaminated || e.touches.length !== 1) {
        contactContaminated = true;
        tracking = false;
        activeTouchId = null;
        state = { horizontalLocked: false, abandoned: true };
        return;
      }

      // Desktop / Wide screen invariant: do not interfere
      if ((!allowWideTouch && !isMobileViewport()) || shouldStartRef.current?.(e) === false) {
        tracking = false;
        activeTouchId = null;
        return;
      }

      const touch = e.touches[0];
      const target = touch.target;

      // Check element eligibility
      if (!isEligibleSwipeTarget(target, container, { allowOnButtons })) {
        tracking = false;
        activeTouchId = null;
        state = { horizontalLocked: false, abandoned: true };
        return;
      }

      startX = touch.clientX;
      startY = touch.clientY;
      startTime = Date.now();
      tracking = true;
      activeTouchId = touch.identifier;
      state = { horizontalLocked: false, abandoned: false };
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!tracking || state.abandoned || contactContaminated) return;

      if (e.touches.length !== 1) {
        contactContaminated = true;
        tracking = false;
        activeTouchId = null;
        state = { horizontalLocked: false, abandoned: true };
        return;
      }

      // Single-pointer identity: verify tracked touch
      let touch: Touch | null = null;
      for (let i = 0; i < e.touches.length; i++) {
        if (e.touches[i].identifier === activeTouchId) {
          touch = e.touches[i];
          break;
        }
      }
      if (!touch) {
        tracking = false;
        activeTouchId = null;
        state = { horizontalLocked: false, abandoned: true };
        return;
      }

      const deltaX = touch.clientX - startX;
      const deltaY = touch.clientY - startY;

      state = evaluateSwipeMove(deltaX, deltaY, direction, state, { dominantRatio });

      // 水平锁定后立即开始抑制 click，避免短 swipe 误点子元素
      if (state.horizontalLocked && !state.abandoned) {
        suppressClickUntilRef.current = Date.now() + 400;
        if (e.cancelable) {
          e.preventDefault();
        }
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (!tracking) return;
      const currentTouchId = activeTouchId;
      tracking = false;
      activeTouchId = null;

      if (state.abandoned || contactContaminated) return;

      // Invariant: Completed single-finger swipe must finish with zero remaining touches
      if (e.touches.length !== 0) {
        contactContaminated = true;
        return;
      }

      // Single-pointer identity: verify lifted touch matches original tracked touch
      let touch: Touch | null = null;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === currentTouchId) {
          touch = e.changedTouches[i];
          break;
        }
      }
      if (!touch) return;

      const deltaX = touch.clientX - startX;
      const deltaY = touch.clientY - startY;
      const elapsed = Date.now() - startTime;

      // Abort if long-press text selection occurred
      if (typeof window !== "undefined") {
        try {
          const sel = window.getSelection();
          if (sel && sel.toString().trim().length > 0) return;
        } catch {}
      }

      if (elapsed > 700) {
        // Exceeded reasonable swipe gesture duration
        return;
      }

      if (isFinalSwipeValid(deltaX, deltaY, direction, state, { threshold: thresholdRef.current?.() ?? threshold, dominantRatio })) {
        // 刷新抑制时间戳，持续抑制抬手后的 ghost click
        suppressClickUntilRef.current = Date.now() + 400;
        onSwipeRef.current();
      } else if (state.horizontalLocked && !state.abandoned) {
        // 水平锁定过但未达最终阈值，也短时间抑制可能产生的误点击
        suppressClickUntilRef.current = Date.now() + 400;
      }
    };

    const handleTouchCancel = (e: TouchEvent) => {
      tracking = false;
      activeTouchId = null;
      state = { horizontalLocked: false, abandoned: true };
      if (e.touches.length > 0) {
        contactContaminated = true;
      }
    };

    const handleClickCapture = (e: MouseEvent) => {
      if (Date.now() < suppressClickUntilRef.current) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    container.addEventListener("touchstart", handleTouchStart, { passive: true });
    container.addEventListener("touchmove", handleTouchMove, { passive: false });
    container.addEventListener("touchend", handleTouchEnd, { passive: true });
    container.addEventListener("touchcancel", handleTouchCancel, { passive: true });
    container.addEventListener("click", handleClickCapture, { capture: true });

    window.addEventListener("touchstart", handleGlobalTouchStart, { capture: true, passive: true });
    window.addEventListener("touchend", handleGlobalTouchEnd, { capture: true, passive: true });
    window.addEventListener("touchcancel", handleGlobalTouchCancel, { capture: true, passive: true });

    return () => {
      container.removeEventListener("touchstart", handleTouchStart);
      container.removeEventListener("touchmove", handleTouchMove);
      container.removeEventListener("touchend", handleTouchEnd);
      container.removeEventListener("touchcancel", handleTouchCancel);
      container.removeEventListener("click", handleClickCapture, { capture: true });

      window.removeEventListener("touchstart", handleGlobalTouchStart, { capture: true });
      window.removeEventListener("touchend", handleGlobalTouchEnd, { capture: true });
      window.removeEventListener("touchcancel", handleGlobalTouchCancel, { capture: true });
    };
  }, [containerRef, direction, enabled, threshold, dominantRatio, allowOnButtons, allowWideTouch]);
}
