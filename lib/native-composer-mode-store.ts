import { getCurrentProjectStatusKey } from "./project-status-store";
import { showNativeToast } from "./native-toast";

/** The current browser view's authoritative composer state, shared with legacy adapters. */
export type ComposerMode = "normal" | "plan" | "goal";
export type ComposerModeState = { version: 1; mode: ComposerMode; revision?: number; [key: string]: unknown };
export type ComposerModeRead = Readonly<{ sessionId: string; generation: number; view: number; sequence: number; blocked: boolean }>;
export type ComposerModeWrite = Readonly<{ sessionId: string; generation: number }>;
export type PendingNewComposerMode = { mode: "plan" | "goal"; project?: string | null; sessionId?: string };
export type ComposerGoalSnapshot = {
  sessionId: string; mode: "goal"; goal: string; paused: boolean; pausePending: boolean;
  goalElapsedMs: number | null; goalActiveSinceMs: number | null;
  statusKey: "paused" | "pending" | "active" | "idle" | "blocked" | "usageLimited" | "budgetLimited" | "complete";
  action: "pause" | "resume" | null;
};
export type ComposerModeSnapshot = {
  sessionId: string | null;
  mode: ComposerMode;
  goal: ComposerGoalSnapshot | null;
};

export function parseComposerModeStatus(statuses: readonly { key: string; text: string }[] | null | undefined): unknown {
  const text = statuses?.find((item) => item.key === "composer-modes")?.text;
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function parseExtensionStatusFromResponse(data: unknown, key: string): Record<string, unknown> | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  const nestedData = obj.data && typeof obj.data === "object" ? (obj.data as Record<string, unknown>) : null;
  const statuses = obj.extensionStatuses ?? nestedData?.extensionStatuses;
  if (!statuses) return null;
  let text: unknown = null;
  if (Array.isArray(statuses)) {
    const item = statuses.find((s): s is Record<string, unknown> => Boolean(s && typeof s === "object" && (s.key === key || s.id === key)));
    text = item ? (item.text ?? item.value ?? null) : null;
  } else if (typeof statuses === "object") {
    text = (statuses as Record<string, unknown>)[key] ?? null;
  }
  if (!text) return null;
  if (typeof text === "object") return text as Record<string, unknown>;
  if (typeof text !== "string") return null;
  try { return JSON.parse(text) as Record<string, unknown>; } catch { return null; }
}

function isComposerModeState(value: unknown): value is ComposerModeState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const state = value as Partial<ComposerModeState>;
  return state.version === 1 && (state.mode === "normal" || state.mode === "plan" || state.mode === "goal")
    && (state.revision === undefined || (Number.isSafeInteger(state.revision) && state.revision >= 0));
}

export class ComposerModeStore {
  readonly states = new Map<string, ComposerModeState>();
  private readonly generations = new Map<string, number>();
  private readonly readSequences = new Map<string, number>();
  private readonly committedReadSequences = new Map<string, number>();
  private readonly viewGenerations = new Map<string, number>();
  private readonly pendingWrites = new Map<string, number>();
  private readonly settledCallbacks = new Map<string, () => void>();
  private readonly writes = new WeakSet<ComposerModeWrite>();
  private pendingNewMode: PendingNewComposerMode | null = null;
  constructor(private readonly onChange: (sessionId: string) => void = () => {}) {}

  get(sessionId: string): ComposerModeState | undefined { return this.states.get(sessionId); }

  getPendingNewMode(): PendingNewComposerMode | null {
    return this.pendingNewMode ? { ...this.pendingNewMode } : null;
  }

  setPendingNewMode(next: PendingNewComposerMode | null): void {
    this.pendingNewMode = next ? { ...next } : null;
    this.onChange("");
  }

  getGoal(sessionId: string | null): ComposerGoalSnapshot | null {
    const state = sessionId ? this.states.get(sessionId) : undefined;
    const nativeGoal = state?.goalKnown === true && Boolean(state.goalIdentity);
    const goal = state && (state.mode === "goal" || nativeGoal) && typeof state.goal === "string" ? state.goal.trim() : "";
    if (!sessionId || !state || !goal) return null;
    const paused = Boolean(state.paused), pausePending = Boolean(state.pausePending);
    const statuses = ["active", "paused", "idle", "blocked", "usageLimited", "budgetLimited", "complete"] as const;
    const nativeStatus = nativeGoal && statuses.includes(state.goalStatus as typeof statuses[number])
      ? state.goalStatus as typeof statuses[number] : null;
    const statusKey = nativeStatus || (pausePending ? "pending" : paused ? "paused" : "active");
    const action = nativeStatus
      ? nativeStatus === "paused" ? "resume" : ["active", "blocked", "usageLimited", "budgetLimited"].includes(nativeStatus) ? "pause" : null
      : paused || pausePending ? "resume" : "pause";
    return { sessionId, mode: "goal", goal, paused, pausePending,
      goalElapsedMs: typeof state.goalElapsedMs === "number" ? state.goalElapsedMs : null,
      goalActiveSinceMs: typeof state.goalActiveSinceMs === "number" ? state.goalActiveSinceMs : null,
      statusKey, action };
  }

  /** A later successful read supersedes earlier reads; a failed read does not. */
  beginRead(sessionId: string): ComposerModeRead {
    const sequence = (this.readSequences.get(sessionId) ?? 0) + 1;
    this.readSequences.set(sessionId, sequence);
    return { sessionId, generation: this.generations.get(sessionId) ?? 0,
      view: this.viewGenerations.get(sessionId) ?? 0, sequence,
      blocked: (this.pendingWrites.get(sessionId) ?? 0) > 0 };
  }

  /** A removed view must not submit a read after navigating back to its session. */
  invalidateReads(sessionId: string): void {
    this.viewGenerations.set(sessionId, (this.viewGenerations.get(sessionId) ?? 0) + 1);
  }

  commitRead(read: ComposerModeRead, state: unknown): boolean {
    if (!read.sessionId || read.blocked || (this.pendingWrites.get(read.sessionId) ?? 0) > 0
      || (this.generations.get(read.sessionId) ?? 0) !== read.generation
      || (this.viewGenerations.get(read.sessionId) ?? 0) !== read.view
      || read.sequence < (this.committedReadSequences.get(read.sessionId) ?? 0)
      || !this.isAcceptable(read.sessionId, state)) return false;
    this.committedReadSequences.set(read.sessionId, read.sequence);
    return this.commit(read.sessionId, state, false);
  }

  beginWrite(sessionId: string): ComposerModeWrite {
    const generation = (this.generations.get(sessionId) ?? 0) + 1;
    this.generations.set(sessionId, generation);
    this.pendingWrites.set(sessionId, (this.pendingWrites.get(sessionId) ?? 0) + 1);
    const write = { sessionId, generation };
    this.writes.add(write);
    return write;
  }

  /** Returns false when a newer response already superseded this write's start. */
  finishWrite(write: ComposerModeWrite, state: unknown): boolean {
    if (!this.releaseWrite(write)) return false;
    if (!write.sessionId || this.generations.get(write.sessionId) !== write.generation) return false;
    return this.commit(write.sessionId, state);
  }

  cancelWrite(write: ComposerModeWrite): void { this.releaseWrite(write); }

  whenWritesSettled(sessionId: string, callback: () => void): void {
    if ((this.pendingWrites.get(sessionId) ?? 0) > 0) {
      this.settledCallbacks.set(sessionId, callback);
    } else queueMicrotask(callback);
  }

  private releaseWrite(write: ComposerModeWrite): boolean {
    if (!this.writes.has(write)) return false;
    this.writes.delete(write);
    const pending = (this.pendingWrites.get(write.sessionId) ?? 1) - 1;
    if (pending > 0) this.pendingWrites.set(write.sessionId, pending);
    else {
      this.pendingWrites.delete(write.sessionId);
      const callback = this.settledCallbacks.get(write.sessionId);
      if (callback) {
        this.settledCallbacks.delete(write.sessionId);
        queueMicrotask(callback);
      }
    }
    return true;
  }

  /** Live events and verified mutations fence responses started beforehand. */
  commitEvent(sessionId: string, state: unknown): boolean {
    if (!sessionId || !this.isAcceptable(sessionId, state)) return false;
    return this.commit(sessionId, state);
  }

  private isAcceptable(sessionId: string, value: unknown): value is ComposerModeState {
    if (!isComposerModeState(value)) return false;
    const previousRevision = this.states.get(sessionId)?.revision;
    return previousRevision === undefined || (value.revision !== undefined && value.revision >= previousRevision);
  }

  private commit(sessionId: string, value: unknown, invalidateReads = true): boolean {
    if (!this.isAcceptable(sessionId, value)) return false;
    if (invalidateReads) this.generations.set(sessionId, (this.generations.get(sessionId) ?? 0) + 1);
    this.states.set(sessionId, { ...value });
    this.onChange(sessionId);
    return true;
  }
}

export type NativeComposerModeWindow = Window & { __PI_NATIVE_COMPOSER_MODE_STORE__?: ComposerModeStore };

/** Initialize before the legacy runtime so both clients use the same state owner. */
export function initializeNativeComposerModeStore(win: NativeComposerModeWindow): ComposerModeStore {
  if (!win.__PI_NATIVE_COMPOSER_MODE_STORE__) {
    win.__PI_NATIVE_COMPOSER_MODE_STORE__ = new ComposerModeStore((sessionId) => {
      win.dispatchEvent(new CustomEvent("pi-enh-composer-mode-change", { detail: { sessionId } }));
    });
  }
  return win.__PI_NATIVE_COMPOSER_MODE_STORE__;
}

export function getNativeComposerModeStore(
  targetWindow?: NativeComposerModeWindow,
): ComposerModeStore | null {
  const win = targetWindow ?? (typeof window !== "undefined" ? (window as NativeComposerModeWindow) : undefined);
  return win ? initializeNativeComposerModeStore(win) : null;
}

export function resolveEffectiveComposerSessionId(options?: {
  sessionId?: string | null;
  draftKey?: string | null;
  targetWindow?: NativeComposerModeWindow;
}): string | null {
  if (options?.sessionId && !options.sessionId.startsWith("new:")) {
    return options.sessionId;
  }
  if (options?.draftKey) {
    return options.draftKey.startsWith("new:") ? null : options.draftKey;
  }
  if (options && ("sessionId" in options || "draftKey" in options)) {
    return null;
  }
  const win = options?.targetWindow ?? (typeof window !== "undefined" ? (window as NativeComposerModeWindow) : undefined);
  try {
    const search = win?.location?.search;
    if (typeof search === "string" && search.length > 0) {
      const sid = new URLSearchParams(search).get("session");
      if (sid) return sid;
    }
  } catch {
    // Ignore URL parsing errors.
  }
  return null;
}

export function readNativeComposerModeSnapshot(options?: {
  sessionId?: string | null;
  draftKey?: string | null;
  targetWindow?: NativeComposerModeWindow;
}): ComposerModeSnapshot {
  const win = options?.targetWindow ?? (typeof window !== "undefined" ? (window as NativeComposerModeWindow) : undefined);
  if (!win) return { sessionId: null, mode: "normal", goal: null };
  try {
    const store = initializeNativeComposerModeStore(win);
    const sessionId = resolveEffectiveComposerSessionId({
      sessionId: options?.sessionId,
      draftKey: options?.draftKey,
      targetWindow: win,
    });
    if (!sessionId) {
      const pending = store.getPendingNewMode()?.mode;
      const mode: ComposerMode = pending === "plan" || pending === "goal" ? pending : "normal";
      return { sessionId: null, mode, goal: null };
    }
    const candidateMode = store.get(sessionId)?.mode;
    const mode: ComposerMode = candidateMode === "plan" || candidateMode === "goal" ? candidateMode : "normal";
    const goal = store.getGoal(sessionId);
    return { sessionId, mode, goal };
  } catch {
    return { sessionId: null, mode: "normal", goal: null };
  }
}

const modeSwitchingSessions = new Set<string>();
const goalActionRunningSessions = new Set<string>();

function buildModeStatePayload(parsed: Record<string, unknown>, prev?: ComposerModeState): ComposerModeState {
  const updated: ComposerModeState = {
    ...(prev ?? {}),
    ...parsed,
    version: 1,
    mode: parsed.mode as ComposerMode,
    goal: parsed.goal,
    goalKnown: parsed.goalKnown,
    goalIdentity: parsed.goalIdentity,
    goalStatus: parsed.goalStatus,
    pausePending: Boolean(parsed.pausePending),
    paused: Boolean(parsed.paused),
  };
  if (typeof parsed.goalElapsedMs === "number") updated.goalElapsedMs = parsed.goalElapsedMs;
  if (typeof parsed.goalActiveSinceMs === "number") updated.goalActiveSinceMs = parsed.goalActiveSinceMs;
  else delete updated.goalActiveSinceMs;
  return updated;
}

export async function queryNativeComposerModeState(
  sessionId: string,
  options?: { targetWindow?: NativeComposerModeWindow; fetchFn?: typeof fetch },
): Promise<void> {
  if (!sessionId) return;
  const win = options?.targetWindow ?? (typeof window !== "undefined" ? (window as NativeComposerModeWindow) : undefined);
  const store = win ? initializeNativeComposerModeStore(win) : null;
  const modeRead = store?.beginRead(sessionId);
  const fetchImpl = options?.fetchFn ?? win?.fetch?.bind(win) ?? fetch;
  try {
    const res = await fetchImpl(`/api/agent/${encodeURIComponent(sessionId)}`, {
      method: "GET",
      cache: "no-store",
      ...(store ? { headers: { "X-Pi-Native-State": "1" } } : {}),
    });
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    if (data && data.running === false && !data.state) return;
    const stateObj = data?.state || (data && typeof data === "object" && "extensionStatuses" in data ? data : null);
    const parsed = parseExtensionStatusFromResponse(stateObj || data, "composer-modes");
    if (parsed?.mode === "normal" || parsed?.mode === "plan" || parsed?.mode === "goal") {
      const updated = buildModeStatePayload(parsed);
      if (store && modeRead) {
        store.commitRead(modeRead, updated);
      }
    }
  } catch {
    // Ignore transient polling failures.
  }
}

export async function requestSwitchComposerMode(
  targetMode: ComposerMode,
  targetSessionId?: string | null,
  options?: {
    draftKey?: string | null;
    project?: string | null;
    targetWindow?: NativeComposerModeWindow;
    fetchFn?: typeof fetch;
    focusTextarea?: () => void;
    showToast?: (message: string, durationMs?: number) => void;
  },
): Promise<boolean> {
  if (!["normal", "plan", "goal"].includes(targetMode)) return false;
  options?.focusTextarea?.();
  const win = options?.targetWindow ?? (typeof window !== "undefined" ? (window as NativeComposerModeWindow) : undefined);
  const store = win ? initializeNativeComposerModeStore(win) : null;
  const sessionId = targetSessionId !== undefined
    ? (targetSessionId || null)
    : resolveEffectiveComposerSessionId({ draftKey: options?.draftKey, targetWindow: win });

  if (!sessionId) {
    store?.setPendingNewMode(
      targetMode === "normal" ? null : { mode: targetMode, project: options?.project !== undefined ? options.project : getCurrentProjectStatusKey() },
    );
    return true;
  }

  if (modeSwitchingSessions.has(sessionId)) return false;
  modeSwitchingSessions.add(sessionId);
  const modeWrite = store?.beginWrite(sessionId);
  let refreshMode = Boolean(modeWrite);
  const fetchImpl = options?.fetchFn ?? win?.fetch?.bind(win) ?? fetch;
  const toast = options?.showToast ?? showNativeToast;

  try {
    const res = await fetchImpl(`/api/agent/${encodeURIComponent(sessionId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "set_composer_mode", mode: targetMode }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || data?.success !== true) {
      toast(data?.error || "模式切换失败，请检查网络后重试", 3000);
      return false;
    }
    const parsed = parseExtensionStatusFromResponse(data, "composer-modes");
    const realMode = parsed?.mode;
    if (parsed?.version !== 1 || data?.success === false || realMode !== targetMode) {
      toast(`模式切换未生效（当前仍为 ${realMode}），可能状态忙碌或参数受限`, 3000);
      return false;
    }
    const updated = buildModeStatePayload(parsed, store?.get(sessionId));
    if (store && modeWrite) {
      refreshMode = !store.finishWrite(modeWrite, updated);
    }
    return true;
  } catch {
    toast("切换模式发生异常，请检查网络", 3000);
    return false;
  } finally {
    if (store && modeWrite) store.cancelWrite(modeWrite);
    modeSwitchingSessions.delete(sessionId);
    if (refreshMode && store) {
      store.whenWritesSettled(sessionId, () => {
        void queryNativeComposerModeState(sessionId, { targetWindow: win, fetchFn: fetchImpl });
      });
    }
  }
}

export async function requestExitDisabledComposerMode(
  sessionId: string | null | undefined,
  options?: {
    targetWindow?: NativeComposerModeWindow;
    fetchFn?: typeof fetch;
    showToast?: (message: string, durationMs?: number) => void;
  },
): Promise<boolean> {
  if (!sessionId) return false;
  const confirmed = await requestSwitchComposerMode("normal", sessionId, options);
  if (confirmed) {
    (options?.showToast ?? showNativeToast)("已成功退出模式并恢复常规权限", 2500);
  }
  return confirmed;
}

export async function executeComposerGoalAction(
  action: "pause" | "resume" | "delete" | "clear" | "remove",
  targetSessionId?: string | null,
  options?: {
    draftKey?: string | null;
    targetWindow?: NativeComposerModeWindow;
    fetchFn?: typeof fetch;
    showToast?: (message: string, durationMs?: number) => void;
  },
): Promise<boolean> {
  const win = options?.targetWindow ?? (typeof window !== "undefined" ? (window as NativeComposerModeWindow) : undefined);
  const store = win ? initializeNativeComposerModeStore(win) : null;
  const sid = targetSessionId !== undefined
    ? (targetSessionId || null)
    : resolveEffectiveComposerSessionId({ draftKey: options?.draftKey, targetWindow: win });
  if (!sid || goalActionRunningSessions.has(sid)) return false;

  const fetchImpl = options?.fetchFn ?? win?.fetch?.bind(win) ?? fetch;
  const toast = options?.showToast ?? showNativeToast;
  const nativeState = store?.get(sid);

  if (typeof nativeState?.goalKnown === "boolean") {
    const id = nativeState.goalIdentity as { objective?: unknown; createdAt?: unknown } | undefined;
    const norm = action === "remove" || action === "clear" ? "delete" : action;
    if (
      nativeState.goalKnown !== true ||
      !id ||
      !["pause", "resume", "delete"].includes(norm) ||
      !id.objective ||
      id.objective !== String(nativeState.goal || "").trim() ||
      id.createdAt == null ||
      !nativeState.goalStatus
    ) {
      toast("目标状态尚未确认，请刷新后重试", 3000);
      return false;
    }
    goalActionRunningSessions.add(sid);
    const write = store?.beginWrite(sid);
    let refresh = Boolean(write);
    try {
      const res = await fetchImpl(`/api/agent/${encodeURIComponent(sid)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "goal_control", action: norm, goalIdentity: id }),
      });
      const data = await res.json().catch(() => null);
      const parsed = parseExtensionStatusFromResponse(data, "composer-modes");
      if (!res.ok || data?.success !== true || parsed?.version !== 1) {
        toast(data?.error || "目标操作结果未知，请刷新状态后确认", 3000);
        return false;
      }
      const updated = buildModeStatePayload(parsed, nativeState);
      if (store && write) {
        refresh = !store.finishWrite(write, updated);
      }
      if (norm === "delete") toast("已删除当前目标", 2000);
      return true;
    } catch {
      toast("目标操作结果未知，请刷新状态后确认", 3000);
      return false;
    } finally {
      if (store && write) store.cancelWrite(write);
      goalActionRunningSessions.delete(sid);
      if (refresh && store) {
        store.whenWritesSettled(sid, () => {
          void queryNativeComposerModeState(sid, { targetWindow: win, fetchFn: fetchImpl });
        });
      }
    }
  }

  if (action === "delete" || action === "clear" || action === "remove") {
    goalActionRunningSessions.add(sid);
    try {
      const ok = await requestSwitchComposerMode("normal", sid, options);
      if (ok) toast("已删除当前目标", 2000);
      return ok;
    } finally {
      goalActionRunningSessions.delete(sid);
    }
  }

  let write: ComposerModeWrite | undefined;
  let refresh = false;
  goalActionRunningSessions.add(sid);
  try {
    const post = (body: Record<string, unknown>) =>
      fetchImpl(`/api/agent/${encodeURIComponent(sid)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const cmdRes = await post({ type: "get_commands" });
    const cmdData = cmdRes.ok ? await cmdRes.json().catch(() => null) : null;
    const cmds = cmdData?.data?.commands || cmdData?.commands || [];
    if (
      !cmdRes.ok ||
      cmdData?.success === false ||
      !Array.isArray(cmds) ||
      !cmds.some((c: { name?: string }) => c?.name === "composer-goal" || c?.name === "/composer-goal")
    ) {
      toast("目标控制命令不可用或获取失败，已拒绝发送", 3000);
      return false;
    }
    write = store?.beginWrite(sid);
    refresh = Boolean(write);
    const pRes = await post({ type: "prompt", message: `/composer-goal ${action}` });
    const pData = pRes.ok ? await pRes.json().catch(() => null) : null;
    if (!pRes.ok || pData?.success === false) {
      toast("目标控制请求失败，请稍后重试", 2500);
      return false;
    }
    const sRes = await post({ type: "get_state" });
    const sData = sRes.ok ? await sRes.json().catch(() => null) : null;
    const parsed = parseExtensionStatusFromResponse(sData, "composer-modes");
    if (!sRes.ok || !parsed || parsed.version !== 1 || parsed.mode !== "goal" || sData?.success === false) {
      toast("回读状态异常或目标模式已改变，操作未确认", 3000);
      return false;
    }
    const newPending = Boolean(parsed.pausePending);
    const newPaused = Boolean(parsed.paused);
    if ((action === "pause" && !newPending && !newPaused) || (action === "resume" && (newPending || newPaused))) {
      toast("目标状态变更未生效，请重试", 3000);
      return false;
    }
    const updated = buildModeStatePayload(parsed, nativeState);
    if (store && write) {
      refresh = !store.finishWrite(write, updated);
    }
    return true;
  } catch {
    toast("操作发生异常，请检查网络", 3000);
    return false;
  } finally {
    if (store && write) store.cancelWrite(write);
    goalActionRunningSessions.delete(sid);
    if (refresh && store) {
      store.whenWritesSettled(sid, () => {
        void queryNativeComposerModeState(sid, { targetWindow: win, fetchFn: fetchImpl });
      });
    }
  }
}
