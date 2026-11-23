import {createLandedChecker} from "./prompt-handoff/landed";
export interface OwnershipProof {server:string;epoch:string;sessionId:string;requestId:string;hash:string;revision:number;}
export interface PendingPromptSubmission {
  ownershipProof?: OwnershipProof;
  toolNames?: string[];
  requestId: string;
  sessionId: string;
  message: string;
  images?: Array<{ data: string; mimeType: string }>;
  status: "sending" | "uncertain" | "accepted" | "unconfirmed" | "recalled" | "staged";
  recallRestored?: boolean;
  recoveryReason?: "runtime_exit";
  streamingBehavior?: "steer" | "followUp";
  createdAt: number;
  deliveryProtocol?: 2;
  composerRecovery?: { text: string; files: import("./draft-store").ChatDraftFile[] };
  composerRecoveryMemoryOnly?: boolean;
  sessionRecovery?: { cwd: string; executionEngine: "pi" | "codex" };
}

export interface PromptSubmissionPreviewIdentity {
  durable?: boolean;
  requestId: string;
  sessionId: string;
  draftKey: string | undefined;
}

/** Presentation-only deduplication; never modifies durable submissions. */
export function visiblePromptSubmissions(
  rows: PendingPromptSubmission[],
  preview: PromptSubmissionPreviewIdentity | null,
  sessionId: string | null,
  draftKey: string | undefined,
): PendingPromptSubmission[] {
  return rows.filter((row) => !(row.status === "sending" && row.streamingBehavior
    && preview?.requestId === row.requestId && preview.sessionId === row.sessionId
    && preview.sessionId === sessionId && preview.draftKey === draftKey));
}

const STORAGE_KEY = "pi-web:unconfirmed-prompts-v1";
const TAB_KEY = "pi-web:prompt-submissions-tab-v1";
const DB_NAME = "pi-web-prompt-submissions-v1";
const STORE_NAME = "submissions";
const MAX_SUBMISSIONS = 20;
const listeners = new Set<() => void>();
const EMPTY: PendingPromptSubmission[] = [];
let submissions: PendingPromptSubmission[] = EMPTY;
let restored = false;
let retryableOpenFailure = false;
let ready: Promise<void> = Promise.resolve();
let backend: "opening" | "indexeddb" | "storage" | "blocked" = "opening";
let tabId: string | null = null;
let database: IDBDatabase | null = null;
let legacyStorage: Storage | null = null;
let legacyHasInvalidRows = false;
let writeQueue: Promise<void> = Promise.resolve();
const settledRequestIds = new Set<string>();
// Every in-memory identity includes the session, even when IDs happen to match.
const identityKey = (sessionId: string, requestId: string): string => JSON.stringify([sessionId, requestId]);
const rowKey = (row: PendingPromptSubmission): string => identityKey(row.sessionId, row.requestId);
// Server inbox records already have a durable owner. Keep their originals, but
// do not charge restored history against the cap on locally unacknowledged POSTs.
const serverRetainedRequestIds = new Set<string>();
// Rows admitted through Web Storage after an IDB write failure remain owned by
// that backup until they are removed or migrated on the next restore.
const fallbackOwnedRequestIds = new Set<string>();
// Persisted legacy status/proof alone never grants capacity: this page must verify
// an authenticated observational source and transaction readback for the exact row.
const certifiedHandoffs = new Map<string,string>();
const handoffBinding = (row:PendingPromptSubmission) => JSON.stringify([row.sessionId,row.requestId,row.message,row.images??[],row.streamingBehavior??null,row.toolNames??null,row.createdAt,row.ownershipProof??null]);
const hasDurableServerOwner = (row:PendingPromptSubmission) => certifiedHandoffs.get(rowKey(row))===handoffBinding(row);
export const promptSubmissionOwnership = (row:PendingPromptSubmission) => hasDurableServerOwner(row)?"durable_handoff":"unconfirmed";
const localAdmissionCount = () => submissions.filter((row) => !hasDurableServerOwner(row)).length;

// Mutations can arrive while IndexedDB is restoring. Preserve them as small
// per-ID overlays, then apply them after the disk snapshot is read.
const pendingDeletes = new Set<string>();
const pendingRows = new Map<string, PendingPromptSubmission>();
const statusCompoundKey = identityKey;
type PendingStatusEntry = Pick<PendingPromptSubmission, "status" | "recallRestored"> & {
  sessionId: string;
  requestId: string;
};
const pendingStatuses = new Map<string, PendingStatusEntry>();

function storage(): Storage | null {
  try {
    // Tab-scoped. sessionStorage keeps the scope stable over refresh without
    // making another open tab claim this tab's pending submissions.
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function validRow(value: unknown): PendingPromptSubmission | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const status = row.status === "confirming" ? "accepted" : row.status;
  if (typeof row.requestId !== "string" || !row.requestId
      || typeof row.sessionId !== "string" || typeof row.message !== "string"
      || typeof row.createdAt !== "number" || !Number.isFinite(row.createdAt)
      || !(status === "sending" || status === "accepted" || status === "unconfirmed"
        || status === "uncertain" || status === "recalled" || status === "staged")
      || (row.images !== undefined && (!Array.isArray(row.images)
        || !row.images.every((image: unknown) => Boolean(image && typeof image === "object"
          && typeof (image as { data?: unknown }).data === "string"
          && typeof (image as { mimeType?: unknown }).mimeType === "string"))))) return null;
  if(row.sessionRecovery!==undefined){const meta=row.sessionRecovery as {cwd?:unknown;executionEngine?:unknown};if(!meta||typeof meta.cwd!=="string"||!meta.cwd.trim()||!["pi","codex"].includes(String(meta.executionEngine)))return null;}
  if(row.composerRecoveryMemoryOnly !== undefined && typeof row.composerRecoveryMemoryOnly !== "boolean")return null;
  if(row.composerRecovery !== undefined){
    const recovery=row.composerRecovery as Partial<import("./draft-store").ComposerFileRecovery>;
    if(!recovery || typeof recovery!=="object" || typeof recovery.text!=="string" || !Array.isArray(recovery.files) || !recovery.files.every(f=>f && typeof f.id==="string" && typeof f.name==="string" && Number.isFinite(f.size) && typeof f.type==="string" && ["reading","uploading","ready","uploaded","error"].includes(f.status) && f.kind!=="inline-text" && f.textContent===undefined && f.inlineLanguage===undefined && f.previewUrl===undefined))return null;
  }
  return { ...row, status } as PendingPromptSubmission;
}

function readLegacy(store: Storage | null): { raw: string | null; rows: PendingPromptSubmission[]; invalid: boolean } {
  if (!store) return { raw: null, rows: [], invalid: false };
  let raw: string | null;
  try { raw = store.getItem(STORAGE_KEY); } catch { return { raw: null, rows: [], invalid: true }; }
  if (!raw) return { raw, rows: [], invalid: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { raw, rows: [], invalid: true };
    const rows = parsed.map(validRow).filter((row): row is PendingPromptSubmission => row !== null);
    return { raw, rows, invalid: rows.length !== parsed.length };
  } catch {
    return { raw, rows: [], invalid: true };
  }
}

function getTabId(store: Storage | null): string | null {
  if (!store) return null;
  try {
    const existing = store.getItem(TAB_KEY);
    if (existing) return existing;
    const generated = typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    store.setItem(TAB_KEY, generated);
    return store.getItem(TAB_KEY) === generated ? generated : null;
  } catch {
    return null;
  }
}

function entryKey(id: string, sessionId: string, requestId: string): string {
  return JSON.stringify([id, sessionId, requestId]);
}

function openDatabase(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    let done = false;
    let upgrade: IDBTransaction | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (db: IDBDatabase | null) => {
      if (done) { db?.close(); return; }
      done = true;
      clearTimeout(timer);
      if (!db && upgrade) { try { upgrade.abort(); } catch { /* already finished */ } }
      resolve(db);
    };
    timer = setTimeout(() => finish(null), 3000);
    try {
      // An old version-1 tab blocks the exclusive migration. In that case do
      // not send: old code can overwrite/delete by requestId alone.
      const request = indexedDB.open(DB_NAME, 2);
      request.onupgradeneeded = () => {
        const tx = request.transaction!;
        if (done) { try { tx.abort(); } catch { /* already aborted */ } return; }
        upgrade = tx;
        clearTimeout(timer);
        timer = setTimeout(() => finish(null), 30000);
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "key" });
          store.createIndex("tabId", "tabId", { unique: false });
          return;
        }
        // Rewrite each well-formed v1 record inside the versionchange
        // transaction: copy+delete commits atomically or not at all. Unknown
        // records remain untouched. Conflicts abort rather than overwrite.
        const store = tx.objectStore(STORE_NAME);
        const cursorRequest = store.openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) return;
          const stored = cursor.value as Record<string, unknown>;
          const row = validRow(stored);
          const tab = stored?.tabId;
          if (!row || typeof tab !== "string" || !tab || !row.sessionId) { cursor.continue(); return; }
          const key = entryKey(tab, row.sessionId, row.requestId);
          if (cursor.primaryKey === key) { cursor.continue(); return; }
          const existing = store.get(key);
          existing.onsuccess = () => {
            if (existing.result !== undefined) { try { tx.abort(); } catch { /* already aborted */ } return; }
            store.put({ ...stored, key });
            cursor.delete();
            cursor.continue();
          };
        };
      };
      request.onsuccess = () => { upgrade = null; finish(request.result); };
      request.onerror = request.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

function runTransaction<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => void,
): Promise<T | void> {
  return new Promise((resolve, reject) => {
    let failure: Error | null = null;
    let tx: IDBTransaction | null = null;
    try {
      tx = db.transaction(STORE_NAME, mode);
      tx.oncomplete = () => resolve(undefined);
      tx.onerror = tx.onabort = () => reject(failure ?? new Error("Prompt backup transaction failed"));
      work(tx);
    } catch {
      try { tx?.abort(); } catch { reject(new Error("Prompt backup transaction failed")); }
      if (!tx) reject(new Error("Prompt backup transaction failed"));
    }
  });
}

function sameOriginal(value: Record<string, unknown>, id: string, row: PendingPromptSubmission): boolean {
  return value.tabId === id && value.sessionId === row.sessionId && value.requestId === row.requestId
    && value.message === row.message && value.createdAt === row.createdAt
    && (value.streamingBehavior ?? null) === (row.streamingBehavior ?? null)
    && (value.deliveryProtocol ?? null) === (row.deliveryProtocol ?? null)
    && JSON.stringify(value.toolNames ?? null) === JSON.stringify(row.toolNames ?? null)
    && JSON.stringify(value.images ?? []) === JSON.stringify(row.images ?? [])
    && JSON.stringify(value.sessionRecovery ?? null) === JSON.stringify(row.sessionRecovery ?? null)
    && JSON.stringify(value.composerRecovery ?? null) === JSON.stringify(row.composerRecovery ?? null)
    && (value.composerRecoveryMemoryOnly ?? false) === (row.composerRecoveryMemoryOnly ?? false);
}

function writeEntry(db: IDBDatabase, id: string, row: PendingPromptSubmission): Promise<void> {
  return runTransaction(db, "readwrite", (tx) => {
    const store = tx.objectStore(STORE_NAME);
    const key = entryKey(id, row.sessionId, row.requestId);
    const existing = store.get(key);
    existing.onsuccess = () => {
      if (existing.result !== undefined) {
        const prior = existing.result as Record<string, unknown>;
        if (!sameOriginal(prior, id, row)) {
          try { tx.abort(); } catch { /* already aborted */ }
          return;
        }
      }
      // Status-only writers must not erase a concurrently committed proof.
      const proof=existing.result?.ownershipProof;
      store.put({ ...row, ...(proof!==undefined?{ownershipProof:proof}:{}), key, tabId: id });
    };
  }).then(() => undefined);
}

function migrateLegacyEntry(db: IDBDatabase, id: string, row: PendingPromptSubmission): Promise<void> {
  return runTransaction(db, "readwrite", (tx) => {
    const store = tx.objectStore(STORE_NAME);
    const key = entryKey(id, row.sessionId, row.requestId);
    const existing = store.get(key);
    existing.onsuccess = () => {
      if (existing.result === undefined) {
        store.put({ ...row, key, tabId: id });
        return;
      }
      const { key: _key, tabId: _tabId, ...prior } = existing.result as Record<string, unknown>;
      const normalized = validRow(prior);
      // Keep the legacy copy if the durable copy differs in any field. A
      // manual reconciliation is safer than overwriting either original.
      if (!normalized || JSON.stringify(normalized) !== JSON.stringify(row)) {
        try { tx.abort(); } catch { /* already aborted */ }
      }
    };
  }).then(() => undefined);
}

function deleteEntry(db: IDBDatabase, id: string, identity: string, expected: PendingPromptSubmission): Promise<void> {
  const [sessionId, requestId] = JSON.parse(identity) as [string, string];
  return runTransaction(db, "readwrite", (tx) => {
    const store = tx.objectStore(STORE_NAME);
    const key = entryKey(id, sessionId, requestId);
    const existing = store.get(key);
    existing.onsuccess = () => {
      if (existing.result !== undefined && sameOriginal(existing.result as Record<string, unknown>, id, expected)) store.delete(key);
    };
  }).then(() => undefined);
}

function readEntries(db: IDBDatabase, id: string): Promise<PendingPromptSubmission[]> {
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(STORE_NAME, "readonly");
      tx.onabort = tx.onerror = () => reject(new Error("Prompt backup read failed"));
      const request = tx.objectStore(STORE_NAME).index("tabId").getAll(id);
      request.onsuccess = () => {
        const rows = (request.result as Array<Record<string, unknown>>)
          .map(({ key: _key, tabId: _tabId, ...row }) => validRow(row))
          .filter((row): row is PendingPromptSubmission => row !== null);
        resolve(rows);
      };
      request.onerror = () => reject(new Error("Prompt backup read failed"));
    } catch {
      reject(new Error("Prompt backup read failed"));
    }
  });
}

function writeFallback(rows: PendingPromptSubmission[]): void {
  const store = legacyStorage ?? storage();
  if (!store) throw new Error("Prompt backup unavailable");
  try {
    if (rows.length) { const serialized=JSON.stringify(rows);store.setItem(STORAGE_KEY,serialized);if(store.getItem(STORAGE_KEY)!==serialized)throw new Error("Prompt backup readback mismatch"); }
    else store.removeItem(STORAGE_KEY);
  } catch {
    // Never pass the browser's raw quota/security error to logs or callers.
    throw new Error("Prompt backup unavailable");
  }
}

function notify(): void { for (const listener of listeners) listener(); }

function rememberChanges(previous: PendingPromptSubmission[], next: PendingPromptSubmission[]): void {
  const oldRows = new Map(previous.map((row) => [rowKey(row), row]));
  const nextRows = new Map(next.map((row) => [rowKey(row), row]));
  for (const old of oldRows.values()) {
    const key = rowKey(old);
    if (!nextRows.has(key)) {
      pendingDeletes.add(key);
      pendingRows.delete(key);
      pendingStatuses.delete(key);
    }
  }
  for (const [id, row] of nextRows) {
    const old = oldRows.get(id);
    if (!old) {
      pendingDeletes.delete(id);
      pendingRows.set(id, row);
      continue;
    }
    if (old.status !== row.status || old.recallRestored !== row.recallRestored) {
      pendingStatuses.set(statusCompoundKey(row.sessionId, row.requestId), {
        status: row.status,
        recallRestored: row.recallRestored,
        sessionId: row.sessionId,
        requestId: row.requestId,
      });
    }
  }
}

function persistChanges(previous: PendingPromptSubmission[], next: PendingPromptSubmission[]): void {
  if (backend === "opening") {
    rememberChanges(previous, next);
    return;
  }
  if (backend === "storage") {
    writeFallback(next);
    return;
  }
  if (backend !== "indexeddb" || !database || !tabId) return;
  const oldRows = new Map(previous.map((row) => [rowKey(row), row]));
  const nextRows = new Map(next.map((row) => [rowKey(row), row]));
  const removals = [...oldRows.keys()].filter((id) => !nextRows.has(id) && !fallbackOwnedRequestIds.has(id));
  const writes = [...nextRows.values()].filter((row) => {
    if (fallbackOwnedRequestIds.has(rowKey(row))) return false;
    const old = oldRows.get(rowKey(row));
    return !old || old.status !== row.status || old.recallRestored !== row.recallRestored;
  });
  writeQueue = writeQueue.catch(() => {}).then(async () => {
    for (const id of removals) {
      const expected = oldRows.get(id);
      if (expected) await deleteEntry(database!, tabId!, id, expected);
    }
    for (const row of writes) await writeEntry(database!, tabId!, row);
  }).catch(() => {
    // The last completed row transaction remains durable; an update failure
    // cannot remove or replace that backup. Receipt reconciliation retries it.
  });
}

function commit(next: PendingPromptSubmission[]): void {
  const previous = submissions;
  // In the Web Storage fallback, the complete replacement must succeed before
  // publishing a new snapshot. IDB mutations are per-row and never rewrite all
  // large image payloads as a single collection.
  if (backend === "storage") writeFallback(next);
  if (backend === "indexeddb" && fallbackOwnedRequestIds.size) {
    // Keep the actual fallback owners in sync; do not mirror unrelated IDB
    // originals, which can be larger than Web Storage and have their own owner.
    // On failure, leave the previous durable copy intact for reconciliation.
    try {
      writeFallback(next.filter((row) => fallbackOwnedRequestIds.has(rowKey(row))));
      const remaining = new Set(next.map(rowKey));
      for (const id of fallbackOwnedRequestIds) if (!remaining.has(id)) fallbackOwnedRequestIds.delete(id);
    } catch { /* The previous backup remains recoverable. */ }
  }
  submissions = next;
  if (backend !== "storage") persistChanges(previous, next);
  notify();
}

function applyOverlays(rows: PendingPromptSubmission[]): PendingPromptSubmission[] {
  const merged = new Map(rows.map((row) => [rowKey(row), row]));
  for (const id of pendingDeletes) merged.delete(id);
  for (const status of pendingStatuses.values()) {
    const key = identityKey(status.sessionId, status.requestId);
    const row = merged.get(key);
    if (row) {
      // An older unknown receipt must never downgrade a recalled original or
      // a previously established durability failure during asynchronous restore.
      if (status.status === "uncertain" && (row.status === "recalled" || row.status === "unconfirmed")) continue;
      if (status.status === "unconfirmed" && row.status === "recalled") continue;
      const { sessionId: _owner, requestId: _req, ...changes } = status;
      merged.set(key, { ...row, ...changes });
    }
  }
  for (const [id, row] of pendingRows) if (!merged.has(id)) merged.set(id, row);
  for (const id of settledRequestIds) merged.delete(id);
  return [...merged.values()];
}

function startRestore(): void {
  if (restored) return;
  restored = true;
  retryableOpenFailure = false;
  legacyStorage = storage();
  const legacy = readLegacy(legacyStorage);
  legacyHasInvalidRows = legacy.invalid;
  submissions = legacy.rows;

  // Without IDB, the complete Web Storage write remains a safe tab-scoped
  // fallback. It can reject large payloads, in which case the caller must not POST.
  if (typeof indexedDB === "undefined") {
    backend = "storage";
    return;
  }

  tabId = getTabId(legacyStorage);
  if (!tabId) {
    // Storage availability can recover after startup (for example after quota
    // pressure is relieved). Retry the full restore before the next send.
    retryableOpenFailure = true;
    backend = "blocked";
    return;
  }

  ready = (async () => {
    const db = await openDatabase();
    if (!db) {
      retryableOpenFailure = true;
      // An installed but unavailable/blocked database may contain submissions
      // that sessionStorage cannot enumerate. Refuse new sends rather than
      // silently treating that partial snapshot as complete.
      backend = "blocked";
      notify();
      return;
    }
    database = db;
    try {
      if (legacy.raw && legacy.rows.length) {
        // Migrate row-by-row. The legacy full copy stays intact until every
        // transaction has completed, so a partial migration is repeatable.
        for (const row of legacy.rows) await migrateLegacyEntry(db, tabId!, row);
      }
      const diskRows = await readEntries(db, tabId!);
      submissions = applyOverlays(diskRows);
      backend = legacyHasInvalidRows ? "blocked" : "indexeddb";
      if (legacy.raw && !legacyHasInvalidRows) {
        try { legacyStorage?.removeItem(STORAGE_KEY); } catch { /* IDB now owns the complete rows. */ }
      }
      if (backend === "indexeddb" && (pendingDeletes.size || pendingRows.size || pendingStatuses.size)) {
        const removals = [...pendingDeletes];
        // A server snapshot may arrive before the local IDB restore finishes.
        // Never replace an existing disk original with that snapshot's copy.
        const diskIds = new Set(diskRows.map(rowKey));
        const writes = [...pendingRows.values()].filter((row) => !diskIds.has(rowKey(row)));
        const statuses = [...pendingStatuses.values()];
        pendingDeletes.clear(); pendingRows.clear(); pendingStatuses.clear();
        try {
          for (const id of removals) {
            const expected = diskRows.find((row) => rowKey(row) === id);
            if (expected) await deleteEntry(db, tabId!, id, expected);
          }
          for (const row of writes) await writeEntry(db, tabId!, row);
          for (const status of statuses) {
            const row = submissions.find((item) => item.requestId === status.requestId && status.sessionId === item.sessionId);
            if (row) await writeEntry(db, tabId!, row);
          }
        } catch { /* The previous durable rows stay intact; receipts reconcile on refresh. */ }
      }
    } catch {
      backend = "blocked";
      submissions = applyOverlays(legacy.rows);
    }
    notify();
  })();
}

export async function waitForPromptSubmissionRestore(): Promise<void> {
  startRestore();
  await ready;
}

export function getPendingPromptSubmissions(): PendingPromptSubmission[] {
  startRestore();
  return submissions;
}
export const getServerPendingPromptSubmissions = () => EMPTY;
export function subscribePendingPromptSubmissions(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function retentionError(): Error {
  return new Error("Prompt backup could not be confirmed");
}

function retainInIndexedDb(row: PendingPromptSubmission): Promise<void> {
  const db = database;
  const id = tabId;
  if (!db || !id) return Promise.reject(retentionError());
  return new Promise<void>((resolve, reject) => {
    let full = false;
    let duplicate = false;
    let tx: IDBTransaction;
    try {
      tx = db.transaction(STORE_NAME, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(full ? new Error("Prompt queue is full") : duplicate ? new Error("Prompt identity already exists") : retentionError());
      const store = tx.objectStore(STORE_NAME);
      const count = store.index("tabId").getAll(id);
      count.onsuccess = () => {
        const records = count.result as Array<Record<string, unknown>>;
        if (records.some((value) => value.sessionId === row.sessionId && value.requestId === row.requestId)) {
          duplicate = true;
          try { tx.abort(); } catch { reject(new Error("Prompt identity already exists")); }
          return;
        }
        const localDiskCount = records.filter((value) => {
          const row = validRow(value);
          return !row || !hasDurableServerOwner(row);
        }).length;
        if (localDiskCount >= MAX_SUBMISSIONS || localAdmissionCount() >= MAX_SUBMISSIONS) {
          full = true;
          try { tx.abort(); } catch { reject(new Error("Prompt queue is full")); }
          return;
        }
        try {
          const add = store.add({ ...row, key: entryKey(id, row.sessionId, row.requestId), tabId: id });
          add.onerror = () => { duplicate = add.error?.name === "ConstraintError"; };
        } catch {
          // A synchronous structured-clone/quota failure must abort cleanly;
          // throwing from the IDB callback would surface as an uncaught pageerror.
          try { tx.abort(); } catch { reject(retentionError()); }
        }
      };
      count.onerror = () => { try { tx.abort(); } catch { reject(retentionError()); } };
    } catch {
      reject(retentionError());
    }
  }).then(() => new Promise<void>((resolve,reject)=>{
    // The committed original, including navigation ownership metadata, must match.
    try {const tx=db.transaction(STORE_NAME,"readonly");const req=tx.objectStore(STORE_NAME).get(entryKey(id,row.sessionId,row.requestId));let matched=false;
      req.onsuccess=()=>{matched=!!req.result&&sameOriginal(req.result as Record<string,unknown>,id,row);};
      tx.oncomplete=()=>matched?resolve():reject(retentionError());tx.onerror=tx.onabort=()=>reject(retentionError());
    }catch{reject(retentionError());}
  }));
}

/** Resolves only after the full backup has committed to IDB or Web Storage. */
export async function retainPromptSubmission(row: PendingPromptSubmission): Promise<void> {
  row = structuredClone(row);
  startRestore();
  await ready;
  // Opening may have failed because an older tab held the database open. Once
  // that tab closes, retry the complete restore before admitting a new message.
  // Keep interim in-memory changes as overlays; no POST can start until the
  // original records have been read and the new backup has committed.
  if (backend === "blocked" && retryableOpenFailure) {
    const previous = submissions;
    backend = "opening";
    restored = false;
    startRestore();
    rememberChanges(submissions, previous);
    // A recall learned while blocked must also update an older disk copy,
    // without replacing that copy's original text or attachments.
    for (const row of previous) {
      if (row.status === "recalled") {
        pendingStatuses.set(rowKey(row), { sessionId: row.sessionId, requestId: row.requestId, status: "recalled", recallRestored: row.recallRestored });
      }
    }
    await ready;
  }
  // Let prior receipt-driven deletes settle before checking the 20-item limit.
  await writeQueue;
  if (!row.sessionId || !row.requestId || submissions.some((item) => rowKey(item) === rowKey(row))) {
    throw new Error("Prompt identity already exists");
  }
  if (localAdmissionCount() >= MAX_SUBMISSIONS) throw new Error("Prompt queue is full");

  if (backend === "storage") {
    const next = [...submissions, row];
    writeFallback(next);
    submissions = next;
    notify();
    return;
  }

  if (backend !== "indexeddb") throw retentionError();
  try {
    await retainInIndexedDb(row);
  } catch (error) {
    if (error instanceof Error && (error.message === "Prompt queue is full" || error.message === "Prompt identity already exists")) throw error;
    // Rebuild from the current snapshot after the async transaction has failed:
    // a concurrent release/status update must not be overwritten by a stale copy.
    if (localAdmissionCount() >= MAX_SUBMISSIONS) throw new Error("Prompt queue is full");
    if (submissions.some((item) => rowKey(item) === rowKey(row))) throw new Error("Prompt identity already exists");
    const fallbackNext = [...submissions.filter((item) => fallbackOwnedRequestIds.has(rowKey(item))), row];
    writeFallback(fallbackNext);
    fallbackOwnedRequestIds.add(rowKey(row));
    submissions = [...submissions, row];
    notify();
    return;
  }

  // Other receipts and concurrent retains can mutate state while IDB commits.
  // Add this exact row onto the latest snapshot instead of restoring an old array.
  if (!submissions.some((item) => rowKey(item) === rowKey(row))) submissions = [...submissions, row];
  notify();
}

function resolveIdentity(requestId: string, sessionId?: string): string | null {
  if (!requestId) return null;
  if (sessionId !== undefined) return sessionId ? identityKey(sessionId, requestId) : null;
  // Compatibility for in-process callers that predate session scoping. Never
  // guess if there is no row yet or multiple sessions share the same ID.
  const matches = submissions.filter((row) => row.requestId === requestId);
  return matches.length === 1 ? rowKey(matches[0]) : null;
}

/** Reflect server staging without confusing it with an already dispatched prompt. */
export function markPromptSubmissionStage(requestId: string, sessionId: string, staged: boolean): void {
  startRestore();
  const key = resolveIdentity(requestId, sessionId);
  if (!key) return;
  const next = submissions.map((row) => rowKey(row) === key && (row.status === "staged" || row.status === "sending")
    ? { ...row, status: staged ? "staged" as const : "sending" as const } : row);
  try { commit(next); } catch { submissions = next; notify(); }
}

export function markPromptSubmissionUncertain(requestId: string, sessionId?: string): void {
  startRestore();
  const key = resolveIdentity(requestId, sessionId);
  if (!key) return;
  if (backend === "opening" && sessionId && !submissions.some((row) => rowKey(row) === key)) {
    pendingStatuses.set(key, { sessionId, requestId, status: "uncertain" });
  }
  const next = submissions.map((row) => rowKey(row) === key && row.status !== "unconfirmed" && row.status !== "recalled" && row.status !== "staged" ? { ...row, status: "uncertain" as const } : row);
  try { commit(next); } catch { submissions = next; notify(); }
}
export function releasePromptSubmission(requestId: string, sessionId?: string): void {
  startRestore();
  const key = resolveIdentity(requestId, sessionId);
  if (!key) return;
  settledRequestIds.add(key);
  serverRetainedRequestIds.delete(key);
  // Snapshot reads have an 8s deadline. Bound the tab's recent terminal IDs;
  // they are not a second persistent receipt store.
  if (settledRequestIds.size > 512) settledRequestIds.delete(settledRequestIds.values().next().value!);
  const next = submissions.filter((row) => rowKey(row) !== key);
  if (next.length === submissions.length) {
    if (backend === "opening") pendingDeletes.add(key);
    return;
  }
  try { commit(next); } catch { submissions = next; notify(); }
}

export function markPromptSubmissionsRecalled(requestIds: string[], restored = false, sessionId?: string): void {
  startRestore();
  const ids = new Set(requestIds.map((requestId) => resolveIdentity(requestId, sessionId)).filter((key): key is string => key !== null));
  try {
    commit(submissions.map((row) => ids.has(rowKey(row))
      ? { ...row, status: "recalled" as const, recallRestored: row.recallRestored || restored } : row));
  } catch {
    submissions = submissions.map((row) => ids.has(rowKey(row))
      ? { ...row, status: "recalled" as const, recallRestored: row.recallRestored || restored } : row);
    notify();
  }
}

/** One receipt transition for HTTP, SSE, reconciliation and refresh.
 * Accepted is normal admission; only an actual failure/orphan needs recovery. */
export function reconcilePromptSubmission(requestId: string, receipt: {
  status: string; inFlight?: boolean;
}, sessionId?: string): void {
  startRestore();
  const key = resolveIdentity(requestId, sessionId);
  if (!key) return;
  if (receipt.status === "committed" || receipt.status === "cancelled" || receipt.status === "handoff") {
    releasePromptSubmission(requestId, sessionId);
    return;
  }
  const current = submissions.find((row) => rowKey(row) === key);
  if (!current) {
    if (receipt.status === "unknown" && backend === "opening" && sessionId) {
      pendingStatuses.set(key, { sessionId, requestId, status: "uncertain" });
    }
    return;
  }
  if (["pending", "accepted", "unconfirmed", "recalled"].includes(receipt.status)) serverRetainedRequestIds.add(key);
  if (current.status === "recalled") return;
  let status: PendingPromptSubmission["status"] = current.status;
  if (receipt.status === "recalled") status = "recalled";
  else if (receipt.status === "unconfirmed") status = "unconfirmed";
  else if (current.status !== "unconfirmed") {
    if (receipt.status === "accepted") status = receipt.inFlight === false ? "uncertain" : "accepted";
    else if (receipt.status === "unknown" || (receipt.status === "pending" && receipt.inFlight === false)) status = "uncertain";
  }
  if (status === current.status) return;
  const next = submissions.map((row) => rowKey(row) === key ? { ...row, status } : row);
  try { commit(next); } catch { submissions = next; notify(); }
}

/** Backups are silent during normal delivery, including after reload. */
export function needsPromptRecovery(row: PendingPromptSubmission): boolean {
  return row.status === "uncertain" || row.status === "unconfirmed" || row.status === "recalled" || row.status === "staged";
}

/** Server inbox fills a fresh tab using the existing state read; never sends. */
export function mergeServerPromptSubmissions(rows: PendingPromptSubmission[]): void {
  startRestore();
  for (const row of rows) if (!settledRequestIds.has(rowKey(row))) serverRetainedRequestIds.add(rowKey(row));
  const existing = new Set(submissions.map(rowKey));
  const missing = rows.filter((row) => {
    const key = rowKey(row);
    if (existing.has(key) || settledRequestIds.has(key)) return false;
    existing.add(key);
    return true;
  });
  // A recall can be initiated in another browser or by a server-side handoff.
  // Preserve this tab's original text/images while accepting the authoritative
  // terminal transition; an older accepted snapshot may never undo it.
  const recalledRows = rows.filter((row) => row.status === "recalled" && !settledRequestIds.has(rowKey(row)));
  const recalled = new Set(recalledRows.map((row) => JSON.stringify([row.sessionId, row.requestId])));
  const unconfirmedRows = rows.filter((row) => row.status === "unconfirmed" && !settledRequestIds.has(rowKey(row)));
  const unconfirmed = new Set(unconfirmedRows.map(rowKey));
  if (backend === "opening") {
    // Even if a local row is still on disk and not in memory, record the
    // session-scoped status so it applies when IDB restore completes.
    for (const row of recalledRows) {
      if (!submissions.some((item) => rowKey(item) === rowKey(row)) && !pendingDeletes.has(rowKey(row))) {
        pendingStatuses.set(statusCompoundKey(row.sessionId, row.requestId), { status: "recalled", sessionId: row.sessionId, requestId: row.requestId });
      }
    }
    for (const row of unconfirmedRows) {
      const key = rowKey(row);
      if (!submissions.some((item) => rowKey(item) === key) && !pendingDeletes.has(key)
        && pendingStatuses.get(key)?.status !== "recalled") {
        pendingStatuses.set(key, { status: "unconfirmed", sessionId: row.sessionId, requestId: row.requestId });
      }
    }
  }
  let changed = false;
  const current = submissions.map((row) => {
    if (row.status === "recalled") return row;
    if (recalled.has(rowKey(row))) { changed = true; return { ...row, status: "recalled" as const }; }
    if (row.status !== "unconfirmed" && unconfirmed.has(rowKey(row))) {
      changed = true;
      return { ...row, status: "unconfirmed" as const };
    }
    return row;
  });
  if (!missing.length && !changed) return;
  try { commit([...current, ...missing]); }
  catch { submissions = [...current, ...missing]; notify(); }
}

/** Authenticate every page lifetime; old metadata can never certify itself. */
export async function reconcileDurableHandoff(sessionId:string,requestId:string):Promise<boolean> {
 await waitForPromptSubmissionRestore();await writeQueue;
 const keyId=identityKey(sessionId,requestId);certifiedHandoffs.delete(keyId);
 if(backend!=="indexeddb"||!database||!tabId||fallbackOwnedRequestIds.has(keyId))return false;
 const current=submissions.find(r=>r.sessionId===sessionId&&r.requestId===requestId);if(!current)return false;
 const original=structuredClone(current),db=database,id=tabId;
 try {
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),5000);
  let snapshot:any;
  try {
   const response=await fetch('/api/agent/'+encodeURIComponent(sessionId)+'/proof?requestId='+encodeURIComponent(requestId),{cache:'no-store',credentials:'same-origin',signal:controller.signal});
   if(!response.ok)return false;snapshot=await response.json();
  } finally { clearTimeout(timeout); }
  if(snapshot.state!=='snapshot')return false;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([original.message,original.images??[],original.streamingBehavior??null,original.toolNames??null])));
  const hash=Array.from(new Uint8Array(bytes)).map(b=>b.toString(16).padStart(2,'0')).join('');
  const checker=createLandedChecker({snapshot:async()=>snapshot,history:async()=>{throw Error('history_unavailable')}});
  const result=await checker({server:snapshot.server,epoch:snapshot.epoch,session:sessionId,id:requestId,hash});
  if(result.state!=='pending')return false;
  const p=snapshot.entries.find((v:any)=>v.id===requestId&&v.hash===hash);
  if(!p||!['staged','pending','accepted','unconfirmed'].includes(p.status)||!Number.isSafeInteger(p.rev)||p.rev<1)return false;
  const proof:OwnershipProof={server:p.server,epoch:p.epoch,sessionId,requestId,hash,revision:p.rev};
  const validPrior=(v:any)=>v&&typeof v==='object'&&!Array.isArray(v)&&['server','epoch','sessionId','requestId','hash'].every(k=>v[k]===proof[k as keyof OwnershipProof])&&Number.isSafeInteger(v.revision)&&v.revision>=1&&v.revision<=proof.revision;
  // Old malformed/other-owner metadata is retained but cannot release capacity.
  if(original.ownershipProof!==undefined&&!validPrior(original.ownershipProof))return false;
  const expected=JSON.stringify(original.ownershipProof??null);
  const ok=await new Promise<boolean>(resolve=>{
   const tx=db.transaction(STORE_NAME,'readwrite'),store=tx.objectStore(STORE_NAME),r=store.get(entryKey(id,sessionId,requestId));let written=false;
   tx.onabort=tx.onerror=()=>resolve(false);tx.oncomplete=()=>resolve(written);
   r.onsuccess=()=>{try{const disk=r.result;
    if(!disk||!sameOriginal(disk,id,original)||JSON.stringify(disk.ownershipProof??null)!==expected||(disk.ownershipProof!==undefined&&!validPrior(disk.ownershipProof))){tx.abort();return;}
    store.put({...disk,ownershipProof:proof});written=true;
   }catch{try{tx.abort()}catch{resolve(false)}}};
  });if(!ok)return false;
  // Includes same-metadata case: never shortcut the transaction or post-await reads.
  const disk=(await readEntries(db,id)).find(r=>r.sessionId===sessionId&&r.requestId===requestId);
  const live=submissions.find(r=>r.sessionId===sessionId&&r.requestId===requestId);
  if(!disk||!live||!sameOriginal({...disk,tabId:id},id,original)||!sameOriginal({...live,tabId:id},id,original)||JSON.stringify(disk.ownershipProof)!==JSON.stringify(proof)||JSON.stringify(live.ownershipProof??null)!==expected)return false;
  const published={...live,ownershipProof:proof};submissions=submissions.map(r=>r===live?published:r);
  certifiedHandoffs.set(keyId,handoffBinding(published));notify();return true;
 }catch{return false;}
}
