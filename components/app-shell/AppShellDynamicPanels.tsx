"use client";

import type { ComponentProps, ComponentType } from "react";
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

type SettingsPanelComponentType = typeof import("../SettingsPanel").SettingsPanel;
let settingsPanelPreloadPromise: Promise<SettingsPanelComponentType> | null = null;
let resolvedSettingsPanel: SettingsPanelComponentType | null = null;

export function preloadSettingsPanel(): Promise<SettingsPanelComponentType> {
  if (!settingsPanelPreloadPromise) {
    void import("../settings/UsersSettingsPanel").catch(() => {});
    void import("../settings/LspPolicySection").catch(() => {});
    settingsPanelPreloadPromise = Promise.all([
      import("../../app/settings.css").catch(() => {}),
      import("../SettingsPanel"),
    ])
      .then(([, module]) => {
        resolvedSettingsPanel = module.SettingsPanel;
        return module.SettingsPanel;
      })
      .catch((err) => {
        settingsPanelPreloadPromise = null;
        throw err;
      });
  }
  return settingsPanelPreloadPromise;
}

export function getResolvedSettingsPanel(): SettingsPanelComponentType | null {
  return resolvedSettingsPanel;
}

export const SettingsPanel = dynamic(preloadSettingsPanel, {
  ssr: false,
});

export { SettingsShortcuts } from "../SettingsShortcuts";

export const ProjectTrustDialog = dynamic(async () => {
  const [, mod] = await Promise.all([
    import("../../app/settings.css").catch(() => {}),
    import("../ProjectTrustDialog"),
  ]);
  return mod.ProjectTrustDialog;
}, {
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

export const SubagentWorkPanel = dynamic(() => import("../SubagentWorkPanel").then((module) => module.SubagentWorkPanel), {
  ssr: false,
});

export const PhoneScreenPanel = dynamic(() => import("../PhoneScreenPanel").then((module) => module.PhoneScreenPanel), {
  ssr: false,
});

export const UnifiedTasksPopover = dynamic(() => import("./UnifiedTasksPopover").then((module) => module.UnifiedTasksPopover), {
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


type AccountModalComponentType = ComponentType<ComponentProps<typeof import("../AccountPermissionsModal").AccountPermissionsModal>>;
let accountModalPreloadPromise: Promise<AccountModalComponentType> | null = null;
let resolvedAccountPermissionsModal: AccountModalComponentType | null = null;

export function preloadAccountPermissionsModal(): Promise<AccountModalComponentType> {
  if (!accountModalPreloadPromise) {
    accountModalPreloadPromise = Promise.all([
      import("../../app/settings.css").catch(() => {}),
      import("../AccountPermissionsModal"),
    ])
      .then(([, module]) => {
        resolvedAccountPermissionsModal = module.AccountPermissionsModal;
        return module.AccountPermissionsModal;
      })
      .catch((err) => {
        accountModalPreloadPromise = null;
        throw err;
      });
  }
  return accountModalPreloadPromise;
}

export function getResolvedAccountPermissionsModal(): AccountModalComponentType | null {
  return resolvedAccountPermissionsModal;
}

export const AccountPermissionsModal = dynamic(
  preloadAccountPermissionsModal,
  { ssr: false },
);
