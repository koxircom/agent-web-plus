"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// lib/session-history-worker-entry.ts
var import_node_worker_threads = require("node:worker_threads");
var import_node_crypto2 = require("node:crypto");
var import_node_fs2 = require("node:fs");

// lib/session-history-page-cache.ts
var HISTORY_CACHE_SCOPE = "pi-history-page-cache:v1:";
var MAX_PAGE_BYTES = 16 * 1024 * 1024;
var MAX_TOTAL_BYTES = 32 * 1024 * 1024;
var MAX_AGE_MS = 24 * 60 * 60 * 1e3;

// lib/session-revision.ts
var import_crypto = require("crypto");
var import_fs = require("fs");
function fileFingerprint(filePath) {
  try {
    const stats = (0, import_fs.statSync)(filePath);
    return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
  } catch {
    return "missing";
  }
}
function computeSessionRevision(parts) {
  if (parts.unstable) return null;
  try {
    const fp = parts.fingerprint ?? fileFingerprint(parts.filePath);
    if (fp === "missing" && !parts.sourceId.startsWith("runtime:")) {
      return null;
    }
    return (0, import_crypto.createHash)("sha1").update(JSON.stringify({
      fp,
      source: parts.sourceId,
      entries: parts.entryCount,
      latest: parts.latestEntryId,
      leaf: parts.leafId,
      gen: parts.generation,
      scope: parts.scopeKey
    })).digest("base64url").slice(0, 22);
  } catch {
    return null;
  }
}

// lib/session-tool-result.ts
var import_node_crypto = require("node:crypto");
var DEFERRED_TOOL_RESULT_MIN_BYTES = 4096;
function deferLargeToolResult(message, entryId) {
  if (message.inProgress || message.details?.kind === "pi-web-subagent") return message;
  const body = JSON.stringify([message.content, message.details ?? null]);
  if (Buffer.byteLength(JSON.stringify(message.content)) < DEFERRED_TOOL_RESULT_MIN_BYTES) return message;
  return {
    ...message,
    content: message.content.filter((block) => block.type === "image"),
    deferredResult: { entryId, revision: (0, import_node_crypto.createHash)("sha256").update(body).digest("hex") }
  };
}

// lib/normalize.ts
function isObject(val) {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}
function streamingRawInput(block) {
  if (typeof block.rawInput === "string") return block.rawInput;
  if (typeof block.partialJson === "string") return block.partialJson;
  if (typeof block.partialArgs === "string") return block.partialArgs;
  const customInput = isObject(block.customInput) ? block.customInput : null;
  const property = customInput && typeof customInput.property === "string" ? customInput.property : null;
  const args = isObject(block.arguments) ? block.arguments : null;
  return property && args && typeof args[property] === "string" ? args[property] : void 0;
}
function normalizeToolCallBlock(block, options = {}) {
  if (!isObject(block) || block.type !== "toolCall") return null;
  const normalized = {
    type: "toolCall",
    toolCallId: typeof block.toolCallId === "string" ? block.toolCallId : typeof block.id === "string" ? block.id : "",
    toolName: typeof block.toolName === "string" ? block.toolName : typeof block.name === "string" ? block.name : "",
    input: typeof block.input === "object" && block.input !== null && !Array.isArray(block.input) ? block.input : typeof block.arguments === "object" && block.arguments !== null && !Array.isArray(block.arguments) ? block.arguments : {}
  };
  const rawInput = options.includeStreamingRawInput ? streamingRawInput(block) : void 0;
  return rawInput === void 0 ? normalized : { ...normalized, rawInput };
}
function normalizeAssistantToolCalls(msg, options = {}) {
  if (msg.role !== "assistant") return msg;
  const content = msg.content;
  if (!Array.isArray(content)) return msg;
  const normalized = content.map((block) => {
    const result = normalizeToolCallBlock(block, options);
    return result ?? block;
  });
  return { ...msg, content: normalized };
}
function normalizeToolCalls(msg) {
  return normalizeAssistantToolCalls(msg);
}

// lib/ansi.ts
var ANSI_ESCAPE_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g;
var TUI_CURSOR_MARKER_RE = /\x1B_pi:c\x07/g;
function stripAnsi(text2) {
  if (!text2.includes("\x1B")) return text2;
  return text2.replace(TUI_CURSOR_MARKER_RE, "").replace(ANSI_ESCAPE_RE, "");
}

// lib/message-display.ts
var THINKING_PREVIEW_SOURCE_CHARS = 4e3;
function getThinkingPreview(thinking) {
  const head = stripAnsi(thinking.trimStart().slice(0, THINKING_PREVIEW_SOURCE_CHARS)).trimStart();
  return head.match(/^[^\r\n]{0,240}/u)?.[0].trimEnd() ?? "";
}

// lib/native-turn-duration.ts
function time(value) {
  const n = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function text(message) {
  return typeof message.content === "string" ? message.content : Array.isArray(message.content) ? message.content.map((item) => item.type === "text" ? item.text : "").join(" ").trim() : "";
}
function resumeInstruction(value) {
  const t = value.trim();
  return /^(继续|接着做|接着写|接着干|请继续|继续吧|接着完成|继续上面的任务|继续上面|好|继续推进|continue|go on|resume)$/i.test(t) || /^继续|^接着/i.test(t) && t.length <= 25;
}
function completedTime(message) {
  const started = time(message.timestamp);
  const completed = time(message.completedAt);
  return completed && (!started || completed >= started) ? completed : 0;
}
function isTerminal(message) {
  if (message.stopReason && message.stopReason !== "toolUse") return true;
  if (!Array.isArray(message.content)) return !message.stopReason;
  const calls = message.content.filter((block) => block.type === "toolCall");
  return message.content.length > 0 && (!calls.some((block) => block.toolName !== "select_quick_action" && block.toolName !== "ask_user") || calls.some((block) => block.toolName === "select_quick_action" || block.toolName === "ask_user"));
}
function elapsedToolSeconds(tools, turnStart, turnEnd, activeSec) {
  if (!tools.size) return 0;
  const ranges = [...tools.values()];
  if (ranges.some((item) => item.ambiguous || !item.start || item.end === null || item.end < item.start || item.start < turnStart || item.end > turnEnd)) return null;
  const sorted = ranges.map((item) => [item.start, item.end]).sort((a, b) => a[0] - b[0]);
  let sum = 0, start = sorted[0][0], end = sorted[0][1];
  for (const [nextStart, nextEnd] of sorted.slice(1)) {
    if (nextStart <= end) end = Math.max(end, nextEnd);
    else {
      sum += end - start;
      start = nextStart;
      end = nextEnd;
    }
  }
  const seconds = Math.round((sum + end - start) / 1e3);
  return seconds <= activeSec ? seconds : null;
}
function buildNativeTurnDurations(messages, entryIds, options) {
  const output = /* @__PURE__ */ new Map();
  const idCounts = /* @__PURE__ */ new Map();
  for (const id of entryIds) if (typeof id === "string" && id) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  let current = null;
  let firstGroup = true;
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === "user") {
    lastUserIndex = i;
    break;
  }
  const finalize = (atBoundary) => {
    if (!current || options.isRunning && current.lastUserIndex === lastUserIndex) return;
    const target = current.terminalAssistant ?? (atBoundary ? current.latestAssistant : null);
    const targetId = current.terminalAssistant ? current.terminalEntryId : atBoundary ? current.latestEntryId : null;
    if (!target || !targetId || idCounts.get(targetId) !== 1) return;
    const uTime = time(current.user.timestamp), started = time(target.timestamp), completed = completedTime(target);
    if (options.engine === "codex" && !completed) return;
    const aTime = completed || started;
    if (!uTime || !aTime || aTime < uTime) return;
    const totalSec = Math.max(1, Math.round((aTime - uTime) / 1e3));
    const pausedSec = Math.max(0, Math.min(totalSec, Math.round(current.pausedMs / 1e3)));
    const activeSec = Math.max(1, totalSec - pausedSec);
    const firstAt = time(current.firstAssistant?.timestamp) || started;
    const queueSec = Math.max(0, Math.min(totalSec, Math.round((firstAt - uTime) / 1e3)));
    const measuredTools = elapsedToolSeconds(current.tools, uTime, aTime, activeSec);
    output.set(targetId, {
      totalSec,
      activeSec,
      pausedSec,
      queueSec,
      steerCount: current.steerCount,
      interruptCount: current.interruptCount,
      uTime,
      aTime,
      toolCounts: Object.fromEntries(current.toolCounts),
      toolSec: measuredTools,
      thinkingSec: null,
      approximate: current.approximate || !completed || !started || !firstAt || !current.terminalAssistant
    });
  };
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    const id = typeof entryIds[index] === "string" && entryIds[index] ? entryIds[index] : null;
    if (message.role === "user") {
      const msgTime = time(message.timestamp), lastTime = time(current?.latestAssistant?.timestamp);
      const longGap = lastTime > 0 && msgTime > lastTime && msgTime - lastTime > 45e3;
      const steer = current && !current.hasTerminal && !current.aborted && !longGap;
      const resume = current && current.aborted && (resumeInstruction(text(message)) || !current.hasTerminal);
      if (steer && current) {
        current.steerCount += 1;
        current.lastUserIndex = index;
        current.approximate = true;
      } else if (resume && current?.aborted) {
        const abortAt = completedTime(current.aborted) || time(current.aborted.timestamp);
        if (msgTime > abortAt && abortAt > 0) current.pausedMs += msgTime - abortAt;
        current.aborted = null;
        current.hasTerminal = false;
        current.interruptCount += 1;
        current.lastUserIndex = index;
        current.approximate = true;
      } else {
        finalize(true);
        current = {
          user: message,
          firstAssistant: null,
          latestAssistant: null,
          latestEntryId: null,
          terminalAssistant: null,
          terminalEntryId: null,
          aborted: null,
          hasTerminal: false,
          steerCount: 0,
          interruptCount: 0,
          pausedMs: 0,
          toolCounts: /* @__PURE__ */ new Map(),
          tools: /* @__PURE__ */ new Map(),
          approximate: Boolean(options.hasEarlier && firstGroup),
          lastUserIndex: index
        };
        firstGroup = false;
      }
    } else if (message.role === "assistant" && current) {
      current.firstAssistant ??= message;
      current.latestAssistant = message;
      current.latestEntryId = id;
      for (const block of message.content ?? []) {
        if (block.type !== "toolCall") continue;
        const name = block.toolName || "tool";
        current.toolCounts.set(name, (current.toolCounts.get(name) ?? 0) + 1);
        const callId = block.toolCallId;
        if (typeof callId === "string" && callId) {
          if (current.tools.has(callId)) current.tools.get(callId).ambiguous = true;
          else current.tools.set(callId, { start: completedTime(message), end: null, ambiguous: false });
        } else current.tools.set(`missing:${index}:${current.tools.size}`, { start: 0, end: null, ambiguous: true });
      }
      if (message.stopReason === "aborted" || message.stopReason === "error") current.aborted = message;
      else if (isTerminal(message)) {
        current.terminalAssistant = message;
        current.terminalEntryId = id;
        current.hasTerminal = true;
        current.aborted = null;
      }
    } else if (message.role === "toolResult" && current) {
      const result = message;
      const interval = current.tools.get(result.toolCallId);
      if (interval && !result.inProgress) {
        if (interval.end !== null) interval.ambiguous = true;
        else interval.end = time(result.timestamp) || null;
      }
    }
  }
  finalize(false);
  return output;
}

// lib/token-cost-pricing.ts
var CURATED_MODEL_PRICING = {
  "gemini-4-hydrogen": { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0, source: "curated" },
  "gemini-4-argon": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "gemini-4-neon": { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0, source: "curated" },
  "gemini-4-carbon": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "gemini-3.8-flash-high": { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0, source: "curated" },
  "gemini-3.8-flash": { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0, source: "curated" },
  "gemini-2.0-flash": { input: 0.1, output: 0.4, cacheRead: 0.025, cacheWrite: 0.025, source: "curated" },
  "gemini-1.5-pro": { input: 1.25, output: 5, cacheRead: 0.3125, cacheWrite: 0.3125, source: "curated" },
  "deepseek-v4.1-flash": { input: 0.3, output: 1.2, cacheRead: 6e-3, cacheWrite: 0, source: "curated" },
  "deepseek-v4.1-flash-sg": { input: 0.3, output: 1.2, cacheRead: 6e-3, cacheWrite: 0, source: "curated" },
  "deepseek-v4-flash": { input: 0.27, output: 1.1, cacheRead: 6e-3, cacheWrite: 0, source: "curated" },
  "deepseek-flash": { input: 0.3, output: 1.2, cacheRead: 6e-3, cacheWrite: 0, source: "curated" },
  "deepseek-v4-pro": { input: 1.32, output: 3.96, cacheRead: 0.044, cacheWrite: 0, source: "curated" },
  "gpt-6.3-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10, source: "curated" },
  "gpt-6.2-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10, source: "curated" },
  "gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, source: "curated" },
  "gpt-6.1-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, source: "curated" },
  "gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25, source: "curated" },
  "gpt-6-astra": { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5, source: "curated" },
  "gpt-6-sol": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, source: "curated" },
  "gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, source: "curated" },
  "gpt-5.6-sol": { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5, source: "curated" },
  "gpt-5.6-terra": { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5, source: "curated" },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25, source: "curated" },
  "max-model": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, source: "curated" },
  "glm-5.4": { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0, source: "curated" },
  "glm-5.3": { input: 1, output: 3.2, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "glm-5.3-flash": { input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0, source: "curated" },
  "kimi-k3.1-pro": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "kimi-k3.1-pro-highspeed": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "kimi-k3": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 0, source: "curated" },
  "minimax-m4": { input: 0.8, output: 3.1, cacheRead: 0.055, cacheWrite: 0, source: "curated" },
  "minimax-m3.1-flash": { input: 0.15, output: 0.6, cacheRead: 0.015, cacheWrite: 0, source: "curated" },
  "grok-4.7": { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0, source: "curated" },
  "step-5": { input: 1, output: 2.7, cacheRead: 0.1, cacheWrite: 0, source: "curated" },
  "hy4std": { input: 0.834, output: 2.5, cacheRead: 0.042, cacheWrite: 0, source: "curated" },
  "hy4flash": { input: 0.07, output: 0.281, cacheRead: 3e-3, cacheWrite: 0, source: "curated" },
  "hy4-flash": { input: 0.07, output: 0.281, cacheRead: 3e-3, cacheWrite: 0, source: "curated" },
  "hy4flash-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
  "gemma-4-31b-it": { input: 0.13, output: 0.38, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "inkling-2-mini": { input: 0.08, output: 0.32, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "mimo-v2.6-flash": { input: 0.14, output: 0.28, cacheRead: 3e-3, cacheWrite: 0, source: "curated" },
  "qwen3.8-27b": { input: 0.4, output: 1.2, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "qwen3.8-flash-next": { input: 0.15, output: 0.47, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "qwen4-35b-a3b": { input: 0.06, output: 0.36, cacheRead: 3e-3, cacheWrite: 0, source: "curated" },
  "minicpm5-2b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
  "minicpm-v-4.7-1b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
  "minicpm-v-4.7-35b-a3b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" }
};
var SUFFIX_RE = /-(?:xhigh|minimal|thinking|medium|high|low|fast|sg)$/i;
function isPositivePricingRate(rate) {
  if (!rate) return false;
  return rate.input > 0 || rate.output > 0 || rate.cacheRead > 0 || rate.cacheWrite > 0;
}
function isExplicitFreeModel(modelId, provider) {
  const p = (provider ?? "").trim().toLowerCase();
  if (p === "sub2api_local" || p === "local" || p === "ollama") return true;
  const m = (modelId ?? "").trim().toLowerCase();
  return m.endsWith("-free") || m.endsWith(":free");
}
function candidateModelKeys(modelId, provider) {
  const raw = modelId.trim();
  if (!raw) return [];
  const lower = raw.toLowerCase();
  const base = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
  const baseLower = base.toLowerCase();
  const prov = (provider ?? "").trim();
  const provLower = prov.toLowerCase();
  const keys = [];
  const push = (k) => {
    if (k && !keys.includes(k)) keys.push(k);
  };
  if (prov) push(`${prov}/${base}`);
  if (provLower) push(`${provLower}/${baseLower}`);
  push(raw);
  push(lower);
  push(base);
  push(baseLower);
  let cur = baseLower;
  for (let i = 0; i < 3; i += 1) {
    const next = cur.replace(SUFFIX_RE, "");
    if (!next || next === cur) break;
    push(next);
    cur = next;
  }
  return keys;
}
function normalizeRate(raw) {
  if (!raw || typeof raw !== "object") return null;
  const r = raw;
  const input = r.input;
  const output = r.output;
  const cacheRead = r.cacheRead ?? 0;
  const cacheWrite = r.cacheWrite ?? 0;
  if (typeof input !== "number" || !Number.isFinite(input) || input < 0 || typeof output !== "number" || !Number.isFinite(output) || output < 0 || typeof cacheRead !== "number" || !Number.isFinite(cacheRead) || cacheRead < 0 || typeof cacheWrite !== "number" || !Number.isFinite(cacheWrite) || cacheWrite < 0) {
    return null;
  }
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...typeof r.free === "boolean" ? { free: r.free } : {},
    ...typeof r.source === "string" ? { source: r.source } : {},
    ...typeof r.provider === "string" ? { provider: r.provider } : {},
    ...typeof r.modelId === "string" ? { modelId: r.modelId } : {},
    ...typeof r.tiered === "boolean" ? { tiered: r.tiered } : {}
  };
}
function resolvePricingRateFromMap(modelsMap, modelId, provider) {
  const id = typeof modelId === "string" ? modelId.trim() : "";
  if (!id) return null;
  if (isExplicitFreeModel(id, provider)) {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" };
  }
  const keys = candidateModelKeys(id, provider);
  if (modelsMap && typeof modelsMap === "object") {
    const lowerIndex = /* @__PURE__ */ new Map();
    for (const [k, v] of Object.entries(modelsMap)) {
      const rate = normalizeRate(v);
      if (rate) lowerIndex.set(k.toLowerCase(), rate);
    }
    for (const key of keys) {
      const direct = normalizeRate(modelsMap[key]) ?? lowerIndex.get(key.toLowerCase()) ?? null;
      if (direct && (Boolean(direct.free) || isPositivePricingRate(direct))) return direct;
    }
  }
  for (const key of keys) {
    const curated = CURATED_MODEL_PRICING[key.toLowerCase()];
    if (curated) return curated;
  }
  return null;
}
function calculateTokenCostUsd(tokens, rate) {
  if (!tokens || !rate) return null;
  const input = typeof tokens.input === "number" && Number.isFinite(tokens.input) && tokens.input >= 0 ? tokens.input : 0;
  const output = typeof tokens.output === "number" && Number.isFinite(tokens.output) && tokens.output >= 0 ? tokens.output : 0;
  const cacheRead = typeof tokens.cacheRead === "number" && Number.isFinite(tokens.cacheRead) && tokens.cacheRead >= 0 ? tokens.cacheRead : 0;
  const cacheWrite = typeof tokens.cacheWrite === "number" && Number.isFinite(tokens.cacheWrite) && tokens.cacheWrite >= 0 ? tokens.cacheWrite : 0;
  const total = (input * rate.input + output * rate.output + cacheRead * rate.cacheRead + cacheWrite * rate.cacheWrite) / 1e6;
  return Number.isFinite(total) && total >= 0 ? total : null;
}

// lib/native-turn-usage.ts
function counts(raw, model, provider, resolveRate) {
  if (!raw || typeof raw !== "object") return null;
  const source = raw;
  const values = [source.input, source.output, source.cacheRead, source.cacheWrite];
  if (values.some((v) => typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)) return null;
  const total = source.totalTokens === void 0 ? values.reduce((sum, value) => sum + value, 0) : source.totalTokens;
  if (typeof total !== "number" || !Number.isSafeInteger(total) || total < Math.max(...values)) return null;
  const rawCost = typeof source.cost === "number" ? source.cost : source.cost && typeof source.cost === "object" ? source.cost.total : null;
  let cost = typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : null;
  let costEstimated = false;
  if ((cost === null || cost === 0) && total > 0 && resolveRate && model) {
    const rate = resolveRate(model, provider);
    if (rate && isPositivePricingRate(rate)) {
      const estimated = calculateTokenCostUsd(
        { input: values[0], output: values[1], cacheRead: values[2], cacheWrite: values[3] },
        rate
      );
      if (estimated !== null && estimated > 0) {
        cost = estimated;
        costEstimated = true;
      }
    }
  }
  return {
    input: values[0],
    output: values[1],
    cacheRead: values[2],
    cacheWrite: values[3],
    totalTokens: total,
    cost,
    ...costEstimated ? { costEstimated: true } : {}
  };
}
function isTerminal2(message) {
  if (message.stopReason && message.stopReason !== "toolUse") return true;
  if (!Array.isArray(message.content)) return !message.stopReason;
  const calls = message.content.filter((block) => Boolean(block) && block.type === "toolCall");
  return message.content.length > 0 && (!calls.some((block) => block.toolName !== "select_quick_action" && block.toolName !== "ask_user") || calls.some((block) => block.toolName === "select_quick_action" || block.toolName === "ask_user"));
}
function time2(value) {
  const n = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function messageText(message) {
  return typeof message.content === "string" ? message.content : Array.isArray(message.content) ? message.content.map((item) => item.type === "text" ? item.text : "").join(" ").trim() : "";
}
function resumes(value) {
  const t = value.trim();
  return /^(继续|接着做|接着写|接着干|请继续|继续吧|接着完成|继续上面的任务|继续上面|好|继续推进|continue|go on|resume)$/i.test(t) || /^继续|^接着/i.test(t) && t.length <= 25;
}
var DEFAULT_PROMPT_CACHE_TTL_MS = 5 * 60 * 1e3;
var EXTENDED_PROMPT_CACHE_TTL_MS = 60 * 60 * 1e3;
function resolvePromptCacheExpiresAt(step, parsed) {
  if (!step || typeof step !== "object") return null;
  const raw = step.usage && typeof step.usage === "object" ? step.usage : null;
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
  const stepTime = time2(step.timestamp);
  if (stepTime <= 0) return null;
  let ttlMs = DEFAULT_PROMPT_CACHE_TTL_MS;
  if (raw) {
    if (typeof raw.cacheTtlMs === "number" && Number.isFinite(raw.cacheTtlMs) && raw.cacheTtlMs > 0) {
      ttlMs = Math.floor(raw.cacheTtlMs);
    } else if (raw.cacheTtl === "1h") {
      ttlMs = EXTENDED_PROMPT_CACHE_TTL_MS;
    } else if (raw.cache_creation && typeof raw.cache_creation === "object") {
      const cc = raw.cache_creation;
      if (typeof cc.ephemeral_1h_input_tokens === "number" && cc.ephemeral_1h_input_tokens > 0) {
        ttlMs = EXTENDED_PROMPT_CACHE_TTL_MS;
      } else if (typeof cc.ephemeral_5m_input_tokens === "number" && cc.ephemeral_5m_input_tokens > 0) {
        ttlMs = DEFAULT_PROMPT_CACHE_TTL_MS;
      }
    }
  }
  return Math.floor(stepTime + ttlMs);
}
function buildNativeTurnUsages(messages, entryIds, options) {
  const output = /* @__PURE__ */ new Map();
  const ids = /* @__PURE__ */ new Map();
  for (const id of entryIds) if (typeof id === "string" && id) ids.set(id, (ids.get(id) ?? 0) + 1);
  let group = null;
  let first = true;
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "user") {
    lastUser = i;
    break;
  }
  const finalize = () => {
    if (!group || group.partial || group.ambiguous || group.aborted || !group.terminal || group.terminal !== group.latest || !group.terminalId || ids.get(group.terminalId) !== 1 || options.isRunning && group.lastUserIndex === lastUser) return;
    const stepValues = group.steps.map((step) => counts(step.usage, step.model, step.provider, options.resolveRate));
    if (!stepValues.length || stepValues.some((value) => !value)) return;
    const valid = stepValues;
    const sum = (key) => valid.reduce((total, value) => total + value[key], 0);
    const modelSet = new Set(group.steps.map((step) => step.model).filter(Boolean));
    const input = sum("input"), outputTokens = sum("output"), cacheRead = sum("cacheRead"), cacheWrite = sum("cacheWrite");
    const totalTokens = sum("totalTokens");
    if (![input, outputTokens, cacheRead, cacheWrite, totalTokens].every(Number.isSafeInteger)) return;
    let subagent = null;
    let subagentIncomplete = group.unmatchedChild;
    for (const child of group.children.values()) {
      if (child.ambiguous || !child.result) {
        subagentIncomplete = true;
        continue;
      }
      const details = child.result.details;
      if (!details || !Array.isArray(details.results) || !details.results.length) {
        subagentIncomplete = true;
        continue;
      }
      for (const item of details.results) {
        const record = item && typeof item === "object" ? item : null;
        const usageWithExplicitCost = record?.usage && typeof record.usage === "object" && typeof record.cost === "number" && Number.isFinite(record.cost) && record.cost >= 0 && record.usage.cost === void 0 ? { ...record.usage, cost: record.cost } : record?.usage;
        const value = counts(
          usageWithExplicitCost,
          typeof record?.model === "string" ? record.model : null,
          typeof record?.provider === "string" ? record.provider : null,
          options.resolveRate
        );
        if (!value) {
          subagentIncomplete = true;
          continue;
        }
        if (value.cost === null && typeof record?.cost === "number" && Number.isFinite(record.cost) && record.cost >= 0) value.cost = record.cost;
        subagent ??= { callCount: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0, items: [] };
        subagent.items.push({ ...value, agent: typeof record?.agent === "string" && record.agent ? record.agent : "\u5B50\u4EFB\u52A1", model: typeof record?.model === "string" && record.model ? record.model : null });
        subagent.callCount++;
        subagent.input += value.input;
        subagent.output += value.output;
        subagent.cacheRead += value.cacheRead;
        subagent.cacheWrite += value.cacheWrite;
        subagent.totalTokens += value.totalTokens;
        subagent.cost = subagent.cost === null || value.cost === null ? null : subagent.cost + value.cost;
        if (subagent.cost !== null && !Number.isFinite(subagent.cost)) subagent.cost = null;
        if (![subagent.input, subagent.output, subagent.cacheRead, subagent.cacheWrite, subagent.totalTokens].every(Number.isSafeInteger)) {
          subagent = null;
          subagentIncomplete = true;
        }
      }
    }
    const cost = valid.some((value) => value.cost === null) ? null : valid.reduce((total, value) => total + value.cost, 0);
    const costEstimated = valid.some((value) => Boolean(value.costEstimated));
    let promptCacheExpiresAt = null;
    for (let i = group.steps.length - 1; i >= 0; i--) {
      const candidate = resolvePromptCacheExpiresAt(group.steps[i], valid[i]);
      if (candidate !== null) {
        promptCacheExpiresAt = candidate;
        break;
      }
    }
    output.set(group.terminalId, {
      input,
      output: outputTokens,
      cacheRead,
      cacheWrite,
      totalTokens,
      cost: cost !== null && Number.isFinite(cost) ? cost : null,
      ...costEstimated ? { costEstimated: true } : {},
      stepCount: valid.length,
      toolStepCount: group.steps.filter((step) => step.content?.some((block) => block?.type === "toolCall")).length,
      model: modelSet.size === 1 && group.steps.every((step) => step.model) ? [...modelSet][0] : null,
      groupingInferred: group.groupingInferred,
      promptCacheExpiresAt,
      lastStep: counts(group.terminal.usage, group.terminal.model, group.terminal.provider, options.resolveRate),
      subagent,
      subagentIncomplete
    });
  };
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message.role === "user") {
      const msgTime = time2(message.timestamp), lastTime = time2(group?.latest?.timestamp);
      const longGap = lastTime > 0 && msgTime > lastTime && msgTime - lastTime > 45e3;
      const steering = group && !group.terminal && !group.aborted && !longGap;
      const resume = group && group.aborted && (resumes(messageText(message)) || !group.terminal);
      if (steering || resume) {
        if (group) {
          group.lastUserIndex = index;
          group.groupingInferred = true;
          if (resume) {
            group.aborted = null;
            group.terminal = null;
            group.terminalId = null;
          }
        }
      } else {
        finalize();
        group = { partial: Boolean(options.hasEarlier && first), lastUserIndex: index, latest: null, terminal: null, terminalId: null, aborted: null, steps: [], children: /* @__PURE__ */ new Map(), ambiguous: false, unmatchedChild: false, groupingInferred: false };
        first = false;
      }
    } else if (message.role === "assistant" && group) {
      group.latest = message;
      group.steps.push(message);
      const entryId = entryIds[index];
      if (!entryId || ids.get(entryId) !== 1) group.ambiguous = true;
      for (const block of message.content ?? []) if (block?.type === "toolCall" && (block.toolName === "Agent" || block.toolName === "subagent")) {
        const id = block.toolCallId;
        if (!id) {
          group.children.set(`missing:${index}:${group.children.size}`, { ambiguous: true });
          continue;
        }
        const previous = group.children.get(id);
        if (previous) previous.ambiguous = true;
        else group.children.set(id, { ambiguous: false });
      }
      if (message.stopReason === "aborted" || message.stopReason === "error") group.aborted = message;
      else if (isTerminal2(message)) {
        group.terminal = message;
        group.terminalId = entryIds[index] || null;
        group.aborted = null;
      }
    } else if (message.role === "toolResult" && group) {
      const child = group.children.get(message.toolCallId);
      if (child && !message.inProgress) {
        if (child.result) child.ambiguous = true;
        else child.result = message;
      } else if (!child && (message.toolName === "Agent" || message.toolName === "subagent")) group.unmatchedChild = true;
    }
  }
  finalize();
  return output;
}

// lib/enhancement-settings.generated.ts
var ENHANCEMENT_METADATA = {
  "stop-fast-response": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "user-message-reconcile": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "general-settings-dashboard": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "local-workspace",
    "moduleDefaultEnabled": true
  },
  "model-generation-speed": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "task-insights",
    "moduleDefaultEnabled": true
  },
  "turn-duration": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "task-insights",
    "moduleDefaultEnabled": true
  },
  "turn-number-indicator": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "task-insights",
    "moduleDefaultEnabled": true
  },
  "task-tool-auto-collapse": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "tool-card-layout-stability": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "subagent-dispatch-cards": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "subagent-model-override": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "subagent-dispatch",
    "moduleDefaultEnabled": true
  },
  "history-scroll-stability": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "session-scroll-restore": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "session-virtual-scroll": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "compaction-auto-collapse": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "pi-mail-auto-collapse": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "live-stopwatch": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "task-insights",
    "moduleDefaultEnabled": true
  },
  "model-scope-warning": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "safety-performance",
    "moduleDefaultEnabled": true
  },
  "quick-quote": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "selection-context",
    "moduleDefaultEnabled": true
  },
  "settings-tab-shortcuts": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "context-menu": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "thinking-persistence": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "preference-memory",
    "moduleDefaultEnabled": true
  },
  "enhancement-settings-archive": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "preference-memory",
    "moduleDefaultEnabled": true
  },
  "chat-scrollbar": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "native-message-font": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "turn-usage-total": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "task-insights",
    "moduleDefaultEnabled": true
  },
  "minimap-full-nav": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "esc-guard": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "safety-performance",
    "moduleDefaultEnabled": true
  },
  "mobile-enter-newline": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "composer-clean-placeholder": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "ask-user-web-native": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "ask-user-experience",
    "moduleDefaultEnabled": true
  },
  "project-status-indicator": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "background-attention",
    "moduleDefaultEnabled": true
  },
  "session-attention-sound": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "background-attention",
    "moduleDefaultEnabled": true
  },
  "session-attention-desktop": {
    "defaultEnabled": false,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "background-attention",
    "moduleDefaultEnabled": true
  },
  "quick-action-buttons": {
    "defaultEnabled": false,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "empty-send-continue": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "scroll-to-bottom": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "local-path-launcher": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "local-workspace",
    "moduleDefaultEnabled": true
  },
  "session-history-integrity": {
    "defaultEnabled": false,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "local-workspace",
    "moduleDefaultEnabled": true
  },
  "session-history-order-guard": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "local-workspace",
    "moduleDefaultEnabled": true
  },
  "session-memory-cache": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "local-workspace",
    "moduleDefaultEnabled": true
  },
  "usage-cost-dashboard": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "task-insights",
    "moduleDefaultEnabled": true
  },
  "cross-device-session-sync": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "local-workspace",
    "moduleDefaultEnabled": true
  },
  "code-block-scan-guard": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "safety-performance",
    "moduleDefaultEnabled": true
  },
  "session-pin-archive": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "session-section-headers": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "session-model-label": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "session-item-compact": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "session-tags": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "session-odoo-addons": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "session-dblclick-rename": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "composer-draft-cache": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "composer-file-paste": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "session-search-shortcut": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "session-search-project-folding": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "mobile-swipe-drawer": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "composer-image-zoom": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "codex-composer-layout": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "composer-model-reasoning-pill": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "running-model-switch": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "composer-queue-panel": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "composer-format-toggle": {
    "defaultEnabled": false,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "composer-compact-button": {
    "defaultEnabled": false,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "composer-tool-preset": {
    "defaultEnabled": false,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "composer-markdown-format": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "composer-modes": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "at-mention-plugins": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "composer-workflow",
    "moduleDefaultEnabled": true
  },
  "image-dblclick-preview": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "conversation-navigation",
    "moduleDefaultEnabled": true
  },
  "session-panel-binding": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "local-workspace",
    "moduleDefaultEnabled": true
  },
  "client-crash-diagnostics": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "safety-performance",
    "moduleDefaultEnabled": true
  },
  "streaming-thinking-guard": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "safety-performance",
    "moduleDefaultEnabled": true
  },
  "notification-center": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "notification-management",
    "moduleDefaultEnabled": true
  },
  "obsidian-markdown-viewer": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "local-workspace",
    "moduleDefaultEnabled": true
  },
  "excel-sheet-preview": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "local-workspace",
    "moduleDefaultEnabled": true
  },
  "workspace-picker-hover": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "local-workspace",
    "moduleDefaultEnabled": true
  },
  "session-batch-actions": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  },
  "pi-agent-update-notice": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "task-insights",
    "moduleDefaultEnabled": true
  },
  "pi-web-plus-branding": {
    "defaultEnabled": true,
    "alwaysOn": false,
    "alwaysOff": false,
    "moduleId": "local-workspace",
    "moduleDefaultEnabled": true
  },
  "collapsed-sidebar-session-title": {
    "defaultEnabled": false,
    "alwaysOn": false,
    "alwaysOff": true,
    "moduleId": "session-sidebar",
    "moduleDefaultEnabled": true
  }
};
function createFastPluginReader(storageGetter, metadata = ENHANCEMENT_METADATA) {
  let lastRaw;
  let parsedModern = null;
  const read = (key) => {
    try {
      const value = storageGetter(key);
      return value === void 0 ? null : value;
    } catch (_) {
      return null;
    }
  };
  return function isPluginFastActive(pluginId) {
    if (!Object.prototype.hasOwnProperty.call(metadata, pluginId)) return true;
    const info = metadata[pluginId];
    if (info.alwaysOn) return true;
    if (info.alwaysOff) return false;
    const raw = read("pi-enh-settings-v1");
    if (raw !== lastRaw) {
      lastRaw = raw;
      parsedModern = null;
      if (raw) {
        try {
          parsedModern = JSON.parse(raw);
        } catch (_) {
        }
      }
    }
    const moduleConfig = parsedModern && parsedModern.modules && parsedModern.modules[info.moduleId];
    const moduleEnabled = moduleConfig && typeof moduleConfig.enabled === "boolean" ? moduleConfig.enabled : info.moduleDefaultEnabled;
    if (info.moduleId && !moduleEnabled) return false;
    if (parsedModern) {
      const feature = parsedModern.features && parsedModern.features[pluginId];
      return feature && typeof feature.enabled === "boolean" ? feature.enabled : info.defaultEnabled;
    }
    const legacy = read("pi-enh-plugin-" + pluginId);
    return legacy === null ? info.defaultEnabled : legacy === "true";
  };
}
var defaultReader = createFastPluginReader((key) => {
  if (typeof window === "undefined" || !window.localStorage) return null;
  try {
    return window.localStorage.getItem(key);
  } catch (_) {
    return null;
  }
});

// lib/enhancement-chat-bridge.ts
var NATIVE_PROCESS_COLLAPSE_VERSION = 1;
function getEnhancementWindow() {
  if (typeof window === "undefined") return null;
  return window;
}
function installNativeProcessCollapseFlag(win = getEnhancementWindow()) {
  if (!win) return;
  win.__PI_ENH_NATIVE_PROCESS_COLLAPSE__ = NATIVE_PROCESS_COLLAPSE_VERSION;
  if (typeof document !== "undefined" && typeof document.documentElement?.setAttribute === "function") {
    document.documentElement.setAttribute("data-pi-native-process-collapse", "true");
  }
}
if (typeof window !== "undefined") {
  installNativeProcessCollapseFlag();
}

// lib/native-model-speed.ts
var MIN_STEP_DURATION_MS = 100;
var MIN_DECODE_DURATION_MS = 250;
var MIN_DECODE_OUTPUT_TOKENS = 20;
function installNativeHistorySpeedFlag(win) {
  if (win) win.__PI_ENH_NATIVE_HISTORY_SPEED__ = 1;
}
if (typeof window !== "undefined") installNativeHistorySpeedFlag(window);
function parseTime(value) {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : 0;
  if (typeof value !== "string" || !value) return 0;
  const time3 = Date.parse(value);
  return Number.isFinite(time3) && time3 > 0 ? time3 : 0;
}
function parsePositiveMs(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}
function hasGeneratedContent(message) {
  if (!Array.isArray(message.content) || message.content.length === 0) return false;
  return message.content.some((block) => {
    if (!block) return false;
    if (block.type === "text") return block.text.trim().length > 0;
    if (block.type === "thinking") return block.thinking.trim().length > 0;
    return block.type === "toolCall" || block.type === "image";
  });
}
function completedStepSpeedDetails(message) {
  const output = Number(message.usage?.output);
  if (!Number.isFinite(output) || output <= 0) return null;
  const authDecodeMs = parsePositiveMs(message.decodeDurationMs);
  const authGenMs = parsePositiveMs(message.generationDurationMs);
  const authTtftMs = parsePositiveMs(message.ttftMs) || void 0;
  const authStepsRaw = Number(message.generationStepCount);
  const authStepCount = Number.isFinite(authStepsRaw) && authStepsRaw >= 1 ? Math.round(authStepsRaw) : 1;
  const authDecodeOutRaw = Number(message.decodeOutputTokens);
  const authDecodeOut = Number.isFinite(authDecodeOutRaw) && authDecodeOutRaw > 0 ? authDecodeOutRaw : output;
  if (authDecodeMs >= MIN_DECODE_DURATION_MS && authDecodeOut >= MIN_DECODE_OUTPUT_TOKENS) {
    const tps2 = authDecodeOut / (authDecodeMs / 1e3);
    if (Number.isFinite(tps2) && tps2 > 0) {
      const e2eDurationMs2 = authGenMs >= MIN_STEP_DURATION_MS ? authGenMs : authDecodeMs;
      const e2eTps = authGenMs >= MIN_STEP_DURATION_MS ? output / (authGenMs / 1e3) : void 0;
      return {
        tps: tps2,
        output: authDecodeOut,
        totalOutput: output,
        durationMs: authDecodeMs,
        e2eDurationMs: e2eDurationMs2,
        stepCount: authStepCount,
        mode: "decode",
        ...authTtftMs ? { ttftMs: authTtftMs } : {},
        ...e2eTps && Number.isFinite(e2eTps) && e2eTps > 0 ? { e2eTps } : {},
        authoritativeTurn: true
      };
    }
  }
  if (authGenMs >= MIN_STEP_DURATION_MS) {
    const tps2 = output / (authGenMs / 1e3);
    if (Number.isFinite(tps2) && tps2 > 0) {
      return {
        tps: tps2,
        output,
        totalOutput: output,
        durationMs: authGenMs,
        e2eDurationMs: authGenMs,
        stepCount: authStepCount,
        mode: "e2e",
        ...authTtftMs ? { ttftMs: authTtftMs } : {},
        authoritativeTurn: true
      };
    }
  }
  const start = parseTime(message.timestamp);
  const end = parseTime(message.completedAt);
  const e2eDurationMs = end - start;
  if (start <= 0 || end <= 0 || e2eDurationMs < MIN_STEP_DURATION_MS) return null;
  const firstTokenAt = parseTime(message.firstTokenAt);
  if (firstTokenAt > start && end > firstTokenAt) {
    const ttftMs = firstTokenAt - start;
    const decodeMs = end - firstTokenAt;
    if (decodeMs >= MIN_DECODE_DURATION_MS && output >= MIN_DECODE_OUTPUT_TOKENS) {
      const tps2 = output / (decodeMs / 1e3);
      const e2eTps2 = output / (e2eDurationMs / 1e3);
      if (Number.isFinite(tps2) && tps2 > 0) {
        return {
          tps: tps2,
          output,
          totalOutput: output,
          durationMs: decodeMs,
          e2eDurationMs,
          stepCount: 1,
          mode: "decode",
          ttftMs,
          ...Number.isFinite(e2eTps2) && e2eTps2 > 0 ? { e2eTps: e2eTps2 } : {}
        };
      }
    }
    const e2eTps = output / (e2eDurationMs / 1e3);
    return Number.isFinite(e2eTps) && e2eTps > 0 ? { tps: e2eTps, output, totalOutput: output, durationMs: e2eDurationMs, e2eDurationMs, stepCount: 1, mode: "e2e", ttftMs } : null;
  }
  const tps = output / (e2eDurationMs / 1e3);
  return Number.isFinite(tps) && tps > 0 ? { tps, output, totalOutput: output, durationMs: e2eDurationMs, e2eDurationMs, stepCount: 1, mode: "e2e" } : null;
}
function getUserMessageText(message) {
  return typeof message.content === "string" ? message.content : Array.isArray(message.content) ? message.content.map((item) => item.type === "text" ? item.text : "").join(" ").trim() : "";
}
function isResumeUserMessage(value) {
  const t = value.trim();
  return /^(继续|接着做|接着写|接着干|请继续|继续吧|接着完成|继续上面的任务|继续上面|好|继续推进|continue|go on|resume)$/i.test(t) || /^继续|^接着/i.test(t) && t.length <= 25;
}
function isTerminalAssistant(message) {
  if (message.stopReason && message.stopReason !== "toolUse") return true;
  if (!Array.isArray(message.content)) return !message.stopReason;
  const calls = message.content.filter((block) => Boolean(block) && block.type === "toolCall");
  return message.content.length > 0 && (!calls.some((block) => block.toolName !== "select_quick_action" && block.toolName !== "ask_user") || calls.some((block) => block.toolName === "select_quick_action" || block.toolName === "ask_user"));
}
function aggregateCompletedStepsSpeed(steps) {
  const empty = {
    output: 0,
    totalOutput: 0,
    durationMs: 0,
    e2eDurationMs: 0,
    stepCount: 0,
    mode: "e2e"
  };
  const nonRetrySteps = steps.filter((step) => !step.retryAttempt);
  if (nonRetrySteps.length === 0) return empty;
  const timedWithOutput = [];
  const timedZeroOutputDurations = [];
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
  if (timedWithOutput.length === 1 && timedWithOutput[0].detail.authoritativeTurn) {
    const d = timedWithOutput[0].detail;
    return {
      output: d.output,
      totalOutput: d.totalOutput,
      durationMs: d.durationMs,
      e2eDurationMs: d.e2eDurationMs,
      stepCount: d.stepCount,
      mode: d.mode,
      ...d.ttftMs ? { ttftMs: d.ttftMs } : {},
      ...d.e2eTps ? { e2eTps: d.e2eTps } : {}
    };
  }
  if (timedWithOutput.length === 1 && (timedZeroOutputDurations.length > 0 || untimedZeroOutputCount > 0)) {
    if (untimedZeroOutputCount > 0) return empty;
    const only = timedWithOutput[0].detail;
    const combinedMs = only.e2eDurationMs + timedZeroOutputDurations.reduce((sum, ms) => sum + ms, 0);
    if (combinedMs < MIN_STEP_DURATION_MS) return empty;
    return {
      output: only.totalOutput,
      totalOutput: only.totalOutput,
      durationMs: combinedMs,
      e2eDurationMs: combinedMs,
      stepCount: 1 + timedZeroOutputDurations.length,
      mode: "e2e",
      ...only.ttftMs ? { ttftMs: only.ttftMs } : {}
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
  const avgTtftMs = ttftCount > 0 ? Math.round(ttftSum / ttftCount) : void 0;
  const e2eTps = totalE2eMs >= MIN_STEP_DURATION_MS ? totalOutput / (totalE2eMs / 1e3) : void 0;
  if (decodeMs >= MIN_DECODE_DURATION_MS && decodeOutput >= MIN_DECODE_OUTPUT_TOKENS && decodeOutput >= totalOutput * 0.5) {
    return {
      output: decodeOutput,
      totalOutput,
      durationMs: decodeMs,
      e2eDurationMs: totalE2eMs,
      stepCount,
      mode: "decode",
      ...avgTtftMs ? { ttftMs: avgTtftMs } : {},
      ...e2eTps && Number.isFinite(e2eTps) && e2eTps > 0 ? { e2eTps } : {}
    };
  }
  return {
    output: totalOutput,
    totalOutput,
    durationMs: totalE2eMs,
    e2eDurationMs: totalE2eMs,
    stepCount,
    mode: "e2e",
    ...avgTtftMs ? { ttftMs: avgTtftMs } : {}
  };
}
function collectSpeedTurnGroups(messages, entryIds, hasEarlier) {
  const groups = [];
  const orphanSteps = [];
  let current = null;
  let firstGroup = true;
  let lastUserIndex = -1;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    const id = entryIds && typeof entryIds[index] === "string" && entryIds[index] ? entryIds[index] : null;
    if (message.role === "user") {
      lastUserIndex = index;
      const msgTime = parseTime(message.timestamp);
      const lastTime = parseTime(current?.latestAssistant?.timestamp);
      const longGap = lastTime > 0 && msgTime > lastTime && msgTime - lastTime > 45e3;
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
          steps: []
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
function buildNativeTurnSpeeds(messages, entryIds, options = {}) {
  const output = /* @__PURE__ */ new Map();
  const idCounts = /* @__PURE__ */ new Map();
  for (const id of entryIds) {
    if (typeof id === "string" && id) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }
  const { groups, lastUserIndex } = collectSpeedTurnGroups(messages, entryIds, options.hasEarlier);
  for (const group of groups) {
    if (group.partial || options.isRunning && group.lastUserIndex === lastUserIndex) continue;
    const target = group.terminalAssistant ?? group.latestAssistant;
    const targetId = group.terminalAssistant ? group.terminalEntryId : group.latestEntryId;
    if (!target || !targetId || idCounts.get(targetId) !== 1) continue;
    const agg = aggregateCompletedStepsSpeed(group.steps);
    if (agg.output <= 0 || agg.durationMs < MIN_STEP_DURATION_MS || agg.stepCount === 0) continue;
    const tps = agg.output / (agg.durationMs / 1e3);
    if (!Number.isFinite(tps) || tps <= 0) continue;
    output.set(targetId, {
      tps,
      output: agg.output,
      durationMs: agg.durationMs,
      stepCount: agg.stepCount,
      live: false,
      mode: agg.mode,
      ...agg.ttftMs ? { ttftMs: agg.ttftMs } : {},
      ...agg.e2eTps ? { e2eTps: agg.e2eTps } : {},
      ...agg.totalOutput !== agg.output ? { totalOutput: agg.totalOutput } : {}
    });
  }
  return output;
}

// lib/tool-result-images.ts
var MAX_TOOL_RESULT_IMAGE_BYTES = 10 * 1024 * 1024;
var TOOL_RESULT_IMAGE_MIMES = /* @__PURE__ */ new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/avif"
]);

// lib/session-context.ts
function traverseAncestorChain(startNode, getParent, tail, excludeStart = false, rawCap) {
  if (!startNode) return [];
  let current = startNode;
  if (excludeStart) {
    current = current.parentId ? getParent(current) : void 0;
  }
  if (!current) return [];
  const chain = [];
  let visible = 0;
  const maxRaw = rawCap ?? (tail > 0 ? rawWindowCap(tail) : Infinity);
  const visited = /* @__PURE__ */ new Set();
  while (current) {
    if (visited.has(current.id)) break;
    visited.add(current.id);
    chain.push(current);
    if (current.countsTowardTail) visible++;
    if (tail > 0 && visible >= tail || chain.length >= maxRaw) break;
    current = current.parentId ? getParent(current) : void 0;
  }
  chain.reverse();
  return chain;
}
function resolveBranchSettingsFromChain(startNode, getParent) {
  if (!startNode) {
    return { thinkingLevel: "off", model: null };
  }
  let thinkingLevel;
  let latestExplicitModel;
  let latestAssistantModel;
  let current = startNode;
  const visited = /* @__PURE__ */ new Set();
  while (current) {
    if (visited.has(current.id)) break;
    visited.add(current.id);
    if (thinkingLevel === void 0 && current.thinkingLevel !== void 0) {
      thinkingLevel = current.thinkingLevel;
    }
    if (latestExplicitModel === void 0 && current.modelChange) {
      latestExplicitModel = current.modelChange;
    }
    if (latestAssistantModel === void 0 && current.assistantModel) {
      latestAssistantModel = current.assistantModel;
    }
    if (thinkingLevel !== void 0 && (latestExplicitModel !== void 0 || latestAssistantModel !== void 0)) {
      if (latestExplicitModel !== void 0) break;
    }
    current = current.parentId ? getParent(current) : void 0;
  }
  return {
    thinkingLevel: thinkingLevel ?? "off",
    model: latestExplicitModel ?? latestAssistantModel ?? null
  };
}
function sessionEntryToMetadata(entry) {
  let modelChange;
  let thinkingLevel;
  let assistantModel;
  if (entry.type === "model_change") {
    modelChange = { provider: entry.provider, modelId: entry.modelId };
  } else if (entry.type === "thinking_level_change") {
    thinkingLevel = entry.thinkingLevel;
  } else if (entry.type === "message" && entry.message?.role === "assistant") {
    const msg = entry.message;
    if (typeof msg.provider === "string" && typeof msg.model === "string") {
      assistantModel = { provider: msg.provider, modelId: msg.model };
    }
  }
  return {
    id: entry.id,
    parentId: entry.parentId,
    countsTowardTail: countsTowardTail(entry),
    thinkingLevel,
    modelChange,
    assistantModel
  };
}
function countsTowardTail(entry) {
  if (entry.type === "compaction") return true;
  if (entry.type !== "message") return false;
  const role = entry.message?.role;
  return role === "user" || role === "assistant";
}
var MIN_RAW_WINDOW_ENTRIES = 200;
var rawWindowCap = (tail) => Math.max(MIN_RAW_WINDOW_ENTRIES, tail * 6);
function sliceActiveBranch(entries, leafId, tail, excludeLeaf = false, byIdMap) {
  if (tail <= 0) return entries;
  const byId = byIdMap ?? new Map(entries.map((e) => [e.id, e]));
  const leaf = leafId ? byId.get(leafId) : entries[entries.length - 1];
  if (!leaf) return [];
  const metaCache = /* @__PURE__ */ new Map();
  const getEntryMeta = (entry) => {
    let cached = metaCache.get(entry.id);
    if (!cached) {
      const meta = sessionEntryToMetadata(entry);
      cached = { ...entry, ...meta };
      metaCache.set(entry.id, cached);
    }
    return cached;
  };
  const startMeta = getEntryMeta(leaf);
  return traverseAncestorChain(
    startMeta,
    (node) => {
      const parent = node.parentId ? byId.get(node.parentId) : void 0;
      return parent ? getEntryMeta(parent) : void 0;
    },
    tail,
    excludeLeaf,
    rawWindowCap(tail)
  ).map((node) => byId.get(node.id));
}
function getSessionSettings(entries, leafId, byIdMap) {
  if (leafId === null) return { thinkingLevel: "off", model: null };
  const byId = byIdMap ?? new Map(entries.map((e) => [e.id, e]));
  const leaf = leafId ? byId.get(leafId) : entries[entries.length - 1];
  if (!leaf) return { thinkingLevel: "off", model: null };
  const metaCache = /* @__PURE__ */ new Map();
  const getMeta = (entry) => {
    let cached = metaCache.get(entry.id);
    if (!cached) {
      cached = sessionEntryToMetadata(entry);
      metaCache.set(entry.id, cached);
    }
    return cached;
  };
  return resolveBranchSettingsFromChain(
    getMeta(leaf),
    (node) => {
      const parent = node.parentId ? byId.get(node.parentId) : void 0;
      return parent ? getMeta(parent) : void 0;
    }
  );
}
function buildSessionContext(entries, leafId, options = {}) {
  const { tail, excludeLeaf, before } = options;
  const effectiveCursor = before !== void 0 && before !== null ? before : leafId === null ? null : leafId ?? void 0;
  const byId = /* @__PURE__ */ new Map();
  for (const e of entries) byId.set(e.id, e);
  const sliced = effectiveCursor === null ? [] : sliceActiveBranch(
    entries,
    effectiveCursor ?? null,
    tail && tail > 0 ? tail : entries.length,
    excludeLeaf,
    byId
  );
  if (before === void 0 && excludeLeaf === void 0 && tail === 50 && sliced.length === rawWindowCap(tail) && sliced[0].parentId && sliced.every((entry) => entry.type === "model_change" || entry.type === "message" && entry.message.role === "toolResult")) {
    const prefix = [];
    const seen = new Set(sliced.map((entry) => entry.id));
    let parentId = sliced[0].parentId;
    while (parentId && prefix.length < tail && !seen.has(parentId)) {
      const parent = byId.get(parentId);
      if (!parent) break;
      prefix.push(parent);
      if (parent.type === "message" && parent.message.role === "user") {
        sliced.unshift(...prefix.reverse());
        break;
      }
      seen.add(parentId);
      parentId = parent.parentId;
    }
  }
  const hasMore = Boolean(tail && tail > 0 && sliced[0]?.parentId);
  const omittedTargets = /* @__PURE__ */ new Set();
  for (const entry of sliced) {
    if (entry.type !== "context_edit") continue;
    if (entry.replacement === null) omittedTargets.add(entry.targetId);
    else omittedTargets.delete(entry.targetId);
  }
  const messages = [];
  const entryIds = [];
  for (const entry of sliced) {
    let m = entryToUiMessage(entry, options);
    if (m?.role === "assistant" && m.stopReason === "error" && omittedTargets.has(entry.id)) {
      m = { ...m, retryAttempt: true };
    }
    if (m) {
      messages.push(m);
      entryIds.push(entry.id);
    }
  }
  const settings = getSessionSettings(entries, effectiveCursor, byId);
  let turnUsages;
  let turnDurations;
  let turnSpeeds;
  if (hasMore && entryIds.length > 0 && effectiveCursor !== null) {
    const fullBranch = sliceActiveBranch(
      entries,
      effectiveCursor ?? null,
      entries.length,
      excludeLeaf,
      byId
    );
    const fullMessages = [];
    const fullEntryIds = [];
    for (const branchEntry of fullBranch) {
      const metricMessage = entryToTurnMetricMessage(branchEntry);
      if (metricMessage) {
        fullMessages.push(metricMessage);
        fullEntryIds.push(branchEntry.id);
      }
    }
    const visibleIds = new Set(entryIds);
    const computedUsages = buildNativeTurnUsages(fullMessages, fullEntryIds, { hasEarlier: false, isRunning: false, resolveRate: options.resolveRate });
    const computedDurations = buildNativeTurnDurations(fullMessages, fullEntryIds, { engine: "pi", hasEarlier: false, isRunning: false });
    const computedSpeeds = buildNativeTurnSpeeds(fullMessages, fullEntryIds, { hasEarlier: false, isRunning: false });
    const filteredUsages = {};
    for (const [id, value] of computedUsages) {
      if (visibleIds.has(id)) filteredUsages[id] = value;
    }
    const filteredDurations = {};
    for (const [id, value] of computedDurations) {
      if (visibleIds.has(id)) filteredDurations[id] = value;
    }
    const filteredSpeeds = {};
    for (const [id, value] of computedSpeeds) {
      if (visibleIds.has(id)) filteredSpeeds[id] = value;
    }
    if (Object.keys(filteredUsages).length > 0) turnUsages = filteredUsages;
    if (Object.keys(filteredDurations).length > 0) turnDurations = filteredDurations;
    if (Object.keys(filteredSpeeds).length > 0) turnSpeeds = filteredSpeeds;
  }
  return {
    messages,
    entryIds,
    oldestEntryId: sliced[0]?.id ?? null,
    hasMore,
    ...settings,
    ...turnUsages ? { turnUsages } : {},
    ...turnDurations ? { turnDurations } : {},
    ...turnSpeeds ? { turnSpeeds } : {}
  };
}
function parseEntryTimestamp(timestamp) {
  const parsed = Date.parse(timestamp);
  return Number.isNaN(parsed) ? void 0 : parsed;
}
function parseAssistantTimestamp(timestamp) {
  if (typeof timestamp === "number") {
    return Number.isFinite(timestamp) ? timestamp : void 0;
  }
  if (typeof timestamp === "string") {
    const trimmed = timestamp.trim();
    if (!trimmed) return void 0;
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) return parsed;
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum)) return asNum;
  }
  return void 0;
}
function resolveAssistantCompletedAt(entryTimestamp, messageTimestamp) {
  const completedAt = parseAssistantTimestamp(entryTimestamp);
  if (completedAt === void 0) return void 0;
  const startedAt = parseAssistantTimestamp(messageTimestamp);
  if (startedAt !== void 0 && completedAt < startedAt) {
    return void 0;
  }
  return completedAt;
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function base64ImageInfo(block) {
  if (!isRecord(block) || block.type !== "image") return null;
  let data;
  let mime;
  if (typeof block.data === "string") {
    data = block.data;
    mime = typeof block.mimeType === "string" ? block.mimeType : void 0;
  } else if (isRecord(block.source) && block.source.type === "base64" && typeof block.source.data === "string") {
    data = block.source.data;
    mime = typeof block.source.media_type === "string" ? block.source.media_type : void 0;
  }
  if (!data) return null;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return { bytes: Math.max(0, Math.floor(data.length * 3 / 4) - padding), mime };
}
function deferToolResultBase64Images(message, sessionId, entryId) {
  if (message.role !== "toolResult") return message;
  let omitted = 0;
  let bytes = 0;
  const mimes = /* @__PURE__ */ new Set();
  const content = message.content.flatMap((block, blockIndex) => {
    const image = base64ImageInfo(block);
    if (!image) return [block];
    if (sessionId && image.mime && TOOL_RESULT_IMAGE_MIMES.has(image.mime) && image.bytes > 0 && image.bytes <= MAX_TOOL_RESULT_IMAGE_BYTES) {
      const source = {
        type: "url",
        media_type: image.mime,
        url: `/api/sessions/${encodeURIComponent(sessionId)}/entries/${encodeURIComponent(entryId)}/tool-result-image?blockIndex=${blockIndex}`
      };
      return [{ type: "image", source }];
    }
    omitted += 1;
    bytes += image.bytes;
    if (image.mime) mimes.add(image.mime);
    return [];
  });
  if (omitted === 0) return { ...message, content };
  const mimeText = mimes.size > 0 ? `: ${[...mimes].join(", ")}` : "";
  content.push({
    type: "text",
    text: `[${omitted} tool result image${omitted === 1 ? "" : "s"} omitted from initial history payload${mimeText}, ~${bytes} bytes]`
  });
  return { ...message, content };
}
function entryToTurnMetricMessage(entry) {
  switch (entry.type) {
    case "message": {
      if (entry.message.role === "system") return null;
      if (entry.message.role === "toolResult") {
        return { ...entry.message, content: [] };
      }
      if (entry.message.role === "user") {
        if (typeof entry.message.content === "string") return entry.message;
        return {
          ...entry.message,
          content: entry.message.content.filter((block) => block.type === "text")
        };
      }
      const message = normalizeToolCalls(entry.message);
      if (message.role !== "assistant") return message;
      const rawContent = Array.isArray(message.content) ? message.content : [];
      const lightContent = rawContent.filter((block) => block.type === "toolCall").map((block) => ({ ...block, arguments: {} }));
      const completedAt = resolveAssistantCompletedAt(entry.timestamp, message.timestamp);
      return {
        ...message,
        content: lightContent,
        ...completedAt !== void 0 ? { completedAt } : {}
      };
    }
    case "compaction":
    case "branch_summary":
    case "custom_message":
      return entryToUiMessage(entry, {});
    default:
      return null;
  }
}
function entryToUiMessage(entry, options) {
  switch (entry.type) {
    case "message": {
      if (entry.message.role === "system") return null;
      let message = options.deferToolResultImages ? deferToolResultBase64Images(normalizeToolCalls(entry.message), options.sessionId, entry.id) : normalizeToolCalls(entry.message);
      if (options.deferToolResults && options.sessionId && message.role === "toolResult") {
        message = deferLargeToolResult(message, entry.id);
      }
      const legacyContent = message.role === "assistant" ? message.content : void 0;
      if (typeof legacyContent === "string") {
        message = { ...message, content: [{ type: "text", text: legacyContent }] };
      }
      if (message.role === "assistant") {
        const completedAt = resolveAssistantCompletedAt(entry.timestamp, message.timestamp);
        if (completedAt !== void 0) {
          message = { ...message, completedAt };
        }
      }
      if (!options.deferThinking || message.role !== "assistant") return message;
      const content = message.content;
      return {
        ...message,
        content: content.map((block) => block.type === "thinking" && block.thinking.trim() !== "" ? { ...block, thinking: getThinkingPreview(block.thinking), deferred: true } : block)
      };
    }
    case "compaction":
      return {
        role: "custom",
        customType: "compaction",
        content: entry.summary,
        display: true,
        details: {
          tokensBefore: entry.tokensBefore,
          firstKeptEntryId: entry.firstKeptEntryId
        },
        timestamp: parseEntryTimestamp(entry.timestamp)
      };
    case "branch_summary":
      if (!entry.summary) return null;
      return {
        role: "user",
        content: `*The conversation briefly explored another branch and returned with this summary:*

${entry.summary}`,
        timestamp: parseEntryTimestamp(entry.timestamp)
      };
    case "custom_message":
      return {
        role: "custom",
        customType: entry.customType,
        content: entry.content,
        display: entry.display,
        details: entry.details,
        timestamp: parseEntryTimestamp(entry.timestamp)
      };
    default:
      return null;
  }
}

// lib/project-tree.ts
var MAX_PROJECTED_TREE_DEPTH = 200;
var MAX_BRANCH_PREVIEW_LENGTH = 40;
function toSummaryTree(nodes) {
  const summaryRoots = [];
  const stack = [];
  for (let i = nodes.length - 1; i >= 0; i--) stack.push({ input: nodes[i], into: summaryRoots });
  while (stack.length > 0) {
    const frame = stack.pop();
    const { input } = frame;
    const summary = {
      entry: {
        id: input.entry.id,
        parentId: input.entry.parentId ?? null,
        type: input.entry.type,
        timestamp: input.entry.timestamp ?? ""
      },
      children: [],
      ...input.compressedEntryIds?.length ? { compressedEntryIds: input.compressedEntryIds } : {},
      ...input.branchPreview ? { branchPreview: input.branchPreview } : {}
    };
    frame.into.push(summary);
    for (let i = input.children.length - 1; i >= 0; i--) {
      stack.push({ input: input.children[i], into: summary.children });
    }
  }
  return summaryRoots;
}
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function appendPreviewText(current, value) {
  if (typeof value !== "string" || current.length > MAX_BRANCH_PREVIEW_LENGTH) return current;
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return current;
  const separator = current ? " " : "";
  const prefix = current + separator;
  if (prefix.length >= MAX_BRANCH_PREVIEW_LENGTH + 1) {
    return prefix.slice(0, MAX_BRANCH_PREVIEW_LENGTH + 1);
  }
  const remaining = MAX_BRANCH_PREVIEW_LENGTH + 1 - prefix.length;
  return prefix + normalized.slice(0, remaining);
}
function previewForEntry(entry) {
  if (entry.type !== "message" || !isRecord2(entry.message) || typeof entry.message.role !== "string") {
    return void 0;
  }
  if (entry.message.role === "system") return void 0;
  const content = entry.message.content;
  let text2 = "";
  let hasImage = false;
  if (typeof content === "string") {
    text2 = appendPreviewText(text2, content);
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (!isRecord2(block)) continue;
      if (block.type === "image") hasImage = true;
      if (block.type === "text") text2 = appendPreviewText(text2, block.text);
      if (text2.length > MAX_BRANCH_PREVIEW_LENGTH) break;
    }
  }
  if (text2.length > MAX_BRANCH_PREVIEW_LENGTH) {
    text2 = text2.slice(0, MAX_BRANCH_PREVIEW_LENGTH) + "\u2026";
  } else if (!text2) {
    text2 = hasImage ? "[image]" : entry.message.role === "assistant" ? "[assistant]" : "message";
  }
  const role = entry.message.role === "user" || entry.message.role === "assistant" ? entry.message.role : void 0;
  return { ...role ? { role } : {}, text: text2 };
}
function projectTreeForResponse(nodes) {
  const keep = /* @__PURE__ */ new Set();
  const roots = new Set(nodes);
  const seen = /* @__PURE__ */ new Set();
  const stack = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop();
    if (seen.has(node)) continue;
    seen.add(node);
    if (roots.has(node) || node.children.length !== 1) {
      keep.add(node);
    }
    for (const child of node.children) {
      stack.push(child);
    }
  }
  const cloneNode = (node, compressedEntryIds, branchPreview) => ({
    ...node,
    children: [],
    ...compressedEntryIds?.length ? { compressedEntryIds } : {},
    ...branchPreview ? { branchPreview } : {}
  });
  const projectedRoots = nodes.map((node) => cloneNode(node, void 0, previewForEntry(node.entry)));
  const tasks = nodes.map((source, index) => ({
    source,
    projected: projectedRoots[index],
    depth: 1
  }));
  const appendFlattenedKeptDescendants = (source, projectedParent) => {
    const pending = [{
      node: source,
      compressedEntryIds: [],
      branchPreview: void 0
    }];
    const flattenedSeen = /* @__PURE__ */ new Set();
    while (pending.length > 0) {
      const { node, compressedEntryIds, branchPreview } = pending.pop();
      if (flattenedSeen.has(node)) continue;
      flattenedSeen.add(node);
      const nextPreview = branchPreview ?? previewForEntry(node.entry);
      if (keep.has(node)) {
        projectedParent.children.push(cloneNode(node, compressedEntryIds, nextPreview));
      }
      for (let i = node.children.length - 1; i >= 0; i--) {
        pending.push({
          node: node.children[i],
          compressedEntryIds: keep.has(node) ? [] : [...compressedEntryIds, node.entry.id],
          branchPreview: keep.has(node) ? void 0 : nextPreview
        });
      }
    }
  };
  while (tasks.length > 0) {
    const { source, projected, depth } = tasks.pop();
    for (const sourceChild of source.children) {
      let child = sourceChild;
      if (depth >= MAX_PROJECTED_TREE_DEPTH) {
        appendFlattenedKeptDescendants(child, projected);
        continue;
      }
      const compressedEntryIds = [];
      let branchPreview = previewForEntry(child.entry);
      while (!keep.has(child) && child.children.length === 1) {
        compressedEntryIds.push(child.entry.id);
        child = child.children[0];
        branchPreview ??= previewForEntry(child.entry);
      }
      if (!keep.has(child)) {
        continue;
      }
      const projectedChild = cloneNode(child, compressedEntryIds, branchPreview);
      projected.children.push(projectedChild);
      tasks.push({ source: child, projected: projectedChild, depth: depth + 1 });
    }
  }
  return projectedRoots;
}

// lib/session-timing.ts
function computeSessionTotalActiveMs(entries) {
  let totalActiveMs = 0;
  let previousTimestamp;
  for (const entry of entries) {
    if (!isTimingEntry(entry.type)) continue;
    const timestamp = Date.parse(entry.timestamp);
    if (!Number.isFinite(timestamp)) continue;
    const role = entry.type === "message" ? entry.message?.role : void 0;
    if (role === "user" || role === "bashExecution") {
      previousTimestamp = timestamp;
      continue;
    }
    if (previousTimestamp !== void 0 && timestamp > previousTimestamp) {
      totalActiveMs += timestamp - previousTimestamp;
    }
    previousTimestamp = timestamp;
  }
  return totalActiveMs;
}
function isTimingEntry(type) {
  return type === "message" || type === "compaction" || type === "branch_summary" || type === "custom_message";
}

// lib/session-stats.ts
function emptyStats() {
  return {
    userMessages: 0,
    assistantMessages: 0,
    toolCalls: 0,
    toolResults: 0,
    totalMessages: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0
  };
}
function resolveMessageUsageCost(usage, model, provider, resolveRate) {
  const recorded = usage.cost?.total;
  if (typeof recorded === "number" && Number.isFinite(recorded) && recorded > 0) return recorded;
  if (resolveRate) {
    const rate = resolveRate(model, provider);
    if (rate && isPositivePricingRate(rate)) {
      const estimated = calculateTokenCostUsd(usage, rate);
      if (estimated !== null && estimated > 0) return estimated;
    }
  }
  return typeof recorded === "number" && Number.isFinite(recorded) && recorded >= 0 ? recorded : 0;
}
function addUsage(stats, usage, model, provider, resolveRate) {
  if (!usage) return;
  stats.tokens.input += usage.input ?? 0;
  stats.tokens.output += usage.output ?? 0;
  stats.tokens.cacheRead += usage.cacheRead ?? 0;
  stats.tokens.cacheWrite += usage.cacheWrite ?? 0;
  stats.cost += resolveMessageUsageCost(usage, model, provider, resolveRate);
}
function addMessage(stats, message, options) {
  const countUsage = options?.countUsage ?? true;
  stats.totalMessages += 1;
  if (message.role === "user") {
    stats.userMessages += 1;
  } else if (message.role === "toolResult") {
    stats.toolResults += 1;
    if (countUsage) addUsage(stats, message.usage, void 0, void 0, options?.resolveRate);
  } else if (message.role === "assistant") {
    stats.assistantMessages += 1;
    if (Array.isArray(message.content)) {
      stats.toolCalls += message.content.filter((c) => Boolean(c) && c.type === "toolCall").length;
    }
    if (countUsage) addUsage(stats, message.usage, message.model, message.provider, options?.resolveRate);
  }
}
function finishStats(stats) {
  stats.tokens.total = stats.tokens.input + stats.tokens.output + stats.tokens.cacheRead + stats.tokens.cacheWrite;
  return stats;
}
var FORK_PROVENANCE_TYPE = "pi-web:fork-provenance";
function extractForkProvenance(entries) {
  const inheritedEntryIds = /* @__PURE__ */ new Set();
  const entryOrigins = /* @__PURE__ */ new Map();
  let parentSessionId;
  for (const entry of entries) {
    if (entry.type === "custom" && entry.customType === FORK_PROVENANCE_TYPE) {
      const data = entry.data;
      if (data) {
        if (data.parentSessionId && !parentSessionId) {
          parentSessionId = data.parentSessionId;
        }
        if (Array.isArray(data.inheritedEntryIds)) {
          for (const id of data.inheritedEntryIds) {
            if (typeof id === "string" && id) inheritedEntryIds.add(id);
          }
        }
        if (data.entryOrigins && typeof data.entryOrigins === "object") {
          for (const [id, orig] of Object.entries(data.entryOrigins)) {
            if (orig && typeof orig.sessionId === "string") {
              entryOrigins.set(id, orig);
            }
          }
        }
      }
    }
  }
  return { inheritedEntryIds, entryOrigins, parentSessionId };
}
function computeSessionStats(entries, options) {
  const stats = emptyStats();
  const { inheritedEntryIds } = extractForkProvenance(entries);
  for (const entry of entries) {
    const isInherited = Boolean(entry.id && inheritedEntryIds.has(entry.id));
    if (entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "usage") {
      if (!isInherited) {
        addUsage(stats, entry.usage, void 0, void 0, options?.resolveRate);
      }
      continue;
    }
    if (entry.type !== "message") continue;
    addMessage(stats, entry.message, { countUsage: !isInherited, resolveRate: options?.resolveRate });
  }
  return finishStats(stats);
}

// lib/pricing-catalog-store.ts
var import_node_fs = __toESM(require("node:fs"));
var import_node_os = __toESM(require("node:os"));
var import_node_path = __toESM(require("node:path"));
var HALF_MONTH_REFRESH_MS = 15 * 24 * 60 * 60 * 1e3;
function getDefaultAgentDir() {
  const envDir = process.env.PI_CODING_AGENT_DIR;
  if (envDir && envDir.trim()) {
    const trimmed = envDir.trim();
    if (trimmed === "~") return import_node_os.default.homedir();
    if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
      return import_node_path.default.join(import_node_os.default.homedir(), trimmed.slice(2));
    }
    return trimmed;
  }
  return import_node_path.default.join(import_node_os.default.homedir(), ".pi", "agent");
}
function getModelPricingCatalogPath(agentDir) {
  return import_node_path.default.join(agentDir ?? getDefaultAgentDir(), "state", "model-pricing-catalog.json");
}
function readPersistedCatalogFile(catalogPath) {
  try {
    if (!import_node_fs.default.existsSync(catalogPath)) return null;
    const stat = import_node_fs.default.statSync(catalogPath);
    const cached = globalThis.__piPricingCatalogMemCache;
    if (cached && cached.path === catalogPath && cached.mtimeMs === stat.mtimeMs) {
      return cached.catalog;
    }
    const parsed = JSON.parse(import_node_fs.default.readFileSync(catalogPath, "utf-8"));
    if (!parsed || parsed.version !== 1 || typeof parsed.models !== "object" || !parsed.models) return null;
    const catalog = {
      version: 1,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date(stat.mtimeMs).toISOString(),
      nextUpdateAt: typeof parsed.nextUpdateAt === "string" ? parsed.nextUpdateAt : new Date(stat.mtimeMs + HALF_MONTH_REFRESH_MS).toISOString(),
      source: typeof parsed.source === "string" ? parsed.source : "persisted",
      models: parsed.models
    };
    globalThis.__piPricingCatalogMemCache = { path: catalogPath, mtimeMs: stat.mtimeMs, catalog };
    return catalog;
  } catch {
    return null;
  }
}
function readPersistedPricingCatalogSync(agentDir) {
  const catalogPath = getModelPricingCatalogPath(agentDir);
  const persisted = readPersistedCatalogFile(catalogPath);
  return {
    ...CURATED_MODEL_PRICING,
    ...persisted?.models ?? {}
  };
}

// lib/subagent-session-snapshot.ts
var SUBAGENT_META_TYPE = "pi-web:subagent";
var SUBAGENT_STATUS_TYPE = "pi-web:subagent-status";
var SUBAGENT_RESULT_TYPE = "pi-web:subagent-result";
var SUBAGENT_CONTROL_TOOL_NAMES = ["Agent", "get_subagent_result", "steer_subagent"];
var SUBAGENT_BUILTIN_TOOL_NAMES = ["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"];
var BUILTIN_TOOLS = new Set(SUBAGENT_BUILTIN_TOOL_NAMES);
var SUBAGENT_CONTROL_TOOLS = new Set(SUBAGENT_CONTROL_TOOL_NAMES);
function isRecord3(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function subagentMetadataData(entries) {
  const metaEntry = entries.find((entry) => entry.type === "custom" && entry.customType === SUBAGENT_META_TYPE);
  if (!metaEntry || metaEntry.type !== "custom" || !isRecord3(metaEntry.data)) return null;
  const data = metaEntry.data;
  if (data.version !== 1 || typeof data.parentSessionId !== "string" || typeof data.parentSessionPath !== "string") return null;
  return data;
}
function readSubagentSessionResources(entries) {
  const data = subagentMetadataData(entries);
  if (!data) return null;
  const snapshot = data.resourceSnapshot;
  const loadSkills = isRecord3(snapshot) && snapshot.loadSkills === true;
  const loadExtensions = isRecord3(snapshot) && snapshot.loadExtensions === true;
  if (isRecord3(snapshot) && snapshot.version === 1 && Array.isArray(snapshot.appendSystemPrompt) && snapshot.appendSystemPrompt.every((item) => typeof item === "string") && Array.isArray(snapshot.tools) && snapshot.tools.every(
    (item) => typeof item === "string" && item.length > 0 && !SUBAGENT_CONTROL_TOOLS.has(item) && (BUILTIN_TOOLS.has(item) || loadExtensions)
  )) {
    return {
      appendSystemPrompt: [...snapshot.appendSystemPrompt],
      tools: [...new Set(snapshot.tools)],
      loadSkills,
      loadExtensions,
      ...typeof snapshot.exactSystemPrompt === "string" ? { exactSystemPrompt: snapshot.exactSystemPrompt } : {}
    };
  }
  return null;
}
function readSubagentRun(entries, sessionId, sessionPath) {
  const data = subagentMetadataData(entries);
  if (!data) return null;
  const lifecycleEntry = [...entries].reverse().find(
    (entry) => entry.type === "custom" && (entry.customType === SUBAGENT_RESULT_TYPE || entry.customType === SUBAGENT_STATUS_TYPE)
  );
  const resultEntry = lifecycleEntry?.type === "custom" && lifecycleEntry.customType === SUBAGENT_RESULT_TYPE ? lifecycleEntry : void 0;
  const result = resultEntry?.type === "custom" && isRecord3(resultEntry.data) ? resultEntry.data : void 0;
  const statusEntry = lifecycleEntry?.type === "custom" && lifecycleEntry.customType === SUBAGENT_STATUS_TYPE ? lifecycleEntry : void 0;
  const statusData = statusEntry?.type === "custom" && isRecord3(statusEntry.data) ? statusEntry.data : void 0;
  const persistedStatus = result && (result.status === "completed" || result.status === "failed" || result.status === "aborted") ? result.status : statusData?.version === 1 && (statusData.status === "queued" || statusData.status === "running") ? statusData.status : "interrupted";
  return {
    sessionId,
    sessionPath,
    parentSessionId: data.parentSessionId,
    parentToolCallId: typeof data.parentToolCallId === "string" ? data.parentToolCallId : "",
    profile: typeof data.profile === "string" ? data.profile : "general-purpose",
    description: typeof data.description === "string" ? data.description : "Subagent",
    task: typeof data.task === "string" ? data.task : "",
    runInBackground: data.runInBackground === true,
    status: persistedStatus,
    createdAt: typeof data.createdAt === "string" ? data.createdAt : "",
    ...result && typeof result.completedAt === "string" ? { completedAt: result.completedAt } : {},
    ...result && typeof result.result === "string" ? { result: result.result } : {},
    ...result && typeof result.error === "string" ? { error: result.error } : {},
    ...typeof data.worktreePath === "string" ? { worktreePath: data.worktreePath } : {},
    ...typeof data.worktreeBranch === "string" ? { worktreeBranch: data.worktreeBranch } : {},
    ...result && typeof result.worktreeCleanupError === "string" ? { worktreeCleanupError: result.worktreeCleanupError } : {}
  };
}

// lib/tool-presets.ts
var PRESET_FULL = ["bash", "read", "edit", "write", "grep", "find", "ls"];
var BUILTIN_TOOL_NAMES = /* @__PURE__ */ new Set([...PRESET_FULL, "powershell"]);

// lib/session-tool-selection.ts
var TOOL_SELECTION_TYPE = "pi-web:tool-selection";
var BUILTIN_TOOL_NAMES2 = new Set(PRESET_FULL);
var CLEARED = /* @__PURE__ */ Symbol("cleared-tool-selection");
function parseToolSelectionData(data) {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return void 0;
  const candidate = data;
  if (candidate.version !== 1) return void 0;
  if (candidate.cleared === true) return CLEARED;
  if (!Array.isArray(candidate.tools) || candidate.tools.some((tool) => typeof tool !== "string" || !BUILTIN_TOOL_NAMES2.has(tool))) return void 0;
  return [...new Set(candidate.tools)];
}
function readSessionToolSelection(entries) {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.type !== "custom" || entry.customType !== TOOL_SELECTION_TYPE) continue;
    const tools = parseToolSelectionData(entry.data);
    if (tools === void 0) continue;
    return tools === CLEARED ? void 0 : tools;
  }
  return void 0;
}

// lib/session-detail-snapshot.ts
function buildSessionDetailSnapshot(sessionManager, options) {
  const pricingMap = readPersistedPricingCatalogSync();
  const resolveRate = (model, provider) => resolvePricingRateFromMap(pricingMap, model, provider);
  const entries = sessionManager.getEntries();
  const leafId = sessionManager.getLeafId();
  const projectedTree = projectTreeForResponse(sessionManager.getTree());
  const tree = options.summaryTree ? toSummaryTree(projectedTree) : projectedTree;
  const context = buildSessionContext(entries, leafId, {
    deferThinking: options.deferThinking,
    deferToolResults: options.deferToolResults,
    deferToolResultImages: options.deferToolResultImages,
    tail: options.tail,
    sessionId: options.sessionId,
    resolveRate
  });
  const totalActiveMs = computeSessionTotalActiveMs(entries);
  const stats = computeSessionStats(entries, { resolveRate });
  const latestEntry = entries[entries.length - 1];
  const snapshotRevision = computeSessionRevision({
    filePath: options.filePath,
    sourceId: options.sourceId,
    entryCount: entries.length,
    latestEntryId: typeof latestEntry?.id === "string" ? latestEntry.id : null,
    leafId: leafId ?? null,
    unstable: options.unstable,
    ...options.fingerprint ? { fingerprint: options.fingerprint } : {}
  });
  const firstUserEntry = entries.find((entry) => entry.type === "message" && entry.message.role === "user");
  const firstUserMessage = firstUserEntry?.type === "message" ? firstUserEntry.message : void 0;
  const firstMessage = firstUserMessage?.role === "user" ? (() => {
    const content = firstUserMessage.content;
    return typeof content === "string" ? content : (Array.isArray(content) ? content.find((block) => block.type === "text")?.text ?? "" : "") || "(no messages)";
  })() : "(no messages)";
  const header = sessionManager.getHeader();
  const subagent = header ? readSubagentRun(entries, header.id, options.filePath) : null;
  const toolNames = readSubagentSessionResources(entries)?.tools ?? readSessionToolSelection(entries);
  return {
    leafId,
    tree,
    context,
    stats,
    totalActiveMs,
    snapshotRevision,
    header,
    sessionName: sessionManager.getSessionName(),
    firstMessage,
    subagent,
    toolNames
  };
}

// lib/session-detail-manager-cache.ts
var SessionDetailManagerCache = class {
  constructor(limits) {
    this.limits = limits;
    this.entries = /* @__PURE__ */ new Map();
    this.totalBytes = 0;
  }
  get(filePath, fingerprint, bytes) {
    const cached = this.entries.get(filePath);
    if (!cached) return void 0;
    if (cached.fingerprint !== fingerprint || cached.bytes !== bytes) {
      this.delete(filePath);
      return void 0;
    }
    this.entries.delete(filePath);
    this.entries.set(filePath, cached);
    return cached.manager;
  }
  set(filePath, fingerprint, bytes, manager) {
    this.delete(filePath);
    if (!Number.isFinite(bytes) || bytes < 0 || bytes > this.limits.maxFileBytes || bytes > this.limits.maxTotalBytes || this.limits.maxEntries <= 0 || this.limits.maxTotalBytes <= 0) {
      return;
    }
    this.entries.set(filePath, { fingerprint, bytes, manager });
    this.totalBytes += bytes;
    while (this.entries.size > this.limits.maxEntries || this.totalBytes > this.limits.maxTotalBytes) {
      const oldestPath = this.entries.keys().next().value;
      if (oldestPath === void 0) break;
      this.delete(oldestPath);
    }
  }
  delete(filePath) {
    const cached = this.entries.get(filePath);
    if (!cached) return;
    this.entries.delete(filePath);
    this.totalBytes -= cached.bytes;
  }
  getSize() {
    return this.entries.size;
  }
  getTotalBytes() {
    return this.totalBytes;
  }
};

// lib/session-history-indexer.ts
var fs2 = __toESM(require("fs"));
var importSessionManagerNative = new Function("specifier", "return import(specifier)");
var HistoryConflictError = class extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 409;
    this.retryable = true;
    this.name = "HistoryConflictError";
  }
};
var HistoryBudgetExceededError = class extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 503;
    this.retryable = true;
    this.name = "HistoryBudgetExceededError";
  }
};
var CursorNotFoundError = class extends Error {
  constructor(cursor) {
    super(`Cursor not found in session file: ${cursor}`);
    this.statusCode = 404;
    this.name = "CursorNotFoundError";
  }
};
var UnsupportedSessionVersionError = class extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 500;
    this.name = "UnsupportedSessionVersionError";
  }
};
var MAX_CACHED_FILES = 4;
var MAX_TOTAL_METADATA_ENTRIES = 1e5;
var MAX_LINE_BYTES = 32 * 1024 * 1024;
var MAX_PAGE_BYTES2 = 64 * 1024 * 1024;
function extractFingerprint(stat) {
  return {
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    ino: stat.ino,
    dev: stat.dev,
    ctimeMs: stat.ctimeMs
  };
}
var SessionHistoryIndexer = class _SessionHistoryIndexer {
  constructor() {
    this.cache = /* @__PURE__ */ new Map();
    this.totalBytesRead = 0;
  }
  static {
    this.bytesReadInstrument = 0;
  }
  getCacheSize() {
    return this.cache.size;
  }
  getTotalBytesRead() {
    return this.totalBytesRead;
  }
  resetBytesRead() {
    this.totalBytesRead = 0;
  }
  getTotalMetadataCount() {
    let sum = 0;
    for (const item of this.cache.values()) {
      sum += item.entries.length;
    }
    return sum;
  }
  clearCache() {
    this.cache.clear();
  }
  isSameFingerprint(a, b) {
    return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino && a.dev === b.dev && a.ctimeMs === b.ctimeMs;
  }
  evictLruIfNeeded(incomingCount, incomingFilePath) {
    if (incomingCount > MAX_TOTAL_METADATA_ENTRIES) {
      throw new HistoryBudgetExceededError(
        `Session history metadata budget exceeded (${incomingCount} > ${MAX_TOTAL_METADATA_ENTRIES})`
      );
    }
    while (this.cache.size >= MAX_CACHED_FILES && !this.cache.has(incomingFilePath) || this.getTotalMetadataCount() + incomingCount > MAX_TOTAL_METADATA_ENTRIES) {
      let oldestKey = null;
      let oldestTime = Infinity;
      for (const [key, item] of this.cache.entries()) {
        if (key === incomingFilePath) continue;
        if (item.lastAccessed < oldestTime) {
          oldestTime = item.lastAccessed;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      this.cache.delete(oldestKey);
    }
    if (this.getTotalMetadataCount() + incomingCount > MAX_TOTAL_METADATA_ENTRIES) {
      throw new HistoryBudgetExceededError(
        `Session history metadata budget exceeded (${this.getTotalMetadataCount() + incomingCount} > ${MAX_TOTAL_METADATA_ENTRIES})`
      );
    }
  }
  /**
   * Scan JSONL file in bounded streaming chunks and build index.
   */
  getOrBuildIndex(filePath) {
    const existing = this.cache.get(filePath);
    if (existing) {
      let currentStat;
      try {
        currentStat = fs2.statSync(filePath);
      } catch (err) {
        this.cache.delete(filePath);
        throw err;
      }
      const currentFingerprint = extractFingerprint(currentStat);
      if (this.isSameFingerprint(existing.fingerprint, currentFingerprint)) {
        existing.lastAccessed = performance.now();
        return existing;
      }
      this.cache.delete(filePath);
    }
    const index = this.scanFile(filePath);
    if (!index) throw new HistoryConflictError(`Session file modified during indexing: ${filePath}`);
    this.evictLruIfNeeded(index.entries.length, filePath);
    this.cache.set(filePath, index);
    return index;
  }
  scanFile(filePath) {
    let fd;
    try {
      fd = fs2.openSync(filePath, "r");
    } catch (err) {
      const e = err;
      if (e.code === "ENOENT") {
        const customErr = new Error(`Session file not found: ${filePath}`);
        customErr.code = "ENOENT";
        throw customErr;
      }
      throw err;
    }
    try {
      const statStartFd = fs2.fstatSync(fd);
      let statStartPath;
      try {
        statStartPath = fs2.statSync(filePath);
      } catch {
        return null;
      }
      if (statStartFd.ino !== statStartPath.ino || statStartFd.dev !== statStartPath.dev || statStartFd.ctimeMs !== statStartPath.ctimeMs) {
        return null;
      }
      const startFingerprint = extractFingerprint(statStartFd);
      const CHUNK_SIZE = 64 * 1024;
      const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
      let fileOffset = 0;
      let lineChunks = [];
      let currentLineBytes = 0;
      const entries = [];
      const byId = /* @__PURE__ */ new Map();
      let sessionVersion = 1;
      let lineIndex = 0;
      let headerCwd;
      let headerSeen = false;
      while (fileOffset < statStartFd.size) {
        const toRead = Math.min(CHUNK_SIZE, statStartFd.size - fileOffset);
        const bytesRead = fs2.readSync(fd, buffer, 0, toRead, fileOffset);
        if (bytesRead === 0) break;
        _SessionHistoryIndexer.bytesReadInstrument += bytesRead;
        this.totalBytesRead += bytesRead;
        const currentChunk = buffer.subarray(0, bytesRead);
        let chunkStart = 0;
        for (let i = currentChunk.indexOf(10); i !== -1; i = currentChunk.indexOf(10, i + 1)) {
          const linePart = currentChunk.subarray(chunkStart, i);
          if (currentLineBytes + linePart.length > MAX_LINE_BYTES) {
            throw new HistoryBudgetExceededError("Session file line length exceeded 32MiB budget");
          }
          let fullLineBuf;
          if (lineChunks.length === 0) {
            fullLineBuf = linePart;
          } else {
            lineChunks.push(linePart);
            fullLineBuf = Buffer.concat(lineChunks);
            lineChunks = [];
            currentLineBytes = 0;
          }
          const lineByteOffset = fileOffset + chunkStart - (fullLineBuf.length - linePart.length);
          this.processLine(
            fullLineBuf,
            lineByteOffset,
            fullLineBuf.length,
            entries,
            byId,
            lineIndex,
            (v, cwd) => {
              sessionVersion = v;
              headerCwd = cwd;
              headerSeen = true;
            },
            headerSeen
          );
          lineIndex++;
          chunkStart = i + 1;
        }
        if (chunkStart < bytesRead) {
          const remainder = currentChunk.subarray(chunkStart, bytesRead);
          lineChunks.push(Buffer.from(remainder));
          currentLineBytes += remainder.length;
          if (currentLineBytes > MAX_LINE_BYTES) {
            throw new HistoryBudgetExceededError(
              `Session file line length exceeded 32MiB budget (${currentLineBytes} > ${MAX_LINE_BYTES})`
            );
          }
        }
        fileOffset += bytesRead;
      }
      if (lineChunks.length > 0) {
        const finalBuf = lineChunks.length === 1 ? lineChunks[0] : Buffer.concat(lineChunks);
        const lineByteOffset = fileOffset - finalBuf.length;
        this.processLine(
          finalBuf,
          lineByteOffset,
          finalBuf.length,
          entries,
          byId,
          lineIndex,
          (v, cwd) => {
            sessionVersion = v;
            headerCwd = cwd;
            headerSeen = true;
          },
          headerSeen
        );
      }
      if (!headerSeen) throw new Error("Session file has no valid session header");
      const statEndFd = fs2.fstatSync(fd);
      let statEndPath;
      try {
        statEndPath = fs2.statSync(filePath);
      } catch {
        return null;
      }
      const endFingerprint = extractFingerprint(statEndFd);
      if (!this.isSameFingerprint(startFingerprint, endFingerprint)) {
        return null;
      }
      const pathFingerprint = extractFingerprint(statEndPath);
      if (!this.isSameFingerprint(endFingerprint, pathFingerprint)) {
        return null;
      }
      return {
        filePath,
        fingerprint: endFingerprint,
        entries,
        byId,
        lastAccessed: performance.now(),
        version: sessionVersion,
        headerCwd
      };
    } finally {
      fs2.closeSync(fd);
    }
  }
  processLine(lineBuf, offset, length, entries, byId, lineIndex, setHeaderInfo, headerAlreadySeen) {
    let lineStr = lineBuf.toString("utf8");
    if (lineStr.endsWith("\r")) {
      lineStr = lineStr.slice(0, -1);
    }
    const trimmed = lineStr.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    if (!headerAlreadySeen) {
      if (parsed.type !== "session" || typeof parsed.id !== "string") {
        throw new Error("First valid entry in session file must be a session header");
      }
      let version = 1;
      if (typeof parsed.version === "number") {
        version = parsed.version;
      }
      if (version > 3) {
        throw new UnsupportedSessionVersionError(
          `Session file version ${version} exceeds supported maximum version 3`
        );
      }
      const cwd = typeof parsed.cwd === "string" ? parsed.cwd : void 0;
      setHeaderInfo(version, cwd);
      return;
    }
    if (typeof parsed.id !== "string" || !parsed.id) {
      return;
    }
    if (entries.length >= MAX_TOTAL_METADATA_ENTRIES) {
      throw new HistoryBudgetExceededError(
        `Session history metadata entry budget exceeded (${entries.length + 1} > ${MAX_TOTAL_METADATA_ENTRIES})`
      );
    }
    const type = typeof parsed.type === "string" ? parsed.type : "message";
    const parentId = typeof parsed.parentId === "string" ? parsed.parentId : null;
    const metadata = sessionEntryToMetadata({ ...parsed, type, parentId });
    const meta = { ...metadata, offset, length, type };
    entries.push(meta);
    byId.set(meta.id, meta);
  }
  /**
   * Read context for active branch via seek reads.
   * Produces final JSON string directly in Worker.
   */
  async queryContext(filePath, options) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.querySnapshot(filePath, options);
      } catch (error) {
        if (!(error instanceof HistoryConflictError)) throw error;
        this.cache.delete(filePath);
        if (attempt === 1) throw error;
      }
    }
    throw new HistoryConflictError("Session changed repeatedly during history read");
  }
  async querySnapshot(filePath, options) {
    const index = this.getOrBuildIndex(filePath);
    if (index.version < 2) {
      throw new UnsupportedSessionVersionError("Session v1 requires migration to stable entry IDs before indexed history reads");
    }
    if (index.version === 2) {
      let rawContent;
      let fd2;
      try {
        fd2 = fs2.openSync(filePath, "r");
      } catch (err) {
        const e = err;
        if (e.code === "ENOENT") {
          const customErr = new Error(`Session file not found: ${filePath}`);
          customErr.code = "ENOENT";
          throw customErr;
        }
        throw err;
      }
      try {
        const statBefore = fs2.fstatSync(fd2);
        if (!this.isSameFingerprint(extractFingerprint(statBefore), index.fingerprint)) {
          throw new HistoryConflictError("Legacy session changed after indexing");
        }
        if (statBefore.size > MAX_PAGE_BYTES2) throw new HistoryBudgetExceededError("Legacy session exceeds 64MiB read budget");
        const buf = Buffer.allocUnsafe(statBefore.size);
        const bytesRead = fs2.readSync(fd2, buf, 0, statBefore.size, 0);
        _SessionHistoryIndexer.bytesReadInstrument += bytesRead;
        this.totalBytesRead += bytesRead;
        const statAfter = fs2.fstatSync(fd2);
        if (bytesRead !== statBefore.size || !this.isSameFingerprint(extractFingerprint(statBefore), extractFingerprint(statAfter)) || !this.isSameFingerprint(extractFingerprint(statAfter), extractFingerprint(fs2.statSync(filePath)))) {
          throw new HistoryConflictError(`Legacy session file changed during read: ${filePath}`);
        }
        rawContent = buf.subarray(0, bytesRead).toString("utf8");
      } finally {
        fs2.closeSync(fd2);
      }
      const lines = rawContent.split("\n");
      const rawEntries = [];
      for (const l of lines) {
        const trimmed = l.trim();
        if (!trimmed) continue;
        try {
          rawEntries.push(JSON.parse(trimmed));
        } catch {
        }
      }
      const { SessionManager } = await importSessionManagerNative("@earendil-works/pi-coding-agent");
      const sm = SessionManager.inMemory(index.headerCwd || process.cwd(), void 0, rawEntries);
      const entries = sm.getEntries();
      const cursor = options.before ?? options.leafId;
      if (options.requireCursor && cursor && !entries.some((entry) => entry.id === cursor)) {
        throw new CursorNotFoundError(cursor);
      }
      const contextEntries = options.onlyEntry ? entries.filter((entry) => entry.id === options.leafId) : entries;
      const context2 = buildSessionContext(contextEntries, options.leafId, {
        tail: options.tail,
        excludeLeaf: Boolean(options.before),
        before: options.before,
        deferThinking: options.deferThinking,
        deferToolResultImages: options.deferToolResultImages,
        sessionId: options.sessionId
      });
      return JSON.stringify({
        context: context2,
        tail: options.tail ?? 50,
        before: options.before ?? null
      });
    }
    const { leafId, tail = 50, before, deferThinking, deferToolResultImages, sessionId, requireCursor } = options;
    const effectiveCursor = before !== void 0 && before !== null ? before : leafId === null ? null : leafId ?? void 0;
    if (requireCursor && effectiveCursor && !index.byId.has(effectiveCursor)) {
      throw new CursorNotFoundError(effectiveCursor);
    }
    const startNode = effectiveCursor ? index.byId.get(effectiveCursor) : effectiveCursor === null ? void 0 : index.entries[index.entries.length - 1];
    const byId = index.byId;
    const branchSettings = resolveBranchSettingsFromChain(
      startNode,
      (node) => node.parentId ? byId.get(node.parentId) : void 0
    );
    const pageMetaChain = options.onlyEntry ? startNode ? [startNode] : [] : effectiveCursor === null ? [] : traverseAncestorChain(
      startNode,
      (node) => node.parentId ? byId.get(node.parentId) : void 0,
      tail,
      Boolean(before),
      rawWindowCap(tail)
    );
    let totalPageBytes = 0;
    for (const meta of pageMetaChain) {
      totalPageBytes += meta.length;
    }
    if (totalPageBytes > MAX_PAGE_BYTES2) {
      throw new HistoryBudgetExceededError(
        `Session page bytes exceed 64MiB budget (${totalPageBytes} > ${MAX_PAGE_BYTES2})`
      );
    }
    if (pageMetaChain.length === 0) {
      const emptyContext = {
        messages: [],
        entryIds: [],
        oldestEntryId: null,
        hasMore: false,
        thinkingLevel: branchSettings.thinkingLevel,
        model: branchSettings.model
      };
      return JSON.stringify({
        context: emptyContext,
        tail,
        before: before ?? null
      });
    }
    const pageEntries = [];
    const fd = fs2.openSync(filePath, "r");
    try {
      const beforeFd = extractFingerprint(fs2.fstatSync(fd));
      let beforePath;
      try {
        beforePath = extractFingerprint(fs2.statSync(filePath));
      } catch {
        throw new HistoryConflictError("Session path replaced before seek read");
      }
      if (!this.isSameFingerprint(beforeFd, index.fingerprint) || !this.isSameFingerprint(beforeFd, beforePath)) {
        throw new HistoryConflictError("Session changed after indexing");
      }
      for (const meta of pageMetaChain) {
        let buf = Buffer.allocUnsafe(meta.length);
        const hooked = this.seekReadHook?.(meta.offset, meta.length);
        const bytesRead = hooked ? (buf = hooked).length : fs2.readSync(fd, buf, 0, meta.length, meta.offset);
        _SessionHistoryIndexer.bytesReadInstrument += bytesRead;
        this.totalBytesRead += bytesRead;
        if (bytesRead !== meta.length) {
          throw new HistoryConflictError("Short session page read");
        }
        let entry;
        try {
          entry = JSON.parse(buf.toString("utf8"));
        } catch {
          throw new HistoryConflictError("Session entry changed during seek read");
        }
        if (!entry || entry.id !== meta.id || entry.parentId !== meta.parentId) {
          throw new HistoryConflictError("Session entry identity changed during seek read");
        }
        pageEntries.push(entry);
      }
      const afterFd = extractFingerprint(fs2.fstatSync(fd));
      let afterPath;
      try {
        afterPath = extractFingerprint(fs2.statSync(filePath));
      } catch {
        throw new HistoryConflictError("Session path replaced during seek read");
      }
      if (!this.isSameFingerprint(beforeFd, afterFd) || !this.isSameFingerprint(afterFd, afterPath)) {
        throw new HistoryConflictError("Session changed during seek read");
      }
    } finally {
      fs2.closeSync(fd);
    }
    const contextOptions = {
      deferThinking,
      deferToolResultImages,
      sessionId,
      tail,
      excludeLeaf: Boolean(before),
      before: before ?? null
    };
    const messages = [];
    const entryIds = [];
    for (const entry of pageEntries) {
      const m = entryToUiMessage(entry, contextOptions);
      if (m) {
        messages.push(m);
        entryIds.push(entry.id);
      }
    }
    const oldestEntryId = pageEntries[0]?.id ?? null;
    const hasMore = Boolean(tail && tail > 0 && pageMetaChain[0]?.parentId);
    const context = {
      messages,
      entryIds,
      oldestEntryId,
      hasMore,
      thinkingLevel: branchSettings.thinkingLevel,
      model: branchSettings.model
    };
    return JSON.stringify({
      context,
      tail,
      before: before ?? null
    });
  }
};

// lib/session-history-worker-entry.ts
if (!import_node_worker_threads.parentPort) {
  throw new Error("session-history-worker must be run inside a Worker thread.");
}
var MAX_DETAIL_MANAGER_CACHE_BYTES = 64 * 1024 * 1024;
var cacheBudgetFromPool = Number(import_node_worker_threads.workerData?.detailManagerCacheBudgetBytes);
var detailManagerCache = new SessionDetailManagerCache({
  maxEntries: 12,
  maxTotalBytes: Number.isFinite(cacheBudgetFromPool) ? Math.min(MAX_DETAIL_MANAGER_CACHE_BYTES, Math.max(0, cacheBudgetFromPool)) : 0,
  maxFileBytes: MAX_DETAIL_MANAGER_CACHE_BYTES
});
var indexer = new SessionHistoryIndexer();
var cancelledIds = /* @__PURE__ */ new Set();
var queryInFlight = false;
var nativeImport = new Function("specifier", "return import(specifier)");
var sessionManagerModulePromise;
function loadSessionManagerModule() {
  if (!sessionManagerModulePromise) {
    let loading;
    loading = nativeImport("@earendil-works/pi-coding-agent").catch((error) => {
      if (sessionManagerModulePromise === loading) sessionManagerModulePromise = void 0;
      throw error;
    });
    sessionManagerModulePromise = loading;
  }
  return sessionManagerModulePromise;
}
import_node_worker_threads.parentPort.on("message", async (msg) => {
  if (!msg || typeof msg.id !== "number") return;
  if (msg.type === "cancel") {
    cancelledIds.add(msg.id);
    return;
  }
  if ((msg.type === "queryContext" || msg.type === "querySessionDetail") && msg.filePath) {
    if (cancelledIds.has(msg.id)) {
      cancelledIds.delete(msg.id);
      return;
    }
    if (queryInFlight) {
      const response = {
        id: msg.id,
        success: false,
        error: {
          message: "\u4F1A\u8BDD\u5386\u53F2 Worker \u5DF2\u6709\u6B63\u5728\u5904\u7406\u7684\u8BF7\u6C42\u3002",
          statusCode: 503,
          retryable: true
        }
      };
      import_node_worker_threads.parentPort.postMessage(response);
      return;
    }
    queryInFlight = true;
    try {
      let jsonString;
      let detailFingerprint = null;
      if (msg.type === "queryContext") {
        jsonString = await indexer.queryContext(msg.filePath, msg.options || {});
      } else {
        const options = msg.options;
        const { SessionManager } = await loadSessionManagerModule();
        if (cancelledIds.has(msg.id)) {
          cancelledIds.delete(msg.id);
          return;
        }
        const fingerprint = fileFingerprint(msg.filePath);
        let fileBytes;
        try {
          fileBytes = (0, import_node_fs2.statSync)(msg.filePath).size;
        } catch (error) {
          detailManagerCache.delete(msg.filePath);
          throw error;
        }
        const sessionManager = detailManagerCache.get(msg.filePath, fingerprint, fileBytes) ?? SessionManager.open(msg.filePath);
        const snapshot = buildSessionDetailSnapshot(sessionManager, {
          filePath: msg.filePath,
          sessionId: options.sessionId,
          sourceId: options.sourceId,
          summaryTree: options.summaryTree,
          deferToolResults: options.deferToolResults,
          deferThinking: options.deferThinking,
          deferToolResultImages: options.deferToolResultImages,
          tail: options.tail,
          fingerprint
        });
        if (fingerprint !== fileFingerprint(msg.filePath)) {
          detailManagerCache.delete(msg.filePath);
          throw new HistoryConflictError("\u6784\u5EFA\u4F1A\u8BDD\u8BE6\u60C5\u671F\u95F4\uFF0C\u4F1A\u8BDD\u6587\u4EF6\u53D1\u751F\u53D8\u5316\uFF0C\u8BF7\u91CD\u8BD5\u3002");
        }
        detailFingerprint = fingerprint;
        detailManagerCache.set(msg.filePath, fingerprint, fileBytes, sessionManager);
        jsonString = JSON.stringify(snapshot);
      }
      if (cancelledIds.has(msg.id)) {
        cancelledIds.delete(msg.id);
        return;
      }
      const contextOptions = msg.type === "queryContext" ? msg.options : void 0;
      const responseFingerprint = contextOptions?.includeFingerprint && Buffer.byteLength(jsonString, "utf8") <= MAX_PAGE_BYTES ? (0, import_node_crypto2.createHash)("sha256").update(HISTORY_CACHE_SCOPE).update(jsonString, "utf8").digest("hex") : detailFingerprint;
      const response = {
        id: msg.id,
        success: true,
        // A HEAD never transfers the multi-MiB body back onto the main thread.
        jsonString: contextOptions?.fingerprintOnly ? "" : jsonString,
        fingerprint: responseFingerprint
      };
      import_node_worker_threads.parentPort.postMessage(response);
    } catch (rawErr) {
      if (cancelledIds.has(msg.id)) {
        cancelledIds.delete(msg.id);
        return;
      }
      const err = rawErr;
      let statusCode = err?.statusCode;
      if (!statusCode) {
        if (rawErr instanceof HistoryConflictError) statusCode = 409;
        else if (rawErr instanceof HistoryBudgetExceededError) statusCode = 503;
        else if (rawErr instanceof CursorNotFoundError) statusCode = 404;
        else if (rawErr instanceof UnsupportedSessionVersionError) statusCode = 500;
        else statusCode = 500;
      }
      const response = {
        id: msg.id,
        success: false,
        error: {
          message: err?.message || String(rawErr),
          name: err?.name || "Error",
          statusCode,
          retryable: Boolean(err?.retryable),
          code: err?.code
        }
      };
      import_node_worker_threads.parentPort.postMessage(response);
    } finally {
      queryInFlight = false;
    }
  }
});
