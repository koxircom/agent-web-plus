import type { SetStateAction } from "react";
import { getCachedWebUserCapabilities } from "./web-user-client";
import type { SettingsSection } from "./settings-navigation";
import type {
  SelectableModelOption,
  SelectableSkillOption,
  UsersPermissionsApiResponse,
} from "../components/account-permissions/types";

export const ACCOUNT_MODAL_CACHE_TTL_MS = 60_000;
export const ACCOUNT_MODAL_FRESH_SKIP_MS = 5_000;

interface ControllerState {
  accountModalOpen: boolean;
  accountListeners: Set<() => void>;
  settingsSection: SettingsSection | null;
  settingsListeners: Set<() => void>;
  cachedModalPayload: {
    userKey: string;
    data: UsersPermissionsApiResponse;
    ts: number;
  } | null;
  inFlightModalPromise: Promise<UsersPermissionsApiResponse | null> | null;
  cachedModelsByCwd: Map<string, { models: SelectableModelOption[]; ts: number }>;
  inFlightModelsByCwd: Map<string, Promise<SelectableModelOption[] | null>>;
  cachedSkillsByCwd: Map<string, { skills: SelectableSkillOption[]; ts: number }>;
}

declare global {
  var __piModalOpenControllerState: ControllerState | undefined;
}

function getState(): ControllerState {
  if (!globalThis.__piModalOpenControllerState) {
    globalThis.__piModalOpenControllerState = {
      accountModalOpen: false,
      accountListeners: new Set(),
      settingsSection: null,
      settingsListeners: new Set(),
      cachedModalPayload: null,
      inFlightModalPromise: null,
      cachedModelsByCwd: new Map(),
      inFlightModelsByCwd: new Map(),
      cachedSkillsByCwd: new Map(),
    };
  }
  return globalThis.__piModalOpenControllerState;
}

function notify(listeners: Set<() => void>): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // ignore subscriber failures
    }
  }
}

export function getAccountModalOpen(): boolean {
  return getState().accountModalOpen;
}

export function setAccountModalOpen(next: SetStateAction<boolean>): void {
  const state = getState();
  const resolved = typeof next === "function" ? next(state.accountModalOpen) : Boolean(next);
  if (state.accountModalOpen === resolved) return;
  state.accountModalOpen = resolved;
  notify(state.accountListeners);
}

export function subscribeAccountModalOpen(listener: () => void): () => void {
  const state = getState();
  state.accountListeners.add(listener);
  return () => {
    state.accountListeners.delete(listener);
  };
}

export function getSettingsSection(): SettingsSection | null {
  return getState().settingsSection;
}

export function setSettingsSection(next: SetStateAction<SettingsSection | null>): void {
  const state = getState();
  const resolved = typeof next === "function" ? next(state.settingsSection) : next;
  if (state.settingsSection === resolved) return;
  state.settingsSection = resolved;
  notify(state.settingsListeners);
}

export function subscribeSettingsSection(listener: () => void): () => void {
  const state = getState();
  state.settingsListeners.add(listener);
  return () => {
    state.settingsListeners.delete(listener);
  };
}

function currentCapabilitiesUserKey(): string {
  const caps = getCachedWebUserCapabilities();
  return caps.loaded ? (caps.currentUser?.id ?? "__anon__") : "__unknown__";
}

export function getCachedAccountModalEntry(): {
  data: UsersPermissionsApiResponse;
  ts: number;
  ageMs: number;
} | null {
  const entry = getState().cachedModalPayload;
  if (!entry) return null;
  const ageMs = Date.now() - entry.ts;
  if (ageMs >= ACCOUNT_MODAL_CACHE_TTL_MS) return null;
  const currentKey = currentCapabilitiesUserKey();
  if (currentKey !== "__unknown__" && entry.userKey !== currentKey) return null;
  return { data: entry.data, ts: entry.ts, ageMs };
}

export function getCachedAccountModalPayload(): UsersPermissionsApiResponse | null {
  return getCachedAccountModalEntry()?.data ?? null;
}

export function setCachedAccountModalPayload(data: UsersPermissionsApiResponse): void {
  getState().cachedModalPayload = {
    userKey: data.currentUser?.id ?? "__anon__",
    data,
    ts: Date.now(),
  };
}

export function invalidateAccountModalPayload(): void {
  const state = getState();
  state.cachedModalPayload = null;
  state.inFlightModalPromise = null;
}

export async function prefetchAccountModalPayload(options?: {
  force?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<UsersPermissionsApiResponse | null> {
  const force = options?.force === true;
  const state = getState();
  if (!force) {
    const cached = getCachedAccountModalEntry();
    if (cached && cached.ageMs < ACCOUNT_MODAL_FRESH_SKIP_MS) {
      return cached.data;
    }
    if (state.inFlightModalPromise) {
      return state.inFlightModalPromise;
    }
  }

  const activeFetch =
    options?.fetchImpl
    ?? (typeof window !== "undefined" && typeof window.fetch === "function"
      ? window.fetch.bind(window)
      : (typeof fetch === "function" ? fetch : null));
  if (!activeFetch) return null;

  const task = (async (): Promise<UsersPermissionsApiResponse | null> => {
    const res = await activeFetch("/api/web-users", { cache: "no-store" });
    const body = (await res.json().catch(() => null)) as
      | (UsersPermissionsApiResponse & { error?: string })
      | null;
    if (!res.ok || !body) {
      throw new Error(body?.error || "读取账号与权限数据失败");
    }
    setCachedAccountModalPayload(body);
    return body;
  })().finally(() => {
    if (state.inFlightModalPromise === task) {
      state.inFlightModalPromise = null;
    }
  });

  state.inFlightModalPromise = task;
  return task;
}

export function getCachedAccountModels(cwd: string | null | undefined): SelectableModelOption[] | null {
  if (!cwd) return null;
  const hit = getState().cachedModelsByCwd.get(cwd);
  if (!hit || Date.now() - hit.ts >= ACCOUNT_MODAL_CACHE_TTL_MS) return null;
  return hit.models;
}

export async function prefetchAccountModels(
  cwd: string | null | undefined,
  options?: { force?: boolean; fetchImpl?: typeof fetch },
): Promise<SelectableModelOption[] | null> {
  if (!cwd) return null;
  const force = options?.force === true;
  const state = getState();
  if (!force) {
    const hit = getCachedAccountModels(cwd);
    if (hit) return hit;
    const existing = state.inFlightModelsByCwd.get(cwd);
    if (existing) return existing;
  }

  const activeFetch =
    options?.fetchImpl
    ?? (typeof window !== "undefined" && typeof window.fetch === "function"
      ? window.fetch.bind(window)
      : (typeof fetch === "function" ? fetch : null));
  if (!activeFetch) return null;

  const task = (async (): Promise<SelectableModelOption[] | null> => {
    const res = await activeFetch(`/api/models?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as {
      modelList?: Array<{ id: string; name?: string; provider: string }>;
    } | null;
    if (!Array.isArray(json?.modelList)) return null;
    const mapped: SelectableModelOption[] = json.modelList.map((m) => ({
      key: `${m.provider}/${m.id}`,
      id: m.id,
      name: m.name || m.id,
      provider: m.provider,
    }));
    state.cachedModelsByCwd.set(cwd, { models: mapped, ts: Date.now() });
    return mapped;
  })().finally(() => {
    if (state.inFlightModelsByCwd.get(cwd) === task) {
      state.inFlightModelsByCwd.delete(cwd);
    }
  });

  state.inFlightModelsByCwd.set(cwd, task);
  return task;
}

export function getCachedAccountSkills(cwd: string | null | undefined): SelectableSkillOption[] | null {
  if (!cwd) return null;
  const hit = getState().cachedSkillsByCwd.get(cwd);
  if (!hit || Date.now() - hit.ts >= ACCOUNT_MODAL_CACHE_TTL_MS) return null;
  return hit.skills;
}

export function setCachedAccountSkills(cwd: string, skills: SelectableSkillOption[]): void {
  if (!cwd) return;
  getState().cachedSkillsByCwd.set(cwd, { skills, ts: Date.now() });
}

export function clearAccountModalCache(): void {
  const state = getState();
  state.cachedModalPayload = null;
  state.inFlightModalPromise = null;
  state.cachedModelsByCwd.clear();
  state.inFlightModelsByCwd.clear();
  state.cachedSkillsByCwd.clear();
}

export function resetModalOpenControllersForTests(): void {
  const state = getState();
  state.accountModalOpen = false;
  state.settingsSection = null;
  state.accountListeners.clear();
  state.settingsListeners.clear();
  clearAccountModalCache();
}
