import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { chmod, copyFile, mkdir, open, readdir, readFile, rename, rm, stat, truncate, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isNewerReleaseVersion } from "../release-version";
import {
  formatAcpTransferEta,
  formatAcpTransferSizePair,
  formatAcpTransferSpeed,
  type AcpCliInstallProgress,
  type AcpCliReleaseStatus,
} from "./acp-cli-progress";
export type { AcpCliInstallProgress, AcpCliReleaseStatus };
import {
  getRunningAcpSessionIds,
  readInstalledAcpCliVersion,
  resetAcpDiscoveryCaches,
} from "./acp-engine";
import { readAcpSettings, saveAcpSettings } from "./acp-settings";

const execFileAsync = promisify(execFile);

export const AGY_MANIFEST_BASE_URL = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
export const AGY_DOCS_URL = "https://antigravity.google/docs/get-started";
const MANIFEST_TIMEOUT_MS = 10_000;
const STALL_TIMEOUT_MS = 45_000;
const MAX_DOWNLOAD_ATTEMPTS = 12;
const SUCCESS_TTL_MS = 5 * 60 * 1000;
const FAILURE_BACKOFF_MS = 5 * 60 * 1000;
const COMPLETED_PROGRESS_TTL_MS = 20_000;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const SHA512_RE = /^[0-9a-f]{128}$/i;

export interface OfficialAgyManifest {
  version: string;
  url: string;
  sha512: string;
}



interface ManifestCache {
  platform?: string;
  value?: OfficialAgyManifest;
  expiresAt: number;
  retryAfter: number;
  inFlight?: Promise<OfficialAgyManifest>;
}

const globals = globalThis as unknown as {
  __awpAgyManifestCache?: ManifestCache;
  __awpAgyInstallInFlight?: Promise<AcpCliReleaseStatus> | null;
  __awpAgyInstallProgress?: AcpCliInstallProgress | null;
};

function getManifestCache(): ManifestCache {
  return (globals.__awpAgyManifestCache ??= { expiresAt: 0, retryAfter: 0 });
}

export function getAgyInstallProgress(): AcpCliInstallProgress | null {
  const prog = globals.__awpAgyInstallProgress ?? null;
  if (!prog) return null;
  if ((prog.state === "completed" || prog.state === "error") && !globals.__awpAgyInstallInFlight) {
    if (Date.now() - prog.updatedAt > COMPLETED_PROGRESS_TTL_MS) {
      globals.__awpAgyInstallProgress = null;
      return null;
    }
  }
  return { ...prog };
}

function setProgress(patch: Partial<AcpCliInstallProgress> & { state: AcpCliInstallProgress["state"]; message: string }): AcpCliInstallProgress {
  const now = Date.now();
  const prev = globals.__awpAgyInstallProgress;
  const next: AcpCliInstallProgress = {
    receivedBytes: prev?.receivedBytes ?? 0,
    totalBytes: prev?.totalBytes ?? null,
    percent: prev?.percent ?? null,
    speedBytesPerSec: prev?.speedBytesPerSec ?? null,
    attempt: prev?.attempt ?? 1,
    startedAt: prev?.startedAt ?? now,
    ...patch,
    updatedAt: now,
  };
  globals.__awpAgyInstallProgress = next;
  return next;
}

export function resolveAgyPlatformKey(env: {
  platform?: NodeJS.Platform;
  arch?: string;
  hasMusl?: boolean;
} = {}): string | null {
  const platform = env.platform ?? process.platform;
  const archRaw = env.arch ?? process.arch;
  const arch = archRaw === "x64" ? "amd64" : archRaw === "arm64" ? "arm64" : null;
  if (!arch) return null;

  if (platform === "darwin") return `darwin_${arch}`;
  if (platform === "win32") return `windows_${arch}`;
  if (platform === "linux") {
    const hasMusl = env.hasMusl ?? (
      existsSync(`/lib/libc.musl-${arch === "amd64" ? "x86_64" : "aarch64"}.so.1`)
    );
    return hasMusl ? `linux_${arch}_musl` : `linux_${arch}`;
  }
  return null;
}

export function isTrustedAgyArtifactUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    return parsed.hostname === "storage.googleapis.com" || parsed.hostname === "antigravity.google";
  } catch {
    return false;
  }
}

export function parseOfficialAgyManifest(payload: unknown): OfficialAgyManifest {
  if (!payload || typeof payload !== "object") {
    throw new Error("官方 AGY 清单格式无效");
  }
  const obj = payload as Record<string, unknown>;
  const version = typeof obj.version === "string" ? obj.version.trim() : "";
  const url = typeof obj.url === "string" ? obj.url.trim() : "";
  const sha512 = typeof obj.sha512 === "string" ? obj.sha512.trim().toLowerCase() : "";
  if (!VERSION_RE.test(version)) {
    throw new Error("官方 AGY 清单版本号无效");
  }
  if (!isTrustedAgyArtifactUrl(url)) {
    throw new Error("官方 AGY 清单下载地址不受信任");
  }
  if (!SHA512_RE.test(sha512)) {
    throw new Error("官方 AGY 清单 SHA-512 校验摘要无效");
  }
  return { version, url, sha512 };
}

export async function fetchLatestAgyManifest(options: {
  cachedOnly?: boolean;
  force?: boolean;
  fetchImpl?: typeof fetch;
} = {}): Promise<OfficialAgyManifest> {
  const platformKey = resolveAgyPlatformKey();
  if (!platformKey) {
    throw new Error(`当前系统架构暂不支持自动安装 AGY CLI (${process.platform}/${process.arch})`);
  }
  const cache = getManifestCache();
  const now = Date.now();
  if (cache.platform !== platformKey) {
    cache.platform = platformKey;
    cache.value = undefined;
    cache.expiresAt = 0;
    cache.retryAfter = 0;
  }

  if (options.cachedOnly) {
    if (cache.value) return cache.value;
    throw new Error("暂无缓存的 AGY 官方版本清单");
  }

  if (!options.force && cache.value && cache.expiresAt > now) {
    return cache.value;
  }
  if (!options.force && cache.retryAfter > now) {
    if (cache.value) return cache.value;
    throw new Error("上游版本检查处于冷却窗口，请稍后重试");
  }
  if (cache.inFlight) return cache.inFlight;

  const fetchImpl = options.fetchImpl ?? fetch;
  cache.inFlight = (async () => {
    try {
      const response = await fetchImpl(`${AGY_MANIFEST_BASE_URL}/${platformKey}.json`, {
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`查询官方 AGY 版本清单失败 (HTTP ${response.status})`);
      }
      const parsed = parseOfficialAgyManifest(await response.json());
      cache.value = parsed;
      cache.expiresAt = Date.now() + SUCCESS_TTL_MS;
      cache.retryAfter = 0;
      return parsed;
    } catch (error) {
      cache.retryAfter = Date.now() + FAILURE_BACKOFF_MS;
      throw error;
    } finally {
      cache.inFlight = undefined;
    }
  })();

  return cache.inFlight;
}

export async function getAcpCliReleaseStatus(options: {
  localOnly?: boolean;
  force?: boolean;
} = {}): Promise<AcpCliReleaseStatus> {
  const settings = await readAcpSettings();
  const binaryPath = resolveInstallTargetBinaryPath(settings.binaryPath);
  const existingBinary = existsSync(binaryPath) ? binaryPath : settings.binaryPath;
  const installedVersion = await readInstalledAcpCliVersion(existingBinary);
  const effectivePath = installedVersion && existsSync(binaryPath) ? binaryPath : settings.binaryPath || binaryPath;
  const installed = Boolean(installedVersion);
  const platform = resolveAgyPlatformKey();
  const platformSupported = Boolean(platform);
  const installProgress = getAgyInstallProgress();

  if (options.localOnly) {
    return {
      installed,
      binaryPath: effectivePath,
      installedVersion,
      latestVersion: getManifestCache().value?.version ?? null,
      updateAvailable: Boolean(
        installedVersion
        && getManifestCache().value?.version
        && isNewerReleaseVersion(getManifestCache().value!.version, installedVersion),
      ),
      releaseUrl: AGY_DOCS_URL,
      platformSupported,
      platform,
      installProgress,
    };
  }

  try {
    const manifest = await fetchLatestAgyManifest({ force: options.force });
    const updateAvailable = Boolean(
      installedVersion && isNewerReleaseVersion(manifest.version, installedVersion),
    );
    return {
      installed,
      binaryPath: effectivePath,
      installedVersion,
      latestVersion: manifest.version,
      updateAvailable,
      releaseUrl: AGY_DOCS_URL,
      platformSupported,
      platform,
      installProgress,
    };
  } catch (error) {
    return {
      installed,
      binaryPath: effectivePath,
      installedVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: AGY_DOCS_URL,
      platformSupported,
      platform,
      installProgress,
      updateError: error instanceof Error ? error.message : String(error),
    };
  }
}

export function resolveInstallTargetBinaryPath(configuredBinaryPath: string, agentDir = getAgentDir()): string {
  const exeName = process.platform === "win32" ? "agy.exe" : "agy";
  const trimmed = configuredBinaryPath.trim();
  if (trimmed && (trimmed.includes("/") || trimmed.includes("\\"))) {
    return trimmed;
  }
  return join(agentDir, "bin", exeName);
}

export function resolveAgyMirrorUrl(
  officialUrl: string,
  version: string,
  platform: string,
  mirrorOverride = process.env.AWP_AGY_MIRROR_URL,
): string | null {
  const raw = (mirrorOverride ?? "").trim();
  if (!raw) return null;
  try {
    let candidate = raw
      .replace(/\{version\}/g, encodeURIComponent(version))
      .replace(/\{platform\}/g, encodeURIComponent(platform));
    const parsedOfficial = new URL(officialUrl);
    const archiveName = basename(parsedOfficial.pathname);
    if (!/\.(tar\.gz|tgz|zip|exe|bin)$/i.test(candidate)) {
      candidate = `${candidate.replace(/\/+$/, "")}/${archiveName}`;
    }
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export { formatAcpTransferSizePair as formatTransferMbPair, formatAcpTransferSpeed as formatTransferSpeed, formatAcpTransferEta as formatTransferEta };

interface PartCacheMeta {
  version: string;
  platform: string;
  sha512: string;
  totalBytes?: number | null;
  updatedAt: number;
}

async function prepareResumablePartCache(partPath: string, expected: Omit<PartCacheMeta, "updatedAt">): Promise<void> {
  const metaPath = `${partPath}.meta.json`;
  try {
    const raw = await readFile(metaPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<PartCacheMeta>;
    if (parsed.sha512 && parsed.sha512.toLowerCase() !== expected.sha512.toLowerCase()) {
      await unlink(partPath).catch(() => {});
        await unlink(`${partPath}.meta.json`).catch(() => {});
    }
  } catch {
    // Missing or unreadable sidecar: keep any existing .part of matching version/platform filename.
  }
  await writeFile(metaPath, JSON.stringify({ ...expected, updatedAt: Date.now() }), "utf8").catch(() => {});
}

async function pruneStaleAgyPartCaches(cacheDir: string, keepBasename?: string): Promise<void> {
  try {
    const entries = await readdir(cacheDir);
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const name of entries) {
      if (!name.startsWith(".agy-") || (!name.endsWith(".part") && !name.endsWith(".part.meta.json"))) continue;
      if (keepBasename && (name === keepBasename || name === `${keepBasename}.meta.json`)) continue;
      const full = join(cacheDir, name);
      const info = await stat(full).catch(() => null);
      if (info && info.mtimeMs < cutoff) {
        await unlink(full).catch(() => {});
      }
    }
  } catch {
    // Best-effort cleanup only.
  }
}

function parseContentRangeTotal(header: string | null): number | null {
  if (!header) return null;
  const m = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(header.trim());
  if (!m) return null;
  const total = Number.parseInt(m[1], 10);
  return Number.isFinite(total) && total > 0 ? total : null;
}

async function computeFileSha512(filePath: string): Promise<string> {
  return await new Promise<string>((resolveHash, rejectHash) => {
    const hash = createHash("sha512");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", rejectHash);
    stream.on("end", () => resolveHash(hash.digest("hex").toLowerCase()));
  });
}

async function readStreamChunkWithStallTimeout<T>(
  reader: ReadableStreamDefaultReader<T>,
  abortController: AbortController,
  timeoutMs: number,
): Promise<ReadableStreamReadResult<T>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          abortController.abort(new Error(`下载无响应超时（>${Math.round(timeoutMs / 1000)}秒无新数据）`));
          reject(new Error(`下载无响应超时（>${Math.round(timeoutMs / 1000)}秒无新数据）`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function downloadArchiveResumable(options: {
  url: string;
  partPath: string;
  fetchImpl?: typeof fetch;
  stallTimeoutMs?: number;
  maxAttempts?: number;
  onProgress?: (info: { receivedBytes: number; totalBytes: number | null; speedBytesPerSec: number | null; attempt: number }) => void;
}): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const stallTimeoutMs = options.stallTimeoutMs ?? STALL_TIMEOUT_MS;
  const maxAttempts = options.maxAttempts ?? MAX_DOWNLOAD_ATTEMPTS;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let existingBytes = 0;
    try {
      if (existsSync(options.partPath)) {
        existingBytes = statSync(options.partPath).size;
      }
    } catch {
      existingBytes = 0;
    }

    const abortController = new AbortController();
    const connectTimer = setTimeout(() => {
      abortController.abort(new Error(`连接官方下载源超时（>${Math.round(stallTimeoutMs / 1000)}秒）`));
    }, stallTimeoutMs);

    try {
      const headers: Record<string, string> = {};
      if (existingBytes > 0) {
        headers.Range = `bytes=${existingBytes}-`;
      }
      const response = await fetchImpl(options.url, {
        cache: "no-store",
        headers,
        signal: abortController.signal,
      });
      clearTimeout(connectTimer);

      if (response.status === 416 && existingBytes > 0) {
        await response.body?.cancel();
        options.onProgress?.({ receivedBytes: existingBytes, totalBytes: existingBytes, speedBytesPerSec: null, attempt });
        return;
      }
      if (!response.ok) {
        await response.body?.cancel();
        const err = new Error(`下载 AGY 安装包失败 (HTTP ${response.status})`) as Error & { nonRetriable?: boolean };
        if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404 || response.status === 410) {
          err.nonRetriable = true;
        }
        throw err;
      }

      const isPartial = response.status === 206 && existingBytes > 0;
      let startOffset = isPartial ? existingBytes : 0;
      if (!isPartial && existingBytes > 0) {
        await truncate(options.partPath, 0).catch(() => {});
        startOffset = 0;
      }

      const contentLenRaw = response.headers.get("content-length");
      const contentLen = contentLenRaw ? Number.parseInt(contentLenRaw, 10) : NaN;
      const totalBytes = parseContentRangeTotal(response.headers.get("content-range"))
        ?? (Number.isFinite(contentLen) && contentLen > 0 ? startOffset + contentLen : null);

      await mkdir(dirname(options.partPath), { recursive: true });
      const fh = await open(options.partPath, isPartial ? "a" : "w");
      if (!response.body) {
        try {
          const buf = Buffer.from(await response.arrayBuffer());
          if (buf.length > 0) await fh.write(buf);
          const finalBytes = startOffset + buf.length;
          options.onProgress?.({ receivedBytes: finalBytes, totalBytes: totalBytes ?? finalBytes, speedBytesPerSec: null, attempt });
          return;
        } finally {
          await fh.close().catch(() => {});
        }
      }

      const reader = response.body.getReader();
      let received = startOffset;
      let speedWindowStart = Date.now();
      let speedWindowBytes = 0;
      let latestSpeed: number | null = null;
      let chunkEmitted = false;
      options.onProgress?.({ receivedBytes: received, totalBytes, speedBytesPerSec: null, attempt });

      try {
        while (true) {
          const { done, value } = await readStreamChunkWithStallTimeout(reader, abortController, stallTimeoutMs);
          if (done) break;
          if (value && value.byteLength > 0) {
            await fh.write(value);
            received += value.byteLength;
            speedWindowBytes += value.byteLength;
            const now = Date.now();
            const dt = now - speedWindowStart;
            if ((!chunkEmitted && dt >= 150) || dt >= 450) {
              const instant = Math.round((speedWindowBytes * 1000) / Math.max(dt, 1));
              latestSpeed = latestSpeed === null ? instant : Math.round(latestSpeed * 0.45 + instant * 0.55);
              speedWindowStart = now;
              speedWindowBytes = 0;
              chunkEmitted = true;
              options.onProgress?.({ receivedBytes: received, totalBytes, speedBytesPerSec: latestSpeed, attempt });
            }
          }
        }
        if (speedWindowBytes > 0 && latestSpeed === null) {
          const dt = Math.max(Date.now() - speedWindowStart, 50);
          latestSpeed = Math.round((speedWindowBytes * 1000) / dt);
        }
        options.onProgress?.({ receivedBytes: received, totalBytes: totalBytes ?? received, speedBytesPerSec: latestSpeed, attempt });
        if (totalBytes && received < totalBytes) {
          throw new Error(`下载流提前中断（${received}/${totalBytes} bytes）`);
        }
        return;
      } catch (streamErr) {
        await reader.cancel().catch(() => {});
        throw streamErr;
      } finally {
        await fh.close().catch(() => {});
      }
    } catch (err) {
      clearTimeout(connectTimer);
      lastError = err instanceof Error ? err : new Error(String(err));
      if ((err as { nonRetriable?: boolean } | null)?.nonRetriable) {
        break;
      }
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, Math.min(5000, attempt * 1000)));
      }
    }
  }

  throw lastError ?? new Error("下载官方 AGY 安装包失败");
}


export async function installOrUpdateAgyCli(options: {
  targetBinaryPath?: string;
  agentDir?: string;
  persistBinaryPath?: boolean;
  fetchImpl?: typeof fetch;
  trackProgress?: boolean;
  mirrorBaseUrl?: string;
} = {}): Promise<AcpCliReleaseStatus> {
  if (globals.__awpAgyInstallInFlight) {
    return globals.__awpAgyInstallInFlight;
  }

  const track = options.trackProgress !== false;
  const run = (async (): Promise<AcpCliReleaseStatus> => {
    const running = getRunningAcpSessionIds();
    if (running.length > 0) {
      const err = new Error("有 Antigravity 会话正在运行，请等待当前任务空闲后再安装或更新 CLI") as Error & { status?: number };
      err.status = 409;
      throw err;
    }

    const platform = resolveAgyPlatformKey();
    if (!platform) {
      const err = new Error(`当前平台 (${process.platform}/${process.arch}) 暂不支持一键安装 AGY CLI`) as Error & { status?: number };
      err.status = 400;
      throw err;
    }

    const fetchImpl = options.fetchImpl ?? fetch;
    const settingsStorage = options.agentDir ? { agentDir: options.agentDir } : undefined;
    const settings = await readAcpSettings(settingsStorage);
    const agentDir = options.agentDir ?? getAgentDir();
    const targetBinary = options.targetBinaryPath || resolveInstallTargetBinaryPath(settings.binaryPath, agentDir);
    const shouldPersist = options.persistBinaryPath ?? !options.targetBinaryPath;
    const currentVersion = await readInstalledAcpCliVersion(targetBinary);
    if (track) {
      setProgress({
        state: "starting",
        receivedBytes: 0,
        totalBytes: null,
        percent: null,
        speedBytesPerSec: null,
        attempt: 1,
        message: "正在获取官方 AGY 版本清单…",
        error: null,
      });
    }
    const manifest = await fetchLatestAgyManifest({ force: true, fetchImpl });

    if (currentVersion && currentVersion === manifest.version && existsSync(targetBinary)) {
      if (track) {
        setProgress({
          state: "completed",
          receivedBytes: 0,
          totalBytes: null,
          percent: 100,
          message: `已是最新版本 v${currentVersion}`,
          error: null,
        });
      }
      return {
        installed: true,
        binaryPath: targetBinary,
        installedVersion: currentVersion,
        latestVersion: manifest.version,
        updateAvailable: false,
        releaseUrl: AGY_DOCS_URL,
        platformSupported: true,
        platform,
        alreadyLatest: true,
        installProgress: getAgyInstallProgress(),
      };
    }

    const targetDir = dirname(targetBinary);
    await mkdir(targetDir, { recursive: true });
    const downloadCacheDir = join(agentDir, "tmp");
    await mkdir(downloadCacheDir, { recursive: true });
    const isTarGz = manifest.url.includes(".tar.gz");
    const partBasename = `.agy-${manifest.version}-${platform}${isTarGz ? ".tar.gz" : ".bin"}.part`;
    const partPath = join(downloadCacheDir, partBasename);
    await pruneStaleAgyPartCaches(downloadCacheDir, partBasename);
    await prepareResumablePartCache(partPath, {
      version: manifest.version,
      platform,
      sha512: manifest.sha512,
    });
    const stagingDir = join(targetDir, `.agy-staging-${process.pid}-${Date.now()}`);
    await mkdir(stagingDir, { recursive: true });

    try {
      const mirrorUrl = resolveAgyMirrorUrl(manifest.url, manifest.version, platform, options.mirrorBaseUrl);
      const sources: Array<{ url: string; label: string; isMirror: boolean }> = mirrorUrl
        ? [
            { url: mirrorUrl, label: "内网镜像", isMirror: true },
            { url: manifest.url, label: "官方源", isMirror: false },
          ]
        : [{ url: manifest.url, label: "官方源", isMirror: false }];

      let verified = false;
      for (let i = 0; i < sources.length; i += 1) {
        const src = sources[i]!;
        const hasFallback = i < sources.length - 1;
        try {
          await downloadArchiveResumable({
            url: src.url,
            partPath,
            fetchImpl,
            onProgress: ({ receivedBytes, totalBytes, speedBytesPerSec, attempt }) => {
              if (!track) return;
              const percent = totalBytes && totalBytes > 0 ? Math.min(99, Math.floor((receivedBytes * 100) / totalBytes)) : null;
              const sizeMsg = formatAcpTransferSizePair(receivedBytes, totalBytes);
              const speedStr = formatAcpTransferSpeed(speedBytesPerSec);
              const etaStr = formatAcpTransferEta(receivedBytes, totalBytes, speedBytesPerSec);
              const details = [sizeMsg, speedStr, etaStr, attempt > 1 ? `续传#${attempt}` : ""].filter(Boolean).join(" · ");
              setProgress({
                state: "downloading",
                receivedBytes,
                totalBytes,
                percent,
                speedBytesPerSec,
                attempt,
                message: `正在下载${src.label} AGY${percent !== null ? ` ${percent}%` : ""} (${details})`,
                error: null,
              });
            },
          });

          if (track) {
            setProgress({ state: "verifying", percent: 100, message: "正在校验官方 SHA-512 完整性…", error: null });
          }
          const actualSha512 = await computeFileSha512(partPath);
          if (actualSha512 !== manifest.sha512) {
            await unlink(partPath).catch(() => {});
            await unlink(`${partPath}.meta.json`).catch(() => {});
            throw new Error(src.isMirror ? "镜像包 SHA-512 与官方清单不一致，正在回退官方源" : "官方 AGY 安装包 SHA-512 校验失败，已中止安装");
          }
          verified = true;
          break;
        } catch (downloadErr) {
          if (hasFallback) {
            await unlink(partPath).catch(() => {});
            if (track) {
              setProgress({
                state: "starting",
                receivedBytes: 0,
                totalBytes: null,
                percent: null,
                speedBytesPerSec: null,
                attempt: 1,
                message: "内网镜像不可用或校验不匹配，正在自动切换官方源…",
                error: null,
              });
            }
            continue;
          }
          throw downloadErr;
        }
      }
      if (!verified) {
        throw new Error("官方 AGY 安装包校验未通过");
      }

      let stagedBinary = join(stagingDir, basename(targetBinary));
      if (isTarGz) {
        if (track) {
          setProgress({ state: "extracting", message: "正在解压并安装 AGY CLI…", error: null });
        }
        const innerName = process.platform === "win32" ? "antigravity.exe" : "antigravity";
        try {
          await execFileAsync("tar", ["-xzf", partPath, "-C", stagingDir, innerName], { timeout: 60_000 });
        } catch {
          await execFileAsync("tar", ["-xzf", partPath, "-C", stagingDir, `./${innerName}`], { timeout: 60_000 });
        }
        stagedBinary = existsSync(join(stagingDir, innerName))
          ? join(stagingDir, innerName)
          : join(stagingDir, ".", innerName);
        if (!existsSync(stagedBinary)) {
          throw new Error("解压安装包后未找到 antigravity 可执行文件");
        }
      } else {
        await copyFile(partPath, stagedBinary);
      }

      if (process.platform !== "win32") {
        await chmod(stagedBinary, 0o755);
      }

      const backupPath = `${targetBinary}.bak-${Date.now()}`;
      let movedBackup = false;
      if (existsSync(targetBinary)) {
        await rename(targetBinary, backupPath);
        movedBackup = true;
      }

      try {
        try {
          await rename(stagedBinary, targetBinary);
        } catch {
          await copyFile(stagedBinary, targetBinary);
        }
        if (process.platform !== "win32") {
          await chmod(targetBinary, 0o755);
        }
        const verifiedVersion = await readInstalledAcpCliVersion(targetBinary);
        if (!verifiedVersion) {
          throw new Error("新安装的 agy CLI 无法正常启动或读取版本号");
        }
        await unlink(partPath).catch(() => {});
        if (movedBackup) {
          await rm(backupPath, { force: true }).catch(() => {});
        }
        if (shouldPersist && settings.binaryPath !== targetBinary) {
          await saveAcpSettings({ binaryPath: targetBinary }, settingsStorage);
        }
        resetAcpDiscoveryCaches();
        if (track) {
          setProgress({
            state: "completed",
            percent: 100,
            message: `已安装 AGY CLI v${verifiedVersion}`,
            error: null,
          });
        }
        return {
          installed: true,
          binaryPath: targetBinary,
          installedVersion: verifiedVersion,
          latestVersion: manifest.version,
          updateAvailable: isNewerReleaseVersion(manifest.version, verifiedVersion),
          releaseUrl: AGY_DOCS_URL,
          platformSupported: true,
          platform,
          installProgress: getAgyInstallProgress(),
        };
      } catch (swapError) {
        if (movedBackup && existsSync(backupPath)) {
          if (existsSync(targetBinary)) {
            await rm(targetBinary, { force: true }).catch(() => {});
          }
          await rename(backupPath, targetBinary).catch(() => {});
        }
        throw swapError;
      }
    } catch (err) {
      if (track) {
        const msg = err instanceof Error ? err.message : String(err);
        setProgress({
          state: "error",
          message: `安装失败：${msg}`,
          error: msg,
        });
      }
      throw err;
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  })();

  globals.__awpAgyInstallInFlight = run;
  try {
    return await run;
  } finally {
    globals.__awpAgyInstallInFlight = null;
  }
}

export async function startAgyCliInstallJob(options: {
  targetBinaryPath?: string;
  agentDir?: string;
  persistBinaryPath?: boolean;
  fetchImpl?: typeof fetch;
} = {}): Promise<{ started: boolean; accepted: boolean; status: AcpCliReleaseStatus }> {
  const running = getRunningAcpSessionIds();
  if (running.length > 0) {
    const err = new Error("有 Antigravity 会话正在运行，请等待当前任务空闲后再安装或更新 CLI") as Error & { status?: number };
    err.status = 409;
    throw err;
  }

  const platform = resolveAgyPlatformKey();
  if (!platform) {
    const err = new Error(`当前平台 (${process.platform}/${process.arch}) 暂不支持一键安装 AGY CLI`) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  if (globals.__awpAgyInstallInFlight) {
    const currentStatus = await getAcpCliReleaseStatus({ localOnly: true });
    return { started: false, accepted: true, status: currentStatus };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const settingsStorage = options.agentDir ? { agentDir: options.agentDir } : undefined;
  const settings = await readAcpSettings(settingsStorage);
  const agentDir = options.agentDir ?? getAgentDir();
  const targetBinary = options.targetBinaryPath || resolveInstallTargetBinaryPath(settings.binaryPath, agentDir);
  const currentVersion = await readInstalledAcpCliVersion(targetBinary);
  const manifest = await fetchLatestAgyManifest({ force: true, fetchImpl });

  if (currentVersion && currentVersion === manifest.version && existsSync(targetBinary)) {
    return {
      started: false,
      accepted: false,
      status: {
        installed: true,
        binaryPath: targetBinary,
        installedVersion: currentVersion,
        latestVersion: manifest.version,
        updateAvailable: false,
        releaseUrl: AGY_DOCS_URL,
        platformSupported: true,
        platform,
        alreadyLatest: true,
        installProgress: null,
      },
    };
  }

  setProgress({
    state: "starting",
    receivedBytes: 0,
    totalBytes: null,
    percent: 0,
    speedBytesPerSec: null,
    attempt: 1,
    message: `正在准备下载官方 AGY CLI v${manifest.version}…`,
    error: null,
  });

  void installOrUpdateAgyCli({ ...options, trackProgress: true }).catch(() => {
    // Error details are already stored in installProgress for polling clients.
  });

  return {
    started: true,
    accepted: true,
    status: {
      installed: Boolean(currentVersion),
      binaryPath: targetBinary,
      installedVersion: currentVersion,
      latestVersion: manifest.version,
      updateAvailable: Boolean(currentVersion && isNewerReleaseVersion(manifest.version, currentVersion)),
      releaseUrl: AGY_DOCS_URL,
      platformSupported: true,
      platform,
      installProgress: getAgyInstallProgress(),
    },
  };
}
