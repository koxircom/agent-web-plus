"use client";

import React, { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { clearDraft, getDraft, hydrateCommittedRecoveryDraft, persistDraftNow, setDraft, wasDraftRecentlyRekeyed, type ChatDraft, type ChatDraftFile } from "@/lib/draft-store";
import { focusComposerWithCaret } from "@/hooks/useIsMobile";
import { formatShortRelativeTime } from "@/lib/i18n/format";
import type { ComposerUndoStack } from "@/lib/native-composer-enhancements";
import { routeDocumentPickerFiles } from "@/lib/composer-file-picker";
import { readSessionDrag, SESSION_DRAG_MIME } from "@/lib/session-drag";
import { referenceTitle, type SessionReferenceTarget } from "@/lib/session-reference-target";
import type { ArgumentCompletionItem } from "./chat-input-helpers";
import {
  draftImagesToAttachedImages,
  imageToDraftImage,
  resizeChatInputTextarea,
  revokeImagePreview,
} from "./chat-input-helpers";
import { isComposerFilePasteEnabled } from "./ChatInputMediaHelpers";
import {
  runDocumentInputClick,
  runProcessImageFiles,
  runProcessNativeFiles,
  runRetryFile,
  type ChatInputFileOpsContext,
} from "./runChatInputFileOps";
import type { AttachedImage, NativeComposerContextApi, PendingImageOwnerEntry } from "./chat-input-types";

export function useChatInputAttachmentsAndDrag(args: {
  compact: boolean;
  locale: Parameters<typeof formatShortRelativeTime>[1];
  isCodexEngine: boolean;
  draftKey?: string;
  cwd?: string | null;
  currentPromptSessionId?: string | null;
  executionEngine: "pi" | "codex";
  connectionId?: string | null;
  composerFilePasteEnabled: boolean;
  setComposerFilePasteEnabled: Dispatch<SetStateAction<boolean>>;
  setIsFileDragActive: Dispatch<SetStateAction<boolean>>;
  setVideoPreviewFile: Dispatch<SetStateAction<ChatDraftFile | null>>;
  value: string;
  attachedImages: AttachedImage[];
  attachedFiles: ChatDraftFile[];
  attachedReferences: SessionReferenceTarget[];
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  documentFileInputRef: RefObject<HTMLInputElement | null>;
  documentPickerGenerationRef: MutableRefObject<number>;
  isMountedRef: MutableRefObject<boolean>;
  undoStackRef: MutableRefObject<ComposerUndoStack | null>;
  undoDebounceTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  draftKeyRef: MutableRefObject<string | undefined>;
  draftHydratedKeyRef: MutableRefObject<string | null>;
  draftHydrationPromiseRef: MutableRefObject<Promise<void>>;
  valueRef: MutableRefObject<string>;
  attachedImagesRef: MutableRefObject<AttachedImage[]>;
  attachedFilesRef: MutableRefObject<ChatDraftFile[]>;
  attachedReferencesRef: MutableRefObject<SessionReferenceTarget[]>;
  buildCurrentDraft: (overrides?: Partial<ChatDraft>) => ChatDraft;
  rawComposerFilesMapRef: MutableRefObject<Map<string, File>>;
  pendingImagesForOwner: (key: string | undefined) => number;
  pendingImageOwnersRef: MutableRefObject<Set<PendingImageOwnerEntry>>;
  pendingImageCountRef: MutableRefObject<number>;
  setImageProcessingRevision: Dispatch<SetStateAction<number>>;
  committedImageOwnerRef: MutableRefObject<{ key: string | undefined; mounted: boolean }>;
  composerContextApiRef: MutableRefObject<NativeComposerContextApi | null>;
  argumentCompletionRequestRef: MutableRefObject<number>;
  argumentCompletionAbortRef: MutableRefObject<AbortController | null>;
  argumentCompletionRequestSnapshotRef: MutableRefObject<string | null>;
  argumentCompletionSnapshotRef: MutableRefObject<string | null>;
  argumentCompletionSuppressedRef: MutableRefObject<string | null>;
  setArgumentCompletions: Dispatch<SetStateAction<ArgumentCompletionItem[]>>;
  setValue: Dispatch<SetStateAction<string>>;
  setAttachedImages: Dispatch<SetStateAction<AttachedImage[]>>;
  setAttachedReferences: Dispatch<SetStateAction<SessionReferenceTarget[]>>;
  setAttachedFiles: Dispatch<SetStateAction<ChatDraftFile[]>>;
  setDocumentPickerError: Dispatch<SetStateAction<string | null>>;
  setAtQuery: (v: null) => void;
  setHashQuery: (v: null) => void;
  setHistoryMenuOpen: Dispatch<SetStateAction<boolean>>;
  addSessionReference: (reference: SessionReferenceTarget) => void;
}) {
  const {
    compact,
    locale,
    isCodexEngine,
    draftKey,
    cwd,
    currentPromptSessionId,
    executionEngine,
    connectionId,
    composerFilePasteEnabled,
    setComposerFilePasteEnabled,
    setIsFileDragActive,
    setVideoPreviewFile,
    value,
    attachedImages,
    attachedFiles,
    attachedReferences,
    textareaRef,
    documentFileInputRef,
    documentPickerGenerationRef,
    isMountedRef,
    undoStackRef,
    undoDebounceTimerRef,
    draftKeyRef,
    draftHydratedKeyRef,
    draftHydrationPromiseRef,
    valueRef,
    attachedImagesRef,
    attachedFilesRef,
    attachedReferencesRef,
    buildCurrentDraft,
    rawComposerFilesMapRef,
    pendingImagesForOwner,
    pendingImageOwnersRef,
    pendingImageCountRef,
    setImageProcessingRevision,
    committedImageOwnerRef,
    composerContextApiRef,
    argumentCompletionRequestRef,
    argumentCompletionAbortRef,
    argumentCompletionRequestSnapshotRef,
    argumentCompletionSnapshotRef,
    argumentCompletionSuppressedRef,
    setArgumentCompletions,
    setValue,
    setAttachedImages,
    setAttachedReferences,
    setAttachedFiles,
    setDocumentPickerError,
    setAtQuery,
    setHashQuery,
    setHistoryMenuOpen,
    addSessionReference,
  } = args;

  const consumeDocumentFilesRef = useRef<(files: File[]) => void>(() => {});
  const fileOpsCtx: ChatInputFileOpsContext = {
    compact,
    draftKeyRef,
    attachedImagesRef,
    pendingImagesForOwner,
    pendingImageOwnersRef,
    pendingImageCountRef,
    setImageProcessingRevision,
    committedImageOwnerRef,
    setAttachedImages,
    valueRef,
    attachedFilesRef,
    attachedReferencesRef,
    buildCurrentDraft,
    rawComposerFilesMapRef,
    setAttachedFiles,
    isMountedRef,
    cwd,
    currentPromptSessionId,
    executionEngine,
    connectionId,
    documentPickerGenerationRef,
    setDocumentPickerError,
    consumeDocumentFiles: (files: File[]) => consumeDocumentFilesRef.current(files),
    documentFileInputRef,
  };

  const processImageFiles = useCallback(
    (files: File[], signal?: AbortSignal) => runProcessImageFiles(files, signal, fileOpsCtx),
    [compact, pendingImagesForOwner],
  );

  const removeImage = useCallback((index: number) => {
    const current = attachedImagesRef.current;
    if (index < 0 || index >= current.length) return;
    const next = current.slice();
    const [removed] = next.splice(index, 1);
    if (removed) revokeImagePreview(removed);
    attachedImagesRef.current = next;
    setAttachedImages(next);
    const owner = draftKeyRef.current;
    if (owner) {
      const nextDraft = buildCurrentDraft({ images: next.map(imageToDraftImage) });
      setDraft(owner, nextDraft, { explicitClear: true });
      persistDraftNow(owner);
    }
    requestAnimationFrame(() => {
      if (textareaRef.current) focusComposerWithCaret(textareaRef.current);
    });
  }, [buildCurrentDraft, textareaRef]);

  const removeSessionReference = useCallback((id: string) => {
    const next = attachedReferencesRef.current.filter((reference) => reference.id !== id);
    attachedReferencesRef.current = next;
    setAttachedReferences(next);
    const owner = draftKeyRef.current;
    if (owner) {
      setDraft(owner, buildCurrentDraft({ references: next }), { explicitClear: true });
      persistDraftNow(owner);
    }
    requestAnimationFrame(() => {
      if (textareaRef.current) focusComposerWithCaret(textareaRef.current);
    });
  }, [buildCurrentDraft, textareaRef]);

  const referenceTooltip = useCallback((reference: SessionReferenceTarget) => {
    const project = reference.cwd ? reference.cwd.split(/[\\/]/).pop() ?? "" : "";
    const updated = reference.modified
      ? formatShortRelativeTime(reference.modified, locale, new Date())
      : "";
    return [project, updated].filter(Boolean).join(" · ") || referenceTitle(reference);
  }, [locale]);

  const clearImages = useCallback(() => {
    attachedImagesRef.current = [];
    setAttachedImages((prev) => {
      prev.forEach(revokeImagePreview);
      return [];
    });
  }, []);

  const clearFiles = useCallback((keepFiles: ChatDraftFile[] = []) => {
    const retainedIds = new Set(keepFiles.map((file) => file.id));
    for (const file of attachedFilesRef.current) {
      if (retainedIds.has(file.id)) continue;
      if (file.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(file.previewUrl);
      rawComposerFilesMapRef.current.delete(file.id);
    }
    setVideoPreviewFile((current) => current && !retainedIds.has(current.id) ? null : current);
    attachedFilesRef.current = keepFiles;
    setAttachedFiles(keepFiles);
  }, []);

  const clearInput = useCallback((keepFiles: ChatDraftFile[] = []) => {
    argumentCompletionRequestRef.current += 1;
    argumentCompletionAbortRef.current?.abort();
    argumentCompletionAbortRef.current = null;
    argumentCompletionRequestSnapshotRef.current = null;
    argumentCompletionSnapshotRef.current = null;
    argumentCompletionSuppressedRef.current = null;
    setArgumentCompletions([]);
    valueRef.current = "";
    setValue("");
    if (undoDebounceTimerRef.current) {
      clearTimeout(undoDebounceTimerRef.current);
      undoDebounceTimerRef.current = null;
    }
    undoStackRef.current?.reset("");
    setAtQuery(null);
    setHashQuery(null);
    setHistoryMenuOpen(false);
    attachedReferencesRef.current = [];
    setAttachedReferences([]);
    const activeDraftKey = draftKeyRef.current;
    if (activeDraftKey && keepFiles.length) {
      setDraft(activeDraftKey, { value: "", images: [], files: keepFiles });
    } else if (activeDraftKey) {
      clearDraft(activeDraftKey);
    }
    if (draftKey && draftKey !== activeDraftKey) clearDraft(draftKey);
    clearImages();
    clearFiles(keepFiles);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  }, [clearImages, clearFiles, draftKey]);

  const processNativeFiles = useCallback(
    (files: File[]) => runProcessNativeFiles(files, fileOpsCtx),
    [connectionId, currentPromptSessionId, cwd, executionEngine],
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      documentPickerGenerationRef.current++;
      const files = attachedFilesRef.current;
      const cleanedFiles = files.map((file) => {
        if (file.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(file.previewUrl);
        rawComposerFilesMapRef.current.delete(file.id);
        if (!file.previewUrl) return file;
        const withoutPreview = { ...file };
        delete withoutPreview.previewUrl;
        return withoutPreview;
      });
      attachedFilesRef.current = cleanedFiles;
      const owner = draftKeyRef.current;
      if (owner && files.some((file) => Boolean(file.previewUrl))) {
        const draft = getDraft(owner) ?? buildCurrentDraft();
        setDraft(owner, { ...draft, files: cleanedFiles });
      }
    };
  }, []);

  useEffect(() => {
    const target = window as Window & { __PI_NATIVE_COMPOSER_CONTEXT__?: NativeComposerContextApi };
    const api = composerContextApiRef.current;
    if (!api) return;
    target.__PI_NATIVE_COMPOSER_CONTEXT__ = api;
    return () => {
      if (target.__PI_NATIVE_COMPOSER_CONTEXT__ === api) delete target.__PI_NATIVE_COMPOSER_CONTEXT__;
    };
  }, []);

  useEffect(() => {
    const refresh = () => setComposerFilePasteEnabled(isComposerFilePasteEnabled());
    window.addEventListener("pi:composer-file-paste-preferences-change", refresh);
    refresh();
    return () => window.removeEventListener("pi:composer-file-paste-preferences-change", refresh);
  }, []);

  useEffect(() => {
    if (!composerFilePasteEnabled) {
      setIsFileDragActive(false);
      setVideoPreviewFile(null);
    }
  }, [composerFilePasteEnabled]);

  useEffect(() => {
    setVideoPreviewFile(null);
  }, [draftKey]);

  useEffect(() => {
    documentPickerGenerationRef.current++;
    setDocumentPickerError(null);
  }, [draftKey]);

  const consumeDocumentFiles = useCallback((files: File[]) => {
    if (!files || files.length === 0) return;
    const { imageFiles, attachmentFiles } = routeDocumentPickerFiles(files);
    if (imageFiles.length > 0) processImageFiles(imageFiles);
    if (attachmentFiles.length > 0) processNativeFiles(attachmentFiles);
  }, [processImageFiles, processNativeFiles]);
  consumeDocumentFilesRef.current = consumeDocumentFiles;

  const handleComposerDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    const types = Array.from(event.dataTransfer?.types ?? []);
    if (compact) return;
    if (types.includes(SESSION_DRAG_MIME) && !isCodexEngine) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setIsFileDragActive(true);
      return;
    }
    if (!types.includes("Files")) return;
    event.preventDefault();
    if (composerFilePasteEnabled) setIsFileDragActive(true);
  }, [compact, composerFilePasteEnabled, isCodexEngine]);

  const handleComposerDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setIsFileDragActive(false);
  }, []);

  const handleComposerDrop = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    setIsFileDragActive(false);
    if (compact) return;
    const draggedSession = !isCodexEngine && event.dataTransfer ? readSessionDrag(event.dataTransfer) : null;
    if (draggedSession) {
      event.preventDefault();
      addSessionReference(draggedSession);
      return;
    }
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length) return;
    const acceptedFiles = isComposerFilePasteEnabled() ? files : files.filter((file) => file.type.startsWith("image/"));
    event.preventDefault();
    if (!acceptedFiles.length) return;
    consumeDocumentFiles(acceptedFiles);
  }, [addSessionReference, compact, consumeDocumentFiles, isCodexEngine]);

  const handleDocumentInputClick = useCallback(
    (e: React.MouseEvent<HTMLInputElement>) => runDocumentInputClick(e, fileOpsCtx),
    [consumeDocumentFiles],
  );

  const handleRetryFile = useCallback(
    (fileId: string) => runRetryFile(fileId, fileOpsCtx),
    [connectionId, currentPromptSessionId, cwd, executionEngine],
  );

  const handleRemoveFile = useCallback((fileId: string) => {
    rawComposerFilesMapRef.current.delete(fileId);
    const removed = attachedFilesRef.current.find((file) => file.id === fileId);
    if (removed?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(removed.previewUrl);
    const next = attachedFilesRef.current.filter((file) => file.id !== fileId);
    attachedFilesRef.current = next;
    setAttachedFiles(next);
    const owner = draftKeyRef.current;
    if (owner) {
      setDraft(owner, buildCurrentDraft({ files: next }), { explicitClear: true });
      persistDraftNow(owner);
    }
    setVideoPreviewFile((current) => current?.id === fileId ? null : current);
    requestAnimationFrame(() => {
      if (textareaRef.current) focusComposerWithCaret(textareaRef.current);
    });
  }, []);

  const closeVideoPreview = useCallback(() => setVideoPreviewFile(null), []);

  useEffect(() => {
    if (!draftKey || draftKeyRef.current !== draftKey || draftHydratedKeyRef.current !== draftKey) return;
    setDraft(draftKey, buildCurrentDraft({
      value,
      images: attachedImages.map(imageToDraftImage),
      files: attachedFiles,
      references: attachedReferences,
    }));
  }, [attachedImages, attachedFiles, attachedReferences, buildCurrentDraft, draftKey, value]);

  useEffect(() => {
    const previousDraftKey = draftKeyRef.current;
    if (previousDraftKey === draftKey && draftHydratedKeyRef.current === (draftKey ?? null)) return;

    if (previousDraftKey && previousDraftKey !== draftKey && !wasDraftRecentlyRekeyed(previousDraftKey)) {
      setDraft(previousDraftKey, buildCurrentDraft());
    }

    const draft = draftKey ? getDraft(draftKey) : null;
    draftKeyRef.current = draftKey;
    argumentCompletionRequestRef.current += 1;
    argumentCompletionAbortRef.current?.abort();
    argumentCompletionAbortRef.current = null;
    argumentCompletionRequestSnapshotRef.current = null;
    argumentCompletionSnapshotRef.current = null;
    argumentCompletionSuppressedRef.current = null;
    setArgumentCompletions([]);
    pendingImageCountRef.current = pendingImagesForOwner(draftKey);
    draftHydratedKeyRef.current = draftKey ?? null;
    const nextValue = draft?.value ?? "";
    const nextImages = draftImagesToAttachedImages(draft?.images);
    const rawFiles = draft?.files ?? [];
    // 恢复状态：上传中但无 path 的文件绝对不能转成 uploaded，转为明确的 error 状态
    const nextFiles = rawFiles.map((f) => {
      if ((f.status === "uploading" || f.status === "reading") && !f.serverRelativePath) {
        return { ...f, status: "error" as const, error: f.error || (f.status === "reading" ? "文本读取中断，请点击重试" : "上传中断，请点击重试") };
      }
      return f;
    });
    const nextReferences = draft?.references ?? [];
    valueRef.current = nextValue;
    attachedImagesRef.current = nextImages;
    attachedFilesRef.current = nextFiles;
    attachedReferencesRef.current = nextReferences;
    setValue(nextValue);
    setAttachedReferences(nextReferences);
    setAtQuery(null);
    setHashQuery(null);
    setHistoryMenuOpen(false);
    setAttachedImages((prev) => {
      prev.forEach(revokeImagePreview);
      return nextImages;
    });
    setAttachedFiles(nextFiles);
  }, [draftKey, pendingImagesForOwner]);

  useEffect(() => {
    if(!draftKey || draftKey.startsWith("new:") || draftKey.startsWith("parked-new:"))return;
    let cancelled=false;
    const key=draftKey;
    const before=JSON.stringify([valueRef.current,attachedImagesRef.current.map(imageToDraftImage),attachedFilesRef.current,attachedReferencesRef.current]);
    draftHydratedKeyRef.current=null;
    draftHydrationPromiseRef.current = hydrateCommittedRecoveryDraft(key).then(restored=>{
      if(cancelled||draftKeyRef.current!==key)return;
      if(restored && before===JSON.stringify([valueRef.current,attachedImagesRef.current.map(imageToDraftImage),attachedFilesRef.current,attachedReferencesRef.current])){
        const images=draftImagesToAttachedImages(restored.images);
        const references=restored.references??[];
        valueRef.current=restored.value;attachedImagesRef.current.forEach(revokeImagePreview);attachedImagesRef.current=images;attachedFilesRef.current=restored.files??[];attachedReferencesRef.current=references;
        setValue(restored.value);setAttachedImages(images);setAttachedFiles(restored.files??[]);setAttachedReferences(references);
      }
    }).finally(()=>{
      if(cancelled||draftKeyRef.current!==key)return;
      draftHydratedKeyRef.current=key;
      if(before!==JSON.stringify([valueRef.current,attachedImagesRef.current.map(imageToDraftImage),attachedFilesRef.current,attachedReferencesRef.current]))setDraft(key,buildCurrentDraft());
    });
    return ()=>{cancelled=true;};
  },[buildCurrentDraft, draftKey]);

  const resizeTextarea = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    resizeChatInputTextarea(ta);
  }, []);


  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    let previousWidth = -1;
    const observer = new ResizeObserver(([entry]) => {
      // Height updates also notify the observer; only remeasure on width changes.
      if (entry.contentRect.width === previousWidth) return;
      previousWidth = entry.contentRect.width;
      resizeTextarea();
    });
    observer.observe(ta);
    return () => observer.disconnect();
  }, [resizeTextarea]);

  useEffect(() => {
    return () => {
      attachedImagesRef.current.forEach(revokeImagePreview);
    };
  }, []);

  return {
    fileOpsCtx,
    processImageFiles,
    removeImage,
    removeSessionReference,
    referenceTooltip,
    clearImages,
    clearFiles,
    clearInput,
    processNativeFiles,
    consumeDocumentFiles,
    handleComposerDragOver,
    handleComposerDragLeave,
    handleComposerDrop,
    handleDocumentInputClick,
    handleRetryFile,
    handleRemoveFile,
    closeVideoPreview,
    resizeTextarea,
  };
}
