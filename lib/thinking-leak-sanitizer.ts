import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { hasInlineThinkingCandidate, splitInlineThinkingText } from "./inline-thinking.ts";

interface ContextBlockLike {
  type?: string;
  text?: unknown;
  thinking?: unknown;
  thinkingSignature?: unknown;
}

interface ContextMessageLike {
  role?: string;
  content?: unknown;
}

function isTextBlock(block: unknown): block is ContextBlockLike & { type: "text"; text: string } {
  return Boolean(block && typeof block === "object" && (block as ContextBlockLike).type === "text" && typeof (block as ContextBlockLike).text === "string");
}

function isThinkingBlock(block: unknown): block is ContextBlockLike & { type: "thinking"; thinking: string } {
  return Boolean(block && typeof block === "object" && (block as ContextBlockLike).type === "thinking" && typeof (block as ContextBlockLike).thinking === "string");
}

/**
 * Move leaked `<thinking>` / `<think>` sections out of assistant text blocks into
 * structured thinking blocks before prompt replay, preventing in-context imitation.
 */
export function sanitizeLeakedThinkingInMessages<T extends ContextMessageLike>(
  messages: readonly T[],
): { messages: T[]; changed: boolean } {
  let changed = false;
  const nextMessages: T[] = new Array(messages.length);

  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (message.role !== "assistant" || !Array.isArray(message.content)) {
      nextMessages[i] = message;
      continue;
    }

    const content = message.content;
    const hasCandidate = content.some((block) => isTextBlock(block) && hasInlineThinkingCandidate(block.text));
    if (!hasCandidate) {
      nextMessages[i] = message;
      continue;
    }

    let existingSignature: string | undefined;
    for (const block of content) {
      if (isThinkingBlock(block) && typeof block.thinkingSignature === "string" && block.thinkingSignature.trim()) {
        existingSignature = block.thinkingSignature;
        break;
      }
    }
    const replaySignature = existingSignature ?? "reasoning_content";

    let extractedFromMessage = false;
    const rebuilt: unknown[] = [];

    for (const block of content) {
      if (!isTextBlock(block) || !hasInlineThinkingCandidate(block.text)) {
        rebuilt.push(block);
        continue;
      }

      const split = splitInlineThinkingText(block.text, { isStreaming: false });
      const extractedThinking = split.some((part) => part.type === "thinking");
      if (!extractedThinking) {
        rebuilt.push(block);
        continue;
      }

      extractedFromMessage = true;
      for (const part of split) {
        if (part.type === "thinking") {
          if (part.thinking.trim().length > 0) {
            rebuilt.push({
              type: "thinking",
              thinking: part.thinking,
              thinkingSignature: replaySignature,
            });
          }
        } else if (part.text.trim().length > 0) {
          rebuilt.push(part);
        }
      }
    }

    if (!extractedFromMessage) {
      nextMessages[i] = message;
      continue;
    }

    // Drop blank/1-space placeholder thinking blocks now that real thinking was extracted.
    const nextContent = rebuilt.filter((block) => !(isThinkingBlock(block) && block.thinking.trim() === ""));
    if (nextContent.length === 0) {
      nextMessages[i] = message;
      continue;
    }

    changed = true;
    nextMessages[i] = {
      ...message,
      content: nextContent,
    };
  }

  return changed
    ? { messages: nextMessages, changed: true }
    : { messages: messages as T[], changed: false };
}

export function createThinkingLeakSanitizerExtension(): InlineExtension {
  return {
    name: "pi-web-thinking-leak-sanitizer",
    hidden: true,
    factory: (pi) => {
      pi.on("context", (event) => {
        const result = sanitizeLeakedThinkingInMessages(event.messages);
        return result.changed ? { messages: result.messages } : undefined;
      });
    },
  };
}
