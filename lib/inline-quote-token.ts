export const INLINE_QUOTE_END = "\u2063";
export const INLINE_QUOTE_PREFIX = "❝ ";

/** Single-line quote preview shared by the composer token and legacy chips. */
export function formatInlineQuotePreview(raw: string, maxChars = 26): string {
  const normalized = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return "";
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}...`;
}

/**
 * Inline quote token stored as real textarea text so quotes flow with the
 * user's text (cursor position, wrapping, undo, delete) instead of a top rail.
 * U+2063 (invisible separator) marks the end of the preview; it has zero width.
 */
export function formatInlineQuoteToken(quote: string, maxChars = 26): string {
  const preview = formatInlineQuotePreview(quote, maxChars);
  return preview ? `${INLINE_QUOTE_PREFIX}${preview}${INLINE_QUOTE_END}` : "";
}

export interface InlineQuoteTextSegment {
  kind: "text" | "quote";
  text: string;
  preview?: string;
}

export function hasInlineQuoteTokens(text: string): boolean {
  return /❝ [^\n\u2063]*\u2063/.test(String(text ?? ""));
}

/** Split composer text into plain-text and inline-quote segments. */
export function parseInlineQuoteSegments(text: string): InlineQuoteTextSegment[] {
  const source = String(text ?? "");
  const segments: InlineQuoteTextSegment[] = [];
  const re = /❝ ([^\n\u2063]*)\u2063/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source))) {
    if (match.index > last) segments.push({ kind: "text", text: source.slice(last, match.index) });
    segments.push({ kind: "quote", text: match[0], preview: match[1] });
    last = match.index + match[0].length;
  }
  if (last < source.length) segments.push({ kind: "text", text: source.slice(last) });
  return segments;
}

function serializeQuoteBlock(item: { quote: string; comment?: string }, index: number): string {
  const quoteLines = String(item.quote || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const firstLine = quoteLines[0] || "";
  const lines = [`> **引用 [${index + 1}]**：${firstLine}`];
  for (let i = 1; i < quoteLines.length; i += 1) lines.push(`> ${quoteLines[i]}`);
  const comment = String(item.comment || "").trim();
  if (comment) {
    const commentLines = comment.split("\n");
    lines.push(`> **注释**：${commentLines[0]}`);
    for (let i = 1; i < commentLines.length; i += 1) lines.push(`> ${commentLines[i]}`);
  }
  return lines.join("\n");
}

/**
 * Serialize inline composer quotes in their actual text-flow position.
 * Each token is replaced by its full quote block at that spot instead of being
 * hoisted above the body. Tokens that no longer exist in the text are dropped.
 */
export function serializeInlineQuoteAnnotations(
  items: readonly { quote: string; comment?: string }[],
  body: string,
): string {
  const source = String(body ?? "");
  const used = new Set<number>();
  let output = "";
  let last = 0;
  const re = /❝ ([^\n\u2063]*)\u2063/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source))) {
    const before = source.slice(last, match.index);
    output += before;
    const preview = match[1];
    let itemIndex = items.findIndex((item, index) => !used.has(index) && formatInlineQuotePreview(item.quote) === preview);
    if (itemIndex < 0) itemIndex = items.findIndex((_, index) => !used.has(index));
    if (itemIndex >= 0) {
      used.add(itemIndex);
      const block = serializeQuoteBlock(items[itemIndex], itemIndex);
      const needsLeadingBreak = output.length > 0 && !output.endsWith("\n");
      const nextChar = source[match.index + match[0].length] || "";
      const needsTrailingBreak = Boolean(nextChar) && nextChar !== "\n";
      output += `${needsLeadingBreak ? "\n\n" : ""}${block}${needsTrailingBreak ? "\n\n" : ""}`;
    } else {
      output += `${INLINE_QUOTE_PREFIX}${preview}`;
    }
    last = match.index + match[0].length;
  }
  output += source.slice(last);
  return output.replace(/\u2063/g, "").replace(/\n{3,}/g, "\n\n").trim();
}
