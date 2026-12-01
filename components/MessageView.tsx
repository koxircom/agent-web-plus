"use client";

import { NativeCodeScanPre } from "./NativeCodeScanPre";

import { memo, useState, useRef, useEffect, useMemo, useId, useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";
import { MarkdownBody } from "./MarkdownBody";
import { ImagePreview } from "./ImagePreview";
import { NativeHistoryImageContext, type AddHistoryImage } from "./NativeHistoryImageContext";
import { getFileApiUrl } from "@/lib/file-paths";
import { AttachmentVideoThumbnail } from "./AttachmentVideoThumbnail";
import { ThinkingIcon } from "./ThinkingIcon";
import { copyText } from "@/lib/clipboard";
import { parsePeerMailDisplay, formatPeerMailTime, getReadablePeerMailText, PEER_MAIL_NOTICE } from "@/lib/pi-mail-display";
import { isEnhancementPluginEnabled, PROCESS_COLLAPSE_CHANGE_EVENT } from "@/lib/enhancement-chat-bridge";
import { subscribeNativeModelSpeed, nativeModelSpeedEnabled, serverModelSpeedEnabled, completedModelSpeed, modelSpeedColor } from "@/lib/native-model-speed";
import { useI18n } from "@/hooks/useI18n";
import { isVideoPath } from "@/lib/file-types";
import { parseCompactionSummary } from "@/lib/compaction-summary";
import { isHiddenCustomMessage, getAssistantErrorMessage, getThinkingPreview, isAssistantTruncated, isEmptyThinkingBlock } from "@/lib/message-display";
import { getTranscriptNotices } from "@/lib/transcript-notices";
import { TRANSCRIPT_NOTICE_WARNING_COLOR, transcriptNoticeText } from "./TranscriptNotices";
import { stripAnsi } from "@/lib/ansi";
import type { FileLinkTarget } from "@/lib/file-links";
import { parseUnifiedPatch, type SplitDiffCell, type SplitDiffFile } from "@/lib/patch";
import {
  DEFAULT_CHUNK_STEP_LINES,
  DEFAULT_DIFF_CHUNK_STEP_ROWS,
  formatCompactBytes,
  sliceSplitDiffFiles,
  sliceTextChunks,
  summarizeSplitDiffFiles,
  summarizeTextPayload,
} from "@/lib/large-diff-chunks";
import { applyPatchPreviewToFiles, getApplyPatchInputText, parseApplyPatchInput } from "@/lib/apply-patch";
import { isApplyPatchToolName, isEditToolName } from "@/lib/tool-names";
import { isToolCallExpanded, setToolCallExpanded } from "@/lib/tool-call-expansion";
import { isThinkingExpandedByDefault, THINKING_EXPANDED_EVENT } from "@/lib/thinking-expansion-preference";
import { loadToolResultContent } from "@/lib/tool-result-content";
import { getToolPublicCategoryKey, getToolPublicStatus } from "@/lib/tool-public-status";
import { TurnWrittenFiles } from "./TurnWrittenFiles";
import { NativeLiveStopwatch, type LiveTaskTiming } from "./NativeLiveStopwatch";
import { NativeTurnDuration as NativeTurnDurationBadge } from "./NativeTurnDuration";
import type { NativeTurnDuration } from "@/lib/native-turn-duration";
import type { NativeTurnUsageValue } from "@/lib/native-turn-usage";
import { NativeTurnUsage, type NativeTurnUsageHandle } from "./NativeTurnUsage";
import type { WrittenFile } from "@/lib/turn-written-files";
import { skillExpansionToCommand } from "@/lib/slash-display";
import type { SubagentToolDetails } from "@/lib/subagent-extension";
import { parseUserMessageAttachments, stripUserMessageDimensionNotes } from "@/lib/message-file-attachments";
import { encodePathForApi } from "@/lib/file-upload-client";
import type {
  AgentMessage,
  UserMessage,
  AssistantMessage,
  CustomMessage,
  ToolResultMessage,
  BashExecutionMessage,
  AssistantContentBlock,
  TextContent,
  ImageContent,
  ToolCallContent,
  ThinkingContent,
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

interface TokenEstimateCacheEntry {
  text: string;
  tokens: number;
}

export function getTokenEstimateText(block: AssistantContentBlock): string | null {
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

function estimateUpdatedTokens(previous: TokenEstimateCacheEntry | undefined, text: string): number {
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

function isToolAutoCollapseEnabled(): boolean {
  return isEnhancementPluginEnabled(TOOL_COLLAPSE_PLUGIN_ID);
}

function getToolAutoCollapseServerSnapshot(): boolean {
  return true;
}

function subscribeToolAutoCollapsePreferences(onChange: () => void): () => void {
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
function SafeMarkdownBody({ children, className, ...props }: React.ComponentProps<typeof MarkdownBody>) {
  const { t } = useI18n();
  const [showRaw, setShowRaw] = useState(false);

  if (children.length <= MAX_MARKDOWN_CHARS) {
    return <MarkdownBody className={className} {...props}>{children}</MarkdownBody>;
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
    <div className={className} style={{ maxHeight: 420, overflow: "auto", fontSize: "calc(12px + var(--chat-font-size-offset, 0px))", lineHeight: 1.5 }}>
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
const USER_BUBBLE_MAX_HEIGHT = 300;

function loadThinkingContent(sessionId: string, entryId: string, blockIndex: number): Promise<string> {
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

interface Props {
  message: AgentMessage;
  liveTaskTiming?: LiveTaskTiming | null;
  turnDuration?: NativeTurnDuration | null;
  turnUsage?: NativeTurnUsageValue | null;
  /** The unsplit source entry retains usage shared by all display segments. */
  speedSourceMessage?: AssistantMessage;
  isStreaming?: boolean;
  toolResults?: Map<string, ToolResultMessage>;
  modelNames?: Record<string, string>;
  cwd?: string;
  executionEngine?: "pi" | "codex";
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

function formatTime(ts?: number): string | null {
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

function haveSameRelevantToolResults(
  message: AgentMessage,
  previous: Map<string, ToolResultMessage> | undefined,
  next: Map<string, ToolResultMessage> | undefined,
): boolean {
  if (previous === next || message.role !== "assistant") return true;
  for (const block of (message as AssistantMessage).content ?? []) {
    if (block.type === "toolCall" && previous?.get(block.toolCallId) !== next?.get(block.toolCallId)) {
      return false;
    }
  }
  return true;
}

function haveSameMessagePresentation(previous: AgentMessage, next: AgentMessage): boolean {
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

function haveSameWrittenFiles(previous: WrittenFile[] | undefined, next: WrittenFile[] | undefined): boolean {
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

export const MessageView = memo(function MessageView({ message, liveTaskTiming, turnDuration, turnUsage, speedSourceMessage, isStreaming, toolResults, modelNames, cwd, executionEngine, connectionId, composerFilePasteEnabled, onOpenFile, onOpenSession, onOpenCheckpoints, onAddHistoryImage, entryId, searchBlock, onFork, forking, onNavigate, onEditContent, showTimestamp, compactProgress, prevTimestamp, sessionId, writtenFiles, turnNumber, toolCallsSettled = false }: Props) {
  const imageOwnerContext = useMemo(() => ({ addImage: onAddHistoryImage }), [onAddHistoryImage]);
  const withImageOwner = (node: ReactNode) => <NativeHistoryImageContext.Provider value={imageOwnerContext}>{node}</NativeHistoryImageContext.Provider>;
  if (message.role === "user") {
    return withImageOwner(<UserMessageView message={message as UserMessage} liveTaskTiming={liveTaskTiming} cwd={cwd} sessionId={sessionId} executionEngine={executionEngine} connectionId={connectionId} composerFilePasteEnabled={composerFilePasteEnabled ?? isEnhancementPluginEnabled("composer-file-paste")} onOpenFile={onOpenFile} entryId={entryId} onFork={onFork} forking={forking} onNavigate={onNavigate} onEditContent={onEditContent} turnNumber={turnNumber} />);
  }
  if (message.role === "assistant") {
    return withImageOwner(<AssistantMessageView message={message as AssistantMessage} liveTaskTiming={liveTaskTiming} turnDuration={turnDuration} turnUsage={turnUsage} speedSourceMessage={speedSourceMessage} isStreaming={isStreaming} toolResults={toolResults} modelNames={modelNames} cwd={cwd} onOpenFile={onOpenFile} onOpenSession={onOpenSession} onOpenCheckpoints={onOpenCheckpoints} showTimestamp={showTimestamp} compactProgress={compactProgress} prevTimestamp={prevTimestamp} sessionId={sessionId} entryId={entryId} searchBlock={searchBlock} writtenFiles={writtenFiles} toolCallsSettled={toolCallsSettled} />);
  }
  if (message.role === "toolResult") {
    // Rendered inline under its toolCall — skip standalone rendering if paired
    return null;
  }
  if (isHiddenCustomMessage(message)) return null;
  if (message.role === "custom") {
    if ((message as CustomMessage).customType === "compaction") {
      return withImageOwner(<CompactionMessageView message={message as CustomMessage} cwd={cwd} sessionId={sessionId ?? null} />);
    }
    return withImageOwner(<CustomMessageView message={message as CustomMessage} cwd={cwd} sessionId={sessionId ?? null} onOpenFile={onOpenFile} />);
  }
  if (message.role === "bashExecution") {
    return <BashExecutionView message={message as BashExecutionMessage} sessionId={sessionId} />;
  }
  return null;
}, (prev, next) => {
  return haveSameMessagePresentation(prev.message, next.message)
    && prev.turnDuration === next.turnDuration
    && prev.turnUsage === next.turnUsage
    && prev.liveTaskTiming?.taskId === next.liveTaskTiming?.taskId
    && prev.liveTaskTiming?.startedAt === next.liveTaskTiming?.startedAt
    && prev.liveTaskTiming?.approximate === next.liveTaskTiming?.approximate
    && prev.speedSourceMessage === next.speedSourceMessage
    && prev.isStreaming === next.isStreaming
    && haveSameRelevantToolResults(prev.message, prev.toolResults, next.toolResults)
    && prev.modelNames === next.modelNames
    && prev.cwd === next.cwd
    && prev.executionEngine === next.executionEngine
    && prev.connectionId === next.connectionId
    && prev.composerFilePasteEnabled === next.composerFilePasteEnabled
    && prev.onOpenFile === next.onOpenFile
    && prev.onOpenSession === next.onOpenSession
    && prev.onOpenCheckpoints === next.onOpenCheckpoints
    && prev.onAddHistoryImage === next.onAddHistoryImage
    && prev.entryId === next.entryId
    && prev.searchBlock === next.searchBlock
    && prev.onFork === next.onFork
    && prev.forking === next.forking
    && prev.onNavigate === next.onNavigate
    && prev.onEditContent === next.onEditContent
    && prev.compactProgress === next.compactProgress
    && prev.showTimestamp === next.showTimestamp
    && prev.prevTimestamp === next.prevTimestamp
    && haveSameWrittenFiles(prev.writtenFiles, next.writtenFiles)
    && prev.sessionId === next.sessionId
    && prev.turnNumber === next.turnNumber
    && prev.toolCallsSettled === next.toolCallsSettled;
});

export function stripSerializedAnnotationBlocks(content: string): string {
  return content.replace(/<pi_annotations>[\s\S]*?<\/pi_annotations>\s*/g, "");
}

export function stripDimensionNotes(content: string): string {
  return stripUserMessageDimensionNotes(content);
}

function useMessageCopy() {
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
      console.warn("[pi-web] Failed to copy message");
    });
  }

  return [copiedAttempt !== null, copyMessageText] as const;
}

const UserMessageView = memo(function UserMessageView({ message, liveTaskTiming, cwd, sessionId, executionEngine, connectionId, composerFilePasteEnabled, onOpenFile, entryId, onFork, forking, onNavigate, onEditContent, turnNumber }: {
  message: UserMessage;
  liveTaskTiming?: LiveTaskTiming | null;
  cwd?: string;
  sessionId?: string;
  executionEngine?: "pi" | "codex";
  connectionId?: string | null;
  composerFilePasteEnabled: boolean;
  onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void;
  entryId?: string;
  onFork?: (entryId: string) => void;
  forking?: boolean;
  onNavigate?: (entryId: string) => Promise<boolean>;
  onEditContent?: (message: UserMessage) => void;
  turnNumber?: number;
}) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const [copyFocused, setCopyFocused] = useState(false);
  const [copied, copyMessageText] = useMessageCopy();
  const [expanded, setExpanded] = useState(false);

  const sourceContent =
    typeof message.content === "string"
      ? message.content
      : message.content
          .filter((b): b is TextContent => b.type === "text")
          .map((b) => b.text)
          .join("\n");
  const rawContent = stripDimensionNotes(stripSerializedAnnotationBlocks(sourceContent));
  const parsedMessageContent = useMemo(() => {
    return parseUserMessageAttachments(rawContent, { displayLegacyFilenames: true });
  }, [rawContent]);
  const content = composerFilePasteEnabled ? parsedMessageContent.cleanText : rawContent;
  const fileAttachments = composerFilePasteEnabled ? parsedMessageContent.attachments : [];

  const imageBlocks: ImageContent[] =
    typeof message.content === "string"
      ? []
      : message.content.filter((b): b is ImageContent => b.type === "image");

  const commandText = skillExpansionToCommand(content);
  const commandSeparator = commandText?.search(/\s/) ?? -1;
  const commandName = commandText
    ? commandSeparator === -1 ? commandText : commandText.slice(0, commandSeparator)
    : "";
  const commandArgs = commandText && commandSeparator !== -1
    ? commandText.slice(commandSeparator + 1)
    : "";

  const time = formatTime(message.timestamp);
  const canFork = !!entryId && !!onFork && (message.forkable ?? true);
  // 保留原始完整文本内容 (包括附件 marker 等完整元信息)，绝不因剔除 marker 导致复制残缺
  const copyTarget = commandText ?? sourceContent;
  const editTarget = commandText ? replaceUserMessageText(message, commandText) : message;

  const imageBlocksNode = imageBlocks.length > 0 && (
    <div data-user-message-images="true" style={{ display: "flex", justifyContent: "flex-end", gap: 6, flexWrap: "wrap", maxWidth: "85%", marginBottom: content || fileAttachments.length > 0 ? 8 : 0 }}>
      {imageBlocks.map((img, i) => {
        // lib/types.ts ImageContent uses {source:{type,data,media_type,url}}
        // pi-ai on-disk format uses flat {data, mimeType} — handle both
        const flat = img as unknown as { data?: string; mimeType?: string };
        const src = img.source
          ? img.source.type === "base64"
            ? `data:${img.source.media_type};base64,${img.source.data}`
            : img.source.url ?? ""
          : flat.data
            ? `data:${flat.mimeType};base64,${flat.data}`
            : "";
        return (
          <ImagePreview key={i} src={src}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt=""
              style={{ width: 120, height: 120, maxWidth: "100%", boxSizing: "border-box", borderRadius: 10, objectFit: "cover", display: "block", border: "1px solid rgba(59,130,246,0.15)" }}
            />
          </ImagePreview>
        );
      })}
    </div>
  );

  const resolveControlledPath = (serverRelativePath: string): string => {
    if (!serverRelativePath) return "";
    const normalized = serverRelativePath.replace(/\\/g, "/");
    if (/^[a-zA-Z]:[\\/]/.test(serverRelativePath) || normalized.startsWith("/")) {
      return serverRelativePath;
    }
    if (!cwd) return serverRelativePath;
    const sep = cwd.includes("\\") ? "\\" : "/";
    return cwd.replace(/[\\/]+$/, "") + sep + serverRelativePath.replace(/^\/+/, "");
  };

  const fileAttachmentsNode = fileAttachments.length > 0 && (
    <div
      data-testid="user-message-attachments-container"
      style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: content ? 8 : 0 }}
    >
      {fileAttachments.map((att) => {
        const controlledPath = resolveControlledPath(att.serverRelativePath);
        const isVideo = isVideoPath(controlledPath);
        const downloadUrl = controlledPath
          ? getFileApiUrl(controlledPath, "download", sessionId, undefined, executionEngine, connectionId)
          : "";
        const previewLabel = isVideo ? "播放视频" : "查看附件";
        return (
          <div
            key={att.id}
            data-testid="user-message-attachment-card"
            title={isVideo ? `播放视频：${att.name}` : undefined}
            onClick={() => {
              if (onOpenFile && controlledPath) {
                onOpenFile(controlledPath);
              }
            }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 10px",
              background: "rgba(255, 255, 255, 0.05)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              fontSize: 12,
              color: "var(--text)",
              cursor: onOpenFile ? "pointer" : "default",
              userSelect: "none",
            }}
          >
            {isVideo ? <AttachmentVideoThumbnail src={getFileApiUrl(controlledPath, "read", sessionId, undefined, executionEngine, connectionId)} /> : <span style={{ fontSize: 16 }} aria-hidden="true">📄</span>}
            <div style={{ display: "flex", flexDirection: "column", minWidth: 0, maxWidth: 220 }}>
              <span
                style={{
                  fontWeight: 500,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={att.name}
              >
                {att.name}
              </span>
              {att.sizeStr && (
                <span style={{ fontSize: 10, color: "var(--text-muted)" }}>
                  {att.sizeStr}
                </span>
              )}
            </div>
            {onOpenFile && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenFile(controlledPath);
                }}
                title={previewLabel}
                aria-label={previewLabel}
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--accent)",
                  cursor: "pointer",
                  padding: "2px 4px",
                  borderRadius: 4,
                  display: "flex",
                  alignItems: "center",
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {isVideo ? <path d="M8 5v14l11-7z" /> : <>
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                    <polyline points="15 3 21 3 21 9" />
                    <line x1="10" y1="14" x2="21" y2="3" />
                  </>}
                </svg>
              </button>
            )}
            {downloadUrl && (
              <a
                href={downloadUrl}
                download={att.name || undefined}
                onClick={(event) => event.stopPropagation()}
                title={t("i18n.downloadFile")}
                aria-label={t("i18n.downloadFile")}
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--accent)",
                  cursor: "pointer",
                  padding: "2px 4px",
                  borderRadius: 4,
                  display: "flex",
                  alignItems: "center",
                  textDecoration: "none",
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </a>
            )}
          </div>
        );
      })}
    </div>
  );
  const canNavigate = !!entryId && !!onNavigate;

  const copyContent = () => copyMessageText(copyTarget);

  return (
    <div
      data-message-role="user"
      style={{ marginBottom: 16, display: "flex", flexDirection: "column", alignItems: "flex-end" }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {imageBlocksNode}
      {(!imageBlocks.length || Boolean(content) || fileAttachments.length > 0 || Boolean(commandText)) && (
      <div style={{ display: "flex", alignItems: "flex-end", gap: 6, maxWidth: "85%" }}>
        <div
          data-user-message-bubble="true"
          style={{
            flex: 1,
            minWidth: 0,
            background: "var(--user-bg)",
            border: "1px solid rgba(59,130,246,0.2)",
            borderRadius: 12,
            padding: "8px 12px",
            fontSize: "calc(14px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.6,
            color: "var(--text)",
            wordBreak: "break-word",
            maxHeight: USER_BUBBLE_MAX_HEIGHT,
            overflowY: "auto",
          }}
        >
          {commandText ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
              {fileAttachmentsNode}
              <div style={{ display: "flex", alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
                <button
                  onClick={() => setExpanded((prev) => !prev)}
                  title={expanded ? t("i18n.collapse") : t("i18n.expand")}
                  aria-expanded={expanded}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    flexShrink: 0,
                    padding: 0,
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    color: "var(--accent)",
                    fontFamily: "var(--font-mono)",
                    fontSize: "calc(13px + var(--chat-font-size-offset, 0px))",
                    textAlign: "left",
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {commandName}
                  </span>
                  <svg
                    width="11"
                    height="11"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    style={{ flexShrink: 0, opacity: 0.75, transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}
                    aria-hidden="true"
                  >
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </button>
                {commandArgs && (
                  <span style={{
                    color: "var(--text)",
                    fontSize: "calc(14px + var(--chat-font-size-offset, 0px))",
                    lineHeight: 1.6,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    minWidth: 0,
                    flex: 1,
                  }}>
                    {commandArgs}
                  </span>
                )}
              </div>
              {expanded && (
                <MarkdownBody localPathActions sessionId={sessionId ?? null} className="markdown-user-message" cwd={cwd} onOpenFile={onOpenFile}>{content}</MarkdownBody>
              )}
            </div>
          ) : (
          <>
          {fileAttachmentsNode}
          {content && <SafeMarkdownBody localPathActions sessionId={sessionId ?? null} className="markdown-user-message" cwd={cwd} onOpenFile={onOpenFile}>{content}</SafeMarkdownBody>}
          </>
          )}
        </div>

      </div>
      )}

      {/* Bottom row: action buttons + timestamp */}
      {(time || canFork || canNavigate || true) && (
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "flex-end",
          gap: 6, marginTop: 3,
        }}>
          {liveTaskTiming && <NativeLiveStopwatch key={liveTaskTiming.taskId} timing={liveTaskTiming} />}
          {/* The enhancement owns descendants of this intentionally empty host. */}
          <div
            data-pi-enh-message-metrics-host="true"
            data-pi-enh-message-role="user"
            data-pi-native-live-timer-owner="true"
            style={{ display: "inline-flex", alignItems: "center", gap: 6, marginRight: "auto" }}
          />
          <div style={{
            display: "flex", gap: 3,
            opacity: hovered || copyFocused ? 1 : 0,
            pointerEvents: hovered ? "auto" : "none",
            transition: "opacity 0.12s",
          }}>
            <button
              onClick={copyContent}
              onFocus={() => setCopyFocused(window.matchMedia("(hover: hover) and (pointer: fine)").matches)}
              onBlur={() => setCopyFocused(false)}
               title={t("i18n.copyMessage")}
              style={{
                display: "flex", alignItems: "center", gap: 4,
                padding: "3px 8px", height: 22,
                background: "none", border: "none",
                borderRadius: 5,
                color: copied ? "var(--accent)" : "var(--text-dim)",
                cursor: "pointer",
                fontSize: 11, fontWeight: 400,
                whiteSpace: "nowrap",
                transition: "color 0.12s",
              }}
              onMouseEnter={(e) => { if (!copied) e.currentTarget.style.color = "var(--accent)"; }}
              onMouseLeave={(e) => { if (!copied) e.currentTarget.style.color = "var(--text-dim)"; }}
            >
              {copied ? (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
              )}
               {t("i18n.copy")}
            </button>
          </div>
          {(canFork || canNavigate) && (
            <div style={{
              display: "flex", gap: 3,
              opacity: (hovered || forking) ? 1 : 0,
              pointerEvents: (hovered || forking) ? "auto" : "none",
              transition: "opacity 0.12s",
            }}>
              {canNavigate && (
                <button
                  onClick={() => void onNavigate!(entryId!).then((navigated) => {
                    if (navigated) onEditContent?.(editTarget);
                  })}
                   title={t("i18n.editFromHereTitle")}
                  style={{
                    display: "flex", alignItems: "center", gap: 4,
                    padding: "3px 8px", height: 22,
                    background: "none", border: "none",
                    borderRadius: 5,
                    color: "var(--text-dim)",
                    cursor: "pointer",
                    fontSize: 11, fontWeight: 400,
                    whiteSpace: "nowrap",
                    transition: "color 0.12s",
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.color = "var(--accent)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="15 10 20 15 15 20" />
                    <path d="M4 4v7a4 4 0 0 0 4 4h12" />
                  </svg>
                   {t("i18n.editFromHere")}
                </button>
              )}
              {canFork && (
                <button
                  onClick={() => { onFork!(entryId!); }}
                  disabled={forking}
                   title={forking ? t("i18n.creatingSession") : t("i18n.newSessionTitle")}
                  style={{
                    display: "flex", alignItems: "center", gap: 4,
                    padding: "3px 8px", height: 22,
                    background: "none", border: "none",
                    borderRadius: 5,
                    color: forking ? "var(--accent)" : "var(--text-dim)",
                    cursor: forking ? "not-allowed" : "pointer",
                    fontSize: 11, fontWeight: 400,
                    whiteSpace: "nowrap",
                    transition: "color 0.12s",
                  }}
                  onMouseEnter={(e) => { if (!forking) e.currentTarget.style.color = "var(--accent)"; }}
                  onMouseLeave={(e) => { if (!forking) e.currentTarget.style.color = "var(--text-dim)"; }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="6" y1="3" x2="6" y2="15" />
                    <circle cx="18" cy="6" r="3" />
                    <circle cx="6" cy="18" r="3" />
                    <path d="M18 9a9 9 0 0 1-9 9" />
                  </svg>
                   {forking ? t("i18n.creating") : t("i18n.newSession")}
                </button>
              )}
            </div>
          )}
          {typeof turnNumber === "number" && (
            <span
              className="pi-enh-turn-number-badge"
              data-turn-number={String(turnNumber)}
              title={`第 ${turnNumber} 轮对话`}
            >
              #{turnNumber}
            </span>
          )}
          {time && <span style={{ fontSize: 10, color: "var(--text-dim)" }}>{time}</span>}
        </div>
      )}
    </div>
  );
});

const NativeModelSpeed = memo(function NativeModelSpeed({ message }: { message?: AssistantMessage }) {
  const enabled = useSyncExternalStore(subscribeNativeModelSpeed, nativeModelSpeedEnabled, serverModelSpeedEnabled);
  const metric = enabled && message ? completedModelSpeed(message) : null;
  const tps = metric?.tps ?? 0;
  const output = metric?.output ?? 0;
  return (
    <span data-pi-model-speed-host="" data-pi-native-model-speed-host="true" style={{ display: "inline-flex", alignItems: "center", flexShrink: 0, whiteSpace: "nowrap" }}>
      {tps > 0 && <span className="pi-enh-model-speed" data-pi-native-model-speed="true" data-live="false" data-output-tokens={Math.round(output)}
        title={`已完成单步端到端平均速度：${tps.toFixed(1)} t/s（供应商输出 Tokens ÷ 请求总耗时）`}
        style={{ padding: "1px 6px", borderRadius: 4, color: "#fff", fontSize: 11, fontWeight: 400, display: "inline-flex", alignItems: "center", cursor: "default", background: modelSpeedColor(tps) }}>{tps.toFixed(1)} t/s</span>}
    </span>
  );
});

const AssistantMessageView = memo(function AssistantMessageView({
  message,
  liveTaskTiming,
  turnDuration,
  turnUsage,
  speedSourceMessage,
  isStreaming,
  toolResults,
  modelNames,
  cwd,
  onOpenFile,
  onOpenSession,
  onOpenCheckpoints,
  showTimestamp,
  compactProgress = false,
  prevTimestamp,
  sessionId,
  entryId,
  searchBlock,
  writtenFiles,
  toolCallsSettled = false,
}: {
  message: AssistantMessage;
  liveTaskTiming?: LiveTaskTiming | null;
  turnDuration?: NativeTurnDuration | null;
  turnUsage?: NativeTurnUsageValue | null;
  speedSourceMessage?: AssistantMessage;
  isStreaming?: boolean;
  toolResults?: Map<string, ToolResultMessage>;
  modelNames?: Record<string, string>;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenCheckpoints?: (targetTurnId?: string | null) => void;
  showTimestamp?: boolean;
  compactProgress?: boolean;
  prevTimestamp?: number;
  sessionId?: string;
  entryId?: string;
  searchBlock?: AssistantContentBlock;
  writtenFiles?: WrittenFile[];
  toolCallsSettled?: boolean;
}) {
  const { locale, t } = useI18n();
  const time = showTimestamp ? formatTime(message.timestamp) : null;
  const blockItems = useMemo(() => (message.content ?? [])
    .map((block, index) => ({ block, originalIndex: message.displayBlockIndices?.[index] ?? index }))
    .filter(({ block }) => !isEmptyThinkingBlock(block, { isStreaming })), [message.content, message.displayBlockIndices, isStreaming]);
  const blocks = useMemo(() => blockItems.map(({ block }) => block), [blockItems]);
  const providerError = getAssistantErrorMessage(message, { isStreaming });
  const retryAttempt = Boolean(message.retryAttempt && !isStreaming);
  const truncated = isAssistantTruncated(message, { isStreaming });
  const [copied, copyMessageText] = useMessageCopy();
  const turnUsageRef = useRef<NativeTurnUsageHandle | null>(null);
  const blockItemsRef = useRef(blockItems);
  blockItemsRef.current = blockItems;
  const tokenEstimateCacheRef = useRef<Map<number, TokenEstimateCacheEntry>>(new Map());
  const estimatedTokens = useMemo(() => {
    if (!isStreaming) {
      tokenEstimateCacheRef.current = new Map();
      return 0;
    }
    const nextCache = new Map<number, TokenEstimateCacheEntry>();
    let total = 0;
    for (const { block, originalIndex } of blockItems) {
      const text = getTokenEstimateText(block);
      if (text === null) continue;
      const tokens = estimateUpdatedTokens(tokenEstimateCacheRef.current.get(originalIndex), text);
      nextCache.set(originalIndex, { text, tokens });
      total += tokens;
    }
    tokenEstimateCacheRef.current = nextCache;
    return total;
  }, [blockItems, isStreaming]);

  // Streaming-based timing for thinking blocks
  const blockStartTimesRef = useRef<Map<number, number>>(new Map());
  const [streamingDurations, setStreamingDurations] = useState<Map<number, number>>(new Map());

  // Thinking duration derived from file timestamps: time from prev message end to this message end
  // This is the total generation time (thinking + any text before first tool call)
  const thinkingDurationFromFile = useMemo<number | undefined>(() => {
    if (!message.timestamp || !prevTimestamp) return undefined;
    const secs = Math.round((message.timestamp - prevTimestamp) / 1000);
    return secs > 0 ? secs : undefined;
  }, [message.timestamp, prevTimestamp]);

  // Tool call durations derived from session file timestamps (accurate for completed messages)
  // assistant message timestamp = when generation ended = when tools started running
  // toolResult timestamp = when tool execution finished
  const toolCallDurations = useMemo<Map<string, number>>(() => {
    const map = new Map<string, number>();
    if (!toolResults || !message.timestamp) return map;
    for (const [callId, result] of toolResults) {
      if (result.timestamp && message.timestamp) {
        const secs = Math.round((result.timestamp - message.timestamp) / 1000);
        if (secs > 0) map.set(callId, secs);
      }
    }
    return map;
  }, [toolResults, message.timestamp]);

  const textContent = blocks
    .filter((b): b is TextContent => b.type === "text")
    .map((b) => b.text)
    .join("\n");

  const copyContent = () => copyMessageText(stripAnsi(textContent));

  useEffect(() => {
    if (!isStreaming) {
      // Finalise any un-finished thinking block durations on stream end
      const now = new Date().getTime();
      setStreamingDurations((prev: Map<number, number>) => {
        const next = new Map(prev);
        for (const [idx, start] of blockStartTimesRef.current) {
          if (!next.has(idx)) next.set(idx, Math.round((now - start) / 1000));
        }
        return next;
      });
      return;
    }
    const tick = () => {
      const items = blockItemsRef.current;
      const now = Date.now();

      // Record start time for each block the first time we see it
      items.forEach(({ originalIndex }) => {
        if (!blockStartTimesRef.current.has(originalIndex)) blockStartTimesRef.current.set(originalIndex, now);
      });

      // When a non-last block has a successor already started, finalise its duration
      setStreamingDurations((prev: Map<number, number>) => {
        let changed = false;
        const next = new Map(prev);
        for (let i = 0; i < items.length - 1; i++) {
          const originalIndex = items[i].originalIndex;
          const nextOriginalIndex = items[i + 1].originalIndex;
          if (!next.has(originalIndex) && blockStartTimesRef.current.has(originalIndex)) {
            const start = blockStartTimesRef.current.get(originalIndex)!;
            const nextStart = blockStartTimesRef.current.get(nextOriginalIndex) ?? now;
            next.set(originalIndex, Math.round((nextStart - start) / 1000));
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };
    const id = setInterval(tick, 300);
    return () => clearInterval(id);
  }, [isStreaming]);

  if (blocks.length === 0 && !isStreaming && !providerError && !retryAttempt && !truncated) return null;

  const copyButton = textContent && !isStreaming ? (
    <button
      className="assistant-message-copy"
      aria-label={t("i18n.copyMessage")}
      onClick={copyContent}
       title={t("i18n.copyMessage")}
      style={{
        display: "flex", alignItems: "center", gap: 4,
        padding: "3px 8px", height: 22,
        background: "none", border: "none",
        borderRadius: 5,
        color: copied ? "var(--accent)" : "var(--text-dim)",
        cursor: "pointer",
        fontSize: 11, fontWeight: 400,
        whiteSpace: "nowrap",
        marginLeft: compactProgress ? "auto" : undefined,
        transition: "opacity 0.12s, color 0.12s",
      }}
      onMouseEnter={(e) => { if (!copied) e.currentTarget.style.color = "var(--accent)"; }}
      onMouseLeave={(e) => { if (!copied) e.currentTarget.style.color = "var(--text-dim)"; }}
    >
      {copied ? (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ) : (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      )}
       {!compactProgress && (t("i18n.copy"))}
    </button>
  ) : null;
  return (
    <div
      data-message-role="assistant"
      data-entry-id={entryId}
      data-pi-native-progress-message={compactProgress || undefined}
      style={{ marginBottom: compactProgress ? 8 : 16 }}
    >
      {/* Model label */}
      <div
        style={{
          fontSize: 11,
          color: "var(--text-dim)",
          marginBottom: 4,
          minHeight: compactProgress ? 22 : undefined,
          display: "flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        {message.provider && (() => {
          const modelDisplayName = getModelDisplayName(message.provider, message.model, modelNames);
          return (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                maxWidth: "100%",
                minWidth: 0,
              }}
            >
              <span
                title={modelDisplayName}
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  minWidth: 0,
                }}
              >
                {modelDisplayName}
              </span>
              {!isStreaming ? (
                <NativeModelSpeed key="native-model-speed" message={sessionId && entryId ? (speedSourceMessage ?? message) : undefined} />
              ) : (
                <span key="legacy-model-speed" data-pi-model-speed-host="" style={{ display: "inline-flex", alignItems: "center", flexShrink: 0, whiteSpace: "nowrap" }} />
              )}
            </span>
          );
        })()}
        {isStreaming && (() => {
          const est = Math.round(estimatedTokens);
          return (
            <>
              {est > 0 && (
                <span style={{ display: "flex", alignItems: "center", gap: 4, color: "var(--text)", flexShrink: 0 }} title={t("i18n.estimatedTokens")}>
                  <span style={{ display: "flex", alignItems: "center", gap: 2, fontSize: 11, fontWeight: 400 }}>
                    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="5" y1="1.5" x2="5" y2="8.5" /><polyline points="2 6 5 8.5 8 6" />
                    </svg>
                    {est}
                  </span>
                </span>
              )}
            </>
          );
        })()}
        {compactProgress && copyButton}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {blockItems.map(({ block, originalIndex }) => {
          const toolResult = block.type === "toolCall" ? toolResults?.get(block.toolCallId) : undefined;
          const toolDuration = block.type === "toolCall" ? toolCallDurations?.get(block.toolCallId) : undefined;
          return (
            <BlockView
              key={`${entryId ?? "stream"}-${originalIndex}`}
              block={block}
              searchTarget={block === searchBlock}
              toolResult={toolResult}
              isStreaming={isStreaming}
              streamingDuration={streamingDurations.get(originalIndex) ?? (block.type === "thinking" ? thinkingDurationFromFile : undefined)}
              toolDuration={toolDuration}
              cwd={cwd}
              onOpenFile={onOpenFile}
              onOpenSession={onOpenSession}
              sessionId={sessionId}
              entryId={entryId}
              blockIndex={originalIndex}
              toolCallsSettled={toolCallsSettled}
            />
          );
        })}
      </div>

      {providerError && (
        <div
          role="alert"
          style={{
            marginTop: blocks.length > 0 ? 8 : 0,
            padding: "7px 10px",
            border: "1px solid rgba(239,68,68,0.3)",
            borderRadius: 6,
            background: "rgba(239,68,68,0.07)",
            color: "#ef4444",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            lineHeight: 1.5,
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          Error: {providerError}
        </div>
      )}

      {retryAttempt && (
        <div
          role="status"
          title={message.errorMessage}
          style={{
            marginTop: blocks.length > 0 ? 8 : 0,
            padding: "7px 10px",
            border: "1px solid rgba(234,179,8,0.3)",
            borderRadius: 6,
            background: "rgba(234,179,8,0.07)",
            color: "#ca8a04",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            lineHeight: 1.5,
          }}
        >
          {t("chat.providerRetryAttempt")}
        </div>
      )}

      {truncated && (
        <div
          role="alert"
          style={{
            marginTop: blocks.length > 0 || providerError || retryAttempt ? 8 : 0,
            padding: "7px 10px",
            border: "1px solid rgba(234,179,8,0.3)",
            borderRadius: 6,
            background: "rgba(234,179,8,0.07)",
            color: "#ca8a04",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            lineHeight: 1.5,
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          {t("chat.truncatedByOutputLimit")}
        </div>
      )}

      {writtenFiles && writtenFiles.length > 0 && (
        <TurnWrittenFiles files={writtenFiles} onOpenFile={onOpenFile} />
      )}

      <div
        key="assistant-message-metrics-row"
        {...(!compactProgress ? { "data-pi-native-message-footer": "true" } : {})}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          rowGap: 4,
          flexWrap: "wrap",
          minWidth: 0,
          marginTop: compactProgress ? 0 : 4,
        }}
      >
        {!compactProgress && message.usage && !isStreaming && (
          turnUsage ? (
            <button
              type="button"
              data-pi-inline-usage-trigger="true"
              title={locale === "zh-TW" ? "點擊查看回合用量明細" : locale.startsWith("zh") ? "点击查看回合用量明细" : "Inspect turn usage breakdown"}
              aria-label={locale === "zh-TW" ? "點擊查看回合用量明細" : locale.startsWith("zh") ? "点击查看回合用量明细" : "Inspect turn usage breakdown"}
              onClick={(event) => {
                event.stopPropagation();
                turnUsageRef.current?.toggleFromElement(event.currentTarget);
              }}
              style={{
                background: "none",
                border: "none",
                padding: 0,
                fontSize: 11,
                fontFamily: "inherit",
                color: "var(--text-dim)",
                minWidth: 0,
                flex: "0 1 auto",
                overflowWrap: "anywhere",
                textAlign: "left",
                cursor: "pointer",
                textDecoration: "underline dotted",
                textUnderlineOffset: 3,
              }}
              onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
              onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-dim)"; }}
            >
              {formatUsage(message.usage)}
            </button>
          ) : (
            <div style={{ fontSize: 11, color: "var(--text-dim)", minWidth: 0, flex: "0 1 auto", overflowWrap: "anywhere" }}>
              {formatUsage(message.usage)}
            </div>
          )
        )}
        {!compactProgress && copyButton}
        {!compactProgress && !isStreaming && onOpenCheckpoints && entryId && (
          <button
            type="button"
            onClick={() => onOpenCheckpoints(entryId)}
            title={locale === "zh-TW" ? "回滾程式碼快照" : locale.startsWith("zh") ? "回滚代码快照" : "Rollback snapshot"}
            aria-label={locale === "zh-TW" ? "回滾程式碼快照" : locale.startsWith("zh") ? "回滚代码快照" : "Rollback snapshot"}
            data-turn-checkpoint-btn="true"
            style={{
              display: "flex", alignItems: "center", gap: 4,
              padding: "3px 8px", height: 22,
              background: "none", border: "none", borderRadius: 5,
              color: "var(--text-dim)", cursor: "pointer",
              fontSize: 11, fontWeight: 400, whiteSpace: "nowrap",
              transition: "color 0.12s",
            }}
            onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
            onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-dim)"; }}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" />
            </svg>
            {locale === "zh-TW" ? "回滾程式碼快照" : locale.startsWith("zh") ? "回滚代码快照" : "Rollback snapshot"}
          </button>
        )}
        {/* React provides this empty host; the enhancement owns only its descendants. */}
        <div
          key={`assistant-message-metrics-host-${sessionId ?? ""}-${entryId ?? ""}`}
          data-pi-enh-message-metrics-host="true"
          data-pi-enh-message-role="assistant"
          data-pi-enh-message-compact={compactProgress ? "true" : "false"}
          data-pi-native-live-timer-owner="true"
          data-pi-native-duration-owner="true"
          data-pi-native-usage-owner="true"
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 6,
            flexWrap: "wrap",
            flex: "0 1 auto",
            minWidth: 0,
            maxWidth: "100%",
            marginLeft: "auto",
          }}
        />
        {turnUsage && <NativeTurnUsage ref={turnUsageRef} key={`${sessionId ?? ""}:${entryId ?? ""}`} usage={turnUsage} />}
        {turnDuration && <NativeTurnDurationBadge metric={turnDuration} />}
        {liveTaskTiming && <NativeLiveStopwatch key={liveTaskTiming.taskId} timing={liveTaskTiming} compactProgress={compactProgress} />}
        {!compactProgress && time && !isStreaming && (
          <span style={{ fontSize: 10, color: "var(--text-dim)", marginLeft: 0, flexShrink: 0, whiteSpace: "nowrap" }}>{time}</span>
        )}
      </div>
    </div>
  );
});

const BlockView = memo(function BlockView({ block, searchTarget, toolResult, isStreaming, streamingDuration, toolDuration, cwd, onOpenFile, onOpenSession, sessionId, entryId, blockIndex, toolCallsSettled }: { block: AssistantContentBlock; searchTarget?: boolean; toolResult?: ToolResultMessage; isStreaming?: boolean; streamingDuration?: number; toolDuration?: number; cwd?: string; onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void; onOpenSession?: (sessionId: string) => void; sessionId?: string; entryId?: string; blockIndex: number; toolCallsSettled?: boolean }) {
  if (block.type === "text") {
    return <div data-message-text data-search-target={searchTarget || undefined}><TextBlock block={block as TextContent} isStreaming={isStreaming} cwd={cwd} sessionId={sessionId} onOpenFile={onOpenFile} /></div>;
  }
  if (block.type === "thinking") {
    return <ThinkingBlock block={block as ThinkingContent} duration={streamingDuration} sessionId={sessionId} entryId={entryId} blockIndex={blockIndex} />;
  }
  if (block.type === "toolCall") {
    const tc = block as ToolCallContent;
    return <ToolCallBlock block={tc} result={toolResult} duration={toolDuration} onOpenSession={onOpenSession} sessionId={sessionId} settled={toolCallsSettled} />;
  }
  return null;
});

const TextBlock = memo(function TextBlock({ block, isStreaming, cwd, sessionId, onOpenFile }: { block: TextContent; isStreaming?: boolean; cwd?: string; sessionId?: string; onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void }) {
  return <SafeMarkdownBody localPathActions sessionId={sessionId ?? null} isStreaming={isStreaming} cwd={cwd} onOpenFile={onOpenFile}>{stripAnsi(block.text)}</SafeMarkdownBody>;
});

export const ThinkingBlock = memo(function ThinkingBlock({ block, duration, sessionId, entryId, blockIndex }: {
  block: ThinkingContent;
  duration?: number;
  sessionId?: string;
  entryId?: string;
  blockIndex: number;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(isThinkingExpandedByDefault);
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  const preview = getThinkingPreview(block.thinking);
  const deferredCodexUnsupported = Boolean(block.deferred && sessionId?.startsWith("codex:"));

  // Keep already-mounted blocks in sync when the preference changes.
  useEffect(() => {
    const onChange = () => setExpanded(isThinkingExpandedByDefault());
    window.addEventListener(THINKING_EXPANDED_EVENT, onChange);
    window.addEventListener("pi-enh-settings-changed", onChange);
    window.addEventListener("pi-enh-state-change", onChange);
    return () => {
      window.removeEventListener(THINKING_EXPANDED_EVENT, onChange);
      window.removeEventListener("pi-enh-settings-changed", onChange);
      window.removeEventListener("pi-enh-state-change", onChange);
    };
  }, []);

  // Load deferred history content whenever the block is expanded.
  // loadThinkingContent() memoizes in-flight promises and drops failed ones
  // from its cache, so re-running this effect is cheap and a failed load can
  // be retried by collapsing and expanding the block again.
  useEffect(() => {
    if (!expanded || !block.deferred || content !== null) return;
    if (deferredCodexUnsupported) {
      setError("Codex 会话暂不支持加载延迟思考内容。");
      return;
    }
    if (!sessionId || !entryId) {
      setError(tRef.current("i18n.thinkingUnavailable"));
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    loadThinkingContent(sessionId, entryId, blockIndex)
      .then((value) => {
        if (!cancelled) {
          setContent(value);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, block.deferred, content, sessionId, entryId, blockIndex, deferredCodexUnsupported]);

  return (
    <div style={{
      display: "flex", alignItems: "flex-start", gap: 6, minWidth: 0,
      border: "1px solid var(--border)",
      borderRadius: 7,
      padding: "6px 10px",
      background: "var(--bg)",
      fontFamily: "var(--font-mono)",
      fontSize: "calc(11px + var(--chat-font-size-offset, 0px))",
      lineHeight: 1.5,
    }}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={`${t("i18n.thinking")}${preview ? `: ${preview}` : ""}`}
        title={deferredCodexUnsupported ? "Codex 会话暂不支持加载延迟思考内容" : t("i18n.thinking")}
        disabled={deferredCodexUnsupported}
        onClick={() => setExpanded((v) => !v)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          width: expanded ? 14 : "100%",
          flexShrink: expanded ? 0 : 1,
          minWidth: 0,
          minHeight: "1.5em",
          padding: 0,
          background: "transparent",
          border: "none",
          color: "var(--text-muted)",
          cursor: "pointer",
          font: "inherit",
          textAlign: "left",
        }}
      >
        <ThinkingIcon active={expanded} />
        {!expanded && (
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {preview ? (stripMarkdownForThinkingPreview(preview) || "...") : "..."}
          </span>
        )}
      </button>
      {expanded && (
        <div
          style={{
            flex: 1,
            minWidth: 0,
            color: error ? "#f87171" : "var(--text-muted)",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
           {loading ? t("i18n.loadingThinking") : error ?? stripAnsi((block.deferred ? content : block.thinking) ?? "")}
        </div>
      )}
      {duration !== undefined && (
        <span style={{ flexShrink: 0, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums" }}>{duration}s</span>
      )}
    </div>
  );
});

function isSubagentToolDetails(value: unknown): value is SubagentToolDetails {
  if (!value || typeof value !== "object") return false;
  const details = value as Partial<SubagentToolDetails>;
  return details.kind === "pi-web-subagent" && typeof details.sessionId === "string";
}

const ToolCallBlock = memo(function ToolCallBlock({ block, result: initialResult, duration, onOpenSession, sessionId, settled = false }: { block: ToolCallContent; result?: ToolResultMessage; duration?: number; onOpenSession?: (sessionId: string) => void; sessionId?: string; settled?: boolean }) {
  const { t } = useI18n();
  const toolAutoCollapseEnabled = useSyncExternalStore(
    subscribeToolAutoCollapsePreferences,
    isToolAutoCollapseEnabled,
    getToolAutoCollapseServerSnapshot,
  );
  const [userPinnedTool, setUserPinnedTool] = useState(false);
  const [expanded, setExpanded] = useState(() => isToolCallExpanded(block.toolCallId) || !isToolAutoCollapseEnabled());
  const previousToolAutoCollapseRef = useRef(toolAutoCollapseEnabled);
  useEffect(() => {
    if (previousToolAutoCollapseRef.current === toolAutoCollapseEnabled) return;
    previousToolAutoCollapseRef.current = toolAutoCollapseEnabled;
    if (!toolAutoCollapseEnabled && !userPinnedTool) {
      setExpanded(true);
    } else if (toolAutoCollapseEnabled && !isToolCallExpanded(block.toolCallId)) {
      setExpanded(false);
    }
  }, [toolAutoCollapseEnabled, userPinnedTool, block.toolCallId]);
  const ref = initialResult?.deferredResult;
  const identity = ref ? JSON.stringify([sessionId, ref.entryId, ref.revision, block.toolCallId]) : null;
  const [loaded, setLoaded] = useState<{ identity: string; result: ToolResultMessage } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const result = identity && loaded?.identity === identity ? loaded.result : initialResult;
  const awaitingBody = Boolean(identity && loaded?.identity !== identity);
  useEffect(() => {
    if (!expanded || !ref || !identity || loaded?.identity === identity) return;
    let cancelled = false;
    setLoadError(null);
    if (!sessionId) { setLoadError("无法读取工具详情，请重新打开会话。"); return; }
    loadToolResultContent(sessionId, ref, block.toolCallId).then(value => {
      if (!cancelled) setLoaded({ identity, result: value });
    }).catch(() => { if (!cancelled) setLoadError("读取工具结果失败，请收起后重新展开重试。"); });
    return () => { cancelled = true; };
  }, [expanded, identity, loaded?.identity, sessionId, ref, block.toolCallId]);
  const toggleExpanded = () => {
    const next = !expanded;
    setUserPinnedTool(true);
    setToolCallExpanded(block.toolCallId, next);
    setExpanded(next);
  };
  const isStreamingInput = block.rawInput !== undefined;
  const isEditTool = isEditToolName(block.toolName);
  const status = getToolPublicStatus(block, result, { settled });
  const category = t(getToolPublicCategoryKey(block.toolName));
  const statusLabel = status === "running"
    ? t("chat.toolStatus.running")
    : status === "success"
      ? t("chat.toolStatus.success")
      : t("chat.toolStatus.failure");
  const isError = status === "failure";
  const resultDiff = expanded && result && !isError ? getResultDiff(result) : null;
  const patchFiles = expanded && !awaitingBody ? getApplyPatchFiles(block, result) : null;
  const inputStr = expanded && (isStreamingInput || !isEditTool) && !patchFiles
    ? getToolCallInputText(block)
    : null;
  const resultText = expanded && result
    ? result.content.filter((b): b is { type: "text"; text: string } => b.type === "text").map((b) => b.text).join("\n")
    : null;
  const resultImages = getMessageImages(result?.content ?? []);
  const resultIsEmpty = resultText === null ? false : (resultText.trim() === "(no output)" || resultText.trim() === "");
  const subagent = isSubagentToolDetails(result?.details) ? result.details : null;

  return (
    <div
      data-pi-native-tool-status={status}
      data-pi-native-owner="true"
      style={{
        borderRadius: 7,
        overflow: "hidden",
        fontSize: 12,
        border: isError ? "1px solid rgba(248,113,113,0.45)" : "1px solid var(--border)",
        background: isError ? "rgba(248,113,113,0.05)" : "var(--bg-subtle)",
      }}
    >
      {/* ── Tool call header ── */}
      <div style={{ display: "flex", alignItems: "stretch", minWidth: 0 }}>
        <button
          type="button"
          onClick={toggleExpanded}
          aria-expanded={expanded}
          aria-label={t(expanded ? "chat.toolDetails.hide" : "chat.toolDetails.show")}
          title={t(expanded ? "chat.toolDetails.hide" : "chat.toolDetails.show")}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flex: 1,
            minWidth: 0,
            padding: "6px 10px",
            background: "none",
            border: "none",
            color: "var(--text-muted)",
            cursor: "pointer",
            fontSize: 12,
            textAlign: "left",
          }}
        >
          <span style={{ fontWeight: 500, flexShrink: 0 }}>{category}</span>
          <span aria-hidden="true" style={{ color: "var(--text-dim)" }}>·</span>
          <span style={{ color: isError ? "#f87171" : "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>
            {statusLabel}
          </span>
          {expanded && duration !== undefined && (
            <span style={{ fontSize: 11, color: "var(--text-dim)", flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>{duration}s</span>
          )}
          <span style={{ color: "var(--text-dim)", fontSize: 11, flexShrink: 0 }}>{t(expanded ? "chat.toolDetails.hide" : "chat.toolDetails.show")}</span>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--text-dim)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}>
            <polyline points="2 3.5 5 6.5 8 3.5" />
          </svg>
        </button>
        {subagent && onOpenSession && (
          <button
            type="button"
            onClick={() => onOpenSession(subagent.sessionId)}
            title={t("subagent.open")}
            aria-label={t("subagent.open")}
            style={{ width: 32, display: "grid", placeItems: "center", border: "none", borderLeft: "1px solid var(--border)", background: "none", color: "var(--text-muted)", cursor: "pointer", flexShrink: 0 }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 3h6v6" /><path d="M10 14 21 3" /><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></svg>
          </button>
        )}
      </div>

      {/* ── Expanded: input args (only when no richer view exists) ── */}
      {expanded && (isStreamingInput || !isEditTool) && !patchFiles && (
        <ChunkedPreBlock
          text={inputStr ?? ""}
          kindLabel="长参数"
          borderTop={isError ? "1px solid rgba(248,113,113,0.25)" : "1px solid rgba(34,197,94,0.2)"}
          background="var(--bg-subtle)"
          color="var(--text-muted)"
        />
      )}

      {/* ── Result images — always visible, independent of the collapsed details ── */}
      {resultImages.length > 0 && <ResultImages images={resultImages} isError={isError} />}

      {expanded && awaitingBody && (
        <div role="status" style={{ padding: "8px 10px", color: loadError ? "#f87171" : "var(--text-muted)", borderTop: "1px solid var(--border)" }}>
          {loadError ?? "正在读取工具结果…"}
        </div>
      )}

      {/* ── Expanded: applied-patch split diff ── */}
      {expanded && patchFiles && (
        <div style={{ borderTop: "1px solid rgba(34,197,94,0.15)", background: "var(--bg)" }}>
          <SplitFilesView files={patchFiles} />
        </div>
      )}

      {/* ── Paired result — only shown when expanded ── */}
      {expanded && result && patchFiles && isError && (
        <PairedResult
          text={resultText ?? ""}
          isEmpty={resultIsEmpty}
          isError={isError}
        />
      )}
      {expanded && result && !awaitingBody && !patchFiles && (
        resultDiff ? (
          <PairedDiffResult
            diff={resultDiff}
          />
        ) : (!resultIsEmpty || resultImages.length === 0) && (
          <PairedResult
            text={resultText ?? ""}
            isEmpty={resultIsEmpty}
            isError={isError}
          />
        )
      )}
    </div>
  );
});

const LARGE_CHUNK_BTN_STYLE: React.CSSProperties = {
  padding: "2px 8px",
  borderRadius: 5,
  border: "1px solid var(--border)",
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 11,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const ChunkedPreBlock = memo(function ChunkedPreBlock({
  text,
  kindLabel,
  borderTop,
  background,
  color,
  maxHeight,
  isEmpty = false,
  emptyLabel,
}: {
  text: string;
  kindLabel: string;
  borderTop: string;
  background: string;
  color: string;
  maxHeight?: number;
  isEmpty?: boolean;
  emptyLabel?: string;
}) {
  const summary = useMemo(() => summarizeTextPayload(text), [text]);
  const [visibleLines, setVisibleLines] = useState<number>(() => summary.initialVisibleLines);
  const [summaryOnly, setSummaryOnly] = useState(false);

  useEffect(() => {
    setVisibleLines(summary.initialVisibleLines);
    setSummaryOnly(false);
  }, [text, summary.initialVisibleLines]);

  const chunk = useMemo(
    () => (summary.isLarge ? sliceTextChunks(summary.lines, visibleLines, DEFAULT_CHUNK_STEP_LINES) : null),
    [summary, visibleLines],
  );
  const renderedText = isEmpty
    ? (emptyLabel ?? "")
    : (chunk ? chunk.visibleLines.join("\n") : text);

  return (
    <div style={{ borderTop, background }}>
      {summary.isLarge && !isEmpty && (
        <div
          data-large-output-summary="true"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            padding: "6px 10px",
            background: "var(--bg-panel)",
            borderBottom: "1px solid var(--border)",
            fontSize: 11,
            color: "var(--text-muted)",
          }}
        >
          <span>
            {kindLabel}已自动分块 · {summary.totalLines} 行 · {formatCompactBytes(summary.totalBytes)}
            {summaryOnly ? "（已折叠为摘要）" : `（已显示 ${chunk?.shownCount ?? summary.totalLines}/${summary.totalLines} 行）`}
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setSummaryOnly((v) => !v)}>
              {summaryOnly ? "展开预览" : "折叠摘要"}
            </button>
            {!summaryOnly && chunk?.truncated && (
              <>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(chunk.nextVisibleCount)}>
                  继续展开 {chunk.nextStepCount} 行
                </button>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(summary.totalLines)}>
                  展开全部
                </button>
              </>
            )}
          </span>
        </div>
      )}
      {!summaryOnly && (
        <NativeCodeScanPre
          style={{
            margin: 0,
            padding: "8px 10px",
            color,
            fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.5,
            overflow: "auto",
            maxHeight,
            background,
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
            fontStyle: isEmpty ? "italic" : "normal",
            opacity: isEmpty ? 0.6 : 1,
          }}
        >
          {renderedText}
        </NativeCodeScanPre>
      )}
      {!summaryOnly && chunk?.truncated && (
        <div
          data-large-output-more="true"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            padding: "6px 10px",
            background: "var(--bg-panel)",
            borderTop: "1px solid var(--border)",
            fontSize: 11,
            color: "var(--text-muted)",
          }}
        >
          <span>剩余 {chunk.remainingCount} 行未渲染，按需分块加载避免主线程卡顿</span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(chunk.nextVisibleCount)}>
              继续展开 {chunk.nextStepCount} 行
            </button>
            <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(summary.totalLines)}>
              展开全部（{summary.totalLines} 行）
            </button>
          </span>
        </div>
      )}
    </div>
  );
});

interface ResultDiff {
  text: string;
}

const PairedDiffResult = memo(function PairedDiffResult({ diff }: {
  diff: ResultDiff;
}) {
  return (
    <div
      style={{
        borderTop: "1px solid rgba(34,197,94,0.15)",
        background: "var(--bg)",
      }}
    >
      <SplitPatchView text={diff.text} />
    </div>
  );
});

const SplitPatchView = memo(function SplitPatchView({ text }: { text: string }) {
  const files = useMemo(() => parseUnifiedPatch(text), [text]);
  if (!files) return <PatchTextView text={text} />;
  return <SplitFilesView files={files} />;
});

const SplitFilesView = memo(function SplitFilesView({ files }: { files: SplitDiffFile[] }) {
  const { t } = useI18n();
  const summary = useMemo(() => summarizeSplitDiffFiles(files), [files]);
  const [visibleRowBudget, setVisibleRowBudget] = useState<number>(() => summary.initialVisibleRows);
  const [summaryCollapsed, setSummaryCollapsed] = useState(false);
  const [collapsedFiles, setCollapsedFiles] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    setVisibleRowBudget(summary.initialVisibleRows);
    setSummaryCollapsed(false);
    setCollapsedFiles(new Set());
  }, [files, summary.initialVisibleRows]);

  const showFileHeaders = files.length > 1;
  const chunk = useMemo(
    () => (summary.isLarge ? sliceSplitDiffFiles(files, visibleRowBudget, DEFAULT_DIFF_CHUNK_STEP_ROWS) : null),
    [files, summary.isLarge, visibleRowBudget],
  );

  const toggleFileCollapsed = (fileIndex: number) => {
    setCollapsedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(fileIndex)) next.delete(fileIndex);
      else next.add(fileIndex);
      return next;
    });
  };

  if (!summary.isLarge) {
    return (
      <div style={{ maxHeight: 560, overflowY: "auto", overflowX: "hidden", background: "var(--bg)" }}>
        {files.map((file, fileIndex) => (
          <div
            key={fileIndex}
            style={{
              minWidth: 0,
              borderTop: fileIndex === 0 ? "none" : "1px solid var(--border)",
              fontFamily: "var(--font-mono)",
              fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
              lineHeight: 1.55,
            }}
          >
            {showFileHeaders && (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                  position: "sticky",
                  top: 0,
                  zIndex: 1,
                  background: "var(--bg-panel)",
                  borderBottom: "1px solid var(--border)",
                }}
              >
                 <SplitDiffHeader title={file.oldPath || t("i18n.before")} side="left" />
                 <SplitDiffHeader title={file.newPath || t("i18n.after")} side="right" />
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)" }}>
              {file.rows.map((row, rowIndex) => {
                if (row.type === "hunk") {
                  return null;
                }

                return (
                  <div key={rowIndex} style={{ display: "contents" }}>
                    <SplitDiffCellView cell={row.left} side="left" />
                    <SplitDiffCellView cell={row.right} side="right" />
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div style={{ background: "var(--bg)" }}>
      <div
        data-large-diff-summary="true"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
          padding: "6px 10px",
          background: "var(--bg-panel)",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-muted)",
        }}
      >
        <span>
          大型变更已分块 · {summary.totalFiles} 个文件 · {summary.totalRows} 行（
          <span style={{ color: "#22c55e" }}>+{summary.addedRows}</span>
          {" / "}
          <span style={{ color: "#f87171" }}>-{summary.removedRows}</span>
          ）· {formatCompactBytes(summary.totalBytes)}
          {summaryCollapsed ? " · 已折叠摘要" : ` · 已显示 ${chunk?.shownRows ?? 0}/${summary.totalRows} 行`}
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setSummaryCollapsed((v) => !v)}>
            {summaryCollapsed ? "展开变更" : "折叠摘要"}
          </button>
          {!summaryCollapsed && chunk?.truncated && (
            <>
              <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleRowBudget(chunk.nextVisibleBudget)}>
                继续展开 {chunk.nextStepRows} 行
              </button>
              <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleRowBudget(summary.totalRows)}>
                展开全部
              </button>
            </>
          )}
        </span>
      </div>

      {!summaryCollapsed && chunk && (
        <div style={{ maxHeight: 560, overflowY: "auto", overflowX: "hidden", background: "var(--bg)" }}>
          {chunk.visibleFiles.map((vf) => {
            const fileCollapsed = collapsedFiles.has(vf.fileIndex);
            return (
              <div
                key={vf.fileIndex}
                style={{
                  minWidth: 0,
                  borderTop: vf.fileIndex === 0 ? "none" : "1px solid var(--border)",
                  fontFamily: "var(--font-mono)",
                  fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
                  lineHeight: 1.55,
                }}
              >
                {showFileHeaders && (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                      position: "sticky",
                      top: 0,
                      zIndex: 1,
                      background: "var(--bg-panel)",
                      borderBottom: "1px solid var(--border)",
                    }}
                  >
                    <SplitDiffHeader title={vf.file.oldPath || t("i18n.before")} side="left" />
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", minWidth: 0 }}>
                      <SplitDiffHeader title={vf.file.newPath || t("i18n.after")} side="right" />
                      <button
                        type="button"
                        onClick={() => toggleFileCollapsed(vf.fileIndex)}
                        style={{
                          marginRight: 8,
                          padding: "1px 6px",
                          borderRadius: 4,
                          border: "1px solid var(--border)",
                          background: "var(--bg)",
                          color: "var(--text-dim)",
                          fontSize: 10,
                          cursor: "pointer",
                          flexShrink: 0,
                        }}
                      >
                        {fileCollapsed ? `展开 (+${vf.addedRows}/-${vf.removedRows})` : "收起"}
                      </button>
                    </div>
                  </div>
                )}

                {!fileCollapsed && (
                  <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)" }}>
                    {vf.rows.map((row, rowIndex) => {
                      if (row.type === "hunk") return null;
                      return (
                        <div key={rowIndex} style={{ display: "contents" }}>
                          <SplitDiffCellView cell={row.left} side="left" />
                          <SplitDiffCellView cell={row.right} side="right" />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {chunk.truncated && (
            <div
              data-large-diff-more="true"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 8,
                padding: "8px 10px",
                background: "var(--bg-panel)",
                borderTop: "1px solid var(--border)",
                fontSize: 11,
                color: "var(--text-muted)",
              }}
            >
              <span>
                还有 {chunk.remainingRows} 行变更{chunk.hiddenFileCount > 0 ? `（含后续 ${chunk.hiddenFileCount} 个文件）` : ""}未渲染
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleRowBudget(chunk.nextVisibleBudget)}>
                  继续展开 {chunk.nextStepRows} 行
                </button>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleRowBudget(summary.totalRows)}>
                  展开全部（{summary.totalRows} 行）
                </button>
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

const SplitDiffHeader = memo(function SplitDiffHeader({ title, side }: { title: string; side: "left" | "right" }) {
  return (
    <div
      title={title}
      style={{
        padding: "5px 10px",
        color: "var(--text-dim)",
        borderRight: side === "left" ? "1px solid var(--border)" : "none",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      {title}
    </div>
  );
});

const SplitDiffCellView = memo(function SplitDiffCellView({ cell, side }: { cell: SplitDiffCell; side: "left" | "right" }) {
  const bg =
    cell.type === "added"
      ? "rgba(34,197,94,0.12)"
      : cell.type === "removed"
      ? "rgba(248,113,113,0.13)"
      : cell.type === "empty"
      ? "var(--bg-subtle)"
      : "transparent";
  const marker =
    cell.type === "added" ? "+" : cell.type === "removed" ? "-" : " ";
  const markerColor =
    cell.type === "added" ? "#22c55e" : cell.type === "removed" ? "#f87171" : "var(--text-dim)";

  return (
    <div
      style={{
        display: "flex",
        minWidth: 0,
        background: bg,
        borderRight: side === "left" ? "1px solid var(--border)" : "none",
      }}
    >
      <span
        style={{
          width: 42,
          padding: "0 6px",
          textAlign: "right",
          color: "var(--text-dim)",
          userSelect: "none",
          background: "var(--bg-panel)",
          borderRight: "1px solid var(--border)",
          flexShrink: 0,
        }}
      >
        {cell.lineNo ?? ""}
      </span>
      <span
        style={{
          width: 18,
          padding: "0 5px",
          color: markerColor,
          userSelect: "none",
          fontWeight: cell.type === "context" || cell.type === "empty" ? 400 : 700,
          flexShrink: 0,
        }}
      >
        {marker}
      </span>
      <span
        style={{
          flex: 1,
          minWidth: 0,
          padding: "0 10px 0 0",
          color: cell.type === "empty" ? "var(--text-dim)" : "var(--text)",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
        }}
      >
        {cell.text || "\u00a0"}
      </span>
    </div>
  );
});

const PatchTextView = memo(function PatchTextView({ text }: { text: string }) {
  const summary = useMemo(() => summarizeTextPayload(text, { isDiff: true }), [text]);
  const [visibleLines, setVisibleLines] = useState<number>(() => summary.initialVisibleLines);
  const [summaryCollapsed, setSummaryCollapsed] = useState(false);

  useEffect(() => {
    setVisibleLines(summary.initialVisibleLines);
    setSummaryCollapsed(false);
  }, [text, summary.initialVisibleLines]);

  const chunk = useMemo(
    () => (summary.isLarge ? sliceTextChunks(summary.lines, visibleLines, DEFAULT_CHUNK_STEP_LINES) : null),
    [summary, visibleLines],
  );
  const lines = chunk ? chunk.visibleLines : summary.lines;

  return (
    <div style={{ minWidth: 0 }}>
      {summary.isLarge && (
        <div
          data-large-diff-summary="true"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            padding: "6px 10px",
            background: "var(--bg-panel)",
            borderBottom: "1px solid var(--border)",
            fontSize: 11,
            color: "var(--text-muted)",
          }}
        >
          <span>
            大型补丁已分块 · {summary.totalLines} 行（
            <span style={{ color: "#22c55e" }}>+{summary.addedLines}</span>
            {" / "}
            <span style={{ color: "#f87171" }}>-{summary.removedLines}</span>
            ）· {formatCompactBytes(summary.totalBytes)}
            {summaryCollapsed ? " · 已折叠摘要" : ` · 已显示 ${chunk?.shownCount ?? summary.totalLines}/${summary.totalLines} 行`}
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setSummaryCollapsed((v) => !v)}>
              {summaryCollapsed ? "展开补丁" : "折叠摘要"}
            </button>
            {!summaryCollapsed && chunk?.truncated && (
              <>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(chunk.nextVisibleCount)}>
                  继续展开 {chunk.nextStepCount} 行
                </button>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(summary.totalLines)}>
                  展开全部
                </button>
              </>
            )}
          </span>
        </div>
      )}
      {!summaryCollapsed && (
        <div style={{ maxHeight: 520, overflowY: "auto", overflowX: "hidden", fontFamily: "var(--font-mono)", fontSize: "calc(12px + var(--chat-font-size-offset, 0px))", lineHeight: 1.55, minWidth: 0 }}>
          {lines.map((line, i) => {
        const kind =
          line.startsWith("@@") ? "hunk" :
          line.startsWith("+") && !line.startsWith("+++") ? "added" :
          line.startsWith("-") && !line.startsWith("---") ? "removed" :
          "context";
        const bg =
          kind === "added" ? "rgba(34,197,94,0.12)" :
          kind === "removed" ? "rgba(248,113,113,0.13)" :
          kind === "hunk" ? "rgba(96,165,250,0.12)" :
          "transparent";
        const color =
          kind === "added" ? "#22c55e" :
          kind === "removed" ? "#f87171" :
          kind === "hunk" ? "var(--accent)" :
          "var(--text)";

        return (
          <div
            key={i}
            style={{
              display: "flex",
              background: bg,
              borderLeft: kind === "added"
                ? "3px solid #22c55e"
                : kind === "removed"
                ? "3px solid #f87171"
                : kind === "hunk"
                ? "3px solid var(--accent)"
                : "3px solid transparent",
            }}
          >
            <span
              style={{
                width: 48,
                padding: "0 8px",
                color: "var(--text-dim)",
                background: "var(--bg-panel)",
                borderRight: "1px solid var(--border)",
                textAlign: "right",
                userSelect: "none",
                flexShrink: 0,
              }}
            >
              {i + 1}
            </span>
            <span style={{ padding: "0 10px", whiteSpace: "pre-wrap", overflowWrap: "anywhere", color }}>
              {line || "\u00a0"}
            </span>
          </div>
        );
      })}
          {chunk?.truncated && (
            <div
              data-large-diff-more="true"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 8,
                padding: "8px 10px",
                background: "var(--bg-panel)",
                borderTop: "1px solid var(--border)",
                fontSize: 11,
                fontFamily: "var(--font-sans, sans-serif)",
                color: "var(--text-muted)",
              }}
            >
              <span>还有 {chunk.remainingCount} 行补丁未渲染</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(chunk.nextVisibleCount)}>
                  继续展开 {chunk.nextStepCount} 行
                </button>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(summary.totalLines)}>
                  展开全部（{summary.totalLines} 行）
                </button>
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

/**
 * Split diff rows for an apply_patch-style tool call.
 *
 * Prefers parsing the V4A patch document from the call input. The extension's
 * applied result preview contains the complete old/new file with unchanged
 * lines, so it is only used as a fallback when the call input is unavailable.
 * A single call may contain several file operations — each becomes its own
 * file section.
 */
function getApplyPatchFiles(block: ToolCallContent, result?: ToolResultMessage): SplitDiffFile[] | null {
  if (!isApplyPatchToolName(block.toolName)) return null;

  const fromInput = parseApplyPatchInput(getApplyPatchInputText(block.input, block.rawInput));
  if (fromInput) return fromInput;

  const details = result && !result.isError ? (result as ToolResultMessage & { details?: unknown }).details : undefined;
  if (isRecord(details)) {
    const fromPreview = applyPatchPreviewToFiles(details.preview);
    if (fromPreview) return fromPreview;
  }

  return null;
}

/** Header label listing the files targeted by an apply_patch call. */
function getResultDiff(result: ToolResultMessage): ResultDiff | null {
  const details = (result as ToolResultMessage & { details?: unknown }).details;
  if (!isRecord(details)) return null;

  const patch = typeof details.patch === "string" ? details.patch : null;
  if (patch) return { text: patch };

  const diff = typeof details.diff === "string" ? details.diff : null;
  if (diff) return { text: diff };

  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ResultImages = memo(function ResultImages({ images, isError }: { images: ImageContent[]; isError: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        gap: 8,
        flexWrap: "wrap",
        padding: "10px",
        background: "var(--bg)",
        borderTop: `1px solid ${isError ? "rgba(248,113,113,0.3)" : "rgba(34,197,94,0.15)"}`,
      }}
    >
      {images.map((image, index) => {
        const src = imageSource(image);
        if (!src) return null;
        return (
          <ImagePreview
            key={`${src}-${index}`}
            src={src}
            style={{ maxWidth: "100%" }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt=""
              loading="lazy"
              style={{
                display: "block",
                maxWidth: "min(100%, 720px)",
                maxHeight: 520,
                borderRadius: 6,
                objectFit: "contain",
                border: "1px solid var(--border)",
              }}
            />
          </ImagePreview>
        );
      })}
    </div>
  );
});

const PairedResult = memo(function PairedResult({ text, isEmpty, isError }: {
  text: string;
  isEmpty: boolean;
  isError: boolean;
}) {
  const { t } = useI18n();
  return (
    <ChunkedPreBlock
      text={text}
      kindLabel="工具输出"
      borderTop={`1px solid ${isError ? "rgba(248,113,113,0.3)" : "rgba(34,197,94,0.15)"}`}
      background={isError ? "rgba(248,113,113,0.04)" : "var(--bg)"}
      color={isError ? "#f87171" : (isEmpty ? "var(--text-dim)" : "var(--text-muted)")}
      maxHeight={400}
      isEmpty={isEmpty}
      emptyLabel={t("i18n.noOutput")}
    />
  );
});

const COMPACTION_AUTO_COLLAPSE_PLUGIN_ID = "compaction-auto-collapse";
const COMPACTION_PREFERENCES_CHANGE_EVENT = "pi:compaction-preferences-change";
const COMPACTION_SETTINGS_STORAGE_KEY = "pi-enh-settings-v1";
const COMPACTION_LEGACY_STORAGE_KEY = `pi-enh-plugin-${COMPACTION_AUTO_COLLAPSE_PLUGIN_ID}`;

function isCompactionAutoCollapseEnabled(): boolean {
  return isEnhancementPluginEnabled(COMPACTION_AUTO_COLLAPSE_PLUGIN_ID);
}

function subscribeCompactionPreferences(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};

  const handleStorage = (event: StorageEvent) => {
    if (
      event.key === null
      || event.key === COMPACTION_SETTINGS_STORAGE_KEY
      || event.key === COMPACTION_LEGACY_STORAGE_KEY
    ) {
      onChange();
    }
  };

  window.addEventListener(COMPACTION_PREFERENCES_CHANGE_EVENT, onChange);
  window.addEventListener("pi-enh-settings-changed", onChange);
  window.addEventListener("pi-enh-state-change", onChange);
  window.addEventListener("storage", handleStorage);
  return () => {
    window.removeEventListener(COMPACTION_PREFERENCES_CHANGE_EVENT, onChange);
    window.removeEventListener("pi-enh-settings-changed", onChange);
    window.removeEventListener("pi-enh-state-change", onChange);
    window.removeEventListener("storage", handleStorage);
  };
}

function getCompactionPreferenceServerSnapshot(): boolean {
  // Preferences are browser-local. The server snapshot follows the canonical
  // default so the first server render is folded without reading user data.
  return true;
}

const useCompactionLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const CompactionMessageView = memo(function CompactionMessageView({ message, cwd, sessionId }: { message: CustomMessage; cwd?: string; sessionId?: string | null }) {
  const { t } = useI18n();
  const summary = getMessageText(message.content);
  const parsedSummary = useMemo(() => parseCompactionSummary(summary), [summary]);
  const time = formatTime(message.timestamp);
  const collapseEnabled = useSyncExternalStore(
    subscribeCompactionPreferences,
    isCompactionAutoCollapseEnabled,
    getCompactionPreferenceServerSnapshot,
  );
  const [expanded, setExpanded] = useState(false);
  const previousCollapseEnabled = useRef(collapseEnabled);
  const disclosureId = useId();
  const bodyId = `pi-native-compaction-body-${disclosureId}`;
  const expandedNow = !collapseEnabled || expanded;
  const disclosureLabel = `${t(expandedNow ? "i18n.collapse" : "i18n.expand")} ${t("i18n.conversationCompacted")}`;
  const costNotice = getTranscriptNotices(message).find((notice) => notice.kind === "summary_cost" && notice.source === "compaction");

  useCompactionLayoutEffect(() => {
    if (collapseEnabled && !previousCollapseEnabled.current) {
      setExpanded(false);
    }
    previousCollapseEnabled.current = collapseEnabled;
  }, [collapseEnabled]);

  const toggleExpanded = () => setExpanded((current) => !current);

  return (
    <div style={{ marginBottom: 16 }}>
      <div
        data-pi-native-compaction="true"
        style={{
          border: "1px solid var(--border)",
          borderRadius: 8,
          overflow: "hidden",
          background: "var(--bg)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "7px 10px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
            color: "var(--text-muted)",
          }}
        >
          {collapseEnabled ? (
            <button
              type="button"
              className="pi-native-compaction-title"
              aria-expanded={expandedNow}
              aria-controls={bodyId}
              onClick={toggleExpanded}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flex: 1,
                minWidth: 0,
                padding: 0,
                border: "none",
                background: "transparent",
                color: "inherit",
                font: "inherit",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 650 }}>
                compaction
              </span>
              {time && <span style={{ marginLeft: "auto", color: "var(--text-dim)", fontSize: 10 }}>{time}</span>}
            </button>
          ) : (
            <>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 650 }}>
                compaction
              </span>
              {time && <span style={{ marginLeft: "auto", color: "var(--text-dim)", fontSize: 10 }}>{time}</span>}
            </>
          )}
          {collapseEnabled && (
            <button
              type="button"
              className="pi-native-compaction-toggle-btn"
              aria-expanded={expandedNow}
              aria-controls={bodyId}
              aria-label={disclosureLabel}
              title={disclosureLabel}
              onClick={toggleExpanded}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 18,
                height: 18,
                marginLeft: 2,
                marginRight: -2,
                padding: 0,
                border: "none",
                background: "transparent",
                color: "var(--text-dim)",
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <svg
                width="10"
                height="10"
                viewBox="0 0 10 10"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="pi-native-compaction-arrow"
                style={{ transform: expandedNow ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}
                aria-hidden="true"
              >
                <polyline points="2 3.5 5 6.5 8 3.5" />
              </svg>
            </button>
          )}
        </div>

        <div
          id={bodyId}
          className="pi-native-compaction-body"
          hidden={!expandedNow}
          style={{ padding: "11px 13px 12px" }}
        >
          <div style={{ color: "var(--text)", fontSize: "calc(15px + var(--chat-font-size-offset, 0px))", fontWeight: 700, lineHeight: 1.35 }}>
             {t("i18n.conversationCompacted")}
          </div>
          <div style={{ marginTop: 3, marginBottom: 10, color: "var(--text)", fontSize: "calc(14px + var(--chat-font-size-offset, 0px))", lineHeight: 1.5 }}>
             {t("i18n.compactionDescription")}
          </div>
          {costNotice && (
            <div style={{ marginBottom: 8, color: TRANSCRIPT_NOTICE_WARNING_COLOR, fontSize: "calc(12px + var(--chat-font-size-offset, 0px))", lineHeight: 1.5 }}>
              {transcriptNoticeText(t, costNotice)}
            </div>
          )}
          {parsedSummary.body ? (
            <MarkdownBody localPathActions sessionId={sessionId} cwd={cwd} className="markdown-compaction-message">{parsedSummary.body}</MarkdownBody>
          ) : (
             <span style={{ color: "var(--text-dim)", fontSize: 12 }}>{t("i18n.noSummary")}</span>
          )}
          <CompactionFileMetadata readFiles={parsedSummary.readFiles} modifiedFiles={parsedSummary.modifiedFiles} />
        </div>
      </div>
    </div>
  );
});

function CompactionFileMetadata({ readFiles, modifiedFiles }: { readFiles: string[]; modifiedFiles: string[] }) {
  const { t } = useI18n();
  const total = readFiles.length + modifiedFiles.length;
  if (total === 0) return null;

  const parts = [];
  if (readFiles.length > 0) parts.push(`${readFiles.length} read`);
  if (modifiedFiles.length > 0) parts.push(`${modifiedFiles.length} modified`);

  return (
    <details className="compaction-file-details">
       <summary>{t("i18n.fileContext", { details: parts.join(", ") })}</summary>
       {modifiedFiles.length > 0 && <CompactionFileList title={t("i18n.modifiedFiles")} files={modifiedFiles} />}
       {readFiles.length > 0 && <CompactionFileList title={t("i18n.readFiles")} files={readFiles} />}
    </details>
  );
}

function CompactionFileList({ title, files }: { title: string; files: string[] }) {
  return (
    <div className="compaction-file-section">
      <div className="compaction-file-title">{title}</div>
      <ul className="compaction-file-list">
        {files.map((file) => (
          <li key={file}>{file}</li>
        ))}
      </ul>
    </div>
  );
}

const CustomMessageView = memo(function CustomMessageView({ message, cwd, sessionId, onOpenFile }: { message: CustomMessage; cwd?: string; sessionId?: string | null; onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void }) {
  const { t } = useI18n();
  const text = getMessageText(message.content);
  const mail = useMemo(() => message.customType === "pi-mail" ? parsePeerMailDisplay(text) : null, [message.customType, text]);
  const [contentExpanded, setContentExpanded] = useState(() => mail ? !isEnhancementPluginEnabled("pi-mail-auto-collapse") : true);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [copied, copyMessageText] = useMessageCopy();
  const images = getMessageImages(message.content);
  const hasDetails = !mail && message.details !== undefined;
  const detailsText = hasDetails ? safeJson(message.details) : "";
  const title = mail ? "协作消息 · 已收到" : formatCustomType(message.customType);
  const time = formatTime(message.timestamp);

  useEffect(() => {
    if (!mail) return;
    const sync = () => setContentExpanded(!isEnhancementPluginEnabled("pi-mail-auto-collapse"));
    window.addEventListener("pi-mail-collapse-change", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("pi-mail-collapse-change", sync);
      window.removeEventListener("storage", sync);
    };
  }, [mail]);

  const copyContent = () => copyMessageText(mail ? getReadablePeerMailText(mail) : text || detailsText);

  return (
    <div style={{ marginBottom: 16 }}>
      <div
        data-peer-mail={mail ? "true" : undefined}
        style={{
          border: "1px solid var(--border)",
          borderRadius: 8,
          overflow: "hidden",
          background: "var(--bg)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "7px 10px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
            color: "var(--text-muted)",
            fontSize: 12,
          }}
        >
          <span style={{ color: "var(--text-muted)", fontFamily: mail ? "inherit" : "var(--font-mono)", fontSize: 11, fontWeight: 650 }}>
            {title}
          </span>
          {mail && !contentExpanded && <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{mail.subject}</span>}
          {time && <span style={{ marginLeft: "auto", color: "var(--text-dim)", fontSize: 10 }}>{time}</span>}
          {mail && <button type="button" aria-expanded={contentExpanded} aria-label={contentExpanded ? "收起协作消息" : "展开协作消息"} onClick={() => setContentExpanded(v => !v)} style={{ border: "none", background: "transparent", color: "var(--text-muted)", cursor: "pointer", padding: 4, flexShrink: 0 }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d={contentExpanded ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} /></svg>
          </button>}
        </div>

        {contentExpanded ? (
          <div style={{ padding: "6px 9px" }}>
            {images.length > 0 && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: text ? 8 : 0 }}>
                {images.map((img, i) => {
                  const src = imageSource(img);
                  if (!src) return null;
                  return (
                    <ImagePreview key={i} src={src}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={src}
                        alt=""
                        style={{ maxWidth: 240, maxHeight: 240, borderRadius: 6, objectFit: "contain", display: "block", border: "1px solid var(--border)" }}
                      />
                    </ImagePreview>
                  );
                })}
              </div>
            )}
             {mail ? <div style={{ fontSize: "var(--chat-content-font-size, 14px)", lineHeight: 1.65, overflowWrap: "anywhere" }}>
               <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", columnGap: 10, rowGap: 4, marginBottom: 12 }}>
                 <span style={{ color: "var(--text-dim)" }}>发件会话</span><span>{mail.from}</span>
                 <span style={{ color: "var(--text-dim)" }}>发送时间</span><time dateTime={mail.sent}>{formatPeerMailTime(mail.sent)}</time>
                 <span style={{ color: "var(--text-dim)" }}>主题</span><span style={{ fontWeight: 600 }}>{mail.subject}</span>
                 {mail.cc && <><span style={{ color: "var(--text-dim)" }}>抄送</span><span>{mail.cc}</span></>}
               </div>
               <div style={{ whiteSpace: "pre-wrap" }}>{mail.body}</div>
               <div style={{ color: "var(--text-dim)", fontSize: 12, marginTop: 12 }}>{PEER_MAIL_NOTICE}</div>
             </div> : text ? <MarkdownBody localPathActions sessionId={sessionId} className="markdown-custom-message" cwd={cwd} onOpenFile={onOpenFile}>{text}</MarkdownBody> : <span style={{ color: "var(--text-dim)", fontSize: 12 }}>{t("i18n.noMessage")}</span>}
          </div>
        ) : !mail ? (
          <button
            onClick={() => setContentExpanded(true)}
            style={{
              display: "block",
              width: "100%",
              padding: "8px 10px",
              border: "none",
              background: "transparent",
              color: "var(--text-dim)",
              cursor: "pointer",
              fontSize: 12,
              textAlign: "left",
            }}
          >
             {text ? previewText(text) : t("i18n.showExtensionMessage")}
          </button>
        ) : null}

        {(!mail || contentExpanded) && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "4px 9px",
            borderTop: "1px solid var(--border)",
            background: "var(--bg-subtle)",
          }}
        >
          {text || detailsText ? (
            <button
              onClick={copyContent}
              style={{
                padding: "3px 7px",
                border: "none",
                background: "none",
                color: copied ? "var(--accent)" : "var(--text-dim)",
                cursor: "pointer",
                fontSize: 11,
              }}
            >
               {t("i18n.copy")}
            </button>
          ) : null}
          {hasDetails && (
            <button
              onClick={() => {
                setDetailsExpanded((v) => !v);
              }}
              style={{
                marginLeft: "auto",
                padding: "3px 7px",
                border: "none",
                background: "none",
                color: "var(--text-dim)",
                cursor: "pointer",
                fontSize: 11,
              }}
            >
              {detailsExpanded ? t("i18n.hideDetails") : t("i18n.showDetails")}
            </button>
          )}
        </div>
        )}

        {hasDetails && detailsExpanded && (
          <NativeCodeScanPre
            style={{
              margin: 0,
              padding: "9px 10px",
              borderTop: "1px solid var(--border)",
              background: "var(--bg)",
              color: "var(--text-muted)",
              fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
              lineHeight: 1.5,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              maxHeight: 360,
              overflow: "auto",
              fontFamily: "var(--font-mono)",
            }}
          >
            {detailsText}
          </NativeCodeScanPre>
        )}
      </div>
    </div>
  );
});

function getMessageText(content: CustomMessage["content"] | UserMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .filter((b): b is TextContent => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

function getMessageImages(content: CustomMessage["content"] | UserMessage["content"]): ImageContent[] {
  if (typeof content === "string") return [];
  return content.filter((b): b is ImageContent => b.type === "image");
}

function imageSource(img: ImageContent): string {
  const flat = img as unknown as { data?: string; mimeType?: string };
  if (img.source) {
    return img.source.type === "base64"
      ? `data:${img.source.media_type};base64,${img.source.data}`
      : img.source.url ?? "";
  }
  return flat.data ? `data:${flat.mimeType};base64,${flat.data}` : "";
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function getToolCallInputText(block: ToolCallContent): string {
  return block.rawInput ?? JSON.stringify(block.input, null, 2);
}

function formatCustomType(type: string): string {
  return type || "extension";
}

function previewText(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "Show extension message";
  return normalized.length > 140 ? `${normalized.slice(0, 140)}...` : normalized;
}


function formatUsage(usage: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: { total: number };
}): string {
  const parts = [];
  if (usage.input) parts.push(`${usage.input.toLocaleString()} in`);
  if (usage.output) parts.push(`${usage.output.toLocaleString()} out`);
  if (usage.cacheRead) parts.push(`${usage.cacheRead.toLocaleString()} cache R`);
  if (usage.cacheWrite) parts.push(`${usage.cacheWrite.toLocaleString()} cache W`);
  if (usage.cost?.total) parts.push(`$${usage.cost.total.toFixed(4)}`);
  return parts.join(" · ");
}

const BashExecutionView = memo(function BashExecutionView({ message, sessionId }: { message: BashExecutionMessage; sessionId?: string }) {
  const { t } = useI18n();
  const [fullOutput, setFullOutput] = useState<string | null>(null);
  const [loadingFull, setLoadingFull] = useState(false);
  const [fullError, setFullError] = useState<string | null>(null);

  const isPending = !message.output && message.exitCode === undefined && !message.cancelled;
  const isError = message.cancelled || (message.exitCode !== undefined && message.exitCode !== 0);
  const fullOutputUrl = sessionId && message.fullOutputPath
    ? `/api/agent/${encodeURIComponent(sessionId)}/bash-output?path=${encodeURIComponent(message.fullOutputPath)}`
    : null;
  const showFullButton = message.truncated && fullOutputUrl && fullOutput === null;
  const displayOutput = fullOutput ?? message.output;

  async function loadFullOutput() {
    if (!fullOutputUrl) return;
    setLoadingFull(true);
    setFullError(null);
    try {
      const res = await fetch(fullOutputUrl);
      const d = await res.json() as { success?: boolean; data?: { output?: string }; error?: string };
      if (d.success) {
        setFullOutput(d.data?.output ?? "");
      } else {
        setFullError(d.error ?? "failed");
      }
    } catch (e) {
      setFullError(String(e));
    } finally {
      setLoadingFull(false);
    }
  }

  // Reuse the existing ToolCallBlock so user-run bash looks identical to an
  // agent-run bash tool call: same header, collapse behavior, result pane.
  // Synthesize an equivalent ToolCallContent + ToolResultMessage pair.
  const toolName = message.excludeFromContext ? "bash (local)" : "bash";
  const block: ToolCallContent = {
    type: "toolCall",
    toolCallId: `bash-${message.timestamp ?? ""}`,
    toolName,
    input: { command: message.command },
  };
  const result: ToolResultMessage | undefined = isPending
    ? undefined
    : {
        role: "toolResult",
        toolCallId: block.toolCallId,
        toolName,
        content: displayOutput ? [{ type: "text", text: displayOutput }] : [],
        isError,
        timestamp: message.timestamp,
      };

  return (
    <div style={{ margin: "6px 0" }}>
      <ToolCallBlock block={block} result={result} />
      {message.truncated && !fullOutputUrl && message.fullOutputError && (
        <div style={{ padding: "4px 10px", fontSize: 11, marginTop: -1, color: "var(--text-dim)" }}>
          {t("chat.fullOutputNotSaved", { error: message.fullOutputError })}
        </div>
      )}
      {message.truncated && fullOutputUrl && (
        <div style={{ padding: "4px 10px", fontSize: 11, marginTop: -1 }}>
          {showFullButton && (
            <button
              onClick={loadFullOutput}
              disabled={loadingFull}
              style={{ background: "none", border: "none", color: "var(--accent)", cursor: loadingFull ? "default" : "pointer", fontSize: 11, padding: 0, textDecoration: "underline" }}
            >
              {loadingFull ? "loading…" : "view full output"}
            </button>
          )}
          <a
            href={`${fullOutputUrl}&download=1`}
            style={{ marginLeft: showFullButton ? 10 : 0, color: "var(--accent)", fontSize: 11, textDecoration: "underline" }}
          >
            download full output
          </a>
          {fullError && <span style={{ marginLeft: 6, color: "var(--text-dim)", fontSize: 11 }}>({fullError})</span>}
        </div>
      )}
    </div>
  );
});
