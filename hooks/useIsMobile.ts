"use client";

import { useSyncExternalStore } from "react";

// Mobile breakpoint shared with app/globals.css (max-width: 640px).
const MOBILE_QUERY = "(max-width: 640px)";
// Narrow phones keep secondary toolbar actions behind the More button.
const NARROW_MOBILE_QUERY = "(max-width: 480px)";

function subscribeToQuery(query: string, cb: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mql = window.matchMedia(query);
  mql.addEventListener("change", cb);
  return () => mql.removeEventListener("change", cb);
}

function queryMatches(query: string): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia(query).matches;
}

const subscribeMobile = (cb: () => void) => subscribeToQuery(MOBILE_QUERY, cb);
const getMobileSnapshot = () => queryMatches(MOBILE_QUERY);
const subscribeNarrowMobile = (cb: () => void) => subscribeToQuery(NARROW_MOBILE_QUERY, cb);
const getNarrowMobileSnapshot = () => queryMatches(NARROW_MOBILE_QUERY);

function getServerSnapshot(): boolean {
  return false;
}

/**
 * Returns true when the viewport is at or below the mobile breakpoint.
 * SSR-safe: renders as desktop (false) on the server and first client paint,
 * then syncs to the real viewport after hydration.
 */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribeMobile, getMobileSnapshot, getServerSnapshot);
}

/** Returns true when the compact mobile toolbar should collapse extra actions. */
export function useIsNarrowMobile(): boolean {
  return useSyncExternalStore(subscribeNarrowMobile, getNarrowMobileSnapshot, getServerSnapshot);
}

/** Read the real device before hydration can report its desktop snapshot. */
export function allowsAutomaticEditableFocus(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return !window.matchMedia(MOBILE_QUERY).matches
    && !window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}

/** Mobile edits preserve an existing keyboard, but never open it indirectly. */
export function focusEditable(element: HTMLElement | null, options?: FocusOptions): boolean {
  if (!element || !element.isConnected || typeof document === "undefined") return false;
  if (document.activeElement === element) return true;
  if (!allowsAutomaticEditableFocus()) return false;
  element.focus(options);
  return document.activeElement === element;
}

/**
 * Guard automatic composer focus so we never steal focus from an open modal/dialog
 * or from another active text input outside the composer (e.g. sidebar session search
 * or inline session rename).
 */
export function canStealFocusForComposer(composer?: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false;
  if (typeof document.querySelector === "function" && document.querySelector('dialog[open], .settings-dialog-backdrop, .pi-enh-modal-backdrop, [role="dialog"], .directory-picker-panel')) {
    return false;
  }
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (!active || active === document.body || active === document.documentElement || active === composer) {
    return true;
  }
  const composerCard = composer?.closest(".chat-composer-card");
  if (composerCard?.contains(active)) return true;
  if (active.closest('[data-pi-native-model-menu="true"]') && active.matches('button, [role="option"]')) return true;
  if (active.matches('input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]), textarea, [contenteditable="true"]')) {
    return false;
  }
  return true;
}

/**
 * Focus the composer textarea on desktop when safe, optionally placing the caret
 * at the end of the draft (e.g. when entering a session or new chat).
 */
export function focusComposerWithCaret(
  textarea: HTMLTextAreaElement | null,
  options?: { caret?: "preserve" | "end" },
): boolean {
  if (!textarea || !textarea.isConnected || !canStealFocusForComposer(textarea)) return false;
  const wasFocused = document.activeElement === textarea;
  if (!focusEditable(textarea, { preventScroll: true })) return false;
  if (options?.caret === "end" || (!wasFocused && textarea.selectionStart === 0 && textarea.selectionEnd === 0 && textarea.value.length > 0)) {
    const end = textarea.value.length;
    try { textarea.setSelectionRange(end, end); } catch { /* 某些非标准输入状态不支持选区定位，保持默认光标 */ }
  }
  return true;
}
