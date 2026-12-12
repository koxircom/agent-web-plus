import type { AssistantContentBlock, TextContent, ThinkingContent } from "./types";

const INLINE_THINKING_CANDIDATE_RE = /<(?:think(?:ing)?|analysis)\s*>/i;
const INLINE_THINKING_OPEN_RE = /^<(thinking|think|analysis)\s*>/i;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/;

export interface SplitInlineThinkingOptions {
  isStreaming?: boolean;
}

export interface ExpandedAssistantBlockItem {
  block: AssistantContentBlock;
  originalIndex: number;
  subIndex: number;
  sourceBlock: AssistantContentBlock;
}

export function hasInlineThinkingCandidate(text: string): boolean {
  return INLINE_THINKING_CANDIDATE_RE.test(text);
}

function findLineEnd(text: string, from: number): number {
  const nl = text.indexOf("\n", from);
  return nl === -1 ? text.length : nl + 1;
}

function findClosingInlineCode(text: string, openEnd: number, tickCount: number): number {
  let pos = openEnd;
  while (pos < text.length) {
    if (text[pos] !== "`") {
      pos += 1;
      continue;
    }
    let count = 0;
    while (pos + count < text.length && text[pos + count] === "`") {
      count += 1;
    }
    if (count === tickCount) {
      return pos + count;
    }
    pos += count;
  }
  return -1;
}

function isClosingFenceLine(line: string, marker: string, size: number): boolean {
  let i = 0;
  while (i < line.length && i < 3 && line[i] === " ") i += 1;
  let count = 0;
  while (i < line.length && line[i] === marker) {
    count += 1;
    i += 1;
  }
  if (count < size) return false;
  while (i < line.length) {
    const ch = line[i];
    if (ch !== " " && ch !== "\t" && ch !== "\r" && ch !== "\n") return false;
    i += 1;
  }
  return true;
}

export function splitInlineThinkingText(
  text: string,
  options: SplitInlineThinkingOptions = {},
): Array<TextContent | ThinkingContent> {
  if (!text || !hasInlineThinkingCandidate(text)) {
    return text ? [{ type: "text", text }] : [];
  }

  const results: Array<TextContent | ThinkingContent> = [];
  let fence: { marker: string; size: number } | null = null;
  let chunkStart = 0;
  let extractedAny = false;
  let i = 0;

  while (i < text.length) {
    const atLineStart = i === 0 || text[i - 1] === "\n";
    if (atLineStart) {
      const lineEnd = findLineEnd(text, i);
      const line = text.slice(i, lineEnd);
      if (fence) {
        if (isClosingFenceLine(line, fence.marker, fence.size)) {
          fence = null;
        }
        i = lineEnd;
        continue;
      }
      const fenceMatch = line.match(FENCE_OPEN_RE);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        const info = fenceMatch[2] ?? "";
        if (marker !== "`" || !info.includes("`")) {
          fence = { marker, size: fenceMatch[1].length };
          i = lineEnd;
          continue;
        }
      }
    }

    if (fence) {
      i = findLineEnd(text, i);
      continue;
    }

    if (text[i] === "`") {
      let count = 0;
      while (i + count < text.length && text[i + count] === "`") {
        count += 1;
      }
      const closeEnd = findClosingInlineCode(text, i + count, count);
      i = closeEnd !== -1 ? closeEnd : i + count;
      continue;
    }

    if (text[i] === "<") {
      const openMatch = text.slice(i).match(INLINE_THINKING_OPEN_RE);
      if (openMatch) {
        const tagName = openMatch[1].toLowerCase();
        const tagEnd = i + openMatch[0].length;
        const closeRe = new RegExp(`</${tagName}\\s*>`, "i");
        const closeMatch = closeRe.exec(text.slice(tagEnd));

        if (closeMatch) {
          const preceding = text.slice(chunkStart, i).trim();
          if (preceding.length > 0) {
            results.push({ type: "text", text: preceding });
          }
          const inner = text.slice(tagEnd, tagEnd + closeMatch.index).trim();
          if (inner.length > 0) {
            results.push({ type: "thinking", thinking: inner });
          }
          const closeEnd = tagEnd + closeMatch.index + closeMatch[0].length;
          i = closeEnd;
          chunkStart = closeEnd;
          extractedAny = true;
          continue;
        }

        const isAtVeryStart = text.slice(0, i).trim().length === 0;
        if (options.isStreaming || isAtVeryStart) {
          const preceding = text.slice(chunkStart, i).trim();
          if (preceding.length > 0) {
            results.push({ type: "text", text: preceding });
          }
          const remainder = text.slice(tagEnd).trimStart();
          if (remainder.length > 0 || options.isStreaming) {
            results.push({ type: "thinking", thinking: remainder });
          }
          i = text.length;
          chunkStart = text.length;
          extractedAny = true;
          break;
        }
      }
    }

    i += 1;
  }

  if (!extractedAny) {
    return [{ type: "text", text }];
  }

  if (chunkStart < text.length) {
    const trailing = text.slice(chunkStart).trim();
    if (trailing.length > 0) {
      results.push({ type: "text", text: trailing });
    }
  }

  return results;
}

export function stripInlineThinkingText(text: string): string {
  if (!text || !hasInlineThinkingCandidate(text)) return text;
  const parts = splitInlineThinkingText(text, { isStreaming: false });
  if (parts.length === 1 && parts[0].type === "text" && parts[0].text === text) {
    return text;
  }
  return parts
    .filter((block): block is TextContent => block.type === "text" && block.text.trim().length > 0)
    .map((block) => block.text)
    .join("\n\n");
}

export function expandInlineThinkingBlocks(
  blocks: readonly AssistantContentBlock[],
  options: {
    isStreaming?: boolean;
    displayBlockIndices?: readonly number[];
  } = {},
): ExpandedAssistantBlockItem[] {
  const expanded: ExpandedAssistantBlockItem[] = [];
  const seenOriginalCounts = new Map<number, number>();
  const pushItem = (
    block: AssistantContentBlock,
    originalIndex: number,
    sourceBlock: AssistantContentBlock,
  ) => {
    const subIndex = seenOriginalCounts.get(originalIndex) ?? 0;
    seenOriginalCounts.set(originalIndex, subIndex + 1);
    expanded.push({ block, originalIndex, subIndex, sourceBlock });
  };

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (!block || typeof block !== "object" || typeof (block as { type?: unknown }).type !== "string") continue;
    const originalIndex = options.displayBlockIndices?.[index] ?? index;
    if (block.type !== "text" || !hasInlineThinkingCandidate(block.text)) {
      pushItem(block, originalIndex, block);
      continue;
    }
    const split = splitInlineThinkingText(block.text, { isStreaming: options.isStreaming });
    if (split.length === 1 && split[0].type === "text" && split[0].text === block.text) {
      pushItem(block, originalIndex, block);
      continue;
    }
    for (const part of split) {
      pushItem(part, originalIndex, block);
    }
  }
  return expanded;
}
