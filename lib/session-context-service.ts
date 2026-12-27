import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { resolveSessionPath, buildSessionContext, openSessionManager, readSessionHeader } from "./session-reader";
import { attachTranscriptNotices, hasAnyNoticeSetting, readSessionTranscriptNotices } from "./transcript-notices-server";
import type { SessionEntry } from "./types";
import { getRpcSession } from "./rpc-manager";
import { getSessionHistoryPool, SessionHistoryPool } from "./session-history-pool";
import { isSessionReadStable, selectSessionReadRuntime } from "./session-read-source";
import {
  HISTORY_CACHE_PROTOCOL_HEADER,
  HISTORY_FINGERPRINT_HEADER,
  HISTORY_CACHE_PROTOCOL_VERSION,
  HISTORY_CACHE_SCOPE,
  MAX_PAGE_BYTES,
} from "./session-history-page-cache.ts";

export {
  HISTORY_CACHE_PROTOCOL_HEADER,
  HISTORY_FINGERPRINT_HEADER,
  HISTORY_CACHE_PROTOCOL_VERSION,
  HISTORY_CACHE_SCOPE,
};

export function computeHistoryPageFingerprint(jsonBytesOrString: string | Uint8Array): string {
  const hash = createHash("sha256");
  hash.update(HISTORY_CACHE_SCOPE);
  hash.update(typeof jsonBytesOrString === "string" ? Buffer.from(jsonBytesOrString, "utf-8") : jsonBytesOrString);
  return hash.digest("hex");
}

export interface SessionContextServiceDependencies {
  pool?: SessionHistoryPool;
  getRpc?: typeof getRpcSession;
  resolvePath?: typeof resolveSessionPath;
}

export async function handleSessionContextRequest(
  req: Request,
  params: { id: string },
  deps: SessionContextServiceDependencies = {},
): Promise<Response> {
  const { id } = params;
  const method = req.method ? req.method.toUpperCase() : "GET";
  if (method !== "GET" && method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const url = new URL(req.url);
  const leafId = url.searchParams.get("leafId") ?? undefined;
  const deferThinking = url.searchParams.has("deferThinking");
  const deferToolResultImages = url.searchParams.has("deferMedia");
  const rawTail = Number(url.searchParams.get("tail"));
  const tail = Number.isFinite(rawTail) && rawTail > 0 ? Math.min(rawTail, 1000) : 50;
  const before = url.searchParams.get("before") ?? undefined;

  try {
    const getRpc = deps.getRpc ?? getRpcSession;
    let jsonString = "";
    let workerFingerprint: string | null | undefined;

    for (let attempt = 0; attempt < 2; attempt++) {
      if (req.signal.aborted) return new Response(null, { status: 499 });
      const initialRpc = getRpc(id);
      const liveRpc = selectSessionReadRuntime(initialRpc);
      workerFingerprint = undefined;

      // A live Agent already owns parsed history. Re-reading its growing JSONL
      // adds cold scans, snapshot races and latency without reducing its memory.
      // Keep that authoritative fast path; never duplicate Agent/RPC ownership.
      if (liveRpc) {
        const sm = liveRpc.inner.sessionManager;
        const entries = sm.getEntries();
        if (req.signal.aborted) return new Response(null, { status: 499 });
        const requestedCursor = before ?? leafId;
        if (requestedCursor && !entries.some(entry => entry.id === requestedCursor)) {
          return new Response(method === "HEAD" ? null : JSON.stringify({ error: "History cursor not found" }), {
            status: 404, headers: { "Cache-Control": "private, no-store", "Content-Type": "application/json" },
          });
        }
        const rawContext = buildSessionContext(entries as never, before ?? leafId ?? sm.getLeafId(), {
          deferThinking,
          deferToolResultImages,
          tail,
          excludeLeaf: Boolean(before),
          before: before ?? null,
          sessionId: id,
        });
        const contextCwd = typeof sm.getCwd === "function" ? sm.getCwd() : undefined;
        const context = contextCwd && hasAnyNoticeSetting(contextCwd)
          ? attachTranscriptNotices(rawContext, readSessionTranscriptNotices({
              entries: entries as unknown as SessionEntry[],
              cwd: contextCwd,
              leafId: before ?? leafId ?? sm.getLeafId(),
              models: liveRpc.inner.modelRuntime,
            }))
          : rawContext;
        const currentRpc = getRpc(id);
        if (currentRpc !== liveRpc || selectSessionReadRuntime(liveRpc) !== liveRpc) {
          const error = new Error("读取会话历史时运行中的写入状态发生变化，请重试。") as Error & { statusCode?: number };
          error.statusCode = 409;
          throw error;
        }
        jsonString = JSON.stringify({ context, tail, before: before ?? null });
        break;
      }

      // Closed sessions use byte-offset metadata instead of full parsed managers.
      // Scan, seek, projection and serialization run off the main event loop.
      const filePath = await (deps.resolvePath ?? resolveSessionPath)(id);
      if (!filePath) {
        const notFoundHeaders = new Headers({
          "Cache-Control": "private, no-store",
        });
        if (method === "HEAD") {
          return new Response(null, { status: 404, headers: notFoundHeaders });
        }
        notFoundHeaders.set("Content-Type", "application/json");
        return new Response(JSON.stringify({ error: "Session not found" }), {
          status: 404,
          headers: notFoundHeaders,
        });
      }

      let noticeHeader: ReturnType<typeof readSessionHeader> = null;
      try {
        noticeHeader = readSessionHeader(filePath);
      } catch {
        noticeHeader = null;
      }
      const needsTranscriptNotices = Boolean(noticeHeader?.cwd && hasAnyNoticeSetting(noticeHeader.cwd));

      const pool = deps.pool ?? getSessionHistoryPool();
      const queryOptions = {
        leafId, tail, before: before ?? null, deferThinking, deferToolResultImages,
        sessionId: id, signal: req.signal, requireCursor: Boolean(before ?? leafId),
        includeFingerprint: true, fingerprintOnly: method === "HEAD" && !needsTranscriptNotices,
      };
      if (typeof pool.queryContextResult === "function") {
        const result = await pool.queryContextResult(filePath, queryOptions);
        jsonString = result.jsonString;
        workerFingerprint = result.fingerprint;
      } else {
        // Dependency-injected legacy pools retain the old string-only contract.
        jsonString = await pool.queryContext(filePath, queryOptions);
      }
      if (needsTranscriptNotices && noticeHeader?.cwd) {
        try {
          const parsed = JSON.parse(jsonString) as { context: { messages: unknown[]; entryIds: string[] }; tail: number; before: string | null };
          const sm = openSessionManager(filePath);
          const notices = readSessionTranscriptNotices({
            entries: sm.getEntries() as unknown as SessionEntry[],
            cwd: noticeHeader.cwd,
            leafId: before ?? leafId ?? sm.getLeafId(),
          });
          if (notices && notices.size > 0) {
            parsed.context = attachTranscriptNotices(parsed.context, notices);
            jsonString = JSON.stringify(parsed);
            workerFingerprint = undefined;
          }
        } catch {
          // Keep base worker projection if optional notice decoration cannot open filePath.
        }
      }
      const currentRpc = getRpc(id);
      if (!isSessionReadStable(initialRpc, currentRpc)) {
        if (attempt === 0 && !selectSessionReadRuntime(currentRpc)) {
          continue;
        }
        const error = new Error("读取会话历史时运行中的写入状态发生变化，请重试。") as Error & { statusCode?: number };
        error.statusCode = 409;
        throw error;
      }
      break;
    }

    if (req.signal.aborted) return new Response(null, { status: 499 });
    const headers = new Headers({
      "Content-Type": "application/json",
      "Cache-Control": "private, no-store",
      [HISTORY_CACHE_PROTOCOL_HEADER]: HISTORY_CACHE_PROTOCOL_VERSION,
    });
    // Closed-file hashing stays in the existing bounded Worker pool. HEAD
    // transfers only its fingerprint, not a multi-MiB body through worker IPC.
    if (workerFingerprint !== undefined) {
      if (workerFingerprint) headers.set(HISTORY_FINGERPRINT_HEADER, workerFingerprint);
    } else if (Buffer.byteLength(jsonString, "utf8") <= MAX_PAGE_BYTES) {
      // Live Agent entries remain authoritative; only a bounded page is hashed.
      headers.set(HISTORY_FINGERPRINT_HEADER, computeHistoryPageFingerprint(jsonString));
    }

    if (method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers,
      });
    }

    return new Response(jsonString, {
      status: 200,
      headers,
    });
  } catch (error) {
    const err = error as { name?: string; statusCode?: number; message?: string; code?: string };
    if (req.signal.aborted || err?.name === "HistoryAbortedError") {
      return new Response(null, { status: 499 });
    }
    const status = err?.statusCode ?? (err?.code === "ENOENT" ? 404 : 500);
    const errHeaders = new Headers({
      "Cache-Control": "private, no-store",
    });
    if (status === 503) {
      errHeaders.set("Retry-After", "1");
    }
    if (method === "HEAD") {
      return new Response(null, {
        status,
        headers: errHeaders,
      });
    }
    errHeaders.set("Content-Type", "application/json");
    return new Response(JSON.stringify({ error: err?.message || String(error) }), {
      status,
      headers: errHeaders,
    });
  }
}
