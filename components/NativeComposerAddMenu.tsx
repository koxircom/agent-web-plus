"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import composerModeIcons from "../lib/composer-mode-icons.json";

type ComposerMode = "normal" | "plan" | "goal";

export interface ComposerAddMenuDurableOption {
  enabled: boolean;
  onToggle: () => void;
  onOpenStatus: () => void;
}

export function NativeComposerAddMenu({ anchor, mode, durable, onClose, onFile, onMode }: {
  anchor: React.RefObject<HTMLButtonElement | null>;
  mode: ComposerMode;
  durable?: ComposerAddMenuDurableOption;
  onClose: (restoreFocus?: boolean) => void;
  onFile: () => void;
  onMode: (mode: "plan" | "goal") => void;
}) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const menuRef = useRef<HTMLDivElement>(null);
  const focusedRef = useRef(false);
  const [position, setPosition] = useState<{ left: number; top: number; maxWidth: number } | null>(null);

  useEffect(() => {
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    };
    window.addEventListener("keydown", onGlobalKeyDown, true);
    return () => window.removeEventListener("keydown", onGlobalKeyDown, true);
  }, [onClose]);

  useLayoutEffect(() => {
    const button = anchor.current;
    const menu = menuRef.current;
    const card = button?.closest<HTMLElement>(".chat-composer-card, [data-pi-native-composer-host]");
    if (!button || !menu || !card) { onClose(); return; }
    const openingWidth = window.innerWidth;
    const place = () => {
      if (!button.isConnected || !card.isConnected) { onClose(); return; }
      const bounds = card.getBoundingClientRect();
      const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      if (bounds.bottom <= 0 || bounds.top >= viewportHeight) { onClose(); return; }
      const measuredWidth = menu.getBoundingClientRect().width;
      const maxWidth = Math.max(180, Math.min(bounds.width, viewportWidth - 16));
      const width = Math.min(measuredWidth || maxWidth, maxWidth);
      const left = Math.max(8, Math.min(bounds.left, viewportWidth - width - 8));
      const height = menu.getBoundingClientRect().height;
      const top = Math.max(8, bounds.top >= height + 16 ? bounds.top - height - 8 : Math.min(bounds.bottom + 8, viewportHeight - height - 8));
      setPosition({ left, top, maxWidth: Math.min(maxWidth, viewportWidth - left - 8) });
    };
    const resize = () => { if (window.innerWidth !== openingWidth) onClose(); else place(); };
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && !menu.contains(target) && !button.contains(target)) onClose();
    };
    place();
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", resize);
    window.visualViewport?.addEventListener("resize", resize);
    window.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", resize);
      window.visualViewport?.removeEventListener("resize", resize);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, onClose]);

  useLayoutEffect(() => {
    if (position && !focusedRef.current) {
      focusedRef.current = true;
      menuRef.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]')?.focus();
    }
  }, [position]);

  const keyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(true); return; }
    if (event.key === "Tab") { onClose(); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]'));
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return createPortal(<div ref={menuRef} role="menu" aria-label={isEn ? "Composer modes and attachments" : "输入框模式与附件菜单"}
    data-pi-native-composer-add-menu="true" className="native-composer-add-menu pi-native-menu-motion"
    style={position ? { left: position.left, top: position.top, maxWidth: position.maxWidth } : { visibility: "hidden", left: 0, top: 0 }}
    onKeyDown={keyDown}>
    <button type="button" role="menuitem" className="native-composer-menu-item" title={isEn ? "Attach any file type" : "添加任意类型的文件"}
      onClick={() => { onFile(); onClose(); }}>
      <span className="native-composer-menu-icon" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg></span>
      <span className="native-composer-menu-label">{isEn ? "Add file" : "添加文件"} <span>{isEn ? "Any file type" : "任意类型文件"}</span></span>
    </button>
    {(["goal", "plan"] as const).map(item => {
      const zhTitle = item === "goal" ? "设置要持续追求的目标" : "开启计划模式；快捷键 Shift+Tab";
      const enTitle = item === "goal" ? "Set a continuous goal" : "Enable plan mode (Shift+Tab)";
      return <button key={item} type="button" role="menuitemradio"
        aria-checked={mode === item} aria-label={isEn ? (item === "goal" ? "Goal mode: Set a continuous goal" : "Plan mode: Enable plan mode") : (item === "goal" ? "目标模式：设置要持续追求的目标" : "计划模式：开启计划模式")}
        className={`native-composer-menu-item${mode === item ? " active" : ""}`}
        title={isEn ? enTitle : zhTitle}
        onClick={() => onMode(item)}>
        <span className="native-composer-menu-icon" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{composerModeIcons[item].map(d => <path key={d} d={d} />)}</svg></span>
        <span className="native-composer-menu-label">{isEn ? (item === "goal" ? "Goal" : "Plan") : (item === "goal" ? "目标" : "计划")}<span>{isEn ? (item === "goal" ? "Set a continuous goal" : "Enable plan mode") : (item === "goal" ? "设置要持续追求的目标" : "开启计划模式")}</span></span>
        {item === "plan" && <kbd>Shift+Tab</kbd>}
        {mode === item && <span className="native-composer-menu-check" aria-hidden="true">✓</span>}
      </button>;
    })}
    {durable && (
      <>
        <div className="native-composer-menu-divider" role="separator" />
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={durable.enabled}
          data-pi-durable-toggle="true"
          className={`native-composer-menu-item${durable.enabled ? " active" : ""}`}
          title={isEn ? "Run prompts via Pi Durable Sidecar across web restarts" : "开启后直接发送的任务将自动走 Pi Durable Sidecar 持久化运行，Web 重启不中断"}
          onClick={() => { durable.onToggle(); onClose(); }}
        >
          <span className="native-composer-menu-icon" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              {durable.enabled && <polyline points="9 12 11 14 15 10" />}
            </svg>
          </span>
          <span className="native-composer-menu-label">{isEn ? "Durable mode" : "持久化模式"} <span>{isEn ? (durable.enabled ? "Enabled · Sidecar active" : "Survive restarts & disconnects") : (durable.enabled ? "已开启 · Sidecar 续跑" : "断线重启断点续跑")}</span></span>
          {durable.enabled && <span className="native-composer-menu-check" aria-hidden="true">✓</span>}
        </button>
        <button
          type="button"
          role="menuitem"
          data-pi-durable-status-btn="true"
          className="native-composer-menu-item"
          title={isEn ? "Inspect Pi Durable Sidecar queue, run history, and hot reload" : "查看 Pi Durable Sidecar 状态、队列、运行历史与热重载能力"}
          onClick={() => { onClose(); durable.onOpenStatus(); }}
        >
          <span className="native-composer-menu-icon" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
            </svg>
          </span>
          <span className="native-composer-menu-label">{isEn ? "Sidecar status" : "Sidecar 状态"} <span>{isEn ? "Queue · Run history" : "队列 · 运行历史"}</span></span>
        </button>
      </>
    )}
  </div>, document.body);
}
