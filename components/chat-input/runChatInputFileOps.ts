import type React from "react";
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import { preloadImageCapabilities } from "@/lib/image-capabilities";
import {
  getDraft,
  setDraft,
  type ChatDraft,
  type ChatDraftFile,
} from "@/lib/draft-store";
import type { SessionReferenceTarget } from "@/lib/session-reference-target";
import {
  MAX_UPLOAD_BATCH_BYTES,
  MAX_UPLOAD_FILE_BYTES,
  uploadSingleComposerFile,
} from "@/lib/file-upload-client";
import {
  canUseOpenFilePicker,
  DOCUMENT_PICKER_ERROR_NOTICE,
  DOCUMENT_PICKER_OPTIONS,
} from "@/lib/composer-file-picker";
import { MAX_ATTACHED_IMAGE_BYTES, MAX_ATTACHED_IMAGES } from "@/lib/image-attachments";
import { getLanguageForFilename } from "@/lib/message-file-attachments";
import { isComposerFilePasteEnabled, isInlineTextAttachmentFile, isVideoAttachmentFile } from "./ChatInputMediaHelpers";
import { compressImageFile, imageToDraftImage, revokeImagePreview } from "./chat-input-helpers";
import type { AttachedImage, PendingImageItem, PendingImageOwnerEntry } from "./chat-input-types";

export interface ChatInputFileOpsContext {
  compact?: boolean;
  draftKeyRef: MutableRefObject<string | undefined>;
  attachedImagesRef: MutableRefObject<AttachedImage[]>;
  pendingImagesForOwner: (key: string | undefined) => number;
  pendingImageOwnersRef: MutableRefObject<Set<PendingImageOwnerEntry>>;
  pendingImageCountRef: MutableRefObject<number>;
  setImageProcessingRevision: Dispatch<SetStateAction<number>>;
  committedImageOwnerRef: MutableRefObject<{ key: string | undefined; mounted: boolean }>;
  setAttachedImages: Dispatch<SetStateAction<AttachedImage[]>>;
  valueRef: MutableRefObject<string>;
  attachedFilesRef: MutableRefObject<ChatDraftFile[]>;
  attachedReferencesRef?: MutableRefObject<SessionReferenceTarget[]>;
  buildCurrentDraft?: (overrides?: Partial<ChatDraft>) => ChatDraft;
  rawComposerFilesMapRef: MutableRefObject<Map<string, File>>;
  setAttachedFiles: Dispatch<SetStateAction<ChatDraftFile[]>>;
  isMountedRef: MutableRefObject<boolean>;
  cwd?: string | null;
  currentPromptSessionId?: string | null;
  executionEngine: "pi" | "codex";
  connectionId?: string | null;
  documentPickerGenerationRef: MutableRefObject<number>;
  setDocumentPickerError: Dispatch<SetStateAction<string | null>>;
  consumeDocumentFiles: (files: File[]) => void;
  documentFileInputRef: RefObject<HTMLInputElement | null>;
}

export async function runProcessImageFiles(
  files: File[],
  signal: AbortSignal | undefined,
  ctx: ChatInputFileOpsContext,
): Promise<boolean> {
    if (ctx.compact || signal?.aborted) return false;
    const imageOwner: PendingImageOwnerEntry = { key: ctx.draftKeyRef.current, count: 0, items: [] };
    const remaining = Math.max(
      0,
      MAX_ATTACHED_IMAGES - ctx.attachedImagesRef.current.length - ctx.pendingImagesForOwner(imageOwner.key),
    );
    const imageFiles = files
      .filter((f) => f.type.startsWith("image/") && f.size <= MAX_ATTACHED_IMAGE_BYTES)
      .slice(0, remaining);
    if (!imageFiles.length) return false;
    preloadImageCapabilities();
    const batchTs = Date.now();
    const pendingItems: PendingImageItem[] = imageFiles.map((file, idx) => ({
      id: `pending-img-${batchTs}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
      previewUrl: URL.createObjectURL(file),
      progress: 18,
    }));
    const handedOffUrls = new Set<string>();
    const revokeUnhandedPendingUrls = () => {
      for (const item of pendingItems) {
        if (handedOffUrls.has(item.previewUrl)) continue;
        handedOffUrls.add(item.previewUrl);
        revokeImagePreview({ data: "", mimeType: "", previewUrl: item.previewUrl });
      }
    };
    imageOwner.count = imageFiles.length;
    imageOwner.items = pendingItems;
    ctx.pendingImageOwnersRef.current.add(imageOwner);
    ctx.pendingImageCountRef.current = ctx.pendingImagesForOwner(ctx.draftKeyRef.current);
    ctx.setImageProcessingRevision(value => value + 1);

    let progressTimer: ReturnType<typeof setInterval> | null = null;
    const stopProgressTimer = () => {
      if (progressTimer !== null) {
        clearInterval(progressTimer);
        progressTimer = null;
      }
    };
    if (typeof setInterval === "function") {
      progressTimer = setInterval(() => {
        if (!ctx.pendingImageOwnersRef.current.has(imageOwner)) {
          stopProgressTimer();
          return;
        }
        let changed = false;
        for (const item of pendingItems) {
          if (item.progress < 86) {
            const step = item.progress < 45 ? 12 : item.progress < 72 ? 7 : 3;
            item.progress = Math.min(86, item.progress + step);
            changed = true;
          }
        }
        if (changed && ctx.committedImageOwnerRef.current.mounted) {
          ctx.setImageProcessingRevision(value => value + 1);
        }
      }, 90);
    }

    const releasePending = () => {
      stopProgressTimer();
      if (!ctx.pendingImageOwnersRef.current.delete(imageOwner)) return;
      ctx.pendingImageCountRef.current = ctx.pendingImagesForOwner(ctx.draftKeyRef.current);
      if (ctx.committedImageOwnerRef.current.mounted) ctx.setImageProcessingRevision(value => value + 1);
    };
    signal?.addEventListener("abort", releasePending, { once: true });
    if (signal?.aborted) {
      releasePending();
      revokeUnhandedPendingUrls();
      return false;
    }
    try {
      const newImages = await Promise.all(
        imageFiles.map(async (file, idx) => {
          const compressed = await compressImageFile(file);
          const item = pendingItems[idx];
          const progressBeforeComplete = item ? item.progress : 20;
          if (item) {
            item.progress = Math.max(item.progress, 92);
            if (ctx.committedImageOwnerRef.current.mounted && ctx.pendingImageOwnersRef.current.has(imageOwner)) {
              ctx.setImageProcessingRevision(value => value + 1);
            }
          }
          return {
            ...compressed,
            previewUrl: item ? item.previewUrl : URL.createObjectURL(file),
            justCompletedAt: Date.now(),
            initialRingProgress: progressBeforeComplete,
          };
        })
      );
      const owner = imageOwner.key;
      const committed = ctx.committedImageOwnerRef.current;
      if (signal?.aborted || (signal && (!committed.mounted || committed.key !== owner || ctx.draftKeyRef.current !== owner))) {
        newImages.forEach((img) => {
          handedOffUrls.add(img.previewUrl);
          revokeImagePreview(img);
        });
        revokeUnhandedPendingUrls();
        return false;
      }
      if (committed.mounted && committed.key === owner && ctx.draftKeyRef.current === owner) {
        const previous = ctx.attachedImagesRef.current;
        const accepted = newImages.slice(0, Math.max(0, MAX_ATTACHED_IMAGES - previous.length));
        accepted.forEach((img) => handedOffUrls.add(img.previewUrl));
        newImages.slice(accepted.length).forEach((img) => {
          handedOffUrls.add(img.previewUrl);
          revokeImagePreview(img);
        });
        const next = [...previous, ...accepted];
        ctx.attachedImagesRef.current = next;
        ctx.setAttachedImages(next);
        if (owner) setDraft(owner, ctx.buildCurrentDraft ? ctx.buildCurrentDraft({ images: next.map(imageToDraftImage) }) : {
          value: ctx.valueRef.current,
          images: next.map(imageToDraftImage),
          ...(ctx.attachedFilesRef.current.length ? { files: ctx.attachedFilesRef.current } : {}),
          ...(ctx.attachedReferencesRef?.current?.length ? { references: ctx.attachedReferencesRef.current } : {}),
        });
        return accepted.length > 0;
      } else if (owner) {
        // The originating composer may have switched sessions or unmounted.
        // Persist completed image data only to that draft, retaining its text
        // and files; object URLs belong to the old view and are not persisted.
        const draft = getDraft(owner) ?? { value: "", images: [] };
        const accepted = newImages.slice(0, Math.max(0, MAX_ATTACHED_IMAGES - draft.images.length));
        if (accepted.length) setDraft(owner, { ...draft, images: [...draft.images, ...accepted.map(imageToDraftImage)] });
        newImages.forEach((img) => {
          handedOffUrls.add(img.previewUrl);
          revokeImagePreview(img);
        });
        return accepted.length > 0;
      } else {
        newImages.forEach((img) => {
          handedOffUrls.add(img.previewUrl);
          revokeImagePreview(img);
        });
        return false;
      }
    } finally {
      signal?.removeEventListener("abort", releasePending);
      releasePending();
      revokeUnhandedPendingUrls();
    }
}

export async function runProcessNativeFiles(
  files: File[],
  ctx: ChatInputFileOpsContext,
): Promise<void> {
    if (!files || files.length === 0) return;
    const uniqueFiles: File[] = [];
    const seen = new Set<File>();
    for (const f of files) {
      if (!seen.has(f)) {
        seen.add(f);
        uniqueFiles.push(f);
      }
    }

    const targetDraftKey = ctx.draftKeyRef.current;
    const currentFiles = ctx.attachedFilesRef.current;
    const filePasteEnabled = isComposerFilePasteEnabled();
    const uploadBatchTotal = uniqueFiles.reduce((sum, file) => (
      filePasteEnabled && isInlineTextAttachmentFile(file) ? sum : sum + file.size
    ), 0);

    const newItems: ChatDraftFile[] = uniqueFiles.map((file) => {
      const inlineText = filePasteEnabled && isInlineTextAttachmentFile(file);
      const isOversized = !inlineText && (file.size > MAX_UPLOAD_FILE_BYTES || uploadBatchTotal > MAX_UPLOAD_BATCH_BYTES);
      const fileId = "draft-file-" + Math.random().toString(36).slice(2, 10);
      ctx.rawComposerFilesMapRef.current.set(fileId, file);
      const previewUrl = filePasteEnabled && isVideoAttachmentFile(file) ? URL.createObjectURL(file) : undefined;
      return {
        id: fileId,
        name: file.name,
        size: file.size,
        type: file.type || "application/octet-stream",
        kind: inlineText ? "inline-text" as const : "upload" as const,
        status: isOversized ? ("error" as const) : inlineText ? ("reading" as const) : ("uploading" as const),
        error: isOversized ? "文件超过单次上传上限 (25MB)" : undefined,
        ...(previewUrl ? { previewUrl } : {}),
      };
    });

    const nextFiles = [...currentFiles, ...newItems];
    ctx.attachedFilesRef.current = nextFiles;
    ctx.setAttachedFiles(nextFiles);
    if (targetDraftKey) {
      setDraft(targetDraftKey, ctx.buildCurrentDraft ? ctx.buildCurrentDraft({ files: nextFiles }) : {
        value: ctx.valueRef.current,
        images: ctx.attachedImagesRef.current.map(imageToDraftImage),
        files: nextFiles,
        ...(ctx.attachedReferencesRef?.current?.length ? { references: ctx.attachedReferencesRef.current } : {}),
      });
    }

    const updateOwnerFile = (itemId: string, update: (file: ChatDraftFile) => ChatDraftFile) => {
      if (ctx.isMountedRef.current && ctx.draftKeyRef.current === targetDraftKey) {
        const files = ctx.attachedFilesRef.current;
        if (!files.some((file) => file.id === itemId)) return;
        const updated = files.map((file) => file.id === itemId ? update(file) : file);
        ctx.attachedFilesRef.current = updated;
        ctx.setAttachedFiles(updated);
        if (targetDraftKey) {
          setDraft(targetDraftKey, ctx.buildCurrentDraft ? ctx.buildCurrentDraft({ files: updated }) : {
            value: ctx.valueRef.current,
            images: ctx.attachedImagesRef.current.map(imageToDraftImage),
            files: updated,
            ...(ctx.attachedReferencesRef?.current?.length ? { references: ctx.attachedReferencesRef.current } : {}),
          });
        }
        return;
      }
      if (!targetDraftKey) return;
      const targetDraft = getDraft(targetDraftKey) ?? { value: "", images: [] };
      const sourceFiles = targetDraft.files ?? [];
      if (!sourceFiles.some((file) => file.id === itemId)) return;
      const updatedFiles = sourceFiles.map((file) => file.id === itemId ? update(file) : file);
      setDraft(targetDraftKey, { ...targetDraft, files: updatedFiles });
    };

    for (let i = 0; i < uniqueFiles.length; i++) {
      const file = uniqueFiles[i];
      const item = newItems[i];
      if (item.status === "error") continue;

      if (item.kind === "inline-text") {
        try {
          const textContent = await file.text();
          updateOwnerFile(item.id, (current) => ({
            ...current,
            status: "ready",
            textContent,
            inlineLanguage: getLanguageForFilename(file.name),
            error: undefined,
          }));
        } catch (err: any) {
          updateOwnerFile(item.id, (current) => ({
            ...current,
            status: "error",
            error: err?.message || "读取文本文件失败",
          }));
        }
        continue;
      }

      try {
        const result = await uploadSingleComposerFile({
          file,
          name: file.name,
          cwd: ctx.cwd || "",
          sessionId: ctx.currentPromptSessionId ?? undefined,
          executionEngine: ctx.executionEngine,
          connectionId: ctx.connectionId,
        });

        updateOwnerFile(item.id, (current) => ({
          ...current,
          status: "uploaded",
          serverRelativePath: result.serverRelativePath,
          serverAbsPath: result.serverAbsPath,
          error: undefined,
        }));
      } catch (err: any) {
        updateOwnerFile(item.id, (current) => ({
          ...current,
          status: "error",
          error: err?.message || "上传失败",
        }));
      }
    }
}

export function runDocumentInputClick(
  e: React.MouseEvent<HTMLInputElement>,
  ctx: ChatInputFileOpsContext,
): void {
    // 无论是使用 API 还是原生 fallback，新 picker 均先清旧 notice 并自增 generation 使旧 API pending 失效
    const generation = ++ctx.documentPickerGenerationRef.current;
    ctx.setDocumentPickerError(null);

    if (typeof window === "undefined" || !canUseOpenFilePicker(window)) {
      // 未处于安全上下文或无 showOpenFilePicker：沿现 native fallback
      return;
    }

    // 必须在 transient activation 栈里立即 API 调用
    const currentDraftKey = ctx.draftKeyRef.current;
    let pickerPromise: Promise<any>;

    try {
      pickerPromise = (window as any).showOpenFilePicker(DOCUMENT_PICKER_OPTIONS);
      e.preventDefault();
    } catch (err: any) {
      if (err?.name === "AbortError") {
        // AbortError sync: 彻底结束、不 fallback
        e.preventDefault();
        return;
      }
      // 同步 throw nonAbort 可允许同 click 默认 fallback 但不 reentrant input.click
      // 不 preventDefault，让当前原生 click 正常打开系统文件对话框
      return;
    }

    Promise.resolve(pickerPromise)
      .then(async (handles: any[]) => {
        if (!ctx.isMountedRef.current || ctx.documentPickerGenerationRef.current !== generation || ctx.draftKeyRef.current !== currentDraftKey) {
          return;
        }
        let files: File[];
        try {
          files = await Promise.all(handles.map((h: any) => h.getFile()));
        } catch (getFileErr: any) {
          if (!ctx.isMountedRef.current || ctx.documentPickerGenerationRef.current !== generation || ctx.draftKeyRef.current !== currentDraftKey) {
            return;
          }
          if (getFileErr?.name === "AbortError") return;
          ctx.setDocumentPickerError(DOCUMENT_PICKER_ERROR_NOTICE);
          return;
        }
        if (!ctx.isMountedRef.current || ctx.documentPickerGenerationRef.current !== generation || ctx.draftKeyRef.current !== currentDraftKey) {
          return;
        }
        ctx.consumeDocumentFiles(files);
      })
      .catch((error: any) => {
        if (!ctx.isMountedRef.current || ctx.documentPickerGenerationRef.current !== generation || ctx.draftKeyRef.current !== currentDraftKey) {
          return;
        }
        if (error?.name === "AbortError") return;
        // 异步 rejection 非 Abort 只现有 error notice，不自动第二 picker
        ctx.setDocumentPickerError(DOCUMENT_PICKER_ERROR_NOTICE);
      });
}

export async function runRetryFile(
  fileId: string,
  ctx: ChatInputFileOpsContext,
): Promise<void> {
    const rawFile = ctx.rawComposerFilesMapRef.current.get(fileId);
    if (!rawFile) {
      ctx.documentFileInputRef.current?.click();
      return;
    }
    const targetDraftKey = ctx.draftKeyRef.current;
    const currentItem = ctx.attachedFilesRef.current.find((file) => file.id === fileId)
      ?? getDraft(targetDraftKey || "")?.files?.find((file) => file.id === fileId);
    const inlineText = currentItem?.kind === "inline-text";
    const updateOwnerFile = (update: (file: ChatDraftFile) => ChatDraftFile) => {
      if (ctx.isMountedRef.current && ctx.draftKeyRef.current === targetDraftKey) {
        const files = ctx.attachedFilesRef.current;
        if (!files.some((file) => file.id === fileId)) return;
        const updated = files.map((file) => file.id === fileId ? update(file) : file);
        ctx.attachedFilesRef.current = updated;
        ctx.setAttachedFiles(updated);
        if (targetDraftKey) {
          setDraft(targetDraftKey, ctx.buildCurrentDraft ? ctx.buildCurrentDraft({ files: updated }) : {
            value: ctx.valueRef.current,
            images: ctx.attachedImagesRef.current.map(imageToDraftImage),
            files: updated,
            ...(ctx.attachedReferencesRef?.current?.length ? { references: ctx.attachedReferencesRef.current } : {}),
          });
        }
        return;
      }
      if (!targetDraftKey) return;
      const targetDraft = getDraft(targetDraftKey);
      const files = targetDraft?.files ?? [];
      if (!targetDraft || !files.some((file) => file.id === fileId)) return;
      setDraft(targetDraftKey, {
        ...targetDraft,
        files: files.map((file) => file.id === fileId ? update(file) : file),
      });
    };

    updateOwnerFile((file) => ({
      ...file, status: inlineText ? "reading" : "uploading", error: undefined,
    }));

    try {
      if (inlineText) {
        const textContent = await rawFile.text();
        updateOwnerFile((file) => ({
          ...file, kind: "inline-text", status: "ready", textContent,
          inlineLanguage: getLanguageForFilename(rawFile.name), error: undefined,
        }));
        return;
      }
      const result = await uploadSingleComposerFile({
        file: rawFile,
        name: rawFile.name,
        cwd: ctx.cwd || "",
        sessionId: ctx.currentPromptSessionId ?? undefined,
        executionEngine: ctx.executionEngine,
        connectionId: ctx.connectionId,
      });
      updateOwnerFile((file) => ({
        ...file, status: "uploaded", serverRelativePath: result.serverRelativePath,
        serverAbsPath: result.serverAbsPath, error: undefined,
      }));
    } catch (err: any) {
      updateOwnerFile((file) => ({
        ...file, status: "error", error: err?.message || (inlineText ? "读取文本文件失败" : "上传失败"),
      }));
    }
}
