"use client";

import { useSyncExternalStore } from "react";

type Hook = (...args: unknown[]) => unknown;
export function sessionMenuCall<T = unknown>(name: string, ...args: unknown[]): T {
  const fn = (window as unknown as Record<string, unknown>)[`__PI_ENH_${name}__`];
  if (typeof fn !== "function") throw new Error("会话操作尚未就绪，请稍后重试");
  return (fn as Hook)(...args) as T;
}
export interface BatchState { active: boolean; busy: boolean; ids: string[] }
const EMPTY = JSON.stringify({ active: false, busy: false, ids: [] });
function batchSnapshot() {
  if (typeof window === "undefined") return EMPTY;
  const w = window as unknown as Record<string, unknown>;
  if (typeof w.__PI_ENH_IS_SESSION_BATCH_MODE__ !== "function") return EMPTY;
  return JSON.stringify({
    active: sessionMenuCall<boolean>("IS_SESSION_BATCH_MODE"),
    busy: typeof w.__PI_ENH_IS_SESSION_BATCH_BUSY__ === "function" && sessionMenuCall<boolean>("IS_SESSION_BATCH_BUSY"),
    ids: sessionMenuCall<string[]>("GET_SELECTED_BATCH_SESSION_IDS"),
  });
}
function subscribeBatch(callback: () => void) {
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
  const alreadyActive = (() => {
    try { return sessionMenuCall<boolean>("IS_SESSION_BATCH_MODE"); }
    catch { return false; }
  })();
  if (!alreadyActive) {
    sessionMenuCall("SET_SESSION_BATCH_MODE", true);
    if (range && anchorId && anchorId !== id && (!orderedIds || orderedIds.includes(anchorId))) {
      sessionMenuCall("TOGGLE_SESSION_BATCH_SELECT", anchorId, true, false, orderedIds);
    }
  }
  sessionMenuCall("TOGGLE_SESSION_BATCH_SELECT", id, selected, range, orderedIds);
}
export interface SessionRowMenuState { pinned: boolean; unread: boolean; color: string }
export function readSessionRowMenuState(id: string): SessionRowMenuState {
  try { return sessionMenuCall<SessionRowMenuState>("GET_SESSION_ROW_STATE", id); }
  catch { return { pinned: false, unread: false, color: "" }; }
}
export function readSessionRowMenuStateStrict(id: string): SessionRowMenuState {
  const value = sessionMenuCall<unknown>("GET_SESSION_ROW_STATE", id);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("无法读取会话状态");
  const state = value as Partial<SessionRowMenuState>;
  if (typeof state.pinned !== "boolean" || typeof state.unread !== "boolean" || typeof state.color !== "string") {
    throw new Error("会话状态返回不完整");
  }
  return { pinned: state.pinned, unread: state.unread, color: state.color };
}
export function sessionRowCommand(id: string, action: string) {
  return sessionMenuCall("SESSION_ROW_COMMAND", id, action);
}
export const SESSION_MENU_DELETE_CONFIRM_MS = 4000;
export const SESSION_OPTIMISTIC_DELETE_EVENT = "pi-web:session-delete-optimistic";
export function dispatchOptimisticSessionDelete(ids: readonly string[], pending: boolean) {
  if (typeof window === "undefined" || !ids.length) return;
  window.dispatchEvent(new CustomEvent(SESSION_OPTIMISTIC_DELETE_EVENT, { detail: { ids: [...ids], pending } }));
}
export function clampSessionMenu(x: number, y: number, width: number, height: number, viewportWidth: number, viewportHeight: number) {
  return { x: Math.max(8, Math.min(x, viewportWidth - width - 8)), y: Math.max(8, Math.min(y, viewportHeight - height - 8)) };
}
