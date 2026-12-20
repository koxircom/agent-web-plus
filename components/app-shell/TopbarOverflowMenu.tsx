"use client";

import React from "react";
import { createPortal } from "react-dom";
import type { TopbarOverflowItemId, TopbarOverflowMenuRect } from "./topbar-overflow";

export interface TopbarOverflowMenuItem {
  id: TopbarOverflowItemId | "navigation" | "files" | "session-find";
  label: string;
  section: "actions" | "panels";
  icon: React.ReactNode;
  badge?: string | null;
  active?: boolean;
  disabled?: boolean;
  opensPanel?: boolean;
  danger?: boolean;
  warning?: boolean;
  title?: string;
  dataAttributes?: Record<string, string | undefined>;
  onSelect: () => void;
}

export function TopbarOverflowButton({
  buttonRef,
  open,
  mobile = false,
  hasIndicator = false,
  title,
  ariaControls,
  onClick,
}: {
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  open: boolean;
  mobile?: boolean;
  hasIndicator?: boolean;
  title: string;
  ariaControls?: string;
  onClick: () => void;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={ariaControls}
      data-topbar-overflow-trigger="true"
      data-mobile-toolbar-more={mobile ? "true" : undefined}
      className={mobile ? undefined : `ow-topbar-btn${open ? " is-active" : ""}`}
      style={
        mobile
          ? {
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 34,
              height: "100%",
              padding: 0,
              background: open ? "var(--ow-selected, var(--bg-selected))" : "none",
              border: "none",
              borderLeft: "1px solid var(--ow-border, var(--border))",
              color: open ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
              transition: "color 0.14s, background-color 0.14s",
            }
          : {
              position: "relative",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 28,
              height: 28,
              padding: 0,
              background: open ? "var(--ow-selected, var(--bg-selected))" : "none",
              border: "none",
              borderRadius: 8,
              color: open ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
              transition: "color 0.14s, background-color 0.14s",
            }
      }
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="12" cy="5.5" r="1.5" />
        <circle cx="12" cy="12" r="1.5" />
        <circle cx="12" cy="18.5" r="1.5" />
      </svg>
      {hasIndicator && (
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 4,
            right: 4,
            width: 5,
            height: 5,
            borderRadius: 999,
            background: "var(--accent)",
          }}
        />
      )}
    </button>
  );
}

export function TopbarOverflowMenu({
  open,
  rect,
  items,
  menuId,
  mobile = false,
  ariaLabel,
  menuRef,
}: {
  open: boolean;
  rect: TopbarOverflowMenuRect | null;
  items: TopbarOverflowMenuItem[];
  menuId?: string;
  mobile?: boolean;
  ariaLabel: string;
  menuRef: React.RefObject<HTMLDivElement | null>;
}) {
  if (!open || !rect || items.length === 0 || typeof document === "undefined") {
    return null;
  }

  const actions = items.filter((item) => item.section === "actions");
  const panels = items.filter((item) => item.section === "panels");

  const renderRow = (item: TopbarOverflowMenuItem) => (
    <button
      key={item.id}
      type="button"
      role="menuitem"
      disabled={item.disabled}
      title={item.title || item.label}
      data-topbar-overflow-item={item.id}
      {...item.dataAttributes}
      className={`ag-topbar-overflow-item${item.active ? " is-active" : ""}${item.warning ? " is-warning" : ""}`}
      onClick={() => {
        if (!item.disabled) item.onSelect();
      }}
    >
      <span className="ag-topbar-overflow-item-icon" aria-hidden="true">
        {item.icon}
      </span>
      <span className="ag-topbar-overflow-item-label">{item.label}</span>
      {item.badge && (
        <span className="ag-topbar-overflow-item-badge">{item.badge}</span>
      )}
      {item.opensPanel && (
        <svg
          className="ag-topbar-overflow-item-chevron"
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
      )}
    </button>
  );

  return createPortal(
    <div
      ref={menuRef}
      id={menuId}
      role="menu"
      aria-label={ariaLabel}
      data-topbar-overflow-menu="true"
      data-mobile-toolbar-actions={mobile ? "true" : undefined}
      className="pi-native-menu-motion ag-topbar-popover ag-topbar-overflow-menu"
      style={{
        position: "fixed",
        top: rect.top,
        left: rect.left,
        width: rect.width,
        maxHeight: rect.maxHeight,
        zIndex: 660,
      }}
    >
      {actions.length > 0 && (
        <div className="ag-topbar-overflow-group">
          {actions.map(renderRow)}
        </div>
      )}
      {actions.length > 0 && panels.length > 0 && (
        <div className="ag-topbar-overflow-divider" role="separator" />
      )}
      {panels.length > 0 && (
        <div className="ag-topbar-overflow-group">
          {panels.map(renderRow)}
        </div>
      )}
    </div>,
    document.body,
  );
}
