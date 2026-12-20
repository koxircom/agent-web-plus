"use client";

import { useCallback, useEffect, useState } from "react";

export const INLINE_CONFIRM_TIMEOUT_MS = 4500;

export interface InlineConfirmOptions {
  timeoutMs?: number;
  disabled?: boolean;
  matchAttr?: string;
}

/**
 * Shared in-place two-click confirmation state with timeout, outside pointerdown,
 * and capture Escape cancellation (without leaking Escape to parent modals/streams).
 */
export function useInlineConfirm({
  timeoutMs = INLINE_CONFIRM_TIMEOUT_MS,
  disabled = false,
  matchAttr = "data-inline-confirm-id",
}: InlineConfirmOptions = {}) {
  const [confirmId, setConfirmId] = useState<string | null>(null);

  useEffect(() => {
    if (disabled) setConfirmId(null);
  }, [disabled]);

  useEffect(() => {
    if (confirmId === null) return;
    const timer = window.setTimeout(() => setConfirmId(null), timeoutMs);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(`[${matchAttr}]`)?.getAttribute(matchAttr) === confirmId) return;
      setConfirmId(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      setConfirmId(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [confirmId, matchAttr, timeoutMs]);

  const isConfirming = useCallback((id: string) => confirmId === id, [confirmId]);

  const armOrConfirm = useCallback(
    (id: string, onConfirmed: () => void) => {
      if (disabled) return;
      if (confirmId !== id) {
        setConfirmId(id);
        return;
      }
      setConfirmId(null);
      onConfirmed();
    },
    [confirmId, disabled],
  );

  const reset = useCallback(() => {
    setConfirmId(null);
  }, []);

  return { confirmId, isConfirming, armOrConfirm, reset };
}
