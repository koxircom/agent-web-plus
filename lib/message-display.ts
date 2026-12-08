import { stripAnsi } from "./ansi.ts";
import { expandInlineThinkingBlocks } from "./inline-thinking.ts";
import type { AgentMessage, AssistantContentBlock, AssistantMessage, ThinkingContent, ToolCallContent } from "./types";

interface DisplayOptions {
  isStreaming?: boolean;
}

const THINKING_PREVIEW_SOURCE_CHARS = 4_000;

/** The thinking's first line, without stray terminal escapes. */
export function getThinkingPreview(thinking: string): string {
  const head = stripAnsi(thinking.trimStart().slice(0, THINKING_PREVIEW_SOURCE_CHARS)).trimStart();
  return head.match(/^[^\r\n]{0,240}/u)?.[0].trimEnd() ?? "";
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
  return block.type === "thinking" && !block.deferred && !options.isStreaming && block.thinking.trim() === "";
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
    .filter((block) => !isEmptyThinkingBlock(block, options))
    .filter((block) => block.type !== "text" || block.text.trim() !== "");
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
  return blocks.filter((block): block is ToolCallContent => block.type === "toolCall").length;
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
