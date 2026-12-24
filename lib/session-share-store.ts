import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { randomBytes } from "crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { join } from "path";
import { normalizeToolCalls } from "./normalize";
import { sliceActiveBranch } from "./session-context";
import type { AgentMessage, AssistantMessage, SessionEntry, ToolCallContent, ToolResultMessage } from "./types";

export type ShareExpiryOption = "24h" | "7d" | "never";

export interface SharedToolCallSummary {
  id: string;
  name: string;
  inputSummary: string;
  outputSummary?: string;
  isError?: boolean;
}

export interface SharedSessionMessage {
  id: string;
  role: "user" | "assistant" | "bashExecution";
  timestamp?: number;
  model?: string;
  text: string;
  thinking?: string;
  toolCalls?: SharedToolCallSummary[];
  bash?: {
    command: string;
    output: string;
    exitCode?: number;
  };
}

export interface SharedSessionSnapshot {
  version: 1;
  token: string;
  sessionId: string;
  title: string;
  cwd: string;
  model: { provider?: string; modelId?: string } | null;
  createdAt: string;
  expiresAt: string | null;
  expiresIn: ShareExpiryOption;
  revokedAt: string | null;
  createdBy: string | null;
  redactedCount: number;
  stats: {
    userMessages: number;
    assistantMessages: number;
    toolCalls: number;
  };
  messages: SharedSessionMessage[];
}

export interface SharedSessionSummary {
  token: string;
  sessionId: string;
  title: string;
  createdAt: string;
  expiresAt: string | null;
  expiresIn: ShareExpiryOption;
  createdBy: string | null;
  redactedCount: number;
  messageCount: number;
}

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
const REDACTED_MARKER = "[REDACTED]";
const MAX_TOOL_TEXT_CHARS = 2400;
const MAX_THINKING_CHARS = 4000;

export function getSharedSessionsDir(): string {
  return join(getAgentDir(), "state", "shared-sessions");
}

export function isValidShareToken(token: string): boolean {
  return typeof token === "string" && SHARE_TOKEN_RE.test(token);
}

export function isValidShareExpiryOption(value: unknown): value is ShareExpiryOption {
  return value === "24h" || value === "7d" || value === "never";
}

function computeExpiresAt(expiresIn: ShareExpiryOption, nowMs: number): string | null {
  if (expiresIn === "never") return null;
  const durationMs = expiresIn === "24h" ? 24 * 3600 * 1000 : 7 * 24 * 3600 * 1000;
  return new Date(nowMs + durationMs).toISOString();
}

export function isShareSnapshotActive(
  snapshot: Pick<SharedSessionSnapshot, "revokedAt" | "expiresAt">,
  nowMs = Date.now(),
): boolean {
  if (snapshot.revokedAt) return false;
  if (snapshot.expiresAt) {
    const exp = Date.parse(snapshot.expiresAt);
    if (!Number.isFinite(exp) || exp <= nowMs) return false;
  }
  return true;
}

function isPlaceholderValue(val: string): boolean {
  const trimmed = val.trim();
  return (
    !trimmed
    || trimmed === REDACTED_MARKER
    || trimmed === "[REDACTED PRIVATE KEY]"
    || /^\$\{[A-Za-z0-9_]+\}$/.test(trimmed)
    || /^\$[A-Za-z0-9_]+$/.test(trimmed)
    || /^<[^>]+>$/.test(trimmed)
    || /^•+$/.test(trimmed)
    || /^\*+$/.test(trimmed)
  );
}

const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const UNCLOSED_PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g;
const KNOWN_TOKEN_RE = /\b(?:sk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{16,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|xox[abposr]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{24,}|ya29\.[0-9A-Za-z_-]{16,}|(?:npm|hf)_[A-Za-z0-9]{20,}|dop_v1_[a-f0-9]{32,}|lin_api_[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,})\b/g;
const AUTH_SCHEME_RE = /\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{8,})\b/gi;
const HEADER_SECRET_RE = /\b(Authorization|Proxy-Authorization|X-API-Key|X-Auth-Token|X-Access-Token|Cookie|Set-Cookie)\s*:\s*([^\r\n]+)/gi;
const URL_CREDENTIAL_RE = /(https?:\/\/)([^:\s/@]+):([^@\s/]+)@/gi;
const URL_QUERY_SECRET_RE = /([?&](?:token|key|apikey|api_key|secret|password|passwd|auth|sig|access_token|refresh_token|client_secret|session_id|sid)=)([^&\s"'`<>]+)/gi;
const JSON_SECRET_RE = /("(?:[^"\r\n]{0,40}?(?:apiKey|api_key|accessToken|access_token|refreshToken|refresh_token|clientSecret|client_secret|password|passwd|passphrase|cookie|authorization|privateKey|private_key|botToken|bot_token|webhookSecret|webhook_secret|secret|token))"\s*:\s*")([^"\r\n]{4,})(")/gi;
const ENV_SECRET_RE = /(\b[A-Z0-9_]*(?:API_KEY|APIKEY|SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|COOKIE|PRIVATE_KEY|ACCESS_KEY|AUTH_KEY|BOT_TOKEN)[A-Z0-9_]*\s*=\s*)(?:"([^"\r\n]{4,})"|'([^'\r\n]{4,})'|([^\s,;'"`}\]]{4,}))/g;
const CLI_FLAG_SECRET_RE = /(--?(?:api-key|apikey|token|password|passwd|secret|auth|cookie|client-secret)(?:=|\s+))(?:"([^"\r\n]{4,})"|'([^'\r\n]{4,})'|([^\s"'`]{4,}))/gi;

/** Redact API keys, Bearer/Basic tokens, Cookies, passwords, private keys, and credential URLs. */
export function sanitizeShareText(input: string): { text: string; count: number } {
  if (!input) return { text: "", count: 0 };
  let count = 0;
  let out = input;

  out = out.replace(PEM_PRIVATE_KEY_RE, () => {
    count += 1;
    return "[REDACTED PRIVATE KEY]";
  });
  out = out.replace(UNCLOSED_PEM_PRIVATE_KEY_RE, () => {
    count += 1;
    return "[REDACTED PRIVATE KEY]";
  });

  out = out.replace(URL_CREDENTIAL_RE, (_m, proto: string) => {
    count += 1;
    return `${proto}${REDACTED_MARKER}:${REDACTED_MARKER}@`;
  });

  out = out.replace(URL_QUERY_SECRET_RE, (m, prefix: string, val: string) => {
    if (isPlaceholderValue(val)) return m;
    count += 1;
    return `${prefix}${REDACTED_MARKER}`;
  });

  out = out.replace(HEADER_SECRET_RE, (m, header: string, val: string) => {
    if (isPlaceholderValue(val)) return m;
    count += 1;
    return `${header}: ${REDACTED_MARKER}`;
  });

  out = out.replace(AUTH_SCHEME_RE, (m, scheme: string, val: string) => {
    if (isPlaceholderValue(val)) return m;
    count += 1;
    return `${scheme} ${REDACTED_MARKER}`;
  });

  out = out.replace(JSON_SECRET_RE, (m, prefix: string, val: string, suffix: string) => {
    if (isPlaceholderValue(val)) return m;
    count += 1;
    return `${prefix}${REDACTED_MARKER}${suffix}`;
  });

  out = out.replace(ENV_SECRET_RE, (m, prefix: string, dq?: string, sq?: string, bare?: string) => {
    const val = dq ?? sq ?? bare ?? "";
    if (isPlaceholderValue(val)) return m;
    count += 1;
    return dq !== undefined ? `${prefix}"${REDACTED_MARKER}"`
      : sq !== undefined ? `${prefix}'${REDACTED_MARKER}'`
      : `${prefix}${REDACTED_MARKER}`;
  });

  out = out.replace(CLI_FLAG_SECRET_RE, (m, prefix: string, dq?: string, sq?: string, bare?: string) => {
    const val = dq ?? sq ?? bare ?? "";
    if (isPlaceholderValue(val)) return m;
    count += 1;
    return dq !== undefined ? `${prefix}"${REDACTED_MARKER}"`
      : sq !== undefined ? `${prefix}'${REDACTED_MARKER}'`
      : `${prefix}${REDACTED_MARKER}`;
  });

  out = out.replace(KNOWN_TOKEN_RE, () => {
    count += 1;
    return REDACTED_MARKER;
  });

  return { text: out, count };
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... (已截断，共 ${text.length} 字符)`;
}

function summarizeToolInput(input: Record<string, unknown>): { summary: string; redactedCount: number } {
  let redactedCount = 0;
  const serialized = (() => {
    try {
      return JSON.stringify(input, null, 2);
    } catch {
      return String(input);
    }
  })();
  const sanitized = sanitizeShareText(serialized);
  redactedCount += sanitized.count;
  return {
    summary: truncateText(sanitized.text, MAX_TOOL_TEXT_CHARS),
    redactedCount,
  };
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
      const text = (block as { text?: unknown }).text;
      if (typeof text === "string" && text.trim()) parts.push(text);
    }
  }
  return parts.join("\n\n");
}

function extractThinkingText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: unknown }).type === "thinking") {
      const thinking = (block as { thinking?: unknown }).thinking;
      if (typeof thinking === "string" && thinking.trim()) parts.push(thinking);
    }
  }
  return parts.join("\n\n");
}

export function buildSharedSessionMessages(
  entries: readonly SessionEntry[],
  leafId: string | null,
): {
  messages: SharedSessionMessage[];
  stats: { userMessages: number; assistantMessages: number; toolCalls: number };
  redactedCount: number;
  model: { provider?: string; modelId?: string } | null;
} {
  const effectiveLeafId = leafId ?? entries[entries.length - 1]?.id ?? null;
  const branchEntries = effectiveLeafId && entries.length > 0
    ? sliceActiveBranch([...entries], effectiveLeafId, entries.length)
    : [...entries];

  const toolResultsByCallId = new Map<string, { text: string; isError: boolean }>();
  for (const entry of branchEntries) {
    if (entry.type !== "message") continue;
    const msg = entry.message as AgentMessage;
    if (msg.role === "toolResult") {
      const tr = msg as ToolResultMessage;
      if (tr.toolCallId) {
        toolResultsByCallId.set(tr.toolCallId, {
          text: extractMessageText(tr.content),
          isError: tr.isError === true,
        });
      }
    }
  }

  let redactedCount = 0;
  let userMessages = 0;
  let assistantMessages = 0;
  let toolCallsCount = 0;
  let latestModel: { provider?: string; modelId?: string } | null = null;
  const messages: SharedSessionMessage[] = [];

  for (const entry of branchEntries) {
    if (entry.type === "model_change") {
      latestModel = { provider: entry.provider, modelId: entry.modelId };
      continue;
    }
    if (entry.type !== "message") continue;
    const rawMsg = entry.message as AgentMessage;
    if (rawMsg.role === "user") {
      userMessages += 1;
      const sanitized = sanitizeShareText(extractMessageText(rawMsg.content));
      redactedCount += sanitized.count;
      messages.push({
        id: entry.id,
        role: "user",
        ...(typeof rawMsg.timestamp === "number" ? { timestamp: rawMsg.timestamp } : {}),
        text: sanitized.text,
      });
      continue;
    }
    if (rawMsg.role === "bashExecution") {
      const cmdSan = sanitizeShareText(rawMsg.command ?? "");
      const outSan = sanitizeShareText(rawMsg.output ?? "");
      redactedCount += cmdSan.count + outSan.count;
      messages.push({
        id: entry.id,
        role: "bashExecution",
        ...(typeof rawMsg.timestamp === "number" ? { timestamp: rawMsg.timestamp } : {}),
        text: "",
        bash: {
          command: cmdSan.text,
          output: truncateText(outSan.text, MAX_TOOL_TEXT_CHARS),
          ...(typeof rawMsg.exitCode === "number" ? { exitCode: rawMsg.exitCode } : {}),
        },
      });
      continue;
    }
    if (rawMsg.role === "assistant") {
      const assistant = normalizeToolCalls(rawMsg) as AssistantMessage;
      if (assistant.retryAttempt) continue;
      if (assistant.provider || assistant.model) {
        latestModel = {
          ...(assistant.provider ? { provider: assistant.provider } : {}),
          ...(assistant.model ? { modelId: assistant.model } : {}),
        };
      }
      assistantMessages += 1;
      const textSan = sanitizeShareText(extractMessageText(assistant.content));
      redactedCount += textSan.count;
      const rawThinking = extractThinkingText(assistant.content);
      let thinking: string | undefined;
      if (rawThinking) {
        const thinkSan = sanitizeShareText(rawThinking);
        redactedCount += thinkSan.count;
        thinking = truncateText(thinkSan.text, MAX_THINKING_CHARS);
      }

      const calls: SharedToolCallSummary[] = [];
      for (const block of Array.isArray(assistant.content) ? assistant.content : []) {
        if (!block || block.type !== "toolCall") continue;
        const tc = block as ToolCallContent;
        toolCallsCount += 1;
        const inputSum = summarizeToolInput(tc.input ?? {});
        redactedCount += inputSum.redactedCount;
        const matchedResult = tc.toolCallId ? toolResultsByCallId.get(tc.toolCallId) : undefined;
        let outputSummary: string | undefined;
        if (matchedResult?.text) {
          const outSan = sanitizeShareText(matchedResult.text);
          redactedCount += outSan.count;
          outputSummary = truncateText(outSan.text, MAX_TOOL_TEXT_CHARS);
        }
        calls.push({
          id: tc.toolCallId || `${entry.id}-${calls.length}`,
          name: tc.toolName || "tool",
          inputSummary: inputSum.summary,
          ...(outputSummary !== undefined ? { outputSummary } : {}),
          ...(matchedResult?.isError ? { isError: true } : {}),
        });
      }

      messages.push({
        id: entry.id,
        role: "assistant",
        ...(typeof assistant.timestamp === "number" ? { timestamp: assistant.timestamp } : {}),
        ...(assistant.model ? { model: assistant.model } : {}),
        text: textSan.text,
        ...(thinking ? { thinking } : {}),
        ...(calls.length > 0 ? { toolCalls: calls } : {}),
      });
    }
  }

  return {
    messages,
    stats: {
      userMessages,
      assistantMessages,
      toolCalls: toolCallsCount,
    },
    redactedCount,
    model: latestModel,
  };
}

function shareFilePath(token: string): string {
  if (!isValidShareToken(token)) {
    throw new Error("无效的分享链接标识");
  }
  return join(getSharedSessionsDir(), `${token}.json`);
}

function writeSnapshotAtomic(snapshot: SharedSessionSnapshot): void {
  const dir = getSharedSessionsDir();
  mkdirSync(dir, { recursive: true });
  const target = shareFilePath(snapshot.token);
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(snapshot, null, 2), { encoding: "utf8" });
  renameSync(tmp, target);
}

export function createSessionShare(options: {
  sessionId: string;
  title: string;
  cwd: string;
  entries: readonly SessionEntry[];
  leafId: string | null;
  expiresIn?: ShareExpiryOption;
  createdBy?: string | null;
  nowMs?: number;
}): SharedSessionSnapshot {
  const nowMs = options.nowMs ?? Date.now();
  const expiresIn: ShareExpiryOption = isValidShareExpiryOption(options.expiresIn) ? options.expiresIn : "7d";
  const token = randomBytes(24).toString("base64url");
  const built = buildSharedSessionMessages(options.entries, options.leafId);
  const titleSan = sanitizeShareText(options.title.trim() || options.sessionId);
  const cwdSan = sanitizeShareText(options.cwd || "");
  const totalRedacted = built.redactedCount + titleSan.count + cwdSan.count;

  const snapshot: SharedSessionSnapshot = {
    version: 1,
    token,
    sessionId: options.sessionId,
    title: titleSan.text,
    cwd: cwdSan.text,
    model: built.model,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: computeExpiresAt(expiresIn, nowMs),
    expiresIn,
    revokedAt: null,
    createdBy: options.createdBy ?? null,
    redactedCount: totalRedacted,
    stats: built.stats,
    messages: built.messages,
  };

  writeSnapshotAtomic(snapshot);
  return snapshot;
}

export function readSessionShare(token: string, options: { includeInactive?: boolean; nowMs?: number } = {}): SharedSessionSnapshot | null {
  if (!isValidShareToken(token)) return null;
  const filePath = join(getSharedSessionsDir(), `${token}.json`);
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as SharedSessionSnapshot;
    if (!parsed || typeof parsed !== "object" || parsed.token !== token) return null;
    if (!options.includeInactive && !isShareSnapshotActive(parsed, options.nowMs)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function toShareSummary(snapshot: SharedSessionSnapshot): SharedSessionSummary {
  return {
    token: snapshot.token,
    sessionId: snapshot.sessionId,
    title: snapshot.title,
    createdAt: snapshot.createdAt,
    expiresAt: snapshot.expiresAt,
    expiresIn: snapshot.expiresIn,
    createdBy: snapshot.createdBy,
    redactedCount: snapshot.redactedCount,
    messageCount: snapshot.messages.length,
  };
}

export function listSessionShares(options: {
  sessionId?: string;
  createdBy?: string;
  nowMs?: number;
} = {}): SharedSessionSummary[] {
  const dir = getSharedSessionsDir();
  if (!existsSync(dir)) return [];
  const nowMs = options.nowMs ?? Date.now();
  const out: SharedSessionSnapshot[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const token = name.slice(0, -".json".length);
    const snap = readSessionShare(token, { includeInactive: false, nowMs });
    if (!snap) continue;
    if (options.sessionId && snap.sessionId !== options.sessionId) continue;
    if (options.createdBy !== undefined && snap.createdBy !== options.createdBy) continue;
    out.push(snap);
  }
  out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return out.map(toShareSummary);
}

export function revokeSessionShare(token: string, nowMs = Date.now()): SharedSessionSnapshot | null {
  const existing = readSessionShare(token, { includeInactive: true, nowMs });
  if (!existing) return null;
  if (existing.revokedAt) return existing;
  const updated: SharedSessionSnapshot = {
    ...existing,
    revokedAt: new Date(nowMs).toISOString(),
  };
  writeSnapshotAtomic(updated);
  return updated;
}
