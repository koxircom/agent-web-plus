import { createGithubReleaseChecker } from "./pi-update";
import { codexBridgeJson } from "./execution-engines/codex-bridge-client";
import { isNewerReleaseVersion } from "./release-version";
import type { CodexCliReleaseStatus } from "./api-types";

const latest = createGithubReleaseChecker({ repository: "openai/codex", tagPrefix: "rust-v" });
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export interface NormalizedCodexCliStatus {
  runtimeKind?: CodexCliReleaseStatus["runtimeKind"];
  installedVersion: string | null;
  runningVersion: string | null;
  runningVersionSource?: "server-initialize";
  runtimeStatus: CodexCliReleaseStatus["runtimeStatus"];
  activationState: CodexCliReleaseStatus["activationState"];
  activationMessage: string;
  canUpgrade?: boolean;
  upgradeState?: CodexCliReleaseStatus["upgradeState"];
  upgradeMessage?: string;
  upgradeTargetVersion?: string | null;
}

export function normalizeCodexCliStatus(value: unknown): NormalizedCodexCliStatus {
  const status = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const compatibility = status.compatibility as Record<string, unknown> | undefined;
  if (compatibility?.protocol === "agent-web-codex-windows-desktop" && compatibility.platform === "win32") {
    return {
      runtimeKind: "windows-desktop", installedVersion: null, runningVersion: null,
      runtimeStatus: "unknown", activationState: "manual", activationMessage: "由 Codex 桌面应用管理",
    };
  }
  const hasInstalledVersion = Object.prototype.hasOwnProperty.call(status, "codexCliInstalledVersion");
  const installedRaw = hasInstalledVersion ? status.codexCliInstalledVersion : status.codexCliVersion;
  const installedVersion = typeof installedRaw === "string" && VERSION.test(installedRaw) ? installedRaw : null;
  const runningRaw = status.codexCliRunningVersion;
  const runningVersion = typeof runningRaw === "string" && VERSION.test(runningRaw) ? runningRaw : null;
  const runtime = status.codexCliRuntimeStatus;
  const runtimeStatus: CodexCliReleaseStatus["runtimeStatus"] =
    runtime === "running" || runtime === "stopped" ? runtime : "unknown";
  const activation = status.codexCliActivationState;
  const activationState: CodexCliReleaseStatus["activationState"] =
    activation === "current" ||
    activation === "waiting_for_idle" ||
    activation === "switching" ||
    activation === "error" ||
    activation === "manual"
      ? activation
      : "manual";
  const fallbackMessage: Record<typeof activationState, string> = {
    current: "当前 CLI 版本已生效",
    waiting_for_idle: "等待当前任务空闲后切换",
    switching: "正在切换 CLI 版本",
    error: "CLI 版本切换失败",
    manual: "CLI 激活状态暂不可用",
  };
  const rawUpgradeState = status.codexCliUpgradeState;
  const upgradeState: CodexCliReleaseStatus["upgradeState"] | undefined =
    rawUpgradeState === "idle" ||
    rawUpgradeState === "checking" ||
    rawUpgradeState === "downloading" ||
    rawUpgradeState === "checking_idle" ||
    rawUpgradeState === "waiting_for_idle" ||
    rawUpgradeState === "restarting" ||
    rawUpgradeState === "completed" ||
    rawUpgradeState === "error"
      ? rawUpgradeState
      : undefined;
  const rawTargetVersion = status.codexCliUpgradeTargetVersion;
  const upgradeTargetVersion =
    typeof rawTargetVersion === "string" && VERSION.test(rawTargetVersion)
      ? rawTargetVersion
      : rawTargetVersion === null
        ? null
        : undefined;
  return {
    installedVersion,
    runningVersion,
    ...(status.codexCliRunningVersionSource === "server-initialize" && runningVersion ? { runningVersionSource: "server-initialize" as const } : {}),
    runtimeStatus,
    activationState,
    activationMessage:
      typeof status.codexCliActivationMessage === "string" && status.codexCliActivationMessage
        ? status.codexCliActivationMessage
        : fallbackMessage[activationState],
    ...(typeof status.codexCliCanUpgrade === "boolean" ? { canUpgrade: status.codexCliCanUpgrade } : {}),
    ...(upgradeState ? { upgradeState } : {}),
    ...(typeof status.codexCliUpgradeMessage === "string" && status.codexCliUpgradeMessage
      ? { upgradeMessage: status.codexCliUpgradeMessage }
      : {}),
    ...(upgradeTargetVersion !== undefined ? { upgradeTargetVersion } : {}),
  };
}

export const FALLBACK_CODEX_CLI_STATUS: NormalizedCodexCliStatus = {
  installedVersion: null,
  runningVersion: null,
  runtimeStatus: "unknown",
  activationState: "manual",
  activationMessage: "CLI 激活状态暂不可用",
};

export interface CodexCliReleaseOptions {
  localOnly?: boolean;
  connectionId?: string;
}

export async function getCodexCliReleaseStatus(options?: CodexCliReleaseOptions): Promise<CodexCliReleaseStatus> {
  const localOnly = options?.localOnly === true;
  const readCli = () =>
    codexBridgeJson("/api/projects?includeVersion=1", undefined, options?.connectionId === undefined ? undefined : { connectionId: options.connectionId })
      .then(normalizeCodexCliStatus)
      .catch(() => FALLBACK_CODEX_CLI_STATUS);

  const cli = await readCli();
  const isInstallableMissing =
    !cli.installedVersion &&
    cli.runtimeStatus !== "running" &&
    cli.canUpgrade === true &&
    cli.runtimeKind !== "windows-desktop";

  if (localOnly || cli.runtimeKind === "windows-desktop") {
    return {
      ...cli,
      currentVersion: cli.installedVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: "",
      ...(!cli.installedVersion && !isInstallableMissing && cli.runtimeKind !== "windows-desktop"
        ? { versionError: "Codex CLI 版本暂不可用" }
        : {}),
    };
  }

  // The connector caches --version. Release checks share Pi's single-flight,
  // success cache and failure backoff; neither blocks the editable composer.
  const release = await latest();
  const comparableVersion = cli.installedVersion ?? (cli.runtimeStatus === "running" ? cli.runningVersion : null);
  return {
    ...cli,
    currentVersion: cli.installedVersion,
    ...release,
    releaseUrl: release.releaseUrl || "",
    updateAvailable: Boolean(
      release.latestVersion &&
        ((comparableVersion && isNewerReleaseVersion(release.latestVersion, comparableVersion)) ||
          isInstallableMissing)
    ),
    ...(!cli.installedVersion && !isInstallableMissing ? { versionError: "Codex CLI 版本暂不可用" } : {}),
    ...(!release.latestVersion ? { updateError: "暂时无法检查 Codex CLI 更新" } : {}),
  };
}

export async function triggerCodexCliUpgrade(options?: { connectionId?: string }): Promise<NormalizedCodexCliStatus> {
  const result = await codexBridgeJson(
    "/api/runtime/upgrade",
    {},
    options?.connectionId === undefined ? undefined : { connectionId: options.connectionId },
  );
  return normalizeCodexCliStatus(result);
}
