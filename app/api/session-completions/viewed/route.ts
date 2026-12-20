import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { classifySessionId, LEGACY_CONNECTION_ID } from "@/lib/codex-connection-session-id";
import { readCodexConnectionServiceSnapshot, readValidatedLegacyCodexSource } from "@/lib/execution-engine-settings";
import { codexBridgeConnectionIdentity, codexBridgeJson } from "@/lib/execution-engines/codex-bridge-client";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";

export const dynamic = "force-dynamic";
const MAX_BYTES = 32 * 1024;
const response = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function boundedJson(request: Request): Promise<unknown> {
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) throw new Error("请求内容过大");
  if (!request.body) throw new Error("请求内容为空");
  const reader = request.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { await reader.cancel(); throw new Error("请求内容过大"); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) return response({ error: "请求来源不受信任" }, 403);
  if (!hasJsonContentType(request)) return response({ error: "需要 JSON 请求" }, 415);
  let body: Record<string, unknown>;
  try {
    const raw = await boundedJson(request);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("请求格式无效");
    body = raw as Record<string, unknown>;
    if (Object.keys(body).some(k => !["sessionId", "turnIds", "sourceRevision"].includes(k)) ||
        typeof body.sessionId !== "string" || !body.sessionId || body.sessionId.length > 600 ||
        !Array.isArray(body.turnIds) || !body.turnIds.length || body.turnIds.length > 500 ||
        body.turnIds.some(id => typeof id !== "string" || !id.trim() || id.length > 512 || /[\x00-\x1f\x7f]/.test(id)) ||
        new Set(body.turnIds).size !== body.turnIds.length) throw new Error("完成记录格式无效");
  } catch { return response({ error: "完成记录格式无效" }, 400); }
  const id = classifySessionId(body.sessionId);
  if (id.kind === "invalid" || id.kind === "invalid-codex") return response({ error: "会话标识无效" }, 400);
  const { denied } = await authorizeRequestSessionAccess(request, body.sessionId as string);
  if (denied) return response({ error: "当前账号无权操作该会话" }, 403);
  try {
    if (isAcpSessionId(body.sessionId)) {
      if (body.sourceRevision !== undefined) return response({ error: "Antigravity 会话不需要连接版本" }, 400);
      const { markAcpCompletionsViewed } = await import("@/lib/execution-engines/acp-engine");
      await markAcpCompletionsViewed(body.sessionId, body.turnIds as string[]);
      return response({ ok: true });
    }
    if (id.kind === "pi") {
      if (body.sourceRevision !== undefined) return response({ error: "Pi 会话不需要连接版本" }, 400);
      const { markPiCompletionsViewed } = await import("@/lib/rpc-manager");
      await markPiCompletionsViewed(id.sessionId, body.turnIds as string[]);
      return response({ ok: true });
    }
    if (!Number.isSafeInteger(body.sourceRevision) || (body.sourceRevision as number) < 0)
      return response({ error: "连接版本无效，请刷新后重试" }, 400);
    const revision = body.sourceRevision as number;
    const registry = (await readCodexConnectionServiceSnapshot()).registry;
    const source = registry.connections.find(item => item.id === id.connectionId && item.enabled);
    if (registry.revision !== revision || !source) return response({ error: "连接已变化，请刷新后重试" }, 409);
    let identity: string;
    if (id.connectionId === LEGACY_CONNECTION_ID) {
      identity = (await readValidatedLegacyCodexSource(revision)).identity;
    } else {
      identity = await codexBridgeConnectionIdentity(id.connectionId);
      if ((await readCodexConnectionServiceSnapshot()).registry.revision !== revision)
        return response({ error: "连接已变化，请刷新后重试" }, 409);
    }
    const result = await codexBridgeJson("/api/completion/viewed", {
      source: id.connectionId, thread: id.threadId, turnIds: body.turnIds,
    }, { ...(id.connectionId !== LEGACY_CONNECTION_ID ? { connectionId: id.connectionId } : {}), connectionIdentity: identity });
    if (!result || result.ok !== true) throw new Error("未确认查看状态");
    return response({ ok: true });
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code === "INVALID_REQUEST") return response({ error: "完成记录格式无效" }, 400);
    if (code === "EVENT_NOT_FOUND" || code === "REGISTRY_REVISION_CONFLICT" || code === "LEGACY_SOURCE_MISMATCH" || code === "codex_session_refresh")
      return response({ error: "完成记录或连接已变化，请刷新后重试" }, 409);
    return response({ error: "查看状态暂时无法确认，请稍后刷新核对" }, 503);
  }
}
