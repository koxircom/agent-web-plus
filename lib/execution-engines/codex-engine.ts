import { hasExactPersistedUserEvidence } from "../codex-persisted-delivery";
import { rustFixtureForId, isRustFixtureRoot, acceptsRustFixtureCapability } from "../codex-rust-fixture";
import { permitsSyntheticCodexDelete } from "../codex-synthetic-delete-safety";
import { readCodexCompletionRows, type CodexCompletionRows } from "./codex-completion-status";
import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { codexConnectionIdentity, codexThreadId, readCodexConnectionServiceSnapshot, readValidatedLegacyCodexSource } from "../execution-engine-settings";
import { codexBridgeConnectionIdentity, CodexBridgeError, codexBridgeJson, codexBridgeRequest } from "./codex-bridge-client";
import { decodeCodexSessionId, encodeCodexSessionId, encodeLegacyCodexSessionId, isNativeCodexSessionId, LEGACY_CONNECTION_ID, NATIVE_CODEX_CONNECTION_ID } from "../codex-connection-session-id";
import { isNativeCodexPreferred } from "./codex-native-settings";
import {
  createNativeCodexSession,
  deleteNativeCodexSession,
  getNativeCodexRuntime,
  hasNativeCodexPersistedRequest,
  listNativeCodexSessions,
  nativeCodexArchiveSession,
  nativeCodexModels,
  nativeCodexNavigationIndex,
  nativeCodexRunningStatus,
  nativeCodexSessionMembership,
  nativeCodexSessionPage,
  readNativeCodexSession,
  renameNativeCodexSession,
  searchNativeCodexSessions,
} from "./codex-native-engine";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { assistantText, codexComposerStatuses, codexRuntimeVerified, projectCodexPage, projectCodexPendingRequests, projectCodexUsage, projectCodexRow, projectCodexSession, type CodexMeta, type CodexPage, type CodexRow, type CodexRequest } from "./codex-projection";
import type { AgentEventLike } from "../agent-event-wire";
import type { AgentMessage, SessionInfo } from "../types";
import { acceptPromptDelivery, markPromptDeliveryUnconfirmed, cancelPromptDelivery, commitPromptDelivery, recallPromptDelivery, getNativePromptAttempt, getClientPromptAttempt, getPromptReceipt, validPromptRequestId } from "../prompt-delivery";
import { effortToThinkingLevel, resolveCodexCatalogThinking, thinkingLevelToEffort, type CodexRawCatalogModel } from "./codex-thinking-catalog";

type CodexConnectionContext = { connectionId?: string; identity: string; cacheKey: string };

async function codexConnectionContext(connectionId?: string): Promise<CodexConnectionContext> {
  const selected = connectionId && connectionId !== LEGACY_CONNECTION_ID ? connectionId : undefined;
  const identity = selected ? await codexBridgeConnectionIdentity(selected) : await codexConnectionIdentity();
  return { connectionId: selected, identity, cacheKey: selected ? selected + ":" + identity : identity };
}
async function codexSessionContext(id: string): Promise<CodexConnectionContext> {
  const decoded = decodeCodexSessionId(id);
  return codexConnectionContext(decoded.connectionId);
}
function codexSessionPublicId(threadId: string, source: CodexConnectionContext) {
  return source.connectionId ? encodeCodexSessionId(source.connectionId, threadId) : encodeLegacyCodexSessionId(threadId);
}
function codexBridgeOptions(source: CodexConnectionContext, extra: { signal?: AbortSignal; timeout?: number } = {}) {
  return { connectionIdentity: source.identity, ...(source.connectionId ? { connectionId: source.connectionId } : {}), ...extra };
}
async function assertCurrentCodexSource(source: CodexConnectionContext) {
  if ((await codexConnectionContext(source.connectionId)).identity !== source.identity) {
    throw new CodexBridgeError("Codex 连接配置已改变，请重新打开会话", 409, "codex_session_refresh");
  }
}

type CodexDiskReloadOperation = "start" | "status" | "cancel" | "apply";
const CODEX_DISK_RELOAD_STATUSES = ["pending", "complete", "cancelled", "failed", "applying", "applied"] as const;
type CodexDiskReloadStatus = typeof CODEX_DISK_RELOAD_STATUSES[number];
type CodexDiskReloadReceipt = { applied: true; partial: boolean };
const CODEX_DISK_RELOAD_TASK_ID = /^[A-Za-z0-9_-]{10,128}$/;
const CODEX_DISK_RELOAD_FINGERPRINT = /^[a-f0-9]{64}$/;
const CODEX_DISK_RELOAD_FAILURE = "Codex 磁盘重载未完成，请检查任务状态后重试";

function codexDiskReloadSourceFingerprint(source: CodexConnectionContext): string {
  return createHash("sha256")
    .update("pi-web:codex-disk-reload:v1\0")
    .update(source.connectionId ?? LEGACY_CONNECTION_ID)
    .update("\0")
    .update(source.identity)
    .digest("hex");
}

function safeCodexDiskReloadError(value: unknown, source: CodexConnectionContext, threadId: string, fingerprint: string): string {
  if (typeof value !== "string") return CODEX_DISK_RELOAD_FAILURE;
  const message = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  const exposesIdentity = [source.identity, fingerprint, source.connectionId, threadId]
    .some((identity) => Boolean(identity && message.includes(identity)));
  const exposesSecret = /https?:\/\/|\b[a-f0-9]{64}\b|\bcc_[0-9a-f-]{36}\b|\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b|\b[A-Za-z0-9_./+=-]{24,}\b|\b(password|passwd|token|cookie|authorization|credential|secret)\b/i.test(message);
  if (!message || message.length > 280 || !/[\u3400-\u9fff]/.test(message) || exposesIdentity || exposesSecret) {
    return CODEX_DISK_RELOAD_FAILURE;
  }
  return message;
}

function projectCodexDiskReloadResponse(
  value: unknown,
  operation: CodexDiskReloadOperation,
  threadId: string,
  source: CodexConnectionContext,
  fingerprint: string,
  requestedTaskId?: string,
): { taskId: string | null; status: CodexDiskReloadStatus; error?: string; receipt?: CodexDiskReloadReceipt; sourceFingerprint?: string } {
  const malformed = () => new CodexBridgeError("Codex 磁盘重载响应格式异常", 502, "codex_malformed_response");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw malformed();
  const row = value as Record<string, unknown>;
  if (row.threadId !== threadId || typeof row.status !== "string"
      || !CODEX_DISK_RELOAD_STATUSES.includes(row.status as CodexDiskReloadStatus)) throw malformed();
  const status = row.status as CodexDiskReloadStatus;
  if (operation === "start" && !["pending", "complete", "failed"].includes(status)) throw malformed();
  if (operation === "apply" && status !== "applied" && status !== "failed" && status !== "applying") throw malformed();
  let taskId: string | null;
  if (operation === "start") {
    if (status === "failed") {
      if (row.taskId !== null) throw malformed();
      taskId = null;
    } else {
      if (typeof row.taskId !== "string" || !CODEX_DISK_RELOAD_TASK_ID.test(row.taskId)) throw malformed();
      taskId = row.taskId;
    }
  } else {
    if (!requestedTaskId || row.taskId !== requestedTaskId) throw malformed();
    taskId = requestedTaskId;
  }
  if (row.error !== undefined && ((status !== "failed" && status !== "cancelled") || typeof row.error !== "string")) throw malformed();
  const error = status === "failed" || status === "cancelled"
    ? safeCodexDiskReloadError(row.error, source, threadId, fingerprint)
    : undefined;
  let receipt: CodexDiskReloadReceipt | undefined;
  if (row.receipt !== undefined) {
    if (!row.receipt || typeof row.receipt !== "object" || Array.isArray(row.receipt)) throw malformed();
    const candidate = row.receipt as Record<string, unknown>;
    if (Object.keys(candidate).some((key) => key !== "applied" && key !== "partial")
        || candidate.applied !== true || typeof candidate.partial !== "boolean" || status !== "applied") throw malformed();
    receipt = { applied: true, partial: candidate.partial };
  }
  if (status === "applied" && !receipt) throw malformed();
  return {
    taskId,
    status,
    ...(error ? { error } : {}),
    ...(receipt ? { receipt } : {}),
    sourceFingerprint: fingerprint,
  };
}

export async function codexDiskReload(
  id: string,
  input: { operation: CodexDiskReloadOperation; taskId?: string; sourceFingerprint?: string },
  signal?: AbortSignal,
) {
  const decoded = decodeCodexSessionId(id);
  const source = await codexSessionContext(id);
  const fingerprint = codexDiskReloadSourceFingerprint(source);
  if (input.operation !== "start" && input.operation !== "status" && input.operation !== "cancel" && input.operation !== "apply") {
    throw new CodexBridgeError("磁盘重载操作无效", 400, "codex_invalid_request", false, false);
  }
  if (input.sourceFingerprint !== undefined && (typeof input.sourceFingerprint !== "string"
      || !CODEX_DISK_RELOAD_FINGERPRINT.test(input.sourceFingerprint))) {
    throw new CodexBridgeError("磁盘重载来源指纹格式不正确", 400, "codex_invalid_request", false, false);
  }
  if (input.operation === "start") {
    if (input.taskId !== undefined) throw new CodexBridgeError("启动操作不能包含任务标识", 400, "codex_invalid_request", false, false);
  } else if (typeof input.taskId !== "string" || !CODEX_DISK_RELOAD_TASK_ID.test(input.taskId)) {
    throw new CodexBridgeError("磁盘重载任务标识格式不正确", 400, "codex_invalid_request", false, false);
  }
  if (input.operation !== "start" && input.sourceFingerprint !== fingerprint) {
    throw new CodexBridgeError("Codex 会话来源已变化，请重新开始磁盘重载", 409, "codex_session_refresh", false, false);
  }
  if (input.operation === "start" && input.sourceFingerprint !== undefined && input.sourceFingerprint !== fingerprint) {
    throw new CodexBridgeError("Codex 会话来源已变化，请重新开始磁盘重载", 409, "codex_session_refresh", false, false);
  }

  const body = { operation: input.operation, ...(input.operation === "start" ? {} : { taskId: input.taskId }) };
  await assertCurrentCodexSource(source);
  let result: unknown;
  try {
    result = await codexBridgeJson(`/api/sessions/${decoded.threadId}/disk-reload`, body, codexBridgeOptions(source, { signal }));
  } finally {
    await assertCurrentCodexSource(source);
  }
  return projectCodexDiskReloadResponse(result, input.operation, decoded.threadId, source, fingerprint, input.taskId);
}

export async function codexProjects(connectionId?: string): Promise<{ key: string; name: string; cwd: string }[]> {
  if (await isNativeCodexPreferred(connectionId)) {
    const roots: { key: string; name: string; cwd: string }[] = [];
    const workspaceRoot = "/workspace";
    if (existsSync(workspaceRoot)) {
      try {
        for (const entry of readdirSync(workspaceRoot, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
          const full = join(workspaceRoot, entry.name);
          roots.push({ key: `local:${full}`, name: entry.name, cwd: full });
        }
      } catch {
        // Ignore unreadable workspace root
      }
      if (roots.length === 0) roots.push({ key: `local:${workspaceRoot}`, name: "workspace", cwd: workspaceRoot });
    } else {
      const home = homedir();
      roots.push({ key: `local:${home}`, name: basename(home) || "home", cwd: home });
    }
    return roots;
  }
  const source = await codexConnectionContext(connectionId);
  const result = await codexBridgeJson("/api/projects", undefined, codexBridgeOptions(source));
  if (!Array.isArray(result.projects)) throw new Error("Codex 服务工作区格式不正确");
  await assertCurrentCodexSource(source);
  return result.projects;
}
const catalogKey = Symbol.for("pi-web.codex-catalog");
type CatalogRow = {
  id: string;
  recency?: number;
  updatedAt?: number;
  title: string;
  cwd: string;
  projectKey?: string;
  projectRoot?: string;
  pinned?: boolean;
  archived?: boolean | 0 | 1;
  unread?: boolean;
  nativeMetadata?: { desktopShared: boolean; pinningSupported: boolean };
  titleNaming?: SessionInfo["titleNaming"];
};
type CatalogCache = { identity: string; version: number; loadedAt: number; rows: CatalogRow[]; complete: boolean };
const catalogGlobals = globalThis as unknown as Record<symbol, CatalogCache | Map<string, CatalogCache> | undefined>;
function catalogCacheBySource(): Map<string, CatalogCache> {
  const old = catalogGlobals[catalogKey];
  if (old instanceof Map) return old;
  // Migrate an existing in-process single-source cache on hot reload.
  const values = new Map<string, CatalogCache>();
  if (old?.identity) values.set(old.identity, old);
  catalogGlobals[catalogKey] = values;
  return values;
}
export function readCodexCatalogCache(identity: string, maxAgeMs: number, now = Date.now()): CatalogCache | undefined {
  const values = catalogCacheBySource();
  const cached = values.get(identity);
  if (!cached || now - cached.loadedAt >= maxAgeMs) return undefined;
  values.delete(identity); values.set(identity, cached);
  return cached;
}
export function rememberCodexCatalogCache(value: CatalogCache): void {
  const values = catalogCacheBySource();
  values.delete(value.identity); values.set(value.identity, value);
  while (values.size > 64) values.delete(values.keys().next().value!);
}
export function invalidateCodexCatalogCache(identity: string): void {
  const old = catalogGlobals[catalogKey];
  if (!old) return;
  if (!(old instanceof Map)) {
    if (old.identity === identity) catalogGlobals[catalogKey] = undefined;
    return;
  }
  old.delete(identity);
  if (!old.size) catalogGlobals[catalogKey] = undefined;
}
type SharedFlight<T> = { promise: Promise<T>; controller: AbortController; waiters: number; settled: boolean };
function sharedFlight<T>(flights: Map<string, SharedFlight<T>>, key: string, work: (signal: AbortSignal) => Promise<T>) {
  let flight = flights.get(key);
  if (flight?.controller.signal.aborted && !flight.settled) {
    if (flights.get(key) === flight) flights.delete(key);
    flight = undefined;
  }
  if (!flight) {
    const controller = new AbortController();
    flight = { promise: Promise.resolve().then(() => work(controller.signal)), controller, waiters: 0, settled: false };
    const current = flight;
    flight.promise = flight.promise.finally(() => {
      current.settled = true;
      if (flights.get(key) === current) flights.delete(key);
    });
    flights.set(key, flight);
    void flight.promise.catch(() => {});
  }
  return flight;
}
function joinFlight<T>(flight: SharedFlight<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    if (!flight.waiters && !flight.settled) flight.controller.abort(signal.reason);
    return Promise.reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
  }
  flight.waiters++;
  return new Promise<T>((resolve, reject) => {
    let finished = false;
    const finish = (accept: boolean, value: unknown) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", onAbort);
      if (accept) resolve(value as T);
      else reject(value);
    };
    const onAbort = () => finish(false, signal?.reason ?? new DOMException("The operation was aborted", "AbortError"));
    signal?.addEventListener("abort", onAbort, { once: true });
    flight.promise.then(value => finish(true, value), error => finish(false, error));
    if (signal?.aborted) onAbort();
  }).finally(() => {
    flight.waiters--;
    if (!flight.waiters && !flight.settled) flight.controller.abort();
  });
}
const catalogFlightsKey = Symbol.for("pi-web.codex-catalog-flights");
const statusFlightsKey = Symbol.for("pi-web.codex-status-flights");
const flightGlobals = globalThis as unknown as Record<symbol, unknown>;
const catalogFlights = (flightGlobals[catalogFlightsKey] ||= new Map()) as Map<string, SharedFlight<CatalogCache>>;
const statusFlights = (flightGlobals[statusFlightsKey] ||= new Map()) as Map<string, SharedFlight<Awaited<ReturnType<typeof buildCodexRunningStatus>>>>;

const CODEX_STATUS_CATALOG_TTL_MS = 2_500;
const CODEX_SEARCH_MAX_SESSIONS = 200;
const CODEX_SEARCH_PAGE_SIZE = 100;
const CODEX_SEARCH_PAGE_WINDOW = CODEX_SEARCH_MAX_SESSIONS + CODEX_SEARCH_PAGE_SIZE;
const CODEX_SEARCH_MAX_RESULTS = 100;
const CODEX_SEARCH_TIME_BUDGET_MS = 4_000;

function codexSearchTimestamp(row: CatalogRow): number | null {
  if (typeof row.recency === "number" && Number.isFinite(row.recency) && row.recency > 0) return row.recency;
  if (typeof row.updatedAt === "number" && Number.isFinite(row.updatedAt) && row.updatedAt > 0) return row.updatedAt * 1000;
  return null;
}

export function sortCodexSearchRows(rows: readonly CatalogRow[]): CatalogRow[] {
  return rows.map((row, index) => ({ row, index, timestamp: codexSearchTimestamp(row) }))
    .sort((a, b) => {
      if (a.timestamp === null) return b.timestamp === null ? a.index - b.index : 1;
      if (b.timestamp === null) return -1;
      return b.timestamp - a.timestamp || a.index - b.index;
    })
    .map(({ row }) => row);
}

type CodexSearchCatalogPage = { sessions?: unknown; unavailableHosts?: unknown };
type CodexSearchPageFetcher = (offset: number, signal: AbortSignal, timeoutMs: number) => Promise<CodexSearchCatalogPage>;

function isCodexCatalogRow(row: unknown): row is CatalogRow {
  if (!row || typeof row !== "object") return false;
  const candidate = row as Partial<CatalogRow>;
  return typeof candidate.id === "string" && Boolean(candidate.id.trim())
    && typeof candidate.title === "string" && typeof candidate.cwd === "string";
}

export async function loadRecentCodexSearchRows(
  identity: string,
  signal: AbortSignal,
  deadline: number,
  fetchPage?: CodexSearchPageFetcher,
  connectionId?: string,
): Promise<{ rows: CatalogRow[]; truncated: boolean }> {
  const rowsById = new Map<string, CatalogRow>();
  let truncated = false;
  for (let offset = 0; offset < CODEX_SEARCH_PAGE_WINDOW; offset += CODEX_SEARCH_PAGE_SIZE) {
    if (signal.aborted || Date.now() >= deadline) {
      truncated = true;
      break;
    }
    try {
      const pageResponse = fetchPage
      ? await fetchPage(offset, signal, Math.max(1, Math.min(1_000, deadline - Date.now())))
      : await codexBridgeJson(`/api/sessions?offset=${offset}`, undefined, {
          connectionIdentity: identity, ...(connectionId ? { connectionId } : {}), signal,
          timeout: Math.max(1, Math.min(1_000, deadline - Date.now())),
        });
      if (!Array.isArray(pageResponse.sessions)) {
        if (!rowsById.size) throw new CodexBridgeError("Codex 执行端返回格式异常，缺少会话列表数组", 502, "codex_malformed_response");
        truncated = true;
        break;
      }
      if (Array.isArray(pageResponse.unavailableHosts) && pageResponse.unavailableHosts.length > 0) truncated = true;
      const page = pageResponse.sessions as unknown[];
      const validRows = page.filter(isCodexCatalogRow).slice(0, CODEX_SEARCH_PAGE_SIZE);
      if (validRows.length !== page.length) truncated = true;
      for (const row of validRows) {
        const previous = rowsById.get(row.id);
        if (!previous) {
          rowsById.set(row.id, row);
          continue;
        }
        // Offset pages can overlap while the connector catalog changes. Keep
        // one row per session key and prefer the newest observed metadata.
        truncated = true;
        const previousTimestamp = codexSearchTimestamp(previous);
        const currentTimestamp = codexSearchTimestamp(row);
        if (currentTimestamp !== null && (previousTimestamp === null || currentTimestamp > previousTimestamp)) {
          rowsById.set(row.id, row);
        }
      }
      if (page.length < CODEX_SEARCH_PAGE_SIZE) break;
      if (offset + CODEX_SEARCH_PAGE_SIZE >= CODEX_SEARCH_PAGE_WINDOW) truncated = true;
    } catch (error) {
      if (signal.aborted || Date.now() >= deadline || rowsById.size > 0) {
        truncated = true;
        break;
      }
      throw error;
    }
  }
  const ordered = sortCodexSearchRows([...rowsById.values()]);
  if (ordered.length > CODEX_SEARCH_MAX_SESSIONS || ordered.some(row => codexSearchTimestamp(row) === null)) truncated = true;
  return { rows: ordered.slice(0, CODEX_SEARCH_MAX_SESSIONS), truncated };
}

function catalogVersion(rows: CatalogRow[]) {
  const entries = rows.map(row => [row.id, row.title, row.cwd, row.projectKey ?? null, row.projectRoot ?? null, row.recency ?? null, row.updatedAt ?? null, row.pinned ?? null, row.archived ?? null, row.unread ?? null, row.titleNaming ?? null]);
  return Number.parseInt(createHash("sha256").update(JSON.stringify(entries)).digest("hex").slice(0, 12), 16);
}
function mapCodexSession(row: CatalogRow, source: CodexConnectionContext): SessionInfo {
  const session = projectCodexSession(row);
  session.id = codexSessionPublicId(row.id, source);
  session.path = session.id;
  if (row.pinned !== undefined) session.pinned = row.pinned;
  if (row.archived === true || row.archived === 1) session.archived = true;
  else if (row.archived === false || row.archived === 0) session.archived = false;
  if (typeof row.unread === "boolean") session.unread = row.unread;
  if (row.nativeMetadata !== undefined) session.nativeMetadata = row.nativeMetadata;
  if (row.titleNaming !== undefined) session.titleNaming = row.titleNaming;
  return session;
}
async function loadCodexCatalog(source: CodexConnectionContext, signal?: AbortSignal, maxAgeMs = 0, force = false): Promise<CatalogCache> {
  const identity = source.cacheKey;
  if (force) {
    const olderFlight = catalogFlights.get(identity);
    if (olderFlight && !olderFlight.controller.signal.aborted) {
      // Even an earlier forced read may already have captured pre-boundary
      // metadata. Finish that generation, then coalesce one fresh read.
      await joinFlight(olderFlight, signal).catch(() => {});
    }
    if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
    const freshFlight = catalogFlights.get(identity);
    if (freshFlight && !freshFlight.controller.signal.aborted && freshFlight !== olderFlight) {
      return joinFlight(freshFlight, signal);
    }
  } else {
    const pending = catalogFlights.get(identity);
    if (pending && !pending.controller.signal.aborted) return joinFlight(pending, signal);
    const cached = readCodexCatalogCache(identity, maxAgeMs);
    if (cached) return cached;
  }
  const flight: SharedFlight<CatalogCache> = sharedFlight(catalogFlights, identity, async flightSignal => {
    const rows: CatalogRow[] = [];
    const seenIds = new Set<string>();
    let complete = false;
    for (let offset = 0; offset < 5000; offset += 100) {
      const page = (await codexBridgeJson(`/api/sessions?offset=${offset}`, undefined, codexBridgeOptions(source, { signal: flightSignal }))).sessions;
      for (const row of page) {
        if (seenIds.has(row.id)) continue;
        seenIds.add(row.id);
        rows.push(row);
      }
      if (page.length < 100) { complete = true; break; }
    }
    await assertCurrentCodexSource(source);
    if (flightSignal.aborted || catalogFlights.get(identity) !== flight) {
      throw flightSignal.reason ?? new DOMException("The operation was aborted", "AbortError");
    }
    const result = { identity, version: catalogVersion(rows), loadedAt: Date.now(), rows, complete };
    rememberCodexCatalogCache(result);
    return result;
  });
  return joinFlight(flight, signal);
}
async function codexActivity(rows: CatalogRow[], source: CodexConnectionContext, signal?: AbortSignal) {
  const activity = [];
  for (let offset = 0; offset < rows.length; offset += 500) {
    const result = await codexBridgeJson("/api/activity", { hosts: { local: rows.slice(offset, offset + 500).map(r => r.id) } },
      codexBridgeOptions(source, { signal }));
    activity.push(...result.sessions);
  }
  return activity;
}

export class CodexStatusRevision {
  private readonly sources = new Map<string, { epoch: string; revision: number; fingerprint: string | null }>();

  update(identity: string, activity: unknown[]) {
    let source = this.sources.get(identity);
    if (!source) source = { epoch: randomUUID(), revision: 0, fingerprint: null };
    // Each immutable connection identity owns its own epoch. Alternating
    // sources must not invalidate one another's otherwise unchanged status.
    this.sources.delete(identity);
    this.sources.set(identity, source);
    while (this.sources.size > 64) this.sources.delete(this.sources.keys().next().value!);
    const fingerprint = JSON.stringify(activity);
    if (fingerprint !== source.fingerprint) {
      source.fingerprint = fingerprint;
      source.revision++;
    }
    return { epoch: source.epoch, revision: source.revision };
  }
}
const statusRevisionKey = Symbol.for("pi-web.codex-status-revision");
const statusGlobals = globalThis as unknown as Record<symbol, CodexStatusRevision | undefined>;
const statusRevision = (statusGlobals[statusRevisionKey] ||= new CodexStatusRevision());

async function buildCodexRunningStatus(source: CodexConnectionContext, signal: AbortSignal) {
  const identity = source.cacheKey;
  const catalog = await loadCodexCatalog(source, signal, CODEX_STATUS_CATALOG_TTL_MS);
  const activity = await codexActivity(catalog.rows, source, signal);
  const pending = await readCodexAttentionRequests(activity.filter(row => row.hasPendingRequests === true
    || (row.hasPendingRequests === undefined && row.status === "active")), source, signal);
  await assertCurrentCodexSource(source);
  const sessions = pending.map(session => ({ sessionId: session.sessionId, pendingRequests: projectCodexPendingRequests(session.requests) }))
    .filter(session => session.pendingRequests.length > 0);
  const unknownReview: CodexCompletionRows = { version: 1, available: false, sessions: [] };
  const review = catalog.complete === true ? await readCodexCompletionRows(
    source.connectionId ?? LEGACY_CONNECTION_ID, catalog.rows.map(row => row.id),
    (connectionId, threads) => codexBridgeJson("/api/completion/snapshot", { source: connectionId, threads }, codexBridgeOptions(source, { signal })),
  ) : unknownReview;
  if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
  await assertCurrentCodexSource(source);
  let sourceRevision: number | undefined;
  if (review.available) {
    try {
      const registry = (await readCodexConnectionServiceSnapshot()).registry;
      const connectionId = source.connectionId ?? LEGACY_CONNECTION_ID;
      const registered = registry.connections.find(item => item.id === connectionId && item.enabled);
      if (registered) {
        if (connectionId === LEGACY_CONNECTION_ID) {
          const checked = await readValidatedLegacyCodexSource(registry.revision);
          if (checked.identity === source.identity) sourceRevision = registry.revision;
        } else {
          sourceRevision = registry.revision;
        }
      }
    } catch { /* Completion may be shown, but cannot be marked viewed without a source revision. */ }
  }
  await assertCurrentCodexSource(source);
  const completionReview = review.available ? { version: 1 as const, available: true,
    ...(sourceRevision === undefined ? {} : { sourceRevision }),
    ...(review.unknownThreads?.length ? { unknownSessionIds: review.unknownThreads.map(id => codexSessionPublicId(id, source)) } : {}),
    sessions: review.sessions.map(row => ({ sessionId: codexSessionPublicId(row.sessionId, source), pendingTurnIds: row.pendingTurnIds }))
  } : unknownReview;
  const nativeUnreadSessionIds = catalog.rows.filter(r => r.unread === true).map(r => codexSessionPublicId(r.id, source));
  const stamp = statusRevision.update(identity, [activity, sessions, completionReview, nativeUnreadSessionIds]);
  return { sessionListVersion: catalog.version,
    runningSessionIds: activity.filter(r => r.status === "active").map(r => codexSessionPublicId(r.id, source)),
    nativeUnreadSessionIds,
    completionNotificationSuppressedSessionIds: [], completionReview,
    statusSnapshot: { version: 1, epoch: stamp.epoch, revision: stamp.revision, executions: activity.map(r => ({ sessionId: codexSessionPublicId(r.id, source), state: r.status === "active" ? "running" : r.status === "idle" ? "idle" : "unknown", runId: "" })) },
    interactionState: { version: 1, sessions } };
}
export async function codexRunningStatus(signal?: AbortSignal, connectionId?: string) {
  if (await isNativeCodexPreferred(connectionId)) {
    return await nativeCodexRunningStatus();
  }
  const source = await codexConnectionContext(connectionId);
  if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
  const flight = sharedFlight(statusFlights, source.cacheKey, flightSignal => buildCodexRunningStatus(source, flightSignal));
  return joinFlight(flight, signal);
}
export type ListCodexSessionsOptions = {
  archived?: boolean;
  offset?: number;
  limit?: number;
  force?: boolean;
  signal?: AbortSignal;
  connectionId?: string;
};
export async function listCodexSessions(options?: ListCodexSessionsOptions | AbortSignal) {
  const signal = options instanceof AbortSignal ? options : options?.signal;
  const isArchived = options && !(options instanceof AbortSignal) && options.archived === true;
  const offset = options && !(options instanceof AbortSignal) ? options.offset : undefined;
  const limit = options && !(options instanceof AbortSignal) ? options.limit : undefined;
  const isForce = options && !(options instanceof AbortSignal) && options.force === true;
  const connectionId = options && !(options instanceof AbortSignal) ? options.connectionId : undefined;
  if (await isNativeCodexPreferred(connectionId)) {
    const listed = await listNativeCodexSessions({ archived: isArchived, force: isForce });
    if (typeof offset === "number" || typeof limit === "number") {
      const start = typeof offset === "number" && offset > 0 ? offset : 0;
      const end = typeof limit === "number" && limit >= 0 ? start + limit : undefined;
      return { ...listed, sessions: listed.sessions.slice(start, end) };
    }
    return listed;
  }
  const source = await codexConnectionContext(connectionId);
  const identity = source.cacheKey;

  if (isArchived) {
    const query = new URLSearchParams({ archived: "true" });
    if (typeof offset === "number") query.set("offset", String(offset));
    if (typeof limit === "number") query.set("limit", String(limit));
    const result = await codexBridgeJson(`/api/sessions?${query.toString()}`, undefined, codexBridgeOptions(source, { signal }));
    if (!result || typeof result !== "object" || !Array.isArray(result.sessions)) {
      throw new CodexBridgeError("Codex 执行端返回格式异常，缺少会话列表数组", 502, "codex_malformed_response");
    }
    if (Array.isArray(result.unavailableHosts) && result.unavailableHosts.length > 0) {
      throw new CodexBridgeError(`Codex 执行端部分或全部节点不可用 (${result.unavailableHosts.join(", ")})`, 503, "codex_unavailable_hosts");
    }
    const rows: CatalogRow[] = result.sessions;
    if (rows.some(row => !row || typeof row !== "object" || typeof row.id !== "string" || !row.id.trim()
      || (row.archived !== true && row.archived !== 1))) {
      throw new CodexBridgeError("Codex 执行端返回的归档会话格式异常", 502, "codex_malformed_response");
    }
    await assertCurrentCodexSource(source);
    return {
      sessions: rows.map(row => mapCodexSession(row, source)),
      sessionListVersion: catalogVersion(rows),
      runningSessionIds: [],
      completionNotificationSuppressedSessionIds: [],
    };
  }

  // The explicit session-list request is the user's refresh action; it always
  // reads the authoritative catalog instead of trusting the status TTL.
  const catalog = await loadCodexCatalog(source, signal, 0, isForce);
  // Query runtime metadata only. Listing never creates or resumes a Codex thread.
  const activity = await codexActivity(catalog.rows, source, signal);
  await assertCurrentCodexSource(source);
  return { sessions: catalog.rows.map(row => mapCodexSession(row, source)), sessionListVersion: catalog.version,
    runningSessionIds: activity.filter(r => r.status === "active").map(r => codexSessionPublicId(r.id, source)), completionNotificationSuppressedSessionIds: [] };
}
/** Metadata-only live attention reads for the server notification owner. */
export async function readCodexAttentionSnapshot(signal: AbortSignal, connectionId?: string) {
  const source = await codexConnectionContext(connectionId);
  const catalog = await loadCodexCatalog(source, signal, CODEX_STATUS_CATALOG_TTL_MS);
  const activity = await codexActivity(catalog.rows, source, signal);
  const sessions = await readCodexAttentionRequests(activity, source, signal);
  await assertCurrentCodexSource(source);
  return sessions;
}
async function readCodexAttentionRequests(
  activity: { id: string; status: string; hasPendingRequests?: boolean }[], source: CodexConnectionContext, signal: AbortSignal | undefined,
) {
  // Async questions can remain pending after their turn has completed.
  const active = activity.filter(row => row.status === "active" || row.hasPendingRequests);
  const sessions: Array<{ sessionId: string; title: string; requests: CodexRequest[] }> = [];
  for (let offset = 0; offset < active.length; offset += 4) {
    const batch = await Promise.all(active.slice(offset, offset + 4).map(async row => {
      const meta: CodexMeta = await codexBridgeJson(`/api/sessions/${row.id}?metadata=1`, undefined,
        codexBridgeOptions(source, { signal }));
      if (row.hasPendingRequests === true && !Array.isArray(meta.requests)) {
        throw new CodexBridgeError("Codex 待处理状态格式异常，请稍后刷新", 502, "codex_malformed_response");
      }
      return { sessionId: codexSessionPublicId(row.id, source), title: meta.title || "未命名会话", requests: meta.requests || [] };
    }));
    sessions.push(...batch);
  }
  return sessions;
}

async function rowTextForSource(id: string, epoch: string, row: CodexRow, source: CodexConnectionContext, signal?: AbortSignal) {
  if (!row.truncated) return row.text;
  let text = "", offset = 0;
  while (text.length < 512000) {
    const query = new URLSearchParams({ key: `${epoch}.${row.key}`, offset: String(offset), version: row.version });
    const detail = await codexBridgeJson(`/api/sessions/${codexThreadId(id)}/detail?${query}`, undefined, codexBridgeOptions(source, { signal }));
    // A concurrent edit invalidates the cursor. Never concatenate different versions.
    if (detail.version !== row.version || detail.offset !== offset) return row.text;
    text += detail.text;
    if (detail.next === null || detail.next === undefined) return text;
    if (detail.next <= offset) throw new Error("Codex 内容分页没有前进");
    offset = detail.next;
  }
  return text + "\n（内容过长，已显示前 512 KB）";
}
export async function rowText(id: string, epoch: string, row: CodexRow, identity?: string, signal?: AbortSignal) {
  if (!row.truncated) return row.text;
  const source = await codexSessionContext(id);
  if (identity && identity !== source.identity) throw new CodexBridgeError("执行端配置已改变，请重新打开会话", 409, "codex_session_refresh");
  return rowTextForSource(id, epoch, row, source, signal);
}
/** Read native membership only from the connection encoded in the session ID. */
export async function codexSessionMembership(id: string, signal?: AbortSignal): Promise<{ sessionId: string; membership: "active" | "archived" | "missing" | "unknown" }> {
  if (isNativeCodexSessionId(id)) return await nativeCodexSessionMembership(id);
  const source = await codexSessionContext(id);
  const threadId = codexThreadId(id);
  const result = await codexBridgeJson(`/api/sessions/${threadId}/membership`, undefined, codexBridgeOptions(source, { signal }));
  if (!result || typeof result !== "object" || result.id !== threadId
      || !["active", "archived", "missing", "unknown"].includes(result.membership)) {
    throw new CodexBridgeError("无法核对 Codex 会话状态", 502, "codex_malformed_response");
  }
  await assertCurrentCodexSource(source);
  return { sessionId: id, membership: result.membership };
}
export async function codexNavigationIndex(id: string, signal?: AbortSignal) {
  if (isNativeCodexSessionId(id)) return await nativeCodexNavigationIndex(id);
  const source = await codexSessionContext(id);
  return codexBridgeJson(`/api/sessions/${codexThreadId(id)}/navigation`, undefined, codexBridgeOptions(source, { signal }));
}
export async function codexSessionPage(id: string, options: { before?: string; limit?: number; identity?: string; timeout?: number; signal?: AbortSignal } = {}): Promise<CodexPage> {
  if (isNativeCodexSessionId(id)) return (await nativeCodexSessionPage(id)) as unknown as CodexPage;
  const source = await codexSessionContext(id);
  return codexSessionPageForSource(id, source, options);
}
async function codexSessionPageForSource(id: string, source: CodexConnectionContext, options: { before?: string; limit?: number; identity?: string; timeout?: number; signal?: AbortSignal }): Promise<CodexPage> {
  if (options.identity && options.identity !== source.identity) throw new CodexBridgeError("执行端配置已改变，请重新打开会话", 409, "codex_session_refresh");
  const bridgeOptions = codexBridgeOptions(source, { timeout: options.timeout, signal: options.signal });
  const query = new URLSearchParams({ limit: String(Math.max(1, Math.min(1000, options.limit || 50))) });
  if (options.before) query.set("before", options.before);
  const base = `/api/sessions/${codexThreadId(id)}`;
  let page = await codexBridgeJson(`${base}/timeline?${query}`, undefined, bridgeOptions) as CodexPage;
  if (options.before && !page.rows.length && page.meta.historyComplete === false) {
    // This explicit older-history read never resumes or starts a turn.
    await codexBridgeJson(`${base}/history`, {}, bridgeOptions);
    page = await codexBridgeJson(`${base}/timeline?${query}`, undefined, bridgeOptions);
  }
  if (options.before && page.reset) throw new CodexBridgeError("历史记录边界已变化，请重新打开会话后继续加载", 409);
  // Preserve complete assistant replies; tool previews stay bounded until expanded.
  const replies = page.rows.filter(row => row.truncated && row.role === "assistant");
  for (let start = 0; start < replies.length; start += 4) {
    await Promise.all(replies.slice(start, start + 4).map(async row => {
      row.text = await rowTextForSource(id, page.epoch, row, source, options.signal); row.truncated = false;
    }));
  }
  await assertCurrentCodexSource(source);
  if (source.connectionId) page.meta.id = id;
  return page;
}
function projectCodexRestoreInfo(id: string, threadId: string, value: unknown): SessionInfo {
  const malformed = () => new CodexBridgeError("Codex 会话元数据格式异常", 502, "codex_malformed_response");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw malformed();
  const meta = value as Record<string, unknown>;
  const title = meta.title;
  const cwd = meta.cwd;
  const absoluteCwd = typeof cwd === "string" && (cwd.startsWith("/") || /^[A-Za-z]:[\\/]/.test(cwd)
    || /^\\\\[^\\]+\\[^\\]+/.test(cwd) || /^\/\/[^/]+\/[^/]+/.test(cwd));
  if (meta.id !== threadId || typeof title !== "string" || !title.trim()
      || typeof cwd !== "string" || !absoluteCwd || cwd.length > 4096 || /[\u0000-\u001f\u007f]/.test(cwd)) throw malformed();

  const optionalTime = (key: "recency" | "updatedAt", maximum: number) => {
    if (!Object.prototype.hasOwnProperty.call(meta, key) || meta[key] === null || meta[key] === undefined) return undefined;
    const time = meta[key];
    if (typeof time !== "number" || !Number.isFinite(time) || time < 0 || time > maximum) throw malformed();
    return time;
  };
  const session = projectCodexSession({
    id: threadId,
    title,
    cwd,
    recency: optionalTime("recency", 8_640_000_000_000_000),
    updatedAt: optionalTime("updatedAt", 8_640_000_000_000),
  });
  // projectCodexSession owns date fallback and Codex project identity; preserve
  // the source-qualified ID supplied by the immutable session URL.
  session.id = id;
  session.path = id;
  return session;
}
export async function readCodexSession(id: string, request?: Request) {
  if (isNativeCodexSessionId(id)) return await readNativeCodexSession(id, request);
  const source = await codexSessionContext(id);
  const query = request ? new URL(request.url).searchParams : null;
  if (query?.get("lookup") === "1") {
    const restore = query.get("restore") === "1";
    const threadId = codexThreadId(id);
    await assertCurrentCodexSource(source);
    const meta = await codexBridgeJson(`/api/sessions/${threadId}?metadata=1`, undefined,
      codexBridgeOptions(source, restore ? { signal: request?.signal } : {}));
    if (!restore) return { exists: true, sessionId: id };
    const info = projectCodexRestoreInfo(id, threadId, meta);
    await assertCurrentCodexSource(source);
    return { exists: true, sessionId: id, info };
  }
  const rawTail = Number(query?.get("tail"));
  const limit = Number.isFinite(rawTail) && rawTail > 0 ? Math.min(1000, rawTail) : 50;
  return projectCodexPage(await codexSessionPageForSource(id, source, { limit, signal: request?.signal }), id, row => {
    if (!row.requestId || !row.nativeSubmissionId || getNativePromptAttempt(id, row.requestId) !== row.nativeSubmissionId) return null;
    const clientAttemptId = getClientPromptAttempt(id, row.requestId);
    return clientAttemptId && getNativePromptAttempt(id, row.requestId) === row.nativeSubmissionId
      && getClientPromptAttempt(id, row.requestId) === clientAttemptId ? clientAttemptId : null;
  });
}
async function codexWorkspace(cwd?: string, connectionId?: string) {
  const projects = await codexProjects(connectionId);
  const requestedCwd = cwd;
  let project: (typeof projects)[number] | undefined = requestedCwd ? projects.filter(p => p.cwd === requestedCwd || requestedCwd.startsWith(p.cwd.replace(/\/$/, "") + "/"))
    .sort((a, b) => b.cwd.length - a.cwd.length)[0] : projects[0];
  if (!project && cwd) {
    const { validateCodexCwd } = await import("./codex-workspaces");
    try {
      const resolved = await validateCodexCwd(cwd, connectionId);
      project = projects.find(p => p.key === resolved.projectKey || p.cwd === resolved.projectRoot);
      cwd = resolved.cwd;
    } catch (error) {
      if (!(error instanceof CodexBridgeError) || ![400, 403, 404].includes(error.status)) throw error;
    }
  }
  if (!project) throw new CodexBridgeError("请选择 Codex 服务已配置的工作区", 400, "codex_workspace_required");
  return { project, cwd: cwd || project.cwd };
}
export async function codexModels(cwd?: string, connectionId?: string) {
  if (await isNativeCodexPreferred(connectionId)) return await nativeCodexModels(cwd);
  const source = await codexConnectionContext(connectionId);
  const workspace = await codexWorkspace(cwd, source.connectionId);
  const catalog = await codexBridgeJson(`/api/projects/catalog?${new URLSearchParams({ project: workspace.project.key, kind: "models", cwd: workspace.cwd })}`, undefined, codexBridgeOptions(source));
  const models = (catalog.models || []) as CodexRawCatalogModel[];
  await assertCurrentCodexSource(source);
  const thinkingSummary = resolveCodexCatalogThinking({ models, currentModel: catalog.currentModel, currentEffort: catalog.currentEffort });
  return {
    models: Object.fromEntries(models.map(m => ["codex:" + m.id, m.name || m.id])),
    modelList: models.map(m => ({ id: m.id, name: m.name || m.id, provider: "codex", input: ["text", "image"] })),
    defaultModel: models.length ? { provider: "codex", modelId: thinkingSummary.defaultModelId || models[0].id } : null,
    thinkingLevels: thinkingSummary.thinkingLevels,
    thinkingLevelMaps: {},
    thinkingLevelPins: {},
    defaultThinkingLevel: thinkingSummary.defaultThinkingLevel,
  };
}
export async function createCodexSession(cwd: string, command: Record<string, unknown>, connectionId?: string) {
  if (await isNativeCodexPreferred(connectionId)) {
    return await createNativeCodexSession(cwd, command);
  }
  if (command.type !== "ensure_session") throw new Error("请先创建 Codex 会话，再提交消息");
  if (!cwd.trim()) throw new CodexBridgeError("请选择 Codex 服务已配置的工作区", 400, "codex_workspace_required");
  if (command.creationRequestId !== undefined && !validPromptRequestId(command.creationRequestId)) {
    throw new CodexBridgeError("新会话请求标识无效", 400, "codex_creation_invalid");
  }
  const source = await codexConnectionContext(connectionId);
  const workspace = await codexWorkspace(cwd, source.connectionId);
  cwd = workspace.cwd;
  let targetModelId = typeof command.modelId === "string" && command.modelId.trim() ? command.modelId.trim() : null;
  let targetThinkingLevel = typeof command.thinkingLevel === "string" && command.thinkingLevel.trim() ? command.thinkingLevel.trim() : null;

  if (!targetModelId) {
    let catalog;
    try {
      catalog = await codexModels(cwd, source.connectionId);
    } catch (e) {
      throw new Error(`Codex 目录获取失败，无法解析默认模型: ${e instanceof Error ? e.message : String(e)}`);
    }
    const defaultId = catalog?.defaultModel?.modelId;
    if (!defaultId) {
      throw new Error("Codex 目录无可用模型，无法创建会话");
    }
    targetModelId = defaultId;
    if (!targetThinkingLevel && catalog?.defaultThinkingLevel) {
      targetThinkingLevel = catalog.defaultThinkingLevel;
    }
  }

  const creationId = typeof command.creationRequestId === "string"
    ? submissionUuid("create:" + command.creationRequestId) : randomUUID();
  const created = await codexBridgeJson("/api/sessions", { project: workspace.project.key, title: "新聊天", id: creationId, cwd }, codexBridgeOptions(source, { timeout: 90000 }));
  const id = codexSessionPublicId(created.id, source);
  const runtime = await getCodexRuntime(id);

  if (targetModelId) {
    const modelAck = await runtime.send({ type: "set_model", modelId: targetModelId }) as { provider?: string; id?: string } | undefined;
    if (runtime.meta.model !== targetModelId || modelAck?.id !== targetModelId) {
      throw new Error(`Codex 模型设置未得到原生确认: 期望 ${targetModelId}，实际 ${runtime.meta.model || "空"}`);
    }
  }

  if (targetThinkingLevel) {
    const thinkingAck = await runtime.send({ type: "set_thinking_level", level: targetThinkingLevel }) as { thinkingLevel?: string } | undefined;
    const expectedEffort = thinkingLevelToEffort(targetThinkingLevel);
    const expectedAckLevel = effortToThinkingLevel(expectedEffort);
    if (!thinkingAck?.thinkingLevel || thinkingAck.thinkingLevel !== expectedAckLevel || runtime.meta.effort !== expectedEffort) {
      throw new Error(`Codex thinking level 设置未得到原生确认: 期望 ${targetThinkingLevel}，实际 ${thinkingAck?.thinkingLevel || "空"}`);
    }
  }

  if (targetModelId && runtime.meta.model !== targetModelId) {
    throw new Error(`Codex 模型在 thinking 设置后与期望不符: 期望 ${targetModelId}，当前 ${runtime.meta.model || "空"}`);
  }

  return { success: true, sessionId: id, data: null,
    model: { provider: "codex", modelId: runtime.meta.model || targetModelId || "Codex" },
    thinkingLevel: effortToThinkingLevel(runtime.meta.effort || (targetThinkingLevel ? thinkingLevelToEffort(targetThinkingLevel) : "high")) };
}
/** Read-only proof: only an exact persisted native user item counts as delivered. */
export async function readCodexDeliveryReceipt(id: string, requestId: string, expectedNativeId?: string): Promise<unknown> {
  const source = await codexSessionContext(id);
  const submissionId = expectedNativeId ?? getNativePromptAttempt(id, requestId) ?? submissionUuid(requestId);
  return codexBridgeJson(`/api/sessions/${codexThreadId(id)}/submissions/${submissionId}`, undefined, codexBridgeOptions(source, { timeout: 6000 }));
}
export async function hasCodexPersistedUser(id: string, requestId: string): Promise<boolean> {
  if (isNativeCodexSessionId(id)) return hasNativeCodexPersistedRequest(id, requestId);
  const nativeId = getNativePromptAttempt(id, requestId) ?? submissionUuid(requestId);
  return hasExactPersistedUserEvidence(await readCodexDeliveryReceipt(id, requestId, nativeId), nativeId);
}
/** Confirm the native persisted payload, not just its reusable client identity. */
export async function hasCodexPersistedOriginal(id: string, requestId: string, original: Record<string, unknown>): Promise<boolean> {
  if (isNativeCodexSessionId(id)) {
    return hasNativeCodexPersistedRequest(id, requestId, typeof original.message === "string" ? original.message : undefined);
  }
  if (!validPromptRequestId(requestId) || typeof original.message !== "string" || original.message.length > 20000
      || (original.toolNames !== undefined && (!Array.isArray(original.toolNames) || original.toolNames.length > 0))
      || (original.images !== undefined && (!Array.isArray(original.images) || original.images.length > 10))) return false;
  const images: Array<{ sha256: string; mimeType: string }> = [];
  let totalBytes = 0;
  for (const value of (original.images ?? []) as unknown[]) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const image = value as { data?: unknown; mimeType?: unknown };
    if (typeof image.data !== "string" || image.data.length > 28 * 1024 * 1024
        || typeof image.mimeType !== "string" || !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(image.mimeType)) return false;
    const bytes = Buffer.from(image.data, "base64");
    totalBytes += bytes.length;
    if (!bytes.length || bytes.length > 20 * 1024 * 1024 || totalBytes > 100 * 1024 * 1024) return false;
    images.push({ sha256: createHash("sha256").update(bytes).digest("hex"), mimeType: image.mimeType });
  }
  const source = await codexSessionContext(id);
  const attemptId = getNativePromptAttempt(id, requestId);
  const nativeId = attemptId ?? submissionUuid(requestId);
  const result = await codexBridgeJson(`/api/sessions/${codexThreadId(id)}/submissions/${nativeId}/verify-original`,
    { requestId, message: original.message, images, ...(attemptId ? { proofVersion: 2 } : {}) }, codexBridgeOptions(source, { timeout: 6000 }));
  return Boolean(getNativePromptAttempt(id, requestId) === attemptId
    && result && result.id === nativeId && result.proofVersion === (attemptId ? 2 : 1) && result.verified === true);
}
export async function reconcileCodexDelivery(id: string, requestId: string, observed?: unknown, expectedAttemptId?: string, expectedClientAttemptId?: string) {
  const submissionId = expectedAttemptId ?? getNativePromptAttempt(id, requestId);
  const clientAttemptId = expectedClientAttemptId ?? getClientPromptAttempt(id, requestId);
  if (!submissionId || !clientAttemptId || getNativePromptAttempt(id, requestId) !== submissionId || getClientPromptAttempt(id, requestId) !== clientAttemptId) return "unknown";
  const receipt = (observed === undefined ? await readCodexDeliveryReceipt(id, requestId, submissionId) : observed) as any;
  // Read-only reconciliation must bind every transition, not only commit, to
  // the requested native receipt. A foreign/partial response cannot retire the
  // retained original or turn an uncertain delivery back into accepted.
  if (!receipt || typeof receipt !== "object" || receipt.id !== submissionId
      || !["accepted", "queued", "failed", "unknown", "recalled", "cancelled"].includes(receipt.status)) {
    markPromptDeliveryUnconfirmed(id, requestId, submissionId, clientAttemptId);
    return "unknown";
  }
  if (receipt.status === "accepted" || receipt.status === "queued") acceptPromptDelivery(id, requestId, submissionId, clientAttemptId);
  else if (receipt.status === "failed" && receipt.id === submissionId && receipt.nativeQueueRejected === true) {
    recallPromptDelivery(id, requestId, submissionId, clientAttemptId); // Automatic original-text/image draft restoration.
    return "recalled";
  }
  else if (receipt.status === "unknown" || receipt.status === "failed") markPromptDeliveryUnconfirmed(id, requestId, submissionId, clientAttemptId);
  else if (receipt.status === "recalled") recallPromptDelivery(id, requestId, submissionId, clientAttemptId);
  else if (receipt.status === "cancelled") cancelPromptDelivery(id, requestId, submissionId, clientAttemptId);
  // The native receipt is independent of the browser/runtime's bounded tail.
  // An acknowledged write is insufficient; only the exact persisted user echo
  // releases the shared inbox, even after reconnect or wrapper eviction.
  if (receipt.id === submissionId && (["accepted", "unknown"].includes(receipt.status) && receipt.deliveryConfirmed === true
      || ["accepted", "queued"].includes(receipt.status) && receipt.nativeQueueConfirmed === true && typeof receipt.nativeQueueId === "string")) {
    await commitPromptDelivery(id, requestId, { handled: true, nativeAttemptId: submissionId, clientAttemptId });
    return "committed";
  }
  return receipt.status;
}
export function submissionUuid(requestId: string) {
  const hex = createHash("sha256").update("pi-web-codex:" + requestId).digest("hex").slice(0, 32);
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
const globals = globalThis as unknown as Record<symbol, unknown>;
const runtimeKey = Symbol.for("pi-web.codex-session-runtimes");
const runtimes = (globals[runtimeKey] ||= new Map()) as Map<string, CodexRuntime>;
const flightsKey = Symbol.for("pi-web.codex-session-flights");
const flights = (globals[flightsKey] ||= new Map()) as Map<string, Promise<CodexRuntime>>;
export function isCodexUncertainDeleteError(error: unknown): boolean {
  if (!error || typeof error !== "object") return true;

  if ("code" in error && (error as { code?: string }).code === "codex_timeout") return true;
  if ("name" in error) {
    const name = (error as { name?: string }).name;
    if (name === "TimeoutError" || name === "AbortError") return true;
  }

  const message =
    "message" in error && typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : "";

  if (/未确认|未在时限内确认|超时|未知|uncertain|unconfirmed|timeout|timed?\s*out/i.test(message)) {
    return true;
  }

  if ("status" in error) {
    const status = Number((error as { status?: number }).status);
    if (status === 404 || status === 401 || status === 403 || status === 409 || status === 423) {
      return false;
    }
    if (status === 400) {
      const code =
        "code" in error && typeof (error as { code?: unknown }).code === "string"
          ? (error as { code: string }).code.toLowerCase()
          : "";
      const dispatched =
        "dispatched" in error && typeof (error as { dispatched?: unknown }).dispatched === "boolean"
          ? (error as { dispatched: boolean }).dispatched
          : undefined;

      const knownRefusalCodes = new Set([
        "busy", "session_busy", "queued", "running", "permission_denied",
        "auth_required", "invalid_request", "codex_operation_unsupported",
      ]);
      // These exact native refusals occur before thread/delete. Generic words
      // like "queue"/"permission" inside an error do not prove non-dispatch.
      const knownNativeRefusals = new Set([
        "会话状态已变化，请刷新后再删除",
        "会话还有待发送或待确认的消息，请处理队列后再删除",
        "会话正在等待回复，请处理当前问题后再删除",
        "会话正在执行任务或等待回复，请结束当前任务后再删除",
        "会话正在执行任务，请结束当前任务后再删除",
        "会话状态为 active，请结束当前任务后再删除",
        "子会话还有待发送或待确认的消息，请处理后再删除",
        "子会话正在等待回复，请处理后再删除",
        "无法核对待发送消息，尚未删除会话，请稍后重试",
        "会话还有待发送消息，请处理队列后再删除",
        "当前 Codex CLI 不支持安全删除，请升级 CLI 后再试；会话已保留",
      ]);
      return !(dispatched === false || knownRefusalCodes.has(code) || knownNativeRefusals.has(message));
    }
    if (status === 504 || status === 502 || status === 503 || status === 500) {
      return true;
    }
  }
  return true;
}

/** Reconcile only an authoritative missing result; never replay the destructive request. */
export async function confirmCodexDeleteMissing(id: string, expectedConnectionIdentity: string): Promise<boolean> {
  const source = await codexSessionContext(id);
  if (source.identity !== expectedConnectionIdentity) return false;
  try {
    await codexBridgeJson(`/api/sessions/${codexThreadId(id)}?metadata=1`, undefined,
      codexBridgeOptions(source, { timeout: 10000 }));
    return false;
  } catch (error) {
    return error instanceof CodexBridgeError && error.status === 404 &&
      (await codexConnectionContext(source.connectionId)).identity === expectedConnectionIdentity;
  }
}

// The owner explicitly opted out of AWP Codex usage accounting.
// Native deletion keeps writer locks and history-reference guards.
// Never unlink rollouts or stop Desktop here. Source binding, synthetic fixture
// receipts and uncertain-result handling below remain independent boundaries.
export async function getCodexSyntheticDeleteCapability(id: string) {
  const denied = { allowed: false, sessionId: id };
  const source = await codexSessionContext(id);
  const threadId = codexThreadId(id);
  if (!permitsSyntheticCodexDelete({ port: process.env.PORT, connectionId: source.connectionId, identity: source.identity, threadId })) return denied;
  const result = await codexBridgeJson(`/api/sessions/${threadId}/delete-capability`, undefined, codexBridgeOptions(source, { timeout: 5000 }));
  if (result?.threadId !== threadId) return denied;
  if (isRustFixtureRoot(id)) {
    if (!acceptsRustFixtureCapability(id, result)) return denied;
  } else if (result?.allowed !== true || result?.scope !== "synthetic_fixture") return denied;
  if ((await codexConnectionContext(source.connectionId)).identity !== source.identity) return denied;
  const fixture = rustFixtureForId(id);
  return fixture
    ? { allowed: true, scope: fixture.scope, storeIdentity: fixture.storeIdentity, registrySha: fixture.registrySha, sessionId: id }
    : { allowed: true, scope: "synthetic_fixture", sessionId: id };
}

export async function deleteCodexSession(id: string, expectedConnectionIdentity?: string) {
  if (isNativeCodexSessionId(id)) {
    await deleteNativeCodexSession(id);
    return;
  }
  const source = await codexSessionContext(id);
  const threadId = codexThreadId(id), identity = source.cacheKey;
  if (isRustFixtureRoot(id) && (await getCodexSyntheticDeleteCapability(id)).allowed !== true) {
    throw new CodexBridgeError("Synthetic capability not confirmed; deletion not sent", 409, "synthetic_operation_pending");
  }
  if (expectedConnectionIdentity && source.identity !== expectedConnectionIdentity) {
    throw new CodexBridgeError("执行端配置已改变，批量删除已停止，请重新打开会话列表", 409, "codex_session_refresh");
  }
  // Dispatch single-shot native thread/delete after bridge preflight (descendants + active/queue checks).
  const result = await codexBridgeJson(`/api/sessions/${threadId}/message-action`, { action: "delete" },
    codexBridgeOptions(source, { timeout: 60000 }));
  if (result?.ok !== true) throw new CodexBridgeError("执行端未确认删除结果，请刷新列表确认；不会自动重试", 502);
  if (isRustFixtureRoot(id)) {
    const fixture = rustFixtureForId(id)!;
    const receipt = result?.receipt;
    const expected = fixture.expectedClosures[threadId];
    const members = receipt?.members;
    const actual = Array.isArray(members) ? members.map((member: unknown) => Array.isArray(member) ? member[0] : null) : [];
    if (result?.syntheticOnly !== true || receipt?.status !== "deleted" || receipt?.storeIdentity !== fixture.storeIdentity ||
        typeof receipt?.operationId !== "string" || !/^[0-9a-f-]{36}$/.test(receipt.operationId) ||
        typeof receipt?.manifestSha256 !== "string" || !/^[0-9a-f]{64}$/.test(receipt.manifestSha256) ||
        !expected || actual.length !== expected.length || new Set(actual).size !== expected.length || expected.some(member => !actual.includes(member))) {
      throw new CodexBridgeError("Synthetic deletion receipt unconfirmed; do not retry", 502, "synthetic_operation_pending");
    }
  }
  invalidateCodexCatalogCache(identity);
  for (const pending of [catalogFlights, statusFlights]) {
    pending.get(identity)?.controller.abort();
    pending.delete(identity);
  }
  // Existing viewers receive the native 404 through their normal read loop.
  runtimes.delete(identity + ":" + id);
  flights.delete(identity + ":" + id);
}

export type CodexSessionSourceCondition = {
  connectionId: string;
  registryRevision: number;
};

async function codexSessionContextForCondition(
  id: string,
  expectedSource: CodexSessionSourceCondition,
): Promise<{ source: CodexConnectionContext; receipt: CodexSessionSourceCondition }> {
  const rejectedBeforeDispatch = (error: unknown): CodexBridgeError => {
    if (error instanceof CodexBridgeError) {
      return new CodexBridgeError(error.message, error.status, error.code, false, error.retryable);
    }
    const shaped = error as { code?: unknown; message?: unknown; status?: unknown };
    const code = typeof shaped?.code === "string" ? shaped.code : "codex_session_refresh";
    const status = typeof shaped?.status === "number" && shaped.status >= 400 && shaped.status <= 599
      ? shaped.status
      : code === "LOCK_BUSY" ? 503 : 409;
    const message = error instanceof Error ? error.message : "无法核验 Codex 会话来源，请刷新后重试";
    return new CodexBridgeError(message, status, code, false, status >= 500);
  };

  try {
    const decoded = decodeCodexSessionId(id);
    if (decoded.connectionId !== expectedSource.connectionId) {
      throw new CodexBridgeError("会话来源与提交的连接来源不一致", 409, "codex_session_refresh");
    }

    if (decoded.connectionId === LEGACY_CONNECTION_ID) {
      const validated = await readValidatedLegacyCodexSource(expectedSource.registryRevision);
      return {
        source: { identity: validated.identity, cacheKey: validated.identity },
        receipt: { connectionId: validated.connectionId, registryRevision: validated.registryRevision },
      };
    }

    const before = await readCodexConnectionServiceSnapshot();
    if (before.registry.revision !== expectedSource.registryRevision) {
      throw new CodexBridgeError("连接注册表已变化，请刷新后重试", 409, "codex_session_refresh");
    }

    // Capture only the immutable source encoded in the session ID. The bridge
    // compares this identity against the exact config snapshot it dispatches.
    const source = await codexSessionContext(id);
    const after = await readCodexConnectionServiceSnapshot();
    if (after.registry.revision !== expectedSource.registryRevision) {
      throw new CodexBridgeError("连接注册表在来源核验期间已变化，请刷新后重试", 409, "codex_session_refresh");
    }
    return {
      source,
      receipt: { connectionId: decoded.connectionId, registryRevision: after.registry.revision },
    };
  } catch (error) {
    throw rejectedBeforeDispatch(error);
  }
}

export async function messageActionCodexSession(
  id: string,
  action: "pin" | "unpin" | "archive" | "unarchive" | "read" | "unread",
  signal?: AbortSignal,
  expectedSource?: CodexSessionSourceCondition,
) {
  if (isNativeCodexSessionId(id)) {
    if (expectedSource && expectedSource.connectionId !== NATIVE_CODEX_CONNECTION_ID) {
      const mismatch = new CodexBridgeError("会话来源与预期 Codex 连接不一致", 409, "codex_source_mismatch") as CodexBridgeError & { dispatched?: boolean };
      mismatch.dispatched = false;
      throw mismatch;
    }
    if (action === "archive" || action === "unarchive") {
      await nativeCodexArchiveSession(id, action === "archive");
    }
    return {
      ok: true,
      session: { id, archived: action === "archive", pinned: action === "pin", unread: action === "unread" } as unknown as SessionInfo,
      ...(expectedSource
        ? {
            accepted: true,
            source: {
              connectionId: NATIVE_CODEX_CONNECTION_ID,
              registryRevision: expectedSource.registryRevision,
            },
          }
        : {}),
    };
  }
  const conditioned = expectedSource ? await codexSessionContextForCondition(id, expectedSource) : undefined;
  const source = conditioned?.source ?? await codexSessionContext(id);
  const identity = source.cacheKey;
  const threadId = codexThreadId(id);
  const result = await codexBridgeJson(
    `/api/sessions/${threadId}/message-action`,
    { action },
    codexBridgeOptions(source, { signal }),
  );
  if (result?.ok !== true || !result?.session) {
    throw new CodexBridgeError(result?.error || "执行端未确认操作", 502);
  }
  if (result.session.id !== threadId) throw new CodexBridgeError("执行端返回的会话标识不匹配", 502);
  const session = mapCodexSession(result.session, source);
  const expectedPublicId = codexSessionPublicId(threadId, source);
  if (session.id !== expectedPublicId && session.id !== id) {
    throw new CodexBridgeError("执行端返回的会话标识不匹配", 502);
  }
  if (action === "pin" && session.pinned !== true) {
    throw new CodexBridgeError("执行端未确认置顶状态，会话保持原状", 502);
  }
  if (action === "unpin" && session.pinned !== false) {
    throw new CodexBridgeError("执行端未确认取消置顶状态，会话保持原状", 502);
  }
  if (action === "archive" && session.archived !== true) {
    throw new CodexBridgeError("执行端未确认归档状态，会话保持原状", 502);
  }
  if (action === "unarchive" && session.archived !== false) {
    throw new CodexBridgeError("执行端未确认还原状态，会话保持原状", 502);
  }
  if (action === "read" && session.unread !== false) {
    throw new CodexBridgeError("执行端未确认已读状态，会话保持原状", 502);
  }
  if (action === "unread" && session.unread !== true) {
    throw new CodexBridgeError("执行端未确认未读状态，会话保持原状", 502);
  }
  await assertCurrentCodexSource(source);
  invalidateCodexCatalogCache(identity);
  for (const pending of [catalogFlights, statusFlights]) {
    pending.get(identity)?.controller.abort();
    pending.delete(identity);
  }
  return {
    ok: true,
    session,
    ...(conditioned ? { accepted: true, source: conditioned.receipt } : {}),
  };
}
export async function renameCodexSession(id: string, name: string, signal?: AbortSignal) {
  if (isNativeCodexSessionId(id)) return await renameNativeCodexSession(id, name);
  const source = await codexSessionContext(id);
  const identity = source.cacheKey;
  const threadId = codexThreadId(id);
  await codexBridgeJson(
    `/api/sessions/${threadId}/rename`,
    { title: name },
    codexBridgeOptions(source, { signal }),
  );
  await assertCurrentCodexSource(source);
  invalidateCodexCatalogCache(identity);
  for (const pending of [catalogFlights, statusFlights]) {
    pending.get(identity)?.controller.abort();
    pending.delete(identity);
  }
  return { ok: true };
}
export async function getCodexRuntime(id: string) {
  if (isNativeCodexSessionId(id)) {
    return (await getNativeCodexRuntime(id)) as unknown as CodexRuntime;
  }
  codexThreadId(id);
  const source = await codexSessionContext(id);
  const identity = source.cacheKey, key = identity + ":" + id;
  const cached = runtimes.get(key);
  if (cached?.isAlive() && cached.hasViewers()) return cached;
  let flight = flights.get(key);
  if (!flight) {
    flight = codexSessionPage(id, { identity: source.identity }).then(page => {
      if (flights.get(key) !== flight) throw new CodexBridgeError("会话已删除，请返回会话列表", 404);
      if (!runtimes.has(key) && runtimes.size >= 32) {
        const idle = [...runtimes].find(([, runtime]) => !runtime.hasViewers());
        if (!idle) throw new Error("打开的 Codex 会话过多，请关闭不再使用的页面");
        runtimes.delete(idle[0]);
      }
      // Reuse an in-flight projection only while it has viewers; otherwise take
      // a fresh authoritative snapshot after browser suspension or navigation.
      const runtime = new CodexRuntime(id, source.identity, page, source.connectionId); runtimes.set(key, runtime); return runtime;
    }).finally(() => { if (flights.get(key) === flight) flights.delete(key); });
    flights.set(key, flight);
  }
  return flight;
}
function queue(meta: CodexMeta) {
  const steering: NonNullable<CodexMeta["submissions"]> = [], followUp: NonNullable<CodexMeta["submissions"]> = [];
  let hasDeliveryStates = false;
  for (const row of meta.submissions || []) {
    if (!["queued", "unknown", "failed"].includes(row.status)) continue;
    (row.mode === "steer" ? steering : followUp).push(row);
    hasDeliveryStates ||= row.status !== "queued";
  }
  return { steering: steering.map(row => row.text), followUp: followUp.map(row => row.text),
    requestIds: { steering: steering.map(row => row.clientRequestId ?? null), followUp: followUp.map(row => row.clientRequestId ?? null) },
    queueTokens: { steering: steering.map(row => row.id || null), followUp: followUp.map(row => row.id || null) },
    ...(hasDeliveryStates ? { deliveryStates: [...steering, ...followUp].map(row => ({ status: row.status, ...(row.error ? { error: row.error } : {}) })) } : {}) };
}
const CODEX_POLL_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 4000, 5000];
const CODEX_TERMINAL_TURN_STATUSES = new Set(["completed", "failed", "interrupted"]);
const CODEX_ACTIVE_TURN_STATUS = "inProgress";

function isCodexTerminalTurnStatus(value: unknown): value is "completed" | "failed" | "interrupted" {
  return typeof value === "string" && CODEX_TERMINAL_TURN_STATUSES.has(value);
}

function codexActiveTurnId(page: CodexPage): string | null {
  for (const row of [...page.rows].reverse()) {
    if (row.turnStatus === CODEX_ACTIVE_TURN_STATUS && typeof row.turnId === "string" && row.turnId.trim()) {
      return row.turnId;
    }
  }
  return null;
}

function codexTerminalTurnRow(rows: Iterable<CodexRow>, turnId: string): CodexRow | undefined {
  const matching = [...rows].filter(row => row.turnId === turnId && isCodexTerminalTurnStatus(row.turnStatus));
  return matching.at(-1);
}

function codexRuntimeSourceFingerprint(identity: string): string {
  return createHash("sha256").update(identity).digest("hex");
}

function isRetryableBridgeFailure(error: unknown) {
  return Boolean(error && typeof error === "object" && "retryable" in error && error.retryable === true);
}
function waitForPollRetry(delay: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (timer !== null) clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    if (signal.aborted) finish();
    else {
      timer = setTimeout(finish, delay);
      signal.addEventListener("abort", finish, { once: true });
    }
  });
}

function compareQueueRevision(incoming: CodexMeta, current: CodexMeta): number | null {
  const a = incoming.queueRevision, b = current.queueRevision;
  if (!a || !b || typeof a.epoch !== "string" || !a.epoch || a.epoch !== b.epoch
    || !Number.isSafeInteger(a.sequence) || a.sequence < 0
    || !Number.isSafeInteger(b.sequence) || b.sequence < 0) return null;
  return Math.sign(a.sequence - b.sequence);
}

export class CodexRuntime {
  private listeners = new Set<(event: AgentEventLike) => void>();
  private polling = false;
  private pollController: AbortController | null = null;
  private reachable = true;
  private publishedStreaming = false;
  private publishedTaskId: string | null;
  private publishedQueue: string;
  private queueMutationGeneration = 0;
  private queueReadGeneration = 0;
  private queueStateReadSequence = 0;
  private lastAppliedQueueStateRead = 0;
  private queueSnapshotSequence: number;
  private publishedUsage: string;
  private publishedComposer: string;
  private publishedSettings: string;
  private rows = new Map<string, CodexRow>();
  private rowEpochs = new Map<string, string>();
  private assistantKey: string | null = null;
  private completedAssistantKeys = new Set<string>();
  private acceptedEpochs = new Set<string>();
  private publishedRuntimeActive = false;
  private observedActiveTurnId: string | null = null;
  private observedActiveEpoch: string | null = null;
  private pendingTerminalTurnId: string | null = null;
  private pendingTerminalEpoch: string | null = null;
  private terminalLifecycleKey: string | null = null;
  private requests = new Map<string, { native: CodexRequest; event: AgentEventLike; questionId?: string }>();
  private answers = new Map<string, Record<string, string[]>>();
  private draftAnswers = new Map<string, Record<string, string[]>>();
  private dismissedQuestions = new Set<string>();
  private modelWriteSequence = 0;
  private lastConfirmedModelWrite = 0;
  private settingsChain: Promise<void> = Promise.resolve();
  streamingMessage: AgentMessage | null = null;
  meta: CodexMeta;
  private readonly cacheKey: string;
  private readonly sourceFingerprint: string;
  constructor(readonly id: string, readonly identity: string, private page: CodexPage, readonly connectionId?: string) {
    this.cacheKey = connectionId ? connectionId + ":" + identity : identity;
    this.sourceFingerprint = codexRuntimeSourceFingerprint(identity);
    this.acceptedEpochs.add(page.epoch);
    this.meta = page.meta;
    this.queueSnapshotSequence = page.sequence;
    this.publishedQueue = JSON.stringify(queue(page.meta));
    this.publishedUsage = JSON.stringify(projectCodexUsage(page.meta));
    this.publishedComposer = JSON.stringify(codexComposerStatuses(page.meta, this.id));
    this.publishedSettings = JSON.stringify(this.getSessionSettingsEvent());
    if (codexRuntimeVerified(this.meta.status)) this.publishedStreaming = this.isStreaming;
    this.publishedRuntimeActive = this.meta.status === "active";
    this.observedActiveTurnId = this.publishedRuntimeActive ? codexActiveTurnId(page) : null;
    this.observedActiveEpoch = this.observedActiveTurnId ? page.epoch : null;
    this.publishedTaskId = this.getCurrentTaskTiming()?.taskId ?? null;
    for (const row of page.rows) {
      this.rows.set(row.key, row);
      this.rowEpochs.set(row.key, page.epoch);
    }
    const liveTurnId = this.observedActiveTurnId;
    const liveAssistant = this.isStreaming && liveTurnId
      ? [...page.rows].reverse().find(row => row.role === "assistant" && row.turnId === liveTurnId && row.turnStatus === CODEX_ACTIVE_TURN_STATUS)
      : undefined;
    for (const row of page.rows) if (row.role === "assistant" && row !== liveAssistant) this.completedAssistantKeys.add(row.key);
    if (liveAssistant) {
      this.assistantKey = liveAssistant.key; this.streamingMessage = assistantText(this.meta, liveAssistant.text, liveAssistant.timestamp);
    }
    this.updateRequests();
  }
  private validateIncomingPage(next: CodexPage) {
    if (!next || typeof next !== "object" || !Array.isArray(next.rows) || !next.meta
      || typeof next.epoch !== "string" || !next.epoch.trim()
      || !Number.isSafeInteger(next.sequence) || next.sequence < 0
      || typeof next.meta !== "object" || typeof next.meta.id !== "string") {
      throw new CodexBridgeError("Codex 执行端返回的会话变化格式异常", 502, "codex_malformed_response", false, false);
    }
    const acceptedSessionIds = new Set([this.id, codexThreadId(this.id), this.meta.id]);
    if (!acceptedSessionIds.has(next.meta.id)) {
      throw new CodexBridgeError("Codex 会话变化不属于当前会话", 409, "codex_session_refresh", false, false);
    }
    if (next.epoch === this.page.epoch) {
      if (next.sequence < this.page.sequence || (next.sequence === this.page.sequence
        && compareQueueRevision(next.meta, this.page.meta) !== 1)) {
        throw new CodexBridgeError("Codex 会话变化序列已过期", 409, "codex_stale_event", false, false);
      }
    } else if (this.acceptedEpochs.has(next.epoch)) {
      throw new CodexBridgeError("Codex 会话变化时期已过期", 409, "codex_stale_event", false, false);
    }
  }
  private lifecycleMetadata(epoch: string, sequence: number, turnId: string, turnStatus?: string): Record<string, unknown> {
    return {
      sessionId: this.id,
      engine: "codex",
      sourceFingerprint: this.sourceFingerprint,
      epoch,
      sequence,
      turnId,
      ...(turnStatus ? { turnStatus } : {}),
    };
  }
  private adoptMeta(incoming: CodexMeta, queueGeneration = this.queueMutationGeneration, snapshotRequestSequence = this.modelWriteSequence, resetQueueRevision = false): CodexMeta {
    if (this.connectionId) incoming = { ...incoming, id: this.id };
    const staleRevision = compareQueueRevision(incoming, this.meta) === -1;
    const missingRevision = Boolean(this.meta.queueRevision && !incoming.queueRevision && !resetQueueRevision);
    const wrongEpoch = Boolean(this.meta.queueRevision && incoming.queueRevision && !resetQueueRevision
      && this.meta.queueRevision.epoch !== incoming.queueRevision.epoch);
    const preserveQueue = queueGeneration < this.queueMutationGeneration || staleRevision || missingRevision || wrongEpoch;
    const submissions = preserveQueue
      ? this.meta.submissions
      : incoming.submissions;

    // Queue/history polls may have started before a confirmed mode change.
    // Preserve only the newer composer snapshot; other runtime fields stay live.
    const validComposerState = (candidate: unknown): CodexMeta["composerState"] | undefined => {
      if (!candidate || typeof candidate !== "object") return undefined;
      const state = candidate as CodexMeta["composerState"];
      if (!state || state.version !== 1 || !["normal", "plan", "goal"].includes(state.mode)) return undefined;
      if (state.revision !== undefined && (!Number.isSafeInteger(state.revision) || state.revision < 0)) return undefined;
      return state;
    };
    const currentState = validComposerState(this.meta.composerState);
    const incomingState = validComposerState(incoming.composerState);
    const currentRevision = currentState?.revision;
    const incomingRevision = incomingState?.revision;
    // Only explicit revisions are comparable. Revision 0 is a valid first
    // snapshot. Legacy-only runtimes remain arrival-ordered; after a versioned
    // confirmation, an unversioned response cannot erase it.
    // Missing or malformed snapshots cannot erase a valid confirmed state.
    const preserveCurrent = !incomingState || (currentRevision !== undefined && (incomingRevision === undefined
      || incomingRevision < currentRevision));

    // 模型与推理强度乱序保护：
    // 仅拒绝实际起始早于最近确认写入的请求快照。
    // 写入确认之后新启动的权威读取（包含外部原生更改）必须能更新模型/effort。
    const isStaleModelSnapshot = snapshotRequestSequence < this.lastConfirmedModelWrite;
    const model = isStaleModelSnapshot ? this.meta.model : incoming.model;
    const effort = isStaleModelSnapshot ? this.meta.effort : incoming.effort;

    this.meta = {
      ...(preserveCurrent ? { ...incoming, composerState: currentState ?? incoming.composerState } : incoming),
      submissions,
      ...(preserveQueue ? { queueRevision: this.meta.queueRevision } : {}),
      model,
      effort,
    };
    return this.meta;
  }
  private json(path: string, body?: unknown, options?: { signal?: AbortSignal; timeout?: number }) {
    return codexBridgeJson(path, body, { connectionIdentity: this.identity, ...(this.connectionId ? { connectionId: this.connectionId } : {}), signal: options?.signal, timeout: options?.timeout });
  }
  get isStreaming() {
    // Async questions can remain answerable after a completed turn. Only
    // synchronous requests keep execution blocked, independently of async input.
    return this.meta.status === "active" || Boolean(this.meta.requests?.some(request => request.method !== "bridge/requestUserInputAsync"));
  }
  isAlive() { return this.reachable; } // History-only views are valid even without an active executor.
  hasViewers() { return this.listeners.size > 0; }
  pendingRequests() { return [...this.requests.values()].map(r => r.event); }
  getCurrentTaskTiming() {
    const timing = this.meta.taskTiming;
    if (!this.isStreaming || !timing || typeof timing.taskId !== "string" || !timing.taskId.trim()
      || typeof timing.startedAt !== "number" || !Number.isFinite(timing.startedAt) || timing.startedAt <= 0) return null;
    return { taskId: timing.taskId, startedAt: timing.startedAt };
  }
  getPendingExtensionUiRequests() { return this.pendingRequests(); }
  clientQueuedMessages() { return queue(this.meta); }
  onEvent(listener: (event: AgentEventLike) => void) {
    this.listeners.add(listener);
    // Publish the current queue on every subscription, even when it has not
    // changed. Waiting for a later history/state read leaves a false empty UI.
    listener({ type: "queue_update", ...queue(this.meta) });
    listener({type:"session_usage",sessionId:this.id,usage:projectCodexUsage(this.meta)});
    for (const event of this.composerEvents()) listener(event);
    for (const event of this.pendingRequests()) listener(event);
    if (!this.polling) void this.poll();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) this.pollController?.abort();
    };
  }
  private emit(event: AgentEventLike) { for (const listener of this.listeners) listener(event); }
  getSessionSettingsEvent(): AgentEventLike | null {
    const model = typeof this.meta.model === "string" && this.meta.model.trim() ? this.meta.model : null;
    const effort = typeof this.meta.effort === "string" && this.meta.effort.trim() ? this.meta.effort : null;
    if (!model && !effort) return null;
    return { type: "session_settings", sessionId: this.id,
      ...(model ? { model: { provider: "codex", id: model } } : {}),
      ...(effort ? { thinkingLevel: effortToThinkingLevel(effort) } : {}) };
  }
  private publishSettings() {
    const event = this.getSessionSettingsEvent();
    const key = JSON.stringify(event);
    if (key !== this.publishedSettings) {
      this.publishedSettings = key;
      if (event) this.emit(event);
    }
  }
  private composerEvents(): AgentEventLike[] {
    return codexComposerStatuses(this.meta, this.id).map(status => ({ type: "extension_ui_request",
      id: "codex-status:" + this.id + ":" + status.key, method: "setStatus", statusKey: status.key,
      statusText: status.text || undefined }));
  }
  private publishComposer() {
    const text = JSON.stringify(codexComposerStatuses(this.meta, this.id));
    if (text !== this.publishedComposer) {
      this.publishedComposer = text;
      for (const event of this.composerEvents()) this.emit(event);
    }
  }
  private updateRequests() {
    const next = new Map<string, { native: CodexRequest; event: AgentEventLike; questionId?: string }>();
    for (const request of this.meta.requests || []) {
      const base = "codex-request:" + request.id;
      if (request.supported && ["item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval"].includes(request.method)) {
        const labels: Record<string, string> = { accept: "允许本次", decline: "拒绝", cancel: "取消本次任务" };
        const decisions = request.params.availableDecisions || ["accept", "decline", ...(request.method.includes("permissions") ? [] : ["cancel"])];
        const options = decisions.filter((d: string) => d in labels).map((d: string) => labels[d]);
        next.set(base, { native: request, event: { type: "extension_ui_request", id: base, method: "select",
          title: "Codex 需要确认：" + (request.params.command || request.params.reason || "修改工作区权限"), options } });
      } else if (request.supported && ["item/tool/requestUserInput", "tool/requestUserInput", "bridge/requestUserInputAsync"].includes(request.method)) {
        const answered = this.answers.get(String(request.id)) || {};
        const questions = (request.params.questions || []).filter((question: { id: string }) => !this.dismissedQuestions.has(base + ":" + question.id));
        const visibleRequest = { ...request, params: { ...request.params, questions } };
        for (const question of questions) if (!answered[question.id]) {
          const id = base + ":" + question.id;
          const options = (question.options || []).map((option: { label: string; description?: string }) => ({ title: option.label, description: option.description }));
          next.set(id, { native: visibleRequest, questionId: question.id, event: { type: "extension_ui_request", id,
            method: "input", title: question.question, allowDefer: request.method === "bridge/requestUserInputAsync",
            askUser: { toolCallId: String(request.id), question: question.question,
              options, allowMultiple: false, allowFreeform: true, allowComment: false,
              draftAnswer: this.draftAnswers.get(String(request.id))?.[question.id]?.[0] } } });
        }
      } else {
        next.set(base, { native: request, event: { type: "extension_ui_request", id: base, method: "notify", notifyType: "warning", recovery: "codex-client",
          message: "Codex 有一项操作需要你处理，当前网页暂不支持。请回到发起任务的 Codex 客户端，打开同一会话查看并处理；无需因此停止任务。" } });
      }
    }
    // A native response/interrupt may resolve a request in another client.
    // Drop its partial answers instead of retaining stale per-request state.
    const pendingIds = new Set((this.meta.requests || []).map(request => String(request.id)));
    for (const id of this.answers.keys()) if (!pendingIds.has(id)) this.answers.delete(id);
    for (const id of this.draftAnswers.keys()) if (!pendingIds.has(id)) this.draftAnswers.delete(id);
    for (const id of this.requests.keys()) if (!next.has(id)) this.emit({ type: "extension_ui_closed", id });
    let hasNewPending = false;
    for (const [id, item] of next) {
      if (!this.requests.has(id)) {
        this.emit(item.event);
        hasNewPending = true;
      }
    }
    this.requests = next;
    if (hasNewPending && next.size > 0) {
      void import("../codex-attention-monitor").then((m) => m.triggerCodexAttentionCheck()).catch(() => {});
    }
  }
  private finishAssistant() {
    if (this.streamingMessage && this.assistantKey && !this.completedAssistantKeys.has(this.assistantKey)) {
      this.emit({ type: "message_end", entryId: this.assistantKey + ":0", message: this.streamingMessage });
      this.completedAssistantKeys.add(this.assistantKey);
    }
    this.streamingMessage = null; this.assistantKey = null;
  }
  hasConfirmedDelivery(requestId: string) {
    const nativeAttemptId = getNativePromptAttempt(this.id, requestId);
    if (!nativeAttemptId) return false;
    const expectedEpoch = this.page.epoch;
    const expectedTurnId = this.observedActiveEpoch === expectedEpoch ? this.observedActiveTurnId : null;
    return [...this.rows.values()].some(row => {
      if (row.role !== "user" || row.requestId !== requestId || row.nativeSubmissionId !== nativeAttemptId || row.deliveryConfirmed !== true) return false;
      // A row is bound to the epoch in which the native echo was observed.
      // Legacy rows have no explicit source fields, so the durable echo itself
      // remains valid when no active turn is currently exposed.
      if (this.rowEpochs.get(row.key) !== expectedEpoch) return false;
      const candidate = row as CodexRow & Record<string, unknown>;
      if (candidate.epoch !== undefined && candidate.epoch !== expectedEpoch) return false;
      if (candidate.sourceFingerprint !== undefined && candidate.sourceFingerprint !== this.sourceFingerprint) return false;
      const nativeTurnId = typeof candidate.nativeTurnId === "string" ? candidate.nativeTurnId : undefined;
      if (nativeTurnId && (!expectedTurnId || nativeTurnId !== expectedTurnId)) return false;
      if (expectedTurnId && row.turnId && row.turnId !== expectedTurnId && !nativeTurnId) return false;
      const connectionGeneration = candidate.connectionGeneration;
      if (connectionGeneration !== undefined && (typeof connectionGeneration !== "string" || !connectionGeneration.trim())) return false;
      return true;
    });
  }
  private async accept(next: CodexPage, queueGeneration = this.queueMutationGeneration, snapshotRequestSequence = this.modelWriteSequence) {
    this.validateIncomingPage(next);
    // A concurrent get_state/settings read can refresh meta before this poll.
    // Lifecycle edges belong to the event stream, not to those read snapshots.
    const epochChanged = next.epoch !== this.page.epoch;
    const resetBoundary = epochChanged || next.reset === true;
    const wasActive = this.publishedStreaming;
    const wasRuntimeActive = this.publishedRuntimeActive;
    const previousActiveTurnId = this.observedActiveEpoch === this.page.epoch ? this.observedActiveTurnId : null;
    const pendingTerminal = this.pendingTerminalEpoch === this.page.epoch ? this.pendingTerminalTurnId : null;
    const nextActive = next.meta.status === "active" || Boolean(next.meta.requests?.length);
    const nextRuntimeActive = next.meta.status === "active";
    const nextRuntimeIdle = next.meta.status === "idle";
    const nextActiveTurnId = nextRuntimeActive ? codexActiveTurnId(next) : null;
    const terminalCandidateTurnId = !resetBoundary && nextRuntimeIdle
      ? (wasRuntimeActive ? previousActiveTurnId : pendingTerminal)
      : null;
    const terminalRowFromNext = terminalCandidateTurnId ? codexTerminalTurnRow(next.rows, terminalCandidateTurnId) : undefined;
    const terminalRowFromPrevious = terminalCandidateTurnId && !terminalRowFromNext
      ? codexTerminalTurnRow(this.rows.values(), terminalCandidateTurnId)
      : undefined;
    const terminalRow = terminalRowFromNext || terminalRowFromPrevious;
    const resolvingTurnId = nextRuntimeActive ? nextActiveTurnId : terminalCandidateTurnId;
    const canResolvePendingTurn = Boolean(resolvingTurnId && (nextActive || wasActive || pendingTerminal || previousActiveTurnId));
    // Resolve fallible answer reads before publishing or consuming this batch.
    // A failed detail request must leave its row version and completion edge
    // available to the existing changes-loop retry.
    const answerBodies = new Map<string, string>();
    for (const row of next.rows) {
      const liveResetRow = Boolean(nextActiveTurnId && row.turnId === nextActiveTurnId && row.turnStatus === CODEX_ACTIVE_TURN_STATUS);
      if (row.role === "assistant"
        && this.rows.get(row.key)?.version !== row.version
        && (resetBoundary ? liveResetRow : !this.completedAssistantKeys.has(row.key))
        && canResolvePendingTurn
        && row.turnId === resolvingTurnId
        && (!resetBoundary || liveResetRow)) {
        answerBodies.set(row.key, await rowText(this.id, next.epoch, row, this.identity));
      }
    }
    // Detail fetches above can yield while a newer timeline is accepted.
    // Recheck the epoch and sequence before publishing any older state.
    this.validateIncomingPage(next);
    const queueRevisionOrder = compareQueueRevision(next.meta, this.meta);
    // The snapshot combines native and bridge-owned rows. A newer native
    // revision cannot make an older bridge sequence safe, or vice versa.
    const staleQueueSnapshot = !resetBoundary && (queueRevisionOrder === -1
      || next.sequence < this.queueSnapshotSequence);
    this.adoptMeta(next.meta, staleQueueSnapshot ? -1 : queueGeneration, snapshotRequestSequence, resetBoundary);
    if (resetBoundary) {
      // Sequence numbers from the previous epoch are not comparable.
      this.queueMutationGeneration++;
      this.queueSnapshotSequence = next.sequence;
      this.lastAppliedQueueStateRead = 0;
    } else if (!staleQueueSnapshot && queueGeneration === this.queueMutationGeneration) {
      this.queueSnapshotSequence = next.sequence;
    }
    this.publishSettings();
    if (resetBoundary) {
      // An epoch/reset snapshot establishes a new baseline. No old row,
      // assistant completion, task identity, or terminal edge may settle it.
      this.rows.clear();
      this.rowEpochs.clear();
      this.completedAssistantKeys.clear();
      this.assistantKey = null;
      this.streamingMessage = null;
      this.publishedTaskId = null;
      this.pendingTerminalTurnId = null;
      this.pendingTerminalEpoch = null;
      this.observedActiveTurnId = null;
      this.observedActiveEpoch = null;
      this.terminalLifecycleKey = null;
      this.publishedRuntimeActive = false;
    }
    const queueSnapshot = queue(this.meta);
    this.publishComposer();
    if (codexRuntimeVerified(this.meta.status)) this.publishedStreaming = this.isStreaming;
    const usage=projectCodexUsage(this.meta),usageKey=JSON.stringify(usage);
    if (usageKey!==this.publishedUsage) {
      this.publishedUsage=usageKey;
      this.emit({type:"session_usage",sessionId:this.id,usage});
    }
    this.updateRequests();
    const taskTiming = this.getCurrentTaskTiming();
    const shouldStart = nextRuntimeActive && nextActiveTurnId !== null
      && (!wasRuntimeActive || previousActiveTurnId !== nextActiveTurnId || resetBoundary);
    if (shouldStart && nextActiveTurnId) {
      this.emit({ type: "agent_start", ...this.lifecycleMetadata(next.epoch, next.sequence, nextActiveTurnId, CODEX_ACTIVE_TURN_STATUS), ...(taskTiming ? { taskTiming } : {}) });
    }
    if (codexRuntimeVerified(this.meta.status)) this.publishedTaskId = taskTiming?.taskId ?? null;
    let historyChanged = resetBoundary;
    // Reset is a full authoritative snapshot, not permission to replay saved
    // assistant entries into the native append-only event channel.
    for (const row of next.rows) {
      const prior = this.rows.get(row.key);
      this.rows.set(row.key, row);
      this.rowEpochs.set(row.key, next.epoch);
      const liveRow = Boolean(nextActiveTurnId && row.turnId === nextActiveTurnId && row.turnStatus === CODEX_ACTIVE_TURN_STATUS);
      const resolvesTurn = Boolean(resolvingTurnId && row.turnId === resolvingTurnId);
      if (resetBoundary && !liveRow) {
        if (row.role === "assistant") this.completedAssistantKeys.add(row.key);
        historyChanged = true;
        continue;
      }
      const sameUserReceipt = row.role !== "user" || (prior?.requestId === row.requestId && prior?.nativeSubmissionId === row.nativeSubmissionId && prior?.deliveryConfirmed === row.deliveryConfirmed);
      if (prior?.version === row.version && sameUserReceipt && (row.role === "assistant" || row.kind === "reasoning" || (prior?.turnStatus === row.turnStatus && prior?.status === row.status))) continue;
      if (row.role === "assistant") {
        // Completion can precede the saved final answer, and reconnects can
        // reveal missed/corrected completed rows. Reconcile the authoritative
        // transcript instead of dropping them or replaying saved bubbles.
        if (this.completedAssistantKeys.has(row.key) || !canResolvePendingTurn || !resolvesTurn
          || (resetBoundary && !liveRow)) {
          this.completedAssistantKeys.add(row.key);
          historyChanged = true;
          continue;
        }
        if (this.assistantKey && this.assistantKey !== row.key) this.finishAssistant();
        this.assistantKey = row.key;
        this.streamingMessage = assistantText(this.meta, answerBodies.get(row.key) ?? row.text, row.timestamp);
        this.emit({ type: "message_start", message: this.streamingMessage });
      } else if (row.role === "user") {
        const clientAttemptId = row.requestId ? getClientPromptAttempt(this.id, row.requestId) : null;
        const boundRequestId = row.requestId && row.nativeSubmissionId && row.deliveryConfirmed === true && clientAttemptId
          && getNativePromptAttempt(this.id, row.requestId) === row.nativeSubmissionId ? row.requestId : undefined;
        this.emit({ type: "message_end", entryId: row.key + ":0", ...(boundRequestId ? { requestId: boundRequestId, clientAttemptId } : {}), message: projectCodexRow(row, this.meta)[0], queuedMessages: queueSnapshot });
        // A user echo may settle only the attempt named by its native identity.
        if (boundRequestId && row.requestId && row.nativeSubmissionId && clientAttemptId) {
          try {
            await commitPromptDelivery(this.id, row.requestId, { handled: true, nativeAttemptId: row.nativeSubmissionId, clientAttemptId });
            this.emit({ type: "prompt_delivery", requestId: row.requestId, receipt: { status: "committed", entryId: row.key + ":0", clientAttemptId } });
          } catch { /* A stale or unbound native row cannot change the current attempt. */ }
        }
      } else if (row.role === "activity" && row.kind === "reasoning" && resolvesTurn && (this.isStreaming || wasActive || canResolvePendingTurn)) {
        this.emit({ type: "message_end", message: { ...assistantText(this.meta, "", row.timestamp), content: [{ type: "thinking", thinking: row.text }] } });
      } else if (row.role === "activity" && resolvesTurn && (this.isStreaming || wasActive || canResolvePendingTurn)) {
        this.finishAssistant();
        const name = row.kind === "commandExecution" ? "bash" : "codex_tool";
        if (!prior) {
          const call = projectCodexRow(row, this.meta)[0];
          this.emit({ type: "message_start", message: call });
          this.emit({ type: "message_end", message: call });
          this.emit({ type: "tool_execution_start", toolCallId: row.key, toolName: name, args: { command: row.text } });
        }
        // Tool bodies use the same lazy-detail contract as saved history.
        // Their latency or failure must not block a later final answer.
        const result = projectCodexRow(row, this.meta, next.epoch).find(message => message.role === "toolResult")!;
        this.emit({ type: row.status === "inProgress" ? "tool_execution_update" : "tool_execution_end", toolCallId: row.key, toolName: name, partialResult: result });
        if (row.status !== "inProgress") this.emit({ type: "message_end", message: result });
      } else if (row.role === "error") {
        this.emit({ type: "prompt_error", errorMessage: row.text });
      }
    }
    // Delivered user events carry the same queue snapshot. Publish them first
    // so consumption never removes the only visible copy. Unchanged long polls
    // need no queue event or React render.
    const nextQueue = JSON.stringify(queueSnapshot);
    if (nextQueue !== this.publishedQueue) {
      // A published native queue change invalidates earlier state reads.
      this.queueMutationGeneration++;
      this.publishedQueue = nextQueue;
      this.emit({ type: "queue_update", ...queueSnapshot });
    }
    this.page = { ...next, before: next.before || this.page.before };
    this.acceptedEpochs.add(next.epoch);
    if (historyChanged) this.emit({ type: "session_history_changed" });
    const terminalLifecycleKey = terminalRow && terminalCandidateTurnId
      ? `${next.epoch}:${terminalCandidateTurnId}` : null;
    const shouldSettle = Boolean(terminalRow && terminalCandidateTurnId && nextRuntimeIdle
      && terminalLifecycleKey !== this.terminalLifecycleKey);
    if (shouldSettle && terminalRow && terminalCandidateTurnId) {
      this.finishAssistant();
      const lifecycle = this.lifecycleMetadata(next.epoch, next.sequence, terminalCandidateTurnId, terminalRow.turnStatus);
      this.emit({ type: "agent_end", ...lifecycle });
      this.emit({ type: "agent_settled", ...lifecycle });
      this.emit({ type: "prompt_done", ...lifecycle });
      this.terminalLifecycleKey = terminalLifecycleKey;
      this.pendingTerminalTurnId = null;
      this.pendingTerminalEpoch = null;
      this.observedActiveTurnId = null;
      this.observedActiveEpoch = null;
    } else if (wasRuntimeActive && nextRuntimeIdle && previousActiveTurnId && !resetBoundary) {
      // An idle edge without a terminal row is intentionally left pending;
      // a later authoritative page may carry the delayed final turn status.
      this.pendingTerminalTurnId = previousActiveTurnId;
      this.pendingTerminalEpoch = next.epoch;
    }
    this.publishedRuntimeActive = nextRuntimeActive;
    if (nextRuntimeActive && nextActiveTurnId) {
      this.observedActiveTurnId = nextActiveTurnId;
      this.observedActiveEpoch = next.epoch;
      if (this.pendingTerminalEpoch === next.epoch && this.pendingTerminalTurnId !== nextActiveTurnId) {
        this.pendingTerminalTurnId = null;
        this.pendingTerminalEpoch = null;
      }
    } else if (resetBoundary) {
      this.observedActiveTurnId = null;
      this.observedActiveEpoch = null;
    }
    while (this.rows.size > 150) {
      const oldest = this.rows.keys().next().value!;
      this.rows.delete(oldest); this.rowEpochs.delete(oldest); this.completedAssistantKeys.delete(oldest);
    }
  }
  private async poll() {
    if (this.polling || !this.listeners.size || !this.reachable) return;
    this.polling = true;
    const controller = new AbortController();
    this.pollController = controller;
    let retry = 0;
    try {
      while (this.listeners.size && !controller.signal.aborted && this.reachable) {
        try {
          const query = new URLSearchParams({ after: String(this.page.sequence), epoch: this.page.epoch, start: this.page.before || "" });
          const queueGeneration = this.queueMutationGeneration;
          const pollModelGeneration = this.modelWriteSequence;
          const next = await this.json(`/api/sessions/${codexThreadId(this.id)}/changes?${query}`, undefined, { signal: controller.signal });
          await this.accept(next, queueGeneration, pollModelGeneration);
          retry = 0;
        } catch (error) {
          if (controller.signal.aborted || !this.listeners.size || (error instanceof Error && error.name === "AbortError")) break;
          // Strict page validation intentionally rejects an already observed
          // epoch/sequence. A stale poll must not tear down a healthy session;
          // the next long-poll starts from the accepted cursor.
          if (error instanceof CodexBridgeError && error.code === "codex_stale_event") continue;
          if (!isRetryableBridgeFailure(error)) {
            this.reachable = false;
            this.emit({ type: "session_shutdown" });
            break;
          }
          const delay = CODEX_POLL_RETRY_DELAYS_MS[Math.min(retry++, CODEX_POLL_RETRY_DELAYS_MS.length - 1)];
          await waitForPollRetry(delay, controller.signal);
        }
      }
    } finally {
      this.polling = false;
      if (this.pollController === controller) this.pollController = null;
      if (this.listeners.size && this.reachable) void this.poll();
    }
  }
  async send(command: Record<string, unknown>): Promise<unknown> {
    const queueGeneration = this.queueMutationGeneration;
    const queueReadGeneration = this.queueReadGeneration;
    const base = `/api/sessions/${codexThreadId(this.id)}`;
    switch (command.type) {
      case "get_queue_actions":
      case "get_queued_message":
      case "promote_queued_message":
      case "recall_queued_message":
      case "delete_queued_message":
      case "recall_all_queued_messages":
      case "reorder_queued_message":
      case "clear_queue": {
        const priorRows = new Map((this.meta.submissions || []).map(row => [row.id, row]));
        const result = await this.json(base + "/queue", command);
        const recalled = new Set<string>(result.recalledPromptRequestIds || []);
        const identifyRecall = (entry: Record<string, unknown>) => {
          const row = priorRows.get(String(entry.token)), requestId = row?.clientRequestId;
          if (!row || !requestId || !recalled.has(requestId)) return entry;
          const clientAttemptId = getClientPromptAttempt(this.id, requestId);
          return { ...entry, requestId, ...(row.nativeSubmissionId && clientAttemptId
            && getNativePromptAttempt(this.id, requestId) === row.nativeSubmissionId ? { clientAttemptId } : {}) };
        };
        if (Array.isArray(result.entries)) result.entries = result.entries.map(identifyRecall);
        else if (recalled.size === 1) {
          const requestId = [...recalled][0]; result.requestId = requestId;
          const candidates = (this.meta.submissions || []).filter(row => row.clientRequestId === requestId && row.nativeSubmissionId);
          const clientAttemptId = getClientPromptAttempt(this.id, requestId);
          if (candidates.length === 1 && clientAttemptId && getNativePromptAttempt(this.id, requestId) === candidates[0].nativeSubmissionId)
            result.clientAttemptId = clientAttemptId;
        }
        const cancelledClientAttempts: Array<{ requestId: string; clientAttemptId: string }> = [];
        const recalledClientAttempts: Array<{ requestId: string; clientAttemptId: string }> = [];
        for (const requestId of result.cancelledPromptRequestIds || []) {
          const candidates = (this.meta.submissions || []).filter(row => row.clientRequestId === requestId && row.nativeSubmissionId);
          // A repeated browser ID may identify more than one queue item. Do not
          // bind a terminal mutation unless this snapshot identifies one attempt.
          if (candidates.length !== 1 || !candidates[0].nativeSubmissionId) continue;
          const nativeAttemptId = candidates[0].nativeSubmissionId;
          const clientAttemptId = getClientPromptAttempt(this.id, requestId);
          if (!clientAttemptId || getNativePromptAttempt(this.id, requestId) !== nativeAttemptId) continue;
          try {
            if (recalled.has(requestId)) recallPromptDelivery(this.id, requestId, nativeAttemptId, clientAttemptId);
            else cancelPromptDelivery(this.id, requestId, nativeAttemptId, clientAttemptId);
            if (getNativePromptAttempt(this.id, requestId) !== nativeAttemptId || getClientPromptAttempt(this.id, requestId) !== clientAttemptId) continue;
            const status = getPromptReceipt(this.id, requestId).status;
            if (recalled.has(requestId) && status === "recalled") recalledClientAttempts.push({ requestId, clientAttemptId });
            else if (!recalled.has(requestId) && status === "cancelled") cancelledClientAttempts.push({ requestId, clientAttemptId });
          } catch { /* A changed attempt retains its original. */ }
        }
        result.cancelledClientAttempts = cancelledClientAttempts;
        result.recalledClientAttempts = recalledClientAttempts;
        const staleQueueSnapshot = queueGeneration < this.queueMutationGeneration
          || queueReadGeneration < this.queueReadGeneration;
        if (!["get_queue_actions", "get_queued_message"].includes(String(command.type))) {
          this.queueMutationGeneration++;
          if (!staleQueueSnapshot && Array.isArray(result.queuedSubmissions)) this.meta = { ...this.meta, submissions: result.queuedSubmissions };
        }
        if (staleQueueSnapshot && Array.isArray(result.queuedSubmissions)) result.queuedSubmissions = this.meta.submissions ?? [];
        if (result.queuedMessages) {
          // Bridge v2's text-only reply is not a second queue owner. Preserve
          // the generation barrier and project identities from the same rows.
          if (staleQueueSnapshot) result.queuedMessages = queue(this.meta);
          else if (Array.isArray(result.queuedSubmissions)) result.queuedMessages = queue({ ...this.meta, submissions: result.queuedSubmissions });
          this.publishedQueue = JSON.stringify(result.queuedMessages);
          this.emit({ type: "queue_update", ...result.queuedMessages });
        }
        return result;
      }
      // Codex has no SDK reload; preserve the existing explicit no-op result
      // for older callers instead of claiming that a thread was reloaded.
      case "reload": return { success: true, reloaded: false };
      case "get_commands": return { commands: [] };
      case "get_tools": return [];
      case "get_session_stats":
        return { disabled: true, reason: "codex_statistics_retired", message: "Codex 统计已停用，请使用官方账号统计" };
      case "get_state": {
        const requestGeneration = this.modelWriteSequence;
        const queueReadSequence = ++this.queueStateReadSequence;
        const queueReadEpoch = this.page.epoch;
        const view = await this.json(base + "?metadata=1") as CodexMeta;
        const sequence = Number.isSafeInteger(view.sequence) && view.sequence >= 0 ? view.sequence : null;
        const revisionOrder = compareQueueRevision(view, this.meta);
        const wrongQueueEpoch = Boolean(view.queueRevision && this.meta.queueRevision
          && view.queueRevision.epoch !== this.meta.queueRevision.epoch);
        const staleQueueRead = queueReadEpoch !== this.page.epoch
          || queueGeneration < this.queueMutationGeneration
          || wrongQueueEpoch
          || Boolean(this.meta.queueRevision && !view.queueRevision)
          || revisionOrder === -1
          || (sequence !== null && sequence < this.queueSnapshotSequence)
          || (((revisionOrder === 0 || revisionOrder === null) && (sequence === null || sequence === this.queueSnapshotSequence))
            && queueReadSequence < this.lastAppliedQueueStateRead);
        const oldQueue = JSON.stringify(this.meta.submissions ?? []);
        this.adoptMeta(view, staleQueueRead ? -1 : queueGeneration, requestGeneration);
        if (!staleQueueRead) {
          if (oldQueue !== JSON.stringify(this.meta.submissions ?? [])) this.queueReadGeneration++;
          if (sequence !== null) this.queueSnapshotSequence = sequence;
          this.lastAppliedQueueStateRead = queueReadSequence;
        }
        this.updateRequests();
        const effectiveModel = this.meta.model;
        const effectiveEffort = this.meta.effort;
        // An unopened native thread may not have a live model yet. Shared UI treats a model object as a valid ID.
        return { model: typeof effectiveModel === "string" && effectiveModel.trim() ? { provider: "codex", id: effectiveModel } : null, thinkingLevel: effortToThinkingLevel(effectiveEffort || "high"),
          isStreaming: this.isStreaming, isPromptRunning: this.isStreaming, isBashRunning: false, isCompacting: false,
          taskTiming: this.getCurrentTaskTiming(),
          autoCompactionEnabled: false, contextUsage: projectCodexUsage(this.meta).contextUsage,
          queuedMessages: queue(this.meta), extensionStatuses: codexComposerStatuses(this.meta, this.id), extensionWidgets: [] };
      }
      case "set_composer_mode": {
        if (!["normal", "plan", "goal"].includes(String(command.mode))) throw new Error("模式参数无效");
        const view = await this.json(base + "/composer", { mode: command.mode }) as CodexMeta;
        if (view.composerState?.mode !== command.mode) throw new Error("Codex 模式切换尚未确认，消息未发送");
        this.adoptMeta(view, queueGeneration);
        this.publishComposer();
        return { extensionStatuses: codexComposerStatuses(this.meta, this.id) };
      }
      case "composer_goal_action": {
        if (command.action === "delete" || command.action === "clear") {
          const expected = command.expected;
          if (!expected || typeof expected !== "object" || Array.isArray(expected)
              || typeof (expected as { objective?: unknown }).objective !== "string"
              || !(expected as { objective: string }).objective.trim()) {
            throw new Error("目标删除预期状态不正确，未执行删除");
          }
          // The bridge compares this exact snapshot before clearing the native
          // goal. A failed or unknown receipt is never retried automatically.
          const receipt = await this.json(base + "/goal/cancel", { id: randomUUID(), expected });
          if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) || receipt.confirmed !== true) {
            throw new Error("Codex 目标删除结果待确认，不会自动重发");
          }

          const cleared = await this.json(base + "?metadata=1") as CodexMeta;
          const clearedState = cleared.composerState;
          const goalStillPresent = Boolean(clearedState?.goal)
            || clearedState?.goalIdentity != null;
          if (clearedState?.goalKnown !== true || goalStillPresent) {
            throw new CodexBridgeError("Codex 目标删除尚未由权威状态确认，请刷新状态。", 409, "codex_session_refresh", false, false);
          }

          // Reflect the confirmed clear even if the following mode switch
          // fails; that failure remains visible to the caller and is not retried.
          this.adoptMeta(cleared, queueGeneration);
          this.publishComposer();
          const view = await this.json(base + "/composer", { mode: "normal" }) as CodexMeta;
          if (view.composerState?.mode !== "normal") {
            throw new Error("目标已删除，但普通模式切换尚未确认");
          }
          this.adoptMeta(view, queueGeneration);
          this.publishComposer();
          return { extensionStatuses: codexComposerStatuses(this.meta, this.id) };
        }
        if (!["pause", "resume"].includes(String(command.action))) throw new Error("目标操作无效");
        const receipt = await this.json(base + "/goal/status", { id: randomUUID(),
          status: command.action === "pause" ? "paused" : "active", expected: command.expected });
        if (receipt.confirmed !== true) throw new Error("Codex 目标操作结果待确认，不会自动重发");
        const view = await this.json(base + "?metadata=1") as CodexMeta;
        const expectedStatus = command.action === "pause" ? "paused" : "active";
        if (view.composerState?.goalStatus !== expectedStatus) throw new CodexBridgeError("Codex 目标操作尚未确认，请刷新状态。", 409, "codex_session_refresh", false, false);
        this.adoptMeta(view, queueGeneration);
        this.publishComposer();
        return { extensionStatuses: codexComposerStatuses(this.meta, this.id) };
      }
      case "prompt": {
        if (typeof command.message !== "string" || typeof command.requestId !== "string") throw new Error("消息内容或请求标识不正确");
        const nativeAttemptId = typeof command.nativeAttemptId === "string" ? command.nativeAttemptId : null;
        const clientAttemptId = typeof command.clientAttemptId === "string" ? command.clientAttemptId : null;
        if (!nativeAttemptId || !clientAttemptId || getNativePromptAttempt(this.id, command.requestId) !== nativeAttemptId || getClientPromptAttempt(this.id, command.requestId) !== clientAttemptId)
          throw Object.assign(new Error("发送身份不可确认"), { deliveryUncertain: true });
        const attachments: string[] = [];
        if (Array.isArray(command.images)) {
          if (command.images.length > 10) throw new Error("最多添加 10 张图片");
          for (let index = 0; index < command.images.length; index++) {
            const image = command.images[index] as { data: string; mimeType: string };
            if (typeof image.data !== "string" || image.data.length > 28 * 1024 * 1024 || !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(image.mimeType)) throw new Error("图片格式或大小不受支持");
            const upload = submissionUuid(nativeAttemptId + ":image:" + index);
            const suffix = ({ "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" })[image.mimeType];
            const query = new URLSearchParams({ id: upload, name: `图片-${index + 1}.${suffix}` });
            const result = await (await codexBridgeRequest(base + "/uploads?" + query, undefined,
              { bytes: Buffer.from(image.data, "base64"), contentType: image.mimeType, connectionIdentity: this.identity, ...(this.connectionId ? { connectionId: this.connectionId } : {}) })).json();
            attachments.push(result.id);
          }
        }
        const behavior = command.streamingBehavior;
        const mode = behavior === "steer" ? "steer" : behavior === "followUp" ? "queue" : "auto";
        // Establish the completion baseline before dispatch when possible. A
        // status-feature outage must never prevent the user's message; the
        // source remains unknown until a later successful observation.
        try {
          await this.json("/api/completion/snapshot", { source: this.connectionId ?? LEGACY_CONNECTION_ID, threads: [] }, { timeout: 750 });
        } catch { /* Prompt delivery remains independent of completion status. */ }
        if (getNativePromptAttempt(this.id, command.requestId) !== nativeAttemptId || getClientPromptAttempt(this.id, command.requestId) !== clientAttemptId)
          throw Object.assign(new Error("发送身份已变化"), { deliveryUncertain: true });
        let result;
        try {
          result = await this.json(base + "/send", { id: nativeAttemptId, clientRequestId: command.requestId, text: command.message, attachments, mode, uiLocale: "zh-CN" });
        } catch (error) {
          // Timeout/5xx can occur after the executor accepted the turn.
          const native = error && typeof error === "object" ? error as { status?: number; code?: string; dispatched?: boolean | null } : null;
          // Native desktop unknown is HTTP 409, not proof of rejection. Its
          // explicit outcome wins over the HTTP status and must retain identity.
          if (native?.code === "submission_unknown" || native?.dispatched === true
            || (native?.dispatched !== false && !(native?.status && native.status < 500))) {
            throw Object.assign(new Error(error instanceof Error ? error.message : "Codex 发送结果待确认，请核对记录，不要重复发送"), { deliveryUncertain: true });
          }
          throw error;
        }
        if (result.status === "failed") throw new CodexBridgeError(result.error || "Codex 拒绝发送，内容已保留", 409, "submission_rejected", false, false);
        if (!["accepted", "queued"].includes(result.status)) throw Object.assign(new Error(result.error || "Codex 发送结果待确认，请核对记录，不要重复发送"), { deliveryUncertain: true });
        if (result.composerState) {
          this.adoptMeta({ ...this.meta, composerState: result.composerState });
          this.publishComposer();
        }
        // Accepted/queued is admission, not evidence that the original user
        // message has reached history. Preserve its recoverable inbox content.
        if (result.id === nativeAttemptId && result.nativeQueueConfirmed === true && typeof result.nativeQueueId === "string") {
          // The original native queue now durably owns the exact input. This is
          // a completed handoff, including when the HTTP/SSE response is lost.
          const staleQueueSnapshot = queueGeneration < this.queueMutationGeneration
            || queueReadGeneration < this.queueReadGeneration;
          this.queueMutationGeneration++;
          if (staleQueueSnapshot && Array.isArray(result.queuedSubmissions)) {
            result.queuedSubmissions = this.meta.submissions ?? [];
          } else if (Array.isArray(result.queuedSubmissions)) {
            this.meta = { ...this.meta, submissions: result.queuedSubmissions };
            const snapshot = queue(this.meta), key = JSON.stringify(snapshot);
            if (key !== this.publishedQueue) {
              this.publishedQueue = key;
              this.emit({ type: "queue_update", ...snapshot });
            }
          }
          await commitPromptDelivery(this.id, command.requestId, { handled: true, nativeAttemptId, clientAttemptId });
        } else acceptPromptDelivery(this.id, command.requestId, nativeAttemptId, clientAttemptId);
        return result;
      }
      case "abort": {
        const res = await this.json(base + "/stop", {});
        this.meta = { ...this.meta, status: "idle" };
        return res;
      }
      case "set_model": {
        const modelId = command.modelId;
        const previousChain = this.settingsChain;
        let chainResolver: () => void;
        this.settingsChain = new Promise<void>((resolve) => { chainResolver = resolve; });
        try {
          await previousChain;
        } catch {
          // 容错：即使上一个并发设置失败，也不影响本设置执行
        }
        try {
          ++this.modelWriteSequence;
          const currentEffort = this.meta.effort || "high";
          const view = await this.json(base + "/settings", { model: modelId, effort: currentEffort }, { timeout: 15000 }) as CodexMeta;
          if (view.model !== modelId) throw new Error("Codex 模型设置未得到原生确认");
          // Reads started while the write was awaiting native confirmation
          // are stale too, not only reads started before the write began.
          this.lastConfirmedModelWrite = ++this.modelWriteSequence;
          this.adoptMeta(view, queueGeneration, this.lastConfirmedModelWrite);
          this.publishSettings();
          return { provider: "codex", id: view.model };
        } finally {
          chainResolver!();
        }
      }
      case "set_thinking_level": {
        const effort = thinkingLevelToEffort(String(command.level || ""));
        const previousChain = this.settingsChain;
        let chainResolver: () => void;
        this.settingsChain = new Promise<void>((resolve) => { chainResolver = resolve; });
        try {
          await previousChain;
        } catch {
          // 容错：即使上一个并发设置失败，也不影响本设置执行
        }
        try {
          ++this.modelWriteSequence;
          const currentModel = this.meta.model;
          const view = await this.json(base + "/settings", { model: currentModel, effort }, { timeout: 15000 }) as CodexMeta;
          if (view.model !== currentModel || view.effort !== effort) throw new Error("Codex thinking level 设置未得到原生确认");
          this.lastConfirmedModelWrite = ++this.modelWriteSequence;
          this.adoptMeta(view, queueGeneration, this.lastConfirmedModelWrite);
          this.publishSettings();
          return { thinkingLevel: effortToThinkingLevel(view.effort || "") };
        } finally {
          chainResolver!();
        }
      }
      case "set_session_name": return this.json(base + "/rename", { title: command.name });
      case "get_messages": return (await readCodexSession(this.id) as ReturnType<typeof projectCodexPage>).context.messages;
      case "get_last_assistant_text": return { text: [...this.rows.values()].filter(r => r.role === "assistant").at(-1)?.text || "" };
      case "extension_ui_dismiss": {
        const id = String(command.id), item = this.requests.get(id);
        if (!item) return { id, status: "closed" };
        if (!item.questionId || item.native.method !== "bridge/requestUserInputAsync") {
          throw new Error("此请求不能直接关闭，请处理或暂时隐藏");
        }
        const receipt = await this.json(base + "/respond", { requestId: item.native.id,
          response: { dismissQuestionId: item.questionId } });
        if (receipt?.status !== "dismissed" || receipt.questionId !== item.questionId) throw new Error("关闭结果未确认，请检查状态");
        this.dismissedQuestions.add(id);
        const requestId = String(item.native.id), staged = this.answers.get(requestId);
        if (staged) {
          this.draftAnswers.set(requestId, { ...this.draftAnswers.get(requestId), ...staged });
          this.answers.delete(requestId);
        }
        this.updateRequests();
        return { id, status: "closed" };
      }
      case "extension_ui_response": {
        const id = String(command.id), item = this.requests.get(id);
        if (!item) throw new CodexBridgeError("该确认已处理或已失效，请刷新会话状态。", 409, "codex_session_refresh", false, false);
        if (item.questionId) {
          if (command.cancelled) {
            if (item.native.method === "bridge/requestUserInputAsync") return {};
            throw new Error("回答尚未提交，请重新打开此会话继续回答");
          }
          if (typeof command.value !== "string" || !command.value.trim()) throw new Error("请输入回答");
          const answers = { ...this.answers.get(String(item.native.id)), [item.questionId]: [command.value] };
          if ((item.native.params.questions || []).some((q: { id: string }) => !answers[q.id])) {
            this.answers.set(String(item.native.id), answers);
            this.updateRequests();
            return {};
          }
          // Keep the current card mounted, including its draft, until the write
          // is acknowledged. Polling must not close it while the POST is pending.
          const result = await this.json(base + "/respond", { requestId: item.native.id, response: { answers } });
          this.answers.set(String(item.native.id), answers);
          // Admission can precede the native echo. Drop these identities only
          // when a later native snapshot removes the request.
          this.updateRequests();
          return result;
        }
        const labels: Record<string, string> = { "允许本次": "accept", "拒绝": "decline", "取消本次任务": "cancel" };
        const decision = command.cancelled ? (item.native.method.includes("permissions") ? "decline" : "cancel") : labels[String(command.value)];
        if (!decision) throw new Error("请选择允许、拒绝或取消");
        return this.json(base + "/respond", { requestId: item.native.id, response: { decision } });
      }
      case "fork": {
        const { entryId, requestId } = command as { entryId?: unknown; requestId?: unknown };
        if (typeof entryId !== "string" || !entryId) throw new Error("请指定要分支的消息");
        const key = entryId.includes(":") ? entryId.slice(0, entryId.lastIndexOf(":")) : entryId;
        const row = this.rows.get(key);
        if (!row) throw new Error("选定的消息不存在于当前会话中");
        if (row.role !== "user") throw new Error("仅支持在用户消息处创建分支");
        if (!row.forkable) throw new Error("当前消息不支持创建分支");

        const clientRequestId = typeof requestId === "string" && requestId.trim() ? requestId.trim() : randomUUID();
        const base = `/api/sessions/${codexThreadId(this.id)}`;
        const payload = {
          action: "fork",
          id: submissionUuid(clientRequestId),
          requestId: clientRequestId,
          key: row.key,
          epoch: this.page.epoch,
          version: row.version,
        };
        const result = await this.json(base + "/message-action", payload) as { ok?: boolean; id?: string; childId?: string };
        if (!result || typeof result !== "object") throw new Error("分支创建结果待确认，请刷新后重试");
        const childId = result.childId || result.id;
        if (!childId || childId === codexThreadId(this.id)) throw new Error("分支创建结果无效，请刷新后重试");

        // 清除 catalog 缓存而不停止源线程
        const identity = this.cacheKey;
        invalidateCodexCatalogCache(identity);
        for (const pending of [catalogFlights, statusFlights]) {
          pending.get(identity)?.controller.abort();
          pending.delete(identity);
        }

        return { newSessionId: this.connectionId ? encodeCodexSessionId(this.connectionId, childId) : encodeLegacyCodexSessionId(childId) };
      }
      default: throw new CodexBridgeError("当前网页暂不支持这项 Codex 操作，请查看处理方式。", 501, "codex_operation_unsupported", false, false);
    }
  }
}

// Explicit search shares the native result component. It never resumes a thread,
// starts a model, or scans indefinitely; partial scope is shown by that component.
export async function searchCodexSessions(query: string, signal: AbortSignal, connectionId?: string) {
  if (await isNativeCodexPreferred(connectionId)) {
    return await searchNativeCodexSessions(query);
  }
  const response: import("../session-search").SessionSearchResponse = { results: [], truncated: false };
  if (!query) return response;
  const deadline = Date.now() + CODEX_SEARCH_TIME_BUDGET_MS;
  const timeoutSignal = AbortSignal.timeout(CODEX_SEARCH_TIME_BUDGET_MS);
  const searchSignal = AbortSignal.any([signal, timeoutSignal]);
  const source = await codexConnectionContext(connectionId);
  const identity = source.identity;
  const catalog = await loadRecentCodexSearchRows(identity, searchSignal, deadline, undefined, source.connectionId);
  await assertCurrentCodexSource(source);
  const candidates = catalog.rows;
  const incompleteReasons = new Set<import("../session-search").SessionSearchIncompleteReason>();
  let scannedSessions = 0;
  let readErrors = 0;
  if (catalog.truncated) incompleteReasons.add("history_or_source_incomplete");
  const needle = query.toLocaleLowerCase();
  for (const [i, row] of candidates.entries()) {
    if (Date.now() >= deadline || searchSignal.aborted || response.results.length >= CODEX_SEARCH_MAX_RESULTS) {
      incompleteReasons.add("history_or_source_incomplete");
      break;
    }
    scannedSessions++;
    const session = projectCodexSession(row);
    session.id = codexSessionPublicId(row.id, source);
    session.path = session.id;
    const appendTitleMatch = () => {
      const title = row.title + " " + row.cwd, at = title.toLocaleLowerCase().indexOf(needle);
      if (at < 0) return;
      response.results.push({ session, searchTimestamp: codexSearchTimestamp(row), blockIndex: 0,
        before: title.slice(Math.max(0, at - 80), at), match: title.slice(at, at + query.length), after: title.slice(at + query.length, at + query.length + 80) });
      if (response.results.length >= CODEX_SEARCH_MAX_RESULTS && i < candidates.length - 1) incompleteReasons.add("history_or_source_incomplete");
    };
    let found = false;
    try {
      const page = await codexSessionPage(session.id, { identity, limit: 50, signal: searchSignal, timeout: Math.max(1, Math.min(1000, deadline - Date.now())) });
      if (page.hasMore || page.meta.historyComplete === false) incompleteReasons.add("history_or_source_incomplete");
      const projected = projectCodexPage(page, session.id);
      const messages = projected.context.messages;
      for (let index = 0; index < messages.length; index++) {
        const message = messages[index];
        if (message.role !== "user" && message.role !== "assistant") continue;
        let matchedText = "";
        let matchedAt = -1;
        let matchedBlockIndex = 0;
        if (typeof message.content === "string") {
          matchedText = message.content;
          matchedAt = matchedText.toLocaleLowerCase().indexOf(needle);
        } else {
          for (let blockIdx = 0; blockIdx < message.content.length; blockIdx++) {
            const block = message.content[blockIdx];
            if (block.type !== "text") continue;
            const at = block.text.toLocaleLowerCase().indexOf(needle);
            if (at >= 0) {
              matchedText = block.text;
              matchedAt = at;
              matchedBlockIndex = blockIdx;
              break;
            }
          }
          if (matchedAt < 0) {
            const joined = message.content.filter((b) => b.type === "text").map((b) => b.type === "text" ? b.text : "").join("\n");
            const at = joined.toLocaleLowerCase().indexOf(needle);
            if (at >= 0) {
              matchedText = joined;
              matchedAt = at;
              const firstTextIdx = message.content.findIndex((b) => b.type === "text");
              matchedBlockIndex = firstTextIdx >= 0 ? firstTextIdx : 0;
            }
          }
        }
        if (matchedAt < 0) continue;
        response.results.push({
          session,
          searchTimestamp: codexSearchTimestamp(row),
          entryId: projected.context.entryIds[index],
          blockIndex: matchedBlockIndex,
          before: matchedText.slice(Math.max(0, matchedAt - 80), matchedAt),
          match: matchedText.slice(matchedAt, matchedAt + query.length),
          after: matchedText.slice(matchedAt + query.length, matchedAt + query.length + 80),
        });
        if (response.results.length >= CODEX_SEARCH_MAX_RESULTS && i < candidates.length - 1) incompleteReasons.add("history_or_source_incomplete");
        found = true; break;
      }
      if (!found) appendTitleMatch();
    } catch {
      incompleteReasons.add("history_or_source_incomplete");
      if (!searchSignal.aborted && Date.now() < deadline) readErrors++;
      // The title and cwd came from the fresh catalog page, so they remain
      // searchable when loading message history fails or times out.
      appendTitleMatch();
    }
  }
  await assertCurrentCodexSource(source);
  if (incompleteReasons.size > 0) {
    response.truncated = true;
    // Codex history/catalog APIs do not expose enough detail to attribute every
    // partial result to one limit safely. Keep the reason generic and numeric
    // coverage limited to the candidates/history pages this request attempted.
    response.coverage = {
      candidateSessions: candidates.length,
      scannedSessions,
      resultCount: response.results.length,
      readErrors,
      reasons: [...incompleteReasons],
      limits: {
        maxFiles: CODEX_SEARCH_MAX_SESSIONS,
        maxResults: CODEX_SEARCH_MAX_RESULTS,
        timeBudgetMs: CODEX_SEARCH_TIME_BUDGET_MS,
      },
    };
  }
  return response;
}
