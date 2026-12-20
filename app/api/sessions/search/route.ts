import { readExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { NextResponse } from "next/server";
import { listAllSessions } from "@/lib/session-reader";
import { searchSessionContents, searchSingleSessionContents, type SessionSearchResponse } from "@/lib/session-search";
import { startSessionSearchIndexWarmup } from "@/lib/session-search-index-warmup";
import { canUserAccessSession } from "@/lib/web-session-access";
import { filterSessionsForUser } from "@/lib/web-session-owners";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = (params.get("q") ?? "").trim();
  const sessionId = (params.get("sessionId") ?? "").trim();
  const headers = { "Cache-Control": "no-store" };
  if (query.length > 200) {
    return NextResponse.json({ error: "Search query exceeds 200 characters" }, { status: 400, headers });
  }
  try {
    const requestedEngine = params.get("engine");
    const rawConnectionId = params.get("connectionId");
    if (rawConnectionId !== null && !rawConnectionId.trim()) return NextResponse.json({ error: "connectionId 无效" }, { status: 400, headers });
    const connectionId = rawConnectionId || undefined;
    const webUser = resolveRequestWebUser(request);
    if (connectionId && (requestedEngine === "pi" || requestedEngine === "acp")) {
      return NextResponse.json({ error: "connectionId 仅支持 Codex" }, { status: 400, headers });
    }
    const engine = connectionId ? "codex" : requestedEngine || (await readExecutionEngineSettings()).defaultEngine;
    const filterSearchPayloadForMember = async (
      payload: SessionSearchResponse,
    ): Promise<SessionSearchResponse> => {
      if (webUser?.role !== "member" || !Array.isArray(payload.results)) return payload;
      const visible = [];
      for (const item of payload.results) {
        const sid = typeof item?.session?.id === "string" ? item.session.id : "";
        if (sid && (await canUserAccessSession(sid, webUser, item?.session?.cwd))) {
          visible.push(item);
        }
      }
      return { ...payload, results: visible };
    };
    if (sessionId) {
      if (!query || request.signal.aborted || engine === "codex") {
        return NextResponse.json({ results: [], truncated: false }, { headers });
      }
      if (engine === "acp" || isAcpSessionId(sessionId)) {
        if (webUser?.role === "member" && !(await canUserAccessSession(sessionId, webUser))) {
          return NextResponse.json({ results: [], truncated: false }, { headers });
        }
        return NextResponse.json(
          await filterSearchPayloadForMember(
            await (await import("@/lib/execution-engines/acp-engine")).searchAcpSessions(query, request.signal, sessionId),
          ),
          { headers },
        );
      }
      const allSessions = await listAllSessions();
      const sessions = webUser?.role === "member" ? filterSessionsForUser(allSessions, webUser) : allSessions;
      const target = sessions.find((s) => s.id === sessionId);
      if (!target) {
        return NextResponse.json({ results: [], truncated: false }, { headers });
      }
      return NextResponse.json(await searchSingleSessionContents(target, query, request.signal), { headers });
    }
    if (engine === "codex") {
      return NextResponse.json(
        await filterSearchPayloadForMember(
          await (await import("@/lib/execution-engines/codex-engine")).searchCodexSessions(query, request.signal, connectionId),
        ),
        { headers },
      );
    }
    if (engine === "acp") {
      return NextResponse.json(
        await filterSearchPayloadForMember(
          await (await import("@/lib/execution-engines/acp-engine")).searchAcpSessions(query, request.signal),
        ),
        { headers },
      );
    }
    // Search the current catalog generation before applying newest-first file,
    // byte, result, and time caps. A stale catalog can omit sessions created
    // while its background rebuild is pending.
    const allSessions = query && !request.signal.aborted ? await listAllSessions() : [];
    if (allSessions.length > 0) {
      // Fire-and-forget: refreshes the persistent index and prunes rows for
      // sessions deleted/renamed out of the authoritative catalog.
      startSessionSearchIndexWarmup({ sessions: allSessions, source: "route", reconcile: true });
    }
    const sessions = webUser?.role === "member" ? filterSessionsForUser(allSessions, webUser) : allSessions;
    return NextResponse.json(await searchSessionContents(sessions, query, request.signal), { headers });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500, headers });
  }
}
