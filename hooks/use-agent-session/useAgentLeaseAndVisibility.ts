import { useEffect, type MutableRefObject } from "react";
import type { AgentEventConnection } from "@/lib/agent-event-connection";
import type { DebugStreamCloseReason } from "@/lib/debug-types";
import type { DebugClientLease } from "@/lib/debug-types";
import { initializeNativeComposerModeStore } from "@/lib/native-composer-mode-store";
import type { SessionData } from "./session-types-and-utils";

export interface AgentLeaseAndVisibilityOptions {
  sessionId: string | null;
  sessionPending?: boolean;
  dataSessionId: string | null;
  agentRunning: boolean;
  sessionIdRef: MutableRefObject<string | null>;
  sessionPropIdRef: MutableRefObject<string | null>;
  dataRef: MutableRefObject<SessionData | null>;
  sessionHookMountedRef: MutableRefObject<boolean>;
  pageHiddenRef: MutableRefObject<boolean>;
  eventConnectionRef: MutableRefObject<AgentEventConnection | null>;
  leaseDebugRef: MutableRefObject<Pick<DebugClientLease, "renewStartedAt" | "inFlightSince" | "requests" | "unanswered" | "errors" | "last">>;
  maintainEventsConnected: (sid: string) => void;
  closeEvents: (reason?: DebugStreamCloseReason) => void;
  reconcileRunningAgent: () => void;
}

export function useAgentLeaseAndVisibility(options: AgentLeaseAndVisibilityOptions) {
  const {
    sessionId,
    sessionPending = false,
    dataSessionId,
    agentRunning,
    sessionIdRef,
    sessionPropIdRef,
    dataRef,
    sessionHookMountedRef,
    pageHiddenRef,
    eventConnectionRef,
    leaseDebugRef,
    maintainEventsConnected,
    closeEvents,
    reconcileRunningAgent,
  } = options;

  useEffect(() => {
    const sid = sessionId;
    if (!sid || sessionPending || dataSessionId !== sid) return;
    sessionHookMountedRef.current = true;
    maintainEventsConnected(sid);
    return () => {
      if (typeof window !== "undefined") initializeNativeComposerModeStore(window).invalidateReads(sid);
      if (sessionIdRef.current === sid) eventConnectionRef.current?.close();
    };
  }, [maintainEventsConnected, sessionId, sessionPending, dataSessionId, sessionHookMountedRef, sessionIdRef, eventConnectionRef]);

  useEffect(() => {
    const sid = sessionId;
    if (!sid || sessionPending) return;
    let disposed = false;
    let renewing = false;

    const renewLease = async () => {
      if (disposed || renewing) return;
      renewing = true;
      const lease = leaseDebugRef.current;
      const startedAt = Date.now();
      let httpStatus: number | null = null;
      let outcome: "reply" | "unanswered" | "error" = "error";
      let replySummary: DebugClientLease["last"] extends { reply: infer R } | null ? R : never = null;
      if (lease) {
        lease.inFlightSince = startedAt;
        lease.requests += 1;
      }
      try {
        const response = await fetch(`/api/agent/${encodeURIComponent(sid)}/lease`, {
          method: "POST",
          cache: "no-store",
        });
        httpStatus = response.status;
        if (!response.ok) return;
        const result = await response.json() as { renewed?: number; running?: boolean; awaitingInput?: boolean; subagentsActive?: boolean };
        outcome = "reply";
        replySummary = {
          running: result.running === true,
          awaitingInput: result.awaitingInput === true,
          subagentsActive: result.subagentsActive === true,
        };
        if (disposed) return;
        if (
          result.renewed === 0
          && dataRef.current?.sessionId === sid
          && sessionIdRef.current === sid
          && sessionPropIdRef.current === sid
        ) {
          closeEvents("rebuilt");
          maintainEventsConnected(sid);
        }
      } catch (err) {
        outcome = err instanceof TypeError ? "unanswered" : "error";
      } finally {
        if (lease) {
          const at = Date.now();
          lease.inFlightSince = null;
          if (outcome === "unanswered") lease.unanswered += 1;
          else if (outcome === "error") lease.errors += 1;
          lease.last = { at, durationMs: Math.max(0, at - startedAt), outcome, httpStatus, reply: replySummary };
        }
        renewing = false;
      }
    };

    leaseDebugRef.current.renewStartedAt = Date.now();
    void renewLease();
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void renewLease();
    }, 30_000);
    const onVisible = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void renewLease();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("online", onVisible);
    window.addEventListener("pageshow", onVisible);
    return () => {
      disposed = true;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("online", onVisible);
      window.removeEventListener("pageshow", onVisible);
    };
  }, [sessionId, sessionPending, closeEvents, maintainEventsConnected, leaseDebugRef, dataRef, sessionIdRef, sessionPropIdRef]);

  useEffect(() => {
    if (sessionPending) {
      closeEvents();
      return;
    }
    const syncConnectionForVisibility = () => {
      const sid = sessionIdRef.current;
      const hidden = pageHiddenRef.current || (typeof document !== "undefined" && document.visibilityState === "hidden");
      if (hidden) {
        closeEvents();
        return;
      }
      if (sid && sessionHookMountedRef.current && sessionPropIdRef.current === sid) {
        maintainEventsConnected(sid);
      }
    };

    syncConnectionForVisibility();
    const interval = agentRunning ? setInterval(() => reconcileRunningAgent(), 2500) : null;
    const onVisible = (event?: Event) => {
      if (event?.type === "pagehide") pageHiddenRef.current = true;
      else if (event?.type === "pageshow" || document.visibilityState === "visible") pageHiddenRef.current = false;
      syncConnectionForVisibility();
      if (!pageHiddenRef.current && (typeof document === "undefined" || document.visibilityState === "visible")) {
        reconcileRunningAgent();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("pageshow", onVisible);
    window.addEventListener("pagehide", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      if (interval !== null) clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("pageshow", onVisible);
      window.removeEventListener("pagehide", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [agentRunning, sessionPending, closeEvents, maintainEventsConnected, pageHiddenRef, reconcileRunningAgent, sessionHookMountedRef, sessionIdRef, sessionPropIdRef]);
}
