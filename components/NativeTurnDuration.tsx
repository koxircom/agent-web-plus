"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useEnhancementPreference } from "@/hooks/useEnhancementPreference";
import type { NativeTurnDuration as NativeTurnDurationMetric } from "@/lib/native-turn-duration";
import { StopwatchIcon } from "./StopwatchIcon";

const TRIGGER_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 4,
  height: 24,
  minHeight: 24,
  padding: "0 8px",
  border: 0,
  borderRadius: 999,
  background: "transparent",
  color: "var(--text-dim, #a1a1aa)",
  font: '500 11px/1.2 var(--font-mono), "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif',
  fontVariantNumeric: "tabular-nums",
  whiteSpace: "nowrap",
  cursor: "pointer",
  userSelect: "none",
  touchAction: "manipulation",
};

const POPOVER_STYLE: CSSProperties = {
  position: "fixed",
  zIndex: 100002,
  boxSizing: "border-box",
  width: "min(352px, calc(100vw - 24px))",
  minWidth: "min(260px, calc(100vw - 24px))",
  maxWidth: "min(400px, calc(100vw - 24px))",
  maxHeight: "min(440px, calc(100vh - 24px))",
  overflowY: "auto",
  padding: "14px 16px",
  border: "1px solid var(--ow-border-strong, var(--border, rgba(255, 255, 255, 0.16)))",
  borderRadius: 16,
  background: "var(--ow-card-bg, var(--bg-panel, rgba(24, 24, 27, 0.96)))",
  color: "var(--text, #f4f4f5)",
  boxShadow: "0 16px 40px rgba(0, 0, 0, 0.34), 0 2px 10px rgba(0, 0, 0, 0.16)",
  backdropFilter: "blur(18px)",
  fontSize: 12,
  lineHeight: 1.45,
  userSelect: "text",
  pointerEvents: "auto",
};

const HEADING_STYLE: CSSProperties = {
  margin: "0 0 8px",
  color: "var(--text, #fafafa)",
  fontSize: 13,
  fontWeight: 600,
};

const GRID_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr) auto",
  gap: "4px 12px",
  margin: 0,
};

const LABEL_STYLE: CSSProperties = { color: "var(--text-dim, #a1a1aa)" };
const VALUE_STYLE: CSSProperties = {
  margin: 0,
  color: "var(--text, #e4e4e7)",
  fontVariantNumeric: "tabular-nums",
  textAlign: "right",
};

const SECTION_STYLE: CSSProperties = {
  margin: "10px 0 6px",
  paddingTop: 8,
  borderTop: "1px solid color-mix(in srgb, var(--border, #71717a) 35%, transparent)",
  color: "var(--text-muted, #d4d4d8)",
  fontSize: 11.5,
  fontWeight: 600,
};

function formatDuration(seconds: number | null | undefined, approximate: boolean): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return "不可用";
  }

  let formatted: string;
  if (seconds < 60) {
    formatted = `${seconds.toFixed(1)}秒`;
  } else {
    const totalSeconds = Math.round(seconds);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const remainder = totalSeconds % 60;
    if (hours > 0) {
      formatted = remainder > 0
        ? `${hours}小时${minutes}分${remainder}秒`
        : `${hours}小时${minutes}分`;
    } else {
      formatted = `${minutes}分${remainder}秒`;
    }
  }

  return approximate ? `约${formatted}` : formatted;
}

function formatTimestamp(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "不可用";
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "不可用";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function formatCount(count: number): string {
  return Number.isFinite(count) && count >= 0 ? `${count}次` : "不可用";
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt style={LABEL_STYLE}>{label}</dt>
      <dd style={VALUE_STYLE}>{value}</dd>
    </>
  );
}

export function NativeTurnDuration({ metric }: { metric: NativeTurnDurationMetric }) {
  const enabled = useEnhancementPreference("turn-duration");
  const [open, setOpen] = useState(false);
  const [coarsePointer, setCoarsePointer] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const reactId = useId();
  const popoverId = `native-turn-duration-${reactId}`;
  const totalText = formatDuration(metric.totalSec, metric.approximate);

  useLayoutEffect(() => {
    const isCoarse = Boolean(window.matchMedia?.("(pointer: coarse)").matches)
      || (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0);
    setCoarsePointer(isCoarse);
  }, []);

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    if (!enabled) setOpen(false);
  }, [enabled]);

  useEffect(() => {
    if (!open || !enabled) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      close(true);
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [close, enabled, open]);

  useLayoutEffect(() => {
    if (!open || !enabled) return;

    const popover = popoverRef.current;
    const trigger = triggerRef.current;
    if (!popover || !trigger) return;

    const position = () => {
      if (!popover.isConnected || !trigger.isConnected) return;
      const anchor = trigger.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      const viewportHeight = window.innerHeight;
      const gutter = 12;
      const gap = 8;
      const aboveSpace = Math.max(0, anchor.top - gutter - gap);
      const belowSpace = Math.max(0, viewportHeight - anchor.bottom - gutter - gap);
      const initialHeight = popover.getBoundingClientRect().height;
      const placeAbove = aboveSpace >= initialHeight || (belowSpace < initialHeight && aboveSpace >= belowSpace);
      const availableHeight = Math.max(80, Math.min(420, placeAbove ? aboveSpace : belowSpace));
      popover.style.maxHeight = `${availableHeight}px`;

      const size = popover.getBoundingClientRect();
      const left = Math.max(gutter, Math.min(
        anchor.left + anchor.width / 2 - size.width / 2,
        viewportWidth - size.width - gutter,
      ));
      const top = placeAbove
        ? Math.max(gutter, anchor.top - size.height - gap)
        : Math.min(viewportHeight - size.height - gutter, anchor.bottom + gap);

      if (anchor.bottom < 0 || anchor.top > viewportHeight) {
        popover.style.visibility = "hidden";
        return;
      }
      popover.style.left = `${left}px`;
      popover.style.top = `${top}px`;
      popover.style.visibility = "visible";
      popover.dataset.placement = placeAbove ? "above" : "below";
    };

    position();
    window.addEventListener("scroll", position, { capture: true, passive: true });
    window.addEventListener("resize", position, { passive: true });
    window.visualViewport?.addEventListener("resize", position, { passive: true });
    window.visualViewport?.addEventListener("scroll", position, { passive: true });
    return () => {
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
    };
  }, [enabled, metric, open]);

  if (!enabled) return null;

  const toolEntries = Object.entries(metric.toolCounts)
    .filter(([, count]) => Number.isFinite(count) && count > 0)
    .sort(([left], [right]) => left.localeCompare(right, "zh-CN"));
  const description = metric.approximate
    ? `任务耗时约${totalText.slice(1)}，查看明细`
    : `任务耗时${totalText}，查看明细`;

  return (
    <span style={{ display: "inline-flex", alignItems: "center", flexShrink: 0 }} data-pi-native-turn-duration-host="true">
      <button
        ref={triggerRef}
        type="button"
        data-pi-native-turn-duration="true"
        data-total-sec={String(metric.totalSec)}
        aria-label={description}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-describedby={open ? popoverId : undefined}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
        style={coarsePointer ? { ...TRIGGER_STYLE, minHeight: 32, height: "auto" } : TRIGGER_STYLE}
      >
        <StopwatchIcon size={14} />
        <span>{metric.approximate ? "约" : ""}{totalText.replace(/^约/, "")}</span>
      </button>
      {open && typeof document !== "undefined" && createPortal(
        <div
          ref={popoverRef}
          id={popoverId}
          role="tooltip"
          aria-label="任务耗时明细"
          data-pi-native-turn-duration-details="true"
          style={{ ...POPOVER_STYLE, left: -10000, top: -10000, visibility: "hidden" }}
        >
          <h2 style={HEADING_STYLE}>任务耗时明细</h2>
          {metric.approximate && <p style={{ margin: "0 0 7px", color: "var(--ow-safety-full-fg, #d97706)" }}>以下时间为估算值。</p>}
          <dl style={GRID_STYLE}>
            <DetailRow label="总耗时" value={totalText} />
            <DetailRow label="活动时长" value={formatDuration(metric.activeSec, metric.approximate)} />
            <DetailRow label="等待开始" value={formatDuration(metric.queueSec, metric.approximate)} />
            <DetailRow label="暂停 / 中断" value={formatDuration(metric.pausedSec, metric.approximate)} />
            <DetailRow label="工具耗时" value={formatDuration(metric.toolSec, metric.approximate)} />
            <DetailRow label="思考耗时" value={formatDuration(metric.thinkingSec, metric.approximate)} />
            <DetailRow label="引导次数" value={formatCount(metric.steerCount)} />
            <DetailRow label="中断次数" value={formatCount(metric.interruptCount)} />
            <DetailRow label="下达时间" value={formatTimestamp(metric.uTime)} />
            <DetailRow label="完成时间" value={formatTimestamp(metric.aTime)} />
          </dl>
          <h3 style={SECTION_STYLE}>工具调用次数</h3>
          {toolEntries.length > 0 ? (
            <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text-muted, #d4d4d8)" }}>
              {toolEntries.map(([name, count]) => <li key={name}>{name} × {count}</li>)}
            </ul>
          ) : (
            <p style={{ margin: 0, color: "var(--text-dim, #a1a1aa)" }}>无工具调用记录</p>
          )}
        </div>,
        document.body,
      )}
    </span>
  );
}
