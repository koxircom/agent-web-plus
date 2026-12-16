import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { sendAgentCommand } from "@/lib/agent-client";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { clampModelThinkingLevel } from "@/lib/model-thinking-level";
import { nativeThinkingSettingsReady } from "@/lib/native-thinking-readiness";
import { getNewSessionModelPreference, setNewSessionModelPreference } from "@/lib/new-session-model-preference";
import type { NoticeRecovery } from "@/lib/notice-recovery";
import type { LiveAssistantRunIdentity } from "@/lib/prompt-recovery";
import { invalidateModelsCache } from "@/lib/native-api-cache";
import { bumpSessionEpoch } from "@/lib/session-sync-client";
import { THINKING_PERSISTENCE_EVENT } from "@/lib/thinking-persistence";
import { getPreferredToolPreset, setPreferredToolPreset } from "@/lib/tool-preset-preference";
import { CONFIGURED_TOOL_PRESET, getToolNamesForPreset, type ToolEntry, type ToolPreset } from "@/lib/tool-presets";
import type { DebugStreamCloseReason } from "@/lib/debug-types";
import type { ExtensionStatusItem, ExtensionWidgetItem } from "@/lib/types";
import {
  asConcreteThinkingLevel,
  delay,
  MODELS_RETRY_DELAYS_MS,
  readCompactResult,
  type AgentStateResponse,
  type CompactCommandResult,
  type CompactResultInfo,
  type ConcreteThinkingLevel,
  type ExtensionUiCustomRequest,
  type ExtensionUiDialogRequest,
  type ModelEntry,
  type ModelsResponse,
  type NoticeType,
  type SelectedModel,
  type SessionData,
} from "./session-types-and-utils";

export interface SessionModelsAndToolsOptions {
  executionEngine: "pi" | "codex" | "acp";
  connectionId?: string | null;
  isNew: boolean;
  newSessionCwd: string | null;
  newSessionDraftKey: string | null;
  sessionId: string | null;
  sessionCwd: string | null;
  modelsRefreshKey?: number;
  initialModelNames?: Record<string, string>;
  externalSetToolPreset?: (preset: ToolPreset) => void;
  sessionIdRef: MutableRefObject<string | null>;
  sessionPropIdRef: MutableRefObject<string | null>;
  sessionHookMountedRef: MutableRefObject<boolean>;
  sessionToolsPinnedRef: MutableRefObject<boolean>;
  ensuringNewSessionRef: MutableRefObject<Promise<string | null> | null>;
  assistantRunIdentityRef: MutableRefObject<LiveAssistantRunIdentity | null>;
  agentStateRevisionRef: MutableRefObject<number>;
  extensionStatuses: ExtensionStatusItem[];
  setExtensionDialogs: Dispatch<SetStateAction<ExtensionUiDialogRequest[]>>;
  setExtensionCustomUis: Dispatch<SetStateAction<ExtensionUiCustomRequest[]>>;
  setWebCardFallbacks: Dispatch<SetStateAction<ReadonlySet<string>>>;
  setExtensionStatuses: Dispatch<SetStateAction<ExtensionStatusItem[]>>;
  setExtensionWidgets: Dispatch<SetStateAction<ExtensionWidgetItem[]>>;
  addNotice: (notice: { id?: string; message: string; type?: NoticeType; recovery?: NoticeRecovery; error?: unknown }) => void;
  loadSessionRef: MutableRefObject<(sid: string, showLoading?: boolean, includeState?: boolean) => Promise<unknown>>;
  cancelEventStreamGrace: () => void;
  closeEvents: (reason?: DebugStreamCloseReason) => void;
  maintainEventsConnected: (sid: string) => void;
  clearSlashCommandsRef: MutableRefObject<() => void>;
}

const MODEL_NAMES_CACHE_STORAGE_KEY = "pi-awp-model-names-v1";
const MAX_CACHED_MODEL_NAMES = 2000;

function readCachedModelNames(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(MODEL_NAMES_CACHE_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const names: Record<string, string> = {};
    let count = 0;
    for (const [key, value] of Object.entries(parsed)) {
      if (count >= MAX_CACHED_MODEL_NAMES) break;
      if (typeof key === "string" && key && typeof value === "string" && value.trim()) {
        names[key] = value.trim();
        count += 1;
      }
    }
    return names;
  } catch {
    return {};
  }
}

let lastWrittenModelNamesJson: string | null = null;

function writeCachedModelNames(names: Record<string, string>): void {
  if (typeof window === "undefined") return;
  try {
    const bounded = Object.fromEntries(
      Object.entries(names)
        .filter(([k, v]) => k && typeof v === "string" && v.trim())
        .slice(-MAX_CACHED_MODEL_NAMES),
    );
    const serialized = JSON.stringify(bounded);
    if (serialized === lastWrittenModelNamesJson) return;
    lastWrittenModelNamesJson = serialized;
    window.localStorage.setItem(MODEL_NAMES_CACHE_STORAGE_KEY, serialized);
  } catch {
    // Best-effort client cache only.
  }
}

export function useSessionModelsAndTools(options: SessionModelsAndToolsOptions) {
  const {
    executionEngine,
    connectionId,
    isNew,
    newSessionCwd,
    newSessionDraftKey,
    sessionId,
    sessionCwd,
    modelsRefreshKey,
    initialModelNames,
    externalSetToolPreset,
    sessionIdRef,
    sessionPropIdRef,
    sessionHookMountedRef,
    sessionToolsPinnedRef,
    ensuringNewSessionRef,
    assistantRunIdentityRef,
    agentStateRevisionRef,
    extensionStatuses,
    setExtensionDialogs,
    setExtensionCustomUis,
    setWebCardFallbacks,
    setExtensionStatuses,
    setExtensionWidgets,
    addNotice,
    loadSessionRef,
    cancelEventStreamGrace,
    closeEvents,
    maintainEventsConnected,
    clearSlashCommandsRef,
  } = options;

  const modelCatalogScope = JSON.stringify([executionEngine, connectionId ?? null, isNew, newSessionCwd, sessionCwd ?? null, sessionId ?? null]);
  const prevModelsRefreshKeyRef = useRef(modelsRefreshKey);
  if (prevModelsRefreshKeyRef.current !== modelsRefreshKey) {
    prevModelsRefreshKeyRef.current = modelsRefreshKey;
    invalidateModelsCache();
  }

  const [modelNames, setModelNames] = useState<Record<string, string>>(() => ({ ...(initialModelNames ?? {}) }));
  useLayoutEffect(() => {
    const cached = readCachedModelNames();
    const cachedKeys = Object.keys(cached);
    if (cachedKeys.length === 0) return;
    setModelNames((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const key of cachedKeys) {
        if (!(key in next)) {
          next[key] = cached[key];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);
  useLayoutEffect(() => {
    if (!initialModelNames) return;
    const keys = Object.keys(initialModelNames);
    if (keys.length === 0) return;
    setModelNames((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const key of keys) {
        if (!(key in next) && initialModelNames[key]) {
          next[key] = initialModelNames[key];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [initialModelNames]);
  const [modelList, setModelList] = useState<ModelEntry[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [thinkingPersistenceEnabled, setThinkingPersistenceEnabled] = useState(false);
  const lastThinkingRestoreRef = useRef<string | null>(null);
  const [modelScopeWarnings, setModelScopeWarnings] = useState<string[]>([]);
  const [modelThinkingLevels, setModelThinkingLevels] = useState<Record<string, string[]>>({});
  const [modelThinkingLevelMaps, setModelThinkingLevelMaps] = useState<Record<string, Record<string, string | null>>>({});
  const [newSessionModel, setNewSessionModel] = useState<SelectedModel | null>(null);
  const [newSessionDefaultModel, setNewSessionDefaultModel] = useState<SelectedModel | null>(null);
  const displayModelSnapshotRef = useRef<{ model: SelectedModel | null; thinkingLevel: ConcreteThinkingLevel | null }>({ model: null, thinkingLevel: null });
  const pendingNewSessionSettingsPromiseRef = useRef<Promise<unknown> | null>(null);
  const [toolPreset, setToolPreset] = useState<ToolPreset>(CONFIGURED_TOOL_PRESET);
  const [newSessionThinkingLevel, setNewSessionThinkingLevel] = useState<ConcreteThinkingLevel | null>(null);
  const [newSessionDefaultThinkingLevel, setNewSessionDefaultThinkingLevel] = useState<ConcreteThinkingLevel | null>(null);
  const [currentThinkingOverride, setCurrentThinkingOverride] = useState<ConcreteThinkingLevel | null>(null);
  const [liveThinkingLevel, setLiveThinkingLevel] = useState<ConcreteThinkingLevel | null>(null);
  const settingsEventRevisionRef = useRef(0);
  const [currentModelOverride, setCurrentModelOverride] = useState<{ sid: string; provider: string; modelId: string } | null>(null);
  const currentModelOverrideRef = useRef(currentModelOverride);
  currentModelOverrideRef.current = currentModelOverride;
  const modelSwitchGenerationRef = useRef(0);
  const [liveModel, setLiveModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [pendingModel, setPendingModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [modelSwitching, setModelSwitching] = useState(false);
  const [isCompacting, setIsCompacting] = useState(false);
  const [autoCompactionEnabled, setAutoCompactionEnabled] = useState(true);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [compactResult, setCompactResult] = useState<CompactResultInfo | null>(null);

  const settingsAdmissionScope = sessionId ? `session:${sessionId}` : JSON.stringify([
    "draft", executionEngine, connectionId ?? "legacy", newSessionDraftKey ?? newSessionCwd,
  ]);
  const settingsAdmissionRef = useRef({ scope: settingsAdmissionScope, previousScope: null as string | null, generation: 0 });
  if (settingsAdmissionRef.current.scope !== settingsAdmissionScope) {
    settingsAdmissionRef.current = {
      scope: settingsAdmissionScope,
      previousScope: settingsAdmissionRef.current.scope,
      generation: settingsAdmissionRef.current.generation + 1,
    };
  }

  const newSessionModelOverrideRef = useRef<SelectedModel | null>(null);
  const modelCatalogReadyRef = useRef(false);
  const modelCatalogScopeRef = useRef<string | null>(null);
  const modelLoadGenRef = useRef(0);
  const modelEngineKey = `${executionEngine}:${connectionId ?? ""}`;
  const prevModelEngineKeyRef = useRef(modelEngineKey);
  const modelAuthRequiredRef = useRef(false);
  const modelNonRetryableRef = useRef(false);
  const thinkingLevelOverrideRef = useRef<ConcreteThinkingLevel | null>(null);
  const thinkingLevelPinsRef = useRef<Record<string, string>>({});
  const defaultThinkingLevelRef = useRef<ConcreteThinkingLevel | null>(null);
  const modelSwitchPendingRef = useRef(false);

  const setToolPresetState = externalSetToolPreset ?? setToolPreset;

  useLayoutEffect(() => {
    if (sessionId || !isNew || sessionIdRef.current) return;
    setToolPresetState(getPreferredToolPreset());
  }, [sessionId, isNew, setToolPresetState, sessionIdRef]);

  const loadTools = useCallback(async (sid: string) => {
    if (sid.startsWith("codex:") || sid.startsWith("acp:")) return [];
    try {
      const tools = await sendAgentCommand<ToolEntry[]>(sid, { type: "get_tools" });
      if (!tools || !sessionHookMountedRef.current || sessionIdRef.current !== sid) return null;
      const { getPresetFromTools } = await import("@/lib/tool-presets");
      setToolPresetState(sessionToolsPinnedRef.current ? getPresetFromTools(tools) : CONFIGURED_TOOL_PRESET);
      return tools;
    } catch (e) {
      console.error("Failed to load tools:", e);
      return null;
    }
  }, [sessionHookMountedRef, sessionIdRef, sessionToolsPinnedRef, setToolPresetState]);

  const updateNewCodexSettings = useCallback((command: Parameters<typeof sendAgentCommand>[1]) => {
    const capturedSid = sessionIdRef.current;
    const capturedCreation = ensuringNewSessionRef.current;
    if (!capturedSid && !capturedCreation) return Promise.resolve(null);
    const admission = { ...settingsAdmissionRef.current };
    const capturedCommand = structuredClone(command);
    const previous = pendingNewSessionSettingsPromiseRef.current ?? Promise.resolve();
    const next = previous.then(async () => {
      const sid = capturedSid ?? await capturedCreation;
      const current = settingsAdmissionRef.current;
      const sameScope = current.generation === admission.generation && current.scope === admission.scope;
      const ownPromotion = Boolean(admission.scope.startsWith('["draft",') && sid
        && current.generation === admission.generation + 1
        && current.previousScope === admission.scope && current.scope === `session:${sid}`);
      if (!sid || !sessionHookMountedRef.current || (!sameScope && !ownPromotion)
        || sessionIdRef.current !== sid) {
        throw new Error("原设置所属会话已变更，未向其他会话发送设置");
      }
      return sendAgentCommand(sid, capturedCommand);
    });
    pendingNewSessionSettingsPromiseRef.current = next;
    return next;
  }, [ensuringNewSessionRef, sessionHookMountedRef, sessionIdRef]);

  const handleModelChange = useCallback(async (provider: string, modelId: string) => {
    if (isNew) {
      const selectedModel = { provider, modelId };
      newSessionModelOverrideRef.current = selectedModel;
      setNewSessionModel(selectedModel);
      setPendingModel(selectedModel);
      const supported = modelThinkingLevels[`${provider}:${modelId}`];
      if (thinkingLevelOverrideRef.current !== null) {
        const effective = clampModelThinkingLevel(thinkingLevelOverrideRef.current, supported);
        thinkingLevelOverrideRef.current = effective;
        setNewSessionThinkingLevel(effective);
      }
      if (thinkingLevelOverrideRef.current === null) {
        const pinned = thinkingLevelPinsRef.current[`${provider}/${modelId}`];
        const nextThinking = clampModelThinkingLevel(asConcreteThinkingLevel(pinned) ?? defaultThinkingLevelRef.current, supported);
        setNewSessionDefaultThinkingLevel(nextThinking);
      }
      const chosenThinking = thinkingLevelOverrideRef.current ?? clampModelThinkingLevel(
        asConcreteThinkingLevel(thinkingLevelPinsRef.current[`${provider}/${modelId}`]) ?? defaultThinkingLevelRef.current,
        supported,
      );
      setNewSessionModelPreference(executionEngine, { ...selectedModel, thinkingLevel: chosenThinking });
      try {
        if (executionEngine === "codex") {
          await updateNewCodexSettings({ type: "set_model", provider, modelId });
        } else {
          const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
          if (sid) {
            await sendAgentCommand(sid, { type: "set_model", provider, modelId });
            if (executionEngine === "acp" && thinkingLevelOverrideRef.current) {
              await sendAgentCommand(sid, { type: "set_thinking_level", level: thinkingLevelOverrideRef.current });
            }
          }
        }
      } catch (e) {
        if (!sessionHookMountedRef.current) return;
        console.error("Failed to set model:", e);
        addNotice({ type: "error", message: `切换模型未确认，输入已保留：${e instanceof Error ? e.message : String(e)}`, error: e });
      }
      return;
    }
    const sid = sessionIdRef.current;
    if (!sid || modelSwitchPendingRef.current) return;
    const target = { sid, provider, modelId };
    const switchGen = ++modelSwitchGenerationRef.current;
    const settingsEventRevision = settingsEventRevisionRef.current;
    if (executionEngine === "codex" || executionEngine === "acp") agentStateRevisionRef.current++;
    modelSwitchPendingRef.current = true;
    setCurrentModelOverride(target);
    setModelSwitching(true);
    try {
      const selected = await sendAgentCommand<{ provider: string; id: string; thinkingLevel?: string }>(sid, { type: "set_model", provider, modelId });
      if (executionEngine === "codex" || executionEngine === "acp") agentStateRevisionRef.current++;
      if (sessionHookMountedRef.current && sessionIdRef.current === sid && switchGen >= modelSwitchGenerationRef.current
          && settingsEventRevisionRef.current === settingsEventRevision) {
        setLiveModel({ provider: selected.provider, modelId: selected.id });
        if (selected.thinkingLevel !== undefined) {
          setLiveThinkingLevel(asConcreteThinkingLevel(selected.thinkingLevel));
          setCurrentThinkingOverride(null);
        }
      }
      modelSwitchPendingRef.current = false;
      await loadSessionRef.current(sid);
      if (sessionHookMountedRef.current && sessionIdRef.current === sid && switchGen >= modelSwitchGenerationRef.current) {
        setCurrentModelOverride(null);
      }
    } catch (e) {
      console.error("Failed to set model:", e);
      if (executionEngine === "codex" || executionEngine === "acp") agentStateRevisionRef.current++;
      modelSwitchPendingRef.current = false;
      if (sessionHookMountedRef.current && sessionIdRef.current === sid && switchGen >= modelSwitchGenerationRef.current) {
        setCurrentModelOverride(null);
      }
      addNotice({
        type: "error",
        message: `切换模型失败：${e instanceof Error ? e.message : String(e)}`,
        error: e,
      });
      await loadSessionRef.current(sid, false, true);
    } finally {
      if (switchGen >= modelSwitchGenerationRef.current) {
        modelSwitchPendingRef.current = false;
        setModelSwitching(false);
      }
    }
  }, [addNotice, agentStateRevisionRef, ensuringNewSessionRef, executionEngine, isNew, loadSessionRef, modelThinkingLevels, sessionHookMountedRef, sessionIdRef, updateNewCodexSettings]);

  const handleCompact = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid || isCompacting) return;
    if (sessionIdRef.current) bumpSessionEpoch(sessionIdRef.current);
    setIsCompacting(true);
    setCompactError(null);
    setCompactResult(null);
    try {
      const result = await sendAgentCommand<CompactCommandResult>(sid, { type: "compact" });
      setCompactResult(readCompactResult(result, "manual"));
      await loadSessionRef.current(sid, true);
    } catch (e) {
      setCompactError(e instanceof Error ? e.message : String(e));
      setCompactResult(null);
    } finally {
      setIsCompacting(false);
    }
  }, [isCompacting, loadSessionRef, sessionIdRef]);

  const loadModels = useCallback(async (signal?: AbortSignal) => {
    const loadGen = modelLoadGenRef.current;
    const modelCwd = newSessionCwd ?? sessionCwd ?? "";
    const modelQuery = new URLSearchParams(modelCwd ? { cwd: modelCwd } : {});
    modelQuery.set("engine", executionEngine);
    if (connectionId && connectionId !== "legacy") modelQuery.set("connectionId", connectionId);
    if (sessionId) modelQuery.set("sessionId", sessionId);
    const modelsUrl = `/api/models?${modelQuery}`;
    let d: ModelsResponse;
    try {
      const timeoutSignal = AbortSignal.timeout(executionEngine === "acp" ? 18_000 : 12_000);
      const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      const res = await fetch(modelsUrl, { signal: requestSignal });
      if (!res.ok) {
        let detail = "";
        try {
          const body: unknown = await res.json();
          if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
            detail = body.error;
          }
        } catch (e) {
          if (e instanceof DOMException && e.name === "AbortError") throw e;
        }
        const nonRetryable = res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404;
        throw Object.assign(new Error(detail || `暂时无法获取模型（HTTP ${res.status}），请稍后重试。`), { nonRetryable });
      }
      d = await res.json() as ModelsResponse;
      signal?.throwIfAborted();
      if (loadGen !== modelLoadGenRef.current) return;
      if (d.authRequired && !(d.modelList?.length)) {
        modelAuthRequiredRef.current = true;
        setModelList([]);
        setModelThinkingLevels({});
        setModelThinkingLevelMaps({});
        setNewSessionDefaultModel(null);
        setModelScopeWarnings(d.modelScopeWarnings ?? []);
        setModelError(d.authReason || d.modelError || "请先在设置 → 执行引擎 → Antigravity 中完成官方认证");
        modelCatalogReadyRef.current = true;
        modelCatalogScopeRef.current = modelCatalogScope;
        return;
      }
      if (d.modelError && !(d.modelList?.length || Object.keys(d.models ?? {}).length)) {
        throw new Error(d.modelError);
      }
    } catch (e) {
      if (loadGen !== modelLoadGenRef.current) return;
      if (!signal && !(e instanceof DOMException && e.name === "AbortError")) {
        setModelError("暂时无法获取模型，请稍后重试。");
      }
      throw e;
    }
    if (loadGen !== modelLoadGenRef.current) return;
    modelAuthRequiredRef.current = false;
    setModelNames((prev) => {
      const incoming = d.models ?? {};
      if (Object.keys(incoming).length === 0) return prev;
      const next = { ...prev, ...incoming };
      writeCachedModelNames(next);
      return next;
    });
    setModelError(d.modelError ?? null);
    setModelScopeWarnings(d.modelScopeWarnings ?? []);
    setModelThinkingLevels(d.thinkingLevels ?? {});
    setModelThinkingLevelMaps(d.thinkingLevelMaps ?? {});
    const rawModelList = d.modelList ?? [];
    const nextModelList = executionEngine === "acp"
      ? rawModelList.filter((m) => m.provider === "antigravity-acp")
      : rawModelList.filter((m) => m.provider !== "antigravity-acp");
    setModelList(nextModelList);
    const displayDefaultModel = d.defaultModel
      ? nextModelList.find((m) => m.id === d.defaultModel?.modelId && m.provider === d.defaultModel?.provider)
      : undefined;
    setNewSessionDefaultModel(displayDefaultModel
      ? { provider: displayDefaultModel.provider, modelId: displayDefaultModel.id }
      : null);
    thinkingLevelPinsRef.current = d.thinkingLevelPins ?? {};
    defaultThinkingLevelRef.current = asConcreteThinkingLevel(d.defaultThinkingLevel);
    if (isNew && !sessionIdRef.current) {
      const preferred = getNewSessionModelPreference(executionEngine, nextModelList, d.thinkingLevels ?? {});
      if (preferred && !newSessionModelOverrideRef.current) {
        const selected = { provider: preferred.provider, modelId: preferred.modelId };
        newSessionModelOverrideRef.current = selected;
        setNewSessionModel(selected);
        if (thinkingLevelOverrideRef.current === null && preferred.thinkingLevel !== null) {
          thinkingLevelOverrideRef.current = preferred.thinkingLevel;
          setNewSessionThinkingLevel(preferred.thinkingLevel);
        }
      }
      const initialModel = newSessionModelOverrideRef.current ?? (displayDefaultModel
        ? { provider: displayDefaultModel.provider, modelId: displayDefaultModel.id } : null);
      const pinned = initialModel && d.thinkingLevelPins?.[`${initialModel.provider}/${initialModel.modelId}`];
      if (thinkingLevelOverrideRef.current === null) {
        const nextDefaultThinking = asConcreteThinkingLevel(pinned) ?? defaultThinkingLevelRef.current;
        setNewSessionDefaultThinkingLevel(nextDefaultThinking);
      }
    }
    modelCatalogReadyRef.current = true;
    modelCatalogScopeRef.current = modelCatalogScope;
  }, [executionEngine, connectionId, isNew, newSessionCwd, sessionCwd, sessionId, modelCatalogScope, sessionIdRef]);

  const thinkingScope = sessionId ? `session:${sessionId}` : isNew
    ? JSON.stringify(["draft", executionEngine, connectionId ?? "legacy", newSessionDraftKey ?? newSessionCwd]) : null;
  const thinkingRequestRef = useRef({ scope: thinkingScope, generation: 0 });
  if (thinkingRequestRef.current.scope !== thinkingScope) {
    thinkingRequestRef.current = { scope: thinkingScope, generation: thinkingRequestRef.current.generation + 1 };
  }
  const thinkingNativeReady = executionEngine !== "codex" || isNew || nativeThinkingSettingsReady(extensionStatuses, sessionId ?? undefined);
  const thinkingNativeReadyRef = useRef(false);
  thinkingNativeReadyRef.current = thinkingNativeReady;

  useEffect(() => {
    const sync = (event?: Event) => {
      const enabled = (event as CustomEvent<{ enabled?: unknown }> | undefined)?.detail?.enabled;
      lastThinkingRestoreRef.current = null;
      setThinkingPersistenceEnabled(typeof enabled === "boolean" ? enabled : isEnhancementPluginEnabled("thinking-persistence"));
    };
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === "pi-enh-settings-v1" || event.key === "pi-enh-plugin-thinking-persistence") sync();
    };
    window.addEventListener(THINKING_PERSISTENCE_EVENT, sync);
    window.addEventListener("storage", storage);
    sync();
    return () => { window.removeEventListener(THINKING_PERSISTENCE_EVENT, sync); window.removeEventListener("storage", storage); };
  }, []);

  const handleToolPresetChange = useCallback(async (preset: ToolPreset, syncLiveModelFn: (state?: AgentStateResponse) => void) => {
    const toolNames = getToolNamesForPreset(preset);
    setPreferredToolPreset(preset);
    setToolPresetState(preset);
    const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
    if (!sid) {
      sessionToolsPinnedRef.current = toolNames !== undefined;
      return;
    }
    try {
      const result = await sendAgentCommand<{ sessionId?: string; recreated?: boolean }>(sid, {
        type: "set_tools",
        ...(toolNames !== undefined ? { toolNames } : {}),
      });
      sessionToolsPinnedRef.current = toolNames !== undefined;
      const activeSessionId = result?.sessionId ?? sid;
      if (activeSessionId !== sid || result?.recreated) {
        cancelEventStreamGrace();
        closeEvents();
        setExtensionDialogs([]);
        setExtensionCustomUis([]);
        setWebCardFallbacks(new Set());
        sessionIdRef.current = activeSessionId;
        assistantRunIdentityRef.current = null;
        if (result?.recreated && sessionPropIdRef.current === activeSessionId) {
          maintainEventsConnected(activeSessionId);
        }
      }
      clearSlashCommandsRef.current();
      setExtensionStatuses([]);
      setExtensionWidgets([]);
      const settingsRevision = settingsEventRevisionRef.current;
      const [state] = await Promise.all([
        sendAgentCommand<AgentStateResponse>(activeSessionId, { type: "get_state" }),
        loadTools(activeSessionId),
      ]);
      if (sessionHookMountedRef.current && sessionIdRef.current === activeSessionId && settingsEventRevisionRef.current === settingsRevision) {
        syncLiveModelFn(state);
      }
    } catch (e) {
      console.error("Failed to set tools:", e);
    }
  }, [
    assistantRunIdentityRef,
    cancelEventStreamGrace,
    clearSlashCommandsRef,
    closeEvents,
    ensuringNewSessionRef,
    loadTools,
    maintainEventsConnected,
    sessionHookMountedRef,
    sessionIdRef,
    sessionPropIdRef,
    sessionToolsPinnedRef,
    setExtensionCustomUis,
    setExtensionDialogs,
    setExtensionStatuses,
    setExtensionWidgets,
    setToolPresetState,
    setWebCardFallbacks,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    modelLoadGenRef.current += 1;
    if (prevModelEngineKeyRef.current !== modelEngineKey) {
      prevModelEngineKeyRef.current = modelEngineKey;
      modelAuthRequiredRef.current = false;
      newSessionModelOverrideRef.current = null;
      thinkingLevelOverrideRef.current = null;
      thinkingLevelPinsRef.current = {};
      defaultThinkingLevelRef.current = null;
      modelCatalogReadyRef.current = false;
      modelCatalogScopeRef.current = null;
      setModelList([]);
      setModelThinkingLevels({});
      setModelThinkingLevelMaps({});
      setNewSessionModel(null);
      setNewSessionDefaultModel(null);
      setNewSessionThinkingLevel(null);
      setNewSessionDefaultThinkingLevel(null);
      setModelError(null);
      setModelScopeWarnings([]);
    }
    setModelsLoading(true);
    modelNonRetryableRef.current = false;
    (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          await loadModels(controller.signal);
          modelNonRetryableRef.current = false;
          if (!controller.signal.aborted) setModelsLoading(false);
          return;
        } catch (e) {
          if (controller.signal.aborted) return;
          if (e instanceof DOMException && e.name === "AbortError") return;
          const nonRetryable = Boolean((e as { nonRetryable?: boolean } | null)?.nonRetryable);
          if (nonRetryable || attempt >= MODELS_RETRY_DELAYS_MS.length) {
            modelNonRetryableRef.current = nonRetryable;
            const msg = e instanceof Error && e.message ? e.message : "当前工作目录不可用或无权访问，暂时无法获取模型。";
            setModelError(nonRetryable ? msg : "暂时无法获取模型，请稍后重试。");
            setModelsLoading(false);
            return;
          }
          await delay(MODELS_RETRY_DELAYS_MS[attempt]);
          if (controller.signal.aborted) return;
        }
      }
    })();
    return () => controller.abort();
  }, [loadModels, modelsRefreshKey, modelEngineKey]);

  useEffect(() => {
    if (!modelError) return;
    let disposed = false;
    let retrying = false;
    const retryController = new AbortController();
    const retryLoadModels = async () => {
      if (disposed || retrying) return;
      retrying = true;
      try {
        await loadModels(retryController.signal);
      } catch {
      } finally {
        retrying = false;
      }
    };
    const handleOnline = () => { void retryLoadModels(); };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") void retryLoadModels();
    };
    window.addEventListener("online", handleOnline);
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", handleVisibility);
    const interval = (modelAuthRequiredRef.current || modelNonRetryableRef.current) ? null : setInterval(retryLoadModels, 4000);
    return () => {
      disposed = true;
      retryController.abort();
      if (interval) clearInterval(interval);
      window.removeEventListener("online", handleOnline);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", handleVisibility);
    };
  }, [modelError, loadModels]);

  useEffect(() => {
    if (!compactResult) return;
    const t = setTimeout(() => setCompactResult(null), 6000);
    return () => clearTimeout(t);
  }, [compactResult]);

  return {
    modelCatalogScope,
    modelNames,
    modelList,
    modelError,
    modelsLoading,
    thinkingPersistenceEnabled,
    lastThinkingRestoreRef,
    modelScopeWarnings,
    modelThinkingLevels,
    modelThinkingLevelMaps,
    newSessionModel,
    setNewSessionModel,
    newSessionDefaultModel,
    setNewSessionDefaultModel,
    displayModelSnapshotRef,
    pendingNewSessionSettingsPromiseRef,
    toolPreset,
    setToolPresetState,
    newSessionThinkingLevel,
    setNewSessionThinkingLevel,
    newSessionDefaultThinkingLevel,
    setNewSessionDefaultThinkingLevel,
    currentThinkingOverride,
    setCurrentThinkingOverride,
    liveThinkingLevel,
    setLiveThinkingLevel,
    settingsEventRevisionRef,
    currentModelOverride,
    setCurrentModelOverride,
    currentModelOverrideRef,
    liveModel,
    setLiveModel,
    pendingModel,
    setPendingModel,
    modelSwitching,
    isCompacting,
    setIsCompacting,
    autoCompactionEnabled,
    setAutoCompactionEnabled,
    compactError,
    setCompactError,
    compactResult,
    setCompactResult,
    newSessionModelOverrideRef,
    modelCatalogReadyRef,
    modelCatalogScopeRef,
    thinkingLevelOverrideRef,
    thinkingLevelPinsRef,
    defaultThinkingLevelRef,
    modelSwitchPendingRef,
    thinkingScope,
    thinkingNativeReady,
    thinkingNativeReadyRef,
    thinkingRequestRef,
    loadTools,
    updateNewCodexSettings,
    handleModelChange,
    handleCompact,
    loadModels,
    handleToolPresetChange,
  };
}

