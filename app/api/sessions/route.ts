import { CodexBridgeError } from "@/lib/execution-engines/codex-bridge-client";
import { NextResponse } from "next/server";
import { jsonResponse } from "@/lib/json-response";
import { readSessionList } from "@/lib/session-list";
import { startServerPerf } from "@/lib/perf";
import { beginTrackedHttpRequest } from "@/lib/runtime-telemetry";
import { filterSessionsForUser } from "@/lib/web-session-owners";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const perf = startServerPerf("GET /api/sessions");
  const endTrack = beginTrackedHttpRequest("GET /api/sessions");
  try {
    const searchParams = new URL(req.url).searchParams;
    const force = searchParams.get("force") === "1";
    // `summary=1` serves header/stat metadata so the sidebar can paint without
    // waiting for every session transcript to be parsed.
    const summary = searchParams.get("summary") === "1";
    perf?.span("start");
    const requestedEngine = searchParams.get("engine");
    const rawConnectionId = searchParams.get("connectionId");
    if (rawConnectionId !== null && !rawConnectionId.trim()) return NextResponse.json({ error: "connectionId 无效" }, { status: 400 });
    const connectionId = rawConnectionId || undefined;
    if (connectionId && requestedEngine === "pi") return NextResponse.json({ error: "connectionId 仅支持 Codex" }, { status: 400 });
    const engine = connectionId ? "codex" : requestedEngine === "pi" || requestedEngine === "codex" || requestedEngine === "acp" ? requestedEngine : undefined;
    const isArchived = searchParams.get("archived") === "true";
    let data;
    if (engine === "codex" && (isArchived || connectionId)) {
      const rawOffset = searchParams.get("offset");
      const offset = rawOffset !== null && !Number.isNaN(Number(rawOffset)) ? Number(rawOffset) : undefined;
      const rawLimit = searchParams.get("limit");
      const limit = rawLimit !== null && !Number.isNaN(Number(rawLimit)) ? Number(rawLimit) : undefined;
      const { listCodexSessions } = await import("@/lib/execution-engines/codex-engine");
      data = await listCodexSessions({ archived: isArchived, offset, limit, force, connectionId });
    } else {
      data = await readSessionList({ summary, force, engine });
    }
    const webUser = resolveRequestWebUser(req);
    if (webUser?.role === "member" && data && Array.isArray((data as { sessions?: unknown[] }).sessions)) {
      const typed = data as { sessions: Array<{ id: string; cwd?: string }> };
      data = { ...data, sessions: filterSessionsForUser(typed.sessions, webUser) };
    }
    perf?.span("scan+projects");
    return perf?.attach(jsonResponse(
      req,
      data,
      { headers: { "Cache-Control": "no-store" } },
    )) ?? jsonResponse(
      req,
      data,
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    // Preserve transport status only for the trusted typed bridge error.
    // Plain errors (including status-like strings or objects) remain HTTP 500.
    const status = error instanceof CodexBridgeError && Number.isInteger(error.status)
      && error.status >= 400 && error.status <= 599 ? error.status : 500;
    return NextResponse.json(
      { error: String(error) },
      { status, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    endTrack();
  }
}
