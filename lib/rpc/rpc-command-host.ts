import type { DurableRunMode } from "../durable-run-journal";
import type { GuardedSidecarSubmitOutcome } from "../durable-command";
import type { collectUnseededEntries, DurableEventBridge } from "../durable-event-bridge";
import type { McpCommandCandidate } from "../mcp-command";
import type { McpHost } from "../mcp-host";
import type { AgentSessionLike, ExtensionUiContextLike } from "../pi-types";
import type { commitPromptDelivery } from "../prompt-delivery";
import type { snapshot as queueSnapshot } from "../queue-actions";
import type { TaskTiming } from "../task-timing";
import type { ExtensionUiResponse, ExtensionWidgetItem } from "../types";
import type { ResolvedWebUser } from "../web-users";
import type { ActiveCustomUi, AgentEvent, NextTurnSettings } from "./rpc-types";

export type QueueHandoffCandidateItem = ReturnType<typeof queueSnapshot>["followUp"][number] & {
  requestId: string | null;
};

export type QueueHandoffCandidatesSnapshot = Omit<ReturnType<typeof queueSnapshot>, "steering" | "followUp"> & {
  steering: QueueHandoffCandidateItem[];
  followUp: QueueHandoffCandidateItem[];
};

export interface DurableDispatchContext {
  cwd: string;
  model?: { provider: string; modelId: string };
  thinkingLevel?: string;
  instructions?: string;
  seedEntries: ReturnType<typeof collectUnseededEntries>["seedEntries"];
  seedWatermarkId?: string;
}

/**
 * Narrow, strictly-typed contract implemented by `AgentSessionWrapper` for
 * `executeRpcCommand()`. Replaces the previous `export type RpcCommandHost = any`
 * so compiler checks catch missing properties (such as `webUser`) and signature
 * drift between the wrapper and command handler.
 */
export interface RpcCommandHost {
  readonly inner: AgentSessionLike;
  readonly sessionId: string;
  readonly sessionFile: string;
  readonly cwd: string;
  readonly webUser: ResolvedWebUser | null;
  readonly exactSystemPrompt?: () => string;
  readonly mcpHost?: Pick<McpHost, "prepareForPrompt" | "dispose"> & Partial<Pick<McpHost, "debugSnapshot">>;

  // Lifecycle & scheduling state
  _alive: boolean;
  closing: boolean;
  forceShutdownOnIdle: boolean;
  sessionReplacement: "fork" | "clone" | null;
  activeMutatingCommands: number;
  lastCommandType: string | null;
  lastCommandAt: number | null;
  lastActivityAt: number;

  // Run / prompt / queue state
  pendingPromptCount: number;
  pendingNativePrompts: Set<Promise<void>>;
  activePromptRequestIds: Set<string>;
  startedPromptRequestId: string | null;
  promptReceiptMessages: WeakMap<object, string>;
  queuedDeliveries: Map<object, "steering" | "followUp">;
  promptStopEpoch: number;
  queuePausedByStop: boolean;
  agentRunNeedsCompletion: boolean;
  activePiRunId: string | null;
  currentTaskTiming: TaskTiming | null;
  nextTurnSettings: NextTurnSettings;
  backgroundCompacting: boolean;
  abortCleanupPromise: Promise<void> | null;
  mcpPromptWait: { controller: AbortController; done: Promise<void> } | null;

  // Durable sidecar state
  pendingDurableMode: DurableRunMode;
  durableBridge: DurableEventBridge | null;
  durableRunActive: boolean;

  // Extension UI / custom UI state
  pendingUiRequests: Map<string, AgentEvent>;
  activeCustomUis: Map<string, ActiveCustomUi>;
  extensionStatuses: Map<string, string>;
  extensionUiAbortController: AbortController;

  // Lifecycle & status queries
  isAlive(): boolean;
  isRunning(): boolean;
  isSessionRunningForReplacement(): boolean;
  getCurrentTaskTiming(): TaskTiming | null;
  getExtensionStatuses(): Array<{ key: string; text: string }>;
  getExtensionWidgets(): ExtensionWidgetItem[];
  clientQueuedMessages(): {
    steering: string[];
    followUp: string[];
    requestIds?: { steering: (string | null)[]; followUp: (string | null)[] };
  };

  // Eventing, idle timer & settings
  emit(event: AgentEvent): void;
  resetIdleTimer(): void;
  withFinalIdleReset<T>(operation: () => Promise<T>): Promise<T>;
  saveNextTurnSettings(settings: NextTurnSettings): void;
  applyNextTurnSettings(): Promise<void>;
  setThinkingLevel(level: string): void;
  applyOneTurnThinkingOverride(nextLevel: string): void;
  resetTurnResilienceCounters(): void;
  setActiveToolSelection(toolNames: string[], carry?: readonly string[]): void;
  rememberCwdWebCards(): void;
  syncProjectTrust(): void;
  persistBashOnlySession(): void;

  // Prompt admission, delivery & queue coordination
  acquirePromptAdmission(): Promise<() => void>;
  withQueueAdmission<T>(operation: () => T): Promise<T>;
  confirmPromptDelivery(requestId: string, evidence: Parameters<typeof commitPromptDelivery>[2]): void;
  failPromptDelivery(requestId: string, error: unknown): void;
  publishQueueUpdate(): void;
  mutatePromptQueue<T extends object>(
    action: () => T,
    recalling?: boolean,
    handoff?: { requestId: string; message: string; images: Array<{ data: string; mimeType: string }> },
  ): T & {
    cancelledPromptRequestIds: string[];
    recalledPromptRequestIds?: string[];
    handoffPromptRequestIds?: string[];
  };
  queueHandoffCandidates(): QueueHandoffCandidatesSnapshot;
  parkQueuedForHandoff(token: unknown, expectedRequestId: unknown): unknown;
  retainStoppedPrompt(command: Record<string, unknown>): { stopped: true; entryId: string };
  consumePromotedQueuedMessage?(token: string, expectedRequestId?: string): void;
  recallPendingPrompt(requestId: string): Promise<{
    version: 2;
    recalled: boolean;
    status: "recalled" | "not_found" | "already_loaded" | "running" | "uncertain";
    requestId: string;
    reason?: string;
    token?: string;
    kind?: "steering" | "followUp";
    text?: string;
    images?: Array<{ data: string; mimeType: string }>;
    clientAttemptId?: string;
  }>;
  notifyAgentRunCompleteIfIdle(): Promise<void>;

  // Session replacement, tree navigation & compaction
  withSessionReplacement<T>(replacement: "fork" | "clone", operation: () => Promise<T>): Promise<T>;
  shutdownAfterSessionReplacement(replacement: "fork" | "clone"): Promise<void>;
  navigateTreeKeepingToolSelection(targetId: string, options: { summarize?: boolean }): Promise<{ cancelled: boolean }>;
  abortBackgroundCompaction(timeoutMs?: number): Promise<void>;

  // Durable & local slash helpers
  getDurableDispatchContext(): DurableDispatchContext;
  attachDurableSidecarRun(params: {
    conversationId?: number;
    baselineEntryId?: number;
    prompt?: string;
    images?: Array<{ type: "image"; data: string; mimeType: string }>;
    requestId?: string;
    sidecarRequestId?: string;
    skipUserAppend?: boolean;
  }): Promise<void>;
  dispatchGuardedActiveSidecarTurn(params: {
    promptText: string;
    images?: Array<{ type: "image"; data: string; mimeType: string }>;
    requestId?: string;
    whenBusy: "steer" | "followUp";
  }): Promise<GuardedSidecarSubmitOutcome>;
  commitLocalSlashExchange(
    userText: string,
    replyText: string,
    requestId?: string,
    options?: {
      persistInTranscript?: boolean;
      images?: Array<{ type: "image"; data: string; mimeType: string }>;
    },
  ): void;

  // Extensions & custom UI
  shouldWaitForExtensions(type: string): boolean;
  waitForExtensionsBound(): Promise<void>;
  extensionCommandCandidates(): McpCommandCandidate[];
  createExtensionUiContext(): ExtensionUiContextLike;
  resetExtensionWidgetsForReload(): void;
  resolveExtensionUiResponse(response: ExtensionUiResponse): void;
  handleExtensionUiInput(id: string, data: string, render?: boolean): void;
  emitCustomUiRender(id: string, active: ActiveCustomUi): void;
  settleClaimedCustomUi(id: unknown, value: unknown): void;
}
