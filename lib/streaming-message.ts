import type { ClientAssistantMessageEvent } from "./agent-event-wire";
import type { LiveTurnSpeedMetrics } from "./native-model-speed";

export type { LiveTurnSpeedMetrics };
import { normalizeStreamingToolCalls } from "./normalize";
import type {
  AgentMessage,
  AssistantContentBlock,
  AssistantMessage,
} from "./types";

export type { ClientAssistantMessageEvent } from "./agent-event-wire";

export interface StreamingState {
  isStreaming: boolean;
  streamingMessage: AssistantMessage | null;
  /** Authoritative live turn metrics pushed by the ACP runtime from its SQLite step DB. */
  liveTurnMetrics?: LiveTurnSpeedMetrics | null;
}

export type StreamAction =
  | { type: "start" }
  | { type: "resume" }
  | { type: "snapshot"; message: AgentMessage }
  | { type: "delta"; event: ClientAssistantMessageEvent }
  | { type: "turn_speed_metrics"; metrics: LiveTurnSpeedMetrics | null }
  | { type: "end" };

export const INITIAL_STREAMING_STATE: StreamingState = {
  isStreaming: false,
  streamingMessage: null,
  liveTurnMetrics: null,
};

const contentSlotsByMessage = new WeakMap<AssistantMessage, Map<number, AssistantContentBlock>>();

function sanitizeContentBlocks(raw: unknown): AssistantContentBlock[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((b): b is AssistantContentBlock => (
    Boolean(b) && typeof b === "object" && typeof (b as { type?: unknown }).type === "string"
  ));
}

function slotsForMessage(message: AssistantMessage): Map<number, AssistantContentBlock> {
  const existing = contentSlotsByMessage.get(message);
  if (existing) return existing;
  const map = new Map<number, AssistantContentBlock>();
  const raw = Array.isArray(message.content) ? message.content : [];
  for (let i = 0; i < raw.length; i += 1) {
    const block = raw[i];
    if (block && typeof block === "object" && typeof (block as { type?: unknown }).type === "string") {
      map.set(i, block);
    }
  }
  return map;
}

function updateContentBlock(
  state: StreamingState,
  contentIndex: number,
  update: (current: AssistantContentBlock | undefined) => AssistantContentBlock | null,
  stampFirstToken = false,
): StreamingState {
  const message = state.streamingMessage;
  if (!message || !Number.isInteger(contentIndex) || contentIndex < 0) return state;

  const prevSlots = slotsForMessage(message);
  const nextBlock = update(prevSlots.get(contentIndex));
  if (!nextBlock) return state;

  // Keep slot indexing in a side map so out-of-order contentIndex updates never
  // create sparse `undefined` holes in `streamingMessage.content`.
  const nextSlots = new Map(prevSlots);
  nextSlots.set(contentIndex, nextBlock);
  const content = [...nextSlots.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, block]) => block);
  const stampedAt = Date.now();
  const firstTokenAt = message.firstTokenAt === undefined && stampFirstToken ? stampedAt : message.firstTokenAt;
  const lastTokenAt = stampFirstToken ? stampedAt : message.lastTokenAt;
  const nextMessage: AssistantMessage = {
    ...message,
    content,
    ...(firstTokenAt !== undefined ? { firstTokenAt } : {}),
    ...(lastTokenAt !== undefined ? { lastTokenAt } : {}),
  };
  contentSlotsByMessage.set(nextMessage, nextSlots);
  return {
    isStreaming: true,
    streamingMessage: nextMessage,
  };
}

function applyDelta(
  state: StreamingState,
  event: ClientAssistantMessageEvent,
): StreamingState {
  switch (event.type) {
    case "text_start":
      // pi-ai documents `partial` as a shared live response-so-far helper, not
      // an event-time snapshot, and blocks as empty at their `*_start` and
      // grown only by `*_delta` until the authoritative `*_end`. By the time
      // this start is consumed the helper may already carry the block's first
      // delta, so a start must reset the block instead of keeping snapshot
      // text: otherwise that chunk renders twice until `text_end` arrives.
      return updateContentBlock(state, event.contentIndex, () => ({ type: "text", text: "" }));
    case "text_delta":
      return updateContentBlock(state, event.contentIndex, (current) => (
        current?.type === "text"
          ? { ...current, text: current.text + event.delta }
          : null
      ), Boolean(event.delta));
    case "text_end":
      return updateContentBlock(state, event.contentIndex, (current) => ({
        ...(current?.type === "text" ? current : {}),
        type: "text",
        text: event.content,
      }));
    case "thinking_start":
      // Same snapshot leak as text_start: reset, or the first thinking chunk
      // renders twice until `thinking_end` replaces the block.
      return updateContentBlock(state, event.contentIndex, () => ({ type: "thinking", thinking: "" }));
    case "thinking_delta":
      return updateContentBlock(state, event.contentIndex, (current) => (
        current?.type === "thinking"
          ? { ...current, thinking: current.thinking + event.delta }
          : null
      ), Boolean(event.delta));
    case "thinking_end":
      return updateContentBlock(state, event.contentIndex, (current) => ({
        ...(current?.type === "thinking" ? current : {}),
        type: "thinking",
        thinking: event.content,
      }));
    case "toolcall_start":
      return updateContentBlock(state, event.contentIndex, (current) => {
        if (current?.type === "toolCall") {
          return {
            ...current,
            toolCallId: event.id ?? current.toolCallId,
            toolName: event.toolName ?? current.toolName,
            // Same snapshot leak as text_start: the deltas rebuild rawInput.
            rawInput: "",
          };
        }
        if (typeof event.toolName !== "string") return null;
        return {
          type: "toolCall",
          toolCallId: event.id ?? "",
          toolName: event.toolName,
          input: {},
          rawInput: "",
        };
      });
    case "toolcall_delta":
      return updateContentBlock(state, event.contentIndex, (current) => (
        current?.type === "toolCall"
          ? {
            ...current,
            toolCallId: event.id || current.toolCallId,
            toolName: event.toolName || current.toolName,
            rawInput: (current.rawInput ?? "") + event.delta,
          }
          : null
      ), Boolean(event.delta));
    case "toolcall_end":
      return updateContentBlock(state, event.contentIndex, () => ({
        type: "toolCall",
        toolCallId: event.toolCall.id,
        toolName: event.toolCall.name,
        input: event.toolCall.arguments,
      }));
    default:
      return state;
  }
}

export function streamReducer(
  state: StreamingState,
  action: StreamAction,
): StreamingState {
  switch (action.type) {
    case "start":
      return { isStreaming: true, streamingMessage: null, liveTurnMetrics: null };
    case "resume":
      return { ...state, isStreaming: true };
    case "snapshot": {
      const message = normalizeStreamingToolCalls(action.message);
      if (message.role !== "assistant") return state;
      const sanitized: AssistantMessage = {
        ...message,
        content: sanitizeContentBlocks(message.content),
        ...(message.lastTokenAt === undefined && Array.isArray(message.content) && message.content.length > 0
          ? { lastTokenAt: Date.now() }
          : {}),
      };
      return { ...state, isStreaming: true, streamingMessage: sanitized };
    }
    case "delta":
      return applyDelta(state, action.event);
    case "turn_speed_metrics":
      return { ...state, liveTurnMetrics: action.metrics };
    case "end":
      // Keep live turn metrics across step boundaries: they are turn-scoped and
      // reset explicitly by the runtime (turn_speed_metrics with null / start).
      return state.liveTurnMetrics == null
        ? INITIAL_STREAMING_STATE
        : { ...INITIAL_STREAMING_STATE, liveTurnMetrics: state.liveTurnMetrics };
    default:
      return state;
  }
}
