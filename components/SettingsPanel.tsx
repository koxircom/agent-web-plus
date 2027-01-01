"use client";

import {
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  useCallback,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import dynamic from "next/dynamic";
import { useI18n } from "@/hooks/useI18n";
import { useTheme } from "@/hooks/useTheme";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useLiquidGlassMenu } from "@/hooks/useLiquidGlassMenu";
import { THEME_OPTIONS } from "@/lib/theme";
import { hasEngineCapability, type ExecutionEngine } from "@/lib/execution-engine-capabilities";
import { ThemeIcon } from "./ThemeIcon";
import {
  CHAT_CONTENT_WIDTH_DEFAULT,
  CHAT_CONTENT_WIDTH_MAX,
  CHAT_CONTENT_WIDTH_MIN,
  CHAT_CONTENT_FONT_SIZE_DEFAULT,
  CHAT_CONTENT_FONT_SIZE_MAX,
  CHAT_CONTENT_FONT_SIZE_MIN,
  useChatAppearance,
} from "@/hooks/useChatAppearance";
import { HelpSettings } from "./HelpSettings";
import { BrowserTabSettings } from "./BrowserTabSettings";
import { sendAgentCommand } from "@/lib/agent-client";
import type { ProjectTrustStatus, ToolSettingsResponse } from "@/lib/api-types";
import {
  setLastSettingsSection,
  type SettingsSection,
} from "@/lib/settings-navigation";
import {
  isThinkingExpandedByDefault,
  setThinkingExpandedByDefault,
} from "@/lib/thinking-expansion-preference";
import { setupPushSubscription } from "@/lib/push-client";
import { ConfigButton, ConfigSwitch } from "./SettingsUi";
import { HttpProxyForm } from "./HttpProxyForm";
import { SETTINGS_BUILTIN_TOOLS } from "@/lib/tool-presets";
import { NOTICE_SETTING_KEYS, type NoticeSettingKey, type NoticeSettings } from "@/lib/transcript-notices";
import { SettingsGroup } from "./SettingsGroup";
import {
  readInitialSettingsLayout,
  saveSidebarWidth,
  saveSidebarCollapsed,
  saveDialogSize,
  clampSidebarWidth,
  clampDialogSize,
  SETTINGS_SIDEBAR_WIDTH_DEFAULT,
  SETTINGS_SIDEBAR_WIDTH_MIN,
  SETTINGS_SIDEBAR_WIDTH_MAX,
  SETTINGS_SIDEBAR_WIDTH_COLLAPSED,
  SETTINGS_DIALOG_WIDTH_DEFAULT,
  SETTINGS_DIALOG_HEIGHT_DEFAULT,
  SETTINGS_DIALOG_WIDTH_MIN,
  SETTINGS_DIALOG_HEIGHT_MIN,
  type SettingsLayoutState,
  type SettingsDialogSize,
} from "@/lib/settings-layout";
import {
  settingsExtensionRegistry,
  LEGACY_SETTINGS_EXTENSIONS,
  isExtensionEnabled,
  isSettingsPluginEnabled,
} from "@/lib/settings-extensions";
import { CodexArchivedPanel } from "./CodexArchivedPanel";
import { GeneralMaintenanceSection } from "./settings/GeneralMaintenanceSection";
import { ChangePasswordForm } from "./settings/ChangePasswordForm";
import { NotificationsSettingsPanel } from "./settings/NotificationsSettingsPanel";
import { TagsSettingsPanel } from "./settings/TagsSettingsPanel";
import { UsageDashboardTab } from "./settings/UsageDashboardTab";
import { focusModalPanel, listenForPanelEscape } from "@/lib/stacked-dialog";
import { useWebUserCapabilities } from "@/hooks/useWebUserCapabilities";
import {
  loadModelsConfig,
  loadSkillsConfig,
  loadAgentsConfig,
  loadPluginsConfig,
  loadMcpConfig,
  loadExecutionEngineSettings,
  loadCollaborationSettings,
  warmCollaborationSettings,
  loadLearningSettings,
  loadUsersSettings,
  loadLspPolicySection,
  loadOmpCapabilitiesSection,
  loadEnhancementsSettingsTab,
  loadPiArchivedSessionsTab,
  getResolvedSettingsSectionComponent,
  preloadSettingsSection,
  SettingsSectionIcon,
} from "./SettingsSectionMeta";
import { createFastDynamicComponent } from "./app-shell/AppShellDynamicPanels";
import {
  invalidateSettingsPrefetch,
  prefetchAgentsTabData,
  prefetchArchivedTabData,
  prefetchCollaborationTabData,
  prefetchExecutionEngineTabData,
  prefetchMcpTabData,
  prefetchModelsTabData,
  prefetchPluginsTabData,
  prefetchSkillsTabData,
  readCachedSettingsJson,
  writeCachedSettingsJson,
} from "@/lib/settings-tab-prefetch";

function SettingsSectionLoading({ section, error, retry }: {
  section: SettingsSection;
  error?: Error | null;
  retry?: () => void;
}) {
  const { t } = useI18n();
  const labels = {
    models: t("common.models"),
    skills: t("common.skills"),
    agents: t("common.agents"),
    plugins: t("common.plugins"),
    mcp: t("settings.mcp"),
    "execution-engine": t("settings.executionEngine"),
    collaboration: t("settings.collaboration"),
    notifications: t("settings.notifications"),
    tags: t("settings.tags"),
  };
  return (
    <div className="settings-section-loading" role={error ? "alert" : "status"} aria-busy={!error}>
      <h2>{labels[section as keyof typeof labels]}</h2>
      <p>{error ? t("settings.loadSectionFailed") : t("i18n.loading")}</p>
      {error ? <ConfigButton onClick={retry}>{t("settings.retryLoad")}</ConfigButton> : (
        <div className="settings-loading-skeleton" aria-hidden="true">
          <div /><div /><div />
        </div>
      )}
    </div>
  );
}

const ModelsConfig = createFastDynamicComponent(
  loadModelsConfig,
  () => getResolvedSettingsSectionComponent("models"),
  (props) => <SettingsSectionLoading section="models" {...props} />,
);
const SkillsConfig = createFastDynamicComponent(
  loadSkillsConfig,
  () => getResolvedSettingsSectionComponent("skills"),
  (props) => <SettingsSectionLoading section="skills" {...props} />,
);
const AgentsConfig = createFastDynamicComponent(
  loadAgentsConfig,
  () => getResolvedSettingsSectionComponent("agents"),
  (props) => <SettingsSectionLoading section="agents" {...props} />,
);
const PluginsConfig = createFastDynamicComponent(
  loadPluginsConfig,
  () => getResolvedSettingsSectionComponent("plugins"),
  (props) => <SettingsSectionLoading section="plugins" {...props} />,
);
const McpConfig = createFastDynamicComponent(
  loadMcpConfig,
  () => getResolvedSettingsSectionComponent("mcp"),
  (props) => <SettingsSectionLoading section="mcp" {...props} />,
);
const ExecutionEngineSettings = createFastDynamicComponent(
  loadExecutionEngineSettings,
  () => getResolvedSettingsSectionComponent("execution-engine"),
  (props) => <SettingsSectionLoading section="execution-engine" {...props} />,
);
const CollaborationSettings = createFastDynamicComponent(
  warmCollaborationSettings,
  () => getResolvedSettingsSectionComponent("collaboration"),
  (props) => <SettingsSectionLoading section="collaboration" {...props} />,
);
const LearningSettings = createFastDynamicComponent(
  loadLearningSettings,
  () => getResolvedSettingsSectionComponent("learning"),
  (props) => <SettingsSectionLoading section="learning" {...props} />,
);
const UsersSettingsPanel = dynamic(loadUsersSettings, { ssr: false });
const LspPolicySection = dynamic(loadLspPolicySection, { ssr: false });
const OmpCapabilitiesSection = dynamic(loadOmpCapabilitiesSection, { ssr: false });
const EnhancementsSettingsTab = createFastDynamicComponent(
  loadEnhancementsSettingsTab,
  () => getResolvedSettingsSectionComponent("enhancements"),
);
const PiArchivedSessionsTab = createFastDynamicComponent(
  loadPiArchivedSessionsTab,
  () => getResolvedSettingsSectionComponent("archived"),
);


interface Props {
  browserTabContext?: { cwd: string | null; engine: ExecutionEngine };
  resolveReturnFocus?: (opener: Element) => Element | null;
  cwd: string | null;
  sessionId: string | null;
  initialSection: SettingsSection;
  onClose: () => void;
  onSessionReloaded: () => void;
  quoteSelectionEnabled: boolean;
  onQuoteSelectionChange: (enabled: boolean) => void;
  explorerVisible: boolean;
  onExplorerVisibilityChange: (visible: boolean) => void;
  topbarGitVisible?: boolean;
  onTopbarGitVisibilityChange?: (visible: boolean) => void;
  /** The page's trust status for `cwd`; Settings › MCP reloads when it changes. */
  projectTrust?: ProjectTrustStatus | null;
  /** Opens the page's trust dialog for `cwd`. */
  onOpenTrustDialog?: () => void;
  /** Settings › MCP changed `cwd`'s project trust. */
  onProjectTrustChanged?: (cwd: string, status: ProjectTrustStatus) => void;
}

interface NavGroupDef {
  id: "general" | "agent" | "data";
  titleKey: string;
  sectionIds: readonly SettingsSection[];
}

const SETTINGS_NAV_GROUPS: readonly NavGroupDef[] = [
  {
    id: "general",
    titleKey: "settings.groupGeneral",
    sectionIds: ["general", "browser-tab", "notifications", "help"],
  },
  {
    id: "agent",
    titleKey: "settings.groupAgents",
    sectionIds: ["models", "skills", "agents", "plugins", "mcp", "execution-engine", "collaboration", "learning", "enhancements"],
  },
  {
    id: "data",
    titleKey: "settings.groupData",
    sectionIds: ["usage", "archived", "tags"],
  },
];

function SettingsRow({
  label,
  description,
  htmlFor,
  className,
  isSwitch = false,
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  htmlFor?: string;
  className?: string;
  isSwitch?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`settings-row${isSwitch ? " is-switch-row" : ""}${className ? ` ${className}` : ""}`}>
      <div className="settings-row-info">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="settings-row-label">{label}</label>
        ) : (
          <span className="settings-row-label">{label}</span>
        )}
        {description ? <div className="settings-row-description">{description}</div> : null}
      </div>
      <div className="settings-row-control">
        {children}
      </div>
    </div>
  );
}

interface SettingsHostContextProps {
  active?: boolean;
  onClose: () => void;
  activateSection: (id: string) => boolean;
  availableSections: readonly string[];
  cwd: string | null;
  sessionId: string | null;
}

function MaintenanceHost(_props: SettingsHostContextProps) {
  return <GeneralMaintenanceSection />;
}

const subscribeSettingsPreferences = (listener: () => void) =>
  settingsExtensionRegistry.subscribePreferences(listener);
const readDashboardPreference = () => isSettingsPluginEnabled("general-settings-dashboard");

type QueueMode = "one-at-a-time" | "all";
type QueueModes = { steeringMode: QueueMode; followUpMode: QueueMode };
const QUEUE_MODE_SETTINGS = [
  ["steeringMode", "settings.steeringMode"],
  ["followUpMode", "settings.followUpMode"],
] as const;
const QUEUE_MODES = [
  ["one-at-a-time", "settings.queueModeOneAtATime"],
  ["all", "settings.queueModeAll"],
] as const;
const MEMBER_ALLOWED_SETTINGS_SECTIONS = new Set<string>(["general", "help", "tags", "archived", "usage"]);

function GeneralSettings({
  explorerVisible,
  onExplorerVisibilityChange,
  topbarGitVisible = false,
  onTopbarGitVisibilityChange,
  sessionId,
  onSessionReloaded,
  quoteSelectionEnabled,
  onQuoteSelectionChange,
  onClose,
  activateSection,
  availableSections,
  cwd,
}: Pick<Props, "sessionId" | "onSessionReloaded" | "quoteSelectionEnabled" | "onQuoteSelectionChange" | "explorerVisible" | "onExplorerVisibilityChange" | "topbarGitVisible" | "onTopbarGitVisibilityChange"> & {
  onClose: () => void;
  activateSection: (id: string) => boolean;
  availableSections: readonly string[];
  cwd: string | null;
}) {
  const { locale, setLocale, supportedLocales, t } = useI18n();
  const webUserCaps = useWebUserCapabilities();
  const showAdminSettings = webUserCaps.loaded && webUserCaps.canManage;
  const { preference, setThemePreference } = useTheme();
  const dashboardEnabled = useSyncExternalStore(
    subscribeSettingsPreferences, readDashboardPreference, readDashboardPreference,
  );
  const { width: chatContentWidth, setWidth: setChatContentWidth, fontSize, setFontSize } = useChatAppearance();
  const [shellSettings, setShellSettings] = useState<ToolSettingsResponse | null>(() =>
    readCachedSettingsJson<ToolSettingsResponse>("/api/tools/settings"),
  );
  const [shellSaving, setShellSaving] = useState(false);
  const [shellError, setShellError] = useState<string | null>(null);
  const [builtinToolsSaving, setBuiltinToolsSaving] = useState(false);
  const [builtinToolsError, setBuiltinToolsError] = useState<string | null>(null);
  const [notices, setNotices] = useState<NoticeSettings | null>(() =>
    readCachedSettingsJson<{ notices?: NoticeSettings }>("/api/notices")?.notices ?? null,
  );
  const [noticeSaving, setNoticeSaving] = useState<NoticeSettingKey | null>(null);
  const [noticesError, setNoticesError] = useState<string | null>(null);
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  const [pushRegistering, setPushRegistering] = useState(false);
  const [pushStatus, setPushStatus] = useState<{ kind: "ok" | "error"; message: string } | null>(null);
  const [initialWebAuth] = useState(() =>
    readCachedSettingsJson<{
      enabled?: boolean;
      user?: {
        username: string;
        displayName: string;
        role: "admin" | "member";
        isLegacyAdmin?: boolean;
      } | null;
    }>("/api/web-auth"),
  );
  const [webAuthEnabled, setWebAuthEnabled] = useState(() => initialWebAuth?.enabled === true);
  const [webAuthUser, setWebAuthUser] = useState<{
    username: string;
    displayName: string;
    role: "admin" | "member";
    isLegacyAdmin?: boolean;
  } | null>(() => initialWebAuth?.user ?? null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const [queueModes, setQueueModes] = useState<QueueModes | null>(() => {
    const hit = readCachedSettingsJson<QueueModes>("/api/queue-modes");
    return hit ? { steeringMode: hit.steeringMode, followUpMode: hit.followUpMode } : null;
  });
  const [queueModesSaving, setQueueModesSaving] = useState(false);
  const [queueModesError, setQueueModesError] = useState<string | null>(null);

  useEffect(() => {
    setThinkingExpanded(isThinkingExpandedByDefault());
    void fetch("/api/web-auth")
      .then((response) => response.ok ? response.json() : null)
      .then((data: {
        enabled?: boolean;
        user?: {
          username: string;
          displayName: string;
          role: "admin" | "member";
          isLegacyAdmin?: boolean;
        } | null;
      } | null) => {
        if (data) writeCachedSettingsJson("/api/web-auth", data);
        setWebAuthEnabled(data?.enabled === true);
        setWebAuthUser(data?.user ?? null);
      })
      .catch(() => {});
  }, []);

  const logOut = async () => {
    setLoggingOut(true);
    setLogoutError("");
    try {
      invalidateSettingsPrefetch();
      const response = await fetch("/api/web-auth", { method: "DELETE" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      window.location.replace("/login");
    } catch {
      setLogoutError(t("auth.logoutFailed"));
    } finally {
      setLoggingOut(false);
    }
  };

  useEffect(() => {
    if (!showAdminSettings) return;
    let cancelled = false;
    void fetch("/api/tools/settings")
      .then(async (response) => {
        const data = await response.json() as ToolSettingsResponse & { error?: string };
        if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
        writeCachedSettingsJson("/api/tools/settings", data);
        if (!cancelled) setShellSettings(data);
      })
      .catch((cause) => {
        if (!cancelled) setShellError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => { cancelled = true; };
  }, [showAdminSettings]);

  useEffect(() => {
    if (!showAdminSettings) return;
    let cancelled = false;
    void fetch("/api/queue-modes")
      .then(async (response) => {
        const data = await response.json() as QueueModes & { error?: string };
        if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
        writeCachedSettingsJson("/api/queue-modes", data);
        if (!cancelled) setQueueModes({ steeringMode: data.steeringMode, followUpMode: data.followUpMode });
      })
      .catch((cause) => {
        if (!cancelled) setQueueModesError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => { cancelled = true; };
  }, [showAdminSettings]);

  useEffect(() => {
    if (!showAdminSettings) return;
    let cancelled = false;
    void fetch("/api/notices")
      .then(async (response) => {
        const data = await response.json() as { notices?: NoticeSettings; error?: string };
        if (!response.ok || !data.notices) throw new Error(data.error ?? `HTTP ${response.status}`);
        writeCachedSettingsJson("/api/notices", data);
        if (!cancelled) setNotices(data.notices);
      })
      .catch((cause) => {
        if (!cancelled) setNoticesError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => { cancelled = true; };
  }, [showAdminSettings]);

  const toggleNotice = async (key: NoticeSettingKey, shown: boolean) => {
    setNoticeSaving(key);
    setNoticesError(null);
    try {
      const response = await fetch("/api/notices", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, shown }),
      });
      const data = await response.json() as { notices?: NoticeSettings; error?: string };
      if (!response.ok || !data.notices) throw new Error(data.error ?? `HTTP ${response.status}`);
      setNotices(data.notices);
      if (sessionId && hasEngineCapability(sessionId, "supportsReload")) onSessionReloaded();
    } catch (cause) {
      setNoticesError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setNoticeSaving(null);
    }
  };

  const toggleBuiltinTool = async (name: string, enabled: boolean) => {
    if (!shellSettings || !Array.isArray(shellSettings.builtinTools)) return;
    setBuiltinToolsSaving(true);
    setBuiltinToolsError(null);
    try {
      const builtinTools = enabled
        ? [...shellSettings.builtinTools, name]
        : shellSettings.builtinTools.filter((tool) => tool !== name);
      const response = await fetch("/api/tools/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ builtinTools }),
      });
      const data = await response.json() as ToolSettingsResponse & { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
      setShellSettings(data);
    } catch (cause) {
      setBuiltinToolsError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBuiltinToolsSaving(false);
    }
  };

  const chooseQueueMode = async (key: keyof QueueModes, mode: QueueMode) => {
    setQueueModesSaving(true);
    setQueueModesError(null);
    try {
      const response = await fetch("/api/queue-modes", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: mode }),
      });
      const data = await response.json() as QueueModes & { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
      setQueueModes({ steeringMode: data.steeringMode, followUpMode: data.followUpMode });
    } catch (cause) {
      setQueueModesError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setQueueModesSaving(false);
    }
  };

  const togglePowerShell = async (enabled: boolean) => {
    setShellSaving(true);
    setShellError(null);
    try {
      const response = await fetch("/api/tools/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      const data = await response.json() as ToolSettingsResponse & { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
      setShellSettings(data);
      if (sessionId && hasEngineCapability(sessionId, "supportsReload")) {
        await sendAgentCommand(sessionId, { type: "reload" });
        onSessionReloaded();
      }
    } catch (cause) {
      setShellError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setShellSaving(false);
    }
  };

  const registerPush = async () => {
    if (pushRegistering) return;
    setPushRegistering(true);
    setPushStatus(null);
    try {
      if (typeof window === "undefined" || !("Notification" in window)) {
        throw new Error("unsupported or not permitted");
      }
      const permission = Notification.permission === "default"
        ? await Notification.requestPermission()
        : Notification.permission;
      if (permission !== "granted") throw new Error("unsupported or not permitted");
      const ok = await setupPushSubscription(locale);
      if (!ok) throw new Error("unsupported or not permitted");
      setPushStatus({ kind: "ok", message: t("settings.pushRegistered") });
    } catch (cause) {
      setPushStatus({ kind: "error", message: `${t("settings.pushRegisterFailed")} ${cause instanceof Error ? cause.message : String(cause)}` });
    } finally {
      setPushRegistering(false);
    }
  };

  return (
    <div className={`settings-general${dashboardEnabled ? " settings-general-dashboard" : ""}`}>
      <h2 className="settings-general-title">{t("settings.general")}</h2>

      {/* 常规设置卡片 */}
      <SettingsGroup divided={false} className="settings-general-section settings-card" data-settings-area="appearance">
        <div className="settings-card-header">
          <h3 className="settings-card-title">{t("settings.appearanceAndLanguage")}</h3>
        </div>
        <div className="settings-card-body">
          {/* 原生语言选择 */}
          <SettingsRow
            label={t("common.language")}
            description={t("settings.languageDescription")}
            htmlFor="settings-language-select"
            className="settings-language-row"
          >
            <select
              id="settings-language-select"
              className="settings-select settings-language-select"
              value={locale}
              onChange={(event) => setLocale(event.target.value as typeof locale)}
              aria-label={t("common.language")}
            >
              {supportedLocales.map((plugin) => (
                <option key={plugin.id} value={plugin.id}>
                  {plugin.label} ({plugin.id})
                </option>
              ))}
            </select>
          </SettingsRow>

          {/* Native theme preference; swatches share the existing CSS token definitions. */}
          <SettingsRow
            label={t("settings.appearance")}
            description={t("settings.appearanceDescription")}
            className="settings-appearance-row"
          >
            <div role="radiogroup" aria-label={t("settings.appearance")} className="settings-theme-options">
              {THEME_OPTIONS.map((option) => {
                const selected = preference === option.id;
                return (
                  <label
                    key={option.id}
                    className="settings-theme-option"
                  >
                    <input
                      type="radio"
                      name="theme"
                      value={option.id}
                      checked={selected}
                      onChange={() => setThemePreference(option.id)}
                      className="sr-only"
                    />
                    <span className="settings-theme-swatch" data-theme={option.id === "auto" ? undefined : option.id} aria-hidden="true">
                      <span className="settings-theme-swatch-sidebar" />
                      <span className="settings-theme-swatch-surface" />
                    </span>
                    <span className="settings-theme-option-caption">
                      <ThemeIcon preference={option.id} size={14} />
                      <span className="settings-theme-option-label">{t(option.label)}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </SettingsRow>

          <SettingsRow label={t("settings.showFileExplorer")} isSwitch>
            <ConfigSwitch checked={explorerVisible} label={t("settings.showFileExplorer")} onChange={onExplorerVisibilityChange} />
          </SettingsRow>

          <SettingsRow label={t("settings.showTopbarGitDelivery")} isSwitch>
            <ConfigSwitch
              checked={Boolean(topbarGitVisible)}
              label={t("settings.showTopbarGitDelivery")}
              onChange={(checked) => onTopbarGitVisibilityChange?.(checked)}
            />
          </SettingsRow>
        </div>
      </SettingsGroup>

      {/* 聊天设置卡片 */}
      <SettingsGroup divided={false} className="settings-general-section settings-card" data-settings-area="chat">
        <div className="settings-card-header">
          <h3 className="settings-card-title">{t("settings.chat")}</h3>
        </div>
        <div className="settings-chat-options">
          {/* 宽度滑块 */}
          <div className="settings-chat-option settings-row">
            <div className="settings-row-info">
              <label htmlFor="settings-chat-content-width" className="settings-row-label">
                {t("settings.chatContentWidth")}
              </label>
              <div className="settings-row-description">
                {t("settings.chatContentWidthDescription")}
              </div>
            </div>
            <div className="settings-row-control settings-chat-range-control">
              <div className="settings-chat-range-track">
                <output htmlFor="settings-chat-content-width">{chatContentWidth}px</output>
                <ConfigButton
                  variant="ghost"
                  size="small"
                  className="settings-chat-reset"
                  title={t("settings.resetChatContentWidth")}
                  aria-label={t("settings.resetChatContentWidth")}
                  disabled={chatContentWidth === CHAT_CONTENT_WIDTH_DEFAULT}
                  onClick={() => setChatContentWidth(CHAT_CONTENT_WIDTH_DEFAULT)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5" />
                  </svg>
                </ConfigButton>
              </div>
              <input
                id="settings-chat-content-width"
                type="range"
                min={CHAT_CONTENT_WIDTH_MIN}
                max={CHAT_CONTENT_WIDTH_MAX}
                step={10}
                value={chatContentWidth}
                onChange={(event) => setChatContentWidth(Number(event.target.value))}
              />
            </div>
          </div>

          {/* 字号滑块 */}
          <div className="settings-chat-option settings-row">
            <div className="settings-row-info">
              <label htmlFor="settings-chat-content-font-size" className="settings-row-label">
                {t("settings.chatContentFontSize")}
              </label>
            </div>
            <div className="settings-row-control settings-chat-range-control">
              <div
                data-font-size-preview="true"
                className="settings-font-size-preview"
                style={{
                  width: "100%",
                  boxSizing: "border-box",
                  padding: "10px 12px",
                  marginBottom: 8,
                  borderRadius: 10,
                  background: "rgba(255, 255, 255, 0.035)",
                  border: "1px solid rgba(255, 255, 255, 0.08)",
                  fontFamily: "var(--font-sans)",
                  fontSize: `${fontSize}px`,
                  lineHeight: 1.65,
                  letterSpacing: "-0.006em",
                  color: "var(--text)",
                  fontVariantNumeric: "tabular-nums",
                  overflowWrap: "break-word",
                }}
              >
                这是当前字号下的中文排版预览，搭配 English 与{" "}
                <code className="markdown-inline-code">code_sample</code>{" "}
                123.45。
              </div>
              <div className="settings-chat-range-track">
                <output htmlFor="settings-chat-content-font-size">{fontSize}px</output>
                <ConfigButton
                  variant="ghost"
                  size="small"
                  className="settings-chat-reset"
                  title={t("settings.resetChatContentFontSize")}
                  aria-label={t("settings.resetChatContentFontSize")}
                  disabled={fontSize === CHAT_CONTENT_FONT_SIZE_DEFAULT}
                  onClick={() => setFontSize(CHAT_CONTENT_FONT_SIZE_DEFAULT)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5" />
                  </svg>
                </ConfigButton>
              </div>
              <input
                id="settings-chat-content-font-size"
                type="range"
                min={CHAT_CONTENT_FONT_SIZE_MIN}
                max={CHAT_CONTENT_FONT_SIZE_MAX}
                step={1}
                value={fontSize}
                onChange={(event) => setFontSize(Number(event.target.value))}
              />
            </div>
          </div>

          {/* 展开思考 */}
          <div className="settings-chat-option settings-row is-switch-row">
            <div className="settings-row-info">
              <span className="settings-row-label">{t("settings.thinkingExpandedDefault")}</span>
              <div className="settings-row-description">{t("settings.thinkingDisplayDescription")}</div>
            </div>
            <div className="settings-row-control">
              <ConfigSwitch
                checked={thinkingExpanded}
                label={t("settings.thinkingExpandedDefault")}
                onChange={(enabled) => {
                  setThinkingExpandedByDefault(enabled);
                  setThinkingExpanded(enabled);
                }}
              />
            </div>
          </div>

          {/* 划词提问 */}
          <div className="settings-chat-option settings-row is-switch-row">
            <div className="settings-row-info">
              <span className="settings-row-label">{t("settings.quoteSelection")}</span>
            </div>
            <div className="settings-row-control">
              <ConfigSwitch
                checked={quoteSelectionEnabled}
                label={t("settings.quoteSelection")}
                onChange={onQuoteSelectionChange}
              />
            </div>
          </div>

          {showAdminSettings && QUEUE_MODE_SETTINGS.map(([key, heading]) => (
            <div key={key} className="settings-row" role="radiogroup" aria-label={t(heading)}>
              <div className="settings-row-info">
                <span className="settings-row-label">{t(heading)}</span>
              </div>
              <div className="settings-row-control">
                <div className="settings-send-mode-options">
                  {QUEUE_MODES.map(([mode, label]) => (
                    <label key={mode} className="settings-send-mode-option">
                      <input
                        type="radio"
                        name={key}
                        value={mode}
                        checked={queueModes?.[key] === mode}
                        disabled={queueModes === null || queueModesSaving}
                        onChange={() => void chooseQueueMode(key, mode)}
                        className="sr-only"
                      />
                      <span className="settings-send-mode-label">{t(label)}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          ))}
          {showAdminSettings && queueModesError && <p role="alert" className="settings-general-error">{queueModesError}</p>}
        </div>
      </SettingsGroup>

      {/* 系统权限卡片 */}
      <SettingsGroup divided={false} className="settings-general-section settings-card" data-settings-area="system">
        <div className="settings-card-header">
          <h3 className="settings-card-title">{t("settings.systemPermissions")}</h3>
        </div>
        <div className="settings-card-body">
          {shellSettings?.isWindows && showAdminSettings && (
            <div className="settings-row is-switch-row" data-settings-area="shell">
              <div className="settings-row-info">
                <span className="settings-row-label">{t("settings.shellTool")}</span>
                <div className="settings-row-description">{t("settings.shellToolDescription")}</div>
                {shellError && <p role="alert" className="settings-general-error">{shellError}</p>}
              </div>
              <div className="settings-row-control">
                <ConfigSwitch
                  checked={shellSettings.powerShellEnabled}
                  loading={shellSaving}
                  label={t("settings.usePowerShell")}
                  onChange={(enabled) => void togglePowerShell(enabled)}
                />
              </div>
            </div>
          )}

          <div className="settings-row" data-settings-area="push">
            <div className="settings-row-info">
              <span className="settings-row-label">{t("settings.pushPermission")}</span>
              <div className="settings-row-description">{t("settings.pushPermissionDescription")}</div>
              {pushStatus && (
                <p
                  role="status"
                  className="settings-general-error"
                  style={pushStatus.kind === "ok" ? { color: "var(--accent)" } : undefined}
                >
                  {pushStatus.message}
                </p>
              )}
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="config-button config-button-small config-button-secondary"
                disabled={pushRegistering}
                onClick={() => void registerPush()}
              >
                {pushRegistering ? t("settings.pushRegisterLoading") : t("settings.pushRegister")}
              </button>
            </div>
          </div>
        </div>
      </SettingsGroup>

      {/* 账号与密码卡片 */}
      {webAuthEnabled && (
        <SettingsGroup divided={false} className="settings-general-section settings-card" data-settings-area="account-security">
          <div className="settings-card-header settings-account-card-header">
            <h3 className="settings-card-title">{t("settings.accountSecurity")}</h3>
            {webAuthUser && (
              <span
                className="settings-account-identity-badge"
                title={`${webAuthUser.displayName} (@${webAuthUser.username})`}
              >
                {webAuthUser.displayName} · @{webAuthUser.username}
              </span>
            )}
          </div>
          <div className="settings-card-body">
            <div className="settings-password-block" data-settings-area="change-password">
              <div className="settings-row-info">
                <span className="settings-row-label">{t("auth.changePassword")}</span>
                <div className="settings-row-description">{t("auth.changePasswordDescription")}</div>
              </div>
              <ChangePasswordForm />
            </div>

            <div className="settings-row" data-settings-area="signout">
              <div className="settings-row-info">
                <span className="settings-row-label">{t("auth.logOut")}</span>
                {logoutError && <p role="alert" className="settings-general-error">{logoutError}</p>}
              </div>
              <div className="settings-row-control">
                <ConfigButton variant="secondary" disabled={loggingOut} onClick={() => void logOut()}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M10 17l5-5-5-5M15 12H3M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                  </svg>
                  {loggingOut ? t("auth.loggingOut") : t("auth.logOut")}
                </ConfigButton>
              </div>
            </div>
          </div>
        </SettingsGroup>
      )}

      {/* 内置工具粒度开关 */}
      {showAdminSettings && shellSettings && Array.isArray(shellSettings.builtinTools) && (
        <SettingsGroup divided={false} className="settings-general-section settings-card" data-settings-area="builtin-tools">
          <div className="settings-card-header">
            <h3 className="settings-card-title">{t("settings.builtinTools")}</h3>
            <p id="settings-builtin-tools-description" className="settings-general-description">{t("settings.builtinToolsDescription")}</p>
          </div>
          <div className="settings-card-body">
            <div className="settings-send-mode-options settings-builtin-tools" role="group" aria-label={t("settings.builtinTools")} aria-describedby="settings-builtin-tools-description">
              {SETTINGS_BUILTIN_TOOLS.map((name) => (
                <label key={name} className="settings-send-mode-option">
                  <input
                    type="checkbox"
                    checked={shellSettings.builtinTools.includes(name)}
                    disabled={builtinToolsSaving}
                    onChange={(event) => void toggleBuiltinTool(name, event.target.checked)}
                    className="sr-only"
                  />
                  <span className="settings-send-mode-label">{name === "bash" && shellSettings.powerShellEnabled ? "powershell" : name}</span>
                </label>
              ))}
            </div>
            {builtinToolsError && <p role="alert" className="settings-general-error">{builtinToolsError}</p>}
          </div>
        </SettingsGroup>
      )}

      {/* Pi 1.6.1+ 通知分类分组开关 */}
      {showAdminSettings && (
      <SettingsGroup divided={false} className="settings-general-section settings-card" data-settings-area="notices">
        <div className="settings-card-header">
          <h3 className="settings-card-title">{t("settings.notices")}</h3>
          <p id="settings-notices-description" className="settings-general-description">{t("settings.noticesDescription")}</p>
        </div>
        <div className="settings-card-body">
          {NOTICE_SETTING_KEYS.map((key) => (
            <div key={key} className="settings-row is-switch-row">
              <div className="settings-row-info">
                <span className="settings-row-label">{t(`settings.notice.${key}`)}</span>
              </div>
              <div className="settings-row-control">
                <ConfigSwitch
                  checked={notices?.[key] === true}
                  loading={(notices === null && !noticesError) || noticeSaving === key}
                  disabled={noticeSaving !== null}
                  label={t(`settings.notice.${key}`)}
                  describedBy="settings-notices-description"
                  onChange={(shown) => void toggleNotice(key, shown)}
                />
              </div>
            </div>
          ))}
          {noticesError && <p role="alert" className="settings-general-error">{noticesError}</p>}
        </div>
      </SettingsGroup>
      )}

      {/* 轻量多用户账号与目录白名单管理（仅管理员） */}
      {showAdminSettings && <UsersSettingsPanel />}

      {/* 独立全局 HTTP 网络代理与维护宿主（仅管理员） */}
      {showAdminSettings && (
        <>
          <OmpCapabilitiesSection />
          <LspPolicySection cwd={cwd} />
          <SettingsGroup divided={false} className="settings-general-section settings-card" data-settings-area="http-proxy">
            <div className="settings-card-body">
              <HttpProxyForm label={t("settings.httpProxy")} />
            </div>
          </SettingsGroup>

          {/* 原生 General 提供的独占维护卡片宿主（React 拥有且无孩子） */}
          <MaintenanceHost
            onClose={onClose}
            activateSection={activateSection}
            availableSections={availableSections}
            cwd={cwd}
            sessionId={sessionId}
          />
        </>
      )}
    </div>
  );
}

function ArchivedSettingsSection({
  active,
  sessionId,
  onSessionReloaded,
}: {
  active: boolean;
  sessionId: string | null;
  onSessionReloaded: () => void;
}) {
  const { locale } = useI18n();
  const [engine, setEngine] = useState<"pi" | "codex">("pi");
  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      setEngine((prev) => (prev === "pi" ? "codex" : "pi"));
    }
  };
  return (
    <div className="settings-archived-shell">
      <div className="settings-segmented-bar">
        <div role="tablist" aria-label={locale === "en" ? "Archived session source" : "已归档会话来源"} className="settings-segmented-tabs" onKeyDown={handleTabKeyDown}>
          {(["pi", "codex"] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={engine === value}
              tabIndex={engine === value ? 0 : -1}
              className={`settings-segmented-tab${engine === value ? " is-active" : ""}`}
              data-action="switch-archived-engine"
              data-engine={value}
              onClick={() => setEngine(value)}
            >
              {value === "pi" ? "Pi Agent" : "Codex"}
            </button>
          ))}
        </div>
      </div>
      <div className="settings-archived-body">
        {engine === "pi" ? (
          <PiArchivedSessionsTab active={active} sessionId={sessionId} onSessionReloaded={onSessionReloaded} />
        ) : (
          <CodexArchivedPanel />
        )}
      </div>
    </div>
  );
}

export function SettingsPanel({
  browserTabContext,
  explorerVisible,
  onExplorerVisibilityChange,
  topbarGitVisible = false,
  onTopbarGitVisibilityChange,
  resolveReturnFocus,
  cwd,
  sessionId,
  initialSection,
  onClose,
  onSessionReloaded,
  quoteSelectionEnabled,
  onQuoteSelectionChange,
  projectTrust,
  onOpenTrustDialog,
  onProjectTrustChanged,
}: Props) {
  const { t, locale } = useI18n();
  const isEn = locale === "en";
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const panel = dialogRef.current;
    // Keep the original opener across StrictMode's setup/cleanup replay.
    returnFocusRef.current ??= focusModalPanel(document, panel, {
      restoreTextEntry: !window.matchMedia?.("(pointer: coarse)").matches,
      resolveReturnFocus,
    });
    return () => {
      // Composer CSS hides it while the modal exists. Restore after React's
      // removal commit, when it is focusable again, without a timer or poll.
      queueMicrotask(() => {
        if (panel?.isConnected) return;
        returnFocusRef.current?.();
        returnFocusRef.current = null;
      });
    };
  }, []);

  // 1. 同步初始布局状态（0ms 首次 client render 取得，无跳变）
  const [layout, setLayout] = useState<SettingsLayoutState>(() => readInitialSettingsLayout());
  const isMobileSettings = useIsMobile();
  const [mobileSidebarExpanded, setMobileSidebarExpanded] = useState(false);
  // Phone navigation starts compact without overwriting desktop preferences.
  const sidebarCollapsed = isMobileSettings ? !mobileSidebarExpanded : layout.isCollapsed;
  const [isResizing, setIsResizing] = useState(false);

  // 拖动状态 ref：记录开始位置和初始尺寸，供取消时回滚
  const resizingStateRef = useRef<{
    kind: "sidebar" | "east" | "south" | "se";
    startX: number;
    startY: number;
    initialSidebarWidth: number;
    dragStartSidebarWidth: number;
    initialDialogSize: SettingsDialogSize;
  } | null>(null);

  // 2. 扩展偏好响应与 sections 列表
  const [extVersion, setExtVersion] = useState(0);

  useEffect(() => {
    const bump = () => setExtVersion((v) => v + 1);
    const unsubscribe = settingsExtensionRegistry.subscribePreferences(bump);
    window.addEventListener("pi-enh-settings-changed", bump);
    window.addEventListener("storage", bump);
    return () => {
      unsubscribe();
      window.removeEventListener("pi-enh-settings-changed", bump);
      window.removeEventListener("storage", bump);
    };
  }, []);

  const enabledExtensions = useMemo(() => {
    return LEGACY_SETTINGS_EXTENSIONS.filter((ext) => isExtensionEnabled(ext));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extVersion]);

  const tagsSectionEnabled = useMemo(() => {
    void extVersion;
    return isSettingsPluginEnabled("session-tags");
  }, [extVersion]);

  const nativeSections: { id: SettingsSection; label: string; requiresProject: boolean; legacyTabAttr?: string }[] = useMemo(
    () => [
      { id: "general", label: t("settings.general"), requiresProject: false },
      { id: "browser-tab", label: t("settings.browserTab"), requiresProject: false },
      { id: "help", label: t("settings.help"), requiresProject: false },
      { id: "notifications", label: t("settings.notifications"), requiresProject: false, legacyTabAttr: "notifications" },
      { id: "models", label: t("common.models"), requiresProject: false },
      { id: "skills", label: t("common.skills"), requiresProject: true },
      { id: "agents", label: t("common.agents"), requiresProject: true },
      { id: "plugins", label: t("common.plugins"), requiresProject: true },
      { id: "mcp", label: t("settings.mcp"), requiresProject: false },
      { id: "execution-engine", label: t("settings.executionEngine"), requiresProject: false },
      { id: "collaboration", label: t("settings.collaboration"), requiresProject: false },
      { id: "learning", label: t("settings.learning"), requiresProject: false },
      { id: "tags", label: t("settings.tags"), requiresProject: false, legacyTabAttr: "tags" },
    ],
    [t],
  );

  const sections = useMemo(() => {
    const localizeExtensionLabel = (id: string, fallback: string) => {
      if (locale === "en") {
        if (id === "enhancements") return "Enhancements";
        if (id === "archived") return "Archived";
        if (id === "usage") return "Usage";
      } else if (locale === "zh-TW") {
        if (id === "enhancements") return "增強外掛";
        if (id === "archived") return "已封存";
        if (id === "usage") return "用量統計";
      }
      return fallback;
    };
    return [
      ...nativeSections.filter((item) => item.id !== "tags" || tagsSectionEnabled),
      ...enabledExtensions.map((ext) => ({
        id: ext.id as SettingsSection,
        label: localizeExtensionLabel(ext.id, ext.label),
        requiresProject: ext.requiresProject,
        legacyTabAttr: ext.legacyTabAttr,
      })),
    ];
  }, [nativeSections, enabledExtensions, tagsSectionEnabled, locale]);

  const webUserCaps = useWebUserCapabilities();
  const canManage = webUserCaps.loaded && webUserCaps.canManage;
  const isRestrictedMember = webUserCaps.loaded && !webUserCaps.canManage;

  const visibleSections = useMemo(() => {
    return canManage
      ? sections
      : sections.filter((item) => MEMBER_ALLOWED_SETTINGS_SECTIONS.has(item.id));
  }, [sections, canManage]);

  // 三类分组结构（常规设置、Agent与扩展、数据与记录）
  const groupedSections = useMemo(() => {
    return SETTINGS_NAV_GROUPS.map((group) => {
      const items = visibleSections.filter((s) => {
        if (group.sectionIds.includes(s.id)) return true;
        if (group.id === "agent") {
          const inOtherGroup = SETTINGS_NAV_GROUPS[0].sectionIds.includes(s.id) || SETTINGS_NAV_GROUPS[2].sectionIds.includes(s.id);
          return !inOtherGroup;
        }
        return false;
      });
      return {
        ...group,
        label: t(group.titleKey),
        items,
      };
    }).filter((g) => g.items.length > 0);
  }, [visibleSections, t]);

  // 3. 导航与激活状态
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [mountedSections, setMountedSections] = useState<ReadonlySet<SettingsSection>>(
    () => new Set([section]),
  );

  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const sectionsRef = useRef(visibleSections);
  sectionsRef.current = visibleSections;

  useEffect(() => setLastSettingsSection(initialSection), [initialSection]);

  // Warm heavy Settings sub-chunks & read-only GET payloads on next frame after Settings opens.
  useEffect(() => {
    if (!canManage) return;
    const raf = window.requestAnimationFrame(() => {
      void loadModelsConfig().catch(() => {});
      void loadMcpConfig().catch(() => {});
      void loadExecutionEngineSettings().catch(() => {});
      void warmCollaborationSettings().catch(() => {});
      void loadLearningSettings().catch(() => {});
      void loadEnhancementsSettingsTab().catch(() => {});
      void loadPiArchivedSessionsTab().catch(() => {});
      prefetchModelsTabData(cwd);
      prefetchMcpTabData(cwd);
      prefetchExecutionEngineTabData();
      prefetchCollaborationTabData();
      prefetchArchivedTabData(false);
      if (cwd) {
        void loadPluginsConfig().catch(() => {});
        void loadSkillsConfig().catch(() => {});
        void loadAgentsConfig().catch(() => {});
        prefetchPluginsTabData(cwd);
        prefetchSkillsTabData(cwd);
        prefetchAgentsTabData(cwd);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [cwd, canManage]);


  const activateSection = useCallback(
    (nextSection: SettingsSection): boolean => {
      const target = sectionsRef.current.find((s) => s.id === nextSection);
      if (!target) return false;
      if (target.requiresProject && !cwdRef.current) return false;

      setMountedSections((current) => new Set(current).add(nextSection));
      setSection(nextSection);
      setMobileSidebarExpanded(false);
      setLastSettingsSection(nextSection);
      return true;
    },
    [],
  );

  const activateSectionById = useCallback(
    (id: string): boolean => {
      return activateSection(id as SettingsSection);
    },
    [activateSection],
  );

  useEffect(() => {
    if (isRestrictedMember && !MEMBER_ALLOWED_SETTINGS_SECTIONS.has(section)) {
      activateSection("general");
    }
  }, [isRestrictedMember, section, activateSection]);

  // 4. 键盘 Escape 关闭与背景滚动穿透锁定
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow === "hidden" ? "" : prevOverflow;
    };
  }, []);
  useEffect(() => listenForPanelEscape(document, onClose), [onClose]);

  // 6. Project 缺失或被禁用的扩展自动回退
  useEffect(() => {
    const isProjectReq =
      section === "skills" || section === "agents" || section === "plugins";
    if (isProjectReq && !cwd) {
      activateSection("general");
      return;
    }

    if (section === "tags" && !tagsSectionEnabled) {
      activateSection("general");
      return;
    }

    const isExt = LEGACY_SETTINGS_EXTENSIONS.some((e) => e.id === section);
    if (isExt && !enabledExtensions.some((e) => e.id === section)) {
      activateSection("general");
    }
  }, [cwd, section, enabledExtensions, tagsSectionEnabled, activateSection]);

  // 7. 折叠切换（纯 CSS 过渡，无多余状态）
  const toggleCollapse = useCallback(() => {
    if (isMobileSettings) {
      setMobileSidebarExpanded((expanded) => !expanded);
      return;
    }
    setLayout((prev) => {
      const nextCollapsed = !prev.isCollapsed;
      saveSidebarCollapsed(nextCollapsed);
      return { ...prev, isCollapsed: nextCollapsed };
    });
  }, [isMobileSettings]);

  // 8. 拖动 Pointer Capture 处理
  const handleSidebarPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary || sidebarCollapsed) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    const renderedSidebarWidth = e.currentTarget.previousElementSibling?.getBoundingClientRect().width;
    setIsResizing(true);
    resizingStateRef.current = {
      kind: "sidebar",
      startX: e.clientX,
      startY: e.clientY,
      initialSidebarWidth: layout.sidebarWidth,
      dragStartSidebarWidth: renderedSidebarWidth && renderedSidebarWidth > 0 ? renderedSidebarWidth : layout.sidebarWidth,
      initialDialogSize: { ...layout.dialogSize },
    };
  };

  const handleSidebarDoubleClick = () => {
    if (sidebarCollapsed) return;
    setLayout((prev) => ({ ...prev, sidebarWidth: SETTINGS_SIDEBAR_WIDTH_DEFAULT }));
    saveSidebarWidth(SETTINGS_SIDEBAR_WIDTH_DEFAULT);
  };

  const handleSidebarKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (sidebarCollapsed) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      const next = clampSidebarWidth(layout.sidebarWidth - 16);
      setLayout((prev) => ({ ...prev, sidebarWidth: next }));
      saveSidebarWidth(next);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      const next = clampSidebarWidth(layout.sidebarWidth + 16);
      setLayout((prev) => ({ ...prev, sidebarWidth: next }));
      saveSidebarWidth(next);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handleSidebarDoubleClick();
    } else if (e.key === "Home") {
      e.preventDefault();
      const next = SETTINGS_SIDEBAR_WIDTH_MIN;
      setLayout((prev) => ({ ...prev, sidebarWidth: next }));
      saveSidebarWidth(next);
    } else if (e.key === "End") {
      e.preventDefault();
      const next = SETTINGS_SIDEBAR_WIDTH_MAX;
      setLayout((prev) => ({ ...prev, sidebarWidth: next }));
      saveSidebarWidth(next);
    }
  };

  const handleDialogPointerDown = (
    kind: "east" | "south" | "se",
    e: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    setIsResizing(true);
    resizingStateRef.current = {
      kind,
      startX: e.clientX,
      startY: e.clientY,
      initialSidebarWidth: layout.sidebarWidth,
      dragStartSidebarWidth: layout.sidebarWidth,
      initialDialogSize: { ...layout.dialogSize },
    };
  };

  const handleDialogDoubleClick = () => {
    const defaultSize = clampDialogSize({
      width: SETTINGS_DIALOG_WIDTH_DEFAULT,
      height: SETTINGS_DIALOG_HEIGHT_DEFAULT,
    });
    setLayout((prev) => ({ ...prev, dialogSize: defaultSize }));
    saveDialogSize(defaultSize);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const state = resizingStateRef.current;
    if (!state) return;
    if (state.kind === "sidebar") {
      const deltaX = e.clientX - state.startX;
      const nextWidth = clampSidebarWidth(state.dragStartSidebarWidth + deltaX);
      setLayout((prev) => ({ ...prev, sidebarWidth: nextWidth }));
    } else {
      const deltaX = e.clientX - state.startX;
      const deltaY = e.clientY - state.startY;
      if (state.kind === "east") {
        const nextSize = clampDialogSize({
          width: state.initialDialogSize.width + deltaX * 2,
          height: state.initialDialogSize.height,
        });
        setLayout((prev) => ({ ...prev, dialogSize: nextSize }));
      } else if (state.kind === "south") {
        const nextSize = clampDialogSize({
          width: state.initialDialogSize.width,
          height: state.initialDialogSize.height + deltaY * 2,
        });
        setLayout((prev) => ({ ...prev, dialogSize: nextSize }));
      } else if (state.kind === "se") {
        const nextSize = clampDialogSize({
          width: state.initialDialogSize.width + deltaX * 2,
          height: state.initialDialogSize.height + deltaY * 2,
        });
        setLayout((prev) => ({ ...prev, dialogSize: nextSize }));
      }
    }
  };

  // 正常 pointerup 保存尺寸
  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const state = resizingStateRef.current;
    if (!state) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
    setIsResizing(false);
    resizingStateRef.current = null;

    if (state.kind === "sidebar") {
      saveSidebarWidth(layout.sidebarWidth);
    } else {
      saveDialogSize(layout.dialogSize);
    }
  };

  // pointercancel 恢复初始尺寸，绝对不保存
  const handlePointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    const state = resizingStateRef.current;
    if (!state) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
    setIsResizing(false);
    resizingStateRef.current = null;

    // 恢复到拖拽开始时的尺寸
    if (state.kind === "sidebar") {
      setLayout((prev) => ({ ...prev, sidebarWidth: state.initialSidebarWidth }));
    } else {
      setLayout((prev) => ({ ...prev, dialogSize: state.initialDialogSize }));
    }
  };

  const handleLostPointerCapture = () => {
    if (resizingStateRef.current) {
      setIsResizing(false);
      resizingStateRef.current = null;
    }
  };

  const handleDialogResizerKeyDown = (
    kind: "east" | "south" | "se",
    e: ReactKeyboardEvent<HTMLDivElement>,
  ) => {
    const step = 20;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (kind === "east" || kind === "se") {
        const next = clampDialogSize({ width: layout.dialogSize.width - step, height: layout.dialogSize.height });
        setLayout((prev) => ({ ...prev, dialogSize: next }));
        saveDialogSize(next);
      }
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (kind === "east" || kind === "se") {
        const next = clampDialogSize({ width: layout.dialogSize.width + step, height: layout.dialogSize.height });
        setLayout((prev) => ({ ...prev, dialogSize: next }));
        saveDialogSize(next);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (kind === "south" || kind === "se") {
        const next = clampDialogSize({ width: layout.dialogSize.width, height: layout.dialogSize.height - step });
        setLayout((prev) => ({ ...prev, dialogSize: next }));
        saveDialogSize(next);
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (kind === "south" || kind === "se") {
        const next = clampDialogSize({ width: layout.dialogSize.width, height: layout.dialogSize.height + step });
        setLayout((prev) => ({ ...prev, dialogSize: next }));
        saveDialogSize(next);
      }
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handleDialogDoubleClick();
    }
  };

  // 9. 渲染 Section 宿主
  const sectionHost = (id: SettingsSection, content: ReactNode) =>
    mountedSections.has(id) && (canManage || MEMBER_ALLOWED_SETTINGS_SECTIONS.has(id)) ? (
      <div key={id} hidden={section !== id} className="settings-section-host" data-section-id={id}>
        {content}
      </div>
    ) : null;

  const availableSectionIds = useMemo(() => visibleSections.map((s) => s.id), [visibleSections]);

  const dialogStyle: CSSProperties = {
    "--settings-sidebar-width": `${sidebarCollapsed ? SETTINGS_SIDEBAR_WIDTH_COLLAPSED : layout.sidebarWidth}px`,
    "--settings-dialog-width": `${layout.dialogSize.width}px`,
    "--settings-dialog-height": `${layout.dialogSize.height}px`,
  } as CSSProperties;

  const surfaceRef = useRef<HTMLDivElement>(null);
  const navTabsRef = useRef<HTMLElement>(null);
  useLiquidGlassMenu({
    open: true,
    panelRef: surfaceRef,
    listRef: navTabsRef,
    itemSelector: "button.settings-section-tab:not(:disabled)",
    selectedSelector: 'button.settings-section-tab[aria-current="page"]',
    floatAmplitude: 0,
    syncKey: `${section}:${sidebarCollapsed ? 1 : 0}`,
  });

  const surfaceClassName = [
    "settings-dialog-surface",
    sidebarCollapsed ? "is-collapsed" : "",
    isResizing ? "is-resizing" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={t("settings.title")}
      tabIndex={-1}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="settings-dialog-backdrop"
    >
      <div ref={surfaceRef} className={surfaceClassName} style={dialogStyle}>
        {/* 所有尺寸复用左侧竖向导航，内容区按自身宽度排版 */}
        <header className="settings-dialog-header">
          <div className="settings-dialog-title">
            <span className="settings-dialog-title-text">{t("settings.title")}</span>
            <button
              type="button"
              className="settings-sidebar-collapse-btn"
              onClick={toggleCollapse}
              title={sidebarCollapsed ? (isEn ? "Expand sidebar" : "展开标签栏") : (isEn ? "Collapse sidebar (icons only)" : "折叠标签栏 (只显示图标)")}
              aria-label={sidebarCollapsed ? (isEn ? "Expand sidebar" : "展开标签栏") : (isEn ? "Collapse sidebar" : "折叠标签栏")}
              aria-expanded={!sidebarCollapsed}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect width="18" height="18" x="3" y="3" rx="2.5" />
                <path d="M9 3v18" />
              </svg>
            </button>
          </div>

          <nav
            ref={navTabsRef}
            aria-label={t("settings.title")}
            className="settings-section-tabs"
            onKeyDown={(event) => {
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
              const tabs = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>("button.settings-section-tab:not(:disabled)"),
              );
              if (tabs.length === 0) return;
              const activeEl = document.activeElement as HTMLButtonElement | null;
              const currentIdx = activeEl ? tabs.indexOf(activeEl) : -1;
              if (currentIdx === -1 && (event.key === "ArrowDown" || event.key === "ArrowUp")) return;
              event.preventDefault();
              let nextIdx = 0;
              if (event.key === "ArrowDown") nextIdx = (currentIdx + 1) % tabs.length;
              else if (event.key === "ArrowUp") nextIdx = (currentIdx - 1 + tabs.length) % tabs.length;
              else if (event.key === "End") nextIdx = tabs.length - 1;
              tabs[nextIdx]?.focus();
            }}
          >
            {groupedSections.map((group) => (
              <div key={group.id} className="settings-nav-group">
                <div className="settings-nav-group-title" title={group.label}>
                  <span>{group.label}</span>
                </div>
                <div className="settings-nav-group-items">
                  {group.items.map((item) => {
                    const selected = section === item.id;
                    const disabled = item.requiresProject && !cwd;
                    const legacyTabAttr = "legacyTabAttr" in item ? item.legacyTabAttr : undefined;
                    return (
                      <div key={item.id} className="settings-section-tab-row">
                        <button
                          type="button"
                          className="settings-section-tab"
                          disabled={disabled}
                          title={disabled ? t("settings.projectRequired") : isSettingsPluginEnabled("settings-tab-shortcuts") ? (isEn ? `${item.label} (double-click to toggle shortcut)` : `${item.label}（双击添加／取消快捷入口）`) : item.label}
                          aria-current={selected ? "page" : undefined}
                          data-section-id={item.id}
                          aria-label={item.label}
                          data-pi-enh-tab={legacyTabAttr}
                          onClick={() => activateSection(item.id)}
                          onDoubleClick={() => settingsExtensionRegistry.invokeTabAction(item.id)}
                          onPointerEnter={() => { if (!disabled) preloadSettingsSection(item.id, cwd, canManage || item.id === "general" || item.id === "usage" || item.id === "archived", isRestrictedMember); }}
                          onFocus={() => { if (!disabled) preloadSettingsSection(item.id, cwd, canManage || item.id === "general" || item.id === "usage" || item.id === "archived", isRestrictedMember); }}
                        >
                          <SettingsSectionIcon section={item.id} />
                          <span>{item.label}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </header>

        {/* 侧边栏拖拽手柄（带 pointer capture 和键盘控制） */}
        <div
          className={`settings-sidebar-resizer${isResizing && resizingStateRef.current?.kind === "sidebar" ? " is-dragging" : ""}`}
          onPointerDown={handleSidebarPointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onLostPointerCapture={handleLostPointerCapture}
          onDoubleClick={handleSidebarDoubleClick}
          onKeyDown={handleSidebarKeyDown}
          role="separator"
          aria-orientation="vertical"
          aria-label={isEn ? "Resize settings navigation" : "调整设置导航宽度"}
          aria-valuenow={layout.sidebarWidth}
          aria-valuemin={SETTINGS_SIDEBAR_WIDTH_MIN}
          aria-valuemax={SETTINGS_SIDEBAR_WIDTH_MAX}
          tabIndex={0}
        >
          <div className="settings-sidebar-resizer-line" />
        </div>

        {/* 关闭按钮占用独立布局行，不覆盖可滚动的设置控件。 */}
        <div className="settings-dialog-toolbar">
          <button
          type="button"
          onClick={onClose}
          title={t("i18n.close")}
          aria-label={t("i18n.close")}
          className="config-close-button settings-dialog-close"
        >
          ×
          </button>
        </div>

        {/* 主内容区域 */}
        <main className="settings-dialog-main">
          {sectionHost(
            "general",
            <GeneralSettings
              explorerVisible={explorerVisible}
              onExplorerVisibilityChange={onExplorerVisibilityChange}
              topbarGitVisible={topbarGitVisible}
              onTopbarGitVisibilityChange={onTopbarGitVisibilityChange}
              sessionId={sessionId}
              onSessionReloaded={onSessionReloaded}
              quoteSelectionEnabled={quoteSelectionEnabled}
              onQuoteSelectionChange={onQuoteSelectionChange}
              onClose={onClose}
              activateSection={activateSectionById}
              availableSections={availableSectionIds}
              cwd={cwd}
            />,
          )}
          {sectionHost("help", <HelpSettings engine={browserTabContext?.engine ?? "pi"} />)}
          {sectionHost("notifications", <NotificationsSettingsPanel />)}
          {sectionHost("browser-tab", <BrowserTabSettings cwd={browserTabContext?.cwd ?? cwd} engine={browserTabContext?.engine ?? "pi"} />)}
          {sectionHost("models", <ModelsConfig embedded cwd={cwd} onClose={onClose} />)}
          {cwd &&
            sectionHost(
              "skills",
              <SkillsConfig embedded key={cwd} cwd={cwd} trust={projectTrust} onClose={onClose} />,
            )}
          {cwd &&
            sectionHost(
              "agents",
              <AgentsConfig embedded key={cwd} cwd={cwd} trust={projectTrust} sessionId={sessionId} onClose={onClose} onReloaded={onSessionReloaded} />,
            )}
          {cwd &&
            sectionHost(
              "plugins",
              <PluginsConfig embedded key={cwd} cwd={cwd} trust={projectTrust} sessionId={sessionId} onClose={onClose} onReloaded={onSessionReloaded} />,
            )}
          {sectionHost("mcp", <McpConfig embedded key={cwd ?? ""} cwd={cwd} trust={projectTrust} onTrustProject={onOpenTrustDialog} onProjectTrustChanged={onProjectTrustChanged} onClose={onClose} />)}
          {sectionHost("execution-engine", <ExecutionEngineSettings />)}
          {sectionHost("collaboration", <CollaborationSettings />)}
          {sectionHost("learning", <LearningSettings cwd={cwd} engine={browserTabContext?.engine === "codex" ? "codex" : "pi"} preferredPiCwd={cwd} />)}
          {tagsSectionEnabled && sectionHost("tags", <TagsSettingsPanel />)}
          {sectionHost("enhancements", <EnhancementsSettingsTab cwd={cwd} sessionId={sessionId} />)}
          {enabledExtensions.some((ext) => ext.id === "archived") &&
            sectionHost(
              "archived",
              <ArchivedSettingsSection
                active={section === "archived"}
                sessionId={sessionId}
                onSessionReloaded={onSessionReloaded}
              />,
            )}
          {enabledExtensions.some((ext) => ext.id === "usage") &&
            sectionHost("usage", <UsageDashboardTab active={section === "usage"} onClose={onClose} />)}
        </main>



        {/* 弹窗尺寸缩放手柄（东、南、东南），支持 pointer 与键盘 */}
        <div
          className="settings-dialog-resizer settings-dialog-resizer-east"
          onPointerDown={(e) => handleDialogPointerDown("east", e)}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onLostPointerCapture={handleLostPointerCapture}
          onDoubleClick={handleDialogDoubleClick}
          onKeyDown={(e) => handleDialogResizerKeyDown("east", e)}
          role="separator"
          aria-orientation="vertical"
          aria-label={isEn ? "Resize settings width" : "调整设置窗口宽度"}
          tabIndex={0}
        />
        <div
          className="settings-dialog-resizer settings-dialog-resizer-south"
          onPointerDown={(e) => handleDialogPointerDown("south", e)}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onLostPointerCapture={handleLostPointerCapture}
          onDoubleClick={handleDialogDoubleClick}
          onKeyDown={(e) => handleDialogResizerKeyDown("south", e)}
          role="separator"
          aria-orientation="horizontal"
          aria-label={isEn ? "Resize settings height" : "调整设置窗口高度"}
          tabIndex={0}
        />
        <div
          className="settings-dialog-resizer settings-dialog-resizer-se"
          onPointerDown={(e) => handleDialogPointerDown("se", e)}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onLostPointerCapture={handleLostPointerCapture}
          onDoubleClick={handleDialogDoubleClick}
          onKeyDown={(e) => handleDialogResizerKeyDown("se", e)}
          role="separator"
          aria-label={t("settings.resizeDialog")}
          aria-valuenow={layout.dialogSize.width}
          aria-valuemin={SETTINGS_DIALOG_WIDTH_MIN}
          tabIndex={0}
        >
          <svg
            className="settings-dialog-resizer-grip"
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          >
            <line x1="8" y1="2" x2="2" y2="8" />
            <line x1="9" y1="5" x2="5" y2="9" />
            <line x1="9" y1="8" x2="8" y2="9" />
          </svg>
        </div>
      </div>
    </div>
  );
}
