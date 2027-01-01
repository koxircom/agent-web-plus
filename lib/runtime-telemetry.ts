import { lstat, readdir, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, parse, relative, resolve } from "node:path";
import { monitorEventLoopDelay, performance, type IntervalHistogram } from "node:perf_hooks";

export const DEFAULT_EVENT_LOOP_RESOLUTION_MS = 20;
export const DEFAULT_EVENT_LOOP_SAMPLE_INTERVAL_MS = 1_000;
export const DEFAULT_EVENT_LOOP_JANK_THRESHOLD_MS = 100;
export const DEFAULT_EVENT_LOOP_STALL_LOG_MS = 2_000;
export const DEFAULT_EVENT_LOOP_HISTOGRAM_RESET_MS = 5 * 60 * 1_000;
const MAX_RECENT_STALLS = 20;
export const DEFAULT_TEMP_CLEANUP_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
export const DEFAULT_TEMP_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1_000;
export const DEFAULT_TEMP_CLEANUP_INITIAL_DELAY_MS = 60 * 1_000;

const MAX_FALLBACK_SAMPLES = 120;
const DEFAULT_CLEANUP_MAX_ENTRIES = 2_000;
const DEFAULT_CLEANUP_MAX_DELETIONS = 500;
const DEFAULT_CLEANUP_MAX_DEPTH = 4;

const PROTECTED_DIR_BASENAMES = new Set([
  "sessions",
  "state",
  "learning",
  "agents",
  "bin",
  ".git",
  ".pi",
  ".codex",
  "node_modules",
]);

const PROTECTED_FILE_BASENAMES = new Set([
  "auth.json",
  "settings.json",
  "models.json",
  "web-push.json",
  "pi-web-session-index.json",
  "config.toml",
  "connector.json",
  "execution-engines.json",
]);

const DEFAULT_TMP_PREFIXES = [
  "pi-web-export-",
  "pi-web-model-test-",
  "pi-web-skill-check-",
  "pi-web-model-discovery-",
] as const;

const DEFAULT_AGENT_TEMP_SUBDIRS = ["tmp", "cache", "exports"] as const;

export interface RuntimeMemoryTelemetry {
  rssBytes: number;
  heapUsedBytes: number;
  heapTotalBytes: number;
  externalBytes: number;
  arrayBuffersBytes: number;
}

export interface RuntimeEventLoopStallRecord {
  at: number;
  lagMs: number;
  rssBytes: number;
  activeRequests: number;
  activeRoutes: Record<string, number>;
}

export interface RuntimeEventLoopTelemetry {
  active: boolean;
  source: "perf_hooks" | "timer_fallback" | "none";
  sampleCount: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  jankCount: number;
  jankThresholdMs: number;
  lastJankAt: number | null;
  lastJankMs: number | null;
  stallCount: number;
  stallThresholdMs: number;
  recentStalls: RuntimeEventLoopStallRecord[];
}

export interface RuntimeStorageCleanupTelemetry {
  enabled: boolean;
  ttlMs: number;
  intervalMs: number;
  runs: number;
  lastRunAt: number | null;
  lastDurationMs: number | null;
  lastScannedEntries: number;
  lastRemovedEntries: number;
  lastReclaimedBytes: number;
  lastSkippedProtected: number;
  totalRemovedEntries: number;
  totalReclaimedBytes: number;
  lastError: boolean;
}

export interface RuntimeTelemetrySnapshot {
  sampledAt: number;
  memory: RuntimeMemoryTelemetry;
  eventLoop: RuntimeEventLoopTelemetry;
  storageCleanup: RuntimeStorageCleanupTelemetry;
}

export type CleanupTargetSpec =
  | { kind: "directory"; root: string }
  | { kind: "prefix_dirs"; parent: string; prefixes: readonly string[] };

export interface SafeStorageCleanupOptions {
  targets?: readonly CleanupTargetSpec[];
  ttlMs?: number;
  nowMs?: number;
  maxEntries?: number;
  maxDeletions?: number;
  maxDepth?: number;
  agentDir?: string;
  tmpRoot?: string;
}

export interface SafeStorageCleanupResult {
  ranAt: number;
  durationMs: number;
  scannedEntries: number;
  removedEntries: number;
  reclaimedBytes: number;
  skippedProtected: number;
  truncated: boolean;
  hadError: boolean;
}

export interface EventLoopHistogramLike {
  readonly count?: number;
  readonly max: number;
  enable(): boolean;
  disable(): boolean;
  reset(): void;
  percentile(percentile: number): number;
}

export interface RuntimeTelemetryOptions {
  resolutionMs?: number;
  sampleIntervalMs?: number;
  jankThresholdMs?: number;
  stallThresholdMs?: number;
  onStall?: (record: RuntimeEventLoopStallRecord) => void;
  histogramResetMs?: number;
  cleanupEnabled?: boolean;
  cleanupTtlMs?: number;
  cleanupIntervalMs?: number;
  cleanupInitialDelayMs?: number;
  cleanupTargets?: readonly CleanupTargetSpec[];
  monitorEventLoopDelayFn?: ((options?: { resolution?: number }) => EventLoopHistogramLike) | null;
  memoryUsageFn?: () => NodeJS.MemoryUsage;
  nowFn?: () => number;
  perfNowFn?: () => number;
  agentDir?: string;
  tmpRoot?: string;
}

export interface RuntimeTelemetryController {
  start(): void;
  stop(): void;
  isActive(): boolean;
  getSnapshot(now?: number): RuntimeTelemetrySnapshot;
  runStorageCleanupNow(overrides?: Partial<SafeStorageCleanupOptions>): Promise<SafeStorageCleanupResult>;
  resetWindowIfNoStalls?(): void;
}

function roundMs(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 100) / 100;
}

function nsToMs(ns: number): number {
  // Node's IntervalHistogram uses INT64_MAX when empty; ignore absurd sentinel values.
  if (!Number.isFinite(ns) || ns <= 0 || ns >= 1e15) return 0;
  return roundMs(ns / 1_000_000);
}

function safeByteCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
}

function parseBoolEnv(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (["0", "false", "off", "no"].includes(normalized)) return false;
  if (["1", "true", "on", "yes"].includes(normalized)) return true;
  return defaultValue;
}

function parseDurationEnv(raw: string | undefined, fallbackMs: number, minMs: number, maxMs: number): number {
  if (raw === undefined || raw.trim() === "") return fallbackMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < minMs || parsed > maxMs) return fallbackMs;
  return Math.floor(parsed);
}

export function getTelemetryAgentDirSafe(): string {
  return process.env.PI_CODING_AGENT_DIR
    || process.env.PI_AGENT_DIR
    || join(homedir(), ".pi", "agent");
}

export function computePercentile(values: readonly number[], percentile: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const clamped = Math.min(100, Math.max(0, percentile));
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((clamped / 100) * sorted.length) - 1));
  return roundMs(sorted[index]);
}

function pathKey(target: string): string {
  const resolved = resolve(target);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isStrictlyInside(rootReal: string, candidatePath: string): boolean {
  const rel = relative(pathKey(rootReal), pathKey(candidatePath));
  return rel !== "" && rel !== ".." && !rel.startsWith("..") && !isAbsolute(rel);
}

export function isProtectedStorageEntry(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (!lower) return true;
  if (lower.endsWith(".jsonl")) return true;
  if (PROTECTED_DIR_BASENAMES.has(lower)) return true;
  if (PROTECTED_FILE_BASENAMES.has(lower)) return true;
  return false;
}

function isUnsafeCleanupRoot(resolvedRoot: string, agentDir: string): boolean {
  if (!resolvedRoot) return true;
  if (parse(resolvedRoot).root === resolvedRoot) return true;
  const key = pathKey(resolvedRoot);
  if (key === pathKey(homedir())) return true;
  if (key === pathKey(agentDir)) return true;
  if (key === pathKey(tmpdir())) return true;
  const base = basename(resolvedRoot).toLowerCase();
  if (PROTECTED_DIR_BASENAMES.has(base)) return true;
  return false;
}

export function resolveDefaultCleanupTargets(options: {
  tmpRoot?: string;
  agentDir?: string;
} = {}): CleanupTargetSpec[] {
  const tmpRoot = resolve(options.tmpRoot || tmpdir());
  const agentDir = resolve(options.agentDir || getTelemetryAgentDirSafe());
  const targets: CleanupTargetSpec[] = [
    { kind: "directory", root: join(tmpRoot, "pi-web-export") },
    { kind: "prefix_dirs", parent: tmpRoot, prefixes: DEFAULT_TMP_PREFIXES },
  ];
  for (const subdir of DEFAULT_AGENT_TEMP_SUBDIRS) {
    targets.push({ kind: "directory", root: join(agentDir, subdir) });
  }
  return targets;
}

interface CleanWalkBudget {
  scannedEntries: number;
  removedEntries: number;
  reclaimedBytes: number;
  skippedProtected: number;
  truncated: boolean;
  hadError: boolean;
  readonly maxEntries: number;
  readonly maxDeletions: number;
  readonly maxDepth: number;
  readonly cutoffMs: number;
}

/**
 * Inspects a directory subtree under a verified safe root. Returns whether the
 * subtree is completely removable (all files expired, zero protected entries,
 * zero symlinks, within depth/entry limits) and accumulates reclaimed sizes.
 */
async function sweepSubtree(
  rootReal: string,
  dirPath: string,
  depth: number,
  allowRemoveDirItself: boolean,
  budget: CleanWalkBudget,
): Promise<{ removable: boolean; bytes: number }> {
  if (budget.scannedEntries >= budget.maxEntries || budget.removedEntries >= budget.maxDeletions) {
    budget.truncated = true;
    return { removable: false, bytes: 0 };
  }
  if (depth > budget.maxDepth) {
    budget.truncated = true;
    return { removable: false, bytes: 0 };
  }

  let names: string[];
  try {
    names = await readdir(dirPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") budget.hadError = true;
    return { removable: false, bytes: 0 };
  }

  let allChildrenRemovable = true;
  let subtreeBytes = 0;

  for (const name of names) {
    if (budget.scannedEntries >= budget.maxEntries || budget.removedEntries >= budget.maxDeletions) {
      budget.truncated = true;
      allChildrenRemovable = false;
      break;
    }
    budget.scannedEntries += 1;

    if (isProtectedStorageEntry(name)) {
      budget.skippedProtected += 1;
      allChildrenRemovable = false;
      continue;
    }

    const childPath = join(dirPath, name);
    if (!isStrictlyInside(rootReal, childPath)) {
      budget.skippedProtected += 1;
      allChildrenRemovable = false;
      continue;
    }

    let stats;
    try {
      stats = await lstat(childPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== "ENOENT") budget.hadError = true;
      allChildrenRemovable = false;
      continue;
    }

    if (stats.isSymbolicLink()) {
      budget.skippedProtected += 1;
      allChildrenRemovable = false;
      continue;
    }

    if (stats.isDirectory()) {
      const canRemoveDirItself = stats.mtimeMs <= budget.cutoffMs;
      const nested = await sweepSubtree(rootReal, childPath, depth + 1, canRemoveDirItself, budget);
      if (nested.removable && canRemoveDirItself) {
        if (budget.removedEntries >= budget.maxDeletions) {
          budget.truncated = true;
          allChildrenRemovable = false;
          continue;
        }
        try {
          await rm(childPath, { recursive: true, force: true });
          budget.removedEntries += 1;
          budget.reclaimedBytes += nested.bytes;
        } catch {
          budget.hadError = true;
          allChildrenRemovable = false;
        }
      } else {
        allChildrenRemovable = false;
      }
      continue;
    }

    if (!stats.isFile()) {
      budget.skippedProtected += 1;
      allChildrenRemovable = false;
      continue;
    }

    if (stats.mtimeMs <= budget.cutoffMs) {
      if (!allowRemoveDirItself) {
        if (budget.removedEntries >= budget.maxDeletions) {
          budget.truncated = true;
          allChildrenRemovable = false;
          continue;
        }
        try {
          await rm(childPath, { force: true });
          budget.removedEntries += 1;
          budget.reclaimedBytes += safeByteCount(stats.size);
        } catch {
          budget.hadError = true;
          allChildrenRemovable = false;
        }
      } else {
        // Defer file deletion if the enclosing subdirectory can be removed cleanly;
        // if another sibling blocks removal, we still remove expired files individually.
        subtreeBytes += safeByteCount(stats.size);
      }
    } else {
      allChildrenRemovable = false;
    }
  }

  // If this subdirectory cannot be removed as a whole, still clean expired leaf files inside it.
  if (allowRemoveDirItself && !allChildrenRemovable) {
    for (const name of names) {
      if (budget.removedEntries >= budget.maxDeletions) {
        budget.truncated = true;
        break;
      }
      if (isProtectedStorageEntry(name)) continue;
      const childPath = join(dirPath, name);
      if (!isStrictlyInside(rootReal, childPath)) continue;
      try {
        const stats = await lstat(childPath);
        if (stats.isFile() && !stats.isSymbolicLink() && stats.mtimeMs <= budget.cutoffMs) {
          await rm(childPath, { force: true });
          budget.removedEntries += 1;
          budget.reclaimedBytes += safeByteCount(stats.size);
        }
      } catch {
        // Ignore transient races on already-removed or protected children.
      }
    }
  }

  return { removable: allowRemoveDirItself && allChildrenRemovable, bytes: subtreeBytes };
}

async function cleanSingleDirectoryRoot(
  rawRoot: string,
  agentDir: string,
  budget: CleanWalkBudget,
  removeRootIfExpiredEmpty: boolean,
): Promise<void> {
  const resolvedRoot = resolve(rawRoot);
  if (isUnsafeCleanupRoot(resolvedRoot, agentDir)) {
    budget.skippedProtected += 1;
    return;
  }

  let rootLstat;
  try {
    rootLstat = await lstat(resolvedRoot);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT") budget.hadError = true;
    return;
  }

  if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
    budget.skippedProtected += 1;
    return;
  }

  let rootReal: string;
  try {
    rootReal = await realpath(resolvedRoot);
  } catch {
    budget.hadError = true;
    return;
  }
  if (isUnsafeCleanupRoot(rootReal, agentDir)) {
    budget.skippedProtected += 1;
    return;
  }

  const outcome = await sweepSubtree(rootReal, rootReal, 0, removeRootIfExpiredEmpty, budget);
  if (removeRootIfExpiredEmpty && outcome.removable && rootLstat.mtimeMs <= budget.cutoffMs) {
    if (budget.removedEntries >= budget.maxDeletions) {
      budget.truncated = true;
      return;
    }
    try {
      await rm(rootReal, { recursive: true, force: true });
      budget.removedEntries += 1;
      budget.reclaimedBytes += outcome.bytes;
    } catch {
      budget.hadError = true;
    }
  }
}

/**
 * Bounded, symlink-safe temporary cache and export directory cleaner.
 * Never removes session `.jsonl` files, session directories, credentials, or
 * user data; never follows symlinks; caps scanned and removed entry counts.
 */
export async function runSafeStorageCleanup(
  options: SafeStorageCleanupOptions = {},
): Promise<SafeStorageCleanupResult> {
  const startedPerf = performance.now();
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = Math.max(0, options.ttlMs ?? DEFAULT_TEMP_CLEANUP_TTL_MS);
  const agentDir = resolve(options.agentDir || getTelemetryAgentDirSafe());
  const targets = options.targets ?? resolveDefaultCleanupTargets({
    tmpRoot: options.tmpRoot,
    agentDir,
  });

  const budget: CleanWalkBudget = {
    scannedEntries: 0,
    removedEntries: 0,
    reclaimedBytes: 0,
    skippedProtected: 0,
    truncated: false,
    hadError: false,
    maxEntries: Math.max(1, options.maxEntries ?? DEFAULT_CLEANUP_MAX_ENTRIES),
    maxDeletions: Math.max(1, options.maxDeletions ?? DEFAULT_CLEANUP_MAX_DELETIONS),
    maxDepth: Math.max(0, options.maxDepth ?? DEFAULT_CLEANUP_MAX_DEPTH),
    cutoffMs: nowMs - ttlMs,
  };

  for (const target of targets) {
    if (budget.scannedEntries >= budget.maxEntries || budget.removedEntries >= budget.maxDeletions) {
      budget.truncated = true;
      break;
    }

    if (target.kind === "directory") {
      await cleanSingleDirectoryRoot(target.root, agentDir, budget, false);
      continue;
    }

    const parentResolved = resolve(target.parent);
    let parentEntries: string[];
    try {
      parentEntries = await readdir(parentResolved);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== "ENOENT") budget.hadError = true;
      continue;
    }

    for (const name of parentEntries) {
      if (budget.scannedEntries >= budget.maxEntries || budget.removedEntries >= budget.maxDeletions) {
        budget.truncated = true;
        break;
      }
      if (!target.prefixes.some((prefix) => name.startsWith(prefix))) continue;
      if (isProtectedStorageEntry(name)) {
        budget.skippedProtected += 1;
        continue;
      }
      await cleanSingleDirectoryRoot(join(parentResolved, name), agentDir, budget, true);
    }
  }

  return {
    ranAt: nowMs,
    durationMs: roundMs(performance.now() - startedPerf),
    scannedEntries: budget.scannedEntries,
    removedEntries: budget.removedEntries,
    reclaimedBytes: budget.reclaimedBytes,
    skippedProtected: budget.skippedProtected,
    truncated: budget.truncated,
    hadError: budget.hadError,
  };
}

export function readMemoryTelemetry(
  memoryUsageFn: () => NodeJS.MemoryUsage = () => process.memoryUsage(),
): RuntimeMemoryTelemetry {
  const usage = memoryUsageFn();
  return {
    rssBytes: safeByteCount(usage.rss),
    heapUsedBytes: safeByteCount(usage.heapUsed),
    heapTotalBytes: safeByteCount(usage.heapTotal),
    externalBytes: safeByteCount(usage.external),
    arrayBuffersBytes: safeByteCount(usage.arrayBuffers),
  };
}

export function createRuntimeTelemetryController(
  options: RuntimeTelemetryOptions = {},
): RuntimeTelemetryController {
  const resolutionMs = Math.max(10, Math.min(100, options.resolutionMs ?? DEFAULT_EVENT_LOOP_RESOLUTION_MS));
  const sampleIntervalMs = Math.max(20, options.sampleIntervalMs ?? DEFAULT_EVENT_LOOP_SAMPLE_INTERVAL_MS);
  const jankThresholdMs = Math.max(
    10,
    options.jankThresholdMs ?? parseDurationEnv(
      process.env.PI_WEB_EVENT_LOOP_JANK_MS,
      DEFAULT_EVENT_LOOP_JANK_THRESHOLD_MS,
      10,
      60_000,
    ),
  );
  const stallThresholdMs = Math.max(
    100,
    options.stallThresholdMs ?? parseDurationEnv(
      process.env.PI_WEB_EVENT_LOOP_STALL_LOG_MS,
      DEFAULT_EVENT_LOOP_STALL_LOG_MS,
      100,
      120_000,
    ),
  );
  const onStall = options.onStall ?? ((record: RuntimeEventLoopStallRecord) => {
    const rssMiB = Math.round((record.rssBytes / (1024 * 1024)) * 10) / 10;
    const routes = Object.entries(record.activeRoutes).map(([k, v]) => `${k}=${v}`).join(",") || "none";
    console.warn(`[event-loop-stall] lagMs=${record.lagMs} rssMiB=${rssMiB} active=${record.activeRequests} routes=${routes}`);
  });
  const histogramResetMs = Math.max(sampleIntervalMs, options.histogramResetMs ?? DEFAULT_EVENT_LOOP_HISTOGRAM_RESET_MS);
  const cleanupEnabled = options.cleanupEnabled ?? parseBoolEnv(process.env.PI_WEB_TEMP_CLEANUP, true);
  const cleanupTtlMs = options.cleanupTtlMs ?? parseDurationEnv(
    process.env.PI_WEB_TEMP_CLEANUP_TTL_MS,
    DEFAULT_TEMP_CLEANUP_TTL_MS,
    60 * 60 * 1_000,
    365 * 24 * 60 * 60 * 1_000,
  );
  const cleanupIntervalMs = options.cleanupIntervalMs ?? parseDurationEnv(
    process.env.PI_WEB_TEMP_CLEANUP_INTERVAL_MS,
    DEFAULT_TEMP_CLEANUP_INTERVAL_MS,
    60 * 1_000,
    7 * 24 * 60 * 60 * 1_000,
  );
  const cleanupInitialDelayMs = Math.max(0, options.cleanupInitialDelayMs ?? DEFAULT_TEMP_CLEANUP_INITIAL_DELAY_MS);
  const memoryUsageFn = options.memoryUsageFn ?? (() => process.memoryUsage());
  const nowFn = options.nowFn ?? (() => Date.now());
  const perfNowFn = options.perfNowFn ?? (() => performance.now());
  const monitorFn = options.monitorEventLoopDelayFn === undefined
    ? (opts?: { resolution?: number }): EventLoopHistogramLike => monitorEventLoopDelay(opts) as IntervalHistogram
    : options.monitorEventLoopDelayFn;

  let active = false;
  let source: RuntimeEventLoopTelemetry["source"] = "none";
  let histogram: EventLoopHistogramLike | null = null;
  let sampleTimer: ReturnType<typeof setInterval> | null = null;
  let cleanupInitialTimer: ReturnType<typeof setTimeout> | null = null;
  let cleanupIntervalTimer: ReturnType<typeof setInterval> | null = null;
  let cleanupInFlight: Promise<SafeStorageCleanupResult> | null = null;

  let lastTickPerfMs = 0;
  let lastHistogramResetAt = 0;
  let sampleCount = 0;
  let cachedP50Ms = 0;
  let cachedP95Ms = 0;
  let maxLagMs = 0;
  let jankCount = 0;
  let lastJankAt: number | null = null;
  let lastJankMs: number | null = null;
  let stallCount = 0;
  const recentStalls: RuntimeEventLoopStallRecord[] = [];
  const fallbackSamples: number[] = [];

  const cleanupState: RuntimeStorageCleanupTelemetry = {
    enabled: cleanupEnabled,
    ttlMs: cleanupTtlMs,
    intervalMs: cleanupIntervalMs,
    runs: 0,
    lastRunAt: null,
    lastDurationMs: null,
    lastScannedEntries: 0,
    lastRemovedEntries: 0,
    lastReclaimedBytes: 0,
    lastSkippedProtected: 0,
    totalRemovedEntries: 0,
    totalReclaimedBytes: 0,
    lastError: false,
  };

  const recordSampleTick = () => {
    if (!active) return;
    const perfNow = perfNowFn();
    const wallNow = nowFn();
    const expected = sampleIntervalMs;
    const elapsed = perfNow - lastTickPerfMs;
    lastTickPerfMs = perfNow;
    const lagMs = roundMs(Math.max(0, elapsed - expected));

    sampleCount += 1;
    if (lagMs > maxLagMs) maxLagMs = lagMs;
    if (lagMs >= jankThresholdMs) {
      jankCount += 1;
      lastJankAt = wallNow;
      lastJankMs = lagMs;
    }
    if (lagMs >= stallThresholdMs) {
      stallCount += 1;
      const inFlight = snapshotTrackedHttpRequests();
      const record: RuntimeEventLoopStallRecord = {
        at: wallNow,
        lagMs,
        rssBytes: safeByteCount(memoryUsageFn().rss),
        activeRequests: inFlight.total,
        activeRoutes: inFlight.routes,
      };
      recentStalls.push(record);
      if (recentStalls.length > MAX_RECENT_STALLS) recentStalls.shift();
      try {
        onStall(record);
      } catch {
        // Diagnostics must never throw into the sample timer.
      }
    }

    if (source === "timer_fallback") {
      if (wallNow - lastHistogramResetAt >= histogramResetMs) {
        fallbackSamples.length = 0;
        maxLagMs = lagMs;
        jankCount = lagMs >= jankThresholdMs ? 1 : 0;
        if (jankCount === 0) {
          lastJankAt = null;
          lastJankMs = null;
        }
        lastHistogramResetAt = wallNow;
      }
      fallbackSamples.push(lagMs);
      if (fallbackSamples.length > MAX_FALLBACK_SAMPLES) fallbackSamples.shift();
      return;
    }

    if (histogram) {
      const hCount = typeof histogram.count === "number" ? histogram.count : 1;
      if (hCount > 0) {
        const hMax = nsToMs(histogram.max);
        if (hMax > maxLagMs) maxLagMs = hMax;
        cachedP50Ms = nsToMs(histogram.percentile(50));
        cachedP95Ms = nsToMs(histogram.percentile(95));
      }
      if (wallNow - lastHistogramResetAt >= histogramResetMs) {
        try {
          histogram.reset();
        } catch {
          // Keep monitoring if reset is unsupported.
        }
        maxLagMs = lagMs;
        jankCount = lagMs >= jankThresholdMs ? 1 : 0;
        if (jankCount === 0) {
          lastJankAt = null;
          lastJankMs = null;
        }
        lastHistogramResetAt = wallNow;
      }
    }
  };

  const runStorageCleanupNow = (
    overrides: Partial<SafeStorageCleanupOptions> = {},
  ): Promise<SafeStorageCleanupResult> => {
    if (cleanupInFlight) return cleanupInFlight;
    cleanupInFlight = runSafeStorageCleanup({
      targets: options.cleanupTargets,
      ttlMs: cleanupTtlMs,
      nowMs: nowFn(),
      agentDir: options.agentDir,
      tmpRoot: options.tmpRoot,
      ...overrides,
    }).then((result) => {
      cleanupState.runs += 1;
      cleanupState.lastRunAt = result.ranAt;
      cleanupState.lastDurationMs = result.durationMs;
      cleanupState.lastScannedEntries = result.scannedEntries;
      cleanupState.lastRemovedEntries = result.removedEntries;
      cleanupState.lastReclaimedBytes = result.reclaimedBytes;
      cleanupState.lastSkippedProtected = result.skippedProtected;
      cleanupState.totalRemovedEntries += result.removedEntries;
      cleanupState.totalReclaimedBytes += result.reclaimedBytes;
      cleanupState.lastError = result.hadError;
      return result;
    }).catch(() => {
      const ranAt = nowFn();
      cleanupState.runs += 1;
      cleanupState.lastRunAt = ranAt;
      cleanupState.lastDurationMs = 0;
      cleanupState.lastError = true;
      return {
        ranAt,
        durationMs: 0,
        scannedEntries: 0,
        removedEntries: 0,
        reclaimedBytes: 0,
        skippedProtected: 0,
        truncated: false,
        hadError: true,
      };
    }).finally(() => {
      cleanupInFlight = null;
    });
    return cleanupInFlight;
  };

  const start = () => {
    if (active) return;
    active = true;
    lastTickPerfMs = perfNowFn();
    lastHistogramResetAt = nowFn();

    if (typeof monitorFn === "function") {
      try {
        const nextHistogram = monitorFn({ resolution: resolutionMs });
        nextHistogram.enable();
        histogram = nextHistogram;
        source = "perf_hooks";
      } catch {
        histogram = null;
        source = "timer_fallback";
      }
    } else {
      source = "timer_fallback";
    }

    sampleTimer = setInterval(recordSampleTick, sampleIntervalMs);
    sampleTimer.unref?.();

    if (cleanupEnabled) {
      cleanupInitialTimer = setTimeout(() => {
        cleanupInitialTimer = null;
        if (active) void runStorageCleanupNow();
      }, cleanupInitialDelayMs);
      cleanupInitialTimer.unref?.();

      cleanupIntervalTimer = setInterval(() => {
        if (active) void runStorageCleanupNow();
      }, cleanupIntervalMs);
      cleanupIntervalTimer.unref?.();
    }
  };

  const stop = () => {
    if (!active) return;
    active = false;
    if (sampleTimer !== null) {
      clearInterval(sampleTimer);
      sampleTimer = null;
    }
    if (cleanupInitialTimer !== null) {
      clearTimeout(cleanupInitialTimer);
      cleanupInitialTimer = null;
    }
    if (cleanupIntervalTimer !== null) {
      clearInterval(cleanupIntervalTimer);
      cleanupIntervalTimer = null;
    }
    if (histogram) {
      try { histogram.disable(); } catch { /* ignore */ }
      histogram = null;
    }
  };

  const readEventLoop = (): RuntimeEventLoopTelemetry => {
    if (source === "perf_hooks" && histogram) {
      const hCount = typeof histogram.count === "number" ? histogram.count : 1;
      const p50Ms = hCount > 0 ? nsToMs(histogram.percentile(50)) : cachedP50Ms;
      const p95Ms = hCount > 0 ? nsToMs(histogram.percentile(95)) : cachedP95Ms;
      const histMaxMs = hCount > 0 ? nsToMs(histogram.max) : 0;
      return {
        active,
        source,
        sampleCount: Math.max(sampleCount, hCount),
        p50Ms,
        p95Ms,
        maxMs: Math.max(maxLagMs, histMaxMs),
        jankCount,
        jankThresholdMs,
        lastJankAt,
        lastJankMs,
        stallCount,
        stallThresholdMs,
        recentStalls: [...recentStalls],
      };
    }

    if (source === "timer_fallback") {
      return {
        active,
        source,
        sampleCount,
        p50Ms: computePercentile(fallbackSamples, 50),
        p95Ms: computePercentile(fallbackSamples, 95),
        maxMs: maxLagMs,
        jankCount,
        jankThresholdMs,
        lastJankAt,
        lastJankMs,
        stallCount,
        stallThresholdMs,
        recentStalls: [...recentStalls],
      };
    }

    return {
      active,
      source: "none",
      sampleCount,
      p50Ms: cachedP50Ms,
      p95Ms: cachedP95Ms,
      maxMs: maxLagMs,
      jankCount,
      jankThresholdMs,
      lastJankAt,
      lastJankMs,
      stallCount,
      stallThresholdMs,
      recentStalls: [...recentStalls],
    };
  };

  const resetWindowIfNoStalls = () => {
    if (!active || stallCount > 0) return;
    if (histogram) {
      try {
        histogram.reset();
      } catch {
        // Ignore unsupported reset.
      }
    }
    fallbackSamples.length = 0;
    maxLagMs = 0;
    jankCount = 0;
    lastJankAt = null;
    lastJankMs = null;
    lastHistogramResetAt = nowFn();
    lastTickPerfMs = perfNowFn();
  };

  return {
    start,
    stop,
    isActive: () => active,
    getSnapshot: (now?: number): RuntimeTelemetrySnapshot => ({
      sampledAt: now ?? nowFn(),
      memory: readMemoryTelemetry(memoryUsageFn),
      eventLoop: readEventLoop(),
      storageCleanup: { ...cleanupState },
    }),
    runStorageCleanupNow,
    resetWindowIfNoStalls,
  };
}

const ACTIVE_HTTP_ROUTES_KEY: symbol = Symbol.for("pi-web.activeHttpRoutes.v1");

function getActiveHttpRoutesMap(): Map<string, number> {
  const store = globalThis as Record<symbol, Map<string, number> | undefined>;
  let map = store[ACTIVE_HTTP_ROUTES_KEY];
  if (!map) {
    map = new Map<string, number>();
    store[ACTIVE_HTTP_ROUTES_KEY] = map;
  }
  return map;
}

/**
 * Lightweight in-memory tracker for active route labels (no query strings,
 * session IDs, or host paths) so event-loop stall records show concurrent work.
 */
export function beginTrackedHttpRequest(routeLabel: string): () => void {
  const label = routeLabel.trim().slice(0, 64) || "unknown";
  const map = getActiveHttpRoutesMap();
  map.set(label, (map.get(label) ?? 0) + 1);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    const next = (map.get(label) ?? 0) - 1;
    if (next <= 0) map.delete(label);
    else map.set(label, next);
  };
}

export function snapshotTrackedHttpRequests(): { total: number; routes: Record<string, number> } {
  const map = getActiveHttpRoutesMap();
  const routes: Record<string, number> = {};
  let total = 0;
  for (const [label, count] of map.entries()) {
    if (count > 0) {
      routes[label] = count;
      total += count;
    }
  }
  return { total, routes };
}

const RUNTIME_TELEMETRY_KEY: symbol = Symbol.for("pi-web.runtimeTelemetry.v1");

function getGlobalController(): RuntimeTelemetryController | undefined {
  return (globalThis as Record<symbol, RuntimeTelemetryController | undefined>)[RUNTIME_TELEMETRY_KEY];
}

export function startRuntimeTelemetry(options?: RuntimeTelemetryOptions): RuntimeTelemetryController {
  const existing = getGlobalController();
  if (existing?.isActive()) return existing;
  const controller = existing ?? createRuntimeTelemetryController(options);
  (globalThis as Record<symbol, RuntimeTelemetryController | undefined>)[RUNTIME_TELEMETRY_KEY] = controller;
  controller.start();
  return controller;
}

export function stopRuntimeTelemetry(): void {
  const existing = getGlobalController();
  existing?.stop();
  (globalThis as Record<symbol, RuntimeTelemetryController | undefined>)[RUNTIME_TELEMETRY_KEY] = undefined;
}

export function resetRuntimeTelemetryWindowIfNoStalls(): void {
  getGlobalController()?.resetWindowIfNoStalls?.();
}

export function getRuntimeTelemetrySnapshot(now = Date.now()): RuntimeTelemetrySnapshot {
  const existing = getGlobalController();
  if (existing) return existing.getSnapshot(now);
  return {
    sampledAt: now,
    memory: readMemoryTelemetry(),
    eventLoop: {
      active: false,
      source: "none",
      sampleCount: 0,
      p50Ms: 0,
      p95Ms: 0,
      maxMs: 0,
      jankCount: 0,
      jankThresholdMs: DEFAULT_EVENT_LOOP_JANK_THRESHOLD_MS,
      lastJankAt: null,
      lastJankMs: null,
      stallCount: 0,
      stallThresholdMs: DEFAULT_EVENT_LOOP_STALL_LOG_MS,
      recentStalls: [],
    },
    storageCleanup: {
      enabled: parseBoolEnv(process.env.PI_WEB_TEMP_CLEANUP, true),
      ttlMs: DEFAULT_TEMP_CLEANUP_TTL_MS,
      intervalMs: DEFAULT_TEMP_CLEANUP_INTERVAL_MS,
      runs: 0,
      lastRunAt: null,
      lastDurationMs: null,
      lastScannedEntries: 0,
      lastRemovedEntries: 0,
      lastReclaimedBytes: 0,
      lastSkippedProtected: 0,
      totalRemovedEntries: 0,
      totalReclaimedBytes: 0,
      lastError: false,
    },
  };
}
