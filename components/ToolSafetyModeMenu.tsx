"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import {
  TOOL_SAFETY_LABELS,
  TOOL_SAFETY_MENU_ORDER,
  TOP_BAR_ICON_BUTTON_SIZE,
  type ToolSafetyMode,
} from "./app-shell/app-shell-helpers";

const SAFETY_MODE_LABELS_EN: Record<ToolSafetyMode, string> = {
  read_only: "Read-only",
  confirm_destructive: "Ask destructive",
  auto: "Full access",
};

const SAFETY_MODE_DESCRIPTIONS: Record<ToolSafetyMode, string> = {
  read_only: "仅允许查看与查询，自动拦截所有文件写入和修改",
  confirm_destructive: "仅对检测到的高危或破坏性操作请求批准",
  auto: "可直接读写工作区文件并执行命令，无需确认",
};

const SAFETY_MODE_DESCRIPTIONS_EN: Record<ToolSafetyMode, string> = {
  read_only: "Allow read & search only; block all file writes and mutations",
  confirm_destructive: "Prompt for approval only on high-risk or destructive actions",
  auto: "Read, write, and run commands directly without confirmation",
};

export function ToolSafetyModeIcon({ mode, size = 15 }: { mode: ToolSafetyMode; size?: number }) {
  if (mode === "read_only") {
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
        <path d="M18 11V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2" />
        <path d="M14 10V4a2 2 0 0 0-2-2 2 2 0 0 0-2 2v2" />
        <path d="M10 10.5V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2v8" />
        <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
      </svg>
    );
  }
  if (mode === "confirm_destructive") {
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
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
        <polyline points="8.5 10.5 10.75 12.75 8.5 15" />
        <line x1="12.5" y1="15" x2="15.5" y2="15" />
      </svg>
    );
  }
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
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
      <line x1="12" y1="8" x2="12" y2="12.5" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </svg>
  );
}

interface ToolSafetyModeMenuProps {
  mode: ToolSafetyMode;
  updating?: boolean;
  mobile?: boolean;
  canManage?: boolean;
  renderMode?: "standalone" | "trigger" | "panel";
  open?: boolean;
  onOpenChange?: (open: boolean, anchorEl?: HTMLElement | null) => void;
  onClose?: () => void;
  topBarBottom?: number | null;
  onOpen?: () => void;
  onSelect: (mode: ToolSafetyMode) => void;
}

const MENU_WIDTH = 312;

export function ToolSafetyModeMenu({
  mode,
  updating = false,
  mobile = false,
  canManage = true,
  renderMode = "standalone",
  open: openProp,
  onOpenChange,
  onClose,
  topBarBottom = null,
  onOpen,
  onSelect,
}: ToolSafetyModeMenuProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const modeLabels = isEn ? SAFETY_MODE_LABELS_EN : TOOL_SAFETY_LABELS;
  const modeDescriptions = isEn ? SAFETY_MODE_DESCRIPTIONS_EN : SAFETY_MODE_DESCRIPTIONS;
  const [internalOpen, setInternalOpen] = useState(false);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : internalOpen;
  const setOpen = (next: boolean, anchorEl?: HTMLElement | null) => {
    if (!controlled) setInternalOpen(next);
    if (next) onOpen?.();
    onOpenChange?.(next, anchorEl ?? triggerRef.current);
  };
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; width: number }>({
    left: 16,
    top: 42,
    width: MENU_WIDTH,
  });

  const label = modeLabels[mode];
  const triggerColor = mode === "auto"
    ? "var(--ow-safety-full-fg, #f97316)"
    : mode === "read_only"
      ? "var(--ow-safety-readonly-fg, #60a5fa)"
      : open
        ? "var(--text)"
        : "var(--text-muted)";

  const updatePosition = () => {
    const btn = triggerRef.current;
    if (!btn || typeof window === "undefined") return;
    const rect = btn.getBoundingClientRect();
    const width = Math.min(MENU_WIDTH, Math.max(240, window.innerWidth - 16));
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    const estimatedHeight = menuRef.current?.offsetHeight || 228;
    const desiredTop = typeof topBarBottom === "number" ? topBarBottom + 6 : rect.bottom + 6;
    const top = Math.max(8, Math.min(Math.round(desiredTop), window.innerHeight - estimatedHeight - 8));
    setPos({ left, top, width });
  };

  useLayoutEffect(() => {
    if (renderMode !== "standalone" || !open) return;
    updatePosition();
  }, [renderMode, open, topBarBottom]);

  useEffect(() => {
    if (renderMode !== "standalone" || !open) return;
    const onResize = () => updatePosition();
    const onPointerDown = (event: PointerEvent) => {
      if (controlled) return;
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [renderMode, open, controlled]);

  const closeFromPanel = () => {
    setOpen(false);
    onClose?.();
  };

  if (renderMode === "panel") {
    return (
      <div
        ref={menuRef}
        role="menu"
        aria-label={isEn ? "Switch permission mode" : "切换操作权限"}
        data-safety-mode-menu="true"
        className="ow-safety-menu is-topbar-popover"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
          const items = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)'),
          );
          if (items.length === 0) return;
          e.preventDefault();
          const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement);
          let nextIdx = 0;
          if (e.key === "ArrowDown") nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % items.length;
          else if (e.key === "ArrowUp") nextIdx = activeIdx < 0 ? items.length - 1 : (activeIdx - 1 + items.length) % items.length;
          else if (e.key === "End") nextIdx = items.length - 1;
          items[nextIdx]?.focus();
        }}
      >
        <div className="ow-safety-menu-header">
          <span className="ow-safety-menu-title">{isEn ? "How should Agent actions be approved?" : "应如何批准 Agent 操作？"}</span>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span className="ow-safety-menu-scope" title={isEn ? "Applies to Pi / Durable / Swarm; Codex uses its own native sandbox" : "实时拦截覆盖 Pi / Durable / Swarm；Codex 使用独立原生沙箱"}>
              Pi / Durable / Swarm
            </span>
            <button
              type="button"
              className="ag-topbar-popover-close"
              style={{ width: 22, height: 22 }}
              onClick={closeFromPanel}
              aria-label={isEn ? "Close" : "关闭"}
              title={isEn ? "Close" : "关闭"}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" />
              </svg>
            </button>
          </div>
        </div>
        <div className="ow-safety-menu-list">
          {TOOL_SAFETY_MENU_ORDER.map((optMode) => {
            const selected = mode === optMode;
            const isDangerActive = selected && optMode === "auto";
            return (
              <button
                key={optMode}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                data-safety-option={optMode}
                disabled={!canManage || updating}
                className={`ow-safety-menu-item${selected ? " is-selected" : ""}${isDangerActive ? " is-danger-active" : ""}`}
                onClick={() => {
                  closeFromPanel();
                  if (canManage && !updating) {
                    onSelect(optMode);
                  }
                }}
              >
                <span className="ow-safety-menu-icon">
                  <ToolSafetyModeIcon mode={optMode} size={18} />
                </span>
                <span className="ow-safety-menu-copy">
                  <span className="ow-safety-menu-label">{modeLabels[optMode]}</span>
                  <span className="ow-safety-menu-desc">{modeDescriptions[optMode]}</span>
                </span>
                {selected && (
                  <svg className="ow-safety-menu-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
        {!canManage && (
          <div className="ow-safety-menu-readonly-note">
            当前账号为成员只读权限，需管理员在「设置 › 用户管理」中授权管理权限。
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-topbar-panel-trigger="safety"
        onClick={(event) => {
          setOpen(!open, event.currentTarget);
        }}
        disabled={updating}
        title={isEn ? `Current: ${label} (click to switch; covers Pi / Durable / Swarm)` : `当前：${label}（点击切换；覆盖 Pi / Durable / Swarm，Codex 使用独立沙箱）`}
        aria-label={isEn ? `Current permission mode: ${label}` : `当前操作权限：${label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-safety-mode-trigger="true"
        data-safety-mode={mode}
        data-mobile-toolbar-action={mobile ? "safety-mode" : undefined}
        className={mobile ? undefined : `ow-topbar-btn${open ? " is-active" : ""}`}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : 28,
          height: mobile ? "100%" : 28,
          padding: 0,
          background: open ? "var(--ow-selected, var(--bg-selected))" : "none",
          border: "none",
          borderRadius: mobile ? 0 : 8,
          ...(mobile ? { borderRight: "1px solid var(--ow-border, var(--border))" } : {}),
          color: triggerColor,
          cursor: updating ? "wait" : "pointer",
          flexShrink: 0,
          transition: "color 0.14s, background-color 0.14s",
        }}
      >
        <ToolSafetyModeIcon mode={mode} size={15} />
      </button>

      {renderMode === "standalone" && open && typeof document !== "undefined" && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={isEn ? "Switch permission mode" : "切换操作权限"}
          data-safety-mode-menu="true"
          data-ag-topbar-popover="true"
          className="pi-native-menu-motion ag-topbar-popover ow-safety-menu"
          style={{ left: pos.left, top: pos.top, width: pos.width }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)'),
            );
            if (items.length === 0) return;
            e.preventDefault();
            const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement);
            let nextIdx = 0;
            if (e.key === "ArrowDown") nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % items.length;
            else if (e.key === "ArrowUp") nextIdx = activeIdx < 0 ? items.length - 1 : (activeIdx - 1 + items.length) % items.length;
            else if (e.key === "End") nextIdx = items.length - 1;
            items[nextIdx]?.focus();
          }}
        >
          <div className="ow-safety-menu-header">
            <span className="ow-safety-menu-title">{isEn ? "How should Agent actions be approved?" : "应如何批准 Agent 操作？"}</span>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span className="ow-safety-menu-scope" title={isEn ? "Applies to Pi / Durable / Swarm; Codex uses its own native sandbox" : "实时拦截覆盖 Pi / Durable / Swarm；Codex 使用独立原生沙箱"}>
                Pi / Durable / Swarm
              </span>
              <button
                type="button"
                className="ag-topbar-popover-close"
                style={{ width: 22, height: 22 }}
                onClick={() => setOpen(false)}
                aria-label={isEn ? "Close" : "关闭"}
                title={isEn ? "Close" : "关闭"}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" />
                </svg>
              </button>
            </div>
          </div>

          <div className="ow-safety-menu-list">
            {TOOL_SAFETY_MENU_ORDER.map((optMode) => {
              const selected = mode === optMode;
              const isDangerActive = selected && optMode === "auto";
              return (
                <button
                  key={optMode}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  data-safety-option={optMode}
                  disabled={!canManage || updating}
                  className={`ow-safety-menu-item${selected ? " is-selected" : ""}${isDangerActive ? " is-danger-active" : ""}`}
                  onClick={(event) => {
                    setOpen(false);
                    if (canManage && !updating) {
                      onSelect(optMode);
                    }
                    if (event.detail === 0) {
                      triggerRef.current?.focus({ preventScroll: true });
                    }
                  }}
                >
                  <span className="ow-safety-menu-icon">
                    <ToolSafetyModeIcon mode={optMode} size={18} />
                  </span>
                  <span className="ow-safety-menu-copy">
                    <span className="ow-safety-menu-label">{modeLabels[optMode]}</span>
                    <span className="ow-safety-menu-desc">{modeDescriptions[optMode]}</span>
                  </span>
                  {selected && (
                    <span className="ow-safety-menu-check" aria-hidden="true">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {!canManage && (
            <div className="ow-safety-menu-readonly-note" role="status">
              仅管理员可调整全局权限策略
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
