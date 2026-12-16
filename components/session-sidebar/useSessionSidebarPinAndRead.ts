import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-preferences-store";
import {
  persistReadWatermarksToServer,
  recordSessionReadWatermark,
  registerNativeWatermarksBridge,
  syncManifestReadWatermarks,
} from "@/lib/native-sidebar-watermarks";
import {
  acknowledgeExplicitRead,
  diffNativeUnreadLedger,
  isCurrentUnreadGeneration,
  nativeUnreadLedgerKey,
  persistNativeUnread,
  recordNativeUnreadDelta,
  recordUnreadCompletions,
  updateUnreadIds,
} from "@/lib/session-read-actions";
import { saveUnreadSessionIds, UNREAD_SESSIONS_STORAGE_KEY } from "./SessionSidebarPrimitives";
import type { SessionInfo } from "@/lib/types";

export interface SidebarBridgeMutableState {
  allSessions: SessionInfo[];
  unreadSessionIds: Set<string>;
  executionEngine: "pi" | "codex" | "acp";
  unreadHydrated: boolean;
}

export function useSessionSidebarPinAndRead(options: {
  executionEngine: "pi" | "codex" | "acp";
  selectedSessionId: string | null;
  unreadSessionIds: Set<string>;
  unreadHydrated: boolean;
  setUnreadSessionIds: Dispatch<SetStateAction<Set<string>>>;
  setAllSessions: Dispatch<SetStateAction<SessionInfo[]>>;
  loadSessions: (showLoading?: boolean, force?: boolean, summary?: boolean) => Promise<void>;
  isMountedRef: MutableRefObject<boolean>;
  mountGenerationRef: MutableRefObject<number>;
  sidebarBridgeStateRef: MutableRefObject<SidebarBridgeMutableState>;
}) {
  const {
    executionEngine,
    selectedSessionId,
    unreadSessionIds,
    unreadHydrated,
    setUnreadSessionIds,
    setAllSessions,
    loadSessions,
    isMountedRef,
    mountGenerationRef,
    sidebarBridgeStateRef,
  } = options;

  const [pinActionError, setPinActionError] = useState<string | null>(null);
  const [inFlightPinSessionIds, setInFlightPinSessionIds] = useState<ReadonlySet<string>>(new Set());
  const inFlightPinsRef = useRef<Map<string, Promise<boolean>>>(new Map());
  useEffect(() => { setPinActionError(null); }, [executionEngine]);

  const toggleNativeSessionPin = useCallback(async (sessionId: string): Promise<boolean> => {
    if (typeof sessionId !== "string" || !sessionId) {
      throw new Error("会话 ID 无效");
    }
    const inFlight = inFlightPinsRef.current.get(sessionId);
    if (inFlight) return inFlight;

    const currentGeneration = mountGenerationRef.current;
    const currentEngine = sidebarBridgeStateRef.current.executionEngine;
    setPinActionError(null);

    const promise = (async () => {
      const all = sidebarBridgeStateRef.current.allSessions;
      const target = all.find((s) => s.id === sessionId);
      if (!target) throw new Error("会话不存在");
      if (currentEngine !== "codex" || !isMountedRef.current
          || !sessionId.startsWith("codex:") || target.nativeMetadata?.pinningSupported !== true
          || typeof target.pinned !== "boolean") {
        throw new Error("该会话不支持原生置顶操作");
      }
      const targetAction = target.pinned ? "unpin" : "pin";
      const targetPinned = targetAction === "pin";

      let res: Response;
      try {
        res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: targetAction }),
        });
      } catch (err) {
        if (isMountedRef.current && mountGenerationRef.current === currentGeneration
            && sidebarBridgeStateRef.current.executionEngine === currentEngine) {
          void loadSessions(false, true);
        }
        throw err;
      }

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (isMountedRef.current && mountGenerationRef.current === currentGeneration
            && sidebarBridgeStateRef.current.executionEngine === currentEngine) {
          void loadSessions(false, true);
        }
        throw new Error(data?.error || `置顶操作失败 (HTTP ${res.status})`);
      }
      const data = await res.json().catch(() => ({}));
      if (data?.ok !== true || !data.session || data.session.id !== sessionId
          || typeof data.session.pinned !== "boolean" || data.session.pinned !== targetPinned) {
        if (isMountedRef.current && mountGenerationRef.current === currentGeneration
            && sidebarBridgeStateRef.current.executionEngine === currentEngine) {
          void loadSessions(false, true);
        }
        throw new Error(data?.error || "置顶操作未获得原生确认");
      }
      const nextPinned = data.session.pinned;
      if (isMountedRef.current && mountGenerationRef.current === currentGeneration
          && sidebarBridgeStateRef.current.executionEngine === currentEngine) {
        setAllSessions((prev) => prev.map((s) => (s.id === sessionId ? { ...s, pinned: nextPinned } : s)));
        sidebarBridgeStateRef.current.allSessions = sidebarBridgeStateRef.current.allSessions.map((s) =>
          s.id === sessionId ? { ...s, pinned: nextPinned } : s);
        void loadSessions(false, true);
      }
      return nextPinned;
    })();

    inFlightPinsRef.current.set(sessionId, promise);
    setInFlightPinSessionIds((prev) => new Set(prev).add(sessionId));

    try {
      return await promise;
    } catch (error) {
      if (isMountedRef.current && mountGenerationRef.current === currentGeneration) {
        setPinActionError(error instanceof Error ? error.message : String(error));
      }
      throw error;
    } finally {
      if (inFlightPinsRef.current.get(sessionId) === promise) {
        inFlightPinsRef.current.delete(sessionId);
        setInFlightPinSessionIds((prev) => {
          if (!prev.has(sessionId)) return prev;
          const next = new Set(prev);
          next.delete(sessionId);
          return next;
        });
      }
    }
  }, [isMountedRef, loadSessions, mountGenerationRef, setAllSessions, sidebarBridgeStateRef]);

  const inFlightCodexReadSyncRef = useRef<Set<string>>(new Set());
  const syncCodexReadToNative = useCallback((ids: readonly string[]) => {
    for (const id of ids) {
      if (!id.startsWith("codex:") || inFlightCodexReadSyncRef.current.has(id)) continue;
      inFlightCodexReadSyncRef.current.add(id);
      void fetch(`/api/sessions/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "read" }),
      })
        .catch(() => {})
        .finally(() => {
          inFlightCodexReadSyncRef.current.delete(id);
        });
    }
  }, []);

  const markSessionsRead = useCallback((ids: readonly string[], explicit = false) => {
    if (!sidebarBridgeStateRef.current.unreadHydrated) return;
    const frozenIds = [...new Set(ids)];
    const engine = sidebarBridgeStateRef.current.executionEngine;
    if (explicit && sidebarBridgeStateRef.current.unreadHydrated) {
      const envelope = (window as unknown as { __PI_WEB_TAB_STATUS_CONTEXT__?: unknown }).__PI_WEB_TAB_STATUS_CONTEXT__;
      for (const id of frozenIds) void acknowledgeExplicitRead(envelope, engine, id, performance.now());
    }
    const hadLocalUnread = frozenIds.some((id) => sidebarBridgeStateRef.current.unreadSessionIds.has(id));
    const hasNativeUnread = engine === "codex" && (hadLocalUnread || frozenIds.some((id) =>
      sidebarBridgeStateRef.current.allSessions.some((session) => session.id === id && session.unread === true)));
    if (hasNativeUnread) {
      syncCodexReadToNative(frozenIds);
    }
    let watermarkUpdated = false;
    for (const id of frozenIds) {
      const sessionMeta = sidebarBridgeStateRef.current.allSessions.find((session) => session.id === id);
      if (recordSessionReadWatermark(id, sessionMeta ? { id, messageCount: sessionMeta.messageCount } : { id }, { hasLoadedSession: Boolean(sessionMeta) })) {
        watermarkUpdated = true;
      }
    }
    if (watermarkUpdated) {
      void persistReadWatermarksToServer();
    }
    if (!hadLocalUnread) {
      recordNativeUnreadDelta(window.localStorage, UNREAD_SESSIONS_STORAGE_KEY, engine, frozenIds, false, { onlyIfTracked: true });
      return;
    }
    sidebarBridgeStateRef.current.unreadSessionIds = updateUnreadIds(sidebarBridgeStateRef.current.unreadSessionIds, frozenIds, false);
    saveUnreadSessionIds(sidebarBridgeStateRef.current.unreadSessionIds, engine, { ids: frozenIds, unread: false });
    setUnreadSessionIds((prev) => updateUnreadIds(prev, frozenIds, false));
  }, [setUnreadSessionIds, sidebarBridgeStateRef, syncCodexReadToNative]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const ledgerKey = nativeUnreadLedgerKey(executionEngine);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== ledgerKey || !sidebarBridgeStateRef.current.unreadHydrated) return;
      const { newlyRead, newlyUnread } = diffNativeUnreadLedger(event.oldValue, event.newValue);
      if (!newlyRead.length && !newlyUnread.length) return;
      if (newlyUnread.length > 0) recordUnreadCompletions(newlyUnread);
      let next = updateUnreadIds(sidebarBridgeStateRef.current.unreadSessionIds, newlyRead, false);
      next = updateUnreadIds(next, newlyUnread, true);
      sidebarBridgeStateRef.current.unreadSessionIds = next;
      try { persistNativeUnread(window.sessionStorage, executionEngine, next); } catch { /* Storage unavailable. */ }
      setUnreadSessionIds((prev) => {
        let updated = updateUnreadIds(prev, newlyRead, false);
        updated = updateUnreadIds(updated, newlyUnread, true);
        return updated.size === prev.size && [...updated].every((id) => prev.has(id)) ? prev : updated;
      });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [executionEngine, setUnreadSessionIds, sidebarBridgeStateRef]);

  useEffect(() => {
    const viewed = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; engine?: string; generation?: number }>).detail;
      if (detail?.engine === executionEngine && detail.sessionId === selectedSessionId
          && isCurrentUnreadGeneration(detail.sessionId, detail.generation) && document.visibilityState === "visible") {
        markSessionsRead([detail.sessionId]);
      }
    };
    window.addEventListener("pi-web-session-content-viewed", viewed);
    return () => window.removeEventListener("pi-web-session-content-viewed", viewed);
  }, [executionEngine, selectedSessionId, markSessionsRead]);

  useEffect(() => registerNativeWatermarksBridge(), []);

  useEffect(() => {
    if (!unreadHydrated) return;
    window.dispatchEvent(new Event("pi-web-unread-hydrated"));
    if (!isEnhancementPluginEnabled("session-pin-archive")) return;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    let cancelled = false;
    const runSync = () => {
      if (!cancelled) void syncManifestReadWatermarks();
    };
    if (typeof win.requestIdleCallback === "function") {
      const idleId = win.requestIdleCallback(runSync, { timeout: 1200 });
      return () => {
        cancelled = true;
        win.cancelIdleCallback?.(idleId);
      };
    }
    const timer = window.setTimeout(runSync, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [unreadHydrated]);

  useEffect(() => {
    if (unreadHydrated) saveUnreadSessionIds(unreadSessionIds, executionEngine);
  }, [unreadHydrated, unreadSessionIds, executionEngine]);

  return {
    pinActionError,
    setPinActionError,
    inFlightPinSessionIds,
    toggleNativeSessionPin,
    markSessionsRead,
    inFlightCodexReadSyncRef,
  };
}
