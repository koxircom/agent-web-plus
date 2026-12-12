import { isEnhancementPluginEnabled } from "./enhancement-chat-bridge";
import type { AgentMessage, AssistantMessage, ToolCallContent, UserMessage } from "./types";

const EVENT = "pi:native-model-speed-change";
const MIN_STEP_DURATION_MS = 100;
const MIN_LIVE_STEP_DURATION_MS = 200;
const CJK_PATTERN = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}\uac00-\ud7af]/u;

export interface ModelSpeedMetric {
  tps: number;
  output: number;
  durationMs: number;
  stepCount: number;
  live?: boolean;
  estimated?: boolean;
}

type NativeHistorySpeedWindow = { __PI_ENH_NATIVE_HISTORY_SPEED__?: number };
/** Legacy renderers may still calculate their own history metrics on old pages. */
export function installNativeHistorySpeedFlag(win: NativeHistorySpeedWindow | null): void {
  if (win) win.__PI_ENH_NATIVE_HISTORY_SPEED__ = 1;
}
if (typeof window !== "undefined") installNativeHistorySpeedFlag(window as unknown as NativeHistorySpeedWindow);

/** The preference retains the existing enhancement setting as its sole owner. */
export function subscribeNativeModelSpeed(change: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(EVENT, change);
  window.addEventListener("storage", change);
  return () => { window.removeEventListener(EVENT, change); window.removeEventListener("storage", change); };
}
export function nativeModelSpeedEnabled(): boolean {
  return typeof window !== "undefined" && isEnhancementPluginEnabled("model-generation-speed");
}
export function serverModelSpeedEnabled(): false { return false; }

function parseTime(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : 0;
  if (typeof value !== "string" || !value) return 0;
  const time = Date.parse(value);
  return Number.isFinite(time) && time > 0 ? time : 0;
}

function estimateTextTokens(text: string): number {
  let cjk = 0;
  let rest = 0;
  for (const ch of text) {
    if (CJK_PATTERN.test(ch)) cjk++;
    else rest++;
  }
  return cjk + rest / 4;
}

export function estimateStreamingAssistantTokens(message: AssistantMessage | null | undefined): number {
  if (!message || !Array.isArray(message.content)) return 0;
  let total = 0;
  for (const block of message.content) {
    if (!block) continue;
    if (block.type === "text") total += estimateTextTokens(block.text);
    else if (block.type === "thinking") total += estimateTextTokens(block.thinking);
    else if (block.type === "toolCall") {
      if (typeof block.rawInput === "string") total += estimateTextTokens(block.rawInput);
      else if (block.input && typeof block.input === "object") {
        try { total += estimateTextTokens(JSON.stringify(block.input)); } catch {}
      }
    }
  }
  return Math.round(total);
}

/** Use only persisted output and completion time for one assistant step. */
export function completedStepSpeedDetails(message: AssistantMessage): { tps: number; output: number; durationMs: number } | null {
  const output = Number(message.usage?.output);
  const start = parseTime(message.timestamp);
  const end = parseTime(message.completedAt);
  const durationMs = end - start;
  if (!Number.isFinite(output) || output <= 0 || start <= 0 || end <= 0 || durationMs < MIN_STEP_DURATION_MS) return null;
  const tps = output / (durationMs / 1000);
  return Number.isFinite(tps) && tps > 0 ? { tps, output, durationMs } : null;
}

/** Use only persisted output and completion time for the same assistant entry. */
export function completedModelSpeed(message: AssistantMessage): { tps: number; output: number } | null {
  const detail = completedStepSpeedDetails(message);
  return detail ? { tps: detail.tps, output: detail.output } : null;
}

export function completedModelSpeedMetric(message: AssistantMessage): ModelSpeedMetric | null {
  const detail = completedStepSpeedDetails(message);
  return detail
    ? { tps: detail.tps, output: detail.output, durationMs: detail.durationMs, stepCount: 1, live: false }
    : null;
}

function getUserMessageText(message: UserMessage): string {
  return typeof message.content === "string"
    ? message.content
    : Array.isArray(message.content)
      ? message.content.map((item) => (item.type === "text" ? item.text : "")).join(" ").trim()
      : "";
}

function isResumeUserMessage(value: string): boolean {
  const t = value.trim();
  return /^(继续|接着做|接着写|接着干|请继续|继续吧|接着完成|继续上面的任务|继续上面|好|继续推进|continue|go on|resume)$/i.test(t)
    || (/^继续|^接着/i.test(t) && t.length <= 25);
}

function isTerminalAssistant(message: AssistantMessage): boolean {
  if (message.stopReason && message.stopReason !== "toolUse") return true;
  if (!Array.isArray(message.content)) return !message.stopReason;
  const calls = message.content.filter((block): block is ToolCallContent => Boolean(block) && block.type === "toolCall");
  return message.content.length > 0 && (
    !calls.some((block) => block.toolName !== "select_quick_action" && block.toolName !== "ask_user")
    || calls.some((block) => block.toolName === "select_quick_action" || block.toolName === "ask_user")
  );
}

function aggregateCompletedStepsSpeed(steps: readonly AssistantMessage[]): { output: number; durationMs: number; stepCount: number } {
  let output = 0;
  let durationMs = 0;
  let stepCount = 0;
  for (const step of steps) {
    if (step.retryAttempt) continue;
    const detail = completedStepSpeedDetails(step);
    if (!detail) continue;
    output += detail.output;
    durationMs += detail.durationMs;
    stepCount += 1;
  }
  return { output, durationMs, stepCount };
}

type SpeedTurnGroup = {
  partial: boolean;
  lastUserIndex: number;
  latestAssistant: AssistantMessage | null;
  latestEntryId: string | null;
  terminalAssistant: AssistantMessage | null;
  terminalEntryId: string | null;
  aborted: AssistantMessage | null;
  hasTerminal: boolean;
  steps: AssistantMessage[];
};

function collectSpeedTurnGroups(
  messages: readonly AgentMessage[],
  entryIds?: readonly (string | null | undefined)[],
  hasEarlier?: boolean,
): { groups: SpeedTurnGroup[]; orphanSteps: AssistantMessage[]; lastUserIndex: number } {
  const groups: SpeedTurnGroup[] = [];
  const orphanSteps: AssistantMessage[] = [];
  let current: SpeedTurnGroup | null = null;
  let firstGroup = true;
  let lastUserIndex = -1;

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    const id = entryIds && typeof entryIds[index] === "string" && entryIds[index] ? entryIds[index]! : null;
    if (message.role === "user") {
      lastUserIndex = index;
      const msgTime = parseTime(message.timestamp);
      const lastTime = parseTime(current?.latestAssistant?.timestamp);
      const longGap = lastTime > 0 && msgTime > lastTime && msgTime - lastTime > 45_000;
      const steering = current && !current.hasTerminal && !current.aborted && !longGap;
      const resume = current && current.aborted && (isResumeUserMessage(getUserMessageText(message)) || !current.hasTerminal);
      if (steering || resume) {
        if (current) {
          current.lastUserIndex = index;
          if (resume) {
            current.aborted = null;
            current.terminalAssistant = null;
            current.terminalEntryId = null;
            current.hasTerminal = false;
          }
        }
      } else {
        current = {
          partial: Boolean(hasEarlier && firstGroup),
          lastUserIndex: index,
          latestAssistant: null,
          latestEntryId: null,
          terminalAssistant: null,
          terminalEntryId: null,
          aborted: null,
          hasTerminal: false,
          steps: [],
        };
        groups.push(current);
        firstGroup = false;
      }
    } else if (message.role === "assistant") {
      if (current) {
        current.latestAssistant = message;
        current.latestEntryId = id;
        current.steps.push(message);
        if (!message.retryAttempt && (message.stopReason === "aborted" || message.stopReason === "error")) {
          current.aborted = message;
        } else if (!message.retryAttempt && isTerminalAssistant(message)) {
          current.terminalAssistant = message;
          current.terminalEntryId = id;
          current.hasTerminal = true;
          current.aborted = null;
        }
      } else {
        orphanSteps.push(message);
      }
    }
  }
  return { groups, orphanSteps, lastUserIndex };
}

/**
 * Compute turn-level duration-weighted average output speed:
 * (sum of valid step output tokens) / (sum of valid step model generation durations),
 * excluding tool execution and idle/pause intervals between assistant steps.
 */
export function buildNativeTurnSpeeds(
  messages: readonly AgentMessage[],
  entryIds: readonly (string | null | undefined)[],
  options: { hasEarlier?: boolean; isRunning?: boolean } = {},
): Map<string, ModelSpeedMetric> {
  const output = new Map<string, ModelSpeedMetric>();
  const idCounts = new Map<string, number>();
  for (const id of entryIds) {
    if (typeof id === "string" && id) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }

  const { groups, lastUserIndex } = collectSpeedTurnGroups(messages, entryIds, options.hasEarlier);
  for (const group of groups) {
    if (group.partial || (options.isRunning && group.lastUserIndex === lastUserIndex)) continue;
    const target = group.terminalAssistant ?? group.latestAssistant;
    const targetId = group.terminalAssistant ? group.terminalEntryId : group.latestEntryId;
    if (!target || !targetId || idCounts.get(targetId) !== 1) continue;
    const agg = aggregateCompletedStepsSpeed(group.steps);
    if (agg.output <= 0 || agg.durationMs < MIN_STEP_DURATION_MS || agg.stepCount === 0) continue;
    const tps = agg.output / (agg.durationMs / 1000);
    if (!Number.isFinite(tps) || tps <= 0) continue;
    output.set(targetId, {
      tps,
      output: agg.output,
      durationMs: agg.durationMs,
      stepCount: agg.stepCount,
      live: false,
    });
  }
  return output;
}

/**
 * Compute real-time cumulative weighted speed for the currently running turn:
 * combines completed model steps in the active turn with the currently streaming
 * assistant step, while holding steady across tool execution gaps.
 */
export function buildActiveTurnLiveSpeed(
  messages: readonly AgentMessage[],
  streamingMessage: AssistantMessage | null | undefined,
  options: { now?: number; streamingStartedAt?: number; isRunning?: boolean } = {},
): ModelSpeedMetric | null {
  const activeStreaming = streamingMessage && streamingMessage.role === "assistant" ? streamingMessage : null;
  if (!options.isRunning && !activeStreaming) return null;

  const { groups, orphanSteps } = collectSpeedTurnGroups(messages);
  const activeSteps = groups.length > 0 ? groups[groups.length - 1].steps : orphanSteps;
  const completed = aggregateCompletedStepsSpeed(activeSteps);
  let totalOutput = completed.output;
  let totalDurationMs = completed.durationMs;
  let stepCount = completed.stepCount;
  let estimated = false;

  if (activeStreaming && !activeSteps.includes(activeStreaming) && !activeStreaming.retryAttempt) {
    const now = typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now();
    const providerOutput = Number(activeStreaming.usage?.output);
    const hasProviderOutput = Number.isFinite(providerOutput) && providerOutput > 0;
    const activeOutput = hasProviderOutput ? providerOutput : estimateStreamingAssistantTokens(activeStreaming);
    const msgStart = parseTime(activeStreaming.timestamp);
    const fallbackStart = typeof options.streamingStartedAt === "number" && Number.isFinite(options.streamingStartedAt) && options.streamingStartedAt > 0
      ? options.streamingStartedAt
      : 0;
    const activeStart = msgStart > 0 && msgStart <= now
      ? msgStart
      : (fallbackStart > 0 && fallbackStart <= now ? fallbackStart : 0);
    const activeDurationMs = activeStart > 0 ? now - activeStart : 0;

    if (activeOutput > 0 && activeDurationMs >= MIN_LIVE_STEP_DURATION_MS) {
      totalOutput += activeOutput;
      totalDurationMs += activeDurationMs;
      stepCount += 1;
      if (!hasProviderOutput) estimated = true;
    }
  }

  if (totalOutput <= 0 || totalDurationMs < MIN_STEP_DURATION_MS || stepCount === 0) return null;
  const tps = totalOutput / (totalDurationMs / 1000);
  if (!Number.isFinite(tps) || tps <= 0) return null;

  return {
    tps,
    output: totalOutput,
    durationMs: totalDurationMs,
    stepCount,
    live: true,
    ...(estimated ? { estimated: true } : {}),
  };
}

export function modelSpeedColor(tps: number): string {
  if (tps >= 50) return "#0369a1";
  if (tps >= 30) return "#3f6212";
  if (tps >= 15) return "#92400e";
  return "#be123c";
}
