/**
 * Human-readable, bounded one-line summaries for tool calls.
 *
 * The transcript is shown to ordinary users first: each tool row should read
 * like "Run command npm test" or "Edit screen-state.ts +53 -1" without
 * dumping raw arguments, streamed partial input buffers, or output bodies.
 * Everything here is pure so the projections can be unit tested directly.
 */
import { getApplyPatchInputText, parseApplyPatchInput } from "@/lib/apply-patch";
import { parseUnifiedPatch, type SplitDiffFile } from "@/lib/patch";
import { isApplyPatchToolName, isEditToolName, isWriteToolName } from "@/lib/tool-names";
import { getToolPublicCategoryKey } from "@/lib/tool-public-status";
import type { ToolResultMessage } from "@/lib/types";

export type ToolRowKind = "command" | "read" | "write" | "search" | "subagent" | "generic";

export interface ToolRowStats {
  additions: number;
  deletions: number;
}

export interface ToolRowSummary {
  kind: ToolRowKind;
  action: string;
  target: string;
  stats: ToolRowStats | null;
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

type UnknownRecord = Record<string, unknown>;

type ToolRowBlock = {
  toolName?: unknown;
  input?: unknown;
  rawInput?: unknown;
  /** Legacy/synthetic blocks sometimes use `arguments` instead of `input`. */
  arguments?: unknown;
};

const COMMAND_MAX_CHARS = 88;
const TARGET_MAX_CHARS = 64;
const GENERIC_MAX_CHARS = 72;

const COMMAND_KEYS = ["command", "cmd", "script"] as const;
const PATH_KEYS = [
  "file_path",
  "filePath",
  "path",
  "target_file",
  "targetFile",
  "filename",
  "fileName",
  "file",
  "newPath",
  "new_path",
  "oldPath",
  "old_path",
] as const;
const SEARCH_KEYS = ["pattern", "query", "regex", "search", "term", "text", "q"] as const;
const SUBAGENT_KEYS = ["description", "title", "summary", "subagent_type", "agent"] as const;
const EDIT_OLD_KEYS = [
  "oldText",
  "old_text",
  "oldString",
  "old_string",
  "old_str",
  "oldStr",
  "target",
] as const;
const EDIT_NEW_KEYS = [
  "newText",
  "new_text",
  "newString",
  "new_string",
  "new_str",
  "newStr",
  "replacement",
  "replacementText",
] as const;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asInputRecord(input: unknown): UnknownRecord | null {
  return isRecord(input) ? input : null;
}

function firstString(input: UnknownRecord | null, keys: readonly string[]): string {
  if (!input) return "";
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Strip common credential shapes from a short display fragment. */
export function sanitizeToolRowText(value: string): string {
  let text = value.replace(/\r\n?/g, "\n");
  const firstLine = text.trim().split("\n")[0] ?? "";
  text = normalizeWhitespace(firstLine);
  if (!text) return "";

  // KEY=value / TOKEN=value style environment assignments.
  text = text.replace(
    /\b([A-Za-z0-9_]*(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|authorization)[A-Za-z0-9_]*)=([^\s'"]+|'[^']*'|"[^"]*")/gi,
    "$1=[redacted]",
  );
  // Authorization headers and bearer tokens.
  text = text.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "$1 [redacted]");
  // Common API-key prefixes (OpenAI-style sk-..., GitHub ghp_/gho_...).
  text = text.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,})\b/g, "[redacted]");
  // Credentials embedded in URLs.
  text = text.replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1$2:[redacted]@");

  return text;
}

function truncateText(value: string, maxChars: number): string {
  const chars = Array.from(value);
  if (chars.length <= maxChars) return value;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("")}…`;
}

function cleanSummaryTarget(value: string, maxChars: number): string {
  const sanitized = sanitizeToolRowText(value);
  return sanitized ? truncateText(sanitized, maxChars) : "";
}

/** Last path segment for compact display; works for POSIX and Windows paths. */
export function getToolRowDisplayPath(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  const normalized = trimmed.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  const segment = parts[parts.length - 1] ?? normalized;
  return cleanSummaryTarget(segment, TARGET_MAX_CHARS);
}

function getCommandTarget(input: UnknownRecord | null): string {
  if (!input) return "";
  for (const key of COMMAND_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) {
      return cleanSummaryTarget(value, COMMAND_MAX_CHARS);
    }
    if (Array.isArray(value)) {
      const parts = value
        .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
        .map((item) => item.trim());
      if (parts.length) return cleanSummaryTarget(parts.join(" "), COMMAND_MAX_CHARS);
    }
  }
  return "";
}

function getPathTarget(input: UnknownRecord | null): string {
  const path = firstString(input, PATH_KEYS);
  return path ? getToolRowDisplayPath(path) : "";
}

function getSearchTarget(input: UnknownRecord | null): string {
  const value = firstString(input, SEARCH_KEYS);
  if (value) return cleanSummaryTarget(value, TARGET_MAX_CHARS);
  return getPathTarget(input);
}

function getSubagentTarget(input: UnknownRecord | null): string {
  const value = firstString(input, SUBAGENT_KEYS);
  return value ? cleanSummaryTarget(value, TARGET_MAX_CHARS) : "";
}

function countContentLines(value: string): number {
  if (!value) return 0;
  const normalized = value.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  if (normalized === "") return 1;
  return normalized.split("\n").length;
}

function pairStats(oldValue: unknown, newValue: unknown): ToolRowStats | null {
  const hasOld = typeof oldValue === "string";
  const hasNew = typeof newValue === "string";
  if (!hasOld && !hasNew) return null;
  const deletions = hasOld ? countContentLines(oldValue) : 0;
  const additions = hasNew ? countContentLines(newValue) : 0;
  if (deletions === 0 && additions === 0) return null;
  return { additions, deletions };
}

function getEditInputStats(input: UnknownRecord | null): ToolRowStats | null {
  if (!input) return null;
  let additions = 0;
  let deletions = 0;
  let found = false;

  const addPair = (oldValue: unknown, newValue: unknown) => {
    const stats = pairStats(oldValue, newValue);
    if (!stats) return;
    found = true;
    additions += stats.additions;
    deletions += stats.deletions;
  };

  if (Array.isArray(input.edits)) {
    for (const edit of input.edits) {
      if (!isRecord(edit)) continue;
      addPair(
        firstString(edit, EDIT_OLD_KEYS),
        firstString(edit, EDIT_NEW_KEYS),
      );
    }
  }

  if (!found) {
    addPair(
      firstString(input, EDIT_OLD_KEYS),
      firstString(input, EDIT_NEW_KEYS),
    );
  }

  return found ? { additions, deletions } : null;
}

function getWriteInputStats(input: UnknownRecord | null): ToolRowStats | null {
  if (!input) return null;
  const content = typeof input.content === "string"
    ? input.content
    : typeof input.text === "string"
      ? input.text
      : "";
  if (!content) return null;
  const additions = countContentLines(content);
  return additions > 0 ? { additions, deletions: 0 } : null;
}

function statsFromSplitFiles(files: SplitDiffFile[] | null): ToolRowStats | null {
  if (!files || files.length === 0) return null;
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    for (const row of file.rows) {
      if (row.type !== "line") continue;
      if (row.left.type === "removed") deletions += 1;
      if (row.right.type === "added") additions += 1;
    }
  }
  return additions > 0 || deletions > 0 ? { additions, deletions } : null;
}

function getResultDiffText(result: ToolResultMessage | undefined): string | null {
  const details = result?.details;
  if (!isRecord(details)) return null;
  for (const key of ["patch", "diff", "patchText"]) {
    const value = details[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  if (isRecord(details.result)) {
    for (const key of ["patch", "diff", "patchText"]) {
      const value = details.result[key];
      if (typeof value === "string" && value.trim()) return value;
    }
  }
  return null;
}

function statsFromUnifiedDiff(text: string): ToolRowStats | null {
  const parsed = parseUnifiedPatch(text);
  const fromParsed = statsFromSplitFiles(parsed);
  if (fromParsed) return fromParsed;

  let additions = 0;
  let deletions = 0;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (line.startsWith("+++ ") || line.startsWith("--- ")) continue;
    if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }
  return additions > 0 || deletions > 0 ? { additions, deletions } : null;
}

function getApplyPatchStats(input: UnknownRecord | null, rawInput: unknown, result: ToolResultMessage | undefined): ToolRowStats | null {
  const fromInput = parseApplyPatchInput(
    getApplyPatchInputText(input, typeof rawInput === "string" ? rawInput : undefined),
  );
  const resultText = getResultDiffText(result);
  return (resultText ? statsFromUnifiedDiff(resultText) : null)
    ?? statsFromSplitFiles(fromInput);
}

function getApplyPatchPaths(input: UnknownRecord | null, rawInput: unknown): string[] {
  const text = getApplyPatchInputText(input, typeof rawInput === "string" ? rawInput : undefined);
  const paths: string[] = [];
  for (const match of text.matchAll(/^\*\*\* (?:Add|Delete|Update) File: (.+)$/gm)) {
    const filePath = (match[1] ?? "").trim();
    if (filePath && !paths.includes(filePath)) paths.push(filePath);
  }
  if (paths.length) return paths;
  const files = parseApplyPatchInput(text);
  if (!files) return [];
  for (const file of files) {
    const filePath = file.newPath || file.oldPath;
    if (filePath && !paths.includes(filePath)) paths.push(filePath);
  }
  return paths;
}

function getApplyPatchOperation(input: UnknownRecord | null, rawInput: unknown): "create" | "edit" | "delete" | null {
  const text = getApplyPatchInputText(input, typeof rawInput === "string" ? rawInput : undefined);
  if (!text) return null;
  const ops = [...text.matchAll(/^\*\*\* (Add|Delete|Update) File: /gm)].map((match) => match[1]);
  if (ops.length === 0) return null;
  if (ops.every((op) => op === "Add")) return "create";
  if (ops.every((op) => op === "Delete")) return "delete";
  return "edit";
}

function buildWriteSummary(
  block: ToolRowBlock,
  result: ToolResultMessage | undefined,
  t: Translate,
): { action: string; target: string; stats: ToolRowStats | null } {
  const input = asInputRecord(block.input) ?? asInputRecord(block.arguments);
  const toolName = typeof block.toolName === "string" ? block.toolName.toLowerCase() : "";
  const tokens = toolName.split(/[^a-z0-9]+/).filter(Boolean);
  const hasToken = (...values: string[]) => values.some((value) => tokens.includes(value));

  let operation: "create" | "write" | "edit" | "delete" = "write";
  let paths: string[] = [];
  let stats: ToolRowStats | null = null;

  if (isApplyPatchToolName(toolName)) {
    const patchOp = getApplyPatchOperation(input, block.rawInput);
    operation = patchOp === "create" ? "create" : patchOp === "delete" ? "delete" : "edit";
    paths = getApplyPatchPaths(input, block.rawInput);
    stats = getApplyPatchStats(input, block.rawInput, result);
  } else if (isEditToolName(toolName)) {
    operation = "edit";
    const path = firstString(input, PATH_KEYS);
    paths = path ? [path] : [];
    stats = getEditInputStats(input);
  } else if (isWriteToolName(toolName) || hasToken("write", "save", "create", "add", "touch", "mkdir")) {
    operation = hasToken("create", "add", "touch", "mkdir") ? "create" : "write";
    const path = firstString(input, PATH_KEYS);
    paths = path ? [path] : [];
    stats = getWriteInputStats(input);
  } else {
    const path = firstString(input, PATH_KEYS);
    paths = path ? [path] : [];
    stats = getEditInputStats(input) ?? getWriteInputStats(input);
  }

  const resultDiff = getResultDiffText(result);
  if (resultDiff) {
    stats = statsFromUnifiedDiff(resultDiff) ?? stats;
  }

  const firstPath = paths.length > 0 ? getToolRowDisplayPath(paths[0]) : "";
  const target = paths.length > 1
    ? truncateText(`${firstPath} +${paths.length - 1}`, TARGET_MAX_CHARS)
    : firstPath;

  const actionKey = operation === "create"
    ? "chat.toolRow.create"
    : operation === "delete"
      ? "chat.toolRow.delete"
      : operation === "edit"
        ? "chat.toolRow.edit"
        : "chat.toolRow.write";

  return { action: t(actionKey), target, stats };
}

/**
 * Derive a safe one-line summary for a tool call.
 * Never reads `rawInput` as a display target (it can contain streamed secrets).
 */
export function summarizeToolRow(
  block: ToolRowBlock,
  result: ToolResultMessage | undefined,
  t: Translate,
): ToolRowSummary {
  const toolName = typeof block?.toolName === "string" ? block.toolName : "";
  const input = asInputRecord(block?.input) ?? asInputRecord(block?.arguments);
  const category = getToolPublicCategoryKey(toolName);

  if (category === "chat.toolCategory.command") {
    return {
      kind: "command",
      action: t("chat.toolRow.command"),
      target: getCommandTarget(input),
      stats: null,
    };
  }
  if (category === "chat.toolCategory.read") {
    return {
      kind: "read",
      action: t("chat.toolRow.read"),
      target: getPathTarget(input),
      stats: null,
    };
  }
  if (category === "chat.toolCategory.write") {
    const writeSummary = buildWriteSummary(block, result, t);
    return {
      kind: "write",
      action: writeSummary.action,
      target: writeSummary.target,
      stats: writeSummary.stats,
    };
  }
  if (category === "chat.toolCategory.search") {
    return {
      kind: "search",
      action: t("chat.toolRow.search"),
      target: getSearchTarget(input),
      stats: null,
    };
  }
  if (category === "chat.toolCategory.subagent") {
    return {
      kind: "subagent",
      action: t("chat.toolRow.subagent"),
      target: getSubagentTarget(input),
      stats: null,
    };
  }
  return {
    kind: "generic",
    action: t("chat.toolRow.generic"),
    target: "",
    stats: null,
  };
}

export function formatToolRowStats(stats: ToolRowStats | null): string {
  if (!stats) return "";
  const parts: string[] = [];
  if (stats.additions > 0) parts.push(`+${stats.additions}`);
  if (stats.deletions > 0) parts.push(`-${stats.deletions}`);
  return parts.join(" ");
}

export const TOOL_ROW_SUMMARY_MAX_CHARS = GENERIC_MAX_CHARS;
