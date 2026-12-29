"use client";

import { useRef, useState, type ReactNode } from "react";
import { MarkdownBody } from "../MarkdownBody";
import { NativeCodeScanPre } from "../NativeCodeScanPre";
import { useI18n } from "@/hooks/useI18n";
import { isEnhancementPluginEnabled, PROCESS_COLLAPSE_CHANGE_EVENT } from "@/lib/enhancement-chat-bridge";
import type { FileLinkTarget } from "@/lib/file-links";
import { stripUserMessageDimensionNotes } from "@/lib/message-file-attachments";
import { formatCompactTokens } from "@/lib/format-tokens";
import { copyText } from "@/lib/clipboard";
import type { NativeTurnDuration } from "@/lib/native-turn-duration";
import type { NativeTurnUsageValue } from "@/lib/native-turn-usage";
import type { ModelSpeedMetric } from "@/lib/native-model-speed";
import type { LiveTaskTiming } from "../NativeLiveStopwatch";
import type { AddHistoryImage } from "../NativeHistoryImageContext";
import type { WrittenFile } from "@/lib/turn-written-files";
import type {
  AgentMessage,
  AssistantContentBlock,
  AssistantMessage,
  CustomMessage,
  ImageContent,
  TextContent,
  ToolCallContent,
  ToolResultMessage,
  UserMessage,
} from "@/lib/types";

// CJK chars ~1 token each (GLM/DeepSeek/GPT-o200k); other chars ~4 chars/token.
const CJK_PATTERN = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}\uac00-\ud7af]/u;
function estimateTokens(text: string): number {
  let cjk = 0;
  let rest = 0;
  for (const ch of text) {
    if (CJK_PATTERN.test(ch)) cjk++;
    else rest++;
  }
  return cjk + rest / 4;
}

export interface TokenEstimateCacheEntry {
  text: string;
  tokens: number;
}

export function getTokenEstimateText(block: AssistantContentBlock): string | null {
  if (!block) return null;
  if (block.type === "text") return block.text;
  if (block.type === "thinking") return block.thinking;
  if (block.type === "toolCall") return block.rawInput ?? null;
  return null;
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

export function estimateUpdatedTokens(previous: TokenEstimateCacheEntry | undefined, text: string): number {
  if (!previous || !text.startsWith(previous.text)) return estimateTokens(text);

  let baseTokens = previous.tokens;
  let suffixStart = previous.text.length;
  // A streamed delta can complete a surrogate pair that was counted as two
  // non-CJK code points in the previous update.
  if (
    suffixStart > 0
    && suffixStart < text.length
    && isHighSurrogate(previous.text.charCodeAt(suffixStart - 1))
    && isLowSurrogate(text.charCodeAt(suffixStart))
  ) {
    baseTokens -= 1 / 4;
    suffixStart--;
  }
  return baseTokens + estimateTokens(text.slice(suffixStart));
}

export function stripMarkdownForThinkingPreview(text: string): string {
  return text
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s?/, "")
    .replace(/^(?:[-*+]|\d+\.)\s+/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .trim();
}

const TOOL_COLLAPSE_PLUGIN_ID = "task-tool-auto-collapse";
const TOOL_COLLAPSE_SETTINGS_STORAGE_KEY = "pi-enh-settings-v1";
const TOOL_COLLAPSE_LEGACY_STORAGE_KEY = `pi-enh-plugin-${TOOL_COLLAPSE_PLUGIN_ID}`;

export function isToolAutoCollapseEnabled(): boolean {
  return isEnhancementPluginEnabled(TOOL_COLLAPSE_PLUGIN_ID);
}

export function getToolAutoCollapseServerSnapshot(): boolean {
  return true;
}

export function subscribeToolAutoCollapsePreferences(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handleStorage = (event: StorageEvent) => {
    if (
      event.key === null
      || event.key === TOOL_COLLAPSE_SETTINGS_STORAGE_KEY
      || event.key === TOOL_COLLAPSE_LEGACY_STORAGE_KEY
    ) {
      onChange();
    }
  };
  window.addEventListener(PROCESS_COLLAPSE_CHANGE_EVENT, onChange);
  window.addEventListener("pi-enh-settings-changed", onChange);
  window.addEventListener("pi-enh-state-change", onChange);
  window.addEventListener("storage", handleStorage);
  return () => {
    window.removeEventListener(PROCESS_COLLAPSE_CHANGE_EVENT, onChange);
    window.removeEventListener("pi-enh-settings-changed", onChange);
    window.removeEventListener("pi-enh-state-change", onChange);
    window.removeEventListener("storage", handleStorage);
  };
}

const MAX_THINKING_CACHE_ENTRIES = 100;
const thinkingContentCache = new Map<string, Promise<string>>();

// Messages larger than this skip markdown rendering entirely. react-markdown +
// KaTeX + syntax highlighting on multi-hundred-KB payloads (e.g. pasted HAR or
// log dumps) freezes the browser main thread.
const MAX_MARKDOWN_CHARS = 100_000;

function formatMessageBytes(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} MB`;
  if (n >= 1_000) return `${Math.round(n / 1_000)} KB`;
  return `${n} B`;
}

/**
 * MarkdownBody with an oversized-content guard: huge messages render as a
 * click-to-reveal plain-text <pre> instead of running the markdown pipeline.
 */
export function SafeMarkdownBody({ children, className, maxHeight, ...props }: React.ComponentProps<typeof MarkdownBody> & { maxHeight?: number }) {
  const { t } = useI18n();
  const [showRaw, setShowRaw] = useState(false);

  if (children.length <= MAX_MARKDOWN_CHARS) {
    const body = <MarkdownBody className={className} {...props}>{children}</MarkdownBody>;
    return maxHeight === undefined ? body : <div style={{ maxHeight, overflowY: "auto", minWidth: 0 }}>{body}</div>;
  }
  if (!showRaw) {
    return (
      <button
        onClick={() => setShowRaw(true)}
        style={{
          display: "block",
          width: "100%",
          margin: "4px 0",
          padding: "7px 10px",
          border: "1px solid var(--border)",
          borderRadius: 6,
          background: "var(--bg-panel)",
          color: "var(--text-muted)",
          cursor: "pointer",
          fontSize: 12,
          textAlign: "left",
        }}
      >
        ⚠ {t("i18n.largeMessageReveal", { size: formatMessageBytes(children.length) })}
      </button>
    );
  }
  return (
    <div className={className} style={{ maxHeight: maxHeight ?? 420, overflow: "auto", fontSize: "calc(12px + var(--chat-font-size-offset, 0px))", lineHeight: 1.5 }}>
      <NativeCodeScanPre
        style={{
          margin: 0,
          padding: "8px 10px",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          fontFamily: "var(--font-mono)",
          color: "var(--text-muted)",
        }}
      >
        {children}
      </NativeCodeScanPre>
    </div>
  );
}

// Cap the user "sent" bubble's height so an abnormally long message does not
// push the conversation off screen; overflow scrolls inside the bubble.
export const USER_TEXT_MAX_HEIGHT = 300;

export function loadThinkingContent(sessionId: string, entryId: string, blockIndex: number): Promise<string> {
  const key = `${sessionId}:${entryId}:${blockIndex}`;
  const cached = thinkingContentCache.get(key);
  if (cached) {
    thinkingContentCache.delete(key);
    thinkingContentCache.set(key, cached);
    return cached;
  }

  const request = fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/entries/${encodeURIComponent(entryId)}/thinking?blockIndex=${blockIndex}`,
    { headers: { "X-Pi-Native-Thinking": "1" } },
  ).then(async (response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json() as { thinking?: unknown };
    if (typeof data.thinking !== "string") throw new Error("Invalid thinking response");
    return data.thinking;
  }).catch((error) => {
    thinkingContentCache.delete(key);
    throw error;
  });

  thinkingContentCache.set(key, request);
  if (thinkingContentCache.size > MAX_THINKING_CACHE_ENTRIES) {
    const oldestKey = thinkingContentCache.keys().next().value;
    if (oldestKey) thinkingContentCache.delete(oldestKey);
  }
  return request;
}

export interface MessageViewProps {
  message: AgentMessage;
  liveTaskTiming?: LiveTaskTiming | null;
  turnDuration?: NativeTurnDuration | null;
  turnUsage?: NativeTurnUsageValue | null;
  turnSpeed?: ModelSpeedMetric | null;
  /** The unsplit source entry retains usage shared by all display segments. */
  speedSourceMessage?: AssistantMessage;
  isStreaming?: boolean;
  toolResults?: Map<string, ToolResultMessage>;
  modelNames?: Record<string, string>;
  cwd?: string;
  executionEngine?: "pi" | "codex" | "acp";
  connectionId?: string | null;
  composerFilePasteEnabled?: boolean;
  onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenCheckpoints?: (targetTurnId?: string | null) => void;
  onAddHistoryImage?: AddHistoryImage;
  entryId?: string;
  searchBlock?: AssistantContentBlock;
  onFork?: (entryId: string) => void;
  forking?: boolean;
  onNavigate?: (entryId: string) => Promise<boolean>;
  onEditContent?: (message: UserMessage) => void;
  showTimestamp?: boolean;
  compactProgress?: boolean;
  hideRepeatedHeader?: boolean;
  prevTimestamp?: number;
  sessionId?: string;
  /**
   * Files this turn wrote, derived by the caller from the whole turn's
   * successful write/edit tool calls. ChatWindow computes this because the
   * saved-message path splits tool calls into their own entries, leaving the
   * final answer text-only.
   */
  writtenFiles?: WrittenFile[];
  turnNumber?: number;
  toolCallsSettled?: boolean;
  withNotices?: boolean;
}

export function getModelDisplayName(
  provider: string,
  responseModel: string,
  modelNames?: Record<string, string>,
): string {
  const normalizedProvider = provider.toLowerCase();
  const normalizedResponse = responseModel.toLowerCase();
  const configured = Object.entries(modelNames ?? {}).flatMap(([key, name]) => {
    const separator = key.indexOf(":");
    return separator > 0 && key.slice(0, separator).toLowerCase() === normalizedProvider
      ? [{ id: key.slice(separator + 1).toLowerCase(), name }]
      : [];
  });
  return configured.find((model) => model.id === normalizedResponse)?.name
    ?? configured.find((model) => normalizedResponse.endsWith(`/${model.id}`))?.name
    ?? Object.entries(modelNames ?? {}).find(([key]) => key.toLowerCase() === normalizedResponse)?.[1]
    ?? `${provider}/${responseModel}`;
}

export function formatTime(ts?: number): string | null {
  if (!ts) return null;
  const d = new Date(ts);
  const now = new Date();
  const isToday = d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (isToday) return time;
  const date = d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() !== now.getFullYear() ? "numeric" : undefined });
  return `${date} ${time}`;
}

export function replaceUserMessageText(message: UserMessage, text: string): UserMessage {
  if (typeof message.content === "string") return { ...message, content: text };

  const content: Array<TextContent | ImageContent> = [];
  let replaced = false;
  for (const block of message.content) {
    if (!block) continue;
    if (block.type !== "text") {
      content.push(block);
      continue;
    }
    if (!replaced) {
      content.push({ ...block, text });
      replaced = true;
    }
  }
  if (!replaced) content.unshift({ type: "text", text });
  return { ...message, content };
}

export function haveSameRelevantToolResults(
  message: AgentMessage,
  previous: Map<string, ToolResultMessage> | undefined,
  next: Map<string, ToolResultMessage> | undefined,
): boolean {
  if (previous === next || message.role !== "assistant") return true;
  for (const block of (message as AssistantMessage).content ?? []) {
    if (block?.type === "toolCall" && previous?.get(block.toolCallId) !== next?.get(block.toolCallId)) {
      return false;
    }
  }
  return true;
}

export function haveSameMessagePresentation(previous: AgentMessage, next: AgentMessage): boolean {
  if (previous === next) return true;
  if (previous.role !== next.role) return false;
  if (previous.role === "assistant" && next.role === "assistant") {
    if (
      previous.timestamp !== next.timestamp
      || previous.provider !== next.provider
      || previous.model !== next.model
      || previous.stopReason !== next.stopReason
      || previous.errorMessage !== next.errorMessage
      || previous.retryAttempt !== next.retryAttempt
      || previous.noReplyReason !== next.noReplyReason
      || previous.usage !== next.usage
    ) {
      return false;
    }
    const prevBlocks = previous.content ?? [];
    const nextBlocks = next.content ?? [];
    if (prevBlocks.length !== nextBlocks.length) return false;
    for (let i = 0; i < prevBlocks.length; i += 1) {
      if (prevBlocks[i] !== nextBlocks[i]) return false;
    }
    const prevIndices = previous.displayBlockIndices;
    const nextIndices = next.displayBlockIndices;
    if (prevIndices !== nextIndices) {
      if (!prevIndices || !nextIndices || prevIndices.length !== nextIndices.length) return false;
      for (let i = 0; i < prevIndices.length; i += 1) {
        if (prevIndices[i] !== nextIndices[i]) return false;
      }
    }
    return true;
  }
  return false;
}

export function haveSameWrittenFiles(previous: WrittenFile[] | undefined, next: WrittenFile[] | undefined): boolean {
  if (previous === next) return true;
  const prevLen = previous?.length ?? 0;
  const nextLen = next?.length ?? 0;
  if (prevLen !== nextLen) return false;
  if (prevLen === 0) return true;
  for (let i = 0; i < prevLen; i += 1) {
    if (previous![i]?.filePath !== next![i]?.filePath) return false;
  }
  return true;
}

export function stripSerializedAnnotationBlocks(content: string): string {
  return content.replace(/<pi_annotations>[\s\S]*?<\/pi_annotations>\s*/g, "");
}

export interface ParsedSerializedQuote {
  index: number;
  text: string;
  comment?: string;
}

/**
 * Parse leading serialized quote blocks produced by serializeAnnotations():
 *   > **引用 [1]**：first line
 *   > continuation line
 *   > **注释**：optional comment
 *
 * Returns the extracted full untruncated quotes and the remaining user body text.
 */
export function parseSerializedQuoteBlocks(content: string): {
  quotes: ParsedSerializedQuote[];
  body: string;
} {
  const source = String(content ?? "").replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  const quotes: ParsedSerializedQuote[] = [];
  let i = 0;

  while (i < lines.length) {
    // Skip leading blank lines between quote blocks
    while (i < lines.length && lines[i].trim() === "") {
      i += 1;
    }
    if (i >= lines.length) break;

    const headerMatch = lines[i].match(/^>\s*\*\*引用\s*\[(\d+)\]\*\*[：:]\s?(.*)$/);
    if (!headerMatch) {
      break;
    }

    const index = Number(headerMatch[1]) || quotes.length + 1;
    const quoteLines: string[] = [headerMatch[2]];
    const commentLines: string[] = [];
    let inComment = false;
    i += 1;

    while (i < lines.length && /^>/.test(lines[i])) {
      const inner = lines[i].replace(/^>\s?/, "");
      const commentMatch = !inComment ? inner.match(/^\*\*注释\*\*[：:]\s?(.*)$/) : null;
      if (commentMatch) {
        inComment = true;
        commentLines.push(commentMatch[1]);
      } else if (inComment) {
        commentLines.push(inner);
      } else {
        quoteLines.push(inner);
      }
      i += 1;
    }

    const text = quoteLines.join("\n").trim();
    const comment = commentLines.join("\n").trim();
    if (text) {
      quotes.push(comment ? { index, text, comment } : { index, text });
    }
  }

  if (quotes.length === 0) {
    return { quotes: [], body: content };
  }

  // Drop blank lines immediately after the last parsed quote block
  while (i < lines.length && lines[i].trim() === "") {
    i += 1;
  }

  return {
    quotes,
    body: lines.slice(i).join("\n"),
  };
}

export function stripDimensionNotes(content: string): string {
  return stripUserMessageDimensionNotes(content);
}

export function useMessageCopy() {
  const latestAttempt = useRef(0);
  const [copiedAttempt, setCopiedAttempt] = useState<number | null>(null);

  function copyMessageText(text: string): void {
    const attempt = ++latestAttempt.current;
    void copyText(text).then(() => {
      if (attempt !== latestAttempt.current) return;
      setCopiedAttempt(attempt);
      setTimeout(() => {
        setCopiedAttempt(current => current === attempt ? null : current);
      }, 1500);
    }, () => {
      if (attempt === latestAttempt.current) setCopiedAttempt(null);
      console.warn("[agent-web] Failed to copy message");
    });
  }

  return [copiedAttempt !== null, copyMessageText] as const;
}

export function getMessageText(content: CustomMessage["content"] | UserMessage["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b): b is TextContent => Boolean(b) && b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

export function getMessageImages(content: CustomMessage["content"] | UserMessage["content"]): ImageContent[] {
  if (typeof content === "string" || !Array.isArray(content)) return [];
  return content.filter((b): b is ImageContent => Boolean(b) && b.type === "image");
}

export function imageSource(img: ImageContent): string {
  const flat = img as unknown as { data?: string; mimeType?: string };
  if (img.source) {
    return img.source.type === "base64"
      ? `data:${img.source.media_type};base64,${img.source.data}`
      : img.source.url ?? "";
  }
  return flat.data ? `data:${flat.mimeType};base64,${flat.data}` : "";
}

export function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function getToolCallInputText(block: ToolCallContent): string {
  return block.rawInput ?? JSON.stringify(block.input, null, 2);
}

export function formatCustomType(type: string): string {
  return type || "extension";
}

export function previewText(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "Show extension message";
  return normalized.length > 140 ? `${normalized.slice(0, 140)}...` : normalized;
}


export function formatUsage(usage: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: { total: number };
}): string {
  const parts = [];
  if (usage.input) parts.push(`${formatCompactTokens(usage.input)} in`);
  if (usage.output) parts.push(`${formatCompactTokens(usage.output)} out`);
  if (usage.cacheRead) parts.push(`${formatCompactTokens(usage.cacheRead)} cache R`);
  if (usage.cacheWrite) parts.push(`${formatCompactTokens(usage.cacheWrite)} cache W`);
  if (usage.cost?.total) parts.push(`$${usage.cost.total.toFixed(4)}`);
  return parts.join(" · ");
}
