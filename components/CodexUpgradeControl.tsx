"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { CodexCliReleaseStatus } from "@/lib/api-types";
import { isNewerReleaseVersion } from "@/lib/release-version";
import { ConfigButton } from "./SettingsUi";

const IN_PROGRESS_STATES = new Set(["checking", "downloading", "checking_idle", "restarting"]);

export interface CodexUpgradeControlProps {
  variant: "compact" | "card";
  connectionId?: string | null;
  status?: CodexCliReleaseStatus | null;
  onStatusUpdate?: (next: CodexCliReleaseStatus) => void;
  onRefreshFull?: () => void;
}

function progressLabel(state?: CodexCliReleaseStatus["upgradeState"], fallback?: string): string {
  if (state === "checking") return "正在提交检查…";
  if (state === "downloading") return "正在下载校验…";
  if (state === "checking_idle") return "检查任务空闲…";
  if (state === "restarting") return "正在切换运行端…";
  return fallback || "正在升级…";
}

export function CodexUpgradeControl({
  variant,
  connectionId,
  status: externalStatus,
  onStatusUpdate,
  onRefreshFull,
}: CodexUpgradeControlProps) {
  const [fetchedStatus, setFetchedStatus] = useState<CodexCliReleaseStatus | null>(null);
  const [overrideStatus, setOverrideStatus] = useState<CodexCliReleaseStatus | null>(null);
  const [cardLoading, setCardLoading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [justCompletedVersion, setJustCompletedVersion] = useState<string | null>(null);
  const lastTrackedConnRef = useRef<string | null | undefined>(connectionId);

  if (lastTrackedConnRef.current !== connectionId) {
    lastTrackedConnRef.current = connectionId;
    setFetchedStatus(null);
    setOverrideStatus(null);
    setConfirmOpen(false);
    setSubmitting(false);
    setSubmitError(null);
    setJustCompletedVersion(null);
  }

  const effectiveStatus = overrideStatus ?? (externalStatus !== undefined ? externalStatus : fetchedStatus);

  const loadCardStatus = useCallback(async () => {
    if (connectionId === null) return;
    setCardLoading(true);
    const query = connectionId ? `connectionId=${encodeURIComponent(connectionId)}` : "";
    try {
      const localRes = await fetch(`/api/codex-update?localOnly=1${query ? `&${query}` : ""}`, { cache: "no-store" });
      if (localRes.ok) {
        const localData = (await localRes.json()) as CodexCliReleaseStatus;
        setFetchedStatus((prev) => ({ ...(prev ?? localData), ...localData, latestVersion: prev?.latestVersion ?? localData.latestVersion, releaseUrl: prev?.releaseUrl ?? localData.releaseUrl, updateAvailable: prev?.updateAvailable ?? localData.updateAvailable }));
      }
      const fullRes = await fetch(`/api/codex-update${query ? `?${query}` : ""}`, { cache: "no-store" });
      if (fullRes.ok) {
        const fullData = (await fullRes.json()) as CodexCliReleaseStatus;
        setFetchedStatus(fullData);
        setOverrideStatus(null);
      }
    } catch {
      // keep existing status
    } finally {
      setCardLoading(false);
    }
  }, [connectionId]);

  useEffect(() => {
    if (variant !== "card" || externalStatus !== undefined) return;
    void loadCardStatus();
  }, [variant, externalStatus, loadCardStatus]);

  useEffect(() => {
    if (!confirmOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      if (!submitting) setConfirmOpen(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [confirmOpen, submitting]);

  const upgradeState = effectiveStatus?.upgradeState;
  const isInProgress = Boolean(upgradeState && IN_PROGRESS_STATES.has(upgradeState));

  useEffect(() => {
    if (!isInProgress || connectionId === null) return;
    let active = true;
    const query = connectionId ? `&connectionId=${encodeURIComponent(connectionId)}` : "";
    const timer = window.setInterval(() => {
      void fetch(`/api/codex-update?localOnly=1${query}`, { cache: "no-store" })
        .then(async (res) => (res.ok ? ((await res.json()) as CodexCliReleaseStatus) : null))
        .then((next) => {
          if (!active || !next) return;
          const merged: CodexCliReleaseStatus = {
            ...(effectiveStatus ?? next),
            ...next,
            latestVersion: effectiveStatus?.latestVersion ?? next.latestVersion,
            releaseUrl: effectiveStatus?.releaseUrl ?? next.releaseUrl,
            updateAvailable:
              next.installedVersion && effectiveStatus?.latestVersion
                ? isNewerReleaseVersion(effectiveStatus.latestVersion, next.installedVersion)
                : false,
          };
          setOverrideStatus(merged);
          onStatusUpdate?.(merged);
          if (!next.upgradeState || !IN_PROGRESS_STATES.has(next.upgradeState)) {
            if (next.upgradeState === "completed") {
              const ver = next.runningVersion ?? next.installedVersion ?? next.upgradeTargetVersion ?? null;
              setJustCompletedVersion(ver);
            }
            if (onRefreshFull) {
              onRefreshFull();
            } else if (variant === "card") {
              void loadCardStatus();
            }
          }
        })
        .catch(() => {});
    }, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isInProgress, connectionId, effectiveStatus, onStatusUpdate, onRefreshFull, variant, loadCardStatus]);

  useEffect(() => {
    if (!justCompletedVersion) return;
    const timer = window.setTimeout(() => {
      setJustCompletedVersion(null);
      setOverrideStatus(null);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [justCompletedVersion]);

  const installedVersion = effectiveStatus?.installedVersion ?? effectiveStatus?.currentVersion ?? null;
  const runningVersion = effectiveStatus?.runningVersion ?? null;
  const latestVersion = effectiveStatus?.latestVersion ?? null;
  const canUpgrade = effectiveStatus?.canUpgrade === true;
  const isMissingCli = Boolean(
    effectiveStatus &&
      !installedVersion &&
      !runningVersion &&
      effectiveStatus.runtimeKind !== "windows-desktop" &&
      canUpgrade,
  );
  const needsDownloadUpgrade = Boolean(!isMissingCli && effectiveStatus?.updateAvailable && latestVersion);
  const needsActivationSwitch = Boolean(
    !needsDownloadUpgrade &&
      installedVersion &&
      runningVersion &&
      isNewerReleaseVersion(installedVersion, runningVersion),
  );
  const isSwitchOnly = Boolean(
    needsActivationSwitch && (!latestVersion || !isNewerReleaseVersion(latestVersion, installedVersion!)),
  );
  const targetVersion = needsDownloadUpgrade
    ? latestVersion
    : needsActivationSwitch
      ? installedVersion
      : effectiveStatus?.upgradeTargetVersion ?? latestVersion ?? installedVersion;

  const hasAction = Boolean(canUpgrade && (isMissingCli || needsDownloadUpgrade || needsActivationSwitch));

  const startUpgrade = async () => {
    if (submitting || connectionId === null) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const response = await fetch("/api/codex-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(connectionId ? { connectionId } : {}),
      });
      const payload = (await response.json().catch(() => ({}))) as CodexCliReleaseStatus & { error?: string };
      if (!response.ok) {
        throw new Error(payload.error || `触发升级失败 (${response.status})`);
      }
      const merged: CodexCliReleaseStatus = {
        ...(effectiveStatus ?? payload),
        ...payload,
        latestVersion: effectiveStatus?.latestVersion ?? payload.latestVersion ?? null,
        releaseUrl: effectiveStatus?.releaseUrl ?? payload.releaseUrl ?? "",
        updateAvailable:
          payload.installedVersion && effectiveStatus?.latestVersion
            ? isNewerReleaseVersion(effectiveStatus.latestVersion, payload.installedVersion)
            : Boolean(effectiveStatus?.updateAvailable),
      };
      setOverrideStatus(merged);
      onStatusUpdate?.(merged);
      setConfirmOpen(false);
    } catch (err) {
      setSubmitError(err instanceof Error && err.message ? err.message : "无法触发 Codex CLI 升级");
    } finally {
      setSubmitting(false);
    }
  };

  const confirmModal = confirmOpen ? (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="确认升级 Codex CLI"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) setConfirmOpen(false);
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(0, 0, 0, 0.45)",
        padding: 16,
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 420,
          background: "var(--bg-panel)",
          color: "var(--text)",
          border: "1px solid var(--border)",
          borderRadius: 16,
          boxShadow: "0 16px 40px rgba(0, 0, 0, 0.28)",
          padding: 18,
          fontFamily: "var(--font-sans, inherit)",
        }}
      >
        <h3 style={{ margin: "0 0 10px", fontSize: 15, fontWeight: 600 }}>
          {isSwitchOnly ? "确认切换 Codex CLI 运行版本" : "确认升级 Codex CLI"}
        </h3>
        <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.65, marginBottom: 12 }}>
          <div>当前运行版本：{runningVersion ? `v${runningVersion}` : effectiveStatus?.runtimeStatus === "stopped" ? "未运行" : "未知"}</div>
          <div>磁盘已安装版本：{installedVersion ? `v${installedVersion}` : "未知"}</div>
          {latestVersion && <div>GitHub 最新版：v{latestVersion}</div>}
        </div>
        <p style={{ margin: "0 0 14px", fontSize: 13, lineHeight: 1.6, color: "var(--text)" }}>
          {isSwitchOnly
            ? `新版 v${targetVersion} 已在磁盘就绪。确认后将检测是否有正在执行或排队的 Codex 任务；若全部空闲，将平滑重启运行时并切换到 v${targetVersion}。`
            : `确认后将通过官方发布源下载并校验 SHA-256，在确认无进行中或排队任务后平滑重启 Codex 运行端${targetVersion ? `（目标 v${targetVersion}）` : ""}，不会强杀进行中的对话。`}
        </p>
        {submitError && (
          <div role="alert" style={{ marginBottom: 12, fontSize: 12, color: "var(--settings-danger, #dc2626)", lineHeight: 1.5 }}>
            {submitError}
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <ConfigButton size="small" disabled={submitting} onClick={() => setConfirmOpen(false)}>
            取消
          </ConfigButton>
          <ConfigButton variant="primary" size="small" disabled={submitting} onClick={() => void startUpgrade()}>
            {submitting ? "正在提交…" : "确认升级"}
          </ConfigButton>
        </div>
      </div>
    </div>
  ) : null;

  if (variant === "compact") {
    if (!canUpgrade) return null;
    if (!hasAction && !isInProgress && upgradeState !== "waiting_for_idle" && upgradeState !== "error" && !justCompletedVersion) {
      return null;
    }

    return (
      <>
        {isInProgress ? (
          <span
            data-pi-element="codex-cli-upgrade-status"
            title={effectiveStatus?.upgradeMessage || progressLabel(upgradeState)}
            style={{
              fontSize: 11,
              color: "var(--accent)",
              whiteSpace: "nowrap",
              padding: "1px 6px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: "var(--bg-hover)",
            }}
          >
            {progressLabel(upgradeState, effectiveStatus?.upgradeMessage)}
          </span>
        ) : justCompletedVersion ? (
          <span
            data-pi-element="codex-cli-upgrade-completed"
            style={{
              fontSize: 11,
              color: "#16a34a",
              whiteSpace: "nowrap",
              padding: "1px 6px",
              borderRadius: 4,
              border: "1px solid rgba(22, 163, 74, 0.35)",
            }}
          >
            已升级至 v{justCompletedVersion}
          </span>
        ) : hasAction || upgradeState === "waiting_for_idle" || upgradeState === "error" ? (
          isMissingCli && upgradeState !== "error" && upgradeState !== "waiting_for_idle" ? (
            <button
              type="button"
              data-pi-element="codex-cli-install-button"
              disabled={submitting}
              onClick={() => {
                setSubmitError(null);
                void startUpgrade();
              }}
              title={
                latestVersion
                  ? `从官方发布源一键下载并安装 Codex CLI v${latestVersion}`
                  : "从官方发布源一键下载并安装 Codex CLI"
              }
              style={{
                fontSize: 11,
                lineHeight: 1.35,
                padding: "1px 7px",
                borderRadius: 4,
                border: "1px solid var(--accent)",
                background: "transparent",
                color: "var(--accent)",
                cursor: submitting ? "wait" : "pointer",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {submitting ? "安装中…" : "一键安装"}
            </button>
          ) : (
            <button
              type="button"
              data-pi-element="codex-cli-upgrade-button"
              onClick={() => {
                setSubmitError(null);
                setConfirmOpen(true);
              }}
              title={
                effectiveStatus?.upgradeMessage ||
                (isSwitchOnly ? `平滑切换到已安装的 v${targetVersion}` : `升级 Codex CLI 到 v${targetVersion}`)
              }
              style={{
                fontSize: 11,
                lineHeight: 1.35,
                padding: "1px 7px",
                borderRadius: 4,
                border: "1px solid var(--accent)",
                background: "transparent",
                color: "var(--accent)",
                cursor: "pointer",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {upgradeState === "error" || upgradeState === "waiting_for_idle"
                ? `重试升级${targetVersion ? ` v${targetVersion}` : ""}`
                : isSwitchOnly
                  ? `切换至 v${targetVersion}`
                  : `升级到 v${targetVersion}`}
            </button>
          )
        ) : null}
        {submitError && !confirmOpen && (
          <span role="status" style={{ fontSize: 11, color: "var(--settings-danger, #dc2626)" }}>
            {submitError}
          </span>
        )}
        {confirmModal}
      </>
    );
  }

  // variant === "card"
  return (
    <div
      data-pi-element="codex-cli-upgrade-card"
      style={{
        marginTop: 14,
        border: "1px solid var(--border)",
        borderRadius: 8,
        padding: 12,
        background: "var(--bg-panel)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
        <strong style={{ fontSize: 13 }}>Codex CLI 版本与在线升级</strong>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <ConfigButton size="small" disabled={cardLoading || isInProgress || connectionId === null} onClick={() => void loadCardStatus()}>
            {cardLoading ? "检测中…" : "检查更新"}
          </ConfigButton>
          {canUpgrade && (hasAction || upgradeState === "waiting_for_idle" || upgradeState === "error") && !isInProgress && (
            isMissingCli && upgradeState !== "error" && upgradeState !== "waiting_for_idle" ? (
              <ConfigButton
                variant="primary"
                size="small"
                disabled={submitting}
                data-pi-element="codex-cli-install-button"
                onClick={() => {
                  setSubmitError(null);
                  void startUpgrade();
                }}
              >
                {submitting ? "正在安装 Codex CLI…" : "一键安装 Codex CLI"}
              </ConfigButton>
            ) : (
              <ConfigButton
                variant="primary"
                size="small"
                data-pi-element="codex-cli-upgrade-button"
                onClick={() => {
                  setSubmitError(null);
                  setConfirmOpen(true);
                }}
              >
                {upgradeState === "error" || upgradeState === "waiting_for_idle"
                  ? `重试升级${targetVersion ? ` v${targetVersion}` : ""}`
                  : isSwitchOnly
                    ? `切换至 v${targetVersion}`
                    : `升级到 v${targetVersion}`}
              </ConfigButton>
            )
          )}
        </div>
      </div>

      <div style={{ display: "grid", gap: 4, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.6 }}>
        <div>
          运行中版本：
          <span style={{ color: "var(--text)", fontFamily: "var(--font-mono)" }}>
            {runningVersion ? `v${runningVersion}` : effectiveStatus?.runtimeStatus === "stopped" ? "未运行" : "暂不可用"}
          </span>
          {" · "}
          已安装版本：
          <span style={{ color: "var(--text)", fontFamily: "var(--font-mono)" }}>
            {installedVersion ? `v${installedVersion}` : isMissingCli ? "未安装" : "暂不可用"}
          </span>
          {latestVersion && (
            <>
              {" · "}
              GitHub 最新版：
              <span style={{ color: "var(--text)", fontFamily: "var(--font-mono)" }}>v{latestVersion}</span>
            </>
          )}
        </div>
        {effectiveStatus && !canUpgrade && (
          <div>当前连接未启用在线升级控制器（仅支持只读查看版本）。</div>
        )}
        {(isInProgress || upgradeState === "waiting_for_idle" || upgradeState === "error" || justCompletedVersion || effectiveStatus?.upgradeMessage) && (
          <div
            data-pi-element="codex-cli-upgrade-status"
            style={{
              color:
                upgradeState === "error"
                  ? "var(--settings-danger, #dc2626)"
                  : justCompletedVersion || upgradeState === "completed"
                    ? "#16a34a"
                    : upgradeState === "waiting_for_idle"
                      ? "#d97706"
                      : "var(--text)",
            }}
          >
            {effectiveStatus?.upgradeMessage || (justCompletedVersion ? `已成功升级并切换至 v${justCompletedVersion}` : progressLabel(upgradeState))}
          </div>
        )}
        {submitError && !confirmOpen && (
          <div role="alert" style={{ color: "var(--settings-danger, #dc2626)" }}>
            {submitError}
          </div>
        )}
      </div>
      {confirmModal}
    </div>
  );
}
