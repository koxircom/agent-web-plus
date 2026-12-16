import type * as acp from "@agentclientprotocol/sdk";
import { clampModelThinkingLevel, type ModelThinkingLevel } from "../model-thinking-level";
import type {
  AgentMessage,
  AgentUsage,
  AssistantContentBlock,
  AssistantMessage,
  ExtensionUiRequest,
  ImageContent,
  SessionInfo,
  TextContent,
  ToolCallContent,
  ToolResultMessage,
} from "../types";
import { encodeAcpSessionId } from "./acp-session-id";
import type { AcpJournalContextUsage, AcpSessionJournalV1 } from "./acp-session-journal";

export const ACP_PROVIDER_ID = "antigravity-acp";

export const ACP_THINKING_LEVEL_ORDER: readonly ModelThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
];

const ACP_THINKING_LEVEL_SET = new Set<string>(ACP_THINKING_LEVEL_ORDER);
const ACP_THINKING_ID_SUFFIX_RE = /^(.+?)-(off|minimal|low|medium|high|xhigh|max|ultra)$/i;
const ACP_THINKING_NAME_SUFFIX_RE = /\s*\((off|minimal|low|medium|high|xhigh|extra|max|ultra)\)\s*$/i;

export interface AcpModelCatalogItem {
  id: string;
  name: string;
  provider: string;
}

export interface AcpConfigOptionsSnapshot {
  models: AcpModelCatalogItem[] | null;
  currentModelId: string | null;
  thinkingLevels: string[] | null;
  hasThoughtLevelOption: boolean;
  currentThinkingLevel: string | null;
  modes: Array<{ id: string; name: string; description?: string | null }> | null;
  currentModeId: string | null;
  supportsConfigOptions: boolean;
}

export interface AcpSessionModesAndModels {
  models: AcpModelCatalogItem[];
  currentModelId: string | null;
  thinkingLevelsByModel: Record<string, string[]>;
  compositeModelIds: Record<string, Record<string, string>>;
  currentThinkingLevel: string | null;
  supportsConfigOptions: boolean;
  modes: Array<{ id: string; name: string; description?: string | null }>;
  currentModeId: string | null;
}

export function splitCompositeAcpModelId(modelId: string): {
  baseModelId: string;
  thinkingLevel: ModelThinkingLevel | null;
} {
  const trimmed = modelId.trim();
  const match = ACP_THINKING_ID_SUFFIX_RE.exec(trimmed);
  if (!match) return { baseModelId: trimmed, thinkingLevel: null };
  return {
    baseModelId: match[1],
    thinkingLevel: match[2].toLowerCase() as ModelThinkingLevel,
  };
}

export function stripAcpModelNameThinkingSuffix(name: string): string {
  return name.replace(ACP_THINKING_NAME_SUFFIX_RE, "").trim() || name.trim();
}

function sortAcpThinkingLevels(levels: Iterable<string>): string[] {
  const unique = new Set<string>();
  for (const raw of levels) {
    const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (normalized) unique.add(normalized);
  }
  return Array.from(unique).sort((a, b) => {
    const ia = ACP_THINKING_LEVEL_ORDER.indexOf(a as ModelThinkingLevel);
    const ib = ACP_THINKING_LEVEL_ORDER.indexOf(b as ModelThinkingLevel);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
}

function flattenConfigOptionItems(rawOptions: unknown): Array<{ value: string; name: string; description?: string | null }> {
  if (!Array.isArray(rawOptions)) return [];
  const out: Array<{ value: string; name: string; description?: string | null }> = [];
  for (const entry of rawOptions) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    if (Array.isArray(rec.options)) {
      out.push(...flattenConfigOptionItems(rec.options));
      continue;
    }
    if (typeof rec.value !== "string" || !rec.value.trim()) continue;
    out.push({
      value: rec.value.trim(),
      name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : rec.value.trim(),
      ...(typeof rec.description === "string" || rec.description === null ? { description: rec.description } : {}),
    });
  }
  return out;
}

export function extractAcpConfigOptions(raw: unknown): AcpConfigOptionsSnapshot {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(obj.configOptions)
    ? obj.configOptions
    : Array.isArray(raw)
      ? raw
      : [];

  let models: AcpModelCatalogItem[] | null = null;
  let currentModelId: string | null = null;
  let thinkingLevels: string[] | null = null;
  let hasThoughtLevelOption = false;
  let currentThinkingLevel: string | null = null;
  let modes: Array<{ id: string; name: string; description?: string | null }> | null = null;
  let currentModeId: string | null = null;

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const opt = item as Record<string, unknown>;
    const id = typeof opt.id === "string" ? opt.id.trim().toLowerCase() : "";
    const category = typeof opt.category === "string" ? opt.category.trim().toLowerCase() : "";
    const currentValue = typeof opt.currentValue === "string" && opt.currentValue.trim() ? opt.currentValue.trim() : null;
    const choices = flattenConfigOptionItems(opt.options);

    if (category === "model" || id === "model") {
      const seen = new Set<string>();
      const extracted: AcpModelCatalogItem[] = [];
      for (const c of choices) {
        if (seen.has(c.value)) continue;
        seen.add(c.value);
        extracted.push({ id: c.value, name: c.name, provider: ACP_PROVIDER_ID });
      }
      models = extracted;
      currentModelId = currentValue ?? (extracted[0]?.id ?? null);
    } else if (category === "thought_level" || id === "thought_level" || id === "thinking_level") {
      hasThoughtLevelOption = true;
      thinkingLevels = sortAcpThinkingLevels(choices.map((c) => c.value));
      currentThinkingLevel = currentValue ? currentValue.toLowerCase() : (thinkingLevels[0] ?? null);
    } else if (category === "mode" || id === "mode") {
      modes = choices.map((c) => ({
        id: c.value,
        name: c.name,
        ...(c.description !== undefined ? { description: c.description } : {}),
      }));
      currentModeId = currentValue ?? (modes[0]?.id ?? null);
    }
  }

  return {
    models,
    currentModelId,
    thinkingLevels,
    hasThoughtLevelOption,
    currentThinkingLevel,
    modes,
    currentModeId,
    supportsConfigOptions: Boolean(models !== null || hasThoughtLevelOption),
  };
}

export function extractAcpSessionModelsAndModes(raw: unknown): AcpSessionModesAndModels {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const cfg = extractAcpConfigOptions(obj);
  const rawModels = obj.models as { availableModels?: Array<{ modelId?: string; name?: string }>; currentModelId?: string } | undefined;
  const rawList = (rawModels?.availableModels ?? []).filter(
    (item): item is { modelId: string; name?: string } => Boolean(item && typeof item.modelId === "string" && item.modelId.trim()),
  );

  // Detect whether fallback rawModels contains composite `<base>-<level>` groups.
  const baseCounts = new Map<string, number>();
  for (const item of rawList) {
    const split = splitCompositeAcpModelId(item.modelId);
    if (split.thinkingLevel) {
      baseCounts.set(split.baseModelId, (baseCounts.get(split.baseModelId) ?? 0) + 1);
    }
  }

  let models: AcpModelCatalogItem[] = [];
  if (cfg.models && cfg.models.length > 0) {
    models = cfg.models;
  } else {
    const seen = new Set<string>();
    for (const item of rawList) {
      const split = splitCompositeAcpModelId(item.modelId);
      const rawName = typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.modelId.trim();
      const shouldCollapse = Boolean(
        split.thinkingLevel
        && ((baseCounts.get(split.baseModelId) ?? 0) > 1 || ACP_THINKING_NAME_SUFFIX_RE.test(rawName)),
      );
      const modelId = shouldCollapse ? split.baseModelId : item.modelId.trim();
      if (seen.has(modelId)) continue;
      seen.add(modelId);
      models.push({
        id: modelId,
        name: shouldCollapse ? stripAcpModelNameThinkingSuffix(rawName) : rawName,
        provider: ACP_PROVIDER_ID,
      });
    }
  }

  const baseModelIds = new Set(models.map((m) => m.id));
  const rawLevelSets = new Map<string, Set<string>>();
  const compositeModelIds: Record<string, Record<string, string>> = {};
  for (const item of rawList) {
    const split = splitCompositeAcpModelId(item.modelId);
    if (split.thinkingLevel && baseModelIds.has(split.baseModelId)) {
      let set = rawLevelSets.get(split.baseModelId);
      if (!set) {
        set = new Set<string>();
        rawLevelSets.set(split.baseModelId, set);
      }
      set.add(split.thinkingLevel);
      compositeModelIds[split.baseModelId] ??= {};
      compositeModelIds[split.baseModelId][split.thinkingLevel] = item.modelId.trim();
    }
  }

  let currentModelId: string | null = null;
  if (cfg.currentModelId && (baseModelIds.has(cfg.currentModelId) || models.length === 0)) {
    currentModelId = cfg.currentModelId;
  } else if (typeof rawModels?.currentModelId === "string" && rawModels.currentModelId.trim()) {
    const rawCurrent = rawModels.currentModelId.trim();
    if (baseModelIds.has(rawCurrent)) {
      currentModelId = rawCurrent;
    } else {
      const split = splitCompositeAcpModelId(rawCurrent);
      currentModelId = split.thinkingLevel && baseModelIds.has(split.baseModelId)
        ? split.baseModelId
        : rawCurrent;
    }
  } else {
    currentModelId = models[0]?.id ?? null;
  }

  const thinkingLevelsByModel: Record<string, string[]> = {};
  for (const m of models) {
    const discovered = rawLevelSets.get(m.id);
    thinkingLevelsByModel[m.id] = discovered && discovered.size > 0
      ? sortAcpThinkingLevels(discovered)
      : ["off"];
  }
  if (cfg.supportsConfigOptions && currentModelId) {
    if (cfg.hasThoughtLevelOption && cfg.thinkingLevels && cfg.thinkingLevels.length > 0) {
      thinkingLevelsByModel[currentModelId] = sortAcpThinkingLevels(cfg.thinkingLevels);
    } else if (cfg.models !== null && !cfg.hasThoughtLevelOption) {
      thinkingLevelsByModel[currentModelId] = ["off"];
    }
  }

  let currentThinkingLevel: string | null = null;
  if (cfg.supportsConfigOptions) {
    currentThinkingLevel = cfg.hasThoughtLevelOption
      ? (cfg.currentThinkingLevel ?? thinkingLevelsByModel[currentModelId ?? ""]?.[0] ?? "off")
      : "off";
  } else if (typeof rawModels?.currentModelId === "string" && rawModels.currentModelId.trim()) {
    const split = splitCompositeAcpModelId(rawModels.currentModelId.trim());
    const activeLevels = currentModelId ? (thinkingLevelsByModel[currentModelId] ?? ["off"]) : ["off"];
    if (split.thinkingLevel && activeLevels.includes(split.thinkingLevel)) {
      currentThinkingLevel = split.thinkingLevel;
    } else {
      currentThinkingLevel = activeLevels[0] ?? "off";
    }
  } else if (currentModelId) {
    const activeLevels = thinkingLevelsByModel[currentModelId] ?? ["off"];
    currentThinkingLevel = activeLevels.includes("high") ? "high" : (activeLevels[0] ?? "off");
  }

  const rawModes = obj.modes as { availableModes?: Array<{ id?: string; name?: string; description?: string | null }>; currentModeId?: string } | undefined;
  const legacyModes = (rawModes?.availableModes ?? [])
    .filter((m): m is { id: string; name?: string; description?: string | null } => Boolean(m && typeof m.id === "string" && m.id.trim()))
    .map((m) => ({
      id: m.id,
      name: typeof m.name === "string" && m.name.trim() ? m.name.trim() : m.id,
      ...(m.description !== undefined ? { description: m.description } : {}),
    }));
  const modes = legacyModes.length > 0 ? legacyModes : (cfg.modes ?? []);
  const currentModeId = typeof rawModes?.currentModeId === "string" && rawModes.currentModeId.trim()
    ? rawModes.currentModeId.trim()
    : (cfg.currentModeId ?? modes[0]?.id ?? null);

  return {
    models,
    currentModelId,
    thinkingLevelsByModel,
    compositeModelIds,
    currentThinkingLevel,
    supportsConfigOptions: cfg.supportsConfigOptions,
    modes,
    currentModeId,
  };
}

export function resolveAcpModelAndThinking(
  catalog: {
    models: ReadonlyArray<{ id: string }>;
    currentModelId?: string | null;
    thinkingLevelsByModel?: Record<string, string[]>;
    compositeModelIds?: Record<string, Record<string, string>>;
    currentThinkingLevel?: string | null;
  },
  requestedModelId?: string | null,
  requestedThinkingLevel?: string | null,
): {
  baseModelId: string;
  thinkingLevel: string;
  implicitThinkingLevel: ModelThinkingLevel | null;
  compositeModelId: string;
} {
  const knownIds = new Set(catalog.models.map((m) => m.id));
  const rawModel = typeof requestedModelId === "string" ? requestedModelId.trim() : "";
  let baseModelId = rawModel || catalog.currentModelId || catalog.models[0]?.id || "gemini-4-neon";
  let implicitThinkingLevel: ModelThinkingLevel | null = null;

  if (rawModel && !knownIds.has(rawModel)) {
    const split = splitCompositeAcpModelId(rawModel);
    if (split.thinkingLevel && (knownIds.has(split.baseModelId) || knownIds.size === 0)) {
      baseModelId = split.baseModelId;
      implicitThinkingLevel = split.thinkingLevel;
    }
  }

  const supported = catalog.thinkingLevelsByModel?.[baseModelId] ?? ["off"];
  const rawLevel = typeof requestedThinkingLevel === "string" && requestedThinkingLevel.trim()
    ? requestedThinkingLevel.trim().toLowerCase()
    : null;
  const candidate = (rawLevel && ACP_THINKING_LEVEL_SET.has(rawLevel)
    ? rawLevel as ModelThinkingLevel
    : null)
    ?? implicitThinkingLevel
    ?? (catalog.currentThinkingLevel && ACP_THINKING_LEVEL_SET.has(catalog.currentThinkingLevel)
      ? catalog.currentThinkingLevel as ModelThinkingLevel
      : null)
    ?? "high";

  const clamped = clampModelThinkingLevel(candidate, supported) ?? supported[0] ?? "off";
  const compositeModelId = catalog.compositeModelIds?.[baseModelId]?.[clamped] ?? baseModelId;
  return {
    baseModelId,
    thinkingLevel: clamped,
    implicitThinkingLevel,
    compositeModelId,
  };
}

export function mapAcpSessionListToSessionInfo(
  sessions: ReadonlyArray<{ sessionId: string; cwd?: string; title?: string | null; updatedAt?: string | null }>,
): SessionInfo[] {
  const out: SessionInfo[] = [];
  for (const item of sessions) {
    if (!item || typeof item.sessionId !== "string" || !item.sessionId.trim()) continue;
    let id: string;
    try {
      id = encodeAcpSessionId(item.sessionId);
    } catch {
      continue;
    }
    const updated = typeof item.updatedAt === "string" && item.updatedAt.trim()
      ? item.updatedAt
      : new Date().toISOString();
    const title = typeof item.title === "string" && item.title.trim() ? item.title.trim() : undefined;
    out.push({
      path: id,
      id,
      cwd: typeof item.cwd === "string" && item.cwd.trim() ? item.cwd.trim() : "/",
      ...(title ? { name: title } : {}),
      created: updated,
      modified: updated,
      nativeUpdatedAt: updated,
      messageCount: 0,
      firstMessage: title || "(Antigravity ACP 会话)",
    });
  }
  return out;
}

export function resolveAcpModelContextWindow(modelId: string): number {
  const lower = (modelId || "").toLowerCase();
  if (lower.includes("claude")) return 200_000;
  if (lower.includes("gemini-4") || lower.includes("orchestrator") || lower.includes("gemini-2") || lower.includes("gemini-3")) {
    return 1_000_000;
  }
  return 200_000;
}

export function extractAcpPromptUsage(resp: unknown): AgentUsage | undefined {
  if (!resp || typeof resp !== "object") return undefined;
  const r = resp as Record<string, unknown>;
  const meta = r._meta && typeof r._meta === "object" && !Array.isArray(r._meta)
    ? (r._meta as Record<string, unknown>)
    : undefined;
  const agyMeta = meta?.antigravity && typeof meta.antigravity === "object" && !Array.isArray(meta.antigravity)
    ? (meta.antigravity as Record<string, unknown>)
    : undefined;
  return mapAcpUsage(r.usage) ?? mapAcpUsage(agyMeta?.turnUsage) ?? mapAcpUsage(meta?.usage);
}

export function mapAcpUsageUpdate(update: unknown): {
  contextUsage: AcpJournalContextUsage;
  costTotal?: number;
} | null {
  if (!update || typeof update !== "object") return null;
  const u = update as { used?: unknown; size?: unknown; cost?: { amount?: unknown } | null };
  const used = typeof u.used === "number" && Number.isFinite(u.used) && u.used >= 0 ? Math.round(u.used) : null;
  const size = typeof u.size === "number" && Number.isFinite(u.size) && u.size > 0 ? Math.round(u.size) : null;
  if (used === null || size === null) return null;
  const percent = Math.max(0, Math.min(100, (used / size) * 100));
  const amount = u.cost && typeof u.cost === "object" && typeof u.cost.amount === "number" && Number.isFinite(u.cost.amount)
    ? u.cost.amount
    : undefined;
  return {
    contextUsage: { tokens: used, contextWindow: size, percent },
    ...(amount !== undefined ? { costTotal: amount } : {}),
  };
}

export interface AcpSlashCommandItem {
  name: string;
  description?: string;
  source: "extension";
}

export function mapAcpCommandsUpdate(update: unknown): AcpSlashCommandItem[] {
  if (!update || typeof update !== "object") return [];
  const raw = (update as { availableCommands?: unknown }).availableCommands;
  if (!Array.isArray(raw)) return [];
  const out: AcpSlashCommandItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { name?: unknown; description?: unknown };
    const name = typeof rec.name === "string" ? rec.name.trim().replace(/^\/+/, "") : "";
    if (!name) continue;
    const description = typeof rec.description === "string" && rec.description.trim()
      ? rec.description.trim()
      : undefined;
    out.push({ name, ...(description ? { description } : {}), source: "extension" });
  }
  return out;
}

function contentBlockToText(content: unknown): string {
  if (!content || typeof content !== "object") return "";
  const block = content as { type?: string; text?: string; uri?: string; name?: string; resource?: { uri?: string; text?: string } };
  if (block.type === "text" && typeof block.text === "string") return block.text;
  if (block.type === "resource_link" && (block.name || block.uri)) return `[${block.name || block.uri}]`;
  if (block.type === "resource" && block.resource) {
    if (typeof block.resource.text === "string" && block.resource.text) return block.resource.text;
    if (typeof block.resource.uri === "string" && block.resource.uri) return `[${block.resource.uri}]`;
  }
  return "";
}

export function contentBlockToUserBlock(content: unknown): (TextContent | ImageContent) | null {
  if (!content || typeof content !== "object") return null;
  const block = content as {
    type?: unknown;
    text?: unknown;
    data?: unknown;
    mimeType?: unknown;
    uri?: unknown;
    name?: unknown;
    source?: { type?: unknown; media_type?: unknown; data?: unknown };
    resource?: { uri?: unknown; text?: unknown };
  };
  if (block.type === "image") {
    if (typeof block.data === "string" && block.data.length > 0 && typeof block.mimeType === "string" && block.mimeType) {
      return { type: "image", source: { type: "base64", media_type: block.mimeType, data: block.data } };
    }
    if (
      block.source && typeof block.source === "object"
      && typeof block.source.data === "string" && block.source.data.length > 0
      && typeof block.source.media_type === "string" && block.source.media_type
    ) {
      return { type: "image", source: { type: "base64", media_type: block.source.media_type, data: block.source.data } };
    }
  }
  const text = contentBlockToText(content);
  if (text) return { type: "text", text };
  return null;
}

function toolCallContentToString(items: unknown): string {
  if (!Array.isArray(items)) return "";
  const parts: string[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const obj = item as { type?: string; content?: unknown; path?: string; newText?: string; oldText?: string };
    if (obj.type === "content" && obj.content) {
      const txt = contentBlockToText(obj.content);
      if (txt) parts.push(txt);
    } else if (obj.type === "diff" && typeof obj.path === "string") {
      parts.push(`[diff] ${obj.path}`);
    } else if (obj.type === "terminal" && typeof (obj as { terminalId?: unknown }).terminalId === "string") {
      parts.push(`[terminal:${String((obj as { terminalId?: unknown }).terminalId)}]`);
    }
  }
  return parts.join("\n");
}

function mapToolOutputText(rawOutput: unknown, contentItems: unknown): string {
  const fromContent = toolCallContentToString(contentItems);
  if (fromContent) return fromContent;
  if (typeof rawOutput === "string") return rawOutput;
  if (rawOutput && typeof rawOutput === "object") {
    const record = rawOutput as Record<string, unknown>;
    if (typeof record.output === "string") return record.output;
    if (typeof record.stdout === "string" || typeof record.stderr === "string") {
      return [record.stdout, record.stderr].filter((v): v is string => typeof v === "string" && v.length > 0).join("\n");
    }
    try {
      return JSON.stringify(rawOutput, null, 2);
    } catch {
      return String(rawOutput);
    }
  }
  return "";
}

export function normalizeAcpStopReason(stopReason: string | undefined): string {
  switch (stopReason) {
    case "end_turn":
      return "stop";
    case "max_tokens":
      return "length";
    case "cancelled":
      return "aborted";
    default:
      return stopReason || "stop";
  }
}

function readFiniteTokenNumber(...vals: unknown[]): number {
  for (const v of vals) {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  }
  return 0;
}

export function mapAcpUsage(raw: unknown): AgentUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const input = readFiniteTokenNumber(u.inputTokens, u.input_tokens, u.promptTokens, u.prompt_tokens, u.input);
  const output = readFiniteTokenNumber(u.outputTokens, u.output_tokens, u.completionTokens, u.completion_tokens, u.output);
  const cacheRead = readFiniteTokenNumber(u.cachedReadTokens, u.cached_read_tokens, u.cacheReadTokens, u.cache_read_tokens, u.cachedInputTokens, u.cacheRead);
  const cacheWrite = readFiniteTokenNumber(u.cachedWriteTokens, u.cached_write_tokens, u.cacheWriteTokens, u.cache_write_tokens, u.cacheWrite);
  const totalTokens = readFiniteTokenNumber(u.totalTokens, u.total_tokens) || (input + output + cacheRead + cacheWrite);
  if (totalTokens <= 0 && input <= 0 && output <= 0) return undefined;
  const rawCost = u.cost && typeof u.cost === "object" && !Array.isArray(u.cost)
    ? (u.cost as Record<string, unknown>)
    : null;
  const cTotal = rawCost ? readFiniteTokenNumber(rawCost.total) : 0;
  const cost = cTotal > 0 && rawCost
    ? {
        input: readFiniteTokenNumber(rawCost.input),
        output: readFiniteTokenNumber(rawCost.output),
        cacheRead: readFiniteTokenNumber(rawCost.cacheRead),
        cacheWrite: readFiniteTokenNumber(rawCost.cacheWrite),
        total: cTotal,
      }
    : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    cost,
  };
}

export interface AcpProjectedEvent {
  type: string;
  [key: string]: unknown;
}

/**
 * Assemble ACP `session/update` notifications into both durable transcript
 * `AgentMessage[]` snapshots (for history replay / getMessages) and incremental
 * AWP SSE events (for live turns).
 *
 * Splits assistant steps across tool-call boundaries so multi-step turns stay
 * strictly chronological and model generation speed excludes tool runtimes.
 */
/**
 * Ported from T3 Code (AntigravityProtocol.ts): agy acp reports run_command
 * as status="completed" even when exitCode !== 0.
 */
export function extractAcpToolExitCode(rawOutput: unknown, outputText: string): number | null {
  if (rawOutput && typeof rawOutput === "object" && !Array.isArray(rawOutput)) {
    const rec = rawOutput as Record<string, unknown>;
    for (const key of ["exitCode", "exit_code", "returnCode", "return_code"]) {
      const val = rec[key];
      if (typeof val === "number" && Number.isInteger(val)) return val;
    }
    const meta = rec._meta;
    if (meta && typeof meta === "object" && !Array.isArray(meta)) {
      const m = meta as Record<string, unknown>;
      for (const key of ["exitCode", "exit_code"]) {
        const val = m[key];
        if (typeof val === "number" && Number.isInteger(val)) return val;
      }
    }
  }
  if (outputText) {
    const m = /^Command exited with code (-?\d+)\b/m.exec(outputText);
    if (m) {
      const code = Number(m[1]);
      if (Number.isInteger(code)) return code;
    }
  }
  return null;
}

export class AcpTranscriptAssembler {
  messages: AgentMessage[] = [];
  activeAssistant: AssistantMessage | null = null;
  private toolResultByCallId = new Map<string, ToolResultMessage>();
  private modelId: string;
  private hasToolsInActiveAssistant = false;
  private activeMessageId: string | null = null;
  private activeToolStartedAt = 0;

  constructor(initialModelId = "antigravity") {
    this.modelId = initialModelId;
  }

  setModelId(modelId: string): void {
    if (modelId.trim()) this.modelId = modelId.trim();
  }

  reset(): void {
    this.messages = [];
    this.activeAssistant = null;
    this.toolResultByCallId.clear();
    this.hasToolsInActiveAssistant = false;
    this.activeMessageId = null;
    this.activeToolStartedAt = 0;
  }

  hydrateSettledMessages(messages: readonly AgentMessage[]): void {
    this.reset();
    for (const msg of messages) {
      if (!msg || typeof msg !== "object") continue;
      if (msg.role === "toolResult") {
        const clone: ToolResultMessage = {
          ...msg,
          inProgress: false,
          content: Array.isArray(msg.content) ? msg.content.map((b) => ({ ...b })) : [],
        };
        if (clone.toolCallId) this.toolResultByCallId.set(clone.toolCallId, clone);
        this.messages.push(clone);
      } else {
        this.messages.push(msg);
      }
    }
  }

  private normalizePromptText(text: string): string {
    return text.replace(/\s+/g, " ").trim();
  }

  private assistantHasVisibleReply(msg: AssistantMessage): boolean {
    return (msg.content ?? []).some(
      (b) => (b.type === "text" && b.text.trim().length > 0) || b.type === "image",
    );
  }

  private markPendingToolResultsDone(emitLive = false, events?: AcpProjectedEvent[]): void {
    for (const tr of this.toolResultByCallId.values()) {
      if (tr.inProgress) {
        tr.inProgress = false;
        if (emitLive && events) {
          events.push({
            type: "tool_execution_end",
            toolCallId: tr.toolCallId,
            toolName: tr.toolName,
            isError: Boolean(tr.isError),
            result: tr.content,
          });
        }
      }
    }
  }

  private findLastAssistantInCurrentTurn(exclude?: AssistantMessage | null): AssistantMessage | null {
    for (let i = this.messages.length - 1; i >= 0; i -= 1) {
      const m = this.messages[i];
      if (!m) continue;
      if (m.role === "user") break;
      if (m.role === "assistant" && m !== exclude) return m;
    }
    return null;
  }

  private sealActiveAssistant(
    stopReason: string,
    emitLive: boolean,
    events: AcpProjectedEvent[],
    completedAt?: number,
  ): AssistantMessage | null {
    const prev = this.activeAssistant;
    if (!prev) return null;
    if (this.hasToolsInActiveAssistant) {
      this.markPendingToolResultsDone(emitLive, events);
    }
    prev.stopReason = stopReason;
    const resolvedCompletedAt = completedAt ?? (
      this.hasToolsInActiveAssistant && this.activeToolStartedAt > 0
        ? this.activeToolStartedAt
        : (emitLive ? Date.now() : undefined)
    );
    if (resolvedCompletedAt !== undefined) {
      prev.completedAt = resolvedCompletedAt;
    }
    if (emitLive) {
      events.push({ type: "message_end", message: prev });
    }
    this.activeAssistant = null;
    this.hasToolsInActiveAssistant = false;
    this.activeMessageId = null;
    this.activeToolStartedAt = 0;
    return prev;
  }

  private maybeSplitStepForIncomingContent(
    incomingMessageId: string | null | undefined,
    emitLive: boolean,
    events: AcpProjectedEvent[],
  ): void {
    if (!this.activeAssistant) return;
    const msgIdChanged = Boolean(
      incomingMessageId
      && this.activeMessageId
      && incomingMessageId !== this.activeMessageId,
    );
    if (this.hasToolsInActiveAssistant || msgIdChanged) {
      this.sealActiveAssistant(
        this.hasToolsInActiveAssistant ? "toolUse" : "stop",
        emitLive,
        events,
      );
    }
  }

  beginUserTurn(
    text: string,
    images?: Array<{ mimeType: string; data: string }>,
    emitLive = true,
    meta?: { requestId?: string; entryId?: string; queuedMessages?: unknown; timestamp?: number },
  ): AcpProjectedEvent[] {
    this.activeAssistant = null;
    this.hasToolsInActiveAssistant = false;
    this.activeMessageId = null;
    this.activeToolStartedAt = 0;
    const content: Array<TextContent | ImageContent> = [];
    if (text) content.push({ type: "text", text });
    for (const img of images ?? []) {
      content.push({ type: "image", source: { type: "base64", media_type: img.mimeType, data: img.data } });
    }
    const userMsg: AgentMessage = {
      role: "user",
      content: content.length === 1 && content[0].type === "text" ? content[0].text : content,
      timestamp: meta?.timestamp ?? Date.now(),
    };
    const entryIndex = this.messages.length;
    this.messages.push(userMsg);
    if (!emitLive) return [];
    const entryId = meta?.entryId ?? `acp-${entryIndex}`;
    return [
      {
        type: "message_start",
        message: userMsg,
        ...(meta?.requestId ? { requestId: meta.requestId } : {}),
      },
      {
        type: "message_end",
        message: userMsg,
        entryId,
        ...(meta?.requestId ? { requestId: meta.requestId } : {}),
        ...(meta?.queuedMessages !== undefined ? { queuedMessages: meta.queuedMessages } : {}),
      },
    ];
  }

  private ensureAssistant(emitLive: boolean, events: AcpProjectedEvent[]): AssistantMessage {
    if (!this.activeAssistant) {
      const msg: AssistantMessage = {
        role: "assistant",
        provider: ACP_PROVIDER_ID,
        model: this.modelId,
        content: [],
        timestamp: emitLive ? Date.now() : 0,
      };
      this.activeAssistant = msg;
      this.hasToolsInActiveAssistant = false;
      this.activeToolStartedAt = 0;
      this.messages.push(msg);
      if (emitLive) events.push({ type: "message_start", message: msg });
    }
    return this.activeAssistant;
  }

  finishReplay(): void {
    const events: AcpProjectedEvent[] = [];
    this.markPendingToolResultsDone();
    this.sealActiveAssistant("stop", false, events);
  }

  rehydrateFromJournal(journal: AcpSessionJournalV1 | null): Record<string, string> {
    const promptEntryIds: Record<string, string> = {};
    if (!journal) return promptEntryIds;

    const userIndices: number[] = [];
    for (let i = 0; i < this.messages.length; i += 1) {
      if (this.messages[i]?.role === "user") userIndices.push(i);
    }
    const journalTurns = journal.userTurns ?? [];
    const usedJournalIndices = new Set<number>();
    for (let t = 0; t < userIndices.length; t += 1) {
      const msgIdx = userIndices[t];
      const msg = this.messages[msgIdx];
      if (!msg || msg.role !== "user") continue;
      const msgText = typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content.filter((b): b is TextContent => b.type === "text").map((b) => b.text).join("")
          : "";
      const normMsg = this.normalizePromptText(msgText);
      const matchesTurnText = (candidateText: string, hasImgs: boolean): boolean => {
        const normCand = this.normalizePromptText(candidateText);
        if (normMsg) return normCand === normMsg;
        return !normCand && hasImgs;
      };
      let matchIdx = journalTurns.findIndex(
        (c, ci) => !usedJournalIndices.has(ci) && c.turnIndex === t && matchesTurnText(c.text, Boolean(c.images?.length)),
      );
      if (matchIdx < 0 && normMsg) {
        matchIdx = journalTurns.findIndex(
          (c, ci) => !usedJournalIndices.has(ci) && this.normalizePromptText(c.text) === normMsg,
        );
      }
      if (matchIdx < 0 && !normMsg) {
        matchIdx = journalTurns.findIndex(
          (c, ci) => !usedJournalIndices.has(ci) && !this.normalizePromptText(c.text) && Boolean(c.images?.length),
        );
      }
      if (matchIdx < 0) continue;
      usedJournalIndices.add(matchIdx);
      const jTurn = journalTurns[matchIdx];
      if (jTurn.timestamp) msg.timestamp = jTurn.timestamp;
      if (jTurn.requestId) promptEntryIds[jTurn.requestId] = `acp-${msgIdx}`;
      const hasImageAlready = Array.isArray(msg.content) && msg.content.some((b) => b.type === "image");
      if (!hasImageAlready && jTurn.images && jTurn.images.length > 0) {
        const nextContent: Array<TextContent | ImageContent> = [];
        if (msgText) nextContent.push({ type: "text", text: msgText });
        for (const img of jTurn.images) {
          nextContent.push({ type: "image", source: { type: "base64", media_type: img.mimeType, data: img.data } });
        }
        msg.content = nextContent;
      }
    }

    const turnMetrics = journal.turnMetrics ?? [];
    if (turnMetrics.length > 0) {
      const turnAssistants: Array<{ turnIdx: number; userMsg?: AgentMessage; assistants: AssistantMessage[] }> = [];
      let currentTurnIdx = -1;
      let currentUserMsg: AgentMessage | undefined;
      let currentList: AssistantMessage[] = [];
      for (const msg of this.messages) {
        if (msg.role === "user") {
          if (currentTurnIdx >= 0 && currentList.length > 0) {
            turnAssistants.push({ turnIdx: currentTurnIdx, userMsg: currentUserMsg, assistants: currentList });
          }
          currentTurnIdx += 1;
          currentUserMsg = msg;
          currentList = [];
        } else if (msg.role === "assistant") {
          currentList.push(msg);
        }
      }
      if (currentTurnIdx >= 0 && currentList.length > 0) {
        turnAssistants.push({ turnIdx: currentTurnIdx, userMsg: currentUserMsg, assistants: currentList });
      }
      for (const item of turnAssistants) {
        const metric = turnMetrics.find((m) => m.turnIndex === item.turnIdx);
        if (!metric) continue;
        const userMsg = item.userMsg;
        if (userMsg && !(typeof userMsg.timestamp === "number" && userMsg.timestamp > 0) && metric.startedAt && metric.startedAt > 0) {
          userMsg.timestamp = metric.startedAt;
        }
        const turnStart = (metric.startedAt && metric.startedAt > 0 ? metric.startedAt : 0)
          || (userMsg && typeof userMsg.timestamp === "number" && userMsg.timestamp > 0 ? userMsg.timestamp : 0);
        const finalAssistant = item.assistants[item.assistants.length - 1]!;
        if (metric.modelId) {
          for (const step of item.assistants) step.model = metric.modelId;
        }
        if (metric.usage) {
          const prevCost = finalAssistant.usage?.cost?.total ?? 0;
          const nextCost = metric.usage.cost?.total ?? 0;
          if (!finalAssistant.usage || (prevCost <= 0 && nextCost > 0)) {
            finalAssistant.usage = metric.usage;
          }
          for (let i = 0; i < item.assistants.length - 1; i += 1) {
            const step = item.assistants[i]!;
            if (!step.usage) {
              step.usage = {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              };
            }
          }
        }
        if (turnStart > 0) {
          for (let i = 0; i < item.assistants.length - 1; i += 1) {
            const step = item.assistants[i]!;
            if (!(typeof step.timestamp === "number" && step.timestamp > 0)) {
              step.timestamp = turnStart;
            }
          }
        }
        if (metric.startedAt && metric.startedAt > 0) {
          finalAssistant.timestamp = metric.startedAt;
        } else if (!(typeof finalAssistant.timestamp === "number" && finalAssistant.timestamp > 0) && turnStart > 0) {
          finalAssistant.timestamp = turnStart;
        }
        if (metric.completedAt && metric.completedAt > 0) {
          finalAssistant.completedAt = metric.completedAt;
        }
        if (metric.generationDurationMs && metric.generationDurationMs > 0) {
          finalAssistant.generationDurationMs = metric.generationDurationMs;
        }
        if (metric.decodeDurationMs && metric.decodeDurationMs > 0) {
          finalAssistant.decodeDurationMs = metric.decodeDurationMs;
        }
        if (metric.decodeOutputTokens && metric.decodeOutputTokens > 0) {
          finalAssistant.decodeOutputTokens = metric.decodeOutputTokens;
        }
        if (metric.ttftMs && metric.ttftMs > 0) {
          finalAssistant.ttftMs = metric.ttftMs;
        }
        if (metric.generationStepCount && metric.generationStepCount > 0) {
          finalAssistant.generationStepCount = metric.generationStepCount;
        }
      }
    }

    return promptEntryIds;
  }

  applyUpdate(update: acp.SessionUpdate, emitLive = true): AcpProjectedEvent[] {
    const events: AcpProjectedEvent[] = [];
    switch (update.sessionUpdate) {
      case "user_message_chunk": {
        if (emitLive) break;
        this.markPendingToolResultsDone();
        const lastMsg = this.messages.at(-1);
        if (this.activeAssistant || (lastMsg && lastMsg.role !== "user")) {
          const prevStop = this.activeAssistant && !this.assistantHasVisibleReply(this.activeAssistant)
            ? "toolUse"
            : "stop";
          this.sealActiveAssistant(prevStop, false, events);
        }
        const userBlock = contentBlockToUserBlock(update.content);
        if (!userBlock) break;
        const last = this.messages.at(-1);
        if (!this.activeAssistant && last?.role === "user") {
          if (userBlock.type === "text") {
            if (typeof last.content === "string") last.content += userBlock.text;
            else {
              const lastText = last.content.at(-1);
              if (lastText?.type === "text") lastText.text += userBlock.text;
              else last.content.push(userBlock);
            }
          } else {
            if (typeof last.content === "string") {
              last.content = last.content ? [{ type: "text", text: last.content }, userBlock] : [userBlock];
            } else {
              last.content.push(userBlock);
            }
          }
        } else {
          this.activeAssistant = null;
          this.messages.push({
            role: "user",
            content: userBlock.type === "text" ? userBlock.text : [userBlock],
            timestamp: 0,
          });
        }
        break;
      }

      case "agent_thought_chunk": {
        const chunk = contentBlockToText(update.content);
        if (!chunk) break;
        const incomingId = (update as { messageId?: string | null }).messageId;
        this.maybeSplitStepForIncomingContent(incomingId, emitLive, events);
        const assistant = this.ensureAssistant(emitLive, events);
        if (incomingId) this.activeMessageId = incomingId;
        const lastBlock = assistant.content.at(-1);
        let contentIndex: number;
        if (lastBlock && lastBlock.type === "thinking") {
          lastBlock.thinking += chunk;
          contentIndex = assistant.content.length - 1;
        } else {
          assistant.content.push({ type: "thinking", thinking: chunk });
          contentIndex = assistant.content.length - 1;
        }
        if (emitLive) {
          events.push({
            type: "message_update",
            message: assistant,
            assistantMessageEvent: { type: "thinking_delta", delta: chunk, contentIndex },
          });
        }
        break;
      }

      case "agent_message_chunk": {
        const chunk = contentBlockToText(update.content);
        if (!chunk) break;
        const incomingId = (update as { messageId?: string | null }).messageId;
        this.maybeSplitStepForIncomingContent(incomingId, emitLive, events);
        const assistant = this.ensureAssistant(emitLive, events);
        if (incomingId) this.activeMessageId = incomingId;
        const lastBlock = assistant.content.at(-1);
        let contentIndex: number;
        if (lastBlock && lastBlock.type === "text") {
          lastBlock.text += chunk;
          contentIndex = assistant.content.length - 1;
        } else {
          assistant.content.push({ type: "text", text: chunk });
          contentIndex = assistant.content.length - 1;
        }
        if (emitLive) {
          events.push({
            type: "message_update",
            message: assistant,
            assistantMessageEvent: { type: "text_delta", delta: chunk, contentIndex },
          });
        }
        break;
      }

      case "tool_call": {
        const assistant = this.ensureAssistant(emitLive, events);
        const toolName = (update.name || update.kind || update.title || "tool").trim();
        const input = (update.rawInput && typeof update.rawInput === "object" && !Array.isArray(update.rawInput))
          ? (update.rawInput as Record<string, unknown>)
          : { ...(update.title ? { title: update.title } : {}) };
        const block: ToolCallContent = {
          type: "toolCall",
          toolCallId: update.toolCallId,
          toolName,
          input,
        };
        assistant.content.push(block);
        this.hasToolsInActiveAssistant = true;
        if (emitLive && !this.activeToolStartedAt) {
          this.activeToolStartedAt = Date.now();
          if (!assistant.completedAt) assistant.completedAt = this.activeToolStartedAt;
        }
        const outputText = mapToolOutputText(update.rawOutput, update.content);
        const exitCode = extractAcpToolExitCode(update.rawOutput, outputText);
        const tr: ToolResultMessage = {
          role: "toolResult",
          toolCallId: update.toolCallId,
          toolName,
          content: outputText ? [{ type: "text", text: outputText }] : [],
          isError: update.status === "failed" || (update.status === "completed" && exitCode !== null && exitCode !== 0),
          inProgress: update.status !== "completed" && update.status !== "failed",
          timestamp: emitLive ? Date.now() : 0,
        };
        this.toolResultByCallId.set(update.toolCallId, tr);
        this.messages.push(tr);
        if (emitLive) {
          events.push({ type: "message_update", message: assistant });
          events.push({
            type: "tool_execution_start",
            toolCallId: update.toolCallId,
            toolName,
            args: input,
          });
        }
        break;
      }

      case "tool_call_update": {
        const assistant = this.ensureAssistant(emitLive, events);
        const existingCall = assistant.content.find(
          (b): b is ToolCallContent => b.type === "toolCall" && b.toolCallId === update.toolCallId,
        );
        const toolName = (update.name || existingCall?.toolName || update.title || "tool").trim();
        if (existingCall && update.rawInput && typeof update.rawInput === "object" && !Array.isArray(update.rawInput)) {
          existingCall.input = update.rawInput as Record<string, unknown>;
        }
        let tr = this.toolResultByCallId.get(update.toolCallId);
        const outputText = mapToolOutputText(update.rawOutput, update.content);
        const done = update.status === "completed" || update.status === "failed";
        const exitCode = done ? extractAcpToolExitCode(update.rawOutput, outputText) : null;
        const isError = update.status === "failed" || (update.status === "completed" && exitCode !== null && exitCode !== 0);
        if (!tr) {
          this.hasToolsInActiveAssistant = true;
          if (emitLive && !this.activeToolStartedAt) {
            this.activeToolStartedAt = Date.now();
            if (!assistant.completedAt) assistant.completedAt = this.activeToolStartedAt;
          }
          tr = {
            role: "toolResult",
            toolCallId: update.toolCallId,
            toolName,
            content: outputText ? [{ type: "text", text: outputText }] : [],
            isError,
            inProgress: !done,
            timestamp: emitLive ? Date.now() : 0,
          };
          this.toolResultByCallId.set(update.toolCallId, tr);
          this.messages.push(tr);
        } else {
          if (outputText) tr.content = [{ type: "text", text: outputText }];
          tr.isError = isError;
          tr.inProgress = !done;
          if (emitLive) tr.timestamp = Date.now();
        }
        if (emitLive) {
          events.push({
            type: done ? "tool_execution_end" : "tool_execution_update",
            toolCallId: update.toolCallId,
            toolName,
            isError,
            partialResult: outputText ? [{ type: "text", text: outputText }] : [],
            result: outputText ? [{ type: "text", text: outputText }] : [],
          });
        }
        break;
      }

      case "plan":
      case "plan_update": {
        const entries = (update as { entries?: Array<{ content?: string; status?: string }> }).entries;
        if (Array.isArray(entries) && entries.length > 0) {
          const summary = entries
            .map((e) => `- [${e.status === "completed" ? "x" : e.status === "in_progress" ? "~" : " "}] ${e.content ?? ""}`)
            .join("\n");
          const assistant = this.ensureAssistant(emitLive, events);
          const textBlock: AssistantContentBlock = { type: "thinking", thinking: `计划进度:\n${summary}` };
          assistant.content.push(textBlock);
          if (emitLive) events.push({ type: "message_update", message: assistant });
        }
        break;
      }

      case "plan_removed": {
        if (emitLive) {
          events.push({ type: "plan_removed" });
        }
        break;
      }

      case "notice": {
        const n = update as { message?: unknown; text?: unknown; level?: unknown; kind?: unknown };
        const msg = typeof n.message === "string" ? n.message.trim() : typeof n.text === "string" ? n.text.trim() : "";
        if (msg && emitLive) {
          const lvl = String(n.level || n.kind || "info").toLowerCase();
          events.push({
            type: "notice",
            message: msg,
            noticeType: lvl === "error" || lvl === "warning" ? lvl : "info",
          });
        }
        break;
      }

      case "compaction_update": {
        const cu = update as { status?: unknown; state?: unknown; phase?: unknown };
        const phase = String(cu.status || cu.state || cu.phase || "").toLowerCase();
        if (emitLive) {
          if (phase === "started" || phase === "running" || phase === "in_progress") {
            events.push({ type: "auto_compaction_start" });
          } else {
            events.push({ type: "auto_compaction_end", result: update });
          }
        }
        break;
      }

      case "compaction_summary_chunk": {
        const chunk = contentBlockToText((update as { content?: unknown }).content);
        if (!chunk) break;
        const assistant = this.ensureAssistant(emitLive, events);
        const lastBlock = assistant.content.at(-1);
        if (lastBlock && lastBlock.type === "thinking") {
          lastBlock.thinking += chunk;
        } else {
          assistant.content.push({ type: "thinking", thinking: `上下文压缩摘要:\n${chunk}` });
        }
        if (emitLive) events.push({ type: "message_update", message: assistant });
        break;
      }

      case "session_message":
      case "session_message_chunk": {
        const rawText = typeof (update as unknown as { text?: unknown }).text === "string"
          ? (update as unknown as { text: string }).text
          : contentBlockToText((update as { content?: unknown }).content);
        if (!rawText) break;
        const assistant = this.ensureAssistant(emitLive, events);
        const lastBlock = assistant.content.at(-1);
        let contentIndex: number;
        if (lastBlock && lastBlock.type === "text") {
          lastBlock.text += rawText;
          contentIndex = assistant.content.length - 1;
        } else {
          assistant.content.push({ type: "text", text: rawText });
          contentIndex = assistant.content.length - 1;
        }
        if (emitLive) {
          events.push({
            type: "message_update",
            message: assistant,
            assistantMessageEvent: { type: "text_delta", delta: rawText, contentIndex },
          });
        }
        break;
      }

      default:
        break;
    }
    return events;
  }

  finalizeTurn(
    stopReason: string | undefined,
    usageRaw?: unknown,
    errorMessage?: string,
    emitLive = true,
    options?: {
      steered?: boolean;
      speedMetrics?: {
        generationDurationMs?: number;
        decodeDurationMs?: number;
        decodeOutputTokens?: number;
        ttftMs?: number;
        generationStepCount?: number;
      };
    },
  ): AcpProjectedEvent[] {
    const events: AcpProjectedEvent[] = [];
    this.markPendingToolResultsDone(emitLive, events);
    const mappedUsage = mapAcpUsage(usageRaw);
    const applySpeedMetrics = (target: AssistantMessage) => {
      const sm = options?.speedMetrics;
      if (!sm) return;
      if (sm.generationDurationMs && sm.generationDurationMs > 0) target.generationDurationMs = sm.generationDurationMs;
      if (sm.decodeDurationMs && sm.decodeDurationMs > 0) target.decodeDurationMs = sm.decodeDurationMs;
      if (sm.decodeOutputTokens && sm.decodeOutputTokens > 0) target.decodeOutputTokens = sm.decodeOutputTokens;
      if (sm.ttftMs && sm.ttftMs > 0) target.ttftMs = sm.ttftMs;
      if (sm.generationStepCount && sm.generationStepCount > 0) target.generationStepCount = sm.generationStepCount;
    };
    const seedEarlierTurnSteps = (attributed: AssistantMessage) => {
      for (let i = this.messages.length - 1; i >= 0; i -= 1) {
        const m = this.messages[i];
        if (!m) continue;
        if (m.role === "user") break;
        if (m.role === "assistant" && m !== attributed && !m.usage) {
          m.usage = {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          };
        }
      }
    };

    if (options?.steered) {
      if (this.activeAssistant) {
        const steeredStop = this.assistantHasVisibleReply(this.activeAssistant) ? "stop" : "toolUse";
        if (mappedUsage && this.activeAssistant.content.length === 0) {
          const prevAssistant = this.findLastAssistantInCurrentTurn(this.activeAssistant);
          if (prevAssistant && !prevAssistant.usage) {
            prevAssistant.usage = mappedUsage;
            applySpeedMetrics(prevAssistant);
            seedEarlierTurnSteps(prevAssistant);
          }
        }
        this.activeAssistant.stopReason = steeredStop;
        if (emitLive) {
          this.activeAssistant.completedAt = this.hasToolsInActiveAssistant && this.activeToolStartedAt > 0
            ? this.activeToolStartedAt
            : Date.now();
        }
        if (mappedUsage && this.activeAssistant.content.length > 0) {
          this.activeAssistant.usage = mappedUsage;
          applySpeedMetrics(this.activeAssistant);
          seedEarlierTurnSteps(this.activeAssistant);
        }
        if (emitLive) {
          events.push({ type: "message_end", message: this.activeAssistant });
        }
        this.activeAssistant = null;
        this.hasToolsInActiveAssistant = false;
        this.activeMessageId = null;
        this.activeToolStartedAt = 0;
      } else if (mappedUsage) {
        const prevAssistant = this.findLastAssistantInCurrentTurn();
        if (prevAssistant && !prevAssistant.usage) {
          prevAssistant.usage = mappedUsage;
          applySpeedMetrics(prevAssistant);
          seedEarlierTurnSteps(prevAssistant);
        }
      }
      return events;
    }

    const normalizedStop = errorMessage && (!stopReason || stopReason === "end_turn")
      ? "error"
      : normalizeAcpStopReason(stopReason);
    if (!this.activeAssistant && (errorMessage || normalizedStop !== "stop" || usageRaw)) {
      this.ensureAssistant(emitLive, events);
    }
    if (this.activeAssistant) {
      this.activeAssistant.stopReason = normalizedStop;
      if (emitLive) {
        this.activeAssistant.completedAt = this.hasToolsInActiveAssistant && this.activeToolStartedAt > 0
          ? this.activeToolStartedAt
          : Date.now();
      }
      if (errorMessage) this.activeAssistant.errorMessage = errorMessage;
      if (mappedUsage) {
        this.activeAssistant.usage = mappedUsage;
        applySpeedMetrics(this.activeAssistant);
        seedEarlierTurnSteps(this.activeAssistant);
      }
      if (emitLive) {
        events.push({ type: "message_end", message: this.activeAssistant });
      }
      this.activeAssistant = null;
      this.hasToolsInActiveAssistant = false;
      this.activeMessageId = null;
      this.activeToolStartedAt = 0;
    }
    return events;
  }
}

export function buildAcpPermissionUiRequest(
  requestId: string,
  params: acp.RequestPermissionRequest,
): ExtensionUiRequest {
  const toolTitle = params.toolCall?.title || params.toolCall?.name || params.toolCall?.kind || "工具执行";
  const optionLabels = (params.options ?? []).map((opt) => `${opt.name} [${opt.kind}]`);
  return {
    type: "extension_ui_request",
    id: requestId,
    method: "select",
    title: `Antigravity ACP 请求授权：${toolTitle}`,
    options: optionLabels.length > 0 ? optionLabels : ["拒绝 (reject_once)"],
    timeout: 120_000,
    expiresAt: Date.now() + 120_000,
  };
}

export function createElicitationUiRequest(
  requestId: string,
  params: { message?: unknown; mode?: unknown; url?: unknown; requestedSchema?: unknown },
): ExtensionUiRequest {
  const message = typeof params.message === "string" && params.message.trim()
    ? params.message.trim()
    : "Antigravity 需要额外输入";
  const schema = params.requestedSchema && typeof params.requestedSchema === "object"
    ? (params.requestedSchema as Record<string, unknown>)
    : null;
  const props = schema?.properties && typeof schema.properties === "object"
    ? (schema.properties as Record<string, unknown>)
    : null;
  const firstProp = props ? Object.values(props)[0] as Record<string, unknown> | undefined : undefined;
  const enumVals = Array.isArray(firstProp?.enum) ? firstProp.enum.filter((v): v is string => typeof v === "string") : [];
  if (enumVals.length > 0) {
    return {
      type: "extension_ui_request",
      id: requestId,
      method: "select",
      title: message,
      options: enumVals,
      timeout: 120_000,
      expiresAt: Date.now() + 120_000,
    };
  }
  const urlHint = params.mode === "url" && typeof params.url === "string" ? `\n打开链接: ${params.url}` : "";
  return {
    type: "extension_ui_request",
    id: requestId,
    method: "input",
    title: `${message}${urlHint}`,
    placeholder: "请输入回复内容…",
    timeout: 120_000,
    expiresAt: Date.now() + 120_000,
  };
}
export function deriveAcpSessionTitle(messages: readonly AgentMessage[]): string {
  for (const msg of messages) {
    if (!msg || msg.role !== "user") continue;
    const raw = typeof msg.content === "string"
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content
            .filter((b): b is TextContent => Boolean(b) && b.type === "text" && typeof b.text === "string")
            .map((b) => b.text)
            .join(" ")
        : "";
    const cleaned = raw
      .replace(/\[\[AWP_ATTACHED_FILES:[\s\S]*?\]\]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^[\s"'`“”‘’#>*\-:：，。！？、]+|[\s"'`“”‘’#>*\-:：，。！？、]+$/g, "");
    if (!cleaned) continue;
    const chars = Array.from(cleaned);
    const hasCjk = /[\u4e00-\u9fff]/.test(cleaned);
    const maxLen = hasCjk ? 24 : 48;
    return chars.length > maxLen ? `${chars.slice(0, maxLen - 1).join("")}…` : cleaned;
  }
  const hasAnyImage = messages.some(
    (m) => m?.role === "user" && Array.isArray(m.content) && m.content.some((b) => b?.type === "image"),
  );
  return hasAnyImage ? "图片对话分析" : "Antigravity 会话";
}
