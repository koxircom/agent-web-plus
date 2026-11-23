import { readExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { NextResponse } from "next/server";
import { homedir } from "os";

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const requested = params.get("engine");
  const rawConnectionId = params.get("connectionId");
  if (rawConnectionId !== null && !rawConnectionId.trim()) return NextResponse.json({ error: "connectionId 无效" }, { status: 400 });
  const connectionId = rawConnectionId || undefined;
  if (connectionId && requested === "pi") return NextResponse.json({ error: "connectionId 仅支持 Codex" }, { status: 400 });
  const engine = connectionId ? "codex" : requested === "pi" || requested === "codex" ? requested : (await readExecutionEngineSettings()).defaultEngine;
  if (engine === "codex") {
    const projects = await (await import("@/lib/execution-engines/codex-engine")).codexProjects(connectionId);
    return Response.json({ home: projects[0]?.cwd || "" });
  }
  return NextResponse.json({ home: homedir() });
}
