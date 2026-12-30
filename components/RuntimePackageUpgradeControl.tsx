"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppUpdateResponse,
  DurableVersionStatus,
  PiAgentUpdateResponse,
  RuntimeUpgradeCapabilities,
  RuntimeUpgradeProgress,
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
  upgradeProgress?: RuntimeUpgradeProgress | null;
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

const ACTIVE_PROGRESS_STATES = new Set<RuntimeUpgradeProgress["state"]>([
  "queued",
  "preparing",
  "resolving",
  "downloading",
  "installing",
  "verifying",
  "building",
  "restarting",
]);

export function isRuntimeUpgradeInProgress(progress?: RuntimeUpgradeProgress | null): boolean {
  return Boolean(progress && ACTIVE_PROGRESS_STATES.has(progress.state));
}

function formatCompactElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m${totalSeconds % 60}s`;
  return `${Math.floor(minutes / 60)}h${minutes % 60}m`;
}

export function formatRuntimeCompactProgressLabel(
  progress?: RuntimeUpgradeProgress | null,
  now: number = 0,
): string {
  if (!progress) return "升级中…";
  const elapsed = progress.startedAt && now > progress.startedAt
    ? `已用 ${formatCompactElapsed(now - progress.startedAt)}`
    : "";
  const withSuffix = (base: string, suffix?: string | null) => {
    const extra = suffix || elapsed;
    return extra ? `${base} · ${extra}` : base;
  };
  switch (progress.state) {
    case "queued":
      return "排队中…";
    case "preparing":
      return "准备中…";
    case "resolving":
      return withSuffix("检查版本…", progress.speed);
    case "downloading":
      return withSuffix(
        typeof progress.percent === "number" && progress.percent > 0
          ? `下载中 ${Math.min(99, Math.round(progress.percent))}%`
          : "下载中…",
        progress.speed,
      );
    case "installing":
      return withSuffix("安装中…", progress.speed);
    case "verifying":
      return "校验中…";
    case "building":
      return withSuffix(
        typeof progress.percent === "number" && progress.percent > 0
          ? `构建中 ${Math.min(99, Math.round(progress.percent))}%`
          : "构建中…",
      );
    case "restarting":
      return withSuffix("重启中…");
    case "completed":
      return "升级完成";
    case "error":
      return "升级失败·重试";
    default:
      return "升级中…";
  }
}

export function formatRuntimeProgressDetail(
  progress?: RuntimeUpgradeProgress | null,
  now: number = 0,
): string {
  if (!progress) return "";
  const parts: string[] = [];
  if (progress.message) parts.push(progress.message);
  if (progress.speed) parts.push(progress.speed);
  if (progress.detail) parts.push(`当前：${progress.detail}`);
  if (progress.startedAt && now > 0) {
    parts.push(`已用时 ${Math.max(0, Math.round((now - progress.startedAt) / 1000))}s`);
  }
  if (progress.logs?.length) parts.push(progress.logs[progress.logs.length - 1]);
  return parts.join(" · ");
}

function resolveProgressPercent(progress: RuntimeUpgradeProgress | null): number | null {
  if (!progress) return null;
  if (typeof progress.percent === "number" && Number.isFinite(progress.percent)) {
    return Math.max(0, Math.min(100, Math.round(progress.percent)));
  }
  if (progress.totalUnits && progress.totalUnits > 0) {
    return Math.max(0, Math.min(99, Math.round((progress.completedUnits / progress.totalUnits) * 100)));
  }
  switch (progress.state) {
    case "queued":
      return 2;
    case "preparing":
      return 3;
    case "resolving":
      return 8;
    case "downloading":
      return 20;
    case "installing":
      return 70;
    case "verifying":
      return 78;
    case "building":
      return 85;
    case "restarting":
      return 98;
    case "completed":
      return 100;
    default:
      return null;
  }
}

function resolveCurrentVersion(status: RuntimePackageStatusSnapshot | null | undefined): string | null {
  return status?.installedVersion ?? status?.currentVersion ?? null;
}

export function RuntimePackageUpgradeControl({
  target,
  variant = "inline",
  status: externalStatus,
  onStatusUpdate,
  onRunningChange,
  onConfirmChange,
  triggerRef,
  showCheckButton = variant === "inline",
}: {
  target: RuntimePackageTarget;
  variant?: "compact" | "inline";
  status?: RuntimePackageStatusSnapshot | null;
  onStatusUpdate?: (next: RuntimePackageStatusSnapshot) => void;
  /** 升级任务进行中状态变化时通知父级（用于版本区胶囊边框柱布局）。 */
  onRunningChange?: (running: boolean) => void;
  /** 二次确认态变化时通知父级（用于版本号按钮文案同步）。 */
  onConfirmChange?: (confirming: boolean) => void;
  /** 供父级（如点击版本号）触发同一套确认/升级流程。 */
  triggerRef?: React.MutableRefObject<(() => void) | null>;
  showCheckButton?: boolean;
}) {
  const meta = TARGET_META[target];
  const [fetched, setFetched] = useState<RuntimePackageStatusSnapshot | null>(null);
  const [checking, setChecking] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const confirmUpdateRef = useRef(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [upgradeProgress, setUpgradeProgress] = useState<RuntimeUpgradeProgress | null>(null);
  const [progressLoaded, setProgressLoaded] = useState(false);
  const [clock, setClock] = useState<number>(0);
  const rootRef = useRef<HTMLDivElement | HTMLButtonElement | null>(null);
  const observedActiveRef = useRef(false);

  const onStatusUpdateRef = useRef(onStatusUpdate);
  onStatusUpdateRef.current = onStatusUpdate;
  const onRunningChangeRef = useRef(onRunningChange);
  onRunningChangeRef.current = onRunningChange;

  const effective = externalStatus !== undefined ? externalStatus : fetched;
  const activeProgress = progressLoaded
    ? upgradeProgress
    : (upgradeProgress ?? effective?.upgradeProgress ?? null);
  const jobRunning = upgrading || isRuntimeUpgradeInProgress(activeProgress);

  useEffect(() => {
    onRunningChangeRef.current?.(jobRunning);
  }, [jobRunning]);

  const pollHealthAndReload = useCallback(async () => {
    setFeedback("正在重启服务并校验恢复…");
    for (let i = 0; i < 72; i += 1) {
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

  const refreshStatus = useCallback(async (force = false, silent = false) => {
    if (!silent) setChecking(true);
    if (!silent) setError(null);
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
      const progress = data.upgradeProgress ?? null;
      if (data.upgradeProgress !== undefined) {
        setUpgradeProgress(progress);
        setProgressLoaded(true);
        if (progress && isRuntimeUpgradeInProgress(progress)) {
          observedActiveRef.current = true;
        }
      }
      if (observedActiveRef.current && !progress && data.updateAvailable === false) {
        observedActiveRef.current = false;
        void pollHealthAndReload();
        return;
      }
      if (progress?.state === "completed" && !observedActiveRef.current) {
        setFeedback(progress.message || "升级完成");
      }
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
      if (!silent) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!silent) setChecking(false);
    }
  }, [meta.endpoint, meta.label, pollHealthAndReload]);

  useEffect(() => {
    if (externalStatus !== undefined || variant === "compact") return;
    void refreshStatus(false);
  }, [externalStatus, variant, refreshStatus]);

  useEffect(() => {
    if (!jobRunning) return;
    const timer = window.setInterval(() => {
      void refreshStatus(false, true);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [jobRunning, refreshStatus]);

  useEffect(() => {
    if (!jobRunning) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [jobRunning]);

  useEffect(() => {
    if (!activeProgress) return;
    if (isRuntimeUpgradeInProgress(activeProgress)) {
      observedActiveRef.current = true;
      return;
    }
    if (!observedActiveRef.current) return;
    if (activeProgress.state === "error") {
      observedActiveRef.current = false;
      setError(activeProgress.error || activeProgress.message || "升级失败");
      setFeedback(null);
      return;
    }
    if (activeProgress.state === "completed") {
      observedActiveRef.current = false;
      const result = activeProgress.result ?? {};
      const restarting = result.restarting === true;
      if (restarting) {
        void pollHealthAndReload();
      } else {
        const installed = typeof result.installedVersion === "string" ? result.installedVersion : null;
        setFeedback(activeProgress.message || (installed ? `已更新至 v${installed}` : "升级完成"));
        void refreshStatus(false, true);
      }
    }
  }, [activeProgress, pollHealthAndReload, refreshStatus]);

  useEffect(() => {
    if (!confirmUpdate) return;
    const timer = window.setTimeout(() => { confirmUpdateRef.current = false; setConfirmUpdate(false); }, 4500);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { confirmUpdateRef.current = false; setConfirmUpdate(false); }
    };
    const onPointerDown = (e: PointerEvent) => {
      const targetNode = e.target as Node | null;
      const externalTrigger =
        targetNode && typeof (targetNode as Element).closest === "function"
          ? (targetNode as Element).closest('[data-pi-upgrade-trigger="true"]')
          : null;
      if (externalTrigger) {
        const triggerTarget = externalTrigger.getAttribute("data-pi-upgrade-target");
        if (!triggerTarget || triggerTarget === target) return;
      }
      if (rootRef.current && (!targetNode || !rootRef.current.contains(targetNode))) {
        confirmUpdateRef.current = false;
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

  const runUpgrade = async () => {
    if (jobRunning) return;
    if (!confirmUpdateRef.current) {
      confirmUpdateRef.current = true;
      setConfirmUpdate(true);
      return;
    }
    confirmUpdateRef.current = false;
    setConfirmUpdate(false);
    setUpgrading(true);
    setError(null);
    setFeedback(`正在启动 ${meta.label} 升级任务…`);
    try {
      const res = await fetch(meta.endpoint, { method: "POST", cache: "no-store" });
      const data = (await res.json().catch(() => null)) as
        | (RuntimePackageStatusSnapshot & { error?: string; started?: boolean })
        | null;
      if (!res.ok || !data) {
        throw new Error(data?.error || `升级 ${meta.label} 失败 (HTTP ${res.status})`);
      }
      if (data.upgradeProgress) {
        setUpgradeProgress(data.upgradeProgress);
        setProgressLoaded(true);
        observedActiveRef.current = isRuntimeUpgradeInProgress(data.upgradeProgress);
        setFeedback(data.upgradeProgress.message || `正在升级 ${meta.label}…`);
      }
      if (!data.started) {
        // 兼容同步返回（应用本体升级 / 旧后端）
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
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setFeedback(null);
    } finally {
      setUpgrading(false);
    }
  };

  useEffect(() => {
    confirmUpdateRef.current = confirmUpdate;
    onConfirmChange?.(confirmUpdate);
  }, [confirmUpdate, onConfirmChange]);

  useEffect(() => {
    if (!triggerRef) return;
    return () => {
      triggerRef.current = null;
    };
  }, [triggerRef]);

  if (triggerRef) {
    triggerRef.current = () => {
      if (!effective || effective.canManage === false || effective.canUpgrade === false) return;
      void runUpgrade();
    };
  }

  if (variant === "compact") {
    if (!effective || effective.canManage === false) return null;
    if (effective.canUpgrade === false) return null;
    if (jobRunning) {
      const label = formatRuntimeCompactProgressLabel(activeProgress, clock);
      return (
        <button
          ref={(node) => {
            rootRef.current = node;
          }}
          type="button"
          data-pi-element={meta.buttonAttr}
          disabled
          title={formatRuntimeProgressDetail(activeProgress, clock) || `正在升级 ${meta.label}…`}
          style={{
            fontSize: 11,
            color: "var(--accent)",
            background: "transparent",
            border: "none",
            padding: 0,
            cursor: "wait",
            whiteSpace: "nowrap",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {label}
        </button>
      );
    }
    if (error || activeProgress?.state === "error") {
      const errorMessage = error || activeProgress?.error || activeProgress?.message || "升级失败";
      return (
        <span
          style={{
            display: "inline-flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: 2,
            minWidth: 0,
            maxWidth: 180,
          }}
        >
          <button
            ref={(node) => {
              rootRef.current = node;
            }}
            type="button"
            data-pi-element={meta.buttonAttr}
            onClick={() => {
              setError(null);
              setUpgradeProgress(null);
              setProgressLoaded(true);
              void runUpgrade();
            }}
            title={errorMessage}
            style={{
              fontSize: 11,
              color: "#ef4444",
              background: "transparent",
              border: "none",
              padding: 0,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            升级失败·重试
          </button>
          <span
            data-pi-element={`${target}-upgrade-error-reason`}
            title={errorMessage}
            style={{
              fontSize: 10,
              lineHeight: 1.3,
              color: "var(--text-dim)",
              maxWidth: "100%",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {errorMessage}
          </span>
        </span>
      );
    }
    if (!effective.updateAvailable || !effective.latestVersion) return null;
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
          ? "准备中…"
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
  const progressPercent = resolveProgressPercent(activeProgress);
  const progressDetail = formatRuntimeProgressDetail(activeProgress, clock);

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
          disabled={jobRunning || checking}
          onClick={() => void runUpgrade()}
        >
          {jobRunning
            ? formatRuntimeCompactProgressLabel(activeProgress, clock)
            : confirmUpdate
              ? `确认升级至 v${effective.latestVersion}`
              : `一键升级至 v${effective.latestVersion}`}
        </ConfigButton>
      ) : null}
      {canManage && showCheckButton ? (
        <ConfigButton
          size="small"
          variant="secondary"
          disabled={jobRunning || checking}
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
        <span role="status" style={{ fontSize: 11, color: "#ef4444" }} title={error}>
          {error}
        </span>
      ) : null}
      {jobRunning && activeProgress ? (
        <div
          data-pi-element={`${target}-upgrade-progress`}
          style={{
            flexBasis: "100%",
            display: "flex",
            flexDirection: "column",
            gap: 4,
            minWidth: 0,
            fontSize: 11,
            color: "var(--text-muted)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            <span style={{ color: "var(--text)" }}>{activeProgress.message || "正在升级…"}</span>
            {typeof progressPercent === "number" ? (
              <span style={{ fontVariantNumeric: "tabular-nums" }}>{progressPercent}%</span>
            ) : null}
            {activeProgress.speed ? <span>{activeProgress.speed}</span> : null}
            {activeProgress.startedAt && clock > 0 ? (
              <span>已用时 {Math.max(0, Math.round((clock - activeProgress.startedAt) / 1000))}s</span>
            ) : null}
          </div>
          <div
            style={{
              height: 4,
              borderRadius: 999,
              background: "rgba(255,255,255,0.08)",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                height: "100%",
                width: `${typeof progressPercent === "number" ? progressPercent : 12}%`,
                background: "var(--accent)",
                transition: "width 0.3s ease",
              }}
            />
          </div>
          {activeProgress.detail ? (
            <div style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              当前：{activeProgress.detail}
            </div>
          ) : null}
          {activeProgress.logs?.length ? (
            <div
              style={{
                maxHeight: 72,
                overflowY: "auto",
                padding: "4px 6px",
                borderRadius: 4,
                background: "rgba(0,0,0,0.22)",
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                fontSize: 10,
                lineHeight: 1.5,
                whiteSpace: "pre-wrap",
                wordBreak: "break-all",
              }}
            >
              {activeProgress.logs.slice(-4).map((line, index) => (
                <div key={`${index}-${line}`}>{line}</div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {!jobRunning && activeProgress?.state === "error" && activeProgress.error && activeProgress.error !== error ? (
        <span role="status" style={{ flexBasis: "100%", fontSize: 11, color: "#ef4444" }} title={progressDetail}>
          {activeProgress.error}
        </span>
      ) : null}
    </div>
  );
}

export type { AppUpdateResponse, PiAgentUpdateResponse, DurableVersionStatus };
