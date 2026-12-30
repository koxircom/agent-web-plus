import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getPiWebReleaseUrl, getPiWebVersionFromReleaseRedirect, isNewerStableVersion, PI_WEB_LATEST_RELEASE_URL } from "./app-update.ts";
import { getDurableUpdateStatus } from "./durable-update.ts";
import { getDurableWorkerClient } from "./durable-worker-client.ts";
import { getRunningAcpSessionIds } from "./execution-engines/acp-engine.ts";
import { getLatestPiAgentRelease } from "./pi-update.ts";
import { isNewerReleaseVersion } from "./release-version.ts";
import { getRunningRpcSessionIds } from "./rpc-manager.ts";
import type { AwpInstallMode, AppUpdateResponse, DurableVersionStatus, PiAgentUpdateResponse } from "./api-types.ts";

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

export type CommandLineHandler = (line: string, stream: "stdout" | "stderr") => void;

export type CommandExecFn = (
  command: string,
  args: string[],
  options: { cwd: string; timeout?: number; onLine?: CommandLineHandler },
) => Promise<{ stdout: string; stderr: string }>;

export type RuntimeUpgradeTarget = "app" | "pi" | "durable";
export type RuntimeUpgradePhase =
  | "idle"
  | "queued"
  | "preparing"
  | "resolving"
  | "downloading"
  | "installing"
  | "verifying"
  | "building"
  | "restarting"
  | "completed"
  | "error";

export interface RuntimeUpgradeProgress {
  target: RuntimeUpgradeTarget;
  state: RuntimeUpgradePhase;
  message: string;
  targetVersion: string | null;
  startedAt: number;
  updatedAt: number;
  percent: number | null;
  completedUnits: number;
  totalUnits: number | null;
  speed: string | null;
  detail: string | null;
  logs: string[];
  error: string | null;
  result: Record<string, unknown> | null;
}

export interface SelfUpgradeDeps {
  cwd?: string;
  fetchImpl?: typeof fetch;
  execImpl?: CommandExecFn;
  scheduleRestart?: () => void;
  scheduleWindowsRestart?: (cwd: string) => void;
  platform?: NodeJS.Platform;
  layoutOverrides?: Partial<Pick<AwpRuntimeLayout, "isSourceTree" | "hasGitRepo" | "hasNextBuild" | "isDocker" | "packageWritable">>;
  getRunningTasks?: () => Promise<number>;
  shutdownDurableWorker?: () => Promise<void>;
  deferRestart?: boolean;
}

type QueuedRuntimeUpgrade = {
  target: "pi" | "durable";
  deps: SelfUpgradeDeps;
};

const globals = globalThis as typeof globalThis & {
  __awpSelfUpgradeInFlight?: Promise<unknown> | null;
  __awpRuntimeUpgradeProgress?: Partial<Record<RuntimeUpgradeTarget, RuntimeUpgradeProgress>>;
  __awpRuntimeUpgradeQueue?: QueuedRuntimeUpgrade[];
  __awpRuntimeUpgradeQueueRunning?: boolean;
  __awpRuntimeUpgradePendingRestart?: (() => void) | null;
};

const MAX_PROGRESS_LOGS = 8;
const PROGRESS_FILE_NAME = "runtime-upgrade-progress.json";
const PROGRESS_TTL_MS = 30 * 60 * 1000;

function getProgressStore(): Partial<Record<RuntimeUpgradeTarget, RuntimeUpgradeProgress>> {
  globals.__awpRuntimeUpgradeProgress ??= {};
  return globals.__awpRuntimeUpgradeProgress;
}

function resolveUpgradeProgressFile(): string {
  const envDir = process.env.PI_CODING_AGENT_DIR || process.env.PI_AGENT_DIR;
  const agentDir = envDir && envDir.trim() ? resolve(envDir.trim()) : join(homedir(), ".pi", "agent");
  return join(agentDir, "state", PROGRESS_FILE_NAME);
}

function readPersistedProgressStore(): Partial<Record<RuntimeUpgradeTarget, RuntimeUpgradeProgress>> {
  try {
    const file = resolveUpgradeProgressFile();
    if (!existsSync(file)) return {};
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Record<RuntimeUpgradeTarget, RuntimeUpgradeProgress>>;
    const now = Date.now();
    const result: Partial<Record<RuntimeUpgradeTarget, RuntimeUpgradeProgress>> = {};
    for (const key of ["app", "pi", "durable"] as const) {
      const item = raw?.[key];
      if (!item || typeof item !== "object") continue;
      if (item.state === "queued") continue;
      if (typeof item.updatedAt !== "number" || now - item.updatedAt > PROGRESS_TTL_MS) continue;
      result[key] = item;
    }
    return result;
  } catch {
    return {};
  }
}

function writePersistedProgress(target: RuntimeUpgradeTarget, progress: RuntimeUpgradeProgress): void {
  try {
    const file = resolveUpgradeProgressFile();
    const store = readPersistedProgressStore();
    store[target] = progress;
    const dir = dirname(file);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify(store), "utf8");
  } catch {
    // Best-effort persistence
  }
}

export function getRuntimeUpgradeProgress(target: RuntimeUpgradeTarget): RuntimeUpgradeProgress | null {
  const live = getProgressStore()[target];
  if (live) return live;
  const persisted = readPersistedProgressStore()[target];
  if (!persisted) return null;
  // 服务重启后内存进度丢失：若持久化状态为 restarting 且服务已恢复响应，则视为已完成。
  if (persisted.state === "restarting" && Date.now() - persisted.updatedAt > 4000) {
    const restarting = persisted.result?.restarting === true;
    const completed: RuntimeUpgradeProgress = {
      ...persisted,
      state: "completed",
      percent: 100,
      message: restarting ? (persisted.message || "升级完成，服务已重启") : "升级完成",
      updatedAt: Date.now(),
    };
    getProgressStore()[target] = completed;
    return completed;
  }
  return persisted;
}

function updateProgress(
  target: RuntimeUpgradeTarget,
  patch: Partial<Omit<RuntimeUpgradeProgress, "target">>,
): RuntimeUpgradeProgress {
  const store = getProgressStore();
  const now = Date.now();
  const prev = store[target];
  const base: RuntimeUpgradeProgress = prev ?? {
    target,
    state: "idle",
    message: "",
    targetVersion: null,
    startedAt: now,
    updatedAt: now,
    percent: null,
    completedUnits: 0,
    totalUnits: null,
    speed: null,
    detail: null,
    logs: [],
    error: null,
    result: null,
  };
  const next: RuntimeUpgradeProgress = { ...base, ...patch, target, updatedAt: now };
  store[target] = next;
  if (
    !prev
    || prev.state !== next.state
    || next.state === "restarting"
    || next.state === "completed"
    || next.state === "error"
  ) {
    writePersistedProgress(target, next);
  }
  return next;
}

function appendProgressLog(target: RuntimeUpgradeTarget, line: string): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  const prev = getProgressStore()[target];
  const logs = [...(prev?.logs ?? []), trimmed.slice(0, 240)].slice(-MAX_PROGRESS_LOGS);
  updateProgress(target, { logs });
}

export function extractNpmPackageFromUrl(url: string): string | null {
  try {
    // npm http cache @scope/name@1.2.3 5ms (cache hit)
    if (/^(@[^/@\s]+\/)?[^/@\s]+@[^@\s]+$/.test(url)) {
      return url.replace(/@[^@]+$/, "");
    }
    const parsed = new URL(url);
    const pathname = decodeURIComponent(parsed.pathname);
    const tarball = /^\/((?:@[^/]+\/)?[^/]+)\/-\//.exec(pathname);
    if (tarball) return tarball[1];
    const meta = /^\/((?:@[^/]+\/)?[^/]+)\/?$/.exec(pathname);
    return meta ? meta[1] : null;
  } catch {
    return null;
  }
}

export function createNpmProgressLineHandler(
  target: RuntimeUpgradeTarget,
  startedAt: number,
  options: { mode?: "resolve" | "install" } = {},
): (line: string) => void {
  const mode = options.mode ?? "install";
  let tarballs = 0;
  let metadata = 0;
  const WINDOW_MS = 4000;
  const tarballTimes: number[] = [];
  const metadataTimes: number[] = [];
  const rateOf = (times: number[], total: number, now: number): number => {
    while (times.length > 0 && now - times[0] > WINDOW_MS) times.shift();
    const elapsedSec = Math.max(0.2, (now - startedAt) / 1000);
    if (times.length > 0) {
      const windowSec = Math.max(0.5, Math.min(WINDOW_MS / 1000, elapsedSec));
      return times.length / windowSec;
    }
    return total / elapsedSec;
  };
  return (line: string) => {
    const fetchMatch = /http (?:fetch GET (?:200|304)|cache) (\S+)/.exec(line);
    if (fetchMatch) {
      const url = fetchMatch[1];
      const isCacheLine = /\bhttp cache\b/.test(line);
      const isTarball = isCacheLine || /\.tgz(?:\?|$)/.test(url);
      const now = Date.now();
      const pkg = extractNpmPackageFromUrl(url);
      if (mode === "resolve") {
        metadata += 1;
        metadataTimes.push(now);
        updateProgress(target, {
          state: "resolving",
          message: `正在解析依赖元数据（${metadata} 个请求）…`,
          speed: `${rateOf(metadataTimes, metadata, now).toFixed(1)} 请求/秒`,
          detail: pkg ? `${pkg}（元数据）` : null,
        });
        return;
      }
      if (isTarball) {
        tarballs += 1;
        tarballTimes.push(now);
      } else {
        metadata += 1;
        metadataTimes.push(now);
      }
      const prev = getProgressStore()[target];
      const total = prev?.totalUnits ?? null;
      const percent = total && total > 0 ? Math.min(99, Math.round((tarballs / total) * 100)) : null;
      updateProgress(target, {
        state: "downloading",
        message: tarballs > 0
          ? `正在下载依赖（已获取 ${tarballs} 个包${total ? ` / 共 ${total} 个` : ""}）`
          : `正在解析依赖元数据（${metadata} 个请求）…`,
        completedUnits: tarballs,
        percent,
        speed: tarballs > 0
          ? `${rateOf(tarballTimes, tarballs, now).toFixed(1)} 包/秒`
          : metadata > 0
            ? `${rateOf(metadataTimes, metadata, now).toFixed(1)} 请求/秒`
            : null,
        detail: pkg ? `${pkg}${isTarball ? "" : "（元数据）"}` : null,
      });
      return;
    }
    const added = /^added (\d+) packages? in /.exec(line);
    if (added) {
      const total = Number(added[1]);
      updateProgress(target, {
        state: "installing",
        message: `依赖安装完成（共 ${total} 个包），正在收尾…`,
        completedUnits: total,
        totalUnits: total,
        percent: 99,
      });
    }
  };
}

export function createBuildProgressLineHandler(target: RuntimeUpgradeTarget): (line: string) => void {
  return (line: string) => {
    if (/Creating an optimized production build/i.test(line)) {
      updateProgress(target, { state: "building", message: "正在编译 Next.js 生产构建…", percent: 82 });
      return;
    }
    const staticMatch = /Generating static pages \((\d+)\/(\d+)\)/i.exec(line);
    if (staticMatch) {
      const done = Number(staticMatch[1]);
      const total = Number(staticMatch[2]);
      updateProgress(target, {
        state: "building",
        message: `正在生成静态页面（${done}/${total}）…`,
        percent: total > 0 ? 85 + Math.round((done / total) * 10) : 88,
        completedUnits: done,
        totalUnits: total > 0 ? total : null,
      });
      return;
    }
    if (/Compiled (successfully|with warnings)/i.test(line)) {
      updateProgress(target, { state: "building", message: "编译完成，正在生成页面与优化产物…", percent: 88 });
      return;
    }
    if (/Finalizing page optimization|Collecting build traces/i.test(line)) {
      updateProgress(target, { state: "building", message: "正在优化构建产物…", percent: 94 });
    }
  };
}

export function resolveExecInvocation(
  command: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  comspec: string = process.env.ComSpec || "cmd.exe",
): { command: string; args: string[] } {
  // Windows 上 Node 的 execFile 不能直接启动 npm.cmd（会抛 spawn EINVAL），
  // 统一通过 cmd.exe /d /s /c 调用 npm，保证一键升级在 Windows 可用。
  if (platform === "win32" && command === "npm") {
    return { command: comspec, args: ["/d", "/s", "/c", "npm", ...args] };
  }
  return { command, args };
}

function killProcessTree(child: ReturnType<typeof spawn>): void {
  if (child.pid && process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } catch {
      // Fall through to child.kill
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Best-effort
  }
}

async function defaultExec(
  command: string,
  args: string[],
  options: { cwd: string; timeout?: number; onLine?: CommandLineHandler },
): Promise<{ stdout: string; stderr: string }> {
  const invocation = resolveExecInvocation(command, args);
  return await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd: options.cwd,
      env: process.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let stdoutBuf = "";
    let stderrBuf = "";
    let settled = false;
    let timedOut = false;
    const timeoutMs = options.timeout ?? 180_000;
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);

    const consume = (stream: "stdout" | "stderr", chunk: Buffer | string) => {
      const text = chunk.toString();
      if (stream === "stdout") stdout += text;
      else stderr += text;
      if (!options.onLine) return;
      const prev = stream === "stdout" ? stdoutBuf : stderrBuf;
      const combined = prev + text;
      const lines = combined.split(/\r?\n/);
      const tail = lines.pop() ?? "";
      if (stream === "stdout") stdoutBuf = tail;
      else stderrBuf = tail;
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) options.onLine(trimmed, stream);
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => consume("stdout", chunk));
    child.stderr?.on("data", (chunk: Buffer) => consume("stderr", chunk));
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (options.onLine) {
        if (stdoutBuf.trim()) options.onLine(stdoutBuf.trim(), "stdout");
        if (stderrBuf.trim()) options.onLine(stderrBuf.trim(), "stderr");
      }
      if (timedOut) {
        rejectPromise(new Error(`命令执行超时（${Math.round(timeoutMs / 1000)}s）`));
        return;
      }
      if (code === 0) {
        resolvePromise({ stdout, stderr });
        return;
      }
      const detail = (stderr || stdout || `退出码 ${code}`).trim().split(/\r?\n/).slice(-6).join(" | ");
      rejectPromise(new Error(detail.slice(0, 800)));
    });
  });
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
    // 无 Git 的本地源码/容器部署（如 30141/30142）同样运行 .next 构建产物；
    // 只要构建产物存在且目录可写，即可用官方发行包覆盖运行产物完成升级，
    // 源码目录中的 app/components 等不会被删除，升级失败自动回滚。
    appCanUpgrade = packageWritable && hasNextBuild;
    if (!hasNextBuild) {
      appUpgradeBlockedReason = "当前本地源码部署缺少 .next 构建产物，无法应用官方发行包升级";
    } else if (!packageWritable) {
      appUpgradeBlockedReason = "源码目录无写入权限，无法自动更新";
    }
  }

  // 打包发行版（如 Windows npm 全局安装）同样带有 node_modules 中的 Pi 核心依赖，
  // 只要安装目录可写就允许单独原地升级 Pi / Durable；升级后无需 next build。
  const hasBundledSdk = existsSync(join(resolved, "node_modules", "@earendil-works", "pi-coding-agent", "package.json"))
    || existsSync(join(resolved, "node_modules", "@earendil-works", "pi-durable", "package.json"));

  let sdkCanUpgrade = false;
  let sdkUpgradeBlockedReason: string | null = null;
  if (!packageWritable) {
    sdkCanUpgrade = false;
    sdkUpgradeBlockedReason = "当前运行用户对 package.json 无写入权限";
  } else if (!isSourceTree && !hasBundledSdk) {
    sdkCanUpgrade = false;
    sdkUpgradeBlockedReason = "未检测到可升级的 Pi 核心依赖（node_modules/@earendil-works）";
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

function defaultScheduleWindowsRestart(cwd: string): void {
  const entry = join(cwd, "bin", "agent-web.js");
  if (!existsSync(entry)) {
    defaultScheduleRestart();
    return;
  }
  const port = process.env.PI_WEB_PORT || "";
  const hostname = process.env.PI_WEB_HOSTNAME || "127.0.0.1";
  const helper = [
    'const { spawn } = require("node:child_process");',
    'const net = require("node:net");',
    'const [oldPid, entry, port, hostname, cwd] = process.argv.slice(1);',
    'const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));',
    'const isPortFree = () => new Promise((resolve) => {',
    '  if (!port) return resolve(true);',
    '  const socket = net.connect({ port: Number(port), host: "127.0.0.1" });',
    '  const done = (free) => { try { socket.destroy(); } catch {} resolve(free); };',
    '  socket.once("connect", () => done(false));',
    '  socket.once("error", () => done(true));',
    '  setTimeout(() => done(true), 700);',
    '});',
    '(async () => {',
    '  const deadline = Date.now() + 30000;',
    '  while (Date.now() < deadline) {',
    '    await sleep(350);',
    '    let alive = true;',
    '    try { process.kill(Number(oldPid), 0); } catch { alive = false; }',
    '    if (!alive && (await isPortFree())) break;',
    '  }',
    '  const args = [entry];',
    '  if (port) args.push("--port", port);',
    '  if (hostname) args.push("--hostname", hostname);',
    '  args.push("--no-open");',
    '  const child = spawn(process.execPath, args, { cwd, detached: true, stdio: "ignore", windowsHide: true, env: process.env });',
    '  child.unref();',
    '})().catch(() => {});',
  ].join("\n");
  try {
    const child = spawn(process.execPath, ["-e", helper, String(process.pid), entry, port, hostname, cwd], {
      cwd,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch {
    // Best-effort: still exit so an external supervisor can restart the service.
  }
  setTimeout(() => process.exit(0), 350);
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
    headers: { "User-Agent": "agent-web-plus-update-check" },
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
    const layout = inspectAwpRuntimeLayout(cwd, deps.layoutOverrides);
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
      const platform = deps.platform ?? process.platform;
      const isWindows = platform === "win32";
      let willRestart = false;
      if (isWindows) {
        // Windows 本地 packaged 安装：由独立 helper 等待旧进程退出并重新拉起，
        // 避免一键升级后仍停留在“请手动重启服务生效”。
        (deps.scheduleWindowsRestart ?? defaultScheduleWindowsRestart)(cwd);
        willRestart = true;
      } else if (layout.isDocker || Boolean(deps.scheduleRestart)) {
        (deps.scheduleRestart ?? defaultScheduleRestart)();
        willRestart = true;
      }
      return {
        currentVersion: nextVersion,
        latestVersion,
        updateAvailable: false,
        releaseUrl,
        installMode: layout.installMode,
        canUpgrade: layout.appCanUpgrade,
        upgraded: true,
        restarting: willRestart,
        restartRequired: !willRestart,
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
    const startedAt = Date.now();
    const label = target === "pi" ? "Pi Agent" : "Pi Durable";
    updateProgress(target, {
      state: "preparing",
      message: `正在准备升级 ${label}…`,
      targetVersion: null,
      startedAt,
      percent: 0,
      completedUnits: 0,
      totalUnits: null,
      speed: null,
      detail: null,
      logs: [],
      error: null,
      result: null,
    });
    try {
      return await runUpgrade();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      updateProgress(target, { state: "error", message, error: message, speed: null });
      throw error;
    }

    async function runUpgrade(): Promise<PiAgentUpdateResponse | DurableVersionStatus> {
    await ensureNoActiveTasks(deps);
    updateProgress(target, { state: "resolving", message: `正在获取 ${label} 官方最新版本…`, percent: 3 });
    const cwd = resolve(deps.cwd ?? process.cwd());
    const fetchImpl = deps.fetchImpl ?? fetch;
    const execImpl = deps.execImpl ?? defaultExec;
    const layout = inspectAwpRuntimeLayout(cwd, deps.layoutOverrides);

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
      updateProgress(target, {
        targetVersion: latestVersion,
        message: `准备升级 Pi Agent 至 v${latestVersion}…`,
        percent: 8,
      });
      if (currentVersion && !isNewerReleaseVersion(latestVersion, currentVersion)) {
        updateProgress(target, {
          state: "completed",
          message: `已是最新版本 v${currentVersion}`,
          percent: 100,
        });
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
      updateProgress(target, {
        targetVersion: latestVersion,
        message: `准备升级 Pi Durable 至 v${latestVersion}…`,
        percent: 8,
      });
      if (currentVersion && !isNewerReleaseVersion(latestVersion, currentVersion)) {
        updateProgress(target, {
          state: "completed",
          message: `已是最新版本 v${currentVersion}`,
          percent: 100,
        });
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

    const installArgs = ["install", "--no-audit", "--no-fund", "--save-exact", "--loglevel=http", "--prefer-online"];
    if (layout.isSourceTree) installArgs.push("--include=dev");
    else installArgs.push("--omit=dev");
    if (!hadLock) installArgs.push("--no-package-lock");
    const installStartedAt = Date.now();
    try {
      // 源码模式可能需要补齐容器重启后被裁剪的 devDependencies（typescript/tailwindcss 等），
      // 先 dry-run 获取本次需要变更的包总数，用于展示真实进度条。
      if (layout.isSourceTree) {
        updateProgress(target, { state: "resolving", message: "正在解析需要安装的依赖数量…", percent: 6 });
        try {
          const dryRunProgress = createNpmProgressLineHandler(target, installStartedAt, { mode: "resolve" });
          const dryRun = await execImpl(
            "npm",
            ["install", "--dry-run", "--json", "--no-audit", "--no-fund", "--save-exact", "--include=dev", "--prefer-online", "--loglevel=http", ...packagesToInstall],
            {
              cwd,
              timeout: 180_000,
              onLine: (line, stream) => {
                if (stream === "stderr" || /http (?:fetch GET (?:200|304)|cache) /.test(line)) dryRunProgress(line);
              },
            },
          );
          const parsed = JSON.parse(dryRun.stdout) as { added?: unknown[]; changed?: unknown[]; removed?: unknown[] };
          const totalUnits = (parsed.added?.length ?? 0) + (parsed.changed?.length ?? 0) + (parsed.removed?.length ?? 0);
          if (totalUnits > 0) {
            updateProgress(target, { totalUnits, message: `准备下载并安装 ${totalUnits} 个依赖包…`, percent: 8 });
          }
        } catch {
          // dry-run 仅用于估算进度，失败不影响正式安装
        }
      }
      updateProgress(target, {
        state: "downloading",
        message: layout.isSourceTree ? "正在下载并安装依赖…" : `正在下载并安装 ${label} 依赖…`,
        percent: 10,
        detail: packagesToInstall.join(", "),
      });
      const npmLineHandler = createNpmProgressLineHandler(target, installStartedAt);
      await execImpl("npm", [...installArgs, ...packagesToInstall], {
        cwd,
        timeout: 600_000,
        onLine: (line) => {
          npmLineHandler(line);
          if (/http (?:fetch GET (?:200|304)|cache)|^added \d+ packages? in /.test(line)) return;
          if (/^npm (warn|error)/i.test(line)) appendProgressLog(target, line);
        },
      });
      updateProgress(target, { state: "verifying", message: "依赖安装完成，正在校验版本基线…", percent: 78, speed: null, detail: null });
      if (layout.isSourceTree && existsSync(join(cwd, "scripts", "check-sdk-baseline.cjs"))) {
        await execImpl("node", ["scripts/check-sdk-baseline.cjs"], { cwd, timeout: 60_000 });
      }
      // 预编译发行版（Windows npm 全局安装等）没有源码树，无需也无法执行 next build；
      // 运行时通过 serverExternalPackages / durable worker 直接从 node_modules 加载新版依赖。
      if (layout.isSourceTree) {
        updateProgress(target, { state: "building", message: "正在构建 AWP 生产产物（Next.js）…", percent: 80, speed: null, detail: null });
        const buildLineHandler = createBuildProgressLineHandler(target);
        await execImpl("npm", ["run", "build"], {
          cwd,
          timeout: 600_000,
          onLine: (line) => {
            buildLineHandler(line);
            if (/error|failed/i.test(line)) appendProgressLog(target, line);
          },
        });
        updateProgress(target, { state: "verifying", message: "生产构建完成，正在收尾…", percent: 96 });
      }
    } catch (err) {
      await copyFile(pkgBackup, pkgPath).catch(() => {});
      if (hadLock) await copyFile(lockBackup, lockPath).catch(() => {});
      try {
        updateProgress(target, { state: "verifying", message: "升级失败，正在回滚依赖…", speed: null });
        const restoreArgs = ["install", "--no-audit", "--no-fund", "--loglevel=error", "--prefer-offline"];
        if (layout.isSourceTree) restoreArgs.push("--include=dev");
        else restoreArgs.push("--omit=dev");
        if (!hadLock) restoreArgs.push("--no-package-lock");
        await execImpl("npm", restoreArgs, { cwd, timeout: 600_000 });
      } catch {
        // Best-effort dependency restore
      }
      throw makeHttpError(
        `升级 ${label} 失败，已自动回滚至原版本: ${err instanceof Error ? err.message : String(err)}`,
        502,
      );
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }

    // Sidecar shares /app/node_modules/@earendil-works/*; restart it cleanly when upgraded.
    if (!deps.deferRestart) {
      await (deps.shutdownDurableWorker ?? defaultShutdownDurableWorker)();
    }
    const platform = deps.platform ?? process.platform;
    const shouldRestartInPlace = layout.isDocker || Boolean(deps.scheduleRestart);
    const shouldRestartOnWindows = !shouldRestartInPlace
      && platform === "win32"
      && !layout.isSourceTree
      && existsSync(join(cwd, "bin", "agent-web.js"));
    const willRestart = shouldRestartInPlace || shouldRestartOnWindows;
    const deferredRestart = willRestart && deps.deferRestart === true;
    if (willRestart) {
      const triggerRestart = () => {
        if (shouldRestartInPlace) {
          (deps.scheduleRestart ?? defaultScheduleRestart)();
        } else {
          (deps.scheduleWindowsRestart ?? defaultScheduleWindowsRestart)(cwd);
        }
      };
      if (deferredRestart) {
        globals.__awpRuntimeUpgradePendingRestart = triggerRestart;
      } else {
        triggerRestart();
      }
    }
    updateProgress(target, {
      state: deferredRestart ? "completed" : willRestart ? "restarting" : "completed",
      message: deferredRestart
        ? `已升级至 v${latestVersion}，等待队列中的其他组件完成后统一重启…`
        : willRestart
          ? `升级完成，正在重启服务以加载 v${latestVersion}…`
          : `已升级至 v${latestVersion}`,
      percent: deferredRestart ? 100 : willRestart ? 98 : 100,
      speed: null,
    });

    if (target === "pi") {
      const updatedVersion = readInstalledPiAgentVersion(cwd) ?? latestVersion;
      const payload = {
        installedVersion: updatedVersion,
        latestVersion,
        updateAvailable: false,
        releaseUrl,
        installMode: layout.installMode,
        canUpgrade: layout.sdkCanUpgrade,
        upgraded: true,
        restarting: willRestart,
        restartRequired: !willRestart,
        canManage: true,
      } satisfies PiAgentUpdateResponse;
      updateProgress(target, {
        state: deferredRestart ? "completed" : willRestart ? "restarting" : "completed",
        message: deferredRestart
          ? `已升级至 v${updatedVersion}，等待队列中的其他组件完成后统一重启…`
          : willRestart ? `已升级至 v${updatedVersion}，正在重启服务…` : `已升级至 v${updatedVersion}`,
        percent: deferredRestart ? 100 : willRestart ? 98 : 100,
        result: payload as unknown as Record<string, unknown>,
      });
      return payload;
    }

    const updatedDurable = await getDurableUpdateStatus({ cwd, cachedOnly: true });
    const durableInstalled = updatedDurable.installedVersion ?? latestVersion;
    const durablePayload = {
      ...updatedDurable,
      installedVersion: updatedDurable.installedVersion ?? latestVersion,
      updateAvailable: false,
      installMode: layout.installMode,
      canUpgrade: layout.sdkCanUpgrade,
      upgraded: true,
      restarting: willRestart,
      restartRequired: !willRestart,
      canManage: true,
    } satisfies DurableVersionStatus;
    updateProgress(target, {
      state: deferredRestart ? "completed" : willRestart ? "restarting" : "completed",
      message: deferredRestart
        ? `已升级至 v${durableInstalled}，等待队列中的其他组件完成后统一重启…`
        : willRestart ? `已升级至 v${durableInstalled}，正在重启服务…` : `已升级至 v${durableInstalled}`,
      percent: deferredRestart ? 100 : willRestart ? 98 : 100,
      result: durablePayload as unknown as Record<string, unknown>,
    });
    return durablePayload;
    }
  });
}

const ACTIVE_UPGRADE_PHASES = new Set<RuntimeUpgradePhase>([
  "queued",
  "preparing",
  "resolving",
  "downloading",
  "installing",
  "verifying",
  "building",
  "restarting",
]);

function resolveUpgradeInstalledVersion(record: Record<string, unknown>): string | null {
  if (typeof record.installedVersion === "string") return record.installedVersion;
  if (typeof record.latestVersion === "string") return record.latestVersion;
  return null;
}

async function drainRuntimePackageUpgradeQueue(): Promise<void> {
  if (globals.__awpRuntimeUpgradeQueueRunning) return;
  globals.__awpRuntimeUpgradeQueueRunning = true;
  const queue = globals.__awpRuntimeUpgradeQueue ??= [];
  const restartEntries: Array<{ target: "pi" | "durable"; record: Record<string, unknown> }> = [];
  let restartDeps: SelfUpgradeDeps | null = null;
  try {
    while (queue.length > 0) {
      const { target, deps } = queue.shift()!;
      const label = target === "pi" ? "Pi Agent" : "Pi Durable";
      const now = Date.now();
      updateProgress(target, {
        state: "preparing",
        message: `正在启动 ${label} 升级任务…`,
        targetVersion: null,
        startedAt: now,
        percent: 0,
        completedUnits: 0,
        totalUnits: null,
        speed: null,
        detail: null,
        logs: [],
        error: null,
        result: null,
      });
      try {
        const result = await upgradePiSdkOrDurable(target, { ...deps, deferRestart: true });
        const record = result as unknown as Record<string, unknown>;
        const installed = resolveUpgradeInstalledVersion(record);
        const alreadyLatest = record.alreadyLatest === true;
        const restarting = record.restarting === true;
        if (restarting) {
          restartEntries.push({ target, record });
          restartDeps = deps;
        }
        const hasMore = queue.length > 0;
        updateProgress(target, {
          state: "completed",
          message: alreadyLatest
            ? `已是最新版本${installed ? ` v${installed}` : ""}`
            : restarting
              ? hasMore
                ? `已升级至${installed ? ` v${installed}` : "最新版本"}，等待其他组件完成后统一重启…`
                : `已升级至${installed ? ` v${installed}` : "最新版本"}，服务正在重启…`
              : `已升级至${installed ? ` v${installed}` : "最新版本"}`,
          percent: 100,
          speed: null,
          result: restarting && hasMore ? { ...record, restarting: false, restartRequired: true } : record,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        updateProgress(target, { state: "error", message, error: message, speed: null });
      }
    }
  } finally {
    globals.__awpRuntimeUpgradeQueueRunning = false;
  }
  const triggerRestart = globals.__awpRuntimeUpgradePendingRestart;
  globals.__awpRuntimeUpgradePendingRestart = null;
  if (restartEntries.length === 0 || !triggerRestart) return;
  const effectiveDeps = restartDeps ?? {};
  try {
    await (effectiveDeps.shutdownDurableWorker ?? defaultShutdownDurableWorker)();
  } catch {
    // Best-effort sidecar shutdown before restart
  }
  for (const entry of restartEntries) {
    const installed = resolveUpgradeInstalledVersion(entry.record);
    updateProgress(entry.target, {
      state: "completed",
      message: `已升级至${installed ? ` v${installed}` : "最新版本"}，服务正在重启…`,
      percent: 100,
      speed: null,
      result: { ...entry.record, restarting: true, restartRequired: false },
    });
  }
  triggerRestart();
}

export function startRuntimePackageUpgrade(
  target: "pi" | "durable",
  deps: SelfUpgradeDeps = {},
): RuntimeUpgradeProgress {
  const label = target === "pi" ? "Pi Agent" : "Pi Durable";
  const queue = globals.__awpRuntimeUpgradeQueue ??= [];
  const existing = getProgressStore()[target];
  if (existing && ACTIVE_UPGRADE_PHASES.has(existing.state)) {
    throw makeHttpError(`${label} 正在升级或排队中，请等待完成后再试`, 409);
  }
  const busy = Boolean(globals.__awpSelfUpgradeInFlight)
    || globals.__awpRuntimeUpgradeQueueRunning === true
    || queue.length > 0;
  const now = Date.now();
  const initial = updateProgress(target, {
    state: busy ? "queued" : "preparing",
    message: busy
      ? `已加入升级队列，等待当前升级完成后自动开始 ${label} 升级…`
      : `正在启动 ${label} 升级任务…`,
    targetVersion: null,
    startedAt: now,
    percent: 0,
    completedUnits: 0,
    totalUnits: null,
    speed: null,
    detail: null,
    logs: [],
    error: null,
    result: null,
  });
  queue.push({ target, deps });
  void drainRuntimePackageUpgradeQueue().catch(() => {
    globals.__awpRuntimeUpgradeQueueRunning = false;
  });
  return initial;
}
