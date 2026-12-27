"use client";

import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import type { UserMessage } from "@/lib/types";
import type { ChatDraft, ChatDraftFile } from "@/lib/draft-store";
import type { SessionReferenceTarget } from "@/lib/session-reference-target";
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
import { focusComposerWithCaret, focusEditable } from "@/hooks/useIsMobile";
import { rekeyComposerHeight } from "@/hooks/useComposerLayoutPreferences";
import type {
  AttachedImage,
  ChatInputHandle,
  NativeComposerContextApi,
  PendingImageOwnerEntry,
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
  attachedReferencesRef: MutableRefObject<SessionReferenceTarget[]>;
  buildCurrentDraft: (overrides?: Partial<ChatDraft>) => ChatDraft;
  pendingImageCountRef: MutableRefObject<number>;
  draftHydrationPromiseRef: MutableRefObject<Promise<void>>;
  pendingImageOwnersRef: MutableRefObject<Set<PendingImageOwnerEntry>>;
  pendingImagesForOwner: (key: string | undefined) => number;
  setValue: Dispatch<SetStateAction<string>>;
  setAtQuery: (v: null) => void;
  setHistoryMenuOpen: Dispatch<SetStateAction<boolean>>;
  setAttachedImages: Dispatch<SetStateAction<AttachedImage[]>>;
  setAttachedFiles: Dispatch<SetStateAction<ChatDraftFile[]>>;
  setAttachedReferences: Dispatch<SetStateAction<SessionReferenceTarget[]>>;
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
    attachedReferencesRef,
    buildCurrentDraft,
    pendingImageCountRef,
    draftHydrationPromiseRef,
    pendingImageOwnersRef,
    pendingImagesForOwner,
    setValue,
    setAtQuery,
    setHistoryMenuOpen,
    setAttachedImages,
    setAttachedFiles,
    setAttachedReferences,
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
      if (draftKeyRef.current) setDraft(draftKeyRef.current, buildCurrentDraft({
        value: restoredText,
        images: restoredImages.map(imageToDraftImage),
        files: restoredFiles,
      }));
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
      setDraft(owner, buildCurrentDraft());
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
      const snapshotReferences = attachedReferencesRef.current;
      const before = JSON.stringify([valueRef.current, snapshotImages, snapshotFiles, snapshotReferences]);
      setDraft(previousKey, buildCurrentDraft({
        images: snapshotImages,
        files: snapshotFiles,
        references: snapshotReferences,
      }));
      const moved = await migrateIdentifiedDraft(previousKey, nextKey);
      if (!moved || draftKeyRef.current !== previousKey) return false;
      const liveImages = attachedImagesRef.current.map(imageToDraftImage);
      const liveFiles = attachedFilesRef.current;
      const liveReferences = attachedReferencesRef.current;
      const changedWhileMoving = before !== JSON.stringify([valueRef.current, liveImages, liveFiles, liveReferences]);
      rekeyComposerHeight(previousKey, nextKey);
      for (const owner of pendingImageOwnersRef.current) if (owner.key === previousKey) owner.key = nextKey;
      draftKeyRef.current = nextKey;
      pendingImageCountRef.current = pendingImagesForOwner(nextKey);
      if (changedWhileMoving) {
        const baseHasContent = Boolean(moved.value || moved.images.length || moved.files?.length || moved.references?.length);
        const liveHasContent = Boolean(valueRef.current || liveImages.length || liveFiles.length || liveReferences.length);
        const merged = baseHasContent && liveHasContent
          ? mergeRestoredSubmissionDraft(moved.value, moved.images, valueRef.current, liveImages, moved.files, liveFiles, moved.references, liveReferences)
          : baseHasContent
            ? moved
            : buildCurrentDraft({ images: liveImages, files: liveFiles, references: liveReferences });
        setDraft(nextKey, merged);
        const movedRefs = merged.references ?? [];
        const refsChanged = movedRefs.length !== liveReferences.length || movedRefs.some((r, i) => r.id !== liveReferences[i]?.id);
        if (merged.value !== valueRef.current || merged.images.length !== liveImages.length || (merged.files?.length ?? 0) !== liveFiles.length || refsChanged) {
          const images = draftImagesToAttachedImages(merged.images);
          attachedImagesRef.current.forEach(revokeImagePreview);
          valueRef.current = merged.value;
          attachedImagesRef.current = images;
          attachedFilesRef.current = merged.files ?? [];
          attachedReferencesRef.current = movedRefs;
          setValue(merged.value);
          setAttachedImages(images);
          setAttachedFiles(merged.files ?? []);
          setAttachedReferences(movedRefs);
        }
        return true;
      }
      const images = draftImagesToAttachedImages(moved.images);
      const nextFiles = moved.files?.length ? moved.files : snapshotFiles.filter((file) => file.kind === "inline-text" || typeof file.textContent === "string");
      const nextReferences = moved.references?.length ? moved.references : snapshotReferences;
      attachedImagesRef.current.forEach(revokeImagePreview);
      valueRef.current = moved.value; attachedImagesRef.current = images; attachedFilesRef.current = nextFiles; attachedReferencesRef.current = nextReferences;
      setValue(moved.value); setAttachedImages(images); setAttachedFiles(nextFiles); setAttachedReferences(nextReferences);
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

      const currentDraft = buildCurrentDraft();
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
        })
        && (moved.references?.length ?? 0) === (currentDraft.references?.length ?? 0)
        && (moved.references ?? []).every((ref, index) => ref.id === currentDraft.references?.[index]?.id);
      draftKeyRef.current = nextKey;
      if (unchanged) return;

      const movedImages = draftImagesToAttachedImages(moved.images);
      const movedFiles = moved.files ?? [];
      const movedReferences = moved.references ?? [];
      valueRef.current = moved.value;
      attachedImagesRef.current = movedImages;
      attachedFilesRef.current = movedFiles;
      attachedReferencesRef.current = movedReferences;
      setValue(moved.value);
      setAttachedImages((current) => {
        current.forEach(revokeImagePreview);
        return movedImages;
      });
      setAttachedFiles(movedFiles);
      setAttachedReferences(movedReferences);
      setAtQuery(null);
      setHistoryMenuOpen(false);
    },
    async restoreIdentified(key: string, identity: import("@/lib/draft-recovery-transaction").RecoveryIdentity, draft: import("@/lib/draft-store").ChatDraft) {
      await draftHydrationPromiseRef.current;
      if (draftKeyRef.current !== key) return false;
      const before = JSON.stringify([valueRef.current, attachedImagesRef.current.map(imageToDraftImage), attachedFilesRef.current, attachedReferencesRef.current]);
      const restored = await recoverIdentifiedDraft(key, identity, draft);
      if (!restored || draftKeyRef.current !== key || before !== JSON.stringify([valueRef.current, attachedImagesRef.current.map(imageToDraftImage), attachedFilesRef.current, attachedReferencesRef.current])) return false;
      const images = draftImagesToAttachedImages(restored.images);
      const references = restored.references ?? [];
      valueRef.current = restored.value;
      attachedImagesRef.current.forEach(revokeImagePreview);
      attachedImagesRef.current = images;
      attachedFilesRef.current = restored.files ?? [];
      attachedReferencesRef.current = references;
      setValue(restored.value); setAttachedImages(images); setAttachedFiles(restored.files ?? []); setAttachedReferences(references);
      setAtQuery(null); setHistoryMenuOpen(false);
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          const ta = textareaRef.current;
          if (!ta || !ta.isConnected) return;
          if (focusComposerWithCaret(ta, { caret: "end" })) {
            resizeChatInputTextarea(ta);
          }
        });
      }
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
      focusComposerWithCaret(ta);
      requestAnimationFrame(() => {
        if (!ta || !ta.isConnected) return;
        const pos = start + sep.length + text.length;
        if (focusComposerWithCaret(ta)) {
          try { ta.setSelectionRange(pos, pos); } catch { /* 保持默认光标位置 */ }
        } else {
          try { ta.setSelectionRange(pos, pos); } catch { /* 移动端不弹键盘但同步插入选区 */ }
        }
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
      if (owner) setDraft(owner, buildCurrentDraft({ images: next.map(imageToDraftImage) }));
      return true;
    },
    mergeExternalDraft(draft: ChatDraft) {
      if (!draft) return false;
      const incomingText = typeof draft.value === "string" ? draft.value : "";
      const currentText = valueRef.current;
      const shouldAppendText = Boolean(
        incomingText
        && currentText !== incomingText
        && !currentText.endsWith(`\n\n${incomingText}`),
      );
      const nextValue = !currentText.trim()
        ? incomingText
        : shouldAppendText
          ? `${currentText}\n\n${incomingText}`
          : currentText;

      const currentImages = attachedImagesRef.current;
      const existingImageKeys = new Set(currentImages.map((img) => `${img.mimeType}:${img.data}`));
      const availableSlots = Math.max(0, MAX_ATTACHED_IMAGES - currentImages.length);
      const incomingImages: AttachedImage[] = [];
      for (const img of draft.images ?? []) {
        if (incomingImages.length >= availableSlots) break;
        if (!isBase64ImageWithinLimits(img)) continue;
        const key = `${img.mimeType}:${img.data}`;
        if (existingImageKeys.has(key)) continue;
        existingImageKeys.add(key);
        incomingImages.push(...draftImagesToAttachedImages([img]));
      }
      const nextImages = incomingImages.length > 0 ? [...currentImages, ...incomingImages] : currentImages;

      const currentFiles = attachedFilesRef.current;
      const existingFileIds = new Set(currentFiles.map((f) => f.id));
      const incomingFiles = (draft.files ?? [])
        .filter((f) => Boolean(f?.id) && !existingFileIds.has(f.id))
        .map((f) => ({ ...f }));
      const nextFiles = incomingFiles.length > 0 ? [...currentFiles, ...incomingFiles] : currentFiles;

      const currentReferences = attachedReferencesRef.current;
      const existingRefIds = new Set(currentReferences.map((r) => r.id));
      const incomingReferences = (draft.references ?? [])
        .filter((r) => Boolean(r?.id) && !existingRefIds.has(r.id))
        .map((r) => ({ ...r }));
      const nextReferences = incomingReferences.length > 0
        ? [...currentReferences, ...incomingReferences]
        : currentReferences;

      const changed = nextValue !== currentText
        || nextImages !== currentImages
        || nextFiles !== currentFiles
        || nextReferences !== currentReferences;
      if (!changed) return false;

      valueRef.current = nextValue;
      attachedImagesRef.current = nextImages;
      attachedFilesRef.current = nextFiles;
      attachedReferencesRef.current = nextReferences;
      setValue(nextValue);
      setAttachedImages(nextImages);
      setAttachedFiles(nextFiles);
      setAttachedReferences(nextReferences);
      setAtQuery(null);
      setHistoryMenuOpen(false);
      const owner = draftKeyRef.current;
      if (owner) {
        setDraft(owner, buildCurrentDraft({
          value: nextValue,
          images: nextImages.map(imageToDraftImage),
          files: nextFiles,
          references: nextReferences,
        }));
      }
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          const ta = textareaRef.current;
          if (!ta) return;
          focusEditable(ta, { preventScroll: true });
          try { ta.setSelectionRange(nextValue.length, nextValue.length); } catch {}
          resizeChatInputTextarea(ta);
        });
      }
      return true;
    },
  };
}
