/**
 * Shared client-side task status freshness windows.
 * Keep sidebar polling, BroadcastChannel acceptance, tab favicon,
 * completion-view gating, and project status stores aligned on one source.
 */
export const VISIBLE_STATUS_FRESHNESS_MS = 30_000;
export const HIDDEN_STATUS_FRESHNESS_MS = 12_000;
