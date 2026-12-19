import type { SessionInfo } from "./types";
import { getSessionViewSnapshot, getSessionWireBaseline, setSessionViewSnapshot, setSessionWireBaseline, deleteSessionViewSnapshot, deleteSessionWireBaseline, clearSessionViewCache, getSessionViewCacheOrder, setSessionViewCachePriority, setSessionViewCacheActiveSession } from "./session-view-cache.ts";
import { buildSessionSyncUrl, getSessionEpoch, isEpochFresh, isSessionMemoryCacheEnabled, reconcileSyncResponse, viewMatchesBaseline } from "./session-sync-client.ts";
import { planSessionPreloads } from "./session-preload-plan.ts";

// One data owner for native switching and notification preloads. Background
// reads mount no hidden chats and fetch only the tail. Idle cache misses
// reconcile external disk edits; running wrappers retain ownership of writes.
type Candidate = { sessionId: string; isActive?: boolean; hasAttention?: boolean; isRunning?: boolean; isCompleted?: boolean; isUnread?: boolean; refresh?: boolean; priority?: string };
const catalog = new Map<string, string>();
const status = new Map<string, Candidate>();
const confirmed = new Map<string, { epoch: number; fingerprint: string; at: number }>();
const flights = new Map<string, Promise<void>>();
// These controllers own speculative history GETs only, never agent tasks.
const backgroundReads = new Map<string, AbortController>();
const failures = new Map<string, number>();
let queue: string[] = [];
let selected: string | null = null;
let workers = 0;
let generation = 0;

export const CODEX_DISK_RELOAD_NOTICE_EVENT = "pi-web:codex-disk-reload-notice";
export interface CodexDiskReloadNotice {
  id: string;
  sessionId: string;
  batchId: string;
  status: "已排队" | "已完成" | "部分完成" | "失败";
  type: "info" | "warning" | "error";
  message: string;
}
const pendingCodexDiskReloadNotices: CodexDiskReloadNotice[] = [];
const claimedCodexDiskReloadNoticeIds = new Set<string>();
const codexDiskReloadBatches: CodexDiskReloadBatch[] = [];
const reservedCodexDiskReloadSessions = new Set<string>();
let activeCodexDiskReloadWorkers = 0;
let nextCodexDiskReloadBatch = 0;
const CODEX_DISK_RELOAD_MAX_WORKERS = 2;
const CODEX_DISK_RELOAD_POLL_MS = 1000;
const CODEX_DISK_RELOAD_TIMEOUT_MS = 5 * 60 * 1000;

type CodexDiskReloadFailureCode = "network" | "invalid" | "source_changed" | "failed" | "cancelled" | "busy" | "timeout" | "refresh";
class CodexDiskReloadFailure extends Error {
  readonly code: CodexDiskReloadFailureCode;
  constructor(code: CodexDiskReloadFailureCode, message: string) { super(message); this.code = code; }
}
type CodexDiskReloadBatch = {
  id: string;
  sessionIds: string[];
  nextIndex: number;
  active: number;
  applied: number;
  partial: number;
  failed: number;
  firstFailure: string | null;
  failureReported: boolean;
  stopped: boolean;
  refreshFailed: boolean;
  finalizing: boolean;
  refreshList?: () => void | Promise<void>;
};
type CodexDiskReloadTaskResult = { partial: boolean; refreshed: boolean };

export function takePendingCodexDiskReloadNotices(): CodexDiskReloadNotice[] {
  return pendingCodexDiskReloadNotices.slice();
}
export function claimCodexDiskReloadNotice(id: string): boolean {
  if (!id || claimedCodexDiskReloadNoticeIds.has(id)) return false;
  claimedCodexDiskReloadNoticeIds.add(id);
  if (claimedCodexDiskReloadNoticeIds.size > 256) claimedCodexDiskReloadNoticeIds.delete(claimedCodexDiskReloadNoticeIds.values().next().value!);
  const index = pendingCodexDiskReloadNotices.findIndex(item => item.id === id);
  if (index >= 0) pendingCodexDiskReloadNotices.splice(index, 1);
  return true;
}
function reportCodexDiskReloadNotice(batchId: string, sessionId: string, status: CodexDiskReloadNotice["status"], type: CodexDiskReloadNotice["type"], message: string): void {
  const detail: CodexDiskReloadNotice = {
    id: `codex-disk-reload-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    sessionId, batchId, status, type, message,
  };
  pendingCodexDiskReloadNotices.push(detail);
  if (typeof window === "undefined") return;
  try { window.dispatchEvent(new CustomEvent(CODEX_DISK_RELOAD_NOTICE_EVENT, { detail })); }
  catch (error) { console.error("Codex 磁盘重载结果通知未能派发。", error); }
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function diskReloadFailureForHttp(status: number, operation: "start" | "status" | "apply"): CodexDiskReloadFailure {
  if (status === 404 || status === 410) return new CodexDiskReloadFailure("source_changed", "会话来源或重载任务已失效，已停止本次操作。");
  if (status === 409 || status === 429) return new CodexDiskReloadFailure("busy", "后台重载任务冲突或暂时繁忙，本项未能完成。");
  return new CodexDiskReloadFailure("network", `${operation === "start" ? "启动" : operation === "status" ? "查询" : "应用"}重载请求失败（HTTP ${status}），结果未确认。`);
}
async function postCodexDiskReload(sessionId: string, operation: "start" | "status" | "apply", taskId?: string, sourceFingerprint?: string): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/disk-reload`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation, ...(taskId ? { taskId } : {}), ...(sourceFingerprint ? { sourceFingerprint } : {}) }),
      cache: "no-store", signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new CodexDiskReloadFailure("network", "网络请求失败，重载结果未确认；没有自动重复启动任务。");
  }
  let payload: unknown;
  try { payload = await response.json(); }
  catch {
    if (!response.ok) throw diskReloadFailureForHttp(response.status, operation);
    throw new CodexDiskReloadFailure("invalid", "服务器返回了无效的重载回执，结果未确认。");
  }
  if (!response.ok) throw diskReloadFailureForHttp(response.status, operation);
  if (!isRecord(payload)) throw new CodexDiskReloadFailure("invalid", "服务器返回了无效的重载回执，结果未确认。");
  return payload;
}
function assertMatchingTask(payload: Record<string, unknown>, taskId: string, sourceFingerprint: string): void {
  if (payload.taskId !== taskId) throw new CodexDiskReloadFailure("invalid", "重载任务标识不匹配，已停止本次操作。");
  if (payload.sourceFingerprint !== sourceFingerprint) throw new CodexDiskReloadFailure("source_changed", "会话来源已变化，已停止本次重载。");
}
function waitForCodexDiskReloadPoll(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, CODEX_DISK_RELOAD_POLL_MS));
}
async function completeCodexDiskReloadRead(sessionId: string, taskId: string, sourceFingerprint: string, initialStatus: unknown): Promise<boolean> {
  if (initialStatus === "failed") throw new CodexDiskReloadFailure("failed", "服务器报告磁盘重载失败。");
  if (initialStatus === "cancelled") throw new CodexDiskReloadFailure("cancelled", "磁盘重载任务已取消。");
  if (initialStatus === "complete") return true;
  if (initialStatus !== "pending") throw new CodexDiskReloadFailure("invalid", "重载启动状态无效，结果未确认。");
  const deadline = Date.now() + CODEX_DISK_RELOAD_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await waitForCodexDiskReloadPoll();
    const status = await postCodexDiskReload(sessionId, "status", taskId, sourceFingerprint);
    assertMatchingTask(status, taskId, sourceFingerprint);
    if (status.status === "complete") return true;
    if (status.status === "failed") throw new CodexDiskReloadFailure("failed", typeof status.error === "string" ? status.error : "服务器报告磁盘重载失败。");
    if (status.status === "cancelled") throw new CodexDiskReloadFailure("cancelled", "磁盘重载任务已取消。");
    if (status.status !== "pending") throw new CodexDiskReloadFailure("invalid", "服务器返回了未知的重载状态，结果未确认。");
  }
  throw new CodexDiskReloadFailure("timeout", "重载等待超时，结果未确认；没有自动重复启动任务。");
}
async function runCodexDiskReloadTask(sessionId: string): Promise<CodexDiskReloadTaskResult> {
  const start = await postCodexDiskReload(sessionId, "start");
  if (start.status === "failed") throw new CodexDiskReloadFailure("failed", typeof start.error === "string" ? start.error : "服务器报告磁盘重载失败。");
  const taskId = typeof start.taskId === "string" ? start.taskId : "";
  const sourceFingerprint = typeof start.sourceFingerprint === "string" ? start.sourceFingerprint : "";
  if (!taskId || !sourceFingerprint) throw new CodexDiskReloadFailure("invalid", "重载启动回执缺少任务或来源标识，结果未确认。");
  await completeCodexDiskReloadRead(sessionId, taskId, sourceFingerprint, start.status);
  const applied = await postCodexDiskReload(sessionId, "apply", taskId, sourceFingerprint);
  if (applied.status === "failed") throw new CodexDiskReloadFailure("failed", typeof applied.error === "string" ? applied.error : "磁盘重载应用失败。");
  if (applied.status === "cancelled") throw new CodexDiskReloadFailure("cancelled", "磁盘重载任务已取消。");
  if (applied.taskId !== taskId) throw new CodexDiskReloadFailure("invalid", "应用回执中的任务标识不匹配，结果未确认。");
  if (applied.sourceFingerprint !== undefined && applied.sourceFingerprint !== sourceFingerprint) {
    throw new CodexDiskReloadFailure("source_changed", "会话来源已变化，应用结果未确认。");
  }
  const receipt = applied.receipt;
  if (applied.status !== "applied" || !isRecord(receipt) || receipt.applied !== true || typeof receipt.partial !== "boolean") {
    throw new CodexDiskReloadFailure("invalid", "应用回执未确认，未触发会话刷新。");
  }
  const bridge = typeof window === "undefined" ? undefined : (window as unknown as {
    __PI_WEB_SESSION_PRELOAD__?: { reloadSelected?: (ids: string[]) => Promise<{ confirmed: string[]; failed: string | null; remaining: string[] }> };
  }).__PI_WEB_SESSION_PRELOAD__;
  if (typeof bridge?.reloadSelected !== "function") return { partial: receipt.partial, refreshed: false };
  // Use the existing history refresh bridge only; it preserves live message ownership and never starts another disk-reload job.
  try {
    const result = await bridge.reloadSelected([sessionId]);
    const refreshed = result?.failed === null && result.confirmed?.length === 1 && result.confirmed[0] === sessionId && result.remaining?.length === 0;
    return { partial: receipt.partial, refreshed };
  } catch {
    return { partial: receipt.partial, refreshed: false };
  }
}
async function finishCodexDiskReloadBatch(batch: CodexDiskReloadBatch): Promise<void> {
  if (batch.finalizing || batch.active > 0 || (!batch.stopped && batch.nextIndex < batch.sessionIds.length)) return;
  batch.finalizing = true;
  if (batch.applied > 0 && batch.refreshList) {
    try { await batch.refreshList(); }
    catch { batch.refreshFailed = true; console.error("Codex 磁盘重载后刷新会话列表失败。"); }
  }
  const total = batch.sessionIds.length;
  const notStarted = Math.max(0, total - batch.applied - batch.failed);
  const allApplied = batch.applied === total && batch.failed === 0 && notStarted === 0;
  const message = allApplied && batch.partial === 0 && !batch.refreshFailed
    ? `Codex 会话磁盘重载已完成：${batch.applied} 项。`
    : `Codex 会话磁盘重载未全部确认：已应用 ${batch.applied}/${total} 项，失败 ${batch.failed} 项，未启动 ${notStarted} 项${batch.partial ? `，其中 ${batch.partial} 项为部分应用` : ""}${batch.refreshFailed ? "；界面刷新未确认" : ""}。${batch.firstFailure ? ` ${batch.firstFailure}` : ""}`;
  const type: CodexDiskReloadNotice["type"] = allApplied && batch.partial === 0 && !batch.refreshFailed ? "info" : batch.applied > 0 ? "warning" : "error";
  const status: CodexDiskReloadNotice["status"] = type === "info" ? "已完成" : type === "warning" ? "部分完成" : "失败";
  reportCodexDiskReloadNotice(batch.id, batch.sessionIds[0], status, type, message);
  for (const sessionId of batch.sessionIds) reservedCodexDiskReloadSessions.delete(sessionId);
  const index = codexDiskReloadBatches.indexOf(batch);
  if (index >= 0) codexDiskReloadBatches.splice(index, 1);
}
function pumpCodexDiskReloadBatches(): void {
  while (activeCodexDiskReloadWorkers < CODEX_DISK_RELOAD_MAX_WORKERS) {
    const batch = codexDiskReloadBatches.find(item => !item.stopped && item.nextIndex < item.sessionIds.length);
    if (!batch) return;
    const sessionId = batch.sessionIds[batch.nextIndex++];
    batch.active++;
    activeCodexDiskReloadWorkers++;
    void runCodexDiskReloadTask(sessionId).then(result => {
      batch.applied++;
      if (result.partial) batch.partial++;
      if (!result.refreshed) batch.refreshFailed = true;
    }).catch(error => {
      batch.failed++;
      batch.firstFailure ??= error instanceof CodexDiskReloadFailure ? error.message : "重载任务未能确认完成。";
      batch.stopped = true;
      if (batch.active > 1 && !batch.failureReported) {
        batch.failureReported = true;
        reportCodexDiskReloadNotice(batch.id, batch.sessionIds[0], "部分完成", "warning",
          `Codex 会话磁盘重载遇到问题：${batch.firstFailure}；已停止启动剩余项目，已启动任务仍会继续处理。`);
      }
    }).finally(() => {
      batch.active--;
      activeCodexDiskReloadWorkers--;
      void finishCodexDiskReloadBatch(batch);
      pumpCodexDiskReloadBatches();
    });
  }
}
function enqueueCodexDiskReload(ids: string[], refreshList?: () => void | Promise<void>): void {
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => typeof id !== "string" || !id.trim() || !id.startsWith("codex:")) || new Set(ids).size !== ids.length) {
    throw new Error("请选择有效的 Codex 会话。");
  }
  if (ids.some(id => reservedCodexDiskReloadSessions.has(id))) throw new Error("所选 Codex 会话已有磁盘重载任务正在处理。");
  const id = `codex-reload-batch-${Date.now()}-${++nextCodexDiskReloadBatch}`;
  const batch: CodexDiskReloadBatch = { id, sessionIds: ids.slice(), nextIndex: 0, active: 0, applied: 0, partial: 0, failed: 0, firstFailure: null, failureReported: false, stopped: false, refreshFailed: false, finalizing: false, refreshList };
  for (const sessionId of batch.sessionIds) reservedCodexDiskReloadSessions.add(sessionId);
  codexDiskReloadBatches.push(batch);
  const message = ids.length === 1
    ? "Codex 会话磁盘重载已加入后台队列；完成或失败后会通知。"
    : `已将 ${ids.length} 个 Codex 会话加入磁盘重载队列；完成或失败后会通知。`;
  reportCodexDiskReloadNotice(id, ids[0], "已排队", "info", message);
  pumpCodexDiskReloadBatches();
}
const fingerprint = (sid: string) => catalog.get(sid) ?? "";
export function markSessionResidentFresh(sid: string): void {
  confirmed.delete(sid);
  confirmed.set(sid, { epoch: getSessionEpoch(sid), fingerprint: fingerprint(sid), at: Date.now() });
  while (confirmed.size > 64) confirmed.delete(confirmed.keys().next().value!);
  failures.delete(sid);
}
export function isSessionResidentFresh(sid: string): boolean {
  const record = confirmed.get(sid);
  return Boolean(record && record.epoch === getSessionEpoch(sid) && record.fingerprint === fingerprint(sid)
    && getSessionViewSnapshot(sid, false)
    && (getSessionViewSnapshot(sid, false)?.livePreview || getSessionWireBaseline(sid, false)?.data));
}
export async function waitForSessionPreload(sid: string): Promise<void> { await flights.get(sid); }

export function cancelBackgroundSessionPreload(sid: string): void {
  backgroundReads.get(sid)?.abort();
}

async function preload(sid: string, explicit = false, callerSignal?: AbortSignal): Promise<boolean> {
  if (explicit && sid === selected) return false;
  const epoch = getSessionEpoch(sid), owner = generation, sourceFingerprint = fingerprint(sid);
  let baseline = getSessionWireBaseline(sid, false);
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(buildSessionSyncUrl({ sessionId: sid, baseRevision: baseline?.revision, force: explicit, treeFormat: "summary" }), { signal: callerSignal ? AbortSignal.any([callerSignal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) });
    if (callerSignal?.aborted || owner !== generation || !isEpochFresh(sid, epoch) || sourceFingerprint !== fingerprint(sid) || !isSessionMemoryCacheEnabled() || (explicit && sid === selected)) return false;
    if (response.status === 404) { deleteSessionViewSnapshot(sid); confirmed.delete(sid); return false; }
    if (response.status === 401 || response.status === 403) { clearSessionViewCache(); resetSessionPreloads(); return false; }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (callerSignal?.aborted || owner !== generation || !isEpochFresh(sid, epoch) || sourceFingerprint !== fingerprint(sid) || !isSessionMemoryCacheEnabled() || (explicit && sid === selected)) return false;
    const result = reconcileSyncResponse({ sessionId: sid, status: response.status, payload, wireBaseline: baseline });
    if (result.action === "invalid_delta" && attempt === 0) { baseline = null; continue; }
    const data = result.action === "unchanged" ? baseline?.data
      : result.action === "delta" || result.action === "reset" || result.action === "legacy" ? result.data : null;
    if (!data || data.treeFormat !== "summary") throw new Error("Uncertified preload response");
    if (result.action !== "unchanged" && "newWireBaseline" in result && result.newWireBaseline) setSessionWireBaseline(result.newWireBaseline);
    if (!data.snapshotRevision && baseline) deleteSessionWireBaseline(sid);
    const wider = getSessionViewSnapshot(sid, false);
    // Preserve paged-in history if its suffix still matches the exact new tail.
    const preserve = data.snapshotRevision && wider && viewMatchesBaseline({ sessionId: sid, revision: data.snapshotRevision ?? "", messages: data.context.messages, entryIds: data.context.entryIds, savedAt: Date.now() }, wider.messages, wider.entryIds);
    setSessionViewSnapshot(preserve ? { ...wider, summaryTree: data.tree, stats: data.stats, totalActiveMs: data.totalActiveMs }
      : { sessionId: sid, revision: data.snapshotRevision ?? null, livePreview: !data.snapshotRevision, ...(!data.snapshotRevision ? { data } : {}), messages: data.context.messages, entryIds: data.context.entryIds,
          leafId: data.leafId, oldestEntryId: data.context.oldestEntryId, hasMore: data.context.hasMore,
          summaryTree: data.tree, thinkingLevel: data.context.thinkingLevel, model: data.context.model,
          stats: data.stats, totalActiveMs: data.totalActiveMs, loadedEntryIds: data.context.entryIds });
    const item = status.get(sid);
    setSessionViewCachePriority(sid, item?.hasAttention ? "attention" : item?.isRunning ? "running" : item?.isCompleted && item.isUnread ? "completed-unread" : "normal");
    markSessionResidentFresh(sid);
    return true;
  }
  return false;
}
async function reloadWithoutCache(sid: string): Promise<boolean> {
  if (sid === selected || isSessionMemoryCacheEnabled()) return false;
  const epoch = getSessionEpoch(sid), owner = generation, sourceFingerprint = fingerprint(sid);
  const response = await fetch(buildSessionSyncUrl({ sessionId: sid, force: true, syncEnabled: false, treeFormat: "summary" }), { signal: AbortSignal.timeout(15_000), cache: "no-store" });
  if (!response.ok) return false;
  const payload = await response.json();
  if (sid === selected || owner !== generation || !isEpochFresh(sid, epoch) || sourceFingerprint !== fingerprint(sid) || isSessionMemoryCacheEnabled()) return false;
  const result = reconcileSyncResponse({ sessionId: sid, status: response.status, payload, wireBaseline: null });
  const data = result.action === "delta" || result.action === "reset" || result.action === "legacy" ? result.data : null;
  // With caching disabled, the forced server read itself is the receipt; do not
  // populate a memory cache that the user has explicitly turned off.
  return Boolean(data && data.treeFormat === "summary");
}
function needsPreload(sid: string): boolean {
  if (sid === selected || flights.has(sid) || (failures.get(sid) ?? 0) > Date.now()) return false;
  if (!isSessionResidentFresh(sid)) return true;
  const item = status.get(sid), record = confirmed.get(sid)!;
  return Boolean((item?.isRunning || item?.hasAttention || item?.refresh) && Date.now() - record.at >= 10_000);
}
function pump(): void {
  if (!isSessionMemoryCacheEnabled()) { queue = []; return; }
  while (workers < 2 && queue.length) {
    const sid = queue.shift()!;
    if (!needsPreload(sid)) continue;
    workers++;
    const controller = new AbortController();
    backgroundReads.set(sid, controller);
    const flight = preload(sid, false, controller.signal).then(() => {}).catch(() => {
      if (!controller.signal.aborted) failures.set(sid, Date.now() + 10_000);
    }).finally(() => {
      if (backgroundReads.get(sid) === controller) backgroundReads.delete(sid);
      workers--; if (flights.get(sid) === flight) flights.delete(sid); pump();
    });
    flights.set(sid, flight);
  }
}
let idlePumpTimer: ReturnType<typeof setTimeout> | null = null;
function schedule(): void {
  const order = getSessionViewCacheOrder();
  const ids = new Set([...order, ...status.keys()]);
  const inputs = [...ids].map(sessionId => {
    const item = status.get(sessionId);
    return { sessionId, attentionPending: Boolean(item?.hasAttention), running: Boolean(item?.isRunning),
      completedUnread: Boolean(item?.isCompleted && item?.isUnread), recentlyAccessed: order.includes(sessionId),
      recencyRank: order.indexOf(sessionId) < 0 ? Number.MAX_SAFE_INTEGER : order.indexOf(sessionId) };
  });
  const plan = planSessionPreloads(inputs, { activeSessionId: selected });
  const ranks = new Map(plan.map(item => [item.sessionId, item.priority]));
  for (const item of inputs) setSessionViewCachePriority(item.sessionId, ranks.get(item.sessionId) ?? "normal");
  queue = plan.map(item => item.sessionId).filter(needsPreload);
  // In real browsers, defer background speculative reads past F5 initial hydration/idle.
  if (typeof document !== "undefined" && typeof document.createElement === "function" && typeof window !== "undefined") {
    if (idlePumpTimer !== null) return;
    idlePumpTimer = setTimeout(() => {
      idlePumpTimer = null;
      pump();
    }, 1500);
    return;
  }
  pump();
}
export function updateSessionPreloadCatalog(sessions: SessionInfo[], running: Set<string>, unread: Set<string>, activeSessionId: string | null): void {
  selected = activeSessionId;
  setSessionViewCacheActiveSession(selected);
  const live = new Set(sessions.map(item => item.id));
  for (const sid of catalog.keys()) if (!live.has(sid)) { catalog.delete(sid); status.delete(sid); confirmed.delete(sid); deleteSessionViewSnapshot(sid); }
  for (const item of sessions) {
    // Index rows already carry the actual file mtime. Filling in messageCount
    // is metadata hydration, not a history mutation. Use stable source identity
    // from both index and detailed rows to avoid a false cache miss on open.
    catalog.set(item.id, `${item.path}:${item.modified}`);
    const previous = status.get(item.id);
    status.set(item.id, { ...previous, sessionId: item.id, isRunning: running.has(item.id), isUnread: unread.has(item.id),
      isCompleted: running.has(item.id) ? false : Boolean(previous?.isCompleted || previous?.isRunning) });
  }
  schedule();
}
export function registerSessionPreloadBridge(): () => void {
  const target = window as unknown as {
    __PI_WEB_RELOAD_SESSION__?: (sid: string, showLoading: boolean, includeState: boolean, options: { force: boolean }) => unknown;
    __PI_WEB_SESSION_PRELOAD__?: {
      scheduleCandidates: (items: Candidate[], options?: { activeSessionId?: string | null }) => void;
      reloadSelected: (ids: string[]) => Promise<{confirmed: string[]; failed: string | null; remaining: string[]}>;
    };
  };
  const bridge = {
    async reloadSelected(ids: string[]) {
      if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => typeof id !== "string" || !id.trim()) || new Set(ids).size !== ids.length) throw new Error("请选择有效的会话");
      const confirmed: string[] = [];
      for (let index = 0; index < ids.length; index++) {
        const sid = ids[index];
        let success = false;
        try {
          if (sid === selected) {
            const result = await target.__PI_WEB_RELOAD_SESSION__?.(sid, false, true, { force: true });
            success = selected === sid && !!result && typeof result === "object" && typeof (result as {running?: unknown}).running === "boolean";
          } else {
            // Another action or scheduled preload may start while this call
            // is waiting. Recheck before claiming the per-session read owner.
            for (let waits = 0; waits < 2 && flights.has(sid); waits++) await flights.get(sid);
            if (!flights.has(sid) && sid !== selected) {
              const operation = (isSessionMemoryCacheEnabled() ? preload(sid, true) : reloadWithoutCache(sid)).catch(() => false);
              const flight = operation.then(() => {}).finally(() => { if (flights.get(sid) === flight) flights.delete(sid); });
              flights.set(sid, flight);
              success = await operation;
            }
          }
        } catch { success = false; }
        if (!success) return { confirmed, failed: sid, remaining: ids.slice(index + 1) };
        confirmed.push(sid);
      }
      return { confirmed, failed: null, remaining: [] };
    },
    startCodexDiskReload(ids: string[], refreshList?: () => void | Promise<void>) {
      enqueueCodexDiskReload(ids, refreshList);
    },
    scheduleCandidates(items: Candidate[], options?: { activeSessionId?: string | null }) {
    if (options?.activeSessionId !== undefined) selected = options.activeSessionId;
    for (const item of items) {
      const previous = status.get(item.sessionId);
      status.set(item.sessionId, { ...previous, ...item, isCompleted: item.isCompleted ?? previous?.isCompleted, isUnread: item.isUnread ?? previous?.isUnread });
    }
    schedule();
  } };
  target.__PI_WEB_SESSION_PRELOAD__ = bridge;
  const reset = () => { resetSessionPreloads(); schedule(); };
  window.addEventListener("pi:session-cache-change", reset);
  return () => { if (target.__PI_WEB_SESSION_PRELOAD__ === bridge) delete target.__PI_WEB_SESSION_PRELOAD__; window.removeEventListener("pi:session-cache-change", reset); resetSessionPreloads(); };
}
export function resetSessionPreloads(): void { generation++; queue = []; if (idlePumpTimer !== null) { clearTimeout(idlePumpTimer); idlePumpTimer = null; } for (const controller of backgroundReads.values()) controller.abort(); confirmed.clear(); failures.clear(); }
export function resetSessionPreloadStateForTests(): void { resetSessionPreloads(); catalog.clear(); status.clear(); selected = null; }
