"use client";

import { NativeCodeScanPre } from "./NativeCodeScanPre";
import { NativeLiveStopwatch } from "./NativeLiveStopwatch";
import { renderedReadContentKey } from "@/lib/session-read-actions";

import { observedLivePiPromptRequestIds, observedPromptRequestIds, selectComposerQueueRetainedSubmissions } from "@/lib/prompt-observation";
import { discardPromptSubmission, discardPromptSubmissionsForSession, getPendingPromptSubmissions, type PendingPromptSubmission } from "@/lib/prompt-submissions";
import { userMessageRequestId } from "@/lib/prompt-recovery";
import { SESSION_LOAD_TIMEOUT_ERROR, SESSION_LOAD_CHANGING_ERROR } from "@/lib/session-load-deadline";
import { detectInterruptedTurn } from "@/lib/interrupted-turn";

import { registerAbortHandler, unregisterAbortHandler } from "@/hooks/useKeyboardShortcuts";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import dynamic from "next/dynamic";
import type { AgentMessage, AssistantContentBlock, AssistantMessage, BashExecutionMessage, BlockingExtensionUiRequest, SessionInfo, SessionTreeNode, ToolResultMessage, UserMessage } from "@/lib/types";
import { isHiddenCustomMessage, isMessageGroupAnchor, sumCost } from "@/lib/message-display";
import { getTranscriptNotices, summarizeCacheMisses } from "@/lib/transcript-notices";
import { TranscriptNoticeLines } from "./TranscriptNotices";
import type { FileLinkTarget } from "@/lib/file-links";
import { extractTurnWrittenFiles, type WrittenFile } from "@/lib/turn-written-files";
import { LiveTurnSpeedBadge, MessageView } from "./MessageView";
import { preloadMarkdownRenderer } from "./MarkdownBody";
import { ChatInput, type AttachedImage, type ChatInputHandle } from "./ChatInput";
import type { ComposerQueueImageAttachment } from "./ComposerQueue";
import type { DeliveredUserMessage } from "@/lib/composer-queue-identity";
import { useHistoryImageAdder } from "@/hooks/useHistoryImageAdder";
import { ChatScrollToBottom } from "./ChatScrollToBottom";
import { useI18n } from "@/hooks/useI18n";
import { useAgentSession, type AgentPhase } from "@/hooks/useAgentSession";
import { useChatViewEnhancements } from "@/hooks/useChatViewEnhancements";
import { WebCardContext, type WebCardContextValue } from "@/components/web-card-context";
import { useWebCards } from "@/hooks/useWebCards";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useChatColumnInset } from "@/hooks/useChatColumnInset";
import { useScrollbarVisibility } from "@/hooks/useScrollbarVisibility";
import type { SessionStatsInfo } from "@/lib/pi-types";
import type { DebugClientSession } from "@/lib/debug-types";
import type { SettingsSection } from "@/lib/settings-navigation";
import type { ChatScrollPosition } from "@/lib/chat-scroll-position";
import {
  computeVirtualWindow,
  VIRTUAL_WINDOW_THRESHOLD,
} from "@/lib/chat-virtual-window";
import {
  installNativeProcessCollapseFlag,
} from "@/lib/enhancement-chat-bridge";
import { isEnhancementPluginFastActive } from "@/lib/enhancement-settings.generated";
import { reconcileSubagentStatus } from "@/lib/subagent-session-snapshot";
import { buildChatRenderPlanState, type MessagePlan, type RenderPlan } from "./chat-window/chat-render-plans";
import { ChatSessionFindBar } from "./chat-window/ChatSessionFindBar";
import { handleSubagentViewEscape } from "./chat-window/subagent-escape";
import {
  applySessionFindHighlights,
  clearSessionFindHighlights,
  findInLoadedMessages,
  mergeRemoteSessionFindMatches,
} from "@/lib/chat-session-find";
import { computeUserTurnNumbers } from "@/lib/turn-number";
import {
  PROCESS_SUBAGENT_DURATION_STYLE,
  PROCESS_DETAILS_WRAPPER_STYLE,
  ProcessDurationBadge,
  ProcessDetailsGroup,
} from "./chat-window/ProcessDetailsGroup";
import {
  ExtensionDialog,
  ExtensionCustomPanel,
} from "./chat-window/ExtensionPanels";
import { EngineBrandLockup, EngineMarkIcon } from "./EngineMarkIcon";
import { ModelSelector, type ModelSelectorOption } from "./ModelSelector";
import {
  ChatMinimapLayer,
  ChatVirtualPlaceholder,
  DragDropOverlay,
  SessionLoadErrorCard,
} from "./chat-window/ChatWindowOverlays";
import {
  resolveComposerRuntimeStatus,
  selectInlineStatusBarNotice,
  type ComposerRuntimeActionId,
} from "@/lib/composer-status-bar";
import { PendingSessionRecoveryCard } from "./chat-window/PendingSessionRecoveryCard";
import { ComposerEngineDraftCopyButton } from "./chat-window/ComposerEngineDraftCopyButton";
import type { ChatDraft } from "@/lib/draft-store";
import {
  QuoteSelectionToolbar,
  useChatWindowMobileBlankTap,
  useChatWindowQuoteAndSelection,
} from "./chat-window/QuoteSelectionToolbar";
import {
  CHAT_MINIMAP_RESTING_GUTTER,
  CHAT_MINIMAP_WIDTH,
  useChatWindowScrollAndHistory,
} from "./chat-window/useChatWindowScrollAndHistory";
import {
  subscribeTurnNumberPreference,
  useChatWindowStatsAndMeta,
  useChatWindowSwarmHandlers,
  useComposerFilePastePreference,
} from "./chat-window/useChatWindowSwarmAndStats";

export {
  PROCESS_SUBAGENT_DURATION_STYLE,
  PROCESS_DETAILS_WRAPPER_STYLE,
  ProcessDurationBadge,
  ProcessDetailsGroup,
};

const SessionUploadRecords = dynamic(() => import("./SessionUploadRecords").then((module) => module.SessionUploadRecords), {
  ssr: false,
});

const AskUserSurface = dynamic(() => import("./AskUserPanel").then((module) => module.AskUserSurface), {
  ssr: false,
});

const AskUserTextPanel = dynamic(() => import("./AskUserPanel").then((module) => module.AskUserTextPanel), {
  ssr: false,
});

const NewSessionBrandHeader = dynamic(() => import("./NewSessionBrandHeader").then((module) => module.NewSessionBrandHeader), {
  ssr: false,
  loading: () => <div aria-hidden="true" style={{ minHeight: 84 }} />,
});

const NoticeShelf = dynamic(() => import("./NoticeShelf").then((module) => module.NoticeShelf), {
  ssr: false,
});

const ResizableInteraction = dynamic(() => import("./ResizableInteraction").then((module) => module.ResizableInteraction), {
  ssr: false,
});

const ExtensionStatusBar = dynamic(() => import("./ExtensionStatusBar").then((module) => module.ExtensionStatusBar), {
  ssr: false,
});

const NativeQuoteAnnotations = dynamic(() => import("./NativeQuoteAnnotations").then((module) => module.NativeQuoteAnnotations), {
  ssr: false,
});
const StagedEditCard = dynamic(() => import("./StagedEditCard").then((module) => ({ default: module.StagedEditCard })), {
  ssr: false,
});

function useMessageRefs(count: number): React.RefObject<(HTMLDivElement | null)[]> {
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  refs.current = Array(count).fill(null).map((_, i) => refs.current[i] ?? null);
  return refs;
}


export interface ComposerProjectOption {
  cwd: string;
  label: string;
  projectRoot?: string | null;
  projectKey?: string | null;
}

interface Props {
  session: SessionInfo | null;
  executionEngine?: "pi" | "codex" | "acp";
  codexEnabled?: boolean;
  acpEnabled?: boolean;
  onExecutionEngineChange?: (engine: "pi" | "codex" | "acp") => Promise<void> | void;
  projectOptions?: ComposerProjectOption[];
  onSelectProjectCwd?: (cwd: string, projectRoot?: string | null, projectKey?: string | null) => void;
  connectionId?: string | null;
  mobileNavigationOpen?: boolean;
  onMobileNavigationOpenChange?: (open: boolean) => void;
  searchTarget?: { sessionId: string; entryId: string; blockIndex?: number } | null;
  onSearchTargetHandled?: (target: { sessionId: string; entryId: string }) => void;
  initialScrollPosition?: ChatScrollPosition | null;
  onScrollPositionChange?: (sessionId: string, position: ChatScrollPosition) => void;
  sessionRunning?: boolean;
  newSessionCwd: string | null;
  newSessionDraftKey: string | null;
  onAgentEnd?: () => void;
  onAttentionNeeded?: (request: BlockingExtensionUiRequest) => void;
  onSessionCreated?: (session: SessionInfo, sourceDraftKey: string) => void;
  onSessionSubmissionChange?: (sourceDraftKey: string, session: SessionInfo | null) => void;
  onDiscardPendingSession?: (sessionId: string) => void;
  onPendingSessionRejected?: (sessionId: string) => void;
  onDiscardSavedPrompt?: (submission: PendingPromptSubmission) => void;
  onSessionForked?: (newSessionId: string) => void;
  modelsRefreshKey?: number;
  initialModelNames?: Record<string, string>;
  sessionRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void, locked: boolean) => void;
  onDebugSnapshotReaderChange?: (reader: (() => DebugClientSession) | null) => void;
  onSessionStatsChange?: (stats: SessionStatsInfo | null) => void;
  onSessionStatsPanelOpen?: () => void;
  /** Opens Settings on a section: a bare `/mcp` that pi's built-in MCP extension owns opens Settings › MCP. */
  onOpenSettings?: (section: SettingsSection) => void;
  onContextUsageChange?: (usage: { percent: number | null; contextWindow: number; tokens: number | null; postCompaction?: boolean; compactedFromTokens?: number | null; isEstimate?: boolean } | null) => void;
  onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenCheckpoints?: (targetTurnId?: string | null) => void;
  onOpenSwarm?: (swarmId?: string | null, anchorEl?: HTMLElement | null, options?: { openCreate?: boolean }) => void;
  onAskInNewChat?: (prompt: string, sourceSessionId: string, sourceEntryId: string) => Promise<void>;
  quoteSelectionEnabled?: boolean;
  initialPrompt?: string;
  onInitialPromptConsumed?: () => void;
  /** Completion sound state + controls, owned by AppShell so tasks finishing in
   *  a non-active workspace can still ring. */
  soundEnabled?: boolean;
  onSoundToggle?: () => void;
  playDoneSound?: () => void;
  unlockAudio?: () => void;
  sidebarCollapsed?: boolean;
  collapsedTitle?: string | null;
  onExpandSidebar?: () => void;
  parentSession?: { id: string; title: string } | null;
  onReturnToParent?: (parentId: string) => void;
}

function phaseLabel(phase: AgentPhase, t: (key: string, params?: Record<string, string | number>) => string): string | null {
  if (phase?.kind === "running_tools") {
    return t("chat.runningTool");
  }
  if (phase?.kind === "stopping") return t("chat.stopping");
  if (phase?.kind === "waiting_followup") return "消息发送中，等待继续";
  if (phase?.kind === "waiting_model") return t("chat.waitingModel");
  if (phase?.kind === "running_command") return t("chat.runningCommand");
  return null;
}

const CHAT_COLUMN_PADDING = 16;

const NOOP_PLAY_DONE_SOUND = () => {};

export const ChatWindow = memo(function ChatWindow({ mobileNavigationOpen = false, onMobileNavigationOpenChange, session, executionEngine = "pi", connectionId, searchTarget, onSearchTargetHandled, initialScrollPosition, onScrollPositionChange, sessionRunning, newSessionCwd, newSessionDraftKey, onAgentEnd, onAttentionNeeded, onSessionCreated, onSessionSubmissionChange, onDiscardPendingSession, onPendingSessionRejected, onDiscardSavedPrompt, onSessionForked, modelsRefreshKey, initialModelNames, sessionRefreshKey, chatInputRef, onBranchDataChange, onDebugSnapshotReaderChange, onSessionStatsChange, onSessionStatsPanelOpen, onOpenSettings, onContextUsageChange, onOpenFile, onOpenSession, onOpenCheckpoints, onOpenSwarm, onAskInNewChat, quoteSelectionEnabled = false, initialPrompt, onInitialPromptConsumed, soundEnabled = true, onSoundToggle, playDoneSound = NOOP_PLAY_DONE_SOUND, unlockAudio, sidebarCollapsed, collapsedTitle, onExpandSidebar, parentSession = null, onReturnToParent, codexEnabled = false, acpEnabled = false, projectOptions = [], onExecutionEngineChange, onSelectProjectCwd }: Props) {
  const { t, locale } = useI18n();
  const localChatInputRef = useRef<ChatInputHandle | null>(null);
  const imageComposerRef = chatInputRef ?? localChatInputRef;
  const handleCopyFromOtherEngineDraft = useCallback((draft: ChatDraft) => {
    return Boolean(imageComposerRef.current?.mergeExternalDraft(draft));
  }, [imageComposerRef]);
  const addHistoryImage = useHistoryImageAdder(session?.id ?? newSessionDraftKey ?? undefined, imageComposerRef);
  const isMobile = useIsMobile();
  const composerFilePasteEnabled = useComposerFilePastePreference();
  const isCodexSession = executionEngine === "codex" || session?.id.startsWith("codex:") === true;
  const isAcpSession = executionEngine === "acp" || session?.id.startsWith("acp:") === true;
  const {
    closeMobileNavigation,
    resetBlankTap,
    handleBlankPointerDown,
    handleBlankPointerMove,
    handleBlankPointerUp,
  } = useChatWindowMobileBlankTap({
    sessionId: session?.id,
    newSessionDraftKey,
    isMobile,
    mobileNavigationOpen,
    onMobileNavigationOpenChange,
  });

  useEffect(() => {
    installNativeProcessCollapseFlag();
  }, []);
  const completionNotificationsEnabled = session?.relation?.kind !== "subagent";

  // Wrap onAgentEnd to play the completion sound. This is more reliable than
  // wrapping handleAgentEventRef because useAgentSession overwrites that ref
  // on every render (it syncs the latest callback), which would blow away an
  // externally-installed wrapper after the first re-render.
  const playDoneSoundRef = useRef(playDoneSound);
  playDoneSoundRef.current = playDoneSound;
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;
  const extensionDialogShownRef = useRef(false);
  const wrappedOnAgentEnd = useCallback(() => {
    if (completionNotificationsEnabled && soundEnabledRef.current) {
      playDoneSoundRef.current();
    }
    onAgentEnd?.();
  }, [completionNotificationsEnabled, onAgentEnd]);

  // 稳定化 onEditContent 引用，配合 React.memo 防止历史消息重渲染
  const onOpenSwarmRef = useRef(onOpenSwarm);
  onOpenSwarmRef.current = onOpenSwarm;
  const onReturnToParentRef = useRef(onReturnToParent);
  onReturnToParentRef.current = onReturnToParent;

  const handleEditContent = useCallback((message: UserMessage) => {
    chatInputRef?.current?.replaceMessage(message);
  }, [chatInputRef]);

  const initialScrollPositionRef = useRef(searchTarget ? null : initialScrollPosition ?? null);
  const [pendingScrollRestore, setPendingScrollRestore] = useState<Extract<ChatScrollPosition, { atBottom: false }> | null>(() => {
    const position = initialScrollPositionRef.current;
    return position && !position.atBottom ? position : null;
  });
  const [revealedScrollRestore, setRevealedScrollRestore] = useState<Extract<ChatScrollPosition, { atBottom: false }> | null>(null);
  const [restoreAnchorReady, setRestoreAnchorReady] = useState(false);

  const handleSessionDeletedFromHook = useCallback((deletedId: string) => {
    if (!deletedId) return;
    discardPromptSubmissionsForSession(deletedId);
    onDiscardPendingSession?.(deletedId);
  }, [onDiscardPendingSession]);

  const [sustainedOfflineError, setSustainedOfflineError] = useState<string | null>(null);
  // Process start time lets us tell an unanswered trailing user message left by a
  // previous runtime (restart / deploy killed the turn) from a normal in-flight one.
  const [serverStartedAtMs, setServerStartedAtMs] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/health", { cache: "no-store" });
        if (!response.ok) return;
        const payload = await response.json() as { uptimeSeconds?: unknown };
        const uptime = typeof payload.uptimeSeconds === "number" ? payload.uptimeSeconds : null;
        if (cancelled || uptime === null || !Number.isFinite(uptime) || uptime < 0) return;
        setServerStartedAtMs(Date.now() - uptime * 1000);
      } catch {
        /* health is best-effort; without it we simply never show the notice */
      }
    })();
    return () => { cancelled = true; };
  }, []);
  const {
    data, loading, historySyncing, error, historyPageNotice, messages, activeToolResults, entryIds, historyCursor, hasEarlierMessages, streamState,
    agentRunning, nativeTaskTiming, bashRunning, pendingBash, modelNames, modelList, modelError, modelsLoading, modelThinkingLevels, modelThinkingLevelMaps, toolPreset, thinkingLevel,
    engineModeId, availableEngineModes, serviceTier,
    retryInfo, contextUsage, forkingEntryId,
    isCompacting, compactError, compactResult, displayModel: displayModelValue, modelSwitching, sessionStats, navigationTotalTurns,
    slashCommands, slashCommandsLoading, queuedMessages, queueSyncStatus, unconfirmedSubmissions, queueRetainedSubmissions,
    recoverableSubmissions, currentPromptSessionId, confirmSavedPromptSubmission,
    notices, extensionDialogs, extensionCustomUis, extensionDialog, waitingExtensionDialogCount, extensionCustomUi, waitingExtensionCustomUiCount, hiddenExtensionCount, restoreHiddenExtensionUi, closeExtensionUi, extensionStatuses, extensionWidgets, respondToExtensionUi, sendExtensionCustomInput, checkPendingExtensionUi, setNoticePaused, dismissNotice,
    webCardWaits, webCardsRevision, answerWebCard, fallBackWebCard,
    pendingStagedEdits, resolveStagedEditLocally,
    isAutoModelSelection,
    isAutoThinkingSelection,
    agentPhase,
    isNew,
    showScrollToBottom,
    sessionIdRef, scrollContainerRef,
    lastUserMsgRef, promptAnchorActive, promptScrollRevision,
    handleSend, handleAbort, handleFork, handleNavigate, handleModelChange,
    handleCompact, handleSteer, handleFollowUp, handlePromptWithStreamingBehavior, handleAbortCompaction,
    handleRecallQueue, handleRestoreRecall,
    handleBuiltinSlashCommand,
    handleToolPresetChange, handleThinkingLevelChange, handleEngineModeChange, handleServiceTierChange, recordThinkingLevelChoice, loadSlashCommands, requestArgumentCompletions, scrollUserMsgToTop,
    loadContext, activeLeafId, scrollToBottom, scrollToMessage,
    retryLoadSession,
  } = useAgentSession({
    executionEngine: isCodexSession ? "codex" : isAcpSession ? "acp" : "pi",
    connectionId,
    session, sessionRunning, newSessionCwd, newSessionDraftKey, onAgentEnd: wrappedOnAgentEnd, onAttentionNeeded, onSessionCreated, onSessionSubmissionChange, onSessionForked, onSessionDeleted: handleSessionDeletedFromHook, onPendingSessionRejected,
    modelsRefreshKey, initialModelNames, sessionRefreshKey, chatInputRef,
    onBranchDataChange: isCodexSession ? undefined : onBranchDataChange,
    onDebugSnapshotReaderChange,
    onSessionStatsPanelOpen,
    onOpenSettings: isCodexSession ? undefined : onOpenSettings,
    deferInitialScroll: Boolean(pendingScrollRestore),
  });

  const sessionRetryAttemptRef = useRef(0);
  useEffect(() => {
    const sid = session?.id;
    if (!error || !sid || error === "Session deleted" || error === "Session not found" || error === "Session authorization required") {
      sessionRetryAttemptRef.current = 0;
      return;
    }
    let disposed = false;
    let retrying = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNext = () => {
      if (disposed) return;
      if (retryTimer) clearTimeout(retryTimer);
      const attempt = sessionRetryAttemptRef.current;
      const delayMs = Math.min(1500 * Math.pow(2, Math.min(attempt, 3)), 15000);
      retryTimer = setTimeout(() => { void runRetry(); }, delayMs);
    };
    const runRetry = async () => {
      if (disposed || retrying) return;
      retrying = true;
      sessionRetryAttemptRef.current += 1;
      try {
        await retryLoadSession();
      } catch {
      } finally {
        retrying = false;
        if (!disposed) scheduleNext();
      }
    };
    const triggerImmediate = () => {
      if (disposed || retrying) return;
      if (retryTimer) clearTimeout(retryTimer);
      void runRetry();
    };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") triggerImmediate();
    };
    scheduleNext();
    window.addEventListener("online", triggerImmediate);
    window.addEventListener("focus", triggerImmediate);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener("online", triggerImmediate);
      window.removeEventListener("focus", triggerImmediate);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [error, session?.id, retryLoadSession]);

  useEffect(() => {
    if (!error || historySyncing || messages.length === 0) {
      setSustainedOfflineError(null);
      return;
    }
    if (error === "Session deleted" || error === "Session not found" || error === "Session authorization required") {
      setSustainedOfflineError(error);
      return;
    }
    setSustainedOfflineError(null);
    const timer = setTimeout(() => {
      setSustainedOfflineError(error);
    }, 20000);
    return () => clearTimeout(timer);
  }, [error, historySyncing, messages.length]);

  const handleDiscardSavedPromptFallback = useCallback((submission: PendingPromptSubmission) => {
    if (onDiscardSavedPrompt) {
      onDiscardSavedPrompt(submission);
      return;
    }
    discardPromptSubmission(submission.requestId, submission.sessionId);
    if (session?.id === submission.sessionId && session.submissionPending && !getPendingPromptSubmissions().some((row) => row.sessionId === submission.sessionId)) {
      onDiscardPendingSession?.(submission.sessionId);
    }
  }, [onDiscardPendingSession, onDiscardSavedPrompt, session?.id, session?.submissionPending]);
  const handleDiscardCurrentPendingSession = useCallback(() => {
    if (!session?.id) return;
    if (onDiscardPendingSession) {
      onDiscardPendingSession(session.id);
      return;
    }
    discardPromptSubmissionsForSession(session.id);
  }, [onDiscardPendingSession, session?.id]);

  useEffect(() => {
    if (error !== "Session deleted" || !session?.id) return;
    discardPromptSubmissionsForSession(session.id);
    onDiscardPendingSession?.(session.id);
  }, [error, onDiscardPendingSession, session?.id]);

  const chatViewEnhancements = useChatViewEnhancements({
    isRunning: Boolean(agentRunning || streamState.isStreaming || sessionRunning || bashRunning),
  });

  const displayLoadError = error === SESSION_LOAD_TIMEOUT_ERROR ? t("chat.sessionLoadTimeoutDetail")
    : error === SESSION_LOAD_CHANGING_ERROR ? t("chat.sessionLoadChangingDetail") : error;
  const showTurnNumber = useSyncExternalStore(
    subscribeTurnNumberPreference,
    () => isEnhancementPluginFastActive("turn-number-indicator"),
    () => true
  );
  const turnNumbersMap = useMemo(() => (
    computeUserTurnNumbers({ messages, navigationTotalTurns, hasEarlierMessages })
  ), [messages, navigationTotalTurns, hasEarlierMessages]);
  const sessionBusy = agentRunning || bashRunning;
  const isSessionRunning = Boolean(agentRunning || bashRunning || streamState.isStreaming);
  const hasInProgressToolCall = useMemo(() => {
    for (const result of activeToolResults.values()) {
      if (result?.inProgress) return true;
    }
    return false;
  }, [activeToolResults]);
  const isToolBusy = Boolean(
    bashRunning ||
    agentPhase?.kind === "running_tools" ||
    agentPhase?.kind === "running_command" ||
    hasInProgressToolCall,
  );
  const extensionUiWaiting = Boolean(extensionDialog || extensionCustomUi || webCardWaits.size > 0);
  const renderedContentKey = renderedReadContentKey(session?.id ?? "", entryIds, messages);

  const {
    durableModeEnabled,
    handleDurableModeChange,
    handleComposerBuiltinCommand,
    handleComposerSend,
    handleComposerSteer,
    handleComposerFollowUp,
    handleComposerStreamingPrompt,
  } = useChatWindowSwarmHandlers({
    session,
    sessionIdRef,
    cwd: session?.cwd ?? newSessionCwd ?? null,
    isStreaming: Boolean(agentRunning || streamState.isStreaming || sessionRunning),
    isCodexSession,
    canAttachSwarmEvents: Boolean(data?.sessionId === session?.id || agentRunning || sessionRunning),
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
  });

  const {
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
  } = useChatWindowStatsAndMeta({
    session,
    sessionIdRef,
    isCodexSession,
    isAcpSession,
    dataSessionId: data?.sessionId ?? null,
    loading,
    historySyncing,
    error,
    mobileNavigationOpen,
    renderedContentKey,
    messages,
    entryIds,
    hasEarlierMessages,
    serverTurnDurations: data?.sessionId === session?.id ? data?.context?.turnDurations : undefined,
    serverTurnUsages: data?.sessionId === session?.id ? data?.context?.turnUsages : undefined,
    serverTurnSpeeds: data?.sessionId === session?.id ? data?.context?.turnSpeeds : undefined,
    streamingMessage: streamState.streamingMessage,
    liveTurnMetrics: streamState.liveTurnMetrics ?? null,
    isStreaming: streamState.isStreaming,
    agentRunning,
    sessionBusy,
    currentPromptSessionId: currentPromptSessionId ?? null,
    sessionStats,
    onSessionStatsChange,
    contextUsage,
    onContextUsageChange,
    chatInputRef,
  });

  const visibleMessages = useMemo(
    () => messages.filter((m) => isMessageGroupAnchor(m) || m.role === "assistant"),
    [messages],
  );
  const messageRefs = useMessageRefs(visibleMessages.length);
  useEffect(() => {
    installNativeProcessCollapseFlag();
  }, []);
  const messageContentRefLocal = useRef<HTMLDivElement | null>(null);

  const {
    quotedSelection,
    quoteInputOpen,
    setQuoteInputOpen,
    quoteSubmitting,
    quoteError,
    quotePopoverRef,
    quoteChatInputRef,
    quickQuoteToolbar,
    closeQuotedSelection,
    askSelectionHere,
    runQuickQuoteAction,
    askSelectionInNewChat,
  } = useChatWindowQuoteAndSelection({
    sessionId: session?.id,
    sessionIdRef,
    executionEngine,
    isCodexSession,
    quoteSelectionEnabled,
    bashRunning,
    isMobile,
    chatInputRef,
    messageContentRef: messageContentRefLocal,
    scrollContainerRef,
    unlockAudio,
    onAskInNewChat,
  });

  const {
    visibleCount,
    setVisibleCount,
    setSentinelElement,
    visibleStartIndexRef,
    visibleStartKeyRef,
    restoredVisibleCountRef,
    messageContentRef,
    showHistorySync,
    historyLoadStatus,
    pendingSearchScroll,
    searchMessage,
    searchBlock,
    revealNextVisiblePage,
    loadOlderHistory,
    revealHistoryForMinimap,
    isEmptyNew,
    isScrollAvailable,
    mountFallbackAnnotations,
    measuredHeightsRef,
    virtualViewport,
    virtualActiveRef,
    minimapNavUntilRef,
    selectionPinnedKeysRef,
    promptAnchorSpacerRef,
  } = useChatWindowScrollAndHistory({
    session,
    sessionIdRef,
    isCodexSession,
    data,
    loading,
    historySyncing,
    error,
    messages,
    entryIds,
    renderedContentKey,
    historyCursor,
    hasEarlierMessages,
    activeLeafId,
    navigationTotalTurns,
    sessionBusy,
    agentRunning,
    isStreaming: streamState.isStreaming,
    promptAnchorActive,
    promptScrollRevision,
    streamingMessage: streamState.streamingMessage,
    isMobile,
    mobileNavigationOpen,
    onMobileNavigationOpenChange,
    searchTarget,
    onSearchTargetHandled,
    pendingScrollRestore,
    setPendingScrollRestore,
    revealedScrollRestore,
    setRevealedScrollRestore,
    restoreAnchorReady,
    setRestoreAnchorReady,
    onScrollPositionChange,
    scrollContainerRef,
    lastUserMsgRef,
    scrollToBottom,
    scrollToMessage,
    scrollUserMsgToTop,
    loadContext,
    quotedSelection,
    isNew,
  });

  useEffect(() => {
    messageContentRefLocal.current = messageContentRef.current;
  });

  // One sound when a dialog appears with none on screen. A dialog queued behind
  // another one surfaces the moment the user answers that one, so it stays quiet.
  useEffect(() => {
    const surfaced = Boolean(extensionDialog) && !extensionDialogShownRef.current;
    extensionDialogShownRef.current = Boolean(extensionDialog);
    if (!completionNotificationsEnabled || !surfaced) return;
    playDoneSoundRef.current();
  }, [completionNotificationsEnabled, extensionDialog]);

  // Register the abort handler for the global Esc shortcut
  useEffect(() => {
    const activeHandler = sessionBusy && agentPhase?.kind !== "waiting_followup" && !extensionUiWaiting ? handleAbort : null;
    registerAbortHandler(activeHandler);
    return () => {
      if (activeHandler) unregisterAbortHandler(activeHandler);
    };
  }, [sessionBusy, agentPhase?.kind, extensionUiWaiting, handleAbort]);


  const [sessionFindOpen, setSessionFindOpen] = useState(false);
  const [sessionFindQuery, setSessionFindQuery] = useState("");
  const [sessionFindIndex, setSessionFindIndex] = useState(0);
  const [remoteFindResults, setRemoteFindResults] = useState<Array<{ entryId?: string }>>([]);
  const [remoteFindLoading, setRemoteFindLoading] = useState(false);
  const [findJumping, setFindJumping] = useState(false);
  const findInputRef = useRef<HTMLInputElement>(null);
  const findScrollRequestRef = useRef(0);
  const findShouldScrollRef = useRef(false);

  const columnEndInset = useChatColumnInset(
    scrollContainerRef,
    !loading && !error && !isEmptyNew,
    isMobile ? 0 : Math.max(0, CHAT_MINIMAP_RESTING_GUTTER - CHAT_COLUMN_PADDING),
  );
  useScrollbarVisibility(scrollContainerRef, Boolean(session?.id) || !isEmptyNew);

  const toolResultsMap = useMemo(() => {
    const map = new Map(activeToolResults);
    for (const msg of messages) {
      if (msg.role === "toolResult") {
        map.set((msg as ToolResultMessage).toolCallId, msg as ToolResultMessage);
      }
    }
    return map;
  }, [activeToolResults, messages]);

  const hasStreamingContent = Boolean(streamState.streamingMessage?.content.length);
  const messageCwd = session?.cwd ?? newSessionCwd ?? undefined;
  const isPendingLocalOnlySession = Boolean(session?.submissionPending && !session?.path);
  const webCardSessionId = isPendingLocalOnlySession ? undefined : session?.id;
  const webCards = useWebCards(webCardSessionId, messageCwd, webCardsRevision);
  const webCardContext = useMemo<WebCardContextValue | null>(() => (
    webCardSessionId && messageCwd && webCards.size > 0
      ? { sessionId: webCardSessionId, cwd: messageCwd, cards: webCards, waits: webCardWaits, answer: answerWebCard, fallBack: fallBackWebCard }
      : null
  ), [answerWebCard, fallBackWebCard, messageCwd, webCardSessionId, webCardWaits, webCards]);

  const availableThinkingLevels = displayModelValue
    ? (modelThinkingLevels[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  const currentThinkingLevelMap = displayModelValue
    ? (modelThinkingLevelMaps[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  // A visible interaction and a notice need separate space on short screens.
  const memoDisplayMessages = useMemo(() => {
    if (!(streamState.isStreaming && hasStreamingContent && streamState.streamingMessage)) {
      return messages;
    }
    const streaming = streamState.streamingMessage;
    for (let i = messages.length - 1; i >= Math.max(0, messages.length - 6); i -= 1) {
      const existing = messages[i];
      if (!existing) continue;
      if (existing.role === "user") break;
      if (existing === streaming) return messages;
      if (
        existing.role === "assistant"
        && streaming.role === "assistant"
        && typeof existing.timestamp === "number"
        && existing.timestamp > 0
        && existing.timestamp === streaming.timestamp
        && !existing.completedAt
      ) {
        return messages;
      }
    }
    return [...messages, streaming];
  }, [messages, streamState.isStreaming, hasStreamingContent, streamState.streamingMessage]);

  useEffect(() => {
    preloadMarkdownRenderer();
  }, []);
  const memoUserTurnMeta = useMemo(() => {
    let lastUserIdx = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === "user") { lastUserIdx = i; break; }
    }
    const visibleRefIndexByMessage = new Map<number, number>();
    let refIdx = 0;
    messages.forEach((msg, idx) => {
      if (isMessageGroupAnchor(msg) || msg.role === "assistant") {
        visibleRefIndexByMessage.set(idx, refIdx++);
      }
    });
    return { lastUserIdx, visibleRefIndexByMessage };
  }, [messages]);
  const memoAttachVisibleRef = useCallback(
    (idx: number, refIndex: number) => (el: HTMLDivElement | null) => {
      messageRefs.current[refIndex] = el;
      if (idx === memoUserTurnMeta.lastUserIdx) {
        (lastUserMsgRef as { current: HTMLDivElement | null }).current = el;
      }
    },
    [messageRefs, memoUserTurnMeta.lastUserIdx, lastUserMsgRef],
  );
  const loadedEntryIdSet = useMemo(() => new Set(entryIds.filter((id): id is string => Boolean(id))), [entryIds]);
  const localFindMatches = useMemo(
    () => (sessionFindOpen ? findInLoadedMessages(memoDisplayMessages, entryIds, sessionFindQuery) : []),
    [entryIds, memoDisplayMessages, sessionFindOpen, sessionFindQuery],
  );
  const sessionFindMatches = useMemo(
    () => mergeRemoteSessionFindMatches(localFindMatches, remoteFindResults, loadedEntryIdSet),
    [loadedEntryIdSet, localFindMatches, remoteFindResults],
  );
  const safeSessionFindIndex = sessionFindMatches.length > 0
    ? ((sessionFindIndex % sessionFindMatches.length) + sessionFindMatches.length) % sessionFindMatches.length
    : 0;
  const activeSessionFindMatch = sessionFindOpen ? (sessionFindMatches[safeSessionFindIndex] ?? null) : null;

  useEffect(() => {
    setSessionFindOpen(false);
    setSessionFindQuery("");
    setSessionFindIndex(0);
    setRemoteFindResults([]);
    setRemoteFindLoading(false);
    setFindJumping(false);
    findShouldScrollRef.current = false;
    clearSessionFindHighlights(scrollContainerRef.current);
  }, [scrollContainerRef, session?.id]);

  useEffect(() => {
    if (!sessionFindOpen) {
      clearSessionFindHighlights(scrollContainerRef.current);
      setRemoteFindResults([]);
      setRemoteFindLoading(false);
      return;
    }
    const q = sessionFindQuery.trim();
    if (!q || !hasEarlierMessages || !session?.id || isCodexSession) {
      setRemoteFindResults([]);
      setRemoteFindLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setRemoteFindLoading(true);
      void fetch(`/api/sessions/search?q=${encodeURIComponent(q)}&sessionId=${encodeURIComponent(session.id)}&engine=pi`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((res) => (res.ok ? res.json() : { results: [] }))
        .then((payload) => {
          if (controller.signal.aborted) return;
          setRemoteFindResults(Array.isArray(payload?.results) ? payload.results : []);
        })
        .catch(() => {
          if (!controller.signal.aborted) setRemoteFindResults([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setRemoteFindLoading(false);
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [hasEarlierMessages, isCodexSession, scrollContainerRef, session?.id, sessionFindOpen, sessionFindQuery]);

  const jumpToFindMatch = useCallback(async (match: (typeof sessionFindMatches)[number] | null) => {
    if (!match) return;
    const reqId = ++findScrollRequestRef.current;
    findShouldScrollRef.current = true;
    if (!match.loaded && session?.id && !isCodexSession && hasEarlierMessages && historyCursor) {
      setFindJumping(true);
      try {
        let cursor: string | null = historyCursor;
        let more: boolean = hasEarlierMessages;
        for (let page = 0; page < 15 && cursor && more; page += 1) {
          if (findScrollRequestRef.current !== reqId) return;
          const ctx = await loadContext(session.id, activeLeafId, cursor, { tail: 200 });
          if (findScrollRequestRef.current !== reqId || !ctx) break;
          if (ctx.entryIds.includes(match.entryId)) {
            setVisibleCount((c) => Math.max(c, ctx.entryIds.length + 200));
            break;
          }
          cursor = ctx.oldestEntryId;
          more = ctx.hasMore;
        }
      } finally {
        if (findScrollRequestRef.current === reqId) setFindJumping(false);
      }
      return;
    }
    setVisibleCount((current) => Math.max(current, entryIds.length + 200));
  }, [activeLeafId, entryIds.length, hasEarlierMessages, historyCursor, isCodexSession, loadContext, session?.id, setVisibleCount]);

  const openAndFocusSessionFind = useCallback(() => {
    if (isEmptyNew && messages.length === 0) return;
    setSessionFindOpen(true);
    requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, [isEmptyNew, messages.length]);

  const closeSessionFind = useCallback(() => {
    setSessionFindOpen(false);
    clearSessionFindHighlights(scrollContainerRef.current);
  }, [scrollContainerRef]);

  const stepSessionFind = useCallback((delta: 1 | -1) => {
    if (sessionFindMatches.length === 0) return;
    const nextIdx = ((safeSessionFindIndex + delta) % sessionFindMatches.length + sessionFindMatches.length) % sessionFindMatches.length;
    setSessionFindIndex(nextIdx);
    void jumpToFindMatch(sessionFindMatches[nextIdx] ?? null);
  }, [jumpToFindMatch, safeSessionFindIndex, sessionFindMatches]);

  useEffect(() => {
    const onOpenEvent = () => openAndFocusSessionFind();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (isEmptyNew && messages.length === 0) return;
      if (event.isComposing || event.keyCode === 229) return;
      const inModal = Boolean(document.querySelector('dialog[open], .settings-dialog-backdrop, .pi-enh-modal-backdrop, [role="dialog"]'));
      if (inModal) return;
      const targetEl = event.target as HTMLElement | null;
      if (event.key === "Escape" && sessionFindOpen) {
        event.preventDefault();
        event.stopPropagation();
        closeSessionFind();
        return;
      }
      if (event.key === "F3" && sessionFindOpen && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        stepSessionFind(event.shiftKey ? -1 : 1);
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "f" && event.code !== "KeyF" && event.keyCode !== 70) return;
      if (targetEl?.closest?.("#session-sidebar, .xterm, .terminal-panel, [data-terminal], .file-viewer, [data-file-viewer]")) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      openAndFocusSessionFind();
    };
    window.addEventListener("awp:open-session-find", onOpenEvent);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("awp:open-session-find", onOpenEvent);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [closeSessionFind, isEmptyNew, messages.length, openAndFocusSessionFind, sessionFindOpen, stepSessionFind]);

  const memoRenderPlanState = useMemo(
    () => buildChatRenderPlanState({
      displayMessages: memoDisplayMessages,
      messagesLength: messages.length,
      entryIds,
      toolResultsMap,
      visibleRefIndexByMessage: memoUserTurnMeta.visibleRefIndexByMessage,
      lastUserIdx: memoUserTurnMeta.lastUserIdx,
      sessionActive: Boolean(agentRunning || streamState.isStreaming || sessionRunning),
      isStreaming: streamState.isStreaming,
      pendingSearchScroll,
      searchBlock,
      pendingScrollRestore,
      visibleStartKey: visibleStartKeyRef.current,
      visibleCount,
      hasEarlierMessages,
      searchTargetEntryId: searchTarget?.entryId ?? null,
      pinnedFindEntryId: activeSessionFindMatch?.entryId ?? null,
      quotedSourceEntryId: quotedSelection?.sourceEntryId ?? null,
      selectionPinnedKeys: selectionPinnedKeysRef.current,
    }),
    [
      memoDisplayMessages, messages.length, entryIds, toolResultsMap, memoUserTurnMeta,
      agentRunning, streamState.isStreaming, sessionRunning, pendingSearchScroll, searchBlock,
      pendingScrollRestore, visibleCount, hasEarlierMessages, searchTarget?.entryId,
      activeSessionFindMatch?.entryId, quotedSelection?.sourceEntryId, visibleStartKeyRef, selectionPinnedKeysRef,
    ],
  );
  const {
    plans: memoPlans,
    startIndex: memoStartIndex,
    visiblePlans: memoVisiblePlans,
    firstVisiblePlan: memoFirstVisiblePlan,
    hasMore: memoHasMore,
    virtualItems: memoVirtualItems,
    basePinnedIndices: memoBasePinnedIndices,
    messageKeyFor: memoMessageKeyFor,
  } = memoRenderPlanState;
  useLayoutEffect(() => {
    visibleStartKeyRef.current = memoFirstVisiblePlan?.key ?? null;
    restoredVisibleCountRef.current = memoPlans.length - memoStartIndex;
    visibleStartIndexRef.current = memoStartIndex;
  }, [memoFirstVisiblePlan?.key, memoPlans.length, memoStartIndex, restoredVisibleCountRef, visibleStartIndexRef, visibleStartKeyRef]);

  useEffect(() => {
    if (!sessionFindOpen) return;
    if (!sessionFindQuery.trim() || !activeSessionFindMatch) {
      clearSessionFindHighlights(scrollContainerRef.current);
      return;
    }
    if (!activeSessionFindMatch.loaded) return;
    const shouldScroll = findShouldScrollRef.current;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        applySessionFindHighlights(
          scrollContainerRef.current,
          sessionFindQuery,
          activeSessionFindMatch.entryId,
          activeSessionFindMatch.occurrenceInEntry,
          { scrollIntoView: shouldScroll },
        );
        findShouldScrollRef.current = false;
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [activeSessionFindMatch, memoVisiblePlans.length, scrollContainerRef, sessionFindOpen, sessionFindQuery]);
  const memoPinnedVirtualIndices = memoBasePinnedIndices;
  const renderMemoMessage = useCallback((plan: MessagePlan, attachRef = true): ReactNode => {
    const { idx } = plan;
    const msg = plan.messageOverride ?? memoDisplayMessages[idx];
    const isStreaming = idx === messages.length && memoDisplayMessages !== messages;
    const isVisible = isMessageGroupAnchor(msg) || msg.role === "assistant";
    const currentRefIdx = memoUserTurnMeta.visibleRefIndexByMessage.get(idx);
    const messageKey = memoMessageKeyFor(idx);
    let writtenFiles: WrittenFile[] | undefined;
    if (plan.writtenFilesTarget) {
      const turnContent: AssistantContentBlock[] = [];
      let start = idx;
      while (start > 0 && !isMessageGroupAnchor(memoDisplayMessages[start - 1])) start -= 1;
      for (let i = start; i <= idx; i += 1) {
        if (memoDisplayMessages[i].role === "assistant") turnContent.push(...(memoDisplayMessages[i] as AssistantMessage).content);
      }
      writtenFiles = extractTurnWrittenFiles(turnContent, toolResultsMap, messageCwd);
    }
    const view = (
      <MessageView
        key={`${plan.keyPrefix}-view-${messageKey}`}
        message={msg}
        turnDuration={msg.role === "assistant" && !isStreaming && plan.durationTarget && entryIds[idx] ? turnDurations.get(entryIds[idx]) ?? null : null}
        turnUsage={msg.role === "assistant" && !isStreaming && plan.durationTarget && entryIds[idx] ? turnUsages.get(entryIds[idx]) ?? null : null}
        turnSpeed={msg.role === "assistant"
          ? (isStreaming
            ? liveTurnSpeed
            : (plan.durationTarget && entryIds[idx] ? turnSpeeds.get(entryIds[idx]) ?? null : null))
          : null}
        speedSourceMessage={memoDisplayMessages[idx].role === "assistant" ? memoDisplayMessages[idx] as AssistantMessage : undefined}
        isStreaming={isStreaming}
        toolResults={toolResultsMap}
        modelNames={modelNames}
        cwd={messageCwd}
        executionEngine={isCodexSession ? "codex" : isAcpSession ? "acp" : "pi"}
        connectionId={connectionId}
        composerFilePasteEnabled={composerFilePasteEnabled}
        onOpenFile={onOpenFile}
        onOpenSession={onOpenSession}
        onOpenCheckpoints={!(isCodexSession || isAcpSession) ? onOpenCheckpoints : undefined}
        onAddHistoryImage={addHistoryImage}
        entryId={entryIds[idx]}
        searchBlock={entryIds[idx] === pendingSearchScroll?.entryId ? searchBlock : undefined}
        onFork={bashRunning || isNew ? undefined : handleFork}
        forking={forkingEntryId === entryIds[idx]}
        onNavigate={sessionBusy || isCodexSession || isAcpSession ? undefined : handleNavigate}
        onEditContent={isCodexSession || isAcpSession ? undefined : handleEditContent}
        compactProgress={plan.keyPrefix?.startsWith("public-") === true && plan.showTimestamp === false}
        hideRepeatedHeader={plan.hideRepeatedHeader}
        showTimestamp={plan.showTimestamp ?? (msg.role === "assistant")}
        prevTimestamp={idx > 0 ? (messages[idx - 1] as AgentMessage & { timestamp?: number }).timestamp : undefined}
        sessionId={session?.id ?? sessionIdRef.current ?? undefined}
        writtenFiles={writtenFiles}
        turnNumber={showTurnNumber ? turnNumbersMap.get(idx) : undefined}
        toolCallsSettled={plan.toolCallsSettled}
        withNotices={plan.withNotices}
      />
    );
    const msgNotices = plan.withNotices !== false ? getTranscriptNotices(memoDisplayMessages[idx]) : [];
    const noticeLines = msgNotices.length > 0 ? <TranscriptNoticeLines key={`${plan.keyPrefix}-notices-${messageKey}`} notices={msgNotices} /> : null;
    if (!isVisible || currentRefIdx === undefined) {
      if (!attachRef) return noticeLines ? <Fragment key={plan.key}>{view}{noticeLines}</Fragment> : view;
      return (
        <div key={plan.key} data-virtual-key={plan.key} data-entry-id={entryIds[idx]} style={{ display: "flow-root" }}>
          {view}
          {noticeLines}
        </div>
      );
    }
    const rowStyle = attachRef
      ? (idx >= messages.length ? { display: "flow-root", overflowAnchor: "none" as const } : { display: "flow-root" })
      : (idx >= messages.length ? { overflowAnchor: "none" as const } : undefined);
    return (
      <div key={plan.key} data-virtual-key={attachRef ? plan.key : undefined} data-entry-id={entryIds[idx]} data-scroll-anchor={`${plan.keyPrefix}-${messageKey}`} style={rowStyle} ref={attachRef ? memoAttachVisibleRef(idx, currentRefIdx) : undefined}>
        {view}
        {noticeLines}
      </div>
    );
  }, [
    memoDisplayMessages, messages, memoUserTurnMeta, memoMessageKeyFor, toolResultsMap, messageCwd,
    entryIds, turnDurations, turnUsages, turnSpeeds, liveTurnSpeed, modelNames,
    isCodexSession, connectionId, composerFilePasteEnabled, onOpenFile, onOpenSession,
    onOpenCheckpoints, addHistoryImage, pendingSearchScroll?.entryId, searchBlock,
    bashRunning, isNew, handleFork, forkingEntryId, sessionBusy, handleNavigate, handleEditContent,
    session?.id, sessionIdRef, showTurnNumber, turnNumbersMap, memoAttachVisibleRef,
  ]);
  const memoGroupMetaMap = useMemo(() => {
    const map = new Map<string, { cost: number | undefined; cacheMisses: ReturnType<typeof summarizeCacheMisses>; renderChildren: () => ReactNode; renderCommentary?: () => ReactNode }>();
    for (const plan of memoVisiblePlans) {
      if (plan.kind === "message") continue;
      const technicalParts = plan.parts.filter((part) => part.commentary !== true);
      const commentaryParts = plan.parts.filter((part) => part.commentary === true);
      const renderPart = (part: typeof plan.parts[number]) => renderMemoMessage({
        kind: "message",
        key: `${part.keyPrefix}-${memoMessageKeyFor(part.idx)}`,
        idx: part.idx,
        keyPrefix: part.keyPrefix,
        messageOverride: part.messageOverride,
        showTimestamp: false,
        toolCallsSettled: part.toolCallsSettled,
        withNotices: part.withNotices,
        hideRepeatedHeader: part.commentary === true,
      }, false);
      map.set(plan.key, {
        cost: sumCost(plan.parts.map((part) => part.messageOverride)),
        cacheMisses: summarizeCacheMisses([...new Set(plan.parts.map((part) => part.idx))].map((i) => memoDisplayMessages[i])),
        renderChildren: () => technicalParts.map(renderPart),
        ...(commentaryParts.length ? { renderCommentary: () => commentaryParts.map(renderPart) } : {}),
      });
    }
    return map;
  }, [memoVisiblePlans, memoDisplayMessages, renderMemoMessage, memoMessageKeyFor]);

  const deliveredRequestIds = useMemo(
    () => [
      ...(isCodexSession
        ? messages.map(userMessageRequestId).filter((id): id is string => Boolean(id))
        : observedLivePiPromptRequestIds(unconfirmedSubmissions, messages, currentPromptSessionId, data?.observedPromptEntryIds)),
      ...observedPromptRequestIds(unconfirmedSubmissions, data, currentPromptSessionId),
    ],
    [isCodexSession, messages, unconfirmedSubmissions, currentPromptSessionId, data],
  );
  const userMessageObservedAtRef = useRef<{
    sessionKey: string;
    baselineReady: boolean;
    observedAtByKey: Map<string, number | undefined>;
  }>({
    sessionKey: "",
    baselineReady: false,
    observedAtByKey: new Map(),
  });
  const deliveredUserMessagesRef = useRef<DeliveredUserMessage[]>([]);
  const deliveredUserSessionKey = session?.id ?? newSessionDraftKey ?? "";
  const deliveredUserMessages = useMemo<DeliveredUserMessage[]>(() => {
    const tracker = userMessageObservedAtRef.current;
    if (tracker.sessionKey !== deliveredUserSessionKey) {
      tracker.sessionKey = deliveredUserSessionKey;
      tracker.baselineReady = false;
      tracker.observedAtByKey.clear();
    }
    let lastAssistantIdx = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "assistant") {
        lastAssistantIdx = i;
        break;
      }
    }
    const extracted: Array<{
      index: number;
      key: string;
      text: string;
      timestamp: number | undefined;
      hasAssistantReplyAfter: boolean;
    }> = [];
    const occBySig = new Map<string, number>();
    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i];
      if (!msg || msg.role !== "user") continue;
      let text = "";
      if (typeof msg.content === "string") {
        text = msg.content;
      } else if (Array.isArray(msg.content)) {
        text = msg.content
          .filter((block): block is { type: "text"; text: string } => Boolean(block && typeof block === "object" && block.type === "text" && typeof block.text === "string"))
          .map((block) => block.text)
          .join("\n");
      }
      if (text.trim().length > 0) {
        const timestamp = typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp) ? msg.timestamp : undefined;
        const entryId = typeof entryIds[i] === "string" && entryIds[i] ? entryIds[i] : "";
        let key: string;
        if (entryId) {
          key = `id:${entryId}`;
        } else {
          const sig = `ts:${timestamp ?? "na"}:${text}`;
          const occ = occBySig.get(sig) ?? 0;
          occBySig.set(sig, occ + 1);
          key = `${sig}:occ:${occ}`;
        }
        extracted.push({
          index: i,
          key,
          text,
          timestamp,
          hasAssistantReplyAfter: i < lastAssistantIdx,
        });
      }
    }
    const isInitialLoading = Boolean(loading || historySyncing);
    const now = Date.now();
    let lastKnownPos = -1;
    if (tracker.baselineReady) {
      for (let idx = extracted.length - 1; idx >= 0; idx -= 1) {
        if (tracker.observedAtByKey.has(extracted[idx].key)) {
          lastKnownPos = idx;
          break;
        }
      }
    }
    const list: DeliveredUserMessage[] = extracted.map((item, idx) => {
      let clientObservedAt: number | undefined;
      if (tracker.observedAtByKey.has(item.key)) {
        clientObservedAt = tracker.observedAtByKey.get(item.key);
      } else if (!tracker.baselineReady || isInitialLoading || idx < lastKnownPos) {
        tracker.observedAtByKey.set(item.key, undefined);
        clientObservedAt = undefined;
      } else {
        tracker.observedAtByKey.set(item.key, now);
        clientObservedAt = now;
      }
      return {
        text: item.text,
        timestamp: item.timestamp,
        clientObservedAt,
        hasAssistantReplyAfter: item.hasAssistantReplyAfter,
      };
    });
    if (!tracker.baselineReady && !isInitialLoading) {
      tracker.baselineReady = true;
    }
    const prev = deliveredUserMessagesRef.current;
    if (
      prev.length === list.length &&
      prev.every(
        (item, idx) =>
          item.text === list[idx].text &&
          item.timestamp === list[idx].timestamp &&
          item.clientObservedAt === list[idx].clientObservedAt &&
          item.hasAssistantReplyAfter === list[idx].hasAssistantReplyAfter,
      )
    ) {
      return prev;
    }
    deliveredUserMessagesRef.current = list;
    return list;
  }, [deliveredUserSessionKey, entryIds, historySyncing, loading, messages]);
  const sendNowInFlightRef = useRef(false);
  const handleSendQueuedNow = useCallback(async (text: string, images?: ComposerQueueImageAttachment[]) => {
    if (sendNowInFlightRef.current) return;
    const normalizedImages: AttachedImage[] | undefined = images && images.length > 0
      ? images.map((img) => ({
          data: img.data,
          mimeType: img.mimeType,
          previewUrl: img.previewUrl || `data:${img.mimeType};base64,${img.data}`,
        }))
      : undefined;
    if (!text.trim() && (!normalizedImages || normalizedImages.length === 0)) return;
    sendNowInFlightRef.current = true;
    try {
      await handleComposerSend(text, normalizedImages);
    } finally {
      sendNowInFlightRef.current = false;
    }
  }, [handleComposerSend]);
  const reserveNoticeSpace = notices.length > 0 && Boolean(extensionDialog || extensionCustomUi);
  const canAbortCompaction = !(isCodexSession || isAcpSession);
  const composerRuntimeStatus = useMemo(
    () => resolveComposerRuntimeStatus({
      historySyncing,
      showHistorySync,
      messageCount: messages.length,
      sustainedOfflineError,
      displayLoadError,
      retryInfo,
      isCompacting,
      canAbortCompaction,
      queueSyncStatus,
      modelSwitching,
      agentRunning,
      bashRunning,
      isStreaming: streamState.isStreaming,
      agentPhase,
      liveTurnSpeedTps: liveTurnSpeed?.tps ?? null,
      extensionUiWaiting,
      t,
    }),
    [
      historySyncing,
      showHistorySync,
      messages.length,
      sustainedOfflineError,
      displayLoadError,
      retryInfo,
      isCompacting,
      canAbortCompaction,
      queueSyncStatus,
      modelSwitching,
      agentRunning,
      bashRunning,
      streamState.isStreaming,
      agentPhase,
      liveTurnSpeed?.tps,
      extensionUiWaiting,
      t,
    ],
  );
  const composerInlineNotice = useMemo(
    () => selectInlineStatusBarNotice(notices),
    [notices],
  );
  const handleComposerStatusAction = useCallback((actionId: ComposerRuntimeActionId) => {
    if (actionId === "retry-sync") {
      void retryLoadSession();
    } else if (actionId === "abort-compaction") {
      void handleAbortCompaction();
    }
  }, [retryLoadSession, handleAbortCompaction]);
  const newSessionContextBar = isEmptyNew && (newSessionCwd || executionEngine) ? (() => {
    const engineOptions: ModelSelectorOption[] = [
      { provider: "agent", modelId: "pi", name: "Pi Agent" },
      { provider: "agent", modelId: "codex", name: "Codex", disabled: !codexEnabled },
      { provider: "agent", modelId: "acp", name: "Antigravity", disabled: !acpEnabled },
    ];
    const engineLabel = executionEngine === "codex" ? "Codex" : executionEngine === "acp" ? "Antigravity" : "Pi Agent";
    const currentProjectName = newSessionCwd ? (newSessionCwd.split(/[\\/]/).filter(Boolean).pop() || newSessionCwd) : "";
    const normalizedProjects: ComposerProjectOption[] = newSessionCwd && !projectOptions.some((p) => p.cwd === newSessionCwd)
      ? [{ cwd: newSessionCwd, label: newSessionCwd, projectRoot: newSessionCwd, projectKey: null }, ...projectOptions]
      : projectOptions;
    const projectSelectorOptions: ModelSelectorOption[] = normalizedProjects.map((p) => ({
      provider: "workspace",
      modelId: p.cwd,
      name: p.label,
    }));
    return (
      <div className="chat-new-session-context-bar" data-pi-new-session-context="true">
        {onExecutionEngineChange ? (
          <div className="chat-new-session-context-chip is-interactive" data-pi-composer-engine-picker="true">
            <ModelSelector
              ariaLabel={locale === "en" ? "Switch executor" : "切换执行器"}
              title={locale === "en" ? `${engineLabel} · Switch executor` : `${engineLabel} · 切换执行器`}
              options={engineOptions}
              value={{ provider: "agent", modelId: executionEngine }}
              selectedLabel={engineLabel}
              placement="up"
              showIcon={false}
              showChevron={false}
              compactMenu
              panelMinWidth={154}
              renderLabel={(_label, id) => {
                const kind = id === "codex" ? "codex" : id === "acp" ? "acp" : "pi";
                return (
                  <span className="agent-engine-trigger-slot">
                    <EngineMarkIcon kind={kind} size={kind === "pi" ? 13 : 14} />
                  </span>
                );
              }}
              renderOptionLabel={(label, id) => {
                const kind = id === "codex" ? "codex" : id === "acp" ? "acp" : "pi";
                return <EngineBrandLockup kind={kind} label={label} />;
              }}
              onAfterSelect={() => { imageComposerRef.current?.focusEditable(); }}
              onChange={(_provider, modelId) => {
                if (modelId === "pi" || modelId === "codex" || modelId === "acp") {
                  void Promise.resolve(onExecutionEngineChange(modelId)).finally(() => {
                    imageComposerRef.current?.focusEditable();
                  }).catch(() => {});
                }
              }}
            />
          </div>
        ) : (
          <span className="chat-new-session-context-chip" title={engineLabel} aria-label={engineLabel}>
            <EngineMarkIcon
              kind={executionEngine === "codex" ? "codex" : executionEngine === "acp" ? "acp" : "pi"}
              size={executionEngine === "codex" || executionEngine === "acp" ? 14 : 13}
            />
          </span>
        )}
        {newSessionCwd && (
          onSelectProjectCwd && projectSelectorOptions.length > 0 ? (
            <div className="chat-new-session-context-chip is-interactive" title={newSessionCwd} data-pi-composer-project-picker="true">
              <ModelSelector
                ariaLabel={locale === "en" ? "Switch project" : "切换项目"}
                title={newSessionCwd}
                options={projectSelectorOptions}
                value={{ provider: "workspace", modelId: newSessionCwd }}
                selectedLabel={currentProjectName}
                placement="up"
                showIcon={false}
                showChevron
                renderLabel={(label) => (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <EngineMarkIcon kind="project" size={13} />
                    <span>{label}</span>
                  </span>
                )}
                onAfterSelect={() => { imageComposerRef.current?.focusEditable(); }}
                onChange={(_provider, cwd) => {
                  const matched = normalizedProjects.find((p) => p.cwd === cwd);
                  onSelectProjectCwd(cwd, matched?.projectRoot ?? cwd, matched?.projectKey ?? null);
                  imageComposerRef.current?.focusEditable();
                }}
              />
            </div>
          ) : (
            <span className="chat-new-session-context-chip" title={newSessionCwd}>
              <EngineMarkIcon kind="project" size={13} />
              <span>{currentProjectName}</span>
            </span>
          )
        )}
        <ComposerEngineDraftCopyButton
          currentEngine={executionEngine}
          onCopyDraft={handleCopyFromOtherEngineDraft}
          isEn={locale === "en"}
        />
      </div>
    );
  })() : null;

  const chatInputElement = (
    <Fragment key="chat-input-element">
    <ChatInput
      ref={imageComposerRef}
      executionEngine={isCodexSession ? "codex" : isAcpSession ? "acp" : "pi"}
      connectionId={connectionId}
      columnEndInset={columnEndInset}
      extensionPanel={(extensionDialog || extensionCustomUi || hiddenExtensionCount > 0 || pendingStagedEdits.length > 0) && (
          <div className="pi-native-extension-dock">
            <div className="pi-native-extension-column">
              {pendingStagedEdits.length > 0 && (
                <StagedEditCard proposals={pendingStagedEdits} onResolved={(id) => resolveStagedEditLocally(id)} />
              )}
              {hiddenExtensionCount > 0 && <button type="button" className="pi-native-ask-cancel" onClick={restoreHiddenExtensionUi}>查看已隐藏的请求 ({hiddenExtensionCount})</button>}
              {extensionDialogs.map(request => <div key={`${session?.id}:${request.id}`} style={{ display: request.id === extensionDialog?.id ? undefined : "none" }}>
                <ResizableInteraction>
                {request.method === "input" || request.method === "editor"
                  ? <AskUserTextPanel request={request} waitingCount={waitingExtensionDialogCount} onRespond={respondToExtensionUi} onCheck={checkPendingExtensionUi} onClose={() => void closeExtensionUi(request)} />
                  : <ExtensionDialog request={request} waitingCount={waitingExtensionDialogCount} onRespond={respondToExtensionUi} />}
                </ResizableInteraction>
              </div>)}
              {extensionCustomUis.filter((request) => !request.webCard || !webCardWaits.has(request.webCard.toolCallId)).map(request => <div key={`${session?.id}:${request.id}`} style={{ display: request.id === extensionCustomUi?.id ? undefined : "none" }}>
                <ResizableInteraction>
                <AskUserSurface request={request} waitingCount={waitingExtensionCustomUiCount} onInput={sendExtensionCustomInput} onCheck={checkPendingExtensionUi} fallback={<ExtensionCustomPanel request={request} waitingCount={waitingExtensionCustomUiCount} onInput={sendExtensionCustomInput} />} />
                </ResizableInteraction>
              </div>)}
            </div>
          </div>
      )}
      onSend={handleComposerSend}
      onAbort={handleAbort}
      onSteer={agentRunning ? handleComposerSteer : undefined}
      onFollowUp={agentRunning ? handleComposerFollowUp : undefined}
      onPromptWithStreamingBehavior={agentRunning ? handleComposerStreamingPrompt : undefined}
      extensionUiWaiting={extensionUiWaiting}
      isStreaming={sessionBusy}
      isToolBusy={isToolBusy}
      isStopping={agentPhase?.kind === "stopping"}
      awaitingContinuation={agentPhase?.kind === "waiting_followup"}
      inlineSuggestion={inlineSuggestion}
      hasConversation={!isNew && messages.length > 0}
      isLoading={loading}
      model={displayModelValue}
      isAutoModelSelection={isAutoModelSelection}
      modelNames={modelNames}
      modelList={modelList}
      modelError={modelError}
          modelsLoading={modelsLoading}
      onModelChange={handleModelChange}
      modelSwitching={modelSwitching}
      contextUsage={!isCodexSession ? contextUsage : null}
      durableModeEnabled={!isCodexSession && durableModeEnabled}
      onDurableModeChange={!isCodexSession ? handleDurableModeChange : undefined}
      durableSessionId={!isCodexSession ? (session?.id ?? null) : null}
      onCompact={(session || isNew) ? handleCompact : undefined}
      onAbortCompaction={!(isCodexSession || isAcpSession) ? handleAbortCompaction : undefined}
      isCompacting={isCompacting}
      compactError={compactError}
      compactResult={compactResult}
      toolPreset={!(isCodexSession || isAcpSession) ? toolPreset : undefined}
      onToolPresetChange={!(isCodexSession || isAcpSession) && (session || isNew) ? handleToolPresetChange : undefined}
      thinkingDefaultEngine={isCodexSession ? "codex" : isAcpSession ? "acp" : "pi"}
      thinkingLevel={thinkingLevel}
      isAutoThinkingSelection={isAutoThinkingSelection}
      onThinkingLevelChange={session || isNew ? handleThinkingLevelChange : undefined}
      onThinkingLevelSelect={recordThinkingLevelChoice}
      availableThinkingLevels={availableThinkingLevels}
      thinkingLevelMap={currentThinkingLevelMap}
      engineModeId={engineModeId}
      availableEngineModes={availableEngineModes}
      onEngineModeChange={(isAcpSession || (isCodexSession && (!session?.id || session.id.startsWith("codex:native:")))) && (session || isNew) ? handleEngineModeChange : undefined}
      serviceTier={serviceTier}
      onServiceTierChange={isCodexSession && (!session?.id || session.id.startsWith("codex:native:")) && (session || isNew) ? handleServiceTierChange : undefined}
      retryInfo={retryInfo}
      queuedMessages={queuedMessages}
      queueSyncStatus={queueSyncStatus}
      inputHistory={inputHistory}
      retainedSubmissions={selectComposerQueueRetainedSubmissions(loading, messages.length, queueRetainedSubmissions)}
      recoverableSubmissions={recoverableSubmissions}
      currentPromptSessionId={currentPromptSessionId ?? undefined}
      quickReplyEntryId={quickReplyEntryId}
      onConfirmSavedPrompt={confirmSavedPromptSubmission}
      onDiscardSavedPrompt={handleDiscardSavedPromptFallback}
      deliveredRequestIds={deliveredRequestIds}
      deliveredUserMessages={deliveredUserMessages}
      onSendNow={handleSendQueuedNow}
      onRecallQueue={handleRecallQueue}
      onRestoreRecall={handleRestoreRecall}
      slashCommands={slashCommands}
      slashCommandsLoading={slashCommandsLoading}
      onLoadSlashCommands={loadSlashCommands}
      onGetArgumentCompletions={!(isCodexSession || isAcpSession) ? requestArgumentCompletions : undefined}
      onBuiltinCommand={handleComposerBuiltinCommand}
      soundEnabled={soundEnabled}
      onSoundToggle={onSoundToggle}
      onAudioUnlock={unlockAudio}
      draftKey={session?.id ?? newSessionDraftKey ?? undefined}
      cwd={session?.cwd ?? newSessionCwd}
    />
    </Fragment>
  );


  const subagentRelation = session?.relation?.kind === "subagent" ? session.relation : null;
  const isPiSubagentView = Boolean(subagentRelation && subagentRelation.parentSessionId);
  const subagentReturnParentId = isPiSubagentView && subagentRelation
    ? (parentSession?.id || subagentRelation.parentSessionId)
    : null;

  useEffect(() => {
    if (!subagentReturnParentId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const returnToParent = onReturnToParentRef.current;
      if (!returnToParent) return;
      handleSubagentViewEscape(event, document, () => returnToParent(subagentReturnParentId));
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [subagentReturnParentId]);
  // A trailing user message older than this process' start time can never be
  // answered by the current runtime: the turn was cut short by a restart/deploy.
  const interruptedTurn = useMemo(() => detectInterruptedTurn({
    serverStartedAtMs,
    busy: Boolean(agentRunning || sessionRunning || streamState.isStreaming || bashRunning),
    messages,
  }), [serverStartedAtMs, agentRunning, sessionRunning, streamState.isStreaming, bashRunning, messages]);

  const reconciledSubagentStatus = subagentRelation
    ? reconcileSubagentStatus(
        subagentRelation.status,
        agentRunning || sessionRunning ? "running" : null,
      )
    : null;
  const subagentUiIsEn = t("agentSwitcher.title") === "Subagents";
  const subagentStatusLabel = reconciledSubagentStatus === "running" || reconciledSubagentStatus === "starting"
    ? (subagentUiIsEn ? "Running" : "运行中")
    : reconciledSubagentStatus === "queued"
      ? (subagentUiIsEn ? "Queued" : "排队中")
      : reconciledSubagentStatus === "completed"
        ? (subagentUiIsEn ? "Completed" : "已完成")
        : reconciledSubagentStatus === "failed"
          ? (subagentUiIsEn ? "Failed" : "失败")
          : (subagentUiIsEn ? "Interrupted" : "已中断");

  const subagentReturnBar = isPiSubagentView && subagentRelation && onReturnToParent ? (
    <div
      data-subagent-return-bar="true"
      data-subagent-status={reconciledSubagentStatus ?? "completed"}
      className="pi-subagent-return-bar"
    >
      <button
        type="button"
        data-subagent-return-button="true"
        className="pi-subagent-return-btn"
        onClick={() => onReturnToParent(subagentReturnParentId || subagentRelation.parentSessionId)}
      >
        <span aria-hidden="true">←</span>
        <span>{subagentUiIsEn ? "Back to Main Chat" : "返回主对话"}</span>
        <span className="pi-subagent-return-parent" title={parentSession?.title || subagentRelation.parentSessionId}>
          · {parentSession?.title || subagentRelation.parentSessionId}
        </span>
      </button>
      <div className="pi-subagent-return-meta">
        {!isMobile && subagentRelation.description && (
          <span className="pi-subagent-return-task" title={subagentRelation.description}>
            {subagentRelation.description}
          </span>
        )}
        <span
          className={`pi-subagent-return-status is-${reconciledSubagentStatus ?? "completed"}`}
        >
          {subagentStatusLabel}
        </span>
        {(reconciledSubagentStatus === "running" || reconciledSubagentStatus === "starting") && (
          <button
            type="button"
            data-subagent-abort-button="true"
            className="pi-subagent-return-abort"
            onClick={() => { void handleAbort(); }}
          >
            {subagentUiIsEn ? "Abort" : "中止"}
          </button>
        )}
      </div>
    </div>
  ) : null;

  if (loading && messages.length === 0) {
    return (
      <WebCardContext.Provider value={webCardContext}>
      <div
        data-pi-enh-native-minimap="true"
        className="chat-content relative flex h-full min-w-0 flex-col overflow-hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        {subagentReturnBar}
        <div key="loading-session-center" data-session-load-state="loading" className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden text-text-muted">
          {t("chat.loadingSession")}
        </div>
        <div className="chat-composer-footer relative shrink-0" key="chat-input-container">
          {chatInputElement}
          {!isNew && !isCodexSession && (
            <div className="chat-composer-status-slot" aria-hidden="true" />
          )}
        </div>
      </div>
      </WebCardContext.Provider>
    );
  }

  if (error && messages.length === 0) {
    return (
      <WebCardContext.Provider value={webCardContext}>
      <div
        data-pi-enh-native-minimap="true"
        className="chat-content relative flex h-full min-w-0 flex-col overflow-hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        {subagentReturnBar}
        {error === "Session deleted" ? null : session?.submissionPending ? (
          <PendingSessionRecoveryCard
            session={session}
            error={displayLoadError || error}
            isSubmitting={agentRunning || loading}
            onCheckSubmission={async (row) => { await confirmSavedPromptSubmission(row); }}
            onDiscardSession={handleDiscardCurrentPendingSession}
            onReturnToNewSession={onPendingSessionRejected ? () => onPendingSessionRejected(session.id) : handleDiscardCurrentPendingSession}
            onRetry={retryLoadSession}
          />
        ) : (
          <SessionLoadErrorCard
            error={displayLoadError || error}
            loadFailedTitle={t("chat.sessionLoadFailed")}
            reloadLabel={t("chat.reloadSession")}
            newSessionLabel={t("sidebar.new") || "新建会话"}
            onRetry={retryLoadSession}
          />
        )}
        <div className="chat-composer-footer relative shrink-0" key="chat-input-container">
          {chatInputElement}
          {!isNew && !isCodexSession && (
            <div className="chat-composer-status-slot" aria-hidden="true" />
          )}
        </div>
      </div>
      </WebCardContext.Provider>
    );
  }

  return (
    <WebCardContext.Provider value={webCardContext}>
    <div
      data-pi-enh-native-minimap="true"
      className="chat-content relative flex h-full min-w-0 flex-col overflow-hidden"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {subagentReturnBar}

      {isDragOver && <DragDropOverlay />}

      <div
        key="notice-shelf-container"
        style={{
          position: reserveNoticeSpace ? "relative" : "absolute",
          top: reserveNoticeSpace ? undefined : (isPiSubagentView ? 48 : 12),
          left: reserveNoticeSpace ? undefined : 0,
          right: reserveNoticeSpace ? undefined : (isMobile ? 0 : CHAT_MINIMAP_WIDTH + 14),
          flexShrink: 0,
          maxHeight: reserveNoticeSpace ? "min(28dvh, 180px)" : "min(42dvh, 280px)",
          overflowY: reserveNoticeSpace ? "auto" : "hidden",
          zIndex: 40,
          display: "flex",
          justifyContent: "flex-end",
          padding: reserveNoticeSpace ? `12px ${CHAT_COLUMN_PADDING}px 4px` : `0 ${CHAT_COLUMN_PADDING}px 14px`,
          pointerEvents: reserveNoticeSpace ? "auto" : "none",
        }}
      >
        <NoticeShelf notices={notices} floating onPauseChange={setNoticePaused} onDismiss={dismissNotice} onRefresh={session?.id ? retryLoadSession : undefined} onOpenConnectionSettings={onOpenSettings ? () => onOpenSettings("execution-engine") : undefined} sessionId={session?.id} inlineStatusBarHandled />
      </div>

      <div key="main-chat-viewport" className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {isEmptyNew && (
          <div
            data-pi-new-session-hero="true"
            style={{
              display: "flex",
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              flexDirection: "column",
              alignItems: "center",
              overflowY: "auto",
            }}
          >
            <NewSessionBrandHeader
              executionEngine={executionEngine}
              connectionId={connectionId}
              isMobile={isMobile}
              contextBar={newSessionContextBar}
              columnEndInset={columnEndInset}
              releaseNotesLabel={(version) => t("appUpdate.releaseNotes", { version })}
            />
          </div>
        )}
        {!isEmptyNew && <>
        <div
          ref={scrollContainerRef}
          onPointerDown={handleBlankPointerDown}
          onPointerMove={handleBlankPointerMove}
          onPointerUp={handleBlankPointerUp}
          onPointerCancel={resetBlankTap}
          onScroll={resetBlankTap}
          className="scrollbar-subtle min-w-0 flex-1 overflow-x-hidden overflow-y-auto pt-4 [scrollbar-gutter:stable]"
          data-pi-native-scroll-owner={session?.id}
          data-pi-native-scroll-restoring={pendingScrollRestore ? "true" : undefined}
          style={{ visibility: pendingScrollRestore && revealedScrollRestore !== pendingScrollRestore ? "hidden" : undefined }}
        >
          <div
            data-chat-navigation-blank="true"
            style={{
              minWidth: 0,
              paddingLeft: CHAT_COLUMN_PADDING,
              paddingRight: isMobile ? CHAT_COLUMN_PADDING : Math.max(CHAT_COLUMN_PADDING, CHAT_MINIMAP_RESTING_GUTTER),
            }}
          >
            <div ref={(el) => { messageContentRef.current = el; messageContentRefLocal.current = el; }} data-pi-native-message-column="true" style={{ width: "100%", minWidth: 0, maxWidth: "var(--chat-content-max-width, 820px)", margin: "0 auto" }}>
            {(() => {
              const renderMessage = renderMemoMessage;
              const selectionPinned = selectionPinnedKeysRef.current;
              const pinnedVirtualIndices = selectionPinned.size > 0
                ? [...new Set([
                    ...memoPinnedVirtualIndices,
                    ...memoVisiblePlans.flatMap((plan, i) => (selectionPinned.has(plan.key) ? [i] : [])),
                  ])]
                : memoPinnedVirtualIndices;

              const virtualWindow = computeVirtualWindow(
                memoVirtualItems,
                measuredHeightsRef.current,
                virtualViewport,
                {
                  threshold: VIRTUAL_WINDOW_THRESHOLD,
                  overscanPx: 600,
                  pinnedIndices: pinnedVirtualIndices,
                  alignToTailWhenUninitialized: !pendingScrollRestore && !searchTarget,
                },
              );
              virtualActiveRef.current = virtualWindow.active;
              const renderPlan = (plan: RenderPlan): ReactNode => {
                if (plan.kind === "message") return renderMessage(plan);
                const groupMeta = memoGroupMetaMap.get(plan.key);
                return (
                  <div key={plan.key} data-virtual-key={plan.key} style={{ display: "flow-root" }} ref={plan.refIndex === undefined ? undefined : (el) => { messageRefs.current[plan.refIndex!] = el; }}>
                    <ProcessDetailsGroup toolStates={plan.toolStates} streamingThinking={plan.streamingThinking} reveal={plan.reveal} autoCollapse={chatViewEnhancements.taskToolAutoCollapseEnabled} cost={groupMeta?.cost} cacheMisses={groupMeta?.cacheMisses} commentary={groupMeta?.renderCommentary?.()} renderChildren={groupMeta?.renderChildren} t={t} />
                  </div>
                );
              };
              const renderPlaceholder = (index: number, height: number): ReactNode => {
                const plan = memoVisiblePlans[index];
                if (!plan || plan.kind !== "message") {
                  return <ChatVirtualPlaceholder key={`virtual-placeholder-${index}`} height={height} />;
                }
                const currentRefIdx = memoUserTurnMeta.visibleRefIndexByMessage.get(plan.idx);
                return (
                  <ChatVirtualPlaceholder
                    key={plan.key}
                    planKey={plan.key}
                    entryId={entryIds[plan.idx]}
                    scrollAnchor={`${plan.keyPrefix}-${memoMessageKeyFor(plan.idx)}`}
                    attachRef={currentRefIdx !== undefined ? memoAttachVisibleRef(plan.idx, currentRefIdx) : undefined}
                    height={height}
                  />
                );
              };
              return (
                <>
                  {memoHasMore && (
                    <button
                      type="button"
                      ref={setSentinelElement}
                      onClick={loadOlderHistory}
                      data-history-load-state={historyLoadStatus}
                      aria-live="polite"
                      aria-busy={historyLoadStatus === "loading"}
                      disabled={historyLoadStatus === "loading"}
                      className="block w-full border-0 bg-transparent py-3 text-center text-xs text-text-muted"
                    >
                      {historyLoadStatus === "loading" ? (
                        <span className="pi-history-load-pending">
                          <span className="pi-history-load-spinner" data-history-load-spinner="true" aria-hidden="true" />
                          <span>{t("chat.loadingEarlier")}</span>
                        </span>
                      ) : t(historyLoadStatus === "error" ? "chat.loadEarlierFailed" : "chat.loadEarlier")}
                    </button>
                  )}
                  {historyPageNotice && <p role="status" className="px-3 py-2 text-center text-xs text-text-muted">{historyPageNotice}</p>}
                  {virtualWindow.segments.map((segment) => {
                    if (segment.kind === "mounted") {
                      return memoVisiblePlans.slice(segment.startIndex, segment.endIndex).map(renderPlan);
                    }
                    if (segment.kind === "placeholder") {
                      return renderPlaceholder(segment.index, segment.height);
                    }
                    return (
                      <div
                        key={segment.key}
                        data-virtual-spacer="true"
                        data-virtual-range={`${segment.startIndex}-${segment.endIndex}`}
                        style={{ height: segment.height, overflowAnchor: "none" }}
                        aria-hidden="true"
                      />
                    );
                  })}
                </>
              );
            })()}
            <SessionUploadRecords
              sessionId={isPendingLocalOnlySession ? null : (session?.id ?? null)}
              cwd={messageCwd}
              executionEngine={isCodexSession ? "codex" : isAcpSession ? "acp" : "pi"}
              connectionId={connectionId}
              enabled={composerFilePasteEnabled}
              messages={messages}
              onOpenFile={onOpenFile}
            />
            {/* The previous runtime died before answering: never leave it silent. */}
            {interruptedTurn && !agentRunning && (
              <div
                data-pi-interrupted-turn="true"
                role="status"
                className="flex flex-wrap items-center gap-2 pt-2 pb-2 text-left text-[13px] text-text-muted"
              >
                <span>上一条请求未得到回复（服务可能已重启，请求被中断）。</span>
                {interruptedTurn.text && (
                  <button
                    type="button"
                    data-pi-interrupted-turn-retry="true"
                    className="underline hover:opacity-80"
                    onClick={() => { void handleSend(interruptedTurn.text); }}
                  >
                    重新发送
                  </button>
                )}
              </div>
            )}
            {/* Keep one left-aligned status + live stopwatch row directly beneath the latest streamed output. */}
            {agentRunning && (
              <div
                data-pi-native-agent-status="true"
                data-pi-native-live-timer-row="true"
                style={{
                  overflowAnchor: "none",
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "flex-start",
                  gap: "4px 10px",
                }}
                className="min-h-[36px] break-words pt-2 pb-5 text-left text-[13px] text-text-muted"
              >
                {nativeTaskTiming && (
                  <NativeLiveStopwatch key={nativeTaskTiming.taskId} timing={nativeTaskTiming} />
                )}
                {(() => {
                  const hasVisibleStreamingSpeedHeader = Boolean(
                    streamState.isStreaming
                    && liveTurnSpeed
                    && liveTurnSpeed.tps > 0
                    && memoPlans.some((plan) => (
                      plan.kind === "message"
                      && plan.idx === messages.length
                      && Boolean((memoDisplayMessages[plan.idx] as AssistantMessage | undefined)?.provider)
                    )),
                  );
                  return !hasVisibleStreamingSpeedHeader && liveTurnSpeed && liveTurnSpeed.tps > 0
                    ? <LiveTurnSpeedBadge speed={liveTurnSpeed} />
                    : null;
                })()}
                {(() => {
                  const label = phaseLabel(agentPhase, t);
                  return label ? <span className="animate-[pulse_1.5s_infinite]">{label}</span> : null;
                })()}
              </div>
            )}

            {bashRunning && !pendingBash && (
              <div className="pt-2 pb-5 text-[13px] text-text-muted">
                 <span className="animate-[pulse_1.5s_infinite]">{t("chat.runningCommand")}</span>
              </div>
            )}

            {pendingBash && (
              <MessageView
                message={{
                  role: "bashExecution",
                  command: pendingBash.command,
                  output: "",
                  excludeFromContext: pendingBash.excludeFromContext,
                } as BashExecutionMessage}
                sessionId={session?.id ?? sessionIdRef.current ?? undefined}
                onOpenSession={onOpenSession}
              />
            )}

            <div ref={promptAnchorSpacerRef} aria-hidden="true" />
            </div>
          </div>
        </div>
        {!isEmptyNew && sessionFindOpen && (
          <ChatSessionFindBar
            query={sessionFindQuery}
            currentIndex={safeSessionFindIndex}
            totalCount={sessionFindMatches.length}
            searchingRemote={remoteFindLoading}
            jumping={findJumping}
            inputRef={findInputRef}
            onQueryChange={(next) => {
              setSessionFindQuery(next);
              setSessionFindIndex(0);
              findShouldScrollRef.current = true;
              if (next.trim() && messages.length > 0) {
                setVisibleCount((current) => Math.max(current, entryIds.length + 200));
              }
            }}
            onPrev={() => stepSessionFind(-1)}
            onNext={() => stepSessionFind(1)}
            onClose={closeSessionFind}
          />
        )}
        <ChatMinimapLayer
          isMobile={isMobile}
          pendingScrollRestore={Boolean(pendingScrollRestore)}
          mobileNavigationOpen={mobileNavigationOpen}
          sessionKey={session?.id ?? sessionIdRef.current ?? "new"}
          sessionId={session?.id ?? sessionIdRef.current ?? null}
          messages={messages}
          streamingMessage={streamState.streamingMessage}
          scrollContainerRef={scrollContainerRef}
          messageRefs={messageRefs}
          onRevealHistory={revealHistoryForMinimap}
          onCloseMobileNav={closeMobileNavigation}
        />
        </>}
      </div>

      <QuoteSelectionToolbar
        quotedSelection={quotedSelection}
        quoteInputOpen={quoteInputOpen}
        quoteSubmitting={quoteSubmitting}
        quoteError={quoteError}
        quotePopoverRef={quotePopoverRef}
        quoteChatInputRef={quoteChatInputRef}
        quickQuoteToolbar={quickQuoteToolbar}
        bashRunning={bashRunning}
        isCodexSession={isCodexSession}
        isAcpSession={isAcpSession}
        hasAskInNewChat={Boolean(onAskInNewChat)}
        onSetQuoteInputOpen={setQuoteInputOpen}
        onCloseQuotedSelection={closeQuotedSelection}
        onAskSelectionHere={askSelectionHere}
        onRunQuickQuoteAction={runQuickQuoteAction}
        onAskSelectionInNewChat={askSelectionInNewChat}
      />

      {mountFallbackAnnotations && (
        <NativeQuoteAnnotations sessionId={session?.id ?? sessionIdRef.current ?? null} />
      )}

      <div className="chat-composer-footer relative shrink-0" key="chat-input-container"
        style={reserveNoticeSpace ? { minHeight: 0, flexShrink: 1, overflowY: "auto" } : undefined}>
        {!isEmptyNew && (
          <div
            style={{
              position: "absolute",
              bottom: "100%",
              left: 0,
              right: columnEndInset,
              display: "flex",
              justifyContent: "center",
              paddingBottom: 10,
              pointerEvents: "none",
              zIndex: 20,
            }}
          >
            <ChatScrollToBottom
              visible={showScrollToBottom && !pendingScrollRestore}
              sessionId={session?.id ?? null}
              containerRef={scrollContainerRef}
              label={t("chat.scrollToLatest")}
            />
          </div>
        )}
        {chatInputElement}
        {!isEmptyNew && <ExtensionStatusBar
          statuses={extensionStatuses}
          widgets={extensionWidgets}
          session={session}
          sidebarCollapsed={sidebarCollapsed}
          collapsedTitle={collapsedTitle}
          onExpandSidebar={onExpandSidebar}
          renderSlot={!isEmptyNew && !isCodexSession}
          isSessionRunning={isSessionRunning}
          runtimeStatus={composerRuntimeStatus}
          inlineNotice={composerInlineNotice}
          columnEndInset={columnEndInset}
          onRuntimeAction={handleComposerStatusAction}
          onPauseNotice={setNoticePaused}
          onDismissNotice={dismissNotice}
        />}
      </div>
      {isEmptyNew && (
        <div className="chat-composer-footer shrink-0" data-new-session-status="true">
        <ExtensionStatusBar
          statuses={extensionStatuses}
          widgets={extensionWidgets}
          session={session}
          sidebarCollapsed={sidebarCollapsed}
          collapsedTitle={collapsedTitle}
          onExpandSidebar={onExpandSidebar}
          isSessionRunning={isSessionRunning}
          runtimeStatus={composerRuntimeStatus}
          inlineNotice={composerInlineNotice}
          columnEndInset={columnEndInset}
          onRuntimeAction={handleComposerStatusAction}
          onPauseNotice={setNoticePaused}
          onDismissNotice={dismissNotice}
        />
        </div>
      )}
    </div>
    </WebCardContext.Provider>
  );
});
