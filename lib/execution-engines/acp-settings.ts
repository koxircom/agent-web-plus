import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { existsSync, lstatSync } from "node:fs";
import { chmod, lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import agentStateMutex from "../agent-state-mutex.cjs";
import windowsPrivateConfigStore from "../windows-private-config-store.cjs";

export type AcpPermissionPolicy = "ask" | "accept-edits" | "bypass";

export interface AcpSettings {
  enabled: boolean;
  binaryPath: string;
  homeDir: string;
  permissionPolicy: AcpPermissionPolicy;
  sandbox: boolean;
  defaultModel: string;
  apiKey: string;
}

export interface PublicAcpSettings {
  enabled: boolean;
  binaryPath: string;
  homeDir: string;
  permissionPolicy: AcpPermissionPolicy;
  sandbox: boolean;
  defaultModel: string;
  hasApiKey: boolean;
}

export interface AcpSettingsStorageOptions {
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

const SETTINGS_FILE = "acp-settings.json";
const DEFAULT_BINARY_CANDIDATES = [
  "/root/.pi/agent/bin/agy",
  join(process.env.HOME || "/root", ".local/bin/agy"),
];

export function defaultAcpBinaryPath(agentDir?: string): string {
  const resolvedAgentDir = agentDir || getAgentDir();
  const persistentCandidate = join(resolvedAgentDir, "bin", process.platform === "win32" ? "agy.exe" : "agy");
  if (existsSync(persistentCandidate)) return persistentCandidate;
  for (const candidate of DEFAULT_BINARY_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return process.platform === "win32" ? "agy.exe" : "agy";
}

export function defaultAcpHomeDir(agentDir?: string): string {
  const resolvedAgentDir = agentDir || getAgentDir();
  return join(resolvedAgentDir, "antigravity-home");
}

function defaults(agentDir?: string): AcpSettings {
  return {
    enabled: true,
    binaryPath: defaultAcpBinaryPath(agentDir),
    homeDir: defaultAcpHomeDir(agentDir),
    permissionPolicy: "ask",
    sandbox: false,
    defaultModel: "",
    apiKey: "",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPermissionPolicy(value: unknown): value is AcpPermissionPolicy {
  return value === "ask" || value === "accept-edits" || value === "bypass";
}

function normalizeSettings(raw: unknown, agentDir?: string): AcpSettings {
  const base = defaults(agentDir);
  if (!isRecord(raw)) return base;
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : base.enabled,
    binaryPath: typeof raw.binaryPath === "string" && raw.binaryPath.trim() ? raw.binaryPath.trim() : base.binaryPath,
    homeDir: typeof raw.homeDir === "string" && raw.homeDir.trim() ? resolve(raw.homeDir.trim()) : base.homeDir,
    permissionPolicy: isPermissionPolicy(raw.permissionPolicy) ? raw.permissionPolicy : base.permissionPolicy,
    sandbox: typeof raw.sandbox === "boolean" ? raw.sandbox : base.sandbox,
    defaultModel: typeof raw.defaultModel === "string" ? raw.defaultModel.trim().slice(0, 160) : base.defaultModel,
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey.trim().slice(0, 512) : base.apiKey,
  };
}

function resolveAgentDir(options: AcpSettingsStorageOptions = {}): string {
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
    if (!st.isFile() || st.isSymbolicLink()) throw new Error("acp-settings.json 必须是普通文件");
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

export function toPublicAcpSettings(settings: AcpSettings): PublicAcpSettings {
  const { apiKey, ...rest } = settings;
  return {
    ...rest,
    hasApiKey: Boolean(apiKey),
  };
}

export async function readAcpSettings(options: AcpSettingsStorageOptions = {}): Promise<AcpSettings> {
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

export interface AcpSettingsPatch {
  enabled?: boolean;
  binaryPath?: string;
  homeDir?: string;
  permissionPolicy?: AcpPermissionPolicy;
  sandbox?: boolean;
  defaultModel?: string;
  apiKey?: string;
  clearApiKey?: boolean;
}

export async function saveAcpSettings(
  patch: AcpSettingsPatch,
  options: AcpSettingsStorageOptions = {},
): Promise<PublicAcpSettings> {
  if (patch.permissionPolicy !== undefined && !isPermissionPolicy(patch.permissionPolicy)) {
    throw new Error("permissionPolicy 无效，可选值：ask | accept-edits | bypass");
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
    const next: AcpSettings = {
      ...current,
      ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
      ...(typeof patch.binaryPath === "string" && patch.binaryPath.trim() ? { binaryPath: patch.binaryPath.trim() } : {}),
      ...(typeof patch.homeDir === "string" && patch.homeDir.trim() ? { homeDir: resolve(patch.homeDir.trim()) } : {}),
      ...(isPermissionPolicy(patch.permissionPolicy) ? { permissionPolicy: patch.permissionPolicy } : {}),
      ...(typeof patch.sandbox === "boolean" ? { sandbox: patch.sandbox } : {}),
      ...(typeof patch.defaultModel === "string" ? { defaultModel: patch.defaultModel.trim().slice(0, 160) } : {}),
      ...(patch.clearApiKey === true
        ? { apiKey: "" }
        : typeof patch.apiKey === "string" && patch.apiKey.trim()
          ? { apiKey: patch.apiKey.trim().slice(0, 512) }
          : {}),
    };
    await writePrivateText(agentDir, JSON.stringify(next, null, 2) + "\n");
    return toPublicAcpSettings(next);
  });
}

export function resolveAcpBinaryPath(settings: AcpSettings): string {
  const configured = settings.binaryPath?.trim();
  if (configured && (configured.includes("/") || configured.includes("\\"))) {
    try {
      if (existsSync(configured) && !lstatSync(configured).isDirectory()) return configured;
    } catch {
      // Fall through to default detection
    }
  }
  return defaultAcpBinaryPath();
}

export async function clearAcpHomeAuthFiles(homeDir: string): Promise<void> {
  const cliDir = join(homeDir, ".gemini", "antigravity-cli");
  for (const name of ["oauth_creds.json", "google_accounts.json", "auth.json", "credentials.json"]) {
    await rm(join(cliDir, name), { force: true }).catch(() => {});
  }
  // Ensure parent still exists
  await mkdir(dirname(cliDir), { recursive: true }).catch(() => {});
}
