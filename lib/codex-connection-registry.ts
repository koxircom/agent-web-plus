import "server-only";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { constants as fsConstants, type Stats } from "node:fs";
import { chmod, lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import agentStateMutex from "./agent-state-mutex.cjs";
import windowsPrivateConfigStore from "./windows-private-config-store.cjs";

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

export const CODEX_CONNECTION_REGISTRY_FILE = "codex-connections.json";
export const LEGACY_CODEX_CONNECTION_ID = "legacy";
const LEGACY_EXECUTION_SETTINGS_FILE = "execution-engines.json";

export interface CodexConnection {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  username: string;
  password: string;
}

export interface CodexConnectionRegistry {
  schemaVersion: 1;
  revision: number;
  selectedConnectionId: string | null;
  connections: CodexConnection[];
  retiredConnectionIds: string[];
}

export interface PublicCodexConnection {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  username: string;
  hasPassword: boolean;
}

export interface PublicCodexConnectionRegistry {
  schemaVersion: 1;
  revision: number;
  selectedConnectionId: string | null;
  connections: PublicCodexConnection[];
  retiredConnectionIds: string[];
}

export interface CodexConnectionInput {
  name: string;
  url: string;
  enabled?: boolean;
  username?: string;
  password?: string;
}

export interface LegacyCodexConnectionInput {
  enabled: boolean;
  url: string;
  username: string;
  password: string;
}

export interface CodexConnectionCredentialUpdate {
  username?: string;
  password?: string;
}

export interface RegistryStorageOptions {
  agentDir?: string;
  lockTimeoutMs?: number;
}

export class CodexConnectionRegistryError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "CodexConnectionRegistryError";
    this.code = code;
  }
}

export class CodexConnectionCommitUncertainError extends CodexConnectionRegistryError {
  readonly outcome = "pending" as const;
  readonly revision: number;

  constructor(revision: number) {
    super(
      "COMMIT_RESULT_UNCERTAIN",
      "配置文件已替换，但目录同步失败；写入结果待确认。请先重新读取配置，不要自动重试",
    );
    this.name = "CodexConnectionCommitUncertainError";
    this.revision = revision;
  }
}

function fail(code: string, message: string): never {
  throw new CodexConnectionRegistryError(code, message);
}

function throwWindowsStorageError(error: unknown): never {
  if (error instanceof CodexConnectionRegistryError) throw error;
  const candidate = error as { code?: unknown; message?: unknown } | null;
  if (candidate && typeof candidate.code === "string") {
    fail(candidate.code, typeof candidate.message === "string" ? candidate.message : "Windows 私密配置操作失败");
  }
  throw error;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertKnownFields(value: Record<string, unknown>, allowed: string[], label: string): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    fail("INVALID_INPUT", label + "包含不支持的字段");
  }
}

function normalizeName(value: unknown): string {
  if (typeof value !== "string") fail("INVALID_INPUT", "连接名称必须是文本");
  const name = value.trim();
  if (!name || name.length > 100) fail("INVALID_INPUT", "连接名称长度应为 1 到 100 个字符");
  return name;
}

function normalizeUrl(value: unknown, allowEmpty: boolean): string {
  if (typeof value !== "string") fail("INVALID_INPUT", "服务地址必须是文本");
  const input = value.trim();
  if (!input && allowEmpty) return "";
  if (!input || input.length > 2048) fail("INVALID_INPUT", "服务地址长度不正确");

  try {
    const url = new URL(input);
    if (
      !["http:", "https:"].includes(url.protocol)
      || url.username
      || url.password
      || url.search
      || url.hash
    ) {
      fail("INVALID_INPUT", "请输入不含凭据、参数和片段的 HTTP(S) 服务地址");
    }
    return url.href.replace(/\/$/, "");
  } catch (error) {
    if (error instanceof CodexConnectionRegistryError) throw error;
    fail("INVALID_INPUT", "服务地址格式不正确");
  }
}

function normalizeCredential(value: unknown, field: string): string {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > 1000) {
    fail("INVALID_INPUT", field + "必须是长度不超过 1000 的文本");
  }
  return value;
}

function validConnectionId(id: unknown): id is string {
  return id === LEGACY_CODEX_CONNECTION_ID
    || (typeof id === "string" && /^cc_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id));
}

function validateConnection(value: unknown): CodexConnection {
  if (!isRecord(value)) fail("REGISTRY_INVALID", "连接注册表数据格式不正确");
  assertKnownFields(value, ["id", "name", "url", "enabled", "username", "password"], "连接配置");
  if (!validConnectionId(value.id)) fail("REGISTRY_INVALID", "连接标识格式不正确");
  if (typeof value.enabled !== "boolean") fail("REGISTRY_INVALID", "连接启用状态格式不正确");

  const url = normalizeUrl(value.url, value.id === LEGACY_CODEX_CONNECTION_ID && !value.enabled);
  return {
    id: value.id,
    name: normalizeName(value.name),
    url,
    enabled: value.enabled,
    username: normalizeCredential(value.username, "用户名"),
    password: normalizeCredential(value.password, "密码"),
  };
}

function emptyRegistry(): CodexConnectionRegistry {
  return {
    schemaVersion: 1,
    revision: 0,
    selectedConnectionId: null,
    connections: [],
    retiredConnectionIds: [],
  };
}

function validateRegistry(value: unknown): CodexConnectionRegistry {
  if (!isRecord(value)) fail("REGISTRY_INVALID", "连接注册表格式不正确");
  assertKnownFields(
    value,
    ["schemaVersion", "revision", "selectedConnectionId", "connections", "retiredConnectionIds"],
    "连接注册表",
  );
  if (value.schemaVersion !== 1) fail("REGISTRY_VERSION_UNSUPPORTED", "连接注册表版本不受支持");
  if (!Number.isSafeInteger(value.revision) || (value.revision as number) < 1) {
    fail("REGISTRY_INVALID", "连接注册表版本号格式不正确");
  }
  if (!Array.isArray(value.connections) || !Array.isArray(value.retiredConnectionIds)) {
    fail("REGISTRY_INVALID", "连接注册表列表格式不正确");
  }

  const connections = value.connections.map(validateConnection);
  const ids = new Set<string>();
  for (const connection of connections) {
    if (ids.has(connection.id)) fail("REGISTRY_INVALID", "连接标识不能重复");
    ids.add(connection.id);
  }

  const retiredConnectionIds: string[] = [];
  for (const id of value.retiredConnectionIds) {
    if (!validConnectionId(id) || ids.has(id) || retiredConnectionIds.includes(id)) {
      fail("REGISTRY_INVALID", "已退役连接标识格式不正确");
    }
    retiredConnectionIds.push(id);
  }

  const selectedConnectionId = value.selectedConnectionId;
  if (selectedConnectionId !== null) {
    if (typeof selectedConnectionId !== "string") fail("REGISTRY_INVALID", "当前连接标识格式不正确");
    const selected = connections.find((connection) => connection.id === selectedConnectionId);
    if (!selected || !selected.enabled) fail("REGISTRY_INVALID", "当前连接必须存在且处于启用状态");
  }

  return {
    schemaVersion: 1,
    revision: value.revision as number,
    selectedConnectionId,
    connections,
    retiredConnectionIds,
  };
}

function resolveAgentDir(options: RegistryStorageOptions): string {
  const agentDir = options.agentDir ?? getAgentDir();
  if (typeof agentDir !== "string" || !agentDir) fail("INVALID_STORAGE_PATH", "配置目录不可用");
  return agentDir;
}

function registryPath(agentDir: string): string {
  return join(agentDir, CODEX_CONNECTION_REGISTRY_FILE);
}

function assertPrivateRegistryFileMetadata(entry: Stats): void {
  if (!entry.isFile()) fail("CONFIG_NOT_REGULAR_FILE", "连接注册表必须是普通文件");
  if (typeof process.geteuid !== "function" && typeof process.getuid !== "function") {
    fail("CONFIG_OWNER_CHECK_UNAVAILABLE", "当前系统无法验证连接注册表所有者");
  }
  const expectedUid = typeof process.geteuid === "function" ? process.geteuid() : process.getuid!();
  if (entry.uid !== expectedUid) fail("CONFIG_OWNER_MISMATCH", "连接注册表所有者与当前进程不一致");

  const permissions = entry.mode & 0o7777;
  if ((permissions & 0o077) !== 0 || (permissions & 0o7000) !== 0) {
    fail("CONFIG_PERMISSIONS_TOO_WIDE", "连接注册表必须仅允许所有者访问，未自动修改权限");
  }
  if ((permissions & 0o400) === 0) {
    fail("CONFIG_PERMISSIONS_INVALID", "连接注册表必须允许所有者读取");
  }
}

function registryOpenFlags(): number {
  if (typeof fsConstants.O_NOFOLLOW !== "number" || typeof fsConstants.O_NONBLOCK !== "number") {
    fail("SAFE_OPEN_UNAVAILABLE", "当前系统无法安全打开连接注册表");
  }
  return fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK;
}

async function openPrivateRegistryFile(path: string) {
  let entry;
  try {
    entry = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (entry.isSymbolicLink()) fail("CONFIG_SYMLINK", "连接注册表不能是符号链接");
  assertPrivateRegistryFileMetadata(entry);

  let handle;
  try {
    handle = await open(path, registryOpenFlags());
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ELOOP") fail("CONFIG_SYMLINK", "连接注册表不能是符号链接");
    if (code === "ENOENT") fail("CONFIG_CHANGED", "连接注册表读取期间发生变化，请重新读取");
    throw error;
  }

  try {
    // The path can change after lstat; validate the opened inode before reading.
    assertPrivateRegistryFileMetadata(await handle.stat());
    return handle;
  } catch (error) {
    try {
      await handle.close();
    } catch {
      // Keep the validation error.
    }
    throw error;
  }
}

async function readStoredRegistry(path: string): Promise<{ registry: CodexConnectionRegistry; exists: boolean }> {
  let contents: string;
  if (process.platform === "win32") {
    try {
      const stored = await windowsConfigStore.readPrivateConfigFile(dirname(path), basename(path));
      if (!stored.exists) return { registry: emptyRegistry(), exists: false };
      contents = stored.contents;
    } catch (error) {
      throwWindowsStorageError(error);
    }
  } else {
    const handle = await openPrivateRegistryFile(path);
    if (!handle) return { registry: emptyRegistry(), exists: false };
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
    fail("REGISTRY_INVALID_JSON", "连接注册表 JSON 无法解析，原文件已保留");
  }
  return { registry: validateRegistry(parsed), exists: true };
}

async function assertSafeRegistryDestination(path: string): Promise<void> {
  const handle = await openPrivateRegistryFile(path);
  if (handle) await handle.close();
}

async function writeRegistryAtomically(path: string, agentDir: string, value: CodexConnectionRegistry): Promise<void> {
  if (process.platform === "win32") {
    try {
      await windowsConfigStore.writePrivateConfigFile(
        agentDir,
        CODEX_CONNECTION_REGISTRY_FILE,
        JSON.stringify(value, null, 2),
      );
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "COMMIT_RESULT_UNCERTAIN") {
        throw new CodexConnectionCommitUncertainError(value.revision);
      }
      throwWindowsStorageError(error);
    }
    return;
  }

  await mkdir(agentDir, { recursive: true, mode: 0o700 });
  await assertSafeRegistryDestination(path);
  const temporaryPath = join(agentDir, "." + CODEX_CONNECTION_REGISTRY_FILE + "." + randomUUID() + ".tmp");
  let handle: Awaited<ReturnType<typeof open>> | undefined;

  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await chmod(temporaryPath, 0o600);
    await handle.writeFile(JSON.stringify(value, null, 2), "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;

    await assertSafeRegistryDestination(path);
    await rename(temporaryPath, path);

    try {
      const directoryHandle = await open(
        agentDir,
        fsConstants.O_RDONLY | (fsConstants.O_DIRECTORY ?? 0),
      );
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
    } catch {
      throw new CodexConnectionCommitUncertainError(value.revision);
    }
  } catch (error) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // Keep the original write error.
      }
    }
    try {
      await rm(temporaryPath, { force: true });
    } catch {
      // Keep the original write error.
    }
    throw error;
  }
}

export async function mutateCodexConnectionRegistryUnderLock(
  expectedRevision: number,
  options: RegistryStorageOptions,
  update: (current: CodexConnectionRegistry, exists: boolean) => CodexConnectionRegistry,
): Promise<CodexConnectionRegistry> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    fail("INVALID_REVISION", "连接注册表版本号必须是非负整数");
  }

  const agentDir = resolveAgentDir(options);
  const path = registryPath(agentDir);
  const stored = await readStoredRegistry(path);
  if (stored.registry.revision !== expectedRevision) {
    fail("REVISION_CONFLICT", "连接配置已被其他页面修改，请重新读取后再保存");
  }

  const next = update(structuredClone(stored.registry), stored.exists);
  next.revision = stored.registry.revision + 1;
  const valid = validateRegistry(next);
  await writeRegistryAtomically(path, agentDir, valid);
  return structuredClone(valid);
}

async function mutateRegistry(
  expectedRevision: number,
  options: RegistryStorageOptions,
  update: (current: CodexConnectionRegistry, exists: boolean) => CodexConnectionRegistry,
): Promise<CodexConnectionRegistry> {
  const agentDir = resolveAgentDir(options);
  return withPrivateConfigLock(
    agentDir,
    () => mutateCodexConnectionRegistryUnderLock(expectedRevision, { ...options, agentDir }, update),
    { timeoutMs: options.lockTimeoutMs ?? 5000 },
  );
}

function validateCreateInput(input: unknown): Omit<CodexConnection, "id"> {
  if (!isRecord(input)) fail("INVALID_INPUT", "连接配置格式不正确");
  assertKnownFields(input, ["name", "url", "enabled", "username", "password"], "连接配置");
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    fail("INVALID_INPUT", "连接启用状态不正确");
  }
  return {
    name: normalizeName(input.name),
    url: normalizeUrl(input.url, false),
    enabled: input.enabled ?? true,
    username: normalizeCredential(input.username, "用户名"),
    password: normalizeCredential(input.password, "密码"),
  };
}

function findConnection(registry: CodexConnectionRegistry, id: string): CodexConnection {
  const connection = registry.connections.find((item) => item.id === id);
  if (!connection) fail("CONNECTION_NOT_FOUND", "指定连接不存在");
  return connection;
}

export async function readCodexConnectionRegistryUnderLock(
  options: RegistryStorageOptions = {},
): Promise<CodexConnectionRegistry> {
  const agentDir = resolveAgentDir(options);
  const stored = await readStoredRegistry(registryPath(agentDir));
  return structuredClone(stored.registry);
}

export async function readCodexConnectionRegistry(
  options: RegistryStorageOptions = {},
): Promise<CodexConnectionRegistry> {
  const agentDir = resolveAgentDir(options);
  return withPrivateConfigLock(
    agentDir,
    () => readCodexConnectionRegistryUnderLock({ ...options, agentDir }),
    { timeoutMs: options.lockTimeoutMs ?? 5000 },
  );
}

export function publicView(registry: CodexConnectionRegistry): PublicCodexConnectionRegistry {
  return {
    schemaVersion: registry.schemaVersion,
    revision: registry.revision,
    selectedConnectionId: registry.selectedConnectionId,
    retiredConnectionIds: [...registry.retiredConnectionIds],
    connections: registry.connections.map(({ password, ...connection }) => ({
      ...connection,
      hasPassword: Boolean(password),
    })),
  };
}

export async function readPublicCodexConnectionRegistry(
  options: RegistryStorageOptions = {},
): Promise<PublicCodexConnectionRegistry> {
  return publicView(await readCodexConnectionRegistry(options));
}

export async function createCodexConnectionUnderLock(
  input: CodexConnectionInput,
  expectedRevision: number,
  options: RegistryStorageOptions = {},
): Promise<CodexConnectionRegistry> {
  const values = validateCreateInput(input);
  return mutateCodexConnectionRegistryUnderLock(expectedRevision, options, (current) => {
    const id = "cc_" + randomUUID();
    if (
      current.connections.some((connection) => connection.id === id)
      || current.retiredConnectionIds.includes(id)
    ) {
      fail("ID_COLLISION", "无法分配新的连接标识");
    }
    current.connections.push({ id, ...values });
    return current;
  });
}

export async function createCodexConnection(
  input: CodexConnectionInput,
  expectedRevision: number,
  options: RegistryStorageOptions = {},
): Promise<CodexConnectionRegistry> {
  const agentDir = resolveAgentDir(options);
  return withPrivateConfigLock(agentDir, async () => {
    let legacySettingsExist = true;
    if (process.platform === "win32") {
      try {
        legacySettingsExist = (await windowsConfigStore.readPrivateConfigFile(
          agentDir,
          LEGACY_EXECUTION_SETTINGS_FILE,
        )).exists;
      } catch (error) {
        throwWindowsStorageError(error);
      }
    } else {
      try {
        await lstat(join(agentDir, LEGACY_EXECUTION_SETTINGS_FILE));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        legacySettingsExist = false;
      }
    }
    const current = await readCodexConnectionRegistryUnderLock({ ...options, agentDir });
    const hasLegacy = current.connections.some((connection) => connection.id === LEGACY_CODEX_CONNECTION_ID);
    if (legacySettingsExist && !hasLegacy) {
      fail("LEGACY_MIGRATION_REQUIRED", "检测到旧版单连接配置，请先执行显式迁移");
    }
    return createCodexConnectionUnderLock(input, expectedRevision, { ...options, agentDir });
  }, { timeoutMs: options.lockTimeoutMs ?? 5000 });
}

export async function renameCodexConnection(
  id: string,
  name: string,
  expectedRevision: number,
  options: RegistryStorageOptions = {},
): Promise<CodexConnectionRegistry> {
  const normalizedName = normalizeName(name);
  return mutateRegistry(expectedRevision, options, (current) => {
    findConnection(current, id).name = normalizedName;
    return current;
  });
}

export async function updateCodexConnectionCredentials(
  id: string,
  input: CodexConnectionCredentialUpdate,
  expectedRevision: number,
  options: RegistryStorageOptions = {},
): Promise<CodexConnectionRegistry> {
  if (!isRecord(input)) fail("INVALID_INPUT", "凭据更新格式不正确");
  assertKnownFields(input, ["username", "password"], "凭据更新");
  if (Object.keys(input).length === 0) fail("INVALID_INPUT", "请至少提供一个凭据字段");

  const username = input.username === undefined
    ? undefined
    : normalizeCredential(input.username, "用户名");
  const password = input.password === undefined
    ? undefined
    : normalizeCredential(input.password, "密码");

  return mutateRegistry(expectedRevision, options, (current) => {
    if (id === LEGACY_CODEX_CONNECTION_ID) fail("LEGACY_CONNECTION_READ_ONLY", "请通过旧版设置管理固定连接凭据");
    const connection = findConnection(current, id);
    if (username !== undefined) connection.username = username;
    if (password !== undefined && password !== "") connection.password = password;
    return current;
  });
}

export async function clearCodexConnectionPassword(
  id: string,
  expectedRevision: number,
  options: RegistryStorageOptions = {},
): Promise<CodexConnectionRegistry> {
  return mutateRegistry(expectedRevision, options, (current) => {
    if (id === LEGACY_CODEX_CONNECTION_ID) fail("LEGACY_CONNECTION_READ_ONLY", "请通过旧版设置管理固定连接凭据");
    findConnection(current, id).password = "";
    return current;
  });
}

export async function setCodexConnectionEnabled(
  id: string,
  enabled: boolean,
  expectedRevision: number,
  options: RegistryStorageOptions = {},
): Promise<CodexConnectionRegistry> {
  if (typeof enabled !== "boolean") fail("INVALID_INPUT", "连接启用状态不正确");
  return mutateRegistry(expectedRevision, options, (current) => {
    if (id === LEGACY_CODEX_CONNECTION_ID) fail("LEGACY_CONNECTION_READ_ONLY", "请通过旧版设置管理固定连接状态");
    findConnection(current, id).enabled = enabled;
    if (!enabled && current.selectedConnectionId === id) current.selectedConnectionId = null;
    return current;
  });
}

export async function selectCodexConnection(
  id: string | null,
  expectedRevision: number,
  options: RegistryStorageOptions = {},
): Promise<CodexConnectionRegistry> {
  return mutateRegistry(expectedRevision, options, (current) => {
    if (id !== null) {
      const connection = findConnection(current, id);
      if (!connection.enabled) fail("CONNECTION_DISABLED", "不能选择已停用的连接");
    }
    current.selectedConnectionId = id;
    return current;
  });
}

function validateLegacyConnectionInput(input: unknown): CodexConnection {
  if (!isRecord(input)) fail("INVALID_INPUT", "旧版 Codex 配置格式不正确");
  assertKnownFields(input, ["enabled", "url", "username", "password"], "旧版 Codex 配置");
  if (typeof input.enabled !== "boolean") fail("INVALID_INPUT", "旧版连接启用状态不正确");
  return {
    id: LEGACY_CODEX_CONNECTION_ID,
    name: "旧版连接",
    url: normalizeUrl(input.url, !input.enabled),
    enabled: input.enabled,
    username: normalizeCredential(input.username, "用户名"),
    password: normalizeCredential(input.password, "密码"),
  };
}

function installLegacyConnection(current: CodexConnectionRegistry, exists: boolean, connection: CodexConnection) {
  if (exists || current.connections.length > 0 || current.retiredConnectionIds.length > 0) {
    fail("REGISTRY_ALREADY_EXISTS", "连接注册表已存在，未执行旧配置迁移");
  }
  current.connections = [connection];
  current.selectedConnectionId = connection.enabled ? LEGACY_CODEX_CONNECTION_ID : null;
  return current;
}

export async function migrateLegacySingleCodexConnectionUnderLock(
  input: LegacyCodexConnectionInput,
  expectedRevision: number,
  options: RegistryStorageOptions = {},
): Promise<CodexConnectionRegistry> {
  const connection = validateLegacyConnectionInput(input);
  return mutateCodexConnectionRegistryUnderLock(
    expectedRevision,
    options,
    (current, exists) => installLegacyConnection(current, exists, connection),
  );
}

