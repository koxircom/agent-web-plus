export type DiffLineSide = "add" | "del" | "ctx";

export interface DiffAnnotation {
  id: string;
  filePath: string;
  lineNumber: number;
  side: DiffLineSide;
  lineContent: string;
  comment: string;
  createdAt?: number;
}

export interface ParsedDiffLine {
  index: number;
  raw: string;
  kind: "meta" | "hunk" | "add" | "del" | "ctx";
  oldLine: number | null;
  newLine: number | null;
  displayLineNumber: number | null;
  side: DiffLineSide | null;
  content: string;
}

export interface DiffPromptContext {
  branch?: string | null;
  scope?: string | null;
  baseRef?: string | null;
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;

export function createDiffAnnotationId(): string {
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isDiffMetaLine(line: string): boolean {
  return (
    line.startsWith("diff --git ") ||
    line.startsWith("index ") ||
    line.startsWith("--- ") ||
    line.startsWith("+++ ") ||
    line.startsWith("new file mode") ||
    line.startsWith("deleted file mode") ||
    line.startsWith("old mode ") ||
    line.startsWith("new mode ") ||
    line.startsWith("rename from ") ||
    line.startsWith("rename to ") ||
    line.startsWith("copy from ") ||
    line.startsWith("copy to ") ||
    line.startsWith("similarity index ") ||
    line.startsWith("dissimilarity index ") ||
    line.startsWith("Binary files ") ||
    line.startsWith("\\ ")
  );
}

export function parseUnifiedDiffLines(diff: string): ParsedDiffLine[] {
  if (!diff) return [];
  const rawLines = diff.split("\n");
  const parsed: ParsedDiffLine[] = [];

  let oldCursor = 0;
  let newCursor = 0;
  let inHunk = false;

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];

    if (raw.startsWith("@@")) {
      const match = HUNK_HEADER_RE.exec(raw);
      if (match) {
        oldCursor = Number.parseInt(match[1], 10);
        newCursor = Number.parseInt(match[2], 10);
        inHunk = true;
      }
      parsed.push({
        index: i,
        raw,
        kind: "hunk",
        oldLine: null,
        newLine: null,
        displayLineNumber: null,
        side: null,
        content: raw,
      });
      continue;
    }

    if (isDiffMetaLine(raw)) {
      if (raw.startsWith("diff --git ")) {
        inHunk = false;
      }
      parsed.push({
        index: i,
        raw,
        kind: "meta",
        oldLine: null,
        newLine: null,
        displayLineNumber: null,
        side: null,
        content: raw,
      });
      continue;
    }

    if (!inHunk) {
      parsed.push({
        index: i,
        raw,
        kind: "meta",
        oldLine: null,
        newLine: null,
        displayLineNumber: null,
        side: null,
        content: raw,
      });
      continue;
    }

    if (raw.startsWith("+")) {
      const lineNumber = newCursor;
      newCursor += 1;
      parsed.push({
        index: i,
        raw,
        kind: "add",
        oldLine: null,
        newLine: lineNumber,
        displayLineNumber: lineNumber,
        side: "add",
        content: raw.slice(1),
      });
      continue;
    }

    if (raw.startsWith("-")) {
      const lineNumber = oldCursor;
      oldCursor += 1;
      parsed.push({
        index: i,
        raw,
        kind: "del",
        oldLine: lineNumber,
        newLine: null,
        displayLineNumber: lineNumber,
        side: "del",
        content: raw.slice(1),
      });
      continue;
    }

    const currentOld = oldCursor;
    const currentNew = newCursor;
    oldCursor += 1;
    newCursor += 1;
    parsed.push({
      index: i,
      raw,
      kind: "ctx",
      oldLine: currentOld,
      newLine: currentNew,
      displayLineNumber: currentNew,
      side: "ctx",
      content: raw.startsWith(" ") ? raw.slice(1) : raw,
    });
  }

  return parsed;
}

function sideLabel(side: DiffLineSide): string {
  if (side === "add") return "+新增行";
  if (side === "del") return "-删除行";
  return "上下文行";
}

function formatInlineCodeSnippet(lineContent: string): string {
  const trimmed = lineContent.trim();
  const clipped = trimmed.length > 180 ? `${trimmed.slice(0, 177)}...` : trimmed;
  if (!clipped) return "`(空行)`";
  if (!clipped.includes("`")) return `\`${clipped}\``;
  return `\`\` ${clipped} \`\``;
}

export function formatDiffAnnotationsPrompt(
  annotations: DiffAnnotation[],
  context: DiffPromptContext = {},
): string {
  const valid = annotations.filter((item) => item.comment.trim().length > 0);
  if (valid.length === 0) return "";

  const grouped = new Map<string, DiffAnnotation[]>();
  for (const item of valid) {
    const list = grouped.get(item.filePath);
    if (list) {
      list.push(item);
    } else {
      grouped.set(item.filePath, [item]);
    }
  }

  const branchPart = context.branch ? `（分支 \`${context.branch}\`${context.scope === "branch" && context.baseRef ? `，对比 \`${context.baseRef}\`` : ""}）` : "";
  const lines: string[] = [
    `请根据以下 ${valid.length} 条代码行级审查批注修改代码${branchPart}：`,
    "",
  ];

  const sideOrder: Record<DiffLineSide, number> = { del: 0, ctx: 1, add: 2 };

  for (const [filePath, fileAnnotations] of grouped.entries()) {
    lines.push(`### \`${filePath}\``);
    const sorted = [...fileAnnotations].sort((a, b) => {
      if (a.lineNumber !== b.lineNumber) return a.lineNumber - b.lineNumber;
      return sideOrder[a.side] - sideOrder[b.side];
    });
    for (const ann of sorted) {
      lines.push(
        `- 第 ${ann.lineNumber} 行（${sideLabel(ann.side)}） ${formatInlineCodeSnippet(ann.lineContent)}`,
      );
      lines.push(`  修改意见：${ann.comment.trim()}`);
    }
    lines.push("");
  }

  lines.push("请逐条定位上述文件与行号完成修改，并确保相关类型检查与单元测试通过。");
  return lines.join("\n").trim();
}
