import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject } from "react";
import { isPromptRejectedError, isPromptSubmissionDispatching, isSessionDeletedError, readPromptReceipt, sendAgentCommand } from "@/lib/agent-client";
type PromptReceipt = Awaited<ReturnType<typeof readPromptReceipt>>;
import { deliveryObservationKey, sameRetainedOriginal } from "@/lib/codex-persisted-delivery";
import { selectQueueRetainedSubmissions } from "@/lib/prompt-observation";
import { reconcileObservedPromptSubmission } from "@/lib/prompt-observer-reconciliation";
import {
  certifyDeliveredPromptCapacity,
  verifyCommittedSubmissionOriginal,
  discardPromptSubmissionsForSession,
  markObservedPromptTerminal,
  markPromptSubmissionsRecalled,
  releasePromptSubmission,
  getPendingPromptSubmissions,
  getServerPendingPromptSubmissions,
  needsPromptRecovery,
  reconcileDurableHandoff,
  subscribePendingPromptSubmissions,
  type PendingPromptSubmission,
} from "@/lib/prompt-submissions";
import type { RecalledPromptRestoration } from "@/lib/queue-recall-client";
import type { NoticeRecovery } from "@/lib/notice-recovery";
import type { SessionInfo } from "@/lib/types";
import type { NoticeType } from "./session-types-and-utils";

export interface PendingSubmissionRecoveryOptions {
  currentPromptSessionId: string | undefined;
  sessionIdRef: MutableRefObject<string | null>;
  sessionHookMountedRef: MutableRefObject<boolean>;
  confirmUncertainSubmission: (row: PendingPromptSubmission) => Promise<unknown>;
  onSessionDeleted?: (sessionId: string) => void;
}

export function usePendingSubmissionRecovery(options: PendingSubmissionRecoveryOptions) {
  const { currentPromptSessionId, sessionIdRef, sessionHookMountedRef, confirmUncertainSubmission, onSessionDeleted } = options;

  const pendingSubmissions = useSyncExternalStore(
    subscribePendingPromptSubmissions,
    getPendingPromptSubmissions,
    getServerPendingPromptSubmissions,
  );
  const mountTimeRef = useRef(Date.now());
  const [persistedDeliveries, setPersistedDeliveries] = useState<Map<string, PendingPromptSubmission>>(() => new Map());
  const persistedDeliveriesRef = useRef(persistedDeliveries);
  persistedDeliveriesRef.current = persistedDeliveries;
  const [initialCheckSettledKeys, setInitialCheckSettledKeys] = useState<Set<string>>(() => new Set());
  const [cancelledKeys, setCancelledKeys] = useState<Set<string>>(() => new Set());
  const cancelledKeysRef = useRef(cancelledKeys);
  cancelledKeysRef.current = cancelledKeys;

  const unconfirmedSubmissions = useMemo(() => pendingSubmissions
    .filter((row) => row.sessionId === currentPromptSessionId && !sameRetainedOriginal(persistedDeliveries.get(deliveryObservationKey(row.sessionId, row.requestId)), row, true))
    .sort((a, b) => a.createdAt - b.createdAt), [pendingSubmissions, currentPromptSessionId, persistedDeliveries]);
  const queueRetainedSubmissions = useMemo(
    () => selectQueueRetainedSubmissions(unconfirmedSubmissions, mountTimeRef.current, initialCheckSettledKeys, deliveryObservationKey, cancelledKeys),
    [unconfirmedSubmissions, initialCheckSettledKeys, cancelledKeys],
  );
  const recoverableSubmissions = useMemo(() => pendingSubmissions
    .filter((row) => {
      const key = deliveryObservationKey(row.sessionId, row.requestId);
      return needsPromptRecovery(row)
        && !cancelledKeys.has(key)
        && !sameRetainedOriginal(persistedDeliveries.get(key), row, true);
    })
    .sort((a, b) => a.createdAt - b.createdAt), [pendingSubmissions, persistedDeliveries, cancelledKeys]);

  const observePersistedDelivery = useCallback(async (row: PendingPromptSubmission) => {
    const { verified } = await certifyDeliveredPromptCapacity(row);
    const confirmed = verified || await verifyCommittedSubmissionOriginal(row);
    if (!confirmed) return false;
    const latest = getPendingPromptSubmissions().find((item) => item.sessionId === row.sessionId && item.requestId === row.requestId);
    if (!latest || !sameRetainedOriginal(latest, row, true) || !sessionHookMountedRef.current) return false;
    const key = deliveryObservationKey(row.sessionId, row.requestId);
    setPersistedDeliveries((previous) => {
      if (sameRetainedOriginal(previous.get(key), latest, true)) return previous;
      const next = new Map(previous);
      next.set(key, structuredClone(latest));
      if (next.size > 512) next.delete(next.keys().next().value!);
      return next;
    });
    return true;
  }, [sessionHookMountedRef]);

  const markInitialCheckSettled = useCallback((sessionId: string, requestId: string) => {
    if (!sessionHookMountedRef.current) return;
    const settledKey = deliveryObservationKey(sessionId, requestId);
    setInitialCheckSettledKeys((previous) => {
      if (previous.has(settledKey)) return previous;
      const next = new Set(previous);
      next.add(settledKey);
      while (next.size > 512) next.delete(next.values().next().value!);
      return next;
    });
  }, [sessionHookMountedRef]);

  const markCancelledObserved = useCallback((row: PendingPromptSubmission) => {
    if (!sessionHookMountedRef.current) return;
    const cancelledKey = deliveryObservationKey(row.sessionId, row.requestId);
    cancelledKeysRef.current = new Set(cancelledKeysRef.current);
    cancelledKeysRef.current.add(cancelledKey);
    setCancelledKeys((previous) => {
      if (previous.has(cancelledKey)) return previous;
      const next = new Set(previous);
      next.add(cancelledKey);
      while (next.size > 512) next.delete(next.values().next().value!);
      return next;
    });
  }, [sessionHookMountedRef]);

  const pendingCheckSignature = useMemo(
    () => (currentPromptSessionId
      ? pendingSubmissions
        .filter((row) => row.sessionId === currentPromptSessionId)
        .map((row) => `${row.requestId}:${row.status}`)
        .sort()
        .join("|")
      : ""),
    [pendingSubmissions, currentPromptSessionId],
  );

  const otherReceiptCursorRef = useRef<string | null>(null);
  const hasOtherPendingSubmissions = pendingSubmissions.some((row) => row.sessionId !== currentPromptSessionId);
  const hasAnyPendingSubmissions = pendingSubmissions.length > 0;
  const checkOtherPendingSubmissions = useEffectEvent(async () => {
    const rows = getPendingPromptSubmissions()
      .filter((row) => row.sessionId !== sessionIdRef.current
        && !sameRetainedOriginal(persistedDeliveries.get(deliveryObservationKey(row.sessionId, row.requestId)), row, true))
      .sort((a, b) => a.createdAt - b.createdAt);
    if (!rows.length) return;
    const key = (row: PendingPromptSubmission) => JSON.stringify([row.sessionId, row.requestId]);
    const previous = rows.findIndex((row) => key(row) === otherReceiptCursorRef.current);
    const start = previous < 0 ? 0 : (previous + 1) % rows.length;
    const batch = Array.from({ length: Math.min(4, rows.length) }, (_, offset) => rows[(start + offset) % rows.length]);
    otherReceiptCursorRef.current = key(batch[batch.length - 1]);
    await Promise.all(batch.map(async (row) => {
      if (isPromptSubmissionDispatching(row.requestId, row.sessionId)) return;
      try {
        const receipt = await readPromptReceipt(row.sessionId, row.requestId);
        if ((row.sessionId.startsWith("codex:") && receipt.persistedUserConfirmed === true)
            || (!row.sessionId.startsWith("codex:") && receipt.status === "committed")) {
          if (await observePersistedDelivery(row)) {
            releasePromptSubmission(row.requestId, row.sessionId, receipt.clientAttemptId ?? row.clientAttemptId);
          } else {
            markObservedPromptTerminal(row.requestId, row.sessionId, receipt.clientAttemptId);
          }
        } else {
          reconcileObservedPromptSubmission(row.requestId, receipt, row.sessionId);
        }
      } catch (error) {
        if (isSessionDeletedError(error)) {
          discardPromptSubmissionsForSession(row.sessionId);
          onSessionDeleted?.(row.sessionId);
        }
        /* unknown/offline originals remain retained for the next pass */
      }
    }));
  });

  const proofCursorRef = useRef(0);
  const checkDurableOwnership = useEffectEvent(async () => {
    const rows = getPendingPromptSubmissions();
    if (!rows.length) return;
    const start = proofCursorRef.current % rows.length;
    const batch = Array.from({ length: Math.min(4, rows.length) }, (_, i) => rows[(start + i) % rows.length]);
    proofCursorRef.current = (start + batch.length) % rows.length;
    await Promise.all(batch.map((r) => reconcileDurableHandoff(r.sessionId, r.requestId)));
  });

  const checkCurrentPendingSubmissions = useEffectEvent(async () => {
    if (!currentPromptSessionId || !pendingCheckSignature) return;
    const rows = getPendingPromptSubmissions()
      .filter((row) => {
        const key = deliveryObservationKey(row.sessionId, row.requestId);
        return row.sessionId === currentPromptSessionId
          && !cancelledKeysRef.current.has(key)
          && !sameRetainedOriginal(persistedDeliveriesRef.current.get(key), row, true)
          && !isPromptSubmissionDispatching(row.requestId, row.sessionId);
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    for (let offset = 0; offset < rows.length; offset += 6) {
      await Promise.all(rows.slice(offset, offset + 6).map((row) => confirmUncertainSubmission(row)));
    }
  });

  const recoverySignature = pendingSubmissions
    .map((row) => `${row.sessionId}:${row.requestId}:${row.status}:${row.createdAt}`)
    .sort()
    .join("|");

  // Single adaptive visibility-gated polling scheduler for current session receipts,
  // cross-session receipts, and durable handoff ownership (8s -> 24s -> 60s).
  useEffect(() => {
    if (!hasAnyPendingSubmissions && !pendingCheckSignature) return;
    let active = true;
    let checking = false;
    let backoffIndex = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const BACKOFF_DELAYS_MS = [8_000, 24_000, 60_000];
    let lastSig = recoverySignature;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      if (!active || document.visibilityState !== "visible") return;
      const delayMs = BACKOFF_DELAYS_MS[Math.min(backoffIndex, BACKOFF_DELAYS_MS.length - 1)]!;
      timer = setTimeout(() => {
        timer = null;
        void runCycle(false);
      }, delayMs);
    };

    const runCycle = async (resetBackoff: boolean) => {
      if (!active || checking) return;
      if (resetBackoff) backoffIndex = 0;
      checking = true;
      try {
        const tasks: Array<Promise<unknown>> = [];
        if (currentPromptSessionId && pendingCheckSignature) tasks.push(checkCurrentPendingSubmissions());
        if (hasOtherPendingSubmissions) tasks.push(checkOtherPendingSubmissions());
        if (hasAnyPendingSubmissions) tasks.push(checkDurableOwnership());
        if (tasks.length > 0) await Promise.all(tasks);
      } finally {
        checking = false;
        const currentSig = getPendingPromptSubmissions()
          .map((row) => `${row.sessionId}:${row.requestId}:${row.status}:${row.createdAt}`)
          .sort()
          .join("|");
        if (currentSig !== lastSig) {
          lastSig = currentSig;
          backoffIndex = 0;
        } else if (!resetBackoff && backoffIndex < BACKOFF_DELAYS_MS.length - 1) {
          backoffIndex += 1;
        }
        scheduleNext();
      }
    };

    const onTrigger = () => {
      if (document.visibilityState === "visible") void runCycle(true);
      else clearTimer();
    };
    const onOnline = () => {
      if (document.visibilityState === "visible") void runCycle(true);
    };

    void runCycle(true);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onTrigger);
    return () => {
      active = false;
      clearTimer();
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onTrigger);
    };
  }, [
    currentPromptSessionId,
    hasAnyPendingSubmissions,
    hasOtherPendingSubmissions,
    pendingCheckSignature,
    recoverySignature,
  ]);

  return {
    mountTimeRef,
    unconfirmedSubmissions,
    queueRetainedSubmissions,
    recoverableSubmissions,
    observePersistedDelivery,
    markInitialCheckSettled,
    markCancelledObserved,
  };
}

export async function settleNonUnknownPendingReceipt(params: {
  row: PendingPromptSubmission;
  current: PendingPromptSubmission;
  receipt: PromptReceipt;
  recoverRecall: boolean;
  manualCheck: boolean;
  sessionIdRef: MutableRefObject<string | null>;
  sessionHookMountedRef: MutableRefObject<boolean>;
  mountTimeMs: number;
  isNew: boolean;
  isPendingLocalOnly?: boolean;
  newSessionDraftKey: string | null;
  onPendingSessionRejected?: (sessionId: string) => void;
  observePersistedDelivery: (row: PendingPromptSubmission) => Promise<boolean>;
  onCancelledObserved?: (row: PendingPromptSubmission) => void;
  restoreRejectedIdentity: (row: PendingPromptSubmission) => Promise<boolean>;
  handleRestoreRecall: (payload: RecalledPromptRestoration) => Promise<boolean>;
  maintainEventsConnected: (sid: string) => void;
  promoteNewSession: (messageCount?: number, firstMessage?: string) => void;
  loadSession: (sid: string) => Promise<unknown>;
  reconcileAgentState: (sid: string) => Promise<void>;
  onSessionSubmissionChange?: (draftKey: string, session: SessionInfo | null) => void;
  addNotice: (notice: { id?: string; message: string; type?: NoticeType; recovery?: NoticeRecovery; error?: unknown }) => void;
}): Promise<boolean> {
  const {
    row,
    current,
    receipt,
    recoverRecall,
    manualCheck,
    sessionIdRef,
    sessionHookMountedRef,
    mountTimeMs,
    isNew,
    isPendingLocalOnly = false,
    newSessionDraftKey,
    onPendingSessionRejected,
    observePersistedDelivery,
    onCancelledObserved,
    restoreRejectedIdentity,
    handleRestoreRecall,
    maintainEventsConnected,
    promoteNewSession,
    loadSession,
    reconcileAgentState,
    onSessionSubmissionChange,
    addNotice,
  } = params;

  if (row.sessionId.startsWith("codex:") && row.clientAttemptId === undefined) {
    const verified = current.clientAttemptId === undefined && receipt.clientAttemptId === undefined
      && receipt.persistedUserConfirmed === true && await observePersistedDelivery(row);
    if (manualCheck) addNotice(verified
      ? { type: "info", message: "历史会话中匹配到相同原文，原件仍保留。" }
      : { type: "warning", message: "消息身份尚未确认；原文已保留，本次未重新发送。" });
    return true;
  }
  if (row.sessionId.startsWith("codex:") && (!row.clientAttemptId || current.clientAttemptId !== row.clientAttemptId || receipt.clientAttemptId !== row.clientAttemptId)) {
    if (manualCheck) addNotice({ type: "warning", message: "消息身份尚未确认；原文已保留，本次未重新发送。" });
    return true;
  }
  if (row.sessionId.startsWith("codex:") && receipt.persistedUserConfirmed === true) {
    const verified = await observePersistedDelivery(row);
    if (verified) {
      releasePromptSubmission(row.requestId, row.sessionId, row.clientAttemptId);
    }
    if (manualCheck) addNotice(verified
      ? { type: "info", message: "已确认消息发送到会话。" }
      : { type: "warning", message: "消息身份仍需核对；原文已保留，本次未恢复或重新发送。" });
    return true;
  }
  if (current.terminalObserved && !["committed", "cancelled", "handoff"].includes(receipt.status)) {
    if (manualCheck) addNotice({ type: "warning", message: "回执与先前观察不一致，原文和附件仍保留；请核对会话内容，本次未恢复或重新发送。" });
    return true;
  }
  if (receipt.status === "staged") {
    if (!manualCheck) return true;
    const result = await sendAgentCommand<{ status: string }>(row.sessionId, {
      type: "recall_staged_prompt",
      requestId: row.requestId,
      ...(row.clientAttemptId ? { clientAttemptId: row.clientAttemptId } : {}),
    });
    if (result?.status === "recalled") {
      markPromptSubmissionsRecalled([row.requestId], false, row.sessionId, row.clientAttemptId ? [{ requestId: row.requestId, clientAttemptId: row.clientAttemptId }] : undefined);
      if (row.sessionId === sessionIdRef.current && recoverRecall) {
        const restored = await handleRestoreRecall({
          sessionId: row.sessionId,
          targetDraftKey: row.sessionId,
          entries: [{ requestId: row.requestId, ...(row.clientAttemptId ? { clientAttemptId: row.clientAttemptId } : {}), text: row.message, images: row.images }],
        });
        if (!restored) addNotice({ type: "warning", message: "消息尚未发送，原文已保留；草稿恢复未确认，请稍后重试。" });
      } else {
        addNotice({ type: "warning", message: "消息尚未发送，原文已保留；请切回对应会话恢复。" });
      }
    } else {
      addNotice({ type: "warning", message: "消息状态已变化，原文仍保留；请再次核对，未重新发送。" });
    }
    return true;
  }
  if (receipt.status === "committed") {
    const verified = !row.sessionId.startsWith("codex:") && await observePersistedDelivery(row);
    if (verified) {
      releasePromptSubmission(row.requestId, row.sessionId, receipt.clientAttemptId ?? row.clientAttemptId);
    } else {
      markObservedPromptTerminal(row.requestId, row.sessionId, receipt.clientAttemptId);
    }
    if (manualCheck) addNotice({ type: "info", message: verified ? "已确认消息发送到会话，原件已释放。" : "已观察到提交回执；原文和附件仍保留，请核对会话内容，本次未重新发送。" });
    const skipInitialReload = verified && !manualCheck && row.createdAt < mountTimeMs;
    if (!skipInitialReload && sessionHookMountedRef.current && sessionIdRef.current === row.sessionId) {
      maintainEventsConnected(row.sessionId);
      promoteNewSession(1, row.message);
      void loadSession(row.sessionId);
      void reconcileAgentState(row.sessionId);
    }
    return true;
  }
  if (receipt.status === "recalled") {
    const newlyRecalled = current.status !== "recalled";
    const missingReason = Boolean(receipt.reason && !current.recoveryReason);
    if (newlyRecalled || missingReason) {
      markPromptSubmissionsRecalled(
        [row.requestId],
        false,
        row.sessionId,
        row.clientAttemptId ? [{ requestId: row.requestId, clientAttemptId: row.clientAttemptId }] : undefined,
        receipt.reason,
      );
    }
    // Never auto-bounce a runtime_exit recalled queue prompt back into the composer box.
    // Keep it safely in the backup tray so the user can send "继续" cleanly or restore manually.
    if (receipt.reason === "runtime_exit" && !manualCheck) {
      if (newlyRecalled && sessionIdRef.current === row.sessionId) {
        addNotice({ type: "info", message: "服务重启导致排队消息已暂停，原文保留在队列备份（未反弹到输入框），可直接发送“继续”或手动移回。" });
      }
      return true;
    }
    if (recoverRecall && sessionIdRef.current === row.sessionId) {
      const restored = await handleRestoreRecall({
        sessionId: row.sessionId,
        targetDraftKey: row.sessionId,
        entries: [{ requestId: row.requestId, ...(row.clientAttemptId ? { clientAttemptId: row.clientAttemptId } : {}), text: row.message, images: row.images }],
      });
      if (restored && receipt.reason === "runtime_exit" && sessionIdRef.current === row.sessionId) {
        addNotice({ type: "info", message: "运行进程已退出，排队消息原文和附件已恢复到本会话草稿，未重新发送。" });
      } else if (!restored && manualCheck) {
        addNotice({ type: "warning", message: "已确认消息已撤回，但草稿恢复尚未确认；原文仍保留，可稍后重试。" });
      }
    } else if (manualCheck) {
      addNotice({ type: "warning", message: "已确认这条消息已撤回。原文仍保留；请切回对应会话后再恢复，避免跨会话写入草稿。" });
    }
    return true;
  }
  if (receipt.status === "cancelled" || receipt.status === "handoff") {
    reconcileObservedPromptSubmission(row.requestId, receipt, row.sessionId);
    // Server explicitly confirmed cancel/recall ack on non-Codex session:
    // hide it from the active queue tray so it never sticks as "发送待确认".
    if (receipt.status === "cancelled" && !row.sessionId.startsWith("codex:")) {
      onCancelledObserved?.(row);
    }
    if (manualCheck) addNotice({ type: "info", message: "已读取取消或移交回执；原文副本仍保留待核，本次未恢复或重新发送。" });
    return true;
  }
  if (receipt.status === "rejected") {
    if (row.sessionId !== sessionIdRef.current) {
      if (manualCheck) addNotice({ type: "warning", message: "已确认这条消息未发送。为避免跨会话恢复丢失草稿，原文仍保留；请切回对应会话后再恢复。" });
      return true;
    }
    if (!await restoreRejectedIdentity(row)) return true;
    releasePromptSubmission(row.requestId, row.sessionId, row.clientAttemptId);
    if (isNew && newSessionDraftKey && sessionIdRef.current === row.sessionId) onSessionSubmissionChange?.(newSessionDraftKey, null);
    if (sessionIdRef.current === row.sessionId) addNotice({ type: "error", message: `消息未发送，已退回输入框：${receipt.error ?? "请求被拒绝"}` });
    if (isPendingLocalOnly && sessionIdRef.current === row.sessionId && !getPendingPromptSubmissions().some((item) => item.sessionId === row.sessionId)) {
      onPendingSessionRejected?.(row.sessionId);
    }
    return true;
  }
  return false;
}

export async function handleConfirmPendingSubmissionError(params: {
  error: unknown;
  row: PendingPromptSubmission;
  manualCheck: boolean;
  sessionIdRef: MutableRefObject<string | null>;
  restoreRejectedIdentity: (row: PendingPromptSubmission) => Promise<boolean>;
  onSessionDeleted?: (sessionId: string) => void;
  isPendingLocalOnly?: boolean;
  onPendingSessionRejected?: (sessionId: string) => void;
  addNotice: (notice: { id?: string; message: string; type?: NoticeType; recovery?: NoticeRecovery; error?: unknown }) => void;
}) {
  const { error, row, manualCheck, sessionIdRef, restoreRejectedIdentity, onSessionDeleted, isPendingLocalOnly = false, onPendingSessionRejected, addNotice } = params;
  if (isSessionDeletedError(error)) {
    discardPromptSubmissionsForSession(row.sessionId);
    onSessionDeleted?.(row.sessionId);
    return;
  }
  if (isPromptRejectedError(error) && !row.sessionId.startsWith("codex:")) {
    if (row.sessionId === sessionIdRef.current) {
      if (!await restoreRejectedIdentity(row)) return;
      releasePromptSubmission(row.requestId, row.sessionId, row.clientAttemptId);
      addNotice({ type: "error", message: `消息未被接收，已退回输入框：${error.message}` });
      if ((isPendingLocalOnly || error.status === 404) && !getPendingPromptSubmissions().some((item) => item.sessionId === row.sessionId)) {
        onPendingSessionRejected?.(row.sessionId);
      }
    } else if (manualCheck) {
      addNotice({ type: "warning", message: "暂时无法核对这条其他会话的消息；原文仍保留且未重新发送。请切回原会话处理。" });
    }
  } else if (manualCheck) {
    addNotice({ type: "warning", message: "暂时无法核对这条已保留消息；原文仍保留且未重新发送。请检查连接后重试。" });
  }
}
