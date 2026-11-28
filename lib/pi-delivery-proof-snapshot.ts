import { SessionManager, type FileEntry } from "@earendil-works/pi-coding-agent";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { getSessionFileFingerprint } from "./session-reader";

type Entry = { id?: string; type?: string; message?: unknown };
export type PiDeliverySnapshot = { sessionId: string; entries: Entry[]; branch: Entry[] };
type Cached = { fingerprint: string; bytes: number; snapshot: PiDeliverySnapshot };
const cache = new Map<string, Cached>();
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_FILE_BYTES = 128 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 12;

function compactProofEntry(entry: Entry): Entry {
  if (
    entry.type === "message"
    && entry.message
    && typeof entry.message === "object"
    && (entry.message as { role?: unknown }).role === "user"
  ) {
    return { id: entry.id, type: entry.type, message: entry.message };
  }
  return { id: entry.id, type: entry.type };
}

/** Read proof evidence without SessionManager.open, which may rewrite old
 * sessions or append a newline while supposedly checking a receipt. */
export function readPiDeliverySnapshot(filePath: string): PiDeliverySnapshot {
  const expected = getSessionFileFingerprint(filePath);
  if (!expected) throw new Error("Session proof file unavailable");
  const saved = cache.get(filePath);
  if (saved?.fingerprint === expected) {
    cache.delete(filePath); cache.set(filePath, saved);
    return saved.snapshot;
  }
  cache.delete(filePath);
  const fd = openSync(filePath, "r");
  const entries: FileEntry[] = [];
  try {
    const before = fstatSync(fd);
    const fingerprint = (s: typeof before) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
    if (!before.isFile() || fingerprint(before) !== expected) throw new Error("Session proof file changed");
    const decoder = new StringDecoder("utf8");
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let pending = "", position = 0;
    const accept = (line: string) => {
      if (!line.trim()) return;
      let value: unknown;
      try { value = JSON.parse(line); } catch { throw new Error("Invalid session proof entry"); }
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid session proof entry");
      entries.push(value as FileEntry);
    };
    while (position < before.size) {
      const count = readSync(fd, chunk, 0, Math.min(chunk.length, before.size - position), position);
      if (!count) throw new Error("Session proof file changed");
      position += count;
      pending += decoder.write(chunk.subarray(0, count));
      let start = 0, end: number;
      while ((end = pending.indexOf("\n", start)) !== -1) {
        accept(pending.slice(start, end));
        start = end + 1;
      }
      pending = pending.slice(start);
    }
    accept(pending + decoder.end());
    if (fingerprint(fstatSync(fd)) !== expected || getSessionFileFingerprint(filePath) !== expected) throw new Error("Session proof file changed");
    const header = entries[0];
    if (!header || header.type !== "session" || typeof header.id !== "string" || !header.id) throw new Error("Invalid session proof header");
    const manager = SessionManager.inMemory(typeof header.cwd === "string" ? header.cwd : process.cwd(), undefined, entries);
    const snapshot = {
      sessionId: manager.getSessionId(),
      entries: (manager.getEntries() as Entry[]).map(compactProofEntry),
      branch: (manager.getBranch() as Entry[]).map(compactProofEntry),
    };
    if (before.size <= MAX_FILE_BYTES) {
      const approxBytes = Buffer.byteLength(JSON.stringify(snapshot), "utf8");
      cache.set(filePath, { fingerprint: expected, bytes: approxBytes, snapshot });
      let total = [...cache.values()].reduce((sum, item) => sum + item.bytes, 0);
      while (cache.size > MAX_CACHE_ENTRIES || total > MAX_CACHE_BYTES) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        total -= cache.get(oldest)!.bytes;
        cache.delete(oldest);
      }
    }
    return snapshot;
  } finally { closeSync(fd); }
}
