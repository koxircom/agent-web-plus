"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { ConfigButton } from "./SettingsUi";
import {
  formatAcpCompactProgressLabel,
  formatAcpTransferSizePair,
  formatAcpTransferSpeed,
  type AcpCliInstallProgress,
} from "../lib/execution-engines/acp-cli-progress";
export { formatAcpCompactProgressLabel, formatAcpTransferSizePair, formatAcpTransferSpeed };

export type AcpCliInstallProgressSnapshot = AcpCliInstallProgress;

export interface AcpCliStatusSnapshot {
  installed: boolean;
  binaryPath: string;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string;
  platformSupported: boolean;
  platform: string | null;
  canManage?: boolean;
  alreadyLatest?: boolean;
  updateError?: string;
  installProgress?: AcpCliInstallProgressSnapshot | null;
}

const ACTIVE_INSTALL_STATES = new Set(["starting", "downloading", "verifying", "extracting"]);

export function AcpCliUpgradeControl({
  variant = "inline",
  status: externalStatus,
  onStatusUpdate,
}: {
  variant?: "compact" | "inline";
  status?: AcpCliStatusSnapshot | null;
  onStatusUpdate?: (next: AcpCliStatusSnapshot) => void;
}) {
  const [fetched, setFetched] = useState<AcpCliStatusSnapshot | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onStatusUpdateRef = useRef(onStatusUpdate);
  onStatusUpdateRef.current = onStatusUpdate;

  const effective = fetched ?? externalStatus ?? null;
  const activeProgress = effective?.installProgress ?? null;
  const isJobRunning = Boolean(activeProgress && ACTIVE_INSTALL_STATES.has(activeProgress.state));

  const refreshStatus = useCallback(async (force = false, localOnly = false) => {
    if (!localOnly) setChecking(true);
    setError(null);
    if (force) setFeedback(null);
    try {
      const qs = force ? "?force=1" : localOnly ? "?localOnly=1" : "";
      const res = await fetch(`/api/execution-engines/acp/cli${qs}`, { cache: "no-store" });
      const data = await res.json().catch(() => null) as AcpCliStatusSnapshot | null;
      if (!res.ok || !data) throw new Error((data as { error?: string } | null)?.error || "读取 AGY CLI 版本失败");
      setFetched(data);
      onStatusUpdateRef.current?.(data);
      if (data.installProgress?.state === "error" && data.installProgress.error) {
        setError(data.installProgress.error);
        setFeedback(null);
      } else if (data.installProgress?.state === "completed") {
        setFeedback(data.installProgress.message || `已安装 v${data.installedVersion}`);
      } else if (force) {
        if (!data.installed) {
          setFeedback(data.latestVersion ? `未安装（官方最新 v${data.latestVersion}）` : "未安装 AGY CLI");
        } else if (data.updateAvailable && data.latestVersion) {
          setFeedback(`发现新版本 v${data.latestVersion}`);
        } else if (data.latestVersion) {
          setFeedback(`已是最新（v${data.latestVersion}）`);
        } else if (data.updateError) {
          setError(data.updateError);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!localOnly) setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (externalStatus !== undefined) return;
    void refreshStatus(false, false);
  }, [externalStatus, refreshStatus]);

  useEffect(() => {
    if (!isJobRunning) return;
    const timer = window.setInterval(() => {
      void refreshStatus(false, true);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isJobRunning, refreshStatus]);

  useEffect(() => {
    if (!confirmUpdate) return;
    const timer = window.setTimeout(() => setConfirmUpdate(false), 4500);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setConfirmUpdate(false); };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [confirmUpdate]);

  const runInstallOrUpdate = async () => {
    if (effective?.installed && !confirmUpdate) {
      setConfirmUpdate(true);
      return;
    }
    setConfirmUpdate(false);
    setError(null);
    setFeedback(effective?.installed ? "正在准备更新 AGY CLI…" : "正在准备下载官方 AGY CLI…");
    try {
      const res = await fetch("/api/execution-engines/acp/cli", { method: "POST", cache: "no-store" });
      const data = await res.json().catch(() => null) as (AcpCliStatusSnapshot & { error?: string }) | null;
      if (!res.ok || !data) throw new Error(data?.error || `安装失败 (HTTP ${res.status})`);
      setFetched(data);
      onStatusUpdateRef.current?.(data);
      if (data.alreadyLatest) {
        setFeedback(`已是最新版本 v${data.installedVersion}`);
      } else if (data.installProgress?.message) {
        setFeedback(data.installProgress.message);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setFeedback(null);
    }
  };

  const compactProgressLabel = formatAcpCompactProgressLabel(activeProgress);

  if (variant === "compact") {
    if (!effective || effective.canManage === false || !effective.platformSupported) return null;
    if (!effective.installed) {
      return (
        <>
          <button
            type="button"
            data-pi-element="agy-cli-install-button"
            disabled={isJobRunning}
            onClick={() => void runInstallOrUpdate()}
            title={activeProgress?.message || error || "从官方发布源一键下载并安装 Antigravity CLI (agy)"}
            style={{
              fontSize: 11,
              color: error ? "#ef4444" : "var(--accent)",
              background: "transparent",
              border: "none",
              padding: 0,
              cursor: isJobRunning ? "wait" : "pointer",
              whiteSpace: "nowrap",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {isJobRunning ? compactProgressLabel : error ? "安装失败·点击重试" : "一键安装"}
          </button>
        </>
      );
    }
    if (!effective.updateAvailable || !effective.latestVersion) return null;
    return (
      <button
        type="button"
        data-pi-element="agy-cli-upgrade-button"
        disabled={isJobRunning}
        onClick={() => void runInstallOrUpdate()}
        title={activeProgress?.message || `点击更新官方 Antigravity CLI 至 v${effective.latestVersion}`}
        style={{
          fontSize: 11,
          color: confirmUpdate ? "#f59e0b" : "var(--accent)",
          background: "transparent",
          border: "none",
          padding: 0,
          cursor: isJobRunning ? "wait" : "pointer",
          whiteSpace: "nowrap",
        }}
      >
        {isJobRunning ? compactProgressLabel : confirmUpdate ? `确认升级 v${effective.latestVersion}` : `升级到 v${effective.latestVersion}`}
      </button>
    );
  }

  const canManage = effective?.canManage !== false;
  const isMissing = effective ? !effective.installed : false;
  const liveMessage = isJobRunning ? activeProgress?.message : feedback;

  return (
    <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
      {canManage && isMissing && effective?.platformSupported && (
        <ConfigButton
          variant="primary"
          size="small"
          disabled={isJobRunning || checking}
          onClick={() => void runInstallOrUpdate()}
        >
          {isJobRunning ? compactProgressLabel : "一键安装 AGY CLI"}
        </ConfigButton>
      )}
      {canManage && effective?.installed && effective.updateAvailable && effective.latestVersion && (
        <ConfigButton
          variant={confirmUpdate ? "primary" : "secondary"}
          size="small"
          disabled={isJobRunning || checking}
          onClick={() => void runInstallOrUpdate()}
        >
          {isJobRunning ? compactProgressLabel : confirmUpdate ? `确认更新至 v${effective.latestVersion}` : `一键更新至 v${effective.latestVersion}`}
        </ConfigButton>
      )}
      {canManage && (
        <ConfigButton
          size="small"
          disabled={isJobRunning || checking}
          onClick={() => void refreshStatus(true, false)}
        >
          {checking ? "检查中…" : "检查 AGY 更新"}
        </ConfigButton>
      )}
      {liveMessage && (
        <span style={{ fontSize: 11, color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>{liveMessage}</span>
      )}
      {error && (
        <span style={{ fontSize: 11, color: "#ef4444" }}>{error}</span>
      )}
    </div>
  );
}
