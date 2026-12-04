"use client";

import dynamic from "next/dynamic";
import { useI18n } from "@/hooks/useI18n";

function TerminalPanelLoading() {
  const { t } = useI18n();
  return <div role="status" className="terminal-panel" style={{ alignItems: "center", justifyContent: "center" }}>{t("terminal.connecting")}</div>;
}

// Terminal and xterm are only needed after opening or restoring a terminal tab.
export const TerminalPanel = dynamic(() => import("../TerminalPanel").then((module) => module.TerminalPanel), {
  ssr: false,
  loading: TerminalPanelLoading,
});

export const DebugPanel = dynamic(() => import("../DebugPanel").then((module) => module.DebugPanel), {
  ssr: false,
});


export const TabBar = dynamic(() => import("../TabBar").then((module) => module.TabBar), {
  ssr: false,
});

export const SettingsPanel = dynamic(() => import("../SettingsPanel").then((module) => module.SettingsPanel), {
  ssr: false,
});

export const SettingsShortcuts = dynamic(() => import("../SettingsShortcuts").then((module) => module.SettingsShortcuts), {
  ssr: false,
  loading: () => <div aria-hidden="true" style={{ height: 28, width: "100%" }} />,
});

export const ProjectTrustDialog = dynamic(() => import("../ProjectTrustDialog").then((module) => module.ProjectTrustDialog), {
  ssr: false,
});

export const BranchNavigator = dynamic(() => import("../BranchNavigator").then((module) => module.BranchNavigator), {
  ssr: false,
});

export const AgentSessionPanel = dynamic(() => import("../AgentSessionPanel").then((module) => module.AgentSessionPanel), {
  ssr: false,
});

export const CodexSubagentsPanel = dynamic(() => import("../CodexSubagentsPanel").then((module) => module.CodexSubagentsPanel), {
  ssr: false,
});

export const ArtifactCanvasDrawer = dynamic(() => import("../ArtifactCanvasDrawer").then((module) => module.ArtifactCanvasDrawer), {
  ssr: false,
});

export const SwarmPanel = dynamic(() => import("../SwarmPanel").then((module) => module.SwarmPanel), {
  ssr: false,
});

export const CheckpointRollbackModal = dynamic(
  () => import("../CheckpointRollbackModal").then((module) => module.CheckpointRollbackModal),
  { ssr: false },
);

export const DurableStatusBanner = dynamic(
  () => import("../DurableStatusBanner").then((module) => module.DurableStatusBanner),
  { ssr: false },
);


export const AccountPermissionsModal = dynamic(
  () => import("../AccountPermissionsModal").then((module) => module.AccountPermissionsModal),
  { ssr: false },
);
