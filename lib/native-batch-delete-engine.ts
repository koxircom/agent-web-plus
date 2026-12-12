/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Lazy-loaded durable IDB batch-delete job recovery & streaming frame executor
 * extracted from enhancement module 05.
 */

export const BATCH_DELETE_JOBS_KEY = "pi-web:batch-delete-recovery:v1";
export const BATCH_DELETE_DB_NAME = "pi-web-session-batch-delete-v2";
export const BATCH_DELETE_DB_VERSION = 1;
export const BATCH_DELETE_STORES = ["jobs", "targets", "legacyImports"];

export function sameBatchIdList(left: any, right: any): boolean {
  return (
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((id: any, index: number) => id === right[index])
  );
}

export function validateLegacyBatchDeleteJobs(raw: string): Array<{ id: string; ids: string[]; unresolved: string[] }> {
  let jobs: any;
  try {
    jobs = JSON.parse(raw);
  } catch {
    throw new Error("旧删除任务记录无法核验");
  }
  if (!Array.isArray(jobs)) throw new Error("旧删除任务记录无法核验");
  for (const job of jobs) {
    if (
      !job ||
      !/^[a-f0-9]{32}$/.test(job.id) ||
      !Array.isArray(job.ids) ||
      !job.ids.length ||
      job.ids.some((id: any) => typeof id !== "string" || !id) ||
      new Set(job.ids).size !== job.ids.length ||
      !Array.isArray(job.unresolved) ||
      new Set(job.unresolved).size !== job.unresolved.length ||
      job.unresolved.some((id: any) => !job.ids.includes(id))
    ) {
      throw new Error("旧删除任务记录无法核验");
    }
  }
  return jobs;
}

export function createBatchDeleteController(deps: {
  window?: any;
  localStorage?: any;
  indexedDB?: any;
  cryptoObj?: any;
  fetchFn?: typeof fetch;
  consoleWarn?: (...args: any[]) => void;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  AbortControllerCtor?: typeof AbortController;
  isPluginEnabled?: (id: string) => boolean;
  getBatchDeleteInFlight: () => boolean;
  setBatchDeleteInFlight: (v: boolean) => void;
  getSelectedSessionBatchIds: () => Set<string>;
  getCurrentSessionId: () => string | null;
  markSessionAsDeleted: (id: string, ttlMs?: number, rerender?: boolean) => void;
  markSessionDeleteConfirmed: (id: string) => void;
  cleanupDeletedSessionEverywhere: (id: string) => void;
  cleanupSessionUploadedFiles: (id: string) => Promise<any> | void;
  restoreSessionDeleteState: (id: string, rerender?: boolean) => void;
  resetBatchRangeState: () => void;
  setSessionBatchMode: (active: boolean) => void;
  notifyNativeSessionBatchState: () => void;
  requestSessionListRefresh: (loading?: boolean, force?: boolean) => void;
  showToast: (msg: string, icon?: any, durationMs?: number) => void;
  sessionDeleteIcon?: any;
  createBatchDeleteJobId?: () => string;
  reserveBatchDeleteJob?: (job: any) => Promise<any>;
  updateBatchDeleteJob?: (jobId: string, unresolved: string[]) => Promise<any>;
  listPendingBatchDeleteJobs?: () => Promise<any[]>;
}) {
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
  const storage = deps.localStorage !== undefined
    ? deps.localStorage
    : (win.localStorage ?? (typeof localStorage !== "undefined" ? localStorage : null));
  const fetchImpl = deps.fetchFn ?? fetch;
  const warn = deps.consoleWarn ?? ((...a: any[]) => console.warn(...a));
  const setTimer = deps.setTimeoutFn ?? setTimeout;
  const clearTimer = deps.clearTimeoutFn ?? clearTimeout;
  const AbortCtrl = deps.AbortControllerCtor ?? AbortController;

  function openBatchDeleteRecoveryDb(): Promise<any> {
    return new Promise((resolve, reject) => {
      const idb = deps.indexedDB ?? win.indexedDB;
      if (!idb || typeof idb.open !== "function") {
        reject(new Error("IndexedDB 不可用"));
        return;
      }
      let settled = false;
      const timer = setTimer(() => {
        if (settled) return;
        settled = true;
        reject(new Error("删除任务存储打开超时"));
      }, 10000);
      let request: any;
      try {
        request = idb.open(BATCH_DELETE_DB_NAME, BATCH_DELETE_DB_VERSION);
      } catch (error) {
        clearTimer(timer);
        reject(error);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("jobs")) db.createObjectStore("jobs", { keyPath: "id" });
        if (!db.objectStoreNames.contains("targets")) db.createObjectStore("targets", { keyPath: "id" });
        if (!db.objectStoreNames.contains("legacyImports")) db.createObjectStore("legacyImports", { keyPath: "id" });
      };
      request.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimer(timer);
        reject(request.error || new Error("删除任务存储不可用"));
      };
      request.onblocked = () => {
        if (settled) return;
        settled = true;
        clearTimer(timer);
        reject(new Error("删除任务存储被其他页面锁定"));
      };
      request.onsuccess = () => {
        if (settled) {
          request.result.close();
          return;
        }
        settled = true;
        clearTimer(timer);
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
    });
  }

  async function migrateLegacyBatchDeleteRecovery(db: any): Promise<void> {
    let raw: string | null;
    try {
      raw = storage ? storage.getItem(BATCH_DELETE_JOBS_KEY) : null;
    } catch {
      throw new Error("旧删除任务记录无法读取");
    }
    if (raw === null) return;
    const legacyJobs = validateLegacyBatchDeleteJobs(raw);
    await new Promise<void>((resolve, reject) => {
      let failure: any = null;
      let tx: any;
      try {
        tx = db.transaction(BATCH_DELETE_STORES, "readwrite");
      } catch (error) {
        reject(error);
        return;
      }
      const jobsStore = tx.objectStore("jobs");
      const targetsStore = tx.objectStore("targets");
      const importsStore = tx.objectStore("legacyImports");
      let index = 0;
      const abort = (error?: any) => {
        if (failure) return;
        failure = error || new Error("旧删除任务迁移冲突");
        try { tx.abort(); } catch {}
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        failure = failure || tx.error || new Error("旧删除任务迁移失败");
      };
      tx.onabort = () => reject(failure || tx.error || new Error("旧删除任务迁移失败"));
      const next = () => {
        if (index >= legacyJobs.length) return;
        const legacy = legacyJobs[index++];
        const markerRequest = importsStore.get(legacy.id);
        markerRequest.onerror = () => abort(markerRequest.error);
        markerRequest.onsuccess = () => {
          if (markerRequest.result) {
            next();
            return;
          }
          const existingRequest = jobsStore.get(legacy.id);
          existingRequest.onerror = () => abort(existingRequest.error);
          existingRequest.onsuccess = () => {
            const existing = existingRequest.result;
            if (existing) {
              if (!sameBatchIdList(existing.ids, legacy.ids)) {
                abort(new Error("旧删除任务标识与本地任务冲突"));
                return;
              }
              importsStore.put({ id: legacy.id, source: "localStorage-v1", importedAt: Date.now(), ids: legacy.ids });
              next();
              return;
            }
            const unresolved = [...legacy.unresolved];
            if (!unresolved.length) {
              importsStore.put({ id: legacy.id, source: "localStorage-v1", importedAt: Date.now(), ids: legacy.ids });
              next();
              return;
            }
            let remaining = unresolved.length;
            let conflict: any = null;
            const finishChecks = () => {
              if (--remaining !== 0) return;
              if (conflict) {
                abort(conflict);
                return;
              }
              const imported = {
                id: legacy.id,
                ids: [...legacy.ids],
                unresolved,
                status: "pending",
                createdAt: Date.now(),
                legacyImported: true,
              };
              jobsStore.add(imported);
              for (const id of unresolved) targetsStore.add({ id, jobId: legacy.id });
              importsStore.add({ id: legacy.id, source: "localStorage-v1", importedAt: Date.now(), ids: legacy.ids });
              next();
            };
            for (const id of unresolved) {
              const targetRequest = targetsStore.get(id);
              targetRequest.onerror = () => abort(targetRequest.error);
              targetRequest.onsuccess = () => {
                if (targetRequest.result) conflict = new Error("旧删除任务与现有目标锁冲突");
                finishChecks();
              };
            }
          };
        };
      };
      next();
    });
  }

  function defaultCreateBatchDeleteJobId(): string {
    const bytes = new Uint8Array(16);
    const cryptoObj = deps.cryptoObj ?? globalThis.crypto;
    if (!cryptoObj?.getRandomValues) throw new Error("无法安全生成删除任务标识");
    cryptoObj.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function defaultReserveBatchDeleteJob(job: any): Promise<any> {
    const db = await openBatchDeleteRecoveryDb();
    try {
      await migrateLegacyBatchDeleteRecovery(db);
      return await new Promise((resolve, reject) => {
        let failure: any = null;
        let tx: any;
        try {
          tx = db.transaction(["jobs", "targets"], "readwrite");
        } catch (error) {
          reject(error);
          return;
        }
        const jobsStore = tx.objectStore("jobs");
        const targetsStore = tx.objectStore("targets");
        let outcome: any = null;
        let remaining = job.unresolved.length;
        const locks = new Array(remaining);
        const abort = (error?: any) => {
          if (failure) return;
          failure = error || new Error("删除任务保存失败");
          try { tx.abort(); } catch {}
        };
        tx.oncomplete = () => resolve(outcome);
        tx.onerror = () => {
          failure = failure || tx.error || new Error("删除任务保存失败");
        };
        tx.onabort = () => reject(failure || tx.error || new Error("删除任务保存失败"));
        const afterTargets = () => {
          const conflictingIds = Array.from(new Set(locks.filter(Boolean).map((lock: any) => lock.jobId)));
          if (conflictingIds.length) {
            const existingJobs: any[] = [];
            let left = conflictingIds.length;
            for (const conflictId of conflictingIds) {
              const request = jobsStore.get(conflictId);
              request.onerror = () => abort(request.error);
              request.onsuccess = () => {
                const existing = request.result;
                if (!existing || !Array.isArray(existing.unresolved)) {
                  abort(new Error("目标已有删除锁，但原任务记录缺失"));
                  return;
                }
                existingJobs.push(existing);
                if (--left === 0) {
                  const inconsistent = locks.some(
                    (lock: any) =>
                      lock &&
                      !existingJobs.some(
                        (existing) => existing.id === lock.jobId && existing.unresolved.includes(lock.id),
                      ),
                  );
                  if (inconsistent) {
                    abort(new Error("删除任务目标锁无法核验"));
                    return;
                  }
                  outcome = { kind: "locked", jobs: existingJobs };
                }
              };
            }
            return;
          }
          const collisionRequest = jobsStore.get(job.id);
          collisionRequest.onerror = () => abort(collisionRequest.error);
          collisionRequest.onsuccess = () => {
            if (collisionRequest.result) {
              abort(new Error("删除任务标识已存在"));
              return;
            }
            jobsStore.add(job);
            for (const id of job.unresolved) targetsStore.add({ id, jobId: job.id });
            outcome = { kind: "created", job };
          };
        };
        if (!remaining) {
          afterTargets();
          return;
        }
        job.unresolved.forEach((id: string, index: number) => {
          const request = targetsStore.get(id);
          request.onerror = () => abort(request.error);
          request.onsuccess = () => {
            locks[index] = request.result || null;
            if (--remaining === 0) afterTargets();
          };
        });
      });
    } finally {
      db.close();
    }
  }

  async function defaultUpdateBatchDeleteJob(jobId: string, unresolvedIds: string[]): Promise<any> {
    const db = await openBatchDeleteRecoveryDb();
    try {
      await migrateLegacyBatchDeleteRecovery(db);
      return await new Promise((resolve, reject) => {
        let failure: any = null;
        let tx: any;
        try {
          tx = db.transaction(["jobs", "targets"], "readwrite");
        } catch (error) {
          reject(error);
          return;
        }
        const jobsStore = tx.objectStore("jobs");
        const targetsStore = tx.objectStore("targets");
        let outcome = false;
        const abort = (error?: any) => {
          if (failure) return;
          failure = error || new Error("删除任务状态无法保存");
          try { tx.abort(); } catch {}
        };
        tx.oncomplete = () => resolve(outcome);
        tx.onerror = () => {
          failure = failure || tx.error || new Error("删除任务状态无法保存");
        };
        tx.onabort = () => reject(failure || tx.error || new Error("删除任务状态无法保存"));
        const jobRequest = jobsStore.get(jobId);
        jobRequest.onerror = () => abort(jobRequest.error);
        jobRequest.onsuccess = () => {
          const job = jobRequest.result;
          if (!job || !Array.isArray(job.ids) || unresolvedIds.some((id) => !job.ids.includes(id))) {
            abort(new Error("删除任务原始记录无法核验"));
            return;
          }
          const unresolved = Array.from(new Set(unresolvedIds));
          let remaining = job.ids.length;
          const targetRows: any[] = [];
          const finish = () => {
            if (--remaining !== 0) return;
            for (let index = 0; index < job.ids.length; index++) {
              const row = targetRows[index];
              if (row && row.jobId !== jobId) {
                abort(new Error("删除任务目标锁被其他任务占用"));
                return;
              }
            }
            for (let index = 0; index < job.ids.length; index++) {
              const id = job.ids[index];
              const row = targetRows[index];
              if (unresolved.includes(id)) targetsStore.put({ id, jobId });
              else if (row?.jobId === jobId) targetsStore.delete(id);
            }
            if (unresolved.length) jobsStore.put({ ...job, unresolved, status: "unknown" });
            else jobsStore.delete(jobId);
            outcome = true;
          };
          for (const id of job.ids) {
            const request = targetsStore.get(id);
            request.onerror = () => abort(request.error);
            request.onsuccess = () => {
              targetRows[job.ids.indexOf(id)] = request.result || null;
              finish();
            };
          }
        };
      });
    } finally {
      db.close();
    }
  }

  async function defaultListPendingBatchDeleteJobs(): Promise<any[]> {
    const db = await openBatchDeleteRecoveryDb();
    try {
      await migrateLegacyBatchDeleteRecovery(db);
      return await new Promise((resolve, reject) => {
        let tx: any;
        try {
          tx = db.transaction("jobs", "readonly");
        } catch (error) {
          reject(error);
          return;
        }
        const request = tx.objectStore("jobs").getAll();
        let value: any[] = [];
        request.onerror = () => reject(request.error || new Error("删除任务无法读取"));
        request.onsuccess = () => {
          value = (request.result || []).filter((job: any) => Array.isArray(job.unresolved) && job.unresolved.length);
        };
        tx.oncomplete = () => resolve(value);
        tx.onerror = () => reject(tx.error || new Error("删除任务无法读取"));
        tx.onabort = () => reject(tx.error || new Error("删除任务无法读取"));
      });
    } finally {
      db.close();
    }
  }

  const getJobIdFn = deps.createBatchDeleteJobId ?? defaultCreateBatchDeleteJobId;
  const reserveJobFn = deps.reserveBatchDeleteJob ?? defaultReserveBatchDeleteJob;
  const updateJobFn = deps.updateBatchDeleteJob ?? defaultUpdateBatchDeleteJob;
  const listJobsFn = deps.listPendingBatchDeleteJobs ?? defaultListPendingBatchDeleteJobs;

  async function readBatchDeleteJob(job: any, confirmBtn: any): Promise<any> {
    let cursor = 0;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const controller = new AbortCtrl();
      const timer = setTimer(() => controller.abort(), 8000);
      let payload: any;
      try {
        const url = "/api/sessions/batch-delete/jobs/" + encodeURIComponent(job.id) + "/events?after=" + cursor;
        const response = await fetchImpl(url, {
          headers: { Accept: "application/json" },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("删除任务暂时无法核对");
        payload = await response.json();
      } finally {
        clearTimer(timer);
      }
      if (
        !payload ||
        payload.id !== job.id ||
        !Array.isArray(payload.ids) ||
        JSON.stringify(payload.ids) !== JSON.stringify(job.ids) ||
        !Array.isArray(payload.frames)
      ) {
        throw new Error("删除任务回执无法核验");
      }
      for (const event of payload.frames) {
        if (!event || event.seq !== cursor + 1 || !event.frame || typeof event.frame.type !== "string") {
          throw new Error("删除任务进度无法核验");
        }
        cursor = event.seq;
        if (event.frame.type === "done") return event.frame;
      }
      if (confirmBtn) confirmBtn.textContent = "正在删除 (" + (Number(payload.processed) || 0) + "/" + job.ids.length + ")...";
      if (payload.frames.length === 256) continue;
      await new Promise((resolve) => setTimer(resolve, 700));
    }
    throw new Error("删除任务仍在执行或暂时无法核对");
  }

  async function resolveBatchDeleteJob(job: any, confirmBtn: any): Promise<{
    done: boolean;
    unknown: Set<string>;
    notDeleted: Set<string>;
    confirmed: Set<string>;
    recoverySaved: boolean;
  }> {
    const tracked = new Set<string>(job.unresolved);
    const activeSessionId = deps.getCurrentSessionId();
    for (const sid of tracked) deps.markSessionAsDeleted(sid, 60000, false);
    try { win.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
    let done: any = null;
    try {
      done = await readBatchDeleteJob(job, confirmBtn);
    } catch (error: any) {
      warn("[pi-enh] Batch deletion receipt unavailable:", error?.message || String(error));
    }
    const rows = new Map<string, any>();
    if (done && Array.isArray(done.results)) {
      for (const row of done.results) {
        if (
          !row ||
          !tracked.has(row.id) ||
          rows.has(row.id) ||
          !["deleted", "missing", "failed", "unknown", "not_started"].includes(row.state)
        ) {
          continue;
        }
        rows.set(row.id, row);
      }
    }
    const confirmed = new Set<string>();
    const unknown = new Set<string>();
    const notDeleted = new Set<string>();
    for (const sid of tracked) {
      const row = rows.get(sid);
      if (row?.ok === true && (row.state === "deleted" || row.state === "missing")) confirmed.add(sid);
      else if (done && (row?.state === "failed" || row?.state === "not_started")) notDeleted.add(sid);
      else unknown.add(sid);
    }
    let recoverySaved = false;
    try {
      recoverySaved = Boolean(await updateJobFn(job.id, Array.from(unknown)));
    } catch {
      warn("[pi-enh] Batch deletion recovery lock could not be updated");
    }
    const selected = deps.getSelectedSessionBatchIds();
    const allConfirmedIds = new Set<string>(confirmed);
    if (Array.isArray(done?.deletedSessionIds)) {
      for (const sid of done.deletedSessionIds) {
        if (typeof sid === "string" && sid) allConfirmedIds.add(sid);
      }
    }
    for (const sid of allConfirmedIds) {
      deps.markSessionAsDeleted(sid, 60000, false);
      deps.markSessionDeleteConfirmed(sid);
      selected.delete(sid);
      deps.cleanupDeletedSessionEverywhere(sid);
      try { win.__PI_ENH_SESSION_DELETED__?.(sid); } catch {}
      try { void Promise.resolve(deps.cleanupSessionUploadedFiles(sid)).catch(() => {}); } catch {}
    }
    for (const sid of [...notDeleted, ...unknown]) {
      deps.restoreSessionDeleteState(sid, false);
      selected.add(sid);
    }
    deps.resetBatchRangeState();
    if (activeSessionId && allConfirmedIds.has(activeSessionId)) {
      try { win.history?.replaceState?.(null, "", "/"); } catch {}
    }
    return { done: Boolean(done), unknown, notDeleted, confirmed, recoverySaved };
  }

  async function executeBatchDeleteSessions(targetIds: string[] = Array.from(deps.getSelectedSessionBatchIds()), confirmBtn: any = null): Promise<boolean> {
    if (deps.getBatchDeleteInFlight() || !Array.isArray(targetIds) || targetIds.length === 0) return false;
    targetIds = Array.from(new Set(targetIds));
    if (targetIds.length > 10000) {
      deps.showToast("每批最多处理 10000 个会话。", deps.sessionDeleteIcon);
      return false;
    }
    let job: any;
    let reservation: any;
    try {
      job = { id: getJobIdFn(), ids: [...targetIds], unresolved: [...targetIds], status: "pending", createdAt: Date.now() };
      reservation = await reserveJobFn(job);
    } catch {
      deps.showToast("无法安全保存或读取删除任务，未发送删除请求。", deps.sessionDeleteIcon);
      return false;
    }
    const selected = deps.getSelectedSessionBatchIds();
    deps.setBatchDeleteInFlight(true);
    deps.notifyNativeSessionBatchState();
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.textContent = "正在核对删除任务 (0/" + targetIds.length + ")...";
    }
    await new Promise((resolve) => setTimer(resolve, 0));
    if (reservation.kind === "locked") {
      const conflicts = reservation.jobs || [];
      if (conflicts.length) {
        for (const existing of conflicts) await resolveBatchDeleteJob(existing, confirmBtn);
      } else {
        for (const id of targetIds) selected.add(id);
      }
      deps.resetBatchRangeState();
      deps.setBatchDeleteInFlight(false);
      deps.notifyNativeSessionBatchState();
      try { win.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
      deps.requestSessionListRefresh(false, true);
      deps.showToast("这些会话已有未确认删除任务，已查询原任务；本次没有再次提交删除。", deps.sessionDeleteIcon);
      return false;
    }
    if (reservation.kind !== "created" || !reservation.job) {
      deps.setBatchDeleteInFlight(false);
      deps.notifyNativeSessionBatchState();
      deps.showToast("删除任务状态无法核验，未发送删除请求。", deps.sessionDeleteIcon);
      return false;
    }
    job = reservation.job;
    let rejected = false;
    let rejectMessage = "";
    try {
      const controller = new AbortCtrl();
      const timer = setTimer(() => controller.abort(), 8000);
      try {
        const response = await fetchImpl("/api/sessions/batch-delete/jobs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: job.id, ids: job.ids }),
          signal: controller.signal,
        });
        if (!response.ok) {
          let body: any = null;
          try { body = await response.json(); } catch {}
          if ([400, 409].includes(response.status) && body?.accepted === false) {
            rejected = true;
            rejectMessage = body.error || "删除任务被明确拒绝";
          }
        }
      } catch {
        /* Admission may have succeeded: only read this job ID. */
      } finally {
        clearTimer(timer);
      }
    } catch {
      /* Never remove the durable intent on an uncertain POST. */
    }
    let result: { confirmed: Set<string>; unknown: Set<string>; notDeleted: Set<string>; done: boolean; recoverySaved: boolean };
    if (rejected) {
      try {
        await updateJobFn(job.id, []);
        result = { confirmed: new Set(), unknown: new Set(), notDeleted: new Set(job.ids), done: true, recoverySaved: true };
      } catch {
        result = { confirmed: new Set(), unknown: new Set(job.ids), notDeleted: new Set(), done: false, recoverySaved: false };
      }
    } else {
      result = await resolveBatchDeleteJob(job, confirmBtn);
    }
    deps.setBatchDeleteInFlight(false);
    if (selected.size === 0) deps.setSessionBatchMode(false);
    else deps.notifyNativeSessionBatchState();
    try { win.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
    deps.notifyNativeSessionBatchState();
    deps.requestSessionListRefresh(false, true);
    if (result.unknown.size) {
      deps.showToast(
        "已确认删除 " + result.confirmed.size + " 个，" + result.unknown.size + " 个结果待核对；未重复发送删除请求。",
        deps.sessionDeleteIcon,
      );
    } else if (result.notDeleted.size) {
      deps.showToast(
        "已删除 " + result.confirmed.size + " 个，" + result.notDeleted.size + " 个确定未删除或未执行，已保留选择。" + (rejectMessage ? " " + rejectMessage : ""),
        deps.sessionDeleteIcon,
      );
    } else {
      deps.showToast("已成功彻底删除 " + result.confirmed.size + " 个会话", deps.sessionDeleteIcon);
    }
    return true;
  }

  async function resumeBatchDeleteJobs(): Promise<void> {
    if (deps.isPluginEnabled && !deps.isPluginEnabled("session-batch-actions")) return;
    let pending: any[];
    try {
      pending = await listJobsFn();
    } catch {
      deps.showToast("删除任务恢复记录无法核验；不会重新发送删除请求。", deps.sessionDeleteIcon);
      return;
    }
    const selected = deps.getSelectedSessionBatchIds();
    for (const job of pending) {
      if (deps.getBatchDeleteInFlight()) return;
      deps.setSessionBatchMode(true);
      for (const id of job.unresolved) selected.add(id);
      deps.notifyNativeSessionBatchState();
      await executeBatchDeleteSessions(job.unresolved);
    }
  }

  return {
    openBatchDeleteRecoveryDb,
    sameBatchIdList,
    validateLegacyBatchDeleteJobs,
    migrateLegacyBatchDeleteRecovery,
    defaultCreateBatchDeleteJobId,
    defaultReserveBatchDeleteJob,
    defaultUpdateBatchDeleteJob,
    defaultListPendingBatchDeleteJobs,
    readBatchDeleteJob,
    resolveBatchDeleteJob,
    executeBatchDeleteSessions,
    resumeBatchDeleteJobs,
  };
}


export function computeBatchRangeSelectionImpl(orderedIds: string[], selectedIds: Set<string>, anchorId: string | null, clickedId: string, targetChecked?: boolean): Set<string> {
  const result = new Set(selectedIds);
  if (!clickedId || !Array.isArray(orderedIds)) return result;
  const anchorIdx = anchorId ? orderedIds.indexOf(anchorId) : -1;
  const clickIdx = orderedIds.indexOf(clickedId);
  if (anchorIdx < 0 || clickIdx < 0) return result;
  const start = Math.min(anchorIdx, clickIdx);
  const end = Math.max(anchorIdx, clickIdx);
  for (let i = start; i <= end; i += 1) {
    if (targetChecked) result.add(orderedIds[i]);
    else result.delete(orderedIds[i]);
  }
  return result;
}

export function updateBatchSelectionStateImpl(
  selectedIds: Set<string>,
  rangeState: { anchorId: string | null; snapshot: Set<string>; targetChecked: boolean | null },
  orderedIds: string[],
  sessionId: string,
  targetChecked: boolean,
  isShift: boolean,
): void {
  if (isShift && rangeState.anchorId && orderedIds.includes(rangeState.anchorId) && orderedIds.includes(sessionId)) {
    if (rangeState.targetChecked === null) rangeState.targetChecked = targetChecked;
    const next = computeBatchRangeSelectionImpl(orderedIds, rangeState.snapshot, rangeState.anchorId, sessionId, rangeState.targetChecked);
    selectedIds.clear();
    for (const id of next) selectedIds.add(id);
    return;
  }
  if (targetChecked) selectedIds.add(sessionId);
  else selectedIds.delete(sessionId);
  rangeState.anchorId = sessionId;
  rangeState.snapshot = new Set(selectedIds);
  rangeState.targetChecked = null;
}

export function resolveOrderedBatchSessionIdsImpl(orderedIdsOverride: any, forceRefresh: boolean, getAllActiveSessionIds: (f: boolean) => string[]): string[] {
  if (Array.isArray(orderedIdsOverride) && orderedIdsOverride.length > 0) return orderedIdsOverride;
  try {
    const nativeGetter = typeof window !== "undefined" ? (window as any).__PI_ENH_GET_ORDERED_BATCH_SESSION_IDS__ : null;
    if (typeof nativeGetter === "function") {
      const nativeIds = nativeGetter();
      if (Array.isArray(nativeIds) && nativeIds.length > 0) return nativeIds;
    }
  } catch {}
  return getAllActiveSessionIds(forceRefresh);
}


export function createSessionBatchStateController(deps: {
  win?: any;
  doc?: any;
  isPluginEnabled: (id: string) => boolean;
  getLatestKnownSessionGroups: () => any[];
  getSelectedSessionBatchIds: () => Set<string>;
  getBatchMode: () => boolean;
  setBatchMode: (v: boolean) => void;
  getBatchDeleteInFlight: () => boolean;
  updateBatchSelectionStateFn?: typeof updateBatchSelectionStateImpl;
  resolveOrderedBatchSessionIdsFn?: typeof resolveOrderedBatchSessionIdsImpl;
}) {
  const batchRangeState: { anchorId: string | null; snapshot: Set<string>; targetChecked: boolean | null } = {
    anchorId: null,
    snapshot: new Set(),
    targetChecked: null,
  };
  let lastNativeBatchSnapshot = "";
  const win = deps.win ?? (typeof window !== "undefined" ? window : null);
  const doc = deps.doc ?? (typeof document !== "undefined" ? document : null);

  function getAllActiveSessionIds(): string[] {
    const ids = new Set<string>();
    const groups = deps.getLatestKnownSessionGroups();
    for (const g of Array.isArray(groups) ? groups : []) {
      if (g?.root?.id) ids.add(g.root.id);
    }
    for (const el of doc?.querySelectorAll?.(".pi-enh-session-row-host[data-pi-enh-session-id]") || []) {
      const sid = el.getAttribute("data-pi-enh-session-id");
      if (sid) ids.add(sid);
    }
    return Array.from(ids);
  }

  function notifyNativeSessionBatchState(): void {
    const selectedIds = Array.from(deps.getSelectedSessionBatchIds());
    const active = deps.getBatchMode();
    const inFlight = deps.getBatchDeleteInFlight();
    const snapshot = JSON.stringify({ active, inFlight, selectedIds });
    if (snapshot === lastNativeBatchSnapshot) return;
    lastNativeBatchSnapshot = snapshot;
    try {
      win?.dispatchEvent?.(
        new CustomEvent("pi-web:session-batch-change", {
          detail: {
            enabled: typeof deps.isPluginEnabled === "function" ? deps.isPluginEnabled("session-batch-delete") : true,
            active,
            inFlight,
            selectedIds,
            count: selectedIds.length,
          },
        }),
      );
    } catch {}
  }

  function resetBatchRangeState(): void {
    batchRangeState.anchorId = null;
    batchRangeState.snapshot = new Set();
    batchRangeState.targetChecked = null;
  }

  function resolveOrderedBatchSessionIds(override?: string[] | null, forceRefresh = false): string[] {
    return resolveOrderedBatchSessionIdsImpl(override, forceRefresh, getAllActiveSessionIds);
  }

  function toggleSessionBatchSelect(
    sessionId: string,
    targetChecked?: boolean,
    isShift?: boolean,
    orderedIdsOverride?: string[] | null,
  ): void {
    if (deps.getBatchDeleteInFlight() || !sessionId) return;
    updateBatchSelectionStateImpl(
      deps.getSelectedSessionBatchIds(),
      batchRangeState,
      resolveOrderedBatchSessionIds(orderedIdsOverride, false),
      sessionId,
      Boolean(targetChecked),
      Boolean(isShift),
    );
    notifyNativeSessionBatchState();
  }

  function toggleSelectAllBatch(checked: boolean): void {
    if (deps.getBatchDeleteInFlight()) return;
    const selected = deps.getSelectedSessionBatchIds();
    if (checked) {
      for (const id of resolveOrderedBatchSessionIds(null, true)) selected.add(id);
    } else {
      selected.clear();
    }
    resetBatchRangeState();
    notifyNativeSessionBatchState();
  }

  function setSessionBatchMode(active: boolean): void {
    if (deps.getBatchDeleteInFlight()) return;
    const next = Boolean(active);
    if (deps.getBatchMode() !== next) resetBatchRangeState();
    deps.setBatchMode(next);
    if (!next) {
      deps.getSelectedSessionBatchIds().clear();
      resetBatchRangeState();
    }
    notifyNativeSessionBatchState();
  }

  function syncSessionBatchActions(): void {
    doc?.documentElement?.classList?.toggle("pi-enh-batch-mode-active", deps.getBatchMode());
    if (!deps.isPluginEnabled("session-batch-delete") && deps.getBatchMode()) {
      setSessionBatchMode(false);
    }
    notifyNativeSessionBatchState();
  }

  return {
    getAllActiveSessionIds,
    notifyNativeSessionBatchState,
    resetBatchRangeState,
    resolveOrderedBatchSessionIds,
    toggleSessionBatchSelect,
    toggleSelectAllBatch,
    setSessionBatchMode,
    syncSessionBatchActions,
  };
}

export interface NativeBatchDeleteEngineApi {
  computeBatchRangeSelection: typeof computeBatchRangeSelectionImpl;
  updateBatchSelectionState: typeof updateBatchSelectionStateImpl;
  resolveOrderedBatchSessionIds: typeof resolveOrderedBatchSessionIdsImpl;
  BATCH_DELETE_JOBS_KEY: string;
  BATCH_DELETE_DB_NAME: string;
  BATCH_DELETE_DB_VERSION: number;
  BATCH_DELETE_STORES: string[];
  sameBatchIdList: typeof sameBatchIdList;
  validateLegacyBatchDeleteJobs: typeof validateLegacyBatchDeleteJobs;
  createBatchDeleteController: typeof createBatchDeleteController;
  createSessionBatchStateController: typeof createSessionBatchStateController;
}

export function createNativeBatchDeleteEngine(): NativeBatchDeleteEngineApi {
  return {
    computeBatchRangeSelection: computeBatchRangeSelectionImpl,
    updateBatchSelectionState: updateBatchSelectionStateImpl,
    resolveOrderedBatchSessionIds: resolveOrderedBatchSessionIdsImpl,
    BATCH_DELETE_JOBS_KEY,
    BATCH_DELETE_DB_NAME,
    BATCH_DELETE_DB_VERSION,
    BATCH_DELETE_STORES,
    sameBatchIdList,
    validateLegacyBatchDeleteJobs,
    createBatchDeleteController,
    createSessionBatchStateController,
  };
}

export function installNativeBatchDeleteEngine(): NativeBatchDeleteEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as any;
  const api = win.__PI_ENH_BATCH_DELETE_ENGINE__ || createNativeBatchDeleteEngine();
  win.__PI_ENH_BATCH_DELETE_ENGINE__ = api;
  try {
    win.dispatchEvent(new CustomEvent("pi-enh-batch-delete-ready", { detail: api }));
  } catch {}
  return api;
}
