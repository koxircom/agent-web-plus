import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { AgentUsage } from "../types";
import { readPersistedPricingCatalogSync } from "../pricing-catalog-store";
import {
  calculateTokenCostUsd,
  isPositivePricingRate,
  resolvePricingRateFromMap,
  type PricingRate,
} from "../token-cost-pricing";

export interface AcpDbTurnUsage {
  turnIndex: number;
  modelId?: string;
  usage?: AgentUsage;
  startedAt?: number;
  completedAt?: number;
  generationDurationMs?: number;
  decodeDurationMs?: number;
  decodeOutputTokens?: number;
  ttftMs?: number;
  generationStepCount?: number;
}

export interface AcpConversationDbUsage {
  turns: AcpDbTurnUsage[];
  latestContextTokens: number;
  lastModelId?: string;
}

type ProtoField =
  | { fn: number; wt: 0; val: number }
  | { fn: number; wt: 2; val: Uint8Array }
  | { fn: number; wt: 1 | 5; val: Uint8Array };

interface SqliteStatement {
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
}

interface SqliteDb {
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
}

let cachedSqliteMod: { DatabaseSync?: new (path: string, opts?: { readOnly?: boolean }) => SqliteDb } | null = null;

function getDatabaseSyncCtor(): (new (path: string, opts?: { readOnly?: boolean }) => SqliteDb) | null {
  if (!cachedSqliteMod) {
    try {
      const proc = process as unknown as { getBuiltinModule?: (id: string) => unknown };
      const builtin = typeof proc.getBuiltinModule === "function"
        ? proc.getBuiltinModule(["node", "sqlite"].join(":"))
        : undefined;
      if (builtin && typeof builtin === "object" && "DatabaseSync" in builtin) {
        cachedSqliteMod = builtin as {
          DatabaseSync?: new (path: string, opts?: { readOnly?: boolean }) => SqliteDb;
        };
      } else {
        const req = createRequire(import.meta.url);
        cachedSqliteMod = req(["node", "sqlite"].join(":")) as {
          DatabaseSync?: new (path: string, opts?: { readOnly?: boolean }) => SqliteDb;
        };
      }
    } catch {
      cachedSqliteMod = {};
    }
  }
  return cachedSqliteMod.DatabaseSync ?? null;
}

function readVarint(buf: Uint8Array, start: number): { value: number; next: number } | null {
  let value = 0;
  let multiplier = 1;
  let i = start;
  while (i < buf.length && i - start < 10) {
    const byte = buf[i]!;
    i += 1;
    value += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) {
      return { value, next: i };
    }
    multiplier *= 128;
  }
  return null;
}

function parseProtoFields(buf: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let i = 0;
  while (i < buf.length) {
    const tagRes = readVarint(buf, i);
    if (!tagRes || tagRes.value <= 0) break;
    i = tagRes.next;
    const fn = Math.floor(tagRes.value / 8);
    const wt = tagRes.value % 8;
    if (wt === 0) {
      const valRes = readVarint(buf, i);
      if (!valRes) break;
      i = valRes.next;
      fields.push({ fn, wt: 0, val: valRes.value });
    } else if (wt === 2) {
      const lenRes = readVarint(buf, i);
      if (!lenRes || lenRes.value < 0 || i + lenRes.value > buf.length) {
        if (!lenRes) break;
        const nextIdx = lenRes.next;
        if (nextIdx + lenRes.value > buf.length) break;
        fields.push({ fn, wt: 2, val: buf.subarray(nextIdx, nextIdx + lenRes.value) });
        i = nextIdx + lenRes.value;
      } else {
        const nextIdx = lenRes.next;
        if (nextIdx + lenRes.value > buf.length) break;
        fields.push({ fn, wt: 2, val: buf.subarray(nextIdx, nextIdx + lenRes.value) });
        i = nextIdx + lenRes.value;
      }
    } else if (wt === 5) {
      if (i + 4 > buf.length) break;
      fields.push({ fn, wt: 5, val: buf.subarray(i, i + 4) });
      i += 4;
    } else if (wt === 1) {
      if (i + 8 > buf.length) break;
      fields.push({ fn, wt: 1, val: buf.subarray(i, i + 8) });
      i += 8;
    } else {
      break;
    }
  }
  return fields;
}

const MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]{2,64}$/i;
const MIN_VALID_EPOCH_MS = Date.UTC(2020, 0, 1);
const MAX_VALID_EPOCH_MS = Date.UTC(2100, 0, 1);

function parseProtoTimestampMs(buf: Uint8Array): number | undefined {
  if (buf.length < 2 || buf.length > 24) return undefined;
  const fields = parseProtoFields(buf);
  if (fields.length === 0) return undefined;
  let seconds = 0;
  let nanos = 0;
  for (const f of fields) {
    if (f.wt !== 0) return undefined;
    if (f.fn === 1) seconds = f.val;
    else if (f.fn === 2) nanos = f.val;
    else return undefined;
  }
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return undefined;
  const clampedNanos = Math.max(0, Math.min(999_999_999, nanos));
  const ms = seconds * 1000 + Math.floor(clampedNanos / 1_000_000);
  if (!Number.isFinite(ms) || ms < MIN_VALID_EPOCH_MS || ms > MAX_VALID_EPOCH_MS) return undefined;
  return ms;
}

function extractStepMetadataTimestamps(topFields: ProtoField[]): { createdAt?: number; firstTokenAt?: number; completedAt?: number } {
  let fn1: number | undefined;
  let fn6: number | undefined;
  let fn7: number | undefined;
  let fn8: number | undefined;
  for (const tf of topFields) {
    if (tf.wt !== 2) continue;
    if (tf.fn === 1) fn1 = parseProtoTimestampMs(tf.val) ?? fn1;
    else if (tf.fn === 6) fn6 = parseProtoTimestampMs(tf.val) ?? fn6;
    else if (tf.fn === 7) fn7 = parseProtoTimestampMs(tf.val) ?? fn7;
    else if (tf.fn === 8) fn8 = parseProtoTimestampMs(tf.val) ?? fn8;
  }
  const createdAt = fn1 ?? fn6 ?? fn7 ?? fn8;
  const completedAt = fn8 ?? fn7 ?? fn6 ?? fn1;
  return { createdAt, firstTokenAt: fn6, completedAt };
}

function extractModelMappingsFromProto(
  buf: Uint8Array,
  modelByEnum: Map<number, string>,
  fallbackModels: string[],
  depth = 0,
): void {
  if (depth > 2 || buf.length === 0) return;
  const fields = parseProtoFields(buf);
  let foundModelId: string | undefined;
  let foundModelEnum: number | undefined;

  for (const field of fields) {
    if (field.fn === 19 && field.wt === 2 && field.val.length >= 3 && field.val.length <= 64) {
      const text = Buffer.from(field.val).toString("utf8").trim();
      if (MODEL_ID_RE.test(text) && (text.includes("-") || text.includes("/"))) {
        foundModelId = text;
        if (!fallbackModels.includes(text)) fallbackModels.push(text);
      }
    } else if (field.fn === 17 && field.wt === 2 && field.val.length > 0) {
      const inner17 = parseProtoFields(field.val);
      for (const f17 of inner17) {
        if (f17.fn === 2 && f17.wt === 2 && f17.val.length > 0) {
          const inner2 = parseProtoFields(f17.val);
          for (const f2 of inner2) {
            if (f2.fn === 1 && f2.wt === 0 && Number.isSafeInteger(f2.val) && f2.val > 0) {
              foundModelEnum = f2.val;
              break;
            }
          }
        }
      }
    }
  }

  if (foundModelEnum !== undefined && foundModelId) {
    modelByEnum.set(foundModelEnum, foundModelId);
  }

  if (depth < 2) {
    for (const field of fields) {
      if (field.wt === 2 && field.val.length >= 20 && field.fn !== 17 && field.fn !== 19) {
        extractModelMappingsFromProto(field.val, modelByEnum, fallbackModels, depth + 1);
      }
    }
  }
}

export function resolveAcpPricingRate(modelId?: string | null): PricingRate | null {
  const normalized = typeof modelId === "string" ? modelId.trim() : "";
  if (!normalized) return null;
  const pricingMap = readPersistedPricingCatalogSync();
  return (
    resolvePricingRateFromMap(pricingMap, normalized, "antigravity-acp")
    ?? resolvePricingRateFromMap(pricingMap, normalized, undefined)
  );
}

export function enrichAcpUsageWithCost(usage: AgentUsage, modelId?: string | null): AgentUsage {
  const recordedTotal = usage.cost?.total;
  if (typeof recordedTotal === "number" && Number.isFinite(recordedTotal) && recordedTotal > 0) {
    return usage;
  }
  const rate = resolveAcpPricingRate(modelId);
  if (!rate || !isPositivePricingRate(rate)) return usage;
  const input = Math.max(0, usage.input ?? 0);
  const output = Math.max(0, usage.output ?? 0);
  const cacheRead = Math.max(0, usage.cacheRead ?? 0);
  const cacheWrite = Math.max(0, usage.cacheWrite ?? 0);
  const inputCost = (input * rate.input) / 1_000_000;
  const outputCost = (output * rate.output) / 1_000_000;
  const cacheReadCost = (cacheRead * rate.cacheRead) / 1_000_000;
  const cacheWriteCost = (cacheWrite * rate.cacheWrite) / 1_000_000;
  const total = calculateTokenCostUsd(usage, rate) ?? (inputCost + outputCost + cacheReadCost + cacheWriteCost);
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    cost: {
      input: inputCost,
      output: outputCost,
      cacheRead: cacheReadCost,
      cacheWrite: cacheWriteCost,
      total,
    },
  };
}

export function resolveAcpConversationDbPath(homeDir: string, rawSessionId: string): string | null {
  if (!homeDir || !rawSessionId) return null;
  const cliPath = join(homeDir, ".gemini", "antigravity-cli", "conversations", `${rawSessionId}.db`);
  if (existsSync(cliPath)) return cliPath;
  const acpPath = join(homeDir, ".gemini", "antigravity-acp", "conversations", `${rawSessionId}.db`);
  if (existsSync(acpPath)) return acpPath;
  return null;
}

export interface AcpConversationDbFingerprint {
  mtimeMs: number;
  size: number;
}

export function readAcpConversationDbFingerprint(
  homeDir: string,
  rawSessionId: string,
): AcpConversationDbFingerprint | null {
  const dbPath = resolveAcpConversationDbPath(homeDir, rawSessionId);
  if (!dbPath) return null;
  try {
    const main = statSync(dbPath);
    let mtimeMs = Math.trunc(main.mtimeMs);
    let size = main.size;
    for (const suffix of ["-wal", "-journal"]) {
      const walPath = `${dbPath}${suffix}`;
      if (existsSync(walPath)) {
        try {
          const wal = statSync(walPath);
          if (wal.size > 0) {
            mtimeMs = Math.max(mtimeMs, Math.trunc(wal.mtimeMs));
            size += wal.size;
          }
        } catch {
          // Ignore transient WAL race
        }
      }
    }
    return { mtimeMs, size };
  } catch {
    return null;
  }
}

export interface AcpHiddenStepError {
  kind: "quota" | "thinking_signature" | "validation" | "network" | "error";
  message: string;
}

/**
 * Ported from T3 Code's AntigravityTurnOutcome.ts: agy acp can mask upstream
 * API errors (quota, 5xx, stream idle timeout, invalid thinking signature) as a
 * normal end_turn. Inspect the latest Cortex step in the read-only SQLite DB
 * when a turn finishes without visible assistant text.
 */
export function readAcpConversationDbLastStepError(
  homeDir: string,
  rawSessionId: string,
  afterStepIdx?: number,
): AcpHiddenStepError | null {
  const dbPath = resolveAcpConversationDbPath(homeDir, rawSessionId);
  if (!dbPath) return null;
  const DatabaseSync = getDatabaseSyncCtor();
  if (!DatabaseSync) return null;
  let db: SqliteDb | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.prepare("PRAGMA busy_timeout = 100").all();
    } catch {
      // Ignore pragma failures on strict read-only handles
    }
    const rows = db.prepare(
      "SELECT idx, step_type, substr(step_payload, 1, 8192) AS payload FROM steps ORDER BY idx DESC LIMIT 1",
    ).all();
    const row = rows[0];
    if (!row) return null;
    if (typeof afterStepIdx === "number" && Number.isFinite(afterStepIdx) && Number(row.idx) <= afterStepIdx) {
      return null;
    }
    if (Number(row.step_type) !== 17) return null;
    const raw = row.payload;
    const text = raw instanceof Uint8Array
      ? Buffer.from(raw).toString("utf8").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]+/g, " ").trim()
      : typeof raw === "string"
        ? raw.trim()
        : "";
    if (!text) return { kind: "error", message: "Antigravity 模型调用返回异常错误步骤（未输出正文）。" };
    if (/QUOTA_EXHAUSTED|RESOURCE_EXHAUSTED|quotaReset|Resets in/i.test(text)) {
      return { kind: "quota", message: `Antigravity 配额受限：${text.slice(0, 260)}` };
    }
    if (/INVALID_THINKING_SIGNATURE|thinking signature/i.test(text)) {
      return { kind: "thinking_signature", message: "Antigravity 思考签名校验失效，建议新建会话继续。" };
    }
    if (/VALIDATION_REQUIRED|validation_url/i.test(text)) {
      return { kind: "validation", message: `Antigravity 账号需要验证：${text.slice(0, 260)}` };
    }
    if (/STREAM_IDLE_TIMEOUT|unexpected EOF|ECONNRESET|ETIMEDOUT|network/i.test(text)) {
      return { kind: "network", message: `Antigravity 上游流连接中断：${text.slice(0, 220)}` };
    }
    return { kind: "error", message: text.slice(0, 300) };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

export interface AcpConversationDbTurnOutcome {
  maxIdx: number;
  plannerFinal: boolean;
  stepError: AcpHiddenStepError | null;
}

function classifyAcpErrorPayload(raw: unknown): AcpHiddenStepError {
  const text = raw instanceof Uint8Array
    ? Buffer.from(raw).toString("utf8").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]+/g, " ").trim()
    : typeof raw === "string"
      ? raw.trim()
      : "";
  if (!text) return { kind: "error", message: "Antigravity 模型调用返回异常错误步骤（未输出正文）。" };
  if (/QUOTA_EXHAUSTED|RESOURCE_EXHAUSTED|quotaReset|Resets in/i.test(text)) {
    return { kind: "quota", message: `Antigravity 配额受限：${text.slice(0, 260)}` };
  }
  if (/INVALID_THINKING_SIGNATURE|thinking signature/i.test(text)) {
    return { kind: "thinking_signature", message: "Antigravity 思考签名校验失效，建议新建会话继续。" };
  }
  if (/VALIDATION_REQUIRED|validation_url/i.test(text)) {
    return { kind: "validation", message: `Antigravity 账号需要验证：${text.slice(0, 260)}` };
  }
  if (/STREAM_IDLE_TIMEOUT|unexpected EOF|ECONNRESET|ETIMEDOUT|network/i.test(text)) {
    return { kind: "network", message: `Antigravity 上游流连接中断：${text.slice(0, 220)}` };
  }
  return { kind: "error", message: text.slice(0, 300) };
}

/**
 * Check if a Cortex PlannerResponse step protobuf payload contains any tool_calls
 * (field 3 on CortexStepPlannerResponse). Ported from T3 Code AntigravityTurnOutcome.ts.
 */
function plannerStepPayloadHasToolCalls(payload: unknown): boolean {
  if (!(payload instanceof Uint8Array) || payload.length === 0) return false;
  try {
    const topFields = parseProtoFields(payload);
    for (const tf of topFields) {
      // CortexStep.planner_response is field 25 (length-delimited), or direct PlannerResponse message
      if (tf.fn === 25 && tf.wt === 2 && tf.val.length > 0) {
        const inner = parseProtoFields(tf.val);
        if (inner.some((f) => f.fn === 3 && f.wt === 2 && f.val.length > 0)) return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function readAcpConversationDbMaxStepIdx(
  homeDir: string,
  rawSessionId: string,
): number {
  const dbPath = resolveAcpConversationDbPath(homeDir, rawSessionId);
  if (!dbPath) return -1;
  const DatabaseSync = getDatabaseSyncCtor();
  if (!DatabaseSync) return -1;
  let db: SqliteDb | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    try { db.prepare("PRAGMA busy_timeout = 100").all(); } catch {}
    const rows = db.prepare("SELECT COALESCE(MAX(idx), -1) AS max_idx FROM steps").all();
    const val = Number(rows[0]?.max_idx);
    return Number.isFinite(val) ? val : -1;
  } catch {
    return -1;
  } finally {
    try { db?.close(); } catch {}
  }
}

/**
 * Ported from T3 Code AntigravityTurnOutcome.ts: verify whether a silent prompt
 * after usage_update has already reached Cortex terminal state (step_type=15
 * PlannerResponse + status=3 DONE with no tool_calls, or step_type=17 Error).
 */
export function readAcpConversationDbOutcomeAfter(
  homeDir: string,
  rawSessionId: string,
  afterIdx: number,
): AcpConversationDbTurnOutcome | null {
  const dbPath = resolveAcpConversationDbPath(homeDir, rawSessionId);
  if (!dbPath) return null;
  const DatabaseSync = getDatabaseSyncCtor();
  if (!DatabaseSync) return null;
  let db: SqliteDb | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    try { db.prepare("PRAGMA busy_timeout = 100").all(); } catch {}
    let rows: Array<Record<string, unknown>> = [];
    try {
      rows = db.prepare(
        "SELECT idx, step_type, status, step_format, substr(step_payload, 1, 16384) AS payload FROM steps WHERE idx > ? ORDER BY idx DESC LIMIT 1",
      ).all(afterIdx);
    } catch {
      rows = db.prepare(
        "SELECT idx, step_type, status, substr(step_payload, 1, 16384) AS payload FROM steps WHERE idx > ? ORDER BY idx DESC LIMIT 1",
      ).all(afterIdx);
    }
    const row = rows[0];
    if (!row) return null;
    const idx = Number(row.idx);
    const stepType = Number(row.step_type);
    const status = Number(row.status);
    const stepFormat = row.step_format !== undefined && row.step_format !== null ? Number(row.step_format) : 0;
    if (stepType === 17) {
      return {
        maxIdx: Number.isFinite(idx) ? idx : afterIdx,
        plannerFinal: false,
        stepError: classifyAcpErrorPayload(row.payload),
      };
    }
    const isPlannerDone = stepType === 15 && status === 3 && stepFormat === 0;
    const hasTools = isPlannerDone ? plannerStepPayloadHasToolCalls(row.payload) : false;
    return {
      maxIdx: Number.isFinite(idx) ? idx : afterIdx,
      plannerFinal: isPlannerDone && !hasTools,
      stepError: null,
    };
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
  }
}

export function readAcpConversationDbUsage(
  homeDir: string,
  rawSessionId: string,
): AcpConversationDbUsage | null {
  const dbPath = resolveAcpConversationDbPath(homeDir, rawSessionId);
  if (!dbPath) return null;
  const DatabaseSync = getDatabaseSyncCtor();
  if (!DatabaseSync) return null;

  let db: SqliteDb | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const modelByEnum = new Map<number, string>();
    const fallbackModels: string[] = [];
    try {
      const genRows = db.prepare("SELECT data FROM gen_metadata").all();
      for (const row of genRows) {
        if (row.data instanceof Uint8Array && row.data.length > 0) {
          extractModelMappingsFromProto(row.data, modelByEnum, fallbackModels);
        }
      }
    } catch {
      // Best-effort model extraction; fallback model still works.
    }

    const stepRows = db.prepare("SELECT idx, step_type, metadata FROM steps ORDER BY idx").all();
    const turnsByIndex = new Map<number, {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      modelId?: string;
      startedAt?: number;
      completedAt?: number;
      generationDurationMs: number;
      decodeDurationMs: number;
      decodeOutputTokens: number;
      ttftTotalMs: number;
      ttftStepCount: number;
      generationStepCount: number;
    }>();
    const ensureTurnAcc = (idx: number) => {
      let acc = turnsByIndex.get(idx);
      if (!acc) {
        acc = {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          generationDurationMs: 0,
          decodeDurationMs: 0,
          decodeOutputTokens: 0,
          ttftTotalMs: 0,
          ttftStepCount: 0,
          generationStepCount: 0,
        };
        turnsByIndex.set(idx, acc);
      }
      return acc;
    };
    let currentTurnIndex = -1;
    let latestContextTokens = 0;
    let lastModelId: string | undefined;

    for (const row of stepRows) {
      const stepType = typeof row.step_type === "number" ? row.step_type : Number(row.step_type ?? 0);
      const meta = row.metadata;
      const topFields = meta instanceof Uint8Array && meta.length > 0 ? parseProtoFields(meta) : null;
      const stepTimes = topFields ? extractStepMetadataTimestamps(topFields) : null;

      if (stepType === 14) {
        currentTurnIndex += 1;
        const acc = ensureTurnAcc(currentTurnIndex);
        if (stepTimes?.createdAt && (!acc.startedAt || stepTimes.createdAt < acc.startedAt)) {
          acc.startedAt = stepTimes.createdAt;
        }
        continue;
      }

      if (!topFields) continue;
      if (stepTimes?.createdAt || stepTimes?.completedAt) {
        const targetIdx = Math.max(0, currentTurnIndex);
        const acc = ensureTurnAcc(targetIdx);
        const startCandidate = stepTimes.createdAt ?? stepTimes.completedAt;
        if (!acc.startedAt && startCandidate) {
          acc.startedAt = startCandidate;
        }
        const endCandidate = stepTimes.completedAt ?? stepTimes.createdAt;
        if (endCandidate && (!acc.completedAt || endCandidate > acc.completedAt)) {
          acc.completedAt = endCandidate;
        }
      }

      let recordedStepTiming = false;
      for (const tf of topFields) {
        if (tf.fn !== 9 || tf.wt !== 2 || tf.val.length === 0) continue;
        const inner = parseProtoFields(tf.val);
        let modelEnum: number | undefined;
        let stepInput = 0;
        let stepOutput = 0;
        let stepCacheRead = 0;
        let stepCacheWrite = 0;
        for (const f of inner) {
          if (f.wt !== 0) continue;
          if (f.fn === 1) modelEnum = f.val;
          else if (f.fn === 2) stepInput = f.val;
          else if (f.fn === 3) stepOutput = f.val;
          else if (f.fn === 4) stepCacheWrite = f.val;
          else if (f.fn === 5) stepCacheRead = f.val;
        }
        const stepTotal = stepInput + stepOutput + stepCacheRead + stepCacheWrite;
        if (stepTotal <= 0) continue;

        const targetIdx = Math.max(0, currentTurnIndex);
        const acc = ensureTurnAcc(targetIdx);
        acc.input += stepInput;
        acc.output += stepOutput;
        acc.cacheRead += stepCacheRead;
        acc.cacheWrite += stepCacheWrite;

        if (!recordedStepTiming && stepOutput > 0 && stepTimes?.createdAt && stepTimes?.completedAt && stepTimes.completedAt > stepTimes.createdAt) {
          recordedStepTiming = true;
          const e2eMs = stepTimes.completedAt - stepTimes.createdAt;
          acc.generationDurationMs += e2eMs;
          acc.generationStepCount += 1;
          if (stepTimes.firstTokenAt && stepTimes.firstTokenAt > stepTimes.createdAt && stepTimes.completedAt >= stepTimes.firstTokenAt) {
            acc.ttftTotalMs += stepTimes.firstTokenAt - stepTimes.createdAt;
            acc.ttftStepCount += 1;
            const decodeMs = stepTimes.completedAt - stepTimes.firstTokenAt;
            if (decodeMs >= 250 && stepOutput >= 20) {
              acc.decodeDurationMs += decodeMs;
              acc.decodeOutputTokens += stepOutput;
            }
          }
        }

        const mappedModel = (modelEnum !== undefined ? modelByEnum.get(modelEnum) : undefined)
          ?? (fallbackModels.length === 1 ? fallbackModels[0] : undefined);
        if (mappedModel) {
          acc.modelId = mappedModel;
          lastModelId = mappedModel;
        }
        latestContextTokens = stepInput + stepCacheRead + stepOutput;
      }
    }

    const turns: AcpDbTurnUsage[] = [];
    for (const [turnIndex, acc] of Array.from(turnsByIndex.entries()).sort((a, b) => a[0] - b[0])) {
      const total = acc.input + acc.output + acc.cacheRead + acc.cacheWrite;
      const startedAt = acc.startedAt && acc.startedAt > 0 ? acc.startedAt : undefined;
      const completedAt = acc.completedAt && acc.completedAt > 0 && (!startedAt || acc.completedAt >= startedAt)
        ? acc.completedAt
        : undefined;
      if (total <= 0 && !startedAt && !completedAt) continue;
      let enrichedUsage: AgentUsage | undefined;
      if (total > 0) {
        const rawUsage: AgentUsage = {
          input: acc.input,
          output: acc.output,
          cacheRead: acc.cacheRead,
          cacheWrite: acc.cacheWrite,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        };
        enrichedUsage = enrichAcpUsageWithCost(rawUsage, acc.modelId);
      }
      const ttftMs = acc.ttftStepCount > 0 ? Math.round(acc.ttftTotalMs / acc.ttftStepCount) : undefined;
      turns.push({
        turnIndex,
        ...(acc.modelId ? { modelId: acc.modelId } : {}),
        ...(enrichedUsage ? { usage: enrichedUsage } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(acc.generationDurationMs > 0 ? { generationDurationMs: acc.generationDurationMs } : {}),
        ...(acc.decodeDurationMs >= 250 && acc.decodeOutputTokens > 0
          ? { decodeDurationMs: acc.decodeDurationMs, decodeOutputTokens: acc.decodeOutputTokens }
          : {}),
        ...(ttftMs && ttftMs > 0 ? { ttftMs } : {}),
        ...(acc.generationStepCount > 0 ? { generationStepCount: acc.generationStepCount } : {}),
      });
    }

    if (turns.length === 0) return null;
    return {
      turns,
      latestContextTokens,
      ...(lastModelId ? { lastModelId } : {}),
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close failures on read-only handles.
    }
  }
}
