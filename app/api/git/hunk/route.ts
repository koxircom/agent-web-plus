import { lstatSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import {
  getAllowedFileRootsForRequest,
  isExistingFilePathAllowed,
  isFilePathAllowed,
  isWindowsAbsolutePath,
} from "@/lib/file-access";
import { applyGitHunk, GitHunkError, type GitHunkAction } from "@/lib/git-hunk";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_HUNK_BODY_BYTES = 2 * 1024 * 1024;
const ALLOWED_BODY_KEYS = new Set(["cwd", "path", "action", "hunkIndex", "patch"]);

function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: NO_STORE });
}

function isAbsolutePathInput(value: string): boolean {
  return value.startsWith("/") || isWindowsAbsolutePath(value);
}

function fileExistsOnDisk(filePath: string): boolean {
  try {
    lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return json({ error: "请求来源不受信任" }, 403);
  }
  if (!hasJsonContentType(req)) {
    return json({ error: "请使用 JSON 格式请求" }, 415);
  }

  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_HUNK_BODY_BYTES) {
      return json({ error: "请求体过大" }, 413);
    }
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return json({ error: "请求体读取失败" }, 400);
  }
  if (!rawBody || Buffer.byteLength(rawBody, "utf8") > MAX_HUNK_BODY_BYTES) {
    return json({ error: "请求体为空或超出大小限制" }, 400);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return json({ error: "请求体不是有效的 JSON" }, 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return json({ error: "请求体必须为 JSON 对象" }, 400);
  }

  const body = parsed as Record<string, unknown>;
  const keys = Object.keys(body);
  if (keys.length === 0 || keys.some((key) => !ALLOWED_BODY_KEYS.has(key))) {
    return json({ error: "请求体包含不支持的字段" }, 400);
  }

  const cwd = typeof body.cwd === "string" ? body.cwd.trim() : "";
  const filePath = typeof body.path === "string" ? body.path.trim() : "";
  const action = body.action;
  const hunkIndex = body.hunkIndex;
  const patch = body.patch;

  if (!cwd || !isAbsolutePathInput(cwd)) {
    return json({ error: "cwd 必须为有效的绝对路径" }, 400);
  }
  if (!filePath || !isAbsolutePathInput(filePath)) {
    return json({ error: "path 必须为有效的绝对路径" }, 400);
  }
  if (action !== "accept" && action !== "reject") {
    return json({ error: "action 无效，仅支持 accept 或 reject" }, 400);
  }
  if (typeof hunkIndex !== "number" || !Number.isInteger(hunkIndex) || hunkIndex < 0) {
    return json({ error: "hunkIndex 必须为非负整数" }, 400);
  }
  if (patch !== undefined && (typeof patch !== "string" || !patch.trim())) {
    return json({ error: "patch 字段必须为非空字符串" }, 400);
  }

  const allowedRoots = await getAllowedFileRootsForRequest(req);
  if (!isFilePathAllowed(cwd, allowedRoots) || !isFilePathAllowed(filePath, allowedRoots)) {
    return json({ error: "无权访问该工作区或文件路径" }, 403);
  }
  if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
    return json({ error: "工作区路径不可用或无权访问" }, 403);
  }
  if (fileExistsOnDisk(filePath)) {
    if (!isExistingFilePathAllowed(filePath, allowedRoots)) {
      return json({ error: "目标文件不在允许访问的工作区范围内" }, 403);
    }
  } else {
    const parentDir = path.dirname(filePath);
    if (!isExistingFilePathAllowed(parentDir, allowedRoots)) {
      return json({ error: "目标文件所在目录不在允许访问的工作区范围内" }, 403);
    }
  }

  try {
    const result = await applyGitHunk({
      cwd,
      filePath,
      action: action as GitHunkAction,
      hunkIndex,
      ...(typeof patch === "string" ? { patch } : {}),
    });
    return json(result, 200);
  } catch (error) {
    if (error instanceof GitHunkError) {
      return json({ error: error.message, code: error.code }, error.statusCode);
    }
    return json({ error: "处理 Diff 代码块失败" }, 500);
  }
}
