"use client";

import { useLayoutEffect, useState } from "react";
import { useEnhancementPreference } from "@/hooks/useEnhancementPreference";
import { StopwatchIcon } from "./StopwatchIcon";

export interface LiveTaskTiming {
  taskId: string;
  startedAt: number;
  approximate?: boolean;
}

export function formatLiveTaskElapsed(startedAt: number, now: number): string {
  const seconds = Math.max(0, (now - startedAt) / 1000);
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const totalSeconds = Math.round(seconds);
  if (totalSeconds < 3600) {
    const minutes = Math.floor(totalSeconds / 60);
    const remainder = totalSeconds % 60;
    return `${minutes}分${remainder}秒`;
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const remainder = totalSeconds % 60;
  return remainder > 0
    ? `${hours}小时${minutes}分${remainder}秒`
    : `${hours}小时${minutes}分`;
}

export function getLiveStopwatchText(
  enabled: boolean,
  timing: LiveTaskTiming | null | undefined,
  now: number,
): string | null {
  if (!enabled || !timing || !timing.taskId || !Number.isFinite(timing.startedAt)) return null;
  const elapsed = formatLiveTaskElapsed(timing.startedAt, now);
  return `运行中 ${timing.approximate ? "约" : ""}${elapsed}`;
}

export function startLiveStopwatchInterval(
  enabled: boolean,
  active: boolean,
  onTick: () => void,
): () => void {
  if (!enabled || !active) return () => {};
  const intervalId = setInterval(onTick, 400);
  return () => clearInterval(intervalId);
}

export function NativeLiveStopwatch({
  timing,
  compactProgress = false,
}: {
  timing?: LiveTaskTiming | null;
  compactProgress?: boolean;
}) {
  const enabled = useEnhancementPreference("live-stopwatch");
  const [now, setNow] = useState(0);

  useLayoutEffect(() => {
    const active = Boolean(timing?.taskId && Number.isFinite(timing.startedAt));
    if (!enabled || !active) return;
    setNow(Date.now());
    return startLiveStopwatchInterval(enabled, active, () => setNow(Date.now()));
  }, [enabled, timing?.taskId, timing?.startedAt]);

  const text = getLiveStopwatchText(enabled, timing, now);
  if (!text) return null;

  return (
    <span
      className="pi-native-live-timer"
      data-pi-native-live-timer="true"
      style={{
        fontSize: 12,
        color: "var(--accent, #38bdf8)",
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        whiteSpace: "nowrap",
        flexShrink: 0,
        fontWeight: 500,
        fontVariantNumeric: "tabular-nums",
        lineHeight: 1.2,
        marginTop: compactProgress ? 4 : 0,
      }}
    >
      <StopwatchIcon size={14} />
      <span>{text}</span>
    </span>
  );
}
