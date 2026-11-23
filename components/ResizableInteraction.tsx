"use client";
import { useId, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { VerticalResizeHandle } from "./VerticalResizeHandle";

/** Presentation only: never dismisses, cancels, answers, or unmounts a request. */
export function ResizableInteraction({ children }: { children: ReactNode }) {
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  const [minimized, setMinimized] = useState(false);
  const gesture = useRef<{ pointer: number; y: number; height: number; prior: number | null; priorMinimized: boolean; moved: boolean } | null>(null);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  const suppressDouble = useRef(0);
  const clamp = (value: number) => Math.max(100, Math.min(Math.max(100, (window.visualViewport?.height || window.innerHeight) * .65), value));
  function down(e: PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    gesture.current = { pointer: e.pointerId, y: e.clientY, height: content.current?.getBoundingClientRect().height || 220, prior: height, priorMinimized: minimized, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    const delta = g.y - e.clientY;
    if (!g.moved && Math.abs(delta) < 4) return;
    g.moved = true;
    lastTap.current = null;
    suppressDouble.current = Date.now() + 400;
    setMinimized(false);
    setHeight(clamp(g.height + delta));
  }
  function cancel(e: PointerEvent<HTMLButtonElement>) {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return; // Normal release also emits lostpointercapture; keep completed taps.
    setHeight(g.prior);
    setMinimized(g.priorMinimized);
    gesture.current = null;
    lastTap.current = null;
  }
  function up(e: PointerEvent<HTMLButtonElement>) {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    gesture.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (g.moved) return;
    if (minimized) {
      setMinimized(false); lastTap.current = null; suppressDouble.current = Date.now() + 400; return;
    }
    // Mobile browsers do not consistently emit dblclick after touch pointers.
    if (e.pointerType !== "mouse") {
      const old = lastTap.current, now = Date.now();
      if (old && now - old.at < 350 && Math.hypot(e.clientX - old.x, e.clientY - old.y) < 24 && now > suppressDouble.current) {
        setMinimized(true); lastTap.current = null;
      } else lastTap.current = { at: now, x: e.clientX, y: e.clientY };
    }
  }
  return <section className={`pi-interaction-resizable ${minimized ? "pi-interaction-minimized" : ""}`}>
    <VerticalResizeHandle className="pi-interaction-resizer" aria-label={minimized ? "展开交互弹窗" : "调整交互弹窗高度，双击最小化"} aria-expanded={!minimized} aria-controls={id}
      title={minimized ? "点击展开" : "拖动调整高度；双击最小化"}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onLostPointerCapture={cancel}
      onDoubleClick={() => { if (Date.now() > suppressDouble.current) setMinimized(true); }}
      onClick={e => { if (e.detail === 0) setMinimized(v => !v); }}
      onKeyDown={e => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); setMinimized(false); setHeight(clamp((height ?? content.current?.getBoundingClientRect().height ?? 220) + (e.key === "ArrowUp" ? 24 : -24))); } }} />
    <div id={id} ref={content} className="pi-interaction-content" hidden={minimized} style={{ height: height ?? undefined }}>{children}</div>
  </section>;
}
