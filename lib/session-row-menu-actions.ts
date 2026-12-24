"use client";

import { useSyncExternalStore } from "react";
import { isEnhancementPluginEnabled } from "./enhancement-preferences-store";
import { showNativeToast } from "./native-toast";
import {
  createBatchDeleteController,
  createSessionBatchStateController,
} from "./session-batch-store";
import {
  cleanupDeletedSessionEverywhere,
  getOrderedBatchSessionIds,
  markSessionAsDeleted,
  markSessionDeleteConfirmed,
  notifySessionDeleted,
  requestSessionListRefresh,
  restoreSessionDeleteState,
} from "./sidebar-decorations-store";

export interface BatchState { active: boolean; busy: boolean; ids: string[] }
const EMPTY = JSON.stringify({ active: false, busy: false, ids: [] });
const SESSION_UPLOADS_KEY = "pi-enh-session-uploads";

function cleanupSessionUploadedFiles(sessionId: string, storageKey: string): void {
  if (!sessionId || typeof window === "undefined") return;
  try {
    const store = JSON.parse(window.localStorage?.getItem(storageKey) || "{}");
    if (store[sessionId]) {
      delete store[sessionId];
      window.localStorage?.setItem(storageKey, JSON.stringify(store));
    }
  } catch {}
}

const selectedSessionBatchIds = new Set<string>();
let batchModeActive = false;
let batchDeleteInFlight = false;
let batchResumeStarted = false;

function getCurrentSessionIdFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return new URLSearchParams(window.location.search).get("session");
  } catch {
    return null;
  }
}

function isBatchPluginEnabled(): boolean {
  return isEnhancementPluginEnabled("session-batch-delete") && isEnhancementPluginEnabled("session-batch-actions");
}

const batchStateCtrl = createSessionBatchStateController({
  isPluginEnabled: (id) => isEnhancementPluginEnabled(id),
  getLatestKnownSessionGroups: () => getOrderedBatchSessionIds().map((id) => ({ root: { id } })),
  getSelectedSessionBatchIds: () => selectedSessionBatchIds,
  getBatchMode: () => batchModeActive,
  setBatchMode: (v) => { batchModeActive = Boolean(v); },
  getBatchDeleteInFlight: () => batchDeleteInFlight,
});

const batchDeleteCtrl = createBatchDeleteController({
  isPluginEnabled: (id) => isEnhancementPluginEnabled(id),
  getBatchDeleteInFlight: () => batchDeleteInFlight,
  setBatchDeleteInFlight: (v) => { batchDeleteInFlight = Boolean(v); },
  getSelectedSessionBatchIds: () => selectedSessionBatchIds,
  getCurrentSessionId: getCurrentSessionIdFromUrl,
  markSessionAsDeleted: (id) => {
    markSessionAsDeleted(id);
    dispatchOptimisticSessionDelete([id], true);
  },
  markSessionDeleteConfirmed: (id) => {
    markSessionDeleteConfirmed(id);
  },
  cleanupDeletedSessionEverywhere: (id) => {
    cleanupDeletedSessionEverywhere(id);
    notifySessionDeleted(id);
  },
  cleanupSessionUploadedFiles: (id) => cleanupSessionUploadedFiles(id, SESSION_UPLOADS_KEY),
  restoreSessionDeleteState: (id) => {
    restoreSessionDeleteState(id);
    dispatchOptimisticSessionDelete([id], false);
  },
  resetBatchRangeState: () => batchStateCtrl.resetBatchRangeState(),
  setSessionBatchMode: (active) => setSessionBatchMode(active),
  notifyNativeSessionBatchState: () => batchStateCtrl.notifyNativeSessionBatchState(),
  requestSessionListRefresh: (loading, force) => {
    requestSessionListRefresh(Boolean(loading), force ?? true);
  },
  showToast: (msg, _icon, durationMs) => showNativeToast(msg, durationMs),
});

function ensureBatchRecoveryResumed(): void {
  if (batchResumeStarted || typeof window === "undefined") return;
  batchResumeStarted = true;
  void batchDeleteCtrl.resumeBatchDeleteJobs?.().catch(() => {});
}

export function isSessionBatchMode(): boolean {
  return batchModeActive;
}

export function isSessionBatchBusy(): boolean {
  return batchDeleteInFlight;
}

export function getSelectedBatchSessionIds(): string[] {
  return Array.from(selectedSessionBatchIds);
}

export function setSessionBatchMode(active: boolean): void {
  ensureBatchRecoveryResumed();
  batchStateCtrl.setSessionBatchMode(active);
}

export function toggleSessionBatchSelect(
  id: string,
  selected = true,
  range = false,
  orderedIds?: readonly string[],
): void {
  ensureBatchRecoveryResumed();
  batchStateCtrl.toggleSessionBatchSelect(
    id,
    selected,
    range,
    orderedIds ? [...orderedIds] : null,
  );
}

export function toggleSelectAllBatch(
  selectAll = true,
  orderedIds?: readonly string[],
): void {
  ensureBatchRecoveryResumed();
  if (orderedIds && orderedIds.length > 0 && !batchDeleteInFlight) {
    if (selectAll) {
      for (const id of orderedIds) selectedSessionBatchIds.add(id);
    } else {
      selectedSessionBatchIds.clear();
    }
    batchStateCtrl.resetBatchRangeState();
    batchStateCtrl.notifyNativeSessionBatchState();
    return;
  }
  batchStateCtrl.toggleSelectAllBatch(selectAll);
}

export function executeBatchDeleteSessions(ids: readonly string[]): Promise<boolean> {
  ensureBatchRecoveryResumed();
  return batchDeleteCtrl.executeBatchDeleteSessions([...ids]);
}

export function sessionMenuCall<T = unknown>(name: string, ...args: unknown[]): T {
  switch (name) {
    case "IS_SESSION_BATCH_MODE":
      return isSessionBatchMode() as T;
    case "IS_SESSION_BATCH_BUSY":
      return isSessionBatchBusy() as T;
    case "GET_SELECTED_BATCH_SESSION_IDS":
      return getSelectedBatchSessionIds() as T;
    case "SET_SESSION_BATCH_MODE":
      setSessionBatchMode(Boolean(args[0]));
      return undefined as T;
    case "TOGGLE_SESSION_BATCH_SELECT":
      toggleSessionBatchSelect(
        String(args[0] ?? ""),
        args[1] === undefined ? true : Boolean(args[1]),
        Boolean(args[2]),
        Array.isArray(args[3]) ? (args[3] as string[]) : undefined,
      );
      return undefined as T;
    case "TOGGLE_SELECT_ALL_BATCH":
      toggleSelectAllBatch(
        args[0] === undefined ? true : Boolean(args[0]),
        Array.isArray(args[1]) ? (args[1] as string[]) : undefined,
      );
      return undefined as T;
    case "EXECUTE_BATCH_DELETE_SESSIONS":
      return executeBatchDeleteSessions(Array.isArray(args[0]) ? (args[0] as string[]) : []) as T;
    default:
      throw new Error(`不支持的会话操作: ${name}`);
  }
}

let cachedSnapshotStr = EMPTY;
function batchSnapshot() {
  if (typeof window === "undefined") return EMPTY;
  void isBatchPluginEnabled;
  const next = JSON.stringify({
    active: batchModeActive,
    busy: batchDeleteInFlight,
    ids: Array.from(selectedSessionBatchIds),
  });
  if (next !== cachedSnapshotStr) cachedSnapshotStr = next;
  return cachedSnapshotStr;
}
function subscribeBatch(callback: () => void) {
  ensureBatchRecoveryResumed();
  window.addEventListener("pi-web:session-batch-change", callback);
  return () => window.removeEventListener("pi-web:session-batch-change", callback);
}
export function useSessionBatchState(): BatchState {
  return JSON.parse(useSyncExternalStore(subscribeBatch, batchSnapshot, () => EMPTY)) as BatchState;
}
export function selectSessionBatch(
  id: string,
  selected: boolean,
  range = false,
  orderedIds?: readonly string[],
  anchorId?: string | null,
) {
  if (!isSessionBatchMode()) {
    setSessionBatchMode(true);
    if (range && anchorId && anchorId !== id && (!orderedIds || orderedIds.includes(anchorId))) {
      toggleSessionBatchSelect(anchorId, true, false, orderedIds);
    }
  }
  toggleSessionBatchSelect(id, selected, range, orderedIds);
}
export const SESSION_MENU_DELETE_CONFIRM_MS = 4000;
export const SESSION_OPTIMISTIC_DELETE_EVENT = "pi-web:session-delete-optimistic";
export function dispatchOptimisticSessionDelete(ids: readonly string[], pending: boolean) {
  if (typeof window === "undefined" || !ids.length) return;
  window.dispatchEvent(new CustomEvent(SESSION_OPTIMISTIC_DELETE_EVENT, { detail: { ids: [...ids], pending } }));
}
export const SESSION_MENU_VIEWPORT_MARGIN = 12;
export function clampSessionMenu(x: number, y: number, width: number, height: number, viewportWidth: number, viewportHeight: number, margin = SESSION_MENU_VIEWPORT_MARGIN) {
  const safeMargin = Math.max(0, margin);
  return {
    x: Math.max(safeMargin, Math.min(x, Math.max(safeMargin, viewportWidth - width - safeMargin))),
    y: Math.max(safeMargin, Math.min(y, Math.max(safeMargin, viewportHeight - height - safeMargin))),
  };
}
