import type { TopPanelKind } from "./topbar-popover-geometry";
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isWindowsDrivePath } from "@/lib/cwd-os";
import type { useRouter } from "next/navigation";
import { withTabOpen, navigationEngine, type InitialNavigation } from "@/lib/initial-navigation";
import { persistDraftNow, recordEngineComposerOwner, rekeyDraft } from "@/lib/draft-store";
import { clearLastOpen, getLastOpenSession, workspaceKeyOf } from "@/lib/workspace-memory";
import { getTabOpen } from "@/lib/tab-session";
import { replaceSessionUrl, newSessionUrl } from "@/lib/session-navigation";
import { missingCwdFromBody } from "@/lib/missing-cwd";
import { getCodexRegisteredProjects, isCurrentCodexProjectCatalogGeneration } from "@/lib/project-groups";
import { classifySessionEngine } from "@/lib/execution-engine-capabilities";
import type { SidebarBootstrap } from "@/lib/sidebar-bootstrap";
import type { SessionInfo } from "@/lib/types";
import type { ChatInputHandle } from "../ChatInput";
import {
  buildNewSessionDraftKey,
  codexSessionConnectionId,
  connectionQuery,
  engineOfNewSessionDraftKey,
  parkedNewSessionDraftKey,
  resolveStartupCodexConnection,
  type CodexProjectCatalogState,
} from "./app-shell-helpers";

interface BootFastPath {
  codexAvailable: boolean;
  codexNativeMode: boolean;
  selectedConnectionId: string | null;
}

function resolveExecutionEngineBootFastPath(
  bootstrap: SidebarBootstrap | undefined,
  initialNavigation: InitialNavigation,
  initialConnectionHint: string | null,
): BootFastPath | null {
  const boot = bootstrap?.executionEngineBoot;
  if (!boot) return null;
  const codexNativeMode = boot.codexNativeMode !== false;
  if (codexNativeMode && !initialConnectionHint) {
    return { codexAvailable: boot.codexEnabled !== false, codexNativeMode: true, selectedConnectionId: null };
  }
  if (boot.defaultEngine !== "pi" && boot.defaultEngine !== "acp") return null;
  if (navigationEngine(initialNavigation) === "codex" || initialConnectionHint) return null;
  const selectedId = boot.selectedConnectionId;
  const selectedEnabled = boot.connections.some((c) => c.id === selectedId && c.enabled === true);
  const codexAvailable = boot.codexEnabled || selectedEnabled;
  if (initialNavigation.requestedCwd && !navigationEngine(initialNavigation) && codexAvailable) {
    return null;
  }
  return { codexAvailable, codexNativeMode: false, selectedConnectionId: selectedId };
}

export function useAppShellExecutionEngine(params: {
  bootstrap?: SidebarBootstrap;
  router: ReturnType<typeof useRouter>;
  initialNavigation: InitialNavigation;
  initialNavigationRef: React.MutableRefObject<InitialNavigation>;
  initialSessionId: string | null;
  initialSessionIdRef: React.MutableRefObject<string | null>;
  initialConnectionHintRef: React.MutableRefObject<string | null>;
  selectedSession: SessionInfo | null;
  selectedSessionIdRef: React.MutableRefObject<string | null>;
  selectedSessionCwdRef: React.MutableRefObject<string | null>;
  newSessionCwdRef: React.MutableRefObject<string | null>;
  activeCwd: string | null;
  activeCwdRef: React.MutableRefObject<string | null>;
  navigationIntentRef: React.MutableRefObject<number>;
  workspaceRestoreTokenRef: React.MutableRefObject<number>;
  sessionCatalog: SessionInfo[];
  activeNewSessionDraftKeyRef: React.MutableRefObject<string | null>;
  chatInputRef?: React.MutableRefObject<ChatInputHandle | null>;
  suppressCwdBumpRef: React.MutableRefObject<boolean>;
  advanceNavigationIntent: () => number;
  invalidateWorkspaceRestore: () => void;
  newSessionRef: React.MutableRefObject<(sessionId: string, requestedCwd: string, requestedEngine?: "pi" | "codex" | "acp") => void>;
  forgetRequestedCwd: (cwd: string, router: ReturnType<typeof useRouter>) => void;
  setSelectedSession: React.Dispatch<React.SetStateAction<SessionInfo | null>>;
  setNewSessionCwd: React.Dispatch<React.SetStateAction<string | null>>;
  setNewSessionDraftId: React.Dispatch<React.SetStateAction<string>>;
  setActiveCwd: React.Dispatch<React.SetStateAction<string | null>>;
  setSessionKey: React.Dispatch<React.SetStateAction<number>>;
  setSearchTarget: React.Dispatch<React.SetStateAction<{ sessionId: string; entryId: string; blockIndex?: number } | null>>;
  setBranchTree: React.Dispatch<React.SetStateAction<import("@/lib/types").SessionTreeNode[]>>;
  setBranchActiveLeafId: React.Dispatch<React.SetStateAction<string | null>>;
  setBranchSwitchLocked: React.Dispatch<React.SetStateAction<boolean>>;
  setInitialSessionRestored: React.Dispatch<React.SetStateAction<boolean>>;
  setActiveTopPanel: React.Dispatch<React.SetStateAction<TopPanelKind | null>>;
  setRefreshKey: React.Dispatch<React.SetStateAction<number>>;
  setInitialNavigation: React.Dispatch<React.SetStateAction<InitialNavigation>>;
}) {
  const {
    bootstrap,
    router,
    initialNavigation,
    initialNavigationRef,
    initialSessionId,
    initialSessionIdRef,
    initialConnectionHintRef,
    selectedSession,
    selectedSessionIdRef,
    selectedSessionCwdRef,
    newSessionCwdRef,
    activeCwd,
    activeCwdRef,
    navigationIntentRef,
    workspaceRestoreTokenRef,
    sessionCatalog,
    activeNewSessionDraftKeyRef,
    chatInputRef,
    suppressCwdBumpRef,
    advanceNavigationIntent,
    invalidateWorkspaceRestore,
    newSessionRef,
    forgetRequestedCwd,
    setSelectedSession,
    setNewSessionCwd,
    setNewSessionDraftId,
    setActiveCwd,
    setSessionKey,
    setSearchTarget,
    setBranchTree,
    setBranchActiveLeafId,
    setBranchSwitchLocked,
    setInitialSessionRestored,
    setActiveTopPanel,
    setRefreshKey,
    setInitialNavigation,
  } = params;

  const windowsDrivePathsAllowed = bootstrap?.shellBoot?.openInExplorer?.platform === "win32";
  const [initialCwdStatus, setInitialCwdStatus] = useState<"idle" | "validating" | "ready" | "error">(
    () => initialNavigation.requestedCwd ? "validating" : "idle",
  );
  const [initialCwdError, setInitialCwdError] = useState<string | null>(null);
  const [initialCwdRetryGeneration, setInitialCwdRetryGeneration] = useState(0);

  const [bootFastPath] = useState<BootFastPath | null>(() =>
    resolveExecutionEngineBootFastPath(bootstrap, initialNavigation, initialConnectionHintRef.current),
  );
  const bootFastPathRef = useRef<BootFastPath | null>(bootFastPath);
  const initialRequestedEngine = navigationEngine(initialNavigation);
  const initialBootEngine: "pi" | "codex" | "acp" = bootFastPath
    ? (initialRequestedEngine === "acp" || initialRequestedEngine === "pi" || (initialRequestedEngine === "codex" && bootFastPath.codexNativeMode)
        ? initialRequestedEngine
        : bootstrap?.executionEngineBoot?.defaultEngine === "acp"
          ? "acp"
          : bootstrap?.executionEngineBoot?.defaultEngine === "codex" && bootFastPath.codexNativeMode
            ? "codex"
            : "pi")
    : "pi";
  const [executionEngine, setExecutionEngine] = useState<"pi" | "codex" | "acp">(initialBootEngine);
  const [executionEngineReady, setExecutionEngineReady] = useState(() => Boolean(bootFastPath));
  const [codexNativeMode, setCodexNativeMode] = useState(() => bootFastPath?.codexNativeMode ?? (bootstrap?.executionEngineBoot?.codexNativeMode !== false));
  const codexNativeModeRef = useRef<boolean>(codexNativeMode);
  const [codexEnabled, setCodexEnabled] = useState(() => Boolean(bootFastPath?.codexAvailable ?? true));
  const [acpEnabled, setAcpEnabled] = useState(() => bootstrap?.executionEngineBoot?.acpEnabled ?? true);
  const [selectedCodexConnectionId, setSelectedCodexConnectionId] = useState<string | null>(
    () => bootFastPath?.selectedConnectionId ?? null,
  );
  const [connectionRestoreError, setConnectionRestoreError] = useState<string | null>(null);
  const selectedCodexConnectionIdRef = useRef<string | null>(bootFastPath?.selectedConnectionId ?? null);
  const activeExecutionEngine: "pi" | "codex" | "acp" = selectedSession
    ? (selectedSession.id.startsWith("codex:") ? "codex" : selectedSession.id.startsWith("acp:") ? "acp" : "pi")
    : executionEngine;
  const piExecutionReady = executionEngineReady && activeExecutionEngine === "pi";
  const executionEngineRef = useRef<"pi" | "codex" | "acp">(initialBootEngine);
  const codexCwdRef = useRef<string | null>(null);
  const codexProjectsRef = useRef<string[]>([]);
  const [codexProjectCatalog, setCodexProjectCatalog] = useState<CodexProjectCatalogState>({
    connectionId: null,
    generation: 0,
    status: "idle",
    projects: [],
  });
  const codexProjectCatalogGenerationRef = useRef(0);
  const initialCwdEngineRef = useRef<"pi" | "codex" | "acp" | null>(
    bootFastPath ? initialBootEngine : null,
  );
  useEffect(() => {
    const onAcpUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{
        enabled?: unknown;
        activeProfileId?: unknown;
        defaultCwd?: unknown;
        remote?: unknown;
        profileChanged?: unknown;
      }>).detail;
      if (typeof detail?.enabled === "boolean") setAcpEnabled(detail.enabled);
      const nextProfileId = typeof detail?.activeProfileId === "string" && detail.activeProfileId.trim() ? detail.activeProfileId.trim() : null;
      const nextDefaultCwd = typeof detail?.defaultCwd === "string" && detail.defaultCwd.trim() ? detail.defaultCwd.trim() : null;
      const nextRemote = detail?.remote === true;
      acpActiveProfileIdRef.current = nextProfileId;
      acpDefaultCwdRef.current = nextDefaultCwd;
      acpRemoteRef.current = nextRemote;
      if (detail?.profileChanged === true && executionEngineRef.current === "acp") {
        // Trigger clean per-profile cwd switch inside applyExecutionEngine.
        const saved = nextProfileId ? (lastAcpCwdByProfileRef.current[nextProfileId] ?? readStoredEngineCwd(`acp:${nextProfileId}`)) : null;
        const nextCwd = saved && (nextRemote || windowsDrivePathsAllowed || !isWindowsDrivePath(saved)) ? saved : nextDefaultCwd;
        activeCwdRef.current = nextCwd;
        applyExecutionEngineRef.current?.("acp", null, true, false);
      }
    };
    const onCodexNativeUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ enabled?: unknown; mode?: unknown }>).detail;
      if (typeof detail?.enabled === "boolean") setCodexEnabled(detail.enabled);
      if (detail?.mode === "native" || detail?.mode === "bridge") {
        const isNative = detail.mode === "native";
        codexNativeModeRef.current = isNative;
        setCodexNativeMode(isNative);
        if (isNative) {
          selectedCodexConnectionIdRef.current = null;
          setSelectedCodexConnectionId(null);
        }
      }
    };
    window.addEventListener("awp:acp-settings-updated", onAcpUpdated);
    window.addEventListener("awp:codex-native-settings-updated", onCodexNativeUpdated);
    return () => {
      window.removeEventListener("awp:acp-settings-updated", onAcpUpdated);
      window.removeEventListener("awp:codex-native-settings-updated", onCodexNativeUpdated);
    };
  }, []);
  const lastPiCwdRef = useRef<string | null>(null);
  const lastAcpCwdRef = useRef<string | null>(null);
  const lastAcpCwdByProfileRef = useRef<Record<string, string>>({});
  const acpActiveProfileIdRef = useRef<string | null>(null);
  const acpDefaultCwdRef = useRef<string | null>(null);
  const acpRemoteRef = useRef<boolean>(false);

  const readStoredEngineCwd = useCallback((key: string): string | null => {
    if (typeof window === "undefined") return null;
    try {
      const value = window.localStorage.getItem(`pi-web:last-engine-cwd:${key}`);
      return value && value.trim() ? value.trim() : null;
    } catch {
      return null;
    }
  }, []);

  const writeStoredEngineCwd = useCallback((key: string, cwd: string | null) => {
    if (typeof window === "undefined" || !cwd || !cwd.trim()) return;
    try {
      window.localStorage.setItem(`pi-web:last-engine-cwd:${key}`, cwd.trim());
    } catch {
      // Best-effort persistence.
    }
  }, []);

  useEffect(() => {
    if (activeExecutionEngine === "codex" && activeCwd && codexProjectsRef.current.includes(activeCwd)) codexCwdRef.current = activeCwd;
  }, [activeExecutionEngine, activeCwd]);
  const executionEngineSwitchRef = useRef(0);
  const executionEngineInitControllerRef = useRef<AbortController | null>(null);
  const beginCodexProjectCatalog = useCallback((connectionId: string | null) => {
    const generation = ++codexProjectCatalogGenerationRef.current;
    codexProjectsRef.current = [];
    setCodexProjectCatalog({ connectionId, generation, status: "loading", projects: [] });
    return generation;
  }, []);
  const finishCodexProjectCatalog = useCallback((
    connectionId: string | null,
    generation: number,
    succeeded: boolean,
    entries: readonly unknown[] = [],
  ) => {
    if (!isCurrentCodexProjectCatalogGeneration(generation, codexProjectCatalogGenerationRef.current)) return false;
    const projects = succeeded ? getCodexRegisteredProjects(entries) : [];
    codexProjectsRef.current = projects.map((project) => project.cwd);
    setCodexProjectCatalog({ connectionId, generation, status: succeeded ? "ready" : "failed", projects });
    return true;
  }, []);
  useEffect(() => {
    if (!activeCwd) return;
    const engine = executionEngineRef.current;
    const sid = selectedSessionIdRef.current ?? "";
    if (engine === "pi" && !sid.startsWith("codex:") && !sid.startsWith("acp:") && (windowsDrivePathsAllowed || !isWindowsDrivePath(activeCwd))) {
      lastPiCwdRef.current = activeCwd;
      writeStoredEngineCwd("pi", activeCwd);
    } else if (engine === "acp" && !sid.startsWith("codex:")) {
      const profileId = acpActiveProfileIdRef.current;
      const validForProfile = acpRemoteRef.current || windowsDrivePathsAllowed || !isWindowsDrivePath(activeCwd);
      if (validForProfile) {
        lastAcpCwdRef.current = activeCwd;
        writeStoredEngineCwd("acp", activeCwd);
        if (profileId) {
          lastAcpCwdByProfileRef.current[profileId] = activeCwd;
          writeStoredEngineCwd(`acp:${profileId}`, activeCwd);
        }
      }
    }
  }, [activeCwd, selectedSession?.id, writeStoredEngineCwd]);
  useEffect(() => {
    if (
      executionEngineRef.current === "codex"
      && selectedSession?.id
      && !selectedSession.id.startsWith("codex:")
      && selectedSession.cwd
    ) {
      lastPiCwdRef.current = selectedSession.cwd;
    }
  }, [selectedSession?.cwd, selectedSession?.id]);

  const handleRetryInitialCwd = useCallback(() => {
    if (initialCwdStatus !== "error") return;
    const requestedCwd = initialNavigation.requestedCwd;
    if (!requestedCwd || !executionEngineReady) return;
    if (selectedSessionIdRef.current || selectedSession) return;
    if (newSessionCwdRef.current !== null && newSessionCwdRef.current !== requestedCwd) return;
    const engine = executionEngineRef.current;
    if (initialCwdEngineRef.current !== engine) return;

    setInitialCwdRetryGeneration((prev) => prev + 1);
  }, [executionEngineReady, initialCwdStatus, initialNavigation.requestedCwd, selectedSession]);

  useEffect(() => {
    if (initialCwdStatus !== "error") return;
    const retryOnResume = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      handleRetryInitialCwd();
    };
    window.addEventListener("online", retryOnResume);
    document.addEventListener("visibilitychange", retryOnResume);
    return () => {
      window.removeEventListener("online", retryOnResume);
      document.removeEventListener("visibilitychange", retryOnResume);
    };
  }, [handleRetryInitialCwd, initialCwdStatus]);

  useEffect(() => {
    const requestedCwd = initialNavigation.requestedCwd;
    if (!requestedCwd || !executionEngineReady) return;
    if (selectedSessionIdRef.current || selectedSession) return;
    if (newSessionCwdRef.current !== null && newSessionCwdRef.current !== requestedCwd) return;
    // A late validation must not replace a newer project, Agent or session.
    const intent = navigationIntentRef.current;
    const engine = executionEngineRef.current;
    if (initialCwdEngineRef.current !== engine) return;

    const controller = new AbortController();
    setInitialCwdStatus("validating");
    setInitialCwdError(null);
    let missing = false;

    void fetch("/api/cwd/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: requestedCwd, engine, ...(engine === "codex" && selectedCodexConnectionId && selectedCodexConnectionId !== "legacy" ? { connectionId: selectedCodexConnectionId } : {}) }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({})) as { cwd?: string; error?: string };
        if (!response.ok || !data.cwd) {
          missing = missingCwdFromBody(data) !== null;
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }

        if (
          controller.signal.aborted
          || navigationIntentRef.current !== intent
          || executionEngineRef.current !== engine
          || initialNavigation.requestedCwd !== requestedCwd
          || selectedSessionIdRef.current !== null
          || selectedSession !== null
        ) {
          return;
        }

        // The sidebar will notify us when it adopts this cwd. Avoid remounting
        // the just-created empty chat during that initial synchronization.
        suppressCwdBumpRef.current = true;
        const draftId = `initial:${requestedCwd}`;
        setNewSessionDraftId(draftId);
        activeNewSessionDraftKeyRef.current = buildNewSessionDraftKey(draftId, engine);
        setNewSessionCwd(data.cwd);
        setInitialCwdStatus("ready");
        replaceSessionUrl(newSessionUrl(data.cwd, engine) + (engine === "codex" ? connectionQuery(selectedCodexConnectionIdRef.current) : ""));
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted
          || navigationIntentRef.current !== intent
          || executionEngineRef.current !== engine
          || initialNavigation.requestedCwd !== requestedCwd
          || selectedSessionIdRef.current !== null
          || selectedSession !== null
        ) {
          return;
        }
        if (missing) forgetRequestedCwd(requestedCwd, router);
        setInitialCwdError(error instanceof Error ? error.message : String(error));
        setInitialCwdStatus("error");
      });

    return () => controller.abort();
  }, [executionEngineReady, initialCwdRetryGeneration, initialNavigation, selectedSession, selectedCodexConnectionId]);

  const applyExecutionEngineRef = useRef<((engine: "pi" | "codex" | "acp", codexCwd: string | null, resetSession: boolean, capturePiCwd?: boolean) => void) | null>(null);
  const applyExecutionEngine = useCallback((
    engine: "pi" | "codex" | "acp",
    codexCwd: string | null,
    resetSession: boolean,
    capturePiCwd = true,
  ) => {
    const previousEngine = executionEngineRef.current;
    const currentCwd = activeCwdRef.current ?? selectedSessionCwdRef.current ?? newSessionCwdRef.current ?? null;
    if (capturePiCwd && currentCwd) {
      const currentSid = selectedSessionIdRef.current ?? "";
      if (previousEngine === "pi" && !currentSid.startsWith("codex:") && !currentSid.startsWith("acp:") && (windowsDrivePathsAllowed || !isWindowsDrivePath(currentCwd))) {
        lastPiCwdRef.current = currentCwd;
        writeStoredEngineCwd("pi", currentCwd);
      } else if (previousEngine === "acp" && !currentSid.startsWith("codex:") && (acpRemoteRef.current || windowsDrivePathsAllowed || !isWindowsDrivePath(currentCwd))) {
        lastAcpCwdRef.current = currentCwd;
        writeStoredEngineCwd("acp", currentCwd);
        if (acpActiveProfileIdRef.current) {
          lastAcpCwdByProfileRef.current[acpActiveProfileIdRef.current] = currentCwd;
          writeStoredEngineCwd(`acp:${acpActiveProfileIdRef.current}`, currentCwd);
        }
      }
    }

    executionEngineRef.current = engine;
    setExecutionEngine(engine);
    setExecutionEngineReady(true);
    const effectiveCodexCwd = codexNativeModeRef.current
      ? (lastPiCwdRef.current ?? (currentCwd && (windowsDrivePathsAllowed || !isWindowsDrivePath(currentCwd)) ? currentCwd : null) ?? codexCwd)
      : (codexProjectsRef.current.includes(activeCwdRef.current || "") ? activeCwdRef.current : codexCwd);
    if (engine === "codex") codexCwdRef.current = effectiveCodexCwd;

    let cwd: string | null = null;
    if (engine === "codex") {
      cwd = effectiveCodexCwd;
    } else if (engine === "pi") {
      const candidate = previousEngine === "pi"
        ? (currentCwd ?? lastPiCwdRef.current ?? readStoredEngineCwd("pi"))
        : (lastPiCwdRef.current ?? readStoredEngineCwd("pi"));
      cwd = candidate && (windowsDrivePathsAllowed || !isWindowsDrivePath(candidate)) ? candidate : null;
      if (cwd) lastPiCwdRef.current = cwd;
    } else {
      const profileId = acpActiveProfileIdRef.current;
      const profileSaved = profileId ? (lastAcpCwdByProfileRef.current[profileId] ?? readStoredEngineCwd(`acp:${profileId}`)) : null;
      const genericSaved = lastAcpCwdRef.current ?? readStoredEngineCwd("acp");
      const candidate = previousEngine === "acp"
        ? (currentCwd ?? profileSaved ?? acpDefaultCwdRef.current ?? genericSaved)
        : (profileSaved ?? acpDefaultCwdRef.current ?? genericSaved);
      const valid = candidate && (acpRemoteRef.current || windowsDrivePathsAllowed || !isWindowsDrivePath(candidate));
      cwd = valid ? candidate : (acpDefaultCwdRef.current ?? null);
      if (cwd) {
        lastAcpCwdRef.current = cwd;
        if (profileId) lastAcpCwdByProfileRef.current[profileId] = cwd;
      }
    }
    if (!resetSession) return;

    // Persist and isolate the outgoing engine's composer draft before switching,
    // so switching engines never leaks or shares drafts across engines, while
    // leaving the outgoing engine's content intact for returning or copying.
    try {
      chatInputRef?.current?.persistDraftNow?.();
    } catch {
      // Best-effort flush only.
    }
    const outgoingSessionId = selectedSessionIdRef.current;
    if (outgoingSessionId) {
      recordEngineComposerOwner(previousEngine, outgoingSessionId);
    }
    const outgoingDraftKey = activeNewSessionDraftKeyRef.current;
    if (outgoingDraftKey) {
      const outgoingEngine = engineOfNewSessionDraftKey(outgoingDraftKey) ?? previousEngine;
      const parkedKey = parkedNewSessionDraftKey(activeCwdRef.current ?? "", outgoingEngine);
      rekeyDraft(outgoingDraftKey, parkedKey);
      persistDraftNow(parkedKey);
      activeNewSessionDraftKeyRef.current = null;
    }

    if (cwd) {
      const draftId = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      newSessionRef.current(draftId, cwd, engine);
    } else {
      advanceNavigationIntent();
      invalidateWorkspaceRestore();
      activeNewSessionDraftKeyRef.current = null;
      setSelectedSession(null);
      setNewSessionCwd(null);
      setActiveCwd(null);
      setSessionKey((key) => key + 1);
      setSearchTarget(null);
      setBranchTree([]);
      setBranchActiveLeafId(null);
      setBranchSwitchLocked(false);
      setInitialSessionRestored(true);
      setActiveTopPanel(null);
      replaceSessionUrl(`?engine=${engine}` + (engine === "codex" ? connectionQuery(selectedCodexConnectionIdRef.current) : ""));
    }
    setRefreshKey((key) => key + 1);
  }, [advanceNavigationIntent, invalidateWorkspaceRestore, newSessionRef, readStoredEngineCwd, writeStoredEngineCwd]);
  applyExecutionEngineRef.current = applyExecutionEngine;

  useEffect(() => {
    const handleExecutionEngineChange = (event: Event) => {
      const detail = (event as CustomEvent<{ engine?: unknown; cwd?: unknown; projects?: unknown[]; codexEnabled?: boolean; connectionId?: unknown }>).detail;
      const engine = detail?.engine;
      if (engine !== "pi" && engine !== "codex" && engine !== "acp") return;
      if (typeof detail.connectionId === "string" || detail.connectionId === null) {
        selectedCodexConnectionIdRef.current = detail.connectionId;
        setSelectedCodexConnectionId(detail.connectionId);
      }
      if (typeof detail.codexEnabled === "boolean") setCodexEnabled(detail.codexEnabled);
      if (engine === "codex" && !codexNativeModeRef.current) {
        const connectionId = typeof detail.connectionId === "string" || detail.connectionId === null
          ? detail.connectionId : selectedCodexConnectionIdRef.current;
        const catalogGeneration = beginCodexProjectCatalog(connectionId);
        finishCodexProjectCatalog(connectionId, catalogGeneration, Array.isArray(detail.projects), detail.projects ?? []);
      }
      executionEngineInitControllerRef.current?.abort();
      executionEngineInitControllerRef.current = null;
      executionEngineSwitchRef.current += 1;
      const cwd = engine === "codex" && typeof detail?.cwd === "string" && detail.cwd
        ? detail.cwd
        : null;
      applyExecutionEngine(engine, cwd, true);
    };

    window.addEventListener("pi-web:execution-engine-changed", handleExecutionEngineChange);
    return () => window.removeEventListener("pi-web:execution-engine-changed", handleExecutionEngineChange);
  }, [applyExecutionEngine, beginCodexProjectCatalog, finishCodexProjectCatalog]);

  useEffect(() => {
    const handleConnectionChange = (event: Event) => {
      const detail = (event as CustomEvent<{ connectionId?: unknown; legacyEnabled?: unknown }>).detail;
      const nextId = typeof detail?.connectionId === "string" ? detail.connectionId : null;
      selectedCodexConnectionIdRef.current = nextId;
      setSelectedCodexConnectionId(nextId);
      setCodexEnabled(nextId && nextId !== "legacy" ? true : detail?.legacyEnabled === true);
      const shouldSwitchActiveCodex = executionEngineRef.current === "codex";

      executionEngineInitControllerRef.current?.abort();
      const controller = new AbortController();
      executionEngineInitControllerRef.current = controller;
      const generation = ++executionEngineSwitchRef.current;
      const catalogGeneration = beginCodexProjectCatalog(nextId);
      window.dispatchEvent(new CustomEvent("pi-web:codex-connection-status", {
        detail: { connectionId: nextId, state: "checking" },
      }));
      void fetch("/api/execution-engines/check?catalog=0" + connectionQuery(nextId), {
        method: "POST", cache: "no-store", signal: controller.signal,
      }).then(async (response) => {
        const result = await response.json().catch(() => null) as { connected?: unknown; projects?: unknown[]; error?: unknown } | null;
        if (controller.signal.aborted || generation !== executionEngineSwitchRef.current) return;
        const sourceProjects = response.ok && result?.connected === true && Array.isArray(result.projects) ? result.projects : [];
        const projects = getCodexRegisteredProjects(sourceProjects);
        const catalogReady = response.ok && result?.connected === true && Array.isArray(result.projects);
        finishCodexProjectCatalog(nextId, catalogGeneration, catalogReady, sourceProjects);
        const cwd = projects.some((project) => project.cwd === (activeCwdRef.current || ""))
          ? activeCwdRef.current : projects[0]?.cwd ?? null;
        const connected = catalogReady && Boolean(cwd);
        window.dispatchEvent(new CustomEvent("pi-web:codex-connection-status", {
          detail: {
            connectionId: nextId,
            state: connected ? "connected" : "failed",
            error: connected ? undefined : typeof result?.error === "string" ? result.error : "执行端未提供可用工作区",
          },
        }));
        if (shouldSwitchActiveCodex) applyExecutionEngine("codex", connected ? cwd : null, true, false);
      }).catch((error: unknown) => {
        if (controller.signal.aborted || generation !== executionEngineSwitchRef.current) return;
        finishCodexProjectCatalog(nextId, catalogGeneration, false);
        window.dispatchEvent(new CustomEvent("pi-web:codex-connection-status", {
          detail: { connectionId: nextId, state: "failed", error: error instanceof Error ? error.message : "连接检测失败" },
        }));
        if (shouldSwitchActiveCodex) applyExecutionEngine("codex", null, true, false);
      });
    };
    window.addEventListener("pi-web:codex-connection-changed", handleConnectionChange);
    return () => window.removeEventListener("pi-web:codex-connection-changed", handleConnectionChange);
  }, [applyExecutionEngine, beginCodexProjectCatalog, finishCodexProjectCatalog]);

  useEffect(() => {
    const controller = new AbortController();
    const generation = ++executionEngineSwitchRef.current;
    const navigationIntent = navigationIntentRef.current;
    executionEngineInitControllerRef.current = controller;
    let savedEngine: "pi" | "codex" | "acp" | null = null;
    let codexCatalogGeneration: number | null = null;
    let codexCatalogConnectionId: string | null = null;
    const shouldResetForStartup = () => (
      !initialSessionIdRef.current && !initialNavigationRef.current.requestedCwd && navigationIntentRef.current === navigationIntent
    );

    if (
      typeof bootFastPathRef !== "undefined"
      && bootFastPathRef.current
      && (bootFastPathRef.current.codexNativeMode || navigationEngine(withTabOpen(initialNavigationRef.current, getTabOpen())) !== "codex")
    ) {
      const navEng = navigationEngine(withTabOpen(initialNavigationRef.current, getTabOpen()));
      const defaultEng = bootstrap?.executionEngineBoot?.defaultEngine ?? "pi";
      const bootEng: "pi" | "codex" | "acp" = navEng === "acp" || navEng === "pi" || (navEng === "codex" && bootFastPathRef.current.codexNativeMode)
        ? navEng
        : defaultEng === "acp"
          ? "acp"
          : defaultEng === "codex" && bootFastPathRef.current.codexNativeMode
            ? "codex"
            : "pi";
      const engineChangedOnBoot = bootEng !== executionEngineRef.current;
      initialCwdEngineRef.current = bootEng;
      applyExecutionEngine(bootEng, null, false);
      if (engineChangedOnBoot && initialNavigationRef.current.requestedCwd) {
        setInitialCwdRetryGeneration((prev) => prev + 1);
      }
      return;
    }

    void (async () => {
      try {
        const [response, connectionsResponse, acpResponse] = await Promise.all([
          fetch("/api/execution-engines", { cache: "no-store", signal: controller.signal }),
          fetch("/api/execution-engines/connections", { cache: "no-store", signal: controller.signal }),
          fetch("/api/execution-engines/acp", { cache: "no-store", signal: controller.signal }).catch(() => null),
        ]);
        const acpPayload = acpResponse?.ok ? await acpResponse.json().catch(() => null) as { settings?: { enabled?: unknown } } | null : null;
        if (typeof acpPayload?.settings?.enabled === "boolean") setAcpEnabled(acpPayload.settings.enabled);
        const settings = await response.json() as {
          defaultEngine?: unknown;
          codex?: { enabled?: unknown };
          codexNative?: { enabled?: unknown; mode?: unknown };
        };
        if (!response.ok || (settings.defaultEngine !== "pi" && settings.defaultEngine !== "codex" && settings.defaultEngine !== "acp")) return;
        const isNativeCodex = settings.codexNative?.mode !== "bridge" && !initialConnectionHintRef.current;
        codexNativeModeRef.current = isNativeCodex;
        setCodexNativeMode(isNativeCodex);
        const navigation = withTabOpen(initialNavigationRef.current, getTabOpen());
        savedEngine = navigationEngine(navigation) ?? (initialConnectionHintRef.current ? "codex" : settings.defaultEngine);
        if (isNativeCodex) {
          selectedCodexConnectionIdRef.current = null;
          setSelectedCodexConnectionId(null);
          setCodexEnabled(settings.codexNative?.enabled !== false);
          initialCwdEngineRef.current ??= savedEngine;
          applyExecutionEngine(savedEngine, null, false);
          return;
        }
        const connectionsData = await connectionsResponse.json().catch(() => null) as { registry?: { selectedConnectionId?: unknown; connections?: Array<{ id?: unknown; enabled?: unknown }> } } | null;
        const selectedId = connectionsData?.registry?.selectedConnectionId;
        if (!connectionsResponse.ok || (selectedId !== null && typeof selectedId !== "string") || !Array.isArray(connectionsData?.registry?.connections)) {
          if (savedEngine === "pi" || savedEngine === "acp") {
            initialCwdEngineRef.current ??= savedEngine;
            setCodexEnabled(settings.codex?.enabled === true);
            applyExecutionEngine(savedEngine, null, false);
            return;
          }
          throw new Error("无法确认 Codex 连接选择");
        }
        const resolvedConnection = savedEngine === "codex"
          ? resolveStartupCodexConnection(navigation.sessionId, initialConnectionHintRef.current, typeof selectedId === "string" ? selectedId : null, connectionsData.registry.connections)
          : {connectionId:typeof selectedId === "string" ? selectedId : null,error:null};
        if (controller.signal.aborted || generation !== executionEngineSwitchRef.current) return;
        if (resolvedConnection.error) {
          setConnectionRestoreError(resolvedConnection.error);
          setExecutionEngineReady(false);
          return;
        }
        setConnectionRestoreError(null);
        const selectedConnectionId = resolvedConnection.connectionId;
        selectedCodexConnectionIdRef.current = selectedConnectionId;
        setSelectedCodexConnectionId(selectedConnectionId);
        if (savedEngine === "codex") {
          codexCatalogConnectionId = selectedConnectionId;
          codexCatalogGeneration = beginCodexProjectCatalog(selectedConnectionId);
        }
        const selectedConnectionEnabled = connectionsData.registry.connections.some((connection) => connection.id === selectedConnectionId && connection.enabled === true);
        const codexAvailable = settings.codex?.enabled === true || selectedConnectionEnabled;
        setCodexEnabled(codexAvailable);
        if (controller.signal.aborted || generation !== executionEngineSwitchRef.current) return;

        // Migrate a legacy cwd-only link only when its default host rejects
        // the directory and the other configured host positively validates it.
        // Identical paths on both hosts keep the default; paths alone are not
        // engine identities. New links and matching tab memory skip this probe.
        if (navigation.requestedCwd && !navigationEngine(navigation) && codexAvailable) {
          const validateHost = (engine: "pi" | "codex" | "acp") => fetch("/api/cwd/validate", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd: navigation.requestedCwd, engine, ...(engine === "codex" && selectedConnectionId && selectedConnectionId !== "legacy" ? { connectionId: selectedConnectionId } : {}) }), signal: controller.signal,
          });
          const preferred = await validateHost(savedEngine).catch(() => null);
          if (preferred?.status === 400) {
            const other = savedEngine === "pi" ? "codex" : "pi";
            if ((await validateHost(other).catch(() => null))?.ok) savedEngine = other;
          }
          if (controller.signal.aborted || generation !== executionEngineSwitchRef.current) return;
        }
        initialCwdEngineRef.current ??= savedEngine;

        // Pi / Antigravity defaults never probe the optional Codex Bridge.
        if (savedEngine === "pi" || savedEngine === "acp") {
          applyExecutionEngine(savedEngine, null, false);
          return;
        }

        // Confirm the engine before probing so the sidebar drops any bootstrap
        // or local catalogue rows belonging to the other engine immediately.
        applyExecutionEngine("codex", null, false, false);
        if (!codexAvailable) {
          if (codexCatalogGeneration !== null) finishCodexProjectCatalog(codexCatalogConnectionId, codexCatalogGeneration, false);
          applyExecutionEngine("codex", null, shouldResetForStartup(), false);
          return;
        }

        const checkResponse = await fetch("/api/execution-engines/check?catalog=0" + connectionQuery(selectedConnectionId), {
          method: "POST",
          cache: "no-store",
          signal: controller.signal,
        });
        const result = await checkResponse.json() as {
          connected?: unknown;
          projects?: unknown[];
        };
        if (controller.signal.aborted || generation !== executionEngineSwitchRef.current) return;
        const projects = getCodexRegisteredProjects(result.projects ?? []);
        const catalogReady = checkResponse.ok && result.connected === true && Array.isArray(result.projects);
        if (codexCatalogGeneration !== null) {
          finishCodexProjectCatalog(codexCatalogConnectionId, codexCatalogGeneration, catalogReady, result.projects ?? []);
        }
        const firstProjectCwd = projects.some((project) => project.cwd === (initialNavigation.requestedCwd || ""))
          ? initialNavigation.requestedCwd : projects[0]?.cwd;
        const cwd = checkResponse.ok && result.connected === true
          && typeof firstProjectCwd === "string" && firstProjectCwd
          ? firstProjectCwd
          : null;
        // Preserve an explicitly requested/restored session and any navigation
        // the user made while the saved engine and remote project were loading.
        applyExecutionEngine("codex", cwd, shouldResetForStartup());
      } catch {
        // Keep Codex as the default after a failed Bridge check, and never fall
        // back to a Pi/local cwd for a Codex draft.
        if (!controller.signal.aborted && generation === executionEngineSwitchRef.current && savedEngine === "codex") {
          if (codexCatalogGeneration !== null) finishCodexProjectCatalog(codexCatalogConnectionId, codexCatalogGeneration, false);
          applyExecutionEngine("codex", null, shouldResetForStartup(), false);
        }
      }
    })();

    return () => {
      controller.abort();
      if (executionEngineInitControllerRef.current === controller) executionEngineInitControllerRef.current = null;
      if (generation === executionEngineSwitchRef.current) executionEngineSwitchRef.current += 1;
    };
  }, [applyExecutionEngine, beginCodexProjectCatalog, finishCodexProjectCatalog]);

  const switchExecutionEngine = useCallback(async (engine: "pi" | "codex" | "acp") => {
    // Keep the existing draft/navigation until configuration has been saved.
    const generation = ++executionEngineSwitchRef.current;
    executionEngineInitControllerRef.current?.abort();
    const response = await fetch("/api/execution-engines", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultEngine: engine }),
    });
    const saved = await response.json();
    if (!response.ok) throw new Error(saved.error || "切换 Agent 失败");
    if (generation !== executionEngineSwitchRef.current) return;
    const isNativeCodex = saved.codexNative?.mode !== "bridge" && codexNativeModeRef.current;
    if (isNativeCodex) {
      setCodexEnabled(saved.codexNative?.enabled !== false);
      applyExecutionEngine(engine, null, true);
      requestAnimationFrame(() => { chatInputRef?.current?.focusEditable(); });
      return;
    }
    setCodexEnabled(saved.codex?.enabled === true || Boolean(selectedCodexConnectionIdRef.current && selectedCodexConnectionIdRef.current !== "legacy"));
    let cwd: string | null = null;
    if (engine === "codex") {
      const connectionId = selectedCodexConnectionIdRef.current;
      const catalogGeneration = beginCodexProjectCatalog(connectionId);
      try {
        const check = await fetch("/api/execution-engines/check?catalog=0" + connectionQuery(connectionId), { method: "POST", cache: "no-store" });
        const result = await check.json() as { connected?: unknown; projects?: unknown[] };
        if (generation !== executionEngineSwitchRef.current) return;
        const projects = getCodexRegisteredProjects(result.projects ?? []);
        const catalogReady = check.ok && result.connected === true && Array.isArray(result.projects);
        finishCodexProjectCatalog(connectionId, catalogGeneration, catalogReady, result.projects ?? []);
        cwd = projects.some((project) => project.cwd === (codexCwdRef.current || ""))
          ? codexCwdRef.current : projects[0]?.cwd ?? null;
      } catch (error) {
        if (generation === executionEngineSwitchRef.current) finishCodexProjectCatalog(connectionId, catalogGeneration, false);
        throw error;
      }
    }
    if (generation !== executionEngineSwitchRef.current) return;
    applyExecutionEngine(engine, cwd, true);
    requestAnimationFrame(() => { chatInputRef?.current?.focusEditable(); });
  }, [applyExecutionEngine, beginCodexProjectCatalog, chatInputRef, finishCodexProjectCatalog]);


  const restoreWorkspaceContext = useCallback((projectKey: string, cwd: string) => {
    const token = ++workspaceRestoreTokenRef.current;
    const lastOpenSessionId = getLastOpenSession(projectKey);
    if (!lastOpenSessionId) return;
    const adopt = (d: { sessions: SessionInfo[] } | null) => {
      if (token !== workspaceRestoreTokenRef.current) return;
      const s = d?.sessions.find((x) => x.id === lastOpenSessionId);
      if (!s) {
        if (d) clearLastOpen(projectKey);
        return;
      }
      if (workspaceKeyOf(s) !== projectKey) {
        clearLastOpen(projectKey);
        return;
      }
      const activeDraftKey = activeNewSessionDraftKeyRef.current;
      if (activeDraftKey) {
        const draftEngine = engineOfNewSessionDraftKey(activeDraftKey) ?? executionEngineRef.current;
        rekeyDraft(activeDraftKey, parkedNewSessionDraftKey(cwd, draftEngine));
      }
      activeNewSessionDraftKeyRef.current = null;
      setSelectedSession(s);
      setSessionKey((k) => k + 1);
      if (new URLSearchParams(window.location.search).get("session") !== s.id) {
        replaceSessionUrl(`?session=${encodeURIComponent(s.id)}`);
      }
    };
    const engine = executionEngineRef.current;
    const requestedSessionSource = initialSessionId ? codexSessionConnectionId(initialSessionId) : null;
    const catalogConnectionId = requestedSessionSource ?? selectedCodexConnectionId ?? "legacy";
    const engineSessions = sessionCatalog.filter((session) => classifySessionEngine(session.id) === engine
      && (engine !== "codex" || codexSessionConnectionId(session.id) === catalogConnectionId));
    if (engineSessions.length > 0) {
      adopt({ sessions: engineSessions });
      return;
    }
    void fetch(`/api/sessions?engine=${engine}${engine === "codex" ? connectionQuery(catalogConnectionId) : ""}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ sessions: SessionInfo[] }>) : null))
      .then(adopt)
      .catch(() => {});
  }, [activeNewSessionDraftKeyRef, initialSessionId, selectedCodexConnectionId, sessionCatalog, setSelectedSession, setSessionKey, workspaceRestoreTokenRef]);

  const handleStartNewSessionFromStaleCwd = useCallback(() => {
    if (initialNavigation.requestedCwd) forgetRequestedCwd(initialNavigation.requestedCwd, router);
    setInitialNavigation((nav) => ({ ...nav, requestedCwd: null }));
    setInitialCwdError(null);
    setInitialCwdStatus("idle");
  }, [initialNavigation.requestedCwd, router]);

  return {
    initialCwdStatus,
    handleStartNewSessionFromStaleCwd,
    restoreWorkspaceContext,
    initialCwdError,
    handleRetryInitialCwd,
    executionEngine,
    setExecutionEngine,
    executionEngineReady,
    codexNativeMode,
    codexEnabled,
    acpEnabled,
    selectedCodexConnectionId,
    selectedCodexConnectionIdRef,
    connectionRestoreError,
    activeExecutionEngine,
    piExecutionReady,
    executionEngineRef,
    codexProjectCatalog,
    initialCwdEngineRef,
    switchExecutionEngine,
  };
}
