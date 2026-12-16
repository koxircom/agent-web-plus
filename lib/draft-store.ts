import {
  isBase64ImageWithinLimits,
} from "./image-attachments";
import { setBoundedMapEntry } from "./bounded-cache.ts";
import { isEnhancementPluginEnabled } from "./enhancement-preferences-store";

export interface ChatDraftImage {
  data: string;
  mimeType: string;
}

export interface ChatDraftFile {
  id: string;
  name: string;
  size: number;
  type: string;
  kind?: "upload" | "inline-text";
  textContent?: string;
  inlineLanguage?: string;
  previewUrl?: string;
  serverRelativePath?: string;
  serverAbsPath?: string;
  status: "reading" | "uploading" | "ready" | "uploaded" | "error";
  error?: string;
}

import type { SessionReferenceTarget } from "./session-reference-target";

export interface ChatDraft {
  value: string;
  images: ChatDraftImage[];
  files?: ChatDraftFile[];
  references?: SessionReferenceTarget[];
}

/** In-memory original UI state for a submission known not to have been sent. */
export interface ComposerFileRecovery {
  text: string;
  files: ChatDraftFile[];
}

export type DraftExecutionEngine = "pi" | "codex" | "acp";

const drafts = new Map<string, ChatDraft>();
const MAX_IN_MEMORY_DRAFTS = 256;
const MAX_HYDRATED_SCOPED_DRAFT_OWNERS = 128;
const MAX_COMPLETED_DRAFT_MOVES = 256;
const DRAFT_STORAGE_PREFIX = "pi-enh-composer-draft-v3:";
const DRAFT_NEW_SCOPED_PREFIX = `${DRAFT_STORAGE_PREFIX}new-scoped:`;
const MAX_PERSISTED_DRAFTS = 10;
const MAX_PERSISTED_IMAGES = 10;
const NEW_DRAFT_MAX_AGE_MS = 7 * 86400 * 1000;
const knownPersistedDraftKeys = new Set<string>();
// Keep the original snapshot until rekey. Composer hydration immediately saves
// its value again; that save must not erase the fact that both keys originated
// from the same workspace-scoped draft.
const hydratedScopedDraftOwners = new Map<string, { ownerKey: string; lineageToken?: string; snapshot: ChatDraft }>();
const draftLineageTokens = new Map<string, string>();
const draftUpdatedAt = new Map<string, number>();
const recentlyRekeyedSources = new Set<string>();
const lastComposerOwnerByEngine = new Map<DraftExecutionEngine, string>();
const draftChangeListeners = new Set<() => void>();
let lineageTokenCounter = 0;
let draftMaintenanceCounter = 0;
const pendingPersistence = new Map<string, ReturnType<typeof setTimeout>>();

interface PersistedChatDraft extends ChatDraft {
  version: 3;
  ownerKey: string;
  updatedAt: number;
  lineageToken?: string;
}

function nextLineageToken(): string {
  lineageTokenCounter += 1;
  return `${Date.now().toString(36)}-${lineageTokenCounter}`;
}

function notifyDraftChangeListeners(): void {
  if (draftChangeListeners.size === 0) return;
  for (const listener of [...draftChangeListeners]) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors so draft persistence never fails.
    }
  }
}

export function subscribeDraftChanges(listener: () => void): () => void {
  draftChangeListeners.add(listener);
  return () => {
    draftChangeListeners.delete(listener);
  };
}

export function wasDraftRecentlyRekeyed(key: string): boolean {
  return recentlyRekeyedSources.has(key);
}

export function recordEngineComposerOwner(engine: DraftExecutionEngine, ownerKey: string): void {
  if (!ownerKey) return;
  lastComposerOwnerByEngine.set(engine, ownerKey);
}

function cloneDraft(draft: ChatDraft): ChatDraft {
  const result: ChatDraft = {
    value: draft.value,
    images: draft.images.map((image) => ({ ...image })),
  };
  if (draft.files) {
    result.files = draft.files.map((file) => ({ ...file }));
  }
  if (draft.references?.length) {
    result.references = draft.references.map((reference) => ({ ...reference }));
  }
  return result;
}

function isEmptyDraft(draft: ChatDraft): boolean {
  return !draft.value && draft.images.length === 0 && (!draft.files || draft.files.length === 0) && !draft.references?.length;
}

function sameDraft(left: ChatDraft | null, right: ChatDraft): boolean {
  if (!left || left.value !== right.value || left.images.length !== right.images.length) return false;
  if (left.images.some((image, i) => image.data !== right.images[i].data || image.mimeType !== right.images[i].mimeType)) return false;
  const lr = left.references ?? [], rr = right.references ?? [];
  if (lr.length !== rr.length || lr.some((r, i) => r.id !== rr[i].id)) return false;
  const a = left.files ?? [], b = right.files ?? [];
  if (a.length !== b.length) return false;
  return a.every((file, i) => {
    const other = b[i];
    const keys = new Set([...Object.keys(file), ...Object.keys(other)]);
    return [...keys].every((key) => file[key as keyof ChatDraftFile] === other[key as keyof ChatDraftFile]);
  });
}

function isNewSessionDraftOwnerKey(key: string): boolean {
  return key.startsWith("new:") || key.startsWith("parked-new:");
}

function getDraftEngineFromNewOwnerKey(key: string): DraftExecutionEngine | null {
  if (key.startsWith("new:engine:")) {
    const engine = key.slice("new:engine:".length).split(":")[0];
    if (engine === "pi" || engine === "codex" || engine === "acp") return engine;
  } else if (key.startsWith("parked-new:engine:")) {
    const engine = key.slice("parked-new:engine:".length);
    if (engine === "pi" || engine === "codex" || engine === "acp") return engine;
  }
  return null;
}

function getDraftCwdFromOwnerKey(key: string): string {
  const engineScope = getDraftEngineFromNewOwnerKey(key);
  if (engineScope) {
    return `engine:${engineScope}`;
  }
  if (key.startsWith("new:")) {
    // AppShell's refresh ID includes the cwd; the owner also appends it.
    // Decode that existing format without treating the ID's colon as a cwd.
    if (key.startsWith("new:initial:")) {
      const tail = key.slice("new:initial:".length);
      const middle = (tail.length - 1) / 2;
      if (Number.isInteger(middle) && tail[middle] === ":"
        && tail.slice(0, middle) === tail.slice(middle + 1)) {
        return tail.slice(0, middle);
      }
    }
    const parts = key.split(":");
    if (parts.length >= 3) return parts.slice(2).join(":");
    if (parts.length === 2) return parts[1];
  } else if (key.startsWith("parked-new:")) {
    return key.slice("parked-new:".length);
  }

  try {
    if (typeof window !== "undefined") {
      const cwd = new URLSearchParams(window.location.search).get("cwd");
      if (cwd) return cwd;
      const project = document.querySelector("[data-project-dir], .sidebar-project-name")
        ?.getAttribute("data-project-dir");
      if (project) return project;
    }
  } catch {
    // Storage remains keyed to the default workspace when browser context is unavailable.
  }
  return "default";
}

function draftStorageKey(key: string): string {
  return DRAFT_STORAGE_PREFIX + encodeURIComponent(key);
}

function scopedDraftStorageKey(cwd: string): string {
  return DRAFT_NEW_SCOPED_PREFIX + encodeURIComponent(cwd || "default");
}

function validPersistedDraft(value: unknown): value is PersistedChatDraft {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<PersistedChatDraft>;
  const filesValid = candidate.files === undefined || (
    Array.isArray(candidate.files) && candidate.files.every((file) => (
      file && typeof file.id === "string" && typeof file.name === "string" && typeof file.size === "number"
      && file.kind !== "inline-text" && typeof file.textContent !== "string"
      && typeof file.inlineLanguage !== "string" && typeof file.previewUrl !== "string"
    ))
  );
  const referencesValid = candidate.references === undefined || (
    Array.isArray(candidate.references) && candidate.references.every((ref) => (
      ref && typeof ref === "object" && !Array.isArray(ref)
      && typeof ref.id === "string" && ref.id.length > 0
      && typeof ref.title === "string"
      && (ref.cwd === undefined || typeof ref.cwd === "string")
      && (ref.modified === undefined || typeof ref.modified === "string")
    ))
  );
  return candidate.version === 3
    && typeof candidate.ownerKey === "string"
    && typeof candidate.value === "string"
    && Array.isArray(candidate.images)
    && candidate.images.length <= MAX_PERSISTED_IMAGES
    && candidate.images.every((image) => (
      image && typeof image.data === "string" && image.data.length > 0
      && typeof image.mimeType === "string" && image.mimeType.startsWith("image/")
    ))
    && filesValid
    && referencesValid;
}

function getLocalStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function isDraftPersistenceEnabled(): boolean {
  const storage = getLocalStorage();
  if (!storage) return false;
  return isEnhancementPluginEnabled("composer-draft-cache", (key) => storage.getItem(key));
}

function cancelDraftPersistence(key: string): void {
  const timer = pendingPersistence.get(key);
  if (timer !== undefined) clearTimeout(timer);
  pendingPersistence.delete(key);
}

/** Memory commits immediately. Merge durable writes so typing with attachments
 * does not encode large base64 payloads on every keystroke. Clear cancels the
 * pending owner synchronously; an old timer can never restore a sent draft. */
function queueDraftPersistence(key: string): boolean {
  cancelDraftPersistence(key);
  if (!isDraftPersistenceEnabled() || !getLocalStorage()) return false;
  const timer = setTimeout(() => {
    pendingPersistence.delete(key);
    const draft = drafts.get(key);
    if (draft) savePersistedDraft(key, draft);
  }, 150);
  // Node discovery tests should not be kept alive by a browser-only draft timer.
  (timer as unknown as { unref?: () => void }).unref?.();
  pendingPersistence.set(key, timer);
  return true;
}

export function flushDraftPersistence(): void {
  for (const key of [...pendingPersistence.keys()]) {
    cancelDraftPersistence(key);
    const draft = drafts.get(key);
    if (draft) savePersistedDraft(key, draft);
  }
}

/** A server recall backup can be released only after its draft is durable. */
export function persistDraftNow(key: string): boolean {
  cancelDraftPersistence(key);
  const draft = drafts.get(key);
  return Boolean(draft && savePersistedDraft(key, draft));
}

function readPersistedDraft(key: string, options?: { skipScopedFallback?: boolean }): ChatDraft | null {
  hydratedScopedDraftOwners.delete(key);
  const storage = getLocalStorage();
  if (!storage || !key || !isDraftPersistenceEnabled()) return null;

  try {
    const raw = storage.getItem(draftStorageKey(key));
    let exact: PersistedChatDraft | null = null;
    if (raw) {
      const persisted: unknown = JSON.parse(raw);
      if (validPersistedDraft(persisted) && persisted.ownerKey === key) {
        exact = persisted;
      }
    }

    if (!isNewSessionDraftOwnerKey(key) || options?.skipScopedFallback) return exact ? cloneDraft(exact) : null;
    const scopedRaw = storage.getItem(scopedDraftStorageKey(getDraftCwdFromOwnerKey(key)));
    if (!scopedRaw) return exact ? cloneDraft(exact) : null;
    const scoped: unknown = JSON.parse(scopedRaw);
    if (!validPersistedDraft(scoped)
      || !isNewSessionDraftOwnerKey(scoped.ownerKey)
      || getDraftCwdFromOwnerKey(scoped.ownerKey) !== getDraftCwdFromOwnerKey(key)) {
      return exact ? cloneDraft(exact) : null;
    }
    const isNonEmpty = Boolean(scoped.value || scoped.images.length || scoped.files?.length || scoped.references?.length);
    const isRecent = !scoped.updatedAt || Date.now() - scoped.updatedAt < NEW_DRAFT_MAX_AGE_MS;
    // A temporary new-session owner may be newer than the refresh owner's
    // previous value. Never resurrect that older exact draft ahead of it.
    const current = isNonEmpty && isRecent && (!exact || scoped.updatedAt > exact.updatedAt)
      ? scoped : exact;
    if (current?.lineageToken) {
      draftLineageTokens.set(key, current.lineageToken);
    }
    if (current === scoped) {
      setBoundedMapEntry(
        hydratedScopedDraftOwners,
        key,
        {
          ownerKey: scoped.ownerKey,
          ...(scoped.lineageToken ? { lineageToken: scoped.lineageToken } : {}),
          snapshot: cloneDraft(scoped),
        },
        MAX_HYDRATED_SCOPED_DRAFT_OWNERS,
      );
    }
    return current ? cloneDraft(current) : null;
  } catch {
    return null;
  }
}

function purgeEngineNewSessionDrafts(engine: DraftExecutionEngine, exceptKey?: string): void {
  const newPrefix = `new:engine:${engine}:`;
  const parkedKey = `parked-new:engine:${engine}`;
  for (const existingKey of [...drafts.keys()]) {
    if (existingKey === exceptKey) continue;
    if (existingKey === parkedKey || existingKey.startsWith(newPrefix)) {
      cancelDraftPersistence(existingKey);
      drafts.delete(existingKey);
      hydratedScopedDraftOwners.delete(existingKey);
      draftLineageTokens.delete(existingKey);
      draftUpdatedAt.delete(existingKey);
      recentlyRekeyedSources.delete(existingKey);
    }
  }
  const remembered = lastComposerOwnerByEngine.get(engine);
  if (remembered && (remembered === parkedKey || remembered.startsWith(newPrefix) || remembered === exceptKey)) {
    lastComposerOwnerByEngine.delete(engine);
  }
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(scopedDraftStorageKey(`engine:${engine}`));
    storage.removeItem(draftStorageKey(parkedKey));
    knownPersistedDraftKeys.delete(draftStorageKey(parkedKey));
    const encodedPrefix = DRAFT_STORAGE_PREFIX + encodeURIComponent(newPrefix);
    const toRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && k.startsWith(encodedPrefix)) toRemove.push(k);
    }
    for (const k of toRemove) {
      storage.removeItem(k);
      knownPersistedDraftKeys.delete(k);
    }
    // Also clean any legacy pre-1.48.13 cwd-scoped draft for the current URL cwd
    // so historical zombie images can never resurrect from older keys.
    if (typeof window !== "undefined") {
      const urlCwd = new URLSearchParams(window.location.search).get("cwd");
      if (urlCwd) {
        storage.removeItem(scopedDraftStorageKey(urlCwd));
      }
    }
  } catch {
    // Best-effort cleanup only.
  }
}

function removePersistedDraft(key: string, options?: { explicitClear?: boolean }): boolean {
  const storage = getLocalStorage();
  const engineScope = getDraftEngineFromNewOwnerKey(key);
  if (options?.explicitClear && engineScope) {
    purgeEngineNewSessionDrafts(engineScope, key);
  }
  if (!storage || !key) return false;
  try {
    storage.removeItem(draftStorageKey(key));
    knownPersistedDraftKeys.delete(draftStorageKey(key));
    if (isNewSessionDraftOwnerKey(key)) {
      const scopedKey = scopedDraftStorageKey(getDraftCwdFromOwnerKey(key));
      const scopedRaw = storage.getItem(scopedKey);
      if (scopedRaw) {
        try {
          const scoped: unknown = JSON.parse(scopedRaw);
          const hydratedOrigin = hydratedScopedDraftOwners.get(key);
          const keyLineage = draftLineageTokens.get(key);
          const matchesOwner = validPersistedDraft(scoped) && (
            scoped.ownerKey === key
            || (Boolean(options?.explicitClear) && Boolean(engineScope))
            || (Boolean(options?.explicitClear) && hydratedOrigin?.ownerKey === scoped.ownerKey)
            || (Boolean(options?.explicitClear) && Boolean(keyLineage && scoped.lineageToken && keyLineage === scoped.lineageToken))
          );
          if (matchesOwner) {
            storage.removeItem(scopedKey);
          }
        } catch {
          // Leave malformed shared workspace data untouched.
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

function savePersistedDraft(key: string, draft: ChatDraft): boolean {
  if (!key || typeof draft.value !== "string" || !isDraftPersistenceEnabled()) return false;
  if (isEmptyDraft(draft)) return removePersistedDraft(key);

  // Small text files are deliberately memory-only. Persist other draft fields,
  // but never serialize their contents or report a complete durable snapshot.
  const hasMemoryOnlyText = draft.files?.some((file) => (
    file.kind === "inline-text" || typeof file.textContent === "string"
  )) === true;
  const durableFiles = draft.files?.filter((file) => (
    file.kind !== "inline-text" && typeof file.textContent !== "string"
  )) ?? [];
  const durableReferences: SessionReferenceTarget[] = Array.isArray(draft.references)
    ? draft.references
        .filter((ref) => Boolean(ref) && typeof ref.id === "string" && ref.id.length > 0 && typeof ref.title === "string")
        .map((ref) => ({
          id: ref.id,
          title: ref.title,
          ...(typeof ref.cwd === "string" ? { cwd: ref.cwd } : {}),
          ...(typeof ref.modified === "string" ? { modified: ref.modified } : {}),
        }))
    : [];
  const durableDraft: ChatDraft = {
    value: draft.value,
    images: draft.images,
    ...(durableFiles.length ? { files: durableFiles } : {}),
    ...(durableReferences.length ? { references: durableReferences } : {}),
  };
  if (isEmptyDraft(durableDraft)) {
    removePersistedDraft(key);
    return !hasMemoryOnlyText;
  }

  // Keep the full in-memory composer state when more than ten images are
  // temporarily present, but do not leave an older durable snapshot behind.
  if (draft.images.length > MAX_PERSISTED_IMAGES || !draft.images.every((image) => (
    image && typeof image.data === "string" && image.data.length > 0
    && typeof image.mimeType === "string" && image.mimeType.startsWith("image/")
  ))) {
    removePersistedDraft(key);
    return false;
  }

  const storage = getLocalStorage();
  if (!storage) return false;
  try {
    const lineageToken = isNewSessionDraftOwnerKey(key)
      ? (draftLineageTokens.get(key) ?? nextLineageToken())
      : undefined;
    if (lineageToken) {
      draftLineageTokens.set(key, lineageToken);
    }
    const persisted: PersistedChatDraft = {
      version: 3,
      ownerKey: key,
      value: draft.value,
      images: draft.images.map(({ data, mimeType }) => ({ data, mimeType })),
      updatedAt: Date.now(),
      ...(lineageToken ? { lineageToken } : {}),
    };
    if (durableFiles.length) {
      persisted.files = durableFiles.map((file) => ({
        id: file.id,
        name: file.name,
        size: file.size,
        type: file.type,
        ...(file.serverRelativePath ? { serverRelativePath: file.serverRelativePath } : {}),
        ...(file.serverAbsPath ? { serverAbsPath: file.serverAbsPath } : {}),
        status: file.status,
        ...(file.error ? { error: file.error } : {}),
      }));
    }
    if (durableReferences.length) {
      persisted.references = durableReferences;
    }
    const storageKey = draftStorageKey(key);
    const serialized = JSON.stringify(persisted);
    storage.setItem(storageKey, serialized);
    if (isNewSessionDraftOwnerKey(key)) {
      storage.setItem(scopedDraftStorageKey(getDraftCwdFromOwnerKey(key)), serialized);
    }

    const isNewKey = !knownPersistedDraftKeys.has(storageKey);
    knownPersistedDraftKeys.add(storageKey);
    if (!isNewKey && ++draftMaintenanceCounter < 50) return true;
    draftMaintenanceCounter = 0;

    const persistedKeys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const candidate = storage.key(index);
      if (candidate?.startsWith(DRAFT_STORAGE_PREFIX) && !candidate.startsWith(DRAFT_NEW_SCOPED_PREFIX)) {
        persistedKeys.push(candidate);
      }
    }
    if (persistedKeys.length > MAX_PERSISTED_DRAFTS) {
      persistedKeys.sort((left, right) => {
        try {
          const leftDraft = JSON.parse(storage.getItem(left) || "null") as Partial<PersistedChatDraft>;
          const rightDraft = JSON.parse(storage.getItem(right) || "null") as Partial<PersistedChatDraft>;
          return (leftDraft.updatedAt || 0) - (rightDraft.updatedAt || 0);
        } catch {
          return 0;
        }
      });
      for (const oldKey of persistedKeys.slice(0, persistedKeys.length - MAX_PERSISTED_DRAFTS)) {
        if (oldKey !== storageKey) {
          storage.removeItem(oldKey);
          knownPersistedDraftKeys.delete(oldKey);
        }
      }
    }
    return !hasMemoryOnlyText;
  } catch {
    return false;
  }
}

export function getDraft(key: string): ChatDraft | null {
  const draft = drafts.get(key);
  if (draft) return cloneDraft(draft);
  const persisted = readPersistedDraft(key);
  if (!persisted) return null;
  const stored = cloneDraft(persisted);
  setBoundedMapEntry(drafts, key, stored, MAX_IN_MEMORY_DRAFTS);
  // Promote a workspace-scoped provisional draft to this page's current key so
  // subsequent native clear/rekey operations remove the exact durable owner.
  savePersistedDraft(key, stored);
  return cloneDraft(stored);
}

export function getDraftInMemory(key: string): ChatDraft | null {
  const draft = drafts.get(key);
  return draft ? cloneDraft(draft) : null;
}

function setDraftLegacy(key: string, draft: ChatDraft, options?: { explicitClear?: boolean }): boolean {
  const wasMoved = recentlyRekeyedSources.has(key);
  recentlyRekeyedSources.delete(key);
  if (isEmptyDraft(draft)) {
    const removed = removePersistedDraft(key, { explicitClear: (options?.explicitClear ?? true) && !wasMoved });
    cancelDraftPersistence(key);
    drafts.delete(key);
    draftUpdatedAt.delete(key);
    draftLineageTokens.delete(key);
    return removed;
  }
  if (isNewSessionDraftOwnerKey(key) && !draftLineageTokens.has(key)) {
    draftLineageTokens.set(key, nextLineageToken());
  }
  const engineScope = getDraftEngineFromNewOwnerKey(key);
  if (engineScope) {
    lastComposerOwnerByEngine.set(engineScope, key);
  }
  draftUpdatedAt.set(key, Date.now());
  const stored = cloneDraft(draft);
  setBoundedMapEntry(drafts, key, stored, MAX_IN_MEMORY_DRAFTS);
  return queueDraftPersistence(key);
}

function clearDraftLegacy(key: string, options?: { explicitClear?: boolean }): boolean {
  const removed = removePersistedDraft(key, options);
  hydratedScopedDraftOwners.delete(key);
  draftLineageTokens.delete(key);
  draftUpdatedAt.delete(key);
  cancelDraftPersistence(key);
  drafts.delete(key);
  return removed;
}

export function mergeRestoredSubmissionText(submitted: string, current: string): string {
  if (!submitted.trim()) return current;
  if (!current.trim()) return submitted;
  return `${submitted}\n\n${current}`;
}

export function mergeRestoredSubmissionDraft(
  submittedText: string,
  submittedImages: ChatDraftImage[] | undefined,
  currentText: string,
  currentImages: ChatDraftImage[],
  submittedFiles?: ChatDraftFile[],
  currentFiles?: ChatDraftFile[],
  submittedReferences?: SessionReferenceTarget[],
  currentReferences?: SessionReferenceTarget[],
): ChatDraft {
  const images = [...(submittedImages ?? []), ...currentImages]
    .filter(isBase64ImageWithinLimits)
    .map(({ data, mimeType }) => ({ data, mimeType }));
  const existingIds = new Set((currentFiles ?? []).map((file) => file.id));
  const files = [...(submittedFiles ?? []).filter((file) => !existingIds.has(file.id)), ...(currentFiles ?? [])];
  const existingRefIds = new Set((submittedReferences ?? []).map((ref) => ref.id));
  const references = [
    ...(submittedReferences ?? []),
    ...(currentReferences ?? []).filter((ref) => !existingRefIds.has(ref.id)),
  ];

  const result: ChatDraft = {
    value: mergeRestoredSubmissionText(submittedText, currentText),
    images,
  };
  if (files.length > 0) {
    result.files = files;
  }
  if (references.length > 0) {
    result.references = references;
  }
  return result;
}

export function restoreDraftSubmission(
  key: string,
  text: string,
  images?: ChatDraftImage[],
  files?: ChatDraftFile[],
): ChatDraft {
  const current = getDraft(key) ?? { value: "", images: [] };
  const restored = mergeRestoredSubmissionDraft(
    text,
    images,
    current.value,
    current.images,
    files,
    current.files,
    undefined,
    current.references,
  );
  setDraft(key, restored);
  return restored;
}

function mergeSameLineageImages(
  leftImages: ChatDraftImage[],
  rightImages: ChatDraftImage[],
  baseImages: ChatDraftImage[] | undefined,
): ChatDraftImage[] {
  const baseCounts = new Map<string, number>();
  for (const img of baseImages ?? []) {
    const k = `${img.mimeType}:${img.data}`;
    baseCounts.set(k, (baseCounts.get(k) ?? 0) + 1);
  }
  const rightExtras: ChatDraftImage[] = [];
  const consumedBase = new Map<string, number>();
  for (const img of rightImages) {
    const k = `${img.mimeType}:${img.data}`;
    const used = consumedBase.get(k) ?? 0;
    const baseAllowed = baseCounts.get(k) ?? 0;
    if (used < baseAllowed) {
      consumedBase.set(k, used + 1);
      continue;
    }
    rightExtras.push(img);
  }
  // If rightImages lost a base image or was identical, leftImages already holds the base copy
  // unless leftImages had zero images. Avoid duplicating base snapshots across rekeys.
  if (leftImages.length > 0 && rightExtras.length === 0 && rightImages.length === leftImages.length
    && leftImages.every((img, i) => img.data === rightImages[i].data && img.mimeType === rightImages[i].mimeType)) {
    return leftImages.map(({ data, mimeType }) => ({ data, mimeType }));
  }
  return [...leftImages, ...rightExtras]
    .filter(isBase64ImageWithinLimits)
    .map(({ data, mimeType }) => ({ data, mimeType }));
}

function rekeyDraftLegacy(
  previousKey: string,
  nextKey: string,
  currentDraft?: ChatDraft,
): ChatDraft | null {
  if (previousKey === nextKey) return currentDraft ? cloneDraft(currentDraft) : getDraft(nextKey);

  const storedPrevious = getDraft(previousKey);
  const previousToken = draftLineageTokens.get(previousKey);
  const previous = currentDraft && !isEmptyDraft(currentDraft)
    ? cloneDraft(currentDraft)
    : (storedPrevious ?? (currentDraft ? cloneDraft(currentDraft) : null));
  // getDraft can clear stale hydration metadata when the target was emptied;
  // retain the captured relationship so an explicit clear stays cleared.
  const priorAlias = hydratedScopedDraftOwners.get(nextKey);
  const sameNewSessionScope = isNewSessionDraftOwnerKey(previousKey)
    && isNewSessionDraftOwnerKey(nextKey)
    && getDraftCwdFromOwnerKey(previousKey) === getDraftCwdFromOwnerKey(nextKey);
  const next = sameNewSessionScope
    ? (drafts.get(nextKey) ? cloneDraft(drafts.get(nextKey)!) : readPersistedDraft(nextKey, { skipScopedFallback: true }))
    : getDraft(nextKey);
  const nextToken = draftLineageTokens.get(nextKey);
  const alias = hydratedScopedDraftOwners.get(nextKey) ?? priorAlias;
  const sharesPrevious = alias?.ownerKey === previousKey
    || Boolean(previousToken && alias?.lineageToken && previousToken === alias.lineageToken);
  const sharesSameOrigin = Boolean(previousToken && nextToken && previousToken === nextToken);
  clearDraftLegacy(previousKey, { explicitClear: false });
  if (previous && !isEmptyDraft(previous)) {
    recentlyRekeyedSources.add(previousKey);
  }
  const inheritedToken = nextToken ?? previousToken;
  if (inheritedToken) {
    draftLineageTokens.set(nextKey, inheritedToken);
  }
  if (sharesPrevious && sameDraft(previous, alias!.snapshot)) {
    // Target is the same original draft, possibly edited or cleared since
    // hydration. Do not prepend the original a second time.
    if (next) setDraftLegacy(nextKey, next);
    else clearDraftLegacy(nextKey);
    return next ? cloneDraft(next) : null;
  }
  if (!previous) return next;
  if (next && sharesSameOrigin) {
    if (sameDraft(previous, next) || (alias && sameDraft(previous, alias.snapshot))) {
      setDraftLegacy(nextKey, next);
      return cloneDraft(next);
    }
    if (alias && sameDraft(next, alias.snapshot)) {
      setDraftLegacy(nextKey, previous);
      return cloneDraft(previous);
    }
    const merged = mergeRestoredSubmissionDraft(
      next.value,
      next.images,
      previous.value,
      previous.images,
      next.files,
      previous.files,
      next.references,
      previous.references,
    );
    merged.images = mergeSameLineageImages(next.images, previous.images, alias?.snapshot.images ?? next.images);
    setDraftLegacy(nextKey, merged);
    return cloneDraft(merged);
  }

  const merged = next && !(sharesPrevious && sameDraft(next, alias!.snapshot))
    ? mergeRestoredSubmissionDraft(next.value, next.images, previous.value, previous.images, next.files, previous.files, next.references, previous.references)
    : previous;
  setDraftLegacy(nextKey, merged);
  return cloneDraft(merged);
}

// Identified rejected recovery is opt-in. Every legacy writer of an activated
// owner participates in this serial CAS chain; conflict keeps the original backup.
type RecoveryState = { revision: number; blocked: boolean; storageUnavailable?: boolean; chain: Promise<void> };
const recoveryOwners = new Map<string, RecoveryState>();
const draftMutations = new Map<string, number>();
function changed(key:string) {draftMutations.set(key,(draftMutations.get(key)??0)+1);}
function toDurableRecoveryDraft(draft: ChatDraft): ChatDraft {
  const value = typeof draft.value === "string" ? draft.value : "";
  const images = Array.isArray(draft.images)
    ? draft.images.filter(isBase64ImageWithinLimits).slice(0, MAX_PERSISTED_IMAGES).map(({ data, mimeType }) => ({ data, mimeType }))
    : [];
  const durableFiles = Array.isArray(draft.files)
    ? draft.files
        .filter((file) => (
          Boolean(file)
          && typeof file.id === "string" && file.id.trim().length > 0 && file.id.length <= 4096
          && typeof file.name === "string"
          && Number.isFinite(file.size)
          && file.kind !== "inline-text"
          && file.textContent === undefined
          && file.inlineLanguage === undefined
        ))
        .map((file) => {
          const clean: ChatDraftFile = {
            id: file.id,
            name: file.name,
            size: file.size,
            type: file.type,
            status: file.status,
          };
          if (file.kind !== undefined) clean.kind = file.kind;
          if (file.serverRelativePath !== undefined) clean.serverRelativePath = file.serverRelativePath;
          if (file.serverAbsPath !== undefined) clean.serverAbsPath = file.serverAbsPath;
          if (file.error !== undefined) clean.error = file.error;
          return clean;
        })
    : [];
  const durableReferences: SessionReferenceTarget[] = Array.isArray(draft.references)
    ? draft.references
        .filter((ref) => Boolean(ref) && typeof ref.id === "string" && ref.id.length > 0 && typeof ref.title === "string")
        .map((ref) => ({
          id: ref.id,
          title: ref.title,
          ...(typeof ref.cwd === "string" ? { cwd: ref.cwd } : {}),
          ...(typeof ref.modified === "string" ? { modified: ref.modified } : {}),
        }))
    : [];
  return {
    value,
    images,
    ...(durableFiles.length ? { files: durableFiles } : {}),
    ...(durableReferences.length ? { references: durableReferences } : {}),
  };
}
function mirrorChange(key:string,action:{type:"set";draft:ChatDraft}|{type:"clear"}) {
 const state=recoveryOwners.get(key);if(!state)return;
 const normalized = action.type === "set"
   ? { type: "set" as const, draft: toDurableRecoveryDraft(action.draft) }
   : { type: "clear" as const };
 const copy=structuredClone(normalized);
 state.chain=state.chain.then(async()=>{if(state.blocked)return;const api=await import("./draft-recovery-transaction");const result=await api.changeDraft(key,state.revision,copy);if(!result.ok){if(result.reason==="storage_unavailable")state.storageUnavailable=true;state.blocked=true;return;}state.revision=result.row.revision;}).catch(()=>{state.blocked=true;});
}
export function setDraft(key:string,draft:ChatDraft,options?:{explicitClear?:boolean}):boolean {const existing=getDraftInMemory(key);const hadContent=Boolean(existing&&!isEmptyDraft(existing));const didChange=!sameDraft(existing??{value:"",images:[]},draft);if(didChange)changed(key);const shouldExplicitClear=isEmptyDraft(draft)&&(options?.explicitClear??hadContent);const ok=setDraftLegacy(key,draft,{explicitClear:shouldExplicitClear});mirrorChange(key,{type:"set",draft});if(didChange||shouldExplicitClear)notifyDraftChangeListeners();return ok;}
export function clearDraft(key:string,options?:{explicitClear?:boolean}):boolean {const wasMoved=recentlyRekeyedSources.has(key);const existing=getDraftInMemory(key);const hadContent=Boolean(existing&&!isEmptyDraft(existing));if(hadContent)changed(key);recentlyRekeyedSources.delete(key);const explicitClear=!wasMoved&&(options?.explicitClear??true);const ok=clearDraftLegacy(key,{explicitClear});mirrorChange(key,{type:"clear"});if(hadContent||explicitClear)notifyDraftChangeListeners();return ok;}
export function rekeyDraft(previousKey:string,nextKey:string,currentDraft?:ChatDraft):ChatDraft|null {
 if(previousKey===nextKey)return rekeyDraftLegacy(previousKey,nextKey,currentDraft);
 const moved=completedDraftMoves.get(JSON.stringify([previousKey,nextKey]));
 if(moved && moved.previousMutation===(draftMutations.get(previousKey)??0) && moved.nextMutation===(draftMutations.get(nextKey)??0))return getDraft(nextKey);
 const previousState=recoveryOwners.get(previousKey),nextState=recoveryOwners.get(nextKey);
 changed(previousKey);changed(nextKey);
 const result=rekeyDraftLegacy(previousKey,nextKey,currentDraft);
 // A synchronous legacy caller cannot certify an asynchronous cross-owner move.
 // Fail closed until the explicit async migration API resolves both owners.
 if(previousState)previousState.blocked=true;if(nextState)nextState.blocked=true;
 notifyDraftChangeListeners();
 return result;
}

export function getLatestDraftForEngine(engine: DraftExecutionEngine): { ownerKey: string; draft: ChatDraft } | null {
  const newPrefix = `new:engine:${engine}:`;
  let bestNewKey: string | null = null;
  let bestNewUpdatedAt = -1;
  for (const [key, draft] of drafts.entries()) {
    if (!key.startsWith(newPrefix) || isEmptyDraft(draft)) continue;
    const updated = draftUpdatedAt.get(key) ?? 0;
    if (updated >= bestNewUpdatedAt) {
      bestNewUpdatedAt = updated;
      bestNewKey = key;
    }
  }
  if (bestNewKey) {
    const active = drafts.get(bestNewKey);
    if (active && !isEmptyDraft(active)) {
      return { ownerKey: bestNewKey, draft: cloneDraft(active) };
    }
  }
  const parkedKey = `parked-new:engine:${engine}`;
  const parked = getDraft(parkedKey);
  if (parked && !isEmptyDraft(parked)) {
    return { ownerKey: parkedKey, draft: cloneDraft(parked) };
  }
  const storage = getLocalStorage();
  if (storage && isDraftPersistenceEnabled()) {
    try {
      const scopedRaw = storage.getItem(scopedDraftStorageKey(`engine:${engine}`));
      if (scopedRaw) {
        const scoped: unknown = JSON.parse(scopedRaw);
        if (validPersistedDraft(scoped) && !isEmptyDraft(scoped)
          && (!scoped.updatedAt || Date.now() - scoped.updatedAt < NEW_DRAFT_MAX_AGE_MS)) {
          return { ownerKey: scoped.ownerKey, draft: cloneDraft(scoped) };
        }
      }
    } catch {
      // Ignore malformed scoped draft storage.
    }
  }
  const rememberedOwner = lastComposerOwnerByEngine.get(engine);
  if (rememberedOwner) {
    const rememberedDraft = getDraft(rememberedOwner);
    if (rememberedDraft && !isEmptyDraft(rememberedDraft)) {
      return { ownerKey: rememberedOwner, draft: cloneDraft(rememberedDraft) };
    }
  }
  return null;
}
export async function waitForDraftRecoveryWrites(key:string):Promise<boolean>{const state=recoveryOwners.get(key);if(!state)return false;await state.chain;return !state.blocked;}

async function activateRecoveryOwner(key:string):Promise<RecoveryState>{
 let state=recoveryOwners.get(key);
 if(!state){
  state={revision:0,blocked:false,chain:Promise.resolve()};recoveryOwners.set(key,state);
  const captured=state;
  const provisional=isNewSessionDraftOwnerKey(key);
  captured.chain=(async()=>{
   const api=await import("./draft-recovery-transaction");
   const maxAttempts=provisional?3:1;
   for(let attempt=0;attempt<maxAttempts;attempt++){
    const mutation=draftMutations.get(key)??0;
    const initial=toDurableRecoveryDraft(getDraft(key)??{value:"",images:[]});
    let row:Awaited<ReturnType<typeof api.readDraftRecord>>|null=null;
    try{
     row=await api.readDraftRecord(key);
    }catch(err){
     if(err instanceof Error && err.message==="invalid_or_aborted"){captured.blocked=true;return;}
     captured.storageUnavailable=true;captured.blocked=true;return;
    }
    if((draftMutations.get(key)??0)!==mutation){
     if(provisional && attempt+1<maxAttempts)continue;
     captured.blocked=true;return;
    }
    if(row){
     if(!sameDraft(initial,row.draft)){
      // An empty legacy cache is not authoritative over a committed recovery.
      // Only untouched pages may hydrate; a user edit or nonempty disagreement fails closed,
      // unless this is a reused provisional new-session key without committed operations.
      if(mutation===0 && isEmptyDraft(initial) && row.operations.length>0){
       setDraftLegacy(key,row.draft);
       if(!isEmptyDraft(row.draft)&&isDraftPersistenceEnabled()){persistDraftNow(key);}
      }else if(provisional && row.operations.length===0){
       const synced=await api.changeDraft(key,row.revision,{type:"set",draft:initial});
       if(!synced.ok){
        if(synced.reason==="revision_conflict"&&attempt+1<maxAttempts)continue;
        if(synced.reason==="storage_unavailable")captured.storageUnavailable=true;
        captured.blocked=true;return;
       }
       captured.revision=synced.row.revision;
       if((draftMutations.get(key)??0)!==mutation&&attempt+1<maxAttempts)continue;
       return;
      }else{
       captured.blocked=true;return;
      }
     }
     captured.revision=row.revision;return;
    }else{
     const seeded=await api.changeDraft(key,0,{type:"set",draft:initial});
     if(!seeded.ok){
      if(provisional && seeded.reason==="revision_conflict"&&attempt+1<maxAttempts)continue;
      if(seeded.reason==="storage_unavailable")captured.storageUnavailable=true;
      captured.blocked=true;return;
     }
     captured.revision=seeded.row.revision;
     if(provisional && (draftMutations.get(key)??0)!==mutation&&attempt+1<maxAttempts)continue;
     return;
    }
   }
   captured.blocked=true;
  })().catch(()=>{captured.blocked=true;});
 }
 await state.chain; return state;
}
export async function hydrateCommittedRecoveryDraft(key:string):Promise<ChatDraft|null>{
 if(!key || key.startsWith("new:") || key.startsWith("parked-new:"))return null;
 const mutation=draftMutations.get(key)??0;
 const api=await import("./draft-recovery-transaction");const row=await api.readDraftRecord(key).catch(()=>null);
 if(!row?.operations.length || (draftMutations.get(key)??0)!==mutation)return null;
 const state=await activateRecoveryOwner(key);if(state.blocked)return null;
 return cloneDraft(getDraft(key)??row.draft);
}
const completedDraftMoves = new Map<string, { previousMutation:number; nextMutation:number }>();
export async function migrateIdentifiedDraft(previousKey:string,nextKey:string):Promise<ChatDraft|null>{
 if(!previousKey || !nextKey || previousKey===nextKey || isNewSessionDraftOwnerKey(nextKey))return null;
 const provisional=isNewSessionDraftOwnerKey(previousKey);
 const prevSnapshot=getDraft(previousKey);
 const memoryOnlyFiles=prevSnapshot?.files?.filter((file)=>file.kind==="inline-text"||typeof file.textContent==="string")??[];
 const prevReferences=prevSnapshot?.references??[];
 if(provisional && recoveryOwners.get(previousKey)?.blocked){recoveryOwners.delete(previousKey);}
 let previous=await activateRecoveryOwner(previousKey),next=await activateRecoveryOwner(nextKey);
 await Promise.all([previous.chain,next.chain]);
 const fallbackMove=()=>{
  const fallback=rekeyDraftLegacy(previousKey,nextKey)??{value:"",images:[]};
  setBoundedMapEntry(completedDraftMoves,JSON.stringify([previousKey,nextKey]),{previousMutation:draftMutations.get(previousKey)??0,nextMutation:draftMutations.get(nextKey)??0},MAX_COMPLETED_DRAFT_MOVES);
  return cloneDraft(fallback);
 };
 if(provisional && (previous.storageUnavailable||next.storageUnavailable))return fallbackMove();
 if(previous.blocked||next.blocked)return null;
 let a=draftMutations.get(previousKey)??0,b=draftMutations.get(nextKey)??0;
 const api=await import("./draft-recovery-transaction");
 let result=await api.moveDraft(previousKey,nextKey,previous.revision,next.revision);
 if(!result.ok && result.reason==="revision_conflict" && provisional){
  recoveryOwners.delete(previousKey);
  recoveryOwners.delete(nextKey);
  previous=await activateRecoveryOwner(previousKey);
  next=await activateRecoveryOwner(nextKey);
  await Promise.all([previous.chain,next.chain]);
  if(previous.storageUnavailable||next.storageUnavailable)return fallbackMove();
  if(!previous.blocked && !next.blocked){
   a=draftMutations.get(previousKey)??0;b=draftMutations.get(nextKey)??0;
   result=await api.moveDraft(previousKey,nextKey,previous.revision,next.revision);
  }
 }
 if(!result.ok){
  if(provisional && result.reason==="storage_unavailable")return fallbackMove();
  previous.blocked=true;next.blocked=true;return null;
 }
 previous.revision++;next.revision=result.row.revision;
 const livePrevChanged=(draftMutations.get(previousKey)??0)!==a;
 const liveNextChanged=(draftMutations.get(nextKey)??0)!==b;
 let finalDraft:ChatDraft=cloneDraft(result.row.draft);
 const latestPrev=livePrevChanged?getDraft(previousKey):null;
 const latestNext=liveNextChanged?getDraft(nextKey):null;
 clearDraftLegacy(previousKey);
 if(latestPrev && !isEmptyDraft(latestPrev)){
  finalDraft=mergeRestoredSubmissionDraft(finalDraft.value,finalDraft.images,latestPrev.value,latestPrev.images,finalDraft.files,latestPrev.files,finalDraft.references,latestPrev.references);
 }
 if(latestNext && !isEmptyDraft(latestNext)){
  finalDraft=mergeRestoredSubmissionDraft(finalDraft.value,finalDraft.images,latestNext.value,latestNext.images,finalDraft.files,latestNext.files,finalDraft.references,latestNext.references);
 }
 if(memoryOnlyFiles.length){
  const existingIds=new Set((finalDraft.files??[]).map((file)=>file.id));
  finalDraft={...finalDraft,files:[...(finalDraft.files??[]),...memoryOnlyFiles.filter((file)=>!existingIds.has(file.id))]};
 }
 if(prevReferences.length){
  const existingRefs=new Set((finalDraft.references??[]).map((ref)=>ref.id));
  finalDraft={...finalDraft,references:[...(finalDraft.references??[]),...prevReferences.filter((ref)=>!existingRefs.has(ref.id))]};
 }
 if(livePrevChanged||liveNextChanged){
  setDraft(nextKey,finalDraft);
 }else{
  setDraftLegacy(nextKey,finalDraft);
  if(!isEmptyDraft(finalDraft)&&isDraftPersistenceEnabled()){persistDraftNow(nextKey);}
 }
 setBoundedMapEntry(completedDraftMoves,JSON.stringify([previousKey,nextKey]),{previousMutation:draftMutations.get(previousKey)??0,nextMutation:draftMutations.get(nextKey)??0},MAX_COMPLETED_DRAFT_MOVES);
 return cloneDraft(finalDraft);
}

export async function recoverIdentifiedDraft(key:string,identity:import("./draft-recovery-transaction").RecoveryIdentity,draft:ChatDraft):Promise<ChatDraft|null>{
 // Receipt recovery is only ever the actual owning session, never workspace alias.
 if(!identity || identity.session!==key || key.startsWith("new:") || key.startsWith("parked-new:"))return null;
 const original=toDurableRecoveryDraft(draft),binding=structuredClone(identity);
 const state=await activateRecoveryOwner(key);
 const owner=state;let recovered:ChatDraft|null=null;
 owner.chain=owner.chain.then(async()=>{if(owner.blocked)return;const mutation=draftMutations.get(key)??0;const api=await import("./draft-recovery-transaction");const result=await api.changeDraft(key,owner.revision,{type:"recover",identity:binding,draft:original});
  if(!result.ok){if(result.reason==="storage_unavailable")owner.storageUnavailable=true;owner.blocked=true;return;}
  owner.revision=result.row.revision;
  if((draftMutations.get(key)??0)!==mutation){owner.blocked=true;return;}
  // Commit/readback happened before presentation. Do not replay on uncertain result.
  setDraftLegacy(key,result.row.draft);if(!isEmptyDraft(result.row.draft)&&isDraftPersistenceEnabled()){persistDraftNow(key);}
  recovered=cloneDraft(result.row.draft);
 }).catch(()=>{owner.blocked=true;});
 await owner.chain;return recovered;
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushDraftPersistence);
  window.addEventListener("beforeunload", flushDraftPersistence);
  (window as Window & {
    __PI_NATIVE_DRAFT_STORE__?: {
      version: 1;
      get: typeof getDraft;
      set: typeof setDraft;
      clear: typeof clearDraft;
      flush: typeof flushDraftPersistence;
      persistNow: typeof persistDraftNow;
    };
  }).__PI_NATIVE_DRAFT_STORE__ = {
    version: 1,
    get: getDraft,
    set: setDraft,
    clear: clearDraft,
    flush: flushDraftPersistence,
    persistNow: persistDraftNow,
  };
}
