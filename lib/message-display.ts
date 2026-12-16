import { stripAnsi } from "./ansi.ts";
import { expandInlineThinkingBlocks, hasUnclosedInlineThinking, isLeakedPseudoToolCallText, isStrayThinkingTagText } from "./inline-thinking.ts";
import type { AgentMessage, AssistantContentBlock, AssistantMessage, AssistantNoReplyReason, ThinkingContent, ToolCallContent } from "./types";

export type { AssistantNoReplyReason } from "./types";

interface DisplayOptions {
  isStreaming?: boolean;
}

const THINKING_PREVIEW_SOURCE_CHARS = 4_000;

/** The thinking's first line, without stray terminal escapes. */
export function getThinkingPreview(thinking: string): string {
  const head = stripAnsi(thinking.trimStart().slice(0, THINKING_PREVIEW_SOURCE_CHARS)).trimStart();
  return head.match(/^[^\r\n]{0,240}/u)?.[0].trimEnd() ?? "";
}

export interface ParsedSystemInterrupt {
  reason: string;
  rule: string;
  path: string;
  matchedExcerpt: string;
  compliance: string;
  body: string;
}

const SYSTEM_INTERRUPT_RE = /^<system-interrupt\b([^>]*)>([\s\S]*?)<\/system-interrupt>$/i;

function readXmlAttr(attrs: string, name: string): string {
  const match = new RegExp(`\\b${name}="([^"]*)"`, "i").exec(attrs);
  return match ? match[1].trim() : "";
}

/**
 * Parse internal TTSR `<system-interrupt ...>...</system-interrupt>` prompts
 * persisted as `role: "user"` so the UI renders them as compact system-guard
 * notices instead of fake user chat bubbles.
 */
export function parseSystemInterruptText(text: string): ParsedSystemInterrupt | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith("<system-interrupt")) return null;
  const match = SYSTEM_INTERRUPT_RE.exec(trimmed);
  if (!match) return null;
  const attrs = match[1] ?? "";
  const body = (match[2] ?? "").trim();
  const reason = readXmlAttr(attrs, "reason") || "rule_violation";
  const rule = readXmlAttr(attrs, "rule") || "Rule Guard";
  const path = readXmlAttr(attrs, "path");
  const excerptMatch = /^Matched excerpt(?: \([^)]*\))?:\s*(.+)$/im.exec(body);
  const complianceMatch = /MUST comply:\s*([\s\S]+)$/i.exec(body);
  return {
    reason,
    rule,
    path,
    matchedExcerpt: excerptMatch ? excerptMatch[1].trim() : "",
    compliance: complianceMatch ? complianceMatch[1].trim() : body,
    body,
  };
}

export function isSystemInterruptMessage(message: { role?: string; content?: unknown } | null | undefined): boolean {
  if (!message || message.role !== "user") return false;
  if (typeof message.content === "string") {
    return parseSystemInterruptText(message.content) !== null;
  }
  if (Array.isArray(message.content)) {
    const text = message.content
      .filter((b): b is { type: string; text?: string } => Boolean(b) && typeof b === "object" && (b as { type?: unknown }).type === "text")
      .map((b) => (typeof b.text === "string" ? b.text : ""))
      .join("\n");
    return parseSystemInterruptText(text) !== null;
  }
  return false;
}

/** SDK custom-message display controls UI only; keep the original in model context. */
export function isHiddenCustomMessage(message: { role?: AgentMessage["role"]; customType?: string; display?: boolean }): boolean {
  return message.role === "custom" && (
    message.display === false
    || message.customType === "pi-quick-action-analysis"
  );
}

export function isMessageGroupAnchor(message: { role?: AgentMessage["role"]; customType?: string; display?: boolean }): boolean {
  if (isHiddenCustomMessage(message)) return false;
  // A background subagent completion starts a new displayed turn, same as a
  // user message or compaction summary. Other custom messages stay inside the turn.
  return message.role === "user"
    || (message.role === "custom" && (
      message.customType === "compaction"
      || message.customType === "pi-web:subagent-notification"
    ));
}

export function isEmptyThinkingBlock(block: AssistantContentBlock, options: DisplayOptions = {}): block is ThinkingContent {
  return Boolean(block) && block.type === "thinking" && !block.deferred && !options.isStreaming && block.thinking.trim() === "";
}

export function isHiddenAssistantTextBlock(block: AssistantContentBlock, options: DisplayOptions = {}): boolean {
  if (!block || block.type !== "text") return false;
  if (block.text.trim() === "") return true;
  if (isStrayThinkingTagText(block.text)) return true;
  return !options.isStreaming && isLeakedPseudoToolCallText(block.text);
}

export function getDisplayableAssistantBlocks(
  message: AssistantMessage,
  options: DisplayOptions = {},
): AssistantContentBlock[] {
  return expandInlineThinkingBlocks(message.content ?? [], {
    isStreaming: options.isStreaming,
    displayBlockIndices: message.displayBlockIndices,
  })
    .map(({ block }) => block)
    .filter((block) => Boolean(block) && !isEmptyThinkingBlock(block, options) && !isHiddenAssistantTextBlock(block, options));
}

export function getAssistantErrorMessage(
  message: AssistantMessage,
  options: DisplayOptions = {},
): string | null {
  if (options.isStreaming || message.retryAttempt || message.stopReason !== "error") return null;
  return message.errorMessage?.trim() || "Unknown provider error";
}

/** Mark only the latest completed provider failure as superseded by auto-retry. */
export function markLatestAssistantRetryAttempt(messages: AgentMessage[]): AgentMessage[] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "assistant" || message.stopReason !== "error") continue;
    if (message.retryAttempt) return messages;
    const next = [...messages];
    next[index] = { ...message, retryAttempt: true };
    return next;
  }
  return messages;
}

/**
 * A turn that ended on `stopReason: "length"` spent its whole output budget
 * (often on reasoning alone) and produced no final answer; without a notice it
 * looks like a hung session. The copy lives in i18n (`chat.truncatedByOutputLimit`).
 */
export function isAssistantTruncated(
  message: AssistantMessage,
  options: DisplayOptions = {},
): boolean {
  return !options.isStreaming && message.stopReason === "length";
}

/**
 * Detect when a finished assistant step ends without any visible public reply
 * (e.g. an unclosed `<thinking>` swallowed the answer, thinking-only stop,
 * mid-turn abort/cancel, or an empty `stop` payload) so UI never goes blank.
 */
export function getAssistantNoReplyReason(
  message: AssistantMessage,
  options: DisplayOptions = {},
): AssistantNoReplyReason | null {
  if (options.isStreaming) return null;
  if (message.noReplyReason) return message.noReplyReason;
  if (message.retryAttempt || getAssistantErrorMessage(message, options) || isAssistantTruncated(message, options)) {
    return null;
  }
  const stopReason = message.stopReason;
  if (!stopReason || stopReason === "toolUse") return null;

  const blocks = getDisplayableAssistantBlocks(message, options);
  if (blocks.some((block) => block.type === "text" || block.type === "image")) return null;

  if (stopReason === "aborted" || stopReason === "cancelled") {
    return "aborted";
  }

  if (blocks.some((block) => block.type === "toolCall")) return null;
  if (stopReason !== "stop" && stopReason !== "end_turn") return null;

  const expandedBlocks = expandInlineThinkingBlocks(message.content ?? [], {
    isStreaming: false,
    displayBlockIndices: message.displayBlockIndices,
  });
  if (expandedBlocks.some(({ block, sourceBlock }) => (
    (block.type === "text" && isLeakedPseudoToolCallText(block.text))
    || (sourceBlock.type === "text" && isLeakedPseudoToolCallText(sourceBlock.text))
  ))) {
    return "leaked-tool-call";
  }

  const hasUnclosedInline = (message.content ?? []).some(
    (block) => Boolean(block && block.type === "text" && hasUnclosedInlineThinking(block.text)),
  );
  if (hasUnclosedInline) return "unclosed-thinking";

  return blocks.some((block) => block.type === "thinking") ? "thinking-only" : "empty";
}

function isFinalAnswerBlock(block: AssistantContentBlock): boolean {
  return block.type === "text" || block.type === "image";
}

export function splitFinalAssistantBlocks(
  message: AssistantMessage,
  options: DisplayOptions = {},
): { answerBlocks: AssistantContentBlock[]; processBlocks: AssistantContentBlock[] } {
  const blocks = getDisplayableAssistantBlocks(message, options);
  const lastProcessIndex = blocks.findLastIndex((block) => !isFinalAnswerBlock(block));
  if (lastProcessIndex === -1) {
    return { answerBlocks: blocks, processBlocks: [] };
  }
  return {
    answerBlocks: blocks.slice(lastProcessIndex + 1),
    processBlocks: blocks.slice(0, lastProcessIndex + 1),
  };
}

export function countToolCallBlocks(blocks: AssistantContentBlock[]): number {
  return blocks.filter((block): block is ToolCallContent => Boolean(block) && block.type === "toolCall").length;
}

/** The messages' summed `usage.cost.total`, as their usage lines show it; undefined when none costs anything. */
export function sumCost(messages: readonly (AgentMessage | undefined)[]): number | undefined {
  let total = 0;
  for (const message of messages) {
    if (!message || message.role !== "assistant") continue;
    const cost = message.usage?.cost?.total;
    if (typeof cost === "number" && Number.isFinite(cost) && cost > 0) total += cost;
  }
  return total > 0 ? total : undefined;
}
