/**
 * Pure Node TypeScript implementation of oh-my-pi (OMP) Hashline optimistic-lock editing.
 * Inspired by OMP `crates/edit/src/modes/hashline/*`, `edit/hashline-compact.md`, and `edit/normalize.ts` (MIT License).
 *
 * Line anchors: `N#HH:content` (where `HH` is 2-char uppercase SHA-256 prefix of normalized line)
 * File snapshot header: `[path#TAG]` (where `TAG` is 4-char uppercase SHA-256 prefix of LF-normalized file text)
 */
import { createHash } from "node:crypto";
import path from "node:path";

export type LineEnding = "\r\n" | "\n";

export const HASHLINE_COMPACT_GUIDE = `Hashline patches. Use lines visible in latest read.

\`\`\`text
*** Begin Patch
[PATH#TAG]
PUT 3.=3:
+replacement
*** End Patch
\`\`\`
TAG: 4-hex snapshot tag (or NEW for creating a new file).
Ops:
- PUT N.=M: (or PUT N#HH.=M#HH:) replaces inclusive lines N..M with '+' rows.
- PUT <N: inserts before line N; PUT >N: inserts after line N; PUT >$: appends at EOF.
- CUT N.=M (optional @name) deletes N..M and captures lines into register @name.
- PUT <N @name / PUT >N @name / PUT N.=M @name pastes captured register @name (no '+' body).
- REM deletes file; MV DEST renames/moves file after prior section edits.
Rules:
- '+' prefix starts every inserted/replacement line; bare '+' writes a blank line.
- Never include '-' context lines; re-read after an edit if making further edits.`;

export function detectLineEnding(content: string): LineEnding {
  const crlfIndex = content.indexOf("\r\n");
  const lfIndex = content.indexOf("\n");
  if (lfIndex === -1 || crlfIndex === -1) return "\n";
  return crlfIndex < lfIndex ? "\r\n" : "\n";
}

export function normalizeToLF(text: string): string {
  return text.indexOf("\r") === -1 ? text : text.replace(/\r\n/g, "\n");
}

export function restoreLineEndings(text: string, ending: LineEnding): string {
  return ending === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
}

export function stripBom(content: string): { bom: string; text: string } {
  return content.startsWith("\uFEFF") ? { bom: "\uFEFF", text: content.slice(1) } : { bom: "", text: content };
}

export function splitAddressableLines(lfText: string): string[] {
  if (lfText === "") return [];
  const lines = lfText.split("\n");
  if (lfText.endsWith("\n")) lines.pop();
  return lines;
}

export function joinAddressableLines(lines: readonly string[], hadTrailingNewline: boolean): string {
  if (lines.length === 0) return "";
  return hadTrailingNewline ? `${lines.join("\n")}\n` : lines.join("\n");
}

export function computeLineHash(line: string): string {
  const normalized = line.endsWith("\r") ? line.slice(0, -1) : line;
  return createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 2).toUpperCase();
}

export function computeFileSnapshotTag(content: string): string {
  const { text } = stripBom(content);
  const lf = normalizeToLF(text);
  return createHash("sha256").update(lf, "utf8").digest("hex").slice(0, 4).toUpperCase();
}

export function formatHashlineReadOutput(displayPath: string, content: string, startLine = 1): string {
  const { text } = stripBom(content);
  const lf = normalizeToLF(text);
  const tag = computeFileSnapshotTag(content);
  const lines = splitAddressableLines(lf);
  const out: string[] = [`[${displayPath}#${tag}]`];
  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = startLine + i;
    const hash = computeLineHash(lines[i]!);
    out.push(`${lineNum}#${hash}:${lines[i]!}`);
  }
  return out.join("\n");
}

export interface LineAnchor {
  line: number;
  hash?: string;
}

export type HashlineHunk =
  | {
      kind: "put_range";
      start: LineAnchor;
      end: LineAnchor;
      register?: string;
      rows: string[];
    }
  | {
      kind: "put_insert";
      position: "before" | "after" | "eof";
      anchor?: LineAnchor;
      register?: string;
      rows: string[];
    }
  | {
      kind: "cut_range";
      start: LineAnchor;
      end: LineAnchor;
      register?: string;
    }
  | { kind: "rem" }
  | { kind: "mv"; dest: string };

export interface HashlineSection {
  path: string;
  tag: string;
  hunks: HashlineHunk[];
}

export class HashlineConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HashlineConflictError";
  }
}

export class HashlineParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HashlineParseError";
  }
}

function parseAnchor(raw: string): LineAnchor {
  const m = /^(\d+)(?:#([0-9A-Fa-f]{2}))?$/.exec(raw.trim());
  if (!m) throw new HashlineParseError(`无效的行锚点格式: ${raw}`);
  const line = Number(m[1]);
  if (!Number.isInteger(line) || line < 1) throw new HashlineParseError(`行号必须 >= 1: ${raw}`);
  return m[2] ? { line, hash: m[2].toUpperCase() } : { line };
}

function parseRegisterToken(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!trimmed.startsWith("@")) throw new HashlineParseError(`寄存器必须以 @ 开头: ${trimmed}`);
  return trimmed.slice(1) || "__default__";
}

function decodePayloadRow(rawLine: string): string {
  if (!rawLine.startsWith("+")) {
    throw new HashlineParseError(`Hashline 补丁内容行必须以 '+' 开头，收到: ${JSON.stringify(rawLine)}`);
  }
  return rawLine.slice(1);
}

export function parseHashlinePatch(patchText: string): HashlineSection[] {
  const rawLines = normalizeToLF(patchText).split("\n");
  const sections: HashlineSection[] = [];
  let current: HashlineSection | null = null;
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i]!;
    const trimmed = line.trim();

    if (trimmed === "*** Begin Patch" || trimmed === "*** End Patch") {
      i += 1;
      continue;
    }
    if (!current && trimmed === "") {
      i += 1;
      continue;
    }

    const headerMatch = /^\[(.+)#([0-9A-Fa-f]{4}|NEW)\]$/.exec(trimmed);
    if (headerMatch) {
      current = {
        path: headerMatch[1]!.trim(),
        tag: headerMatch[2]!.toUpperCase(),
        hunks: [],
      };
      sections.push(current);
      i += 1;
      continue;
    }

    if (!current) {
      throw new HashlineParseError(`在 [PATH#TAG] 文件头之前出现意外内容: ${trimmed}`);
    }
    if (trimmed === "") {
      i += 1;
      continue;
    }

    if (trimmed === "REM") {
      current.hunks.push({ kind: "rem" });
      i += 1;
      continue;
    }

    const mvMatch = /^MV\s+(.+)$/.exec(trimmed);
    if (mvMatch) {
      current.hunks.push({ kind: "mv", dest: mvMatch[1]!.trim() });
      i += 1;
      continue;
    }

    const cutMatch = /^CUT\s+([^@\s]+)(?:\s+(@\S*))?$/.exec(trimmed);
    if (cutMatch) {
      const rangeStr = cutMatch[1]!;
      const register = parseRegisterToken(cutMatch[2]);
      const parts = rangeStr.includes(".=") ? rangeStr.split(".=") : [rangeStr, rangeStr];
      if (parts.length !== 2) throw new HashlineParseError(`CUT 范围语法错误: ${trimmed}`);
      current.hunks.push({
        kind: "cut_range",
        start: parseAnchor(parts[0]!),
        end: parseAnchor(parts[1]!),
        ...(register ? { register } : {}),
      });
      i += 1;
      continue;
    }

    const putGapMatch = /^PUT\s+([<>])([^:\s]+)(?:\s+(@[^\s:]*))?:?$/.exec(trimmed);
    if (putGapMatch) {
      const dir = putGapMatch[1]!;
      const target = putGapMatch[2]!;
      const register = parseRegisterToken(putGapMatch[3]);
      if (register && rawLines[i + 1]?.startsWith("+")) {
        throw new HashlineParseError(`使用寄存器粘贴 (${trimmed}) 时不应附带 '+' 内容行`);
      }
      const rows: string[] = [];
      i += 1;
      if (!register) {
        while (i < rawLines.length && rawLines[i]!.startsWith("+")) {
          rows.push(decodePayloadRow(rawLines[i]!));
          i += 1;
        }
      }
      if (dir === ">" && target === "$") {
        current.hunks.push({ kind: "put_insert", position: "eof", ...(register ? { register } : {}), rows });
      } else {
        current.hunks.push({
          kind: "put_insert",
          position: dir === "<" ? "before" : "after",
          anchor: parseAnchor(target),
          ...(register ? { register } : {}),
          rows,
        });
      }
      continue;
    }

    const putRangeMatch = /^PUT\s+([^:\s]+)(?:\s+(@[^\s:]*))?:?$/.exec(trimmed);
    if (putRangeMatch) {
      const rangeStr = putRangeMatch[1]!;
      const register = parseRegisterToken(putRangeMatch[2]);
      const parts = rangeStr.includes(".=") ? rangeStr.split(".=") : [rangeStr, rangeStr];
      if (parts.length !== 2) throw new HashlineParseError(`PUT 范围语法错误: ${trimmed}`);
      const rows: string[] = [];
      i += 1;
      if (!register) {
        while (i < rawLines.length && rawLines[i]!.startsWith("+")) {
          rows.push(decodePayloadRow(rawLines[i]!));
          i += 1;
        }
      }
      current.hunks.push({
        kind: "put_range",
        start: parseAnchor(parts[0]!),
        end: parseAnchor(parts[1]!),
        ...(register ? { register } : {}),
        rows,
      });
      continue;
    }

    throw new HashlineParseError(`无法识别的 Hashline 指令: ${trimmed}`);
  }

  if (sections.length === 0) {
    throw new HashlineParseError("补丁中未包含任何 [PATH#TAG] 文件节。");
  }
  return sections;
}

export interface HashlineFileIO {
  readFile(filePath: string): Promise<string | null>;
  writeFile(filePath: string, content: string): Promise<void>;
  deleteFile(filePath: string): Promise<void>;
  moveFile(srcPath: string, destPath: string): Promise<void>;
  resolvePath?(inputPath: string): string;
}

export interface AppliedHashlineResult {
  appliedFiles: string[];
  deletedFiles: string[];
  movedFiles: Array<{ from: string; to: string }>;
  newTags: Record<string, string>;
}

function buildContextExcerpt(displayPath: string, lines: readonly string[], tag: string, centerLine: number): string {
  const start = Math.max(1, centerLine - 3);
  const end = Math.min(lines.length, centerLine + 3);
  const snippet = [`[${displayPath}#${tag}]`];
  for (let l = start; l <= end; l += 1) {
    const text = lines[l - 1] ?? "";
    snippet.push(`${l}#${computeLineHash(text)}:${text}`);
  }
  return snippet.join("\n");
}

function verifyAnchor(displayPath: string, lines: readonly string[], tag: string, anchor: LineAnchor): void {
  if (anchor.line < 1 || anchor.line > lines.length) {
    throw new HashlineConflictError(
      `行号越界: ${displayPath} 当前共有 ${lines.length} 行，请求锚点为第 ${anchor.line} 行。\n最新快照:\n${buildContextExcerpt(displayPath, lines, tag, Math.min(anchor.line, lines.length))}`,
    );
  }
  if (anchor.hash) {
    const actual = computeLineHash(lines[anchor.line - 1]!);
    if (actual !== anchor.hash) {
      throw new HashlineConflictError(
        `行哈希不匹配 (${displayPath}:${anchor.line} 期望 #${anchor.hash}，实际 #${actual})，文件已被修改，请使用最新锚点重试：\n${buildContextExcerpt(displayPath, lines, tag, anchor.line)}`,
      );
    }
  }
}

export async function applyHashlinePatch(patchText: string, io: HashlineFileIO): Promise<AppliedHashlineResult> {
  const sections = parseHashlinePatch(patchText);
  const registers = new Map<string, string[]>();
  const resolveP = io.resolvePath ?? ((p: string) => path.resolve(p));

  interface StagedOp {
    kind: "write" | "delete" | "move";
    absPath: string;
    displayPath: string;
    destAbsPath?: string;
    content?: string;
    newTag?: string;
  }
  const stagedOps: StagedOp[] = [];

  // Phase 1: Validate all sections & compute final outputs atomically in memory before touching disk.
  for (const section of sections) {
    const absPath = resolveP(section.path);
    const raw = await io.readFile(absPath);

    if (raw === null) {
      if (section.tag !== "NEW") {
        throw new HashlineConflictError(`目标文件不存在: ${section.path}（新建文件请使用 [${section.path}#NEW]）`);
      }
      if (section.hunks.some((h) => h.kind === "rem")) {
        throw new HashlineConflictError(`无法删除不存在的文件: ${section.path}`);
      }
      const createdLines: string[] = [];
      for (const hunk of section.hunks) {
        if (hunk.kind === "put_insert") {
          const rows = hunk.register ? (registers.get(hunk.register) ?? []) : hunk.rows;
          createdLines.push(...rows);
        } else if (hunk.kind === "put_range") {
          const rows = hunk.register ? (registers.get(hunk.register) ?? []) : hunk.rows;
          createdLines.push(...rows);
        }
      }
      const outContent = joinAddressableLines(createdLines, createdLines.length > 0);
      stagedOps.push({
        kind: "write",
        absPath,
        displayPath: section.path,
        content: outContent,
        newTag: computeFileSnapshotTag(outContent),
      });
      continue;
    }

    if (section.tag === "NEW") {
      const actualTag = computeFileSnapshotTag(raw);
      throw new HashlineConflictError(`文件已存在: ${section.path}，当前快照为 [${section.path}#${actualTag}]`);
    }

    const actualTag = computeFileSnapshotTag(raw);
    if (section.tag !== actualTag) {
      const { text } = stripBom(raw);
      const lines = splitAddressableLines(normalizeToLF(text));
      throw new HashlineConflictError(
        `快照标签冲突 (${section.path}: 补丁为 #${section.tag}，磁盘为 #${actualTag})，拒绝静默覆盖。请先重读后再编辑：\n${buildContextExcerpt(section.path, lines, actualTag, 1)}`,
      );
    }

    const { bom, text } = stripBom(raw);
    const ending = detectLineEnding(text);
    const hadTrailingNewline = text.length === 0 || text.endsWith("\n");
    const lf = normalizeToLF(text);
    const originalLines = splitAddressableLines(lf);

    let removed = false;
    let moveDest: string | undefined;

    // Track splices as indexed edits so line numbers stay relative to original snapshot.
    type EditOp =
      | { startIdx: number; deleteCount: number; insertLines: string[]; sortKey: number };
    const edits: EditOp[] = [];
    const touchedRange: Array<[number, number]> = [];

    const markRangeTouched = (start1: number, end1: number) => {
      for (const [a, b] of touchedRange) {
        if (Math.max(a, start1) <= Math.min(b, end1)) {
          throw new HashlineParseError(`同一文件节中存在重叠行范围: ${a}..${b} 与 ${start1}..${end1}`);
        }
      }
      touchedRange.push([start1, end1]);
    };

    for (const hunk of section.hunks) {
      if (hunk.kind === "rem") {
        removed = true;
        continue;
      }
      if (hunk.kind === "mv") {
        moveDest = hunk.dest;
        continue;
      }
      if (hunk.kind === "cut_range") {
        verifyAnchor(section.path, originalLines, actualTag, hunk.start);
        verifyAnchor(section.path, originalLines, actualTag, hunk.end);
        if (hunk.end.line < hunk.start.line) {
          throw new HashlineParseError(`CUT 结束行 (${hunk.end.line}) 小于起始行 (${hunk.start.line})`);
        }
        markRangeTouched(hunk.start.line, hunk.end.line);
        const slice = originalLines.slice(hunk.start.line - 1, hunk.end.line);
        registers.set(hunk.register ?? "__default__", slice);
        edits.push({
          startIdx: hunk.start.line - 1,
          deleteCount: hunk.end.line - hunk.start.line + 1,
          insertLines: [],
          sortKey: hunk.start.line,
        });
        continue;
      }
      if (hunk.kind === "put_range") {
        verifyAnchor(section.path, originalLines, actualTag, hunk.start);
        verifyAnchor(section.path, originalLines, actualTag, hunk.end);
        if (hunk.end.line < hunk.start.line) {
          throw new HashlineParseError(`PUT 结束行 (${hunk.end.line}) 小于起始行 (${hunk.start.line})`);
        }
        markRangeTouched(hunk.start.line, hunk.end.line);
        const rows = hunk.register ? registers.get(hunk.register) : hunk.rows;
        if (!rows) {
          throw new HashlineParseError(`未找到寄存器 @${hunk.register} 的内容`);
        }
        edits.push({
          startIdx: hunk.start.line - 1,
          deleteCount: hunk.end.line - hunk.start.line + 1,
          insertLines: rows,
          sortKey: hunk.start.line,
        });
        continue;
      }
      if (hunk.kind === "put_insert") {
        const rows = hunk.register ? registers.get(hunk.register) : hunk.rows;
        if (!rows) {
          throw new HashlineParseError(`未找到寄存器 @${hunk.register} 的内容`);
        }
        if (hunk.position === "eof") {
          edits.push({
            startIdx: originalLines.length,
            deleteCount: 0,
            insertLines: rows,
            sortKey: originalLines.length + 0.9,
          });
        } else {
          verifyAnchor(section.path, originalLines, actualTag, hunk.anchor!);
          const idx = hunk.position === "before" ? hunk.anchor!.line - 1 : hunk.anchor!.line;
          edits.push({
            startIdx: idx,
            deleteCount: 0,
            insertLines: rows,
            sortKey: hunk.position === "before" ? hunk.anchor!.line - 0.1 : hunk.anchor!.line + 0.1,
          });
        }
      }
    }

    if (removed) {
      stagedOps.push({ kind: "delete", absPath, displayPath: section.path });
      continue;
    }

    const workingLines = originalLines.slice();
    // Apply from bottom to top; for identical sortKey (e.g. multiple inserts at same gap/EOF),
    // apply later hunks first so earlier hunks remain before later hunks in the final output.
    const indexedEdits = edits.map((op, order) => ({ op, order }));
    indexedEdits.sort((a, b) => b.op.sortKey - a.op.sortKey || b.order - a.order);
    for (const { op } of indexedEdits) {
      workingLines.splice(op.startIdx, op.deleteCount, ...op.insertLines);
    }

    const joined = joinAddressableLines(workingLines, hadTrailingNewline);
    const outContent = bom + restoreLineEndings(joined, ending);
    const newTag = computeFileSnapshotTag(outContent);

    if (edits.length > 0 || !moveDest) {
      stagedOps.push({
        kind: "write",
        absPath,
        displayPath: section.path,
        content: outContent,
        newTag,
      });
    }
    if (moveDest) {
      stagedOps.push({
        kind: "move",
        absPath,
        displayPath: section.path,
        destAbsPath: resolveP(moveDest),
        newTag,
      });
    }
  }

  // Phase 2: Execute validated disk operations.
  const result: AppliedHashlineResult = {
    appliedFiles: [],
    deletedFiles: [],
    movedFiles: [],
    newTags: {},
  };

  for (const op of stagedOps) {
    if (op.kind === "delete") {
      await io.deleteFile(op.absPath);
      result.deletedFiles.push(op.displayPath);
    } else if (op.kind === "write") {
      await io.writeFile(op.absPath, op.content ?? "");
      if (!result.appliedFiles.includes(op.displayPath)) result.appliedFiles.push(op.displayPath);
      if (op.newTag) result.newTags[op.displayPath] = op.newTag;
    } else if (op.kind === "move" && op.destAbsPath) {
      await io.moveFile(op.absPath, op.destAbsPath);
      result.movedFiles.push({ from: op.displayPath, to: op.destAbsPath });
    }
  }

  return result;
}
