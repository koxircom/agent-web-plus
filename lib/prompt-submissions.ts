import { hash as sha256 } from "fast-sha256";
import { verifyPersistedPromptOriginal } from "./prompt-delivery-proof-client";
import {createLandedChecker} from "./prompt-handoff/landed";
import { piOriginalMatchesMessage } from "./prompt-recovery";
import type { AgentMessage } from "./types";
export interface OwnershipProof {server:string;epoch:string;sessionId:string;requestId:string;hash:string;revision:number;clientAttemptId?:string;}
export interface PendingPromptSubmission {
  /** Observed Pi user-entry identity; used only with exact history matching. */
  observedEntryId?: string;
  observedEntryConflict?: boolean;
  ownershipProof?: OwnershipProof;
  /** A terminal observation requires review; it does not certify delivery. */
  terminalObserved?: boolean;
  toolNames?: string[];
  requestId: string;
  /** Random identity of this browser-side Codex submission generation. */
  clientAttemptId?: string;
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
  sessionRecovery?: { cwd: string; executionEngine: "pi" | "codex" | "acp" };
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
const BROADCAST_CHANNEL_NAME = "pi-web:prompt-submissions-v1";
const DB_NAME = "pi-web-prompt-submissions-v1";
const STORE_NAME = "submissions";
// Version 3 is an ownership fence: a live v2 page must close before new pages
// can write, and v2 pages cannot reopen the newer database afterwards.
const DB_VERSION = 3;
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
const broadcastInstanceId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
  ? crypto.randomUUID()
  : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
let broadcastChannel: BroadcastChannel | null = null;
let broadcastBoundCtor: unknown = null;
const settledRequestIds = new Set<string>();
const settledCodexAttempts = new Set<string>();
const discardedRequestKeys = new Set<string>();
export const isClientAttemptId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
const codexSession = (sessionId: string) => sessionId.startsWith("codex:");
const attemptKey = (sessionId: string, requestId: string, clientAttemptId: string) => JSON.stringify([sessionId, requestId, clientAttemptId]);
const isSettled = (row: PendingPromptSubmission) =>
  discardedRequestKeys.has(rowKey(row))
  || (codexSession(row.sessionId)
    ? isClientAttemptId(row.clientAttemptId) && settledCodexAttempts.has(attemptKey(row.sessionId, row.requestId, row.clientAttemptId))
    : settledRequestIds.has(rowKey(row)));
// Every in-memory identity includes the session, even when IDs happen to match.
const identityKey = (sessionId: string, requestId: string): string => JSON.stringify([sessionId, requestId]);
const rowKey = (row: PendingPromptSubmission): string => identityKey(row.sessionId, row.requestId);
// Server inbox records already have a durable owner. Keep their originals, but
// do not charge restored history against the cap on locally unacknowledged POSTs.
const serverRetainedRequestIds = new Set<string>();
// Rows admitted through Web Storage after an IDB write failure remain owned by
// that backup until they are removed or migrated on the next restore.
const fallbackOwnedRequestIds = new Set<string>();
// Durable ownership is certified against the exact original for this page lifetime.
const certifiedHandoffs = new Map<string,string>();
const handoffBinding = (row:PendingPromptSubmission) => JSON.stringify([row.sessionId,row.requestId,row.clientAttemptId??null,row.message,row.images??[],row.streamingBehavior??null,row.toolNames??null,row.createdAt,row.ownershipProof??null]);
const hasDurableServerOwner = (row:PendingPromptSubmission) => certifiedHandoffs.get(rowKey(row))===handoffBinding(row);
export const promptSubmissionOwnership = (row:PendingPromptSubmission) => hasDurableServerOwner(row)?"durable_handoff":"unconfirmed";

// Mutations can arrive while IndexedDB is restoring. Preserve them as small
// per-ID overlays, then apply them after the disk snapshot is read.
const pendingDeletes = new Set<string>();
const pendingForceDeletes = new Set<string>();
const pendingSessionForceDeletes = new Set<string>();
const pendingCodexDeletes = new Map<string, string>();
const pendingRows = new Map<string, PendingPromptSubmission>();
const statusCompoundKey = identityKey;
type PendingStatusEntry = Pick<PendingPromptSubmission, "status" | "recallRestored" | "terminalObserved"> & {
  sessionId: string;
  requestId: string;
  clientAttemptId?: string;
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
  if(row.sessionRecovery!==undefined){const meta=row.sessionRecovery as {cwd?:unknown;executionEngine?:unknown};if(!meta||typeof meta.cwd!=="string"||!meta.cwd.trim()||!["pi","codex","acp"].includes(String(meta.executionEngine)))return null;}
  if(row.composerRecoveryMemoryOnly !== undefined && typeof row.composerRecoveryMemoryOnly !== "boolean")return null;
  if(row.terminalObserved !== undefined && typeof row.terminalObserved !== "boolean")return null;
  if(row.observedEntryId !== undefined && (typeof row.observedEntryId !== "string" || !row.observedEntryId || row.observedEntryId.length > 256))return null;
  if(row.observedEntryConflict !== undefined && typeof row.observedEntryConflict !== "boolean")return null;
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

function readTabIdReadOnly(store: Storage | null): string | null {
  if (!store) return null;
  try {
    const existing = store.getItem(TAB_KEY);
    return typeof existing === "string" && existing ? existing : null;
  } catch {
    return null;
  }
}

function getTabId(store: Storage | null): string | null {
  if (!store) return null;
  try {
    const existing = store.getItem(TAB_KEY);
    if (existing) return existing;
    const generated = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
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

// Observation records share the existing database but have a separate key and
// index owner, so a v3 page writing its original row cannot erase the evidence.
const observationOwner = (id: string) => JSON.stringify(["pi-observed-entry-v1", id]);
const observationKey = (id: string, sessionId: string, requestId: string) => JSON.stringify(["pi-observed-entry-v1", id, sessionId, requestId]);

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
      // Older tabs block the exclusive migration. Do not send while they can
      // still overwrite or delete newer backups.
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = (event) => {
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
        // v2 already has session-scoped keys; only v1 needs the rewrite below.
        if (event.oldVersion >= 2) return;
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
    && value.clientAttemptId === row.clientAttemptId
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
      const observed = row.terminalObserved || existing.result?.terminalObserved === true;
      const { observedEntryId: _entry, observedEntryConflict: _conflict, ...storedRow } = row;
      const status = observed && (row.status === "accepted" || row.status === "sending") ? "uncertain" : row.status;
      store.put({ ...storedRow, status, ...(observed ? { terminalObserved: true } : {}), ...(proof!==undefined?{ownershipProof:proof}:{}), key, tabId: id });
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
      if (existing.result !== undefined && sameOriginal(existing.result as Record<string, unknown>, id, expected)) {
        store.delete(key);
        store.delete(observationKey(id, sessionId, requestId));
      }
    };
  }).then(() => undefined);
}

function forceDeleteEntry(db: IDBDatabase, id: string, identity: string): Promise<void> {
  const [sessionId, requestId] = JSON.parse(identity) as [string, string];
  return runTransaction(db, "readwrite", (tx) => {
    const store = tx.objectStore(STORE_NAME);
    const key = entryKey(id, sessionId, requestId);
    const existing = store.get(key);
    existing.onsuccess = () => {
      const current = existing.result as Record<string, unknown> | undefined;
      if (current && current.tabId === id) {
        store.delete(key);
        store.delete(observationKey(id, sessionId, requestId));
      }
    };
  }).then(() => undefined);
}

// Bind a compact observation to the exact original generation, including images.
function observedOriginalFingerprint(row: PendingPromptSubmission): string {
  const bytes = new TextEncoder().encode(JSON.stringify([row.sessionId, row.requestId, row.clientAttemptId ?? null,
    row.createdAt, row.message, row.streamingBehavior ?? null, row.deliveryProtocol ?? null, row.toolNames ?? null,
    row.images ?? [], row.sessionRecovery ?? null, row.composerRecovery ?? null, row.composerRecoveryMemoryOnly ?? false]));
  return Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

function writeObservedEntry(db: IDBDatabase, id: string, row: PendingPromptSubmission, entryId: string): Promise<{ entryId: string; conflict: boolean } | null> {
  return new Promise((resolve, reject) => {
    let result: { entryId: string; conflict: boolean } | null = null;
    const fingerprint = observedOriginalFingerprint(row);
    try {
      const tx = db.transaction(STORE_NAME, "readwrite"), store = tx.objectStore(STORE_NAME);
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(new Error("Prompt observation write failed"));
      const original = store.get(entryKey(id, row.sessionId, row.requestId));
      original.onsuccess = () => {
        const current = original.result as Record<string, unknown> | undefined;
        if (!current || !sameOriginal(current, id, row) || current.status === "staged" || current.status === "recalled") return;
        const key = observationKey(id, row.sessionId, row.requestId), existing = store.get(key);
        existing.onsuccess = () => {
          const previous = existing.result as Record<string, unknown> | undefined;
          const previousEntry = previous?.fingerprint === fingerprint && typeof previous.entryId === "string" ? previous.entryId : undefined;
          result = { entryId: previousEntry || entryId, conflict: (previous?.fingerprint === fingerprint && (typeof previous.conflict !== "boolean" || previous.conflict || !previousEntry || previousEntry.length > 256)) || Boolean(previousEntry && previousEntry !== entryId) };
          store.put({ key, tabId: observationOwner(id), sessionId: row.sessionId, requestId: row.requestId, fingerprint, ...result });
        };
      };
    } catch { reject(new Error("Prompt observation write failed")); }
  });
}

function readEntries(db: IDBDatabase, id: string): Promise<PendingPromptSubmission[]> {
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(STORE_NAME, "readonly");
      tx.onabort = tx.onerror = () => reject(new Error("Prompt backup read failed"));
      const index = tx.objectStore(STORE_NAME).index("tabId");
      const request = index.getAll(id);
      const observations = index.getAll(observationOwner(id));
      tx.oncomplete = () => {
        const rows = (request.result as Array<Record<string, unknown>>)
          .map(({ key: _key, tabId: _tabId, observedEntryId: _entry, observedEntryConflict: _conflict, ...row }) => validRow(row))
          .filter((row): row is PendingPromptSubmission => row !== null);
        const proofs = new Map<string, { entryId: string; conflict: boolean; fingerprint: string }>();
        for (const item of observations.result as Array<Record<string, unknown>>) {
          if (typeof item.sessionId !== "string" || typeof item.requestId !== "string"
            || typeof item.entryId !== "string" || !item.entryId || item.entryId.length > 256
            || typeof item.conflict !== "boolean" || typeof item.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(item.fingerprint)
            || item.key !== observationKey(id, item.sessionId, item.requestId)) continue;
          proofs.set(identityKey(item.sessionId, item.requestId), { entryId: item.entryId, conflict: item.conflict === true, fingerprint: item.fingerprint });
        }
        resolve(rows.map(row => {
          const proof = proofs.get(rowKey(row));
          return proof && proof.fingerprint === observedOriginalFingerprint(row) ? { ...row, observedEntryId: proof.entryId, ...(proof.conflict ? { observedEntryConflict: true } : {}) } : row;
        }));
      };
      request.onerror = () => reject(new Error("Prompt backup read failed"));
      observations.onerror = () => reject(new Error("Prompt observation read failed"));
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

type PromptSubmissionBroadcastMessage =
  | { type: "retain"; sender: string; tabId: string | null; row: PendingPromptSubmission }
  | { type: "release"; sender: string; tabId: string | null; sessionId: string; requestId: string; clientAttemptId?: string }
  | { type: "discard"; sender: string; tabId: string | null; sessionId?: string; keys: string[] };

function resolveBroadcastChannelCtor(): (new (name: string) => BroadcastChannel) | null {
  if (typeof BroadcastChannel === "function") return BroadcastChannel;
  const globalCtor = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
  return typeof globalCtor === "function" ? (globalCtor as new (name: string) => BroadcastChannel) : null;
}

async function refreshIndexedDbFromBroadcast(expectedDb: IDBDatabase, expectedTabId: string): Promise<void> {
  try {
    await waitForPromptSubmissionRestore();
    await writeQueue;
    if (backend !== "indexeddb" || database !== expectedDb || tabId !== expectedTabId) return;
    const diskRows = await readEntries(expectedDb, expectedTabId);
    if (backend !== "indexeddb" || database !== expectedDb || tabId !== expectedTabId) return;
    const next = applyOverlays(diskRows);
    submissions = next;
    notify();
  } catch {
    // Best-effort cross-tab refresh; local state remains authoritative for this tab.
  }
}

function effectiveBroadcastTabId(): string | null {
  return tabId ?? readTabIdReadOnly(legacyStorage ?? storage());
}

function handleBroadcastMessage(raw: unknown): void {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const msg = raw as Partial<PromptSubmissionBroadcastMessage>;
  if (msg.sender === broadcastInstanceId || typeof msg.type !== "string") return;

  if (msg.type === "discard") {
    const keys = Array.isArray(msg.keys) ? msg.keys.filter((k): k is string => typeof k === "string") : [];
    const sessionId = typeof msg.sessionId === "string" && msg.sessionId ? msg.sessionId : undefined;
    if (sessionId) {
      if (backend === "opening") pendingSessionForceDeletes.add(sessionId);
      discardMatchedSubmissions((row) => row.sessionId === sessionId, undefined, false);
    }
    for (const key of keys) {
      try {
        const parsed = JSON.parse(key) as unknown;
        if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && typeof parsed[1] === "string") {
          const [sid, rid] = parsed as [string, string];
          discardMatchedSubmissions((row) => row.sessionId === sid && row.requestId === rid, key, false);
        }
      } catch {
        // Ignore malformed broadcast key.
      }
    }
    return;
  }

  if (msg.type === "release") {
    const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
    const requestId = typeof msg.requestId === "string" ? msg.requestId : "";
    const clientAttemptId = typeof msg.clientAttemptId === "string" ? msg.clientAttemptId : undefined;
    if (requestId) {
      releasePromptSubmissionInternal(requestId, sessionId || undefined, clientAttemptId, false);
    }
    if (msg.tabId && tabId && msg.tabId === tabId && backend === "indexeddb" && database) {
      void refreshIndexedDbFromBroadcast(database, tabId);
    }
    return;
  }

  if (msg.type === "retain") {
    const currentTabId = effectiveBroadcastTabId();
    const sameTabScope = Boolean(msg.tabId && currentTabId && msg.tabId === currentTabId);
    if (!sameTabScope) return;
    const row = validRow(msg.row);
    if (!row || isSettled(row)) return;
    if (backend === "opening") {
      if (!submissions.some((item) => rowKey(item) === rowKey(row)) && !pendingDeletes.has(rowKey(row))) {
        pendingRows.set(rowKey(row), row);
        submissions = [...submissions, row];
        notify();
      }
      return;
    }
    if (!submissions.some((item) => rowKey(item) === rowKey(row))) {
      submissions = [...submissions, row];
      notify();
    }
    if (backend === "indexeddb" && database && tabId) {
      void refreshIndexedDbFromBroadcast(database, tabId);
    }
  }
}

function ensureBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === "undefined") return null;
  const Ctor = resolveBroadcastChannelCtor();
  if (!Ctor) return null;
  if (broadcastChannel && broadcastBoundCtor === Ctor) return broadcastChannel;
  try {
    broadcastChannel?.close?.();
  } catch {
    // Ignore close errors on stale channel instances.
  }
  try {
    const channel = new Ctor(BROADCAST_CHANNEL_NAME);
    (channel as unknown as { unref?: () => void }).unref?.();
    channel.onmessage = (event: MessageEvent) => {
      handleBroadcastMessage(event?.data);
    };
    broadcastChannel = channel;
    broadcastBoundCtor = Ctor;
    return channel;
  } catch {
    broadcastChannel = null;
    broadcastBoundCtor = null;
    return null;
  }
}

function postBroadcast(message: PromptSubmissionBroadcastMessage): void {
  const channel = ensureBroadcastChannel();
  if (!channel) return;
  try {
    channel.postMessage(message);
  } catch {
    // Degrade gracefully when BroadcastChannel posting fails.
  }
}

function rememberChanges(previous: PendingPromptSubmission[], next: PendingPromptSubmission[]): void {
  const oldRows = new Map(previous.map((row) => [rowKey(row), row]));
  const nextRows = new Map(next.map((row) => [rowKey(row), row]));
  for (const old of oldRows.values()) {
    const key = rowKey(old);
    if (!nextRows.has(key)) {
      if (codexSession(old.sessionId)) {
        if (isClientAttemptId(old.clientAttemptId)) pendingCodexDeletes.set(key, old.clientAttemptId);
      } else pendingDeletes.add(key);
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
    if (old.status !== row.status || old.recallRestored !== row.recallRestored || old.terminalObserved !== row.terminalObserved) {
      pendingStatuses.set(statusCompoundKey(row.sessionId, row.requestId), {
        status: row.status,
        recallRestored: row.recallRestored,
        terminalObserved: row.terminalObserved,
        sessionId: row.sessionId,
        requestId: row.requestId,
        ...(row.clientAttemptId !== undefined ? { clientAttemptId: row.clientAttemptId } : {}),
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
    return !old || old.status !== row.status || old.recallRestored !== row.recallRestored || old.terminalObserved !== row.terminalObserved
      || old.observedEntryId !== row.observedEntryId || old.observedEntryConflict !== row.observedEntryConflict;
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
  for (const id of pendingForceDeletes) merged.delete(id);
  for (const [id, clientAttemptId] of pendingCodexDeletes) {
    if (merged.get(id)?.clientAttemptId === clientAttemptId) merged.delete(id);
  }
  for (const status of pendingStatuses.values()) {
    const key = identityKey(status.sessionId, status.requestId);
    const row = merged.get(key);
    if (row) {
      if (codexSession(row.sessionId) && (!isClientAttemptId(status.clientAttemptId) || status.clientAttemptId !== row.clientAttemptId)) continue;
      // An older unknown receipt must never downgrade a recalled original or
      // a previously established durability failure during asynchronous restore.
      if (status.status === "uncertain" && (row.status === "recalled" || row.status === "unconfirmed")) continue;
      if (status.status === "unconfirmed" && row.status === "recalled") continue;
      const { sessionId: _owner, requestId: _req, ...changes } = status;
      const observed = row.terminalObserved || changes.terminalObserved;
      const next = { ...row, ...changes, ...(observed ? { terminalObserved: true } : {}) };
      if (observed && (next.status === "accepted" || next.status === "sending")) next.status = "uncertain";
      merged.set(key, next);
    }
  }
  for (const [id, row] of pendingRows) if (!merged.has(id)) merged.set(id, row);
  for (const row of [...merged.values()]) {
    if (isSettled(row) || pendingSessionForceDeletes.has(row.sessionId)) merged.delete(rowKey(row));
  }
  return [...merged.values()];
}

function startRestore(): void {
  ensureBroadcastChannel();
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
      if (backend === "indexeddb" && (pendingDeletes.size || pendingForceDeletes.size || pendingSessionForceDeletes.size || pendingCodexDeletes.size || pendingRows.size || pendingStatuses.size)) {
        const removals = [...pendingDeletes];
        const forceRemovals = new Set<string>(pendingForceDeletes);
        for (const row of diskRows) {
          if (pendingSessionForceDeletes.has(row.sessionId)) forceRemovals.add(rowKey(row));
        }
        const codexRemovals = [...pendingCodexDeletes];
        // A server snapshot may arrive before the local IDB restore finishes.
        // Never replace an existing disk original with that snapshot's copy.
        const diskIds = new Set(diskRows.map(rowKey));
        const writes = [...pendingRows.values()].filter((row) => !diskIds.has(rowKey(row)));
        const statuses = [...pendingStatuses.values()];
        pendingDeletes.clear(); pendingForceDeletes.clear(); pendingSessionForceDeletes.clear(); pendingCodexDeletes.clear(); pendingRows.clear(); pendingStatuses.clear();
        try {
          for (const id of removals) {
            const expected = diskRows.find((row) => rowKey(row) === id);
            if (expected) await deleteEntry(db, tabId!, id, expected);
          }
          for (const id of forceRemovals) {
            await forceDeleteEntry(db, tabId!, id);
          }
          for (const [id, clientAttemptId] of codexRemovals) {
            const expected = diskRows.find((row) => rowKey(row) === id && row.clientAttemptId === clientAttemptId);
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

/** Preserve an observed Pi entry identity for later read-only history matching. */
export async function recordObservedPiUserEntry(sessionId: string, requestId: string, entryId: string, message: AgentMessage): Promise<void> {
  if (!sessionId || codexSession(sessionId) || !requestId || !entryId || entryId.length > 256 || message.role !== "user") return;
  await waitForPromptSubmissionRestore();
  const row = submissions.find(item => item.sessionId === sessionId && item.requestId === requestId);
  if (!row || row.status === "staged" || row.status === "recalled" || row.observedEntryConflict) return;
  const allowMissingReplayImages = sessionId.startsWith("acp:");
  if (!piOriginalMatchesMessage(row, message, allowMissingReplayImages ? { allowMissingReplayImages: true } : undefined)) return;
  if (row.observedEntryId === entryId) return;
  let observation = { entryId: row.observedEntryId || entryId, conflict: Boolean(row.observedEntryId && row.observedEntryId !== entryId) };
  if (backend === "indexeddb" && database && tabId && !fallbackOwnedRequestIds.has(rowKey(row))) {
    await writeQueue;
    const stored = await writeObservedEntry(database, tabId, row, entryId);
    if (!stored) return;
    observation = stored;
  }
  const latest = submissions.find(item => item.sessionId === sessionId && item.requestId === requestId);
  if (!latest || latest.status === "staged" || latest.status === "recalled"
    || !sameOriginal({ ...latest, tabId: tabId ?? "" }, tabId ?? "", row)) return;
  const next = submissions.map(item => item === latest
    ? { ...item, observedEntryId: observation.entryId, ...(observation.conflict ? { observedEntryConflict: true } : {}) }
    : item);
  commit(next);
  await writeQueue;
}
export const getServerPendingPromptSubmissions = () => EMPTY;
export function subscribePendingPromptSubmissions(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function retentionError(): Error {
  return new Error("Prompt backup could not be confirmed");
}

/** A blocked database may still be owned by an older page; never bypass it by staging. */
export class PromptDatabaseBlockedError extends Error {
  constructor() { super("Prompt backup database is blocked"); this.name = "PromptDatabaseBlockedError"; }
}

function retainInIndexedDb(row: PendingPromptSubmission): Promise<void> {
  const db = database;
  const id = tabId;
  if (!db || !id) return Promise.reject(retentionError());
  return new Promise<void>((resolve, reject) => {
    let duplicate = false;
    let tx: IDBTransaction;
    try {
      tx = db.transaction(STORE_NAME, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(duplicate ? new Error("Prompt identity already exists") : retentionError());
      const store = tx.objectStore(STORE_NAME);
      const existing = store.get(entryKey(id, row.sessionId, row.requestId));
      existing.onsuccess = () => {
        if (existing.result !== undefined) {
          duplicate = true;
          try { tx.abort(); } catch { reject(new Error("Prompt identity already exists")); }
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
      existing.onerror = () => { try { tx.abort(); } catch { reject(retentionError()); } };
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
  // Let prior receipt-driven writes settle before retaining another original.
  await writeQueue;
  if (!row.sessionId || !row.requestId || submissions.some((item) => rowKey(item) === rowKey(row))) {
    throw new Error("Prompt identity already exists");
  }

  if (backend === "storage") {
    const next = [...submissions, row];
    writeFallback(next);
    submissions = next;
    notify();
    postBroadcast({ type: "retain", sender: broadcastInstanceId, tabId: effectiveBroadcastTabId(), row });
    return;
  }

  if (backend !== "indexeddb") throw new PromptDatabaseBlockedError();
  try {
    await retainInIndexedDb(row);
  } catch (error) {
    if (error instanceof Error && error.message === "Prompt identity already exists") throw error;
    // Rebuild from the current snapshot after the async transaction has failed:
    // a concurrent release/status update must not be overwritten by a stale copy.
    if (submissions.some((item) => rowKey(item) === rowKey(row))) throw new Error("Prompt identity already exists");
    const fallbackNext = [...submissions.filter((item) => fallbackOwnedRequestIds.has(rowKey(item))), row];
    writeFallback(fallbackNext);
    fallbackOwnedRequestIds.add(rowKey(row));
    submissions = [...submissions, row];
    notify();
    postBroadcast({ type: "retain", sender: broadcastInstanceId, tabId, row });
    return;
  }

  // Other receipts and concurrent retains can mutate state while IDB commits.
  // Add this exact row onto the latest snapshot instead of restoring an old array.
  if (!submissions.some((item) => rowKey(item) === rowKey(row))) submissions = [...submissions, row];
  notify();
  postBroadcast({ type: "retain", sender: broadcastInstanceId, tabId, row });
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
export function markPromptSubmissionStage(requestId: string, sessionId: string, staged: boolean, clientAttemptId?: string): void {
  startRestore();
  const key = resolveIdentity(requestId, sessionId);
  if (!key) return;
  const current = submissions.find((row) => rowKey(row) === key);
  if (current && codexSession(sessionId) && (!isClientAttemptId(clientAttemptId) || current.clientAttemptId !== clientAttemptId)) return;
  const next = submissions.map((row) => rowKey(row) === key && (row.status === "staged" || row.status === "sending")
    ? { ...row, status: staged ? "staged" as const : "sending" as const } : row);
  try { commit(next); } catch { submissions = next; notify(); }
}

export function markPromptSubmissionUncertain(requestId: string, sessionId?: string, clientAttemptId?: string): void {
  startRestore();
  const key = resolveIdentity(requestId, sessionId);
  if (!key) return;
  const current = submissions.find((row) => rowKey(row) === key);
  if (sessionId && codexSession(sessionId) && (!isClientAttemptId(clientAttemptId) || (current && current.clientAttemptId !== clientAttemptId))) return;
  if (backend === "opening" && sessionId && !current) {
    pendingStatuses.set(key, { sessionId, requestId, status: "uncertain", terminalObserved: pendingStatuses.get(key)?.terminalObserved,
      ...(codexSession(sessionId) && isClientAttemptId(clientAttemptId) ? { clientAttemptId } : {}) });
  }
  const next = submissions.map((row) => rowKey(row) === key && row.status !== "unconfirmed" && row.status !== "recalled" && row.status !== "staged" ? { ...row, status: "uncertain" as const } : row);
  try { commit(next); } catch { submissions = next; notify(); }
}

/** Surface a terminal observation for review without deleting or replaying. */
export function markObservedPromptTerminal(requestId: string, sessionId: string, clientAttemptId?: string): void {
  startRestore();
  const key = resolveIdentity(requestId, sessionId);
  if (!key) return;
  const current = submissions.find((row) => rowKey(row) === key);
  if (codexSession(sessionId) && (!isClientAttemptId(clientAttemptId) || !current || current.clientAttemptId !== clientAttemptId)) return;
  certifiedHandoffs.delete(key);
  if (!current) {
    if (backend === "opening") pendingStatuses.set(key, { sessionId, requestId, status: "uncertain", terminalObserved: true });
    return;
  }
  const status: PendingPromptSubmission["status"] = current.status === "recalled" || current.status === "unconfirmed" ? current.status : "uncertain";
  if (current.terminalObserved && current.status === status) return;
  const next = submissions.map((row) => rowKey(row) === key ? { ...row, status, terminalObserved: true } : row);
  try { commit(next); } catch { submissions = next; notify(); }
}
/**
 * Verify a server-committed Pi submission that carries durable uploaded file
 * metadata (`composerRecovery.files`), so it can be safely released once its
 * serialized message/images are proven persisted in JSONL without altering
 * `certifyDeliveredPromptCapacity` slot accounting.
 */
export async function verifyCommittedSubmissionOriginal(row: PendingPromptSubmission): Promise<boolean> {
  const original = structuredClone(row);
  await waitForPromptSubmissionRestore();
  await writeQueue;
  if (
    codexSession(original.sessionId)
    || original.status === "staged"
    || original.status === "recalled"
    || original.composerRecoveryMemoryOnly
    || !(original.composerRecovery?.files.length)
  ) {
    return false;
  }
  let verified = false;
  try { verified = await verifyPersistedPromptOriginal(original); } catch { return false; }
  if (!verified) return false;
  const key = rowKey(original);
  const live = submissions.find((item) => rowKey(item) === key);
  if (
    !live
    || live.status === "staged"
    || live.status === "recalled"
    || live.composerRecoveryMemoryOnly
    || !sameOriginal({ ...live, tabId: tabId ?? "" }, tabId ?? "", original)
  ) {
    return false;
  }
  return true;
}

/** Revalidate exact native delivery and the local original without modifying backups. */
export async function certifyDeliveredPromptCapacity(row: PendingPromptSubmission): Promise<{ verified: boolean; capacityCertified: boolean }> {
  const original = structuredClone(row);
  await waitForPromptSubmissionRestore();
  await writeQueue;
  const key = rowKey(original);
  if (original.status === "staged" || (!codexSession(original.sessionId)
    && (original.status === "recalled" || original.composerRecoveryMemoryOnly || (original.composerRecovery?.files.length ?? 0) > 0))) {
    return { verified: false, capacityCertified: false };
  }
  let verified = false;
  try { verified = await verifyPersistedPromptOriginal(original); } catch { /* unverified is never capacity authority */ }
  if (!verified) return { verified: false, capacityCertified: false };
  if (backend !== "indexeddb" || !database || !tabId || fallbackOwnedRequestIds.has(key)) return { verified, capacityCertified: false };
  const db = database, id = tabId;
  try {
    await writeQueue;
    const matched = await new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const request = tx.objectStore(STORE_NAME).get(entryKey(id, original.sessionId, original.requestId));
        let same = false;
        request.onsuccess = () => { const value = request.result as Record<string, unknown> | undefined;
          const disk = validRow(value);
          same = Boolean(value && disk && disk.status !== "staged" && (codexSession(disk.sessionId) || disk.status !== "recalled") && sameOriginal(value, id, original)); };
        tx.oncomplete = () => resolve(same);
        tx.onerror = tx.onabort = () => resolve(false);
      } catch { resolve(false); }
    });
    const live = submissions.find((item) => rowKey(item) === key);
    if (!matched || !live || live.status === "staged" || (!codexSession(live.sessionId) && live.status === "recalled") || !sameOriginal({ ...live, tabId: id }, id, original)
        || backend !== "indexeddb" || database !== db || tabId !== id || fallbackOwnedRequestIds.has(key)) return { verified, capacityCertified: false };
    return { verified, capacityCertified: true };
  } catch { return { verified, capacityCertified: false }; }
}

function releasePromptSubmissionInternal(requestId: string, sessionId?: string, clientAttemptId?: string, broadcast = true): void {
  startRestore();
  const key = resolveIdentity(requestId, sessionId);
  if (!key) return;
  const current = submissions.find((row) => rowKey(row) === key);
  const ownerSessionId = sessionId ?? current?.sessionId;
  if (ownerSessionId && codexSession(ownerSessionId)) {
    if (!current || !isClientAttemptId(clientAttemptId) || current.clientAttemptId !== clientAttemptId) return;
    settledCodexAttempts.add(attemptKey(ownerSessionId, requestId, clientAttemptId));
    if (settledCodexAttempts.size > 512) settledCodexAttempts.delete(settledCodexAttempts.values().next().value!);
  } else settledRequestIds.add(key);
  serverRetainedRequestIds.delete(key);
  // Snapshot reads have an 8s deadline. Bound the tab's recent terminal IDs;
  // they are not a second persistent receipt store.
  if (settledRequestIds.size > 512) settledRequestIds.delete(settledRequestIds.values().next().value!);
  const next = submissions.filter((row) => rowKey(row) !== key);
  if (next.length === submissions.length) {
    if (backend === "opening") pendingDeletes.add(key);
    if (broadcast && ownerSessionId) {
      postBroadcast({ type: "release", sender: broadcastInstanceId, tabId, sessionId: ownerSessionId, requestId, clientAttemptId });
    }
    return;
  }
  try { commit(next); } catch { submissions = next; notify(); }
  if (broadcast && ownerSessionId) {
    postBroadcast({ type: "release", sender: broadcastInstanceId, tabId, sessionId: ownerSessionId, requestId, clientAttemptId });
  }
}

export function releasePromptSubmission(requestId: string, sessionId?: string, clientAttemptId?: string): void {
  releasePromptSubmissionInternal(requestId, sessionId, clientAttemptId, true);
}

function removeFromLegacyFallback(removedKeys: Set<string>): void {
  if (!removedKeys.size) return;
  const store = legacyStorage ?? storage();
  if (!store) return;
  const legacy = readLegacy(store);
  if (!legacy.rows.length) return;
  const filtered = legacy.rows.filter((row) => !removedKeys.has(rowKey(row)));
  if (filtered.length === legacy.rows.length) return;
  try {
    if (filtered.length) store.setItem(STORAGE_KEY, JSON.stringify(filtered));
    else store.removeItem(STORAGE_KEY);
  } catch { /* Best-effort fallback cleanup on user discard. */ }
}

function recordDiscardedRow(row: PendingPromptSubmission | null, key: string): void {
  discardedRequestKeys.add(key);
  if (discardedRequestKeys.size > 512) discardedRequestKeys.delete(discardedRequestKeys.values().next().value!);
  if (row && codexSession(row.sessionId) && isClientAttemptId(row.clientAttemptId)) {
    settledCodexAttempts.add(attemptKey(row.sessionId, row.requestId, row.clientAttemptId));
    if (settledCodexAttempts.size > 512) settledCodexAttempts.delete(settledCodexAttempts.values().next().value!);
  } else if (row && !codexSession(row.sessionId)) {
    settledRequestIds.add(key);
    if (settledRequestIds.size > 512) settledRequestIds.delete(settledRequestIds.values().next().value!);
  }
  serverRetainedRequestIds.delete(key);
  pendingRows.delete(key);
  pendingStatuses.delete(key);
  certifiedHandoffs.delete(key);
  fallbackOwnedRequestIds.delete(key);
  if (backend === "opening") pendingForceDeletes.add(key);
}

function discardMatchedSubmissions(
  matches: (row: PendingPromptSubmission) => boolean,
  explicitKey?: string,
  broadcast = true,
  broadcastSessionId?: string,
): number {
  startRestore();
  const matchedRows = submissions.filter(matches);
  const removedKeys = new Set<string>(matchedRows.map(rowKey));
  for (const row of matchedRows) recordDiscardedRow(row, rowKey(row));
  if (explicitKey && !removedKeys.has(explicitKey)) {
    removedKeys.add(explicitKey);
    recordDiscardedRow(null, explicitKey);
  }
  const next = submissions.filter((row) => !removedKeys.has(rowKey(row)));
  const removedCount = submissions.length - next.length;
  if (!removedKeys.size && removedCount === 0) {
    if (broadcast && broadcastSessionId) {
      postBroadcast({ type: "discard", sender: broadcastInstanceId, tabId, sessionId: broadcastSessionId, keys: [] });
    }
    return 0;
  }
  if (backend === "storage") {
    try { writeFallback(next); } catch { removeFromLegacyFallback(removedKeys); }
  } else {
    removeFromLegacyFallback(removedKeys);
  }
  if (database && tabId && (backend === "indexeddb" || backend === "blocked")) {
    const db = database;
    const id = tabId;
    const keysToDelete = [...removedKeys];
    writeQueue = writeQueue.catch(() => {}).then(async () => {
      for (const key of keysToDelete) await forceDeleteEntry(db, id, key);
    }).catch(() => {});
  }
  if (next.length !== submissions.length) {
    submissions = next;
    notify();
  }
  if (broadcast) {
    postBroadcast({
      type: "discard",
      sender: broadcastInstanceId,
      tabId,
      ...(broadcastSessionId ? { sessionId: broadcastSessionId } : {}),
      keys: [...removedKeys],
    });
  }
  return removedCount;
}

/** Explicit user-confirmed removal of a single locally retained submission record. */
export function discardPromptSubmission(requestId: string, sessionId: string): boolean {
  const trimmedRequestId = requestId.trim();
  if (!trimmedRequestId || !sessionId) return false;
  const explicitKey = identityKey(sessionId, trimmedRequestId);
  return discardMatchedSubmissions(
    (row) => row.sessionId === sessionId && row.requestId === trimmedRequestId,
    explicitKey,
    true,
  ) > 0;
}

/** Explicit user-confirmed removal of all locally retained submissions for a session. */
export function discardPromptSubmissionsForSession(sessionId: string): number {
  if (!sessionId) return 0;
  if (backend === "opening") pendingSessionForceDeletes.add(sessionId);
  return discardMatchedSubmissions((row) => row.sessionId === sessionId, undefined, true, sessionId);
}

export function markPromptSubmissionsRecalled(requestIds: string[], restored = false, sessionId?: string, clientAttempts?: Array<{requestId:string;clientAttemptId:string}>, recoveryReason?: PendingPromptSubmission["recoveryReason"]): void {
  startRestore();
  const attempts = new Map((clientAttempts ?? []).filter(item => isClientAttemptId(item.clientAttemptId)).map(item => [item.requestId,item.clientAttemptId]));
  const ids = new Set(requestIds.map((requestId) => resolveIdentity(requestId, sessionId)).filter((key): key is string => key !== null));
  const eligible = (row:PendingPromptSubmission) => ids.has(rowKey(row)) && (!codexSession(row.sessionId) || (isClientAttemptId(attempts.get(row.requestId)) && row.clientAttemptId === attempts.get(row.requestId)));
  try {
    commit(submissions.map((row) => eligible(row)
      ? { ...row, status: "recalled" as const, recallRestored: row.recallRestored || restored, ...(recoveryReason ? { recoveryReason } : {}) } : row));
  } catch {
    submissions = submissions.map((row) => eligible(row)
      ? { ...row, status: "recalled" as const, recallRestored: row.recallRestored || restored } : row);
    notify();
  }
}

/** One receipt transition for HTTP, SSE, reconciliation and refresh.
 * Accepted is normal admission; only an actual failure/orphan needs recovery. */
export function reconcilePromptSubmission(requestId: string, receipt: {
  status: string; inFlight?: boolean; clientAttemptId?: string;
}, sessionId?: string): boolean {
  startRestore();
  const key = resolveIdentity(requestId, sessionId);
  if (!key) return false;
  const current = submissions.find((row) => rowKey(row) === key);
  if (sessionId && codexSession(sessionId)) {
    if (!current || !isClientAttemptId(current.clientAttemptId) || !isClientAttemptId(receipt.clientAttemptId)
      || current.clientAttemptId !== receipt.clientAttemptId) {
      if (current && current.status !== "recalled" && current.status !== "unconfirmed" && current.status !== "staged") {
        const next = submissions.map((row) => rowKey(row) === key ? { ...row, status: "uncertain" as const } : row);
        try { commit(next); } catch { submissions = next; notify(); }
      }
      return false;
    }
  }
  if (receipt.status === "committed" || receipt.status === "cancelled" || receipt.status === "handoff") {
    releasePromptSubmission(requestId, sessionId, receipt.clientAttemptId);
    return true;
  }
  if (!current) {
    if (receipt.status === "unknown" && backend === "opening" && sessionId) {
      pendingStatuses.set(key, { sessionId, requestId, status: "uncertain", terminalObserved: pendingStatuses.get(key)?.terminalObserved });
    }
    return true;
  }
  if (["pending", "accepted", "unconfirmed", "recalled"].includes(receipt.status)) serverRetainedRequestIds.add(key);
  if (current.status === "recalled") return true;
  let status: PendingPromptSubmission["status"] = current.status;
  if (receipt.status === "recalled") status = "recalled";
  else if (receipt.status === "unconfirmed") status = "unconfirmed";
  else if (current.status !== "unconfirmed") {
    if (receipt.status === "accepted") status = current.terminalObserved || receipt.inFlight === false ? "uncertain" : "accepted";
    else if (receipt.status === "unknown" || (receipt.status === "pending" && receipt.inFlight === false)) status = "uncertain";
  }
  if (status === current.status) return true;
  const next = submissions.map((row) => rowKey(row) === key ? { ...row, status } : row);
  try { commit(next); } catch { submissions = next; notify(); }
  return true;
}

/** Backups are silent during normal delivery, including after reload. */
export function needsPromptRecovery(row: PendingPromptSubmission): boolean {
  return row.status === "uncertain" || row.status === "unconfirmed" || row.status === "recalled" || row.status === "staged";
}

/** Bounded readback for a stopped, locally retained submission. Never mutates it. */
export async function confirmPromptRecoveryStored(sessionId: string, requestId: string): Promise<boolean> {
  const check = async () => {
    await waitForPromptSubmissionRestore();
    await writeQueue;
    const live = submissions.find(row => row.sessionId === sessionId && row.requestId === requestId);
    if (!live || !needsPromptRecovery(live)) return false;
    const expected = structuredClone(live);
    let disk: PendingPromptSubmission | undefined;
    if (backend === "indexeddb" && database && tabId && !fallbackOwnedRequestIds.has(rowKey(live))) {
      disk = (await readEntries(database, tabId)).find(row => row.sessionId === sessionId && row.requestId === requestId);
    } else if (backend === "storage" || fallbackOwnedRequestIds.has(rowKey(live))) {
      disk = readLegacy(legacyStorage ?? storage()).rows.find(row => row.sessionId === sessionId && row.requestId === requestId);
    }
    const current = submissions.find(row => row.sessionId === sessionId && row.requestId === requestId);
    return Boolean(disk && current && disk.status === expected.status && current.status === expected.status
      && sameOriginal({ ...disk, tabId: "readback" }, "readback", expected)
      && sameOriginal({ ...current, tabId: "readback" }, "readback", expected));
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([check().catch(() => false), new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 2000); })]);
  } finally { if (timer) clearTimeout(timer); }
}

/** Server inbox fills a fresh tab using the existing state read; never sends. */
export function mergeServerPromptSubmissions(rows: PendingPromptSubmission[]): void {
  startRestore();
  for (const row of rows) if (!isSettled(row)) serverRetainedRequestIds.add(rowKey(row));
  const existing = new Set(submissions.map(rowKey));
  const missing = rows.filter((row) => {
    const key = rowKey(row);
    if (existing.has(key) || isSettled(row)) return false;
    existing.add(key);
    return true;
  });
  // A recall can be initiated in another browser or by a server-side handoff.
  // Preserve this tab's original text/images while accepting the authoritative
  // terminal transition; an older accepted snapshot may never undo it.
  const recalledRows = rows.filter((row) => row.status === "recalled" && !isSettled(row));
  const recalled = new Set(recalledRows.map((row) => JSON.stringify([row.sessionId, row.requestId])));
  const unconfirmedRows = rows.filter((row) => row.status === "unconfirmed" && !isSettled(row));
  const unconfirmed = new Set(unconfirmedRows.map(rowKey));
  if (backend === "opening") {
    // Even if a local row is still on disk and not in memory, record the
    // session-scoped status so it applies when IDB restore completes.
    for (const row of recalledRows) {
      if (!submissions.some((item) => rowKey(item) === rowKey(row)) && !pendingDeletes.has(rowKey(row))) {
        pendingStatuses.set(statusCompoundKey(row.sessionId, row.requestId), { status: "recalled", sessionId: row.sessionId, requestId: row.requestId,
          ...(row.clientAttemptId !== undefined ? { clientAttemptId: row.clientAttemptId } : {}) });
      }
    }
    for (const row of unconfirmedRows) {
      const key = rowKey(row);
      if (!submissions.some((item) => rowKey(item) === key) && !pendingDeletes.has(key)
        && pendingStatuses.get(key)?.status !== "recalled") {
        pendingStatuses.set(key, { status: "unconfirmed", sessionId: row.sessionId, requestId: row.requestId,
          ...(row.clientAttemptId !== undefined ? { clientAttemptId: row.clientAttemptId } : {}) });
      }
    }
  }
  let changed = false;
  const current = submissions.map((row) => {
    if (codexSession(row.sessionId) && !rows.some((item) => rowKey(item) === rowKey(row)
      && isClientAttemptId(item.clientAttemptId) && item.clientAttemptId === row.clientAttemptId)) return row;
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
 const current=submissions.find(r=>r.sessionId===sessionId&&r.requestId===requestId);if(!current||current.terminalObserved)return false;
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
  const bytes=sha256(new TextEncoder().encode(JSON.stringify([original.message,original.images??[],original.streamingBehavior??null,original.toolNames??null])));
  const hash=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  const checker=createLandedChecker({snapshot:async()=>snapshot,history:async()=>{throw Error('history_unavailable')}});
  const result=await checker({server:snapshot.server,epoch:snapshot.epoch,session:sessionId,id:requestId,hash});
  if(result.state!=='pending')return false;
  const p=snapshot.entries.find((v:any)=>v.id===requestId&&v.hash===hash);
  if(!p||!['staged','pending','accepted','unconfirmed'].includes(p.status)||!Number.isSafeInteger(p.rev)||p.rev<1)return false;
  if (codexSession(sessionId) && (!isClientAttemptId(original.clientAttemptId) || p.clientAttemptId !== original.clientAttemptId)) return false;
  const proof:OwnershipProof={server:p.server,epoch:p.epoch,sessionId,requestId,hash,revision:p.rev,...(original.clientAttemptId ? {clientAttemptId:original.clientAttemptId} : {})};
  const validPrior=(v:any)=>v&&typeof v==='object'&&!Array.isArray(v)&&['server','epoch','sessionId','requestId','hash',...(codexSession(sessionId)?['clientAttemptId']:[])].every(k=>v[k]===proof[k as keyof OwnershipProof])&&Number.isSafeInteger(v.revision)&&v.revision>=1&&v.revision<=proof.revision;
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
  if(!disk||!live||disk.terminalObserved||live.terminalObserved||!sameOriginal({...disk,tabId:id},id,original)||!sameOriginal({...live,tabId:id},id,original)||JSON.stringify(disk.ownershipProof)!==JSON.stringify(proof)||JSON.stringify(live.ownershipProof??null)!==expected)return false;
  const published={...live,ownershipProof:proof};submissions=submissions.map(r=>r===live?published:r);
  certifiedHandoffs.set(keyId,handoffBinding(published));notify();return true;
 }catch{return false;}
}
