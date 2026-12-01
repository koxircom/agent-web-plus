import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  SwarmStoreError,
  isValidSwarmId,
  sanitizeSwarmText,
} from "@/lib/swarm-board-store";
import {
  SwarmOrchestratorError,
  getSwarmOrchestrator,
} from "@/lib/swarm-orchestrator";
import type { SwarmMessageKind } from "@/lib/swarm-types";
import {
  isValidBasicAuthorization,
  isValidWebSessionToken,
  isWebPasswordEnabled,
  PI_WEB_SESSION_COOKIE,
} from "@/lib/web-auth";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_POST_BODY_BYTES = 64 * 1024;
const ALLOWED_MESSAGE_KINDS = new Set<SwarmMessageKind>([
  "brief",
  "update",
  "done",
  "gate",
  "steer",
  "system",
]);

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

function mapSwarmError(error: unknown, fallbackMessage: string): NextResponse {
  if (error instanceof SwarmOrchestratorError || error instanceof SwarmStoreError) {
    return json(
      {
        error: sanitizeSwarmText(error.message, { preserveNewlines: false }),
        ...(error instanceof SwarmOrchestratorError ? { code: error.code } : {}),
      },
      error.statusCode,
    );
  }
  return json({ error: fallbackMessage }, 500);
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return json({ error: "请求来源不受信任" }, 403);
  }
  if (!isRequestAuthenticated(req)) {
    return unauthorizedResponse();
  }

  const { id } = await params;
  if (!isValidSwarmId(id)) {
    return json({ error: "Swarm 标识格式不正确" }, 400);
  }

  const orchestrator = getSwarmOrchestrator();
  const board = orchestrator.store.getBoard(id);
  if (!board) {
    return json({ error: "未找到指定的 Swarm 看板" }, 404);
  }

  const url = new URL(req.url);
  const patchWorker = url.searchParams.get("patchWorker")?.trim() ?? "";
  const patchFile = url.searchParams.get("patchFile")?.trim() || undefined;

  if (patchWorker) {
    try {
      const result = await orchestrator.getWorktreePatchDiff(id, patchWorker, patchFile);
      return json(result);
    } catch (error) {
      return mapSwarmError(error, "读取工作区差异补丁失败");
    }
  }

  const skipDiffs = url.searchParams.get("includeDiffs") === "0";

  try {
    const [diffs, usageSummary] = await Promise.all([
      skipDiffs ? Promise.resolve([]) : orchestrator.getWorktreeDiffSummaries(id),
      orchestrator.collectSwarmUsageSummary(board),
    ]);
    const workersWithUsage = board.workers.map((w) =>
      usageSummary.byWorker[w.id] && !w.usage
        ? { ...w, usage: usageSummary.byWorker[w.id] }
        : w,
    );
    return json({
      swarm: { ...board, workers: workersWithUsage },
      diffs,
      usageSummary,
    });
  } catch (error) {
    return mapSwarmError(error, "读取 Swarm 看板详情失败");
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return json({ error: "请求来源不受信任" }, 403);
  }
  if (!isRequestAuthenticated(req)) {
    return unauthorizedResponse();
  }
  if (!hasJsonContentType(req)) {
    return json({ error: "请使用 JSON 格式请求" }, 415);
  }

  const { id } = await params;
  if (!isValidSwarmId(id)) {
    return json({ error: "Swarm 标识格式不正确" }, 400);
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return json({ error: "请求体读取失败" }, 400);
  }
  if (!rawBody || rawBody.length > MAX_POST_BODY_BYTES) {
    return json({ error: "请求体格式无效或超出大小限制" }, 400);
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
  const action = typeof body.action === "string" ? body.action.trim() : "";
  const orchestrator = getSwarmOrchestrator();

  try {
    if (action === "post_message") {
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) {
        return json({ error: "消息内容不能为空" }, 400);
      }
      const from = typeof body.from === "string" && body.from.trim() ? body.from.trim() : "user";
      const rawKind = typeof body.kind === "string" ? (body.kind.trim() as SwarmMessageKind) : "update";
      const kind: SwarmMessageKind = ALLOWED_MESSAGE_KINDS.has(rawKind) ? rawKind : "update";
      const workerId = typeof body.workerId === "string" && body.workerId.trim() ? body.workerId.trim() : undefined;

      const result = orchestrator.postMessage(id, { from, text, kind, workerId });
      return json({ ok: true, message: result.message, swarm: result.swarm });
    }

    if (action === "steer") {
      const workerTarget =
        (typeof body.worker === "string" && body.worker.trim())
        || (typeof body.workerId === "string" && body.workerId.trim())
        || "";
      const instruction =
        (typeof body.instruction === "string" && body.instruction.trim())
        || (typeof body.message === "string" && body.message.trim())
        || (typeof body.text === "string" && body.text.trim())
        || "";
      if (!workerTarget || !instruction) {
        return json({ error: "steer 操作必须提供有效的 worker 与 instruction" }, 400);
      }
      const from = typeof body.from === "string" && body.from.trim() ? body.from.trim() : "user";
      const result = await orchestrator.steerWorker(id, workerTarget, instruction, from);
      return json({
        ok: true,
        worker: result.worker,
        message: result.message,
        deliveredToRuntime: result.deliveredToRuntime,
        swarm: result.swarm,
      });
    }

    if (action === "resolve_decision") {
      const workerTarget =
        (typeof body.worker === "string" && body.worker.trim())
        || (typeof body.workerId === "string" && body.workerId.trim())
        || "";
      const answer =
        (typeof body.answer === "string" && body.answer.trim())
        || (typeof body.decision === "string" && body.decision.trim())
        || (typeof body.text === "string" && body.text.trim())
        || "";
      if (!workerTarget || !answer) {
        return json({ error: "resolve_decision 操作必须提供有效的 worker 与 answer" }, 400);
      }
      const resolvedBy = typeof body.resolvedBy === "string" && body.resolvedBy.trim() ? body.resolvedBy.trim() : "user";
      const result = await orchestrator.resolveDecision(id, workerTarget, answer, resolvedBy);
      return json({
        ok: true,
        worker: result.worker,
        message: result.message,
        swarm: result.swarm,
      });
    }

    if (action === "stop") {
      const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : undefined;
      const result = await orchestrator.stopSwarm(id, reason);
      return json({
        ok: true,
        swarm: result.swarm,
        stoppedWorkers: result.stoppedWorkers,
      });
    }

    if (action === "merge") {
      const workerId =
        (typeof body.workerId === "string" && body.workerId.trim())
        || (typeof body.worker === "string" && body.worker.trim())
        || undefined;
      const cleanup = body.cleanup === undefined ? true : Boolean(body.cleanup);
      const result = await orchestrator.mergeSwarmWorktrees(id, { workerId, cleanup });
      return json({
        ok: true,
        ...(result.checkpointRef ? { checkpointRef: result.checkpointRef } : {}),
        merges: result.merges,
        skipped: result.skipped,
        swarm: result.swarm,
        diffs: result.diffs,
      });
    }

    if (action === "cleanup") {
      const workerId =
        (typeof body.workerId === "string" && body.workerId.trim())
        || (typeof body.worker === "string" && body.worker.trim())
        || undefined;
      const force = body.force === undefined ? true : Boolean(body.force);
      const deleteBoard = Boolean(body.deleteBoard);
      const result = await orchestrator.cleanupSwarmWorktrees(id, { workerId, force, deleteBoard });
      return json({
        ok: true,
        cleanedWorkers: result.cleanedWorkers,
        errors: result.errors,
        deletedBoard: result.deletedBoard,
        ...(result.swarm ? { swarm: result.swarm } : {}),
      });
    }

    if (action === "start") {
      const swarm = await orchestrator.startSwarmRun(id);
      return json({ ok: true, swarm, started: true });
    }

    if (action === "resume") {
      const swarm = await orchestrator.resumeSwarm(id);
      return json({ ok: true, swarm, resumed: true });
    }

    return json({ error: "不支持的 Swarm 操作类型" }, 400);
  } catch (error) {
    return mapSwarmError(error, "执行 Swarm 操作失败");
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return json({ error: "请求来源不受信任" }, 403);
  }
  if (!isRequestAuthenticated(req)) {
    return unauthorizedResponse();
  }

  const { id } = await params;
  if (!isValidSwarmId(id)) {
    return json({ error: "Swarm 标识格式不正确" }, 400);
  }

  try {
    const orchestrator = getSwarmOrchestrator();
    const result = await orchestrator.cleanupSwarmWorktrees(id, {
      force: true,
      deleteBoard: true,
    });
    return json({
      ok: true,
      deleted: result.deletedBoard,
      cleanedWorkers: result.cleanedWorkers,
      errors: result.errors,
    });
  } catch (error) {
    return mapSwarmError(error, "删除 Swarm 看板失败");
  }
}
