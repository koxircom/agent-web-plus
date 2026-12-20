"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { getDraft } from "@/lib/draft-store";

export function useChatInputHeightResizer(args: {
  draftKey?: string;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  customHeight: number | null;
  heightLocked: boolean;
  setCustomHeight: (height: number | null, locked?: boolean) => void;
  resizeTextarea: () => void;
}) {
  const { draftKey, textareaRef, customHeight, heightLocked, setCustomHeight, resizeTextarea } = args;

  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const gestureRef = useRef<{ owner: string | undefined; y: number; height: number; latest: number | null } | null>(null);
  const ignoreResizeClickRef = useRef(false);
  const effectiveCustomHeight = dragHeight ?? customHeight;
  const fixedHeight = dragHeight !== null || heightLocked;

  const measureComposerHeight = useCallback(() => {
    const ta = textareaRef.current;
    // The formatting plugin owns its visible editable, not the hidden proxy.
    const formatted = ta?.parentElement?.querySelector<HTMLElement>(".pi-enh-formatted-composer:not([style*='display: none'])");
    return (formatted ?? ta)?.getBoundingClientRect().height || 28;
  }, []);

  const handleResizerPointerDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    ignoreResizeClickRef.current = false;
    gestureRef.current = { owner: draftKey, y: e.clientY, height: measureComposerHeight(), latest: null };
    e.currentTarget.setPointerCapture(e.pointerId);
  }, [draftKey, measureComposerHeight]);

  const handleResizerPointerMove = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.owner !== draftKey) return;
    const delta = gesture.y - e.clientY;
    if (gesture.latest === null && Math.abs(delta) < 4) return;
    const viewportHeight = window.visualViewport?.height || window.innerHeight;
    const height = Math.max(44, Math.min(Math.floor(viewportHeight * 0.8), Math.round(gesture.height + delta)));
    gesture.latest = height;
    ignoreResizeClickRef.current = true;
    setDragHeight(height);
  }, [draftKey]);

  const handleResizerPointerUp = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (gesture && gesture.owner === draftKey && gesture.latest !== null) {
      // One write per completed gesture, using its latest value even in one React batch.
      setCustomHeight(gesture.latest, true);
    }
    setDragHeight(null);
  }, [draftKey, setCustomHeight]);

  const handleResizerPointerCancel = useCallback(() => {
    if (!gestureRef.current) return;
    gestureRef.current = null;
    setDragHeight(null);
  }, []);

  const toggleComposerHeightLock = useCallback(() => {
    if (ignoreResizeClickRef.current) {
      ignoreResizeClickRef.current = false;
      return;
    }
    // Unlock also discards the manual minimum so automatic sizing resumes immediately.
    setCustomHeight(heightLocked ? null : measureComposerHeight(), !heightLocked);
  }, [heightLocked, measureComposerHeight, setCustomHeight]);

  useLayoutEffect(() => {
    gestureRef.current = null;
    setDragHeight(null);
    if (draftKey && !getDraft(draftKey)?.value?.trim() && !heightLocked) {
      setCustomHeight(null, false);
    }
  }, [draftKey, heightLocked, setCustomHeight]);

  useEffect(() => {
    const handlePreferencesChange = () => {
      resizeTextarea();
    };
    window.addEventListener("pi:composer-preferences-change", handlePreferencesChange);
    return () => {
      window.removeEventListener("pi:composer-preferences-change", handlePreferencesChange);
    };
  }, [resizeTextarea]);

  return {
    dragHeight,
    effectiveCustomHeight,
    fixedHeight,
    handleResizerPointerDown,
    handleResizerPointerMove,
    handleResizerPointerUp,
    handleResizerPointerCancel,
    toggleComposerHeightLock,
  };
}
