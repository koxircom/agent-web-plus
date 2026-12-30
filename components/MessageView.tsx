"use client";

import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { NativeHistoryImageContext } from "./NativeHistoryImageContext";
import { useProcessGroupCompact } from "./chat-window/ProcessDetailsGroup";
import { QuotaAwareModelLogo } from "./QuotaAwareModelLogo";
import { useI18n } from "@/hooks/useI18n";
import { useEnhancementPreference } from "@/hooks/useEnhancementPreference";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import {
  subscribeNativeModelSpeed,
  nativeModelSpeedEnabled,
  serverModelSpeedEnabled,
  completedModelSpeedMetric,
  modelSpeedColor,
  type ModelSpeedMetric,
} from "@/lib/native-model-speed";
import {
  getAssistantErrorMessage,
  getAssistantNoReplyReason,
  isAssistantTruncated,
  isEmptyThinkingBlock,
  isHiddenAssistantTextBlock,
  isHiddenCustomMessage,
  type AssistantNoReplyReason,
} from "@/lib/message-display";
import { formatProviderError } from "@/lib/provider-error-display";

const NO_REPLY_REASON_I18N_KEYS: Record<AssistantNoReplyReason, string> = {
  "unclosed-thinking": "chat.noReplyUnclosedThinking",
  "thinking-only": "chat.noReplyThinkingOnly",
  "leaked-tool-call": "chat.noReplyLeakedToolCall",
  aborted: "chat.noReplyAborted",
  empty: "chat.noReplyEmpty",
};
import { expandInlineThinkingBlocks } from "@/lib/inline-thinking";
import { stripAnsi } from "@/lib/ansi";
import type { FileLinkTarget } from "@/lib/file-links";
import { TurnWrittenFiles } from "./TurnWrittenFiles";
import type { LiveTaskTiming } from "./NativeLiveStopwatch";
import { NativeTurnDuration as NativeTurnDurationBadge } from "./NativeTurnDuration";
import type { NativeTurnDuration } from "@/lib/native-turn-duration";
import { buildSingleStepTurnUsage, type NativeTurnUsageValue } from "@/lib/native-turn-usage";
import { NativeTurnUsage, type NativeTurnUsageHandle } from "./NativeTurnUsage";
import type { WrittenFile } from "@/lib/turn-written-files";
import type {
  AssistantContentBlock,
  AssistantMessage,
  BashExecutionMessage,
  CustomMessage,
  TextContent,
  ThinkingContent,
  ToolCallContent,
  ToolResultMessage,
  UserMessage,
} from "@/lib/types";
import {
  SafeMarkdownBody,
  estimateUpdatedTokens,
  formatTime,
  formatUsage,
  getModelDisplayName,
  getTokenEstimateText,
  getToolCallInputText,
  haveSameMessagePresentation,
  haveSameRelevantToolResults,
  haveSameWrittenFiles,
  replaceUserMessageText,
  stripDimensionNotes,
  stripMarkdownForThinkingPreview,
  stripSerializedAnnotationBlocks,
  useMessageCopy,
  type MessageViewProps,
  type TokenEstimateCacheEntry,
} from "./message/message-view-helpers";
import { UserMessageView } from "./message/UserMessageView";
import {
  BashExecutionView,
  CompactionMessageView,
  CustomMessageView,
  ThinkingBlock,
  ToolCallBlock,
} from "./message/ToolAndExecutionBlocks";

export {
  getTokenEstimateText,
  stripMarkdownForThinkingPreview,
  getModelDisplayName,
  replaceUserMessageText,
  stripSerializedAnnotationBlocks,
  stripDimensionNotes,
  ThinkingBlock,
  getToolCallInputText,
};

export const MessageView = memo(function MessageView({ message, turnDuration, turnUsage, turnSpeed, speedSourceMessage, isStreaming, toolResults, modelNames, cwd, executionEngine, connectionId, composerFilePasteEnabled, onOpenFile, onOpenSession, onOpenCheckpoints, onAddHistoryImage, entryId, searchBlock, onFork, forking, onNavigate, onEditContent, showTimestamp, compactProgress, hideRepeatedHeader, prevTimestamp, sessionId, writtenFiles, turnNumber, toolCallsSettled = false, withNotices = true }: MessageViewProps) {
  const imageOwnerContext = useMemo(() => ({ addImage: onAddHistoryImage }), [onAddHistoryImage]);
  const withImageOwner = (node: ReactNode) => <NativeHistoryImageContext.Provider value={imageOwnerContext}>{node}</NativeHistoryImageContext.Provider>;
  if (message.role === "user") {
    return withImageOwner(<UserMessageView message={message as UserMessage} cwd={cwd} sessionId={sessionId} executionEngine={executionEngine} connectionId={connectionId} composerFilePasteEnabled={composerFilePasteEnabled ?? isEnhancementPluginEnabled("composer-file-paste")} onOpenFile={onOpenFile} entryId={entryId} onFork={onFork} forking={forking} onNavigate={onNavigate} onEditContent={onEditContent} turnNumber={turnNumber} />);
  }
  if (message.role === "assistant") {
    return withImageOwner(<AssistantMessageView message={message as AssistantMessage} turnDuration={turnDuration} turnUsage={turnUsage} turnSpeed={turnSpeed} speedSourceMessage={speedSourceMessage} isStreaming={isStreaming} toolResults={toolResults} modelNames={modelNames} cwd={cwd} onOpenFile={onOpenFile} onOpenSession={onOpenSession} onOpenCheckpoints={onOpenCheckpoints} showTimestamp={showTimestamp} compactProgress={compactProgress} hideRepeatedHeader={hideRepeatedHeader} prevTimestamp={prevTimestamp} sessionId={sessionId} entryId={entryId} searchBlock={searchBlock} writtenFiles={writtenFiles} toolCallsSettled={toolCallsSettled} withNotices={withNotices} />);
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
    && haveSameTurnSpeed(prev.turnSpeed, next.turnSpeed)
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
    && prev.hideRepeatedHeader === next.hideRepeatedHeader
    && prev.showTimestamp === next.showTimestamp
    && prev.prevTimestamp === next.prevTimestamp
    && haveSameWrittenFiles(prev.writtenFiles, next.writtenFiles)
    && prev.sessionId === next.sessionId
    && prev.turnNumber === next.turnNumber
    && prev.toolCallsSettled === next.toolCallsSettled
    && prev.withNotices === next.withNotices;
});

function haveSameTurnSpeed(prev: ModelSpeedMetric | null | undefined, next: ModelSpeedMetric | null | undefined): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return prev.tps === next.tps
    && prev.output === next.output
    && prev.durationMs === next.durationMs
    && prev.stepCount === next.stepCount
    && prev.mode === next.mode
    && prev.ttftMs === next.ttftMs
    && prev.e2eTps === next.e2eTps
    && Boolean(prev.live) === Boolean(next.live)
    && Boolean(prev.estimated) === Boolean(next.estimated);
}

function formatModelSpeedTooltip(metric: ModelSpeedMetric): string {
  const tpsText = metric.tps.toFixed(1);
  const tokensText = Math.round(metric.totalOutput ?? metric.output).toLocaleString();
  const secText = (metric.durationMs / 1000).toFixed(1);
  const ttftPart = typeof metric.ttftMs === "number" && Number.isFinite(metric.ttftMs) && metric.ttftMs >= 100
    ? ` · ${metric.stepCount > 1 ? "首字均值" : "首字耗时"} ${(metric.ttftMs / 1000).toFixed(1)}s`
    : "";
  const e2ePart = metric.mode === "decode" && typeof metric.e2eTps === "number" && Number.isFinite(metric.e2eTps) && metric.e2eTps > 0
    ? ` · 端到端 ${metric.e2eTps.toFixed(1)} t/s`
    : "";
  if (metric.live) {
    const modeLabel = metric.mode === "decode" ? "净解码" : "平均";
    return metric.stepCount > 1
      ? `运行中实时累计${modeLabel}速度：${tpsText} t/s（已累计 ${metric.stepCount} 步输出 ${tokensText} Tokens ÷ ${secText}s，已剔除工具耗时${ttftPart}）`
      : `运行中实时${modeLabel}速度：${tpsText} t/s（当前${metric.estimated ? "估算" : "输出"} ${tokensText} Tokens ÷ ${secText}s${ttftPart}）`;
  }
  if (metric.mode === "decode") {
    return metric.stepCount > 1
      ? `整轮净解码速度：${tpsText} t/s（已剔除首字等待与工具耗时${ttftPart}${e2ePart} · ${metric.stepCount} 步共输出 ${tokensText} Tokens）`
      : `净解码速度：${tpsText} t/s（输出 ${tokensText} Tokens ÷ ${secText}s，已剔除首字等待${ttftPart}${e2ePart}）`;
  }
  return metric.stepCount > 1
    ? `整轮加权平均速度：${tpsText} t/s（${metric.stepCount} 步共输出 ${tokensText} Tokens ÷ ${secText}s 模型生成，已剔除工具耗时${ttftPart}）`
    : `已完成单步端到端平均速度：${tpsText} t/s（供应商输出 ${tokensText} Tokens ÷ ${secText}s${ttftPart}）`;
}

const MODEL_SPEED_BADGE_BASE_STYLE = {
  // line-height 1 + symmetric vertical padding keeps the glyph ink centred
  // inside the pill; a larger line-height leaves leading that pushes the text
  // visibly above the optical centre.
  padding: "2px 6px",
  borderRadius: 4,
  color: "#fff",
  fontSize: 11,
  fontWeight: 400,
  lineHeight: 1,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  cursor: "default",
  fontVariantNumeric: "tabular-nums",
} as const;

export const LiveTurnSpeedBadge = memo(function LiveTurnSpeedBadge({ speed }: { speed?: ModelSpeedMetric | null }) {
  const enabled = useSyncExternalStore(subscribeNativeModelSpeed, nativeModelSpeedEnabled, serverModelSpeedEnabled);
  if (!enabled || !speed || !(speed.tps > 0)) return null;
  return (
    <span
      className="pi-enh-model-speed"
      data-pi-native-live-turn-speed="true"
      data-live="true"
      data-output-tokens={Math.round(speed.output)}
      data-duration-ms={Math.round(speed.durationMs)}
      data-step-count={speed.stepCount}
      title={formatModelSpeedTooltip(speed)}
      style={{ ...MODEL_SPEED_BADGE_BASE_STYLE, background: modelSpeedColor(speed.tps) }}
    >
      {speed.tps.toFixed(1)} t/s
    </span>
  );
});

const NativeModelSpeed = memo(function NativeModelSpeed({ message, turnSpeed }: { message?: AssistantMessage; turnSpeed?: ModelSpeedMetric | null }) {
  const enabled = useSyncExternalStore(subscribeNativeModelSpeed, nativeModelSpeedEnabled, serverModelSpeedEnabled);
  const metric: ModelSpeedMetric | null = enabled
    ? (turnSpeed && turnSpeed.tps > 0 ? turnSpeed : (message ? completedModelSpeedMetric(message) : null))
    : null;
  const tps = metric?.tps ?? 0;
  const output = metric?.output ?? 0;
  return (
    <span data-pi-model-speed-host="" data-pi-native-model-speed-host="true" style={{ display: "inline-flex", alignItems: "center", flexShrink: 0, whiteSpace: "nowrap" }}>
      {tps > 0 && metric && (
        <span
          className="pi-enh-model-speed"
          data-pi-native-model-speed="true"
          data-live={metric.live ? "true" : "false"}
          data-output-tokens={Math.round(output)}
          data-duration-ms={Math.round(metric.durationMs)}
          data-step-count={metric.stepCount}
          title={formatModelSpeedTooltip(metric)}
          style={{ ...MODEL_SPEED_BADGE_BASE_STYLE, background: modelSpeedColor(tps) }}
        >
          {tps.toFixed(1)} t/s
        </span>
      )}
    </span>
  );
});

const AssistantMessageView = memo(function AssistantMessageView({
  message,
  turnDuration,
  turnUsage,
  turnSpeed,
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
  hideRepeatedHeader = false,
  prevTimestamp,
  sessionId,
  entryId,
  searchBlock,
  writtenFiles,
  toolCallsSettled = false,
  withNotices = true,
}: {
  message: AssistantMessage;
  liveTaskTiming?: LiveTaskTiming | null;
  turnDuration?: NativeTurnDuration | null;
  turnUsage?: NativeTurnUsageValue | null;
  turnSpeed?: ModelSpeedMetric | null;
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
  hideRepeatedHeader?: boolean;
  prevTimestamp?: number;
  sessionId?: string;
  entryId?: string;
  searchBlock?: AssistantContentBlock;
  writtenFiles?: WrittenFile[];
  toolCallsSettled?: boolean;
  withNotices?: boolean;
}) {
  const { locale, t } = useI18n();
  const inProcessGroup = useProcessGroupCompact();
  const effectiveCompactProgress = compactProgress || inProcessGroup;
  const showNotices = withNotices !== false;
  const time = showTimestamp ? formatTime(message.timestamp) : null;
  const blockItems = useMemo(() => expandInlineThinkingBlocks(message.content ?? [], {
    isStreaming,
    displayBlockIndices: message.displayBlockIndices,
  }).filter(({ block }) => Boolean(block) && !isEmptyThinkingBlock(block, { isStreaming }) && !isHiddenAssistantTextBlock(block, { isStreaming })), [message.content, message.displayBlockIndices, isStreaming]);
  const blocks = useMemo(() => blockItems.map(({ block }) => block), [blockItems]);
  const providerError = showNotices ? getAssistantErrorMessage(message, { isStreaming }) : null;
  const retryAttempt = Boolean(showNotices && message.retryAttempt && !isStreaming);
  const truncated = showNotices && isAssistantTruncated(message, { isStreaming });
  const noReplyReason = showNotices ? getAssistantNoReplyReason(message, { isStreaming }) : null;
  const noReplyMessage = noReplyReason ? t(NO_REPLY_REASON_I18N_KEYS[noReplyReason]) : null;
  const warningBannerText = truncated ? t("chat.truncatedByOutputLimit") : noReplyMessage;
  const [copied, copyMessageText] = useMessageCopy();
  const turnUsageRef = useRef<NativeTurnUsageHandle | null>(null);
  const effectiveTurnUsage = useMemo(
    () => (effectiveCompactProgress ? null : (turnUsage ?? (!isStreaming && message.usage ? buildSingleStepTurnUsage(message) : null))),
    [effectiveCompactProgress, isStreaming, message, turnUsage],
  );
  const turnUsageSummaryEnabled = useEnhancementPreference("turn-usage-total");
  const blockItemsRef = useRef(blockItems);
  blockItemsRef.current = blockItems;
  const tokenEstimateCacheRef = useRef<Map<string, TokenEstimateCacheEntry>>(new Map());
  const estimatedTokens = useMemo(() => {
    if (!isStreaming) {
      tokenEstimateCacheRef.current = new Map();
      return 0;
    }
    const nextCache = new Map<string, TokenEstimateCacheEntry>();
    let total = 0;
    for (const { block, originalIndex, subIndex } of blockItems) {
      const text = getTokenEstimateText(block);
      if (text === null) continue;
      const itemKey = `${originalIndex}:${subIndex}`;
      const tokens = estimateUpdatedTokens(tokenEstimateCacheRef.current.get(itemKey), text);
      nextCache.set(itemKey, { text, tokens });
      total += tokens;
    }
    tokenEstimateCacheRef.current = nextCache;
    return total;
  }, [blockItems, isStreaming]);

  // Streaming-based timing for thinking blocks
  const blockStartTimesRef = useRef<Map<string, number>>(new Map());
  const [streamingDurations, setStreamingDurations] = useState<Map<string, number>>(new Map());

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
    .filter((b): b is TextContent => Boolean(b) && b.type === "text")
    .map((b) => b.text)
    .join("\n");

  const copyContent = () => copyMessageText(stripAnsi(textContent));

  useEffect(() => {
    if (!isStreaming) {
      // Finalise any un-finished thinking block durations on stream end
      if (blockStartTimesRef.current.size === 0) return;
      const now = Date.now();
      setStreamingDurations((prev: Map<string, number>) => {
        let changed = false;
        const next = new Map(prev);
        for (const [key, start] of blockStartTimesRef.current) {
          if (!next.has(key)) {
            next.set(key, Math.round((now - start) / 1000));
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      return;
    }
    const tick = () => {
      const items = blockItemsRef.current;
      const now = Date.now();

      // Record start time for each block the first time we see it
      items.forEach(({ originalIndex, subIndex }) => {
        const itemKey = `${originalIndex}:${subIndex}`;
        if (!blockStartTimesRef.current.has(itemKey)) blockStartTimesRef.current.set(itemKey, now);
      });

      // When a non-last block has a successor already started, finalise its duration
      setStreamingDurations((prev: Map<string, number>) => {
        let changed = false;
        const next = new Map(prev);
        for (let i = 0; i < items.length - 1; i++) {
          const itemKey = `${items[i].originalIndex}:${items[i].subIndex}`;
          const nextItemKey = `${items[i + 1].originalIndex}:${items[i + 1].subIndex}`;
          if (!next.has(itemKey) && blockStartTimesRef.current.has(itemKey)) {
            const start = blockStartTimesRef.current.get(itemKey)!;
            const nextStart = blockStartTimesRef.current.get(nextItemKey) ?? now;
            next.set(itemKey, Math.round((nextStart - start) / 1000));
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };
    const id = setInterval(tick, 300);
    return () => clearInterval(id);
  }, [isStreaming]);

  if (blocks.length === 0 && !isStreaming && !providerError && !retryAttempt && !warningBannerText) return null;

  const copyButton = textContent && !isStreaming ? (
    <button
      className="assistant-message-copy"
      aria-label={t("i18n.copyMessage")}
      onClick={copyContent}
       title={t("i18n.copyMessage")}
      style={{
        display: "inline-flex", alignItems: "center", gap: 4,
        padding: "0 8px", height: 24,
        background: "none", border: "none",
        borderRadius: 6,
        color: copied ? "var(--accent)" : "var(--text-dim)",
        cursor: "pointer",
        fontSize: 11, fontWeight: 400,
        whiteSpace: "nowrap",
        marginLeft: effectiveCompactProgress ? "auto" : undefined,
        transition: "opacity 0.12s, color 0.12s, background-color 0.12s",
      }}
      onMouseEnter={(e) => { if (!copied) { e.currentTarget.style.color = "var(--accent)"; e.currentTarget.style.backgroundColor = "color-mix(in srgb, var(--text) 6%, transparent)"; } }}
      onMouseLeave={(e) => { if (!copied) { e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.backgroundColor = "transparent"; } }}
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
       {!effectiveCompactProgress && (t("i18n.copy"))}
    </button>
  ) : null;
  // A commentary paragraph inside a process group still reads as one bulleted
  // line; it never repeats the model header the group already owns.
  const isCodexCommentary = Boolean(hideRepeatedHeader && textContent);
  // Process commentary is a quiet progress line: no copy affordance, no header.
  const commentaryCopyButton = isCodexCommentary ? null : copyButton;
  const effectiveCopyButton = commentaryCopyButton;
  const hideModelHeader = inProcessGroup || isCodexCommentary || (effectiveCompactProgress && !textContent);
  const showEstimatedStreaming = isStreaming && Math.round(estimatedTokens) > 0;
  const showHeaderRow = !isCodexCommentary && (!hideModelHeader || Boolean(effectiveCompactProgress && effectiveCopyButton) || showEstimatedStreaming);
  return (
    <div
      data-message-role="assistant"
      data-entry-id={entryId}
      data-pi-native-progress-message={effectiveCompactProgress || undefined}
      style={{ marginBottom: effectiveCompactProgress ? 6 : 16 }}
    >
      {/* Model label */}
      {showHeaderRow && (
      <div
        style={{
          fontSize: 11,
          color: "var(--text-dim)",
          marginBottom: 4,
          minHeight: effectiveCompactProgress ? 20 : undefined,
          display: "flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        {!hideModelHeader && message.provider && (() => {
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
              <QuotaAwareModelLogo provider={message.provider} modelId={message.model} name={modelDisplayName} size={12} />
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
              {(!isStreaming || (turnSpeed && turnSpeed.tps > 0)) ? (
                <NativeModelSpeed
                  key="native-model-speed"
                  message={!isStreaming && sessionId && entryId ? (speedSourceMessage ?? message) : undefined}
                  turnSpeed={turnSpeed}
                />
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
        {effectiveCompactProgress && effectiveCopyButton}
      </div>
      )}

      {(() => {
        const renderedBlocks = (
          <div style={{ display: "flex", flexDirection: "column", gap: effectiveCompactProgress ? 6 : 8, flex: isCodexCommentary ? 1 : undefined, minWidth: isCodexCommentary ? 0 : undefined }}>
            {blockItems.map(({ block, originalIndex, subIndex, sourceBlock }) => {
              const itemKey = `${originalIndex}:${subIndex}`;
              const toolResult = block.type === "toolCall" ? toolResults?.get(block.toolCallId) : undefined;
              const toolDuration = block.type === "toolCall" ? toolCallDurations?.get(block.toolCallId) : undefined;
              return (
                <BlockView
                  key={`${entryId ?? "stream"}-${originalIndex}-${subIndex}`}
                  block={block}
                  searchTarget={block === searchBlock || sourceBlock === searchBlock}
                  toolResult={toolResult}
                  isStreaming={isStreaming}
                  streamingDuration={streamingDurations.get(itemKey) ?? (block.type === "thinking" ? thinkingDurationFromFile : undefined)}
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
        );
        if (!isCodexCommentary) return renderedBlocks;
        return (
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8, minWidth: 0 }}>
            <span
              aria-hidden="true"
              data-pi-codex-commentary-bullet="true"
              style={{
                color: "var(--text-dim)",
                userSelect: "none",
                fontSize: "calc(14px + var(--chat-font-size-offset, 0px))",
                lineHeight: 1.7,
                flexShrink: 0,
              }}
            >
              •
            </span>
            {renderedBlocks}
            {showEstimatedStreaming ? (
              <span
                style={{ display: "inline-flex", alignItems: "center", gap: 2, fontSize: 11, fontWeight: 400, color: "var(--text)", lineHeight: "24px", flexShrink: 0 }}
                title={t("i18n.estimatedTokens")}
              >
                ↓{Math.round(estimatedTokens)}
              </span>
            ) : effectiveCopyButton}
          </div>
        );
      })()}

      {providerError && (() => {
        const formatted = formatProviderError(providerError);
        return (
          <div
            role="alert"
            data-pi-provider-error="true"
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
            {formatted.structured ? (
              <>
                <div style={{ fontFamily: "var(--font-sans)", fontWeight: 600 }}>
                  Error{formatted.status ? ` (${formatted.status})` : ""}: {formatted.title ?? formatted.detail}
                </div>
                {formatted.hint && <div style={{ fontFamily: "var(--font-sans)", marginTop: 2 }}>{formatted.hint}</div>}
                {formatted.title && formatted.detail && (
                  <div style={{ marginTop: 4, color: "var(--text-muted)" }}>{formatted.detail}</div>
                )}
                <details style={{ marginTop: 4 }}>
                  <summary style={{ cursor: "pointer", color: "var(--text-muted)", fontSize: 11 }}>{t("chat.providerErrorRaw")}</summary>
                  <div style={{ marginTop: 4, color: "var(--text-dim)", fontSize: 11 }}>{formatted.raw}</div>
                </details>
              </>
            ) : (
              <>Error: {providerError}</>
            )}
          </div>
        );
      })()}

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

      {warningBannerText && (
        <div
          role="alert"
          data-pi-no-reply-notice={!truncated ? (noReplyReason ?? undefined) : undefined}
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
          {warningBannerText}
        </div>
      )}

      {writtenFiles && writtenFiles.length > 0 && (
        <TurnWrittenFiles files={writtenFiles} onOpenFile={onOpenFile} />
      )}

      <div
        key="assistant-message-metrics-row"
        {...(!effectiveCompactProgress ? { "data-pi-native-message-footer": "true" } : {})}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          rowGap: 6,
          flexWrap: "wrap",
          minWidth: 0,
          marginTop: effectiveCompactProgress ? 0 : 8,
        }}
      >
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            rowGap: 4,
            flexWrap: "wrap",
            minWidth: 0,
            flex: "1 1 auto",
          }}
        >
          {!effectiveCompactProgress && message.usage && !isStreaming && (!effectiveTurnUsage || !turnUsageSummaryEnabled) && (
            effectiveTurnUsage ? (
              <button
                type="button"
                data-pi-inline-usage-trigger="true"
                title={effectiveTurnUsage.singleStepOnly
                  ? (locale === "zh-TW" ? "點擊查看單步用量明細" : locale.startsWith("zh") ? "点击查看单步用量明细" : "Inspect step usage breakdown")
                  : (locale === "zh-TW" ? "點擊查看回合用量明細" : locale.startsWith("zh") ? "点击查看回合用量明细" : "Inspect turn usage breakdown")}
                aria-label={effectiveTurnUsage.singleStepOnly
                  ? (locale === "zh-TW" ? "點擊查看單步用量明細" : locale.startsWith("zh") ? "点击查看单步用量明细" : "Inspect step usage breakdown")
                  : (locale === "zh-TW" ? "點擊查看回合用量明細" : locale.startsWith("zh") ? "点击查看回合用量明细" : "Inspect turn usage breakdown")}
                onClick={(event) => {
                  event.stopPropagation();
                  turnUsageRef.current?.toggleFromElement(event.currentTarget);
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  height: 24,
                  background: "color-mix(in srgb, var(--text) 4%, transparent)",
                  border: "1px solid color-mix(in srgb, var(--border) 55%, transparent)",
                  borderRadius: 999,
                  padding: "0 9px",
                  fontSize: 11,
                  fontFamily: "var(--font-mono), ui-monospace, sans-serif",
                  fontVariantNumeric: "tabular-nums",
                  color: "var(--text-dim)",
                  minWidth: 0,
                  flex: "0 1 auto",
                  overflowWrap: "anywhere",
                  textAlign: "left",
                  cursor: "pointer",
                  transition: "color 0.12s, background-color 0.12s",
                }}
                onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; event.currentTarget.style.backgroundColor = "color-mix(in srgb, var(--text) 8%, transparent)"; }}
                onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-dim)"; event.currentTarget.style.backgroundColor = "color-mix(in srgb, var(--text) 4%, transparent)"; }}
              >
                {formatUsage(message.usage)}
              </button>
            ) : (
              <div style={{ fontSize: 11, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums", minWidth: 0, flex: "0 1 auto", overflowWrap: "anywhere" }}>
                {formatUsage(message.usage)}
              </div>
            )
          )}
          {effectiveTurnUsage && <NativeTurnUsage ref={turnUsageRef} key={`${sessionId ?? ""}:${entryId ?? ""}`} usage={effectiveTurnUsage} />}
          {!effectiveCompactProgress && turnDuration && <NativeTurnDurationBadge metric={turnDuration} />}
          {!effectiveCompactProgress && effectiveCopyButton}
          {!effectiveCompactProgress && !isStreaming && onOpenCheckpoints && entryId && (
            <button
              type="button"
              onClick={() => onOpenCheckpoints(entryId)}
              title={locale === "zh-TW" ? "回滾程式碼快照" : locale.startsWith("zh") ? "回滚代码快照" : "Rollback snapshot"}
              aria-label={locale === "zh-TW" ? "回滾程式碼快照" : locale.startsWith("zh") ? "回滚代码快照" : "Rollback snapshot"}
              data-turn-checkpoint-btn="true"
              style={{
                display: "inline-flex", alignItems: "center", gap: 4,
                padding: "0 8px", height: 24,
                background: "none", border: "none", borderRadius: 6,
                color: "var(--text-dim)", cursor: "pointer",
                fontSize: 11, fontWeight: 400, whiteSpace: "nowrap",
                transition: "color 0.12s, background-color 0.12s",
              }}
              onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; event.currentTarget.style.backgroundColor = "color-mix(in srgb, var(--text) 6%, transparent)"; }}
              onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-dim)"; event.currentTarget.style.backgroundColor = "transparent"; }}
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" />
              </svg>
              {locale === "zh-TW" ? "回滾程式碼快照" : locale.startsWith("zh") ? "回滚代码快照" : "Rollback snapshot"}
            </button>
          )}
        </div>
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 8,
            flexShrink: 0,
            marginLeft: "auto",
            maxWidth: "100%",
          }}
        >
          {/* React provides this empty host; the enhancement owns only its descendants. */}
          <div
            key={`assistant-message-metrics-host-${sessionId ?? ""}-${entryId ?? ""}`}
            data-pi-enh-message-metrics-host="true"
            data-pi-enh-message-role="assistant"
            data-pi-enh-message-compact={effectiveCompactProgress ? "true" : "false"}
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
            }}
          />
          {!effectiveCompactProgress && time && !isStreaming && (
            <span style={{ fontSize: 11, color: "var(--text-dim)", flexShrink: 0, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{time}</span>
          )}
        </div>
      </div>
    </div>
  );
});

const BlockView = memo(function BlockView({ block, searchTarget, toolResult, isStreaming, streamingDuration, toolDuration, cwd, onOpenFile, onOpenSession, sessionId, entryId, blockIndex, toolCallsSettled }: { block: AssistantContentBlock; searchTarget?: boolean; toolResult?: ToolResultMessage; isStreaming?: boolean; streamingDuration?: number; toolDuration?: number; cwd?: string; onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void; onOpenSession?: (sessionId: string) => void; sessionId?: string; entryId?: string; blockIndex: number; toolCallsSettled?: boolean }) {
  if (!block || typeof block.type !== "string") return null;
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
