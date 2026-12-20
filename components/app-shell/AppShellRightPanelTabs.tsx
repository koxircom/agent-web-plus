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
  } = ctx;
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
