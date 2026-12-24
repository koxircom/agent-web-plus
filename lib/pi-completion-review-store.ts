import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import mutex from "./agent-state-mutex.cjs";

export class PiCompletionReviewStoreError extends Error {
  constructor(readonly code: "INVALID_REQUEST" | "EVENT_NOT_FOUND" | "UNAVAILABLE", message: string) {
    super(message);
    this.name = "PiCompletionReviewStoreError";
  }
}

export type PiCompletionReviewSnapshot = {
  version: 1;
  available: boolean;
  sessions: { sessionId: string; pendingTurnIds: string[] }[];
  unknownSessionIds?: string[];
};

export type PiSettledRunState = "pending" | "failed" | "stopped" | "suppressed" | "incomplete" | "unknown";

type RunState = "running" | PiSettledRunState;
type RunReceipt = {
  version: 1;
  sessionId: string;
  runId: string;
  state: RunState;
  startedAt: number;
  settledAt?: number;
  stopReason?: string;
};
type SessionRows = {
  events: RunReceipt[];
  viewedRunIds: Set<string>;
  uncertainRunIds: Set<string>;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_DIRECTORY_PATTERN = /^[0-9a-f]{64}$/;
const RUN_FILE_PATTERN = /^run-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i;
const UNCERTAIN_FILE_PATTERN = /^uncertain-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i;
const VIEWED_FILE = "viewed-v1.json";
const ACTIVE_MARKER = "pi-completion-review-v1.active.json";

function validSessionId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512;
}

function validRunId(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function runKey(sessionId: string, runId: string): string {
  return JSON.stringify([sessionId, runId]);
}

function sessionDirectoryName(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex");
}

function fsyncDirectory(path: string): void {
  if (process.platform === "win32") return;
  const fd = openSync(path, "r");
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}

function ensureDirectory(path: string): void {
  const firstCreated = mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Completion review path is not a private directory");
  if (firstCreated && process.platform !== "win32") {
    for (let current = path; ; current = dirname(current)) {
      fsyncDirectory(dirname(current));
      if (current === firstCreated) break;
    }
  }
}

function readJsonFile(path: string): unknown {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Completion review record is not a regular file");
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJsonAtomic(path: string, value: unknown): void {
  const dir = dirname(path);
  const temp = join(dir, "." + basename(path) + "-" + randomUUID() + ".tmp");
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(value), "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(temp, path);
    fsyncDirectory(dir);
  } finally {
    try { unlinkSync(temp); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

function readRun(
  path: string,
  expectedSessionId: string | undefined,
  expectedRunId: string,
  readJson: (filePath: string) => unknown = readJsonFile,
): RunReceipt {
  const value = readJson(path) as Partial<RunReceipt> | null;
  if (!value || value.version !== 1 || (expectedSessionId !== undefined && value.sessionId !== expectedSessionId) || value.runId !== expectedRunId ||
      !["running", "pending", "failed", "stopped", "suppressed", "incomplete", "unknown"].includes(String(value.state)) ||
      !Number.isSafeInteger(value.startedAt) || (value.startedAt as number) < 0 ||
      (value.settledAt !== undefined && (!Number.isSafeInteger(value.settledAt) || value.settledAt < 0)) ||
      (value.stopReason !== undefined && typeof value.stopReason !== "string")) {
    throw new Error("Invalid Pi run receipt");
  }
  return value as RunReceipt;
}

function readSessionRows(
  dir: string,
  expectedSessionId: string,
  readJson: (filePath: string) => unknown = readJsonFile,
): SessionRows {
  const events: RunReceipt[] = [];
  const eventIds = new Set<string>();
  const viewedRunIds = new Set<string>();
  const uncertainRunIds = new Set<string>();

  for (const file of readdirSync(dir)) {
    const runMatch = RUN_FILE_PATTERN.exec(file);
    if (runMatch) {
      const runId = runMatch[1];
      if (eventIds.has(runId)) throw new Error("Duplicate Pi run receipt");
      eventIds.add(runId);
      events.push(readRun(join(dir, file), expectedSessionId, runId, readJson));
      continue;
    }
    const uncertainMatch = UNCERTAIN_FILE_PATTERN.exec(file);
    if (uncertainMatch) {
      const value = readJson(join(dir, file)) as { version?: unknown; sessionId?: unknown; runId?: unknown } | null;
      const runId = uncertainMatch[1];
      if (!value || value.version !== 1 || value.sessionId !== expectedSessionId || value.runId !== runId) {
        throw new Error("Invalid Pi uncertain-run receipt");
      }
      uncertainRunIds.add(runId);
      continue;
    }
    if (file === VIEWED_FILE) {
      const value = readJson(join(dir, file)) as { version?: unknown; sessionId?: unknown; runIds?: unknown } | null;
      if (!value || value.version !== 1 || value.sessionId !== expectedSessionId || !Array.isArray(value.runIds) ||
          value.runIds.some(id => !validRunId(id)) || new Set(value.runIds).size !== value.runIds.length) {
        throw new Error("Invalid Pi completion review marker");
      }
      for (const runId of value.runIds as string[]) viewedRunIds.add(runId);
      continue;
    }
    if (file === ".agent-state-mutex") continue;
    if (/^\..+\.tmp$/.test(file)) throw new Error("Uncommitted Pi completion review write");
    throw new Error("Unknown file in Pi completion review store");
  }

  for (const runId of viewedRunIds) {
    const event = events.find(row => row.runId === runId);
    if (!event || event.state !== "pending") throw new Error("Pi completion review marker references a non-pending event");
  }
  events.sort((a, b) => a.startedAt - b.startedAt || a.runId.localeCompare(b.runId));
  return { events, viewedRunIds, uncertainRunIds };
}

function unavailableSnapshot(): PiCompletionReviewSnapshot {
  return { version: 1, available: false, sessions: [] };
}

export function createPiCompletionReviewStore(agentDir: string) {
  const stateDir = join(agentDir, "state");
  const root = join(stateDir, "pi-completion-review-v1");
  const activeMarker = join(stateDir, ACTIVE_MARKER);
  // Every key is added only after validating the caller-supplied session/run
  // identity, so uncertainty can be reported for that exact session.
  const locallyUncertainRunIdsBySession = new Map<string, Set<string>>();
  const sessionDir = (sessionId: string) => join(root, sessionDirectoryName(sessionId));

  function markLocallyUncertain(sessionId: string, runId: string): void {
    let runIds = locallyUncertainRunIdsBySession.get(sessionId);
    if (!runIds) locallyUncertainRunIdsBySession.set(sessionId, runIds = new Set());
    runIds.add(runId);
  }

  function clearLocallyUncertain(sessionId: string, runId: string): void {
    const runIds = locallyUncertainRunIdsBySession.get(sessionId);
    if (!runIds) return;
    runIds.delete(runId);
    if (!runIds.size) locallyUncertainRunIdsBySession.delete(sessionId);
  }

  const jsonFileCache = new Map<string, { sig: string; value: unknown }>();

  function readJsonFileCached(filePath: string): unknown {
    const stat = lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Completion review record is not a regular file");
    const sig = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const cached = jsonFileCache.get(filePath);
    if (cached && cached.sig === sig) return cached.value;
    const value = JSON.parse(readFileSync(filePath, "utf8"));
    if (jsonFileCache.size >= 4096) jsonFileCache.clear();
    jsonFileCache.set(filePath, { sig, value });
    return value;
  }

  function tryValidateInitializedReadOnly(): boolean {
    let hasMarker = false;
    let hasRoot = false;
    try {
      const mStat = lstatSync(activeMarker);
      if (!mStat.isFile() || mStat.isSymbolicLink()) throw new Error("Pi completion review store marker is invalid");
      hasMarker = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      const rStat = lstatSync(root);
      if (!rStat.isDirectory() || rStat.isSymbolicLink()) throw new Error("Pi completion review store marker is invalid");
      hasRoot = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (!hasMarker && !hasRoot) return false;
    if (!hasMarker || !hasRoot) throw new Error("Pi completion review store initialization is incomplete");
    const marker = readJsonFileCached(activeMarker) as { version?: unknown; historyBackfill?: unknown } | null;
    if (!marker || marker.version !== 1 || marker.historyBackfill !== false) {
      throw new Error("Pi completion review store marker is invalid");
    }
    return true;
  }

  function ensureInitialized(): void {
    if (tryValidateInitializedReadOnly()) return;
    ensureDirectory(stateDir);
    mutex.withAgentStateLockSync(stateDir, () => {
      let hasMarker = false;
      let hasRoot = false;
      try { lstatSync(activeMarker); hasMarker = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      try { lstatSync(root); hasRoot = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      if (!hasMarker && !hasRoot) {
        ensureDirectory(root);
        writeJsonAtomic(activeMarker, { version: 1, initializedAt: Date.now(), historyBackfill: false });
        return;
      }
      if (!hasMarker || !hasRoot) throw new Error("Pi completion review store initialization is incomplete");
      const marker = readJsonFile(activeMarker) as { version?: unknown; historyBackfill?: unknown } | null;
      const stat = lstatSync(root);
      if (!marker || marker.version !== 1 || marker.historyBackfill !== false ||
          !stat.isDirectory() || stat.isSymbolicLink()) {
        throw new Error("Pi completion review store marker is invalid");
      }
    });
  }

  function writeUncertainRun(sessionId: string, runId: string, startedAt: number): void {
    try {
      const dir = sessionDir(sessionId);
      ensureDirectory(dir);
      const target = join(dir, "uncertain-" + runId + ".json");
      const temp = join(dir, ".uncertain-" + runId + "-" + randomUUID() + ".tmp");
      const fd = openSync(temp, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ version: 1, sessionId, runId, startedAt }), "utf8");
        fsyncSync(fd);
      } finally { closeSync(fd); }
      try {
        linkSync(temp, target);
        fsyncDirectory(dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      } finally {
        try { unlinkSync(temp); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    } catch {
      // The caller also retains this uncertainty in process memory.
    }
  }

  function recordStartedRun(sessionId: string, runId: string, startedAt: number): void {
    if (!validSessionId(sessionId) || !validRunId(runId) || !Number.isSafeInteger(startedAt)) {
      throw new Error("Invalid Pi run start identity");
    }
    try {
      ensureInitialized();
      const dir = sessionDir(sessionId);
      ensureDirectory(dir);
      const target = join(dir, "run-" + runId + ".json");
      const temp = join(dir, ".run-" + runId + "-" + randomUUID() + ".tmp");
      const row: RunReceipt = { version: 1, sessionId, runId, state: "running", startedAt };
      const fd = openSync(temp, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify(row), "utf8");
        fsyncSync(fd);
      } finally { closeSync(fd); }
      try {
        try {
          linkSync(temp, target);
          fsyncDirectory(dir);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const existing = readRun(target, sessionId, runId);
          if (existing.state !== "running") {
            clearLocallyUncertain(sessionId, runId);
            return;
          }
        }
      } finally {
        try { unlinkSync(temp); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      clearLocallyUncertain(sessionId, runId);
    } catch (error) {
      markLocallyUncertain(sessionId, runId);
      writeUncertainRun(sessionId, runId, startedAt);
      throw error;
    }
  }

  async function settleRun(
    sessionId: string,
    runId: string,
    startedAt: number,
    state: PiSettledRunState,
    stopReason?: string,
  ): Promise<void> {
    if (!validSessionId(sessionId) || !validRunId(runId) || !Number.isSafeInteger(startedAt)) {
      throw new Error("Invalid Pi run settlement identity");
    }
    try {
      ensureInitialized();
      const dir = sessionDir(sessionId);
      ensureDirectory(dir);
      await mutex.withAgentStateLock(dir, () => {
        const target = join(dir, "run-" + runId + ".json");
        let existing: RunReceipt | null = null;
        try { existing = readRun(target, sessionId, runId); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        if (existing && existing.state !== "running") {
          if (existing.state !== state) throw new Error("Pi run settlement conflicts with a durable terminal state");
          return;
        }
        const row: RunReceipt = {
          version: 1,
          sessionId,
          runId,
          state,
          startedAt: existing?.startedAt ?? startedAt,
          settledAt: Date.now(),
          ...(stopReason ? { stopReason } : {}),
        };
        writeJsonAtomic(target, row);
      }, { timeoutMs: 10_000, pollIntervalMs: 15 });
      clearLocallyUncertain(sessionId, runId);
    } catch (error) {
      markLocallyUncertain(sessionId, runId);
      writeUncertainRun(sessionId, runId, startedAt);
      throw error;
    }
  }

  function snapshot(knownRunning: { sessionId: string; runId: string }[] = []): PiCompletionReviewSnapshot {
    try {
      if (!Array.isArray(knownRunning) || knownRunning.some(row => !validSessionId(row?.sessionId) || !validRunId(row?.runId))) return unavailableSnapshot();
      const runningKeys = new Set(knownRunning.map(row => runKey(row.sessionId, row.runId)));
      if (runningKeys.size !== knownRunning.length) return unavailableSnapshot();
      ensureInitialized();
      const rootStat = lstatSync(root);
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("Completion review root is not a directory");
      const sessions: PiCompletionReviewSnapshot["sessions"] = [];
      const unknownSessionIds = new Set(locallyUncertainRunIdsBySession.keys());
      for (const name of readdirSync(root)) {
        if (!SESSION_DIRECTORY_PATTERN.test(name)) throw new Error("Unknown entry in Pi completion review root");
        const dir = join(root, name);
        const stat = lstatSync(dir);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Completion review session path is not a directory");
        const result = (() => {
          const maxAttempts = 3;
          for (let attempt = 1; ; attempt++) {
            try {
              const entries = readdirSync(dir);
              const files = entries.filter(file => RUN_FILE_PATTERN.test(file));
              const uncertainFiles = entries.filter(file => UNCERTAIN_FILE_PATTERN.test(file));
              if (!files.length && !uncertainFiles.length && !entries.includes(VIEWED_FILE)) {
                throw new Error("Pi completion session has no durable event");
              }
              let sessionId: string | null = null;
              const viewedRunIds = new Set<string>();
              const uncertainRunIds = new Set<string>();
              for (const file of files) {
                const match = RUN_FILE_PATTERN.exec(file)!;
                const row = readRun(join(dir, file), undefined, match[1], readJsonFileCached);
                if (sessionId && sessionId !== row.sessionId) throw new Error("Pi completion session hash collision");
                sessionId = row.sessionId;
              }
              if (!sessionId) {
                const marker = readJsonFileCached(join(dir, uncertainFiles[0])) as { sessionId?: unknown } | null;
                if (!marker || !validSessionId(marker.sessionId) || sessionDirectoryName(marker.sessionId) !== name) {
                  throw new Error("Invalid Pi uncertain session identity");
                }
                sessionId = marker.sessionId;
              }
              if (sessionDirectoryName(sessionId) !== name) throw new Error("Pi completion session identity does not match its path");
              const rows = readSessionRows(dir, sessionId, readJsonFileCached);
              for (const id of rows.viewedRunIds) viewedRunIds.add(id);
              for (const id of rows.uncertainRunIds) uncertainRunIds.add(id);
              const pending = rows.events.filter(row => row.state === "pending" && !viewedRunIds.has(row.runId));
              const unknown = rows.events.some(row => row.state === "unknown" ||
                (row.state === "running" && !runningKeys.has(runKey(sessionId!, row.runId)))) ||
                [...uncertainRunIds].some(id => {
                  const event = rows.events.find(row => row.runId === id);
                  return !event || event.state === "unknown" ||
                    (event.state === "running" && !runningKeys.has(runKey(sessionId!, id)));
                });
              return { sessionId, pending, unknown };
            } catch (err) {
              const code = (err as NodeJS.ErrnoException)?.code;
              const msg = err instanceof Error ? err.message : "";
              const transient = code === "ENOENT" || msg === "Uncommitted Pi completion review write";
              if (!transient || attempt >= maxAttempts) throw err;
            }
          }
        })();
        if (result.unknown) unknownSessionIds.add(result.sessionId);
        if (result.pending.length) {
          sessions.push({ sessionId: result.sessionId, pendingTurnIds: result.pending.map((row: RunReceipt) => row.runId) });
        }
      }
      sessions.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
      return { version: 1, available: true, sessions, ...(unknownSessionIds.size ? { unknownSessionIds: [...unknownSessionIds].sort() } : {}) };
    } catch {
      return unavailableSnapshot();
    }
  }

  async function markViewed(sessionId: string, runIds: string[]): Promise<{ available: true; marked: number }> {
    if (!validSessionId(sessionId) || !Array.isArray(runIds) || runIds.length === 0 ||
        runIds.some(id => !validRunId(id)) || new Set(runIds).size !== runIds.length) {
      throw new PiCompletionReviewStoreError("INVALID_REQUEST", "Invalid Pi completion review request");
    }
    const dir = sessionDir(sessionId);
    try {
      const stat = lstatSync(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new PiCompletionReviewStoreError("UNAVAILABLE", "Pi completion review path is invalid");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new PiCompletionReviewStoreError("EVENT_NOT_FOUND", "Pi completion event not found");
      }
      throw error;
    }
    try {
      return await mutex.withAgentStateLock(dir, () => {
        const rows = readSessionRows(dir, sessionId);
        const events = new Map(rows.events.map(event => [event.runId, event]));
        if (runIds.some(runId => events.get(runId)?.state !== "pending")) {
          throw new PiCompletionReviewStoreError("EVENT_NOT_FOUND", "Pi completion event not found");
        }
        const next = new Set(rows.viewedRunIds);
        let marked = 0;
        for (const runId of runIds) {
          if (!next.has(runId)) {
            next.add(runId);
            marked++;
          }
        }
        if (marked) writeJsonAtomic(join(dir, VIEWED_FILE), { version: 1, sessionId, runIds: [...next].sort() });
        return { available: true as const, marked };
      }, { timeoutMs: 10_000, pollIntervalMs: 15 });
    } catch (error) {
      if (error instanceof PiCompletionReviewStoreError) throw error;
      throw new PiCompletionReviewStoreError("UNAVAILABLE", "Pi completion review store is unavailable");
    }
  }

  return { recordStartedRun, settleRun, snapshot, markViewed };
}

let defaultStore: ReturnType<typeof createPiCompletionReviewStore> | undefined;
function getDefaultStore() {
  return defaultStore ??= createPiCompletionReviewStore(getAgentDir());
}

export function getPiCompletionReviewSnapshot(knownRunning: { sessionId: string; runId: string }[] = []): PiCompletionReviewSnapshot {
  try { return getDefaultStore().snapshot(knownRunning); }
  catch { return unavailableSnapshot(); }
}

export function recordPiRunStarted(sessionId: string, runId: string, startedAt: number): void {
  getDefaultStore().recordStartedRun(sessionId, runId, startedAt);
}

export async function recordPiRunSettled(
  sessionId: string,
  runId: string,
  startedAt: number,
  state: PiSettledRunState,
  stopReason?: string,
): Promise<void> {
  return getDefaultStore().settleRun(sessionId, runId, startedAt, state, stopReason);
}

export async function markPiCompletionsViewed(
  sessionId: string,
  runIds: string[],
): Promise<{ available: true; marked: number }> {
  return getDefaultStore().markViewed(sessionId, runIds);
}

