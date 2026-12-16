import "server-only";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { randomUUID, createHash } from "node:crypto";
import { constants as fsConstants, existsSync, readFileSync, type Stats } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import agentStateMutex from "./agent-state-mutex.cjs";
import windowsPrivateConfigStore from "./windows-private-config-store.cjs";
import { classifySessionId, decodeCodexSessionId } from "./codex-connection-session-id";
import {
  createCodexConnectionUnderLock,
  LEGACY_CODEX_CONNECTION_ID,
  migrateLegacySingleCodexConnectionUnderLock,
  publicView,
  readCodexConnectionRegistryUnderLock,
  type CodexConnectionInput,
  type CodexConnectionRegistry,
} from "./codex-connection-registry";

// All in-version writers share this mutex. A previously loaded server process with the old unlocked writer can still race; drain such processes before migration is considered compatible.
type MutexModule = {
  withPrivateConfigLock<T>(
    agentDir: string,
    work: () => Promise<T>,
    options?: { timeoutMs?: number },
  ): Promise<T>;
};
type WindowsPrivateConfigStoreModule = {
  readPrivateConfigFile(agentDir: string, fileName: string): Promise<{ exists: boolean; contents: string }>;
  writePrivateConfigFile(agentDir: string, fileName: string, contents: string): Promise<void>;
};
const { withPrivateConfigLock } = agentStateMutex as unknown as MutexModule;
const windowsConfigStore = windowsPrivateConfigStore as unknown as WindowsPrivateConfigStoreModule;

const SETTINGS_FILE = "execution-engines.json";
const defaults: ExecutionEngineSettings = {
  defaultEngine: "pi",
  codex: { enabled: false, url: "", username: "", password: "" },
};

export interface ExecutionEngineSettings {
  defaultEngine: "pi" | "codex" | "acp";
  codex: { enabled: boolean; url: string; username: string; password: string };
}

export interface ExecutionEngineStorageOptions {
  agentDir?: string;
  lockTimeoutMs?: number;
}

export class ExecutionEngineSettingsError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ExecutionEngineSettingsError";
    this.code = code;
  }
}

export class ExecutionEngineSettingsCommitUncertainError extends ExecutionEngineSettingsError {
  readonly outcome = "pending" as const;

  constructor() {
    super("COMMIT_RESULT_UNCERTAIN", "配置文件已替换，但目录同步失败；写入结果待确认。请先重新读取配置，不要自动重试");
    this.name = "ExecutionEngineSettingsCommitUncertainError";
  }
}

function fail(code: string, message: string): never {
  throw new ExecutionEngineSettingsError(code, message);
}

function throwWindowsStorageError(error: unknown): never {
  if (error instanceof ExecutionEngineSettingsError) throw error;
  const candidate = error as { code?: unknown; message?: unknown } | null;
  if (candidate && typeof candidate.code === "string") {
    if (candidate.code === "COMMIT_RESULT_UNCERTAIN") throw new ExecutionEngineSettingsCommitUncertainError();
    fail(candidate.code, typeof candidate.message === "string" ? candidate.message : "Windows 私密配置操作失败");
  }
  throw error;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveAgentDir(options: ExecutionEngineStorageOptions = {}): string {
  const agentDir = options.agentDir ?? getAgentDir();
  if (typeof agentDir !== "string" || !agentDir) fail("INVALID_STORAGE_PATH", "配置目录不可用");
  return agentDir;
}

function settingsPath(agentDir: string): string {
  return join(agentDir, SETTINGS_FILE);
}

function assertPrivateSettingsFileMetadata(entry: Stats): void {
  if (!entry.isFile()) fail("CONFIG_NOT_REGULAR_FILE", "执行引擎配置必须是普通文件");
  if (typeof process.geteuid !== "function" && typeof process.getuid !== "function") {
    fail("CONFIG_OWNER_CHECK_UNAVAILABLE", "当前系统无法验证执行引擎配置所有者");
  }
  const expectedUid = typeof process.geteuid === "function" ? process.geteuid() : process.getuid!();
  if (entry.uid !== expectedUid) fail("CONFIG_OWNER_MISMATCH", "执行引擎配置所有者与当前进程不一致");
  const permissions = entry.mode & 0o7777;
  if ((permissions & 0o077) !== 0 || (permissions & 0o7000) !== 0) {
    fail("CONFIG_PERMISSIONS_TOO_WIDE", "执行引擎配置必须仅允许所有者访问，未自动修改权限");
  }
  if ((permissions & 0o400) === 0) fail("CONFIG_PERMISSIONS_INVALID", "执行引擎配置必须允许所有者读取");
}

function safeSettingsOpenFlags(): number {
  if (typeof fsConstants.O_NOFOLLOW !== "number" || typeof fsConstants.O_NONBLOCK !== "number") {
    fail("SAFE_OPEN_UNAVAILABLE", "当前系统无法安全打开执行引擎配置");
  }
  return fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK;
}

async function openPrivateSettingsFile(path: string) {
  let entry;
  try {
    entry = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (entry.isSymbolicLink()) fail("CONFIG_SYMLINK", "执行引擎配置不能是符号链接");
  assertPrivateSettingsFileMetadata(entry);

  let handle;
  try {
    handle = await open(path, safeSettingsOpenFlags());
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ELOOP") fail("CONFIG_SYMLINK", "执行引擎配置不能是符号链接");
    if (code === "ENOENT") fail("CONFIG_CHANGED", "执行引擎配置读取期间发生变化，请重新读取");
    throw error;
  }
  try {
    assertPrivateSettingsFileMetadata(await handle.stat());
    return handle;
  } catch (error) {
    try { await handle.close(); } catch { /* keep validation error */ }
    throw error;
  }
}

function normalizeCodexUrl(value: string): string {
  const input = value.trim();
  if (!input) return "";
  if (input.length > 2048) fail("INVALID_INPUT", "Codex 服务地址长度不正确");
  try {
    const url = new URL(input);
    if (![ "http:", "https:" ].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      fail("INVALID_INPUT", "请输入不含凭据、参数和片段的 HTTP(S) 服务地址");
    }
    return url.href.replace(/\/$/, "");
  } catch (error) {
    if (error instanceof ExecutionEngineSettingsError) throw error;
    fail("INVALID_INPUT", "Codex 服务地址格式不正确");
  }
}

function parseSettings(value: unknown): ExecutionEngineSettings {
  if (!isRecord(value)) fail("CONFIG_INVALID", "执行引擎配置格式不正确");
  if (Object.keys(value).some((key) => !["defaultEngine", "codex"].includes(key))) {
    fail("CONFIG_INVALID", "执行引擎配置包含不支持的字段");
  }
  const defaultEngine = value.defaultEngine ?? defaults.defaultEngine;
  if (defaultEngine !== "pi" && defaultEngine !== "codex" && defaultEngine !== "acp") fail("CONFIG_INVALID", "执行引擎配置格式不正确");

  const codexValue = value.codex ?? {};
  if (!isRecord(codexValue)) fail("CONFIG_INVALID", "Codex 配置格式不正确");
  if (Object.keys(codexValue).some((key) => !["enabled", "url", "username", "password"].includes(key))) {
    fail("CONFIG_INVALID", "Codex 配置包含不支持的字段");
  }
  const enabled = codexValue.enabled ?? defaults.codex.enabled;
  const urlValue = codexValue.url ?? defaults.codex.url;
  const username = codexValue.username ?? defaults.codex.username;
  const password = codexValue.password ?? defaults.codex.password;
  if (typeof enabled !== "boolean") fail("CONFIG_INVALID", "Codex 启用状态格式不正确");
  if (typeof urlValue !== "string" || typeof username !== "string" || typeof password !== "string") {
    fail("CONFIG_INVALID", "Codex 配置字段格式不正确");
  }
  if (username.length > 200 || password.length > 1000) fail("CONFIG_INVALID", "Codex 凭据内容过长");

  return {
    defaultEngine,
    codex: { enabled, url: normalizeCodexUrl(urlValue), username, password },
  };
}

async function readExecutionEngineSettingsUnderLock(
  agentDir: string,
): Promise<{ settings: ExecutionEngineSettings; exists: boolean }> {
  let contents: string;
  if (process.platform === "win32") {
    try {
      const stored = await windowsConfigStore.readPrivateConfigFile(agentDir, SETTINGS_FILE);
      if (!stored.exists) return { settings: structuredClone(defaults), exists: false };
      contents = stored.contents;
    } catch (error) {
      throwWindowsStorageError(error);
    }
  } else {
    const handle = await openPrivateSettingsFile(settingsPath(agentDir));
    if (!handle) return { settings: structuredClone(defaults), exists: false };
    try {
      contents = await handle.readFile({ encoding: "utf8" });
    } finally {
      await handle.close();
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    fail("CONFIG_INVALID_JSON", "执行引擎配置 JSON 无法解析，原文件已保留");
  }
  return { settings: parseSettings(parsed), exists: true };
}

async function assertSafeSettingsDestination(path: string): Promise<void> {
  const handle = await openPrivateSettingsFile(path);
  if (handle) await handle.close();
}

async function writeExecutionEngineSettingsUnderLock(
  agentDir: string,
  settings: ExecutionEngineSettings,
): Promise<void> {
  if (process.platform === "win32") {
    try {
      await windowsConfigStore.writePrivateConfigFile(agentDir, SETTINGS_FILE, JSON.stringify(settings, null, 2));
    } catch (error) {
      throwWindowsStorageError(error);
    }
    return;
  }

  await mkdir(agentDir, { recursive: true, mode: 0o700 });
  const path = settingsPath(agentDir);
  await assertSafeSettingsDestination(path);
  const temporaryPath = join(agentDir, "." + SETTINGS_FILE + "." + randomUUID() + ".tmp");
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let renamed = false;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.chmod(0o600);
    await handle.writeFile(JSON.stringify(settings, null, 2), "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await assertSafeSettingsDestination(path);
    await rename(temporaryPath, path);
    renamed = true;

    try {
      const directoryHandle = await open(agentDir, fsConstants.O_RDONLY | (fsConstants.O_DIRECTORY ?? 0));
      try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
    } catch {
      throw new ExecutionEngineSettingsCommitUncertainError();
    }
  } catch (error) {
    if (handle) {
      try { await handle.close(); } catch { /* keep original error */ }
    }
    try { await rm(temporaryPath, { force: true }); } catch { /* keep original error */ }
    if (renamed && !(error instanceof ExecutionEngineSettingsCommitUncertainError)) {
      throw new ExecutionEngineSettingsCommitUncertainError();
    }
    throw error;
  }
}

export async function readExecutionEngineSettings(
  options: ExecutionEngineStorageOptions = {},
): Promise<ExecutionEngineSettings> {
  const agentDir = resolveAgentDir(options);
  return withPrivateConfigLock(
    agentDir,
    async () => (await readExecutionEngineSettingsUnderLock(agentDir)).settings,
    { timeoutMs: options.lockTimeoutMs ?? 5000 },
  );
}

export function publicExecutionEngineSettings(value: ExecutionEngineSettings) {
  const { password, ...codex } = value.codex;
  return { defaultEngine: value.defaultEngine, codex: { ...codex, hasPassword: Boolean(password) } };
}

function applySettingsUpdate(
  currentValue: ExecutionEngineSettings,
  body: unknown,
  options?: { hasEnabledCodexConnection?: boolean },
): ExecutionEngineSettings {
  if (!isRecord(body)) fail("INVALID_INPUT", "执行引擎配置格式不正确");
  if (Object.keys(body).some((key) => !["defaultEngine", "codex"].includes(key))) fail("INVALID_INPUT", "未知执行引擎配置字段");
  const current = structuredClone(currentValue);
  if (body.defaultEngine !== undefined) {
    if (body.defaultEngine !== "pi" && body.defaultEngine !== "codex" && body.defaultEngine !== "acp") fail("INVALID_INPUT", "执行引擎不受支持");
    current.defaultEngine = body.defaultEngine;
  }
  if (body.codex !== undefined) {
    if (!isRecord(body.codex)) fail("INVALID_INPUT", "Codex 配置格式不正确");
    const codex = body.codex;
    if (Object.keys(codex).some((key) => !["enabled", "url", "username", "password", "clearPassword"].includes(key))) {
      fail("INVALID_INPUT", "未知 Codex 配置字段");
    }
    for (const key of ["url", "username", "password"] as const) {
      const value = codex[key];
      if (value !== undefined && typeof value !== "string") fail("INVALID_INPUT", "Codex 配置应为文本");
      if (typeof value === "string" && (key !== "password" || value !== "")) current.codex[key] = value;
    }
    if (codex.enabled !== undefined) {
      if (typeof codex.enabled !== "boolean") fail("INVALID_INPUT", "启用状态不正确");
      current.codex.enabled = codex.enabled;
    }
    if (codex.clearPassword !== undefined && typeof codex.clearPassword !== "boolean") {
      fail("INVALID_INPUT", "清除密码状态不正确");
    }
    if (codex.clearPassword === true) current.codex.password = "";
  }
  current.codex.url = normalizeCodexUrl(current.codex.url);
  if (current.codex.url.length > 2048 || current.codex.username.length > 200 || current.codex.password.length > 1000) {
    fail("INVALID_INPUT", "连接配置内容过长");
  }
  if (current.defaultEngine === "codex" && !options?.hasEnabledCodexConnection && (!current.codex.enabled || !current.codex.url)) {
    fail("INVALID_INPUT", "请先启用并配置 Codex 服务");
  }
  return current;
}

function sameCodexSettings(left: ExecutionEngineSettings["codex"], right: ExecutionEngineSettings["codex"]): boolean {
  return left.enabled === right.enabled
    && left.url === right.url
    && left.username === right.username
    && left.password === right.password;
}

export async function saveExecutionEngineSettings(
  body: unknown,
  options: ExecutionEngineStorageOptions = {},
) {
  const agentDir = resolveAgentDir(options);
  return withPrivateConfigLock(agentDir, async () => {
    const { settings: current } = await readExecutionEngineSettingsUnderLock(agentDir);
    const registry = await readCodexConnectionRegistryUnderLock({ agentDir });
    const hasEnabledBridgeConnection = registry.connections.some((connection) => connection.enabled && Boolean(connection.url));
    let hasNativeCodexEnabled = true;
    const nativeSettingsPath = join(agentDir, "codex-native-settings.json");
    if (existsSync(nativeSettingsPath)) {
      try {
        const parsedNative = JSON.parse(readFileSync(nativeSettingsPath, "utf8")) as { mode?: unknown; enabled?: unknown };
        hasNativeCodexEnabled = parsedNative?.mode !== "bridge" && parsedNative?.enabled !== false;
      } catch {
        hasNativeCodexEnabled = true;
      }
    }
    const updatingLegacyCodexPayload = isRecord(body) && body.codex !== undefined;
    const hasEnabledCodexConnection = hasEnabledBridgeConnection || (!updatingLegacyCodexPayload && hasNativeCodexEnabled);
    const next = applySettingsUpdate(current, body, { hasEnabledCodexConnection });
    const legacy = registry.connections.find((connection) => connection.id === LEGACY_CODEX_CONNECTION_ID);
    const normalizedCurrentCodex = { ...current.codex, url: normalizeCodexUrl(current.codex.url) };
    const codexChanged = isRecord(body) && body.codex !== undefined && !sameCodexSettings(next.codex, normalizedCurrentCodex);
    if (codexChanged && legacy && !sameCodexSettings(next.codex, legacy)) {
      fail("LEGACY_SETTINGS_MIGRATED", "固定旧版连接已迁移；请先完成统一连接管理后再修改 Codex 配置");
    }
    if (codexChanged && !legacy && registry.connections.length > 0 && !sameCodexSettings(next.codex, defaults.codex)) {
      fail("MULTI_CONNECTION_SETTINGS_MANAGED", "Codex 配置由连接注册表管理，旧版入口不能另行创建单连接配置");
    }
    await writeExecutionEngineSettingsUnderLock(agentDir, next);
    return publicExecutionEngineSettings(next);
  }, { timeoutMs: options.lockTimeoutMs ?? 5000 });
}

export async function migrateLegacyCodexSettings(
  expectedRevision: number,
  options: ExecutionEngineStorageOptions = {},
): Promise<CodexConnectionRegistry> {
  const agentDir = resolveAgentDir(options);
  return withPrivateConfigLock(agentDir, async () => {
    const { settings } = await readExecutionEngineSettingsUnderLock(agentDir);
    return migrateLegacySingleCodexConnectionUnderLock(
      settings.codex,
      expectedRevision,
      { agentDir, lockTimeoutMs: options.lockTimeoutMs },
    );
  }, { timeoutMs: options.lockTimeoutMs ?? 5000 });
}

export async function createCodexConnectionWithLegacyGuard(
  input: CodexConnectionInput,
  expectedRevision: number,
  options: ExecutionEngineStorageOptions = {},
): Promise<CodexConnectionRegistry> {
  const agentDir = resolveAgentDir(options);
  return withPrivateConfigLock(agentDir, async () => {
    const { settings, exists } = await readExecutionEngineSettingsUnderLock(agentDir);
    const registry = await readCodexConnectionRegistryUnderLock({ agentDir });
    const hasLegacy = registry.connections.some((connection) => connection.id === LEGACY_CODEX_CONNECTION_ID);
    if (exists && !hasLegacy && !sameCodexSettings(settings.codex, defaults.codex)) {
      fail("LEGACY_MIGRATION_REQUIRED", "检测到旧版单连接配置，请先执行显式迁移");
    }
    return createCodexConnectionUnderLock(input, expectedRevision, { agentDir, lockTimeoutMs: options.lockTimeoutMs });
  }, { timeoutMs: options.lockTimeoutMs ?? 5000 });
}

export async function readCodexConnectionServiceSnapshot(
  options: ExecutionEngineStorageOptions = {},
) {
  const agentDir = resolveAgentDir(options);
  return withPrivateConfigLock(agentDir, async () => {
    const { settings, exists } = await readExecutionEngineSettingsUnderLock(agentDir);
    const registry = await readCodexConnectionRegistryUnderLock({ agentDir });
    const hasLegacy = registry.connections.some((connection) => connection.id === LEGACY_CODEX_CONNECTION_ID);
    return {
      registry: publicView(registry),
      legacySettingsPresent: exists,
      migrationRequired: exists && !hasLegacy && !sameCodexSettings(settings.codex, defaults.codex),
    };
  }, { timeoutMs: options.lockTimeoutMs ?? 5000 });
}

/**
 * Server-only conditional source capture. Settings and registry are read under
 * one shared lock; only a digest leaves this function, never credentials.
 */
export async function readValidatedLegacyCodexSource(
  expectedRevision: number,
  options: ExecutionEngineStorageOptions = {},
): Promise<{ connectionId: typeof LEGACY_CODEX_CONNECTION_ID; registryRevision: number; identity: string }> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    fail("REGISTRY_REVISION_INVALID", "连接注册表版本格式不正确");
  }
  const agentDir = resolveAgentDir(options);
  return withPrivateConfigLock(agentDir, async () => {
    const { settings } = await readExecutionEngineSettingsUnderLock(agentDir);
    const registry = await readCodexConnectionRegistryUnderLock({ agentDir });
    if (registry.revision !== expectedRevision) {
      fail("REGISTRY_REVISION_CONFLICT", "连接注册表已变化，请刷新后重试");
    }
    const legacy = registry.connections.find((connection) => connection.id === LEGACY_CODEX_CONNECTION_ID);
    if (!legacy || !legacy.enabled || !legacy.url || !sameCodexSettings(settings.codex, legacy)) {
      fail("LEGACY_SOURCE_MISMATCH", "旧版连接配置与注册表不一致或不可用，已拒绝归档操作");
    }
    return {
      connectionId: LEGACY_CODEX_CONNECTION_ID,
      registryRevision: registry.revision,
      identity: createHash("sha256").update(JSON.stringify(settings.codex)).digest("hex"),
    };
  }, { timeoutMs: options.lockTimeoutMs ?? 5000 });
}

// Reserve malformed codex: IDs for Codex handling so they can never fall through to Pi.
export const isCodexSessionId = (id: string) => {
  const classification = classifySessionId(id);
  return classification.kind === "codex" || classification.kind === "invalid-codex";
};
export function codexThreadId(id: string) {
  return decodeCodexSessionId(id).threadId;
}

export async function codexConnectionIdentity() {
  return createHash("sha256").update(JSON.stringify((await readExecutionEngineSettings()).codex)).digest("hex");
}
