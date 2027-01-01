"use client";

import { useEffect, useState, type ComponentProps, type ComponentType } from "react";
import dynamic from "next/dynamic";
import { useI18n } from "@/hooks/useI18n";
import { prefetchUsageLedgerSnapshot } from "@/lib/usage-ledger-client-cache";

/**
 * Synchronous Frame-0 dynamic component wrapper with a permanently stable outer
 * ComponentType identity. When `getResolved()` is already populated (via idle or
 * hover/focus preload), `<Resolved {...props} />` mounts synchronously on Frame 0
 * with zero skeleton flash; when cold, it loads once in-place without changing
 * component identity on subsequent parent re-renders (preventing open modal/tab
 * unmount-remount resets).
 */
export function createFastDynamicComponent<P extends object>(
  load: () => Promise<ComponentType<P>>,
  getResolved: () => ComponentType<P> | null,
  Loading?: ComponentType<{ error?: Error | null; retry?: () => void }>,
): ComponentType<P> {
  function FastDynamicComponent(props: P) {
    const [Resolved, setResolved] = useState<ComponentType<P> | null>(() => getResolved());
    const [loadError, setLoadError] = useState<Error | null>(null);
    const [retryTick, setRetryTick] = useState(0);

    useEffect(() => {
      if (Resolved) return;
      const syncComp = getResolved();
      if (syncComp) {
        setResolved(() => syncComp);
        return;
      }
      let cancelled = false;
      setLoadError(null);
      void load()
        .then((comp) => {
          if (!cancelled) {
            setResolved(() => comp);
          }
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setLoadError(err instanceof Error ? err : new Error(String(err)));
          }
        });
      return () => {
        cancelled = true;
      };
    }, [Resolved, retryTick]);

    const Active = Resolved ?? getResolved();
    if (Active) return <Active {...props} />;
    if (Loading) {
      return (
        <Loading
          error={loadError}
          retry={() => {
            setLoadError(null);
            setRetryTick((n) => n + 1);
          }}
        />
      );
    }
    return null;
  }
  return FastDynamicComponent;
}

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
  prefetchUsageLedgerSnapshot();
  if (!settingsPanelPreloadPromise) {
    void import("../settings/UsersSettingsPanel").catch(() => {});
    void import("../settings/LspPolicySection").catch(() => {});
    void import("../settings/OmpCapabilitiesSection").catch(() => {});
    void import("../settings/EnhancementsSettingsTab").catch(() => {});
    void import("../settings/PiArchivedSessionsTab").catch(() => {});
    void import("../settings/UsageDashboardTab").catch(() => {});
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

export const SettingsPanel = createFastDynamicComponent(
  preloadSettingsPanel,
  getResolvedSettingsPanel,
);

export { SettingsShortcuts } from "../SettingsShortcuts";

type ProjectTrustDialogComponentType = typeof import("../ProjectTrustDialog").ProjectTrustDialog;
let projectTrustDialogPreloadPromise: Promise<ProjectTrustDialogComponentType> | null = null;
let resolvedProjectTrustDialog: ProjectTrustDialogComponentType | null = null;

export function preloadProjectTrustDialog(): Promise<ProjectTrustDialogComponentType> {
  if (!projectTrustDialogPreloadPromise) {
    projectTrustDialogPreloadPromise = Promise.all([
      import("../../app/settings.css").catch(() => {}),
      import("../ProjectTrustDialog"),
    ])
      .then(([, mod]) => {
        resolvedProjectTrustDialog = mod.ProjectTrustDialog;
        return mod.ProjectTrustDialog;
      })
      .catch((err) => {
        projectTrustDialogPreloadPromise = null;
        throw err;
      });
  }
  return projectTrustDialogPreloadPromise;
}

export function getResolvedProjectTrustDialog(): ProjectTrustDialogComponentType | null {
  return resolvedProjectTrustDialog;
}

export const ProjectTrustDialog = createFastDynamicComponent(
  preloadProjectTrustDialog,
  getResolvedProjectTrustDialog,
);

type BranchNavigatorComponentType = typeof import("../BranchNavigator").BranchNavigator;
let branchNavigatorPreloadPromise: Promise<BranchNavigatorComponentType> | null = null;
let resolvedBranchNavigator: BranchNavigatorComponentType | null = null;

export function preloadBranchNavigator(): Promise<BranchNavigatorComponentType> {
  if (!branchNavigatorPreloadPromise) {
    branchNavigatorPreloadPromise = import("../BranchNavigator")
      .then((module) => {
        resolvedBranchNavigator = module.BranchNavigator;
        return module.BranchNavigator;
      })
      .catch((err) => {
        branchNavigatorPreloadPromise = null;
        throw err;
      });
  }
  return branchNavigatorPreloadPromise;
}

export function getResolvedBranchNavigator(): BranchNavigatorComponentType | null {
  return resolvedBranchNavigator;
}

export const BranchNavigator = createFastDynamicComponent(
  preloadBranchNavigator,
  getResolvedBranchNavigator,
);

type AgentSessionPanelComponentType = typeof import("../AgentSessionPanel").AgentSessionPanel;
let agentSessionPanelPreloadPromise: Promise<AgentSessionPanelComponentType> | null = null;
let resolvedAgentSessionPanel: AgentSessionPanelComponentType | null = null;

export function preloadAgentSessionPanel(): Promise<AgentSessionPanelComponentType> {
  if (!agentSessionPanelPreloadPromise) {
    agentSessionPanelPreloadPromise = import("../AgentSessionPanel")
      .then((module) => {
        resolvedAgentSessionPanel = module.AgentSessionPanel;
        return module.AgentSessionPanel;
      })
      .catch((err) => {
        agentSessionPanelPreloadPromise = null;
        throw err;
      });
  }
  return agentSessionPanelPreloadPromise;
}

export function getResolvedAgentSessionPanel(): AgentSessionPanelComponentType | null {
  return resolvedAgentSessionPanel;
}

export const AgentSessionPanel = createFastDynamicComponent(
  preloadAgentSessionPanel,
  getResolvedAgentSessionPanel,
);

export const CodexSubagentsPanel = dynamic(() => import("../CodexSubagentsPanel").then((module) => module.CodexSubagentsPanel), {
  ssr: false,
});

export const ArtifactCanvasDrawer = dynamic(() => import("../ArtifactCanvasDrawer").then((module) => module.ArtifactCanvasDrawer), {
  ssr: false,
});

type SwarmPanelComponentType = typeof import("../SwarmPanel").SwarmPanel;
let swarmPanelPreloadPromise: Promise<SwarmPanelComponentType> | null = null;
let resolvedSwarmPanel: SwarmPanelComponentType | null = null;

export function preloadSwarmPanel(): Promise<SwarmPanelComponentType> {
  if (!swarmPanelPreloadPromise) {
    swarmPanelPreloadPromise = import("../SwarmPanel")
      .then((module) => {
        resolvedSwarmPanel = module.SwarmPanel;
        return module.SwarmPanel;
      })
      .catch((err) => {
        swarmPanelPreloadPromise = null;
        throw err;
      });
  }
  return swarmPanelPreloadPromise;
}

export function getResolvedSwarmPanel(): SwarmPanelComponentType | null {
  return resolvedSwarmPanel;
}

export const SwarmPanel = createFastDynamicComponent(
  preloadSwarmPanel,
  getResolvedSwarmPanel,
);

export const SubagentWorkPanel = dynamic(() => import("../SubagentWorkPanel").then((module) => module.SubagentWorkPanel), {
  ssr: false,
});

export const PhoneScreenPanel = dynamic(() => import("../PhoneScreenPanel").then((module) => module.PhoneScreenPanel), {
  ssr: false,
});

type UnifiedTasksPopoverComponentType = typeof import("./UnifiedTasksPopover").UnifiedTasksPopover;
let unifiedTasksPopoverPreloadPromise: Promise<UnifiedTasksPopoverComponentType> | null = null;
let resolvedUnifiedTasksPopover: UnifiedTasksPopoverComponentType | null = null;

export function preloadUnifiedTasksPopover(): Promise<UnifiedTasksPopoverComponentType> {
  if (!unifiedTasksPopoverPreloadPromise) {
    unifiedTasksPopoverPreloadPromise = import("./UnifiedTasksPopover")
      .then((module) => {
        resolvedUnifiedTasksPopover = module.UnifiedTasksPopover;
        return module.UnifiedTasksPopover;
      })
      .catch((err) => {
        unifiedTasksPopoverPreloadPromise = null;
        throw err;
      });
  }
  return unifiedTasksPopoverPreloadPromise;
}

export function getResolvedUnifiedTasksPopover(): UnifiedTasksPopoverComponentType | null {
  return resolvedUnifiedTasksPopover;
}

export const UnifiedTasksPopover = createFastDynamicComponent(
  preloadUnifiedTasksPopover,
  getResolvedUnifiedTasksPopover,
);

type CheckpointRollbackModalComponentType = typeof import("../CheckpointRollbackModal").CheckpointRollbackModal;
let checkpointModalPreloadPromise: Promise<CheckpointRollbackModalComponentType> | null = null;
let resolvedCheckpointRollbackModal: CheckpointRollbackModalComponentType | null = null;

export function preloadCheckpointRollbackModal(): Promise<CheckpointRollbackModalComponentType> {
  if (!checkpointModalPreloadPromise) {
    checkpointModalPreloadPromise = import("../CheckpointRollbackModal")
      .then((module) => {
        resolvedCheckpointRollbackModal = module.CheckpointRollbackModal;
        return module.CheckpointRollbackModal;
      })
      .catch((err) => {
        checkpointModalPreloadPromise = null;
        throw err;
      });
  }
  return checkpointModalPreloadPromise;
}

export function getResolvedCheckpointRollbackModal(): CheckpointRollbackModalComponentType | null {
  return resolvedCheckpointRollbackModal;
}

export const CheckpointRollbackModal = createFastDynamicComponent(
  preloadCheckpointRollbackModal,
  getResolvedCheckpointRollbackModal,
);

type GitMultiDiffModalComponentType = typeof import("../GitMultiDiffModal").GitMultiDiffModal;
let gitMultiDiffModalPreloadPromise: Promise<GitMultiDiffModalComponentType> | null = null;
let resolvedGitMultiDiffModal: GitMultiDiffModalComponentType | null = null;

export function preloadGitMultiDiffModal(): Promise<GitMultiDiffModalComponentType> {
  if (!gitMultiDiffModalPreloadPromise) {
    gitMultiDiffModalPreloadPromise = import("../GitMultiDiffModal")
      .then((module) => {
        resolvedGitMultiDiffModal = module.GitMultiDiffModal;
        return module.GitMultiDiffModal;
      })
      .catch((err) => {
        gitMultiDiffModalPreloadPromise = null;
        throw err;
      });
  }
  return gitMultiDiffModalPreloadPromise;
}

export function getResolvedGitMultiDiffModal(): GitMultiDiffModalComponentType | null {
  return resolvedGitMultiDiffModal;
}

export const GitMultiDiffModal = createFastDynamicComponent(
  preloadGitMultiDiffModal,
  getResolvedGitMultiDiffModal,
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

export const AccountPermissionsModal = createFastDynamicComponent(
  preloadAccountPermissionsModal,
  getResolvedAccountPermissionsModal,
);
