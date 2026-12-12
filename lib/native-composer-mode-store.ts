/** The current browser view's authoritative composer state, shared with legacy adapters. */
export type ComposerModeState = { version: 1; mode: "normal" | "plan" | "goal"; revision?: number; [key: string]: unknown };
export type ComposerModeRead = Readonly<{ sessionId: string; generation: number; view: number; sequence: number; blocked: boolean }>;
export type ComposerModeWrite = Readonly<{ sessionId: string; generation: number }>;
export type ComposerGoalSnapshot = {
  sessionId: string; mode: "goal"; goal: string; paused: boolean; pausePending: boolean;
  goalElapsedMs: number | null; goalActiveSinceMs: number | null;
  statusKey: "paused" | "pending" | "active" | "idle" | "blocked" | "usageLimited" | "budgetLimited" | "complete";
  action: "pause" | "resume" | null;
};

export function parseComposerModeStatus(statuses: readonly { key: string; text: string }[] | null | undefined): unknown {
  const text = statuses?.find((item) => item.key === "composer-modes")?.text;
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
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
  constructor(private readonly onChange: (sessionId: string) => void = () => {}) {}

  get(sessionId: string): ComposerModeState | undefined { return this.states.get(sessionId); }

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
