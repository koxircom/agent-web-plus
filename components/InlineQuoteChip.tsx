"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface InlineQuoteChipProps {
  quote: string;
  comment?: string;
  variant?: "composer" | "bubble";
  maxChars?: number;
  className?: string;
  ariaLabel?: string;
  testId?: string;
  /** Optional index for data attributes. */
  index?: number;
  /** Optional custom click handler before/after toggling preview. */
  onActivate?: () => void;
}

/**
 * Truncate quote text cleanly to a single line ending with "..." when longer than maxChars.
 */
export function formatInlineQuotePreview(raw: string, maxChars = 28): string {
  const normalized = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return "";
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}...`;
}

/**
 * Crisp solid opening double-quote mark matching the Antigravity inline quote chip design.
 */
export function InlineQuoteIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className ? `awp-inline-quote-icon ${className}` : "awp-inline-quote-icon"}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M9.55 6.4c.3-.55-.08-1.25-.71-1.3-.32-.02-.63.12-.82.38C5.42 8.98 2.6 11.78 2.6 15.15c0 2.13 1.72 3.85 3.85 3.85s3.85-1.72 3.85-3.85c0-1.99-1.51-3.63-3.45-3.83.62-1.7 1.72-3.22 2.7-4.92Z" />
      <path d="M20.55 6.4c.3-.55-.08-1.25-.71-1.3-.32-.02-.63.12-.82.38C16.42 8.98 13.6 11.78 13.6 15.15c0 2.13 1.72 3.85 3.85 3.85s3.85-1.72 3.85-3.85c0-1.99-1.51-3.63-3.45-3.83.62-1.7 1.72-3.22 2.7-4.92Z" />
    </svg>
  );
}

interface PopoverCoords {
  left: number;
  top: number;
  width: number;
  placement: "above" | "below";
}

function computePopoverCoords(anchor: HTMLElement | null, measuredHeight: number): PopoverCoords {
  const winW = (typeof window !== "undefined" && window.innerWidth) || 1024;
  const winH = (typeof window !== "undefined" && window.innerHeight) || 768;
  const width = Math.min(380, Math.max(220, winW - 24));
  if (!anchor) {
    return { left: Math.round((winW - width) / 2), top: 80, width, placement: "above" };
  }
  const rect = anchor.getBoundingClientRect();
  const estHeight = measuredHeight > 0 ? measuredHeight : 96;
  const gap = 8;
  const left = Math.max(12, Math.min(winW - width - 12, Math.round(rect.left)));
  const aboveTop = rect.top - estHeight - gap;
  if (aboveTop >= 12) {
    return { left, top: Math.round(aboveTop), width, placement: "above" };
  }
  const belowTop = Math.min(winH - estHeight - 12, Math.round(rect.bottom + gap));
  return { left, top: Math.max(12, belowTop), width, placement: "below" };
}

export function InlineQuoteChip({
  quote,
  comment,
  variant = "composer",
  maxChars = 26,
  className,
  ariaLabel,
  testId,
  index,
  onActivate,
}: InlineQuoteChipProps) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const chipRef = useRef<HTMLSpanElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const open = hovered || pinned;
  const preview = formatInlineQuotePreview(quote, maxChars);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setHovered(false);
    }, 120);
  }, [cancelClose]);

  useEffect(() => {
    return () => {
      cancelClose();
    };
  }, [cancelClose]);

  useLayoutEffect(() => {
    if (!open) return;
    const height = popoverRef.current?.getBoundingClientRect().height ?? 0;
    setCoords(computePopoverCoords(chipRef.current, height));
  }, [open, quote, comment]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPinned(false);
        setHovered(false);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (chipRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setPinned(false);
      setHovered(false);
    };
    const onScrollOrResize = () => {
      const height = popoverRef.current?.getBoundingClientRect().height ?? 0;
      setCoords(computePopoverCoords(chipRef.current, height));
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open]);

  const cls = [
    "awp-inline-quote-chip",
    variant === "bubble" ? "awp-inline-quote-chip--bubble" : "awp-inline-quote-chip--composer",
    open ? "is-open" : "",
    className || "",
  ].filter(Boolean).join(" ");

  return (
    <>
      <span
        ref={chipRef}
        role="button"
        tabIndex={0}
        className={cls}
        data-awp-inline-quote-chip="true"
        data-awp-quote-variant={variant}
        data-awp-quote-index={typeof index === "number" ? String(index) : undefined}
        data-testid={testId}
        aria-label={ariaLabel || `查看引用原文：${preview}`}
        aria-expanded={open ? "true" : "false"}
        contentEditable={false}
        onMouseEnter={() => {
          cancelClose();
          setHovered(true);
        }}
        onMouseLeave={scheduleClose}
        onClick={(event) => {
          event.stopPropagation();
          onActivate?.();
          setPinned((prev) => !prev);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            setPinned((prev) => !prev);
          }
        }}
      >
        <InlineQuoteIcon />
        <span className="awp-inline-quote-text">{preview}</span>
      </span>

      {typeof document !== "undefined" && open && coords && createPortal(
        <div
          ref={popoverRef}
          className="awp-inline-quote-popover"
          data-awp-inline-quote-popover="true"
          data-placement={coords.placement}
          role="tooltip"
          style={{
            position: "fixed",
            left: `${coords.left}px`,
            top: `${coords.top}px`,
            width: `${coords.width}px`,
            zIndex: 9999,
          }}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        >
          <div className="awp-inline-quote-popover-head">
            <InlineQuoteIcon />
            <span>引用原文</span>
          </div>
          <div className="awp-inline-quote-popover-body">{quote}</div>
          {comment && comment.trim() ? (
            <div className="awp-inline-quote-popover-comment">{comment}</div>
          ) : null}
        </div>,
        document.body,
      )}
    </>
  );
}
