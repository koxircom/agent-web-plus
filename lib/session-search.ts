import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import type { SessionInfo } from "./types";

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

async function scanSessionFileMatches(options: {
  session: SessionInfo;
  matcher: RegExp;
  maxBytesToRead: number;
  maxResults: number;
  fileByteLimitApplies: boolean;
  deadline: number;
  requestSignal?: AbortSignal;
  signal: AbortSignal;
  stopOnFirstMatch: boolean;
  results: SessionSearchResult[];
  incompleteReasons: Set<SessionSearchIncompleteReason>;
}): Promise<{ bytesRead: number; fileByteLimitHit: boolean; totalByteLimitHit: boolean; readError: boolean }> {
  const {
    session,
    matcher,
    maxBytesToRead,
    maxResults,
    fileByteLimitApplies,
    deadline,
    requestSignal,
    signal,
    stopOnFirstMatch,
    results,
    incompleteReasons,
  } = options;
  const stream = createReadStream(session.path, { encoding: "utf8", end: maxBytesToRead - 1, signal });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let found = false;
  let readError = false;
  try {
    for await (const line of lines) {
      if (results.length >= maxResults) {
        incompleteReasons.add("result_count_limit");
        break;
      }
      if (signal.aborted || Date.now() >= deadline) {
        incompleteReasons.add(requestSignal?.aborted ? "search_interrupted" : "time_limit");
        break;
      }
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry?.type !== "message" || !["user", "assistant"].includes(entry.message?.role)) continue;
      const content: unknown = entry.message.content;
      const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
      const textBlocks = blocks.flatMap((block, blockIndex) => block?.type === "text" && typeof block.text === "string" ? [{ text: block.text as string, blockIndex }] : []);
      const text = textBlocks.map((block) => block.text).join("\n");
      const match = matcher.exec(text);
      if (!match) continue;
      const start = match.index;
      const end = start + match[0].length;
      let blockOffset = 0;
      const matchedBlock = textBlocks.find((block) => {
        const blockEnd = blockOffset + block.text.length;
        blockOffset = blockEnd + 1;
        return start <= blockEnd;
      });
      results.push({
        session,
        ...(typeof entry.id === "string" ? { entryId: entry.id } : {}),
        blockIndex: matchedBlock!.blockIndex,
        before: (start > 80 ? "..." : "") + text.slice(Math.max(0, start - 80), start).replace(/\s+/g, " ").trimStart(),
        match: match[0].replace(/\s+/g, " "),
        after: text.slice(end, end + 80).replace(/\s+/g, " ").trimEnd() + (end + 80 < text.length ? "..." : ""),
      });
      found = true;
      if (stopOnFirstMatch) break;
    }
  } catch {
    if (requestSignal?.aborted) {
      incompleteReasons.add("search_interrupted");
    } else if (signal.aborted || Date.now() >= deadline) {
      incompleteReasons.add("time_limit");
    } else {
      readError = true;
      incompleteReasons.add("read_error");
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  let fileByteLimitHit = false;
  let totalByteLimitHit = false;
  if ((!found || !stopOnFirstMatch) && stream.bytesRead >= maxBytesToRead && !signal.aborted && Date.now() < deadline) {
    try {
      const fileStat = await stat(session.path);
      if (fileStat.size > stream.bytesRead) {
        if (fileByteLimitApplies) {
          fileByteLimitHit = true;
          incompleteReasons.add("file_bytes_limit");
        } else {
          totalByteLimitHit = true;
          incompleteReasons.add("total_bytes_limit");
        }
      }
    } catch {
      readError = true;
      incompleteReasons.add("read_error");
    }
  }
  return { bytesRead: stream.bytesRead, fileByteLimitHit, totalByteLimitHit, readError };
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
  const matcher = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const deadline = Date.now() + timeBudgetMs;
  const timeout = AbortSignal.timeout(timeBudgetMs);
  const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout;
  const incompleteReasons = new Set<SessionSearchIncompleteReason>();
  const scan = await scanSessionFileMatches({
    session,
    matcher,
    maxBytesToRead: maxFileBytes,
    maxResults,
    fileByteLimitApplies: true,
    deadline,
    requestSignal,
    signal,
    stopOnFirstMatch: false,
    results: response.results,
    incompleteReasons,
  });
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

// ponytail: scan recent files without an index; add indexing if measured latency warrants it.
export async function searchSessionContents(
  sessions: readonly SessionInfo[],
  query: string,
  requestSignal?: AbortSignal,
  limitOverrides: Partial<SessionSearchLimits> = {},
): Promise<SessionSearchResponse> {
  const { maxFiles, maxResults, maxFileBytes, maxTotalBytes, timeBudgetMs } = { ...DEFAULT_SEARCH_LIMITS, ...limitOverrides };
  const response: SessionSearchResponse = { results: [], truncated: false };
  const needle = query.trim();
  if (!needle) return response;
  if (needle.length > 200) throw new RangeError("Search query exceeds 200 characters");
  // Escape every operator: this is literal search, with offsets in the original text.
  const matcher = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const deadline = Date.now() + timeBudgetMs;
  const timeout = AbortSignal.timeout(timeBudgetMs);
  const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout;
  const candidates = sessions
    .filter((session) => !session.transient && session.path)
    .sort((a, b) => b.modified.localeCompare(a.modified));

  let totalBytesRead = 0;
  let fileByteLimitHits = 0;
  let totalByteLimitHits = 0;
  let scannedSessions = 0;
  let readErrors = 0;
  const incompleteReasons = new Set<SessionSearchIncompleteReason>();
  for (const [index, session] of candidates.entries()) {
    if (index >= maxFiles) {
      incompleteReasons.add("file_count_limit");
      break;
    }
    if (response.results.length >= maxResults) {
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
    if (totalBytesRead >= maxTotalBytes) {
      incompleteReasons.add("total_bytes_limit");
      break;
    }
    scannedSessions++;
    const maxBytesToRead = Math.min(maxFileBytes, maxTotalBytes - totalBytesRead);
    const fileByteLimitApplies = maxFileBytes <= maxTotalBytes - totalBytesRead;
    const scan = await scanSessionFileMatches({
      session,
      matcher,
      maxBytesToRead,
      maxResults,
      fileByteLimitApplies,
      deadline,
      requestSignal,
      signal,
      stopOnFirstMatch: true,
      results: response.results,
      incompleteReasons,
    });
    totalBytesRead += scan.bytesRead;
    if (scan.fileByteLimitHit) fileByteLimitHits++;
    if (scan.totalByteLimitHit) totalByteLimitHits++;
    if (scan.readError) readErrors++;
    if (totalBytesRead >= maxTotalBytes && index < candidates.length - 1) {
      incompleteReasons.add("total_bytes_limit");
    }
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
