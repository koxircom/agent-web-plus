"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { hasEngineCapability } from "@/lib/execution-engine-capabilities";
import {
  invalidateSessionCheckpointsCache,
  readCachedSessionCheckpointsRaw,
  writeCachedSessionCheckpointsRaw,
} from "@/lib/modal-data-prefetch";
import { listenForStackedDialogEscape, openStackedDialog } from "@/lib/stacked-dialog";
import type { Translate } from "@/lib/i18n/types";
import { createCheckpointTranslator, resolveCheckpointLocale } from "./checkpoint-messages";
import "../app/checkpoint-ui.css";

export type CheckpointRollbackMode = "atomic" | "files_only";
export type CheckpointStorageKind = "git" | "filesystem";

export interface CheckpointEntry {
  id: string;
  ref: string;
  turnId: string;
  createdAt: string;
  summary: string;
  changedFilesCount: number;
  leafEntryId?: string;
  userEntryId?: string;
  hasConversationAnchor?: boolean;
}

export interface CheckpointRestoredInfo {
  restoredRef: string;
  preRollbackRef: string;
  mode?: CheckpointRollbackMode;
  conversationRewound?: boolean;
  targetEntryId?: string | null;
  previousLeafEntryId?: string | null;
  undone?: boolean;
}

export type CheckpointListState =
  | { status: "no-session" }
  | { status: "loading" }
  | { status: "loaded"; isGitRepo: boolean; storageKind?: CheckpointStorageKind; skipReason?: string; checkpoints: CheckpointEntry[] }
  | { status: "unsupported"; error: string }
  | { status: "error"; error: string };

export interface CheckpointRollbackModalProps {
  /** Defaults to true so callers may either conditionally render or toggle via `open`. */
  open?: boolean;
  sessionId: string | null | undefined;
  /** Highlights and scrolls to the checkpoint matching this turn when opened. */
  targetTurnId?: string | null;
  /** Disables rollback execution while the session is actively streaming/running. */
  isSessionRunning?: boolean;
  onClose: () => void;
  onRestored?: (result: CheckpointRestoredInfo) => void;
  /** Optional fetch override for unit tests. */
  /** Presentation mode: standalone modal backdrop (default) or embedded inside unified topbar popover. */
  presentation?: "modal" | "topbar";
  /** Notifies parent coordinator while rollback or undo is running so outside clicks do not dismiss mid-operation. */
  onBusyChange?: (busy: boolean) => void;
  fetchImpl?: typeof fetch;
}

export interface CheckpointRollbackModalViewProps {
  listState: CheckpointListState;
  targetTurnId?: string | null;
  isSessionRunning?: boolean;
  confirmTarget: CheckpointEntry | null;
  rollbackMode?: CheckpointRollbackMode;
  restoring: boolean;
  undoing: boolean;
  refreshing: boolean;
  actionError: string | null;
  lastRestore: CheckpointRestoredInfo | null;
  nowMs?: number;
  presentation?: "modal" | "topbar";
  onRefresh: () => void;
  onClose: () => void;
  onSelectRollback: (entry: CheckpointEntry) => void;
  onRollbackModeChange?: (mode: CheckpointRollbackMode) => void;
  onCancelConfirm: () => void;
  onConfirmRollback: (entry: CheckpointEntry, mode?: CheckpointRollbackMode) => void;
  onUndoRollback: (preRollbackRef: string) => void;
}

export function hasCheckpointConversationAnchor(
  entry: Pick<CheckpointEntry, "hasConversationAnchor" | "leafEntryId" | "userEntryId">,
): boolean {
  if (entry.hasConversationAnchor === true) return true;
  return Boolean(
    (typeof entry.leafEntryId === "string" && entry.leafEntryId.trim())
    || (typeof entry.userEntryId === "string" && entry.userEntryId.trim()),
  );
}

function normalizeTurnCandidate(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  return value.trim();
}

function sanitizeTurnCandidate(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
}

export function isPreRollbackCheckpoint(entry: Pick<CheckpointEntry, "id" | "ref" | "turnId" | "summary">): boolean {
  const turn = entry.turnId.toLowerCase();
  const ref = entry.ref.toLowerCase();
  const id = entry.id.toLowerCase();
  return (
    turn.startsWith("pre-rollback")
    || turn.includes("pre-rollback")
    || ref.includes("pre-rollback")
    || id.includes("pre-rollback")
    || entry.summary.includes("回滚前")
    || entry.summary.includes("回滾前")
  );
}

export function findTargetTurnCheckpointIndex(
  checkpoints: readonly CheckpointEntry[],
  targetTurnId: string | null | undefined,
): number {
  const target = normalizeTurnCandidate(targetTurnId);
  if (!target || checkpoints.length === 0) return -1;

  const exactIdx = checkpoints.findIndex(
    (entry) => entry.turnId === target || entry.id === target || entry.ref === target,
  );
  if (exactIdx !== -1) return exactIdx;

  const sanitized = sanitizeTurnCandidate(target);
  if (!sanitized) return -1;
  return checkpoints.findIndex(
    (entry) =>
      entry.turnId === sanitized
      || entry.id.endsWith(`-${sanitized}`)
      || sanitizeTurnCandidate(entry.turnId) === sanitized,
  );
}

export function extractCheckpointSequenceNumber(entry: Pick<CheckpointEntry, "id">, fallbackIndex: number): number {
  const match = /^0*(\d+)-/.exec(entry.id);
  if (match) {
    const parsed = Number.parseInt(match[1], 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallbackIndex;
}

export function formatCheckpointRelativeTime(
  createdAt: string,
  t: Translate,
  nowMs: number = Date.now(),
): string {
  const parsed = Date.parse(createdAt);
  if (!Number.isFinite(parsed)) return createdAt;
  const diffSeconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSeconds < 60) return t("checkpoint.time.justNow");
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return t("checkpoint.time.minutesAgo", { count: diffMinutes });
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return t("checkpoint.time.hoursAgo", { count: diffHours });
  const diffDays = Math.floor(diffHours / 24);
  return t("checkpoint.time.daysAgo", { count: diffDays });
}

export function formatCheckpointTimestamp(createdAt: string, locale: string): string {
  const parsed = Date.parse(createdAt);
  if (!Number.isFinite(parsed)) return createdAt;
  try {
    return new Intl.DateTimeFormat(resolveCheckpointLocale(locale), {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(parsed));
  } catch {
    return createdAt;
  }
}

export function parseCheckpointsListResponse(
  ok: boolean,
  status: number,
  data: unknown,
  fallbackError: string,
): CheckpointListState {
  const record = data && typeof data === "object" && !Array.isArray(data)
    ? data as Record<string, unknown>
    : null;
  const serverError = typeof record?.error === "string" && record.error.trim()
    ? record.error.trim()
    : undefined;

  if (status === 501) {
    return { status: "unsupported", error: serverError ?? fallbackError };
  }
  if (!ok) {
    return { status: "error", error: serverError ?? `${fallbackError} (HTTP ${status})` };
  }

  const isGitRepo = typeof record?.isGitRepo === "boolean" ? record.isGitRepo : true;
  const storageKind: CheckpointStorageKind | undefined =
    record?.storageKind === "filesystem"
      ? "filesystem"
      : record?.storageKind === "git"
        ? "git"
        : undefined;
  const rawList = Array.isArray(record?.checkpoints) ? record.checkpoints : [];
  const checkpoints: CheckpointEntry[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.ref !== "string" || !row.ref.trim()) continue;
    const leafEntryId = typeof row.leafEntryId === "string" && row.leafEntryId.trim() ? row.leafEntryId.trim() : undefined;
    const userEntryId = typeof row.userEntryId === "string" && row.userEntryId.trim() ? row.userEntryId.trim() : undefined;
    const hasConversationAnchor = typeof row.hasConversationAnchor === "boolean"
      ? row.hasConversationAnchor
      : Boolean(leafEntryId || userEntryId);
    checkpoints.push({
      id: typeof row.id === "string" && row.id.trim() ? row.id.trim() : row.ref.trim(),
      ref: row.ref.trim(),
      turnId: typeof row.turnId === "string" ? row.turnId.trim() : "",
      createdAt: typeof row.createdAt === "string" ? row.createdAt : "",
      summary: typeof row.summary === "string" ? row.summary.trim() : "",
      changedFilesCount:
        typeof row.changedFilesCount === "number" && Number.isFinite(row.changedFilesCount) && row.changedFilesCount >= 0
          ? Math.floor(row.changedFilesCount)
          : 0,
      ...(leafEntryId ? { leafEntryId } : {}),
      ...(userEntryId ? { userEntryId } : {}),
      hasConversationAnchor,
    });
  }

  const skipReason = typeof record?.skipReason === "string" && record.skipReason.trim() ? record.skipReason.trim() : undefined;
  return { status: "loaded", isGitRepo, ...(storageKind ? { storageKind } : {}), ...(skipReason ? { skipReason } : {}), checkpoints };
}

export type ParsedCheckpointRestoreResult =
  | {
      ok: true;
      restoredRef: string;
      preRollbackRef: string;
      mode?: CheckpointRollbackMode;
      conversationRewound?: boolean;
      targetEntryId?: string | null;
      previousLeafEntryId?: string | null;
    }
  | { ok: false; error: string };

export function parseCheckpointRestoreResponse(
  ok: boolean,
  status: number,
  data: unknown,
  fallbackError: string,
): ParsedCheckpointRestoreResult {
  const record = data && typeof data === "object" && !Array.isArray(data)
    ? data as Record<string, unknown>
    : null;
  const serverError = typeof record?.error === "string" && record.error.trim()
    ? record.error.trim()
    : undefined;

  if (!ok) {
    return { ok: false, error: serverError ?? `${fallbackError} (HTTP ${status})` };
  }

  const restoredRef = typeof record?.restoredRef === "string" ? record.restoredRef.trim() : "";
  const preRollbackRef = typeof record?.preRollbackRef === "string" ? record.preRollbackRef.trim() : "";
  if (record?.ok !== true || !restoredRef || !preRollbackRef) {
    return { ok: false, error: serverError ?? fallbackError };
  }

  const mode: CheckpointRollbackMode | undefined = record?.mode === "files_only"
    ? "files_only"
    : record?.mode === "atomic"
      ? "atomic"
      : undefined;
  const conversationRewound = typeof record?.conversationRewound === "boolean"
    ? record.conversationRewound
    : undefined;
  const targetEntryId = typeof record?.targetEntryId === "string"
    ? record.targetEntryId
    : record?.targetEntryId === null
      ? null
      : undefined;
  const previousLeafEntryId = typeof record?.previousLeafEntryId === "string"
    ? record.previousLeafEntryId
    : record?.previousLeafEntryId === null
      ? null
      : undefined;

  return {
    ok: true,
    restoredRef,
    preRollbackRef,
    ...(mode !== undefined ? { mode } : {}),
    ...(conversationRewound !== undefined ? { conversationRewound } : {}),
    ...(targetEntryId !== undefined ? { targetEntryId } : {}),
    ...(previousLeafEntryId !== undefined ? { previousLeafEntryId } : {}),
  };
}

export async function fetchSessionCheckpoints(
  sessionId: string,
  fallbackError: string,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<CheckpointListState> {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const response = await doFetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`,
    { method: "GET", cache: "no-store", signal: options.signal },
  );
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!options.fetchImpl && (response.ok || response.status === 501)) {
    writeCachedSessionCheckpointsRaw(sessionId, { ok: response.ok, status: response.status, data });
  }
  return parseCheckpointsListResponse(response.ok, response.status, data, fallbackError);
}

export async function postSessionCheckpointRestore(
  sessionId: string,
  ref: string,
  fallbackError: string,
  options: { fetchImpl?: typeof fetch; mode?: CheckpointRollbackMode } = {},
): Promise<ParsedCheckpointRestoreResult> {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const response = await doFetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: options.mode ? JSON.stringify({ ref, mode: options.mode }) : JSON.stringify({ ref }),
    },
  );
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return parseCheckpointRestoreResponse(response.ok, response.status, data, fallbackError);
}

function HistoryIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

export function CheckpointRollbackModalView({
  listState,
  targetTurnId = null,
  isSessionRunning = false,
  confirmTarget,
  rollbackMode,
  restoring,
  undoing,
  refreshing,
  actionError,
  lastRestore,
  nowMs,
  presentation = "modal",
  onRefresh,
  onClose,
  onSelectRollback,
  onRollbackModeChange,
  onCancelConfirm,
  onConfirmRollback,
  onUndoRollback,
}: CheckpointRollbackModalViewProps) {
  const { locale } = useI18n();
  const t = useMemo(() => createCheckpointTranslator(locale), [locale]);
  const dialogRef = useRef<HTMLDivElement>(null);
  const targetRowRef = useRef<HTMLLIElement | null>(null);
  const busy = restoring || undoing;

  const busyRef = useRef(busy);
  const confirmTargetRef = useRef(confirmTarget);
  const onCloseRef = useRef(onClose);
  const onCancelConfirmRef = useRef(onCancelConfirm);
  useEffect(() => {
    busyRef.current = busy;
    confirmTargetRef.current = confirmTarget;
    onCloseRef.current = onClose;
    onCancelConfirmRef.current = onCancelConfirm;
  }, [busy, confirmTarget, onClose, onCancelConfirm]);

  useEffect(() => {
    if (presentation === "topbar") {
      return listenForStackedDialogEscape(document, () => {
        if (busyRef.current) return;
        if (confirmTargetRef.current) {
          onCancelConfirmRef.current();
          return;
        }
        onCloseRef.current();
      });
    }
    return openStackedDialog(document, dialogRef.current, () => {
      if (busyRef.current) return;
      if (confirmTargetRef.current) {
        onCancelConfirmRef.current();
        return;
      }
      onCloseRef.current();
    });
  }, [presentation]);

  const checkpoints = useMemo(
    () => (listState.status === "loaded" ? listState.checkpoints : []),
    [listState],
  );
  const matchedIndex = useMemo(
    () => findTargetTurnCheckpointIndex(checkpoints, targetTurnId),
    [checkpoints, targetTurnId],
  );
  const [clockNowMs, setClockNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (nowMs !== undefined) return;
    const timer = window.setInterval(() => {
      setClockNowMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [nowMs]);

  useEffect(() => {
    if (matchedIndex >= 0 && !confirmTarget && targetRowRef.current) {
      if (typeof targetRowRef.current.scrollIntoView === "function") {
        targetRowRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    }
  }, [matchedIndex, confirmTarget]);

  const effectiveNow = nowMs ?? clockNowMs;
  const canRefresh = listState.status !== "no-session" && !busy;
  const isFilesystemSnapshot =
    listState.status === "loaded"
    && !listState.isGitRepo
    && (listState.storageKind === "filesystem" || checkpoints.length > 0);
  const confirmHasAnchor = Boolean(confirmTarget && hasCheckpointConversationAnchor(confirmTarget));
  const [uncontrolledMode, setUncontrolledMode] = useState<CheckpointRollbackMode>("atomic");
  const effectiveConfirmMode: CheckpointRollbackMode = confirmHasAnchor
    ? (rollbackMode ?? uncontrolledMode)
    : "files_only";
  const selectMode = (nextMode: CheckpointRollbackMode) => {
    setUncontrolledMode(nextMode);
    onRollbackModeChange?.(nextMode);
  };

  const isTopbar = presentation === "topbar";
  const dialogNode = (
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal={isTopbar ? undefined : true}
        aria-labelledby="cp-modal-title"
        aria-describedby="cp-modal-subtitle"
        tabIndex={-1}
        className={isTopbar ? "cp-dialog is-topbar-popover" : "cp-dialog"}
        data-checkpoint-modal="true"
      >
        <div className="cp-header">
          <div className="cp-header-main">
            <div className="cp-title-row">
              <span className="cp-title-icon">
                <HistoryIcon size={15} />
              </span>
              <h2 id="cp-modal-title" className="cp-title">
                {t("checkpoint.modal.title")}
              </h2>
              {isFilesystemSnapshot && (
                <span className="cp-badge" data-checkpoint-storage-kind="filesystem">
                  目录快照（非 Git）
                </span>
              )}
            </div>
            <p id="cp-modal-subtitle" className="cp-subtitle">
              {t("checkpoint.modal.subtitle")}
            </p>
          </div>
          <div className="cp-header-actions" data-checkpoint-action-group="header">
            {canRefresh && (
              <button
                type="button"
                className="cp-btn cp-btn-sm cp-btn-subtle"
                onClick={onRefresh}
                disabled={refreshing || listState.status === "loading"}
              >
                {refreshing ? t("checkpoint.modal.refreshing") : t("checkpoint.modal.refresh")}
              </button>
            )}
            <button
              type="button"
              className="cp-btn cp-btn-sm"
              onClick={onClose}
              disabled={busy}
            >
              {t("checkpoint.modal.close")}
            </button>
          </div>
        </div>

        <div className="cp-body">
          {isSessionRunning && (
            <div role="status" className="cp-notice is-warning" data-checkpoint-running-notice="true">
              <div className="cp-notice-main">
                <span className="cp-notice-detail">{t("checkpoint.modal.runningNotice")}</span>
              </div>
            </div>
          )}

          {lastRestore && (
            <div role="status" className="cp-notice is-success" data-checkpoint-restored-banner="true">
              <div className="cp-notice-main">
                <span className="cp-notice-title">
                  {lastRestore.undone
                    ? (lastRestore.conversationRewound ? t("checkpoint.modal.undoneAtomicTitle") : t("checkpoint.modal.undoneTitle"))
                    : (lastRestore.conversationRewound ? t("checkpoint.modal.restoredAtomicTitle") : t("checkpoint.modal.restoredTitle"))}
                </span>
                <span className="cp-notice-detail">
                  {lastRestore.undone
                    ? (lastRestore.conversationRewound ? t("checkpoint.modal.undoneAtomicDetail") : t("checkpoint.modal.undoneDetail"))
                    : (lastRestore.conversationRewound ? t("checkpoint.modal.restoredAtomicDetail") : t("checkpoint.modal.restoredDetail"))}
                </span>
              </div>
              {!lastRestore.undone && lastRestore.preRollbackRef && (
                <div className="cp-notice-actions" data-checkpoint-action-group="restored">
                  <button
                    type="button"
                    className="cp-btn cp-btn-sm cp-btn-primary"
                    onClick={() => onUndoRollback(lastRestore.preRollbackRef)}
                    disabled={busy || isSessionRunning}
                    aria-busy={undoing || undefined}
                  >
                    {undoing ? t("checkpoint.modal.undoing") : t("checkpoint.modal.undoButton")}
                  </button>
                </div>
              )}
            </div>
          )}

          {actionError && (
            <div role="alert" className="cp-notice is-error" data-checkpoint-error-banner="true">
              <div className="cp-notice-main">
                <span className="cp-notice-title">{t("checkpoint.modal.rollbackError")}</span>
                <span className="cp-notice-detail">{actionError}</span>
              </div>
            </div>
          )}

          {confirmTarget ? (
            <section
              className="cp-confirm-card"
              aria-labelledby="cp-confirm-title"
              data-checkpoint-confirm="true"
            >
              <h3 id="cp-confirm-title" className="cp-confirm-heading">
                {confirmHasAnchor ? t("checkpoint.modal.confirmAtomicTitle") : t("checkpoint.modal.confirmTitle")}
              </h3>
              <p className="cp-confirm-safety">{t("checkpoint.modal.confirmSafety")}</p>
              <dl className="cp-confirm-grid">
                <dt>{t("checkpoint.modal.confirmTargetLabel")}</dt>
                <dd>{confirmTarget.summary || t("checkpoint.modal.defaultSummary")}</dd>
                <dt>{t("checkpoint.modal.confirmTurnLabel")}</dt>
                <dd>{confirmTarget.turnId || confirmTarget.id}</dd>
                <dt>{t("checkpoint.modal.confirmTimeLabel")}</dt>
                <dd>
                  {formatCheckpointTimestamp(confirmTarget.createdAt, locale)}
                  {" · "}
                  {formatCheckpointRelativeTime(confirmTarget.createdAt, t, effectiveNow)}
                </dd>
                <dt>{t("checkpoint.modal.confirmFilesLabel")}</dt>
                <dd>
                  {confirmTarget.changedFilesCount > 0
                    ? t("checkpoint.modal.filesChanged", { count: confirmTarget.changedFilesCount })
                    : t("checkpoint.modal.filesUnchanged")}
                </dd>
              </dl>
              {confirmHasAnchor ? (
                <div
                  className="cp-mode-group"
                  role="radiogroup"
                  aria-label={t("checkpoint.modal.modeLabel")}
                  data-checkpoint-mode-selector="true"
                >
                  <span className="cp-mode-label">{t("checkpoint.modal.modeLabel")}</span>
                  <label className={`cp-mode-option${effectiveConfirmMode === "atomic" ? " is-selected" : ""}`}>
                    <input
                      type="radio"
                      name="cp-rollback-mode"
                      value="atomic"
                      checked={effectiveConfirmMode === "atomic"}
                      onChange={() => selectMode("atomic")}
                      disabled={busy}
                    />
                    <span className="cp-mode-copy">
                      <span className="cp-mode-title">{t("checkpoint.modal.modeAtomic")}</span>
                      <span className="cp-mode-hint">{t("checkpoint.modal.modeAtomicHint")}</span>
                    </span>
                  </label>
                  <label className={`cp-mode-option${effectiveConfirmMode === "files_only" ? " is-selected" : ""}`}>
                    <input
                      type="radio"
                      name="cp-rollback-mode"
                      value="files_only"
                      checked={effectiveConfirmMode === "files_only"}
                      onChange={() => selectMode("files_only")}
                      disabled={busy}
                    />
                    <span className="cp-mode-copy">
                      <span className="cp-mode-title">{t("checkpoint.modal.modeFilesOnly")}</span>
                      <span className="cp-mode-hint">{t("checkpoint.modal.modeFilesOnlyHint")}</span>
                    </span>
                  </label>
                </div>
              ) : (
                <p className="cp-legacy-hint" data-checkpoint-legacy-hint="true">
                  {t("checkpoint.modal.legacyNoAnchorHint")}
                </p>
              )}
              {isSessionRunning && (
                <p role="status" className="cp-notice-detail">
                  {t("checkpoint.modal.confirmRunningHint")}
                </p>
              )}
              <div className="cp-confirm-actions" data-checkpoint-action-group="confirm">
                <button
                  type="button"
                  className="cp-btn"
                  onClick={onCancelConfirm}
                  disabled={busy}
                >
                  {t("checkpoint.modal.cancelConfirm")}
                </button>
                <button
                  type="button"
                  className="cp-btn cp-btn-danger"
                  onClick={() => onConfirmRollback(confirmTarget, effectiveConfirmMode)}
                  disabled={busy || isSessionRunning}
                  aria-busy={restoring || undefined}
                >
                  {restoring ? t("checkpoint.modal.confirming") : t("checkpoint.modal.confirmSubmit")}
                </button>
              </div>
            </section>
          ) : listState.status === "no-session" ? (
            <div className="cp-state-box" role="status" data-checkpoint-state="no-session">
              <p className="cp-state-title">{t("checkpoint.modal.noSession")}</p>
            </div>
          ) : listState.status === "loading" ? (
            <div className="cp-state-box" role="status" data-checkpoint-state="loading">
              <p className="cp-state-title">{t("checkpoint.modal.loading")}</p>
            </div>
          ) : listState.status === "unsupported" ? (
            <div className="cp-state-box" role="status" data-checkpoint-state="unsupported">
              <p className="cp-state-title">{listState.error || t("checkpoint.modal.codexUnsupported")}</p>
            </div>
          ) : listState.status === "error" ? (
            <div className="cp-state-box" role="alert" data-checkpoint-state="error">
              <p className="cp-state-title">{t("checkpoint.modal.loadError")}</p>
              <p className="cp-state-hint">{listState.error}</p>
              <button type="button" className="cp-btn cp-btn-sm" onClick={onRefresh}>
                {t("checkpoint.modal.retry")}
              </button>
            </div>
          ) : !listState.isGitRepo && !isFilesystemSnapshot ? (
            <div className="cp-state-box" role="status" data-checkpoint-state="not-git-repo">
              <p className="cp-state-title">{t("checkpoint.modal.notGitRepo")}</p>
              <p className="cp-state-hint">{t("checkpoint.modal.notGitRepoHint")}</p>
            </div>
          ) : checkpoints.length === 0 ? (
            <div className="cp-state-box" role="status" data-checkpoint-state="empty" data-checkpoint-skip-reason={listState.skipReason || undefined}>
              <p className="cp-state-title">
                {listState.skipReason === "repo-too-large"
                  ? t("checkpoint.modal.skippedTooLarge")
                  : listState.skipReason === "timeout"
                    ? t("checkpoint.modal.skippedTimeout")
                    : listState.skipReason === "disabled"
                      ? t("checkpoint.modal.skippedDisabled")
                      : t("checkpoint.modal.empty")}
              </p>
              <p className="cp-state-hint">
                {listState.skipReason === "repo-too-large"
                  ? t("checkpoint.modal.skippedTooLargeHint")
                  : listState.skipReason === "timeout"
                    ? t("checkpoint.modal.skippedTimeoutHint")
                    : listState.skipReason === "disabled"
                      ? t("checkpoint.modal.skippedDisabledHint")
                      : t("checkpoint.modal.emptyHint")}
              </p>
            </div>
          ) : (
            <ul className="cp-list" data-checkpoint-list="true">
              {checkpoints.map((entry, idx) => {
                const isTarget = idx === matchedIndex;
                const isLatest = idx === 0;
                const isBackup = isPreRollbackCheckpoint(entry);
                const seqNum = extractCheckpointSequenceNumber(entry, checkpoints.length - idx);
                const relative = formatCheckpointRelativeTime(entry.createdAt, t, effectiveNow);
                const formatted = formatCheckpointTimestamp(entry.createdAt, locale);
                const filesLabel = entry.changedFilesCount > 0
                  ? t("checkpoint.modal.filesChanged", { count: entry.changedFilesCount })
                  : t("checkpoint.modal.filesUnchanged");

                return (
                  <li
                    key={entry.ref}
                    ref={isTarget ? targetRowRef : undefined}
                    className={`cp-item${isTarget ? " is-target" : ""}`}
                    data-checkpoint-item="true"
                    data-target-turn-match={isTarget ? "true" : undefined}
                  >
                    <div className="cp-item-main">
                      <div className="cp-item-top">
                        <span className="cp-item-index">
                          {t("checkpoint.modal.indexLabel", { index: seqNum })}
                        </span>
                        {isTarget && (
                          <span className="cp-badge is-accent">{t("checkpoint.modal.turnMatch")}</span>
                        )}
                        {isLatest && (
                          <span className="cp-badge">{t("checkpoint.modal.latestBadge")}</span>
                        )}
                        {isBackup && (
                          <span className="cp-badge is-backup">{t("checkpoint.modal.preRollbackBadge")}</span>
                        )}
                        {hasCheckpointConversationAnchor(entry) && (
                          <span className="cp-badge is-anchor" data-checkpoint-anchor-badge="true">
                            {t("checkpoint.modal.anchorBadge")}
                          </span>
                        )}
                      </div>
                      <div className="cp-item-summary">
                        {entry.summary || t("checkpoint.modal.defaultSummary")}
                      </div>
                      <div className="cp-item-meta">
                        <time dateTime={entry.createdAt} title={formatted}>
                          {relative} ({formatted})
                        </time>
                        <span>·</span>
                        <span>{filesLabel}</span>
                        {entry.turnId && (
                          <>
                            <span>·</span>
                            <span className="cp-item-turn" title={entry.turnId}>
                              {t("checkpoint.modal.turnLabel", { turn: entry.turnId })}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="cp-item-actions" data-checkpoint-action-group="row">
                      <button
                        type="button"
                        className="cp-btn cp-btn-sm"
                        onClick={() => onSelectRollback(entry)}
                        disabled={busy || isSessionRunning}
                      >
                        {t("checkpoint.modal.rollbackButton")}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="cp-footer">
          <span>
            {listState.status === "loaded" && (listState.isGitRepo || isFilesystemSnapshot)
              ? `${isFilesystemSnapshot ? "目录快照（非 Git） · " : ""}${t("checkpoint.modal.countSummary", { count: checkpoints.length })}`
              : t("checkpoint.modal.title")}
          </span>
          <span>{t("checkpoint.modal.footerHint")}</span>
        </div>
      </div>
  );
  if (isTopbar) return dialogNode;
  return (
    <div
      role="presentation"
      className="cp-backdrop"
      data-checkpoint-modal-backdrop="true"
      onClick={(event) => {
        if (!busy && event.target === event.currentTarget) onClose();
      }}
    >
      {dialogNode}
    </div>
  );
}

export function CheckpointRollbackModal({
  open = true,
  sessionId,
  targetTurnId = null,
  isSessionRunning = false,
  onClose,
  onRestored,
  presentation = "modal",
  onBusyChange,
  fetchImpl,
}: CheckpointRollbackModalProps) {
  const { locale } = useI18n();
  const t = useMemo(() => createCheckpointTranslator(locale), [locale]);
  const [listState, setListState] = useState<CheckpointListState>(() => {
    if (!sessionId || !sessionId.trim()) return { status: "no-session" };
    if (!fetchImpl) {
      const cached = readCachedSessionCheckpointsRaw(sessionId);
      if (cached) {
        return parseCheckpointsListResponse(cached.ok, cached.status, cached.data, t("checkpoint.modal.loadError"));
      }
    }
    return { status: "loading" };
  });
  const [confirmTarget, setConfirmTarget] = useState<CheckpointEntry | null>(null);
  const [rollbackMode, setRollbackMode] = useState<CheckpointRollbackMode>("atomic");
  const [restoring, setRestoring] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastRestore, setLastRestore] = useState<CheckpointRestoredInfo | null>(null);

  const onRestoredRef = useRef(onRestored);
  useEffect(() => {
    onRestoredRef.current = onRestored;
  }, [onRestored]);

  useEffect(() => {
    onBusyChange?.(restoring || undoing);
    return () => onBusyChange?.(false);
  }, [restoring, undoing, onBusyChange]);

  const fetchRef = useRef(fetchImpl);
  useEffect(() => {
    fetchRef.current = fetchImpl;
  }, [fetchImpl]);

  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const loadCheckpoints = useCallback(async (isRefresh = false) => {
    abortRef.current?.abort();
    if (!sessionId || !sessionId.trim()) {
      setListState({ status: "no-session" });
      return;
    }
    if (!hasEngineCapability(sessionId, "supportsCheckpoints")) {
      setListState({ status: "unsupported", error: t("checkpoint.modal.codexUnsupported") });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    if (isRefresh) {
      setRefreshing(true);
    } else if (!fetchRef.current && readCachedSessionCheckpointsRaw(sessionId)) {
      const cached = readCachedSessionCheckpointsRaw(sessionId)!;
      setListState(parseCheckpointsListResponse(cached.ok, cached.status, cached.data, t("checkpoint.modal.loadError")));
      setRefreshing(true);
    } else {
      setListState({ status: "loading" });
    }
    try {
      const nextState = await fetchSessionCheckpoints(sessionId, t("checkpoint.modal.loadError"), {
        fetchImpl: fetchRef.current,
        signal: controller.signal,
      });
      if (!mountedRef.current || controller.signal.aborted) return;
      setListState(nextState);
    } catch (error) {
      if (!mountedRef.current || controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      setListState({ status: "error", error: message || t("checkpoint.modal.loadError") });
    } finally {
      if (mountedRef.current && !controller.signal.aborted) {
        setRefreshing(false);
      }
    }
  }, [sessionId, t]);

  useEffect(() => {
    if (!open) return;
    setConfirmTarget(null);
    setActionError(null);
    setLastRestore(null);
    void loadCheckpoints(false);
  }, [open, sessionId, loadCheckpoints]);

  const executeRestore = useCallback(async (
    ref: string,
    isUndo: boolean,
    mode: CheckpointRollbackMode,
  ) => {
    if (!sessionId || !sessionId.trim() || restoring || undoing) return;
    setActionError(null);
    if (isUndo) {
      setUndoing(true);
    } else {
      setRestoring(true);
    }
    try {
      const parsed = await postSessionCheckpointRestore(
        sessionId,
        ref,
        t("checkpoint.modal.rollbackError"),
        { fetchImpl: fetchRef.current, mode },
      );
      if (!mountedRef.current) return;
      if (!parsed.ok) {
        setActionError(parsed.error);
        return;
      }
      const nextRestore: CheckpointRestoredInfo = {
        restoredRef: parsed.restoredRef,
        preRollbackRef: parsed.preRollbackRef,
        mode: parsed.mode ?? mode,
        conversationRewound: parsed.conversationRewound,
        targetEntryId: parsed.targetEntryId,
        previousLeafEntryId: parsed.previousLeafEntryId,
        undone: isUndo,
      };
      invalidateSessionCheckpointsCache(sessionId);
      setConfirmTarget(null);
      setLastRestore(nextRestore);
      onRestoredRef.current?.(nextRestore);
      void loadCheckpoints(true);
    } catch (error) {
      if (!mountedRef.current) return;
      const message = error instanceof Error ? error.message : String(error);
      setActionError(message || t("checkpoint.modal.rollbackError"));
    } finally {
      if (mountedRef.current) {
        setRestoring(false);
        setUndoing(false);
      }
    }
  }, [sessionId, restoring, undoing, t, loadCheckpoints]);

  if (!open) return null;

  return (
    <CheckpointRollbackModalView
      listState={listState}
      presentation={presentation}
      targetTurnId={targetTurnId}
      isSessionRunning={isSessionRunning}
      confirmTarget={confirmTarget}
      rollbackMode={rollbackMode}
      restoring={restoring}
      undoing={undoing}
      refreshing={refreshing}
      actionError={actionError}
      lastRestore={lastRestore}
      onRefresh={() => {
        void loadCheckpoints(true);
      }}
      onClose={onClose}
      onSelectRollback={(entry) => {
        setActionError(null);
        setRollbackMode(hasCheckpointConversationAnchor(entry) ? "atomic" : "files_only");
        setConfirmTarget(entry);
      }}
      onRollbackModeChange={(nextMode) => {
        setRollbackMode(nextMode);
      }}
      onCancelConfirm={() => {
        if (!restoring && !undoing) {
          setActionError(null);
          setConfirmTarget(null);
        }
      }}
      onConfirmRollback={(entry, selectedMode) => {
        const mode = hasCheckpointConversationAnchor(entry) ? (selectedMode ?? rollbackMode) : "files_only";
        void executeRestore(entry.ref, false, mode);
      }}
      onUndoRollback={(preRollbackRef) => {
        const undoMode: CheckpointRollbackMode = lastRestore?.conversationRewound ? "atomic" : (lastRestore?.mode ?? "atomic");
        void executeRestore(preRollbackRef, true, undoMode);
      }}
    />
  );
}

export default CheckpointRollbackModal;
