import { useCallback, useEffect, useEffectEvent, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { AgentEventConnection } from "@/lib/agent-event-connection";
import type { DebugStreamCloseReason } from "@/lib/debug-types";
import { initializeNativeComposerModeStore, parseComposerModeStatus } from "@/lib/native-composer-mode-store";
import { settleTaskTiming, type NativeTaskClock } from "@/lib/native-task-clock";
import { isStreamingPromptDispatchingForSession } from "@/lib/agent-client";
import { getPendingPromptSubmissions, mergeServerPromptSubmissions, type PendingPromptSubmission } from "@/lib/prompt-submissions";
import type { LiveAssistantRunIdentity } from "@/lib/prompt-recovery";
import { bumpSessionEpoch } from "@/lib/session-sync-client";
import type { streamReducer } from "@/lib/streaming-message";
import type { ExtensionStatusItem, ExtensionWidgetItem, ToolResultMessage } from "@/lib/types";
import {
  asConcreteThinkingLevel,
  assistantRunIdentityFor,
  BASH_STATE_RECONCILE_MS,
  delay,
  EVENT_STREAM_IDLE_GRACE_MS,
  NATIVE_STATE_HEADERS,
  normalizeQueuedMessages,
  PROMPT_SETTLE_POLL_MS,
  RUNTIME_IDLE_CHECK_TIMEOUT_MS,
  type AgentPhase,
  type AgentStateResponse,
  type ConcreteThinkingLevel,
  type QueuedMessages,
  type SessionData,
} from "./session-types-and-utils";

export interface SessionReconciliationOptions {
  sessionId: string | null;
  sessionPending?: boolean;
  sessionPath?: string;
  sessionModified?: string;
  sessionRefreshKey?: number | string;
  sessionRunning?: boolean;
  agentRunning: boolean;
  sessionIdRef: MutableRefObject<string | null>;
  sessionPropIdRef: MutableRefObject<string | null>;
  sessionHookMountedRef: MutableRefObject<boolean>;
  agentRunningRef: MutableRefObject<boolean>;
  bashRunningRef: MutableRefObject<boolean>;
  stopRequestedRef: MutableRefObject<boolean>;
  preparationRef: MutableRefObject<AbortController | null>;
  sdkAgentActiveRef: MutableRefObject<boolean>;
  rpcPromptPendingRef: MutableRefObject<boolean>;
  promptRunIdRef: MutableRefObject<number>;
  notifiedPromptRunIdRef: MutableRefObject<number>;
  agentStateRevisionRef: MutableRefObject<number>;
  settingsEventRevisionRef: MutableRefObject<number>;
  bashRecoveryIdRef: MutableRefObject<number>;
  dataRef: MutableRefObject<SessionData | null>;
  activeLeafIdRef: MutableRefObject<string | null>;
  assistantRunIdentityRef: MutableRefObject<LiveAssistantRunIdentity | null>;
  nativeTaskClockRef: MutableRefObject<NativeTaskClock | null>;
  eventConnectionRef: MutableRefObject<AgentEventConnection | null>;
  eventStreamGraceActiveRef: MutableRefObject<boolean>;
  eventStreamGraceTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  eventStreamGraceGenerationRef: MutableRefObject<number>;
  setAgentRunning: Dispatch<SetStateAction<boolean>>;
  setNativeTaskClock: Dispatch<SetStateAction<NativeTaskClock | null>>;
  setAgentPhase: Dispatch<SetStateAction<AgentPhase>>;
  setRetryInfo: Dispatch<SetStateAction<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>>;
  setActiveToolResults: Dispatch<SetStateAction<Map<string, ToolResultMessage>>>;
  dispatch: Dispatch<Parameters<typeof streamReducer>[1]>;
  setIsCompacting: Dispatch<SetStateAction<boolean>>;
  setAutoCompactionEnabled: Dispatch<SetStateAction<boolean>>;
  setQueuedMessages: (value: QueuedMessages) => void;
  setContextUsage: Dispatch<SetStateAction<{ percent: number | null; contextWindow: number; tokens: number | null; postCompaction?: boolean; compactedFromTokens?: number | null; isEstimate?: boolean } | null>>;
  setExtensionStatuses: Dispatch<SetStateAction<ExtensionStatusItem[]>>;
  setExtensionWidgets: Dispatch<SetStateAction<ExtensionWidgetItem[]>>;
  setBashRunning: Dispatch<SetStateAction<boolean>>;
  setPendingBash: Dispatch<SetStateAction<{ command: string; excludeFromContext: boolean } | null>>;
  cancelEventStreamGrace: () => void;
  closeEvents: (reason?: DebugStreamCloseReason) => void;
  loadSession: (sid: string, showLoading?: boolean, includeState?: boolean, options?: { force?: boolean }) => Promise<unknown>;
  syncLiveModel: (state?: AgentStateResponse, stateSid?: string) => void;
  recordNativeTaskTiming: (sid: string, timing: unknown, confirmedRunning?: boolean) => void;
  observeNativeTaskStart: (sid: string, taskId?: string) => void;
  finishPromptWithoutStreamRef: MutableRefObject<(sid?: string | null, runId?: number) => Promise<void>>;
  onAgentEnd?: () => void;
}

export function useSessionReconciliation(options: SessionReconciliationOptions) {
  const {
    sessionId,
    sessionPending = false,
    sessionPath,
    sessionModified,
    sessionRefreshKey,
    sessionRunning,
    agentRunning,
    sessionIdRef,
    sessionPropIdRef,
    sessionHookMountedRef,
    agentRunningRef,
    bashRunningRef,
    stopRequestedRef,
    preparationRef,
    sdkAgentActiveRef,
    rpcPromptPendingRef,
    promptRunIdRef,
    notifiedPromptRunIdRef,
    agentStateRevisionRef,
    settingsEventRevisionRef,
    bashRecoveryIdRef,
    dataRef,
    activeLeafIdRef,
    assistantRunIdentityRef,
    nativeTaskClockRef,
    eventConnectionRef,
    eventStreamGraceActiveRef,
    eventStreamGraceTimerRef,
    eventStreamGraceGenerationRef,
    setAgentRunning,
    setNativeTaskClock,
    setAgentPhase,
    setRetryInfo,
    setActiveToolResults,
    dispatch,
    setIsCompacting,
    setAutoCompactionEnabled,
    setQueuedMessages,
    setContextUsage,
    setExtensionStatuses,
    setExtensionWidgets,
    setBashRunning,
    setPendingBash,
    cancelEventStreamGrace,
    closeEvents,
    loadSession,
    syncLiveModel,
    recordNativeTaskTiming,
    observeNativeTaskStart,
    finishPromptWithoutStreamRef,
    onAgentEnd,
  } = options;

  const inboxFlightRef = useRef<{ sid: string; dirty: boolean; promise: Promise<void> } | null>(null);
  const refreshPromptInbox = useEffectEvent((sid: string): Promise<void> => {
    const current = inboxFlightRef.current;
    if (current?.sid === sid) { current.dirty = true; return current.promise; }
    const flight = { sid, dirty: false, promise: Promise.resolve() };
    flight.promise = Promise.resolve().then(async () => {
      do {
        flight.dirty = false;
        try {
          const response = await fetch(`/api/agent/${encodeURIComponent(sid)}?interactions=1`, { cache: "no-store" });
          if (!response.ok || sessionIdRef.current !== sid) break;
          const snapshot = await response.json();
          if (Array.isArray(snapshot.uncommittedPrompts)) mergeServerPromptSubmissions(snapshot.uncommittedPrompts.filter((row: PendingPromptSubmission) => row?.sessionId === sid));
        } catch {}
      } while (flight.dirty && sessionIdRef.current === sid);
    }).finally(() => { if (inboxFlightRef.current === flight) inboxFlightRef.current = null; });
    inboxFlightRef.current = flight;
    return flight.promise;
  });

  const settleUiStage = useCallback(() => {
    const wasRunning = agentRunningRef.current;
    agentRunningRef.current = false;
    setAgentRunning(false);
    const sid = sessionIdRef.current;
    if (sid) {
      const next = settleTaskTiming(nativeTaskClockRef.current, sid);
      if (next !== nativeTaskClockRef.current) {
        nativeTaskClockRef.current = next;
        setNativeTaskClock(next);
      }
    }
    setAgentPhase(null);
    setRetryInfo(null);
    setActiveToolResults(new Map());
    dispatch({ type: "end" });
    return wasRunning;
  }, [agentRunningRef, dispatch, nativeTaskClockRef, sessionIdRef, setActiveToolResults, setAgentPhase, setAgentRunning, setNativeTaskClock, setRetryInfo]);

  const notifyPromptStage = useCallback((runId: number) => {
    if (notifiedPromptRunIdRef.current === runId) return false;
    notifiedPromptRunIdRef.current = runId;
    onAgentEnd?.();
    return true;
  }, [notifiedPromptRunIdRef, onAgentEnd]);

  const scheduleEventStreamClose = useCallback((sid: string) => {
    if (sessionPropIdRef.current === sid) {
      cancelEventStreamGrace();
      return;
    }
    cancelEventStreamGrace();
    eventStreamGraceActiveRef.current = true;
    const generation = eventStreamGraceGenerationRef.current;

    const checkServerIdle = async () => {
      if (
        generation !== eventStreamGraceGenerationRef.current
        || sessionIdRef.current !== sid
        || !eventStreamGraceActiveRef.current
      ) return;

      try {
        const settingsRevision = settingsEventRevisionRef.current;
        const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`, { cache: "no-store", headers: NATIVE_STATE_HEADERS });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as { running?: boolean; runtimeAlive?: boolean; state?: AgentStateResponse };
        if (
          generation !== eventStreamGraceGenerationRef.current
          || sessionIdRef.current !== sid
          || !eventStreamGraceActiveRef.current
        ) return;

        const state = data.state;
        if (settingsEventRevisionRef.current === settingsRevision) syncLiveModel(state);
        const promptActive = Boolean(data.running && state && (state.isStreaming || state.isPromptRunning));
        if (promptActive) {
          eventStreamGraceActiveRef.current = false;
          eventStreamGraceTimerRef.current = null;
          sdkAgentActiveRef.current = Boolean(state?.isStreaming);
          rpcPromptPendingRef.current = Boolean(state?.isPromptRunning);
          agentRunningRef.current = true;
          setAgentRunning(true);
          setAgentPhase(state?.isStreaming ? { kind: "waiting_model" } : { kind: "running_command" });
          return;
        }

        if (data.running && state?.isCompacting) {
          setIsCompacting(true);
          eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), PROMPT_SETTLE_POLL_MS);
          return;
        }

        eventStreamGraceActiveRef.current = false;
        eventStreamGraceTimerRef.current = null;
        closeEvents();
      } catch {
        if (
          generation !== eventStreamGraceGenerationRef.current
          || sessionIdRef.current !== sid
          || !eventStreamGraceActiveRef.current
        ) return;
        eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), PROMPT_SETTLE_POLL_MS);
      }
    };

    eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), EVENT_STREAM_IDLE_GRACE_MS);
  }, [
    agentRunningRef,
    cancelEventStreamGrace,
    closeEvents,
    eventStreamGraceActiveRef,
    eventStreamGraceGenerationRef,
    eventStreamGraceTimerRef,
    rpcPromptPendingRef,
    sdkAgentActiveRef,
    sessionIdRef,
    sessionPropIdRef,
    setAgentPhase,
    setAgentRunning,
    setIsCompacting,
    settingsEventRevisionRef,
    syncLiveModel,
  ]);

  const waitForBashSettlement = useCallback(async (sid: string) => {
    const recoveryId = ++bashRecoveryIdRef.current;
    while (
      bashRecoveryIdRef.current === recoveryId
      && sessionHookMountedRef.current
      && sessionIdRef.current === sid
      && bashRunningRef.current
    ) {
      await delay(BASH_STATE_RECONCILE_MS);
      if (
        bashRecoveryIdRef.current !== recoveryId
        || !sessionHookMountedRef.current
        || sessionIdRef.current !== sid
        || !bashRunningRef.current
      ) return;

      try {
        const settingsRevision = settingsEventRevisionRef.current;
        const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`, { cache: "no-store", headers: NATIVE_STATE_HEADERS });
        if (!res.ok) continue;
        const data = await res.json() as { running?: boolean; state?: AgentStateResponse };
        if (
          bashRecoveryIdRef.current !== recoveryId
          || !sessionHookMountedRef.current
          || sessionIdRef.current !== sid
        ) return;
        if (settingsEventRevisionRef.current === settingsRevision) syncLiveModel(data.state);
        if (data.running && data.state?.isBashRunning) continue;
        bashRunningRef.current = false;
        setPendingBash(null);
        setBashRunning(false);
        await loadSession(sid);
        return;
      } catch {
        // Retry until session changes or unmounts.
      }
    }
  }, [bashRecoveryIdRef, bashRunningRef, loadSession, sessionHookMountedRef, sessionIdRef, setBashRunning, setPendingBash, settingsEventRevisionRef, syncLiveModel]);

  const reconcileAgentState = useCallback(async (sid: string) => {
    if (!agentRunningRef.current || sessionIdRef.current !== sid) return;
    const runId = promptRunIdRef.current;
    const revision = agentStateRevisionRef.current;
    const composerStore = typeof window === "undefined" ? null : initializeNativeComposerModeStore(window);
    const composerRead = composerStore?.beginRead(sid);
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`, { cache: "no-store", headers: NATIVE_STATE_HEADERS });
      if (!res.ok) return;
      const data = await res.json() as { running?: boolean; runtimeAlive?: boolean; state?: AgentStateResponse };
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid || promptRunIdRef.current !== runId
          || agentStateRevisionRef.current !== revision) return;
      const state = data.state;
      syncLiveModel(state);
      setIsCompacting(state?.isCompacting ?? false);
      setAutoCompactionEnabled(state?.autoCompactionEnabled ?? true);
      if (state?.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(state.queuedMessages));
      else if (!data.running && data.runtimeAlive !== true) setQueuedMessages({ steering: [], followUp: [] });
      if (state) {
        if (state.contextUsage !== undefined) setContextUsage(state.contextUsage ?? null);
        if (state.extensionStatuses !== undefined) {
          if (composerRead) composerStore?.commitRead(composerRead, parseComposerModeStatus(state.extensionStatuses));
          setExtensionStatuses(state.extensionStatuses ?? []);
        }
        if (state.extensionWidgets !== undefined) setExtensionWidgets(state.extensionWidgets ?? []);
      }
      const busy = data.running && state
        && (state.isStreaming || state.isPromptRunning || state.isCompacting || state.isRetrying);
      if (busy) {
        recordNativeTaskTiming(sid, state.taskTiming, true);
        if (nativeTaskClockRef.current?.sessionId !== sid || !nativeTaskClockRef.current.active) observeNativeTaskStart(sid);
        sdkAgentActiveRef.current = Boolean(state.isStreaming);
        const localSendInFlight = !stopRequestedRef.current && (
          Boolean(preparationRef.current)
          || isStreamingPromptDispatchingForSession(sid)
          || getPendingPromptSubmissions().some((row) => row.sessionId === sid && row.status === "sending")
        );
        rpcPromptPendingRef.current = Boolean(state.isPromptRunning || localSendInFlight);
        if (state.isStreaming) setAgentPhase(current => current?.kind === "waiting_followup" ? { kind: "waiting_model" } : current);
        return;
      }
      if (!agentRunningRef.current) return;
      if (!stopRequestedRef.current && (preparationRef.current || isStreamingPromptDispatchingForSession(sid) || getPendingPromptSubmissions().some(
        (row) => row.sessionId === sid && row.status === "sending",
      ))) return;
      await finishPromptWithoutStreamRef.current(sid, runId);
    } catch {
      // Transient polling errors are ignored; next tick retries.
    }
  }, [
    agentRunningRef,
    agentStateRevisionRef,
    finishPromptWithoutStreamRef,
    nativeTaskClockRef,
    observeNativeTaskStart,
    preparationRef,
    promptRunIdRef,
    recordNativeTaskTiming,
    rpcPromptPendingRef,
    sdkAgentActiveRef,
    sessionHookMountedRef,
    sessionIdRef,
    sessionPending,
    setAgentPhase,
    setAutoCompactionEnabled,
    setContextUsage,
    setExtensionStatuses,
    setExtensionWidgets,
    setIsCompacting,
    setQueuedMessages,
    stopRequestedRef,
    syncLiveModel,
  ]);

  /**
   * Ends the visible run for a terminal event (agent_settled / prompt_done).
   *
   * Pi terminal callbacks carry no task identity, so the runtime must still be
   * verified before the current task is closed. The full state read goes through
   * the session's get_state RPC and can stall behind post-turn work, which used
   * to leave the UI in "running" long after the run ended (the sidebar already
   * knew it was idle). The authoritative running snapshot is cheap and shares its
   * source with the sidebar's completion signal, so an idle snapshot settles the
   * UI immediately; anything else falls back to the full state check.
   */
  const settleAfterRuntimeCheck = useCallback(async (sid: string, runId: number) => {
    if (!sessionHookMountedRef.current || sessionIdRef.current !== sid || promptRunIdRef.current !== runId) return;
    if (!agentRunningRef.current) return;
    const admissionPending = !stopRequestedRef.current && (
      Boolean(preparationRef.current)
      || isStreamingPromptDispatchingForSession(sid)
      || getPendingPromptSubmissions().some((row) => row.sessionId === sid && row.status === "sending")
    );
    if (!admissionPending) {
      let idle: boolean | null = null;
      try {
        const res = await fetch("/api/agent/running?engine=pi", {
          cache: "no-store",
          signal: AbortSignal.timeout(RUNTIME_IDLE_CHECK_TIMEOUT_MS),
        });
        if (res.ok) {
          const payload = await res.json() as { runningSessionIds?: unknown };
          const ids = Array.isArray(payload?.runningSessionIds) ? payload.runningSessionIds : null;
          if (ids) idle = !ids.includes(sid);
        }
      } catch {
        idle = null;
      }
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid || promptRunIdRef.current !== runId) return;
      if (!agentRunningRef.current) return;
      if (idle === true) {
        await finishPromptWithoutStreamRef.current(sid, runId);
        return;
      }
    }
    await reconcileAgentState(sid);
  }, [
    agentRunningRef,
    finishPromptWithoutStreamRef,
    preparationRef,
    promptRunIdRef,
    reconcileAgentState,
    sessionHookMountedRef,
    sessionIdRef,
    stopRequestedRef,
  ]);

  const reconcileSelectedHistory = useEffectEvent(() => {
    if (sessionPending) return;
    const sid = session?.id ?? sessionIdRef.current;
    if (!sid || !sessionHookMountedRef.current || agentRunningRef.current) return;
    if (sid) {
      bumpSessionEpoch(sid);
      void loadSession(sid, false, true, { force: true });
    }
  });
  const session = sessionId ? { id: sessionId } : null;

  const revalidateSelectedHistory = useEffectEvent(() => {
    if (sessionPending) return;
    const sid = sessionId ?? sessionIdRef.current;
    if (!sid || !sessionHookMountedRef.current || agentRunningRef.current) return;
    void loadSession(sid);
  });

  const previousSessionRefreshKeyRef = useRef(sessionRefreshKey);
  useEffect(() => {
    if (previousSessionRefreshKeyRef.current === sessionRefreshKey) return;
    previousSessionRefreshKeyRef.current = sessionRefreshKey;
    if (sessionPending) return;
    revalidateSelectedHistory();
  }, [sessionRefreshKey, sessionPending]);

  const reconcileIdleRunningState = useCallback(async (sid: string) => {
    if (sessionPending || !sessionHookMountedRef.current || sessionIdRef.current !== sid || stopRequestedRef.current) return;
    const runId = promptRunIdRef.current;
    const revision = agentStateRevisionRef.current;
    const composerStore = typeof window === "undefined" ? null : initializeNativeComposerModeStore(window);
    const composerRead = composerStore?.beginRead(sid);
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`, { cache: "no-store", headers: NATIVE_STATE_HEADERS });
      if (!res.ok) return;
      const data = await res.json() as { running?: boolean; runtimeAlive?: boolean; state?: AgentStateResponse };
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid || agentRunningRef.current
          || stopRequestedRef.current || promptRunIdRef.current !== runId
          || agentStateRevisionRef.current !== revision) return;
      const state = data.state;
      const active = Boolean(data.running && state
        && (state.isStreaming || state.isPromptRunning || state.isCompacting || state.isRetrying));
      if (!active || !state) return;
      syncLiveModel(state, sid);
      setIsCompacting(state.isCompacting ?? false);
      setAutoCompactionEnabled(state.autoCompactionEnabled ?? true);
      if (state.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(state.queuedMessages));
      if (state.contextUsage !== undefined) setContextUsage(state.contextUsage ?? null);
      if (state.extensionStatuses !== undefined) {
        if (composerRead) composerStore?.commitRead(composerRead, parseComposerModeStatus(state.extensionStatuses));
        setExtensionStatuses(state.extensionStatuses ?? []);
      }
      if (state.extensionWidgets !== undefined) setExtensionWidgets(state.extensionWidgets ?? []);
      recordNativeTaskTiming(sid, state.taskTiming, true);
      if (nativeTaskClockRef.current?.sessionId !== sid || !nativeTaskClockRef.current.active) observeNativeTaskStart(sid);
      cancelEventStreamGrace();
      sdkAgentActiveRef.current = Boolean(state.isStreaming);
      rpcPromptPendingRef.current = Boolean(state.isPromptRunning);
      agentRunningRef.current = true;
      assistantRunIdentityRef.current = assistantRunIdentityFor(sid, dataRef.current, activeLeafIdRef.current, promptRunIdRef.current);
      setAgentRunning(true);
      setAgentPhase(state.isStreaming ? { kind: "waiting_model" } : { kind: "running_command" });
      dispatch({ type: "resume" });
      eventConnectionRef.current?.maintain(sid);
      void loadSession(sid, false, false, { force: true });
    } catch {
      // Transient polling failure; sidebar polling or visibility checks retry.
    }
  }, [
    activeLeafIdRef,
    agentRunningRef,
    agentStateRevisionRef,
    assistantRunIdentityRef,
    cancelEventStreamGrace,
    dataRef,
    dispatch,
    eventConnectionRef,
    loadSession,
    nativeTaskClockRef,
    observeNativeTaskStart,
    promptRunIdRef,
    recordNativeTaskTiming,
    rpcPromptPendingRef,
    sdkAgentActiveRef,
    sessionHookMountedRef,
    sessionIdRef,
    sessionPending,
    setAgentPhase,
    setAgentRunning,
    setAutoCompactionEnabled,
    setContextUsage,
    setExtensionStatuses,
    setExtensionWidgets,
    setIsCompacting,
    setQueuedMessages,
    stopRequestedRef,
    syncLiveModel,
  ]);

  const previousSessionRunningRef = useRef(sessionRunning);
  useEffect(() => {
    const wasRunning = previousSessionRunningRef.current;
    previousSessionRunningRef.current = sessionRunning;
    if (wasRunning === true && sessionRunning === false) reconcileSelectedHistory();
  }, [sessionRunning]);

  useEffect(() => {
    const sid = sessionId;
    if (!sid || sessionPending || sessionRunning !== true || agentRunning) return;
    void reconcileIdleRunningState(sid);
  }, [sessionRunning, agentRunning, sessionId, sessionPending, reconcileIdleRunningState]);

  const catalogHistorySource = sessionId ? `${sessionId}:${sessionPath ?? ""}:${sessionModified ?? ""}` : null;
  const previousCatalogHistorySourceRef = useRef(catalogHistorySource);
  const catalogHistoryDirtyRef = useRef(false);
  useEffect(() => {
    if (sessionPending) return;
    const prevSource = previousCatalogHistorySourceRef.current;
    if (prevSource !== catalogHistorySource) {
      previousCatalogHistorySourceRef.current = catalogHistorySource;
      const isInitialHydration = !prevSource || (Boolean(sessionId) && prevSource === `${sessionId}::`);
      if (!isInitialHydration) {
        catalogHistoryDirtyRef.current = true;
        if (sessionId) bumpSessionEpoch(sessionId);
      }
    }
    if (catalogHistoryDirtyRef.current && !agentRunning && !sessionRunning && sessionId) {
      catalogHistoryDirtyRef.current = false;
      void loadSession(sessionId);
    }
  }, [catalogHistorySource, agentRunning, sessionRunning, sessionId, sessionPending, loadSession]);

  return {
    refreshPromptInbox,
    settleUiStage,
    notifyPromptStage,
    scheduleEventStreamClose,
    waitForBashSettlement,
    reconcileAgentState,
    settleAfterRuntimeCheck,
  };
}
