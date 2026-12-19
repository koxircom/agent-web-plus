import { createHash } from "crypto";
import { convertToPng, formatDimensionNote, resizeImage } from "@earendil-works/pi-coding-agent";
import { resolveSessionPath, getSessionFileFingerprint } from "@/lib/session-reader";
import { readPiDeliverySnapshot } from "@/lib/pi-delivery-proof-snapshot";
import { getRpcSession } from "@/lib/rpc-manager";
import { selectSessionReadRuntime } from "@/lib/session-read-source";
import { getPromptEntryIds, matchesCommittedPromptOriginal } from "@/lib/prompt-delivery";
import { userMessageKey } from "@/lib/prompt-recovery";
import type { AgentMessage } from "@/lib/types";

type Entry = { id?: string; type?: string; message?: unknown };
type Snapshot = { sessionId?: string; entries: Entry[]; branch: Entry[] };
type RuntimeSnapshot = { token: object; branch: Entry[] };
type PromptImage = { data: string; mimeType: string };
type ResizeBounds = { maxWidth: number; maxHeight: number };
type NormalizedImageResult = { data: string; mimeType: string; hints: string[]; changed: boolean };

const MAX_NORMALIZED_IMAGE_CACHE = 32;
const normalizedImageCache = new Map<string, NormalizedImageResult>();

export interface PiDeliveryProofSource {
  matches(sid: string, rid: string, original: Record<string, unknown>): boolean;
  mapping(sid: string): Record<string, string>;
  resolve(sid: string): Promise<string | null>;
  fingerprint(path: string): string | null;
  read(path: string): Snapshot;
  runtime(sid: string): RuntimeSnapshot | null;
}

const source: PiDeliveryProofSource = {
  matches: matchesCommittedPromptOriginal,
  mapping: getPromptEntryIds,
  resolve: resolveSessionPath,
  fingerprint: getSessionFileFingerprint,
  read(path) {
    return readPiDeliverySnapshot(path);
  },
  runtime(sid) {
    const rpc = selectSessionReadRuntime(getRpcSession(sid));
    return rpc ? { token: rpc, branch: rpc.inner.sessionManager.getBranch() as Entry[] } : null;
  },
};

function exactUser(entry: Entry, entryId: string, expected: string): boolean {
  if (entry.id !== entryId || entry.type !== "message" || !entry.message || typeof entry.message !== "object") return false;
  const message = entry.message as AgentMessage;
  if (message.role !== "user") return false;
  const content = message.content;
  if (typeof content !== "string" && (!Array.isArray(content) || content.some(block => !block || (block.type !== "text" && block.type !== "image")))) return false;
  return userMessageKey(message) === expected;
}

function normalizeSupportedImageMimeType(mimeType: string): { base: string; supported: string | null } {
  const base = (mimeType.split(";")[0]?.trim() || mimeType).toLowerCase();
  if (base === "image/jpg" || base === "image/jpeg") return { base, supported: "image/jpeg" };
  if (base === "image/png" || base === "image/gif" || base === "image/webp") return { base, supported: base };
  return { base, supported: null };
}

async function normalizePromptImage(image: PromptImage, bounds?: ResizeBounds): Promise<NormalizedImageResult | null> {
  const optsKey = bounds ? `${bounds.maxWidth}x${bounds.maxHeight}` : "default";
  const cacheKey = createHash("sha256").update(image.mimeType).update("\0").update(image.data).update("\0").update(optsKey).digest("hex");
  const cached = normalizedImageCache.get(cacheKey);
  if (cached) {
    normalizedImageCache.delete(cacheKey);
    normalizedImageCache.set(cacheKey, cached);
    return cached;
  }
  const { base, supported } = normalizeSupportedImageMimeType(image.mimeType);
  let activeData = image.data;
  let activeMime = supported;
  let convertedFrom: string | undefined;
  if (!activeMime) {
    const converted = await convertToPng(image.data, base);
    if (!converted) return null;
    activeData = converted.data;
    activeMime = converted.mimeType;
    convertedFrom = base;
  }
  const resized = await resizeImage(Buffer.from(activeData, "base64"), activeMime, bounds);
  if (!resized) return null;
  const hints: string[] = [];
  if (convertedFrom && convertedFrom !== resized.mimeType) {
    hints.push(`[Image converted from ${convertedFrom} to ${resized.mimeType}.]`);
  }
  const dimensionNote = formatDimensionNote(resized);
  if (dimensionNote) hints.push(dimensionNote);
  const changed = Boolean(convertedFrom) || resized.wasResized || resized.mimeType !== image.mimeType || resized.data !== image.data || hints.length > 0;
  const result: NormalizedImageResult = { data: resized.data, mimeType: resized.mimeType, hints, changed };
  if (normalizedImageCache.size >= MAX_NORMALIZED_IMAGE_CACHE) {
    const oldest = normalizedImageCache.keys().next().value;
    if (oldest !== undefined) normalizedImageCache.delete(oldest);
  }
  normalizedImageCache.set(cacheKey, result);
  return result;
}

async function buildSdkNormalizedExpectedKey(message: string, images: readonly PromptImage[], bounds?: ResizeBounds): Promise<string | null> {
  const normalizedImages: Array<{ type: "image"; data: string; mimeType: string }> = [];
  const hints: string[] = [];
  let changed = false;
  for (const image of images) {
    const normalized = await normalizePromptImage(image, bounds);
    if (!normalized) return null;
    normalizedImages.push({ type: "image", data: normalized.data, mimeType: normalized.mimeType });
    if (normalized.hints.length > 0) hints.push(...normalized.hints);
    if (normalized.changed) changed = true;
  }
  if (!changed) return null;
  const text = hints.length > 0 ? `${message}\n\n${hints.join("\n")}` : message;
  return userMessageKey({ role: "user", content: [{ type: "text", text }, ...normalizedImages] } as AgentMessage);
}

function extractDisplayedMaxDimension(entry: Entry): number | null {
  const message = entry.message as AgentMessage | undefined;
  if (!message || message.role !== "user" || !Array.isArray(message.content)) return null;
  for (const block of message.content) {
    if (!block || block.type !== "text" || typeof block.text !== "string") continue;
    const match = block.text.match(/\[Image: original \d+x\d+, displayed at (\d+)x(\d+)\./);
    if (!match) continue;
    const dim = Math.max(Number(match[1]), Number(match[2]));
    if (Number.isFinite(dim) && dim > 0 && dim <= 4096) return dim;
  }
  return null;
}

/** Proof only changes client admission accounting: it never deletes or dispatches. */
export async function verifyPiPersistedOriginal(
  sid: string, rid: string, original: Record<string, unknown>, access: PiDeliveryProofSource = source,
): Promise<boolean> {
  if (!sid || sid.startsWith("codex:") || !rid || typeof original.message !== "string"
    || (original.images !== undefined && (!Array.isArray(original.images) || original.images.some(image =>
      !image || typeof image !== "object" || typeof image.data !== "string" || typeof image.mimeType !== "string")))) return false;
  try {
    if (!access.matches(sid, rid, original)) return false;
    const mapping = access.mapping(sid), entryId = mapping[rid];
    if (!entryId || Object.values(mapping).filter(value => value === entryId).length !== 1) return false;
    const path = await access.resolve(sid);
    if (!path) return false;
    const before = access.fingerprint(path);
    if (!before) return false;
    const runtime = access.runtime(sid), snapshot = access.read(path);
    if (snapshot.sessionId !== undefined && snapshot.sessionId !== sid) return false;
    const images: PromptImage[] = Array.isArray(original.images) ? (original.images as PromptImage[]) : [];
    let expected = userMessageKey({ role: "user", content: [{ type: "text", text: original.message }, ...images.map(image => ({ ...image, type: "image" as const }))] } as AgentMessage);
    const matches = snapshot.entries.filter(entry => entry.id === entryId);
    if (matches.length !== 1) return false;
    if (!exactUser(matches[0], entryId, expected) && images.length > 0 && matches[0].type === "message") {
      // AgentSession._normalizePromptImages deterministically resizes large images before persisting the user entry.
      const normalized = await buildSdkNormalizedExpectedKey(original.message, images);
      if (normalized && exactUser(matches[0], entryId, normalized)) {
        expected = normalized;
      } else {
        const customDim = extractDisplayedMaxDimension(matches[0]);
        if (customDim && customDim !== 2000) {
          const customNormalized = await buildSdkNormalizedExpectedKey(original.message, images, { maxWidth: customDim, maxHeight: customDim });
          if (customNormalized && exactUser(matches[0], entryId, customNormalized)) {
            expected = customNormalized;
          }
        }
      }
    }
    if (!exactUser(matches[0], entryId, expected)
      || snapshot.branch.filter(entry => exactUser(entry, entryId, expected)).length !== 1) return false;
    if (runtime && runtime.branch.filter(entry => exactUser(entry, entryId, expected)).length !== 1) return false;
    const afterRuntime = access.runtime(sid);
    if (runtime?.token !== afterRuntime?.token || (afterRuntime && afterRuntime.branch.filter(entry => exactUser(entry, entryId, expected)).length !== 1)) return false;
    if (await access.resolve(sid) !== path) return false;
    const afterMapping = access.mapping(sid), finalRuntime = access.runtime(sid);
    return access.matches(sid, rid, original) && afterMapping[rid] === entryId
      && Object.values(afterMapping).filter(value => value === entryId).length === 1
      && access.fingerprint(path) === before && finalRuntime?.token === runtime?.token
      && (!finalRuntime || finalRuntime.branch.filter(entry => exactUser(entry, entryId, expected)).length === 1);
  } catch { return false; }
}
