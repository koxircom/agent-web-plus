import { resolveMemberSafeHomeCwd } from "@/lib/codex-workspace-access";
import { readExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { resolveRequestWebUser } from "@/lib/web-users";
import { NextResponse } from "next/server";
import { homedir } from "os";

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const requested = params.get("engine");
  const rawConnectionId = params.get("connectionId");
  if (rawConnectionId !== null && !rawConnectionId.trim()) return NextResponse.json({ error: "connectionId 无效" }, { status: 400 });
  const connectionId = rawConnectionId || undefined;
  if (connectionId && requested === "pi") return NextResponse.json({ error: "connectionId 仅支持 Codex" }, { status: 400 });
  const webUser = resolveRequestWebUser(req);
  const engine = connectionId ? "codex" : requested === "pi" || requested === "codex" ? requested : (await readExecutionEngineSettings()).defaultEngine;
  if (engine === "codex") {
    const projects = await (await import("@/lib/execution-engines/codex-engine")).codexProjects(connectionId);
    if (webUser?.role === "member") {
      return Response.json({ home: resolveMemberSafeHomeCwd(webUser, projects.map((p) => p.cwd)) });
    }
    return Response.json({ home: projects[0]?.cwd || "" });
  }
  if (webUser?.role === "member") {
    return NextResponse.json({ home: resolveMemberSafeHomeCwd(webUser) });
  }
  return NextResponse.json({ home: homedir() });
}
