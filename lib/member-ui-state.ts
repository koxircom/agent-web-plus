import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import mutex from "./agent-state-mutex.cjs";
import { writePrivateFileAtomicSync } from "./atomic-file";
import {
  ModelsConfigReadError,
  ModelsConfigWriteError,
} from "./models-config-store";

const { withAgentStateLock, withAgentStateLockSync } = mutex as {
  withAgentStateLock<T>(dir: string, fn: () => T, options?: { timeoutMs?: number }): Promise<T>;
  withAgentStateLockSync<T>(dir: string, fn: () => T): T;
};

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._@-]{0,63}$/;

export const USER_UI_STATE_KEYS = [
  "archivedSessions",
  "archivedRevision",
  "pinnedSessions",
  "pinnedRevision",
  "sessionTagsDefinitions",
  "sessionTagMappings",
  "sessionTagsRevision",
  "sessionColors",
  "sessionColorsRevision",
  "sessionReadWatermarks",
  "sessionReadWatermarksRevision",
  "quickShortcuts",
  "shortcutsRevision",
] as const;

export type UserUiStateKey = (typeof USER_UI_STATE_KEYS)[number];
const ALLOWED_KEY_SET: ReadonlySet<string> = new Set(USER_UI_STATE_KEYS);

const ARRAY_KEYS: ReadonlySet<UserUiStateKey> = new Set([
  "archivedSessions",
  "pinnedSessions",
  "sessionTagsDefinitions",
  "quickShortcuts",
]);

const RECORD_KEYS: ReadonlySet<UserUiStateKey> = new Set([
  "sessionTagMappings",
  "sessionColors",
  "sessionReadWatermarks",
]);

const REVISION_KEYS: ReadonlySet<UserUiStateKey> = new Set([
  "archivedRevision",
  "pinnedRevision",
  "sessionTagsRevision",
  "sessionColorsRevision",
  "sessionReadWatermarksRevision",
  "shortcutsRevision",
]);

export interface UserUiStateSnapshot {
  archivedSessions: unknown[];
  archivedRevision: number;
  pinnedSessions: unknown[];
  pinnedRevision: number;
  sessionTagsDefinitions: unknown[];
  sessionTagMappings: Record<string, unknown>;
  sessionTagsRevision: number;
  sessionColors: Record<string, unknown>;
  sessionColorsRevision: number;
  sessionReadWatermarks: Record<string, unknown>;
  sessionReadWatermarksRevision: number;
  quickShortcuts: unknown[];
  shortcutsRevision: number;
}

type ArchiveIntentFence = { id: string; archivedAt: number };
export type MemberArchiveMutationResult = { ok: true; revision: number } | { ok: false; conflicts: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function safeRevision(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function getUserStateBaseDir(agentDir = getAgentDir()): string {
  const override = process.env.PI_WEB_USER_STATE_DIR?.trim();
  return override || join(agentDir, "web-user-state");
}

export function assertSafeMemberUsername(username: string): string {
  if (typeof username !== "string") {
    throw new TypeError("Invalid member username");
  }
  const normalized = username.trim().toLowerCase();
  if (!normalized || normalized.includes("..") || !USERNAME_PATTERN.test(normalized)) {
    throw new TypeError(`Invalid member username: ${String(username).slice(0, 32)}`);
  }
  return normalized;
}

export function getMemberStateDir(username: string, agentDir = getAgentDir()): string {
  const clean = assertSafeMemberUsername(username);
  return join(getUserStateBaseDir(agentDir), clean);
}

export function getMemberUiStatePath(username: string, agentDir = getAgentDir()): string {
  return join(getMemberStateDir(username, agentDir), "ui-state.json");
}

export function pickUserUiState(raw: Record<string, unknown> | null | undefined): UserUiStateSnapshot {
  const src = isRecord(raw) ? raw : {};
  return {
    archivedSessions: Array.isArray(src.archivedSessions) ? structuredClone(src.archivedSessions) : [],
    archivedRevision: safeRevision(src.archivedRevision),
    pinnedSessions: Array.isArray(src.pinnedSessions) ? structuredClone(src.pinnedSessions) : [],
    pinnedRevision: safeRevision(src.pinnedRevision),
    sessionTagsDefinitions: Array.isArray(src.sessionTagsDefinitions) ? structuredClone(src.sessionTagsDefinitions) : [],
    sessionTagMappings: isRecord(src.sessionTagMappings) ? structuredClone(src.sessionTagMappings) : {},
    sessionTagsRevision: safeRevision(src.sessionTagsRevision),
    sessionColors: isRecord(src.sessionColors) ? structuredClone(src.sessionColors) : {},
    sessionColorsRevision: safeRevision(src.sessionColorsRevision),
    sessionReadWatermarks: isRecord(src.sessionReadWatermarks) ? structuredClone(src.sessionReadWatermarks) : {},
    sessionReadWatermarksRevision: safeRevision(src.sessionReadWatermarksRevision),
    quickShortcuts: Array.isArray(src.quickShortcuts) ? structuredClone(src.quickShortcuts) : [],
    shortcutsRevision: safeRevision(src.shortcutsRevision),
  };
}

function readDiskMemberStateRaw(statePath: string): Record<string, unknown> {
  if (!existsSync(statePath)) return {};
  let parsed: unknown;
  try {
    const text = readFileSync(statePath, "utf8").replace(/^\uFEFF/, "").trim();
    if (!text) return {};
    parsed = JSON.parse(text);
  } catch (error) {
    throw new ModelsConfigReadError(
      `无法读取成员界面状态: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(parsed)) {
    throw new ModelsConfigReadError("成员界面状态格式无效");
  }
  return parsed;
}

export function readMemberUiState(username: string, agentDir = getAgentDir()): UserUiStateSnapshot {
  const statePath = getMemberUiStatePath(username, agentDir);
  return pickUserUiState(readDiskMemberStateRaw(statePath));
}

function validatePatchValue(key: UserUiStateKey, value: unknown): unknown {
  if (ARRAY_KEYS.has(key)) {
    if (!Array.isArray(value)) throw new TypeError(`${key} must be an array`);
    return structuredClone(value);
  }
  if (RECORD_KEYS.has(key)) {
    if (!isRecord(value)) throw new TypeError(`${key} must be an object`);
    return structuredClone(value);
  }
  if (REVISION_KEYS.has(key)) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
      throw new TypeError(`${key} must be a non-negative safe integer`);
    }
    return value;
  }
  throw new TypeError(`Unsupported UI state key: ${key}`);
}

export async function updateMemberUiState(
  username: string,
  patch: Record<string, unknown>,
  agentDir = getAgentDir(),
): Promise<UserUiStateSnapshot> {
  if (!isRecord(patch)) {
    throw new TypeError("UI state patch must be a JSON object");
  }
  const cleanEntries: Array<[UserUiStateKey, unknown]> = [];
  for (const key of Object.getOwnPropertyNames(patch)) {
    if (DANGEROUS_KEYS.has(key) || !ALLOWED_KEY_SET.has(key)) {
      throw new TypeError(`不允许或未知的界面状态字段: ${key}`);
    }
    const typedKey = key as UserUiStateKey;
    cleanEntries.push([typedKey, validatePatchValue(typedKey, patch[key])]);
  }

  const memberDir = getMemberStateDir(username, agentDir);
  const statePath = getMemberUiStatePath(username, agentDir);
  return withAgentStateLock(memberDir, () => {
    const current = pickUserUiState(readDiskMemberStateRaw(statePath));
    const next: Record<string, unknown> = { ...current };
    for (const [key, val] of cleanEntries) {
      // Preserve authoritative archive list/revision unless explicitly matching or empty init.
      if ((key === "archivedSessions" || key === "archivedRevision") && current.archivedSessions.length > 0) {
        if (key === "archivedSessions" && stableJson(val) !== stableJson(current.archivedSessions)) {
          continue;
        }
        if (key === "archivedRevision" && val !== current.archivedRevision) {
          continue;
        }
      }
      next[key] = val;
    }
    const normalized = pickUserUiState(next);
    if (!existsSync(memberDir)) mkdirSync(memberDir, { recursive: true });
    if (!existsSync(statePath) || stableJson(current) !== stableJson(normalized)) {
      writePrivateFileAtomicSync(statePath, JSON.stringify(normalized, null, 2));
    }
    return normalized;
  }, { timeoutMs: 5000 });
}

function memberArchiveFencesPath(memberDir: string): string {
  return join(memberDir, "archive-intent-fences-v1.json");
}

function readMemberArchiveIntentFences(memberDir: string): ArchiveIntentFence[] {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(memberArchiveFencesPath(memberDir), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ModelsConfigReadError("成员归档栅栏数据无法读取，未作修改");
  }
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !Array.isArray(value.fences) ||
    !value.fences.every(
      (f: unknown) =>
        isRecord(f) &&
        typeof f.id === "string" &&
        !!f.id &&
        f.id.length <= 512 &&
        f.id.trim() === f.id &&
        typeof f.archivedAt === "number" &&
        Number.isFinite(f.archivedAt) &&
        f.archivedAt > 0,
    )
  ) {
    throw new ModelsConfigReadError("成员归档栅栏数据无效，未作修改");
  }
  return value.fences as ArchiveIntentFence[];
}

export function fenceMemberUncertainArchiveIntent(
  username: string,
  id: string,
  archivedAt: number,
  agentDir = getAgentDir(),
): { current: unknown; revision: number } {
  if (
    typeof id !== "string" ||
    !id ||
    id.length > 512 ||
    id.trim() !== id ||
    typeof archivedAt !== "number" ||
    !Number.isFinite(archivedAt) ||
    archivedAt <= 0
  ) {
    throw new TypeError("invalid archive fence");
  }
  const memberDir = getMemberStateDir(username, agentDir);
  const statePath = getMemberUiStatePath(username, agentDir);
  return withAgentStateLockSync(memberDir, () => {
    const snapshot = pickUserUiState(readDiskMemberStateRaw(statePath));
    const entries = snapshot.archivedSessions;
    const ids = entries.map((item) => (typeof item === "string" ? item : isRecord(item) ? item.id : null));
    if (ids.some((item) => typeof item !== "string" || !item) || new Set(ids).size !== ids.length) {
      throw new ModelsConfigReadError("归档身份无效");
    }
    const fences = readMemberArchiveIntentFences(memberDir);
    if (!fences.some((f) => f.id === id && f.archivedAt === archivedAt)) {
      if (fences.length >= 4096) {
        throw new ModelsConfigWriteError("归档栅栏已达到上限，原意图保留");
      }
      if (!existsSync(memberDir)) mkdirSync(memberDir, { recursive: true });
      writePrivateFileAtomicSync(
        memberArchiveFencesPath(memberDir),
        JSON.stringify({ version: 1, fences: [...fences, { id, archivedAt }] }, null, 2),
      );
    }
    const index = ids.indexOf(id);
    return { current: index < 0 ? null : entries[index], revision: snapshot.archivedRevision };
  });
}

function mutateMemberArchivedSessionsLocked(
  username: string,
  operations: unknown,
  agentDir: string,
): MemberArchiveMutationResult {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const apply = require("./archive-operations.cjs").applyArchiveOperations as (
    entries: unknown[],
    operations: unknown,
  ) => { ok: true; entries: unknown[] } | { ok: false; conflicts: string[] };

  const memberDir = getMemberStateDir(username, agentDir);
  const statePath = getMemberUiStatePath(username, agentDir);
  const raw = readDiskMemberStateRaw(statePath);
  if (raw.archivedSessions !== undefined && !Array.isArray(raw.archivedSessions)) {
    throw new ModelsConfigReadError("归档会话数据格式无效，未作修改");
  }
  const current = (raw.archivedSessions ?? []) as unknown[];
  const result = apply(current, operations);
  if (!result.ok) return result;
  const fences = readMemberArchiveIntentFences(memberDir);
  const blocked = (operations as Array<{ id: string; expected: unknown; desired: unknown }>).filter((op) => {
    const desired = op.desired;
    return op.expected === null && isRecord(desired) && fences.some((f) => f.id === op.id && f.archivedAt === desired.archivedAt);
  });
  if (blocked.length) return { ok: false, conflicts: blocked.map((op) => op.id) };

  const oldRevision = raw.archivedRevision === undefined ? 0 : raw.archivedRevision;
  if (typeof oldRevision !== "number" || !Number.isSafeInteger(oldRevision) || oldRevision < 0) {
    throw new ModelsConfigReadError("归档版本无效，未作修改");
  }
  if (stableJson(current) === stableJson(result.entries)) {
    return { ok: true, revision: oldRevision };
  }
  if (oldRevision >= Number.MAX_SAFE_INTEGER) {
    throw new ModelsConfigWriteError("归档版本已达到上限");
  }
  const revision = Math.max(Date.now(), oldRevision + 1);
  if (!existsSync(memberDir)) mkdirSync(memberDir, { recursive: true });
  const updated = pickUserUiState({
    ...raw,
    archivedSessions: result.entries,
    archivedRevision: revision,
  });
  writePrivateFileAtomicSync(statePath, JSON.stringify(updated, null, 2));
  return { ok: true, revision };
}

export function mutateMemberArchivedSessionsAsync(
  username: string,
  operations: unknown,
  agentDir = getAgentDir(),
): Promise<MemberArchiveMutationResult> {
  const memberDir = getMemberStateDir(username, agentDir);
  if (!existsSync(memberDir)) mkdirSync(memberDir, { recursive: true });
  return withAgentStateLock(memberDir, () => mutateMemberArchivedSessionsLocked(username, operations, agentDir), {
    timeoutMs: 5000,
  });
}
