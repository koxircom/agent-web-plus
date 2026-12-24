"use client";

import React from "react";
import { TabBar } from "./AppShellDynamicPanels";
import type { Tab } from "../TabBar";
import { movePanelTab, orderPanelTabs } from "@/lib/panel-tab-order";
import { openFileTab, saveFileViewerState } from "../file-tab-state";
import type { TerminalTab } from "../terminal-tab-state";
import { TOP_BAR_ICON_BUTTON_SIZE } from "./app-shell-helpers";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function AppShellRightPanelTabs({ ctx }: { ctx: any }) {
  const {
    piExecutionReady,
    terminalTabs,
    fileTabs,
    panelTabs,
    setPanelTabOrder,
    rightPanelOpen,
    activeCwd,
    activeExecutionEngine,
    selectedSession,
    activeFileTabId,
    setActiveFileTabId,
    handleCloseFileTab,
    setRightPanelOpen,
    setFileTabs,
    setTerminalTabs,
    rightPanelFullWidth,
    handleRightPanelExpandToggle,
    translate,
    setSessionKey,
    locale = "zh-CN",
    isPhoneTabActive = false,
    phoneControlsOpen = false,
    onTogglePhoneControls,
    phoneScreenStatus,
  } = ctx;
  const isEn = typeof locale === "string" && locale.toLowerCase().startsWith("en");
  const phoneConnState: "connecting" | "live" | "paused" | "error" =
    phoneScreenStatus?.connState === "live" ||
    phoneScreenStatus?.connState === "paused" ||
    phoneScreenStatus?.connState === "error"
      ? phoneScreenStatus.connState
      : "connecting";
  const phoneFps = typeof phoneScreenStatus?.fps === "number" && Number.isFinite(phoneScreenStatus.fps)
    ? phoneScreenStatus.fps
    : 0;
  const phoneAppLabel = typeof phoneScreenStatus?.appLabel === "string" ? phoneScreenStatus.appLabel.trim() : "";
  const phoneStateLabel =
    phoneConnState === "live"
      ? (phoneFps > 0 ? (isEn ? `Live · ${phoneFps.toFixed(1)} fps` : `实时 · ${phoneFps.toFixed(1)} fps`) : (isEn ? "Live" : "实时"))
      : phoneConnState === "paused"
        ? (isEn ? "Paused" : "已暂停")
        : phoneConnState === "error"
          ? (isEn ? "Disconnected" : "连接断开")
          : (isEn ? "Connecting..." : "正在连接");
  const phoneStatusTooltip = phoneAppLabel ? `${phoneAppLabel} · ${phoneStateLabel}` : phoneStateLabel;
  const phoneDotColor =
    phoneConnState === "live"
      ? "#22c55e"
      : phoneConnState === "paused"
        ? "#9ca3af"
        : phoneConnState === "error"
          ? "#ef4444"
          : "#eab308";
  const phoneControlsTitle = phoneControlsOpen
    ? (isEn ? "Hide phone toolbar" : "收起手机工具条")
    : (isEn ? "Show phone toolbar" : "展开手机工具条");
  return (
    <>
        {/* Right panel tab bar */}
        <div data-file-panel-header style={{
          display: "flex",
          alignItems: "center",
          flexShrink: 0,
          height: "calc(36px + env(safe-area-inset-top))",
          paddingTop: "env(safe-area-inset-top)",
          background: "var(--ow-topbar-bg, var(--bg))",
          borderBottom: "1px solid var(--ow-border, var(--border))",
        }}>
          <div style={{ flex: 1, overflow: "hidden" }}>
            <TabBar
              tabs={panelTabs}
              activeTabId={activeFileTabId ?? ""}
              onSelectTab={setActiveFileTabId}
              onCloseTab={handleCloseFileTab}
              onReorderTab={(source, target, after) => setPanelTabOrder(movePanelTab(panelTabs.map((tab: Tab) => tab.id), source, target, after))}
            />
          </div>
          
          {isPhoneTabActive && (
            <div
              data-phone-header-controls="true"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                paddingLeft: 8,
                paddingRight: 4,
                flexShrink: 0,
              }}
            >
              <span
                className={`phone-screen-dot is-${phoneConnState}`}
                data-phone-status-dot="true"
                data-phone-conn-state={phoneConnState}
                role="status"
                aria-label={phoneStatusTooltip}
                title={phoneStatusTooltip}
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: "50%",
                  display: "inline-block",
                  flexShrink: 0,
                  background: phoneDotColor,
                }}
              />
              <button
                type="button"
                data-phone-controls-toggle="true"
                onClick={() => onTogglePhoneControls?.()}
                aria-expanded={Boolean(phoneControlsOpen)}
                aria-pressed={Boolean(phoneControlsOpen)}
                title={phoneControlsTitle}
                aria-label={phoneControlsTitle}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 28,
                  height: 28,
                  padding: 0,
                  borderRadius: 6,
                  border: phoneControlsOpen
                    ? "1px solid color-mix(in srgb, var(--accent) 45%, transparent)"
                    : "1px solid transparent",
                  background: phoneControlsOpen
                    ? "color-mix(in srgb, var(--accent) 16%, transparent)"
                    : "transparent",
                  color: phoneControlsOpen ? "var(--accent)" : "var(--text-muted)",
                  cursor: "pointer",
                  flexShrink: 0,
                  transition: "color 0.14s, background-color 0.14s, border-color 0.14s",
                }}
                onMouseEnter={(event) => {
                  if (!phoneControlsOpen) {
                    event.currentTarget.style.color = "var(--text)";
                    event.currentTarget.style.background = "var(--ow-hover, var(--bg-hover))";
                  }
                }}
                onMouseLeave={(event) => {
                  if (!phoneControlsOpen) {
                    event.currentTarget.style.color = "var(--text-muted)";
                    event.currentTarget.style.background = "transparent";
                  }
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="4" y1="6" x2="20" y2="6" />
                  <line x1="4" y1="12" x2="20" y2="12" />
                  <line x1="4" y1="18" x2="20" y2="18" />
                  <circle cx="9" cy="6" r="2" fill="var(--ow-topbar-bg, var(--bg))" />
                  <circle cx="15" cy="12" r="2" fill="var(--ow-topbar-bg, var(--bg))" />
                  <circle cx="10" cy="18" r="2" fill="var(--ow-topbar-bg, var(--bg))" />
                </svg>
              </button>
            </div>
          )}
          <button
            type="button"
            className="file-panel-expand-button"
            onClick={handleRightPanelExpandToggle}
            aria-controls="file-panel"
            aria-pressed={rightPanelFullWidth}
            title={translate(rightPanelFullWidth ? "files.restorePanelWidth" : "files.expandPanel")}
            aria-label={translate(rightPanelFullWidth ? "files.restorePanelWidth" : "files.expandPanel")}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={rightPanelFullWidth
                ? "M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"
                : "M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"} />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => setRightPanelOpen(false)}
            aria-controls="file-panel"
            aria-expanded={rightPanelOpen}
            title={translate("files.hidePanel")}
            aria-label={translate("files.hidePanel")}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
              background: "transparent", border: "none", borderLeft: "1px solid var(--ow-border, var(--border))",
              color: "var(--text-muted)", cursor: "pointer", flexShrink: 0, transition: "color 0.14s, background-color 0.14s",
            }}
            onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; event.currentTarget.style.background = "var(--ow-hover, var(--bg-hover))"; }}
            onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; event.currentTarget.style.background = "transparent"; }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="15" y1="3" x2="15" y2="21" />
            </svg>
          </button>
        </div>

    </>
  );
}
