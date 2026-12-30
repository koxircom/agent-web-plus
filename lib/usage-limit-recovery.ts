import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { writePrivateFileAtomicSync } from "./atomic-file";

import { resolveContextUsageMetrics, type ContextUsageLike } from "./context-compaction-threshold";
import { findWorkbuddyModelLock, type ModelQuotaLockItem } from "./model-quota-locks";
import { getWorkbuddyModelLocks } from "./workbuddy-model-locks";

export const MAX_CONSECUTIVE_AUTO_RESUMES = 3;
export const MAX_RECOVERY_WINDOW_MS = 24 * 60 * 60 * 1_000;
export const DEFAULT_RESUME_BUFFER_MS = 2_000;
export const DEFAULT_SWEEP_POLL_CAP_MS = 60_000;
export const AUTO_RESUME_PROMPT_TEXT = "Continue where you left off.";
export const DEFAULT_TPM_PRE_RESUME_COMPACT_MIN_TOKENS = 250_000;
export const DEFAULT_TPM_PRE_RESUME_COMPACT_MIN_PERCENT = 40;
export const DEFAULT_TPM_LIMIT_RATIO_THRESHOLD = 0.2;

const MAX_DISPATCHED_COMMAND_IDS = 200;
const MAX_PERSISTED_PLANS = 200;

export type UsageLimitRecoveryStatus =
  | "scheduled"
  | "resuming"
  | "resumed"
  | "cancelled"
  | "expired"
  | "tripped"
  | "failed";

export type UsageLimitCancelReason =
  | "user_stop"
  | "user_message"
  | "session_forgotten"
  | "already_running"
  | "disabled";

export type UsageLimitKind = "tpm" | "quota" | "generic";

export interface UsageLimitRecoveryPlan {
  sessionId: string;
  sessionFile: string | null;
  runId: string;
  commandId: string;
  status: UsageLimitRecoveryStatus;
  armedAt: number;
  runCompletedAt: number;
  resetAt: number;
  wakeAt: number;
  expiresAt: number;
  consecutiveAutoResumes: number;
  reason: string;
  updatedAt: number;
  limitKind?: UsageLimitKind;
  tpmLimitTokens?: number;
  compactedBeforeResume?: boolean;
  dispatchedAt?: number;
  cancelledReason?: UsageLimitCancelReason;
}

interface SessionStreakRecord {
  consecutiveAutoResumes: number;
  updatedAt: number;
}

interface PersistedUsageLimitStore {
  version: 1;
  plans: Record<string, UsageLimitRecoveryPlan>;
  sessionStreaks: Record<string, SessionStreakRecord>;
  dispatchedCommandIds: string[];
}

export interface ParsedUsageLimitError {
  resetAtMs: number;
  source: "structured" | "header" | "message_iso" | "message_epoch" | "message_retry_after" | "message_duration" | "workbuddy2api_model_lock";
  reason: string;
  reasonCode?: number | null;
  limitKind?: UsageLimitKind;
  tpmLimitTokens?: number;
}

export interface RecordUsageLimitFailureInput {
  sessionId: string;
  sessionFile?: string | null;
  runId: string;
  error: unknown;
  runCompletedAt?: number;
}

export type RecordUsageLimitFailureOutcome =
  | { action: "scheduled"; plan: UsageLimitRecoveryPlan }
  | { action: "already_scheduled"; plan: UsageLimitRecoveryPlan }
  | { action: "duplicate"; commandId: string }
  | { action: "tripped"; consecutiveAutoResumes: number }
  | { action: "ignored"; reason: string };

export interface UsageLimitSweepResult {
  checked: number;
  resumed: number;
  compacted?: number;
  expired: number;
  tripped: number;
  skipped: number;
  failed: number;
}

export interface UsageLimitResumableSession {
  isAlive(): boolean;
  isRunning(): boolean;
  waitUntilReady(): Promise<void>;
  send(command: Record<string, unknown>): Promise<unknown>;
  getContextUsage?: () => ContextUsageLike | null | undefined;
  isAutoCompactionEnabled?: () => boolean;
}

export interface UsageLimitRecoveryOptions {
  stateFile?: string;
  enabled?: boolean | (() => boolean);
  maxConsecutiveAutoResumes?: number;
  maxRecoveryWindowMs?: number;
  resumeBufferMs?: number;
  pollCapMs?: number;
  nowFn?: () => number;
  getRpcSession?: (sessionId: string) => UsageLimitResumableSession | undefined;
  getInflightLock?: (sessionId: string) => Promise<{ session: UsageLimitResumableSession }> | undefined;
  resolveSessionPath?: (sessionId: string) => Promise<string | undefined> | string | undefined;
  startSession?: (
    sessionId: string,
    sessionFile: string,
    cwd: undefined,
  ) => Promise<{ session: UsageLimitResumableSession }>;
  logger?: { warn?: (message: string) => void };
}

export interface UsageLimitRecoveryManager {
  start(): void;
  stop(): void;
  isAlive(): boolean;
  recordFailure(input: RecordUsageLimitFailureInput): RecordUsageLimitFailureOutcome;
  recordRunSucceeded(sessionId: string): void;
  cancelSession(sessionId: string, reason: UsageLimitCancelReason): boolean;
  hasPendingRecovery(sessionId: string): boolean;
  getPlan(sessionId: string): UsageLimitRecoveryPlan | null;
  listPlans(): UsageLimitRecoveryPlan[];
  sweepNow(): Promise<UsageLimitSweepResult>;
}

const RATE_LIMIT_SIGNAL_RE =
  /\b429\b|\btoo many requests\b|\brate[\s_-]*limit(?:ed|s|ing)?\b|\busage[\s_-]*limit\b|\bquota(?:\s+has\s+been)?\s+exceeded\b|\bhit\s+(?:your|the)\s+(?:usage\s+|rate\s+|weekly\s+|hourly\s+|daily\s+|5-hour\s+)?limit\b|\blimit\s+reached\b|\btokens?\s+per\s+min(?:ute)?\b|\brequests?\s+per\s+min(?:ute)?\b/i;

const NON_LIMIT_ERROR_RE =
  /\b(?:401|403)\b|\binvalid[\s_-]*api[\s_-]*key\b|\bunauthorized\b|\bauthentication\s+failed\b|\bcontext[\s_-]*length[\s_-]*exceeded\b/i;

const TPM_LIMIT_SIGNAL_RE =
  /generate_content_.*input_token_count|InputTokensPerModelPerMinute|input[\s_-]*tokens?\s+per\s+min(?:ute)?|\btokens?\s+per\s+min(?:ute)?|\btpm\b/i;

const QUOTA_LIMIT_SIGNAL_RE =
  /\bquota(?:\s+has\s+been)?\s+exceeded\b|\bweekly\s+limit\b|\b5-hour\s+limit\b|\busage[\s_-]*limit\b/i;

function parsePositiveIntEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return Math.floor(n);
}

function parseTpmLimitTokens(combinedText: string): number | undefined {
  const quotaVal = /["']quotaValue["']\s*:\s*["'](\d+)["']/i.exec(combinedText);
  if (quotaVal?.[1]) {
    const val = Number(quotaVal[1]);
    if (Number.isSafeInteger(val) && val > 0) return val;
  }
  const limitMatch = /\blimit\s*[:=]\s*(\d+)\b/i.exec(combinedText);
  if (limitMatch?.[1]) {
    const val = Number(limitMatch[1]);
    if (Number.isSafeInteger(val) && val > 0) return val;
  }
  return undefined;
}

export function shouldCompactBeforeUsageLimitResume(input: {
  limitKind?: UsageLimitKind;
  tpmLimitTokens?: number;
  contextUsage?: ContextUsageLike | null | undefined;
  autoCompactionEnabled?: boolean;
  minTokens?: number;
  minPercent?: number;
}): boolean {
  if (input.limitKind !== "tpm") return false;
  if (input.autoCompactionEnabled === false) return false;
  const { tokens, percent } = resolveContextUsageMetrics(input.contextUsage);
  if (tokens === null && percent === null) return false;
  const minTokens = parsePositiveIntEnv(
    process.env.PI_WEB_TPM_COMPACT_MIN_TOKENS,
    input.minTokens ?? DEFAULT_TPM_PRE_RESUME_COMPACT_MIN_TOKENS,
    10_000,
    5_000_000,
  );
  const minPercent = parsePositiveIntEnv(
    process.env.PI_WEB_TPM_COMPACT_MIN_PERCENT,
    input.minPercent ?? DEFAULT_TPM_PRE_RESUME_COMPACT_MIN_PERCENT,
    10,
    99,
  );
  if (tokens !== null && tokens >= minTokens) return true;
  if (percent !== null && percent >= minPercent) return true;
  if (
    tokens !== null
    && typeof input.tpmLimitTokens === "number"
    && Number.isFinite(input.tpmLimitTokens)
    && input.tpmLimitTokens > 0
    && tokens >= input.tpmLimitTokens * DEFAULT_TPM_LIMIT_RATIO_THRESHOLD
  ) {
    return true;
  }
  return false;
}

function getAgentDirSafe(): string {
  return process.env.PI_CODING_AGENT_DIR
    || process.env.PI_AGENT_DIR
    || join(homedir(), ".pi", "agent");
}

export function isUsageLimitAutoResumeEnabled(
  raw: string | undefined = process.env.PI_WEB_AUTO_RESUME_LIMIT,
): boolean {
  if (raw === undefined || raw.trim() === "") return true;
  const normalized = raw.trim().toLowerCase();
  if (["0", "false", "off", "no"].includes(normalized)) return false;
  if (["1", "true", "on", "yes"].includes(normalized)) return true;
  return true;
}

function sanitizeReason(text: string): string {
  const firstLine = text.replace(/\s+/g, " ").trim();
  const scrubbed = firstLine
    .replace(/\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/(?:\/home\/|\/Users\/|[A-Za-z]:\\Users\\)[^\s"']+/g, "[path]");
  return scrubbed.slice(0, 140) || "usage_limit";
}

function parseEpochValue(raw: number): number | null {
  if (!Number.isFinite(raw) || raw <= 0) return null;
  if (raw >= 1_000_000_000_000) return Math.floor(raw);
  if (raw >= 1_000_000_000) return Math.floor(raw * 1_000);
  return null;
}

function parseTimestampCandidate(value: unknown, nowMs: number): number | null {
  if (typeof value === "number") {
    return parseEpochValue(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d{10,13}$/.test(trimmed)) {
      return parseEpochValue(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > nowMs) return parsed;
  }
  return null;
}

function unitToMs(unit: string | undefined, defaultUnit: "s" | "ms" = "s"): number | null {
  const normalized = (unit ?? defaultUnit).trim().toLowerCase();
  if (normalized === "ms" || normalized.startsWith("millisec")) return 1;
  if (normalized === "s" || normalized.startsWith("sec")) return 1_000;
  if (normalized === "m" || normalized.startsWith("min")) return 60 * 1_000;
  if (normalized === "h" || normalized.startsWith("hr") || normalized.startsWith("hour")) return 60 * 60 * 1_000;
  return null;
}

function parseDurationToMs(text: string): number | null {
  const partRe = /(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)\b/gi;
  let totalMs = 0;
  let matched = false;
  for (const match of text.matchAll(partRe)) {
    const amount = Number(match[1]);
    const multiplier = unitToMs(match[2]);
    if (!Number.isFinite(amount) || amount < 0 || multiplier === null) continue;
    totalMs += amount * multiplier;
    matched = true;
  }
  return matched && totalMs > 0 && Number.isFinite(totalMs) ? Math.ceil(totalMs) : null;
}

function readHeaderValue(headers: unknown, targetName: string): string | null {
  if (!headers || typeof headers !== "object") return null;
  const lowerTarget = targetName.toLowerCase();
  const maybeGet = (headers as { get?: unknown }).get;
  if (typeof maybeGet === "function") {
    const value = (maybeGet as (name: string) => unknown).call(headers, targetName)
      ?? (maybeGet as (name: string) => unknown).call(headers, lowerTarget);
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  if (headers instanceof Map) {
    for (const [k, v] of headers.entries()) {
      if (String(k).toLowerCase() === lowerTarget && typeof v === "string" && v.trim()) {
        return v.trim();
      }
    }
    return null;
  }
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === lowerTarget) {
      if (typeof v === "string" && v.trim()) return v.trim();
      if (typeof v === "number" && Number.isFinite(v)) return String(v);
      if (Array.isArray(v) && typeof v[0] === "string" && v[0].trim()) return v[0].trim();
    }
  }
  return null;
}

function parseRetryAfterHeader(raw: string, nowMs: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs > 0 ? Math.ceil(nowMs + secs * 1_000) : null;
  }
  const durationMs = parseDurationToMs(trimmed);
  if (durationMs !== null) return nowMs + durationMs;
  const dateMs = Date.parse(trimmed);
  return Number.isFinite(dateMs) && dateMs > nowMs ? dateMs : null;
}

function parseRateLimitResetHeader(raw: string, nowMs: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{10,13}$/.test(trimmed)) {
    return parseEpochValue(Number(trimmed));
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs > 0 && secs <= 86_400 ? Math.ceil(nowMs + secs * 1_000) : null;
  }
  const durationMs = parseDurationToMs(trimmed);
  if (durationMs !== null) return nowMs + durationMs;
  const dateMs = Date.parse(trimmed);
  return Number.isFinite(dateMs) && dateMs > nowMs ? dateMs : null;
}

function collectErrorLayers(input: unknown): {
  status: number | null;
  messages: string[];
  objects: Record<string, unknown>[];
} {
  const messages: string[] = [];
  const objects: Record<string, unknown>[] = [];
  let status: number | null = null;
  const seen = new Set<unknown>();

  const visit = (value: unknown, depth: number) => {
    if (depth > 4 || value === null || value === undefined) return;
    if (typeof value === "string") {
      if (value.trim()) messages.push(value);
      return;
    }
    if (typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    const record = value as Record<string, unknown>;
    objects.push(record);
    if (typeof record.message === "string" && record.message.trim()) {
      messages.push(record.message);
    }
    if (status === null) {
      const candidateStatus = record.status ?? record.statusCode ?? record.httpStatus;
      if (typeof candidateStatus === "number" && Number.isFinite(candidateStatus)) {
        status = candidateStatus;
      }
    }
    if (record.error !== undefined) visit(record.error, depth + 1);
    if (record.cause !== undefined) visit(record.cause, depth + 1);
    if (record.response !== undefined) visit(record.response, depth + 1);
  };

  visit(input, 0);
  return { status, messages, objects };
}

/**
 * Parses an error or assistant errorMessage for 429 / usage-limit signals AND
 * an explicit reset window (`resetAt` / `retry-after` / relative duration).
 * Returns `null` unless BOTH a usage-limit signal and an explicit valid reset
 * window within (nowMs, nowMs + maxWindowMs] are present.
 */
export function parseUsageLimitError(
  input: unknown,
  nowMs = Date.now(),
  maxWindowMs = MAX_RECOVERY_WINDOW_MS,
): ParsedUsageLimitError | null {
  const { status, messages, objects } = collectErrorLayers(input);
  const combinedText = messages.join(" | ");
  const has429 = status === 429;
  const hasLimitText = RATE_LIMIT_SIGNAL_RE.test(combinedText);
  if (!has429 && !hasLimitText) return null;
  if (!has429 && NON_LIMIT_ERROR_RE.test(combinedText)) return null;

  const isTpm = TPM_LIMIT_SIGNAL_RE.test(combinedText);
  const limitKind: UsageLimitKind = isTpm
    ? "tpm"
    : QUOTA_LIMIT_SIGNAL_RE.test(combinedText)
      ? "quota"
      : "generic";
  const tpmLimitTokens = isTpm ? parseTpmLimitTokens(combinedText) : undefined;

  const accept = (
    resetAtMs: number | null,
    source: ParsedUsageLimitError["source"],
  ): ParsedUsageLimitError | null => {
    if (resetAtMs === null || !Number.isFinite(resetAtMs)) return null;
    if (resetAtMs <= nowMs) return null;
    if (resetAtMs - nowMs > maxWindowMs) return null;
    return {
      resetAtMs: Math.floor(resetAtMs),
      source,
      reason: sanitizeReason(messages[0] || (has429 ? "HTTP 429 rate limit" : "usage_limit")),
      limitKind,
      ...(tpmLimitTokens !== undefined ? { tpmLimitTokens } : {}),
    };
  };

  // 1. Structured fields on error objects.
  for (const obj of objects) {
    for (const key of ["resetAt", "usageLimitResetAt", "resetsAt", "reset_at", "resets_at"]) {
      const parsed = parseTimestampCandidate(obj[key], nowMs);
      const accepted = accept(parsed, "structured");
      if (accepted) return accepted;
    }
    if (typeof obj.retryAfterMs === "number" && Number.isFinite(obj.retryAfterMs) && obj.retryAfterMs > 0) {
      const accepted = accept(nowMs + obj.retryAfterMs, "structured");
      if (accepted) return accepted;
    }
    if (obj.retryAfter !== undefined) {
      const parsed = typeof obj.retryAfter === "number" && Number.isFinite(obj.retryAfter) && obj.retryAfter > 0
        ? Math.ceil(nowMs + obj.retryAfter * 1_000)
        : typeof obj.retryAfter === "string"
          ? parseRetryAfterHeader(obj.retryAfter, nowMs)
          : null;
      const accepted = accept(parsed, "structured");
      if (accepted) return accepted;
    }
    if (obj.headers) {
      const retryAfter = readHeaderValue(obj.headers, "retry-after");
      if (retryAfter) {
        const accepted = accept(parseRetryAfterHeader(retryAfter, nowMs), "header");
        if (accepted) return accepted;
      }
      for (const headerName of [
        "anthropic-ratelimit-unified-reset",
        "x-ratelimit-reset-requests",
        "x-ratelimit-reset-tokens",
        "x-ratelimit-reset",
        "ratelimit-reset",
      ]) {
        const val = readHeaderValue(obj.headers, headerName);
        if (val) {
          const accepted = accept(parseRateLimitResetHeader(val, nowMs), "header");
          if (accepted) return accepted;
        }
      }
    }
  }

  // 2. Explicit reset / retry-after patterns in message text.
  if (combinedText) {
    const jsonFieldMatch = /"(?:resetAt|resetsAt|reset_at|resets_at|usageLimitResetAt)"\s*:\s*(?:"([^"]+)"|(\d{10,13}))/i.exec(combinedText);
    if (jsonFieldMatch) {
      const parsed = jsonFieldMatch[1]
        ? parseTimestampCandidate(jsonFieldMatch[1], nowMs)
        : parseEpochValue(Number(jsonFieldMatch[2]));
      const accepted = accept(parsed, jsonFieldMatch[1] ? "message_iso" : "message_epoch");
      if (accepted) return accepted;
    }

    const isoMatch =
      /(?:resets?|reset[\s_-]*at|try\s+again|available|resume|wait\s+until)\s*(?:at|after|until|[:=])?\s*["']?(20\d{2}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)["']?/i.exec(combinedText);
    if (isoMatch?.[1]) {
      const accepted = accept(Date.parse(isoMatch[1]), "message_iso");
      if (accepted) return accepted;
    }

    const retryAfterDateMatch =
      /retry[\s_-]*after\s*[:=]\s*([A-Z][a-z]{2},\s+\d{1,2}\s+[A-Z][a-z]{2}\s+\d{4}\s+\d{2}:\d{2}:\d{2}\s+GMT)/i.exec(combinedText);
    if (retryAfterDateMatch?.[1]) {
      const accepted = accept(Date.parse(retryAfterDateMatch[1]), "message_retry_after");
      if (accepted) return accepted;
    }

    const retryAfterNumMatch =
      /retry[\s_-]*after\s*[:=\s]+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)?\b/i.exec(combinedText);
    if (retryAfterNumMatch?.[1]) {
      const amount = Number(retryAfterNumMatch[1]);
      const multiplier = unitToMs(retryAfterNumMatch[2], "s");
      if (Number.isFinite(amount) && amount > 0 && multiplier !== null) {
        const accepted = accept(Math.ceil(nowMs + amount * multiplier), "message_retry_after");
        if (accepted) return accepted;
      }
    }

    const durationMatch =
      /(?:try\s+again|retry|resets?|available|wait|come\s+back)\s+(?:in|after)\s+((?:\d+(?:\.\d+)?\s*(?:ms|milliseconds?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?)\s*(?:and\s+)?)+)/i.exec(combinedText);
    if (durationMatch?.[1]) {
      const durationMs = parseDurationToMs(durationMatch[1]);
      if (durationMs !== null) {
        const accepted = accept(nowMs + durationMs, "message_duration");
        if (accepted) return accepted;
      }
    }

    const retryDelayMatch =
      /["']?retry[\s_-]*delay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?)\b["']?/i.exec(combinedText);
    if (retryDelayMatch?.[1]) {
      const amount = Number(retryDelayMatch[1]);
      const multiplier = unitToMs(retryDelayMatch[2], "s");
      if (Number.isFinite(amount) && amount > 0 && multiplier !== null) {
        const accepted = accept(Math.ceil(nowMs + amount * multiplier), "message_duration");
        if (accepted) return accepted;
      }
    }
  }

  return null;
}

const WORKBUDDY_QUOTA_429_RE = /\b429\b|rate[_\s-]?limit|upstream rate limit exceeded|too many requests/i;

export interface WorkbuddyUsageLimitFallbackInput {
  provider?: string | null;
  modelId?: string | null;
  errorMessage?: unknown;
  nowMs?: number;
  maxWindowMs?: number;
  getLocks?: (options: { forceRefresh: boolean; nowMs: number }) => Promise<{ locks: readonly ModelQuotaLockItem[] }>;
}

function errorTextForQuotaFallback(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const field of ["message", "error", "type", "status", "statusCode"]) {
      const fieldValue = record[field];
      if (fieldValue === undefined || fieldValue === null) continue;
      if (typeof fieldValue === "string") {
        parts.push(fieldValue);
      } else {
        try {
          parts.push(JSON.stringify(fieldValue));
        } catch {
          parts.push(String(fieldValue));
        }
      }
    }
    if (parts.length > 0) return parts.join(" ");
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * WorkBuddy2API's Sub2API gateway strips upstream 6004 resetAt values.
 * When a generic 429 carries no explicit reset window, read the panel's
 * model_locks (cn/global realm aware) and use its unlock time for recovery.
 */
export async function resolveWorkbuddyUsageLimitFallback(
  input: WorkbuddyUsageLimitFallbackInput,
): Promise<ParsedUsageLimitError | null> {
  const provider = (input.provider ?? "").trim().toLowerCase();
  if (provider !== "workbuddy2api") return null;
  const text = errorTextForQuotaFallback(input.errorMessage);
  if (!text || !WORKBUDDY_QUOTA_429_RE.test(text)) return null;

  const nowMs = input.nowMs ?? Date.now();
  const maxWindowMs = input.maxWindowMs ?? MAX_RECOVERY_WINDOW_MS;
  if (parseUsageLimitError(input.errorMessage, nowMs, maxWindowMs)) return null;

  const modelId = (input.modelId ?? "").trim();
  if (!modelId) return null;

  try {
    const snapshot = input.getLocks
      ? await input.getLocks({ forceRefresh: true, nowMs })
      : await getWorkbuddyModelLocks({ forceRefresh: true, nowMs });
    const lock = findWorkbuddyModelLock(snapshot.locks, modelId);
    if (!lock) return null;
    const unlockAt = lock.unlockAt !== null && lock.unlockAt > nowMs
      ? lock.unlockAt
      : lock.fullyUnlockAt !== null && lock.fullyUnlockAt > nowMs
        ? lock.fullyUnlockAt
        : null;
    if (unlockAt === null || unlockAt <= nowMs) return null;
    if (unlockAt - nowMs > maxWindowMs) return null;
    return {
      resetAtMs: Math.floor(unlockAt),
      source: "workbuddy2api_model_lock",
      reason: "workbuddy2api_model_lock",
      reasonCode: lock.reasonCode ?? 6004,
      limitKind: "quota",
    };
  } catch {
    return null;
  }
}

function emptyStore(): PersistedUsageLimitStore {
  return {
    version: 1,
    plans: {},
    sessionStreaks: {},
    dispatchedCommandIds: [],
  };
}

function readStoreFile(stateFile: string): PersistedUsageLimitStore {
  if (!existsSync(stateFile)) return emptyStore();
  try {
    const raw = JSON.parse(readFileSync(stateFile, "utf8")) as Partial<PersistedUsageLimitStore>;
    if (!raw || typeof raw !== "object" || raw.version !== 1) return emptyStore();
    return {
      version: 1,
      plans: raw.plans && typeof raw.plans === "object" && !Array.isArray(raw.plans) ? { ...raw.plans } : {},
      sessionStreaks: raw.sessionStreaks && typeof raw.sessionStreaks === "object" && !Array.isArray(raw.sessionStreaks)
        ? { ...raw.sessionStreaks }
        : {},
      dispatchedCommandIds: Array.isArray(raw.dispatchedCommandIds)
        ? raw.dispatchedCommandIds.filter((id): id is string => typeof id === "string").slice(-MAX_DISPATCHED_COMMAND_IDS)
        : [],
    };
  } catch {
    return emptyStore();
  }
}

function trimStore(store: PersistedUsageLimitStore): void {
  if (store.dispatchedCommandIds.length > MAX_DISPATCHED_COMMAND_IDS) {
    store.dispatchedCommandIds = store.dispatchedCommandIds.slice(-MAX_DISPATCHED_COMMAND_IDS);
  }
  const entries = Object.entries(store.plans);
  if (entries.length > MAX_PERSISTED_PLANS) {
    entries.sort(([, a], [, b]) => {
      const aActive = a.status === "scheduled" || a.status === "resuming" ? 1 : 0;
      const bActive = b.status === "scheduled" || b.status === "resuming" ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return b.updatedAt - a.updatedAt;
    });
    store.plans = Object.fromEntries(entries.slice(0, MAX_PERSISTED_PLANS));
  }
}

function writeStoreFile(stateFile: string, store: PersistedUsageLimitStore): void {
  trimStore(store);
  mkdirSync(dirname(stateFile), { recursive: true });
  writePrivateFileAtomicSync(stateFile, JSON.stringify(store, null, 2) + "\n");
}

export function createUsageLimitRecoveryManager(
  options: UsageLimitRecoveryOptions = {},
): UsageLimitRecoveryManager {
  const stateFile = resolve(options.stateFile || join(getAgentDirSafe(), "state", "usage-limit-recovery.json"));
  const maxConsecutive = Math.max(1, options.maxConsecutiveAutoResumes ?? MAX_CONSECUTIVE_AUTO_RESUMES);
  const maxWindowMs = Math.max(1_000, options.maxRecoveryWindowMs ?? MAX_RECOVERY_WINDOW_MS);
  const resumeBufferMs = Math.max(0, options.resumeBufferMs ?? DEFAULT_RESUME_BUFFER_MS);
  const pollCapMs = Math.max(50, options.pollCapMs ?? DEFAULT_SWEEP_POLL_CAP_MS);
  const nowFn = options.nowFn ?? (() => Date.now());
  const logger = options.logger ?? console;
  const isEnabled = (): boolean => {
    if (typeof options.enabled === "function") return options.enabled();
    if (typeof options.enabled === "boolean") return options.enabled;
    return isUsageLimitAutoResumeEnabled();
  };

  const getLiveSession = options.getRpcSession ?? ((id: string) =>
    globalThis.__piSessions?.get(id) as unknown as UsageLimitResumableSession | undefined);
  const getInflightLock = options.getInflightLock ?? ((id: string) =>
    globalThis.__piStartLocks?.get(id) as unknown as Promise<{ session: UsageLimitResumableSession }> | undefined);
  const resolveSessionFile = options.resolveSessionPath ?? (async (id: string) =>
    (await import("./session-reader")).resolveSessionPath(id));
  const startSession = options.startSession ?? (async (id: string, file: string, cwd: undefined) =>
    (await import("./rpc-manager")).startRpcSession(id, file, cwd) as unknown as Promise<{ session: UsageLimitResumableSession }>);

  let store: PersistedUsageLimitStore = readStoreFile(stateFile);
  let alive = false;
  let stopped = false;
  let wakeupTimer: ReturnType<typeof setTimeout> | null = null;
  let activeSweep: Promise<UsageLimitSweepResult> | null = null;
  let resweepRequested = false;
  const cancelEpochs = new Map<string, number>();

  const getEpoch = (sessionId: string): number => cancelEpochs.get(sessionId) ?? 0;
  const bumpEpoch = (sessionId: string): number => {
    const next = getEpoch(sessionId) + 1;
    cancelEpochs.set(sessionId, next);
    return next;
  };

  const persist = () => {
    try {
      writeStoreFile(stateFile, store);
    } catch (error) {
      logger.warn?.(
        `[agent-web] usage-limit recovery state persistence failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const clearWakeupTimer = () => {
    if (wakeupTimer !== null) {
      clearTimeout(wakeupTimer);
      wakeupTimer = null;
    }
  };

  const scheduleNextWakeup = () => {
    clearWakeupTimer();
    if (!alive || stopped) return;
    let earliestWakeAt = Number.POSITIVE_INFINITY;
    for (const plan of Object.values(store.plans)) {
      if (plan.status === "scheduled" && plan.wakeAt < earliestWakeAt) {
        earliestWakeAt = plan.wakeAt;
      }
    }
    if (!Number.isFinite(earliestWakeAt)) return;
    const delayMs = Math.max(0, Math.min(pollCapMs, earliestWakeAt - nowFn()));
    wakeupTimer = setTimeout(() => {
      wakeupTimer = null;
      if (alive && !stopped) void sweepNow();
    }, delayMs);
    wakeupTimer.unref?.();
  };

  const recordFailure = (input: RecordUsageLimitFailureInput): RecordUsageLimitFailureOutcome => {
    if (!input.sessionId || !input.runId) {
      return { action: "ignored", reason: "missing_identity" };
    }
    if (!isEnabled()) {
      return { action: "ignored", reason: "disabled" };
    }

    const nowMs = nowFn();
    const runCompletedAt = input.runCompletedAt ?? nowMs;
    const parsed = parseUsageLimitError(input.error, nowMs, maxWindowMs);
    if (!parsed) {
      return { action: "ignored", reason: "no_explicit_reset_window" };
    }
    // An already-expired window reported with a fresh failure cannot start a retry loop.
    if (parsed.resetAtMs <= runCompletedAt) {
      return { action: "ignored", reason: "reset_before_run_completion" };
    }
    if (nowMs - parsed.resetAtMs > maxWindowMs || parsed.resetAtMs - nowMs > maxWindowMs) {
      return { action: "ignored", reason: "reset_window_exceeds_24h" };
    }

    const streak = store.sessionStreaks[input.sessionId]?.consecutiveAutoResumes ?? 0;
    const commandId = `limit-resume:${input.sessionId}:${input.runId}:${parsed.resetAtMs}`;
    if (store.dispatchedCommandIds.includes(commandId)) {
      return { action: "duplicate", commandId };
    }

    const existing = store.plans[input.sessionId];
    if (existing && existing.status === "scheduled" && existing.commandId === commandId) {
      return { action: "already_scheduled", plan: { ...existing } };
    }

    const extraTpmBufferMs = parsed.limitKind === "tpm"
      ? Math.max(5_000 - resumeBufferMs, 0) + Math.min(30_000, streak * 10_000)
      : 0;
    const effectiveWakeAt = parsed.resetAtMs + resumeBufferMs + extraTpmBufferMs;

    if (streak >= maxConsecutive) {
      store.plans[input.sessionId] = {
        sessionId: input.sessionId,
        sessionFile: input.sessionFile ?? existing?.sessionFile ?? null,
        runId: input.runId,
        commandId,
        status: "tripped",
        armedAt: nowMs,
        runCompletedAt,
        resetAt: parsed.resetAtMs,
        wakeAt: effectiveWakeAt,
        expiresAt: Math.min(nowMs + maxWindowMs, parsed.resetAtMs + maxWindowMs),
        consecutiveAutoResumes: streak,
        reason: parsed.reason,
        limitKind: parsed.limitKind,
        ...(parsed.tpmLimitTokens !== undefined ? { tpmLimitTokens: parsed.tpmLimitTokens } : {}),
        updatedAt: nowMs,
      };
      persist();
      scheduleNextWakeup();
      return { action: "tripped", consecutiveAutoResumes: streak };
    }

    const plan: UsageLimitRecoveryPlan = {
      sessionId: input.sessionId,
      sessionFile: input.sessionFile ?? existing?.sessionFile ?? null,
      runId: input.runId,
      commandId,
      status: "scheduled",
      armedAt: nowMs,
      runCompletedAt,
      resetAt: parsed.resetAtMs,
      wakeAt: effectiveWakeAt,
      expiresAt: Math.min(nowMs + maxWindowMs, parsed.resetAtMs + maxWindowMs),
      consecutiveAutoResumes: streak,
      reason: parsed.reason,
      limitKind: parsed.limitKind,
      ...(parsed.tpmLimitTokens !== undefined ? { tpmLimitTokens: parsed.tpmLimitTokens } : {}),
      updatedAt: nowMs,
    };
    store.plans[input.sessionId] = plan;
    persist();
    scheduleNextWakeup();
    return { action: "scheduled", plan: { ...plan } };
  };

  const recordRunSucceeded = (sessionId: string): void => {
    if (!sessionId) return;
    let changed = false;
    if (store.sessionStreaks[sessionId]) {
      delete store.sessionStreaks[sessionId];
      changed = true;
    }
    const existing = store.plans[sessionId];
    if (existing && (existing.status === "scheduled" || existing.status === "tripped")) {
      delete store.plans[sessionId];
      changed = true;
    }
    if (changed) {
      persist();
      scheduleNextWakeup();
    }
  };

  const cancelSession = (sessionId: string, reason: UsageLimitCancelReason): boolean => {
    if (!sessionId) return false;
    bumpEpoch(sessionId);
    let changed = false;
    const existing = store.plans[sessionId];
    if (existing && (existing.status === "scheduled" || existing.status === "resuming")) {
      existing.status = "cancelled";
      existing.cancelledReason = reason;
      existing.updatedAt = nowFn();
      changed = true;
    }
    if (
      (reason === "user_stop" || reason === "user_message" || reason === "session_forgotten")
      && store.sessionStreaks[sessionId]
    ) {
      delete store.sessionStreaks[sessionId];
      changed = true;
    }
    if (changed) {
      persist();
      scheduleNextWakeup();
    }
    return changed;
  };

  const hasPendingRecovery = (sessionId: string): boolean => {
    const plan = store.plans[sessionId];
    if (!plan) return false;
    if (plan.status !== "scheduled" && plan.status !== "resuming") return false;
    return nowFn() <= plan.expiresAt;
  };

  const runSweepIteration = async (): Promise<UsageLimitSweepResult> => {
    const summary: UsageLimitSweepResult = {
      checked: 0,
      resumed: 0,
      compacted: 0,
      expired: 0,
      tripped: 0,
      skipped: 0,
      failed: 0,
    };
    const enabled = isEnabled();
    const candidates = Object.values(store.plans).filter((plan) => plan.status === "scheduled" || plan.status === "resuming");

    for (const plan of candidates) {
      if (stopped) break;
      summary.checked += 1;
      const nowMs = nowFn();

      if (
        nowMs > plan.expiresAt
        || nowMs - plan.armedAt > maxWindowMs
        || nowMs - plan.resetAt > maxWindowMs
      ) {
        plan.status = "expired";
        plan.updatedAt = nowMs;
        persist();
        summary.expired += 1;
        continue;
      }

      if (plan.status === "resuming") {
        summary.skipped += 1;
        continue;
      }

      if (!enabled) {
        summary.skipped += 1;
        continue;
      }

      if (nowMs < plan.wakeAt) {
        summary.skipped += 1;
        continue;
      }

      if (store.dispatchedCommandIds.includes(plan.commandId)) {
        plan.status = "resumed";
        plan.updatedAt = nowMs;
        persist();
        summary.skipped += 1;
        continue;
      }

      const currentStreak = store.sessionStreaks[plan.sessionId]?.consecutiveAutoResumes ?? plan.consecutiveAutoResumes;
      if (currentStreak >= maxConsecutive) {
        plan.status = "tripped";
        plan.consecutiveAutoResumes = currentStreak;
        plan.updatedAt = nowMs;
        persist();
        summary.tripped += 1;
        continue;
      }

      const existingLive = getLiveSession(plan.sessionId);
      if (existingLive?.isAlive() && existingLive.isRunning()) {
        plan.status = "cancelled";
        plan.cancelledReason = "already_running";
        plan.updatedAt = nowMs;
        persist();
        summary.skipped += 1;
        continue;
      }

      const epochAtStart = getEpoch(plan.sessionId);
      const isCancelledNow = () =>
        stopped
        || getEpoch(plan.sessionId) !== epochAtStart
        || store.plans[plan.sessionId]?.status === "cancelled";

      // Record commandId and streak BEFORE async dispatch for strict at-most-once idempotency.
      const nextStreak = currentStreak + 1;
      store.dispatchedCommandIds.push(plan.commandId);
      store.sessionStreaks[plan.sessionId] = {
        consecutiveAutoResumes: nextStreak,
        updatedAt: nowMs,
      };
      plan.status = "resuming";
      plan.consecutiveAutoResumes = nextStreak;
      plan.dispatchedAt = nowMs;
      plan.updatedAt = nowMs;
      persist();

      try {
        let session = existingLive?.isAlive() ? existingLive : undefined;
        if (!session) {
          const inflight = getInflightLock(plan.sessionId);
          if (inflight) {
            session = (await inflight).session;
          } else {
            const file = (plan.sessionFile && existsSync(plan.sessionFile))
              ? plan.sessionFile
              : await resolveSessionFile(plan.sessionId);
            if (isCancelledNow()) {
              summary.skipped += 1;
              continue;
            }
            if (!file) {
              plan.status = "failed";
              plan.updatedAt = nowFn();
              persist();
              summary.failed += 1;
              continue;
            }
            plan.sessionFile = file;
            session = (await startSession(plan.sessionId, file, undefined)).session;
          }
        }

        if (isCancelledNow()) {
          summary.skipped += 1;
          continue;
        }
        await session.waitUntilReady();
        if (isCancelledNow()) {
          summary.skipped += 1;
          continue;
        }
        if (!session.isAlive() || session.isRunning()) {
          plan.status = "cancelled";
          plan.cancelledReason = "already_running";
          plan.updatedAt = nowFn();
          persist();
          summary.skipped += 1;
          continue;
        }

        const contextUsage = session.getContextUsage?.() ?? null;
        const autoCompactionEnabled = session.isAutoCompactionEnabled?.() !== false;
        if (shouldCompactBeforeUsageLimitResume({
          limitKind: plan.limitKind,
          tpmLimitTokens: plan.tpmLimitTokens,
          contextUsage,
          autoCompactionEnabled,
        })) {
          try {
            await session.send({
              type: "compact",
              customInstructions:
                "Preserve current task goal, exact modified files, verification state, active locks, and next steps concisely to reduce input token load below TPM rate limits.",
            });
            plan.compactedBeforeResume = true;
            plan.updatedAt = nowFn();
            persist();
            summary.compacted = (summary.compacted ?? 0) + 1;
          } catch (compactError) {
            const compactRateLimit = parseUsageLimitError(compactError, nowFn(), maxWindowMs);
            logger.warn?.(
              `[agent-web] usage-limit pre-resume compaction failed: ${compactError instanceof Error ? compactError.message : String(compactError)}`,
            );
            if (compactRateLimit) {
              if (!isCancelledNow() && store.plans[plan.sessionId] === plan) {
                plan.status = "failed";
                plan.updatedAt = nowFn();
                persist();
              }
              summary.failed += 1;
              continue;
            }
          }
          if (isCancelledNow()) {
            summary.skipped += 1;
            continue;
          }
          if (!session.isAlive() || session.isRunning()) {
            plan.status = "cancelled";
            plan.cancelledReason = "already_running";
            plan.updatedAt = nowFn();
            persist();
            summary.skipped += 1;
            continue;
          }
        }

        await session.send({
          type: "prompt",
          message: AUTO_RESUME_PROMPT_TEXT,
          internalAutoResume: true,
          usageLimitRecoveryCommandId: plan.commandId,
        });

        if (store.plans[plan.sessionId] === plan && plan.status === "resuming") {
          plan.status = "resumed";
          plan.updatedAt = nowFn();
          persist();
        }
        summary.resumed += 1;
      } catch (error) {
        if (!isCancelledNow() && store.plans[plan.sessionId] === plan) {
          plan.status = "failed";
          plan.updatedAt = nowFn();
          persist();
        }
        logger.warn?.(
          `[agent-web] usage-limit auto-resume dispatch failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        summary.failed += 1;
      }
    }

    scheduleNextWakeup();
    return summary;
  };

  const sweepNow = (): Promise<UsageLimitSweepResult> => {
    if (stopped) {
      return Promise.resolve({ checked: 0, resumed: 0, expired: 0, tripped: 0, skipped: 0, failed: 0 });
    }
    if (activeSweep) {
      resweepRequested = true;
      return activeSweep;
    }
    activeSweep = (async () => {
      let result = await runSweepIteration();
      while (resweepRequested && !stopped) {
        resweepRequested = false;
        result = await runSweepIteration();
      }
      return result;
    })().finally(() => {
      activeSweep = null;
    });
    return activeSweep;
  };

  const start = () => {
    if (alive) return;
    stopped = false;
    alive = true;
    store = readStoreFile(stateFile);
    scheduleNextWakeup();
    void sweepNow();
  };

  const stop = () => {
    stopped = true;
    alive = false;
    clearWakeupTimer();
  };

  return {
    start,
    stop,
    isAlive: () => alive && !stopped,
    recordFailure,
    recordRunSucceeded,
    cancelSession,
    hasPendingRecovery,
    getPlan: (sessionId: string) => {
      const plan = store.plans[sessionId];
      return plan ? { ...plan } : null;
    },
    listPlans: () => Object.values(store.plans).map((plan) => ({ ...plan })),
    sweepNow,
  };
}

const USAGE_LIMIT_RECOVERY_KEY: symbol = Symbol.for("pi-web.usageLimitRecovery.v1");

function getOrCreateGlobalManager(options?: UsageLimitRecoveryOptions): UsageLimitRecoveryManager {
  const host = globalThis as Record<symbol, UsageLimitRecoveryManager | undefined>;
  if (!host[USAGE_LIMIT_RECOVERY_KEY]) {
    host[USAGE_LIMIT_RECOVERY_KEY] = createUsageLimitRecoveryManager(options);
  }
  return host[USAGE_LIMIT_RECOVERY_KEY]!;
}

export function getUsageLimitRecoveryManager(): UsageLimitRecoveryManager | undefined {
  return (globalThis as Record<symbol, UsageLimitRecoveryManager | undefined>)[USAGE_LIMIT_RECOVERY_KEY];
}

export function startUsageLimitRecoveryWorker(options?: UsageLimitRecoveryOptions): UsageLimitRecoveryManager {
  const existing = getUsageLimitRecoveryManager();
  if (existing?.isAlive()) return existing;
  const manager = options
    ? createUsageLimitRecoveryManager(options)
    : getOrCreateGlobalManager();
  (globalThis as Record<symbol, UsageLimitRecoveryManager | undefined>)[USAGE_LIMIT_RECOVERY_KEY] = manager;
  manager.start();
  return manager;
}

export function stopUsageLimitRecoveryWorker(): void {
  const host = globalThis as Record<symbol, UsageLimitRecoveryManager | undefined>;
  host[USAGE_LIMIT_RECOVERY_KEY]?.stop();
  host[USAGE_LIMIT_RECOVERY_KEY] = undefined;
}

export function recordUsageLimitFailure(input: RecordUsageLimitFailureInput): RecordUsageLimitFailureOutcome {
  if (!isUsageLimitAutoResumeEnabled()) {
    return { action: "ignored", reason: "disabled" };
  }
  return getOrCreateGlobalManager().recordFailure(input);
}

export interface RecordUsageLimitFailureWithFallbackInput extends RecordUsageLimitFailureInput {
  provider?: string | null;
  modelId?: string | null;
  getLocks?: WorkbuddyUsageLimitFallbackInput["getLocks"];
}

export async function recordUsageLimitFailureWithFallback(
  input: RecordUsageLimitFailureWithFallbackInput,
): Promise<RecordUsageLimitFailureOutcome> {
  const syncOutcome = recordUsageLimitFailure(input);
  if (syncOutcome.action !== "ignored" || syncOutcome.reason !== "no_explicit_reset_window") {
    return syncOutcome;
  }
  const fallback = await resolveWorkbuddyUsageLimitFallback({
    provider: input.provider,
    modelId: input.modelId,
    errorMessage: input.error,
    nowMs: input.runCompletedAt ?? Date.now(),
    getLocks: input.getLocks,
  });
  if (!fallback) return syncOutcome;
  return recordUsageLimitFailure({
    ...input,
    error: {
      status: 429,
      resetAt: fallback.resetAtMs,
      message: fallback.reason,
    },
  });
}

export function recordUsageLimitRunSucceeded(sessionId: string): void {
  getUsageLimitRecoveryManager()?.recordRunSucceeded(sessionId);
}

export function cancelUsageLimitRecovery(sessionId: string, reason: UsageLimitCancelReason): boolean {
  return getUsageLimitRecoveryManager()?.cancelSession(sessionId, reason) ?? false;
}

export function hasPendingUsageLimitRecovery(sessionId: string): boolean {
  return getUsageLimitRecoveryManager()?.hasPendingRecovery(sessionId) ?? false;
}
