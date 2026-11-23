import { decodeCodexSessionId } from "@/lib/codex-connection-session-id";
import { CodexBridgeError } from "@/lib/execution-engines/codex-bridge-client";
import { withConnectionDiagnostics } from "@/lib/connection-diagnostics-server";
import { noticeRecoveryFromError } from "@/lib/notice-recovery";
import { isCodexSessionId } from "@/lib/execution-engine-settings";
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { resolveSessionPath } from "@/lib/session-reader";
import { startRpcSession, getRpcSession, setRpcSessionTools } from "@/lib/rpc-manager";
import { acknowledgeRecalledPromptDelivery, getPromptReceipt, getUncommittedPromptSubmissions, isPromptCoordinationUncertain, isPromptDeliveryCommitting, runPromptDelivery, stagePromptDelivery, recallStagedPromptDelivery, validPromptRequestId } from "@/lib/prompt-delivery";

async function executeCommand(id: string, body: Record<string, unknown>): Promise<unknown> {

  if (body.type === "acknowledge_recalled_prompts") {
    if (!Array.isArray(body.requestIds) || body.requestIds.length > 512 || !body.requestIds.every(validPromptRequestId)) throw new Error("Invalid recalled prompt IDs");
    for (const requestId of body.requestIds) acknowledgeRecalledPromptDelivery(id, requestId);
    return { cancelledPromptRequestIds: body.requestIds.filter(requestId => getPromptReceipt(id, requestId).status === "cancelled") };
  }
  // Proxy authentication/origin checks and POST command validation still apply.
  // Retired statistics must not restore a cold Codex runtime just to refuse them.
  if (isCodexSessionId(id) && body.type === "get_session_stats") {
    decodeCodexSessionId(id); // Pure validation retained from runtime acquisition; no config or network.
    return { disabled: true, reason: "codex_statistics_retired", message: "Codex 统计已停用，请使用官方账号统计" };
  }
  if (isCodexSessionId(id)) return (await (await import("@/lib/execution-engines/codex-engine")).getCodexRuntime(id)).send(body);
  const requestedToolNames = body.toolNames;
  if (requestedToolNames !== undefined
    && (!Array.isArray(requestedToolNames) || requestedToolNames.some((name) => typeof name !== "string"))) {
    throw new Error("toolNames must be an array of strings");
  }
  const toolNames = requestedToolNames as string[] | undefined;
  const existing = getRpcSession(id);
  if (body.type === "set_tools") {
    const filePath = existing?.sessionFile || await resolveSessionPath(id) || undefined;
    if (!existing?.isAlive() && !filePath) throw new Error("Session not found");
    const changed = await setRpcSessionTools(id, filePath, toolNames);
    return { sessionId: changed.sessionId, recreated: changed.recreated };
  }
  if (existing?.isAlive()) return await existing.send(body);
  const filePath = await resolveSessionPath(id);
  if (!filePath) throw new Error("Session not found");
  const { session } = await startRpcSession(id, filePath, undefined, {
    ...(toolNames !== undefined ? { toolNames } : {}),
  });
  return await session.send(body);
}

// A request ID identifies one submission, not the text (identical messages are valid).
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let commandType: string | undefined;
  let requestId: string | undefined;
  try {
    const body = await req.json() as Record<string, unknown>;
    commandType = typeof body.type === "string" ? body.type : undefined;
    if (body.type === "recall_staged_prompt") {
      if (!validPromptRequestId(body.requestId)) return NextResponse.json({ error: "Invalid staged prompt" }, { status: 400 });
      return NextResponse.json({ success: true, data: recallStagedPromptDelivery(id, body.requestId) });
    }
    if (body.type === "stage_prompt") {
      if (!validPromptRequestId(body.requestId) || !body.command || typeof body.command !== "object" || Array.isArray(body.command)) {
        return NextResponse.json({ error: "Invalid staged prompt" }, { status: 400 });
      }
      const command = body.command as Record<string, unknown>;
      if (command.type !== "prompt" || typeof command.message !== "string"
          || (command.images !== undefined && (!Array.isArray(command.images) || command.images.some((image) =>
            !image || typeof image !== "object" || typeof image.data !== "string" || typeof image.mimeType !== "string")))
          || (command.streamingBehavior !== undefined && command.streamingBehavior !== "steer" && command.streamingBehavior !== "followUp")
          || (command.toolNames !== undefined && (!Array.isArray(command.toolNames) || command.toolNames.some((name) => typeof name !== "string")))) {
        return NextResponse.json({ error: "Invalid staged prompt" }, { status: 400 });
      }
      if (!isCodexSessionId(id)) {
        const existing = getRpcSession(id);
        if (existing?.isAlive()) existing.persistPromptRecoverySession();
        else if (!await resolveSessionPath(id)) throw new Error("Session not found");
      }
      const staged = stagePromptDelivery(id, body.requestId, { ...command, requestId: body.requestId });
      return NextResponse.json({ success: true, requestId: body.requestId, receipt: staged });
    }
    // Internal handoff primitives require a durable coordinator transaction.
    // Never let a raw browser command bypass that source/target ownership gate.
    if (body.type === "get_queue_handoff_candidates" || body.type === "recall_queued_for_handoff") {
      return NextResponse.json({ error: "Internal handoff command requires a coordinator" }, { status: 403 });
    }
    if (body.type === "prompt" && body.requestId !== undefined && !validPromptRequestId(body.requestId)) {
      throw new Error("Invalid prompt request ID");
    }
    if (body.type === "prompt" && body.requestId === undefined) body.requestId = randomUUID();
    requestId = validPromptRequestId(body.requestId) ? body.requestId : undefined;
    const execute = () => executeCommand(id, body);
    const result = body.type === "prompt" && validPromptRequestId(body.requestId)
      ? await runPromptDelivery(id, body.requestId, body, execute)
      : await execute();
    return NextResponse.json({ success: true, data: result, ...(commandType === "prompt" && requestId ? { requestId, receipt: getPromptReceipt(id, requestId) } : {}) });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "codex_safety_paused") {
      return NextResponse.json({ error: error.message, code: "codex_safety_paused", dispatched: false, retryable: false }, { status: 409 });
    }
    const message = error instanceof Error ? error.message : String(error);
    const receipt = requestId ? getPromptReceipt(id, requestId) : null;
    const uncertain = isPromptCoordinationUncertain(error) || Boolean(receipt && !["unknown", "rejected"].includes(receipt.status));
    const conflict = error instanceof Error && "code" in error && error.code === "codex_active_writer";
    return NextResponse.json({ error: message,
      recovery: noticeRecoveryFromError(error),
      ...(conflict ? { reason: "codex_active_writer", dispatched: false } : {}),
      ...(commandType === "prompt" ? { code: uncertain ? "prompt_uncertain" : "prompt_rejected", ...(uncertain ? {} : { accepted: false }) } : {}),
    }, { status: conflict ? 409 : message === "Session not found" ? 404 : 500 });
  }
}

// Receipt reads neither create a wrapper nor start a model request.
async function handleGet(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const query = new URL(req.url).searchParams;
  if (query.get("handoffReview") === "1") {
    if (isCodexSessionId(id)) return NextResponse.json({ handoffs: [] }, { headers: { "Cache-Control": "no-store" } });
    // The current handoff store is Linux-only. Report capability, not an
    // empty successful review or a misleading path/connection failure.
    if (process.platform === "win32") return NextResponse.json({
      supported: false,
      code: "handoff_platform_unsupported",
      message: "Windows 暂不支持任务接力状态查看；原任务未更改，请在原会话中核对。",
    }, { status: 501, headers: { "Cache-Control": "no-store" } });
    const [{ getAgentDir }, { listWorkgroupHandoffReviews, readWorkgroupHandoffReview, readWorkgroupHandoffImage, readWorkgroupHandoffTarget }] = await Promise.all([
      import("@earendil-works/pi-coding-agent"), import("@/lib/workgroup-handoff-review"),
    ]);
    const operationId = query.get("operationId");
    if (operationId !== null) {
      if (query.get("target") === "1") {
        const targetSessionId = await readWorkgroupHandoffTarget(getAgentDir(), id, operationId);
        return NextResponse.json({ targetSessionId }, { status: targetSessionId ? 200 : 404, headers: { "Cache-Control": "no-store" } });
      }
      const imageParam = query.get("image");
      if (imageParam !== null) {
        const index = /^(0|[1-9]\d*)$/.test(imageParam) ? Number(imageParam) : -1;
        const image = readWorkgroupHandoffImage(getAgentDir(), id, operationId, index);
        if (!image) return NextResponse.json({ error: "附件不存在" }, { status: 404, headers: { "Cache-Control": "no-store" } });
        const ext = ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" } as Record<string, string>)[image.mimeType] ?? "bin";
        return new Response(new Uint8Array(image.bytes), { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="image-${index + 1}.${ext}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
      }
      const handoff = readWorkgroupHandoffReview(getAgentDir(), id, operationId);
      return NextResponse.json({ handoff }, { status: handoff ? 200 : 404, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ handoffs: listWorkgroupHandoffReviews(getAgentDir(), id) }, { headers: { "Cache-Control": "no-store" } });
  }
  // A missing process-local wrapper does not prove that another process has
  // stopped owning the queue. Reads must not turn an admitted record into a
  // recall until a cross-process owner/Stop fence proves it is safe.
  // This durable queue read must not wait for a runtime/history/SSE connection.
  if (query.get("inbox") === "1") return NextResponse.json({ uncommittedPrompts: getUncommittedPromptSubmissions(id) }, { headers: { "Cache-Control": "no-store" } });
  const requestId = query.get("requestId");
  if (requestId !== null) {
    if (!validPromptRequestId(requestId)) return NextResponse.json({ error: "Invalid prompt request ID" }, { status: 400 });
    let codexDeliveryStatus: string | undefined;
    if (isCodexSessionId(id) && ["pending", "accepted", "unconfirmed"].includes(getPromptReceipt(id, requestId).status)) {
      codexDeliveryStatus = await (await import("@/lib/execution-engines/codex-engine")).reconcileCodexDelivery(id, requestId).catch(() => undefined);
    }
    const session = getRpcSession(id);
    return NextResponse.json({ ...getPromptReceipt(id, requestId),
      // Read-only: an admitted queue/run may legitimately be awaiting its user entry.
      inFlight: codexDeliveryStatus === "queued" || codexDeliveryStatus === "accepted" || Boolean(session?.isAlive() && session.isPromptRequestActive(requestId)) || isPromptDeliveryCommitting(id, requestId),
    }, { headers: { "Cache-Control": "no-store" } });
  }
  if (isCodexSessionId(id)) {
    try {
      const runtime = await (await import("@/lib/execution-engines/codex-engine")).getCodexRuntime(id);
      if (query.get("interactions") === "1") return NextResponse.json({ pendingExtensionUiRequests: runtime.pendingRequests(), uncommittedPrompts: getUncommittedPromptSubmissions(id) });
      const state = await runtime.send({ type: "get_state" });
      return NextResponse.json({ running: runtime.isStreaming, runtimeAlive: runtime.isAlive(), state }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      const status = error instanceof CodexBridgeError && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
      return NextResponse.json({ error: (error as Error).message }, { status, headers: { "Cache-Control": "no-store" } });
    }
  }
  if (query.get("interactions") === "1") {
    const session = getRpcSession(id);
    return NextResponse.json({
      pendingExtensionUiRequests: session?.isAlive() ? session.getPendingExtensionUiRequests() : [],
      uncommittedPrompts: getUncommittedPromptSubmissions(id),
    }, { headers: { "Cache-Control": "no-store" } });
  }
  try {
    const session = getRpcSession(id);
    if (!session || !session.isAlive()) return NextResponse.json({ running: false }, { headers: { "Cache-Control": "no-store" } });
    const state = await session.send({ type: "get_state" });
    return NextResponse.json({ running: session.isRunning(), runtimeAlive: true, state }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withConnectionDiagnostics(request, () => handleGet(request, context));
}
