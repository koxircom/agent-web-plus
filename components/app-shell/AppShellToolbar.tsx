"use client";

import React from "react";
import {
  TOOL_SAFETY_LABELS,
  TOP_BAR_ICON_BUTTON_SIZE,
  type ToolSafetyMode,
} from "./app-shell-helpers";
import { useIsNarrowMobile } from "@/hooks/useIsMobile";
import { useWebUserCapabilities } from "@/hooks/useWebUserCapabilities";
import { BranchNavigator, SettingsShortcuts } from "./AppShellDynamicPanels";
import { SessionUsageSummary } from "../SessionUsageSummary";
import type { TerminalTab } from "../terminal-tab-state";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useAppShellToolbarRenderers(ctx: any) {
  const isNarrowMobile = useIsNarrowMobile();
  const webUserCaps = useWebUserCapabilities();
  const {
    activeCwd,
    activeExecutionEngine,
    activeFileTabId,
    activeSessionFamily,
    activeSwarmCount,
    activeTopPanel,
    autoNameStatus,
    branchActiveLeafId,
    branchSwitchLocked,
    branchTree,
    checkpointModal,
    contextUsage,
    debugButtonRef,
    handleAutoName,
    handleBranchLeafChange,
    handleCycleToolSafetyMode,
    handleOpenTerminal,
    handleRightPanelToggle,
    hasSubagentSessions,
    locale,
    mobileToolbarMoreOpen,
    openCheckpointModal,
    openProjectTrustDialog,
    piExecutionReady,
    projectTrust,
    rightPanelOpen,
    selectedSession,
    sessionHasBranches,
    sessionStats,
    setActiveTopPanel,
    setCheckpointModal,
    setMobileToolbarMoreOpen,
    setRightPanelOpen,
    setSwarmInitialId,
    setSwarmPanelOpen,
    showChat,
    swarmPanelOpen,
    terminalTabs,
    toggleTopPanel,
    toolSafetyMode,
    toolSafetyUpdating,
    topBarRef,
    translate
  } = ctx;

  const renderProjectTrustWarning = (mobileBanner: boolean) => {
    if (!piExecutionReady || !showChat || !projectTrust?.requiresTrust || projectTrust.trusted) return null;
    return (
      <button
        type="button"
        onClick={openProjectTrustDialog}
        title={translate("trust.resourcesNotLoaded")}
        aria-label={translate("trust.resourcesNotLoaded")}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: mobileBanner ? "flex-start" : "center",
          gap: 6,
          width: mobileBanner ? "100%" : undefined,
          minHeight: mobileBanner ? 32 : undefined,
          height: mobileBanner ? undefined : "100%",
          padding: mobileBanner ? "6px 12px" : "0 12px",
          background: mobileBanner ? "color-mix(in srgb, #d97706 8%, var(--bg-panel))" : "none",
          border: "none",
          borderRight: mobileBanner ? "none" : "1px solid var(--border)",
          borderBottom: mobileBanner ? "1px solid var(--border)" : "none",
          color: "#d97706",
          cursor: "pointer",
          flexShrink: 0,
          fontSize: 11,
          lineHeight: 1.35,
          textAlign: "left",
        }}
        data-mobile-trust-banner={mobileBanner ? "true" : undefined}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          style={{ flexShrink: 0 }}
        >
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
          <path d="M12 8v4" />
          <path d="M12 16h.01" />
        </svg>
        <span>{translate("trust.resourcesNotLoaded")}</span>
      </button>
    );
  };

  const renderChatToolbarActions = (mobile: boolean) => {
    if (!mobile && !showChat) return null;
    return (
      <div style={{ display: "flex", alignItems: "stretch", height: "100%" }}>
        {(() => {
          // 上下文压缩后当前消息可能不再包含 user 消息，需同时参考会话文件的消息总数。
          const hasMessages = Boolean(
            selectedSession
            && ((sessionStats?.userMessages ?? 0) > 0 || selectedSession.messageCount > 0),
          );
          const unsupportedCodexAutoName = selectedSession?.id.startsWith("codex:") === true;
          const disabled = !selectedSession || selectedSession.transient || !hasMessages || autoNameStatus.kind === "naming" || unsupportedCodexAutoName;
          const isSuccess = autoNameStatus.kind === "success";
          const isError = autoNameStatus.kind === "error";
          const label = autoNameStatus.kind === "naming"
            ? translate("title.generating")
            : isSuccess
              ? translate("title.updated")
              : isError
                ? translate("title.failed")
                : translate("title.generate");
          const title = !selectedSession || selectedSession.transient
            ? translate("title.unsaved")
            : !hasMessages
              ? translate("title.noMessages")
              : unsupportedCodexAutoName
                ? "Codex 会话暂不支持自动命名"
                : isError
                  ? autoNameStatus.message
                  : translate("title.generateSession");

          return (
            <button
              type="button"
              onClick={() => {
                void handleAutoName();
                if (mobile && isNarrowMobile) setMobileToolbarMoreOpen(true);
              }}
              disabled={disabled}
              title={title}
              aria-label={label}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
                height: "100%", padding: mobile ? 0 : "0 12px",
                background: "none", border: "none",
                borderTop: "2px solid transparent",
                borderRight: "1px solid var(--border)",
                color: isError ? "#dc2626" : isSuccess ? "var(--accent)" : disabled ? "var(--text-dim)" : "var(--text-muted)",
                cursor: disabled ? "not-allowed" : "pointer",
                opacity: disabled && autoNameStatus.kind !== "naming" ? 0.45 : 1,
                flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
                transition: "color 0.1s, background 0.1s, opacity 0.1s",
              }}
              onMouseEnter={(event) => {
                if (disabled) return;
                event.currentTarget.style.color = isError ? "#dc2626" : "var(--text)";
                event.currentTarget.style.background = "var(--bg-hover)";
              }}
              onMouseLeave={(event) => {
                event.currentTarget.style.color = isError ? "#dc2626" : isSuccess ? "var(--accent)" : disabled ? "var(--text-dim)" : "var(--text-muted)";
                event.currentTarget.style.background = "none";
              }}
              data-mobile-toolbar-action={mobile ? "name" : undefined}
            >
              {autoNameStatus.kind === "naming" ? (
                <svg className="animate-spin" width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" opacity="0.25" />
                  <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
              ) : isSuccess ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m15 4 5 5L7 22l-5-5Z" />
                  <path d="m14 5 5 5" />
                  <path d="M6 4V2M5 3H3M19 19v3M17.5 20.5h3" />
                </svg>
              )}
              {!mobile && <span>{label}</span>}
            </button>
          );
        })()}
        {hasSubagentSessions && (
          <button
            type="button"
            onClick={() => toggleTopPanel("agents", mobile)}
            title={translate("agentSwitcher.title")}
            aria-label={translate("agentSwitcher.title")}
            aria-pressed={activeTopPanel === "agents"}
            style={{
              position: "relative",
              display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
              width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
              height: "100%", padding: mobile ? 0 : "0 12px",
              background: activeTopPanel === "agents" ? "var(--bg-selected)" : "none",
              border: "none",
              borderTop: activeTopPanel === "agents" ? "2px solid var(--accent)" : "2px solid transparent",
              borderRight: "1px solid var(--border)",
              color: activeTopPanel === "agents" ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer", flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
              transition: "color 0.1s, background 0.1s",
            }}
            data-mobile-toolbar-action={mobile ? "agents" : undefined}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" />
            </svg>
            {!mobile && <span>{translate("agentSwitcher.title")}</span>}
            <span
              aria-hidden="true"
              style={{
                minWidth: 15, height: 15, padding: "0 4px", display: "grid", placeItems: "center",
                borderRadius: 7, background: "var(--bg-selected)", color: "var(--accent)",
                fontSize: 10, lineHeight: 1, fontVariantNumeric: "tabular-nums",
                ...(mobile ? { position: "absolute", top: 2, right: 2, minWidth: 13, height: 13, padding: "0 3px", fontSize: 9 } : {}),
              }}
            >
              {activeSessionFamily!.subagents.length}
            </span>
          </button>
        )}
        {Boolean(selectedSession && activeExecutionEngine === "codex") && (
          <button
            type="button"
            onClick={() => toggleTopPanel("codex-subagents", mobile)}
            title="Codex 子智能体"
            aria-label="Codex 子智能体"
            aria-pressed={activeTopPanel === "codex-subagents"}
            style={{
              position: "relative",
              display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
              width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
              height: "100%", padding: mobile ? 0 : "0 12px",
              background: activeTopPanel === "codex-subagents" ? "var(--bg-selected)" : "none",
              border: "none",
              borderTop: activeTopPanel === "codex-subagents" ? "2px solid var(--accent)" : "2px solid transparent",
              borderRight: "1px solid var(--border)",
              color: activeTopPanel === "codex-subagents" ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer", flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
              transition: "color 0.1s, background 0.1s",
            }}
            data-mobile-toolbar-action={mobile ? "codex-subagents" : undefined}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" />
            </svg>
            {!mobile && <span>子Agent</span>}
          </button>
        )}
        {piExecutionReady && sessionHasBranches && (mobile ? (
          <button
            type="button"
            onClick={() => toggleTopPanel("branches", true)}
            title={translate("i18n.branches")}
            aria-label={translate("i18n.branches")}
            aria-pressed={activeTopPanel === "branches"}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
              background: activeTopPanel === "branches" ? "var(--bg-selected)" : "none",
              border: "none",
              borderTop: activeTopPanel === "branches" ? "2px solid var(--accent)" : "2px solid transparent",
              borderRight: "1px solid var(--border)",
              color: activeTopPanel === "branches" ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer", flexShrink: 0,
            }}
            data-mobile-toolbar-action="branches"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: branchTree.length > 0 ? "var(--accent)" : "var(--text-dim)" }} aria-hidden="true">
              <line x1="6" y1="3" x2="6" y2="15" />
              <circle cx="18" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <path d="M18 9a9 9 0 0 1-9 9" />
            </svg>
          </button>
        ) : (
          <BranchNavigator
            tree={branchTree}
            activeLeafId={branchActiveLeafId}
            onLeafChange={handleBranchLeafChange}
            locked={branchSwitchLocked}
            inline
            containerRef={topBarRef}
            open={activeTopPanel === "branches"}
            onToggle={() => toggleTopPanel("branches")}
            hasSession
          />
        ))}
      </div>
    );
  };

  const renderSessionStatsButton = (mobile: boolean) => {
    if (!showChat || activeExecutionEngine === "codex") return null;
    return <SessionUsageSummary mobile={mobile} covered={mobile && mobileToolbarMoreOpen} pushRight={false}
      active={activeTopPanel === "session"} locale={locale} onClick={() => toggleTopPanel("session")}
      usage={{contextUsage,tokens:sessionStats?.tokenUsageAvailable===false?null:sessionStats?.tokens??null}}
      contextUsageUnavailableReason={sessionStats?.sessionId === selectedSession?.id ? sessionStats?.contextUsageUnavailableReason : undefined}
      cost={sessionStats?.cost??0}/>;
  };

  const renderSwarmButton = (mobile: boolean) => {
    const open = swarmPanelOpen;
    const fullLabel = locale === "zh-TW" ? "多代理協作" : locale.startsWith("zh") ? "多代理协作" : "Swarm";
    const shortLabel = locale === "zh-TW" ? "協作" : locale.startsWith("zh") ? "协作" : "Swarm";
    return (
      <button
        type="button"
        onClick={() => {
          setActiveTopPanel(null);
          setCheckpointModal({ open: false, targetTurnId: null });
          if (mobile) setMobileToolbarMoreOpen(false);
          setSwarmInitialId(null);
          setSwarmPanelOpen((prev: boolean) => !prev);
        }}
        title={fullLabel}
        aria-label={fullLabel}
        aria-pressed={open}
        data-swarm-trigger="true"
        data-mobile-toolbar-action={mobile ? "swarm" : undefined}
        style={{
          position: "relative",
          marginLeft: mobile ? 0 : "auto",
          display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: "100%", padding: mobile ? 0 : "0 10px",
          background: open ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
          ...(mobile ? { borderRight: "1px solid var(--border)" } : { borderLeft: "1px solid var(--border)" }),
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
          transition: "color 0.1s, background 0.1s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)"; }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="5" r="2.5" /><circle cx="5" cy="18" r="2.5" /><circle cx="19" cy="18" r="2.5" />
          <path d="M10.7 7.1 6.3 15.8M13.3 7.1l4.4 8.7M7.5 18h9" />
        </svg>
        {!mobile && <span>{shortLabel}</span>}
        {activeSwarmCount > 0 && (
          <span
            aria-hidden="true"
            style={{
              minWidth: 15, height: 15, padding: "0 4px", display: "grid", placeItems: "center",
              borderRadius: 7, background: "var(--bg-selected)", color: "var(--accent)",
              fontSize: 10, lineHeight: 1, fontVariantNumeric: "tabular-nums",
              ...(mobile ? { position: "absolute", top: 2, right: 2, minWidth: 13, height: 13, padding: "0 3px", fontSize: 9 } : {}),
            }}
          >
            {activeSwarmCount}
          </span>
        )}
      </button>
    );
  };

  const renderTerminalButton = (mobile: boolean) => {
    if (!piExecutionReady || !activeCwd || (webUserCaps.loaded && !webUserCaps.permissions.allowTerminal)) return null;
    const activeTerminalTab = rightPanelOpen
      ? terminalTabs.find((tab: TerminalTab) => tab.id === activeFileTabId && tab.cwd === activeCwd)
      : undefined;
    const open = Boolean(activeTerminalTab);
    const fullLabel = translate("terminal.open");
    const shortLabel = translate("terminal.title");
    return (
      <button
        type="button"
        onClick={() => {
          setActiveTopPanel(null);
          if (mobile) setMobileToolbarMoreOpen(false);
          if (open) {
            setRightPanelOpen(false);
          } else {
            handleOpenTerminal(activeCwd);
          }
        }}
        title={fullLabel}
        aria-label={fullLabel}
        aria-pressed={open}
        data-terminal-trigger="true"
        data-mobile-toolbar-action={mobile ? "terminal" : undefined}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: "100%", padding: mobile ? 0 : "0 10px",
          background: open ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
          ...(mobile ? { borderRight: "1px solid var(--border)" } : { borderLeft: "1px solid var(--border)" }),
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
          transition: "color 0.1s, background 0.1s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)"; }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="4 17 10 11 4 5" />
          <line x1="12" y1="19" x2="20" y2="19" />
        </svg>
        {!mobile && <span>{shortLabel}</span>}
      </button>
    );
  };

  const renderCheckpointButton = (mobile: boolean) => {
    if (!showChat || activeExecutionEngine === "codex") return null;
    const open = checkpointModal.open;
    const fullLabel = locale === "zh-TW" ? "程式碼快照回滾" : locale.startsWith("zh") ? "代码快照回滚" : "Code Checkpoint Rollback";
    const shortLabel = locale === "zh-TW" ? "快照" : locale.startsWith("zh") ? "快照" : "Checkpoints";
    return (
      <button
        type="button"
        onClick={() => openCheckpointModal(null)}
        title={fullLabel}
        aria-label={fullLabel}
        aria-pressed={open}
        data-checkpoint-trigger="true"
        data-mobile-toolbar-action={mobile ? "checkpoints" : undefined}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: "100%", padding: mobile ? 0 : "0 10px",
          background: open ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
          ...(mobile ? { borderRight: "1px solid var(--border)" } : { borderLeft: "1px solid var(--border)" }),
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
          transition: "color 0.1s, background 0.1s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)"; }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" />
        </svg>
        {!mobile && <span>{shortLabel}</span>}
      </button>
    );
  };

  const renderSafetyModeButton = (mobile: boolean) => {
    if (!piExecutionReady) return null;
    const label = TOOL_SAFETY_LABELS[toolSafetyMode as ToolSafetyMode];
    const active = toolSafetyMode !== "auto";
    const accentColor = toolSafetyMode === "read_only"
      ? "#60a5fa"
      : toolSafetyMode === "confirm_destructive"
        ? "#d6a84b"
        : "var(--text-muted)";
    return (
      <button
        type="button"
        onClick={() => { void handleCycleToolSafetyMode(); }}
        disabled={toolSafetyUpdating}
        title={`${label}（点击切换标准 / 高危审批 / 只读；实时拦截仅覆盖 Pi / Durable / Swarm 子任务，Codex 使用独立原生沙箱）`}
        aria-label={label}
        data-safety-mode-trigger="true"
        data-safety-mode={toolSafetyMode}
        data-mobile-toolbar-action={mobile ? "safety-mode" : undefined}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: "100%", padding: mobile ? 0 : "0 10px",
          background: active ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: active ? `2px solid ${accentColor}` : "2px solid transparent",
          ...(mobile ? { borderRight: "1px solid var(--border)" } : { borderLeft: "1px solid var(--border)" }),
          color: accentColor,
          cursor: toolSafetyUpdating ? "wait" : "pointer",
          flexShrink: 0, fontSize: 11, fontWeight: active ? 600 : 400, whiteSpace: "nowrap",
          transition: "color 0.1s, background 0.1s",
        }}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
        </svg>
        {!mobile && <span>{label}</span>}
      </button>
    );
  };

  const renderDebugButton = (mobile: boolean) => {
    if (!showChat) return null;
    const open = activeTopPanel === "debug";
    return (
      <button
        ref={debugButtonRef}
        type="button"
        onClick={() => toggleTopPanel("debug", mobile)}
        title={translate("debug.title")}
        aria-label={translate("debug.title")}
        aria-pressed={open}
        data-mobile-toolbar-action={mobile ? "debug" : undefined}
        style={{
          marginLeft: 0,
          display: "flex", alignItems: "center", justifyContent: "center",
          width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
          background: open ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
          ...(mobile ? { borderRight: "1px solid var(--border)" } : { borderLeft: "1px solid var(--border)" }),
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0,
          transition: "color 0.1s, background 0.1s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)"; }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 7a4 4 0 0 1 8 0v2H8V7Z" />
          <path d="M6 12h12v3a6 6 0 0 1-12 0v-3Z" />
          <path d="M12 12v9" />
          <path d="M19 8l-3 2" /><path d="M5 8l3 2" />
          <path d="M20 13h-2" /><path d="M4 13h2" />
          <path d="M19 18l-2-1.5" /><path d="M5 18l2-1.5" />
          <path d="m14 2-1.5 2" /><path d="m10 2 1.5 2" />
        </svg>
      </button>
    );
  };

  const renderMainFileToggle = (mobile: boolean) => {
    return (
      <button
        type="button"
        onClick={handleRightPanelToggle}
        className={mobile ? undefined : "desktop-file-panel-toggle"}
        aria-controls="file-panel"
        aria-expanded={rightPanelOpen}
        title={rightPanelOpen ? translate("files.hidePanel") : translate("files.showPanel")}
        aria-label={rightPanelOpen ? translate("files.hidePanel") : translate("files.showPanel")}
        data-mobile-toolbar-file={mobile ? "true" : undefined}
        style={{
          marginLeft: 0,
          display: mobile ? "flex" : "var(--desktop-file-toggle-display, flex)", alignItems: "center", justifyContent: "center",
          width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
          background: rightPanelOpen ? "var(--bg-selected)" : "none",
          border: "none", borderLeft: "1px solid var(--border)",
          color: rightPanelOpen ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, transition: "color 0.12s, background 0.12s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = rightPanelOpen ? "var(--text)" : "var(--text-muted)"; }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="15" y1="3" x2="15" y2="21" />
        </svg>
      </button>
    );
  };


  return {
    renderProjectTrustWarning,
    renderChatToolbarActions,
    renderSessionStatsButton,
    renderSwarmButton,
    renderTerminalButton,
    renderCheckpointButton,
    renderSafetyModeButton,
    renderDebugButton,
    renderMainFileToggle,
  };
}
