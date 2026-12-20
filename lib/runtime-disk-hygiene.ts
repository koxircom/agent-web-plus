import { lstatSync, readdirSync, readlinkSync, rmSync, statSync } from "fs";
import { homedir } from "os";
import { dirname, join, resolve } from "path";

export const DEFAULT_KEEP_CODEX_VERSIONS = 2;
export const DEFAULT_TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_DISK_HYGIENE_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const INITIAL_DISK_HYGIENE_DELAY_MS = 30 * 1000;

export interface CodexUpdatePruneOptions {
  rootDir?: string;
  keepVersions?: number;
  tempMaxAgeMs?: number;
  nowMs?: number;
}

export interface CodexUpdatePruneResult {
  rootDir: string;
  keptVersions: string[];
  removedVersions: string[];
  removedTempEntries: string[];
  freedBytesEstimate: number;
}

function defaultCodexAutoUpdateRoot(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  return join(agentDir, "codex-auto-update");
}

function parseSemverTuple(name: string): number[] | null {
  const cleaned = name.trim().replace(/^v/i, "");
  if (!/^\d+(?:\.\d+){1,3}$/.test(cleaned)) return null;
  return cleaned.split(".").map((n) => Number.parseInt(n, 10));
}

function compareSemverDesc(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const da = a[i] ?? 0;
    const db = b[i] ?? 0;
    if (da !== db) return db - da;
  }
  return 0;
}

function directorySizeBytes(dirPath: string): number {
  let total = 0;
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dirPath, entry.name);
      try {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) total += directorySizeBytes(full);
        else total += statSync(full).size;
      } catch {
        /* ignore unreadable child */
      }
    }
  } catch {
    /* ignore */
  }
  return total;
}

function resolveProtectedVersionNames(rootDir: string): Set<string> {
  const protectedNames = new Set<string>();
  const resolvedRoot = resolve(rootDir);
  for (const pointer of ["current", "active", "latest"]) {
    const pointerPath = join(rootDir, pointer);
    try {
      const st = lstatSync(pointerPath);
      if (!st.isSymbolicLink()) continue;
      const target = readlinkSync(pointerPath);
      const resolvedTarget = resolve(dirname(pointerPath), target);
      if (resolvedTarget.startsWith(resolvedRoot + "/")) {
        const rel = resolvedTarget.slice(resolvedRoot.length + 1).split(/[\\/]/)[0];
        if (rel) protectedNames.add(rel);
      } else {
        const base = resolvedTarget.split(/[\\/]/).filter(Boolean).pop();
        if (base) protectedNames.add(base);
      }
    } catch {
      /* ignore missing or non-symlink pointer */
    }
  }
  return protectedNames;
}

export function pruneCodexAutoUpdateDir(options: CodexUpdatePruneOptions = {}): CodexUpdatePruneResult {
  const rootDir = options.rootDir ?? defaultCodexAutoUpdateRoot();
  const keepVersions = Math.max(1, options.keepVersions ?? DEFAULT_KEEP_CODEX_VERSIONS);
  const tempMaxAgeMs = Math.max(0, options.tempMaxAgeMs ?? DEFAULT_TEMP_MAX_AGE_MS);
  const nowMs = options.nowMs ?? Date.now();

  const result: CodexUpdatePruneResult = {
    rootDir,
    keptVersions: [],
    removedVersions: [],
    removedTempEntries: [],
    freedBytesEstimate: 0,
  };

  let entries;
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return result;
  }

  const protectedNames = resolveProtectedVersionNames(rootDir);
  const versionCandidates: Array<{ name: string; fullPath: string; tuple: number[] }> = [];

  for (const entry of entries) {
    const name = entry.name;
    const fullPath = join(rootDir, name);
    try {
      if (entry.isSymbolicLink()) continue;

      if (name.endsWith(".tmp") || name.endsWith(".part") || name.startsWith(".tmp")) {
        const st = statSync(fullPath);
        if (nowMs - st.mtimeMs >= tempMaxAgeMs) {
          const bytes = entry.isDirectory() ? directorySizeBytes(fullPath) : st.size;
          rmSync(fullPath, { recursive: true, force: true });
          result.removedTempEntries.push(name);
          result.freedBytesEstimate += bytes;
        }
        continue;
      }

      if (!entry.isDirectory()) continue;
      const tuple = parseSemverTuple(name);
      if (tuple) {
        versionCandidates.push({ name, fullPath, tuple });
      }
    } catch {
      /* keep cleanup fail-safe */
    }
  }

  // Handle nested releases/<version> layout if present alongside top-level dirs.
  const nestedBases = [join(rootDir, "versions"), join(rootDir, "releases")];
  for (const baseDir of nestedBases) {
    try {
      const subEntries = readdirSync(baseDir, { withFileTypes: true });
      const nestedCandidates: Array<{ name: string; fullPath: string; tuple: number[] }> = [];
      for (const entry of subEntries) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
        const tuple = parseSemverTuple(entry.name);
        if (tuple) {
          nestedCandidates.push({ name: entry.name, fullPath: join(baseDir, entry.name), tuple });
        }
      }
      nestedCandidates.sort((a, b) => compareSemverDesc(a.tuple, b.tuple));
      for (let i = 0; i < nestedCandidates.length; i++) {
        const cand = nestedCandidates[i]!;
        if (i < keepVersions || protectedNames.has(cand.name)) {
          result.keptVersions.push(cand.name);
          continue;
        }
        const bytes = directorySizeBytes(cand.fullPath);
        rmSync(cand.fullPath, { recursive: true, force: true });
        result.removedVersions.push(cand.name);
        result.freedBytesEstimate += bytes;
      }
    } catch {
      /* nested folder absent */
    }
  }

  versionCandidates.sort((a, b) => compareSemverDesc(a.tuple, b.tuple));
  for (let i = 0; i < versionCandidates.length; i++) {
    const cand = versionCandidates[i]!;
    if (i < keepVersions || protectedNames.has(cand.name)) {
      result.keptVersions.push(cand.name);
      continue;
    }
    try {
      const bytes = directorySizeBytes(cand.fullPath);
      rmSync(cand.fullPath, { recursive: true, force: true });
      result.removedVersions.push(cand.name);
      result.freedBytesEstimate += bytes;
    } catch {
      /* ignore locked/in-use dir */
    }
  }

  return result;
}
