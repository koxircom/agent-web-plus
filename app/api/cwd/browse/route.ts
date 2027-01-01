import { projectCodexDirectories } from "@/lib/execution-engines/codex-projection";
import { isNativeCodexPreferred } from "@/lib/execution-engines/codex-native-settings";
import { readExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { NextRequest, NextResponse } from "next/server";
import { stat } from "fs/promises";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { getMemberWhitelistRoots, isCwdAllowedForUser, resolveRequestWebUser } from "@/lib/web-users";
import { isPathWithinRoots } from "@/lib/path-security";
import path from "path";
import {
  createDirectory,
  getBrowseStartDirectory,
  getParentDirectory,
  listDirectories,
  listWindowsDrives,
  resolveDirectory,
  shouldShowWindowsDrivePicker,
} from "@/lib/directory-browser";

// GET /api/cwd/browse?path=...：列出文件系统中的可读子目录。
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const requested = url.searchParams.get("engine");
  const rawConnectionId = url.searchParams.get("connectionId");
  if (rawConnectionId !== null && !rawConnectionId.trim()) return NextResponse.json({ error: "connectionId 无效" }, { status: 400 });
  const connectionId = rawConnectionId || undefined;
  if (connectionId && requested === "pi") return NextResponse.json({ error: "connectionId 仅支持 Codex" }, { status: 400 });
  const engine = connectionId ? "codex" : requested === "pi" || requested === "codex" || requested === "acp" ? requested : (await readExecutionEngineSettings()).defaultEngine;
  const webUser = resolveRequestWebUser(request);
  if (engine === "codex" && !(await isNativeCodexPreferred(connectionId))) {
    const rawPath = url.searchParams.get("path");
    if (!rawPath || rawPath === "/") {
      const projects = await (await import("@/lib/execution-engines/codex-engine")).codexProjects(connectionId);
      const visibleProjects = webUser?.role === "member"
        ? projects.filter((p) => isCwdAllowedForUser(p.cwd, webUser))
        : projects;
      return Response.json(projectCodexDirectories(visibleProjects, "/"));
    }
    if (webUser?.role === "member" && !isCwdAllowedForUser(rawPath, webUser)) {
      return NextResponse.json({ error: "当前账号无权浏览该目录" }, { status: 403 });
    }
    try {
      const { browseCodexDirectories } = await import("@/lib/execution-engines/codex-workspaces");
      const result = await browseCodexDirectories(rawPath, connectionId);
      return Response.json(result);
    } catch (error) {
      const status = typeof (error as { status?: number })?.status === "number" ? (error as { status: number }).status : 500;
      const message = error instanceof Error ? error.message : String(error);
      return Response.json({ error: message }, { status });
    }
  }
  try {
    const requested = request.nextUrl.searchParams.get("path")?.trim();

    if (webUser?.role === "member") {
      const whitelist = [...getMemberWhitelistRoots(webUser)];
      if (!requested || requested === "/") {
        return NextResponse.json({
          path: "/",
          parentPath: null,
          directories: whitelist.map((dir) => ({ name: path.basename(dir) || dir, path: dir })),
        });
      }
      if (!isCwdAllowedForUser(requested, webUser)) {
        return NextResponse.json({ error: "当前账号无权浏览该目录" }, { status: 403 });
      }
      const resolved = await resolveDirectory(requested);
      if (!isCwdAllowedForUser(resolved, webUser)) {
        return NextResponse.json({ error: "当前账号无权浏览该目录" }, { status: 403 });
      }
      const directoryStat = await stat(resolved);
      if (!directoryStat.isDirectory()) {
        return NextResponse.json({ error: "Path is not a directory" }, { status: 400 });
      }
      const directories = await listDirectories(resolved);
      const rawParent = getParentDirectory(resolved);
      const whitelistSet = new Set(whitelist);
      const parentPath = rawParent && isPathWithinRoots(rawParent, whitelistSet) ? rawParent : "/";
      return NextResponse.json({ path: resolved, parentPath, directories });
    }

    if (shouldShowWindowsDrivePicker(requested)) {
      return NextResponse.json({
        path: "",
        parentPath: null,
        drives: await listWindowsDrives(),
        directories: [],
      });
    }

    const candidate = getBrowseStartDirectory(requested);

    let resolved: string;
    try {
      resolved = await resolveDirectory(candidate);
    } catch {
      return NextResponse.json({ error: "Directory does not exist" }, { status: 404 });
    }

    const directoryStat = await stat(resolved);
    if (!directoryStat.isDirectory()) {
      return NextResponse.json({ error: "Path is not a directory" }, { status: 400 });
    }

    const directories = await listDirectories(resolved);

    return NextResponse.json({
      path: resolved,
      parentPath: getParentDirectory(resolved),
      directories,
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// POST /api/cwd/browse  body: { path: string, name: string }
// Creates one direct child of the currently browsed directory.
export async function POST(request: Request) {
  const params = new URL(request.url).searchParams;
  const requested = params.get("engine");
  const connectionId = params.get("connectionId");
  if (connectionId !== null && !connectionId.trim()) return NextResponse.json({ error: "connectionId 无效" }, { status: 400 });
  if (connectionId && requested === "pi") return NextResponse.json({ error: "connectionId 仅支持 Codex" }, { status: 400 });
  const engine = connectionId ? "codex" : requested === "pi" || requested === "codex" || requested === "acp" ? requested : (await readExecutionEngineSettings()).defaultEngine;
  if (engine === "codex" && !(await isNativeCodexPreferred(connectionId))) {
    return Response.json({ error: "远程工作区由 Codex 服务管理，请先在执行端配置目录" }, { status: 409 });
  }
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }

  try {
    const body = await request.json() as { path?: unknown; name?: unknown };
    const parentPath = typeof body.path === "string" ? body.path.trim() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";

    if (!parentPath) {
      return NextResponse.json({ error: "Parent path is required" }, { status: 400 });
    }
    if (!name) {
      return NextResponse.json({ error: "Directory name is required" }, { status: 400 });
    }

    const webUser = resolveRequestWebUser(request);
    if (webUser?.role === "member" && !isCwdAllowedForUser(parentPath, webUser)) {
      return NextResponse.json({ error: "当前账号无权在该目录创建子目录" }, { status: 403 });
    }
    const createdPath = await createDirectory(parentPath, name);
    return NextResponse.json({ success: true, path: createdPath });
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String(error.code)
      : "";
    if (code === "EEXIST") {
      return NextResponse.json({ error: "A file or directory with this name already exists" }, { status: 409 });
    }
    if (code === "ENOENT") {
      return NextResponse.json({ error: "Parent directory does not exist" }, { status: 404 });
    }
    if (code === "EACCES" || code === "EPERM") {
      return NextResponse.json({ error: "Permission denied" }, { status: 403 });
    }
    if (code === "EINVAL" || code === "ENAMETOOLONG") {
      return NextResponse.json({ error: "Directory name is invalid" }, { status: 400 });
    }
    if (error instanceof Error && (
      error.message === "Directory name must be a single folder name"
      || error.message === "Parent path is not a directory"
    )) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
