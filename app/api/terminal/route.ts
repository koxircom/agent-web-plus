import { stat } from "fs/promises";
import { resolve } from "path";
import { NextResponse } from "next/server";
import { getAllowedFileRootsForRequest, isExistingFilePathAllowed } from "@/lib/file-access";
import { createTerminal, getTerminalCwd } from "@/lib/terminal-manager";
import { getTerminalOwner, isTerminalVisibleToUser, recordTerminalOwner } from "@/lib/web-session-owners";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const body = await req.json() as { id?: unknown; cwd?: unknown; cols?: unknown; rows?: unknown };
    if (body.id !== undefined && (typeof body.id !== "string" || !/^[a-f0-9]{32}$/.test(body.id))) {
      return NextResponse.json({ error: "Invalid terminal id" }, { status: 400 });
    }
    if (typeof body.cwd !== "string" || !body.cwd.trim()) {
      return NextResponse.json({ error: "cwd required" }, { status: 400 });
    }
    const cwd = resolve(body.cwd);
    if (!(await stat(cwd)).isDirectory()) {
      return NextResponse.json({ error: "cwd must be a directory" }, { status: 400 });
    }
    const roots = await getAllowedFileRootsForRequest(req);
    if (!isExistingFilePathAllowed(cwd, roots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    const user = resolveRequestWebUser(req);
    const requestedId = typeof body.id === "string" ? body.id : undefined;
    const existingCwd = requestedId ? getTerminalCwd(requestedId) : undefined;
    if (requestedId && existingCwd !== undefined) {
      if (user && !isTerminalVisibleToUser(requestedId, user, existingCwd)) {
        return NextResponse.json({ error: "Access denied" }, { status: 403 });
      }
    }
    const id = createTerminal(
      cwd,
      typeof body.cols === "number" ? body.cols : 80,
      typeof body.rows === "number" ? body.rows : 24,
      requestedId,
    );
    if (user && (existingCwd === undefined || !getTerminalOwner(id))) {
      recordTerminalOwner(id, user.username);
    }
    return NextResponse.json({ id });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
