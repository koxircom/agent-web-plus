import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { isNewerReleaseVersion } from "./release-version.ts";

export interface DurableReleaseStatus {
  latestVersion: string | null;
  releaseUrl: string | null;
}

export interface DurableUpdateResponse {
  installedVersion: string | null;
  sidecarVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
}

export interface DurableReleaseOptions {
  cachedOnly?: boolean;
  force?: boolean;
}

export interface DurableReleaseCheckerOptions {
  packageName?: string;
  registryUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  successTtlMs?: number;
  failureBackoffMs?: number;
}

export interface GetDurableUpdateStatusOptions extends DurableReleaseOptions {
  cwd?: string;
  agentDir?: string;
  checker?: (options?: DurableReleaseOptions) => Promise<DurableReleaseStatus>;
}

const DEFAULT_PACKAGE_NAME = "@earendil-works/pi-durable";
const DEFAULT_REGISTRY_URL = "https://registry.npmjs.org/%40earendil-works%2Fpi-durable/latest";
const FETCH_TIMEOUT_MS = 8_000;
const SUCCESS_TTL_MS = 12 * 60 * 60 * 1000;
const FAILURE_BACKOFF_MS = 5 * 60 * 1000;
const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const UNAVAILABLE: DurableReleaseStatus = Object.freeze({ latestVersion: null, releaseUrl: null });

interface DurableReleaseCache {
  value?: DurableReleaseStatus;
  expiresAt: number;
  retryAfter: number;
  inFlight?: Promise<DurableReleaseStatus>;
}

declare global {
  var __piDurableReleaseChecker:
    | ((options?: DurableReleaseOptions) => Promise<DurableReleaseStatus>)
    | undefined;
}

function getAgentDirSafe(agentDir?: string): string {
  if (agentDir && agentDir.trim()) return resolve(agentDir.trim());
  const envDir = process.env.PI_CODING_AGENT_DIR || process.env.PI_AGENT_DIR;
  if (envDir && envDir.trim()) return resolve(envDir.trim());
  return join(homedir(), ".pi", "agent");
}

function normalizeVersion(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^v/i, "").replace(/^[~^]/, "");
  return SEMVER_PATTERN.test(cleaned) ? cleaned : null;
}

export function readInstalledDurableVersion(cwd: string = process.cwd()): string | null {
  const pkgPath = join(cwd, "node_modules", "@earendil-works", "pi-durable", "package.json");
  try {
    if (existsSync(pkgPath)) {
      const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
      const v = normalizeVersion(parsed?.version);
      if (v) return v;
    }
  } catch {
    // Fallback below
  }

  const fromEnv = normalizeVersion(process.env.NEXT_PUBLIC_DURABLE_VERSION);
  if (fromEnv) return fromEnv;

  const rootPkgPath = join(cwd, "package.json");
  try {
    if (existsSync(rootPkgPath)) {
      const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8")) as {
        dependencies?: Record<string, unknown>;
      };
      const v = normalizeVersion(rootPkg?.dependencies?.[DEFAULT_PACKAGE_NAME]);
      if (v) return v;
    }
  } catch {
    // Ignore parse error
  }
  return null;
}

export function readRunningDurableSidecarVersion(agentDir?: string): string | null {
  const configuredDir = process.env.PI_WEB_DURABLE_DATA_DIR?.trim();
  const baseDir = configuredDir ? resolve(configuredDir) : resolve(getAgentDirSafe(agentDir));
  const dataDir = basename(baseDir) === "durable" ? baseDir : join(baseDir, "durable");
  const runtimePath = join(dataDir, "worker-runtime.json");
  try {
    if (!existsSync(runtimePath)) return null;
    const parsed = JSON.parse(readFileSync(runtimePath, "utf8")) as {
      durableVersion?: unknown;
    };
    return normalizeVersion(parsed?.durableVersion);
  } catch {
    return null;
  }
}

async function fetchLatestDurableRelease(
  fetchImpl: typeof fetch,
  packageName: string,
  registryUrl: string,
): Promise<DurableReleaseStatus> {
  const response = await fetchImpl(registryUrl, {
    cache: "no-store",
    headers: {
      Accept: "application/json",
      "User-Agent": "agent-web-plus-durable-update-check",
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`npm registry returned HTTP ${response.status}`);
  }
  const body = (await response.json()) as { version?: unknown };
  const version = normalizeVersion(body?.version);
  if (!version) {
    throw new Error("npm registry returned an invalid durable version");
  }
  return {
    latestVersion: version,
    releaseUrl: `https://www.npmjs.com/package/${packageName}/v/${encodeURIComponent(version)}`,
  };
}

export function createDurableReleaseChecker({
  packageName = DEFAULT_PACKAGE_NAME,
  registryUrl = DEFAULT_REGISTRY_URL,
  fetchImpl = fetch,
  now = Date.now,
  successTtlMs = SUCCESS_TTL_MS,
  failureBackoffMs = FAILURE_BACKOFF_MS,
}: DurableReleaseCheckerOptions = {}): (options?: DurableReleaseOptions) => Promise<DurableReleaseStatus> {
  const cache: DurableReleaseCache = { expiresAt: 0, retryAfter: 0 };

  return async function getLatestDurableRelease(options?: DurableReleaseOptions): Promise<DurableReleaseStatus> {
    const currentTime = now();
    const force = Boolean(options?.force);
    const cachedOnly = Boolean(options?.cachedOnly);

    if (cache.inFlight) return cache.inFlight;
    if (cache.value && cache.expiresAt > currentTime && !force) return cache.value;
    if (cachedOnly) return UNAVAILABLE;
    if (cache.retryAfter > currentTime) return UNAVAILABLE;

    cache.inFlight = fetchLatestDurableRelease(fetchImpl, packageName, registryUrl)
      .then((status) => {
        cache.value = status;
        cache.expiresAt = now() + successTtlMs;
        cache.retryAfter = 0;
        return status;
      })
      .catch(() => {
        cache.retryAfter = now() + failureBackoffMs;
        return UNAVAILABLE;
      })
      .finally(() => {
        cache.inFlight = undefined;
      });

    return cache.inFlight;
  };
}

export function getLatestDurableRelease(options?: DurableReleaseOptions): Promise<DurableReleaseStatus> {
  globalThis.__piDurableReleaseChecker ??= createDurableReleaseChecker();
  return globalThis.__piDurableReleaseChecker(options);
}

export async function getDurableUpdateStatus(
  options: GetDurableUpdateStatusOptions = {},
): Promise<DurableUpdateResponse> {
  const installedVersion = readInstalledDurableVersion(options.cwd);
  const sidecarVersion = readRunningDurableSidecarVersion(options.agentDir);

  if (process.env.PI_WEB_SKIP_VERSION_CHECK === "1") {
    return {
      installedVersion,
      sidecarVersion,
      latestVersion: installedVersion,
      updateAvailable: false,
      releaseUrl: null,
    };
  }

  const checker = options.checker ?? getLatestDurableRelease;
  const release = await checker({ cachedOnly: options.cachedOnly, force: options.force });
  const latestVersion = release.latestVersion;
  const updateAvailable = Boolean(
    installedVersion &&
    latestVersion &&
    isNewerReleaseVersion(latestVersion, installedVersion),
  );

  return {
    installedVersion,
    sidecarVersion,
    latestVersion,
    updateAvailable,
    releaseUrl: release.releaseUrl,
  };
}
