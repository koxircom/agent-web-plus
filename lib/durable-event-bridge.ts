import type {
  DurableConversationStateResponse,
  DurableConversationStreamView,
  DurableEntryRecord,
  DurableLiveState,
  DurableNestedToolSlot,
  DurableRunFailure,
  DurableSeedEntry,
  DurableToolSlot,
  DurableWorkerClient,
  DurableWorkerEventSubscription,
} from "./durable-worker-client.ts";

export const AWP_DURABLE_SYNC_CUSTOM_TYPE = "awp-durable-sync" as const;

export interface AwpDurableSyncData {
  conversationId: number;
  lastMirroredEntryId: number;
  lastSeededEntryId: string | null;
}

export interface DurableSessionEntryLike {
  type: string;
  id: string;
  customType?: string;
  data?: unknown;
  message?: {
    role?: string;
    timestamp?: number;
    toolCallId?: string;
    content?: unknown;
  };
}

export interface DurableBridgeSessionManagerLike {
  getEntries(): DurableSessionEntryLike[];
  getBranch(): DurableSessionEntryLike[];
  appendMessage(message: unknown): string;
  appendCustomEntry(customType: string, data?: unknown): string;
}

export interface DurableEventBridgeOptions {
  sessionId: string;
  sessionManager: DurableBridgeSessionManagerLike;
  emit: (event: Record<string, unknown>) => void;
  onAgentMessageAppended?: (message: Record<string, unknown>, awpEntryId: string) => void;
  onActiveStateChange?: (active: boolean) => void;
  onSyncUpdated?: (sync: AwpDurableSyncData) => void;
  conversationId?: number;
  lastMirroredEntryId?: number;
  lastSeededEntryId?: string | null;
}

interface StreamBlockTracker {
  type: "thinking" | "text" | "toolCall";
  thinking?: string;
  text?: string;
  id?: string;
  name?: string;
  argsJson?: string;
  closed: boolean;
}

interface AssistantStreamTracker {
  blocks: StreamBlockTracker[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readLatestDurableSync(
  sessionManager: Pick<DurableBridgeSessionManagerLike, "getBranch" | "getEntries">,
): AwpDurableSyncData | null {
  const branch = sessionManager.getBranch?.() ?? sessionManager.getEntries?.() ?? [];
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const entry = branch[i];
    if (entry?.type !== "custom" || entry.customType !== AWP_DURABLE_SYNC_CUSTOM_TYPE) continue;
    const data = entry.data;
    if (!isObject(data)) continue;
    const conversationId =
      typeof data.conversationId === "number" && Number.isFinite(data.conversationId)
        ? data.conversationId
        : 0;
    const lastMirroredEntryId =
      typeof data.lastMirroredEntryId === "number" && Number.isFinite(data.lastMirroredEntryId)
        ? data.lastMirroredEntryId
        : 0;
    const lastSeededEntryId =
      typeof data.lastSeededEntryId === "string" && data.lastSeededEntryId.trim()
        ? data.lastSeededEntryId.trim()
        : null;
    if (conversationId > 0 || lastMirroredEntryId > 0 || lastSeededEntryId !== null) {
      return { conversationId, lastMirroredEntryId, lastSeededEntryId };
    }
  }
  return null;
}

export function recordDurableSyncCheckpoint(
  sessionManager: Pick<DurableBridgeSessionManagerLike, "appendCustomEntry">,
  sync: AwpDurableSyncData,
): string {
  return sessionManager.appendCustomEntry(AWP_DURABLE_SYNC_CUSTOM_TYPE, {
    conversationId: sync.conversationId,
    lastMirroredEntryId: sync.lastMirroredEntryId,
    lastSeededEntryId: sync.lastSeededEntryId,
  });
}

export function collectUnseededEntries(
  sessionManager: Pick<DurableBridgeSessionManagerLike, "getBranch" | "getEntries">,
  watermarkOverride?: string | null,
): { seedEntries: DurableSeedEntry[]; seedWatermarkId?: string } {
  const branch = sessionManager.getBranch?.() ?? sessionManager.getEntries?.() ?? [];
  const watermark =
    watermarkOverride !== undefined
      ? watermarkOverride
      : (readLatestDurableSync(sessionManager)?.lastSeededEntryId ?? null);

  let startIndex = 0;
  if (watermark) {
    const foundIdx = branch.findIndex((entry) => entry.id === watermark);
    if (foundIdx >= 0) {
      startIndex = foundIdx + 1;
    }
  }

  const seedEntries: DurableSeedEntry[] = [];
  for (let i = startIndex; i < branch.length; i += 1) {
    const entry = branch[i];
    if (entry?.type !== "message" || !isObject(entry.message)) continue;
    const role = entry.message.role;
    if (role !== "user" && role !== "assistant" && role !== "toolResult") continue;
    seedEntries.push({
      entryId: entry.id,
      role,
      message: entry.message,
    });
  }

  const seedWatermarkId = seedEntries.at(-1)?.entryId;
  return {
    seedEntries,
    ...(seedWatermarkId ? { seedWatermarkId } : {}),
  };
}

function messagesEquivalent(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (a.role !== b.role) return false;
  if (typeof a.timestamp === "number" && typeof b.timestamp === "number" && a.timestamp !== b.timestamp) {
    return false;
  }
  if (a.role === "toolResult") {
    return a.toolCallId === b.toolCallId && JSON.stringify(a.content ?? null) === JSON.stringify(b.content ?? null);
  }
  if (a.role === "assistant") {
    return JSON.stringify(a.content ?? null) === JSON.stringify(b.content ?? null);
  }
  return false;
}

function buildPartialToolResult(slot: DurableToolSlot): Record<string, unknown> {
  return {
    content: typeof slot.output === "string" && slot.output.length > 0
      ? [{ type: "text", text: slot.output }]
      : [],
    ...(slot.details !== undefined ? { details: slot.details } : {}),
  };
}

export class DurableEventBridge {
  private readonly sessionId: string;
  private readonly sessionManager: DurableBridgeSessionManagerLike;
  private readonly emit: (event: Record<string, unknown>) => void;
  private readonly onAgentMessageAppended?: (message: Record<string, unknown>, awpEntryId: string) => void;
  private readonly onActiveStateChange?: (active: boolean) => void;
  private readonly onSyncUpdated?: (sync: AwpDurableSyncData) => void;

  private conversationId: number;
  private lastMirroredEntryId: number;
  private lastSeededEntryId: string | null;
  private lastStreamEntryId: number;

  private hasReceivedView = false;
  private active = false;
  private turnOpen = false;
  private assistantStream: AssistantStreamTracker | null = null;
  private lastRetryError: string | null = null;
  private lastRunFailureKey: string | null = null;
  private mirroredMessagesThisRun: Record<string, unknown>[] = [];
  private currentTurnToolResults: Record<string, unknown>[] = [];

  private readonly knownToolCallArgs = new Map<string, Record<string, unknown>>();
  private readonly startedTools = new Set<string>();
  private readonly toolUpdateSignature = new Map<string, string>();
  private readonly endedTools = new Set<string>();
  private readonly startedNestedTools = new Set<string>();
  private readonly endedNestedTools = new Set<string>();

  private subscription: DurableWorkerEventSubscription | null = null;
  private closed = false;

  constructor(options: DurableEventBridgeOptions) {
    this.sessionId = options.sessionId;
    this.sessionManager = options.sessionManager;
    this.emit = options.emit;
    this.onAgentMessageAppended = options.onAgentMessageAppended;
    this.onActiveStateChange = options.onActiveStateChange;
    this.onSyncUpdated = options.onSyncUpdated;

    const latestSync = readLatestDurableSync(options.sessionManager);
    this.conversationId = options.conversationId ?? latestSync?.conversationId ?? 0;
    this.lastMirroredEntryId = Math.max(
      options.lastMirroredEntryId ?? 0,
      latestSync?.lastMirroredEntryId ?? 0,
    );
    this.lastSeededEntryId =
      options.lastSeededEntryId !== undefined
        ? options.lastSeededEntryId
        : (latestSync?.lastSeededEntryId ?? null);
    this.lastStreamEntryId = this.lastMirroredEntryId;
  }

  getConversationId(): number {
    return this.conversationId;
  }

  getLastMirroredEntryId(): number {
    return this.lastMirroredEntryId;
  }

  getLastSeededEntryId(): string | null {
    return this.lastSeededEntryId;
  }

  /**
   * Advances the mirror/stream baseline past entries seeded from AWP `.jsonl`
   * so Sidecar does not mirror pre-existing historical turns back into `.jsonl`.
   */
  advanceMirroredBaseline(baselineEntryId: number, conversationId?: number): void {
    if (typeof conversationId === "number" && conversationId > 0) {
      this.conversationId = conversationId;
    }
    if (Number.isFinite(baselineEntryId) && baselineEntryId > this.lastMirroredEntryId) {
      this.lastMirroredEntryId = baselineEntryId;
    }
    if (Number.isFinite(baselineEntryId) && baselineEntryId > this.lastStreamEntryId) {
      this.lastStreamEntryId = baselineEntryId;
    }
  }

  setLastSeededEntryId(entryId: string | null, conversationId?: number): void {
    if (typeof conversationId === "number" && conversationId > 0) {
      this.conversationId = conversationId;
    }
    this.lastSeededEntryId = entryId;
    const sync: AwpDurableSyncData = {
      conversationId: this.conversationId,
      lastMirroredEntryId: this.lastMirroredEntryId,
      lastSeededEntryId: this.lastSeededEntryId,
    };
    recordDurableSyncCheckpoint(this.sessionManager, sync);
    this.onSyncUpdated?.(sync);
  }

  isRunActive(): boolean {
    return this.active;
  }

  close(): void {
    this.closed = true;
    if (this.subscription) {
      try {
        this.subscription.close();
      } catch {
        // Ignore close errors.
      }
      this.subscription = null;
    }
  }

  /**
   * Silently backfills any committed Sidecar entries (`id > lastMirroredEntryId`)
   * into the AWP JSONL session without firing live streaming UI events.
   * Used on startup / session reopen before attaching a live stream if still active.
   */
  reconcileBackfill(state: DurableConversationStateResponse): void {
    if (!state.exists) return;
    if (typeof state.conversationId === "number" && state.conversationId > 0) {
      this.conversationId = state.conversationId;
    }
    const entries = [...(state.entries ?? [])].sort((a, b) => a.id - b.id);
    for (const entry of entries) {
      if (entry.id <= this.lastMirroredEntryId) continue;
      this.lastStreamEntryId = Math.max(this.lastStreamEntryId, entry.id);
      const msg = entry.model?.[0];
      if (!isObject(msg)) continue;
      if (entry.kind === "pi.assistant" || msg.role === "assistant" || entry.kind === "pi.tool-result" || msg.role === "toolResult") {
        this.mirrorEntryIdempotent(entry.id, msg);
      }
    }
    if (typeof state.latestEntryId === "number" && state.latestEntryId > this.lastStreamEntryId) {
      this.lastStreamEntryId = state.latestEntryId;
    }
  }

  async attachStream(
    client: Pick<DurableWorkerClient, "subscribeConversationStream">,
    options: { afterEntryId?: number; onEnd?: () => void; onError?: (err: Error) => void } = {},
  ): Promise<boolean> {
    if (this.closed) return false;
    if (this.subscription) {
      this.subscription.close();
      this.subscription = null;
    }
    const afterEntryId = options.afterEntryId ?? this.lastStreamEntryId;
    const sub = await client.subscribeConversationStream(
      this.sessionId,
      (view) => {
        if (!this.closed) {
          this.applyView(view);
        }
      },
      {
        afterEntryId,
        onError: (err) => {
          options.onError?.(err);
        },
        onEnd: () => {
          this.subscription = null;
          if (this.active && !this.closed) {
            this.forceSettleOnStreamClose(true);
          }
          options.onEnd?.();
        },
      },
    );
    if (!sub || this.closed) {
      sub?.close();
      return false;
    }
    this.subscription = sub;
    return true;
  }

  forceSettleOnStreamClose(aborted = false): void {
    if (!this.active) return;
    this.finalizeOpenAssistantStreamIfAny();
    this.closeTurn();
    this.active = false;
    this.emit({ type: "agent_end", messages: [...this.mirroredMessagesThisRun], willRetry: false });
    this.emit({ type: "agent_settled", aborted });
    this.emit({ type: "prompt_done" });
    this.resetRunTracking();
    this.onActiveStateChange?.(false);
  }

  applyView(view: DurableConversationStreamView | DurableConversationStateResponse): void {
    if (this.closed) return;
    if (typeof view.conversationId === "number" && view.conversationId > 0) {
      this.conversationId = view.conversationId;
    }

    const live: DurableLiveState = view.live ?? {};
    const nextActive = Boolean(view.active || live.run);
    const isFirstView = !this.hasReceivedView;
    this.hasReceivedView = true;

    const sortedEntries = [...(view.entries ?? [])].sort((a, b) => a.id - b.id);
    const unmirroredEntries = sortedEntries.filter((entry) => entry.id > this.lastMirroredEntryId);
    const unmirroredMirrorables = unmirroredEntries.filter((entry) => {
      const msg = entry.model?.[0];
      return (
        entry.kind === "pi.assistant"
        || entry.kind === "pi.tool-result"
        || (isObject(msg) && (msg.role === "assistant" || msg.role === "toolResult"))
      );
    });

    const failure = view.runFailure ?? live.runFailure ?? null;
    const failureKey = failure
      ? `${failure.taskId}:${failure.reason}:${failure.detail ?? ""}`
      : null;
    const hasNewFailure = Boolean(failureKey && failureKey !== this.lastRunFailureKey);

    // If the run completed faster than our first SSE frame, synthesize the full lifecycle
    // so the frontend transitions cleanly out of pending/streaming state.
    const fastCompletedOnFirstView =
      isFirstView
      && !nextActive
      && (unmirroredMirrorables.length > 0 || hasNewFailure);

    if ((!this.active && nextActive) || fastCompletedOnFirstView) {
      this.active = true;
      this.onActiveStateChange?.(true);
      this.emit({ type: "agent_start" });
      this.openTurn();
    }

    // Track tool-call arguments from any newly visible assistant entries first
    // so live.tools starts can include args.
    for (const entry of unmirroredEntries) {
      const msg = entry.model?.[0];
      if (isObject(msg) && msg.role === "assistant" && Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (isObject(block) && block.type === "toolCall" && typeof block.id === "string") {
            this.knownToolCallArgs.set(
              block.id,
              isObject(block.arguments) ? block.arguments : {},
            );
          }
        }
      }
    }

    // Process generation retry / streaming partial before committed entries if generation is active.
    const gen = live.generation;
    if (gen?.retry && gen.retry.error !== this.lastRetryError) {
      this.finalizeOpenAssistantStreamIfAny();
      this.lastRetryError = gen.retry.error;
      this.emit({
        type: "auto_retry_start",
        attempt: gen.attempt,
        maxAttempts: 3,
        delayMs: Math.max(0, gen.retry.at - Date.now()),
        errorMessage: gen.retry.error,
      });
    } else if (!gen?.retry && this.lastRetryError !== null) {
      this.lastRetryError = null;
      this.emit({
        type: "auto_retry_end",
        success: true,
        attempt: gen?.attempt ?? 1,
      });
    }

    // Process committed entries in order.
    for (const entry of unmirroredEntries) {
      this.lastStreamEntryId = Math.max(this.lastStreamEntryId, entry.id);
      const msg = entry.model?.[0];
      if (!isObject(msg)) continue;

      if (entry.kind === "pi.assistant" || msg.role === "assistant") {
        this.openTurn();
        if (!this.assistantStream) {
          this.emit({ type: "message_start", message: { ...msg, content: [] } });
          this.assistantStream = { blocks: [] };
        }
        this.finalizeAssistantStream(msg);
        const awpEntryId = this.mirrorEntryIdempotent(entry.id, msg);
        this.mirroredMessagesThisRun.push(msg);
        this.emit({
          type: "message_end",
          message: msg,
          ...(awpEntryId ? { entryId: awpEntryId } : {}),
        });
        this.assistantStream = null;
      } else if (entry.kind === "pi.tool-result" || msg.role === "toolResult") {
        this.openTurn();
        const toolCallId = typeof msg.toolCallId === "string" ? msg.toolCallId : "";
        const toolName = typeof msg.toolName === "string" ? msg.toolName : "tool";
        if (toolCallId && !this.startedTools.has(toolCallId)) {
          this.startedTools.add(toolCallId);
          this.emit({
            type: "tool_execution_start",
            toolCallId,
            toolName,
            args: this.knownToolCallArgs.get(toolCallId) ?? {},
          });
        }
        if (toolCallId && !this.endedTools.has(toolCallId)) {
          this.endedTools.add(toolCallId);
          this.emit({
            type: "tool_execution_end",
            toolCallId,
            toolName,
            result: msg,
            isError: Boolean(msg.isError),
          });
        }
        const awpEntryId = this.mirrorEntryIdempotent(entry.id, msg);
        this.mirroredMessagesThisRun.push(msg);
        this.currentTurnToolResults.push(msg);
        this.emit({ type: "message_start", message: msg });
        this.emit({
          type: "message_end",
          message: msg,
          ...(awpEntryId ? { entryId: awpEntryId } : {}),
        });
      }
    }

    // If generation is currently streaming a new partial assistant message (e.g. next turn after tools):
    if (gen?.message && isObject(gen.message) && gen.message.role === "assistant") {
      if (this.currentTurnToolResults.length > 0 && !this.assistantStream) {
        this.closeTurn();
        this.openTurn();
      }
      this.diffAssistantPartial(gen.message);
    }

    // Process live tool slots & nested tool slots.
    this.diffToolSlots(live.tools ?? []);
    this.diffNestedToolSlots(live.nestedTools ?? []);

    if (typeof view.latestEntryId === "number" && view.latestEntryId > this.lastStreamEntryId) {
      this.lastStreamEntryId = view.latestEntryId;
    }

    // Surface runFailure if newly observed and non-abort.
    if (hasNewFailure && failure && !nextActive) {
      this.lastRunFailureKey = failureKey;
      if (failure.reason !== "aborted" && failure.reason !== "nothing_to_answer") {
        this.emit({
          type: "prompt_error",
          errorMessage: failure.detail || failure.reason,
        });
      }
    }

    // Transition active -> idle when run ends (or on fastCompletedOnFirstView).
    if (this.active && !nextActive) {
      this.finalizeOpenAssistantStreamIfAny();
      this.closeTurn();
      this.active = false;
      this.emit({
        type: "agent_end",
        messages: [...this.mirroredMessagesThisRun],
        willRetry: false,
      });
      this.emit({
        type: "agent_settled",
        aborted: failure?.reason === "aborted",
      });
      this.emit({ type: "prompt_done" });
      this.resetRunTracking();
      this.onActiveStateChange?.(false);
    }
  }

  private openTurn(): void {
    if (this.turnOpen) return;
    this.turnOpen = true;
    this.currentTurnToolResults = [];
    this.emit({ type: "turn_start" });
  }

  private closeTurn(): void {
    if (!this.turnOpen) return;
    this.turnOpen = false;
    this.emit({
      type: "turn_end",
      toolResults: [...this.currentTurnToolResults],
    });
    this.currentTurnToolResults = [];
  }

  private resetRunTracking(): void {
    this.mirroredMessagesThisRun = [];
    this.currentTurnToolResults = [];
    this.assistantStream = null;
    this.lastRetryError = null;
    this.startedTools.clear();
    this.toolUpdateSignature.clear();
    this.endedTools.clear();
    this.startedNestedTools.clear();
    this.endedNestedTools.clear();
    this.knownToolCallArgs.clear();
  }

  private emitBlockEnd(index: number, block: StreamBlockTracker): void {
    if (block.closed) return;
    block.closed = true;
    if (block.type === "thinking") {
      this.emit({
        type: "message_update",
        assistantMessageEvent: {
          type: "thinking_end",
          contentIndex: index,
          content: block.thinking ?? "",
        },
      });
    } else if (block.type === "text") {
      this.emit({
        type: "message_update",
        assistantMessageEvent: {
          type: "text_end",
          contentIndex: index,
          content: block.text ?? "",
        },
      });
    } else if (block.type === "toolCall") {
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = block.argsJson ? (JSON.parse(block.argsJson) as Record<string, unknown>) : {};
      } catch {
        parsedArgs = {};
      }
      this.emit({
        type: "message_update",
        assistantMessageEvent: {
          type: "toolcall_end",
          contentIndex: index,
          toolCall: {
            type: "toolCall",
            id: block.id ?? "",
            name: block.name ?? "",
            arguments: parsedArgs,
          },
        },
      });
    }
  }

  private diffAssistantPartial(partialMsg: Record<string, unknown>): void {
    this.openTurn();
    if (!this.assistantStream) {
      this.emit({ type: "message_start", message: { ...partialMsg, content: [] } });
      this.assistantStream = { blocks: [] };
    }

    const content = Array.isArray(partialMsg.content) ? partialMsg.content : [];
    const blocks = this.assistantStream.blocks;

    for (let i = 0; i < content.length; i += 1) {
      const curr = content[i];
      if (!isObject(curr)) continue;
      const prev = blocks[i];

      if (!prev) {
        if (i > 0 && blocks[i - 1] && !blocks[i - 1].closed) {
          this.emitBlockEnd(i - 1, blocks[i - 1]);
        }
        if (curr.type === "thinking") {
          const thinking = typeof curr.thinking === "string" ? curr.thinking : "";
          this.emit({
            type: "message_update",
            assistantMessageEvent: { type: "thinking_start", contentIndex: i },
          });
          if (thinking) {
            this.emit({
              type: "message_update",
              assistantMessageEvent: { type: "thinking_delta", contentIndex: i, delta: thinking },
            });
          }
          blocks[i] = { type: "thinking", thinking, closed: false };
        } else if (curr.type === "text") {
          const text = typeof curr.text === "string" ? curr.text : "";
          this.emit({
            type: "message_update",
            assistantMessageEvent: { type: "text_start", contentIndex: i },
          });
          if (text) {
            this.emit({
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", contentIndex: i, delta: text },
            });
          }
          blocks[i] = { type: "text", text, closed: false };
        } else if (curr.type === "toolCall") {
          const id = typeof curr.id === "string" ? curr.id : "";
          const name = typeof curr.name === "string" ? curr.name : "";
          const args = isObject(curr.arguments) ? curr.arguments : {};
          if (id) this.knownToolCallArgs.set(id, args);
          const argsJson = JSON.stringify(args);
          this.emit({
            type: "message_update",
            assistantMessageEvent: { type: "toolcall_start", contentIndex: i, id, toolName: name },
          });
          if (argsJson && argsJson !== "{}") {
            this.emit({
              type: "message_update",
              assistantMessageEvent: {
                type: "toolcall_delta",
                contentIndex: i,
                id,
                toolName: name,
                delta: argsJson,
              },
            });
          }
          blocks[i] = { type: "toolCall", id, name, argsJson, closed: false };
        }
        continue;
      }

      if (curr.type === "thinking" && prev.type === "thinking") {
        const nextThinking = typeof curr.thinking === "string" ? curr.thinking : "";
        const prevThinking = prev.thinking ?? "";
        if (nextThinking !== prevThinking) {
          if (nextThinking.startsWith(prevThinking)) {
            this.emit({
              type: "message_update",
              assistantMessageEvent: {
                type: "thinking_delta",
                contentIndex: i,
                delta: nextThinking.slice(prevThinking.length),
              },
            });
          } else {
            this.emit({
              type: "message_update",
              assistantMessageEvent: { type: "thinking_start", contentIndex: i },
            });
            if (nextThinking) {
              this.emit({
                type: "message_update",
                assistantMessageEvent: { type: "thinking_delta", contentIndex: i, delta: nextThinking },
              });
            }
          }
          prev.thinking = nextThinking;
        }
      } else if (curr.type === "text" && prev.type === "text") {
        const nextText = typeof curr.text === "string" ? curr.text : "";
        const prevText = prev.text ?? "";
        if (nextText !== prevText) {
          if (nextText.startsWith(prevText)) {
            this.emit({
              type: "message_update",
              assistantMessageEvent: {
                type: "text_delta",
                contentIndex: i,
                delta: nextText.slice(prevText.length),
              },
            });
          } else {
            this.emit({
              type: "message_update",
              assistantMessageEvent: { type: "text_start", contentIndex: i },
            });
            if (nextText) {
              this.emit({
                type: "message_update",
                assistantMessageEvent: { type: "text_delta", contentIndex: i, delta: nextText },
              });
            }
          }
          prev.text = nextText;
        }
      } else if (curr.type === "toolCall" && prev.type === "toolCall") {
        const id = typeof curr.id === "string" ? curr.id : (prev.id ?? "");
        const name = typeof curr.name === "string" ? curr.name : (prev.name ?? "");
        const args = isObject(curr.arguments) ? curr.arguments : {};
        if (id) this.knownToolCallArgs.set(id, args);
        const nextJson = JSON.stringify(args);
        const prevJson = prev.argsJson ?? "";
        if (nextJson !== prevJson) {
          if (nextJson.startsWith(prevJson)) {
            this.emit({
              type: "message_update",
              assistantMessageEvent: {
                type: "toolcall_delta",
                contentIndex: i,
                id,
                toolName: name,
                delta: nextJson.slice(prevJson.length),
              },
            });
          } else {
            this.emit({
              type: "message_update",
              assistantMessageEvent: { type: "toolcall_start", contentIndex: i, id, toolName: name },
            });
            this.emit({
              type: "message_update",
              assistantMessageEvent: {
                type: "toolcall_delta",
                contentIndex: i,
                id,
                toolName: name,
                delta: nextJson,
              },
            });
          }
          prev.argsJson = nextJson;
        }
      }
    }
  }

  private finalizeAssistantStream(finalMsg: Record<string, unknown>): void {
    this.diffAssistantPartial(finalMsg);
    if (!this.assistantStream) return;
    for (let i = 0; i < this.assistantStream.blocks.length; i += 1) {
      const blk = this.assistantStream.blocks[i];
      if (blk && !blk.closed) {
        this.emitBlockEnd(i, blk);
      }
    }
  }

  private finalizeOpenAssistantStreamIfAny(): void {
    if (!this.assistantStream) return;
    for (let i = 0; i < this.assistantStream.blocks.length; i += 1) {
      const blk = this.assistantStream.blocks[i];
      if (blk && !blk.closed) {
        this.emitBlockEnd(i, blk);
      }
    }
    this.assistantStream = null;
  }

  private diffToolSlots(slots: DurableToolSlot[]): void {
    for (const slot of slots) {
      if (!slot.callId) continue;
      if (slot.status === "pending" && !this.startedTools.has(slot.callId)) continue;

      if (!this.startedTools.has(slot.callId)) {
        this.startedTools.add(slot.callId);
        this.emit({
          type: "tool_execution_start",
          toolCallId: slot.callId,
          toolName: slot.name,
          args: this.knownToolCallArgs.get(slot.callId) ?? {},
        });
      }

      if (slot.status !== "done") {
        const sig = JSON.stringify({
          status: slot.status,
          output: slot.output ?? "",
          details: slot.details ?? null,
        });
        if (this.toolUpdateSignature.get(slot.callId) !== sig) {
          this.toolUpdateSignature.set(slot.callId, sig);
          if (slot.output !== undefined || slot.details !== undefined) {
            this.emit({
              type: "tool_execution_update",
              toolCallId: slot.callId,
              toolName: slot.name,
              args: this.knownToolCallArgs.get(slot.callId) ?? {},
              partialResult: buildPartialToolResult(slot),
            });
          }
        }
      } else if (!this.endedTools.has(slot.callId)) {
        this.endedTools.add(slot.callId);
        this.emit({
          type: "tool_execution_end",
          toolCallId: slot.callId,
          toolName: slot.name,
          result: buildPartialToolResult(slot),
          isError: false,
        });
      }
    }
  }

  private diffNestedToolSlots(slots: DurableNestedToolSlot[]): void {
    for (const ns of slots) {
      if (!ns.callId || !ns.parentCallId) continue;
      if (ns.status !== "pending" && !this.startedNestedTools.has(ns.callId)) {
        this.startedNestedTools.add(ns.callId);
        this.emit({
          type: "tool_execution_start",
          toolCallId: ns.callId,
          toolName: ns.name,
          args: ns.arguments ?? {},
          parentToolCallId: ns.parentCallId,
        });
      }
      if ((ns.status === "done" || ns.summary) && !this.endedNestedTools.has(ns.callId)) {
        this.endedNestedTools.add(ns.callId);
        this.emit({
          type: "tool_execution_end",
          toolCallId: ns.callId,
          toolName: ns.name,
          isError: Boolean(ns.summary?.isError),
          parentToolCallId: ns.parentCallId,
        });
      }
    }
  }

  private mirrorEntryIdempotent(
    durableEntryId: number,
    message: Record<string, unknown>,
  ): string | null {
    if (durableEntryId <= this.lastMirroredEntryId) {
      return null;
    }

    // Belt-and-suspenders crash-window deduplication: if the message was already
    // appended to JSONL right after the latest awp-durable-sync marker before a
    // crash prevented writing the marker, reuse its entry ID without duplicating.
    const branch = this.sessionManager.getBranch?.() ?? this.sessionManager.getEntries?.() ?? [];
    let lastSyncIndex = -1;
    for (let i = branch.length - 1; i >= 0; i -= 1) {
      if (branch[i]?.type === "custom" && branch[i]?.customType === AWP_DURABLE_SYNC_CUSTOM_TYPE) {
        lastSyncIndex = i;
        break;
      }
    }
    let existingEntryId: string | null = null;
    for (let i = lastSyncIndex + 1; i < branch.length; i += 1) {
      const entry = branch[i];
      if (entry?.type === "message" && isObject(entry.message) && messagesEquivalent(entry.message, message)) {
        existingEntryId = entry.id;
        break;
      }
    }

    const awpEntryId = existingEntryId ?? this.sessionManager.appendMessage(message);
    if (!existingEntryId) {
      this.onAgentMessageAppended?.(message, awpEntryId);
    }

    this.lastMirroredEntryId = durableEntryId;
    this.lastSeededEntryId = awpEntryId;

    const syncData: AwpDurableSyncData = {
      conversationId: this.conversationId,
      lastMirroredEntryId: this.lastMirroredEntryId,
      lastSeededEntryId: this.lastSeededEntryId,
    };
    recordDurableSyncCheckpoint(this.sessionManager, syncData);
    this.onSyncUpdated?.(syncData);
    return awpEntryId;
  }
}
