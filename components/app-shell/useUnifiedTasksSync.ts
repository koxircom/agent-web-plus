"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getSharedClientEventMux } from "@/lib/client-event-mux";
import type { CodexSubagentItem } from "@/lib/execution-engines/codex-subagents";
import {
  SWARM_API_BASE,
  filterSwarmBoardsForSession,
  isSwarmBoardOwnedBySession,
  normalizeSwarmBoardSummary,
  normalizeSwarmListResponse,
  type SwarmBoardSummary,
} from "@/lib/swarm-list-lite";
import type { SessionFamily } from "@/lib/session-family";
import type { SessionInfo } from "@/lib/types";
import { buildUnifiedTasksSnapshot, type UnifiedTasksSnapshot } from "@/lib/unified-tasks";
import { classifySessionEngine, hasEngineCapability } from "@/lib/execution-engine-capabilities";
import type { TopPanelKind } from "./topbar-popover-geometry";

export const SWARM_BOARDS_CHANGED_EVENT = "pi-web:swarm-boards-changed";

export function notifySwarmBoardsChanged(detail?: {
  boards?: SwarmBoardSummary[];
  activeCount?: number;
}): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(SWARM_BOARDS_CHANGED_EVENT, { detail }));
}

export function useUnifiedTasksSync(params: {
  selectedSession: SessionInfo | null;
  activeSessionFamily: SessionFamily | null;
  activeExecutionEngine: "pi" | "codex" | "acp";
  runningSessionIds: ReadonlySet<string>;
  activeTopPanel: TopPanelKind | null;
  locale: string;
}): {
  snapshot: UnifiedTasksSnapshot;
  swarmBoards: SwarmBoardSummary[];
  codexSubagents: CodexSubagentItem[];
  loading: boolean;
  refreshNow: () => Promise<void>;
  setSwarmBoardsFromPanel: (boards: SwarmBoardSummary[]) => void;
} {
  const {
    selectedSession,
    activeSessionFamily,
    activeExecutionEngine,
    runningSessionIds,
    activeTopPanel,
    locale,
  } = params;

  const [swarmBoards, setSwarmBoards] = useState<SwarmBoardSummary[]>([]);
  const [codexSubagents, setCodexSubagents] = useState<CodexSubagentItem[]>([]);
  const [loading, setLoading] = useState(false);

  const swarmAbortRef = useRef<AbortController | null>(null);
  const codexAbortRef = useRef<AbortController | null>(null);
  const scopeSessionId = activeSessionFamily?.root.id ?? selectedSession?.id ?? null;
  const scopeSessionIdRef = useRef<string | null>(scopeSessionId);
  scopeSessionIdRef.current = scopeSessionId;
  const codexSessionId =
    selectedSession
    && hasEngineCapability(activeExecutionEngine, "supportsNativeSubagents")
    && classifySessionEngine(selectedSession.id) === activeExecutionEngine
      ? selectedSession.id
      : null;
  const nativeSubagentEngine: "codex" | "acp" = activeExecutionEngine === "acp" ? "acp" : "codex";
  const parentCodexRunning = Boolean(codexSessionId && runningSessionIds.has(codexSessionId));
  const prevParentCodexRunningRef = useRef(parentCodexRunning);

  const loadSwarmBoards = useCallback(async (showSpinner = false, targetScopeId: string | null = scopeSessionIdRef.current) => {
    swarmAbortRef.current?.abort();
    const normalizedScope = typeof targetScopeId === "string" && targetScopeId.trim() ? targetScopeId.trim() : null;
    if (!normalizedScope) {
      setSwarmBoards([]);
      if (showSpinner) setLoading(false);
      return;
    }
    const controller = new AbortController();
    swarmAbortRef.current = controller;
    if (showSpinner) setLoading(true);
    try {
      const res = await fetch(`${SWARM_API_BASE}?sessionId=${encodeURIComponent(normalizedScope)}`, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!res.ok || controller.signal.aborted || scopeSessionIdRef.current !== normalizedScope) return;
      const json = await res.json();
      if (controller.signal.aborted || scopeSessionIdRef.current !== normalizedScope) return;
      setSwarmBoards(filterSwarmBoardsForSession(normalizeSwarmListResponse(json), normalizedScope));
    } catch {
      // Keep previous scoped boards silently on abort or transient network error.
    } finally {
      if (!controller.signal.aborted && showSpinner) setLoading(false);
    }
  }, []);

  const loadCodexSubagents = useCallback(async (sessionId: string | null) => {
    codexAbortRef.current?.abort();
    if (!sessionId) {
      setCodexSubagents([]);
      return;
    }
    const controller = new AbortController();
    codexAbortRef.current = controller;
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/subagents`, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok || controller.signal.aborted) return;
      const json = (await res.json()) as { agents?: CodexSubagentItem[] };
      if (controller.signal.aborted) return;
      setCodexSubagents(Array.isArray(json.agents) ? json.agents : []);
    } catch {
      // Best-effort read-only lookup.
    }
  }, []);

  const refreshNow = useCallback(async () => {
    await Promise.all([
      loadSwarmBoards(true),
      loadCodexSubagents(codexSessionId),
    ]);
  }, [codexSessionId, loadCodexSubagents, loadSwarmBoards]);

  // Re-scope Swarm boards whenever active session family root changes; clear previous scope immediately.
  useEffect(() => {
    setSwarmBoards((prev) => filterSwarmBoardsForSession(prev, scopeSessionId));
    void loadSwarmBoards(false, scopeSessionId);
    return () => {
      swarmAbortRef.current?.abort();
    };
  }, [loadSwarmBoards, scopeSessionId]);

  useEffect(() => {
    void loadCodexSubagents(codexSessionId);
    return () => {
      codexAbortRef.current?.abort();
    };
  }, [codexSessionId, loadCodexSubagents]);

  // Refresh Codex/ACP subagents while the parent session is actively running and on run completion
  useEffect(() => {
    const wasRunning = prevParentCodexRunningRef.current;
    prevParentCodexRunningRef.current = parentCodexRunning;
    if (codexSessionId && wasRunning && !parentCodexRunning) {
      void loadCodexSubagents(codexSessionId);
    }
    if (!codexSessionId || !parentCodexRunning) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadCodexSubagents(codexSessionId);
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [codexSessionId, loadCodexSubagents, parentCodexRunning]);

  // Refresh on demand when unified popover opens
  useEffect(() => {
    if (activeTopPanel !== "tasks") return;
    void loadSwarmBoards(false, scopeSessionId);
    if (codexSessionId) {
      void loadCodexSubagents(codexSessionId);
    }
  }, [activeTopPanel, codexSessionId, loadCodexSubagents, loadSwarmBoards, scopeSessionId]);

  // Sync instantly when SwarmPanel mutates boards or slash /swarm opens (never leak global boards into session scope).
  useEffect(() => {
    const onBoardsChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ boards?: SwarmBoardSummary[] }>).detail;
      const currentScope = scopeSessionIdRef.current;
      if (Array.isArray(detail?.boards)) {
        setSwarmBoards(filterSwarmBoardsForSession(detail.boards, currentScope));
        return;
      }
      void loadSwarmBoards(false, currentScope);
    };
    const onSwarmOpen = () => {
      void loadSwarmBoards(false, scopeSessionIdRef.current);
    };
    window.addEventListener(SWARM_BOARDS_CHANGED_EVENT, onBoardsChanged);
    window.addEventListener("pi-web:swarm-panel-open", onSwarmOpen);
    return () => {
      window.removeEventListener(SWARM_BOARDS_CHANGED_EVENT, onBoardsChanged);
      window.removeEventListener("pi-web:swarm-panel-open", onSwarmOpen);
    };
  }, [loadSwarmBoards]);

  // Event-driven multiplex subscription ONLY while a swarm board is actively running
  const activeRunningSwarmIds = useMemo(
    () => swarmBoards
      .filter((b) => b.status === "running" || b.status === "planning")
      .map((b) => b.id)
      .sort()
      .join(","),
    [swarmBoards],
  );

  useEffect(() => {
    if (!activeRunningSwarmIds || activeTopPanel === "swarm") return;
    const ids = activeRunningSwarmIds.split(",").filter(Boolean);
    const mux = getSharedClientEventMux();
    const unsubs: Array<() => void> = [];

    for (const swarmId of ids) {
      try {
        const unsub = mux.subscribe(`swarm:${swarmId}`, {
          onEvent(delivered) {
            const payload = delivered?.data;
            if (!payload || typeof payload !== "object") return;
            const rec = payload as { type?: string; board?: unknown; swarm?: unknown };
            if (rec.board || rec.swarm) {
              const nextSummary = normalizeSwarmBoardSummary(rec.board ?? rec.swarm);
              if (nextSummary) {
                const currentScope = scopeSessionIdRef.current;
                if (!isSwarmBoardOwnedBySession(nextSummary, currentScope)) return;
                setSwarmBoards((prev) => {
                  const idx = prev.findIndex((item) => item.id === nextSummary.id);
                  if (idx === -1) return [nextSummary, ...prev];
                  const copy = [...prev];
                  copy[idx] = nextSummary;
                  return copy;
                });
                return;
              }
            }
            if (
              rec.type === "board_updated" ||
              rec.type === "worker_updated" ||
              rec.type === "status" ||
              rec.type === "board_status" ||
              rec.type === "stopped" ||
              rec.type === "merge_completed" ||
              rec.type === "cleanup_completed"
            ) {
              // Lightweight event-driven resync on board/worker state transitions
              void fetch(`${SWARM_API_BASE}/${encodeURIComponent(swarmId)}`, {
                method: "GET",
                cache: "no-store",
                headers: { Accept: "application/json" },
              })
                .then((res) => (res.ok ? res.json() : null))
                .then((json) => {
                  if (!json) return;
                  const nextSummary = normalizeSwarmBoardSummary(json);
                  if (!nextSummary) return;
                  if (!isSwarmBoardOwnedBySession(nextSummary, scopeSessionIdRef.current)) return;
                  setSwarmBoards((prev) => {
                    const idx = prev.findIndex((item) => item.id === nextSummary.id);
                    if (idx === -1) return [nextSummary, ...prev];
                    const copy = [...prev];
                    copy[idx] = nextSummary;
                    return copy;
                  });
                })
                .catch(() => {});
            }
          },
        });
        unsubs.push(unsub);
      } catch {
        // Optional multiplex hook.
      }
    }

    return () => {
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {}
      }
    };
  }, [activeRunningSwarmIds, activeTopPanel]);

  const snapshot = useMemo(
    () =>
      buildUnifiedTasksSnapshot({
        piSubagents: activeSessionFamily?.subagents ?? [],
        runningSessionIds,
        codexSubagents: codexSessionId ? codexSubagents : [],
        codexParentActive: parentCodexRunning,
        codexSubagentEngine: nativeSubagentEngine,
        swarmBoards,
        locale,
      }),
    [
      activeSessionFamily?.subagents,
      codexSessionId,
      codexSubagents,
      locale,
      nativeSubagentEngine,
      parentCodexRunning,
      runningSessionIds,
      swarmBoards,
    ],
  );

  const setSwarmBoardsFromPanel = useCallback((boards: SwarmBoardSummary[]) => {
    setSwarmBoards(filterSwarmBoardsForSession(boards, scopeSessionIdRef.current));
  }, []);

  return {
    snapshot,
    swarmBoards,
    codexSubagents,
    loading,
    refreshNow,
    setSwarmBoardsFromPanel,
  };
}
