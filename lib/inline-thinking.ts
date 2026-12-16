import type { AssistantContentBlock, TextContent, ThinkingContent } from "./types";

const INLINE_THINKING_CANDIDATE_RE = /<(?:think(?:ing)?|analysis)/i;
/**
 * Providers sometimes leak a malformed opening tag: `<thinkingNow …` (no `>`),
 * `<thinkingThe screenshot …`, or `<thinking>` with stray extra closers. Match
 * the tag name at tag start whether or not the closing `>` survived.
 */
const INLINE_THINKING_OPEN_RE = /^<(thinking|think|analysis)(?:\s*>|(?=[^\s>])|\s)/i;
const INLINE_THINKING_OPEN_STREAMING_RE = /^<(thinking|think|analysis)(?:\s*>|(?=[^\s>])|\s|$)/i;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/;
const SUMMARY_OPEN_RE = /^<summary\s*>/i;
const SUMMARY_CLOSE_RE = /^<\/summary\s*>/i;
const COMPACTION_SUMMARY_MARKERS = [
  /\bPrimary Request and Intent\b/i,
  /\bKey Technical Concepts\b/i,
  /\bFiles and Code Sections\b/i,
  /\bErrors and fixes\b/i,
  /\bProblem Solving\b/i,
  /\bAll user messages\b/i,
  /\bPending Tasks\b/i,
  /\bCurrent Work\b/i,
  /\bOptional Next Step\b/i,
];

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

function buildCloseTagRegex(tagName: string): RegExp {
  // Providers frequently mix `<thinking>` with `</think>` (or vice versa).
  if (tagName === "thinking" || tagName === "think") {
    return /^<\/think(?:ing)?\s*>/i;
  }
  return new RegExp(`^</${tagName}\\s*>`, "i");
}

function skipConsecutiveCloseTags(text: string, from: number, closeRe: RegExp): number {
  let pos = from;
  while (pos < text.length) {
    let ws = pos;
    while (ws < text.length && /\s/.test(text[ws])) ws += 1;
    if (ws >= text.length || text[ws] !== "<") break;
    const match = text.slice(ws).match(closeRe);
    if (!match) break;
    pos = ws + match[0].length;
  }
  return pos;
}

/**
 * Scan forward from `from` for a matching closing tag outside fenced code
 * blocks and inline backtick code spans. If the provider emitted a premature
 * closer followed by another unmatched closer before any new opening thinking
 * tag, extend through the final unmatched closer so leaked reasoning between
 * stray closers never spills into visible body text.
 */
function findClosingTagOutsideCode(
  text: string,
  from: number,
  closeRe: RegExp,
  options: { extendAcrossPrematureClosers?: boolean } = {},
): { innerEnd: number; closeEnd: number } | null {
  let fence: { marker: string; size: number } | null = null;
  let i = from;
  let found: { innerEnd: number; closeEnd: number } | null = null;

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
      const slice = text.slice(i);
      const closeMatch = slice.match(closeRe);
      if (closeMatch) {
        const closeEnd = skipConsecutiveCloseTags(text, i + closeMatch[0].length, closeRe);
        found = { innerEnd: i, closeEnd };
        if (!options.extendAcrossPrematureClosers) {
          return found;
        }
        i = closeEnd;
        continue;
      }
      if (found && INLINE_THINKING_OPEN_RE.test(slice)) {
        return found;
      }
    }

    i += 1;
  }

  return found;
}

function isCompactionSummaryBody(inner: string): boolean {
  let hits = 0;
  for (const marker of COMPACTION_SUMMARY_MARKERS) {
    if (marker.test(inner)) {
      hits += 1;
      if (hits >= 2) return true;
    }
  }
  return false;
}

function tryConsumeLeakedCompactionSummary(
  text: string,
  from: number,
  options: SplitInlineThinkingOptions,
): { thinking: string; closeEnd: number; unclosed: boolean } | null {
  let pos = from;
  while (pos < text.length && /\s/.test(text[pos])) pos += 1;
  if (pos >= text.length || text[pos] !== "<") return null;
  const openMatch = text.slice(pos).match(SUMMARY_OPEN_RE);
  if (!openMatch) return null;

  const contentStart = pos + openMatch[0].length;
  const closeMatch = findClosingTagOutsideCode(text, contentStart, SUMMARY_CLOSE_RE);
  if (closeMatch) {
    const inner = text.slice(contentStart, closeMatch.innerEnd).trim();
    if (!isCompactionSummaryBody(inner)) return null;
    return { thinking: inner, closeEnd: closeMatch.closeEnd, unclosed: false };
  }

  const remainder = text.slice(contentStart).trim();
  if (isCompactionSummaryBody(remainder) || (options.isStreaming && remainder.length > 0 && /^\s*1\.\s+Primary Request/i.test(remainder))) {
    return { thinking: remainder, closeEnd: text.length, unclosed: true };
  }
  return null;
}

function scanInlineThinkingText(
  text: string,
  options: SplitInlineThinkingOptions = {},
): { blocks: Array<TextContent | ThinkingContent>; hasUnclosedThinking: boolean } {
  const sanitizeBlock = (block: TextContent | ThinkingContent): TextContent | ThinkingContent => {
    if (block.type === "text" && hasLeakedPseudoToolTags(block.text)) {
      return { ...block, text: stripLeakedPseudoToolTags(block.text, options) };
    }
    if (block.type === "thinking" && hasLeakedPseudoToolTags(block.thinking)) {
      return { ...block, thinking: stripLeakedPseudoToolTags(block.thinking, options) };
    }
    return block;
  };

  if (!text || !hasInlineThinkingCandidate(text)) {
    const only: Array<TextContent | ThinkingContent> = text ? [{ type: "text", text }] : [];
    return { blocks: only.map(sanitizeBlock), hasUnclosedThinking: false };
  }

  const openRe = options.isStreaming ? INLINE_THINKING_OPEN_STREAMING_RE : INLINE_THINKING_OPEN_RE;
  const results: Array<TextContent | ThinkingContent> = [];
  let fence: { marker: string; size: number } | null = null;
  let chunkStart = 0;
  let extractedAny = false;
  let hasUnclosedThinking = false;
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
      const openMatch = text.slice(i).match(openRe);
      if (openMatch) {
        const tagName = openMatch[1].toLowerCase();
        // Consume the tag name, an optional `>` and any whitespace right after it.
        let tagEnd = i + 1 + openMatch[1].length;
        while (tagEnd < text.length && (text[tagEnd] === ">" || /\s/.test(text[tagEnd]))) tagEnd += 1;
        const closeRe = buildCloseTagRegex(tagName);
        const closeMatch = findClosingTagOutsideCode(text, tagEnd, closeRe, {
          extendAcrossPrematureClosers: true,
        });

        if (closeMatch) {
          const preceding = text.slice(chunkStart, i).trim();
          if (preceding.length > 0) {
            results.push({ type: "text", text: preceding });
          }
          const inner = text.slice(tagEnd, closeMatch.innerEnd).trim();
          if (inner.length > 0) {
            results.push({ type: "thinking", thinking: inner });
          }
          let nextPos = closeMatch.closeEnd;
          if (tagName === "analysis") {
            const leakedSummary = tryConsumeLeakedCompactionSummary(text, nextPos, options);
            if (leakedSummary) {
              if (leakedSummary.thinking.length > 0) {
                results.push({ type: "thinking", thinking: leakedSummary.thinking });
              }
              nextPos = leakedSummary.closeEnd;
              if (leakedSummary.unclosed) {
                hasUnclosedThinking = true;
              }
            }
          }
          i = nextPos;
          chunkStart = nextPos;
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
          hasUnclosedThinking = true;
          break;
        }
      }
    }

    i += 1;
  }

  if (!extractedAny) {
    return { blocks: [sanitizeBlock({ type: "text", text })], hasUnclosedThinking: false };
  }

  if (chunkStart < text.length) {
    const trailing = text.slice(chunkStart).trim();
    if (trailing.length > 0) {
      results.push({ type: "text", text: trailing });
    }
  }

  return { blocks: results.map(sanitizeBlock), hasUnclosedThinking };
}

export function splitInlineThinkingText(
  text: string,
  options: SplitInlineThinkingOptions = {},
): Array<TextContent | ThinkingContent> {
  return scanInlineThinkingText(text, options).blocks;
}

export function hasUnclosedInlineThinking(text: string): boolean {
  return Boolean(text) && hasInlineThinkingCandidate(text) && scanInlineThinkingText(text, { isStreaming: false }).hasUnclosedThinking;
}

export function stripInlineThinkingText(text: string): string {
  if (!text) return text;
  if (!hasInlineThinkingCandidate(text)) {
    return hasLeakedPseudoToolTags(text) ? stripLeakedPseudoToolTags(text, { isStreaming: false }) : text;
  }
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
      let nextBlock = block;
      if (block.type === "text" && hasLeakedPseudoToolTags(block.text)) {
        nextBlock = { ...block, text: stripLeakedPseudoToolTags(block.text, { isStreaming: options.isStreaming }) };
      } else if (block.type === "thinking" && hasLeakedPseudoToolTags((block as ThinkingContent).thinking)) {
        nextBlock = { ...block, thinking: stripLeakedPseudoToolTags((block as ThinkingContent).thinking, { isStreaming: options.isStreaming }) };
      }
      pushItem(nextBlock, originalIndex, block);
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

/**
 * True when a text chunk is nothing but leftover closing thinking tags, e.g.
 * the `</thinking>` tail left behind by providers that leak nested/unbalanced
 * `<thinking>` markers into the message body. Markdown renders those tags as
 * empty HTML, which used to surface as blank bullet items.
 */
const STRAY_THINKING_TAG_RE = /^(?:<\/?(?:think(?:ing)?|analysis)\s*>\s*)+$/i;
export function isStrayThinkingTagText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && STRAY_THINKING_TAG_RE.test(trimmed);
}

const PSEUDO_TOOL_LEAK_START_RE = /^<\/?(?:parameter|invoke|function_calls|antml:[\w-]+|tool_call)(?:\s+[^>]*)?>/i;
const PSEUDO_TOOL_LEAK_STRIP_RE = /<\/?(?:parameter|invoke|function_calls|antml:[\w-]+|tool_call)(?:\s+[^>]*)?>/gi;
const DSML_LEAK_START_RE = /^<\/?\s*(?:[｜|]\s*){1,2}DSML\s*(?:[｜|]\s*){1,2}[^>]*>/i;
const DSML_LEAK_STRIP_RE = /<\/?\s*(?:[｜|]\s*){1,2}DSML\s*(?:[｜|]\s*){1,2}[^>]*>/gi;

/**
 * True when an assistant text chunk consists purely of leaked XML/DSML
 * pseudo-tool tags (e.g. `<parameter name="bash">` or `</｜｜DSML｜｜ invoke>`)
 * rather than natural-language prose.
 */
export function isLeakedPseudoToolCallText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (DSML_LEAK_START_RE.test(trimmed)) {
    const remainder = trimmed.replace(DSML_LEAK_STRIP_RE, "").trim();
    if (remainder.length === 0) return true;
    return /<\s*\/?\s*(?:[｜|]\s*){1,2}DSML\s*(?:[｜|]\s*){1,2}(?:invoke|parameter|calls|function_calls)/i.test(trimmed);
  }
  if (!PSEUDO_TOOL_LEAK_START_RE.test(trimmed)) return false;
  const remainder = trimmed.replace(PSEUDO_TOOL_LEAK_STRIP_RE, "").trim();
  if (remainder.length === 0) return true;
  // Also catch multi-tag leaked XML tool payloads when the opening tag never closed.
  return /^<(?:invoke|function_calls|antml:[\w-]+|tool_call)(?:\s+[^>]*)?>/i.test(trimmed)
    && trimmed.includes("<parameter");
}

const DSML_OPEN_TAG_RE = /^<\s*(?:[｜|]\s*){1,2}DSML\s*(?:[｜|]\s*){1,2}([\w:-]+)(?:\s+[^<>]*)?>/i;
const DSML_CLOSE_TAG_RE = /^<\/\s*(?:[｜|]\s*){1,2}DSML\s*(?:[｜|]\s*){1,2}([\w:-]+)?(?:\s+[^<>]*)?>/i;
const PSEUDO_TOOL_TAG_AT_START_RE = /^<\/?(?:parameter|invoke|calls|function_calls|antml:[\w-]+|tool_call)(?:\s+[^<>]*)?>/i;
const DSML_PARTIAL_TAIL_RE = /<\s*\/?\s*(?:[｜|]\s*){1,2}DSML\s*(?:[｜|]\s*){1,2}[^<>]*$/i;

/** True when text contains a leaked DeepSeek DSML pseudo-tool tag anywhere (not only at the start). */
export function hasLeakedPseudoToolTags(text: string): boolean {
  return Boolean(text) && /<\s*\/?\s*(?:[｜|]\s*){1,2}DSML\s*(?:[｜|]\s*){1,2}/i.test(text);
}

/**
 * Strip leaked DeepSeek DSML pseudo-tool tags (and paired pseudo-tool blocks)
 * from visible prose, while leaving fenced code blocks and inline code intact.
 * Providers sometimes append `</｜DSML｜ parameter> </｜DSML｜ invoke> </｜DSML｜ calls>`
 * after a normal sentence, which the whole-block check in
 * `isLeakedPseudoToolCallText` did not catch.
 */
export function stripLeakedPseudoToolTags(text: string, options: SplitInlineThinkingOptions = {}): string {
  if (!text || !hasLeakedPseudoToolTags(text)) return text;
  let out = "";
  let fence: { marker: string; size: number } | null = null;
  let i = 0;

  const consumePairedDsmlBlock = (from: number, tagName: string): number | null => {
    const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const closeRe = new RegExp(
      `^<\\/\\s*(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2}${escaped}(?:\\s+[^<>]*)?>`,
      "i",
    );
    let j = from;
    let depth = 1;
    let localFence: { marker: string; size: number } | null = null;
    while (j < text.length) {
      const atLineStart = j === 0 || text[j - 1] === "\n";
      if (atLineStart) {
        const lineEnd = findLineEnd(text, j);
        const line = text.slice(j, lineEnd);
        if (localFence) {
          if (isClosingFenceLine(line, localFence.marker, localFence.size)) localFence = null;
          j = lineEnd;
          continue;
        }
        const fenceMatch = line.match(FENCE_OPEN_RE);
        if (fenceMatch && (fenceMatch[1][0] !== "`" || !(fenceMatch[2] ?? "").includes("`"))) {
          localFence = { marker: fenceMatch[1][0], size: fenceMatch[1].length };
          j = lineEnd;
          continue;
        }
      }
      if (localFence) {
        j = findLineEnd(text, j);
        continue;
      }
      if (text[j] === "`") {
        let count = 0;
        while (j + count < text.length && text[j + count] === "`") count += 1;
        const closeEnd = findClosingInlineCode(text, j + count, count);
        j = closeEnd !== -1 ? closeEnd : j + count;
        continue;
      }
      if (text[j] === "<") {
        const slice = text.slice(j);
        const closeMatch = slice.match(closeRe);
        if (closeMatch) {
          depth -= 1;
          j += closeMatch[0].length;
          if (depth === 0) return j;
          continue;
        }
        const openMatch = slice.match(DSML_OPEN_TAG_RE);
        if (openMatch && openMatch[1].toLowerCase() === tagName.toLowerCase()) {
          depth += 1;
          j += openMatch[0].length;
          continue;
        }
      }
      j += 1;
    }
    return null;
  };

  while (i < text.length) {
    const atLineStart = i === 0 || text[i - 1] === "\n";
    if (atLineStart) {
      const lineEnd = findLineEnd(text, i);
      const line = text.slice(i, lineEnd);
      if (fence) {
        if (isClosingFenceLine(line, fence.marker, fence.size)) fence = null;
        out += line;
        i = lineEnd;
        continue;
      }
      const fenceMatch = line.match(FENCE_OPEN_RE);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        const info = fenceMatch[2] ?? "";
        if (marker !== "`" || !info.includes("`")) {
          fence = { marker, size: fenceMatch[1].length };
          out += line;
          i = lineEnd;
          continue;
        }
      }
    }
    if (fence) {
      const lineEnd = findLineEnd(text, i);
      out += text.slice(i, lineEnd);
      i = lineEnd;
      continue;
    }
    if (text[i] === "`") {
      let count = 0;
      while (i + count < text.length && text[i + count] === "`") count += 1;
      const closeEnd = findClosingInlineCode(text, i + count, count);
      const end = closeEnd !== -1 ? closeEnd : i + count;
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (text[i] === "<") {
      const slice = text.slice(i);
      const openMatch = slice.match(DSML_OPEN_TAG_RE);
      if (openMatch) {
        const blockEnd = consumePairedDsmlBlock(i + openMatch[0].length, openMatch[1]);
        if (blockEnd !== null) {
          i = blockEnd;
          continue;
        }
        i += openMatch[0].length;
        continue;
      }
      const closeMatch = slice.match(DSML_CLOSE_TAG_RE);
      if (closeMatch) {
        i += closeMatch[0].length;
        continue;
      }
      const pseudoMatch = slice.match(PSEUDO_TOOL_TAG_AT_START_RE);
      if (pseudoMatch) {
        i += pseudoMatch[0].length;
        continue;
      }
      if (options.isStreaming) {
        const tailMatch = slice.match(DSML_PARTIAL_TAIL_RE);
        if (tailMatch) {
          i = text.length;
          break;
        }
      }
    }
    out += text[i];
    i += 1;
  }

  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
