"use client";

import React, { useRef, useState, useCallback, useMemo, useEffect, useLayoutEffect, useImperativeHandle, forwardRef, KeyboardEvent } from "react";
import type { UserMessage } from "@/lib/types";
import { canAddSessionReference, withSessionReferences, type SessionReferenceTarget } from "@/lib/session-reference-target";
import {
  clearDraft,
  getDraft,
  getDraftInMemory,
  mergeRestoredSubmissionDraft,
  mergeRestoredSubmissionText,
  setDraft,
  type ChatDraft,
  type ChatDraftFile,
  type ChatDraftImage,
} from "@/lib/draft-store";
import { getDocumentPickerAccept, routeMediaPickerFiles } from "@/lib/composer-file-picker";
import {
  appendFileAttachmentsToText,
  getLanguageForFilename,
  parseUserMessageAttachments,
} from "@/lib/message-file-attachments";
import { MAX_ATTACHED_IMAGES, isBase64ImageWithinLimits } from "@/lib/image-attachments";
import { isBareMcpCommand, isBuiltinMcpCommand } from "@/lib/mcp-command";
import { isEnhancementPluginFastActive } from "@/lib/enhancement-settings.generated";
import { requestSwitchComposerMode } from "@/lib/native-composer-mode-store";
import { getActiveQuickReplySnapshot, getNativeComposerSubmissionState, parseNativeQuickReply, validNativeQuickReply, type NativeQuickReply } from "@/lib/native-quick-reply";
import { getNativeAnnotationCount, prepareNativeAnnotationSubmission } from "@/lib/native-quote-annotations-store";
import { hasInlineQuoteTokens, parseInlineQuoteSegments } from "@/lib/inline-quote-token";
import { applyQueueEditReinsert } from "@/lib/composer-queue-client";
import { isDeliveredTextReconciled, selectVisibleRetainedSubmissions } from "@/lib/composer-queue-identity";
import { isOptimisticSteerReconciled } from "@/lib/optimistic-steer-store";
import type { ComposerQueueImageAttachment } from "./ComposerQueue";
import { ComposerUndoStack, isMobileEnvironment } from "@/lib/native-composer-enhancements";
import { useIsMobile, focusComposerWithCaret, focusEditable } from "@/hooks/useIsMobile";
import { useI18n } from "@/hooks/useI18n";
import { useChatAppearance } from "@/hooks/useChatAppearance";
import { VerticalResizeHandle } from "./VerticalResizeHandle";
import { ThinkingSelector } from "./ThinkingSelector";
import { EngineModeSelector } from "./EngineModeSelector";
import { WorkgroupHandoffReviews } from "./WorkgroupHandoffReviews";
import { isSuggestionDoubleTap, type InlineSuggestion, type SuggestionTap } from "@/lib/inline-suggestion";
import { isQueueIdentityRecalled } from "@/lib/queue-recall-client";
import { selectRemovableSubmittedDraftKeys } from "./chat-input/submitted-draft-cleanup";
import { needsPromptRecovery, type PromptSubmissionPreviewIdentity } from "@/lib/prompt-submissions";
import {
  LazyComposerQueue,
  LazySavedPromptMenu,
  LazyToolbarModelSelector,
  preloadComposerQueue,
} from "./chat-input/ChatInputLazyControls";
import type {
  AttachedImage,
  PendingImageItem,
  PendingImageOwnerEntry,
  Props,
  ChatInputHandle,
  NativeComposerContextApi,
} from "./chat-input/chat-input-types";
import { isComposerFilePasteEnabled, VideoAttachmentPreview } from "./chat-input/ChatInputMediaHelpers";
import { COMPOSITION_END_ENTER_GRACE_MS, TEXT_COLLATOR, type ComposerMode, readComposerModeSnapshot, NativeComposerModeControls } from "./chat-input/NativeComposerModeControls";
import {
  resizeChatInputTextarea,
  cycleListIndex,
  ArgumentCompletionTarget,
  argumentCompletionSnapshotKey,
  argumentCompletionSnapshotIsCurrent,
  argumentCompletionIsSuppressed,
  ownsArgumentCompletionRequest,
  getArgumentCompletionTarget,
  replaceArgumentCompletion,
  argumentCompletionOwnsEscape,
  THINKING_LEVELS,
  THINKING_LEVEL_DESC_KEYS,
  BUILTIN_SLASH_COMMANDS,
  SLASH_SOURCE_ORDER,
  getSlashDescription,
  buildSlashCommandLayout,
  imageToDraftImage,
  offersBuiltinSlashCommandWhileStreaming,
  isExactSlashCommand,
  extractSlashQuery,
  submitsSlashCommandOnEnter,
  canClearBuiltinCommandInput,
  slashMatchRank,
  draftImagesToAttachedImages,
  getTooManyImagesNotice,
  canRestoreUserMessage,
  getUserMessageText,
  getUserMessageDraftImages,
  revokeImagePreview,
  modelSupportsImageInput,
  readOptionalComposerBridge,
} from "./chat-input/chat-input-helpers";
import { useDurableComposerControls } from "./chat-input/useDurableComposerControls";
import { ChatInputBanners } from "./chat-input/ChatInputBanners";
import { ChatInputPopovers } from "./chat-input/ChatInputPopovers";
import { ChatInputDurableControl } from "./chat-input/ChatInputDurableControl";
import { buildNativeComposerContextApi, createImperativeComposerHelpers } from "./chat-input/chatInputImperativeOps";
import { useChatInputComposerMenus } from "./chat-input/useChatInputComposerMenus";
import { useChatInputAttachmentsAndDrag } from "./chat-input/useChatInputAttachmentsAndDrag";
import { useChatInputUndoAndEffects } from "./chat-input/useChatInputUndoAndEffects";
import { useChatInputHeightResizer } from "./chat-input/useChatInputHeightResizer";
import {
  ComposerSendArrowIcon,
  ChatInputSteerFollowUpButtons,
  ChatInputAttachImageButton,
  ChatInputStopButton,
} from "./chat-input/ChatInputComposerActionsBar";

export {
  getArgumentCompletionTarget,
  argumentCompletionSnapshotKey,
  argumentCompletionSnapshotIsCurrent,
  argumentCompletionIsSuppressed,
  ownsArgumentCompletionRequest,
  argumentCompletionOwnsEscape,
  replaceArgumentCompletion,
  type ArgumentCompletionTarget,
};

export const ChatInput = forwardRef<ChatInputHandle, Props>(function ChatInput({
  onSend, onAbort, onSteer, onFollowUp, isStreaming, isToolBusy = false, isStopping = false, awaitingContinuation = false, executionEngine = "pi", connectionId, model, isAutoModelSelection, modelNames, modelList, modelError, modelsLoading, onModelChange, modelSwitching,
  durableModeEnabled = false, onDurableModeChange, durableSessionId = null, isCompacting = false, compactError, compactResult, inlineSuggestion, hasConversation = false, isLoading = false,
  thinkingDefaultEngine, thinkingLevel, isAutoThinkingSelection = false, onThinkingLevelChange, onThinkingLevelSelect, availableThinkingLevels, thinkingLevelMap,
  engineModeId, availableEngineModes, onEngineModeChange, serviceTier = "default", onServiceTierChange,
  retryInfo, queuedMessages, queueSyncStatus = "ready", inputHistory = [], retainedSubmissions = [], recoverableSubmissions = [], currentPromptSessionId, quickReplyEntryId, onConfirmSavedPrompt, onDiscardSavedPrompt, deliveredRequestIds = [], deliveredUserMessages, onSendNow, onRecallQueue, onRestoreRecall, onQueuePreviewChange,
  slashCommands, slashCommandsLoading, onLoadSlashCommands, onGetArgumentCompletions,
  onBuiltinCommand,
 onAudioUnlock,
  onPromptWithStreamingBehavior,
  draftKey,
  cwd,
  compact = false,
  columnEndInset,
  extensionPanel,
  extensionUiWaiting = false,
}: Props, ref) {
  const { t, locale } = useI18n();
  const { fontSize } = useChatAppearance();
  const isMobile = useIsMobile();
  const isCodexEngine = executionEngine === "codex";
  const isAcpEngine = executionEngine === "acp";
  const isPiEngine = !isCodexEngine && !isAcpEngine;
  const fileApiEngine: "pi" | "codex" = isCodexEngine ? "codex" : "pi";
  const [value, setValue] = useState(() => (draftKey ? getDraftInMemory(draftKey)?.value ?? "" : ""));
  const [hasEnhancedSubmissionPayload, setHasEnhancedSubmissionPayload] = useState(false);
  const [nativeQuickReply, setNativeQuickReply] = useState<NativeQuickReply | null>(null);
  const [quickReplyClaim, setQuickReplyClaim] = useState<string | null>(null);
  const [emptyContinueEnabled, setEmptyContinueEnabled] = useState(false);
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>(() => (
    draftKey ? draftImagesToAttachedImages(getDraftInMemory(draftKey)?.images) : []
  ));
  const [attachedReferences, setAttachedReferences] = useState<SessionReferenceTarget[]>(() => (
    draftKey ? getDraftInMemory(draftKey)?.references ?? [] : []
  ));
  const [attachedFiles, setAttachedFiles] = useState<ChatDraftFile[]>(() => (
    draftKey ? (getDraftInMemory(draftKey)?.files ?? []) : []
  ));
  const [documentPickerError, setDocumentPickerError] = useState<string | null>(null);
  const [composerFilePasteEnabled, setComposerFilePasteEnabled] = useState(() => isComposerFilePasteEnabled());
  const [composerEnterKeyHint, setComposerEnterKeyHint] = useState<"enter" | "send" | undefined>(undefined);
  useEffect(() => {
    const syncEnterKeyHint = () => {
      const mobileEnterEnabled = isEnhancementPluginFastActive("mobile-enter-newline");
      setComposerEnterKeyHint(mobileEnterEnabled && isMobileEnvironment() ? "enter" : "send");
    };
    syncEnterKeyHint();
    window.addEventListener("storage", syncEnterKeyHint);
    window.addEventListener("resize", syncEnterKeyHint);
    const coarseMql = window.matchMedia?.("(pointer: coarse)");
    const fineMql = window.matchMedia?.("(pointer: fine)");
    coarseMql?.addEventListener?.("change", syncEnterKeyHint);
    fineMql?.addEventListener?.("change", syncEnterKeyHint);
    return () => {
      window.removeEventListener("storage", syncEnterKeyHint);
      window.removeEventListener("resize", syncEnterKeyHint);
      coarseMql?.removeEventListener?.("change", syncEnterKeyHint);
      fineMql?.removeEventListener?.("change", syncEnterKeyHint);
    };
  }, [isMobile]);
  const [isFileDragActive, setIsFileDragActive] = useState(false);
  const [videoPreviewFile, setVideoPreviewFile] = useState<ChatDraftFile | null>(null);
  const trimmedValue = value.trimStart();
  const hasInlineQuoteMirror = hasInlineQuoteTokens(value);
  const bashMode = isPiEngine && attachedImages.length === 0 && attachedReferences.length === 0 && trimmedValue.startsWith("!");
  const bashExcluded = bashMode && trimmedValue.startsWith("!!");
  const extensionUiOpen = Boolean(extensionPanel);
  const [imageWarningDismissed, setImageWarningDismissed] = useState(false);
  const [compactResultDismissed, setCompactResultDismissed] = useState(false);
  const [compactErrorDismissed, setCompactErrorDismissed] = useState(false);
  useEffect(() => { setCompactResultDismissed(false); }, [compactResult]);
  useEffect(() => { setCompactErrorDismissed(false); }, [compactError]);
  const [builtinCommandPending, setBuiltinCommandPending] = useState(false);
  const builtinCommandPendingRef = useRef(false);
  const nativeQueueRequestIds = useMemo(
    () => [
      ...(queuedMessages?.steering ?? []).map((_, i) => queuedMessages?.requestIds?.steering?.[i] ?? null),
      ...(queuedMessages?.followUp ?? []).map((_, i) => queuedMessages?.requestIds?.followUp?.[i] ?? null),
    ],
    [queuedMessages?.steering, queuedMessages?.followUp, queuedMessages?.requestIds],
  );
  const hasVisibleRetainedSubmissions = useMemo(
    () => selectVisibleRetainedSubmissions({
      sessionId: draftKey ?? "",
      retainedSubmissions,
      nativeRequestIds: nativeQueueRequestIds,
      deliveredRequestIds,
      deliveredUserMessages,
      optimistic: [],
      isRecalled: (token, requestId) => isQueueIdentityRecalled(draftKey ?? "", token, requestId),
      isReconciled: (requestId) =>
        isOptimisticSteerReconciled(draftKey ?? "", requestId) ||
        isDeliveredTextReconciled(draftKey ?? "", requestId),
    }).length > 0,
    [draftKey, retainedSubmissions, nativeQueueRequestIds, deliveredRequestIds, deliveredUserMessages],
  );
  const queueSendNowInFlightRef = useRef(false);
  const handleQueueSendNow = useCallback(async (text: string, images?: ComposerQueueImageAttachment[]) => {
    if (queueSendNowInFlightRef.current) return;
    queueSendNowInFlightRef.current = true;
    try {
      if (onSendNow) {
        await onSendNow(text, images);
        return;
      }
      const attached: AttachedImage[] | undefined = images && images.length > 0
        ? images.map((img) => ({
            data: img.data,
            mimeType: img.mimeType,
            previewUrl: img.previewUrl || `data:${img.mimeType};base64,${img.data}`,
          }))
        : undefined;
      if (!text.trim() && (!attached || attached.length === 0)) return;
      await Promise.resolve(onSend(text, attached));
    } finally {
      queueSendNowInFlightRef.current = false;
    }
  }, [onSend, onSendNow]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const quoteMirrorRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!hasInlineQuoteMirror) return;
    const ta = textareaRef.current;
    const mirror = quoteMirrorRef.current;
    if (!ta || !mirror) return;
    const syncMirror = () => {
      try {
        const cs = window.getComputedStyle(ta);
        const props = [
          "font-family", "font-size", "font-weight", "font-style", "font-stretch",
          "font-kerning", "font-variant-ligatures", "font-feature-settings",
          "font-variation-settings", "font-optical-sizing",
          "letter-spacing", "word-spacing", "line-height",
          "padding-top", "padding-right", "padding-bottom", "padding-left",
          "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
          "text-transform", "text-indent", "white-space", "word-break", "overflow-wrap", "tab-size",
          "text-rendering", "-webkit-font-smoothing",
        ];
        for (const prop of props) mirror.style.setProperty(prop, cs.getPropertyValue(prop));
        if (ta.clientWidth > 0) {
          mirror.style.width = `${ta.clientWidth}px`;
          mirror.style.right = "auto";
        } else {
          mirror.style.removeProperty("width");
          mirror.style.removeProperty("right");
        }
        mirror.scrollTop = ta.scrollTop;
      } catch { /* ignore */ }
    };
    syncMirror();
    let cancelled = false;
    document.fonts?.ready?.then(() => { if (!cancelled) syncMirror(); }).catch(() => {});
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncMirror) : null;
    ro?.observe(ta);
    window.addEventListener("resize", syncMirror);
    return () => {
      cancelled = true;
      ro?.disconnect();
      window.removeEventListener("resize", syncMirror);
    };
  }, [value, hasInlineQuoteMirror, compact, isCodexEngine]);
  const imageFileInputRef = useRef<HTMLInputElement>(null);
  const documentFileInputRef = useRef<HTMLInputElement>(null);
  const documentPickerGenerationRef = useRef(0);
  const isMountedRef = useRef(true);
  const documentPickerAccept = useMemo(() => getDocumentPickerAccept(), []);
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);
  // Track whether the physical Enter key that ended IME composition has been
  // released. A fresh deliberate Enter inside the grace window must send;
  // only the composition-confirming keystroke itself stays swallowed.
  const compositionEnterReleasedRef = useRef(true);
  // True only while the Enter keydown currently held down was intercepted as
  // an IME confirmation; compositionend for space/click commits must not mark
  // the next deliberate Enter as still confirming.
  const compositionConfirmKeyActiveRef = useRef(false);
  const undoStackRef = useRef<ComposerUndoStack | null>(null);
  if (!undoStackRef.current) {
    undoStackRef.current = new ComposerUndoStack(value);
  }
  const undoDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftKeyRef = useRef(draftKey);
  const committedImageOwnerRef = useRef<{ key: string | undefined; mounted: boolean }>({ key: draftKey, mounted: false });
  const pendingImageOwnersRef = useRef(new Set<PendingImageOwnerEntry>());
  const [, setImageProcessingRevision] = useState(0);
  const pendingImagesForOwner = useCallback((key: string | undefined) => {
    let count = 0;
    for (const owner of pendingImageOwnersRef.current) if (owner.key === key) count += owner.count;
    return count;
  }, []);
  useLayoutEffect(() => {
    committedImageOwnerRef.current = { key: draftKey, mounted: true };
    return () => { committedImageOwnerRef.current = { key: draftKey, mounted: false }; };
  }, [draftKey]);
  const valueRef = useRef(value);
  const attachedImagesRef = useRef(attachedImages);
  const attachedReferencesRef = useRef(attachedReferences);
  attachedReferencesRef.current = attachedReferences;
  const attachedFilesRef = useRef(attachedFiles);
  attachedFilesRef.current = attachedFiles;
  const rawComposerFilesMapRef = useRef<Map<string, File>>(new Map());
  const pendingImageCountRef = useRef(0);
  const quickReplyClaimRef = useRef<string | null>(null);
  const quickReplyContextRef = useRef({ sessionId: currentPromptSessionId, assistantEntryId: quickReplyEntryId, isStreaming, isLoading });
  quickReplyContextRef.current = { sessionId: currentPromptSessionId, assistantEntryId: quickReplyEntryId, isStreaming, isLoading };
  const draftHydrationPromiseRef = useRef<Promise<void>>(Promise.resolve());
  const draftHydratedKeyRef = useRef<string | null>(null);
  const composerHandleRef = useRef<ChatInputHandle | null>(null);
  const composerInstanceTokenRef = useRef(Symbol("chat-input"));
  const composerContextApiRef = useRef<NativeComposerContextApi | null>(null);
  if (!composerContextApiRef.current) {
    composerContextApiRef.current = buildNativeComposerContextApi({
      draftKeyRef,
      valueRef,
      attachedImagesRef,
      attachedFilesRef,
      pendingImageCountRef,
      textareaRef,
      composerHandleRef,
    });
  }

  const setHashQueryRef = useRef<(v: null) => void>(() => {});
  const addSessionReference = useCallback((reference: SessionReferenceTarget) => {
    const current = attachedReferencesRef.current;
    const next = canAddSessionReference(current, reference.id) ? [...current, reference] : current;
    if (next !== current) {
      attachedReferencesRef.current = next;
      setAttachedReferences(next);
    }
    setHashQueryRef.current(null);
    focusComposerWithCaret(textareaRef.current, { caret: "end" });
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      if (focusComposerWithCaret(ta, { caret: "end" })) {
        resizeChatInputTextarea(ta);
      }
    });
  }, []);

  const {
    slashMenuOpen, setSlashMenuOpen, slashActiveIndex, setSlashActiveIndex, slashMenuMaxHeight, setSlashMenuMaxHeight,
    argumentCompletions, setArgumentCompletions, argumentCompletionIndex, setArgumentCompletionIndex, argumentCompletionMaxHeight, setArgumentCompletionMaxHeight, setArgumentCaretRevision,
    atQuery, setAtQuery, atMenuOpen, setAtMenuOpen, atMenuMaxHeight, setAtMenuMaxHeight, atActiveIndex, setAtActiveIndex,
    hashQuery, setHashQuery, hashMenuOpen, setHashMenuOpen, hashMenuMaxHeight, hashActiveIndex, setHashActiveIndex, hashSessions, hashLoading,
    atPluginEnabled, atPluginMatch, atPluginMenuOpen, setAtPluginMenuOpen, atPluginActiveIndex, setAtPluginActiveIndex, atPluginSkillState,
    historyMenuOpen, setHistoryMenuOpen, historyActiveIndex, setHistoryActiveIndex,
    fileIndex, fileIndexLoading, skillDormancy, setSkillDormancyState,
    historyMenuRef, slashCommandsRequestedRef, argumentCompletionRequestRef, argumentCompletionAbortRef,
    argumentCompletionSnapshotRef, argumentCompletionRequestSnapshotRef, argumentCompletionSuppressedRef,
    argumentCompletionMenuRef, argumentCompletionItemRefs, slashMenuRef, slashItemRefs,
    atMenuRef, atItemRefs, hashMenuRef, hashItemRefs, atPluginMenuRef, atPluginItemRefs, historyItemRefs,
    argumentCompletionVisible,
    atPluginContextIdentity, needsServerSearch, serverResultInUse, updateAtQuery, updateHashQuery,
    hashMatches, hashGaveUp, applyHashCompletion, refreshAtQueryFromTextarea,
    atPluginExtraItems, atPluginMatches, atMatches, applyAtCompletion, applyAtPluginCompletion,
    invalidateArgumentCompletion, applyArgumentCompletion, applyHistoryInput, applySlashCommand,
  } = useChatInputComposerMenus({
    cwd, compact, isCodexEngine, extensionUiOpen, textareaRef, value, valueRef, setValue,
    draftKey, draftKeyRef, currentPromptSessionId, executionEngine: fileApiEngine, connectionId, isComposingRef,
    slashCommands, inputHistory, onGetArgumentCompletions, addSessionReference,
  });
  setHashQueryRef.current = setHashQuery;

  const queuedSubmissionPendingRef = useRef(false);
  const [queuedSubmissionPending, setQueuedSubmissionPending] = useState(false);
  type QueuedSubmissionPreviewItem = {
    token: object; previewKey: string; identity: PromptSubmissionPreviewIdentity | null;
    draftKey: string | undefined; text: string; kind: "steering" | "followUp";
    images: { data: string; mimeType: string }[];
    minAuthoritativeTextCount?: number;
  };
  const [queuedSubmissionPreview, setQueuedSubmissionPreview] = useState<QueuedSubmissionPreviewItem | null>(null);
  const queuedSubmissionPreviewRef = useRef<QueuedSubmissionPreviewItem | null>(null);
  queuedSubmissionPreviewRef.current = queuedSubmissionPreview;
  const [archivedQueuedPreviews, setArchivedQueuedPreviews] = useState<QueuedSubmissionPreviewItem[]>([]);
  const archivedQueuedPreviewsRef = useRef<QueuedSubmissionPreviewItem[]>([]);
  archivedQueuedPreviewsRef.current = archivedQueuedPreviews;
  // A single Escape must not abort a run: the first press only arms the stop,
  // and a second press inside this window performs it. This targets accidental
  // key presses without removing the keyboard shortcut.
  const [escapeStopArmed, setEscapeStopArmed] = useState(false);
  const escapeStopArmedRef = useRef(false);
  const escapeStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearEscapeStopArm = useCallback(() => {
    if (escapeStopTimerRef.current) {
      clearTimeout(escapeStopTimerRef.current);
      escapeStopTimerRef.current = null;
    }
    if (escapeStopArmedRef.current) {
      escapeStopArmedRef.current = false;
      setEscapeStopArmed(false);
    }
  }, []);
  useEffect(() => () => {
    if (escapeStopTimerRef.current) clearTimeout(escapeStopTimerRef.current);
  }, []);
  // Leaving the running state (finish, stop, error) drops a stale armed flag
  // and clears transient streaming-queue optimistic previews once no submission is in flight.
  useEffect(() => {
    if (!isStreaming) clearEscapeStopArm();
  }, [isStreaming, clearEscapeStopArm]);
  useEffect(() => {
    if (!isStreaming && !queuedSubmissionPending) {
      if (queuedSubmissionPreview !== null) setQueuedSubmissionPreview(null);
      if (archivedQueuedPreviews.length > 0) setArchivedQueuedPreviews([]);
    }
  }, [isStreaming, queuedSubmissionPending, queuedSubmissionPreview, archivedQueuedPreviews.length]);
  const isQueuedPreviewReconciled = (preview: QueuedSubmissionPreviewItem): boolean => {
    if (preview.draftKey !== draftKey) return true;
    if (preview.identity && (
      deliveredRequestIds.includes(preview.identity.requestId)
      || isQueueIdentityRecalled(draftKey ?? "", null, preview.identity.requestId)
      || retainedSubmissions.some(row => row.requestId === preview.identity!.requestId)
      || Object.values(queuedMessages?.requestIds ?? {}).flat().includes(preview.identity.requestId)
    )) {
      return true;
    }
    const bucketRequestIds = queuedMessages?.requestIds?.[preview.kind];
    const hasAuthoritativeIds = Array.isArray(bucketRequestIds) && bucketRequestIds.some(Boolean);
    if (!hasAuthoritativeIds && !preview.identity) {
      const authoritativeMatches = (queuedMessages?.[preview.kind] ?? []).filter((t) => t === preview.text).length;
      const requiredMatches = Math.max(1, preview.minAuthoritativeTextCount ?? 1);
      if (authoritativeMatches >= requiredMatches) return true;
    }
    return false;
  };
  const queuedPreviewVisible = Boolean(queuedSubmissionPreview && !isQueuedPreviewReconciled(queuedSubmissionPreview));
  const visibleArchivedQueuedPreviews = archivedQueuedPreviews.filter((item) => !isQueuedPreviewReconciled(item));
  useEffect(() => {
    if (queuedSubmissionPreview && !queuedPreviewVisible) setQueuedSubmissionPreview(null);
  }, [queuedSubmissionPreview, queuedPreviewVisible]);
  useEffect(() => {
    if (archivedQueuedPreviews.length !== visibleArchivedQueuedPreviews.length) {
      setArchivedQueuedPreviews(visibleArchivedQueuedPreviews);
    }
  }, [archivedQueuedPreviews.length, visibleArchivedQueuedPreviews]);
  const queuePreviewIdentity = queuedPreviewVisible ? queuedSubmissionPreview?.identity ?? null : null;
  useLayoutEffect(() => {
    onQueuePreviewChange?.(queuePreviewIdentity);
    return () => onQueuePreviewChange?.(null);
  }, [queuePreviewIdentity, onQueuePreviewChange]);
  const queuedCount = (queuedMessages?.steering?.length ?? 0) + (queuedMessages?.followUp?.length ?? 0);
  valueRef.current = value;
  attachedImagesRef.current = attachedImages;
  attachedFilesRef.current = attachedFiles;

  const [suggestionComposing, setSuggestionComposing] = useState(false);
  const [consumedSuggestionKey, setConsumedSuggestionKey] = useState<string | null>(null);
  const suggestionKey = inlineSuggestion ? JSON.stringify([draftKey, inlineSuggestion.sessionId, inlineSuggestion.id, inlineSuggestion.text]) : null;
  const visibleSuggestion = !compact && inlineSuggestion?.sessionId === draftKey && value.length === 0
    && !isStreaming && !suggestionComposing && !hasEnhancedSubmissionPayload && attachedImages.length === 0
    && attachedFiles.length === 0
    && !slashMenuOpen && !atMenuOpen && !historyMenuOpen && !extensionPanel
    && !queuedMessages?.steering.length && !queuedMessages?.followUp.length
    && consumedSuggestionKey !== suggestionKey ? inlineSuggestion : null;
  const quickReplyKey = nativeQuickReply ? JSON.stringify([nativeQuickReply.sessionId, nativeQuickReply.assistantEntryId]) : null;
  const displayedQuickReply = nativeQuickReply && nativeQuickReply.sessionId === currentPromptSessionId
    && nativeQuickReply.assistantEntryId === quickReplyEntryId && !isStreaming && !isLoading && !compact
    && value.trim().length === 0 && attachedImages.length === 0 && attachedFiles.length === 0 && !hasEnhancedSubmissionPayload
    ? nativeQuickReply : null;
  const quickReplyClaimed = Boolean(displayedQuickReply && quickReplyKey && quickReplyClaim === quickReplyKey);
  const allowEmptyContinue = !displayedQuickReply && !compact && hasConversation && !isLoading && emptyContinueEnabled && !isStreaming && !suggestionComposing
    && !visibleSuggestion && value.trim().length === 0 && attachedImages.length === 0 && attachedFiles.length === 0 && attachedReferences.length === 0 && !hasEnhancedSubmissionPayload;
  const lastSuggestionTapRef = useRef<SuggestionTap | null>(null);
  const suggestionTouchRef = useRef<{id: number; x: number; y: number; key: string} | null>(null);
  const acceptInlineSuggestion = useCallback(() => {
    const ta = textareaRef.current;
    if (!visibleSuggestion || !suggestionKey || draftKeyRef.current !== draftKey
      || valueRef.current !== "" || !ta || ta.value !== "" || isComposingRef.current) return false;
    valueRef.current = visibleSuggestion.text;
    setValue(visibleSuggestion.text);
    setConsumedSuggestionKey(suggestionKey);
    lastSuggestionTapRef.current = null;
    requestAnimationFrame(() => {
      if (textareaRef.current !== ta || draftKeyRef.current !== draftKey) return;
      focusEditable(ta, {preventScroll: true});
      ta.setSelectionRange(visibleSuggestion.text.length, visibleSuggestion.text.length);
      resizeChatInputTextarea(ta);
    });
    return true;
  }, [visibleSuggestion, suggestionKey, draftKey]);
  const cancelSuggestionTouch = useCallback(() => {
    suggestionTouchRef.current = null;
    lastSuggestionTapRef.current = null;
  }, []);
  const startSuggestionTouch = useCallback((event: React.TouchEvent<HTMLTextAreaElement>) => {
    if (!visibleSuggestion || !suggestionKey || event.touches.length !== 1 || isComposingRef.current
      || (window.getSelection()?.toString() ?? "").length > 0) { cancelSuggestionTouch(); return; }
    const touch = event.touches[0];
    suggestionTouchRef.current = {id: touch.identifier, x: touch.clientX, y: touch.clientY, key: suggestionKey};
  }, [visibleSuggestion, suggestionKey, cancelSuggestionTouch]);
  const moveSuggestionTouch = useCallback((event: React.TouchEvent<HTMLTextAreaElement>) => {
    const active = suggestionTouchRef.current;
    const touch = event.touches[0];
    if (!active || event.touches.length !== 1 || touch.identifier !== active.id
      || Math.hypot(touch.clientX - active.x, touch.clientY - active.y) > 8) cancelSuggestionTouch();
  }, [cancelSuggestionTouch]);
  const endSuggestionTouch = useCallback((event: React.TouchEvent<HTMLTextAreaElement>) => {
    const active = suggestionTouchRef.current;
    suggestionTouchRef.current = null;
    const touch = Array.from(event.changedTouches).find(item => item.identifier === active?.id);
    if (!active || !touch || event.touches.length || !visibleSuggestion || active.key !== suggestionKey
      || Math.hypot(touch.clientX - active.x, touch.clientY - active.y) > 8) { cancelSuggestionTouch(); return; }
    const next = {time: performance.now(), x: touch.clientX, y: touch.clientY, key: active.key};
    if (isSuggestionDoubleTap(lastSuggestionTapRef.current, next) && acceptInlineSuggestion()) {
      event.preventDefault();
      lastSuggestionTapRef.current = null;
    } else lastSuggestionTapRef.current = next;
  }, [visibleSuggestion, suggestionKey, acceptInlineSuggestion, cancelSuggestionTouch]);

  const buildCurrentDraft = useCallback((overrides?: Partial<ChatDraft>): ChatDraft => {
    const nextValue = overrides && "value" in overrides ? (overrides.value ?? "") : valueRef.current;
    const nextImages = overrides && "images" in overrides
      ? (overrides.images ?? [])
      : attachedImagesRef.current.map(imageToDraftImage);
    const nextFiles = overrides && "files" in overrides
      ? (overrides.files ?? [])
      : attachedFilesRef.current;
    const nextReferences = overrides && "references" in overrides
      ? (overrides.references ?? [])
      : attachedReferencesRef.current;
    return {
      value: nextValue,
      images: nextImages,
      ...(nextFiles.length > 0 ? { files: nextFiles } : {}),
      ...(nextReferences.length > 0 ? { references: nextReferences } : {}),
    };
  }, []);

  const replaceAttachedImage = useCallback<ChatInputHandle["replaceAttachedImage"]>((index, expectedImage, replacement) => {
    const current = attachedImagesRef.current;
    if (!Number.isInteger(index) || index < 0 || index >= current.length
      || current[index] !== expectedImage || !replacement?.data
      || !replacement.mimeType?.startsWith("image/")
      || !isBase64ImageWithinLimits({ data: replacement.data, mimeType: replacement.mimeType })) return false;
    const nextImage: AttachedImage = {
      data: replacement.data, mimeType: replacement.mimeType,
      previewUrl: replacement.previewUrl || `data:${replacement.mimeType};base64,${replacement.data}`,
    };
    const next = current.slice();
    next[index] = nextImage;
    attachedImagesRef.current = next;
    setAttachedImages((previous) => {
      if (previous[index] !== expectedImage) return previous;
      revokeImagePreview(expectedImage);
      return next;
    });
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (textareaRef.current) focusComposerWithCaret(textareaRef.current);
      });
    }
    const owner = draftKeyRef.current;
    if (owner) setDraft(owner, typeof buildCurrentDraft === "function"
      ? buildCurrentDraft({ images: next.map(imageToDraftImage) })
      : {
          value: valueRef.current,
          images: next.map(imageToDraftImage),
          ...(attachedFilesRef.current.length ? { files: attachedFilesRef.current } : {}),
          ...(typeof attachedReferencesRef !== "undefined" && attachedReferencesRef.current.length
            ? { references: attachedReferencesRef.current }
            : {}),
        });
    return true;
  }, [buildCurrentDraft]);

  const handleImageEditSave = useCallback(async (
    index: number,
    expectedImage: AttachedImage,
    expectedDraftKey: string | null | undefined,
    replacement: { data: string; mimeType: string; previewUrl?: string }
  ): Promise<boolean> => {
    const currentKey = draftKeyRef.current ?? null;
    const targetKey = expectedDraftKey ?? null;
    if (currentKey !== targetKey && expectedDraftKey !== undefined && draftKeyRef.current !== undefined) return false;
    // Reuse the composer's single attachment mutation boundary: it checks
    // object identity and the image limits before updating state and draft.
    return replaceAttachedImage(index, expectedImage, replacement);
  }, [replaceAttachedImage]);

  const {
    processImageFiles, removeImage, removeSessionReference, referenceTooltip,
    clearImages, clearFiles, clearInput, processNativeFiles, consumeDocumentFiles,
    handleComposerDragOver, handleComposerDragLeave, handleComposerDrop,
    handleDocumentInputClick, handleRetryFile, handleRemoveFile, closeVideoPreview,
    resizeTextarea,
  } = useChatInputAttachmentsAndDrag({
    compact, locale, isCodexEngine, draftKey, cwd, currentPromptSessionId, executionEngine: fileApiEngine, connectionId,
    composerFilePasteEnabled, setComposerFilePasteEnabled, setIsFileDragActive, setVideoPreviewFile,
    value, attachedImages, attachedFiles, attachedReferences,
    textareaRef, documentFileInputRef, documentPickerGenerationRef, isMountedRef, undoStackRef, undoDebounceTimerRef,
    draftKeyRef, draftHydratedKeyRef, draftHydrationPromiseRef,
    valueRef, attachedImagesRef, attachedFilesRef, attachedReferencesRef, buildCurrentDraft, rawComposerFilesMapRef,
    pendingImagesForOwner, pendingImageOwnersRef, pendingImageCountRef, setImageProcessingRevision,
    committedImageOwnerRef, composerContextApiRef,
    argumentCompletionRequestRef, argumentCompletionAbortRef, argumentCompletionRequestSnapshotRef,
    argumentCompletionSnapshotRef, argumentCompletionSuppressedRef, setArgumentCompletions,
    setValue, setAttachedImages, setAttachedReferences, setAttachedFiles, setDocumentPickerError,
    setAtQuery, setHashQuery, setHistoryMenuOpen, addSessionReference,
  });

  // 新建或切换进入任意会话（非 compact、无阻塞扩展面板）时，自动把桌面端光标移入输入框末尾；移动端由 focusEditable 拒绝，避免间接弹出软键盘。
  const autoFocusedDraftKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (compact || extensionUiOpen || !draftKey) return;
    if (autoFocusedDraftKeyRef.current === draftKey) return;
    let cancelled = false;
    let frame = 0;
    let attempts = 0;
    const tryFocus = () => {
      if (cancelled || draftKeyRef.current !== draftKey) return;
      const ta = textareaRef.current;
      if (!ta || !ta.isConnected) {
        if (attempts++ < 10) frame = requestAnimationFrame(tryFocus);
        return;
      }
      autoFocusedDraftKeyRef.current = draftKey;
      if (focusComposerWithCaret(ta, { caret: "end" })) {
        resizeChatInputTextarea(ta);
      }
    };
    frame = requestAnimationFrame(tryFocus);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [compact, draftKey, extensionUiOpen]);

  useImperativeHandle(ref, () => {
    const ops = createImperativeComposerHelpers({
      textareaRef, valueRef, value, draftKeyRef, attachedImagesRef, attachedFilesRef, attachedReferencesRef, buildCurrentDraft,
      pendingImageCountRef, draftHydrationPromiseRef, pendingImageOwnersRef, pendingImagesForOwner,
      setValue, setAtQuery, setHistoryMenuOpen, setAttachedImages, setAttachedFiles, setAttachedReferences,
      consumeDocumentFiles, processImageFiles,
    });
    const handle: ChatInputHandle = {
      addSessionReference,
      instanceToken: composerInstanceTokenRef.current,
      focusEditable() {
        const ok = focusComposerWithCaret(textareaRef.current);
        if (!ok && typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => {
            if (textareaRef.current) focusComposerWithCaret(textareaRef.current);
          });
        }
        return ok;
      },
      insertIfEmpty: ops.insertIfEmpty,
      replaceMessage: ops.replaceMessage,
      restoreIdentified: ops.restoreIdentified,
      persistDraftNow: ops.persistDraftNow,
      prependText: ops.prependText,
      migrateDraft: ops.migrateDraft,
      rekeyDraft: ops.rekeyDraft,
    restoreSubmission(text: string, images?: ChatDraftImage[], targetDraftKey?: string, files?: ChatDraftFile[]) {
      if (!text.trim() && !images?.length && !files?.length) return;

      // clearInput is queued before the submission handler runs. Compose with
      // that queued state so a fast rejection cannot observe stale DOM text and
      // then get overwritten by the clear.
      const currentDraftKey = draftKeyRef.current;
      const destinationDraftKey = targetDraftKey ?? currentDraftKey;
      const targetsCurrentComposer = destinationDraftKey === currentDraftKey;
      const storedDraft = !targetsCurrentComposer && destinationDraftKey
        ? getDraft(destinationDraftKey)
        : null;
      const storedFiles = (typeof attachedFilesRef !== "undefined" && targetsCurrentComposer)
        ? (attachedFilesRef?.current ?? [])
        : (storedDraft?.files ?? []);
      const storedReferences = (typeof attachedReferencesRef !== "undefined" && targetsCurrentComposer)
        ? (attachedReferencesRef?.current ?? [])
        : (storedDraft?.references ?? []);
      const restoredDraft = mergeRestoredSubmissionDraft(
        text,
        images,
        targetsCurrentComposer ? valueRef.current : (storedDraft?.value ?? ""),
        targetsCurrentComposer
          ? attachedImagesRef.current.map(imageToDraftImage)
          : (storedDraft?.images ?? []),
        files,
        storedFiles.length > 0 ? storedFiles : undefined,
        undefined,
        storedReferences.length > 0 ? storedReferences : undefined,
      );
      // The first optimistic message switches ChatWindow out of its empty-state
      // layout and remounts this component. Persist synchronously so recovery is
      // not lost if this instance is the one being unmounted.
      if (destinationDraftKey) setDraft(destinationDraftKey, restoredDraft);
      if (!targetsCurrentComposer) return;
      const restoredIncomingImages = draftImagesToAttachedImages(images);
      const restoredImages = restoredIncomingImages.length
        ? [...restoredIncomingImages, ...attachedImagesRef.current]
        : attachedImagesRef.current;
      // Session promotion can rekey this composer before React flushes the
      // functional updates below, so update the imperative snapshot first.
      valueRef.current = restoredDraft.value;
      attachedImagesRef.current = restoredImages;
      attachedFilesRef.current = restoredDraft.files ?? [];
      setValue((current) => {
        const restored = mergeRestoredSubmissionText(text, current);
        valueRef.current = restored;
        return restored;
      });
      setAtQuery(null);
      setHistoryMenuOpen(false);
      if (restoredIncomingImages.length) {
        setAttachedImages((current) => {
          const next = [...restoredIncomingImages, ...current];
          attachedImagesRef.current = next;
          return next;
        });
      }
      if (files?.length) {
        setAttachedFiles((current) => {
          const next = mergeRestoredSubmissionDraft("", undefined, "", [], files, current).files ?? [];
          attachedFilesRef.current = next;
          return next;
        });
      }
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        focusEditable(ta, { preventScroll: true });
        ta.setSelectionRange(ta.value.length, ta.value.length);
        resizeChatInputTextarea(ta);
      });
    },
      insertText: ops.insertText,
      addImages: ops.addImages,
      addHistoryImage: ops.addHistoryImage,
      appendAttachedImage: ops.appendAttachedImage,
      replaceAttachedImage,
      mergeExternalDraft(draft) {
        const applied = ops.mergeExternalDraft(draft);
        if (applied) {
          undoStackRef.current?.push(valueRef.current, valueRef.current.length, valueRef.current.length);
        }
        return applied;
      },
    };
    composerHandleRef.current = handle;
    return handle;
  });

  const runBuiltinCommand = useCallback(async (msg: string): Promise<boolean> => {
    if (attachedImages.length || !msg.startsWith("/") || !onBuiltinCommand) return false;
    if (builtinCommandPendingRef.current) return true;
    builtinCommandPendingRef.current = true;
    setBuiltinCommandPending(true);
    try {
      const result = await onBuiltinCommand(msg);
      if (!result.handled) return false;
      if (!result.error && canClearBuiltinCommandInput(valueRef.current, attachedImagesRef.current.length, msg)) clearInput();
      return true;
    } finally {
      builtinCommandPendingRef.current = false;
      setBuiltinCommandPending(false);
    }
  }, [attachedImages.length, clearInput, onBuiltinCommand]);

  const lastSubmissionAtRef = useRef(-Infinity);
  const directSubmissionPendingRef = useRef(false);
  const handleStopClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    // A send button can become Stop between the two taps of one gesture.
    // Keyboard activation and the dedicated Escape shortcut remain immediate.
    if (awaitingContinuation || (event.detail !== 0 && performance.now() - lastSubmissionAtRef.current < 500)) return;
    onAbort();
  }, [onAbort, awaitingContinuation]);

  const hasUploadingFiles = attachedFiles.some((f) => f.status === "uploading" || f.status === "reading");
  const hasErrorFiles = attachedFiles.some((f) => f.status === "error");
  const pendingImages: PendingImageItem[] = [];
  for (const owner of pendingImageOwnersRef.current) {
    if (owner.key === draftKey && Array.isArray(owner.items) && owner.items.length > 0) {
      pendingImages.push(...owner.items);
    }
  }
  const isImageProcessing = pendingImagesForOwner(draftKey) > 0;
  const hasFilesBlockingSend = hasUploadingFiles || hasErrorFiles || isImageProcessing;

  const handleSend = useCallback(async (event?: React.MouseEvent<HTMLButtonElement>) => {
    const filesBlocking = (typeof attachedFilesRef !== "undefined" && attachedFilesRef?.current)
      ? attachedFilesRef.current.some((f) => f.status === "uploading" || f.status === "reading" || f.status === "error")
      : false;
    if (filesBlocking || pendingImagesForOwner(draftKeyRef.current) > 0) return;
    // The action executed by a button click must be exactly the one rendered.
    // Empty Enter from the textarea deliberately keeps its existing behavior.
    const quick = event?.type === "click" ? displayedQuickReply : null;
    const quickKey = quick ? JSON.stringify([quick.sessionId, quick.assistantEntryId]) : null;
    const readSubmissionState = () => {
      const context = quickReplyContextRef.current;
      const hasTextNow = Boolean(valueRef.current.trim() || textareaRef.current?.value.trim() || isComposingRef.current);
      const hasAttachmentsNow = attachedImagesRef.current.length > 0 || attachedFilesRef.current.length > 0 || pendingImageCountRef.current > 0;
      const hasAnnotationsNow = typeof getNativeAnnotationCount === "function"
        && getNativeAnnotationCount(currentPromptSessionId ?? submissionDraftKey) > 0;
      return typeof getNativeComposerSubmissionState === "function"
        ? getNativeComposerSubmissionState({
          sessionId: context.sessionId,
          assistantEntryId: context.assistantEntryId,
          isBusy: context.isStreaming || context.isLoading,
          hasText: hasTextNow,
          hasAttachments: hasAttachmentsNow,
          hasAnnotations: hasAnnotationsNow,
        })
        : null;
    };
    if (quick && quickKey) {
      if (quickReplyClaimRef.current === quickKey) return;
      const fresh = readSubmissionState();
      const current = parseNativeQuickReply(fresh?.quickReply);
      const context = quickReplyContextRef.current;
      if (!validNativeQuickReply(quick, current, {
        sessionId: context.sessionId, assistantEntryId: context.assistantEntryId,
        isStreaming: context.isStreaming || context.isLoading,
        hasText: Boolean(valueRef.current.trim() || textareaRef.current?.value.trim() || isComposingRef.current),
        hasAttachments: attachedImagesRef.current.length > 0 || attachedFilesRef.current.length > 0 || pendingImageCountRef.current > 0,
        hasAnnotations: fresh?.hasAnnotations === true || fresh?.hasAttachments === true,
        suppressed: false,
      })) {
        window.dispatchEvent(new Event("pi-enh-composer-submission-state-change"));
        return;
      }
    }
    // Claim before the first await: one physical gesture can produce two
    // activations before React commits clearInput or the streaming state.
    if (directSubmissionPendingRef.current) return;
    directSubmissionPendingRef.current = true;
    const submissionDraftKey = draftKeyRef.current;
    let quickDispatched = false;
    if (quick && quickKey) {
      quickReplyClaimRef.current = quickKey;
      setQuickReplyClaim(quickKey);
      valueRef.current = quick.message;
      setValue(quick.message);
      setAtQuery(null);
    }
    const msg = valueRef.current.trim();
    const images = attachedImagesRef.current;
    const files = attachedFilesRef.current;
    try {
      if (quick?.mode === "fill") {
        requestAnimationFrame(() => {
          if (draftKeyRef.current !== submissionDraftKey || !textareaRef.current) return;
          focusEditable(textareaRef.current, { preventScroll: true });
          resizeChatInputTextarea(textareaRef.current);
        });
        return;
      }
      const currentImageCount = images.length;
      const builtinAllowed = !isStreaming || offersBuiltinSlashCommandWhileStreaming(msg) || /^\/(?:handoff|share)(?:\s|$)/i.test(msg.trim());
      if (builtinAllowed && await runBuiltinCommand(msg)) return;
      if (isStreaming || draftKeyRef.current !== submissionDraftKey || valueRef.current.trim() !== msg
        || attachedImagesRef.current !== images || attachedFilesRef.current !== files || pendingImagesForOwner(submissionDraftKey) > 0) return;
      if (quick) {
        const context = quickReplyContextRef.current;
        const current = typeof getActiveQuickReplySnapshot === "function"
          ? parseNativeQuickReply(getActiveQuickReplySnapshot({
            sessionId: context.sessionId,
            assistantEntryId: context.assistantEntryId,
            isBusy: context.isStreaming || context.isLoading,
          }))
          : null;
        const fresh = readSubmissionState();
        const domText = textareaRef.current?.value.trim() ?? "";
        if (!fresh || !validNativeQuickReply(quick, current, {
          sessionId: context.sessionId, assistantEntryId: context.assistantEntryId,
          isStreaming: context.isStreaming || context.isLoading,
          hasText: valueRef.current.trim() !== msg || Boolean(domText && domText !== msg) || isComposingRef.current,
          hasAttachments: attachedImagesRef.current.length > 0 || attachedFilesRef.current.length > 0 || pendingImageCountRef.current > 0,
          hasAnnotations: fresh?.hasAnnotations === true || fresh?.hasAttachments === true,
          suppressed: false,
        })) return;
      }
      const submission = typeof prepareNativeAnnotationSubmission === "function"
        ? prepareNativeAnnotationSubmission("send", msg)
        : null;
      const references = typeof attachedReferencesRef !== "undefined" ? (attachedReferencesRef?.current ?? []) : [];
      const refMerge = typeof withSessionReferences === "function" ? withSessionReferences : ((t: string) => t);
      const readyFiles = files.filter((f) => f.status === "uploaded" || f.status === "ready");
      const appendFn = typeof appendFileAttachmentsToText === "function" ? appendFileAttachmentsToText : ((t: string) => t);
      const rawSubmittedText = (submission?.text ?? msg) || (event?.type === "click" && allowEmptyContinue && currentImageCount === 0 && readyFiles.length === 0 && references.length === 0 ? "继续" : "");
      const baseSubmittedText = refMerge(rawSubmittedText, references);
      const submittedText = appendFn(baseSubmittedText, readyFiles);
      if (!submittedText && !currentImageCount) return;
      if (currentImageCount > MAX_ATTACHED_IMAGES) return;
      // The wire body embeds file references/content. Keep the original cards
      // separately for a definite rejection; never infer them from Markdown.
      const recovery = readyFiles.length ? {
        text: baseSubmittedText,
        files: readyFiles.map((file) => ({ ...file, previewUrl: undefined })),
      } : undefined;
      onAudioUnlock?.();
      clearInput();
      lastSubmissionAtRef.current = performance.now();
      onSend(submittedText, images.length ? images : undefined, recovery);
      if (!quick) {
        const reinsertSessionId = draftKeyRef.current ?? draftKey;
        if (reinsertSessionId) {
          void applyQueueEditReinsert(reinsertSessionId, "follow-up", baseSubmittedText)
            .catch(() => { /* slot stays recorded for the next attempt */ });
        }
      }
      quickDispatched = Boolean(quick);
      submission?.commit();
    } finally {
      directSubmissionPendingRef.current = false;
      if (quick && quickKey && !quickDispatched && quickReplyClaimRef.current === quickKey) {
        quickReplyClaimRef.current = null;
        setQuickReplyClaim(null);
      }
    }
  }, [hasFilesBlockingSend, displayedQuickReply, isStreaming, allowEmptyContinue, runBuiltinCommand, onSend, clearInput, onAudioUnlock, pendingImagesForOwner]);

  useEffect(() => {
    const claim = quickReplyClaimRef.current;
    if (!claim) return;
    const currentKey = currentPromptSessionId && quickReplyEntryId
      ? JSON.stringify([currentPromptSessionId, quickReplyEntryId]) : null;
    // A restored or newly typed draft is an explicit opportunity to retry.
    if (claim !== currentKey || (value.trim() && !directSubmissionPendingRef.current)) {
      quickReplyClaimRef.current = null;
      setQuickReplyClaim(null);
    }
  }, [currentPromptSessionId, quickReplyEntryId, value]);

  const slashMatch = extractSlashQuery(value, compact);
  const slashQuery = slashMatch ? slashMatch.query : null;

  const filteredSlashCommands = (() => {
    if (slashQuery === null) return [];
    const ampBuiltinCommands = isCodexEngine
      ? []
      : [
          ...(isPiEngine
            ? [{
                name: "handoff",
                description: locale === "en" ? "Hand off context to a new session (/handoff [focus])" : "交接上下文到新会话（/handoff [新焦点]）",
                source: "builtin" as const,
                availableWhileStreaming: true,
              }]
            : []),
          {
            name: "share",
            description: locale === "en" ? "Create or manage read-only share link" : "生成或管理当前会话只读分享链接",
            source: "builtin" as const,
            availableWhileStreaming: true,
          },
        ];
    const allBuiltinCommands = [...BUILTIN_SLASH_COMMANDS, ...ampBuiltinCommands];
    const builtinCommands = (isStreaming
      ? allBuiltinCommands.filter((command) => command.availableWhileStreaming)
      : allBuiltinCommands).filter((command) => isPiEngine || !["auto-compact", "clone", "mcp", "reload"].includes(command.name));
    const seenSlashNames = new Set(builtinCommands.map((c) => c.name.toLowerCase()));
    const mergedDynamic = (slashCommands ?? []).filter((command) => {
      const key = command.name.toLowerCase();
      if (seenSlashNames.has(key)) return false;
      seenSlashNames.add(key);
      return true;
    });
    const commands = [...builtinCommands, ...mergedDynamic];
    return [...commands]
      .filter((command) => {
        const name = command.name.toLowerCase();
        const description = getSlashDescription(command, t).toLowerCase();
        return name.includes(slashQuery) || description.includes(slashQuery);
      })
      .sort((a, b) => {
        const rankDelta = slashMatchRank(a, slashQuery, t) - slashMatchRank(b, slashQuery, t);
        if (rankDelta !== 0) return rankDelta;
        return SLASH_SOURCE_ORDER[a.source] - SLASH_SOURCE_ORDER[b.source]
          || TEXT_COLLATOR.compare(a.name, b.name);
      });
  })();

  const {
    commands: displayedSlashCommands,
    groups: groupedSlashCommands,
  } = buildSlashCommandLayout(filteredSlashCommands, skillDormancy);

  const slashCommandCountLabel = filteredSlashCommands.length === 1
    ? t(slashQuery ? "chat.match" : "chat.command")
    : t(slashQuery ? "chat.matches" : "chat.commands", { count: filteredSlashCommands.length });
  const hasInputText = Boolean(value.trim());
  const tooManyImagesNotice = getTooManyImagesNotice(attachedImages.length, MAX_ATTACHED_IMAGES, locale);
  const canSendMessage = !hasFilesBlockingSend && (hasInputText || attachedImages.length > 0 || attachedFiles.length > 0 || attachedReferences.length > 0 || hasEnhancedSubmissionPayload || (displayedQuickReply !== null && !quickReplyClaimed) || allowEmptyContinue) && !tooManyImagesNotice;
  const canQueueStreamingMessage = !hasFilesBlockingSend && (hasInputText || attachedImages.length > 0 || attachedFiles.length > 0 || attachedReferences.length > 0 || hasEnhancedSubmissionPayload) && !tooManyImagesNotice && !queuedSubmissionPending;
  // Warn when images are attached but the selected model is known not to accept
  // image input (#584), including a resolved default. Unknown models stay silent.
  const showImageUnsupportedWarning = (
    attachedImages.length > 0
    && !modelSupportsImageInput(model, modelList)
    && !imageWarningDismissed
  );
  useEffect(() => {
    if (attachedImages.length === 0) setImageWarningDismissed(false);
  }, [attachedImages.length]);

  const sendQueued = useCallback(async (mode: "steer" | "followup") => {
    const filesBlocking = (typeof attachedFilesRef !== "undefined" && attachedFilesRef?.current)
      ? attachedFilesRef.current.some((f) => f.status === "uploading" || f.status === "reading" || f.status === "error")
      : false;
    if (filesBlocking || pendingImagesForOwner(draftKeyRef.current) > 0) return;
    if (queuedSubmissionPendingRef.current) return;
    const msg = value.trim();
    const images = attachedImagesRef.current;
    const files = attachedFilesRef.current;
    const currentImageCount = Math.max(attachedImages.length, images.length);
    onAudioUnlock?.();
    if (!currentImageCount && onBuiltinCommand && (offersBuiltinSlashCommandWhileStreaming(msg) || /^\/(?:handoff|share)(?:\s|$)/i.test(msg.trim()))) {
      if (await runBuiltinCommand(msg)) return;
    }
    if (draftKeyRef.current !== draftKey || valueRef.current.trim() !== msg
      || attachedImagesRef.current !== images || attachedFilesRef.current !== files || pendingImagesForOwner(draftKey) > 0) return;
    const submission = typeof prepareNativeAnnotationSubmission === "function"
      ? prepareNativeAnnotationSubmission(mode, msg)
      : null;
    const readyFiles = files.filter((f) => f.status === "uploaded" || f.status === "ready");
    const appendFn = typeof appendFileAttachmentsToText === "function" ? appendFileAttachmentsToText : ((t: string) => t);
    const references = typeof attachedReferencesRef !== "undefined" ? (attachedReferencesRef?.current ?? []) : [];
    const refMerge = typeof withSessionReferences === "function" ? withSessionReferences : ((t: string) => t);
    const baseSubmittedText = refMerge(submission?.text ?? msg, references);
    const submittedText = appendFn(baseSubmittedText, readyFiles);
    if (!submittedText && !currentImageCount) return;
    if (currentImageCount > MAX_ATTACHED_IMAGES) return;
    // Annotations are not committed on a rejected queued send; retain the
    // original typed text separately so they cannot be appended twice.
    const recovery = readyFiles.length ? {
      text: msg,
      files: readyFiles.map((file) => ({ ...file, previewUrl: undefined })),
    } : undefined;
    lastSubmissionAtRef.current = performance.now();
    queuedSubmissionPendingRef.current = true;
    setQueuedSubmissionPending(true);
    const kind: "steering" | "followUp" = mode === "steer" ? "steering" : "followUp";
    const existingAuthoritativeSameText = (queuedMessages?.[kind] ?? []).filter((t) => t === submittedText).length;
    const activePreviewsSnapshot = [
      ...(typeof archivedQueuedPreviewsRef !== "undefined" ? archivedQueuedPreviewsRef.current : []),
      ...(typeof queuedSubmissionPreviewRef !== "undefined" && queuedSubmissionPreviewRef.current ? [queuedSubmissionPreviewRef.current] : []),
    ];
    const activePendingSameText = activePreviewsSnapshot.filter(
      (item) => !item.identity && item.draftKey === draftKeyRef.current && item.kind === kind && item.text === submittedText,
    ).length;
    const preview: QueuedSubmissionPreviewItem = {
      token: {}, previewKey: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, identity: null,
      draftKey: draftKeyRef.current, text: submittedText, kind,
      images: images.map(({ data, mimeType }) => ({ data, mimeType })),
      minAuthoritativeTextCount: existingAuthoritativeSameText + activePendingSameText + 1,
    };
    const priorPreview = typeof queuedSubmissionPreviewRef !== "undefined" ? queuedSubmissionPreviewRef.current : null;
    if (priorPreview && priorPreview.draftKey === draftKeyRef.current && typeof setArchivedQueuedPreviews === "function") {
      setArchivedQueuedPreviews((items) => items.some((item) => item.token === priorPreview.token) ? items : [...items, priorPreview]);
    }
    setQueuedSubmissionPreview(preview);
    // What the composer held when this submission was taken. The clear below
    // must never touch a composer that moved on or that the user typed into
    // again, but the sent text must not survive in a stored draft either: the
    // next session switch would hydrate it back as if it had never been sent.
    const submittedDraftKey = draftKeyRef.current;
    const submittedComposerValue = valueRef.current;
    let submittedCleared = false;
    const clearSubmittedComposer = () => {
      if (submittedCleared) return;
      const ownsComposer = draftKeyRef.current === submittedDraftKey
        && valueRef.current === submittedComposerValue
        && pendingImagesForOwner(submittedDraftKey) === 0
        && attachedImagesRef.current.length === images.length
        && attachedImagesRef.current.every((image, index) => image === images[index]);
      if (ownsComposer) {
        const submittedFileIds = new Set(readyFiles.map((file) => file.id));
        clearInput(attachedFilesRef.current.filter((file) => !submittedFileIds.has(file.id)));
        submittedCleared = true;
        return;
      }
      for (const key of selectRemovableSubmittedDraftKeys({
        submittedDraftKey,
        submittedValue: submittedComposerValue,
        currentDraftKey: draftKeyRef.current,
        currentComposerValue: valueRef.current,
      }, getDraft)) {
        clearDraft(key);
      }
      submittedCleared = true;
    };
    const onRegistered = (identity: PromptSubmissionPreviewIdentity) => {
      setQueuedSubmissionPreview((current) => current?.token === preview.token ? { ...current, identity } : current);
      if (typeof setArchivedQueuedPreviews === "function") {
        setArchivedQueuedPreviews((items) =>
          items.some((item) => item.token === preview.token)
            ? items.map((item) => (item.token === preview.token ? { ...item, identity } : item))
            : items,
        );
      }
      // The durable outbox now owns text and images. Preserve edits made while
      // storage was opening rather than clearing a newer draft or another tab.
      if (identity.durable !== false) clearSubmittedComposer();
    };
    try {
      const submittedImages = images.length ? images : undefined;
      let accepted: boolean | void = false;
      if (submittedText.startsWith("/") && onPromptWithStreamingBehavior) {
        accepted = await onPromptWithStreamingBehavior(submittedText, mode === "steer" ? "steer" : "followUp", submittedImages, onRegistered, recovery);
      } else if (mode === "steer" && onSteer) {
        accepted = await onSteer(submittedText, submittedImages, onRegistered, recovery);
      } else if (mode === "followup" && onFollowUp) {
        accepted = await onFollowUp(submittedText, submittedImages, onRegistered, recovery);
      }
      if (accepted !== false) {
        submission?.commit();
        // A submission admitted without a durable registration callback still
        // owns the text it took, so clear it here too. Idempotent when
        // onRegistered already cleared the composer.
        clearSubmittedComposer();
        // Return a re-edited queued message to the slot it was recalled from.
        const reinsertSessionId = draftKeyRef.current ?? draftKey;
        if (reinsertSessionId) {
          void applyQueueEditReinsert(reinsertSessionId, kind === "steering" ? "steer" : "follow-up", submittedText)
            .catch(() => { /* slot stays recorded for the next attempt */ });
        }
      }
      else {
        setQueuedSubmissionPreview((current) => current?.token === preview.token ? null : current);
        if (typeof setArchivedQueuedPreviews === "function") {
          setArchivedQueuedPreviews((items) => items.filter((item) => item.token !== preview.token));
        }
      }
    } catch (error) {
      setQueuedSubmissionPreview((current) => current?.token === preview.token ? null : current);
      if (typeof setArchivedQueuedPreviews === "function") {
        setArchivedQueuedPreviews((items) => items.filter((item) => item.token !== preview.token));
      }
      throw error;
    } finally {
      queuedSubmissionPendingRef.current = false;
      setQueuedSubmissionPending(false);
    }
  }, [hasFilesBlockingSend, value, draftKey, attachedImages, queuedMessages, onBuiltinCommand, onPromptWithStreamingBehavior, onSteer, onFollowUp, clearInput, onAudioUnlock, runBuiltinCommand, pendingImagesForOwner]);

  const {
    getNextSlashIndex, recordUndoSnapshot, handleUndoRedoShortcut, handleInput, handlePaste,
    pendingThinkingFocusAtRef, handleToolbarModelChange, focusComposerAfterControlChange, modelOptions, compactResultText,
    resolvedThinkingLevel, thinkingDisplayLabel, codexLayoutEnabled, modesEnabled, stopFeedbackEnabled,
    customHeight, heightLocked, setCustomHeight, stopFeedbackPending,
    nativeComposerMode, handleNativeComposerModeChange, handleModesHostReady,
  } = useChatInputUndoAndEffects({
    compact, isMobile, executionEngine, isCodexEngine, isStopping, value, draftKey, cwd, currentPromptSessionId, quickReplyEntryId,
    slashCommandsLength: displayedSlashCommands.length, slashActiveIndex, slashMenuOpen, slashQuery,
    atMenuOpen, atQuery, thinkingLevel, thinkingLevelMap, compactResult, model, modelNames, modelList,
    attachedFiles, onLoadSlashCommands, onModelChange, textareaRef, historyMenuRef, slashMenuRef, slashItemRefs,
    atMenuRef, slashCommandsRequestedRef, isComposingRef, draftKeyRef, valueRef, undoStackRef, undoDebounceTimerRef,
    setValue, setHistoryMenuOpen, setAtQuery, setSlashMenuOpen, setSlashActiveIndex, setSlashMenuMaxHeight,
    setAtMenuMaxHeight, setSkillDormancyState, setHasEnhancedSubmissionPayload, setNativeQuickReply,
    setEmptyContinueEnabled, processImageFiles, processNativeFiles, updateAtQuery, updateHashQuery,
  });

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      const nativeEvent = e.nativeEvent;
      const mobileEnterEnabled = typeof isEnhancementPluginFastActive === "function"
        ? isEnhancementPluginFastActive("mobile-enter-newline")
        : true;
      const mobileEnterNewline = mobileEnterEnabled
        && (typeof isMobileEnvironment === "function" ? isMobileEnvironment() : isMobile);
      const sendShortcut = e.key === "Enter" && !e.shiftKey && (!mobileEnterNewline || e.ctrlKey || e.metaKey);
      const withinCompositionGrace =
        Date.now() - lastCompositionEndAtRef.current < COMPOSITION_END_ENTER_GRACE_MS;
      const compositionEnterReleased =
        typeof compositionEnterReleasedRef !== "undefined" && compositionEnterReleasedRef?.current === true;
      const recentlyComposed = withinCompositionGrace && !compositionEnterReleased;
      const isComposing =
        isComposingRef.current ||
        nativeEvent.isComposing ||
        nativeEvent.keyCode === 229;

      if (e.key === "Tab" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !isComposing
        && typeof isEnhancementPluginFastActive === "function"
        && isEnhancementPluginFastActive("composer-modes")
        && typeof requestSwitchComposerMode === "function") {
        e.preventDefault();
        if (!nativeEvent.repeat) {
          const snapshot = readComposerModeSnapshot(currentPromptSessionId, draftKey);
          void requestSwitchComposerMode(snapshot.mode === "plan" ? "normal" : "plan", snapshot.sessionId ?? undefined, { draftKey });
        }
        return;
      }

      if (sendShortcut && (isComposing || recentlyComposed)) {
        // While the IME is composing, Enter only confirms/commits the candidate.
        // Prevent the textarea's default newline so confirming a candidate never
        // leaves a stray line break in the draft; the IME still receives the key.
        if (isComposing && typeof compositionConfirmKeyActiveRef !== "undefined") {
          compositionConfirmKeyActiveRef.current = true;
        }
        e.preventDefault();
        return;
      }

      if (!isComposing && typeof handleUndoRedoShortcut === "function" && handleUndoRedoShortcut(e)) {
        return;
      }

      const extPanelOpen = Boolean(typeof extensionUiOpen !== "undefined" ? extensionUiOpen : false);
      const argTextarea = typeof textareaRef !== "undefined" ? textareaRef?.current : null;
      const argDraftKey = typeof draftKeyRef !== "undefined" ? draftKeyRef?.current : undefined;
      if (e.key === "Escape" && !isComposing && !extPanelOpen && argTextarea && typeof argumentCompletionSnapshotKey === "function" && typeof argumentCompletionOwnsEscape === "function") {
        const target = getArgumentCompletionTarget(argTextarea.value, argTextarea.selectionStart);
        const snapshot = argumentCompletionSnapshotKey(argTextarea.value, argTextarea.selectionStart, argTextarea.selectionEnd, argDraftKey);
        const commandHasCompleter = Boolean(
          target && typeof onGetArgumentCompletions === "function"
          && typeof slashCommands !== "undefined"
          && slashCommands?.some((command) => command.name === target.commandName && command.source === "extension"),
        );
        const visibleResults = Boolean(
          snapshot && typeof argumentCompletionSnapshotRef !== "undefined"
          && argumentCompletionSnapshotRef.current === snapshot
          && typeof argumentCompletions !== "undefined" && argumentCompletions.length > 0,
        );
        const ownsArgumentCompletion = argumentCompletionOwnsEscape({
          visibleResults,
          pendingRequest: Boolean(
            commandHasCompleter
            && typeof argumentCompletionRequestSnapshotRef !== "undefined"
            && argumentCompletionRequestSnapshotRef.current === snapshot
            && typeof argumentCompletionAbortRef !== "undefined"
            && argumentCompletionAbortRef.current,
          ),
          snapshot,
          suppressedSnapshot: typeof argumentCompletionSuppressedRef !== "undefined" ? argumentCompletionSuppressedRef.current : null,
        });
        if (ownsArgumentCompletion) {
          e.preventDefault();
          if (snapshot && typeof argumentCompletionSuppressedRef !== "undefined") argumentCompletionSuppressedRef.current = snapshot;
          if (typeof invalidateArgumentCompletion === "function") invalidateArgumentCompletion();
          return;
        }
      }

      const currentArgumentSnapshot = argTextarea && typeof argumentCompletionSnapshotKey === "function"
        ? argumentCompletionSnapshotKey(argTextarea.value, argTextarea.selectionStart, argTextarea.selectionEnd, argDraftKey)
        : null;
      const hasCurrentArgumentResults = Boolean(
        currentArgumentSnapshot
        && typeof argumentCompletionSnapshotRef !== "undefined"
        && argumentCompletionSnapshotRef.current === currentArgumentSnapshot
        && typeof argumentCompletions !== "undefined"
        && argumentCompletions.length > 0,
      );
      if (hasCurrentArgumentResults && !extPanelOpen && !isComposing) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const delta = e.key === "ArrowDown" ? 1 : -1;
          setArgumentCompletionIndex((index) => (index + delta + argumentCompletions.length) % argumentCompletions.length);
          return;
        }
        if ((e.key === "Tab" || sendShortcut) && argumentCompletions[argumentCompletionIndex]) {
          e.preventDefault();
          applyArgumentCompletion(argumentCompletions[argumentCompletionIndex]);
          return;
        }
      }

      // The optional @ plugin menu is rendered and owned by React. Preserve its
      // established Tab/Enter text-completion behavior without intercepting IME.
      if (atPluginEnabled && atPluginMenuOpen && atPluginMatch && !isComposing) {
        if (e.key === "ArrowDown" && atPluginMatches.length > 0) {
          e.preventDefault();
          setAtPluginActiveIndex((index) => cycleListIndex(index, atPluginMatches.length, 1));
          return;
        }
        if (e.key === "ArrowUp" && atPluginMatches.length > 0) {
          e.preventDefault();
          setAtPluginActiveIndex((index) => cycleListIndex(index, atPluginMatches.length, -1));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setAtPluginMenuOpen(false);
          return;
        }
        if ((e.key === "Tab" || e.key === "Enter") && atPluginMatches[atPluginActiveIndex]) {
          e.preventDefault();
          applyAtPluginCompletion(atPluginMatches[atPluginActiveIndex]);
          return;
        }
      }

      if (historyMenuOpen && !isComposing) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setHistoryActiveIndex((i) => Math.min(Math.max(0, inputHistory.length - 1), i + 1));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setHistoryActiveIndex((i) => Math.max(0, i - 1));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setHistoryMenuOpen(false);
          return;
        }
        if ((e.key === "Tab" || sendShortcut) && inputHistory[historyActiveIndex]) {
          e.preventDefault();
          applyHistoryInput(inputHistory[historyActiveIndex]);
          return;
        }
      }

      if (slashMenuOpen && slashQuery !== null && !isComposing) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setSlashActiveIndex(getNextSlashIndex("down"));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setSlashActiveIndex(getNextSlashIndex("up"));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setSlashMenuOpen(false);
          return;
        }
        const selectedCommand = displayedSlashCommands[slashActiveIndex];
        if (e.key === "Tab" && selectedCommand) {
          e.preventDefault();
          applySlashCommand(selectedCommand);
          return;
        }
        if (sendShortcut && selectedCommand) {
          e.preventDefault();
          if (submitsSlashCommandOnEnter(value, selectedCommand, isStreaming)) {
            setSlashMenuOpen(false);
            void handleSend();
          } else if (
            selectedCommand.source === "builtin"
            && (selectedCommand.name === "handoff" || selectedCommand.name === "share")
            && value.trim().toLowerCase() === `/${selectedCommand.name}`
          ) {
            setSlashMenuOpen(false);
            void handleSend();
          } else {
            applySlashCommand(selectedCommand);
          }
          return;
        }
      }

      // @ file menu — skip while composing so IME candidate navigation
      // (arrows/Enter/Tab) is never intercepted.
      if (!atPluginEnabled && atMenuOpen && atQuery !== null && !isComposing) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setAtActiveIndex((i) => cycleListIndex(i, atMatches.length, 1));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setAtActiveIndex((i) => cycleListIndex(i, atMatches.length, -1));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setAtMenuOpen(false);
          return;
        }
        if ((e.key === "Tab" || sendShortcut) && atMatches[atActiveIndex]) {
          e.preventDefault();
          applyAtCompletion(atMatches[atActiveIndex]);
          return;
        }
      }

      const hasHashMenu = Boolean(
        typeof hashMenuOpen !== "undefined" && hashMenuOpen
        && typeof hashQuery !== "undefined" && hashQuery !== null
        && !(typeof extensionUiOpen !== "undefined" && extensionUiOpen)
        && !isComposing,
      );
      if (hasHashMenu) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setHashActiveIndex((i) => cycleListIndex(i, hashMatches.length, 1));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setHashActiveIndex((i) => cycleListIndex(i, hashMatches.length, -1));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setHashMenuOpen(false);
          return;
        }
        if ((e.key === "Tab" || sendShortcut) && hashMatches[hashActiveIndex]) {
          e.preventDefault();
          void applyHashCompletion(hashMatches[hashActiveIndex]);
          return;
        }
      }

      if (e.key === "ArrowUp" && !isComposing && !isStreaming && inputHistory.length > 0 && value.trim().length === 0) {
        e.preventDefault();
        setSlashMenuOpen(false);
        setAtMenuOpen(false);
        if (typeof setHashMenuOpen === "function") setHashMenuOpen(false);
        setHistoryActiveIndex(inputHistory.length - 1);
        setHistoryMenuOpen(true);
        return;
      }

      if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey
        && !isComposing && !withinCompositionGrace && acceptInlineSuggestion()) {
        e.preventDefault();
        return;
      }
      if (e.key === "Escape" && !isComposing && visibleSuggestion && suggestionKey) {
        e.preventDefault();
        setConsumedSuggestionKey(suggestionKey);
        cancelSuggestionTouch();
        return;
      }

      // Esc stops the agent when no slash/@/history menu or IME composition is active and no
      // extension UI waits on the person. With esc-guard enabled, a first press only arms the
      // stop and a second press confirms it; disabling the plugin restores single-press abort.
      if (e.key === "Escape" && !isComposing && isStreaming && !awaitingContinuation && onAbort && !extensionUiWaiting) {
        e.preventDefault();
        const escGuardEnabled = typeof isEnhancementPluginFastActive === "function"
          ? isEnhancementPluginFastActive("esc-guard")
          : true;
        if (!escGuardEnabled) {
          clearEscapeStopArm();
          onAbort();
          return;
        }
        if (escapeStopArmedRef.current) {
          clearEscapeStopArm();
          onAbort();
          return;
        }
        escapeStopArmedRef.current = true;
        setEscapeStopArmed(true);
        if (escapeStopTimerRef.current) clearTimeout(escapeStopTimerRef.current);
        escapeStopTimerRef.current = setTimeout(() => {
          escapeStopTimerRef.current = null;
          escapeStopArmedRef.current = false;
          setEscapeStopArmed(false);
        }, 2500);
        return;
      }

      if (sendShortcut) {
        e.preventDefault();
        const filesBlocking = (typeof attachedFilesRef !== "undefined" && attachedFilesRef?.current)
          ? attachedFilesRef.current.some((f) => f.status === "uploading" || f.status === "reading" || f.status === "error")
          : false;
        if (filesBlocking) return;
        const isRetryActive = typeof retryInfo !== "undefined" && Boolean(retryInfo);
        if ((isStreaming || isRetryActive) && (onSteer || onFollowUp)) {
          void Promise.resolve(sendQueued(!isRetryActive && (e.ctrlKey || e.metaKey) && onSteer ? "steer" : "followup")).catch((err) => {
            console.error("[ChatInput] queued send failed:", err);
          });
        } else {
          handleSend();
        }
      }
    },
    [hasFilesBlockingSend, isMobile, isStreaming, retryInfo, awaitingContinuation, onSteer, onFollowUp, onAbort, clearEscapeStopArm, extensionUiOpen, extensionUiWaiting, argumentCompletions, argumentCompletionIndex, applyArgumentCompletion, onGetArgumentCompletions, slashCommands, invalidateArgumentCompletion, slashMenuOpen, slashQuery, displayedSlashCommands, slashActiveIndex, applySlashCommand, sendQueued, handleSend, getNextSlashIndex, atPluginEnabled, atPluginMenuOpen, atPluginMatch, atPluginMatches, atPluginActiveIndex, applyAtPluginCompletion, setAtPluginMenuOpen, atMenuOpen, atQuery, atMatches, atActiveIndex, applyAtCompletion, hashMenuOpen, hashQuery, hashMatches, hashActiveIndex, applyHashCompletion, historyMenuOpen, inputHistory, historyActiveIndex, applyHistoryInput, value, acceptInlineSuggestion, visibleSuggestion, suggestionKey, cancelSuggestionTouch, handleUndoRedoShortcut]
  );

  const {
    dragHeight, effectiveCustomHeight, fixedHeight,
    handleResizerPointerDown, handleResizerPointerMove, handleResizerPointerUp,
    handleResizerPointerCancel, toggleComposerHeightLock,
  } = useChatInputHeightResizer({
    draftKey, textareaRef, customHeight, heightLocked, setCustomHeight, resizeTextarea,
  });

  const [goalHost, setGoalHost] = useState<HTMLDivElement | null>(null);
  const [goalVisible, setGoalVisible] = useState(false);
  const [composerTouchActive, setComposerTouchActive] = useState(false);
  const composerTouchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerComposerTouchReveal = useCallback(() => {
    setComposerTouchActive(true);
    if (composerTouchTimerRef.current) clearTimeout(composerTouchTimerRef.current);
    composerTouchTimerRef.current = setTimeout(() => {
      composerTouchTimerRef.current = null;
      setComposerTouchActive(false);
    }, 3500);
  }, []);
  useEffect(() => () => {
    if (composerTouchTimerRef.current) clearTimeout(composerTouchTimerRef.current);
  }, []);
  useEffect(() => {
    preloadComposerQueue();
  }, []);
  const {
    durablePopoverOpen,
    setDurablePopoverOpen,
    durableLoading,
    durableReloading,
    durableActionBusyKey,
    durableFeedback,
    durableStatusData,
    durableControlRef,
    durablePopoverRef,
    loadDurableWorkerStatus,
    handleReloadDurableCapabilities,
    handleDurableRunAction,
  } = useDurableComposerControls(durableSessionId, t);
  const isCodexActive = codexLayoutEnabled && !compact;
  useLayoutEffect(resizeTextarea, [value, visibleSuggestion?.text, fontSize, isCodexActive, effectiveCustomHeight, fixedHeight, resizeTextarea]);
  const hasUserContent = Boolean(value && value.trim().length > 0);

  const rootClassName = isCodexActive
    ? [
        "chat-composer-card pi-enh-cursor-composer",
        "chat-composer-model-pill pi-enh-composer-model-pill",
        fixedHeight ? "chat-composer-custom-height" : "",
        isStreaming ? "has-running-controls" : "",
        hasUserContent ? "has-user-content" : "",
      ].filter(Boolean).join(" ")
    : "chat-composer-classic";

  const rootStyle: React.CSSProperties = {
    width: "100%",
    maxWidth: "var(--chat-content-max-width, 820px)",
    marginTop: 0,
    marginLeft: "auto",
    marginRight: "auto",
    ...(isCodexActive && effectiveCustomHeight
      ? { "--pi-composer-custom-height": `${effectiveCustomHeight}px` }
      : {}),
  } as React.CSSProperties;



  return (
    <div
      data-pi-native-composer-host="true"
      data-pi-native-quick-reply-owner="true"
      data-pi-execution-engine={executionEngine}
      role="group"
      inert={builtinCommandPending || undefined}
      aria-busy={builtinCommandPending}
      onDragOver={handleComposerDragOver}
      onDragLeave={handleComposerDragLeave}
      onDrop={handleComposerDrop}
      style={{
        flexShrink: 0,
        minWidth: 0,
        margin: 0,
        border: 0,
        background: "transparent",
        padding: compact ? 0 : isMobile ? "0 8px 6px" : `0 ${16 + (columnEndInset ?? 0)}px 8px 16px`,
        opacity: builtinCommandPending ? 0.5 : 1,
        transition: "opacity 0.15s",
        outline: isFileDragActive ? "2px dashed var(--accent)" : undefined,
        outlineOffset: isFileDragActive ? -3 : undefined,
      }}
    >
      {/* Hidden file inputs */}
      {!compact && (
        <>
          <input
            ref={imageFileInputRef}
            type="file"
            multiple
            accept="image/*,video/*"
            data-pi-media-picker="true"
            style={{ display: "none" }}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              const { imageFiles, videoFiles, attachmentFiles } = routeMediaPickerFiles(files);
              if (imageFiles.length > 0) processImageFiles(imageFiles);
              if (videoFiles.length > 0 || attachmentFiles.length > 0) processNativeFiles([...videoFiles, ...attachmentFiles]);
              e.target.value = "";
              if (files.length > 0) focusComposerAfterControlChange();
            }}
          />
          <input
            ref={documentFileInputRef}
            type="file"
            multiple
            accept={documentPickerAccept}
            data-pi-document-picker="true"
            style={{ display: "none" }}
            onClick={handleDocumentInputClick}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (files.length > 0) {
                setDocumentPickerError(null);
                consumeDocumentFiles(files);
                focusComposerAfterControlChange();
              }
              e.target.value = "";
            }}
          />
        </>
      )}
      {((queuedMessages?.steering ?? []).some((_, i) => !isQueueIdentityRecalled(draftKey ?? "", queuedMessages?.queueTokens?.steering?.[i], queuedMessages?.requestIds?.steering?.[i])) ||
        (queuedMessages?.followUp ?? []).some((_, i) => !isQueueIdentityRecalled(draftKey ?? "", queuedMessages?.queueTokens?.followUp?.[i], queuedMessages?.requestIds?.followUp?.[i])) ||
        (queuedPreviewVisible && queuedSubmissionPreview !== null) ||
        visibleArchivedQueuedPreviews.length > 0 ||
        hasVisibleRetainedSubmissions ||
        (isCodexActive && modesEnabled && goalVisible)) && (
        <LazyComposerQueue
          sessionId={draftKey ?? ""}
          executionEngine={executionEngine ?? "pi"}
          queuedMessages={queuedMessages}
          syncStatus={queueSyncStatus}
          isStreaming={isStreaming}
          isToolBusy={isToolBusy}
          onRecallQueue={onRecallQueue}
          onRestoreRecall={onRestoreRecall}
          onStop={onAbort}
          onSendNow={handleQueueSendNow}
          pending={queuedPreviewVisible ? queuedSubmissionPreview : null}
          pendingPreviews={visibleArchivedQueuedPreviews}
          retainedSubmissions={retainedSubmissions}
          deliveredRequestIds={deliveredRequestIds}
          deliveredUserMessages={deliveredUserMessages}
          goalVisible={isCodexActive && modesEnabled && goalVisible}
          onGoalHostChange={setGoalHost}
        />
      )}
      <WorkgroupHandoffReviews sessionId={currentPromptSessionId} isStreaming={isStreaming} queueCount={queuedCount} />
      {extensionPanel}
      <div className={rootClassName} style={rootStyle} data-pi-native-composer-layout="true" data-pi-native-inline-suggestions={!compact ? "true" : undefined}
        data-composer-touch-active={composerTouchActive ? "true" : undefined}
        data-composer-min-height={!fixedHeight ? customHeight ?? undefined : undefined}
        onTouchStart={triggerComposerTouchReveal}
        onPointerDown={(e) => {
          if (e.pointerType === "touch" || e.pointerType === "pen") triggerComposerTouchReveal();
        }}>
        {isCodexActive && (
          <VerticalResizeHandle
            className={` ${heightLocked ? "chat-composer-height-locked" : ""} ${dragHeight !== null ? "chat-composer-resizing" : ""}`}
            aria-label={locale === "en" ? (heightLocked ? "Unlock composer height" : "Lock composer height") : (heightLocked ? "取消输入框高度锁定" : "锁定输入框高度")}
            aria-pressed={heightLocked}
            title={locale === "en" ? (heightLocked ? "Height locked; click to auto-grow or drag to resize" : "Auto-growing; click to lock current height or drag to resize") : (heightLocked ? "高度已锁定，单击恢复自动撑高；拖动调整高度" : "自动撑高，单击锁定当前高度；拖动调整并锁定高度")}
            onClick={toggleComposerHeightLock}
            onPointerDown={handleResizerPointerDown}
            onPointerMove={handleResizerPointerMove}
            onPointerUp={handleResizerPointerUp}
            onPointerCancel={handleResizerPointerCancel}
            onLostPointerCapture={handleResizerPointerCancel}
          />
        )}
        <ChatInputBanners ctx={{ attachedFiles, attachedImages, pendingImages, attachedReferences, referenceTooltip, removeSessionReference, bashExcluded, bashMode, compact, compactError, compactErrorDismissed, compactResultDismissed, compactResultText, composerFilePasteEnabled, currentPromptSessionId, documentPickerError, draftKey, fontSize, handleImageEditSave, handleRemoveFile, handleRetryFile, isCodexActive, isImageProcessing, model, modelError, modelList, modesEnabled, removeImage, retryInfo, setCompactErrorDismissed, setCompactResultDismissed, setDocumentPickerError, setImageWarningDismissed, setVideoPreviewFile, showImageUnsupportedWarning, t, tooManyImagesNotice }} />
        {/* Main input */}
        <div
          className={isCodexActive ? "chat-composer-editor-container chat-composer-contents" : ""}
          style={{ position: "relative", minWidth: 0, display: isCodexActive ? "contents" : undefined }}
        >
          <ChatInputPopovers ctx={{ applyArgumentCompletion, applyHashCompletion, hashActiveIndex, hashItemRefs, hashLoading, hashMatches, hashMenuMaxHeight, hashMenuOpen, hashMenuRef, hashQuery, hashSessions, locale, setHashActiveIndex, applyAtCompletion, applyAtPluginCompletion, applyHistoryInput, applySlashCommand, argumentCompletionIndex, argumentCompletionItemRefs, argumentCompletionMaxHeight, argumentCompletionMenuRef, argumentCompletions, argumentCompletionVisible, extensionUiOpen, setArgumentCompletionIndex, atActiveIndex, atItemRefs, atMatches, atMenuMaxHeight, atMenuOpen, atMenuRef, atPluginActiveIndex, atPluginContextIdentity, atPluginEnabled, atPluginItemRefs, atPluginMatch, atPluginMatches, atPluginMenuOpen, atPluginMenuRef, atPluginSkillState, atQuery, cwd, executionEngine: fileApiEngine, fileIndex, fileIndexLoading, filteredSlashCommands, fontSize, groupedSlashCommands, historyActiveIndex, historyItemRefs, historyMenuOpen, historyMenuRef, inputHistory, needsServerSearch, serverResultInUse, setAtActiveIndex, setAtPluginActiveIndex, setHistoryActiveIndex, setSlashActiveIndex, skillDormancy, slashActiveIndex, slashCommandCountLabel, slashCommandsLoading, slashItemRefs, slashMenuMaxHeight, slashMenuOpen, slashMenuRef, slashQuery, t }} />
          <div
            className={isCodexActive ? "chat-composer-editor-host chat-composer-contents" : ""}
            style={isCodexActive ? ({
              display: "contents",
            } as React.CSSProperties) : ({
              minWidth: 0,
              display: "flex",
              flexDirection: compact ? "column" : "row",
              gap: 8,
              alignItems: compact ? "stretch" : "center",
              background: "var(--bg)",
              border: compact ? "none" : `1px solid ${bashMode ? "var(--tool-bg)" : isStreaming && (onSteer || onFollowUp)
                ? "rgba(234,179,8,0.4)"
                : "color-mix(in srgb, var(--border) 70%, transparent)"}`,
              borderRadius: compact ? 0 : 14,
              padding: compact ? 0 : "10px 10px 10px 14px",
              boxShadow: compact ? "none" : "0 1px 2px rgba(15,23,42,0.04), 0 8px 24px -12px rgba(15,23,42,0.10)",
              transition: "border-color 0.15s, background 0.15s, box-shadow 0.15s",
            } as React.CSSProperties)}
          >
          {!compact && (
            <div data-pi-native-annotation-host="true" className="chat-composer-annotation-host" />
          )}
          <div
            className="chat-input-editor-field"
            data-inline-quotes={hasInlineQuoteMirror ? "true" : undefined}
            data-composing={suggestionComposing ? "true" : undefined}
            style={{
              position: "relative",
              display: "flex",
              alignItems: "center",
              flex: compact ? "none" : 1,
              minWidth: 0,
              width: compact ? "100%" : undefined,
            }}
          >
            {hasInlineQuoteMirror && (
              <div ref={quoteMirrorRef} className="chat-input-quote-mirror" aria-hidden="true">
                {parseInlineQuoteSegments(value).map((segment, index) => (
                  segment.kind === "quote"
                    ? <span key={index} className="awp-inline-quote-mirror-token">{`❝ ${segment.preview ?? ""}`}</span>
                    : <React.Fragment key={index}>{segment.text}</React.Fragment>
                ))}
                {value.endsWith("\n") ? "\u200b" : null}
              </div>
            )}
          <textarea
            ref={textareaRef}
            name="chat-prompt"
            className={hasInlineQuoteMirror ? "chat-input-textarea chat-input-textarea--mirrored" : "chat-input-textarea"}
            data-pi-inline-suggestion={visibleSuggestion ? suggestionKey : undefined}
            aria-description={visibleSuggestion ? "建议内容，按 Tab 或在手机上双击采纳；采纳后不会自动发送" : undefined}
            onTouchStart={startSuggestionTouch}
            onTouchMove={moveSuggestionTouch}
            onTouchEnd={endSuggestionTouch}
            onTouchCancel={cancelSuggestionTouch}
            data-pi-native-list-continuation="true"
            aria-label={compact ? t("chat.quoteQuestion") : undefined}
            value={value}
            onChange={(e) => {
              const nextVal = e.target.value;
              valueRef.current = nextVal;
              argumentCompletionSuppressedRef.current = null;
              invalidateArgumentCompletion();
              setValue(nextVal);
              recordUndoSnapshot(nextVal, e.target.selectionStart, e.target.selectionEnd);
              setHistoryMenuOpen(false);
              updateAtQuery(nextVal, e.target.selectionStart, e.target.selectionEnd);
              updateHashQuery(nextVal, e.target.selectionStart);
            }}
            onSelect={(e) => {
              const el = e.currentTarget;
              invalidateArgumentCompletion();
              refreshAtQueryFromTextarea(el);
              updateHashQuery(el.value, el.selectionStart);
            }}
            onFocus={(e) => refreshAtQueryFromTextarea(e.currentTarget, true)}
            onClick={(e) => refreshAtQueryFromTextarea(e.currentTarget, true)}
            onBlur={() => setAtPluginMenuOpen(false)}
            onKeyDown={handleKeyDown}
            enterKeyHint={composerEnterKeyHint}
            onCompositionStart={() => {
              isComposingRef.current = true;
              setSuggestionComposing(true);
              cancelSuggestionTouch();
              invalidateArgumentCompletion();
            }}
            onCompositionEnd={(e) => {
              isComposingRef.current = false;
              compositionEnterReleasedRef.current = !compositionConfirmKeyActiveRef.current;
              argumentCompletionSuppressedRef.current = null;
              setSuggestionComposing(false);
              lastCompositionEndAtRef.current = Date.now();
              const el = e.currentTarget;
              setValue(el.value);
              invalidateArgumentCompletion();
              updateAtQuery(el.value, el.selectionStart, el.selectionEnd);
              updateHashQuery(el.value, el.selectionStart);
            }}
            onKeyUp={() => {
              // Any key release closes the IME keystroke; a keydown after it is a
              // fresh press and must be allowed to send even inside the grace window.
              compositionConfirmKeyActiveRef.current = false;
              compositionEnterReleasedRef.current = true;
            }}
            onInput={handleInput}
            onScroll={(e) => { if (quoteMirrorRef.current) quoteMirrorRef.current.scrollTop = e.currentTarget.scrollTop; }}
            onPaste={handlePaste}
            placeholder={visibleSuggestion?.text ?? (
              isStreaming && (onSteer || onFollowUp)
                ? ""
                : isStreaming ? t("chat.agentPlaceholder")
                : isCodexActive && modesEnabled && nativeComposerMode === "plan"
                  ? "描述你的任务以生成方案…"
                  : isCodexActive && modesEnabled && nativeComposerMode === "goal"
                    ? "描述你的目标，定义可衡量的成果，以获得最佳效果…"
                : ""
            )}
            rows={1}
            style={{
              flex: compact ? "none" : 1,
              minWidth: 0,
              width: "100%",
              background: "none",
              border: "none",
              outline: "none",
              resize: "none",
              color: hasInlineQuoteMirror ? "transparent" : "var(--text)",
              caretColor: "var(--text)",
              position: "relative",
              zIndex: 1,
              fontSize: "var(--chat-content-font-size, 14px)",
              lineHeight: 1.6,
              fontFamily: "inherit",
              minHeight: isCodexActive ? undefined : (compact ? 96 : 24),
              maxHeight: isCodexActive ? undefined : 200,
              overflow: "auto",
            }}
          />

          </div>

          {isStreaming ? (
            <ChatInputSteerFollowUpButtons
              isCodexActive={isCodexActive}
              isMobile={isMobile}
              canQueueStreamingMessage={canQueueStreamingMessage}
              hasSteer={Boolean(onSteer)}
              hasFollowUp={Boolean(onFollowUp)}
              onSendQueued={sendQueued}
              followUpHint={t("chat.followUpHint")}
              followUpLabel={t("chat.followUp")}
            />
          ) : (
            <button
              onClick={handleSend}
              disabled={!canSendMessage}
              title={displayedQuickReply ? `${displayedQuickReply.mode === "fill" ? "填入" : "发送"}：${displayedQuickReply.message}` : tooManyImagesNotice ? `${tooManyImagesNotice.title} — ${tooManyImagesNotice.body}` : allowEmptyContinue ? "继续当前会话" : undefined}
              aria-label={displayedQuickReply?.label ?? (allowEmptyContinue ? "继续当前会话" : t("chat.send"))}
              data-pi-native-send-button="true"
              data-pi-continue-button={allowEmptyContinue ? "true" : undefined}
              className={isCodexActive ? `chat-composer-send pi-enh-cursor-send${allowEmptyContinue ? " chat-composer-send--continue" : ""}` : ""}
              style={isCodexActive
                ? (displayedQuickReply ? {
                    width: "auto", minWidth: 48, maxWidth: "min(260px, 55vw)", height: 28,
                    padding: "0 10px", borderRadius: 8, fontSize: 12,
                    whiteSpace: "nowrap", gap: 4, overflow: "hidden",
                  } : undefined)
                : {
                    flexShrink: 0,
                    alignSelf: "flex-end",
                    display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                    padding: "7px 14px",
                    background: canSendMessage ? "var(--accent)" : "var(--bg-panel)",
                    border: "none",
                    borderRadius: 8,
                    color: canSendMessage ? "var(--accent-contrast)" : "var(--text-dim)",
                    cursor: canSendMessage ? "pointer" : "not-allowed",
                    fontSize: 13,
                    fontWeight: 600,
                    letterSpacing: "-0.01em",
                    boxShadow: canSendMessage ? "0 1px 3px color-mix(in srgb, var(--accent) 25%, transparent)" : "none",
                    transition: "background 0.15s, box-shadow 0.15s",
                  }}
            >
              <ComposerSendArrowIcon />
              {displayedQuickReply && <span className="chat-composer-send-label" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{displayedQuickReply.label}</span>}
            </button>
          )}
          </div>
        </div>

        {/* Bash mode status label */}
        {/* Bottom bar: left | center (context) | right */}
        {!compact && <div
          data-pi-composer-toolbar="true"
          className={isCodexActive ? "chat-composer-toolbar chat-composer-contents" : ""}
          style={isCodexActive ? { display: "contents" } : {
            marginTop: 8,
            display: isMobile ? "grid" : "flex",
            gridTemplateColumns: isMobile ? "minmax(0, 1fr) auto" : undefined,
            alignItems: "center",
            gap: 6,
          }}
        >
          <div
            className={isCodexActive ? "chat-composer-left chat-composer-contents" : ""}
            style={isCodexActive ? { display: "contents" } : { flex: isMobile ? "1 1 auto" : "0 0 auto", minWidth: 0, display: "flex", alignItems: "center", gap: 2 }}
          >
            {isCodexActive && modesEnabled && (
              <div ref={handleModesHostReady} className="chat-composer-mode-host" data-pi-composer-mode-host="true">
                <NativeComposerModeControls
                  sessionId={currentPromptSessionId ?? null}
                  draftKey={draftKey}
                  onModeChange={handleNativeComposerModeChange}
                  goalHost={goalHost}
                  onGoalVisibilityChange={setGoalVisible}
                  onOpenFile={() => documentFileInputRef.current?.click()}
                  onFocusComposer={focusComposerAfterControlChange}
                  durable={executionEngine === "pi" && onDurableModeChange ? {
                    enabled: Boolean(durableModeEnabled),
                    onToggle: () => {
                      onDurableModeChange(!durableModeEnabled);
                      focusComposerAfterControlChange();
                    },
                    onOpenStatus: () => {
                      setDurablePopoverOpen(true);
                      void loadDurableWorkerStatus();
                    },
                  } : undefined}
                />
              </div>
            )}
            <div className="chat-composer-attachment-controls">
              <ChatInputAttachImageButton
                isCodexActive={isCodexActive}
                hasImages={attachedImages.length > 0 || pendingImages.length > 0}
                title={t("chat.attachImage")}
                onClick={() => imageFileInputRef.current?.click()}
              />
              {onConfirmSavedPrompt && recoverableSubmissions.some(needsPromptRecovery) && <LazySavedPromptMenu submissions={recoverableSubmissions} currentSessionId={currentPromptSessionId ?? draftKey} onConfirm={onConfirmSavedPrompt} onDiscard={onDiscardSavedPrompt} />}
            </div>
            {!isCodexActive && (modelsLoading || modelOptions.length > 0 || model || modelError) && onModelChange && (
              <LazyToolbarModelSelector
                options={modelOptions}
                loading={modelsLoading}
                value={model}
                onChange={handleToolbarModelChange}
                onAfterSelect={focusComposerAfterControlChange}
                busy={modelSwitching}
                title={isStreaming ? "为下一条消息选择模型，当前任务继续使用原模型" : undefined}
                isAutoSelection={isAutoModelSelection}
              />
            )}
          </div>

          <ChatInputDurableControl ctx={{ compact, durableActionBusyKey, durableControlRef, durablePopoverRef, durableFeedback, durableLoading, durableModeEnabled, durablePopoverOpen, durableReloading, durableSessionId, durableStatusData, executionEngine, handleDurableRunAction, handleReloadDurableCapabilities, inlineTriggerVisible: !(isCodexActive && modesEnabled), isCodexActive, loadDurableWorkerStatus, onDurableModeChange, setDurablePopoverOpen, t }} />
          {!isMobile && !isCodexActive && <div style={{ flex: 1 }} />}

          <div
            className={isCodexActive ? "chat-composer-right chat-composer-contents" : ""}
            style={isCodexActive ? { display: "contents" } : {
              flex: "0 0 auto",
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              position: "relative",
              marginLeft: isMobile ? 0 : "auto",
            }}
          >
            <div
              className={isCodexActive ? `chat-composer-model-controls chat-composer-control-capsule${((availableEngineModes && availableEngineModes.length > 0 && onEngineModeChange) || (isCodexEngine && onServiceTierChange)) ? " has-extra-controls" : ""}` : undefined}
              style={!isCodexActive ? { display: "flex", alignItems: "center", gap: 2 } : undefined}
            >
              {isCodexActive && (modelsLoading || modelOptions.length > 0 || model || modelError) && onModelChange && (
                <LazyToolbarModelSelector
                  options={modelOptions}
                  loading={modelsLoading}
                  value={model}
                  onChange={handleToolbarModelChange}
                  onAfterSelect={focusComposerAfterControlChange}
                  busy={modelSwitching}
                  title={isStreaming ? "为下一条消息选择模型，当前任务继续使用原模型" : undefined}
                  isAutoSelection={isAutoModelSelection}
                />
              )}
            {onThinkingLevelChange && (
              <span
                style={{ display: "contents" }}
                onPointerDownCapture={() => { pendingThinkingFocusAtRef.current = Date.now(); }}
                onKeyDownCapture={() => { pendingThinkingFocusAtRef.current = Date.now(); }}
              >
                <ThinkingSelector
                  disabled={false}
                  levels={THINKING_LEVELS.filter((level) => availableThinkingLevels ? level === "auto" || availableThinkingLevels.includes(level) : level !== "ultra")}
                  value={isAutoThinkingSelection ? "auto" : resolvedThinkingLevel ?? "auto"}
                  displayLabel={thinkingDisplayLabel}
                  levelMap={thinkingLevelMap}
                  descriptions={Object.fromEntries(THINKING_LEVELS.map((level) => [level, level === "auto" ? ((thinkingDefaultEngine ?? executionEngine) === "acp" ? t("chat.thinkingUseAcpDefault") : (thinkingDefaultEngine ?? executionEngine) === "codex" ? t("chat.thinkingUseCodexDefault") : t(THINKING_LEVEL_DESC_KEYS[level])) : t(THINKING_LEVEL_DESC_KEYS[level])]))}
                  label={t("chat.changeReasoningLabel")}
                  title={isStreaming ? `为下一条消息设置思考深度：${thinkingDisplayLabel}` : t("chat.changeReasoning", { level: thinkingDisplayLabel })}
                  native={isCodexActive}
                  onChange={onThinkingLevelChange}
                  onSelect={onThinkingLevelSelect}
                  onAfterSelect={focusComposerAfterControlChange}
                />
              </span>
            )}
            {availableEngineModes && availableEngineModes.length > 0 && onEngineModeChange && (
              <EngineModeSelector
                modes={availableEngineModes}
                value={engineModeId ?? "default"}
                locale={locale}
                native={isCodexActive}
                onChange={onEngineModeChange}
                onAfterSelect={focusComposerAfterControlChange}
              />
            )}
            {isCodexEngine && onServiceTierChange && (
              <div className="thinking-selector codex-fast-selector" data-codex-fast-control="true">
                <button
                  type="button"
                  data-codex-fast-toggle="true"
                  aria-pressed={serviceTier === "fast"}
                  aria-label={locale === "en" ? "Toggle Codex Fast Mode" : "切换 Codex 极速模式"}
                  title={serviceTier === "fast"
                    ? (locale === "en" ? "Fast Mode active (click to return to standard)" : "已开启 Codex 极速模式（点击切回标准档位）")
                    : (locale === "en" ? "Enable Codex Fast Mode" : "开启 Codex 极速模式（低延迟优先推理）")}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 3,
                    height: 32,
                    padding: "0 8px",
                    border: "none",
                    borderRadius: 9,
                    background: serviceTier === "fast" ? "color-mix(in srgb, var(--accent) 14%, transparent)" : "transparent",
                    color: serviceTier === "fast" ? "var(--accent)" : "var(--text-muted)",
                    fontSize: 12,
                    fontWeight: serviceTier === "fast" ? 550 : 400,
                    cursor: "pointer",
                  }}
                  onClick={() => {
                    onServiceTierChange(serviceTier === "fast" ? "default" : "fast");
                    focusComposerAfterControlChange();
                  }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ flexShrink: 0 }}>
                    <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" />
                  </svg>
                  <span style={{ whiteSpace: "nowrap" }}>{locale === "en" ? "Fast" : "极速"}</span>
                </button>
              </div>
            )}
            </div>

            {isStreaming && (
              <ChatInputStopButton
                isCodexActive={isCodexActive}
                awaitingContinuation={awaitingContinuation}
                stopFeedbackPending={stopFeedbackPending}
                stopAgentLabel={t("chat.stopAgent")}
                stopLabel={t("chat.stop")}
                onClick={handleStopClick}
              />
            )}
          </div>
        </div>}
      </div>
      {videoPreviewFile && composerFilePasteEnabled && (
        <VideoAttachmentPreview
          file={videoPreviewFile}
          cwd={cwd}
          executionEngine={fileApiEngine}
          sessionId={currentPromptSessionId}
          connectionId={connectionId}
          onClose={closeVideoPreview}
        />
      )}
    </div>
  );
});

export type { AttachedImage, ChatInputHandle } from "./chat-input/chat-input-types";
export {
  resizeChatInputTextarea,
  getUpwardMenuMaxHeight,
  cycleListIndex,
  replaceLinksWithMarkdown,
  BUILTIN_SLASH_COMMANDS,
  canRunBuiltinSlashCommandWhileStreaming,
  isExactSlashCommand,
  offersBuiltinSlashCommandWhileStreaming,
  submitsSlashCommandOnEnter,
  canClearBuiltinCommandInput,
  slashMatchRank,
  getSlashDescription,
  buildSlashCommandLayout,
  shouldCompressImageFile,
  compressImageFile,
  draftImagesToAttachedImages,
  getTooManyImagesNotice,
  canRestoreUserMessage,
  getUserMessageText,
  getUserMessageDraftImages,
  ModelErrorBanner,
  modelSupportsImageInput,
} from "./chat-input/chat-input-helpers";

