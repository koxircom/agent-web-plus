import { createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const FEISHU_HOOK_URL_REGEX = /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]+$/;
export const FEISHU_TENANT_TOKEN_URL = "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal";
export const FEISHU_IM_MESSAGES_URL = "https://open.feishu.cn/open-apis/im/v1/messages";
export const FEISHU_APP_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;
export const FEISHU_CALLBACK_PATH = "/api/notifications/feishu/callback";
const LEDGER_VERSION = 1 as const;
const ACTION_TOKENS_VERSION = 1 as const;
const MAX_QUEUED_NOTIFICATIONS = 32;
const MAX_LEDGER_ENTRIES = 300;
const MAX_ACTION_TOKENS = 500;
const ACTION_TOKEN_TTL_MS = 30 * 60 * 1_000;
const NOTIFICATION_TIMEOUT_MS = 5_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_LIVE_NOTIFICATIONS_PER_WINDOW = 20;
export const DEFAULT_FEISHU_MIN_DURATION_SECONDS = 10;
export const MAX_FEISHU_MIN_DURATION_SECONDS = 3600;

export type FeishuMessageFormat = "text" | "interactive";
export type FeishuDeliveryMode = "webhook" | "app";
export type FeishuReceiveIdType = "chat_id" | "open_id" | "user_id" | "union_id" | "email";
export type FeishuTaskSource = "pi-durable" | "pi" | "antigravity" | "codex";

export interface FeishuNotificationEventsConfig {
  durableCompleted: boolean;
  durableFailed: boolean;
  swarmCompleted: boolean;
  swarmFailed: boolean;
  swarmDecisionNeeded: boolean;
  codexAttention: boolean;
  askUserPending: boolean;
}

export const DEFAULT_FEISHU_EVENTS: FeishuNotificationEventsConfig = Object.freeze({
  durableCompleted: true,
  durableFailed: true,
  swarmCompleted: true,
  swarmFailed: true,
  swarmDecisionNeeded: true,
  codexAttention: true,
  askUserPending: true,
});

export interface FeishuRawConfig {
  enabled: boolean;
  deliveryMode: FeishuDeliveryMode;
  webhookUrl: string;
  secret: string;
  appId: string;
  appSecret: string;
  receiveIdType: FeishuReceiveIdType;
  receiveId: string;
  callbackVerificationToken: string;
  callbackEncryptKey: string;
  messageFormat: FeishuMessageFormat;
  baseUrl: string;
  minDurationSeconds: number;
  events: FeishuNotificationEventsConfig;
}

export interface FeishuDeliveryLogItem {
  key: string;
  eventType: string;
  status: "sent" | "rejected" | "unknown";
  reason?: string;
  updatedAt: string;
}

export interface FeishuNotificationSummary {
  enabled: boolean;
  configured: boolean;
  deliveryMode: FeishuDeliveryMode;
  webhookMasked: string | null;
  hasSecret: boolean;
  appIdMasked: string | null;
  hasAppSecret: boolean;
  receiveIdType: FeishuReceiveIdType;
  receiveIdMasked: string | null;
  hasCallbackToken: boolean;
  hasCallbackEncryptKey: boolean;
  callbackPath: string;
  messageFormat: FeishuMessageFormat;
  baseUrl: string;
  minDurationSeconds: number;
  events: FeishuNotificationEventsConfig;
  recentDeliveries: FeishuDeliveryLogItem[];
}

export interface SaveFeishuConfigInput {
  enabled?: boolean;
  deliveryMode?: FeishuDeliveryMode;
  webhookUrl?: string;
  secret?: string;
  clearSecret?: boolean;
  appId?: string;
  appSecret?: string;
  clearAppSecret?: boolean;
  receiveIdType?: FeishuReceiveIdType;
  receiveId?: string;
  callbackVerificationToken?: string;
  clearCallbackToken?: boolean;
  callbackEncryptKey?: string;
  clearCallbackEncryptKey?: boolean;
  messageFormat?: FeishuMessageFormat;
  baseUrl?: string;
  minDurationSeconds?: number;
  events?: Partial<FeishuNotificationEventsConfig>;
  agentDir?: string;
}

export interface DurableRunTerminalNoticeInput {
  runId: string;
  sessionId: string;
  status: "completed" | "failed" | "aborted";
  durationMs?: number;
  stopReason?: string;
  source?: FeishuTaskSource;
  sessionTitle?: string;
  queuedTaskCount?: number;
  enforceMinDuration?: boolean;
  agentDir?: string;
  fetchImpl?: typeof fetch;
  allowCustomEndpoint?: boolean;
  allowInTests?: boolean;
}

export interface SwarmEventNoticeInput {
  swarmId: string;
  event: "completed" | "failed" | "decision_needed";
  status: string;
  sessionId?: string;
  workerName?: string;
  options?: string[];
  succeededCount?: number;
  totalCount?: number;
  agentDir?: string;
  fetchImpl?: typeof fetch;
  allowCustomEndpoint?: boolean;
  allowInTests?: boolean;
}

export interface CodexAttentionNativeInput {
  sessionId: string;
  requestId: string;
  kind: "question" | "manual-action";
  agentDir?: string;
  fetchImpl?: typeof fetch;
  allowCustomEndpoint?: boolean;
  allowInTests?: boolean;
}

export interface AskUserInteractiveNoticeInput {
  sessionId: string;
  requestId: string;
  question?: string;
  method?: "custom" | "select" | "confirm" | "input";
  options?: string[];
  agentDir?: string;
  fetchImpl?: typeof fetch;
  allowCustomEndpoint?: boolean;
  allowInTests?: boolean;
  authEndpoint?: string;
  messageEndpoint?: string;
}

export type FeishuActionTokenPayload =
  | {
      kind: "swarm_decision";
      swarmId: string;
      workerName: string;
      answer: string;
    }
  | {
      kind: "codex_decision";
      sessionId: string;
      requestId: string;
      value: string;
      cancelled?: boolean;
    }
  | {
      kind: "ask_user_reply";
      sessionId: string;
      requestId: string;
      value: string;
      method?: "custom" | "select" | "confirm" | "input";
      optionIndex?: number;
      cancelled?: boolean;
    };

export type ConsumeFeishuActionTokenResult =
  | { ok: true; payload: FeishuActionTokenPayload; tokenId: string }
  | { ok: false; reason: "invalid" | "expired" | "replayed" };

type CachedTenantToken = { token: string; expiresAtMs: number };
type QueueState = {
  tail: Promise<void>;
  queued: number;
  liveSendTimestamps: number[];
  tenantTokenCache: Map<string, CachedTenantToken>;
};
const QUEUE_KEY = Symbol.for("awp:feishu-webhook-notifier-queue");
const globals = globalThis as unknown as Record<symbol, QueueState | undefined>;

function queueState(): QueueState {
  const existing = globals[QUEUE_KEY];
  if (existing) {
    if (!Array.isArray(existing.liveSendTimestamps)) existing.liveSendTimestamps = [];
    if (!(existing.tenantTokenCache instanceof Map)) existing.tenantTokenCache = new Map();
    return existing;
  }
  const created: QueueState = {
    tail: Promise.resolve(),
    queued: 0,
    liveSendTimestamps: [],
    tenantTokenCache: new Map(),
  };
  globals[QUEUE_KEY] = created;
  return created;
}

export function isTestRunnerProcess(): boolean {
  if (Boolean(process.env.NODE_TEST_CONTEXT) || process.env.NODE_ENV === "test") return true;
  if (Array.isArray(process.execArgv) && process.execArgv.includes("--test")) return true;
  if (Array.isArray(process.argv) && process.argv.some((arg) => /(?:^|[\\/])[^\\/]+\.test\.[cm]?[jt]sx?$/.test(String(arg)))) {
    return true;
  }
  return false;
}

export function isLiveFeishuDeliveryBlocked(options?: {
  fetchImpl?: typeof fetch;
  allowInTests?: boolean;
}): boolean {
  if (process.env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS === "1") return true;
  if (isTestRunnerProcess() && !options?.fetchImpl && !options?.allowInTests) return true;
  return false;
}

function consumeLiveRateLimitSlot(now = Date.now()): boolean {
  const state = queueState();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  state.liveSendTimestamps = state.liveSendTimestamps.filter((ts) => ts > cutoff);
  if (state.liveSendTimestamps.length >= MAX_LIVE_NOTIFICATIONS_PER_WINDOW) {
    return false;
  }
  state.liveSendTimestamps.push(now);
  return true;
}

export function resetFeishuRateLimitForTests(): void {
  const state = queueState();
  state.liveSendTimestamps = [];
  state.tenantTokenCache.clear();
}

function getAgentDirSafe(agentDir?: string): string {
  if (agentDir && agentDir.trim()) return resolve(agentDir.trim());
  const envDir = process.env.PI_CODING_AGENT_DIR || process.env.PI_AGENT_DIR;
  if (envDir && envDir.trim()) return resolve(envDir.trim());
  return join(homedir(), ".pi", "agent");
}

function getConfigPath(agentDir?: string): string {
  return join(getAgentDirSafe(agentDir), "ask-user-feishu-notify.json");
}

function getLedgerPath(agentDir?: string): string {
  return join(getAgentDirSafe(agentDir), "state", "feishu-webhook-notifications.json");
}

function getActionTokensPath(agentDir?: string): string {
  return join(getAgentDirSafe(agentDir), "state", "feishu-action-tokens.json");
}

function getCallbackSigningKeyPath(agentDir?: string): string {
  return join(getAgentDirSafe(agentDir), "state", "feishu-callback-signing.key");
}

export function isValidFeishuWebhookUrl(url: string): boolean {
  return typeof url === "string" && FEISHU_HOOK_URL_REGEX.test(url.trim());
}

export function sanitizeBaseUrl(rawUrl: string | undefined, sessionId?: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    if (sessionId && sessionId.trim()) {
      parsed.searchParams.set("session", sessionId.trim());
    }
    return parsed.toString();
  } catch {
    return "";
  }
}

export function maskWebhookUrl(webhookUrl: string | undefined): string | null {
  if (!webhookUrl || typeof webhookUrl !== "string") return null;
  const trimmed = webhookUrl.trim();
  if (!trimmed) return null;
  const hookMarker = "/hook/";
  const idx = trimmed.indexOf(hookMarker);
  if (idx === -1) return "****";
  const prefix = trimmed.slice(0, idx + hookMarker.length);
  const token = trimmed.slice(idx + hookMarker.length);
  if (token.length <= 8) return `${prefix}****`;
  return `${prefix}${token.slice(0, 4)}****${token.slice(-4)}`;
}

export function generateFeishuSign(secret: string, timestamp: string): string {
  if (!secret || !secret.trim()) return "";
  const stringToSign = `${timestamp}\n${secret.trim()}`;
  return createHmac("sha256", stringToSign).update("").digest("base64");
}

export function maskIdentifier(raw: string | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 6) return "****";
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

function normalizeDeliveryMode(raw: unknown): FeishuDeliveryMode {
  return raw === "app" ? "app" : "webhook";
}

function normalizeReceiveIdType(raw: unknown): FeishuReceiveIdType {
  if (raw === "open_id" || raw === "user_id" || raw === "union_id" || raw === "email") {
    return raw;
  }
  return "chat_id";
}

function normalizeEvents(raw: unknown): FeishuNotificationEventsConfig {
  const src = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  return {
    durableCompleted: src.durableCompleted !== false,
    durableFailed: src.durableFailed !== false,
    swarmCompleted: src.swarmCompleted !== false,
    swarmFailed: src.swarmFailed !== false,
    swarmDecisionNeeded: src.swarmDecisionNeeded !== false,
    codexAttention: src.codexAttention !== false,
    askUserPending: src.askUserPending !== false,
  };
}

function normalizeMessageFormat(raw: unknown): FeishuMessageFormat {
  return raw === "interactive" ? "interactive" : "text";
}

function readRawJsonObject(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function readFeishuNotificationConfig(agentDir?: string): FeishuRawConfig {
  const raw = readRawJsonObject(getConfigPath(agentDir));
  return {
    enabled: raw.enabled === true,
    deliveryMode: normalizeDeliveryMode(raw.deliveryMode),
    webhookUrl: typeof raw.webhookUrl === "string" ? raw.webhookUrl.trim() : "",
    secret: typeof raw.secret === "string" ? raw.secret.trim() : "",
    appId: typeof raw.appId === "string" ? raw.appId.trim() : "",
    appSecret: typeof raw.appSecret === "string" ? raw.appSecret.trim() : "",
    receiveIdType: normalizeReceiveIdType(raw.receiveIdType),
    receiveId: typeof raw.receiveId === "string" ? raw.receiveId.trim() : "",
    callbackVerificationToken:
      typeof raw.callbackVerificationToken === "string" ? raw.callbackVerificationToken.trim() : "",
    callbackEncryptKey:
      typeof raw.callbackEncryptKey === "string" ? raw.callbackEncryptKey.trim() : "",
    messageFormat: normalizeMessageFormat(raw.messageFormat),
    baseUrl: sanitizeBaseUrl(typeof raw.baseUrl === "string" ? raw.baseUrl : ""),
    minDurationSeconds: normalizeMinDurationSeconds(raw.minDurationSeconds),
    events: normalizeEvents(raw.events),
  };
}

function normalizeMinDurationSeconds(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_FEISHU_MIN_DURATION_SECONDS;
  return Math.max(0, Math.min(MAX_FEISHU_MIN_DURATION_SECONDS, Math.round(value)));
}

function isFeishuDeliveryConfigured(cfg: FeishuRawConfig, allowCustomEndpoint = false): boolean {
  if (!cfg.enabled) return false;
  if (cfg.deliveryMode === "app") {
    return Boolean(cfg.appId && cfg.appSecret && cfg.receiveId);
  }
  if (!cfg.webhookUrl) return false;
  return allowCustomEndpoint || isValidFeishuWebhookUrl(cfg.webhookUrl);
}

function writeAtomicPrivateText(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
    renameSync(tempPath, filePath);
  } finally {
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // Ignore cleanup failure
    }
  }
}

function writeAtomicPrivateJson(filePath: string, data: unknown): void {
  writeAtomicPrivateText(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

interface DeliveryLedgerFile {
  version: 1;
  entries: Record<string, FeishuDeliveryLogItem>;
}

function readLedger(agentDir?: string): DeliveryLedgerFile {
  const filePath = getLedgerPath(agentDir);
  if (!existsSync(filePath)) return { version: LEDGER_VERSION, entries: {} };
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<DeliveryLedgerFile>;
    if (
      parsed &&
      parsed.version === LEDGER_VERSION &&
      parsed.entries &&
      typeof parsed.entries === "object" &&
      !Array.isArray(parsed.entries)
    ) {
      return { version: LEDGER_VERSION, entries: parsed.entries };
    }
  } catch {
    // Recover empty ledger safely
  }
  return { version: LEDGER_VERSION, entries: {} };
}

function writeLedgerRecord(agentDir: string | undefined, item: FeishuDeliveryLogItem): void {
  const ledger = readLedger(agentDir);
  ledger.entries[item.key] = item;
  const keys = Object.keys(ledger.entries);
  if (keys.length > MAX_LEDGER_ENTRIES) {
    const sorted = keys.sort((a, b) =>
      String(ledger.entries[b]?.updatedAt ?? "").localeCompare(String(ledger.entries[a]?.updatedAt ?? "")),
    );
    const trimmed: Record<string, FeishuDeliveryLogItem> = {};
    for (const k of sorted.slice(0, MAX_LEDGER_ENTRIES)) {
      trimmed[k] = ledger.entries[k];
    }
    ledger.entries = trimmed;
  }
  writeAtomicPrivateJson(getLedgerPath(agentDir), ledger);
}

export function recordFeishuCallbackDelivery(options: {
  tokenId: string;
  eventType: string;
  status: "sent" | "rejected" | "unknown";
  reason?: string;
  agentDir?: string;
}): void {
  writeLedgerRecord(options.agentDir, {
    key: `cb:${options.tokenId}`,
    eventType: options.eventType,
    status: options.status,
    ...(options.reason ? { reason: options.reason } : {}),
    updatedAt: new Date().toISOString(),
  });
}

export function getFeishuNotificationSummary(agentDir?: string): FeishuNotificationSummary {
  const cfg = readFeishuNotificationConfig(agentDir);
  const ledger = readLedger(agentDir);
  const recentDeliveries = Object.values(ledger.entries)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, 15);
  const configured =
    cfg.deliveryMode === "app"
      ? Boolean(cfg.appId && cfg.appSecret && cfg.receiveId)
      : Boolean(cfg.webhookUrl);
  return {
    enabled: cfg.enabled,
    configured,
    deliveryMode: cfg.deliveryMode,
    webhookMasked: maskWebhookUrl(cfg.webhookUrl),
    hasSecret: Boolean(cfg.secret),
    appIdMasked: maskIdentifier(cfg.appId),
    hasAppSecret: Boolean(cfg.appSecret),
    receiveIdType: cfg.receiveIdType,
    receiveIdMasked: maskIdentifier(cfg.receiveId),
    hasCallbackToken: Boolean(cfg.callbackVerificationToken),
    hasCallbackEncryptKey: Boolean(cfg.callbackEncryptKey),
    callbackPath: FEISHU_CALLBACK_PATH,
    messageFormat: cfg.messageFormat,
    baseUrl: cfg.baseUrl,
    minDurationSeconds: cfg.minDurationSeconds,
    events: cfg.events,
    recentDeliveries,
  };
}

export function saveFeishuNotificationConfig(input: SaveFeishuConfigInput): FeishuNotificationSummary {
  const path = getConfigPath(input.agentDir);
  const existing = readRawJsonObject(path);
  const current = readFeishuNotificationConfig(input.agentDir);

  let nextMode: FeishuDeliveryMode = current.deliveryMode;
  if (input.deliveryMode !== undefined) {
    if (input.deliveryMode !== "webhook" && input.deliveryMode !== "app") {
      throw new Error("飞书投递通道仅支持 webhook 或 app");
    }
    nextMode = input.deliveryMode;
  }

  let nextWebhook = current.webhookUrl;
  if (typeof input.webhookUrl === "string") {
    const candidate = input.webhookUrl.trim();
    if (candidate && !isValidFeishuWebhookUrl(candidate)) {
      throw new Error("飞书 Webhook 地址格式无效，仅支持 https://open.feishu.cn/open-apis/bot/v2/hook/...");
    }
    if (candidate) nextWebhook = candidate;
  }

  let nextSecret = current.secret;
  if (input.clearSecret) {
    nextSecret = "";
  } else if (typeof input.secret === "string" && input.secret.trim()) {
    nextSecret = input.secret.trim();
  }

  let nextAppId = current.appId;
  if (typeof input.appId === "string" && input.appId.trim()) {
    const candidateAppId = input.appId.trim();
    if (!FEISHU_APP_ID_REGEX.test(candidateAppId)) {
      throw new Error("飞书自建应用 App ID 格式无效");
    }
    nextAppId = candidateAppId;
  }

  let nextAppSecret = current.appSecret;
  if (input.clearAppSecret) {
    nextAppSecret = "";
  } else if (typeof input.appSecret === "string" && input.appSecret.trim()) {
    nextAppSecret = input.appSecret.trim();
  }

  let nextReceiveIdType: FeishuReceiveIdType = current.receiveIdType;
  if (input.receiveIdType !== undefined) {
    if (!["chat_id", "open_id", "user_id", "union_id", "email"].includes(input.receiveIdType)) {
      throw new Error("飞书接收对象 ID 类型无效");
    }
    nextReceiveIdType = input.receiveIdType;
  }

  let nextReceiveId = current.receiveId;
  if (typeof input.receiveId === "string" && input.receiveId.trim()) {
    nextReceiveId = input.receiveId.trim();
  }

  let nextCallbackToken = current.callbackVerificationToken;
  if (input.clearCallbackToken) {
    nextCallbackToken = "";
  } else if (typeof input.callbackVerificationToken === "string" && input.callbackVerificationToken.trim()) {
    nextCallbackToken = input.callbackVerificationToken.trim();
  }

  let nextEncryptKey = current.callbackEncryptKey;
  if (input.clearCallbackEncryptKey) {
    nextEncryptKey = "";
  } else if (typeof input.callbackEncryptKey === "string" && input.callbackEncryptKey.trim()) {
    nextEncryptKey = input.callbackEncryptKey.trim();
  }

  let nextFormat: FeishuMessageFormat = current.messageFormat;
  if (input.messageFormat !== undefined) {
    if (input.messageFormat !== "text" && input.messageFormat !== "interactive") {
      throw new Error("飞书消息格式仅支持 text 或 interactive");
    }
    nextFormat = input.messageFormat;
  }

  let nextBaseUrl = current.baseUrl;
  if (typeof input.baseUrl === "string") {
    const candidateBase = input.baseUrl.trim();
    if (!candidateBase) {
      nextBaseUrl = "";
    } else {
      const cleaned = sanitizeBaseUrl(candidateBase);
      if (!cleaned) {
        throw new Error("Base URL 格式无效，仅支持 http:// 或 https:// 地址");
      }
      nextBaseUrl = cleaned;
    }
  }

  const nextMinDurationSeconds =
    input.minDurationSeconds !== undefined
      ? normalizeMinDurationSeconds(input.minDurationSeconds)
      : current.minDurationSeconds;

  const nextEnabled = typeof input.enabled === "boolean" ? input.enabled : current.enabled;
  const nextEvents: FeishuNotificationEventsConfig = {
    ...current.events,
    ...(input.events ?? {}),
  };

  if (nextEnabled) {
    if (nextMode === "app") {
      if (!nextAppId || !nextAppSecret || !nextReceiveId) {
        throw new Error("启用飞书自建应用模式前请完整填写 App ID、App Secret 与接收目标 ID");
      }
    } else if (!isValidFeishuWebhookUrl(nextWebhook)) {
      throw new Error("启用飞书通知前请填写有效的飞书 Bot Webhook 地址");
    }
  }

  const merged = {
    ...existing,
    enabled: nextEnabled,
    deliveryMode: nextMode,
    webhookUrl: nextWebhook,
    secret: nextSecret,
    appId: nextAppId,
    appSecret: nextAppSecret,
    receiveIdType: nextReceiveIdType,
    receiveId: nextReceiveId,
    callbackVerificationToken: nextCallbackToken,
    callbackEncryptKey: nextEncryptKey,
    messageFormat: nextFormat,
    baseUrl: nextBaseUrl,
    minDurationSeconds: nextMinDurationSeconds,
    events: nextEvents,
  };
  writeAtomicPrivateJson(path, merged);
  return getFeishuNotificationSummary(input.agentDir);
}

function getOrCreateCallbackSigningSecret(agentDir?: string): string {
  const cfg = readFeishuNotificationConfig(agentDir);
  if (cfg.callbackVerificationToken) return cfg.callbackVerificationToken;
  if (cfg.secret) return cfg.secret;
  const keyPath = getCallbackSigningKeyPath(agentDir);
  if (existsSync(keyPath)) {
    try {
      const val = readFileSync(keyPath, "utf8").trim();
      if (val.length >= 32) return val;
    } catch {
      // Regenerate below
    }
  }
  const generated = randomBytes(32).toString("hex");
  writeAtomicPrivateText(keyPath, `${generated}\n`);
  return generated;
}

interface StoredActionTokenEntry {
  tokenId: string;
  payload: FeishuActionTokenPayload;
  createdAt: number;
  expiresAt: number;
  consumedAt?: string;
}

interface ActionTokensLedger {
  version: 1;
  entries: Record<string, StoredActionTokenEntry>;
}

function readActionTokensLedger(agentDir?: string): ActionTokensLedger {
  const filePath = getActionTokensPath(agentDir);
  if (!existsSync(filePath)) return { version: ACTION_TOKENS_VERSION, entries: {} };
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<ActionTokensLedger>;
    if (
      parsed &&
      parsed.version === ACTION_TOKENS_VERSION &&
      parsed.entries &&
      typeof parsed.entries === "object" &&
      !Array.isArray(parsed.entries)
    ) {
      return { version: ACTION_TOKENS_VERSION, entries: parsed.entries };
    }
  } catch {
    // Recover empty token ledger
  }
  return { version: ACTION_TOKENS_VERSION, entries: {} };
}

function signActionTokenId(secret: string, tokenId: string, payload: FeishuActionTokenPayload): string {
  return createHmac("sha256", secret).update(`${tokenId}\0${JSON.stringify(payload)}`).digest("hex");
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function hasFeishuCallbackTokenConfigured(agentDir?: string): boolean {
  return Boolean(readFeishuNotificationConfig(agentDir).callbackVerificationToken);
}

export function hasFeishuCallbackEncryptKeyConfigured(agentDir?: string): boolean {
  return Boolean(readFeishuNotificationConfig(agentDir).callbackEncryptKey);
}

export function verifyFeishuCallbackToken(providedToken: string | undefined, agentDir?: string): boolean {
  const cfg = readFeishuNotificationConfig(agentDir);
  if (!cfg.callbackVerificationToken) return false;
  if (typeof providedToken !== "string" || !providedToken.trim()) return false;
  return constantTimeEqualStrings(providedToken.trim(), cfg.callbackVerificationToken);
}

export function verifyFeishuLarkSignature(
  rawBody: string,
  headers: { timestamp?: string | null; nonce?: string | null; signature?: string | null },
  agentDir?: string,
): boolean {
  const cfg = readFeishuNotificationConfig(agentDir);
  if (!cfg.callbackEncryptKey) return false;
  const ts = typeof headers.timestamp === "string" ? headers.timestamp : "";
  const nonce = typeof headers.nonce === "string" ? headers.nonce : "";
  const sig = typeof headers.signature === "string" ? headers.signature.trim().toLowerCase() : "";
  if (!ts || !nonce || !sig) return false;
  const expected = createHash("sha256")
    .update(`${ts}${nonce}${cfg.callbackEncryptKey}${rawBody}`, "utf8")
    .digest("hex")
    .toLowerCase();
  return constantTimeEqualStrings(sig, expected);
}

export function decryptFeishuEncryptedPayload(
  encryptedBase64: string,
  agentDir?: string,
): Record<string, unknown> {
  const cfg = readFeishuNotificationConfig(agentDir);
  if (!cfg.callbackEncryptKey) {
    throw new Error("未配置飞书 Encrypt Key");
  }
  const key = createHash("sha256").update(cfg.callbackEncryptKey, "utf8").digest();
  const rawBuf = Buffer.from(String(encryptedBase64 || "").trim(), "base64");
  if (rawBuf.length <= 16) {
    throw new Error("飞书加密负载长度无效");
  }
  const iv = rawBuf.subarray(0, 16);
  const cipherText = rawBuf.subarray(16);
  const decipher = createDecipheriv("aes-256-cbc", key, iv);
  const plainText = Buffer.concat([decipher.update(cipherText), decipher.final()]).toString("utf8");
  const parsed = JSON.parse(plainText);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("飞书解密负载不是有效 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

export function issueFeishuActionToken(
  payload: FeishuActionTokenPayload,
  options: { agentDir?: string; ttlMs?: number; nowMs?: number } = {},
): string {
  const now = options.nowMs ?? Date.now();
  const ttlMs = Math.max(1_000, Math.min(24 * 3_600_000, options.ttlMs ?? ACTION_TOKEN_TTL_MS));
  const tokenId = randomBytes(12).toString("hex");
  const ledger = readActionTokensLedger(options.agentDir);

  // Prune expired entries first, keeping consumed entries until expired to preserve replay detection.
  for (const [k, entry] of Object.entries(ledger.entries)) {
    if (!entry || typeof entry.expiresAt !== "number" || entry.expiresAt <= now) {
      delete ledger.entries[k];
    }
  }
  ledger.entries[tokenId] = {
    tokenId,
    payload,
    createdAt: now,
    expiresAt: now + ttlMs,
  };
  const keys = Object.keys(ledger.entries);
  if (keys.length > MAX_ACTION_TOKENS) {
    const sorted = keys.sort((a, b) => (ledger.entries[b]?.createdAt ?? 0) - (ledger.entries[a]?.createdAt ?? 0));
    const trimmed: Record<string, StoredActionTokenEntry> = {};
    for (const k of sorted.slice(0, MAX_ACTION_TOKENS)) {
      trimmed[k] = ledger.entries[k];
    }
    ledger.entries = trimmed;
  }
  writeAtomicPrivateJson(getActionTokensPath(options.agentDir), ledger);

  const signingKey = getOrCreateCallbackSigningSecret(options.agentDir);
  const sig = signActionTokenId(signingKey, tokenId, payload);
  return `${tokenId}.${sig}`;
}

export function consumeFeishuActionToken(
  token: string,
  options: { agentDir?: string; nowMs?: number } = {},
): ConsumeFeishuActionTokenResult {
  if (typeof token !== "string") return { ok: false, reason: "invalid" };
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx === token.length - 1) return { ok: false, reason: "invalid" };
  const tokenId = token.slice(0, dotIdx);
  const sigHex = token.slice(dotIdx + 1);
  if (!/^[a-f0-9]{24}$/.test(tokenId) || !/^[a-f0-9]{64}$/.test(sigHex)) {
    return { ok: false, reason: "invalid" };
  }

  const ledger = readActionTokensLedger(options.agentDir);
  const entry = ledger.entries[tokenId];
  if (!entry || !entry.payload) {
    return { ok: false, reason: "invalid" };
  }

  const signingKey = getOrCreateCallbackSigningSecret(options.agentDir);
  const expectedSig = signActionTokenId(signingKey, tokenId, entry.payload);
  if (!constantTimeEqualStrings(sigHex, expectedSig)) {
    return { ok: false, reason: "invalid" };
  }

  if (entry.consumedAt) {
    return { ok: false, reason: "replayed" };
  }

  const now = options.nowMs ?? Date.now();
  if (typeof entry.expiresAt !== "number" || now > entry.expiresAt) {
    return { ok: false, reason: "expired" };
  }

  entry.consumedAt = new Date(now).toISOString();
  writeAtomicPrivateJson(getActionTokensPath(options.agentDir), ledger);
  return { ok: true, payload: entry.payload, tokenId };
}

export interface FeishuCardButtonInput {
  label: string;
  style?: "primary" | "danger" | "default";
  actionToken?: string;
  url?: string;
}

export function buildFeishuInteractiveCard(options: {
  title: string;
  template?: "blue" | "green" | "red" | "orange";
  bodyMarkdown: string;
  buttons?: FeishuCardButtonInput[];
}): Record<string, unknown> {
  const elements: Array<Record<string, unknown>> = [
    {
      tag: "div",
      text: {
        tag: "lark_md",
        content: options.bodyMarkdown,
      },
    },
  ];
  const actions: Array<Record<string, unknown>> = [];
  for (const btn of options.buttons ?? []) {
    if (btn.url) {
      actions.push({
        tag: "button",
        type: btn.style ?? "default",
        text: { tag: "plain_text", content: btn.label },
        url: btn.url,
      });
    } else if (btn.actionToken) {
      actions.push({
        tag: "button",
        type: btn.style ?? "default",
        text: { tag: "plain_text", content: btn.label },
        value: { actionToken: btn.actionToken },
      });
    }
  }
  if (actions.length > 0) {
    elements.push({ tag: "action", actions });
  }
  return {
    config: { wide_screen_mode: true },
    header: {
      template: options.template ?? "blue",
      title: { tag: "plain_text", content: options.title },
    },
    elements,
  };
}

type FeishuOutboundMessage =
  | { msgType: "text"; text: string }
  | { msgType: "interactive"; card: Record<string, unknown> };

interface FeishuDispatchOptions {
  fetchImpl?: typeof fetch;
  allowCustomEndpoint?: boolean;
  authEndpoint?: string;
  messageEndpoint?: string;
}

async function postFeishuPayload(options: {
  webhookUrl: string;
  secret?: string;
  message: FeishuOutboundMessage;
  fetchImpl?: typeof fetch;
  allowCustomEndpoint?: boolean;
}): Promise<{ ok: boolean; status: "sent" | "rejected" | "unknown"; reason?: string }> {
  const url = options.webhookUrl.trim();
  if (!options.allowCustomEndpoint && !isValidFeishuWebhookUrl(url)) {
    return { ok: false, status: "rejected", reason: "invalid_webhook_url" };
  }
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const payload: Record<string, unknown> =
    options.message.msgType === "interactive"
      ? { msg_type: "interactive", card: options.message.card }
      : { msg_type: "text", content: { text: options.message.text } };
  if (options.secret && options.secret.trim()) {
    payload.timestamp = timestamp;
    payload.sign = generateFeishuSign(options.secret.trim(), timestamp);
  }

  const doFetch = options.fetchImpl ?? fetch;
  try {
    const res = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(NOTIFICATION_TIMEOUT_MS),
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status >= 500 ? "unknown" : "rejected",
        reason: `http_${res.status}`,
      };
    }
    const body = (await res.json().catch(() => ({}))) as { code?: number; StatusCode?: number; msg?: string };
    const code = typeof body.code === "number" ? body.code : typeof body.StatusCode === "number" ? body.StatusCode : 0;
    if (code !== 0) {
      return { ok: false, status: "rejected", reason: `feishu_${code}` };
    }
    return { ok: true, status: "sent" };
  } catch {
    return { ok: false, status: "unknown", reason: "network_or_timeout" };
  }
}

export async function getFeishuTenantAccessToken(
  appId: string,
  appSecret: string,
  options: {
    fetchImpl?: typeof fetch;
    authEndpoint?: string;
    allowCustomEndpoint?: boolean;
    bypassCache?: boolean;
  } = {},
): Promise<string> {
  const cleanId = String(appId || "").trim();
  const cleanSecret = String(appSecret || "").trim();
  if (!cleanId || !cleanSecret) {
    throw new Error("缺少飞书自建应用 App ID 或 App Secret");
  }
  const authUrl = options.allowCustomEndpoint && options.authEndpoint ? options.authEndpoint : FEISHU_TENANT_TOKEN_URL;
  if (!options.allowCustomEndpoint && authUrl !== FEISHU_TENANT_TOKEN_URL) {
    throw new Error("非法的飞书认证端点");
  }
  const cacheKey = `${authUrl}\0${cleanId}\0${createHash("sha256").update(cleanSecret).digest("hex").slice(0, 16)}`;
  const state = queueState();
  const now = Date.now();
  if (!options.bypassCache) {
    const cached = state.tenantTokenCache.get(cacheKey);
    if (cached && cached.expiresAtMs - 5 * 60_000 > now) {
      return cached.token;
    }
  }
  const doFetch = options.fetchImpl ?? fetch;
  const res = await doFetch(authUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: cleanId, app_secret: cleanSecret }),
    signal: AbortSignal.timeout(NOTIFICATION_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`tenant_token_http_${res.status}`);
  }
  const data = (await res.json().catch(() => ({}))) as {
    code?: number;
    msg?: string;
    tenant_access_token?: string;
    expire?: number;
  };
  if ((typeof data.code === "number" && data.code !== 0) || !data.tenant_access_token) {
    throw new Error(`tenant_token_feishu_${data.code ?? "missing"}`);
  }
  const ttlSec = Math.max(60, Number(data.expire) || 7200);
  state.tenantTokenCache.set(cacheKey, {
    token: data.tenant_access_token,
    expiresAtMs: now + ttlSec * 1000,
  });
  return data.tenant_access_token;
}

async function postFeishuAppMessage(options: {
  appId: string;
  appSecret: string;
  receiveIdType: FeishuReceiveIdType;
  receiveId: string;
  message: FeishuOutboundMessage;
  fetchImpl?: typeof fetch;
  authEndpoint?: string;
  messageEndpoint?: string;
  allowCustomEndpoint?: boolean;
}): Promise<{ ok: boolean; status: "sent" | "rejected" | "unknown"; reason?: string }> {
  const cleanId = options.appId.trim();
  const cleanSecret = options.appSecret.trim();
  const cleanReceiveId = options.receiveId.trim();
  if (!cleanId || !cleanSecret || !cleanReceiveId) {
    return { ok: false, status: "rejected", reason: "missing_app_config" };
  }
  const baseMsgUrl =
    options.allowCustomEndpoint && options.messageEndpoint ? options.messageEndpoint : FEISHU_IM_MESSAGES_URL;
  if (!options.allowCustomEndpoint && baseMsgUrl !== FEISHU_IM_MESSAGES_URL) {
    return { ok: false, status: "rejected", reason: "invalid_app_endpoint" };
  }
  const sep = baseMsgUrl.includes("?") ? "&" : "?";
  const targetUrl = `${baseMsgUrl}${sep}receive_id_type=${encodeURIComponent(options.receiveIdType)}`;
  const bodyObj = {
    receive_id: cleanReceiveId,
    msg_type: options.message.msgType === "interactive" ? "interactive" : "text",
    content: JSON.stringify(
      options.message.msgType === "interactive" ? options.message.card : { text: options.message.text },
    ),
  };

  const doFetch = options.fetchImpl ?? fetch;
  try {
    let token = await getFeishuTenantAccessToken(cleanId, cleanSecret, {
      fetchImpl: doFetch,
      authEndpoint: options.authEndpoint,
      allowCustomEndpoint: options.allowCustomEndpoint,
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await doFetch(targetUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(bodyObj),
        signal: AbortSignal.timeout(NOTIFICATION_TIMEOUT_MS),
      });
      if (res.status === 401 && attempt === 0) {
        token = await getFeishuTenantAccessToken(cleanId, cleanSecret, {
          fetchImpl: doFetch,
          authEndpoint: options.authEndpoint,
          allowCustomEndpoint: options.allowCustomEndpoint,
          bypassCache: true,
        });
        continue;
      }
      if (!res.ok) {
        return {
          ok: false,
          status: res.status >= 500 ? "unknown" : "rejected",
          reason: `http_${res.status}`,
        };
      }
      const resJson = (await res.json().catch(() => ({}))) as { code?: number };
      const code = typeof resJson.code === "number" ? resJson.code : 0;
      if (code === 99991663 && attempt === 0) {
        token = await getFeishuTenantAccessToken(cleanId, cleanSecret, {
          fetchImpl: doFetch,
          authEndpoint: options.authEndpoint,
          allowCustomEndpoint: options.allowCustomEndpoint,
          bypassCache: true,
        });
        continue;
      }
      if (code !== 0) {
        return { ok: false, status: "rejected", reason: `feishu_${code}` };
      }
      return { ok: true, status: "sent" };
    }
    return { ok: false, status: "rejected", reason: "token_retry_exhausted" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.startsWith("tenant_token_")) {
      return { ok: false, status: "rejected", reason: msg };
    }
    return { ok: false, status: "unknown", reason: "network_or_timeout" };
  }
}

async function dispatchFeishuMessage(
  cfg: FeishuRawConfig,
  message: FeishuOutboundMessage,
  options: FeishuDispatchOptions = {},
): Promise<{ ok: boolean; status: "sent" | "rejected" | "unknown"; reason?: string }> {
  if (cfg.deliveryMode === "app") {
    return postFeishuAppMessage({
      appId: cfg.appId,
      appSecret: cfg.appSecret,
      receiveIdType: cfg.receiveIdType,
      receiveId: cfg.receiveId,
      message,
      fetchImpl: options.fetchImpl,
      authEndpoint: options.authEndpoint,
      messageEndpoint: options.messageEndpoint,
      allowCustomEndpoint: options.allowCustomEndpoint,
    });
  }
  return postFeishuPayload({
    webhookUrl: cfg.webhookUrl,
    secret: cfg.secret,
    message,
    fetchImpl: options.fetchImpl,
    allowCustomEndpoint: options.allowCustomEndpoint,
  });
}

export async function sendFeishuTestNotification(options: {
  agentDir?: string;
  fetchImpl?: typeof fetch;
  allowCustomEndpoint?: boolean;
  allowInTests?: boolean;
  authEndpoint?: string;
  messageEndpoint?: string;
} = {}): Promise<{ ok: boolean; status: "sent" | "rejected" | "unknown"; reason?: string }> {
  if (isLiveFeishuDeliveryBlocked(options)) {
    return { ok: false, status: "rejected", reason: "blocked_in_test_env" };
  }
  const cfg = readFeishuNotificationConfig(options.agentDir);
  if (cfg.deliveryMode === "app") {
    if (!cfg.appId || !cfg.appSecret || !cfg.receiveId) {
      throw new Error("尚未完整配置飞书自建应用凭证（App ID / App Secret / Receive ID）");
    }
  } else if (!cfg.webhookUrl || (!options.allowCustomEndpoint && !isValidFeishuWebhookUrl(cfg.webhookUrl))) {
    throw new Error("尚未配置有效的飞书 Webhook 地址");
  }
  const safeBase = cfg.baseUrl ? `\n入口：${cfg.baseUrl}` : "";
  const modeDesc = cfg.deliveryMode === "app" ? "自建应用" : "自定义 Webhook";
  const text = `Agent Web Plus · 飞书（${modeDesc}）连通性测试成功${safeBase}`;
  const message =
    cfg.messageFormat === "interactive"
      ? {
          msgType: "interactive" as const,
          card: buildFeishuInteractiveCard({
            title: "Agent Web Plus · 飞书通知测试",
            template: "green",
            bodyMarkdown: `飞书${modeDesc}连通性测试成功（当前模式：交互卡片 + 回调就绪）。${safeBase}`,
            buttons: cfg.baseUrl ? [{ label: "打开工作台", url: cfg.baseUrl }] : [],
          }),
        }
      : { msgType: "text" as const, text };
  const outcome = await dispatchFeishuMessage(cfg, message, options);
  writeLedgerRecord(options.agentDir, {
    key: `test:${Date.now()}`,
    eventType: "test",
    status: outcome.status,
    ...(outcome.reason ? { reason: outcome.reason } : {}),
    updatedAt: new Date().toISOString(),
  });
  return outcome;
}

function enqueueWork(work: () => Promise<void>): boolean {
  const queue = queueState();
  if (queue.queued >= MAX_QUEUED_NOTIFICATIONS) return false;
  queue.queued += 1;
  queue.tail = queue.tail
    .then(work)
    .catch(() => {})
    .finally(() => {
      queue.queued -= 1;
    });
  return true;
}

function dedupKey(namespace: string, rawId: string): string {
  return createHash("sha256").update(`${namespace}\0${rawId}`).digest("hex").slice(0, 24);
}

function formatDurationShort(durationMs?: number): string {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) return "";
  const sec = Math.max(1, Math.round(durationMs / 1000));
  return sec >= 60 ? `${Math.floor(sec / 60)}m${sec % 60}s` : `${sec}s`;
}

const GENERIC_FEISHU_SESSION_TITLES = new Set([
  "(no messages)",
  "(内置 codex 会话)",
  "(codex 新会话)",
  "new chat",
  "新会话",
  "untitled",
]);

export function sanitizeFeishuSessionTitle(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  const compact = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!compact) return "";
  if (GENERIC_FEISHU_SESSION_TITLES.has(compact.toLowerCase())) return "";
  return compact.length > 48 ? `${compact.slice(0, 47)}…` : compact;
}

export function resolveFeishuTaskSourceLabel(source: FeishuTaskSource | undefined, sessionId: string): string {
  if (source === "antigravity" || (!source && sessionId.startsWith("acp:"))) return "Antigravity";
  if (source === "codex" || (!source && sessionId.startsWith("codex:"))) return "Codex";
  if (source === "pi") return "Pi Agent";
  return "Pi Durable";
}

export function resolveFeishuTaskHeading(input: {
  source?: FeishuTaskSource;
  sessionId: string;
  status: "completed" | "failed";
  sessionTitle?: string;
}): string {
  const label = resolveFeishuTaskSourceLabel(input.source, input.sessionId);
  const verb = input.status === "completed" ? "任务已完成" : "任务执行失败";
  const cleanTitle = sanitizeFeishuSessionTitle(input.sessionTitle);
  return cleanTitle ? `${label} ${verb} · ${cleanTitle}` : `${label} ${verb}`;
}

export function notifyDurableRunTerminal(input: DurableRunTerminalNoticeInput): boolean {
  if (!input?.runId || !input?.sessionId) return false;
  if (input.status !== "completed" && input.status !== "failed") return false;
  if (isLiveFeishuDeliveryBlocked(input)) return false;
  const cfg = readFeishuNotificationConfig(input.agentDir);
  if (!isFeishuDeliveryConfigured(cfg, input.allowCustomEndpoint)) return false;
  if (input.status === "completed" && !cfg.events.durableCompleted) return false;
  if (input.status === "failed" && !cfg.events.durableFailed) return false;
  if (input.enforceMinDuration && input.status === "completed" && cfg.minDurationSeconds > 0) {
    const durMs = typeof input.durationMs === "number" && Number.isFinite(input.durationMs) ? input.durationMs : 0;
    if (durMs < cfg.minDurationSeconds * 1000) return false;
  }

  const key = dedupKey("durable", `${input.runId}:${input.status}`);
  const ledger = readLedger(input.agentDir);
  if (ledger.entries[key]) return false;
  if (!input.fetchImpl && !consumeLiveRateLimitSlot()) return false;

  writeLedgerRecord(input.agentDir, {
    key,
    eventType: input.status === "completed" ? "durable.completed" : "durable.failed",
    status: "unknown",
    reason: "queued",
    updatedAt: new Date().toISOString(),
  });

  const durText = formatDurationShort(input.durationMs);
  const heading = resolveFeishuTaskHeading({
    source: input.source,
    sessionId: input.sessionId,
    status: input.status,
    sessionTitle: input.sessionTitle,
  });
  const queuedCount =
    typeof input.queuedTaskCount === "number" && Number.isFinite(input.queuedTaskCount) && input.queuedTaskCount > 1
      ? Math.round(input.queuedTaskCount)
      : 0;
  const metaParts = [
    durText ? `耗时 ${durText}` : "",
    queuedCount > 1 ? `共完成 ${queuedCount} 个队列任务` : "",
    input.stopReason ? `原因 ${input.stopReason}` : "",
  ].filter(Boolean);
  const sessionUrl = sanitizeBaseUrl(cfg.baseUrl, input.sessionId);
  const lines = [heading];
  if (metaParts.length > 0) lines.push(metaParts.join(" · "));
  if (sessionUrl) lines.push(sessionUrl);
  const text = lines.join("\n");
  const message =
    cfg.messageFormat === "interactive"
      ? {
          msgType: "interactive" as const,
          card: buildFeishuInteractiveCard({
            title: heading,
            template: input.status === "completed" ? "green" : "red",
            bodyMarkdown: metaParts.length > 0 ? metaParts.join(" · ") : `会话 ${input.sessionId.slice(0, 12)} 后台执行结束`,
            buttons: sessionUrl ? [{ label: "查看会话结果", url: sessionUrl, style: "primary" }] : [],
          }),
        }
      : { msgType: "text" as const, text };

  return enqueueWork(async () => {
    const outcome = await dispatchFeishuMessage(cfg, message, {
      fetchImpl: input.fetchImpl,
      allowCustomEndpoint: input.allowCustomEndpoint,
    });
    writeLedgerRecord(input.agentDir, {
      key,
      eventType: input.status === "completed" ? "durable.completed" : "durable.failed",
      status: outcome.status,
      ...(outcome.reason ? { reason: outcome.reason } : {}),
      updatedAt: new Date().toISOString(),
    });
  });
}

export function notifySwarmEvent(input: SwarmEventNoticeInput): boolean {
  if (!input?.swarmId || !input?.event) return false;
  if (isLiveFeishuDeliveryBlocked(input)) return false;
  const cfg = readFeishuNotificationConfig(input.agentDir);
  if (!isFeishuDeliveryConfigured(cfg, input.allowCustomEndpoint)) return false;
  if (input.event === "completed" && !cfg.events.swarmCompleted) return false;
  if (input.event === "failed" && !cfg.events.swarmFailed) return false;
  if (input.event === "decision_needed" && !cfg.events.swarmDecisionNeeded) return false;

  const dedupToken =
    input.event === "decision_needed"
      ? `${input.swarmId}:decision:${input.workerName || "worker"}`
      : `${input.swarmId}:${input.event}:${input.status}`;
  const key = dedupKey("swarm", dedupToken);
  const ledger = readLedger(input.agentDir);
  if (ledger.entries[key]) return false;
  if (!input.fetchImpl && !consumeLiveRateLimitSlot()) return false;

  writeLedgerRecord(input.agentDir, {
    key,
    eventType: `swarm.${input.event}`,
    status: "unknown",
    reason: "queued",
    updatedAt: new Date().toISOString(),
  });

  const heading =
    input.event === "completed"
      ? "Swarm 团队协同已完成"
      : input.event === "decision_needed"
        ? `Swarm Worker(${input.workerName || "worker"}) 等待人工决策`
        : `Swarm 团队协同结束（状态：${input.status}）`;
  const countsText =
    typeof input.succeededCount === "number" && typeof input.totalCount === "number"
      ? `完成 ${input.succeededCount}/${input.totalCount} 个 Worker`
      : "";
  const sessionUrl = input.sessionId ? sanitizeBaseUrl(cfg.baseUrl, input.sessionId) : cfg.baseUrl;
  const lines = [heading];
  if (countsText) lines.push(countsText);
  if (sessionUrl) lines.push(sessionUrl);
  const text = lines.join("\n");

  let message:
    | { msgType: "text"; text: string }
    | { msgType: "interactive"; card: Record<string, unknown> };
  if (cfg.messageFormat === "interactive") {
    const buttons: FeishuCardButtonInput[] = [];
    if (input.event === "decision_needed") {
      const choices = (input.options && input.options.length > 0 ? input.options : ["批准继续", "暂缓等待"])
        .map((s) => String(s || "").trim())
        .filter(Boolean)
        .slice(0, 4);
      choices.forEach((choice, idx) => {
        buttons.push({
          label: choice.slice(0, 24),
          style: idx === 0 ? "primary" : "default",
          actionToken: issueFeishuActionToken(
            {
              kind: "swarm_decision",
              swarmId: input.swarmId,
              workerName: input.workerName || "worker",
              answer: choice,
            },
            { agentDir: input.agentDir },
          ),
        });
      });
    }
    if (sessionUrl) {
      buttons.push({ label: "打开工作台", url: sessionUrl });
    }
    message = {
      msgType: "interactive",
      card: buildFeishuInteractiveCard({
        title: heading,
        template: input.event === "completed" ? "green" : input.event === "decision_needed" ? "orange" : "red",
        bodyMarkdown: countsText || `Swarm \`${input.swarmId.slice(0, 16)}\` · 状态：${input.status}`,
        buttons,
      }),
    };
  } else {
    message = { msgType: "text", text };
  }

  return enqueueWork(async () => {
    const outcome = await dispatchFeishuMessage(cfg, message, {
      fetchImpl: input.fetchImpl,
      allowCustomEndpoint: input.allowCustomEndpoint,
    });
    writeLedgerRecord(input.agentDir, {
      key,
      eventType: `swarm.${input.event}`,
      status: outcome.status,
      ...(outcome.reason ? { reason: outcome.reason } : {}),
      updatedAt: new Date().toISOString(),
    });
  });
}

export function notifyCodexAttentionNative(input: CodexAttentionNativeInput): boolean {
  if (!input?.sessionId || !input?.requestId) return false;
  if (input.kind !== "question" && input.kind !== "manual-action") return false;
  if (isLiveFeishuDeliveryBlocked(input)) return false;
  const cfg = readFeishuNotificationConfig(input.agentDir);
  if (!cfg.events.codexAttention || !isFeishuDeliveryConfigured(cfg, input.allowCustomEndpoint)) return false;

  const key = dedupKey("codex", `${input.sessionId}:${input.requestId}`);
  const ledger = readLedger(input.agentDir);
  if (ledger.entries[key]) return false;
  if (!input.fetchImpl && !consumeLiveRateLimitSlot()) return false;

  writeLedgerRecord(input.agentDir, {
    key,
    eventType: `codex.${input.kind}`,
    status: "unknown",
    reason: "queued",
    updatedAt: new Date().toISOString(),
  });

  // Never leak conversation title, prompt content, or question text outside the server.
  const heading = input.kind === "question" ? "Codex 有问题需要确认" : "Codex 有操作需要你处理";
  const sessionUrl = sanitizeBaseUrl(cfg.baseUrl, input.sessionId);
  const text = sessionUrl ? `${heading}\n${sessionUrl}` : heading;

  let message:
    | { msgType: "text"; text: string }
    | { msgType: "interactive"; card: Record<string, unknown> };
  if (cfg.messageFormat === "interactive") {
    const buttons: FeishuCardButtonInput[] = [];
    if (input.kind === "manual-action") {
      const actionDefs: Array<{ label: string; value: string; cancelled?: boolean; style: "primary" | "danger" | "default" }> = [
        { label: "允许本次", value: "允许本次", style: "primary" },
        { label: "拒绝", value: "拒绝", style: "default" },
        { label: "取消本次任务", value: "取消本次任务", cancelled: true, style: "danger" },
      ];
      for (const act of actionDefs) {
        buttons.push({
          label: act.label,
          style: act.style,
          actionToken: issueFeishuActionToken(
            {
              kind: "codex_decision",
              sessionId: input.sessionId,
              requestId: input.requestId,
              value: act.value,
              ...(act.cancelled ? { cancelled: true } : {}),
            },
            { agentDir: input.agentDir },
          ),
        });
      }
    }
    if (sessionUrl) {
      buttons.push({ label: "打开 Codex 会话", url: sessionUrl, style: buttons.length === 0 ? "primary" : "default" });
    }
    message = {
      msgType: "interactive",
      card: buildFeishuInteractiveCard({
        title: heading,
        template: "orange",
        bodyMarkdown:
          input.kind === "question"
            ? "Codex 正在等待你的输入，请点击下方按钮前往工作台回复。"
            : "Codex 请求执行审批，可在下方直接一键授权或取消。",
        buttons,
      }),
    };
  } else {
    message = { msgType: "text", text };
  }

  return enqueueWork(async () => {
    const outcome = await dispatchFeishuMessage(cfg, message, {
      fetchImpl: input.fetchImpl,
      allowCustomEndpoint: input.allowCustomEndpoint,
    });
    writeLedgerRecord(input.agentDir, {
      key,
      eventType: `codex.${input.kind}`,
      status: outcome.status,
      ...(outcome.reason ? { reason: outcome.reason } : {}),
      updatedAt: new Date().toISOString(),
    });
  });
}

export function notifyAskUserInteractive(input: AskUserInteractiveNoticeInput): boolean {
  if (!input?.sessionId || !input?.requestId) return false;
  if (isLiveFeishuDeliveryBlocked(input)) return false;
  const cfg = readFeishuNotificationConfig(input.agentDir);
  if (!cfg.events.askUserPending || !isFeishuDeliveryConfigured(cfg, input.allowCustomEndpoint)) return false;

  const key = dedupKey("ask_user", `${input.sessionId}:${input.requestId}`);
  const ledger = readLedger(input.agentDir);
  if (ledger.entries[key]) return false;
  if (!input.fetchImpl && !consumeLiveRateLimitSlot()) return false;

  writeLedgerRecord(input.agentDir, {
    key,
    eventType: "ask_user.pending",
    status: "unknown",
    reason: "queued",
    updatedAt: new Date().toISOString(),
  });

  const heading = "Pi Agent 有问题等待确认";
  const questionSnippet = typeof input.question === "string"
    ? input.question.replace(/\s+/g, " ").trim().slice(0, 160)
    : "";
  const sessionUrl = sanitizeBaseUrl(cfg.baseUrl, input.sessionId);
  const textParts = [heading];
  if (questionSnippet) textParts.push(questionSnippet);
  if (sessionUrl) textParts.push(sessionUrl);
  const text = textParts.join("\n");

  let message: FeishuOutboundMessage;
  if (cfg.messageFormat === "interactive") {
    const buttons: FeishuCardButtonInput[] = [];
    for (const [idx, rawOpt] of (input.options ?? []).slice(0, 4).entries()) {
      const opt = String(rawOpt || "").trim();
      if (!opt) continue;
      buttons.push({
        label: opt.slice(0, 24),
        style: idx === 0 ? "primary" : "default",
        actionToken: issueFeishuActionToken(
          {
            kind: "ask_user_reply",
            sessionId: input.sessionId,
            requestId: input.requestId,
            value: opt,
            ...(input.method ? { method: input.method } : {}),
            optionIndex: idx,
          },
          { agentDir: input.agentDir },
        ),
      });
    }
    if (sessionUrl) {
      buttons.push({ label: "前往工作台回复", url: sessionUrl });
    }
    message = {
      msgType: "interactive",
      card: buildFeishuInteractiveCard({
        title: heading,
        template: "blue",
        bodyMarkdown: questionSnippet || "Agent 正在等待你选择下一步操作。",
        buttons,
      }),
    };
  } else {
    message = { msgType: "text", text };
  }

  return enqueueWork(async () => {
    const outcome = await dispatchFeishuMessage(cfg, message, {
      fetchImpl: input.fetchImpl,
      allowCustomEndpoint: input.allowCustomEndpoint,
      authEndpoint: input.authEndpoint,
      messageEndpoint: input.messageEndpoint,
    });
    writeLedgerRecord(input.agentDir, {
      key,
      eventType: "ask_user.pending",
      status: outcome.status,
      ...(outcome.reason ? { reason: outcome.reason } : {}),
      updatedAt: new Date().toISOString(),
    });
  });
}

export async function flushFeishuWebhookNotifications(): Promise<void> {
  await queueState().tail;
}
