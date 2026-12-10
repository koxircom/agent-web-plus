import { readExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { NextResponse } from "next/server";
import { listAllSessions } from "@/lib/session-reader";
import { searchSessionContents, searchSingleSessionContents } from "@/lib/session-search";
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
    if (connectionId && requestedEngine === "pi") return NextResponse.json({ error: "connectionId 仅支持 Codex" }, { status: 400, headers });
    const engine = connectionId ? "codex" : requestedEngine || (await readExecutionEngineSettings()).defaultEngine;
    if (sessionId) {
      if (!query || request.signal.aborted || engine === "codex") {
        return NextResponse.json({ results: [], truncated: false }, { headers });
      }
      const webUser = resolveRequestWebUser(request);
      const allSessions = await listAllSessions();
      const sessions = webUser?.role === "member" ? filterSessionsForUser(allSessions, webUser) : allSessions;
      const target = sessions.find((s) => s.id === sessionId);
      if (!target) {
        return NextResponse.json({ results: [], truncated: false }, { headers });
      }
      return NextResponse.json(await searchSingleSessionContents(target, query, request.signal), { headers });
    }
    if (engine === "codex") return NextResponse.json(await (await import("@/lib/execution-engines/codex-engine")).searchCodexSessions(query, request.signal, connectionId), { headers });
    // Search the current catalog generation before applying newest-first file,
    // byte, result, and time caps. A stale catalog can omit sessions created
    // while its background rebuild is pending.
    const webUser = resolveRequestWebUser(request);
    const allSessions = query && !request.signal.aborted ? await listAllSessions() : [];
    const sessions = webUser?.role === "member" ? filterSessionsForUser(allSessions, webUser) : allSessions;
    return NextResponse.json(await searchSessionContents(sessions, query, request.signal), { headers });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500, headers });
  }
}
