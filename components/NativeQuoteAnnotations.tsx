"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-preferences-store";
import {
  notifyAnnotationChange,
  publishSessionAnnotations,
  registerAnnotationOwner,
  registerNativeAnnotationBridge,
  subscribeSessionAnnotations,
} from "@/lib/native-quote-annotations-store";
import { focusComposerWithCaret, focusEditable } from "@/hooks/useIsMobile";
import { InlineQuoteChip } from "./InlineQuoteChip";
import { formatInlineQuoteToken, hasInlineQuoteTokens, serializeInlineQuoteAnnotations } from "@/lib/inline-quote-token";

export const ANNOTATION_STORAGE_PREFIX = "pi-enh-annotations-v1:";

export interface NativeAnnotationItem {
  id: string;
  quote: string;
  comment: string;
  createdAt: number;
}

export interface RectLike {
  left: number;
  top: number;
  right?: number;
  bottom?: number;
  width?: number;
  height?: number;
}

export interface ChatBoundaryRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface AnnotationAnchor {
  range: Range | null;
  rect: RectLike | null;
  quote: string;
}

export interface AnnotationEditorState {
  quote: string;
  itemId: string | null;
  range: Range | null;
  rect: RectLike | null;
  bounds: RectLike | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface WriteAnnotationsOptions {
  allowClear?: boolean;
}

export interface PreparedAnnotationSubmission {
  text: string;
  commit: () => void;
  kind: string;
}

export interface NativeSelectionDetail {
  text?: string;
  range?: Range | null;
  rect?: RectLike | null;
  action?: "copy" | "quote";
}

export function normalizeAnnotationText(value: unknown): string {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/<\/??pi_annotations>/gi, "")
    .trim();
}

export function resolveAnnotationSessionId(propSessionId?: string | null): string {
  if (typeof propSessionId === "string" && propSessionId.trim()) {
    return propSessionId.trim();
  }
  try {
    if (typeof window !== "undefined") {
      return new URLSearchParams(window.location.search || "").get("session") || "draft";
    }
  } catch {
    // Ignore malformed URL search params.
  }
  return "draft";
}

export function readAnnotationsFromStorage(
  sessionId: string,
  storage: StorageLike | null | undefined = typeof window !== "undefined" ? window.localStorage : null,
): NativeAnnotationItem[] {
  if (!storage || !sessionId) return [];
  try {
    const raw = storage.getItem(ANNOTATION_STORAGE_PREFIX + sessionId);
    const saved = JSON.parse(raw || "[]") as unknown;
    if (!Array.isArray(saved)) return [];
    return saved
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && typeof (item as Record<string, unknown>).quote === "string"))
      .map((item) => ({
        id: String(item.id || `${Date.now()}-${Math.random().toString(36).slice(2)}`),
        quote: normalizeAnnotationText(item.quote),
        comment: normalizeAnnotationText(item.comment),
        createdAt: Number(item.createdAt) || Date.now(),
      }))
      .filter((item) => Boolean(item.quote));
  } catch {
    return [];
  }
}

export function writeAnnotationsToStorage(
  sessionId: string,
  items: readonly NativeAnnotationItem[],
  storage: StorageLike | null | undefined = typeof window !== "undefined" ? window.localStorage : null,
  options?: WriteAnnotationsOptions,
): void {
  if (!storage || !sessionId) return;
  try {
    const key = ANNOTATION_STORAGE_PREFIX + sessionId;
    // Two NativeQuoteAnnotations hosts can coexist for one session (sidebar +
    // chat window). Passive empty writes must never erase annotations another
    // host or a restored refresh already persisted; explicit owner mutations
    // (send commit, delete, clear) pass allowClear: true.
    if (items.length === 0 && options?.allowClear !== true) {
      const existing = storage.getItem(key);
      if (existing) {
        const parsed = JSON.parse(existing) as unknown;
        if (Array.isArray(parsed) && parsed.some((item) => item && typeof (item as Record<string, unknown>).quote === "string")) {
          return;
        }
      }
    }
    if (items.length === 0 && options?.allowClear === true) {
      if (typeof storage.removeItem === "function") {
        storage.removeItem(key);
      } else {
        storage.setItem(key, "[]");
      }
      return;
    }
    storage.setItem(key, JSON.stringify(items));
  } catch {
    // Best-effort persistence.
  }
}

export function commitAnnotationSnapshotToStorage(
  sessionId: string,
  snapshot: readonly NativeAnnotationItem[],
  storage: StorageLike | null | undefined = typeof window !== "undefined" ? window.localStorage : null,
): { remaining: NativeAnnotationItem[]; consumedIds: string[] } {
  const persisted = readAnnotationsFromStorage(sessionId, storage);
  const result = consumeMatchingAnnotationSnapshot(persisted, snapshot);
  writeAnnotationsToStorage(sessionId, result.remaining, storage, { allowClear: true });
  return result;
}

export function serializeAnnotations(items: readonly NativeAnnotationItem[], body: string): string {
  const normalizedBody = String(body || "").trim();
  if (!items.length) return normalizedBody;
  const blocks = items.map((item, index) => {
    const quoteLines = item.quote
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const firstLine = quoteLines[0] || "";
    const otherLines = quoteLines.slice(1);
    const lines = [`> **引用 [${index + 1}]**：${firstLine}`];
    for (const line of otherLines) {
      lines.push(`> ${line}`);
    }
    if (item.comment && item.comment.trim()) {
      const commentLines = item.comment.trim().split("\n");
      lines.push(`> **注释**：${commentLines[0]}`);
      for (let i = 1; i < commentLines.length; i += 1) {
        lines.push(`> ${commentLines[i]}`);
      }
    }
    return lines.join("\n");
  });
  const header = blocks.join("\n\n");
  return normalizedBody ? `${header}\n\n${normalizedBody}` : header;
}

export function consumeMatchingAnnotationSnapshot(
  currentItems: readonly NativeAnnotationItem[],
  snapshot: readonly NativeAnnotationItem[],
): { remaining: NativeAnnotationItem[]; consumedIds: string[] } {
  if (!snapshot.length) return { remaining: [...currentItems], consumedIds: [] };
  const snapshotMap = new Map(snapshot.map((item) => [item.id, item]));
  const remaining: NativeAnnotationItem[] = [];
  const consumedIds: string[] = [];
  for (const item of currentItems) {
    const matched = snapshotMap.get(item.id);
    if (matched && matched.quote === item.quote && matched.comment === item.comment) {
      consumedIds.push(item.id);
    } else {
      remaining.push(item);
    }
  }
  return { remaining, consumedIds };
}

export function prepareAnnotationSubmission(
  items: readonly NativeAnnotationItem[],
  kind: string,
  body: string,
  quickQuoteEnabled: boolean,
  sessionId: string,
  onCommit: (snapshot: NativeAnnotationItem[], expectedSessionId: string) => void,
): PreparedAnnotationSubmission | null {
  if (!quickQuoteEnabled || !items.length) return null;
  const snapshot = items.map((item) => ({ ...item }));
  let committed = false;
  return {
    text: hasInlineQuoteTokens(body)
      ? serializeInlineQuoteAnnotations(snapshot, body)
      : serializeAnnotations(snapshot, body),
    commit() {
      if (committed) return;
      committed = true;
      onCommit(snapshot, sessionId);
    },
    kind,
  };
}

export function computeAnnotationPopoverPosition(
  selectionBounds: RectLike,
  chatBounds: ChatBoundaryRect,
  measuredHeight: number,
  composerTop: number,
  headerBottom: number,
  options?: { keyboardOpen?: boolean; composerRect?: RectLike | null },
): { left: number; top: number; width: number } {
  const availableWidth = Math.max(260, chatBounds.width - 24);
  const composerWidth = options?.composerRect?.width && options.composerRect.width > 180
    ? options.composerRect.width
    : null;
  const dockGap = 8;
  const topGap = 8;
  const minTop = Math.max(chatBounds.top + topGap, headerBottom + topGap);
  const maxTop = Math.max(minTop, composerTop - measuredHeight - dockGap);

  const safeMinLeft = chatBounds.left + 12;
  const keyboardOpen = options?.keyboardOpen === true;

  if (keyboardOpen) {
    const dockedWidth = composerWidth
      ? Math.max(260, Math.min(composerWidth, chatBounds.width - 16))
      : availableWidth;
    const dockedLeft = options?.composerRect?.left !== undefined && composerWidth
      ? Math.max(chatBounds.left + 8, Math.min(chatBounds.right - dockedWidth - 8, options.composerRect.left))
      : Math.max(safeMinLeft, Math.min(chatBounds.right - dockedWidth - 12, chatBounds.left + (chatBounds.width - dockedWidth) / 2));
    return {
      left: Math.round(dockedLeft),
      top: Math.round(Math.max(minTop, composerTop - measuredHeight - dockGap)),
      width: Math.round(dockedWidth),
    };
  }

  const width = Math.min(360, availableWidth);
  const bTop = selectionBounds.top ?? 90;
  const bBottom = selectionBounds.bottom ?? (bTop + (selectionBounds.height ?? 24));
  const bLeft = selectionBounds.left ?? (chatBounds.left + 12);
  const bRight = selectionBounds.right ?? (bLeft + (selectionBounds.width ?? 200));

  const safeMaxLeft = Math.max(safeMinLeft, chatBounds.right - width - 12);

  const underTop = bBottom + 8;
  const canPlaceUnder = underTop <= maxTop;
  const aboveTop = bTop - measuredHeight - 8;
  const canPlaceAbove = aboveTop >= minTop;
  const canPlaceRight = (chatBounds.right - bRight) >= (width + 24);

  let left = safeMinLeft;
  let top = minTop;

  if (canPlaceUnder) {
    top = underTop;
    left = Math.max(safeMinLeft, Math.min(safeMaxLeft, bLeft));
  } else if (canPlaceAbove) {
    top = aboveTop;
    left = Math.max(safeMinLeft, Math.min(safeMaxLeft, bLeft));
  } else if (canPlaceRight) {
    left = bRight + 14;
    top = Math.max(minTop, Math.min(maxTop, bTop));
  } else {
    top = maxTop;
    left = Math.max(safeMinLeft, Math.min(safeMaxLeft, bLeft));
  }

  if (chatBounds.width <= 440) {
    left = Math.max(safeMinLeft, Math.min(safeMaxLeft, chatBounds.left + (chatBounds.width - width) / 2));
  }

  top = Math.max(minTop, Math.min(maxTop, top));
  left = Math.max(safeMinLeft, Math.min(safeMaxLeft, left));

  return {
    left: Math.round(left),
    top: Math.round(top),
    width: Math.round(width),
  };
}

export function computeAnnotationListPosition(
  badgeRect: RectLike | null,
  chatBounds: ChatBoundaryRect,
  measuredHeight: number,
  viewportHeight: number,
): { left: number; top: number; width: number } {
  const availableWidth = Math.max(260, chatBounds.width - 24);
  const width = Math.min(390, availableWidth);
  const height = measuredHeight || Math.min(320, viewportHeight - 24);
  const safeMinLeft = chatBounds.left + 12;
  const safeMaxLeft = Math.max(safeMinLeft, chatBounds.right - width - 12);
  let left = Math.max(safeMinLeft, Math.min(safeMaxLeft, badgeRect?.left ?? safeMinLeft));
  let top = (badgeRect?.top ?? (viewportHeight - 60)) - height - 8;
  if (top < chatBounds.top + 12) {
    top = Math.min(viewportHeight - height - 12, (badgeRect?.bottom ?? 52) + 8);
  }
  if (chatBounds.width <= 440) {
    left = Math.max(safeMinLeft, Math.min(safeMaxLeft, chatBounds.left + (chatBounds.width - width) / 2));
  }
  return {
    left: Math.round(left),
    top: Math.round(Math.max(12, top)),
    width: Math.round(width),
  };
}

function getComposerTextarea(): HTMLTextAreaElement | null {
  if (typeof document === "undefined") return null;
  return (
    document.querySelector<HTMLTextAreaElement>("textarea.chat-input-textarea")
    || document.querySelector<HTMLTextAreaElement>('textarea[style*="fontFamily"]')
    || document.querySelector<HTMLTextAreaElement>("form textarea")
    || document.querySelector<HTMLTextAreaElement>("textarea")
  );
}

function getComposerCard(textarea: HTMLTextAreaElement | null): HTMLElement | null {
  if (!textarea) return null;
  return (
    textarea.closest<HTMLElement>(".chat-composer-card")
    || textarea.closest<HTMLElement>('fieldset > div[style*="max-width"]')
    || textarea.closest<HTMLElement>(".pi-enh-cursor-composer")
    || textarea.closest<HTMLElement>("fieldset")
    || textarea.closest<HTMLElement>("form")
    || textarea.parentElement?.parentElement
    || textarea.parentElement
  );
}

function focusComposerTextarea(): boolean {
  const formatted = document.querySelector<HTMLElement>(".pi-enh-formatted-composer");
  if (formatted && (formatted.offsetWidth > 0 || formatted.offsetParent !== null || window.getComputedStyle?.(formatted).display !== "none")) {
    try {
      formatted.focus();
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(formatted);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      return true;
    } catch {
      // Ignore focus errors.
    }
  }
  const textarea = getComposerTextarea();
  if (textarea && (textarea.offsetWidth > 0 || textarea.offsetParent !== null || window.getComputedStyle?.(textarea).display !== "none")) {
    try {
      if (!focusEditable(textarea, { preventScroll: true })) return false;
      const len = textarea.value ? textarea.value.length : 0;
      if (typeof textarea.setSelectionRange === "function") {
        textarea.setSelectionRange(len, len);
      }
      textarea.scrollTop = textarea.scrollHeight;
      return true;
    } catch {
      // Ignore focus errors.
    }
  }
  return false;
}

// Insert the quote token at the composer caret so the quote becomes part of the
// textarea's real text flow (wrapping, cursor movement, undo, deletion) instead
// of a fixed rail above the input.
let lastInlineQuoteInsert: { quote: string; at: number } | null = null;
// Selecting message text can reset the focused textarea's live selection to 0.
// Remember the last explicit composer caret/selection from real user events so
// quote insertion stays at the user's caret and preserves insertion order.
let composerSelectionMemory: { start: number; end: number; value: string } | null = null;
function rememberComposerSelection(textarea: HTMLTextAreaElement | null): void {
  if (!textarea) return;
  const value = textarea.value || "";
  let start = textarea.selectionStart;
  let end = textarea.selectionEnd;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return;
  if (start < 0) start = 0;
  if (end < 0) end = 0;
  if (start > value.length) start = value.length;
  if (end > value.length) end = value.length;
  if (end < start) end = start;
  composerSelectionMemory = { start, end, value };
}
function insertInlineQuoteTokenIntoComposer(quote: string): boolean {
  if (typeof document === "undefined") return false;
  const textarea = getComposerTextarea();
  if (!textarea) return false;
  const token = formatInlineQuoteToken(quote);
  if (!token) return false;
  const now = Date.now();
  // Two NativeQuoteAnnotations hosts (sidebar + chat fallback) may both observe
  // the same selection action; only one insertion per event is allowed.
  if (lastInlineQuoteInsert && lastInlineQuoteInsert.quote === quote && now - lastInlineQuoteInsert.at < 180) {
    return false;
  }
  lastInlineQuoteInsert = { quote, at: now };
  const current = textarea.value || "";
  const focused = document.activeElement === textarea;
  const liveStart = typeof textarea.selectionStart === "number" ? textarea.selectionStart : current.length;
  const liveEnd = typeof textarea.selectionEnd === "number" ? textarea.selectionEnd : current.length;
  let start = current.length;
  let end = current.length;
  if (composerSelectionMemory && composerSelectionMemory.value === current) {
    start = composerSelectionMemory.start;
    end = composerSelectionMemory.end;
  } else if (focused) {
    start = liveStart;
    end = liveEnd;
  }
  if (!Number.isFinite(start) || start < 0) start = current.length;
  if (!Number.isFinite(end) || end < 0) end = current.length;
  if (start > current.length) start = current.length;
  if (end > current.length) end = current.length;
  if (end < start) end = start;
  const before = current.slice(0, start);
  const after = current.slice(end);
  let insert = token;
  if (before && !/[\s\n]$/.test(before)) insert = " " + insert;
  // Always leave one space after an inserted quote (including at the end of
  // the draft), so text typed next does not stick to the quote token.
  if (!/^[\s\n]/.test(after)) insert = insert + " ";
  const next = before + insert + after;
  const caret = before.length + insert.length;
  composerSelectionMemory = { start: caret, end: caret, value: next };
  try {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    if (setter) setter.call(textarea, next); else textarea.value = next;
  } catch {
    textarea.value = next;
  }
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  try {
    focusComposerWithCaret(textarea);
    if (textarea.isConnected) {
      textarea.setSelectionRange(caret, caret);
      rememberComposerSelection(textarea);
    }
  } catch { /* 保持默认光标位置 */ }
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      try {
        if (!textarea.isConnected) return;
        focusComposerWithCaret(textarea);
        if (textarea.value === next) {
          textarea.setSelectionRange(caret, caret);
          rememberComposerSelection(textarea);
        }
      } catch { /* 保持默认光标位置 */ }
    });
  }
  return true;
}

function isSoftKeyboardOpen(): boolean {
  if (typeof window === "undefined") return false;
  const vv = window.visualViewport;
  if (!vv) return false;
  return (window.innerHeight - vv.height) > 120;
}

function getComposerCardRect(): RectLike | null {
  try {
    const composer = getComposerTextarea();
    const card =
      document.querySelector<HTMLElement>(".chat-composer-card")
      || getComposerCard(composer);
    if (card && typeof card.getBoundingClientRect === "function") {
      const rect = card.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.top > 0) return rect;
    }
  } catch { /* ignore */ }
  return null;
}

function getChatViewBoundary(): ChatBoundaryRect {
  const winW = (typeof window !== "undefined" && window.innerWidth) || 1024;
  const vvH = (typeof window !== "undefined" && window.visualViewport?.height) || 0;
  const winH = vvH > 0 ? vvH : ((typeof window !== "undefined" && window.innerHeight) || 768);
  let left = 0;
  let right = winW;
  let top = 0;
  let bottom = winH;

  try {
    const sidebar = document.getElementById("session-sidebar") || document.querySelector<HTMLElement>(".sidebar-container, .sessions-sidebar, aside");
    if (sidebar && typeof sidebar.getBoundingClientRect === "function") {
      const sRect = sidebar.getBoundingClientRect();
      if (sRect && sRect.right > 40 && sRect.left < 50 && sRect.width > 40) {
        const style = window.getComputedStyle ? window.getComputedStyle(sidebar) : null;
        const isHidden = style && (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity || "1") < 0.1);
        if (!isHidden) left = Math.max(left, sRect.right);
      }
    }
  } catch { /* ignore */ }

  try {
    const main = document.querySelector<HTMLElement>("main, .chat-window, .message-view, [data-session-chat]");
    if (main && typeof main.getBoundingClientRect === "function") {
      const mRect = main.getBoundingClientRect();
      if (mRect && mRect.width > 120) {
        left = Math.max(left, mRect.left);
        right = Math.min(right, mRect.right);
        top = Math.max(top, mRect.top);
        bottom = Math.min(bottom, mRect.bottom);
      }
    }
  } catch { /* ignore */ }

  try {
    const composer = getComposerTextarea();
    const composerRoot = composer?.closest<HTMLElement>("form") || composer?.parentElement?.parentElement || composer;
    if (composerRoot && typeof composerRoot.getBoundingClientRect === "function") {
      const cRect = composerRoot.getBoundingClientRect();
      if (cRect && cRect.top > 80) {
        bottom = Math.min(bottom, cRect.top);
        if (cRect.left > left && cRect.left < winW * 0.6) left = Math.max(left, cRect.left);
        if (cRect.right < right && cRect.right > winW * 0.4) right = Math.min(right, cRect.right);
      }
    }
  } catch { /* ignore */ }

  try {
    const header = document.querySelector<HTMLElement>("header, .chat-header, .settings-dialog-header");
    if (header && typeof header.getBoundingClientRect === "function") {
      const hRect = header.getBoundingClientRect();
      if (hRect && hRect.bottom > 0) top = Math.max(top, hRect.bottom);
    }
  } catch { /* ignore */ }

  if (right <= left + 140) {
    left = 0;
    right = winW;
  }

  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

function getComposerBoundaryTop(): number {
  try {
    const composer = getComposerTextarea();
    const composerRoot =
      composer?.closest<HTMLElement>(".chat-composer-card")
      || composer?.closest<HTMLElement>("form")
      || composer?.closest<HTMLElement>(".chat-input-container")
      || composer?.parentElement?.parentElement
      || composer;
    if (composerRoot && typeof composerRoot.getBoundingClientRect === "function") {
      const cRect = composerRoot.getBoundingClientRect();
      if (cRect && cRect.top > 80) {
        const badge = document.querySelector<HTMLElement>(".pi-enh-annotation-badge");
        if (badge) {
          const bRect = badge.getBoundingClientRect();
          if (bRect && bRect.top > 60 && bRect.top < cRect.top) return bRect.top;
        }
        return cRect.top;
      }
    }
  } catch { /* ignore */ }
  return ((typeof window !== "undefined" && window.innerHeight) || 768) - 100;
}

function getHeaderBoundaryBottom(): number {
  try {
    const header = document.querySelector<HTMLElement>("header, .chat-header, .settings-dialog-header");
    if (header) {
      const hRect = header.getBoundingClientRect();
      if (hRect && hRect.bottom > 0) return hRect.bottom;
    }
  } catch { /* ignore */ }
  return 48;
}

function getAnnotationEndRect(range: Range | null | undefined, fallbackRect: RectLike | null | undefined): RectLike | null {
  try {
    const rects = Array.from(range?.getClientRects?.() || []).filter((rect) => rect && (rect.width || rect.height));
    if (rects.length) return rects[rects.length - 1];
    const bounds = range?.getBoundingClientRect?.();
    if (bounds && (bounds.width || bounds.height)) return bounds;
  } catch { /* ignore */ }
  return fallbackRect || null;
}

function findLiveQuoteRange(quote: string, container: Element | null = null): Range | null {
  if (!quote || typeof quote !== "string" || typeof document.createTreeWalker !== "function") return null;
  const cleanQuote = quote.trim();
  if (!cleanQuote) return null;
  const sample = cleanQuote.slice(0, 36);
  const root = container || document.querySelector("main, .chat-window, .message-view") || document.body;
  try {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = node.textContent || "";
      const idx = text.indexOf(sample);
      if (idx !== -1) {
        const range = document.createRange();
        range.setStart(node, idx);
        const endOffset = Math.min(text.length, idx + cleanQuote.length);
        range.setEnd(node, endOffset);
        return range;
      }
    }
  } catch { /* ignore */ }
  return null;
}

function isAnnotationRectVisible(rect: RectLike | null | undefined, anchorNode: Node | null = null): boolean {
  if (!rect || (!rect.width && !rect.height)) return false;
  const bounds = getChatViewBoundary();
  const headerBottom = getHeaderBoundaryBottom();
  const composerTop = getComposerBoundaryTop();
  const visibleTop = Math.max(bounds.top, headerBottom);
  const visibleBottom = Math.min(bounds.bottom, composerTop);
  const top = rect.top ?? 0;
  const bottom = rect.bottom ?? (top + (rect.height ?? 0));
  const left = rect.left ?? 0;
  const right = rect.right ?? (left + (rect.width ?? 0));

  if (bottom <= visibleTop + 4 || top >= visibleBottom - 4) return false;
  if (right <= bounds.left || left >= bounds.right) return false;

  if (anchorNode) {
    const el = anchorNode.nodeType === 1 ? anchorNode as Element : anchorNode.parentElement;
    const scrollContainer = el?.closest?.(".chat-messages, .message-list, .chat-window main, [style*='overflow']");
    if (scrollContainer && typeof scrollContainer.getBoundingClientRect === "function") {
      const sRect = scrollContainer.getBoundingClientRect();
      if (sRect.height > 100 && (bottom <= sRect.top + 4 || top >= sRect.bottom - 4)) return false;
    }
  }
  return true;
}

function computeMarkerCoords(rect: RectLike | null | undefined, anchorNode: Node | null = null): { visible: boolean; left: number; top: number } {
  if (!rect || !isAnnotationRectVisible(rect, anchorNode)) return { visible: false, left: 0, top: 0 };
  const chatBounds = getChatViewBoundary();
  const headerBottom = getHeaderBoundaryBottom();
  const composerTop = getComposerBoundaryTop();
  const visibleTop = Math.max(chatBounds.top, headerBottom);
  const visibleBottom = Math.min(chatBounds.bottom, composerTop);
  const rawTop = (rect.top ?? 0) - 8;
  const pinSize = 22;
  if (rawTop < visibleTop + 2 || rawTop + pinSize > visibleBottom - 2) {
    return { visible: false, left: 0, top: 0 };
  }
  const safeRight = Math.max(chatBounds.left + 32, chatBounds.right - 26);
  const left = Math.max(chatBounds.left + 10, Math.min(safeRight, (rect.right ?? rect.left ?? 0) + 4));
  return { visible: true, left: Math.round(left), top: Math.round(rawTop) };
}

function closeNativeQuoteSelectionToolbar(): boolean {
  const win = typeof window !== "undefined" ? window as unknown as { __PI_WEB_CLOSE_NATIVE_QUOTE_SELECTION__?: () => boolean } : null;
  return typeof win?.__PI_WEB_CLOSE_NATIVE_QUOTE_SELECTION__ === "function"
    ? Boolean(win.__PI_WEB_CLOSE_NATIVE_QUOTE_SELECTION__())
    : false;
}

async function copySelectionToClipboard(text: string): Promise<boolean> {
  const raw = String(text || "").trim();
  if (!raw) return false;
  let copied = false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(raw);
      copied = true;
    }
  } catch { /* fallback below */ }

  if (!copied && typeof document !== "undefined") {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = raw;
      textarea.style.position = "fixed";
      textarea.style.left = "-9999px";
      textarea.style.top = "-9999px";
      textarea.setAttribute("readonly", "");
      document.body.appendChild(textarea);
      textarea.select();
      copied = document.execCommand("copy");
      textarea.remove();
    } catch { /* ignore */ }
  }

  try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
  return copied;
}

export function NativeQuoteAnnotations({ sessionId: propSessionId }: { sessionId?: string | null }) {
  const [sessionId, setSessionId] = useState<string>(() => resolveAnnotationSessionId(propSessionId));
  const [quickQuoteEnabled, setQuickQuoteEnabled] = useState<boolean>(() => isEnhancementPluginEnabled("quick-quote"));
  const [items, setItems] = useState<NativeAnnotationItem[]>([]);
  const [hydratedSession, setHydratedSession] = useState<string>("");
  const [batchSelectChecked, setBatchSelectChecked] = useState(false);
  const [railHost, setRailHost] = useState<HTMLElement | null>(null);
  const [editorState, setEditorState] = useState<AnnotationEditorState | null>(null);
  const [editorComment, setEditorComment] = useState("");
  const [editorPos, setEditorPos] = useState<{ left: number; top: number; width: number }>({ left: 16, top: 80, width: 320 });
  const [listOpen, setListOpen] = useState(false);
  const [listPos, setListPos] = useState<{ left: number; top: number; width: number }>({ left: 16, top: 80, width: 320 });
  const [markerTick, setMarkerTick] = useState(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const itemsRef = useRef<NativeAnnotationItem[]>(items);
  itemsRef.current = items;
  const sessionIdRef = useRef<string>(sessionId);
  sessionIdRef.current = sessionId;
  const quickQuoteRef = useRef<boolean>(quickQuoteEnabled);
  quickQuoteRef.current = quickQuoteEnabled;
  const editorStateRef = useRef<AnnotationEditorState | null>(editorState);
  editorStateRef.current = editorState;
  const editorCommentRef = useRef<string>(editorComment);
  editorCommentRef.current = editorComment;

  const anchorsRef = useRef<Map<string, AnnotationAnchor>>(new Map());
  const nativeSelectionRef = useRef<NativeSelectionDetail | null>(null);
  const lastSubmissionStateRef = useRef<boolean | null>(null);
  const editorRef = useRef<HTMLElement | null>(null);
  const editorTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const listRef = useRef<HTMLElement | null>(null);
  const badgeRef = useRef<HTMLDivElement | null>(null);
  const listCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const railHostRef = useRef<HTMLElement | null>(null);

  const showNotice = useCallback((message: string) => {
    if (!message) return;
    setToastMessage(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToastMessage(null);
    }, 2200);
  }, []);

  const notifySubmissionState = useCallback((nextItems: readonly NativeAnnotationItem[], enabled: boolean) => {
    const hasAnnotations = enabled && nextItems.length > 0;
    if (lastSubmissionStateRef.current !== hasAnnotations) {
      lastSubmissionStateRef.current = hasAnnotations;
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("pi-enh-composer-submission-state-change"));
      }
    }
  }, []);

  // Legacy top quote rail is retired: quotes now live inline in the textarea
  // text flow. Keep this helper to clean up any stale rail left by an older
  // bundle and to clear the old text-indent/padding hack.
  const syncRailHost = useCallback((nextItems: readonly NativeAnnotationItem[], enabled: boolean) => {
    if (typeof document === "undefined") return;
    const textarea = getComposerTextarea();
    if (textarea) {
      textarea.style.textIndent = "";
      textarea.style.paddingTop = "";
    }
    if (railHostRef.current) {
      try { railHostRef.current.remove(); } catch { /* ignore */ }
      railHostRef.current = null;
    }
    for (const orphan of Array.from(document.querySelectorAll<HTMLElement>('.awp-inline-quote-rail[data-native-owner="true"], .pi-enh-annotation-rail[data-native-owner="true"]'))) {
      try { orphan.remove(); } catch { /* ignore */ }
    }
    setRailHost((current) => (current === null ? current : null));
    if (!enabled || !nextItems.length) {
      setListOpen(false);
      if (!nextItems.length) setBatchSelectChecked(false);
    }
  }, []);

  // Keep session ID synchronized with prop and URL changes.
  useEffect(() => {
    const syncSid = () => {
      const next = resolveAnnotationSessionId(propSessionId);
      setSessionId((prev) => (prev === next ? prev : next));
    };
    syncSid();
    window.addEventListener("popstate", syncSid);
    window.addEventListener("pi-native-composer-mounted", syncSid);
    return () => {
      window.removeEventListener("popstate", syncSid);
      window.removeEventListener("pi-native-composer-mounted", syncSid);
    };
  }, [propSessionId]);

  // Load persisted annotations on session change and own this session cleanly.
  useEffect(() => {
    anchorsRef.current.clear();
    setEditorState(null);
    setEditorComment("");
    setListOpen(false);
    setBatchSelectChecked(false);
    const loaded = readAnnotationsFromStorage(sessionId);
    itemsRef.current = loaded;
    setItems(loaded);
    setHydratedSession(sessionId);
    const enabled = isEnhancementPluginEnabled("quick-quote");
    quickQuoteRef.current = enabled;
    setQuickQuoteEnabled(enabled);
    const unregisterOwner = registerAnnotationOwner(sessionId, { list: () => itemsRef.current.map((item) => ({ ...item })) });
    notifySubmissionState(loaded, enabled);
    syncRailHost(loaded, enabled);
    return () => {
      unregisterOwner();
    };
  }, [sessionId, notifySubmissionState, syncRailHost]);

  // Keep sibling NativeQuoteAnnotations hosts synchronized on explicit mutations.
  useEffect(() => {
    return subscribeSessionAnnotations((changedSessionId, publishedItems) => {
      if (changedSessionId !== sessionIdRef.current) return;
      const next = (publishedItems as readonly NativeAnnotationItem[]).map((item) => ({ ...item }));
      const nextIds = new Set(next.map((item) => item.id));
      for (const id of [...anchorsRef.current.keys()]) {
        if (!nextIds.has(id)) anchorsRef.current.delete(id);
      }
      itemsRef.current = next;
      setItems(next);
      notifySubmissionState(next, quickQuoteRef.current);
      syncRailHost(next, quickQuoteRef.current);
      setMarkerTick((t) => t + 1);
    });
  }, [notifySubmissionState, syncRailHost]);

  // Synchronize annotation deletions/commits made in another browser tab so
  // stale in-memory state cannot resurrect cleared annotations.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (event: StorageEvent) => {
      const targetKey = ANNOTATION_STORAGE_PREFIX + sessionIdRef.current;
      if (event.key !== null && event.key !== targetKey) return;
      const next = readAnnotationsFromStorage(sessionIdRef.current);
      const nextIds = new Set(next.map((item) => item.id));
      for (const id of [...anchorsRef.current.keys()]) {
        if (!nextIds.has(id)) anchorsRef.current.delete(id);
      }
      itemsRef.current = next;
      setItems(next);
      notifySubmissionState(next, quickQuoteRef.current);
      syncRailHost(next, quickQuoteRef.current);
      notifyAnnotationChange();
      setMarkerTick((t) => t + 1);
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
    };
  }, [notifySubmissionState, syncRailHost]);

  const setAndPersistItems = useCallback((updater: (prev: NativeAnnotationItem[]) => NativeAnnotationItem[], sid = sessionIdRef.current) => {
    const next = updater(itemsRef.current);
    itemsRef.current = next;
    setItems(next);
    writeAnnotationsToStorage(sid, next, undefined, { allowClear: true });
    publishSessionAnnotations(sid, next);
    notifySubmissionState(next, quickQuoteRef.current);
    syncRailHost(next, quickQuoteRef.current);
    notifyAnnotationChange();
    setMarkerTick((t) => t + 1);
    return next;
  }, [notifySubmissionState, syncRailHost]);

  const closeEditor = useCallback(() => {
    setEditorState(null);
    setEditorComment("");
  }, []);

  const cancelListClose = useCallback(() => {
    if (listCloseTimerRef.current !== null) {
      clearTimeout(listCloseTimerRef.current);
      listCloseTimerRef.current = null;
    }
  }, []);

  const closeList = useCallback(() => {
    cancelListClose();
    setListOpen(false);
  }, [cancelListClose]);

  const scheduleListClose = useCallback(() => {
    cancelListClose();
    listCloseTimerRef.current = setTimeout(() => {
      listCloseTimerRef.current = null;
      try {
        if (listRef.current?.matches?.(":hover") || badgeRef.current?.matches?.(":hover")) return;
      } catch { /* ignore */ }
      setListOpen(false);
    }, 240);
  }, [cancelListClose]);

  const openEditor = useCallback((
    quote: string,
    itemId: string | null = null,
    rect: RectLike | null = null,
    sourceRange: Range | null = null,
  ) => {
    const enabled = isEnhancementPluginEnabled("quick-quote");
    quickQuoteRef.current = enabled;
    setQuickQuoteEnabled(enabled);
    if (!enabled) return;

    const existing = itemId ? itemsRef.current.find((entry) => entry.id === itemId) : null;
    const selectedQuote = normalizeAnnotationText(existing?.quote || quote);
    if (!selectedQuote) return;

    const range = sourceRange?.cloneRange?.() || sourceRange || null;
    const selectionBounds = (range && typeof range.getBoundingClientRect === "function")
      ? range.getBoundingClientRect()
      : rect;
    const anchorRect = getAnnotationEndRect(range, rect);

    setListOpen(false);
    setEditorComment(existing?.comment || "");
    const nextState: AnnotationEditorState = {
      quote: selectedQuote,
      itemId: itemId ?? null,
      range,
      rect: anchorRect,
      bounds: selectionBounds,
    };
    editorStateRef.current = nextState;
    setEditorState(nextState);
    if (selectionBounds) {
      setEditorPos(computeAnnotationPopoverPosition(
        selectionBounds,
        getChatViewBoundary(),
        150,
        getComposerBoundaryTop(),
        getHeaderBoundaryBottom(),
        { keyboardOpen: isSoftKeyboardOpen(), composerRect: getComposerCardRect() },
      ));
    }
  }, []);

  const addAnnotation = useCallback((quote: string, comment = "") => {
    const normalizedQuote = normalizeAnnotationText(quote);
    if (!normalizedQuote) return itemsRef.current.map((x) => ({ ...x }));
    const next = setAndPersistItems((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        quote: normalizedQuote,
        comment: normalizeAnnotationText(comment),
        createdAt: Date.now(),
      },
    ]);
    return next.map((x) => ({ ...x }));
  }, [setAndPersistItems]);

  const updateAnnotation = useCallback((id: string, quote: string, comment = "") => {
    const normalizedQuote = normalizeAnnotationText(quote);
    if (!normalizedQuote) return itemsRef.current.map((x) => ({ ...x }));
    const next = setAndPersistItems((prev) =>
      prev.map((entry) =>
        entry.id === id
          ? { ...entry, quote: normalizedQuote, comment: normalizeAnnotationText(comment) }
          : entry,
      ),
    );
    return next.map((x) => ({ ...x }));
  }, [setAndPersistItems]);

  const removeAnnotation = useCallback((id: string) => {
    anchorsRef.current.delete(id);
    closeNativeQuoteSelectionToolbar();
    const next = setAndPersistItems((prev) => prev.filter((item) => item.id !== id));
    return next.map((x) => ({ ...x }));
  }, [setAndPersistItems]);

  const clearAnnotations = useCallback(() => {
    anchorsRef.current.clear();
    closeNativeQuoteSelectionToolbar();
    setAndPersistItems(() => []);
    return [];
  }, [setAndPersistItems]);

  const saveCurrentEditor = useCallback((restoreFocus = true) => {
    const state = editorStateRef.current;
    if (!state) return;
    const commentVal = editorCommentRef.current;
    if (state.itemId) {
      updateAnnotation(state.itemId, state.quote, commentVal);
    } else {
      const updated = addAnnotation(state.quote, commentVal);
      const saved = updated[updated.length - 1];
      if (saved) {
        anchorsRef.current.set(saved.id, {
          range: state.range,
          rect: state.rect,
          quote: state.quote,
        });
      }
    }
    closeEditor();
    showNotice("已保存注释");
    if (restoreFocus) focusComposerTextarea();
  }, [addAnnotation, updateAnnotation, closeEditor, showNotice]);

  // Reposition editor & resize textarea when opened or comment changes.
  useEffect(() => {
    if (!editorState) return;
    const textarea = editorTextareaRef.current;
    if (textarea) {
      textarea.style.height = "auto";
      const height = Math.max(38, Math.min(220, textarea.scrollHeight || 38));
      textarea.style.height = `${height}px`;
      textarea.style.overflowY = (textarea.scrollHeight || 0) > 220 ? "auto" : "hidden";
      textarea.focus();
    }
    const bounds = editorState.bounds || editorState.rect;
    if (bounds) {
      const measuredHeight = editorRef.current?.getBoundingClientRect?.().height || 150;
      setEditorPos(computeAnnotationPopoverPosition(
        bounds,
        getChatViewBoundary(),
        measuredHeight,
        getComposerBoundaryTop(),
        getHeaderBoundaryBottom(),
        { keyboardOpen: isSoftKeyboardOpen(), composerRect: getComposerCardRect() },
      ));
    }
  }, [editorState, editorComment]);

  // Reposition list popover when opened.
  useEffect(() => {
    if (!listOpen) return;
    const rect = badgeRef.current?.getBoundingClientRect?.() ?? null;
    const measuredHeight = listRef.current?.getBoundingClientRect?.().height || 0;
    setListPos(computeAnnotationListPosition(rect, getChatViewBoundary(), measuredHeight, window.innerHeight || 768));
  }, [listOpen, items.length]);

  // Sync CSS highlights when anchors or editor state change.
  useEffect(() => {
    try {
      const win = window as unknown as { CSS?: { highlights?: Map<string, unknown> }; Highlight?: new (...ranges: Range[]) => unknown };
      if (!win.CSS?.highlights || typeof win.Highlight !== "function") return;
      if (!quickQuoteEnabled) {
        win.CSS.highlights.delete("pi-enh-annotation-selection");
        return;
      }
      const ranges: Range[] = [];
      for (const anchor of anchorsRef.current.values()) {
        if (anchor.range) ranges.push(anchor.range);
      }
      if (editorState?.range && !ranges.includes(editorState.range)) {
        ranges.push(editorState.range);
      }
      if (ranges.length) {
        win.CSS.highlights.set("pi-enh-annotation-selection", new win.Highlight(...ranges));
      } else {
        win.CSS.highlights.delete("pi-enh-annotation-selection");
      }
    } catch { /* ignore */ }
  }, [items, editorState, quickQuoteEnabled, markerTick]);

  // Sync rail host and composer submission bridge when mounts/plugin settings change.
  useEffect(() => {
    const resync = () => {
      const enabled = isEnhancementPluginEnabled("quick-quote");
      quickQuoteRef.current = enabled;
      setQuickQuoteEnabled(enabled);
      // A second host for the same session starts empty. Adopt annotations the
      // other host (or a refresh restore) already persisted instead of
      // reporting zero and erasing them on the next write.
      if (itemsRef.current.length === 0) {
        const persisted = readAnnotationsFromStorage(sessionIdRef.current);
        if (persisted.length > 0) {
          itemsRef.current = persisted;
          setItems(persisted);
          setMarkerTick((t) => t + 1);
        }
      }
      notifySubmissionState(itemsRef.current, enabled);
      syncRailHost(itemsRef.current, enabled);
      setMarkerTick((t) => t + 1);
    };
    resync();
    window.addEventListener("pi-native-composer-mounted", resync);
    window.addEventListener("pi-native-composer-unmounted", resync);
    window.addEventListener("pi-native-chat-messages-changed", resync);
    window.addEventListener("pi-enh-settings-changed", resync);
    return () => {
      window.removeEventListener("pi-native-composer-mounted", resync);
      window.removeEventListener("pi-native-composer-unmounted", resync);
      window.removeEventListener("pi-native-chat-messages-changed", resync);
      window.removeEventListener("pi-enh-settings-changed", resync);
    };
  }, [notifySubmissionState, syncRailHost, hydratedSession]);

  // Track explicit composer caret/selection events (never message-selection
  // changes) so quote insertion lands at the user's last caret position.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const snapCollapsedCaretOutOfQuoteToken = (textarea: HTMLTextAreaElement) => {
      if (textarea.selectionStart !== textarea.selectionEnd) return;
      const pos = textarea.selectionStart;
      const value = textarea.value || "";
      if (!value || pos <= 0 || !hasInlineQuoteTokens(value)) return;
      const re = /❝ [^\n\u2063]*\u2063/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(value))) {
        const tokenStart = match.index;
        const tokenEnd = tokenStart + match[0].length;
        const trailingSpaceAtEnd = value[tokenEnd] === " " && tokenEnd + 1 === value.length;
        if ((pos > tokenStart && pos < tokenEnd) || (trailingSpaceAtEnd && pos === tokenEnd)) {
          const nextCaret = trailingSpaceAtEnd ? tokenEnd + 1 : tokenEnd;
          try { textarea.setSelectionRange(nextCaret, nextCaret); } catch { /* ignore */ }
          return;
        }
      }
    };
    const remember = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (!target || target.tagName !== "TEXTAREA" || !target.classList.contains("chat-input-textarea")) return;
      if (event.type !== "focusin" && document.activeElement !== target) return;
      const ta = target as HTMLTextAreaElement;
      if (event.type === "click") {
        snapCollapsedCaretOutOfQuoteToken(ta);
      }
      rememberComposerSelection(ta);
    };
    const types = ["focusin", "keyup", "click", "mouseup", "input", "compositionend"];
    for (const type of types) document.addEventListener(type, remember, true);
    return () => {
      for (const type of types) document.removeEventListener(type, remember, true);
    };
  }, []);

  // Listen to ChatWindow native selection events.
  useEffect(() => {
    const onSelectionChange = (event: Event) => {
      nativeSelectionRef.current = (event as CustomEvent<NativeSelectionDetail | null>).detail || null;
    };
    const onSelectionAction = (event: Event) => {
      if (!isEnhancementPluginEnabled("quick-quote")) return;
      const selection = (event as CustomEvent<NativeSelectionDetail | null>).detail || nativeSelectionRef.current;
      if (!selection?.text) return;
      if (selection.action === "copy") {
        void copySelectionToClipboard(selection.text).then((copied) => {
          showNotice(copied ? "已复制选中文本" : "复制完成");
        });
      } else if (selection.action === "quote") {
        // Insert the quote as real inline text at the composer caret, then keep
        // the annotation record for full-quote serialization on send.
        addAnnotation(selection.text, "");
        try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
        const inserted = insertInlineQuoteTokenIntoComposer(selection.text);
        if (!inserted) {
          requestAnimationFrame(() => {
            focusComposerTextarea();
          });
        }
      }
    };
    window.addEventListener("pi-web:native-selection-change", onSelectionChange);
    window.addEventListener("pi-web:native-selection-action", onSelectionAction);
    return () => {
      window.removeEventListener("pi-web:native-selection-change", onSelectionChange);
      window.removeEventListener("pi-web:native-selection-action", onSelectionAction);
    };
  }, [addAnnotation, showNotice]);

  // The retired rail used to inject textIndent/paddingTop; clear any leftovers
  // so the textarea keeps a normal single text flow with inline quotes.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const textarea = getComposerTextarea();
    if (textarea) {
      textarea.style.textIndent = "";
      textarea.style.paddingTop = "";
    }
  }, [items, quickQuoteEnabled]);

  // Atomic Backspace at the end of an inline quote token removes the whole
  // quote (and its annotation record) in one keypress, mirroring a text chip.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Backspace") return;
      if (event.isComposing || event.keyCode === 229) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (!quickQuoteRef.current) return;
      const target = event.target as HTMLElement | null;
      if (!target || target.tagName !== "TEXTAREA") return;
      if (!target.classList.contains("chat-input-textarea")) return;
      const textarea = target as HTMLTextAreaElement;
      if (textarea.selectionStart !== textarea.selectionEnd) return;
      const pos = textarea.selectionStart;
      if (pos <= 0) return;
      const value = textarea.value || "";
      if (value[pos - 1] !== "\u2063") return;
      const tokenStart = value.lastIndexOf("❝ ", pos - 1);
      if (tokenStart < 0) return;
      if (/\n/.test(value.slice(tokenStart, pos))) return;
      event.preventDefault();
      event.stopPropagation();
      const next = value.slice(0, tokenStart) + value.slice(pos);
      const caret = tokenStart;
      try {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        if (setter) setter.call(textarea, next); else textarea.value = next;
      } catch {
        textarea.value = next;
      }
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      try { textarea.setSelectionRange(caret, caret); } catch { /* ignore */ }
      const tokenIndex = (value.slice(0, tokenStart).match(/❝ [^\n\u2063]*\u2063/g) || []).length;
      const item = itemsRef.current[tokenIndex];
      if (item) removeAnnotation(item.id);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [removeAnnotation]);

  // Outside pointerdown auto-saves pending editor; scroll/resize repositions UI.
  useEffect(() => {
    let rafId: number | null = null;
    const reposition = () => {
      rafId = null;
      if (editorStateRef.current) {
        const current = editorStateRef.current;
        let liveRange = current.range;
        if (liveRange && (!liveRange.startContainer || !liveRange.startContainer.isConnected)) {
          liveRange = findLiveQuoteRange(current.quote);
          if (liveRange) current.range = liveRange;
        }
        const bounds = (liveRange && typeof liveRange.getBoundingClientRect === "function")
          ? liveRange.getBoundingClientRect()
          : (current.bounds || current.rect);
        if (bounds) {
          const measuredHeight = editorRef.current?.getBoundingClientRect?.().height || 150;
          setEditorPos(computeAnnotationPopoverPosition(
            bounds,
            getChatViewBoundary(),
            measuredHeight,
            getComposerBoundaryTop(),
            getHeaderBoundaryBottom(),
            { keyboardOpen: isSoftKeyboardOpen(), composerRect: getComposerCardRect() },
          ));
        }
      }
      setMarkerTick((t) => t + 1);
    };
    const scheduleReposition = () => {
      if (rafId !== null) return;
      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(reposition);
      } else {
        reposition();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!editorStateRef.current) return;
      const target = event.target as Element | null;
      if (target && editorRef.current?.contains(target)) return;
      if (target?.closest?.(".pi-enh-quote-bar, .pi-enh-annotation-marker")) return;
      saveCurrentEditor(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (!editorStateRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      closeEditor();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", scheduleReposition, true);
    window.addEventListener("resize", scheduleReposition);
    window.visualViewport?.addEventListener("resize", scheduleReposition);
    window.visualViewport?.addEventListener("scroll", scheduleReposition);
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", scheduleReposition, true);
      window.removeEventListener("resize", scheduleReposition);
      window.visualViewport?.removeEventListener("resize", scheduleReposition);
      window.visualViewport?.removeEventListener("scroll", scheduleReposition);
    };
  }, [saveCurrentEditor, closeEditor]);

  // Expose compatible global annotation ABI for ChatInput / module 05 / module 04 / tests.
  useEffect(() => {
    const win = window as unknown as Record<string, unknown>;
    const prepareSubmission = (kind: string, body: string) =>
      prepareAnnotationSubmission(
        itemsRef.current,
        kind,
        body,
        isEnhancementPluginEnabled("quick-quote"),
        sessionIdRef.current,
        (snapshot, expectedSid) => {
          if (sessionIdRef.current !== expectedSid) {
            const { remaining } = commitAnnotationSnapshotToStorage(expectedSid, snapshot);
            publishSessionAnnotations(expectedSid, remaining);
            notifyAnnotationChange();
            return;
          }
          setAndPersistItems((prev) => {
            const { remaining, consumedIds } = consumeMatchingAnnotationSnapshot(prev, snapshot);
            for (const id of consumedIds) anchorsRef.current.delete(id);
            return remaining;
          }, expectedSid);
        },
      );

    const api = {
      list: () => itemsRef.current.map((item) => ({ ...item })),
      add: addAnnotation,
      remove: removeAnnotation,
      update: updateAnnotation,
      clear: clearAnnotations,
      label: () => `${itemsRef.current.length} 条注释`,
      serialize: (body: string) => hasInlineQuoteTokens(body) ? serializeInlineQuoteAnnotations(itemsRef.current, body) : serializeAnnotations(itemsRef.current, body),
      sync: () => {
        const enabled = isEnhancementPluginEnabled("quick-quote");
        quickQuoteRef.current = enabled;
        setQuickQuoteEnabled(enabled);
        notifySubmissionState(itemsRef.current, enabled);
        syncRailHost(itemsRef.current, enabled);
        setMarkerTick((t) => t + 1);
      },
      openEditor,
      closeEditor,
      closeList,
      hasOpenEditor: () => Boolean(editorStateRef.current),
      removeUi: () => {
        closeEditor();
        closeList();
        if (railHostRef.current) {
          try { railHostRef.current.remove(); } catch { /* ignore */ }
          railHostRef.current = null;
        }
        setRailHost(null);
      },
    };

    const unregisterBridge = registerNativeAnnotationBridge({
      list: () => itemsRef.current.map((item) => ({ ...item })),
      sessionId: () => sessionIdRef.current,
      prepareSubmission,
    });
    win.__PI_ENH_ANNOTATIONS__ = api;
    win.__PI_ENH_OPEN_ANNOTATION_EDITOR__ = openEditor;
    win.__PI_ENH_PREPARE_ANNOTATION_SUBMISSION__ = prepareSubmission;
    window.dispatchEvent(new Event("pi-enh-composer-submission-state-change"));
    return () => {
      unregisterBridge();
      if (win.__PI_ENH_ANNOTATIONS__ === api) delete win.__PI_ENH_ANNOTATIONS__;
      if (win.__PI_ENH_OPEN_ANNOTATION_EDITOR__ === openEditor) delete win.__PI_ENH_OPEN_ANNOTATION_EDITOR__;
      if (win.__PI_ENH_PREPARE_ANNOTATION_SUBMISSION__ === prepareSubmission) delete win.__PI_ENH_PREPARE_ANNOTATION_SUBMISSION__;
      window.dispatchEvent(new Event("pi-enh-composer-submission-state-change"));
      if (railHostRef.current) {
        try { railHostRef.current.remove(); } catch { /* ignore */ }
        railHostRef.current = null;
      }
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (listCloseTimerRef.current) clearTimeout(listCloseTimerRef.current);
    };
  }, [addAnnotation, removeAnnotation, updateAnnotation, clearAnnotations, openEditor, closeEditor, closeList, setAndPersistItems, notifySubmissionState, syncRailHost]);

  const editorNumber = useMemo(() => {
    if (!editorState) return 1;
    if (editorState.itemId) {
      const idx = items.findIndex((item) => item.id === editorState.itemId);
      if (idx !== -1) return idx + 1;
    }
    return items.length + 1;
  }, [editorState, items]);

  const isModalOpen = typeof document !== "undefined" && Boolean(
    document.querySelector(".settings-dialog-backdrop, .config-panel-root.is-modal, dialog[open]:not(.pi-enh-image-zoom-dialog)"),
  );

  const visibleMarkers = useMemo(() => {
    void markerTick;
    if (!quickQuoteEnabled || isModalOpen || typeof document === "undefined") return [];
    const list: Array<{ key: string; id: string | null; number: number; left: number; top: number; quote: string }> = [];
    items.forEach((item, index) => {
      const anchor = anchorsRef.current.get(item.id);
      if (!anchor) return;
      if (anchor.range && (!anchor.range.startContainer || !anchor.range.startContainer.isConnected)) {
        const live = findLiveQuoteRange(item.quote);
        if (live) anchor.range = live;
      }
      const rect = getAnnotationEndRect(anchor.range, anchor.rect);
      const coords = computeMarkerCoords(rect, anchor.range?.startContainer || null);
      if (coords.visible) {
        list.push({
          key: item.id,
          id: item.id,
          number: index + 1,
          left: coords.left,
          top: coords.top,
          quote: item.quote,
        });
      }
    });
    if (editorState && !editorState.itemId) {
      const rect = getAnnotationEndRect(editorState.range, editorState.rect);
      const coords = computeMarkerCoords(rect, editorState.range?.startContainer || null);
      if (coords.visible) {
        list.push({
          key: "__draft__",
          id: null,
          number: items.length + 1,
          left: coords.left,
          top: coords.top,
          quote: editorState.quote,
        });
      }
    }
    return list;
  }, [items, editorState, quickQuoteEnabled, isModalOpen, markerTick]);

  const showRemoveButton = items.length === 1 || (items.length > 1 && batchSelectChecked);
  const removeActionLabel = items.length === 1 ? "删除这条注释" : `清空全部 ${items.length} 条注释`;

  return (
    <>
      {railHost && quickQuoteEnabled && items.length > 0 && createPortal(
        <>
          {items.map((item, index) => (
            <InlineQuoteChip
              key={item.id}
              quote={item.quote}
              comment={item.comment}
              variant="composer"
              index={index}
              maxChars={26}
              testId={`composer-inline-quote-chip-${index}`}
            />
          ))}
        </>,
        railHost,
      )}

      {typeof document !== "undefined" && toastMessage && createPortal(
        <div
          role="status"
          data-native-owner="true"
          className="pi-enh-toast"
          style={{ position: "fixed", bottom: 72, left: "50%", transform: "translateX(-50%)", zIndex: 10050 }}
        >
          {toastMessage}
        </div>,
        document.body,
      )}
    </>
  );
}