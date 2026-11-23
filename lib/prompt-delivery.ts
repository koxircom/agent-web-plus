import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { open } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { PendingPromptSubmission } from "./prompt-submissions";
import mutex from "./agent-state-mutex.cjs";
import { openPrivatePromptRoot } from "./prompt-private-root";
import windowsStore from "./prompt-windows-store.cjs";

export type PromptReceipt =
  | { status: "staged" | "pending" | "accepted" | "unconfirmed" | "unknown" }
  | { status: "committed"; entryId?: string }
  | { status: "cancelled" }
  | { status: "recalled"; reason?: "runtime_exit" }
  | { status: "rejected"; error: string }
  | { status: "handoff" };
export interface ExpectedPromptContent {
  message: string;
  images?: Array<{ data: string; mimeType: string }>;
}
export interface PromptQueueTransaction {
  assertMutable(requestId: string, expected: ExpectedPromptContent): void;
  cancel(requestId: string): boolean;
  recall(requestId: string): boolean;
  handoff(requestId: string, expected: ExpectedPromptContent): void;
}
export interface PromptHandoffPayload {
  requestId: string;
  sessionId: string;
  message: string;
  images?: Array<{ data: string; mimeType: string }>;
  streamingBehavior: "followUp";
}
type RecordEntry = { fingerprint: string; receipt: PromptReceipt; at: number; command?: Record<string, unknown>; entryId?: string; legacyUnverified?: true };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const isTerminal = (status: PromptReceipt["status"]) => ["committed", "rejected", "cancelled", "recalled", "handoff"].includes(status);

/** Most acknowledgements concern the just-appended user entry. Read its tail
 * first; oversized/older entries fall back to a streaming read, never a
 * synchronous allocation and parse of the entire transcript on the server. */
async function syncNativeUserEntry(filePath: string, entryId: string): Promise<void> {
  // Windows FlushFileBuffers requires a writable handle. r+ never creates,
  // truncates or changes content; Linux keeps its existing read-only handle.
  const file = await open(filePath, process.platform === "win32" ? "r+" : "r");
  const matches = (line: string) => {
    try {
      const entry = JSON.parse(line);
      return entry.id === entryId && entry.type === "message" && entry.message?.role === "user";
    } catch { return false; }
  };
  try {
    const { size } = await file.stat();
    const start = Math.max(0, size - 64 * 1024);
    const buffer = Buffer.allocUnsafe(size - start);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const lines = buffer.subarray(0, bytesRead).toString("utf8").split("\n");
    if (start > 0) lines.shift(); // never interpret a partial first line
    let found = lines.some(matches);
    if (!found && start > 0) {
      const decoder = new StringDecoder("utf8");
      const chunk = Buffer.allocUnsafe(64 * 1024);
      let position = 0, pendingLine = "";
      while (!found && position < size) {
        const read = await file.read(chunk, 0, Math.min(chunk.length, size - position), position);
        if (!read.bytesRead) break;
        position += read.bytesRead;
        pendingLine += decoder.write(chunk.subarray(0, read.bytesRead));
        let newline: number;
        while ((newline = pendingLine.indexOf("\n")) !== -1) {
          if (matches(pendingLine.slice(0, newline))) { found = true; break; }
          pendingLine = pendingLine.slice(newline + 1);
        }
      }
      if (!found) found = matches(pendingLine + decoder.end());
    }
    if (!found) throw new Error("Prompt has not reached the session file");
    await file.sync();
  } finally { await file.close(); }
}
export function isPromptCoordinationUncertain(error: unknown): boolean {
  if (error instanceof AggregateError) return error.errors.some(isPromptCoordinationUncertain);
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return code === "LOCK_BUSY" || code === "LOCK_STALE_REQUIRES_RECOVERY" || code === "LOCK_OWNERSHIP_LOST";
}

export function validPromptRequestId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9-]{16,80}$/.test(value);
}

/** A private inbox, separate from the SDK transcript. Save before execution;
 * uncertain deliveries are never replayed, expired or erased by a restart. */
export function createPromptDeliveryStore(agentDir: string, options: { privateRoot?: string } = {}) {
  const protectedRoot = options.privateRoot === undefined ? null : openPrivatePromptRoot(agentDir, options.privateRoot);
  const root = protectedRoot?.path ?? join(agentDir, "state", "prompt-deliveries-v1");
  const nativeWindows = process.platform === "win32";
  // New process epoch: previously saved bytes are not automatically certified.
  const proofOwner = { server: digest(root), epoch: randomUUID() };
  const writerProofs = new Map<string, {bytes:string; revision:number}>();
  let proofRevision = 0;
  const records = new Map<string, Map<string, RecordEntry>>();
  const flights = new Map<string, Promise<unknown>>();
  const committing = new Set<string>();
  // A rename followed by a failed directory fsync has an unknown durable
  // outcome. Keep memory aligned with the visible file but never report it as
  // confirmed to callers in this process.
  const uncertainWrites = new Set<string>();
  const verifiedFiles = new Map<string, string>();
  const fileIdentity = (stat: NonNullable<ReturnType<typeof statSync>>) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  const listeners = new Map<string, Set<(requestId: string, receipt: PromptReceipt) => void>>();
  const directory = (sid: string) => join(root, digest(sid));
  const filename = (sid: string, requestId: string) => join(directory(sid), `${digest(requestId)}.json`);
  function session(sid: string) {
    protectedRoot?.check();
    let rows = records.get(sid);
    if (rows) return rows;
    rows = new Map();
    const dir = directory(sid);
    if (existsSync(dir)) for (const file of readdirSync(dir)) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const saved = JSON.parse(readFileSync(join(dir, file), "utf8")) as RecordEntry & { requestId: string };
      if (!validPromptRequestId(saved.requestId) || !saved.receipt || typeof saved.fingerprint !== "string") throw new Error("Invalid saved prompt receipt");
      // Terminal records contain only identity/fingerprint/receipt. Keep these
      // small tombstones so a delayed offline client can never replay a prompt.
      rows.set(saved.requestId, nativeWindows ? { ...saved, legacyUnverified: true } : saved);
    }
    if (nativeWindows) for (const item of windowsStore.rows(dir)) {
      const saved = item.record as RecordEntry;
      if (!validPromptRequestId(item.requestId) || !saved?.receipt || typeof saved.fingerprint !== "string") throw new Error("Invalid saved prompt receipt");
      if (rows.has(item.requestId)) throw new Error("Legacy and native prompt receipt conflict");
      rows.set(item.requestId, saved);
    }
    records.set(sid, rows);
    return rows;
  }
  function ensureDirectory(sid: string): string {
    protectedRoot?.check();
    const dir = directory(sid);
    const firstCreated = mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (firstCreated && process.platform !== "win32") {
      for (let current = dir; ; current = dirname(current)) {
        const d = openSync(dirname(current), "r"); try { fsyncSync(d); } finally { closeSync(d); }
        if (current === firstCreated) break;
      }
    }
    return dir;
  }
  function withSessionLock<T>(sid: string, operation: () => T): T {
    return mutex.withAgentStateLockSync(ensureDirectory(sid), operation) as T;
  }
  async function withSessionLockAsync<T>(sid: string, operation: () => Promise<T>, timeoutMs = 0): Promise<T> {
    // No guessed expiry or automatic owner recovery. Busy/stale is uncertain.
    return mutex.withAgentStateLock(ensureDirectory(sid), operation, { timeoutMs, pollIntervalMs: 15 }) as Promise<T>;
  }
  function persistRecoveryBackup(sid: string, sessionFile: string, content: string): void {
    if (!nativeWindows) throw new Error("Windows recovery backup used on an unsupported platform");
    const header = JSON.parse(content.split("\n", 1)[0]) as {type?: string; id?: string; cwd?: string};
    if (!sid || header.type !== "session" || header.id !== sid || typeof header.cwd !== "string" || !sessionFile.endsWith(`_${sid}.jsonl`)) {
      throw new Error("Session recovery backup identity mismatch");
    }
    withSessionLock(sid, () => windowsStore.backup(directory(sid), sid, sessionFile, content));
  }
  function confirmPublished(sid: string, requestId: string, row: RecordEntry, dir: string): void {
    session(sid).set(requestId, row);
    const id = JSON.stringify([sid, requestId]);
    try {
      // Windows directory durability remains independently unverified.
      if (!nativeWindows) {
        const d = openSync(dir, "r"); try { fsyncSync(d); } finally { closeSync(d); }
        verifiedFiles.set(id, fileIdentity(statSync(filename(sid, requestId))));
      } // Windows publication has already committed through SQLite Win32 VFS.
      uncertainWrites.delete(id);
      if (process.platform !== "win32") {
        const bytes=readFileSync(filename(sid,requestId),"utf8");
        if (JSON.stringify(JSON.parse(bytes))!==JSON.stringify({...row,requestId})) throw new Error("Writer proof readback mismatch");
        writerProofs.set(id,{bytes,revision:++proofRevision});
      }
    } catch (error) {
      uncertainWrites.add(id);
      throw error;
    }
    for (const listener of listeners.get(sid) ?? []) {
      try { listener(requestId, row.receipt); } catch { /* Observers cannot roll back a durable write. */ }
    }
  }
  function save(sid: string, requestId: string, row: RecordEntry) {
    const dir = ensureDirectory(sid);
    if (nativeWindows) {
      try { windowsStore.write(dir, requestId, row, false); }
      catch (error) { uncertainWrites.add(JSON.stringify([sid, requestId])); throw error; }
      confirmPublished(sid, requestId, row, dir);
      return;
    }
    const target = filename(sid, requestId), temp = `${target}.${randomUUID()}.tmp`;
    const fd = openSync(temp, "wx", 0o600);
    try { writeFileSync(fd, JSON.stringify({ ...row, requestId })); fsyncSync(fd); }
    finally { closeSync(fd); }
    try {
      renameSync(temp, target);
    } finally { if (existsSync(temp)) unlinkSync(temp); }
    confirmPublished(sid, requestId, row, dir);
  }
  function claimInitial(sid: string, requestId: string, row: RecordEntry): boolean {
    const dir = ensureDirectory(sid);
    if (nativeWindows) {
      // Never claim over a receipt written by a pre-v2 process.
      if (existsSync(filename(sid, requestId))) return false;
      let inserted: boolean;
      try { inserted = windowsStore.write(dir, requestId, row, true); }
      catch (error) { uncertainWrites.add(JSON.stringify([sid, requestId])); throw error; }
      if (inserted) confirmPublished(sid, requestId, row, dir);
      return inserted;
    }
    const target = filename(sid, requestId), temp = `${target}.${randomUUID()}.tmp`;
    try {
      const fd = openSync(temp, "wx", 0o600);
      try { writeFileSync(fd, JSON.stringify({ ...row, requestId })); fsyncSync(fd); }
      finally { closeSync(fd); }
      try { linkSync(temp, target); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw error; // Unsupported filesystem or unknown publication: no execution.
      }
      confirmPublished(sid, requestId, row, dir);
      return true;
    } finally {
      // Failure to remove this private temp copy cannot revoke an already
      // published claim; it contains the same protected original (mode 0600).
      try { if (existsSync(temp)) unlinkSync(temp); } catch { /* retain diagnostic copy */ }
    }
  }
  function refreshClaim(sid: string, requestId: string): RecordEntry {
    if (nativeWindows) {
      const saved = readFresh(sid, requestId);
      if (!saved) throw new Error("Prompt receipt disappeared after claim");
      return saved;
    }
    const saved = JSON.parse(readFileSync(filename(sid, requestId), "utf8")) as RecordEntry & { requestId?: unknown };
    if (saved.requestId !== requestId || !saved.receipt || typeof saved.fingerprint !== "string") {
      throw new Error("Invalid saved prompt receipt");
    }
    session(sid).set(requestId, saved);
    return saved;
  }
  function readFresh(sid: string, requestId: string, observationOnly = false): RecordEntry | null {
    const rows = session(sid), previous = rows.get(requestId);
    if (nativeWindows) {
      const native = windowsStore.read(directory(sid), requestId) as RecordEntry | null;
      const legacyPath = filename(sid, requestId);
      if (native && existsSync(legacyPath)) throw new Error("Legacy and native prompt receipt conflict");
      let saved = native;
      if (!saved && existsSync(legacyPath)) {
        const legacy = JSON.parse(readFileSync(legacyPath, "utf8")) as RecordEntry & {requestId?: string};
        if (legacy.requestId !== requestId) throw new Error("Invalid saved prompt receipt");
        saved = { ...legacy, legacyUnverified: true };
      }
      if (!saved) {
        if (previous) throw new Error("Prompt receipt disappeared during read");
        return null;
      }
      if (!saved.receipt || typeof saved.fingerprint !== "string") throw new Error("Invalid saved prompt receipt");
      if (committing.has(JSON.stringify([sid, requestId])) && previous?.entryId && !saved.entryId && !isTerminal(saved.receipt.status)) saved.entryId=previous.entryId;
      rows.set(requestId,saved);
      return saved;
    }
    try {
      const target = filename(sid, requestId), id = JSON.stringify([sid, requestId]);
      const fd = openSync(target, process.platform === "win32" && !observationOnly ? "r+" : "r");
      let saved: RecordEntry & { requestId?: unknown };
      try {
        const identity = fileIdentity(fstatSync(fd));
        saved = JSON.parse(readFileSync(fd, "utf8")) as RecordEntry & { requestId?: unknown };
        if (saved.requestId !== requestId || !saved.receipt || typeof saved.fingerprint !== "string") throw new Error("Invalid saved prompt receipt");
        // A different process may have renamed a terminal file before its
        // directory fsync failed. Confirm visible staged or terminal bytes
        // before another client may dispatch or discard the original.
        if ((isTerminal(saved.receipt.status) || saved.receipt.status === "staged") && verifiedFiles.get(id) !== identity) {
          if (process.platform === "win32" && observationOnly) {
            // Listing an inbox must not certify durability or perform a write.
            // Keep uncertain originals visible, but strict mutation/receipt
            // paths still require the unchanged native durability gate.
            uncertainWrites.add(id);
            saved = { ...saved, legacyUnverified: true };
          } else {
            fsyncSync(fd);
            if (process.platform === "win32") throw new Error("Terminal directory durability is unverified on Windows");
            const d = openSync(directory(sid), "r"); try { fsyncSync(d); } finally { closeSync(d); }
            verifiedFiles.set(id, identity);
          }
        }
        if (fileIdentity(statSync(target)) !== identity) throw new Error("Prompt receipt changed during read");
      } finally { closeSync(fd); }
      if (committing.has(id) && previous?.entryId && !saved.entryId && !isTerminal(saved.receipt.status)) {
        saved.entryId = previous.entryId;
      }
      rows.set(requestId, saved);
      return saved;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && !previous) return null;
      throw error;
    }
  }
  const receipt = (sid: string, requestId: string): PromptReceipt => {
    if (uncertainWrites.has(JSON.stringify([sid, requestId]))) return { status: "unconfirmed" };
    try {
      const row = readFresh(sid, requestId);
      return row?.legacyUnverified ? { status: "unconfirmed" } : row?.receipt ?? { status: "unknown" };
    }
    catch { return { status: "unconfirmed" }; }
  };
  async function commit(sid: string, requestId: string, evidence: { sessionFile: string; entryId: string } | { handled: true }) {
    const id = JSON.stringify([sid, requestId]);
    committing.add(id);
    try {
      await withSessionLockAsync(sid, async () => {
        const row = readFresh(sid, requestId);
        if (row?.legacyUnverified) throw new Error("Legacy prompt receipt requires manual review");
        if (!row || isTerminal(row.receipt.status) || row.receipt.status === "staged") return;
        if (uncertainWrites.has(id)) throw new Error("Prompt durability is unconfirmed");
        let entryId: string | undefined;
        if ("entryId" in evidence) {
          entryId = evidence.entryId;
          row.entryId = entryId;
          // Retain the cross-process session lock until the native entry's
          // fsync has completed; Stop/handoff cannot cross this boundary.
          await syncNativeUserEntry(evidence.sessionFile, entryId);
        }
        save(sid, requestId, { fingerprint: row.fingerprint, at: row.at, receipt: { status: "committed", ...(entryId ? { entryId } : {}) } });
      }, 5000);
    } finally { committing.delete(id); }
  }
  function requireConfirmedMutation(sid: string, requestId: string): void {
    if (uncertainWrites.has(JSON.stringify([sid, requestId]))) throw new Error("Prompt durability is unconfirmed");
    if ((protectedRoot || nativeWindows) && readFresh(sid, requestId)?.legacyUnverified) throw new Error("Legacy prompt receipt requires manual review");
  }
  function accept(sid: string, requestId: string) {
    withSessionLock(sid, () => {
      requireConfirmedMutation(sid, requestId);
      const row = readFresh(sid, requestId);
      if (row?.receipt.status === "pending") save(sid, requestId, { ...row, receipt: { status: "accepted" } });
    });
  }
  function unconfirmed(sid: string, requestId: string) {
    withSessionLock(sid, () => {
      requireConfirmedMutation(sid, requestId);
      const row = readFresh(sid, requestId);
      if (!row || isTerminal(row.receipt.status)) return;
      save(sid, requestId, { ...row, receipt: { status: "unconfirmed" } });
    });
  }
  function cancelLocked(sid: string, requestId: string): boolean {
    requireConfirmedMutation(sid, requestId);
    const row = readFresh(sid, requestId);
    if (!row || isTerminal(row.receipt.status)) return false;
    save(sid, requestId, { fingerprint: row.fingerprint, at: row.at, receipt: { status: "cancelled" } });
    return true;
  }
  function cancel(sid: string, requestId: string) {
    withSessionLock(sid, () => cancelLocked(sid, requestId));
  }
  function refreshSessionForRead(sid: string): Map<string, RecordEntry> {
    const previous = records.get(sid);
    records.delete(sid);
    let latest: Map<string, RecordEntry>;
    try {
      latest = session(sid);
      // Records are never silently deleted by this store. A disappearance is
      // unknown, not an empty authoritative inbox.
      if (previous && [...previous.keys()].some((key) => !latest.has(key))) throw new Error("Prompt receipt disappeared during refresh");
      for (const [requestId, prior] of previous ?? []) {
        const current = latest.get(requestId);
        if (current && committing.has(JSON.stringify([sid, requestId])) && prior.entryId && !current.entryId
          && prior.fingerprint === current.fingerprint && !isTerminal(current.receipt.status)) current.entryId = prior.entryId;
      }
      for (const requestId of latest.keys()) readFresh(sid, requestId, true);
    } catch (error) {
      if (previous) records.set(sid, previous); else records.delete(sid);
      throw error;
    }
    return latest;
  }
  function pending(sid: string): PendingPromptSubmission[] {
    return [...refreshSessionForRead(sid)].flatMap<PendingPromptSubmission>(([requestId, row]) => row.command && (!isTerminal(row.receipt.status) || row.receipt.status === "recalled")
      ? [{ requestId, sessionId: sid, message: String(row.command.message ?? ""),
        images: row.command.images as PendingPromptSubmission["images"], createdAt: row.at,
        ...(row.receipt.status === "recalled" && row.receipt.reason ? { recoveryReason: row.receipt.reason } : {}),
        status: row.legacyUnverified ? "unconfirmed" as const : row.receipt.status === "recalled" ? "recalled" as const : row.receipt.status === "accepted" ? "accepted" as const : row.receipt.status === "unconfirmed" ? "unconfirmed" as const : row.receipt.status === "staged" ? "staged" as const : "sending" as const,
        ...(row.command.streamingBehavior === "steer" || row.command.streamingBehavior === "followUp" ? { streamingBehavior: row.command.streamingBehavior } : {}),
      }] : []).sort((a, b) => a.createdAt - b.createdAt);
  }
  function recallLocked(sid: string, requestId: string, reason?: "runtime_exit"): boolean {
    requireConfirmedMutation(sid, requestId);
    const row = readFresh(sid, requestId);
    if (!row || isTerminal(row.receipt.status)) return false;
    save(sid, requestId, { ...row, receipt: { status: "recalled", ...(reason ? { reason } : {}) } });
    return true;
  }
  function recall(sid: string, requestId: string, reason?: "runtime_exit") {
    withSessionLock(sid, () => recallLocked(sid, requestId, reason));
  }
  /** A dead SDK queue cannot progress. Transfer its original to the existing
   * recall/durable-draft handshake, never back to execute(). Flight and fsync
   * ownership cover admission and the gap before the native user receipt.
   * No age timeout: even an old live request retains its owner. */
  function recoverInterrupted(sid: string, isActive: (requestId: string) => boolean) {
    // Internal primitive only: the caller must hold an independently verified
    // cross-process owner/Stop fence. An idle local wrapper is NOT that fence.
    // Serialize re-read, eligibility and recall with native commit/admission.
    // Pending/unconfirmed have no proof of non-consumption and remain intact.
    return withSessionLock(sid, () => {
      refreshSessionForRead(sid);
      for (const [requestId] of session(sid)) {
        const row = readFresh(sid, requestId);
        if (!row || row.legacyUnverified || row.receipt.status !== "accepted"
          || row.entryId || !["steer", "followUp"].includes(String(row.command?.streamingBehavior))) continue;
        const id = JSON.stringify([sid, requestId]);
        if (uncertainWrites.has(id) || flights.has(id) || committing.has(id) || isActive(requestId)) continue;
        recallLocked(sid, requestId, "runtime_exit");
      }
    });
  }
  function acknowledgeRecall(sid: string, requestId: string) {
    withSessionLock(sid, () => {
      requireConfirmedMutation(sid, requestId);
      const row = readFresh(sid, requestId);
      if (row?.receipt.status !== "recalled") return;
      save(sid, requestId, { fingerprint: row.fingerprint, at: row.at, receipt: { status: "cancelled" } });
    });
  }
  function stage(sid: string, requestId: string, command: Record<string, unknown>): PromptReceipt {
    if (!sid || !validPromptRequestId(requestId) || command.type !== "prompt") throw new Error("Invalid staged prompt");
    const fingerprint = digest(JSON.stringify([command.message, command.images ?? [], command.streamingBehavior ?? null, command.toolNames ?? null]));
    return withSessionLock(sid, () => {
      refreshSessionForRead(sid);
      const prior = readFresh(sid, requestId);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new Error("Prompt request ID already belongs to another submission");
        if (prior.legacyUnverified) return { status: "unconfirmed" };
        requireConfirmedMutation(sid, requestId);
        return prior.receipt;
      }
      if ([...session(sid).values()].filter(row => row.command).length >= 512) throw new Error("Too many pending prompts; submission was not sent");
      const row: RecordEntry = { fingerprint, receipt: { status: "staged" }, at: Date.now(), command };
      if (!claimInitial(sid, requestId, row)) {
        const existing = refreshClaim(sid, requestId);
        if (existing.fingerprint !== fingerprint) throw new Error("Prompt request ID already belongs to another submission");
        if (existing.legacyUnverified) return { status: "unconfirmed" };
        requireConfirmedMutation(sid, requestId);
        return existing.receipt;
      }
      return row.receipt;
    });
  }
  function recallStaged(sid: string, requestId: string): PromptReceipt {
    if (!sid || !validPromptRequestId(requestId)) throw new Error("Invalid staged prompt");
    return withSessionLock(sid, () => {
      requireConfirmedMutation(sid, requestId);
      const row = readFresh(sid, requestId);
      if (!row) return { status: "unknown" };
      if (row.receipt.status !== "staged") return row.receipt;
      const recalled: RecordEntry = { ...row, receipt: { status: "recalled" } };
      save(sid, requestId, recalled);
      return recalled.receipt;
    });
  }
  function run(sid: string, requestId: string, command: Record<string, unknown>, execute: () => Promise<unknown>): Promise<unknown> {
    const fingerprint = digest(JSON.stringify([command.message, command.images ?? [], command.streamingBehavior ?? null, command.toolNames ?? null]));
    const id = JSON.stringify([sid, requestId]);
    const claim = (): RecordEntry | null => {
      refreshSessionForRead(sid);
      const prior = readFresh(sid, requestId);
      if (prior?.legacyUnverified) return prior;
      if (prior?.receipt.status === "staged") {
        if (prior.fingerprint !== fingerprint) throw new Error("Prompt request ID already belongs to another submission");
        requireConfirmedMutation(sid, requestId);
        save(sid, requestId, { ...prior, receipt: { status: "pending" } });
        return null;
      }
      if (prior) return prior;
      if ([...session(sid).values()].filter(row => row.command).length >= 512) throw new Error("Too many pending prompts; submission was not sent");
      const row: RecordEntry = { fingerprint, receipt: { status: "pending" }, at: Date.now(), command };
      // Exclusive publication is retained as a second fence against older
      // processes that do not participate in the session lock protocol.
      if (!claimInitial(sid, requestId, row)) return refreshClaim(sid, requestId);
      return null;
    };
    const dispatch = (existing: RecordEntry | null): Promise<unknown> => {
    if (existing) {
      if (existing.fingerprint !== fingerprint) return Promise.reject(new Error("Prompt request ID already belongs to another submission"));
      if (existing.legacyUnverified) return Promise.resolve(null);
      if (flights.has(id)) return flights.get(id)!;
      // HTTP retries acknowledge the durable admission, never execute again.
      if (existing.receipt.status === "rejected") return Promise.reject(new Error(existing.receipt.error));
      return Promise.resolve(null);
    }
    const result = Promise.resolve().then(execute).then(async value => {
      await withSessionLockAsync(sid, async () => {
        requireConfirmedMutation(sid, requestId);
        const latest = readFresh(sid, requestId);
        if (latest?.receipt.status === "pending") save(sid, requestId, { ...latest, receipt: { status: "accepted" } });
      }, 5000);
      return value;
    }, async error => {
      await withSessionLockAsync(sid, async () => {
        requireConfirmedMutation(sid, requestId);
        const latest = readFresh(sid, requestId);
        if (!latest || isTerminal(latest.receipt.status)) return;
        const uncertain = error && typeof error === "object" && "deliveryUncertain" in error && error.deliveryUncertain === true;
        save(sid, requestId, uncertain
          ? { ...latest, receipt: { status: "unconfirmed" } }
          : { ...latest, receipt: { status: "rejected", error: error instanceof Error ? error.message : String(error) }, command: undefined });
      }, 5000);
      throw error;
    }).finally(() => { flights.delete(id); });
    flights.set(id, result);
    return result;
    };
    try {
      return dispatch(withSessionLock(sid, claim));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "LOCK_BUSY") throw error;
      return withSessionLockAsync(sid, async () => claim(), 5000).then(dispatch);
    }
  }
  function verifyHandoffCandidate(
    sid: string,
    requestId: string,
    expected: ExpectedPromptContent,
    allowedStatuses: ReadonlySet<PromptReceipt["status"]>,
  ): RecordEntry {
    if (!validPromptRequestId(requestId)) throw new Error("Invalid prompt request ID");
    const row = readFresh(sid, requestId);
    if (!row) throw new Error(`Prompt submission not found: ${requestId}`);
    if (row.legacyUnverified) throw new Error("Legacy prompt receipt requires manual review");
    const id = JSON.stringify([sid, requestId]);
    if (uncertainWrites.has(id)) throw new Error("Prompt durability is unconfirmed");
    if (committing.has(id)) throw new Error("Prompt is currently committing");
    if (!allowedStatuses.has(row.receipt.status)) throw new Error(`Prompt cannot be handed off: current status is ${row.receipt.status}`);
    if (!row.command) throw new Error("Prompt has no command payload");
    if (row.command.streamingBehavior !== "followUp") throw new Error("Only followUp prompts can be handed off");
    const actualMessage = String(row.command.message ?? "");
    if (actualMessage !== expected.message) throw new Error("Expected prompt message does not match");
    const actualImages = (Array.isArray(row.command.images) ? row.command.images : []) as Array<{ data: string; mimeType: string }>;
    const expectedImages = expected.images ?? [];
    if (actualImages.length !== expectedImages.length) throw new Error("Expected prompt images length does not match");
    for (let i = 0; i < actualImages.length; i++) {
      const act = actualImages[i];
      const exp = expectedImages[i];
      if (!act || !exp || act.data !== exp.data || act.mimeType !== exp.mimeType) {
        throw new Error("Expected prompt images do not match");
      }
    }
    return row;
  }
  function handoffLocked(sid: string, requestId: string, expected: ExpectedPromptContent): void {
    const row = verifyHandoffCandidate(sid, requestId, expected, new Set(["accepted"]));
    save(sid, requestId, { ...row, receipt: { status: "handoff" } });
  }
  function handoff(sid: string, requestId: string, expected: ExpectedPromptContent): void {
    if (committing.has(JSON.stringify([sid, requestId]))) throw new Error("Prompt is currently committing");
    withSessionLock(sid, () => handoffLocked(sid, requestId, expected));
  }
  function queueTransaction<T>(sid: string, operation: (tx: PromptQueueTransaction) => T): T {
    return withSessionLock(sid, () => operation({
      assertMutable: (id, expected) => {
        requireConfirmedMutation(sid, id);
        const row = readFresh(sid, id);
        if (!row?.command || isTerminal(row.receipt.status) || row.receipt.status === "unconfirmed" || row.receipt.status === "staged") {
          throw new Error("Queue receipt is unavailable or not safely mutable");
        }
        const images = Array.isArray(row.command.images) ? row.command.images as Array<{ data: string; mimeType: string }> : [];
        const expectedImages = expected.images ?? [];
        if (String(row.command.message ?? "") !== expected.message || images.length !== expectedImages.length
          || images.some((image, i) => image?.data !== expectedImages[i]?.data || image?.mimeType !== expectedImages[i]?.mimeType)) {
          throw new Error("Queue payload does not match the retained original");
        }
      },
      cancel: (id) => cancelLocked(sid, id),
      recall: (id) => recallLocked(sid, id),
      handoff: (id, expected) => handoffLocked(sid, id, expected),
    }));
  }
  function handoffPayload(sid: string, requestId: string, expected: ExpectedPromptContent): PromptHandoffPayload {
    const row = verifyHandoffCandidate(sid, requestId, expected, new Set(["accepted", "handoff"]));
    return {
      requestId,
      sessionId: sid,
      message: String(row.command!.message ?? ""),
      images: Array.isArray(row.command!.images)
        ? (row.command!.images as Array<{ data: string; mimeType: string }>).map((img) => ({ data: img.data, mimeType: img.mimeType }))
        : undefined,
      streamingBehavior: "followUp",
    };
  }
  const isCommitting = (sid: string, requestId: string) => committing.has(JSON.stringify([sid, requestId]));
  const entryIds = (sid: string): Record<string, string> => Object.fromEntries([...refreshSessionForRead(sid)].flatMap(([requestId, row]) => {
    if (row.legacyUnverified) return [];
    const entryId = row.receipt.status === "committed" ? row.receipt.entryId : row.entryId;
    return entryId && !["cancelled", "recalled", "rejected", "handoff"].includes(row.receipt.status) ? [[requestId, entryId]] : [];
  }));
  // Presentation observation only. Never certifies durability, authorizes a
  // retry, or removes a client/server backup. Native history must corroborate
  // the exact user entry and content before the UI may suppress a queue row.
  const observedEntryIds = (sid: string): Record<string, string> => Object.fromEntries(
    [...refreshSessionForRead(sid)].flatMap(([requestId, row]) =>
      row.receipt.status === "committed" && row.receipt.entryId
        ? [[requestId, row.receipt.entryId]] : []));
  function subscribe(sid: string, listener: (requestId: string, receipt: PromptReceipt) => void) {
    let group = listeners.get(sid);
    if (!group) listeners.set(sid, group = new Set());
    group.add(listener);
    return () => { group.delete(listener); if (!group.size) listeners.delete(sid); };
  }
  function proofSnapshot(sid:string,requestId:string) {
    if(typeof sid!=="string"||!sid.trim()||!validPromptRequestId(requestId))return null;
    const id=JSON.stringify([sid,requestId]),cert=writerProofs.get(id);
    if(!cert||uncertainWrites.has(id))return null;
    try {
      const bytes=readFileSync(filename(sid,requestId),"utf8");if(bytes!==cert.bytes)return null;
      const row=JSON.parse(bytes),c=row.command;
      if(row.requestId!==requestId||!c||typeof c.message!=="string"||!['staged','pending','accepted','unconfirmed'].includes(row.receipt?.status))return null;
      if(c.images!==undefined&&(!Array.isArray(c.images)||!c.images.every((i:any)=>i&&typeof i.data==='string'&&typeof i.mimeType==='string')))return null;
      if(c.streamingBehavior!==undefined&&!['steer','followUp'].includes(c.streamingBehavior))return null;
      if(c.toolNames!==undefined&&(!Array.isArray(c.toolNames)||!c.toolNames.every((v:any)=>typeof v==='string')))return null;
      const hash=digest(JSON.stringify([c.message,c.images??[],c.streamingBehavior??null,c.toolNames??null]));
      if(hash!==row.fingerprint)return null;
      return {v:1,...proofOwner,session:sid,id:requestId,hash,rev:cert.revision,status:row.receipt.status};
    }catch{return null;}
  }
  return { proofSnapshot, persistRecoveryBackup, stage, recallStaged, run, receipt, commit, accept, isCommitting, unconfirmed, cancel, recall, acknowledgeRecall, pending, entryIds, observedEntryIds, subscribe, recoverInterrupted, handoff, handoffPayload, queueTransaction };
}
const key = Symbol.for("pi-web:durable-prompt-delivery-v1");
const registry = globalThis as typeof globalThis & { [key]?: ReturnType<typeof createPromptDeliveryStore> };
function store() { return registry[key] ??= createPromptDeliveryStore(getAgentDir(), { privateRoot: process.env.PI_WEB_PROMPT_STATE_DIR }); }
export const withPromptQueueTransaction = <T>(sid: string, operation: (tx: PromptQueueTransaction) => T): T => store().queueTransaction(sid, operation);
export const getPromptReceipt = (sid: string, requestId: string) => store().receipt(sid, requestId);
export const getPromptEntryIds = (sid: string) => store().entryIds(sid);
export const isPromptDeliveryCommitting = (sid: string, requestId: string) => store().isCommitting(sid, requestId);
export const getUncommittedPromptSubmissions = (sid: string) => store().pending(sid);
export const acceptPromptDelivery = (sid: string, requestId: string) => store().accept(sid, requestId);
export const markPromptDeliveryUnconfirmed = (sid: string, requestId: string) => store().unconfirmed(sid, requestId);
export const cancelPromptDelivery = (sid: string, requestId: string) => store().cancel(sid, requestId);
export const recallPromptDelivery = (sid: string, requestId: string) => store().recall(sid, requestId);
export const acknowledgeRecalledPromptDelivery = (sid: string, requestId: string) => store().acknowledgeRecall(sid, requestId);
export const handoffPromptDelivery = (sid: string, requestId: string, expected: ExpectedPromptContent) => store().handoff(sid, requestId, expected);
export const getPromptDeliveryHandoffPayload = (sid: string, requestId: string, expected: ExpectedPromptContent) => store().handoffPayload(sid, requestId, expected);
export const commitPromptDelivery = (sid: string, requestId: string, evidence: Parameters<ReturnType<typeof createPromptDeliveryStore>["commit"]>[2]) => store().commit(sid, requestId, evidence);
export const recallStagedPromptDelivery = (sid: string, requestId: string) => store().recallStaged(sid, requestId);
export const stagePromptDelivery = (sid: string, requestId: string, command: Record<string, unknown>) => store().stage(sid, requestId, command);
export const runPromptDelivery = (sid: string, requestId: string, command: Record<string, unknown>, execute: () => Promise<unknown>) => store().run(sid, requestId, command, execute);

export const subscribePromptDeliveries = (sid: string, listener: (requestId: string, receipt: PromptReceipt) => void) => store().subscribe(sid, listener);

export const recoverInterruptedPiPrompts = (sid: string, isActive: (requestId: string) => boolean) => store().recoverInterrupted(sid, isActive);

export const getObservedPromptEntryIds = (sid: string) => store().observedEntryIds(sid);

/** Windows-only durable recovery evidence; never restores or dispatches a session. */
export const persistPromptRecoveryBackup = (sid: string, sessionFile: string, content: string) => store().persistRecoveryBackup(sid, sessionFile, content);

export const getPromptOwnershipProof = (sid:string,id:string) => store().proofSnapshot(sid,id);
