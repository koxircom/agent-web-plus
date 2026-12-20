"use client";

import type { SettingsSection } from "@/lib/settings-navigation";
import {
  prefetchModelsTabData,
  prefetchPluginsTabData,
  prefetchSkillsTabData,
} from "@/lib/settings-tab-prefetch";
import { preloadSettingsPanel } from "./app-shell/AppShellDynamicPanels";

export const loadModelsConfig = () => import("./ModelsConfig").then((module) => module.ModelsConfig);
export const loadSkillsConfig = () => import("./SkillsConfig").then((module) => module.SkillsConfig);
export const loadAgentsConfig = () => import("./AgentsConfig").then((module) => module.AgentsConfig);
export const loadPluginsConfig = () => import("./PluginsConfig").then((module) => module.PluginsConfig);
export const loadMcpConfig = () => import("./McpConfig").then((module) => module.McpConfig);
export const loadExecutionEngineSettings = () => import("./ExecutionEngineSettings").then((module) => module.ExecutionEngineSettings);
export const loadCollaborationSettings = () => import("./CollaborationSettings").then((module) => module.CollaborationSettings);
export const loadLearningSettings = () => import("./LearningSettings").then((module) => module.LearningSettings);
export const loadUsersSettings = () => import("./settings/UsersSettingsPanel").then((module) => module.UsersSettingsPanel);
export const loadLspPolicySection = () => import("./settings/LspPolicySection").then((module) => module.LspPolicySection);

const sectionLoaders = {
  models: loadModelsConfig,
  skills: loadSkillsConfig,
  agents: loadAgentsConfig,
  plugins: loadPluginsConfig,
  mcp: loadMcpConfig,
  "execution-engine": loadExecutionEngineSettings,
  collaboration: loadCollaborationSettings,
  learning: loadLearningSettings,
};

export function preloadSettingsSection(section: SettingsSection, cwd?: string | null, prefetchData = false) {
  const loader = sectionLoaders[section as keyof typeof sectionLoaders];
  void preloadSettingsPanel().catch(() => {});
  if (loader) void loader().catch(() => {});
  if (!prefetchData) return;
  if (section === "models") prefetchModelsTabData(cwd);
  else if (section === "plugins") prefetchPluginsTabData(cwd);
  else if (section === "skills") prefetchSkillsTabData(cwd);
}

export function SettingsSectionIcon({ section, size = 16, strokeWidth = 1.8 }: { section: SettingsSection; size?: number; strokeWidth?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    className: "settings-section-icon",
  };

  if (section === "help") return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4M12 16h.01" /></svg>;
  if (section === "general") return <svg {...common}><path d="M20 7h-9M14 17H5" /><circle cx="7" cy="7" r="3" /><circle cx="17" cy="17" r="3" /></svg>;
  if (section === "browser-tab") return <svg {...common}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M7 6.5h.01M10 6.5h.01" /></svg>;
  if (section === "models") return <svg {...common}><rect x="4" y="4" width="16" height="16" rx="2" /><rect x="9" y="9" width="6" height="6" /><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 15h3M1 9h3M1 15h3" /></svg>;
  if (section === "skills") return <svg {...common}><path d="m12 2-10 5 10 5 10-5-10-5Z" /><path d="m2 12 10 5 10-5M2 17l10 5 10-5" /></svg>;
  if (section === "agents") return <svg {...common} className="settings-section-icon is-agent"><rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" /></svg>;
  if (section === "plugins") return <svg {...common}><path d="M9 7V2M15 7V2M6 13V8a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v5a6 6 0 0 1-12 0ZM12 19v3" /></svg>;
  if (section === "mcp") return <svg {...common}><rect x="3" y="3" width="18" height="7" rx="2" /><rect x="3" y="14" width="18" height="7" rx="2" /><path d="M7 6.5h.01M7 17.5h.01M11 6.5h6M11 17.5h6" /></svg>;
  if (section === "execution-engine") return <svg {...common}><rect x="3" y="4" width="7" height="6" rx="1.5" /><rect x="14" y="14" width="7" height="6" rx="1.5" /><path d="M10 7h3a2 2 0 0 1 2 2v5M14 17h-3a2 2 0 0 1-2-2v-5" /></svg>;
  if (section === "collaboration") return <svg {...common}><path d="M17 3v4a2 2 0 0 1-2 2H5M9 5 5 9l4 4M7 21v-4a2 2 0 0 1 2-2h10M15 19l4-4-4-4" /></svg>;
  if (section === "learning") return <svg {...common}><path d="M12 3 2 8l10 5 10-5-10-5Z" /><path d="M6 10.5V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-5.5" /><path d="M22 8v6" /></svg>;
  if (section === "enhancements") return <svg {...common}><path d="M12 2v4m0 12v4M2 12h4m12 0h4m-3.5-6.5 2.5-2.5m-15 15 2.5-2.5m0-10-2.5-2.5m15 15-2.5-2.5" /><circle cx="12" cy="12" r="2.5" /></svg>;
  if (section === "notifications") return <svg {...common}><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>;
  if (section === "archived") return <svg {...common}><rect width="20" height="5" x="2" y="3" rx="1" /><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" /><path d="M10 12h4" /></svg>;
  if (section === "usage") return <svg {...common}><path d="M3 3v18h18" /><path d="m19 9-5 5-4-4-3 3" /></svg>;
  if (section === "tags") return <svg {...common}><path d="m12 2 8 8-9.5 9.5a2.12 2.12 0 0 1-3 0l-5-5a2.12 2.12 0 0 1 0-3L12 2Z" /><circle cx="16" cy="6" r="1.5" /></svg>;
  return <svg {...common}><circle cx="12" cy="12" r="9" /></svg>;
}
