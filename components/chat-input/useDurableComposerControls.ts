"use client";

import { useState, useCallback, useEffect, useRef } from "react";

export function useDurableComposerControls(
  durableSessionId: string | null | undefined,
  t: (key: string, params?: Record<string, string | number>) => string,
) {
const [durablePopoverOpen, setDurablePopoverOpen] = useState(false);
const [durableLoading, setDurableLoading] = useState(false);
const [durableReloading, setDurableReloading] = useState(false);
const [durableActionBusyKey, setDurableActionBusyKey] = useState<string | null>(null);
const [durableFeedback, setDurableFeedback] = useState<string | null>(null);
const [durableStatusData, setDurableStatusData] = useState<{
  running: boolean;
  healthy: boolean;
  transport?: string;
  storage?: string;
  summary?: string;
  reason?: string;
  tasks: Array<{
    id: number;
    kind: string;
    sessionId: string | null;
    conversationId: number;
    status: string;
    phase?: string;
    abortRequested: boolean;
    blocked?: string;
    until?: number;
  }>;
  activeTasks: number;
  recentRuns: Array<{
    runId: string;
    sessionId: string;
    turnId: string | null;
    mode: "durable" | "standard";
    status: string;
    startedAt: number;
    updatedAt: number;
    completedAt?: number;
    stopReason?: string;
    cancelReason?: string;
    promptSummary?: string;
    checkpointRef?: string;
    restartChainCount: number;
    inFlightToolCount: number;
  }>;
  globalRecentRuns: Array<{
    runId: string;
    sessionId: string;
    turnId: string | null;
    mode: "durable" | "standard";
    status: string;
    startedAt: number;
    updatedAt: number;
    completedAt?: number;
    stopReason?: string;
    cancelReason?: string;
    promptSummary?: string;
    checkpointRef?: string;
    restartChainCount: number;
    inFlightToolCount: number;
  }>;
} | null>(null);
const durableControlRef = useRef<HTMLDivElement | null>(null);
const durablePopoverRef = useRef<HTMLDivElement | null>(null);

const loadDurableWorkerStatus = useCallback(async () => {
  setDurableLoading(true);
  setDurableFeedback(null);
  try {
    const qs = durableSessionId ? `?sessionId=${encodeURIComponent(durableSessionId)}` : "";
    const res = await fetch(`/api/durable${qs}`, { cache: "no-store", headers: { Accept: "application/json" } });
    if (!res.ok) {
      setDurableStatusData({
        running: false,
        healthy: false,
        reason: `HTTP ${res.status}`,
        tasks: [],
        activeTasks: 0,
        recentRuns: [],
        globalRecentRuns: [],
      });
      return;
    }
    const json = await res.json() as {
      worker?: {
        running?: boolean;
        healthy?: boolean;
        transport?: string;
        storage?: string;
        reason?: string;
        capabilities?: { mcpServersCount?: number; mcpToolCount?: number; skillCount?: number; extensionCount?: number };
      };
      capabilities?: { summary?: string };
      taskGraph?: { tasks?: unknown[]; activeTasks?: number };
      recentRuns?: unknown[];
      globalRecentRuns?: unknown[];
    };
    const w = json?.worker;
    const summary = json?.capabilities?.summary ?? (
      w?.capabilities
        ? `MCP ${w.capabilities.mcpServersCount ?? 0}/${w.capabilities.mcpToolCount ?? 0} · Skills ${w.capabilities.skillCount ?? 0} · Ext ${w.capabilities.extensionCount ?? 0}`
        : undefined
    );
    setDurableStatusData({
      running: Boolean(w?.running),
      healthy: Boolean(w?.healthy),
      transport: w?.transport,
      storage: w?.storage,
      summary,
      reason: w?.reason,
      tasks: Array.isArray(json?.taskGraph?.tasks) ? json.taskGraph.tasks as NonNullable<typeof durableStatusData>["tasks"] : [],
      activeTasks: typeof json?.taskGraph?.activeTasks === "number" ? json.taskGraph.activeTasks : 0,
      recentRuns: Array.isArray(json?.recentRuns) ? json.recentRuns as NonNullable<typeof durableStatusData>["recentRuns"] : [],
      globalRecentRuns: Array.isArray(json?.globalRecentRuns) ? json.globalRecentRuns as NonNullable<typeof durableStatusData>["globalRecentRuns"] : [],
    });
  } catch {
    setDurableStatusData({
      running: false,
      healthy: false,
      reason: "network_error",
      tasks: [],
      activeTasks: 0,
      recentRuns: [],
      globalRecentRuns: [],
    });
  } finally {
    setDurableLoading(false);
  }
}, [durableSessionId]);

const handleReloadDurableCapabilities = useCallback(async () => {
  if (durableReloading) return;
  setDurableReloading(true);
  setDurableFeedback(null);
  try {
    const res = await fetch("/api/durable", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ action: "reload-capabilities" }),
    });
    const json = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; notice?: string };
    if (!res.ok || !json.ok) {
      setDurableFeedback(json.error || t("chat.durableReloadFailed"));
      return;
    }
    setDurableFeedback(json.notice || t("chat.durableReloadDone"));
    await loadDurableWorkerStatus();
  } catch {
    setDurableFeedback(t("chat.durableReloadFailed"));
  } finally {
    setDurableReloading(false);
  }
}, [durableReloading, loadDurableWorkerStatus, t]);

const handleDurableRunAction = useCallback(async (
  action: "abort" | "resume" | "retry" | "dismiss",
  target: { sessionId?: string; runId?: string; taskId?: number },
) => {
  const busyKey = target.taskId !== undefined
    ? `task:${target.taskId}`
    : `${action}:${target.runId ?? "session"}`;
  if (durableActionBusyKey) return;
  setDurableActionBusyKey(busyKey);
  setDurableFeedback(null);
  try {
    const res = await fetch("/api/durable", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        action,
        ...(target.sessionId ? { sessionId: target.sessionId } : durableSessionId ? { sessionId: durableSessionId } : {}),
        ...(target.runId ? { runId: target.runId } : {}),
        ...(target.taskId !== undefined ? { taskId: target.taskId } : {}),
      }),
    });
    const json = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; notice?: string };
    if (!res.ok || !json.ok) {
      setDurableFeedback(json.error || t("chat.durableActionFailed"));
      return;
    }
    await loadDurableWorkerStatus();
    setDurableFeedback(json.notice || t("chat.durableActionDone"));
  } catch {
    setDurableFeedback(t("chat.durableActionFailed"));
  } finally {
    setDurableActionBusyKey(null);
  }
}, [durableActionBusyKey, durableSessionId, loadDurableWorkerStatus, t]);

useEffect(() => {
  if (!durablePopoverOpen) return;
  const onPointerDown = (ev: PointerEvent) => {
    const target = ev.target as Node | null;
    if (!target) return;
    if (durableControlRef.current?.contains(target)) return;
    if (durablePopoverRef.current?.contains(target)) return;
    setDurablePopoverOpen(false);
  };
  const onKeyDown = (ev: globalThis.KeyboardEvent) => {
    if (ev.key === "Escape") setDurablePopoverOpen(false);
  };
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  return () => {
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
  };
}, [durablePopoverOpen]);

  return {
    durablePopoverOpen,
    setDurablePopoverOpen,
    durableLoading,
    durableReloading,
    durableActionBusyKey,
    durableFeedback,
    durableStatusData,
    durableControlRef,
    durablePopoverRef,
    loadDurableWorkerStatus,
    handleReloadDurableCapabilities,
    handleDurableRunAction,
  };
}
