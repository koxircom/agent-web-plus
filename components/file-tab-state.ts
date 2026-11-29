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
