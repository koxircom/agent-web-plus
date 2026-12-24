"use client";

import { createContext, memo, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { cacheMissSummaryText, TRANSCRIPT_NOTICE_WARNING_COLOR } from "../TranscriptNotices";
import { StopwatchIcon } from "../StopwatchIcon";
import type { CacheMissSummary } from "@/lib/transcript-notices";
import {
  formatProcessDurationZh,
  getProcessSubagentTiming,
  getToolProcessSummaryLabel,
  type ProcessSubagentTiming,
  type ToolProcessSummary,
} from "@/lib/tool-public-status";

export const PROCESS_SUBAGENT_DURATION_STYLE: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 3,
  fontSize: 11,
  fontWeight: 500,
  color: "var(--accent, #38bdf8)",
  fontVariantNumeric: "tabular-nums",
  fontFamily: 'var(--font-mono), "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif',
  whiteSpace: "nowrap",
  userSelect: "none",
  flexShrink: 0,
};

export const PROCESS_DETAILS_WRAPPER_STYLE: React.CSSProperties = {
  display: "inline-flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "2px 6px",
  minWidth: 0,
  lineHeight: 1.4,
};

export function ProcessDurationBadge({ timing }: { timing: ProcessSubagentTiming }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!timing.running || timing.startTime === undefined) return;
    setNow(Date.now());
    const interval = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, [timing.running, timing.startTime]);

  const durationMs = timing.running
    ? (timing.startTime !== undefined ? Math.max(0, now - timing.startTime) : undefined)
    : timing.durationMs;

  const text = formatProcessDurationZh(durationMs);
  if (!text) return null;

  return (
    <span
      data-pi-subagent-duration="true"
      title="根据消息时间估算，非工具精确执行时间"
      style={PROCESS_SUBAGENT_DURATION_STYLE}
    >
      <StopwatchIcon size={14} />
      <span>≈{text}</span>
    </span>
  );
}

function formatFoldedCost(cost: number | undefined): string | null {
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0) return null;
  return `$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}`;
}

export const ProcessGroupCompactContext = createContext(false);

export function useProcessGroupCompact(): boolean {
  return useContext(ProcessGroupCompactContext);
}

export const ProcessDetailsGroup = memo(function ProcessDetailsGroup({ toolStates, streamingThinking = false, reveal = false, autoCollapse = true, cost, cacheMisses, commentary, children, renderChildren, t }: { toolStates: ToolProcessSummary; streamingThinking?: boolean; reveal?: boolean; autoCollapse?: boolean; cost?: number; cacheMisses?: CacheMissSummary; /** Public commentary that belongs to this group, shown above the summary. */ commentary?: ReactNode; children?: ReactNode; renderChildren?: () => ReactNode; t: (key: string, params?: Record<string, string | number>) => string }) {
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    if (reveal || !autoCollapse) setExpanded(true);
  }, [reveal, autoCollapse]);
  const label = getToolProcessSummaryLabel(toolStates, t, streamingThinking);
  const timing = getProcessSubagentTiming(toolStates);
  const costLabel = formatFoldedCost(cost);
  const cacheMissText = cacheMisses ? cacheMissSummaryText(t, cacheMisses) : null;

  return (
    <div data-pi-native-tool-summary="true" data-pi-enh-native-process="true" style={{ marginBottom: 12 }}>
      {commentary}
      <button
        type="button"
        aria-expanded={expanded || reveal}
        onClick={() => setExpanded((v) => !v)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          width: "100%",
          minWidth: 0,
          minHeight: 24,
          padding: "2px 0",
          border: "none",
          background: "transparent",
          color: "var(--text-muted)",
          cursor: "pointer",
          fontSize: 12,
          textAlign: "left",
        }}
        title={`${label} · ${expanded || reveal ? t("chat.collapseProcess") : t("chat.expandProcess")}`}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, transform: expanded ? "rotate(90deg)" : "none", transition: "transform 0.15s" }}>
          <polyline points="4 2.5 7.5 6 4 9.5" />
        </svg>
        <span style={PROCESS_DETAILS_WRAPPER_STYLE}>
          <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
            {label}
          </span>
          {timing?.hasSubagent && <ProcessDurationBadge timing={timing} />}
          {costLabel && !expanded && !reveal && <span style={{ color: "var(--text-dim)", fontVariantNumeric: "tabular-nums" }}>· {costLabel}</span>}
          {cacheMissText && !expanded && !reveal && <span style={{ color: TRANSCRIPT_NOTICE_WARNING_COLOR }}>· {cacheMissText}</span>}
        </span>
      </button>
      {(expanded || reveal) && (
        <div
          data-pi-process-compact="true"
          data-pi-process-scroll="true"
          className="pi-process-compact-scroll"
          style={{
            marginTop: 6,
            maxHeight: "min(44vh, 460px)",
            overflowY: "auto",
            overflowX: "hidden",
            overscrollBehavior: "contain",
            WebkitOverflowScrolling: "touch",
          }}
        >
          <ProcessGroupCompactContext.Provider value={true}>
            {renderChildren ? renderChildren() : children}
          </ProcessGroupCompactContext.Provider>
        </div>
      )}
    </div>
  );
});
