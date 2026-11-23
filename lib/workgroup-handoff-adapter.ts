import type { SessionEntry } from "./types";
import { readSubagentSessionResources } from "./subagents";
import { createStateStore } from "./enhancement-state-store.cjs";
import { getPromptDeliveryHandoffPayload, getPromptReceipt, runPromptDelivery } from "./prompt-delivery";
import { resolveSessionPath } from "./session-reader";
import { getRpcSession, startRpcSession, type AgentSessionWrapper } from "./rpc-manager";
import { ensureWorkgroupAssignment } from "./workgroup-assignment";
import type { HandoffCoordinatorPorts } from "./workgroup-handoff-coordinator";
import type { HandoffPayload, HandoffRecord } from "./workgroup-handoff-store";

type Candidate = { token: string; requestId: string | null; text: string; imageCount: number };
type Snapshot = { followUp: Candidate[] };
type QueueEntry = { token: string; kind: string; text: string; images: Array<{ data: string; mimeType: string }> };

/** Bind every action to the SDK session that invoked the extension. */
export function createPiHandoffPorts(agentDir: string, source: AgentSessionWrapper, dependencies: {
  getSession?: typeof getRpcSession;
  startSession?: typeof startRpcSession;
  findSessionPath?: typeof resolveSessionPath;
} = {}): HandoffCoordinatorPorts & { list(): Promise<Candidate[]> } {
  const getSession = dependencies.getSession ?? getRpcSession;
  const startSession = dependencies.startSession ?? startRpcSession;
  const findSessionPath = dependencies.findSessionPath ?? resolveSessionPath;
  const workers = new Map<string, AgentSessionWrapper>();
  // A persisted receipt alone is not proof that this coordinator dispatched
  // the task: the legacy receipt directory can be writable by other users.
  const dispatched = new Set<string>();
  const dispatchKey = (record: HandoffRecord) => JSON.stringify([record.targetSessionId, record.targetRequestId]);
  const assertSource = (sid: string) => {
    if (source.sessionId !== sid || getSession(sid) !== source || !source.isAlive()) throw new Error("主会话已断开，请重新检查待处理任务。");
    if (readSubagentSessionResources(source.inner.sessionManager.getEntries() as unknown as SessionEntry[])) throw new Error("内部子代理不能创建工作组。");
    const groups = Object.values(createStateStore({ agentDir }).ensureInitializedFromLegacy().state.workgroups ?? {});
    if (groups.some(group => group.workers.some(worker => worker.sessionId === sid))) throw new Error("被控会话不能创建新的独立工作组。");
  };
  const snapshot = async (): Promise<Snapshot> => await source.send({ type: "get_queue_handoff_candidates" }) as Snapshot;
  const verifyPayload = (sid: string, rid: string, payload: HandoffPayload) => {
    const authoritative = getPromptDeliveryHandoffPayload(sid, rid, { message: payload.text, images: payload.images });
    return authoritative.message === payload.text && authoritative.streamingBehavior === "followUp";
  };
  const workerFor = (record: HandoffRecord) => {
    const worker = workers.get(record.targetSessionId);
    if (!worker || getSession(record.targetSessionId) !== worker || !worker.isAlive()) throw new Error("被控会话状态不确定，需要核对。");
    return worker;
  };
  return {
    async list() {
      assertSource(source.sessionId);
      const state = await snapshot();
      return state.followUp.filter(item => item.requestId && getPromptReceipt(source.sessionId, item.requestId).status === "accepted");
    },
    async readCandidate(sid, rid, token) {
      assertSource(sid);
      const state = await snapshot();
      if (!state.followUp.some(item => item.token === token && item.requestId === rid)) throw new Error("队列已变化，请重新选择任务。");
      const queued = await source.send({ type: "get_queued_message", token }) as QueueEntry;
      if (queued.kind !== "followUp" || queued.token !== token || getPromptReceipt(sid, rid).status !== "accepted") throw new Error("队列任务尚未确认。");
      const payload = { text: queued.text, images: queued.images };
      if (!verifyPayload(sid, rid, payload)) throw new Error("队列内容与原始回执不一致。");
      return payload;
    },
    async prepareWorker(sid, target, title) {
      assertSource(sid);
      if (getSession(target) || await findSessionPath(target)) throw new Error("被控会话身份已被占用。");
      assertSource(sid);
      const created = await startSession(target, "", source.cwd, { newSessionId: target });
      if (created.realSessionId !== target || created.session.sessionId !== target) throw new Error("被控会话身份不一致。");
      const worker = created.session;
      worker.inner.sessionManager.appendCustomEntry("pi-web-workgroup-handoff", { version: 1, masterSessionId: sid, targetSessionId: target });
      await worker.send({ type: "set_session_name", name: title });
      worker.persistPromptRecoverySession();
      await ensureWorkgroupAssignment({ agentDir, masterSessionId: sid, workerSessionId: target });
      assertSource(sid);
      workers.set(target, worker);
    },
    async parkCandidate(sid, rid, token) {
      assertSource(sid);
      await source.send({ type: "recall_queued_for_handoff", token, expectedRequestId: rid });
    },
    async verifyParked(record, payload) {
      assertSource(record.sourceSessionId);
      const state = await snapshot();
      return getPromptReceipt(record.sourceSessionId, record.sourceRequestId).status === "handoff"
        && !state.followUp.some(item => item.requestId === record.sourceRequestId)
        && verifyPayload(record.sourceSessionId, record.sourceRequestId, payload);
    },
    async deliver(record, payload) {
      assertSource(record.sourceSessionId);
      const worker = workerFor(record);
      if (worker.isRunning()) throw new Error("被控会话已在执行其他任务。");
      const command = { type: "prompt", requestId: record.targetRequestId, message: payload.text,
        images: payload.images.map(image => ({ type: "image", data: image.data, mimeType: image.mimeType })) };
      let invoked = false;
      await runPromptDelivery(record.targetSessionId, record.targetRequestId, command, () => {
        invoked = true;
        return worker.send(command);
      });
      // The coordinator enters "delivering" before this call and never
      // retries an uncertain delivery. A pre-existing receipt therefore
      // cannot be used as evidence for this fresh dispatch.
      if (!invoked) throw new Error("目标任务接收状态无法确认，需要核对。");
      dispatched.add(dispatchKey(record));
    },
    async verifyDelivered(record) {
      workerFor(record);
      if (!dispatched.has(dispatchKey(record))) return null;
      const status = getPromptReceipt(record.targetSessionId, record.targetRequestId).status;
      return status === "accepted" || status === "committed" ? status : null;
    },
  };
}
