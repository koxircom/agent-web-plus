"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { hasEngineCapability } from "@/lib/execution-engine-capabilities";
import { createCheckpointTranslator } from "./checkpoint-messages";
import "../app/checkpoint-ui.css";

export type DurableBackendType = "pi-durable-worker" | "journal-rpc";

export interface DurableWorkerCapabilitiesInfo {
  contextFilesCount: number;
  skillCount: number;
  mcpServersCount: number;
  mcpToolCount: number;
  extensionCount?: number;
  extensionToolCount?: number;
  deferredToolCount?: number;
  toolSearchEnabled?: boolean;
}

export interface DurableWorkerStatusInfo {
  enabled: boolean;
  backend: DurableBackendType;
  running: boolean;
  healthy: boolean;
  external?: boolean;
  pid: number | null;
  uptimeSeconds: number | null;
  storage: "sqlite-wal" | "json-journal";
  transport: "unix-socket" | "loopback-http" | "tcp-http" | "none";
  activeRuns: number;
  resumedCount: number;
  fallbackActive: boolean;
  capabilities?: DurableWorkerCapabilitiesInfo;
  reason?: string;
}

export interface DurableTaskGraphEntry {
  id: number;
  kind: string;
  sessionId: string | null;
  conversationId: number;
  status: "pending" | "running" | "waiting" | "sleeping" | "completing" | string;
  phase?: string;
  abortRequested: boolean;
  blocked?: string;
  until?: number;
}

export interface DurableTaskGraphSnapshot {
  totalTasks: number;
  activeTasks: number;
  sessionTasks: DurableTaskGraphEntry[];
  tasks?: DurableTaskGraphEntry[];
}

export interface DurableUnsafeToolRef {
  toolCallId: string;
  toolName: string;
  replaySafety: "safe" | "unsafe" | "unknown";
}

export interface DurableActiveRunSnapshot {
  runId: string;
  sessionId: string;
  turnId: string | null;
  mode: "durable" | "standard";
  status: string;
  startedAt: number;
  updatedAt: number;
  promptSummary?: string;
  checkpointRef?: string;
  restartChainCount: number;
  inFlightToolCount?: number;
  unsafeInFlightTools?: DurableUnsafeToolRef[];
}

export interface DurableInterruptedSnapshot {
  runId: string;
  sessionId: string;
  mode: "durable" | "standard";
  status: string;
  action:
    | "auto_continue"
    | "manual_review"
    | "circuit_open"
    | "blocked_user_stop"
    | "blocked_awaiting_input"
    | "cancelled"
    | "dismissed"
    | string;
  canAutoContinue: boolean;
  canManualResume: boolean;
  nextRestartChainCount: number;
  remainingAutoContinues: number;
  hasSideEffectTools: boolean;
  unsafeToolNames?: string[];
  promptSummary?: string;
  checkpointRef?: string;
  reason: string;
  updatedAt: number;
}

export interface DurableSessionStatusSnapshot {
  sessionId: string;
  activeRun: DurableActiveRunSnapshot | null;
  interrupted: DurableInterruptedSnapshot | null;
  latestRun?: DurableActiveRunSnapshot | null;
  recentContinuationCount: number;
  maxRestartChain: number;
  windowMs: number;
  circuitOpen: boolean;
}

export interface DurableConversationStateSnapshot {
  exists?: boolean;
  conversationId?: number | null;
  active?: boolean;
  latestEntryId?: number;
  runFailureReason?: string;
  runFailureDetail?: string;
}

export interface DurableApiSnapshot {
  ok: boolean;
  sessionId: string | null;
  backend: DurableBackendType;
  worker?: DurableWorkerStatusInfo;
  capabilities?: DurableWorkerCapabilitiesInfo | null;
  taskGraph?: DurableTaskGraphSnapshot;
  session?: DurableSessionStatusSnapshot | null;
  conversationState?: DurableConversationStateSnapshot | null;
  usageLimitRecovery?: {
    enabled: boolean;
    hasPending: boolean;
    plan?: {
      sessionId: string;
      runId: string;
      status: string;
      resetAt: number;
      wakeAt: number;
      expiresAt: number;
      consecutiveAutoResumes: number;
      reason: string;
      updatedAt: number;
    } | null;
  };
}

export type DurableBannerKind = "active" | "interrupted" | "circuit_open";

export interface DurableBannerModel {
  kind: DurableBannerKind;
  sessionId: string;
  backend: DurableBackendType;
  summary: string;
  activeTaskCount: number;
  primaryTaskId?: number;
  canResume: boolean;
  dismissOnCancel: boolean;
  unsafeToolCount: number;
  restartCount: number;
  maxRestartChain: number;
  checkpointRef?: string;
  turnId?: string | null;
  external?: boolean;
  extensionToolCount?: number;
  deferredToolCount?: number;
  toolSearchEnabled?: boolean;
}

export interface DurableActionResult {
  action: "resume" | "abort";
  notice?: string;
  continuePrompt?: string;
  dispatched?: boolean;
}

export interface DurableStatusBannerProps {
  sessionId: string | null | undefined;
  /** Increment to force an immediate status refresh. */
  refreshKey?: number;
  /** Polling interval in ms while mounted, visible, and actively running (default 15000ms; 0 disables polling). */
  pollIntervalMs?: number;
  /** Opens the checkpoint rollback modal from the "查看快照" button. */
  onOpenCheckpoints?: (targetTurnId?: string | null) => void;
  /** Optional fallback callback to dispatch `/durable ...` commands when the API is unavailable. */
  onSendCommand?: (command: string) => void | Promise<void>;
  /** Optional callback fired after a banner action succeeds. */
  onActionComplete?: (result: DurableActionResult) => void;
  /** Optional fetch override for tests. */
  fetchImpl?: typeof fetch;
}

export interface DurableStatusBannerViewProps {
  model: DurableBannerModel | null;
  busyAction: "resume" | "abort" | null;
  feedbackError: string | null;
  onResume: () => void;
  onCancelOrDismiss: () => void;
  onOpenCheckpoints?: (targetTurnId?: string | null) => void;
}

const DEFAULT_POLL_INTERVAL_MS = 15_000;
const ACTIVE_TASK_STATUSES = new Set(["pending", "running", "waiting", "sleeping", "completing"]);
const SUPPRESSED_INTERRUPTED_ACTIONS = new Set([
  "cancelled",
  "dismissed",
  "blocked_user_stop",
  "blocked_awaiting_input",
]);
const SUPPRESSED_INTERRUPTED_STATUSES = new Set(["cancelled", "dismissed", "completed", "aborted"]);

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function parseDurableApiSnapshot(data: unknown): DurableApiSnapshot | null {
  if (!isObjectRecord(data) || data.ok !== true) return null;
  const backend: DurableBackendType =
    data.backend === "pi-durable-worker" ? "pi-durable-worker" : "journal-rpc";
  const sessionId = typeof data.sessionId === "string" && data.sessionId.trim()
    ? data.sessionId.trim()
    : null;
  return {
    ok: true,
    sessionId,
    backend,
    worker: isObjectRecord(data.worker) ? (data.worker as unknown as DurableWorkerStatusInfo) : undefined,
    capabilities: isObjectRecord(data.capabilities)
      ? (data.capabilities as unknown as DurableWorkerCapabilitiesInfo)
      : undefined,
    taskGraph: isObjectRecord(data.taskGraph) ? (data.taskGraph as unknown as DurableTaskGraphSnapshot) : undefined,
    session: isObjectRecord(data.session) ? (data.session as unknown as DurableSessionStatusSnapshot) : null,
    conversationState: isObjectRecord(data.conversationState)
      ? (data.conversationState as unknown as DurableConversationStateSnapshot)
      : undefined,
    usageLimitRecovery: isObjectRecord(data.usageLimitRecovery)
      ? (data.usageLimitRecovery as unknown as DurableApiSnapshot["usageLimitRecovery"])
      : undefined,
  };
}

/**
 * Returns true only when the snapshot indicates active durable/sidecar work
 * that still needs periodic polling. Idle sessions must never arm an interval.
 */
export function hasActiveDurableWork(snapshot: DurableApiSnapshot | null): boolean {
  if (!snapshot || !snapshot.ok) return false;
  if (typeof snapshot.worker?.activeRuns === "number" && snapshot.worker.activeRuns > 0) {
    return true;
  }
  const activeRun = snapshot.session?.activeRun;
  if (
    activeRun
    && (
      activeRun.status === "running"
      || (activeRun.status === "active" && activeRun.mode === "durable")
    )
  ) {
    return true;
  }
  const sessionTasks = snapshot.taskGraph?.sessionTasks;
  if (
    Array.isArray(sessionTasks)
    && sessionTasks.some((task) => Boolean(task && typeof task.status === "string" && ACTIVE_TASK_STATUSES.has(task.status)))
  ) {
    return true;
  }
  return false;
}

export function deriveDurableBannerModel(
  snapshot: DurableApiSnapshot | null,
  expectedSessionId: string | null | undefined,
): DurableBannerModel | null {
  if (!snapshot || !snapshot.ok) return null;
  const sessionId = (expectedSessionId ?? snapshot.sessionId ?? snapshot.session?.sessionId ?? "").trim();
  if (!sessionId) return null;

  const session = snapshot.session ?? null;
  const mergedCaps = snapshot.capabilities || snapshot.worker?.capabilities
    ? { ...(snapshot.capabilities ?? {}), ...(snapshot.worker?.capabilities ?? {}) }
    : undefined;
  const capabilityMeta = {
    ...(snapshot.worker?.external === true ? { external: true } : {}),
    ...(typeof mergedCaps?.extensionToolCount === "number" && mergedCaps.extensionToolCount > 0
      ? { extensionToolCount: mergedCaps.extensionToolCount }
      : {}),
    ...(typeof mergedCaps?.deferredToolCount === "number" && mergedCaps.deferredToolCount > 0
      ? { deferredToolCount: mergedCaps.deferredToolCount }
      : {}),
    ...(mergedCaps?.toolSearchEnabled === true ? { toolSearchEnabled: true } : {}),
  };

  const rawTasks = Array.isArray(snapshot.taskGraph?.sessionTasks)
    ? snapshot.taskGraph!.sessionTasks
    : [];
  const activeSidecarTasks = rawTasks.filter(
    (task) =>
      task
      && typeof task.status === "string"
      && ACTIVE_TASK_STATUSES.has(task.status)
      && !task.abortRequested
      && (!task.sessionId || task.sessionId === sessionId),
  );

  const activeDurableRun = session?.activeRun
    && (session.activeRun.status === "active" || session.activeRun.status === "running")
    && session.activeRun.mode === "durable"
    ? session.activeRun
    : null;

  const sidecarOwnsActive = activeSidecarTasks.length > 0 || snapshot.conversationState?.active === true;
  if (activeSidecarTasks.length > 0 || activeDurableRun) {
    const primaryTask = activeSidecarTasks[0];
    const summary = activeDurableRun?.promptSummary?.trim()
      || (primaryTask?.phase ? `${primaryTask.kind} (${primaryTask.phase})` : primaryTask?.kind ?? "");
    return {
      kind: "active",
      sessionId,
      backend: sidecarOwnsActive ? "pi-durable-worker" : "journal-rpc",
      summary,
      activeTaskCount: Math.max(activeSidecarTasks.length, activeDurableRun ? 1 : 0),
      primaryTaskId: primaryTask?.id,
      canResume: false,
      dismissOnCancel: false,
      unsafeToolCount: activeDurableRun?.unsafeInFlightTools?.length ?? 0,
      restartCount: session?.recentContinuationCount ?? activeDurableRun?.restartChainCount ?? 0,
      maxRestartChain: session?.maxRestartChain ?? 3,
      checkpointRef: activeDurableRun?.checkpointRef,
      turnId: activeDurableRun?.turnId ?? null,
      ...(sidecarOwnsActive ? capabilityMeta : {}),
    };
  }

  const sidecarOwnsInterrupted =
    activeSidecarTasks.length > 0
    || (snapshot.conversationState?.exists === true
      && (snapshot.conversationState.active === true || Boolean(snapshot.conversationState.runFailureReason)));

  const interrupted = session?.interrupted ?? null;
  if (interrupted) {
    // Ordinary non-durable chat turns must never surface the Durable banner.
    if (interrupted.mode !== "durable" && activeSidecarTasks.length === 0) {
      return null;
    }
    const status = typeof interrupted.status === "string" ? interrupted.status : "";
    const action = typeof interrupted.action === "string" ? interrupted.action : "";
    if (SUPPRESSED_INTERRUPTED_STATUSES.has(status) || SUPPRESSED_INTERRUPTED_ACTIONS.has(action)) {
      return null;
    }

    const isCircuitOpen = Boolean(
      session?.circuitOpen
      || status === "circuit_open"
      || action === "circuit_open",
    );
    const isActionableInterrupted =
      isCircuitOpen
      || status === "interrupted"
      || action === "auto_continue"
      || action === "manual_review"
      || interrupted.canManualResume;

    if (!isActionableInterrupted) return null;

    return {
      kind: isCircuitOpen ? "circuit_open" : "interrupted",
      sessionId,
      backend: sidecarOwnsInterrupted ? "pi-durable-worker" : "journal-rpc",
      summary: interrupted.promptSummary?.trim() || interrupted.reason?.trim() || "",
      activeTaskCount: 0,
      canResume: Boolean(interrupted.canManualResume || isCircuitOpen),
      dismissOnCancel: true,
      unsafeToolCount: Array.isArray(interrupted.unsafeToolNames)
        ? interrupted.unsafeToolNames.length
        : interrupted.hasSideEffectTools
          ? 1
          : 0,
      restartCount: session?.recentContinuationCount ?? interrupted.nextRestartChainCount ?? 0,
      maxRestartChain: session?.maxRestartChain ?? 3,
      checkpointRef: interrupted.checkpointRef,
      turnId: null,
      ...(sidecarOwnsInterrupted ? capabilityMeta : {}),
    };
  }

  if (
    session?.circuitOpen
    && session.latestRun
    && session.latestRun.status === "circuit_open"
    && (session.latestRun.mode === "durable" || activeSidecarTasks.length > 0)
  ) {
    return {
      kind: "circuit_open",
      sessionId,
      backend: sidecarOwnsInterrupted ? "pi-durable-worker" : "journal-rpc",
      summary: session.latestRun.promptSummary?.trim() || "",
      activeTaskCount: 0,
      canResume: true,
      dismissOnCancel: true,
      unsafeToolCount: session.latestRun.unsafeInFlightTools?.length ?? 0,
      restartCount: session.recentContinuationCount ?? session.latestRun.restartChainCount ?? 0,
      maxRestartChain: session?.maxRestartChain ?? 3,
      checkpointRef: session.latestRun.checkpointRef,
      turnId: session.latestRun.turnId ?? null,
      ...(sidecarOwnsInterrupted ? capabilityMeta : {}),
    };
  }

  return null;
}

export type DurableFetchResult =
  | { status: "ok"; snapshot: DurableApiSnapshot | null }
  | { status: "unavailable" }
  | { status: "ignored" };

export async function fetchDurableStatus(
  sessionId: string,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<DurableFetchResult> {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const response = await doFetch(
    `/api/durable?sessionId=${encodeURIComponent(sessionId)}`,
    { method: "GET", cache: "no-store", signal: options.signal },
  );
  if (response.status === 404 || response.status === 405 || response.status === 501) {
    return { status: "unavailable" };
  }
  if (!response.ok) {
    return { status: "ignored" };
  }
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { status: "ok", snapshot: parseDurableApiSnapshot(data) };
}

export interface DurablePollControllerOptions {
  sessionId: string;
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
  onSnapshot: (snapshot: DurableApiSnapshot | null) => void;
  onUnavailable?: () => void;
  setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
  getVisibilityState?: () => DocumentVisibilityState | undefined;
}

export interface DurablePollController {
  start: () => Promise<void>;
  refresh: (signal?: AbortSignal) => Promise<void>;
  handleVisibilityChange: () => Promise<void>;
  clearTimer: () => void;
  stop: () => void;
  isPolling: () => boolean;
}

export function createDurablePollController(
  options: DurablePollControllerOptions,
): DurablePollController {
  const {
    sessionId,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    fetchImpl,
    onSnapshot,
    onUnavailable,
    setIntervalFn = (fn, ms) => globalThis.setInterval(fn, ms),
    clearIntervalFn = (id) => globalThis.clearInterval(id),
    getVisibilityState = () => (typeof document !== "undefined" ? document.visibilityState : undefined),
  } = options;

  let destroyed = false;
  let unavailable = false;
  let activeTimer: ReturnType<typeof setInterval> | null = null;
  const abortController = new AbortController();

  const clearTimer = () => {
    if (activeTimer !== null) {
      clearIntervalFn(activeTimer);
      activeTimer = null;
    }
  };

  const syncTimer = (snapshot: DurableApiSnapshot | null) => {
    if (destroyed || unavailable || pollIntervalMs <= 0 || !hasActiveDurableWork(snapshot)) {
      clearTimer();
      return;
    }
    if (activeTimer === null) {
      activeTimer = setIntervalFn(() => {
        if (destroyed || unavailable) {
          clearTimer();
          return;
        }
        if (getVisibilityState() === "hidden") return;
        void refresh();
      }, pollIntervalMs);
    }
  };

  const refresh = async (signal?: AbortSignal) => {
    if (destroyed || unavailable || signal?.aborted || abortController.signal.aborted) return;
    try {
      const result = await fetchDurableStatus(sessionId, {
        fetchImpl,
        signal: signal ?? abortController.signal,
      });
      if (destroyed || signal?.aborted || abortController.signal.aborted) return;
      if (result.status === "unavailable") {
        unavailable = true;
        clearTimer();
        onSnapshot(null);
        onUnavailable?.();
        return;
      }
      if (result.status === "ok") {
        onSnapshot(result.snapshot);
        syncTimer(result.snapshot);
      }
    } catch {
      // Silent failure: unavailable or aborted durable poll must never disrupt chat.
    }
  };

  return {
    start: () => refresh(abortController.signal),
    refresh,
    handleVisibilityChange: async () => {
      if (destroyed || unavailable) return;
      if (getVisibilityState() === "visible") {
        await refresh();
      }
    },
    clearTimer,
    stop: () => {
      destroyed = true;
      abortController.abort();
      clearTimer();
    },
    isPolling: () => activeTimer !== null,
  };
}

export type DurablePostActionResult =
  | { status: "ok"; notice?: string; continuePrompt?: string; dispatched?: boolean }
  | { status: "unavailable" }
  | { status: "error"; error: string };

export async function postDurableAction(
  model: Pick<DurableBannerModel, "sessionId" | "dismissOnCancel" | "primaryTaskId">,
  action: "resume" | "abort",
  fallbackError: string,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<DurablePostActionResult> {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const body: Record<string, unknown> = action === "resume"
    ? { action: "resume", sessionId: model.sessionId }
    : {
        action: "abort",
        sessionId: model.sessionId,
        dismiss: model.dismissOnCancel,
        ...(typeof model.primaryTaskId === "number" ? { taskId: model.primaryTaskId } : {}),
      };

  const response = await doFetch("/api/durable", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status === 404 || response.status === 405 || response.status === 501) {
    return { status: "unavailable" };
  }

  let data: Record<string, unknown> | null = null;
  try {
    const parsed = await response.json();
    data = isObjectRecord(parsed) ? parsed : null;
  } catch {
    data = null;
  }

  if (!response.ok || data?.ok === false) {
    const errText = typeof data?.error === "string" && data.error.trim()
      ? data.error.trim()
      : fallbackError;
    return { status: "error", error: errText };
  }

  return {
    status: "ok",
    notice: typeof data?.notice === "string" ? data.notice : undefined,
    continuePrompt: typeof data?.continuePrompt === "string" ? data.continuePrompt : undefined,
    dispatched: typeof data?.dispatched === "boolean" ? data.dispatched : undefined,
  };
}

export function DurableStatusBannerView({
  model,
  busyAction,
  feedbackError,
  onResume,
  onCancelOrDismiss,
  onOpenCheckpoints,
}: DurableStatusBannerViewProps) {
  const { locale } = useI18n();
  const t = useMemo(() => createCheckpointTranslator(locale), [locale]);

  if (!model) return null;

  const busy = busyAction !== null;
  const toneClass =
    model.kind === "circuit_open"
      ? "is-circuit-open"
      : model.kind === "interrupted"
        ? "is-interrupted"
        : "is-active";

  const statusHeadline =
    model.kind === "circuit_open"
      ? t("durable.banner.status.circuitOpen")
      : model.kind === "interrupted"
        ? t("durable.banner.status.interrupted")
        : t("durable.banner.status.active");

  const backendLabel =
    model.backend === "pi-durable-worker"
      ? t("durable.banner.backend.sidecar")
      : t("durable.banner.backend.journal");

  const metaParts: string[] = [backendLabel];
  if (model.external === true) {
    metaParts.push("独立侧车");
  }
  if (typeof model.extensionToolCount === "number" && model.extensionToolCount > 0) {
    metaParts.push(`扩展 ${model.extensionToolCount} 工具`);
  }
  if (typeof model.deferredToolCount === "number" && model.deferredToolCount > 0 && model.toolSearchEnabled) {
    metaParts.push(`按需延迟 ${model.deferredToolCount}`);
  }
  if (model.kind === "active" && model.activeTaskCount > 0) {
    metaParts.push(t("durable.banner.activeCount", { count: model.activeTaskCount }));
  }
  if (model.kind !== "active" && model.restartCount > 0) {
    metaParts.push(t("durable.banner.restartCount", {
      count: model.restartCount,
      max: model.maxRestartChain,
    }));
  }
  if (model.unsafeToolCount > 0) {
    metaParts.push(t("durable.banner.unsafeTools", { count: model.unsafeToolCount }));
  }

  const displayText = feedbackError
    ? `${statusHeadline} · ${feedbackError}`
    : model.summary
      ? `${statusHeadline}：${model.summary}`
      : statusHeadline;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={t("durable.banner.label")}
      className={`durable-status-banner ${toneClass}`}
      data-durable-status-banner="true"
      data-durable-banner-kind={model.kind}
    >
      <div className="durable-banner-info">
        <span className="durable-banner-dot" aria-hidden="true" />
        <span className="durable-banner-tag">{t("durable.banner.label")}</span>
        <span className="durable-banner-text" title={displayText}>
          {displayText}
        </span>
        {metaParts.length > 0 && (
          <span className="durable-banner-meta">{metaParts.join(" · ")}</span>
        )}
      </div>

      <div className="durable-banner-actions" data-durable-action-group="banner">
        {model.canResume && (
          <button
            type="button"
            className="durable-banner-btn is-primary"
            onClick={onResume}
            disabled={busy}
            aria-busy={busyAction === "resume" || undefined}
          >
            {busyAction === "resume"
              ? t("durable.banner.action.resuming")
              : t("durable.banner.action.resume")}
          </button>
        )}
        {onOpenCheckpoints && (
          <button
            type="button"
            className="durable-banner-btn"
            onClick={() => onOpenCheckpoints(model.turnId ?? null)}
            disabled={busy}
          >
            {t("durable.banner.action.checkpoints")}
          </button>
        )}
        <button
          type="button"
          className={`durable-banner-btn${model.dismissOnCancel ? "" : " is-danger"}`}
          onClick={onCancelOrDismiss}
          disabled={busy}
          aria-busy={busyAction === "abort" || undefined}
        >
          {busyAction === "abort"
            ? t("durable.banner.action.cancelling")
            : model.dismissOnCancel
              ? t("durable.banner.action.dismiss")
              : t("durable.banner.action.cancel")}
        </button>
      </div>
    </div>
  );
}

export function DurableStatusBanner({
  sessionId,
  refreshKey = 0,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  onOpenCheckpoints,
  onSendCommand,
  onActionComplete,
  fetchImpl,
}: DurableStatusBannerProps) {
  const { locale } = useI18n();
  const t = useMemo(() => createCheckpointTranslator(locale), [locale]);
  const [snapshot, setSnapshot] = useState<DurableApiSnapshot | null>(null);
  const [busyAction, setBusyAction] = useState<"resume" | "abort" | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const endpointUnavailableRef = useRef(false);
  const mountedRef = useRef(true);
  const fetchRef = useRef(fetchImpl);
  const onSendCommandRef = useRef(onSendCommand);
  const onActionCompleteRef = useRef(onActionComplete);
  const pollControllerRef = useRef<DurablePollController | null>(null);

  useEffect(() => {
    fetchRef.current = fetchImpl;
    onSendCommandRef.current = onSendCommand;
    onActionCompleteRef.current = onActionComplete;
  }, [fetchImpl, onSendCommand, onActionComplete]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isEligibleSession = Boolean(sessionId && sessionId.trim() && hasEngineCapability(sessionId, "supportsDurable"));

  useEffect(() => {
    endpointUnavailableRef.current = false;
    setFeedbackError(null);
    if (!isEligibleSession || !sessionId) {
      pollControllerRef.current?.stop();
      pollControllerRef.current = null;
      setSnapshot(null);
      return;
    }

    const controller = createDurablePollController({
      sessionId,
      pollIntervalMs,
      fetchImpl: (...args) => (fetchRef.current ?? globalThis.fetch)(...args),
      onSnapshot: (nextSnapshot) => {
        if (mountedRef.current) setSnapshot(nextSnapshot);
      },
      onUnavailable: () => {
        endpointUnavailableRef.current = true;
      },
    });
    pollControllerRef.current = controller;
    void controller.start();

    const onVisibilityChange = () => {
      void controller.handleVisibilityChange();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      controller.stop();
      if (pollControllerRef.current === controller) {
        pollControllerRef.current = null;
      }
    };
  }, [isEligibleSession, sessionId, refreshKey, pollIntervalMs]);

  const model = useMemo(
    () => deriveDurableBannerModel(snapshot, sessionId),
    [snapshot, sessionId],
  );

  const runAction = useCallback(async (action: "resume" | "abort") => {
    if (!model || busyAction) return;
    setBusyAction(action);
    setFeedbackError(null);
    try {
      const result = await postDurableAction(
        model,
        action,
        t("durable.banner.error.actionFailed"),
        { fetchImpl: fetchRef.current },
      );
      if (!mountedRef.current) return;

      if (result.status === "unavailable" && onSendCommandRef.current) {
        const fallbackCmd = action === "resume"
          ? "/durable resume"
          : model.dismissOnCancel
            ? "/durable cancel --dismiss"
            : "/durable cancel";
        await onSendCommandRef.current(fallbackCmd);
        if (mountedRef.current) {
          pollControllerRef.current?.clearTimer();
          setSnapshot(null);
          onActionCompleteRef.current?.({ action, dispatched: true });
        }
        return;
      }

      if (result.status === "unavailable") {
        setFeedbackError(t("durable.banner.error.actionFailed"));
        return;
      }

      if (result.status === "error") {
        setFeedbackError(result.error);
        return;
      }

      if (action === "abort") {
        pollControllerRef.current?.clearTimer();
        setSnapshot(null);
      }
      onActionCompleteRef.current?.({
        action,
        notice: result.notice,
        continuePrompt: result.continuePrompt,
        dispatched: result.dispatched,
      });
      void pollControllerRef.current?.refresh();
    } catch {
      if (mountedRef.current) {
        setFeedbackError(t("durable.banner.error.actionFailed"));
      }
    } finally {
      if (mountedRef.current) {
        setBusyAction(null);
      }
    }
  }, [model, busyAction, t]);

  return (
    <DurableStatusBannerView
      model={model}
      busyAction={busyAction}
      feedbackError={feedbackError}
      onResume={() => {
        void runAction("resume");
      }}
      onCancelOrDismiss={() => {
        void runAction("abort");
      }}
      onOpenCheckpoints={onOpenCheckpoints}
    />
  );
}

export default DurableStatusBanner;
