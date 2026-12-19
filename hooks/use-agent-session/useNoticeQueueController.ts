import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { admitNativeNotification, NATIVE_NOTIFICATION_POLICY_CHANGE_EVENT } from "@/lib/native-notifications";
import { noticeRecoveryFromError, readNoticeRecovery, type NoticeRecovery } from "@/lib/notice-recovery";
import {
  ACTION_NOTICE_VISIBLE_MS,
  createNoticeId,
  NOTICE_EXIT_ANIMATION_MS,
  NOTICE_VISIBLE_MS,
  WARNING_NOTICE_VISIBLE_MS,
  noticeReducer,
  type NoticeType,
} from "./session-types-and-utils";

export function useNoticeQueueController() {
  const [noticeState, dispatchNotice] = useReducer(noticeReducer, { visible: [], pending: [] });
  const [pausedNoticeId, setPausedNoticeId] = useState<string | null>(null);
  const noticeRemainingMsRef = useRef(NOTICE_VISIBLE_MS);
  const noticeTimerStartedAtRef = useRef<number | null>(null);
  const noticeOldestIdRef = useRef<string | null>(null);

  const addNotice = useCallback((notice: { id?: string; message: string; type?: NoticeType; recovery?: NoticeRecovery; error?: unknown }) => {
    const message = notice.message.trim();
    if (!message) return;
    const item = {
      id: notice.id ?? createNoticeId(),
      message,
      type: notice.type ?? "info",
      recovery: noticeRecoveryFromError(notice.error) ?? readNoticeRecovery(notice.recovery),
    };
    if (!admitNativeNotification(item)) return;
    dispatchNotice({ type: "add", notice: item });
  }, []);

  const dismissNotice = useCallback((id: string) => dispatchNotice({ type: "remove", id }), []);

  useEffect(() => {
    const onPolicyChange = () => dispatchNotice({ type: "refilter" });
    window.addEventListener(NATIVE_NOTIFICATION_POLICY_CHANGE_EVENT, onPolicyChange);
    return () => window.removeEventListener(NATIVE_NOTIFICATION_POLICY_CHANGE_EVENT, onPolicyChange);
  }, []);

  // Pause notice expiry while hovered or focused.
  // The remainingMs/startedAt/oldestId refs implement a true pause-and-resume instead of resetting the 5s timer.
  useEffect(() => {
    if (noticeState.visible.length === 0) {
      noticeOldestIdRef.current = null;
      return;
    }
    const exiting = noticeState.visible.find((notice) => notice.exiting);
    if (exiting) {
      const t = setTimeout(() => {
        dispatchNotice({ type: "remove", id: exiting.id });
      }, NOTICE_EXIT_ANIMATION_MS);
      return () => clearTimeout(t);
    }
    const oldest = noticeState.visible[0];
    if (!oldest) return;
    if (noticeOldestIdRef.current !== oldest.id) {
      noticeOldestIdRef.current = oldest.id;
      noticeRemainingMsRef.current = oldest.recovery
        ? ACTION_NOTICE_VISIBLE_MS
        : (oldest.type === "error" || oldest.type === "warning")
          ? WARNING_NOTICE_VISIBLE_MS
          : NOTICE_VISIBLE_MS;
    }
    if (noticeState.visible.some((notice) => notice.id === pausedNoticeId)) return;
    noticeTimerStartedAtRef.current = Date.now();
    const t = setTimeout(() => {
      dispatchNotice({ type: "mark_oldest_exiting" });
    }, noticeRemainingMsRef.current);
    return () => {
      clearTimeout(t);
      if (noticeTimerStartedAtRef.current !== null) {
        noticeRemainingMsRef.current = Math.max(
          0,
          noticeRemainingMsRef.current - (Date.now() - noticeTimerStartedAtRef.current),
        );
        noticeTimerStartedAtRef.current = null;
      }
    };
  }, [noticeState.visible, pausedNoticeId]);

  return {
    noticeState,
    dispatchNotice,
    addNotice,
    dismissNotice,
    setPausedNoticeId,
  };
}
