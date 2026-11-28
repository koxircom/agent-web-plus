export type NativeTaskTiming = { taskId: string; startedAt: number; approximate?: boolean };

export type NativeTaskClock = {
  sessionId: string;
  active: NativeTaskTiming | null;
  lastSettled: NativeTaskTiming | null;
  retiredTaskIds: readonly string[];
};

/** Accept a server-owned task clock without allowing an older run to replace it. */
export function acceptTaskTiming(
  previous: NativeTaskClock | null,
  sessionId: string,
  value: unknown,
  options: { confirmedRunning?: boolean } = {},
): NativeTaskClock | null {
  if (!sessionId || !value || typeof value !== "object") return previous;
  const { taskId, startedAt } = value as Partial<NativeTaskTiming>;
  if (typeof taskId !== "string" || !taskId.trim() || typeof startedAt !== "number"
      || !Number.isFinite(startedAt) || startedAt <= 0) return previous;
  const timing = { taskId, startedAt };
  if (!previous || previous.sessionId !== sessionId) {
    return { sessionId, active: timing, lastSettled: null, retiredTaskIds: [] };
  }
  const latest = previous.active?.approximate ? previous.lastSettled : previous.active ?? previous.lastSettled;
  if (previous.active?.taskId === taskId && !previous.active.approximate) return previous;
  if (latest && startedAt < latest.startedAt) return previous;
  const canRecover = options.confirmedRunning && !previous.active && previous.lastSettled?.taskId === taskId;
  if (previous.retiredTaskIds.includes(taskId) && !canRecover) return previous;
  const superseded = previous.active && !previous.active.approximate ? previous.active.taskId : null;
  const retiredTaskIds = superseded && superseded !== taskId
    ? [...previous.retiredTaskIds.filter(id => id !== superseded), superseded].slice(-64)
    : previous.retiredTaskIds;
  return { ...previous, active: timing, retiredTaskIds };
}

/** When no server clock is available, label the time since this page observed activity. */
export function observeTaskStart(previous: NativeTaskClock | null, sessionId: string, now: number, taskId?: string): NativeTaskClock | null {
  if (!sessionId || !Number.isFinite(now) || now <= 0) return previous;
  const current = previous?.sessionId === sessionId ? previous : null;
  const identity = typeof taskId === "string" && taskId.trim() ? taskId : undefined;
  if (identity && current?.retiredTaskIds.includes(identity)) return previous;
  if (current?.active && (!identity || current.active.taskId === identity)) return previous;
  const priorId = current?.active && !current.active.approximate ? current.active.taskId : null;
  const retiredTaskIds = priorId
    ? [...(current?.retiredTaskIds ?? []).filter(id => id !== priorId), priorId].slice(-64)
    : current?.retiredTaskIds ?? [];
  return { sessionId, lastSettled: current?.lastSettled ?? null, retiredTaskIds,
    active: { taskId: identity ?? `observed:${now}`, startedAt: now, approximate: true } };
}

/** A named terminal event can only settle the task it actually identifies. */
export function settleTaskTiming(
  previous: NativeTaskClock | null,
  sessionId: string,
  taskId?: string,
): NativeTaskClock | null {
  if (!previous || previous.sessionId !== sessionId || !previous.active
      || (taskId !== undefined && previous.active.taskId !== taskId)) return previous;
  const retiredTaskIds = previous.active.approximate ? previous.retiredTaskIds
    : [...previous.retiredTaskIds.filter(id => id !== previous.active!.taskId), previous.active.taskId].slice(-64);
  return { ...previous, retiredTaskIds, lastSettled: previous.active.approximate ? previous.lastSettled : previous.active, active: null };
}

type ClockPlan = { kind: string; key: string; idx?: number; keyPrefix?: string };

/** A collapsed process is not a visible timer host. */
export function selectLiveClockTarget(plans: readonly ClockPlan[], messageCount: number, lastUserIdx: number): string | null {
  for (let i = plans.length - 1; i >= 0; i -= 1) {
    const plan = plans[i];
    if (plan.kind === "message" && plan.idx === messageCount && plan.idx > lastUserIdx
        && plan.keyPrefix?.startsWith("public-")) return plan.key;
  }
  for (let i = plans.length - 1; i >= 0; i -= 1) {
    const plan = plans[i];
    if (plan.kind === "message" && plan.idx === lastUserIdx && lastUserIdx >= 0) return plan.key;
  }
  return null;
}
