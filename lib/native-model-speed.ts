import { isEnhancementPluginEnabled } from "./enhancement-chat-bridge";
import type { AgentMessage, AssistantMessage, ToolCallContent, UserMessage } from "./types";

const EVENT = "pi:native-model-speed-change";
const MIN_STEP_DURATION_MS = 100;
const MIN_LIVE_STEP_DURATION_MS = 200;
/**
 * Minimum streaming decode window & token volume required before switching from
 * end-to-end step timing to pure decode speed (excluding TTFT). Prevents
 * single-chunk burst spikes (cf. LobeChat #7845 / Cherry Studio / Open WebUI).
 */
export const MIN_DECODE_DURATION_MS = 250;
export const MIN_DECODE_OUTPUT_TOKENS = 20;
/** Upper bound for calibrating char-estimated live tokens against real provider output. */
const MAX_LIVE_ESTIMATE_SCALE = 60;
const CJK_PATTERN = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}\uac00-\ud7af]/u;

/** Authoritative live turn metrics pushed by the ACP runtime from its SQLite step DB. */
export interface LiveTurnSpeedMetrics {
  outputTokens?: number;
  generationDurationMs?: number;
  decodeDurationMs?: number;
  decodeOutputTokens?: number;
  ttftMs?: number;
  generationStepCount?: number;
}

export interface ModelSpeedMetric {
  tps: number;
  output: number;
  durationMs: number;
  stepCount: number;
  live?: boolean;
  estimated?: boolean;
  /** "decode": pure token decode excluding TTFT; "e2e": includes TTFT, excludes tool waits. */
  mode?: "decode" | "e2e";
  /** Single-step TTFT or multi-step average TTFT (ms) for hover diagnostics. */
  ttftMs?: number;
  /** Companion end-to-end LLM speed (t/s) when headline badge shows pure decode speed. */
  e2eTps?: number;
  /** Full turn output tokens when decode subset filters out sub-threshold single-chunk bursts. */
  totalOutput?: number;
}

interface StepSpeedDetail {
  tps: number;
  output: number;
  totalOutput: number;
  durationMs: number;
  e2eDurationMs: number;
  stepCount: number;
  mode: "decode" | "e2e";
  ttftMs?: number;
  e2eTps?: number;
  authoritativeTurn?: boolean;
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

function parsePositiveMs(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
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

function hasGeneratedContent(message: AssistantMessage): boolean {
  if (!Array.isArray(message.content) || message.content.length === 0) return false;
  return message.content.some((block) => {
    if (!block) return false;
    if (block.type === "text") return block.text.trim().length > 0;
    if (block.type === "thinking") return block.thinking.trim().length > 0;
    return block.type === "toolCall" || block.type === "image";
  });
}

/**
 * Resolve speed details for a single assistant entry (or an engine-aggregated
 * terminal turn summary carrying authoritative `decodeDurationMs` / `generationDurationMs`).
 */
export function completedStepSpeedDetails(message: AssistantMessage): StepSpeedDetail | null {
  const output = Number(message.usage?.output);
  if (!Number.isFinite(output) || output <= 0) return null;

  const authDecodeMs = parsePositiveMs(message.decodeDurationMs);
  const authGenMs = parsePositiveMs(message.generationDurationMs);
  const authTtftMs = parsePositiveMs(message.ttftMs) || undefined;
  const authStepsRaw = Number(message.generationStepCount);
  const authStepCount = Number.isFinite(authStepsRaw) && authStepsRaw >= 1 ? Math.round(authStepsRaw) : 1;
  const authDecodeOutRaw = Number(message.decodeOutputTokens);
  const authDecodeOut = Number.isFinite(authDecodeOutRaw) && authDecodeOutRaw > 0 ? authDecodeOutRaw : output;

  // 1. Authoritative pure decode metrics (e.g. ACP SQLite per-step decode sum, excluding TTFT & bursts).
  if (authDecodeMs >= MIN_DECODE_DURATION_MS && authDecodeOut >= MIN_DECODE_OUTPUT_TOKENS) {
    const tps = authDecodeOut / (authDecodeMs / 1000);
    if (Number.isFinite(tps) && tps > 0) {
      const e2eDurationMs = authGenMs >= MIN_STEP_DURATION_MS ? authGenMs : authDecodeMs;
      const e2eTps = authGenMs >= MIN_STEP_DURATION_MS ? output / (authGenMs / 1000) : undefined;
      return {
        tps,
        output: authDecodeOut,
        totalOutput: output,
        durationMs: authDecodeMs,
        e2eDurationMs,
        stepCount: authStepCount,
        mode: "decode",
        ...(authTtftMs ? { ttftMs: authTtftMs } : {}),
        ...(e2eTps && Number.isFinite(e2eTps) && e2eTps > 0 ? { e2eTps } : {}),
        authoritativeTurn: true,
      };
    }
  }

  // 2. Authoritative E2E model generation duration (excludes tool execution; used when all steps were short bursts).
  if (authGenMs >= MIN_STEP_DURATION_MS) {
    const tps = output / (authGenMs / 1000);
    if (Number.isFinite(tps) && tps > 0) {
      return {
        tps,
        output,
        totalOutput: output,
        durationMs: authGenMs,
        e2eDurationMs: authGenMs,
        stepCount: authStepCount,
        mode: "e2e",
        ...(authTtftMs ? { ttftMs: authTtftMs } : {}),
        authoritativeTurn: true,
      };
    }
  }

  // 3. Standard per-step timestamps (`timestamp`, optional `firstTokenAt`, `completedAt`).
  const start = parseTime(message.timestamp);
  const end = parseTime(message.completedAt);
  const e2eDurationMs = end - start;
  if (start <= 0 || end <= 0 || e2eDurationMs < MIN_STEP_DURATION_MS) return null;

  const firstTokenAt = parseTime(message.firstTokenAt);
  if (firstTokenAt > start && end > firstTokenAt) {
    const ttftMs = firstTokenAt - start;
    const decodeMs = end - firstTokenAt;
    if (decodeMs >= MIN_DECODE_DURATION_MS && output >= MIN_DECODE_OUTPUT_TOKENS) {
      const tps = output / (decodeMs / 1000);
      const e2eTps = output / (e2eDurationMs / 1000);
      if (Number.isFinite(tps) && tps > 0) {
        return {
          tps,
          output,
          totalOutput: output,
          durationMs: decodeMs,
          e2eDurationMs,
          stepCount: 1,
          mode: "decode",
          ttftMs,
          ...(Number.isFinite(e2eTps) && e2eTps > 0 ? { e2eTps } : {}),
        };
      }
    }
    const e2eTps = output / (e2eDurationMs / 1000);
    return Number.isFinite(e2eTps) && e2eTps > 0
      ? { tps: e2eTps, output, totalOutput: output, durationMs: e2eDurationMs, e2eDurationMs, stepCount: 1, mode: "e2e", ttftMs }
      : null;
  }

  const tps = output / (e2eDurationMs / 1000);
  return Number.isFinite(tps) && tps > 0
    ? { tps, output, totalOutput: output, durationMs: e2eDurationMs, e2eDurationMs, stepCount: 1, mode: "e2e" }
    : null;
}

/** Use only persisted output and completion time for the same assistant entry. */
export function completedModelSpeed(message: AssistantMessage): { tps: number; output: number } | null {
  const detail = completedStepSpeedDetails(message);
  return detail ? { tps: detail.tps, output: detail.output } : null;
}

export function completedModelSpeedMetric(message: AssistantMessage): ModelSpeedMetric | null {
  const detail = completedStepSpeedDetails(message);
  if (!detail) return null;
  return {
    tps: detail.tps,
    output: detail.output,
    durationMs: detail.durationMs,
    stepCount: detail.stepCount,
    live: false,
    mode: detail.mode,
    ...(detail.ttftMs ? { ttftMs: detail.ttftMs } : {}),
    ...(detail.e2eTps ? { e2eTps: detail.e2eTps } : {}),
    ...(detail.totalOutput !== detail.output ? { totalOutput: detail.totalOutput } : {}),
  };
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

interface AggregatedSpeedResult {
  output: number;
  totalOutput: number;
  durationMs: number;
  e2eDurationMs: number;
  stepCount: number;
  mode: "decode" | "e2e";
  ttftMs?: number;
  e2eTps?: number;
}

function aggregateCompletedStepsSpeed(steps: readonly AssistantMessage[]): AggregatedSpeedResult {
  const empty: AggregatedSpeedResult = {
    output: 0,
    totalOutput: 0,
    durationMs: 0,
    e2eDurationMs: 0,
    stepCount: 0,
    mode: "e2e",
  };
  const nonRetrySteps = steps.filter((step) => !step.retryAttempt);
  if (nonRetrySteps.length === 0) return empty;

  const timedWithOutput: Array<{ step: AssistantMessage; detail: StepSpeedDetail }> = [];
  const timedZeroOutputDurations: number[] = [];
  let untimedZeroOutputCount = 0;

  for (const step of nonRetrySteps) {
    const providerOutput = Number(step.usage?.output);
    if (Number.isFinite(providerOutput) && providerOutput > 0) {
      const detail = completedStepSpeedDetails(step);
      if (detail) timedWithOutput.push({ step, detail });
      continue;
    }
    if (!hasGeneratedContent(step) || step.stopReason === "error" || step.stopReason === "aborted") {
      continue;
    }
    const start = parseTime(step.timestamp);
    const end = parseTime(step.completedAt);
    const dur = start > 0 && end > start ? end - start : 0;
    if (dur >= MIN_STEP_DURATION_MS) timedZeroOutputDurations.push(dur);
    else untimedZeroOutputCount += 1;
  }

  if (timedWithOutput.length === 0) return empty;

  // Authoritative turn-level summary attached by an engine (e.g. Antigravity ACP SQLite DB).
  if (timedWithOutput.length === 1 && timedWithOutput[0]!.detail.authoritativeTurn) {
    const d = timedWithOutput[0]!.detail;
    return {
      output: d.output,
      totalOutput: d.totalOutput,
      durationMs: d.durationMs,
      e2eDurationMs: d.e2eDurationMs,
      stepCount: d.stepCount,
      mode: d.mode,
      ...(d.ttftMs ? { ttftMs: d.ttftMs } : {}),
      ...(d.e2eTps ? { e2eTps: d.e2eTps } : {}),
    };
  }

  // Turn-aggregated usage guard: provider placed cumulative turn output on a single
  // terminal step while earlier content-bearing steps in the same turn had output=0.
  if (timedWithOutput.length === 1 && (timedZeroOutputDurations.length > 0 || untimedZeroOutputCount > 0)) {
    // If earlier steps are untimed and no authoritative turn duration was supplied,
    // dividing the whole turn's tokens by only the final step causes 10x–100x spikes.
    if (untimedZeroOutputCount > 0) return empty;
    const only = timedWithOutput[0]!.detail;
    const combinedMs = only.e2eDurationMs + timedZeroOutputDurations.reduce((sum, ms) => sum + ms, 0);
    if (combinedMs < MIN_STEP_DURATION_MS) return empty;
    return {
      output: only.totalOutput,
      totalOutput: only.totalOutput,
      durationMs: combinedMs,
      e2eDurationMs: combinedMs,
      stepCount: 1 + timedZeroOutputDurations.length,
      mode: "e2e",
      ...(only.ttftMs ? { ttftMs: only.ttftMs } : {}),
    };
  }

  let totalOutput = 0;
  let totalE2eMs = 0;
  let decodeOutput = 0;
  let decodeMs = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let stepCount = 0;

  for (const { detail } of timedWithOutput) {
    totalOutput += detail.totalOutput;
    totalE2eMs += detail.e2eDurationMs;
    stepCount += detail.stepCount;
    if (detail.mode === "decode") {
      decodeOutput += detail.output;
      decodeMs += detail.durationMs;
    }
    if (detail.ttftMs && detail.ttftMs > 0) {
      ttftSum += detail.ttftMs;
      ttftCount += 1;
    }
  }

  const avgTtftMs = ttftCount > 0 ? Math.round(ttftSum / ttftCount) : undefined;
  const e2eTps = totalE2eMs >= MIN_STEP_DURATION_MS ? totalOutput / (totalE2eMs / 1000) : undefined;

  if (decodeMs >= MIN_DECODE_DURATION_MS && decodeOutput >= MIN_DECODE_OUTPUT_TOKENS && decodeOutput >= totalOutput * 0.5) {
    return {
      output: decodeOutput,
      totalOutput,
      durationMs: decodeMs,
      e2eDurationMs: totalE2eMs,
      stepCount,
      mode: "decode",
      ...(avgTtftMs ? { ttftMs: avgTtftMs } : {}),
      ...(e2eTps && Number.isFinite(e2eTps) && e2eTps > 0 ? { e2eTps } : {}),
    };
  }

  return {
    output: totalOutput,
    totalOutput,
    durationMs: totalE2eMs,
    e2eDurationMs: totalE2eMs,
    stepCount,
    mode: "e2e",
    ...(avgTtftMs ? { ttftMs: avgTtftMs } : {}),
  };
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
 * excluding tool execution and idle/pause intervals between assistant steps, and
 * preferring pure decode speed (excluding TTFT) when genuinely streamed.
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
      mode: agg.mode,
      ...(agg.ttftMs ? { ttftMs: agg.ttftMs } : {}),
      ...(agg.e2eTps ? { e2eTps: agg.e2eTps } : {}),
      ...(agg.totalOutput !== agg.output ? { totalOutput: agg.totalOutput } : {}),
    });
  }
  return output;
}

/**
 * Live char-estimates miss provider-side reasoning tokens (e.g. Gemini hidden
 * thinking), so calibrate them against the most recent completed turn that
 * carries real provider output for the same engine/session.
 */
function resolveLiveEstimateScale(messages: readonly AgentMessage[]): number {
  const { groups } = collectSpeedTurnGroups(messages);
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const group = groups[i]!;
    const terminal = group.terminalAssistant;
    if (!terminal || terminal.retryAttempt) continue;
    const realOutput = Number(terminal.usage?.output);
    if (!Number.isFinite(realOutput) || realOutput <= 0) continue;
    let estimated = 0;
    for (const step of group.steps) estimated += estimateStreamingAssistantTokens(step);
    if (estimated <= 0) continue;
    const scale = realOutput / estimated;
    if (!Number.isFinite(scale) || scale <= 1) return 1;
    return Math.min(scale, MAX_LIVE_ESTIMATE_SCALE);
  }
  return 1;
}

function liveMetricFromAuthoritative(liveMetrics: LiveTurnSpeedMetrics): ModelSpeedMetric | null {
  const decodeMs = parsePositiveMs(liveMetrics.decodeDurationMs);
  const decodeOut = parsePositiveMs(liveMetrics.decodeOutputTokens);
  const genMs = parsePositiveMs(liveMetrics.generationDurationMs);
  const outputTokens = parsePositiveMs(liveMetrics.outputTokens);
  const ttftMs = parsePositiveMs(liveMetrics.ttftMs) || undefined;
  const stepsRaw = Number(liveMetrics.generationStepCount);
  const stepCount = Number.isFinite(stepsRaw) && stepsRaw >= 1 ? Math.round(stepsRaw) : 1;
  if (decodeMs >= MIN_DECODE_DURATION_MS && decodeOut >= MIN_DECODE_OUTPUT_TOKENS) {
    const tps = decodeOut / (decodeMs / 1000);
    if (Number.isFinite(tps) && tps > 0) {
      const totalOutput = outputTokens >= decodeOut ? outputTokens : decodeOut;
      const e2eTps = genMs >= MIN_STEP_DURATION_MS && totalOutput > 0 ? totalOutput / (genMs / 1000) : undefined;
      return {
        tps,
        output: decodeOut,
        durationMs: decodeMs,
        stepCount,
        live: true,
        mode: "decode",
        ...(ttftMs ? { ttftMs } : {}),
        ...(e2eTps && Number.isFinite(e2eTps) && e2eTps > 0 ? { e2eTps } : {}),
        ...(totalOutput !== decodeOut ? { totalOutput } : {}),
      };
    }
  }
  if (genMs >= MIN_STEP_DURATION_MS && outputTokens > 0) {
    const tps = outputTokens / (genMs / 1000);
    if (Number.isFinite(tps) && tps > 0) {
      return {
        tps,
        output: outputTokens,
        durationMs: genMs,
        stepCount,
        live: true,
        mode: "e2e",
        ...(ttftMs ? { ttftMs } : {}),
      };
    }
  }
  return null;
}

/**
 * Compute real-time cumulative weighted speed for the currently running turn:
 * combines completed model steps in the active turn with the currently streaming
 * assistant step, while holding steady across tool execution gaps.
 */
export function buildActiveTurnLiveSpeed(
  messages: readonly AgentMessage[],
  streamingMessage: AssistantMessage | null | undefined,
  options: { now?: number; streamingStartedAt?: number; isRunning?: boolean; liveTurnMetrics?: LiveTurnSpeedMetrics | null } = {},
): ModelSpeedMetric | null {
  const activeStreaming = streamingMessage && streamingMessage.role === "assistant" ? streamingMessage : null;
  if (!options.isRunning && !activeStreaming) return null;

  // 1. Prefer authoritative live turn metrics (ACP SQLite step DB): real provider
  //    output tokens and decode/generation durations for the steps already written.
  if (options.liveTurnMetrics) {
    const authoritative = liveMetricFromAuthoritative(options.liveTurnMetrics);
    if (authoritative) return authoritative;
  }

  const { groups, orphanSteps } = collectSpeedTurnGroups(messages);
  const activeSteps = groups.length > 0 ? groups[groups.length - 1].steps : orphanSteps;
  const completed = aggregateCompletedStepsSpeed(activeSteps);
  let totalOutput = completed.output;
  let totalDurationMs = completed.durationMs;
  let stepCount = completed.stepCount;
  let estimated = false;
  let mode: "decode" | "e2e" = completed.mode;
  let ttftMs: number | undefined = completed.ttftMs;

  // During multi-step ACP live turns, intermediate completed steps have no provider usage yet;
  // include their estimated tokens alongside their timed model generation spans so live speed
  // stays smooth across tool calls instead of vanishing or jumping on each step.
  if (stepCount === 0) {
    const estimateScale = resolveLiveEstimateScale(messages);
    for (const step of activeSteps) {
      if (step.retryAttempt || step.stopReason === "error" || step.stopReason === "aborted") continue;
      if (Number(step.usage?.output) > 0) continue;
      const start = parseTime(step.timestamp);
      const end = parseTime(step.completedAt);
      const dur = start > 0 && end > start ? end - start : 0;
      if (dur < MIN_LIVE_STEP_DURATION_MS) continue;
      const est = Math.round(estimateStreamingAssistantTokens(step) * estimateScale);
      if (est <= 0) continue;
      totalOutput += est;
      totalDurationMs += dur;
      stepCount += 1;
      estimated = true;
    }
  }

  if (activeStreaming && !activeSteps.includes(activeStreaming) && !activeStreaming.retryAttempt) {
    const now = typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now();
    const providerOutput = Number(activeStreaming.usage?.output);
    const hasProviderOutput = Number.isFinite(providerOutput) && providerOutput > 0;
    const estimateScale = hasProviderOutput ? 1 : resolveLiveEstimateScale(messages);
    const activeOutput = hasProviderOutput
      ? providerOutput
      : Math.round(estimateStreamingAssistantTokens(activeStreaming) * estimateScale);
    const msgStart = parseTime(activeStreaming.timestamp);
    const fallbackStart = typeof options.streamingStartedAt === "number" && Number.isFinite(options.streamingStartedAt) && options.streamingStartedAt > 0
      ? options.streamingStartedAt
      : 0;
    const activeStart = msgStart > 0 && msgStart <= now
      ? msgStart
      : (fallbackStart > 0 && fallbackStart <= now ? fallbackStart : 0);
    const firstTokenAt = parseTime(activeStreaming.firstTokenAt);
    const completedEnd = parseTime(activeStreaming.completedAt);
    const lastTokenAt = parseTime(activeStreaming.lastTokenAt);
    const hasToolCalls = Array.isArray(activeStreaming.content)
      && activeStreaming.content.some((block) => block?.type === "toolCall");
    // Cap the live decode window at the last streamed chunk: tool waits and
    // silent pauses must not be counted as generation time.
    const effectiveEnd = completedEnd > 0 && completedEnd >= activeStart
      ? Math.min(now, completedEnd)
      : (!hasToolCalls ? Math.min(now, lastTokenAt > 0 ? lastTokenAt : now) : 0);
    let activeDurationMs = 0;
    if (activeStart > 0 && effectiveEnd > activeStart) {
      const decodeCandidate = firstTokenAt > activeStart && effectiveEnd > firstTokenAt
        ? effectiveEnd - firstTokenAt
        : 0;
      if (decodeCandidate >= MIN_DECODE_DURATION_MS && activeOutput >= MIN_DECODE_OUTPUT_TOKENS) {
        activeDurationMs = decodeCandidate;
        if (stepCount === 0) {
          mode = "decode";
          ttftMs = firstTokenAt - activeStart;
        }
      } else {
        activeDurationMs = effectiveEnd - activeStart;
      }
    }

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
    mode,
    ...(ttftMs ? { ttftMs } : {}),
    ...(estimated ? { estimated: true } : {}),
  };
}

export function modelSpeedColor(tps: number): string {
  if (tps >= 50) return "#0369a1";
  if (tps >= 30) return "#3f6212";
  if (tps >= 15) return "#92400e";
  return "#be123c";
}
