// Adapted from T3 Code v0.1.7 (322f6544dfad0a3c8a0c8cbecf2c7f7874b14268).
// Copyright (c) 2026 T3 Tools Inc. MIT license: THIRD_PARTY_NOTICES.md.
// Adapter: native class joining; no T3 class-merging dependency or settings state.
import type { ComponentProps } from "react";

export function SettingsGroup({
  variant = "grouped",
  divided = true,
  className,
  ...props
}: ComponentProps<"div"> & {
  variant?: "grouped" | "plain";
  divided?: boolean;
}) {
  return (
    <div
      data-slot="settings-group"
      {...props}
      className={[
        "relative overflow-visible text-foreground",
        variant === "grouped"
          ? "rounded-xl border border-border/60 bg-card/40 shadow-xs/5"
          : "space-y-1",
        variant === "grouped" &&
          divided &&
          "[&>*+*]:border-t [&>*+*]:border-border/50 [&>[data-slot=settings-row]]:rounded-none",
        className,
      ].filter(Boolean).join(" ")}
    />
  );
}
