import { classifyNotice, type NoticeClassification } from "./notice-classifier";

export type ComposerRuntimeStatusKind =
  | "offline-error"
  | "syncing"
  | "retrying"
  | "compacting"
  | "queue-sync"
  | "model-switching"
  | "waiting-input";

export type ComposerRuntimeStatusTone =
  | "syncing"
  | "running"
  | "info"
  | "success"
  | "warning"
  | "error";

export type ComposerRuntimeActionId = "retry-sync" | "abort-compaction";

export interface ComposerRuntimeStatus {
  kind: ComposerRuntimeStatusKind;
  tone: ComposerRuntimeStatusTone;
  label: string;
  detail?: string;
  spin?: boolean;
  pulse?: boolean;
  syncAttr?: "syncing" | "error";
  actionLabel?: string;
  actionId?: ComposerRuntimeActionId;
}

export interface ComposerStatusNotice {
  id: string;
  message: string;
  tone: "info" | "success" | "warning";
  count?: number;
  extraCount?: number;
  exiting?: boolean;
}

export interface ComposerStatusNoticeCandidate {
  id: string;
  message: string;
  type?: string;
  recovery?: string;
  count?: number;
  exiting?: boolean;
}

export interface ComposerRuntimeStatusInput {
  historySyncing: boolean;
  showHistorySync: boolean;
  messageCount: number;
  sustainedOfflineError: string | null;
  displayLoadError: string | null;
  retryInfo: { attempt: number; maxAttempts: number; errorMessage?: string } | null;
  isCompacting: boolean;
  canAbortCompaction: boolean;
  queueSyncStatus: "loading" | "ready" | "error";
  modelSwitching: boolean;
  agentRunning?: boolean;
  bashRunning?: boolean;
  isStreaming?: boolean;
  agentPhase?: { kind?: string } | null | undefined;
  liveTurnSpeedTps?: number | null;
  extensionUiWaiting: boolean;
  t: (key: string, params?: Record<string, string | number>) => string;
}

const MAX_INLINE_NOTICE_LENGTH = 120;

export function isInlineStatusBarNotice(
  notice: Pick<ComposerStatusNoticeCandidate, "message" | "type" | "recovery">,
  classification?: NoticeClassification,
): boolean {
  const result = classification ?? classifyNotice(notice);
  if (result.suppressShelf) return false;
  if (notice.recovery) return false;
  if (result.tier === "actionable-error" || result.effectiveType === "error") return false;
  const trimmed = typeof notice.message === "string" ? notice.message.trim() : "";
  if (!trimmed) return false;
  if (trimmed.includes("\n") || trimmed.length > MAX_INLINE_NOTICE_LENGTH) return false;
  return true;
}

export function selectInlineStatusBarNotice(
  notices: ReadonlyArray<ComposerStatusNoticeCandidate>,
): ComposerStatusNotice | null {
  if (!notices.length) return null;
  const eligible: Array<{ notice: ComposerStatusNoticeCandidate; classification: NoticeClassification }> = [];
  for (const notice of notices) {
    const classification = classifyNotice(notice);
    if (isInlineStatusBarNotice(notice, classification)) {
      eligible.push({ notice, classification });
    }
  }
  if (eligible.length === 0) return null;
  const latest = eligible[eligible.length - 1];
  const tone =
    latest.classification.effectiveType === "warning"
      ? "warning"
      : latest.classification.effectiveType === "success"
        ? "success"
        : "info";
  return {
    id: latest.notice.id,
    message: latest.notice.message.trim(),
    tone,
    count: latest.notice.count,
    extraCount: eligible.length > 1 ? eligible.length - 1 : undefined,
    exiting: latest.notice.exiting,
  };
}

export function resolveComposerRuntimeStatus(
  input: ComposerRuntimeStatusInput,
): ComposerRuntimeStatus | null {
  const { t } = input;

  if (input.sustainedOfflineError && !input.historySyncing && input.messageCount > 0) {
    return {
      kind: "offline-error",
      tone: "warning",
      label: t("chat.syncFailedRetained", {
        error: input.displayLoadError || input.sustainedOfflineError,
      }),
      syncAttr: "error",
      actionLabel: t("chat.retrySync"),
      actionId: "retry-sync",
    };
  }

  if (input.historySyncing && input.showHistorySync && input.messageCount > 0) {
    return {
      kind: "syncing",
      tone: "syncing",
      label: t("chat.syncingLatest"),
      spin: true,
      syncAttr: "syncing",
    };
  }

  if (input.retryInfo) {
    const rawDetail = input.retryInfo.errorMessage?.trim();
    return {
      kind: "retrying",
      tone: "warning",
      label: t("chat.retrying", {
        attempt: input.retryInfo.attempt,
        max: input.retryInfo.maxAttempts,
      }),
      detail: rawDetail || undefined,
      spin: true,
    };
  }

  if (input.isCompacting) {
    return {
      kind: "compacting",
      tone: "syncing",
      label: t("chat.statusBar.compacting"),
      spin: true,
      actionLabel: input.canAbortCompaction ? t("chat.cancel") : undefined,
      actionId: input.canAbortCompaction ? "abort-compaction" : undefined,
    };
  }

  if (input.queueSyncStatus === "loading") {
    return {
      kind: "queue-sync",
      tone: "syncing",
      label: t("chat.statusBar.checkingQueue"),
      spin: true,
    };
  }

  if (input.queueSyncStatus === "error") {
    return {
      kind: "queue-sync",
      tone: "warning",
      label: t("chat.statusBar.queueSyncError"),
    };
  }

  if (input.modelSwitching) {
    return {
      kind: "model-switching",
      tone: "syncing",
      label: t("chat.statusBar.switchingModel"),
      spin: true,
    };
  }

  if (input.extensionUiWaiting) {
    return {
      kind: "waiting-input",
      tone: "info",
      label: t("chat.statusBar.waitingInput"),
      pulse: true,
    };
  }

  return null;
}
