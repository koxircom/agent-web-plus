"use client";

import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import type { UserMessage } from "@/lib/types";
import type { ChatDraftFile } from "@/lib/draft-store";
import {
  getDraft,
  mergeRestoredSubmissionDraft,
  migrateIdentifiedDraft,
  recoverIdentifiedDraft,
  persistDraftNow as persistStoredDraftNow,
  rekeyDraft as rekeyStoredDraft,
  setDraft,
} from "@/lib/draft-store";
import { MAX_ATTACHED_IMAGES, isBase64ImageWithinLimits } from "@/lib/image-attachments";
import { getLanguageForFilename, parseUserMessageAttachments } from "@/lib/message-file-attachments";
import { focusEditable } from "@/hooks/useIsMobile";
import { rekeyComposerHeight } from "@/hooks/useComposerLayoutPreferences";
import type {
  AttachedImage,
  ChatInputHandle,
  NativeComposerContextApi,
} from "./chat-input-types";
import {
  canRestoreUserMessage,
  draftImagesToAttachedImages,
  getUserMessageDraftImages,
  getUserMessageText,
  imageToDraftImage,
  resizeChatInputTextarea,
  revokeImagePreview,
} from "./chat-input-helpers";

export function buildNativeComposerContextApi(args: {
  draftKeyRef: MutableRefObject<string | undefined>;
  valueRef: MutableRefObject<string>;
  attachedImagesRef: MutableRefObject<AttachedImage[]>;
  attachedFilesRef: MutableRefObject<ChatDraftFile[]>;
  pendingImageCountRef: MutableRefObject<number>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  composerHandleRef: MutableRefObject<ChatInputHandle | null>;
}): NativeComposerContextApi {
  return {
    version: 1,
    getSnapshot: () => {
      const textarea = args.textareaRef.current;
      return {
        key: args.draftKeyRef.current,
        keyRef: args.draftKeyRef,
        valueRef: args.valueRef,
        imagesRef: args.attachedImagesRef,
        filesRef: args.attachedFilesRef,
        pendingRef: args.pendingImageCountRef,
        textarea,
        fieldset: textarea?.closest<HTMLElement>("[data-pi-native-composer-host]") ?? null,
        handle: args.composerHandleRef.current,
      };
    },
  };
}

export interface ImperativeComposerOpsContext {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  valueRef: MutableRefObject<string>;
  value: string;
  draftKeyRef: MutableRefObject<string | undefined>;
  attachedImagesRef: MutableRefObject<AttachedImage[]>;
  attachedFilesRef: MutableRefObject<ChatDraftFile[]>;
  pendingImageCountRef: MutableRefObject<number>;
  draftHydrationPromiseRef: MutableRefObject<Promise<void>>;
  pendingImageOwnersRef: MutableRefObject<Set<{ key: string | undefined; count: number }>>;
  pendingImagesForOwner: (key: string | undefined) => number;
  setValue: Dispatch<SetStateAction<string>>;
  setAtQuery: (v: null) => void;
  setHistoryMenuOpen: Dispatch<SetStateAction<boolean>>;
  setAttachedImages: Dispatch<SetStateAction<AttachedImage[]>>;
  setAttachedFiles: Dispatch<SetStateAction<ChatDraftFile[]>>;
  consumeDocumentFiles: (files: File[]) => void;
  processImageFiles: (files: File[], signal?: AbortSignal) => Promise<boolean>;
}

export function createImperativeComposerHelpers(ctx: ImperativeComposerOpsContext) {
  const {
    textareaRef,
    valueRef,
    value,
    draftKeyRef,
    attachedImagesRef,
    attachedFilesRef,
    pendingImageCountRef,
    draftHydrationPromiseRef,
    pendingImageOwnersRef,
    pendingImagesForOwner,
    setValue,
    setAtQuery,
    setHistoryMenuOpen,
    setAttachedImages,
    setAttachedFiles,
    consumeDocumentFiles,
    processImageFiles,
  } = ctx;

  return {
    insertIfEmpty(text: string) {
      const ta = textareaRef.current;
      const current = ta ? ta.value : value;
      if (current.trim()) return;
      valueRef.current = text;
      setValue(text);
      setAtQuery(null);
      requestAnimationFrame(() => {
        if (!ta) return;
        focusEditable(ta);
        resizeChatInputTextarea(ta);
      });
    },
    replaceMessage(message: UserMessage) {
      const ta = textareaRef.current;
      const current = ta ? ta.value : value;
      if (!canRestoreUserMessage(current, attachedImagesRef.current.length, pendingImageCountRef.current)) return;

      const body = getUserMessageText(message);
      if (attachedFilesRef.current.length) return;
      const restored = parseUserMessageAttachments(body);
      const restoredText = restored.cleanText;
      const restoredFiles: ChatDraftFile[] = restored.attachments.map(file => file.kind === "inline-text"
        ? {
          id: file.id, name: file.name, size: file.size ?? 0,
          type: file.type ?? "text/plain", kind: "inline-text", status: "ready",
          textContent: file.textContent ?? "", inlineLanguage: file.inlineLanguage ?? getLanguageForFilename(file.name),
        }
        : {
          id: file.id, name: file.name, size: file.size ?? 0,
          type: file.type ?? "application/octet-stream", kind: "upload", status: "uploaded",
          serverRelativePath: file.serverRelativePath,
        });
      attachedFilesRef.current = restoredFiles;
      setAttachedFiles(restoredFiles);
      const restoredImages = draftImagesToAttachedImages(getUserMessageDraftImages(message));
      if (draftKeyRef.current) setDraft(draftKeyRef.current, {
        value: restoredText,
        images: restoredImages.map(imageToDraftImage),
        ...(restoredFiles.length ? { files: restoredFiles } : {}),
      });
      valueRef.current = restoredText;
      attachedImagesRef.current = restoredImages;
      setValue(restoredText);
      setAtQuery(null);
      setHistoryMenuOpen(false);
      setAttachedImages((prev) => {
        prev.forEach(revokeImagePreview);
        return restoredImages;
      });
      requestAnimationFrame(() => {
        if (!ta) return;
        focusEditable(ta);
        resizeChatInputTextarea(ta);
      });
    },
    persistDraftNow() {
      const owner = draftKeyRef.current;
      if (!owner) return false;
      const files = attachedFilesRef.current;
      setDraft(owner, {
        value: valueRef.current,
        images: attachedImagesRef.current.map(imageToDraftImage),
        ...(files.length ? { files } : {}),
      });
      return persistStoredDraftNow(owner);
    },
    prependText(text: string) {
      if (!text.trim()) return;
      const ta = textareaRef.current;
      const current = ta ? ta.value : value;
      // Mirrors the TUI's queue restore: queued text first, then whatever
      // the user already typed, separated by a blank line.
      const combined = [text, current].filter((t) => t.trim()).join("\n\n");
      valueRef.current = combined;
      setValue(combined);
      setAtQuery(null);
      requestAnimationFrame(() => {
        if (!ta) return;
        focusEditable(ta);
        ta.setSelectionRange(combined.length, combined.length);
        resizeChatInputTextarea(ta);
      });
    },
    async migrateDraft(previousKey: string, nextKey: string) {
      if (draftKeyRef.current === nextKey) return true;
      if (!draftKeyRef.current && previousKey.startsWith("new:")) {
        draftKeyRef.current = previousKey;
      }
      if (draftKeyRef.current !== previousKey) return false;
      const snapshotImages = attachedImagesRef.current.map(imageToDraftImage);
      const snapshotFiles = attachedFilesRef.current;
      const before = JSON.stringify([valueRef.current, snapshotImages, snapshotFiles]);
      setDraft(previousKey, {
        value: valueRef.current,
        images: snapshotImages,
        ...(snapshotFiles.length ? { files: snapshotFiles } : {}),
      });
      const moved = await migrateIdentifiedDraft(previousKey, nextKey);
      if (!moved || draftKeyRef.current !== previousKey) return false;
      const liveImages = attachedImagesRef.current.map(imageToDraftImage);
      const liveFiles = attachedFilesRef.current;
      const changedWhileMoving = before !== JSON.stringify([valueRef.current, liveImages, liveFiles]);
      rekeyComposerHeight(previousKey, nextKey);
      for (const owner of pendingImageOwnersRef.current) if (owner.key === previousKey) owner.key = nextKey;
      draftKeyRef.current = nextKey;
      pendingImageCountRef.current = pendingImagesForOwner(nextKey);
      if (changedWhileMoving) {
        const baseHasContent = Boolean(moved.value || moved.images.length || moved.files?.length);
        const liveHasContent = Boolean(valueRef.current || liveImages.length || liveFiles.length);
        const merged = baseHasContent && liveHasContent
          ? mergeRestoredSubmissionDraft(moved.value, moved.images, valueRef.current, liveImages, moved.files, liveFiles)
          : baseHasContent
            ? moved
            : { value: valueRef.current, images: liveImages, ...(liveFiles.length ? { files: liveFiles } : {}) };
        setDraft(nextKey, merged);
        if (merged.value !== valueRef.current || merged.images.length !== liveImages.length || (merged.files?.length ?? 0) !== liveFiles.length) {
          const images = draftImagesToAttachedImages(merged.images);
          attachedImagesRef.current.forEach(revokeImagePreview);
          valueRef.current = merged.value;
          attachedImagesRef.current = images;
          attachedFilesRef.current = merged.files ?? [];
          setValue(merged.value);
          setAttachedImages(images);
          setAttachedFiles(merged.files ?? []);
        }
        return true;
      }
      const images = draftImagesToAttachedImages(moved.images);
      const nextFiles = moved.files?.length ? moved.files : snapshotFiles.filter((file) => file.kind === "inline-text" || typeof file.textContent === "string");
      attachedImagesRef.current.forEach(revokeImagePreview);
      valueRef.current = moved.value; attachedImagesRef.current = images; attachedFilesRef.current = nextFiles;
      setValue(moved.value); setAttachedImages(images); setAttachedFiles(nextFiles);
      return true;
    },
    rekeyDraft(previousKey: string, nextKey: string) {
      if (previousKey === nextKey) return;
      rekeyComposerHeight(previousKey, nextKey);
      for (const owner of pendingImageOwnersRef.current) if (owner.key === previousKey) owner.key = nextKey;
      pendingImageCountRef.current = pendingImagesForOwner(draftKeyRef.current === previousKey ? nextKey : draftKeyRef.current);
      if (draftKeyRef.current !== previousKey) {
        rekeyStoredDraft(previousKey, nextKey);
        return;
      }

      const currentDraft = {
        value: valueRef.current,
        images: attachedImagesRef.current.map(imageToDraftImage),
        ...(attachedFilesRef.current && attachedFilesRef.current.length > 0 ? { files: attachedFilesRef.current } : {}),
      };
      const moved = rekeyStoredDraft(previousKey, nextKey, currentDraft) ?? { value: "", images: [] };
      const unchanged = moved.value === currentDraft.value
        && moved.images.length === currentDraft.images.length
        && moved.images.every((image, index) => (
          image.data === currentDraft.images[index]?.data
          && image.mimeType === currentDraft.images[index]?.mimeType
        ))
        && (moved.files?.length ?? 0) === (currentDraft.files?.length ?? 0)
        && (moved.files ?? []).every((file, index) => {
          const currentFile = currentDraft.files?.[index];
          return file.id === currentFile?.id && file.status === currentFile?.status
            && file.serverRelativePath === currentFile?.serverRelativePath
            && file.textContent === currentFile?.textContent;
        });
      draftKeyRef.current = nextKey;
      if (unchanged) return;

      const movedImages = draftImagesToAttachedImages(moved.images);
      const movedFiles = moved.files ?? [];
      valueRef.current = moved.value;
      attachedImagesRef.current = movedImages;
      attachedFilesRef.current = movedFiles;
      setValue(moved.value);
      setAttachedImages((current) => {
        current.forEach(revokeImagePreview);
        return movedImages;
      });
      setAttachedFiles(movedFiles);
      setAtQuery(null);
      setHistoryMenuOpen(false);
    },
    async restoreIdentified(key: string, identity: import("@/lib/draft-recovery-transaction").RecoveryIdentity, draft: import("@/lib/draft-store").ChatDraft) {
      await draftHydrationPromiseRef.current;
      if (draftKeyRef.current !== key) return false;
      const before = JSON.stringify([valueRef.current, attachedImagesRef.current.map(imageToDraftImage), attachedFilesRef.current]);
      const restored = await recoverIdentifiedDraft(key, identity, draft);
      if (!restored || draftKeyRef.current !== key || before !== JSON.stringify([valueRef.current, attachedImagesRef.current.map(imageToDraftImage), attachedFilesRef.current])) return false;
      const images = draftImagesToAttachedImages(restored.images);
      valueRef.current = restored.value;
      attachedImagesRef.current.forEach(revokeImagePreview);
      attachedImagesRef.current = images;
      attachedFilesRef.current = restored.files ?? [];
      setValue(restored.value); setAttachedImages(images); setAttachedFiles(restored.files ?? []);
      setAtQuery(null); setHistoryMenuOpen(false);
      return true;
    },
    insertText(text: string) {
      const ta = textareaRef.current;
      if (!ta) {
        setValue((v) => v + (v ? " " : "") + text);
        return;
      }
      const start = ta.selectionStart ?? ta.value.length;
      const end = ta.selectionEnd ?? ta.value.length;
      const before = ta.value.slice(0, start);
      const after = ta.value.slice(end);
      const sep = before.length > 0 && !before.endsWith(" ") ? " " : "";
      const newVal = before + sep + text + after;
      valueRef.current = newVal;
      setValue(newVal);
      setAtQuery(null);
      requestAnimationFrame(() => {
        if (!ta) return;
        const pos = start + sep.length + text.length;
        ta.setSelectionRange(pos, pos);
        focusEditable(ta);
        resizeChatInputTextarea(ta);
      });
    },
    addImages(files: File[]) {
      consumeDocumentFiles(files);
    },
    addHistoryImage(file: File, signal?: AbortSignal) {
      return processImageFiles([file], signal);
    },
    appendAttachedImage(image: { data: string; mimeType: string; previewUrl?: string }) {
      const data = typeof image?.data === "string" ? image.data : "";
      const mimeType = typeof image?.mimeType === "string" ? image.mimeType : "";
      if (!data || !mimeType.startsWith("image/") || pendingImageCountRef.current > 0
        || attachedImagesRef.current.length >= MAX_ATTACHED_IMAGES
        || !isBase64ImageWithinLimits({ data, mimeType })) return false;
      const nextImage: AttachedImage = {
        data, mimeType,
        previewUrl: image.previewUrl || `data:${mimeType};base64,${data}`,
      };
      const next = [...attachedImagesRef.current, nextImage];
      attachedImagesRef.current = next;
      setAttachedImages(next);
      const owner = draftKeyRef.current;
      if (owner) setDraft(owner, {
        value: valueRef.current,
        images: next.map(imageToDraftImage),
        ...(attachedFilesRef.current.length ? { files: attachedFilesRef.current } : {}),
      });
      return true;
    },
  };
}
