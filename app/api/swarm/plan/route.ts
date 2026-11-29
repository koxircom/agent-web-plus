import { NextResponse } from "next/server";
import {
  getAllowedFileRoots,
  isExistingFilePathAllowed,
  isFilePathAllowed,
} from "@/lib/file-access";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { getRpcSession } from "@/lib/rpc-manager";
import {
  getSessionFileFingerprint,
  readSessionHeader,
  resolveSessionPath,
} from "@/lib/session-reader";
import { sanitizeSwarmText } from "@/lib/swarm-board-store";
import { planSwarmDag } from "@/lib/swarm-planner";
import type { SwarmIsolationMode } from "@/lib/swarm-types";
import {
  isValidBasicAuthorization,
  isValidWebSessionToken,
  isWebPasswordEnabled,
  PI_WEB_SESSION_COOKIE,
} from "@/lib/web-auth";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_POST_BODY_BYTES = 64 * 1024;
const MAX_SESSION_ID_LENGTH = 256;

function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: NO_STORE });
}

function readCookieValue(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return undefined;
}

function isRequestAuthenticated(req: Request): boolean {
  const password = process.env.PI_WEB_PASSWORD;
  if (!isWebPasswordEnabled(password)) return true;
  const cookieToken = readCookieValue(req.headers.get("cookie"), PI_WEB_SESSION_COOKIE);
  if (isValidWebSessionToken(cookieToken, password)) return true;
  const authorization = req.headers.get("authorization");
  if (authorization && /^Basic\s/i.test(authorization)) {
    return isValidBasicAuthorization(authorization, password);
  }
  return false;
}

function unauthorizedResponse(): NextResponse {
  return NextResponse.json(
    { error: "需要身份验证" },
    {
      status: 401,
      headers: {
        ...NO_STORE,
        "WWW-Authenticate": 'Basic realm="Pi Web", charset="UTF-8"',
      },
    },
  );
}

function isValidSessionIdParam(id: string): boolean {
  return (
    typeof id === "string"
    && id.length > 0
    && id.length <= MAX_SESSION_ID_LENGTH
    && !/[\u0000-\u001f\u007f/\\]/.test(id)
  );
}

async function resolveOptionalWorkspaceCwd(
  explicitCwd: unknown,
  parentSessionId: string | undefined,
): Promise<{ ok: true; cwd?: string } | { ok: false; response: NextResponse }> {
  const allowedRoots = await getAllowedFileRoots();

  if (typeof explicitCwd === "string" && explicitCwd.trim()) {
    const candidate = explicitCwd.trim();
    if (!isFilePathAllowed(candidate, allowedRoots) || !isExistingFilePathAllowed(candidate, allowedRoots)) {
      return { ok: false, response: json({ error: "无权访问该工作区目录" }, 403) };
    }
    return { ok: true, cwd: candidate };
  }

  if (parentSessionId) {
    let sessionCwd = "";
    const rpc = getRpcSession(parentSessionId);
    if (rpc?.isAlive()) {
      sessionCwd = rpc.cwd;
    } else {
      const filePath = await resolveSessionPath(parentSessionId);
      if (filePath && getSessionFileFingerprint(filePath)) {
        const header = readSessionHeader(filePath);
        if (header && header.id === parentSessionId && typeof header.cwd === "string") {
          sessionCwd = header.cwd;
        }
      }
    }
    if (sessionCwd.trim()) {
      if (!isFilePathAllowed(sessionCwd, allowedRoots) || !isExistingFilePathAllowed(sessionCwd, allowedRoots)) {
        return { ok: false, response: json({ error: "无权访问该会话工作区" }, 403) };
      }
      return { ok: true, cwd: sessionCwd };
    }
  }

  return { ok: true, cwd: undefined };
}

export async function POST(req: Request): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return json({ error: "请求来源不受信任" }, 403);
  }
  if (!isRequestAuthenticated(req)) {
    return unauthorizedResponse();
  }
  if (!hasJsonContentType(req)) {
    return json({ error: "请使用 JSON 格式请求" }, 415);
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return json({ error: "请求体读取失败" }, 400);
  }
  if (!rawBody || rawBody.length > MAX_POST_BODY_BYTES) {
    return json({ error: "请求体大小超出限制或为空" }, 400);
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
  const goal = typeof body.goal === "string" ? body.goal.trim() : "";
  if (!goal) {
    return json({ error: "goal 字段不能为空" }, 400);
  }

  let parentSessionId: string | undefined;
  if (body.parentSessionId !== undefined && body.parentSessionId !== null && body.parentSessionId !== "") {
    if (typeof body.parentSessionId !== "string" || !isValidSessionIdParam(body.parentSessionId.trim())) {
      return json({ error: "parentSessionId 格式不正确" }, 400);
    }
    parentSessionId = body.parentSessionId.trim();
  }

  let isolation: SwarmIsolationMode | undefined;
  if (body.isolation !== undefined) {
    if (body.isolation !== "worktree" && body.isolation !== "shared") {
      return json({ error: "isolation 仅支持 worktree 或 shared" }, 400);
    }
    isolation = body.isolation;
  }

  let gateCommand: string | undefined;
  if (body.gateCommand !== undefined) {
    if (typeof body.gateCommand !== "string" || /\u0000/.test(body.gateCommand)) {
      return json({ error: "gateCommand 格式无效" }, 400);
    }
    gateCommand = body.gateCommand.trim() || undefined;
  }

  let gateExpect: string | undefined;
  if (body.gateExpect !== undefined) {
    if (typeof body.gateExpect !== "string" || /\u0000/.test(body.gateExpect)) {
      return json({ error: "gateExpect 格式无效" }, 400);
    }
    gateExpect = body.gateExpect.trim() || undefined;
  }

  let timeoutMs: number | undefined;
  if (body.timeoutMs !== undefined) {
    if (typeof body.timeoutMs !== "number" || !Number.isFinite(body.timeoutMs) || body.timeoutMs < 500 || body.timeoutMs > 60_000) {
      return json({ error: "timeoutMs 必须为 500–60000 之间的数字" }, 400);
    }
    timeoutMs = Math.floor(body.timeoutMs);
  }

  const workspace = await resolveOptionalWorkspaceCwd(body.cwd, parentSessionId);
  if (!workspace.ok) {
    return workspace.response;
  }

  try {
    const plan = await planSwarmDag({
      goal,
      ...(workspace.cwd ? { cwd: workspace.cwd } : {}),
      ...(parentSessionId ? { parentSessionId } : {}),
      ...(isolation ? { isolation } : {}),
      ...(gateCommand ? { gateCommand } : {}),
      ...(gateExpect ? { gateExpect } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });

    const redactPaths = workspace.cwd ? [workspace.cwd] : [];
    const planSummary = sanitizeSwarmText(plan.planSummary, {
      maxChars: 600,
      redactPaths,
      preserveNewlines: false,
    });
    const scoutSummary = sanitizeSwarmText(plan.scoutSummary, {
      maxChars: 3500,
      redactPaths,
      preserveNewlines: true,
    });
    const fallbackReason = plan.fallbackReason
      ? sanitizeSwarmText(plan.fallbackReason, {
          maxChars: 300,
          redactPaths,
          preserveNewlines: false,
        })
      : undefined;

    return json({
      ok: true,
      workers: plan.workers,
      planSummary,
      scoutSummary,
      usedLlm: plan.usedLlm,
      ...(fallbackReason ? { fallbackReason } : {}),
    });
  } catch (error) {
    return json(
      {
        error: sanitizeSwarmText(error instanceof Error ? error.message : "自动只读侦察拆解失败", {
          maxChars: 300,
          preserveNewlines: false,
        }),
      },
      500,
    );
  }
}
