function trimScaledDecimals(scaled: number, digits: number): string {
  return scaled
    .toFixed(digits)
    .replace(/\.0+$/, "")
    .replace(/(\.\d*[1-9])0+$/, "$1");
}

/**
 * Formats a token quantity into compact readable units (`950`, `89.6K`, `2.76M`, `1.25B`, `1.25T`).
 */
export function formatCompactTokens(
  value: number | null | undefined,
  options?: { fallback?: string; lowercaseK?: boolean },
): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return options?.fallback ?? "0";
  }
  const rounded = Math.round(value);
  if (rounded < 1_000) {
    return String(rounded);
  }
  const kUnit = options?.lowercaseK ? "k" : "K";
  if (rounded < 1_000_000) {
    const scaled = Math.round((rounded / 1_000) * 10) / 10;
    if (scaled >= 1_000) return "1M";
    return `${trimScaledDecimals(scaled, 1)}${kUnit}`;
  }
  if (rounded < 1_000_000_000) {
    const digits = rounded < 10_000_000 ? 2 : 1;
    const factor = 10 ** digits;
    const scaled = Math.round((rounded / 1_000_000) * factor) / factor;
    if (scaled >= 1_000) return "1B";
    return `${trimScaledDecimals(scaled, digits)}M`;
  }
  if (rounded < 1_000_000_000_000) {
    const digits = rounded < 10_000_000_000 ? 2 : 1;
    const factor = 10 ** digits;
    const scaled = Math.round((rounded / 1_000_000_000) * factor) / factor;
    if (scaled >= 1_000) return "1T";
    return `${trimScaledDecimals(scaled, digits)}B`;
  }
  const scaled = Math.round((rounded / 1_000_000_000_000) * 100) / 100;
  return `${trimScaledDecimals(scaled, 2)}T`;
}

/**
 * Formats an exact integer token count with thousands separators for hover tooltips.
 */
export function formatExactTokens(value: number | null | undefined, fallback = "0"): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(Math.round(value));
}
