"use client";

import type { TopPanelKind, TopbarAnchorRect } from "./topbar-popover-geometry";

export type TopbarOverflowItemId =
  | "trust"
  | "title"
  | "tasks"
  | "branches"
  | "checkpoints"
  | "terminal"
  | "safety"
  | "debug"
  | "handoff"
  | "share"
  | "session"
  | "git";

/** Lower number collapses into the ⋮ menu sooner when horizontal width shrinks. */
export const TOPBAR_OVERFLOW_PRIORITIES: Record<TopbarOverflowItemId, number> = {
  debug: 10,
  title: 20,
  handoff: 25,
  share: 25,
  git: 30,
  tasks: 35,
  branches: 40,
  session: 50,
  checkpoints: 60,
  terminal: 90,
  safety: 95,
  trust: 100,
};

/** Fallback widths (px) before DOM measurement when newly enabled buttons have not mounted inline yet. */
export const ESTIMATED_TOPBAR_ITEM_WIDTHS: Record<TopbarOverflowItemId, number> = {
  trust: 132,
  title: 76,
  tasks: 36,
  branches: 62,
  checkpoints: 64,
  terminal: 64,
  safety: 34,
  debug: 28,
  handoff: 28,
  share: 28,
  session: 210,
  git: 162,
};

export interface TopbarOverflowCandidate {
  id: TopbarOverflowItemId;
  width: number;
  priority?: number;
}

export interface TopbarOverflowInput {
  containerWidth: number;
  reservedWidth: number;
  overflowButtonWidth: number;
  gap: number;
  items: TopbarOverflowCandidate[];
}

/**
 * Computes which active desktop/foldable topbar items cannot fit cleanly without clipping
 * and must move into the Antigravity ⋮ overflow menu.
 */
export function computeTopbarOverflow(input: TopbarOverflowInput): Set<TopbarOverflowItemId> {
  const { containerWidth, reservedWidth, overflowButtonWidth, gap, items } = input;
  const overflow = new Set<TopbarOverflowItemId>();
  if (items.length === 0 || containerWidth <= 0) return overflow;

  const totalItemsWidth = items.reduce((sum, item) => sum + Math.max(0, item.width), 0);
  const inlineGaps = Math.max(0, items.length - 1) * gap;
  const tolerance = 1;
  if (reservedWidth + totalItemsWidth + inlineGaps <= containerWidth + tolerance) {
    return overflow;
  }

  // Reserve room for the ⋮ button (plus one adjacent gap) once any item overflows.
  const budget = Math.max(0, containerWidth - reservedWidth - overflowButtonWidth - gap);
  const orderedForRemoval = items
    .map((item, idx) => ({
      id: item.id,
      width: Math.max(0, item.width),
      priority: item.priority ?? TOPBAR_OVERFLOW_PRIORITIES[item.id] ?? 50,
      idx,
    }))
    .sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : b.idx - a.idx));

  let remainingWidth = totalItemsWidth;
  let remainingCount = items.length;
  for (const candidate of orderedForRemoval) {
    const needed = remainingWidth + Math.max(0, remainingCount - 1) * gap;
    if (needed <= budget + tolerance) break;
    overflow.add(candidate.id);
    remainingWidth -= candidate.width;
    remainingCount -= 1;
  }

  return overflow;
}

export interface TopbarOverflowMenuRect {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
}

export function computeTopbarOverflowMenuRect(params: {
  topBarRect: TopbarAnchorRect;
  anchorRect?: TopbarAnchorRect | null;
  viewportWidth: number;
  viewportHeight: number;
}): TopbarOverflowMenuRect {
  const { topBarRect, anchorRect, viewportWidth, viewportHeight } = params;
  const margin = 8;
  const top = Math.max(margin, Math.round(topBarRect.bottom + 6));
  const maxHeight = Math.max(200, Math.floor(viewportHeight - top - 12));
  const width = Math.min(248, Math.max(196, Math.floor(viewportWidth - margin * 2)));
  const rawLeft = anchorRect
    ? Math.round(anchorRect.right - width)
    : Math.round(topBarRect.right - width - margin);
  const left = Math.max(margin, Math.min(rawLeft, Math.max(margin, viewportWidth - width - margin)));
  return { top, left, width, maxHeight };
}

export function overflowItemOpensPanel(id: TopbarOverflowItemId): id is Extract<TopbarOverflowItemId, TopPanelKind> {
  return (
    id === "tasks" ||
    id === "branches" ||
    id === "checkpoints" ||
    id === "safety" ||
    id === "debug" ||
    id === "session" ||
    id === "git"
  );
}
