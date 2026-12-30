"use client";

import React, { useState, useEffect, useRef } from "react";
import { CodexUpgradeControl } from "./CodexUpgradeControl";
import { CodexCliUpgradeControl, type CodexCliStatusSnapshot } from "./CodexCliUpgradeControl";
import { AcpCliUpgradeControl, type AcpCliStatusSnapshot } from "./AcpCliUpgradeControl";
import { RuntimePackageUpgradeControl, isRuntimeUpgradeInProgress } from "./RuntimePackageUpgradeControl";
import { useI18n } from "@/hooks/useI18n";
import { BRAND_GITHUB_URL, CODEX_CLI_GITHUB_URL } from "@/lib/branding";
import type { AppUpdateResponse, CodexCliReleaseStatus, DurableVersionStatus, PiAgentUpdateResponse } from "@/lib/api-types";
import { isNewerReleaseVersion } from "@/lib/release-version";
import type { PiAgentReleaseStatus } from "@/lib/pi-update";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { resolveWebUserCapabilities } from "@/lib/web-user-client";

export interface NewSessionBrandHeaderProps {
  isMobile?: boolean;
  contextBar?: React.ReactNode;
  columnEndInset?: number;
  updateData?: AppUpdateResponse | null;
  releaseNotesLabel?: (version: string) => string;
  appVersion?: string;
  piVersion?: string;
  durableVersion?: string;
  durableReleaseStatus?: DurableVersionStatus | null;
  executionEngine?: "pi" | "codex" | "acp";
  connectionId?: string | null;
  /** Injected status is useful when the caller already owns a Codex status snapshot. */
  codexStatus?: CodexCliReleaseStatus | null;
  /** Injected status for Antigravity (agy CLI) local version display. */
  acpStatus?: (Partial<AcpCliStatusSnapshot> & { installed: boolean; version?: string | null; installedVersion?: string | null; enabled?: boolean }) | null;
}

type NewSessionReleaseUpdate = AppUpdateResponse;

const UPDATE_CHECK_CACHE_TTL_MS = 5 * 60 * 1000;
const updateCheckCache = new Map<string, { data: unknown; at: number }>();

function readCachedUpdateResponse<T>(key: string): T | null {
  const entry = updateCheckCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at >= UPDATE_CHECK_CACHE_TTL_MS) {
    updateCheckCache.delete(key);
    return null;
  }
  return entry.data as T;
}

function writeCachedUpdateResponse(key: string, data: unknown): void {
  updateCheckCache.set(key, { data, at: Date.now() });
}

function scheduleIdleUpdateWork(cb: () => void, delayMs = 2200): () => void {
  if (typeof window === "undefined") return () => {};
  const win = window as Window & {
    requestIdleCallback?: (fn: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  let idleId: number | null = null;
  let cancelled = false;
  const timer = window.setTimeout(() => {
    if (cancelled) return;
    if (typeof win.requestIdleCallback === "function") {
      idleId = win.requestIdleCallback(() => {
        if (!cancelled) cb();
      }, { timeout: 1000 });
    } else {
      cb();
    }
  }, delayMs);
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
    if (idleId !== null) win.cancelIdleCallback?.(idleId);
  };
}

export function NewSessionUpdateLink({
  label,
  updateData,
  installedVersion = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0",
  onStatusResolved,
}: {
  label: (version: string) => string;
  installedVersion?: string;
  updateData?: NewSessionReleaseUpdate | null;
  onStatusResolved?: (status: AppUpdateResponse) => void;
}) {
  const [fetchedUpdate, setFetchedUpdate] = useState<NewSessionReleaseUpdate | null>(null);
  const update = updateData === undefined ? fetchedUpdate : updateData;

  useEffect(() => {
    if (updateData !== undefined) return;
    const cached = readCachedUpdateResponse<AppUpdateResponse>("/api/app-update");
    if (cached) {
      onStatusResolved?.(cached);
      if (cached.updateAvailable && cached.latestVersion && cached.releaseUrl) {
        setFetchedUpdate(cached);
      }
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    const cancelSchedule = scheduleIdleUpdateWork(() => {
      void resolveWebUserCapabilities().then((caps) => {
        if (cancelled || !caps.canManage) return;
        void fetch("/api/app-update", { signal: controller.signal })
          .then(async (response) => {
            if (!response.ok) return null;
            return response.json() as Promise<AppUpdateResponse>;
          })
          .then((result) => {
            if (!result) return;
            writeCachedUpdateResponse("/api/app-update", result);
            if (!cancelled) onStatusResolved?.(result);
            if (!cancelled && result.updateAvailable && result.latestVersion && result.releaseUrl) {
              setFetchedUpdate(result);
            }
          })
          .catch(() => {});
      });
    }, 2200);
    return () => {
      cancelled = true;
      cancelSchedule();
      controller.abort();
    };
  }, [updateData]);

  if (!update?.updateAvailable || !isNewerReleaseVersion(update.latestVersion, installedVersion)) return null;
  const accessibleLabel = label(update.latestVersion);

  return (
    <a
      href={update.releaseUrl}
      target="_blank"
      rel="noopener noreferrer"
      data-pi-element="release-notes-link"
      title={accessibleLabel}
      aria-label={accessibleLabel}
      onMouseEnter={(event) => {
        event.currentTarget.style.background = "var(--bg-hover)";
      }}
      onMouseLeave={(event) => {
        event.currentTarget.style.background = "transparent";
      }}
      style={{
        display: "inline-flex",
        alignItems: "center",
        alignSelf: "center",
        gap: 3,
        minHeight: 0,
        minWidth: 0,
        padding: 0,
        background: "transparent",
        borderRadius: 5,
        color: "var(--accent)",
        fontSize: 11,
        fontWeight: 600,
        lineHeight: 1.2,
        textDecoration: "none",
        transition: "background 0.12s",
        whiteSpace: "nowrap",
        flexShrink: 1,
        maxWidth: "100%",
      }}
    >
      <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>v{update.latestVersion}</span>
      <svg
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path d="M7 17 17 7" />
        <path d="M7 7h10v10" />
      </svg>
    </a>
  );
}

export function NewSessionBrandHeader({
  isMobile = false,
  contextBar,
  columnEndInset = 0,
  updateData,
  releaseNotesLabel,
  appVersion = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0",
  piVersion = process.env.NEXT_PUBLIC_PI_VERSION ?? "0.0.0",
  durableVersion = process.env.NEXT_PUBLIC_DURABLE_VERSION ?? "",
  durableReleaseStatus,
  executionEngine = "pi",
  connectionId,
  codexStatus,
  acpStatus,
}: NewSessionBrandHeaderProps) {
  const { t } = useI18n();
  const [piRelease, setPiRelease] = useState<PiAgentUpdateResponse | null>(null);
  const [fetchedAppUpdate, setFetchedAppUpdate] = useState<AppUpdateResponse | null>(null);
  const [webUpgradeConfirming, setWebUpgradeConfirming] = useState(false);
  const appUpgradeTriggerRef = useRef<(() => void) | null>(null);
  const [fetchedDurableRelease, setFetchedDurableRelease] = useState<DurableVersionStatus | null>(null);
  const [piUpdateEnabled, setPiUpdateEnabled] = useState(true);
  const [upgradeTargetsRunning, setUpgradeTargetsRunning] = useState<Record<string, boolean>>({});
  const handleUpgradeRunningChange = (target: string, running: boolean) => {
    setUpgradeTargetsRunning((prev) => (prev[target] === running ? prev : { ...prev, [target]: running }));
  };
  const activeDurableRelease = durableReleaseStatus !== undefined ? durableReleaseStatus : fetchedDurableRelease;
  const effectiveDurableVersion = activeDurableRelease?.installedVersion || (durableVersion && durableVersion !== "unknown" ? durableVersion : "");
  const effectivePiVersion = piRelease?.installedVersion || (piVersion && piVersion !== "unknown" ? piVersion : "0.0.0");
  const effectiveSidecarVersion = activeDurableRelease?.sidecarVersion || null;
  const [fetchedCodexStatus, setFetchedCodexStatus] = useState<CodexCliReleaseStatus | null>(null);
  const [fetchedConnectionId, setFetchedConnectionId] = useState<string | null | undefined>(undefined);
  const refreshCodexStatusRef = useRef<(() => void) | null>(null);
  const activeCodexStatus = codexStatus !== undefined ? codexStatus : fetchedConnectionId === connectionId ? fetchedCodexStatus : null;
  const [fetchedAcpStatus, setFetchedAcpStatus] = useState<AcpCliStatusSnapshot | null>(null);
  const activeAcpStatus = acpStatus !== undefined ? acpStatus : fetchedAcpStatus;
  const isNativeCodexHeader = executionEngine === "codex" && (!connectionId || connectionId === "native");
  const [fetchedNativeCodexStatus, setFetchedNativeCodexStatus] = useState<CodexCliStatusSnapshot | null>(null);

  useEffect(() => {
    const update = () => setPiUpdateEnabled(isEnhancementPluginEnabled("pi-agent-update-notice"));
    update();
    window.addEventListener("pi:agent-update-preferences-change", update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener("pi:agent-update-preferences-change", update);
      window.removeEventListener("storage", update);
    };
  }, []);

  useEffect(() => {
    if (executionEngine !== "pi") return;
    const cachedPi = readCachedUpdateResponse<PiAgentUpdateResponse>("/api/pi-update");
    const cachedDurable = durableReleaseStatus === undefined
      ? readCachedUpdateResponse<DurableVersionStatus>("/api/durable-update")
      : null;
    if (cachedPi?.latestVersion && cachedPi.releaseUrl) setPiRelease(cachedPi);
    if (cachedDurable) setFetchedDurableRelease(cachedDurable);
    if (cachedPi && (durableReleaseStatus !== undefined || cachedDurable)) return;

    const controller = new AbortController();
    let active = true;
    const cancelSchedule = scheduleIdleUpdateWork(() => {
      void resolveWebUserCapabilities().then((caps) => {
        if (!active || !caps.canManage) return;
        if (!cachedPi) {
          void fetch("/api/pi-update", { signal: controller.signal })
            .then(async (response) => {
              if (!response.ok) return null;
              return response.json() as Promise<PiAgentUpdateResponse>;
            })
            .then((result) => {
              if (!result) return;
              writeCachedUpdateResponse("/api/pi-update", result);
              if (active && result.latestVersion && result.releaseUrl) setPiRelease(result);
            })
            .catch(() => {});
        }
        if (durableReleaseStatus === undefined && !cachedDurable) {
          void fetch("/api/durable-update", { signal: controller.signal })
            .then(async (response) => {
              if (!response.ok) return null;
              return response.json() as Promise<DurableVersionStatus>;
            })
            .then((result) => {
              if (!result) return;
              writeCachedUpdateResponse("/api/durable-update", result);
              if (active) setFetchedDurableRelease(result);
            })
            .catch(() => {});
        }
      });
    }, 2200);
    return () => {
      active = false;
      cancelSchedule();
      controller.abort();
    };
  }, [executionEngine, durableReleaseStatus]);

  useEffect(() => {
    if (executionEngine !== "acp") return;
    if (acpStatus !== undefined) {
      setFetchedAcpStatus(acpStatus as AcpCliStatusSnapshot);
      return;
    }
    const localKey = "/api/execution-engines/acp/cli?localOnly=1";
    const fullKey = "/api/execution-engines/acp/cli";
    const cachedFull = readCachedUpdateResponse<AcpCliStatusSnapshot>(fullKey);
    if (cachedFull) {
      setFetchedAcpStatus(cachedFull);
      return;
    }
    const cachedLocal = readCachedUpdateResponse<AcpCliStatusSnapshot>(localKey);
    if (cachedLocal) setFetchedAcpStatus(cachedLocal);
    const controller = new AbortController();
    let active = true;
    if (!cachedLocal) {
      void fetch(localKey, { signal: controller.signal, cache: "no-store" })
        .then(async (response) => (response.ok ? (response.json() as Promise<AcpCliStatusSnapshot>) : null))
        .then((result) => {
          if (!result) return;
          writeCachedUpdateResponse(localKey, result);
          if (active) setFetchedAcpStatus((prev) => prev?.latestVersion ? prev : result);
        })
        .catch(() => {});
    }
    const cancelSchedule = scheduleIdleUpdateWork(() => {
      void resolveWebUserCapabilities().then((caps) => {
        if (!active || !caps.canManage) return;
        void fetch(fullKey, { signal: controller.signal, cache: "no-store" })
          .then(async (response) => (response.ok ? (response.json() as Promise<AcpCliStatusSnapshot>) : null))
          .then((result) => {
            if (!result) return;
            writeCachedUpdateResponse(fullKey, result);
            if (active) setFetchedAcpStatus(result);
          })
          .catch(() => {});
      });
    }, 1800);
    return () => {
      active = false;
      cancelSchedule();
      controller.abort();
    };
  }, [executionEngine, acpStatus]);

  // Mirror AGY's compact local + idle-latest CLI status fetch for built-in Codex (zero legacy bridge / GitHub redirect).
  useEffect(() => {
    if (!isNativeCodexHeader) return;
    if (codexStatus !== undefined) {
      setFetchedNativeCodexStatus(null);
      return;
    }
    const localKey = "/api/execution-engines/codex-native/cli?localOnly=1";
    const fullKey = "/api/execution-engines/codex-native/cli";
    const cachedFull = readCachedUpdateResponse<CodexCliStatusSnapshot>(fullKey);
    if (cachedFull) {
      setFetchedNativeCodexStatus(cachedFull);
      return;
    }
    const cachedLocal = readCachedUpdateResponse<CodexCliStatusSnapshot>(localKey);
    if (cachedLocal) setFetchedNativeCodexStatus(cachedLocal);
    const controller = new AbortController();
    let active = true;
    if (!cachedLocal) {
      void fetch(localKey, { signal: controller.signal, cache: "no-store" })
        .then(async (response) => (response.ok ? (response.json() as Promise<CodexCliStatusSnapshot>) : null))
        .then((result) => {
          if (!result) return;
          writeCachedUpdateResponse(localKey, result);
          if (active) setFetchedNativeCodexStatus((prev) => prev?.latestVersion ? prev : result);
        })
        .catch(() => {});
    }
    const cancelSchedule = scheduleIdleUpdateWork(() => {
      void resolveWebUserCapabilities().then((caps) => {
        if (!active || !caps.canManage) return;
        void fetch(fullKey, { signal: controller.signal, cache: "no-store" })
          .then(async (response) => (response.ok ? (response.json() as Promise<CodexCliStatusSnapshot>) : null))
          .then((result) => {
            if (!result) return;
            writeCachedUpdateResponse(fullKey, result);
            if (active) setFetchedNativeCodexStatus(result);
          })
          .catch(() => {});
      });
    }, 1800);
    return () => {
      active = false;
      cancelSchedule();
      controller.abort();
    };
  }, [isNativeCodexHeader, codexStatus]);

  useEffect(() => {
    if (executionEngine !== "codex" || isNativeCodexHeader) return;
    if (codexStatus !== undefined) {
      setFetchedCodexStatus(null);
      return;
    }

    const controller = new AbortController();
    let active = true;
    let inFlight = false;
    setFetchedCodexStatus(null);
    setFetchedConnectionId(connectionId);
    const query = !connectionId || connectionId === "native" ? "" : `connectionId=${encodeURIComponent(connectionId)}`;
    const refreshCodexStatus = async () => {
      if (!active || document.visibilityState === "hidden" || inFlight) return;
      inFlight = true;
      try {
        let roundFreshLocal: CodexCliReleaseStatus | null = null;
        try {
          const localResponse = await fetch(`/api/codex-update?localOnly=1${query ? `&${query}` : ""}`, { signal: controller.signal });
          if (localResponse.ok) {
            const localResult = (await localResponse.json()) as CodexCliReleaseStatus;
            const isLocalValid =
              (localResult.runtimeKind === "windows-desktop" || Boolean(localResult.installedVersion) ||
                localResult.runtimeStatus === "running" ||
                localResult.runtimeStatus === "stopped") &&
              (!localResult.versionError || (localResult.runtimeStatus === "running" && Boolean(localResult.runningVersion)));
            if (isLocalValid) {
              roundFreshLocal = localResult;
              if (active) {
                setFetchedCodexStatus((prev) => {
                  if (!prev) return localResult;
                  return {
                    ...prev,
                    runtimeKind: localResult.runtimeKind,
                    installedVersion: localResult.installedVersion,
                    currentVersion: localResult.currentVersion,
                    runningVersion: localResult.runningVersion,
                    runningVersionSource: localResult.runningVersionSource,
                    runtimeStatus: localResult.runtimeStatus,
                    activationState: localResult.activationState,
                    activationMessage: localResult.activationMessage,
                    canUpgrade: localResult.canUpgrade,
                    upgradeState: localResult.upgradeState,
                    upgradeMessage: localResult.upgradeMessage,
                    upgradeTargetVersion: localResult.upgradeTargetVersion,
                    versionError: undefined,
                  };
                });
              }
            }
          }
        } catch {
          // 快路由异常不阻断后续完整请求
        }

        if (!active) return;

        try {
          const response = await fetch(`/api/codex-update${query ? `?${query}` : ""}`, { signal: controller.signal });
          if (!response.ok) throw new Error(`Codex update status request failed (${response.status})`);
          const result = (await response.json()) as CodexCliReleaseStatus;
          if (!active) return;

          const isResultLocalValid =
            (result.runtimeKind === "windows-desktop" || Boolean(result.installedVersion) ||
              result.runtimeStatus === "running" ||
              result.runtimeStatus === "stopped") &&
              (!result.versionError || (result.runtimeStatus === "running" && Boolean(result.runningVersion)));

          setFetchedCodexStatus((prev) => {
            // 场景 1：full 响应包含有效的本地状态（最新 fresh）
            if (isResultLocalValid) {
              return {
                ...result,
                versionError: undefined,
              };
            }

            // 场景 2：full 响应的本地状态无效（例如 connector read 失败，versionError，installed: null, runtime: unknown）
            // 但是本轮快路由刚读到了 valid 快照 roundFreshLocal：绝不得擦除刚读到的 valid 快照！
            if (roundFreshLocal) {
              const comparable = roundFreshLocal.installedVersion
                ?? (roundFreshLocal.runtimeStatus === "running" ? roundFreshLocal.runningVersion : null);
              const latest = result.latestVersion;
              const updateAvailable = Boolean(comparable && latest && isNewerReleaseVersion(latest, comparable));
              return {
                ...roundFreshLocal,
                latestVersion: latest,
                updateAvailable,
                releaseUrl: result.releaseUrl || "",
                updateError: result.updateError,
                versionError: undefined,
              };
            }

            // 场景 3：本轮快路由无效，full 的本地状态也无效（本轮本地读失败且 full 也无有效 local 字段）
            const prevInstalled = prev?.installedVersion ?? prev?.currentVersion ?? null;
            if (prevInstalled) {
              return {
                installedVersion: prevInstalled,
                currentVersion: prevInstalled,
                runningVersion: null,
                runtimeStatus: "unknown",
                activationState: "manual",
                activationMessage: "运行状态暂不可用",
                latestVersion: result.latestVersion ?? null,
                updateAvailable: false,
                releaseUrl: result.releaseUrl || "",
                versionError: "状态读取失败",
                updateError: result.updateError,
              };
            }

            // 场景 4：初始两者皆失败（初始 bothfail 仍 unknown）
            return {
              installedVersion: null,
              currentVersion: null,
              runningVersion: null,
              runtimeStatus: "unknown",
              activationState: "manual",
              activationMessage: "运行状态暂不可用",
              latestVersion: result.latestVersion ?? null,
              updateAvailable: false,
              releaseUrl: result.releaseUrl || "",
              versionError: result.versionError || "Codex CLI 版本暂不可用",
              updateError: result.updateError,
            };
          });
        } catch {
          if (!active) return;
          setFetchedCodexStatus((prev) => {
            // full 抛出网络异常（或 non-ok 抛出）进 catch：
            // 场景 A：GH 更新失败但本轮本地 fresh 成功应保持当前真实状态，仅 updateError！
            if (roundFreshLocal) {
              return {
                ...roundFreshLocal,
                latestVersion: null,
                updateAvailable: false,
                releaseUrl: "",
                updateError: "Codex CLI 更新检查失败",
                versionError: undefined,
              };
            }

            // 场景 B：本轮本地读失败且 full 也失败（双失败）
            const prevInstalled = prev?.installedVersion ?? prev?.currentVersion ?? null;
            if (prevInstalled) {
              return {
                installedVersion: prevInstalled,
                currentVersion: prevInstalled,
                runningVersion: null,
                runtimeStatus: "unknown",
                activationState: "manual",
                activationMessage: "运行状态暂不可用",
                latestVersion: null,
                updateAvailable: false,
                releaseUrl: "",
                versionError: "状态读取失败",
                updateError: "Codex CLI 更新检查失败",
              };
            }

            // 场景 C：初始双失败
            return {
              currentVersion: null,
              installedVersion: null,
              runningVersion: null,
              runtimeStatus: "unknown",
              activationState: "manual",
              activationMessage: "运行状态暂不可用",
              latestVersion: null,
              updateAvailable: false,
              releaseUrl: "",
              versionError: "Codex CLI 版本读取失败",
              updateError: "Codex CLI 更新检查失败",
            };
          });
        }
      } finally {
        inFlight = false;
      }
    };
    const refreshTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshCodexStatus();
    }, 30_000);
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refreshCodexStatus();
    };
    refreshCodexStatusRef.current = () => { void refreshCodexStatus(); };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    void refreshCodexStatus();
    return () => {
      active = false;
      refreshCodexStatusRef.current = null;
      window.clearInterval(refreshTimer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      controller.abort();
    };
  }, [executionEngine, codexStatus, connectionId]);

  const getReleaseLabel = releaseNotesLabel ?? ((version: string) => t("appUpdate.releaseNotes", { version }));
  // 输入框卡片圆角 18px：上方信息栏左右各内缩同等距离，对齐输入框顶部直线段两端。
  const composerTopStraightInset = 18;
  const isPending = codexStatus === undefined && activeCodexStatus === null;
  const installedCodexVersion = activeCodexStatus?.installedVersion ?? activeCodexStatus?.currentVersion ?? null;
  const isSelfReportedRunningOnly =
    !installedCodexVersion &&
    !isPending &&
    activeCodexStatus?.runtimeStatus === "running" &&
    Boolean(activeCodexStatus.runningVersion);
  const isCodexMissingInstallable =
    !installedCodexVersion &&
    !isPending &&
    !activeCodexStatus?.runningVersion &&
    activeCodexStatus?.canUpgrade === true &&
    activeCodexStatus.runtimeKind !== "windows-desktop";

  // 版本号有更新（或有升级任务进行中）时，版本信息列改为多行胶囊边框柱，
  // 避免更新按钮/进度文案与版本号同行造成宽度过宽；更新完成后自动恢复纯文本横排状态。
  const appUpdateStatus = updateData !== undefined ? updateData : fetchedAppUpdate;
  const appUpgradeRunning = Boolean(upgradeTargetsRunning.app) || isRuntimeUpgradeInProgress(appUpdateStatus?.upgradeProgress);
  const piUpgradeRunning = Boolean(upgradeTargetsRunning.pi) || isRuntimeUpgradeInProgress(piRelease?.upgradeProgress);
  const durableUpgradeRunning = Boolean(upgradeTargetsRunning.durable) || isRuntimeUpgradeInProgress(activeDurableRelease?.upgradeProgress);
  const webHasPendingUpdate = Boolean(appUpdateStatus?.updateAvailable || appUpgradeRunning);
  const webCanOneClickUpgrade = Boolean(
    appUpdateStatus?.updateAvailable
    && appUpdateStatus.canManage !== false
    && appUpdateStatus.canUpgrade !== false,
  );
  const piHasPendingUpdate = piUpdateEnabled && Boolean(
    (piRelease?.latestVersion && piRelease.releaseUrl && isNewerReleaseVersion(piRelease.latestVersion, effectivePiVersion))
    || piUpgradeRunning,
  );
  const durableHasPendingUpdate = piUpdateEnabled && Boolean(
    effectiveDurableVersion
    && ((activeDurableRelease?.latestVersion && activeDurableRelease.releaseUrl && isNewerReleaseVersion(activeDurableRelease.latestVersion, effectiveDurableVersion))
      || durableUpgradeRunning),
  );
  const hasVersionUpdate = Boolean(webHasPendingUpdate || piHasPendingUpdate || durableHasPendingUpdate);
  // 只给“有更新或升级中”的那一个版本行加胶囊边框，其余版本行保持普通纯文本行。
  const buildVersionRowStyle = (active: boolean): React.CSSProperties => active
    ? {
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-end",
        justifyContent: "flex-end",
        gap: 3,
        minWidth: 0,
        maxWidth: "100%",
        padding: "6px 10px",
        border: "1px solid color-mix(in srgb, var(--border, #3f3f46) 88%, transparent)",
        borderRadius: 14,
        background: "color-mix(in srgb, var(--text) 8%, var(--bg-panel, var(--bg)))",
      }
    : { display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6, minWidth: 0, maxWidth: "100%" };
  const versionUpdateGroupStyle = (active: boolean): React.CSSProperties => active
    ? { display: "inline-flex", flexDirection: "row", alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap", gap: 6, minWidth: 0, maxWidth: "100%" }
    : { display: "contents" };
  const versionLineStyle = (active: boolean): React.CSSProperties => ({
    display: "inline-flex",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    flexWrap: active ? "wrap" : "nowrap",
    gap: 6,
    minWidth: 0,
    maxWidth: "100%",
  });

  return (
    <div
      data-pi-element="new-session-brand-header"
      data-pi-native-version-header="true"
      className="w-full"
      style={{
        flex: "1 1 auto",
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-end",
        alignItems: "center",
        paddingInline: 0,
        paddingBottom: 0,
        boxSizing: "border-box",
        fontFamily: "var(--font-mono)",
      }}
    >
      <div
        data-pi-element="hero-ambient-watermark"
        aria-hidden="true"
        className="pi-new-session-watermark"
        style={{
          flex: "1 1 auto",
          width: "100%",
          minHeight: isMobile ? 96 : 156,
          alignItems: "center",
          justifyContent: "center",
          padding: isMobile ? "12px 20px 24px" : "24px 32px 44px",
          boxSizing: "border-box",
          userSelect: "none",
          pointerEvents: "none",
          overflow: "hidden",
        }}
      >
        <span
          data-pi-element="hero-ambient-wordmark"
          style={{
            display: "inline-flex",
            alignItems: "baseline",
            gap: "0.24em",
            fontFamily: "var(--font-inter), 'SF Pro Display', 'Segoe UI Variable Display', -apple-system, sans-serif",
            fontSize: isMobile ? "clamp(26px, 7.6vw, 34px)" : "clamp(34px, 4.4vw, 52px)",
            lineHeight: 1.16,
            letterSpacing: "-0.042em",
            fontOpticalSizing: "auto",
            fontFeatureSettings: '"ss01" 1, "cv02" 1, "cv11" 1',
            padding: "0.08em 0.06em",
            backgroundImage:
              "linear-gradient(180deg, color-mix(in srgb, var(--text) 24%, transparent) 0%, color-mix(in srgb, var(--text) 12%, transparent) 58%, color-mix(in srgb, var(--text) 2.5%, transparent) 100%)",
            WebkitBackgroundClip: "text",
            backgroundClip: "text",
            color: "transparent",
            WebkitTextFillColor: "transparent",
          }}
        >
          <span style={{ fontWeight: 480 }}>Agent</span>
          <span style={{ fontWeight: 480 }}>Web</span>
          <span style={{ fontWeight: 680, letterSpacing: "-0.024em" }}>Plus</span>
        </span>
      </div>
      <div
        data-pi-element="hero-bottom-bar"
        style={{
          width: "100%",
          maxWidth: `calc(var(--chat-content-max-width, 820px) + ${isMobile ? 16 : 32 + Math.max(0, columnEndInset)}px)`,
          margin: "0 auto",
          padding: isMobile
            ? `8px ${8 + composerTopStraightInset}px`
            : `10px ${16 + composerTopStraightInset + Math.max(0, columnEndInset)}px 8px ${16 + composerTopStraightInset}px`,
          boxSizing: "border-box",
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: isMobile ? "10px 12px" : "12px 16px",
          containerType: "inline-size",
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            gap: 8,
            minWidth: 0,
            maxWidth: "100%",
            flex: "1 1 auto",
          }}
        >
          {contextBar ?? null}
        </div>
        <div
          data-pi-element="version-info-col"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            textAlign: "right",
            gap: hasVersionUpdate ? 6 : 3,
            minWidth: 0,
            maxWidth: "100%",
            // 窄屏换行后仍贴齐输入框顶部直线段右端（space-between 对单元素行会靠左）。
            marginLeft: "auto",
            lineHeight: 1.35,
          }}
        >
          <div
            data-pi-element="web-version-row"
            data-pi-version-pill={webHasPendingUpdate ? "true" : undefined}
            style={buildVersionRowStyle(webHasPendingUpdate)}
          >
          <div data-pi-version-line="true" style={versionLineStyle(webHasPendingUpdate)}>
          {webCanOneClickUpgrade ? (
          <button
            type="button"
            data-pi-element="web-version"
            data-pi-upgrade-trigger="true"
            data-pi-upgrade-target="app"
            title={webUpgradeConfirming
              ? `再次点击确认升级 AWP 至 v${appUpdateStatus?.latestVersion}`
              : `发现新版本 v${appUpdateStatus?.latestVersion}，点击一键升级 AWP`}
            onClick={() => appUpgradeTriggerRef.current?.()}
            style={{
              fontSize: 11,
              whiteSpace: "nowrap",
              flexShrink: 0,
              color: webUpgradeConfirming ? "#f59e0b" : "var(--text-dim)",
              background: "transparent",
              border: "none",
              padding: 0,
              fontFamily: "inherit",
              cursor: "pointer",
              transition: "opacity 0.15s",
            }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
            onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
          >
            web <span style={{ color: "var(--pi-footer-name-fg, var(--text))" }}>{webUpgradeConfirming ? `确认升级 v${appUpdateStatus?.latestVersion}` : `v${appVersion}`}</span>
          </button>
          ) : (
          <a
            href={BRAND_GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            data-pi-element="web-version"
            title={`打开 GitHub 仓库 (${BRAND_GITHUB_URL})`}
            style={{
              fontSize: 11,
              whiteSpace: "nowrap",
              flexShrink: 0,
              color: "var(--text-dim)",
              textDecoration: "none",
              cursor: "pointer",
              transition: "opacity 0.15s",
            }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
            onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
          >
            web <span style={{ color: "var(--pi-footer-name-fg, var(--text))" }}>v{appVersion}</span>
          </a>
          )}
          <NewSessionUpdateLink
            label={getReleaseLabel}
            updateData={updateData}
            installedVersion={appVersion}
            onStatusResolved={(next) => setFetchedAppUpdate(next)}
          />
          </div>
          {(!hasVersionUpdate || webHasPendingUpdate) ? (
          <div data-pi-version-updates="true" style={versionUpdateGroupStyle(webHasPendingUpdate)}>
          <RuntimePackageUpgradeControl
            target="app"
            variant="compact"
            status={updateData !== undefined ? updateData : fetchedAppUpdate}
            onRunningChange={(running) => handleUpgradeRunningChange("app", running)}
            onConfirmChange={setWebUpgradeConfirming}
            triggerRef={appUpgradeTriggerRef}
            onStatusUpdate={(next) => {
              writeCachedUpdateResponse("/api/app-update", next);
              setFetchedAppUpdate(next as AppUpdateResponse);
            }}
          />
          </div>
          ) : null}
          </div>
          {executionEngine === "codex" ? isNativeCodexHeader ? (() => {
            const nativeStatus: CodexCliStatusSnapshot | null = fetchedNativeCodexStatus
              ?? (codexStatus
                ? {
                    installed: Boolean(codexStatus.installedVersion ?? codexStatus.currentVersion),
                    binaryPath: "",
                    installedVersion: codexStatus.installedVersion ?? codexStatus.currentVersion ?? null,
                    latestVersion: codexStatus.latestVersion ?? null,
                    updateAvailable: Boolean(codexStatus.updateAvailable),
                    releaseUrl: codexStatus.releaseUrl ?? "",
                    platformSupported: true,
                    canManage: codexStatus.canUpgrade !== false,
                  }
                : null);
            const nativeCodexVersion = nativeStatus?.installedVersion ?? null;
            return (
              <div data-pi-element="codex-cli-version-row" style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap", gap: 6, minWidth: 0, maxWidth: "100%" }}>
                <span
                  data-pi-element="codex-cli-version"
                  title={nativeCodexVersion
                    ? `内置官方 Codex CLI 版本：v${nativeCodexVersion}`
                    : nativeStatus === null
                      ? "正在读取内置 Codex CLI 版本"
                      : "未检测到内置 Codex CLI，可点击右侧一键安装直接安装"}
                  style={{ fontSize: 11, color: "var(--text-dim)", whiteSpace: "nowrap", flexShrink: 0 }}
                >
                  codex <span style={{ color: "var(--pi-footer-name-fg, var(--text))" }}>
                    {nativeStatus === null
                      ? "正在读取"
                      : nativeCodexVersion
                        ? `v${nativeCodexVersion}`
                        : "未安装"}
                  </span>
                </span>
                {nativeStatus ? (
                  <CodexCliUpgradeControl
                    variant="compact"
                    status={nativeStatus}
                    onStatusUpdate={(next) => {
                      writeCachedUpdateResponse("/api/execution-engines/codex-native/cli", next);
                      setFetchedNativeCodexStatus(next);
                    }}
                  />
                ) : null}
              </div>
            );
          })() : activeCodexStatus?.runtimeKind === "windows-desktop" ? (
            <span data-pi-element="codex-desktop-managed" title="版本与运行由 Codex 桌面应用管理" style={{ fontSize: 11, color: "var(--text-muted)" }}>Codex 桌面托管</span>
          ) : isSelfReportedRunningOnly && activeCodexStatus?.runningVersion ? (
            <>
              <div data-pi-element="codex-cli-running-version-row" style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6, minWidth: 0, maxWidth: "100%" }}>
                <a
                  href={CODEX_CLI_GITHUB_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-pi-element="codex-cli-running-version"
                  title={`运行端 Codex CLI v${activeCodexStatus.runningVersion}；打开 OpenAI Codex CLI GitHub 仓库 (${CODEX_CLI_GITHUB_URL})`}
                  style={{ display: "inline-flex", alignItems: "center", gap: 4, minWidth: 0, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap", flexShrink: 1, textDecoration: "none", cursor: "pointer", transition: "opacity 0.15s" }}
                  onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
                  onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
                >
                  {activeCodexStatus.runningVersionSource === "server-initialize" ? "运行端自报" : "连接端报告运行中"} <span style={{ color: "var(--text)" }}>v{activeCodexStatus.runningVersion}</span>
                </a>
                {activeCodexStatus.updateError ? (
                  <span data-pi-element="codex-cli-update-unavailable" style={{ fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap", minWidth: 0, maxWidth: 96, overflow: "hidden", textOverflow: "ellipsis", flexShrink: 1 }}>更新检查暂不可用</span>
                ) : activeCodexStatus.updateAvailable && activeCodexStatus.latestVersion && activeCodexStatus.releaseUrl ? (
                  <NewSessionUpdateLink
                    label={getReleaseLabel}
                    updateData={{
                      currentVersion: activeCodexStatus.runningVersion,
                      latestVersion: activeCodexStatus.latestVersion,
                      updateAvailable: true,
                      releaseUrl: activeCodexStatus.releaseUrl,
                    }}
                    installedVersion={activeCodexStatus.runningVersion}
                  />
                ) : null}
                <CodexUpgradeControl
                  variant="compact"
                  connectionId={connectionId}
                  status={activeCodexStatus}
                  onStatusUpdate={(next) => setFetchedCodexStatus(next)}
                  onRefreshFull={() => refreshCodexStatusRef.current?.()}
                />
              </div>
              {activeCodexStatus && ["waiting_for_idle", "switching", "error"].includes(activeCodexStatus.activationState ?? "") ? (
                <span data-pi-element="codex-cli-activation" style={{ fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                  {activeCodexStatus.activationState === "waiting_for_idle" ? "待任务空闲后切换"
                    : activeCodexStatus.activationState === "switching" ? "正在切换运行版本" : "切换待确认，后台将重试"}
                </span>
              ) : null}
            </>
          ) : (
            <>
              <div data-pi-element="codex-cli-version-row" style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6, minWidth: 0, maxWidth: "100%" }}>
                <a
                  href={CODEX_CLI_GITHUB_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-pi-element="codex-cli-version"
                  title={`打开 OpenAI Codex CLI GitHub 仓库 (${CODEX_CLI_GITHUB_URL})`}
                  style={{ display: "inline-flex", alignItems: "center", gap: 4, minWidth: 0, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap", flexShrink: 1, textDecoration: "none", cursor: "pointer", transition: "opacity 0.15s" }}
                  onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
                  onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
                >
                  {isCodexMissingInstallable ? (
                    <>连接端 CLI <span data-pi-element="codex-cli-missing" style={{ color: "var(--text)" }}>未安装</span></>
                  ) : (
                    <>连接端 CLI 已安装 <span style={{ color: "var(--text)" }}>{
                      installedCodexVersion
                        ? (activeCodexStatus?.versionError ? `v${installedCodexVersion}（上次读取）` : `v${installedCodexVersion}`)
                        : isPending
                          ? "正在读取"
                          : "版本暂不可用"
                    }</span></>
                  )}
                </a>
                {activeCodexStatus?.updateError ? (
                  <span data-pi-element="codex-cli-update-unavailable" style={{ fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap", minWidth: 0, maxWidth: 96, overflow: "hidden", textOverflow: "ellipsis", flexShrink: 1 }}>更新检查暂不可用</span>
                ) : installedCodexVersion && activeCodexStatus?.updateAvailable && activeCodexStatus.latestVersion && activeCodexStatus.releaseUrl ? (
                  <NewSessionUpdateLink
                    label={getReleaseLabel}
                    updateData={{
                      currentVersion: installedCodexVersion,
                      latestVersion: activeCodexStatus.latestVersion,
                      updateAvailable: true,
                      releaseUrl: activeCodexStatus.releaseUrl,
                    }}
                    installedVersion={installedCodexVersion}
                  />
                ) : null}
                <CodexUpgradeControl
                  variant="compact"
                  connectionId={connectionId}
                  status={activeCodexStatus}
                  onStatusUpdate={(next) => setFetchedCodexStatus(next)}
                  onRefreshFull={() => refreshCodexStatusRef.current?.()}
                />
              </div>
              {!isCodexMissingInstallable ? (
                <div data-pi-element="codex-cli-running-version-row" style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", minWidth: 0, maxWidth: "100%" }}>
                  <span data-pi-element="codex-cli-running-version" style={{ fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {isPending
                      ? "正在读取"
                      : activeCodexStatus?.runtimeStatus === "stopped"
                        ? "未运行"
                        : activeCodexStatus?.runtimeStatus === "running" && activeCodexStatus.runningVersion
                          ? `${activeCodexStatus.runningVersionSource === "server-initialize" ? "运行端自报" : "连接端报告运行中"} v${activeCodexStatus.runningVersion}`
                          : installedCodexVersion && activeCodexStatus?.versionError
                            ? "状态读取失败"
                            : "运行状态暂不可用"}
                  </span>
                </div>
              ) : null}
              {activeCodexStatus && ["waiting_for_idle", "switching", "error"].includes(activeCodexStatus.activationState ?? "") ? (
                <span data-pi-element="codex-cli-activation" style={{ fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                  {activeCodexStatus.activationState === "waiting_for_idle" ? "待任务空闲后切换"
                    : activeCodexStatus.activationState === "switching" ? "正在切换运行版本" : "切换待确认，后台将重试"}
                </span>
              ) : null}
            </>
          ) : executionEngine === "acp" ? (() => {
            const agyVersion = activeAcpStatus?.installedVersion ?? (activeAcpStatus && "version" in activeAcpStatus ? activeAcpStatus.version ?? null : null);
            return (
          <div data-pi-element="agy-cli-version-row" style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap", gap: 6, minWidth: 0, maxWidth: "100%" }}>
            <a
              href="https://antigravity.google/"
              target="_blank"
              rel="noopener noreferrer"
              data-pi-element="agy-cli-version"
              title={agyVersion
                ? `当前已安装的 Antigravity CLI (agy) 版本：v${agyVersion}`
                : activeAcpStatus === null
                  ? "正在读取 Antigravity CLI (agy) 版本"
                  : "未检测到 Antigravity CLI (agy)，可点击右侧一键安装或前往设置配置路径"}
              aria-label={agyVersion
                ? `Antigravity CLI 当前版本 v${agyVersion}`
                : activeAcpStatus === null
                  ? "正在读取 Antigravity CLI 版本"
                  : "Antigravity CLI 未安装"}
              style={{ fontSize: 11, color: "var(--text-dim)", whiteSpace: "nowrap", flexShrink: 0, textDecoration: "none", cursor: "pointer", transition: "opacity 0.15s" }}
              onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
              onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
            >
              agy <span style={{ color: "var(--pi-footer-name-fg, var(--text))" }}>
                {activeAcpStatus === null
                  ? "正在读取"
                  : agyVersion
                    ? `v${agyVersion}`
                    : "未安装"}
              </span>
            </a>
            {activeAcpStatus && "platformSupported" in activeAcpStatus ? (
              <AcpCliUpgradeControl
                variant="compact"
                status={activeAcpStatus as AcpCliStatusSnapshot}
                onStatusUpdate={(next) => {
                  writeCachedUpdateResponse("/api/execution-engines/acp/cli", next);
                  setFetchedAcpStatus(next);
                }}
              />
            ) : null}
          </div>
            );
          })() : (
          <>
          <div
            data-pi-element="pi-version-row"
            data-pi-version-pill={piHasPendingUpdate ? "true" : undefined}
            style={buildVersionRowStyle(piHasPendingUpdate)}
          >
            <div data-pi-version-line="true" style={versionLineStyle(piHasPendingUpdate)}>
            <a
              href="https://pi.dev/"
              target="_blank"
              rel="noopener noreferrer"
              data-pi-element="pi-version"
              title={`当前已安装的 Pi Agent 版本：v${effectivePiVersion}；打开 Pi Agent 官方网站`}
              aria-label={`Pi Agent 当前版本 v${effectivePiVersion}，在新标签页打开官方网站`}
              style={{ fontSize: 11, color: "var(--text-dim)", whiteSpace: "nowrap", flexShrink: 0, textDecoration: "none", cursor: "pointer", transition: "opacity 0.15s" }}
              onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
              onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
            >
              pi <span style={{ color: "var(--pi-footer-name-fg, var(--text))" }}>v{effectivePiVersion}</span>
            </a>
            {piUpdateEnabled && piRelease?.latestVersion && piRelease.releaseUrl && isNewerReleaseVersion(piRelease.latestVersion, effectivePiVersion) ? (
              <a
                href={piRelease.releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-pi-element="pi-latest-release"
                title={`GitHub 官方最新版本：v${piRelease.latestVersion}（当前已安装：v${effectivePiVersion}）`}
                aria-label={`在 GitHub 查看 Pi Agent 最新版本 v${piRelease.latestVersion}；当前已安装 v${effectivePiVersion}`}
                style={{ display: "inline-flex", alignItems: "center", gap: 3, minWidth: 0, fontSize: 11, color: "var(--accent)", textDecoration: "none", whiteSpace: "nowrap" }}
              >
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>v{piRelease.latestVersion}</span><span style={{ flexShrink: 0 }}>↗</span>
              </a>
            ) : null}
            </div>
            {piUpdateEnabled && piRelease && (!hasVersionUpdate || piHasPendingUpdate) ? (
              <div data-pi-version-updates="true" style={versionUpdateGroupStyle(piHasPendingUpdate)}>
                <RuntimePackageUpgradeControl
                  target="pi"
                  variant="compact"
                  status={piRelease}
                  onRunningChange={(running) => handleUpgradeRunningChange("pi", running)}
                  onStatusUpdate={(next) => {
                    writeCachedUpdateResponse("/api/pi-update", next);
                    setPiRelease(next as PiAgentUpdateResponse);
                  }}
                />
              </div>
            ) : null}
          </div>
          {effectiveDurableVersion ? (
            <div
              data-pi-element="durable-version-row"
              data-pi-version-pill={durableHasPendingUpdate ? "true" : undefined}
              style={buildVersionRowStyle(durableHasPendingUpdate)}
            >
              <div data-pi-version-line="true" style={versionLineStyle(durableHasPendingUpdate)}>
              <a
                href={`https://www.npmjs.com/package/@earendil-works/pi-durable/v/${encodeURIComponent(effectiveDurableVersion)}`}
                target="_blank"
                rel="noopener noreferrer"
                data-pi-element="durable-version"
                title={effectiveSidecarVersion && effectiveSidecarVersion !== effectiveDurableVersion
                  ? `当前已安装的 Pi Durable SDK：v${effectiveDurableVersion}（Sidecar 运行中：v${effectiveSidecarVersion}）`
                  : `当前已安装的 Pi Durable SDK 版本：v${effectiveDurableVersion}`}
                aria-label={`Pi Durable 当前版本 v${effectiveDurableVersion}`}
                style={{ fontSize: 11, color: "var(--text-dim)", whiteSpace: "nowrap", flexShrink: 0, textDecoration: "none", cursor: "pointer", transition: "opacity 0.15s" }}
                onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
                onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
              >
                durable <span style={{ color: "var(--pi-footer-name-fg, var(--text))" }}>v{effectiveDurableVersion}</span>
              </a>
              {piUpdateEnabled && activeDurableRelease?.latestVersion && activeDurableRelease.releaseUrl && isNewerReleaseVersion(activeDurableRelease.latestVersion, effectiveDurableVersion) ? (
                <a
                  href={activeDurableRelease.releaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-pi-element="durable-latest-release"
                  title={`Pi Durable 官方最新版本：v${activeDurableRelease.latestVersion}（当前已安装：v${effectiveDurableVersion}）`}
                  aria-label={`查看 Pi Durable 最新版本 v${activeDurableRelease.latestVersion}；当前已安装 v${effectiveDurableVersion}`}
                  style={{ display: "inline-flex", alignItems: "center", gap: 3, minWidth: 0, fontSize: 11, color: "var(--accent)", textDecoration: "none", whiteSpace: "nowrap" }}
                >
                  <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>v{activeDurableRelease.latestVersion}</span><span style={{ flexShrink: 0 }}>↗</span>
                </a>
              ) : null}
              </div>
              {piUpdateEnabled && activeDurableRelease && (!hasVersionUpdate || durableHasPendingUpdate) ? (
                <div data-pi-version-updates="true" style={versionUpdateGroupStyle(durableHasPendingUpdate)}>
                  <RuntimePackageUpgradeControl
                    target="durable"
                    variant="compact"
                    status={activeDurableRelease}
                    onRunningChange={(running) => handleUpgradeRunningChange("durable", running)}
                    onStatusUpdate={(next) => {
                      writeCachedUpdateResponse("/api/durable-update", next);
                      setFetchedDurableRelease(next as DurableVersionStatus);
                    }}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          </>
          )}
        </div>
      </div>
    </div>
  );
}

export default NewSessionBrandHeader;
