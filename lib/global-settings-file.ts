import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";

// Locked read-modify-write of the global `settings.json` for the keys pi's
// SettingsManager has no setter for (`defaultTools`). The lock is the one
// SettingsManager takes on the same path, so neither overwrites the other.

const READ_CACHE_TTL_MS = 250;

interface GlobalSettingsRuntimeState {
  queues: Map<string, Promise<unknown>>;
  inFlightRead: Map<string, Promise<Record<string, unknown>>>;
  readCache: Map<string, { sig: string; data: Record<string, unknown>; ts: number }>;
}

declare global {
  var __piGlobalSettingsRuntimeState: GlobalSettingsRuntimeState | undefined;
}

function getRuntimeState(): GlobalSettingsRuntimeState {
  if (!globalThis.__piGlobalSettingsRuntimeState) {
    globalThis.__piGlobalSettingsRuntimeState = {
      queues: new Map(),
      inFlightRead: new Map(),
      readCache: new Map(),
    };
  }
  return globalThis.__piGlobalSettingsRuntimeState;
}

export function clearGlobalSettingsReadCache(): void {
  const state = getRuntimeState();
  state.readCache.clear();
  state.inFlightRead.clear();
}

function enqueuePathOp<T>(resolvedPath: string, work: () => Promise<T>): Promise<T> {
  const state = getRuntimeState();
  const prev = state.queues.get(resolvedPath) ?? Promise.resolve();
  const next = prev.then(work, work);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  state.queues.set(resolvedPath, settled);
  void settled.finally(() => {
    if (state.queues.get(resolvedPath) === settled) {
      state.queues.delete(resolvedPath);
    }
  });
  return next;
}

function readStatSignature(filePath: string): string | null {
  try {
    const st = statSync(filePath);
    return `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch {
    return null;
  }
}

export function getGlobalSettingsPath(agentDir = getAgentDir()): string {
  return join(agentDir, "settings.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSettings(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
  if (!isRecord(parsed)) throw new Error("Invalid settings.json: expected an object");
  return parsed;
}

/** The raw `defaultTools` entries, `+name` / `-name` modifiers included; undefined when unset. */
export function defaultToolEntries(settings: Record<string, unknown>): string[] | undefined {
  if (settings.defaultTools === undefined) return undefined;
  if (
    !Array.isArray(settings.defaultTools)
    || settings.defaultTools.some((name) => typeof name !== "string")
  ) {
    throw new Error("Invalid settings.json: defaultTools must be an array of strings");
  }
  return [...settings.defaultTools as string[]];
}

/** Read the settings under the lock; a missing file reads as `{}` without being created. */
export async function readGlobalSettings<T>(
  settingsPath: string,
  read: (settings: Record<string, unknown>) => T,
): Promise<T> {
  const resolvedPath = resolve(settingsPath);
  const sig = readStatSignature(resolvedPath);
  const state = getRuntimeState();
  if (!sig) {
    state.readCache.delete(resolvedPath);
    return read({});
  }

  const cached = state.readCache.get(resolvedPath);
  if (cached && cached.sig === sig && Date.now() - cached.ts < READ_CACHE_TTL_MS) {
    return read(structuredClone(cached.data));
  }

  let loader = state.inFlightRead.get(resolvedPath);
  if (!loader) {
    loader = enqueuePathOp(resolvedPath, async () => {
      const currentSig = readStatSignature(resolvedPath);
      if (!currentSig) {
        state.readCache.delete(resolvedPath);
        return {};
      }
      const release = await lockfile.lock(resolvedPath, { realpath: false, retries: 10 });
      try {
        const parsed = parseSettings(resolvedPath);
        const postSig = readStatSignature(resolvedPath) ?? currentSig;
        state.readCache.set(resolvedPath, {
          sig: postSig,
          data: structuredClone(parsed),
          ts: Date.now(),
        });
        return parsed;
      } finally {
        await release();
      }
    }).finally(() => {
      if (state.inFlightRead.get(resolvedPath) === loader) {
        state.inFlightRead.delete(resolvedPath);
      }
    });
    state.inFlightRead.set(resolvedPath, loader);
  }

  const snapshot = await loader;
  return read(structuredClone(snapshot));
}

/**
 * Change the settings under the lock and write them back with mode 0600. `update`
 * mutates the object it is given; a file that does not parse is left untouched.
 */
export async function updateGlobalSettings<T>(
  settingsPath: string,
  update: (settings: Record<string, unknown>) => T,
): Promise<T> {
  const resolvedPath = resolve(settingsPath);
  const state = getRuntimeState();
  state.readCache.delete(resolvedPath);
  state.inFlightRead.delete(resolvedPath);

  return enqueuePathOp(resolvedPath, async () => {
    state.readCache.delete(resolvedPath);
    mkdirSync(dirname(resolvedPath), { recursive: true });
    try {
      writeFileSync(resolvedPath, "{}", { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const release = await lockfile.lock(resolvedPath, { realpath: false, retries: 10 });
    try {
      const settings = parseSettings(resolvedPath);
      const result = update(settings);
      writeFileSync(resolvedPath, JSON.stringify(settings, null, 2), "utf8");
      chmodSync(resolvedPath, 0o600);
      state.readCache.delete(resolvedPath);
      return result;
    } finally {
      await release();
    }
  });
}
