import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { resolveExecutionEngine } from "@/lib/execution-engine-context";
import { hasNewSessionModelPreference } from "@/lib/new-session-model-preference";
import type { LiveAssistantRunIdentity } from "@/lib/prompt-recovery";
import { getToolNamesForPreset, type ToolPreset } from "@/lib/tool-presets";
import {
  asConcreteThinkingLevel,
  createNoticeId,
  type CodexServiceTier,
  type ConcreteThinkingLevel,
  type SelectedModel,
  type ThinkingLevelOption,
} from "./session-types-and-utils";

export interface NewSessionCreatorOptions {
  isNew: boolean;
  newSessionCwd: string | null;
  toolPreset: ToolPreset;
  executionEngine: "pi" | "codex" | "acp";
  connectionId?: string | null;
  sessionIdRef: MutableRefObject<string | null>;
  ensuringNewSessionRef: MutableRefObject<Promise<string | null> | null>;
  creationRequestIdRef: MutableRefObject<string | null>;
  modelCatalogReadyRef: MutableRefObject<boolean>;
  newSessionModelOverrideRef: MutableRefObject<SelectedModel | null>;
  thinkingLevelOverrideRef: MutableRefObject<ConcreteThinkingLevel | null>;
  engineModeIdRef?: MutableRefObject<string>;
  serviceTierRef?: MutableRefObject<CodexServiceTier>;
  displayModelSnapshotRef: MutableRefObject<{ model: SelectedModel | null; thinkingLevel: ConcreteThinkingLevel | null }>;
  sessionToolsPinnedRef: MutableRefObject<boolean>;
  assistantRunIdentityRef: MutableRefObject<LiveAssistantRunIdentity | null>;
  setPendingModel: Dispatch<SetStateAction<SelectedModel | null>>;
  setNewSessionDefaultModel: Dispatch<SetStateAction<SelectedModel | null>>;
  setLiveThinkingLevel: Dispatch<SetStateAction<ConcreteThinkingLevel | null>>;
  setNewSessionThinkingLevel: Dispatch<SetStateAction<ConcreteThinkingLevel | null>>;
  setNewSessionDefaultThinkingLevel: Dispatch<SetStateAction<ConcreteThinkingLevel | null>>;
}

export function useNewSessionCreator(options: NewSessionCreatorOptions) {
  const {
    isNew,
    newSessionCwd,
    toolPreset,
    executionEngine,
    connectionId,
    sessionIdRef,
    ensuringNewSessionRef,
    creationRequestIdRef,
    modelCatalogReadyRef,
    newSessionModelOverrideRef,
    thinkingLevelOverrideRef,
    engineModeIdRef,
    serviceTierRef,
    displayModelSnapshotRef,
    sessionToolsPinnedRef,
    assistantRunIdentityRef,
    setPendingModel,
    setNewSessionDefaultModel,
    setLiveThinkingLevel,
    setNewSessionThinkingLevel,
    setNewSessionDefaultThinkingLevel,
  } = options;

  const ensureNewSession = useCallback(async () => {
    if (sessionIdRef.current) return sessionIdRef.current;
    if (!isNew || !newSessionCwd) return sessionIdRef.current;
    if (ensuringNewSessionRef.current) return ensuringNewSessionRef.current;
    if (!modelCatalogReadyRef.current && !newSessionModelOverrideRef.current && hasNewSessionModelPreference(executionEngine)) {
      throw new Error("模型列表尚未加载完成，已保留输入，请稍后重试");
    }

    const promise = (async () => {
      const isCodex = executionEngine === "codex";
      if (isCodex) creationRequestIdRef.current ??= createNoticeId();
      const explicitModel = newSessionModelOverrideRef.current;
      const explicitThinkingLevel = thinkingLevelOverrideRef.current;
      const snapshot = displayModelSnapshotRef.current;

      const selectedModel = explicitModel ?? ((isCodex || executionEngine === "acp") ? snapshot.model : null);
      const selectedThinkingLevel = explicitThinkingLevel ?? ((isCodex || executionEngine === "acp") ? snapshot.thinkingLevel : null);

      if (selectedModel) setPendingModel(selectedModel);
      const toolNames = getToolNamesForPreset(toolPreset);
      sessionToolsPinnedRef.current = toolNames !== undefined;
      const res = await fetch("/api/agent/new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd: newSessionCwd,
          engine: executionEngine,
          ...(isCodex && connectionId && connectionId !== "legacy" ? { connectionId } : {}),
          type: "ensure_session",
          ...(isCodex ? { creationRequestId: creationRequestIdRef.current } : {}),
          ...(toolNames !== undefined ? { toolNames } : {}),
          ...(selectedModel ? { provider: selectedModel.provider, modelId: selectedModel.modelId } : {}),
          ...(selectedThinkingLevel ? { thinkingLevel: selectedThinkingLevel } : {}),
          ...(executionEngine !== "pi" && engineModeIdRef?.current && engineModeIdRef.current !== "default" ? { modeId: engineModeIdRef.current } : {}),
          ...(isCodex && serviceTierRef?.current === "fast" ? { serviceTier: "fast" } : {}),
        }),
      });
      if (!res.ok) {
        const failure = await res.json().catch(() => null);
        throw new Error(typeof failure?.error === "string" && failure.error.trim() ? failure.error : `HTTP ${res.status}`);
      }
      const result = await res.json() as {
        sessionId: string;
        model?: SelectedModel | null;
        thinkingLevel?: ThinkingLevelOption;
      };
      const realId = result.sessionId;
      if (typeof realId !== "string" || !realId
        || resolveExecutionEngine(undefined, executionEngine, realId) !== executionEngine) {
        throw new Error("新会话返回的 Agent 不一致，已保留输入，请刷新后重试");
      }
      sessionIdRef.current = realId;
      assistantRunIdentityRef.current = null;
      if (result.model && newSessionModelOverrideRef.current === explicitModel) {
        setPendingModel(result.model);
        if (!explicitModel) {
          setNewSessionDefaultModel(result.model);
        }
      }
      if (result.thinkingLevel && thinkingLevelOverrideRef.current === explicitThinkingLevel) {
        setLiveThinkingLevel(asConcreteThinkingLevel(result.thinkingLevel));
        if (explicitThinkingLevel) {
          const effective = asConcreteThinkingLevel(result.thinkingLevel);
          thinkingLevelOverrideRef.current = effective;
          setNewSessionThinkingLevel(effective);
        } else {
          const effective = asConcreteThinkingLevel(result.thinkingLevel);
          setNewSessionDefaultThinkingLevel(effective);
        }
      }
      return realId;
    })();

    ensuringNewSessionRef.current = promise;
    try {
      return await promise;
    } finally {
      ensuringNewSessionRef.current = null;
    }
  }, [
    assistantRunIdentityRef,
    connectionId,
    creationRequestIdRef,
    displayModelSnapshotRef,
    ensuringNewSessionRef,
    executionEngine,
    isNew,
    modelCatalogReadyRef,
    newSessionCwd,
    newSessionModelOverrideRef,
    sessionIdRef,
    sessionToolsPinnedRef,
    setLiveThinkingLevel,
    setNewSessionDefaultModel,
    setNewSessionDefaultThinkingLevel,
    setNewSessionThinkingLevel,
    setPendingModel,
    engineModeIdRef,
    serviceTierRef,
    thinkingLevelOverrideRef,
    toolPreset,
  ]);

  return { ensureNewSession };
}
