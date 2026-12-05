"use client";

import React, { useEffect, useState, useSyncExternalStore } from "react";
import {
  getAccountModalOpen,
  getSettingsSection,
  setAccountModalOpen,
  setSettingsSection,
  subscribeAccountModalOpen,
  subscribeSettingsSection,
} from "@/lib/modal-open-controllers";
import { GitMultiDiffModal } from "../GitMultiDiffModal";
import {
  ArtifactCanvasDrawer,
  CheckpointRollbackModal,
  getResolvedAccountPermissionsModal,
  getResolvedSettingsPanel,
  preloadAccountPermissionsModal,
  preloadSettingsPanel,
  ProjectTrustDialog,
  SwarmPanel,
} from "./AppShellDynamicPanels";

const serverFalse = () => false;
const serverNull = () => null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function SettingsPanelHost({ ctx }: { ctx: any }) {
  const settingsSection = useSyncExternalStore(
    subscribeSettingsSection,
    getSettingsSection,
    serverNull,
  );
  const [loadedPanel, setLoadedPanel] = useState(() => getResolvedSettingsPanel());
  useEffect(() => {
    if (!settingsSection || loadedPanel) return;
    const cached = getResolvedSettingsPanel();
    if (cached) {
      setLoadedPanel(() => cached);
      return;
    }
    let active = true;
    void preloadSettingsPanel()
      .then((mod) => {
        if (active) setLoadedPanel(() => mod);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [settingsSection, loadedPanel]);

  if (!settingsSection) return null;
  const SettingsPanel = loadedPanel ?? getResolvedSettingsPanel();
  if (!SettingsPanel) return null;

  const {
    activeCwd,
    activeExecutionEngine,
    explorerVisible,
    handleExplorerVisibilityChange,
    handleProjectTrustChanged,
    handleQuoteSelectionChange,
    openProjectTrustDialog,
    piExecutionReady,
    projectTrust,
    projectTrustCwd,
    quoteSelectionEnabled,
    resolveSettingsReturnFocus,
    selectedSession,
    setModelsRefreshKey,
    setSessionKey,
  } = ctx;

  return (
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
  );
}

function AccountPermissionsModalHost({ activeCwd }: { activeCwd: string | null }) {
  const accountModalOpen = useSyncExternalStore(
    subscribeAccountModalOpen,
    getAccountModalOpen,
    serverFalse,
  );
  const [loadedModal, setLoadedModal] = useState(() => getResolvedAccountPermissionsModal());
  useEffect(() => {
    if (!accountModalOpen || loadedModal) return;
    const cached = getResolvedAccountPermissionsModal();
    if (cached) {
      setLoadedModal(() => cached);
      return;
    }
    let active = true;
    void preloadAccountPermissionsModal()
      .then((mod) => {
        if (active) setLoadedModal(() => mod);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [accountModalOpen, loadedModal]);

  if (!accountModalOpen) return null;
  const AccountPermissionsModal = loadedModal ?? getResolvedAccountPermissionsModal();
  if (!AccountPermissionsModal) return null;
  return <AccountPermissionsModal cwd={activeCwd} onClose={() => setAccountModalOpen(false)} />;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function AppShellModals({ ctx }: { ctx: any }) {
  const {
    activeCwd,
    artifactCanvas,
    setArtifactCanvas,
    explorerRefreshKey,
    gitDiffModalOpen,
    handleExplorerRefresh,
    handleReviewDiffWithAi,
    setGitDiffModalOpen,
    checkpointModal,
    ensureActiveSessionForSwarm,
    handleOpenSession,
    handleTrustProject,
    hydrateSelectedSession,
    piExecutionReady,
    projectTrustBusy,
    projectTrustCwd,
    projectTrustDialogOpen,
    projectTrustError,
    runningSessionIds,
    selectedSession,
    setActiveSwarmCount,
    setCheckpointModal,
    setExplorerRefreshKey,
    setProjectTrust,
    setProjectTrustDialogOpen,
    setRefreshKey,
    setSessionRefreshKey,
    setSwarmInitialId,
    setSwarmPanelOpen,
    swarmInitialId,
    swarmPanelOpen,
  } = ctx;
  return (
    <>
    <SettingsPanelHost ctx={ctx} />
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
    <AccountPermissionsModalHost activeCwd={activeCwd ?? null} />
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
