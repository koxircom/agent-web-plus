import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, existsSync, readFileSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { getPiWebReleaseUrl, getPiWebVersionFromReleaseRedirect, isNewerStableVersion, PI_WEB_LATEST_RELEASE_URL } from "./app-update.ts";
import { getDurableUpdateStatus } from "./durable-update.ts";
import { getDurableWorkerClient } from "./durable-worker-client.ts";
import { getRunningAcpSessionIds } from "./execution-engines/acp-engine.ts";
import { getLatestPiAgentRelease } from "./pi-update.ts";
import { isNewerReleaseVersion } from "./release-version.ts";
import { getRunningRpcSessionIds } from "./rpc-manager.ts";
import type { AwpInstallMode, AppUpdateResponse, DurableVersionStatus, PiAgentUpdateResponse } from "./api-types.ts";

const execFileAsync = promisify(execFile);

const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const PI_SDK_PACKAGE_NAMES = [
  "@earendil-works/pi-ai",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-tui",
  "@earendil-works/pi-codemode",
  "@earendil-works/pi-mcp",
  "@earendil-works/pi-schema",
  "@earendil-works/pi-telemetry",
] as const;

const DURABLE_PACKAGE_NAME = "@earendil-works/pi-durable";
const TRUSTED_GITHUB_ASSET_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "codeload.github.com",
]);

const NPM_PI_CODING_LATEST_URL = "https://registry.npmjs.org/%40earendil-works%2Fpi-coding-agent/latest";

export interface AwpRuntimeLayout {
  cwd: string;
  installMode: AwpInstallMode;
  isSourceTree: boolean;
  hasGitRepo: boolean;
  hasNextBuild: boolean;
  isDocker: boolean;
  packageWritable: boolean;
  appCanUpgrade: boolean;
  appUpgradeBlockedReason: string | null;
  sdkCanUpgrade: boolean;
  sdkUpgradeBlockedReason: string | null;
}

export type CommandExecFn = (
  command: string,
  args: string[],
  options: { cwd: string; timeout?: number },
) => Promise<{ stdout: string; stderr: string }>;

export interface SelfUpgradeDeps {
  cwd?: string;
  fetchImpl?: typeof fetch;
  execImpl?: CommandExecFn;
  scheduleRestart?: () => void;
  getRunningTasks?: () => Promise<number>;
  shutdownDurableWorker?: () => Promise<void>;
}

const globals = globalThis as typeof globalThis & {
  __awpSelfUpgradeInFlight?: Promise<unknown> | null;
};

async function defaultExec(
  command: string,
  args: string[],
  options: { cwd: string; timeout?: number },
): Promise<{ stdout: string; stderr: string }> {
  const npmCmd = process.platform === "win32" && command === "npm" ? "npm.cmd" : command;
  const res = await execFileAsync(npmCmd, args, {
    cwd: options.cwd,
    timeout: options.timeout ?? 180_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    stdout: typeof res.stdout === "string" ? res.stdout : String(res.stdout ?? ""),
    stderr: typeof res.stderr === "string" ? res.stderr : String(res.stderr ?? ""),
  };
}

function makeHttpError(message: string, status: number): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

function normalizeSemver(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^v/i, "").replace(/^[~^]/, "");
  return SEMVER_PATTERN.test(cleaned) ? cleaned : null;
}

function readPackageJsonVersion(pkgPath: string): string | null {
  try {
    if (!existsSync(pkgPath)) return null;
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
    return normalizeSemver(parsed?.version);
  } catch {
    return null;
  }
}

export function readInstalledAppVersion(cwd: string = process.cwd()): string {
  return (
    readPackageJsonVersion(join(cwd, "package.json")) ??
    normalizeSemver(process.env.NEXT_PUBLIC_APP_VERSION) ??
    "0.0.0"
  );
}

export function readInstalledPiAgentVersion(cwd: string = process.cwd()): string | null {
  const installed = readPackageJsonVersion(
    join(cwd, "node_modules", "@earendil-works", "pi-coding-agent", "package.json"),
  );
  if (installed) return installed;
  try {
    const rootPkgPath = join(cwd, "package.json");
    if (existsSync(rootPkgPath)) {
      const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8")) as {
        dependencies?: Record<string, unknown>;
      };
      const depVer = normalizeSemver(rootPkg?.dependencies?.["@earendil-works/pi-coding-agent"]);
      if (depVer) return depVer;
    }
  } catch {
    // Ignore parse error
  }
  return normalizeSemver(process.env.NEXT_PUBLIC_PI_VERSION);
}

export function inspectAwpRuntimeLayout(
  cwd: string = process.cwd(),
  overrides?: Partial<Pick<AwpRuntimeLayout, "isSourceTree" | "hasGitRepo" | "hasNextBuild" | "isDocker" | "packageWritable">>,
): AwpRuntimeLayout {
  const resolved = resolve(cwd);
  const isSourceTree = overrides?.isSourceTree ?? (
    existsSync(join(resolved, "app")) &&
    existsSync(join(resolved, "components")) &&
    existsSync(join(resolved, "tsconfig.json"))
  );
  const hasGitRepo = overrides?.hasGitRepo ?? existsSync(join(resolved, ".git"));
  const hasNextBuild = overrides?.hasNextBuild ?? existsSync(join(resolved, ".next"));
  const isDocker = overrides?.isDocker ?? existsSync("/.dockerenv");
  let packageWritable = overrides?.packageWritable ?? false;
  if (overrides?.packageWritable === undefined) {
    try {
      accessSync(join(resolved, "package.json"), fsConstants.W_OK);
      packageWritable = true;
    } catch {
      packageWritable = false;
    }
  }

  let installMode: AwpInstallMode;
  let appCanUpgrade = false;
  let appUpgradeBlockedReason: string | null = null;

  if (!isSourceTree && hasNextBuild) {
    installMode = "packaged";
    appCanUpgrade = packageWritable;
    if (!packageWritable) {
      appUpgradeBlockedReason = "应用安装目录无写入权限，无法自动更新";
    }
  } else if (isSourceTree && hasGitRepo) {
    installMode = "git-source";
    appCanUpgrade = packageWritable;
    if (!packageWritable) {
      appUpgradeBlockedReason = "源码目录无写入权限，无法自动更新";
    }
  } else {
    installMode = "local-source";
    appCanUpgrade = false;
    appUpgradeBlockedReason = "当前为无 Git 仓库的本地源码部署，为保护本地定制改动，请通过源码同步/构建流程升级";
  }

  let sdkCanUpgrade = false;
  let sdkUpgradeBlockedReason: string | null = null;
  if (!isSourceTree) {
    sdkCanUpgrade = false;
    sdkUpgradeBlockedReason = "预编译发行版中的核心组件随 Agent Web Plus 主版本统一打包升级";
  } else if (!packageWritable) {
    sdkCanUpgrade = false;
    sdkUpgradeBlockedReason = "当前运行用户对 package.json 无写入权限";
  } else {
    sdkCanUpgrade = true;
  }

  return {
    cwd: resolved,
    installMode,
    isSourceTree,
    hasGitRepo,
    hasNextBuild,
    isDocker,
    packageWritable,
    appCanUpgrade,
    appUpgradeBlockedReason,
    sdkCanUpgrade,
    sdkUpgradeBlockedReason,
  };
}

export function isTrustedGitHubReleaseAssetUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && TRUSTED_GITHUB_ASSET_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

export function parseSha256Sums(content: string, filename: string): string | null {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line);
    if (!match) continue;
    const candidateName = match[2].trim().replace(/^\.\//, "");
    if (candidateName === filename) {
      return match[1].toLowerCase();
    }
  }
  return null;
}

async function fetchWithTrustedRedirects(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxRedirects = 5,
): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (!isTrustedGitHubReleaseAssetUrl(current)) {
      throw makeHttpError(`拒绝不受信任的下载地址: ${current}`, 502);
    }
    const res = await fetchImpl(current, {
      cache: "no-store",
      redirect: "manual",
      headers: { "User-Agent": "agent-web-plus-self-updater" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location");
      await res.body?.cancel();
      if (!loc) throw makeHttpError("发布资产重定向缺少 Location", 502);
      current = new URL(loc, current).href;
      continue;
    }
    return res;
  }
  throw makeHttpError("发布资产下载重定向次数过多", 502);
}

async function defaultGetRunningTasks(): Promise<number> {
  let count = getRunningRpcSessionIds().length + getRunningAcpSessionIds().length;
  try {
    const durable = getDurableWorkerClient();
    if (durable.isEnabled()) {
      const health = await durable.probeHealth();
      if (health && typeof health.activeRuns === "number") {
        count += health.activeRuns;
      }
    }
  } catch {
    // Ignore probe errors if worker is not running
  }
  return count;
}

async function defaultShutdownDurableWorker(): Promise<void> {
  try {
    const durable = getDurableWorkerClient();
    if (durable.isEnabled() && typeof durable.requestShutdown === "function") {
      await durable.requestShutdown();
    }
  } catch {
    // Best-effort sidecar restart trigger
  }
}

function defaultScheduleRestart(): void {
  setTimeout(() => {
    process.exit(0);
  }, 350);
}

async function runLocked<T>(fn: () => Promise<T>): Promise<T> {
  if (globals.__awpSelfUpgradeInFlight) {
    throw makeHttpError("已有系统组件正在升级，请等待当前升级完成后再试", 409);
  }
  const task = fn().finally(() => {
    globals.__awpSelfUpgradeInFlight = null;
  });
  globals.__awpSelfUpgradeInFlight = task;
  return task;
}

async function ensureNoActiveTasks(deps: SelfUpgradeDeps): Promise<void> {
  const active = await (deps.getRunningTasks ?? defaultGetRunningTasks)();
  if (active > 0) {
    throw makeHttpError("当前有正在运行的会话或后台任务，请等待任务空闲或中止后再执行升级", 409);
  }
}

async function fetchLatestAppReleaseInfo(fetchImpl: typeof fetch): Promise<{
  latestVersion: string;
  releaseUrl: string;
}> {
  const response = await fetchImpl(PI_WEB_LATEST_RELEASE_URL, {
    method: "HEAD",
    redirect: "manual",
    cache: "no-store",
    headers: { "User-Agent": "pi-web-standalone-update-check" },
    signal: AbortSignal.timeout(10_000),
  });
  if (![301, 302, 303, 307, 308].includes(response.status)) {
    throw makeHttpError(`GitHub Releases 返回异常状态码 HTTP ${response.status}`, 502);
  }
  const latestVersion = getPiWebVersionFromReleaseRedirect(response.headers.get("location"));
  const releaseUrl = latestVersion ? getPiWebReleaseUrl(latestVersion) : null;
  if (!latestVersion || !releaseUrl) {
    throw makeHttpError("GitHub Releases 返回无效版本标签", 502);
  }
  return { latestVersion, releaseUrl };
}

export async function upgradeAwpApplication(deps: SelfUpgradeDeps = {}): Promise<AppUpdateResponse> {
  return runLocked(async () => {
    await ensureNoActiveTasks(deps);
    const cwd = resolve(deps.cwd ?? process.cwd());
    const fetchImpl = deps.fetchImpl ?? fetch;
    const execImpl = deps.execImpl ?? defaultExec;
    const layout = inspectAwpRuntimeLayout(cwd);
    const currentVersion = readInstalledAppVersion(cwd);

    const { latestVersion, releaseUrl } = await fetchLatestAppReleaseInfo(fetchImpl);
    if (!isNewerStableVersion(latestVersion, currentVersion)) {
      return {
        currentVersion,
        latestVersion,
        updateAvailable: false,
        releaseUrl,
        installMode: layout.installMode,
        canUpgrade: layout.appCanUpgrade,
        upgradeBlockedReason: layout.appUpgradeBlockedReason,
        alreadyLatest: true,
        canManage: true,
      };
    }

    if (!layout.appCanUpgrade) {
      throw makeHttpError(
        layout.appUpgradeBlockedReason || "当前安装方式不支持应用内一键升级",
        409,
      );
    }

    const workDir = await mkdtemp(join(tmpdir(), "awp-app-upgrade-"));
    try {
      if (layout.installMode === "git-source") {
        const statusRes = await execImpl("git", ["status", "--porcelain"], { cwd, timeout: 15_000 });
        if (statusRes.stdout.trim()) {
          throw makeHttpError("Git 工作区存在未提交改动，已拒绝自动升级以免覆盖代码", 409);
        }
        const prevShaRes = await execImpl("git", ["rev-parse", "HEAD"], { cwd, timeout: 15_000 });
        const prevSha = prevShaRes.stdout.trim();
        await execImpl("git", ["fetch", "--tags", "origin"], { cwd, timeout: 60_000 });
        try {
          await execImpl("git", ["checkout", "--detach", `v${latestVersion}`], { cwd, timeout: 30_000 });
          await execImpl("npm", ["install", "--no-audit", "--no-fund"], { cwd, timeout: 240_000 });
          await execImpl("npm", ["run", "build"], { cwd, timeout: 360_000 });
        } catch (err) {
          if (prevSha) {
            try {
              await execImpl("git", ["checkout", "--detach", prevSha], { cwd, timeout: 30_000 });
              await execImpl("npm", ["install", "--no-audit", "--no-fund"], { cwd, timeout: 240_000 });
            } catch {
              // Best-effort rollback
            }
          }
          throw makeHttpError(
            `AWP Git 升级构建失败，已回滚至原提交: ${err instanceof Error ? err.message : String(err)}`,
            502,
          );
        }
      } else {
        // packaged mode: download SHA256SUMS + agent-web-plus-<ver>.tgz and verify checksum
        const archiveName = `agent-web-plus-${latestVersion}.tgz`;
        const baseDownload = `https://github.com/koxircom/agent-web-plus/releases/download/v${latestVersion}`;
        const sumsRes = await fetchWithTrustedRedirects(`${baseDownload}/SHA256SUMS`, fetchImpl, 20_000);
        if (!sumsRes.ok) {
          throw makeHttpError(`获取官方 SHA256SUMS 失败 (HTTP ${sumsRes.status})`, 502);
        }
        const sumsText = await sumsRes.text();
        const expectedSha = parseSha256Sums(sumsText, archiveName);
        if (!expectedSha) {
          throw makeHttpError(`SHA256SUMS 中缺少 ${archiveName} 校验条目`, 502);
        }

        const archiveRes = await fetchWithTrustedRedirects(`${baseDownload}/${archiveName}`, fetchImpl, 120_000);
        if (!archiveRes.ok) {
          throw makeHttpError(`下载官方发行包失败 (HTTP ${archiveRes.status})`, 502);
        }
        const archiveBuf = Buffer.from(await archiveRes.arrayBuffer());
        const actualSha = createHash("sha256").update(archiveBuf).digest("hex").toLowerCase();
        if (actualSha !== expectedSha) {
          throw makeHttpError("官方发行包 SHA-256 校验不匹配，已中止升级", 502);
        }

        const archivePath = join(workDir, archiveName);
        const extractDir = join(workDir, "extract");
        const backupDir = join(workDir, "backup");
        await writeFile(archivePath, archiveBuf);
        await mkdir(extractDir, { recursive: true });
        await mkdir(backupDir, { recursive: true });
        await execImpl("tar", ["-xzf", archivePath, "-C", extractDir], { cwd, timeout: 60_000 });

        const pkgRoot = join(extractDir, "package");
        if (!existsSync(join(pkgRoot, "package.json")) || !existsSync(join(pkgRoot, ".next"))) {
          throw makeHttpError("官方发行包结构不完整（缺少 package.json 或 .next）", 502);
        }

        const entries = await readdir(pkgRoot);
        const backedUp: string[] = [];
        const newlyAdded: string[] = [];
        try {
          for (const entry of entries) {
            if (entry === "node_modules") continue;
            const dest = join(cwd, entry);
            if (existsSync(dest)) {
              await cp(dest, join(backupDir, entry), { recursive: true, force: true });
              backedUp.push(entry);
            } else {
              newlyAdded.push(entry);
            }
            await cp(join(pkgRoot, entry), dest, { recursive: true, force: true });
          }
          await execImpl("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], { cwd, timeout: 240_000 });
        } catch (err) {
          for (const entry of newlyAdded) {
            await rm(join(cwd, entry), { recursive: true, force: true }).catch(() => {});
          }
          for (const entry of backedUp) {
            await cp(join(backupDir, entry), join(cwd, entry), { recursive: true, force: true }).catch(() => {});
          }
          throw makeHttpError(
            `解压或安装发行包依赖失败，已回滚原版本: ${err instanceof Error ? err.message : String(err)}`,
            502,
          );
        }
      }

      const nextVersion = readInstalledAppVersion(cwd);
      const shouldRestart = layout.isDocker || Boolean(deps.scheduleRestart);
      if (shouldRestart) {
        (deps.scheduleRestart ?? defaultScheduleRestart)();
      }
      return {
        currentVersion: nextVersion,
        latestVersion,
        updateAvailable: false,
        releaseUrl,
        installMode: layout.installMode,
        canUpgrade: layout.appCanUpgrade,
        upgraded: true,
        restarting: layout.isDocker,
        restartRequired: !layout.isDocker,
        canManage: true,
      };
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

async function resolveLatestPiSdkRelease(fetchImpl: typeof fetch): Promise<{
  latestVersion: string | null;
  releaseUrl: string | null;
}> {
  const ghRelease = await getLatestPiAgentRelease({ force: true });
  let npmVersion: string | null = null;
  try {
    const res = await fetchImpl(NPM_PI_CODING_LATEST_URL, {
      cache: "no-store",
      headers: { Accept: "application/json", "User-Agent": "agent-web-plus-pi-sdk-updater" },
      signal: AbortSignal.timeout(8_000),
    });
    if (res.ok) {
      const body = (await res.json()) as { version?: unknown };
      npmVersion = normalizeSemver(body?.version);
    }
  } catch {
    // Fallback to GitHub result only
  }

  // Prefer the version actually installable via npm when GitHub release matches or lags npm.
  if (npmVersion && ghRelease.latestVersion) {
    if (isNewerReleaseVersion(npmVersion, ghRelease.latestVersion) || npmVersion === ghRelease.latestVersion) {
      return {
        latestVersion: npmVersion,
        releaseUrl: ghRelease.releaseUrl ?? `https://www.npmjs.com/package/@earendil-works/pi-coding-agent/v/${npmVersion}`,
      };
    }
  }
  if (npmVersion && !ghRelease.latestVersion) {
    return {
      latestVersion: npmVersion,
      releaseUrl: `https://www.npmjs.com/package/@earendil-works/pi-coding-agent/v/${npmVersion}`,
    };
  }
  return ghRelease;
}

export async function upgradePiSdkOrDurable(
  target: "pi" | "durable",
  deps: SelfUpgradeDeps = {},
): Promise<PiAgentUpdateResponse | DurableVersionStatus> {
  return runLocked(async () => {
    await ensureNoActiveTasks(deps);
    const cwd = resolve(deps.cwd ?? process.cwd());
    const fetchImpl = deps.fetchImpl ?? fetch;
    const execImpl = deps.execImpl ?? defaultExec;
    const layout = inspectAwpRuntimeLayout(cwd);

    if (!layout.sdkCanUpgrade) {
      throw makeHttpError(
        layout.sdkUpgradeBlockedReason || "当前部署方式不支持单独原地升级内核依赖",
        409,
      );
    }

    const pkgPath = join(cwd, "package.json");
    const lockPath = join(cwd, "package-lock.json");
    const rootPkg = JSON.parse(await readFile(pkgPath, "utf8")) as {
      dependencies?: Record<string, unknown>;
    };
    const depsMap = rootPkg.dependencies ?? {};

    let latestVersion: string | null = null;
    let releaseUrl: string | null = null;
    let currentVersion: string | null = null;
    let packagesToInstall: string[] = [];

    if (target === "pi") {
      currentVersion = readInstalledPiAgentVersion(cwd);
      const upstream = await resolveLatestPiSdkRelease(fetchImpl);
      latestVersion = upstream.latestVersion;
      releaseUrl = upstream.releaseUrl;
      if (!latestVersion) {
        throw makeHttpError("暂时无法获取 Pi Agent 官方最新版本", 502);
      }
      if (currentVersion && !isNewerReleaseVersion(latestVersion, currentVersion)) {
        return {
          installedVersion: currentVersion,
          latestVersion,
          updateAvailable: false,
          releaseUrl,
          installMode: layout.installMode,
          canUpgrade: layout.sdkCanUpgrade,
          alreadyLatest: true,
          canManage: true,
        } satisfies PiAgentUpdateResponse;
      }
      const presentPiPkgs = PI_SDK_PACKAGE_NAMES.filter((name) => typeof depsMap[name] === "string");
      packagesToInstall = (presentPiPkgs.length > 0 ? presentPiPkgs : ["@earendil-works/pi-coding-agent"]).map(
        (name) => `${name}@${latestVersion}`,
      );
    } else {
      const status = await getDurableUpdateStatus({ cwd, force: true });
      currentVersion = status.installedVersion;
      latestVersion = status.latestVersion;
      releaseUrl = status.releaseUrl;
      if (!latestVersion) {
        throw makeHttpError("暂时无法获取 Pi Durable 官方最新版本", 502);
      }
      if (currentVersion && !isNewerReleaseVersion(latestVersion, currentVersion)) {
        return {
          ...status,
          installMode: layout.installMode,
          canUpgrade: layout.sdkCanUpgrade,
          alreadyLatest: true,
          canManage: true,
        } satisfies DurableVersionStatus;
      }
      packagesToInstall = [`${DURABLE_PACKAGE_NAME}@${latestVersion}`];
    }

    const workDir = await mkdtemp(join(tmpdir(), `awp-${target}-upgrade-`));
    const pkgBackup = join(workDir, "package.json");
    const lockBackup = join(workDir, "package-lock.json");
    await copyFile(pkgPath, pkgBackup);
    const hadLock = existsSync(lockPath);
    if (hadLock) await copyFile(lockPath, lockBackup);

    try {
      await execImpl("npm", ["install", "--no-audit", "--no-fund", "--save-exact", ...packagesToInstall], {
        cwd,
        timeout: 240_000,
      });
      if (existsSync(join(cwd, "scripts", "check-sdk-baseline.cjs"))) {
        await execImpl("node", ["scripts/check-sdk-baseline.cjs"], { cwd, timeout: 30_000 });
      }
      await execImpl("npm", ["run", "build"], { cwd, timeout: 360_000 });
    } catch (err) {
      await copyFile(pkgBackup, pkgPath).catch(() => {});
      if (hadLock) await copyFile(lockBackup, lockPath).catch(() => {});
      try {
        await execImpl("npm", ["install", "--no-audit", "--no-fund"], { cwd, timeout: 240_000 });
      } catch {
        // Best-effort dependency restore
      }
      throw makeHttpError(
        `升级 ${target === "pi" ? "Pi Agent" : "Pi Durable"} 失败，已自动回滚至原版本: ${err instanceof Error ? err.message : String(err)}`,
        502,
      );
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }

    // Sidecar shares /app/node_modules/@earendil-works/*; restart it cleanly when upgraded.
    await (deps.shutdownDurableWorker ?? defaultShutdownDurableWorker)();
    if (layout.isDocker || deps.scheduleRestart) {
      (deps.scheduleRestart ?? defaultScheduleRestart)();
    }

    if (target === "pi") {
      const updatedVersion = readInstalledPiAgentVersion(cwd) ?? latestVersion;
      return {
        installedVersion: updatedVersion,
        latestVersion,
        updateAvailable: false,
        releaseUrl,
        installMode: layout.installMode,
        canUpgrade: layout.sdkCanUpgrade,
        upgraded: true,
        restarting: layout.isDocker,
        restartRequired: !layout.isDocker,
        canManage: true,
      } satisfies PiAgentUpdateResponse;
    }

    const updatedDurable = await getDurableUpdateStatus({ cwd, cachedOnly: true });
    return {
      ...updatedDurable,
      installedVersion: updatedDurable.installedVersion ?? latestVersion,
      updateAvailable: false,
      installMode: layout.installMode,
      canUpgrade: layout.sdkCanUpgrade,
      upgraded: true,
      restarting: layout.isDocker,
      restartRequired: !layout.isDocker,
      canManage: true,
    } satisfies DurableVersionStatus;
  });
}
