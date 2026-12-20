"use client";

import { useEffect, type RefObject } from "react";

export interface UseLiquidGlassMenuOptions {
  /** Whether the menu/panel is currently mounted and visible. */
  open: boolean;
  /** The frosted-glass panel element that receives the damped Y float (`--awp-lg-dy`). */
  panelRef: RefObject<HTMLElement | null>;
  /** Optional scroll/list container holding the interactive rows (defaults to `panelRef`). */
  listRef?: RefObject<HTMLElement | null>;
  /** CSS selector matching interactive menu rows/tabs for the sliding highlight pill. */
  itemSelector?: string;
  /** CSS selector matching the currently selected/active row. */
  selectedSelector?: string;
  /** Maximum damped Y float amplitude in px (`0` disables panel float, e.g. for modals). Default: `8`. */
  floatAmplitude?: number;
  /** Extra dependency key (e.g. filter string or active section id) to re-sync pill position. */
  syncKey?: string | number;
}

const DEFAULT_ITEM_SELECTOR =
  '[role="option"]:not(:disabled):not([aria-disabled="true"]), [role="menuitem"]:not(:disabled):not([aria-disabled="true"]), [role="menuitemradio"]:not(:disabled):not([aria-disabled="true"]), [role="menuitemcheckbox"]:not(:disabled):not([aria-disabled="true"]), .sidebar-menu-item:not(:disabled), .pi-native-session-menu-item:not(:disabled), .settings-section-tab:not(:disabled)';

const DEFAULT_SELECTED_SELECTOR =
  '[aria-selected="true"], [aria-checked="true"], [aria-current="page"], .is-checked, .is-active';

const PANEL_EDGE_SAFE_MARGIN = 12;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Wires liquid-glass menu ergonomics directly onto a frosted glass panel:
 * 1. Damped +/-8px Y float (`--awp-lg-dy`) following pointer movement on the panel itself.
 * 2. Single shared sliding highlight pill (`.awp-lg-pill`) that snaps to the selected item
 *    with `transition: none` on open (preventing fly-in/ghosting) and glides smoothly at 330ms
 *    on subsequent hover/focus interactions.
 */
export function useLiquidGlassMenu({
  open,
  panelRef,
  listRef,
  itemSelector = DEFAULT_ITEM_SELECTOR,
  selectedSelector = DEFAULT_SELECTED_SELECTOR,
  floatAmplitude = 8,
  syncKey,
}: UseLiquidGlassMenuOptions): void {
  useEffect(() => {
    if (!open) return;
    const panelEl = panelRef.current;
    if (!panelEl) return;
    const listEl = listRef?.current ?? panelEl;
    const reduced = prefersReducedMotion();

    panelEl.setAttribute("data-awp-lg-ready", "true");
    listEl.setAttribute("data-awp-lg-list", "true");

    // Ensure list container can anchor the absolute sliding pill.
    const computedPos = window.getComputedStyle(listEl).position;
    let addedRelative = false;
    if (computedPos === "static") {
      listEl.style.position = "relative";
      addedRelative = true;
    }

    // Create or reuse single shared pill inside listEl.
    let pill = listEl.querySelector<HTMLSpanElement>(":scope > .awp-lg-pill");
    let createdPill = false;
    if (!pill) {
      pill = document.createElement("span");
      pill.className = "awp-lg-pill";
      pill.setAttribute("aria-hidden", "true");
      listEl.insertBefore(pill, listEl.firstChild);
      createdPill = true;
    }

    let rafEnableTransition = 0;
    let rafDragUpdate = 0;
    let rafAutoScroll = 0;
    let holdTimer = 0;
    let leaveResetTimer = 0;
    let hoveredItem: HTMLElement | null = null;
    let activeScrubItem: HTMLElement | null = null;
    let downItem: HTMLElement | null = null;
    let downPoint: { clientX: number; clientY: number } | null = null;
    let appliedDy = 0;
    let isScrubbing = false;
    let pendingPointer: { clientX: number; clientY: number } | null = null;
    let suppressNextClickTarget: HTMLElement | null = null;
    let suppressNextClickUntil = 0;

    const HOLD_TO_SCRUB_MS = 90;
    const LEAVE_RESET_MS = 180;
    const HOLD_SLOP_PX = 8;
    const EDGE_SCROLL_ZONE_PX = 28;
    const EDGE_SCROLL_STEP_PX = 4.5;

    const isListScrollable = (): boolean => listEl.scrollHeight > listEl.clientHeight + 2;
    const prevTouchAction = listEl.style.touchAction;
    const syncTouchAction = () => {
      listEl.style.touchAction = isListScrollable() ? "pan-y" : "none";
    };
    syncTouchAction();

    const clearHoldTimer = () => {
      if (holdTimer) {
        window.clearTimeout(holdTimer);
        holdTimer = 0;
      }
    };

    const clearLeaveReset = () => {
      if (leaveResetTimer) {
        window.clearTimeout(leaveResetTimer);
        leaveResetTimer = 0;
      }
    };

    const isKeyboardFocus = (el: HTMLElement): boolean => {
      try {
        return typeof el.matches === "function" ? el.matches(":focus-visible") : true;
      } catch {
        return true;
      }
    };

    const stopAutoScroll = () => {
      if (rafAutoScroll) {
        cancelAnimationFrame(rafAutoScroll);
        rafAutoScroll = 0;
      }
    };

    const setScrubbing = (active: boolean) => {
      isScrubbing = active;
      if (active) {
        panelEl.setAttribute("data-awp-lg-scrubbing", "true");
        panelEl.setAttribute("data-awp-lg-dragging", "true");
        listEl.setAttribute("data-awp-lg-scrubbing", "true");
        listEl.setAttribute("data-awp-lg-dragging", "true");
      } else {
        panelEl.removeAttribute("data-awp-lg-scrubbing");
        panelEl.removeAttribute("data-awp-lg-dragging");
        listEl.removeAttribute("data-awp-lg-scrubbing");
        listEl.removeAttribute("data-awp-lg-dragging");
        stopAutoScroll();
      }
    };

    const placePill = (target: HTMLElement | null, immediate: boolean) => {
      if (!pill) return;
      if (!target || !listEl.contains(target) || target.classList.contains("is-confirming")) {
        pill.style.opacity = "0";
        return;
      }
      const listRect = listEl.getBoundingClientRect();
      const itemRect = target.getBoundingClientRect();
      if (itemRect.width <= 0 || itemRect.height <= 0) {
        pill.style.opacity = "0";
        return;
      }
      const scaleX = listEl.offsetWidth > 0 ? listRect.width / listEl.offsetWidth : 1;
      const scaleY = listEl.offsetHeight > 0 ? listRect.height / listEl.offsetHeight : 1;
      const safeScaleX = Number.isFinite(scaleX) && scaleX > 0.1 ? scaleX : 1;
      const safeScaleY = Number.isFinite(scaleY) && scaleY > 0.1 ? scaleY : 1;
      const top = Math.round((itemRect.top - listRect.top) / safeScaleY - listEl.clientTop + listEl.scrollTop);
      const left = Math.round((itemRect.left - listRect.left) / safeScaleX - listEl.clientLeft + listEl.scrollLeft);
      const width = Math.round(itemRect.width / safeScaleX);
      const height = Math.round(itemRect.height / safeScaleY);

      if (immediate) {
        pill.style.transition = "none";
      } else {
        // Keep the subtle sliding hover highlight flowing smoothly even when OS
        // reduced-motion disables panel parallax float (common on Windows).
        pill.style.transition = "";
      }
      pill.dataset.awpPlaced = "1";
      pill.style.width = `${width}px`;
      pill.style.height = `${height}px`;
      pill.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      pill.style.opacity = "1";

      if (immediate) {
        // Commit immediate snap without fly-in from (0,0), then re-enable CSS glide next frame.
        void pill.offsetHeight;
        cancelAnimationFrame(rafEnableTransition);
        rafEnableTransition = requestAnimationFrame(() => {
          if (pill) pill.style.transition = "";
        });
      }
    };

    const findSelected = (): HTMLElement | null => {
      // Prioritize explicit checked/selected attributes before generic active classes
      const prioritySelectors = [
        '[aria-checked="true"]',
        '[aria-selected="true"]',
        '[aria-current="page"]',
        selectedSelector,
      ];
      for (const sel of prioritySelectors) {
        const candidates = listEl.querySelectorAll<HTMLElement>(sel);
        for (const el of candidates) {
          if (el.matches(itemSelector)) return el;
          const parent = el.closest<HTMLElement>(itemSelector);
          if (parent && listEl.contains(parent)) return parent;
        }
      }
      return null;
    };

    // Initial snap to selected row on open (zero transition on first frame + next frame re-sync).
    placePill(findSelected(), true);
    const rafResync = requestAnimationFrame(() => {
      syncTouchAction();
      if (!hoveredItem) placePill(findSelected(), true);
    });

    // Pointer hover, fluid scrub-to-select, & keyboard focus tracking for the single shared pill.
    const resolveItem = (target: EventTarget | null): HTMLElement | null => {
      if (!(target instanceof Element)) return null;
      // Never scrub/select filter inputs, textareas, or non-selectable headers.
      if (target.closest("input, textarea, select, [contenteditable='true']")) return null;
      const matched = target.closest<HTMLElement>(itemSelector);
      if (!matched || !listEl.contains(matched)) return null;
      if (matched.hasAttribute("disabled") || matched.getAttribute("aria-disabled") === "true") return null;
      return matched;
    };

    const resolveItemAtPoint = (clientX: number, clientY: number): HTMLElement | null => {
      const hit = document.elementFromPoint(clientX, clientY);
      return resolveItem(hit);
    };

    const updateHovered = (item: HTMLElement | null, immediate = false) => {
      if (item) clearLeaveReset();
      if (item && item !== hoveredItem) {
        const firstShow = hoveredItem === null && pill?.dataset.awpPlaced !== "1";
        hoveredItem = item;
        placePill(item, immediate || firstShow);
      }
    };

    const updatePanelNudge = (clientY: number, scrubbing: boolean) => {
      if (floatAmplitude <= 0 || reduced) return;
      const rect = panelEl.getBoundingClientRect();
      if (rect.height <= 0) return;
      const rawNorm = ((clientY - rect.top) / rect.height) * 2 - 1;
      const clamped = Math.max(-1, Math.min(1, rawNorm));
      const amp = floatAmplitude;
      let dy = Math.round(clamped * amp * 10) / 10;
      // Never let the damped float push a viewport-clamped panel past its safe edge.
      const viewport = window.visualViewport;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);
      const baseTop = rect.top - appliedDy;
      const baseBottom = rect.bottom - appliedDy;
      const minDy = viewportTop + PANEL_EDGE_SAFE_MARGIN - baseTop;
      const maxDy = viewportBottom - PANEL_EDGE_SAFE_MARGIN - baseBottom;
      const lower = Math.max(-amp, minDy);
      const upper = Math.min(amp, maxDy);
      dy = lower <= upper ? Math.max(lower, Math.min(upper, dy)) : 0;
      appliedDy = dy;
      panelEl.style.setProperty("--awp-lg-dy", `${dy}px`);
    };

    const tickAutoScroll = () => {
      rafAutoScroll = 0;
      if (!isScrubbing || !pendingPointer || !isListScrollable()) return;
      const rect = listEl.getBoundingClientRect();
      const { clientX, clientY } = pendingPointer;
      let delta = 0;
      if (clientY < rect.top + EDGE_SCROLL_ZONE_PX) {
        delta = -EDGE_SCROLL_STEP_PX;
      } else if (clientY > rect.bottom - EDGE_SCROLL_ZONE_PX) {
        delta = EDGE_SCROLL_STEP_PX;
      }
      if (delta !== 0) {
        const before = listEl.scrollTop;
        listEl.scrollTop = before + delta;
        if (listEl.scrollTop !== before) {
          const hit = resolveItemAtPoint(clientX, clientY);
          if (hit) {
            activeScrubItem = hit;
            updateHovered(hit, false);
          }
          rafAutoScroll = requestAnimationFrame(tickAutoScroll);
        }
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      syncTouchAction();
      if (event.button !== 0 && event.pointerType !== "touch" && event.pointerType !== "pen") return;
      const targetItem = resolveItemAtPoint(event.clientX, event.clientY) ?? resolveItem(event.target);
      if (!targetItem) return;

      downItem = targetItem;
      downPoint = { clientX: event.clientX, clientY: event.clientY };
      pendingPointer = { clientX: event.clientX, clientY: event.clientY };

      if (!isListScrollable() && (event.pointerType === "touch" || event.pointerType === "pen")) {
        // Non-scrollable short menu (e.g. ThinkingSelector): enter fluid scrub mode immediately.
        setScrubbing(true);
        activeScrubItem = targetItem;
        updateHovered(targetItem, false);
        updatePanelNudge(event.clientY, true);
      } else if (isListScrollable() && (event.pointerType === "touch" || event.pointerType === "pen")) {
        // Scrollable menu (e.g. ModelSelector): press-and-hold 120ms enters scrub mode; quick swipe scrolls!
        clearHoldTimer();
        holdTimer = window.setTimeout(() => {
          holdTimer = 0;
          if (!downPoint) return;
          setScrubbing(true);
          const hit = resolveItemAtPoint(downPoint.clientX, downPoint.clientY) ?? downItem;
          if (hit) {
            activeScrubItem = hit;
            updateHovered(hit, false);
            updatePanelNudge(downPoint.clientY, true);
          }
        }, HOLD_TO_SCRUB_MS);
      }
    };

    const onPointerOver = (event: PointerEvent) => {
      if (isScrubbing) return;
      updateHovered(resolveItem(event.target), false);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (downPoint && holdTimer && !isScrubbing) {
        const dx = event.clientX - downPoint.clientX;
        const dy = event.clientY - downPoint.clientY;
        // Keep the damped vertical panel float responsive immediately on touch drag.
        if (event.pointerType === "touch" || event.pointerType === "pen") {
          updatePanelNudge(event.clientY, true);
        }
        if (Math.hypot(dx, dy) > HOLD_SLOP_PX) {
          // User started a quick scroll swipe before hold timer completed: cancel scrub, let native scroll win.
          clearHoldTimer();
          downPoint = null;
          downItem = null;
        } else {
          pendingPointer = { clientX: event.clientX, clientY: event.clientY };
        }
        return;
      }

      if (isScrubbing) {
        pendingPointer = { clientX: event.clientX, clientY: event.clientY };
        if (!rafDragUpdate) {
          rafDragUpdate = requestAnimationFrame(() => {
            rafDragUpdate = 0;
            const pt = pendingPointer;
            if (!pt) return;
            const hit = resolveItemAtPoint(pt.clientX, pt.clientY);
            if (hit) {
              activeScrubItem = hit;
              updateHovered(hit, false);
            } else {
              activeScrubItem = null;
            }
            updatePanelNudge(pt.clientY, true);
            if (isListScrollable() && !rafAutoScroll) {
              rafAutoScroll = requestAnimationFrame(tickAutoScroll);
            }
          });
        }
        return;
      }

      updateHovered(resolveItem(event.target), false);
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!isScrubbing) return;
      // Lock scrolling while actively scrubbing a scrollable menu so the finger glides cleanly over rows.
      if (event.cancelable) event.preventDefault();
    };

    const onClickCapture = (event: MouseEvent) => {
      if (suppressNextClickTarget && Date.now() < suppressNextClickUntil) {
        const target = event.target instanceof Element ? event.target : null;
        if (target && (target === suppressNextClickTarget || suppressNextClickTarget.contains(target))) {
          // Prevent duplicate activation when browser synthesizes a click right after our pointerup commit.
          event.preventDefault();
          event.stopPropagation();
          suppressNextClickTarget = null;
          suppressNextClickUntil = 0;
        }
      }
    };

    const commitOrCancelScrub = (commit: boolean, event?: PointerEvent) => {
      clearHoldTimer();
      const wasScrubbing = isScrubbing;
      const hitAtRelease =
        wasScrubbing && commit && event
          ? resolveItemAtPoint(event.clientX, event.clientY) ?? activeScrubItem
          : activeScrubItem;

      cancelAnimationFrame(rafDragUpdate);
      rafDragUpdate = 0;
      setScrubbing(false);
      downPoint = null;
      downItem = null;
      pendingPointer = null;
      activeScrubItem = null;

      if (floatAmplitude > 0 && !reduced) {
        appliedDy = 0;
        panelEl.style.setProperty("--awp-lg-dy", "0px");
      }

      if (wasScrubbing && commit && hitAtRelease) {
        // Commit & select the exact item under the finger FIRST (so our own capture
        // listener doesn't swallow the programmatic click!), THEN arm suppression
        // so only the browser's delayed synthetic click is deduplicated.
        suppressNextClickTarget = null;
        suppressNextClickUntil = 0;
        hitAtRelease.click();
        suppressNextClickTarget = hitAtRelease;
        suppressNextClickUntil = Date.now() + 450;
        return;
      }

      if (wasScrubbing && !commit) {
        hoveredItem = null;
        placePill(findSelected(), false);
      }
    };

    const onPointerUp = (event: PointerEvent) => {
      commitOrCancelScrub(true, event);
    };

    const onPointerCancel = () => {
      commitOrCancelScrub(false);
    };

    const onFocusIn = (event: FocusEvent) => {
      if (isScrubbing) return;
      const item = resolveItem(event.target);
      if (!item) return;
      // Ignore non-keyboard programmatic refocus (e.g. submenu hover-close) so the pill
      // never jumps to the first row while the pointer is hovering elsewhere or outside.
      if (!isKeyboardFocus(item) && hoveredItem !== item) return;
      clearLeaveReset();
      hoveredItem = item;
      placePill(item, false);
    };

    const onListLeave = () => {
      if (isScrubbing) return;
      clearLeaveReset();
      hoveredItem = null;
      const selected = findSelected();
      placePill(selected, false);
      if (!selected && pill) {
        leaveResetTimer = window.setTimeout(() => {
          leaveResetTimer = 0;
          if (!hoveredItem && !findSelected() && pill) {
            delete pill.dataset.awpPlaced;
          }
        }, LEAVE_RESET_MS);
      }
    };

    listEl.addEventListener("pointerdown", onPointerDown, { passive: true });
    listEl.addEventListener("pointerover", onPointerOver);
    listEl.addEventListener("pointermove", onPointerMove, { passive: true });
    listEl.addEventListener("pointerup", onPointerUp, { passive: true });
    listEl.addEventListener("pointercancel", onPointerCancel, { passive: true });
    listEl.addEventListener("touchmove", onTouchMove, { passive: false });
    listEl.addEventListener("click", onClickCapture, true);
    listEl.addEventListener("focusin", onFocusIn);
    listEl.addEventListener("pointerleave", onListLeave);

    // Damped +/-8px Y float on the frosted panel itself (gentle +/-5px during active scrub).
    let onPanelPointerMove: ((e: PointerEvent) => void) | null = null;
    let onPanelPointerReset: (() => void) | null = null;

    if (floatAmplitude > 0 && !reduced) {
      appliedDy = 0;
      panelEl.style.setProperty("--awp-lg-dy", "0px");
      onPanelPointerMove = (event: PointerEvent) => {
        updatePanelNudge(event.clientY, isScrubbing);
      };
      onPanelPointerReset = () => {
        if (!isScrubbing) {
          appliedDy = 0;
          panelEl.style.setProperty("--awp-lg-dy", "0px");
        }
      };
      panelEl.addEventListener("pointermove", onPanelPointerMove, { passive: true });
      panelEl.addEventListener("pointerleave", onPanelPointerReset);
      panelEl.addEventListener("pointerup", onPanelPointerReset);
      panelEl.addEventListener("pointercancel", onPanelPointerReset);
    }

    return () => {
      clearHoldTimer();
      clearLeaveReset();
      stopAutoScroll();
      cancelAnimationFrame(rafEnableTransition);
      cancelAnimationFrame(rafResync);
      cancelAnimationFrame(rafDragUpdate);
      setScrubbing(false);
      listEl.style.touchAction = prevTouchAction;
      listEl.removeEventListener("pointerdown", onPointerDown);
      listEl.removeEventListener("pointerover", onPointerOver);
      listEl.removeEventListener("pointermove", onPointerMove);
      listEl.removeEventListener("pointerup", onPointerUp);
      listEl.removeEventListener("pointercancel", onPointerCancel);
      listEl.removeEventListener("touchmove", onTouchMove);
      listEl.removeEventListener("click", onClickCapture, true);
      listEl.removeEventListener("focusin", onFocusIn);
      listEl.removeEventListener("pointerleave", onListLeave);
      if (onPanelPointerMove) {
        panelEl.removeEventListener("pointermove", onPanelPointerMove);
      }
      if (onPanelPointerReset) {
        panelEl.removeEventListener("pointerleave", onPanelPointerReset);
        panelEl.removeEventListener("pointerup", onPanelPointerReset);
        panelEl.removeEventListener("pointercancel", onPanelPointerReset);
      }
      panelEl.style.removeProperty("--awp-lg-dy");
      if (createdPill && pill?.parentNode === listEl) {
        listEl.removeChild(pill);
      }
      if (addedRelative) {
        listEl.style.position = "";
      }
    };
  }, [open, panelRef, listRef, itemSelector, selectedSelector, floatAmplitude, syncKey]);
}
