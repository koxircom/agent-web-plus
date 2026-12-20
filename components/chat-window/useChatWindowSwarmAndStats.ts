"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { isComposerFilePasteEnabled } from "../chat-input/ChatInputMediaHelpers";
import type { AttachedImage, ChatInputHandle } from "../ChatInput";
import type { BuiltinSlashCommandResult } from "@/hooks/useAgentSession";
import { useDragDrop } from "@/hooks/useDragDrop";
import { getSharedClientEventMux } from "@/lib/client-event-mux";
import { readDurableModePreference, writeDurableModePreference, wrapPromptForDurableMode } from "@/lib/durable-mode-preference";
import { clearDraft, getDraft, type ComposerFileRecovery } from "@/lib/draft-store";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { isEnhancementPluginFastActive } from "@/lib/enhancement-settings.generated";
import { getInlineSuggestion } from "@/lib/inline-suggestion";
import { buildNativeTurnDurations, type NativeTurnDuration } from "@/lib/native-turn-duration";
import { buildNativeTurnUsages, type NativeTurnUsageValue } from "@/lib/native-turn-usage";
import { createPricingRateResolver, useUsagePricingRates } from "@/lib/client-usage-pricing";
import {
  buildActiveTurnLiveSpeed,
  buildNativeTurnSpeeds,
  type ModelSpeedMetric,
} from "@/lib/native-model-speed";
import { getQuickActionState, latestQuickReplyEntryId, refreshQuickActionSelection } from "@/lib/native-quick-reply";
import type { SessionStatsInfo } from "@/lib/pi-types";
import type { PromptSubmissionPreviewIdentity } from "@/lib/prompt-submissions";
import { unreadGeneration } from "@/lib/session-read-actions";
import { isMessageGroupAnchor } from "@/lib/message-display";
import { isBareSwarmCommandText, parseSwarmCommand } from "@/lib/swarm-command";
import { classifySessionEngine, hasEngineCapability } from "@/lib/execution-engine-capabilities";
import { SWARM_API_BASE, normalizeSwarmListResponse } from "@/lib/swarm-list-lite";
import type { AgentMessage, AssistantMessage, SessionInfo, TextContent } from "@/lib/types";

export function getUserInputText(message: AgentMessage): string | null {
  if (message.role !== "user") return null;
  if (typeof message.content === "string") {
    const text = message.content.trim();
    return text.length > 0 ? text : null;
  }
  const text = (Array.isArray(message.content) ? message.content : [])
    .filter((block): block is TextContent => Boolean(block) && block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
  return text.length > 0 ? text : null;
}

const COMPOSER_FILE_PASTE_PREFERENCES_EVENT = "pi:composer-file-paste-preferences-change";
const ENHANCEMENT_SETTINGS_STORAGE_KEY = "pi-enh-settings-v1";
const COMPOSER_FILE_PASTE_LEGACY_STORAGE_KEY = "pi-enh-plugin-composer-file-paste";

export function useComposerFilePastePreference(): boolean {
  const [enabled, setEnabled] = useState(() => isEnhancementPluginEnabled("composer-file-paste"));

  useEffect(() => {
    const syncFromRuntime = (event: Event) => {
      const value = (event as CustomEvent<{ enabled?: unknown }>).detail?.enabled;
      setEnabled(typeof value === "boolean" ? value : isEnhancementPluginEnabled("composer-file-paste"));
    };
    const syncFromStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== ENHANCEMENT_SETTINGS_STORAGE_KEY && event.key !== COMPOSER_FILE_PASTE_LEGACY_STORAGE_KEY) return;
      setEnabled(isEnhancementPluginFastActive("composer-file-paste"));
    };

    window.addEventListener(COMPOSER_FILE_PASTE_PREFERENCES_EVENT, syncFromRuntime);
    window.addEventListener("storage", syncFromStorage);
    setEnabled(isEnhancementPluginEnabled("composer-file-paste"));
    return () => {
      window.removeEventListener(COMPOSER_FILE_PASTE_PREFERENCES_EVENT, syncFromRuntime);
      window.removeEventListener("storage", syncFromStorage);
    };
  }, []);

  return enabled;
}

export function subscribeTurnNumberPreference(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", listener);
  window.addEventListener("pi-native-composer-preferences-change", listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener("pi-native-composer-preferences-change", listener);
  };
}

export function useChatWindowSwarmHandlers({
  session,
  sessionIdRef,
  cwd = null,
  isStreaming = false,
  isCodexSession,
  canAttachSwarmEvents = true,
  newSessionDraftKey,
  handleBuiltinSlashCommand,
  handleSend,
  handleSteer,
  handleFollowUp,
  handlePromptWithStreamingBehavior,
  onOpenSwarm,
  initialPrompt,
  onInitialPromptConsumed,
  loading,
  error,
}: {
  session: SessionInfo | null;
  sessionIdRef: RefObject<string | null>;
  cwd?: string | null;
  isStreaming?: boolean;
  isCodexSession: boolean;
  canAttachSwarmEvents?: boolean;
  newSessionDraftKey: string | null;
  handleBuiltinSlashCommand?: (text: string) => Promise<BuiltinSlashCommandResult>;
  handleSend: (message: string, images?: AttachedImage[], recovery?: ComposerFileRecovery) => Promise<void>;
  handleSteer: (message: string, images?: AttachedImage[], onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void, recovery?: ComposerFileRecovery) => Promise<boolean | void>;
  handleFollowUp: (message: string, images?: AttachedImage[], onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void, recovery?: ComposerFileRecovery) => Promise<boolean | void>;
  handlePromptWithStreamingBehavior: (message: string, behavior: "steer" | "followUp", images?: AttachedImage[], onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void, recovery?: ComposerFileRecovery) => Promise<boolean | void>;
  onOpenSwarm?: (swarmId?: string | null, anchorEl?: HTMLElement | null, options?: { openCreate?: boolean }) => void;
  initialPrompt?: string;
  onInitialPromptConsumed?: () => void;
  loading: boolean;
  error: string | null;
}) {
  const onOpenSwarmRef = useRef(onOpenSwarm);
  onOpenSwarmRef.current = onOpenSwarm;

  useEffect(() => {
    const handleWindowSwarmOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ swarmId?: unknown }>).detail;
      const swarmId = typeof detail?.swarmId === "string" && detail.swarmId.trim() ? detail.swarmId.trim() : null;
      onOpenSwarmRef.current?.(swarmId);
    };
    window.addEventListener("pi-web:swarm-panel-open", handleWindowSwarmOpen);
    let unsubMux: (() => void) | undefined;
    const activeSid = session?.id;
    if (activeSid && !isCodexSession && canAttachSwarmEvents) {
      try {
        unsubMux = getSharedClientEventMux().subscribe(`agent:${activeSid}`, {
          onEvent(delivered) {
            const data = delivered?.data;
            if (!data || typeof data !== "object") return;
            const record = data as { type?: unknown; swarmId?: unknown };
            if (record.type !== "swarm_panel_open") return;
            const swarmId = typeof record.swarmId === "string" && record.swarmId.trim() ? record.swarmId.trim() : null;
            onOpenSwarmRef.current?.(swarmId);
          },
        });
      } catch {
        // Optional multiplex hook; direct send fallback still opens SwarmPanel.
      }
    }
    return () => {
      window.removeEventListener("pi-web:swarm-panel-open", handleWindowSwarmOpen);
      unsubMux?.();
    };
  }, [canAttachSwarmEvents, isCodexSession, session?.id]);

  const openSwarmForStartedCommand = useCallback(async (goal: string) => {
    try {
      const activeSid = sessionIdRef.current ?? session?.id ?? null;
      const query = activeSid ? `?sessionId=${encodeURIComponent(activeSid)}` : "";
      const res = await fetch(`${SWARM_API_BASE}${query}`, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        const json = await res.json();
        const boards = normalizeSwarmListResponse(json);
        const matched = activeSid
          ? (boards.find((b) => b.parentSessionId === activeSid && (b.goal === goal || b.title === goal))
            ?? boards.find((b) => b.parentSessionId === activeSid))
          : (boards.find((b) => b.goal === goal || b.title === goal) ?? boards[0]);
        onOpenSwarmRef.current?.(matched?.id ?? null);
        return;
      }
    } catch {
      // Still open SwarmPanel even if the board list lookup fails.
    }
    onOpenSwarmRef.current?.(null);
  }, [session?.id, sessionIdRef]);

  const maybeOpenSwarmForMessage = useCallback((message: string, images?: AttachedImage[]) => {
    if (images?.length) return;
    const parsed = parseSwarmCommand(message);
    if (parsed?.kind === "start") {
      void openSwarmForStartedCommand(parsed.goal);
    }
  }, [openSwarmForStartedCommand]);

  const handleComposerBuiltinCommand = useCallback(async (text: string): Promise<BuiltinSlashCommandResult> => {
    const trimmed = text.trim();
    const handoffMatch = /^\/handoff(?:\s+([\s\S]+))?$/i.exec(trimmed);
    if (handoffMatch) {
      const activeSid = sessionIdRef.current ?? session?.id ?? null;
      if (isCodexSession || !activeSid || !hasEngineCapability(activeSid, "supportsHandoff")) return { handled: false };
      window.dispatchEvent(new CustomEvent("pi-web:open-handoff-modal", {
        detail: {
          sessionId: activeSid,
          title: session?.name || session?.firstMessage,
          initialFocus: (handoffMatch[1] ?? "").trim(),
        },
      }));
      return { handled: true };
    }
    if (/^\/share(?:\s+.*)?$/i.test(trimmed)) {
      const activeSid = sessionIdRef.current ?? session?.id ?? null;
      if (isCodexSession || !activeSid || !hasEngineCapability(activeSid, "supportsShare")) return { handled: false };
      window.dispatchEvent(new CustomEvent("pi-web:open-share-modal", {
        detail: {
          sessionId: activeSid,
          title: session?.name || session?.firstMessage,
        },
      }));
      return { handled: true };
    }
    if (isBareSwarmCommandText(text)) {
      onOpenSwarmRef.current?.(null, undefined, { openCreate: true });
      return { handled: true };
    }
    const parsedSwarm = parseSwarmCommand(text);
    if (parsedSwarm) {
      if (parsedSwarm.kind === "status" || parsedSwarm.kind === "help") {
        onOpenSwarmRef.current?.(parsedSwarm.kind === "status" ? (parsedSwarm.swarmId ?? null) : null);
        return { handled: true };
      }
      if (parsedSwarm.kind === "start" && (isStreaming || isCodexSession || !session?.id)) {
        try {
          const activeSid = sessionIdRef.current ?? session?.id ?? null;
          const chain = parsedSwarm.options.chain?.trim() || undefined;
          const autoPlan = parsedSwarm.options.autoPlan === true
            || (parsedSwarm.options.autoPlan !== false && !chain && !parsedSwarm.options.workers?.length && !parsedSwarm.options.gateCommand && !parsedSwarm.options.gateExpect);
          const res = await fetch(SWARM_API_BASE, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({
              goal: parsedSwarm.goal,
              ...(activeSid ? { parentSessionId: activeSid } : {}),
              ...(cwd ? { cwd } : {}),
              maxConcurrency: parsedSwarm.options.maxConcurrency,
              isolation: parsedSwarm.options.isolation,
              ...(parsedSwarm.options.executionBackend ? { executionBackend: parsedSwarm.options.executionBackend } : {}),
              ...(chain ? { chain } : {}),
              autoPlan,
              autoStart: true,
            }),
          });
          if (res.ok) {
            const created = await res.json().catch(() => null);
            const swarmId = typeof created?.swarm?.id === "string"
              ? created.swarm.id
              : typeof created?.board?.id === "string"
                ? created.board.id
                : null;
            onOpenSwarmRef.current?.(swarmId);
            return { handled: true };
          }
        } catch {
          // Fall through to opening the Swarm creation panel so the user gets immediate feedback.
        }
        onOpenSwarmRef.current?.(null, undefined, { openCreate: true });
        return { handled: true };
      }
    }
    if (isCodexSession || !handleBuiltinSlashCommand) {
      return { handled: false };
    }
    return await handleBuiltinSlashCommand(text);
  }, [cwd, handleBuiltinSlashCommand, isCodexSession, isStreaming, session?.id, sessionIdRef]);

  const activeDurableSessionKey = isCodexSession ? null : (session?.id ?? newSessionDraftKey ?? null);
  const [durableModeEnabled, setDurableModeEnabled] = useState<boolean>(() => (
    isCodexSession ? false : readDurableModePreference(session?.id ?? newSessionDraftKey ?? null)
  ));
  useEffect(() => {
    if (isCodexSession) {
      setDurableModeEnabled(false);
      return;
    }
    setDurableModeEnabled(readDurableModePreference(activeDurableSessionKey));
  }, [isCodexSession, activeDurableSessionKey]);
  const handleDurableModeChange = useCallback((next: boolean) => {
    if (isCodexSession) return;
    setDurableModeEnabled(next);
    writeDurableModePreference(activeDurableSessionKey, next);
  }, [isCodexSession, activeDurableSessionKey]);

  const handleComposerSend = useCallback(async (message: string, images?: AttachedImage[], recovery?: ComposerFileRecovery) => {
    const dispatchedMessage = !isCodexSession && durableModeEnabled
      ? wrapPromptForDurableMode(message, true)
      : message;
    await handleSend(dispatchedMessage, images, recovery);
    maybeOpenSwarmForMessage(message, images);
  }, [durableModeEnabled, handleSend, isCodexSession, maybeOpenSwarmForMessage]);

  const handleComposerSteer = useCallback(async (
    message: string,
    images?: AttachedImage[],
    onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void,
    recovery?: ComposerFileRecovery,
  ) => {
    const res = await handleSteer(message, images, onRegistered, recovery);
    maybeOpenSwarmForMessage(message, images);
    return res;
  }, [handleSteer, maybeOpenSwarmForMessage]);

  const handleComposerFollowUp = useCallback(async (
    message: string,
    images?: AttachedImage[],
    onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void,
    recovery?: ComposerFileRecovery,
  ) => {
    const res = await handleFollowUp(message, images, onRegistered, recovery);
    maybeOpenSwarmForMessage(message, images);
    return res;
  }, [handleFollowUp, maybeOpenSwarmForMessage]);

  const handleComposerStreamingPrompt = useCallback(async (
    message: string,
    behavior: "steer" | "followUp",
    images?: AttachedImage[],
    onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void,
    recovery?: ComposerFileRecovery,
  ) => {
    const res = await handlePromptWithStreamingBehavior(message, behavior, images, onRegistered, recovery);
    maybeOpenSwarmForMessage(message, images);
    return res;
  }, [handlePromptWithStreamingBehavior, maybeOpenSwarmForMessage]);

  const initialPromptSentRef = useRef(false);
  useEffect(() => {
    if (loading || error || !initialPrompt || initialPromptSentRef.current) return;
    initialPromptSentRef.current = true;
    onInitialPromptConsumed?.();
    void handleSend(initialPrompt);
  }, [initialPrompt, loading, error, handleSend, onInitialPromptConsumed]);

  useEffect(() => {
    const sid = session?.id;
    if (loading || error || !sid || isCodexSession || typeof window === "undefined") return;
    const autoSendKey = `pi-web:handoff-autosend:${sid}`;
    let shouldAutoSend = false;
    try {
      shouldAutoSend = window.sessionStorage.getItem(autoSendKey) === "1";
      if (shouldAutoSend) window.sessionStorage.removeItem(autoSendKey);
    } catch {
      return;
    }
    if (!shouldAutoSend) return;
    const draft = getDraft(sid);
    const text = draft?.value?.trim();
    if (!text) return;
    clearDraft(sid);
    void handleSend(text);
  }, [session?.id, loading, error, isCodexSession, handleSend]);


  return {
    durableModeEnabled,
    handleDurableModeChange,
    handleComposerBuiltinCommand,
    handleComposerSend,
    handleComposerSteer,
    handleComposerFollowUp,
    handleComposerStreamingPrompt,
  };
}

function mergeServerTurnMetrics<T>(
  computed: Map<string, T>,
  serverMap: Record<string, T> | undefined,
  entryIds: string[],
  protectedTurnStartIndex: number,
): Map<string, T> {
  if (!serverMap) return computed;
  const merged = new Map(computed);
  for (let index = 0; index < protectedTurnStartIndex; index += 1) {
    const entryId = entryIds[index];
    if (!entryId || merged.has(entryId)) continue;
    const serverValue = serverMap[entryId];
    if (serverValue) merged.set(entryId, serverValue);
  }
  return merged;
}

export function useChatWindowStatsAndMeta({
  session,
  sessionIdRef,
  isCodexSession,
  isAcpSession = false,
  dataSessionId,
  loading,
  historySyncing,
  error,
  mobileNavigationOpen,
  renderedContentKey,
  messages,
  entryIds,
  hasEarlierMessages,
  serverTurnDurations,
  serverTurnUsages,
  serverTurnSpeeds,
  streamingMessage,
  liveTurnMetrics,
  isStreaming = false,
  agentRunning,
  sessionBusy,
  currentPromptSessionId,
  sessionStats,
  onSessionStatsChange,
  contextUsage,
  onContextUsageChange,
  chatInputRef,
}: {
  session: SessionInfo | null;
  sessionIdRef: RefObject<string | null>;
  isCodexSession: boolean;
  isAcpSession?: boolean;
  dataSessionId?: string | null;
  loading: boolean;
  historySyncing: boolean;
  error: string | null;
  mobileNavigationOpen: boolean;
  renderedContentKey: string;
  messages: AgentMessage[];
  entryIds: string[];
  hasEarlierMessages: boolean;
  serverTurnDurations?: Record<string, NativeTurnDuration>;
  serverTurnUsages?: Record<string, NativeTurnUsageValue>;
  serverTurnSpeeds?: Record<string, ModelSpeedMetric>;
  streamingMessage?: AssistantMessage | null;
  liveTurnMetrics?: import("@/lib/native-model-speed").LiveTurnSpeedMetrics | null;
  isStreaming?: boolean;
  agentRunning: boolean;
  sessionBusy: boolean;
  currentPromptSessionId: string | null;
  sessionStats: SessionStatsInfo | null;
  onSessionStatsChange?: (stats: SessionStatsInfo | null) => void;
  contextUsage: { percent: number | null; contextWindow: number; tokens: number | null; postCompaction?: boolean; compactedFromTokens?: number | null; isEstimate?: boolean } | null;
  onContextUsageChange?: (usage: { percent: number | null; contextWindow: number; tokens: number | null; postCompaction?: boolean; compactedFromTokens?: number | null; isEstimate?: boolean } | null) => void;
  chatInputRef?: RefObject<ChatInputHandle | null>;
}) {
  const renderedUnreadGeneration = useMemo(() => unreadGeneration(session?.id ?? ""), [session?.id, renderedContentKey]);
  useEffect(() => {
    const id = session?.id;
    const viewed = () => {
      if (!id || loading || historySyncing || error || dataSessionId !== id || mobileNavigationOpen || document.visibilityState !== "visible") return;
      const engine = classifySessionEngine(id, isCodexSession ? "codex" : isAcpSession ? "acp" : "pi");
      window.dispatchEvent(new CustomEvent("pi-web-session-content-viewed", { detail: { sessionId: id, engine, generation: renderedUnreadGeneration } }));
    };
    // After commit; cached content for another session and failed loads never mark read.
    const frame = requestAnimationFrame(viewed);
    document.addEventListener("visibilitychange", viewed);
    window.addEventListener("pi-web-unread-hydrated", viewed);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("visibilitychange", viewed); window.removeEventListener("pi-web-unread-hydrated", viewed); };
  }, [session?.id, dataSessionId, loading, historySyncing, error, messages.length, mobileNavigationOpen, isCodexSession, isAcpSession, renderedUnreadGeneration]);
  const quickReplyEntryId = useMemo(() => {
    if (!currentPromptSessionId || dataSessionId !== currentPromptSessionId || loading || historySyncing || error) return null;
    return latestQuickReplyEntryId(messages, entryIds);
  }, [currentPromptSessionId, dataSessionId, loading, historySyncing, error, messages, entryIds]);
  useEffect(() => {
    if (!currentPromptSessionId || !quickReplyEntryId || sessionBusy) return;
    if (!isEnhancementPluginFastActive("quick-action-buttons")) return;
    const state = getQuickActionState();
    if (state.sessionId === currentPromptSessionId && state.selection?.assistantEntryId === quickReplyEntryId) return;
    void refreshQuickActionSelection({
      sessionId: currentPromptSessionId,
      assistantEntryId: quickReplyEntryId,
      isBusy: sessionBusy,
    });
  }, [currentPromptSessionId, quickReplyEntryId, sessionBusy]);
  const statsKey = sessionStats
    ? [
      sessionStats.sessionId,
      sessionStats.sessionFile ?? "",
      sessionStats.sessionName ?? "",
      sessionStats.userMessages,
      sessionStats.assistantMessages,
      sessionStats.toolCalls,
      sessionStats.toolResults,
      sessionStats.totalMessages,
      sessionStats.tokens.input,
      sessionStats.tokens.output,
      sessionStats.tokens.cacheRead,
      sessionStats.tokens.cacheWrite,
      sessionStats.tokens.total,
      sessionStats.tokenUsageAvailable ?? "native",
      sessionStats.messageCountsScope ?? "complete",
      sessionStats.cost ?? 0,
      sessionStats.totalActiveMs ?? 0,
      sessionStats.contextUsageUnavailableReason ?? "",
    ].join("|")
    : null;
  const sessionStatsRef = useRef(sessionStats);
  sessionStatsRef.current = sessionStats;
  useEffect(() => {
    onSessionStatsChange?.(sessionStatsRef.current);
  }, [statsKey, onSessionStatsChange]);
  useEffect(() => () => { onSessionStatsChange?.(null); }, [onSessionStatsChange]);

  // Push context usage up to AppShell as well.
  const ctxKey = contextUsage
    ? `${contextUsage.percent ?? "null"}|${contextUsage.contextWindow}|${contextUsage.tokens ?? "null"}|${contextUsage.postCompaction ? "1" : "0"}|${contextUsage.compactedFromTokens ?? "null"}|${contextUsage.isEstimate ? "1" : "0"}`
    : null;
  const contextUsageRef = useRef(contextUsage);
  contextUsageRef.current = contextUsage;
  useEffect(() => {
    onContextUsageChange?.(contextUsageRef.current);
  }, [ctxKey, onContextUsageChange]);
  useEffect(() => () => { onContextUsageChange?.(null); }, [onContextUsageChange]);

  const onDrop = useCallback((files: File[], sessionRef?: import("@/lib/session-reference-target").SessionReferenceTarget, mention?: string) => {
    if (sessionRef) {
      chatInputRef?.current?.addSessionReference(sessionRef);
      return;
    }
    if (mention) {
      chatInputRef?.current?.insertText(mention);
      return;
    }
    const acceptedFiles = isComposerFilePasteEnabled()
      ? files
      : files.filter((file) => file.type.startsWith("image/"));
    if (!acceptedFiles.length) return;
    chatInputRef?.current?.addImages(acceptedFiles);
  }, [chatInputRef]);

  const { isDragOver, handleDragEnter, handleDragOver, handleDragLeave, handleDrop } = useDragDrop(onDrop);

  const visibleMessages = messages.filter((m) => isMessageGroupAnchor(m) || m.role === "assistant");
  const protectedTurnStartIndex = useMemo(() => {
    if (!agentRunning) return messages.length;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.role === "user") return index;
    }
    return 0;
  }, [agentRunning, messages]);
  const turnDurations = useMemo(() => mergeServerTurnMetrics(
    buildNativeTurnDurations(messages, entryIds, {
      engine: isCodexSession ? "codex" : "pi",
      hasEarlier: hasEarlierMessages,
      isRunning: agentRunning,
    }),
    serverTurnDurations,
    entryIds,
    protectedTurnStartIndex,
  ), [messages, entryIds, hasEarlierMessages, agentRunning, isCodexSession, serverTurnDurations, protectedTurnStartIndex]);
  const pricingRates = useUsagePricingRates();
  const turnUsages = useMemo(() => mergeServerTurnMetrics(
    buildNativeTurnUsages(messages, entryIds, {
      hasEarlier: hasEarlierMessages,
      isRunning: agentRunning,
      resolveRate: createPricingRateResolver(pricingRates),
    }),
    serverTurnUsages,
    entryIds,
    protectedTurnStartIndex,
  ), [messages, entryIds, hasEarlierMessages, agentRunning, serverTurnUsages, protectedTurnStartIndex, pricingRates]);
  const turnSpeeds = useMemo(() => mergeServerTurnMetrics(
    buildNativeTurnSpeeds(messages, entryIds, {
      hasEarlier: hasEarlierMessages,
      isRunning: agentRunning,
    }),
    serverTurnSpeeds,
    entryIds,
    protectedTurnStartIndex,
  ), [messages, entryIds, hasEarlierMessages, agentRunning, serverTurnSpeeds, protectedTurnStartIndex]);

  const activeStreamingRef = useRef<AssistantMessage | null>(null);
  const streamingStartedAtRef = useRef<number>(0);
  const [liveSpeedNow, setLiveSpeedNow] = useState<number>(0);

  useLayoutEffect(() => {
    if (agentRunning && isStreaming && streamingMessage) {
      const prev = activeStreamingRef.current;
      if (!prev || (streamingMessage.timestamp !== undefined && streamingMessage.timestamp !== prev.timestamp)) {
        streamingStartedAtRef.current = Date.now();
      }
      activeStreamingRef.current = streamingMessage;
    } else {
      activeStreamingRef.current = null;
      streamingStartedAtRef.current = 0;
    }
  }, [agentRunning, isStreaming, streamingMessage]);

  useEffect(() => {
    if (!agentRunning) return;
    setLiveSpeedNow(Date.now());
    if (!isStreaming) return;
    const id = setInterval(() => {
      setLiveSpeedNow(Date.now());
    }, 400);
    return () => clearInterval(id);
  }, [agentRunning, isStreaming, messages.length]);

  const liveTurnSpeed = useMemo(() => {
    if (!agentRunning) return null;
    return buildActiveTurnLiveSpeed(messages, isStreaming ? streamingMessage : null, {
      now: liveSpeedNow > 0 ? liveSpeedNow : undefined,
      streamingStartedAt: streamingStartedAtRef.current,
      isRunning: agentRunning,
      liveTurnMetrics: liveTurnMetrics ?? null,
    });
  }, [agentRunning, messages, isStreaming, streamingMessage, liveSpeedNow, liveTurnMetrics]);
  // Stable Map identity: `messages` doesn't change during streaming updates
  const inlineSuggestion = useMemo(() => loading || error || sessionBusy || !sessionIdRef.current
    ? null : getInlineSuggestion(messages, entryIds, sessionIdRef.current),
  [loading, error, sessionBusy, messages, entryIds, sessionIdRef]);
  const inputHistory = useMemo(() => {
    const seen = new Set<string>();
    const history: string[] = [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const text = getUserInputText(messages[i]);
      if (!text || seen.has(text)) continue;
      seen.add(text);
      history.push(text);
      if (history.length >= 50) break;
    }
    return history.reverse();
  }, [messages]);

  return {
    quickReplyEntryId,
    isDragOver,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    turnDurations,
    turnUsages,
    turnSpeeds,
    liveTurnSpeed,
    inlineSuggestion,
    inputHistory,
  };
}
