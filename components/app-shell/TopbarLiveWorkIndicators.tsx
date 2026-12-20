"use client";

import "../../app/live-work.css";

export interface TopbarLiveWorkIndicatorsProps {
  swarmCount: number;
  subagentCount: number;
  locale: string;
  mobile?: boolean;
  swarmCurrent?: boolean;
  subagentsCurrent?: boolean;
  onOpenSwarm: () => void;
  onOpenSubagents: () => void;
}

export function TopbarLiveWorkIndicators({
  swarmCount,
  subagentCount,
  locale,
  mobile = false,
  swarmCurrent = false,
  subagentsCurrent = false,
  onOpenSwarm,
  onOpenSubagents,
}: TopbarLiveWorkIndicatorsProps) {
  const en = locale.toLowerCase().startsWith("en");
  const zhTw = locale === "zh-TW";
  if (swarmCount <= 0 && subagentCount <= 0) return null;
  const swarmLabel = en
    ? `Swarm collaboration · ${swarmCount} active`
    : zhTw
      ? `分支協作 · ${swarmCount} 個進行中`
      : `并行协作 · ${swarmCount} 个进行中`;
  const subagentLabel = en
    ? `Subagent work · ${subagentCount} active`
    : zhTw
      ? `子代理 · ${subagentCount} 個進行中`
      : `子代理 · ${subagentCount} 个进行中`;
  const baseClass = `ag-live-work-btn${mobile ? " is-mobile" : ""}`;
  return (
    <>
      {swarmCount > 0 && (
        <button
          type="button"
          data-topbar-live-work="swarm"
          data-live-work-count={swarmCount}
          data-live-work-open={swarmCurrent ? "true" : "false"}
          className={`${baseClass}${swarmCurrent ? " is-current" : ""}`}
          title={swarmLabel}
          aria-label={swarmLabel}
          aria-pressed={swarmCurrent}
          onClick={onOpenSwarm}
        >
          <span className="ag-live-work-ring" aria-hidden="true" />
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="5" r="2.5" />
            <circle cx="5" cy="18" r="2.5" />
            <circle cx="19" cy="18" r="2.5" />
            <path d="M10.7 7.1 6.3 15.8M13.3 7.1l4.4 8.7M7.5 18h9" />
          </svg>
          {swarmCount > 1 && <span className="ag-live-work-count" aria-hidden="true">{swarmCount}</span>}
        </button>
      )}
      {subagentCount > 0 && (
        <button
          type="button"
          data-topbar-live-work="subagents"
          data-live-work-count={subagentCount}
          data-live-work-open={subagentsCurrent ? "true" : "false"}
          className={`${baseClass}${subagentsCurrent ? " is-current" : ""}`}
          title={subagentLabel}
          aria-label={subagentLabel}
          aria-pressed={subagentsCurrent}
          onClick={onOpenSubagents}
        >
          <span className="ag-live-work-ring" aria-hidden="true" />
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="5" y="7" width="14" height="11" rx="2" />
            <path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" />
          </svg>
          {subagentCount > 1 && <span className="ag-live-work-count" aria-hidden="true">{subagentCount}</span>}
        </button>
      )}
    </>
  );
}
