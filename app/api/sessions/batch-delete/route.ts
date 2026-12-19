import { decodeCodexSessionId } from "@/lib/codex-connection-session-id";
import { NextResponse } from "next/server";
import { deleteSessions } from "@/lib/session-delete";
import { recordConfirmedExternalSessionDeletions } from "@/lib/session-deletion-audit";
import { isCodexSessionId } from "@/lib/execution-engine-settings";
import { decodeAcpSessionId, isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { createBatchDeleteStream, executeBatchDelete } from "@/lib/session-batch-delete";
import { canUserAccessSession } from "@/lib/web-session-access";
import { resolveRequestWebUser } from "@/lib/web-users";

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "无效的删除请求" }, { status: 400 });
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "无效的删除请求" }, { status: 400 });
  }

  const rawObj = body as Record<string, unknown>;

  if ("stream" in rawObj && typeof rawObj.stream !== "boolean") {
    return NextResponse.json({ error: "stream 参数若存在必须为布尔值" }, { status: 400 });
  }

  const ids = rawObj.ids;
  const stream = rawObj.stream === true;

  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100 || ids.some((id) =>
    typeof id !== "string" || id.length === 0 || id.length > 200 || /[\/\\\0]/.test(id))) {
    return NextResponse.json({ error: "每批需提供 1 至 100 个有效会话 ID" }, { status: 400 });
  }

  const webUser = resolveRequestWebUser(req);
  if (webUser?.role === "member") {
    for (const id of ids as string[]) {
      if (!(await canUserAccessSession(id, webUser))) {
        return NextResponse.json({ error: "包含当前账号无权删除的会话" }, { status: 403 });
      }
    }
  }

  for (const id of ids as string[]) {
    if (isCodexSessionId(id)) {
      try { decodeCodexSessionId(id); }
      catch { return NextResponse.json({ error: "Codex 会话标识格式不正确" }, { status: 400 }); }
    } else if (isAcpSessionId(id)) {
      try { decodeAcpSessionId(id); }
      catch { return NextResponse.json({ error: "Antigravity ACP 会话标识格式不正确" }, { status: 400 }); }
    }
  }

  if (stream) {
    const readableStream = createBatchDeleteStream(ids, {
      signal: req.signal,
      origin: "api-batch",
    });
    return new Response(readableStream, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  }

  const hasExternal = ids.some((id) => isCodexSessionId(id) || isAcpSessionId(id));
  if (!hasExternal) {
    try { return NextResponse.json(await deleteSessions(ids, { origin: "api-batch" })); }
    catch (error) {
      return NextResponse.json({ results: ids.map((id) => ({ id, ok: false, state: "failed", error: String(error) })), deletedSessionIds: [] });
    }
  }

  const dispatched = new Set<string>();
  const observedResults = new Map<string, { id: string; ok: boolean; state: string; missing?: boolean; error?: string }>();
  const observedDeleted = new Set<string>();
  try {
    const { results, deletedSessionIds, auditWarning } = await executeBatchDelete(ids, {
      signal: req.signal,
      origin: "api-batch",
      onFrame(frame) {
        if (frame.type === "item-start") dispatched.add(frame.id);
        if (frame.type === "result") {
          observedResults.set(frame.result.id, frame.result);
          frame.deletedSessionIds.forEach((id) => observedDeleted.add(id));
        }
      },
    });

    const resultsMap = new Map(results.map((r) => [r.id, r]));
    const rows = ids.map((id) => resultsMap.get(id) || { id, ok: false, state: "not_started", error: "未派发删除" });
    const externalDeletedIds = deletedSessionIds.filter((id) => isCodexSessionId(id) || isAcpSessionId(id));
    if (externalDeletedIds.length > 0) recordConfirmedExternalSessionDeletions(externalDeletedIds, "api-batch");
    return NextResponse.json({
      results: rows,
      deletedSessionIds,
      ...(auditWarning ? { auditWarning } : {}),
    });
  } catch {
    // Preserve confirmed facts and mark only dispatched unresolved IDs unknown.
    const rows = ids.map((id) => observedResults.get(id) ?? (dispatched.has(id)
      ? { id, ok: false, state: "unknown", error: "删除结果待核对；不会自动重试" }
      : { id, ok: false, state: "not_started", error: "尚未派发删除" }));
    const partialDeleted = [...observedDeleted];
    const externalDeletedIds = partialDeleted.filter((id) => isCodexSessionId(id) || isAcpSessionId(id));
    if (externalDeletedIds.length > 0) recordConfirmedExternalSessionDeletions(externalDeletedIds, "api-batch");
    return NextResponse.json({ results: rows, deletedSessionIds: partialDeleted });
  }
}
