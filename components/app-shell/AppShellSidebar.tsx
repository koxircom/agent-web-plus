"use client";

import React, { memo, useCallback } from "react";
import { SessionSidebar } from "../SessionSidebar";
import { WebUserFooterBadge } from "../WebUserFooterBadge";
import { SettingsShortcuts } from "./AppShellDynamicPanels";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const AppShellSidebar = memo(function AppShellSidebar({ ctx }: { ctx: any }) {
  const {
    bootstrap,
    catalogConnectionId,
    catalogEngine,
    codexEnabled,
    acpEnabled,
    connectionRestoreError,
    executionEngine,
    executionEngineReady,
    explorerRefreshKey,
    explorerVisible,
    handleAtMention,
    handleAtMentions,
    handleBackgroundTaskDone,
    handleCwdChange,
    handleExplorerRefresh,
    handleFocusComposer,
    handleInsertSessionReference,
    handleInitialRestoreDone,
    handleNewSession,
    handleOpenFile,
    handleFileEntryMoved,
    handleFileEntryDeleted,
    handleOpenTerminal,
    handleRunningSessionIdsChange,
    handleSelectSession,
    handleSessionDeleted,
    handleDiscardPendingSession,
    handleSessionsChange,
    handleProjectsChange,
    initialCwdEngineRef,
    initialNavigation,
    initialSessionId,
    localSessions,
    mobileSidebarReady,
    newSessionCwd,
    piExecutionReady,
    projectTrustCwd,
    refreshKey,
    rightPanelFullWidth,
    scopedCodexProjectCatalog,
    scopedLocalSessions,
    selectedSession,
    setAccountModalOpen,
    setSettingsSection,
    setSidebarOpen,
    shortcutsHostRef,
    sidebarCodexProjects,
    sidebarNewSessionRef,
    sidebarOpen,
    sidebarResizer,
    switchExecutionEngine,
    translate
  } = ctx;
  const activeCwd = ctx.activeCwd;
  const handleOpenUsers = useCallback(() => {
    setAccountModalOpen(true);
  }, [setAccountModalOpen]);

  const sidebarContent = (
    <>
      {connectionRestoreError && <div role="alert" className="p-3 text-sm text-red-600">{connectionRestoreError}</div>}
      {executionEngineReady && <SessionSidebar
        bootstrap={(
          bootstrap
          && (!catalogConnectionId || catalogConnectionId === "native")
          && (bootstrap.executionEngineBoot?.defaultEngine ?? "pi") === catalogEngine
          && Array.isArray(bootstrap.sessions)
          && bootstrap.sessions.length > 0
        ) ? bootstrap : undefined}
        key={`${catalogEngine}:${catalogConnectionId ?? ""}`}
        explorerVisible={explorerVisible}
        executionEngine={catalogEngine}
        connectionId={catalogConnectionId}
        codexProjects={sidebarCodexProjects}
        codexProjectCatalogGeneration={scopedCodexProjectCatalog?.generation ?? null}
        codexProjectCatalogStatus={scopedCodexProjectCatalog?.status && scopedCodexProjectCatalog.status !== "idle"
          ? scopedCodexProjectCatalog.status : "loading"}
        codexEnabled={codexEnabled}
        acpEnabled={acpEnabled}
        onExecutionEngineChange={switchExecutionEngine}
        initialCwd={initialCwdEngineRef.current === catalogEngine ? initialNavigation.requestedCwd : null}
        selectedSessionId={selectedSession?.id ?? null}
        onSelectSession={handleSelectSession}
        onInsertSessionReference={handleInsertSessionReference}
        onNewSession={handleNewSession}
        initialSessionId={initialSessionId}
        skipInitialProjectSelection={initialCwdEngineRef.current === catalogEngine && initialNavigation.requestedCwd !== null}
        onInitialRestoreDone={handleInitialRestoreDone}
        refreshKey={refreshKey}
        onSessionDeleted={handleSessionDeleted}
        selectedCwd={selectedSession?.cwd ?? newSessionCwd ?? null}
        onCwdChange={handleCwdChange}
        onOpenFile={handleOpenFile}
        onFileEntryMoved={handleFileEntryMoved}
        onFileEntryDeleted={handleFileEntryDeleted}
        onOpenTerminal={(piExecutionReady || (selectedSession ? (selectedSession.id.startsWith("acp:") || selectedSession.id.startsWith("codex:native:")) : (executionEngine === "acp" || (executionEngine === "codex" && (!catalogConnectionId || catalogConnectionId === "native"))))) ? handleOpenTerminal : undefined}
        explorerRefreshKey={explorerRefreshKey}
        onExplorerRefresh={handleExplorerRefresh}
        onAtMention={handleAtMention}
        onAtMentions={handleAtMentions}
        onFocusComposer={handleFocusComposer}
        startNewSessionRef={sidebarNewSessionRef}
        onBackgroundTaskDone={handleBackgroundTaskDone}
        onRunningSessionIdsChange={handleRunningSessionIdsChange}
        onSessionsChange={handleSessionsChange}
        onProjectsChange={handleProjectsChange}
        onDiscardPendingSession={handleDiscardPendingSession}
        localSessions={scopedLocalSessions}
      />}
      <div ref={shortcutsHostRef} data-pi-enh-shortcuts-host="true" className="sidebar-footer-bar">
        <WebUserFooterBadge onOpenUsers={handleOpenUsers} />
        <SettingsShortcuts cwd={piExecutionReady ? projectTrustCwd : null} onOpen={setSettingsSection} gearOnly />
      </div>
    </>
  );


  return (
    <>
      {/* Mobile overlay backdrop */}
      <div
        className={`sidebar-overlay-backdrop${mobileSidebarReady ? "" : " sidebar-mobile-pending"}`}
        onClick={() => setSidebarOpen(false)}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 199,
          background: "rgba(0,0,0,0.4)",
          opacity: sidebarOpen ? 1 : 0,
          pointerEvents: sidebarOpen ? "auto" : "none",
          transition: "opacity 0.25s ease",
        }}
      />

      {/* Left sidebar */}
      <div
        ref={sidebarResizer.panelRef}
        id="session-sidebar"
        data-pi-native-sidebar-gestures="true"
        inert={rightPanelFullWidth}
        className={`sidebar-container${sidebarOpen ? " sidebar-open" : " sidebar-closed"}${mobileSidebarReady ? "" : " sidebar-mobile-pending"}${sidebarResizer.isResizing ? " sidebar-resizing" : ""}`}
        style={{
          "--sidebar-width": `${sidebarResizer.width}px`,
          background: "var(--ag-shell-bg, var(--bg-panel))",
          borderRight: "1px solid var(--ow-border, var(--border))",
          display: "flex",
          flexDirection: "column",
          flexShrink: 0,
          paddingTop: "env(safe-area-inset-top)",
          paddingBottom: "env(safe-area-inset-bottom)",
          zIndex: 200,
        } as React.CSSProperties}
      >
        {sidebarContent}
        {sidebarOpen && <div {...sidebarResizer.separatorProps}
          className="panel-resize-handle sidebar-mobile-resize-handle"
          data-resize-handle="sidebar-mobile" aria-controls="session-sidebar"
          title={translate("layout.resizeSidebar")} />}
      </div>
      {sidebarOpen && (
        <div
          {...sidebarResizer.separatorProps}
          inert={rightPanelFullWidth}
          aria-controls="session-sidebar"
          className={`panel-resize-handle sidebar-resize-handle${sidebarResizer.isResizing ? " is-resizing" : ""}`}
          data-resize-handle="sidebar"
          title={`${translate("layout.resizeSidebar")}: ${translate("layout.resizeHint")}`}
        />
      )}

    </>
  );
});
