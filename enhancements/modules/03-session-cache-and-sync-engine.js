  // ==========================================
  // 0.2 Session Memory Cache (会话内存秒开与长会话优化)
  // ==========================================
  function getSessionMemoryCacheLimit() {
    const isMobile = typeof isMobileEnvironment === "function" && isMobileEnvironment();
    if (isMobile) {
      const mobileVal = getPluginSetting("session-memory-cache", "maxSessionsMobile");
      if (typeof mobileVal === "number") return mobileVal;
      return 30; // 手机端提升至30个会话，闪存占用极低，充分保障常用会话常驻本地
    }
    return getPluginSetting("session-memory-cache", "maxSessions") ?? 100;
  }
  function setSessionMemoryCacheLimit(limit) {
    const isMobile = typeof isMobileEnvironment === "function" && isMobileEnvironment();
    if (isMobile) {
      return setPluginSetting("session-memory-cache", "maxSessionsMobile", limit);
    }
    return setPluginSetting("session-memory-cache", "maxSessions", limit);
  }
  // v1 可能将 tail=80 的截断结果误标为 tail=1000；隔离旧快照，避免升级后继续秒开残缺历史。
  PERSISTENT_SESSION_CACHE_NAME = "pi-enh-session-cache-v2";
  const PERSISTENT_SESSION_MANIFEST_KEY = "pi-enh-session-cache-manifest-v2";
  sessionMemoryCache = new Map();
  const inFlightSessionDetailRequests = new Map();
  const dormantSessionEventSources = new Map();
  // Only native reloads owned by the reconciliation engine inherit this cancellation scope.
  const sessionHistoryReloadSignals = new Map();
  persistentSessionEpochs = new Map();
  let persistentCacheEpoch = 0;
  let persistentCacheTask = Promise.resolve();
  function queuePersistentCacheTask(task) { persistentCacheTask = persistentCacheTask.then(task, task); return persistentCacheTask; }
  let persistentSessionManifest = loadPersistentSessionManifest();
  function scheduleTerminalSyncCheck(sessionId, options) {
    if (typeof scheduleTerminalSessionReconcile === "function") {
      return scheduleTerminalSessionReconcile(sessionId, options);
    }
    return window.__PI_ENH_SCHEDULE_TERMINAL_SYNC__?.(sessionId, options);
  }
  baseFetch = typeof window !== "undefined" && typeof window.fetch === "function" ? window.fetch : null;
  originalWindowFetch = baseFetch;

  function clearSessionMemoryCache() {
    sessionMemoryCache.clear();
  }

  function getSessionCacheEngine() {
    return typeof window !== "undefined" ? window.__PI_ENH_SESSION_CACHE_ENGINE__ : null;
  }
  function getHistoryOrderEngine() {
    return typeof window !== "undefined" ? window.__PI_ENH_HISTORY_ORDER_ENGINE__ : null;
  }
  function getHistoryOrderEngineDeps() {
    return {
      isPluginEnabled,
      getActiveSessionId,
      getCurrentSessionId,
      getSessionMemoryCache: () => sessionMemoryCache,
      getBaseFetch: () => (baseFetch || originalWindowFetch),
      extractSessionIdFromUrl,
      isPrimaryHistoryRequest,
      isRequestAborted,
      showHistorySyncWarning,
      clearHistorySyncWarning,
      scheduleTerminalSyncCheck: typeof scheduleTerminalSyncCheck === "function" ? scheduleTerminalSyncCheck : undefined,
      cachedSessionFetch,
      createCachedResponse,
      findCompatibleSessionDetail,
      isSnapshotComplete,
      readPersistentSessionDetail,
    };
  }
  function getSessionCacheEngineDeps() {
    return {
      isDisposed: () => isDisposed,
      isPluginEnabled,
      getBaseFetch: () => baseFetch,
      getOriginalWindowFetch: () => originalWindowFetch,
      getActiveSessionId,
      getCurrentSessionId,
      getSessionMemoryCache: () => sessionMemoryCache,
      getSessionMemoryCacheLimit,
      getKnownSessionsMap: () => knownSessionsMap,
      getKnownSessionTitles: () => knownSessionTitles,
      getPersistentSessionCacheName: () => PERSISTENT_SESSION_CACHE_NAME,
      getPersistentSessionManifestKey: () => PERSISTENT_SESSION_MANIFEST_KEY,
      getPersistentSessionManifest: () => persistentSessionManifest,
      setPersistentSessionManifest: (m) => { persistentSessionManifest = m; },
      getPersistentCacheEpoch: () => persistentCacheEpoch,
      incrementPersistentCacheEpoch: () => { persistentCacheEpoch += 1; return persistentCacheEpoch; },
      getPersistentSessionEpochs: () => persistentSessionEpochs,
      queuePersistentCacheTask,
      isChatSessionRunning: typeof isChatSessionRunning === "function" ? isChatSessionRunning : undefined,
      isSessionUnread: typeof isSessionUnread === "function" ? isSessionUnread : undefined,
      isSessionDeleted,
      computeSessionTitle,
      extractSessionIdFromUrl,
      isPrimaryHistoryRequest,
      isRequestAborted,
      showHistorySyncWarning,
      clearHistorySyncWarning,
      scheduleTerminalSyncCheck,
      cachedSessionFetch,
      createCachedResponse,
      safeNativeFetch,
      getProjectStatusState: () => (typeof projectStatusState !== "undefined" ? projectStatusState : undefined),
      getProjectStatusModel: () => (typeof projectStatusModel !== "undefined" ? projectStatusModel : undefined),
      getProjectStatusCatalog: () => (typeof projectStatusCatalog !== "undefined" ? projectStatusCatalog : undefined),
      clearTerminalReconcileTimers: (sid) => { if (typeof clearTerminalReconcileTimers === "function") clearTerminalReconcileTimers(sid); },
      showToast: typeof showToast === "function" ? showToast : undefined,
      sessionArchiveIcon: typeof sessionArchiveIcon !== "undefined" ? sessionArchiveIcon : null,
      getSessionHistoryReloadSignals: () => sessionHistoryReloadSignals,
      getLastKnownSessionListPayload: () => lastKnownSessionListPayload,
      handleEnhancedSessionSearch,
      getPendingNewComposerMode: () => (typeof pendingNewComposerMode !== "undefined" ? pendingNewComposerMode : null),
      setPendingNewComposerMode: (v) => { pendingNewComposerMode = v; },
      requestSwitchComposerMode,
      showQueueSecurityWarningToast: typeof showQueueSecurityWarningToast === "function" ? showQueueSecurityWarningToast : undefined,
      getCurrentProjectStatusKey: typeof getCurrentProjectStatusKey === "function" ? getCurrentProjectStatusKey : undefined,
      recordSessionModelMetadataFromPayload: typeof recordSessionModelMetadataFromPayload === "function" ? recordSessionModelMetadataFromPayload : undefined,
      handleSessionWakeupIfArchived: typeof handleSessionWakeupIfArchived === "function" ? handleSessionWakeupIfArchived : undefined,
      requestProjectStatusRefresh: typeof requestProjectStatusRefresh === "function" ? requestProjectStatusRefresh : undefined,
      recordCapturedSubmissionAttachment: typeof recordCapturedSubmissionAttachment === "function" ? recordCapturedSubmissionAttachment : undefined,
      deduplicateHistoryPage: typeof deduplicateHistoryPage === "function" ? deduplicateHistoryPage : undefined,
      armHistoryScrollRestore: typeof armHistoryScrollRestore === "function" ? armHistoryScrollRestore : undefined,
      handleModelSpeedStreamEvent: typeof handleModelSpeedStreamEvent === "function" ? handleModelSpeedStreamEvent : undefined,
      recordSessionTurnBaseline: typeof recordSessionTurnBaseline === "function" ? recordSessionTurnBaseline : undefined,
      recordSessionTurnMessageEnd: typeof recordSessionTurnMessageEnd === "function" ? recordSessionTurnMessageEnd : undefined,
      broadcastSessionUpdate: typeof broadcastSessionUpdate === "function" ? broadcastSessionUpdate : undefined,
      scheduleTerminalSessionReconcile: typeof scheduleTerminalSessionReconcile === "function" ? scheduleTerminalSessionReconcile : undefined,
      verifySessionStreamSettled: typeof verifySessionStreamSettled === "function" ? verifySessionStreamSettled : undefined,
      resolveAskUserToolResult: typeof resolveAskUserToolResult === "function" ? resolveAskUserToolResult : undefined,
      prepareStopRuntimeForPrompt,
      getPendingStopRuntimePreparations: () => pendingStopRuntimePreparations,
    };
  }
  function canUsePersistentSessionCache() { return typeof window !== "undefined" && (Boolean(window.caches?.open) || Boolean(window.indexedDB?.open)); }
  function enforceSessionCacheLRU() { getSessionCacheEngine()?.enforceSessionCacheLRU?.(getSessionCacheEngineDeps()); }
  function loadPersistentSessionManifest() {
    try { const p = JSON.parse(localStorage.getItem(PERSISTENT_SESSION_MANIFEST_KEY) || "{}"); return p && typeof p === "object" && !Array.isArray(p) ? p : {}; } catch { return {}; }
  }
  function getPersistentCacheKey(urlStr) { return getSessionCacheEngine()?.getPersistentCacheKey?.(urlStr) || String(urlStr || ""); }
  function isPersistableSessionUrl(urlStr) { return Boolean(getSessionCacheEngine()?.isPersistableSessionUrl?.(urlStr)); }
  const isPrimarySessionDetailUrl = isPersistableSessionUrl;
  function getSessionRequestPath(urlStr) { return getSessionCacheEngine()?.getSessionRequestPath?.(urlStr) || String(urlStr || "").split(/[?#]/)[0]; }
  function getUrlTailParam(urlStr) { return getSessionCacheEngine()?.getUrlTailParam?.(urlStr) ?? null; }
  function isSimpleCoalesceableGet(input, init) { return Boolean(getSessionCacheEngine()?.isSimpleCoalesceableGet?.(input, init)); }
  function isWarmSessionSnapshotUrl(urlStr) { return getSessionCacheEngine()?.isWarmSessionSnapshotUrl?.(urlStr) ?? true; }
  function isSnapshotComplete(data) { return Boolean(data && typeof data === "object" && Array.isArray(data?.context?.messages)); }
  function isSessionCacheStale(sessionId, entry, urlStr, candidate) { return getSessionCacheEngine()?.isSessionCacheStale?.(sessionId, entry, urlStr, candidate, getSessionCacheEngineDeps()) ?? true; }
  function withSessionCacheTimestamp(data, ts = Date.now()) { return (!data || typeof data !== "object" || Array.isArray(data)) ? data : { ...data, _cachedAt: ts }; }
  function getTerminalReconcileBridge() { return typeof window !== "undefined" ? window.__PI_ENH_NATIVE_TERMINAL_RECONCILE__ : null; }
  function getNativeSyncHelpersBridge() { return typeof window !== "undefined" ? window.__PI_ENH_NATIVE_SYNC_HELPERS__ : null; }
  function hasSessionDataChanged(oldData, newData) { return getNativeSyncHelpersBridge()?.hasSessionDataChanged?.(oldData, newData) ?? ((oldData?.snapshotRevision || null) !== (newData?.snapshotRevision || null)); }
  function getSessionSyncAnchorFingerprint(message) { return getNativeSyncHelpersBridge()?.getSessionSyncAnchorFingerprint?.(message) ?? null; }
  function buildSessionSyncAnchors(data) { return getNativeSyncHelpersBridge()?.buildSessionSyncAnchors?.(data) ?? []; }
  function buildEnhancementSyncUrl(urlStr, baseRevision, anchors) { return getNativeSyncHelpersBridge()?.buildEnhancementSyncUrl?.(urlStr, baseRevision, anchors) ?? String(urlStr || ""); }
  function reconcileEnhancementSyncPayload(baseData, payload) { return getNativeSyncHelpersBridge()?.reconcileEnhancementSyncPayload?.(baseData, payload) || { action: "legacy", data: payload }; }
  function findCompatibleSessionDetail(entry, urlStr) { return getSessionCacheEngine()?.findCompatibleSessionDetail?.(entry, urlStr) ?? entry?.detailRequests?.get(urlStr) ?? null; }
  function persistSessionDetail(sessionId, urlStr, data) { return getSessionCacheEngine()?.persistSessionDetail?.(sessionId, urlStr, data, getSessionCacheEngineDeps()) || Promise.resolve(); }
  function readPersistentSessionDetail(sessionId, urlStr) { return getSessionCacheEngine()?.readPersistentSessionDetail?.(sessionId, urlStr, getSessionCacheEngineDeps()) || Promise.resolve(null); }
  function invalidatePersistentSession(sessionId) { return getSessionCacheEngine()?.invalidatePersistentSession?.(sessionId, getSessionCacheEngineDeps()) || Promise.resolve(); }
  function clearSessionCaches() { return getSessionCacheEngine()?.clearSessionCaches?.(getSessionCacheEngineDeps()) || Promise.resolve(); }
  function scheduleSessionRevalidation(task, options = {}) { return getSessionCacheEngine()?.scheduleSessionRevalidation?.(task, options, () => isDisposed) ?? null; }
  function commitSessionDetailSnapshot(sessionId, entry, urlStr, stampedData, now = Date.now()) { getSessionCacheEngine()?.commitSessionDetailSnapshot?.(sessionId, entry, urlStr, stampedData, now, getSessionCacheEngineDeps()); }
  function markSessionNeedsIncrementalSync(sessionId) {
    const entry = sessionId ? sessionMemoryCache.get(sessionId) : null;
    if (entry) { entry.needsFreshSync = true; entry._lastRevalidatedAt = 0; entry._skipNextRevalidationUntil = 0; }
  }
  function getActiveSessionId() { try { return new URLSearchParams(window.location.search).get("session"); } catch { return null; } }

  function getSessionCacheStats() {
    let totalDetails = 0;
    let totalImmutable = 0;
    const detailKeys = [];
    for (const entry of sessionMemoryCache.values()) {
      totalDetails += entry.detailRequests.size;
      totalImmutable += entry.immutableAssets.size;
      detailKeys.push(...Array.from(entry.detailRequests.keys()));
    }
    return {
      enabled: isPluginEnabled("session-memory-cache"),
      count: sessionMemoryCache.size,
      detailCount: totalDetails,
      immutableCount: totalImmutable,
      sessionIds: Array.from(sessionMemoryCache.keys()),
      detailKeys,
      persistentCount: Object.keys(persistentSessionManifest).length,
      persistentSessionIds: Object.keys(persistentSessionManifest),
    };
  }

  function getOrCreateSessionEntry(sessionId) {
    return getSessionCacheEngine()?.getOrCreateSessionEntry?.(sessionId, getSessionCacheEngineDeps()) || { sessionId, detailRequests: new Map(), state: null, immutableAssets: new Map(), lastAccessed: Date.now(), isRunning: false, needsFreshSync: false, hasPendingAttention: false, completedAt: null, isSettled: false, settledAt: null, runGeneration: 0, settledGeneration: 0 };
  }
  function isSessionProtectedFromEviction(sessionId, entry) { return Boolean(getSessionCacheEngine()?.isSessionProtectedFromEviction?.(sessionId, entry, getSessionCacheEngineDeps())); }
  function preloadCompletedSession(sessionId, immediate = false) { return getSessionCacheEngine()?.preloadCompletedSession?.(sessionId, immediate, getSessionCacheEngineDeps()) || Promise.resolve(); }
  function getSessionPreloadPriority(sessionId) { return getSessionCacheEngine()?.getSessionPreloadPriority?.(sessionId, getSessionCacheEngineDeps()) ?? 0; }
  function schedulePrioritySessionPreloads() { getSessionCacheEngine()?.schedulePrioritySessionPreloads?.(getSessionCacheEngineDeps()); }
  function isSessionTerminallySettled(sessionId) { return Boolean(sessionId && sessionMemoryCache.get(sessionId)?.isSettled); }
  function markSessionSettled(sessionId) { getSessionCacheEngine()?.markSessionSettled?.(sessionId, getSessionCacheEngineDeps()); }
  function markSessionRunning(sessionId, running, options = {}) { getSessionCacheEngine()?.markSessionRunning?.(sessionId, running, options, getSessionCacheEngineDeps()); }
  function invalidateSessionCache(sessionId) { return getSessionCacheEngine()?.invalidateSessionCache?.(sessionId, getSessionCacheEngineDeps()) || Promise.resolve(); }
  function createCachedResponse(data, originalHeaders = {}, cacheSource = "HIT") {
    const engine = getSessionCacheEngine();
    if (engine?.createCachedResponse) return engine.createCachedResponse(data, originalHeaders, cacheSource);
    return new Response(JSON.stringify(data), { status: 200, statusText: "OK", headers: { "Content-Type": "application/json; charset=utf-8", "X-Pi-Enh-Cache": cacheSource } });
  }
  function extractSessionIdFromUrl(urlStr) {
    if (!urlStr) return null;
    const match = urlStr.match(/\/api\/(?:sessions|agent)\/([^/?#]+)/);
    if (!match) return null;
    const id = decodeURIComponent(match[1]);
    if (["search", "export", "running", "new", "bash-output", "lease"].includes(id)) return null;
    return id;
  }

  if (typeof window !== "undefined") window.__PI_ENH_ENFORCE_CACHE_LRU__ = () => { const eng = getSessionCacheEngine(); if (!eng) return; const d = getSessionCacheEngineDeps(); eng.enforceSessionCacheLRU?.(d); void eng.enforcePersistentSessionLRU?.(d); };
  const activeSingleSessionDeletes = new Set();

  function sessionDeleteFailure(state, detail = "", status, code) {
    const label = state === "rejected" ? "删除失败，会话已保留。" : "删除结果未确认，会话已保留。";
    const reason = typeof detail === "string" ? detail.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 600) : "";
    const safeCode = typeof code === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(code) ? code : "";
    const context = status ? ` HTTP ${status}${safeCode ? ` [${safeCode}]` : ""}` : "";
    const error = new Error(label + context + (reason ? " " + reason : ""));
    if (status) error.status = status;
    if (safeCode) error.code = safeCode;
    return { state, error };
  }

  async function classifySessionDeleteReceipt(sessionId, target, response) {
    if (response?.url !== target || response.redirected !== false ||
        response.headers?.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return sessionDeleteFailure("unknown");
    }
    let body;
    try { body = await response.clone().json(); }
    catch { return sessionDeleteFailure("unknown"); }

    // DELETE /api/sessions/[id] returns {ok:true}; only Pi may carry auditWarning.
    if (response.status === 200 && response.ok && body?.ok === true &&
        Object.keys(body).every(key => key === "ok" ||
          (key === "auditWarning" && !sessionId.startsWith("codex:") && typeof body.auditWarning === "string"))) {
      return { state: "confirmed" };
    }

    // The route forwards error text, without the dispatched flag. A 409 can
    // mean either refusal or uncertainty. Recognize the known pre-dispatch messages only.
    const detail = typeof body?.error === "string" ? body.error : body?.message;
    const rejected = !response.ok && typeof detail === "string" && detail.trim() && (
      [400, 401, 403, 405].includes(response.status) ||
      (response.status === 409 && [
        "暂未能锁定完整子会话范围，永久删除未发送；可先归档。",
        "Synthetic capability not confirmed; deletion not sent",
        "此 Codex 连接已暂停访问以防止意外执行；本次请求未发送。请勿重试结果未确认的操作。",
        "Codex 安全暂停配置无效，已阻止发送请求。",
      ].includes(detail))
    );
    return sessionDeleteFailure(rejected ? "rejected" : "unknown", detail, response.status, body?.code);
  }

  async function executeSessionDelete(sessionId, input, init, transport) {
    const path = "/api/sessions/" + encodeURIComponent(sessionId);
    const target = window.location.origin + path;
    if (activeSingleSessionDeletes.has(sessionId)) {
      return sessionDeleteFailure("unknown", "该会话仍在等待删除回执，未重复发送。");
    }
    activeSingleSessionDeletes.add(sessionId);
    try {
      try {
        await ensureSessionIngestedBeforeDelete(sessionId);
      } catch (cause) {
        return sessionDeleteFailure("rejected", "请求未发送。" + (cause?.message || ""));
      }
      if (!transport) return sessionDeleteFailure("rejected", "传输不可用，请求未发送。");
      let response;
      try { response = await transport.call(this, input, { ...init, redirect: "error" }); }
      catch (cause) { return sessionDeleteFailure("unknown", cause?.message); }
      const outcome = await classifySessionDeleteReceipt(sessionId, target, response);
      if (outcome.state === "confirmed") applyConfirmedSessionDelete(sessionId);
      return { ...outcome, response };
    } finally {
      activeSingleSessionDeletes.delete(sessionId);
    }
  }

  function applyConfirmedSessionDelete(deletedId) {
    markSessionAsDeleted(deletedId);
    markSessionDeleteConfirmed(deletedId);
    cleanupDeletedSessionEverywhere(deletedId);
    Promise.resolve().then(() => {
      cleanupSessionUploadedFiles(deletedId);
      try {
        localStorage.removeItem(`pi-enh-scroll:${deletedId}`);
        localStorage.removeItem(`pi-enh-draft:${deletedId}`);
      } catch (_) {}
    }).catch(() => {});
  }

  let historySyncWarningTimer = null;

  function clearHistorySyncWarning() {
    if (historySyncWarningTimer) {
      if (typeof window !== "undefined" && typeof window.clearTimeout === "function") {
        window.clearTimeout(historySyncWarningTimer);
      } else {
        try { clearTimeout(historySyncWarningTimer); } catch (e) {}
      }
      historySyncWarningTimer = null;
    }
    document.querySelector('[data-pi-enh-history-sync-warning]')?.remove();
  }

  function showHistorySyncWarning(sessionId) {
    if (!isPluginEnabled('session-history-integrity') || getActiveSessionId() !== sessionId) return;
    clearHistorySyncWarning();
    const warning = document.createElement('div');
    warning.setAttribute('data-pi-enh-history-sync-warning', sessionId);
    warning.setAttribute('role', 'alert');
    warning.textContent = '会话记录同步失败：当前显示可能不完整。请重新切入此会话重试，不要重复发送任务。';
    warning.style.cssText = 'position:fixed;top:48px;left:50%;transform:translateX(-50%);z-index:10000;pointer-events:auto;max-width:92vw;padding:10px 34px 10px 14px;border:1px solid rgba(217,119,6,0.85);border-radius:10px;background:rgba(24,24,27,0.96);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);box-shadow:0 8px 24px rgba(0,0,0,0.4);color:var(--text,#fafafa);font-size:13px;line-height:1.4;box-sizing:border-box;';

    const closeBtn = document.createElement('button');
    closeBtn.setAttribute('type', 'button');
    closeBtn.setAttribute('aria-label', '关闭提示');
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = 'position:absolute;right:8px;top:50%;transform:translateY(-50%);background:none;border:none;color:rgba(250,250,250,0.6);font-size:14px;cursor:pointer;padding:4px 6px;line-height:1;border-radius:4px;';
    closeBtn.onclick = (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      clearHistorySyncWarning();
    };
    warning.appendChild(closeBtn);

    document.body.appendChild(warning);

    // 移动端防霸屏：真实浏览器环境下 6 秒后自动渐隐清除
    if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
      historySyncWarningTimer = window.setTimeout(() => {
        clearHistorySyncWarning();
      }, 6000);
    }
  }

  function isPrimaryHistoryRequest(url) {
    if (!url) return false;
    const urlStr = typeof url === 'string' ? url : url?.url || '';
    if (/[?&]metricsOnly=/.test(urlStr)) return false;
    // 原生 sync=1 或 tree=summary 的前台会话同步请求始终认定为主会话请求
    if (/[?&]sync=1(?:&|$)/.test(urlStr) || /[?&]tree=summary(?:&|$)/.test(urlStr)) return true;
    // 排除小 tail 且不带 before 翻页的辅助探测请求（如模型角标 tail=1、状态扫描 tail=24、ask_user 扫描 tail=40 等）
    const tailMatch = urlStr.match(/[?&]tail=(\d+)/);
    if (tailMatch) {
      const tailVal = parseInt(tailMatch[1], 10);
      if (tailVal < 50 && !urlStr.includes('before=')) return false;
    }
    return true;
  }

  function isRequestAborted(error, init, input) {
    if (error?.name === 'AbortError' || error?.name === 'CanceledError') return true;
    if (init?.signal?.aborted || input?.signal?.aborted) return true;
    const msg = String(error?.message || '').toLowerCase();
    if (msg.includes('aborted') || msg.includes('canceled') || msg.includes('cancelled')) return true;
    return false;
  }

  /* @pi-chunk:secondary-ui:start */
  // 仅认可逐文件扫描水位；全局 generatedAt 不是会话已入账证明。
  function isSessionIngested(sessionId, sessionMeta = knownSessionsMap.get(sessionId)) {
    if (!sessionId) return false;
    const ledger = window.__PI_ENH_USAGE_LEDGER__;
    try { window.PiUsageLedger.validate(ledger); } catch (_) { return false; }
    const seal = ledger.sessions?.[sessionId]?.ingestion;
    return seal?.source === "nas" && seal.complete === true &&
      Object.prototype.hasOwnProperty.call(seal, "lastEntryId") &&
      !!sessionMeta && Object.prototype.hasOwnProperty.call(sessionMeta, "leafId") &&
      seal.lastEntryId === sessionMeta.leafId && Number.isSafeInteger(seal.size) &&
      seal.size >= 0 && !seal.pendingToolCalls && !seal.pendingSubagentCalls;
  }

  // 客户端失败关闭保护，不是服务端删除事务：绕过浏览器或检查后并发写入仍需后端原子协议。
  async function ensureSessionIngestedBeforeDelete(sessionId) {
    if (!sessionId) throw new Error("缺少会话 ID，已阻止删除");
    if (sessionId.startsWith("codex:")) {
      const reconcileRootPins = [{"id": "codex:cc_37529c08-012b-4c0a-89f7-41bde3893dbf:01a1d606-2c77-76c0-8d70-1de40dfc90f7", "storeIdentity": "new-reconcile-owner-710062c9-e4d2-4037-a3e0-92470030e360", "registrySha": "06ae9d1c833a8ceffc942459165076eedc767c75637ce215e8b060b6a47f55cc"}, {"id": "codex:cc_a58a0e81-825c-4ff3-b6c3-798a670a902e:01a1d606-3e49-7822-8e06-e29dac01a290", "storeIdentity": "new-reconcile-owner-0a595fa7-da8a-4147-8c7a-f4372c84f966", "registrySha": "346895f1949bbd83bb980ab49119983187ae03b1d903c4751d8ed5cccdfca096"}, {"id": "codex:cc_e6da3648-8dd1-4fe8-a8d3-dd473abe9ebb:01a1d64d-89e2-73e0-8871-fcd4fe1b5162", "storeIdentity": "new-restore-ui-owner-10934db8-4721-4895-b1bd-92e6f26e987b", "registrySha": "8ae4f5a300adf2853f084e31b3c6efa9c4f78e8ec6a8a9ee2cf301808a341577"}, {"id": "codex:cc_923bf574-161f-4998-b999-275484382fb8:01a1d64d-acf4-7b03-af4c-be933d2d7b16", "storeIdentity": "new-restore-ui-owner-ae65af88-f1cb-4cdd-b548-4f10e3a44495", "registrySha": "f2bdf3fbf1573fc955389906ce6ce617e0cf6c8cfb9cf182d78af10b2fc95f36"}];
      const reconcileRootPin = reconcileRootPins.find(pin => pin.id === sessionId);
      if (window.location.port === "30140" && reconcileRootPin) {
        const nativeFetch = baseFetch || originalWindowFetch;
        if (!nativeFetch) throw new Error("Synthetic capability unavailable");
        const response = await nativeFetch("/api/sessions/" + encodeURIComponent(sessionId) + "/delete-capability", {cache:"no-store", signal:AbortSignal.timeout(5000)});
        const cap = response.ok ? await response.json() : null;
        if (cap?.allowed === true && cap.sessionId === sessionId && cap.scope === "synthetic_cooperative_only" && cap.storeIdentity === reconcileRootPin.storeIdentity && cap.registrySha === reconcileRootPin.registrySha) return true;
        throw new Error("Synthetic deletion capability not confirmed");
      }
      const rustRoots = new Set(["codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-420f-7e83-b562-a937abfbf8cb", "codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-4d25-7132-91cb-ba1bdefbbcba", "codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-58fb-79a3-993c-d911c5e131ca"]);
      if (window.location.port === "30140" && rustRoots.has(sessionId)) {
        const nativeFetch = baseFetch || originalWindowFetch;
        if (!nativeFetch) throw new Error("Synthetic capability unavailable");
        const response = await nativeFetch("/api/sessions/" + encodeURIComponent(sessionId) + "/delete-capability", {cache:"no-store", signal:AbortSignal.timeout(5000)});
        const cap = response.ok ? await response.json() : null;
        if (cap?.allowed === true && cap.sessionId === sessionId && cap.scope === "synthetic_cooperative_only" && cap.storeIdentity === "awp-http-owner-859c8792-ae8b-4a46-8a98-d078501b4065" && cap.registrySha === "d5901d4c2a5e2ad6897643b08826e8b8f1753c67fa24580a23986707081c2294") return true;
        throw new Error("Synthetic capability not confirmed; deletion not sent");
      }
      const fixtures = new Set([
        "codex:cc_e9d2aa03-d7b7-4630-9d59-70df243f2901:01a1d51d-8cea-75a2-b911-cb6acd9c7bd5",
        "codex:cc_e9d2aa03-d7b7-4630-9d59-70df243f2901:01a1d51d-a864-7db2-b495-02ae810cfed6",
      ]);
      if (window.location.port === "30140" && fixtures.has(sessionId)) {
        const nativeFetch = baseFetch || originalWindowFetch;
        if (!nativeFetch) throw new Error("Synthetic delete capability unavailable");
        const response = await nativeFetch("/api/sessions/" + encodeURIComponent(sessionId) + "/delete-capability", {cache:"no-store", signal:AbortSignal.timeout(5000)});
        const capability = response.ok ? await response.json() : null;
        if (capability?.allowed === true && capability.scope === "synthetic_fixture" && capability.sessionId === sessionId) return true;
        throw new Error("Synthetic delete capability changed; deletion not sent");
      }
      const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
      if (!new RegExp("^codex:(?:cc_" + uuid + ":)?" + uuid + "$").test(sessionId)) throw new Error("会话标识无效，删除已取消");
      // Retired Codex statistics must not gate ordinary deletion. Reserved QA roots
      // still require their exact capability; backend owns identity/ACL/activity checks.
      if (reconcileRootPin || rustRoots.has(sessionId) || fixtures.has(sessionId)) {
        throw new Error("Synthetic deletion capability not confirmed");
      }
      return true;
    }
    // 关键环境隔离：30142 同事端容器不属于 30141 全局用量账本扫描域，跳过封存门禁直接放行真实删除
    if (typeof window !== "undefined" && window.location && window.location.port === "30142") {
      return true;
    }
    const activeFetch = baseFetch || originalWindowFetch;
    if (!activeFetch) throw new Error("无法核验用量入账，已阻止删除");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 40000);
    const request = async (url, init = {}) => {
      const response = await activeFetch(url, { ...init, cache: "no-store", signal: controller.signal });
      if (!response?.ok) throw new Error(`入账核验 HTTP ${response?.status || "失败"}`);
      return response.json();
    };
    const freshMeta = async () => {
      const listing = await request(`/api/sessions?engine=pi&force=1&usageGuard=${Date.now()}`);
      if (!Array.isArray(listing.sessions) || !Array.isArray(listing.runningSessionIds)) {
        throw new Error("无法确认会话或运行状态，已阻止删除");
      }
      if (listing.runningSessionIds.includes(sessionId)) {
        throw new Error("会话仍在运行，待用量回传后再删除");
      }
      const meta = listing.sessions.find(s => s.id === sessionId);
      if (!meta) throw new Error("无法取得最新会话版本，已阻止删除");
      const detail = await request(`/api/sessions/${encodeURIComponent(sessionId)}?tail=1&usageGuard=${Date.now()}`);
      if (detail.sessionId !== sessionId || !(typeof detail.leafId === "string" || detail.leafId === null)) {
        throw new Error("无法取得原生会话末条记录，已阻止删除");
      }
      return {
        ...meta,
        leafId: detail.leafId,
        usageDeleteGuard: typeof detail.usageDeleteGuard === "number" ? detail.usageDeleteGuard : 0,
      };
    };
    try {
      let meta = await freshMeta();
      if (meta.usageDeleteGuard >= 1) {
        knownSessionsMap.set(sessionId, meta);
        return true;
      }
      if (!isSessionIngested(sessionId, meta)) {
        const refreshHost = (typeof window !== "undefined" && window.location?.hostname) ? window.location.hostname : "127.0.0.1";
        let result;
        try {
          result = await request(`http://${refreshHost}:30149/usage/refresh`, { method: "POST" });
        } catch (fetchErr) {
          if (refreshHost !== "127.0.0.1") {
            result = await request("http://127.0.0.1:30149/usage/refresh", { method: "POST" });
          } else {
            throw fetchErr;
          }
        }
        if (result.ok !== true) throw new Error("服务端入账失败，已阻止删除");
        await window.__PI_ENH_LOAD_OPTIONAL__("usage-panel");
        if (!window.PiUsagePanel?.fetchSnapshotOnce) throw new Error("用量模块不可用，已阻止删除");
        await window.PiUsagePanel.fetchSnapshotOnce(controller.signal);
        meta = await freshMeta();
        if (!isSessionIngested(sessionId, meta)) {
          throw new Error("会话仍有未入账用量、未结束工具或版本变化，已阻止删除");
        }
      }
      knownSessionsMap.set(sessionId, meta);
      return true;
    } catch (error) {
      throw new Error(`未完成用量封存，删除已取消：${error.message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /* @pi-chunk:secondary-ui:end */
  // ==========================================
  // 会话消息防回退守卫 (session-history-order-guard)
  // 解决慢速历史请求覆盖已到达的最新流式消息，以及并发请求乱序覆盖问题
  // ==========================================
  const SESSION_HISTORY_ORDER_STATES = new Map();
  let lastKnownSessionListPayload = { sessionListVersion: 0, runningSessionIds: [], completionNotificationSuppressedSessionIds: [] };
  function clearSessionHistoryOrderState(sessionId) { getHistoryOrderEngine()?.clearSessionHistoryOrderState?.(sessionId); }
  activeCleanups.push(() => clearSessionHistoryOrderState());
  function getOrCreateHistoryOrderState(sessionId) { return getHistoryOrderEngine()?.getOrCreateHistoryOrderState?.(sessionId) ?? null; }
  function handleSessionHistoryOrderStreamEvent(sessionId, data) { getHistoryOrderEngine()?.handleSessionHistoryOrderStreamEvent?.(sessionId, data, getHistoryOrderEngineDeps()); }
  function handleSessionHistoryOrderAction(sessionId, actionType) { getHistoryOrderEngine()?.handleSessionHistoryOrderAction?.(sessionId, actionType, getHistoryOrderEngineDeps()); }
  function shouldProtectSessionHistoryOrder(url, sessionId) { return Boolean(getHistoryOrderEngine()?.shouldProtectSessionHistoryOrder?.(url, sessionId, getHistoryOrderEngineDeps())); }
  function isMessagesUpToDateWithWatermark(messages, watermark, entryIds) { return getHistoryOrderEngine()?.isMessagesUpToDateWithWatermark?.(messages, watermark, entryIds) ?? true; }
  function extractNormalizedHistoryKey(url) { return getHistoryOrderEngine()?.extractNormalizedHistoryKey?.(url) || { key: String(url || ""), pathname: "", tail: 1000, search: "" }; }
  async function wrapSessionHistoryOrderGuard(input, init, url, sessionId, fetchInitial) {
    const eng = getHistoryOrderEngine();
    return eng?.wrapSessionHistoryOrderGuard ? eng.wrapSessionHistoryOrderGuard(input, init, url, sessionId, fetchInitial, getHistoryOrderEngineDeps()) : fetchInitial();
  }
  activeCleanups.push(clearHistorySyncWarning);
  const SESSION_SEARCH_CACHE = new Map();
  let sessionSearchCacheGeneration = 0;
  const SEARCH_CACHE_MAX_SIZE = 120;
  const SEARCH_CACHE_TTL = 300000; // 5 分钟有效

  function getSearchCacheKey(query, tagId) {
    return `${(query || "").trim().toLowerCase()}::${tagId || "all"}`;
  }

  function getFromSearchCache(key) {
    const entry = SESSION_SEARCH_CACHE.get(key);
    if (!entry) return null;
    if (Date.now() - entry.timestamp > SEARCH_CACHE_TTL) {
      SESSION_SEARCH_CACHE.delete(key);
      return null;
    }
    return entry.data;
  }

  function setToSearchCache(key, data) {
    if (!key || !data) return;
    if (SESSION_SEARCH_CACHE.size >= SEARCH_CACHE_MAX_SIZE) {
      const oldestKey = SESSION_SEARCH_CACHE.keys().next().value;
      if (oldestKey) SESSION_SEARCH_CACHE.delete(oldestKey);
    }
    SESSION_SEARCH_CACHE.set(key, {
      timestamp: Date.now(),
      data,
    });
  }

  function isSearchDataIncomplete(data) {
    return data?.truncated === true || (Array.isArray(data?.coverage?.reasons) && data.coverage.reasons.length > 0);
  }

  function getSearchCoverage(data) {
    if (data?.coverage && typeof data.coverage === "object") return data.coverage;
    return data?.truncated === true ? { reasons: ["history_or_source_incomplete"] } : null;
  }

  function addSearchCoverageReason(data, reason) {
    const coverage = getSearchCoverage(data) || {};
    const reasons = new Set(Array.isArray(coverage.reasons) ? coverage.reasons : []);
    reasons.add(reason);
    return { ...coverage, reasons: [...reasons] };
  }

  function invalidateSearchCache() {
    sessionSearchCacheGeneration++;
    SESSION_SEARCH_CACHE.clear();
  }

  function findNarrowableParentCache(query, tagId = activeSessionFilterTagId) {
    const qClean = (query || "").trim().toLowerCase();
    if (!qClean) return null;

    // 1. 尝试找前缀词缓存：例如当前是 "解耦"，检查是否已有 "解" 的完整缓存
    for (const [cacheKey, entry] of SESSION_SEARCH_CACHE.entries()) {
      const [cachedQ, cachedTag] = cacheKey.split("::");
      if (cachedTag !== (tagId || "all")) continue;
      if (cachedQ && cachedQ.length < qClean.length && qClean.startsWith(cachedQ)) {
        if (entry && entry.data && !isSearchDataIncomplete(entry.data) && Array.isArray(entry.data.results)) {
          return { parentQuery: cachedQ, data: entry.data };
        }
      }
    }

    // 2. 尝试找多词主前缀：例如当前是 "解耦 优化"，检查是否已有 "解耦" 的缓存
    const keywords = qClean.split(/\s+/).filter(Boolean);
    if (keywords.length > 1) {
      for (const kw of keywords) {
        const key = getSearchCacheKey(kw, tagId);
        const entry = SESSION_SEARCH_CACHE.get(key);
        if (entry && entry.data && Array.isArray(entry.data.results)) {
          return { parentQuery: kw, data: entry.data };
        }
      }
    }

    return null;
  }

  let isSearchWarming = false;
  /* @pi-chunk:secondary-ui:start */
  function prewarmSessionSearchIndex() {
    return getSessionCacheEngine()?.prewarmSessionSearchIndex?.({
      ...getSessionCacheEngineDeps(),
      getKnownSessionTitles: () => knownSessionTitles,
      computeSessionTitle,
    }) || Promise.resolve();
  }

  // 页面空闲与用户悬停时毫秒级自动预热
  if (typeof window !== "undefined") {
    setTimeout(prewarmSessionSearchIndex, 1200);
    window.addEventListener("pointerdown", () => prewarmSessionSearchIndex(), { once: true, passive: true });
  }

  /* @pi-chunk:secondary-ui:end */
  // ==========================================
  // 模型设置与配置极速内存秒开缓存 (Models Fast SWR Cache)
  // 解决模型标签页点击打开慢、网络往返等待与界面空白抖动问题
  // ==========================================
  const modelsFastMemoryCache = new Map(); // cacheKey -> { data, headers, timestamp }
  function safeNativeFetch(input, init) {
    const realFetch = originalWindowFetch || baseFetch || (typeof window !== "undefined" && typeof window.fetch === "function" ? window.fetch : null);
    if (!realFetch) return Promise.reject(new Error("fetch unavailable"));
    return realFetch.apply(typeof window !== "undefined" ? window : globalThis, [input, init]);
  }
  function isModelsFastCacheUrl(url) { return Boolean(getSessionCacheEngine()?.isModelsFastCacheUrl?.(url)); }
  function invalidateModelsFastCache(urlPattern) { getSessionCacheEngine()?.invalidateModelsFastCache?.(urlPattern); }
  function preloadModelsFastCache(customCwd) { return getSessionCacheEngine()?.preloadModelsFastCache?.(customCwd, getSessionCacheEngineDeps()) || Promise.resolve(); }
  if (typeof window !== "undefined") {
    window.__PI_ENH_PRELOAD_MODELS_CACHE__ = preloadModelsFastCache;
    window.__PI_ENH_INVALIDATE_MODELS_CACHE__ = invalidateModelsFastCache;
  }
  /* @pi-chunk:secondary-ui:start */
  let activeSearchAbortController = null;

  async function handleEnhancedSessionSearch(input, init, requestUrl) {
    const realFetch = originalWindowFetch || baseFetch || (typeof fetch === "function" ? fetch : null);
    if (!realFetch) return Promise.reject(new Error("fetch unavailable"));

    let query = "";
    try {
      const parsedUrl = new URL(requestUrl, typeof window !== "undefined" ? window.location.href : "http://localhost");
      query = (parsedUrl.searchParams.get("q") || "").trim();
    } catch (e) {}

    if (!query) {
      return realFetch(input, init);
    }

    // 1. 优先命中 0ms 闪电 LRU 缓存
    const searchTagId = isPluginEnabled("session-tags") ? (activeSessionFilterTagId || "all") : "all";
    const tagMappings = searchTagId === "all" ? null : readSessionTagMappings();
    const cacheGeneration = sessionSearchCacheGeneration;
    const cacheKey = getSearchCacheKey(query, searchTagId);
    const cachedData = getFromSearchCache(cacheKey);
    if (cachedData) {
      scheduleSearchResultsHighlight();
      return createCachedResponse(cachedData, new Headers({ "Content-Type": "application/json" }), "ENHANCED_SEARCH_CACHE");
    }

    const keywords = query.split(/\s+/).map((k) => k.trim()).filter(Boolean);

    // 1.1 前缀或多词子集内存收窄匹配 (0ms 瞬发响应)
    const narrowableParent = findNarrowableParentCache(query, searchTagId);
    if (narrowableParent) {
      const parentResults = narrowableParent.data.results || [];
      const filtered = [];

      for (const item of parentResults) {
        const fullSnippet = ((item.before || "") + " " + (item.match || "") + " " + (item.after || "")).toLowerCase();
        const sid = item.session?.id;
        const sess = sid ? knownSessionsMap.get(sid) : null;
        const sessMeta = ((sess?.name || "") + " " + (sess?.firstMessage || "") + " " + (sess?.id || "")).toLowerCase();
        const combined = fullSnippet + " " + sessMeta;

        const matchesAll = keywords.every((kw) => combined.includes(kw.toLowerCase()));
        if (matchesAll) {
          filtered.push(item);
        }
      }

      if (filtered.length > 0) {
        const narrowedJson = {
          results: filtered,
          // Filtering a snippet/first-message cache cannot prove that every
          // occurrence of the narrower query was represented in the parent set.
          truncated: true,
          coverage: addSearchCoverageReason(narrowableParent.data, "history_or_source_incomplete"),
        };
        if (cacheGeneration === sessionSearchCacheGeneration) setToSearchCache(cacheKey, narrowedJson);
        scheduleSearchResultsHighlight();
        return createCachedResponse(narrowedJson, new Headers({ "Content-Type": "application/json" }), "ENHANCED_SEARCH_NARROWED");
      }
    }

    // 2. 中断旧的过期网络请求，释放通道与服务端 I/O
    if (activeSearchAbortController) {
      try { activeSearchAbortController.abort(); } catch (e) {}
    }
    activeSearchAbortController = new AbortController();
    const currentAbortSignal = activeSearchAbortController.signal;

    // 3. 内存索引预热保证
    if (knownSessionsMap.size === 0) {
      await prewarmSessionSearchIndex();
    }

    let nativeResults = [];
    let isTruncated = false;
    let searchCoverage = null;

    // 4. 多关键词智能优化：单关键词直接请求；多关键词以最长关键词为主特征检索，避免多次打满全盘扫描
    if (keywords.length <= 1) {
      try {
        const fetchInit = { ...init, signal: currentAbortSignal };
        const realResp = await realFetch(input, fetchInit);
        if (!realResp || !realResp.ok) return realResp;
        const rawJson = await realResp.json();
        nativeResults = Array.isArray(rawJson?.results) ? rawJson.results : [];
        isTruncated = isSearchDataIncomplete(rawJson);
        searchCoverage = getSearchCoverage(rawJson);
      } catch (e) {
        if (currentAbortSignal.aborted) return new Response(JSON.stringify({ results: [], truncated: true, coverage: { reasons: ["history_or_source_incomplete"] } }), { status: 200 });
        return realFetch(input, init);
      }
    } else {
      // 选取长度最长的主关键词优先检索，大幅减少重型全盘扫描请求
      const primaryKeyword = keywords.reduce((a, b) => (b.length > a.length ? b : a), keywords[0]);
      const secondaryKeywords = keywords.filter((k) => k !== primaryKeyword);

      try {
        const subUrl = new URL(requestUrl, typeof window !== "undefined" ? window.location.href : "http://localhost");
        subUrl.searchParams.set("q", primaryKeyword);
        const fetchInit = { ...init, signal: currentAbortSignal };
        const realResp = await realFetch(subUrl.toString(), fetchInit);

        if (realResp && realResp.ok) {
          const rawJson = await realResp.json();
          const primaryList = Array.isArray(rawJson?.results) ? rawJson.results : [];
          if (isSearchDataIncomplete(rawJson)) isTruncated = true;
          searchCoverage = getSearchCoverage(rawJson);

          // 在客户端对次要关键词进行毫秒级 AND 过滤与片段拼接
          for (const item of primaryList) {
            const fullSnippet = ((item.before || "") + " " + (item.match || "") + " " + (item.after || "")).toLowerCase();
            const sid = item.session?.id;
            const sess = sid ? knownSessionsMap.get(sid) : null;
            const sessMeta = ((sess?.name || "") + " " + (sess?.firstMessage || "") + " " + (sess?.id || "")).toLowerCase();
            const combined = fullSnippet + " " + sessMeta;

            const matchesAllSecondary = secondaryKeywords.every((sk) => combined.includes(sk.toLowerCase()));
            if (matchesAllSecondary) {
              nativeResults.push(item);
            }
          }
        } else {
          isTruncated = true;
          searchCoverage = { reasons: ["history_or_source_incomplete"] };
        }
      } catch (e) {
        if (currentAbortSignal.aborted) return new Response(JSON.stringify({ results: [], truncated: true, coverage: { reasons: ["history_or_source_incomplete"] } }), { status: 200 });
        nativeResults = [];
        isTruncated = true;
        searchCoverage = { reasons: ["history_or_source_incomplete"] };
      }
    }

    if (keywords.length > 1) {
      // The multi-keyword path checks secondary terms only in the primary
      // result snippet and known title/first-message metadata. It can miss terms
      // spread across other messages, so never publish it as a complete scan.
      isTruncated = true;
      searchCoverage = addSearchCoverageReason(
        searchCoverage ? { coverage: searchCoverage, truncated: isTruncated } : null,
        "history_or_source_incomplete",
      );
    }

    const seenSessionIds = new Set(nativeResults.map((r) => r.session?.id).filter(Boolean));
    const titleMatches = [];

    // 本地标题/首条消息多关键词 AND 匹配
    for (const [id, s] of knownSessionsMap.entries()) {
      if (seenSessionIds.has(id)) continue;
      const name = (s.name || "").trim();
      const firstMsg = (s.firstMessage || "").trim();
      const idStr = (s.id || "").trim();
      const fullText = (name + " " + firstMsg + " " + idStr).toLowerCase();

      const matchesAll = keywords.every((kw) => fullText.includes(kw.toLowerCase()));
      if (!matchesAll) continue;

      const primaryKw = keywords[0].toLowerCase();
      let matchText = name;
      let matchIdx = name.toLowerCase().indexOf(primaryKw);
      if (matchIdx === -1 && firstMsg.toLowerCase().includes(primaryKw)) {
        matchText = firstMsg;
        matchIdx = firstMsg.toLowerCase().indexOf(primaryKw);
      } else if (matchIdx === -1 && idStr.toLowerCase().includes(primaryKw)) {
        matchText = idStr;
        matchIdx = idStr.toLowerCase().indexOf(primaryKw);
      }
      if (matchIdx === -1) {
        matchText = name || firstMsg || idStr;
        matchIdx = 0;
      }

      const before = matchText.slice(Math.max(0, matchIdx - 40), matchIdx);
      const match = matchText.slice(matchIdx, matchIdx + keywords[0].length);
      const after = matchText.slice(matchIdx + keywords[0].length, matchIdx + keywords[0].length + 40);
      titleMatches.push({
        session: s,
        before: (matchIdx > 40 ? "..." : "") + before,
        match: match,
        after: after + (matchIdx + keywords[0].length + 40 < matchText.length ? "..." : ""),
        isTitleMatch: true,
      });
      seenSessionIds.add(id);
    }

    let mergedResults = [...titleMatches, ...nativeResults];

    // 结合标签过滤：若选中了具体标签，严格过滤出满足该标签的会话
    if (tagMappings) {
      mergedResults = mergedResults.filter((r) => {
        const sid = r.session?.id;
        return sid && Array.isArray(tagMappings[sid]) && tagMappings[sid].includes(searchTagId);
      });
    }

    const mergedJson = {
      results: mergedResults,
      truncated: isTruncated,
      ...(searchCoverage ? { coverage: searchCoverage } : {}),
    };

    // 保存至 LRU 高性能缓存
    if (cacheGeneration === sessionSearchCacheGeneration) setToSearchCache(cacheKey, mergedJson);

    // 触发搜索关键词全量高亮与导航
    scheduleSearchResultsHighlight();

    return createCachedResponse(mergedJson, new Headers({ "Content-Type": "application/json" }), "ENHANCED_SEARCH");
  }

  // ==========================================
  // 搜索关键词高亮与多片段方向键定位
  // ==========================================
  let highlightSearchDebounceTimer = null;
  function scheduleSearchResultsHighlight() {
    if (highlightSearchDebounceTimer) clearTimeout(highlightSearchDebounceTimer);
    highlightSearchDebounceTimer = setTimeout(() => {
      filterSearchResultsByTag();
      highlightSearchResultsKeywords();
    }, 40);
  }

  function filterSearchResultsByTag() {
    const resultButtons = document.querySelectorAll("button[data-search-session-id]");
    if (resultButtons.length === 0) return;

    const mappings = readSessionTagMappings();
    let visibleCount = 0;

    for (const btn of resultButtons) {
      if (btn.hasAttribute("data-pi-native-search-result")) continue;
      const sid = btn.getAttribute("data-search-session-id");
      if (!sid) continue;

      let shouldShow = true;
      if (isPluginEnabled("session-tags") && activeSessionFilterTagId && activeSessionFilterTagId !== "all") {
        const tagIds = mappings[sid];
        shouldShow = Array.isArray(tagIds) && tagIds.includes(activeSessionFilterTagId);
      }

      if (shouldShow) {
        btn.style.display = "";
        visibleCount++;
      } else {
        btn.style.display = "none";
      }
    }
  }

  let activeSearchFocusedCard = null;

  function renderSearchHighlight(rawText, regex) {
    const text = String(rawText ?? "");
    if (!text) return "";
    const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
    const matcher = new RegExp(regex.source, flags);
    let out = "";
    let lastIndex = 0;
    let match;
    while ((match = matcher.exec(text)) !== null) {
      if (match[0].length === 0) {
        matcher.lastIndex += 1;
        continue;
      }
      if (match.index > lastIndex) {
        out += escapeHtml(text.slice(lastIndex, match.index));
      }
      out += `<mark class="pi-enh-search-highlight">${escapeHtml(match[0])}</mark>`;
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < text.length) {
      out += escapeHtml(text.slice(lastIndex));
    }
    return out;
  }

  function searchHighlightMatches(element, expectedHtml) {
    if (!element) return false;
    if (!element.querySelector?.(".is-focused-mark")) {
      return element.innerHTML === expectedHtml;
    }
    const clone = element.cloneNode(true);
    for (const mark of clone.querySelectorAll(".is-focused-mark")) {
      mark.classList.remove("is-focused-mark");
    }
    return clone.innerHTML === expectedHtml;
  }

  function highlightSearchResultsKeywords() {
    const searchInput = getSessionSearchInput();
    const rawQuery = (searchInput?.value || "").trim();
    const keywords = rawQuery.split(/\s+/).map((k) => k.trim()).filter(Boolean);
    if (keywords.length === 0) return;

    const resultCards = document.querySelectorAll("button[data-search-session-id]");
    if (resultCards.length === 0) return;

    const regexPattern = keywords.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const regex = new RegExp(`(${regexPattern})`, "gi");

    for (const card of resultCards) {
      if (card.hasAttribute("data-pi-native-search-result")) continue;
      // 1. 标题关键词高亮
      const titleSpan = card.querySelector("span.truncate") || card.firstElementChild;
      if (titleSpan && titleSpan.tagName === "SPAN" && !titleSpan.hasAttribute("data-pi-native-search-title")) {
        const rawTitle = titleSpan.getAttribute("data-pi-enh-raw-title") || titleSpan.textContent;
        if (!titleSpan.hasAttribute("data-pi-enh-raw-title")) {
          titleSpan.setAttribute("data-pi-enh-raw-title", rawTitle);
        }
        regex.lastIndex = 0;
        if (regex.test(rawTitle)) {
          const nextTitleHtml = renderSearchHighlight(rawTitle, regex);
          if (!searchHighlightMatches(titleSpan, nextTitleHtml)) {
            titleSpan.innerHTML = nextTitleHtml;
          }
        }
      }

      // 2. 正文匹配片段关键词多词高亮
      const snippetSpan = card.querySelector("span.wrap-anywhere") || card.lastElementChild;
      if (snippetSpan && snippetSpan.tagName === "SPAN") {
        const rawSnippet = snippetSpan.getAttribute("data-pi-enh-raw-snippet") || snippetSpan.textContent;
        if (!snippetSpan.hasAttribute("data-pi-enh-raw-snippet")) {
          snippetSpan.setAttribute("data-pi-enh-raw-snippet", rawSnippet);
        }
        regex.lastIndex = 0;
        if (regex.test(rawSnippet)) {
          const nextSnippetHtml = renderSearchHighlight(rawSnippet, regex);
          if (!searchHighlightMatches(snippetSpan, nextSnippetHtml)) {
            snippetSpan.innerHTML = nextSnippetHtml;
          }
        }
      }

      // 3. 多关键词匹配片段键盘 ↑ / ↓ 方向键定位导航器 (Snippet Navigator)
      const marks = card.querySelectorAll("mark.pi-enh-search-highlight");
      let nav = card.querySelector(".pi-enh-search-snippet-nav");

      if (marks.length > 1) {
        if (!nav) {
          nav = document.createElement("span");
          nav.className = "pi-enh-search-snippet-nav";
          nav.setAttribute("title", "使用键盘 ↑/↓ 键或点击切换定位匹配片段");
          nav.innerHTML = `
            <button type="button" class="pi-enh-snip-btn" data-snip-action="prev" title="上一处 (↑)">▲</button>
            <span class="pi-enh-snip-counter">1/${marks.length}</span>
            <button type="button" class="pi-enh-snip-btn" data-snip-action="next" title="下一处 (↓)">▼</button>
          `;
          const headerRow = card.querySelector("span.mt-1.flex") || card.children[1] || card.firstElementChild;
          if (headerRow) {
            headerRow.appendChild(nav);
          } else {
            card.appendChild(nav);
          }
        } else {
          const counter = nav.querySelector(".pi-enh-snip-counter");
          if (counter && !counter.textContent.endsWith(`/${marks.length}`)) {
            counter.textContent = `1/${marks.length}`;
          }
        }

        if (!card.__piEnhNavBound) {
          card.__piEnhNavBound = true;
          card.addEventListener("mouseenter", () => {
            activeSearchFocusedCard = card;
          });
          card.addEventListener("mouseleave", () => {
            if (activeSearchFocusedCard === card) {
              activeSearchFocusedCard = null;
            }
            card.querySelectorAll("mark.is-focused-mark").forEach((m) => m.classList.remove("is-focused-mark"));
          });

          card.addEventListener("click", (e) => {
            const btn = e.target.closest(".pi-enh-snip-btn");
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            const action = btn.getAttribute("data-snip-action");
            navigateCardSnippets(card, action === "prev" ? -1 : 1);
          });
        }
      } else if (nav) {
        nav.remove();
      }
    }
  }

  function navigateCardSnippets(card, direction = 1) {
    if (!card) return;
    const marks = Array.from(card.querySelectorAll("mark.pi-enh-search-highlight"));
    if (marks.length <= 1) return;

    let curIdx = marks.findIndex((m) => m.classList.contains("is-focused-mark"));
    if (curIdx === -1) curIdx = 0;
    marks[curIdx]?.classList.remove("is-focused-mark");

    const nextIdx = (curIdx + direction + marks.length) % marks.length;
    const targetMark = marks[nextIdx];
    if (targetMark) {
      targetMark.classList.add("is-focused-mark");
      targetMark.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }

    const counter = card.querySelector(".pi-enh-snip-counter");
    if (counter) {
      counter.textContent = `${nextIdx + 1}/${marks.length}`;
    }
  }

  addManagedListener(window, "keydown", (e) => {
    const target = e.target;
    if (target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
    if (target?.closest?.("[data-pi-native-search-row]")) return;
    const card = target?.closest?.("[data-search-session-id]") || activeSearchFocusedCard;
    if (!card) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const marks = card.querySelectorAll("mark.pi-enh-search-highlight");
      if (marks.length <= 1) return;
      e.preventDefault();
      e.stopPropagation();
      navigateCardSnippets(card, e.key === "ArrowDown" ? 1 : -1);
    }
  }, true);

  function syncSessionSearchTagFilterBar() {
    const nativeHost = document.querySelector("[data-pi-native-tag-filter-host]");
    if (nativeHost) {
      for (const bar of document.querySelectorAll(".pi-enh-session-tag-filter-bar")) {
        if (!nativeHost.contains(bar)) bar.remove();
      }
      return;
    }
    if (!isPluginEnabled("session-tags")) {
      document.querySelector(".pi-enh-session-tag-filter-bar")?.remove();
      return;
    }

    const allTags = readSessionTagsDefinitions();
    if (allTags.length === 0) {
      document.querySelector(".pi-enh-session-tag-filter-bar")?.remove();
      return;
    }

    const input = getSessionSearchInput();
    const isSearchOpen = !!input && input.isConnected && input.offsetParent !== null;
    const isFiltered = activeSessionFilterTagId && activeSessionFilterTagId !== "all";

    // 核心规则：搜索框打开中始终显示；搜索框关闭中仅当设置了标签过滤时显示，若是“全部”则绝不显示
    const shouldShow = isSearchOpen || isFiltered;

    if (!shouldShow) {
      document.querySelector(".pi-enh-session-tag-filter-bar")?.remove();
      return;
    }

    // 锚点定位：搜索中挂在 input 后；非搜索时挂在工作区选择栏后
    let anchor = null;
    if (isSearchOpen) {
      anchor = input;
    } else {
      const sidebar = document.querySelector(".sidebar-container") || document.querySelector("aside");
      if (sidebar) {
        const projectBtn = sidebar.querySelector("button[title*='选择项目'], button[aria-label*='选择项目'], button:has([title*='/'])");
        if (projectBtn?.parentElement) {
          anchor = projectBtn.parentElement;
        } else {
          anchor = sidebar.firstElementChild?.firstElementChild || sidebar.firstElementChild;
        }
      }
    }

    if (!anchor) return;

    let filterBar = document.querySelector(".pi-enh-session-tag-filter-bar");
    if (!filterBar) {
      filterBar = document.createElement("div");
      filterBar.className = "pi-enh-session-tag-filter-bar";
    }

    if (filterBar.previousElementSibling !== anchor) {
      anchor.after(filterBar);
    }

    const pillsHtml = [
      `<button type="button" class="pi-enh-tag-filter-pill${activeSessionFilterTagId === "all" ? " is-active" : ""}" data-tag-filter-id="all">全部</button>`,
      ...allTags.map((tag) => {
        const isActive = activeSessionFilterTagId === tag.id;
        const palette = getTagPaletteItem(tag.color);
        return `<button type="button" class="pi-enh-tag-filter-pill${isActive ? " is-active" : ""}" data-tag-filter-id="${tag.id}" style="--filter-pill-bg:${palette.bg};--filter-pill-border:${palette.border};--filter-pill-color:${palette.color};">
          <span class="pi-enh-tag-dot" style="background:${tag.color};"></span>
          <span>${escapeHtml(tag.name)}</span>
        </button>`;
      }),
    ].join("");

    if (filterBar.innerHTML !== pillsHtml) {
      filterBar.innerHTML = pillsHtml;
    }

    if (!filterBar.__piEnhBound) {
      filterBar.__piEnhBound = true;
      filterBar.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-tag-filter-id]");
        if (!btn) return;
        const targetId = btn.getAttribute("data-tag-filter-id");
        setSearchTagFilter(targetId);

        syncSessionSearchTagFilterBar();
        filterSearchResultsByTag();

        const searchInp = getSessionSearchInput();
        if (searchInp && searchInp.isConnected && searchInp.value.trim()) {
          searchInp.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          requestSessionListRefresh(false, true);
        }
      });
    }
  }

  // 搜索框 0 延迟实时同步开闭监听器（仅在原生 host 尚未挂载前生效，自动收拢至侧边栏并按 rAF 合并）
  let searchInputObserver = null;
  let searchInputObservedTarget = null;
  let searchInputSyncFrameId = null;
  function initSearchInputObserver() {
    if (searchInputObserver || typeof MutationObserver === "undefined" || document.querySelector("[data-pi-native-tag-filter-host]")) return;
    const cancelPendingFrame = () => {
      if (searchInputSyncFrameId !== null && typeof cancelAnimationFrame === "function") {
        try { cancelAnimationFrame(searchInputSyncFrameId); } catch (e) {}
      }
      searchInputSyncFrameId = null;
    };
    const observer = new MutationObserver((mutations) => {
      if (document.querySelector("[data-pi-native-tag-filter-host]")) { if (typeof searchInputSyncFrameId !== "undefined") cancelPendingFrame(); observer.disconnect(); searchInputObserver = null; return; }
      if (typeof isMutatingInternally !== "undefined" && isMutatingInternally) return;
      if (searchInputObservedTarget === document.body || searchInputObservedTarget === document.documentElement) {
        const sidebar = document.querySelector(".sidebar-container");
        if (sidebar && sidebar !== searchInputObservedTarget) {
          try {
            observer.disconnect();
            observer.observe(sidebar, { childList: true, subtree: true });
            searchInputObservedTarget = sidebar;
          } catch (e) {}
        }
      }
      let hasElementChange = false;
      for (let i = 0; i < (mutations ? mutations.length : 0); i++) {
        const m = mutations[i];
        if (m.type !== "childList") continue;
        if ((m.addedNodes && m.addedNodes.length > 0) || (m.removedNodes && m.removedNodes.length > 0)) {
          for (let j = 0; j < (m.addedNodes ? m.addedNodes.length : 0); j++) {
            if (m.addedNodes[j].nodeType === 1) { hasElementChange = true; break; }
          }
          if (!hasElementChange) {
            for (let j = 0; j < (m.removedNodes ? m.removedNodes.length : 0); j++) {
              if (m.removedNodes[j].nodeType === 1) { hasElementChange = true; break; }
            }
          }
        }
        if (hasElementChange) break;
      }
      if (!hasElementChange) return;

      const run = () => {
        searchInputSyncFrameId = null;
        if (isDisposed) return;
        syncSessionSearchTagFilterBar();
        if (document.querySelector("[data-pi-native-tag-filter-host]")) {
          cancelPendingFrame();
          observer.disconnect();
          searchInputObserver = null;
          searchInputObservedTarget = null;
        }
      };
      if (typeof requestAnimationFrame === "function") {
        if (searchInputSyncFrameId === null) {
          searchInputSyncFrameId = requestAnimationFrame(run);
        }
      } else {
        run();
      }
    });

    try {
      const target = document.querySelector(".sidebar-container") || document.body;
      searchInputObservedTarget = target;
      observer.observe(target, { childList: true, subtree: true });
      searchInputObserver = observer;
      activeCleanups.push(() => {
        cancelPendingFrame();
        observer.disconnect();
        searchInputObserver = null;
        searchInputObservedTarget = null;
      });
    } catch (e) {}
  }

  addManagedListener(document, "click", (e) => {
    const btn = e.target?.closest?.('button[aria-controls="session-search-input"], button[title*="搜索对话"], button[aria-label*="搜索对话"], button[title*="Search conversations"]');
    if (btn) {
      prewarmSessionSearchIndex();
      setTimeout(() => syncSessionSearchTagFilterBar(), 0);
    }

  }, true);

  addManagedListener(document, "mouseover", (e) => {
    const btn = e.target?.closest?.('button[aria-controls="session-search-input"], button[title*="搜索对话"], button[aria-label*="搜索对话"], button[title*="Search conversations"]');
    if (btn) prewarmSessionSearchIndex();
  }, { passive: true });

  initSearchInputObserver();

  /* @pi-chunk:secondary-ui:end */
  // ==========================================
  // stop-fast-response (停止即时响应) 插件核心实现
  // ==========================================
  const AGENT_ABORT_COMMAND_TYPES = new Set([
    "abort",
    "abort_bash",
    "abort_compaction",
    "abort_retry"
  ]);

  const pendingStopRequests = new Map();
  const pendingStopRuntimePreparations = new Map();

  async function prepareStopRuntimeForPrompt(target, input, init) {
    if (target?.sessionId?.startsWith?.("codex:")) return;
    const entry = { cancelled: false };
    let entries = pendingStopRuntimePreparations.get(target.sessionId);
    if (!entries) pendingStopRuntimePreparations.set(target.sessionId, entries = new Set());
    entries.add(entry);
    const signal = init?.signal || input?.signal;
    const checkCancelled = () => {
      if (entry.cancelled || signal?.aborted) throw new DOMException("消息已在启动前停止", "AbortError");
    };
    try {
      checkCancelled();
      const activeFetch = baseFetch || originalWindowFetch;
      if (!activeFetch) return;
      const headers = new Headers(init?.headers || input?.headers);
      headers.set("Content-Type", "application/json");
      const call = (type) => activeFetch.call(window, target.urlStr, {
        method: "POST", headers, credentials: init?.credentials || input?.credentials || "same-origin",
        signal, body: JSON.stringify({ type })
      });
      const response = await call("get_state");
      checkCancelled();
      if (!response.ok) return;
      const result = await response.json();
      const state = result?.data || result;
      checkCancelled();
      // Never reload a running session or consume its user queue. Fresh SDK
      // resources are loaded only at the existing idle command boundary.
      if (state?.isStreaming || state?.isPromptRunning || state?.isBashRunning || state?.isCompacting) return;
      if (state?.model?.provider === "codex" || state?.executionEngine === "codex") return;
      if (state?.stopRuntimeVersion === "1.0.0" && ["1.0.0", "not-applicable"].includes(state?.subagentCancellationVersion)) return;
      const reload = await call("reload");
      checkCancelled();
      if (!reload.ok) throw new Error("停止保护更新失败，消息未启动");
    } finally {
      entries.delete(entry);
      if (!entries.size) pendingStopRuntimePreparations.delete(target.sessionId);
    }
  }

  // 记录每个 DOM 按钮最初的属性以及当前持有反馈的 token 集合
  // 使用 WeakMap 避免持有已销毁 DOM 的引用引起内存泄漏
  const buttonOriginalAttrs = new WeakMap();
  const buttonFeedbackHolders = new WeakMap();
  // 记录每个 token 关联的 DOM 按钮，用于精确按 own entry / sid 还原与隔离
  const tokenFeedbackMap = new Map();
  const sessionActiveTokens = new Map();

  function ensureStopFastResponseStyle() { getSessionCacheEngine()?.ensureStopFastResponseStyle?.(); }
  function removeStopFastResponseStyle() { getSessionCacheEngine()?.removeStopFastResponseStyle?.(); }
  function clearStopFeedback(sessionId, token) { getSessionCacheEngine()?.clearStopFeedback?.(sessionId, token); }
  if (typeof isPluginEnabled === "function" ? isPluginEnabled("stop-fast-response") : true) ensureStopFastResponseStyle();
  if (typeof window !== "undefined") {
    window.__PI_ENH_CLEAR_STOP_FEEDBACK__ = clearStopFeedback;
    window.__PI_ENH_ENSURE_STOP_STYLE__ = ensureStopFastResponseStyle;
    window.__PI_ENH_REMOVE_STOP_STYLE__ = removeStopFastResponseStyle;
  }
  if (typeof activeCleanups !== "undefined" && Array.isArray(activeCleanups)) {
    activeCleanups.push(() => {
      for (const entries of pendingStopRuntimePreparations.values()) for (const entry of entries) entry.cancelled = true;
      pendingStopRuntimePreparations.clear();
      clearStopFeedback();
      removeStopFastResponseStyle();
      if (typeof window !== "undefined") {
        delete window.__PI_ENH_CLEAR_STOP_FEEDBACK__;
        delete window.__PI_ENH_ENSURE_STOP_STYLE__;
        delete window.__PI_ENH_REMOVE_STOP_STYLE__;
      }
    });
  }
  function isSameOriginExactAgentPost(input, init) { return getSessionCacheEngine()?.isSameOriginExactAgentPost?.(input, init) ?? null; }
  function peekAgentAbortTypeSync(input, init) { return getSessionCacheEngine()?.peekAgentAbortTypeSync?.(input, init) ?? null; }
  function resolveAgentAbortType(input, init) { return getSessionCacheEngine()?.resolveAgentAbortType?.(input, init) || Promise.resolve(null); }
  function dispatchDirectStopFetch(targetInfo, abortType, input, init) {
    const engine = getSessionCacheEngine();
    if (engine?.dispatchDirectStopFetch) return engine.dispatchDirectStopFetch(this, targetInfo, abortType, input, init, getSessionCacheEngineDeps());
    return safeNativeFetch(input, init);
  }
  async function interceptedFetch(input, init) {
    if (isPluginEnabled("stop-fast-response")) {
      const agentTarget = isSameOriginExactAgentPost(input, init);
      if (agentTarget) {
        const syncAbortType = peekAgentAbortTypeSync(input, init);
        if (syncAbortType) {
          return dispatchDirectStopFetch.call(this, agentTarget, syncAbortType, input, init);
        }
        let commandType = null;
        if (typeof init?.body === "string") {
          try { commandType = JSON.parse(init.body)?.type; } catch (_) {}
        }
        if (commandType === "prompt" && !agentTarget?.sessionId?.startsWith?.("codex:")) {
          await prepareStopRuntimeForPrompt(agentTarget, input, init);
        }
        const asyncAbortType = await resolveAgentAbortType(input, init);
        if (asyncAbortType) {
          return dispatchDirectStopFetch.call(this, agentTarget, asyncAbortType, input, init);
        }
      }
    }

    const url = typeof input === "string" ? input : input?.url || "";
    const request = beginHistoryPageRequest(url, input, init);
    try {
      const response = await interceptedFetchCore.call(this, input, request?.init || init);
      await request?.finish(response);
      return response;
    } catch (error) {
      await request?.finish(null, error);
      throw error;
    }
  }

  async function interceptedFetchCore(input, init) {
    const engine = getSessionCacheEngine();
    if (!engine?.interceptedFetchPre || !engine?.interceptedFetchPost) {
      return safeNativeFetch(input, init);
    }
    const pre = await engine.interceptedFetchPre(this, input, init, getSessionCacheEngineDeps(), getHistoryOrderEngineDeps());
    if (pre.earlyResponse) return pre.earlyResponse;
    let response = pre.response;
    const { requestUrl, requestMethod } = pre;
    // Keep native GET/poll state authoritative, including changes from another browser.
    if (!window.__PI_NATIVE_COMPOSER_MODE_STORE__ && response?.ok && requestMethod === "GET" && /\/api\/agent\/[^/?#]+(?:[?#]|$)/.test(requestUrl)) {
      const state = await response.clone().json().catch(() => null);
      const parsedMode = parseExtensionStatus(state?.state, "composer-modes");
      if (parsedMode?.version === 1 && ["normal", "plan", "goal"].includes(parsedMode.mode)) {
        composerModesStateMap.set(extractSessionIdFromUrl(requestUrl), parsedMode);
      }
    }
    // 捕获会话列表以维护全量会话索引、剔除已删除会话并提供新鲜度感知
    return engine.interceptedFetchPost(response, pre, getSessionCacheEngineDeps());
  }
  function isAgentGetToolsRequest(input, init, method, urlStr, targetSessionId) {
    return getSessionCacheEngine()?.isAgentGetToolsRequest?.(input, init, method, urlStr, targetSessionId) || Promise.resolve(false);
  }
  function readSessionRunningState(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return null;
    }
    if (payload.error) {
      return null;
    }
    const unwrapped = (payload.data && typeof payload.data === "object" && !Array.isArray(payload.data))
      ? payload.data
      : payload;
    if (unwrapped.error) {
      return null;
    }

    // 1. 优先 nested state 明确布尔 isStreaming / isPromptRunning / isBashRunning 的 OR
    // /api/sessions/:id/state 接口规范：rpc?.isAlive() 返回 { running: true, state: await rpc.send(get_state) }
    // 此时顶层 running: true 仅代表 RPC 进程存活，不能作为任务正在运行的依据；
    // 当 state 内明确提供布尔字段时，全 false 表示 idle，即便外层 running: true
    const stateObj = unwrapped.state;
    if (stateObj && typeof stateObj === "object" && !Array.isArray(stateObj)) {
      const isStreamingBool = typeof stateObj.isStreaming === "boolean";
      const isPromptBool = typeof stateObj.isPromptRunning === "boolean";
      const isBashBool = typeof stateObj.isBashRunning === "boolean";
      const isCompactingBool = typeof stateObj.isCompacting === "boolean";

      if (isStreamingBool || isPromptBool || isBashBool || isCompactingBool) {
        return Boolean(
          (isStreamingBool && stateObj.isStreaming) ||
          (isPromptBool && stateObj.isPromptRunning) ||
          (isBashBool && stateObj.isBashRunning) ||
          (isCompactingBool && stateObj.isCompacting)
        );
      }
    }

    // 2. 支持 agent GET 顶层明确任务布尔状态字段 (isStreaming / isPromptRunning / isBashRunning / isCompacting)
    const topStreamingBool = typeof unwrapped.isStreaming === "boolean";
    const topPromptBool = typeof unwrapped.isPromptRunning === "boolean";
    const topBashBool = typeof unwrapped.isBashRunning === "boolean";
    const topCompactingBool = typeof unwrapped.isCompacting === "boolean";
    if (topStreamingBool || topPromptBool || topBashBool || topCompactingBool) {
      return Boolean(
        (topStreamingBool && unwrapped.isStreaming) ||
        (topPromptBool && unwrapped.isPromptRunning) ||
        (topBashBool && unwrapped.isBashRunning) ||
        (topCompactingBool && unwrapped.isCompacting)
      );
    }

    // 3. 只有外层 running: false 可作为未连/未运行证据；running: true 单独不当任务运行，字段缺失或 error 返回 null
    if (typeof unwrapped.running === "boolean") {
      if (unwrapped.running === false) {
        return false;
      }
      return null;
    }

    return null;
  }


  function hasAuthoritativeContextState(payload) {
    if (!payload || typeof payload !== "object") return false;
    if (payload.runtimeAlive === false) return true;
    return Boolean(payload.state && typeof payload.state === "object"
      && Object.prototype.hasOwnProperty.call(payload.state, "contextUsage"));
  }

  async function cachedSessionFetch(input, init) {
    const activeFetch = baseFetch || originalWindowFetch || (typeof fetch === "function" ? fetch : null);
    if (!activeFetch) return Promise.reject(new Error("fetch unavailable"));

    const method = (
      (init && typeof init.method === "string" ? init.method : null) ||
      (input && typeof input === "object" && typeof input.method === "string" ? input.method : null) ||
      "GET"
    ).toUpperCase();
    const urlStr = typeof input === "string" ? input : input?.url ? input.url : String(input);
    // Native state owners need a current response for run/stop reconciliation.
    // Keep the old cache available to legacy callers, but do not substitute an
    // idle snapshot for an explicitly identified native state read.
    if (method === "GET") {
      try {
        const headers = new Headers(init?.headers || input?.headers);
        const base = (typeof window !== "undefined" && window.location?.href) || "http://localhost";
        const parsed = new URL(urlStr, base);
        if (headers.get("X-Pi-Native-State") === "1" && parsed.origin === new URL(base).origin
            && /^\/api\/(?:agent\/[^/]+|sessions\/[^/]+\/state)\/?$/.test(parsed.pathname)) {
          return activeFetch(input, init);
        }
        // The native thinking component owns retry and in-flight caching.
        if (headers.get("X-Pi-Native-Thinking") === "1" && parsed.origin === new URL(base).origin
            && /^\/api\/sessions\/[^/]+\/entries\/[^/]+\/thinking\/?$/.test(parsed.pathname)) {
          return activeFetch(input, init);
        }
      } catch (_) { /* A malformed request follows the existing path. */ }
    }
    // HEAD is a read-only validator, never an Agent command or cache mutation.
    if (method === "HEAD") return activeFetch(input, init);
    // Native versioned envelopes own their exact baseline; directly return activeFetch without caching or rewriting.
    if (method === "GET" && /\/api\/sessions\/[^/?#]+\?(?:[^#]*&)?sync=1(?=[&#]|$)/.test(urlStr)) {
      return activeFetch(input, init);
    }

    // 场景 0: 拦截外部文件/UNC路径请求，由本地桥接服务兜底读取，彻底解决 Access denied
    if (method === "GET" && urlStr.includes("/api/files/")) {
      const fileResp = await handleObsidianFileFetch(input, init, urlStr, activeFetch);
      if (fileResp) return fileResp;
    }

    if (method === "DELETE") {
      const sessionId = extractSessionIdFromUrl(urlStr);
      if (sessionId) {
        const path = "/api/sessions/" + encodeURIComponent(sessionId);
        if (urlStr === path || urlStr === window.location.origin + path) {
          const result = await executeSessionDelete.call(this, sessionId, input, init, activeFetch);
          if (!result.response) throw result.error;
          return result.response;
        }
        // A nested route has its own response contract; retain its original preflight.
        await ensureSessionIngestedBeforeDelete(sessionId);
      }
      return activeFetch.apply(this, arguments);
    }
    if (!isPluginEnabled("session-memory-cache")) return activeFetch.apply(this, arguments);

    // An explicit no-store request requires a fresh response, including state.
    if (method === "GET" && (init?.cache ?? input?.cache) === "no-store" && !isPrimarySessionDetailUrl(urlStr)) {
      return activeFetch.apply(this, arguments);
    }

    if (method !== "GET") {
      const targetSessionId = extractSessionIdFromUrl(urlStr);
      if (targetSessionId) {
        // 仅精确针对 POST /api/agent/:id 的已核验只读命令与中止/停止命令豁免失效与升级，保留透传不缓存工具响应
        const isReadOnlyGetTools = await isAgentGetToolsRequest(input, init, method, urlStr, targetSessionId);
        const isAbortCmd = (typeof isPluginEnabled === "function" ? isPluginEnabled("stop-fast-response") : true)
          ? await resolveAgentAbortType(input, init)
          : null;
        if (!isReadOnlyGetTools && !isAbortCmd) {
          const lazyEs = dormantSessionEventSources.get(targetSessionId);
          if (lazyEs && typeof lazyEs.upgradeToReal === "function") {
            try { await lazyEs.upgradeToReal(); } catch (_) {}
          }
          markSessionRunning(targetSessionId, true, { skipPreload: true, explicit: true });
          void invalidateSessionCache(targetSessionId);
        }
      }
      return activeFetch.apply(this, arguments);
    }

    const sessionId = extractSessionIdFromUrl(urlStr);

    if (!sessionId) {
      return activeFetch.apply(this, arguments);
    }

    const entry = getOrCreateSessionEntry(sessionId);

    // 场景 0: 仅裸 /api/agent/:id 是状态请求。回执、收件箱、交互
    // 以及子路径不能复用空闲状态缓存，否则未知送达永远无法核对。
    if (urlStr.includes("/api/agent/")) {
      let isExactAgentState = false;
      try {
        const base = (typeof window !== "undefined" && window.location?.href) || "http://localhost";
        const parsed = new URL(urlStr, base);
        isExactAgentState = parsed.origin === new URL(base).origin && /^\/api\/agent\/[^/]+$/.test(parsed.pathname) && !parsed.search;
      } catch (_) {}
      if (!isExactAgentState) return activeFetch(input, init);
      // Agent state is authoritative; a cached session-state snapshot or
      // fabricated idle result cannot represent this endpoint.
      const reqGeneration = entry.runGeneration;
      const realResp = await activeFetch(input, { ...init, cache: "no-store" });
      if (realResp && (realResp.ok || realResp.status === 200)) {
        try {
          const clone = typeof realResp.clone === "function" ? realResp.clone() : realResp;
          clone.json().then(data => {
            if (reqGeneration !== entry.runGeneration) return;
            const runningState = readSessionRunningState(data);
            if (runningState === true) {
              markSessionRunning(sessionId, true);
            } else if (runningState === false) {
              markSessionRunning(sessionId, false, { settled: true });
            }
          }).catch(() => {});
        } catch (e) {}
      }
      return realResp;
    }

    // 场景 1: 不可变条目资源缓存（思考过程 / 媒体图片）
    const isThinkingOrMedia = urlStr.includes("/thinking") || urlStr.includes("/tool-result-image");
    if (isThinkingOrMedia) {
      const cached = entry.immutableAssets.get(urlStr);
      if (cached) {
        return createCachedResponse(cached.data);
      }
      const realResp = await activeFetch(input, { ...init, cache: "no-store" });
      if (realResp && (realResp.ok || realResp.status === 200)) {
        try {
          const clone = typeof realResp.clone === "function" ? realResp.clone() : realResp;
          const json = await clone.json();
          entry.immutableAssets.set(urlStr, { data: json, timestamp: Date.now() });
        } catch (e) {}
      }
      return realResp;
    }

    // 场景 2: 会话状态请求 (/api/sessions/:id/state)
    const isStateRequest = urlStr.endsWith("/state") || urlStr.includes("/state?");
    if (isStateRequest) {
      if (
        isPluginEnabled("session-memory-cache") &&
        knownSessionsMap.has(sessionId) &&
        !entry.isRunning &&
        !entry.hasPendingAgentEnd &&
        !(typeof isChatSessionRunning === "function" && isChatSessionRunning(sessionId)) &&
        hasAuthoritativeContextState(entry.state?.data)
      ) {
        return createCachedResponse(entry.state.data, {}, "IDLE_STATE");
      }
      const reqGeneration = entry.runGeneration;
      const realResp = await activeFetch(input, { ...init, cache: "no-store" });
      if (realResp && (realResp.ok || realResp.status === 200)) {
        try {
          const clone = typeof realResp.clone === "function" ? realResp.clone() : realResp;
          const json = await clone.json();
          if (reqGeneration === entry.runGeneration) {
            const runningState = readSessionRunningState(json);
            if (typeof runningState === "boolean") {
              entry.state = { data: json, timestamp: Date.now(), isRunning: runningState };
              if (runningState) {
                markSessionRunning(sessionId, true);
              } else {
                markSessionRunning(sessionId, false, { settled: true });
              }
            } else {
              // 仅在读到明确布尔运行态时采信；字段缺失、error 或未知 running:true 不能凭空标完成
              entry.state = { data: json, timestamp: Date.now() };
            }
          }
        } catch (e) {}
      }
      return realResp;
    }

    // metricsOnly 请求直接透传 activeFetch 响应，绝不破坏性投影剥离 model/content/stopReason/details，保证权威统计元数据完整
    if (/[?&]metricsOnly=1(?:&|$)/.test(urlStr)) {
      return activeFetch(input, { ...init, cache: "no-store" });
    }

    // 场景 3: 主会话详情与翻页上下文 (/api/sessions/:id 和 /context)
    // 关键规范：当会话缓存插件被禁用时，绝对不拦截原生会话详情与 context 请求，100% 透传原生网络行为
    if (!isPluginEnabled("session-memory-cache")) {
      return activeFetch.apply(this, arguments);
    }

    // 关键不变量：原生可见会话请求 tail=1000 不得截成 tail=80 后用原 URL 冒充完整快照；只后台预热允许 80
    // 原生页面发起的可见请求无论是否为当前激活会话，均严格保留原始 URL 与 tail 参数，确保尾长一致与快照权威完整
    const effectiveUrl = urlStr;
    const fetchInput = input;

    const isHistoricalPage = /[?&]before=/.test(urlStr);
    const bypassCache = Boolean(entry.forceBypassCache && !isHistoricalPage);

    const cachedDetail = !bypassCache ? findCompatibleSessionDetail(entry, urlStr) : null;
    const persistentDetail = !bypassCache && !cachedDetail && canUsePersistentSessionCache() && isPersistableSessionUrl(urlStr)
      ? await readPersistentSessionDetail(sessionId, urlStr)
      : null;
    const persistedTs = Number(persistentDetail?._cachedAt) > 0 ? Number(persistentDetail._cachedAt) : 0;
    const candidate = !bypassCache
      ? (cachedDetail || (persistentDetail ? { data: persistentDetail, timestamp: persistedTs, isPersistent: true } : null))
      : null;

    // ========================================================
    // 纯粹坚定的 Local-First 架构（用户要求：先从本地缓存读取秒开，再去后台核对指纹）
    // 只要本地存在完整有效的候选快照（内存或 PersistentStorage CacheStorage/IndexedDB）：
    // 1. 0 毫秒立即返回本地快照给 React 上屏渲染，杜绝任何白屏或 loading 等待；
    // 2. 将版本比对与增量同步 100% 移至后台静默执行 (Stale-While-Revalidate + Tail Sync)！
    // ========================================================
    if (candidate && candidate.data && isSnapshotComplete(candidate.data)) {
      entry.lastAccessed = Date.now();
      if (candidate.isPersistent) {
        commitSessionDetailSnapshot(sessionId, entry, urlStr, candidate.data, candidate.timestamp || 0);
        enforceSessionCacheLRU();
      }
      if (candidate.data) {
        recordSessionModelMetadataFromPayload(sessionId, candidate.data);
      }
      if (!isHistoricalPage && isWarmSessionSnapshotUrl(urlStr)) {
        const nowForReval = Date.now();
        const activeSidForReval = getActiveSessionId() || getCurrentSessionId();
        const isUrgentSync = Boolean(
          entry.needsFreshSync ||
          entry.hasPendingAgentEnd ||
          candidate.isPersistent ||
          isSessionCacheStale(sessionId, entry, urlStr, candidate)
        );
        const isSuppressedBySkipWindow = !isUrgentSync && Boolean(
          entry._skipNextRevalidationUntil && nowForReval < entry._skipNextRevalidationUntil
        );
        const isWithinCooldown = !isUrgentSync && Boolean(
          !candidate.isPersistent && nowForReval - (entry._lastRevalidatedAt || candidate.timestamp || 0) < 3000
        );

        if (entry._revalidating) {
          if (isUrgentSync) {
            entry._revalidationQueued = true;
          }
        } else if (isSuppressedBySkipWindow || isWithinCooldown) {
          if (entry._skipNextRevalidationUntil && nowForReval < entry._skipNextRevalidationUntil) {
            entry._skipNextRevalidationUntil = 0;
          }
        } else {
          entry._skipNextRevalidationUntil = 0;
          entry._revalidating = true;
          entry._revalidationQueued = false;
          const capturedPersistentCacheEpoch = persistentCacheEpoch;
          const capturedSessionEpoch = persistentSessionEpochs.get(sessionId) || 0;
          const capturedRevalEpoch = entry._revalidationEpoch || 0;
          const capturedEntry = entry;

          const isRevalidationValid = () => {
            if (isDisposed) return false;
            if (persistentCacheEpoch !== capturedPersistentCacheEpoch) return false;
            if ((persistentSessionEpochs.get(sessionId) || 0) !== capturedSessionEpoch) return false;
            if (sessionMemoryCache.get(sessionId) !== capturedEntry) return false;
            if (capturedEntry.forceBypassCache) return false;
            if ((capturedEntry._revalidationEpoch || 0) !== capturedRevalEpoch) return false;
            return true;
          };

          const runBackgroundRevalidation = async () => {
            try {
              if (!isRevalidationValid()) return;
              const currentSlot = findCompatibleSessionDetail(capturedEntry, urlStr) || capturedEntry.detailRequests.get(urlStr);
              const baseSnapshot = (currentSlot?.data && isSnapshotComplete(currentSlot.data)) ? currentSlot.data : candidate.data;
              const bgInit = { ...init, cache: "no-store" };
              const baseRev = typeof baseSnapshot?.snapshotRevision === "string" && baseSnapshot.snapshotRevision
                ? baseSnapshot.snapshotRevision
                : null;
              const anchors = buildSessionSyncAnchors(baseSnapshot);
              const revalInput = (baseRev || anchors.length)
                ? buildEnhancementSyncUrl(effectiveUrl, baseRev, anchors)
                : fetchInput;
              const bgResp = await activeFetch(revalInput, bgInit);
              if (!isRevalidationValid()) return;
              if (bgResp && (bgResp.ok || bgResp.status === 200)) {
                const rawJson = await bgResp.json();
                if (!isRevalidationValid()) return;
                let reconciled = reconcileEnhancementSyncPayload(baseSnapshot, rawJson);
                if (reconciled.action === "invalid_delta") {
                  const fallbackResp = await activeFetch(fetchInput, bgInit);
                  if (!isRevalidationValid()) return;
                  if (!fallbackResp || (!fallbackResp.ok && fallbackResp.status !== 200)) return;
                  const fallbackJson = await fallbackResp.json();
                  if (!isRevalidationValid()) return;
                  reconciled = reconcileEnhancementSyncPayload(baseSnapshot, fallbackJson);
                }
                if (reconciled.action === "unchanged") {
                  const doneNow = Date.now();
                  capturedEntry._lastRevalidatedAt = doneNow;
                  if (!capturedEntry.hasPendingAgentEnd) {
                    capturedEntry.needsFreshSync = false;
                  }
                  const unchangedBase = reconciled.data || baseSnapshot;
                  if (unchangedBase) {
                    const stampedUnchanged = withSessionCacheTimestamp(unchangedBase, doneNow);
                    commitSessionDetailSnapshot(sessionId, capturedEntry, urlStr, stampedUnchanged, doneNow);
                    void persistSessionDetail(sessionId, urlStr, stampedUnchanged);
                  }
                  return;
                }
                if (reconciled.action === "delta" || reconciled.action === "reset" || reconciled.action === "legacy") {
                  let freshData = reconciled.data;
                  const candidateMsgs = baseSnapshot?.context?.messages || [];
                  const freshMsgs = freshData?.context?.messages;
                  const isFreshEmpty = candidateMsgs.length > 0 && (!Array.isArray(freshMsgs) || freshMsgs.length === 0);
                  if (!freshData || isFreshEmpty || !isSnapshotComplete(freshData)) {
                    return;
                  }
                  const isExplicitDelta = reconciled.action === "delta" && (
                    Number(rawJson?.keepCount) < candidateMsgs.length ||
                    Number(rawJson?.dropCount) > 0 ||
                    (Array.isArray(rawJson?.tailMessages) && rawJson.tailMessages.length > 0)
                  );
                  const hasDiff = isExplicitDelta || hasSessionDataChanged(baseSnapshot, freshData);
                  if (!hasDiff && !freshData.snapshotRevision && baseSnapshot?.snapshotRevision) {
                    freshData = { ...freshData, snapshotRevision: baseSnapshot.snapshotRevision };
                  }
                  const now = Date.now();
                  capturedEntry._lastRevalidatedAt = now;
                  if (!capturedEntry.hasPendingAgentEnd) {
                    capturedEntry.needsFreshSync = false;
                  }
                  const stampedFresh = withSessionCacheTimestamp(freshData, now);
                  commitSessionDetailSnapshot(sessionId, capturedEntry, urlStr, stampedFresh, now);
                  recordSessionModelMetadataFromPayload(sessionId, stampedFresh);
                  capturedEntry.lastAccessed = now;
                  void persistSessionDetail(sessionId, urlStr, stampedFresh);
                  const currentActiveSid = getActiveSessionId() || getCurrentSessionId();
                  if (hasDiff && currentActiveSid === sessionId) {
                    entry._skipNextRevalidationUntil = Date.now() + 2000;
                    try {
                      if (typeof window.__PI_ENH_RELOAD_SPECIFIC_SESSION__ === "function") {
                        window.__PI_ENH_RELOAD_SPECIFIC_SESSION__(sessionId, false);
                      } else if (typeof window.__PI_WEB_RELOAD_SESSION__ === "function") {
                        window.__PI_WEB_RELOAD_SESSION__(sessionId, false, true);
                      } else if (typeof window.__PI_ENH_RELOAD_CURRENT_SESSION__ === "function") {
                        window.__PI_ENH_RELOAD_CURRENT_SESSION__(false);
                      }
                    } catch (e) {}
                  }
                }
              }
            } catch (err) {}
            finally {
              if (capturedEntry._revalidationQueued && isRevalidationValid()) {
                capturedEntry._revalidationQueued = false;
                scheduleSessionRevalidation(runBackgroundRevalidation, { immediate: true });
              } else {
                capturedEntry._revalidating = false;
                capturedEntry._revalidationQueued = false;
              }
            }
          };

          scheduleSessionRevalidation(runBackgroundRevalidation, {
            immediate: isUrgentSync || activeSidForReval === sessionId,
          });
        }
      }
      return createCachedResponse(candidate.data, {}, candidate.isPersistent ? "PERSISTENT" : "HIT");
    }

    // 仅在本地完全没有候选快照（全新冷会话）或用户显式要求强制绕过缓存时，才走以下网络拉取
    const isSimpleGet = isSimpleCoalesceableGet(input, init);
    const explicitCachePolicy = (init && typeof init.cache === "string") ? init.cache : "default";
    const coalesceKey = JSON.stringify([urlStr, explicitCachePolicy]);
    const canCoalesceCold = !bypassCache && !isHistoricalPage && isWarmSessionSnapshotUrl(urlStr) && !urlStr.includes("/context") && isSimpleGet;
    if (canCoalesceCold && inFlightSessionDetailRequests.has(coalesceKey)) {
      try {
        const sharedJson = await inFlightSessionDetailRequests.get(coalesceKey);
        if (sharedJson) return createCachedResponse(sharedJson, {}, "COALESCED");
      } catch (_) {}
    }
    const liveInit = { ...init, cache: "no-store" };
    let resolveColdFlight = null;
    let coldFlightPromise = null;
    if (canCoalesceCold) {
      coldFlightPromise = new Promise((r) => { resolveColdFlight = r; });
      inFlightSessionDetailRequests.set(coalesceKey, coldFlightPromise);
    }
    let realResp = null;
    try {
      realResp = await activeFetch(fetchInput, liveInit);
      if (realResp && (realResp.ok || realResp.status === 200)) {
        try {
          const clone = typeof realResp.clone === "function" ? realResp.clone() : null;
          if (clone) {
            const rawJson = await clone.json();
            const json = rawJson;
            const oldData = entry.detailRequests.get(urlStr)?.data;
            const oldMsgs = oldData?.context?.messages;
            const newMsgs = json?.context?.messages;
            const isFreshEmpty = Array.isArray(oldMsgs) && oldMsgs.length > 0 && Array.isArray(newMsgs) && newMsgs.length === 0;
            if (!isFreshEmpty && isSnapshotComplete(json)) {
              const now = Date.now();
              const stampedJson = withSessionCacheTimestamp(json, now);
              entry.forceBypassCache = false;
              if (!entry.hasPendingAgentEnd) {
                entry.needsFreshSync = false;
              }
              commitSessionDetailSnapshot(sessionId, entry, urlStr, stampedJson, now);
              entry._lastRevalidatedAt = now;
              recordSessionModelMetadataFromPayload(sessionId, stampedJson);
              entry.lastAccessed = now;
              enforceSessionCacheLRU();
              void persistSessionDetail(sessionId, urlStr, stampedJson);
              if (resolveColdFlight) { resolveColdFlight(stampedJson); resolveColdFlight = null; }
              return createCachedResponse(stampedJson, realResp.headers, "LIVE_WINDOW");
            }
          }
        } catch (e) {}
      }
    } finally {
      entry.forceBypassCache = false;
      if (resolveColdFlight) resolveColdFlight(null);
      if (canCoalesceCold && inFlightSessionDetailRequests.get(coalesceKey) === coldFlightPromise) {
        inFlightSessionDetailRequests.delete(coalesceKey);
      }
    }

    return realResp;
  }

  function navigateSessionWithoutRsc(nextUrl) {
    if (!isPluginEnabled("session-memory-cache")) return false;
    try {
      const urlStr = typeof nextUrl === "string" ? nextUrl : nextUrl?.id ? `?session=${encodeURIComponent(nextUrl.id)}` : String(nextUrl || "");
      const finalUrl = urlStr && !urlStr.startsWith("?") && !urlStr.startsWith("/") ? `?session=${encodeURIComponent(urlStr)}` : urlStr;
      window.history.replaceState(window.history.state || null, "", finalUrl);
      return true;
    } catch (e) {
      return false;
    }
  }

  if (typeof window !== "undefined") {
    window.fetch = interceptedFetch;
    window.__PI_ENH_IS_SESSION_INGESTED__ = isSessionIngested;
    window.__PI_ENH_ENSURE_SESSION_INGESTED__ = ensureSessionIngestedBeforeDelete;
    window.__PI_ENH_CLEAR_SESSION_CACHE__ = clearSessionCaches;
    window.__PI_ENH_INVALIDATE_SESSION_CACHE__ = invalidateSessionCache;
    window.__PI_ENH_MARK_SESSION_RUNNING__ = markSessionRunning;
    window.__PI_ENH_IS_SESSION_TERMINALLY_SETTLED__ = isSessionTerminallySettled;
    window.__PI_ENH_MARK_SESSION_SETTLED__ = markSessionSettled;
    window.__PI_ENH_GET_SESSION_CACHE_STATS__ = getSessionCacheStats;
    window.__PI_ENH_GET_SESSION_CACHE_LIMIT__ = getSessionMemoryCacheLimit;
    window.__PI_ENH_SET_SESSION_CACHE_LIMIT__ = setSessionMemoryCacheLimit;
    window.__PI_ENH_PRELOAD_COMPLETED_SESSION__ = preloadCompletedSession;
    window.__PI_ENH_IS_SESSION_PROTECTED__ = isSessionProtectedFromEviction;
    window.__PI_ENH_SESSION_MEMORY_NAV__ = navigateSessionWithoutRsc;
    window.__PI_ENH_SET_BASE_FETCH__ = (fn) => { baseFetch = fn; };
    window.__PI_ENH_KNOWN_SESSIONS__ = knownSessionsMap;
    window.__PI_ENH_INSPECT_SESSION_CACHE_ENTRY__ = (sessionId) => sessionMemoryCache.get(sessionId);
    window.__PI_ENH_SCHEDULE_PRIORITY_PRELOAD__ = schedulePrioritySessionPreloads;
    window.__PI_ENH_GET_SESSION_PRELOAD_PRIORITY__ = getSessionPreloadPriority;

    function reloadSpecificSession(sessionId, notify = true) {
      return Boolean(getSessionCacheEngine()?.reloadSpecificSession?.(sessionId, notify, getSessionCacheEngineDeps()));
    }
    function reloadCurrentSession(notify = true) {
      const sessionId = getActiveSessionId() || getCurrentSessionId();
      if (sessionId) return reloadSpecificSession(sessionId, notify);
      if (typeof window.__PI_WEB_NATIVE_RELOAD_CURRENT_SESSION__ === "function") {
        try { return window.__PI_WEB_NATIVE_RELOAD_CURRENT_SESSION__(Boolean(notify)); } catch {}
      }
      return false;
    }
    window.__PI_ENH_RELOAD_CURRENT_SESSION__ = reloadCurrentSession;
    window.__PI_ENH_RELOAD_SPECIFIC_SESSION__ = reloadSpecificSession;

    const terminalReconcileState = {
      activeTerminalReconcileTimers: new Map(),
      sessionReconcileGenerations: new Map(),
      terminalReconcileControllers: new Map(),
      foregroundReconcileSessions: new Set(),
      terminalReconcileStatus: new Map(),
      sequence: 0,
      sessionTurnBaselines: new Map(),
      sessionExpectedTurnSignatures: new Map(),
    };
    const sessionTurnBaselines = terminalReconcileState.sessionTurnBaselines;
    const sessionExpectedTurnSignatures = terminalReconcileState.sessionExpectedTurnSignatures;
    function getTerminalReconcileDeps() {
      return {
        isDisposed: () => isDisposed,
        isPluginEnabled,
        getCurrentSessionId,
        getActiveSessionId,
        getChatScrollContainer,
        getSessionEntry: (id) => sessionMemoryCache?.get(id),
        getOrCreateSessionEntry,
        findCompatibleSessionDetail,
        isSnapshotComplete,
        isSessionCacheStale,
        withSessionCacheTimestamp,
        commitSessionDetailSnapshot,
        persistSessionDetail,
        showHistorySyncWarning,
        clearHistorySyncWarning,
        reloadCurrentSession,
        getSessionHistoryReloadSignals: () => sessionHistoryReloadSignals,
        getFetch: () => baseFetch || originalWindowFetch || (typeof window !== "undefined" && typeof window.fetch === "function" ? window.fetch : null),
        readSessionRunningState,
        markSessionSettled,
        markSessionRunning,
        broadcastSessionUpdate,
        schedulePrioritySessionPreloads: typeof schedulePrioritySessionPreloads === "function" ? schedulePrioritySessionPreloads : undefined,
      };
    }
    function recordSessionTurnBaseline(sessionId) {
      getTerminalReconcileBridge()?.recordSessionTurnBaseline?.(sessionId, terminalReconcileState, {
        getChatScrollContainer,
        getSessionEntry: (id) => sessionMemoryCache?.get(id),
      });
    }
    function recordSessionTurnMessageEnd(sessionId, data) {
      getTerminalReconcileBridge()?.recordSessionTurnMessageEnd?.(sessionId, data, terminalReconcileState);
    }
    function clearTerminalReconcileTimers(sessionId) {
      const b = getTerminalReconcileBridge();
      if (b?.clearTerminalReconcileTimers) return b.clearTerminalReconcileTimers(sessionId, terminalReconcileState);
      if (sessionId) {
        const t = terminalReconcileState.activeTerminalReconcileTimers.get(sessionId);
        if (t) clearTimeout(t);
        terminalReconcileState.activeTerminalReconcileTimers.delete(sessionId);
        terminalReconcileState.sessionReconcileGenerations.delete(sessionId);
        sessionTurnBaselines.delete(sessionId);
        sessionExpectedTurnSignatures.delete(sessionId);
      } else {
        for (const t of terminalReconcileState.activeTerminalReconcileTimers.values()) clearTimeout(t);
        terminalReconcileState.activeTerminalReconcileTimers.clear();
        terminalReconcileState.sessionReconcileGenerations.clear();
        sessionTurnBaselines.clear();
        sessionExpectedTurnSignatures.clear();
      }
    }
    function parseAuthoritativeTerminalInfo(data) {
      return getTerminalReconcileBridge()?.parseAuthoritativeTerminalInfo?.(data, isSnapshotComplete) ?? null;
    }
    function evaluateTerminalSessionStatus(domState, serverInfo, options = {}) {
      return getTerminalReconcileBridge()?.evaluateTerminalSessionStatus?.(domState, serverInfo, options) ?? { action: "retry", reason: "bridge_pending" };
    }
    function isSessionReconcileActive() {
      return !isDisposed && (isPluginEnabled("session-history-integrity") || isPluginEnabled("session-memory-cache"));
    }
    function scheduleTerminalSessionReconcile(sessionId, options = {}) {
      getTerminalReconcileBridge()?.scheduleTerminalSessionReconcile?.(sessionId, options, terminalReconcileState, getTerminalReconcileDeps());
    }
    function verifySessionStreamSettled(sessionId, eventType) {
      getTerminalReconcileBridge()?.verifySessionStreamSettled?.(sessionId, eventType, terminalReconcileState, getTerminalReconcileDeps());
    }
    window.__PI_ENH_TERMINAL_SYNC_STATUS__ = (sessionId, debug = false) => {
      const status = terminalReconcileState.terminalReconcileStatus.get(sessionId) || null;
      return !debug ? status : { ...status,
        generation: terminalReconcileState.sessionReconcileGenerations.get(sessionId),
        timer: terminalReconcileState.activeTerminalReconcileTimers.has(sessionId),
        request: terminalReconcileState.terminalReconcileControllers.has(sessionId),
        enabled: isSessionReconcileActive(), disposed: isDisposed, activeSession: getActiveSessionId() || getCurrentSessionId() };
    };
    activeCleanups.push(() => {
      clearTerminalReconcileTimers();
      terminalReconcileState.terminalReconcileStatus.clear();
      delete window.__PI_ENH_TERMINAL_SYNC_STATUS__;
      delete window.__PI_ENH_SCHEDULE_TERMINAL_SYNC__;
    });
    window.__PI_ENH_SCHEDULE_TERMINAL_SYNC__ = scheduleTerminalSessionReconcile;
    window.__PI_ENH_CLEAR_TERMINAL_RECONCILE_TIMERS__ = clearTerminalReconcileTimers;
    window.__PI_ENH_RECONCILE_TERMINAL_SESSION__ = scheduleTerminalSessionReconcile;
    window.__PI_ENH_TERMINAL_SYNC_CHECK__ = scheduleTerminalSessionReconcile;
    window.__PI_ENH_EVALUATE_TERMINAL_SESSION_STATUS__ = evaluateTerminalSessionStatus;
    window.__PI_ENH_RECORD_TURN_BASELINE__ = recordSessionTurnBaseline;
    window.__PI_ENH_RECORD_TURN_MESSAGE_END__ = recordSessionTurnMessageEnd;
    window.__PI_ENH_SESSION_TURN_BASELINES__ = sessionTurnBaselines;
    window.__PI_ENH_EXPECTED_TURN_SIGNATURES__ = sessionExpectedTurnSignatures;

    function handleSessionStreamEvent(sId, data) {
      getSessionCacheEngine()?.handleSessionStreamEvent?.(sId, data, getSessionCacheEngineDeps());
    }
    window.__PI_ENH_HANDLE_SESSION_STREAM_EVENT__ = handleSessionStreamEvent;

    // 全局 EventSource 联动，精准捕获会话生命周期（避免任何旧缓存抹除新消息）
    const OriginalEventSource = window.EventSource;
    if (typeof OriginalEventSource === "function" && !window.__PI_ENH_EVENT_SOURCE_WRAPPED__) {
      window.__PI_ENH_EVENT_SOURCE_WRAPPED__ = true;
      const managedEventSources = new Map();
      const EnhancedEventSource = function(url, options) {
        const urlStr = String(url || "");
        const sId = extractSessionIdFromUrl(urlStr);
        if (
          sId &&
          !sId.startsWith("codex:") &&
          urlStr.includes("/events") &&
          urlStr.includes("/api/agent/") &&
          isPluginEnabled("session-memory-cache") &&
          knownSessionsMap.has(sId) &&
          !sessionMemoryCache.get(sId)?.isRunning &&
          !(typeof isChatSessionRunning === "function" && isChatSessionRunning(sId))
        ) {
          // 休眠历史会话惰性 SSE 代理：浏览历史会话时不向服务端发起 /events 触发 startRpcSession 冷启动阻塞；
          // 当用户在该会话发送消息（POST /api/agent/:id）时自动升级连接真实 OriginalEventSource。
          const listeners = new Map();
          let realEs = null;
          let upgradePromise = null;
          const lazyEs = {
            url: urlStr,
            readyState: 1,
            onopen: null,
            onmessage: null,
            onerror: null,
            addEventListener(type, fn) {
              if (typeof fn !== "function") return;
              if (!listeners.has(type)) listeners.set(type, new Set());
              listeners.get(type).add(fn);
              if (realEs) realEs.addEventListener(type, fn);
            },
            removeEventListener(type, fn) {
              listeners.get(type)?.delete(fn);
              if (realEs) realEs.removeEventListener(type, fn);
            },
            close() {
              this.readyState = 2;
              if (dormantSessionEventSources.get(sId) === this) dormantSessionEventSources.delete(sId);
              if (realEs) {
                try { realEs.close(); } catch (_) {}
                realEs = null;
              }
            },
            upgradeToReal() {
              if (this.readyState === 2) return Promise.resolve(null);
              if (upgradePromise) return upgradePromise;
              upgradePromise = new Promise((resolve) => {
                try {
                  if (dormantSessionEventSources.get(sId) === this) dormantSessionEventSources.delete(sId);
                  realEs = new OriginalEventSource(url, options);
                  let settled = false;
                  const finish = () => { if (!settled) { settled = true; clearTimeout(t); resolve(realEs); } };
                  const t = setTimeout(finish, 3000);
                  for (const [type, set] of listeners.entries()) {
                    for (const fn of set) realEs.addEventListener(type, fn);
                  }
                  realEs.onopen = (ev) => { if (typeof this.onopen === "function") this.onopen(ev); };
                  realEs.onerror = (ev) => { finish(); if (typeof this.onerror === "function") this.onerror(ev); };
                  realEs.onmessage = (ev) => {
                    try {
                      const d = JSON.parse(ev.data);
                      handleSessionStreamEvent(sId, d);
                      if (d?.type === "connected") finish();
                    } catch (_) {}
                    if (typeof this.onmessage === "function") this.onmessage(ev);
                  };
                } catch (_) {
                  resolve(null);
                }
              });
              return upgradePromise;
            },
          };
          dormantSessionEventSources.set(sId, lazyEs);
          setTimeout(() => {
            if (lazyEs.readyState === 2 || realEs) return;
            const syntheticEvent = { data: JSON.stringify({ type: "connected", sessionId: sId, isStreaming: false }) };
            if (typeof lazyEs.onmessage === "function") {
              try { lazyEs.onmessage(syntheticEvent); } catch (_) {}
            }
            const msgListeners = listeners.get("message");
            if (msgListeners) {
              for (const fn of msgListeners) {
                try { fn(syntheticEvent); } catch (_) {}
              }
            }
          }, 0);
          return lazyEs;
        }
        const es = new OriginalEventSource(url, options);
        try {
          if (sId && urlStr.includes("/events")) {
            const messageHandler = (event) => {
              try {
                const data = JSON.parse(event.data);
                handleSessionStreamEvent(sId, data);
              } catch (e) {}
            };
            es.addEventListener("message", messageHandler);
            managedEventSources.set(es, messageHandler);
          }
        } catch (e) {}
        return es;
      };
      EnhancedEventSource.prototype = OriginalEventSource.prototype;
      for (const prop of Object.getOwnPropertyNames(OriginalEventSource)) {
        if (!(prop in EnhancedEventSource)) {
          try { EnhancedEventSource[prop] = OriginalEventSource[prop]; } catch (e) {}
        }
      }
      window.EventSource = EnhancedEventSource;
      activeCleanups.push(() => {
        clearTerminalReconcileTimers();
        for (const [eventSource, messageHandler] of managedEventSources) {
          try { eventSource.removeEventListener("message", messageHandler); } catch (e) {}
          // 严禁调用 eventSource.close()！该连接属于原生应用，强行关闭会导致客户端抛出 Connection closed 致命崩溃
        }
        managedEventSources.clear();
        if (typeof window !== "undefined" && window.EventSource === EnhancedEventSource) {
          window.EventSource = OriginalEventSource;
          delete window.__PI_ENH_EVENT_SOURCE_WRAPPED__;
        }
      });
    }

    // 侧边栏会话项悬停智能预热（Hover Preload）：在用户鼠标移入 80ms 后预拉取元数据与首屏上下文，
    // 彻底消除点击切换会话时的读盘等待，实现 0ms 纯瞬开。
    let hoverPreloadTimer = null;
    let lastHoveredPreloadId = null;

    addManagedListener(document, "mouseover", (event) => {
      if (!isPluginEnabled("session-memory-cache")) return;
      const target = event.target;
      const row = target?.closest?.(".pi-enh-session-row-host[data-pi-enh-session-id], [data-session-id]");
      const sessionId = row?.getAttribute?.("data-pi-enh-session-id") || row?.getAttribute?.("data-session-id");
      if (!sessionId || sessionId === getCurrentSessionId() || sessionId === lastHoveredPreloadId) return;

      lastHoveredPreloadId = sessionId;
      if (hoverPreloadTimer) clearTimeout(hoverPreloadTimer);
      hoverPreloadTimer = setTimeout(() => {
        if (
          lastHoveredPreloadId === sessionId &&
          sessionId !== getCurrentSessionId() &&
          sessionId !== getActiveSessionId() &&
          isPluginEnabled("session-memory-cache")
        ) {
          void preloadCompletedSession(sessionId, true);
        }
      }, 80);
    }, { passive: true });

    function isSessionActionControlTarget(target) {
      return Boolean(getSessionCacheEngine()?.isSessionActionControlTarget?.(target));
    }
    window.__PI_ENH_IS_SESSION_ACTION_CONTROL__ = isSessionActionControlTarget;

    addManagedListener(document, "click", (event) => {
      if (!isPluginEnabled("session-memory-cache") || isSessionActionControlTarget(event.target)) return;
      const row = event.target?.closest?.("[data-pi-enh-session-id], [data-session-id]");
      const id = row?.getAttribute("data-pi-enh-session-id") || row?.getAttribute("data-session-id");
      if (!id || id === getCurrentSessionId()) return;
      window.__PI_WEB_SESSION_PRELOAD__?.preload?.(id, {
        priority: "foreground", score: 2000, cachePriority: "active",
      });
    }, { capture: true, passive: true });
  }

  /* @pi-chunk:secondary-ui:start */
  crossDeviceSyncChannel = null;
  const crossDeviceSyncState = { lastAutoReloadTime: 0, lastRemotePinnedCheckTime: 0 };
  function getCrossDeviceSyncDeps() {
    return {
      getChannel: () => crossDeviceSyncChannel,
      setChannel: (ch) => { crossDeviceSyncChannel = ch; },
      isPluginEnabled,
      writeStoredSessionIds,
      pinnedStorageKey: PINNED_SESSION_STORAGE_KEY,
      setLocalPinnedRevision,
      requestSessionListRefresh,
      reconcileUnreadSessions,
      getLocalArchivedRevision,
      setLocalArchivedRevision,
      getRecentlyRestoredArchivedIds: () => typeof recentlyRestoredArchivedSessionIds !== "undefined" ? recentlyRestoredArchivedSessionIds : undefined,
      writeStoredArchivedEntries,
      renderArchivedPanel,
      setStoredQuickShortcuts: typeof setStoredQuickShortcuts === "function" ? setStoredQuickShortcuts : undefined,
      setLocalShortcutsRevision: typeof setLocalShortcutsRevision === "function" ? setLocalShortcutsRevision : undefined,
      syncBottomShortcutsBar: typeof syncBottomShortcutsBar === "function" ? syncBottomShortcutsBar : undefined,
      syncTabShortcutsInSettings: typeof syncTabShortcutsInSettings === "function" ? syncTabShortcutsInSettings : undefined,
      nativeUnreadPolicy: NATIVE_UNREAD_POLICY,
      markSessionNeedsIncrementalSync,
      getActiveSessionId,
      getCurrentSessionId,
      isChatSessionRunning: typeof isChatSessionRunning === "function" ? isChatSessionRunning : undefined,
      scheduleTerminalSyncCheck: typeof scheduleTerminalSyncCheck === "function" ? scheduleTerminalSyncCheck : undefined,
      syncManifestPinnedEntries: typeof syncManifestPinnedEntries === "function" ? syncManifestPinnedEntries : undefined,
      syncManifestQuickShortcuts: typeof syncManifestQuickShortcuts === "function" ? syncManifestQuickShortcuts : undefined,
      syncManifestArchivedEntries: typeof syncManifestArchivedEntries === "function" ? syncManifestArchivedEntries : undefined,
      syncManifestSessionColors: typeof syncManifestSessionColors === "function" ? syncManifestSessionColors : undefined,
      syncManifestSessionTags: typeof syncManifestSessionTags === "function" ? syncManifestSessionTags : undefined,
      syncManifestReadWatermarks: typeof syncManifestReadWatermarks === "function" ? syncManifestReadWatermarks : undefined,
      getKnownSessionsMap: () => knownSessionsMap,
      getKnownSessionTitles: () => knownSessionTitles,
      computeSessionTitle,
    };
  }
  function initCrossDeviceSessionSync() {
    getTerminalReconcileBridge()?.initCrossDeviceSessionSync?.(crossDeviceSyncState, getCrossDeviceSyncDeps());
  }
  function broadcastSessionUpdate(sessionId, modified, source = "local") {
    getTerminalReconcileBridge()?.broadcastSessionUpdate?.(sessionId, modified, source, getCrossDeviceSyncDeps());
  }
  function handleRemoteSessionUpdate(sessionId, modified, source) {
    getTerminalReconcileBridge()?.handleRemoteSessionUpdate?.(sessionId, modified, source, crossDeviceSyncState, getCrossDeviceSyncDeps());
  }
  function notifySessionCatalogFreshness(sessions) {
    const b = getTerminalReconcileBridge();
    if (b?.notifySessionCatalogFreshness) return b.notifySessionCatalogFreshness(sessions, crossDeviceSyncState, getCrossDeviceSyncDeps());
    if (!Array.isArray(sessions)) return;
    for (const s of sessions) {
      if (!s?.id) continue;
      knownSessionsMap.set(s.id, s);
      knownSessionTitles.set(s.id, computeSessionTitle(s));
    }
  }
  function syncCrossDeviceSessionSync(enabled) {
    const b = getTerminalReconcileBridge();
    if (b?.syncCrossDeviceSessionSync) return b.syncCrossDeviceSessionSync(enabled, crossDeviceSyncState, getCrossDeviceSyncDeps());
    if (!enabled) { try { crossDeviceSyncChannel?.close(); } catch (e) {} crossDeviceSyncChannel = null; }
  }
  addManagedListener(window, "pi-enh-terminal-reconcile-ready", () => { initCrossDeviceSessionSync(); });

  initCrossDeviceSessionSync();
  if (typeof syncManifestReadWatermarks === "function") {
    void syncManifestReadWatermarks(false);
  }

  if (typeof window !== "undefined") {
    window.__PI_ENH_NOTIFY_SESSION_CATALOG__ = notifySessionCatalogFreshness;
    window.__PI_ENH_BROADCAST_SESSION_UPDATE__ = broadcastSessionUpdate;
    window.__PI_ENH_SYNC_CROSS_DEVICE_SYNC__ = syncCrossDeviceSessionSync;
    window.__PI_ENH_CLEAR_STOP_FEEDBACK__ = clearStopFeedback;
  }

  // 安全清理历史遗留的多端协同 DOM 节点（若存在）
  try {
    document.querySelector(".pi-enh-presence-badge")?.remove();
    document.querySelector(".pi-enh-presence-popover")?.remove();
  } catch (e) {}

  // 页面首屏就绪后，平滑延迟 800ms 触发一次高优会话（running/completed/ask_user）优先级预加载
  if (typeof window !== "undefined") {
    setTimeout(() => {
      if (typeof schedulePrioritySessionPreloads === "function") {
        schedulePrioritySessionPreloads();
      }
    }, 800);
  }

  activeCleanups.push(() => {
    if (typeof window !== "undefined" && window.fetch === interceptedFetch) {
      window.fetch = originalWindowFetch;
    }
    clearSessionMemoryCache();
    syncCrossDeviceSessionSync(false);
  });




  /* @pi-chunk:secondary-ui:end */
