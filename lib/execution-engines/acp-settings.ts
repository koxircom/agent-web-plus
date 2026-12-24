import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { existsSync, lstatSync } from "node:fs";
import { chmod, lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import agentStateMutex from "../agent-state-mutex.cjs";
import windowsPrivateConfigStore from "../windows-private-config-store.cjs";

export type AcpPermissionPolicy = "ask" | "accept-edits" | "bypass";

export interface AcpProfile {
  id: string;
  name: string;
  binaryPath: string;
  homeDir: string;
  permissionPolicy: AcpPermissionPolicy;
  sandbox: boolean;
  defaultModel: string;
  defaultCwd?: string;
  remote?: boolean;
}

export interface AcpSettings {
  enabled: boolean;
  activeProfileId?: string;
  profiles?: AcpProfile[];
  binaryPath: string;
  homeDir: string;
  permissionPolicy: AcpPermissionPolicy;
  sandbox: boolean;
  defaultModel: string;
  defaultCwd?: string;
  remote?: boolean;
  apiKey: string;
}

export interface PublicAcpSettings {
  enabled: boolean;
  activeProfileId?: string;
  profiles?: AcpProfile[];
  binaryPath: string;
  homeDir: string;
  permissionPolicy: AcpPermissionPolicy;
  sandbox: boolean;
  defaultModel: string;
  defaultCwd?: string;
  remote?: boolean;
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

function normalizeProfiles(raw: unknown, fallback: AcpSettings): AcpProfile[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AcpProfile[] = [];
  for (const item of raw.slice(0, 16)) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim().slice(0, 64) : "";
    const name = typeof item.name === "string" ? item.name.trim().slice(0, 80) : "";
    const binaryPath = typeof item.binaryPath === "string" && item.binaryPath.trim() ? item.binaryPath.trim() : "";
    const homeDir = typeof item.homeDir === "string" && item.homeDir.trim() ? resolve(item.homeDir.trim()) : "";
    if (!id || !name || !binaryPath || !homeDir || seen.has(id)) continue;
    seen.add(id);
    const defaultCwd = typeof item.defaultCwd === "string" && item.defaultCwd.trim() ? item.defaultCwd.trim().slice(0, 512) : undefined;
    const remote = typeof item.remote === "boolean" ? item.remote : undefined;
    out.push({
      id,
      name,
      binaryPath,
      homeDir,
      permissionPolicy: isPermissionPolicy(item.permissionPolicy) ? item.permissionPolicy : fallback.permissionPolicy,
      sandbox: typeof item.sandbox === "boolean" ? item.sandbox : fallback.sandbox,
      defaultModel: typeof item.defaultModel === "string" ? item.defaultModel.trim().slice(0, 160) : fallback.defaultModel,
      ...(defaultCwd ? { defaultCwd } : {}),
      ...(remote !== undefined ? { remote } : {}),
    });
  }
  return out;
}

function normalizeSettings(raw: unknown, agentDir?: string): AcpSettings {
  const base = defaults(agentDir);
  if (!isRecord(raw)) return base;
  const top: AcpSettings = {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : base.enabled,
    binaryPath: typeof raw.binaryPath === "string" && raw.binaryPath.trim() ? raw.binaryPath.trim() : base.binaryPath,
    homeDir: typeof raw.homeDir === "string" && raw.homeDir.trim() ? resolve(raw.homeDir.trim()) : base.homeDir,
    permissionPolicy: isPermissionPolicy(raw.permissionPolicy) ? raw.permissionPolicy : base.permissionPolicy,
    sandbox: typeof raw.sandbox === "boolean" ? raw.sandbox : base.sandbox,
    defaultModel: typeof raw.defaultModel === "string" ? raw.defaultModel.trim().slice(0, 160) : base.defaultModel,
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey.trim().slice(0, 512) : base.apiKey,
  };
  const profiles = normalizeProfiles(raw.profiles, top);
  if (profiles.length === 0) return top;
  const requestedId = typeof raw.activeProfileId === "string" ? raw.activeProfileId.trim() : "";
  const active = profiles.find((p) => p.id === requestedId) ?? profiles[0];
  return {
    ...top,
    activeProfileId: active.id,
    profiles,
    binaryPath: active.binaryPath,
    homeDir: active.homeDir,
    permissionPolicy: active.permissionPolicy,
    sandbox: active.sandbox,
    defaultModel: active.defaultModel,
    defaultCwd: active.defaultCwd,
    remote: active.remote,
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
  activeProfileId?: string;
  profiles?: AcpProfile[];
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
    const baseNext: AcpSettings = {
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

    const hasExplicitFieldEdit = (
      patch.binaryPath !== undefined
      || patch.homeDir !== undefined
      || patch.permissionPolicy !== undefined
      || patch.sandbox !== undefined
      || patch.defaultModel !== undefined
    );

    let nextProfiles = patch.profiles !== undefined
      ? normalizeProfiles(patch.profiles, baseNext)
      : (current.profiles ?? []).map((p) => ({ ...p }));

    if (patch.activeProfileId !== undefined) {
      const targetId = typeof patch.activeProfileId === "string" ? patch.activeProfileId.trim() : "";
      if (nextProfiles.length === 0) {
        throw new Error("当前未配置可切换的 Antigravity 环境");
      }
      const target = nextProfiles.find((p) => p.id === targetId);
      if (!target) {
        throw new Error(`未找到指定的 Antigravity 环境：${targetId}`);
      }
      if (hasExplicitFieldEdit && current.activeProfileId && current.activeProfileId !== target.id) {
        nextProfiles = nextProfiles.map((p) => p.id === current.activeProfileId ? {
          ...p,
          binaryPath: baseNext.binaryPath,
          homeDir: baseNext.homeDir,
          permissionPolicy: baseNext.permissionPolicy,
          sandbox: baseNext.sandbox,
          defaultModel: baseNext.defaultModel,
        } : p);
      }
      const next: AcpSettings = {
        ...baseNext,
        activeProfileId: target.id,
        profiles: nextProfiles,
        binaryPath: target.binaryPath,
        homeDir: target.homeDir,
        permissionPolicy: target.permissionPolicy,
        sandbox: target.sandbox,
        defaultModel: target.defaultModel,
        defaultCwd: target.defaultCwd,
        remote: target.remote,
      };
      await writePrivateText(agentDir, JSON.stringify(next, null, 2) + "\n");
      return toPublicAcpSettings(next);
    }

    let next: AcpSettings = baseNext;
    if (nextProfiles.length > 0) {
      const activeId = nextProfiles.some((p) => p.id === current.activeProfileId)
        ? (current.activeProfileId as string)
        : nextProfiles[0].id;
      if (hasExplicitFieldEdit) {
        nextProfiles = nextProfiles.map((p) => p.id === activeId ? {
          ...p,
          binaryPath: baseNext.binaryPath,
          homeDir: baseNext.homeDir,
          permissionPolicy: baseNext.permissionPolicy,
          sandbox: baseNext.sandbox,
          defaultModel: baseNext.defaultModel,
        } : p);
      }
      const active = nextProfiles.find((p) => p.id === activeId) ?? nextProfiles[0];
      next = {
        ...baseNext,
        activeProfileId: active.id,
        profiles: nextProfiles,
        binaryPath: active.binaryPath,
        homeDir: active.homeDir,
        permissionPolicy: active.permissionPolicy,
        sandbox: active.sandbox,
        defaultModel: active.defaultModel,
        defaultCwd: active.defaultCwd,
        remote: active.remote,
      };
    } else if (patch.profiles !== undefined) {
      const { activeProfileId: _dropId, profiles: _dropProfiles, ...stripped } = baseNext;
      next = stripped;
    }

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
