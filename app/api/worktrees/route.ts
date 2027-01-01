import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { isCwdCompatibleWithLocalServer } from "@/lib/cwd-os";
import { addWorktree, diagnoseWorktrees, findCurrentWorktreePath, removeWorktree, resolveProject } from "@/lib/worktree";
import { allowFileRoot, getAllowedFileRootsForRequest, isExistingFilePathAllowed, isFilePathAllowed } from "@/lib/file-access";
import { cwdMissingBody } from "@/lib/missing-cwd";
import { projectIdentityKey } from "@/lib/project-identity";
import { authorizeCodexOrRemoteWorkspaceRequest } from "@/lib/codex-workspace-access";
import { isNativeCodexPreferred } from "@/lib/execution-engines/codex-native-settings";

/** Same gate as /api/files: only session cwds / project roots / explicitly
 *  allowed dirs may be inspected or mutated through this endpoint. */
async function checkCwdAllowed(req: Request, cwd: string): Promise<NextResponse | null> {
  const allowedRoots = await getAllowedFileRootsForRequest(req);
  if (!isFilePathAllowed(cwd, allowedRoots) || !isExistingFilePathAllowed(cwd, allowedRoots)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  return null;
}

// GET /api/worktrees?cwd=  →  { projectRoot, projectKey, isGit, isTopLevel, currentWorktreePath, worktrees }
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const cwd = url.searchParams.get("cwd");
    const requestedEngine = url.searchParams.get("engine");
    const connectionId = url.searchParams.get("connectionId");
    if (connectionId !== null && !connectionId.trim()) return NextResponse.json({ error: "connectionId 无效" }, { status: 400 });
    if (connectionId && requestedEngine === "pi") return NextResponse.json({ error: "connectionId 仅支持 Codex" }, { status: 400 });
    const engine = connectionId ? "codex" : requestedEngine;
    if (!cwd) {
      return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    }
    if (engine === "codex" && !(await isNativeCodexPreferred(connectionId))) {
      const denied = await authorizeCodexOrRemoteWorkspaceRequest(req, { targetPaths: [cwd] });
      if (denied) return denied;
      const { fetchCodexWorktrees } = await import("@/lib/execution-engines/codex-workspaces");
      const data = await fetchCodexWorktrees(cwd, connectionId || undefined);
      return NextResponse.json(data);
    }
    if (!isCwdCompatibleWithLocalServer(cwd)) {
      const denied = await authorizeCodexOrRemoteWorkspaceRequest(req, { targetPaths: [cwd] });
      if (denied) return denied;
      return NextResponse.json({
        projectRoot: cwd,
        projectKey: cwd,
        isGit: false,
        gitAvailable: false,
        unavailableReason: "remote-windows",
        unavailableMessage: "远程 Windows 工作区暂不支持容器侧 Git 工作树",
        isTopLevel: true,
        currentWorktreePath: null,
        worktrees: [],
      });
    }
    if (!existsSync(cwd) && isFilePathAllowed(cwd, await getAllowedFileRootsForRequest(req))) {
      return NextResponse.json(cwdMissingBody(cwd), { status: 400 });
    }
    const denied = await checkCwdAllowed(req, cwd);
    if (denied) return denied;

    const project = await resolveProject(cwd);
    // For a removed-worktree cwd (session of a deleted worktree), fall back
    // to the inferred project root so the switcher still shows the project.
    const diagnosis = await diagnoseWorktrees(existsSync(cwd) ? cwd : project.projectRoot);
    const worktrees = diagnosis.worktrees;
    const currentWorktreePath = diagnosis.isGit ? findCurrentWorktreePath(worktrees, cwd) : null;
    // Every listed path is a git-verified worktree of this project; allow the
    // file explorer to browse them even before they have any session (the
    // in-memory allowlist from addWorktree does not survive server restarts).
    for (const w of worktrees) allowFileRoot(w.path);
    return NextResponse.json({
      projectRoot: project.projectRoot,
      projectKey: projectIdentityKey(project.projectRoot),
      isGit: diagnosis.isGit,
      gitAvailable: diagnosis.gitAvailable,
      unavailableReason: diagnosis.unavailableReason,
      unavailableMessage: diagnosis.unavailableMessage,
      isTopLevel: project.isTopLevel,
      currentWorktreePath,
      worktrees,
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// POST /api/worktrees  body: { cwd, branch }  →  { path, branch }
export async function POST(req: Request) {
  try {
    const body = await req.json() as { cwd?: string; branch?: string; engine?: string; connectionId?: string };
    if (!body.cwd || typeof body.cwd !== "string") {
      return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    }
    if (!body.branch || typeof body.branch !== "string") {
      return NextResponse.json({ error: "branch is required" }, { status: 400 });
    }
    if (body.connectionId !== undefined && (typeof body.connectionId !== "string" || !body.connectionId.trim() || body.engine === "pi")) {
      return NextResponse.json({ error: "Codex connectionId 无效或与 engine 冲突" }, { status: 400 });
    }
    if ((body.connectionId || body.engine === "codex") && !(await isNativeCodexPreferred(body.connectionId))) {
      const denied = await authorizeCodexOrRemoteWorkspaceRequest(req, { targetPaths: [body.cwd] });
      if (denied) return denied;
      const { createCodexWorktree } = await import("@/lib/execution-engines/codex-workspaces");
      const result = await createCodexWorktree(body.cwd, body.branch, body.connectionId);
      return NextResponse.json(result);
    }
    const denied = await checkCwdAllowed(req, body.cwd);
    if (denied) return denied;
    if (!existsSync(body.cwd)) {
      return NextResponse.json({ error: `Directory does not exist: ${body.cwd}` }, { status: 400 });
    }

    const result = await addWorktree(body.cwd, body.branch);
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

// DELETE /api/worktrees  body: { cwd, path, force? }
export async function DELETE(req: Request) {
  try {
    const body = await req.json() as { cwd?: string; path?: string; force?: boolean; engine?: string };
    if (!body.cwd || typeof body.cwd !== "string") {
      return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    }
    if (body.engine === "codex" && !(await isNativeCodexPreferred())) {
      return NextResponse.json({ error: "Codex 执行端不支持通过网页删除工作树，请在 WSL 终端中管理" }, { status: 405 });
    }
    if (!body.path || typeof body.path !== "string") {
      return NextResponse.json({ error: "path is required" }, { status: 400 });
    }
    const denied = await checkCwdAllowed(req, body.cwd);
    if (denied) return denied;
    const allowedRoots = await getAllowedFileRootsForRequest(req);
    const pathAllowed = existsSync(body.path)
      ? isFilePathAllowed(body.path, allowedRoots) && isExistingFilePathAllowed(body.path, allowedRoots)
      : isFilePathAllowed(body.path, allowedRoots);
    if (!pathAllowed) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    await removeWorktree(body.cwd, body.path, body.force === true);
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // git refuses to remove dirty worktrees without --force; surface that so
    // the UI can offer a force-remove confirmation.
    const dirty = /contains modified or untracked files|is dirty/i.test(message);
    return NextResponse.json({ error: message, dirty }, { status: dirty ? 409 : 400 });
  }
}
