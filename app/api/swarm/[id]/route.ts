import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  getSwarmHttpErrorInfo,
  isValidSwarmId,
  sanitizeSwarmText,
} from "@/lib/swarm-board-store";
import { getSwarmOrchestrator } from "@/lib/swarm-orchestrator";
import type { SwarmConflictResolutionStrategy, SwarmMessageKind } from "@/lib/swarm-types";
import { authorizeAdminApiRequest } from "@/lib/web-access-guards";
import { buildUnauthorizedHeaders } from "@/lib/web-auth";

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

function checkSwarmAuth(req: Request): NextResponse | null {
  const denied = authorizeAdminApiRequest(req);
  if (!denied) return null;
  if (denied.status === 401) return unauthorizedResponse(req);
  return json({ error: denied.error }, 403);
}

function unauthorizedResponse(req: Request): NextResponse {
  return NextResponse.json(
    { error: "需要身份验证" },
    {
      status: 401,
      headers: buildUnauthorizedHeaders(req, NO_STORE),
    },
  );
}

function mapSwarmError(error: unknown, fallbackMessage: string): NextResponse {
  const info = getSwarmHttpErrorInfo(error);
  if (info) {
    return json(
      {
        error: sanitizeSwarmText(info.message, { preserveNewlines: false }),
        ...(info.name === "SwarmOrchestratorError" && info.code ? { code: info.code } : {}),
      },
      info.statusCode,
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
  const authError = checkSwarmAuth(req);
  if (authError) {
    return authError;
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
  const conflictFile = url.searchParams.get("conflictFile")?.trim() ?? "";

  if (patchWorker) {
    try {
      const result = await orchestrator.getWorktreePatchDiff(id, patchWorker, patchFile);
      return json(result);
    } catch (error) {
      return mapSwarmError(error, "读取工作区差异补丁失败");
    }
  }

  if (conflictFile) {
    try {
      const conflict = await orchestrator.getWorktreeConflictDetail(id, conflictFile);
      return json({ ok: true, conflict });
    } catch (error) {
      return mapSwarmError(error, "读取三方冲突详情失败");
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
  const authError = checkSwarmAuth(req);
  if (authError) {
    return authError;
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

    if (action === "resolve_conflict") {
      const filePath = typeof body.filePath === "string" ? body.filePath.trim() : "";
      const strategy = typeof body.strategy === "string" ? body.strategy.trim() : "";
      if (!filePath || (strategy !== "pick_worker" && strategy !== "keep_current" && strategy !== "manual")) {
        return json({ error: "resolve_conflict 操作必须提供有效 filePath 与 strategy" }, 400);
      }
      const workerId =
        (typeof body.workerId === "string" && body.workerId.trim())
        || (typeof body.worker === "string" && body.worker.trim())
        || undefined;
      const content = typeof body.content === "string" ? body.content : undefined;
      const resolvedBy = typeof body.resolvedBy === "string" && body.resolvedBy.trim() ? body.resolvedBy.trim() : "user";
      const result = await orchestrator.resolveWorktreeConflict(id, {
        filePath,
        strategy: strategy as SwarmConflictResolutionStrategy,
        ...(workerId ? { workerId } : {}),
        ...(content !== undefined ? { content } : {}),
        resolvedBy,
      });
      return json({ ok: true, swarm: result.swarm, resolution: result.resolution });
    }

    if (action === "rerun_worker") {
      const workerTarget =
        (typeof body.worker === "string" && body.worker.trim())
        || (typeof body.workerId === "string" && body.workerId.trim())
        || "";
      if (!workerTarget) {
        return json({ error: "rerun_worker 操作必须提供 worker 或 workerId" }, 400);
      }
      if (body.model !== undefined && typeof body.model !== "string") {
        return json({ error: "model 必须为字符串" }, 400);
      }
      const instruction = typeof body.instruction === "string" ? body.instruction : undefined;
      const model = typeof body.model === "string" ? body.model : undefined;
      const cascadeDownstream = body.cascadeDownstream === undefined ? true : Boolean(body.cascadeDownstream);
      const requestedBy = typeof body.requestedBy === "string" && body.requestedBy.trim() ? body.requestedBy.trim() : "user";
      const result = await orchestrator.rerunWorker(id, workerTarget, {
        ...(instruction !== undefined ? { instruction } : {}),
        ...(model !== undefined ? { model } : {}),
        cascadeDownstream,
        requestedBy,
      });
      return json({
        ok: true,
        swarm: result.swarm,
        worker: result.worker,
        resetWorkerIds: result.resetWorkerIds,
        staleWorkerIds: result.staleWorkerIds,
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

    if (action === "rollback_checkpoint") {
      const checkpointRef = typeof body.checkpointRef === "string" && body.checkpointRef.trim() ? body.checkpointRef.trim() : undefined;
      const requestedBy = typeof body.requestedBy === "string" && body.requestedBy.trim() ? body.requestedBy.trim() : "user";
      const result = await orchestrator.rollbackCheckpoint(id, {
        ...(checkpointRef ? { checkpointRef } : {}),
        requestedBy,
      });
      return json({ ok: true, ...result });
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
  const authError = checkSwarmAuth(req);
  if (authError) {
    return authError;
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
