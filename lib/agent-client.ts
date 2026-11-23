import { readNoticeRecovery, type NoticeRecovery } from "./notice-recovery";
// Client-side helper for POST /api/agent/[id].
//
// Every /api/agent/[id] route returns one of:
//   { success: true, data: <result> }
//   { error: string }              (non-2xx)
//
// Call sites previously repeated the same 5-line fetch block 13× in
// hooks/useAgentSession.ts. This helper collapses that down to one line.

import type { ExtensionUiRequest, ExtensionUiDeliveryResult } from "./types";
import { retainPromptSubmission, markPromptSubmissionUncertain, reconcilePromptSubmission, releasePromptSubmission, mergeServerPromptSubmissions, markPromptSubmissionStage, type PendingPromptSubmission } from "./prompt-submissions";
import { markPromptSubmissionsRecalled } from "./prompt-submissions";
import { persistDraftNow } from "./draft-store";

// Network ownership is tab-local; restored backups have no active POST.
const dispatchingPrompts = new Map<string, { count: number; streaming: boolean }>();
const dispatchKey = (sessionId: string, requestId: string) => JSON.stringify([sessionId, requestId]);
export const isPromptSubmissionDispatching = (requestId: string, sessionId?: string) => sessionId !== undefined
  ? dispatchingPrompts.has(dispatchKey(sessionId, requestId))
  : [...dispatchingPrompts.keys()].some((key) => (JSON.parse(key) as string[])[1] === requestId);
/** Only live requests in this tab count; restored backups never hold UI open. */
export const isStreamingPromptDispatchingForSession = (sessionId: string) =>
  [...dispatchingPrompts].some(([key, entry]) => entry.streaming && (JSON.parse(key) as string[])[0] === sessionId);
function endPromptDispatch(key: string): void {
  const entry = dispatchingPrompts.get(key);
  if (entry && entry.count > 1) dispatchingPrompts.set(key, { ...entry, count: entry.count - 1 });
  else dispatchingPrompts.delete(key);
}

export class AgentCommandError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly accepted?: boolean,
    public readonly recovery?: NoticeRecovery,
  ) {
    super(message);
    this.name = "AgentCommandError";
  }
}

export function isPromptRejectedError(error: unknown): error is AgentCommandError {
  return error instanceof AgentCommandError
    && error.code === "prompt_rejected"
    && error.accepted === false;
}

const localComposerRecoveries = new Map<string, { recovery: import("./draft-store").ComposerFileRecovery; restored: boolean }>();
export function takeMemoryComposerRecovery(sessionId:string,requestId:string):import("./draft-store").ComposerFileRecovery|null {
 const entry=localComposerRecoveries.get(JSON.stringify([sessionId,requestId]));if(!entry || entry.restored)return null;entry.restored=true;return structuredClone(entry.recovery);
}
export async function sendAgentCommand<T = unknown>(
  sessionId: string,
  command: Record<string, unknown>,
  options?: { sessionRecovery?: {cwd:string;executionEngine:"pi"|"codex"}; composerRecovery?: import("./draft-store").ComposerFileRecovery; onPromptIdentified?: (identity: { requestId: string; sessionId: string }) => void; onPromptRegistered?: (identity: { requestId: string; sessionId: string }) => void; beforeDispatch?: () => Promise<void> },
): Promise<T> {
  const requestId = command.type === "prompt"
    ? Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("")
    : null;
  const activeDispatchKey = requestId ? dispatchKey(sessionId, requestId) : null;
  let serverStaged = false;
  if (requestId && activeDispatchKey) {
    const previous = dispatchingPrompts.get(activeDispatchKey);
    dispatchingPrompts.set(activeDispatchKey, { count: (previous?.count ?? 0) + 1,
      streaming: Boolean(previous?.streaming || command.streamingBehavior === "followUp" || command.streamingBehavior === "steer") });
    // Bind presentation identity before the durable store publishes its row.
    // This does not authorize clearing the draft; registration still waits for IO.
    try { options?.onPromptIdentified?.({ requestId, sessionId }); } catch { /* UI-only observer. */ }
    const composerRecovery = options?.composerRecovery ? structuredClone(options.composerRecovery) : undefined;
    const memoryOnly = composerRecovery?.files.some(file => file.kind === "inline-text" || file.textContent !== undefined || file.inlineLanguage !== undefined) === true;
    if(composerRecovery && memoryOnly)localComposerRecoveries.set(JSON.stringify([sessionId,requestId]),{recovery:composerRecovery,restored:false});
    const durableRecovery = composerRecovery && !memoryOnly ? {text:composerRecovery.text,files:composerRecovery.files.map(({previewUrl, ...file})=>file)} : undefined;
    const retained: PendingPromptSubmission = { requestId, sessionId, message: String(command.message ?? ""),
      images: command.images as Array<{ data: string; mimeType: string }> | undefined,
      ...(Array.isArray(command.toolNames) && command.toolNames.every((v: unknown) => typeof v === "string") ? {toolNames: [...command.toolNames] as string[]} : {}),
      ...(options?.sessionRecovery ? {sessionRecovery:structuredClone(options.sessionRecovery)}:{}),
      ...(durableRecovery ? {composerRecovery:durableRecovery}:{}),
      ...(memoryOnly ? {composerRecoveryMemoryOnly:true}:{}),
      status: "sending" as const, createdAt: Date.now(), deliveryProtocol: 2 as const,
      ...(command.streamingBehavior === "steer" || command.streamingBehavior === "followUp" ? { streamingBehavior: command.streamingBehavior } : {}),
    };
    try {
      await retainPromptSubmission(retained);
    } catch (error) {
      const knownRejection = error instanceof Error && (error.message === "Prompt queue is full" || error.message === "Prompt identity already exists");
      let staged = false;
      let existingReceipt: { status: string; inFlight?: boolean } | null = null;
      if (!knownRejection) {
        // Staging never dispatches. A single same-ID retry is safe and lets
        // the server verify the content fingerprint even if its reply was lost.
        // A status-only read cannot prove that the saved original matches.
        for (let attempt = 0; attempt < 2 && !staged; attempt++) {
          try {
            const response: Response = await fetch(`/api/agent/${encodeURIComponent(sessionId)}`, {
              method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(8000),
              body: JSON.stringify({ type: "stage_prompt", requestId, command }),
            });
            const result: { success?: boolean; requestId?: string; receipt?: { status: string; inFlight?: boolean } } = await response.json();
            const confirmed = response.ok && result?.success === true && result?.requestId === requestId && typeof result?.receipt?.status === "string";
            if (confirmed && result.receipt) {
              staged = result.receipt.status === "staged";
              if (!staged) existingReceipt = result.receipt;
            }
            if (response.ok || response.status < 500) break;
          } catch { /* A staging request does not execute user work. */ }
        }
      }
      if (existingReceipt) {
        // The stage endpoint verified this identity and original. A prior
        // dispatch may already exist; never present it as definitely unsent.
        mergeServerPromptSubmissions([retained]);
        try { options?.onPromptRegistered?.({ requestId, sessionId }); } catch { /* UI-only observer. */ }
        reconcilePromptSubmission(requestId, existingReceipt, sessionId);
        endPromptDispatch(activeDispatchKey);
        if (existingReceipt.status === "committed" || existingReceipt.status === "accepted") return undefined as T;
        if (existingReceipt.status === "recalled" || existingReceipt.status === "cancelled") {
          throw new AgentCommandError("消息已撤回或取消，请核对已保留消息。", 409, "prompt_recalled", false);
        }
        markPromptSubmissionUncertain(requestId, sessionId);
        throw new AgentCommandError("消息可能已被接收，请核对已保留消息；本次没有重复发送。", 0, "prompt_uncertain");
      }
      if (staged) {
        serverStaged = true;
        // The server inbox owns the full original; the in-memory row only
        // keeps the current tab's existing presentation and receipt paths.
        mergeServerPromptSubmissions([{ ...retained, status: "staged" }]);
      } else {
        endPromptDispatch(activeDispatchKey);
        const reason = error instanceof Error && error.message === "Prompt queue is full"
          ? "待确认消息已达上限，请先在已保留消息中核对。"
          : error instanceof Error && error.message === "Prompt identity already exists"
            ? "消息标识冲突，请重新发送。"
            : "浏览器本地存储和服务端备份均未确认，请保留输入内容并重试。";
        throw new AgentCommandError(`无法保留待确认消息，内容已退回输入框，本次未发送。${reason}`, 0, "prompt_rejected", false);
      }
    }
  }
  // UI observes the same generated identity as the durable record, never text.
  // A presentation callback must not alter delivery or cause a replay.
  if (requestId) { try { options?.onPromptRegistered?.({ requestId, sessionId }); } catch { /* UI-only observer. */ } }
  let dispatched = false;
  try {
  // Admission to the local outbox precedes network preparation (including SSE).
  await options?.beforeDispatch?.();
  if (serverStaged && requestId) markPromptSubmissionStage(requestId, sessionId, false);
  dispatched = true;
  const isPrompt = command.type === "prompt";
  const isExtensionUi = command.type === "extension_ui_input" || command.type === "extension_ui_response";
  const timeoutSignal = isPrompt ? AbortSignal.timeout(30000) : isExtensionUi ? AbortSignal.timeout(12000) : command.type === "acknowledge_recalled_prompts" ? AbortSignal.timeout(8000) : undefined;
  const res = await fetch(`/api/agent/${encodeURIComponent(sessionId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...command, ...(requestId ? { requestId } : {}) }),
    ...(timeoutSignal ? { signal: timeoutSignal } : {}),
  });
  let body: {
    success?: boolean;
    data?: T;
    error?: string;
    code?: string;
    accepted?: boolean;
    recovery?: unknown;
    receipt?: { status: string; inFlight?: boolean };
  };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    body = {};
  }
  if (!res.ok || body.error) {
    throw new AgentCommandError(
      body.error ?? `HTTP ${res.status}`,
      res.status,
      body.code,
      body.accepted,
      readNoticeRecovery(body.recovery),
    );
  }
  if (isPrompt && body.success !== true) throw new Error("发送响应未确认");
  if (isExtensionUi && body.success !== true) {
    throw new AgentCommandError("回答响应未确认", res.status);
  }
  if (requestId) {
    reconcilePromptSubmission(requestId, body.receipt ?? { status: "accepted" }, sessionId);
    if (body.receipt?.status === "unconfirmed") {
      throw new AgentCommandError("发送结果待确认，原消息已保留，未重复发送。", res.status, "prompt_uncertain");
    }
    if (serverStaged && (body.receipt?.status === "recalled" || body.receipt?.status === "cancelled")) {
      throw new AgentCommandError("消息在发送前已撤回或取消，本次没有执行。", 409, "prompt_recalled", false);
    }
  }
  const recalled = (body.data as { recalledPromptRequestIds?: unknown } | undefined)?.recalledPromptRequestIds;
  const recalledIds = new Set(Array.isArray(recalled) ? recalled.filter((id): id is string => typeof id === "string") : []);
  const cancelled = (body.data as { cancelledPromptRequestIds?: unknown } | undefined)?.cancelledPromptRequestIds;
  if (Array.isArray(cancelled)) for (const id of cancelled) {
    // Codex v2 also lists recalls as removed-from-queue. Only a saved draft's
    // later acknowledgement may retire their retained original.
    if (typeof id === "string" && !recalledIds.has(id)) releasePromptSubmission(id, sessionId);
  }
  const handoff = (body.data as { handoffPromptRequestIds?: unknown } | undefined)?.handoffPromptRequestIds;
  if (Array.isArray(handoff)) for (const id of handoff) {
    if (typeof id === "string" && !recalledIds.has(id)) releasePromptSubmission(id, sessionId);
  }
  if (recalledIds.size) markPromptSubmissionsRecalled([...recalledIds], false, sessionId);
  return body.data as T;
  } catch (error) {
    if (requestId) {
      if (error instanceof AgentCommandError && error.code === "prompt_recalled") throw error;
      if (!dispatched) { markPromptSubmissionUncertain(requestId, sessionId); throw error; }
      if (isPromptRejectedError(error)) markPromptSubmissionUncertain(requestId, sessionId);
      else {
        // Read-only recovery: never replay a prompt whose response was lost.
        try {
          const receipt = await readPromptReceipt(sessionId, requestId);
          if (serverStaged && receipt.status === "staged") markPromptSubmissionStage(requestId, sessionId, true);
          if (receipt.status === "committed" || receipt.status === "accepted" || receipt.status === "cancelled" || receipt.status === "handoff") {
            reconcilePromptSubmission(requestId, receipt, sessionId);
            return undefined as T;
          }
          if (receipt.status === "rejected") {
            markPromptSubmissionUncertain(requestId, sessionId);
            throw new AgentCommandError(receipt.error ?? "消息未发送", 500, "prompt_rejected", false);
          }
        } catch (recoveryError) {
          if (isPromptRejectedError(recoveryError)) throw recoveryError;
        }
        markPromptSubmissionUncertain(requestId, sessionId);
      }
    }
    throw error;
  } finally {
    if (activeDispatchKey) endPromptDispatch(activeDispatchKey);
  }
}

export async function readPromptReceipt(sessionId: string, requestId: string): Promise<{ status: "staged" | "committed" | "accepted" | "unconfirmed" | "pending" | "unknown" | "rejected" | "cancelled" | "recalled" | "handoff"; error?: string; inFlight?: boolean; reason?: "runtime_exit" }> {
  const response = await fetch(`/api/agent/${encodeURIComponent(sessionId)}?requestId=${encodeURIComponent(requestId)}`, { signal: AbortSignal.timeout(8000), cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const receipt = await response.json();
  if (!["staged", "committed", "accepted", "unconfirmed", "pending", "unknown", "rejected", "cancelled", "recalled", "handoff"].includes(receipt.status)) throw new Error("Invalid prompt receipt");
  return receipt;
}

// Transport admission lock, not another UI queue: an uncertain write survives
// component/session remounts in this tab and cannot be replayed without proof.
const extensionUiWrites = new Map<string, {sessionId: string; id: string; state: "inFlight" | "uncertain"}>();
const extensionUiWriteKey = (sessionId: string, id: string) => JSON.stringify([sessionId, id]);

export function validateExtensionUiSnapshot(data: unknown): ExtensionUiRequest[] {
  if (!data || typeof data !== "object") {
    throw new Error("Invalid extension UI state snapshot: body must be an object");
  }
  const obj = data as Record<string, unknown>;
  if (typeof obj.runtimeAlive !== "boolean") {
    throw new Error("Invalid extension UI state snapshot: missing runtimeAlive declaration");
  }
  if (!Array.isArray(obj.pendingExtensionUiRequests)) {
    throw new Error("Invalid extension UI state snapshot: pendingExtensionUiRequests must be an array");
  }
  for (const item of obj.pendingExtensionUiRequests) {
    if (!item || typeof item !== "object") {
      throw new Error("Invalid extension UI state snapshot: request item must be an object");
    }
    const req = item as Record<string, unknown>;
    if (typeof req.id !== "string" || !req.id) {
      throw new Error("Invalid extension UI state snapshot: request missing id");
    }
    if (req.type !== "extension_ui_request") {
      throw new Error("Invalid extension UI state snapshot: request missing type");
    }
    if (!["select", "confirm", "input", "editor", "custom"].includes(String(req.method))) {
      throw new Error("Invalid extension UI state snapshot: request missing method");
    }
    if (req.method === "custom") {
      if (!Array.isArray(req.lines) || req.lines.some(line => typeof line !== "string")) {
        throw new Error("Invalid extension UI state snapshot: custom request missing lines");
      }
      if (req.askUser !== undefined) {
        const question = req.askUser as Record<string, unknown> | null;
        if (!question || typeof question !== "object" || typeof question.question !== "string" || typeof question.toolCallId !== "string"
          || !Array.isArray(question.options) || question.options.some(option => !option || typeof option !== "object" || typeof (option as Record<string, unknown>).title !== "string")) {
          throw new Error("Invalid extension UI state snapshot: corrupt question");
        }
      }
    }
  }
  if (obj.runtimeAlive === false && obj.pendingExtensionUiRequests.length) {
    throw new Error("Invalid extension UI state snapshot: dead runtime has pending requests");
  }
  return obj.pendingExtensionUiRequests as ExtensionUiRequest[];
}

export function validateExtensionUiAck(
  ack: unknown,
  expectedId: string,
  expectedMethod: string,
): ExtensionUiDeliveryResult | null {
  if (!ack || typeof ack !== "object") return null;
  const obj = ack as Record<string, unknown>;
  if (obj.id !== expectedId) return null;
  if (obj.status === "closed") {
    return { status: "closed" };
  }
  if (obj.status === "pending") {
    const req = obj.request as ExtensionUiRequest | undefined;
    if (!req || typeof req !== "object") return null;
    if (req.type !== "extension_ui_request" || req.id !== expectedId || req.method !== expectedMethod) return null;
    try { validateExtensionUiSnapshot({runtimeAlive: true, pendingExtensionUiRequests: [req]}); }
    catch { return null; }
    return { status: "pending", request: req };
  }
  return null;
}

export async function checkExtensionUiState(sessionId: string): Promise<ExtensionUiRequest[]> {
  const timeoutMs = 5000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/state?extensionUi=1`, {
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    const data = JSON.parse(text);
    const pending = validateExtensionUiSnapshot(data);
    const ids = new Set(pending.map(request => request.id));
    for (const [key, write] of extensionUiWrites) {
      if (write.sessionId === sessionId && write.state === "uncertain" && !ids.has(write.id)) extensionUiWrites.delete(key);
    }
    return pending;
  } finally {
    clearTimeout(timer);
  }
}

export type ExtensionUiCommandPayload =
  | { type: "extension_ui_response"; id: string; method: string; [key: string]: unknown }
  | { type: "extension_ui_input"; id: string; method: "custom"; data: string | string[] };

export async function deliverExtensionUiInput(
  sessionId: string,
  payload: ExtensionUiCommandPayload,
): Promise<ExtensionUiDeliveryResult> {
  const { id, method } = payload;
  const key = extensionUiWriteKey(sessionId, id);
  const existing = extensionUiWrites.get(key);
  if (existing) {
    if (existing.state === "uncertain") {
      try {
        const pending = await checkExtensionUiState(sessionId);
        if (!pending.some(request => request.id === id)) return { status: "closed" };
      } catch { /* Ambiguous writes remain locked; never resend. */ }
    }
    return { status: "uncertain", message: "结果待确认，未重复发送" };
  }
  // Fail closed rather than evicting an unresolved write to make room.
  if (extensionUiWrites.size >= 1024) return { status: "uncertain", message: "待确认请求过多，请先检查状态" };
  const admission = {sessionId, id, state: "inFlight" as const};
  // A terminal can legitimately send distinct keystrokes before the previous
  // ACK arrives. Only discrete answer batches/dialog responses take admission;
  // uncertain writes still block every subsequent input until read-only proof.
  if (payload.type === "extension_ui_response" || Array.isArray(payload.data)) extensionUiWrites.set(key, admission);
  try {
    const rawAck = await sendAgentCommand<unknown>(sessionId, payload);
    const validated = validateExtensionUiAck(rawAck, id, method);
    if (validated) {
      if (validated.status === "closed" || extensionUiWrites.get(key) === admission) extensionUiWrites.delete(key);
      return validated;
    }
    extensionUiWrites.set(key, {sessionId, id, state: "uncertain"});
    // Unacknowledged / corrupt / legacy ACK: read-only check
    try {
      const pending = await checkExtensionUiState(sessionId);
      const stillPending = pending.find((r) => r.id === id);
      if (!stillPending) return { status: "closed" };
      return { status: "uncertain", message: "结果待确认，未重复发送" };
    } catch {
      return { status: "uncertain", message: "结果待确认，未重复发送" };
    }
  } catch {
    // Network failure / timeout / 5xx on POST: read-only check to see if server actually processed & closed
    extensionUiWrites.set(key, {sessionId, id, state: "uncertain"});
    try {
      const pending = await checkExtensionUiState(sessionId);
      const stillPending = pending.find((r) => r.id === id);
      if (!stillPending) return { status: "closed" };
      return { status: "uncertain", message: "结果待确认，未重复发送" };
    } catch {
      return { status: "uncertain", message: "结果待确认，未重复发送" };
    }
  }
}

const recalledAcknowledgements = new Map<string, Promise<void>>();

export async function acknowledgeRecalledPrompts(sessionId: string, requestIds: string[], draftKey = sessionId): Promise<void> {
  if (!requestIds.length) return;
  const ids = [...new Set(requestIds)].sort();
  const identity = JSON.stringify([sessionId, draftKey, ids]);
  const existing = recalledAcknowledgements.get(identity);
  if (existing) return existing;
  // Install the claim before persistence or state notifications can re-enter.
  const pending = Promise.resolve().then(async () => {
    if (!persistDraftNow(draftKey)) return;
    markPromptSubmissionsRecalled(ids, true, sessionId);
    try { await sendAgentCommand(sessionId, { type: "acknowledge_recalled_prompts", requestIds: ids }); }
    catch { /* Preserve backup for later authoritative receipt checks. */ }
  });
  recalledAcknowledgements.set(identity, pending);
  try { await pending; }
  finally { if (recalledAcknowledgements.get(identity) === pending) recalledAcknowledgements.delete(identity); }
}
