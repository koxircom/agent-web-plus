import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import type { SessionInfo } from "./types";
import {
  getSessionSearchIndexStore,
  isSameSessionSearchIndexFileStat,
  shouldUseSessionSearchIndex,
  type SessionSearchIndexFileStat,
  type SessionSearchIndexMessage,
  type SessionSearchIndexStore,
} from "./session-search-index.ts";
import { startSessionSearchIndexWarmup } from "./session-search-index-warmup.ts";

export interface SessionSearchLimits {
  maxFiles: number;
  maxResults: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  timeBudgetMs: number;
}

const DEFAULT_SEARCH_LIMITS: SessionSearchLimits = {
  maxFiles: 2_000,
  maxResults: 200,
  maxFileBytes: 16 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
  timeBudgetMs: 6000,
};

const SEARCH_CONCURRENCY = 4;
// Indexed searches operate on compact extracted text (a few MiB) rather than
// per-query JSONL streaming, so the default source-byte read caps can be raised
// enough to cover the full session corpus (still finite for future growth).
const INDEX_DEFAULT_MAX_FILE_BYTES = 256 * 1024 * 1024;
const INDEX_DEFAULT_MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;

/** Total estimated in-memory LRU cache budget (64 MiB, zero disk writes). */
export const SESSION_SEARCH_CACHE_MAX_BYTES = 64 * 1024 * 1024;
/** Maximum single-session cache entry size (4 MiB) so one huge file cannot evict the whole cache. */
export const SESSION_SEARCH_CACHE_MAX_ENTRY_BYTES = 4 * 1024 * 1024;

const SAFE_RAW_NEEDLE_RE = /^[^"\\/\x00-\x1f]+$/;
const UNICODE_ESCAPE_RE = /\\u[0-9a-fA-F]{4}/;
const BASE64_DATA_URI_RE = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]{256,}/g;
const HUGE_BASE64_LINE_THRESHOLD = 64 * 1024;

export interface SessionSearchResult {
  session: SessionInfo;
  /** Raw recency for Codex rows; null keeps unknown timestamps after dated results. */
  searchTimestamp?: number | null;
  entryId?: string;
  blockIndex: number;
  before: string;
  match: string;
  after: string;
}

export type SessionSearchIncompleteReason =
  | "total_bytes_limit"
  | "file_bytes_limit"
  | "time_limit"
  | "file_count_limit"
  | "result_count_limit"
  | "read_error"
  | "history_or_source_incomplete"
  | "search_interrupted";

export interface SessionSearchCoverage {
  /** Number of candidate sessions examined by this request. */
  candidateSessions?: number;
  /** Number of candidate session files opened, including files that failed to read. */
  scannedSessions?: number;
  /** Bytes delivered by session-file streams; paths and message text are never included. */
  bytesRead?: number;
  resultCount?: number;
  fileByteLimitHits?: number;
  totalByteLimitHits?: number;
  readErrors?: number;
  reasons: SessionSearchIncompleteReason[];
  limits?: Partial<SessionSearchLimits>;
}

export interface SessionSearchResponse {
  results: SessionSearchResult[];
  truncated: boolean;
  /** Optional for backward compatibility with existing search response consumers. */
  coverage?: SessionSearchCoverage;
}

export interface SessionSearchMetrics {
  jsonParseCalls: number;
  preFilterSkips: number;
  rawNeedleSkips: number;
  cacheHits: number;
  cacheMisses: number;
  cacheEntries: number;
  cacheBytes: number;
  cacheMaxBytes: number;
  cacheMaxEntryBytes: number;
}

interface CachedTextBlock {
  blockIndex: number;
  text: string;
}

interface CachedMessageEntry {
  entryId?: string;
  blocks: CachedTextBlock[];
  text: string;
}

interface CachedMatchPayload {
  entryId?: string;
  blockIndex: number;
  before: string;
  match: string;
  after: string;
}

interface CachedQueryOutcome {
  indexedBytes: number;
  complete: boolean;
  match: CachedMatchPayload | null;
  estimatedBytes: number;
}

interface SessionTextCacheEntry {
  filePath: string;
  size: number;
  mtimeMs: number;
  /** True when fullTextEntries covers the entire file up to EOF. */
  fullTextComplete: boolean;
  fullTextIndexedBytes: number;
  fullTextEntries: CachedMessageEntry[];
  fullTextEstimatedBytes: number;
  /** Query-specific cached outcomes from fast pre-filtered multi-file scans. */
  queryOutcomes: Map<string, CachedQueryOutcome>;
  estimatedBytes: number;
}

const sessionSearchCache = new Map<string, SessionTextCacheEntry>();
let sessionSearchCacheBytes = 0;

let lastMetrics = {
  jsonParseCalls: 0,
  preFilterSkips: 0,
  rawNeedleSkips: 0,
  cacheHits: 0,
  cacheMisses: 0,
};

export function clearSessionSearchCache(): void {
  sessionSearchCache.clear();
  sessionSearchCacheBytes = 0;
}

export function resetSessionSearchMetrics(): void {
  lastMetrics = {
    jsonParseCalls: 0,
    preFilterSkips: 0,
    rawNeedleSkips: 0,
    cacheHits: 0,
    cacheMisses: 0,
  };
}

export function getSessionSearchCacheStats(): {
  entries: number;
  bytes: number;
  maxBytes: number;
  maxEntryBytes: number;
} {
  return {
    entries: sessionSearchCache.size,
    bytes: sessionSearchCacheBytes,
    maxBytes: SESSION_SEARCH_CACHE_MAX_BYTES,
    maxEntryBytes: SESSION_SEARCH_CACHE_MAX_ENTRY_BYTES,
  };
}

export function getSessionSearchMetrics(): SessionSearchMetrics {
  return {
    ...lastMetrics,
    cacheEntries: sessionSearchCache.size,
    cacheBytes: sessionSearchCacheBytes,
    cacheMaxBytes: SESSION_SEARCH_CACHE_MAX_BYTES,
    cacheMaxEntryBytes: SESSION_SEARCH_CACHE_MAX_ENTRY_BYTES,
  };
}

function estimateStringBytes(value: string): number {
  return value.length * 2 + 16;
}

function estimateCachedMessageBytes(entry: CachedMessageEntry): number {
  let bytes = 64 + estimateStringBytes(entry.text);
  if (entry.entryId) bytes += estimateStringBytes(entry.entryId);
  for (const block of entry.blocks) {
    bytes += 32 + estimateStringBytes(block.text);
  }
  return bytes;
}

function estimateCachedMatchBytes(match: CachedMatchPayload | null): number {
  if (!match) return 48;
  return (
    96 +
    estimateStringBytes(match.before) +
    estimateStringBytes(match.match) +
    estimateStringBytes(match.after) +
    (match.entryId ? estimateStringBytes(match.entryId) : 0)
  );
}

function recomputeCacheEntryBytes(entry: SessionTextCacheEntry): number {
  let bytes = 128 + estimateStringBytes(entry.filePath) + entry.fullTextEstimatedBytes;
  for (const [k, outcome] of entry.queryOutcomes) {
    bytes += estimateStringBytes(k) + outcome.estimatedBytes;
  }
  return bytes;
}

function deleteCacheEntry(filePath: string): void {
  const existing = sessionSearchCache.get(filePath);
  if (!existing) return;
  sessionSearchCacheBytes = Math.max(0, sessionSearchCacheBytes - existing.estimatedBytes);
  sessionSearchCache.delete(filePath);
}

function evictCacheToFit(additionalBytes: number): void {
  while (
    sessionSearchCache.size > 0 &&
    sessionSearchCacheBytes + additionalBytes > SESSION_SEARCH_CACHE_MAX_BYTES
  ) {
    const oldestKey = sessionSearchCache.keys().next().value;
    if (oldestKey === undefined) break;
    deleteCacheEntry(oldestKey);
  }
}

function getValidCacheEntry(
  filePath: string,
  size: number,
  mtimeMs: number,
): SessionTextCacheEntry | null {
  const existing = sessionSearchCache.get(filePath);
  if (!existing) return null;
  if (existing.size !== size || existing.mtimeMs !== mtimeMs) {
    deleteCacheEntry(filePath);
    return null;
  }
  // Promote to MRU position.
  sessionSearchCache.delete(filePath);
  sessionSearchCache.set(filePath, existing);
  return existing;
}

function upsertCacheEntry(entry: SessionTextCacheEntry): void {
  if (entry.estimatedBytes > SESSION_SEARCH_CACHE_MAX_ENTRY_BYTES) {
    deleteCacheEntry(entry.filePath);
    return;
  }
  deleteCacheEntry(entry.filePath);
  evictCacheToFit(entry.estimatedBytes);
  if (sessionSearchCacheBytes + entry.estimatedBytes > SESSION_SEARCH_CACHE_MAX_BYTES) {
    return;
  }
  sessionSearchCache.set(entry.filePath, entry);
  sessionSearchCacheBytes += entry.estimatedBytes;
}

function stripLargeBase64DataUris(text: string): string {
  if (text.length < 280 || !text.includes("data:image/")) return text;
  return text.replace(BASE64_DATA_URI_RE, "");
}

function mightBeUserOrAssistantMessageLine(line: string): boolean {
  const len = line.length;
  if (len < 24) return false;
  const first = line[0] === "{" ? "{" : line.trimStart()[0];
  if (first !== "{") return false;

  // Fast-skip common non-message entry types emitted at the start of JSONL lines.
  if (
    line.startsWith('{"type":"thinking"') ||
    line.startsWith('{"type":"custom"') ||
    line.startsWith('{"type":"compaction"') ||
    line.startsWith('{"type":"model_change"') ||
    line.startsWith('{"type":"thinking_level_change"') ||
    line.startsWith('{"type":"session"') ||
    line.startsWith('{"type":"branch_summary"') ||
    line.startsWith('{"type":"custom_message"')
  ) {
    return false;
  }
  // Must contain "message" key/value and a user/assistant role token.
  if (!line.includes('"message"')) return false;
  if (!line.includes('"user"') && !line.includes('"assistant"')) return false;

  // Skip toolResult lines unless the line also contains an explicit user/assistant role.
  if (
    line.includes('"role":"toolResult"') &&
    !line.includes('"role":"user"') &&
    !line.includes('"role":"assistant"')
  ) {
    return false;
  }
  if (
    line.includes('"role": "toolResult"') &&
    !line.includes('"role": "user"') &&
    !line.includes('"role": "assistant"')
  ) {
    return false;
  }
  return true;
}

function canUseRawSubstringPreFilter(needle: string): boolean {
  return needle.length > 0 && SAFE_RAW_NEEDLE_RE.test(needle);
}

function rawLineMayContainNeedle(
  line: string,
  useRawFilter: boolean,
  matcher: RegExp,
): boolean {
  if (!useRawFilter) return true;
  // Fall back to JSON.parse when line contains \uXXXX escapes that could encode needle chars.
  if (line.includes("\\u") && UNICODE_ESCAPE_RE.test(line)) return true;
  // For huge lines with embedded base64 data URIs, skip the base64 payloads before testing.
  if (line.length > HUGE_BASE64_LINE_THRESHOLD && line.includes("data:image/")) {
    return matcher.test(stripLargeBase64DataUris(line));
  }
  return matcher.test(line);
}

function extractMessageFromParsedEntry(entry: unknown): CachedMessageEntry | null {
  if (!entry || typeof entry !== "object") return null;
  const record = entry as {
    type?: unknown;
    id?: unknown;
    message?: { role?: unknown; content?: unknown };
  };
  if (record.type !== "message") return null;
  const role = record.message?.role;
  if (role !== "user" && role !== "assistant") return null;

  const content: unknown = record.message?.content;
  const blocks =
    typeof content === "string"
      ? [{ type: "text", text: content }]
      : Array.isArray(content)
        ? content
        : [];
  const textBlocks: CachedTextBlock[] = [];
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
    const block = blocks[blockIndex] as { type?: unknown; text?: unknown } | null | undefined;
    if (block?.type === "text" && typeof block.text === "string") {
      textBlocks.push({ blockIndex, text: stripLargeBase64DataUris(block.text) });
    }
  }
  if (textBlocks.length === 0) return null;
  const text = textBlocks.map((b) => b.text).join("\n");
  return {
    ...(typeof record.id === "string" ? { entryId: record.id } : {}),
    blocks: textBlocks,
    text,
  };
}

function matchCachedMessageEntry(
  messageEntry: CachedMessageEntry,
  matcher: RegExp,
): CachedMatchPayload | null {
  const match = matcher.exec(messageEntry.text);
  if (!match) return null;
  const start = match.index;
  const end = start + match[0].length;
  let blockOffset = 0;
  const matchedBlock = messageEntry.blocks.find((block) => {
    const blockEnd = blockOffset + block.text.length;
    blockOffset = blockEnd + 1;
    return start <= blockEnd;
  });
  return {
    ...(messageEntry.entryId ? { entryId: messageEntry.entryId } : {}),
    blockIndex: matchedBlock ? matchedBlock.blockIndex : messageEntry.blocks[0].blockIndex,
    before:
      (start > 80 ? "..." : "") +
      messageEntry.text.slice(Math.max(0, start - 80), start).replace(/\s+/g, " ").trimStart(),
    match: match[0].replace(/\s+/g, " "),
    after:
      messageEntry.text.slice(end, end + 80).replace(/\s+/g, " ").trimEnd() +
      (end + 80 < messageEntry.text.length ? "..." : ""),
  };
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildQueryCacheKey(needle: string): string {
  return needle.toLowerCase();
}

interface SingleScanResult {
  bytesRead: number;
  fileByteLimitHit: boolean;
  totalByteLimitHit: boolean;
  readError: boolean;
  matches: SessionSearchResult[];
  reasons: SessionSearchIncompleteReason[];
  abortedOrTimedOut: boolean;
}

async function scanSessionFileMatches(options: {
  session: SessionInfo;
  needle: string;
  matcher: RegExp;
  useRawFilter: boolean;
  maxBytesToRead: number;
  maxResults: number;
  currentResultCount: () => number;
  fileByteLimitApplies: boolean;
  deadline: number;
  requestSignal?: AbortSignal;
  signal: AbortSignal;
  stopOnFirstMatch: boolean;
  fileStatSize?: number;
  fileStatMtimeMs?: number;
  cacheFullText: boolean;
}): Promise<SingleScanResult> {
  const {
    session,
    needle,
    matcher,
    useRawFilter,
    maxBytesToRead,
    maxResults,
    currentResultCount,
    fileByteLimitApplies,
    deadline,
    requestSignal,
    signal,
    stopOnFirstMatch,
    cacheFullText,
  } = options;

  const matches: SessionSearchResult[] = [];
  const reasons: SessionSearchIncompleteReason[] = [];
  let readError = false;
  let fileByteLimitHit = false;
  let totalByteLimitHit = false;
  let abortedOrTimedOut = false;

  let fileSize = options.fileStatSize;
  let fileMtimeMs = options.fileStatMtimeMs;
  if (fileSize === undefined || fileMtimeMs === undefined) {
    try {
      const s = await stat(session.path);
      fileSize = s.size;
      fileMtimeMs = s.mtimeMs;
    } catch {
      return {
        bytesRead: 0,
        fileByteLimitHit: false,
        totalByteLimitHit: false,
        readError: true,
        matches,
        reasons: ["read_error"],
        abortedOrTimedOut: false,
      };
    }
  }

  // Empty file fast path (avoids createReadStream with end: -1).
  if (fileSize === 0) {
    const emptyEntry: SessionTextCacheEntry = {
      filePath: session.path,
      size: 0,
      mtimeMs: fileMtimeMs,
      fullTextComplete: true,
      fullTextIndexedBytes: 0,
      fullTextEntries: [],
      fullTextEstimatedBytes: 0,
      queryOutcomes: new Map(),
      estimatedBytes: 128 + estimateStringBytes(session.path),
    };
    upsertCacheEntry(emptyEntry);
    return {
      bytesRead: 0,
      fileByteLimitHit: false,
      totalByteLimitHit: false,
      readError: false,
      matches,
      reasons,
      abortedOrTimedOut: false,
    };
  }

  const queryKey = buildQueryCacheKey(needle);
  const existingCache = getValidCacheEntry(session.path, fileSize, fileMtimeMs);

  // ── Cache Hit Path 1: fullTextEntries covers required byte window ─────────
  if (
    existingCache &&
    (existingCache.fullTextComplete
      ? fileSize <= maxBytesToRead
      : existingCache.fullTextIndexedBytes === maxBytesToRead)
  ) {
    lastMetrics.cacheHits++;
    const effectiveBytesRead = existingCache.fullTextComplete
      ? fileSize
      : existingCache.fullTextIndexedBytes;
    let found = false;
    for (const msgEntry of existingCache.fullTextEntries) {
      if (currentResultCount() + matches.length >= maxResults) {
        reasons.push("result_count_limit");
        break;
      }
      if (signal.aborted || Date.now() >= deadline) {
        abortedOrTimedOut = true;
        reasons.push(requestSignal?.aborted ? "search_interrupted" : "time_limit");
        break;
      }
      const payload = matchCachedMessageEntry(msgEntry, matcher);
      if (!payload) continue;
      matches.push({ session, ...payload });
      found = true;
      if (stopOnFirstMatch) break;
    }
    if (
      (!found || !stopOnFirstMatch) &&
      !existingCache.fullTextComplete &&
      effectiveBytesRead >= maxBytesToRead &&
      !signal.aborted &&
      !abortedOrTimedOut &&
      Date.now() < deadline &&
      fileSize > effectiveBytesRead
    ) {
      if (fileByteLimitApplies) {
        fileByteLimitHit = true;
        reasons.push("file_bytes_limit");
      } else {
        totalByteLimitHit = true;
        reasons.push("total_bytes_limit");
      }
    }
    return {
      bytesRead: effectiveBytesRead,
      fileByteLimitHit,
      totalByteLimitHit,
      readError: false,
      matches,
      reasons,
      abortedOrTimedOut,
    };
  }

  // ── Cache Hit Path 2: stopOnFirstMatch query-scoped outcome ──────────────
  if (stopOnFirstMatch && existingCache) {
    const outcome = existingCache.queryOutcomes.get(queryKey);
    if (
      outcome &&
      (outcome.complete ? fileSize <= maxBytesToRead : outcome.indexedBytes === maxBytesToRead)
    ) {
      lastMetrics.cacheHits++;
      const effectiveBytesRead = outcome.complete ? fileSize : outcome.indexedBytes;
      if (outcome.match) {
        matches.push({ session, ...outcome.match });
      } else if (
        !outcome.complete &&
        effectiveBytesRead >= maxBytesToRead &&
        !signal.aborted &&
        Date.now() < deadline &&
        fileSize > effectiveBytesRead
      ) {
        if (fileByteLimitApplies) {
          fileByteLimitHit = true;
          reasons.push("file_bytes_limit");
        } else {
          totalByteLimitHit = true;
          reasons.push("total_bytes_limit");
        }
      }
      return {
        bytesRead: effectiveBytesRead,
        fileByteLimitHit,
        totalByteLimitHit,
        readError: false,
        matches,
        reasons,
        abortedOrTimedOut: false,
      };
    }
  }

  // ── Cache Miss: stream & scan with P0 fast pre-filters ───────────────────
  lastMetrics.cacheMisses++;
  const readEnd = Math.max(0, maxBytesToRead - 1);
  const stream = createReadStream(session.path, { encoding: "utf8", end: readEnd, signal });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let found = false;
  let stoppedEarlyByResultLimit = false;
  let firstMatchPayload: CachedMatchPayload | null = null;
  const collectedFullText: CachedMessageEntry[] = [];
  let collectedFullTextBytes = 0;
  let fullTextOverflowed = false;

  try {
    for await (const line of lines) {
      if (currentResultCount() + matches.length >= maxResults) {
        stoppedEarlyByResultLimit = true;
        reasons.push("result_count_limit");
        break;
      }
      if (signal.aborted || Date.now() >= deadline) {
        abortedOrTimedOut = true;
        reasons.push(requestSignal?.aborted ? "search_interrupted" : "time_limit");
        break;
      }
      if (!mightBeUserOrAssistantMessageLine(line)) {
        lastMetrics.preFilterSkips++;
        continue;
      }
      if (!cacheFullText && !rawLineMayContainNeedle(line, useRawFilter, matcher)) {
        lastMetrics.rawNeedleSkips++;
        continue;
      }
      let entry: unknown;
      lastMetrics.jsonParseCalls++;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      const messageEntry = extractMessageFromParsedEntry(entry);
      if (!messageEntry) continue;

      if (cacheFullText && !fullTextOverflowed) {
        const entryBytes = estimateCachedMessageBytes(messageEntry);
        if (collectedFullTextBytes + entryBytes > SESSION_SEARCH_CACHE_MAX_ENTRY_BYTES) {
          fullTextOverflowed = true;
          collectedFullText.length = 0;
          collectedFullTextBytes = 0;
        } else {
          collectedFullText.push(messageEntry);
          collectedFullTextBytes += entryBytes;
        }
      }

      const payload = matchCachedMessageEntry(messageEntry, matcher);
      if (!payload) continue;
      if (!firstMatchPayload) firstMatchPayload = payload;
      matches.push({ session, ...payload });
      found = true;
      if (stopOnFirstMatch) break;
    }
  } catch {
    if (requestSignal?.aborted) {
      abortedOrTimedOut = true;
      reasons.push("search_interrupted");
    } else if (signal.aborted || Date.now() >= deadline) {
      abortedOrTimedOut = true;
      reasons.push("time_limit");
    } else {
      readError = true;
      reasons.push("read_error");
    }
  } finally {
    lines.close();
    stream.destroy();
  }

  const bytesRead = stream.bytesRead;
  if (
    (!found || !stopOnFirstMatch) &&
    bytesRead >= maxBytesToRead &&
    !signal.aborted &&
    !abortedOrTimedOut &&
    Date.now() < deadline &&
    fileSize > bytesRead
  ) {
    if (fileByteLimitApplies) {
      fileByteLimitHit = true;
      reasons.push("file_bytes_limit");
    } else {
      totalByteLimitHit = true;
      reasons.push("total_bytes_limit");
    }
  }

  // ── Populate LRU Cache (zero disk writes, bounded memory) ────────────────
  if (!readError && !abortedOrTimedOut && !stoppedEarlyByResultLimit) {
    const reachedEof = bytesRead < maxBytesToRead || fileSize <= bytesRead;
    if (cacheFullText && !fullTextOverflowed) {
      const updatedEntry: SessionTextCacheEntry = existingCache
        ? { ...existingCache, queryOutcomes: new Map(existingCache.queryOutcomes) }
        : {
            filePath: session.path,
            size: fileSize,
            mtimeMs: fileMtimeMs,
            fullTextComplete: false,
            fullTextIndexedBytes: 0,
            fullTextEntries: [],
            fullTextEstimatedBytes: 0,
            queryOutcomes: new Map(),
            estimatedBytes: 0,
          };
      updatedEntry.fullTextComplete = reachedEof;
      updatedEntry.fullTextIndexedBytes = bytesRead;
      updatedEntry.fullTextEntries = collectedFullText;
      updatedEntry.fullTextEstimatedBytes = collectedFullTextBytes;
      updatedEntry.estimatedBytes = recomputeCacheEntryBytes(updatedEntry);
      upsertCacheEntry(updatedEntry);
    } else if (stopOnFirstMatch) {
      // Safe to cache when we reached EOF, matched early, or scanned the exact byte limit.
      const outcome: CachedQueryOutcome = {
        indexedBytes: bytesRead,
        complete: reachedEof || found,
        match: firstMatchPayload,
        estimatedBytes: estimateCachedMatchBytes(firstMatchPayload),
      };
      if (outcome.estimatedBytes <= SESSION_SEARCH_CACHE_MAX_ENTRY_BYTES) {
        const updatedEntry: SessionTextCacheEntry = existingCache
          ? { ...existingCache, queryOutcomes: new Map(existingCache.queryOutcomes) }
          : {
              filePath: session.path,
              size: fileSize,
              mtimeMs: fileMtimeMs,
              fullTextComplete: false,
              fullTextIndexedBytes: 0,
              fullTextEntries: [],
              fullTextEstimatedBytes: 0,
              queryOutcomes: new Map(),
              estimatedBytes: 0,
            };
        // Keep queryOutcomes bounded per session file.
        if (updatedEntry.queryOutcomes.size >= 32) {
          const oldestQ = updatedEntry.queryOutcomes.keys().next().value;
          if (oldestQ !== undefined) updatedEntry.queryOutcomes.delete(oldestQ);
        }
        updatedEntry.queryOutcomes.set(queryKey, outcome);
        updatedEntry.estimatedBytes = recomputeCacheEntryBytes(updatedEntry);
        upsertCacheEntry(updatedEntry);
      }
    }
  }

  return {
    bytesRead,
    fileByteLimitHit,
    totalByteLimitHit,
    readError,
    matches,
    reasons,
    abortedOrTimedOut,
  };
}

function matchIndexedMessageEntry(
  message: SessionSearchIndexMessage,
  matcher: RegExp,
): CachedMatchPayload | null {
  const match = matcher.exec(message.text);
  if (!match) return null;
  const start = match.index;
  const end = start + match[0].length;
  let blockOffset = 0;
  let matchedBlock: { blockIndex: number } | undefined;
  for (const block of message.blocks) {
    const blockEnd = blockOffset + block.length;
    blockOffset = blockEnd + 1;
    if (start <= blockEnd) {
      matchedBlock = block;
      break;
    }
  }
  return {
    ...(message.entryId ? { entryId: message.entryId } : {}),
    blockIndex: matchedBlock ? matchedBlock.blockIndex : (message.blocks[0]?.blockIndex ?? 0),
    before:
      (start > 80 ? "..." : "") +
      message.text.slice(Math.max(0, start - 80), start).replace(/\s+/g, " ").trimStart(),
    match: match[0].replace(/\s+/g, " "),
    after:
      message.text.slice(end, end + 80).replace(/\s+/g, " ").trimEnd() +
      (end + 80 < message.text.length ? "..." : ""),
  };
}

async function searchIndexedSessionContents(
  candidates: readonly SessionInfo[],
  needle: string,
  requestSignal: AbortSignal | undefined,
  limitOverrides: Partial<SessionSearchLimits>,
  store: SessionSearchIndexStore,
): Promise<SessionSearchResponse | null> {
  const { maxFiles, maxResults, maxFileBytes, maxTotalBytes, timeBudgetMs } = {
    ...DEFAULT_SEARCH_LIMITS,
    maxFileBytes: INDEX_DEFAULT_MAX_FILE_BYTES,
    maxTotalBytes: INDEX_DEFAULT_MAX_TOTAL_BYTES,
    ...limitOverrides,
  };
  const response: SessionSearchResponse = { results: [], truncated: false };
  const matcher = new RegExp(escapeRegExpLiteral(needle), "i");
  const useRawFilter = canUseRawSubstringPreFilter(needle);
  const deadline = Date.now() + timeBudgetMs;
  const timeout = AbortSignal.timeout(timeBudgetMs);
  const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout;
  const candidateLimit = Math.min(candidates.length, maxFiles);
  const resultList: SessionSearchResult[] = [];
  const incompleteReasons = new Set<SessionSearchIncompleteReason>();
  const requestMessageCache = new Map<string, {
    size: number;
    mtimeMs: number;
    ctimeMs: number;
    ino?: number;
    dev?: number;
    messages: SessionSearchIndexMessage[];
  }>();
  let nextIndex = 0;
  let totalBytesRead = 0;
  let scannedSessions = 0;
  let foundCount = 0;
  let fileByteLimitHits = 0;
  let totalByteLimitHits = 0;
  let readErrors = 0;
  let stopDispatch = false;
  let abortedWhileIndexing: "time_limit" | "search_interrupted" | null = null;

  while (!stopDispatch) {
    const index = nextIndex;
    if (index >= candidateLimit) {
      if (candidates.length > maxFiles) incompleteReasons.add("file_count_limit");
      break;
    }
    if (foundCount >= maxResults) {
      incompleteReasons.add("result_count_limit");
      break;
    }
    if (signal.aborted) {
      incompleteReasons.add(requestSignal?.aborted ? "search_interrupted" : "time_limit");
      break;
    }
    if (Date.now() >= deadline) {
      incompleteReasons.add("time_limit");
      break;
    }
    const remainingBudget = maxTotalBytes - totalBytesRead;
    if (remainingBudget <= 0) {
      incompleteReasons.add("total_bytes_limit");
      break;
    }
    nextIndex = index + 1;
    const session = candidates[index];

    let fileStat: SessionSearchIndexFileStat;
    try {
      const s = await stat(session.path);
      fileStat = {
        size: s.size,
        mtimeMs: s.mtimeMs,
        ctimeMs: s.ctimeMs,
        ino: s.ino,
        dev: s.dev,
      };
    } catch {
      scannedSessions += 1;
      readErrors += 1;
      incompleteReasons.add("read_error");
      continue;
    }
    const fileStatSize = fileStat.size;
    const fileStatMtimeMs = fileStat.mtimeMs;

    if (signal.aborted) {
      incompleteReasons.add(requestSignal?.aborted ? "search_interrupted" : "time_limit");
      break;
    }
    if (foundCount >= maxResults) {
      incompleteReasons.add("result_count_limit");
      break;
    }
    const remainingAfterStat = maxTotalBytes - totalBytesRead;
    if (remainingAfterStat <= 0) {
      incompleteReasons.add("total_bytes_limit");
      break;
    }
    if (Date.now() >= deadline) {
      incompleteReasons.add("time_limit");
      break;
    }

    scannedSessions += 1;
    const maxBytesToRead = Math.min(maxFileBytes, remainingAfterStat);
    const fileByteLimitApplies = maxFileBytes <= remainingAfterStat;
    const allowance = Math.min(maxBytesToRead, fileStatSize);

    let messages: SessionSearchIndexMessage[] = [];
    let fallbackToStreaming = false;
    const cached = requestMessageCache.get(session.path);
    if (
      cached
      && cached.size === fileStatSize
      && cached.mtimeMs === fileStatMtimeMs
      && cached.ctimeMs === fileStat.ctimeMs
      && (cached.ino ?? 0) === (fileStat.ino ?? 0)
      && (cached.dev ?? 0) === (fileStat.dev ?? 0)
    ) {
      lastMetrics.cacheHits += 1;
      messages = cached.messages;
    } else {
      const existing = store.getFileStat(session.path);
      if (existing && isSameSessionSearchIndexFileStat(existing, fileStat)) {
        if (existing.oversized) {
          fallbackToStreaming = true;
        } else {
          lastMetrics.cacheHits += 1;
          messages = store.loadMessages(session.path);
        }
      } else {
        lastMetrics.cacheMisses += 1;
        const indexed = await store.indexFile(session.path, fileStat, { deadline, signal, requestSignal });
        lastMetrics.jsonParseCalls += indexed.jsonParseCalls;
        lastMetrics.preFilterSkips += indexed.preFilterSkips;
        lastMetrics.rawNeedleSkips += indexed.rawNeedleSkips;
        if (indexed.abortedReason) {
          abortedWhileIndexing = indexed.abortedReason;
          incompleteReasons.add(indexed.abortedReason);
          stopDispatch = true;
          break;
        }
        if (indexed.readError) {
          readErrors += 1;
          incompleteReasons.add("read_error");
          continue;
        }
        if (indexed.fallbackToStreaming) {
          fallbackToStreaming = true;
        } else {
          messages = indexed.messages ?? [];
        }
      }
      if (!fallbackToStreaming) {
        requestMessageCache.set(session.path, {
          size: fileStatSize,
          mtimeMs: fileStatMtimeMs,
          ctimeMs: fileStat.ctimeMs,
          ino: fileStat.ino,
          dev: fileStat.dev,
          messages,
        });
      }
    }

    if (fallbackToStreaming) {
      // Oversized (>32 MiB) JSONL lines are not silently dropped: delegate this
      // file to the legacy streaming scanner within the same request budget.
      const scan = await scanSessionFileMatches({
        session,
        needle,
        matcher,
        useRawFilter,
        maxBytesToRead,
        maxResults,
        currentResultCount: () => foundCount,
        fileByteLimitApplies,
        deadline,
        requestSignal,
        signal,
        stopOnFirstMatch: true,
        fileStatSize,
        fileStatMtimeMs,
        cacheFullText: false,
      });
      totalBytesRead += scan.bytesRead;
      if (scan.fileByteLimitHit) fileByteLimitHits += 1;
      if (scan.totalByteLimitHit) totalByteLimitHits += 1;
      if (scan.readError) readErrors += 1;
      for (const reason of scan.reasons) incompleteReasons.add(reason);
      if (scan.matches.length > 0) {
        resultList.push(scan.matches[0]);
        foundCount += 1;
      }
      if (scan.abortedOrTimedOut) {
        abortedWhileIndexing = requestSignal?.aborted ? "search_interrupted" : "time_limit";
        stopDispatch = true;
        break;
      }
      if (totalBytesRead >= maxTotalBytes && index < candidates.length - 1) {
        incompleteReasons.add("total_bytes_limit");
      }
      continue;
    }

    let found = false;
    let payload: CachedMatchPayload | null = null;
    let matchedMessage: SessionSearchIndexMessage | null = null;
    let timedOutInFile = false;
    for (const message of messages) {
      if (signal.aborted || Date.now() >= deadline) {
        incompleteReasons.add(requestSignal?.aborted ? "search_interrupted" : "time_limit");
        timedOutInFile = true;
        stopDispatch = true;
        break;
      }
      if (message.byteEnd > allowance) break;
      const candidate = matchIndexedMessageEntry(message, matcher);
      if (candidate) {
        payload = candidate;
        matchedMessage = message;
        found = true;
        break;
      }
    }
    if (timedOutInFile) break;

    if (found && payload && matchedMessage) {
      const bytesRead = Math.min(matchedMessage.byteEnd, allowance);
      totalBytesRead += bytesRead;
      resultList.push({ session, ...payload });
      foundCount += 1;
    } else {
      totalBytesRead += allowance;
      if (allowance >= maxBytesToRead && fileStatSize > allowance) {
        if (fileByteLimitApplies) {
          fileByteLimitHits += 1;
          incompleteReasons.add("file_bytes_limit");
        } else {
          totalByteLimitHits += 1;
          incompleteReasons.add("total_bytes_limit");
        }
      }
    }
    if (totalBytesRead >= maxTotalBytes && index < candidates.length - 1) {
      incompleteReasons.add("total_bytes_limit");
    }
  }

  if (abortedWhileIndexing) {
    stopDispatch = true;
  }
  void stopDispatch;

  if (incompleteReasons.size > 0) {
    response.results = resultList;
    response.truncated = true;
    response.coverage = {
      candidateSessions: candidates.length,
      scannedSessions,
      bytesRead: totalBytesRead,
      resultCount: resultList.length,
      fileByteLimitHits,
      totalByteLimitHits,
      readErrors,
      reasons: [...incompleteReasons],
      limits: { maxFiles, maxResults, maxFileBytes, maxTotalBytes, timeBudgetMs },
    };
  } else {
    response.results = resultList;
  }
  return response;
}

/** Scan every matching user/assistant entry inside a single session file (for in-session Ctrl+F). */
export async function searchSingleSessionContents(
  session: SessionInfo,
  query: string,
  requestSignal?: AbortSignal,
  limitOverrides: Partial<SessionSearchLimits> = {},
): Promise<SessionSearchResponse> {
  const { maxFiles, maxResults, maxFileBytes, maxTotalBytes, timeBudgetMs } = {
    ...DEFAULT_SEARCH_LIMITS,
    maxResults: 500,
    timeBudgetMs: 4000,
    ...limitOverrides,
  };
  const response: SessionSearchResponse = { results: [], truncated: false };
  const needle = query.trim();
  if (!needle || !session.path || session.transient) return response;
  if (needle.length > 200) throw new RangeError("Search query exceeds 200 characters");
  const matcher = new RegExp(escapeRegExpLiteral(needle), "i");
  const useRawFilter = canUseRawSubstringPreFilter(needle);
  const deadline = Date.now() + timeBudgetMs;
  const timeout = AbortSignal.timeout(timeBudgetMs);
  const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout;
  const incompleteReasons = new Set<SessionSearchIncompleteReason>();

  const scan = await scanSessionFileMatches({
    session,
    needle,
    matcher,
    useRawFilter,
    maxBytesToRead: maxFileBytes,
    maxResults,
    currentResultCount: () => response.results.length,
    fileByteLimitApplies: true,
    deadline,
    requestSignal,
    signal,
    stopOnFirstMatch: false,
    cacheFullText: true,
  });
  response.results.push(...scan.matches);
  for (const reason of scan.reasons) incompleteReasons.add(reason);

  if (incompleteReasons.size > 0) {
    response.truncated = true;
    response.coverage = {
      candidateSessions: 1,
      scannedSessions: 1,
      bytesRead: scan.bytesRead,
      resultCount: response.results.length,
      fileByteLimitHits: scan.fileByteLimitHit ? 1 : 0,
      totalByteLimitHits: 0,
      readErrors: scan.readError ? 1 : 0,
      reasons: [...incompleteReasons],
      limits: { maxFiles, maxResults, maxFileBytes, maxTotalBytes, timeBudgetMs },
    };
  }
  return response;
}

export async function searchSessionContents(
  sessions: readonly SessionInfo[],
  query: string,
  requestSignal?: AbortSignal,
  limitOverrides: Partial<SessionSearchLimits> = {},
): Promise<SessionSearchResponse> {
  const response: SessionSearchResponse = { results: [], truncated: false };
  const needle = query.trim();
  if (!needle) return response;
  if (needle.length > 200) throw new RangeError("Search query exceeds 200 characters");
  const candidates = sessions
    .filter((session) => !session.transient && session.path)
    .sort((a, b) => b.modified.localeCompare(a.modified));

  let streamingFallbackUsesIndexBudgets = false;
  if (candidates.length > 0 && shouldUseSessionSearchIndex(candidates)) {
    const store = getSessionSearchIndexStore();
    if (store && store.hasAnyFiles()) {
      try {
        const indexed = await searchIndexedSessionContents(candidates, needle, requestSignal, limitOverrides, store);
        if (indexed) return indexed;
      } catch (error) {
        if (process.env.PI_WEB_SESSION_SEARCH_INDEX_DEBUG === "1") {
          console.error("[session-search] persistent index unavailable, falling back to streaming scan:", error);
        }
      }
    } else {
      // Empty or unrecovered index: start background warmup (never awaited) and
      // answer with streaming semantics and explicit coverage reasons.
      startSessionSearchIndexWarmup({ sessions: candidates, source: "search", reconcile: false });
    }
    // Only index-eligible paths (managed session store or explicit index path)
    // use the indexed byte budgets; ad-hoc fixture/legacy scans keep DEFAULT_SEARCH_LIMITS.
    streamingFallbackUsesIndexBudgets = true;
  }

  const streamingDefaults = streamingFallbackUsesIndexBudgets
    ? {
        ...DEFAULT_SEARCH_LIMITS,
        maxFileBytes: INDEX_DEFAULT_MAX_FILE_BYTES,
        maxTotalBytes: INDEX_DEFAULT_MAX_TOTAL_BYTES,
      }
    : DEFAULT_SEARCH_LIMITS;
  const { maxFiles, maxResults, maxFileBytes, maxTotalBytes, timeBudgetMs } = {
    ...streamingDefaults,
    ...limitOverrides,
  };
  // Escape every operator: this is literal search, with offsets in the original text.
  const matcher = new RegExp(escapeRegExpLiteral(needle), "i");
  const useRawFilter = canUseRawSubstringPreFilter(needle);
  const deadline = Date.now() + timeBudgetMs;
  const timeout = AbortSignal.timeout(timeBudgetMs);
  const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout;

  const candidateLimit = Math.min(candidates.length, maxFiles);
  const orderedResults: Array<SessionSearchResult | null> = new Array(candidateLimit).fill(null);
  let nextIndex = 0;
  let reservedTotalBytes = 0;
  let totalBytesRead = 0;
  let foundCount = 0;
  let fileByteLimitHits = 0;
  let totalByteLimitHits = 0;
  let scannedSessions = 0;
  let readErrors = 0;
  let stopDispatch = false;
  const incompleteReasons = new Set<SessionSearchIncompleteReason>();

  async function runWorker(): Promise<void> {
    while (!stopDispatch) {
      const index = nextIndex;
      if (index >= candidateLimit) {
        if (candidates.length > maxFiles) {
          incompleteReasons.add("file_count_limit");
        }
        return;
      }
      if (foundCount >= maxResults) {
        incompleteReasons.add("result_count_limit");
        stopDispatch = true;
        return;
      }
      if (signal.aborted) {
        incompleteReasons.add(requestSignal?.aborted ? "search_interrupted" : "time_limit");
        stopDispatch = true;
        return;
      }
      if (Date.now() >= deadline) {
        incompleteReasons.add("time_limit");
        stopDispatch = true;
        return;
      }
      if (reservedTotalBytes >= maxTotalBytes) {
        incompleteReasons.add("total_bytes_limit");
        stopDispatch = true;
        return;
      }
      nextIndex = index + 1;
      const session = candidates[index];

      // Stat first so we can check the LRU cache key and reserve exact byte budget atomically.
      let fileStatSize: number;
      let fileStatMtimeMs: number;
      try {
        const s = await stat(session.path);
        fileStatSize = s.size;
        fileStatMtimeMs = s.mtimeMs;
      } catch {
        scannedSessions++;
        readErrors++;
        incompleteReasons.add("read_error");
        continue;
      }

      if (stopDispatch || signal.aborted) {
        if (signal.aborted) {
          incompleteReasons.add(requestSignal?.aborted ? "search_interrupted" : "time_limit");
          stopDispatch = true;
        }
        return;
      }
      if (foundCount >= maxResults) {
        incompleteReasons.add("result_count_limit");
        stopDispatch = true;
        return;
      }
      const remainingBudget = maxTotalBytes - reservedTotalBytes;
      if (remainingBudget <= 0) {
        incompleteReasons.add("total_bytes_limit");
        stopDispatch = true;
        return;
      }

      scannedSessions++;
      const maxBytesToRead = Math.min(maxFileBytes, remainingBudget);
      const fileByteLimitApplies = maxFileBytes <= remainingBudget;
      const reservedForFile = Math.min(maxBytesToRead, fileStatSize);
      reservedTotalBytes += reservedForFile;

      const scan = await scanSessionFileMatches({
        session,
        needle,
        matcher,
        useRawFilter,
        maxBytesToRead,
        maxResults,
        currentResultCount: () => foundCount,
        fileByteLimitApplies,
        deadline,
        requestSignal,
        signal,
        stopOnFirstMatch: true,
        fileStatSize,
        fileStatMtimeMs,
        cacheFullText: false,
      });

      // Return any unused reservation (e.g. early match or abort).
      if (scan.bytesRead < reservedForFile) {
        reservedTotalBytes = Math.max(0, reservedTotalBytes - (reservedForFile - scan.bytesRead));
      } else if (scan.bytesRead > reservedForFile) {
        reservedTotalBytes += scan.bytesRead - reservedForFile;
      }

      totalBytesRead += scan.bytesRead;
      if (scan.fileByteLimitHit) fileByteLimitHits++;
      if (scan.totalByteLimitHit) totalByteLimitHits++;
      if (scan.readError) readErrors++;
      for (const reason of scan.reasons) incompleteReasons.add(reason);
      if (scan.matches.length > 0) {
        orderedResults[index] = scan.matches[0];
        foundCount++;
      }
      if (totalBytesRead >= maxTotalBytes && index < candidates.length - 1) {
        incompleteReasons.add("total_bytes_limit");
      }
    }
  }

  const workerCount = candidateLimit > 0 ? Math.min(SEARCH_CONCURRENCY, candidateLimit) : 0;
  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  }

  // Emit results deterministically newest-first (exact same order as sequential scan).
  for (let i = 0; i < orderedResults.length; i++) {
    const match = orderedResults[i];
    if (!match) continue;
    if (response.results.length >= maxResults) {
      incompleteReasons.add("result_count_limit");
      break;
    }
    response.results.push(match);
  }

  if (incompleteReasons.size > 0) {
    response.truncated = true;
    response.coverage = {
      candidateSessions: candidates.length,
      scannedSessions,
      bytesRead: totalBytesRead,
      resultCount: response.results.length,
      fileByteLimitHits,
      totalByteLimitHits,
      readErrors,
      reasons: [...incompleteReasons],
      limits: { maxFiles, maxResults, maxFileBytes, maxTotalBytes, timeBudgetMs },
    };
  }
  return response;
}
