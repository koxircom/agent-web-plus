"use client";

import React, { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import "../../app/live-work.css";
import { SubagentStatusGlyph } from "../SubagentStatusGlyph";
import {
  preloadAgentSessionPanel,
  preloadSwarmPanel,
} from "./AppShellDynamicPanels";
import {
  buildSubagentPillModel,
  type SubagentIndicatorState,
  type SubagentIndicatorSummary,
} from "@/lib/subagent-status-indicator";

export interface TopbarLiveWorkIndicatorsProps {
  swarmCount: number;
  subagentCount: number;
  locale: string;
  mobile?: boolean;
  swarmCurrent?: boolean;
  subagentsCurrent?: boolean;
  swarmState?: SubagentIndicatorState;
  subagentState?: SubagentIndicatorState;
  subagentSummary?: SubagentIndicatorSummary | null;
  onOpenSwarm: () => void;
  onOpenSubagents: () => void;
}

function swarmStateLabel(state: SubagentIndicatorState, en: boolean, zhTw: boolean): string {
  if (state === "running") return en ? "running" : zhTw ? "進行中" : "运行中";
  if (state === "paused") return en ? "paused" : zhTw ? "已暫停" : "已暂停";
  if (state === "failed") return en ? "failed" : zhTw ? "已失敗" : "已失败";
  return en ? "completed" : zhTw ? "已完成" : "已完成";
}

export function TopbarLiveWorkIndicators({
  swarmCount,
  subagentCount,
  locale,
  mobile = false,
  swarmCurrent = false,
  subagentsCurrent = false,
  swarmState = "running",
  subagentState = "running",
  subagentSummary = null,
  onOpenSwarm,
  onOpenSubagents,
}: TopbarLiveWorkIndicatorsProps) {
  const en = locale.toLowerCase().startsWith("en");
  const zhTw = locale === "zh-TW";
  const pillModel = buildSubagentPillModel({
    summary: subagentSummary,
    count: subagentCount,
    state: subagentState,
    locale,
  });

  const [tooltip, setTooltip] = useState<{
    top: number;
    left?: number;
    right?: number;
    align: "center" | "left" | "right";
    anchor: HTMLButtonElement;
  } | null>(null);

  const hasPillModel = Boolean(pillModel);
  const pillTooltipText = pillModel?.tooltip ?? "";

  useEffect(() => {
    if (!tooltip) return;
    const active = hasPillModel && tooltip.anchor.isConnected && !tooltip.anchor.disabled;
    if (!active) {
      setTooltip(null);
      return;
    }
    try {
      if (!tooltip.anchor.matches(":hover") && !tooltip.anchor.matches(":focus-visible")) {
        setTooltip(null);
      }
    } catch {
      // Ignore matches() errors in synthetic DOM environments
    }
  }, [tooltip, hasPillModel, pillTooltipText]);

  useLayoutEffect(() => {
    if (!tooltip) return;
    const close = () => setTooltip(null);
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (target instanceof Node && tooltip.anchor.contains(target)) return;
      close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const initialRect = tooltip.anchor.getBoundingClientRect();
    const hasAnchorShifted = () => {
      const nextRect = tooltip.anchor.getBoundingClientRect();
      return (
        Math.abs(nextRect.left - initialRect.left) > 1 ||
        Math.abs(nextRect.top - initialRect.top) > 1 ||
        Math.abs(nextRect.width - initialRect.width) > 1
      );
    };
    const topbarEl =
      tooltip.anchor.closest(".ag-topbar-bar") ??
      tooltip.anchor.closest('[data-mobile-toolbar="true"]');
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      const initialSizes = new WeakMap<Element, { width: number; height: number }>();
      resizeObserver = new ResizeObserver((entries) => {
        if (hasAnchorShifted()) {
          close();
          return;
        }
        for (const entry of entries) {
          const prev = initialSizes.get(entry.target);
          const { width, height } = entry.contentRect;
          if (!prev) {
            initialSizes.set(entry.target, { width, height });
          } else if (Math.abs(width - prev.width) > 1 || Math.abs(height - prev.height) > 1) {
            close();
            return;
          }
        }
      });
      const observed = new Set<Element>();
      const observeIfPresent = (el: Element | null) => {
        if (el && !observed.has(el)) {
          observed.add(el);
          resizeObserver?.observe(el);
        }
      };
      observeIfPresent(tooltip.anchor);
      observeIfPresent(tooltip.anchor.parentElement);
      observeIfPresent(topbarEl);
    }
    let mutationObserver: MutationObserver | null = null;
    const mutationRoot = tooltip.anchor.parentElement ?? topbarEl;
    if (typeof MutationObserver === "function" && mutationRoot) {
      mutationObserver = new MutationObserver(() => {
        if (hasAnchorShifted()) {
          close();
        }
      });
      mutationObserver.observe(mutationRoot, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
    window.addEventListener("blur", close);
    window.addEventListener("scroll", close, { capture: true, passive: true });
    window.addEventListener("resize", close);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener("blur", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [tooltip]);

  if (swarmCount <= 0 && !pillModel) return null;

  const showPillTooltip = (el: HTMLButtonElement) => {
    if (typeof window === "undefined" || el.disabled) return;
    const rect = el.getBoundingClientRect();
    const top = Math.min(window.innerHeight - 36, rect.bottom + 8);
    if (rect.right + 160 > window.innerWidth) {
      setTooltip({
        top,
        right: Math.max(8, window.innerWidth - rect.right),
        align: "right",
        anchor: el,
      });
    } else if (rect.left < 160) {
      setTooltip({
        top,
        left: Math.max(8, rect.left),
        align: "left",
        anchor: el,
      });
    } else {
      setTooltip({
        top,
        left: rect.left + rect.width / 2,
        align: "center",
        anchor: el,
      });
    }
  };

  const swarmStateText = swarmStateLabel(swarmState, en, zhTw);
  const swarmLabel = en
    ? `Swarm collaboration · ${swarmCount} ${swarmStateText}`
    : zhTw
      ? `分支協作 · ${swarmCount} 個${swarmStateText}`
      : `并行协作 · ${swarmCount} 个${swarmStateText}`;
  const baseClass = `ag-live-work-btn${mobile ? " is-mobile" : ""}`;

  return (
    <>
      {swarmCount > 0 && (
        <button
          type="button"
          data-topbar-live-work="swarm"
          data-live-work-count={swarmCount}
          data-live-work-state={swarmState}
          data-live-work-open={swarmCurrent ? "true" : "false"}
          className={`${baseClass} is-${swarmState}${swarmCurrent ? " is-current" : ""}`}
          title={swarmLabel}
          aria-label={swarmLabel}
          aria-pressed={swarmCurrent}
          onPointerEnter={() => { void preloadSwarmPanel().catch(() => {}); }}
          onFocus={() => { void preloadSwarmPanel().catch(() => {}); }}
          onClick={onOpenSwarm}
        >
          <SubagentStatusGlyph state={swarmState} variant="dot" size={6} className="ag-live-work-status" />
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="5" r="2.5" />
            <circle cx="5" cy="18" r="2.5" />
            <circle cx="19" cy="18" r="2.5" />
            <path d="M10.7 7.1 6.3 15.8M13.3 7.1l4.4 8.7M7.5 18h9" />
          </svg>
          <span className="ag-live-work-label" aria-hidden="true">{swarmStateText}</span>
          {swarmCount > 1 && <span className="ag-live-work-count" aria-hidden="true">{swarmCount}</span>}
        </button>
      )}
      {pillModel && (
        <button
          type="button"
          data-topbar-live-work="subagents"
          data-live-work-count={pillModel.total}
          data-live-work-state={pillModel.primaryState}
          data-live-work-mode={pillModel.allCompleted ? "neutral" : "buckets"}
          data-live-work-open={subagentsCurrent ? "true" : "false"}
          data-tooltip={pillModel.tooltip}
          className={`${baseClass} ag-subagent-pill is-${pillModel.primaryState}${pillModel.allCompleted ? " is-neutral" : ""}${subagentsCurrent ? " is-current" : ""}`}
          aria-label={pillModel.tooltip}
          aria-pressed={subagentsCurrent}
          onMouseEnter={(e) => {
            void preloadAgentSessionPanel().catch(() => {});
            if (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) return;
            showPillTooltip(e.currentTarget);
          }}
          onMouseLeave={(e) => {
            const target = e.currentTarget;
            setTooltip((curr) => (curr?.anchor === target ? null : curr));
          }}
          onFocus={(e) => {
            void preloadAgentSessionPanel().catch(() => {});
            if (e.currentTarget.matches?.(":focus-visible")) {
              showPillTooltip(e.currentTarget);
            }
          }}
          onBlur={(e) => {
            const target = e.currentTarget;
            setTooltip((curr) => (curr?.anchor === target ? null : curr));
          }}
          onClick={() => {
            setTooltip(null);
            onOpenSubagents();
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 8V4H8" />
            <rect width="16" height="12" x="4" y="8" rx="2" />
            <path d="M2 14h2" />
            <path d="M20 14h2" />
            <path d="M15 13v2" />
            <path d="M9 13v2" />
          </svg>
          {pillModel.allCompleted ? (
            <span className="ag-live-work-count ag-subagent-pill-total" aria-hidden="true">{pillModel.total}</span>
          ) : (
            <span className="ag-subagent-pill-buckets" aria-hidden="true">
              {pillModel.buckets.map((bucket) => (
                <span
                  key={bucket.state}
                  className={`ag-subagent-pill-bucket is-${bucket.state}`}
                  data-subagent-bucket={bucket.state}
                  data-subagent-bucket-count={bucket.count}
                >
                  <SubagentStatusGlyph state={bucket.state} variant="dot" size={6} className="ag-live-work-status" />
                  <span className="ag-subagent-pill-num">{bucket.count}</span>
                </span>
              ))}
            </span>
          )}
        </button>
      )}
      {tooltip &&
        pillModel &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="ag-live-work-tooltip"
            role="tooltip"
            data-align={tooltip.align}
            style={{
              top: tooltip.top,
              ...(tooltip.align === "right" ? { right: tooltip.right } : { left: tooltip.left }),
            }}
          >
            {pillModel.tooltip}
          </div>,
          document.body,
        )}
    </>
  );
}
