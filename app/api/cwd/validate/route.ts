import { codexProjectKey } from "@/lib/execution-engines/codex-projection";
import { isNativeCodexPreferred } from "@/lib/execution-engines/codex-native-settings";
import { readExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { NextResponse } from "next/server";
import { statSync, type Stats } from "fs";
import { homedir } from "os";
import { isAbsolute, resolve } from "path";
import { errorMessage } from "@/lib/errors";
import { allowFileRoot } from "@/lib/file-access";
import { isCwdAllowedForUser, resolveRequestWebUser } from "@/lib/web-users";
import { cwdMissingBody } from "@/lib/missing-cwd";
import { projectIdentityKey } from "@/lib/project-identity";
import { resolveProject } from "@/lib/worktree";
import { isRemoteAcpSettings, isWindowsDrivePath } from "@/lib/cwd-os";
import { readAcpSettings } from "@/lib/execution-engines/acp-settings";

function normalizeCwd(cwd: string): string {
  if (cwd === "~") return homedir();
  if (cwd.startsWith("~/")) return resolve(homedir(), cwd.slice(2));
  return isAbsolute(cwd) ? cwd : resolve(cwd);
}

// POST /api/cwd/validate  body: { cwd: string }
// Validates a candidate workspace before the UI selects it.
export async function POST(req: Request) {
  try {
    const body = await req.json() as { cwd?: unknown; engine?: unknown; connectionId?: unknown };
    const cwd = typeof body.cwd === "string" ? body.cwd.trim() : "";
    if (body.connectionId !== undefined && (typeof body.connectionId !== "string" || !body.connectionId.trim() || body.engine === "pi")) {
      return NextResponse.json({ error: "Codex connectionId 无效或与 engine 冲突" }, { status: 400 });
    }
    const connectionId = body.connectionId as string | undefined;
    const engine = connectionId ? "codex" : body.engine === "pi" || body.engine === "codex" || body.engine === "acp" ? body.engine : (await readExecutionEngineSettings()).defaultEngine;
    const webUser = resolveRequestWebUser(req);
    if (engine === "codex" && !(await isNativeCodexPreferred(connectionId))) {
      if (webUser?.role === "member" && (!cwd || !isCwdAllowedForUser(cwd, webUser))) {
        return NextResponse.json({ error: "当前账号无权访问该工作区目录" }, { status: 403 });
      }
      const projects = await (await import("@/lib/execution-engines/codex-engine")).codexProjects(connectionId);
      const hasTraversal = cwd.split(/[\\/]+/).some(part => part === "." || part === "..");
      const project = hasTraversal ? undefined : projects.filter(p => p.cwd === cwd || cwd.startsWith(p.cwd.replace(/\/$/, "") + "/"))
        .sort((a, b) => b.cwd.length - a.cwd.length)[0];
      if (project) {
        return Response.json({ success: true, cwd, projectRoot: project.cwd, projectKey: codexProjectKey(project.cwd), codexWorkspaceKey: project.key });
      }
      try {
        const { validateCodexCwd } = await import("@/lib/execution-engines/codex-workspaces");
        const validated = await validateCodexCwd(cwd, connectionId);
        if (webUser?.role === "member" && !isCwdAllowedForUser(validated.cwd, webUser)) {
          return NextResponse.json({ error: "当前账号无权访问该工作区目录" }, { status: 403 });
        }
        return Response.json({ success: true, cwd: validated.cwd, projectRoot: validated.projectRoot, projectKey: codexProjectKey(validated.projectRoot), codexWorkspaceKey: validated.projectKey });
      } catch {
        return Response.json({ error: "请选择 Codex 服务配置的工作区" }, { status: 400 });
      }
    }

    if (!cwd) {
      return NextResponse.json({ error: "Path is required" }, { status: 400 });
    }
    if (process.platform !== "win32" && isWindowsDrivePath(cwd)) {
      if (webUser?.role === "member" && !isCwdAllowedForUser(cwd, webUser)) {
        return NextResponse.json({ error: "当前账号无权访问该工作区目录" }, { status: 403 });
      }
      if (engine === "acp" && isRemoteAcpSettings(await readAcpSettings())) {
        return NextResponse.json({ success: true, cwd, projectRoot: cwd, projectKey: cwd, remote: true });
      }
      return NextResponse.json(cwdMissingBody(cwd), { status: 400 });
    }

    const normalizedCwd = normalizeCwd(cwd);
    if (webUser?.role === "member" && !isCwdAllowedForUser(normalizedCwd, webUser)) {
      return NextResponse.json({ error: "当前账号无权访问该工作区目录" }, { status: 403 });
    }
    let stat: Stats;
    try {
      stat = statSync(normalizedCwd);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return NextResponse.json(cwdMissingBody(cwd), { status: 400 });
      return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
    }

    if (!stat.isDirectory()) {
      return NextResponse.json({ error: `Path is not a directory: ${cwd}` }, { status: 400 });
    }

    allowFileRoot(normalizedCwd);
    const project = await resolveProject(normalizedCwd);
    return NextResponse.json({
      success: true,
      cwd: normalizedCwd,
      projectRoot: project.projectRoot,
      projectKey: projectIdentityKey(project.projectRoot),
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
