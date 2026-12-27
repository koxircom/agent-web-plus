"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useLiquidGlassMenu } from "@/hooks/useLiquidGlassMenu";
import type { EngineModeOption } from "@/hooks/use-agent-session/session-types-and-utils";

export const DEFAULT_ACP_MODE_OPTIONS: readonly EngineModeOption[] = [
  { id: "default", name: "Default", description: "默认交互模式，编辑与命令按策略执行" },
  { id: "accept-edits", name: "Accept edits", description: "自动接受文件修改，命令仍按策略确认" },
  { id: "plan", name: "Plan", description: "只读计划模式，先产出方案不直接改文件" },
];

export const DEFAULT_CODEX_MODE_OPTIONS: readonly EngineModeOption[] = [
  { id: "default", name: "Default", description: "默认执行模式，可直接读写文件与运行命令" },
  { id: "plan", name: "Plan", description: "计划协作模式，先产出实施计划再执行修改" },
];

function formatModeLabel(mode: EngineModeOption, locale: string): string {
  const isEn = locale === "en";
  if (mode.id === "default") return isEn ? "Default" : "默认";
  if (mode.id === "accept-edits") return isEn ? "Auto-Edit" : "自动编辑";
  if (mode.id === "plan") return isEn ? "Plan" : "计划";
  return mode.name || mode.id;
}

function formatModeDescription(mode: EngineModeOption, locale: string): string {
  if (mode.description) return mode.description;
  const isEn = locale === "en";
  if (mode.id === "default") return isEn ? "Standard execution mode" : "默认执行模式";
  if (mode.id === "accept-edits") return isEn ? "Auto-approve file edits" : "自动接受文件修改";
  if (mode.id === "plan") return isEn ? "Plan before making changes" : "先产出方案再修改";
  return "";
}

interface Props {
  modes: readonly EngineModeOption[];
  value: string;
  locale?: string;
  disabled?: boolean;
  native?: boolean;
  onChange: (modeId: string) => void;
  onAfterSelect?: () => void;
}

/** Shared minimalist mode switcher for ACP & Native Codex, mirroring ThinkingSelector geometry. */
export function EngineModeSelector({
  modes,
  value,
  locale = "zh-CN",
  disabled = false,
  native = true,
  onChange,
  onAfterSelect,
}: Props) {
  const isMobile = useIsMobile();
  const keyboardOpen = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; bottom: number; right: number } | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0, left: 0, top: 0 });
  useLiquidGlassMenu({ open: open && Boolean(anchor), panelRef: panel, syncKey: value });

  const updateAnchor = () => {
    const rect = trigger.current?.getBoundingClientRect();
    if (rect) setAnchor({ top: rect.top, bottom: rect.bottom, right: rect.right });
    const v = window.visualViewport;
    setViewport({
      width: v?.width ?? window.innerWidth,
      height: v?.height ?? window.innerHeight,
      left: v?.offsetLeft ?? 0,
      top: v?.offsetTop ?? 0,
    });
  };

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus && (!isMobile || keyboardOpen.current)) trigger.current?.focus();
  };

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && !target.isConnected) return;
      if (!trigger.current?.contains(target) && !panel.current?.contains(target)) setOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    const reposition = () => updateAnchor();
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    window.visualViewport?.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("scroll", reposition);
    const selected = panel.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    if (!isMobile || keyboardOpen.current) {
      (selected ?? panel.current?.querySelector<HTMLButtonElement>("button"))?.focus();
    }
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      window.visualViewport?.removeEventListener("resize", reposition);
      window.visualViewport?.removeEventListener("scroll", reposition);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!modes || modes.length === 0) return null;
  const currentMode = modes.find((m) => m.id === value) ?? modes[0]!;
  const isNonDefault = currentMode.id !== "default";
  const displayLabel = formatModeLabel(currentMode, locale);
  const ariaLabel = locale === "en" ? "Switch execution mode" : "切换执行模式";
  const titleText = locale === "en"
    ? `Execution mode: ${displayLabel}`
    : `当前模式：${displayLabel}（点击切换）`;

  const width = Math.min(272, Math.max(0, viewport.width - 16));
  const above = anchor ? anchor.top - viewport.top - 8 : 0;
  const below = anchor ? viewport.top + viewport.height - anchor.bottom - 8 : 0;
  const useAbove = above >= Math.min(modes.length * 36 + 12, 240) || above >= below;
  const maxHeight = Math.max(0, Math.min(320, useAbove ? above : below));

  return (
    <div
      className="thinking-selector engine-mode-selector"
      data-engine-mode-selector="true"
      data-pi-thinking-control={native ? "true" : undefined}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={ariaLabel}
        title={titleText}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-engine-mode={currentMode.id}
        data-mode-active={isNonDefault ? "true" : undefined}
        disabled={disabled}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 4,
          height: 32,
          padding: "0 8px",
          border: "none",
          borderRadius: 9,
          background: isNonDefault ? "color-mix(in srgb, var(--accent) 12%, transparent)" : "transparent",
          color: isNonDefault ? "var(--accent)" : "var(--text-muted)",
          fontSize: 12,
          fontWeight: isNonDefault ? 550 : 400,
          cursor: disabled ? "not-allowed" : "pointer",
          opacity: disabled ? 0.5 : 1,
        }}
        onPointerDown={(event) => {
          keyboardOpen.current = false;
          const active = document.activeElement;
          if (isMobile && active?.matches("textarea, input, [contenteditable]")) event.preventDefault();
        }}
        onClick={() => {
          updateAnchor();
          setOpen((current) => !current);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            keyboardOpen.current = true;
            updateAnchor();
            setOpen(true);
            panel.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
          }
        }}
      >
        <span style={{ whiteSpace: "nowrap" }}>{displayLabel}</span>
      </button>
      {open && anchor && typeof document !== "undefined" && createPortal(
        <div
          ref={panel}
          role="listbox"
          aria-label={ariaLabel}
          data-engine-mode-menu="true"
          className="thinking-selector-menu pi-native-menu-motion"
          style={{
            position: "fixed",
            zIndex: 1200,
            boxSizing: "border-box",
            width,
            maxHeight,
            left: Math.max(viewport.left + 8, Math.min(anchor.right - width, viewport.left + viewport.width - width - 8)),
            ...(useAbove ? { bottom: window.innerHeight - anchor.top + 6 } : { top: anchor.bottom + 6 }),
          }}
          onKeyDown={(event) => {
            if (event.key === "Tab") {
              close();
              return;
            }
            const buttons = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === "ArrowDown"
              ? (index + 1) % buttons.length
              : event.key === "ArrowUp"
                ? (index - 1 + buttons.length) % buttons.length
                : event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? buttons.length - 1
                    : -1;
            if (next >= 0) {
              event.preventDefault();
              buttons[next]?.focus();
            }
          }}
        >
          {modes.map((mode) => {
            const active = mode.id === currentMode.id;
            const desc = formatModeDescription(mode, locale);
            return (
              <button
                key={mode.id}
                type="button"
                role="option"
                aria-selected={active}
                data-engine-mode-option={mode.id}
                className="thinking-selector-option"
                onPointerDown={(event) => {
                  if (isMobile && !keyboardOpen.current) event.preventDefault();
                }}
                onClick={() => {
                  close(true);
                  if (!active) onChange(mode.id);
                  onAfterSelect?.();
                }}
              >
                <span style={{ whiteSpace: "nowrap" }}>{formatModeLabel(mode, locale)}</span>
                {desc && <span className="thinking-selector-description" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{desc}</span>}
                <span style={{ width: 12, flexShrink: 0, marginLeft: desc ? undefined : "auto", color: "var(--text)", textAlign: "center" }} aria-hidden="true">
                  {active ? "✓" : ""}
                </span>
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
}
