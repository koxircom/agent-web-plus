import { fetchSharedModelsConfig, invalidateSharedModelsConfigCache } from "./shared-models-config-fetch.ts";
import { isRestrictedMemberClient } from "./web-user-client.ts";
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Lazy-loaded IndexedDB archive store, snapshot reconciler, and pending-intent journal
 * extracted from enhancement module 02.
 */

export interface ArchiveEntry {
  id: string;
  name: string;
  cwd: string;
  archivedAt: number;
}

export interface ArchiveIdbRuntimeDeps {
  window?: any;
  document?: any;
  localStorage?: any;
  CustomEvent?: any;
  BroadcastChannel?: any;
  archivedSessionStorageKey?: string;
  archivedRevisionStorageKey?: string;
  knownSessionTitles?: Map<string, string>;
  getRecentlyRestoredArchivedIds?: () => Set<string>;
  markSessionAsRecentlyArchived?: (id: string) => void;
  unmarkSessionAsRecentlyArchived?: (id: string) => void;
  markSessionAsRecentlyRestored?: (id: string) => void;
  unmarkSessionAsRecentlyRestored?: (id: string) => void;
  getHasPendingArchivedPush?: () => boolean;
  setHasPendingArchivedPush?: (v: boolean) => void;
  requestSessionListRefresh?: (loading?: boolean, force?: boolean) => void;
  renderArchivedPanel?: (panel: any, nav: any) => void;
}

export function archiveRecordId(record: any): string | undefined {
  return typeof record === "string" ? record : record?.id;
}

export function archiveCanonical(value: any): any {
  if (Array.isArray(value)) return value.map(archiveCanonical);
  if (value && typeof value === "object") {
    const out: Record<string, any> = {};
    for (const key of Object.keys(value).sort()) out[key] = archiveCanonical(value[key]);
    return out;
  }
  return value;
}

export function archiveRecordEqual(left: any, right: any): boolean {
  return JSON.stringify(archiveCanonical(left ?? null)) === JSON.stringify(archiveCanonical(right ?? null));
}

export function mergeSingleArchivedEntry(base: ArchiveEntry | null, incoming: ArchiveEntry | null): ArchiveEntry | null {
  if (!base) return incoming;
  if (!incoming) return base;

  let bestName = base.name || "";
  const incName = incoming.name || "";
  const isBaseGeneric = !bestName || bestName === base.id || bestName === base.id.slice(0, 12);
  const isIncGeneric = !incName || incName === incoming.id || incName === incoming.id.slice(0, 12);

  if (isBaseGeneric && !isIncGeneric) {
    bestName = incName;
  } else if (!isBaseGeneric && !isIncGeneric) {
    if (incName.length > bestName.length) bestName = incName;
  }

  const bestCwd = base.cwd ? base.cwd : (incoming.cwd || "");

  let bestArchivedAt = base.archivedAt;
  const incArchivedAt = incoming.archivedAt;
  if (typeof incArchivedAt === "number" && !Number.isNaN(incArchivedAt) && incArchivedAt > 0) {
    if (typeof bestArchivedAt !== "number" || Number.isNaN(bestArchivedAt) || bestArchivedAt <= 0) {
      bestArchivedAt = incArchivedAt;
    } else {
      bestArchivedAt = Math.min(bestArchivedAt, incArchivedAt);
    }
  } else if (typeof bestArchivedAt !== "number" || Number.isNaN(bestArchivedAt) || bestArchivedAt <= 0) {
    bestArchivedAt = Date.now();
  }

  return {
    id: base.id,
    name: bestName || base.id.slice(0, 12),
    cwd: bestCwd,
    archivedAt: bestArchivedAt,
  };
}

export function createArchiveIdbRuntime(deps: ArchiveIdbRuntimeDeps = {}) {
  const win = deps.window ?? (typeof window !== "undefined" ? window : undefined);
  const doc = deps.document ?? (typeof document !== "undefined" ? document : undefined);
  const storage = deps.localStorage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  const CustomEventCtor = deps.CustomEvent ?? (typeof CustomEvent !== "undefined" ? CustomEvent : undefined);
  const BroadcastChannelCtor = "BroadcastChannel" in deps
    ? deps.BroadcastChannel
    : (win && typeof win.BroadcastChannel === "function" ? win.BroadcastChannel : undefined);
  const ARCHIVED_SESSION_STORAGE_KEY = deps.archivedSessionStorageKey || "pi-enh-session-archived";
  const ARCHIVED_REVISION_STORAGE_KEY = deps.archivedRevisionStorageKey || "pi-enh-session-archived-rev";
  const ARCHIVED_BASE_SNAPSHOT_STORAGE_KEY = "pi-enh-session-archived-base-v1";
  const ARCHIVED_PENDING_INTENTS_STORAGE_KEY = "pi-enh-session-archived-intents-v1";
  const ARCHIVE_STATE_DB_NAME = "pi-enh-archive-state-v1";
  const ARCHIVE_STATE_DB_VERSION = 1;
  const ARCHIVE_STATE_STORE = "state";
  const ARCHIVE_STATE_KEY = "archive";
  const ARCHIVE_STATE_CHANNEL_NAME = "pi-enh-archive-state-v1";

  let archiveStateDbPromise: Promise<any> | null = null;
  let archiveStateChannel: any = null;
  let archiveStateCache: any = null;

  function normalizeArchivedEntry(item: any): ArchiveEntry | null {
    if (!item) return null;
    if (typeof item === "string") {
      const id = item.trim();
      if (!id) return null;
      const cached = deps.knownSessionTitles?.get(id);
      return { id, name: cached || id, cwd: "", archivedAt: Date.now() };
    }
    if (typeof item === "object" && item.id) {
      const id = String(item.id).trim();
      if (!id) return null;
      const cached = deps.knownSessionTitles?.get(id);
      const resolvedName = (item.name && item.name !== id) ? item.name : (cached || item.name || id);
      return {
        id,
        name: resolvedName,
        cwd: typeof item.cwd === "string" ? item.cwd : "",
        archivedAt: typeof item.archivedAt === "number" && !Number.isNaN(item.archivedAt) && item.archivedAt > 0 ? item.archivedAt : Date.now(),
      };
    }
    return null;
  }

  function emptyArchiveState() {
    return {
      key: ARCHIVE_STATE_KEY,
      schemaVersion: 1,
      generation: 0,
      sequence: 0,
      snapshot: { exists: false, entries: [] as ArchiveEntry[] },
      base: null as { entries: ArchiveEntry[]; revision: number } | null,
      revision: 0,
      operations: [] as any[],
      legacy: { blocked: false, source: null as any, changed: null as any },
    };
  }

  function readLegacyArchiveRaw(): Record<string, any> {
    const result: Record<string, any> = {};
    let readFailed = false;
    for (const key of [ARCHIVED_SESSION_STORAGE_KEY, ARCHIVED_BASE_SNAPSHOT_STORAGE_KEY, ARCHIVED_REVISION_STORAGE_KEY, ARCHIVED_PENDING_INTENTS_STORAGE_KEY]) {
      try { result[key] = storage ? storage.getItem(key) : null; }
      catch { result[key] = null; readFailed = true; }
    }
    result.__readFailed = readFailed;
    return result;
  }

  function migrateLegacyArchiveState() {
    const rawBefore = readLegacyArchiveRaw();
    const state = emptyArchiveState();
    state.legacy.source = { ...rawBefore };
    let blocked = Boolean(rawBefore.__readFailed);

    if (rawBefore[ARCHIVED_SESSION_STORAGE_KEY] !== null) {
      try {
        const parsed = JSON.parse(rawBefore[ARCHIVED_SESSION_STORAGE_KEY]);
        if (!Array.isArray(parsed)) throw new Error("invalid snapshot");
        const entries = parsed.map(normalizeArchivedEntry) as ArchiveEntry[];
        if (entries.some((entry) => !entry) || new Set(entries.map((entry) => entry.id)).size !== entries.length) {
          throw new Error("invalid snapshot entries");
        }
        state.snapshot = { exists: true, entries };
      } catch {
        blocked = true;
        state.snapshot = { exists: true, entries: [] };
      }
    }

    if (rawBefore[ARCHIVED_BASE_SNAPSHOT_STORAGE_KEY] !== null) {
      try {
        const parsed = JSON.parse(rawBefore[ARCHIVED_BASE_SNAPSHOT_STORAGE_KEY]);
        if (!parsed || !Array.isArray(parsed.entries) || !Number.isSafeInteger(parsed.revision) || parsed.revision < 0) {
          throw new Error("invalid base");
        }
        const entries = parsed.entries.map(normalizeArchivedEntry) as ArchiveEntry[];
        if (entries.some((entry) => !entry) || new Set(entries.map((entry) => entry.id)).size !== entries.length) {
          throw new Error("invalid base entries");
        }
        state.base = { entries, revision: parsed.revision };
      } catch {
        blocked = true;
      }
    }

    const localRevision = Number(rawBefore[ARCHIVED_REVISION_STORAGE_KEY]);
    if (Number.isSafeInteger(localRevision) && localRevision >= 0) state.revision = localRevision;

    const pendingRaw = rawBefore[ARCHIVED_PENDING_INTENTS_STORAGE_KEY];
    if (pendingRaw !== null) {
      try {
        const parsed = JSON.parse(pendingRaw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
          || !parsed.operations || typeof parsed.operations !== "object" || Array.isArray(parsed.operations)) {
          throw new Error("invalid pending intents");
        }
        state.sequence = Number.isSafeInteger(parsed.sequence) && parsed.sequence >= 0 ? parsed.sequence : 0;
        for (const [sessionId, value] of Object.entries<any>(parsed.operations)) {
          if (!sessionId || !value || typeof value !== "object" || !["archive", "restore"].includes(value.action)) {
            throw new Error("invalid pending operation");
          }
          const entry = value.entry ? normalizeArchivedEntry({ ...value.entry, id: sessionId }) : null;
          if (value.action === "archive" && !entry) throw new Error("invalid pending archive entry");
          const nextSequence = Math.max(state.sequence, Number.isSafeInteger(value.version) ? value.version : 0) + 1;
          state.sequence = nextSequence;
          state.operations.push({
            operationId: `archive-intent-${nextSequence}`,
            id: sessionId,
            sessionId,
            action: value.action,
            entry,
            version: nextSequence,
            outcome: "unknown",
            updatedAt: Number(value.updatedAt) || Date.now(),
            legacy: true,
          });
        }
      } catch {
        blocked = true;
      }
    }

    state.legacy.blocked = blocked;
    const rawAfter = readLegacyArchiveRaw();
    if (JSON.stringify(rawAfter) !== JSON.stringify(rawBefore)) {
      state.legacy.blocked = true;
      state.legacy.changed = { ...rawAfter };
    }
    return state;
  }

  function normalizeArchiveState(value: any) {
    if (!value || typeof value !== "object" || value.key !== ARCHIVE_STATE_KEY
      || value.schemaVersion !== 1 || !Number.isSafeInteger(value.generation) || value.generation < 0
      || !Number.isSafeInteger(value.sequence) || value.sequence < 0
      || !value.snapshot || typeof value.snapshot !== "object" || typeof value.snapshot.exists !== "boolean"
      || !Array.isArray(value.snapshot.entries) || !Array.isArray(value.operations)
      || !value.legacy || typeof value.legacy !== "object") return null;
    const snapshotEntries = value.snapshot.entries.map(normalizeArchivedEntry) as ArchiveEntry[];
    if (snapshotEntries.some((entry) => !entry) || new Set(snapshotEntries.map((entry) => entry.id)).size !== snapshotEntries.length) return null;
    let base: { entries: ArchiveEntry[]; revision: number } | null = null;
    if (value.base !== null) {
      if (!value.base || typeof value.base !== "object" || !Array.isArray(value.base.entries)
        || !Number.isSafeInteger(value.base.revision) || value.base.revision < 0) return null;
      const baseEntries = value.base.entries.map(normalizeArchivedEntry) as ArchiveEntry[];
      if (baseEntries.some((entry) => !entry) || new Set(baseEntries.map((entry) => entry.id)).size !== baseEntries.length) return null;
      base = { entries: baseEntries, revision: value.base.revision };
    }
    const operations: any[] = [];
    const operationIds = new Set<string>();
    const sessionIds = new Set<string>();
    for (const raw of value.operations) {
      if (!raw || typeof raw !== "object" || typeof raw.operationId !== "string" || !raw.operationId
        || typeof raw.sessionId !== "string" || !raw.sessionId || !["archive", "restore"].includes(raw.action)
        || !Number.isSafeInteger(raw.version) || raw.version <= 0 || raw.version > value.sequence
        || raw.operationId !== `archive-intent-${raw.version}`
        || !["not-submitted", "unknown", "observed-match", "verified"].includes(raw.outcome)
        || operationIds.has(raw.operationId) || sessionIds.has(raw.sessionId)) return null;
      const entry = raw.entry ? normalizeArchivedEntry({ ...raw.entry, id: raw.sessionId }) : null;
      if (raw.action === "archive" && !entry) return null;
      operationIds.add(raw.operationId);
      sessionIds.add(raw.sessionId);
      operations.push({ ...raw, id: raw.sessionId, entry, updatedAt: Number(raw.updatedAt) || 0 });
    }
    return {
      key: ARCHIVE_STATE_KEY,
      schemaVersion: 1,
      generation: value.generation,
      sequence: value.sequence,
      snapshot: { exists: Boolean(value.snapshot.exists), entries: snapshotEntries },
      base,
      revision: Number.isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0,
      operations,
      legacy: {
        blocked: Boolean(value.legacy.blocked),
        source: value.legacy.source && typeof value.legacy.source === "object" ? value.legacy.source : null,
        changed: value.legacy.changed && typeof value.legacy.changed === "object" ? value.legacy.changed : null,
      },
    };
  }

  function openArchiveStateDatabase(): Promise<any> {
    if (archiveStateDbPromise) return archiveStateDbPromise;
    archiveStateDbPromise = new Promise((resolve, reject) => {
      if (!win || !win.indexedDB) {
        reject(new Error("当前环境无法使用 IndexedDB，归档操作已禁用"));
        return;
      }
      let settled = false;
      const request = win.indexedDB.open(ARCHIVE_STATE_DB_NAME, ARCHIVE_STATE_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(ARCHIVE_STATE_STORE)) {
          db.createObjectStore(ARCHIVE_STATE_STORE, { keyPath: "key" });
        }
      };
      request.onblocked = () => {
        if (!settled) {
          settled = true;
          reject(new Error("归档状态数据库正在升级，操作已禁用"));
        }
      };
      request.onsuccess = () => {
        if (settled) {
          request.result.close();
          return;
        }
        settled = true;
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      request.onerror = () => {
        if (!settled) {
          settled = true;
          reject(request.error || new Error("无法打开归档状态数据库"));
        }
      };
    });
    archiveStateDbPromise.catch((error: any) => {
      archiveStateCache = null;
      if (win) {
        win.__PI_ENH_ARCHIVE_STATE_STATUS__ = {
          ready: false, available: false, blocked: true, reason: error?.message || "无法读取归档状态",
        };
      }
    });
    return archiveStateDbPromise;
  }

  function publishArchiveState(state: any, broadcast = true): void {
    const previousGeneration = archiveStateCache?.generation;
    const previousStatus = win?.__PI_ENH_ARCHIVE_STATE_STATUS__;
    const changed = !archiveStateCache || JSON.stringify(archiveStateCache) !== JSON.stringify(state)
      || !previousStatus?.ready || !previousStatus?.available || previousStatus.blocked !== Boolean(state.legacy.blocked);
    archiveStateCache = state;
    if (win) {
      win.__PI_ENH_ARCHIVE_STATE_STATUS__ = {
        ready: true,
        available: true,
        blocked: state.legacy.blocked,
        reason: state.legacy.blocked ? "检测到未验证的旧归档数据或旧标签写入" : "",
        generation: state.generation,
        pendingCount: state.operations.length,
      };
    }
    if (broadcast) {
      try { archiveStateChannel?.postMessage({ type: "changed" }); } catch {}
    }
    if (changed && win) {
      try {
        if (typeof CustomEventCtor === "function") {
          win.dispatchEvent(new CustomEventCtor("pi-enh:archive-state-changed"));
        }
      } catch {}
    }
    if (previousGeneration !== state.generation) {
      try { win?.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
    }
  }

  function transactArchiveState(mutator: (draft: any, current: any) => any): Promise<any> {
    return openArchiveStateDatabase().then((db) => new Promise((resolve, reject) => {
      let transaction: any;
      try { transaction = db.transaction(ARCHIVE_STATE_STORE, "readwrite"); }
      catch (error) { reject(error); return; }
      const store = transaction.objectStore(ARCHIVE_STATE_STORE);
      const request = store.get(ARCHIVE_STATE_KEY);
      let result: any = { ok: false, error: "归档状态事务未完成" };
      let nextState: any = null;
      let writeState = false;
      let transactionError: any = null;
      transaction.oncomplete = () => {
        if (transactionError) {
          reject(transactionError);
          return;
        }
        if (nextState) publishArchiveState(nextState, writeState);
        resolve({ ...result, state: nextState });
      };
      transaction.onerror = () => {
        transactionError = transaction.error || new Error("归档状态写入失败");
      };
      transaction.onabort = () => {
        reject(transactionError || transaction.error || new Error("归档状态事务已中止"));
      };
      request.onerror = () => {
        transactionError = request.error || new Error("无法读取归档状态");
        try { transaction.abort(); } catch {}
      };
      request.onsuccess = () => {
        const wasMissing = request.result === undefined;
        const current = wasMissing ? migrateLegacyArchiveState() : normalizeArchiveState(request.result);
        if (!current) {
          transactionError = new Error("归档状态格式无效，原始数据已保留且操作已禁用");
          try { transaction.abort(); } catch {}
          return;
        }
        const draft = JSON.parse(JSON.stringify(current));
        if (!current.legacy.blocked) {
          const observedLegacy = readLegacyArchiveRaw();
          if (!current.legacy.source || JSON.stringify(observedLegacy) !== JSON.stringify(current.legacy.source)) {
            draft.legacy.blocked = true;
            draft.legacy.changed = { ...(draft.legacy.changed || {}), ...observedLegacy };
            draft.generation = current.generation + 1;
            nextState = draft;
            writeState = true;
            result = { ok: true, changed: true, value: null };
            try { store.put(draft); }
            catch (error) {
              transactionError = error;
              try { transaction.abort(); } catch {}
            }
            return;
          }
        }
        let decision: any;
        try { decision = mutator(draft, current) || { ok: true, changed: false, value: null }; }
        catch (error) {
          transactionError = error;
          try { transaction.abort(); } catch {}
          return;
        }
        if (decision.error) {
          result = { ok: false, error: decision.error };
          writeState = wasMissing || Boolean(decision.changed);
          if (decision.changed) {
            draft.generation = current.generation + 1;
            nextState = draft;
            try { store.put(draft); }
            catch (error) {
              transactionError = error;
              try { transaction.abort(); } catch {}
            }
          } else if (wasMissing) {
            nextState = current;
            try { store.put(current); }
            catch (error) {
              transactionError = error;
              try { transaction.abort(); } catch {}
            }
          } else {
            nextState = current;
          }
          return;
        }
        result = decision;
        writeState = wasMissing || Boolean(decision.changed);
        if (writeState) {
          draft.generation = current.generation + 1;
          nextState = draft;
          try { store.put(draft); }
          catch (error) {
            transactionError = error;
            try { transaction.abort(); } catch {}
          }
        } else {
          nextState = current;
        }
      };
    }));
  }

  async function mutateArchiveState(mutator: (draft: any, current: any) => any): Promise<any> {
    try {
      return await transactArchiveState((draft, current) => mutator(draft, current));
    } catch (error: any) {
      if (win) {
        win.__PI_ENH_ARCHIVE_STATE_STATUS__ = {
          ready: false, available: false, blocked: true, reason: error?.message || "归档状态无法写入",
        };
      }
      return { ok: false, error: error?.message || "归档状态无法写入" };
    }
  }

  async function readArchiveStateFresh(): Promise<any> {
    try {
      let result = await transactArchiveState(() => ({ ok: true, changed: false, value: null }));
      if (!result.ok || !result.state) return { invalid: true, error: result.error || "归档状态无法读取" };
      let state = result.state;
      if (!state.legacy.blocked && state.legacy.source
        && JSON.stringify(readLegacyArchiveRaw()) !== JSON.stringify(state.legacy.source)) {
        const changedRaw = readLegacyArchiveRaw();
        await mutateArchiveState((draft) => {
          draft.legacy.blocked = true;
          draft.legacy.changed = { ...(draft.legacy.changed || {}), ...changedRaw };
          return { ok: true, changed: true, value: true };
        });
        result = await transactArchiveState(() => ({ ok: true, changed: false, value: null }));
        if (!result.ok || !result.state) return { invalid: true, error: result.error || "归档状态无法读取" };
        state = result.state;
      }
      return { invalid: false, ...state };
    } catch (error: any) {
      if (win) {
        win.__PI_ENH_ARCHIVE_STATE_STATUS__ = {
          ready: false, available: false, blocked: true, reason: error?.message || "归档状态无法读取",
        };
      }
      return { invalid: true, error: error?.message || "归档状态无法读取" };
    }
  }

  async function refreshArchiveStateCache(): Promise<boolean> {
    const state = await readArchiveStateFresh();
    if (state.invalid) {
      archiveStateCache = null;
      return false;
    }
    return true;
  }

  function readRawStoredArchivedState() {
    if (!archiveStateCache) return { exists: false, invalid: true, entries: [] as ArchiveEntry[] };
    return {
      exists: Boolean(archiveStateCache.snapshot.exists),
      invalid: false,
      entries: archiveStateCache.snapshot.entries.slice() as ArchiveEntry[],
      generation: archiveStateCache.generation,
    };
  }

  async function writeStoredArchivedEntries(entries: any[], expectedGeneration: number): Promise<boolean> {
    if (!Array.isArray(entries) || !Number.isSafeInteger(expectedGeneration)) return false;
    const normalized = entries.map(normalizeArchivedEntry) as ArchiveEntry[];
    if (normalized.some((entry) => !entry) || new Set(normalized.map((entry) => entry.id)).size !== normalized.length) return false;
    const result = await mutateArchiveState((state) => {
      if (state.legacy.blocked || state.operations.length || state.generation !== expectedGeneration) {
        return { ok: false, changed: false };
      }
      state.snapshot = { exists: true, entries: normalized };
      return { ok: true, changed: true, value: true };
    });
    return Boolean(result?.ok && result.value);
  }

  function getPendingArchiveIntents(): any[] {
    return archiveStateCache
      ? archiveStateCache.operations.slice().sort((a: any, b: any) => a.version - b.version)
      : [];
  }

  async function beginPendingArchiveIntents(specs: any[], expectedGeneration: number) {
    const result = await mutateArchiveState((state) => {
      if (state.legacy.blocked) return { ok: false, error: "旧归档数据发生变化，需人工核对；未发送操作" };
      if (!Number.isSafeInteger(expectedGeneration) || state.generation !== expectedGeneration) {
        return { ok: false, error: "归档状态已更新，请重新确认操作" };
      }
      if (state.operations.length) return { ok: false, error: "已有待确认归档操作；请先只读核对，未发送新操作" };
      const versions = new Map<string, string>();
      for (const spec of specs) {
        const entry = normalizeArchivedEntry(spec.entry);
        if (spec.action === "archive" && !entry) return { ok: false, error: "无法保留本地归档意图" };
        const version = ++state.sequence;
        const operationId = `archive-intent-${version}`;
        state.operations.push({
          operationId,
          id: spec.id,
          sessionId: spec.id,
          action: spec.action,
          entry,
          version,
          outcome: "not-submitted",
          updatedAt: Date.now(),
        });
        versions.set(spec.id, operationId);
      }
      return { ok: true, changed: true, value: versions };
    });
    if (!result?.ok) throw new Error(result?.error || "无法原子保存归档意图；未发送操作");
    return { versions: result.value, state: result.state };
  }

  async function setPendingArchiveOutcome(versions: Map<string, string>, outcome: string): Promise<boolean> {
    const allowed = ["not-submitted", "unknown", "observed-match", "verified"];
    if (!allowed.includes(outcome)) return false;
    const result = await mutateArchiveState((state) => {
      if (state.legacy.blocked) return { ok: false, error: "旧归档数据发生变化，需人工核对" };
      const operations = new Map<string, any>(state.operations.map((operation: any) => [operation.sessionId, operation]));
      for (const [sessionId, operationId] of versions) {
        if (operations.get(sessionId)?.operationId !== operationId) return { ok: false, error: "归档操作身份不匹配" };
      }
      for (const [sessionId] of versions) {
        const operation = operations.get(sessionId);
        operation.outcome = outcome;
        operation.updatedAt = Date.now();
      }
      return { ok: true, changed: versions.size > 0, value: true };
    });
    return Boolean(result?.ok && result.value);
  }

  async function clearPendingArchiveIntents(versions: Map<string, string>): Promise<boolean> {
    const result = await mutateArchiveState((state) => {
      if (state.legacy.blocked) return { ok: false, error: "旧归档数据发生变化，需人工核对" };
      const operations = new Map<string, any>(state.operations.map((operation: any) => [operation.sessionId, operation]));
      for (const [sessionId, operationId] of versions) {
        const operation = operations.get(sessionId);
        if (operation?.operationId !== operationId || operation.outcome !== "verified") {
          return { ok: false, error: "服务端操作未确认，保留本地意图" };
        }
      }
      state.operations = state.operations.filter((operation: any) => ![...versions.values()].includes(operation.operationId));
      return { ok: true, changed: versions.size > 0, value: true };
    });
    return Boolean(result?.ok && result.value);
  }

  function hasPendingArchiveIntent(sessionId: string, action?: string): boolean {
    const operation = archiveStateCache?.operations.find((item: any) => item.sessionId === sessionId);
    return Boolean(operation && (!action || operation.action === action));
  }

  function applyPendingArchiveIntents(entries: ArchiveEntry[]): ArchiveEntry[] {
    return entries.slice();
  }

  function readStoredArchivedEntries(): ArchiveEntry[] {
    const raw = readRawStoredArchivedState();
    if (raw.invalid) return [];
    const restoredIds = deps.getRecentlyRestoredArchivedIds ? deps.getRecentlyRestoredArchivedIds() : new Set<string>();
    const pendingRestores = new Set<string>((archiveStateCache?.operations || [])
      .filter((operation: any) => operation.action === "restore")
      .map((operation: any) => operation.sessionId));
    const baseEntries = raw.entries.filter((entry) => !restoredIds.has(entry.id) || pendingRestores.has(entry.id));
    return applyPendingArchiveIntents(baseEntries);
  }

  async function commitArchiveSnapshotAndBase(
    expectedGeneration: number,
    entries: any[],
    baseEntries: any[],
    revision: number,
    clearOperations: Map<string, string> | null = null,
  ) {
    const normalizedEntries = entries.map(normalizeArchivedEntry) as ArchiveEntry[];
    const normalizedBase = baseEntries.map(normalizeArchivedEntry) as ArchiveEntry[];
    if (normalizedEntries.some((entry) => !entry) || normalizedBase.some((entry) => !entry)
      || new Set(normalizedEntries.map((entry) => entry.id)).size !== normalizedEntries.length
      || new Set(normalizedBase.map((entry) => entry.id)).size !== normalizedBase.length
      || !Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(expectedGeneration)) {
      return { ok: false, error: "归档状态格式无效，保留原意图" };
    }
    const result = await mutateArchiveState((state) => {
      if (state.legacy.blocked) return { ok: false, error: "旧归档数据发生变化，保留本地和服务端状态" };
      if (state.generation !== expectedGeneration) return { ok: false, error: "本地归档状态已更新，保留两侧状态" };
      if (clearOperations) {
        const current = new Map<string, any>(state.operations.map((operation: any) => [operation.sessionId, operation]));
        for (const [sessionId, operationId] of clearOperations) {
          const operation = current.get(sessionId);
          if (operation?.operationId !== operationId
            || !["not-submitted", "unknown"].includes(operation.outcome)) {
            return { ok: false, error: "归档意图身份或状态发生变化，保留本地和服务端状态" };
          }
        }
        if (state.operations.length !== clearOperations.size) {
          return { ok: false, error: "存在其他待确认意图，保留本地和服务端状态" };
        }
        state.operations = [];
      } else if (state.operations.length) {
        return { ok: false, error: "存在待确认操作，未覆盖本地归档状态" };
      }
      state.snapshot = { exists: true, entries: normalizedEntries };
      state.base = { entries: normalizedBase, revision };
      state.revision = revision;
      return { ok: true, changed: true, value: true };
    });
    return { ok: Boolean(result?.ok && result.value), error: result?.error, state: result?.state };
  }

  function getArchiveIntentStoreStatus() {
    const status = win?.__PI_ENH_ARCHIVE_STATE_STATUS__ || {};
    return {
      ...status,
      ready: Boolean(archiveStateCache),
      available: Boolean(archiveStateCache),
      blocked: !archiveStateCache || Boolean(archiveStateCache.legacy.blocked),
      pendingCount: archiveStateCache?.operations.length || 0,
      operations: archiveStateCache?.operations.slice() || [],
      generation: archiveStateCache?.generation ?? null,
    };
  }

  function archiveEntryMap(entries: any[]): Map<string, ArchiveEntry> | null {
    const map = new Map<string, ArchiveEntry>();
    for (const raw of entries) {
      const entry = normalizeArchivedEntry(raw);
      if (!entry || map.has(entry.id)) return null;
      map.set(entry.id, entry);
    }
    return map;
  }

  function reconcileArchiveSnapshots(baseEntries: any[] | null, localEntries: any[], remoteEntries: any[]) {
    const local = archiveEntryMap(localEntries);
    const remote = archiveEntryMap(remoteEntries);
    if (!local || !remote) return { status: "unverified", local: localEntries, remote: remoteEntries };
    if (baseEntries === null) {
      const same = local.size === remote.size && [...local].every(([id, entry]) => archiveRecordEqual(entry, remote.get(id) || null));
      return same
        ? { status: "clean", entries: [...remote.values()], pending: [] }
        : { status: "unverified", local: localEntries, remote: remoteEntries };
    }
    const base = archiveEntryMap(baseEntries);
    if (!base) return { status: "unverified", local: localEntries, remote: remoteEntries };
    const ids = new Set([...base.keys(), ...local.keys(), ...remote.keys()]);
    const conflicts: string[] = [];
    const pending: Array<{ id: string; expected: ArchiveEntry | null; desired: ArchiveEntry | null }> = [];
    for (const id of ids) {
      const original = base.get(id) || null;
      const desired = local.get(id) || null;
      const latest = remote.get(id) || null;
      if (archiveRecordEqual(original, desired) || archiveRecordEqual(desired, latest)) continue;
      if (!archiveRecordEqual(original, latest)) {
        conflicts.push(id);
        continue;
      }
      pending.push({ id, expected: latest, desired });
    }
    if (conflicts.length) return { status: "conflict", conflicts, local: localEntries, remote: remoteEntries };
    const merged = new Map(remote);
    for (const operation of pending) {
      if (operation.desired === null) merged.delete(operation.id);
      else merged.set(operation.id, operation.desired);
    }
    return { status: pending.length ? "pending" : "clean", entries: [...merged.values()], pending };
  }

  function isValidArchiveRecord(record: any): boolean {
    if (typeof record === "string") return Boolean(record) && record.length <= 512 && record.trim() === record;
    return Boolean(record && typeof record === "object" && !Array.isArray(record)
      && typeof record.id === "string" && Boolean(record.id) && record.id.length <= 512 && record.id.trim() === record.id);
  }

  async function readArchiveServerSnapshot(options: { bypassCache?: boolean } = {}) {
    const activeFetch = win && typeof win.fetch === "function"
      ? win.fetch.bind(win)
      : (typeof fetch === "function" ? fetch : null);
    if (!activeFetch) throw new Error("当前环境无法读取服务端归档状态");
    const useMemberState = await isRestrictedMemberClient();
    const endpoint = useMemberState ? "/api/user-ui-state" : "/api/models-config";
    if (options.bypassCache) {
      invalidateSharedModelsConfigCache(endpoint);
    }
    let response: any;
    let config: any;
    try {
      const result = await fetchSharedModelsConfig(
        endpoint,
        { cache: "no-store" },
        activeFetch,
        options.bypassCache ? 0 : undefined,
      );
      response = result.resp;
      config = result.json;
    } catch {
      throw new Error("无法读取服务端归档状态");
    }
    if (!response?.ok) throw new Error(`服务端归档状态读取失败（HTTP ${response?.status || "未知"}）`);
    if (config === null || config === undefined) {
      throw new Error("服务端归档状态格式无效");
    }
    const validGlobal = config.providers && typeof config.providers === "object" && !Array.isArray(config.providers);
    if (!config || typeof config !== "object" || Array.isArray(config)
      || (!useMemberState && !validGlobal)
      || (config.archivedSessions !== undefined && !Array.isArray(config.archivedSessions))) {
      throw new Error("服务端归档状态格式无效");
    }
    const rawEntries = config.archivedSessions || [];
    const ids = rawEntries.map(archiveRecordId);
    if (!rawEntries.every(isValidArchiveRecord) || new Set(ids).size !== ids.length) {
      throw new Error("服务端归档状态格式无效");
    }
    const revision = config.archivedRevision === undefined ? 0 : config.archivedRevision;
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("服务端归档版本无效");
    return { rawEntries, entries: rawEntries.map(normalizeArchivedEntry).filter(Boolean), revision };
  }

  async function postArchiveOperations(operations: any[]): Promise<void> {
    if (!operations.length) return;
    const activeFetch = win && typeof win.fetch === "function"
      ? win.fetch.bind(win)
      : (typeof fetch === "function" ? fetch : null);
    if (!activeFetch) throw new Error("当前环境无法提交归档操作");
    let response: any;
    try {
      response = await activeFetch("/api/archive-operations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operations }),
      });
    } catch {
      throw new Error("归档操作结果待确认");
    } finally {
      invalidateSharedModelsConfigCache();
    }
    if (!response?.ok) {
      const error: any = new Error(response?.status === 503 ? "归档服务响应待核对" : "归档操作结果待确认");
      error.archiveOutcome = "unknown";
      throw error;
    }
    let receipt: any;
    try {
      receipt = await response.json();
    } catch {
      throw new Error("归档操作结果待确认");
    }
    if (!receipt || receipt.ok !== true) throw new Error("归档操作结果待确认");
  }

  function setArchiveSyncStatus(status: string, details: Record<string, any> = {}) {
    if (win) {
      win.__PI_ENH_ARCHIVE_SYNC_STATUS__ = { status, ...details, at: Date.now() };
    }
  }

  function refreshArchiveIntentView() {
    if (win) win.__PI_ENH_ARCHIVED_MANIFEST__ = readStoredArchivedEntries();
    try {
      deps.requestSessionListRefresh?.(false, true);
      win?.__PI_ENH_RERENDER_SESSIONS__?.();
      const panel = doc?.querySelector?.(".pi-enh-archived-panel");
      const nav = doc?.querySelector?.(".settings-section-tabs");
      if (panel && panel.style.display !== "none" && typeof deps.renderArchivedPanel === "function") {
        deps.renderArchivedPanel(panel, nav);
      }
    } catch {}
  }

  function archiveOperationStateMatches(action: string, id: string, entries: any[]): boolean {
    const exists = entries.some((entry) => archiveRecordId(entry) === id);
    return action === "archive" ? exists : !exists;
  }

  function buildArchiveOperations(specs: any[], snapshot: { rawEntries: any[] }) {
    const records = new Map(snapshot.rawEntries.map((entry) => [archiveRecordId(entry), entry]));
    const operations: any[] = [];
    for (const spec of specs) {
      const expected = records.get(spec.id) ?? null;
      if (spec.action === "archive") {
        if (expected !== null) continue;
        operations.push({ id: spec.id, expected: null, desired: spec.entry });
      } else if (expected !== null) {
        operations.push({ id: spec.id, expected, desired: null });
      }
    }
    return operations;
  }

  async function retryPendingArchiveIntents(): Promise<any> {
    const state = await readArchiveStateFresh();
    if (state.invalid || state.legacy.blocked) {
      return { ok: false, count: 0, error: state.error || "归档状态无法核实，未发送操作" };
    }
    const operations = state.operations.slice();
    if (!operations.length) {
      return { ok: false, count: 0, checked: false, error: "当前没有待确认操作" };
    }
    try {
      const current = await readArchiveServerSnapshot({ bypassCache: true });
      let matchedCount = 0;
      const matched = new Map<string, string>();
      for (const operation of operations) {
        if (archiveOperationStateMatches(operation.action, operation.sessionId, current.rawEntries)) {
          matchedCount += 1;
          matched.set(operation.sessionId, operation.operationId);
        }
      }
      if (matched.size) await setPendingArchiveOutcome(matched, "observed-match");
      if (win) win.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__ = current.entries;
      setArchiveSyncStatus(matchedCount === operations.length ? "pending-verified" : "conflict", {
        checkedAtRevision: current.revision,
        ids: operations.map((operation: any) => operation.sessionId),
        matchedIds: [...matched.keys()],
        readOnly: true,
      });
      return {
        ok: false,
        count: operations.length,
        pending: true,
        checked: true,
        matchedCount,
        revision: current.revision,
        error: matchedCount === operations.length
          ? "服务端当前状态与待确认意图一致，但无法据此归因原操作；意图保留且未重发"
          : "服务端状态与本地意图冲突；双方状态均保留，未发送操作",
      };
    } catch {
      return {
        ok: false,
        count: operations.length,
        pending: true,
        checked: false,
        error: "无法读取服务端状态；原本地意图已保留，未发送操作",
      };
    }
  }

  async function reissueNotSubmittedArchiveIntents(): Promise<any> {
    const result = await retryPendingArchiveIntents();
    return {
      ...result,
      ok: false,
      pending: true,
      error: "已执行只读核对；旧待确认意图仍保留。当前状态存储无法安全区分原意图与新提交，本入口不会重新发送",
    };
  }

  async function performArchiveIntentMutation(inputSpecs: any[]): Promise<any> {
    if (!Array.isArray(inputSpecs) || inputSpecs.length === 0 || inputSpecs.length > 500) {
      return { ok: false, count: 0, error: "请选择有效的会话" };
    }
    const seen = new Set<string>();
    const state = await readArchiveStateFresh();
    if (state.invalid || state.legacy.blocked) {
      return { ok: false, count: 0, pending: true, error: state.error || "归档状态无法核实，操作已禁用" };
    }
    if (state.operations.length) {
      const checked = await retryPendingArchiveIntents();
      return {
        ...checked,
        ok: false,
        pending: true,
        error: checked.error || "已有待确认操作；仅执行只读核对，未发送新操作",
      };
    }

    const specs: any[] = [];
    for (const raw of inputSpecs) {
      if (!raw || typeof raw.id !== "string" || !raw.id || raw.id.length > 512 || raw.id.trim() !== raw.id
        || !["archive", "restore"].includes(raw.action) || seen.has(raw.id)) {
        return { ok: false, count: 0, error: "请选择有效的会话" };
      }
      seen.add(raw.id);
      const local = state.snapshot.entries.find((entry: any) => entry.id === raw.id);
      const entry = normalizeArchivedEntry(raw.entry || local);
      if (raw.action === "archive" && !entry) return { ok: false, count: 0, error: "无法保留本地归档意图" };
      specs.push({ id: raw.id, action: raw.action, entry });
    }

    let versions: Map<string, string>;
    try {
      const begun = await beginPendingArchiveIntents(specs, state.generation);
      versions = begun.versions;
    } catch (error: any) {
      return { ok: false, count: specs.length, pending: false, error: error?.message || "无法原子保存归档意图；未发送操作" };
    }

    refreshArchiveIntentView();
    setArchiveSyncStatus("pending", { ids: specs.map((spec) => spec.id) });

    let submissionStarted = false;
    try {
      const before = await readArchiveServerSnapshot();
      const afterBegin = await readArchiveStateFresh();
      if (afterBegin.invalid || afterBegin.legacy.blocked
        || specs.some((spec) => afterBegin.operations.find((item: any) => item.sessionId === spec.id)?.operationId !== versions.get(spec.id))) {
        throw new Error("归档意图身份或持久状态发生变化");
      }

      const operations = buildArchiveOperations(specs, before);
      if (operations.length) {
        if (!await setPendingArchiveOutcome(versions, "unknown")) {
          throw new Error("无法原子保存待确认状态，未发送操作");
        }
        submissionStarted = true;
        await postArchiveOperations(operations);
      }

      const after = operations.length ? await readArchiveServerSnapshot({ bypassCache: true }) : before;
      if (!specs.every((spec) => archiveOperationStateMatches(spec.action, spec.id, after.rawEntries))) {
        throw new Error("服务端尚未确认归档状态");
      }

      const stateBeforeCommit = await readArchiveStateFresh();
      if (stateBeforeCommit.invalid || stateBeforeCommit.legacy.blocked) {
        throw new Error("归档状态无法核实；本地意图保留");
      }
      const nextEntries = stateBeforeCommit.snapshot.entries.slice();
      for (const spec of specs) {
        if (spec.action === "restore") {
          const index = nextEntries.findIndex((entry: any) => entry.id === spec.id);
          if (index >= 0) nextEntries.splice(index, 1);
        } else {
          const confirmed = after.entries.find((entry: any) => entry.id === spec.id) || spec.entry;
          const index = nextEntries.findIndex((entry: any) => entry.id === spec.id);
          if (index >= 0) nextEntries[index] = mergeSingleArchivedEntry(nextEntries[index], confirmed);
          else nextEntries.unshift(confirmed);
        }
      }
      const committed = await commitArchiveSnapshotAndBase(
        stateBeforeCommit.generation,
        nextEntries,
        after.entries,
        after.revision,
        versions,
      );
      if (!committed.ok) throw new Error(committed.error || "服务端已确认，但本地事务未提交；意图仍保留");

      for (const spec of specs) {
        if (spec.action === "archive") {
          deps.unmarkSessionAsRecentlyRestored?.(spec.id);
          deps.markSessionAsRecentlyArchived?.(spec.id);
        } else {
          deps.markSessionAsRecentlyRestored?.(spec.id);
          deps.unmarkSessionAsRecentlyArchived?.(spec.id);
        }
      }
      deps.setHasPendingArchivedPush?.(false);
      if (win) {
        win.__PI_ENH_ARCHIVED_MANIFEST__ = readStoredArchivedEntries();
        delete win.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__;
      }
      setArchiveSyncStatus("clean", { revision: after.revision });
      refreshArchiveIntentView();
      return { ok: true, count: specs.length, revision: after.revision };
    } catch (error: any) {
      const outcome = !submissionStarted || error?.archiveOutcome === "not-submitted" ? "not-submitted" : "unknown";
      await setPendingArchiveOutcome(versions, outcome);
      const message = error?.message || "归档操作结果待确认";
      setArchiveSyncStatus(message.includes("冲突") ? "conflict" : "unverified", { ids: specs.map((spec) => spec.id), outcome });
      refreshArchiveIntentView();
      return {
        ok: false,
        count: specs.length,
        pending: true,
        error: `${message}；本地意图已保留，不会自动重放`,
      };
    }
  }

  async function archiveSessions(sessionEntries: any[]) {
    if (!Array.isArray(sessionEntries) || sessionEntries.length === 0 || sessionEntries.length > 500) {
      return { ok: false, count: 0, error: "请选择有效的会话" };
    }
    const seen = new Set<string>();
    const specs: any[] = [];
    for (const raw of sessionEntries) {
      if (!raw || typeof raw.id !== "string" || !raw.id || raw.id.length > 512
        || raw.id.trim() !== raw.id || seen.has(raw.id)) {
        return { ok: false, count: sessionEntries.length, error: "请选择有效的会话" };
      }
      const entry = normalizeArchivedEntry(raw);
      if (!entry || entry.id !== raw.id) {
        return { ok: false, count: sessionEntries.length, error: "所选会话信息无效，未发送归档操作" };
      }
      seen.add(raw.id);
      specs.push({ id: raw.id, action: "archive", entry });
    }
    return performArchiveIntentMutation(specs);
  }

  async function archiveFenceCapability(sessionId: string, archivedAt: number): Promise<boolean> {
    if (typeof sessionId !== "string" || !sessionId || typeof archivedAt !== "number" || !Number.isFinite(archivedAt) || archivedAt <= 0) return false;
    try {
      const url = `/api/archive-intent-fence?id=${encodeURIComponent(sessionId)}&archivedAt=${encodeURIComponent(String(archivedAt))}`;
      const response = await win.fetch(url, { cache: "no-store" });
      if (!response?.ok) return false;
      return (await response.json())?.available === true;
    } catch {
      return false;
    }
  }

  async function fencePendingArchiveIntent(sessionId: string, operationId: string) {
    const state = await readArchiveStateFresh();
    if (state.invalid || state.legacy.blocked) return { ok: false, error: "归档状态无法核实，意图已保留" };
    const operation = state.operations.find((item: any) => item.sessionId === sessionId && item.operationId === operationId);
    const archivedAt = operation?.entry?.archivedAt;
    if (!operation || operation.legacy || operation.action !== "archive" || operation.outcome !== "unknown"
      || typeof archivedAt !== "number" || !Number.isFinite(archivedAt) || archivedAt <= 0) {
      return { ok: false, error: "归档意图身份或状态已变化，原意图已保留" };
    }
    let receipt: any;
    try {
      const response = await win.fetch("/api/archive-intent-fence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: sessionId, archivedAt }),
      });
      if (!response?.ok) throw new Error("fence not confirmed");
      receipt = await response.json();
      if (receipt?.ok !== true || receipt.id !== sessionId || receipt.archivedAt !== archivedAt
        || !Number.isSafeInteger(receipt.revision) || receipt.revision < 0
        || (receipt.current !== null && (!isValidArchiveRecord(receipt.current) || archiveRecordId(receipt.current) !== sessionId))) {
        throw new Error("invalid fence receipt");
      }
    } catch {
      return { ok: false, error: "无法确认服务端栅栏；归档意图已保留" };
    }
    if (receipt.current !== null) {
      return { ok: false, error: "服务端当前已归档；栅栏已保存，本地意图和快照继续保留" };
    }
    const result = await mutateArchiveState((draft) => {
      const item = draft.operations.find((candidate: any) => candidate.sessionId === sessionId && candidate.operationId === operationId);
      if (draft.legacy.blocked || draft.generation !== state.generation || !item
        || item.action !== "archive" || item.outcome !== "unknown" || item.entry?.archivedAt !== archivedAt) {
        return { ok: false, error: "本地归档状态已变化，意图已保留" };
      }
      draft.operations = draft.operations.filter((candidate: any) => candidate !== item);
      return { ok: true, changed: true, value: true };
    });
    if (!result?.ok || !result.value) return { ok: false, error: result?.error || "本地意图未解除" };
    refreshArchiveIntentView();
    return { ok: true, current: receipt.current, revision: receipt.revision };
  }

  if (win) {
    try {
      if (typeof BroadcastChannelCtor === "function") {
        archiveStateChannel = new BroadcastChannelCtor(ARCHIVE_STATE_CHANNEL_NAME);
        archiveStateChannel.onmessage = () => { void refreshArchiveStateCache(); };
      }
    } catch {}
    win.addEventListener?.("focus", () => { void refreshArchiveStateCache(); });
    win.addEventListener?.("storage", (event: any) => {
      if (![ARCHIVED_SESSION_STORAGE_KEY, ARCHIVED_BASE_SNAPSHOT_STORAGE_KEY, ARCHIVED_REVISION_STORAGE_KEY, ARCHIVED_PENDING_INTENTS_STORAGE_KEY].includes(event?.key)) return;
      void mutateArchiveState((state) => {
        state.legacy.blocked = true;
        state.legacy.changed = { ...(state.legacy.changed || {}), [event.key]: event.newValue };
        return { ok: true, changed: true, value: true };
      });
    });
    if (doc) {
      doc.addEventListener?.("visibilitychange", () => {
        if (doc.visibilityState === "visible") void refreshArchiveStateCache();
      });
    }
    win.__PI_ENH_GET_PENDING_ARCHIVE_INTENTS__ = getPendingArchiveIntents;
    win.__PI_ENH_HAS_PENDING_ARCHIVE_INTENT__ = hasPendingArchiveIntent;
    win.__PI_ENH_GET_ARCHIVE_STATE_STATUS__ = getArchiveIntentStoreStatus;
    win.__PI_ENH_REFRESH_ARCHIVE_STATE__ = refreshArchiveStateCache;
    win.__PI_ENH_READ_ARCHIVE_STATE__ = readArchiveStateFresh;
    win.__PI_ENH_WRITE_ARCHIVED_ENTRIES__ = writeStoredArchivedEntries;
    win.__PI_ENH_ARCHIVE_SESSIONS__ = archiveSessions;
    win.__PI_ENH_RETRY_PENDING_ARCHIVE_INTENTS__ = retryPendingArchiveIntents;
    win.__PI_ENH_REISSUE_NOT_SUBMITTED_ARCHIVE_INTENTS__ = reissueNotSubmittedArchiveIntents;
    win.__PI_ENH_ARCHIVE_FENCE_CAPABILITY__ = archiveFenceCapability;
    win.__PI_ENH_FENCE_PENDING_ARCHIVE_INTENT__ = fencePendingArchiveIntent;
  }

  return {
    normalizeArchivedEntry,
    mergeSingleArchivedEntry,
    readArchiveStateFresh,
    mutateArchiveState,
    refreshArchiveStateCache,
    readRawStoredArchivedState,
    writeStoredArchivedEntries,
    getPendingArchiveIntents,
    beginPendingArchiveIntents,
    setPendingArchiveOutcome,
    clearPendingArchiveIntents,
    hasPendingArchiveIntent,
    applyPendingArchiveIntents,
    readStoredArchivedEntries,
    commitArchiveSnapshotAndBase,
    getArchiveIntentStoreStatus,
    archiveRecordId,
    archiveRecordEqual,
    archiveEntryMap,
    reconcileArchiveSnapshots,
    readArchiveServerSnapshot,
    postArchiveOperations,
    setArchiveSyncStatus,
    refreshArchiveIntentView,
    performArchiveIntentMutation,
    archiveSessions,
    retryPendingArchiveIntents,
    reissueNotSubmittedArchiveIntents,
    archiveFenceCapability,
    fencePendingArchiveIntent,
    getArchiveStateCache: () => archiveStateCache,
    dispose: () => { try { archiveStateChannel?.close?.(); } catch {} },
  };
}

export interface NativeArchiveIdbEngineApi {
  createArchiveIdbRuntime: typeof createArchiveIdbRuntime;
  archiveRecordId: typeof archiveRecordId;
  archiveRecordEqual: typeof archiveRecordEqual;
  mergeSingleArchivedEntry: typeof mergeSingleArchivedEntry;
}

export function createNativeArchiveIdbEngine(): NativeArchiveIdbEngineApi {
  return {
    createArchiveIdbRuntime,
    archiveRecordId,
    archiveRecordEqual,
    mergeSingleArchivedEntry,
  };
}

export function installNativeArchiveIdbEngine(): NativeArchiveIdbEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as { __PI_ENH_ARCHIVE_IDB_ENGINE__?: NativeArchiveIdbEngineApi };
  if (win.__PI_ENH_ARCHIVE_IDB_ENGINE__) return win.__PI_ENH_ARCHIVE_IDB_ENGINE__;
  const api = createNativeArchiveIdbEngine();
  win.__PI_ENH_ARCHIVE_IDB_ENGINE__ = api;
  window.dispatchEvent(new Event("pi-enh-archive-idb-ready"));
  return api;
}
