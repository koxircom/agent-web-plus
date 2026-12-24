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
  captureReadReceipt,
  clearOptimisticRead,
  diffNativeUnreadLedger,
  isCurrentUnreadGeneration,
  nativeUnreadLedgerKey,
  persistNativeUnread,
  recordNativeUnreadDelta,
  recordOptimisticRead,
  recordUnreadCompletions,
  settleOptimisticRead,
  unreadGeneration,
  updateUnreadIds,
  type OptimisticReadGuardMap,
} from "@/lib/session-read-actions";
import { markProjectCompletionRead } from "@/lib/project-status-store";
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
  runningSessionIds?: ReadonlySet<string>;
  unreadSessionIds: Set<string>;
  unreadHydrated: boolean;
  setUnreadSessionIds: Dispatch<SetStateAction<Set<string>>>;
  setAllSessions: Dispatch<SetStateAction<SessionInfo[]>>;
  loadSessions: (showLoading?: boolean, force?: boolean, summary?: boolean) => Promise<void>;
  isMountedRef: MutableRefObject<boolean>;
  mountGenerationRef: MutableRefObject<number>;
  sidebarBridgeStateRef: MutableRefObject<SidebarBridgeMutableState>;
  inFlightCodexReadSyncRef?: MutableRefObject<Set<string>>;
  optimisticReadGuardRef?: MutableRefObject<OptimisticReadGuardMap>;
}) {
  const {
    executionEngine,
    selectedSessionId,
    runningSessionIds,
    unreadSessionIds,
    unreadHydrated,
    setUnreadSessionIds,
    setAllSessions,
    loadSessions,
    isMountedRef,
    mountGenerationRef,
    sidebarBridgeStateRef,
    inFlightCodexReadSyncRef: externalInFlightCodexReadSyncRef,
    optimisticReadGuardRef: externalOptimisticReadGuardRef,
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

  const PENDING_EXPLICIT_ACK_TTL_MS = 20_000;
  const fallbackInFlightCodexReadSyncRef = useRef<Set<string>>(new Set());
  const inFlightCodexReadSyncRef = externalInFlightCodexReadSyncRef ?? fallbackInFlightCodexReadSyncRef;
  const pendingCodexReadResyncRef = useRef<Map<string, number>>(new Map());
  const fallbackOptimisticReadGuardRef = useRef<OptimisticReadGuardMap>(new Map());
  const optimisticReadGuardRef = externalOptimisticReadGuardRef ?? fallbackOptimisticReadGuardRef;
  const pendingExplicitAckRef = useRef<Map<string, { queuedAt: number; generation: number }>>(new Map());
  const inFlightExplicitAckIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    optimisticReadGuardRef.current.clear();
    pendingCodexReadResyncRef.current.clear();
    pendingExplicitAckRef.current.clear();
    inFlightExplicitAckIdsRef.current.clear();
  }, [executionEngine, optimisticReadGuardRef]);
  useEffect(() => {
    if (!runningSessionIds || runningSessionIds.size === 0 || pendingExplicitAckRef.current.size === 0) return;
    for (const id of runningSessionIds) {
      pendingExplicitAckRef.current.delete(id);
    }
  }, [runningSessionIds]);
  const syncCodexReadToNative = useCallback((ids: readonly string[], readAt = Date.now()) => {
    const runOne = (id: string, expectedReadAt: number) => {
      if (!id.startsWith("codex:")) return;
      if (inFlightCodexReadSyncRef.current.has(id)) {
        const prevQueued = pendingCodexReadResyncRef.current.get(id) ?? 0;
        pendingCodexReadResyncRef.current.set(id, Math.max(prevQueued, expectedReadAt));
        return;
      }
      inFlightCodexReadSyncRef.current.add(id);
      void fetch(`/api/sessions/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "read" }),
      })
        .catch(() => {})
        .finally(() => {
          inFlightCodexReadSyncRef.current.delete(id);
          const resyncReadAt = pendingCodexReadResyncRef.current.get(id);
          if (resyncReadAt !== undefined) {
            pendingCodexReadResyncRef.current.delete(id);
            if (!sidebarBridgeStateRef.current.unreadSessionIds.has(id)) {
              runOne(id, resyncReadAt);
              return;
            }
          }
          settleOptimisticRead(optimisticReadGuardRef.current, [id], Date.now(), expectedReadAt);
        });
    };
    for (const id of ids) runOne(id, readAt);
  }, [inFlightCodexReadSyncRef, optimisticReadGuardRef, sidebarBridgeStateRef]);

  const markSessionsRead = useCallback((ids: readonly string[], explicit = false) => {
    if (!sidebarBridgeStateRef.current.unreadHydrated) return;
    const frozenIds = [...new Set(ids)];
    const engine = sidebarBridgeStateRef.current.executionEngine;
    const hadLocalUnread = frozenIds.some((id) => sidebarBridgeStateRef.current.unreadSessionIds.has(id));
    const hasNativeUnread = engine === "codex" && (hadLocalUnread || frozenIds.some((id) =>
      sidebarBridgeStateRef.current.allSessions.some((session) => session.id === id && session.unread === true)));
    if (explicit && sidebarBridgeStateRef.current.unreadHydrated) {
      const envelope = (window as unknown as { __PI_WEB_TAB_STATUS_CONTEXT__?: unknown }).__PI_WEB_TAB_STATUS_CONTEXT__;
      const nowPerf = performance.now();
      const envObj = envelope as { engine?: unknown; observedAt?: unknown } | undefined;
      const isEnvelopeStaleOrMissing = !envObj
        || envObj.engine !== engine
        || typeof envObj.observedAt !== "number"
        || !Number.isFinite(envObj.observedAt)
        || nowPerf < envObj.observedAt
        || nowPerf - envObj.observedAt >= 12_000;
      for (const id of frozenIds) {
        if (captureReadReceipt(envelope, engine, id, nowPerf)) {
          pendingExplicitAckRef.current.delete(id);
          void acknowledgeExplicitRead(envelope, engine, id, nowPerf);
        } else if (isEnvelopeStaleOrMissing && (hadLocalUnread || hasNativeUnread)) {
          // Tab woke up after >12s with a stale snapshot: record queuedAt + generation
          // so we retry server acknowledgement once a fresh snapshot arrives, without ever
          // swallowing a newer completion or running session.
          pendingExplicitAckRef.current.set(id, {
            queuedAt: Date.now(),
            generation: unreadGeneration(id),
          });
        } else {
          pendingExplicitAckRef.current.delete(id);
        }
      }
    }
    const readStamp = Date.now();
    if (hadLocalUnread || hasNativeUnread) {
      recordOptimisticRead(optimisticReadGuardRef.current, frozenIds, readStamp);
    }
    if (hasNativeUnread) {
      const idSet = new Set(frozenIds);
      sidebarBridgeStateRef.current.allSessions = sidebarBridgeStateRef.current.allSessions.map((session) =>
        idSet.has(session.id) && session.unread === true ? { ...session, unread: false } : session,
      );
      setAllSessions((prev) => {
        let changed = false;
        const next = prev.map((session) => {
          if (idSet.has(session.id) && session.unread === true) {
            changed = true;
            return { ...session, unread: false };
          }
          return session;
        });
        return changed ? next : prev;
      });
      syncCodexReadToNative(frozenIds, readStamp);
    }
    let watermarkUpdated = false;
    for (const id of frozenIds) {
      markProjectCompletionRead(id);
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
    setUnreadSessionIds((prev) => {
      const next = updateUnreadIds(prev, frozenIds, false);
      return next.size === prev.size ? prev : next;
    });
  }, [optimisticReadGuardRef, setAllSessions, setUnreadSessionIds, sidebarBridgeStateRef, syncCodexReadToNative]);

  const prevSelectedSessionIdRef = useRef<string | null>(selectedSessionId);
  useEffect(() => {
    const prev = prevSelectedSessionIdRef.current;
    prevSelectedSessionIdRef.current = selectedSessionId;
    if (!selectedSessionId || selectedSessionId === prev) return;
    if (!sidebarBridgeStateRef.current.unreadHydrated) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    markSessionsRead([selectedSessionId], true);
  }, [selectedSessionId, markSessionsRead, sidebarBridgeStateRef]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const ledgerKey = nativeUnreadLedgerKey(executionEngine);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== ledgerKey || !sidebarBridgeStateRef.current.unreadHydrated) return;
      const { newlyRead, newlyUnread } = diffNativeUnreadLedger(event.oldValue, event.newValue);
      if (!newlyRead.length && !newlyUnread.length) return;
      if (newlyUnread.length > 0) {
        recordUnreadCompletions(newlyUnread);
        clearOptimisticRead(optimisticReadGuardRef.current, newlyUnread);
        for (const id of newlyUnread) {
          pendingExplicitAckRef.current.delete(id);
          pendingCodexReadResyncRef.current.delete(id);
        }
      }
      if (newlyRead.length > 0) {
        const stamp = Date.now();
        recordOptimisticRead(optimisticReadGuardRef.current, newlyRead, stamp);
        settleOptimisticRead(optimisticReadGuardRef.current, newlyRead, stamp, stamp);
      }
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
  }, [executionEngine, optimisticReadGuardRef, setUnreadSessionIds, sidebarBridgeStateRef]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let scheduledTimer: ReturnType<typeof setTimeout> | null = null;
    const flushPendingExplicitAcks = (envelope: unknown) => {
      if (pendingExplicitAckRef.current.size === 0) return;
      const envObj = envelope as {
        engine?: unknown;
        observedAt?: unknown;
        payload?: {
          runningSessionIds?: unknown;
          completionReview?: { available?: unknown };
        };
      } | undefined;
      if (!envObj || envObj.engine !== executionEngine || !envObj.payload) return;
      const nowPerf = performance.now();
      const nowMs = Date.now();
      if (typeof envObj.observedAt !== "number" || !Number.isFinite(envObj.observedAt) || nowPerf < envObj.observedAt || nowPerf - envObj.observedAt >= 12_000) {
        return;
      }
      const runningSet = new Set<string>(
        Array.isArray(envObj.payload.runningSessionIds)
          ? envObj.payload.runningSessionIds.filter((id): id is string => typeof id === "string")
          : [],
      );
      const reviewAvailable = envObj.payload.completionReview?.available === true;
      for (const [id, entry] of [...pendingExplicitAckRef.current.entries()]) {
        if (nowMs - entry.queuedAt > PENDING_EXPLICIT_ACK_TTL_MS) {
          pendingExplicitAckRef.current.delete(id);
          continue;
        }
        // Abort retry if session resumed running, received a newer completion, or was marked unread.
        if (
          runningSet.has(id)
          || !isCurrentUnreadGeneration(id, entry.generation)
          || sidebarBridgeStateRef.current.unreadSessionIds.has(id)
        ) {
          pendingExplicitAckRef.current.delete(id);
          continue;
        }
        if (inFlightExplicitAckIdsRef.current.has(id)) continue;
        const receipt = captureReadReceipt(envelope, executionEngine, id, nowPerf);
        if (!receipt) {
          if (reviewAvailable) {
            // Review snapshot is available and reports no pending turns for this session.
            pendingExplicitAckRef.current.delete(id);
          }
          continue;
        }
        inFlightExplicitAckIdsRef.current.add(id);
        void acknowledgeExplicitRead(envelope, executionEngine, id, nowPerf)
          .then((ok) => {
            if (ok) {
              const current = pendingExplicitAckRef.current.get(id);
              if (current === entry) pendingExplicitAckRef.current.delete(id);
            }
          })
          .finally(() => {
            inFlightExplicitAckIdsRef.current.delete(id);
          });
      }
    };
    const onProjectStatus = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      // Defer one macrotask so React's catalog completion effects run first and bump
      // unreadGeneration / unreadSessionIds before deciding whether to acknowledge.
      if (scheduledTimer !== null) clearTimeout(scheduledTimer);
      scheduledTimer = setTimeout(() => {
        scheduledTimer = null;
        flushPendingExplicitAcks(detail);
      }, 0);
    };
    window.addEventListener("pi-web-project-status", onProjectStatus);
    return () => {
      if (scheduledTimer !== null) clearTimeout(scheduledTimer);
      window.removeEventListener("pi-web-project-status", onProjectStatus);
    };
  }, [executionEngine, sidebarBridgeStateRef]);

  useEffect(() => {
    const viewed = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; engine?: string; generation?: number }>).detail;
      if (detail?.engine === executionEngine && detail.sessionId === selectedSessionId
          && isCurrentUnreadGeneration(detail.sessionId, detail.generation) && document.visibilityState === "visible") {
        const pendingEntry = pendingExplicitAckRef.current.get(detail.sessionId);
        const canRetryAck = Boolean(
          pendingEntry
          && Date.now() - pendingEntry.queuedAt <= PENDING_EXPLICIT_ACK_TTL_MS
          && isCurrentUnreadGeneration(detail.sessionId, pendingEntry.generation),
        );
        markSessionsRead([detail.sessionId], canRetryAck);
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
    optimisticReadGuardRef,
  };
}
