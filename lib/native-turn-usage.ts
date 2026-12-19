import type { AgentMessage, AssistantMessage, ToolCallContent, ToolResultMessage, UserMessage } from "./types";
import { calculateTokenCostUsd, isPositivePricingRate, type PricingRate } from "./token-cost-pricing";

export type TurnPricingRateResolver = (model?: string | null, provider?: string | null) => PricingRate | null;

export interface NativeTurnUsageValue {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: number | null;
  costEstimated?: boolean;
  stepCount: number;
  toolStepCount: number;
  model: string | null;
  singleStepOnly?: boolean;
  groupingInferred?: boolean;
  promptCacheExpiresAt?: number | null;
  lastStep: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number | null } | null;
  subagent: { callCount: number; input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number; cost: number | null; items?: Array<Omit<Counts, "totalTokens"> & { agent: string; model: string | null }> } | null;
  subagentIncomplete: boolean;
}

type Counts = { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number; cost: number | null };
type Group = {
  partial: boolean; lastUserIndex: number; latest: AssistantMessage | null;
  terminal: AssistantMessage | null; terminalId: string | null; aborted: AssistantMessage | null;
  steps: AssistantMessage[]; children: Map<string, { result?: ToolResultMessage; ambiguous: boolean }>;
  ambiguous: boolean; unmatchedChild: boolean; groupingInferred: boolean;
};

function counts(
  raw: unknown,
  model?: string | null,
  provider?: string | null,
  resolveRate?: TurnPricingRateResolver,
): (Counts & { costEstimated?: boolean }) | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  const values = [source.input, source.output, source.cacheRead, source.cacheWrite];
  if (values.some(v => typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)) return null;
  const total = source.totalTokens === undefined ? (values as number[]).reduce((sum, value) => sum + value, 0) : source.totalTokens;
  if (typeof total !== "number" || !Number.isSafeInteger(total) || total < Math.max(...(values as number[]))) return null;
  const rawCost = typeof source.cost === "number" ? source.cost
    : source.cost && typeof source.cost === "object" ? (source.cost as Record<string, unknown>).total : null;
  let cost = typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : null;
  let costEstimated = false;
  if ((cost === null || cost === 0) && total > 0 && resolveRate && model) {
    const rate = resolveRate(model, provider);
    if (rate && isPositivePricingRate(rate)) {
      const estimated = calculateTokenCostUsd(
        { input: values[0] as number, output: values[1] as number, cacheRead: values[2] as number, cacheWrite: values[3] as number },
        rate,
      );
      if (estimated !== null && estimated > 0) {
        cost = estimated;
        costEstimated = true;
      }
    }
  }
  return {
    input: values[0] as number,
    output: values[1] as number,
    cacheRead: values[2] as number,
    cacheWrite: values[3] as number,
    totalTokens: total,
    cost,
    ...(costEstimated ? { costEstimated: true } : {}),
  };
}
function isTerminal(message: AssistantMessage): boolean {
  if (message.stopReason && message.stopReason !== "toolUse") return true;
  if (!Array.isArray(message.content)) return !message.stopReason;
  const calls = message.content.filter((block): block is ToolCallContent => Boolean(block) && block.type === "toolCall");
  return message.content.length > 0 && (!calls.some(block => block.toolName !== "select_quick_action" && block.toolName !== "ask_user")
    || calls.some(block => block.toolName === "select_quick_action" || block.toolName === "ask_user"));
}
function time(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function messageText(message: UserMessage): string {
  return typeof message.content === "string" ? message.content : Array.isArray(message.content) ? message.content.map(item => item.type === "text" ? item.text : "").join(" ").trim() : "";
}
function resumes(value: string): boolean {
  const t = value.trim();
  return /^(继续|接着做|接着写|接着干|请继续|继续吧|接着完成|继续上面的任务|继续上面|好|继续推进|continue|go on|resume)$/i.test(t)
    || (/^继续|^接着/i.test(t) && t.length <= 25);
}

export const DEFAULT_PROMPT_CACHE_TTL_MS = 5 * 60 * 1_000;
export const EXTENDED_PROMPT_CACHE_TTL_MS = 60 * 60 * 1_000;

/**
 * Resolve the epoch-ms prompt cache expiration timestamp for a single assistant step.
 * Uses an explicit TTL / expiry field when supplied by the provider, otherwise falls back
 * to the standard 5m (or 1h when indicated) ephemeral cache window from the step timestamp.
 * Returns null gracefully when cache activity or timestamp is unavailable.
 */
export function resolvePromptCacheExpiresAt(
  step: { timestamp?: unknown; usage?: unknown; model?: string | null; provider?: string | null } | null | undefined,
  parsed?: { cacheRead: number; cacheWrite: number } | null,
): number | null {
  if (!step || typeof step !== "object") return null;
  const raw = step.usage && typeof step.usage === "object"
    ? (step.usage as Record<string, unknown>)
    : null;
  if (raw) {
    const explicit = raw.promptCacheExpiresAt ?? raw.cacheExpiresAt;
    if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) {
      return Math.floor(explicit);
    }
    if (typeof explicit === "string") {
      const parsedMs = Date.parse(explicit);
      if (Number.isFinite(parsedMs) && parsedMs > 0) return Math.floor(parsedMs);
    }
  }
  const cacheRead = parsed?.cacheRead ?? (typeof raw?.cacheRead === "number" ? raw.cacheRead : 0);
  const cacheWrite = parsed?.cacheWrite ?? (typeof raw?.cacheWrite === "number" ? raw.cacheWrite : 0);
  if (!(cacheRead > 0 || cacheWrite > 0)) return null;
  const stepTime = time(step.timestamp);
  if (stepTime <= 0) return null;

  let ttlMs = DEFAULT_PROMPT_CACHE_TTL_MS;
  if (raw) {
    if (typeof raw.cacheTtlMs === "number" && Number.isFinite(raw.cacheTtlMs) && raw.cacheTtlMs > 0) {
      ttlMs = Math.floor(raw.cacheTtlMs);
    } else if (raw.cacheTtl === "1h") {
      ttlMs = EXTENDED_PROMPT_CACHE_TTL_MS;
    } else if (raw.cache_creation && typeof raw.cache_creation === "object") {
      const cc = raw.cache_creation as Record<string, unknown>;
      if (typeof cc.ephemeral_1h_input_tokens === "number" && cc.ephemeral_1h_input_tokens > 0) {
        ttlMs = EXTENDED_PROMPT_CACHE_TTL_MS;
      } else if (typeof cc.ephemeral_5m_input_tokens === "number" && cc.ephemeral_5m_input_tokens > 0) {
        ttlMs = DEFAULT_PROMPT_CACHE_TTL_MS;
      }
    }
  }
  return Math.floor(stepTime + ttlMs);
}

/** Calculate only attributable completed turns from one current session snapshot. */
export function buildNativeTurnUsages(messages: readonly AgentMessage[], entryIds: readonly (string | null | undefined)[], options: { hasEarlier?: boolean; isRunning?: boolean; resolveRate?: TurnPricingRateResolver }): Map<string, NativeTurnUsageValue> {
  const output = new Map<string, NativeTurnUsageValue>();
  const ids = new Map<string, number>();
  for (const id of entryIds) if (typeof id === "string" && id) ids.set(id, (ids.get(id) ?? 0) + 1);
  let group: Group | null = null;
  let first = true;
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "user") { lastUser = i; break; }
  const finalize = () => {
    if (!group || group.partial || group.ambiguous || group.aborted || !group.terminal || group.terminal !== group.latest || !group.terminalId || ids.get(group.terminalId) !== 1 || (options.isRunning && group.lastUserIndex === lastUser)) return;
    const stepValues = group.steps.map(step => counts(step.usage, step.model, step.provider, options.resolveRate));
    if (!stepValues.length || stepValues.some(value => !value)) return;
    const valid = stepValues as Array<Counts & { costEstimated?: boolean }>;
    const sum = (key: "input" | "output" | "cacheRead" | "cacheWrite" | "totalTokens") => valid.reduce((total, value) => total + value[key], 0);
    const modelSet = new Set(group.steps.map(step => step.model).filter(Boolean));
    const input = sum("input"), outputTokens = sum("output"), cacheRead = sum("cacheRead"), cacheWrite = sum("cacheWrite");
    const totalTokens = sum("totalTokens");
    if (![input, outputTokens, cacheRead, cacheWrite, totalTokens].every(Number.isSafeInteger)) return;
    let subagent: NativeTurnUsageValue["subagent"] = null;
    let subagentIncomplete = group.unmatchedChild;
    for (const child of group.children.values()) {
      if (child.ambiguous || !child.result) { subagentIncomplete = true; continue; }
      const details = child.result.details as { results?: unknown } | undefined;
      if (!details || !Array.isArray(details.results) || !details.results.length) { subagentIncomplete = true; continue; }
      for (const item of details.results) {
        const record = item && typeof item === "object" ? item as { usage?: unknown; cost?: unknown; agent?: unknown; model?: unknown; provider?: unknown } : null;
        const usageWithExplicitCost =
          record?.usage && typeof record.usage === "object"
          && typeof record.cost === "number" && Number.isFinite(record.cost) && record.cost >= 0
          && (record.usage as { cost?: unknown }).cost === undefined
            ? { ...(record.usage as Record<string, unknown>), cost: record.cost }
            : record?.usage;
        const value = counts(
          usageWithExplicitCost,
          typeof record?.model === "string" ? record.model : null,
          typeof record?.provider === "string" ? record.provider : null,
          options.resolveRate,
        );
        if (!value) { subagentIncomplete = true; continue; }
        if (value.cost === null && typeof record?.cost === "number" && Number.isFinite(record.cost) && record.cost >= 0) value.cost = record.cost;
        subagent ??= { callCount: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0, items: [] };
        subagent.items!.push({ ...value, agent: typeof record?.agent === "string" && record.agent ? record.agent : "子任务", model: typeof record?.model === "string" && record.model ? record.model : null });
        subagent.callCount++; subagent.input += value.input; subagent.output += value.output; subagent.cacheRead += value.cacheRead; subagent.cacheWrite += value.cacheWrite;
        subagent.totalTokens += value.totalTokens;
        subagent.cost = subagent.cost === null || value.cost === null ? null : subagent.cost + value.cost;
        if (subagent.cost !== null && !Number.isFinite(subagent.cost)) subagent.cost = null;
        if (![subagent.input, subagent.output, subagent.cacheRead, subagent.cacheWrite, subagent.totalTokens].every(Number.isSafeInteger)) { subagent = null; subagentIncomplete = true; }
      }
    }
    const cost = valid.some(value => value.cost === null) ? null : valid.reduce((total, value) => total + value.cost!, 0);
    const costEstimated = valid.some(value => Boolean(value.costEstimated));
    let promptCacheExpiresAt: number | null = null;
    for (let i = group.steps.length - 1; i >= 0; i--) {
      const candidate = resolvePromptCacheExpiresAt(group.steps[i], valid[i]);
      if (candidate !== null) {
        promptCacheExpiresAt = candidate;
        break;
      }
    }
    output.set(group.terminalId, { input, output: outputTokens, cacheRead, cacheWrite, totalTokens,
      cost: cost !== null && Number.isFinite(cost) ? cost : null,
      ...(costEstimated ? { costEstimated: true } : {}),
      stepCount: valid.length, toolStepCount: group.steps.filter(step => step.content?.some(block => block?.type === "toolCall")).length,
      model: modelSet.size === 1 && group.steps.every(step => step.model) ? [...modelSet][0] : null,
      groupingInferred: group.groupingInferred,
      promptCacheExpiresAt,
      lastStep: counts(group.terminal.usage, group.terminal.model, group.terminal.provider, options.resolveRate), subagent, subagentIncomplete });
  };
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message.role === "user") {
      const msgTime = time(message.timestamp), lastTime = time(group?.latest?.timestamp);
      const longGap = lastTime > 0 && msgTime > lastTime && msgTime - lastTime > 45_000;
      const steering = group && !group.terminal && !group.aborted && !longGap;
      const resume = group && group.aborted && (resumes(messageText(message)) || !group.terminal);
      if (steering || resume) { if (group) { group.lastUserIndex = index; group.groupingInferred = true; if (resume) { group.aborted = null; group.terminal = null; group.terminalId = null; } } }
      else { finalize(); group = { partial: Boolean(options.hasEarlier && first), lastUserIndex: index, latest: null, terminal: null, terminalId: null, aborted: null, steps: [], children: new Map(), ambiguous: false, unmatchedChild: false, groupingInferred: false }; first = false; }
    } else if (message.role === "assistant" && group) {
      group.latest = message; group.steps.push(message);
      const entryId = entryIds[index];
      if (!entryId || ids.get(entryId) !== 1) group.ambiguous = true;
      for (const block of message.content ?? []) if (block?.type === "toolCall" && (block.toolName === "Agent" || block.toolName === "subagent")) {
        const id = block.toolCallId;
        if (!id) { group.children.set(`missing:${index}:${group.children.size}`, { ambiguous: true }); continue; }
        const previous = group.children.get(id);
        if (previous) previous.ambiguous = true; else group.children.set(id, { ambiguous: false });
      }
      if (message.stopReason === "aborted" || message.stopReason === "error") group.aborted = message;
      else if (isTerminal(message)) { group.terminal = message; group.terminalId = entryIds[index] || null; group.aborted = null; }
    } else if (message.role === "toolResult" && group) {
      const child = group.children.get(message.toolCallId);
      if (child && !message.inProgress) { if (child.result) child.ambiguous = true; else child.result = message; }
      else if (!child && (message.toolName === "Agent" || message.toolName === "subagent")) group.unmatchedChild = true;
    }
  }
  finalize();
  return output;
}

export function buildSingleStepTurnUsage(
  message: AssistantMessage,
  resolveRate?: TurnPricingRateResolver,
): NativeTurnUsageValue | null {
  const raw = message?.usage;
  if (!raw || typeof raw !== "object") return null;
  const source = raw as unknown as Record<string, unknown>;
  const parsed = counts({
    ...source,
    cacheRead: source.cacheRead === undefined ? 0 : source.cacheRead,
    cacheWrite: source.cacheWrite === undefined ? 0 : source.cacheWrite,
  }, message.model, message.provider, resolveRate);
  if (!parsed || (parsed.totalTokens === 0 && parsed.cost === null)) return null;
  return {
    ...parsed,
    stepCount: 1,
    toolStepCount: 0,
    model: typeof message.model === "string" && message.model.trim() ? message.model.trim() : null,
    singleStepOnly: true,
    promptCacheExpiresAt: resolvePromptCacheExpiresAt(message, parsed),
    lastStep: null,
    subagent: null,
    subagentIncomplete: false,
  };
}
