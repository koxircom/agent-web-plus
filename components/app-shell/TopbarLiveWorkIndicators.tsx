"use client";

import "../../app/live-work.css";
import { SubagentStatusGlyph } from "../SubagentStatusGlyph";
import type { SubagentIndicatorState } from "@/lib/subagent-status-indicator";

export interface TopbarLiveWorkIndicatorsProps {
  swarmCount: number;
  subagentCount: number;
  locale: string;
  mobile?: boolean;
  swarmCurrent?: boolean;
  subagentsCurrent?: boolean;
  swarmState?: SubagentIndicatorState;
  subagentState?: SubagentIndicatorState;
  onOpenSwarm: () => void;
  onOpenSubagents: () => void;
}

function stateLabel(state: SubagentIndicatorState, en: boolean, zhTw: boolean): string {
  if (state === "running") return en ? "running" : zhTw ? "進行中" : "运行中";
  if (state === "paused") return en ? "paused" : zhTw ? "已暫停" : "已暂停";
  if (state === "failed") return en ? "failed" : zhTw ? "失敗" : "失败";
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
  onOpenSwarm,
  onOpenSubagents,
}: TopbarLiveWorkIndicatorsProps) {
  const en = locale.toLowerCase().startsWith("en");
  const zhTw = locale === "zh-TW";
  if (swarmCount <= 0 && subagentCount <= 0) return null;
  const swarmStateText = stateLabel(swarmState, en, zhTw);
  const subagentStateText = stateLabel(subagentState, en, zhTw);
  const swarmLabel = en
    ? `Swarm collaboration · ${swarmCount} ${swarmStateText}`
    : zhTw
      ? `分支協作 · ${swarmCount} 個${swarmStateText}`
      : `并行协作 · ${swarmCount} 个${swarmStateText}`;
  const subagentLabel = en
    ? `Subagent work · ${subagentCount} ${subagentStateText}`
    : zhTw
      ? `子代理 · ${subagentCount} 個${subagentStateText}`
      : `子代理 · ${subagentCount} 个${subagentStateText}`;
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
      {subagentCount > 0 && (
        <button
          type="button"
          data-topbar-live-work="subagents"
          data-live-work-count={subagentCount}
          data-live-work-state={subagentState}
          data-live-work-open={subagentsCurrent ? "true" : "false"}
          className={`${baseClass} is-${subagentState}${subagentsCurrent ? " is-current" : ""}`}
          title={subagentLabel}
          aria-label={subagentLabel}
          aria-pressed={subagentsCurrent}
          onClick={onOpenSubagents}
        >
          <SubagentStatusGlyph state={subagentState} variant="dot" size={6} className="ag-live-work-status" />
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 8V4H8" />
            <rect width="16" height="12" x="4" y="8" rx="2" />
            <path d="M2 14h2" />
            <path d="M20 14h2" />
            <path d="M15 13v2" />
            <path d="M9 13v2" />
          </svg>
          <span className="ag-live-work-label" aria-hidden="true">{subagentStateText}</span>
          {subagentCount > 1 && <span className="ag-live-work-count" aria-hidden="true">{subagentCount}</span>}
        </button>
      )}
    </>
  );
}
