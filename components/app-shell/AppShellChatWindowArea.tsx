"use client";

import React, { memo, useCallback, useState } from "react";
import { ChatWindow } from "../ChatWindow";
import { PortalPreviewBar } from "../PortalPreviewBar";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const AppShellChatWindowArea = memo(function AppShellChatWindowArea({ ctx }: { ctx: any }) {
  const {
    activeCwd,
    activeExecutionEngine,
    acpEnabled,
    chatConnectionId,
    chatInputRef,
    chatProjectOptions,
    codexEnabled,
    effectiveNewSessionCwd,
    executionEngine,
    executionEngineReady,
    handleAgentEnd,
    handleAskInNewChat,
    handleAttentionNeeded,
    handleBranchDataChange,
    handleContextUsageChange,
    handleDebugSnapshotReaderChange,
    handleCwdChange,
    handleSelectNewSessionProjectCwd,
    handleExpandSidebar,
    handleMobileNavigationOpenChange,
    handleOpenLinkedFile,
    handleOpenSession,
    handleRetryInitialCwd,
    handleReturnToParentSession,
    handleSearchTargetHandled,
    handleStartNewSessionFromStaleCwd,
    handleSessionCreated,
    handleSessionForked,
    handleSessionScrollPositionChange,
    handleSessionStatsChange,
    handleSessionSubmissionChange,
    handleDiscardPendingSession,
    handleDiscardSavedPrompt,
    initialCwdError,
    initialCwdStatus,
    initialModelNames,
    initialNavigation,
    locale,
    mobileNavigationOpen,
    modelsRefreshKey,
    newSessionCwd,
    newSessionDraftKey,
    onSoundToggle,
    openCheckpointModal,
    openSessionStatsPanel,
    openSettingsSection,
    openSwarmPanel,
    parentSessionForSubagent,
    pendingQuotePrompt,
    piExecutionReady,
    playDoneSound,
    quoteSelectionEnabled,
    runningSessionIds,
    searchTarget,
    selectedSession,
    sessionKey,
    sessionRefreshKey,
    sessionScrollPositionsRef,
    setPendingQuotePrompt,
    showChat,
    showPlaceholder,
    sidebarOpen,
    soundEnabled,
    switchExecutionEngine,
    translate,
    unlockAudio
  } = ctx;
  const [portalScanTick, setPortalScanTick] = useState(0);
  const handleInitialPromptConsumed = useCallback(() => {
    setPendingQuotePrompt(null);
  }, [setPendingQuotePrompt]);
  const handleAgentEndWithPortalScan = useCallback((...args: unknown[]) => {
    setPortalScanTick((tick) => tick + 1);
    return handleAgentEnd?.(...args);
  }, [handleAgentEnd]);
  const handleSessionStatsChangeWithPortalScan = useCallback((...args: unknown[]) => {
    setPortalScanTick((tick) => tick + 1);
    return handleSessionStatsChange?.(...args);
  }, [handleSessionStatsChange]);
  return (
        <div
          className={`ag-chat-canvas-sheet${sidebarOpen ? " has-sidebar-open" : " is-sidebar-closed"}`}
          style={{ flex: 1, minHeight: 0, overflow: "hidden", position: "relative", display: "flex", flexDirection: "column" }}
        >
          {showChat && selectedSession?.id && (
            <PortalPreviewBar
              sessionId={selectedSession.id}
              activeCwd={activeCwd ?? null}
              isRunning={Boolean(runningSessionIds.has(selectedSession.id))}
              refreshTick={(sessionRefreshKey ?? 0) + portalScanTick}
            />
          )}
          <div style={{ flex: 1, minHeight: 0, position: "relative", overflow: "hidden" }}>
          {showChat ? (
            <ChatWindow
              key={sessionKey}
              sessionRefreshKey={sessionRefreshKey}
              session={selectedSession}
              sidebarCollapsed={!sidebarOpen}
              onExpandSidebar={handleExpandSidebar}
              parentSession={parentSessionForSubagent}
              onReturnToParent={handleReturnToParentSession}
              executionEngine={executionEngineReady ? activeExecutionEngine : "codex"}
              codexEnabled={codexEnabled}
              acpEnabled={acpEnabled}
              onExecutionEngineChange={switchExecutionEngine}
              projectOptions={chatProjectOptions}
              onSelectProjectCwd={handleSelectNewSessionProjectCwd ?? handleCwdChange}
              connectionId={chatConnectionId}
              mobileNavigationOpen={mobileNavigationOpen}
              onMobileNavigationOpenChange={handleMobileNavigationOpenChange}
              searchTarget={searchTarget?.sessionId === selectedSession?.id ? searchTarget : null}
              onSearchTargetHandled={handleSearchTargetHandled}
              initialScrollPosition={selectedSession ? sessionScrollPositionsRef.current.get(selectedSession.id) ?? null : null}
              onScrollPositionChange={handleSessionScrollPositionChange}
              sessionRunning={Boolean(selectedSession && runningSessionIds.has(selectedSession.id))}
              newSessionCwd={effectiveNewSessionCwd}
              newSessionDraftKey={newSessionDraftKey}
              onAgentEnd={handleAgentEndWithPortalScan}
              onAttentionNeeded={handleAttentionNeeded}
              onSessionCreated={handleSessionCreated}
              onSessionSubmissionChange={handleSessionSubmissionChange}
              onDiscardPendingSession={handleDiscardPendingSession}
              onDiscardSavedPrompt={handleDiscardSavedPrompt}
              onSessionForked={handleSessionForked}
              modelsRefreshKey={modelsRefreshKey}
              initialModelNames={initialModelNames}
              chatInputRef={chatInputRef}
              onBranchDataChange={piExecutionReady ? handleBranchDataChange : undefined}
              onDebugSnapshotReaderChange={handleDebugSnapshotReaderChange}
              onSessionStatsChange={handleSessionStatsChangeWithPortalScan}
              onSessionStatsPanelOpen={openSessionStatsPanel}
              onOpenSettings={openSettingsSection}
              onContextUsageChange={handleContextUsageChange}
              onOpenFile={handleOpenLinkedFile}
              onOpenSession={handleOpenSession}
              onOpenCheckpoints={piExecutionReady ? openCheckpointModal : undefined}
              onOpenSwarm={openSwarmPanel}
              onAskInNewChat={handleAskInNewChat}
              quoteSelectionEnabled={quoteSelectionEnabled}
              initialPrompt={pendingQuotePrompt?.sessionId === selectedSession?.id ? pendingQuotePrompt?.text : undefined}
              onInitialPromptConsumed={handleInitialPromptConsumed}
              soundEnabled={soundEnabled}
              onSoundToggle={onSoundToggle}
              playDoneSound={playDoneSound}
              unlockAudio={unlockAudio}
            />
          ) : initialCwdStatus === "validating" ? (
            <div
              role="status"
              style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, color: "var(--text-muted)", textAlign: "center" }}
            >
               <div style={{ fontSize: 14, color: "var(--text)" }}>{translate("workspace.opening")}</div>
              <div style={{ maxWidth: "min(720px, 100%)", overflowWrap: "anywhere", fontFamily: "var(--font-mono)", fontSize: 12 }}>
                {initialNavigation.requestedCwd}
              </div>
            </div>
          ) : initialCwdStatus === "error" ? (
            <div
              role="alert"
              style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, color: "var(--text-muted)", textAlign: "center" }}
            >
               <div style={{ fontSize: 14, color: "#dc2626" }}>{translate("workspace.unable")}</div>
              <div style={{ maxWidth: "min(720px, 100%)", overflowWrap: "anywhere", fontFamily: "var(--font-mono)", fontSize: 12 }}>
                {initialNavigation.requestedCwd}
              </div>
              <div style={{ maxWidth: 720, fontSize: 12 }}>{initialCwdError}</div>
              <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap", justifyContent: "center" }}>
                <button
                  type="button"
                  onClick={handleStartNewSessionFromStaleCwd}
                  style={{
                    padding: "6px 16px",
                    borderRadius: 6,
                    border: "1px solid var(--border)",
                    background: "transparent",
                    color: "var(--text)",
                    cursor: "pointer",
                    fontSize: 13,
                    fontWeight: 500,
                    transition: "background 0.15s, border-color 0.15s",
                  }}
                >
                  {translate("workspace.startNewSession")}
                </button>
                <button
                  type="button"
                  onClick={handleRetryInitialCwd}
                  style={{
                    padding: "6px 16px",
                    borderRadius: 6,
                    border: "1px solid var(--border)",
                    background: "var(--bg-panel)",
                    color: "var(--text)",
                    cursor: "pointer",
                    fontSize: 13,
                    fontWeight: 500,
                    transition: "background 0.15s, border-color 0.15s",
                  }}
                >
                  {locale === "zh-TW" ? "重試" : locale.startsWith("zh") ? "重试" : "Retry"}
                </button>
              </div>
            </div>
          ) : showPlaceholder ? (
            activeCwd ? (
              <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 15 }}>
                 {translate("workspace.selectSession")}
              </div>
            ) : (
              <div style={{ position: "absolute", top: 12, left: 12, display: "flex", alignItems: "flex-start", gap: 8, userSelect: "none", pointerEvents: "none" }}>
                <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.7, flexShrink: 0 }}>
                  <line x1="20" y1="12" x2="4" y2="12" /><polyline points="10 6 4 12 10 18" />
                </svg>
                <div>
                   <div style={{ fontSize: 18, fontWeight: 600, color: "var(--text)", marginBottom: 8 }}>{translate("workspace.getStarted")}</div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.8 }}>
                     <span style={{ color: "var(--text-dim)", marginRight: 6 }}>1.</span>{translate("workspace.selectProject")}<br />
                     <span style={{ color: "var(--text-dim)", marginRight: 6 }}>2.</span>{translate("workspace.addModels")}
                  </div>
                </div>
              </div>
            )
          ) : null}
          </div>
        </div>
  );
});
