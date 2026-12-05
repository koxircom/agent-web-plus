/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Lazy-loaded AI quick-actions state, turn selection parser integration,
 * tool-card visibility, and composer running-state inspection extracted from module 05.
 */
import {
  QUICK_ACTIONS_STORAGE_KEY,
  QUICK_ACTIONS_DRAFT_STORAGE_KEY,
  QUICK_ACTIONS_TOOL_NAME,
  DEFAULT_QUICK_ACTIONS_CONFIG,
  cloneQuickAction,
  cloneQuickActionsConfig,
  normalizeQuickActionsConfig,
  parseQuickActionTurnMessages,
} from "./native-composer-workflow-engine.ts";

export function isAgentStopButton(btn: any): boolean {
  if (!btn || btn.disabled || btn.closest?.('div[data-message-role], pre, code, .pi-enh-tool-card, [data-pi-enh-tool-card], #chat-message-list')) return false;
  const title = String(btn.getAttribute?.("title") || "").trim();
  const ariaLabel = String(btn.getAttribute?.("aria-label") || "").trim();
  const text = String(btn.textContent || "").trim();
  if (/^(打开|查看|运行|open|view|copy|复制)\b/i.test(ariaLabel) || /^(打开|查看|运行|open|view|copy|复制)\b/i.test(title)) return false;
  if (/\.(py|sh|js|ts|json|md|txt|html|css|yaml|yml|sql|rs|go|c|cpp|h)\b/i.test(title + " " + ariaLabel + " " + text)) return false;
  if (btn.classList?.contains?.("pi-enh-cursor-stop") || btn.querySelector?.('svg rect[x="1.5"]')) return true;
  const re = /^(停止\s*Agent|停止代理|停止|中止|取消|Stop\s*Agent|Stop|Cancel\s*Agent|Cancel)$/i;
  return re.test(title) || re.test(ariaLabel) || re.test(text);
}

export function isRunningPlaceholderText(ph: unknown): boolean {
  return /按.*(?:引导|interrupt|steer)|agent.*(?:正在运行|处理中|思考中|执行中)|(?:running|thinking|working|streaming)/i.test(String(ph || ""));
}

export function getComposerEffectivePlaceholder(textarea: any): string {
  return textarea ? String(textarea.getAttribute?.("placeholder") || textarea.placeholder || "").trim() : "";
}

export interface QuickActionsControllerDeps {
  window?: any;
  document?: any;
  localStorage?: Storage | null;
  fetch?: typeof fetch;
  onSelectionChanged?: () => void;
  isPluginEnabled: (id: string) => boolean;
  getCurrentSessionId: () => string | null;
  readNativeComposerDraft: () => any;
  getProjectStatusSessionsCache?: () => Map<string, any> | undefined;
  getRunningSessionStatesCache?: () => Map<string, any> | undefined;
  getListAnnotations?: () => any[] | undefined;
}

export function createQuickActionsController(deps: QuickActionsControllerDeps) {
  let quickActionSelection: any = null;
  let quickActionSelectionSessionId: string | null = null;
  let quickActionContextRequest: Promise<any> | null = null;
  let quickActionLastContextScanAt = 0;
  let quickActionLastScannedEntryId: string | null = null;
  let quickActionRescanQueued = false;
  let quickActionsSyncStatus = "synced";
  const quickActionsConfigSource = "default";
  let quickActionsConfig: any = cloneQuickActionsConfig(DEFAULT_QUICK_ACTIONS_CONFIG);
  let quickActionsDraftConfig: any = cloneQuickActionsConfig(DEFAULT_QUICK_ACTIONS_CONFIG);
  let quickActionsDraftGeneration = 0;

  const doc = () => deps.document || (typeof document !== "undefined" ? document : null);

  function findComposerTextarea(): any {
    const d = doc();
    if (!d) return null;
    return d.querySelector?.("textarea.chat-input-textarea") || d.querySelector?.("[data-pi-native-composer-host] textarea") || d.querySelector?.("textarea") || null;
  }

  function getComposerSearchScopes(textarea = findComposerTextarea(), fallbackRoot = doc()): any[] {
    const scopes: any[] = [];
    const add = (node: any) => { if (node?.querySelectorAll && !scopes.includes(node)) scopes.push(node); };
    if (textarea) {
      add(textarea.closest?.("[data-pi-native-composer-host]"));
      add(textarea.closest?.(".pi-enh-cursor-composer"));
      add(textarea.parentElement);
      add(textarea.parentElement?.parentElement);
    }
    if (fallbackRoot) add(fallbackRoot);
    return scopes;
  }

  function findActiveStopButton(root = doc()): any {
    for (const scope of getComposerSearchScopes(findComposerTextarea(), root)) {
      const direct = scope.querySelector?.('.pi-enh-cursor-stop, button[title="停止 Agent"], button[aria-label="停止 Agent"], button[title="Stop Agent"], button[aria-label="Stop Agent"]');
      if (isAgentStopButton(direct)) return direct;
      for (const btn of scope.querySelectorAll?.("button") || []) {
        if (isAgentStopButton(btn)) return btn;
      }
    }
    return null;
  }

  function isComposerIndicatingRunning(): boolean {
    const ta = findComposerTextarea();
    if (!ta) return false;
    if (isRunningPlaceholderText(getComposerEffectivePlaceholder(ta)) || findActiveStopButton()) return true;
    return Boolean(ta.closest?.("[data-pi-native-composer-host]")?.querySelector?.('[data-pi-native-stop-owner="true"], .chat-composer-stop'));
  }

  function isComposerExplicitlyIdle(): boolean {
    const ta = findComposerTextarea();
    if (!ta) return false;
    const host = ta.closest?.("[data-pi-native-composer-host]");
    if (host?.getAttribute?.("aria-busy") === "true" || isRunningPlaceholderText(getComposerEffectivePlaceholder(ta)) || findActiveStopButton()) return false;
    return Boolean(host?.querySelector?.('.chat-composer-send, [data-pi-native-send-button="true"]'));
  }

  function isServerRunningForSession(sid: string | null | undefined): boolean {
    if (!sid) return false;
    const check = (cache: Map<string, any> | undefined) => {
      if (cache?.has?.(sid)) {
        const e = cache.get(sid);
        if (e && Date.now() - (e.ts || 0) < 12000) return Boolean(e.isRunning);
      }
      return null;
    };
    return check(deps.getProjectStatusSessionsCache?.()) ?? check(deps.getRunningSessionStatesCache?.()) ?? false;
  }

  function isChatSessionRunning(sessionId?: string | null): boolean {
    const targetSid = sessionId || deps.getCurrentSessionId();
    const currentSid = deps.getCurrentSessionId();
    if (targetSid && currentSid && targetSid === currentSid) {
      if (isComposerIndicatingRunning()) return true;
      if (isComposerExplicitlyIdle()) return false;
    }
    return Boolean(targetSid && isServerRunningForSession(targetSid));
  }

  function persistQuickActionsDraft(): void {
    try {
      deps.localStorage?.setItem?.(
        QUICK_ACTIONS_DRAFT_STORAGE_KEY,
        JSON.stringify({ baseRevision: quickActionsConfig.revision, config: quickActionsDraftConfig }),
      );
    } catch {}
  }

  function setQuickActionsConfig(config: any, _source = "test", resetDraft = true): void {
    quickActionsConfig = normalizeQuickActionsConfig(config) || DEFAULT_QUICK_ACTIONS_CONFIG;
    if (resetDraft) {
      quickActionsDraftConfig = cloneQuickActionsConfig(quickActionsConfig);
      quickActionsDraftGeneration += 1;
    }
  }

  function setDraftEnabled(val: boolean, notifyOnly = false): void {
    quickActionsDraftConfig = { ...quickActionsDraftConfig, enabled: val };
    quickActionsDraftGeneration += 1;
    if (["dirty", "error"].includes(quickActionsSyncStatus)) persistQuickActionsDraft();
    if (notifyOnly) setQuickActionsConfig({ ...quickActionsConfig, enabled: val }, "test");
    else void saveQuickActionsConfig({ ...quickActionsConfig, enabled: val });
  }

  async function loadQuickActionsConfig(): Promise<any> {
    return quickActionsConfig;
  }

  async function saveQuickActionsConfig(config: any): Promise<boolean> {
    setQuickActionsConfig(config, "save", true);
    return true;
  }

  async function refreshQuickActionSelection(force = false): Promise<any> {
    const win = deps.window || (typeof window !== "undefined" ? window : null);
    if (win?.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) return quickActionSelection;
    if (!deps.isPluginEnabled("quick-action-buttons") || !quickActionsConfig.enabled) return null;
    const sessionId = deps.getCurrentSessionId();
    if (!sessionId || isChatSessionRunning()) return null;
    if (quickActionSelectionSessionId !== sessionId) {
      quickActionSelectionSessionId = sessionId;
      quickActionSelection = null;
      quickActionLastScannedEntryId = null;
    }
    const latestEntryId = getLatestAssistantEntryId();
    const hasNewAssistantEntry = Boolean(latestEntryId && latestEntryId !== quickActionLastScannedEntryId);
    const now = Date.now();
    if (quickActionContextRequest) {
      if (force || hasNewAssistantEntry) quickActionRescanQueued = true;
      return quickActionContextRequest;
    }
    if (!force && !hasNewAssistantEntry && now - quickActionLastContextScanAt < 1200) {
      return quickActionSelection;
    }
    const fetchImpl = deps.fetch || win?.fetch?.bind?.(win) || (typeof fetch === "function" ? fetch : null);
    if (typeof fetchImpl !== "function") return quickActionSelection;
    quickActionLastContextScanAt = now;
    const scanEntryId = latestEntryId;
    quickActionContextRequest = (async () => {
      try {
        const response = await fetchImpl(
          `/api/sessions/${encodeURIComponent(sessionId)}/context?deferThinking=1&deferMedia=1&tail=24`,
          { cache: "no-store" },
        );
        if (!response?.ok) return null;
        const payload = await response.json();
        if (
          sessionId !== deps.getCurrentSessionId()
          || isChatSessionRunning()
          || !deps.isPluginEnabled("quick-action-buttons")
          || !quickActionsConfig.enabled
        ) {
          return null;
        }
        const messages = payload?.context?.messages || [];
        const entryIds = payload?.context?.entryIds || [];
        const nextSelection = parseQuickActionTurnMessages(messages, entryIds, quickActionsConfig, sessionId);
        quickActionSelection = nextSelection;
        quickActionSelectionSessionId = sessionId;
        quickActionLastScannedEntryId = nextSelection?.assistantEntryId || scanEntryId || getLatestAssistantEntryId();
        hideQuickActionToolCards();
        deps.onSelectionChanged?.();
        return quickActionSelection;
      } catch {
        return null;
      } finally {
        quickActionContextRequest = null;
        if (quickActionRescanQueued) {
          quickActionRescanQueued = false;
          void refreshQuickActionSelection(true);
        }
      }
    })();
    return quickActionContextRequest;
  }

  function restoreQuickActionToolCards(): void {
    const d = doc();
    if (!d) return;
    for (const card of d.querySelectorAll?.('[data-pi-enh-quick-tool-hidden="true"]') || []) {
      card.style.display = card.getAttribute("data-pi-enh-quick-tool-display") || "";
      card.removeAttribute("data-pi-enh-quick-tool-hidden");
      card.removeAttribute("data-pi-enh-quick-tool-display");
    }
  }

  function hideQuickActionToolCards(): void {
    if (!deps.isPluginEnabled("quick-action-buttons")) {
      restoreQuickActionToolCards();
      return;
    }
    const d = doc();
    if (!d) return;
    for (const message of d.querySelectorAll?.('div[data-message-role="assistant"]') || []) {
      for (const span of message.querySelectorAll?.("span") || []) {
        if (String(span.textContent || "").trim() !== QUICK_ACTIONS_TOOL_NAME) continue;
        const card = span.closest?.("button")?.parentElement?.parentElement;
        if (!card || card === message || card.getAttribute("data-pi-enh-quick-tool-hidden") === "true") continue;
        card.setAttribute("data-pi-enh-quick-tool-display", card.style.display || "");
        card.setAttribute("data-pi-enh-quick-tool-hidden", "true");
        card.style.display = "none";
      }
    }
  }

  function latestAssistantAwaitsUserReply(): boolean {
    const d = doc();
    if (!d) return false;
    const msgs = Array.from(d.querySelectorAll?.('div[data-message-role="user"], div[data-message-role="assistant"]') || []) as any[];
    return msgs.length > 0 && msgs[msgs.length - 1].getAttribute?.("data-message-role") === "assistant";
  }

  function getLatestAssistantEntryId(): string | null {
    const d = doc();
    if (!d) return null;
    const msgs = Array.from(d.querySelectorAll?.('div[data-message-role="assistant"]') || []) as any[];
    const last = msgs.length > 0 ? msgs[msgs.length - 1] : null;
    return last?.getAttribute?.("data-entry-id") || last?.closest?.("[data-entry-id]")?.getAttribute?.("data-entry-id") || null;
  }

  function currentQuickActionSelection(): any {
    if (!quickActionSelection || !quickActionsConfig.enabled) return null;
    const currentSid = deps.getCurrentSessionId();
    if (quickActionSelectionSessionId && currentSid && quickActionSelectionSessionId !== currentSid) return null;
    const latestId = getLatestAssistantEntryId();
    if (latestId && quickActionSelection.assistantEntryId && quickActionSelection.assistantEntryId !== latestId) return null;
    if (!quickActionSelection.action) return null;
    const configured = quickActionsConfig.actions.find((a: any) => a.id === quickActionSelection.action.id);
    if (quickActionSelection.action.id !== "dynamic-next-step" && (!configured || !configured.enabled)) return null;
    return quickActionSelection;
  }

  function getActiveQuickReply(): any {
    if (!latestAssistantAwaitsUserReply()) return null;
    const sel = currentQuickActionSelection();
    return sel?.action?.label
      ? { id: sel.action.id, text: sel.action.label, message: sel.action.message || sel.action.label, mode: sel.action.mode || "send", source: sel.source || "tool" }
      : null;
  }

  function composerHasAnySendPayload(): boolean {
    const n = deps.readNativeComposerDraft();
    return Boolean(n && ((n.imagesRef?.current?.length || 0) > 0 || (n.filesRef?.current?.length || 0) > 0));
  }

  function isComposerInputEmpty(textarea = findComposerTextarea()): boolean {
    return !textarea || String(textarea.value || "").trim().length === 0;
  }

  function setSelectionForTest(sel: any, sid: string | null = null): void {
    quickActionSelection = sel;
    quickActionSelectionSessionId = sid;
  }

  function getStateSummary() {
    const ta = findComposerTextarea();
    return {
      syncStatus: quickActionsSyncStatus,
      configSource: quickActionsConfigSource,
      selection: currentQuickActionSelection(),
      architecture: "post-turn-v2",
      sessionId: quickActionSelectionSessionId,
      guards: {
        hasTextarea: Boolean(ta),
        inputEmpty: isComposerInputEmpty(ta),
        hasPayload: composerHasAnySendPayload(),
        running: isChatSessionRunning(),
        awaitsReply: latestAssistantAwaitsUserReply(),
      },
      draftGeneration: quickActionsDraftGeneration,
    };
  }

  return {
    QUICK_ACTIONS_STORAGE_KEY,
    cloneQuickAction,
    persistQuickActionsDraft,
    setQuickActionsConfig,
    setDraftEnabled,
    loadQuickActionsConfig,
    saveQuickActionsConfig,
    parseQuickActionTurnMessages: (msgs: any, eids: any[] = [], cfg = quickActionsConfig, sid = deps.getCurrentSessionId()) =>
      parseQuickActionTurnMessages(msgs, eids, cfg, sid),
    refreshQuickActionSelection,
    restoreQuickActionToolCards,
    hideQuickActionToolCards,
    isAgentStopButton,
    getComposerSearchScopes,
    getComposerEffectivePlaceholder,
    isRunningPlaceholderText,
    findActiveStopButton,
    isComposerIndicatingRunning,
    isComposerExplicitlyIdle,
    isServerRunningForSession,
    isChatSessionRunning,
    findComposerTextarea,
    isComposerInputEmpty,
    composerHasAnySendPayload,
    latestAssistantAwaitsUserReply,
    getLatestAssistantEntryId,
    currentQuickActionSelection,
    getActiveQuickReply,
    getQuickActionsConfig: () => quickActionsConfig,
    setSelectionForTest,
    getStateSummary,
  };
}

export interface NativeQuickActionsEngineApi {
  isAgentStopButton: typeof isAgentStopButton;
  isRunningPlaceholderText: typeof isRunningPlaceholderText;
  getComposerEffectivePlaceholder: typeof getComposerEffectivePlaceholder;
  createQuickActionsController: typeof createQuickActionsController;
}

export function createNativeQuickActionsEngine(): NativeQuickActionsEngineApi {
  return {
    isAgentStopButton,
    isRunningPlaceholderText,
    getComposerEffectivePlaceholder,
    createQuickActionsController,
  };
}

export function installNativeQuickActionsEngine(): NativeQuickActionsEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as any;
  const api = win.__PI_ENH_QUICK_ACTIONS_ENGINE__ || createNativeQuickActionsEngine();
  win.__PI_ENH_QUICK_ACTIONS_ENGINE__ = api;
  try {
    win.dispatchEvent(new CustomEvent("pi-enh-quick-actions-ready", { detail: api }));
  } catch {}
  return api;
}
