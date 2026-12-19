"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppUpdateResponse,
  DurableVersionStatus,
  PiAgentUpdateResponse,
  RuntimeUpgradeCapabilities,
} from "@/lib/api-types";
import { ConfigButton } from "./SettingsUi";

export type RuntimePackageTarget = "app" | "pi" | "durable";

export interface RuntimePackageStatusSnapshot extends RuntimeUpgradeCapabilities {
  currentVersion?: string | null;
  installedVersion?: string | null;
  sidecarVersion?: string | null;
  latestVersion?: string | null;
  updateAvailable?: boolean;
  releaseUrl?: string | null;
}

const TARGET_META: Record<
  RuntimePackageTarget,
  {
    label: string;
    shortLabel: string;
    endpoint: string;
    checkButtonLabel: string;
    buttonAttr: string;
  }
> = {
  app: {
    label: "Agent Web Plus",
    shortLabel: "AWP",
    endpoint: "/api/app-update",
    checkButtonLabel: "检查 AWP 更新",
    buttonAttr: "web-upgrade-button",
  },
  pi: {
    label: "Pi Agent 核心",
    shortLabel: "Pi",
    endpoint: "/api/pi-update",
    checkButtonLabel: "检查 Pi 更新",
    buttonAttr: "pi-upgrade-button",
  },
  durable: {
    label: "Pi Durable 核心",
    shortLabel: "Durable",
    endpoint: "/api/durable-update",
    checkButtonLabel: "检查 Durable 更新",
    buttonAttr: "durable-upgrade-button",
  },
};

function resolveCurrentVersion(status: RuntimePackageStatusSnapshot | null | undefined): string | null {
  return status?.installedVersion ?? status?.currentVersion ?? null;
}

export function RuntimePackageUpgradeControl({
  target,
  variant = "inline",
  status: externalStatus,
  onStatusUpdate,
  showCheckButton = variant === "inline",
}: {
  target: RuntimePackageTarget;
  variant?: "compact" | "inline";
  status?: RuntimePackageStatusSnapshot | null;
  onStatusUpdate?: (next: RuntimePackageStatusSnapshot) => void;
  showCheckButton?: boolean;
}) {
  const meta = TARGET_META[target];
  const [fetched, setFetched] = useState<RuntimePackageStatusSnapshot | null>(null);
  const [checking, setChecking] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | HTMLButtonElement | null>(null);

  const onStatusUpdateRef = useRef(onStatusUpdate);
  onStatusUpdateRef.current = onStatusUpdate;

  const effective = externalStatus !== undefined ? externalStatus : fetched;

  const refreshStatus = useCallback(async (force = false) => {
    setChecking(true);
    setError(null);
    if (force) setFeedback(null);
    try {
      const url = `${meta.endpoint}${force ? "?force=1" : ""}`;
      const res = await fetch(url, { cache: "no-store" });
      const data = (await res.json().catch(() => null)) as (RuntimePackageStatusSnapshot & { error?: string }) | null;
      if (!res.ok || !data) {
        throw new Error(data?.error || `检查 ${meta.label} 更新失败 (HTTP ${res.status})`);
      }
      setFetched(data);
      onStatusUpdateRef.current?.(data);
      if (force) {
        const curVer = resolveCurrentVersion(data);
        if (data.updateAvailable && data.latestVersion) {
          setFeedback(`发现新版本 v${data.latestVersion}`);
        } else if (curVer) {
          setFeedback(`已是最新（v${curVer}）`);
        } else if (data.latestVersion) {
          setFeedback(`官方最新 v${data.latestVersion}`);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  }, [meta.endpoint, meta.label]);

  useEffect(() => {
    if (externalStatus !== undefined || variant === "compact") return;
    void refreshStatus(false);
  }, [externalStatus, variant, refreshStatus]);

  useEffect(() => {
    if (!confirmUpdate) return;
    const timer = window.setTimeout(() => setConfirmUpdate(false), 4500);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirmUpdate(false);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setConfirmUpdate(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [confirmUpdate]);

  const pollHealthAndReload = useCallback(async () => {
    setFeedback("正在重启服务并校验恢复…");
    for (let i = 0; i < 36; i += 1) {
      await new Promise((r) => window.setTimeout(r, 1200));
      try {
        const health = await fetch(`/api/health?_t=${Date.now()}`, { cache: "no-store" });
        if (health.ok) {
          const payload = (await health.json().catch(() => null)) as { ok?: boolean } | null;
          if (payload?.ok) {
            window.location.reload();
            return;
          }
        }
      } catch {
        // Server is restarting; keep polling cleanly.
      }
    }
    setFeedback("重启等待超时，请手动刷新页面");
  }, []);

  const runUpgrade = async () => {
    if (!confirmUpdate) {
      setConfirmUpdate(true);
      return;
    }
    setConfirmUpdate(false);
    setUpgrading(true);
    setError(null);
    setFeedback(`正在升级 ${meta.label}…`);
    try {
      const res = await fetch(meta.endpoint, { method: "POST", cache: "no-store" });
      const data = (await res.json().catch(() => null)) as (RuntimePackageStatusSnapshot & { error?: string }) | null;
      if (!res.ok || !data) {
        throw new Error(data?.error || `升级 ${meta.label} 失败 (HTTP ${res.status})`);
      }
      setFetched(data);
      onStatusUpdateRef.current?.(data);
      const curVer = resolveCurrentVersion(data);
      if (data.restarting) {
        await pollHealthAndReload();
        return;
      }
      if (data.alreadyLatest) {
        setFeedback(`已是最新版本${curVer ? ` v${curVer}` : ""}`);
      } else if (data.restartRequired) {
        setFeedback(`已更新至 v${curVer ?? data.latestVersion ?? ""}，请重启服务生效`);
      } else {
        setFeedback(`已更新至 v${curVer ?? data.latestVersion ?? ""}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setFeedback(null);
    } finally {
      setUpgrading(false);
    }
  };

  if (variant === "compact") {
    if (!effective || effective.canManage === false) return null;
    if (!effective.updateAvailable || !effective.latestVersion) return null;
    if (effective.canUpgrade === false) return null;
    return (
      <button
        ref={(node) => {
          rootRef.current = node;
        }}
        type="button"
        data-pi-element={meta.buttonAttr}
        disabled={upgrading}
        onClick={() => void runUpgrade()}
        title={`点击一键升级 ${meta.label} 至 v${effective.latestVersion}`}
        style={{
          fontSize: 11,
          color: confirmUpdate ? "#f59e0b" : "var(--accent)",
          background: "transparent",
          border: "none",
          padding: 0,
          cursor: upgrading ? "wait" : "pointer",
          whiteSpace: "nowrap",
        }}
      >
        {upgrading
          ? "升级中…"
          : confirmUpdate
            ? `确认升级 v${effective.latestVersion}`
            : `升级到 v${effective.latestVersion}`}
      </button>
    );
  }

  const canManage = effective?.canManage !== false;
  const canUpgradeNow = Boolean(
    canManage &&
      effective?.updateAvailable &&
      effective?.latestVersion &&
      effective?.canUpgrade !== false,
  );
  const blockedNote =
    canManage && effective?.updateAvailable && effective?.canUpgrade === false && effective?.upgradeBlockedReason
      ? effective.upgradeBlockedReason
      : null;

  return (
    <div
      ref={(node) => {
        rootRef.current = node;
      }}
      style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}
    >
      {canUpgradeNow && effective?.latestVersion ? (
        <ConfigButton
          variant={confirmUpdate ? "primary" : "secondary"}
          size="small"
          disabled={upgrading || checking}
          onClick={() => void runUpgrade()}
        >
          {upgrading
            ? "正在升级…"
            : confirmUpdate
              ? `确认升级至 v${effective.latestVersion}`
              : `一键升级至 v${effective.latestVersion}`}
        </ConfigButton>
      ) : null}
      {canManage && showCheckButton ? (
        <ConfigButton
          size="small"
          variant="secondary"
          disabled={upgrading || checking}
          onClick={() => void refreshStatus(true)}
        >
          {checking ? "检测中…" : meta.checkButtonLabel}
        </ConfigButton>
      ) : null}
      {blockedNote ? (
        <span style={{ fontSize: 11, color: "var(--text-muted)" }} title={blockedNote}>
          {blockedNote}
        </span>
      ) : null}
      {feedback ? (
        <span role="status" style={{ fontSize: 11, color: "var(--text-muted)" }}>
          {feedback}
        </span>
      ) : null}
      {error ? (
        <span role="status" style={{ fontSize: 11, color: "#ef4444" }}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

export type { AppUpdateResponse, PiAgentUpdateResponse, DurableVersionStatus };
