import { useCallback, useEffect, type MutableRefObject } from "react";
import type { AgentEventConnection } from "@/lib/agent-event-connection";
import type { DebugClientLease, DebugClientSession, DebugEventConnectionSnapshot } from "@/lib/debug-types";
import { peekPageId } from "@/lib/page-debug";
import { SESSION_LEASE_RENEW_INTERVAL_MS } from "./session-types-and-utils";

export interface SessionDebugSnapshotOptions {
  eventConnectionRef: MutableRefObject<AgentEventConnection | null>;
  sessionIdRef: MutableRefObject<string | null>;
  sessionPropIdRef: MutableRefObject<string | null>;
  sessionHookMountedRef: MutableRefObject<boolean>;
  pageHiddenRef: MutableRefObject<boolean>;
  agentRunningRef: MutableRefObject<boolean>;
  bashRunningRef: MutableRefObject<boolean>;
  isCompactingRef: MutableRefObject<boolean>;
  extensionUiCountRef: MutableRefObject<number>;
  eventStreamGraceActiveRef: MutableRefObject<boolean>;
  eventStreamGraceDueAtRef: MutableRefObject<number | null>;
  leaseDebugRef: MutableRefObject<Pick<DebugClientLease, "renewStartedAt" | "inFlightSince" | "requests" | "unanswered" | "errors" | "last">>;
  onDebugSnapshotReaderChange?: ((reader: (() => DebugClientSession) | null) => void) | undefined;
}

export function useSessionDebugSnapshot(options: SessionDebugSnapshotOptions) {
  const {
    eventConnectionRef,
    sessionIdRef,
    sessionPropIdRef,
    sessionHookMountedRef,
    pageHiddenRef,
    agentRunningRef,
    bashRunningRef,
    isCompactingRef,
    extensionUiCountRef,
    eventStreamGraceActiveRef,
    eventStreamGraceDueAtRef,
    leaseDebugRef,
    onDebugSnapshotReaderChange,
  } = options;

  const readDebugSnapshot = useCallback((): DebugClientSession => {
    let connection: DebugEventConnectionSnapshot | null = null;
    try {
      connection = eventConnectionRef.current?.snapshot?.() ?? null;
    } catch {
      connection = null;
    }
    const sid = sessionIdRef.current;
    const lease = leaseDebugRef.current;
    return {
      pageId: peekPageId(),
      sessionId: sid,
      selectedSessionId: sessionPropIdRef.current,
      mounted: sessionHookMountedRef.current,
      wantsStream: Boolean(
        sessionHookMountedRef.current
        && sid
        && sessionIdRef.current === sid
        && !pageHiddenRef.current
        && (typeof document === "undefined" || document.visibilityState !== "hidden")
        && (agentRunningRef.current || eventStreamGraceActiveRef.current || sessionPropIdRef.current === sid),
      ),
      connection,
      released: { active: false, count: 0, lastAt: null },
      reattached: { count: 0, lastAt: null, lastReason: null },
      hiddenReleaseDueAt: null,
      hiddenGraceMs: 0,
      graceDueAt: eventStreamGraceDueAtRef.current,
      run: {
        agentRunning: agentRunningRef.current,
        bashRunning: bashRunningRef.current,
        compacting: isCompactingRef.current,
        dialogs: extensionUiCountRef.current,
      },
      lease: {
        renewIntervalMs: SESSION_LEASE_RENEW_INTERVAL_MS,
        renewStartedAt: lease.renewStartedAt,
        inFlightSince: lease.inFlightSince,
        requests: lease.requests,
        unanswered: lease.unanswered,
        errors: lease.errors,
        last: lease.last ? { ...lease.last, reply: lease.last.reply ? { ...lease.last.reply } : null } : null,
      },
    };
  }, [
    agentRunningRef,
    bashRunningRef,
    eventConnectionRef,
    eventStreamGraceActiveRef,
    eventStreamGraceDueAtRef,
    extensionUiCountRef,
    isCompactingRef,
    leaseDebugRef,
    pageHiddenRef,
    sessionHookMountedRef,
    sessionIdRef,
    sessionPropIdRef,
  ]);

  useEffect(() => {
    onDebugSnapshotReaderChange?.(readDebugSnapshot);
    return () => onDebugSnapshotReaderChange?.(null);
  }, [readDebugSnapshot, onDebugSnapshotReaderChange]);
}
