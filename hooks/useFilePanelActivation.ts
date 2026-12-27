"use client";
import { useEffect, useMemo, useRef, type PointerEvent, type KeyboardEvent, type MouseEvent } from "react";
import { createFilePanelActivation } from "@/lib/file-panel-activation";

export function hasNativeTextSelection(target?: Element | null) {
  if (typeof window === "undefined") return false;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
  if (
    target &&
    target.tagName === "BUTTON" &&
    !target.hasAttribute("data-file-open") &&
    typeof selection.containsNode === "function"
  ) {
    try {
      if (!selection.containsNode(target, true)) return false;
    } catch {
      /* 保守回退为有选区拦截 */
    }
  }
  return true;
}
export function isTouchCapableFilePanelEnvironment() {
  return typeof navigator !== "undefined" && (navigator.maxTouchPoints > 0 ||
    (typeof matchMedia === "function" && matchMedia("(any-pointer: coarse)").matches));
}
function control(target: EventTarget | null): Element | null {
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  return element?.closest('button, a, [role="button"], [data-file-open]') || null;
}
export function useFilePanelActivation() {
  const ref = useRef<ReturnType<typeof createFilePanelActivation<Element>> | null>(null);
  if (!ref.current) ref.current = createFilePanelActivation<Element>({ hasSelection: hasNativeTextSelection });
  const owner = ref.current;
  useEffect(() => {
    const selection = () => owner.selectionChanged();
    const blur = () => owner.reset();
    document.addEventListener("selectionchange", selection);
    window.addEventListener("blur", blur);
    return () => { document.removeEventListener("selectionchange", selection); window.removeEventListener("blur", blur); owner.reset(); };
  }, [owner]);
  return useMemo(() => ({
    consume: owner.consume,
    props: {
      onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
        if (!event.nativeEvent.isTrusted) { owner.reset(); return; }
        owner.pointerDown(event.pointerId, event.pointerType, control(event.target), event.clientX, event.clientY, event.isPrimary, event.button);
      },
      onPointerMoveCapture(event: PointerEvent<HTMLDivElement>) { owner.pointerMove(event.pointerId, event.clientX, event.clientY); },
      onPointerUpCapture(event: PointerEvent<HTMLDivElement>) { owner.pointerUp(event.pointerId, control(event.target)); },
      onPointerCancelCapture(event: PointerEvent<HTMLDivElement>) { owner.pointerCancel(event.pointerId); },
      onContextMenuCapture() { owner.contextMenu(); },
      onKeyDownCapture(event: KeyboardEvent<HTMLDivElement>) { owner.keyboardDown(control(event.target), event.nativeEvent.isTrusted, event.key); },
      onClickCapture(event: MouseEvent<HTMLDivElement>) { owner.click(control(event.target), event.nativeEvent.isTrusted, event.detail, event.nativeEvent); },
    },
  }), [owner]);
}
