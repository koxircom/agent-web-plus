import type { FileLineRange } from "@/lib/file-links";
import type { FileViewerState } from "@/lib/file-viewer-state";
import type { Tab } from "./TabBar";

interface OpenFileTabInput {
  fileName: string;
  filePath: string;
  modeHint?: "diff";
  page?: number;
  lines?: FileLineRange;
  sourceSessionId?: string | null;
  executionEngine?: "pi" | "codex";
  connectionId?: string | null;
  cwd?: string;
  tabId: string;
}

function lineLinkViewerState(previous?: FileViewerState): FileViewerState {
  return {
    displayMode: "source",
    wrapLines: previous?.wrapLines,
    scrollTop: 0,
    scrollLeft: 0,
  };
}

export function openFileTab(tabs: Tab[], input: OpenFileTabInput): Tab[] {
  const existing = tabs.find((tab) => tab.id === input.tabId);
  if (!existing) {
    return [...tabs, {
      id: input.tabId,
      label: input.fileName,
      filePath: input.filePath,
      sourceSessionId: input.sourceSessionId,
      executionEngine: input.executionEngine,
      connectionId: input.connectionId,
      cwd: input.cwd,
      initialDisplayMode: input.modeHint,
      page: input.page,
      lines: input.lines,
      viewerState: input.lines ? lineLinkViewerState() : input.modeHint ? {
        displayMode: input.modeHint,
        wrapLines: undefined,
        scrollTop: 0,
        scrollLeft: 0,
      } : undefined,
      viewerRevision: 0,
    }];
  }

  const sourceChanged = input.sourceSessionId !== undefined && existing.sourceSessionId !== input.sourceSessionId;
  const engineChanged = Boolean(
    input.executionEngine && existing.executionEngine !== input.executionEngine,
  );
  const connectionChanged = input.connectionId !== undefined && existing.connectionId !== input.connectionId;
  const cwdChanged = Boolean(
    input.cwd && existing.cwd !== input.cwd,
  );
  const sourceUnchanged = !sourceChanged && !engineChanged && !connectionChanged;
  const pageChanged = existing.page !== input.page;
  if (sourceUnchanged && !input.modeHint && !pageChanged && !cwdChanged && !input.lines) return tabs;

  return tabs.map((tab) => {
    if (tab.id !== input.tabId) return tab;
    const next: Tab = { ...tab };
    let bumpRevision = false;
    if (sourceChanged) {
      next.sourceSessionId = input.sourceSessionId;
      bumpRevision = true;
    }
    if (engineChanged) {
      next.executionEngine = input.executionEngine;
      bumpRevision = true;
    }
    if (connectionChanged) {
      next.connectionId = input.connectionId;
      bumpRevision = true;
    }
    if (cwdChanged) {
      next.cwd = input.cwd;
      bumpRevision = true;
    }
    if (pageChanged) {
      next.page = input.page;
      bumpRevision = true;
    }
    if (input.modeHint) {
      next.initialDisplayMode = input.modeHint;
      next.viewerState = {
        displayMode: input.modeHint,
        wrapLines: tab.viewerState?.wrapLines,
        scrollTop: 0,
        scrollLeft: 0,
      };
      bumpRevision = true;
    }
    if (input.lines) {
      next.lines = input.lines;
      next.viewerState = lineLinkViewerState(tab.viewerState);
      bumpRevision = true;
    }
    if (bumpRevision) next.viewerRevision = (tab.viewerRevision ?? 0) + 1;
    return next;
  });
}

export const MAX_KEPT_FILE_TABS = 3;

export function updateKeptFileTabIds(
  currentIds: readonly string[],
  openTabs: readonly Tab[],
  activeTabId: string | null,
  maxKept = MAX_KEPT_FILE_TABS,
): string[] {
  const openIds = new Set(openTabs.map((tab) => tab.id));
  const next: string[] = [];
  if (activeTabId && openIds.has(activeTabId) && maxKept > 0) {
    next.push(activeTabId);
  }
  for (const id of currentIds) {
    if (next.length >= maxKept) break;
    if (openIds.has(id) && !next.includes(id)) {
      next.push(id);
    }
  }
  if (
    next.length === currentIds.length
    && next.every((id, index) => id === currentIds[index])
  ) {
    return currentIds as string[];
  }
  return next;
}

export function saveFileViewerState(
  tabs: Tab[],
  tabId: string,
  viewerRevision: number,
  viewerState: FileViewerState,
): Tab[] {
  const index = tabs.findIndex((tab) => tab.id === tabId);
  if (index === -1 || (tabs[index].viewerRevision ?? 0) !== viewerRevision) return tabs;

  const next = [...tabs];
  const tab: Tab = { ...next[index], viewerState };
  delete tab.lines;
  next[index] = tab;
  return next;
}

/** Where `filePath` is after `from` moved to `to`: the entry itself, or anything below a moved folder. */
export function movedFilePath(filePath: string, from: string, to: string): string | null {
  if (filePath === from) return to;
  for (const separator of ["/", "\\"]) {
    const prefix = from.endsWith(separator) ? from : from + separator;
    if (filePath.startsWith(prefix)) return to + filePath.slice(from.length);
  }
  return null;
}

function retargetTabIdWithFilePath(tabId: string, oldFilePath: string, newFilePath: string): string {
  const suffix = `:${oldFilePath}`;
  if (tabId.endsWith(suffix)) {
    return `${tabId.slice(0, -oldFilePath.length)}${newFilePath}`;
  }
  return `file:${newFilePath}`;
}

/** The explorer moved or renamed `from`: its open tabs follow, keeping their viewer state. */
export function retargetFileTabs(tabs: Tab[], from: string, to: string): Tab[] {
  let changed = false;
  const next = tabs.map((tab) => {
    if (!tab.filePath) return tab;
    const filePath = movedFilePath(tab.filePath, from, to);
    if (filePath === null) return tab;
    changed = true;
    const label = filePath.split(/[\\/]/).at(-1) || tab.label;
    return { ...tab, id: retargetTabIdWithFilePath(tab.id, tab.filePath, filePath), filePath, label };
  });
  return changed ? next : tabs;
}

/** The explorer deleted `deleted`: tabs of it, or of anything below it, close. */
export function dropDeletedFileTabs(tabs: Tab[], deleted: string): Tab[] {
  const next = tabs.filter((tab) => !tab.filePath || movedFilePath(tab.filePath, deleted, deleted) === null);
  return next.length === tabs.length ? tabs : next;
}

/** A tab id after `from` moved to `to`, or the id unchanged (supports file:<path> and file:<engine>:<source>:<path>). */
export function retargetFileTabId(tabId: string, from: string, to: string): string {
  if (!tabId.startsWith("file:")) return tabId;
  const direct = movedFilePath(tabId.slice("file:".length), from, to);
  if (direct !== null) return `file:${direct}`;
  const engineMatch = /^file:(?:pi|codex):[^:]+:(.+)$/.exec(tabId);
  if (engineMatch) {
    const prefix = tabId.slice(0, tabId.length - engineMatch[1].length);
    const moved = movedFilePath(engineMatch[1], from, to);
    if (moved !== null) return `${prefix}${moved}`;
  }
  return tabId;
}
