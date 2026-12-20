import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AgentMessage, AgentUsage } from "../types";

export interface AcpJournalContextUsage {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
}

export interface AcpJournalImage {
  mimeType: string;
  data: string;
}

export interface AcpJournalUserTurn {
  turnIndex: number;
  requestId?: string;
  text: string;
  images?: AcpJournalImage[];
  timestamp: number;
}

export interface AcpJournalTurnMetric {
  turnIndex: number;
  modelId?: string;
  thinkingLevel?: string;
  usage?: AgentUsage;
  contextUsage?: AcpJournalContextUsage | null;
  startedAt?: number;
  completedAt?: number;
  generationDurationMs?: number;
  decodeDurationMs?: number;
  decodeOutputTokens?: number;
  ttftMs?: number;
  generationStepCount?: number;
  inherited?: boolean;
}

export interface AcpSessionJournalV1 {
  version: 1;
  rawSessionId: string;
  cwd: string;
  title?: string;
  titleLocked?: boolean;
  modelId?: string;
  thinkingLevel?: string;
  modeId?: string;
  updatedAt: string;
  userTurns: AcpJournalUserTurn[];
  turnMetrics: AcpJournalTurnMetric[];
  latestContextUsage?: AcpJournalContextUsage | null;
  viewedTurnIds?: string[];
  cachedMessages?: AgentMessage[];
  cachedDbMtimeMs?: number;
  cachedDbSize?: number;
  cachedPromptEntryIds?: Record<string, string>;
}

const MAX_JOURNAL_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_CACHED_MESSAGES_JSON_BYTES = 24 * 1024 * 1024;
const MAX_TURN_RECORDS = 500;

function resolveJournalDir(): string {
  return join(getAgentDir(), "acp-journals");
}

function safeJournalFilename(rawSessionId: string): string {
  const sanitized = String(rawSessionId || "").replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${sanitized || "unknown"}.json`;
}

function journalPathAt(dir: string, rawSessionId: string): string {
  return join(dir, safeJournalFilename(rawSessionId));
}

function journalPath(rawSessionId: string): string {
  return journalPathAt(resolveJournalDir(), rawSessionId);
}

function isValidImage(img: unknown): img is AcpJournalImage {
  if (!img || typeof img !== "object") return false;
  const o = img as { mimeType?: unknown; data?: unknown };
  return typeof o.mimeType === "string" && o.mimeType.length > 0 && typeof o.data === "string" && o.data.length > 0;
}

function normalizeJournal(rawSessionId: string, parsed: unknown): AcpSessionJournalV1 | null {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== 1) return null;
  const userTurns: AcpJournalUserTurn[] = Array.isArray(obj.userTurns)
    ? obj.userTurns
        .filter((u): u is AcpJournalUserTurn => Boolean(u && typeof u === "object" && typeof (u as { text?: unknown }).text === "string"))
        .map((u) => ({
          turnIndex: typeof u.turnIndex === "number" && Number.isFinite(u.turnIndex) ? u.turnIndex : 0,
          ...(typeof u.requestId === "string" && u.requestId ? { requestId: u.requestId } : {}),
          text: u.text,
          ...(Array.isArray(u.images) && u.images.some(isValidImage)
            ? { images: u.images.filter(isValidImage).map((img) => ({ mimeType: img.mimeType, data: img.data })) }
            : {}),
          timestamp: typeof u.timestamp === "number" && Number.isFinite(u.timestamp) ? u.timestamp : Date.now(),
        }))
    : [];
  const turnMetrics: AcpJournalTurnMetric[] = Array.isArray(obj.turnMetrics)
    ? obj.turnMetrics
        .filter((m): m is AcpJournalTurnMetric => Boolean(m && typeof m === "object" && typeof (m as { turnIndex?: unknown }).turnIndex === "number"))
    : [];
  return {
    version: 1,
    rawSessionId: typeof obj.rawSessionId === "string" && obj.rawSessionId ? obj.rawSessionId : rawSessionId,
    cwd: typeof obj.cwd === "string" && obj.cwd ? obj.cwd : "/workspace",
    ...(typeof obj.title === "string" && obj.title ? { title: obj.title } : {}),
    ...(obj.titleLocked === true ? { titleLocked: true } : {}),
    ...(typeof obj.modelId === "string" && obj.modelId ? { modelId: obj.modelId } : {}),
    ...(typeof obj.thinkingLevel === "string" && obj.thinkingLevel ? { thinkingLevel: obj.thinkingLevel } : {}),
    ...(typeof obj.modeId === "string" && obj.modeId ? { modeId: obj.modeId } : {}),
    updatedAt: typeof obj.updatedAt === "string" && obj.updatedAt ? obj.updatedAt : new Date().toISOString(),
    userTurns,
    turnMetrics,
    ...(obj.latestContextUsage !== undefined ? { latestContextUsage: obj.latestContextUsage as AcpJournalContextUsage | null } : {}),
    ...(Array.isArray(obj.viewedTurnIds) ? { viewedTurnIds: obj.viewedTurnIds.filter((v): v is string => typeof v === "string") } : {}),
    ...(Array.isArray(obj.cachedMessages)
      ? {
          cachedMessages: (obj.cachedMessages as unknown[]).filter(
            (m): m is AgentMessage => Boolean(m && typeof m === "object" && !Array.isArray(m) && typeof (m as { role?: unknown }).role === "string"),
          ),
        }
      : {}),
    ...(typeof obj.cachedDbMtimeMs === "number" && Number.isFinite(obj.cachedDbMtimeMs) ? { cachedDbMtimeMs: obj.cachedDbMtimeMs } : {}),
    ...(typeof obj.cachedDbSize === "number" && Number.isFinite(obj.cachedDbSize) ? { cachedDbSize: obj.cachedDbSize } : {}),
    ...(obj.cachedPromptEntryIds && typeof obj.cachedPromptEntryIds === "object" && !Array.isArray(obj.cachedPromptEntryIds)
      ? {
          cachedPromptEntryIds: Object.fromEntries(
            Object.entries(obj.cachedPromptEntryIds as Record<string, unknown>).filter(
              (pair): pair is [string, string] => typeof pair[0] === "string" && typeof pair[1] === "string",
            ),
          ),
        }
      : {}),
  };
}

function emptyJournal(rawSessionId: string, cwd = "/workspace"): AcpSessionJournalV1 {
  return {
    version: 1,
    rawSessionId,
    cwd: cwd || "/workspace",
    updatedAt: new Date().toISOString(),
    userTurns: [],
    turnMetrics: [],
  };
}

function pruneJournalImages(journal: AcpSessionJournalV1): void {
  if (journal.userTurns.length > MAX_TURN_RECORDS) {
    journal.userTurns = journal.userTurns.slice(-MAX_TURN_RECORDS);
  }
  if (journal.turnMetrics.length > MAX_TURN_RECORDS) {
    journal.turnMetrics = journal.turnMetrics.slice(-MAX_TURN_RECORDS);
  }
  let totalBytes = 0;
  for (let i = journal.userTurns.length - 1; i >= 0; i -= 1) {
    const turn = journal.userTurns[i];
    if (!turn.images?.length) continue;
    let turnBytes = 0;
    for (const img of turn.images) {
      turnBytes += img.data.length;
    }
    if (totalBytes + turnBytes > MAX_JOURNAL_IMAGE_BYTES) {
      delete turn.images;
    } else {
      totalBytes += turnBytes;
    }
  }
}

const JOURNAL_WRITE_LOCKS_KEY = Symbol.for("pi-web.acpJournalWriteLocks.v1");
function getJournalWriteLocks(): Map<string, Promise<void>> {
  const g = globalThis as Record<symbol, Map<string, Promise<void>> | undefined>;
  if (!g[JOURNAL_WRITE_LOCKS_KEY]) {
    g[JOURNAL_WRITE_LOCKS_KEY] = new Map<string, Promise<void>>();
  }
  return g[JOURNAL_WRITE_LOCKS_KEY]!;
}

async function withJournalWriteLock(rawSessionId: string, op: () => Promise<void>): Promise<void> {
  const writeLocks = getJournalWriteLocks();
  const prev = writeLocks.get(rawSessionId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(op);
  writeLocks.set(rawSessionId, next);
  try {
    await next;
  } finally {
    if (writeLocks.get(rawSessionId) === next) {
      writeLocks.delete(rawSessionId);
    }
  }
}

async function writeJournalAtomicAt(dir: string, journal: AcpSessionJournalV1): Promise<void> {
  await mkdir(dir, { recursive: true });
  pruneJournalImages(journal);
  journal.updatedAt = new Date().toISOString();
  const target = journalPathAt(dir, journal.rawSessionId);
  const tmp = `${target}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(journal), "utf8");
  await rename(tmp, target);
}

async function readAcpSessionJournalAt(dir: string, rawSessionId: string): Promise<AcpSessionJournalV1 | null> {
  if (!rawSessionId) return null;
  try {
    const raw = await readFile(journalPathAt(dir, rawSessionId), "utf8");
    return normalizeJournal(rawSessionId, JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function readAcpSessionJournal(rawSessionId: string): Promise<AcpSessionJournalV1 | null> {
  return await readAcpSessionJournalAt(resolveJournalDir(), rawSessionId);
}

export async function readAllAcpSessionJournals(): Promise<Map<string, AcpSessionJournalV1>> {
  const out = new Map<string, AcpSessionJournalV1>();
  let entries: string[];
  try {
    entries = await readdir(resolveJournalDir());
  } catch {
    return out;
  }
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    try {
      const raw = await readFile(join(resolveJournalDir(), name), "utf8");
      const parsed = normalizeJournal(name.slice(0, -5), JSON.parse(raw));
      if (parsed) out.set(parsed.rawSessionId, parsed);
    } catch {
      // Ignore malformed/partial journal files.
    }
  }
  return out;
}

export async function recordAcpUserTurn(
  rawSessionId: string,
  cwd: string,
  entry: AcpJournalUserTurn,
): Promise<void> {
  if (!rawSessionId) return;
  const dir = resolveJournalDir();
  await withJournalWriteLock(rawSessionId, async () => {
    const journal = (await readAcpSessionJournalAt(dir, rawSessionId)) ?? emptyJournal(rawSessionId, cwd);
    if (cwd) journal.cwd = cwd;
    const dupByReq = entry.requestId
      ? journal.userTurns.findIndex((u) => u.requestId === entry.requestId)
      : -1;
    const normalized: AcpJournalUserTurn = {
      turnIndex: entry.turnIndex,
      ...(entry.requestId ? { requestId: entry.requestId } : {}),
      text: entry.text,
      ...(entry.images?.length ? { images: entry.images.filter(isValidImage) } : {}),
      timestamp: entry.timestamp || Date.now(),
    };
    if (dupByReq >= 0) {
      journal.userTurns[dupByReq] = normalized;
    } else {
      journal.userTurns.push(normalized);
    }
    await writeJournalAtomicAt(dir, journal);
  }).catch(() => {});
}

export async function recordAcpTurnMetrics(
  rawSessionId: string,
  cwd: string,
  metric: AcpJournalTurnMetric,
): Promise<void> {
  if (!rawSessionId) return;
  const dir = resolveJournalDir();
  await withJournalWriteLock(rawSessionId, async () => {
    const journal = (await readAcpSessionJournalAt(dir, rawSessionId)) ?? emptyJournal(rawSessionId, cwd);
    if (cwd) journal.cwd = cwd;
    const existingIdx = journal.turnMetrics.findIndex((m) => m.turnIndex === metric.turnIndex);
    if (existingIdx >= 0) {
      journal.turnMetrics[existingIdx] = { ...journal.turnMetrics[existingIdx], ...metric };
    } else {
      journal.turnMetrics.push(metric);
    }
    if (metric.modelId) journal.modelId = metric.modelId;
    if (metric.thinkingLevel) journal.thinkingLevel = metric.thinkingLevel;
    if (metric.contextUsage !== undefined) journal.latestContextUsage = metric.contextUsage;
    await writeJournalAtomicAt(dir, journal);
  }).catch(() => {});
}

export async function updateAcpSessionJournalMeta(
  rawSessionId: string,
  cwd: string,
  patch: {
    title?: string;
    titleLocked?: boolean;
    modelId?: string;
    thinkingLevel?: string;
    modeId?: string;
    latestContextUsage?: AcpJournalContextUsage | null;
  },
): Promise<void> {
  if (!rawSessionId) return;
  const dir = resolveJournalDir();
  await withJournalWriteLock(rawSessionId, async () => {
    const journal = (await readAcpSessionJournalAt(dir, rawSessionId)) ?? emptyJournal(rawSessionId, cwd);
    if (cwd) journal.cwd = cwd;
    if (patch.titleLocked === true) {
      journal.titleLocked = true;
    } else if (patch.titleLocked === false) {
      delete journal.titleLocked;
    }
    if (patch.title !== undefined && patch.title.trim() && (patch.titleLocked === true || !journal.titleLocked)) {
      journal.title = patch.title.trim();
    }
    if (patch.modelId !== undefined && patch.modelId.trim()) journal.modelId = patch.modelId.trim();
    if (patch.thinkingLevel !== undefined && patch.thinkingLevel.trim()) journal.thinkingLevel = patch.thinkingLevel.trim();
    if (patch.modeId !== undefined && patch.modeId.trim()) journal.modeId = patch.modeId.trim();
    if (patch.latestContextUsage !== undefined) journal.latestContextUsage = patch.latestContextUsage;
    await writeJournalAtomicAt(dir, journal);
  }).catch(() => {});
}

export async function recordAcpTranscriptSnapshot(
  rawSessionId: string,
  cwd: string,
  snapshot: {
    messages: readonly AgentMessage[];
    dbMtimeMs?: number;
    dbSize?: number;
    promptEntryIds?: Record<string, string>;
    title?: string;
    titleLocked?: boolean;
    modelId?: string;
    thinkingLevel?: string;
    modeId?: string;
    latestContextUsage?: AcpJournalContextUsage | null;
  },
): Promise<void> {
  if (!rawSessionId) return;
  const dir = resolveJournalDir();
  await withJournalWriteLock(rawSessionId, async () => {
    const journal = (await readAcpSessionJournalAt(dir, rawSessionId)) ?? emptyJournal(rawSessionId, cwd);
    if (cwd) journal.cwd = cwd;
    if (snapshot.titleLocked === true) journal.titleLocked = true;
    if (snapshot.title !== undefined && snapshot.title.trim() && (snapshot.titleLocked === true || !journal.titleLocked)) {
      journal.title = snapshot.title.trim();
    }
    if (snapshot.modelId !== undefined && snapshot.modelId.trim()) journal.modelId = snapshot.modelId.trim();
    if (snapshot.thinkingLevel !== undefined && snapshot.thinkingLevel.trim()) journal.thinkingLevel = snapshot.thinkingLevel.trim();
    if (snapshot.modeId !== undefined && snapshot.modeId.trim()) journal.modeId = snapshot.modeId.trim();
    if (snapshot.latestContextUsage !== undefined) journal.latestContextUsage = snapshot.latestContextUsage;
    const msgs = [...snapshot.messages];
    const serializedBytes = Buffer.byteLength(JSON.stringify(msgs), "utf8");
    if (msgs.length > 0 && serializedBytes <= MAX_CACHED_MESSAGES_JSON_BYTES) {
      journal.cachedMessages = msgs;
      if (typeof snapshot.dbMtimeMs === "number" && Number.isFinite(snapshot.dbMtimeMs)) {
        journal.cachedDbMtimeMs = snapshot.dbMtimeMs;
      } else {
        delete journal.cachedDbMtimeMs;
      }
      if (typeof snapshot.dbSize === "number" && Number.isFinite(snapshot.dbSize)) {
        journal.cachedDbSize = snapshot.dbSize;
      } else {
        delete journal.cachedDbSize;
      }
      if (snapshot.promptEntryIds && Object.keys(snapshot.promptEntryIds).length > 0) {
        journal.cachedPromptEntryIds = { ...snapshot.promptEntryIds };
      }
    } else if (msgs.length === 0) {
      delete journal.cachedMessages;
      delete journal.cachedDbMtimeMs;
      delete journal.cachedDbSize;
    }
    await writeJournalAtomicAt(dir, journal);
  }).catch(() => {});
}

export async function recordAcpViewedTurns(
  rawSessionId: string,
  turnIds: readonly string[],
): Promise<void> {
  if (!rawSessionId || turnIds.length === 0) return;
  const dir = resolveJournalDir();
  await withJournalWriteLock(rawSessionId, async () => {
    const journal = (await readAcpSessionJournalAt(dir, rawSessionId)) ?? emptyJournal(rawSessionId);
    const merged = new Set([...(journal.viewedTurnIds ?? []), ...turnIds]);
    journal.viewedTurnIds = Array.from(merged).slice(-1000);
    await writeJournalAtomicAt(dir, journal);
  }).catch(() => {});
}

export async function deleteAcpSessionJournal(rawSessionId: string): Promise<void> {
  if (!rawSessionId) return;
  const dir = resolveJournalDir();
  await withJournalWriteLock(rawSessionId, async () => {
    await rm(journalPathAt(dir, rawSessionId), { force: true });
  }).catch(() => {});
}
export async function cloneAcpSessionJournal(
  sourceRawId: string,
  targetRawId: string,
  cwd: string,
  metaPatch?: {
    title?: string;
    titleLocked?: boolean;
    modelId?: string;
    thinkingLevel?: string;
    modeId?: string;
  },
): Promise<void> {
  if (!targetRawId) return;
  const dir = resolveJournalDir();
  await withJournalWriteLock(targetRawId, async () => {
    const source = sourceRawId ? await readAcpSessionJournalAt(dir, sourceRawId) : null;
    const existingTarget = (await readAcpSessionJournalAt(dir, targetRawId)) ?? emptyJournal(targetRawId, cwd);
    if (cwd) existingTarget.cwd = cwd;
    if (source) {
      if (source.userTurns.length > 0 && existingTarget.userTurns.length === 0) {
        existingTarget.userTurns = source.userTurns.map((u) => ({
          ...u,
          ...(u.images ? { images: u.images.map((img) => ({ mimeType: img.mimeType, data: img.data })) } : {}),
        }));
      }
      if (source.turnMetrics.length > 0 && existingTarget.turnMetrics.length === 0) {
        existingTarget.turnMetrics = source.turnMetrics.map((m) => ({ ...m, inherited: true }));
      }
      if (source.latestContextUsage !== undefined && existingTarget.latestContextUsage === undefined) {
        existingTarget.latestContextUsage = source.latestContextUsage;
      }
    }
    if (metaPatch?.title?.trim()) {
      existingTarget.title = metaPatch.title.trim();
      if (metaPatch.titleLocked === true) existingTarget.titleLocked = true;
    }
    if (metaPatch?.modelId?.trim()) existingTarget.modelId = metaPatch.modelId.trim();
    if (metaPatch?.thinkingLevel?.trim()) existingTarget.thinkingLevel = metaPatch.thinkingLevel.trim();
    if (metaPatch?.modeId?.trim()) existingTarget.modeId = metaPatch.modeId.trim();
    await writeJournalAtomicAt(dir, existingTarget);
  }).catch(() => {});
}
