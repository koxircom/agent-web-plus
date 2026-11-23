import {
  type WorkgroupReportStore,
  type ReportRecord,
  type ReportOutcome,
  type DeliveryEvidence,
  REPORT_DELIVERY_DISCLAIMER,
} from "./workgroup-report-store.ts";

export const WORKGROUP_REPORT_CUSTOM_TYPE = "workgroup:worker_settled";

export const REPORT_MESSAGE_DISCLAIMER =
  "仅代表被控工作轮已结束，主控需独立检查结果证据后决定后续处理；不代表业务完成或新授权。";

export class WorkgroupReportRuntimeError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    super(message || code);
    this.code = code;
    this.name = "WorkgroupReportRuntimeError";
  }
}

export interface GroupResolution {
  groupCode: string;
  masterSessionId: string;
  workerSessionId: string;
}

export type ResolveGroupFn = (
  workerId: string,
) => Promise<GroupResolution | null | undefined> | GroupResolution | null | undefined;

export interface SessionBranchEntry {
  type: string;
  customType?: string;
  id?: string;
  entryId?: string;
  details?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ReportMessagePayload {
  customType: string;
  content: string;
  display?: boolean;
  details: {
    reportId: string;
    groupCode: string;
    taskId: string;
    turnEntryId: string;
    outcome: ReportOutcome;
    sessionTitle: string;
    disclaimer: string;
    [key: string]: unknown;
  };
}

export interface ParentSessionRegistration {
  sessionId: string;
  isBusy: () => boolean;
  getActiveBranch: () => readonly SessionBranchEntry[];
  /** Caller must verify the same entry is on the active branch, read it from
   * the real session file and fsync it. A memory-only match is not proof. */
  confirmPersistedEntry: (entry: SessionBranchEntry, record: ReportRecord) => Promise<boolean> | boolean;
  sendMessage: (
    message: ReportMessagePayload,
    options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
  ) => Promise<unknown> | unknown;
  onSettled?: (callback: () => void) => () => void;
}

export interface RecordWorkerSettleParams {
  workerId: string;
  taskId: string;
  turnEntryId: string;
  outcome: ReportOutcome;
  title: string;
}

export interface WorkgroupReportWakeCandidate {
  sessionId: string;
  sessionName: string;
  moduleKey: string;
  messageId: string;
  ownerPid: number;
  groupCode: string;
  workerSessionId: string;
}

export interface WorkgroupReportRuntimeOptions {
  store: WorkgroupReportStore;
  resolveGroup: ResolveGroupFn;
}

async function bounded<T>(work: Promise<T>, timeoutMs = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new WorkgroupReportRuntimeError("TIMEOUT")), timeoutMs);
      timer.unref?.();
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

export function formatReportMessageContent(record: {
  workerSessionId: string;
  outcome: ReportOutcome;
  sessionTitle: string;
}): string {
  const outcomes: Record<ReportOutcome, string> = { settled: "本轮结束", failed: "本轮失败", aborted: "本轮中止", unknown: "状态待核" };
  const title = record.sessionTitle.replace(/[\[\]<>]/g, "");
  return `【被控会话回报｜${title}】${outcomes[record.outcome]}。[查看工作会话](/?session=${encodeURIComponent(record.workerSessionId)})。${REPORT_MESSAGE_DISCLAIMER}`;
}

export function findDeliveredBranchEntry(
  branch: readonly SessionBranchEntry[] | undefined | null,
  reportId: string,
): SessionBranchEntry | undefined {
  if (!Array.isArray(branch)) return undefined;
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (!entry || typeof entry !== "object") continue;
    if (
      entry.type === "custom_message" &&
      entry.customType === WORKGROUP_REPORT_CUSTOM_TYPE &&
      entry.details &&
      entry.details.reportId === reportId
    ) {
      const entryId = entry.id ?? entry.entryId;
      if (typeof entryId === "string" && entryId.length > 0) {
        return entry;
      }
    }
  }
  return undefined;
}

export function readWorkgroupReportWakeCandidates(options: {
  store: WorkgroupReportStore;
  pid?: number;
}): WorkgroupReportWakeCandidate[] {
  const pid = options.pid ?? process.pid;
  const reports = options.store.listReports();
  const paused = new Map<string, boolean>();
  const candidates: WorkgroupReportWakeCandidate[] = [];

  for (const record of reports) {
    if (record.status !== "pending") continue;
    if (!paused.has(record.masterSessionId)) paused.set(record.masterSessionId, options.store.isMasterPaused(record.masterSessionId));
    if (!paused.get(record.masterSessionId)) {
      candidates.push({
        sessionId: record.masterSessionId,
        // sessionTitle belongs to the worker, not its master.
        sessionName: "主控会话",
        moduleKey: `workgroup_report:${record.reportId}`,
        messageId: record.reportId,
        ownerPid: pid,
        groupCode: record.groupCode,
        workerSessionId: record.workerSessionId,
      });
    }
  }

  return candidates;
}

export class WorkgroupReportRuntime {
  private readonly store: WorkgroupReportStore;
  private readonly resolveGroup: ResolveGroupFn;
  private readonly parents = new Map<string, ParentSessionRegistration>();
  private readonly activeDrains = new Map<string, Promise<void>>();
  private readonly pendingDrainMap = new Map<string, boolean>();
  // An uncertain failed fence write still blocks this running process.
  private readonly pausedInMemory = new Set<string>();

  constructor(options: WorkgroupReportRuntimeOptions) {
    if (!options || !options.store || typeof options.resolveGroup !== "function") {
      throw new WorkgroupReportRuntimeError("INVALID_OPTIONS", "Missing store or resolveGroup in options");
    }
    this.store = options.store;
    this.resolveGroup = options.resolveGroup;
  }

  hasParentSession(masterSessionId: string): boolean { return this.parents.has(masterSessionId); }
  isPausedInProcess(masterSessionId: string): boolean { return this.pausedInMemory.has(masterSessionId); }

  pauseMaster(masterSessionId: string): void {
    this.pausedInMemory.add(masterSessionId);
    this.store.setMasterPaused(masterSessionId, true);
  }

  resumeMaster(masterSessionId: string): void {
    this.store.setMasterPaused(masterSessionId, false);
    this.pausedInMemory.delete(masterSessionId);
  }

  private isPaused(masterSessionId: string): boolean {
    if (this.pausedInMemory.has(masterSessionId)) return true;
    try { return this.store.isMasterPaused(masterSessionId); }
    catch { return true; }
  }

  private async resolveGroupSafe(workerId: string): Promise<GroupResolution | null> {
    try {
      const res = await bounded(Promise.resolve().then(() => this.resolveGroup(workerId)));
      if (!res || typeof res !== "object") return null;
      if (
        typeof res.groupCode !== "string" ||
        typeof res.masterSessionId !== "string" ||
        typeof res.workerSessionId !== "string"
      ) {
        return null;
      }
      return res;
    } catch {
      // 读失败必须 fail-closed
      return null;
    }
  }

  async recordWorkerSettle(params: RecordWorkerSettleParams): Promise<ReportRecord> {
    if (!params || typeof params !== "object") {
      throw new WorkgroupReportRuntimeError("INVALID_ARGUMENT", "Invalid settle params");
    }
    const { workerId, taskId, turnEntryId, outcome, title } = params;
    if (!workerId || !taskId || !turnEntryId || !outcome || !title) {
      throw new WorkgroupReportRuntimeError("INVALID_ARGUMENT", "Missing required settle params");
    }

    let group: GroupResolution | null | undefined;
    try {
      group = await bounded(Promise.resolve().then(() => this.resolveGroup(workerId)));
    } catch {
      throw new WorkgroupReportRuntimeError("FAIL_CLOSED", "resolveGroup read failed, fail-closed");
    }

    if (!group || !group.groupCode || !group.masterSessionId || !group.workerSessionId) {
      throw new WorkgroupReportRuntimeError("GROUP_NOT_RESOLVED", "Group could not be resolved from authoritative journal");
    }
    if (group.workerSessionId !== workerId) {
      throw new WorkgroupReportRuntimeError("WORKER_MISMATCH", "Authoritative workerSessionId does not match workerId");
    }

    const record = this.store.createReport({
      groupCode: group.groupCode,
      masterSessionId: group.masterSessionId,
      workerSessionId: group.workerSessionId,
      taskId,
      turnEntryId,
      outcome,
      sessionTitle: title,
    });

    // 触发排队 drain
    void this.drain(group.masterSessionId).catch(() => {});

    return record;
  }

  registerParentSession(parent: ParentSessionRegistration): () => void {
    if (
      !parent ||
      typeof parent.sessionId !== "string" ||
      typeof parent.isBusy !== "function" ||
      typeof parent.getActiveBranch !== "function" ||
      typeof parent.confirmPersistedEntry !== "function" ||
      typeof parent.sendMessage !== "function"
    ) {
      throw new WorkgroupReportRuntimeError("INVALID_REGISTRATION", "Invalid parent session registration");
    }

    const sessionId = parent.sessionId;
    this.parents.set(sessionId, parent);

    let unregisterSettled: (() => void) | undefined;
    if (typeof parent.onSettled === "function") {
      unregisterSettled = parent.onSettled(() => {
        void this.drain(sessionId).catch(() => {});
      });
    }

    if (!parent.isBusy()) {
      void this.drain(sessionId).catch(() => {});
    }

    return () => {
      if (this.parents.get(sessionId) === parent) {
        this.parents.delete(sessionId);
      }
      unregisterSettled?.();
    };
  }

  private async confirmedBranchEntry(parent: ParentSessionRegistration, record: ReportRecord): Promise<string | null> {
    try {
      const entry = findDeliveredBranchEntry(parent.getActiveBranch(), record.reportId);
      const entryId = entry?.id ?? entry?.entryId;
      if (!entry || typeof entryId !== "string" || !entryId) return null;
      if (!await bounded(Promise.resolve().then(() => parent.confirmPersistedEntry(entry, record)))) return null;
      if (this.parents.get(record.masterSessionId) !== parent) return null;
      const current = findDeliveredBranchEntry(parent.getActiveBranch(), record.reportId);
      return (current?.id ?? current?.entryId) === entryId ? entryId : null;
    } catch { return null; }
  }

  async checkSendingConfirmations(masterSessionId?: string): Promise<ReportRecord[]> {
    const targets = masterSessionId ? [masterSessionId] : Array.from(this.parents.keys());
    const deliveredRecords: ReportRecord[] = [];

    for (const mid of targets) {
      const parent = this.parents.get(mid);
      if (!parent) continue;

      let sendingReports: ReportRecord[] = [];
      try {
        sendingReports = this.store.listForMaster(mid, { status: "sending" });
      } catch {
        continue;
      }

      if (sendingReports.length === 0) continue;

      for (const record of sendingReports) {
        const entryId = await this.confirmedBranchEntry(parent, record);
        if (!entryId) continue;
        try {
          const delivered = this.store.transitionState(record.reportId, {
            expectedStatus: "sending", expectedRevision: record.revision, newStatus: "delivered",
            evidence: { sessionId: mid, reportId: record.reportId, parentEntryId: entryId },
          });
          deliveredRecords.push(delivered);
        } catch { /* A CAS conflict or storage failure cannot prove delivery. */ }
      }
    }

    return deliveredRecords;
  }

  async drain(masterSessionId?: string): Promise<void> {
    const targetSessionIds = masterSessionId
      ? [masterSessionId]
      : Array.from(this.parents.keys());

    for (const sid of targetSessionIds) {
      await this.drainMasterGuarded(sid);
    }
  }

  private async drainMasterGuarded(masterSessionId: string): Promise<void> {
    const active = this.activeDrains.get(masterSessionId);
    if (active) {
      this.pendingDrainMap.set(masterSessionId, true);
      await active;
      // Another waiter may already have started the follow-up flight. Join it
      // rather than returning while the report is still being dispatched.
      const newer = this.activeDrains.get(masterSessionId);
      if (newer && newer !== active) return newer;
      // A request may arrive after the active loop's last pending check but
      // before its finally removes the promise. Carry that late request into
      // one new flight instead of dropping an online parent's notification.
      const parent = this.parents.get(masterSessionId);
      if (this.pendingDrainMap.get(masterSessionId) && parent && !parent.isBusy()) {
        if (this.activeDrains.get(masterSessionId) === active) this.activeDrains.delete(masterSessionId);
        return this.drainMasterGuarded(masterSessionId);
      }
      return;
    }
    const promise = (async () => {
      do {
        this.pendingDrainMap.delete(masterSessionId);
        await this.drainSingleMaster(masterSessionId);
        // A busy parent is woken only by its registered onSettled callback;
        // never spin on a pending flag while waiting for user work to finish.
        if (this.parents.get(masterSessionId)?.isBusy()) break;
      } while (this.pendingDrainMap.get(masterSessionId));
    })();
    this.activeDrains.set(masterSessionId, promise);
    try { await promise; }
    finally {
      if (this.activeDrains.get(masterSessionId) === promise) this.activeDrains.delete(masterSessionId);
    }
  }

  private async drainSingleMaster(masterSessionId: string): Promise<void> {
    const parent = this.parents.get(masterSessionId);
    if (!parent) {
      // 父会话离线，保留 pending，不唤醒或创建会话
      return;
    }

    if (parent.isBusy() || this.isPaused(masterSessionId)) {
      // Busy sessions wait for settlement; an explicit Stop waits for resume.
      return;
    }

    // 1. 先收割确认已在分支中持久化的 sending 记录
    await this.checkSendingConfirmations(masterSessionId);

    // 再次检查 busy 状态（以防异步中途状态改变）
    if (parent.isBusy()) return;

    // 2. 获取当前 masterSessionId 的 pending 记录
    let pendingList: ReportRecord[];
    try {
      pendingList = this.store.listForMaster(masterSessionId, { status: "pending" });
    } catch {
      return;
    }

    for (const record of pendingList) {
      // 如果在发送循环中父会话突然变忙，停止后续发送并排队
      if (this.parents.get(masterSessionId) !== parent || parent.isBusy() || this.isPaused(masterSessionId)) break;

      // 权威主从关联再次核对
      const group = await this.resolveGroupSafe(record.workerSessionId);
      if (this.parents.get(masterSessionId) !== parent || parent.isBusy() || this.isPaused(masterSessionId)) break;
      if (
        !group ||
        group.groupCode !== record.groupCode ||
        group.masterSessionId !== record.masterSessionId ||
        group.workerSessionId !== record.workerSessionId
      ) {
        // 权威关系已失效或变更，必须阻断发送！
        continue;
      }

      // A matching in-memory branch is not enough: confirm the actual file and
      // fsync via the owner before treating a prior delivery as durable.
      const existingDelivered = findDeliveredBranchEntry(parent.getActiveBranch(), record.reportId);
      if (existingDelivered) {
        const entryId = await this.confirmedBranchEntry(parent, record);
        if (!entryId) continue;
        try {
          const sending = this.store.transitionState(record.reportId, {
            expectedStatus: "pending", expectedRevision: record.revision, newStatus: "sending",
          });
          this.store.transitionState(record.reportId, {
            expectedStatus: "sending", expectedRevision: sending.revision, newStatus: "delivered",
            evidence: { sessionId: masterSessionId, reportId: record.reportId, parentEntryId: entryId },
          });
        } catch { /* Leave the persisted state for reconciliation. */ }
        continue;
      }

      // CAS pending -> sending
      try {
        this.store.transitionState(record.reportId, {
          expectedStatus: "pending",
          expectedRevision: record.revision,
          newStatus: "sending",
        });
      } catch {
        // CAS 冲突，可能已被其他实例处理
        continue;
      }

      // 准备脱敏消息正文与 payload
      const content = formatReportMessageContent(record);
      const payload: ReportMessagePayload = {
        customType: WORKGROUP_REPORT_CUSTOM_TYPE,
        content,
        display: true,
        details: {
          reportId: record.reportId,
          groupCode: record.groupCode,
          taskId: record.taskId,
          turnEntryId: record.turnEntryId,
          outcome: record.outcome,
          sessionTitle: record.sessionTitle,
          disclaimer: REPORT_MESSAGE_DISCLAIMER,
        },
      };

      // 一次调用父 sendMessage
      try {
        if (this.parents.get(masterSessionId) !== parent || parent.isBusy() || this.isPaused(masterSessionId)) continue;
        await bounded(Promise.resolve().then(() => {
          // Check and enqueue synchronously in the same event-loop turn so a
          // local Stop cannot intervene between the final check and send.
          if (this.parents.get(masterSessionId) !== parent || parent.isBusy() || this.isPaused(masterSessionId)) throw new WorkgroupReportRuntimeError("MASTER_PAUSED");
          return parent.sendMessage(payload, { triggerTurn: true, deliverAs: "followUp" });
        }));
      } catch {
        // 异常、超时、parent 下线处于 sending 的一律不再自动发送，后续可检查分支确认，否则保留待核
        continue;
      }

      // A successful return only means send was attempted. Confirm the actual
      // parent branch and file separately; otherwise leave sending for review.
      await this.checkSendingConfirmations(masterSessionId);
    }
  }

  getPendingWakeCandidates(pid?: number): WorkgroupReportWakeCandidate[] {
    return readWorkgroupReportWakeCandidates({ store: this.store, pid }).filter(candidate => !this.pausedInMemory.has(candidate.sessionId));
  }

  getWakeConsumers(): Map<string, { drain: () => void }> {
    return new Map(Array.from(this.parents.keys(), sessionId => [sessionId, {
      drain: () => { void this.drain(sessionId).catch(() => {}); },
    }]));
  }
}

export function createWorkgroupReportRuntime(options: WorkgroupReportRuntimeOptions): WorkgroupReportRuntime {
  return new WorkgroupReportRuntime(options);
}
