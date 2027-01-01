// Lightweight zero-disk-write SWR prefetch & synchronous cache readers for special modals:
// GitMultiDiffModal, CheckpointRollbackModal, SessionHandoffModal, and DirectoryPicker.

import type { GitDiffBundleResult, GitDiffBundleScope } from "./git-delivery-logic.ts";

export const MODAL_DATA_PREFETCH_TTL_MS = 15_000;

interface ModalCacheEntry {
  data: unknown;
  ts: number;
}

interface ModalPrefetchStore {
  values: Map<string, ModalCacheEntry>;
  inFlight: Map<string, Promise<unknown>>;
}

declare global {
  var __piModalDataPrefetchStore: ModalPrefetchStore | undefined;
}

function getModalStore(): ModalPrefetchStore {
  if (!globalThis.__piModalDataPrefetchStore) {
    globalThis.__piModalDataPrefetchStore = {
      values: new Map(),
      inFlight: new Map(),
    };
  }
  return globalThis.__piModalDataPrefetchStore;
}

function readEntry<T>(key: string, ttlMs = MODAL_DATA_PREFETCH_TTL_MS): T | null {
  const store = getModalStore();
  const hit = store.values.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts >= ttlMs) {
    store.values.delete(key);
    return null;
  }
  return hit.data as T;
}

function writeEntry(key: string, data: unknown): void {
  const store = getModalStore();
  if (store.values.size >= 64 && !store.values.has(key)) {
    const oldest = store.values.keys().next().value;
    if (oldest !== undefined) store.values.delete(oldest);
  }
  store.values.set(key, { data, ts: Date.now() });
}

function invalidateByPrefix(prefix: string): void {
  const store = getModalStore();
  for (const k of store.values.keys()) {
    if (k.startsWith(prefix)) store.values.delete(k);
  }
  for (const k of store.inFlight.keys()) {
    if (k.startsWith(prefix)) store.inFlight.delete(k);
  }
}

// ── 1. GitMultiDiffModal (/api/git/diff-bundle) ──────────────────────────────

function gitDiffKey(cwd: string, scope: GitDiffBundleScope): string {
  return `git-diff:${scope}:${cwd}`;
}

export function readCachedGitDiffBundle(
  cwd: string | null | undefined,
  scope: GitDiffBundleScope = "working",
  ttlMs = MODAL_DATA_PREFETCH_TTL_MS,
): GitDiffBundleResult | null {
  if (!cwd) return null;
  return readEntry<GitDiffBundleResult>(gitDiffKey(cwd, scope), ttlMs);
}

export function writeCachedGitDiffBundle(
  cwd: string,
  scope: GitDiffBundleScope,
  bundle: GitDiffBundleResult,
): void {
  if (!cwd) return;
  writeEntry(gitDiffKey(cwd, scope), bundle);
}

export function invalidateGitDiffBundleCache(cwd?: string | null): void {
  if (!cwd) {
    invalidateByPrefix("git-diff:");
    return;
  }
  invalidateByPrefix(`git-diff:working:${cwd}`);
  invalidateByPrefix(`git-diff:branch:${cwd}`);
}

export function prefetchGitDiffBundle(
  cwd: string | null | undefined,
  scope: GitDiffBundleScope = "working",
): Promise<GitDiffBundleResult | null> {
  if (typeof window === "undefined" || !cwd) return Promise.resolve(null);
  const key = gitDiffKey(cwd, scope);
  const cached = readEntry<GitDiffBundleResult>(key);
  if (cached) return Promise.resolve(cached);
  const store = getModalStore();
  const existing = store.inFlight.get(key);
  if (existing) return existing as Promise<GitDiffBundleResult | null>;

  const params = new URLSearchParams({ cwd, scope });
  const req = fetch(`/api/git/diff-bundle?${params.toString()}`, { cache: "no-store" })
    .then(async (res) => {
      if (!res.ok) return null;
      const data = (await res.json().catch(() => null)) as { bundle?: GitDiffBundleResult } | null;
      if (data?.bundle) {
        writeEntry(key, data.bundle);
        if (
          scope === "working" &&
          data.bundle.totalFiles === 0 &&
          data.bundle.aheadOfDefaultCount > 0 &&
          data.bundle.baseRef
        ) {
          void prefetchGitDiffBundle(cwd, "branch");
        }
        return data.bundle;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      if (store.inFlight.get(key) === req) store.inFlight.delete(key);
    });
  store.inFlight.set(key, req);
  return req;
}

// ── 2. CheckpointRollbackModal (/api/sessions/[id]/checkpoints) ──────────────

export interface RawCheckpointHttpPayload {
  ok: boolean;
  status: number;
  data: unknown;
}

function checkpointsKey(sessionId: string): string {
  return `checkpoints:${sessionId}`;
}

export function readCachedSessionCheckpointsRaw(
  sessionId: string | null | undefined,
  ttlMs = MODAL_DATA_PREFETCH_TTL_MS,
): RawCheckpointHttpPayload | null {
  if (!sessionId || !sessionId.trim()) return null;
  return readEntry<RawCheckpointHttpPayload>(checkpointsKey(sessionId.trim()), ttlMs);
}

export function writeCachedSessionCheckpointsRaw(
  sessionId: string,
  payload: RawCheckpointHttpPayload,
): void {
  if (!sessionId || !sessionId.trim()) return;
  writeEntry(checkpointsKey(sessionId.trim()), payload);
}

export function invalidateSessionCheckpointsCache(sessionId?: string | null): void {
  if (!sessionId) {
    invalidateByPrefix("checkpoints:");
    return;
  }
  invalidateByPrefix(checkpointsKey(sessionId.trim()));
}

export function prefetchSessionCheckpoints(
  sessionId: string | null | undefined,
): Promise<RawCheckpointHttpPayload | null> {
  if (typeof window === "undefined" || !sessionId || !sessionId.trim()) {
    return Promise.resolve(null);
  }
  const sid = sessionId.trim();
  if (sid.startsWith("codex:") || sid.startsWith("acp:")) {
    return Promise.resolve(null);
  }
  const key = checkpointsKey(sid);
  const cached = readEntry<RawCheckpointHttpPayload>(key);
  if (cached) return Promise.resolve(cached);
  const store = getModalStore();
  const existing = store.inFlight.get(key);
  if (existing) return existing as Promise<RawCheckpointHttpPayload | null>;

  const req = fetch(`/api/sessions/${encodeURIComponent(sid)}/checkpoints`, {
    method: "GET",
    cache: "no-store",
  })
    .then(async (res) => {
      const data = await res.json().catch(() => null);
      const payload: RawCheckpointHttpPayload = { ok: res.ok, status: res.status, data };
      if (res.ok || res.status === 501) {
        writeEntry(key, payload);
      }
      return payload;
    })
    .catch(() => null)
    .finally(() => {
      if (store.inFlight.get(key) === req) store.inFlight.delete(key);
    });
  store.inFlight.set(key, req);
  return req;
}

// ── 3. SessionHandoffModal (/api/sessions/[id]/handoff) ──────────────────────

export interface CachedHandoffPreviewPayload<TPreview = unknown> {
  preview: TPreview;
  handoffPrompt: string;
}

function handoffKey(sessionId: string, focus = ""): string {
  return `handoff:${sessionId.trim()}:${focus.trim()}`;
}

export function readCachedSessionHandoffPreview<TPreview = unknown>(
  sessionId: string | null | undefined,
  focus = "",
  ttlMs = 20_000,
): CachedHandoffPreviewPayload<TPreview> | null {
  if (!sessionId || !sessionId.trim()) return null;
  return readEntry<CachedHandoffPreviewPayload<TPreview>>(handoffKey(sessionId, focus), ttlMs);
}

export function writeCachedSessionHandoffPreview<TPreview = unknown>(
  sessionId: string,
  focus: string,
  payload: CachedHandoffPreviewPayload<TPreview>,
): void {
  if (!sessionId || !sessionId.trim()) return;
  writeEntry(handoffKey(sessionId, focus), payload);
}

export function invalidateSessionHandoffCache(sessionId?: string | null): void {
  if (!sessionId) {
    invalidateByPrefix("handoff:");
    return;
  }
  invalidateByPrefix(`handoff:${sessionId.trim()}:`);
}

export function prefetchSessionHandoffPreview(
  sessionId: string | null | undefined,
  focus = "",
): Promise<CachedHandoffPreviewPayload | null> {
  if (typeof window === "undefined" || !sessionId || !sessionId.trim()) {
    return Promise.resolve(null);
  }
  const sid = sessionId.trim();
  if (sid.startsWith("codex:") || sid.startsWith("acp:")) {
    return Promise.resolve(null);
  }
  const key = handoffKey(sid, focus);
  const cached = readEntry<CachedHandoffPreviewPayload>(key, 20_000);
  if (cached) return Promise.resolve(cached);
  const store = getModalStore();
  const existing = store.inFlight.get(key);
  if (existing) return existing as Promise<CachedHandoffPreviewPayload | null>;

  const qs = focus.trim() ? `?focus=${encodeURIComponent(focus.trim())}` : "";
  const req = fetch(`/api/sessions/${encodeURIComponent(sid)}/handoff${qs}`, { cache: "no-store" })
    .then(async (res) => {
      if (!res.ok) return null;
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        preview?: unknown;
        handoffPrompt?: string;
      } | null;
      if (!data?.ok || !data.preview) return null;
      const payload: CachedHandoffPreviewPayload = {
        preview: data.preview,
        handoffPrompt: data.handoffPrompt || "",
      };
      writeEntry(key, payload);
      return payload;
    })
    .catch(() => null)
    .finally(() => {
      if (store.inFlight.get(key) === req) store.inFlight.delete(key);
    });
  store.inFlight.set(key, req);
  return req;
}

// ── 4. DirectoryPicker (/api/cwd/browse) ─────────────────────────────────────

export function buildDirectoryBrowseUrl(
  directory?: string,
  engine?: "pi" | "codex" | "acp",
  connectionId?: string | null,
): string {
  const params = new URLSearchParams();
  if (directory) params.set("path", directory);
  if (engine) params.set("engine", engine);
  if (connectionId && connectionId !== "legacy") params.set("connectionId", connectionId);
  const query = params.size ? `?${params}` : "";
  return `/api/cwd/browse${query}`;
}

export function readCachedDirectoryBrowse<T = unknown>(
  directory?: string,
  engine?: "pi" | "codex" | "acp",
  connectionId?: string | null,
  ttlMs = 20_000,
): T | null {
  const url = buildDirectoryBrowseUrl(directory, engine, connectionId);
  return readEntry<T>(`dir-browse:${url}`, ttlMs);
}

export function writeCachedDirectoryBrowse(url: string, data: unknown): void {
  writeEntry(`dir-browse:${url}`, data);
}

export function invalidateDirectoryBrowseCache(): void {
  invalidateByPrefix("dir-browse:");
}

export function prefetchDirectoryBrowse<T = unknown>(
  directory?: string,
  engine?: "pi" | "codex" | "acp",
  connectionId?: string | null,
): Promise<T | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  const url = buildDirectoryBrowseUrl(directory, engine, connectionId);
  const key = `dir-browse:${url}`;
  const cached = readEntry<T>(key, 20_000);
  if (cached) return Promise.resolve(cached);
  const store = getModalStore();
  const existing = store.inFlight.get(key);
  if (existing) return existing as Promise<T | null>;

  const req = fetch(url)
    .then(async (res) => {
      if (!res.ok) return null;
      const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
      if (!data || data.error) return null;
      writeEntry(key, data);
      return data as T;
    })
    .catch(() => null)
    .finally(() => {
      if (store.inFlight.get(key) === req) store.inFlight.delete(key);
    });
  store.inFlight.set(key, req);
  return req;
}

export function resetModalDataPrefetchForTests(): void {
  const store = getModalStore();
  store.values.clear();
  store.inFlight.clear();
}
