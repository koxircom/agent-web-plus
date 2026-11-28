import { isEnhancementPluginEnabled } from "./enhancement-chat-bridge";
import type { AssistantMessage } from "./types";

const EVENT = "pi:native-model-speed-change";

type NativeHistorySpeedWindow = { __PI_ENH_NATIVE_HISTORY_SPEED__?: number };
/** Legacy renderers may still calculate their own history metrics on old pages. */
export function installNativeHistorySpeedFlag(win: NativeHistorySpeedWindow | null): void {
  if (win) win.__PI_ENH_NATIVE_HISTORY_SPEED__ = 1;
}
if (typeof window !== "undefined") installNativeHistorySpeedFlag(window as unknown as NativeHistorySpeedWindow);

/** The preference retains the existing enhancement setting as its sole owner. */
export function subscribeNativeModelSpeed(change: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(EVENT, change);
  window.addEventListener("storage", change);
  return () => { window.removeEventListener(EVENT, change); window.removeEventListener("storage", change); };
}
export function nativeModelSpeedEnabled(): boolean {
  return typeof window !== "undefined" && isEnhancementPluginEnabled("model-generation-speed");
}
export function serverModelSpeedEnabled(): false { return false; }

function parseTime(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value !== "string" || !value) return 0;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

/** Use only persisted output and completion time for the same assistant entry. */
export function completedModelSpeed(message: AssistantMessage): { tps: number; output: number } | null {
  const output = Number(message.usage?.output);
  const start = parseTime(message.timestamp);
  const end = parseTime(message.completedAt);
  const durationMs = end - start;
  if (!Number.isFinite(output) || output <= 0 || start <= 0 || end <= 0 || durationMs < 100) return null;
  const tps = output / (durationMs / 1000);
  return Number.isFinite(tps) && tps > 0 ? { tps, output } : null;
}

export function modelSpeedColor(tps: number): string {
  if (tps >= 50) return "#0369a1";
  if (tps >= 30) return "#3f6212";
  if (tps >= 15) return "#92400e";
  return "#be123c";
}
