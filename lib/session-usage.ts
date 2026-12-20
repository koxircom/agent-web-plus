import type {SessionFileStats} from './session-stats';
import {formatCompactTokens} from './format-tokens';
/** Shared presentation contract. null means unknown, never a zero estimate. */
export interface SessionUsageSnapshot {
  contextUsage: {
    percent: number | null;
    contextWindow: number;
    tokens: number | null;
    postCompaction?: boolean;
    compactedFromTokens?: number | null;
    isEstimate?: boolean;
  } | null;
  tokens: SessionFileStats['tokens']|null;
}
export function formatUsageTokens(value:number):string {
  return formatCompactTokens(value);
}
