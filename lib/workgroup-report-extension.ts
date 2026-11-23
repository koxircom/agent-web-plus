import { lstat, open } from "node:fs/promises";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext, InlineExtension } from "@earendil-works/pi-coding-agent";
import { createStateStore } from "./enhancement-state-store.cjs";
import { resolveExtensionSessionId } from "./collaboration-extension.ts";
import { createLockHandoffDispatcher, type DispatcherOptions, type LockHandoffDispatcher } from "./lock-handoff-dispatcher.ts";
import { configuredWorkgroupReportStoreOptions, createWorkgroupReportStore, type ReportRecord, type WorkgroupReportStore } from "./workgroup-report-store.ts";
import {
  createWorkgroupReportRuntime, type GroupResolution, type SessionBranchEntry,
  type WorkgroupReportRuntime, WORKGROUP_REPORT_CUSTOM_TYPE,
} from "./workgroup-report-runtime.ts";

const TAIL_LIMIT = 4 * 1024 * 1024;
interface Services {
  runtime: WorkgroupReportRuntime;
  store: WorkgroupReportStore;
  resolveGroup: (worker: string) => GroupResolution | null;
  isMaster: (sessionId: string) => boolean;
  dispatcher?: LockHandoffDispatcher;
}
const SERVICES_KEY = Symbol.for("agent-web-plus/workgroup-report-services/v1");
const globals = globalThis as unknown as Record<symbol, unknown>;
const services = (globals[SERVICES_KEY] ??= new Map<string, Services>()) as Map<string, Services>;

/** The enhancement journal is the sole relationship owner; never infer from tags. */
export function createWorkgroupReportServices(agentDir: string): Services {
  const key = resolve(agentDir);
  const existing = services.get(key);
  if (existing) return existing;
  const stateStore = createStateStore({ agentDir: key });
  const resolveGroup = (worker: string): GroupResolution | null => {
    const result = stateStore.read();
    const groups = result.state.workgroups;
    if (!groups || typeof groups !== "object") return null;
    const matches = Object.values(groups).flatMap(group =>
      group.workers.some(child => child.sessionId === worker)
        ? [{ groupCode: group.groupCode, masterSessionId: group.masterSessionId, workerSessionId: worker }]
        : []);
    return matches.length === 1 ? matches[0] : null;
  };
  const isMaster = (sessionId: string): boolean => {
    const groups = stateStore.read().state.workgroups;
    return !!groups && Object.values(groups).some(group => group.masterSessionId === sessionId);
  };
  const store = createWorkgroupReportStore(configuredWorkgroupReportStoreOptions(key));
  const runtime = createWorkgroupReportRuntime({ store, resolveGroup });
  const result = { runtime, store, resolveGroup, isMaster };
  services.set(key, result);
  return result;
}

/** Called by the existing RPC Stop / explicit fresh-prompt lifecycle. No new
 * service is created here, so unrelated sessions cannot write another vault. */
export function setRegisteredWorkgroupReportPaused(sessionId: string, paused: boolean): void {
  for (const service of services.values()) {
    let master = true;
    try { master = service.isMaster(sessionId); }
    catch { if (!paused) continue; /* Unknown authority fails closed on Stop. */ }
    if (!master) continue;
    if (paused) {
      service.runtime.pauseMaster(sessionId);
      service.dispatcher?.cancelSessionWakeups(sessionId);
    } else service.runtime.resumeMaster(sessionId);
  }
}

/** Restore only the existing, authoritatively associated master session.
 * The shared dispatcher rechecks candidate validity at every async boundary;
 * the extension alone owns the one-time send and persisted-branch proof. */
export function startWorkgroupReportDispatcher(agentDir: string, options: Pick<DispatcherOptions, "resolveSessionPath" | "startSession" | "getRpcSession" | "getInflightLock" | "watch" | "debounceMs" | "pollIntervalMs" | "logger"> = {}): LockHandoffDispatcher {
  const service = createWorkgroupReportServices(agentDir);
  if (service.dispatcher?.isAlive()) return service.dispatcher;
  let cacheKey = "";
  let cache: ReturnType<WorkgroupReportRuntime["getPendingWakeCandidates"]> = [];
  const revision = () => {
    const st = statSync(service.store.storeDir, { bigint: true });
    return `${st.dev}:${st.ino}:${st.mtimeNs}:${st.ctimeNs}`;
  };
  const dispatcher = createLockHandoffDispatcher({
    ...options,
    stateFile: join(service.store.storeDir, "index.json"),
    readCandidates: () => {
      const key = revision();
      if (key !== cacheKey) {
        cache = service.runtime.getPendingWakeCandidates();
        // The ledger's own lock changes its directory mtime; cache the final value.
        cacheKey = revision();
      }
      return cache.filter(candidate => {
        if (service.runtime.isPausedInProcess(candidate.sessionId)) return false;
        try {
          const relation = service.resolveGroup(candidate.workerSessionId);
          return !!relation && relation.groupCode === candidate.groupCode && relation.masterSessionId === candidate.sessionId;
        } catch { return false; }
      });
    },
    getConsumers: () => service.runtime.getWakeConsumers(),
    cancelPending: ({ sessionId }) => service.runtime.pauseMaster(sessionId),
  });
  service.dispatcher = dispatcher;
  dispatcher.start();
  return dispatcher;
}

export async function stopWorkgroupReportDispatchers(): Promise<void> {
  await Promise.all(Array.from(services.values(), async service => {
    const dispatcher = service.dispatcher;
    service.dispatcher = undefined;
    await dispatcher?.stop();
  }));
}

/** A branch lookup is necessary but not sufficient: confirm the exact entry in
 * the actual session file and fsync before acknowledging delivery. A large or
 * unavailable tail fails closed and leaves the report in sending. */
export async function confirmWorkgroupReportEntry(
  ctx: ExtensionContext,
  entry: SessionBranchEntry,
  record: ReportRecord,
): Promise<boolean> {
  const id = entry.id ?? entry.entryId;
  const sessionId = resolveExtensionSessionId(ctx);
  const filePath = ctx.sessionManager.getSessionFile();
  if (typeof id !== "string" || !id || !filePath || sessionId !== record.masterSessionId) return false;
  const file = await open(filePath, process.platform === "win32" ? "r+" : "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile()) return false;
    const start = Math.max(0, stat.size - TAIL_LIMIT);
    const bytes = Buffer.alloc(stat.size - start);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, start);
    if (bytesRead !== bytes.length) return false;
    const text = bytes.toString("utf8");
    const lines = text.split("\n");
    if (start > 0) lines.shift();
    if (!text.endsWith("\n")) lines.pop(); // Never certify an incomplete JSONL record.
    const found = lines.some(line => {
      if (!line) return false;
      try {
        const candidate = JSON.parse(line);
        return candidate.id === id && candidate.type === "custom_message" &&
          candidate.customType === WORKGROUP_REPORT_CUSTOM_TYPE && candidate.details?.reportId === record.reportId;
      } catch { return false; }
    });
    if (!found) return false;
    await file.sync();
    const currentPath = await lstat(filePath);
    const after = await file.stat();
    if (currentPath.isSymbolicLink() || !currentPath.isFile() || currentPath.dev !== stat.dev || currentPath.ino !== stat.ino || after.size < stat.size) return false;
    return ctx.sessionManager.getSessionFile() === filePath && resolveExtensionSessionId(ctx) === sessionId;
  } finally { await file.close(); }
}

/** Register a native lifecycle observer for real Pi sessions. Offline masters
 * keep pending reports; automatic process wake/Stop fencing is a separate gate. */
export function createWorkgroupReportExtension(options: { agentDir: string; services?: Services }): InlineExtension {
  return {
    name: "pi-web-workgroup-report",
    hidden: true,
    factory: (pi: ExtensionAPI) => {
      let service: Services | undefined;
      let unregister: (() => void) | undefined;
      const settled = new Set<() => void>();
      pi.on("session_start", async (_event, ctx) => {
        const sid = resolveExtensionSessionId(ctx);
        if (!sid) return;
        try {
          service = options.services ?? createWorkgroupReportServices(options.agentDir);
          unregister?.();
          unregister = service.runtime.registerParentSession({
            sessionId: sid,
            isBusy: () => !ctx.isIdle(),
            getActiveBranch: () => ctx.sessionManager.getBranch() as unknown as SessionBranchEntry[],
            confirmPersistedEntry: (entry, record) => confirmWorkgroupReportEntry(ctx, entry, record),
            sendMessage: (message, sendOptions) => pi.sendMessage({ ...message, display: message.display ?? true }, sendOptions),
            onSettled: callback => { settled.add(callback); return () => settled.delete(callback); },
          });
        } catch {
          // An unavailable optional report ledger must never block a session.
          // No delivery or relation is guessed when authority cannot be read.
          service = undefined;
        }
      });
      pi.on("agent_settled", async (event, ctx) => {
        for (const callback of [...settled]) { try { callback(); } catch {} }
        const sid = resolveExtensionSessionId(ctx);
        if (!service || !sid) return;
        try {
          await service.runtime.checkSendingConfirmations(sid);
          if (!service.resolveGroup(sid)) return;
          const branch = ctx.sessionManager.getBranch();
          let userIndex = -1;
          for (let i = branch.length - 1; i >= 0; i--) {
            const entry = branch[i];
            if (entry.type === "message" && entry.message.role === "user") { userIndex = i; break; }
          }
          if (userIndex < 0) return;
          const user = branch[userIndex];
          let lastAssistant: typeof user | undefined;
          for (let i = branch.length - 1; i > userIndex; i--) {
            const entry = branch[i];
            if (entry.type === "message" && entry.message.role === "assistant") { lastAssistant = entry; break; }
          }
          const turnEntryId = lastAssistant?.id ?? user.id;
          const lastMessage = lastAssistant?.type === "message" ? lastAssistant.message : undefined;
          const outcome = event.aborted ? "aborted" : !lastMessage ? "unknown" :
            lastMessage.role === "assistant" && lastMessage.stopReason === "error" ? "failed" : "settled";
          // Titles are arbitrary user input and can contain secrets. Store a
          // neutral label; the exact associated session is available by link.
          await service.runtime.recordWorkerSettle({ workerId: sid, taskId: user.id, turnEntryId, outcome, title: "关联被控会话" });
        } catch {
          // Unknown authority, stopped runtime or storage failure is not proof
          // of completion. Do not send or retry blindly from a lifecycle hook.
        }
      });
      pi.on("session_shutdown", async () => { unregister?.(); unregister = undefined; settled.clear(); });
    },
  };
}
