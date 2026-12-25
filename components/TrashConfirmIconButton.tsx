"use client";

import React from "react";

export function TrashDeleteIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <line x1="10" y1="11" x2="10" y2="17" />
      <line x1="14" y1="11" x2="14" y2="17" />
    </svg>
  );
}

export interface TrashConfirmIconButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  confirmId?: string;
  confirming?: boolean;
  busy?: boolean;
  idleLabel: string;
  confirmLabel: string;
  busyLabel?: string;
  iconSize?: number;
  includeTitle?: boolean;
}

export function TrashConfirmIconButton({
  confirmId,
  confirming = false,
  busy = false,
  idleLabel,
  confirmLabel,
  busyLabel,
  iconSize = 15,
  includeTitle = true,
  className,
  disabled,
  ...rest
}: TrashConfirmIconButtonProps) {
  const activeConfirm = confirming || busy;
  let label = idleLabel;
  if (busy) {
    label = busyLabel || confirmLabel;
  } else if (confirming) {
    label = confirmLabel;
  }

  const classSet = new Set<string>(["pi-icon-delete-btn"]);
  if (activeConfirm) classSet.add("is-confirming");
  if (className) {
    for (const token of className.trim().split(" ")) {
      if (token) classSet.add(token);
    }
  }
  const restConfirmId = (rest as Record<string, unknown>)["data-inline-confirm-id"];
  const resolvedConfirmId = confirmId ?? (typeof restConfirmId === "string" ? restConfirmId : undefined);

  return (
    <button
      type="button"
      {...rest}
      data-inline-confirm-id={resolvedConfirmId}
      aria-label={label}
      title={includeTitle ? label : undefined}
      disabled={Boolean(disabled || busy)}
      className={[...classSet].join(" ")}
    >
      <TrashDeleteIcon size={iconSize} />
    </button>
  );
}
