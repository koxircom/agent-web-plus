import "../app/subagent-status.css";
import type { SubagentIndicatorState } from "@/lib/subagent-status-indicator";

export interface SubagentStatusGlyphProps {
  state: SubagentIndicatorState;
  size?: number;
  variant?: "glyph" | "dot";
  className?: string;
  title?: string;
  decorative?: boolean;
}

const DEFAULT_LABELS: Record<SubagentIndicatorState, string> = {
  running: "运行中",
  paused: "已中断",
  failed: "已失败",
  completed: "已完成",
};

export function SubagentStatusGlyph({
  state,
  size = 14,
  variant = "glyph",
  className = "",
  title,
  decorative = true,
}: SubagentStatusGlyphProps) {
  const label = title ?? DEFAULT_LABELS[state];
  const classes = `ag-status-glyph is-${state}${variant === "dot" ? " is-dot" : ""}${className ? ` ${className}` : ""}`;
  if (variant === "dot") {
    return (
      <span
        className={classes}
        style={{ width: size, height: size }}
        data-status-glyph={state}
        data-status-variant="dot"
        role={decorative ? undefined : "img"}
        aria-label={decorative ? undefined : label}
        aria-hidden={decorative ? "true" : undefined}
        title={decorative ? undefined : label}
      />
    );
  }
  return (
    <svg
      className={classes}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      data-status-glyph={state}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative ? "true" : undefined}
    >
      {!decorative && <title>{label}</title>}
      {state === "running" && (
        <g className="ag-status-bars">
          <rect className="ag-status-bar ag-status-bar-1" x="4" y="9" width="4" height="10" rx="2" fill="currentColor" />
          <rect className="ag-status-bar ag-status-bar-2" x="10" y="4" width="4" height="16" rx="2" fill="currentColor" />
          <rect className="ag-status-bar ag-status-bar-3" x="16" y="7" width="4" height="12" rx="2" fill="currentColor" />
        </g>
      )}
      {state === "paused" && (
        <g className="ag-status-pause">
          <rect x="7" y="5" width="3.5" height="14" rx="1.75" fill="currentColor" />
          <rect x="13.5" y="5" width="3.5" height="14" rx="1.75" fill="currentColor" />
        </g>
      )}
      {state === "failed" && (
        <g className="ag-status-fail">
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" opacity="0.22" />
          <path d="M8.5 8.5l7 7M15.5 8.5l-7 7" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        </g>
      )}
      {state === "completed" && (
        <g className="ag-status-done">
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" opacity="0.22" />
          <path className="ag-status-check" d="M7.5 12.5l3 3 6-6.5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}
    </svg>
  );
}
