import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { existsSync, lstatSync } from "node:fs";
import { chmod, lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import agentStateMutex from "../agent-state-mutex.cjs";
import windowsPrivateConfigStore from "../windows-private-config-store.cjs";
import { NATIVE_CODEX_CONNECTION_ID } from "../codex-connection-session-id";

export type NativeCodexPermissionPolicy = "ask" | "bypass";
export type CodexEngineMode = "native" | "bridge";

export interface NativeCodexSettings {
  enabled: boolean;
  mode: CodexEngineMode;
  binaryPath: string;
  homeDir: string;
  permissionPolicy: NativeCodexPermissionPolicy;
  defaultModel: string;
  defaultReasoningEffort: string;
  baseUrl: string;
  apiKey: string;
  sharePiModels: boolean;
}

export interface PublicNativeCodexSettings {
  enabled: boolean;
  mode: CodexEngineMode;
  binaryPath: string;
  homeDir: string;
  permissionPolicy: NativeCodexPermissionPolicy;
  defaultModel: string;
  defaultReasoningEffort: string;
  baseUrl: string;
  hasApiKey: boolean;
  sharePiModels: boolean;
}

export interface NativeCodexSettingsStorageOptions {
  agentDir?: string;
}

type MutexModule = {
  withPrivateConfigLock<T>(agentDir: string, work: () => Promise<T>, options?: { timeoutMs?: number }): Promise<T>;
};
type WindowsPrivateConfigStoreModule = {
  readPrivateConfigFile(agentDir: string, fileName: string): Promise<{ exists: boolean; contents: string }>;
  writePrivateConfigFile(agentDir: string, fileName: string, contents: string): Promise<void>;
};

const { withPrivateConfigLock } = agentStateMutex as unknown as MutexModule;
const windowsConfigStore = windowsPrivateConfigStore as unknown as WindowsPrivateConfigStoreModule;

const SETTINGS_FILE = "codex-native-settings.json";
const ALLOWED_REASONING_EFFORTS = new Set(["", "minimal", "low", "medium", "high", "xhigh", "max"]);

export function defaultNativeCodexBinaryPath(agentDir?: string): string {
  const resolvedAgentDir = agentDir || getAgentDir();
  const binName = process.platform === "win32" ? "codex.cmd" : "codex";
  const candidates = [
    join(resolvedAgentDir, "bin", binName),
    join(resolvedAgentDir, "codex-cli", "node_modules", ".bin", binName),
    "/usr/local/bin/codex",
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return binName;
}

export function defaultNativeCodexHomeDir(agentDir?: string): string {
  const resolvedAgentDir = agentDir || getAgentDir();
  return join(resolvedAgentDir, "codex-native-home");
}

function defaults(agentDir?: string): NativeCodexSettings {
  return {
    enabled: true,
    mode: "native",
    binaryPath: defaultNativeCodexBinaryPath(agentDir),
    homeDir: defaultNativeCodexHomeDir(agentDir),
    permissionPolicy: "bypass",
    defaultModel: "",
    defaultReasoningEffort: "high",
    baseUrl: "",
    apiKey: "",
    sharePiModels: true,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPermissionPolicy(value: unknown): value is NativeCodexPermissionPolicy {
  return value === "ask" || value === "bypass";
}

function isCodexMode(value: unknown): value is CodexEngineMode {
  return value === "native" || value === "bridge";
}

function normalizeBaseUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim().slice(0, 512);
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("API Base URL 格式无效，请输入完整的 http:// 或 https:// 地址");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("API Base URL 仅支持 http:// 或 https:// 协议");
  }
  return trimmed.replace(/\/+$/, "");
}

function normalizeSettings(raw: unknown, agentDir?: string): NativeCodexSettings {
  const base = defaults(agentDir);
  if (!isRecord(raw)) return base;
  let baseUrl = base.baseUrl;
  if (typeof raw.baseUrl === "string" && raw.baseUrl.trim()) {
    try {
      baseUrl = normalizeBaseUrl(raw.baseUrl);
    } catch {
      baseUrl = "";
    }
  }
  const rawEffort = typeof raw.defaultReasoningEffort === "string" ? raw.defaultReasoningEffort.trim().toLowerCase() : base.defaultReasoningEffort;
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : base.enabled,
    mode: isCodexMode(raw.mode) ? raw.mode : base.mode,
    binaryPath: typeof raw.binaryPath === "string" && raw.binaryPath.trim() ? raw.binaryPath.trim() : base.binaryPath,
    homeDir: typeof raw.homeDir === "string" && raw.homeDir.trim() ? resolve(raw.homeDir.trim()) : base.homeDir,
    permissionPolicy: isPermissionPolicy(raw.permissionPolicy) ? raw.permissionPolicy : base.permissionPolicy,
    defaultModel: typeof raw.defaultModel === "string" ? raw.defaultModel.trim().slice(0, 160) : base.defaultModel,
    defaultReasoningEffort: ALLOWED_REASONING_EFFORTS.has(rawEffort) ? rawEffort : base.defaultReasoningEffort,
    baseUrl,
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey.trim().slice(0, 512) : base.apiKey,
    sharePiModels: typeof raw.sharePiModels === "boolean" ? raw.sharePiModels : base.sharePiModels,
  };
}

function resolveAgentDir(options: NativeCodexSettingsStorageOptions = {}): string {
  return options.agentDir ?? getAgentDir();
}

async function readPrivateText(agentDir: string): Promise<string | null> {
  if (process.platform === "win32") {
    const res = await windowsConfigStore.readPrivateConfigFile(agentDir, SETTINGS_FILE);
    return res.exists ? res.contents : null;
  }
  const target = join(agentDir, SETTINGS_FILE);
  try {
    const st = await lstat(target);
    if (!st.isFile() || st.isSymbolicLink()) throw new Error("codex-native-settings.json 必须是普通文件");
  } catch (error) {
    if ((error as { code?: string })?.code === "ENOENT") return null;
    throw error;
  }
  const handle = await open(target, "r");
  try {
    return await handle.readFile({ encoding: "utf8" });
  } finally {
    await handle.close();
  }
}

async function writePrivateText(agentDir: string, content: string): Promise<void> {
  if (process.platform === "win32") {
    await windowsConfigStore.writePrivateConfigFile(agentDir, SETTINGS_FILE, content);
    return;
  }
  await mkdir(agentDir, { recursive: true, mode: 0o700 });
  const target = join(agentDir, SETTINGS_FILE);
  const tmp = join(agentDir, `.${SETTINGS_FILE}.${process.pid}.${Date.now()}.tmp`);
  const handle = await open(tmp, "w", 0o600);
  try {
    await handle.writeFile(content, { encoding: "utf8" });
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(tmp, target);
  await chmod(target, 0o600);
}

export function toPublicNativeCodexSettings(settings: NativeCodexSettings): PublicNativeCodexSettings {
  const { apiKey, ...rest } = settings;
  return {
    ...rest,
    hasApiKey: Boolean(apiKey),
  };
}

export async function readNativeCodexSettings(
  options: NativeCodexSettingsStorageOptions = {},
): Promise<NativeCodexSettings> {
  const agentDir = resolveAgentDir(options);
  return withPrivateConfigLock(agentDir, async () => {
    const raw = await readPrivateText(agentDir);
    if (!raw) return defaults(agentDir);
    try {
      return normalizeSettings(JSON.parse(raw), agentDir);
    } catch {
      return defaults(agentDir);
    }
  });
}

export interface NativeCodexSettingsPatch {
  enabled?: boolean;
  mode?: CodexEngineMode;
  binaryPath?: string;
  homeDir?: string;
  permissionPolicy?: NativeCodexPermissionPolicy;
  defaultModel?: string;
  defaultReasoningEffort?: string;
  baseUrl?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  sharePiModels?: boolean;
}

export async function saveNativeCodexSettings(
  patch: NativeCodexSettingsPatch,
  options: NativeCodexSettingsStorageOptions = {},
): Promise<PublicNativeCodexSettings> {
  if (patch.permissionPolicy !== undefined && !isPermissionPolicy(patch.permissionPolicy)) {
    throw new Error("permissionPolicy 无效，可选值：ask | bypass");
  }
  if (patch.mode !== undefined && !isCodexMode(patch.mode)) {
    throw new Error("mode 无效，可选值：native | bridge");
  }
  const normalizedBaseUrl = patch.baseUrl !== undefined ? normalizeBaseUrl(patch.baseUrl) : undefined;
  if (patch.defaultReasoningEffort !== undefined) {
    const eff = String(patch.defaultReasoningEffort).trim().toLowerCase();
    if (!ALLOWED_REASONING_EFFORTS.has(eff)) {
      throw new Error("defaultReasoningEffort 无效");
    }
  }

  const agentDir = resolveAgentDir(options);
  return withPrivateConfigLock(agentDir, async () => {
    const raw = await readPrivateText(agentDir);
    let current = defaults(agentDir);
    if (raw) {
      try {
        current = normalizeSettings(JSON.parse(raw), agentDir);
      } catch {
        current = defaults(agentDir);
      }
    }
    const next: NativeCodexSettings = {
      ...current,
      ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
      ...(isCodexMode(patch.mode) ? { mode: patch.mode } : {}),
      ...(typeof patch.binaryPath === "string" && patch.binaryPath.trim() ? { binaryPath: patch.binaryPath.trim() } : {}),
      ...(typeof patch.homeDir === "string" && patch.homeDir.trim() ? { homeDir: resolve(patch.homeDir.trim()) } : {}),
      ...(isPermissionPolicy(patch.permissionPolicy) ? { permissionPolicy: patch.permissionPolicy } : {}),
      ...(typeof patch.defaultModel === "string" ? { defaultModel: patch.defaultModel.trim().slice(0, 160) } : {}),
      ...(typeof patch.defaultReasoningEffort === "string"
        ? { defaultReasoningEffort: patch.defaultReasoningEffort.trim().toLowerCase() }
        : {}),
      ...(normalizedBaseUrl !== undefined ? { baseUrl: normalizedBaseUrl } : {}),
      ...(patch.clearApiKey === true
        ? { apiKey: "" }
        : typeof patch.apiKey === "string" && patch.apiKey.trim()
          ? { apiKey: patch.apiKey.trim().slice(0, 512) }
          : {}),
      ...(typeof patch.sharePiModels === "boolean" ? { sharePiModels: patch.sharePiModels } : {}),
    };
    await writePrivateText(agentDir, `${JSON.stringify(next, null, 2)}\n`);
    return toPublicNativeCodexSettings(next);
  });
}

export function resolveNativeCodexBinaryPath(settings: NativeCodexSettings, agentDir?: string): string {
  const configured = settings.binaryPath?.trim();
  if (configured && (configured.includes("/") || configured.includes("\\"))) {
    try {
      if (existsSync(configured) && !lstatSync(configured).isDirectory()) return configured;
    } catch {
      // Fall through to default detection
    }
  }
  return defaultNativeCodexBinaryPath(agentDir);
}

export async function clearNativeCodexAuthFiles(homeDir: string): Promise<void> {
  for (const name of ["auth.json", ".credentials.json", "auth.lock", "auth.json.lock"]) {
    await rm(join(homeDir, name), { force: true }).catch(() => {});
  }
}

/**
 * Determine whether a Codex call should execute via the built-in native `codex app-server`
 * engine rather than the legacy HTTP bridge.
 *
 * Explicit remote bridge connection IDs (`cc_<uuid>` or `"legacy"`) always route to the bridge
 * so legacy sessions and bridge unit tests remain cleanly isolated.
 */
function hasManagedNativeCodexBinary(agentDir: string): boolean {
  const candidates = [
    join(agentDir, "bin", process.platform === "win32" ? "codex.cmd" : "codex"),
    join(agentDir, "codex-cli", "node_modules", ".bin", process.platform === "win32" ? "codex.cmd" : "codex"),
  ];
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && !lstatSync(candidate).isDirectory()) return true;
    } catch {
      // Ignore broken symlink
    }
  }
  return false;
}

export async function isNativeCodexPreferred(
  explicitConnectionId?: string | null,
  options: NativeCodexSettingsStorageOptions = {},
): Promise<boolean> {
  if (explicitConnectionId === NATIVE_CODEX_CONNECTION_ID) {
    return true;
  }
  if (explicitConnectionId && explicitConnectionId !== NATIVE_CODEX_CONNECTION_ID) {
    return false;
  }
  if (process.env.AWP_CODEX_FORCE_BRIDGE === "1") {
    return false;
  }
  const agentDir = resolveAgentDir(options);
  const settingsFile = join(agentDir, SETTINGS_FILE);
  const hasExplicitNativeSettings = existsSync(settingsFile);
  if (!hasExplicitNativeSettings && !hasManagedNativeCodexBinary(agentDir)) {
    // Preserve backward compatibility for isolated bridge unit tests that configure a legacy
    // bridge URL in execution-engines.json without any managed native Codex CLI installed.
    const legacyFile = join(agentDir, "execution-engines.json");
    if (existsSync(legacyFile)) {
      try {
        const raw = await open(legacyFile, "r").then(async (h) => {
          try { return await h.readFile({ encoding: "utf8" }); } finally { await h.close(); }
        });
        const parsed = JSON.parse(raw) as { codex?: { enabled?: unknown; url?: unknown } };
        if (parsed?.codex?.enabled === true && typeof parsed?.codex?.url === "string" && parsed.codex.url.trim()) {
          return false;
        }
      } catch {
        // Ignore malformed legacy file and default to native.
      }
    }
  }
  const settings = await readNativeCodexSettings(options);
  return settings.mode === "native";
}
