export interface ContextUsageLike {
  tokens?: number | null;
  contextWindow?: number | null;
  percent?: number | null;
}

export const HIGH_CONTEXT_WARNING_MIN_TOKENS = 350_000;
export const HIGH_CONTEXT_WARNING_MIN_PERCENT = 75;
export const HIGH_CONTEXT_DISMISS_DELTA_TOKENS = 100_000;

export function resolveContextUsageMetrics(usage: ContextUsageLike | null | undefined): {
  tokens: number | null;
  percent: number | null;
  contextWindow: number | null;
} {
  if (!usage) return { tokens: null, percent: null, contextWindow: null };
  const tokens =
    typeof usage.tokens === "number" && Number.isFinite(usage.tokens) && usage.tokens >= 0
      ? usage.tokens
      : null;
  const contextWindow =
    typeof usage.contextWindow === "number" && Number.isFinite(usage.contextWindow) && usage.contextWindow > 0
      ? usage.contextWindow
      : null;
  let percent: number | null =
    typeof usage.percent === "number" && Number.isFinite(usage.percent) && usage.percent >= 0
      ? usage.percent
      : null;
  if (percent === null && tokens !== null && contextWindow !== null) {
    percent = (tokens / contextWindow) * 100;
  }
  return { tokens, percent, contextWindow };
}

export function shouldRecommendHighContextCompaction(
  usage: ContextUsageLike | null | undefined,
  options?: { minTokens?: number; minPercent?: number },
): boolean {
  const { tokens, percent } = resolveContextUsageMetrics(usage);
  const minTokens = options?.minTokens ?? HIGH_CONTEXT_WARNING_MIN_TOKENS;
  const minPercent = options?.minPercent ?? HIGH_CONTEXT_WARNING_MIN_PERCENT;
  if (percent !== null && percent >= minPercent) return true;
  if (tokens !== null && tokens >= minTokens) return true;
  return false;
}
