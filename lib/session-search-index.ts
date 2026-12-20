import { chmodSync, createReadStream, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SessionInfo } from "./types";

type SqliteStatement = ReturnType<DatabaseSync["prepare"]>;

export interface SessionSearchIndexMessage {
  seq: number;
  entryId?: string;
  /** Original content-block indexes and their text lengths, used to preserve blockIndex. */
  blocks: Array<{ blockIndex: number; length: number }>;
  text: string;
  byteEnd: number;
}

export interface SessionSearchIndexFileStat {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino?: number;
  dev?: number;
  oversized?: boolean;
}

export function isSameSessionSearchIndexFileStat(
  a: SessionSearchIndexFileStat,
  b: SessionSearchIndexFileStat,
): boolean {
  return (
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs &&
    (a.ino ?? 0) === (b.ino ?? 0) &&
    (a.dev ?? 0) === (b.dev ?? 0)
  );
}

export interface SessionSearchIndexReadCounters {
  jsonParseCalls: number;
  preFilterSkips: number;
  rawNeedleSkips: number;
}

export interface SessionSearchIndexFileResult extends SessionSearchIndexReadCounters {
  fresh: boolean;
  messages?: SessionSearchIndexMessage[];
  readError?: boolean;
  fallbackToStreaming?: boolean;
  oversizedLine?: boolean;
  abortedReason?: "time_limit" | "search_interrupted";
}

export interface SessionSearchIndexStore {
  getFileStat(filePath: string): SessionSearchIndexFileStat | null;
  indexFile(
    filePath: string,
    fileStat: SessionSearchIndexFileStat,
    options?: { deadline?: number; signal?: AbortSignal; requestSignal?: AbortSignal },
  ): Promise<SessionSearchIndexFileResult>;
  loadMessages(filePath: string): SessionSearchIndexMessage[];
  hasAnyFiles(): boolean;
  pruneToPaths(keepPaths: Iterable<string>): { files: number; messages: number };
}

interface StoreState {
  path: string;
  db: DatabaseSync;
  stmts: {
    getFile: SqliteStatement;
    upsertFile: SqliteStatement;
    deleteFile: SqliteStatement;
    deleteMessages: SqliteStatement;
    insertMessage: SqliteStatement;
    selectMessages: SqliteStatement;
    hasAnyFile: SqliteStatement;
    listPaths: SqliteStatement;
  };
  store: SessionSearchIndexStore;
}

const MAX_INDEX_LINE_BYTES = 32 * 1024 * 1024;
const STREAM_HIGH_WATER_BYTES = 1024 * 1024;
const SCHEMA_VERSION = 2;

let openStore: StoreState | null = null;

function resolveAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}

function defaultSessionsRoot(): string {
  return resolve(process.env.PI_WEB_SESSION_SEARCH_SESSIONS_DIR?.trim() || join(resolveAgentDir(), "sessions"));
}

export function getSessionSearchIndexPath(): string {
  const envPath = process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH?.trim();
  if (envPath) return envPath === ":memory:" ? ":memory:" : resolve(envPath);
  return join(resolveAgentDir(), "state", "session-search-index.sqlite");
}

/**
 * The persistent index is used for managed session-store paths (all real API
 * searches), and for explicit index-path overrides used by staging/tests.
 * Arbitrary temporary fixture paths keep the legacy streaming scanner so
 * existing contract tests and ad-hoc calls do not touch persistent state.
 */
export function shouldUseSessionSearchIndex(sessions: readonly SessionInfo[]): boolean {
  if (process.env.PI_WEB_SESSION_SEARCH_INDEX_DISABLED === "1") return false;
  const candidates = sessions.filter((session) => !session.transient && session.path);
  if (candidates.length === 0) return false;
  if (process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH?.trim()) return true;
  const root = defaultSessionsRoot();
  return candidates.every((session) => {
    const filePath = resolve(session.path);
    return filePath === root || filePath.startsWith(root + sep);
  });
}

function createSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_search_files (
      path TEXT PRIMARY KEY,
      size INTEGER NOT NULL,
      mtime_ms REAL NOT NULL,
      ctime_ms REAL NOT NULL,
      ino INTEGER NOT NULL DEFAULT 0,
      dev INTEGER NOT NULL DEFAULT 0,
      bytes INTEGER NOT NULL,
      oversized INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS session_search_messages (
      path TEXT NOT NULL,
      seq INTEGER NOT NULL,
      entry_id TEXT,
      block_layout TEXT NOT NULL,
      text TEXT NOT NULL,
      byte_start INTEGER NOT NULL,
      byte_end INTEGER NOT NULL,
      PRIMARY KEY (path, seq)
    ) WITHOUT ROWID;
  `);
}

function schemaHasRequiredColumns(db: DatabaseSync): boolean {
  try {
    const fileCols = new Set(
      (db.prepare("PRAGMA table_info(session_search_files)").all() as Array<{ name?: unknown }>)
        .map((row) => String(row.name ?? "")),
    );
    const msgCols = new Set(
      (db.prepare("PRAGMA table_info(session_search_messages)").all() as Array<{ name?: unknown }>)
        .map((row) => String(row.name ?? "")),
    );
    return ["path", "size", "mtime_ms", "ctime_ms", "ino", "dev", "bytes", "oversized"].every((name) => fileCols.has(name))
      && ["path", "seq", "entry_id", "block_layout", "text", "byte_start", "byte_end"].every((name) => msgCols.has(name));
  } catch {
    return false;
  }
}

function initializeSchema(db: DatabaseSync): void {
  const versionRow = db.prepare("PRAGMA user_version").get() as { user_version?: unknown } | undefined;
  const version = typeof versionRow?.user_version === "number" ? versionRow.user_version : 0;
  if (version !== SCHEMA_VERSION || !schemaHasRequiredColumns(db)) {
    // Derived cache only: older/incompatible schemas are rebuilt and repopulated.
    db.exec("DROP TABLE IF EXISTS session_search_messages; DROP TABLE IF EXISTS session_search_files;");
    createSchema(db);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }
}

function normalizeStatInteger(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
}

function openDatabaseStore(indexPath: string): StoreState {
  if (indexPath !== ":memory:") {
    mkdirSync(dirname(indexPath), { recursive: true });
  }
  const db = new DatabaseSync(indexPath);
  try {
    // Keep temp sorting in memory (no /tmp files) and keep rollback journal next
    // to the persistent index file. Writes happen only for changed session files.
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA temp_store = MEMORY");
    db.exec("PRAGMA journal_mode = DELETE");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("PRAGMA cache_size = -8000");
    initializeSchema(db);
    if (indexPath !== ":memory:") {
      try { chmodSync(indexPath, 0o600); } catch { /* best-effort on platforms without chmod */ }
    }

    const stmts = {
      getFile: db.prepare(
        "SELECT size, mtime_ms, ctime_ms, ino, dev, oversized FROM session_search_files WHERE path = ?",
      ),
      upsertFile: db.prepare(
        "INSERT INTO session_search_files(path, size, mtime_ms, ctime_ms, ino, dev, bytes, oversized) "
        + "VALUES(?, ?, ?, ?, ?, ?, ?, ?) "
        + "ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, "
        + "ctime_ms = excluded.ctime_ms, ino = excluded.ino, dev = excluded.dev, "
        + "bytes = excluded.bytes, oversized = excluded.oversized",
      ),
      deleteFile: db.prepare("DELETE FROM session_search_files WHERE path = ?"),
      deleteMessages: db.prepare("DELETE FROM session_search_messages WHERE path = ?"),
      insertMessage: db.prepare(
        "INSERT INTO session_search_messages(path, seq, entry_id, block_layout, text, byte_start, byte_end) VALUES(?, ?, ?, ?, ?, ?, ?)",
      ),
      selectMessages: db.prepare(
        "SELECT seq, entry_id, block_layout, text, byte_end FROM session_search_messages WHERE path = ? ORDER BY seq",
      ),
      hasAnyFile: db.prepare("SELECT 1 AS present FROM session_search_files LIMIT 1"),
      listPaths: db.prepare(
        "SELECT path FROM session_search_files UNION SELECT DISTINCT path FROM session_search_messages",
      ),
    };

    const state: StoreState = {
      path: indexPath,
      db,
      stmts,
      store: {
        getFileStat(filePath: string): SessionSearchIndexFileStat | null {
          const row = stmts.getFile.get(filePath) as
            | { size?: unknown; mtime_ms?: unknown; ctime_ms?: unknown; ino?: unknown; dev?: unknown; oversized?: unknown }
            | undefined;
          if (!row || typeof row.size !== "number" || typeof row.mtime_ms !== "number" || typeof row.ctime_ms !== "number") {
            return null;
          }
          return {
            size: row.size,
            mtimeMs: row.mtime_ms,
            ctimeMs: row.ctime_ms,
            ino: normalizeStatInteger(row.ino),
            dev: normalizeStatInteger(row.dev),
            oversized: row.oversized === 1,
          };
        },
        indexFile(filePath, fileStat, options = {}) {
          return indexSessionFile(state, filePath, fileStat, options);
        },
        loadMessages(filePath: string): SessionSearchIndexMessage[] {
          const rows = stmts.selectMessages.all(filePath) as Array<{
            seq?: unknown;
            entry_id?: unknown;
            block_layout?: unknown;
            text?: unknown;
            byte_end?: unknown;
          }>;
          const messages: SessionSearchIndexMessage[] = [];
          for (const row of rows) {
            if (typeof row.text !== "string" || typeof row.byte_end !== "number" || typeof row.seq !== "number") continue;
            let blocks: Array<{ blockIndex: number; length: number }> = [];
            if (typeof row.block_layout === "string") {
              try {
                const parsed = JSON.parse(row.block_layout) as unknown;
                if (Array.isArray(parsed)) {
                  blocks = parsed
                    .filter((item): item is [number, number] => Array.isArray(item) && typeof item[0] === "number" && typeof item[1] === "number")
                    .map(([blockIndex, length]) => ({ blockIndex, length }));
                }
              } catch {
                blocks = [];
              }
            }
            if (blocks.length === 0) blocks = [{ blockIndex: 0, length: row.text.length }];
            messages.push({
              seq: row.seq,
              ...(typeof row.entry_id === "string" ? { entryId: row.entry_id } : {}),
              blocks,
              text: row.text,
              byteEnd: row.byte_end,
            });
          }
          return messages;
        },
        hasAnyFiles(): boolean {
          return Boolean(stmts.hasAnyFile.get());
        },
        pruneToPaths(keepPaths: Iterable<string>): { files: number; messages: number } {
          const keep = new Set(keepPaths);
          const rows = stmts.listPaths.all() as Array<{ path?: unknown }>;
          const stalePaths: string[] = [];
          for (const row of rows) {
            if (typeof row.path === "string" && !keep.has(row.path)) stalePaths.push(row.path);
          }
          if (stalePaths.length === 0) return { files: 0, messages: 0 };
          let files = 0;
          let messages = 0;
          db.exec("BEGIN IMMEDIATE");
          try {
            for (const stalePath of stalePaths) {
              const msgResult = stmts.deleteMessages.run(stalePath);
              const fileResult = stmts.deleteFile.run(stalePath);
              messages += Number(msgResult.changes ?? 0);
              files += Number(fileResult.changes ?? 0);
            }
            db.exec("COMMIT");
          } catch (error) {
            try { db.exec("ROLLBACK"); } catch { /* ignore */ }
            throw error;
          }
          return { files, messages };
        },
      },
    };
    return state;
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    throw error;
  }
}

function quarantineUnreadableIndex(indexPath: string, error: unknown): boolean {
  if (indexPath === ":memory:") return false;
  const timestamp = Date.now();
  let movedMain = false;
  try {
    renameSync(indexPath, `${indexPath}.corrupt-${timestamp}`);
    movedMain = true;
  } catch {
    return false;
  }
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    try { renameSync(indexPath + suffix, `${indexPath}${suffix}.corrupt-${timestamp}`); } catch { /* absent */ }
  }
  console.error(
    `[session-search-index] quarantined unreadable index ${indexPath} -> ${indexPath}.corrupt-${timestamp}:`,
    error instanceof Error ? error.message : String(error),
  );
  return movedMain;
}
function getStoreState(): StoreState | null {
  const desiredPath = getSessionSearchIndexPath();
  if (openStore && openStore.path !== desiredPath) {
    try { openStore.db.close(); } catch { /* ignore */ }
    openStore = null;
  }
  if (openStore) return openStore;
  try {
    openStore = openDatabaseStore(desiredPath);
    return openStore;
  } catch (error) {
    if (quarantineUnreadableIndex(desiredPath, error)) {
      try {
        openStore = openDatabaseStore(desiredPath);
        return openStore;
      } catch (retryError) {
        console.error(
          "[session-search-index] index unavailable after quarantine:",
          retryError instanceof Error ? retryError.message : String(retryError),
        );
        return null;
      }
    }
    console.error(
      "[session-search-index] index unavailable:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

export function getSessionSearchIndexStore(): SessionSearchIndexStore | null {
  return getStoreState()?.store ?? null;
}

export function closeSessionSearchIndexStore(): void {
  if (!openStore) return;
  try { openStore.db.close(); } catch { /* ignore */ }
  openStore = null;
}

/** Test helper: close and delete the configured index database (not used in production). */
export function resetSessionSearchIndexForTests(): void {
  const path = openStore?.path ?? getSessionSearchIndexPath();
  closeSessionSearchIndexStore();
  if (path !== ":memory:") {
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      try { unlinkSync(path + suffix); } catch { /* absent */ }
    }
  }
}

function isMimeChar(code: number): boolean {
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || code === 43 || code === 45 || code === 46;
}

function isBase64Char(code: number): boolean {
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || code === 43 || code === 47 || code === 61;
}

/**
 * Manual equivalent of replacing `data:image/<type>;base64,[...]{256,}`.
 * Avoids running a large backtracking regex over huge base64-heavy messages.
 */
export function stripLargeBase64DataUrisFast(text: string): string {
  if (text.length < 280 || !text.includes("data:image/")) return text;
  let out = "";
  let pos = 0;
  let changed = false;
  while (pos < text.length) {
    const start = text.indexOf("data:image/", pos);
    if (start < 0) break;
    const mimeStart = start + 11;
    let mimeEnd = mimeStart;
    while (mimeEnd < text.length && isMimeChar(text.charCodeAt(mimeEnd))) mimeEnd += 1;
    if (mimeEnd > mimeStart && text.startsWith(";base64,", mimeEnd)) {
      const dataStart = mimeEnd + 8;
      let dataEnd = dataStart;
      while (dataEnd < text.length && isBase64Char(text.charCodeAt(dataEnd))) dataEnd += 1;
      if (dataEnd - dataStart >= 256) {
        out += text.slice(pos, start);
        pos = dataEnd;
        changed = true;
        continue;
      }
    }
    out += text.slice(pos, start + 1);
    pos = start + 1;
  }
  if (!changed) return text;
  out += text.slice(pos);
  return out;
}

function abortReasonFor(options: {
  deadline?: number;
  signal?: AbortSignal;
  requestSignal?: AbortSignal;
}): "time_limit" | "search_interrupted" | null {
  if (options.requestSignal?.aborted) return "search_interrupted";
  if (options.signal?.aborted) return "time_limit";
  if (options.deadline !== undefined && Date.now() >= options.deadline) return "time_limit";
  return null;
}

function extractIndexedMessagesFromLine(
  lineBuf: Buffer,
  byteStart: number,
  byteEnd: number,
  output: SessionSearchIndexMessage[],
  counters: SessionSearchIndexReadCounters,
): void {
  if (lineBuf.length < 24) return;
  // Fast byte-level prefilter: skip tool/thinking/base64 lines without
  // allocating a JS string or parsing JSON.
  if (!lineBuf.includes('"message"')) {
    counters.preFilterSkips += 1;
    return;
  }
  if (!lineBuf.includes('"user"') && !lineBuf.includes('"assistant"')) {
    counters.preFilterSkips += 1;
    return;
  }
  let entry: unknown;
  counters.jsonParseCalls += 1;
  try {
    entry = JSON.parse(lineBuf.toString("utf8"));
  } catch {
    return;
  }
  if (!entry || typeof entry !== "object") return;
  const record = entry as { type?: unknown; id?: unknown; message?: { role?: unknown; content?: unknown } };
  if (record.type !== "message") return;
  const role = record.message?.role;
  if (role !== "user" && role !== "assistant") return;
  const content: unknown = record.message?.content;
  const blocks: Array<{ blockIndex: number; text: string }> = [];
  if (typeof content === "string") {
    blocks.push({ blockIndex: 0, text: stripLargeBase64DataUrisFast(content) });
  } else if (Array.isArray(content)) {
    for (let blockIndex = 0; blockIndex < content.length; blockIndex += 1) {
      const block = content[blockIndex] as { type?: unknown; text?: unknown } | null | undefined;
      if (block?.type === "text" && typeof block.text === "string") {
        blocks.push({ blockIndex, text: stripLargeBase64DataUrisFast(block.text) });
      }
    }
  }
  if (blocks.length === 0) return;
  output.push({
    seq: output.length,
    ...(typeof record.id === "string" ? { entryId: record.id } : {}),
    blocks: blocks.map((block) => ({ blockIndex: block.blockIndex, length: block.text.length })),
    text: blocks.map((block) => block.text).join("\n"),
    byteEnd,
  });
}

async function indexSessionFile(
  state: StoreState,
  filePath: string,
  fileStat: SessionSearchIndexFileStat,
  options: { deadline?: number; signal?: AbortSignal; requestSignal?: AbortSignal },
): Promise<SessionSearchIndexFileResult> {
  const counters: SessionSearchIndexReadCounters = { jsonParseCalls: 0, preFilterSkips: 0, rawNeedleSkips: 0 };
  const messages: SessionSearchIndexMessage[] = [];
  let abortedReason: "time_limit" | "search_interrupted" | null = null;
  let readError = false;
  let processedBytes = 0;
  let lineStart = 0;
  let lineChunks: Buffer[] = [];
  let lineBytes = 0;
  let lineOversized = false;
  let hasOversizedLine = false;

  const appendSegment = (segment: Buffer) => {
    if (segment.length === 0) return;
    lineBytes += segment.length;
    if (lineOversized) return;
    if (lineBytes > MAX_INDEX_LINE_BYTES) {
      lineOversized = true;
      hasOversizedLine = true;
      lineChunks = [];
      return;
    }
    lineChunks.push(segment);
  };
  const finishLine = (lineEnd: number) => {
    if (lineOversized) {
      hasOversizedLine = true;
    } else if (lineBytes >= 24) {
      const lineBuf = lineChunks.length === 1 ? lineChunks[0] : Buffer.concat(lineChunks, lineBytes);
      extractIndexedMessagesFromLine(lineBuf, lineStart, lineEnd, messages, counters);
    }
    lineStart = lineEnd;
    lineChunks = [];
    lineBytes = 0;
    lineOversized = false;
  };

  const stream = createReadStream(filePath, { highWaterMark: STREAM_HIGH_WATER_BYTES });
  try {
    outer: for await (const rawChunk of stream) {
      const reason = abortReasonFor(options);
      if (reason) {
        abortedReason = reason;
        break;
      }
      const chunk = rawChunk as Buffer;
      const chunkBase = processedBytes;
      let pos = 0;
      while (pos < chunk.length) {
        const newline = chunk.indexOf(0x0a, pos);
        if (newline === -1) {
          appendSegment(chunk.subarray(pos));
          if (hasOversizedLine) break outer;
          break;
        }
        appendSegment(chunk.subarray(pos, newline));
        if (hasOversizedLine) break outer;
        finishLine(chunkBase + newline + 1);
        pos = newline + 1;
      }
      processedBytes += chunk.length;
    }
    if (!abortedReason && !hasOversizedLine && (lineBytes > 0 || lineChunks.length > 0)) {
      finishLine(processedBytes);
    }
  } catch {
    if (options.requestSignal?.aborted) abortedReason = "search_interrupted";
    else if (options.signal?.aborted || (options.deadline !== undefined && Date.now() >= options.deadline)) abortedReason = "time_limit";
    else readError = true;
  } finally {
    stream.destroy();
  }

  if (abortedReason) {
    return { fresh: false, abortedReason, ...counters };
  }
  if (readError) {
    return { fresh: false, readError: true, ...counters };
  }
  const ino = normalizeStatInteger(fileStat.ino);
  const dev = normalizeStatInteger(fileStat.dev);
  if (hasOversizedLine) {
    state.db.exec("BEGIN IMMEDIATE");
    try {
      state.stmts.deleteMessages.run(filePath);
      state.stmts.upsertFile.run(filePath, fileStat.size, fileStat.mtimeMs, fileStat.ctimeMs, ino, dev, fileStat.size, 1);
      state.db.exec("COMMIT");
    } catch (error) {
      try { state.db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw error;
    }
    return { fresh: false, fallbackToStreaming: true, oversizedLine: true, ...counters };
  }

  state.db.exec("BEGIN IMMEDIATE");
  try {
    state.stmts.deleteMessages.run(filePath);
    state.stmts.upsertFile.run(filePath, fileStat.size, fileStat.mtimeMs, fileStat.ctimeMs, ino, dev, fileStat.size, 0);
    let seq = 0;
    for (const message of messages) {
      state.stmts.insertMessage.run(
        filePath,
        seq,
        message.entryId ?? null,
        JSON.stringify(message.blocks.map((block) => [block.blockIndex, block.length])),
        message.text,
        0,
        message.byteEnd,
      );
      seq += 1;
    }
    state.db.exec("COMMIT");
  } catch (error) {
    try { state.db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw error;
  }
  return { fresh: false, messages, ...counters };
}

export interface SessionSearchIndexWarmResult {
  files: number;
  indexed: number;
  fresh: number;
  errors: number;
  messages: number;
  jsonParseCalls: number;
  elapsedMs: number;
  prunedFiles?: number;
  prunedMessages?: number;
}

/** Build or refresh the persistent index for the supplied sessions (used by deployment warmup). */
export async function warmSessionSearchIndex(
  sessions: readonly SessionInfo[],
  options: { prune?: boolean } = {},
): Promise<SessionSearchIndexWarmResult> {
  const store = getSessionSearchIndexStore();
  const startedAt = Date.now();
  const result: SessionSearchIndexWarmResult = {
    files: 0,
    indexed: 0,
    fresh: 0,
    errors: 0,
    messages: 0,
    jsonParseCalls: 0,
    elapsedMs: 0,
  };
  if (!store) return result;
  const uniquePaths = [...new Set(
    sessions
      .filter((session) => !session.transient && session.path)
      .map((session) => session.path),
  )];
  for (const filePath of uniquePaths) {
    result.files += 1;
    let fileStat: SessionSearchIndexFileStat;
    try {
      const s = await stat(filePath);
      fileStat = {
        size: s.size,
        mtimeMs: s.mtimeMs,
        ctimeMs: s.ctimeMs,
        ino: s.ino,
        dev: s.dev,
      };
    } catch {
      result.errors += 1;
      continue;
    }
    const existing = store.getFileStat(filePath);
    if (existing && isSameSessionSearchIndexFileStat(existing, fileStat)) {
      result.fresh += 1;
      continue;
    }
    try {
      const indexed = await store.indexFile(filePath, fileStat);
      result.jsonParseCalls += indexed.jsonParseCalls;
      if (indexed.readError) {
        result.errors += 1;
      } else if (indexed.abortedReason) {
        result.errors += 1;
      } else if (indexed.fallbackToStreaming) {
        result.indexed += 1;
      } else {
        result.indexed += 1;
        result.messages += indexed.messages?.length ?? 0;
      }
    } catch {
      result.errors += 1;
    }
  }
  if (options.prune) {
    const pruned = store.pruneToPaths(uniquePaths);
    result.prunedFiles = pruned.files;
    result.prunedMessages = pruned.messages;
  }
  result.elapsedMs = Date.now() - startedAt;
  return result;
}

/** Remove index rows whose paths are no longer present in an authoritative catalog. */
export function pruneSessionSearchIndex(keepPaths: Iterable<string>): { files: number; messages: number } {
  const store = getSessionSearchIndexStore();
  if (!store) return { files: 0, messages: 0 };
  return store.pruneToPaths(keepPaths);
}
