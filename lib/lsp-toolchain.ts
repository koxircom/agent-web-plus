import { createHash } from "node:crypto";
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { chmod, copyFile, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  clearCommandExistsCache,
  clearLearnedLspBlock,
  loadLspAutoPolicyStore,
  resolveAgentBinDir,
  resolvePolicyAgentDir,
} from "./lsp-auto-policy";

const execFileAsync = promisify(execFile);

export type LspToolchainToolId = "typescript-language-server" | "ruff";
export type LspToolchainInstallTarget = "recommended" | LspToolchainToolId;

export interface LspToolchainItemStatus {
  id: LspToolchainToolId;
  label: string;
  binary: string;
  description: string;
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
  source: "agent_bin" | "system_path" | "missing";
  installSupported: boolean;
}

export interface LspToolchainInstallProgress {
  state: "idle" | "installing" | "completed" | "error";
  target: LspToolchainInstallTarget | null;
  message: string;
  updatedAt: number;
  error?: string;
}

export interface LspToolchainStatus {
  agentBinDir: string;
  toolsRootDir: string;
  extensionPresent: boolean;
  extensionSynced: boolean;
  readyCount: number;
  totalCount: number;
  items: LspToolchainItemStatus[];
  installProgress: LspToolchainInstallProgress | null;
}

const STATUS_CACHE_TTL_MS = 5 * 60_000;
const PROGRESS_SYMBOL = Symbol.for("awp.lsp-toolchain.progress");
const LOCK_SYMBOL = Symbol.for("awp.lsp-toolchain.lock");
const CACHE_SYMBOL = Symbol.for("awp.lsp-toolchain.status-cache");
const BIN_VER_CACHE_SYMBOL = Symbol.for("awp.lsp-toolchain.bin-version-cache");
const globalBag = globalThis as unknown as Record<symbol, unknown>;

const RUFF_RELEASE_BASE = [
  "https:",
  "",
  "github.com",
  "astral-sh",
  "ruff",
  "releases",
  "latest",
  "download",
].join("/");

const TOOL_METADATA: Array<{
  id: LspToolchainToolId;
  label: string;
  binary: string;
  description: string;
}> = [
  {
    id: "typescript-language-server",
    label: "TypeScript / JS 语言服务器",
    binary: "typescript-language-server",
    description: "校验 TS / TSX / Next.js 跨文件类型与组件属性引用（空闲 2 分钟自动释放内存）",
  },
  {
    id: "ruff",
    label: "Ruff（Python / Odoo 静态检查与格式化）",
    binary: "ruff",
    description: "零常驻内存单文件引擎，毫秒级捕获 Python / Odoo 18 语法错误、未定义变量与失效导入",
  },
];

function getProgress(): LspToolchainInstallProgress | null {
  return (globalBag[PROGRESS_SYMBOL] as LspToolchainInstallProgress | null) ?? null;
}

function setProgress(next: LspToolchainInstallProgress | null): void {
  globalBag[PROGRESS_SYMBOL] = next;
}

export function invalidateLspToolchainCache(): void {
  delete globalBag[CACHE_SYMBOL];
  delete globalBag[BIN_VER_CACHE_SYMBOL];
}

function parseVersionString(raw: string): string | null {
  const match = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(String(raw || ""));
  return match ? match[1] : null;
}

function resolveExecutableInDir(dirPath: string, binary: string): string | null {
  const exts = process.platform === "win32"
    ? [...(process.env.PATHEXT?.split(";") ?? [".EXE", ".CMD", ".BAT"]), ""]
    : [""];
  for (const ext of exts) {
    const candidate = path.join(dirPath, binary + ext);
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore broken symlink
    }
  }
  return null;
}

function resolveSystemExecutable(binary: string, excludeDir: string): string | null {
  const delimiter = process.platform === "win32" ? ";" : ":";
  const dirs = (process.env.PATH || "")
    .split(delimiter)
    .map((d) => d.trim())
    .filter((d) => Boolean(d) && path.resolve(d) !== path.resolve(excludeDir));
  for (const dir of dirs) {
    const hit = resolveExecutableInDir(dir, binary);
    if (hit) return hit;
  }
  return null;
}

function readBinaryVersionSync(binaryPath: string): string | null {
  try {
    let statKey = "";
    try {
      const st = statSync(binaryPath);
      statKey = `${binaryPath}|${st.ino}:${st.size}:${st.mtimeMs}`;
    } catch {
      statKey = "";
    }
    const binCache = (globalBag[BIN_VER_CACHE_SYMBOL] as Map<string, string | null> | undefined)
      ?? new Map<string, string | null>();
    globalBag[BIN_VER_CACHE_SYMBOL] = binCache;
    if (statKey && binCache.has(statKey)) {
      return binCache.get(statKey) ?? null;
    }

    const res = spawnSync(binaryPath, ["--version"], {
      encoding: "utf8",
      timeout: 3_500,
      shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(binaryPath),
    });
    if (res.status !== 0 && !res.stdout && !res.stderr) return null;
    const parsed = parseVersionString(`${res.stdout || ""}\n${res.stderr || ""}`) ?? "installed";
    if (statKey) {
      if (binCache.size > 32) binCache.clear();
      binCache.set(statKey, parsed);
    }
    return parsed;
  } catch {
    return null;
  }
}

export function resolveRuffReleaseAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): { archiveName: string; binaryName: string } | null {
  if (platform === "linux" && arch === "x64") {
    return { archiveName: "ruff-x86_64-unknown-linux-musl.tar.gz", binaryName: "ruff" };
  }
  if (platform === "linux" && arch === "arm64") {
    return { archiveName: "ruff-aarch64-unknown-linux-musl.tar.gz", binaryName: "ruff" };
  }
  if (platform === "darwin" && arch === "arm64") {
    return { archiveName: "ruff-aarch64-apple-darwin.tar.gz", binaryName: "ruff" };
  }
  if (platform === "darwin" && arch === "x64") {
    return { archiveName: "ruff-x86_64-apple-darwin.tar.gz", binaryName: "ruff" };
  }
  return null;
}

function inspectLspExtensionState(agentDir: string): { present: boolean; synced: boolean } {
  const extDir = path.join(agentDir, "git", "github.com", "trotsky1997", "pi-lsp-extension");
  const corePath = path.join(extDir, "lsp-core.ts");
  const lspPath = path.join(extDir, "lsp.ts");
  if (!existsSync(corePath) || !existsSync(lspPath)) {
    return { present: false, synced: false };
  }
  try {
    const core = readFileSync(corePath, "utf8");
    const lsp = readFileSync(lspPath, "utf8");
    const synced = core.includes("resolveAwpAgentBinDirs")
      && !lsp.includes('hookMode === "agent_end" || hookMode === "disabled"');
    return { present: true, synced };
  } catch {
    return { present: true, synced: false };
  }
}

export function getLspToolchainStatus(options: {
  agentDir?: string;
  forceRefresh?: boolean;
} = {}): LspToolchainStatus {
  const agentDir = resolvePolicyAgentDir(options.agentDir);
  const agentBinDir = resolveAgentBinDir(agentDir);
  const toolsRootDir = path.join(agentDir, "lsp-tools");
  const cacheMap = (globalBag[CACHE_SYMBOL] as Map<string, { expiresAt: number; data: Omit<LspToolchainStatus, "installProgress"> }> | undefined)
    ?? new Map<string, { expiresAt: number; data: Omit<LspToolchainStatus, "installProgress"> }>();
  globalBag[CACHE_SYMBOL] = cacheMap;

  const now = Date.now();
  const cached = !options.forceRefresh ? cacheMap.get(agentDir) : undefined;
  if (cached && cached.expiresAt > now) {
    return {
      ...cached.data,
      installProgress: getProgress(),
    };
  }

  const items: LspToolchainItemStatus[] = TOOL_METADATA.map((meta) => {
    const inAgentBin = resolveExecutableInDir(agentBinDir, meta.binary);
    const inSystemPath = inAgentBin ? null : resolveSystemExecutable(meta.binary, agentBinDir);
    const resolvedPath = inAgentBin ?? inSystemPath;
    const version = resolvedPath ? readBinaryVersionSync(resolvedPath) : null;
    const installed = Boolean(resolvedPath && version);
    const installSupported = meta.id === "typescript-language-server"
      ? true
      : resolveRuffReleaseAsset() !== null;

    return {
      id: meta.id,
      label: meta.label,
      binary: meta.binary,
      description: meta.description,
      installed,
      version: installed ? version : null,
      binaryPath: installed ? resolvedPath : null,
      source: installed ? (inAgentBin ? "agent_bin" : "system_path") : "missing",
      installSupported,
    };
  });

  const extState = inspectLspExtensionState(agentDir);
  const readyCount = items.filter((i) => i.installed).length;
  const baseData: Omit<LspToolchainStatus, "installProgress"> = {
    agentBinDir,
    toolsRootDir,
    extensionPresent: extState.present,
    extensionSynced: extState.synced,
    readyCount,
    totalCount: items.length,
    items,
  };
  cacheMap.set(agentDir, { expiresAt: now + STATUS_CACHE_TTL_MS, data: baseData });

  return {
    ...baseData,
    installProgress: getProgress(),
  };
}

async function linkBinaryAtomically(targetPath: string, linkPath: string): Promise<void> {
  await mkdir(path.dirname(linkPath), { recursive: true });
  if (process.platform === "win32") {
    await copyFile(targetPath, linkPath);
    return;
  }
  await rm(linkPath, { force: true }).catch(() => {});
  await symlink(targetPath, linkPath);
}

async function downloadFileWithFallback(url: string, destPath: string): Promise<void> {
  try {
    await execFileAsync("curl", ["-fsSL", "--connect-timeout", "15", "--max-time", "120", "-o", destPath, url], {
      timeout: 130_000,
      env: { ...process.env },
    });
    if (existsSync(destPath) && statSync(destPath).size > 0) return;
  } catch {
    // fallback to Node fetch (honors NODE_OPTIONS=--use-env-proxy)
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) {
    throw new Error(`下载失败 HTTP ${res.status}: ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(destPath, buf);
}

function findExtractedBinary(dirPath: string, binaryName: string): string | null {
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isFile() && entry.name === binaryName) return full;
    if (entry.isDirectory()) {
      const sub = findExtractedBinary(full, binaryName);
      if (sub) return sub;
    }
  }
  return null;
}

async function installTypescriptLanguageServer(agentDir: string): Promise<void> {
  const prefixDir = path.join(agentDir, "lsp-tools", "ts-ls");
  const agentBinDir = resolveAgentBinDir(agentDir);
  await mkdir(prefixDir, { recursive: true });
  await mkdir(agentBinDir, { recursive: true });

  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const args = [
    "install",
    "--no-audit",
    "--no-fund",
    "--prefix",
    prefixDir,
    "typescript-language-server@latest",
    "typescript@^5",
  ];

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(npmCmd, args, {
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderrTail = "";
    const timer = setTimeout(() => {
      if (!child.killed) child.kill("SIGTERM");
      rejectPromise(new Error("安装 typescript-language-server 超时（超过 180 秒）"));
    }, 180_000);

    child.stderr?.on("data", (buf: Buffer) => {
      stderrTail = (stderrTail + buf.toString("utf8")).slice(-1200);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`npm install 退出码 ${code}: ${stderrTail.trim()}`));
    });
  });

  const binSuffix = process.platform === "win32" ? ".cmd" : "";
  const tsLsTarget = path.join(prefixDir, "node_modules", ".bin", `typescript-language-server${binSuffix}`);
  const tsServerTarget = path.join(prefixDir, "node_modules", ".bin", `tsserver${binSuffix}`);
  if (!existsSync(tsLsTarget)) {
    throw new Error(`未找到安装产物: ${tsLsTarget}`);
  }
  await linkBinaryAtomically(tsLsTarget, path.join(agentBinDir, `typescript-language-server${binSuffix}`));
  if (existsSync(tsServerTarget)) {
    await linkBinaryAtomically(tsServerTarget, path.join(agentBinDir, `tsserver${binSuffix}`));
  }
}

async function installRuffBinary(agentDir: string): Promise<void> {
  const asset = resolveRuffReleaseAsset();
  if (!asset) {
    throw new Error(`当前平台 (${process.platform}/${process.arch}) 暂不支持自动下载 Ruff 二进制`);
  }

  const toolsRoot = path.join(agentDir, "lsp-tools");
  const ruffDir = path.join(toolsRoot, "ruff");
  const tmpDir = path.join(toolsRoot, `.tmp-ruff-${process.pid}-${Date.now()}`);
  const agentBinDir = resolveAgentBinDir(agentDir);
  await mkdir(ruffDir, { recursive: true });
  await mkdir(tmpDir, { recursive: true });
  await mkdir(agentBinDir, { recursive: true });

  try {
    const archivePath = path.join(tmpDir, asset.archiveName);
    const shaPath = `${archivePath}.sha256`;

    await downloadFileWithFallback(`${RUFF_RELEASE_BASE}/${asset.archiveName}`, archivePath);
    await downloadFileWithFallback(`${RUFF_RELEASE_BASE}/${asset.archiveName}.sha256`, shaPath);

    const expectedSha = readFileSync(shaPath, "utf8").trim().split(/\s+/)[0]?.toLowerCase();
    const actualSha = createHash("sha256").update(readFileSync(archivePath)).digest("hex").toLowerCase();
    if (!expectedSha || expectedSha.length !== 64 || expectedSha !== actualSha) {
      throw new Error(`Ruff SHA-256 校验失败 (expected=${expectedSha || "none"}, actual=${actualSha})`);
    }

    await execFileAsync("tar", ["-xzf", archivePath, "-C", tmpDir], { timeout: 30_000 });
    const extracted = findExtractedBinary(tmpDir, asset.binaryName);
    if (!extracted) {
      throw new Error("解压 Ruff 归档后未找到 ruff 可执行文件");
    }

    const finalBin = path.join(ruffDir, asset.binaryName);
    const stagedBin = `${finalBin}.new-${process.pid}`;
    await copyFile(extracted, stagedBin);
    await chmod(stagedBin, 0o755);
    await rm(finalBin, { force: true }).catch(() => {});
    await copyFile(stagedBin, finalBin);
    await chmod(finalBin, 0o755);
    await rm(stagedBin, { force: true }).catch(() => {});

    await linkBinaryAtomically(finalBin, path.join(agentBinDir, asset.binaryName));
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function syncInstalledPiLspExtension(agentDir: string, awpRoot = process.cwd()): Promise<boolean> {
  const extDir = path.join(agentDir, "git", "github.com", "trotsky1997", "pi-lsp-extension");
  const syncScript = path.join(awpRoot, "scripts", "sync-lsp-extension-policy.mjs");
  if (!existsSync(extDir) || !existsSync(syncScript)) return false;
  try {
    await execFileAsync(process.execPath, [syncScript, "--target", extDir, "--awp-root", awpRoot], {
      timeout: 15_000,
      env: { ...process.env },
    });
    invalidateLspToolchainCache();
    return true;
  } catch {
    return false;
  }
}

function clearMissingBinaryLearnedBlocks(agentDir: string, installedIds: LspToolchainToolId[]): void {
  const store = loadLspAutoPolicyStore(agentDir);
  const serverIds = new Set<string>();
  if (installedIds.includes("typescript-language-server")) serverIds.add("typescript");
  if (installedIds.includes("ruff")) serverIds.add("ruff");
  if (serverIds.size === 0) return;

  for (const blk of Object.values(store.learnedBlocks)) {
    if (blk.reasonCode === "binary_missing" && serverIds.has(blk.serverId)) {
      clearLearnedLspBlock(blk.key, agentDir);
    }
  }
}

export async function installLspToolchain(
  target: LspToolchainInstallTarget,
  options: { agentDir?: string; awpRoot?: string } = {},
): Promise<LspToolchainStatus> {
  const existingLock = globalBag[LOCK_SYMBOL] as Promise<LspToolchainStatus> | undefined;
  if (existingLock) {
    return existingLock;
  }

  const agentDir = resolvePolicyAgentDir(options.agentDir);
  const awpRoot = options.awpRoot || process.cwd();
  const toolsToInstall: LspToolchainToolId[] =
    target === "recommended"
      ? ["typescript-language-server", "ruff"]
      : [target];

  const task = (async (): Promise<LspToolchainStatus> => {
    try {
      for (const toolId of toolsToInstall) {
        setProgress({
          state: "installing",
          target,
          message: toolId === "typescript-language-server"
            ? "正在持久化安装 TypeScript 语言服务器（typescript-language-server + typescript）…"
            : "正在下载并校验 Ruff 静态检查引擎（SHA-256 验证）…",
          updatedAt: Date.now(),
        });
        if (toolId === "typescript-language-server") {
          await installTypescriptLanguageServer(agentDir);
        } else if (toolId === "ruff") {
          await installRuffBinary(agentDir);
        }
      }

      await syncInstalledPiLspExtension(agentDir, awpRoot);
      clearCommandExistsCache();
      invalidateLspToolchainCache();
      clearMissingBinaryLearnedBlocks(agentDir, toolsToInstall);

      setProgress({
        state: "completed",
        target,
        message: "LSP 与静态检查工具链已持久化就绪",
        updatedAt: Date.now(),
      });

      return getLspToolchainStatus({ agentDir, forceRefresh: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setProgress({
        state: "error",
        target,
        message: `安装失败：${msg}`,
        updatedAt: Date.now(),
        error: msg,
      });
      clearCommandExistsCache();
      invalidateLspToolchainCache();
      throw err;
    } finally {
      delete globalBag[LOCK_SYMBOL];
    }
  })();

  globalBag[LOCK_SYMBOL] = task;
  return task;
}
