"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import type { CompactResultInfo } from "@/hooks/useAgentSession";
import type { Props } from "./chat-input-types";
import type { SkillsResponse } from "@/lib/api-types";
import type { ChatDraftFile } from "@/lib/draft-store";
import { getMarkdownListContinuation } from "@/lib/markdown-list-continuation";
import { getNativeComposerSubmissionState, parseNativeQuickReply, type NativeQuickReply } from "@/lib/native-quick-reply";
import { getNativeAnnotationCount } from "@/lib/native-quote-annotations-store";
import { ComposerUndoStack, registerNativeComposerEnhancementsBridge } from "@/lib/native-composer-enhancements";
import { focusEditable } from "@/hooks/useIsMobile";
import { useComposerLayoutPreferences } from "@/hooks/useComposerLayoutPreferences";
import { useI18n } from "@/hooks/useI18n";
import { getCachedWebUserCapabilities } from "@/lib/web-user-client";
import type { ModelSelectorOption } from "../ModelSelector";
import {
  formatTokenCount,
  readOptionalComposerBridge,
  resizeChatInputTextarea,
  subscribeUpwardMenuMaxHeight,
} from "./chat-input-helpers";
import type { ComposerMode } from "./NativeComposerModeControls";
import { runChatInputPaste, type PendingSelectionRestore } from "./runChatInputPaste";

export function useChatInputUndoAndEffects(args: {
  compact: boolean;
  isMobile: boolean;
  isCodexEngine: boolean;
  isStopping: boolean;
  value: string;
  draftKey?: string;
  cwd?: string | null;
  currentPromptSessionId?: string | null;
  quickReplyEntryId?: string | null;
  slashCommandsLength: number;
  slashActiveIndex: number;
  slashMenuOpen: boolean;
  slashQuery: string | null;
  atMenuOpen: boolean;
  atQuery: unknown;
  thinkingLevel?: Props["thinkingLevel"];
  thinkingLevelMap?: Props["thinkingLevelMap"];
  compactResult?: CompactResultInfo | null;
  model?: { provider: string } | null;
  modelNames?: Record<string, string>;
  modelList?: Array<{ provider: string; id: string; name: string }>;
  attachedFiles: ChatDraftFile[];
  onLoadSlashCommands?: Props["onLoadSlashCommands"];
  onModelChange?: (provider: string, modelId: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  historyMenuRef: RefObject<HTMLDivElement | null>;
  slashMenuRef: RefObject<HTMLDivElement | null>;
  slashItemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  atMenuRef: RefObject<HTMLDivElement | null>;
  slashCommandsRequestedRef: MutableRefObject<boolean>;
  isComposingRef: MutableRefObject<boolean>;
  draftKeyRef: MutableRefObject<string | undefined>;
  valueRef: MutableRefObject<string>;
  undoStackRef: MutableRefObject<ComposerUndoStack | null>;
  undoDebounceTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  setValue: Dispatch<SetStateAction<string>>;
  setHistoryMenuOpen: Dispatch<SetStateAction<boolean>>;
  setAtQuery: (v: null) => void;
  setSlashMenuOpen: Dispatch<SetStateAction<boolean>>;
  setSlashActiveIndex: Dispatch<SetStateAction<number>>;
  setSlashMenuMaxHeight: Dispatch<SetStateAction<number | null>>;
  setAtMenuMaxHeight: Dispatch<SetStateAction<number | null>>;
  setSkillDormancyState: Dispatch<SetStateAction<{ cwd: string; values: Record<string, boolean> } | null>>;
  setHasEnhancedSubmissionPayload: Dispatch<SetStateAction<boolean>>;
  setNativeQuickReply: Dispatch<SetStateAction<NativeQuickReply | null>>;
  setEmptyContinueEnabled: Dispatch<SetStateAction<boolean>>;
  processImageFiles: (files: File[], signal?: AbortSignal) => Promise<boolean>;
  processNativeFiles: (files: File[]) => Promise<void>;
  updateAtQuery: (text: string, cursor: number | null, selectionEnd?: number | null) => void;
  updateHashQuery: (val: string, start: number | null) => void;
}) {
  const { t } = useI18n();
  const {
    compact,
    isMobile,
    isCodexEngine,
    isStopping,
    value,
    draftKey,
    cwd,
    currentPromptSessionId,
    quickReplyEntryId,
    slashCommandsLength,
    slashActiveIndex,
    slashMenuOpen,
    slashQuery,
    atMenuOpen,
    atQuery,
    thinkingLevel,
    thinkingLevelMap,
    compactResult,
    model,
    modelNames,
    modelList,
    attachedFiles,
    onLoadSlashCommands,
    onModelChange,
    textareaRef,
    historyMenuRef,
    slashMenuRef,
    slashItemRefs,
    atMenuRef,
    slashCommandsRequestedRef,
    isComposingRef,
    draftKeyRef,
    valueRef,
    undoStackRef,
    undoDebounceTimerRef,
    setValue,
    setHistoryMenuOpen,
    setAtQuery,
    setSlashMenuOpen,
    setSlashActiveIndex,
    setSlashMenuMaxHeight,
    setAtMenuMaxHeight,
    setSkillDormancyState,
    setHasEnhancedSubmissionPayload,
    setNativeQuickReply,
    setEmptyContinueEnabled,
    processImageFiles,
    processNativeFiles,
    updateAtQuery,
    updateHashQuery,
  } = args;

  const displayedSlashCommands = { length: slashCommandsLength };
  const getNextSlashIndex = useCallback((direction: "up" | "down") => {
    const lastIndex = displayedSlashCommands.length - 1;
    if (lastIndex < 0) return 0;

    const currentNode = slashItemRefs.current[slashActiveIndex];
    if (!currentNode) {
      return direction === "down"
        ? Math.min(lastIndex, slashActiveIndex + 1)
        : Math.max(0, slashActiveIndex - 1);
    }

    const currentRect = currentNode.getBoundingClientRect();
    const currentX = currentRect.left + currentRect.width / 2;
    const currentY = currentRect.top + currentRect.height / 2;
    let bestIndex = -1;
    let bestScore = Number.POSITIVE_INFINITY;

    for (let index = 0; index <= lastIndex; index += 1) {
      if (index === slashActiveIndex) continue;
      const node = slashItemRefs.current[index];
      if (!node) continue;
      const rect = node.getBoundingClientRect();
      const candidateY = rect.top + rect.height / 2;
      const verticalDelta = candidateY - currentY;
      if (direction === "down" ? verticalDelta <= 4 : verticalDelta >= -4) continue;

      const candidateX = rect.left + rect.width / 2;
      const score = Math.abs(verticalDelta) * 1000 + Math.abs(candidateX - currentX);
      if (score < bestScore) {
        bestIndex = index;
        bestScore = score;
      }
    }

    if (bestIndex >= 0) return bestIndex;
    return direction === "down"
      ? Math.min(lastIndex, slashActiveIndex + 1)
      : Math.max(0, slashActiveIndex - 1);
  }, [displayedSlashCommands.length, slashActiveIndex]);

  const recordUndoSnapshot = useCallback((nextValue: string, selectionStart?: number, selectionEnd?: number, immediate = false) => {
    const stack = undoStackRef.current;
    if (!stack || isComposingRef.current) return;
    const prev = stack.current().value;
    const cursor = selectionStart ?? nextValue.length;
    const cursorEnd = selectionEnd ?? cursor;
    if (immediate || stack.shouldCommitImmediately(nextValue, prev)) {
      if (undoDebounceTimerRef.current) {
        clearTimeout(undoDebounceTimerRef.current);
        undoDebounceTimerRef.current = null;
      }
      stack.push(nextValue, cursor, cursorEnd);
      return;
    }
    if (undoDebounceTimerRef.current) clearTimeout(undoDebounceTimerRef.current);
    const capturedOwner = draftKeyRef.current;
    undoDebounceTimerRef.current = setTimeout(() => {
      undoDebounceTimerRef.current = null;
      if (draftKeyRef.current !== capturedOwner || isComposingRef.current) return;
      const ta = textareaRef.current;
      const currentVal = valueRef.current;
      stack.push(
        currentVal,
        ta?.selectionStart ?? currentVal.length,
        ta?.selectionEnd ?? currentVal.length,
      );
    }, 350);
  }, []);

  const pendingSelectionRef = useRef<PendingSelectionRestore | null>(null);

  const handleUndoRedoShortcut = useCallback((e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
    const key = e.key.toLowerCase();
    if (key !== "z" && (key !== "y" || e.shiftKey)) return false;
    const stack = undoStackRef.current;
    if (!stack) return false;
    if (undoDebounceTimerRef.current) {
      clearTimeout(undoDebounceTimerRef.current);
      undoDebounceTimerRef.current = null;
      const ta = textareaRef.current;
      stack.push(valueRef.current, ta?.selectionStart ?? valueRef.current.length, ta?.selectionEnd ?? valueRef.current.length);
    }
    const target = key === "y" || e.shiftKey ? stack.redo() : stack.undo();
    if (!target) return false;
    e.preventDefault();
    const owner = draftKeyRef.current;
    valueRef.current = target.value;
    setValue(target.value);
    setHistoryMenuOpen(false);
    setAtQuery(null);
    const ta = textareaRef.current;
    if (ta && ta.isConnected && ta.value === target.value) {
      pendingSelectionRef.current = null;
      focusEditable(ta, { preventScroll: true });
      try { ta.setSelectionRange(target.selectionStart, target.selectionEnd); } catch {}
      resizeChatInputTextarea(ta);
    } else {
      pendingSelectionRef.current = {
        owner,
        value: target.value,
        start: target.selectionStart,
        end: target.selectionEnd,
        resize: true,
      };
    }
    return true;
  }, []);

  useLayoutEffect(() => {
    const pending = pendingSelectionRef.current;
    if (!pending) return;
    pendingSelectionRef.current = null;
    const ta = textareaRef.current;
    if (!ta || !ta.isConnected || draftKeyRef.current !== pending.owner || valueRef.current !== pending.value || ta.value !== pending.value) return;
    focusEditable(ta, { preventScroll: true });
    try { ta.setSelectionRange(pending.start, pending.end); } catch {}
    if (pending.resize) resizeChatInputTextarea(ta);
  }, [value, draftKey]);

  useEffect(() => {
    pendingSelectionRef.current = null;
    undoStackRef.current?.reset(valueRef.current);
    if (undoDebounceTimerRef.current) {
      clearTimeout(undoDebounceTimerRef.current);
      undoDebounceTimerRef.current = null;
    }
  }, [draftKey]);

  useEffect(() => {
    registerNativeComposerEnhancementsBridge();
    const syncMaxRows = () => {
      if (textareaRef.current) resizeChatInputTextarea(textareaRef.current);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== "pi-enh-settings-v1" && event.key !== "pi-enh-composer-max-rows") return;
      syncMaxRows();
    };
    window.addEventListener("pi:composer-preferences-change", syncMaxRows);
    window.addEventListener("pi-native-composer-preferences-change", syncMaxRows);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("pi:composer-preferences-change", syncMaxRows);
      window.removeEventListener("pi-native-composer-preferences-change", syncMaxRows);
      window.removeEventListener("storage", onStorage);
      if (undoDebounceTimerRef.current) {
        clearTimeout(undoDebounceTimerRef.current);
        undoDebounceTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const refreshSubmissionState = () => {
      // Read the authoritative host for this session: the sidebar and chat
      // window can each mount the annotation surface, and only one of them owns
      // the live list. A session-scoped read keeps "只有注释" sendable.
      const nativeAnnotationsCount = getNativeAnnotationCount(currentPromptSessionId);
      const state = getNativeComposerSubmissionState({
        sessionId: currentPromptSessionId,
        assistantEntryId: quickReplyEntryId,
        hasText: Boolean(valueRef.current.trim()),
        hasAttachments: attachedFiles.length > 0,
        hasAnnotations: nativeAnnotationsCount > 0,
      });
      setHasEnhancedSubmissionPayload(state.hasAnnotations || state.hasAttachments || nativeAnnotationsCount > 0);
      setNativeQuickReply(parseNativeQuickReply(state.quickReply));
      setEmptyContinueEnabled(state.emptyContinueEnabled);
    };
    refreshSubmissionState();
    window.addEventListener("pi-enh-composer-submission-state-change", refreshSubmissionState);
    return () => window.removeEventListener("pi-enh-composer-submission-state-change", refreshSubmissionState);
  }, [currentPromptSessionId, quickReplyEntryId]);

  useEffect(() => {
    window.dispatchEvent(new Event("pi-enh-composer-submission-state-change"));
  }, [attachedFiles]);

  useEffect(() => {
    if (!textareaRef.current) return;
    window.dispatchEvent(new Event("pi-native-composer-mounted"));
    return () => { window.dispatchEvent(new Event("pi-native-composer-unmounted")); };
  }, []);

  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    // Shift+Enter on desktop, Enter on mobile keyboards: every newline the
    // textarea inserts arrives here, while IME confirmations and sends do not.
    const continueList = (event: InputEvent) => {
      if (event.inputType !== "insertLineBreak" || event.isComposing) return;
      const edit = getMarkdownListContinuation(ta.value, ta.selectionStart, ta.selectionEnd);
      if (!edit) return;
      event.preventDefault();
      ta.setSelectionRange(edit.start, edit.end);
      // insertText keeps the edit on the native undo stack and fires the input
      // event that updates the controlled value.
      document.execCommand(edit.text ? "insertText" : "delete", false, edit.text);
    };
    ta.addEventListener("beforeinput", continueList);
    return () => ta.removeEventListener("beforeinput", continueList);
  }, []);

  const handleInput = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    resizeChatInputTextarea(ta);
  }, []);

  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    runChatInputPaste(e, {
      compact,
      processImageFiles,
      processNativeFiles,
      isComposingRef,
      draftKeyRef,
      recordUndoSnapshot,
      valueRef,
      setValue,
      setHistoryMenuOpen,
      updateAtQuery,
      updateHashQuery,
      textareaRef,
      pendingSelectionRef: typeof pendingSelectionRef !== "undefined" ? pendingSelectionRef : undefined,
    });
  }, [compact, processImageFiles, processNativeFiles, recordUndoSnapshot, updateAtQuery, updateHashQuery]);

  useEffect(() => {
    if (slashQuery === null) {
      setSlashMenuOpen(false);
      setSlashActiveIndex(0);
      slashCommandsRequestedRef.current = false;
      return;
    }
    setSlashMenuOpen(true);
    setSlashActiveIndex(0);
    if (!slashCommandsRequestedRef.current && onLoadSlashCommands) {
      slashCommandsRequestedRef.current = true;
      Promise.resolve(onLoadSlashCommands()).catch(() => {
        slashCommandsRequestedRef.current = false;
      });
    }
  }, [slashQuery, onLoadSlashCommands]);

  // Lazy-load skill dormancy (disable-model-invocation) each time the slash
  // palette opens, so toggles made in the skills panel are reflected on the
  // next open. Failures degrade silently to the unannotated palette.
  useEffect(() => {
    if (isCodexEngine || !slashMenuOpen || !cwd) return;
    const caps = getCachedWebUserCapabilities();
    if (caps.loaded && !caps.permissions.allowSkillsView) return;
    const requestCwd = cwd;
    let cancelled = false;
    setSkillDormancyState({ cwd: requestCwd, values: {} });
    fetch(`/api/skills?cwd=${encodeURIComponent(requestCwd)}`)
      .then((res) => {
        if (!res.ok) throw new Error(`skills fetch failed: ${res.status}`);
        return res.json() as Promise<Partial<SkillsResponse>>;
      })
      .then((data) => {
        if (cancelled) return;
        const dormancy: Record<string, boolean> = {};
        for (const skill of data.skills ?? []) dormancy[skill.name] = skill.disableModelInvocation;
        setSkillDormancyState({ cwd: requestCwd, values: dormancy });
      })
      .catch(() => {
        if (!cancelled) setSkillDormancyState({ cwd: requestCwd, values: {} });
      });
    return () => {
      cancelled = true;
    };
  }, [slashMenuOpen, cwd, isCodexEngine]);

  useEffect(() => {
    if (slashActiveIndex >= displayedSlashCommands.length) {
      setSlashActiveIndex(Math.max(0, displayedSlashCommands.length - 1));
    }
  }, [displayedSlashCommands.length, slashActiveIndex]);

  useEffect(() => {
    slashItemRefs.current.length = displayedSlashCommands.length;
  }, [displayedSlashCommands.length]);

  useEffect(() => {
    if (!slashMenuOpen) return;
    slashItemRefs.current[slashActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [slashActiveIndex, slashMenuOpen]);

  useLayoutEffect(() => {
    if (!slashMenuOpen || slashQuery === null) {
      setSlashMenuMaxHeight(null);
      return;
    }
    const menu = slashMenuRef.current;
    if (!menu) return;
    return subscribeUpwardMenuMaxHeight(menu, (nextHeight) => {
      setSlashMenuMaxHeight((current) => current === nextHeight ? current : nextHeight);
    });
  }, [slashMenuOpen, slashQuery]);

  useLayoutEffect(() => {
    if (!atMenuOpen || atQuery === null) {
      setAtMenuMaxHeight(null);
      return;
    }
    const menu = atMenuRef.current;
    if (!menu) return;
    return subscribeUpwardMenuMaxHeight(menu, (nextHeight) => {
      setAtMenuMaxHeight((current) => current === nextHeight ? current : nextHeight);
    });
  }, [atMenuOpen, atQuery]);

  // Build model options: prefer modelList (has provider info), fallback to modelNames
  const focusComposerAfterControlChange = useCallback(() => {
    if (isMobile) return;
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (ta && ta.isConnected) focusEditable(ta, { preventScroll: true });
    });
  }, [isMobile]);

  const pendingThinkingFocusAtRef = useRef(0);

  const handleToolbarModelChange = useCallback((provider: string, modelId: string) => {
    onModelChange?.(provider, modelId);
    focusComposerAfterControlChange();
  }, [onModelChange, focusComposerAfterControlChange]);

  useEffect(() => {
    const interactedAt = pendingThinkingFocusAtRef.current;
    if (!interactedAt) return;
    pendingThinkingFocusAtRef.current = 0;
    if (Date.now() - interactedAt < 15_000) {
      focusComposerAfterControlChange();
    }
  }, [thinkingLevel, focusComposerAfterControlChange]);

  const modelOptions: ModelSelectorOption[] = (() => {
    if (modelList && modelList.length > 0) {
      return modelList.map((m) => ({ provider: m.provider, modelId: m.id, name: m.name }));
    }
    return Object.entries(modelNames ?? {}).map(([key, name]) => {
      const sep = key.indexOf(":");
      return {
        provider: sep > 0 ? key.slice(0, sep) : (model?.provider ?? "unknown"),
        modelId: sep > 0 ? key.slice(sep + 1) : key,
        name,
      };
    });
  })();

  const compactSavedTokens = compactResult
    ? Math.max(0, compactResult.tokensBefore - compactResult.estimatedTokensAfter)
    : 0;
  const compactResultText = compactResult
    ? `${compactResult.reason && compactResult.reason !== "manual" ? `${compactResult.reason[0].toUpperCase()}${compactResult.reason.slice(1)} ` : t("chat.compacted")} ${formatTokenCount(compactResult.tokensBefore)} -> ${formatTokenCount(compactResult.estimatedTokensAfter)} tokens (${t("chat.tokensSaved", { saved: formatTokenCount(compactSavedTokens) })})`
    : null;
  const resolvedThinkingLevel = thinkingLevel && thinkingLevel !== "auto" ? thinkingLevel : null;
  const thinkingDisplayLabel = (() => {
    const lvl = resolvedThinkingLevel ?? "auto";
    if (lvl === "auto" || !thinkingLevelMap) return lvl;
    return thinkingLevelMap[lvl] ?? lvl;
  })();
  // Close dropdowns on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (historyMenuRef.current && !historyMenuRef.current.contains(e.target as Node) && !textareaRef.current?.contains(e.target as Node)) {
        setHistoryMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const {
    codexLayoutEnabled,
    modesEnabled,
    stopFeedbackEnabled,
    customHeight,
    heightLocked,
    setCustomHeight,
  } = useComposerLayoutPreferences(draftKey);
  const stopFeedbackPending = stopFeedbackEnabled && isStopping;
  const [nativeComposerMode, setNativeComposerMode] = useState<ComposerMode>("normal");
  const handleNativeComposerModeChange = useCallback((mode: ComposerMode) => {
    setNativeComposerMode((current) => current === mode ? current : mode);
  }, []);

  const handleModesHostReady = useCallback((node: HTMLDivElement | null) => {
    if (node) window.dispatchEvent(new Event("pi-native-composer-preferences-change"));
  }, []);

  return {
    getNextSlashIndex,
    recordUndoSnapshot,
    handleUndoRedoShortcut,
    handleInput,
    handlePaste,
    pendingThinkingFocusAtRef,
    handleToolbarModelChange,
    modelOptions,
    compactResultText,
    resolvedThinkingLevel,
    thinkingDisplayLabel,
    codexLayoutEnabled,
    modesEnabled,
    stopFeedbackEnabled,
    customHeight,
    heightLocked,
    setCustomHeight,
    stopFeedbackPending,
    nativeComposerMode,
    handleNativeComposerModeChange,
    handleModesHostReady,
  };
}
