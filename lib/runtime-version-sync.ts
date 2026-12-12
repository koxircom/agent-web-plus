"use client";

import { useEffect, useState } from "react";

export const RUNTIME_VERSION_CHANNEL_NAME = "awp-runtime-version-sync-v1";
export const RUNTIME_VERSION_STORAGE_KEY = "awp:runtime-version-sync:v1";
const MIN_CHECK_INTERVAL_MS = 1500;

export type RuntimeVersionSyncEventType = "version-observed" | "reload-requested";

export interface RuntimeVersionSyncEvent {
  type: RuntimeVersionSyncEventType;
  version: string;
  timestamp: number;
  senderId: string;
}

export interface RuntimeVersionSnapshot {
  serverVersion: string | null;
  reloadRequestedByPeer: boolean;
  dismissedVersion: string | null;
}

export interface RuntimeVersionState {
  currentVersion: string;
  serverVersion: string | null;
  mismatch: boolean;
  reloadRequestedByPeer: boolean;
  stale: boolean;
  dismissed: boolean;
}

/** Generate a tab-local identifier without requiring a secure context. */
export function createRuntimeSyncTabId(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // Fall back to timestamp + Math.random on HTTP LAN contexts.
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeVersion(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseRuntimeVersionSyncEvent(raw: unknown): RuntimeVersionSyncEvent | null {
  let candidate = raw;
  if (typeof raw === "string") {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!candidate || typeof candidate !== "object") return null;
  const obj = candidate as Record<string, unknown>;
  if (obj.type !== "version-observed" && obj.type !== "reload-requested") return null;
  const version = normalizeVersion(obj.version) ?? "";
  const timestamp = typeof obj.timestamp === "number" && Number.isFinite(obj.timestamp) ? obj.timestamp : 0;
  const senderId = typeof obj.senderId === "string" ? obj.senderId : "";
  if (!senderId) return null;
  if (obj.type === "version-observed" && !version) return null;
  return {
    type: obj.type,
    version,
    timestamp,
    senderId,
  };
}

export async function fetchRuntimeVersion(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const response = await fetchImpl("/api/runtime-version", {
      cache: "no-store",
      signal,
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as { version?: unknown } | null;
    return normalizeVersion(payload?.version);
  } catch {
    return null;
  }
}

export interface RuntimeVersionSyncDeps {
  senderId?: string;
  now?: () => number;
  fetchVersion?: (signal?: AbortSignal) => Promise<string | null>;
  createChannel?: (name: string) => {
    postMessage: (data: unknown) => void;
    close?: () => void;
    addEventListener?: (type: string, handler: (event: { data: unknown }) => void) => void;
    removeEventListener?: (type: string, handler: (event: { data: unknown }) => void) => void;
    onmessage?: ((event: { data: unknown }) => void) | null;
  } | null;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  addWindowListener?: (type: string, handler: (event: any) => void) => void;
  removeWindowListener?: (type: string, handler: (event: any) => void) => void;
  addDocumentListener?: (type: string, handler: (event: any) => void) => void;
  removeDocumentListener?: (type: string, handler: (event: any) => void) => void;
  isDocumentHidden?: () => boolean;
  reloadPage?: () => void;
}

export function createRuntimeVersionSyncManager(deps: RuntimeVersionSyncDeps = {}) {
  const senderId = deps.senderId ?? createRuntimeSyncTabId();
  const now = deps.now ?? (() => Date.now());
  const fetchVersion = deps.fetchVersion ?? ((signal?: AbortSignal) => fetchRuntimeVersion(fetch, signal));

  let snapshot: RuntimeVersionSnapshot = {
    serverVersion: null,
    reloadRequestedByPeer: false,
    dismissedVersion: null,
  };
  let lastCheckedAt = 0;
  let activeController: AbortController | null = null;
  let started = false;
  let stopListening: (() => void) | null = null;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const getSnapshot = (): RuntimeVersionSnapshot => snapshot;

  const getStorage = () => {
    if (deps.storage !== undefined) return deps.storage;
    if (typeof window === "undefined") return null;
    try {
      return window.localStorage ?? null;
    } catch {
      return null;
    }
  };

  const openChannel = () => {
    if (deps.createChannel) return deps.createChannel(RUNTIME_VERSION_CHANNEL_NAME);
    if (typeof BroadcastChannel !== "function") return null;
    try {
      return new BroadcastChannel(RUNTIME_VERSION_CHANNEL_NAME);
    } catch {
      return null;
    }
  };

  const broadcast = (type: RuntimeVersionSyncEventType, version: string) => {
    const payload: RuntimeVersionSyncEvent = {
      type,
      version,
      timestamp: now(),
      senderId,
    };
    const channel = openChannel();
    if (channel) {
      try {
        channel.postMessage(payload);
      } catch {
        // Ignore cross-tab channel failures.
      } finally {
        try {
          channel.close?.();
        } catch {
          // Ignore close failures.
        }
      }
    }
    const storage = getStorage();
    if (storage) {
      try {
        storage.setItem(RUNTIME_VERSION_STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // Ignore storage quota or private mode errors.
      }
    }
  };

  const observeServerVersion = (version: string | null | undefined, options: { broadcastIfChanged?: boolean; fromPeer?: boolean } = {}) => {
    const normalized = normalizeVersion(version);
    if (!normalized) return;
    const prevVersion = snapshot.serverVersion;
    const changed = prevVersion !== normalized;
    if (changed || (snapshot.dismissedVersion && snapshot.dismissedVersion !== normalized)) {
      snapshot = {
        ...snapshot,
        serverVersion: normalized,
        dismissedVersion: snapshot.dismissedVersion === normalized ? snapshot.dismissedVersion : null,
      };
      emit();
    }
    if (options.broadcastIfChanged && changed && !options.fromPeer) {
      broadcast("version-observed", normalized);
    }
  };

  const checkNow = async (options: { force?: boolean; currentVersion?: string | null } = {}): Promise<string | null> => {
    const isHidden = deps.isDocumentHidden
      ? deps.isDocumentHidden()
      : (typeof document !== "undefined" && document.visibilityState === "hidden");
    if (!options.force && isHidden) return snapshot.serverVersion;

    const currentTime = now();
    if (!options.force && lastCheckedAt > 0 && currentTime - lastCheckedAt < MIN_CHECK_INTERVAL_MS) {
      return snapshot.serverVersion;
    }
    lastCheckedAt = currentTime;

    activeController?.abort();
    const controller = typeof AbortController === "function" ? new AbortController() : undefined;
    activeController = controller ?? null;

    const fetched = await fetchVersion(controller?.signal);
    if (controller?.signal.aborted) return snapshot.serverVersion;
    if (fetched) {
      const current = normalizeVersion(options.currentVersion);
      const shouldBroadcast = Boolean(current && fetched !== current) || snapshot.serverVersion !== fetched;
      observeServerVersion(fetched, { broadcastIfChanged: shouldBroadcast });
    }
    return fetched;
  };

  const handlePeerEvent = (raw: unknown, currentVersion?: string | null) => {
    const event = parseRuntimeVersionSyncEvent(raw);
    if (!event || event.senderId === senderId) return;

    if (event.type === "version-observed" && event.version) {
      observeServerVersion(event.version, { fromPeer: true });
      const normalizedCurrent = normalizeVersion(currentVersion);
      if (!normalizedCurrent || event.version !== normalizedCurrent) {
        void checkNow({ force: true, currentVersion });
      }
      return;
    }

    if (event.type === "reload-requested") {
      if (event.version) {
        observeServerVersion(event.version, { fromPeer: true });
      }
      if (!snapshot.reloadRequestedByPeer) {
        snapshot = {
          ...snapshot,
          reloadRequestedByPeer: true,
        };
        emit();
      }
      void checkNow({ force: true, currentVersion });
    }
  };

  const start = (currentVersion?: string | null) => {
    if (started || typeof window === "undefined") return;
    started = true;

    const addWin = deps.addWindowListener ?? ((t, h) => window.addEventListener(t, h));
    const remWin = deps.removeWindowListener ?? ((t, h) => window.removeEventListener(t, h));
    const addDoc = deps.addDocumentListener ?? ((t, h) => (typeof document !== "undefined" ? document.addEventListener(t, h) : undefined));
    const remDoc = deps.removeDocumentListener ?? ((t, h) => (typeof document !== "undefined" ? document.removeEventListener(t, h) : undefined));

    const channel = openChannel();
    const onChannelMessage = (event: { data: unknown }) => {
      handlePeerEvent(event?.data, currentVersion);
    };
    if (channel) {
      if (typeof channel.addEventListener === "function") {
        channel.addEventListener("message", onChannelMessage);
      } else {
        channel.onmessage = onChannelMessage;
      }
    }

    const onStorage = (event: StorageEvent) => {
      if (event.key !== RUNTIME_VERSION_STORAGE_KEY || !event.newValue) return;
      handlePeerEvent(event.newValue, currentVersion);
    };
    const onFocus = () => {
      void checkNow({ currentVersion });
    };
    const onPageShow = (event: PageTransitionEvent) => {
      void checkNow({ force: Boolean(event?.persisted), currentVersion });
    };
    const onVisibilityChange = () => {
      const hidden = deps.isDocumentHidden
        ? deps.isDocumentHidden()
        : (typeof document !== "undefined" && document.visibilityState === "hidden");
      if (!hidden) {
        void checkNow({ currentVersion });
      }
    };

    addWin("storage", onStorage);
    addWin("focus", onFocus);
    addWin("pageshow", onPageShow);
    addDoc("visibilitychange", onVisibilityChange);

    stopListening = () => {
      started = false;
      activeController?.abort();
      activeController = null;
      remWin("storage", onStorage);
      remWin("focus", onFocus);
      remWin("pageshow", onPageShow);
      remDoc("visibilitychange", onVisibilityChange);
      if (channel) {
        try {
          channel.removeEventListener?.("message", onChannelMessage);
          if ("onmessage" in channel) channel.onmessage = null;
          channel.close?.();
        } catch {
          // Ignore close failures.
        }
      }
    };
  };

  const subscribe = (listener: () => void, currentVersion?: string | null) => {
    listeners.add(listener);
    if (listeners.size === 1) {
      start(currentVersion);
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        stopListening?.();
        stopListening = null;
      }
    };
  };

  const dismiss = (version?: string | null) => {
    const target = normalizeVersion(version) ?? snapshot.serverVersion;
    if (!target || snapshot.dismissedVersion === target) return;
    snapshot = {
      ...snapshot,
      dismissedVersion: target,
    };
    emit();
  };

  const hardReload = (currentVersion?: string | null, serverVersion?: string | null) => {
    const targetVersion = normalizeVersion(serverVersion) ?? snapshot.serverVersion ?? normalizeVersion(currentVersion) ?? "";
    broadcast("reload-requested", targetVersion);
    if (deps.reloadPage) {
      deps.reloadPage();
    } else if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  return {
    senderId,
    getSnapshot,
    subscribe,
    observeServerVersion,
    checkNow,
    handlePeerEvent,
    dismiss,
    hardReload,
  };
}

const defaultManager = createRuntimeVersionSyncManager();

export function deriveRuntimeVersionState(
  snapshot: RuntimeVersionSnapshot,
  currentVersion: string | undefined,
  initialServerVersion?: string | null,
): RuntimeVersionState {
  const normalizedCurrent = normalizeVersion(currentVersion) ?? "";
  const resolvedServer = snapshot.serverVersion ?? normalizeVersion(initialServerVersion);
  const mismatch = Boolean(normalizedCurrent && resolvedServer && normalizedCurrent !== resolvedServer);
  const dismissed = Boolean(
    resolvedServer && snapshot.dismissedVersion && snapshot.dismissedVersion === resolvedServer,
  );
  const stale = mismatch || (snapshot.reloadRequestedByPeer && Boolean(resolvedServer && resolvedServer !== normalizedCurrent));
  return {
    currentVersion: normalizedCurrent,
    serverVersion: resolvedServer,
    mismatch,
    reloadRequestedByPeer: snapshot.reloadRequestedByPeer,
    stale,
    dismissed,
  };
}

export function useRuntimeVersionSync(
  currentVersion: string | undefined = process.env.NEXT_PUBLIC_APP_VERSION,
  initialServerVersion: string | null = null,
) {
  const [snapshot, setSnapshot] = useState<RuntimeVersionSnapshot>(() => ({
    serverVersion: normalizeVersion(initialServerVersion),
    reloadRequestedByPeer: false,
    dismissedVersion: null,
  }));

  useEffect(() => {
    if (initialServerVersion) {
      defaultManager.observeServerVersion(initialServerVersion);
    }
    const sync = () => {
      setSnapshot(defaultManager.getSnapshot());
    };
    const unsubscribe = defaultManager.subscribe(sync, currentVersion);
    sync();
    if (!initialServerVersion && !defaultManager.getSnapshot().serverVersion) {
      void defaultManager.checkNow({ currentVersion });
    }
    return unsubscribe;
  }, [currentVersion, initialServerVersion]);

  const state = deriveRuntimeVersionState(snapshot, currentVersion, initialServerVersion);
  return {
    ...state,
    dismiss: () => defaultManager.dismiss(state.serverVersion),
    hardReload: () => defaultManager.hardReload(state.currentVersion, state.serverVersion),
    checkNow: (force = false) => defaultManager.checkNow({ force, currentVersion }),
  };
}
