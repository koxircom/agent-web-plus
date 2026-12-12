import { getVisibleRenderWindow } from "@/lib/chat-lazy-load";
import {
  estimatePlanHeight,
  type VirtualWindowItem,
} from "@/lib/chat-virtual-window";
import { splitAssistantDisplayRuns } from "@/lib/enhancement-chat-bridge";
import {
  getAssistantErrorMessage,
  isAssistantTruncated,
  isHiddenCustomMessage,
  isMessageGroupAnchor,
} from "@/lib/message-display";
import { userMessageRenderKey } from "@/lib/prompt-recovery";
import {
  createToolProcessSummary,
  getToolPublicStatus,
  includeToolInProcessSummary,
  type ToolProcessSummary,
} from "@/lib/tool-public-status";
import type {
  AgentMessage,
  AssistantContentBlock,
  AssistantMessage,
  ToolResultMessage,
} from "@/lib/types";

export type MessagePlan = {
  kind: "message";
  key: string;
  idx: number;
  keyPrefix: string;
  messageOverride?: AgentMessage;
  showTimestamp?: boolean;
  durationTarget?: boolean;
  writtenFilesTarget?: boolean;
  toolCallsSettled?: boolean;
  withNotices?: boolean;
};

export type ProcessPlan = {
  kind: "process";
  key: string;
  processKey: string;
  parts: Array<{
    idx: number;
    keyPrefix: string;
    messageOverride: AgentMessage;
    toolCallsSettled?: boolean;
    withNotices?: boolean;
  }>;
  toolStates: ToolProcessSummary;
  streamingThinking: boolean;
  refIndex?: number;
  reveal: boolean;
};

export type RenderPlan = MessagePlan | ProcessPlan;

const splitRunsCache = new WeakMap<AssistantMessage, ReturnType<typeof splitAssistantDisplayRuns>>();
const streamingSplitRunsCache = new WeakMap<AssistantMessage, ReturnType<typeof splitAssistantDisplayRuns>>();
export function getCachedAssistantDisplayRuns(
  message: AssistantMessage,
  isStreaming = false,
): ReturnType<typeof splitAssistantDisplayRuns> {
  const cache = isStreaming ? streamingSplitRunsCache : splitRunsCache;
  const cached = cache.get(message);
  if (cached) return cached;
  const computed = splitAssistantDisplayRuns(message, { isStreaming });
  cache.set(message, computed);
  return computed;
}

const BLOCKER_OR_DECISION_PATTERN =
  /(卡住|阻塞|受阻|失败|报错|异常|超时|无法继续|需要确认|请确认|等待确认|请决定|权限不足|被拦截|WAF|403|401|502|503|blocked|stuck|timeout|failed|error|need[s]?\s+confirm|approval)/i;

function extractPublicRunText(message: AssistantMessage): string {
  if (!Array.isArray(message.content)) return "";
  return message.content
    .filter((block): block is Extract<AssistantContentBlock, { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

function isInteractivePromptTool(toolName: string): boolean {
  return toolName === "ask_user" || toolName === "select_quick_action";
}

/** Decide whether a public text run during a tool/thinking turn should stay visible or fold into ProcessDetailsGroup. */
export function shouldKeepIntermediatePublicRun(params: {
  message: AssistantMessage;
  runText: string;
  finalInTurn: boolean;
  isLastPublicRun?: boolean;
  sessionActive: boolean;
  settled: boolean;
  toolResultsMap: Map<string, ToolResultMessage>;
  hasProcessContext: boolean;
}): boolean {
  const {
    message,
    runText,
    finalInTurn,
    isLastPublicRun = true,
    sessionActive,
    settled,
    toolResultsMap,
    hasProcessContext,
  } = params;
  if (!hasProcessContext) return true;

  const toolCalls = Array.isArray(message.content)
    ? message.content.filter((block): block is Extract<AssistantContentBlock, { type: "toolCall" }> => block.type === "toolCall")
    : [];
  const hasInteractiveTool = toolCalls.some((block) => isInteractivePromptTool(block.toolName));
  const hasNonInteractiveToolCall = toolCalls.some((block) => !isInteractivePromptTool(block.toolName));

  if (finalInTurn && isLastPublicRun && !(sessionActive && (message.stopReason === "toolUse" || hasNonInteractiveToolCall))) {
    return true;
  }
  if (Boolean(getAssistantErrorMessage(message) || message.retryAttempt || isAssistantTruncated(message))) {
    return true;
  }
  if (hasInteractiveTool) return true;
  if (toolCalls.some((block) => getToolPublicStatus(block, toolResultsMap.get(block.toolCallId), { settled }) === "failure")) {
    return true;
  }
  if (BLOCKER_OR_DECISION_PATTERN.test(runText)) return true;
  if (
    runText.length >= 280
    || /^#{1,3}\s/m.test(runText)
    || runText.includes("```")
    || /^\|.+\|$/m.test(runText)
  ) {
    return true;
  }
  return false;
}

export function buildChatRenderPlanState(params: {
  displayMessages: AgentMessage[];
  messagesLength: number;
  entryIds: string[];
  toolResultsMap: Map<string, ToolResultMessage>;
  visibleRefIndexByMessage: Map<number, number>;
  lastUserIdx: number;
  sessionActive: boolean;
  isStreaming: boolean;
  pendingSearchScroll: { entryId?: string } | null | undefined;
  searchBlock?: AssistantContentBlock;
  pendingScrollRestore: { anchorKey?: string; anchorEntryId: string } | null;
  visibleStartKey: string | null;
  visibleCount: number;
  hasEarlierMessages: boolean;
  searchTargetEntryId: string | null;
  pinnedFindEntryId?: string | null;
  quotedSourceEntryId: string | null;
  selectionPinnedKeys: Set<string>;
}) {
  const {
    displayMessages,
    messagesLength,
    entryIds,
    toolResultsMap,
    visibleRefIndexByMessage,
    lastUserIdx,
    sessionActive,
    isStreaming,
    pendingSearchScroll,
    searchBlock,
    pendingScrollRestore,
    visibleStartKey,
    visibleCount,
    hasEarlierMessages,
    searchTargetEntryId,
    pinnedFindEntryId = null,
    quotedSourceEntryId,
    selectionPinnedKeys,
  } = params;

  const plans: RenderPlan[] = [];
  const finalAssistantIndices = new Set<number>();
  let lastAssistant = -1;
  for (let i = 0; i < displayMessages.length; i += 1) {
    if (isMessageGroupAnchor(displayMessages[i])) {
      if (lastAssistant >= 0) finalAssistantIndices.add(lastAssistant);
      lastAssistant = -1;
    } else if (displayMessages[i].role === "assistant") lastAssistant = i;
  }
  if (lastAssistant >= 0) finalAssistantIndices.add(lastAssistant);

  let processPlan: ProcessPlan | null = null;
  const flushProcess = () => {
    if (!processPlan || processPlan.parts.length === 0) return;
    plans.push(processPlan);
    processPlan = null;
  };
  const messageKeyFor = (idx: number) => userMessageRenderKey(displayMessages[idx]) ?? entryIds[idx] ?? idx;
  const makeMessagePlan = (idx: number, options: Partial<Omit<MessagePlan, "kind" | "key" | "idx">> = {}): MessagePlan => {
    const keyPrefix = options.keyPrefix ?? "message";
    const messageKey = messageKeyFor(idx);
    return {
      kind: "message",
      key: `${keyPrefix}-${messageKey}`,
      idx,
      ...options,
      keyPrefix,
    };
  };

  let lastTurnAnchorIdx = -1;
  for (let i = displayMessages.length - 1; i >= 0; i -= 1) {
    if (isMessageGroupAnchor(displayMessages[i])) {
      lastTurnAnchorIdx = i;
      break;
    }
  }

  for (let idx = 0; idx < displayMessages.length; idx += 1) {
    const message = displayMessages[idx];
    const settled = !sessionActive || idx < lastTurnAnchorIdx;
    if (isHiddenCustomMessage(message)) continue;
    if (message.role !== "assistant") {
      if (message.role === "toolResult") continue;
      flushProcess();
      plans.push(makeMessagePlan(idx));
      continue;
    }

    const finalInTurn = finalAssistantIndices.has(idx);
    const messageIsStreaming = idx === messagesLength && isStreaming;
    const runs = getCachedAssistantDisplayRuns(message, messageIsStreaming);
    const hasMessageProcessRun = runs.some((item) => item.kind === "process");
    runs.forEach((run, runIndex) => {
      const key = `${idx}-${run.message.displayBlockIndices?.[0] ?? runIndex}`;
      if (run.kind === "public") {
        const isLastPublicRun = !runs.slice(runIndex + 1).some((later) => later.kind === "public");
        const runText = extractPublicRunText(run.message);
        const keepPublic = shouldKeepIntermediatePublicRun({
          message,
          runText,
          finalInTurn,
          isLastPublicRun,
          sessionActive,
          settled,
          toolResultsMap,
          hasProcessContext: Boolean(processPlan || hasMessageProcessRun),
        });
        if (keepPublic) {
          flushProcess();
          plans.push(makeMessagePlan(idx, {
            keyPrefix: `public-${runIndex}`,
            messageOverride: run.message,
            showTimestamp: finalInTurn && runIndex === runs.length - 1,
            durationTarget: isLastPublicRun,
            writtenFilesTarget: finalInTurn && idx < messagesLength && runIndex === runs.length - 1,
            toolCallsSettled: settled,
            withNotices: runIndex === runs.length - 1,
          }));
          return;
        }
        if (!processPlan) {
          processPlan = {
            kind: "process",
            key: `process-${key}`,
            processKey: key,
            parts: [],
            toolStates: createToolProcessSummary(),
            streamingThinking: false,
            refIndex: visibleRefIndexByMessage.get(idx),
            reveal: false,
          };
        }
        processPlan.reveal ||= Boolean(pendingSearchScroll && entryIds[idx] === pendingSearchScroll.entryId && (!searchBlock || run.message.content.includes(searchBlock)));
        processPlan.parts.push({
          idx,
          keyPrefix: `public-${runIndex}`,
          messageOverride: run.message,
          toolCallsSettled: settled,
          withNotices: runIndex === runs.length - 1,
        });
        return;
      }

      if (!processPlan) {
        processPlan = {
          kind: "process",
          key: `process-${key}`,
          processKey: key,
          parts: [],
          toolStates: createToolProcessSummary(),
          streamingThinking: false,
          refIndex: visibleRefIndexByMessage.get(idx),
          reveal: false,
        };
      }
      processPlan.reveal ||= Boolean(pendingSearchScroll && entryIds[idx] === pendingSearchScroll.entryId && (!searchBlock || run.message.content.includes(searchBlock)));
      for (const block of run.message.content) {
        if (block.type === "toolCall") {
          includeToolInProcessSummary(
            processPlan.toolStates,
            block,
            toolResultsMap.get(block.toolCallId),
            run.message.timestamp,
            { settled },
          );
        }
        if (block.type === "thinking" && idx === messagesLength && isStreaming) processPlan.streamingThinking = true;
      }
      processPlan.parts.push({ idx, keyPrefix: `technical-${runIndex}`, messageOverride: run.message, toolCallsSettled: settled, withNotices: runIndex === runs.length - 1 });
    });
  }
  flushProcess();

  const anchorIndex = pendingScrollRestore ? plans.findIndex((plan) => (
    plan.kind === "message"
    && (pendingScrollRestore.anchorKey
      ? `${plan.keyPrefix}-${messageKeyFor(plan.idx)}` === pendingScrollRestore.anchorKey
      : entryIds[plan.idx] === pendingScrollRestore.anchorEntryId)
  )) : -1;
  const retainedStartIndex = visibleStartKey === null
    ? -1
    : plans.findIndex((plan) => plan.key === visibleStartKey);
  const { startIndex } = getVisibleRenderWindow(plans.length, visibleCount, anchorIndex >= 0 ? anchorIndex : retainedStartIndex);
  const visiblePlans = plans.slice(startIndex);
  const firstVisiblePlan = plans[startIndex];
  const hasMore = startIndex > 0 || hasEarlierMessages;

  const virtualItems: VirtualWindowItem[] = visiblePlans.map((plan) => {
    if (plan.kind === "process") {
      return { key: plan.key, estimatedHeight: estimatePlanHeight("process"), keepAnchorPlaceholder: false };
    }
    const msg = plan.messageOverride ?? displayMessages[plan.idx];
    if (msg.role === "user") {
      const textLen = typeof msg.content === "string"
        ? msg.content.length
        : msg.content.reduce((sum, block) => sum + (block.type === "text" ? block.text.length : 0), 0);
      return { key: plan.key, estimatedHeight: estimatePlanHeight("user", textLen), keepAnchorPlaceholder: true };
    }
    if (msg.role === "assistant") {
      const textLen = msg.content.reduce((sum, block) => sum + (block.type === "text" ? block.text.length : block.type === "thinking" ? Math.min(block.thinking.length, 400) : 120), 0);
      return { key: plan.key, estimatedHeight: estimatePlanHeight("assistant", textLen), keepAnchorPlaceholder: false };
    }
    return { key: plan.key, estimatedHeight: estimatePlanHeight("other"), keepAnchorPlaceholder: false };
  });

  const basePinnedIndices: number[] = [];
  if (anchorIndex >= startIndex) basePinnedIndices.push(anchorIndex - startIndex);
  const pinnedSearchEntryId = pendingSearchScroll?.entryId ?? searchTargetEntryId ?? pinnedFindEntryId ?? null;
  for (let i = 0; i < visiblePlans.length; i += 1) {
    const plan = visiblePlans[i];
    if (selectionPinnedKeys.has(plan.key)) {
      basePinnedIndices.push(i);
      continue;
    }
    if (plan.kind === "message") {
      const entryId = entryIds[plan.idx];
      if (
        plan.idx === lastUserIdx
        || (pinnedSearchEntryId !== null && entryId === pinnedSearchEntryId)
        || (quotedSourceEntryId !== null && entryId === quotedSourceEntryId)
      ) {
        basePinnedIndices.push(i);
      }
    } else if (
      plan.reveal
      || (pinnedSearchEntryId !== null && plan.parts.some((part) => entryIds[part.idx] === pinnedSearchEntryId))
      || (quotedSourceEntryId !== null && plan.parts.some((part) => entryIds[part.idx] === quotedSourceEntryId))
    ) {
      basePinnedIndices.push(i);
    }
  }

  return {
    plans,
    startIndex,
    visiblePlans,
    firstVisiblePlan,
    hasMore,
    virtualItems,
    basePinnedIndices,
    messageKeyFor,
  };
}
