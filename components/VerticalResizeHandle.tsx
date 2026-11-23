"use client";
import type { ButtonHTMLAttributes } from "react";

/** Shared composer/dialog grab bar. Consumers own sizing and non-answer actions. */
export function VerticalResizeHandle({ className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...props} className={`chat-composer-resizer ${className}`}><span className="chat-composer-resizer-line" /></button>;
}
