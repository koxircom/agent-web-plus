import { createHash } from "node:crypto";
import {
  createStateStore,
  type EnhancementDurableState,
  type WorkgroupRecord,
} from "./enhancement-state-store.cjs";

export interface EnsureWorkgroupAssignmentInput {
  agentDir: string;
  masterSessionId: string;
  workerSessionId: string;
}

export interface WorkgroupAssignmentResult {
  groupCode: string;
  workerIndex: number;
}

type AssignmentError = Error & { code: string; cause?: unknown };

type AssignmentPlan =
  | { kind: "registered"; result: WorkgroupAssignmentResult }
  | { kind: "needs-master" }
  | { kind: "needs-worker"; groupCode: string };

const DANGEROUS_IDS = new Set(["__proto__", "constructor", "prototype"]);

function assignmentError(code: string, message: string, cause?: unknown): AssignmentError {
  const error = new Error(`${code}: ${message}`) as AssignmentError;
  error.name = "WorkgroupAssignmentError";
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}

function assertSessionId(value: unknown, field: string): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 256 ||
    value !== value.trim() ||
    DANGEROUS_IDS.has(value)
  ) {
    throw assignmentError("INVALID_SESSION_ID", `${field} 无效。`);
  }
}

function opId(type: "workgroup_master_assign" | "workgroup_worker_assign", masterSessionId: string, workerSessionId: string): string {
  const identity = JSON.stringify([type, masterSessionId, workerSessionId]);
  const digest = createHash("sha256").update(identity, "utf8").digest("hex");
  return `workgroup-${type === "workgroup_master_assign" ? "master" : "worker"}-${digest}`;
}

function rolesForSession(
  state: EnhancementDurableState,
  sessionId: string,
): Array<{ role: "master" | "worker"; group: WorkgroupRecord; workerIndex?: number }> {
  const workgroups = state.workgroups ?? {};
  if (!workgroups || typeof workgroups !== "object" || Array.isArray(workgroups)) {
    throw assignmentError("WORKGROUP_STATE_INVALID", "已保存的工作组状态无效。");
  }

  const roles: Array<{ role: "master" | "worker"; group: WorkgroupRecord; workerIndex?: number }> = [];
  for (const group of Object.values(workgroups)) {
    if (!group || typeof group !== "object" || !Array.isArray(group.workers)) {
      throw assignmentError("WORKGROUP_STATE_INVALID", "已保存的工作组状态无效。");
    }
    if (group.masterSessionId === sessionId) roles.push({ role: "master", group });
    for (const worker of group.workers) {
      if (!worker || typeof worker !== "object") {
        throw assignmentError("WORKGROUP_STATE_INVALID", "已保存的工作组状态无效。");
      }
      if (worker.sessionId === sessionId) {
        roles.push({ role: "worker", group, workerIndex: worker.workerIndex });
      }
    }
  }
  return roles;
}

function inspectAssignment(
  state: EnhancementDurableState,
  masterSessionId: string,
  workerSessionId: string,
): AssignmentPlan {
  const masterRoles = rolesForSession(state, masterSessionId);
  if (masterRoles.some((role) => role.role === "worker")) {
    throw assignmentError("MASTER_IS_WORKER", "主控会话已登记为其他工作组的被控。");
  }
  const masterGroups = masterRoles.filter((role) => role.role === "master");
  if (masterGroups.length > 1) {
    throw assignmentError("MASTER_AMBIGUOUS", "主控会话对应多个工作组，无法安全登记。");
  }
  const masterGroup = masterGroups[0]?.group;

  const workerRoles = rolesForSession(state, workerSessionId);
  if (workerRoles.length > 0) {
    if (
      workerRoles.length === 1 &&
      workerRoles[0].role === "worker" &&
      masterGroup !== undefined &&
      workerRoles[0].group === masterGroup
    ) {
      const workerIndex = workerRoles[0].workerIndex;
      if (typeof workerIndex !== "number" || !Number.isSafeInteger(workerIndex) || workerIndex < 1) {
        throw assignmentError("WORKGROUP_STATE_INVALID", "已保存的被控序号无效。");
      }
      return {
        kind: "registered",
        result: { groupCode: masterGroup.groupCode, workerIndex: workerIndex! },
      };
    }
    throw assignmentError("WORKER_ALREADY_ASSIGNED", "被控会话已属于其他工作组或担任主控。");
  }

  if (!masterGroup) return { kind: "needs-master" };
  if (typeof masterGroup.groupCode !== "string" || !masterGroup.groupCode) {
    throw assignmentError("WORKGROUP_STATE_INVALID", "已保存的主控组编号无效。");
  }
  return { kind: "needs-worker", groupCode: masterGroup.groupCode };
}

function workerOperation(masterSessionId: string, workerSessionId: string) {
  return {
    opId: opId("workgroup_worker_assign", masterSessionId, workerSessionId),
    type: "workgroup_worker_assign" as const,
    masterSessionId,
    sessionId: workerSessionId,
  };
}

function resultAfterCommit(
  state: EnhancementDurableState,
  masterSessionId: string,
  workerSessionId: string,
): WorkgroupAssignmentResult {
  const plan = inspectAssignment(state, masterSessionId, workerSessionId);
  if (plan.kind !== "registered") {
    throw assignmentError("COMMIT_NOT_CONFIRMED", "提交返回状态中未确认工作组关系。");
  }
  return plan.result;
}

function readbackState(store: ReturnType<typeof createStateStore>): EnhancementDurableState {
  try {
    return store.read().state;
  } catch (error) {
    throw assignmentError("READBACK_UNAVAILABLE", "无法读取权威工作组状态。", error);
  }
}

function uncertainCommit(cause: unknown): AssignmentError {
  return assignmentError(
    "WORKGROUP_ASSIGNMENT_RESULT_UNKNOWN",
    "权威状态回读未能确认本次登记结果。",
    cause,
  );
}

/**
 * Registers an independent worker under a master using the existing durable
 * enhancement-state journal and workgroup operations. The state lock covers
 * both the role preflight and the atomic commit.
 */
export async function ensureWorkgroupAssignment(
  input: EnsureWorkgroupAssignmentInput,
): Promise<WorkgroupAssignmentResult> {
  if (!input || typeof input !== "object" || typeof input.agentDir !== "string" || !input.agentDir.trim()) {
    throw assignmentError("INVALID_AGENT_DIR", "必须显式提供 agent 目录。");
  }
  assertSessionId(input.masterSessionId, "masterSessionId");
  assertSessionId(input.workerSessionId, "workerSessionId");
  if (input.masterSessionId === input.workerSessionId) {
    throw assignmentError("MASTER_IS_WORKER", "同一会话不能同时担任主控和被控。");
  }

  const { agentDir, masterSessionId, workerSessionId } = input;
  const store = createStateStore({ agentDir });
  const masterOperation = {
    opId: opId("workgroup_master_assign", masterSessionId, workerSessionId),
    type: "workgroup_master_assign" as const,
    sessionId: masterSessionId,
  };
  const assignedWorkerOperation = workerOperation(masterSessionId, workerSessionId);
  let initialCommitAttempted = false;

  try {
    return await store.withLock(() => {
      const initialized = store.ensureInitializedFromLegacyLocked();
      const plan = inspectAssignment(initialized.state, masterSessionId, workerSessionId);
      if (plan.kind === "registered") return plan.result;

      const operations = plan.kind === "needs-master"
        ? [masterOperation, assignedWorkerOperation]
        : [assignedWorkerOperation];
      initialCommitAttempted = true;
      const committed = store.commitLocked(operations);
      return resultAfterCommit(committed.state, masterSessionId, workerSessionId);
    });
  } catch (error) {
    if (!initialCommitAttempted) throw error;

    let readback: EnhancementDurableState;
    try {
      readback = readbackState(store);
    } catch (readbackError) {
      throw uncertainCommit(readbackError);
    }
    const observed = inspectAssignment(readback, masterSessionId, workerSessionId);
    if (observed.kind === "registered") return observed.result;
    if (observed.kind !== "needs-worker") throw uncertainCommit(error);

    let retryCommitAttempted = false;
    try {
      return await store.withLock(() => {
        const latest = store.ensureInitializedFromLegacyLocked();
        const current = inspectAssignment(latest.state, masterSessionId, workerSessionId);
        if (current.kind === "registered") return current.result;
        if (current.kind !== "needs-worker" || current.groupCode !== observed.groupCode) {
          throw assignmentError(
            "WORKGROUP_CHANGED_DURING_RETRY",
            "受控重试前，匹配的主控组已发生变化。",
          );
        }
        retryCommitAttempted = true;
        const committed = store.commitLocked([assignedWorkerOperation]);
        return resultAfterCommit(committed.state, masterSessionId, workerSessionId);
      });
    } catch (retryError) {
      let latestState: EnhancementDurableState;
      try {
        latestState = readbackState(store);
      } catch (readbackError) {
        throw uncertainCommit(readbackError);
      }
      const latest = inspectAssignment(latestState, masterSessionId, workerSessionId);
      if (latest.kind === "registered") return latest.result;
      if (!retryCommitAttempted) throw retryError;
      throw uncertainCommit(retryError);
    }
  }
}
