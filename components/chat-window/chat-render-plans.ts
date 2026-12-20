import { getVisibleRenderWindow } from "@/lib/chat-lazy-load";
import {
  estimatePlanHeight,
  type VirtualWindowItem,
} from "@/lib/chat-virtual-window";
import { splitAssistantDisplayRuns } from "@/lib/enhancement-chat-bridge";
import {
  isHiddenCustomMessage,
  isMessageGroupAnchor,
} from "@/lib/message-display";
import { userMessageRenderKey } from "@/lib/prompt-recovery";
import {
  createToolProcessSummary,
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
  hideRepeatedHeader?: boolean;
  /** Rendered inside the surrounding process group instead of standing alone. */
  inProcessGroup?: boolean;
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
    compactProgress?: boolean;
    /** Public commentary shown above the collapsed tool summary. */
    commentary?: boolean;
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

/** Codex-style output: keep every public commentary run visible in place; only thinking/tool blocks fold into ProcessDetailsGroup. */
export function shouldKeepIntermediatePublicRun(params?: {
  message?: AssistantMessage;
  runText?: string;
  finalInTurn?: boolean;
  isLastPublicRun?: boolean;
  sessionActive?: boolean;
  settled?: boolean;
  toolResultsMap?: Map<string, ToolResultMessage>;
  hasProcessContext?: boolean;
}): boolean {
  return true;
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

  let seenPublicAssistantInTurn = false;
  for (let idx = 0; idx < displayMessages.length; idx += 1) {
    const message = displayMessages[idx];
    const settled = !sessionActive || idx < lastTurnAnchorIdx;
    if (isHiddenCustomMessage(message)) continue;
    if (message.role !== "assistant") {
      if (message.role === "toolResult") continue;
      flushProcess();
      if (isMessageGroupAnchor(message)) seenPublicAssistantInTurn = false;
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
        const keepPublic = shouldKeepIntermediatePublicRun({
          message,
          finalInTurn,
          isLastPublicRun,
          sessionActive,
          settled,
          toolResultsMap,
          hasProcessContext: Boolean(processPlan || hasMessageProcessRun),
        });
        if (keepPublic) {
          const isTurnFinalRun = finalInTurn && runIndex === runs.length - 1;
          // Codex CLI grouping: a commentary run belongs to the tool work that
          // follows it, so only the turn's final answer stands alone. Every
          // intermediate run joins the process group directly above its tools.
          if (!isTurnFinalRun) {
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
              compactProgress: false,
              commentary: true,
            });
            seenPublicAssistantInTurn = true;
            return;
          }
          flushProcess();
          seenPublicAssistantInTurn = true;
          plans.push(makeMessagePlan(idx, {
            keyPrefix: `public-${runIndex}`,
            messageOverride: run.message,
            showTimestamp: true,
            durationTarget: isLastPublicRun,
            writtenFilesTarget: finalInTurn && idx < messagesLength && runIndex === runs.length - 1,
            toolCallsSettled: settled,
            withNotices: runIndex === runs.length - 1,
            hideRepeatedHeader: false,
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
          compactProgress: true,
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
      for (const block of run.message.content ?? []) {
        if (!block || typeof block !== "object") continue;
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
      processPlan.parts.push({
        idx,
        keyPrefix: `technical-${runIndex}`,
        messageOverride: run.message,
        toolCallsSettled: settled,
        withNotices: runIndex === runs.length - 1,
        compactProgress: true,
      });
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
        : (Array.isArray(msg.content) ? msg.content : []).reduce((sum, block) => sum + (block?.type === "text" ? block.text.length : 0), 0);
      return { key: plan.key, estimatedHeight: estimatePlanHeight("user", textLen), keepAnchorPlaceholder: true };
    }
    if (msg.role === "assistant") {
      const textLen = (Array.isArray(msg.content) ? msg.content : []).reduce((sum, block) => sum + (block?.type === "text" ? block.text.length : block?.type === "thinking" ? Math.min(block.thinking.length, 400) : 120), 0);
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
