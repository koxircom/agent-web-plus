import { decodeCodexSessionId } from "@/lib/codex-connection-session-id";
import { withConnectionDiagnostics } from "@/lib/connection-diagnostics-server";
import { isCodexSessionId } from "@/lib/execution-engine-settings";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { selectSessionReadRuntime, isSessionReadStable } from "@/lib/session-read-source";
import { NextResponse } from "next/server";
import { existsSync, statSync } from "fs";
import { deleteSessions } from "@/lib/session-delete";
import { findSessionDeletionTombstone, recordConfirmedExternalSessionDeletions } from "@/lib/session-deletion-audit";
import {
  attachSessionProjectInfo,
  openSessionManager,
  resolveSessionPath,
  resolveSessionIdByPath,
  invalidateSessionListCache,
  invalidateSessionManagerCache,
  getSessionFileFingerprint,
  readSessionHeader,
} from "@/lib/session-reader";
import { getRpcSession, getRpcSessionInfos } from "@/lib/rpc-manager";
import { reconcileSubagentStatus } from "@/lib/subagent-session-snapshot";
import { isSwarmWorkerTaskPrompt, swarmWorkerRelation } from "@/lib/swarm-worker-meta";
import { getPromptEntryIds, getObservedPromptEntryIds } from "@/lib/prompt-delivery";
import { startServerPerf } from "@/lib/perf";
import { jsonResponse } from "@/lib/json-response";
import { negotiateSessionSync, type SessionSyncScope } from "@/lib/session-sync-server";
import { getSessionHistoryPool, HistoryAbortedError } from "@/lib/session-history-pool";
import { buildSessionDetailSnapshot, type SessionDetailSnapshot } from "@/lib/session-detail-snapshot";
import { resolveModelContextWindow } from "@/lib/model-context-window";
import { derivePiContextUsageFromMessages } from "@/lib/pi-context-usage";
import { ensureHalfMonthlyPricingScheduler } from "@/lib/model-pricing-sync";
import { attachTranscriptNotices, hasAnyNoticeSetting, readSessionTranscriptNotices } from "@/lib/transcript-notices-server";
import type { SessionEntry } from "@/lib/types";
import {
  GUARD_VERSION,
  ensureSessionWriteGuardInstalled,
} from "@/lib/usage-delete-guard";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";

ensureSessionWriteGuardInstalled();
ensureHalfMonthlyPricingScheduler();

function sessionSnapshotChanged(message: string): Error & { statusCode: number } {
  const error = new Error(message) as Error & { statusCode: number };
  error.statusCode = 409;
  return error;
}

type CodexSessionSourceCondition = { connectionId: string; registryRevision: number };
function parseCodexSessionSourceCondition(body: Record<string, unknown>): CodexSessionSourceCondition | undefined {
  if (!Object.prototype.hasOwnProperty.call(body, "expectedSource")) return undefined;
  const value = body.expectedSource;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw Object.assign(new Error("expectedSource 必须包含连接来源和注册表版本"), { status: 400, dispatched: false });
  }
  const source = value as Record<string, unknown>;
  if (Object.keys(source).some((key) => key !== "connectionId" && key !== "registryRevision")
      || typeof source.connectionId !== "string" || !source.connectionId
      || !Number.isSafeInteger(source.registryRevision) || (source.registryRevision as number) < 0) {
    throw Object.assign(new Error("expectedSource 格式不正确"), { status: 400, dispatched: false });
  }
  return { connectionId: source.connectionId, registryRevision: source.registryRevision as number };
}

async function handleGet(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (isAcpSessionId(id)) {
    try {
      return Response.json(await (await import("@/lib/execution-engines/acp-engine")).readAcpSession(id, req), { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 502;
      if (status === 404) {
        const tombstone = findSessionDeletionTombstone(id);
        if (tombstone) {
          return NextResponse.json(
            { error: "Session deleted", code: "session_deleted", deletedAt: tombstone.deletedAt },
            { status: 410, headers: { "Cache-Control": "no-store" } },
          );
        }
      }
      return Response.json({ error: error instanceof Error ? error.message : "Antigravity ACP 会话读取失败" },
        { status: status >= 400 && status <= 599 ? status : 502, headers: { "Cache-Control": "no-store" } });
    }
  }
  if (isCodexSessionId(id)) {
    try {
      return Response.json(await (await import("@/lib/execution-engines/codex-engine")).readCodexSession(id, req), { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 502;
      if (status === 404) {
        const tombstone = findSessionDeletionTombstone(id);
        if (tombstone) {
          return NextResponse.json(
            { error: "Session deleted", code: "session_deleted", deletedAt: tombstone.deletedAt },
            { status: 410, headers: { "Cache-Control": "no-store" } },
          );
        }
      }
      return Response.json({ error: error instanceof Error ? error.message : "历史记录暂时无法读取" },
        { status: status >= 400 && status <= 599 ? status : 502, headers: { "Cache-Control": "no-store" } });
    }
  }
  const perf = startServerPerf("GET /api/sessions/[id]");
  try {
    perf?.span("resolve");
    const rpc = getRpcSession(id);
    const searchParams = new URL(req.url).searchParams;
    const force = searchParams.get("force") === "1";

    // A live wrapper only reflects the appends pi-web itself made. When another
    // pi process (the TUI) writes the same session file, the in-memory index
    // stays stale. Only probe on ?force=1 (session mount / page refresh): two
    // processes writing one JSONL is unsupported, so post-turn reads must not
    // scan disk. Eviction is idle-only; mid-run the wrapper owns the write path.
    let liveWrapper = rpc?.isAlive() ? rpc : undefined;
    let wrapperRebuilt = false;
    if (force && liveWrapper?.evictIfDiskAhead()) {
      wrapperRebuilt = true;
      liveWrapper = undefined;
    }
    // Persisted idle wrappers read stable disk. A new SDK session has no file
    // until its first conversation message and must retain its memory source.
    const liveRpc = selectSessionReadRuntime(liveWrapper);
    const resolvedPath = liveRpc ? null : await resolveSessionPath(id);
    if (!liveRpc && !resolvedPath) {
      const tombstone = findSessionDeletionTombstone(id);
      if (tombstone) {
        return NextResponse.json(
          { error: "Session deleted", code: "session_deleted", deletedAt: tombstone.deletedAt },
          { status: 410, headers: { "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json({ error: "Session not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }

    const filePath = liveRpc?.sessionFile || resolvedPath || "";
    if (searchParams.get("lookup") === "1") {
      // A search click needs only current identity, never a full history parse.
      let exists = Boolean(liveRpc);
      let fingerprint: string | null = null;
      if (!exists) {
        try {
          fingerprint = getSessionFileFingerprint(filePath);
          exists = fingerprint !== null && readSessionHeader(filePath)?.id === id;
        }
        catch { /* A concurrent removal is an unavailable result. */ }
      }
      if (searchParams.get("restore") === "1" && exists) {
        // An idle retained wrapper may be older than its JSONL file. Reuse
        // runtime metadata only while that wrapper currently owns the session.
        let info = liveRpc ? getRpcSessionInfos({ includeTransient: true }).find((session) => session.id === id) : undefined;
        if (!info && filePath && fingerprint) {
          let header: ReturnType<typeof readSessionHeader>;
          let stats: ReturnType<typeof statSync>;
          try {
            header = readSessionHeader(filePath);
            stats = statSync(filePath);
          } catch {
            throw sessionSnapshotChanged("恢复会话期间，会话文件发生变化，请重试。");
          }
          if (!stats.isFile() || header?.id !== id) {
            throw sessionSnapshotChanged("恢复会话期间，会话文件发生变化，请重试。");
          }
          const modified = new Date(stats.mtimeMs).toISOString();
          const headerTime = new Date(header.timestamp);
          const baseInfo = {
            path: filePath,
            id,
            cwd: header.cwd,
            created: Number.isFinite(headerTime.getTime()) ? headerTime.toISOString() : modified,
            modified,
            messageCount: 0,
            firstMessage: "",
            detailsPending: true,
            transient: false,
          };
          info = baseInfo;
        }
        if (info) [info] = await attachSessionProjectInfo([info]);
        if (filePath && fingerprint) {
          try {
            if (getSessionFileFingerprint(filePath) !== fingerprint || readSessionHeader(filePath)?.id !== id) {
              throw sessionSnapshotChanged("恢复会话期间，会话文件发生变化，请重试。");
            }
          } catch (error) {
            if ((error as { statusCode?: number })?.statusCode === 409) throw error;
            throw sessionSnapshotChanged("恢复会话期间，会话文件发生变化，请重试。");
          }
        }
        if (liveRpc && (getRpcSession(id) !== liveRpc || selectSessionReadRuntime(getRpcSession(id)) !== liveRpc)) {
          throw sessionSnapshotChanged("恢复会话期间，运行中的会话状态发生变化，请重试。");
        }
        if (!info || info.id !== id || typeof info.cwd !== "string") {
          return NextResponse.json({ error: "Session metadata unavailable" }, { status: 409, headers: { "Cache-Control": "no-store" } });
        }
        return NextResponse.json({ sessionId: id, exists: true, info }, { headers: { "Cache-Control": "no-store" } });
      }
      const includeRunning = searchParams.has("usageGuard");
      const missingTombstone = exists ? null : findSessionDeletionTombstone(id);
      if (!exists && missingTombstone) {
        return NextResponse.json(
          { error: "Session deleted", code: "session_deleted", deletedAt: missingTombstone.deletedAt },
          { status: 410, headers: { "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json(
        exists
          ? {
              sessionId: id,
              exists: true,
              usageDeleteGuard: GUARD_VERSION,
              ...(includeRunning ? { running: Boolean(liveWrapper?.isAlive() && liveWrapper.isRunning()) } : {}),
            }
          : { error: "Session not found" },
        {
          status: exists ? 200 : 404,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }
    const summaryTree = searchParams.get("tree") === "summary";
    const deferToolResults = searchParams.get("deferTools") === "1";
    const deferThinking = searchParams.has("deferThinking");
    const deferToolResultImages = searchParams.has("deferMedia");
    const rawTail = Number(searchParams.get("tail"));
    const tail = Number.isFinite(rawTail) && rawTail > 0 ? Math.min(rawTail, 1000) : 50;

    const buildSnapshot = async () => {
      if (req.signal.aborted) throw new HistoryAbortedError();
      const actualFilePath = liveRpc?.sessionFile
        || liveRpc?.inner.sessionManager.getSessionFile()
        || resolvedPath
        || "";
      let diskFingerprint: string | undefined;
      let snapshot: SessionDetailSnapshot;
      if (liveRpc) {
        perf?.span("open");
        snapshot = buildSessionDetailSnapshot(liveRpc.inner.sessionManager, {
          filePath: actualFilePath,
          sessionId: id,
          sourceId: `runtime:${String(liveRpc.inner.sessionId)}`,
          summaryTree,
          unstable: Boolean(liveRpc.hasUnpersistedSession?.()),
          deferThinking,
          deferToolResults,
          deferToolResultImages,
          tail,
        });
        // The live writer remains the authoritative source; reject a snapshot
        // if that wrapper was replaced or stopped while its data was projected.
        const currentRpc = getRpcSession(id);
        if (currentRpc !== liveRpc || selectSessionReadRuntime(liveRpc) !== liveRpc) {
          throw sessionSnapshotChanged("构建会话详情期间，运行中的写入状态发生变化，请重试。");
        }
      } else {
        const pool = getSessionHistoryPool();
        let result: Awaited<ReturnType<typeof pool.querySessionDetailResult>> | null = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            result = await pool.querySessionDetailResult(actualFilePath, {
              sessionId: id,
              sourceId: "disk",
              summaryTree,
              deferThinking,
              deferToolResults,
              deferToolResultImages,
              tail,
              signal: req.signal,
            });
          } catch (error) {
            const statusCode = (error as { statusCode?: number })?.statusCode;
            if (statusCode === 409 && attempt === 0 && !req.signal.aborted) {
              continue;
            }
            throw error;
          }
          if (req.signal.aborted) throw new HistoryAbortedError();
          const currentWrapper = getRpcSession(id);
          const currentAlive = currentWrapper?.isAlive() ? currentWrapper : undefined;
          if (!isSessionReadStable(liveWrapper, currentAlive)) {
            // Concurrent lease/models warm-up when opening an idle historical session can
            // instantiate an idle persisted RpcSession mid-read; adopt it and re-verify once
            // from disk instead of surfacing a spurious 409 to the browser console.
            if (attempt === 0 && !selectSessionReadRuntime(currentAlive)) {
              liveWrapper = currentAlive;
              result = null;
              continue;
            }
            throw sessionSnapshotChanged("读取会话详情期间，运行中的写入状态发生变化，请重试。");
          }
          break;
        }
        if (!result || typeof result.fingerprint !== "string") {
          throw sessionSnapshotChanged("读取会话详情时无法验证文件版本，请重试。");
        }
        diskFingerprint = result.fingerprint;
        if (req.signal.aborted) throw new HistoryAbortedError();
        snapshot = JSON.parse(result.jsonString) as SessionDetailSnapshot;
        perf?.span("open");
      }
      if (req.signal.aborted) throw new HistoryAbortedError();
      perf?.span("tree");
      perf?.span("context");
      perf?.span("stats");
      const { leafId, tree, context, totalActiveMs, stats, snapshotRevision, sessionName, header, subagent, toolNames } = snapshot;
      let modified = header?.timestamp ?? new Date().toISOString();
      try { modified = statSync(actualFilePath).mtime.toISOString(); } catch { /* use header timestamp */ }
      const parentSessionId = header?.parentSession
        ? await resolveSessionIdByPath(header.parentSession)
        : undefined;
      if (req.signal.aborted) throw new HistoryAbortedError();
      const info = header ? (await attachSessionProjectInfo([{
        path: actualFilePath,
        id: header.id,
        cwd: header.cwd ?? "",
        name: sessionName,
        created: header.timestamp,
        modified,
        messageCount: stats.totalMessages,
        firstMessage: snapshot.firstMessage,
        parentSessionId,
        ...(subagent
          ? { relation: { kind: "subagent" as const, parentSessionId: subagent.parentSessionId, profile: subagent.profile, description: subagent.description, status: liveRpc?.isRunning() ? "running" as const : reconcileSubagentStatus(subagent.status, globalThis.__piSubagentRuns?.get(header.id)?.run?.status) } }
          : header.parentSession && isSwarmWorkerTaskPrompt(snapshot.firstMessage)
            ? { relation: swarmWorkerRelation({ version: 1, swarmId: "", workerId: "", description: snapshot.firstMessage }, parentSessionId) }
            : header.parentSession
              ? { relation: { kind: "fork" as const, ...(parentSessionId ? { originSessionId: parentSessionId } : {}) } }
              : {}),
        transient: !actualFilePath || !existsSync(actualFilePath),
      }]))[0] : null;
      if (req.signal.aborted) throw new HistoryAbortedError();
      // attachSessionProjectInfo is asynchronous. Revalidate after it completes,
      // because a writer/runtime can replace the selected source while project
      // metadata is being resolved even when the initial snapshot was stable.
      const finalRawRpc = getRpcSession(id);
      const finalAlive = finalRawRpc?.isAlive() ? finalRawRpc : undefined;
      if (liveRpc) {
        if (finalRawRpc !== liveRpc || selectSessionReadRuntime(liveRpc) !== liveRpc) {
          throw sessionSnapshotChanged("读取会话详情期间，运行中的写入状态发生变化，请重试。");
        }
      } else {
        if (!isSessionReadStable(liveWrapper, finalAlive)) {
          if (!selectSessionReadRuntime(finalAlive)) {
            liveWrapper = finalAlive;
          } else {
            throw sessionSnapshotChanged("读取会话详情期间，运行中的写入状态发生变化，请重试。");
          }
        }
        if (diskFingerprint && getSessionFileFingerprint(actualFilePath) !== diskFingerprint) {
          throw sessionSnapshotChanged("读取会话详情期间，会话文件发生变化，请重试。");
        }
      }

      const noticeCwd = header?.cwd ?? liveRpc?.inner.sessionManager.getCwd() ?? "";
      const noticeEntries = noticeCwd && hasAnyNoticeSetting(noticeCwd)
        ? (liveRpc
            ? (liveRpc.inner.sessionManager.getEntries() as unknown as SessionEntry[])
            : (actualFilePath
                ? (() => {
                    try {
                      return openSessionManager(actualFilePath).getEntries() as unknown as SessionEntry[];
                    } catch {
                      throw sessionSnapshotChanged("读取会话详情期间，会话文件发生变化，请重试。");
                    }
                  })()
                : undefined))
        : undefined;
      const contextWithNotices = noticeEntries
        ? attachTranscriptNotices(context, readSessionTranscriptNotices({
            entries: noticeEntries,
            cwd: noticeCwd,
            leafId,
            models: liveRpc?.inner.modelRuntime,
          }))
        : context;
      const fallbackUsage = snapshot.stats.tokens.total > 0
        ? (() => {
            const contextUsage = derivePiContextUsageFromMessages({
              messages: contextWithNotices.messages,
              entryIds: contextWithNotices.entryIds,
              fallbackModel: contextWithNotices.model,
              resolveContextWindow: (model) => resolveModelContextWindow(model?.modelId, model?.provider),
            });
            return contextUsage ? { contextUsage, tokens: snapshot.stats.tokens } : undefined;
          })()
        : undefined;
      return {
        sessionId: id,
        observedPromptEntryIds: Object.fromEntries(Object.entries(getObservedPromptEntryIds(id)).filter(([, entryId]) =>
          contextWithNotices.entryIds.some((id, index) => id === entryId && contextWithNotices.messages[index]?.role === "user"))),
        promptEntryIds: Object.fromEntries(Object.entries(getPromptEntryIds(id)).filter(([, entryId]) => contextWithNotices.entryIds.includes(entryId))),
        filePath: actualFilePath,
        info,
        leafId,
        tree,
        usageDeleteGuard: GUARD_VERSION,
        ...(summaryTree ? { treeFormat: "summary" as const } : {}),
        snapshotRevision,
        context: contextWithNotices,
        stats,
        ...(fallbackUsage ? { usage: fallbackUsage } : {}),
        totalActiveMs,
        ...(toolNames !== undefined ? { toolNames } : {}),
        ...(wrapperRebuilt ? { wrapperRebuilt: true } : {}),
      };
    };

    const isSync = searchParams.get("sync") === "1";
    if (isSync) {
      const baseRevision = searchParams.get("baseRevision");
      const scope: SessionSyncScope = {
        sessionId: id,
        summaryTree,
        tail,
        deferThinking,
        deferMedia: deferToolResultImages,
        deferToolResults,
      };
      const syncResponse = await negotiateSessionSync({
        sessionId: id,
        filePath,
        baseRevision,
        scope,
        isLive: Boolean(liveRpc),
        isRunning: Boolean(liveRpc?.isRunning()),
        getFileFingerprint: getSessionFileFingerprint,
        buildSnapshot,
        isStableRead: () => {
          const currentRaw = getRpcSession(id);
          const currentAlive = currentRaw?.isAlive() ? currentRaw : undefined;
          if (isSessionReadStable(liveWrapper, currentAlive)) return true;
          if (!liveRpc && !selectSessionReadRuntime(currentAlive)) {
            liveWrapper = currentAlive;
            return true;
          }
          return false;
        },
      });
      if (req.signal.aborted) throw new HistoryAbortedError();
      const res = jsonResponse(req, syncResponse, {
        headers: {
          "Cache-Control": "private, no-store",
          "X-Pi-Session-Sync": "1",
        },
      });
      return perf?.attach(res) ?? res;
    }

    const responseData = await buildSnapshot();
    if (req.signal.aborted) throw new HistoryAbortedError();
    return perf?.attach(jsonResponse(req, responseData)) ?? jsonResponse(req, responseData);
  } catch (error) {
    const err = error as { name?: string; statusCode?: number; message?: string };
    const status = req.signal.aborted || err?.name === "HistoryAbortedError" ? 499 : (err?.statusCode ?? 500);
    const headers = status === 503 ? { "Retry-After": "1" } : undefined;
    return NextResponse.json({ error: err?.message || String(error) }, { status, headers });
  }
}

// PATCH /api/sessions/[id]  body: { name?: string; action?: string }
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const { denied } = await authorizeRequestSessionAccess(req, id);
  if (denied) {
    return NextResponse.json({ error: "当前账号无权修改该会话" }, { status: 403 });
  }
  try {
    const bodyValue = await req.json();
    if (!bodyValue || typeof bodyValue !== "object" || Array.isArray(bodyValue)) {
      return NextResponse.json({ error: "请求格式不正确" }, { status: 400 });
    }
    const body = bodyValue as Record<string, unknown>;
    if (isAcpSessionId(id)) {
      if (typeof body.name === "string" && body.name.trim()) {
        const runtime = await (await import("@/lib/execution-engines/acp-engine")).getAcpRuntime(id);
        await runtime.send({ type: "set_session_name", name: body.name.trim() });
        return NextResponse.json({ ok: true });
      }
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }
    if (isCodexSessionId(id)) {
      const hasExpectedSource = Object.prototype.hasOwnProperty.call(body, "expectedSource");
      if (typeof body.action === "string" && ["pin", "unpin", "archive", "unarchive", "read", "unread"].includes(body.action)) {
        try {
          const expectedSource = parseCodexSessionSourceCondition(body);
          const { messageActionCodexSession } = await import("@/lib/execution-engines/codex-engine");
          const result = await messageActionCodexSession(
            id, body.action as "pin" | "unpin" | "archive" | "unarchive" | "read" | "unread", undefined, expectedSource,
          );
          return NextResponse.json(result);
        } catch (error: unknown) {
          const failure = error as { status?: number; statusCode?: number; dispatched?: boolean };
          const status = Number(failure?.status ?? failure?.statusCode ?? 502);
          return NextResponse.json(
            {
              error: error instanceof Error ? error.message : "Codex 操作失败",
              ...(hasExpectedSource ? { accepted: failure?.dispatched === false ? false : null } : {}),
            },
            { status: status >= 400 && status <= 599 ? status : 502 },
          );
        }
      }
      if (hasExpectedSource) {
        return NextResponse.json(
          { error: "expectedSource 仅支持带来源条件的 Codex 会话操作", accepted: false },
          { status: 400 },
        );
      }
      if (typeof body.name === "string") {
        const { renameCodexSession } = await import("@/lib/execution-engines/codex-engine");
        await renameCodexSession(id, body.name);
        return NextResponse.json({ ok: true });
      }
      return NextResponse.json({ error: "name or valid action is required" }, { status: 400 });
    }
    const name = body.name;
    if (typeof name !== "string") {
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }
    const trimmedName = name.trim();
    const liveRpc = getRpcSession(id);
    if (liveRpc?.isAlive()) {
      liveRpc.inner.setSessionName(trimmedName);
      if (liveRpc.sessionFile) {
        invalidateSessionManagerCache(liveRpc.sessionFile);
      }
      invalidateSessionListCache();
      return NextResponse.json({ ok: true });
    }
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    // PATCH writes via appendSessionInfo — open fresh, bypassing the cache.
    const sm = openSessionManager(filePath, { mutable: true });
    sm.appendSessionInfo(trimmedName);
    invalidateSessionManagerCache(filePath);
    invalidateSessionListCache();
    return NextResponse.json({ ok: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// DELETE /api/sessions/[id] uses the same guarded deletion owner as batch requests.
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { denied } = await authorizeRequestSessionAccess(_req, id);
  if (denied) {
    return NextResponse.json({ error: "当前账号无权删除该会话" }, { status: 403 });
  }
  if (isAcpSessionId(id)) {
    try {
      const { deleteAcpSession } = await import("@/lib/execution-engines/acp-engine");
      await deleteAcpSession(id);
      recordConfirmedExternalSessionDeletions([id], "api-single");
      return NextResponse.json({ ok: true, deletedSessionIds: [id] });
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "删除会话失败，请稍后重试" },
        { status: (error as { status?: number }).status || 502 });
    }
  }
  if (isCodexSessionId(id)) {
    try {
      const { deleteCodexSession } = await import("@/lib/execution-engines/codex-engine");
      await deleteCodexSession(id);
      recordConfirmedExternalSessionDeletions([id], "api-single");
      return NextResponse.json({ ok: true, deletedSessionIds: [id] });
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "删除会话失败，请稍后重试" },
        { status: (error as { status?: number }).status || 502 });
    }
  }
  try {
    const { results, deletedSessionIds, auditWarning } = await deleteSessions([id], { origin: "api-single" });
    const result = results[0];
    if (result.missing) {
      const tombstone = findSessionDeletionTombstone(id);
      if (tombstone) {
        return NextResponse.json(
          { error: "Session deleted", code: "session_deleted", deletedAt: tombstone.deletedAt },
          { status: 410, headers: { "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 500 });
    return NextResponse.json({
      ok: true,
      deletedSessionIds,
      ...(auditWarning ? { auditWarning } : {}),
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withConnectionDiagnostics(request, async () => {
    const { id } = await context.params;
    const { denied } = await authorizeRequestSessionAccess(request, id);
    if (denied) {
      return NextResponse.json({ error: "当前账号无权读取该会话" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    return handleGet(request, context);
  });
}
