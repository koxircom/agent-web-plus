/**
 * Adapted from oh-my-pi (OMP) `packages/coding-agent/src/tools/conflict-region.ts`,
 * `conflict-detect.ts`, and `conflict-uri.ts` (MIT License).
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export interface ConflictBlock {
  startLine: number;
  separatorLine: number;
  endLine: number;
  baseLine?: number;
  oursLabel?: string;
  baseLabel?: string;
  theirsLabel?: string;
  oursLines: string[];
  baseLines?: string[];
  theirsLines: string[];
}

export interface ConflictEntry extends ConflictBlock {
  id: number;
  absolutePath: string;
  displayPath: string;
}

export type ConflictScope = "ours" | "theirs" | "base";

const SKIP_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", ".venv", "__pycache__"]);

function markerLine(prefix: string, label: string | undefined): string {
  return label ? `${prefix} ${label}` : prefix;
}

export function renderConflictRegion(
  entry: ConflictEntry,
  scope: ConflictScope | undefined,
): { lines: string[]; startLine: number } {
  if (scope === "ours") return { lines: [...entry.oursLines], startLine: entry.startLine + 1 };
  if (scope === "theirs") return { lines: [...entry.theirsLines], startLine: entry.separatorLine + 1 };
  if (scope === "base") {
    if (entry.baseLines === undefined || entry.baseLine === undefined) {
      throw new Error(
        `Conflict #${entry.id} has no base section (2-way merge). 'conflict://${entry.id}/base' is only valid for diff3 conflicts.`,
      );
    }
    return { lines: [...entry.baseLines], startLine: entry.baseLine + 1 };
  }
  const base = entry.baseLines === undefined ? [] : [markerLine("|||||||", entry.baseLabel), ...entry.baseLines];
  const lines = [
    markerLine("<<<<<<<", entry.oursLabel),
    ...entry.oursLines,
    ...base,
    "=======",
    ...entry.theirsLines,
    markerLine(">>>>>>>", entry.theirsLabel),
  ];
  return { lines, startLine: entry.startLine };
}

export function parseConflictBlocks(text: string): ConflictBlock[] {
  const lf = text.replace(/\r\n/g, "\n");
  const lines = lf.split("\n");
  const blocks: ConflictBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const startMatch = /^<{7}(?:\s+(.*))?$/.exec(lines[i]!);
    if (!startMatch) {
      i += 1;
      continue;
    }

    const startLine = i + 1;
    const oursLabel = startMatch[1]?.trim() || undefined;
    const oursLines: string[] = [];
    let baseLine: number | undefined;
    let baseLabel: string | undefined;
    let baseLines: string[] | undefined;
    let separatorLine = -1;
    let endLine = -1;
    const theirsLines: string[] = [];
    let theirsLabel: string | undefined;

    let state: "ours" | "base" | "theirs" = "ours";
    let j = i + 1;
    while (j < lines.length) {
      const cur = lines[j]!;
      if (state === "ours") {
        const baseMatch = /^\|{7}(?:\s+(.*))?$/.exec(cur);
        if (baseMatch) {
          state = "base";
          baseLine = j + 1;
          baseLabel = baseMatch[1]?.trim() || undefined;
          baseLines = [];
          j += 1;
          continue;
        }
        if (/^={7}$/.test(cur)) {
          state = "theirs";
          separatorLine = j + 1;
          j += 1;
          continue;
        }
        oursLines.push(cur);
      } else if (state === "base") {
        if (/^={7}$/.test(cur)) {
          state = "theirs";
          separatorLine = j + 1;
          j += 1;
          continue;
        }
        baseLines!.push(cur);
      } else {
        const endMatch = /^>{7}(?:\s+(.*))?$/.exec(cur);
        if (endMatch) {
          endLine = j + 1;
          theirsLabel = endMatch[1]?.trim() || undefined;
          break;
        }
        theirsLines.push(cur);
      }
      j += 1;
    }

    if (separatorLine > 0 && endLine > separatorLine) {
      blocks.push({
        startLine,
        separatorLine,
        endLine,
        ...(baseLine ? { baseLine, baseLabel, baseLines } : {}),
        ...(oursLabel ? { oursLabel } : {}),
        ...(theirsLabel ? { theirsLabel } : {}),
        oursLines,
        theirsLines,
      });
      i = j + 1;
    } else {
      i += 1;
    }
  }
  return blocks;
}

async function walkWorkspaceFiles(rootDir: string, dir: string, results: string[], maxFiles = 2000): Promise<void> {
  if (results.length >= maxFiles) return;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (results.length >= maxFiles) return;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await walkWorkspaceFiles(rootDir, path.join(dir, entry.name), results, maxFiles);
    } else if (entry.isFile()) {
      results.push(path.join(dir, entry.name));
    }
  }
}

export async function scanWorkspaceConflicts(cwd: string): Promise<ConflictEntry[]> {
  const files: string[] = [];
  await walkWorkspaceFiles(cwd, cwd, files);
  files.sort();
  const entries: ConflictEntry[] = [];
  let nextId = 1;

  for (const absPath of files) {
    let text: string;
    try {
      text = await readFile(absPath, "utf8");
    } catch {
      continue;
    }
    if (!text.includes("<<<<<<<") || text.includes("\u0000")) continue;
    const blocks = parseConflictBlocks(text);
    const displayPath = path.relative(cwd, absPath).replaceAll("\\", "/");
    for (const block of blocks) {
      entries.push({
        ...block,
        id: nextId++,
        absolutePath: absPath,
        displayPath,
      });
    }
  }
  return entries;
}

export function parseConflictUri(uri: string): { id?: number; scope?: ConflictScope } | null {
  if (!uri.startsWith("conflict://")) return null;
  const rest = uri.slice("conflict://".length).replace(/^\/+|\/+$/g, "");
  if (!rest) return {};
  const parts = rest.split("/");
  const id = Number(parts[0]);
  if (!Number.isInteger(id) || id < 1) return null;
  const scopeRaw = parts[1];
  if (scopeRaw !== undefined && scopeRaw !== "ours" && scopeRaw !== "theirs" && scopeRaw !== "base") {
    return null;
  }
  return { id, ...(scopeRaw ? { scope: scopeRaw } : {}) };
}

export async function readConflictUri(cwd: string, uri: string): Promise<string> {
  const parsed = parseConflictUri(uri);
  if (!parsed) throw new Error(`无效的冲突 URI: ${uri}`);
  const entries = await scanWorkspaceConflicts(cwd);
  if (!parsed.id) {
    if (entries.length === 0) return "工作区当前没有检测到 Git 合并冲突块。";
    return entries
      .map(
        (e) =>
          `conflict://${e.id} -> ${e.displayPath}:${e.startLine}-${e.endLine} (ours=${e.oursLines.length} lines, theirs=${e.theirsLines.length} lines)`,
      )
      .join("\n");
  }
  const target = entries.find((e) => e.id === parsed.id);
  if (!target) {
    throw new Error(`未找到冲突块 conflict://${parsed.id}（当前共有 ${entries.length} 个冲突块）。`);
  }
  const rendered = renderConflictRegion(target, parsed.scope);
  return [`# ${target.displayPath} (conflict://${target.id}, lines ${target.startLine}-${target.endLine})`, ...rendered.lines].join("\n");
}

export async function writeConflictUri(cwd: string, uri: string, resolutionText: string): Promise<string> {
  const parsed = parseConflictUri(uri);
  if (!parsed || !parsed.id) {
    throw new Error(`写入冲突消解必须指定具体编号，例如 conflict://1（收到: ${uri}）`);
  }
  const entries = await scanWorkspaceConflicts(cwd);
  const target = entries.find((e) => e.id === parsed.id);
  if (!target) {
    throw new Error(`未找到冲突块 conflict://${parsed.id}`);
  }

  const trimmed = resolutionText.trim();
  let replacementLines: string[];
  if (trimmed === "@ours") {
    replacementLines = target.oursLines;
  } else if (trimmed === "@theirs") {
    replacementLines = target.theirsLines;
  } else if (trimmed === "@base") {
    if (!target.baseLines) throw new Error(`conflict://${target.id} 不包含 base (diff3) 块。`);
    replacementLines = target.baseLines;
  } else {
    replacementLines = resolutionText.replace(/\r\n/g, "\n").split("\n");
  }

  const raw = await readFile(target.absolutePath, "utf8");
  const isCrlf = raw.includes("\r\n");
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  lines.splice(target.startLine - 1, target.endLine - target.startLine + 1, ...replacementLines);
  const nextText = lines.join(isCrlf ? "\r\n" : "\n");
  await writeFile(target.absolutePath, nextText, "utf8");

  return `已消解 ${target.displayPath}:${target.startLine}-${target.endLine}（conflict://${target.id}）`;
}
