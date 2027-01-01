import fs from "fs";
import { NextRequest, NextResponse } from "next/server";
import { getAllowedFileRootsForRequest, isExistingFilePathAllowed, isFilePathAllowed, isWindowsAbsolutePath } from "@/lib/file-access";
import { getGitStatus } from "@/lib/git-changes";
import { authorizeCodexOrRemoteWorkspaceRequest } from "@/lib/codex-workspace-access";
import { codexGitStatus, codexWorkspaceErrorStatus, resolveCodexWorkspaceConnectionId, shouldUseCodexWorkspace } from "@/lib/execution-engines/codex-files";

export async function GET(request: NextRequest) {
  try {
    const cwd = request.nextUrl.searchParams.get("cwd") ?? "";
    if (!cwd || (!cwd.startsWith("/") && !isWindowsAbsolutePath(cwd))) {
      return NextResponse.json({ error: "cwd must be an absolute path" }, { status: 400 });
    }

    const sessionId = request.nextUrl.searchParams.get("sessionId");
    const requestedEngine = request.nextUrl.searchParams.get("engine") ?? request.nextUrl.searchParams.get("executionEngine");
    const rawConnectionId = request.nextUrl.searchParams.get("connectionId");
    if (rawConnectionId !== null && !rawConnectionId.trim()) return NextResponse.json({ error: "connectionId 无效" }, { status: 400 });
    const connectionId = resolveCodexWorkspaceConnectionId(sessionId, rawConnectionId);
    if (await shouldUseCodexWorkspace(sessionId, requestedEngine, connectionId)) {
      const denied = await authorizeCodexOrRemoteWorkspaceRequest(request, { targetPaths: [cwd], sessionId });
      if (denied) return denied;
      return NextResponse.json(await codexGitStatus(cwd, connectionId || undefined, sessionId));
    }

    const allowedRoots = await getAllowedFileRootsForRequest(request);
    if (!isFilePathAllowed(cwd, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(cwd);
    } catch {
      return NextResponse.json({ error: "Directory not found" }, { status: 404 });
    }
    if (!stat.isDirectory()) {
      return NextResponse.json({ error: "Not a directory" }, { status: 400 });
    }
    if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    return NextResponse.json(await getGitStatus(cwd, request.signal));
  } catch (error) {
    if (error instanceof RangeError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const codexStatus = codexWorkspaceErrorStatus(error);
    if (codexStatus !== undefined) {
      return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: codexStatus });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
