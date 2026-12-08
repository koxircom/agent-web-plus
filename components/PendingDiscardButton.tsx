"use client";

import { useEffect, useId, useRef, useState } from "react";

const RESET_EVENT = "pi-pending-discard-reset";

/**
 * Minimalist in-place two-click confirmation button for dismissing stuck local
 * pending submission records without modal dialogs.
 */
export function PendingDiscardButton({
  variant = "text",
  idleLabel = "移除",
  confirmLabel = "确认移除",
  ariaLabel,
  confirmAriaLabel,
  title,
  disabled = false,
  className = "",
  onConfirm,
}: {
  variant?: "icon" | "text";
  idleLabel?: string;
  confirmLabel?: string;
  ariaLabel: string;
  confirmAriaLabel?: string;
  title?: string;
  disabled?: boolean;
  className?: string;
  onConfirm: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const instanceId = useId();

  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(false), 4500);
    const onPointerDown = (event: PointerEvent) => {
      if (!buttonRef.current?.contains(event.target as Node)) {
        setConfirming(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      setConfirming(false);
    };
    const onPeerConfirming = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string }>).detail;
      if (detail?.id !== instanceId) setConfirming(false);
    };
    window.dispatchEvent(new CustomEvent(RESET_EVENT, { detail: { id: instanceId } }));
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener(RESET_EVENT, onPeerConfirming);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener(RESET_EVENT, onPeerConfirming);
    };
  }, [confirming, instanceId]);

  const effectiveAriaLabel = confirming ? (confirmAriaLabel ?? confirmLabel) : ariaLabel;
  const classes = [
    "pi-pending-discard-btn",
    variant === "icon" ? "is-icon" : "is-text",
    confirming ? "is-confirming" : "",
    className,
  ].filter(Boolean).join(" ");

  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={disabled}
      className={classes}
      data-pi-pending-discard-btn="true"
      data-confirming={confirming ? "true" : undefined}
      aria-label={effectiveAriaLabel}
      title={confirming ? confirmLabel : (title ?? ariaLabel)}
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      onMouseDown={(event) => {
        event.stopPropagation();
      }}
      onDoubleClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.stopPropagation();
        }
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (disabled) return;
        if (!confirming) {
          setConfirming(true);
          return;
        }
        setConfirming(false);
        onConfirm();
      }}
    >
      {confirming ? confirmLabel : variant === "icon" ? (
        <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
        </svg>
      ) : idleLabel}
    </button>
  );
}
