/**
 * Escape handling for the Pi subagent chat view: pressing Escape returns to
 * the parent session while keeping the right work panel open. This runs in
 * the document capture phase so `preventDefault()`/`stopPropagation()` keep
 * the event from reaching the window-level right-panel Escape handler and the
 * global abort shortcut.
 */

export const SUBAGENT_ESCAPE_BLOCKING_SELECTOR = [
  "dialog[open]",
  '[aria-modal="true"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  ".settings-dialog-backdrop",
  ".pi-enh-modal-backdrop",
  ".config-panel-root.is-modal",
  ".pi-enh-menu",
  ".pi-enh-quote-bar",
  ".pi-enh-annotation-editor",
  ".pi-enh-annotation-list",
  '[data-pi-native-session-menu="true"]',
  '[data-pi-native-selection-toolbar="true"]',
  '[data-pi-session-find-bar="true"]',
  '[data-ag-topbar-popover="true"]',
  '[data-awp-inline-quote-chip="true"][aria-expanded="true"]',
].join(", ");

export interface SubagentEscapeEvent {
  key: string;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation?(): void;
}

export interface SubagentEscapeDocument {
  querySelector(selector: string): unknown;
}

export function isSubagentReturnEscape(event: SubagentEscapeEvent): boolean {
  if (event.key !== "Escape") return false;
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  return true;
}

export function hasBlockingSubagentEscapeOverlay(doc: SubagentEscapeDocument | null | undefined): boolean {
  if (!doc) return false;
  return Boolean(doc.querySelector(SUBAGENT_ESCAPE_BLOCKING_SELECTOR));
}

export function handleSubagentViewEscape(
  event: SubagentEscapeEvent,
  doc: SubagentEscapeDocument | null | undefined,
  onReturnToParent: () => void,
): boolean {
  if (!isSubagentReturnEscape(event)) return false;
  if (hasBlockingSubagentEscapeOverlay(doc)) return false;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation?.();
  onReturnToParent();
  return true;
}
