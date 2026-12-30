import { hasExactPersistedUserEvidence } from "@/lib/codex-persisted-delivery";
import { decodeCodexSessionId, isNativeCodexSessionId } from "@/lib/codex-connection-session-id";
import { CodexBridgeError } from "@/lib/execution-engines/codex-bridge-client";
import { withConnectionDiagnostics } from "@/lib/connection-diagnostics-server";
import { noticeRecoveryFromError } from "@/lib/notice-recovery";
import { isCodexSessionId } from "@/lib/execution-engine-settings";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { resolveSessionPath } from "@/lib/session-reader";
import { findSessionDeletionTombstone } from "@/lib/session-deletion-audit";
import {
  READ_ONLY_AGENT_TOOLS,
  WRITE_AGENT_TOOLS,
} from "@/lib/web-permissions";
import { authorizeRpcCommand } from "@/lib/rpc/rpc-command-policy";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";
import { resolveEffectiveUserPermissionsForUser, resolveRequestWebUser, type ResolvedWebUser } from "@/lib/web-users";
import { startRpcSession, getRpcSession, setRpcSessionTools } from "@/lib/rpc-manager";
import { acknowledgeRecalledPromptDelivery, commitPromptDelivery, matchesDurablePromptOriginal, getNativePromptAttempt, getClientPromptAttempt, isLegacyPromptAttempt, validClientPromptAttempt, getPromptReceipt, getUncommittedPromptSubmissions, isPromptCoordinationUncertain, isPromptDeliveryCommitting, runPromptDelivery, stagePromptDelivery, recallStagedPromptDelivery, validPromptRequestId } from "@/lib/prompt-delivery";

function isClosingBeforeExecutionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ((error as { code?: unknown }).code === "session_owner_closing") return true;
  return error instanceof Error && error.message === "Session owner is closing; command was not executed";
}

async function executeCommand(
  id: string,
  body: Record<string, unknown>,
  forceReadOnlyTools = false,
  webUser: ResolvedWebUser | null = null,
): Promise<unknown> {

  if (body.type === "acknowledge_recalled_prompts") {
    const requestIds = body.requestIds;
    if (!Array.isArray(requestIds) || requestIds.length > 512 || !requestIds.every(validPromptRequestId)) throw new Error("Invalid recalled prompt IDs");
    if (isCodexSessionId(id) && !isNativeCodexSessionId(id)) {
      if (!Array.isArray(body.clientAttempts) || body.clientAttempts.length !== requestIds.length
          || body.clientAttempts.some((attempt, index) => !attempt || typeof attempt !== "object" || Array.isArray(attempt)
            || (attempt as Record<string, unknown>).requestId !== requestIds[index]
            || !validClientPromptAttempt((attempt as Record<string, unknown>).clientAttemptId)))
        throw new Error("Codex 恢复确认缺少对应的发送身份");
      const attempts = body.clientAttempts as Array<{ requestId: string; clientAttemptId: string }>;
      const acknowledgedClientAttempts = attempts.filter(attempt => acknowledgeRecalledPromptDelivery(id, attempt.requestId, attempt.clientAttemptId));
      return { acknowledgedClientAttempts, cancelledPromptRequestIds: acknowledgedClientAttempts.map(attempt => attempt.requestId) };
    }
    for (const requestId of requestIds) acknowledgeRecalledPromptDelivery(id, requestId);
    return { cancelledPromptRequestIds: requestIds.filter(requestId => getPromptReceipt(id, requestId).status === "cancelled") };
  }
  // Proxy authentication/origin checks and POST command validation still apply.
  // Retired statistics must not restore a cold Codex runtime just to refuse them.
  if (isCodexSessionId(id) && !isNativeCodexSessionId(id) && body.type === "get_session_stats") {
    decodeCodexSessionId(id); // Pure validation retained from runtime acquisition; no config or network.
    return { disabled: true, reason: "codex_statistics_retired", message: "Codex 统计已停用，请使用官方账号统计" };
  }
  if (isCodexSessionId(id)) return (await (await import("@/lib/execution-engines/codex-engine")).getCodexRuntime(id)).send(body);
  if (isAcpSessionId(id)) return (await (await import("@/lib/execution-engines/acp-engine")).getAcpRuntime(id)).send(body);
  const requestedToolNames = body.toolNames;
  if (requestedToolNames !== undefined
    && (!Array.isArray(requestedToolNames) || requestedToolNames.some((name) => typeof name !== "string"))) {
    throw new Error("toolNames must be an array of strings");
  }
  let toolNames = requestedToolNames as string[] | undefined;
  if (forceReadOnlyTools) {
    toolNames = Array.isArray(toolNames)
      ? toolNames.filter((name) => !WRITE_AGENT_TOOLS.has(name))
      : [...READ_ONLY_AGENT_TOOLS];
  }
  const existing = getRpcSession(id);
  if (body.type === "set_tools") {
    const filePath = existing?.sessionFile || await resolveSessionPath(id) || undefined;
    if (!existing?.isAlive() && !filePath) throw new Error("Session not found");
    const changed = await setRpcSessionTools(id, filePath, toolNames, { webUser });
    return { sessionId: changed.sessionId, recreated: changed.recreated };
  }
  if (existing?.isAlive()) {
    try {
      return await existing.send(body);
    } catch (error) {
      if (!isClosingBeforeExecutionError(error)) throw error;
    }
  }
  const filePath = await resolveSessionPath(id);
  if (!filePath) throw new Error("Session not found");
  const { session } = await startRpcSession(id, filePath, undefined, {
    ...(toolNames !== undefined ? { toolNames } : {}),
    ...(webUser ? { webUser } : {}),
  });
  return await session.send(body);
}

// A request ID identifies one submission, not the text (identical messages are valid).
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { denied } = await authorizeRequestSessionAccess(req, id);
  if (denied) {
    return NextResponse.json({ error: "当前账号无权操作该会话" }, { status: 403 });
  }
  let commandType: string | undefined;
  let requestId: string | undefined;
  try {
    const body = await req.json() as Record<string, unknown>;
    commandType = typeof body.type === "string" ? body.type : undefined;
    const webUser = resolveRequestWebUser(req);
    const effectivePermissions = webUser?.role === "member" ? resolveEffectiveUserPermissionsForUser(webUser) : null;
    const authDecision = authorizeRpcCommand(body, {
      role: webUser?.role ?? null,
      effectivePermissions,
    });
    if (!authDecision.allowed) {
      return NextResponse.json({ error: authDecision.error }, { status: authDecision.status });
    }
    const forceReadOnlyTools = authDecision.forceReadOnlyTools;
    if (body.type === "verify_delivered_original") {
      if (!validPromptRequestId(body.requestId) || !body.original || typeof body.original !== "object" || Array.isArray(body.original)) {
        return NextResponse.json({ verified: false }, { status: 400 });
      }
      const original = body.original as Record<string, unknown>;
      if (typeof original.message !== "string"
          || (original.images !== undefined && (!Array.isArray(original.images) || original.images.some((image) =>
            !image || typeof image !== "object" || typeof image.data !== "string" || typeof image.mimeType !== "string")))
          || (original.streamingBehavior !== undefined && original.streamingBehavior !== "steer" && original.streamingBehavior !== "followUp")
          || (original.toolNames !== undefined && (!Array.isArray(original.toolNames) || original.toolNames.some((name) => typeof name !== "string")))) {
        return NextResponse.json({ verified: false }, { status: 400 });
      }
      const requestId = body.requestId;
      const before = matchesDurablePromptOriginal(id, requestId, original);
      let proof = false;
      if (before) {
        if (isCodexSessionId(id)) {
          proof = await (await import("@/lib/execution-engines/codex-engine")).hasCodexPersistedOriginal(id, requestId, original).catch(() => false);
        } else if (isAcpSessionId(id)) {
          const text = typeof original.message === "string" ? original.message : "";
          proof = await (await import("@/lib/execution-engines/acp-engine"))
            .hasAcpPersistedRequest(id, requestId, text)
            .catch(() => false);
        } else {
          const { verifyPiPersistedOriginal } = await import("@/lib/pi-delivery-proof");
          for (let attempt = 0; attempt < 3; attempt++) {
            proof = await verifyPiPersistedOriginal(id, requestId, original).catch(() => false);
            if (proof || attempt === 2) break;
            await new Promise((resolve) => setTimeout(resolve, 120));
          }
        }
      }
      const verified = proof && matchesDurablePromptOriginal(id, requestId, original);
      return NextResponse.json({ verified }, { headers: { "Cache-Control": "no-store" } });
    }
    if (body.type === "recall_staged_prompt") {
      if (!validPromptRequestId(body.requestId)) return NextResponse.json({ error: "Invalid staged prompt" }, { status: 400 });
      return NextResponse.json({ success: true, data: recallStagedPromptDelivery(id, body.requestId, typeof body.clientAttemptId === "string" ? body.clientAttemptId : undefined) });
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
      if (!isCodexSessionId(id) && !isAcpSessionId(id)) {
        const existing = getRpcSession(id);
        if (existing?.isAlive()) existing.persistPromptRecoverySession();
        else if (!await resolveSessionPath(id)) throw new Error("Session not found");
      }
      if (isCodexSessionId(id) && !isNativeCodexSessionId(id) && !validClientPromptAttempt(command.clientAttemptId))
        return NextResponse.json({ error: "页面版本已过期，请刷新后重新发送", code: "prompt_refresh_required", accepted: false }, { status: 409 });
      const staged = stagePromptDelivery(id, body.requestId, { ...command, requestId: body.requestId });
      const clientAttemptId = getClientPromptAttempt(id, body.requestId);
      return NextResponse.json({ success: true, requestId: body.requestId, receipt: { ...staged, ...(clientAttemptId ? { clientAttemptId } : {}) } });
    }
    if (body.type === "prompt" && body.requestId !== undefined && !validPromptRequestId(body.requestId)) {
      throw new Error("Invalid prompt request ID");
    }
    if (body.type === "prompt" && body.requestId === undefined) body.requestId = randomUUID();
    if (body.type === "prompt" && isCodexSessionId(id) && !validClientPromptAttempt(body.clientAttemptId))
      return NextResponse.json({ error: "页面版本已过期，请刷新后重新发送", code: "prompt_refresh_required", accepted: false }, { status: 409 });
    requestId = validPromptRequestId(body.requestId) ? body.requestId : undefined;
    const execute = (nativeAttemptId?: string) => {
      if (body.type === "prompt" && isCodexSessionId(id)) {
        if (!nativeAttemptId) throw Object.assign(new Error("Native prompt attempt is unavailable"), { deliveryUncertain: true });
        return executeCommand(id, { ...body, nativeAttemptId }, forceReadOnlyTools, webUser);
      }
      return executeCommand(id, body, forceReadOnlyTools, webUser);
    };
    const result = body.type === "prompt" && validPromptRequestId(body.requestId)
      ? await runPromptDelivery(id, body.requestId, body, execute)
      : await execute();
    const clientAttemptId = commandType === "prompt" && requestId ? getClientPromptAttempt(id, requestId) : null;
    return NextResponse.json({ success: true, data: result, ...(commandType === "prompt" && requestId ? { requestId, receipt: { ...getPromptReceipt(id, requestId), ...(clientAttemptId ? { clientAttemptId } : {}) } } : {}) });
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
  const { denied } = await authorizeRequestSessionAccess(req, id);
  if (denied) {
    return NextResponse.json({ error: "当前账号无权读取该会话" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const query = new URL(req.url).searchParams;
  if (query.get("handoffReview") === "1") {
    if (isCodexSessionId(id) || isAcpSessionId(id)) return NextResponse.json({ handoffs: [] }, { headers: { "Cache-Control": "no-store" } });
    // The current handoff store is Linux-only. Report capability, not an
    // empty successful review or a misleading path/connection failure.
    if (process.platform === "win32") return NextResponse.json({
      supported: false,
      code: "handoff_platform_unsupported",
      message: "Windows 暂不支持任务接力状态查看；原任务未更改，请在原会话中核对。",
    }, { status: 501, headers: { "Cache-Control": "no-store" } });
    const operationId = query.get("operationId");
    try {
      const [{ getAgentDir }, { listWorkgroupHandoffReviews, readWorkgroupHandoffReview, readWorkgroupHandoffImage, readWorkgroupHandoffTarget }] = await Promise.all([
        import("@earendil-works/pi-coding-agent"), import("@/lib/workgroup-handoff-review"),
      ]);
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
    } catch (error) {
      const handoffCode = (error as { code?: unknown })?.code;
      const isHandoffErr = (error as { name?: string })?.name === "HandoffError" || typeof handoffCode === "string";
      if (handoffCode === "INVALID_ID" || handoffCode === "INVALID_ARGUMENT") {
        return NextResponse.json({ error: "任务接力参数无效" }, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      if (operationId === null && isHandoffErr) {
        return NextResponse.json({ handoffs: [], unavailable: true }, { headers: { "Cache-Control": "no-store" } });
      }
      return NextResponse.json({ error: "任务接力记录当前不可读取" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
  }
  // A missing process-local wrapper does not prove that another process has
  // stopped owning the queue. Reads must not turn an admitted record into a
  // recall until a cross-process owner/Stop fence proves it is safe.
  // This durable queue read must not wait for a runtime/history/SSE connection.
  const tombstone = findSessionDeletionTombstone(id);
  if (tombstone) {
    const liveOrDisk = !isCodexSessionId(id) && !isAcpSessionId(id) && (Boolean(getRpcSession(id)?.isAlive()) || Boolean(await resolveSessionPath(id)));
    if (!liveOrDisk) {
      return NextResponse.json(
        { error: "Session deleted", code: "session_deleted", deletedAt: tombstone.deletedAt },
        { status: 410, headers: { "Cache-Control": "no-store" } },
      );
    }
  }
  if (query.get("inbox") === "1") return NextResponse.json({ uncommittedPrompts: getUncommittedPromptSubmissions(id) }, { headers: { "Cache-Control": "no-store" } });
  const requestId = query.get("requestId");
  if (requestId !== null) {
    if (!validPromptRequestId(requestId)) return NextResponse.json({ error: "Invalid prompt request ID" }, { status: 400 });
    let codexDeliveryStatus: string | undefined;
    // Read the exact native user proof before interpreting a failed/recall status.
    // A late persisted user item does not authorize rewriting any terminal receipt.
    const engine = isCodexSessionId(id) ? await import("@/lib/execution-engines/codex-engine") : undefined;
    const nativeAttemptId = engine ? getNativePromptAttempt(id, requestId) : null;
    const clientAttemptId = engine ? getClientPromptAttempt(id, requestId) : null;
    const legacyAttempt = engine ? isLegacyPromptAttempt(id, requestId) : false;
    const nativeId = engine ? nativeAttemptId ?? engine.submissionUuid(requestId) : null;
    const nativeReceipt = engine && nativeId ? await engine.readCodexDeliveryReceipt(id, requestId, nativeId).catch(() => undefined) : undefined;
    const sameAttempt = Boolean(nativeAttemptId && clientAttemptId && getNativePromptAttempt(id, requestId) === nativeAttemptId
      && getClientPromptAttempt(id, requestId) === clientAttemptId);
    const observedStatus = getPromptReceipt(id, requestId).status;
    const persistedUserConfirmed = Boolean(engine && nativeId && (sameAttempt || legacyAttempt)
      && hasExactPersistedUserEvidence(nativeReceipt, nativeId));
    if (engine && sameAttempt && nativeAttemptId && ["pending", "accepted", "unconfirmed"].includes(observedStatus)) {
      if (persistedUserConfirmed) {
        await commitPromptDelivery(id, requestId, { handled: true, nativeAttemptId, clientAttemptId: clientAttemptId! }).catch(() => undefined);
      } else if (nativeReceipt !== undefined) {
        codexDeliveryStatus = await engine.reconcileCodexDelivery(id, requestId, nativeReceipt, nativeAttemptId, clientAttemptId!).catch(() => undefined);
      }
    }
    const storedReceipt = getPromptReceipt(id, requestId);
    if (isAcpSessionId(id) && ["unknown", "staged", "pending", "accepted", "unconfirmed"].includes(storedReceipt.status)) {
      const pendingRow = getUncommittedPromptSubmissions(id).find((item) => item.requestId === requestId);
      const acpPersisted = await (await import("@/lib/execution-engines/acp-engine"))
        .hasAcpPersistedRequest(id, requestId, pendingRow?.message)
        .catch(() => false);
      if (acpPersisted) {
        await commitPromptDelivery(id, requestId, { handled: true }).catch(() => undefined);
        return NextResponse.json(
          { status: "committed", persistedUserConfirmed: true, inFlight: false },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
    }
    const session = getRpcSession(id);
    const proofStillBound = nativeAttemptId ? getNativePromptAttempt(id, requestId) === nativeAttemptId && getClientPromptAttempt(id, requestId) === clientAttemptId
      : legacyAttempt && isLegacyPromptAttempt(id, requestId);
    return NextResponse.json({ ...storedReceipt, ...(nativeAttemptId && clientAttemptId && proofStillBound ? { clientAttemptId } : {}), ...(persistedUserConfirmed && proofStillBound ? { persistedUserConfirmed: true } : {}),
      // Read-only: an admitted queue/run may legitimately be awaiting its user entry.
      inFlight: codexDeliveryStatus === "queued" || codexDeliveryStatus === "accepted" || Boolean(session?.isAlive() && session.isPromptRequestActive(requestId)) || isPromptDeliveryCommitting(id, requestId),
    }, { headers: { "Cache-Control": "no-store" } });
  }
  if (isAcpSessionId(id)) {
    try {
      const runtime = await (await import("@/lib/execution-engines/acp-engine")).getAcpRuntime(id);
      if (query.get("interactions") === "1") {
        return NextResponse.json({
          pendingExtensionUiRequests: runtime.getPendingExtensionUiRequests(),
          uncommittedPrompts: getUncommittedPromptSubmissions(id),
        });
      }
      return NextResponse.json(
        { running: runtime.isStreaming, runtimeAlive: runtime.isAlive(), state: runtime.getState() },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (error) {
      return NextResponse.json({ error: (error as Error).message }, { status: 502, headers: { "Cache-Control": "no-store" } });
    }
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
  let session: ReturnType<typeof getRpcSession>;
  try {
    session = getRpcSession(id);
    if (!session || !session.isAlive()) return NextResponse.json({ running: false }, { headers: { "Cache-Control": "no-store" } });
    const state = await session.send({ type: "get_state" });
    const running = typeof (session as { isForegroundRunning?: () => boolean }).isForegroundRunning === "function"
      ? (session as { isForegroundRunning: () => boolean }).isForegroundRunning()
      : session.isRunning();
    return NextResponse.json({ running, runtimeAlive: true, state }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (!session?.isAlive() || isClosingBeforeExecutionError(error)) {
      return NextResponse.json({ running: false }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withConnectionDiagnostics(request, () => handleGet(request, context));
}
