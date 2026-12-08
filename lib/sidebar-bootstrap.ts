import type { SessionInfo } from "./types";
import type { EnhancementStateReadResult } from "./enhancement-state-store.cjs";

export interface ExecutionEngineBootSnapshot {
  defaultEngine: "pi" | "codex";
  codexEnabled: boolean;
  selectedConnectionId: string | null;
  connections: Array<{ id: string; enabled: boolean }>;
}

export interface WebUserBootSnapshot {
  authEnabled: boolean;
  canManage: boolean;
  currentUser: {
    id: string;
    username: string;
    displayName: string;
    role: "admin" | "member";
    effectivePermissions?: {
      permissions?: Partial<import("./web-permissions").WebUserFeaturePermissions>;
    };
  } | null;
}

export interface ShellBootSnapshot {
  runtimeVersion: string;
  hiddenProjects: import("./hidden-projects").HiddenProject[];
  homeDir?: string;
  openInExplorer: {
    supported: boolean;
    reason: string | null;
    platform: string;
  };
  browserTitle?: {
    version: number;
    revision: number;
    title: string;
    customTitle: string;
    appearance: import("./browser-tab-appearance").BrowserTabAppearance | null;
  };
  safetyPolicyMode?: import("./tool-safety-policy").ToolSafetyMode;
  initialModelNames?: Record<string, string>;
}

export interface SidebarBootstrap {
  renderedAt: number;
  sessions: SessionInfo[];
  sessionListVersion: number;
  runningSessionIds: string[];
  completionNotificationSuppressedSessionIds: string[];
  decorations: EnhancementStateReadResult | null;
  executionEngineBoot?: ExecutionEngineBootSnapshot;
  webUserBoot?: WebUserBootSnapshot;
  shellBoot?: ShellBootSnapshot;
}
