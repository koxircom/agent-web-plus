import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { decodeCodexSessionId } from "@/lib/codex-connection-session-id";
import { withConnectionDiagnostics } from "@/lib/connection-diagnostics-server";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const TASK_ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;
const SOURCE_FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/;
const ALLOWED_FIELDS = new Set(["operation", "taskId", "sourceFingerprint"]);
const NO_STORE = { "Cache-Control": "private, no-store" };
const SAFE_FAILURE = "Codex 磁盘重载请求失败，请检查连接和任务状态";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: NO_STORE });
}

function safeErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return SAFE_FAILURE;
  const message = error.message.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!message || message.length > 280 || !/[\u3400-\u9fff]/.test(message)
      || /https?:\/\/|\b[a-f0-9]{64}\b|\bcc_[0-9a-f-]{36}\b|\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b|\b[A-Za-z0-9_./+=-]{24,}\b|\b(password|passwd|token|cookie|authorization|credential|secret)\b/i.test(message)) {
    return SAFE_FAILURE;
  }
  return message;
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withConnectionDiagnostics(req, async () => {
    const { id } = await params;
    if ((await authorizeRequestSessionAccess(req, id)).denied) {
      return json({ error: "Access denied" }, 403);
    }
    const acpMode = isAcpSessionId(id);
    if (!acpMode) {
      try {
        decodeCodexSessionId(id);
      } catch {
        return json({ error: "Codex 会话标识格式不正确" }, 400);
      }
    }

    let value: unknown;
    try {
      value = await req.json();
    } catch {
      return json({ error: "请求格式不正确" }, 400);
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return json({ error: "请求格式不正确" }, 400);
    }
    const body = value as Record<string, unknown>;
    if (Object.keys(body).some((key) => !ALLOWED_FIELDS.has(key))) {
      return json({ error: "请求包含不支持的字段" }, 400);
    }
    const operation = body.operation;
    if (operation !== "start" && operation !== "status" && operation !== "cancel" && operation !== "apply") {
      return json({ error: "磁盘重载操作无效" }, 400);
    }
    const hasTaskId = Object.prototype.hasOwnProperty.call(body, "taskId");
    const hasSourceFingerprint = Object.prototype.hasOwnProperty.call(body, "sourceFingerprint");
    if (acpMode) {
      try {
        if (operation === "start" || operation === "apply") {
          const { getAcpRuntime } = await import("@/lib/execution-engines/acp-engine");
          await (await getAcpRuntime(id)).forceDiskReload();
        }
        return json({ ok: true, status: operation === "cancel" ? "cancelled" : "applied" });
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : "Antigravity 磁盘重载失败" }, 502);
      }
    }
    if (operation === "start") {
      if (hasTaskId) return json({ error: "启动操作不能包含任务标识" }, 400);
    } else if (!hasTaskId || typeof body.taskId !== "string" || !TASK_ID_PATTERN.test(body.taskId)) {
      return json({ error: "磁盘重载任务标识格式不正确" }, 400);
    }
    if (hasSourceFingerprint && (typeof body.sourceFingerprint !== "string"
        || !SOURCE_FINGERPRINT_PATTERN.test(body.sourceFingerprint))) {
      return json({ error: "磁盘重载来源指纹格式不正确" }, 400);
    }
    if (operation !== "start" && !hasSourceFingerprint) {
      return json({ error: "缺少磁盘重载来源指纹" }, 400);
    }

    try {
      const engine = await import("@/lib/execution-engines/codex-engine");
      const result = await engine.codexDiskReload(id, {
        operation,
        ...(hasTaskId ? { taskId: body.taskId as string } : {}),
        ...(hasSourceFingerprint ? { sourceFingerprint: body.sourceFingerprint as string } : {}),
      }, req.signal);
      return json(result);
    } catch (error) {
      const candidate = error && typeof error === "object" ? error as { status?: unknown; statusCode?: unknown } : null;
      const rawStatus = Number(candidate?.status ?? candidate?.statusCode ?? 502);
      const status = req.signal.aborted ? 499 : rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 502;
      return json({ error: safeErrorMessage(error) }, status);
    }
  });
}
