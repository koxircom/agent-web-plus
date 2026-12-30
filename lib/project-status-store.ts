/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Native project status store: cross-project session status model, desktop attention notifier,
 * approval sound synthesizer, and React subscription store.
 */
import { isEnhancementPluginEnabled } from "./enhancement-preferences-store";
import { VISIBLE_STATUS_FRESHNESS_MS } from "./status-freshness";
import {
  createCoreUiRuntime,
  createNotificationRuntimeController,
} from "./native-storage";
import {
  readSessionReadWatermarks,
  SESSION_READ_WATERMARKS_STORAGE_KEY,
} from "./native-sidebar-watermarks";

export type ProjectStatusEngine = "pi" | "codex" | "acp";

const isProjectStatusEngine = (value: unknown): value is ProjectStatusEngine =>
  value === "pi" || value === "codex" || value === "acp";

const sessionEngineOf = (id: string): ProjectStatusEngine =>
  id.startsWith("codex:") ? "codex" : id.startsWith("acp:") ? "acp" : "pi";

export interface EnhancementProjectActivity {
  running: number;
  attention: number;
  interrupted: number;
  status: "running" | "attention" | "interrupted" | "unknown" | null;
  label: string;
}

export interface ProjectStatusEntry {
  status: string;
  execution?: string;
  syncState?: string;
  unread?: boolean;
  unseenError?: boolean;
  id?: string;
  runId?: string;
}

export function normalizeProjectStatusKey(value: any): string {
  const raw = String(value || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const prefix = raw.startsWith("codex:") ? "codex:" : "";
  const body = prefix ? raw.slice(prefix.length) : raw;
  return prefix + (/^[a-z]:\//i.test(body) || body.startsWith("//") ? body.toLowerCase() : body);
}

const getAskUserToolCallId = (v: any): string | null => {
  if (!v || typeof v !== "object") return null;
  const r = v.toolCallId ?? v.tool_call_id ?? v.id;
  return r === undefined || r === null || r === "" ? null : String(r);
};

export function getPendingAskUserRequests(messages: unknown[]): Array<{ id: string; method: string }> {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const list = messages as any[];
  let targetAssistantIdx = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]?.role === "toolResult") continue;
    if (list[i]?.role === "assistant") targetAssistantIdx = i;
    break;
  }
  if (targetAssistantIdx === -1) return [];
  const assistantMsg = list[targetAssistantIdx];
  if (assistantMsg?.stopReason && ["end_turn", "stop", "aborted", "error", "cancelled"].includes(assistantMsg.stopReason)) {
    return [];
  }
  const askCalls: Array<{ id: string; method: string }> = [];
  for (const block of Array.isArray(assistantMsg.content) ? assistantMsg.content : []) {
    if (block?.type === "toolCall" && (block.name === "ask_user" || block.toolName === "ask_user")) {
      const id = getAskUserToolCallId(block);
      if (id) askCalls.push({ id, method: "select" });
    }
  }
  if (askCalls.length === 0) return [];
  const resolvedIds = new Set<string>();
  for (let i = targetAssistantIdx + 1; i < list.length; i++) {
    if (list[i]?.role === "toolResult") {
      const id = getAskUserToolCallId(list[i]);
      if (id) resolvedIds.add(id);
    }
  }
  return askCalls.filter((c) => !resolvedIds.has(c.id));
}

export function createProjectStatusModel() {
  let catalog = new Map<string, any>();
  let entries = new Map<string, any>();
  let epoch: string | null = null;
  let revision = -1;
  let sync: { state: string; at: number } = { state: "connecting", at: 0 };
  let unread = new Set<string>();
  let activeEngine = "pi";
  let acknowledged = new Set<string>();
  const streams = new Map<string, any>();
  const failureKey = (id: string, item: any) => (item?.runId ? JSON.stringify([id, item.runId]) : null);
  let completedRead = new Set<string>();
  const completionKey = (id: string, item: any) => JSON.stringify([id, item.runId]);

  const isCompletedRead = (id: string, item: any) => {
    if (!item?.runId) return true;
    if (completedRead.has(completionKey(id, item))) return true;
    if (completedRead.has(JSON.stringify([id, item.runId]))) return true;
    if (epoch && completedRead.has(JSON.stringify([epoch, id, item.runId]))) return true;
    for (const token of completedRead) {
      try {
        const parsed = JSON.parse(token);
        if (Array.isArray(parsed)) {
          if (parsed.length === 2 && parsed[0] === id && parsed[1] === item.runId) return true;
          if (parsed.length === 3 && parsed[1] === id && parsed[2] === item.runId) return true;
        }
      } catch {}
    }
    return false;
  };

  const titleOf = (session: any) =>
    String(session?.name || "").trim() ||
    String(session?.firstMessage || "").trim().split(/\r?\n/, 1)[0].slice(0, 50) ||
    String(session?.id || "").slice(0, 12) ||
    "未命名会话";

  const empty = (id: string) => ({
    id,
    status: sync.state === "live" ? "idle" : "unknown",
    execution: sync.state === "live" ? "idle" : "unknown",
    pendingRequests: [] as any[],
    runId: "",
    toolNames: [] as string[],
    observedAt: 0,
  });

  const buildEntry = (id: string) => {
    const sameEngine = sessionEngineOf(id) === activeEngine;
    const item = !sameEngine
      ? { ...empty(id), status: "unknown", execution: "unknown" }
      : sync.state === "live"
        ? (entries.get(id) || empty(id))
        : empty(id);
    const session = catalog.get(id) || {};
    return {
      ...item,
      syncState: sameEngine ? sync.state : "unavailable",
      projectKey: normalizeProjectStatusKey(session.projectKey || session.projectRoot || session.cwd || item.projectKey),
      title: titleOf({ ...session, id, title: item.title }),
      cwd: session.cwd || item.cwd || "",
      unread: item.status === "completed" && !!item.runId && !isCompletedRead(id, item),
      unseenError: item.status === "interrupted" && !acknowledged.has(failureKey(id, item) as string),
    };
  };

  const list = () => [...catalog.keys()].map(buildEntry);
  const entry = (id: string) => (entries.has(id) || catalog.has(id) ? buildEntry(id) : empty(id));
  const items = (projectKey: any, status: string | null = null, others = false) =>
    list().filter(
      (entryItem) =>
        (projectKey === null || (others ? entryItem.projectKey !== normalizeProjectStatusKey(projectKey) : entryItem.projectKey === normalizeProjectStatusKey(projectKey))) &&
        (!status || entryItem.status === status) &&
        entryItem.status !== "completed" &&
        !(entryItem.status === "interrupted" && !entryItem.unseenError),
    );

  const apply = (payload: any, now: number, engine = "pi") => {
    if (!isProjectStatusEngine(engine)) return { accepted: false, newRequests: [] as any[] };
    const old = streams.get(engine) || {
      entries: new Map(),
      epoch: null,
      revision: -1,
      retiredEpochs: new Set(),
      sync: { state: "connecting", at: 0 },
    };
    const interactions = payload?.interactionState;
    const stamp = payload?.statusSnapshot;
    const reject = (state: string) => {
      old.sync = { ...old.sync, state };
      streams.set(engine, old);
      if (engine === activeEngine) sync = old.sync;
      return { accepted: false, newRequests: [] as any[] };
    };
    if (interactions?.version !== 1 || stamp?.version !== 1) return reject("unsupported");
    if (
      !Array.isArray(interactions.sessions) ||
      !Array.isArray(stamp.executions) ||
      !Array.isArray(payload.runningSessionIds) ||
      payload.runningSessionIds.some((id: any) => typeof id !== "string") ||
      !stamp.epoch ||
      typeof stamp.epoch !== "string" ||
      !Number.isSafeInteger(stamp.revision) ||
      stamp.revision < 0
    ) {
      return reject("unavailable");
    }
    if (old.retiredEpochs.has(stamp.epoch) || (old.epoch === stamp.epoch && stamp.revision < old.revision)) {
      return { accepted: false, newRequests: [] as any[] };
    }
    const sameEngine = (id: string) => sessionEngineOf(id) === engine;
    const running = new Set<string>(payload.runningSessionIds);
    if (running.size !== payload.runningSessionIds.length || [...running].some((id) => !sameEngine(id))) {
      return reject("unavailable");
    }
    const next = new Map<string, any>();
    const seen = new Set<string>();
    const newRequests: any[] = [];
    for (const item of stamp.executions) {
      if (
        !item ||
        typeof item.sessionId !== "string" ||
        !item.sessionId ||
        !sameEngine(item.sessionId) ||
        next.has(item.sessionId) ||
        !["running", "idle", "ended", "failed", "stopped", "unknown"].includes(item.state) ||
        (item.toolNames !== undefined &&
          (!Array.isArray(item.toolNames) || item.toolNames.some((name: any) => typeof name !== "string")))
      ) {
        return reject("unavailable");
      }
      if ((item.state === "running") !== running.has(item.sessionId)) return reject("unavailable");
      const status = ({ ended: "completed", failed: "interrupted" } as Record<string, string>)[item.state] || item.state;
      const runId = item.state === "failed" && typeof item.runId !== "string" ? "" : String(item.runId || "");
      next.set(item.sessionId, { ...empty(item.sessionId), status, execution: item.state, runId, toolNames: item.toolNames || [] });
    }
    if ([...running].some((id) => !next.has(id))) return reject("unavailable");
    for (const item of interactions.sessions) {
      if (
        !item ||
        typeof item.sessionId !== "string" ||
        !item.sessionId ||
        !sameEngine(item.sessionId) ||
        seen.has(item.sessionId) ||
        !Array.isArray(item.pendingRequests)
      ) {
        return reject("unavailable");
      }
      seen.add(item.sessionId);
      const ids = new Set<string>();
      const previous = old.epoch === stamp.epoch ? old.entries.get(item.sessionId) : null;
      for (const request of item.pendingRequests) {
        if (
          !request ||
          typeof request.id !== "string" ||
          !request.id ||
          ids.has(request.id) ||
          !["select", "confirm", "input", "editor", "custom"].includes(request.method)
        ) {
          return reject("unavailable");
        }
        ids.add(request.id);
        if (!previous?.pendingRequests.some((oldReq: any) => oldReq.id === request.id)) {
          newRequests.push({ sessionId: item.sessionId, id: request.id, epoch: stamp.epoch });
        }
      }
      const nextEntry = next.get(item.sessionId) || { ...empty(item.sessionId), status: "idle", execution: "idle" };
      nextEntry.pendingRequests = item.pendingRequests.map((request: any) => ({ id: request.id, method: request.method }));
      if (ids.size) {
        nextEntry.status = "attention";
        nextEntry.observedAt = previous?.observedAt || now;
      }
      next.set(item.sessionId, nextEntry);
    }
    if (old.epoch && old.epoch !== stamp.epoch) old.retiredEpochs.add(old.epoch);
    old.entries = next;
    old.epoch = stamp.epoch;
    old.revision = stamp.revision;
    old.sync = { state: "live", at: now };
    streams.set(engine, old);
    activeEngine = engine;
    entries = old.entries;
    epoch = old.epoch;
    revision = old.revision;
    sync = old.sync;
    return { accepted: true, newRequests };
  };

  const markAttention = (id: string, pendingRequests: any[] = []) => {
    if (!id) return;
    const current = entries.get(id) || empty(id);
    entries.set(id, {
      ...current,
      status: "attention",
      pendingRequests: pendingRequests.length ? pendingRequests.map((request) => ({ ...request })) : current.pendingRequests,
      observedAt: current.observedAt || Date.now(),
    });
  };

  const clearAttention = (id: string, nextStatus: string | null = null) => {
    if (!id) return;
    const current = entries.get(id);
    if (current) {
      entries.set(id, {
        ...current,
        status: nextStatus || (current.execution === "running" ? "running" : "idle"),
        pendingRequests: [],
      });
    }
  };

  return {
    apply,
    list,
    items,
    titleOf,
    markAttention,
    clearAttention,
    setCatalog: (sessions: any[]) => {
      catalog = new Map(sessions.filter((s) => s?.id).map((s) => [s.id, s]));
    },
    entry,
    setUnread: (ids: string[]) => {
      unread = new Set(ids);
      void unread;
    },
    setCompletedRead: (keys: string[]) => {
      const next = new Set<string>();
      for (const k of keys || []) {
        if (typeof k === "string") {
          next.add(k);
          try {
            const parsed = JSON.parse(k);
            if (Array.isArray(parsed) && parsed.length === 3 && typeof parsed[1] === "string" && typeof parsed[2] === "string") {
              next.add(JSON.stringify([parsed[1], parsed[2]]));
            }
          } catch {}
        }
      }
      completedRead = next;
    },
    readCompleted: (id: string) => {
      const item = entries.get(id);
      if (!item || item.status !== "completed" || !item.runId) return null;
      const simpleToken = JSON.stringify([id, item.runId]);
      const epochToken = epoch ? JSON.stringify([epoch, id, item.runId]) : simpleToken;
      if (completedRead.has(simpleToken) && completedRead.has(epochToken)) return null;
      completedRead.add(simpleToken);
      completedRead.add(epochToken);
      return simpleToken;
    },
    unreadCompleted: (id: string) => {
      if (!id) return;
      for (const token of Array.from(completedRead)) {
        try {
          const parsed = JSON.parse(token);
          if (Array.isArray(parsed) && ((parsed.length === 2 && parsed[0] === id) || (parsed.length === 3 && parsed[1] === id))) {
            completedRead.delete(token);
          }
        } catch {}
      }
    },
    setAcknowledged: (tokens: string[]) => {
      acknowledged = new Set((tokens || []).filter((token) => typeof token === "string"));
    },
    acknowledge: (id: string) => {
      const item = entry(id);
      if (sync.state !== "live" || item.status !== "interrupted") return null;
      const token = failureKey(id, item);
      if (!token || acknowledged.has(token)) return null;
      acknowledged.add(token);
      return token;
    },
    unavailable: (state: string) => {
      sync = { ...sync, state };
      const current = streams.get(activeEngine);
      if (current) current.sync = sync;
    },
    health: () => ({ ...sync }),
    summary(projectKey: any) {
      const counts: Record<string, any> = { attention: 0, interrupted: 0, running: 0, completed: 0, status: null };
      for (const entryItem of items(projectKey)) {
        if (Object.hasOwn(counts, entryItem.status)) counts[entryItem.status]++;
      }
      counts.status = ["attention", "interrupted", "running"].find((status) => counts[status]) || null;
      return counts;
    },
  };
}

export function createDesktopAttentionNotifier(env: any) {
  const opened = new Map<string, () => void>();
  const delivering = new Set<string>();
  let disposed = false;
  const keyOf = (r: any) => `${r.epoch}:${r.sessionId}:${r.id}`;
  const close = (k: string) => {
    try { opened.get(k)?.(); } catch {}
    opened.delete(k);
  };
  return {
    async notify(requests: any[]) {
      if (disposed || !env.canNotify()) return;
      return env.withLock(async () => {
        for (const request of requests) {
          if (disposed || !env.canNotify() || !env.isPending(request)) continue;
          const key = keyOf(request);
          if (env.readSeen().includes(key) || delivering.has(key)) continue;
          delivering.add(key);
          try {
            const retract = await env.deliver({
              sessionId: request.sessionId,
              tag: `pi-attention-v2:${key}`,
              url: `/?session=${encodeURIComponent(request.sessionId)}`,
            });
            if (typeof retract !== "function") continue;
            if (disposed || !env.canNotify() || !env.isPending(request)) {
              retract();
              continue;
            }
            opened.set(key, retract);
            env.writeSeen([...new Set([...env.readSeen(), key])].slice(-500));
          } catch {}
          finally {
            delivering.delete(key);
          }
        }
      });
    },
    reconcile(requests: any[]) {
      const pending = new Set(requests.map(keyOf));
      for (const key of opened.keys()) {
        if (!pending.has(key)) close(key);
      }
    },
    dispose() {
      disposed = true;
      for (const key of opened.keys()) close(key);
    },
  };
}

export async function withAttentionDeliveryLock(name: string, work: () => Promise<any>) {
  if (typeof navigator !== "undefined" && (navigator as any).locks) {
    return (navigator as any).locks.request(name, work);
  }
  const key = `pi-enh-delivery-lease:${name}`;
  const owner = `${Date.now()}:${Math.random()}`;
  try {
    const current = JSON.parse(localStorage.getItem(key) || "null");
    if (current?.until > Date.now()) return;
    localStorage.setItem(key, JSON.stringify({ owner, until: Date.now() + 30000 }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    if (JSON.parse(localStorage.getItem(key) || "null")?.owner !== owner) return;
    return await work();
  } catch {}
  finally {
    try {
      if (JSON.parse(localStorage.getItem(key) || "null")?.owner === owner) localStorage.removeItem(key);
    } catch {}
  }
}

export function createApprovalSound(env: any) {
  let context: any = null;
  let disposed = false;
  let pendingResume: Promise<any> | null = null;
  const ready = () => !disposed && env.enabled() && context?.state === "running";
  const prepare = async (gesture = false) => {
    if (disposed || !env.enabled() || !env.AudioContext) return false;
    try {
      if (!context || context.state === "closed") {
        context = new env.AudioContext();
        pendingResume = null;
      }
      if (context.state !== "running") {
        if (!pendingResume || gesture) {
          const attempt = Promise.resolve(context.resume()).catch(() => {});
          pendingResume = attempt;
          void attempt.then(() => {
            if (pendingResume === attempt) pendingResume = null;
          });
        }
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, env.resumeTimeoutMs ?? 400);
          void pendingResume!.then(() => {
            clearTimeout(t);
            resolve();
          });
        });
      }
      return ready();
    } catch {
      return false;
    }
  };
  return {
    ready,
    ensureReady: () => prepare(),
    unlock: () => prepare(true),
    play() {
      if (!ready()) return false;
      try {
        [880, 660, 880].forEach((freq, i) => {
          const osc = context.createOscillator();
          const gain = context.createGain();
          const time = context.currentTime + i * 0.19;
          osc.type = "triangle";
          osc.frequency.value = freq;
          osc.connect(gain);
          gain.connect(context.destination);
          gain.gain.setValueAtTime(0, time);
          gain.gain.linearRampToValueAtTime(0.08, time + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.16);
          osc.start(time);
          osc.stop(time + 0.17);
        });
        return true;
      } catch {
        return false;
      }
    },
    dispose() {
      disposed = true;
      pendingResume = null;
      try { context?.close?.(); } catch {}
      context = null;
    },
  };
}

export function createErrorTokenStore(opts: {
  storage?: any;
  model: any;
  isDisposed?: () => boolean;
  isEnabled?: () => boolean;
  onSync?: () => void;
  storageKey?: string;
}) {
  const ERROR_READ_KEY = opts.storageKey || "pi-enh-error-read-v1";
  const inMemoryErrorTokens = new Set<string>();
  const store = opts.storage ?? (typeof localStorage !== "undefined" ? localStorage : null);

  function readErrorTokens(): string[] {
    try {
      const value = JSON.parse(store?.getItem?.(ERROR_READ_KEY) || "[]");
      return [...new Set([...inMemoryErrorTokens, ...(Array.isArray(value) ? value.filter((item: any) => typeof item === "string") : [])])];
    } catch {
      return [...inMemoryErrorTokens];
    }
  }

  function acknowledgeSessionError(id: string) {
    if (opts.isDisposed?.() || (opts.isEnabled && !opts.isEnabled())) return;
    const token = opts.model.acknowledge(id);
    if (!token) return;
    inMemoryErrorTokens.add(token);
    try {
      store?.setItem?.(ERROR_READ_KEY, JSON.stringify([...new Set([...readErrorTokens(), token])].slice(-1000)));
    } catch {}
    opts.onSync?.();
  }

  return { readErrorTokens, acknowledgeSessionError };
}

export function createProjectStatusController(deps: any) {
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
  const doc = deps.document ?? (typeof document !== "undefined" ? document : ({} as any));
  const storage = deps.localStorage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  const ChannelCtor = "BroadcastChannel" in deps ? deps.BroadcastChannel : (typeof BroadcastChannel === "function" ? BroadcastChannel : null);

  const projectStatusModel = createProjectStatusModel();
  const PROJECT_STATUS_STORAGE_KEY_V1 = "pi-enh-project-status-v1";
  const ERROR_READ_KEY = "pi-enh-error-read-v1";
  const COMPLETED_READ_KEY = "pi-enh-completed-read-v1";
  const projectStatusResolvedAskUserRequests = new Map<string, Set<string>>();

  const projectStatusState = (() => {
    try {
      const p = JSON.parse(storage?.getItem?.(PROJECT_STATUS_STORAGE_KEY_V1) || "null");
      if (p?.sessions && typeof p.sessions === "object") return p;
    } catch {}
    return { sessions: {} as Record<string, any> };
  })();

  let projectStatusCatalog = new Map<string, any>();
  let projectInteractionGeneration = 0;
  let projectStatusDisposed = false;
  let approvalSound: any = null;
  let approvalSoundNotifier: any = null;
  let desktopAttentionNotifier: any = null;
  let isApprovalSoundUnlocked = false;
  let projectStatusLeader = false;
  let projectStatusChannel: any = null;
  let projectStatusLastPayload: any = null;
  let projectStatusRenderSignature: string | null = null;
  let projectStatusHiddenNotified = false;
  let isProjectStatusMonitoringActive = false;
  let projectStatusNativeListener: ((e: any) => void) | null = null;
  let lastPersistedProjectStatusJson: string | null = null;
  let lastPreloadTriggerSignature: string | null = null;
  let lastProjectStatusRefreshAt = 0;

  const isProjectStatusHealthy = () => !projectStatusDisposed && projectStatusModel?.health?.().state === "live";
  const readNoticeSeen = (key: string) => {
    try {
      const v = JSON.parse(storage?.getItem?.(key) || "[]");
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  };
  const writeNoticeSeen = (key: string, value: any[]) => {
    try {
      storage?.setItem?.(key, JSON.stringify(value));
    } catch {}
  };
  const approvalSoundEnabled = () =>
    !projectStatusDisposed &&
    deps.isPluginEnabled("project-status-indicator") &&
    deps.isPluginEnabled("session-attention-sound") &&
    deps.isNotificationEnabled("attention-sound") &&
    storage?.getItem?.("pi-sound-enabled") !== "false";

  const getApprovalSound = () =>
    (approvalSound ||= createApprovalSound({
      AudioContext: win.AudioContext || win.webkitAudioContext,
      enabled: approvalSoundEnabled,
    }));
  const disposeApprovalSound = () => {
    approvalSoundNotifier?.dispose();
    approvalSoundNotifier = null;
    approvalSound?.dispose();
    approvalSound = null;
  };
  const disposeDesktopAttention = () => {
    desktopAttentionNotifier?.dispose();
    desktopAttentionNotifier = null;
  };
  const getSessionProjectStatusKey = (s: any) => normalizeProjectStatusKey(s?.projectKey || s?.projectRoot || s?.cwd);
  const getSessionStatusTitle = (s: any) => projectStatusModel.titleOf(s);
  const getSessionIdFromCurrentUrl = () => {
    try {
      return new URLSearchParams(win.location?.search || "").get("session");
    } catch {
      return null;
    }
  };

  function persistProjectStatusState() {
    const prev = projectStatusState.sessions || {};
    const next = Object.fromEntries(
      projectStatusModel.list().map((e: any) =>
        e.status === "unknown" && prev[e.id]
          ? [e.id, prev[e.id]]
          : [e.id, { ...e, status: e.status === "completed" && !e.unread ? "idle" : e.status }],
      ),
    );
    for (const [id, p] of Object.entries<any>(prev)) {
      if (!next[id]) next[id] = p;
      else {
        next[id].title ||= p.title;
        next[id].cwd ||= p.cwd;
        next[id].projectKey ||= p.projectKey;
      }
    }
    projectStatusState.sessions = next;
    try {
      const serialized = JSON.stringify(projectStatusState);
      if (serialized !== lastPersistedProjectStatusJson) {
        lastPersistedProjectStatusJson = serialized;
        storage?.setItem?.(PROJECT_STATUS_STORAGE_KEY_V1, serialized);
      }
    } catch {}
  }

  function getDesktopPendingRequests() {
    const list: any[] = [];
    const seen = new Set<string>();
    const ep = projectStatusLastPayload?.statusSnapshot?.epoch || "local";
    const pushReq = (sessionId: string, req: any) => {
      if (!sessionId || !req?.id) return;
      const k = `${sessionId}:${req.id}`;
      if (!seen.has(k)) {
        seen.add(k);
        list.push({ id: req.id, method: req.method || "select", sessionId, epoch: ep });
      }
    };
    for (const s of projectStatusLastPayload?.interactionState?.sessions || []) {
      if (s?.sessionId && Array.isArray(s.pendingRequests) && projectStatusModel.entry(s.sessionId)?.status === "attention") {
        for (const req of s.pendingRequests) pushReq(s.sessionId, req);
      }
    }
    for (const e of projectStatusModel.list()) {
      const eff = e?.id ? getEffectiveProjectStatusEntry(e.id) : null;
      if (eff?.status === "attention") {
        for (const req of eff.pendingRequests?.length ? eff.pendingRequests : [{ id: "local-ask", method: "select" }]) {
          pushReq(e.id, req);
        }
      }
    }
    return list;
  }

  const isAttentionRequestPending = (req: any) =>
    getDesktopPendingRequests().some((i) => i.sessionId === req.sessionId && i.id === req.id && (!req.epoch || !i.epoch || i.epoch === req.epoch));

  function syncApprovalSound() {
    if (!approvalSoundNotifier) {
      approvalSoundNotifier = createDesktopAttentionNotifier({
        canNotify: () => isProjectStatusHealthy() && approvalSoundEnabled(),
        isPending: isAttentionRequestPending,
        readSeen: () => readNoticeSeen("pi-enh-approval-sounded-v1"),
        writeSeen: (v: any[]) => writeNoticeSeen("pi-enh-approval-sounded-v1", v),
        withLock: (work: () => Promise<any>) => withAttentionDeliveryLock("pi-web-approval-sound-v1", work),
        deliver: async (payload: any) => {
          const sound = getApprovalSound();
          if (!(await sound.ensureReady()) || !isProjectStatusHealthy()) return;
          if (
            getDesktopPendingRequests().some((item) => `pi-attention-v2:${item.epoch}:${item.sessionId}:${item.id}` === payload.tag) &&
            sound.play()
          ) {
            return () => {};
          }
        },
      });
    }
    const requests = getDesktopPendingRequests();
    approvalSoundNotifier.reconcile(requests);
    void approvalSoundNotifier.notify(requests);
  }

  async function unlockApprovalSound(preview = false) {
    if (isApprovalSoundUnlocked && !preview) return;
    if (!approvalSoundEnabled()) {
      if (preview) deps.showToast("请开启审批提示音，并检查 Agent Web Plus 声音总开关");
      return;
    }
    const sound = getApprovalSound();
    if (sound.ready() && !preview) {
      isApprovalSoundUnlocked = true;
      return;
    }
    const unlocked = await sound.unlock();
    if (unlocked) isApprovalSoundUnlocked = true;
    if (preview) {
      if (unlocked) sound.play();
      else deps.showToast("浏览器尚未允许播放声音，请点击页面后重试");
    }
    syncApprovalSound();
  }

  const canSendDesktopAttention = () =>
    isProjectStatusHealthy() &&
    deps.isPluginEnabled("project-status-indicator") &&
    deps.isPluginEnabled("session-attention-desktop") &&
    deps.isNotificationEnabled("attention-desktop") &&
    Boolean(win.isSecureContext) &&
    typeof Notification !== "undefined" &&
    Notification.permission === "granted";

  function syncDesktopAttention() {
    const requests = getDesktopPendingRequests();
    if (!desktopAttentionNotifier) {
      desktopAttentionNotifier = createDesktopAttentionNotifier({
        canNotify: canSendDesktopAttention,
        isPending: (r: any) => getDesktopPendingRequests().some((i) => i.epoch === r.epoch && i.sessionId === r.sessionId && i.id === r.id),
        readSeen: () => readNoticeSeen("pi-enh-desktop-notified-v2"),
        writeSeen: (v: any[]) => writeNoticeSeen("pi-enh-desktop-notified-v2", v),
        withLock: (work: () => Promise<any>) => withAttentionDeliveryLock("pi-web-desktop-notice-v2", work),
        deliver: async (payload: any) => {
          const entryItem = projectStatusModel.entry(payload.sessionId);
          deps.recordNotificationEvent(`${entryItem.title || "后台任务"} 需要确认或输入`, "warning", "attention-desktop", "attention-desktop");
          const options: NotificationOptions = {
            body: `${entryItem.title || "后台任务"} 需要确认或输入，点击前往处理`,
            tag: payload.tag,
            icon: "/icons/icon-192.png",
            requireInteraction: true,
            data: { url: payload.url },
          };
          if (typeof navigator !== "undefined" && navigator.serviceWorker) {
            try {
              const reg = await navigator.serviceWorker.getRegistration();
              if (reg) {
                await reg.showNotification("Agent Web Plus · 待你处理", options);
                return () => {
                  void reg.getNotifications({ tag: payload.tag }).then((items) => items.forEach((item) => item.close())).catch(() => {});
                };
              }
            } catch {}
          }
          const n = new Notification("Agent Web Plus · 待你处理", options);
          n.onclick = () => {
            n.close();
            win.focus?.();
            errorStore.acknowledgeSessionError(payload.sessionId);
            markProjectCompletionRead(payload.sessionId);
            syncProjectStatusIndicators();
          };
          return () => {
            n.onclick = null;
            n.close();
          };
        },
      });
    }
    desktopAttentionNotifier.reconcile(requests);
    if (projectStatusLeader) void desktopAttentionNotifier.notify(requests).catch(() => {});
  }

  function refreshProjectStatusCatalog(sessions: any[]) {
    projectStatusModel.setCatalog(sessions);
    persistProjectStatusState();
    projectStatusCatalog = new Map();
    for (const s of sessions) {
      if (!s?.id) continue;
      projectStatusCatalog.set(s.id, s);
      const ex = projectStatusState.sessions[s.id];
      if (ex) {
        ex.projectKey = getSessionProjectStatusKey(s) || ex.projectKey || "";
        ex.cwd = s.cwd || ex.cwd || "";
        ex.title = getSessionStatusTitle(s) || ex.title || "";
      }
    }
    deps.schedulePrioritySessionPreloads?.();
  }

  function getCurrentProjectStatusKey() {
    const selected = doc?.querySelector?.("[data-pi-enh-current-project]");
    if (selected) return normalizeProjectStatusKey(selected.getAttribute("data-pi-enh-current-project"));
    const curSid = getSessionIdFromCurrentUrl();
    const curSession = curSid ? projectStatusCatalog.get(curSid) : null;
    return getSessionProjectStatusKey(curSession) || normalizeProjectStatusKey(curSid && projectStatusState?.sessions?.[curSid]?.projectKey) || null;
  }

  function getEffectiveProjectStatusEntry(id: string) {
    return projectStatusModel.entry(id);
  }

  function getEffectiveProjectStatusItems(projectKey: any, status: string | null = null, others = false) {
    const target = normalizeProjectStatusKey(projectKey);
    if (!target && !others) return [];
    return projectStatusModel
      .items(projectKey, null, others)
      .map((e: any) => getEffectiveProjectStatusEntry(e.id))
      .filter((e: any) => {
        const inScope = others ? e.projectKey && e.projectKey !== target : e.projectKey === target;
        return inScope && (!status || e.status === status);
      });
  }

  const isCurrentSessionInAttention = (sid: string | null = null) => {
    const sessionId = sid || getSessionIdFromCurrentUrl();
    const stored = sessionId ? projectStatusState.sessions[sessionId] : null;
    return Boolean(stored?.status === "attention" && stored.pendingRequests?.length);
  };

  function getProjectActivity(projectKey: any, others = false) {
    if (projectStatusDisposed || !deps.isPluginEnabled("project-status-indicator")) return null;
    const target = normalizeProjectStatusKey(projectKey);
    if (!target && !others) return null;
    const rows = getEffectiveProjectStatusItems(target, null, others);
    if (others && rows.length === 0) return null;
    const live = projectStatusModel.health().state === "live";
    const counts: Record<string, number> = { attention: 0, interrupted: 0, running: 0, unknown: 0 };
    for (const e of rows) {
      if (live && e.status === "unknown" && e.execution === "unknown" && typeof e.id === "string" && e.id.startsWith("codex:")) continue;
      if (Object.hasOwn(counts, e.status)) counts[e.status]++;
    }
    if (!rows.length && !live) counts.unknown++;
    const status = ["attention", "interrupted", "running", "unknown"].find((k) => counts[k]) || null;
    const labels: Record<string, string> = { attention: "待回复", interrupted: "异常停止", running: "运行中", unknown: "状态待确认" };
    return { attention: counts.attention, interrupted: counts.interrupted, running: counts.running, status, label: status ? labels[status] : "" };
  }

  const getProjectStatusForSummary = (projectKey: any, others = false) => getProjectActivity(projectKey, others)?.status || null;
  function getCurrentEffectiveStatus(key: any = null) {
    if (projectStatusDisposed || !deps.isPluginEnabled("project-status-indicator")) return null;
    if (isCurrentSessionInAttention()) return "attention";
    const projectKey = key || getCurrentProjectStatusKey();
    let status = projectKey ? getProjectStatusForSummary(projectKey) : null;
    if (!status && deps.isLiveRunning?.()) status = "running";
    return status;
  }

  function notifyNativeProjectStatus() {
    projectStatusHiddenNotified = false;
    const rows = projectStatusModel.list().map((item: any) => {
      const e = getEffectiveProjectStatusEntry(item.id);
      return [e.id, e.projectKey, e.status, e.unread, e.unseenError, e.runId, e.pendingRequests];
    });
    const sig = JSON.stringify([projectStatusModel.health().state, rows]);
    if (sig !== projectStatusRenderSignature) {
      projectStatusRenderSignature = sig;
      deps.onStateChange?.();
    }
  }

  function removeProjectStatusIndicators() {
    disposeDesktopAttention();
    disposeApprovalSound();
    projectStatusRenderSignature = null;
    if (!projectStatusHiddenNotified) {
      projectStatusHiddenNotified = true;
      deps.onStateChange?.();
    }
  }

  function syncProjectStatusIndicators() {
    if (projectStatusDisposed || !deps.isPluginEnabled("project-status-indicator")) {
      removeProjectStatusIndicators();
      return;
    }
    if (!doc?.hidden) {
      const curId = getSessionIdFromCurrentUrl();
      if (curId && !deps.readSessionReadWatermarks()?.[curId]?.manualUnread) {
        deps.markSessionAsRead?.(curId);
      }
    }
    notifyNativeProjectStatus();
  }

  const errorStore = createErrorTokenStore({
    storage,
    model: projectStatusModel,
    isDisposed: () => projectStatusDisposed,
    isEnabled: () => deps.isPluginEnabled("project-status-indicator"),
    onSync: syncProjectStatusIndicators,
    storageKey: ERROR_READ_KEY,
  });
  projectStatusModel.setAcknowledged(errorStore.readErrorTokens());

  const readCompletedTokens = () => {
    try {
      const v = JSON.parse(storage?.getItem?.(COMPLETED_READ_KEY) || "[]");
      return Array.isArray(v) ? v.filter((i: any) => typeof i === "string") : [];
    } catch {
      return [];
    }
  };
  projectStatusModel.setCompletedRead(readCompletedTokens());

  function markProjectCompletionRead(id: string) {
    const token = id ? projectStatusModel.readCompleted(id) : null;
    if (!token) return;
    try {
      storage?.setItem?.(COMPLETED_READ_KEY, JSON.stringify([...new Set([...readCompletedTokens(), token])].slice(-500)));
    } catch {}
    persistProjectStatusState();
  }

  function markProjectCompletionUnread(id: string) {
    if (!id) return;
    projectStatusModel?.unreadCompleted?.(id);
    const cur = readCompletedTokens();
    const filtered = cur.filter((token) => {
      try {
        const p = JSON.parse(token);
        if (Array.isArray(p) && ((p.length === 2 && p[0] === id) || (p.length === 3 && p[1] === id))) return false;
      } catch {}
      return true;
    });
    if (filtered.length !== cur.length) {
      try {
        storage?.setItem?.(COMPLETED_READ_KEY, JSON.stringify(filtered));
      } catch {}
      persistProjectStatusState();
    }
  }

  const getProjectStatusAskUserRequestBucketKey = (sid: string, ep: string | null = null) =>
    JSON.stringify([String(ep || projectStatusLastPayload?.statusSnapshot?.epoch || "local"), String(sid || "")]);

  function rememberResolvedAskUserRequests(sessionId: string, requestIds: any[], ep: string | null = null) {
    if (!sessionId || !Array.isArray(requestIds) || requestIds.length === 0) return;
    const key = getProjectStatusAskUserRequestBucketKey(sessionId, ep);
    const resolved = projectStatusResolvedAskUserRequests.get(key) || new Set<string>();
    for (const id of requestIds) {
      if (id !== undefined && id !== null && id !== "") resolved.add(String(id));
    }
    if (resolved.size > 0) projectStatusResolvedAskUserRequests.set(key, resolved);
    while (projectStatusResolvedAskUserRequests.size > 128) {
      const oldest = projectStatusResolvedAskUserRequests.keys().next().value;
      if (oldest === undefined) break;
      projectStatusResolvedAskUserRequests.delete(oldest);
    }
  }

  function filterResolvedAskUserRequests(payload: any) {
    const sessions = payload?.interactionState?.sessions;
    if (!Array.isArray(sessions) || sessions.length === 0) return payload;
    const ep = payload?.statusSnapshot?.epoch || "local";
    let changed = false;
    const nextSessions = sessions.map((s: any) => {
      const pending = s?.pendingRequests;
      const resolved = projectStatusResolvedAskUserRequests.get(getProjectStatusAskUserRequestBucketKey(s?.sessionId, ep));
      if (!resolved || !Array.isArray(pending) || pending.length === 0) return s;
      const filtered = pending.filter((req: any) => req?.id === undefined || req?.id === null || req?.id === "" || !resolved.has(String(req.id)));
      if (filtered.length === pending.length) return s;
      changed = true;
      return { ...s, pendingRequests: filtered };
    });
    return changed ? { ...payload, interactionState: { ...payload.interactionState, sessions: nextSessions } } : payload;
  }

  function markLocalActiveSessionAttention(sessionId: string, options: any = {}) {
    if (!sessionId) return;
    const session = projectStatusCatalog.get(sessionId) || {};
    const existing = projectStatusState.sessions[sessionId] || { id: sessionId };
    const pendingRequests = options.pendingRequests?.length
      ? options.pendingRequests
      : existing.pendingRequests?.length
        ? existing.pendingRequests
        : [{ id: "local-ask", method: "select" }];
    projectStatusState.sessions[sessionId] = {
      ...existing,
      id: sessionId,
      status: "attention",
      pendingRequests,
      projectKey: existing.projectKey || getSessionProjectStatusKey(session) || "",
      title: existing.title || getSessionStatusTitle(session) || "",
      cwd: existing.cwd || session.cwd || "",
    };
    projectStatusModel.markAttention(sessionId, pendingRequests);
    persistProjectStatusState();
    syncProjectStatusIndicators();
    try {
      win.__PI_WEB_SESSION_PRELOAD__?.setSessionPriority?.(sessionId, "attention");
      deps.schedulePrioritySessionPreloads?.();
    } catch {}
    if (options.notify !== false) {
      syncApprovalSound();
      syncDesktopAttention();
    }
  }

  function clearSessionAttention(sessionId: string, nextStatus: string | null = null, resolvedRequestIds: any[] = []) {
    if (!sessionId) return;
    if (Array.isArray(resolvedRequestIds) && resolvedRequestIds.length > 0) {
      rememberResolvedAskUserRequests(sessionId, resolvedRequestIds);
    }
    projectStatusModel.clearAttention(sessionId, nextStatus);
    if (projectStatusState.sessions[sessionId]) {
      const cur = projectStatusState.sessions[sessionId];
      projectStatusState.sessions[sessionId] = {
        ...cur,
        status: nextStatus || (cur.execution === "running" ? "running" : "idle"),
        pendingRequests: [],
      };
    }
    persistProjectStatusState();
    syncProjectStatusIndicators();
    deps.schedulePrioritySessionPreloads?.();
    const requests = getDesktopPendingRequests();
    desktopAttentionNotifier?.reconcile(requests);
    approvalSoundNotifier?.reconcile(requests);
  }

  function resolveAskUserToolResult(sessionId: string, toolCallId: string, broadcast = true) {
    if (!sessionId || !toolCallId) return false;
    const current = getEffectiveProjectStatusEntry(sessionId);
    const pending = current?.status === "attention" ? current.pendingRequests || [] : [];
    if (!pending.some((r: any) => r?.id === toolCallId || r?.id === "local-ask" || r?.id === "pending-ask")) return false;
    rememberResolvedAskUserRequests(sessionId, [toolCallId]);
    const remaining = pending.filter((r: any) => r?.id !== toolCallId && r?.id !== "local-ask" && r?.id !== "pending-ask");
    if (remaining.length) markLocalActiveSessionAttention(sessionId, { pendingRequests: remaining, broadcast: false, notify: false });
    else clearSessionAttention(sessionId, null, [toolCallId]);
    if (broadcast) projectStatusChannel?.postMessage({ type: "resolved-ask-user", sessionId, toolCallId });
    return true;
  }

  function receiveProjectStatus(payload: any, catalog: any[] | null = null, engine = "pi") {
    const reconciledPayload = filterResolvedAskUserRequests(payload);
    const result = projectStatusModel.apply(reconciledPayload, Date.now(), engine);
    if (result.accepted) {
      projectStatusLastPayload = reconciledPayload;
      if (catalog) refreshProjectStatusCatalog(catalog);
      projectStatusModel.setUnread([...deps.readUnreadSessionIds()]);
      projectStatusModel.setCompletedRead(readCompletedTokens());
      projectStatusModel.setAcknowledged(errorStore.readErrorTokens());
      deps.reconcileUnreadSessions?.();
      persistProjectStatusState();
      syncApprovalSound();
      syncDesktopAttention();
    }
    syncProjectStatusIndicators();
    const preloadSignature = [
      engine,
      ...(Array.isArray(reconciledPayload?.runningSessionIds) ? reconciledPayload.runningSessionIds : []),
      "|",
      ...(Array.isArray(reconciledPayload?.interactionState?.sessions)
        ? reconciledPayload.interactionState.sessions.map((s: any) => `${s?.sessionId || ""}:${Array.isArray(s?.pendingRequests) ? s.pendingRequests.length : 0}`)
        : []),
    ].join(",");
    if (preloadSignature !== lastPreloadTriggerSignature) {
      lastPreloadTriggerSignature = preloadSignature;
      deps.schedulePrioritySessionPreloads?.();
    }
    return result.accepted;
  }

  const currentProjectStatusEngine = () => {
    const override = win.__PI_ENH_GET_EXECUTION_ENGINE__?.();
    if (isProjectStatusEngine(override)) return override;
    const ctxEngine = win.__PI_WEB_TAB_STATUS_CONTEXT__?.engine;
    return isProjectStatusEngine(ctxEngine) ? ctxEngine : null;
  };

  function consumeNativeProjectStatus(detail: any) {
    const engine = currentProjectStatusEngine();
    if (!detail || !engine || detail.engine !== engine) return;
    const age = typeof detail.observedAt === "number" ? performance.now() - detail.observedAt : Infinity;
    // Must match the sidebar's visible freshness window: a stalled poll keeps
    // the last snapshot for up to 30s before it is downgraded to unavailable.
    if (!detail.payload || !Array.isArray(detail.catalog) || age < 0 || age >= VISIBLE_STATUS_FRESHNESS_MS) {
      projectStatusLastPayload = null;
      projectStatusModel.unavailable("unavailable");
      syncProjectStatusIndicators();
      return;
    }
    receiveProjectStatus(detail.payload, detail.catalog, detail.engine);
  }

  function setProjectStatusMonitoring(enabled: boolean) {
    projectInteractionGeneration++;
    if (projectStatusNativeListener) win.removeEventListener?.("pi-web-project-status", projectStatusNativeListener);
    projectStatusNativeListener = null;
    projectStatusLeader = false;
    projectStatusChannel?.close?.();
    projectStatusChannel = null;
    if (!enabled || projectStatusDisposed || deps.isLoginPage()) {
      isProjectStatusMonitoringActive = false;
      return;
    }
    isProjectStatusMonitoringActive = true;
    projectStatusLeader = true;
    const generation = projectInteractionGeneration;
    if (typeof ChannelCtor === "function") {
      projectStatusChannel = new ChannelCtor("pi-web-status-v2");
      projectStatusChannel.onmessage = (event: any) => {
        if (generation !== projectInteractionGeneration) return;
        const data = event.data;
        const engine = currentProjectStatusEngine();
        if (data?.sessionId && (!engine || sessionEngineOf(data.sessionId) === engine) && data.type === "resolved-ask-user" && data.toolCallId) {
          resolveAskUserToolResult(data.sessionId, data.toolCallId, false);
        }
      };
    }
    projectStatusNativeListener = (event: any) => consumeNativeProjectStatus(event.detail);
    win.addEventListener?.("pi-web-project-status", projectStatusNativeListener);
    if (win.__PI_WEB_TAB_STATUS_CONTEXT__) consumeNativeProjectStatus(win.__PI_WEB_TAB_STATUS_CONTEXT__);
    else {
      projectStatusModel.unavailable("unavailable");
      syncProjectStatusIndicators();
    }
  }

  function requestProjectStatusRefresh(force = false) {
    if (projectStatusDisposed || !deps.isPluginEnabled("project-status-indicator")) return;
    const now = Date.now();
    if (!force && now - lastProjectStatusRefreshAt < 800) return;
    lastProjectStatusRefreshAt = now;
    if (typeof win.__PI_WEB_REFRESH_PROJECT_STATUS__ === "function") void win.__PI_WEB_REFRESH_PROJECT_STATUS__();
    else {
      projectStatusModel.unavailable("unavailable");
      syncProjectStatusIndicators();
    }
  }

  function getProjectStatusRunningSnapshot() {
    const health = projectStatusModel.health();
    return !projectStatusDisposed && deps.isPluginEnabled("project-status-indicator") && health.state === "live" && Date.now() - health.at < 6000
      ? projectStatusLastPayload
      : null;
  }

  function dispose() {
    projectStatusDisposed = true;
    if (projectStatusNativeListener) win.removeEventListener?.("pi-web-project-status", projectStatusNativeListener);
    projectStatusNativeListener = null;
    projectStatusChannel?.close?.();
    projectStatusChannel = null;
    disposeDesktopAttention();
    disposeApprovalSound();
  }

  if (Array.isArray(deps.activeCleanups)) {
    deps.activeCleanups.push(dispose);
  }

  return {
    projectStatusModel,
    persistProjectStatusState,
    markLocalActiveSessionAttention,
    refreshProjectStatusCatalog,
    getSessionIdFromCurrentUrl,
    getCurrentProjectStatusKey,
    getEffectiveProjectStatusEntry,
    getEffectiveProjectStatusItems,
    getCurrentEffectiveStatus,
    getProjectStatusForSummary,
    getProjectActivity,
    notifyNativeProjectStatus,
    syncProjectStatusIndicators,
    removeProjectStatusIndicators,
    clearSessionAttention,
    resolveAskUserToolResult,
    rememberResolvedAskUserRequests,
    filterResolvedAskUserRequests,
    readErrorTokens: errorStore.readErrorTokens,
    acknowledgeSessionError: errorStore.acknowledgeSessionError,
    readCompletedTokens,
    markProjectCompletionRead,
    markProjectCompletionUnread,
    receiveProjectStatus,
    consumeNativeProjectStatus,
    setProjectStatusMonitoring,
    requestProjectStatusRefresh,
    getProjectStatusRunningSnapshot,
    getDesktopPendingRequests,
    syncDesktopAttention,
    syncApprovalSound,
    unlockApprovalSound,
    disposeApprovalSound,
    disposeDesktopAttention,
    isCurrentSessionInAttention,
    isProjectStatusHealthy,
    dispose,
    getDisposed: () => projectStatusDisposed,
    getMonitoringActive: () => isProjectStatusMonitoringActive,
    handleStorageEvent(keyName: string | null) {
      if (keyName === ERROR_READ_KEY) {
        projectStatusModel.setAcknowledged(errorStore.readErrorTokens());
        syncProjectStatusIndicators();
      }
      if (keyName === COMPLETED_READ_KEY) {
        projectStatusModel.setCompletedRead(readCompletedTokens());
        syncProjectStatusIndicators();
      }
      if (keyName === deps.SESSION_READ_WATERMARKS_STORAGE_KEY) syncProjectStatusIndicators();
    },
  };
}

const listeners = new Set<() => void>();
let statusRevision = 0;
let controller: ReturnType<typeof createProjectStatusController> | null = null;
let notifCtrl: ReturnType<typeof createNotificationRuntimeController> | null = null;
let coreUiRuntime: ReturnType<typeof createCoreUiRuntime> | null = null;
let monitoringActive = false;
let detachHostListeners: (() => void) | undefined;
let externalUnreadReader: (() => Set<string>) | null = null;
let externalMarkRead: (() => void) | null = null;
let externalReconcileUnread: (() => void) | null = null;
let externalGetActiveSessionId: (() => string | null) | null = null;

const managedTimeouts = new Set<ReturnType<typeof setTimeout>>();

function bumpRevision(): void {
  statusRevision += 1;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // Isolate subscriber errors.
    }
  }
}

export function registerProjectStatusExternalDeps(deps: {
  readUnreadSessionIds?: () => Set<string>;
  markSessionAsRead?: () => void;
  reconcileUnreadSessions?: () => void;
  getActiveSessionId?: () => string | null;
}): void {
  if (deps.readUnreadSessionIds) externalUnreadReader = deps.readUnreadSessionIds;
  if (deps.markSessionAsRead) externalMarkRead = deps.markSessionAsRead;
  if (deps.reconcileUnreadSessions) externalReconcileUnread = deps.reconcileUnreadSessions;
  if (deps.getActiveSessionId) externalGetActiveSessionId = deps.getActiveSessionId;
}

function getNotifCtrl() {
  if (typeof window === "undefined") return null;
  if (!notifCtrl) {
    notifCtrl = createNotificationRuntimeController({
      window,
      localStorage: (() => {
        try {
          return window.localStorage;
        } catch {
          return null;
        }
      })(),
    });
  }
  return notifCtrl;
}

function getCoreUiRuntime() {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  if (!coreUiRuntime) {
    coreUiRuntime = createCoreUiRuntime({
      window,
      document,
      addManagedTimeout: (fn: () => void, ms: number) => {
        const id = setTimeout(() => {
          managedTimeouts.delete(id);
          fn();
        }, ms);
        managedTimeouts.add(id);
        return id;
      },
      clearManagedTimeout: (id: ReturnType<typeof setTimeout>) => {
        managedTimeouts.delete(id);
        clearTimeout(id);
      },
      recordNotificationEvent: (msg: string, level: string, channel: string, settingId: string) =>
        getNotifCtrl()?.recordNotificationEvent?.(msg, level, channel, settingId) ?? true,
    });
  }
  return coreUiRuntime;
}

function isLoginPage(): boolean {
  try {
    return typeof window !== "undefined" && Boolean(window.location?.pathname?.startsWith?.("/login"));
  } catch {
    return false;
  }
}

function getActiveSessionCleanId(): string | null {
  try {
    if (externalGetActiveSessionId) return externalGetActiveSessionId();
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location?.search || "").get("session");
  } catch {
    return null;
  }
}

function ensureController() {
  if (typeof window === "undefined") return null;
  if (controller && !controller.getDisposed?.()) return controller;

  const win = window as Window & Record<string, any>;
  const doc = typeof document !== "undefined" ? document : null;
  const activeCleanups: Array<() => void> = [];

  controller = createProjectStatusController({
    window: win,
    document: doc,
    localStorage: (() => {
      try {
        return win.localStorage;
      } catch {
        return null;
      }
    })(),
    isPluginEnabled: isEnhancementPluginEnabled,
    isNotificationEnabled: (id: string) => getNotifCtrl()?.isNotificationEnabled?.(id) ?? true,
    isLoginPage,
    isLiveRunning: () => false,
    getActiveSessionCleanId,
    readSessionReadWatermarks: () => readSessionReadWatermarks(),
    readUnreadSessionIds: () => externalUnreadReader?.() ?? new Set<string>(),
    markSessionAsRead: () => {
      externalMarkRead?.();
    },
    reconcileUnreadSessions: () => {
      externalReconcileUnread?.();
    },
    schedulePrioritySessionPreloads: () => {},
    recordNotificationEvent: (m: string, t = "info", c = "native", e: any = null) =>
      getNotifCtrl()?.recordNotificationEvent?.(m, t, c, e) ?? true,
    showToast: (m: string, _i: any = null, d = 2400) => getCoreUiRuntime()?.showToast?.(m, undefined, d),
    onStateChange: bumpRevision,
    activeCleanups,
    SESSION_READ_WATERMARKS_STORAGE_KEY,
  });

  if (!detachHostListeners) {
    const onFocus = () => {
      if (isEnhancementPluginEnabled("project-status-indicator")) {
        controller?.syncProjectStatusIndicators?.();
        bumpRevision();
      }
    };
    const onStorage = (e: StorageEvent) => {
      controller?.handleStorageEvent?.(e.key);
      bumpRevision();
    };
    win.addEventListener?.("focus", onFocus);
    win.addEventListener?.("storage", onStorage);

    const onPointerDown = (e: PointerEvent) => {
      if (e.isTrusted) void controller?.unlockApprovalSound?.(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.isTrusted && !["TEXTAREA", "INPUT"].includes(target?.tagName || "") && !target?.isContentEditable) {
        void controller?.unlockApprovalSound?.(false);
      }
    };
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("[data-attention-sound-preview]")) {
        void controller?.unlockApprovalSound?.(true);
      }
    };
    if (doc) {
      doc.addEventListener("pointerdown", onPointerDown, { passive: true });
      doc.addEventListener("keydown", onKeyDown, { passive: true });
      doc.addEventListener("click", onClick);
    }

    detachHostListeners = () => {
      win.removeEventListener?.("focus", onFocus);
      win.removeEventListener?.("storage", onStorage);
      if (doc) {
        doc.removeEventListener("pointerdown", onPointerDown);
        doc.removeEventListener("keydown", onKeyDown);
        doc.removeEventListener("click", onClick);
      }
      for (const cleanup of activeCleanups) {
        try {
          cleanup();
        } catch {
          // Ignore cleanup errors.
        }
      }
    };
  }

  return controller;
}

export function setProjectStatusMonitoring(enabled: boolean): void {
  const ctrl = ensureController();
  if (!ctrl) return;
  const active = Boolean(enabled && !ctrl.getDisposed?.() && !isLoginPage());
  if (monitoringActive === active && ctrl.getMonitoringActive?.() === active) return;
  monitoringActive = active;
  ctrl.setProjectStatusMonitoring?.(active);
  bumpRevision();
}

export function subscribeProjectStatus(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1 && typeof window !== "undefined") {
    ensureController();
  }
  return () => {
    listeners.delete(listener);
  };
}

export function getProjectStatusRevision(): number {
  return statusRevision;
}

export function getProjectActivity(
  projectKey: string | null,
  others = false,
): EnhancementProjectActivity | null {
  if (typeof window === "undefined" || !controller) return null;
  if (!isEnhancementPluginEnabled("project-status-indicator")) return null;
  return (controller.getProjectActivity?.(projectKey, others) as EnhancementProjectActivity | null) ?? null;
}

export function getSessionStatus(sessionId: string): ProjectStatusEntry | null {
  if (typeof window === "undefined" || !sessionId || !controller) return null;
  if (!isEnhancementPluginEnabled("project-status-indicator")) return null;
  return controller.getEffectiveProjectStatusEntry?.(sessionId) ?? null;
}

export function acknowledgeSessionError(sessionId: string): void {
  if (typeof window === "undefined" || !sessionId) return;
  ensureController()?.acknowledgeSessionError?.(sessionId);
  bumpRevision();
}

export function clearSessionAttention(
  sessionId: string,
  state: string | null = null,
  requestIds: string[] = [],
): void {
  ensureController()?.clearSessionAttention?.(sessionId, state, requestIds);
  bumpRevision();
}

export function markLocalActiveSessionAttention(
  sessionId: string,
  options: Record<string, unknown> = {},
): void {
  ensureController()?.markLocalActiveSessionAttention?.(sessionId, options);
  bumpRevision();
}

export function markProjectCompletionRead(sessionId: string): void {
  ensureController()?.markProjectCompletionRead?.(sessionId);
  bumpRevision();
}

export function markProjectCompletionUnread(sessionId: string): void {
  ensureController()?.markProjectCompletionUnread?.(sessionId);
  bumpRevision();
}

export function syncProjectStatusIndicators(): void {
  ensureController()?.syncProjectStatusIndicators?.();
}

export function requestProjectStatusRefresh(force = false): void {
  ensureController()?.requestProjectStatusRefresh?.(force);
}

export function getCurrentProjectStatusKey(): string | null {
  return ensureController()?.getCurrentProjectStatusKey?.() ?? null;
}

export function getCurrentEffectiveStatus(key: string | null = null): unknown {
  return ensureController()?.getCurrentEffectiveStatus?.(key) ?? null;
}

export function getProjectStatusRunningSnapshot(): unknown {
  return ensureController()?.getProjectStatusRunningSnapshot?.() ?? null;
}

export function getDesktopPendingRequests(): unknown[] {
  return ensureController()?.getDesktopPendingRequests?.() ?? [];
}

export function resolveAskUserToolResult(
  sessionId: string,
  toolCallId: string,
  body = true,
): boolean {
  return Boolean(ensureController()?.resolveAskUserToolResult?.(sessionId, toolCallId, body));
}

export function receiveProjectStatus(
  payload: unknown,
  connectionId: any = null,
  engine = "pi",
): boolean {
  const updated = Boolean(ensureController()?.receiveProjectStatus?.(payload, connectionId, engine));
  if (updated) bumpRevision();
  return updated;
}

export function isProjectStatusHealthy(): boolean {
  return Boolean(ensureController()?.isProjectStatusHealthy?.());
}
