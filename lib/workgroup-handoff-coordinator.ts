import { createHash } from "node:crypto";
import {
  type HandoffPayload,
  type HandoffRecord,
  type WorkgroupHandoffStore,
} from "./workgroup-handoff-store.ts";

/** These are trusted server adapters, never user-provided proof objects. */
export interface HandoffCoordinatorPorts {
  readCandidate(sourceSessionId: string, sourceRequestId: string, token: string): Promise<HandoffPayload>;
  prepareWorker(sourceSessionId: string, targetSessionId: string, title: string): Promise<void>;
  parkCandidate(sourceSessionId: string, sourceRequestId: string, token: string): Promise<void>;
  verifyParked(record: HandoffRecord, payload: HandoffPayload): Promise<boolean>;
  deliver(record: HandoffRecord, payload: HandoffPayload): Promise<void>;
  verifyDelivered(record: HandoffRecord): Promise<"accepted" | "committed" | null>;
}
export interface DelegateQueuedTask {
  sourceSessionId: string;
  sourceRequestId: string;
  token: string;
  title: string;
}
export interface HandoffCoordinator {
  delegate(input: DelegateQueuedTask): Promise<HandoffRecord>;
}

function digest(value: string): string { return createHash("sha256").update(value).digest("hex"); }
function stableUuid(value: string): string {
  const hex = digest(value).slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8).join("")}-${hex.slice(8, 12).join("")}-${hex.slice(12, 16).join("")}-${hex.slice(16, 20).join("")}-${hex.slice(20).join("")}`;
}
function validId(value: string): boolean {
  return typeof value === "string" && /^[a-zA-Z0-9-]{16,80}$/.test(value);
}
function validTitle(value: string): boolean {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 120 && !/[\u0000-\u001f\u007f]/.test(value);
}
function code(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error ? String(error.code) : undefined;
}

/**
 * Exactly one claimant may park and deliver an accepted queue item. A durable
 * intent binds both identities and the exact original payload before effects.
 * A claimed-but-unconfirmed stage is never retried or represented as success.
 * The adapters independently read real queue and receipt state; the ledger's
 * structural proofs alone are never treated as external evidence.
 */
export function createHandoffCoordinator(store: WorkgroupHandoffStore, ports: HandoffCoordinatorPorts): HandoffCoordinator {
  const flights = new Map<string, Promise<HandoffRecord>>();
  async function execute(input: DelegateQueuedTask, operationId: string, targetSessionId: string, targetRequestId: string): Promise<HandoffRecord> {
    let record = store.getHandoff(operationId);
    if (record) {
      if (record.sourceSessionId !== input.sourceSessionId || record.sourceRequestId !== input.sourceRequestId ||
          record.targetSessionId !== targetSessionId || record.targetRequestId !== targetRequestId) throw new Error("工作会话接力身份冲突。");
      // A live claimant or a process that stopped mid-step owns these states.
      // Return them for observation; never guess whether to repeat a side effect.
      if (record.state !== "intent" && record.state !== "parked") return record;
    } else {
      const payload = await ports.readCandidate(input.sourceSessionId, input.sourceRequestId, input.token);
      record = store.createIntent({ operationId, sourceSessionId: input.sourceSessionId,
        sourceRequestId: input.sourceRequestId, targetSessionId, targetRequestId,
        requestIdentity: input.sourceRequestId, payload });
      if (record.state !== "intent") return record;
    }
    const payload = store.readPayload(operationId);
    if (record.state === "intent") {
      try { record = store.transitionState(operationId, { expectedState: "intent", expectedRevision: record.revision, newState: "parking" }); }
      catch (error) { if (code(error) === "CAS_CONFLICT") return store.getHandoff(operationId)!; throw error; }
      try {
        // Create and label a visible worker before removing the source: if this
        // step fails, the user's original remains in the source queue.
        await ports.prepareWorker(input.sourceSessionId, targetSessionId, input.title.trim());
        await ports.parkCandidate(input.sourceSessionId, input.sourceRequestId, input.token);
        if (!await ports.verifyParked(record, payload)) throw new Error("source handoff not confirmed");
        record = store.transitionState(operationId, { expectedState: "parking", expectedRevision: record.revision, newState: "parked",
          proof: { kind: "source_handoff", sessionId: input.sourceSessionId, requestId: input.sourceRequestId,
            status: "handoff", queueAbsent: true, payloadHash: record.payloadHash } });
      } catch {
        // The queue may have changed after an exception; never infer removal.
        return store.markNeedsReview(operationId, { expectedState: "parking", expectedRevision: record.revision, reviewReason: "unknown" });
      }
    }
    try { record = store.transitionState(operationId, { expectedState: "parked", expectedRevision: record.revision, newState: "delivering" }); }
    catch (error) { if (code(error) === "CAS_CONFLICT") return store.getHandoff(operationId)!; throw error; }
    try {
      await ports.deliver(record, payload);
      const confirmed = await ports.verifyDelivered(record);
      if (confirmed !== "accepted" && confirmed !== "committed") throw new Error("target delivery not confirmed");
      return store.transitionState(operationId, { expectedState: "delivering", expectedRevision: record.revision, newState: "delivered",
        proof: { kind: "target_delivered", sessionId: record.targetSessionId, requestId: record.targetRequestId,
          status: confirmed, payloadHash: record.payloadHash } });
    } catch {
      // Never dispatch again after a lost reply, timeout or uncertain receipt.
      return store.markNeedsReview(operationId, { expectedState: "delivering", expectedRevision: record.revision, reviewReason: "unknown" });
    }
  }
  return {
    delegate(input) {
      if (!input || !validId(input.sourceSessionId) || !validId(input.sourceRequestId) ||
          typeof input.token !== "string" || !input.token.trim() || input.token.length > 256 || !validTitle(input.title)) {
        return Promise.reject(new Error("工作会话接力参数无效。"));
      }
      const key = JSON.stringify([input.sourceSessionId, input.sourceRequestId]);
      const operationId = `wg-${digest(key).slice(0, 48)}`;
      const targetSessionId = stableUuid(`workgroup-session:${key}`);
      const targetRequestId = stableUuid(`workgroup-request:${key}`);
      const existing = flights.get(operationId);
      if (existing) return existing;
      const promise = execute(input, operationId, targetSessionId, targetRequestId).finally(() => flights.delete(operationId));
      flights.set(operationId, promise);
      return promise;
    },
  };
}
