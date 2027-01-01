"use client";

import { useCallback, useEffect, useState } from "react";
import { forceHardReloadApp, triggerManualRestartPiWebModal } from "@/lib/native-app-maintenance";
import { BRAND_GITHUB_URL } from "@/lib/branding";
import { checkPiAgentUpdate, getPiAgentUpdateState } from "@/lib/pi-agent-update";
import type {
  AppUpdateResponse,
  CodexCliReleaseStatus,
  DurableVersionStatus,
  PiAgentUpdateResponse,
} from "@/lib/api-types";
import { ConfigButton } from "../SettingsUi";
import { CodexUpgradeControl } from "../CodexUpgradeControl";
import { AcpCliUpgradeControl, type AcpCliStatusSnapshot } from "../AcpCliUpgradeControl";
import {
  RuntimePackageUpgradeControl,
  type RuntimePackageStatusSnapshot,
} from "../RuntimePackageUpgradeControl";
import { SettingsGroup } from "../SettingsGroup";

interface PiAgentUpdateState {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string;
  checkedAt: number;
  isChecking: boolean;
  error: string | null;
}

const DEFAULT_PI_RELEASE_URL = "https://github.com/earendil-works/pi/releases";
const DEFAULT_DURABLE_NPM_URL = "https://www.npmjs.com/package/@earendil-works/pi-durable";

function readUpdateSnapshot(): {
  suiteVersion: string;
  agent: PiAgentUpdateState;
} {
  if (typeof window === "undefined") {
    return {
      suiteVersion: "unknown",
      agent: {
        currentVersion: "unknown",
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: DEFAULT_PI_RELEASE_URL,
        checkedAt: 0,
        isChecking: false,
        error: null,
      },
    };
  }
  const w = window as unknown as {
    __PI_WEB_STANDALONE_VERSION__?: string;
    __PI_OFFICIAL_AGENT_VERSION__?: string;
    __PI_AGENT_UPDATE_STATE__?: Partial<PiAgentUpdateState>;
  };
  const suiteVersion = String(w.__PI_WEB_STANDALONE_VERSION__ || process.env.NEXT_PUBLIC_APP_VERSION || "unknown").replace(/^v/, "");
  const st = (getPiAgentUpdateState() || w.__PI_AGENT_UPDATE_STATE__) as Partial<PiAgentUpdateState> | undefined;
  const currentVersion = String(st?.currentVersion || w.__PI_OFFICIAL_AGENT_VERSION__ || (process.env.NEXT_PUBLIC_PI_VERSION && process.env.NEXT_PUBLIC_PI_VERSION !== "unknown" ? process.env.NEXT_PUBLIC_PI_VERSION : "0.87.1")).replace(/^v/, "");
  return {
    suiteVersion,
    agent: {
      currentVersion,
      latestVersion: st?.latestVersion ?? null,
      updateAvailable: Boolean(st?.updateAvailable),
      releaseUrl: st?.releaseUrl || DEFAULT_PI_RELEASE_URL,
      checkedAt: st?.checkedAt ?? 0,
      isChecking: Boolean(st?.isChecking),
      error: st?.error ?? null,
    },
  };
}

export function GeneralMaintenanceSection() {
  const [snapshot, setSnapshot] = useState(() => readUpdateSnapshot());
  const [appStatus, setAppStatus] = useState<AppUpdateResponse | null>(null);
  const [piStatus, setPiStatus] = useState<PiAgentUpdateResponse | null>(null);
  const [durableStatus, setDurableStatus] = useState<DurableVersionStatus | null>(null);
  const [acpCliStatus, setAcpCliStatus] = useState<AcpCliStatusSnapshot | null>(null);
  const [codexCliStatus, setCodexCliStatus] = useState<CodexCliReleaseStatus | null>(null);
  const [codexConnectionId, setCodexConnectionId] = useState<string | null | undefined>(undefined);

  const syncSnapshot = useCallback(() => {
    setSnapshot(readUpdateSnapshot());
  }, []);

  useEffect(() => {
    syncSnapshot();
    const onStateChange = () => syncSnapshot();
    window.addEventListener("pi-agent-update-state-change", onStateChange);
    const timer = window.setTimeout(syncSnapshot, 400);
    return () => {
      window.removeEventListener("pi-agent-update-state-change", onStateChange);
      window.clearTimeout(timer);
    };
  }, [syncSnapshot]);

  useEffect(() => {
    let active = true;
    void fetch("/api/execution-engines/connections", { cache: "no-store" })
      .then(async (res) => (res.ok ? res.json() : null))
      .then(async (connData: { registry?: { selectedConnectionId?: unknown } } | null) => {
        if (!active) return;
        const connId = typeof connData?.registry?.selectedConnectionId === "string"
          ? connData.registry.selectedConnectionId
          : null;
        setCodexConnectionId(connId);
        const query = connId ? `connectionId=${encodeURIComponent(connId)}` : "";
        // Paint installed local CLI version immediately (<5ms) without waiting on external npm registry.
        const localRes = await fetch(`/api/codex-update?localOnly=1${query ? `&${query}` : ""}`, { cache: "no-store" });
        const localData = localRes.ok ? (await localRes.json() as CodexCliReleaseStatus) : null;
        if (active && localData) setCodexCliStatus(localData);
        const res = await fetch(`/api/codex-update${query ? `?${query}` : ""}`, { cache: "no-store" });
        const data = res.ok ? (await res.json() as CodexCliReleaseStatus) : null;
        if (active && data) setCodexCliStatus(data);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const handleForceReload = () => {
    void forceHardReloadApp();
  };

  const handleRestartService = () => {
    triggerManualRestartPiWebModal();
  };

  const handlePiStatusUpdate = useCallback((next: RuntimePackageStatusSnapshot) => {
    setPiStatus(next as PiAgentUpdateResponse);
    void checkPiAgentUpdate(false).then(() => syncSnapshot()).catch(() => {});
  }, [syncSnapshot]);

  const { suiteVersion, agent } = snapshot;
  const effectiveAppVersion = appStatus?.currentVersion || (suiteVersion === "unknown" ? null : suiteVersion);
  const effectivePiVersion = piStatus?.installedVersion || (agent.currentVersion === "unknown" ? null : agent.currentVersion);
  const effectivePiLatest = piStatus?.latestVersion ?? agent.latestVersion;
  const effectivePiUpdateAvailable = piStatus?.updateAvailable ?? agent.updateAvailable;
  const effectivePiReleaseUrl = piStatus?.releaseUrl || agent.releaseUrl || DEFAULT_PI_RELEASE_URL;
  const effectiveDurableReleaseUrl =
    durableStatus?.releaseUrl ||
    (durableStatus?.installedVersion
      ? `${DEFAULT_DURABLE_NPM_URL}/v/${encodeURIComponent(durableStatus.installedVersion)}`
      : DEFAULT_DURABLE_NPM_URL);

  return (
    <div className="settings-general-maintenance-native" data-pi-enh-section="maintenance">
      <SettingsGroup className="settings-general-section settings-card" data-settings-area="maintenance">
        <div className="settings-card-header">
          <h3 className="settings-card-title">页面维护与服务管理</h3>
        </div>
        <div className="settings-card-body">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-label">重新拉取静态资源与重启服务</span>
              <div className="settings-row-description">
                旧版本或界面未更新时，重新下载主页面、脚本和样式后刷新。保留登录、会话、草稿与设置；任何资源失败会停止并提示重试。
              </div>
            </div>
            <div className="settings-row-control settings-maintenance-actions">
              <ConfigButton
                size="small"
                variant="secondary"
                title="强制重新下载页面、主脚本及增强资源，保留用户数据；全部成功后刷新"
                onClick={handleForceReload}
              >
                强制清缓存刷新
              </ConfigButton>
              <ConfigButton
                size="small"
                variant="secondary"
                title="手动重启 Agent Web Plus 后台服务并在恢复后自动重新连接"
                onClick={handleRestartService}
              >
                重启 Agent Web Plus
              </ConfigButton>
            </div>
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup className="settings-general-section settings-card" data-settings-area="version-info">
        <div className="settings-card-header">
          <h3 className="settings-card-title">系统版本与上游更新</h3>
        </div>
        <div className="settings-card-body">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-label">Agent Web Plus（AWP）</span>
              <div className="settings-row-description">
                {effectiveAppVersion ? `当前 v${effectiveAppVersion}` : "读取中…"}
                {appStatus?.latestVersion ? ` · GitHub 最新 v${appStatus.latestVersion}` : ""}
              </div>
            </div>
            <div className="settings-row-control settings-maintenance-actions">
              {appStatus?.updateAvailable ? (
                <span className="settings-maintenance-badge is-update">可升级</span>
              ) : appStatus?.latestVersion ? (
                <span className="settings-maintenance-badge is-latest">已是最新</span>
              ) : null}
              <a
                href={appStatus?.releaseUrl || BRAND_GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="config-button config-button-small config-button-secondary settings-maintenance-link"
              >
                查看发行版
              </a>
              <RuntimePackageUpgradeControl
                target="app"
                variant="inline"
                status={appStatus ?? undefined}
                onStatusUpdate={(next) => setAppStatus(next as AppUpdateResponse)}
              />
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-label">Pi Agent 核心</span>
              <div className="settings-row-description">
                {effectivePiVersion ? `当前 v${effectivePiVersion}` : "读取中…"}
                {effectivePiLatest ? ` · 上游最新 v${effectivePiLatest}` : ""}
              </div>
            </div>
            <div className="settings-row-control settings-maintenance-actions">
              {effectivePiUpdateAvailable ? (
                <span className="settings-maintenance-badge is-update">可升级</span>
              ) : effectivePiLatest ? (
                <span className="settings-maintenance-badge is-latest">已是最新</span>
              ) : null}
              <a
                href={effectivePiReleaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="config-button config-button-small config-button-secondary settings-maintenance-link"
              >
                查看更新日志
              </a>
              <RuntimePackageUpgradeControl
                target="pi"
                variant="inline"
                status={piStatus ?? undefined}
                onStatusUpdate={handlePiStatusUpdate}
              />
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-label">Pi Durable 持久化核心</span>
              <div className="settings-row-description">
                {!durableStatus
                  ? "正在检测本地与 npm 最新版本…"
                  : `当前 ${durableStatus.installedVersion ? `v${durableStatus.installedVersion}` : "未知"}${durableStatus.sidecarVersion ? ` · Sidecar 运行中 v${durableStatus.sidecarVersion}` : ""}${durableStatus.latestVersion ? ` · npm 最新 v${durableStatus.latestVersion}` : ""}`}
              </div>
            </div>
            <div className="settings-row-control settings-maintenance-actions">
              {durableStatus?.updateAvailable ? (
                <span className="settings-maintenance-badge is-update">可升级</span>
              ) : durableStatus?.latestVersion ? (
                <span className="settings-maintenance-badge is-latest">已是最新</span>
              ) : null}
              <a
                href={effectiveDurableReleaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="config-button config-button-small config-button-secondary settings-maintenance-link"
              >
                查看 npm 包
              </a>
              <RuntimePackageUpgradeControl
                target="durable"
                variant="inline"
                status={durableStatus ?? undefined}
                onStatusUpdate={(next) => setDurableStatus(next as DurableVersionStatus)}
              />
            </div>
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup className="settings-general-section settings-card" data-settings-area="cli-tools">
        <div className="settings-card-header">
          <h3 className="settings-card-title">执行器 CLI 安装与一键更新</h3>
        </div>
        <div className="settings-card-body">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-label">Antigravity CLI（agy）</span>
              <div className="settings-row-description">
                {acpCliStatus === null
                  ? "正在检测本地与官方最新版本…"
                  : acpCliStatus.installed
                    ? `当前已安装 v${acpCliStatus.installedVersion}${acpCliStatus.latestVersion ? ` · 官方最新 v${acpCliStatus.latestVersion}` : ""}`
                    : "未检测到 agy 二进制；可点击一键从 Google 官方源下载并校验安装"}
              </div>
            </div>
            <div className="settings-row-control settings-maintenance-actions">
              <AcpCliUpgradeControl variant="inline" onStatusUpdate={setAcpCliStatus} />
            </div>
          </div>
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-label">Codex CLI</span>
              <div className="settings-row-description">
                {!codexCliStatus
                  ? "正在检测 Codex 连接端 CLI 版本…"
                  : codexCliStatus.installedVersion || codexCliStatus.runningVersion
                    ? `已安装 ${codexCliStatus.installedVersion ? `v${codexCliStatus.installedVersion}` : "未知"}${codexCliStatus.runningVersion ? ` · 运行中 v${codexCliStatus.runningVersion}` : ""}${codexCliStatus.latestVersion ? ` · 最新 v${codexCliStatus.latestVersion}` : ""}`
                    : codexCliStatus.canUpgrade
                      ? "未检测到 Codex CLI；可点击右侧一键从官方发布源下载并安装"
                      : codexCliStatus.versionError || "未连接到 Codex 执行端或未启用"}
              </div>
            </div>
            <div className="settings-row-control settings-maintenance-actions">
              <CodexUpgradeControl
                variant="compact"
                connectionId={codexConnectionId}
                status={codexCliStatus}
                onStatusUpdate={(next) => setCodexCliStatus(next)}
              />
              {codexCliStatus && !codexCliStatus.updateAvailable && !codexCliStatus.canUpgrade && codexCliStatus.installedVersion && (
                <span className="settings-maintenance-badge is-latest">已是最新</span>
              )}
            </div>
          </div>
        </div>
      </SettingsGroup>
    </div>
  );
}
