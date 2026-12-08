import { homedir } from "node:os";
import { cookies, headers } from "next/headers";
import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { PiWebEnhancementsRuntime } from "@/components/PiWebEnhancementsRuntime";
import { I18nProvider } from "@/hooks/useI18n";
import { normalizeBrowserTabTitle, readAgentWebSettings } from "@/lib/browser-tab-title";
import { getEnhancementStatePresence, readEnhancementState } from "@/lib/enhancement-state-api";
import { readCodexConnectionServiceSnapshot, readExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { readHiddenProjects } from "@/lib/hidden-projects-store";
import { getMemberStateDir } from "@/lib/member-ui-state";
import { isFileManagerSupported, isLoopbackHost } from "@/lib/open-in-file-manager";
import { readBootstrapModelNames } from "@/lib/model-names-bootstrap";
import { readSessionList } from "@/lib/session-list";
import type { ExecutionEngineBootSnapshot, ShellBootSnapshot, SidebarBootstrap, WebUserBootSnapshot } from "@/lib/sidebar-bootstrap";
import { readToolSafetyPolicy } from "@/lib/tool-safety-policy";
import { PI_WEB_SESSION_COOKIE } from "@/lib/web-auth";
import { filterSessionsForUser } from "@/lib/web-session-owners";
import {
  isAnyAuthEnabled,
  resolveEffectiveUserPermissionsForUser,
  verifyWebSessionTokenForUser,
} from "@/lib/web-users";

// User-specific state must never become a static or shared page snapshot.
export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function Home() {
  const password = process.env.PI_WEB_PASSWORD;
  const authEnabled = isAnyAuthEnabled(password);
  const cookieStore = await cookies().catch(() => null);
  const sessionToken = cookieStore?.get(PI_WEB_SESSION_COOKIE)?.value;
  const webUser = authEnabled ? verifyWebSessionTokenForUser(sessionToken, password) : null;

  if (authEnabled && !webUser) {
    return (
      <Suspense>
        <I18nProvider>
          <AppShell />
        </I18nProvider>
        <PiWebEnhancementsRuntime initialState={null} durableStatePresent={false} />
      </Suspense>
    );
  }

  const isMember = webUser?.role === "member";
  const stateDir = isMember && webUser ? getMemberStateDir(webUser.username) : undefined;

  const [settings, headerStore] = await Promise.all([
    readExecutionEngineSettings().catch(() => null),
    headers().catch(() => null),
  ]);
  const [registrySnap, catalog, decorations, browserTitleSettings, hiddenProjects, safetyPolicy] = await Promise.all([
    readCodexConnectionServiceSnapshot().catch(() => null),
    settings?.defaultEngine === "codex"
      ? Promise.resolve(null)
      : readSessionList({ summary: true, engine: settings?.defaultEngine }).catch(() => null),
    Promise.resolve()
      .then(() => (stateDir ? readEnhancementState(stateDir) : readEnhancementState()))
      .catch(() => null),
    readAgentWebSettings().catch(() => null),
    Promise.resolve().then(() => readHiddenProjects(stateDir)).catch(() => null),
    isMember ? Promise.resolve(null) : Promise.resolve().then(() => readToolSafetyPolicy()).catch(() => null),
  ]);
  const requestHost = headerStore?.get("host") ?? null;
  const explorerSupported = Boolean(isLoopbackHost(requestHost) && isFileManagerSupported(process.platform));
  const explorerReason = !isLoopbackHost(requestHost)
    ? "remote"
    : !isFileManagerSupported(process.platform)
      ? "unsupported-platform"
      : null;
  const initialModelNames = settings?.defaultEngine === "codex" ? {} : readBootstrapModelNames();
  const shellBoot: ShellBootSnapshot = {
    runtimeVersion: process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0",
    hiddenProjects: Array.isArray(hiddenProjects) ? hiddenProjects : [],
    ...(settings?.defaultEngine === "codex" ? {} : { homeDir: homedir() }),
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
    settings && (settings.defaultEngine === "pi" || settings.defaultEngine === "codex")
      ? {
          defaultEngine: settings.defaultEngine,
          codexEnabled: settings.codex?.enabled === true,
          selectedConnectionId:
            typeof registrySnap?.registry?.selectedConnectionId === "string"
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

  let bootstrap: SidebarBootstrap | undefined;
  if (catalog) {
    const visibleSessions = isMember && webUser
      ? filterSessionsForUser(catalog.sessions, webUser)
      : catalog.sessions;
    bootstrap = {
      ...catalog,
      sessions: visibleSessions,
      decorations,
      renderedAt: Date.now(),
      webUserBoot,
      shellBoot,
      ...(executionEngineBoot ? { executionEngineBoot } : {}),
    };
  }

  const durableStatePresent = stateDir
    ? getEnhancementStatePresence(stateDir) === "present"
    : getEnhancementStatePresence() === "present";

  return (
    <Suspense>
      <I18nProvider>
        <AppShell bootstrap={bootstrap} initialWebUser={webUserBoot} />
      </I18nProvider>
      <PiWebEnhancementsRuntime initialState={bootstrap ? undefined : decorations} durableStatePresent={durableStatePresent} />
    </Suspense>
  );
}
