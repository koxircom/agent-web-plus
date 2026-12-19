import { lstatSync } from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import {
  getAllowedFileRootsForRequest,
  isExistingFilePathAllowed,
  isFilePathAllowed,
  isWindowsAbsolutePath,
} from "@/lib/file-access";
import {
  getGitDeliveryStatus,
  GitDeliveryError,
  runGitDeliveryAction,
  type RunGitDeliveryInput,
} from "@/lib/git-delivery";
import type { GitDeliveryAction, SplitCommitPlan } from "@/lib/git-delivery-logic";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_DELIVER_BODY_BYTES = 128 * 1024;
const ALLOWED_BODY_KEYS = new Set([
  "cwd",
  "action",
  "commitMessage",
  "prTitle",
  "prBody",
  "baseBranch",
  "draft",
  "stageAll",
  "filePaths",
  "expectedBranch",
  "createFeatureBranch",
  "featureBranchHint",
  "splitPlan",
]);
const ALLOWED_ACTIONS = new Set<GitDeliveryAction>([
  "commit",
  "push",
  "create_pr",
  "commit_push",
  "commit_push_pr",
  "pull",
  "suggest",
  "suggest_split",
  "split_commit",
]);

function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: NO_STORE });
}

function isAbsolutePathInput(value: string): boolean {
  return value.startsWith("/") || isWindowsAbsolutePath(value);
}

async function authorizeCwd(request: Request, cwd: string): Promise<NextResponse | null> {
  if (!cwd || !isAbsolutePathInput(cwd)) {
    return json({ error: "cwd 必须为有效的绝对路径" }, 400);
  }
  const allowedRoots = await getAllowedFileRootsForRequest(request);
  if (!isFilePathAllowed(cwd, allowedRoots)) {
    return json({ error: "无权访问该工作区目录" }, 403);
  }
  try {
    const stat = lstatSync(cwd);
    if (!stat.isDirectory()) {
      return json({ error: "cwd 不是有效目录" }, 400);
    }
  } catch {
    return json({ error: "目录不存在" }, 404);
  }
  if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
    return json({ error: "无权访问该工作区目录" }, 403);
  }
  return null;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  if (!isApiRequestAllowed(request)) {
    return json({ error: "请求来源不受信任" }, 403);
  }
  const cwd = request.nextUrl.searchParams.get("cwd")?.trim() ?? "";
  const denied = await authorizeCwd(request, cwd);
  if (denied) return denied;

  const includePr = request.nextUrl.searchParams.get("includePr") !== "0";
  try {
    const status = await getGitDeliveryStatus(cwd, { includePr, signal: request.signal });
    return json({ status });
  } catch (error) {
    if (error instanceof GitDeliveryError) {
      return json({ error: error.message, code: error.code }, error.status);
    }
    return json({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!isApiRequestAllowed(request)) {
    return json({ error: "请求来源不受信任" }, 403);
  }
  if (!hasJsonContentType(request)) {
    return json({ error: "请使用 JSON 格式请求" }, 415);
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_DELIVER_BODY_BYTES) {
      return json({ error: "请求体过大" }, 413);
    }
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return json({ error: "请求体读取失败" }, 400);
  }
  if (!rawBody || Buffer.byteLength(rawBody, "utf8") > MAX_DELIVER_BODY_BYTES) {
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
  const denied = await authorizeCwd(request, cwd);
  if (denied) return denied;

  const action = body.action as GitDeliveryAction;
  if (typeof action !== "string" || !ALLOWED_ACTIONS.has(action)) {
    return json({ error: "不支持的 Git 操作类型" }, 400);
  }

  const input: RunGitDeliveryInput = {
    action,
    commitMessage: typeof body.commitMessage === "string" ? body.commitMessage.slice(0, 10_000) : undefined,
    prTitle: typeof body.prTitle === "string" ? body.prTitle.slice(0, 256) : undefined,
    prBody: typeof body.prBody === "string" ? body.prBody.slice(0, 20_000) : undefined,
    baseBranch: typeof body.baseBranch === "string" ? body.baseBranch.slice(0, 128) : undefined,
    draft: typeof body.draft === "boolean" ? body.draft : undefined,
    stageAll: typeof body.stageAll === "boolean" ? body.stageAll : undefined,
    expectedBranch: typeof body.expectedBranch === "string" ? body.expectedBranch.slice(0, 128) : undefined,
    createFeatureBranch: typeof body.createFeatureBranch === "boolean" ? body.createFeatureBranch : undefined,
    featureBranchHint: typeof body.featureBranchHint === "string" ? body.featureBranchHint.slice(0, 128) : undefined,
    filePaths: Array.isArray(body.filePaths)
      ? body.filePaths.filter((p): p is string => typeof p === "string" && p.trim().length > 0).slice(0, 500)
      : undefined,
    splitPlan: body.splitPlan && typeof body.splitPlan === "object" && !Array.isArray(body.splitPlan)
      ? (body.splitPlan as SplitCommitPlan)
      : undefined,
  };

  try {
    const result = await runGitDeliveryAction(cwd, input, request.signal);
    return json(result);
  } catch (error) {
    if (error instanceof GitDeliveryError) {
      return json({ error: error.message, code: error.code }, error.status);
    }
    return json({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
}
