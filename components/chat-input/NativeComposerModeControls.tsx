"use client";

import React, { useState, useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import composerModeIcons from "../../lib/composer-mode-icons.json";
import {
  executeComposerGoalAction,
  readNativeComposerModeSnapshot,
  requestExitDisabledComposerMode,
  requestSwitchComposerMode,
  type ComposerGoalSnapshot,
  type ComposerMode,
  type ComposerModeSnapshot,
} from "@/lib/native-composer-mode-store";
import { FolderIcon, getFileIcon } from "../FileIcons";
import { ComposerQueueIcon, LazyNativeComposerAddMenu } from "./ChatInputLazyControls";

export const COMPOSITION_END_ENTER_GRACE_MS = 100;
export const TEXT_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export const ANCHORED_MENU_GAP = 8;

export type { ComposerMode, ComposerGoalSnapshot, ComposerModeSnapshot };

export function readComposerModeSnapshot(sessionId?: string | null, draftKey?: string | null): ComposerModeSnapshot {
  return readNativeComposerModeSnapshot(
    sessionId !== undefined || draftKey !== undefined ? { sessionId, draftKey } : undefined,
  );
}

/** A disabled enhancement must not hide an active backend mode. */
export function NativeDisabledComposerModeNotice({ sessionId }: { sessionId: string | undefined }) {
  const [snapshot, setSnapshot] = useState<ComposerModeSnapshot>(() => readComposerModeSnapshot(sessionId ?? null));
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  useEffect(() => {
    const refresh = () => setSnapshot(readComposerModeSnapshot(sessionId ?? null));
    refresh();
    window.addEventListener("pi-enh-composer-mode-change", refresh);
    return () => window.removeEventListener("pi-enh-composer-mode-change", refresh);
  }, [sessionId]);
  const mode = snapshot.sessionId === sessionId ? snapshot.mode : "normal";
  if (!sessionId || (mode !== "plan" && mode !== "goal")) return null;
  const exit = () => {
    const current = readComposerModeSnapshot(sessionId ?? null);
    if (busyRef.current || current.sessionId !== sessionId || current.mode !== mode) return;
    busyRef.current = true;
    setBusy(true);
    void requestExitDisabledComposerMode(sessionId).catch(() => false).finally(() => { busyRef.current = false; setBusy(false); });
  };
  const label = mode === "plan" ? "只读计划" : "目标";
  return <div className="chat-composer-disabled-mode-notice" data-pi-native-disabled-mode-notice="true" role="status">
    <span>后台仍处于{label}模式{mode === "plan" ? "（只读）" : ""}，界面增强已关闭</span>
    <button type="button" disabled={busy} onClick={exit}>退出{label}模式</button>
  </div>;
}

export function formatComposerGoalDuration(totalMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(totalMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0 ? `${hours}h ${minutes}m ${seconds}s` : minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

/**
 * Native React controls project the mode bridge's authoritative snapshot. Keeping
 * the subscription in this leaf prevents mode/goal updates from rerendering the
 * controlled textarea while the user is typing or composing IME text.
 */
export function NativeComposerModeControls({ sessionId, draftKey, onModeChange, goalHost = null, onGoalVisibilityChange, onOpenFile, onFocusComposer, durable }: { sessionId?: string | null; draftKey?: string; onModeChange: (mode: ComposerMode) => void; goalHost?: HTMLElement | null; onGoalVisibilityChange?: (visible: boolean) => void; onOpenFile: () => void; onFocusComposer?: () => void; durable?: { enabled: boolean; onToggle: () => void; onOpenStatus: () => void } }) {
  const [snapshot, setSnapshot] = useState<ComposerModeSnapshot>(() => ({ sessionId: null, mode: "normal", goal: null }));
  const [goalClockNow, setGoalClockNow] = useState(0);
  const [goalExpanded, setGoalExpanded] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);

  const refresh = useCallback(() => {
    const nextSnapshot = readComposerModeSnapshot(sessionId, draftKey);
    setSnapshot((current) => {
      const currentGoal = current.goal;
      const nextGoal = nextSnapshot.goal;
      const sameGoal = currentGoal === nextGoal || (
        currentGoal !== null &&
        nextGoal !== null &&
        currentGoal.sessionId === nextGoal.sessionId &&
        currentGoal.mode === nextGoal.mode &&
        currentGoal.goal === nextGoal.goal &&
        currentGoal.paused === nextGoal.paused &&
        currentGoal.pausePending === nextGoal.pausePending &&
        currentGoal.goalElapsedMs === nextGoal.goalElapsedMs &&
        currentGoal.goalActiveSinceMs === nextGoal.goalActiveSinceMs &&
        currentGoal.statusKey === nextGoal.statusKey &&
        currentGoal.action === nextGoal.action
      );
      return current.sessionId === nextSnapshot.sessionId && current.mode === nextSnapshot.mode && sameGoal
        ? current
        : nextSnapshot;
    });
    onModeChange(nextSnapshot.mode);
  }, [onModeChange, sessionId, draftKey]);

  useEffect(() => {
    refresh();
    window.addEventListener("pi-enh-composer-mode-change", refresh);
    window.addEventListener("pi-native-composer-preferences-change", refresh);
    return () => {
      window.removeEventListener("pi-enh-composer-mode-change", refresh);
      window.removeEventListener("pi-native-composer-preferences-change", refresh);
    };
  }, [refresh]);

  useEffect(() => {
    const goal = snapshot.goal;
    if (
      !goal ||
      goal.statusKey !== "active" ||
      typeof goal.goalElapsedMs !== "number" ||
      typeof goal.goalActiveSinceMs !== "number"
    ) return;

    const interval = window.setInterval(() => setGoalClockNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [
    snapshot.goal?.sessionId,
    snapshot.goal?.goal,
    snapshot.goal?.statusKey,
    snapshot.goal?.goalElapsedMs,
    snapshot.goal?.goalActiveSinceMs,
  ]);

  const [deleteConfirming, setDeleteConfirming] = useState(false);
  const [deletingGoal, setDeletingGoal] = useState(false);
  const deletingGoalRef = useRef(false);
  const goalDeleteBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!deleteConfirming) return;
    const timer = window.setTimeout(() => setDeleteConfirming(false), 4500);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && goalDeleteBtnRef.current?.contains(target)) return;
      setDeleteConfirming(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      setDeleteConfirming(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [deleteConfirming]);

  useEffect(() => setAddMenuOpen(false), [snapshot.sessionId]);
  const closeAddMenu = useCallback((restoreFocus = false) => {
    setAddMenuOpen(false);
    if (restoreFocus) addButtonRef.current?.focus();
  }, []);
  const selectAddMenuMode = useCallback((mode: "plan" | "goal") => {
    // Read the store at activation time: another page can change the mode
    // while this menu remains open, before React has painted the new state.
    const current = readComposerModeSnapshot(sessionId, draftKey);
    closeAddMenu();
    if (current.sessionId !== snapshot.sessionId) return;
    const switchMode = requestSwitchComposerMode;
    try { void switchMode(current.mode === mode ? "normal" : mode, current.sessionId ?? undefined, { draftKey }); } catch (_) {}
    onFocusComposer?.();
  }, [closeAddMenu, onFocusComposer, snapshot.sessionId, sessionId, draftKey]);

  const exitMode = useCallback(() => {
    const switchMode = requestSwitchComposerMode;
    try { void switchMode("normal", snapshot.sessionId ?? undefined, { draftKey }); } catch (_) {}
    onFocusComposer?.();
  }, [onFocusComposer, snapshot.sessionId, draftKey]);

  const handleGoalAction = useCallback(() => {
    const { goal } = snapshot;
    if (goal && goal.action) {
      try { void executeComposerGoalAction(goal.action, goal.sessionId, { draftKey }); } catch (_) {}
    }
  }, [snapshot, draftKey]);

  const handleGoalDelete = useCallback(async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (deletingGoalRef.current) return;
    if (!deleteConfirming) {
      setDeleteConfirming(true);
      return;
    }
    deletingGoalRef.current = true;
    setDeletingGoal(true);
    setDeleteConfirming(false);
    const { goal, sessionId: activeSid } = snapshot;
    const targetSessionId = goal?.sessionId || activeSid;
    try {
      try {
        await executeComposerGoalAction("delete", targetSessionId ?? undefined, { draftKey });
      } catch (_) {}
      // A failed or uncertain request must not trigger a second deletion.
      return;
    } finally {
      deletingGoalRef.current = false;
      setDeletingGoal(false);
    }
  }, [deleteConfirming, snapshot, draftKey]);

  const modeLabel = snapshot.mode === "plan" ? "计划" : snapshot.mode === "goal" ? "目标" : "";
  const modePending = !snapshot.sessionId && Boolean(modeLabel);
  const goal = snapshot.goal;
  const goalText = goal?.goal?.trim() || "";
  useEffect(() => {
    setGoalExpanded(false);
    setDeleteConfirming(false);
  }, [snapshot.sessionId, goalText]);
  const hasGoalSummary = Boolean(goal && goalText);
  const goalDurationMs = goal && typeof goal.goalElapsedMs === "number"
    ? goal.goalElapsedMs + (
      goal.statusKey === "active" && typeof goal.goalActiveSinceMs === "number"
        ? Math.max(0, (goalClockNow || Date.now()) - goal.goalActiveSinceMs)
        : 0
    )
    : null;
  const goalActionLabel = goal?.action === "resume"
    ? (goal.statusKey === "pending" ? "取消待暂停" : "继续目标")
    : "暂停目标";
  const goalActionText = goal?.statusKey === "pending"
    ? "取消"
    : goal?.action === "resume"
      ? "继续"
      : "暂停";
  const goalStatusLabels: Record<ComposerGoalSnapshot["statusKey"], string> = {
    pending: "等待暂停的目标", paused: "已暂停的目标", active: "进行中的目标", idle: "等待继续的目标", blocked: "已阻塞的目标",
    usageLimited: "额度受限的目标", budgetLimited: "预算受限的目标", complete: "已完成的目标",
  };
  const goalStatusLabel = goal ? goalStatusLabels[goal.statusKey] || "状态待确认" : "";

  const goalSummary = goalText && goal && (
            <div
              className="chat-composer-goal-summary"
              data-status={goal.statusKey}
              data-expanded={goalExpanded || undefined}
              role="group"
              aria-label={`当前目标，${goalStatusLabel}：${goalText}`}
              title={`${goalStatusLabel}：${goalText}`}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">{composerModeIcons.goal.map(d => <path key={d} d={d} />)}</svg>
              <span className="chat-composer-goal-status">{goalStatusLabel}</span>
              <span className="chat-composer-goal-text">{goalText}</span>
              {goalDurationMs !== null && (
                <span className="chat-composer-goal-timer" aria-label="目标累计运行时间" title="目标累计运行时间">
                  {formatComposerGoalDuration(goalDurationMs)}
                </span>
              )}
              <button
                ref={goalDeleteBtnRef}
                type="button"
                className={`chat-composer-goal-action chat-composer-goal-delete-btn${deleteConfirming ? " chat-composer-goal-delete-confirming" : ""}`}
                aria-label={deleteConfirming ? "再次点击确认删除目标" : "删除目标"}
                aria-busy={deletingGoal || undefined}
                title={deleteConfirming ? "再次点击确认删除目标" : "删除当前目标并退出目标模式"}
                disabled={deletingGoal}
                onClick={handleGoalDelete}
              >
                <ComposerQueueIcon kind="delete" />
              </button>
              {goal.action && (
                <button
                  type="button"
                  className="chat-composer-goal-action chat-composer-goal-pause-btn"
                  aria-label={goalActionLabel}
                  title={goalActionLabel}
                  onClick={handleGoalAction}
                >
                  {goal.action === "resume" ? (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <polygon points="6 4 20 12 6 20" />
                    </svg>
                  ) : (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <rect x="6" y="5" width="4" height="14" rx="1.2" />
                      <rect x="14" y="5" width="4" height="14" rx="1.2" />
                    </svg>
                  )}
                </button>
              )}
              <button type="button" className="chat-composer-goal-action chat-composer-goal-expand-btn"
                aria-label={goalExpanded ? "收起目标详情" : "展开目标详情"} title={goalExpanded ? "收起目标详情" : "展开目标详情"} aria-expanded={goalExpanded}
                onClick={() => setGoalExpanded((open) => !open)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M14 4h6v6M20 4l-6 6M10 20H4v-6M4 20l6-6" />
                </svg>
              </button>
              {goalExpanded && <div className="chat-composer-goal-expanded" role="region" aria-label="目标详情">{goalText}</div>}
            </div>
  );

  useEffect(() => {
    onGoalVisibilityChange?.(hasGoalSummary);
  }, [hasGoalSummary, onGoalVisibilityChange]);

  useEffect(() => () => onGoalVisibilityChange?.(false), [onGoalVisibilityChange]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === "function") {
      const id = win.requestIdleCallback(() => {
        void import("../NativeComposerAddMenu").catch(() => {});
      }, { timeout: 2200 });
      return () => { win.cancelIdleCallback?.(id); };
    }
    const timer = window.setTimeout(() => {
      void import("../NativeComposerAddMenu").catch(() => {});
    }, 2200);
    return () => { window.clearTimeout(timer); };
  }, []);

  useEffect(() => {
    if (!addMenuOpen || typeof window === "undefined") return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      closeAddMenu(true);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [addMenuOpen, closeAddMenu]);

  const { locale } = useI18n();
  const isEnLocale = locale === "en";

  return (
    <>
      {goalHost && goalSummary ? createPortal(goalSummary, goalHost) : null}
      <button
        ref={addButtonRef}
        type="button"
        className={`chat-composer-add-btn pi-enh-composer-add-btn${addMenuOpen ? " active" : ""}`}
        aria-label={isEnLocale ? "Open attachments and mode menu" : "打开附件与模式菜单"}
        aria-haspopup="menu"
        aria-expanded={addMenuOpen}
        title={isEnLocale ? "Add attachments or switch mode" : "添加附件或切换模式"}
        onPointerEnter={() => { void import("../NativeComposerAddMenu"); }}
        onFocus={() => { void import("../NativeComposerAddMenu"); }}
        onClick={() => setAddMenuOpen(open => !open)}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M8 3v10M3 8h10" />
        </svg>
      </button>
      {addMenuOpen && <LazyNativeComposerAddMenu anchor={addButtonRef} mode={snapshot.mode} durable={durable} onClose={closeAddMenu} onFile={onOpenFile} onMode={selectAddMenuMode} />}
      {modeLabel && (
        <div className="chat-composer-mode-status" data-mode={snapshot.mode} data-pending={modePending || undefined}>
          <button
            type="button"
            className="chat-composer-mode-chip chat-composer-control-capsule"
            aria-label={`退出${modeLabel}模式`}
            title={modePending ? "尚未启用：首次发送时由服务端确认，当前选择仅保存在此设备" : `退出${modeLabel}模式`}
            onClick={exitMode}
          >
            <span className="chat-composer-mode-icon" aria-hidden="true">
              <svg className="chat-composer-mode-symbol" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                {composerModeIcons[snapshot.mode as "plan" | "goal"].map((d) => <path key={d} d={d} />)}
              </svg>
              <svg className="chat-composer-mode-dismiss" width="16" height="16" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="7" fill="var(--text-muted)" />
                <path d="m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4" stroke="var(--bg-panel)" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </span>
            <span>{modeLabel}{modePending ? "（待启用）" : ""}</span>
          </button>
        </div>
      )}
    </>
  );
}

