type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type ArchiveSource = { connectionId: string; registryRevision: number };
type ArchiveSourceIdentity = { connectionId: string };
type IntentStatus = "not_started" | "pending";
type CodexArchiveIntent = ArchiveSource & {
  sessionId: string;
  taskId: string;
  intentId: string;
  action: "archive";
  status: IntentStatus;
  createdAt: number;
};
type PlanResult = { records: CodexArchiveIntent[]; conflict: CodexArchiveIntent | null };
type MarkPendingResult = "marked" | "pending" | "changed";
export type CodexArchiveBatchResult = {
  confirmed: string[];
  unconfirmed: string[];
  notStarted: string[];
  error: string | null;
};
export type CodexArchiveReconcileResult = { confirmed: string[]; unresolved: string[]; notStarted: string[] };
export interface CodexArchiveIntentStore {
  list(): Promise<CodexArchiveIntent[]>;
  ensurePlanned(intents: CodexArchiveIntent[]): Promise<PlanResult>;
  markPendingIfNotStarted(intent: CodexArchiveIntent): Promise<MarkPendingResult>;
  restoreNotStarted(intent: CodexArchiveIntent): Promise<boolean>;
  deleteIfMatch(intent: CodexArchiveIntent): Promise<boolean>;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const CODEX_ARCHIVE_SESSION_ID = new RegExp("^codex:(?:(cc_" + UUID + "):)?(" + UUID + ")$");
const ARCHIVE_READBACK_PAGE_SIZE = 100;
// Permit 1,000 full pages and one terminal empty/short page. Reaching the cap
// with another full page is incomplete and must remain unknown.
const MAX_ARCHIVE_READBACK_PAGES = 1_001;
const DB_NAME = "pi-web-codex-archive-intents";
const DB_VERSION = 1;
const STORE_NAME = "intents";
let databasePromise: Promise<IDBDatabase> | null = null;

export function codexArchiveSourceForSession(value: unknown): ArchiveSourceIdentity | null {
  if (typeof value !== "string") return null;
  const match = CODEX_ARCHIVE_SESSION_ID.exec(value);
  if (!match) return null;
  return { connectionId: match[1] ?? "legacy" };
}

export function isCodexArchiveSessionId(value: unknown): value is string {
  return codexArchiveSourceForSession(value) !== null;
}

function sourceForIntent(sessionId: string, registryRevision: number): ArchiveSource {
  const source = codexArchiveSourceForSession(sessionId);
  if (!source || !Number.isSafeInteger(registryRevision) || registryRevision < 0) throw new Error("Codex 来源或连接版本无效");
  return { connectionId: source.connectionId, registryRevision };
}

function validateIntent(value: unknown): CodexArchiveIntent {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("归档安全记录格式异常；已阻止重发");
  const row = value as Partial<CodexArchiveIntent>;
  if (!isCodexArchiveSessionId(row.sessionId) || typeof row.taskId !== "string" || !row.taskId
    || typeof row.intentId !== "string" || !row.intentId || row.action !== "archive"
    || (row.status !== "not_started" && row.status !== "pending")
    || !Number.isSafeInteger(row.createdAt) || (row.createdAt as number) < 0
    || !Number.isSafeInteger(row.registryRevision) || (row.registryRevision as number) < 0
    || row.connectionId !== codexArchiveSourceForSession(row.sessionId)?.connectionId) {
    throw new Error("归档安全记录格式异常；已阻止重发");
  }
  return row as CodexArchiveIntent;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("本地归档安全存储不可用；未发送操作"));
  });
}

function transactionResult(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(new Error("本地归档安全记录未能持久保存；未发送操作"));
    transaction.onerror = () => reject(new Error("本地归档安全存储不可用；未发送操作"));
  });
}

function openArchiveDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;
  if (typeof indexedDB === "undefined") throw new Error("本地归档安全存储不可用；未发送操作");
  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    let settled = false;
    try { request = indexedDB.open(DB_NAME, DB_VERSION); }
    catch { settled = true; reject(new Error("本地归档安全存储不可用；未发送操作")); return; }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: "sessionId" });
    };
    request.onsuccess = () => {
      const db = request.result;
      if (settled) { db.close(); return; }
      settled = true;
      db.onversionchange = () => { db.close(); databasePromise = null; };
      resolve(db);
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      reject(new Error("本地归档安全存储不可用；未发送操作"));
    };
    request.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new Error("本地归档安全存储正在升级；未发送操作"));
    };
  }).catch(error => { databasePromise = null; throw error; });
  return databasePromise;
}

/** All batch-plan and status transitions use IndexedDB read/write transactions shared by tabs. */
export function createIndexedDBCodexArchiveIntentStore(): CodexArchiveIntentStore {
  return {
    async list() {
      const db = await openArchiveDatabase();
      const transaction = db.transaction(STORE_NAME, "readonly");
      const done = transactionResult(transaction);
      const valuesPromise = requestResult(transaction.objectStore(STORE_NAME).getAll());
      const [values] = await Promise.all([valuesPromise, done]);
      if (!Array.isArray(values)) throw new Error("归档安全记录格式异常；已阻止重发");
      return values.map(validateIntent);
    },
    async ensurePlanned(intents) {
      if (!intents.length) return { records: [], conflict: null };
      const db = await openArchiveDatabase();
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const done = transactionResult(transaction);
      const objectStore = transaction.objectStore(STORE_NAME);
      const existing = new Map<string, CodexArchiveIntent>();
      const missing: CodexArchiveIntent[] = [];
      let readCount = 0;
      let conflict: CodexArchiveIntent | null = null;
      const records: CodexArchiveIntent[] = [];
      const finishReads = () => {
        if (readCount !== intents.length) return;
        for (const intent of intents) {
          const current = existing.get(intent.sessionId);
          if (current) {
            records.push(current);
            if (!conflict && (current.status !== "not_started" || current.connectionId !== intent.connectionId
              || current.registryRevision !== intent.registryRevision)) conflict = current;
          } else missing.push(intent);
        }
        // Keep every unstarted member of the selected batch durable even when
        // another tab already owns one pending item; no request starts on conflict.
        for (const intent of missing) { objectStore.add(intent); records.push(intent); }
      };
      for (const intent of intents) {
        const request = objectStore.get(intent.sessionId);
        request.onsuccess = () => {
          if (request.result !== undefined) existing.set(intent.sessionId, validateIntent(request.result));
          readCount++;
          finishReads();
        };
        request.onerror = () => { try { transaction.abort(); } catch { /* transaction already ended */ } };
      }
      await done;
      return { records, conflict };
    },
    async markPendingIfNotStarted(expected) {
      const db = await openArchiveDatabase();
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const done = transactionResult(transaction);
      const objectStore = transaction.objectStore(STORE_NAME);
      let result: MarkPendingResult = "changed";
      const request = objectStore.get(expected.sessionId);
      request.onsuccess = () => {
        if (request.result === undefined) return;
        const current = validateIntent(request.result);
        if (current.intentId !== expected.intentId || current.taskId !== expected.taskId
          || current.connectionId !== expected.connectionId || current.registryRevision !== expected.registryRevision) return;
        if (current.status === "pending") result = "pending";
        else { objectStore.put({ ...current, status: "pending" }); result = "marked"; }
      };
      request.onerror = () => { try { transaction.abort(); } catch { /* transaction already ended */ } };
      await done;
      return result;
    },
    async restoreNotStarted(expected) {
      const db = await openArchiveDatabase();
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const done = transactionResult(transaction);
      const objectStore = transaction.objectStore(STORE_NAME);
      let restored = false;
      const request = objectStore.get(expected.sessionId);
      request.onsuccess = () => {
        if (request.result === undefined) return;
        const current = validateIntent(request.result);
        if (current.intentId !== expected.intentId || current.taskId !== expected.taskId
          || current.connectionId !== expected.connectionId || current.registryRevision !== expected.registryRevision) return;
        if (current.status === "pending") objectStore.put({ ...current, status: "not_started" });
        restored = true;
      };
      request.onerror = () => { try { transaction.abort(); } catch { /* transaction already ended */ } };
      await done;
      return restored;
    },
    async deleteIfMatch(expected) {
      const db = await openArchiveDatabase();
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const done = transactionResult(transaction);
      const objectStore = transaction.objectStore(STORE_NAME);
      let removed = false;
      const request = objectStore.get(expected.sessionId);
      request.onsuccess = () => {
        if (request.result === undefined) return;
        const current = validateIntent(request.result);
        if (current.intentId === expected.intentId && current.taskId === expected.taskId
          && current.connectionId === expected.connectionId && current.registryRevision === expected.registryRevision
          && current.status === expected.status) {
          objectStore.delete(expected.sessionId);
          removed = true;
        }
      };
      request.onerror = () => { try { transaction.abort(); } catch { /* transaction already ended */ } };
      await done;
      return removed;
    },
  };
}

async function readConnectionSnapshot(call: Fetcher): Promise<{ revision: number; connections: Array<{ id: string; enabled: boolean }> }> {
  const response = await call("/api/execution-engines/connections", { cache: "no-store" });
  if (!response.ok) throw new Error("无法核对 Codex 连接身份；归档未发送");
  const body = await response.json();
  const registry = body?.registry;
  if (!registry || !Number.isSafeInteger(registry.revision) || registry.revision < 0 || !Array.isArray(registry.connections)
    || registry.connections.some((row: unknown) => !row || typeof row !== "object" || typeof (row as { id?: unknown }).id !== "string"
      || typeof (row as { enabled?: unknown }).enabled !== "boolean")) {
    throw new Error("Codex 连接身份返回格式异常；归档未发送");
  }
  return { revision: registry.revision, connections: registry.connections };
}

async function currentSourceMatches(source: ArchiveSource, call: Fetcher): Promise<boolean> {
  const snapshot = await readConnectionSnapshot(call);
  return snapshot.revision === source.registryRevision
    && snapshot.connections.some(connection => connection.id === source.connectionId && connection.enabled === true);
}

async function readArchivedSessionIds(connectionId: string, call: Fetcher): Promise<Set<string>> {
  const ids = new Set<string>();
  for (let page = 0; page < MAX_ARCHIVE_READBACK_PAGES; page++) {
    const offset = page * ARCHIVE_READBACK_PAGE_SIZE;
    const query = new URLSearchParams({
      engine: "codex",
      connectionId,
      archived: "true",
      limit: String(ARCHIVE_READBACK_PAGE_SIZE),
      offset: String(offset),
    });
    const response = await call("/api/sessions?" + query.toString(), { cache: "no-store" });
    if (!response.ok) throw new Error("Codex 归档列表暂不可用；未知结果仍锁定");
    const body = await response.json();
    const rows = body?.sessions;
    if (!Array.isArray(rows) || (Array.isArray(body.unavailableHosts) && body.unavailableHosts.length > 0)
      || rows.length > ARCHIVE_READBACK_PAGE_SIZE
      || rows.some((row: unknown) => !row || typeof row !== "object" || typeof (row as { id?: unknown }).id !== "string"
        || (row as { archived?: unknown }).archived !== true)) {
      throw new Error("Codex 归档列表不完整；未知结果仍锁定");
    }
    for (const row of rows as Array<{ id: string }>) {
      if (ids.has(row.id)) throw new Error("Codex 归档列表分页重复；未知结果仍锁定");
      ids.add(row.id);
    }
    if (rows.length < ARCHIVE_READBACK_PAGE_SIZE) return ids;
  }
  throw new Error("Codex 归档列表页数超出安全上限；未知结果仍锁定");
}

type Readback = "archived" | "not_archived" | "source_changed";
async function readbackAtSameSource(sessionId: string, source: ArchiveSource, call: Fetcher): Promise<Readback> {
  if (!await currentSourceMatches(source, call)) return "source_changed";
  const ids = await readArchivedSessionIds(source.connectionId, call);
  if (!await currentSourceMatches(source, call)) return "source_changed";
  return ids.has(sessionId) ? "archived" : "not_archived";
}

function randomHexId(): string {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi || typeof cryptoApi.getRandomValues !== "function") throw new Error("无法创建归档安全记录；未发送操作");
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function sameSource(left: ArchiveSource, right: ArchiveSource): boolean {
  return left.connectionId === right.connectionId && left.registryRevision === right.registryRevision;
}

async function reconcileIntent(intent: CodexArchiveIntent, call: Fetcher, store: CodexArchiveIntentStore): Promise<boolean> {
  if (intent.status !== "pending") return false;
  const source = sourceForIntent(intent.sessionId, intent.registryRevision);
  if (!sameSource(source, intent)) return false;
  const readback = await readbackAtSameSource(intent.sessionId, source, call);
  if (readback !== "archived") return false;
  try { await store.deleteIfMatch(intent); } catch { /* Positive readback remains authoritative; the pending row still blocks writes. */ }
  return true;
}

export async function reconcileCodexArchiveIntents(
  ids?: string[],
  options: { call?: Fetcher; store?: CodexArchiveIntentStore } = {},
): Promise<CodexArchiveReconcileResult> {
  const call = options.call ?? fetch;
  const store = options.store ?? createIndexedDBCodexArchiveIntentStore();
  const wanted = ids ? new Set(ids) : null;
  const intents = await store.list();
  const confirmed: string[] = [];
  const unresolved: string[] = [];
  const notStarted: string[] = [];
  for (const intent of intents) {
    if (wanted && !wanted.has(intent.sessionId)) continue;
    if (intent.status === "not_started") { notStarted.push(intent.sessionId); continue; }
    try {
      if (await reconcileIntent(intent, call, store)) confirmed.push(intent.sessionId);
      else unresolved.push(intent.sessionId);
    } catch {
      unresolved.push(intent.sessionId);
    }
  }
  return { confirmed, unresolved, notStarted };
}

function result(confirmed: string[], unconfirmed: string[], notStarted: string[], error: string | null): CodexArchiveBatchResult {
  return { confirmed, unconfirmed, notStarted, error };
}

/** Persist the entire selected plan, then atomically mark each item pending before PATCH. */
export async function archiveCodexBatch(
  ids: string[],
  options: { call?: Fetcher; store?: CodexArchiveIntentStore } = {},
): Promise<CodexArchiveBatchResult> {
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || new Set(ids).size !== ids.length || ids.some(id => !isCodexArchiveSessionId(id))) {
    throw new Error("请选择有效的 Codex 会话");
  }
  const call = options.call ?? fetch;
  const store = options.store ?? createIndexedDBCodexArchiveIntentStore();
  const confirmed: string[] = [];
  let stored: CodexArchiveIntent[];
  try { stored = await store.list(); }
  catch (error) { return result([], [], ids, error instanceof Error ? error.message : "无法读取归档安全记录；未发送操作"); }
  const previous = new Map(stored.map(row => [row.sessionId, row]));

  // Resolve all prior unknowns first. A planned/not-started row never triggers a readback or write by itself.
  const unresolved: string[] = [];
  for (const sessionId of ids) {
    const intent = previous.get(sessionId);
    if (intent?.status !== "pending") continue;
    try {
      if (await reconcileIntent(intent, call, store)) confirmed.push(sessionId);
      else unresolved.push(sessionId);
    } catch { unresolved.push(sessionId); }
  }
  if (unresolved.length) {
    const notStarted = ids.filter(sessionId => !confirmed.includes(sessionId) && !unresolved.includes(sessionId));
    return result(confirmed, unresolved, notStarted, "未知结果仍锁定；只读归档列表未能在相同来源和版本下正向确认");
  }

  const candidates = ids.filter(sessionId => !confirmed.includes(sessionId));
  if (!candidates.length) return result(confirmed, [], [], null);
  let snapshot: Awaited<ReturnType<typeof readConnectionSnapshot>>;
  try { snapshot = await readConnectionSnapshot(call); }
  catch (error) { return result(confirmed, [], candidates, error instanceof Error ? error.message : "连接身份核对失败；未发送操作"); }

  const sourceById = new Map<string, ArchiveSource>();
  for (const sessionId of candidates) {
    const connectionId = codexArchiveSourceForSession(sessionId)!.connectionId;
    const source = { connectionId, registryRevision: snapshot.revision };
    if (!snapshot.connections.some(connection => connection.id === connectionId && connection.enabled === true)) {
      return result(confirmed, [], candidates, "所选 Codex 来源不存在或已停用；未发送操作");
    }
    const prior = previous.get(sessionId);
    if (prior && prior.status !== "not_started") {
      return result(confirmed, [], candidates, "已有任务状态待核对；未发送操作");
    }
    if (prior && !sameSource(prior, source)) {
      // This intent was never dispatched. Delete only if its status is still
      // not_started, so another tab cannot start it between inspection and cleanup.
      try {
        if (!await store.deleteIfMatch(prior)) return result(confirmed, [sessionId], candidates.filter(id => id !== sessionId), "已有任务状态已变化；请只读核对");
        previous.delete(sessionId);
      } catch {
        return result(confirmed, [sessionId], candidates.filter(id => id !== sessionId), "无法核验旧任务状态；请只读核对");
      }
    }
    sourceById.set(sessionId, source);
  }

  const needsPlan: string[] = [];
  for (const sessionId of candidates) {
    const source = sourceById.get(sessionId)!;
    let readback: Readback;
    try { readback = await readbackAtSameSource(sessionId, source, call); }
    catch (error) { return result(confirmed, [], candidates, error instanceof Error ? error.message : "归档列表核对失败；未发送操作"); }
    if (readback === "source_changed") return result(confirmed, [], candidates, "Codex 来源版本已变化；未发送操作");
    if (readback === "archived") {
      confirmed.push(sessionId);
      const prior = previous.get(sessionId);
      if (prior) { try { await store.deleteIfMatch(prior); } catch { /* The positive readback still confirms this item. */ } }
    } else needsPlan.push(sessionId);
  }
  if (!needsPlan.length) return result(confirmed, [], [], null);

  let newTaskId: string;
  try { newTaskId = randomHexId(); }
  catch (error) { return result(confirmed, [], needsPlan, error instanceof Error ? error.message : "无法创建归档任务记录；未发送操作"); }
  const planned = needsPlan.map(sessionId => previous.get(sessionId) ?? {
    sessionId,
    ...sourceById.get(sessionId)!,
    taskId: newTaskId,
    intentId: randomHexId(),
    action: "archive" as const,
    status: "not_started" as const,
    createdAt: Date.now(),
  });

  let plan: PlanResult;
  try { plan = await store.ensurePlanned(planned); }
  catch (error) { return result(confirmed, [], needsPlan, error instanceof Error ? error.message : "整批归档意图未能持久保存；未发送操作"); }
  if (plan.conflict) {
    if (plan.conflict.status === "pending") {
      let resolved = false;
      try { resolved = await reconcileIntent(plan.conflict, call, store); } catch { /* retain pending state */ }
      if (resolved) confirmed.push(plan.conflict.sessionId);
      else return result(confirmed, [plan.conflict.sessionId], needsPlan.filter(sessionId => sessionId !== plan.conflict!.sessionId), "另一个标签页已有未确认归档；未重复发送");
    } else return result(confirmed, [], needsPlan, "另一个标签页正在准备同一归档任务；未发送操作");
  }
  const planById = new Map(plan.records.map(row => [row.sessionId, row]));
  for (let index = 0; index < needsPlan.length; index++) {
    const sessionId = needsPlan[index];
    if (confirmed.includes(sessionId)) continue;
    const plannedIntent = planById.get(sessionId);
    if (!plannedIntent) return result(confirmed, [], needsPlan.slice(index), "整批归档意图不完整；未发送操作");
    let pendingIntent = plannedIntent;
    let marked: MarkPendingResult;
    try { marked = await store.markPendingIfNotStarted(plannedIntent); }
    catch (error) { return result(confirmed, [], needsPlan.slice(index), error instanceof Error ? error.message : "归档发送意图未能持久保存；未发送操作"); }
    if (marked === "pending") {
      let current: CodexArchiveIntent | undefined;
      try { current = (await store.list()).find(row => row.sessionId === sessionId); }
      catch { return result(confirmed, [sessionId], needsPlan.slice(index + 1), "无法读取其他标签页的归档状态；该项目继续锁定"); }
      try {
        if (current && await reconcileIntent(current, call, store)) { confirmed.push(sessionId); continue; }
      } catch { /* A readback failure keeps the pending item locked. */ }
      return result(confirmed, [sessionId], needsPlan.slice(index + 1), "该项目已由其他标签页领取；未重复发送");
    }
    if (marked !== "marked") return result(confirmed, [], needsPlan.slice(index), "归档任务状态已变化；未发送操作");
    pendingIntent = { ...plannedIntent, status: "pending" };
    try {
      const response = await call("/api/sessions/" + encodeURIComponent(sessionId), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "archive", expectedSource: sourceById.get(sessionId) }),
      });
      let receipt: any;
      try { receipt = await response.json(); }
      catch { throw new Error("归档回执未确认；该项目已锁定，未自动重发"); }
      if (receipt?.accepted === false) {
        let restored = false;
        try { restored = await store.restoreNotStarted(pendingIntent); } catch { /* Keep the safer pending state if persistence fails. */ }
        if (restored) return result(confirmed, [], needsPlan.slice(index), typeof receipt.error === "string" ? receipt.error : "服务端确认未派发；该项及后续项目均未开始");
        return result(confirmed, [sessionId], needsPlan.slice(index + 1), "服务端确认未派发，但本地状态恢复失败；该项继续锁定");
      }
      if (!response.ok) throw new Error("归档回执未确认；该项目已锁定，未自动重发");
      const actualSource = receipt?.source;
      const expectedSource = sourceById.get(sessionId)!;
      if (receipt?.ok !== true || receipt?.session?.id !== sessionId || receipt?.session?.archived !== true
        || actualSource?.connectionId !== expectedSource.connectionId || actualSource?.registryRevision !== expectedSource.registryRevision) {
        throw new Error("归档回执与会话或连接来源不匹配；该项目已锁定，未自动重发");
      }
      confirmed.push(sessionId);
      try { await store.deleteIfMatch(pendingIntent); } catch { /* Explicit confirmation is authoritative; the persisted row prevents blind retry. */ }
    } catch (error) {
      return result(confirmed, [sessionId], needsPlan.slice(index + 1), error instanceof Error ? error.message : "归档结果未知；该项目已锁定，未自动重发");
    }
  }
  return result(confirmed, [], [], null);
}
