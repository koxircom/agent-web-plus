import { homedir } from "node:os";
import { cookies, headers } from "next/headers";
import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { NativeClientBootstrap } from "@/components/NativeClientBootstrap";
import { I18nProvider } from "@/hooks/useI18n";
import { normalizeBrowserTabTitle, readAgentWebSettings } from "@/lib/browser-tab-title";
import { getEnhancementStatePresence, readEnhancementState } from "@/lib/enhancement-state-api";
import { readCodexConnectionServiceSnapshot, readExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { readAcpSettings } from "@/lib/execution-engines/acp-settings";
import { readNativeCodexSettings } from "@/lib/execution-engines/codex-native-settings";
import { readHiddenProjects } from "@/lib/hidden-projects-store";
import { getMemberStateDir, readMemberUiState } from "@/lib/member-ui-state";
import { readModelsConfig } from "@/lib/models-config-store";
import { isFileManagerSupported, isLoopbackHost } from "@/lib/open-in-file-manager";
import { readBootstrapModelNames } from "@/lib/model-names-bootstrap";
import { readSessionList } from "@/lib/session-list";
import { extractBootstrapPinArchiveIds, type ExecutionEngineBootSnapshot, type ShellBootSnapshot, type SidebarBootstrap, type WebUserBootSnapshot } from "@/lib/sidebar-bootstrap";
import { readToolSafetyPolicy } from "@/lib/tool-safety-policy";
import { filterSessionsForUser } from "@/lib/web-session-owners";
import {
  isAnyAuthEnabled,
  resolveEffectiveUserPermissionsForUser,
  resolveSessionUserFromCookieStore,
} from "@/lib/web-users";

// User-specific state must never become a static or shared page snapshot.
export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function Home() {
  const password = process.env.PI_WEB_PASSWORD;
  const authEnabled = isAnyAuthEnabled(password);
  const [cookieStore, headerStore] = await Promise.all([
    cookies().catch(() => null),
    headers().catch(() => null),
  ]);
  const webUser = authEnabled
    ? resolveSessionUserFromCookieStore(cookieStore, headerStore, password)
    : null;

  if (authEnabled && !webUser) {
    return (
      <Suspense>
        <I18nProvider>
          <AppShell />
        </I18nProvider>
        <NativeClientBootstrap initialState={null} durableStatePresent={false} />
      </Suspense>
    );
  }

  const isMember = webUser?.role === "member";
  const stateDir = isMember && webUser ? getMemberStateDir(webUser.username) : undefined;

  const [settings, acpSettings, codexNativeSettings] = await Promise.all([
    readExecutionEngineSettings().catch(() => null),
    readAcpSettings().catch(() => null),
    readNativeCodexSettings().catch(() => null),
  ]);
  const codexNativeMode = (codexNativeSettings?.mode ?? "native") === "native";
  const [registrySnap, catalog, decorations, uiPinArchiveState, browserTitleSettings, hiddenProjects, safetyPolicy] = await Promise.all([
    codexNativeMode ? Promise.resolve(null) : readCodexConnectionServiceSnapshot().catch(() => null),
    settings?.defaultEngine === "codex" && !codexNativeMode
      ? Promise.resolve(null)
      : readSessionList({ summary: true, engine: settings?.defaultEngine }).catch(() => null),
    Promise.resolve()
      .then(() => (stateDir ? readEnhancementState(stateDir) : readEnhancementState()))
      .catch(() => null),
    Promise.resolve()
      .then(() => (isMember && webUser ? readMemberUiState(webUser.username) : readModelsConfig()))
      .catch(() => null),
    readAgentWebSettings().catch(() => null),
    Promise.resolve().then(() => readHiddenProjects(stateDir)).catch(() => null),
    isMember ? Promise.resolve(null) : Promise.resolve().then(() => readToolSafetyPolicy()).catch(() => null),
  ]);
  const { pinnedSessionIds, archivedSessionIds } = extractBootstrapPinArchiveIds(uiPinArchiveState);
  const requestHost = headerStore?.get("host") ?? null;
  const explorerSupported = Boolean(isLoopbackHost(requestHost) && isFileManagerSupported(process.platform));
  const explorerReason = !isLoopbackHost(requestHost)
    ? "remote"
    : !isFileManagerSupported(process.platform)
      ? "unsupported-platform"
      : null;
  const initialModelNames = settings?.defaultEngine === "codex" || settings?.defaultEngine === "acp" ? {} : readBootstrapModelNames();
  const shellBoot: ShellBootSnapshot = {
    runtimeVersion: process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0",
    hiddenProjects: Array.isArray(hiddenProjects) ? hiddenProjects : [],
    ...(settings?.defaultEngine === "codex" && !codexNativeMode ? {} : { homeDir: homedir() }),
    openInExplorer: { supported: explorerSupported, reason: explorerReason, platform: process.platform },
    ...(browserTitleSettings?.settings
      ? {
          browserTitle: {
            version: browserTitleSettings.settings.version,
            revision: browserTitleSettings.settings.revision,
            title: browserTitleSettings.settings.title,
            customTitle: normalizeBrowserTabTitle(browserTitleSettings.settings.title),
            appearance: browserTitleSettings.settings.tabAppearance ?? null,
          },
        }
      : {}),
    ...(safetyPolicy?.mode ? { safetyPolicyMode: safetyPolicy.mode } : {}),
    ...(Object.keys(initialModelNames).length > 0 ? { initialModelNames } : {}),
  };

  const executionEngineBoot: ExecutionEngineBootSnapshot | undefined =
    settings && (settings.defaultEngine === "pi" || settings.defaultEngine === "codex" || settings.defaultEngine === "acp")
      ? {
          defaultEngine: settings.defaultEngine,
          codexEnabled: codexNativeMode ? (codexNativeSettings?.enabled ?? true) : settings.codex?.enabled === true,
          codexNativeMode,
          acpEnabled: acpSettings?.enabled ?? true,
          selectedConnectionId: codexNativeMode
            ? null
            : typeof registrySnap?.registry?.selectedConnectionId === "string"
              ? registrySnap.registry.selectedConnectionId
              : null,
          connections: Array.isArray(registrySnap?.registry?.connections)
            ? registrySnap.registry.connections.map((c) => ({
                id: String(c.id),
                enabled: c.enabled === true,
              }))
            : [],
        }
      : undefined;

  const webUserBoot: WebUserBootSnapshot = {
    authEnabled,
    canManage: !authEnabled || webUser?.role === "admin",
    currentUser: webUser
      ? {
          id: webUser.id,
          username: webUser.username,
          displayName: webUser.displayName,
          role: webUser.role,
          effectivePermissions: {
            permissions: resolveEffectiveUserPermissionsForUser(webUser).permissions,
          },
        }
      : null,
  };

  const visibleSessions = catalog
    ? (isMember && webUser ? filterSessionsForUser(catalog.sessions, webUser) : catalog.sessions)
    : [];
  const bootstrap: SidebarBootstrap = {
    ...(catalog ?? {
      sessions: [],
      sessionListVersion: 0,
      runningSessionIds: [],
      completionNotificationSuppressedSessionIds: [],
    }),
    sessions: visibleSessions,
    decorations,
    pinnedSessionIds,
    archivedSessionIds,
    renderedAt: Date.now(),
    webUserBoot,
    shellBoot,
    ...(executionEngineBoot ? { executionEngineBoot } : {}),
  };

  const durableStatePresent = stateDir
    ? getEnhancementStatePresence(stateDir) === "present"
    : getEnhancementStatePresence() === "present";

  return (
    <Suspense>
      <I18nProvider>
        <AppShell bootstrap={bootstrap} initialWebUser={webUserBoot} />
      </I18nProvider>
      <NativeClientBootstrap initialState={bootstrap ? undefined : decorations} durableStatePresent={durableStatePresent} />
    </Suspense>
  );
}
