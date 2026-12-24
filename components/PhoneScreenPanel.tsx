"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  formatPhoneAppLabel,
  PHONE_TOOL_ACTIVE_EVENT,
  type PhoneToolActiveDetail,
} from "@/lib/phone-screen-events";
import "./PhoneScreenPanel.css";

const PHONE_CONTROLS_STORAGE_KEY = "awp-phone-controls-open";

interface PhoneFramePayload {
  seq: number;
  timestamp: number;
  width: number;
  height: number;
  mimeType?: string;
  base64: string;
}

interface RippleItem {
  id: number;
  x: number;
  y: number;
  endX?: number;
  endY?: number;
  source: "user" | "ai";
}

interface DragOverlay {
  startX: number;
  startY: number;
  currX: number;
  currY: number;
}

export interface PhoneScreenStatusSummary {
  connState: "connecting" | "live" | "paused" | "error";
  fps: number;
  appLabel: string;
}

export interface PhoneScreenPanelProps {
  active: boolean;
  locale?: string;
  controlsOpen?: boolean;
  onControlsOpenChange?: (open: boolean) => void;
  onStatusChange?: (status: PhoneScreenStatusSummary) => void;
  hideInlineToggle?: boolean;
}

export function PhoneScreenPanel({
  active,
  locale = "zh-CN",
  controlsOpen: controlledControlsOpen,
  onControlsOpenChange,
  onStatusChange,
  hideInlineToggle = false,
}: PhoneScreenPanelProps) {
  const isEn = locale.toLowerCase().startsWith("en");
  const [uncontrolledControlsOpen, setUncontrolledControlsOpen] = useState(false);
  const isControlled = typeof controlledControlsOpen === "boolean";
  const effectiveControlsOpen = isControlled ? controlledControlsOpen : uncontrolledControlsOpen;
  const [paused, setPaused] = useState(false);
  const [connState, setConnState] = useState<"connecting" | "live" | "error" | "paused">("connecting");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [appLabel, setAppLabel] = useState<string>("");
  const [fps, setFps] = useState<number>(0);
  const [reconnectTick, setReconnectTick] = useState(0);
  const [textOpen, setTextOpen] = useState(false);
  const [textDraft, setTextDraft] = useState("");
  const [sendingText, setSendingText] = useState(false);
  const [actionToast, setActionToast] = useState<string | null>(null);
  const [ripples, setRipples] = useState<RippleItem[]>([]);
  const [dragOverlay, setDragOverlay] = useState<DragOverlay | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number } | null>(null);
  const [frameNaturalSize, setFrameNaturalSize] = useState<{ width: number; height: number } | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const pointerDownRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startUnitX: number;
    startUnitY: number;
    startedAt: number;
  } | null>(null);
  const frameTimestampsRef = useRef<number[]>([]);
  const wheelTimerRef = useRef<number>(0);
  const rippleIdRef = useRef(0);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (isControlled || typeof window === "undefined") return;
    try {
      const saved = window.localStorage.getItem(PHONE_CONTROLS_STORAGE_KEY);
      if (saved === "1" || saved === "true") {
        setUncontrolledControlsOpen(true);
      }
    } catch {
      // Ignore storage access errors in private/restricted browsers
    }
  }, [isControlled]);

  useEffect(() => {
    if (!effectiveControlsOpen) {
      setTextOpen(false);
    }
  }, [effectiveControlsOpen]);

  useEffect(() => {
    onStatusChange?.({ connState, fps, appLabel });
  }, [connState, fps, appLabel, onStatusChange]);

  const toggleControls = useCallback(() => {
    const next = !effectiveControlsOpen;
    if (!next) setTextOpen(false);
    if (!isControlled) {
      setUncontrolledControlsOpen(next);
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(PHONE_CONTROLS_STORAGE_KEY, next ? "1" : "0");
        } catch {
          // Ignore storage access errors
        }
      }
    }
    onControlsOpenChange?.(next);
  }, [effectiveControlsOpen, isControlled, onControlsOpenChange]);

  const showToast = useCallback((msg: string) => {
    setActionToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setActionToast(null), 1600);
  }, []);

  const pushRipple = useCallback((item: Omit<RippleItem, "id">) => {
    const id = ++rippleIdRef.current;
    setRipples((prev) => [...prev.slice(-5), { ...item, id }]);
    setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 820);
  }, []);

  const sendAction = useCallback(async (payload: Record<string, unknown>, toastOnFail?: string) => {
    try {
      const res = await fetch("/api/phone-screen/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({})) as { error?: string };
        showToast(toastOnFail || err.error || (isEn ? "Action failed" : "操作失败"));
        return false;
      }
      return true;
    } catch {
      showToast(toastOnFail || (isEn ? "Connection error" : "连接异常"));
      return false;
    }
  }, [isEn, showToast]);

  // Listen for AI phone tool touch coordinates to show subtle emerald ripples
  useEffect(() => {
    if (!active) return;
    const onPhoneTool = (event: Event) => {
      const detail = (event as CustomEvent<PhoneToolActiveDetail>).detail;
      const hint = detail?.touchHint;
      if (!hint) return;
      pushRipple({
        x: hint.x,
        y: hint.y,
        endX: hint.endX,
        endY: hint.endY,
        source: "ai",
      });
    };
    window.addEventListener(PHONE_TOOL_ACTIVE_EVENT, onPhoneTool);
    return () => window.removeEventListener(PHONE_TOOL_ACTIVE_EVENT, onPhoneTool);
  }, [active, pushRipple]);

  // Lightweight foreground app label polling while active and unpaused
  useEffect(() => {
    if (!active || paused) return;
    let cancelled = false;
    const loadState = async () => {
      try {
        const res = await fetch("/api/phone-screen/status?includeState=1", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          available?: boolean;
          state?: { foregroundPackage?: string; currentPackage?: string; packageName?: string; appName?: string } | null;
        };
        if (cancelled) return;
        const pkg = data.state?.foregroundPackage || data.state?.currentPackage || data.state?.packageName || "";
        const label = data.state?.appName || formatPhoneAppLabel(pkg);
        if (label) setAppLabel(label);
      } catch {
        // Ignore transient status poll errors
      }
    };
    void loadState();
    const timer = setInterval(() => { void loadState(); }, 6000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [active, paused, reconnectTick]);

  // Live SSE frame stream (disconnects immediately when tab inactive or paused)
  useEffect(() => {
    if (!active) return;
    if (paused) {
      setConnState("paused");
      return;
    }
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let es: EventSource | null = null;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      setConnState("connecting");
      setErrorText(null);
      es = new EventSource("/api/phone-screen/stream?maxSize=720&quality=72&minIntervalMs=90");
      es.addEventListener("frame", (ev: MessageEvent) => {
        if (closed) return;
        try {
          const parsed = JSON.parse(String(ev.data)) as PhoneFramePayload;
          if (!parsed.base64) return;
          const mime = parsed.mimeType || "image/jpeg";
          setFrameSrc(`data:${mime};base64,${parsed.base64}`);
          if (parsed.width > 0 && parsed.height > 0) {
            setFrameNaturalSize((prev) =>
              prev && prev.width === parsed.width && prev.height === parsed.height
                ? prev
                : { width: parsed.width, height: parsed.height },
            );
          }
          setConnState("live");
          setErrorText(null);
          attempt = 0;
          const now = Date.now();
          const recent = frameTimestampsRef.current.filter((t) => now - t < 2000);
          recent.push(now);
          frameTimestampsRef.current = recent;
          setFps(Math.round((recent.length / 2) * 10) / 10);
        } catch {
          // Ignore malformed frame payload
        }
      });
      es.onerror = () => {
        if (closed) return;
        es?.close();
        es = null;
        attempt += 1;
        setConnState("error");
        setErrorText(isEn ? "Phone stream disconnected" : "手机连接中断");
        const delayMs = Math.min(1500 * attempt, 5000);
        reconnectTimer = setTimeout(connect, delayMs);
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, [active, paused, reconnectTick, isEn]);

  useEffect(() => {
    if (textOpen) {
      requestAnimationFrame(() => textInputRef.current?.focus());
    }
  }, [textOpen]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const cs = window.getComputedStyle(el);
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      const width = Math.max(0, Math.floor(rect.width - padX));
      const height = Math.max(0, Math.floor(rect.height - padY));
      if (width > 0 && height > 0) {
        setStageSize((prev) =>
          prev && prev.width === width && prev.height === height ? prev : { width, height },
        );
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active, effectiveControlsOpen]);

  const fitFrameStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!frameNaturalSize || !stageSize) return undefined;
    const { width: nw, height: nh } = frameNaturalSize;
    const { width: sw, height: sh } = stageSize;
    if (nw <= 0 || nh <= 0 || sw <= 0 || sh <= 0) return undefined;
    const scale = Math.min(sw / nw, sh / nh);
    return {
      width: Math.max(1, Math.floor(nw * scale)),
      height: Math.max(1, Math.floor(nh * scale)),
    };
  }, [frameNaturalSize, stageSize]);

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  const toUnitCoords = (clientX: number, clientY: number) => {
    const img = imgRef.current;
    const el = img ?? frameRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    let paintedLeft = rect.left;
    let paintedTop = rect.top;
    let paintedWidth = rect.width;
    let paintedHeight = rect.height;
    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      const naturalAspect = img.naturalWidth / img.naturalHeight;
      const boxAspect = rect.width / rect.height;
      if (Math.abs(naturalAspect - boxAspect) > 0.01) {
        if (boxAspect > naturalAspect) {
          paintedWidth = rect.height * naturalAspect;
          paintedLeft = rect.left + (rect.width - paintedWidth) / 2;
        } else {
          paintedHeight = rect.width / naturalAspect;
          paintedTop = rect.top + (rect.height - paintedHeight) / 2;
        }
      }
    }
    const x = Math.max(0, Math.min(1, (clientX - paintedLeft) / paintedWidth));
    const y = Math.max(0, Math.min(1, (clientY - paintedTop) / paintedHeight));
    return { x, y };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !frameSrc) return;
    const unit = toUnitCoords(e.clientX, e.clientY);
    if (!unit) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointerDownRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startUnitX: unit.x,
      startUnitY: unit.y,
      startedAt: Date.now(),
    };
    setDragOverlay(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerDownRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    const dist = Math.hypot(e.clientX - start.startClientX, e.clientY - start.startClientY);
    if (dist < 10) return;
    const unit = toUnitCoords(e.clientX, e.clientY);
    if (!unit) return;
    setDragOverlay({
      startX: start.startUnitX,
      startY: start.startUnitY,
      currX: unit.x,
      currY: unit.y,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerDownRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    pointerDownRef.current = null;
    setDragOverlay(null);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
    const unit = toUnitCoords(e.clientX, e.clientY);
    if (!unit) return;
    const dist = Math.hypot(e.clientX - start.startClientX, e.clientY - start.startClientY);
    const elapsed = Date.now() - start.startedAt;

    if (dist < 12) {
      pushRipple({ x: unit.x, y: unit.y, source: "user" });
      if (elapsed >= 380) {
        void sendAction({ kind: "tap", x: unit.x, y: unit.y, holdMs: Math.min(elapsed, 2000) });
      } else {
        void sendAction({ kind: "tap", x: unit.x, y: unit.y });
      }
      return;
    }

    pushRipple({ x: start.startUnitX, y: start.startUnitY, endX: unit.x, endY: unit.y, source: "user" });
    if (elapsed >= 320) {
      void sendAction({
        kind: "drag",
        startX: start.startUnitX,
        startY: start.startUnitY,
        endX: unit.x,
        endY: unit.y,
        holdBeforeMoveMs: 60,
        moveDurationMs: Math.max(180, Math.min(elapsed, 1500)),
        holdAfterMoveMs: 50,
      });
    } else {
      void sendAction({
        kind: "swipe",
        startX: start.startUnitX,
        startY: start.startUnitY,
        endX: unit.x,
        endY: unit.y,
        durationMs: Math.max(80, Math.min(elapsed + 60, 400)),
      });
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!frameSrc) return;
    const now = Date.now();
    if (now - wheelTimerRef.current < 260) return;
    if (Math.abs(e.deltaY) < 8) return;
    wheelTimerRef.current = now;
    const unit = toUnitCoords(e.clientX, e.clientY) ?? { x: 0.5, y: 0.5 };
    const scrollingDown = e.deltaY > 0;
    const startY = scrollingDown ? 0.68 : 0.32;
    const endY = scrollingDown ? 0.30 : 0.70;
    void sendAction({
      kind: "swipe",
      startX: unit.x,
      startY,
      endX: unit.x,
      endY,
      durationMs: 220,
    });
  };

  const handleSendText = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = textDraft.trim();
    if (!val || sendingText) return;
    setSendingText(true);
    const ok = await sendAction({ kind: "text", text: val, mode: "auto" });
    setSendingText(false);
    if (ok) {
      setTextDraft("");
      setTextOpen(false);
      showToast(isEn ? "Sent text to phone" : "已发送到手机");
    }
  };

  const statusText = connState === "live"
    ? (fps > 0 ? `${isEn ? "Live" : "实时"} · ${fps} fps` : (isEn ? "Live" : "实时"))
    : connState === "paused"
      ? (isEn ? "Paused" : "已暂停")
      : connState === "error"
        ? (isEn ? "Reconnecting…" : "重连中…")
        : (isEn ? "Connecting…" : "连接中…");

  const statusTooltip = appLabel ? `${appLabel} · ${statusText}` : statusText;
  const compactFpsLabel = connState === "live"
    ? (fps > 0 ? `${fps}f` : "fps")
    : connState === "paused"
      ? "II"
      : connState === "error"
        ? "!"
        : "…";

  const toggleLabel = effectiveControlsOpen
    ? (isEn ? "Hide toolbar" : "收起工具条")
    : (isEn ? "Show toolbar" : "展开工具条");

  return (
    <div
      className={`phone-screen-panel${effectiveControlsOpen ? " is-controls-open" : ""}`}
      data-phone-screen-panel="true"
      data-phone-controls-open={effectiveControlsOpen ? "true" : "false"}
    >
      <div ref={stageRef} className="phone-screen-stage">
        {frameSrc ? (
          <div
            ref={frameRef}
            className={`phone-screen-frame${dragOverlay ? " is-dragging" : ""}`}
            style={fitFrameStyle}
            data-phone-screen-interactive="true"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={() => {
              pointerDownRef.current = null;
              setDragOverlay(null);
            }}
            onWheel={handleWheel}
            title={isEn ? "Click to tap, drag to slide/captcha, scroll to swipe" : "单击点按 · 拖动滑块/拖拽 · 滚轮上下滑"}
          >
            <img
              ref={imgRef}
              className="phone-screen-img"
              style={fitFrameStyle ? { width: "100%", height: "100%" } : undefined}
              src={frameSrc}
              alt={isEn ? "Phone display" : "手机投屏"}
              draggable={false}
              onLoad={(e) => {
                const { naturalWidth: nw, naturalHeight: nh } = e.currentTarget;
                if (nw > 0 && nh > 0) {
                  setFrameNaturalSize((prev) =>
                    prev && prev.width === nw && prev.height === nh ? prev : { width: nw, height: nh },
                  );
                }
              }}
            />
            {(dragOverlay || ripples.some((r) => r.endX !== undefined && r.endY !== undefined)) && (
              <svg className="phone-screen-overlay-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                {dragOverlay && (
                  <>
                    <line
                      x1={dragOverlay.startX * 100}
                      y1={dragOverlay.startY * 100}
                      x2={dragOverlay.currX * 100}
                      y2={dragOverlay.currY * 100}
                      stroke="var(--accent)"
                      strokeWidth="0.9"
                      strokeDasharray="2 1.5"
                    />
                    <circle cx={dragOverlay.currX * 100} cy={dragOverlay.currY * 100} r="1.8" fill="var(--accent)" />
                  </>
                )}
                {ripples.filter((r) => r.endX !== undefined && r.endY !== undefined).map((r) => (
                  <line
                    key={r.id}
                    x1={r.x * 100}
                    y1={r.y * 100}
                    x2={r.endX! * 100}
                    y2={r.endY! * 100}
                    stroke={r.source === "ai" ? "#10b981" : "var(--accent)"}
                    strokeWidth="0.8"
                    strokeOpacity="0.8"
                  />
                ))}
              </svg>
            )}
            {ripples.map((r) => (
              <span
                key={r.id}
                className={`phone-screen-ripple${r.source === "ai" ? " is-ai" : ""}`}
                style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%` }}
                aria-hidden="true"
              />
            ))}
          </div>
        ) : (
          <div className="phone-screen-empty">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity: 0.6 }}>
              <rect x="6" y="2" width="12" height="20" rx="2.5" />
              <line x1="12" y1="18" x2="12.01" y2="18" />
            </svg>
            <div>
              {errorText || (isEn ? "Connecting to phone…" : "正在连接手机…")}
            </div>
            <button
              type="button"
              className="phone-screen-retry-btn"
              onClick={() => {
                setPaused(false);
                setReconnectTick((n) => n + 1);
              }}
            >
              {isEn ? "Retry" : "重试连接"}
            </button>
          </div>
        )}

        {effectiveControlsOpen && textOpen && (
          <form
            className="phone-screen-text-overlay"
            data-phone-text-overlay="true"
            onSubmit={(e) => { void handleSendText(e); }}
          >
            <input
              ref={textInputRef}
              type="text"
              className="phone-screen-text-input"
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setTextOpen(false);
                }
              }}
              placeholder={isEn ? "Type text to send to phone…" : "输入文字发送到手机，回车确认…"}
            />
            <button
              type="submit"
              className="phone-screen-send-btn"
              disabled={!textDraft.trim() || sendingText}
            >
              {isEn ? "Send" : "发送"}
            </button>
          </form>
        )}

        {actionToast && (
          <div role="status" className={`phone-screen-toast${effectiveControlsOpen && textOpen ? " is-raised" : ""}`}>
            {actionToast}
          </div>
        )}
      </div>

      {!effectiveControlsOpen && !hideInlineToggle && (
        <aside
          className="phone-screen-rail is-collapsed"
          data-phone-controls-state="collapsed"
          aria-label={isEn ? "Phone toolbar toggle" : "手机工具条开关"}
        >
          <span
            className={`phone-screen-dot is-${connState}`}
            role="status"
            aria-label={statusTooltip}
            title={statusTooltip}
          />
          <button
            type="button"
            className="phone-screen-rail-btn"
            data-phone-controls-toggle="true"
            aria-expanded={false}
            aria-label={toggleLabel}
            title={toggleLabel}
            onClick={toggleControls}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="4" y1="7" x2="20" y2="7" />
              <circle cx="9" cy="7" r="2" fill="currentColor" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <circle cx="15" cy="12" r="2" fill="currentColor" />
              <line x1="4" y1="17" x2="20" y2="17" />
              <circle cx="10" cy="17" r="2" fill="currentColor" />
            </svg>
          </button>
        </aside>
      )}

      {effectiveControlsOpen && (
        <aside
          className="phone-screen-rail"
          data-phone-controls-state="expanded"
          aria-label={isEn ? "Phone controls" : "手机工具条"}
        >
          <button
            type="button"
            className="phone-screen-rail-btn is-active"
            data-phone-controls-toggle="true"
            aria-expanded={true}
            aria-label={toggleLabel}
            title={toggleLabel}
            onClick={toggleControls}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>

          <div
            className="phone-screen-rail-status"
            role="status"
            aria-label={statusTooltip}
            title={statusTooltip}
          >
            <span className={`phone-screen-dot is-${connState}`} aria-hidden="true" />
            <span className="phone-screen-rail-fps" aria-hidden="true">{compactFpsLabel}</span>
          </div>

          <button
            type="button"
            className={`phone-screen-rail-btn${paused ? " is-active" : ""}`}
            aria-label={paused ? (isEn ? "Resume live stream" : "恢复画面") : (isEn ? "Pause live stream" : "暂停画面")}
            title={paused ? (isEn ? "Resume live stream" : "恢复画面") : (isEn ? "Pause live stream" : "暂停画面")}
            onClick={() => setPaused((p) => !p)}
          >
            {paused ? (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <polygon points="6 4 20 12 6 20 6 4" />
              </svg>
            ) : (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
            )}
          </button>

          <button
            type="button"
            className="phone-screen-rail-btn"
            aria-label={isEn ? "Reconnect stream" : "刷新重连"}
            title={isEn ? "Reconnect stream" : "刷新重连"}
            onClick={() => {
              setPaused(false);
              setReconnectTick((n) => n + 1);
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <polyline points="21 3 21 9 15 9" />
            </svg>
          </button>

          <span className="phone-screen-rail-divider" aria-hidden="true" />

          <button
            type="button"
            className="phone-screen-rail-btn"
            aria-label={isEn ? "Back" : "返回"}
            title={isEn ? "Back" : "返回"}
            onClick={() => { void sendAction({ kind: "key", key: "back" }); }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>

          <button
            type="button"
            className="phone-screen-rail-btn"
            aria-label={isEn ? "Home" : "桌面"}
            title={isEn ? "Home" : "桌面"}
            onClick={() => { void sendAction({ kind: "key", key: "home" }); }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="7" />
            </svg>
          </button>

          <button
            type="button"
            className="phone-screen-rail-btn"
            aria-label={isEn ? "Recents" : "多任务"}
            title={isEn ? "Recents" : "多任务"}
            onClick={() => { void sendAction({ kind: "key", key: "recents" }); }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="4" y="4" width="16" height="16" rx="2" />
            </svg>
          </button>

          <button
            type="button"
            className={`phone-screen-rail-btn${textOpen ? " is-active" : ""}`}
            aria-label={isEn ? "Send text" : "发送文字"}
            title={isEn ? "Send text" : "发送文字"}
            onClick={() => setTextOpen((v) => !v)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="2" y="5" width="20" height="14" rx="2" />
              <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8" />
            </svg>
          </button>

          <button
            type="button"
            className="phone-screen-rail-btn"
            aria-label={isEn ? "Dismiss floating window" : "清理悬浮小窗"}
            title={isEn ? "Dismiss floating window" : "清理悬浮小窗"}
            onClick={() => {
              void sendAction({ kind: "dismiss_floating" }).then((ok) => {
                if (ok) showToast(isEn ? "Floating window dismissed" : "已清理悬浮小窗");
              });
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <path d="m15 9-6 6M9 9l6 6" />
            </svg>
          </button>
        </aside>
      )}
    </div>
  );
}
