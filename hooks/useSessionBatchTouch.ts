import { useEffect, useRef, type RefObject } from "react";
import { selectSessionBatch, type BatchState } from "@/lib/session-row-menu-actions";

/** Checkbox-origin gestures only: row text retains native scrolling and long hold. */
export function useSessionBatchTouch(root: RefObject<HTMLDivElement | null>, state: BatchState, scope: string) {
  const latest = useRef(state); latest.current = state;
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    return installSessionBatchTouch(el, () => latest.current, selectSessionBatch);
  }, [root, scope, state.active, state.busy]);
}

export function installSessionBatchTouch(
  el: HTMLElement,
  state: () => BatchState,
  select: (id: string, checked: boolean, range?: boolean) => void,
) {
  let gesture: { id: number; checked: boolean; last: string; x: number; y: number } | null = null;
  let frame = 0;
  let suppressUntil = 0;
  const rowAt = (x: number, y: number) => {
    const row = el.ownerDocument.elementFromPoint(x, y)?.closest<HTMLElement>("[data-pi-enh-session-id]");
    return row && el.contains(row) && row.getAttribute("aria-disabled") !== "true" ? row : null;
  };
  const stop = () => { gesture = null; cancelAnimationFrame(frame); frame = 0; };
  const apply = () => {
    if (!gesture || !state().active || state().busy) { stop(); return; }
    const row = rowAt(gesture.x, gesture.y);
    const id = row?.dataset.piEnhSessionId;
    if (id && id !== gesture.last) { gesture.last = id; select(id, gesture.checked, true); }
  };
  const tick = () => {
    if (!gesture) return;
    const rect = el.getBoundingClientRect();
    const delta = gesture.y < rect.top + 30 ? -9 : gesture.y > rect.bottom - 30 ? 9 : 0;
    if (delta) { el.scrollTop += delta; apply(); }
    if (gesture) frame = requestAnimationFrame(tick);
  };
  const start = (event: TouchEvent) => {
    stop(); suppressUntil = 0;
    if (!state().active || state().busy || event.touches.length !== 1) return;
    const target = event.target instanceof Element ? event.target.closest<HTMLInputElement>(".pi-native-session-batch-checkbox") : null;
    const row = target?.closest<HTMLElement>("[data-pi-enh-session-id]");
    const id = row?.dataset.piEnhSessionId;
    if (!target || !id || !el.contains(target) || target.disabled) return;
    const touch = event.touches[0];
    if (!event.cancelable) return;
    event.preventDefault(); // before state mutation: prevent the compatibility click toggle
    gesture = { id: touch.identifier, checked: !state().ids.includes(id), last: id, x: touch.clientX, y: touch.clientY };
    suppressUntil = Date.now() + 1500;
    select(id, gesture.checked, false);
    frame = requestAnimationFrame(tick);
  };
  const move = (event: TouchEvent) => {
    if (!gesture) return;
    if (event.touches.length !== 1) { stop(); return; }
    const touch = event.touches[0];
    if (touch.identifier !== gesture.id) { stop(); return; }
    if (event.cancelable) event.preventDefault();
    gesture.x = touch.clientX; gesture.y = touch.clientY;
    apply();
  };
  const end = () => { if (gesture) suppressUntil = Date.now() + 800; stop(); };
  const click = (event: MouseEvent) => {
    if (Date.now() < suppressUntil && event.target instanceof Element && event.target.closest(".pi-native-session-batch-checkbox")) {
      event.preventDefault(); event.stopPropagation();
    }
  };
  el.addEventListener("touchstart", start, { passive: false });
  el.addEventListener("touchmove", move, { passive: false });
  el.addEventListener("touchend", end);
  el.addEventListener("touchcancel", end);
  el.addEventListener("click", click, true);
  window.addEventListener("blur", stop);
  return () => {
    stop();
    el.removeEventListener("touchstart", start);
    el.removeEventListener("touchmove", move);
    el.removeEventListener("touchend", end);
    el.removeEventListener("touchcancel", end);
    el.removeEventListener("click", click, true);
    window.removeEventListener("blur", stop);
  };
}
