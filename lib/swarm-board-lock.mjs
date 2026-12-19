import { randomUUID } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, resolve } from "node:path";

/**
 * Single authoritative Swarm board validation & redaction constants shared
 * across Next.js (`lib/swarm-board-store.ts`) and the durable worker
 * (`lib/swarm-durable-tools-core.mjs`).
 */
export const SWARM_SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
export const SWARM_SAFE_WORKER_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const SWARM_SECRET_TOKEN_RE =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|sk-(?:proj-)?[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._~+/-]{12,}|AIza[0-9A-Za-z_-]{20,})\b/gi;
export const SWARM_SENSITIVE_PATH_RE =
  /(?:file:\/\/\/?|(?<![\w.-]))(?:\/(?:Users|home|root|tmp|private|volume\d+|workspace|var|etc|opt|mnt|srv|usr|app|data)\/[^\s"'`<>|]+|[A-Za-z]:[\\/][^\s"'`<>|]+)/g;
export const SWARM_MAX_WORKERS_LIMIT = 12;

const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_LOCK_STALE_MS = 10_000;
const REENTRANT_LOCKS_KEY = Symbol.for("pi-web:swarm-board-reentrant-locks-v1");

function getReentrantLocks() {
  const store = globalThis;
  let map = store[REENTRANT_LOCKS_KEY];
  if (!(map instanceof Map)) {
    map = new Map();
    store[REENTRANT_LOCKS_KEY] = map;
  }
  return map;
}

function sleepSync(ms) {
  const buf = new SharedArrayBuffer(4);
  const arr = new Int32Array(buf);
  Atomics.wait(arr, 0, 0, Math.max(1, ms));
}

function readLockToken(lockPath) {
  try {
    const parsed = JSON.parse(readFileSync(lockPath, "utf8"));
    return typeof parsed?.token === "string" ? parsed.token : null;
  } catch {
    return null;
  }
}

/**
 * Cross-process advisory lock for a Swarm board JSON file (`<filePath>.lock`)
 * with same-process re-entrancy and owner-token verification on release.
 *
 * Shared by both `lib/swarm-board-store.ts` (Next.js server) and
 * `lib/swarm-durable-tools-core.mjs` (durable sidecar worker) so concurrent
 * read-modify-write mutations across processes never overwrite each other.
 */
export function withBoardLockSync(filePath, fn, options = {}) {
  const normalizedFilePath = resolve(filePath);
  const lockPath = `${normalizedFilePath}.lock`;
  const reentrant = getReentrantLocks();
  const held = reentrant.get(lockPath);
  if (held && held.depth > 0) {
    held.depth += 1;
    try {
      return fn();
    } finally {
      held.depth -= 1;
    }
  }

  mkdirSync(dirname(normalizedFilePath), { recursive: true, mode: 0o700 });
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_LOCK_TIMEOUT_MS;
  const staleMs =
    typeof options.staleMs === "number" && Number.isFinite(options.staleMs) && options.staleMs > 0
      ? options.staleMs
      : DEFAULT_LOCK_STALE_MS;

  const token = randomUUID();
  const deadline = Date.now() + timeoutMs;
  let acquired = false;

  while (!acquired) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() }), "utf8");
      } finally {
        closeSync(fd);
      }
      acquired = true;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock removed concurrently
      }
      if (Date.now() >= deadline) {
        throw new Error(`Swarm 看板锁等待超时：${basename(normalizedFilePath)}`);
      }
      sleepSync(10);
    }
  }

  reentrant.set(lockPath, { depth: 1, token });
  try {
    return fn();
  } finally {
    reentrant.delete(lockPath);
    try {
      // Only unlink if we still own the lock file (guards against stale-reclaim races).
      const currentToken = readLockToken(lockPath);
      if (currentToken === null || currentToken === token) {
        unlinkSync(lockPath);
      }
    } catch {
      // Already removed or inaccessible.
    }
  }
}
