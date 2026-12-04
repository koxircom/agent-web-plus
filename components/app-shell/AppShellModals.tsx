"use client";

import React from "react";
import { GitMultiDiffModal } from "../GitMultiDiffModal";
import {
  AccountPermissionsModal,
  ArtifactCanvasDrawer,
  CheckpointRollbackModal,
  ProjectTrustDialog,
  SettingsPanel,
  SwarmPanel,
} from "./AppShellDynamicPanels";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function AppShellModals({ ctx }: { ctx: any }) {
  const {
    accountModalOpen,
    setAccountModalOpen,
    activeCwd,
    artifactCanvas,
    setArtifactCanvas,
    explorerRefreshKey,
    gitDiffModalOpen,
    handleExplorerRefresh,
    handleReviewDiffWithAi,
    setGitDiffModalOpen,
    activeExecutionEngine,
    checkpointModal,
    ensureActiveSessionForSwarm,
    explorerVisible,
    handleExplorerVisibilityChange,
    handleOpenSession,
    handleProjectTrustChanged,
    handleQuoteSelectionChange,
    handleTrustProject,
    hydrateSelectedSession,
    openProjectTrustDialog,
    piExecutionReady,
    projectTrust,
    projectTrustBusy,
    projectTrustCwd,
    projectTrustDialogOpen,
    projectTrustError,
    quoteSelectionEnabled,
    resolveSettingsReturnFocus,
    runningSessionIds,
    selectedSession,
    setActiveSwarmCount,
    setCheckpointModal,
    setExplorerRefreshKey,
    setModelsRefreshKey,
    setProjectTrust,
    setProjectTrustDialogOpen,
    setRefreshKey,
    setSessionKey,
    setSessionRefreshKey,
    setSettingsSection,
    setSwarmInitialId,
    setSwarmPanelOpen,
    settingsSection,
    swarmInitialId,
    swarmPanelOpen
  } = ctx;
  return (
    <>
    {settingsSection && (
      <SettingsPanel
        resolveReturnFocus={resolveSettingsReturnFocus}
        cwd={piExecutionReady ? projectTrustCwd : null}
        sessionId={piExecutionReady ? selectedSession?.id ?? null : null}
        browserTabContext={{ cwd: activeCwd, engine: activeExecutionEngine }}
        initialSection={settingsSection}
        explorerVisible={explorerVisible}
        onExplorerVisibilityChange={handleExplorerVisibilityChange}
        quoteSelectionEnabled={quoteSelectionEnabled}
        onQuoteSelectionChange={handleQuoteSelectionChange}
        onClose={() => {
          setSettingsSection(null);
          setModelsRefreshKey((key: number) => key + 1);
        }}
        onSessionReloaded={() => setSessionKey((key: number) => key + 1)}
        projectTrust={piExecutionReady ? projectTrust : null}
        onOpenTrustDialog={piExecutionReady ? openProjectTrustDialog : undefined}
        onProjectTrustChanged={piExecutionReady ? handleProjectTrustChanged : undefined}
      />
    )}
    {/* After Settings, so it opens above it (z-index 1100 over 1000) when Settings › MCP asks for it. */}
    {piExecutionReady && projectTrustDialogOpen && projectTrustCwd && (
      <ProjectTrustDialog
        cwd={projectTrustCwd}
        busy={projectTrustBusy}
        error={projectTrustError}
        onCancel={() => {
          if (!projectTrustBusy) setProjectTrustDialogOpen(false);
        }}
        onConfirm={() => void handleTrustProject()}
        onStatus={setProjectTrust}
      />
    )}
    {swarmPanelOpen && (
      <SwarmPanel
        open={swarmPanelOpen}
        sessionId={selectedSession?.id ?? null}
        cwd={activeCwd ?? null}
        initialSwarmId={swarmInitialId}
        onClose={() => {
          setSwarmPanelOpen(false);
          setSwarmInitialId(null);
        }}
        onActiveCountChange={setActiveSwarmCount}
        onEnsureSession={ensureActiveSessionForSwarm}
        onOpenWorkerSession={handleOpenSession ? (sid: string) => {
          setSwarmPanelOpen(false);
          void handleOpenSession(sid);
        } : undefined}
      />
    )}
    {checkpointModal.open && (
      <CheckpointRollbackModal
        open={checkpointModal.open}
        sessionId={selectedSession?.id ?? null}
        targetTurnId={checkpointModal.targetTurnId}
        isSessionRunning={Boolean(selectedSession && runningSessionIds.has(selectedSession.id))}
        onClose={() => setCheckpointModal({ open: false, targetTurnId: null })}
        onRestored={(info: { conversationRewound?: boolean }) => {
          setExplorerRefreshKey((k: number) => k + 1);
          if (info.conversationRewound && selectedSession) {
            setRefreshKey((k: number) => k + 1);
            setSessionRefreshKey((k: number) => k + 1);
            hydrateSelectedSession(selectedSession.id);
          }
        }}
      />
    )}
    {artifactCanvas && (
      <ArtifactCanvasDrawer
        artifact={artifactCanvas}
        activeCwd={activeCwd}
        sessionId={selectedSession?.id ?? null}
        onClose={() => setArtifactCanvas(null)}
        onSavedToWorkspace={handleExplorerRefresh}
      />
    )}
    {accountModalOpen && (
      <AccountPermissionsModal
        cwd={activeCwd ?? null}
        onClose={() => setAccountModalOpen(false)}
      />
    )}
    {gitDiffModalOpen && activeCwd && (
      <GitMultiDiffModal
        open={gitDiffModalOpen}
        cwd={activeCwd}
        refreshToken={explorerRefreshKey}
        onClose={() => setGitDiffModalOpen(false)}
        onDeliveryComplete={handleExplorerRefresh}
        onReviewWithAi={handleReviewDiffWithAi}
      />
    )}
    </>
  );
}
