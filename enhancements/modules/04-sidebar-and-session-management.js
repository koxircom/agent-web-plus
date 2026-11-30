  // ==========================================
  // 1. Session Row Context Menu (右键会话菜单)
  // ==========================================
  activeMenu = null;

  function closeMenu() {
    if (activeSessionTagsPopover) closeSessionTagsPopover(false);
    if (activeMenu) {
      const confirmItem = activeMenu._deleteConfirmItem;
      if (confirmItem?._confirmTimer) { clearTimeout(confirmItem._confirmTimer); confirmItem._confirmTimer = null; }
      activeMenu.remove();
      activeMenu = null;
    }
  }
  window.__PI_ENH_SET_ACTIVE_MENU__ = (m) => { activeMenu = m; };
  window.__PI_ENH_CLOSE_MENU__ = closeMenu;

  const sessionPinIcon = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"></path><path d="M8 3h8"></path><path d="M9 3v5l-3 4v2h12v-2l-3-4V3"></path></svg>`;
  sessionArchiveIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8v13H3V8"></path><path d="M1 3h22v5H1z"></path><path d="M10 12h4"></path></svg>`;
  const sessionDeleteIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path></svg>`;
  const sessionUnreadIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="3.5" fill="currentColor"></circle></svg>`;
  const sessionReadIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="m9 12 2 2 4-4"></path></svg>`;

  var UNREAD_SESSION_STORAGE_KEY = "pi-web:unread-session-ids";
  var SESSION_READ_WATERMARKS_STORAGE_KEY = "pi-enh:session-read-watermarks-v1";
  function getWatermarksBridge() { return typeof window !== "undefined" ? window.__PI_ENH_NATIVE_WATERMARKS__ : null; }
  function isNativeUnreadOwner() { return Boolean((typeof NATIVE_UNREAD_POLICY !== "undefined" && NATIVE_UNREAD_POLICY) || (typeof window !== "undefined" && window.__PI_ENH_NATIVE_UNREAD_OWNER__)); }

  function readSessionReadWatermarks() {
    try {
      const bridge = getWatermarksBridge();
      if (typeof bridge?.readSessionReadWatermarks === "function") return bridge.readSessionReadWatermarks();
      const parsed = JSON.parse(localStorage.getItem(SESSION_READ_WATERMARKS_STORAGE_KEY) || "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  }

  function getSessionMetaForWatermark(sessionId, statusEntry = null) {
    if (!sessionId) return null;
    const cat = typeof projectStatusCatalog !== "undefined" ? projectStatusCatalog?.get(sessionId) : null;
    const known = typeof knownSessionsMap !== "undefined" ? knownSessionsMap?.get(sessionId) : null;
    const s = Number(known?.messageCount) > Number(cat?.messageCount ?? -1) ? known : (cat || known);
    const entry = statusEntry || projectStatusModel?.entry?.(sessionId) || null;
    return {
      id: sessionId, runId: String(entry?.runId || s?.runId || ""), messageCount: Number(s?.messageCount ?? 0),
      isSubagent: s?.relation?.kind === "subagent" || entry?.isSubagent,
      running: entry?.execution === "running" || Boolean(s?.isRunning) || Boolean(typeof projectStatusLastPayload !== "undefined" && projectStatusLastPayload?.runningSessionIds?.includes(sessionId)),
    };
  }

  function buildWatermarksEnvAdapter() {
    return {
      isPluginEnabled: (id) => typeof isPluginEnabled !== "function" || isPluginEnabled(id),
      isDisposed: () => typeof isDisposed !== "undefined" && Boolean(isDisposed),
      runWithLock: typeof runWithModelsConfigLock === "function" ? runWithModelsConfigLock : undefined,
      onCompletedRead: (sId) => markProjectCompletionRead?.(sId),
      onSynced: () => syncProjectStatusIndicators?.(),
      getPinnedPatch: (currentConfig) => {
        if (typeof readStoredSessionIds !== "function" || typeof PINNED_SESSION_STORAGE_KEY === "undefined") return null;
        const localPinnedRev = typeof getLocalPinnedRevision === "function" ? getLocalPinnedRevision() : 0;
        const serverPinnedRev = Number(currentConfig?.pinnedRevision) || 0;
        if (localPinnedRev < serverPinnedRev) return null;
        return {
          pinnedSessions: Array.from(readStoredSessionIds(PINNED_SESSION_STORAGE_KEY)).map((id) => ({
            id, name: (typeof knownSessionTitles !== "undefined" && knownSessionTitles.get(id)) || "", pinnedAt: Date.now(),
          })),
          pinnedRevision: Math.max(localPinnedRev, serverPinnedRev),
        };
      },
    };
  }

  function recordSessionReadWatermark(sessionId, meta = null) {
    if (!sessionId) return false;
    const hasLoaded = (typeof knownSessionsMap !== "undefined" && knownSessionsMap.has(sessionId)) || (typeof projectStatusCatalog !== "undefined" && projectStatusCatalog.has(sessionId));
    const changed = Boolean(getWatermarksBridge()?.recordSessionReadWatermark?.(sessionId, meta || getSessionMetaForWatermark(sessionId), hasLoaded));
    if (changed) void persistReadWatermarksToServer();
    return changed;
  }
  function recordSessionManualUnread(sessionId) { if (sessionId) getWatermarksBridge()?.recordSessionManualUnread?.(sessionId); }

  function readUnreadSessionIds() {
    try {
      const parsed = JSON.parse(localStorage.getItem(UNREAD_SESSION_STORAGE_KEY) || "[]");
      return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []);
    } catch { return new Set(); }
  }
  function writeUnreadSessionIds(ids) {
    try {
      const arr = Array.from(ids);
      if (arr.length === 0) localStorage.removeItem(UNREAD_SESSION_STORAGE_KEY);
      else localStorage.setItem(UNREAD_SESSION_STORAGE_KEY, JSON.stringify(arr));
    } catch {}
    if (typeof schedulePrioritySessionPreloads === "function") schedulePrioritySessionPreloads();
  }
  function isSessionUnread(sessionId) {
    if (!sessionId) return false;
    if (typeof window !== "undefined" && typeof window.__PI_ENH_IS_SESSION_UNREAD__ === "function") {
      try {
        const nativeUnread = Boolean(window.__PI_ENH_IS_SESSION_UNREAD__(sessionId));
        if (isNativeUnreadOwner()) return nativeUnread;
        if (nativeUnread) return true;
      } catch {}
    }
    if (readUnreadSessionIds().has(sessionId)) return true;
    try { if (projectStatusModel?.entry?.(sessionId)?.unread) return true; } catch {}
    return false;
  }
  function markSessionAsRead(sessionId, explicit = false) { if (isNativeUnreadOwner()) return; }
  function toggleSessionUnread(sessionId, forceState) {
    if (!sessionId) return false;
    const currentUnread = isSessionUnread(sessionId);
    if (isNativeUnreadOwner() && window.__PI_ENH_UNREAD_READY__?.() !== true) return currentUnread;
    const targetState = typeof forceState === "boolean" ? forceState : !currentUnread;
    if (isNativeUnreadOwner()) {
      if (targetState) { recordSessionManualUnread(sessionId); markProjectCompletionUnread?.(sessionId); }
      else { recordSessionReadWatermark(sessionId); markProjectCompletionRead?.(sessionId); }
      try { window.__PI_ENH_SET_UNREAD_SESSION__?.(sessionId, targetState, true); } catch {}
      if (!targetState) void persistReadWatermarksToServer();
    }
    return targetState;
  }
  function reconcileUnreadSessions() { if (isNativeUnreadOwner()) return; }
  function installStorageUnreadWatchdog() {}
  installStorageUnreadWatchdog();

  function persistReadWatermarksToServer() {
    const fn = getWatermarksBridge()?.persistReadWatermarksToServer;
    return typeof fn === "function" ? fn(buildWatermarksEnvAdapter()) : Promise.resolve(false);
  }
  function syncManifestReadWatermarks(force = false) {
    const fn = getWatermarksBridge()?.syncManifestReadWatermarks;
    return typeof fn === "function" ? fn(force, buildWatermarksEnvAdapter()) : Promise.resolve();
  }

  window.__PI_ENH_MARK_SESSION_AS_READ__ = markSessionAsRead;
  window.__PI_ENH_TOGGLE_SESSION_UNREAD__ = toggleSessionUnread;
  window.__PI_ENH_RECONCILE_UNREAD_SESSIONS__ = reconcileUnreadSessions;
  window.__PI_ENH_SYNC_MANIFEST_READ_WATERMARKS__ = syncManifestReadWatermarks;
  window.__PI_ENH_PERSIST_READ_WATERMARKS__ = persistReadWatermarksToServer;
  window.__PI_ENH_INSTALL_STORAGE_UNREAD_WATCHDOG__ = installStorageUnreadWatchdog;

  function getSessionRowById(sessionId) {
    for (const row of document.querySelectorAll(".pi-enh-session-row-host[data-pi-enh-session-id]")) {
      if (row.getAttribute("data-pi-enh-session-id") === sessionId) return row;
    }
    return null;
  }
  function requestSessionListRefresh(showLoading = false, force = true) {
    try { if (typeof invalidateSearchCache === "function") invalidateSearchCache(); window.__PI_ENH_REFRESH_SESSIONS__?.(showLoading, force); } catch {}
  }

  async function restoreSearchResult(sessionId) {
    let result;
    try { result = await restoreArchivedSession(sessionId); }
    catch (error) { result = { ok: false, error: error?.message || "还原结果待确认；本地操作意图已保留" }; }
    requestSessionListRefresh();
    if (!result?.ok) showToast(result?.error || "还原未确认；本地操作意图已保留", sessionArchiveIcon, 6500);
    else showToast("已确认还原会话", sessionArchiveIcon);
    return result;
  }
  window.__PI_ENH_RESTORE_SEARCH_RESULT__ = restoreSearchResult;

  function beginFastSessionDelete(sessionId) {
    if (!sessionId) return Promise.resolve(false);
    const inFlightDeletes = (typeof window !== "undefined" && window.__PI_ENH_FAST_SESSION_DELETE_IDS__ instanceof Set)
      ? window.__PI_ENH_FAST_SESSION_DELETE_IDS__ : ((typeof window !== "undefined" && (window.__PI_ENH_FAST_SESSION_DELETE_IDS__ = new Set())) || new Set());
    if (inFlightDeletes.has(sessionId)) return Promise.resolve(false);
    inFlightDeletes.add(sessionId);
    showToast("正在等待删除结果…", sessionDeleteIcon);
    return (async () => {
      try { await deleteArchivedSession(sessionId); showToast("已删除会话", sessionDeleteIcon); return true; }
      catch (err) { showToast(escapeHtml(err?.message || "删除结果未确认，会话已保留。"), sessionDeleteIcon); throw err; }
      finally { inFlightDeletes.delete(sessionId); }
    })();
  }
  window.__PI_ENH_BEGIN_FAST_SESSION_DELETE__ = beginFastSessionDelete;

  function triggerSessionInlineRename(sessionId) {
    const row = getSessionRowById(sessionId);
    return row ? !row.dispatchEvent(new CustomEvent("pi-web:session-row-rename", { cancelable: true })) : false;
  }
  window.__PI_ENH_TRIGGER_SESSION_INLINE_RENAME__ = triggerSessionInlineRename;

  async function handleSessionPinArchiveAction(sessionId, action) {
    if (action === "pin") {
      const pinned = toggleSessionPin(sessionId); reconcileUnreadSessions(); requestSessionListRefresh();
      showToast(pinned ? "已置顶会话" : "已取消置顶会话", sessionPinIcon); return;
    }
    if (action === "toggle-unread" || action === "unread") {
      const unread = toggleSessionUnread(sessionId);
      showToast(unread ? "已标为未读" : "已标为已读", unread ? sessionUnreadIcon : sessionReadIcon); return;
    }
    if (action === "archive") {
      const archiveFn = typeof archiveSession === "function" ? archiveSession : window.__PI_ENH_ARCHIVE_SESSION__;
      let result = null;
      try { result = archiveFn ? await archiveFn(sessionId, { name: extractSessionTitleFromRow(getSessionRowById(sessionId), sessionId) }) : null; }
      catch (error) { result = { ok: false, error: error?.message || "归档结果待确认；本地操作意图已保留" }; }
      reconcileUnreadSessions(); requestSessionListRefresh(false, true);
      if (!result?.ok) { showToast(result?.error || "归档未确认；本地操作意图已保留", sessionArchiveIcon, 6500); return; }
      try { window.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
      showToast("已确认归档会话，可在“设置 → 已归档”中还原", sessionArchiveIcon, 4200);
      try {
        const currentSid = (typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null)
          || (typeof getActiveSessionId === "function" ? getActiveSessionId() : null) || getSessionIdFromCurrentUrl();
        if (currentSid === sessionId) setTimeout(() => {
          try {
            const remaining = Array.from(document.querySelectorAll(".pi-enh-session-row-host[data-pi-enh-session-id]")).filter((r) => r.getAttribute("data-pi-enh-session-id") !== sessionId);
            if (remaining.length > 0) remaining[0].click();
            else { const nb = document.querySelector('button[aria-label="新建会话"], button[aria-label="New Session"], .pi-native-sidebar-header-actions button'); if (nb && !nb.disabled) nb.click(); }
          } catch {}
        }, 50);
      } catch {}
      return;
    }
    if (action === "rename") { closeMenu(); triggerSessionInlineRename(sessionId); return; }
    if (action === "reload") { closeMenu(); window.__PI_ENH_RELOAD_SPECIFIC_SESSION__?.(sessionId, true); return; }
    if (action === "delete") return beginFastSessionDelete(sessionId);
  }

  window.__PI_ENH_GET_SESSION_ROW_STATE__ = (sessionId) => ({
    pinned: readStoredSessionIds(PINNED_SESSION_STORAGE_KEY).has(sessionId), unread: isSessionUnread(sessionId), color: readSessionColors()[sessionId] || "",
  });
  window.__PI_ENH_SESSION_ROW_COMMAND__ = (sessionId, action) => {
    if (typeof sessionId !== "string" || !sessionId) throw new Error("无效的会话");
    if (!["pin", "toggle-unread", "rename", "reload", "archive", "delete"].includes(action)) throw new Error("不支持的会话操作");
    if (action === "pin" && sessionId.startsWith("codex:")) {
      if (typeof window.__PI_ENH_TOGGLE_NATIVE_SESSION_PIN__ !== "function") throw new Error("原生置顶操作暂不可用");
      return window.__PI_ENH_TOGGLE_NATIVE_SESSION_PIN__(sessionId);
    }
    return handleSessionPinArchiveAction(sessionId, action);
  };
  activeCleanups.push(() => {
    for (const k of [
      "__PI_ENH_MARK_SESSION_AS_READ__", "__PI_ENH_TOGGLE_SESSION_UNREAD__", "__PI_ENH_RECONCILE_UNREAD_SESSIONS__",
      "__PI_ENH_SYNC_MANIFEST_READ_WATERMARKS__", "__PI_ENH_PERSIST_READ_WATERMARKS__", "__PI_ENH_INSTALL_STORAGE_UNREAD_WATCHDOG__",
      "__PI_ENH_RESTORE_SEARCH_RESULT__", "__PI_ENH_GET_SESSION_ROW_STATE__", "__PI_ENH_SESSION_ROW_COMMAND__",
    ]) delete window[k];
  });

  function syncSearchResultsArchivedDecoration() {}

  const closeMenuIfOutside = (e) => {
    if (activeMenu && !activeMenu.contains(e.target) && !(activeSessionTagsPopover && activeSessionTagsPopover.contains(e.target))) closeMenu();
  };
  addManagedListener(document, "click", closeMenuIfOutside);
  addManagedListener(document, "pointerdown", closeMenuIfOutside, { capture: true, passive: true });
  addManagedListener(window, "scroll", () => { if (activeMenu) closeMenu(); }, { capture: true, passive: true });
  addManagedListener(window, "blur", closeMenu);

  function handleGlobalEscapeKey(e) {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (e.key !== "Escape" && e.keyCode !== 27) return;
    if (document.querySelector(".settings-dialog-backdrop") || document.querySelector('[data-pi-native-session-menu="true"]')) return;
    const stopEsc = (ev, immediate = true) => { ev.preventDefault?.(); ev.stopPropagation?.(); if (immediate) ev.stopImmediatePropagation?.(); };

    const zoomDialog = (typeof activeZoomDialog !== "undefined" && activeZoomDialog?.open)
      ? activeZoomDialog : document.querySelector("dialog.image-preview-dialog[open], dialog.pi-enh-image-zoom-dialog[open]");
    if (zoomDialog) {
      stopEsc(e);
      if (typeof zoomDialog.__piEnhHandleEscape === "function") { zoomDialog.__piEnhHandleEscape(); return; }
      const closeBtn = zoomDialog.querySelector(".image-preview-close, button[aria-label*='关闭'], button[title*='关闭']");
      if (typeof closeBtn?.click === "function") { closeBtn.click(); return; }
      if (typeof zoomDialog.__piEnhCleanup === "function") { zoomDialog.__piEnhCleanup(); return; }
      if (typeof closeComposerImageZoomModal === "function") { closeComposerImageZoomModal(); return; }
      try { zoomDialog.close?.(); } catch {}
      try { zoomDialog.remove?.(); } catch {}
      return;
    }
    if (usageDashboardModal) { stopEsc(e, false); closeUsageDashboard(); return; }
    if (isSessionBatchMode && isPluginEnabled("session-batch-actions")) { stopEsc(e); setSessionBatchMode(false); return; }
    if (annotationEditor || (typeof window !== "undefined" && window.__PI_ENH_ANNOTATIONS__?.hasOpenEditor?.())) { stopEsc(e); closeAnnotationEditor(); return; }

    let overlayClosed = false;
    if (activeSessionTagsPopover) { closeSessionTagsPopover(false); overlayClosed = true; }
    else if (activeMenu) { closeMenu(); overlayClosed = true; }
    if (closeNativeQuoteSelectionToolbar()) overlayClosed = true;
    const hadTooltips = Boolean(durationTooltip?.parentNode || usageTooltip?.parentNode || document.querySelector(".pi-enh-tooltip, .pi-enh-duration-tooltip, .pi-enh-usage-tooltip"));
    hideAllTooltips();
    if (hadTooltips) overlayClosed = true;
    if (overlayClosed) { stopEsc(e); return; }

    if (isPluginEnabled("session-search-shortcut")) {
      const inSearch = (el) => Boolean(el && (el.id === "session-search-input" || el.closest?.("#session-search-input")));
      if ((typeof isSessionSearchOpen === "function" && isSessionSearchOpen()) || inSearch(document.activeElement) || inSearch(e.target)) {
        const btn = typeof getSessionSearchButton === "function" ? getSessionSearchButton() : null;
        if (btn) {
          stopEsc(e); btn.click();
          try { (typeof getSessionSearchInput === "function" ? getSessionSearchInput() : null)?.blur(); } catch {}
          const composer = Array.from(document.querySelectorAll(".pi-enh-formatted-composer, .chat-input-textarea, textarea.chat-input, textarea"))
            .find((el) => el.offsetWidth > 0 && el.offsetHeight > 0 && getComputedStyle(el).visibility !== "hidden");
          if (composer) { try { composer.focus(); } catch {} }
          return;
        }
      }
    }

    if (isPluginEnabled("esc-guard")) {
      const target = e.target;
      const isInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      const nativeTextarea = document.querySelector?.("textarea.chat-input-textarea");
      const formattedComposer = target?.closest?.(".pi-enh-formatted-composer");
      const hostOf = (el) => el?.closest?.("[data-pi-native-composer-host]") || el?.closest?.(".pi-enh-cursor-composer, fieldset");
      const isMainComposer = target === nativeTextarea || Boolean(formattedComposer && hostOf(nativeTextarea) && hostOf(formattedComposer) === hostOf(nativeTextarea));
      const isImeEscape = Boolean(e.isComposing || e.keyCode === 229 || (typeof isComposingInput !== "undefined" && isComposingInput));
      const completionOwnsEscape = isMainComposer && !isImeEscape && typeof isComposerCompletionKey === "function" && isComposerCompletionKey(e, nativeTextarea);
      const hasRunningTask = Boolean(typeof isLiveRunning === "function" ? isLiveRunning() : findActiveStopButton());
      if (hasRunningTask && !isImeEscape && !completionOwnsEscape && (isMainComposer || !isInput)) { e.preventDefault(); e.stopPropagation(); }
    }
  }
  addManagedListener(document, "keydown", handleGlobalEscapeKey, true);
  window.__PI_ENH_HANDLE_GLOBAL_ESCAPE_KEY__ = handleGlobalEscapeKey;

  function handleGlobalShortcuts(e) {
    if (document.querySelector('[data-pi-native-session-menu="true"]') || !e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "r" || e.key === "R" || e.code === "KeyR") {
      if (getCurrentSessionId() && typeof window.__PI_ENH_RELOAD_CURRENT_SESSION__ === "function") { e.preventDefault(); e.stopPropagation(); window.__PI_ENH_RELOAD_CURRENT_SESSION__(true); }
    } else if (e.key === "u" || e.key === "U" || e.code === "KeyU") {
      if (typeof window.__PI_ENH_TOGGLE_USAGE_DASHBOARD__ === "function") { e.preventDefault(); e.stopPropagation(); window.__PI_ENH_TOGGLE_USAGE_DASHBOARD__(); }
    }
  }
  addManagedListener(document, "keydown", handleGlobalShortcuts, true);

  function closeNativeQuoteSelectionToolbar() {
    return typeof window !== "undefined" && typeof window.__PI_WEB_CLOSE_NATIVE_QUOTE_SELECTION__ === "function" ? Boolean(window.__PI_WEB_CLOSE_NATIVE_QUOTE_SELECTION__()) : false;
  }
  function listAnnotations() {
    try { return typeof window !== "undefined" && typeof window.__PI_ENH_ANNOTATIONS__?.list === "function" ? window.__PI_ENH_ANNOTATIONS__.list() : []; } catch { return []; }
  }
  function removeAnnotationUi() { try { window.__PI_ENH_ANNOTATIONS__?.removeUi?.(); } catch {} }
  function syncAnnotationComposer() { try { window.__PI_ENH_ANNOTATIONS__?.sync?.(); } catch {} }
  function syncAnnotationMarkers() {}
  function removeAnnotationMarkers() {}
  function closeAnnotationEditor() { try { window.__PI_ENH_ANNOTATIONS__?.closeEditor?.(); } catch {} }
  function closeAnnotationList() { try { window.__PI_ENH_ANNOTATIONS__?.closeList?.(); } catch {} }
  function scheduleAnnotationReposition() {}
  function openAnnotationEditor(...args) { return window.__PI_ENH_ANNOTATIONS__?.openEditor?.(...args); }
  function consumeAnnotationSnapshot() {}

  // ==========================================
  // 3. Cross-Project Session Status & Notifications
  // ==========================================
  function createProjectStatusModel() {
    let catalog = new Map(), entries = new Map(), epoch = null, revision = -1;
    let sync = { state: "connecting", at: 0 }, unread = new Set(), activeEngine = "pi";
    let acknowledged = new Set();
    const streams = new Map();
    const failureKey = (id, item) => item?.runId ? JSON.stringify([id, item.runId]) : null;
    let completedRead = new Set();
    const completionKey = (id, item) => JSON.stringify([id, item.runId]);
    const isCompletedRead = (id, item) => {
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
        } catch (e) {}
      }
      return false;
    };
    const titleOf = session => String(session?.name || "").trim()
      || String(session?.firstMessage || "").trim().split(/\r?\n/, 1)[0].slice(0, 50)
      || String(session?.id || "").slice(0, 12) || "未命名会话";
    const key = value => {
      const raw = String(value || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
      const prefix = raw.startsWith("codex:") ? "codex:" : "", body = prefix ? raw.slice(prefix.length) : raw;
      return prefix + (/^[a-z]:\//i.test(body) || body.startsWith("//") ? body.toLowerCase() : body);
    };
    const empty = id => ({ id, status: sync.state === "live" ? "idle" : "unknown", execution: sync.state === "live" ? "idle" : "unknown", pendingRequests: [], runId: "", toolNames: [], observedAt: 0 });
    const buildEntry = id => {
      // Persisted or last-known states are never evidence of a current run.
      const sameEngine = (id.startsWith("codex:") ? "codex" : "pi") === activeEngine;
      const item = !sameEngine ? { ...empty(id), status: "unknown", execution: "unknown" } : sync.state === "live" ? (entries.get(id) || empty(id)) : empty(id);
      const session = catalog.get(id) || {};
      return { ...item, syncState: sameEngine ? sync.state : "unavailable", projectKey: key(session.projectKey || session.projectRoot || session.cwd || item.projectKey),
        title: titleOf({ ...session, id, title: item.title }), cwd: session.cwd || item.cwd || "",
        unread: item.status === "completed" && !!item.runId && !isCompletedRead(id, item),
        unseenError: item.status === "interrupted" && !acknowledged.has(failureKey(id, item)) };
    };
    const list = () => [...catalog.keys()].map(buildEntry);
    const entry = id => (entries.has(id) || catalog.has(id)) ? buildEntry(id) : empty(id);
    // Native unread flags are session-level activity hints, not evidence of a
    // new assistant answer. Ended rounds remain factual row labels only.
    const items = (projectKey, status = null, others = false) => list().filter(entry =>
      (projectKey === null || (others ? entry.projectKey !== key(projectKey) : entry.projectKey === key(projectKey)))
      && (!status || entry.status === status) && entry.status !== "completed"
      && !(entry.status === "interrupted" && !entry.unseenError));
    const apply = (payload, now, engine = "pi") => {
      if (engine !== "pi" && engine !== "codex") return { accepted: false, newRequests: [] };
      const old = streams.get(engine) || { entries: new Map(), epoch: null, revision: -1, retiredEpochs: new Set(), sync: { state: "connecting", at: 0 } };
      const interactions = payload?.interactionState, stamp = payload?.statusSnapshot;
      const reject = state => {
        old.sync = { ...old.sync, state }; streams.set(engine, old);
        if (engine === activeEngine) sync = old.sync;
        return { accepted: false, newRequests: [] };
      };
      if (interactions?.version !== 1 || stamp?.version !== 1) return reject("unsupported");
      if (!Array.isArray(interactions.sessions) || !Array.isArray(stamp.executions) || !Array.isArray(payload.runningSessionIds)
        || payload.runningSessionIds.some(id => typeof id !== "string") || !stamp.epoch || typeof stamp.epoch !== "string"
        || !Number.isSafeInteger(stamp.revision) || stamp.revision < 0) return reject("unavailable");
      if (old.retiredEpochs.has(stamp.epoch) || old.epoch === stamp.epoch && stamp.revision < old.revision) return { accepted: false, newRequests: [] };
      const sameEngine = id => (id.startsWith("codex:") ? "codex" : "pi") === engine;
      const running = new Set(payload.runningSessionIds);
      if (running.size !== payload.runningSessionIds.length || [...running].some(id => !sameEngine(id))) return reject("unavailable");
      const next = new Map(), seen = new Set(), newRequests = [];
      for (const item of stamp.executions) {
        if (!item || typeof item.sessionId !== "string" || !item.sessionId || !sameEngine(item.sessionId) || next.has(item.sessionId)
          || !["running", "idle", "ended", "failed", "stopped", "unknown"].includes(item.state)
          || (item.toolNames !== undefined && (!Array.isArray(item.toolNames) || item.toolNames.some(name => typeof name !== "string")))) return reject("unavailable");
        if ((item.state === "running") !== running.has(item.sessionId)) return reject("unavailable");
        const status = { ended: "completed", failed: "interrupted" }[item.state] || item.state;
        // A malformed failure ID cannot authorize a click even if it stringifies to a real run ID.
        const runId = item.state === "failed" && typeof item.runId !== "string" ? "" : String(item.runId || "");
        next.set(item.sessionId, { ...empty(item.sessionId), status, execution: item.state, runId, toolNames: item.toolNames || [] });
      }
      if ([...running].some(id => !next.has(id))) return reject("unavailable");
      for (const item of interactions.sessions) {
        if (!item || typeof item.sessionId !== "string" || !item.sessionId || !sameEngine(item.sessionId) || seen.has(item.sessionId) || !Array.isArray(item.pendingRequests)) return reject("unavailable");
        seen.add(item.sessionId);
        const ids = new Set(), previous = old.epoch === stamp.epoch ? old.entries.get(item.sessionId) : null;
        for (const request of item.pendingRequests) {
          if (!request || typeof request.id !== "string" || !request.id || ids.has(request.id)
            || !["select", "confirm", "input", "editor", "custom"].includes(request.method)) return reject("unavailable");
          ids.add(request.id);
          if (!previous?.pendingRequests.some(old => old.id === request.id)) newRequests.push({ sessionId: item.sessionId, id: request.id, epoch: stamp.epoch });
        }
        const entry = next.get(item.sessionId) || { ...empty(item.sessionId), status: "idle", execution: "idle" };
        entry.pendingRequests = item.pendingRequests.map(request => ({ id: request.id, method: request.method }));
        if (ids.size) { entry.status = "attention"; entry.observedAt = previous?.observedAt || now; }
        next.set(item.sessionId, entry);
      }
      // Commit only after the entire snapshot validates; no partial DOM transitions.
      if (old.epoch && old.epoch !== stamp.epoch) old.retiredEpochs.add(old.epoch);
      old.entries = next; old.epoch = stamp.epoch; old.revision = stamp.revision; old.sync = { state: "live", at: now };
      streams.set(engine, old); activeEngine = engine;
      entries = old.entries; epoch = old.epoch; revision = old.revision; sync = old.sync;
      return { accepted: true, newRequests };
    };
    const markAttention = (id, pendingRequests = []) => {
      if (!id) return;
      const current = entries.get(id) || empty(id);
      entries.set(id, {
        ...current,
        status: "attention",
        pendingRequests: pendingRequests.length ? pendingRequests.map(request => ({ ...request })) : current.pendingRequests,
        observedAt: current.observedAt || Date.now(),
      });
    };
    const clearAttention = (id, nextStatus = null) => {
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
      apply, list, items, titleOf, markAttention, clearAttention, setCatalog: sessions => { catalog = new Map(sessions.filter(s => s?.id).map(s => [s.id, s])); },
      entry,
      setUnread: ids => { unread = new Set(ids); }, // Native activity is not completion-read evidence.
      setCompletedRead: keys => {
        const next = new Set();
        for (const key of keys || []) {
          if (typeof key === "string") {
            next.add(key);
            try {
              const parsed = JSON.parse(key);
              if (Array.isArray(parsed)) {
                if (parsed.length === 3 && typeof parsed[1] === "string" && typeof parsed[2] === "string") {
                  next.add(JSON.stringify([parsed[1], parsed[2]]));
                }
              }
            } catch (e) {}
          }
        }
        completedRead = next;
      },
      readCompleted: id => {
        const item = entries.get(id);
        if (!item || item.status !== "completed" || !item.runId) return null;
        const simpleToken = JSON.stringify([id, item.runId]);
        const epochToken = epoch ? JSON.stringify([epoch, id, item.runId]) : simpleToken;
        if (completedRead.has(simpleToken) && completedRead.has(epochToken)) return null;
        completedRead.add(simpleToken);
        completedRead.add(epochToken);
        return simpleToken;
      },
      unreadCompleted: id => {
        if (!id) return;
        for (const token of Array.from(completedRead)) {
          try {
            const parsed = JSON.parse(token);
            if (Array.isArray(parsed)) {
              if ((parsed.length === 2 && parsed[0] === id) || (parsed.length === 3 && parsed[1] === id)) {
                completedRead.delete(token);
              }
            }
          } catch (e) {}
        }
      },
      setAcknowledged: tokens => { acknowledged = new Set((tokens || []).filter(token => typeof token === "string")); },
      acknowledge: id => {
        const item = entry(id);
        if (sync.state !== "live" || item.status !== "interrupted") return null;
        const token = failureKey(id, item);
        if (!token || acknowledged.has(token)) return null;
        acknowledged.add(token);
        return token;
      },
      unavailable: state => {
        sync = { ...sync, state };
        const current = streams.get(activeEngine); if (current) current.sync = sync;
      }, health: () => ({ ...sync }),
      summary(projectKey) {
        const counts = { attention: 0, interrupted: 0, running: 0, completed: 0, status: null };
        for (const entry of items(projectKey)) {
          if (Object.hasOwn(counts, entry.status)) counts[entry.status]++;
        }
        counts.status = ["attention", "interrupted", "running"].find(status => counts[status]) || null;
        return counts;
      },
    };
  }
  // END STATUS MODEL

  function createDesktopAttentionNotifier(env) {
    const opened = new Map(), delivering = new Set(); let disposed = false;
    const keyOf = r => `${r.epoch}:${r.sessionId}:${r.id}`, close = k => { try { opened.get(k)?.(); } catch {} opened.delete(k); };
    return {
      async notify(requests) {
        if (disposed || !env.canNotify()) return;
        await env.withLock(async () => {
          for (const request of requests) {
            if (disposed || !env.canNotify() || !env.isPending(request)) continue;
            const key = keyOf(request);
            if (env.readSeen().includes(key) || delivering.has(key)) continue;
            delivering.add(key);
            try {
              const retract = await env.deliver({ sessionId: request.sessionId, tag: `pi-attention-v2:${key}`, url: `/?session=${encodeURIComponent(request.sessionId)}` });
              if (typeof retract !== "function") continue;
              if (disposed || !env.canNotify() || !env.isPending(request)) { retract(); continue; }
              opened.set(key, retract); env.writeSeen([...new Set([...env.readSeen(), key])].slice(-500));
            } catch {} finally { delivering.delete(key); }
          }
        });
      },
      reconcile(requests) { const pending = new Set(requests.map(keyOf)); for (const key of opened.keys()) if (!pending.has(key)) close(key); },
      dispose() { disposed = true; for (const key of opened.keys()) close(key); },
    };
  }

  async function withAttentionDeliveryLock(name, work) {
    if (navigator.locks) return navigator.locks.request(name, work);
    const key = `pi-enh-delivery-lease:${name}`, owner = `${Date.now()}:${Math.random()}`;
    try {
      const current = JSON.parse(localStorage.getItem(key) || "null");
      if (current?.until > Date.now()) return;
      localStorage.setItem(key, JSON.stringify({ owner, until: Date.now() + 30000 }));
      await new Promise(resolve => setTimeout(resolve, 30));
      if (JSON.parse(localStorage.getItem(key) || "null")?.owner !== owner) return;
      return await work();
    } catch {} finally {
      try { if (JSON.parse(localStorage.getItem(key) || "null")?.owner === owner) localStorage.removeItem(key); } catch {}
    }
  }

  function createApprovalSound(env) {
    let context = null, disposed = false, pendingResume = null;
    const ready = () => !disposed && env.enabled() && context?.state === "running";
    const prepare = async (gesture = false) => {
      if (disposed || !env.enabled() || !env.AudioContext) return false;
      try {
        if (!context || context.state === "closed") { context = new env.AudioContext(); pendingResume = null; }
        if (context.state !== "running") {
          if (!pendingResume || gesture) {
            const attempt = Promise.resolve(context.resume()).catch(() => {});
            pendingResume = attempt;
            void attempt.then(() => { if (pendingResume === attempt) pendingResume = null; });
          }
          await new Promise(resolve => { const t = setTimeout(resolve, env.resumeTimeoutMs ?? 400); void pendingResume.then(() => { clearTimeout(t); resolve(); }); });
        }
        return ready();
      } catch { return false; }
    };
    return {
      ready, ensureReady: () => prepare(), unlock: () => prepare(true),
      play() {
        if (!ready()) return false;
        try {
          [880, 660, 880].forEach((freq, i) => {
            const osc = context.createOscillator(), gain = context.createGain(), time = context.currentTime + i * 0.19;
            osc.type = "triangle"; osc.frequency.value = freq; osc.connect(gain); gain.connect(context.destination);
            gain.gain.setValueAtTime(0, time); gain.gain.linearRampToValueAtTime(0.12, time + 0.015); gain.gain.exponentialRampToValueAtTime(0.001, time + 0.13);
            osc.start(time); osc.stop(time + 0.14);
          });
          return true;
        } catch { return false; }
      },
      dispose() { disposed = true; try { context?.close()?.catch(() => {}); } catch {} context = null; },
    };
  }

  let approvalSound = null, approvalSoundNotifier = null, desktopAttentionNotifier = null, isApprovalSoundUnlocked = false;
  const isProjectStatusHealthy = () => !projectStatusDisposed && projectStatusModel?.health?.().state === "live";
  const readNoticeSeen = key => { try { const v = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
  const writeNoticeSeen = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
  const approvalSoundEnabled = () => !projectStatusDisposed && isPluginEnabled("project-status-indicator") && isPluginEnabled("session-attention-sound") && isNotificationEnabled("attention-sound") && localStorage.getItem("pi-sound-enabled") !== "false";
  const getApprovalSound = () => (approvalSound ||= createApprovalSound({ AudioContext: window.AudioContext || window.webkitAudioContext, enabled: approvalSoundEnabled }));
  const disposeApprovalSound = () => { approvalSoundNotifier?.dispose(); approvalSoundNotifier = null; approvalSound?.dispose(); approvalSound = null; };
  const disposeDesktopAttention = () => { desktopAttentionNotifier?.dispose(); desktopAttentionNotifier = null; };
  const isAttentionRequestPending = req => getDesktopPendingRequests().some(i => i.sessionId === req.sessionId && i.id === req.id && (!req.epoch || !i.epoch || i.epoch === req.epoch));

  function syncApprovalSound() {
    if (!approvalSoundNotifier) approvalSoundNotifier = createDesktopAttentionNotifier({
      canNotify: () => isProjectStatusHealthy() && approvalSoundEnabled(), isPending: isAttentionRequestPending,
      readSeen: () => readNoticeSeen("pi-enh-approval-sounded-v1"), writeSeen: v => writeNoticeSeen("pi-enh-approval-sounded-v1", v),
      withLock: work => withAttentionDeliveryLock("pi-web-approval-sound-v1", work),
      deliver: async payload => {
        const sound = getApprovalSound();
        if (!await sound.ensureReady() || !isProjectStatusHealthy()) return;
        if (getDesktopPendingRequests().some(item => `pi-attention-v2:${item.epoch}:${item.sessionId}:${item.id}` === payload.tag) && sound.play()) return () => {};
      },
    });
    const requests = getDesktopPendingRequests();
    approvalSoundNotifier.reconcile(requests); void approvalSoundNotifier.notify(requests);
  }
  async function unlockApprovalSound(preview = false) {
    if (isApprovalSoundUnlocked && !preview) return;
    if (!approvalSoundEnabled()) { if (preview) showToast("请开启审批提示音，并检查 Pi Web 声音总开关"); return; }
    const sound = getApprovalSound();
    if (sound.ready() && !preview) { isApprovalSoundUnlocked = true; return; }
    const unlocked = await sound.unlock();
    if (unlocked) isApprovalSoundUnlocked = true;
    if (preview) { if (unlocked) sound.play(); else showToast("浏览器尚未允许播放声音，请点击页面后重试"); }
    syncApprovalSound();
  }
  addManagedListener(document, "pointerdown", event => { if (event.isTrusted) void unlockApprovalSound(); }, { passive: true });
  addManagedListener(document, "keydown", event => {
    if (!event.isTrusted || isApprovalSoundUnlocked) return;
    const tag = event.target?.tagName;
    if (tag !== "TEXTAREA" && tag !== "INPUT" && !event.target?.isContentEditable) void unlockApprovalSound();
  }, { passive: true });
  addManagedListener(document, "click", event => { if (event.target?.closest?.("[data-attention-sound-preview]")) void unlockApprovalSound(true); });
  activeCleanups.push(disposeApprovalSound);

  const canSendDesktopAttention = () => isProjectStatusHealthy() && isPluginEnabled("project-status-indicator") && isPluginEnabled("session-attention-desktop") && isNotificationEnabled("attention-desktop") && window.isSecureContext && typeof Notification !== "undefined" && Notification.permission === "granted";
  function getDesktopPendingRequests() {
    const list = [], seen = new Set(), epoch = projectStatusLastPayload?.statusSnapshot?.epoch || "local";
    const pushReq = (sessionId, req) => {
      if (!sessionId || !req?.id) return;
      const k = `${sessionId}:${req.id}`;
      if (!seen.has(k)) { seen.add(k); list.push({ id: req.id, method: req.method || "select", sessionId, epoch }); }
    };
    for (const s of projectStatusLastPayload?.interactionState?.sessions || []) {
      if (s?.sessionId && Array.isArray(s.pendingRequests) && projectStatusModel.entry(s.sessionId)?.status === "attention") {
        for (const req of s.pendingRequests) pushReq(s.sessionId, req);
      }
    }
    for (const entry of typeof projectStatusModel !== "undefined" ? projectStatusModel.list() : []) {
      const eff = entry?.id ? getEffectiveProjectStatusEntry(entry.id) : null;
      if (eff?.status === "attention") for (const req of (eff.pendingRequests?.length ? eff.pendingRequests : [{ id: "local-ask", method: "select" }])) pushReq(entry.id, req);
    }
    return list;
  }
  function syncDesktopAttention() {
    const requests = getDesktopPendingRequests();
    if (!desktopAttentionNotifier) desktopAttentionNotifier = createDesktopAttentionNotifier({
      canNotify: canSendDesktopAttention,
      isPending: r => getDesktopPendingRequests().some(i => i.epoch === r.epoch && i.sessionId === r.sessionId && i.id === r.id),
      readSeen: () => readNoticeSeen("pi-enh-desktop-notified-v2"), writeSeen: v => writeNoticeSeen("pi-enh-desktop-notified-v2", v),
      withLock: work => withAttentionDeliveryLock("pi-web-desktop-notice-v2", work),
      deliver: async payload => {
        const entry = projectStatusModel.entry(payload.sessionId);
        recordNotificationEvent(`${entry.title || "后台任务"} 需要确认或输入`, "warning", "attention-desktop", "attention-desktop");
        const options = { body: `${entry.title || "后台任务"} 需要确认或输入，点击前往处理`, tag: payload.tag, icon: "/icons/icon-192.png", requireInteraction: true, renotify: false, data: { url: payload.url } };
        if (navigator.serviceWorker) {
          try {
            const reg = await navigator.serviceWorker.getRegistration();
            if (reg) {
              await reg.showNotification("Pi Web · 待你处理", options);
              return () => { void reg.getNotifications({ tag: payload.tag }).then(items => items.forEach(item => item.close())).catch(() => {}); };
            }
          } catch {}
        }
        const n = new Notification("Pi Web · 待你处理", options);
        n.onclick = () => { n.close(); window.focus(); openProjectStatusSession(payload.sessionId); };
        return () => { n.onclick = null; n.close(); };
      },
    });
    desktopAttentionNotifier.reconcile(requests);
    if (projectStatusLeader) void desktopAttentionNotifier.notify(requests).catch(() => {});
  }
  async function requestDesktopAttentionPermission() {
    if (!window.isSecureContext || typeof Notification === "undefined") { showToast("浏览器通知需要 HTTPS 或 localhost/127.0.0.1"); return; }
    const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    showToast(permission === "granted" ? "通知权限已允许；请开启桌面待处理提醒" : "通知未获允许；可在浏览器站点设置中修改，站内提醒不受影响");
    setProjectStatusMonitoring(isPluginEnabled("project-status-indicator"));
  }

  projectStatusModel = createProjectStatusModel();
  const localSessionLoadErrors = new Map(), PROJECT_STATUS_STORAGE_KEY_V1 = "pi-enh-project-status-v1";
  projectStatusState = (() => {
    try { const p = JSON.parse(localStorage.getItem(PROJECT_STATUS_STORAGE_KEY_V1) || "null"); if (p?.sessions && typeof p.sessions === "object") return p; } catch {}
    return { sessions: {} };
  })();
  projectStatusCatalog = new Map();
  let projectInteractionGeneration = 0;
  projectStatusDisposed = false;

  function persistProjectStatusState() {
    const prev = projectStatusState.sessions || {};
    const next = Object.fromEntries(projectStatusModel.list().map(e => (e.status === "unknown" && prev[e.id]) ? [e.id, prev[e.id]] : [e.id, { ...e, status: (e.status === "completed" && !e.unread) ? "idle" : e.status }]));
    for (const [id, p] of Object.entries(prev)) {
      if (!next[id]) next[id] = p;
      else { next[id].title ||= p.title; next[id].cwd ||= p.cwd; next[id].projectKey ||= p.projectKey; }
    }
    projectStatusState.sessions = next;
    try { localStorage.setItem(PROJECT_STATUS_STORAGE_KEY_V1, JSON.stringify(projectStatusState)); } catch {}
  }

  function normalizeProjectStatusKey(value) {
    const raw = String(value || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
    const prefix = raw.startsWith("codex:") ? "codex:" : "", body = prefix ? raw.slice(prefix.length) : raw;
    return prefix + (/^[a-z]:\//i.test(body) || body.startsWith("//") ? body.toLowerCase() : body);
  }
  const getSessionProjectStatusKey = s => normalizeProjectStatusKey(s?.projectKey || s?.projectRoot || s?.cwd);
  const getSessionStatusTitle = s => projectStatusModel.titleOf(s);

  function markLocalActiveSessionAttention(sessionId, options = {}) {
    if (!sessionId) return;
    const session = projectStatusCatalog.get(sessionId) || {}, existing = projectStatusState.sessions[sessionId] || { id: sessionId };
    const pendingRequests = options.pendingRequests?.length ? options.pendingRequests : (existing.pendingRequests?.length ? existing.pendingRequests : [{ id: "local-ask", method: "select" }]);
    projectStatusState.sessions[sessionId] = {
      ...existing, id: sessionId, status: "attention", pendingRequests,
      projectKey: existing.projectKey || getSessionProjectStatusKey(session) || "",
      title: existing.title || getSessionStatusTitle(session) || "", cwd: existing.cwd || session.cwd || "",
    };
    projectStatusModel.markAttention(sessionId, pendingRequests);
    persistProjectStatusState(); syncProjectStatusIndicators();
    try { window.__PI_WEB_SESSION_PRELOAD__?.setSessionPriority?.(sessionId, "attention"); schedulePrioritySessionPreloads?.(); } catch {}
    if (options.notify !== false) { syncApprovalSound(); syncDesktopAttention(); }
  }

  function refreshProjectStatusCatalog(sessions) {
    projectStatusModel.setCatalog(sessions); persistProjectStatusState(); notifySessionCatalogFreshness(sessions);
    projectStatusCatalog = new Map();
    for (const s of sessions) {
      if (!s?.id) continue;
      projectStatusCatalog.set(s.id, s);
      const ex = projectStatusState.sessions[s.id];
      if (ex) { ex.projectKey = getSessionProjectStatusKey(s) || ex.projectKey || ""; ex.cwd = s.cwd || ex.cwd || ""; ex.title = getSessionStatusTitle(s) || ex.title || ""; }
    }
    if (typeof schedulePrioritySessionPreloads === "function") schedulePrioritySessionPreloads();
  }

  function getSessionIdFromCurrentUrl() { try { return new URLSearchParams(window.location.search).get("session"); } catch { return null; } }
  function getCurrentProjectStatusKey() {
    const selected = document.querySelector("[data-pi-enh-current-project]");
    if (selected) return normalizeProjectStatusKey(selected.getAttribute("data-pi-enh-current-project"));
    const sidebar = document.querySelector(".sidebar-container") || document.querySelector("aside") || document.body;
    for (const btn of sidebar.querySelectorAll("button")) {
      const t = (btn.getAttribute("title") || "").trim(), m = t.match(/在\s+(.*?)\s+中新建会话/) || t.match(/New session in\s+(.*)/i);
      if (m?.[1]) return normalizeProjectStatusKey(m[1]);
    }
    const curSid = getSessionIdFromCurrentUrl(), curSession = curSid ? projectStatusCatalog.get(curSid) : null;
    return getSessionProjectStatusKey(curSession) || normalizeProjectStatusKey(curSid && projectStatusState?.sessions?.[curSid]?.projectKey) || null;
  }

  function isSessionCurrentlyExecuting(id) {
    if (!id) return false;
    try {
      if (Array.isArray(projectStatusLastPayload?.runningSessionIds)) {
        if (!projectStatusLastPayload.runningSessionIds.includes(id)) return false;
        return typeof projectStatusModel?.isSessionRunning === "function" ? Boolean(projectStatusModel.isSessionRunning(id)) : true;
      }
      if (projectStatusModel?.isSessionRunning?.(id)) return true;
      const activeId = typeof getActiveSessionCleanId === "function" ? getActiveSessionCleanId() : null;
      if (activeId === id) {
        const stopBtn = document.querySelector('button[aria-label*="停止"], button[title*="停止"], .chat-stop-button');
        if ((stopBtn && !stopBtn.disabled && (stopBtn.offsetWidth > 0 || stopBtn.offsetHeight > 0)) || document.querySelector(".chat-content")?.textContent?.includes("正在等待模型")) return true;
      }
    } catch {}
    return false;
  }

  function getEffectiveProjectStatusEntry(id) {
    const entry = projectStatusModel.entry(id);
    if (projectStatusModel.health().state !== "live" || entry.status === "unknown" || entry.status === "attention") return entry;
    if (isSessionCurrentlyExecuting(id)) return { ...entry, status: "running" };
    if (localSessionLoadErrors.has(id) && entry.status === "idle") return { ...entry, status: "load-error", loadError: localSessionLoadErrors.get(id) };
    return entry;
  }
  function getEffectiveProjectStatusItems(projectKey, status = null, others = false) {
    const target = normalizeProjectStatusKey(projectKey);
    if (!target && !others) return [];
    return projectStatusModel.items(projectKey, null, others).map(e => getEffectiveProjectStatusEntry(e.id)).filter(e => {
      const inScope = others ? (e.projectKey && e.projectKey !== target) : (e.projectKey === target);
      return inScope && (!status || e.status === status || (status === "interrupted" && e.status === "load-error"));
    });
  }
  function reconcileCurrentSessionLoadError() {
    const id = getSessionIdFromCurrentUrl(); if (!id) return;
    const error = Array.from(document.querySelectorAll("main .text-red-400")).find(node => {
      const c = node.classList;
      return c?.contains("flex") && c.contains("h-full") && c.contains("items-center") && c.contains("justify-center")
        && /^(?:Error|TypeError|Failed to fetch|错误)\s*[:：]?/i.test(String(node.textContent || "").trim());
    }) || null;
    if (error) localSessionLoadErrors.set(id, { message: String(error.textContent || "").trim().slice(0, 160), observedAt: Date.now() });
    else localSessionLoadErrors.delete(id);
  }

  const hasActiveAskUserOnScreen = () => { const p = document.querySelector("[data-ask-user-picker]"); return Boolean(p && p.getAttribute("aria-busy") !== "true"); };
  const isCurrentSessionInAttention = (sid = null) => {
    const sessionId = sid || getSessionIdFromCurrentUrl(), stored = sessionId ? projectStatusState.sessions[sessionId] : null;
    return Boolean(stored?.status === "attention" && stored.pendingRequests?.length);
  };
  function getCurrentEffectiveStatus(key = null) {
    if (projectStatusDisposed || !isPluginEnabled("project-status-indicator")) return null;
    if (hasActiveAskUserOnScreen() || isCurrentSessionInAttention()) return "attention";
    const projectKey = key || getCurrentProjectStatusKey();
    let status = projectKey ? getProjectStatusForSummary(projectKey) : null;
    if (!status && typeof isLiveRunning === "function" && isLiveRunning()) status = "running";
    return status;
  }

  const getProjectStatusForSummary = (projectKey, others = false) => getProjectActivity(projectKey, others)?.status || null;
  function getProjectActivity(projectKey, others = false) {
    if (projectStatusDisposed || !isPluginEnabled("project-status-indicator")) return null;
    const target = normalizeProjectStatusKey(projectKey);
    if (!target && !others) return null;
    const rows = getEffectiveProjectStatusItems(target, null, others);
    if (others && rows.length === 0) return null;
    const live = projectStatusModel.health().state === "live", counts = { attention: 0, interrupted: 0, running: 0, unknown: 0 };
    for (const entry of rows) {
      if (live && entry.status === "unknown" && entry.execution === "unknown" && typeof entry.id === "string" && entry.id.startsWith("codex:")) continue;
      if (Object.hasOwn(counts, entry.status)) counts[entry.status]++;
    }
    if (!rows.length && !live) counts.unknown++;
    const status = ["attention", "interrupted", "running", "unknown"].find(k => counts[k]) || null;
    const labels = { attention: "待回复", interrupted: "异常停止", running: "运行中", unknown: "状态待确认" };
    return { attention: counts.attention, interrupted: counts.interrupted, running: counts.running, status, label: status ? labels[status] : "" };
  }
  window.__PI_ENH_CLEAR_SESSION_ATTENTION__ = clearSessionAttention;
  window.__PI_ENH_MARK_LOCAL_ACTIVE_SESSION_ATTENTION__ = markLocalActiveSessionAttention;
  window.__PI_ENH_GET_EFFECTIVE_PROJECT_STATUS_ENTRY__ = getEffectiveProjectStatusEntry;
  window.__PI_ENH_GET_CURRENT_PROJECT_STATUS_KEY__ = getCurrentProjectStatusKey;
  window.__PI_ENH_GET_CURRENT_EFFECTIVE_STATUS__ = getCurrentEffectiveStatus;
  window.__PI_ENH_GET_PROJECT_STATUS_FOR_SUMMARY__ = getProjectStatusForSummary;
  window.__PI_ENH_GET_PROJECT_ACTIVITY__ = getProjectActivity;

  let projectStatusRenderSignature = null, projectStatusHiddenNotified = false;
  function notifyNativeProjectStatus() {
    projectStatusHiddenNotified = false;
    const rows = projectStatusModel.list().map(item => { const e = getEffectiveProjectStatusEntry(item.id); return [e.id, e.projectKey, e.status, e.unread, e.unseenError, e.runId, e.pendingRequests]; });
    const sig = JSON.stringify([projectStatusModel.health().state, rows]);
    if (sig !== projectStatusRenderSignature && typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") { projectStatusRenderSignature = sig; window.__PI_ENH_RERENDER_SESSIONS__(); }
  }
  function syncProjectStatusIndicators() {
    if (projectStatusDisposed || !isPluginEnabled("project-status-indicator")) { removeProjectStatusIndicators(); return; }
    reconcileCurrentSessionLoadError();
    if (typeof document !== "undefined" && !document.hidden) {
      const curId = getSessionIdFromCurrentUrl();
      if (curId && !readSessionReadWatermarks()?.[curId]?.manualUnread) {
        if (typeof markSessionAsRead === "function") markSessionAsRead(curId); else markProjectCompletionRead?.(curId);
      }
    }
    notifyNativeProjectStatus();
  }
  function removeProjectStatusIndicators() {
    disposeDesktopAttention(); disposeApprovalSound();
    document.documentElement.removeAttribute("data-pi-enh-interaction-sync");
    projectStatusRenderSignature = null;
    if (!projectStatusHiddenNotified && typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") { projectStatusHiddenNotified = true; window.__PI_ENH_RERENDER_SESSIONS__(); }
  }

  function clearSessionAttention(sessionId, nextStatus = null, resolvedRequestIds = []) {
    if (!sessionId) return;
    if (Array.isArray(resolvedRequestIds) && resolvedRequestIds.length > 0) rememberResolvedAskUserRequests(sessionId, resolvedRequestIds);
    projectStatusModel.clearAttention(sessionId, nextStatus);
    if (projectStatusState.sessions[sessionId]) {
      const cur = projectStatusState.sessions[sessionId];
      projectStatusState.sessions[sessionId] = { ...cur, status: nextStatus || (cur.execution === "running" ? "running" : "idle"), pendingRequests: [] };
    }
    persistProjectStatusState(); syncProjectStatusIndicators(); schedulePrioritySessionPreloads?.();
    const requests = getDesktopPendingRequests(); desktopAttentionNotifier?.reconcile(requests); approvalSoundNotifier?.reconcile(requests);
  }
  function resolveAskUserToolResult(sessionId, toolCallId, broadcast = true) {
    if (!sessionId || !toolCallId) return false;
    const current = getEffectiveProjectStatusEntry(sessionId), pending = current?.status === "attention" ? current.pendingRequests || [] : [];
    if (!pending.some(r => r?.id === toolCallId || r?.id === "local-ask" || r?.id === "pending-ask")) return false;
    rememberResolvedAskUserRequests(sessionId, [toolCallId]);
    const remaining = pending.filter(r => r?.id !== toolCallId && r?.id !== "local-ask" && r?.id !== "pending-ask");
    if (remaining.length) markLocalActiveSessionAttention(sessionId, { pendingRequests: remaining, broadcast: false, notify: false });
    else clearSessionAttention(sessionId, null, [toolCallId]);
    if (broadcast) projectStatusChannel?.postMessage({ type: "resolved-ask-user", sessionId, toolCallId });
    return true;
  }

  projectStatusLeader = false; projectStatusChannel = null; projectStatusLastPayload = null;
  const projectStatusResolvedAskUserRequests = new Map();
  const getProjectStatusAskUserRequestBucketKey = (sid, ep = null) => JSON.stringify([String(ep || projectStatusLastPayload?.statusSnapshot?.epoch || "local"), String(sid || "")]);
  function rememberResolvedAskUserRequests(sessionId, requestIds, epoch = null) {
    if (!sessionId || !Array.isArray(requestIds) || requestIds.length === 0) return;
    const key = getProjectStatusAskUserRequestBucketKey(sessionId, epoch), resolved = projectStatusResolvedAskUserRequests.get(key) || new Set();
    for (const id of requestIds) if (id !== undefined && id !== null && id !== "") resolved.add(String(id));
    if (resolved.size > 0) projectStatusResolvedAskUserRequests.set(key, resolved);
    while (projectStatusResolvedAskUserRequests.size > 128) {
      const oldest = projectStatusResolvedAskUserRequests.keys().next().value; if (oldest === undefined) break; projectStatusResolvedAskUserRequests.delete(oldest);
    }
  }
  function filterResolvedAskUserRequests(payload) {
    const sessions = payload?.interactionState?.sessions;
    if (!Array.isArray(sessions) || sessions.length === 0) return payload;
    const epoch = payload?.statusSnapshot?.epoch || "local"; let changed = false;
    const nextSessions = sessions.map(s => {
      const pending = s?.pendingRequests, resolved = projectStatusResolvedAskUserRequests.get(getProjectStatusAskUserRequestBucketKey(s?.sessionId, epoch));
      if (!resolved || !Array.isArray(pending) || pending.length === 0) return s;
      const filtered = pending.filter(req => req?.id === undefined || req?.id === null || req?.id === "" || !resolved.has(String(req.id)));
      if (filtered.length === pending.length) return s;
      changed = true; return { ...s, pendingRequests: filtered };
    });
    return changed ? { ...payload, interactionState: { ...payload.interactionState, sessions: nextSessions } } : payload;
  }

  // Acknowledgement only changes notification state, never the execution ledger.
  // Run identity survives polling/refresh; a later failed run is a new notification.
  const ERROR_READ_KEY = "pi-enh-error-read-v1";
  const inMemoryErrorTokens = new Set();
  function readErrorTokens() {
    try { const value = JSON.parse(localStorage.getItem(ERROR_READ_KEY) || "[]"); return [...new Set([...inMemoryErrorTokens, ...(Array.isArray(value) ? value.filter(item => typeof item === "string") : [])])]; } catch { return [...inMemoryErrorTokens]; }
  }
  projectStatusModel.setAcknowledged(readErrorTokens());
  function acknowledgeSessionError(id) {
    if (projectStatusDisposed || !isPluginEnabled("project-status-indicator")) return;
    const token = projectStatusModel.acknowledge(id);
    if (!token) return;
    inMemoryErrorTokens.add(token);
    try { localStorage.setItem(ERROR_READ_KEY, JSON.stringify([...new Set([...readErrorTokens(), token])].slice(-1000))); } catch {}
    syncProjectStatusIndicators();
  }
  window.__PI_ENH_ACKNOWLEDGE_SESSION_ERROR__ = acknowledgeSessionError;
  const COMPLETED_READ_KEY = "pi-enh-completed-read-v1";
  const readCompletedTokens = () => { try { const v = JSON.parse(localStorage.getItem(COMPLETED_READ_KEY) || "[]"); return Array.isArray(v) ? v.filter(i => typeof i === "string") : []; } catch { return []; } };
  projectStatusModel.setCompletedRead(readCompletedTokens());

  function markProjectCompletionRead(id) {
    const token = id ? projectStatusModel.readCompleted(id) : null; if (!token) return;
    try { localStorage.setItem(COMPLETED_READ_KEY, JSON.stringify([...new Set([...readCompletedTokens(), token])].slice(-500))); } catch {}
    persistProjectStatusState();
  }
  function markProjectCompletionUnread(id) {
    if (!id) return;
    projectStatusModel?.unreadCompleted?.(id);
    const cur = readCompletedTokens();
    const filtered = cur.filter(token => { try { const p = JSON.parse(token); if (Array.isArray(p) && ((p.length === 2 && p[0] === id) || (p.length === 3 && p[1] === id))) return false; } catch {} return true; });
    if (filtered.length !== cur.length) { try { localStorage.setItem(COMPLETED_READ_KEY, JSON.stringify(filtered)); } catch {} persistProjectStatusState(); }
  }

  function receiveProjectStatus(payload, catalog = null, engine = "pi") {
    const reconciledPayload = filterResolvedAskUserRequests(payload);
    const result = projectStatusModel.apply(reconciledPayload, Date.now(), engine);
    if (result.accepted) {
      projectStatusLastPayload = reconciledPayload;
      if (catalog) refreshProjectStatusCatalog(catalog);
      projectStatusModel.setUnread([...readUnreadSessionIds()]);
      projectStatusModel.setCompletedRead(readCompletedTokens());
      projectStatusModel.setAcknowledged(readErrorTokens());
      reconcileUnreadSessions(); persistProjectStatusState(); syncApprovalSound(); syncDesktopAttention();
      const runningSet = new Set(payload.runningSessionIds);
      try {
        for (const [sId, entry] of sessionMemoryCache.entries()) if ((sId.startsWith("codex:") ? "codex" : "pi") === engine && entry.isRunning && !runningSet.has(sId)) markSessionRunning(sId, false);
        for (const rId of runningSet) markSessionRunning(rId, true);
      } catch {}
    }
    syncProjectStatusIndicators();
    if (typeof schedulePrioritySessionPreloads === "function") schedulePrioritySessionPreloads();
    return result.accepted;
  }

  let isProjectStatusMonitoringActive = false, projectStatusNativeListener = null;
  const currentProjectStatusEngine = () => { const e = window.__PI_ENH_GET_EXECUTION_ENGINE__?.(); return e === "pi" || e === "codex" ? e : null; };
  function consumeNativeProjectStatus(detail) {
    const engine = currentProjectStatusEngine(); if (!detail || !engine || detail.engine !== engine) return;
    const age = typeof detail.observedAt === "number" ? performance.now() - detail.observedAt : Infinity;
    if (!detail.payload || !Array.isArray(detail.catalog) || age < 0 || age >= 12000) { projectStatusLastPayload = null; projectStatusModel.unavailable("unavailable"); syncProjectStatusIndicators(); return; }
    receiveProjectStatus(detail.payload, detail.catalog, detail.engine);
  }
  function setProjectStatusMonitoring(enabled) {
    projectInteractionGeneration++;
    if (projectStatusNativeListener) window.removeEventListener("pi-web-project-status", projectStatusNativeListener);
    projectStatusNativeListener = null; projectStatusLeader = false;
    projectStatusChannel?.close(); projectStatusChannel = null;
    if (!enabled || projectStatusDisposed || isLoginPage()) { isProjectStatusMonitoringActive = false; return; }
    isProjectStatusMonitoringActive = true; projectStatusLeader = true;
    const generation = projectInteractionGeneration;
    if (typeof BroadcastChannel === "function") {
      projectStatusChannel = new BroadcastChannel("pi-web-status-v2");
      projectStatusChannel.onmessage = event => {
        if (generation !== projectInteractionGeneration) return;
        const data = event.data, engine = currentProjectStatusEngine();
        if (data?.sessionId && (!engine || (data.sessionId.startsWith("codex:") ? "codex" : "pi") === engine) && data.type === "resolved-ask-user" && data.toolCallId) {
          resolveAskUserToolResult(data.sessionId, data.toolCallId, false);
        }
      };
    }
    projectStatusNativeListener = event => consumeNativeProjectStatus(event.detail);
    window.addEventListener("pi-web-project-status", projectStatusNativeListener);
    if (window.__PI_WEB_TAB_STATUS_CONTEXT__) consumeNativeProjectStatus(window.__PI_WEB_TAB_STATUS_CONTEXT__);
    else { projectStatusModel.unavailable("unavailable"); syncProjectStatusIndicators(); }
  }
  function requestProjectStatusRefresh() {
    if (projectStatusDisposed || !isPluginEnabled("project-status-indicator")) return;
    if (typeof window.__PI_WEB_REFRESH_PROJECT_STATUS__ === "function") void window.__PI_WEB_REFRESH_PROJECT_STATUS__();
    else { projectStatusModel.unavailable("unavailable"); syncProjectStatusIndicators(); }
  }
  async function refreshProjectInteractions() { requestProjectStatusRefresh(); }
  function openProjectStatusSession(id) {
    acknowledgeSessionError(id); markProjectCompletionRead(id); syncProjectStatusIndicators();
    window.dispatchEvent(new CustomEvent("pi-enh-open-session", { detail: { sessionId: id } }));
  }

  const getAskUserToolCallId = v => { if (!v || typeof v !== "object") return null; const r = v.toolCallId ?? v.tool_call_id ?? v.id; return r === undefined || r === null || r === "" ? null : String(r); };
  function getPendingAskUserRequests(messages) {
    if (!Array.isArray(messages) || messages.length === 0) return [];
    let targetAssistantIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) { if (messages[i]?.role === "toolResult") continue; if (messages[i]?.role === "assistant") targetAssistantIdx = i; break; }
    if (targetAssistantIdx === -1) return [];
    const assistantMsg = messages[targetAssistantIdx];
    if (assistantMsg?.stopReason && ["end_turn", "stop", "aborted", "error", "cancelled"].includes(assistantMsg.stopReason)) return [];
    const askCalls = [];
    for (const block of Array.isArray(assistantMsg.content) ? assistantMsg.content : []) {
      if (block?.type === "toolCall" && (block.name === "ask_user" || block.toolName === "ask_user")) { const id = getAskUserToolCallId(block); if (id) askCalls.push({ id, method: "select" }); }
    }
    if (askCalls.length === 0) return [];
    const resolvedIds = new Set();
    for (let i = targetAssistantIdx + 1; i < messages.length; i++) if (messages[i]?.role === "toolResult") { const id = getAskUserToolCallId(messages[i]); if (id) resolvedIds.add(id); }
    return askCalls.filter(c => !resolvedIds.has(c.id));
  }
  const hasPendingAskUser = messages => getPendingAskUserRequests(messages).length > 0;
  function getProjectStatusRunningSnapshot() {
    const health = projectStatusModel.health();
    return !projectStatusDisposed && isPluginEnabled("project-status-indicator") && health.state === "live" && Date.now() - health.at < 6000 ? projectStatusLastPayload : null;
  }

  window.__PI_ENH_RUNNING_SNAPSHOT__ = getProjectStatusRunningSnapshot;
  window.__PI_ENH_OWNS_ATTENTION_NOTIFICATIONS__ = () => !projectStatusDisposed && isPluginEnabled("project-status-indicator") && isPluginEnabled("session-attention-desktop") && isNotificationEnabled("attention-desktop") && typeof window !== "undefined" && window.isSecureContext && typeof Notification !== "undefined" && Notification.permission === "granted";
  window.__PI_ENH_GET_PENDING_ASK_USER_REQUESTS__ = getPendingAskUserRequests;
  window.__PI_ENH_HAS_PENDING_ASK_USER__ = hasPendingAskUser;
  window.__PI_ENH_GET_DESKTOP_PENDING_REQUESTS__ = getDesktopPendingRequests;
  window.__PI_ENH_REFRESH_PROJECT_INTERACTIONS__ = refreshProjectInteractions;
  window.__PI_ENH_SET_PROJECT_STATUS_MONITORING__ = setProjectStatusMonitoring;
  window.__PI_ENH_PROJECT_STATUS_MODEL__ = projectStatusModel;
  window.__PI_ENH_IS_PROJECT_STATUS_HEALTHY__ = isProjectStatusHealthy;
  window.__PI_ENH_RECEIVE_PROJECT_STATUS__ = receiveProjectStatus;
  window.__PI_ENH_DEBUG_NOTIF_CONDITIONS__ = () => ({
    disposed: projectStatusDisposed, statusPlugin: isPluginEnabled("project-status-indicator"),
    desktopPlugin: isPluginEnabled("session-attention-desktop"), notifChannel: isNotificationEnabled("attention-desktop"),
    secureContext: typeof window !== "undefined" && window.isSecureContext,
    hasNotif: typeof Notification !== "undefined", granted: typeof Notification !== "undefined" && Notification.permission === "granted",
  });

  addManagedListener(window, "focus", () => {
    if (isPluginEnabled("project-status-indicator")) syncProjectStatusIndicators();
    const currentId = getActiveSessionId() || getCurrentSessionId() || getSessionIdFromCurrentUrl();
    if (currentId && typeof scheduleTerminalSyncCheck === "function") scheduleTerminalSyncCheck(currentId, { reason: "focus" });
  });
  addManagedListener(window, "storage", event => {
    if (event.key === ERROR_READ_KEY) { projectStatusModel.setAcknowledged(readErrorTokens()); syncProjectStatusIndicators(); }
    if (event.key === COMPLETED_READ_KEY) { projectStatusModel.setCompletedRead(readCompletedTokens()); syncProjectStatusIndicators(); }
    if (event.key === SESSION_READ_WATERMARKS_STORAGE_KEY) syncProjectStatusIndicators();
  });