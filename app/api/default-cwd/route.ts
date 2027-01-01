import { resolveExecutionEngine } from "@/lib/execution-engine-context";
import { readExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { isNativeCodexPreferred } from "@/lib/execution-engines/codex-native-settings";
import { NextResponse } from "next/server";
import { mkdirSync } from "fs";
import { resolveMemberSafeHomeCwd } from "@/lib/codex-workspace-access";
import { allowFileRoot } from "@/lib/allowed-roots";
import { defaultCwdPath } from "@/lib/default-cwd";
import { getMemberWhitelistRoots, isCwdAllowedForUser, resolveRequestWebUser } from "@/lib/web-users";

// POST /api/default-cwd
// Creates ~/pi-cwd/<YYYYMMDD> (local date) if it doesn't exist and returns the path.
// The client then selects it through /api/cwd/validate like any other directory.
export async function POST(req: Request) {
  const params = new URL(req.url).searchParams;
  const rawConnectionId = params.get("connectionId");
  if (rawConnectionId !== null && !rawConnectionId.trim()) return Response.json({ error: "connectionId 无效" }, { status: 400 });
  const connectionId = rawConnectionId || undefined;
  let engine;
  try {
    if (connectionId && params.get("engine") === "pi") throw new Error("connectionId 仅支持 Codex");
    engine = resolveExecutionEngine(connectionId ? "codex" : params.get("engine"), (await readExecutionEngineSettings()).defaultEngine);
  }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
  const user = resolveRequestWebUser(req);
  if (engine === "codex" && !(await isNativeCodexPreferred(connectionId))) {
    const projects = await (await import("@/lib/execution-engines/codex-engine")).codexProjects(connectionId);
    if (user?.role === "member") {
      const permitted = projects.find((p) => isCwdAllowedForUser(p.cwd, user));
      if (permitted) return Response.json({ cwd: permitted.cwd });
      const fallback = resolveMemberSafeHomeCwd(user);
      if (fallback) return Response.json({ cwd: fallback });
      return Response.json({ error: "当前账号尚未配置允许的 Codex 工作目录" }, { status: 403 });
    }
    if (!projects[0]) return Response.json({ error: "Codex 尚未配置工作区" }, { status: 409 });
    return Response.json({ cwd: projects[0].cwd });
  }
  try {
    if (user?.defaultCwd && (user.role !== "member" || isCwdAllowedForUser(user.defaultCwd, user))) {
      return NextResponse.json({ cwd: user.defaultCwd });
    }
    if (user && user.role === "member") {
      const whitelist = [...getMemberWhitelistRoots(user)];
      if (whitelist[0]) return NextResponse.json({ cwd: whitelist[0] });
      return NextResponse.json({ error: "当前账号尚未配置允许的工作目录" }, { status: 403 });
    }
    const dir = defaultCwdPath();
    mkdirSync(dir, { recursive: true });
    allowFileRoot(dir);
    return NextResponse.json({ cwd: dir });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
