"use client";

export type TopPanelKind =
  | "tasks"
  | "agents"
  | "branches"
  | "session"
  | "codex-subagents"
  | "debug"
  | "swarm"
  | "checkpoints"
  | "safety"
  | "git";

export type TopbarPopoverTier = "compact" | "wide";

export interface TopbarAnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
}

export interface TopbarPopoverRect {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  tier: TopbarPopoverTier;
}

const TOPBAR_POPOVER_GAP = 6;
const VIEWPORT_MARGIN = 8;
const WIDE_FALLBACK_BREAKPOINT = 560;

export const TOPBAR_POPOVER_SPECS: Record<TopPanelKind, { tier: TopbarPopoverTier; desiredWidth: number; mobileDesiredWidth?: number }> = {
  tasks: { tier: "compact", desiredWidth: 420 },
  agents: { tier: "compact", desiredWidth: 400 },
  branches: { tier: "compact", desiredWidth: 360 },
  safety: { tier: "compact", desiredWidth: 320 },
  git: { tier: "compact", desiredWidth: 360 },
  checkpoints: { tier: "wide", desiredWidth: 720 },
  "codex-subagents": { tier: "wide", desiredWidth: 780 },
  session: { tier: "wide", desiredWidth: 480, mobileDesiredWidth: 340 },
  swarm: { tier: "wide", desiredWidth: 840 },
  debug: { tier: "wide", desiredWidth: 860 },
};

export function computeTopbarPopoverRect(params: {
  kind: TopPanelKind;
  topBarRect: TopbarAnchorRect;
  anchorRect?: TopbarAnchorRect | null;
  viewportWidth: number;
  viewportHeight: number;
  isMobile?: boolean;
}): TopbarPopoverRect {
  const { kind, topBarRect, anchorRect, viewportWidth, viewportHeight, isMobile = false } = params;
  const spec = TOPBAR_POPOVER_SPECS[kind];
  const top = Math.max(VIEWPORT_MARGIN, Math.round(topBarRect.bottom + TOPBAR_POPOVER_GAP));
  const maxHeight = Math.max(200, Math.floor(viewportHeight - top - 12));

  if (isMobile || viewportWidth <= 640) {
    const maxMobileWidth = Math.max(0, Math.floor(viewportWidth - VIEWPORT_MARGIN * 2));
    if (spec.mobileDesiredWidth) {
      const width = Math.min(maxMobileWidth, spec.mobileDesiredWidth);
      const left = Math.max(VIEWPORT_MARGIN, Math.floor((viewportWidth - width) / 2));
      return { top, left, width, maxHeight, tier: spec.tier };
    }
    return { top, left: VIEWPORT_MARGIN, width: maxMobileWidth, maxHeight, tier: spec.tier };
  }

  const maxAvailViewport = Math.max(240, Math.floor(viewportWidth - VIEWPORT_MARGIN * 2));
  const maxAvailColumn = Math.max(240, Math.floor(topBarRect.width - VIEWPORT_MARGIN * 2));
  const constrainToColumn = spec.tier === "compact" || topBarRect.width >= WIDE_FALLBACK_BREAKPOINT;
  const maxWidth = constrainToColumn ? Math.min(maxAvailColumn, maxAvailViewport) : maxAvailViewport;
  const width = Math.min(spec.desiredWidth, maxWidth);

  const minBound = constrainToColumn
    ? Math.max(VIEWPORT_MARGIN, Math.round(topBarRect.left + VIEWPORT_MARGIN))
    : VIEWPORT_MARGIN;
  const maxRightBound = constrainToColumn
    ? Math.min(viewportWidth - VIEWPORT_MARGIN, Math.round(topBarRect.right - VIEWPORT_MARGIN))
    : viewportWidth - VIEWPORT_MARGIN;
  const minLeft = Math.min(minBound, Math.max(VIEWPORT_MARGIN, viewportWidth - width - VIEWPORT_MARGIN));
  const maxLeft = Math.max(minLeft, maxRightBound - width);

  let rawLeft: number;
  if (anchorRect) {
    const colMid = topBarRect.left + topBarRect.width / 2;
    const anchorMid = anchorRect.left + anchorRect.width / 2;
    rawLeft = anchorMid > colMid ? anchorRect.right - width : anchorRect.left;
  } else {
    rawLeft = topBarRect.left + (topBarRect.width - width) / 2;
  }

  const left = Math.max(minLeft, Math.min(Math.round(rawLeft), maxLeft));
  return { top, left, width, maxHeight, tier: spec.tier };
}
