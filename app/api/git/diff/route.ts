import { codexGitDiff, codexWorkspaceErrorStatus, resolveCodexWorkspaceConnectionId, shouldUseCodexWorkspace } from "@/lib/execution-engines/codex-files";
import { lstatSync } from "fs";
import path from "path";
import { NextRequest, NextResponse } from "next/server";
import { getAllowedFileRootsForRequest, isExistingFilePathAllowed, isFilePathAllowed, isWindowsAbsolutePath } from "@/lib/file-access";
import { getGitFileDiff } from "@/lib/git-changes";
import { hasParentDirectorySegment } from "@/lib/path-security";

function isDiffPathAllowed(filePath: string, allowedRoots: Set<string>): boolean {
  if (hasParentDirectorySegment(filePath)) return false;
  // Deleted files (and their parents) may be absent. Authorize the nearest
  // existing entry, but never walk past a dangling link or an access error.
  let candidate = filePath;
  while (isFilePathAllowed(candidate, allowedRoots)) {
    try {
      lstatSync(candidate);
      return isExistingFilePathAllowed(candidate, allowedRoots);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
    const parent = path.dirname(candidate);
    if (parent === candidate) return false;
    candidate = parent;
  }
  return false;
}

export async function GET(request: NextRequest) {
  try {
    const cwd = request.nextUrl.searchParams.get("cwd") ?? "";
    const filePath = request.nextUrl.searchParams.get("path") ?? "";
    if (!cwd || (!cwd.startsWith("/") && !isWindowsAbsolutePath(cwd))) {
      return NextResponse.json({ error: "cwd must be an absolute path" }, { status: 400 });
    }
    if (!filePath || (!filePath.startsWith("/") && !isWindowsAbsolutePath(filePath))) {
      return NextResponse.json({ error: "path must be an absolute path" }, { status: 400 });
    }

    const sessionId = request.nextUrl.searchParams.get("sessionId");
    const requestedEngine = request.nextUrl.searchParams.get("engine") ?? request.nextUrl.searchParams.get("executionEngine");
    const rawConnectionId = request.nextUrl.searchParams.get("connectionId");
    if (rawConnectionId !== null && !rawConnectionId.trim()) return NextResponse.json({ error: "connectionId 无效" }, { status: 400 });
    const connectionId = resolveCodexWorkspaceConnectionId(sessionId, rawConnectionId);
    if (await shouldUseCodexWorkspace(sessionId, requestedEngine, connectionId)) {
      const { authorizeCodexOrRemoteWorkspaceRequest } = await import("@/lib/codex-workspace-access");
      const denied = await authorizeCodexOrRemoteWorkspaceRequest(request, { targetPaths: [cwd, filePath], sessionId });
      if (denied) return denied;
      return NextResponse.json(await codexGitDiff(cwd, filePath, connectionId, sessionId));
    }
    const allowedRoots = await getAllowedFileRootsForRequest(request);
    if (!isFilePathAllowed(cwd, allowedRoots) || !isFilePathAllowed(filePath, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    // The cwd must resolve inside an allowed root. The file itself may no
    // longer exist when Git reports it as deleted; getGitFileDiff verifies
    // that the requested path belongs to this repository and its status.
    if (!isExistingFilePathAllowed(cwd, allowedRoots) || !isDiffPathAllowed(filePath, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    return NextResponse.json(await getGitFileDiff(cwd, filePath));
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
