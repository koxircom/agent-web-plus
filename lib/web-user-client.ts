import { invalidateSettingsPrefetch } from "./settings-tab-prefetch.ts";
import {
  DEFAULT_MEMBER_FEATURE_PERMISSIONS,
  FULL_ADMIN_FEATURE_PERMISSIONS,
  type WebUserFeaturePermissions,
  type WebUserPermissionKey,
} from "./web-permissions.ts";

export interface WebUserClientInfo {
  id: string;
  username: string;
  displayName: string;
  role: "admin" | "member";
  effectivePermissions?: {
    permissions?: Partial<WebUserFeaturePermissions>;
  };
}

export interface WebUserCapabilities {
  loaded: boolean;
  authEnabled: boolean;
  canManage: boolean;
  role: "admin" | "member";
  currentUser: WebUserClientInfo | null;
  permissions: WebUserFeaturePermissions;
}

const UNAUTH_FEATURE_PERMISSIONS: WebUserFeaturePermissions = {
  allowTerminal: false,
  allowFileWrite: false,
  allowGit: false,
  allowSkillsView: false,
  allowPersonalMemory: false,
  allowWriteTools: false,
};

const INITIAL_CAPABILITIES: WebUserCapabilities = {
  loaded: false,
  authEnabled: false,
  canManage: true,
  role: "admin",
  currentUser: null,
  permissions: { ...FULL_ADMIN_FEATURE_PERMISSIONS },
};

const FALLBACK_ADMIN_CAPABILITIES: WebUserCapabilities = {
  loaded: true,
  authEnabled: false,
  canManage: true,
  role: "admin",
  currentUser: null,
  permissions: { ...FULL_ADMIN_FEATURE_PERMISSIONS },
};

const UNAUTH_MEMBER_CAPABILITIES: WebUserCapabilities = {
  loaded: true,
  authEnabled: true,
  canManage: false,
  role: "member",
  currentUser: null,
  permissions: { ...UNAUTH_FEATURE_PERMISSIONS },
};

function resolveClientFeaturePermissions(
  canManage: boolean,
  currentUser: WebUserClientInfo | null,
): WebUserFeaturePermissions {
  if (canManage) {
    return { ...FULL_ADMIN_FEATURE_PERMISSIONS };
  }
  const raw = currentUser?.effectivePermissions?.permissions;
  const resolved: WebUserFeaturePermissions = { ...DEFAULT_MEMBER_FEATURE_PERMISSIONS };
  if (raw && typeof raw === "object") {
    for (const key of Object.keys(DEFAULT_MEMBER_FEATURE_PERMISSIONS) as WebUserPermissionKey[]) {
      if (typeof raw[key] === "boolean") {
        resolved[key] = raw[key];
      }
    }
  }
  return resolved;
}

export function canUseWebFeature(
  caps: WebUserCapabilities,
  key: WebUserPermissionKey,
): boolean {
  if (!caps.loaded) return true;
  if (caps.canManage) return true;
  return caps.permissions[key] === true;
}

interface WebUserClientStore {
  cachedCapabilities: WebUserCapabilities | null;
  inFlightPromise: Promise<WebUserCapabilities> | null;
  listeners: Set<(caps: WebUserCapabilities) => void>;
}

declare global {
  var __piWebUserClientStore: WebUserClientStore | undefined;
}

function getClientStore(): WebUserClientStore {
  if (!globalThis.__piWebUserClientStore) {
    globalThis.__piWebUserClientStore = {
      cachedCapabilities: null,
      inFlightPromise: null,
      listeners: new Set(),
    };
  }
  return globalThis.__piWebUserClientStore;
}

function notifyListeners(caps: WebUserCapabilities): void {
  for (const listener of getClientStore().listeners) {
    try {
      listener(caps);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getCachedWebUserCapabilities(): WebUserCapabilities {
  return getClientStore().cachedCapabilities ?? INITIAL_CAPABILITIES;
}

export function subscribeWebUserCapabilities(
  listener: (caps: WebUserCapabilities) => void,
): () => void {
  const { listeners } = getClientStore();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetWebUserCapabilitiesCache(): void {
  const store = getClientStore();
  store.cachedCapabilities = null;
  store.inFlightPromise = null;
  invalidateSettingsPrefetch();
}

export function normalizeWebUserCapabilitiesPayload(payload: unknown): WebUserCapabilities {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return FALLBACK_ADMIN_CAPABILITIES;
  }
  const data = payload as {
    authEnabled?: unknown;
    canManage?: unknown;
    currentUser?: WebUserClientInfo | null;
  };
  const authEnabled = data.authEnabled === true;
  const currentUser = data.currentUser && typeof data.currentUser === "object" ? data.currentUser : null;
  const canManage = !authEnabled
    ? true
    : data.canManage === true || currentUser?.role === "admin";
  return {
    loaded: true,
    authEnabled,
    canManage,
    role: canManage ? "admin" : "member",
    currentUser,
    permissions: resolveClientFeaturePermissions(canManage, currentUser),
  };
}

export function primeWebUserCapabilitiesSilent(payload: unknown): WebUserCapabilities {
  const caps = normalizeWebUserCapabilitiesPayload(payload);
  if (typeof window !== "undefined") {
    getClientStore().cachedCapabilities = caps;
  }
  return caps;
}

export function primeWebUserCapabilitiesFromResponse(payload: unknown): WebUserCapabilities {
  const caps = normalizeWebUserCapabilitiesPayload(payload);
  if (typeof window !== "undefined") {
    getClientStore().cachedCapabilities = caps;
    notifyListeners(caps);
  }
  return caps;
}

async function fetchCapabilities(fetchFn: typeof fetch): Promise<WebUserCapabilities> {
  try {
    const res = await fetchFn("/api/web-users?scope=self", { cache: "no-store" });
    if (!res) return FALLBACK_ADMIN_CAPABILITIES;
    if (res.status === 401) return UNAUTH_MEMBER_CAPABILITIES;
    if (!res.ok) return FALLBACK_ADMIN_CAPABILITIES;
    const payload = await res.json().catch(() => null);
    return normalizeWebUserCapabilitiesPayload(payload);
  } catch {
    return FALLBACK_ADMIN_CAPABILITIES;
  }
}

export async function resolveWebUserCapabilities(
  options?: boolean | { force?: boolean; fetchImpl?: typeof fetch },
): Promise<WebUserCapabilities> {
  const force = typeof options === "boolean" ? options : options?.force === true;
  const customFetch = typeof options === "object" ? options?.fetchImpl : undefined;
  const hasBrowserWindow = typeof window !== "undefined";

  const store = getClientStore();
  if (hasBrowserWindow && !force && store.cachedCapabilities) {
    return store.cachedCapabilities;
  }
  if (hasBrowserWindow && !force && store.inFlightPromise) {
    return store.inFlightPromise;
  }

  const activeFetch =
    customFetch ??
    (hasBrowserWindow && typeof window.fetch === "function"
      ? window.fetch.bind(window)
      : typeof fetch === "function"
        ? fetch
        : null);

  if (!activeFetch) {
    return FALLBACK_ADMIN_CAPABILITIES;
  }

  if (!hasBrowserWindow) {
    return fetchCapabilities(activeFetch);
  }

  const task = fetchCapabilities(activeFetch)
    .then((caps) => {
      store.cachedCapabilities = caps;
      notifyListeners(caps);
      return caps;
    })
    .finally(() => {
      if (store.inFlightPromise === task) {
        store.inFlightPromise = null;
      }
    });

  store.inFlightPromise = task;
  return task;
}

/**
 * Browser-safe role check for enhancement/cache engines.
 * In headless Node unit tests (no `window`), defaults to `false` so isolated
 * mock `fetchImpl` harnesses never receive unexpected `/api/web-users` probes.
 */
export async function isRestrictedMemberClient(): Promise<boolean> {
  if (typeof window === "undefined") {
    const cached = getCachedWebUserCapabilities();
    return cached.loaded && !cached.canManage;
  }
  const caps = await resolveWebUserCapabilities();
  return !caps.canManage;
}
