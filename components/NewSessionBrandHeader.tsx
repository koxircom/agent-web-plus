"use client";

import React, { useState, useEffect, useRef } from "react";
import { PiWebBrand } from "./PiWebBrand";
import { CodexUpgradeControl } from "./CodexUpgradeControl";
import { useI18n } from "@/hooks/useI18n";
import { BRAND_GITHUB_URL, CODEX_CLI_GITHUB_URL } from "@/lib/branding";
import type { AppUpdateResponse, CodexCliReleaseStatus, DurableVersionStatus } from "@/lib/api-types";
import { isNewerReleaseVersion } from "@/lib/release-version";
import type { PiAgentReleaseStatus } from "@/lib/pi-update";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { resolveWebUserCapabilities } from "@/lib/web-user-client";

export interface NewSessionBrandHeaderProps {
  isMobile?: boolean;
  updateData?: AppUpdateResponse | null;
  releaseNotesLabel?: (version: string) => string;
  appVersion?: string;
  piVersion?: string;
  durableVersion?: string;
  durableReleaseStatus?: DurableVersionStatus | null;
  executionEngine?: "pi" | "codex";
  connectionId?: string | null;
  /** Injected status is useful when the caller already owns a Codex status snapshot. */
  codexStatus?: CodexCliReleaseStatus | null;
}

type NewSessionReleaseUpdate = Pick<AppUpdateResponse, "currentVersion" | "latestVersion" | "updateAvailable" | "releaseUrl">;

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
}: {
  label: (version: string) => string;
  installedVersion?: string;
  updateData?: NewSessionReleaseUpdate | null;
}) {
  const [fetchedUpdate, setFetchedUpdate] = useState<NewSessionReleaseUpdate | null>(null);
  const update = updateData === undefined ? fetchedUpdate : updateData;

  useEffect(() => {
    if (updateData !== undefined) return;
    const cached = readCachedUpdateResponse<AppUpdateResponse>("/api/app-update");
    if (cached) {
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
  updateData,
  releaseNotesLabel,
  appVersion = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0",
  piVersion = process.env.NEXT_PUBLIC_PI_VERSION ?? "0.0.0",
  durableVersion = process.env.NEXT_PUBLIC_DURABLE_VERSION ?? "",
  durableReleaseStatus,
  executionEngine = "pi",
  connectionId,
  codexStatus,
}: NewSessionBrandHeaderProps) {
  const { t } = useI18n();
  const [piRelease, setPiRelease] = useState<PiAgentReleaseStatus | null>(null);
  const [fetchedDurableRelease, setFetchedDurableRelease] = useState<DurableVersionStatus | null>(null);
  const [piUpdateEnabled, setPiUpdateEnabled] = useState(true);
  const activeDurableRelease = durableReleaseStatus !== undefined ? durableReleaseStatus : fetchedDurableRelease;
  const effectiveDurableVersion = activeDurableRelease?.installedVersion || (durableVersion && durableVersion !== "unknown" ? durableVersion : "");
  const effectiveSidecarVersion = activeDurableRelease?.sidecarVersion || null;
  const [fetchedCodexStatus, setFetchedCodexStatus] = useState<CodexCliReleaseStatus | null>(null);
  const [fetchedConnectionId, setFetchedConnectionId] = useState<string | null | undefined>(undefined);
  const refreshCodexStatusRef = useRef<(() => void) | null>(null);
  const activeCodexStatus = codexStatus !== undefined ? codexStatus : fetchedConnectionId === connectionId ? fetchedCodexStatus : null;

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
    const cachedPi = readCachedUpdateResponse<PiAgentReleaseStatus>("/api/pi-update");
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
              return response.json() as Promise<PiAgentReleaseStatus>;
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
    if (executionEngine !== "codex") return;
    if (connectionId === null) {
      setFetchedCodexStatus(null);
      setFetchedConnectionId(null);
      return;
    }
    if (codexStatus !== undefined) {
      setFetchedCodexStatus(null);
      return;
    }

    const controller = new AbortController();
    let active = true;
    let inFlight = false;
    setFetchedCodexStatus(null);
    setFetchedConnectionId(connectionId);
    const query = connectionId === undefined ? "" : `connectionId=${encodeURIComponent(connectionId)}`;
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
  const isPending = codexStatus === undefined && connectionId !== null && activeCodexStatus === null;
  const installedCodexVersion = activeCodexStatus?.installedVersion ?? activeCodexStatus?.currentVersion ?? null;
  const isSelfReportedRunningOnly =
    !installedCodexVersion &&
    !isPending &&
    activeCodexStatus?.runtimeStatus === "running" &&
    Boolean(activeCodexStatus.runningVersion);

  return (
    <div
      data-pi-element="new-session-brand-header"
      data-pi-native-version-header="true"
      className="w-full"
      style={{
        paddingInline: isMobile ? 12 : 24,
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          textAlign: "center",
          gap: 14,
          maxWidth: "var(--chat-content-max-width, 820px)",
          margin: "0 auto",
          fontFamily: "var(--font-mono)",
          containerType: "inline-size",
        }}
      >
        <div
          data-pi-element="brand-and-update-row"
          style={{
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            minWidth: 0,
            maxWidth: "100%",
          }}
        >
          {executionEngine === "codex" ? (
            <a
              href={BRAND_GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="打开 Agent Web Plus GitHub 仓库"
              title={`打开 Agent Web Plus GitHub 仓库 (${BRAND_GITHUB_URL})`}
              style={{ display: "inline-flex", justifyContent: "center", minWidth: 0, maxWidth: "100%", color: "var(--pi-brand-fg, var(--text))", textDecoration: "none" }}
            >
              <PiWebBrand
                variant="codex"
                presentation="welcome"
                width={300}
                height={300 * 186 / 1080}
                style={{ width: "clamp(215px, 46cqw, 300px)", height: "auto", maxWidth: "100%", flexShrink: 1, objectPosition: "center" }}
              />
            </a>
          ) : (
            <PiWebBrand
              presentation="welcome"
              width={300}
              height={300 * 186 / 1080}
              style={{ width: "clamp(215px, 46cqw, 300px)", height: "auto", maxWidth: "100%", flexShrink: 1, objectPosition: "center" }}
            />
          )}
        </div>
        <div
          data-pi-element="version-info-col"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "center",
            gap: "6px 14px",
            minWidth: 0,
            maxWidth: "100%",
          }}
        >
          <div data-pi-element="web-version-row" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, minWidth: 0, maxWidth: "100%" }}>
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
              color: "var(--text-muted)",
              textDecoration: "none",
              cursor: "pointer",
              transition: "opacity 0.15s",
            }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
            onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
          >
            web <span style={{ color: "var(--text)" }}>v{appVersion}</span>
          </a>
          <NewSessionUpdateLink label={getReleaseLabel} updateData={updateData} installedVersion={appVersion} />
          </div>
          {executionEngine === "codex" ? activeCodexStatus?.runtimeKind === "windows-desktop" ? (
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
                  连接端 CLI 已安装 <span style={{ color: "var(--text)" }}>{
                    installedCodexVersion
                      ? (activeCodexStatus?.versionError ? `v${installedCodexVersion}（上次读取）` : `v${installedCodexVersion}`)
                      : isPending
                        ? "正在读取"
                        : "版本暂不可用"
                  }</span>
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
              {activeCodexStatus && ["waiting_for_idle", "switching", "error"].includes(activeCodexStatus.activationState ?? "") ? (
                <span data-pi-element="codex-cli-activation" style={{ fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                  {activeCodexStatus.activationState === "waiting_for_idle" ? "待任务空闲后切换"
                    : activeCodexStatus.activationState === "switching" ? "正在切换运行版本" : "切换待确认，后台将重试"}
                </span>
              ) : null}
            </>
          ) : (
          <>
          <div data-pi-element="pi-version-row" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, minWidth: 0, maxWidth: "100%" }}>
            <a
              href="https://pi.dev/"
              target="_blank"
              rel="noopener noreferrer"
              data-pi-element="pi-version"
              title={`当前已安装的 Pi Agent 版本：v${piVersion}；打开 Pi Agent 官方网站`}
              aria-label={`Pi Agent 当前版本 v${piVersion}，在新标签页打开官方网站`}
              style={{ fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap", flexShrink: 0, textDecoration: "none", cursor: "pointer", transition: "opacity 0.15s" }}
              onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
              onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
            >
              pi <span style={{ color: "var(--text)" }}>v{piVersion}</span>
            </a>
            {piUpdateEnabled && piRelease?.latestVersion && piRelease.releaseUrl && isNewerReleaseVersion(piRelease.latestVersion, piVersion) ? (
              <a
                href={piRelease.releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-pi-element="pi-latest-release"
                title={`GitHub 官方最新版本：v${piRelease.latestVersion}（当前已安装：v${piVersion}）`}
                aria-label={`在 GitHub 查看 Pi Agent 最新版本 v${piRelease.latestVersion}；当前已安装 v${piVersion}`}
                style={{ display: "inline-flex", alignItems: "center", gap: 3, minWidth: 0, fontSize: 11, color: "var(--accent)", textDecoration: "none", whiteSpace: "nowrap" }}
              >
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>v{piRelease.latestVersion}</span><span style={{ flexShrink: 0 }}>↗</span>
              </a>
            ) : null}
          </div>
          {effectiveDurableVersion ? (
            <div data-pi-element="durable-version-row" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, minWidth: 0, maxWidth: "100%" }}>
              <a
                href={`https://www.npmjs.com/package/@earendil-works/pi-durable/v/${encodeURIComponent(effectiveDurableVersion)}`}
                target="_blank"
                rel="noopener noreferrer"
                data-pi-element="durable-version"
                title={effectiveSidecarVersion && effectiveSidecarVersion !== effectiveDurableVersion
                  ? `当前已安装的 Pi Durable SDK：v${effectiveDurableVersion}（Sidecar 运行中：v${effectiveSidecarVersion}）`
                  : `当前已安装的 Pi Durable SDK 版本：v${effectiveDurableVersion}`}
                aria-label={`Pi Durable 当前版本 v${effectiveDurableVersion}`}
                style={{ fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap", flexShrink: 0, textDecoration: "none", cursor: "pointer", transition: "opacity 0.15s" }}
                onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
                onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
              >
                durable <span style={{ color: "var(--text)" }}>v{effectiveDurableVersion}</span>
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
          ) : null}
          </>
          )}
        </div>
      </div>
    </div>
  );
}

export default NewSessionBrandHeader;
