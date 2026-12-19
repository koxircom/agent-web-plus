import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "./atomic-file";
import { invalidateModelsCache } from "./models-cache";

const require = createRequire(import.meta.url);
const {
  createStateStore,
  getSharedStateStore,
  withAgentStateLock,
  withAgentStateLockSync,
} = require("./enhancement-state-store.cjs") as {
  getSharedStateStore: (opts: { agentDir: string }) => {
    read: () => {
      ok: boolean;
      revision: number;
      state: Record<string, unknown>;
      storageVersion: number;
    };
  };
  createStateStore: (opts: { agentDir: string }) => {
    ensureInitializedFromLegacyLocked: (opts?: { modelsConfigPath?: string }) => {
      ok: boolean;
      revision: number;
      state: Record<string, unknown>;
      storageVersion: number;
      alreadyInitialized?: boolean;
    };
    read: () => {
      ok: boolean;
      revision: number;
      state: Record<string, unknown>;
      storageVersion: number;
    };
  };
  withAgentStateLock: <T>(agentDir: string, fn: () => T, options?: { timeoutMs?: number; pollIntervalMs?: number }) => Promise<T>;
  withAgentStateLockSync: <T>(agentDir: string, fn: () => T) => T;
};

const MODEL_COST_KEYS = ["input", "output", "cacheRead", "cacheWrite"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeModelCost(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const providedKeys = MODEL_COST_KEYS.filter((key) => value[key] !== undefined);
  if (providedKeys.length === 0) return undefined;
  if (providedKeys.some((key) => (
    typeof value[key] !== "number" || !Number.isFinite(value[key])
  ))) return undefined;

  return Object.fromEntries([
    ...Object.entries(value),
    ...MODEL_COST_KEYS.map((key) => [key, value[key] ?? 0]),
  ]);
}

/** Complete partial cost groups with zero; omit a cost group only when it is empty. */
export function normalizeModelsConfigCosts(
  data: Record<string, unknown>,
): Record<string, unknown> {
  const normalized = structuredClone(data);
  if (!isRecord(normalized.providers)) return normalized;

  for (const provider of Object.values(normalized.providers)) {
    if (!isRecord(provider) || !Array.isArray(provider.models)) continue;
    for (const model of provider.models) {
      if (!isRecord(model) || !("cost" in model)) continue;
      const cost = normalizeModelCost(model.cost);
      if (cost) model.cost = cost;
      else delete model.cost;
    }
  }
  return normalized;
}

function sanitizeModelsConfig(data: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(data.providers)) return data;

  const providers = Object.fromEntries(Object.entries(data.providers).map(([providerId, provider]) => {
    if (!isRecord(provider) || !Array.isArray(provider.models)) return [providerId, provider];
    const models = provider.models.filter((model) => (
      !isRecord(model) || typeof model.id !== "string" || model.id.trim().length > 0
    ));
    return [providerId, { ...provider, models }];
  }));

  return { ...data, providers };
}

export function getModelsConfigPath(): string {
  return join(getAgentDir(), "models.json");
}

/** models.json exists but its contents cannot be used, so it must not be replaced. */
export class ModelsConfigReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelsConfigReadError";
  }
}

/** A submitted config cannot satisfy the models.json root schema. */
export class ModelsConfigWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelsConfigWriteError";
  }
}

/** Stale decorator submission conflicts with authoritative canonical enhancement state. */
export class ModelsConfigConflictError extends Error {
  constructor(
    message = "Session tags or decorations have been modified. Please refresh the page or use the tag operations API to update tags.",
  ) {
    super(message);
    this.name = "ModelsConfigConflictError";
  }
}

/**
 * Mirrors pi's `stripJsonComments` (utils/json.js, not exported by the SDK):
 * drops `//` line comments and trailing commas, leaving string literals alone.
 */
function stripJsonComments(input: string): string {
  return input
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, (match) => (match[0] === '"' ? match : ""))
    .replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (match, tail?: string) => tail ?? (match[0] === '"' ? match : ""));
}

/**
 * Reads models.json from disk with SDK leniency.
 */
declare global {
  var __piModelsDiskConfigCache: Map<string, { sig: string; data: Record<string, unknown> }> | undefined;
}

function getModelsDiskConfigCache(): Map<string, { sig: string; data: Record<string, unknown> }> {
  if (!globalThis.__piModelsDiskConfigCache) {
    globalThis.__piModelsDiskConfigCache = new Map();
  }
  return globalThis.__piModelsDiskConfigCache;
}

export function clearModelsDiskConfigCache(): void {
  globalThis.__piModelsDiskConfigCache?.clear();
}

function readDiskModelsConfig(modelsPath: string): Record<string, unknown> {
  const absPath = path.resolve(modelsPath);
  const cache = getModelsDiskConfigCache();
  let sig = "";
  try {
    const st = statSync(absPath);
    sig = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch (err) {
    cache.delete(absPath);
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { providers: {} };
    }
    throw new ModelsConfigReadError(
      `Failed to read ${modelsPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const cached = cache.get(absPath);
  if (cached && cached.sig === sig) {
    return structuredClone(cached.data);
  }

  let parsed: unknown;
  try {
    const content = readFileSync(absPath, "utf8").replace(/^\uFEFF/, "");
    if (!content.trim()) {
      const empty = { providers: {} };
      cache.set(absPath, { sig, data: structuredClone(empty) });
      return empty;
    }
    parsed = JSON.parse(stripJsonComments(content));
  } catch (error) {
    cache.delete(absPath);
    throw new ModelsConfigReadError(
      `Failed to read ${modelsPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(parsed)) {
    cache.delete(absPath);
    throw new ModelsConfigReadError(`Failed to read ${modelsPath}: expected a JSON object`);
  }
  if (!isRecord(parsed.providers)) {
    cache.delete(absPath);
    throw new ModelsConfigReadError(
      `Invalid models.json schema: providers must be present and be an object\n\nFile: ${modelsPath}`,
    );
  }
  cache.set(absPath, { sig, data: structuredClone(parsed) });
  return parsed;
}

/**
 * Reads models.json with the same leniency as pi's loader (BOM, `//` comments,
 * trailing commas). A file pi accepts must never read as empty here: the panel
 * saves its whole draft, so an empty read would delete every provider on the
 * next save. Unusable contents throw instead.
 *
 * If canonical enhancement state exists, overlays authoritative tags, mappings, colors,
 * sessionTagsRevision, and adds explicit enhancementStateRevision.
 * Does not initialize state if it does not exist (legacy uninitialized reads raw disk).
 */
export function readModelsConfig(
  modelsPath = getModelsConfigPath(),
): Record<string, unknown> {
  const diskConfig = readDiskModelsConfig(modelsPath);
  const result: Record<string, unknown> = { ...diskConfig };

  const agentDir = dirname(modelsPath);
  try {
    const store = getSharedStateStore({ agentDir });
    const canonical = store.read();
    if (canonical && canonical.ok && canonical.state) {
      result.sessionTagsDefinitions = structuredClone(canonical.state.sessionTagsDefinitions ?? []);
      result.sessionTagMappings = structuredClone(canonical.state.sessionTagMappings ?? {});
      result.sessionColors = structuredClone(canonical.state.sessionColors ?? {});
      result.sessionTagsRevision = canonical.revision;
      result.enhancementStateRevision = canonical.revision;
    }
  } catch {
    // Uninitialized or missing canonical state: keep raw legacy disk contents, do not init
  }

  return result;
}

/** Compare JSON content without changing business arrays or nested revision fields. */
function stableConfigJson(value: unknown): string {
  const canonical = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(canonical);
    if (isRecord(input)) {
      return Object.fromEntries(Object.keys(input).sort().map((key) => [key, canonical(input[key])]));
    }
    return input;
  };
  return JSON.stringify(canonical(value));
}

function sameStoredConfig(current: Record<string, unknown>, next: Record<string, unknown>): boolean {
  if (stableConfigJson(current) === stableConfigJson(next)) return true;
  // Old clients may keep incrementing the archive synchronization revision.
  // Both sides must already have a valid revision before ignoring only this root key.
  if (typeof current.archivedRevision !== "number" || !Number.isFinite(current.archivedRevision) || current.archivedRevision <= 0 ||
      typeof next.archivedRevision !== "number" || !Number.isFinite(next.archivedRevision) || next.archivedRevision <= 0 ||
      !Array.isArray(current.archivedSessions) || !Array.isArray(next.archivedSessions)) return false;
  const before = { ...current };
  const after = { ...next };
  delete before.archivedRevision;
  delete after.archivedRevision;
  return stableConfigJson(before) === stableConfigJson(after);
}

function hasDecoratorDifferences(
  data: Record<string, unknown>,
  canonicalState: Record<string, unknown>,
): boolean {
  if ("sessionTagsDefinitions" in data && data.sessionTagsDefinitions !== undefined) {
    const fromBody = data.sessionTagsDefinitions;
    const fromCanonical = canonicalState.sessionTagsDefinitions ?? [];
    if (stableConfigJson(fromBody) !== stableConfigJson(fromCanonical)) {
      return true;
    }
  }

  if ("sessionTagMappings" in data && data.sessionTagMappings !== undefined) {
    const fromBody = data.sessionTagMappings;
    const fromCanonical = canonicalState.sessionTagMappings ?? {};
    if (stableConfigJson(fromBody) !== stableConfigJson(fromCanonical)) {
      return true;
    }
  }

  if ("sessionColors" in data && data.sessionColors !== undefined) {
    const fromBody = data.sessionColors;
    const fromCanonical = canonicalState.sessionColors ?? {};
    if (stableConfigJson(fromBody) !== stableConfigJson(fromCanonical)) {
      return true;
    }
  }

  return false;
}

export function writeModelsConfig(
  data: Record<string, unknown>,
  modelsPath = getModelsConfigPath(),
  options?: { protectArchive?: boolean },
): void {
  if (!isRecord(data) || !isRecord(data.providers)) {
    throw new ModelsConfigWriteError(
      'Invalid models.json config: "providers" is required and must be an object',
    );
  }

  const agentDir = dirname(modelsPath);

  withAgentStateLockSync(agentDir, () => {
    // 1. Read disk config under lock to protect unknown keys and fail fast on corrupted legacy disk
    const currentDisk = readDiskModelsConfig(modelsPath);

    // An absent archive has no entries. Permit its one-time empty initialization
    // under the same lock; never accept a stale empty list after entries exist.
    const initializeEmptyArchive = options?.protectArchive && !("archivedSessions" in currentDisk)
      && Array.isArray(data.archivedSessions) && data.archivedSessions.length === 0
      && Number.isSafeInteger(data.archivedRevision) && (data.archivedRevision as number) >= 0;
    // Legacy whole-config writes cannot assert an intentional archive change.
    if (options?.protectArchive) {
      if ("archivedSessions" in data && !initializeEmptyArchive && stableConfigJson(data.archivedSessions) !== stableConfigJson(currentDisk.archivedSessions)) {
        throw new ModelsConfigConflictError("归档状态已变化，请刷新后使用归档操作重试。");
      }
      if (!("archivedSessions" in data) && "archivedRevision" in data && data.archivedRevision !== currentDisk.archivedRevision) {
        throw new ModelsConfigConflictError("归档版本不能通过整包配置修改。");
      }
    }

    // 2. Ensure canonical state initialized from original disk decorators
    const store = createStateStore({ agentDir });
    store.ensureInitializedFromLegacyLocked({ modelsConfigPath: modelsPath });
    const canonical = store.read();
    const canonicalState = canonical.state as Record<string, unknown>;

    // 3. Detect stale legacy decorator snapshot or modification conflict
    if (hasDecoratorDifferences(data, canonicalState)) {
      throw new ModelsConfigConflictError(
        "Session tags or decorations have been modified. Please refresh the page or use the tag operations API to update tags.",
      );
    }

    // 4. Prepare data to write to disk
    const dir = dirname(modelsPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

    const normalized = normalizeModelsConfigCosts(sanitizeModelsConfig(data));

    // Whole-model config update preserving submitted fields and unknown disk fields
    const toWrite: Record<string, unknown> = {
      ...currentDisk,
      ...normalized,
    };

    if (options?.protectArchive) {
      for (const key of ["archivedSessions", "archivedRevision"]) {
        if (key in currentDisk) toWrite[key] = currentDisk[key]; else delete toWrite[key];
      }
      if (initializeEmptyArchive) {
        toWrite.archivedSessions = [];
        toWrite.archivedRevision = data.archivedRevision;
      }
      // Explicit reset is compatible only when the submitted archive content
      // exactly matches the current content checked under the same lock.
      if ("archivedSessions" in data && data.archivedRevision === 0) toWrite.archivedRevision = 0;
    }

    // Preserve existing disk decorator history; never apply body's 3 decorator fields to disk
    if ("sessionTagsDefinitions" in currentDisk) {
      toWrite.sessionTagsDefinitions = currentDisk.sessionTagsDefinitions;
    } else {
      delete toWrite.sessionTagsDefinitions;
    }

    if ("sessionTagMappings" in currentDisk) {
      toWrite.sessionTagMappings = currentDisk.sessionTagMappings;
    } else {
      delete toWrite.sessionTagMappings;
    }

    if ("sessionColors" in currentDisk) {
      toWrite.sessionColors = currentDisk.sessionColors;
    } else {
      delete toWrite.sessionColors;
    }

    if ("sessionTagsRevision" in currentDisk) {
      toWrite.sessionTagsRevision = currentDisk.sessionTagsRevision;
    } else {
      delete toWrite.sessionTagsRevision;
    }

    // Never persist API-only enhancementStateRevision to disk
    delete toWrite.enhancementStateRevision;

    // 5. Check if changed before writing
    if (existsSync(modelsPath) && sameStoredConfig(currentDisk, toWrite)) {
      return;
    }

    writePrivateFileAtomicSync(modelsPath, JSON.stringify(toWrite, null, 2));
    getModelsDiskConfigCache().delete(path.resolve(modelsPath));
    invalidateModelsCache();
  });
}

type ArchiveIntentFence = { id: string; archivedAt: number };

function archiveFencesPath(modelsPath: string): string {
  return join(dirname(modelsPath), "archive-intent-fences-v1.json");
}

function readArchiveIntentFences(modelsPath: string): ArchiveIntentFence[] {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(archiveFencesPath(modelsPath), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ModelsConfigReadError("归档栅栏数据无法读取，未作修改");
  }
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.fences) || !value.fences.every((f: unknown) =>
    isRecord(f) && typeof f.id === "string" && !!f.id && f.id.length <= 512 && f.id.trim() === f.id
      && typeof f.archivedAt === "number" && Number.isFinite(f.archivedAt) && f.archivedAt > 0)) {
    throw new ModelsConfigReadError("归档栅栏数据无效，未作修改");
  }
  return value.fences as ArchiveIntentFence[];
}

/** Permanently fence a legacy archive attempt and observe the target under the same lock. */
export function fenceUncertainArchiveIntent(id: string, archivedAt: number, modelsPath = getModelsConfigPath()): { current: unknown; revision: number } {
  if (typeof id !== "string" || !id || id.length > 512 || id.trim() !== id || typeof archivedAt !== "number" || !Number.isFinite(archivedAt) || archivedAt <= 0) {
    throw new TypeError("invalid archive fence");
  }
  return withAgentStateLockSync(dirname(modelsPath), () => {
    const disk = readDiskModelsConfig(modelsPath);
    if (disk.archivedSessions !== undefined && !Array.isArray(disk.archivedSessions)) throw new ModelsConfigReadError("归档数据无效");
    const revision = disk.archivedRevision ?? 0;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) throw new ModelsConfigReadError("归档版本无效");
    const entries = (disk.archivedSessions ?? []) as unknown[];
    const ids = entries.map((item) => typeof item === "string" ? item : isRecord(item) ? item.id : null);
    if (ids.some((item) => typeof item !== "string" || !item) || new Set(ids).size !== ids.length) throw new ModelsConfigReadError("归档身份无效");
    const fences = readArchiveIntentFences(modelsPath);
    if (!fences.some((f) => f.id === id && f.archivedAt === archivedAt)) {
      if (fences.length >= 4096) throw new ModelsConfigWriteError("归档栅栏已达到上限，原意图保留");
      writePrivateFileAtomicSync(archiveFencesPath(modelsPath), JSON.stringify({ version: 1, fences: [...fences, { id, archivedAt }] }, null, 2));
    }
    const index = ids.indexOf(id);
    return { current: index < 0 ? null : entries[index], revision };
  });
}

type ArchiveMutationResult = { ok: true; revision: number } | { ok: false; conflicts: string[] };

/** Caller holds the agent state lock and supplies explicit per-session expectations. */
function mutateArchivedSessionsLocked(operations: unknown, modelsPath: string): ArchiveMutationResult {
  const apply = require("./archive-operations.cjs").applyArchiveOperations as (
    entries: unknown[], operations: unknown,
  ) => { ok: true; entries: unknown[] } | { ok: false; conflicts: string[] };
  const disk = readDiskModelsConfig(modelsPath);
  if (disk.archivedSessions !== undefined && !Array.isArray(disk.archivedSessions)) {
    throw new ModelsConfigReadError("归档会话数据格式无效，未作修改");
  }
  const current = (disk.archivedSessions ?? []) as unknown[];
  const result = apply(current, operations);
  if (!result.ok) return result;
  const fences = readArchiveIntentFences(modelsPath);
  const blocked = (operations as Array<{id: string; expected: unknown; desired: unknown}>).filter((op) => {
    const desired = op.desired;
    return op.expected === null && isRecord(desired) && fences.some((f) => f.id === op.id && f.archivedAt === desired.archivedAt);
  });
  if (blocked.length) return { ok: false, conflicts: blocked.map((op) => op.id) };
  const oldRevision = disk.archivedRevision === undefined ? 0 : disk.archivedRevision;
  if (typeof oldRevision !== "number" || !Number.isSafeInteger(oldRevision) || oldRevision < 0) {
    throw new ModelsConfigReadError("归档版本无效，未作修改");
  }
  if (stableConfigJson(current) === stableConfigJson(result.entries)) return { ok: true, revision: oldRevision };
  if (oldRevision >= Number.MAX_SAFE_INTEGER) throw new ModelsConfigWriteError("归档版本已达到上限");
  const revision = Math.max(Date.now(), oldRevision + 1);
  const dir = dirname(modelsPath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writePrivateFileAtomicSync(modelsPath, JSON.stringify({ ...disk, archivedSessions: result.entries, archivedRevision: revision }, null, 2));
  invalidateModelsCache();
  return { ok: true, revision };
}

/** Preserve the synchronous contract for existing non-route callers. */
export function mutateArchivedSessions(operations: unknown, modelsPath = getModelsConfigPath()): ArchiveMutationResult {
  return withAgentStateLockSync(dirname(modelsPath), () => mutateArchivedSessionsLocked(operations, modelsPath));
}

/** Wait without blocking the event loop for a concurrent agent-state writer. */
export function mutateArchivedSessionsAsync(operations: unknown, modelsPath = getModelsConfigPath()): Promise<ArchiveMutationResult> {
  return withAgentStateLock(dirname(modelsPath), () => mutateArchivedSessionsLocked(operations, modelsPath), { timeoutMs: 5000 });
}
