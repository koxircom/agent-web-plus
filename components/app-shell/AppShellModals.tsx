"use client";

import React, { useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import {
  getAccountModalOpen,
  getSettingsSection,
  setAccountModalOpen,
  setSettingsSection,
  subscribeAccountModalOpen,
  subscribeSettingsSection,
} from "@/lib/modal-open-controllers";
import type { ExecutionEngine } from "@/lib/execution-engine-capabilities";
import type { ArtifactCanvasPayload } from "@/lib/artifact-preview";
import type { ProjectTrustStatus } from "@/lib/api-types";
import type { ProjectTrustFailure } from "../ProjectTrustDialog";
import { GitMultiDiffModal } from "../GitMultiDiffModal";
import { isPortalArtifactCanvas, PortalCanvasDrawer } from "../PortalPreviewBar";
import {
  AccountPermissionsModal,
  ArtifactCanvasDrawer,
  ProjectTrustDialog,
  SettingsPanel,
} from "./AppShellDynamicPanels";

const serverFalse = () => false;
const serverNull = () => null;

export interface AppShellModalsContext {
  activeCwd?: string | null;
  activeExecutionEngine: ExecutionEngine;
  artifactCanvas: ArtifactCanvasPayload | null;
  setArtifactCanvas: Dispatch<SetStateAction<ArtifactCanvasPayload | null>>;
  explorerRefreshKey: number;
  explorerVisible: boolean;
  gitDiffModalOpen: boolean;
  setGitDiffModalOpen: Dispatch<SetStateAction<boolean>>;
  handleExplorerRefresh: () => void;
  handleExplorerVisibilityChange: (visible: boolean) => void;
  handleProjectTrustChanged: (cwd: string, status: ProjectTrustStatus) => void;
  handleQuoteSelectionChange: (enabled: boolean) => void;
  handleReviewDiffWithAi: (prompt: string) => void;
  handleTopbarGitVisibilityChange: (visible: boolean) => void;
  handleTrustProject: () => Promise<void> | void;
  openProjectTrustDialog: () => void;
  piExecutionReady: boolean;
  projectTrust: ProjectTrustStatus | null;
  projectTrustBusy: boolean;
  projectTrustCwd: string | null;
  projectTrustDialogOpen: boolean;
  projectTrustError: ProjectTrustFailure | null;
  quoteSelectionEnabled: boolean;
  resolveSettingsReturnFocus: (opener: Element) => Element | null;
  selectedSession: { id: string } | null;
  setModelsRefreshKey: Dispatch<SetStateAction<number>>;
  setProjectTrust: Dispatch<SetStateAction<ProjectTrustStatus | null>>;
  setProjectTrustDialogOpen: Dispatch<SetStateAction<boolean>>;
  setSessionKey: Dispatch<SetStateAction<number>>;
  topbarGitVisible?: boolean;
  // Additional AppShell state keys accepted structurally by callers
  [key: string]: unknown;
}

function SettingsPanelHost({ ctx }: { ctx: AppShellModalsContext }) {
  const settingsSection = useSyncExternalStore(
    subscribeSettingsSection,
    getSettingsSection,
    serverNull,
  );

  if (!settingsSection) return null;

  const {
    activeCwd,
    activeExecutionEngine,
    explorerVisible,
    handleExplorerVisibilityChange,
    handleProjectTrustChanged,
    handleQuoteSelectionChange,
    handleTopbarGitVisibilityChange,
    openProjectTrustDialog,
    piExecutionReady,
    projectTrust,
    projectTrustCwd,
    quoteSelectionEnabled,
    resolveSettingsReturnFocus,
    selectedSession,
    setModelsRefreshKey,
    setSessionKey,
    topbarGitVisible,
  } = ctx;

  return (
    <SettingsPanel
      resolveReturnFocus={resolveSettingsReturnFocus}
      cwd={piExecutionReady ? projectTrustCwd : null}
      sessionId={piExecutionReady ? selectedSession?.id ?? null : null}
      browserTabContext={{ cwd: activeCwd ?? null, engine: activeExecutionEngine }}
      initialSection={settingsSection}
      explorerVisible={explorerVisible}
      onExplorerVisibilityChange={handleExplorerVisibilityChange}
      topbarGitVisible={Boolean(topbarGitVisible)}
      onTopbarGitVisibilityChange={handleTopbarGitVisibilityChange}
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

  if (!accountModalOpen) return null;
  return <AccountPermissionsModal cwd={activeCwd} onClose={() => setAccountModalOpen(false)} />;
}

export function AppShellModals({ ctx }: { ctx: AppShellModalsContext }) {
  const {
    activeCwd,
    artifactCanvas,
    setArtifactCanvas,
    explorerRefreshKey,
    gitDiffModalOpen,
    handleExplorerRefresh,
    handleReviewDiffWithAi,
    setGitDiffModalOpen,
    handleTrustProject,
    piExecutionReady,
    projectTrustBusy,
    projectTrustCwd,
    projectTrustDialogOpen,
    projectTrustError,
    selectedSession,
    setProjectTrust,
    setProjectTrustDialogOpen,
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
    {artifactCanvas && (
      isPortalArtifactCanvas(artifactCanvas) ? (
        <PortalCanvasDrawer
          url={artifactCanvas.code}
          title={artifactCanvas.title || "Live Portal 预览"}
          onClose={() => setArtifactCanvas(null)}
        />
      ) : (
        <ArtifactCanvasDrawer
          artifact={artifactCanvas}
          activeCwd={activeCwd ?? undefined}
          sessionId={selectedSession?.id ?? null}
          onClose={() => setArtifactCanvas(null)}
          onSavedToWorkspace={handleExplorerRefresh}
        />
      )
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
        onSendAnnotations={handleReviewDiffWithAi}
      />
    )}
    </>
  );
}
