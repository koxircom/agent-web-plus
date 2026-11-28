"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import composerModeIcons from "../lib/composer-mode-icons.json";

type ComposerMode = "normal" | "plan" | "goal";

export function NativeComposerAddMenu({ anchor, mode, onClose, onFile, onMode }: {
  anchor: React.RefObject<HTMLButtonElement | null>;
  mode: ComposerMode;
  onClose: (restoreFocus?: boolean) => void;
  onFile: () => void;
  onMode: (mode: "plan" | "goal") => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const focusedRef = useRef(false);
  const [position, setPosition] = useState<{ left: number; top: number; maxWidth: number } | null>(null);

  useLayoutEffect(() => {
    const button = anchor.current;
    const menu = menuRef.current;
    const card = button?.closest<HTMLElement>(".chat-composer-card, [data-pi-native-composer-host]");
    if (!button || !menu || !card) { onClose(); return; }
    const openingWidth = window.innerWidth;
    const place = () => {
      if (!button.isConnected || !card.isConnected) { onClose(); return; }
      const bounds = card.getBoundingClientRect();
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      if (bounds.bottom <= 0 || bounds.top >= viewportHeight) { onClose(); return; }
      const width = Math.min(menu.getBoundingClientRect().width, bounds.width, window.innerWidth - 16);
      const left = Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8));
      const height = menu.getBoundingClientRect().height;
      const top = Math.max(8, bounds.top >= height + 16 ? bounds.top - height - 8 : Math.min(bounds.bottom + 8, viewportHeight - height - 8));
      setPosition({ left, top, maxWidth: Math.max(0, Math.min(bounds.right - left, bounds.width, window.innerWidth - left - 8)) });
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

  return createPortal(<div ref={menuRef} role="menu" aria-label="输入框模式与附件菜单"
    data-pi-native-composer-add-menu="true" className="native-composer-add-menu"
    style={position ? { left: position.left, top: position.top, maxWidth: position.maxWidth } : { visibility: "hidden", left: 0, top: 0 }}
    onKeyDown={keyDown}>
    <button type="button" role="menuitem" className="native-composer-menu-item" title="添加任意类型的文件"
      onClick={() => { onFile(); onClose(); }}>
      <span className="native-composer-menu-icon" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg></span>
      <span className="native-composer-menu-label">添加文件 <span>任意类型文件</span></span>
    </button>
    {(["goal", "plan"] as const).map(item => <button key={item} type="button" role="menuitemradio"
      aria-checked={mode === item} aria-label={item === "goal" ? "目标模式：设置要持续追求的目标" : "计划模式：开启计划模式"}
      className={`native-composer-menu-item${mode === item ? " active" : ""}`}
      title={item === "goal" ? "设置要持续追求的目标" : "开启计划模式；快捷键 Shift+Tab"}
      onClick={() => onMode(item)}>
      <span className="native-composer-menu-icon" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{composerModeIcons[item].map(d => <path key={d} d={d} />)}</svg></span>
      <span className="native-composer-menu-label">{item === "goal" ? "目标" : "计划"}<span>{item === "goal" ? "设置要持续追求的目标" : "开启计划模式"}</span></span>
      {item === "plan" && <kbd>Shift+Tab</kbd>}
      {mode === item && <span className="native-composer-menu-check" aria-hidden="true">✓</span>}
    </button>)}
  </div>, document.body);
}
