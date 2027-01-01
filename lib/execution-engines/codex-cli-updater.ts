import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { execFile, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { chmod, lstat, mkdir, rm, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  readNativeCodexSettings,
  resolveNativeCodexBinaryPath,
  saveNativeCodexSettings,
} from "./codex-native-settings";

const execFileAsync = promisify(execFile);

export const CODEX_NPM_PACKAGE = "@openai/codex";
export const CODEX_NPM_REGISTRY_URL = "https://registry.npmjs.org/@openai/codex/latest";
export const CODEX_RELEASE_URL = "https://www.npmjs.com/package/@openai/codex";

export interface CodexCliInstallProgress {
  state: "idle" | "starting" | "downloading" | "installing" | "verifying" | "completed" | "error";
  message: string;
  targetVersion: string | null;
  startedAt: number;
  updatedAt: number;
  error?: string;
}

export interface CodexCliReleaseStatus {
  installed: boolean;
  binaryPath: string;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string;
  platformSupported: boolean;
  alreadyLatest?: boolean;
  updateError?: string;
  installProgress?: CodexCliInstallProgress | null;
}

const PROGRESS_KEY = Symbol.for("pi-web.codex-cli-install-progress");
const CACHE_KEY = Symbol.for("pi-web.codex-cli-latest-cache");
const LATEST_INFLIGHT_KEY = Symbol.for("pi-web.codex-cli-latest-inflight");
const BIN_VERSION_CACHE_KEY = Symbol.for("pi-web.codex-cli-bin-version-cache");
const globals = globalThis as unknown as Record<symbol, unknown>;

const LATEST_CACHE_TTL_MS = 30 * 60_000;
const LATEST_CACHE_SWR_MS = 6 * 60 * 60_000;
const BIN_VERSION_CACHE_TTL_MS = 10 * 60_000;

interface CodexBinVersionCacheEntry {
  statKey: string;
  version: string;
  expiresAt: number;
}

function getCodexBinVersionCache(): Map<string, CodexBinVersionCacheEntry> {
  if (!(globals[BIN_VERSION_CACHE_KEY] instanceof Map)) {
    globals[BIN_VERSION_CACHE_KEY] = new Map<string, CodexBinVersionCacheEntry>();
  }
  return globals[BIN_VERSION_CACHE_KEY] as Map<string, CodexBinVersionCacheEntry>;
}

export function invalidateCodexCliVersionCache(binaryPath?: string): void {
  const cache = getCodexBinVersionCache();
  if (!binaryPath) {
    cache.clear();
    return;
  }
  cache.delete(binaryPath);
}

export function getCodexCliInstallProgress(): CodexCliInstallProgress | null {
  return (globals[PROGRESS_KEY] as CodexCliInstallProgress | null) ?? null;
}

function setCodexCliInstallProgress(next: CodexCliInstallProgress | null): void {
  globals[PROGRESS_KEY] = next;
}

export function parseCodexCliVersion(rawOutput: string): string | null {
  const match = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(String(rawOutput || ""));
  return match ? match[1] : null;
}

export function compareSemver(a: string | null, b: string | null): number {
  if (!a || !b) return 0;
  const pa = a.split("-")[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split("-")[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export async function readInstalledCodexCliVersion(binaryPath: string): Promise<string | null> {
  try {
    const isPath = binaryPath.includes("/") || binaryPath.includes("\\");
    let statKey: string | null = null;
    if (isPath) {
      if (!existsSync(binaryPath)) return null;
      try {
        const st = statSync(binaryPath);
        statKey = `${st.mtimeMs}:${st.size}`;
      } catch {
        statKey = null;
      }
    }
    const cache = getCodexBinVersionCache();
    const cached = statKey ? cache.get(binaryPath) : undefined;
    if (cached && statKey && cached.statKey === statKey && cached.expiresAt > Date.now()) {
      return cached.version;
    }
    const { stdout, stderr } = await execFileAsync(binaryPath, ["--version"], { timeout: 6_000 });
    const parsed = parseCodexCliVersion(String(stdout || stderr || ""));
    if (parsed && statKey) {
      cache.set(binaryPath, {
        statKey,
        version: parsed,
        expiresAt: Date.now() + BIN_VERSION_CACHE_TTL_MS,
      });
    }
    return parsed;
  } catch {
    return null;
  }
}

async function refreshLatestCodexCliVersion(): Promise<{ version: string | null; error?: string }> {
  const existing = globals[LATEST_INFLIGHT_KEY] as Promise<{ version: string | null; error?: string }> | undefined;
  if (existing) return existing;
  const run = (async (): Promise<{ version: string | null; error?: string }> => {
    try {
      const res = await fetch(CODEX_NPM_REGISTRY_URL, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(6_000),
      });
      if (res.ok) {
        const data = await res.json() as { version?: unknown };
        if (typeof data?.version === "string" && data.version.trim()) {
          const version = data.version.trim();
          globals[CACHE_KEY] = { at: Date.now(), version };
          return { version };
        }
      }
    } catch {
      // Fall back to npm view which honors local npm proxy settings.
    }
    try {
      const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
      const { stdout } = await execFileAsync(npmCmd, ["view", CODEX_NPM_PACKAGE, "version"], { timeout: 10_000 });
      const version = parseCodexCliVersion(String(stdout || ""));
      if (version) {
        globals[CACHE_KEY] = { at: Date.now(), version };
        return { version };
      }
      return { version: null, error: "未能解析官方 @openai/codex 最新版本号" };
    } catch (error) {
      return { version: null, error: error instanceof Error ? error.message : "查询官方 @openai/codex 版本失败" };
    }
  })().finally(() => {
    if (globals[LATEST_INFLIGHT_KEY] === run) {
      delete globals[LATEST_INFLIGHT_KEY];
    }
  });
  globals[LATEST_INFLIGHT_KEY] = run;
  return run;
}

export async function fetchLatestCodexCliVersion(force = false): Promise<{ version: string | null; error?: string }> {
  const cached = globals[CACHE_KEY] as { at: number; version: string } | undefined;
  if (!force && cached) {
    const age = Date.now() - cached.at;
    if (age < LATEST_CACHE_TTL_MS) {
      return { version: cached.version };
    }
    if (age < LATEST_CACHE_SWR_MS) {
      void refreshLatestCodexCliVersion().catch(() => {});
      return { version: cached.version };
    }
  }
  return refreshLatestCodexCliVersion();
}

export async function getCodexCliReleaseStatus(options: {
  localOnly?: boolean;
  force?: boolean;
  agentDir?: string;
} = {}): Promise<CodexCliReleaseStatus> {
  const settings = await readNativeCodexSettings({ agentDir: options.agentDir });
  const binaryPath = resolveNativeCodexBinaryPath(settings, options.agentDir);
  const installedVersion = await readInstalledCodexCliVersion(binaryPath);
  const installed = Boolean(installedVersion);
  const progress = getCodexCliInstallProgress();

  let latestVersion: string | null = null;
  let updateError: string | undefined;
  if (!options.localOnly) {
    const latest = await fetchLatestCodexCliVersion(Boolean(options.force));
    latestVersion = latest.version;
    updateError = latest.error;
  } else {
    const cached = globals[CACHE_KEY] as { at: number; version: string } | undefined;
    latestVersion = cached?.version ?? null;
  }

  const updateAvailable = Boolean(
    latestVersion && (!installedVersion || compareSemver(latestVersion, installedVersion) > 0),
  );

  return {
    installed,
    binaryPath,
    installedVersion,
    latestVersion,
    updateAvailable,
    releaseUrl: CODEX_RELEASE_URL,
    platformSupported: process.platform === "linux" || process.platform === "darwin" || process.platform === "win32",
    ...(installed && latestVersion && !updateAvailable ? { alreadyLatest: true } : {}),
    ...(updateError ? { updateError } : {}),
    installProgress: progress,
  };
}

export function resolveCodexInstallPaths(agentDir = getAgentDir()): { prefixDir: string; binLink: string; binTarget: string } {
  const prefixDir = join(agentDir, "codex-cli");
  const binName = process.platform === "win32" ? "codex.cmd" : "codex";
  const binLink = join(agentDir, "bin", binName);
  const binTarget = join(prefixDir, "node_modules", ".bin", binName);
  return { prefixDir, binLink, binTarget };
}

async function runInstallJob(targetVersion: string | null, agentDir: string): Promise<void> {
  const startedAt = Date.now();
  const { prefixDir, binLink, binTarget } = resolveCodexInstallPaths(agentDir);
  try {
    setCodexCliInstallProgress({
      state: "downloading",
      message: targetVersion ? `正在从 npm 下载安装 @openai/codex@${targetVersion}…` : "正在从 npm 下载安装官方 @openai/codex…",
      targetVersion,
      startedAt,
      updatedAt: Date.now(),
    });
    await mkdir(prefixDir, { recursive: true });
    await mkdir(dirname(binLink), { recursive: true });

    const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
    const pkgSpec = targetVersion ? `${CODEX_NPM_PACKAGE}@${targetVersion}` : `${CODEX_NPM_PACKAGE}@latest`;
    const args = ["install", "--no-audit", "--no-fund", "--prefix", prefixDir, pkgSpec];

    await new Promise<void>((resolvePromise, rejectPromise) => {
      const child = spawn(npmCmd, args, {
        env: { ...process.env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderrTail = "";
      let stdoutTail = "";
      const timer = setTimeout(() => {
        if (!child.killed) child.kill("SIGTERM");
        rejectPromise(new Error("安装 @openai/codex 超时（超过 180 秒），请检查容器网络代理"));
      }, 180_000);

      child.stdout?.on("data", (buf: Buffer) => {
        stdoutTail = (stdoutTail + buf.toString("utf8")).slice(-1200);
        setCodexCliInstallProgress({
          state: "installing",
          message: targetVersion ? `正在安装 @openai/codex@${targetVersion}…` : "正在安装 @openai/codex…",
          targetVersion,
          startedAt,
          updatedAt: Date.now(),
        });
      });
      child.stderr?.on("data", (buf: Buffer) => {
        stderrTail = (stderrTail + buf.toString("utf8")).slice(-1200);
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        rejectPromise(err);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        if (code === 0) resolvePromise();
        else rejectPromise(new Error(stderrTail.trim() || stdoutTail.trim() || `npm install exited with code ${code}`));
      });
    });

    setCodexCliInstallProgress({
      state: "verifying",
      message: "正在校验内置 Codex CLI 可执行文件…",
      targetVersion,
      startedAt,
      updatedAt: Date.now(),
    });

    if (!existsSync(binTarget)) {
      throw new Error(`安装完成但未找到可执行文件：${binTarget}`);
    }
    if (process.platform !== "win32") {
      await chmod(binTarget, 0o755).catch(() => {});
      const linkStat = await lstat(binLink).catch(() => null);
      if (linkStat) await rm(binLink, { force: true });
      await symlink(binTarget, binLink);
    }

    const effectiveBin = process.platform === "win32" ? binTarget : binLink;
    invalidateCodexCliVersionCache();
    const verifiedVersion = await readInstalledCodexCliVersion(effectiveBin);
    if (!verifiedVersion) {
      throw new Error("Codex CLI 已下载但无法执行 --version，请检查容器架构兼容性");
    }

    await saveNativeCodexSettings({ binaryPath: effectiveBin }, { agentDir });
    setCodexCliInstallProgress({
      state: "completed",
      message: `官方 Codex CLI v${verifiedVersion} 已就绪`,
      targetVersion: verifiedVersion,
      startedAt,
      updatedAt: Date.now(),
    });
  } catch (error) {
    setCodexCliInstallProgress({
      state: "error",
      message: "安装或升级 Codex CLI 失败",
      targetVersion,
      startedAt,
      updatedAt: Date.now(),
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const ACTIVE_STATES = new Set(["starting", "downloading", "installing", "verifying"]);

export async function startCodexCliInstallJob(options: { agentDir?: string } = {}): Promise<{
  accepted: boolean;
  status: CodexCliReleaseStatus;
}> {
  const agentDir = options.agentDir || getAgentDir();
  const existing = getCodexCliInstallProgress();
  if (existing && ACTIVE_STATES.has(existing.state)) {
    return { accepted: false, status: await getCodexCliReleaseStatus({ localOnly: true, agentDir }) };
  }

  const current = await getCodexCliReleaseStatus({ force: true, agentDir });
  if (current.installed && current.latestVersion && !current.updateAvailable) {
    return { accepted: false, status: { ...current, alreadyLatest: true } };
  }

  const targetVersion = current.latestVersion;
  setCodexCliInstallProgress({
    state: "starting",
    message: targetVersion ? `正在准备安装 Codex CLI v${targetVersion}…` : "正在准备安装官方 Codex CLI…",
    targetVersion,
    startedAt: Date.now(),
    updatedAt: Date.now(),
  });

  void runInstallJob(targetVersion, agentDir);
  return {
    accepted: true,
    status: await getCodexCliReleaseStatus({ localOnly: true, agentDir }),
  };
}
