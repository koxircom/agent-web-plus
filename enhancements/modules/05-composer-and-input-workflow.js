  // 2.6 AI Quick Actions (同轮 AI 结构化选择 + 原生匹配桥)
  let quickActionSelection = null, quickActionSelectionSessionId = null, quickActionLastContextScanAt = 0, quickActionContextRequest = null, quickActionMenu = null;
  const QUICK_ACTIONS_BRIDGE_URL = "http://127.0.0.1:30149/quick-actions";
  function getQuickActionsBridgeUrl() {
    if (typeof window === "undefined" || !window.location) return QUICK_ACTIONS_BRIDGE_URL;
    if (typeof navigator !== "undefined" && !/Win/i.test(navigator.platform || "")) return null; const h = window.location.hostname;
    return !h || h === "127.0.0.1" || h === "localhost" ? QUICK_ACTIONS_BRIDGE_URL : null;
  }
  const QUICK_ACTIONS_STORAGE_KEY = "pi-enh-ai-quick-actions-v1"; const QUICK_ACTIONS_DRAFT_STORAGE_KEY = "pi-enh-ai-quick-actions-draft-v1";
  const QUICK_ACTIONS_TOOL_NAME = "select_quick_action"; const QUICK_ACTIONS_MAX_ITEMS = 12;
  const QUICK_ACTION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  const DEFAULT_QUICK_ACTIONS_CONFIG = {
    schemaVersion: 1, revision: 1, enabled: true,
    actions: [
      { id: "install-production", label: "安装到正式版", message: "安装到正式版", condition: "测试版、候选版或临时环境已经验证完成，但正式版或生产环境尚未更新，可以进入正式发布阶段。", mode: "send", priority: 100, enabled: true },
      { id: "start-implementation", label: "开始实施", message: "开始实施", condition: "方案已经明确并等待用户批准，可以开始实施。", mode: "send", priority: 50, enabled: true },
    ],
  };
  function cloneQuickAction(a) { return { id: a.id, label: a.label, message: a.message, condition: a.condition, mode: a.mode, priority: a.priority, enabled: a.enabled }; }
  function cloneQuickActionsConfig(c) { return { schemaVersion: 1, revision: c.revision, enabled: c.enabled, actions: c.actions.map(cloneQuickAction) }; }
  function normalizeQuickAction(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const allowed = ["id", "label", "message", "condition", "mode", "priority", "enabled"], keys = Object.keys(value);
    const valid = (t, max) => typeof t === "string" && t.trim() && [...t].length <= max;
    if (keys.length !== allowed.length || keys.some((k) => !allowed.includes(k))) return null;
    if (!valid(value.id, 64) || !QUICK_ACTION_ID_RE.test(value.id) || !valid(value.label, 24) || !valid(value.message, 200) || !valid(value.condition, 500)) return null;
    if ((value.mode !== "send" && value.mode !== "fill") || !Number.isSafeInteger(value.priority) || typeof value.enabled !== "boolean") return null;
    return cloneQuickAction(value);
  }
  function normalizeQuickActionsConfig(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    if (value.schemaVersion !== 1 || typeof value.enabled !== "boolean" || !Number.isSafeInteger(value.revision) || value.revision < 0) return null;
    if (!Array.isArray(value.actions) || value.actions.length > QUICK_ACTIONS_MAX_ITEMS) return null; const seen = new Set(), actions = [];
    for (const candidate of value.actions) { const a = normalizeQuickAction(candidate); if (!a || seen.has(a.id)) return null; seen.add(a.id); actions.push(a); }
    return { schemaVersion: 1, revision: value.revision, enabled: value.enabled, actions };
  }
  function readCachedQuickActionsConfig() { try { return normalizeQuickActionsConfig(JSON.parse(localStorage.getItem(QUICK_ACTIONS_STORAGE_KEY) || "null")); } catch { return null; } }
  function readCachedQuickActionsDraft(baseConfig) {
    try {
      const env = JSON.parse(localStorage.getItem(QUICK_ACTIONS_DRAFT_STORAGE_KEY) || "null"), cfg = normalizeQuickActionsConfig(env?.config);
      if (cfg && Number.isSafeInteger(env?.baseRevision) && env.baseRevision === baseConfig.revision) return { baseRevision: env.baseRevision, config: cfg };
    } catch {} return null; }
  const cachedQuickActionsConfig = readCachedQuickActionsConfig(); quickActionsConfig = cloneQuickActionsConfig(cachedQuickActionsConfig || DEFAULT_QUICK_ACTIONS_CONFIG);
  const cachedQuickActionsDraft = readCachedQuickActionsDraft(quickActionsConfig);
  quickActionsDraftConfig = cloneQuickActionsConfig(cachedQuickActionsDraft?.config || quickActionsConfig);
  let quickActionsDraftBaseRevision = cachedQuickActionsDraft?.baseRevision || quickActionsConfig.revision; quickActionsDraftGeneration = 0;
  let quickActionsConfigSource = cachedQuickActionsConfig ? "cache" : "default";
  quickActionsSyncStatus = cachedQuickActionsDraft ? "dirty" : (cachedQuickActionsConfig ? "synced" : "loading");
  let quickActionsConfigRequest = null, quickActionsSaveRequest = null;
  function persistQuickActionsCache(config) { try { localStorage.setItem(QUICK_ACTIONS_STORAGE_KEY, JSON.stringify(config)); } catch {} }
  function persistQuickActionsDraft() { try { localStorage.setItem(QUICK_ACTIONS_DRAFT_STORAGE_KEY, JSON.stringify({ baseRevision: quickActionsDraftBaseRevision, config: quickActionsDraftConfig })); } catch {} }
  function clearQuickActionsDraftCache() { try { localStorage.removeItem(QUICK_ACTIONS_DRAFT_STORAGE_KEY); } catch {} }
  function setQuickActionsConfig(config, source = "test", resetDraft = true) {
    const normalized = normalizeQuickActionsConfig(config); if (!normalized) return false;
    quickActionsConfig = normalized; quickActionsConfigSource = source; persistQuickActionsCache(normalized);
    if (resetDraft) { quickActionsDraftConfig = cloneQuickActionsConfig(normalized); quickActionsDraftBaseRevision = normalized.revision; quickActionsDraftGeneration += 1; clearQuickActionsDraftCache(); }
    if (quickActionSelection && quickActionSelection.revision !== normalized.revision) quickActionSelection = null;
    closeQuickActionMenu(); syncQuickActionButtons(); return true;
  }
  async function loadQuickActionsConfig(force = false) {
    if (!getQuickActionsBridgeUrl()) return cloneQuickActionsConfig(quickActionsConfig); if (quickActionsConfigRequest && !force) return quickActionsConfigRequest;
    const hadPending = ["dirty", "error"].includes(quickActionsSyncStatus), gen = quickActionsDraftGeneration; if (!hadPending) quickActionsSyncStatus = "loading";
    quickActionsConfigRequest = (async () => {
      try {
        const res = await (baseFetch || window.fetch)(QUICK_ACTIONS_BRIDGE_URL, { cache: "no-store" }); if (!res?.ok) throw new Error(`HTTP ${res?.status || "error"}`);
        const cfg = normalizeQuickActionsConfig(await res.json()); if (!cfg) throw new Error("配置格式无效");
        const preserve = hadPending || quickActionsDraftGeneration !== gen; setQuickActionsConfig(cfg, "bridge", !preserve);
        if (preserve) { quickActionsDraftBaseRevision = cfg.revision; quickActionsSyncStatus = "dirty"; persistQuickActionsDraft(); }
        else quickActionsSyncStatus = "synced"; return cloneQuickActionsConfig(cfg);
      } catch { quickActionsSyncStatus = "error"; return null; }
      finally { quickActionsConfigRequest = null; refreshQuickActionsEditorDom(); }
    })(); return quickActionsConfigRequest;
  }
  async function saveQuickActionsConfig(config) {
    if (quickActionsSaveRequest) return quickActionsSaveRequest; const normalized = normalizeQuickActionsConfig(config);
    if (!normalized) { quickActionsSyncStatus = "dirty"; refreshQuickActionsEditorDom(); return null; }
    if (!getQuickActionsBridgeUrl()) { setQuickActionsConfig(normalized, "local", true); showToast("快捷回复已保存在本机浏览器"); return cloneQuickActionsConfig(normalized); }
    const sig = JSON.stringify(normalized); quickActionsSyncStatus = "syncing"; refreshQuickActionsEditorDom();
    quickActionsSaveRequest = (async () => {
      try {
        const res = await (baseFetch || window.fetch)(QUICK_ACTIONS_BRIDGE_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(normalized) });
        if (!res?.ok) throw new Error(`HTTP ${res?.status || "error"}`); const saved = normalizeQuickActionsConfig(await res.json());
        if (!saved) throw new Error("配置响应无效"); const newer = JSON.stringify(quickActionsDraftConfig) !== sig;
        setQuickActionsConfig(saved, "bridge", !newer);
        if (newer) { quickActionsDraftBaseRevision = saved.revision; quickActionsSyncStatus = "dirty"; persistQuickActionsDraft(); showToast("上一版已同步；当前编辑仍待保存"); }
        else { quickActionsSyncStatus = "synced"; showToast("快捷回复已同步到 AI"); }
        return cloneQuickActionsConfig(saved);
      } catch { quickActionsSyncStatus = "error"; persistQuickActionsDraft(); showToast("快捷回复同步失败，AI 继续使用上一版"); return null; }
      finally { quickActionsSaveRequest = null; refreshQuickActionsEditorDom(); }
    })(); return quickActionsSaveRequest;
  }
  /* @pi-chunk:secondary-ui:start */
  function extractNormalText(content) {
    if (typeof content === "string") return content;
    return Array.isArray(content) ? content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n") : "";
  }
  function matchConservativeQuickReplyFromText(rawText, config, options = {}) {
    return window.__PI_NATIVE_COMPOSER_ENHANCEMENTS__?.matchConservativeQuickReplyFromText?.(rawText, config, options) ?? null;
  }
  function parseQuickActionTurnMessages(messages, entryIds = [], config = quickActionsConfig, currentSessionId = (typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null)) {
    if (!Array.isArray(messages) || messages.length === 0) return null; let lastUserIdx = -1, lastAssistantIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (lastAssistantIdx < 0 && messages[i]?.role === "assistant") lastAssistantIdx = i;
      if (lastUserIdx < 0 && messages[i]?.role === "user") { lastUserIdx = i; break; }
    }
    if (lastAssistantIdx < 0 || lastAssistantIdx < lastUserIdx) return null;
    const turnStart = lastUserIdx + 1, turnAssistantEntryId = Array.isArray(entryIds) ? (entryIds[lastAssistantIdx] || null) : null; const toolCalls = new Map();
    for (let i = turnStart; i < messages.length; i++) {
      const msg = messages[i]; if (msg?.role !== "assistant") continue;
      if (Array.isArray(msg.content)) for (const block of msg.content) if (block?.type === "toolCall" && block.id && block.name === QUICK_ACTIONS_TOOL_NAME) toolCalls.set(block.id, block.arguments || {});
      if (msg.stopReason === "error" || msg.stopReason === "aborted") return null;
    }
    for (let i = messages.length - 1; i >= turnStart; i--) {
      const msg = messages[i], d = msg?.details;
      if (msg?.role !== "custom" || msg?.customType !== "pi-quick-action-analysis" || !d || d.schemaVersion !== 1 || !Number.isSafeInteger(d.revision)) continue;
      if ((d.assistantEntryId && turnAssistantEntryId && d.assistantEntryId !== turnAssistantEntryId) || (d.sessionId && currentSessionId && d.sessionId !== currentSessionId)) continue;
      if (d.decision !== "select") return { schemaVersion: 1, revision: d.revision, decision: "none", action: null, reason: String(d.reason || ""), assistantEntryId: d.assistantEntryId || turnAssistantEntryId };
      const action = normalizeQuickAction(d.action);
      return action ? { schemaVersion: 1, revision: d.revision, action, reason: String(d.reason || ""), assistantEntryId: d.assistantEntryId || turnAssistantEntryId } : null;
    }
    for (let i = messages.length - 1; i >= turnStart; i--) {
      const msg = messages[i], d = msg?.details;
      if (msg?.role !== "toolResult" || msg?.toolName !== QUICK_ACTIONS_TOOL_NAME || msg?.isError || !d || d.schemaVersion !== 1 || !Number.isSafeInteger(d.revision)) continue;
      if (d.sessionId && currentSessionId && d.sessionId !== currentSessionId) continue;
      if (!d.action) return { schemaVersion: 1, revision: d.revision, decision: "none", action: null, reason: String(d.reason || ""), assistantEntryId: turnAssistantEntryId };
      const action = normalizeQuickAction(d.action); if (!action || (msg.toolCallId && !toolCalls.has(msg.toolCallId))) continue;
      return { schemaVersion: 1, revision: d.revision, action, reason: String(d.reason || ""), assistantEntryId: turnAssistantEntryId };
    }
    const lastMsg = messages[lastAssistantIdx];
    if (config?.enabled && lastMsg && !["error","aborted","toolUse"].includes(lastMsg.stopReason)) {
      const fallback = matchConservativeQuickReplyFromText(extractNormalText(lastMsg.content), config, { awaitingUserReply: true });
      if (fallback) return { schemaVersion: 1, revision: config.revision || 1, action: fallback, reason: "Conservative fallback match", assistantEntryId: turnAssistantEntryId, source: fallback.source || "fallback-text" };
    }
    return null;
  }
  function parseQuickActionMessages(messages, entryIds = []) { return parseQuickActionTurnMessages(messages, entryIds, quickActionsConfig, getCurrentSessionId()); }
  async function refreshQuickActionSelection(force = false) {
    if (!isPluginEnabled("quick-action-buttons") || !quickActionsConfig.enabled) return null; const sessionId = getCurrentSessionId();
    if (!sessionId || isChatSessionRunning()) return null;
    if (quickActionSelectionSessionId !== sessionId) { quickActionSelectionSessionId = sessionId; quickActionSelection = null; }
    const now = Date.now(); if (quickActionContextRequest || (!force && now - quickActionLastContextScanAt < 1200)) return quickActionContextRequest;
    quickActionLastContextScanAt = now;
    quickActionContextRequest = (async () => {
      try {
        const response = await (baseFetch || window.fetch)(`/api/sessions/${encodeURIComponent(sessionId)}/context?deferThinking=1&deferMedia=1&tail=24`, { cache: "no-store" });
        if (!response?.ok) return null; const payload = await response.json();
        if (sessionId !== getCurrentSessionId() || isChatSessionRunning() || !isPluginEnabled("quick-action-buttons")) return null;
        quickActionSelection = parseQuickActionMessages(payload?.context?.messages || [], payload?.context?.entryIds || []);
        hideQuickActionToolCards(); syncQuickActionButtons(); return quickActionSelection;
      } catch { return null; }
      finally { quickActionContextRequest = null; }
    })(); return quickActionContextRequest;
  }
  function hideQuickActionAnalysisCards() {
    for (const span of document.querySelectorAll("span")) {
      if (span.closest?.("[data-pi-native-message-column]")) continue;
      if (String(span.textContent || "").trim() === "pi-quick-action-analysis") {
        const card = span.closest('div[style*="margin-bottom"]') || span.parentElement?.parentElement?.parentElement;
        if (card && card.style.display !== "none") card.style.display = "none";
      }
    }
  }
  function restoreQuickActionToolCards() {
    for (const card of document.querySelectorAll('[data-pi-enh-quick-tool-hidden="true"]')) {
      card.style.display = card.getAttribute("data-pi-enh-quick-tool-display") || "";
      card.removeAttribute("data-pi-enh-quick-tool-hidden"); card.removeAttribute("data-pi-enh-quick-tool-display");
    }
  }
  function hideQuickActionToolCards() {
    if (!isPluginEnabled("quick-action-buttons")) return restoreQuickActionToolCards();
    for (const message of document.querySelectorAll('div[data-message-role="assistant"]')) {
      for (const span of message.querySelectorAll("span")) {
        if (String(span.textContent || "").trim() !== QUICK_ACTIONS_TOOL_NAME) continue; const card = span.closest?.("button")?.parentElement?.parentElement;
        if (!card || card === message || card.getAttribute("data-pi-enh-quick-tool-hidden") === "true") continue;
        card.setAttribute("data-pi-enh-quick-tool-display", card.style.display || ""); card.setAttribute("data-pi-enh-quick-tool-hidden", "true"); card.style.display = "none";
      }
    }
  }
  /* @pi-chunk:secondary-ui:end */
  // 3.3 Running State, Composer Finder & Submission Bridge
  function isAgentStopButton(btn) {
    if (!btn || btn.disabled || btn.closest?.('div[data-message-role], pre, code, .pi-enh-tool-card, [data-pi-enh-tool-card], #chat-message-list')) return false;
    const title = String(btn.getAttribute("title") || "").trim(), ariaLabel = String(btn.getAttribute("aria-label") || "").trim(), text = String(btn.textContent || "").trim();
    if (/^(打开|查看|运行|open|view|copy|复制)\b/i.test(ariaLabel) || /^(打开|查看|运行|open|view|copy|复制)\b/i.test(title)) return false;
    if (/\.(py|sh|js|ts|json|md|txt|html|css|yaml|yml|sql|rs|go|c|cpp|h)\b/i.test(title + " " + ariaLabel + " " + text)) return false;
    if (btn.classList?.contains?.("pi-enh-cursor-stop") || btn.querySelector?.('svg rect[x="1.5"]')) return true;
    return /^(停止\s*Agent|停止代理|停止|中止|取消|Stop\s*Agent|Stop|Cancel\s*Agent|Cancel)$/i.test(title) || /^(停止\s*Agent|停止代理|停止|中止|取消|Stop\s*Agent|Stop|Cancel\s*Agent|Cancel)$/i.test(ariaLabel) || /^(停止\s*Agent|停止代理|停止|中止|取消|Stop\s*Agent|Stop|Cancel\s*Agent|Cancel)$/i.test(text);
  }
  function getComposerSearchScopes(textarea = findComposerTextarea(), fallbackRoot = document) {
    const scopes = []; const add = (node) => { if (node?.querySelectorAll && !scopes.includes(node)) scopes.push(node); };
    if (textarea) { add(textarea.closest?.("[data-pi-native-composer-host]")); add(textarea.closest?.(".pi-enh-cursor-composer")); add(textarea.parentElement); add(textarea.parentElement?.parentElement); }
    if (fallbackRoot) add(fallbackRoot); return scopes;
  }
  function getComposerEffectivePlaceholder(textarea = findComposerTextarea()) { return textarea ? String(textarea.getAttribute("placeholder") || textarea.placeholder || "").trim() : ""; }
  function isRunningPlaceholderText(ph) { return /按.*(?:引导|interrupt|steer)|agent.*(?:正在运行|处理中|思考中|执行中)|(?:running|thinking|working|streaming)/i.test(String(ph || "")); }
  function findActiveStopButton(root = document) {
    for (const scope of getComposerSearchScopes(findComposerTextarea(), root)) {
      const direct = scope.querySelector('.pi-enh-cursor-stop, button[title="停止 Agent"], button[aria-label="停止 Agent"], button[title="Stop Agent"], button[aria-label="Stop Agent"]');
      if (isAgentStopButton(direct)) return direct; for (const btn of scope.querySelectorAll("button")) if (isAgentStopButton(btn)) return btn;
    }
    return null;
  }
  function isComposerIndicatingRunning() {
    const ta = findComposerTextarea(); if (!ta) return false;
    if (isRunningPlaceholderText(getComposerEffectivePlaceholder(ta)) || findActiveStopButton()) return true;
    return Boolean(ta.closest?.("[data-pi-native-composer-host]")?.querySelector?.('[data-pi-native-stop-owner="true"], .chat-composer-stop'));
  }
  function isComposerExplicitlyIdle() {
    const ta = findComposerTextarea(); if (!ta) return false;
    const host = ta.closest?.("[data-pi-native-composer-host]");
    if (host?.getAttribute("aria-busy") === "true" || isRunningPlaceholderText(getComposerEffectivePlaceholder(ta)) || findActiveStopButton()) return false;
    return Boolean(host?.querySelector?.('.chat-composer-send, [data-pi-native-send-button="true"]'));
  }
  function isServerRunningForSession(sid) {
    if (!sid) return false;
    const check = (cache) => { if (typeof cache !== "undefined" && cache?.has?.(sid)) { const e = cache.get(sid); if (e && Date.now() - (e.ts || 0) < 12000) return Boolean(e.isRunning); } return null; };
    return check(typeof projectStatusSessionsCache !== "undefined" ? projectStatusSessionsCache : undefined) ?? check(typeof runningSessionStatesCache !== "undefined" ? runningSessionStatesCache : undefined) ?? false;
  }
  function isChatSessionRunning(sessionId) {
    const targetSid = sessionId || (typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null);
    const currentSid = typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null;
    if (targetSid && currentSid && targetSid === currentSid) {
      if (isComposerIndicatingRunning()) return true; if (isComposerExplicitlyIdle()) return false;
    }
    return Boolean(targetSid && isServerRunningForSession(targetSid));
  }
  /* @pi-chunk:secondary-ui:start */
  function closeQuickActionMenu() { quickActionMenu = null; }
  function bindComposerInputListener() {}
  function removeQuickActionDoms() {}
  function removeQuickActionButtons() {}
  /* @pi-chunk:secondary-ui:end */
  function findComposerTextarea() {
    return document.querySelector("textarea.chat-input-textarea") || document.querySelector("[data-pi-native-composer-host] textarea") || document.querySelector("textarea");
  }
  function isComposerInputEmpty(textarea = findComposerTextarea()) { return !textarea || String(textarea.value || "").trim().length === 0; }
  function composerHasAnySendPayload() {
    const native = readNativeComposerDraft(); return Boolean(native && ((native.imagesRef?.current?.length || 0) > 0 || (native.filesRef?.current?.length || 0) > 0));
  }
  function isNativeComposerLayoutButton(button) { return Boolean(button?.closest?.("[data-pi-native-composer-layout]") && !button.closest(".pi-native-ask-host, .pi-native-ask-card")); }
  // 3.4 Composer Draft & 3.5 Submission State / File Helpers
  function getNativeDraftStore() { try { const s = typeof window !== "undefined" ? window.__PI_NATIVE_DRAFT_STORE__ : null; return s?.version === 1 ? s : null; } catch { return null; } }
  function validDraftImages(images) { return Array.isArray(images) && images.length <= 10 && images.every((img) => img && typeof img.data === "string" && img.data.length > 0 && typeof img.mimeType === "string" && img.mimeType.startsWith("image/")); }
  function getPersistedDraft(key) { return getNativeDraftStore()?.get(key) || null; }
  function removePersistedDraft(key) { return getNativeDraftStore()?.clear(key) ?? false; }
  function savePersistedDraft(key, draft) { return Boolean(isPluginEnabled("composer-draft-cache") && key && typeof draft?.value === "string" && validDraftImages(draft.images) && getNativeDraftStore()?.set(key, draft)); }
  function persistDraftNow(key) { return Boolean(getNativeDraftStore()?.persistNow?.(key)); }
  function readNativeComposerDraft() {
    try {
      const n = (typeof window !== "undefined" ? window.__PI_NATIVE_COMPOSER_CONTEXT__ : null)?.version === 1 ? window.__PI_NATIVE_COMPOSER_CONTEXT__.getSnapshot?.() : null;
      if (!n || !n.key || n.keyRef?.current !== n.key || typeof n.valueRef?.current !== "string" || !validDraftImages(n.imagesRef?.current) || !Array.isArray(n.filesRef?.current) || !n.textarea?.isConnected || n.textarea.closest?.("[data-pi-native-composer-host]") !== n.fieldset || typeof n.handle?.restoreSubmission !== "function") return null;
      return n;
    } catch { return null; }
  }
  function getCurrentDraftKey() { return readNativeComposerDraft()?.key || null; }
  function saveCurrentComposerDraft() { const ctx = readNativeComposerDraft(); return Boolean(isPluginEnabled("composer-draft-cache") && ctx && ctx.handle?.persistDraftNow?.()); }
  function attemptComposerDraftRestore() { return false; }
  function hasPendingComposerDraftRestore() { return false; }
  function restoreComposerDraftIfNeeded() { return false; }
  function syncComposerDraftOnInterval() {}
  function syncComposerDraftSessionContext() { saveCurrentComposerDraft(); }
  function notifySessionChangedForDraft() { saveCurrentComposerDraft(); }
  function stopComposerDraftCache() {}
  window.__PI_ENH_GET_PERSISTED_DRAFT__ = getPersistedDraft; window.__PI_ENH_SAVE_PERSISTED_DRAFT__ = savePersistedDraft;
  window.__PI_ENH_REMOVE_PERSISTED_DRAFT__ = removePersistedDraft; window.__PI_ENH_RESTORE_COMPOSER_DRAFT__ = restoreComposerDraftIfNeeded;
  window.__PI_ENH_GET_CURRENT_DRAFT_KEY__ = getCurrentDraftKey; window.__PI_ENH_NOTIFY_SESSION_CHANGED_FOR_DRAFT__ = notifySessionChangedForDraft;
  window.__PI_ENH_DRAFT_CACHE_VERSION__ = 3; const SESSION_UPLOADS_KEY = "pi-enh-session-uploads";
  let lastComposerSubmissionState = null;
  /* @pi-chunk:secondary-ui:start */
  function getQuickReplySnapshot() {
    if (!isPluginEnabled("quick-action-buttons") || isChatSessionRunning()) return null; const reply = getActiveQuickReply();
    const selection = reply ? currentQuickActionSelection() : null; const sessionId = reply ? getCurrentSessionId() : null;
    return reply && selection && sessionId && selection.assistantEntryId && Number.isSafeInteger(selection.revision) && selection.action?.id === reply.id
      ? { id: reply.id, label: reply.text, message: reply.message, mode: reply.mode, sessionId, assistantEntryId: selection.assistantEntryId, revision: selection.revision }
      : null;
  }
  /* @pi-chunk:secondary-ui:end */
  function getComposerSubmissionState() {
    let hasAnnotations = false;
    try { hasAnnotations = isPluginEnabled("quick-quote") && typeof listAnnotations === "function" && listAnnotations().length > 0; } catch {}
    const textarea = findComposerTextarea();
    const quickReply = textarea && isComposerInputEmpty(textarea) && !composerHasAnySendPayload(textarea) ? getQuickReplySnapshot() : null;
    return { hasAnnotations, hasAttachments: false, hasQuickReply: Boolean(quickReply), quickReply, emptyContinueEnabled: isPluginEnabled("empty-send-continue") };
  }
  function notifyComposerSubmissionStateChange() {
    const state = getComposerSubmissionState();
    const sig = JSON.stringify([state.hasAnnotations, state.hasAttachments, state.hasQuickReply, state.emptyContinueEnabled, state.quickReply]);
    if (lastComposerSubmissionState === sig) return; lastComposerSubmissionState = sig;
    window.dispatchEvent(new Event("pi-enh-composer-submission-state-change"));
  }
  window.__PI_ENH_GET_COMPOSER_SUBMISSION_STATE__ = getComposerSubmissionState; window.__PI_ENH_GET_QUICK_REPLY_IDENTITY__ = getQuickReplySnapshot;
  /* @pi-chunk:secondary-ui:start */
  const TEXT_FILE_EXTS = new Set(["js","jsx","mjs","cjs","ts","tsx","py","pyw","rs","go","java","c","cpp","cxx","cc","h","hpp","hxx","cs","php","rb","swift","kt","kts","scala","clj","cljs","ex","exs","erl","hrl","lua","pl","pm","sh","bash","zsh","fish","bat","cmd","ps1","psm1","vbs","awk","sed","html","htm","xhtml","vue","svelte","astro","css","scss","sass","less","styl","json","jsonl","jsonc","yaml","yml","toml","ini","conf","config","cfg","env","xml","svg","sql","graphql","gql","prisma","md","markdown","mdx","txt","log","rtf","tex","diff","patch","csv","tsv","dockerfile","makefile","gemfile","pipfile","procfile"]);
  const VIDEO_FILE_EXTS = new Set(["mp4","m4v","mov","webm","mkv","avi","flv","wmv","3gp","ogv","mpeg","mpg","m2ts","mts"]);
  function isVideoFile(fileOrName, mimeType) {
    const mime = typeof mimeType === "string" ? mimeType.trim().toLowerCase() : String(fileOrName?.type || "").trim().toLowerCase();
    if (mime.startsWith("video/")) return true;
    const ext = String(typeof fileOrName === "string" ? fileOrName : (fileOrName?.name || "")).trim().toLowerCase().split(/[?#]/)[0].split(/[\/]/).pop()?.split(".").pop() || "";
    return Boolean(ext && VIDEO_FILE_EXTS.has(ext));
  }
  function isTextFile(file) {
    if (!file || String(file.type || "").toLowerCase().startsWith("video/")) return false; const base = String(file.name || "").trim().toLowerCase().split(/[\/]/).pop() || "";
    if (base === "dockerfile" || base.startsWith("dockerfile.") || base === "makefile" || base === "gnumakefile" || base.startsWith(".env") || base.startsWith(".git") || base === "license" || base === "cname") return true;
    const ext = base.includes(".") ? base.split(".").pop() : ""; if (ext && VIDEO_FILE_EXTS.has(ext)) return false;
    return Boolean((ext && TEXT_FILE_EXTS.has(ext)) || (file.type && (file.type.startsWith("text/") || ["application/json","application/javascript","application/xml","image/svg+xml"].includes(file.type))));
  }
  function getLanguageForFilename(filename) {
    const ext = String(filename || "").toLowerCase().split(".").pop() || "";
    return ({ js:"javascript",mjs:"javascript",cjs:"javascript",jsx:"jsx",ts:"typescript",tsx:"tsx",py:"python",rs:"rust",go:"go",java:"java",c:"c",cpp:"cpp",h:"c",cs:"csharp",php:"php",rb:"ruby",swift:"swift",kt:"kotlin",sh:"bash",bash:"bash",zsh:"bash",ps1:"powershell",html:"html",htm:"html",css:"css",scss:"scss",json:"json",yaml:"yaml",yml:"yaml",toml:"toml",xml:"xml",svg:"xml",sql:"sql",md:"markdown",markdown:"markdown",csv:"csv" })[ext] || "text";
  }
  function formatTextFileSnippet(filename, content) { return `### \`${filename}\`
\`\`\`${getLanguageForFilename(filename)}
${content}
\`\`\``; }
  function getEffectiveComposerCwdSyncOrEmpty() { return typeof window !== "undefined" && typeof window.__PI_ENH_GET_ACTIVE_CWD__ === "function" ? String(window.__PI_ENH_GET_ACTIVE_CWD__() || "").trim() : ""; }
  async function getEffectiveComposerCwd() { return getEffectiveComposerCwdSyncOrEmpty(); }
  function cleanupSessionUploadedFiles(sessionId) {
    if (!sessionId) return;
    try { const store = JSON.parse(localStorage.getItem(SESSION_UPLOADS_KEY) || "{}"); if (store[sessionId]) { delete store[sessionId]; localStorage.setItem(SESSION_UPLOADS_KEY, JSON.stringify(store)); } } catch {}
  }
  /* @pi-chunk:secondary-ui:end */
  function removeComposerFilePaste() {}
  function syncComposerFilePaste() {}
  // 3.55 Image Zoom / Model Switch / Queue / Markdown Compat
  activeZoomDialog = null;
  /* @pi-chunk:secondary-ui:start */
  const HISTORY_IMAGE_MAX_BYTES = 10 * 1024 * 1024; const HISTORY_IMAGE_FAST_PATH_MAX_BYTES = 1024 * 1024;
  function isNativeImagePreviewTrigger(el) { return Boolean(el?.tagName?.toLowerCase() === "button" && el.getAttribute?.("data-pi-native-image-owner") === "true"); }
  function unwrapNativeImagePreviewTarget(el) { return el?.tagName?.toLowerCase() === "button" && isNativeImagePreviewTrigger(el) ? (el.querySelector?.("img") || el) : el; }
  function isComposerAttachmentImage(el) {
    if (!el || el.tagName?.toLowerCase() !== "img") return false; let p = el.parentElement;
    while (p) {
      const tag = p.tagName?.toLowerCase() || "", cls = typeof p.className === "string" ? p.className : "";
      if (tag === "dialog" || tag === "pre" || tag === "code" || (tag === "button" && (p !== el.parentElement || !isNativeImagePreviewTrigger(p)))) return false;
      if (cls.includes("chat-message") || cls.includes("markdown-body") || p.hasAttribute?.("data-message-role") || p.hasAttribute?.("data-entry-id")) return false;
      p = p.parentElement;
    }
    return Boolean(el.closest?.("form, [data-pi-native-composer-host], .chat-input-container"));
  }
  function replaceComposerImageState(ctx, index, expectedImage, replacement) {
    const images = ctx?.imagesRef?.current;
    if (!Array.isArray(images) || !Number.isInteger(index) || index < 0 || index >= images.length || images[index] !== expectedImage || !validDraftImages([replacement])) return false;
    return Boolean(ctx?.handle?.replaceAttachedImage?.(index, expectedImage, replacement));
  }
  function historyImageBase64ByteLength(data) {
    if (typeof data !== "string" || !data || data.length % 4 !== 0) return null; return (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  }
  function parseHistoryImageDataUrl(source) {
    if (typeof source !== "string" || source.slice(0, 5).toLowerCase() !== "data:") return null; const comma = source.indexOf(",");
    if (comma < 0) return null; const header = source.slice(5, comma), idx = header.toLowerCase().lastIndexOf(";base64");
    if (idx < 0 || idx !== header.length - 7) return null; const mimeType = header.slice(0, idx).split(";")[0].trim().toLowerCase();
    if (!mimeType.startsWith("image/")) return null; const data = source.slice(comma + 1), byteLength = historyImageBase64ByteLength(data);
    return byteLength === null ? null : { data, mimeType, byteLength };
  }
  function appendComposerImageState(ctx, image) {
    const images = ctx?.imagesRef?.current, byteLength = historyImageBase64ByteLength(image?.data);
    if (!Array.isArray(images) || images.length >= 10 || ctx.keyRef?.current !== ctx.key || ctx.pendingRef?.current > 0 || byteLength === null || byteLength > HISTORY_IMAGE_MAX_BYTES) return false;
    return Boolean(ctx?.handle?.appendAttachedImage?.(image));
  }
  function readBlobAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader(); r.onload = () => typeof r.result === "string" ? resolve(r.result) : reject(new Error("图片读取失败"));
      r.onerror = () => reject(r.error || new Error("图片读取失败")); r.onabort = () => reject(new Error("图片读取已取消")); r.readAsDataURL(blob);
    });
  }
  let imageEditorOpenGeneration = 0;
  let imageEditorFactory = null; let imageEditorOpen = null;
  function openComposerImageZoomModal(src, alt = "图片预览", editContext = null, galleryContext = null, options = null) {
    if (!src || isDisposed) return;
    const generation = ++imageEditorOpenGeneration;
    const apply = factory => {
      if (isDisposed || generation !== imageEditorOpenGeneration) return;
      if (imageEditorFactory !== factory) {
        imageEditorFactory = factory;
        imageEditorOpen = factory.create({
          HISTORY_IMAGE_FAST_PATH_MAX_BYTES, HISTORY_IMAGE_MAX_BYTES, appendComposerImageState, closeComposerImageZoomModal,
          isMobileEnvironment, parseHistoryImageDataUrl, readBlobAsDataUrl, readNativeComposerDraft, replaceComposerImageState, showToast,
          get activeZoomDialog() { return activeZoomDialog; }, set activeZoomDialog(v) { activeZoomDialog = v; },
        });
      }
      imageEditorOpen(src, alt, editContext, galleryContext, options);
    }; const stamp = window.__PI_OPTIONAL_LOADED_ASSETS__?.get("image-editor");
    if (stamp?.value === imageEditorFactory && imageEditorOpen) { apply(imageEditorFactory); return; }
    if (typeof window.__PI_ENH_LOAD_OPTIONAL__ !== "function") { showToast("图片编辑组件暂时不可用，请刷新后重试", "error"); return; }
    const cancelPending = event => { if (event.key !== "Escape" || event.isComposing || generation !== imageEditorOpenGeneration) return; event.preventDefault(); event.stopPropagation(); closeComposerImageZoomModal(); };
    document.addEventListener("keydown", cancelPending, true);
    window.__PI_ENH_LOAD_OPTIONAL__("image-editor").then(apply).catch(() => { if (!isDisposed && generation === imageEditorOpenGeneration) showToast("图片编辑组件加载失败，请重试", "error"); }).finally(() => document.removeEventListener("keydown", cancelPending, true));
  }
  function closeComposerImageZoomModal() {
    imageEditorOpenGeneration += 1;
    if (activeZoomDialog) {
      if (typeof activeZoomDialog.__piEnhCleanup === "function") activeZoomDialog.__piEnhCleanup();
      else { try { if (activeZoomDialog.open) activeZoomDialog.close?.(); activeZoomDialog.remove?.(); } catch {} activeZoomDialog = null; }
    }
    if (document.body.style?.overflow === "hidden") document.body.style.overflow = "";
  }
  function findComposerImageContainer(textarea) {
    return textarea?.closest?.("[data-pi-native-composer-host]")?.querySelector('div[style*="flex-wrap"], div[style*="flexWrap"]') || null;
  }
  function syncComposerImageZoom() {
    if (!isPluginEnabled("composer-image-zoom")) return; const textarea = findComposerTextarea(); if (!textarea) return;
    const container = findComposerImageContainer(textarea); if (!container) return;
    for (const img of container.querySelectorAll ? container.querySelectorAll("img") : []) {
      if (img.closest?.('button[data-pi-native-image-owner="true"]')) continue;
      if (isComposerAttachmentImage(img)) { img.classList?.add("pi-enh-composer-zoomable-img"); if (!img.hasAttribute?.("title") || !img.getAttribute("title")) img.setAttribute?.("title", "点击放大预览"); }
    }
  }
  function removeComposerImageZoom() {
    closeComposerImageZoomModal();
    for (const img of document.querySelectorAll?.(".pi-enh-composer-zoomable-img") || []) { img.classList?.remove("pi-enh-composer-zoomable-img"); if (img.getAttribute?.("title") === "点击放大预览") img.removeAttribute("title"); }
  }
  function handleComposerImageMouseOver(event) {
    if (!isPluginEnabled("composer-image-zoom")) return; const rawTarget = event.target, btn = rawTarget?.closest?.("button");
    if (!rawTarget || (btn && !isNativeImagePreviewTrigger(btn)) || btn?.getAttribute("data-pi-native-image-owner") === "true") return;
    const target = unwrapNativeImagePreviewTarget(rawTarget);
    if (isComposerAttachmentImage(target)) { target.classList?.add("pi-enh-composer-zoomable-img"); if (!target.hasAttribute?.("title") || !target.getAttribute("title")) target.setAttribute?.("title", "点击放大预览"); }
  }
  addManagedListener(document, "mouseover", handleComposerImageMouseOver, true); window.__PI_ENH_IS_COMPOSER_IMAGE__ = isComposerAttachmentImage;
  window.__PI_ENH_IS_NATIVE_IMAGE_PREVIEW_TRIGGER__ = isNativeImagePreviewTrigger; window.__PI_ENH_REPLACE_COMPOSER_IMAGE_STATE__ = replaceComposerImageState;
  window.__PI_ENH_IS_IMAGE_ZOOM_ACTIVE__ = () => Boolean(activeZoomDialog && activeZoomDialog.open); window.__PI_ENH_OPEN_IMAGE_ZOOM__ = openComposerImageZoomModal;
  window.__PI_ENH_CLOSE_IMAGE_ZOOM__ = closeComposerImageZoomModal; window.__PI_ENH_SYNC_COMPOSER_IMAGE_ZOOM__ = syncComposerImageZoom;
  window.__PI_ENH_REMOVE_COMPOSER_IMAGE_ZOOM__ = removeComposerImageZoom;
  /* @pi-chunk:secondary-ui:end */
  function syncStreamingThinkingGuard() { document.documentElement.classList.remove("pi-enh-streaming-thinking-guard-active"); }
  const RUNNING_MODEL_SWITCH_MARKER = "data-pi-enh-running-model-switch";
  function isComposerTaskRunning() {
    const fs = document.querySelector("[data-pi-native-composer-host]");
    return Boolean(fs && Array.from(fs.querySelectorAll("button")).some((b) => { const t = String(b.textContent || "").trim().toLowerCase(), a = String(b.getAttribute("title") || b.getAttribute("aria-label") || "").trim().toLowerCase(); return t === "停止" || t === "stop" || a.includes("停止") || a.includes("stop"); }));
  }
  function findComposerModelSelectorButton() { return document.querySelector('.model-selector button[aria-haspopup="listbox"], .model-selector > button'); }
  function restoreRunningModelSwitch() { const b = findComposerModelSelectorButton(); if (b && !b.closest?.('[data-pi-native-model-selector="true"]')) b.removeAttribute(RUNNING_MODEL_SWITCH_MARKER); }
  function syncRunningModelSwitch() {
    const b = findComposerModelSelectorButton(); if (!b || b.closest?.('[data-pi-native-model-selector="true"]')) return;
    if (!isPluginEnabled("running-model-switch") || !isComposerTaskRunning()) b.removeAttribute(RUNNING_MODEL_SWITCH_MARKER);
    else b.setAttribute(RUNNING_MODEL_SWITCH_MARKER, "true");
  }
  function guardModelSelectorDuringStreaming(event) {
    if (document.querySelector('[data-pi-native-model-menu="true"]') || !document.querySelector('div[role="listbox"]')) return;
    if (event.target && !event.target.isConnected) event.stopPropagation();
  }
  addManagedListener(document, "mousedown", guardModelSelectorDuringStreaming, true); addManagedListener(document, "pointerdown", guardModelSelectorDuringStreaming, true);
  window.__PI_ENH_SYNC_RUNNING_MODEL_SWITCH__ = syncRunningModelSwitch; window.__PI_ENH_RESTORE_RUNNING_MODEL_SWITCH__ = restoreRunningModelSwitch;
  /* @pi-chunk:secondary-ui:start */
  const queuedMessageDetailCache = new Map(), queuedMessageDetailInFlight = new Map();
  let currentQueueDetailCacheBytes = 0, queueDetailCacheGeneration = 0, queueAttachmentRevision = 0;
  function clearQueueDetailCache() { queueDetailCacheGeneration++; queuedMessageDetailCache.clear(); queuedMessageDetailInFlight.clear(); currentQueueDetailCacheBytes = 0; }
  function recordCapturedSubmissionAttachment() {}
  function removeComposerQueuePanel() { clearQueueDetailCache(); composerQueuePanel = null; }
  function syncComposerQueuePanel() {}
  async function fetchQueuedMessageDetail(sessionId, token) {
    const sid = getEffectiveQueueSessionId(sessionId); if (isDisposed || !sid || !token) return null;
    try { const res = await window.fetch(`/api/agent/${encodeURIComponent(sid)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "get_queued_message", token }) }); const j = await res.json(); return res.ok && j.success && j.data ? j.data : null; } catch { return null; }
  }
  activeCleanups.push(() => removeComposerQueuePanel());
  /* @pi-chunk:secondary-ui:end */
  function syncComposerToolButtons() {}
  /* @pi-chunk:secondary-ui:start */
  let activeComposerFormatTextarea = null, composerFormatTextareaCleanup = null;
  function syncComposerMarkdownFormat() {
    if (!isPluginEnabled("composer-markdown-format")) { removeComposerMarkdownFormat(); return; }
    const textarea = findComposerTextarea();
    if (!textarea || textarea.tagName !== "TEXTAREA" || textarea.closest?.('[data-pi-native-composer-host="true"]')) { removeComposerMarkdownFormat(); return; }
    if (activeComposerFormatTextarea !== textarea) { composerFormatTextareaCleanup?.(); composerFormatTextareaCleanup = null; activeComposerFormatTextarea = textarea; }
    if (composerFormatTextareaCleanup) return; const noop = () => {};
    for (const ev of ["paste", "keydown", "input", "compositionstart", "compositionend"]) textarea.addEventListener(ev, noop, ev === "paste");
    composerFormatTextareaCleanup = () => { for (const ev of ["paste", "keydown", "input", "compositionstart", "compositionend"]) textarea.removeEventListener(ev, noop, ev === "paste"); };
  }
  function removeComposerMarkdownFormat() { composerFormatTextareaCleanup?.(); composerFormatTextareaCleanup = null; activeComposerFormatTextarea = null; }
  window.__PI_ENH_SYNC_COMPOSER_MARKDOWN_FORMAT__ = syncComposerMarkdownFormat; window.__PI_ENH_REMOVE_COMPOSER_MARKDOWN_FORMAT__ = removeComposerMarkdownFormat;
  activeCleanups.push(removeComposerMarkdownFormat);
  /* @pi-chunk:secondary-ui:end */
  function syncComposerCleanPlaceholder() {}
  function removeComposerCleanPlaceholder() {}
  window.__PI_ENH_SYNC_COMPOSER_CLEAN_PLACEHOLDER__ = syncComposerCleanPlaceholder; window.__PI_ENH_REMOVE_COMPOSER_CLEAN_PLACEHOLDER__ = removeComposerCleanPlaceholder;
  // 3.55.3 Composer Modes & Status Text
  let composerAddMenuEl = null, composerAddMenuContext = null;
  const nativeComposerModeStore = window.__PI_NATIVE_COMPOSER_MODE_STORE__ || null; composerModesStateMap = nativeComposerModeStore?.states || new Map();
  let composerModeSwitching = false, isGoalActionRunning = false, composerModeFetchToken = 0; pendingNewComposerMode = null;
  pendingComposerNavOverride = null; lastTrackedModeUrlSessionId = undefined; lastTrackedModeNativeDraftKey = undefined; syntheticUrlSessionForNewDraft = null;
  function parseExtensionStatus(data, key) {
    const statuses = data?.extensionStatuses || data?.data?.extensionStatuses; if (!statuses) return null;
    const item = Array.isArray(statuses) ? statuses.find((s) => s && (s.key === key || s.id === key)) : null;
    const text = Array.isArray(statuses) ? (item?.text ?? item?.value ?? null) : (typeof statuses === "object" ? statuses[key] ?? null : null); if (!text) return null;
    if (typeof text === "object") return text;
    try { return JSON.parse(text); } catch { return null; }
  }
  function readComposerNativeDraftKey() { return readNativeComposerDraft()?.key || null; }
  function isNewSessionWelcomeDomVisible() {
    try {
      const r = document.querySelector?.('img[data-pi-brand-logo], img[src*="apple-touch-icon"]')?.getBoundingClientRect?.();
      return Boolean(r && r.width > 0 && r.height > 0 && !(document.querySelectorAll?.('div[data-message-role], [data-entry-id]')?.length));
    } catch { return false; }
  }
  function getEffectiveComposerSessionId() {
    const urlSid = typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null, draftKey = readComposerNativeDraftKey();
    const urlChanged = lastTrackedModeUrlSessionId !== undefined && urlSid !== lastTrackedModeUrlSessionId;
    const draftChanged = lastTrackedModeNativeDraftKey !== undefined && draftKey !== lastTrackedModeNativeDraftKey;
    if (draftChanged && draftKey && syntheticUrlSessionForNewDraft?.whileDraftKey !== draftKey) syntheticUrlSessionForNewDraft = null;
    if (urlChanged) syntheticUrlSessionForNewDraft = (urlSid && draftKey?.startsWith("new:") && !draftChanged) ? { sessionId: urlSid, whileDraftKey: draftKey } : (!urlSid ? null : syntheticUrlSessionForNewDraft);
    lastTrackedModeUrlSessionId = urlSid; lastTrackedModeNativeDraftKey = draftKey;
    if (pendingComposerNavOverride) {
      if (Date.now() < pendingComposerNavOverride.until) {
        if (pendingComposerNavOverride.mode === "new") { if (!urlSid) { pendingComposerNavOverride = null; return null; } if (urlSid === pendingComposerNavOverride.fromUrlSessionId) return null; pendingComposerNavOverride = null; }
        else if (pendingComposerNavOverride.mode === "session") { const t = pendingComposerNavOverride.sessionId || null; if (t && urlSid === t) pendingComposerNavOverride = null; else if (t) return t; }
      } else pendingComposerNavOverride = null;
    }
    if (syntheticUrlSessionForNewDraft && draftKey === syntheticUrlSessionForNewDraft.whileDraftKey) return syntheticUrlSessionForNewDraft.sessionId;
    if (draftKey) return draftKey.startsWith("new:") ? null : draftKey; return isNewSessionWelcomeDomVisible() ? null : urlSid;
  }
  function getSessionComposerMode(sessionId) { return !sessionId ? (pendingNewComposerMode?.mode || "normal") : (composerModesStateMap.get(sessionId)?.mode || "normal"); }
  function getComposerGoalState(sessionId = getEffectiveComposerSessionId()) {
    if (typeof nativeComposerModeStore !== "undefined" && nativeComposerModeStore) return nativeComposerModeStore.getGoal(sessionId);
    const state = sessionId ? composerModesStateMap.get(sessionId) : null; const nativeGoal = state?.goalKnown === true && state?.goalIdentity;
    const goal = state?.mode === "goal" || nativeGoal ? String(state.goal || "").trim() : ""; if (!sessionId || !goal) return null;
    const paused = Boolean(state.paused), pausePending = Boolean(state.pausePending);
    const nativeStatus = nativeGoal && ["active", "paused", "idle", "blocked", "usageLimited", "budgetLimited", "complete"].includes(state.goalStatus) ? state.goalStatus : null;
    const statusKey = nativeStatus || (pausePending ? "pending" : paused ? "paused" : "active");
    const action = nativeStatus ? (nativeStatus === "paused" ? "resume" : ["active", "blocked", "usageLimited", "budgetLimited"].includes(nativeStatus) ? "pause" : null) : (paused || pausePending ? "resume" : "pause");
    return { sessionId, mode: "goal", goal: String(state.goal), paused, pausePending, goalElapsedMs: typeof state.goalElapsedMs === "number" ? state.goalElapsedMs : null, goalActiveSinceMs: typeof state.goalActiveSinceMs === "number" ? state.goalActiveSinceMs : null, statusKey, action };
  }
  function dispatchComposerModeChange(sessionId = getEffectiveComposerSessionId()) {
    try { window.dispatchEvent(new CustomEvent("pi-enh-composer-mode-change", { detail: { sessionId: sessionId || null, mode: getSessionComposerMode(sessionId), goal: getComposerGoalState(sessionId) } })); } catch {}
  }
  /* @pi-chunk:secondary-ui:start */
  const SVG_GOAL_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><use href="/icons/composer-mode-icons.svg#goal"></use></svg>`;
  const SVG_PLAN_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><use href="/icons/composer-mode-icons.svg#plan"></use></svg>`;
  function closeComposerAddMenu() { composerAddMenuEl = null; composerAddMenuContext = null; }
  function positionComposerAddMenu() {}
  function openComposerAddMenu(card) {
    if (!card || !document?.createElement) return;
    const goalItem = document.createElement("button"), planItem = document.createElement("button");
    goalItem.title = "设置要持续追求的目标"; goalItem.innerHTML = SVG_GOAL_ICON;
    planItem.title = "开启计划模式；快捷键 Shift+Tab"; planItem.innerHTML = SVG_PLAN_ICON;
    composerAddMenuEl = card;
  }
  /* @pi-chunk:secondary-ui:end */
  async function requestSwitchComposerMode(targetMode, targetSessionId) {
    if (!["normal", "plan", "goal"].includes(targetMode)) return false; findComposerTextarea()?.focus();
    const sessionId = targetSessionId || getEffectiveComposerSessionId();
    if (!sessionId) { pendingNewComposerMode = targetMode === "normal" ? null : { mode: targetMode, project: getCurrentProjectStatusKey() }; syncComposerModes(); findComposerTextarea()?.focus(); return true; }
    if (composerModeSwitching) return false; composerModeSwitching = true;
    const modeStore = typeof nativeComposerModeStore === "undefined" ? null : nativeComposerModeStore; const modeWrite = modeStore?.beginWrite(sessionId);
    let refreshMode = Boolean(modeWrite);
    try {
      composerModeFetchToken++;
      const res = await window.fetch(`/api/agent/${encodeURIComponent(sessionId)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "set_composer_mode", mode: targetMode }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.success !== true) { showToast(data?.error || "模式切换失败，请检查网络后重试", null, 3000); return false; }
      const parsed = parseExtensionStatus(data, "composer-modes"), realMode = parsed?.mode;
      if (parsed?.version !== 1 || data?.success === false || realMode !== targetMode) { showToast(`模式切换未生效（当前仍为 ${realMode}），可能状态忙碌或参数受限`, null, 3000); return false; }
      composerModeFetchToken++;
      const updated = { ...parsed, mode: realMode, goal: parsed?.goal, goalKnown: parsed?.goalKnown, goalIdentity: parsed?.goalIdentity, goalStatus: parsed?.goalStatus, pausePending: Boolean(parsed?.pausePending), paused: Boolean(parsed?.paused) };
      if (typeof parsed?.goalElapsedMs === "number") updated.goalElapsedMs = parsed.goalElapsedMs;
      if (typeof parsed?.goalActiveSinceMs === "number") updated.goalActiveSinceMs = parsed.goalActiveSinceMs;
      if (modeStore && modeWrite) refreshMode = !modeStore.finishWrite(modeWrite, updated); else composerModesStateMap.set(sessionId, updated);
      syncComposerModes(); syncComposerGoalBar(); return true;
    } catch { showToast("切换模式发生异常，请检查网络", null, 3000); return false; }
    finally {
      if (modeStore && modeWrite) modeStore.cancelWrite(modeWrite); composerModeSwitching = false;
      if (refreshMode) modeStore.whenWritesSettled(sessionId, () => { if (getEffectiveComposerSessionId() === sessionId) void querySessionModeState(sessionId); });
    }
  }
  async function querySessionModeState(sessionId) {
    if (!sessionId) return; const token = ++composerModeFetchToken;
    const store = typeof nativeComposerModeStore === "undefined" ? null : nativeComposerModeStore; const modeRead = store?.beginRead(sessionId);
    try {
      const res = await window.fetch(`/api/agent/${encodeURIComponent(sessionId)}`, { method: "GET", cache: "no-store", ...(store ? { headers: { "X-Pi-Native-State": "1" } } : {}) });
      if ((!store && token !== composerModeFetchToken) || getEffectiveComposerSessionId() !== sessionId || !res.ok) return; const data = await res.json().catch(() => null);
      if ((!store && token !== composerModeFetchToken) || getEffectiveComposerSessionId() !== sessionId) return; if (data && data.running === false && !data.state) return;
      const stateObj = data?.state || (data && typeof data === "object" && "extensionStatuses" in data ? data : null);
      const parsed = parseExtensionStatus(stateObj || data, "composer-modes");
      if (parsed?.mode) {
        const updated = { ...parsed, mode: parsed.mode, goal: parsed.goal, goalKnown: parsed.goalKnown, goalIdentity: parsed.goalIdentity, goalStatus: parsed.goalStatus, pausePending: Boolean(parsed.pausePending), paused: Boolean(parsed.paused) };
        if (typeof parsed.goalElapsedMs === "number") updated.goalElapsedMs = parsed.goalElapsedMs;
        if (typeof parsed.goalActiveSinceMs === "number") updated.goalActiveSinceMs = parsed.goalActiveSinceMs;
        if (store && modeRead) { if (!store.commitRead(modeRead, updated)) return; }
        else composerModesStateMap.set(sessionId, updated); syncComposerModes(); syncComposerGoalBar();
      } else if (!store && stateObj && Array.isArray(stateObj.extensionStatuses)) {
        composerModesStateMap.set(sessionId, { mode: "normal" }); syncComposerModes(); syncComposerGoalBar();
      }
    } catch {}
  }
  // ==========================================
  /* @pi-chunk:secondary-ui:start */
  const ALLOWED_COMPOSER_MODE_KEYS = new Set(["version","mode","goal","toolsBeforePlan","pausePending","paused","goalElapsedMs","goalActiveSinceMs"]);
  const composerModesTextNodeMap = new Map(), composerModesAttrMap = new Map();
  function extractTopLevelJsonBlocks(text) {
    if (!text || typeof text !== "string") return []; const blocks = []; let inString = false, escape = false, depth = 0, startIndex = -1;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inString) { if (escape) escape = false; else if (ch === "\\") escape = true; else if (ch === '"') inString = false; continue; }
      if (ch === '"') { inString = true; continue; }
      if (ch === "{") { if (depth === 0) startIndex = i; depth++; }
      else if (ch === "}" && depth > 0 && --depth === 0 && startIndex !== -1) { blocks.push({ start: startIndex, end: i + 1, raw: text.slice(startIndex, i + 1) }); startIndex = -1; }
    }
    return blocks;
  }
  function sanitizeGoalInlineText(text) {
    if (!text || typeof text !== "string") return "";
    return text.trim().replace(/\\n/g, "\n").replace(/^[ \t]*>[ \t]*/gm, "").replace(/^[ \t]*&gt;[ \t]*/gm, "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1").replace(/__([^_]+)__/g, "$1").replace(/_([^_]+)_/g, "$1").replace(/~~([^~]+)~~/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/^[ \t]*#{1,6}[ \t]+/gm, "").replace(/\r?\n+/g, " ").replace(/[ \t]+(?:>|&gt;)[ \t]*/g, " ").replace(/\s{2,}/g, " ").trim();
  }
  function cleanupStatusText(text) {
    return !text || typeof text !== "string" ? "" : text.trim().replace(/([|·•,])\s*(?:[|·•,]\s*)+/g, "$1 ").replace(/^[\s|·•,]+/, "").replace(/[\s|·•,]+$/, "").replace(/\s{2,}/g, " ").trim();
  }
  function formatComposerModesStatusText(rawText, options = {}) {
    if (!rawText || typeof rawText !== "string") return ""; const blocks = extractTopLevelJsonBlocks(rawText);
    if (!blocks.length) return rawText; let matched = false, result = rawText;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i]; let p = null; try { p = JSON.parse(b.raw); } catch { continue; }
      if (!p || typeof p !== "object" || Array.isArray(p) || p.version !== 1 || !["normal","plan","goal"].includes(p.mode) || Object.keys(p).some((k) => !ALLOWED_COMPOSER_MODE_KEYS.has(k))) continue;
      matched = true;
      const rep = (options.hideAll || options.stripForBadge) ? "" : p.mode === "normal" ? (options.normalLabel ?? "") : p.mode === "plan" ? (options.planLabel ?? "计划模式") : (p.goal && typeof p.goal === "string" && p.goal.trim() ? (options.goalPrefix ? `${options.goalPrefix}${sanitizeGoalInlineText(p.goal)}` : `目标: ${sanitizeGoalInlineText(p.goal)}`) : (options.goalLabel ?? "目标模式"));
      result = result.slice(0, b.start) + rep + result.slice(b.end);
    }
    return matched ? cleanupStatusText(result) : rawText;
  }
  function clearGoalTimer() {}
  function removeComposerGoalBar() { dispatchComposerModeChange(); }
  async function handleComposerGoalAction(action, targetSessionId) {
    if (isGoalActionRunning) return false;
    const sid = targetSessionId || (typeof getEffectiveComposerSessionId === "function" ? getEffectiveComposerSessionId() : getCurrentSessionId()); if (!sid) return false;
    const nativeState = composerModesStateMap.get(sid); const store = typeof nativeComposerModeStore === "undefined" ? null : nativeComposerModeStore;
    if (typeof nativeState?.goalKnown === "boolean") {
      const id = nativeState.goalIdentity, norm = action === "remove" || action === "clear" ? "delete" : action;
      if (nativeState.goalKnown !== true || !id || !["pause","resume","delete"].includes(norm) || !id.objective || id.objective !== String(nativeState.goal || "").trim() || id.createdAt == null || !nativeState.goalStatus) { showToast("目标状态尚未确认，请刷新后重试", null, 3000); return false; }
      isGoalActionRunning = true; composerModeFetchToken++; const write = store?.beginWrite(sid); let refresh = Boolean(write);
      try {
        const res = await window.fetch(`/api/agent/${encodeURIComponent(sid)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "composer_goal_action", action: norm, expected: { ...id, goalStatus: nativeState.goalStatus } }) });
        const data = await res.json().catch(() => null), parsed = parseExtensionStatus(data, "composer-modes"), exp = norm === "pause" ? "paused" : "active";
        const ok = parsed?.version === 1 && parsed.goalKnown === true && (norm === "delete" ? !parsed.goal && !parsed.goalIdentity : parsed.goalIdentity?.objective === id.objective && parsed.goalIdentity?.createdAt === id.createdAt && parsed.goalStatus === exp);
        if (!res.ok || data?.success !== true || !ok) { showToast(data?.error || "目标操作尚未确认，请刷新状态", null, 3000); return false; }
        composerModeFetchToken++; if (store && write) refresh = !store.finishWrite(write, parsed); else composerModesStateMap.set(sid, { ...parsed });
        syncComposerModes(); syncComposerGoalBar(); syncComposerModesBottomStatus(); if (norm === "delete") showToast("已删除当前目标", null, 2000);
        return true;
      } catch { showToast("目标操作结果未知，请刷新状态后确认", null, 3000); return false; }
      finally { if (store && write) store.cancelWrite(write); isGoalActionRunning = false; if (refresh) store.whenWritesSettled(sid, () => { if (getEffectiveComposerSessionId() === sid) void querySessionModeState(sid); }); }
    }
    if (action === "delete" || action === "clear" || action === "remove") {
      isGoalActionRunning = true;
      try { const ok = await requestSwitchComposerMode("normal", sid); if (ok) showToast("已删除当前目标", null, 2000); return ok; } catch { return false; } finally { isGoalActionRunning = false; }
    }
    isGoalActionRunning = true; let write = null, refresh = false;
    try {
      const post = (body) => window.fetch(`/api/agent/${encodeURIComponent(sid)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const cmdRes = await post({ type: "get_commands" }), cmdData = cmdRes.ok ? await cmdRes.json().catch(() => null) : null, cmds = cmdData?.data?.commands || cmdData?.commands || [];
      if (!cmdRes.ok || cmdData?.success === false || !Array.isArray(cmds) || !cmds.some((c) => c?.name === "composer-goal" || c?.name === "/composer-goal")) { showToast("目标控制命令不可用或获取失败，已拒绝发送", null, 3000); return false; }
      write = store?.beginWrite(sid); refresh = Boolean(write);
      const pRes = await post({ type: "prompt", message: `/composer-goal ${action}` }), pData = pRes.ok ? await pRes.json().catch(() => null) : null;
      if (!pRes.ok || pData?.success === false) { showToast("目标控制请求失败，请稍后重试", null, 2500); return false; }
      const sRes = await post({ type: "get_state" }), sData = sRes.ok ? await sRes.json().catch(() => null) : null, parsed = parseExtensionStatus(sData, "composer-modes");
      if (!sRes.ok || !parsed || parsed.version !== 1 || parsed.mode !== "goal" || sData?.success === false) { showToast("回读状态异常或目标模式已改变，操作未确认", null, 3000); return false; }
      const newPending = Boolean(parsed.pausePending), newPaused = Boolean(parsed.paused);
      if ((action === "pause" && !newPending && !newPaused) || (action === "resume" && (newPending || newPaused))) { showToast("目标状态变更未生效，请重试", null, 3000); return false; }
      const prev = composerModesStateMap.get(sid) || {}, updated = { ...prev, ...parsed, mode: parsed.mode || "goal", goal: parsed.goal || prev.goal, pausePending: newPending, paused: newPaused };
      if (typeof parsed.goalElapsedMs === "number") updated.goalElapsedMs = parsed.goalElapsedMs;
      if (typeof parsed.goalActiveSinceMs === "number") updated.goalActiveSinceMs = parsed.goalActiveSinceMs; else delete updated.goalActiveSinceMs;
      if (store && write) refresh = !store.finishWrite(write, updated); else composerModesStateMap.set(sid, updated); syncComposerGoalBar(); syncComposerModesBottomStatus();
      return true;
    } catch { showToast("操作发生异常，请检查网络", null, 3000); return false; }
    finally { if (store && write) store.cancelWrite(write); isGoalActionRunning = false; if (refresh) store.whenWritesSettled(sid, () => { if (getEffectiveComposerSessionId() === sid) void querySessionModeState(sid); }); }
  }
  function ensureGoalDeleteButton() {}
  function syncComposerGoalBar() { dispatchComposerModeChange(); }
  let isCleaningComposerModesStatus = false;
  function syncComposerModesBottomStatus() {
    if (!isPluginEnabled("composer-modes")) { restoreComposerModesBottomStatus(); return; }
    if (isCleaningComposerModesStatus) return; isCleaningComposerModesStatus = true;
    try {
      ensureComposerModesStatusObserver(); const lines = document.querySelectorAll('.extension-status-line[role="status"], .extension-status-line');
      const roots = lines.length > 0 ? Array.from(lines) : Array.from(document.querySelectorAll('.extension-status-text'));
      for (const root of roots) {
        if (!root.isConnected || root.closest?.('[data-pi-native-composer-status-owner="true"]')) continue;
        const walker = typeof document.createTreeWalker === "function" ? document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null) : null;
        if (walker) {
          let node;
          while ((node = walker.nextNode())) {
            const val = node.nodeValue || ""; if (!val.trim()) continue; const formatted = formatComposerModesStatusText(val, { hideAll: true });
            if (formatted !== val) { composerModesTextNodeMap.set(node, { raw: val, formatted }); node.nodeValue = formatted; }
          }
        }
        for (const el of [root, ...(typeof root.querySelectorAll === "function" ? Array.from(root.querySelectorAll("[title], [aria-label]")) : [])]) {
          if (!el.isConnected) continue; let map = composerModesAttrMap.get(el);
          for (const attr of ["title", "aria-label"]) {
            if (!el.hasAttribute(attr)) continue; const raw = el.getAttribute(attr) || "", formatted = formatComposerModesStatusText(raw);
            if (formatted !== raw) { if (!map) { map = new Map(); composerModesAttrMap.set(el, map); } map.set(attr, { raw, formatted }); el.setAttribute(attr, formatted); }
          }
        }
      }
    } finally { isCleaningComposerModesStatus = false; }
  }
  function restoreComposerModesBottomStatus() {
    for (const [node, rec] of composerModesTextNodeMap) if (node.isConnected && !node.parentElement?.closest?.('[data-pi-native-composer-status-owner="true"]') && node.nodeValue === rec.formatted) node.nodeValue = rec.raw;
    composerModesTextNodeMap.clear();
    for (const [el, attrMap] of composerModesAttrMap) if (el.isConnected && !el.closest?.('[data-pi-native-composer-status-owner="true"]')) for (const [attr, rec] of attrMap) if (el.getAttribute(attr) === rec.formatted) el.setAttribute(attr, rec.raw);
    composerModesAttrMap.clear();
  }
  function ensureComposerModesStatusObserver() {}
  /* @pi-chunk:secondary-ui:end */
  const COMPOSER_MODES_STYLE_ID = "pi-enh-composer-modes-style";
  function unbindComposerModesEvents() {}
  function syncComposerModes() {
    if (!isPluginEnabled("composer-modes")) { handleComposerModesDisabled(); return; }
    document.querySelectorAll(".pi-enh-composer-modes-disabled-notice").forEach((el) => { try { el.remove(); } catch {} });
    dispatchComposerModeChange();
  }
  addManagedListener(window, "pi-native-composer-preferences-change", syncComposerModes);
  async function requestExitModeWithVerification(sessionId) {
    if (!sessionId || sessionId !== getEffectiveComposerSessionId()) return false;
    const confirmed = await requestSwitchComposerMode("normal", sessionId);
    if (confirmed) {
      document.querySelectorAll(".pi-enh-composer-modes-disabled-notice").forEach((el) => { try { el.remove(); } catch {} });
      showToast("已成功退出模式并恢复常规权限", null, 2500);
    }
    return confirmed;
  }
  function removeComposerModes(options = {}) {
    document.documentElement?.removeAttribute?.("data-pi-composer-modes-active");
    closeComposerAddMenu(); const textarea = findComposerTextarea();
    unbindComposerModesEvents(); restoreComposerModesBottomStatus(); removeComposerGoalBar();
    const sid = getEffectiveComposerSessionId(), mode = getSessionComposerMode(sid);
    const nativeComposer = textarea?.closest?.('[data-pi-native-composer-host="true"]');
    if ((mode === "plan" || mode === "goal") && sid && !options.forceCleanNotice && !nativeComposer) {
      const card = textarea?.closest?.(".pi-enh-cursor-composer") || textarea?.closest?.("[data-pi-native-composer-host]");
      if (card && !card.querySelector(".pi-enh-composer-modes-disabled-notice")) {
        const notice = document.createElement("div"), modeText = mode === "plan" ? "只读计划模式" : "目标模式";
        notice.className = "pi-enh-composer-modes-disabled-notice";
        notice.innerHTML = `<span>后台仍处于${modeText}${mode === "plan" ? "（只读）" : ""}，界面增强已关闭</span><button type="button">退出${mode === "plan" ? "只读计划" : "目标"}模式</button>`;
        notice.querySelector("button")?.addEventListener("click", () => { void requestExitModeWithVerification(sid); });
        card.insertBefore(notice, card.firstChild);
      }
    } else {
      document.querySelectorAll(".pi-enh-composer-modes-disabled-notice").forEach((el) => { try { el.remove(); } catch {} });
    }
    if (!document.querySelector(".pi-enh-composer-modes-disabled-notice")) {
      try { document.getElementById(COMPOSER_MODES_STYLE_ID)?.remove(); } catch {}
    }
    if (!options.preserveBackgroundNotice && !options.preserveState) { composerModesStateMap.clear(); pendingNewComposerMode = null; }
    dispatchComposerModeChange(sid);
  }
  function handleComposerModesDisabled() { pendingNewComposerMode = null; removeComposerModes({ preserveBackgroundNotice: true }); }
  activeCleanups.push(() => removeComposerModes({ forceCleanNotice: true }));
  window.__PI_ENH_GET_COMPOSER_MODE__ = getSessionComposerMode; window.__PI_ENH_GET_COMPOSER_GOAL_STATE__ = getComposerGoalState;
  window.__PI_ENH_GET_EFFECTIVE_COMPOSER_SESSION_ID__ = getEffectiveComposerSessionId; window.__PI_ENH_HANDLE_COMPOSER_GOAL_ACTION__ = handleComposerGoalAction;
  window.__PI_ENH_SYNC_COMPOSER_MODES__ = syncComposerModes; window.__PI_ENH_REMOVE_COMPOSER_MODES__ = removeComposerModes;
  window.__PI_ENH_SWITCH_COMPOSER_MODE__ = requestSwitchComposerMode; window.__PI_ENH_QUERY_COMPOSER_MODE_STATE__ = querySessionModeState;
  window.__PI_ENH_EXIT_DISABLED_COMPOSER_MODE__ = requestExitModeWithVerification; window.__PI_ENH_REQUEST_EXIT_COMPOSER_MODE__ = requestExitModeWithVerification;
  window.__PI_ENH_OPEN_COMPOSER_ADD_MENU__ = (target) => {
    if (!isPluginEnabled("composer-modes") || target?.closest?.('[data-pi-native-composer-host="true"]')) return false;
    const card = target?.closest?.(".pi-enh-cursor-composer"); if (!card) return false;
    if (composerAddMenuEl) { closeComposerAddMenu(); return true; }
    openComposerAddMenu(card, target); return Boolean(composerAddMenuEl);
  }; window.__PI_ENH_IS_COMPOSER_ADD_MENU_OPEN__ = () => Boolean(composerAddMenuEl);
  window.__PI_ENH_PARSE_COMPOSER_MODES_STATUS_TEXT__ = formatComposerModesStatusText; window.__PI_ENH_FORMAT_COMPOSER_MODES_STATUS_TEXT__ = formatComposerModesStatusText;
  window.__PI_ENH_SYNC_COMPOSER_MODES_BOTTOM_STATUS__ = syncComposerModesBottomStatus; window.__PI_ENH_RESTORE_COMPOSER_MODES_BOTTOM_STATUS__ = restoreComposerModesBottomStatus;
  window.__PI_ENH_COMPOSER_MODES_STATE_MAP__ = composerModesStateMap; window.__PI_ENH_COMPOSER_MODES_TEXT_NODE_MAP__ = composerModesTextNodeMap;
  window.__PI_ENH_COMPOSER_MODES_ATTR_MAP__ = composerModesAttrMap;
  // 3.55.4 At-Mention & 3.56 Image Preview & 3.6 Mobile / PWA / Search / Focus
  function closeAtMentionMenu() {}
  function getActiveAtMentionMenu() { return null; }
  function moveActiveAtMentionItem() {}
  function applyActiveAtMentionItem() { return false; }
  function syncAtMentionPluginsFeature() {}
  function syncAtMentionPluginsPluginState(enabled) { try { window.dispatchEvent(new CustomEvent("pi:at-mention-plugins-preferences-change", { detail: { enabled: Boolean(enabled) } })); } catch {} }
  /* @pi-chunk:secondary-ui:start */
  const IMAGE_DBLCLICK_PREVIEW_PREFERENCES_EVENT = "pi:image-dblclick-preview-preferences-change"; let lastImageDblClickPreviewPreference = null;
  function announceImageDblClickPreviewPreference(enabled) {
    const next = Boolean(enabled); if (lastImageDblClickPreviewPreference === next) return; lastImageDblClickPreviewPreference = next;
    try { window.dispatchEvent(new CustomEvent(IMAGE_DBLCLICK_PREVIEW_PREFERENCES_EVENT, { detail: { enabled: next } })); } catch {}
  }
  function isNativeFilePanelImagePreviewTarget(target) { return Boolean(target?.closest?.('button[data-pi-native-file-image-preview="true"]')); }
  function isNativeHistoryImagePreviewTarget(target) { return Boolean(target?.closest?.('button[data-pi-native-history-image="true"]') && isHistoryMessageImageTarget(target)); }
  function isHistoryMessageImageTarget(target) { return Boolean(target?.closest?.("[data-message-role], .chat-message, [data-message-id]")); }
  function isEligibleDblClickImage(el) {
    if (!el || el.tagName?.toLowerCase() !== "img" || isComposerAttachmentImage(el) || el.closest?.("dialog, pre, code")) return false;
    const nw = el.naturalWidth || el.width || 0, nh = el.naturalHeight || el.height || 0, cw = el.clientWidth || 0, ch = el.clientHeight || 0;
    if ((nw > 0 && nw <= 24 && nh > 0 && nh <= 24) || (cw > 0 && cw <= 24 && ch > 0 && ch <= 24)) return false;
    const src = el.currentSrc || el.src || el.getAttribute?.("src") || "";
    return Boolean(src && !(src.startsWith("data:image/svg+xml") && src.length < 100) && !el.hasAttribute?.("data-no-zoom") && !el.hasAttribute?.("data-pi-enh-no-zoom"));
  }
  function collectGalleryImages(target) {
    const toItems = (imgs) => ({ items: imgs.map((img, i) => ({ src: img.currentSrc || img.src || img.getAttribute("src") || "", alt: img.alt || img.getAttribute("alt") || `第 ${i + 1} 张图片`, domElement: img })), initialIndex: imgs.indexOf(target) });
    for (const sel of ["#file-panel, .right-panel-container, [data-panel='file']", "[data-message-role], .chat-message, [data-message-id]"]) {
      const box = target.closest?.(sel), imgs = box ? Array.from(box.querySelectorAll("img")).filter(isEligibleDblClickImage) : [];
      if (imgs.length > 0 && imgs.includes(target)) return toItems(imgs);
    }
    const chat = target.closest?.(".chat-container, [data-chat-scroll-container], main, .chat-column");
    const chatImgs = chat ? Array.from(chat.querySelectorAll("img")).filter(isEligibleDblClickImage) : [];
    if (chatImgs.length > 1 && chatImgs.includes(target)) return toItems(chatImgs);
    return { items: [{ src: target.currentSrc || target.src || target.getAttribute?.("src") || "", alt: target.alt || target.getAttribute?.("alt") || "图片预览", domElement: target }], initialIndex: 0 };
  }
  function handleImageDblClick(event) {
    if (!isPluginEnabled("image-dblclick-preview")) return; const rawTarget = event.target;
    if (!rawTarget || isNativeFilePanelImagePreviewTarget(rawTarget)) return;
    const btn = rawTarget.closest?.("button"); if (btn && !isNativeImagePreviewTrigger(btn)) return;
    const target = unwrapNativeImagePreviewTarget(rawTarget); if (!isEligibleDblClickImage(target) || isHistoryMessageImageTarget(target)) return;
    event.preventDefault?.(); event.stopPropagation?.();
    const gallery = collectGalleryImages(target), cur = gallery.items[gallery.initialIndex] || { src: target.currentSrc || target.src || target.getAttribute?.("src") || "", alt: target.alt || target.getAttribute?.("alt") || "图片预览" };
    openComposerImageZoomModal(cur.src, cur.alt, null, gallery, { autoEdit: false, dblClickPreview: true });
  }
  function openNativeHistoryImage(target) {
    if (!isPluginEnabled("image-dblclick-preview") || !isEligibleDblClickImage(target) || !isHistoryMessageImageTarget(target)) return false;
    const gallery = collectGalleryImages(target), cur = gallery.items[gallery.initialIndex]; if (!cur?.src) return false;
    openComposerImageZoomModal(cur.src, cur.alt, null, gallery, { autoEdit: false, allowAddToConversation: true, dblClickPreview: true }); return true;
  }
  function handleImageClick(event) {
    if (!isPluginEnabled("image-dblclick-preview")) return; const rawTarget = event.target;
    if (!rawTarget || isNativeFilePanelImagePreviewTarget(rawTarget)) return;
    const btn = rawTarget.closest?.("button"); if (btn && !isNativeImagePreviewTrigger(btn)) return;
    const target = unwrapNativeImagePreviewTarget(rawTarget); if (!isEligibleDblClickImage(target)) return;
    if (btn?.getAttribute("data-pi-native-history-image") === "true" && isHistoryMessageImageTarget(target)) return;
    const inFile = Boolean(target.closest?.("#file-panel, .right-panel-container, [data-panel='file']")), inHistory = !inFile && isHistoryMessageImageTarget(target);
    if (inFile || inHistory) {
      event.preventDefault?.(); event.stopPropagation?.();
      const gallery = collectGalleryImages(target), cur = gallery.items[gallery.initialIndex] || { src: target.currentSrc || target.src || target.getAttribute?.("src") || "", alt: target.alt || target.getAttribute?.("alt") || "图片预览" };
      openComposerImageZoomModal(cur.src, cur.alt, null, gallery, inHistory ? { autoEdit: false, allowAddToConversation: true, dblClickPreview: true } : { autoEdit: false, dblClickPreview: true });
      return;
    }
    if (isNativeImagePreviewTrigger(target.parentElement)) { event.preventDefault?.(); event.stopPropagation?.(); }
  }
  function handleImageMouseOver(event) {
    if (!isPluginEnabled("image-dblclick-preview")) return; const rawTarget = event.target;
    if (!rawTarget || isNativeFilePanelImagePreviewTarget(rawTarget) || isNativeHistoryImagePreviewTarget(rawTarget)) return;
    const btn = rawTarget.closest?.("button"); if (btn && !isNativeImagePreviewTrigger(btn)) return;
    const target = unwrapNativeImagePreviewTarget(rawTarget);
    if (isEligibleDblClickImage(target)) {
      target.classList?.add("pi-enh-dblclick-zoomable");
      const inPanel = Boolean(target.closest?.("#file-panel, .right-panel-container, [data-panel='file']"));
      const hint = isHistoryMessageImageTarget(target) ? "单击全屏预览" : inPanel ? "点击全屏预览" : "双击全屏预览";
      if (!target.hasAttribute || !target.hasAttribute("title") || target.getAttribute("title") === "" || target.getAttribute("title").includes("全屏预览")) target.setAttribute?.("title", hint);
    }
  }
  function syncImageDblClickPreview() {
    const enabled = isPluginEnabled("image-dblclick-preview"); announceImageDblClickPreviewPreference(enabled); if (!enabled) return;
    for (const img of document.querySelectorAll?.("img") || []) {
      if (isNativeFilePanelImagePreviewTarget(img) || isNativeHistoryImagePreviewTarget(img)) continue;
      if (isEligibleDblClickImage(img)) {
        img.classList?.add("pi-enh-dblclick-zoomable");
        const inPanel = Boolean(img.closest?.("#file-panel, .right-panel-container, [data-panel='file']"));
        const hint = isHistoryMessageImageTarget(img) ? "单击全屏预览" : inPanel ? "点击全屏预览" : "双击全屏预览";
        if (!img.hasAttribute || !img.hasAttribute("title") || img.getAttribute("title") === "" || img.getAttribute("title").includes("全屏预览")) img.setAttribute?.("title", hint);
      }
    }
  }
  function removeImageDblClickPreview() {
    announceImageDblClickPreviewPreference(isPluginEnabled("image-dblclick-preview"));
    if (activeZoomDialog && activeZoomDialog.__isDblClickPreview) closeComposerImageZoomModal();
    for (const img of document.querySelectorAll?.(".pi-enh-dblclick-zoomable") || []) {
      if (isNativeFilePanelImagePreviewTarget(img) || isNativeHistoryImagePreviewTarget(img)) continue;
      img.classList?.remove("pi-enh-dblclick-zoomable");
      if (img.getAttribute && img.getAttribute("title")?.includes("全屏预览")) img.removeAttribute("title");
    }
  }
  addManagedListener(document, "click", handleImageClick, true); addManagedListener(document, "dblclick", handleImageDblClick, true); addManagedListener(document, "mouseover", handleImageMouseOver, true);
  window.__PI_ENH_IS_DBLCLICK_IMAGE__ = isEligibleDblClickImage; window.__PI_ENH_HANDLE_IMAGE_DBLCLICK__ = handleImageDblClick;
  window.__PI_ENH_OPEN_HISTORY_IMAGE__ = openNativeHistoryImage; window.__PI_ENH_SYNC_IMAGE_DBLCLICK_PREVIEW__ = syncImageDblClickPreview;
  window.__PI_ENH_REMOVE_IMAGE_DBLCLICK_PREVIEW__ = removeImageDblClickPreview;
  function closeFilePanel() { return window.__PI_WEB_NATIVE_PANELS__?.close() ?? false; }
  /* @pi-chunk:secondary-ui:end */
  function isMobileEnvironment() {
    try {
      if (typeof window !== "undefined" && typeof window.__PI_ENH_FORCE_MOBILE__ === "boolean") return window.__PI_ENH_FORCE_MOBILE__;
      if (typeof window !== "undefined") {
        let mode = typeof getPluginSetting === "function" ? getPluginSetting("mobile-enter-newline", "environmentMode") : null;
        if (!mode) { try { mode = JSON.parse(localStorage.getItem("pi-enh-settings-v1") || "{}").settings?.["mobile-enter-newline"]?.environmentMode || null; } catch {} }
        if (mode === "desktop") return false; if (mode === "mobile") return true;
      }
      const uaData = navigator?.userAgentData;
      if (uaData && typeof uaData.mobile === "boolean") { if (uaData.mobile) return true; if (typeof uaData.platform === "string" && ["Windows","macOS","Linux","Chrome OS","Chromium OS"].includes(uaData.platform)) return false; }
      const ua = navigator?.userAgent || ""; if (/Android.*Mobile|iPhone|iPod|Windows Phone|BlackBerry|IEMobile|Opera Mini/i.test(ua)) return true;
      if (/Windows NT|Macintosh|X11|CrOS/i.test(ua) && !/Mobile|Android|iPhone|iPad/i.test(ua)) return false; if (/iPad|Android/i.test(ua)) return true;
      return Boolean(window.matchMedia?.("(pointer: coarse)")?.matches && !window.matchMedia?.("(any-pointer: fine)")?.matches && (navigator?.maxTouchPoints || 0) > 0 && window.innerWidth <= 900);
    } catch { return false; }
  }
  window.__PI_ENH_IS_MOBILE_ENV__ = isMobileEnvironment;
  function getSessionSidebarElement() { return document.querySelector('.sidebar-container, [data-sidebar], aside'); }
  function isMobileDrawerMode() { return window.innerWidth <= 640; }
  function isSessionSidebarOpen() { return window.__PI_WEB_NATIVE_PANELS__?.isSidebarOpen() === true; }
  function closeSessionSidebar() { return window.__PI_WEB_NATIVE_PANELS__?.closeSidebar() ?? false; }
  function isPwaStandaloneMode() { return typeof window !== "undefined" && Boolean(window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator?.standalone === true || new URLSearchParams(window.location.search).get("pwa") === "1"); }
  function syncPwaStandaloneState() {
    if (typeof document === "undefined" || !document.documentElement) return; const standalone = isPwaStandaloneMode();
    document.documentElement.classList.toggle("pi-pwa-standalone", standalone);
    if (document.body) { if (standalone) document.body.setAttribute("data-pwa", "standalone"); else document.body.removeAttribute("data-pwa"); }
  }
  function handleBackNavigationGuard() {
    if (activeZoomDialog?.open) { closeComposerImageZoomModal(); return; }
    if (typeof closeEnhancementsModal === "function" && document.getElementById("pi-enh-modal-backdrop")) { closeEnhancementsModal(); return; }
    if (isMobileDrawerMode() && isSessionSidebarOpen()) closeSessionSidebar();
  }
  if (typeof window !== "undefined") { syncPwaStandaloneState(); addManagedListener(window, "popstate", handleBackNavigationGuard); addManagedListener(window, "pi:mobile-drawer-opened", () => { try { window.history.pushState({ piEnhGuard: "drawer", ts: Date.now() }, ""); } catch {} }); }
  function getSessionSearchButton() { return document.querySelector('.sidebar-container button[title*="搜索会话"], .sidebar-container button[aria-label*="搜索会话"], .sidebar-container button[title*="Search sessions"], .sidebar-container button[aria-label*="Search sessions"]'); }
  function getSessionSearchInput() { return document.getElementById("session-search-input") || document.querySelector('.sidebar-container input[placeholder*="搜索"], .sidebar-container input[placeholder*="Search"]'); }
  function isSessionSearchOpen() { const input = getSessionSearchInput(); return Boolean(input && input.offsetParent !== null); }
  function toggleSessionSearch() { return isPluginEnabled("session-search-shortcut") && typeof window.__PI_ENH_NATIVE_TOGGLE_SESSION_SEARCH__ === "function" ? Boolean(window.__PI_ENH_NATIVE_TOGGLE_SESSION_SEARCH__()) : false; }
  function handleSearchShortcutKeydown(e) {
    if (!isPluginEnabled("session-search-shortcut")) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || String(e.key || "").toLowerCase() !== "f" || isMobileEnvironment()) return;
    if (document.querySelector('dialog[open], .settings-modal, .pi-enh-modal-backdrop, [role="dialog"]')) return;
    if (document.activeElement?.closest?.(".xterm, .terminal-panel, [data-terminal], .file-viewer, [data-file-viewer]")) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation?.(); toggleSessionSearch();
  }
  addManagedListener(document, "keydown", handleSearchShortcutKeydown, true); window.__PI_ENH_TOGGLE_SESSION_SEARCH__ = toggleSessionSearch;
  function findActiveComposerEditable() { const ta = findComposerTextarea(); return ta?.isConnected ? ta : null; }
  function focusComposerEditable({ force = false } = {}) {
    const native = readNativeComposerDraft(); if (typeof native?.handle?.focusEditable === "function") return native.handle.focusEditable();
    if (isMobileEnvironment()) return false; const el = findActiveComposerEditable();
    if (!el || window.getComputedStyle(el).display === "none") return false; const active = document.activeElement;
    if (!force && active && active !== document.body && active !== el && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable) && !active.closest("[data-pi-native-composer-host]")) return false;
    try { el.focus({ preventScroll: true }); const len = el.value ? el.value.length : 0; el.setSelectionRange(len, len); return document.activeElement === el; } catch { return false; }
  }
  function triggerNewSessionComposerFocus() { if (isMobileEnvironment()) return; let f = 0; const p = () => { if (focusComposerEditable({ force: true }) || ++f >= 15 || isDisposed) return; requestAnimationFrame(p); }; requestAnimationFrame(p); }
  function isNewSessionButton(target) {
    const btn = target?.closest?.("button, a, [role='button']"); if (!btn) return false;
    const t = String(btn.getAttribute("title") || btn.getAttribute("aria-label") || "").trim();
    return /新建会话|New session/i.test(t) || (/^(?:\+\s*)?(?:新建|New)$/i.test(String(btn.textContent || "").trim()) && Boolean(btn.closest(".sidebar-container, aside")));
  }
  addManagedListener(document, "click", (e) => { if (isNewSessionButton(e.target)) triggerNewSessionComposerFocus(); }, true);
  addManagedListener(document, "keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === "n" || e.key === "N")) triggerNewSessionComposerFocus(); }, true);
  window.__PI_ENH_FOCUS_COMPOSER__ = focusComposerEditable;
  /* @pi-chunk:secondary-ui:start */
  isSessionBatchMode = false; selectedSessionBatchIds = selectedSessionBatchIds || new Set();
  const batchRangeState = { anchorId: null, snapshot: new Set(), targetChecked: null }; let batchDeleteInFlight = false;
  function getAllActiveSessionIds() {
    const groups = Array.isArray(latestKnownSessionGroups) ? latestKnownSessionGroups : []; const ids = new Set();
    for (const g of groups) { if (g?.root?.id) ids.add(g.root.id); }
    for (const el of document.querySelectorAll(".pi-enh-session-row-host[data-pi-enh-session-id]")) {
      const sid = el.getAttribute("data-pi-enh-session-id"); if (sid) ids.add(sid);
    }
    return Array.from(ids);
  }
  let lastNativeBatchSnapshot = "";
  function notifyNativeSessionBatchState() {
    const signature = JSON.stringify([isSessionBatchMode, batchDeleteInFlight, Array.from(selectedSessionBatchIds)]);
    if (signature === lastNativeBatchSnapshot) return;
    lastNativeBatchSnapshot = signature;
    window.dispatchEvent(new CustomEvent("pi-web:session-batch-change"));
  }
  function computeBatchRangeSelection(snapshot, orderedIds, anchorId, currentId, targetChecked) {
    const result = new Set();
    if (snapshot && typeof snapshot[Symbol.iterator] === "function") { for (const id of snapshot) result.add(id); }
    if (!Array.isArray(orderedIds)) return result; const anchorIndex = orderedIds.indexOf(anchorId);
    const currentIndex = orderedIds.indexOf(currentId); if (anchorIndex < 0 || currentIndex < 0) return result;
    const first = Math.min(anchorIndex, currentIndex); const last = Math.max(anchorIndex, currentIndex);
    for (let index = first; index <= last; index++) {
      if (targetChecked) result.add(orderedIds[index]); else result.delete(orderedIds[index]);
    }
    return result;
  }
  function updateBatchSelectionState(selectedIds, rangeState, orderedIds, sessionId, targetChecked, isShift) {
    if (!selectedIds || !rangeState || !sessionId) return; const anchorIndex = Array.isArray(orderedIds) ? orderedIds.indexOf(rangeState.anchorId) : -1;
    const currentIndex = Array.isArray(orderedIds) ? orderedIds.indexOf(sessionId) : -1;
    if (isShift && rangeState.anchorId && anchorIndex >= 0 && currentIndex >= 0) {
      if (rangeState.targetChecked === null) {
        rangeState.snapshot = new Set(selectedIds); rangeState.targetChecked = Boolean(targetChecked);
      }
      const next = computeBatchRangeSelection(
        rangeState.snapshot,
        orderedIds,
        rangeState.anchorId,
        sessionId,
        rangeState.targetChecked,
      ); selectedIds.clear();
      for (const id of next) selectedIds.add(id); return;
    }
    if (targetChecked) selectedIds.add(sessionId); else selectedIds.delete(sessionId);
    rangeState.anchorId = sessionId; rangeState.snapshot = new Set(selectedIds);
    rangeState.targetChecked = null;
  }
  function resetBatchRangeState() {
    batchRangeState.anchorId = null; batchRangeState.snapshot = new Set();
    batchRangeState.targetChecked = null;
  }
  function resolveOrderedBatchSessionIds(orderedIdsOverride, forceRefresh = false) {
    if (Array.isArray(orderedIdsOverride) && orderedIdsOverride.length > 0) { return orderedIdsOverride; }
    try {
      const nativeGetter = typeof window !== "undefined" ? window.__PI_ENH_GET_ORDERED_BATCH_SESSION_IDS__ : null;
      if (typeof nativeGetter === "function") {
        const nativeIds = nativeGetter(); if (Array.isArray(nativeIds) && nativeIds.length > 0) return nativeIds;
      }
    } catch (e) {} return getAllActiveSessionIds(forceRefresh); }
  function toggleSessionBatchSelect(sessionId, targetChecked, isShift, orderedIdsOverride) {
    if (batchDeleteInFlight || !sessionId) return; const allIds = resolveOrderedBatchSessionIds(orderedIdsOverride, false);
    updateBatchSelectionState(selectedSessionBatchIds, batchRangeState, allIds, sessionId, targetChecked, isShift); notifyNativeSessionBatchState();
  }
  function toggleSelectAllBatch(checked) {
    if (batchDeleteInFlight) return; if (checked) for (const id of resolveOrderedBatchSessionIds(null, true)) selectedSessionBatchIds.add(id);
    else selectedSessionBatchIds.clear(); resetBatchRangeState();
    notifyNativeSessionBatchState();
  }
  function setSessionBatchMode(active) {
    if (batchDeleteInFlight) return; const nextActive = Boolean(active);
    if (isSessionBatchMode !== nextActive) resetBatchRangeState(); isSessionBatchMode = nextActive;
    if (!isSessionBatchMode) {
      selectedSessionBatchIds.clear(); resetBatchRangeState();
    }
    notifyNativeSessionBatchState();
  }
  const BATCH_DELETE_JOBS_KEY = "pi-web:batch-delete-recovery:v1";
  const BATCH_DELETE_DB_NAME = "pi-web-session-batch-delete-v2"; const BATCH_DELETE_DB_VERSION = 1;
  const BATCH_DELETE_STORES = ["jobs", "targets", "legacyImports"];
  function openBatchDeleteRecoveryDb() {
    return new Promise((resolve, reject) => {
      const idb = window.indexedDB;
      if (!idb || typeof idb.open !== "function") {
        reject(new Error("IndexedDB 不可用")); return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return; settled = true;
        reject(new Error("删除任务存储打开超时"));
      }, 10000); let request;
      try { request = idb.open(BATCH_DELETE_DB_NAME, BATCH_DELETE_DB_VERSION); }
      catch (error) {
        clearTimeout(timer); reject(error);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result; if (!db.objectStoreNames.contains("jobs")) db.createObjectStore("jobs", { keyPath: "id" });
        if (!db.objectStoreNames.contains("targets")) db.createObjectStore("targets", { keyPath: "id" });
        if (!db.objectStoreNames.contains("legacyImports")) db.createObjectStore("legacyImports", { keyPath: "id" });
      };
      request.onerror = () => {
        if (settled) return; settled = true;
        clearTimeout(timer); reject(request.error || new Error("删除任务存储不可用"));
      };
      request.onblocked = () => {
        if (settled) return; settled = true;
        clearTimeout(timer); reject(new Error("删除任务存储被其他页面锁定"));
      };
      request.onsuccess = () => {
        if (settled) {
          request.result.close(); return;
        }
        settled = true; clearTimeout(timer);
        request.result.onversionchange = () => request.result.close(); resolve(request.result);
      };
    });
  }
  function sameBatchIdList(left, right) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length && left.every((id, index) => id === right[index]);
  }
  function validateLegacyBatchDeleteJobs(raw) {
    let jobs;
    try { jobs = JSON.parse(raw); }
    catch { throw new Error("旧删除任务记录无法核验"); }
    if (!Array.isArray(jobs)) throw new Error("旧删除任务记录无法核验");
    for (const job of jobs) {
      if (!job || !/^[a-f0-9]{32}$/.test(job.id) || !Array.isArray(job.ids) || !job.ids.length
        || job.ids.some(id => typeof id !== "string" || !id) || new Set(job.ids).size !== job.ids.length
        || !Array.isArray(job.unresolved) || new Set(job.unresolved).size !== job.unresolved.length
        || job.unresolved.some(id => !job.ids.includes(id))) { throw new Error("旧删除任务记录无法核验"); }
    }
    return jobs;
  }
  async function migrateLegacyBatchDeleteRecovery(db) {
    let raw;
    try { raw = localStorage.getItem(BATCH_DELETE_JOBS_KEY); }
    catch { throw new Error("旧删除任务记录无法读取"); }
    if (raw === null) return; const legacyJobs = validateLegacyBatchDeleteJobs(raw);
    await new Promise((resolve, reject) => {
      let failure = null; let tx;
      try { tx = db.transaction(BATCH_DELETE_STORES, "readwrite"); }
      catch (error) { reject(error); return; }
      const jobsStore = tx.objectStore("jobs"); const targetsStore = tx.objectStore("targets");
      const importsStore = tx.objectStore("legacyImports"); let index = 0;
      const abort = (error) => {
        if (failure) return; failure = error || new Error("旧删除任务迁移冲突");
        try { tx.abort(); } catch (e) {}
      }; tx.oncomplete = () => resolve();
      tx.onerror = () => { failure = failure || tx.error || new Error("旧删除任务迁移失败"); }; tx.onabort = () => reject(failure || tx.error || new Error("旧删除任务迁移失败"));
      const next = () => {
        if (index >= legacyJobs.length) return; const legacy = legacyJobs[index++];
        const markerRequest = importsStore.get(legacy.id); markerRequest.onerror = () => abort(markerRequest.error);
        markerRequest.onsuccess = () => {
          if (markerRequest.result) { next(); return; }
          const existingRequest = jobsStore.get(legacy.id); existingRequest.onerror = () => abort(existingRequest.error);
          existingRequest.onsuccess = () => {
            const existing = existingRequest.result;
            if (existing) {
              if (!sameBatchIdList(existing.ids, legacy.ids)) {
                abort(new Error("旧删除任务标识与本地任务冲突")); return;
              }
              importsStore.put({ id: legacy.id, source: "localStorage-v1", importedAt: Date.now(), ids: legacy.ids }); next();
              return;
            }
            const unresolved = [...legacy.unresolved];
            if (!unresolved.length) {
              importsStore.put({ id: legacy.id, source: "localStorage-v1", importedAt: Date.now(), ids: legacy.ids }); next();
              return;
            }
            let remaining = unresolved.length; let conflict = null;
            const finishChecks = () => {
              if (--remaining !== 0) return;
              if (conflict) { abort(conflict); return; }
              const imported = {
                id: legacy.id, ids: [...legacy.ids], unresolved,
                status: "pending", createdAt: Date.now(), legacyImported: true,
              }; jobsStore.add(imported);
              for (const id of unresolved) targetsStore.add({ id, jobId: legacy.id });
              importsStore.add({ id: legacy.id, source: "localStorage-v1", importedAt: Date.now(), ids: legacy.ids }); next();
            };
            for (const id of unresolved) {
              const targetRequest = targetsStore.get(id); targetRequest.onerror = () => abort(targetRequest.error);
              targetRequest.onsuccess = () => {
                if (targetRequest.result) conflict = new Error("旧删除任务与现有目标锁冲突"); finishChecks();
              };
            }
          };
        };
      }; next();
    });
  }
  function createBatchDeleteJobId() {
    const bytes = new Uint8Array(16); if (!globalThis.crypto?.getRandomValues) throw new Error("无法安全生成删除任务标识");
    globalThis.crypto.getRandomValues(bytes); return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  }
  function reserveBatchDeleteJob(job) {
    return openBatchDeleteRecoveryDb().then(async db => {
      try {
        await migrateLegacyBatchDeleteRecovery(db);
        return await new Promise((resolve, reject) => {
          let failure = null; let tx;
          try { tx = db.transaction(["jobs", "targets"], "readwrite"); }
          catch (error) { reject(error); return; }
          const jobsStore = tx.objectStore("jobs"); const targetsStore = tx.objectStore("targets");
          let outcome = null; let remaining = job.unresolved.length;
          const locks = [];
          const abort = (error) => {
            if (failure) return; failure = error || new Error("删除任务意图无法持久化");
            try { tx.abort(); } catch (e) {}
          }; tx.oncomplete = () => resolve(outcome);
          tx.onerror = () => { failure = failure || tx.error || new Error("删除任务意图无法持久化"); }; tx.onabort = () => reject(failure || tx.error || new Error("删除任务意图无法持久化"));
          const afterTargets = () => {
            const lockedJobIds = Array.from(new Set(locks.filter(Boolean).map(row => row.jobId)));
            if (lockedJobIds.length) {
              const existingJobs = []; let left = lockedJobIds.length;
              for (const id of lockedJobIds) {
                const request = jobsStore.get(id); request.onerror = () => abort(request.error);
                request.onsuccess = () => {
                  const existing = request.result;
                  if (!existing || !Array.isArray(existing.unresolved)) {
                    abort(new Error("目标已有删除锁，但原任务记录缺失")); return;
                  }
                  existingJobs.push(existing);
                  if (--left === 0) {
                    const inconsistent = locks.some(lock => lock && !existingJobs.some(existing =>
                      existing.id === lock.jobId && existing.unresolved.includes(lock.id)));
                    if (inconsistent) {
                      abort(new Error("删除任务目标锁无法核验")); return;
                    }
                    outcome = { kind: "locked", jobs: existingJobs };
                  }
                };
              }
              return;
            }
            const collisionRequest = jobsStore.get(job.id); collisionRequest.onerror = () => abort(collisionRequest.error);
            collisionRequest.onsuccess = () => {
              if (collisionRequest.result) {
                abort(new Error("删除任务标识已存在")); return;
              }
              jobsStore.add(job); for (const id of job.unresolved) targetsStore.add({ id, jobId: job.id });
              outcome = { kind: "created", job };
            };
          };
          if (!remaining) {
            afterTargets(); return;
          }
          job.unresolved.forEach((id, index) => {
            const request = targetsStore.get(id); request.onerror = () => abort(request.error);
            request.onsuccess = () => {
              locks[index] = request.result || null; if (--remaining === 0) afterTargets();
            };
          });
        });
      } finally { db.close(); } }); }
  function updateBatchDeleteJob(jobId, unresolvedIds) {
    return openBatchDeleteRecoveryDb().then(async db => {
      try {
        await migrateLegacyBatchDeleteRecovery(db);
        return await new Promise((resolve, reject) => {
          let failure = null; let tx;
          try { tx = db.transaction(["jobs", "targets"], "readwrite"); }
          catch (error) { reject(error); return; }
          const jobsStore = tx.objectStore("jobs"); const targetsStore = tx.objectStore("targets");
          let outcome = false;
          const abort = (error) => {
            if (failure) return; failure = error || new Error("删除任务状态无法保存");
            try { tx.abort(); } catch (e) {}
          }; tx.oncomplete = () => resolve(outcome);
          tx.onerror = () => { failure = failure || tx.error || new Error("删除任务状态无法保存"); }; tx.onabort = () => reject(failure || tx.error || new Error("删除任务状态无法保存"));
          const jobRequest = jobsStore.get(jobId); jobRequest.onerror = () => abort(jobRequest.error);
          jobRequest.onsuccess = () => {
            const job = jobRequest.result;
            if (!job || !Array.isArray(job.ids) || unresolvedIds.some(id => !job.ids.includes(id))) {
              abort(new Error("删除任务原始记录无法核验")); return;
            }
            const unresolved = Array.from(new Set(unresolvedIds)); let remaining = job.ids.length;
            const targetRows = [];
            const finish = () => {
              if (--remaining !== 0) return;
              for (let index = 0; index < job.ids.length; index++) {
                const id = job.ids[index], row = targetRows[index];
                if (row && row.jobId !== jobId) {
                  abort(new Error("删除任务目标锁被其他任务占用")); return;
                }
              }
              for (let index = 0; index < job.ids.length; index++) {
                const id = job.ids[index], row = targetRows[index]; if (unresolved.includes(id)) targetsStore.put({ id, jobId });
                else if (row?.jobId === jobId) targetsStore.delete(id);
              }
              if (unresolved.length) jobsStore.put({ ...job, unresolved, status: "unknown" }); else jobsStore.delete(jobId);
              outcome = true;
            };
            for (const id of job.ids) {
              const request = targetsStore.get(id); request.onerror = () => abort(request.error);
              request.onsuccess = () => {
                targetRows[job.ids.indexOf(id)] = request.result || null; finish();
              };
            }
          };
        });
      } finally { db.close(); } }); }
  function listPendingBatchDeleteJobs() {
    return openBatchDeleteRecoveryDb().then(async db => {
      try {
        await migrateLegacyBatchDeleteRecovery(db);
        return await new Promise((resolve, reject) => {
          let tx;
          try { tx = db.transaction("jobs", "readonly"); }
          catch (error) { reject(error); return; }
          const request = tx.objectStore("jobs").getAll(); let value = [];
          request.onerror = () => reject(request.error || new Error("删除任务无法读取"));
          request.onsuccess = () => { value = (request.result || []).filter(job => Array.isArray(job.unresolved) && job.unresolved.length); };
          tx.oncomplete = () => resolve(value); tx.onerror = () => reject(tx.error || new Error("删除任务无法读取"));
          tx.onabort = () => reject(tx.error || new Error("删除任务无法读取"));
        });
      } finally { db.close(); } }); }
  async function readBatchDeleteJob(job, confirmBtn) {
    let cursor = 0; const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 8000);
      let payload;
      try {
        const url = "/api/sessions/batch-delete/jobs/" + encodeURIComponent(job.id) + "/events?after=" + cursor;
        const response = await fetch(url, { headers: { "Accept": "application/json" }, cache: "no-store", signal: controller.signal, });
        if (!response.ok) throw new Error("删除任务暂时无法核对"); payload = await response.json();
      } finally { clearTimeout(timer); }
      if (!payload || payload.id !== job.id || !Array.isArray(payload.ids)
        || JSON.stringify(payload.ids) !== JSON.stringify(job.ids) || !Array.isArray(payload.frames)) { throw new Error("删除任务回执无法核验"); }
      for (const event of payload.frames) {
        if (!event || event.seq !== cursor + 1 || !event.frame || typeof event.frame.type !== "string") { throw new Error("删除任务进度无法核验"); }
        cursor = event.seq; if (event.frame.type === "done") return event.frame;
      }
      if (confirmBtn) confirmBtn.textContent = "正在删除 (" + (Number(payload.processed) || 0) + "/" + job.ids.length + ")..."; if (payload.frames.length === 256) continue;
      await new Promise(resolve => setTimeout(resolve, 700));
    }
    throw new Error("删除任务仍在执行或暂时无法核对");
  }
  async function resolveBatchDeleteJob(job, confirmBtn) {
    const tracked = new Set(job.unresolved); const activeSessionId = typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null;
    for (const sid of tracked) markSessionAsDeleted(sid, 60000, false);
    try { window.__PI_ENH_RERENDER_SESSIONS__?.(); } catch (e) {}
    let done = null;
    try { done = await readBatchDeleteJob(job, confirmBtn); }
    catch (error) { console.warn("[pi-enh] Batch deletion receipt unavailable:", error?.message || String(error)); }
    const rows = new Map();
    if (done && Array.isArray(done.results)) {
      for (const row of done.results) {
        if (!row || !tracked.has(row.id) || rows.has(row.id)
          || !["deleted", "missing", "failed", "unknown", "not_started"].includes(row.state)) continue;
        rows.set(row.id, row);
      }
    }
    const confirmed = new Set(), unknown = new Set(), notDeleted = new Set();
    for (const sid of tracked) {
      const row = rows.get(sid); if (row?.ok === true && (row.state === "deleted" || row.state === "missing")) confirmed.add(sid);
      else if (done && (row?.state === "failed" || row?.state === "not_started")) notDeleted.add(sid); else unknown.add(sid);
    }
    let recoverySaved = false;
    try { recoverySaved = await updateBatchDeleteJob(job.id, Array.from(unknown)); }
    catch (e) { console.warn("[pi-enh] Batch deletion recovery lock could not be updated"); }
    for (const sid of confirmed) {
      markSessionDeleteConfirmed(sid); selectedSessionBatchIds.delete(sid);
      cleanupDeletedSessionEverywhere(sid);
      try { window.__PI_ENH_SESSION_DELETED__?.(sid); } catch (e) {}
      try { void cleanupSessionUploadedFiles(sid).catch(() => {}); } catch (e) {}
    }
    for (const sid of [...notDeleted, ...unknown]) {
      restoreSessionDeleteState(sid, false); selectedSessionBatchIds.add(sid);
    }
    resetBatchRangeState();
    if (confirmed.has(activeSessionId)) { try { window.history.replaceState(null, "", "/"); } catch (e) {} }
    if (unknown.size) { return { done: Boolean(done), unknown, notDeleted, confirmed, recoverySaved }; }
    return { done: Boolean(done), unknown, notDeleted, confirmed, recoverySaved };
  }
  async function executeBatchDeleteSessions(targetIds, confirmBtn) {
    if (batchDeleteInFlight || !Array.isArray(targetIds) || targetIds.length === 0) return false; targetIds = Array.from(new Set(targetIds));
    if (targetIds.length > 10000) {
      showToast("每批最多处理 10000 个会话。", sessionDeleteIcon); return false;
    }
    let job; let reservation;
    try {
      job = { id: createBatchDeleteJobId(), ids: [...targetIds], unresolved: [...targetIds], status: "pending", createdAt: Date.now() };
      reservation = await reserveBatchDeleteJob(job);
    } catch (error) {
      showToast("无法安全保存或读取删除任务，未发送删除请求。", sessionDeleteIcon); return false;
    }
    batchDeleteInFlight = true; notifyNativeSessionBatchState();
    if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = "正在核对删除任务 (0/" + targetIds.length + ")..."; }
    await new Promise(resolve => setTimeout(resolve, 0));
    if (reservation.kind === "locked") {
      const conflicts = reservation.jobs || [];
      if (conflicts.length) {
        for (const existing of conflicts) await resolveBatchDeleteJob(existing, confirmBtn);
      } else { for (const id of targetIds) selectedSessionBatchIds.add(id); }
      resetBatchRangeState(); batchDeleteInFlight = false;
      notifyNativeSessionBatchState();
      try { window.__PI_ENH_RERENDER_SESSIONS__?.(); } catch (e) {}
      requestSessionListRefresh(false, true); showToast("这些会话已有未确认删除任务，已查询原任务；本次没有再次提交删除。", sessionDeleteIcon);
      return false;
    }
    if (reservation.kind !== "created" || !reservation.job) {
      batchDeleteInFlight = false; notifyNativeSessionBatchState();
      showToast("删除任务状态无法核验，未发送删除请求。", sessionDeleteIcon); return false;
    }
    job = reservation.job; let rejected = false;
    let rejectMessage = "";
    try {
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch("/api/sessions/batch-delete/jobs", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: job.id, ids: job.ids }), signal: controller.signal,
        });
        if (!response.ok) {
          let body = null; try { body = await response.json(); } catch (e) {}
          if ([400, 409].includes(response.status) && body?.accepted === false) {
            rejected = true; rejectMessage = body.error || "删除任务被明确拒绝";
          }
        }
      } catch (e) { /* Admission may have succeeded: only read this job ID. */ }
      finally { clearTimeout(timer); }
    } catch (e) { /* Never remove the durable intent on an uncertain POST. */ }
    let result;
    if (rejected) {
      try { await updateBatchDeleteJob(job.id, []); result = { confirmed: new Set(), unknown: new Set(), notDeleted: new Set(job.ids), done: true, recoverySaved: true }; }
      catch (e) { result = { confirmed: new Set(), unknown: new Set(job.ids), notDeleted: new Set(), done: false, recoverySaved: false }; }
    } else { result = await resolveBatchDeleteJob(job, confirmBtn); }
    batchDeleteInFlight = false; if (selectedSessionBatchIds.size === 0) setSessionBatchMode(false);
    else notifyNativeSessionBatchState();
    try { window.__PI_ENH_RERENDER_SESSIONS__?.(); } catch (e) {}
    notifyNativeSessionBatchState(); requestSessionListRefresh(false, true);
    if (result.unknown.size) showToast("已确认删除 " + result.confirmed.size + " 个，" + result.unknown.size + " 个结果待核对；未重复发送删除请求。", sessionDeleteIcon);
    else if (result.notDeleted.size) showToast("已删除 " + result.confirmed.size + " 个，" + result.notDeleted.size + " 个确定未删除或未执行，已保留选择。" + (rejectMessage ? " " + rejectMessage : ""), sessionDeleteIcon);
    else showToast("已成功彻底删除 " + result.confirmed.size + " 个会话", sessionDeleteIcon); return true;
  }
  function syncSessionBatchActions() {
    if (!isPluginEnabled("session-batch-actions") && isSessionBatchMode) setSessionBatchMode(false); notifyNativeSessionBatchState();
  }
  window.__PI_ENH_SET_SESSION_BATCH_MODE__ = setSessionBatchMode; window.__PI_ENH_IS_SESSION_BATCH_MODE__ = () => isSessionBatchMode;
  window.__PI_ENH_IS_SESSION_BATCH_BUSY__ = () => batchDeleteInFlight; window.__PI_ENH_GET_SELECTED_BATCH_SESSION_IDS__ = () => Array.from(selectedSessionBatchIds);
  window.__PI_ENH_TOGGLE_SESSION_BATCH_SELECT__ = toggleSessionBatchSelect; window.__PI_ENH_TOGGLE_SELECT_ALL_BATCH__ = toggleSelectAllBatch;
  window.__PI_ENH_EXECUTE_BATCH_DELETE_SESSIONS__ = executeBatchDeleteSessions; window.__PI_ENH_SYNC_SESSION_BATCH_ACTIONS__ = syncSessionBatchActions;
  async function resumeBatchDeleteJobs() {
    if (!isPluginEnabled("session-batch-actions")) return; let pending;
    try { pending = await listPendingBatchDeleteJobs(); }
    catch (e) {
      showToast("删除任务恢复记录无法核验；不会重新发送删除请求。", sessionDeleteIcon); return;
    }
    for (const job of pending) {
      if (batchDeleteInFlight) return; setSessionBatchMode(true);
      for (const id of job.unresolved) selectedSessionBatchIds.add(id); notifyNativeSessionBatchState();
      await executeBatchDeleteSessions(job.unresolved);
    }
  }
  void resumeBatchDeleteJobs();
  /* @pi-chunk:secondary-ui:end */
  /* @pi-chunk:secondary-ui:start */
  function latestAssistantAwaitsUserReply() {
    const msgs = Array.from(document.querySelectorAll('div[data-message-role="user"], div[data-message-role="assistant"]'));
    return msgs.length > 0 && msgs[msgs.length - 1].getAttribute("data-message-role") === "assistant";
  }
  function getLatestAssistantEntryId() {
    const msgs = Array.from(document.querySelectorAll('div[data-message-role="assistant"]')); const last = msgs.length > 0 ? msgs[msgs.length - 1] : null;
    return last?.getAttribute("data-entry-id") || last?.closest?.("[data-entry-id]")?.getAttribute("data-entry-id") || null;
  }
  function getActiveQuickReply() {
    if (!latestAssistantAwaitsUserReply()) return null; const sel = currentQuickActionSelection();
    return sel?.action?.label ? { id: sel.action.id, text: sel.action.label, message: sel.action.message || sel.action.label, mode: sel.action.mode || "send", source: sel.source || "tool" } : null;
  }
  function consumeQuickReplyClick(event) {
    const button = event?.target?.closest?.("button");
    if (button?.closest?.('[data-pi-native-quick-reply-owner="true"]') || !isNativeComposerLayoutButton(button)) return false; return false;
  }
  function currentQuickActionSelection() {
    if (!quickActionSelection || !quickActionsConfig.enabled) return null; const currentSid = getCurrentSessionId();
    if (quickActionSelectionSessionId && currentSid && quickActionSelectionSessionId !== currentSid) return null; const latestId = getLatestAssistantEntryId();
    if (latestId && quickActionSelection.assistantEntryId && quickActionSelection.assistantEntryId !== latestId) return null; if (!quickActionSelection.action) return null;
    const configured = quickActionsConfig.actions.find((a) => a.id === quickActionSelection.action.id);
    if (quickActionSelection.action.id !== "dynamic-next-step" && (!configured || !configured.enabled)) return null; return quickActionSelection;
  }
  function bindComposerInputListener() {}
  function syncQuickActionButtons() {
    notifyComposerSubmissionStateChange();
    if (!isPluginEnabled("quick-action-buttons") || (typeof quickActionsConfig !== "undefined" && !quickActionsConfig.enabled)) {
      if (typeof restoreQuickActionToolCards === "function") restoreQuickActionToolCards();
      return;
    }
    hideQuickActionToolCards();
    if (!window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void refreshQuickActionSelection(false);
    const ta = findComposerTextarea(); if (!ta) return;
    if (typeof bindComposerInputListener === "function") bindComposerInputListener(ta);
    if (isChatSessionRunning() || !isComposerInputEmpty(ta) || composerHasAnySendPayload(ta)) return;
    if (ta.closest?.('[data-pi-native-quick-reply-owner="true"]')) return;
  }
  window.__PI_ENH_REFRESH_QUICK_ACTION_SELECTION__ = () => refreshQuickActionSelection(true); window.__PI_ENH_LOAD_QUICK_ACTION_CONFIG__ = () => loadQuickActionsConfig(true);
  window.__PI_ENH_SYNC_QUICK_ACTIONS__ = syncQuickActionButtons; window.__PI_ENH_SAVE_QUICK_ACTION_CONFIG__ = saveQuickActionsConfig;
  window.__PI_ENH_GET_QUICK_ACTION_STATE__ = () => ({
    syncStatus: quickActionsSyncStatus, configSource: quickActionsConfigSource, selection: currentQuickActionSelection(),
    architecture: "post-turn-v2", sessionId: quickActionSelectionSessionId,
    guards: (() => { const ta = findComposerTextarea(); return { hasTextarea: Boolean(ta), inputEmpty: isComposerInputEmpty(ta), hasPayload: composerHasAnySendPayload(ta), running: isChatSessionRunning(), awaitsReply: latestAssistantAwaitsUserReply() }; })(),
  }); addManagedListener(window, "pi-native-chat-messages-changed", () => { if (!window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__ && !isChatSessionRunning()) void refreshQuickActionSelection(false); }); addManagedListener(window, "pi-native-session-data-change", () => { if (!window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__ && !isChatSessionRunning()) void refreshQuickActionSelection(false); }); if (!window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void loadQuickActionsConfig().then(() => refreshQuickActionSelection(true));
  /* @pi-chunk:secondary-ui:end */
